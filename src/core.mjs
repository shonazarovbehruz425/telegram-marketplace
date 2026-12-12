import fs from 'node:fs';
import path from 'node:path';
import { aspectOf } from './imgsize.mjs';
import { FORMATS, guessFormat } from './format.mjs';

import { esc, fmt } from './util.mjs';
import { tr } from './i18n.mjs';
export { esc, fmt };
const DOC_LIMIT = 49 * 1024 * 1024;
export const ORDER_TTL_SEC = 2 * 60 * 60; // unpaid orders are cancelled after 2 hours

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
      features: Array.isArray(row.features) ? row.features : (c.features || []),   // an emptied list stays empty (catalog.json only fills NULL)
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

  const langOf = async (userId) => (await db.getUser(userId))?.lang;
  async function invoiceParams(order) {
    const p = product(order.product_id);
    const t = tr(await langOf(order.user_id));
    return {
      title: p.name.slice(0, 32),
      description: t.invoice_desc(p.tagline, order.public_id, t.ttl).slice(0, 255),
      payload: `o:${order.id}`,
      currency: 'XTR',
      prices: [{ label: `${p.name} v${p.version}`.slice(0, 32), amount: order.amount }],
    };
  }
  const invoiceLink = async (order) => tg.call('createInvoiceLink', await invoiceParams(order));
  const sendInvoice = async (chatId, order) => {
    const t = tr(await langOf(order.user_id));
    return tg.call('sendInvoice', {
      chat_id: chatId, ...(await invoiceParams(order)),
      reply_markup: { inline_keyboard: [[{ text: t.pay_btn(order.amount), pay: true, style: 'success' }], [{ text: t.back, callback_data: `p:${order.product_id}` }]] },
    });
  };

  // ---------- Stars wallet top-up (invoice payload "t:<userId>:<stars>") ----------
  const TOPUP_MIN = 10, TOPUP_MAX = 25000, TOPUP_PRESETS = [50, 100, 250, 500, 1000];
  const validTopup = (n) => Number.isInteger(n) && n >= TOPUP_MIN && n <= TOPUP_MAX;
  const topupParams = async (userId, stars) => {
    const t = tr(await langOf(userId));
    return {
      title: t.topup_invoice_title,
      description: t.topup_invoice_desc(stars),
      payload: `t:${userId}:${stars}`,
      currency: 'XTR',
      prices: [{ label: `${stars} Stars`.slice(0, 32), amount: stars }],
    };
  };
  const topupLink = async (userId, stars) => tg.call('createInvoiceLink', await topupParams(userId, stars));
  const sendTopupInvoice = async (chatId, userId, stars) => {
    const t = tr(await langOf(userId));
    return tg.call('sendInvoice', {
      chat_id: chatId, ...(await topupParams(userId, stars)),
      reply_markup: { inline_keyboard: [[{ text: t.pay_btn(stars), pay: true, style: 'success' }], [{ text: t.back, callback_data: 'tu' }]] },
    });
  };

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

  function cardInstructions(order, lang) {
    const p = product(order.product_id);
    const t = tr(lang);
    return t.card_instr(p.name, p.version, order.amount, order.public_id, cardText(), t.ttl);
  }

  // ---------- payment timeout (2 hours) ----------
  async function sweepExpired() {
    const rows = await db.expireStale(ORDER_TTL_SEC);
    for (const o of rows) {
      const p = product(o.product_id);
      const t = tr(await langOf(o.user_id));
      await tgSafe('sendMessage', {
        chat_id: o.user_id, parse_mode: 'HTML',
        text: t.expired(o.public_id, p ? p.name : o.product_id, o.method, t.ttl),
        reply_markup: { inline_keyboard: [[{ text: t.btn_reorder, callback_data: `p:${o.product_id}`, style: 'success' }], [{ text: t.btn_catalog, callback_data: 'pg:0' }]] },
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
    const t = tr(await langOf(order.user_id));
    let text = t.deliver(p.name, p.version, sizeMb, order.public_id, p.sha256.slice(0, 16));
    if (link) text += `\n\n${t.deliver_link_note}`;
    const edit = opts.edit;
    // the catalog's back button returns to this very file card (dm:<order>)
    const toCatalog = { text: t.btn_catalog, callback_data: `pg:0:dm:${order.id}` };
    const nav = edit ? [{ text: t.btn_my_back, callback_data: 'mb' }, toCatalog] : [toCatalog, { text: t.btn_my, callback_data: 'my' }];
    const kb = { inline_keyboard: [...(link ? [[{ text: t.btn_download, url: link }]] : []), nav] };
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
      const r = await tgSafe('sendMessage', { chat_id: order.user_id, text: link ? text : text + `\n\n${t.deliver_pending}`, parse_mode: 'HTML', reply_markup: kb });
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
      const t = tr(await langOf(r.referrerId));
      await tgSafe('sendMessage', { chat_id: r.referrerId, parse_mode: 'HTML', text: t.ref_bonus(p ? p.name : t.plugin_word, r.bonus) });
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
    notifyAdmins, tgSafe, DOC_LIMIT, sweepExpired, startSweeper, ORDER_TTL_SEC, langOf,
  };
}
