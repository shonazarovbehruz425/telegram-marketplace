import fs from 'node:fs';
import path from 'node:path';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const fmt = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const DOC_LIMIT = 49 * 1024 * 1024;

export function createCore({ db, tg, env, root, r2 = null }) {
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'catalog.json'), 'utf8')).products;
  const byId = new Map(catalog.map((p) => [p.id, p]));
  const init = () => db.seedProducts(catalog);

  const dataDir = path.join(root, 'data');
  const manifestFile = path.join(dataDir, 'manifest.json');
  let manifestCache = { mtime: 0, data: {} };
  function manifest() {
    try {
      const st = fs.statSync(manifestFile);
      if (st.mtimeMs !== manifestCache.mtime) manifestCache = { mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(manifestFile, 'utf8')) };
    } catch { /* no manifest yet */ }
    return manifestCache.data;
  }

  // packages.json (committed): paid zips stored in R2 -> { id: { key, size, sha256, fileName } }
  const remoteFile = path.join(root, 'packages.json');
  let remoteCache = { mtime: 0, data: {} };
  function remote() {
    try {
      const st = fs.statSync(remoteFile);
      if (st.mtimeMs !== remoteCache.mtime) remoteCache = { mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(remoteFile, 'utf8')) };
    } catch { /* none */ }
    return remoteCache.data;
  }

  function publicUrl() {
    try {
      const t = fs.readFileSync(path.join(dataDir, 'public_url.txt'), 'utf8').trim();
      if (t) return t.replace(/\/+$/, '');
    } catch { /* ignore */ }
    return (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  }
  const httpsUrl = () => (publicUrl().startsWith('https://') ? publicUrl() : '');

  function adminIds() {
    const fromEnv = (env.ADMIN_IDS || '').split(',').map((s) => Number(s.trim())).filter(Boolean);
    return [...new Set([...fromEnv, ...db.adminIds()])];
  }
  const isAdmin = (id) => adminIds().includes(id);

  function product(id) {
    const c = byId.get(id);
    const row = c && db.getProduct(id);
    if (!c || !row) return null;
    const lm = manifest()[id]?.package;
    const rm = r2 ? remote()[id] : null;
    const localFile = lm?.file && fs.existsSync(lm.file) ? lm.file : '';
    const meta = rm || lm || {};
    const previewFile = path.join(dataDir, 'previews', `${id}.mp4`);
    const posterFile = path.join(dataDir, 'previews', `${id}.jpg`);
    const hasPreview = fs.existsSync(previewFile) && fs.existsSync(posterFile);
    return {
      ...c,
      price_stars: row.price_stars,
      price_uzs: row.price_uzs,
      available: !!(row.active && hasPreview && (localFile || rm?.key)),
      size: meta.size || 0,
      sha256: meta.sha256 || '',
      fileName: meta.fileName || '',
      packageFile: localFile,
      remoteKey: rm?.key || '',
      previewFile,
      posterFile,
    };
  }
  const products = () => catalog.map((c) => product(c.id)).filter((p) => p?.available);
  const cardText = () => db.getSetting('card_text');
  const owns = async (userId, productId) => !!(await db.paidOrderFor(userId, productId));
  const refPercent = () => Number(db.getSetting('referral_percent') ?? 10);

  const tgSafe = async (method, params, files) => {
    try { return await tg.call(method, params, files); } catch (e) { console.error('[tg]', e.message); return null; }
  };

  // ---------- orders / payments ----------
  async function starsOrderFor(userId, productId) {
    const p = product(productId);
    const open = await db.openStarsOrder(userId, productId);
    if (open && open.amount === p.price_stars) return open;
    const id = await db.createOrder(userId, productId, 'stars', p.price_stars, 'XTR', 'pending');
    return db.getOrder(id);
  }

  function invoiceParams(order) {
    const p = product(order.product_id);
    return {
      title: p.name.slice(0, 32),
      description: `${p.tagline}`.slice(0, 255),
      payload: `o:${order.id}`,
      currency: 'XTR',
      prices: [{ label: `${p.name} v${p.version}`.slice(0, 32), amount: order.amount }],
    };
  }
  const invoiceLink = (order) => tg.call('createInvoiceLink', invoiceParams(order));
  const sendInvoice = (chatId, order) => tg.call('sendInvoice', {
    chat_id: chatId, ...invoiceParams(order),
    reply_markup: { inline_keyboard: [[{ text: `⭐ ${order.amount} Stars to'lash`, pay: true, style: 'success' }], [{ text: '⬅️ Orqaga', callback_data: `p:${order.product_id}` }]] },
  });

  async function cardOrderFor(userId, productId) {
    const p = product(productId);
    const open = await db.latestAwaiting(userId);
    if (open && open.product_id === productId && open.amount === p.price_uzs) return open;
    const id = await db.createOrder(userId, productId, 'card', p.price_uzs, 'UZS', 'awaiting_receipt');
    return db.getOrder(id);
  }

  function cardInstructions(order) {
    const p = product(order.product_id);
    return `💳 <b>Karta orqali to'lov</b>\n\n📦 <b>${esc(p.name)}</b> · <i>v${p.version}</i>\n💰 Summa: <b>${fmt(order.amount)} so'm</b>\n🧾 Buyurtma: <b>#${order.id}</b>\n\n<blockquote>${esc(cardText())}</blockquote>\n\n<b>Qanday to'lanadi:</b>\n1️⃣ Kartaga <b>${fmt(order.amount)} so'm</b> o'tkazing\n2️⃣ <b>Chek rasmini</b> shu chatga yuboring\n3️⃣ Admin tasdiqlaydi - fayl avtomatik keladi\n\n<i>Odatda bir necha daqiqa ketadi.</i>`;
  }

  // ---------- delivery ----------
  async function deliver(order) {
    const p = product(order.product_id);
    if (!p) return false;
    const token = await db.createDownload(order);
    const base = httpsUrl();
    const link = base ? `${base}/dl/${token}` : '';
    const sizeMb = (p.size / 1048576).toFixed(1);
    let text = `✅ <b>To'lov qabul qilindi - rahmat!</b>\n\n📦 <b>${esc(p.name)}</b> · <i>v${p.version}</i> · ${sizeMb} MB\n🔐 SHA-256: <code>${p.sha256.slice(0, 16)}…</code>\n\n<b>O'rnatish:</b>\n<blockquote>1. Zipni oching\n2. Ichidagi <code>INSTALL.md</code> yoki <code>README.md</code> ni o'qing\n3. Yoki shu faylni AI agentingizga ko'rsating</blockquote>`;
    if (link) text += `\n\n⬇️ <i>Havola 7 kun amal qiladi (10 martagacha).</i>`;
    const kb = { inline_keyboard: [...(link ? [[{ text: '⬇️ Yuklab olish', url: link }]] : []), [{ text: '📦 Katalog', callback_data: 'pg:0' }, { text: '🧾 Xaridlarim', callback_data: 'my' }]] };
    let sent = false;
    if (p.size <= DOC_LIMIT) {
      const cacheKey = `pkg:${p.id}:${p.sha256}`;
      const cached = db.getCache(cacheKey);
      let files = null;
      if (!cached) {
        if (p.packageFile) files = { document: { path: p.packageFile, filename: p.fileName } };
        else if (r2 && p.remoteKey) {
          const buf = await r2.getBuffer(p.remoteKey).catch((e) => { console.error('[r2]', e.message); return null; });
          if (buf) files = { document: { buffer: buf, filename: p.fileName } };
        }
      }
      if (cached || files) {
        const r = await tgSafe('sendDocument', { chat_id: order.user_id, document: cached || undefined, caption: text, parse_mode: 'HTML', reply_markup: kb }, files);
        if (r?.document?.file_id) { await db.putCache(cacheKey, r.document.file_id); sent = true; }
      }
    }
    if (!sent) {
      const r = await tgSafe('sendMessage', { chat_id: order.user_id, text: link ? text : text + `\n\n⏳ Yuklab olish havolasi tayyorlanmoqda, admin yuboradi.`, parse_mode: 'HTML', reply_markup: kb });
      sent = !!r && !!link;
    }
    await db.setDelivered(order.id, sent);
    if (!sent) await notifyAdmins(`⚠️ Buyurtma #${order.id} (${esc(p.name)}) yetkazilmadi: PUBLIC_URL (https) sozlanmagan yoki fayl 49MB dan katta. Sozlagach /redeliver ${order.id}`);
    return sent;
  }

  async function notifyAdmins(text, extra = {}) {
    for (const id of adminIds()) await tgSafe('sendMessage', { chat_id: id, text, parse_mode: 'HTML', ...extra });
  }

  // after an order turned paid: tell the inviter about the bonus
  async function afterPaid(r) {
    if (r?.bonus > 0 && r.referrerId) {
      const o = r.order;
      const p = o && product(o.product_id);
      await tgSafe('sendMessage', { chat_id: r.referrerId, parse_mode: 'HTML', text: `💸 <b>Referal bonus!</b>\n<blockquote>Do'stingiz <b>${p ? esc(p.name) : 'plagin'}</b> sotib oldi.</blockquote>\nBalansingizga <b>+${fmt(r.bonus)} so'm</b> tushdi.` });
    }
  }

  async function completeOrder(orderId, chargeId) {
    const r = await db.markPaid(orderId, chargeId);
    if (r.transitioned) await afterPaid(r);
    const fresh = await db.getOrder(orderId);
    if (fresh && !fresh.delivered) await deliver(fresh);
    return fresh;
  }

  async function finishBalancePurchase(r) {
    await afterPaid(r);
    const fresh = await db.getOrder(r.order.id);
    await deliver(fresh);
    return fresh;
  }

  return {
    catalog, init, product, products, manifest, r2, publicUrl, httpsUrl, adminIds, isAdmin, cardText, owns, refPercent,
    starsOrderFor, invoiceLink, sendInvoice, cardOrderFor, cardInstructions, deliver, completeOrder, finishBalancePurchase,
    notifyAdmins, tgSafe, DOC_LIMIT,
  };
}
