// Reseller API: AI subscriptions bought from a (fake) wholesale supplier at payment time and sold with a markup.
// Pricing (CBU rate, markup, Stars), catalog visibility, purchases through so'm balance / Stars wallet / Telegram Stars / Click / card approval,
// supplier failures -> automatic refunds, idempotent retries, the pool guard, the master switch, the admin API. Usage: node scripts/test-reseller.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';
import { createHttp } from '../src/http.mjs';
import { createAdmin } from '../src/admin.mjs';
import { createStorage } from '../src/storage.mjs';
import { normalizeProducts, parseOrder, normalizeBalance } from '../src/reseller.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'reseller-test-stock-key-0123456789' });
const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-rs-')) });
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- parsers (the supplier's JSON is not documented: common shapes must all work) ----------
{
  assert.deepEqual(normalizeProducts([{ id: 7, name: 'ChatGPT Plus', price: '4.5' }]).map((x) => [x.sid, x.cost]), [['7', 4.5]]);
  assert.equal(normalizeProducts({ data: { products: [{ product_id: 'a', title: 'A', wholesale_price: 2, stock: 0 }] } })[0].stock, 0);
  assert.equal(normalizeProducts({ items: [{ id: 'x', name: 'No price' }] }).length, 0, 'a product without a price is ignored');
  assert.equal(normalizeProducts({ products: [{ id: 'x', name: 'Off', price: 1, status: 'inactive' }] })[0].active, false);
  assert.equal(normalizeBalance({ balance: '12.50' }), 12.5); assert.equal(normalizeBalance({ data: { balance: 3 } }), 3); assert.equal(normalizeBalance({ wallet: { usdt: 9 } }), 9);
  let o = parseOrder({ status: 'completed', order_id: 77, items: [{ email: 'a@b.c', password: 'p1', id: 5, price: 4 }] });
  assert.equal(o.ok, true); assert.equal(o.supplierId, '77'); assert.equal(o.items[0], 'Email: a@b.c\nParol: p1', 'ids / prices are not shown to the customer');
  o = parseOrder({ success: true, order: { id: 9, status: 'delivered', delivery: 'https://invite.example/abc' } }); assert.equal(o.ok, true); assert.equal(o.items[0], 'https://invite.example/abc');
  o = parseOrder({ status: 'processing', order_id: 3 }); assert.equal(o.ok, false); assert.equal(o.pending, true);
  o = parseOrder({ success: false, detail: 'Insufficient balance' }); assert.equal(o.ok, false); assert.equal(o.error, 'Insufficient balance');
  o = parseOrder({ status: 'completed', codes: ['KEY-123-456'] }); assert.equal(o.items[0], 'KEY-123-456');
  // statuses / ids are never taken as the goods; one credentials object is; internal fields stay hidden
  o = parseOrder({ success: true, status: 'pending', order: 'ORD-123' }); assert.equal(o.ok, false); assert.equal(o.pending, true);
  o = parseOrder({ ok: true, result: 'Order queued' }); assert.equal(o.ok, false); assert.deepEqual(o.items, []);
  o = parseOrder({ status: 'completed', data: { credentials: { email: 'a@b.c', password: 'p', id: 9, price: 4, reseller_price: 3 } } }); assert.equal(o.items[0], 'Email: a@b.c\nParol: p');
  o = parseOrder({ status: 'completed', items: [{ login: 'u', password: 'p', expires_at: '2027-01-01', product_id: 'x', wholesale_cost: '3', profile: 'Main' }] });
  assert.equal(o.items[0], 'Login: u\nParol: p\nAmal qiladi: 2027-01-01\nprofile: Main');
  assert.equal(normalizeProducts([{ id: 'u', name: 'U', price: 1, stock: 'unlimited' }])[0].stock, null, '"unlimited" is not 0');
  assert.equal(normalizeProducts([{ id: 'u', name: 'U', price: '1,234.50' }])[0].cost, 1234.5);
  ok('tolerant parsers: product lists, balance, order deliveries (objects, strings, nested), pending / failed orders');
}

// ---------- fake supplier + fake CBU ----------
const sup = { products: [
  { id: 'gpt-plus-1m', name: 'ChatGPT Plus 1 oy', price: 4.2, stock: 50, category: 'ChatGPT', duration: '1 oy' },
  { id: 'mj-basic', name: 'Midjourney Basic', price: 7, stock: 0 },
  { id: 'claude-pro', name: 'Claude Pro', price: 10, stock: 9 },
], balance: 100, orders: new Map(), fail: null, dropFirst: false, calls: [] };
let seq = 0;
const resellerFetch = async (url, opts = {}) => {
  const u = new URL(url);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (u.hostname === 'cbu.uz') return json([{ Ccy: 'USD', Rate: '12500.00' }]);
  assert.equal(opts.headers.Authorization, 'Bearer test-key-123', 'Bearer key on every call');
  const action = u.searchParams.get('action');
  sup.calls.push({ action, body: opts.body ? JSON.parse(opts.body) : null });
  if (action === 'products') return sup.down ? json({ detail: 'maintenance' }, 503) : json({ products: sup.products });
  if (action === 'balance') return json({ balance: sup.balance.toFixed(2) });
  if (action === 'order') {
    const b = JSON.parse(opts.body);
    if (sup.dropFirst) { sup.dropFirst = false; sup.balance -= sup.products.find((x) => x.id === b.product_id).price; sup.orders.set(b.external_order_id, 'paid-but-lost'); throw new TypeError('fetch failed'); }   // charged, but the answer is lost
    if (sup.fail) return json({ detail: sup.fail }, 400);
    if (sup.mode === 'charged500') {   // charged on the first call, then 5xx on every call while the mode lasts: the outcome stays unknown
      if (!sup.orders.has(b.external_order_id)) {
        const pr0 = sup.products.find((x) => x.id === b.product_id); sup.balance -= pr0.price;
        sup.orders.set(b.external_order_id, { status: 'completed', order_id: `S${++seq}`, items: [{ email: `late${seq}@mail.test`, password: 'pw-late' }] });
      }
      return json({ detail: 'gateway timeout' }, 504);
    }
    if (sup.mode === 'processing') {
      if (!sup.orders.has(b.external_order_id)) {
        const pr0 = sup.products.find((x) => x.id === b.product_id); sup.balance -= pr0.price;
        sup.orders.set(b.external_order_id, { status: 'completed', order_id: `S${++seq}`, items: [{ email: `slow${seq}@mail.test`, password: 'pw-slow' }] });
      }
      return json({ status: 'processing', order_id: `S${seq}` });
    }
    const pr = sup.products.find((x) => x.id === b.product_id);
    if (sup.orders.has(b.external_order_id) && sup.orders.get(b.external_order_id) !== 'paid-but-lost') return json(sup.orders.get(b.external_order_id));   // idempotent
    if (sup.orders.get(b.external_order_id) !== 'paid-but-lost') sup.balance -= pr.price;
    const res = { status: 'completed', order_id: `S${++seq}`, items: [{ email: `user${seq}@mail.test`, password: `pw-${seq}` }] };
    sup.orders.set(b.external_order_id, res);
    return json(res);
  }
  return json({ detail: 'unknown' }, 404);
};

const calls = [];
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { id: 1, username: 'testbot' };
  if (method === 'createInvoiceLink') return 'https://t.me/invoice/x';
  if (method === 'refundStarPayment') return true;
  return { message_id: 1 };
} };
async function boot(env) {
  const core = createCore({ db, tg, env, root, storage, resellerFetch }); await core.init(); await core.reseller.init();
  const bot = createBot({ db, tg, core, env }); await bot.init();
  const admin = createAdmin({ db, core, tg, env, root });
  const server = createHttp({ db, core, bot, env, root, admin });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const U = async (uid, p, body) => { const r = await fetch(url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dev-user': String(uid), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const lr = await fetch(url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'boss', password: 'correct-horse-battery' }) });
  const cookie = lr.headers.get('set-cookie').split(';')[0];
  const A = async (p, body) => { const r = await fetch(url + '/telegram-plugin/api' + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  return { core, bot, server, url, U, A, cookie };
}
const baseEnv = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test' };

// ---------- no key: nothing happens ----------
{
  const X = await boot(baseEnv);
  const o = (await X.A('/reseller')).body;
  assert.equal(o.keySet, false); assert.equal(o.on, false);
  assert.equal((await X.A('/reseller/on', { on: true })).status, 400, 'cannot switch on without a key');
  assert.equal(sup.calls.length, 0);
  X.server.close();
  ok('without RESELLER_API_KEY: page explains, switch refused, the supplier is never called');
}

const S = await boot({ ...baseEnv, RESELLER_API_KEY: 'test-key-123' });
const { core, bot, U, A } = S;
const PID = 'rs-gpt-plus-1m';
const stateProduct = async (uid = 7001) => (await U(uid, '/api/state')).body.products.find((p) => p.id === PID);

// ---------- catalog, prices, picking products ----------
{
  let o = (await A('/reseller/sync', {})).body;
  assert.equal(o.error, ''); assert.equal(o.balance, 100); assert.equal(o.settings.rateUsed, 12500);
  const g = o.items.find((x) => x.sid === 'gpt-plus-1m');
  assert.deepEqual({ uzs: g.price.uzs, stars: g.price.stars }, { uzs: 79000, stars: 395 }, '4.20 $ x 12 500 x 1.5 = 78 750 -> 79 000 so\'m; / 200 = 395 Stars');
  assert.equal(o.items.find((x) => x.sid === 'mj-basic').stock, 0);
  // pick it while the feature is still off: the row exists but is hidden
  o = (await A('/reseller/product', { sid: 'gpt-plus-1m', enabled: true })).body;
  assert.equal(o.items.find((x) => x.sid === 'gpt-plus-1m').productId, PID);
  assert.equal(await stateProduct(), undefined, 'feature off: not in the Mini App');
  o = (await A('/reseller/on', { on: true })).body; assert.equal(o.on, true);
  const p = await stateProduct();
  assert.ok(p, 'on: listed'); assert.equal(p.section, 'ai'); assert.equal(p.price_uzs, 79000); assert.equal(p.price_stars, 395); assert.equal(p.soldOut, false, 'no local stock, still for sale');
  assert.equal(p.delivery, 'text'); assert.equal(p.repeatable, true, 'each purchase = its own item');
  // a supplier product with zero stock is "vaqtincha yo'q"
  await A('/reseller/product', { sid: 'mj-basic', enabled: true });
  const mj = (await U(7001, '/api/state')).body.products.find((x) => x.id === 'rs-mj-basic');
  assert.ok(!mj || mj.soldOut || !mj.listed, 'supplier stock 0 -> not buyable');
  // markup change re-prices at once
  o = (await A('/reseller/settings', { markup: 100 })).body;
  assert.equal((await stateProduct()).price_uzs, 105000, '+100 %: 4.2 x 12 500 x 2');
  await A('/reseller/settings', { markup: 50, starUzs: 200 });
  assert.equal((await A('/reseller/settings', { markup: -1 })).status, 400);
  assert.equal((await A('/reseller/settings', { rate: 5 })).status, 400);
  o = (await A('/reseller/settings', { rate: 13000 })).body; assert.equal(o.settings.rateUsed, 13000, 'manual rate wins');
  assert.equal((await stateProduct()).price_uzs, 82000);
  await A('/reseller/settings', { rate: '' });
  assert.equal((await stateProduct()).price_uzs, 79000, 'empty = back to the central bank rate');
  ok('catalog sync, price = cost x CBU rate x (1 + 50 %) rounded up to 1 000 so\'m, Stars from so\'m, manual rate, markup, pick / feature switch');
}

// ---------- so'm balance: the item is bought at payment time and delivered ----------
const sent = (uid, re) => calls.filter((c) => c.params?.chat_id === uid && re.test(c.params.text || c.params.caption || ''));
{
  sup.calls.length = 0; calls.length = 0;
  await U(7002, '/api/state'); await db.creditBalance(7002, 79000, 'admin', 't');
  const r = await U(7002, '/api/buy/balance', { id: PID });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const orderCalls = sup.calls.filter((c) => c.action === 'order');
  assert.equal(orderCalls.length, 1, 'exactly one supplier purchase');
  assert.equal(orderCalls[0].body.product_id, 'gpt-plus-1m'); assert.equal(orderCalls[0].body.quantity, 1); assert.match(orderCalls[0].body.external_order_id, /^mk-rs-gpt-plus-1m-/);
  await sleep(150);
  assert.ok(sent(7002, /user\d+@mail\.test/).length, 'the credentials reached the buyer');
  assert.equal((await db.getUser(7002)).balance_uzs, 0);
  const st = (await A('/reseller')).body;
  assert.equal(st.stats.ok, 1); assert.equal(st.orders[0].status, 'ok'); assert.ok(st.orders[0].supplier_id);
  assert.equal(core.product(PID).stock.sold, 1); assert.equal(core.product(PID).stock.available, 0, 'nothing bought in advance');
  ok("so'm balance purchase: one supplier order (product id, quantity 1, unique external id), item sealed into stock, sold and delivered");
}

// ---------- the supplier refuses: no charge, admins told ----------
{
  sup.fail = 'Insufficient API balance'; calls.length = 0;
  await U(7003, '/api/state'); await db.creditBalance(7003, 79000, 'admin', 't');
  const r = await U(7003, '/api/buy/balance', { id: PID });
  assert.equal(r.status, 409, 'sold out answer');
  assert.equal((await db.getUser(7003)).balance_uzs, 79000, 'the customer was not charged');
  assert.ok(sent(9001, /Reseller API: mahsulot olinmadi/).length, 'admins alerted');
  assert.equal((await A('/reseller')).body.orders[0].status, 'failed');
  sup.fail = null;
  ok('supplier refuses: the balance purchase fails cleanly (409, nothing charged), the failed supplier order is logged, admins alerted');
}

// ---------- lost answer: the retry uses the SAME external id (never charged twice) ----------
{
  sup.dropFirst = true; sup.calls.length = 0;
  const before = sup.balance;
  await U(7004, '/api/state'); await db.creditBalance(7004, 79000, 'admin', 't');
  const r = await U(7004, '/api/buy/balance', { id: PID });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = sup.calls.filter((c) => c.action === 'order').map((c) => c.body.external_order_id);
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1], 'same external_order_id on the retry');
  assert.equal(Math.round((before - sup.balance) * 100) / 100, 4.2, 'charged once');
  ok('a lost supplier answer is retried with the same external_order_id: charged once, delivered');
}

// ---------- Telegram Stars: invoice creation buys nothing; pre-checkout buys + reserves; payment delivers ----------
{
  sup.calls.length = 0; calls.length = 0;
  const inv = await U(7005, '/api/buy/stars', { id: PID });
  assert.equal(inv.status, 200, JSON.stringify(inv.body));
  assert.equal(sup.calls.filter((c) => c.action === 'order').length, 0, 'opening the invoice buys nothing');
  const oid = inv.body.orderId;
  await bot.handle({ update_id: 101, pre_checkout_query: { id: 'pq1', from: { id: 7005, first_name: 'S' }, currency: 'XTR', total_amount: 395, invoice_payload: `o:${oid}` } });
  assert.equal(calls.find((c) => c.method === 'answerPreCheckoutQuery').params.ok, true);
  assert.equal(sup.calls.filter((c) => c.action === 'order').length, 1, 'bought at pre-checkout');
  assert.equal(await db.holdsStock(oid), true, 'reserved for this order');
  await bot.handle({ update_id: 102, message: { message_id: 5, date: 1, chat: { id: 7005, type: 'private' }, from: { id: 7005, first_name: 'S' }, successful_payment: { invoice_payload: `o:${oid}`, telegram_payment_charge_id: 'ch_rs1', currency: 'XTR', total_amount: 395 } } });
  await sleep(150);
  assert.equal((await db.getOrder(oid)).status, 'paid'); assert.ok(sent(7005, /user\d+@mail\.test/).length);
  ok('Telegram Stars: invoice = no purchase, pre-checkout buys + reserves the item, successful payment delivers it');
}

// ---------- pre-checkout while the supplier refuses -> Telegram is told no (nobody pays) ----------
{
  sup.fail = 'Out of stock'; calls.length = 0;
  const inv = await U(7006, '/api/buy/stars', { id: PID });
  await bot.handle({ update_id: 103, pre_checkout_query: { id: 'pq2', from: { id: 7006, first_name: 'S' }, currency: 'XTR', total_amount: 395, invoice_payload: `o:${inv.body.orderId}` } });
  assert.equal(calls.find((c) => c.method === 'answerPreCheckoutQuery').params.ok, false, 'refused before any money moves');
  sup.fail = null;
  ok('supplier refuses at pre-checkout: Telegram refuses the payment (no charge)');
}

// ---------- pool guard: at most N bought-but-unsold items ----------
{
  await A('/reseller/settings', { pool: 1 });
  sup.calls.length = 0;
  // two customers open Stars invoices and confirm (pre-checkout) without paying: only one item may wait
  const a = await U(7007, '/api/buy/stars', { id: PID }); const b = await U(7008, '/api/buy/stars', { id: PID });
  await bot.handle({ update_id: 104, pre_checkout_query: { id: 'pq3', from: { id: 7007, first_name: 'A' }, currency: 'XTR', total_amount: 395, invoice_payload: `o:${a.body.orderId}` } });
  calls.length = 0;
  await bot.handle({ update_id: 105, pre_checkout_query: { id: 'pq4', from: { id: 7008, first_name: 'B' }, currency: 'XTR', total_amount: 395, invoice_payload: `o:${b.body.orderId}` } });
  assert.equal(calls.find((c) => c.method === 'answerPreCheckoutQuery').params.ok, false, 'second unpaid purchase refused');
  assert.equal(sup.calls.filter((c) => c.action === 'order').length, 1, 'only one item bought in advance');
  // the first customer gives up: the reservation lapses and the next buyer gets THAT item (no new supplier purchase)
  await db.releaseStock(a.body.orderId); await db.refreshStock();
  sup.calls.length = 0;
  await U(7009, '/api/state'); await db.creditBalance(7009, 79000, 'admin', 't');
  assert.equal((await U(7009, '/api/buy/balance', { id: PID })).status, 200);
  assert.equal(sup.calls.filter((c) => c.action === 'order').length, 0, 'the waiting item was reused');
  await A('/reseller/settings', { pool: 2 });
  ok('pool guard: unpaid reservations cannot drain the API balance; an abandoned item goes to the next buyer');
}

// ---------- card receipt: bought only when the admin approves ----------
{
  await db.setSetting('card_text', 'Karta: 8600 0000 0000 0000');
  sup.calls.length = 0;
  const r = await U(7010, '/api/buy/card', { id: PID });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(sup.calls.filter((c) => c.action === 'order').length, 0, 'no purchase for an unpaid card order');
  await db.setReceipt(r.body.orderId, 'file1', 'photo'); await db.setStatus(r.body.orderId, 'review');
  const ap = await A(`/orders/${r.body.orderId}/approve`, {});
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.equal(sup.calls.filter((c) => c.action === 'order').length, 1, 'bought at approval');
  assert.equal((await db.getOrder(r.body.orderId)).status, 'paid');
  await db.setSetting('card_text', '');
  ok('card payment: nothing bought until the admin approves the receipt; approval buys and delivers');
}

// ---------- unknown outcome: never treated as "failed"; asked again with the same id; counts toward the pool ----------
{
  await A('/reseller/settings', { pool: 1 });
  for (const mode of ['charged500', 'processing']) {
    sup.mode = mode; sup.calls.length = 0;
    const uid = mode === 'charged500' ? 7020 : 7021;
    await U(uid, '/api/state'); await db.creditBalance(uid, 79000, 'admin', 't');
    assert.equal((await U(uid, '/api/buy/balance', { id: PID })).status, 409, `${mode}: this purchase fails`);
    assert.equal((await db.getUser(uid)).balance_uzs, 79000, `${mode}: customer not charged`);
    const ro = (await A('/reseller')).body.orders[0];
    assert.equal(ro.status, 'pending', `${mode}: outcome unknown -> pending, not failed`);
    // while it is open, the pool is full: nobody triggers another purchase
    sup.mode = null; sup.calls.length = 0;
    await U(7022, '/api/state'); await db.creditBalance(7022, 79000, 'admin', 't');
    assert.equal((await U(7022, '/api/buy/balance', { id: PID })).status, 409);
    assert.equal(sup.calls.filter((c) => c.action === 'order').length, 0, `${mode}: pending purchase counts toward the pool`);
    await db.creditBalance(7022, -79000, 'admin', 't');
    // the sync asks again with the SAME external id -> the item arrives and goes to stock
    await conn.query("UPDATE reseller_orders SET created_at = now() - interval '1 minute' WHERE status = 'pending'");
    sup.calls.length = 0;
    await core.reseller.sync();
    const re = sup.calls.filter((c) => c.action === 'order');
    assert.equal(re.length, 1); assert.equal(re[0].body.external_order_id, ro.external_id, 'same external_order_id');
    assert.equal((await A('/reseller')).body.orders.find((x) => x.external_id === ro.external_id).status, 'ok');
    assert.equal(core.product(PID).stock.available, 1, `${mode}: recovered item waits in stock`);
    // the next buyer gets it without a new supplier purchase
    sup.calls.length = 0;
    assert.equal((await U(uid, '/api/buy/balance', { id: PID })).status, 200);
    assert.equal(sup.calls.filter((c) => c.action === 'order').length, 0);
  }
  await A('/reseller/settings', { pool: 2 });
  ok('unknown outcome (5xx after charging / "processing"): pending, customer not charged, blocks the pool, re-asked with the same id, recovered item sold next');
}

// ---------- three buyers at once: one purchase each, no extra items ----------
{
  await A('/reseller/settings', { pool: 3 });
  sup.calls.length = 0;
  const ids = [7031, 7032, 7033];
  for (const id of ids) { await U(id, '/api/state'); await db.creditBalance(id, 79000, 'admin', 't'); }
  const rs = await Promise.all(ids.map((id) => U(id, '/api/buy/balance', { id: PID })));
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200]);
  assert.equal(sup.calls.filter((c) => c.action === 'order').length, 3, 'exactly one supplier purchase per sale');
  assert.equal(core.product(PID).stock.available, 0, 'nothing extra bought');
  await A('/reseller/settings', { pool: 2 });
  ok('concurrent buyers: purchases are queued per product, one supplier order per sale, no extras');
}

// ---------- supplier stock runs out -> hidden automatically; restocked -> back automatically ----------
{
  const g = sup.products.find((x) => x.id === 'gpt-plus-1m');
  assert.equal(core.product(PID).stock.available, 0, 'no item waiting in our stock');
  g.stock = 0; await core.reseller.sync();
  assert.equal(await stateProduct(), undefined, 'sold out at the supplier: gone from the Mini App');
  assert.equal((await A('/reseller')).body.items.find((x) => x.sid === 'gpt-plus-1m').live, false);
  await U(7040, '/api/state'); await db.creditBalance(7040, 79000, 'admin', 't');
  assert.ok((await U(7040, '/api/buy/balance', { id: PID })).status >= 400, 'cannot be bought');
  g.stock = 12; await core.reseller.sync();
  const back = await stateProduct();
  assert.ok(back && !back.soldOut, 'restocked: back on sale without touching the admin panel');
  // an item already waiting in our stock keeps the product on sale even when the supplier runs out
  await db.addStock(PID, [{ text: 'Login: spare\nParol: x' }]);
  g.stock = 0; await core.reseller.sync();
  assert.ok(await stateProduct(), 'a waiting item is still sold');
  g.stock = 50; await core.reseller.sync();
  await db.creditBalance(7040, -79000, 'admin', 't');
  // supplier tags never reach customers
  sup.products.push({ id: 'ps-9', name: '(ps:5340117210747282516) Notion Business 3 Months', price: 2, stock: 4 });
  await core.reseller.sync();
  assert.equal((await A('/reseller')).body.items.find((x) => x.sid === 'ps-9').name, 'Notion Business 3 Months');
  sup.products.push({ id: 'pe-1', name: '{pe:5240117210747282516} Notion Business 1M', price: 2, stock: 4, category: '{pe:5240117210747282516} Notion Business' });
  await core.reseller.sync();
  const pe = (await A('/reseller')).body.items.find((x) => x.sid === 'pe-1');
  assert.equal(pe.name, 'Notion Business 1M'); assert.equal(pe.category, 'Notion Business', 'curly-brace tags stripped from names and categories');
  ok('supplier stock 0 -> hidden automatically, restocked -> back automatically (a waiting item keeps it on sale); "(ps:...)" tags stripped');
}

// ---------- the admin's own price per product ----------
{
  let r = await A('/reseller/price', { sid: 'gpt-plus-1m', uzs: '95 000' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let it = r.body.items.find((x) => x.sid === 'gpt-plus-1m');
  assert.deepEqual([it.price.uzs, it.price.stars, it.price.custom], [95000, 475, true], 'Stars follow the own so\'m price');
  assert.equal(it.auto.uzs, 79000, 'the automatic price is still shown');
  assert.equal((await stateProduct()).price_uzs, 95000);
  r = await A('/reseller/price', { sid: 'gpt-plus-1m', uzs: 95000, stars: 450 }); assert.equal((await stateProduct()).price_stars, 450);
  // markup changes and syncs leave an own price alone
  await A('/reseller/settings', { markup: 80 }); await core.reseller.sync();
  assert.equal((await stateProduct()).price_uzs, 95000);
  await A('/reseller/settings', { markup: 50 });
  // never below the cost (4.20 $ x 12 500 = 52 500)
  r = await A('/reseller/price', { sid: 'gpt-plus-1m', uzs: 50000 }); assert.equal(r.status, 400); assert.equal(r.body.field, 'uzs'); assert.match(r.body.error, /tannarxdan past/);
  assert.equal((await A('/reseller/price', { sid: 'gpt-plus-1m', uzs: 'abc' })).status, 400);
  assert.equal((await A('/reseller/price', { sid: 'gpt-plus-1m', uzs: '', stars: 10 })).body.field, 'uzs', 'Stars alone: asks for the so\'m price');
  assert.equal((await A('/reseller/price', { sid: 'gpt-plus-1m', uzs: '', stars: '' })).status, 200, 'both empty = automatic');
  assert.equal((await A('/reseller/price', { sid: 'gemini-x', uzs: 90000 })).status, 400, 'not picked yet');
  it = (await A('/reseller')).body.items.find((x) => x.sid === 'gpt-plus-1m');
  assert.equal(it.price.custom, false); assert.equal((await stateProduct()).price_uzs, 79000, 'back to automatic');
  ok("own price per product: so'm (+ optional Stars), kept through syncs / markup changes, never below cost, empty = automatic");
}

// ---------- the Mini App look: name, texts, category, duration, features, cover image ----------
{
  let r = await A('/reseller/meta', { sid: 'gpt-plus-1m', name: 'ChatGPT Plus · shaxsiy akkaunt', tagline: 'GPT-5, rasm va ovoz', category: 'ChatGPT', duration: '30 kun',
    description: "To'liq shaxsiy akkaunt.\nParolni o'zingiz o'zgartirasiz.", features: ['Cheksiz chat', '', 'Rasm yaratish'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const it = r.body.items.find((x) => x.sid === 'gpt-plus-1m');
  assert.equal(it.shown.name, 'ChatGPT Plus · shaxsiy akkaunt'); assert.equal(it.name, 'ChatGPT Plus 1 oy', 'the supplier name is still shown to the admin');
  let p = await stateProduct();
  assert.equal(p.name, 'ChatGPT Plus · shaxsiy akkaunt'); assert.equal(p.tagline, 'GPT-5, rasm va ovoz'); assert.equal(p.category, 'ChatGPT'); assert.equal(p.duration, '30 kun');
  assert.deepEqual(p.features, ['Cheksiz chat', 'Rasm yaratish']); assert.match(p.description, /shaxsiy akkaunt/);
  // cover image upload (same pipeline as products), shown in the Mini App, can be removed again
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
  const sg = await A('/uploads/sign', { kind: 'poster', filename: 'gpt.png', size: png.length }); assert.equal(sg.status, 200, JSON.stringify(sg.body));
  const pr = await fetch(`${S.url}/telegram-plugin/api/uploads/proxy?key=${encodeURIComponent(sg.body.key)}`, { method: 'PUT', headers: { cookie: S.cookie, 'x-admin': '1', 'content-type': 'application/octet-stream' }, body: png });
  assert.equal(pr.status, 200);
  r = await A('/reseller/meta', { sid: 'gpt-plus-1m', poster_key: sg.body.key });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.items.find((x) => x.sid === 'gpt-plus-1m').shown.hasCover, true);
  p = await stateProduct(); assert.match(p.poster, /^\/media\/rs-gpt-plus-1m\.jpg/); assert.equal(p.name, 'ChatGPT Plus · shaxsiy akkaunt', 'an image-only save keeps the texts');
  assert.equal((await fetch(S.url + p.poster)).status, 200, 'the cover is served');
  // syncs and price changes never overwrite the Mini App look
  await core.reseller.sync(); await A('/reseller/settings', { markup: 60 }); await A('/reseller/settings', { markup: 50 });
  p = await stateProduct(); assert.equal(p.name, 'ChatGPT Plus · shaxsiy akkaunt'); assert.ok(p.poster);
  // validation
  assert.equal((await A('/reseller/meta', { sid: 'gpt-plus-1m', name: 'x' })).status, 400, 'name too short');
  assert.equal((await A('/reseller/meta', { sid: 'gpt-plus-1m', poster_key: 'uploads/poster/../../etc' })).status, 400, 'foreign keys refused');
  assert.equal((await A('/reseller/meta', { sid: 'gemini-x', name: 'Hello' })).status, 404, 'not picked yet');
  r = await A('/reseller/meta', { sid: 'gpt-plus-1m', clear_poster: true }); assert.equal(r.status, 200);
  assert.equal((await stateProduct()).poster, '', 'cover removed');
  ok('Mini App look of a reseller product: name / short line / category / duration / description / features / cover image; kept through syncs');
}

// ---------- admin validation ----------
{
  assert.equal((await A('/reseller/settings', { markup: '' })).status, 400, 'blank markup is not 0 %');
  assert.equal((await A('/reseller/settings', { markup: '  ', pool: 3 })).status, 400);
  assert.equal((await A('/reseller')).body.settings.pool, 2, 'nothing saved when one field is invalid');
  assert.equal((await A('/products', { id: 'rs-fake', name: 'X', section: 'ai', delivery: 'text', price_stars: 1, price_uzs: 1000 })).status, 400, '"rs-" ids are reserved');
  ok('admin: blank markup refused (never 0 %), all-or-nothing settings, "rs-" product ids reserved');
}

// ---------- the admin's switch follows the supplier: off when it runs out / disappears, back on when it returns ----------
{
  const row = async (sid) => (await A('/reseller')).body.items.find((x) => x.sid === sid);
  const told = (re) => calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === 9001 && re.test(c.params.text || ''));
  assert.equal((await A('/reseller/product', { sid: 'claude-pro', enabled: true })).status, 200);
  assert.equal((await row('claude-pro')).enabled, true);
  // the supplier stops listing it
  const cp = sup.products.find((x) => x.id === 'claude-pro'); sup.products = sup.products.filter((x) => x !== cp);
  calls.length = 0; await core.reseller.sync();
  let r = await row('claude-pro');
  assert.deepEqual([r.enabled, r.autoOff, r.missing], [false, true, true], 'switched off by itself');
  assert.equal(told(/Yetkazuvchida tugadi - avtomatik o'chirildi[\s\S]*Claude Pro/).length, 1, 'admins told once');
  calls.length = 0; await core.reseller.sync(); assert.equal(told(/avtomatik/).length, 0, 'no repeat while nothing changes');
  // an API outage switches nothing
  sup.products.push(cp); sup.down = true;
  await core.reseller.sync(); assert.equal((await row('claude-pro')).enabled, false, 'outage: untouched');
  sup.down = false;
  // it comes back
  calls.length = 0; await core.reseller.sync();
  r = await row('claude-pro');
  assert.deepEqual([r.enabled, r.autoOff, r.live], [true, false, true], 'switched back on and on sale');
  assert.equal(told(/Yetkazuvchida qaytdi - avtomatik yoqildi[\s\S]*Claude Pro/).length, 1);
  // stock 0 (still listed) works the same way
  cp.stock = 0; await core.reseller.sync(); assert.deepEqual([(await row('claude-pro')).enabled, (await row('claude-pro')).autoOff], [false, true]);
  cp.stock = 9; await core.reseller.sync(); assert.equal((await row('claude-pro')).enabled, true);
  // the admin's own "off" is never undone
  await A('/reseller/product', { sid: 'claude-pro', enabled: false });
  cp.stock = 0; await core.reseller.sync(); cp.stock = 9; await core.reseller.sync();
  r = await row('claude-pro'); assert.deepEqual([r.enabled, r.autoOff], [false, false], 'switched off by the admin: stays off');
  // the admin switches an auto-off product on by hand while it is still gone: their choice, auto flag cleared
  await A('/reseller/product', { sid: 'claude-pro', enabled: true });
  cp.stock = 0; await core.reseller.sync(); assert.equal((await row('claude-pro')).autoOff, true);
  await A('/reseller/product', { sid: 'claude-pro', enabled: false }); assert.equal((await row('claude-pro')).autoOff, false);
  cp.stock = 9; await core.reseller.sync(); assert.equal((await row('claude-pro')).enabled, false, 'admin off wins');
  const adminJs = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.ok(adminJs.includes("avto o'chirildi"), 'admin shows "avto o\'chirildi"');
  ok('the switch follows the supplier: gone / stock 0 -> off by itself (admins told once), back -> on by itself; API outage changes nothing; the admin\'s own "off" stays');
}

// ---------- master switch off: hidden, never bought ----------
{
  await A('/reseller/on', { on: false });
  assert.equal(await stateProduct(), undefined, 'off: gone from the Mini App');
  sup.calls.length = 0;
  await U(7011, '/api/state'); await db.creditBalance(7011, 79000, 'admin', 't');
  assert.ok((await U(7011, '/api/buy/balance', { id: PID })).status >= 400);
  assert.equal(sup.calls.filter((c) => c.action === 'order').length, 0);
  assert.equal((await db.getUser(7011)).balance_uzs, 79000);
  ok('switch off: every reseller product disappears and nothing is bought (purchases still in Xaridlarim)');
}

S.server.close();
console.log(`ALL ${n} RESELLER CHECKS PASSED`);
process.exit(0);
