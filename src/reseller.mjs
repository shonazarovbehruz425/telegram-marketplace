// Reseller API: AI subscriptions bought ON DEMAND from a wholesale supplier and sold with a fixed markup (default +50 %).
//
// How it plugs in (temporary feature - everything lives here, the rest of the app only calls the 4 hooks below):
//   * the admin picks supplier products (admin -> AI reseller); each becomes a normal 'ai' product row 'rs-<sid>' with delivery 'text'
//     and unique stock. Prices follow the supplier: price_uzs = cost(USDT) x USD rate x (1 + markup), rounded up to 1 000 so'm.
//   * stock is empty on purpose: the moment a customer really pays (Stars pre-checkout, Click Prepare, balance / wallet purchase, card
//     approval, admin gift), ensureFree() buys ONE item from the supplier and stores it as an ordinary stock item - from there the existing
//     machinery reserves, sells, seals, delivers, shows it in "Xaridlarim" and refunds automatically when anything fails.
//   * switching the feature off (admin switch or no RESELLER_API_KEY) hides every 'rs-' product; deleting this file + the hooks removes it.
//
// Hooks used elsewhere: isReseller(productId), supplierOk(productId) (catalog availability), ensureFree(productId) (before a stock item
// is taken), start() (periodic sync). Admin API: overview(), setOn(), setProduct(), saveSettings(), sync().
//
// env: RESELLER_API_KEY (Bearer), RESELLER_API_URL (default https://ssondigitalworks.online/api/reseller)
import crypto from 'node:crypto';
import { esc, fmt } from './util.mjs';

const DEFAULT_URL = 'https://ssondigitalworks.online/api/reseller';
const CBU_URL = 'https://cbu.uz/uz/arkhiv-kursov-valyut/json/USD/';
const SYNC_MS = 3 * 60 * 1000;   // stock / price check every 3 minutes: out-of-stock products disappear, restocked ones come back
const RATE_MS = 6 * 60 * 60 * 1000;

// ---------- tolerant readers: the supplier's JSON shape is not documented, so common field names are all accepted ----------
const pick = (o, keys) => { for (const k of keys) { if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; } return undefined; };
const num = (v) => {
  if (v === undefined || v === null || v === '' || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let t = String(v).trim();
  if (!/\d/.test(t)) return null;   // "unlimited", "yes", "-" -> unknown, never 0
  t = t.replace(/[^\d.,-]/g, '');
  t = t.includes('.') && t.includes(',') ? t.replace(/,/g, '') : t.replace(',', '.');   // 1,234.50 -> 1234.50 ; 4,20 -> 4.20
  const n = Number(t); return Number.isFinite(n) ? n : null;
};
const boolish = (v) => (typeof v === 'boolean' ? v : /^(true|yes|1|available|in_stock|instock)$/i.test(String(v ?? '').trim()) ? true : /^(false|no|0|out_of_stock|soldout|sold_out)$/i.test(String(v ?? '').trim()) ? false : null);
const str = (v, max = 500) => (v === undefined || v === null ? '' : String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max));
const listOf = (data, keys) => {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  for (const k of keys) {
    const v = data[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') { const inner = listOf(v, keys); if (inner.length) return inner; }
  }
  return [];
};
// supplier names may start with an internal tag like "(ps:5340117210747282516)": customers never see it
const TAG = /^\s*[([{]\s*[a-z]{1,5}\s*[:#-]\s*\d{3,}\s*[)\]}]\s*/i;   // (ps:123…) [ps:123…] {pe:123…}
export const cleanName = (v) => str(v, 160).replace(TAG, '').trim().slice(0, 120);
// one supplier product -> { sid, name, description, category, duration, cost, stock, active }
export function normalizeProduct(r) {
  if (!r || typeof r !== 'object') return null;
  const sid = str(pick(r, ['id', 'product_id', 'productId', 'sku', 'code', 'slug']), 120);
  const name = cleanName(pick(r, ['name', 'title', 'product_name', 'productName']));
  const cost = num(pick(r, ['wholesale_price', 'wholesalePrice', 'reseller_price', 'resellerPrice', 'cost', 'price_usdt', 'priceUsdt', 'unit_price', 'unitPrice', 'price', 'amount']));
  if (!sid || !name || !(cost > 0)) return null;
  const stockRaw = pick(r, ['stock', 'quantity', 'qty', 'available_stock', 'availableStock', 'count', 'in_stock', 'inStock', 'available']);
  const b = boolish(stockRaw);
  const stock = b === true ? null : b === false ? 0 : num(stockRaw);   // null = unknown / unlimited
  const status = str(pick(r, ['status', 'state']), 40).toLowerCase();
  const active = !(r.active === false || r.enabled === false || r.is_active === false || ['inactive', 'disabled', 'out_of_stock', 'hidden', 'archived'].includes(status));
  return {
    sid, name, cost,
    description: str(pick(r, ['description', 'desc', 'details', 'info', 'short_description']), 1200),
    category: cleanName(pick(r, ['category', 'category_name', 'type', 'group', 'service'])).slice(0, 60),
    duration: str(pick(r, ['duration', 'period', 'validity', 'term', 'plan']), 40),
    stock, active,
  };
}
export const normalizeProducts = (data) => listOf(data, ['products', 'items', 'data', 'result', 'results', 'catalog']).map(normalizeProduct).filter(Boolean);
export function normalizeBalance(data) {
  if (data === null || data === undefined) return null;
  if (typeof data !== 'object') return num(data);
  const v = pick(data, ['balance', 'available_balance', 'availableBalance', 'amount', 'usdt', 'wallet']);
  if (v !== undefined && typeof v === 'object') return normalizeBalance(v);
  if (v !== undefined) return num(v);
  for (const k of ['data', 'result', 'wallet']) if (data[k] && typeof data[k] === 'object') { const b = normalizeBalance(data[k]); if (b !== null) return b; }
  return null;
}
// What the customer receives, as plain text. Order answers differ between suppliers, so delivered items are taken ONLY from keys that
// clearly mean "the goods" (never from order / result / data / message strings, which may be a status or an id). Objects become readable
// lines: the known credential fields first, then other text fields - never ids, prices, amounts, dates or statuses.
const ITEM_KEYS = ['items', 'deliveries', 'delivery', 'delivered', 'accounts', 'account', 'credentials', 'credential', 'codes', 'code', 'keys', 'key', 'licenses', 'license', 'goods'];
const WRAP_KEYS = ['data', 'result', 'order', 'details', 'response'];
const LABELS = [['login', 'Login'], ['username', 'Login'], ['user', 'Login'], ['email', 'Email'], ['mail', 'Email'], ['password', 'Parol'], ['pass', 'Parol'], ['pwd', 'Parol'],
  ['link', 'Havola'], ['url', 'Havola'], ['invite_link', 'Havola'], ['invite', 'Havola'], ['code', 'Kod'], ['key', 'Kalit'], ['license', 'Litsenziya'], ['license_key', 'Kalit'],
  ['token', 'Token'], ['pin', 'PIN'], ['two_fa', '2FA'], ['twofa', '2FA'], ['recovery', 'Tiklash kodi'], ['expires_at', 'Amal qiladi'], ['expires', 'Amal qiladi'], ['expiry', 'Amal qiladi'], ['valid_until', 'Amal qiladi'], ['note', 'Izoh'], ['notes', 'Izoh'], ['instructions', "Ko'rsatma"], ['instruction', "Ko'rsatma"]];
const LABELED = new Set(LABELS.map(([k]) => k));
const INTERNAL = /(^|_)(id|ids|sku|price|prices|cost|amount|total|sum|currency|fee|charged|balance|date|time|created|updated|at|status|state|qty|quantity|count|stock|product|order|reseller|wholesale|external)($|_)/i;
function itemText(it) {
  if (it === null || it === undefined) return '';
  if (typeof it !== 'object') return str(it, 1800);
  const out = [];
  for (const [k, label] of LABELS) {
    const v = it[k];
    if (v !== undefined && v !== null && v !== '' && typeof v !== 'object') out.push(`${label}: ${str(v, 600)}`);
  }
  for (const [k, v] of Object.entries(it)) {
    if (LABELED.has(k) || INTERNAL.test(k) || v === null || v === '' || typeof v === 'object' || typeof v === 'number' || typeof v === 'boolean') continue;
    out.push(`${k.replace(/_/g, ' ')}: ${str(v, 600)}`);
  }
  return out.join('\n').slice(0, 1800);
}
const SUCCESS = ['completed', 'complete', 'delivered', 'success', 'succeeded', 'done', 'paid', 'fulfilled', 'ok'];
const FAILED = ['failed', 'error', 'cancelled', 'canceled', 'refunded', 'rejected', 'declined'];
const PENDING = ['pending', 'processing', 'queued', 'in_progress', 'waiting', 'created', 'new'];
function findItems(data, depth = 0) {
  if (!data || typeof data !== 'object' || depth > 3) return [];
  for (const k of ITEM_KEYS) {
    const v = data[k];
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) return v.map(itemText).filter((t) => t.length >= 3);
    if (typeof v === 'object') { const inner = findItems(v, depth + 1); if (inner.length) return inner; const one = itemText(v); if (one.length >= 3) return [one]; continue; }
    const t = str(v, 1800); if (t.length >= 3) return [t];
  }
  for (const k of WRAP_KEYS) { const v = data[k]; if (v && typeof v === 'object') { const inner = Array.isArray(v) ? v.map(itemText).filter((t) => t.length >= 3) : findItems(v, depth + 1); if (inner.length) return inner; } }
  return [];
}
const deepPick = (data, keys) => { let cur = data; for (let i = 0; i < 3 && cur && typeof cur === 'object'; i++) { const v = pick(cur, keys); if (v !== undefined && typeof v !== 'object') return v; cur = cur.order || cur.data || cur.result; } return undefined; };
// -> { ok, pending, failed, items[], supplierId, status, error, charged }
export function parseOrder(data) {
  if (!data || typeof data !== 'object') return { ok: false, pending: true, failed: false, items: [], error: 'empty answer' };
  const status = str(deepPick(data, ['status', 'state']), 40).toLowerCase();
  const failed = data.success === false || data.ok === false || FAILED.includes(status);
  const supplierId = str(deepPick(data, ['order_id', 'orderId', 'id']), 120);
  const error = str(pick(data, ['detail', 'error', 'message']), 300);
  const charged = num(deepPick(data, ['charged', 'total', 'total_price', 'amount', 'cost', 'price']));
  const items = failed ? [] : findItems(data);
  const ok = !failed && items.length > 0 && (!status || SUCCESS.includes(status));
  return { ok, failed, pending: !ok && !failed, items, supplierId, status, error, charged };
}

export function createReseller({ env, db, core, fetchImpl = (...a) => fetch(...a), now = () => Date.now() }) {
  const key = String(env.RESELLER_API_KEY || '').trim();
  const base = String(env.RESELLER_API_URL || DEFAULT_URL).trim().replace(/\/+$/, '');
  const st = { catalog: new Map(), balance: null, syncedAt: 0, error: '', rate: null, rateAt: 0, rateSrc: '', map: new Map(), timer: null, syncing: null };

  // ---- settings (admin) ----
  const setting = (k, def) => { const v = db.getSetting(k); return v === undefined || v === null || v === '' ? def : v; };
  const isOn = () => !!key && setting('rs_on', '0') === '1';
  const markup = () => { const n = Number(setting('rs_markup', '50')); return Number.isFinite(n) && n >= 0 && n <= 500 ? n : 50; };
  const manualRate = () => { const n = Number(setting('rs_rate', '')); return Number.isFinite(n) && n > 0 ? n : null; };
  const starUzs = () => { const n = Number(setting('rs_star_uzs', '200')); return Number.isFinite(n) && n >= 1 ? n : 200; };
  const poolMax = () => { const n = Number(setting('rs_pool', '2')); return Number.isInteger(n) && n >= 1 && n <= 50 ? n : 2; };
  const rate = () => manualRate() ?? st.rate ?? (Number(setting('rs_rate_last', '')) || null);
  // the customer price of a supplier cost (USDT): +markup, in so'm rounded UP to 1 000; Stars from the so'm price
  function priceOf(cost) {
    const r = rate();
    if (!r || !(cost > 0)) return null;
    const uzs = Math.ceil((cost * r * (1 + markup() / 100)) / 1000) * 1000;
    return { uzs, stars: Math.max(1, Math.ceil(uzs / starUzs())) };
  }

  // the price customers pay: the admin's own price when set (Stars from it unless given), otherwise the automatic one
  function priceFor(m, it) {
    if (m?.price_uzs > 0) return { uzs: m.price_uzs, stars: m.price_stars > 0 ? m.price_stars : Math.max(1, Math.ceil(m.price_uzs / starUzs())), custom: true };
    const a = it ? priceOf(it.cost) : null;
    return a ? { ...a, custom: false } : null;
  }

  // ---- HTTP ----
  async function call(action, { method = 'GET', body, timeout = 20000 } = {}) {
    const r = await fetchImpl(`${base}?action=${encodeURIComponent(action)}`, {
      method, headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
    });
    const data = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error(str(data?.detail || data?.error || data?.message || `HTTP ${r.status}`, 200)), { status: r.status, data });
    return data;
  }
  async function fetchRate() {
    if (now() - st.rateAt < RATE_MS && st.rate) return;
    try {
      const r = await fetchImpl(CBU_URL, { signal: AbortSignal.timeout(10000) });
      const j = await r.json();
      const v = num(Array.isArray(j) ? j[0]?.Rate : j?.Rate);
      if (v > 1000) { st.rate = v; st.rateAt = now(); st.rateSrc = 'cbu'; await db.setSetting('rs_rate_last', String(v)); }
    } catch (e) { console.error('[reseller rate]', e.message); }
  }

  // ---- our products ('rs-<sid>') ----
  const pidOf = (sid) => `rs-${String(sid).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || crypto.createHash('sha1').update(String(sid)).digest('hex').slice(0, 10)}`;
  async function loadMap() { st.map = new Map((await db.resellerMap()).map((r) => [r.product_id, r])); }
  const isReseller = (productId) => st.map.has(productId);
  const sidOf = (productId) => st.map.get(productId)?.sid;
  // can a NEW item be bought for this product right now? (feature on, product picked, supplier sells it, our API balance covers it)
  function supplierOk(productId) {
    const m = st.map.get(productId);
    if (!isOn() || !m || !m.enabled) return false;
    const it = st.catalog.get(m.sid);
    if (!it || !it.active || it.stock === 0) return false;
    if (st.balance !== null && st.balance < it.cost) return false;
    return !!priceFor(m, it);
  }
  // write the supplier's name / price / availability into our products row
  async function applyProduct(m) {
    const it = st.catalog.get(m.sid);
    const p = core.product(m.product_id);
    if (!p) return;
    const price = priceFor(m, it);
    // on sale only while the supplier has it (or an item already waits in our stock): sold out -> hidden, restocked -> back, automatically
    const inStock = !!it && it.active && it.stock !== 0 && (st.balance === null || st.balance >= it.cost);
    const patch = { active: isOn() && m.enabled && !!price && (inStock || (p.stock?.available || 0) > 0) };
    if (it && price) Object.assign(patch, { price_uzs: price.uzs, price_stars: price.stars });   // name / texts are set once; admin edits stay
    if (TAG.test(p.name || '')) patch.name = cleanName(p.name);   // rows created before the tag was stripped
    if (TAG.test(p.category || '')) patch.category = cleanName(p.category) || 'AI';
    const same = Object.entries(patch).every(([k, v]) => (k === 'active' ? p.active === v : p[k] === v));
    if (!same) await db.updateProduct(m.product_id, patch);
  }
  async function applyAll() { for (const m of st.map.values()) await applyProduct(m).catch((e) => console.error('[reseller apply]', m.product_id, e.message)); }

  // The admin's switch follows the supplier: a picked product the supplier no longer has (not listed / inactive / stock 0) is switched
  // OFF by itself, and switched back ON when it returns - only those the sync switched off (auto_off); a product the admin switched
  // off stays off. Runs only on a fresh, non-empty catalog (an API outage never switches anything), and never while items of it
  // still wait in our own stock (they can still be sold). The admins get one message per sync with what changed.
  async function autoSwitch() {
    const off = [], on = [];
    for (const m of st.map.values()) {
      if (!m.product_id) continue;
      const it = st.catalog.get(m.sid);
      const has = !!it && it.active && it.stock !== 0;
      if (m.enabled && !has && !((core.product(m.product_id)?.stock?.available || 0) > 0)) { await db.resellerAuto(m.sid, false, true); off.push(m); }
      else if (!m.enabled && m.auto_off && has) { await db.resellerAuto(m.sid, true, false); on.push(m); }
    }
    if (!off.length && !on.length) return;
    await loadMap();
    const name = (m) => esc(core.product(m.product_id)?.name || m.sid);
    core.notifyAdmins([
      ...(off.length ? [`⏸ <b>Yetkazuvchida tugadi - avtomatik o'chirildi</b>\n${off.map((m) => `• ${name(m)}`).join('\n')}`] : []),
      ...(on.length ? [`▶️ <b>Yetkazuvchida qaytdi - avtomatik yoqildi</b>\n${on.map((m) => `• ${name(m)}`).join('\n')}`] : []),
    ].join('\n\n')).catch?.(() => {});
  }

  // ---- sync: catalog + balance + rate, then our rows ----
  async function sync() {
    if (st.syncing) return st.syncing;
    st.syncing = (async () => {
      await loadMap();
      if (!key) { st.error = "RESELLER_API_KEY sozlanmagan"; await applyAll(); return; }
      await fetchRate();
      let fresh = false;
      try {
        const [prods, bal] = await Promise.all([call('products'), call('balance').catch(() => null)]);
        const list = normalizeProducts(prods);
        st.catalog = new Map(list.map((x) => [x.sid, x]));
        st.balance = bal === null ? st.balance : normalizeBalance(bal);
        st.syncedAt = now(); st.error = list.length ? '' : "Mahsulotlar ro'yxati bo'sh yoki formati tanilmadi";
        st.sample = Array.isArray(prods) ? prods[0] : listOf(prods, ['products', 'items', 'data', 'result', 'results', 'catalog'])[0] || prods;
        fresh = list.length > 0;
      } catch (e) { st.error = e.message; console.error('[reseller sync]', e.message); }
      if (fresh) await autoSwitch().catch((e) => console.error('[reseller auto]', e.message));
      await applyAll();
      await reconcile().catch((e) => console.error('[reseller reconcile]', e.message));
    })().finally(() => { st.syncing = null; });
    return st.syncing;
  }

  // ---- buy ONE item from the supplier when no free item is left (called right before a stock item is taken) ----
  // Outcomes: OK -> the item is sealed into reseller_orders, then stocked; a DEFINITE refusal (4xx / failed status) -> 'failed';
  // anything else (timeout, 5xx, unreadable / pending answer) -> 'pending': the supplier MAY have charged us, so the same
  // external_order_id is asked again later (idempotent, never a second charge) until the item arrives. Pending purchases count
  // towards the pool limit, so an unknown outcome can never turn into unlimited spending.
  const busy = new Map();
  async function inQueue(productId, fn) {   // one purchase at a time per product (like core.serial)
    const prev = busy.get(productId) || Promise.resolve();
    let release; const gate = new Promise((r) => { release = r; });
    const tail = prev.then(() => gate);
    busy.set(productId, tail);
    await prev;
    try { return await fn(); } finally { release(); if (busy.get(productId) === tail) busy.delete(productId); }
  }
  const placeOrder = (sid, ext, timeout) => call('order', { method: 'POST', body: { product_id: sid, quantity: 1, external_order_id: ext }, timeout });
  // what came back for one external id -> 'ok' | 'failed' | 'pending'; stocks the item when there is one
  async function settle(ext, productId, cost, data, err) {
    if (err) {
      const definite = err.status && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
      await db.resellerOrderDone(ext, definite ? 'failed' : 'pending', null, err.message);
      return definite ? 'failed' : 'pending';
    }
    const o = parseOrder(data);
    if (o.failed) { await db.resellerOrderDone(ext, 'failed', o.supplierId, o.error || o.status || 'failed'); return 'failed'; }
    if (!o.ok) { await db.resellerOrderDone(ext, 'pending', o.supplierId, o.status ? `holat: ${o.status}` : "javobda mahsulot ma'lumoti topilmadi"); return 'pending'; }
    await db.resellerOrderItem(ext, o.items[0]);   // kept (sealed) before stocking: never lost
    if (o.charged && cost && o.charged > cost * 1.05) priceAlarm(productId, cost, o.charged);
    return stockIt(ext, productId, o.items[0], o.supplierId);
  }
  async function stockIt(ext, productId, text, supplierId) {
    try {
      const r = await db.addStock(productId, [{ text }]);
      if (r.added > 0) { await db.resellerOrderDone(ext, 'ok', supplierId, null); return 'ok'; }
      await db.resellerOrderDone(ext, 'hold', supplierId, "bir xil ma'lumot zaxirada bor - qo'lda tekshiring");
    } catch (e) { await db.resellerOrderDone(ext, 'hold', supplierId, `zaxiraga yozilmadi: ${e.message}`); }
    return 'hold';
  }
  async function ensureFree(productId) {
    if (!isReseller(productId)) return false;
    return inQueue(productId, async () => {
      try {
        if (await db.freeStock(productId) > 0) return true;
        const m = st.map.get(productId);
        if (!m || !supplierOk(productId)) return false;
        if ((await db.unsoldStock(productId)) + (await db.resellerOpenCount(productId)) >= poolMax()) return false;   // abuse / unknown-outcome guard
        const it = st.catalog.get(m.sid);
        const ext = `mk-${productId}-${now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
        await db.resellerOrderStart(ext, productId, m.sid, it.cost);
        // Telegram waits only 10 s for the pre-checkout answer: 7 s for the order, one quick retry of the SAME external id
        const t0 = now(); let data = null; let err = null;
        for (let attempt = 0; attempt < 2 && !data; attempt++) {
          try { data = await placeOrder(m.sid, ext, attempt ? 2500 : 7000); err = null; } catch (e) { err = e; if ((e.status && e.status < 500) || now() - t0 > 3000) break; }
        }
        const res = await settle(ext, productId, it.cost, data, err);
        if (res === 'ok') { if (st.balance !== null) st.balance = Math.max(0, st.balance - it.cost); return true; }
        if (res === 'failed') { await alert(productId, err?.message || parseOrder(data).error || 'rad etildi', ext); sync().catch(() => {}); }
        else await alert(productId, res === 'hold' ? "mahsulot olindi, lekin zaxiraga yozilmadi - qo'lda tekshiring" : 'javob noaniq - qayta so\'raladi (ikkinchi marta pul yechilmaydi)', ext);
        return false;
      } catch (e) { console.error('[reseller order]', productId, e); return false; }
    });
  }
  // every sync: ask again about purchases whose outcome was unknown, re-stock received items; give up (admin alert) after 24 h
  async function reconcile() {
    for (const o of await db.resellerOpen()) {
      try {
        if (o.status === 'hold') {
          const text = db.resellerOrderItemText(o);
          if (text && (await stockIt(o.external_id, o.product_id, text, o.supplier_id)) === 'ok') continue;
        } else {
          let data = null; let err = null;
          try { data = await placeOrder(o.sid, o.external_id, 15000); } catch (e) { err = e; }
          const res = await settle(o.external_id, o.product_id, Number(o.cost), data, err);
          if (res === 'ok' || res === 'failed') continue;
        }
        if ((await db.resellerOrderAge(o.external_id)) > 86400) {
          await db.resellerOrderDone(o.external_id, 'failed', o.supplier_id, '24 soatda hal bo\'lmadi - qo\'lda tekshiring');
          await alert(o.product_id, "24 soat ichida natija olinmadi - yetkazuvchi bilan tekshiring", o.external_id, o.supplier_id);
        }
      } catch (e) { console.error('[reseller reconcile]', o.external_id, e.message); }
    }
  }
  function priceAlarm(productId, cost, charged) {
    const m = st.map.get(productId); const it = m && st.catalog.get(m.sid);
    if (it && charged > it.cost) { it.cost = charged; applyAll().catch(() => {}); }   // re-price at once from the real charge
    core.notifyAdmins(`⚠️ <b>Reseller narxi oshdi</b>: ${esc(core.product(productId)?.name || productId)}\nKutilgan ${cost} $, yechildi ${charged} $. Narx yangilandi.`).catch(() => {});
  }
  const alertAt = new Map();
  async function alert(productId, why, ext, supplierId) {
    const p = core.product(productId);
    await core.notifyAdmins(`🟠 <b>Reseller API: mahsulot olinmadi</b>\n${esc(p?.name || productId)}\nSabab: ${esc(String(why).slice(0, 200))}\nBuyurtma: <code>${esc(ext)}</code>${supplierId ? ` · yetkazuvchi: <code>${esc(supplierId)}</code>` : ''}\nMijozning puli avtomatik qaytariladi. API balansini va yetkazuvchini tekshiring.`).catch(() => {});
    if (st.balance !== null && st.catalog.get(sidOf(productId)) && st.balance < st.catalog.get(sidOf(productId)).cost && now() - (alertAt.get('bal') || 0) > 3600e3) {
      alertAt.set('bal', now());
      await core.notifyAdmins(`💸 <b>Reseller API balansi kam</b>: ${fmt(st.balance)} USDT. Mahsulotlar sotuvdan vaqtincha olindi - balansni to'ldiring.`).catch(() => {});
    }
  }

  // ---- admin ----
  async function overview() {
    await loadMap();
    const items = [...st.catalog.values()].map((it) => {
      const m = [...st.map.values()].find((x) => x.sid === it.sid);
      const price = priceFor(m, it); const auto = priceOf(it.cost);
      const p = m?.product_id ? core.product(m.product_id) : null;
      const shown = p ? { name: p.name, tagline: p.tagline, description: p.description, category: p.category, duration: p.duration, features: p.features, hasCover: p.hasCover, mediaVer: p.mediaVer } : null;
      return { ...it, price, auto, productId: m?.product_id || null, enabled: !!m?.enabled, autoOff: !!m?.auto_off, live: !!m && supplierOk(m.product_id), sold: p?.stock?.sold || 0, shown };
    }).sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
    // picked products the supplier no longer lists
    for (const m of st.map.values()) if (!st.catalog.has(m.sid)) items.push({ sid: m.sid, name: core.product(m.product_id)?.name || m.sid, cost: null, price: null, productId: m.product_id, enabled: m.enabled, autoOff: !!m.auto_off, live: false, missing: true });
    return {
      keySet: !!key, on: isOn(), url: base, error: st.error, syncedAt: st.syncedAt ? Math.floor(st.syncedAt / 1000) : null, balance: st.balance,
      settings: { markup: markup(), rate: manualRate(), autoRate: st.rate, rateUsed: rate(), starUzs: starUzs(), pool: poolMax() },
      stats: await db.resellerStats(), orders: await db.resellerOrders(20), items, sample: st.sample ?? null,
    };
  }
  // the admin's own price for one product ('' / null = back to automatic). Never below the cost: that would sell at a loss.
  async function setPrice(sid, uzsIn, starsIn) {
    await loadMap();
    const m = [...st.map.values()].find((x) => x.sid === sid);
    if (!m || !m.product_id) return { error: 'Avval mahsulotni sotuvga qo\'ying', field: 'sid' };
    const blank = (v) => v === undefined || v === null || String(v).trim() === '';
    const uzs = blank(uzsIn) ? null : Math.round(Number(String(uzsIn).replace(/\s/g, '')));
    const stars = blank(starsIn) ? null : Math.round(Number(String(starsIn).replace(/\s/g, '')));
    if (uzs !== null && !(Number.isFinite(uzs) && uzs >= 1000 && uzs <= 100000000)) return { error: "Narx 1 000 - 100 000 000 so'm bo'lsin", field: 'uzs' };
    if (stars !== null && !(Number.isFinite(stars) && stars >= 1 && stars <= 100000)) return { error: 'Stars narxi 1 - 100 000 bo\'lsin', field: 'stars' };
    if (stars !== null && uzs === null) return { error: "Stars narxini qo'yish uchun so'm narxini ham yozing", field: 'uzs' };
    const it = st.catalog.get(sid); const r = rate();
    if (uzs !== null && it && r && uzs < Math.ceil(it.cost * r)) return { error: `Bu narx tannarxdan past (${fmt(Math.ceil(it.cost * r))} so'm) - zarar bo'ladi`, field: 'uzs' };
    await db.resellerPrice(sid, uzs, uzs === null ? null : stars);
    await loadMap();
    await applyProduct(st.map.get(m.product_id));
    return { ok: true };
  }
  async function setOn(on) { await db.setSetting('rs_on', on ? '1' : '0'); await applyAll(); }
  async function saveSettings(b) {
    const set = [];
    const blank = (v) => v === undefined || v === null || String(v).trim() === '';
    if (b.markup !== undefined) { const n = Number(b.markup); if (blank(b.markup) || !(Number.isFinite(n) && n >= 0 && n <= 500)) return { error: "Ustama 0-500 % bo'lsin", field: 'markup' }; set.push(['rs_markup', String(n)]); }
    if (b.rate !== undefined) { const v = String(b.rate ?? '').trim(); const n = Number(v); if (v && !(n >= 1000 && n <= 1000000)) return { error: "Dollar kursi 1 000 - 1 000 000 so'm bo'lsin (bo'sh = Markaziy bank kursi)", field: 'rate' }; set.push(['rs_rate', v ? String(n) : '']); }
    if (b.starUzs !== undefined) { const n = Number(b.starUzs); if (blank(b.starUzs) || !(n >= 1 && n <= 100000)) return { error: "1 Stars narxi 1-100 000 so'm bo'lsin", field: 'starUzs' }; set.push(['rs_star_uzs', String(n)]); }
    if (b.pool !== undefined) { const n = Number(b.pool); if (blank(b.pool) || !(Number.isInteger(n) && n >= 1 && n <= 50)) return { error: 'Zaxira chegarasi 1-50', field: 'pool' }; set.push(['rs_pool', String(n)]); }
    for (const [k, v] of set) await db.setSetting(k, v);
    await applyAll();
    return { ok: true };
  }
  // put a supplier product on sale (creates our row the first time) or take it off
  async function setProduct(sid, enabled) {
    await loadMap();
    const it = st.catalog.get(sid);
    let m = [...st.map.values()].find((x) => x.sid === sid);
    if (enabled && !m?.product_id) {
      if (!it) return { error: "Yetkazuvchi bu mahsulotni sotmayapti", field: 'sid' };
      const price = priceOf(it.cost);
      if (!price) return { error: "Dollar kursi noma'lum - Sozlamalarda kursni kiriting", field: 'rate' };
      const id = pidOf(sid);
      if (!core.product(id)) {
        await db.createProduct({ id, name: it.name, price_stars: price.stars, price_uzs: price.uzs, active: false, category: it.category || 'AI', version: '', tagline: it.duration ? it.duration : '',
          description: it.description || '', features: [], section: 'ai', delivery: 'text', stock_mode: 'unique', duration: it.duration || null,
          instructions: "Ma'lumotlarni hech kimga bermang. Muammo bo'lsa, botga yozing." });
      }
      await db.resellerUpsert(sid, id, true);
    } else await db.resellerUpsert(sid, m?.product_id || null, !!enabled);
    await loadMap();
    m = [...st.map.values()].find((x) => x.sid === sid);
    if (m?.product_id) await applyProduct(m);
    if (m?.product_id) core.texts?.touch(m.product_id);
    return { ok: true, productId: m?.product_id || null };
  }

  function start() {
    if (st.timer) return;
    setTimeout(() => sync().catch(() => {}), 5000).unref?.();
    st.timer = setInterval(() => sync().catch(() => {}), SYNC_MS); st.timer.unref?.();
  }
  const init = () => loadMap().catch(() => {});

  const productOf = (sid) => [...st.map.values()].find((x) => x.sid === sid)?.product_id || null;
  return { productOf, isReseller, supplierOk, ensureFree, sync, start, init, overview, setOn, saveSettings, setProduct, setPrice, priceOf, isOn, enabled: () => !!key };
}
