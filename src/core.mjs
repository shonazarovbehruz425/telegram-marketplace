import fs from 'node:fs';
import path from 'node:path';
import { aspectOf } from './imgsize.mjs';
import { FORMATS, guessFormat } from './format.mjs';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const fmt = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const DOC_LIMIT = 49 * 1024 * 1024;
export const PROMO_ERR = {
  notfound: 'Bunday promokod topilmadi. Kodni tekshirib qayta kiriting.', inactive: "Bu promokod o'chirilgan.", notstarted: 'Bu promokod hali boshlanmagan.',
  expired: 'Bu promokodning muddati tugagan.', exhausted: 'Bu promokodning foydalanish limiti tugagan.', used: 'Siz bu promokodni allaqachon ishlatgansiz.',
  audience: 'Bu promokod siz uchun emas.', blocked: 'Akkaunt bloklangan.', limited: "Juda ko'p noto'g'ri urinish. 10 daqiqadan keyin qayta urinib ko'ring.",
};
export const promoReward = (r) => [r.stars > 0 ? `${fmt(r.stars)} ⭐` : '', r.uzs > 0 ? `${fmt(r.uzs)} so'm` : ''].filter(Boolean).join(' + ');
export const ORDER_TTL_SEC = 2 * 60 * 60; // unpaid orders are cancelled after 2 hours
const ORDER_TTL_TEXT = '2 soat';

export function createCore({ db, tg, env, root, r2 = null, storage = null }) {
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

  // A product = database row (name, texts, prices, uploaded files) with catalog.json / packages.json / data/previews as legacy fallbacks.
  function product(id) {
    const row = db.getProduct(id);
    if (!row) return null;
    const c = byId.get(id) || {};
    const lm = manifest()[id]?.package;
    const rm = r2 ? remote()[id] : null;
    const localFile = lm?.file && fs.existsSync(lm.file) ? lm.file : '';
    const upKey = row.pkg_key || '';
    const meta = upKey ? { size: Number(row.pkg_size) || 0, sha256: row.pkg_sha256 || '', fileName: row.pkg_name || '' } : (rm || lm || {});
    const legacyPrev = path.join(dataDir, 'previews', `${id}.mp4`);
    const legacyPoster = path.join(dataDir, 'previews', `${id}.jpg`);
    const hasLegacy = fs.existsSync(legacyPrev) && fs.existsSync(legacyPoster);
    const hasUp = !!(row.preview_key && row.poster_key);
    const aspect = Number(row.aspect) || (!hasUp && hasLegacy ? fileAspect(legacyPoster) : 0) || 0;
    const packageFile = upKey ? '' : localFile;
    const remoteKey = upKey || rm?.key || '';
    return {
      id,
      name: row.name || c.name || id,
      category: row.category ?? c.category ?? 'Boshqa',
      version: row.version ?? c.version ?? '1.0.0',
      tagline: row.tagline ?? c.tagline ?? '',
      description: row.description ?? c.description ?? '',
      features: Array.isArray(row.features) && row.features.length ? row.features : (c.features || []),
      price_stars: row.price_stars,
      price_uzs: row.price_uzs,
      active: !!row.active,
      sort_order: row.sort_order || 0,
      custom: !!row.custom,
      hasPreview: hasUp || hasLegacy,
      available: !!(row.active && (hasUp || hasLegacy) && (packageFile || remoteKey)),
      size: meta.size || 0,
      sha256: meta.sha256 || '',
      fileName: meta.fileName || '',
      packageFile,
      remoteKey,
      previewKey: hasUp ? row.preview_key : '',
      posterKey: hasUp ? row.poster_key : '',
      previewFile: !hasUp && hasLegacy ? legacyPrev : '',
      posterFile: !hasUp && hasLegacy ? legacyPoster : '',
      previewSize: Number(row.preview_size) || 0,
      format: FORMATS.includes(row.format) ? row.format : (FORMATS.includes(c.format) ? c.format : guessFormat(aspect)),
      aspect,
      mediaVer: Math.floor(new Date(row.updated_at || 0).getTime() / 1000),
    };
  }
  // aspect ratio of a local poster file (read once per file version)
  const aspectCache = new Map();
  function fileAspect(file) {
    try {
      const mt = fs.statSync(file).mtimeMs; const hit = aspectCache.get(file);
      if (hit && hit.mt === mt) return hit.a;
      const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(65536); const n = fs.readSync(fd, buf, 0, 65536, 0); fs.closeSync(fd);
      const a = aspectOf(buf.subarray(0, n)) || 0;
      aspectCache.set(file, { mt, a }); return a;
    } catch { return 0; }
  }
  const allProducts = () => db.allProducts().map((r) => product(r.id)).filter(Boolean);
  const products = () => allProducts().filter((p) => p.available);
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
    if (open && open.amount === p.price_stars) { await db.renewOrder(open.id); return open; }
    const id = await db.createOrder(userId, productId, 'stars', p.price_stars, 'XTR', 'pending');
    return db.getOrder(id);
  }

  function invoiceParams(order) {
    const p = product(order.product_id);
    return {
      title: p.name.slice(0, 32),
      description: `${p.tagline}\n🆔 To'lov ID: ${order.public_id}\n⏳ ${ORDER_TTL_TEXT} ichida to'lang, aks holda bekor qilinadi.`.slice(0, 255),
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

  // ---------- Stars wallet top-up (invoice payload "t:<userId>:<stars>") ----------
  const TOPUP_MIN = 10, TOPUP_MAX = 25000, TOPUP_PRESETS = [50, 100, 250, 500, 1000];
  const validTopup = (n) => Number.isInteger(n) && n >= TOPUP_MIN && n <= TOPUP_MAX;
  const topupParams = (userId, stars) => ({
    title: "Stars hisobini to'ldirish",
    description: `Hisobingizga ${stars} ⭐ qo'shiladi. Keyin plaginlarni shu hisobdan bir bosishda sotib olasiz.`,
    payload: `t:${userId}:${stars}`,
    currency: 'XTR',
    prices: [{ label: `${stars} Stars`.slice(0, 32), amount: stars }],
  });
  const topupLink = (userId, stars) => tg.call('createInvoiceLink', topupParams(userId, stars));
  const sendTopupInvoice = (chatId, userId, stars) => tg.call('sendInvoice', {
    chat_id: chatId, ...topupParams(userId, stars),
    reply_markup: { inline_keyboard: [[{ text: `⭐ ${stars} Stars to'lash`, pay: true, style: 'success' }], [{ text: '⬅️ Orqaga', callback_data: 'tu' }]] },
  });

  // promo redeem with brute-force guard: 8 wrong codes in 10 minutes -> 10 minutes pause
  const promoTries = new Map();
  async function redeemPromo(userId, code) {
    const t = promoTries.get(userId);
    if (t && t.n >= 8 && Date.now() - t.t < 600000) return { error: 'limited' };
    const r = await db.redeemPromo(userId, code);
    if (r.error === 'notfound') { const x = t && Date.now() - t.t < 600000 ? t : { n: 0, t: Date.now() }; x.n++; promoTries.set(userId, x); }
    else if (!r.error) promoTries.delete(userId);
    return r;
  }

  async function cardOrderFor(userId, productId) {
    const p = product(productId);
    const open = await db.latestAwaiting(userId);
    if (open && open.product_id === productId && open.amount === p.price_uzs) { await db.renewOrder(open.id); return open; }
    const id = await db.createOrder(userId, productId, 'card', p.price_uzs, 'UZS', 'awaiting_receipt');
    return db.getOrder(id);
  }

  function cardInstructions(order) {
    const p = product(order.product_id);
    return `💳 <b>Karta orqali to'lov</b>\n\n📦 <b>${esc(p.name)}</b> · <i>v${p.version}</i>\n💰 Summa: <b>${fmt(order.amount)} so'm</b>\n🆔 To'lov ID: <code>${order.public_id}</code>\n\n<blockquote>${esc(cardText())}</blockquote>\n\n<b>Qanday to'lanadi:</b>\n1️⃣ Kartaga <b>${fmt(order.amount)} so'm</b> o'tkazing (izohga <code>${order.public_id}</code> yozing)\n2️⃣ <b>Chek rasmini</b> shu chatga yuboring\n3️⃣ Admin tasdiqlaydi - fayl avtomatik keladi\n\n⏳ <b>${ORDER_TTL_TEXT}</b> ichida to'lanmasa, buyurtma <b>avtomatik bekor qilinadi</b>.`;
  }

  // ---------- payment timeout (2 hours) ----------
  async function sweepExpired() {
    const rows = await db.expireStale(ORDER_TTL_SEC);
    for (const o of rows) {
      const p = product(o.product_id);
      const why = o.method === 'card' ? `Chek ${ORDER_TTL_TEXT} ichida yuborilmadi` : `${ORDER_TTL_TEXT} ichida to'lov qilinmadi`;
      await tgSafe('sendMessage', {
        chat_id: o.user_id, parse_mode: 'HTML',
        text: `⏰ <b>Buyurtma bekor qilindi</b>\n\n🆔 To'lov ID: <code>${o.public_id}</code>\n📦 <b>${p ? esc(p.name) : esc(o.product_id)}</b>\n<blockquote>${why}, shuning uchun buyurtma avtomatik bekor qilindi.</blockquote>\n<i>Xohlasangiz, qaytadan buyurtma bering. Agar to'lov qilgan bo'lsangiz, admin bilan bog'lanib shu ID ni ayting.</i>`,
        reply_markup: { inline_keyboard: [[{ text: '🔄 Qayta buyurtma berish', callback_data: `p:${o.product_id}`, style: 'success' }], [{ text: '📦 Katalog', callback_data: 'pg:0' }]] },
      });
    }
    if (rows.length) console.log(`[orders] cancelled ${rows.length} expired order(s)`);
    return rows;
  }
  function startSweeper() {
    const run = () => sweepExpired().catch((e) => console.error('[sweeper]', e.message));
    run();
    setInterval(run, 60000).unref();
  }

  // ---------- delivery ----------
  // opts.edit = { chat_id, message_id }: turn that very message (e.g. the purchases list) into the file instead of sending a new one
  async function deliver(order, opts = {}) {
    const p = product(order.product_id);
    if (!p) return false;
    const token = await db.createDownload(order);
    const base = httpsUrl();
    const link = base ? `${base}/dl/${token}` : '';
    const sizeMb = (p.size / 1048576).toFixed(1);
    let text = `✅ <b>To'lov qabul qilindi - rahmat!</b>\n\n📦 <b>${esc(p.name)}</b> · <i>v${p.version}</i> · ${sizeMb} MB\n🆔 To'lov ID: <code>${order.public_id}</code>\n🔐 SHA-256: <code>${p.sha256.slice(0, 16)}…</code>\n\n<b>O'rnatish:</b>\n<blockquote>1. ZIP faylni kompyuteringizga yuklab oling\n2. Uni <b>arxivdan chiqaring</b> (o'ng tugma - Extract / Barchasini chiqarish)\n3. Chiqqan papkadagi <code>INSTALL.md</code> (yoki <code>README.md</code>) ni AI agentingizga ko'rsating - u o'zi o'rnatadi</blockquote>`;
    if (link) text += `\n\n⬇️ <i>Havola 7 kun amal qiladi (10 martagacha).</i>`;
    const edit = opts.edit;
    // the catalog's back button returns to this very file card (dm:<order>)
    const toCatalog = { text: '📦 Katalog', callback_data: `pg:0:dm:${order.id}` };
    const nav = edit ? [{ text: '⬅️ Xaridlarim', callback_data: 'mb' }, toCatalog] : [toCatalog, { text: '🧾 Xaridlarim', callback_data: 'my' }];
    const kb = { inline_keyboard: [...(link ? [[{ text: '⬇️ Yuklab olish', url: link }]] : []), nav] };
    let sent = false;
    if (p.size <= DOC_LIMIT) {
      const cacheKey = `pkg:${p.id}:${p.sha256}`;
      const cached = db.getCache(cacheKey);
      let files = null;
      if (!cached) {
        if (p.packageFile) files = { document: { path: p.packageFile, filename: p.fileName } };
        else if (storage && p.remoteKey) {
          const buf = await storage.getBuffer(p.remoteKey).catch((e) => { console.error('[storage]', e.message); return null; });
          if (buf) files = { document: { buffer: buf, filename: p.fileName } };
        }
      }
      if (cached || files) {
        if (edit) {
          const r = await tgSafe('editMessageMedia', { chat_id: edit.chat_id, message_id: edit.message_id, media: { type: 'document', media: cached || 'attach://document', caption: text, parse_mode: 'HTML' }, reply_markup: kb }, files);
          if (r?.document?.file_id) { await db.putCache(cacheKey, r.document.file_id); sent = true; }
        }
        if (!sent) {
          const r = await tgSafe('sendDocument', { chat_id: order.user_id, document: cached || undefined, caption: text, parse_mode: 'HTML', reply_markup: kb }, files);
          if (r?.document?.file_id) { await db.putCache(cacheKey, r.document.file_id); sent = true; }
        }
      }
    }
    if (!sent && edit && link) {
      // big file: the same message becomes the download-link card
      sent = !!(await tgSafe('editMessageText', { chat_id: edit.chat_id, message_id: edit.message_id, text, parse_mode: 'HTML', reply_markup: kb }));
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
    return db.getOrder(orderId); // re-read: `delivered` changes inside deliver()
  }

  async function finishBalancePurchase(r) {
    await afterPaid(r);
    const fresh = await db.getOrder(r.order.id);
    await deliver(fresh);
    return fresh;
  }

  return {
    catalog, init, product, products, allProducts, manifest, r2, storage, publicUrl, httpsUrl, adminIds, isAdmin, cardText, owns, refPercent,
    redeemPromo, starsOrderFor, invoiceLink, sendInvoice, TOPUP_MIN, TOPUP_MAX, TOPUP_PRESETS, validTopup, topupLink, sendTopupInvoice, cardOrderFor, cardInstructions, deliver, completeOrder, finishBalancePurchase,
    notifyAdmins, tgSafe, DOC_LIMIT, sweepExpired, startSweeper, ORDER_TTL_SEC, ORDER_TTL_TEXT,
  };
}
