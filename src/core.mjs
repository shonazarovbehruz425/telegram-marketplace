import fs from 'node:fs';
import path from 'node:path';
import { aspectOf } from './imgsize.mjs';
import { FORMATS, guessFormat } from './format.mjs';

import { esc, fmt } from './util.mjs';
import { tr } from './i18n.mjs';
import { isSection, SECTION_DELIVERIES, isStockDelivery, isRepeatableSection } from './sections.mjs';
export { esc, fmt };
const DOC_LIMIT = 49 * 1024 * 1024;
export const ORDER_TTL_SEC = 2 * 60 * 60; // unpaid orders are cancelled after 2 hours
// How long a stock item is held for an UNPAID order (Stars invoice / card transfer without a receipt yet). Deliberately much shorter than the order:
// the hold is re-taken when it matters (pre-checkout, receipt upload), so a long hold would only let one customer park the shelf.
export const STOCK_TTL_SEC = 30 * 60;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const soldOutError = () => Object.assign(new Error('sold out'), { code: 'SOLD_OUT' });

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
    const section = isSection(row.section) ? row.section : 'plugin';
    const isPlugin = section === 'plugin';
    const delivery = SECTION_DELIVERIES[section].includes(row.delivery) ? row.delivery : SECTION_DELIVERIES[section][0];
    const stockBased = isStockDelivery(delivery);
    const stockMode = row.stock_mode === 'shared' ? 'shared' : 'unique';
    const localFile = lm?.file && fs.existsSync(lm.file) ? lm.file : '';
    const upKey = row.pkg_key || '';
    const meta = upKey ? { size: Number(row.pkg_size) || 0, sha256: row.pkg_sha256 || '', fileName: row.pkg_name || '' } : (rm || lm || {});
    const legacyPrev = path.join(dataDir, 'previews', `${id}.mp4`);
    const legacyPoster = path.join(dataDir, 'previews', `${id}.jpg`);
    // plugins need preview AND poster together (legacy seed files included); programs / AI products: each one is optional on its own
    const hasLegacy = isPlugin && fs.existsSync(legacyPrev) && fs.existsSync(legacyPoster);
    const hasUp = isPlugin && !!(row.preview_key && row.poster_key);
    const aspect = Number(row.aspect) || (!hasUp && hasLegacy ? fileAspect(legacyPoster) : 0) || 0;
    const packageFile = upKey ? '' : localFile;
    const remoteKey = upKey || rm?.key || '';
    const previewKey = isPlugin ? (hasUp ? row.preview_key : '') : (row.preview_key || '');
    const posterKey = isPlugin ? (hasUp ? row.poster_key : '') : (row.poster_key || '');
    const hasPreview = isPlugin ? hasUp || hasLegacy : !!previewKey;
    const hasCover = isPlugin ? hasUp || hasLegacy : !!posterKey;
    const hasFile = !!(packageFile || remoteKey);
    const counts = stockBased ? db.stockCounts(id) : null;
    const hasShared = !!row.shared_data;
    // a shared payload that the current STOCK_KEY cannot open must not be sold (the buyer would pay and get nothing)
    const sharedOk = hasShared && db.sharedOk(id);
    // "configured" = there is something to sell (shared payload, or at least one stock row has ever been uploaded)
    const configured = stockBased && (stockMode === 'shared' ? hasShared : counts.total > 0 || hasShared);
    let available; let listed;
    if (isPlugin) { available = !!(row.active && (hasUp || hasLegacy) && hasFile); listed = available; }
    else if (!stockBased) { available = !!(row.active && hasFile); listed = available; }
    else { available = !!(row.active && (stockMode === 'shared' ? sharedOk : counts.available > 0)); listed = !!(row.active && configured); }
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
      hasPreview,
      hasCover,
      available,
      listed,
      soldOut: listed && !available,
      // can an order be started right now? (a sold-out unique-stock product stays "purchasable": the reservation itself decides, atomically)
      purchasable: stockBased ? !!(row.active && configured && (stockMode !== 'shared' || sharedOk)) : available,
      section,
      delivery,
      stockBased,
      stockMode: stockBased ? stockMode : 'unique',
      duration: row.duration || '',
      instructions: row.instructions || '',
      hasShared,
      repeatable: isRepeatableSection(section),
      stock: counts ? { available: counts.available, reserved: counts.reserved, sold: counts.sold } : null,
      unreadable: stockBased ? (stockMode === 'shared' ? (hasShared && !sharedOk ? 1 : 0) : db.unreadableCount(id)) : 0,   // items / payload the current STOCK_KEY cannot open (not for sale)
      size: meta.size || 0,
      sha256: meta.sha256 || '',
      fileName: meta.fileName || '',
      packageFile,
      remoteKey,
      previewKey,
      posterKey,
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
  // products customers can see (sold-out subscriptions included), sorted; section = 'plugin' | 'program' | 'ai' (omit = all)
  const listedProducts = (section) => allProducts().filter((p) => p.listed && (!section || p.section === section));
  const cardText = () => db.getSetting('card_text');
  // repeatable (AI) products can be bought again and again: nobody "owns" them in the one-purchase sense
  const owns = async (userId, productId) => !isRepeatableSection(db.getProduct(productId)?.section) && !!(await db.paidOrderFor(userId, productId));
  // the `files` argument of sendPhoto for a product's cover image, or null (async: the image may live in object storage)
  async function coverUpload(p) {
    if (!p?.hasCover) return null;
    if (p.posterFile) return { photo: { path: p.posterFile, filename: `${p.id}.jpg` } };
    if (!p.posterKey || !storage) return null;
    const filename = p.posterKey.split('/').pop() || `${p.id}.jpg`;
    try {
      const loc = storage.locate(p.posterKey);
      if (loc.file) return { photo: { path: loc.file, filename } };
    } catch { /* fall through to a buffer */ }
    const buf = await storage.getBuffer(p.posterKey).catch((e) => { console.error('[cover]', e.message); return null; });
    return buf ? { photo: { buffer: buf, filename } } : null;
  }
  // stock overview for the admin (dashboard): unique-stock products only
  const stockSummary = () => allProducts().filter((p) => p.stockBased && p.stockMode === 'unique')
    .map((p) => ({ id: p.id, name: p.name, section: p.section, available: p.stock.available, reserved: p.stock.reserved, sold: p.stock.sold }));
  const refPercent = () => Number(db.getSetting('referral_percent') ?? 10);

  const tgSafe = async (method, params, files) => {
    try { return await tg.call(method, params, files); } catch (e) { console.error('[tg]', e.message); return null; }
  };

  // "find the open order or create it" must not interleave for one customer (a double tap, the bot and the Mini App at once): two racers would
  // each create an order and each cancel the other. One queue per customer (this process is the only writer of orders).
  const queues = new Map();
  async function serial(key, fn) {
    const prev = queues.get(key) || Promise.resolve();
    let done; const gate = new Promise((r) => { done = r; });
    const tail = prev.then(() => gate);
    queues.set(key, tail);
    await prev;
    try { return await fn(); } finally { done(); if (queues.get(key) === tail) queues.delete(key); }
  }

  // ---------- orders / payments ----------
  // Stars / card orders of a unique-stock product RESERVE their item right away (SOLD_OUT when none is left) and renew the hold when reused.
  // A customer holds at most ONE unpaid reservation at a time (exclusive): a new one frees the previous ones, so no account can pin the shelf.
  const hold = (orderId, productId) => db.reserveStock(orderId, productId, STOCK_TTL_SEC, { exclusive: true });
  const starsOrderFor = (userId, productId) => serial(`ord:${userId}`, async () => {
    const p = product(productId);
    const stocked = p.stockBased && p.stockMode === 'unique';
    const open = await db.openStarsOrder(userId, productId);
    if (open && open.amount === p.price_stars) {
      if (stocked && !(await hold(open.id, productId))) throw soldOutError();
      await db.renewOrder(open.id);
      return open;
    }
    const id = await db.createOrder(userId, productId, 'stars', p.price_stars, 'XTR', 'pending');
    if (stocked && !(await hold(id, productId))) { await db.dropOrder(id); throw soldOutError(); }
    return db.getOrder(id);
  });

  // can this order be paid right now? (bot pre-checkout) Stock products: the order must still hold - or be able to take - an item.
  async function canPay(order) {
    const p = product(order.product_id);
    if (!p || !p.active) return false;
    if (p.stockBased) {
      if (!p.purchasable) return false;
      return p.stockMode === 'shared' ? p.hasShared : !!(await hold(order.id, p.id));
    }
    return p.available;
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
      prices: [{ label: (p.section === 'plugin' ? `${p.name} v${p.version}` : p.name).slice(0, 32), amount: order.amount }],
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

  const cardOrderFor = (userId, productId) => serial(`ord:${userId}`, async () => {
    const p = product(productId);
    const stocked = p.stockBased && p.stockMode === 'unique';
    const open = await db.latestAwaiting(userId);
    if (open && open.product_id === productId && open.amount === p.price_uzs) {
      if (stocked && !(await hold(open.id, productId))) throw soldOutError();
      await db.renewOrder(open.id);
      return open;
    }
    // a customer coming back to a product after another card order (the "open" lookup above only sees their LATEST unpaid card order)
    // replaces their older unpaid card order of this product FIRST: that older order may hold the very item this one needs
    if (stocked) await db.supersedeCardOrders(userId, productId, 0);
    const id = await db.createOrder(userId, productId, 'card', p.price_uzs, 'UZS', 'awaiting_receipt');
    if (stocked && !(await hold(id, productId))) { await db.dropOrder(id); throw soldOutError(); }
    return db.getOrder(id);
  });

  function cardInstructions(order, lang) {
    const p = product(order.product_id);
    const t = tr(lang);
    return t.card_instr(p.name, p.section === 'ai' ? '' : p.version, order.amount, order.public_id, cardText(), t.ttl);   // subscriptions have no version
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
        reply_markup: { inline_keyboard: [[{ text: t.btn_reorder, callback_data: `p:${o.product_id}`, style: 'success' }], [{ text: t.btn_catalog, callback_data: 'cs' }]] },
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
  // (items - account / link / text - are always sent as a NEW protected message; see deliverItem)
  async function deliver(order, opts = {}) {
    const p = product(order.product_id);
    if (!p) return false;
    return p.stockBased ? deliverItem(order, p, opts) : deliverFile(order, p, opts);
  }

  // account | link | text: one protected text message holding the item bound to this order (re-delivery = the SAME item)
  async function deliverItem(order, p, opts = {}) {
    const t = tr(await langOf(order.user_id));
    const edit = opts.edit;
    const toCatalog = { text: t.btn_catalog, callback_data: `cs:dm:${order.id}` };   // the section chooser; its back button returns to this delivery
    const nav = edit ? [{ text: t.btn_my_back, callback_data: 'mb' }, toCatalog] : [toCatalog, { text: t.btn_my, callback_data: 'my' }];
    const reply_markup = { inline_keyboard: [nav] };
    const item = await db.itemFor(order);
    if (!item.fields) {
      // never send garbage: the buyer is told the admin will send it, the admins learn why (no credentials in any of it)
      await tgSafe('sendMessage', { chat_id: order.user_id, text: t.deliver_unreadable(p.name, order.public_id), parse_mode: 'HTML', protect_content: true, reply_markup });
      await db.setDelivered(order.id, false);
      await notifyAdmins(item.unreadable
        ? `🔑 Buyurtma #${order.id} (${esc(p.name)}) yuborilmadi: kalit mos kelmadi (STOCK_KEY o'zgargan yoki yo'q) - ma'lumotni ochib bo'lmadi. To'g'ri kalitni qaytaring, so'ng /redeliver ${order.id}`
        : `⚠️ Buyurtma #${order.id} (${esc(p.name)}) yuborilmadi: unga bog'langan zaxira elementi topilmadi. Qo'lda yuboring.`);
      return false;
    }
    const kind = p.delivery;
    const text = t.deliver_item(p.name, p.duration, order.public_id, kind, item.fields, p.instructions);
    let sent = false;
    if (text.length <= 4000) {
      sent = !!(await tgSafe('sendMessage', { chat_id: order.user_id, text, parse_mode: 'HTML', protect_content: true, link_preview_options: { is_disabled: true }, reply_markup }));
    } else {
      // absurdly long fields: header + one message per field (credentials are never truncated)
      const L = t.item_labels;
      const parts = (kind === 'account' ? [['login', L.login], ['password', L.password]] : kind === 'link' ? [['link', L.link]] : [['text', L.text]]).filter(([k]) => item.fields[k]);
      if (item.fields.note) parts.push(['note', L.note]);
      let ok = !!(await tgSafe('sendMessage', { chat_id: order.user_id, text: t.deliver_item_head(p.name, p.duration, order.public_id), parse_mode: 'HTML', protect_content: true }));
      for (let i = 0; i < parts.length; i++) {
        const last = i === parts.length - 1;
        ok = !!(await tgSafe('sendMessage', { chat_id: order.user_id, text: t.deliver_item_part(parts[i][1], item.fields[parts[i][0]], last), parse_mode: 'HTML', protect_content: true, ...(last ? { reply_markup } : {}) })) && ok;
      }
      sent = ok;
    }
    if (sent && edit) await tgSafe('deleteMessage', { chat_id: edit.chat_id, message_id: edit.message_id });   // the purchases list this was opened from
    await db.setDelivered(order.id, sent);
    if (!sent) await notifyAdmins(`⚠️ Buyurtma #${order.id} (${esc(p.name)}) yetkazilmadi: Telegram xabarni qabul qilmadi (mijoz botni to'xtatgan bo'lishi mumkin). Keyin /redeliver ${order.id}`);
    return sent;
  }

  async function deliverFile(order, p, opts = {}) {
    const token = await db.createDownload(order);
    const base = httpsUrl();
    const link = base ? `${base}/dl/${token}` : '';
    const sizeMb = (p.size / 1048576).toFixed(1);
    const t = tr(await langOf(order.user_id));
    let text = p.section === 'plugin' ? t.deliver(p.name, p.version, sizeMb, order.public_id, p.sha256.slice(0, 16))
      : t.deliver_program(p.name, p.version, sizeMb, order.public_id, p.sha256.slice(0, 16));
    if (link) text += `\n\n${t.deliver_link_note}`;
    const edit = opts.edit;
    // the catalog's back button returns to this very file card (dm:<order>)
    const toCatalog = { text: t.btn_catalog, callback_data: `cs:dm:${order.id}` };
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
    // the seller's instructions of a program travel as their own message (a document caption holds only 1024 characters)
    if (sent && p.section !== 'plugin' && p.instructions) await tgSafe('sendMessage', { chat_id: order.user_id, text: t.deliver_instructions(p.instructions), parse_mode: 'HTML' });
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

  // After the sale of a unique-stock item: tell the admins when the shelf is (almost) empty. Never mentions an item's content.
  async function stockAlert(productId) {
    try {
      const p = product(productId);
      if (!p || !p.stockBased || p.stockMode !== 'unique' || !p.active) return;
      const n = p.stock.available;
      if (n > 2) return;
      await notifyAdmins(n === 0
        ? `🔴 <b>Zaxira tugadi</b>: ${esc(p.name)}\nYangi akkaunt / kalit qo'shing: admin panel - Mahsulotlar - Zaxira.`
        : `🟠 <b>Zaxira kam</b>: ${esc(p.name)} - ${n} ta qoldi.`);
    } catch (e) { console.error('[stock alert]', e.message); }
  }

  // The money arrived but no stock item can be given. Stars: refund through Telegram at once (and say so); if even that fails the order
  // goes to 'review' with its charge id so an admin can refund by hand or approve after restocking. Card: stays in 'review'. Grant: cancelled.
  async function onNoStock(orderId, chargeId) {
    const o = await db.getOrder(orderId);
    if (!o) return;
    const p = product(o.product_id);
    const name = p ? p.name : o.product_id;
    const t = tr(await langOf(o.user_id));
    if (o.method === 'stars') {
      const charge = chargeId || o.charge_id;
      // Telegram can hiccup: try three times before giving up and parking the order for a manual refund
      let refunded = false;
      for (let i = 0; charge && !refunded && i < 3; i++) {
        if (i) await sleep(400 * i);
        refunded = !!(await tgSafe('refundStarPayment', { user_id: o.user_id, telegram_payment_charge_id: charge }));
      }
      if (refunded) {
        await db.markRefunded(o.id, charge, 'Zaxira tugagan - Stars qaytarildi');
        await tgSafe('sendMessage', { chat_id: o.user_id, parse_mode: 'HTML', text: t.nostock_refund(name, o.public_id, o.amount) });
        await notifyAdmins(`🟠 <b>Zaxira tugagan</b> · <code>${esc(o.public_id)}</code>\n${esc(name)} · ⭐${fmt(o.amount)} Stars mijozga avtomatik qaytarildi (👤 <code>${o.user_id}</code>).`);
      } else {
        await db.holdOrder(o.id, charge, 'Zaxira tugagan - Stars qaytarilmadi');
        await tgSafe('sendMessage', { chat_id: o.user_id, parse_mode: 'HTML', text: t.nostock_wait(name, o.public_id) });
        await notifyAdmins(`🚨 <b>Zaxira tugagan, Stars qaytarilmadi!</b> · <code>${esc(o.public_id)}</code>\n${esc(name)} · ⭐${fmt(o.amount)} (👤 <code>${o.user_id}</code>)\nCharge: <code>${esc(charge || '-')}</code>\nQo'lda qaytaring yoki zaxira qo'shib buyurtmani tasdiqlang (#${o.id}).`);
      }
    } else if (o.method === 'grant') {
      await db.setStatus(o.id, 'cancelled');
    }
    // card: the admin who pressed "approve" is told by the caller (Zaxira tugagan); the order stays in review for a retry after restocking
  }

  // Marks the order paid and delivers. Throws an error with code 'NO_STOCK' (after the refund / bookkeeping above) when a stock item could not be given.
  async function completeOrder(orderId, chargeId) {
    let r;
    try { r = await db.markPaid(orderId, chargeId); }
    catch (e) {
      if (e?.code === 'NO_STOCK') await onNoStock(orderId, chargeId).catch((err) => console.error('[no-stock]', err.message));
      throw e;
    }
    if (r.transitioned) await afterPaid(r);
    const fresh = await db.getOrder(orderId);
    // one delivery per order: a double click on "approve" (or two callbacks) must not send the same credentials twice
    if (fresh && !fresh.delivered && !delivering.has(orderId)) {
      delivering.add(orderId);
      try { await deliver(fresh); } finally { delivering.delete(orderId); }
    }
    if (r.transitioned) await stockAlert(fresh?.product_id);
    return db.getOrder(orderId); // re-read: `delivered` changes inside deliver()
  }
  const delivering = new Set();

  // The customer paid (card receipt approved) but already owns the one-per-customer product another way: the order is closed, the customer is told,
  // the admins are told to return the money by hand. Never a silent status change.
  async function onDuplicateOwned(orderId) {
    const o = await db.getOrder(orderId);
    if (!o) return;
    const p = product(o.product_id);
    const name = p ? p.name : o.product_id;
    await db.closeOrder(o.id, 'rejected', "Mijozda bu mahsulot allaqachon bor - to'lov qo'lda qaytariladi");
    await tgSafe('sendMessage', { chat_id: o.user_id, parse_mode: 'HTML', text: tr(await langOf(o.user_id)).owned_dup(name, o.public_id) });
    await notifyAdmins(`🟠 <b>Mijozda mahsulot allaqachon bor</b> · <code>${esc(o.public_id)}</code>\n${esc(name)} (👤 <code>${o.user_id}</code>)\nBuyurtma rad etildi, mijozga xabar yuborildi. To'langan summani qo'lda qaytaring.`);
  }

  async function finishBalancePurchase(r) {
    await afterPaid(r);
    const fresh = await db.getOrder(r.order.id);
    await deliver(fresh);
    await stockAlert(fresh?.product_id);
    return fresh;
  }

  return {
    catalog, init, product, products, allProducts, listedProducts, coverUpload, stockSummary, canPay, STOCK_TTL_SEC, manifest, r2, storage, publicUrl, httpsUrl, adminIds, isAdmin, cardText, owns, refPercent,
    redeemPromo, starsOrderFor, invoiceLink, sendInvoice, TOPUP_MIN, TOPUP_MAX, TOPUP_PRESETS, validTopup, topupLink, sendTopupInvoice, cardOrderFor, cardInstructions, deliver, completeOrder, finishBalancePurchase,
    onDuplicateOwned, notifyAdmins, tgSafe, DOC_LIMIT, sweepExpired, startSweeper, ORDER_TTL_SEC, langOf,
  };
}
