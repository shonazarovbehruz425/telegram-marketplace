// CLICK payments: SHOP API Prepare / Complete (signatures, every error code, idempotency, cancelled payments), the Mini App / bot entry points,
// delivery, refunds through the Merchant API (or to the so'm balance), fiscal receipts, admin settings. Real server on PGlite, fake Telegram + fake CLICK.
// Usage: node scripts/test-click.mjs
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'click-test-stock-key-0123456789' });
const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-click-')) });
const calls = [];
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { id: 1, username: 'testbot' };
  if (method === 'sendDocument') return { document: { file_id: 'd' } };
  return { message_id: 1 };
} };
// fake CLICK Merchant API
const clickCalls = []; let reversalOk = true;
const clickFetch = async (url, opts) => {
  clickCalls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
  const ok = !/reversal/.test(url) || reversalOk;
  return new Response(JSON.stringify(ok ? { error_code: 0, error_note: 'Success' } : { error_code: -5, error_note: 'Reversal denied' }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const SECRET = 'click-secret-XYZ';
const baseEnv = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test' };
const clickEnv = { CLICK_SERVICE_ID: '4321', CLICK_MERCHANT_ID: '987', CLICK_SECRET_KEY: SECRET };

async function boot(env) {
  const core = createCore({ db, tg, env, root, storage, clickFetch }); await core.init();
  const bot = createBot({ db, tg, core, env }); await bot.init();
  const admin = createAdmin({ db, core, tg, env, root });
  const server = createHttp({ db, core, bot, env, root, admin });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const U = async (uid, p, body) => {
    const r = await fetch(url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dev-user': String(uid), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const lr = await fetch(url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'boss', password: 'correct-horse-battery' }) });
  const cookie = lr.headers.get('set-cookie').split(';')[0];
  const A = async (p, body) => {
    const r = await fetch(url + '/telegram-plugin/api' + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  // CLICK -> us: form-urlencoded, signed like CLICK does
  const C = async (stage, f, { json = false, badSign = false } = {}) => {
    const p = { service_id: '4321', click_paydoc_id: String(f.click_trans_id + 500000), action: stage === 'prepare' ? '0' : '1', error: '0', error_note: 'Success', sign_time: '2026-12-18 12:00:00', ...f };
    p.click_trans_id = String(p.click_trans_id);
    p.sign_string = badSign ? 'deadbeef'.repeat(4) : crypto.createHash('md5').update(`${p.click_trans_id}${p.service_id}${SECRET}${p.merchant_trans_id}${stage === 'complete' ? p.merchant_prepare_id : ''}${p.amount}${p.action}${p.sign_time}`).digest('hex');
    const r = await fetch(`${url}/click/${stage}`, { method: 'POST', headers: { 'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded' }, body: json ? JSON.stringify(p) : new URLSearchParams(p).toString() });
    assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /json/);
    return r.json();
  };
  return { server, url, core, U, A, C };
}
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(30); } return false; };

// ---------- switched off ----------
{
  const off = await boot(baseEnv);
  assert.equal((await off.U(7001, '/api/state')).body.payments.click, false);
  const r = await off.U(7001, '/api/buy/click', { id: 'stickman-studio' });
  assert.equal(r.status, 409);
  const c = await off.C('prepare', { click_trans_id: 1, merchant_trans_id: 'X', amount: '1' });
  assert.equal(c.error, -8);
  assert.equal((await off.A('/settings')).body.click.enabled, false);
  assert.equal((await off.A('/settings')).body.click.prepareUrl, 'https://shop.example.test/click/prepare');
  off.server.close();
  ok('Click off without CLICK_SERVICE_ID / MERCHANT_ID / SECRET_KEY: no option, 409, SHOP API answers -8, settings show the URLs');
}

const S = await boot({ ...baseEnv, ...clickEnv });
const { U, A, C } = S;
const price = (id) => S.core.product(id).price_uzs;

// ---------- order + payment link ----------
let order;
{
  const st = (await U(7002, '/api/state')).body;
  assert.equal(st.payments.click, true);
  const r = await U(7002, '/api/buy/click', { id: 'stickman-studio' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const u = new URL(r.body.url);
  assert.equal(u.origin + u.pathname, 'https://my.click.uz/services/pay/');
  assert.equal(u.searchParams.get('service_id'), '4321'); assert.equal(u.searchParams.get('merchant_id'), '987');
  assert.equal(u.searchParams.get('amount'), `${price('stickman-studio')}.00`);
  assert.equal(u.searchParams.get('transaction_param'), r.body.publicId);
  assert.equal(u.searchParams.get('return_url'), 'https://t.me/testbot');
  assert.ok(!r.body.url.includes(SECRET), 'the secret never leaves the server');
  const again = await U(7002, '/api/buy/click', { id: 'stickman-studio' });
  assert.equal(again.body.orderId, r.body.orderId, 'the open Click order is reused');
  order = await db.getOrder(r.body.orderId);
  assert.equal(order.method, 'click'); assert.equal(order.status, 'pending'); assert.equal(order.currency, 'UZS'); assert.equal(Number(order.amount), price('stickman-studio'));
  ok('Mini App: /api/buy/click creates (and reuses) a so\'m order and a my.click.uz link (service, merchant, N.NN amount, public id, bot return link)');
}

// ---------- Prepare ----------
const amt = `${price('stickman-studio')}.00`;
{
  assert.equal((await C('prepare', { click_trans_id: 11, merchant_trans_id: order.public_id, amount: amt }, { badSign: true })).error, -1);
  assert.equal((await C('prepare', { click_trans_id: 11, merchant_trans_id: order.public_id, amount: amt, action: '1' })).error, -3);
  assert.equal((await C('prepare', { click_trans_id: 11, merchant_trans_id: 'NOPE123', amount: amt })).error, -5);
  assert.equal((await C('prepare', { click_trans_id: 11, merchant_trans_id: order.public_id, amount: '1.00' })).error, -2);
  assert.equal((await C('prepare', { click_trans_id: 11, merchant_trans_id: order.public_id, amount: amt, service_id: '1' })).error, -8);
  const r = await fetch(`${S.url}/click/prepare`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'click_trans_id=1' });
  assert.equal((await r.json()).error, -8, 'missing fields');
  assert.equal((await fetch(`${S.url}/click/prepare`)).status, 405);
  const p1 = await C('prepare', { click_trans_id: 11, merchant_trans_id: order.public_id, amount: amt });
  assert.equal(p1.error, 0); assert.equal(p1.error_note, 'Success'); assert.equal(p1.click_trans_id, 11); assert.equal(p1.merchant_trans_id, order.public_id); assert.ok(p1.merchant_prepare_id > 0);
  const p2 = await C('prepare', { click_trans_id: 11, merchant_trans_id: order.public_id, amount: price('stickman-studio') + '' }, { json: true });
  assert.equal(p2.merchant_prepare_id, p1.merchant_prepare_id, 'repeated Prepare = same id (JSON body and "N" amount accepted too)');
  order.prep = p1.merchant_prepare_id;
  ok('Prepare: -1 bad sign, -3 action, -5 unknown order, -2 amount, -8 service / missing fields, 405 GET; success idempotent');
}

// ---------- Complete: failures, a payment CLICK cancelled, then success ----------
{
  const f = { click_trans_id: 11, merchant_trans_id: order.public_id, amount: amt, merchant_prepare_id: String(order.prep) };
  assert.equal((await C('complete', f, { badSign: true })).error, -1);
  assert.equal((await C('complete', { ...f, merchant_prepare_id: '999999' })).error, -6);
  assert.equal((await C('complete', { ...f, click_trans_id: 12 })).error, -6, 'another CLICK transaction cannot use this prepare id');
  assert.equal((await C('complete', { ...f, amount: '5.00' })).error, -2);
  assert.equal((await C('complete', { ...f, action: '0' })).error, -3);
  // CLICK says the card payment failed: annul, answer -9; the order stays open
  const c1 = await C('complete', { ...f, error: '-5017', error_note: 'Insufficient funds' });
  assert.equal(c1.error, -9);
  assert.equal((await db.clickTx(order.prep)).status, 'cancelled');
  assert.equal((await db.getOrder(order.id)).status, 'pending');
  assert.equal((await C('complete', f)).error, -9, 'a cancelled transaction cannot be completed later');
  assert.equal((await C('prepare', { click_trans_id: 11, merchant_trans_id: order.public_id, amount: amt })).error, -9, 'nor prepared again');
  ok('Complete: -1, -6 (unknown / foreign prepare id), -2, -3; CLICK error < 0 -> transaction annulled, -9, order still open');
}
{
  calls.length = 0;
  const p = await C('prepare', { click_trans_id: 12, merchant_trans_id: order.public_id, amount: amt });
  assert.equal(p.error, 0);
  const f = { click_trans_id: 12, merchant_trans_id: order.public_id, amount: amt, merchant_prepare_id: String(p.merchant_prepare_id) };
  const c = await C('complete', f);
  assert.equal(c.error, 0); assert.equal(c.merchant_confirm_id, p.merchant_prepare_id); assert.equal(c.click_trans_id, 12);
  const o = await db.getOrder(order.id);
  assert.equal(o.status, 'paid'); assert.equal(o.charge_id, 'click:12');
  assert.ok(await until(async () => (await db.getOrder(order.id)).delivered), 'delivered in the background');
  assert.ok(calls.some((x) => x.method === 'sendDocument' && x.params.chat_id === 7002), 'the file went to the buyer');
  assert.ok(await until(() => calls.some((x) => x.params?.chat_id === 9001 && /Yangi sotuv \(Click\)/.test(x.params.text || ''))), 'admins told');
  assert.equal((await C('complete', f)).error, -4, 'second Complete = Already paid');
  assert.equal((await C('prepare', { click_trans_id: 13, merchant_trans_id: order.public_id, amount: amt })).error, -4, 'a paid order cannot be prepared again');
  assert.equal((await U(7002, '/api/state')).body.products.find((x) => x.id === 'stickman-studio').owned, true);
  assert.equal((await U(7002, '/api/buy/click', { id: 'stickman-studio' })).status, 409, 'owned: no new Click order');
  const rev = (await A('/dashboard')).body;
  assert.ok(Number(rev.stats?.uzs ?? rev.stats?.revenue?.uzs ?? 1) >= 0);
  const set = (await A('/settings')).body.click;
  assert.equal(set.enabled, true); assert.equal(set.merchantApi, false); assert.equal(set.fiscal, false); assert.equal(set.stats.paid, 1); assert.equal(set.stats.uzs, price('stickman-studio'));
  ok('Complete success: order paid (charge click:<id>), product delivered + admins told in the background, repeats -> -4, Mini App shows it owned, admin settings stats');
}

// ---------- the customer already owns it when the money arrives (no Merchant API -> so'm balance) ----------
{
  const r = await U(7003, '/api/buy/click', { id: 'stickman-studio' });
  const o = await db.getOrder(r.body.orderId);
  const p = await C('prepare', { click_trans_id: 21, merchant_trans_id: o.public_id, amount: amt });
  assert.equal(p.error, 0);
  assert.equal((await A('/users/7003/grant', { product: 'stickman-studio' })).status, 200);   // meanwhile an admin gave it for free
  calls.length = 0;
  const c = await C('complete', { click_trans_id: 21, merchant_trans_id: o.public_id, amount: amt, merchant_prepare_id: String(p.merchant_prepare_id) });
  assert.equal(c.error, 0, 'CLICK hears success (the money was taken)');
  assert.ok(await until(async () => (await db.getOrder(o.id)).status === 'refunded'));
  assert.equal((await db.profile(7003)).balance_uzs, price('stickman-studio'), "the amount went to the so'm balance");
  assert.ok(calls.some((x) => x.params?.chat_id === 7003 && /balansingizga/.test(x.params.text || '')));
  assert.ok(calls.some((x) => x.params?.chat_id === 9001 && /balansga o'tkazildi/.test(x.params.text || '')));
  ok("already owned when CLICK completes: success to CLICK, order refunded, amount credited to the so'm balance, customer + admins told");
}

// ---------- Merchant API: automatic reversal, fiscal receipt ----------
S.server.close();
const M = await boot({ ...baseEnv, ...clickEnv, CLICK_MERCHANT_USER_ID: '55', CLICK_SPIC: '10305008001000000', CLICK_PACKAGE_CODE: '1514296', CLICK_VAT_PERCENT: '12', CLICK_TIN: '123456789' });
{
  // fiscal receipt after a normal payment
  const r = await M.U(7004, '/api/buy/click', { id: 'stickman-studio' });
  const o = await db.getOrder(r.body.orderId);
  const p = await M.C('prepare', { click_trans_id: 31, merchant_trans_id: o.public_id, amount: amt });
  clickCalls.length = 0;
  assert.equal((await M.C('complete', { click_trans_id: 31, merchant_trans_id: o.public_id, amount: amt, merchant_prepare_id: String(p.merchant_prepare_id) })).error, 0);
  assert.ok(await until(() => clickCalls.some((c) => /ofd_data\/submit_items/.test(c.url))));
  const f = clickCalls.find((c) => /submit_items/.test(c.url));
  assert.equal(f.method, 'POST'); assert.equal(f.url, 'https://api.click.uz/v2/merchant/payment/ofd_data/submit_items');
  const [uid, digest, ts] = f.headers.Auth.split(':');
  assert.equal(uid, '55'); assert.equal(digest, crypto.createHash('sha1').update(`${ts}${SECRET}`).digest('hex')); assert.ok(Math.abs(Number(ts) - Date.now() / 1000) < 60);
  const cents = price('stickman-studio') * 100;
  assert.equal(f.body.service_id, 4321); assert.equal(f.body.payment_id, 500031); assert.equal(f.body.received_card, cents);
  const it = f.body.items[0];
  assert.equal(it.SPIC, '10305008001000000'); assert.equal(it.PackageCode, '1514296'); assert.equal(it.Price, cents); assert.equal(it.Amount, 1);
  assert.equal(it.VATPercent, 12); assert.equal(it.VAT, Math.round((cents * 12) / 112)); assert.deepEqual(it.CommissionInfo, { TIN: '123456789' });
  assert.equal((await M.A('/settings')).body.click.fiscal, true);
  ok('fiscal receipt: Merchant API Auth (user:sha1(ts+secret):ts), submit_items with IKPU, package code, tiyin price, VAT inside the price, TIN');

  // a second CLICK payment for an order that is already paid -> reversal through the Merchant API
  const p2 = await M.C('prepare', { click_trans_id: 32, merchant_trans_id: o.public_id, amount: amt });
  assert.equal(p2.error, -4, 'Prepare already refuses a paid order');
  // sold out between Prepare and Complete: unique-stock product with one key
  assert.equal((await M.A('/products', { id: 'key-one', name: 'Key', section: 'program', delivery: 'text', stock_mode: 'unique', tagline: 't', price_stars: 10, price_uzs: 5000 })).status, 200);
  assert.equal((await M.A('/products/key-one/stock', { text: 'KEY-AAA' })).status, 200);
  const k = await M.U(7005, '/api/buy/click', { id: 'key-one' });
  const ko = await db.getOrder(k.body.orderId);
  const kp = await M.C('prepare', { click_trans_id: 41, merchant_trans_id: ko.public_id, amount: '5000.00' });
  assert.equal(kp.error, 0);
  await db.releaseStock(ko.id); await db.refreshStock();                                    // the hold lapsed ...
  assert.equal((await M.U(7006, '/api/buy/balance', { id: 'key-one' })).status >= 400, true);  // (7006 has no balance: just a sanity call)
  await db.creditBalance(7006, 5000, 'admin', 't');
  { const b = await M.U(7006, '/api/buy/balance', { id: 'key-one' }); assert.equal(b.status, 200, JSON.stringify(b.body)); }   // ... and someone else bought the last key
  clickCalls.length = 0; calls.length = 0;
  assert.equal((await M.C('complete', { click_trans_id: 41, merchant_trans_id: ko.public_id, amount: '5000.00', merchant_prepare_id: String(kp.merchant_prepare_id) })).error, 0);
  assert.ok(await until(() => clickCalls.some((c) => /reversal/.test(c.url))));
  const rv = clickCalls.find((c) => /reversal/.test(c.url));
  assert.equal(rv.method, 'DELETE'); assert.equal(rv.url, 'https://api.click.uz/v2/merchant/payment/reversal/4321/500041');
  assert.ok(await until(async () => (await db.getOrder(ko.id)).status === 'refunded'));
  assert.ok(calls.some((x) => x.params?.chat_id === 7005 && /kartangizga qaytarildi/.test(x.params.text || '')));
  assert.equal((await db.profile(7005)).balance_uzs, 0, 'reversed: nothing credited');
  // reversal refused -> balance
  const k2 = await M.A('/products/key-one/stock', { text: 'KEY-BBB' }); assert.equal(k2.status, 200);
  const kb = await M.U(7007, '/api/buy/click', { id: 'key-one' });
  const kbo = await db.getOrder(kb.body.orderId);
  const kbp = await M.C('prepare', { click_trans_id: 42, merchant_trans_id: kbo.public_id, amount: '5000.00' });
  await db.releaseStock(kbo.id); await db.refreshStock(); await M.U(7008, '/api/state'); await db.creditBalance(7008, 5000, 'admin', 't');
  { const b = await M.U(7008, '/api/buy/balance', { id: 'key-one' }); assert.equal(b.status, 200, JSON.stringify(b.body)); }
  reversalOk = false;
  assert.equal((await M.C('complete', { click_trans_id: 42, merchant_trans_id: kbo.public_id, amount: '5000.00', merchant_prepare_id: String(kbp.merchant_prepare_id) })).error, 0);
  assert.ok(await until(async () => (await db.profile(7007)).balance_uzs === 5000), 'reversal refused -> so\'m balance');
  reversalOk = true;
  ok('sold out between Prepare and Complete: CLICK hears success; Merchant API reversal (DELETE /payment/reversal/<service>/<paydoc>) -> refunded + told; refused reversal -> so\'m balance');
}

// ---------- unknown reversal outcome -> manual (never a second refund); follow-ups retried by the sweeper ----------
{
  // reversal times out: nothing credited, admins told to check by hand, follow-up 'manual'
  assert.equal((await M.A('/products/key-one/stock', { text: 'KEY-CCC' })).status, 200);
  const k = await M.U(7011, '/api/buy/click', { id: 'key-one' });
  const ko = await db.getOrder(k.body.orderId);
  const kp = await M.C('prepare', { click_trans_id: 61, merchant_trans_id: ko.public_id, amount: '5000.00' });
  await db.releaseStock(ko.id); await db.refreshStock(); await M.U(7012, '/api/state'); await db.creditBalance(7012, 5000, 'admin', 't');
  assert.equal((await M.U(7012, '/api/buy/balance', { id: 'key-one' })).status, 200);
  const realFetch = clickFetch; let hang = true;
  const timeoutFetch = async (url, opts) => { if (/reversal/.test(url) && hang) { clickCalls.push({ url }); throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); } return realFetch(url, opts); };
  const T = await (async () => { const env = { ...baseEnv, ...clickEnv, CLICK_MERCHANT_USER_ID: '55' }; const core = createCore({ db, tg, env, root, storage, clickFetch: timeoutFetch }); await core.init(); return core; })();
  calls.length = 0;
  const raw = (f) => { const p = { service_id: '4321', click_paydoc_id: String(f.click_trans_id + 500000), action: '1', error: '0', error_note: 'Success', sign_time: '2026-12-18 12:00:00', ...f, click_trans_id: String(f.click_trans_id) }; p.sign_string = crypto.createHash('md5').update(`${p.click_trans_id}${p.service_id}${SECRET}${p.merchant_trans_id}${p.merchant_prepare_id}${p.amount}${p.action}${p.sign_time}`).digest('hex'); return p; };
  // call the handler of this core directly (same SHOP API code, timing-out Merchant API)
  const { Readable } = await import('node:stream');
  const invoke = async (p) => { const req = Readable.from([new URLSearchParams(p).toString()]); req.method = 'POST'; req.headers = { 'content-type': 'application/x-www-form-urlencoded' }; let body = ''; const res = { writeHead() {}, end(b) { body = b; } }; await T.click.handle(req, res, new URL('http://x/click/complete')); return JSON.parse(body); };
  assert.equal((await invoke(raw({ click_trans_id: 61, merchant_trans_id: ko.public_id, amount: '5000.00', merchant_prepare_id: String(kp.merchant_prepare_id) }))).error, 0);
  assert.ok(await until(async () => (await db.clickTx(kp.merchant_prepare_id)).followup === 'manual'));
  assert.equal((await db.profile(7011)).balance_uzs, 0, 'unknown reversal outcome: NO automatic balance credit');
  assert.ok(calls.some((x) => x.params?.chat_id === 9001 && /natijasi noma'lum/.test(x.params.text || '')));
  assert.equal(await T.click.sweep(), 0, "'manual' is never retried");
  hang = false;
  // a crash right after Complete (paid, follow-up never ran): the sweeper delivers it later
  const r = await M.U(7013, '/api/buy/click', { id: 'stickman-studio' });
  const o = await db.getOrder(r.body.orderId);
  const pp = await M.C('prepare', { click_trans_id: 62, merchant_trans_id: o.public_id, amount: amt });
  assert.equal((await M.C('complete', { click_trans_id: 62, merchant_trans_id: o.public_id, amount: amt, merchant_prepare_id: String(pp.merchant_prepare_id) })).error, 0);
  assert.equal((await db.getOrder(o.id)).status, 'paid', 'paid inside Complete (one transaction with the CLICK row)');
  assert.ok(await until(async () => (await db.clickTx(pp.merchant_prepare_id)).followup === 'done'));
  await conn.query("UPDATE orders SET delivered = FALSE WHERE id = $1", [o.id]);   // as if the process died before delivering
  await conn.query("UPDATE click_transactions SET completed_at = now() - interval '5 minutes', followup = 'deliver' WHERE id = $1", [pp.merchant_prepare_id]);
  calls.length = 0;
  assert.ok((await M.core.click.sweep()) >= 1);
  assert.ok(await until(async () => (await db.getOrder(o.id)).delivered), 'the sweeper delivered it');
  assert.ok(calls.some((x) => x.method === 'sendDocument' && x.params.chat_id === 7013));
  assert.equal((await db.clickTx(pp.merchant_prepare_id)).followup, 'done');
  assert.equal(await M.core.click.sweep(), 0, 'nothing left');
  ok("reversal timeout -> follow-up 'manual', admins alerted, no balance credit, never retried; a crash before delivery is finished by the sweeper");
}

// ---------- bot: product card button + Click message ----------
{
  calls.length = 0;
  const bot = createBot({ db, tg, core: M.core, env: { ...baseEnv, ...clickEnv } }); await bot.init();
  await db.touchUser({ id: 7010, first_name: 'Bo' });
  await bot.handle({ update_id: 50, callback_query: { id: 'q1', from: { id: 7010, first_name: 'Bo' }, data: 'bk:stickman-studio', message: { message_id: 3, chat: { id: 7010, type: 'private' } } } });
  const msg = calls.find((x) => x.method === 'sendMessage' && x.params.chat_id === 7010 && /Click orqali to'lov/.test(x.params.text || ''));
  assert.ok(msg, 'Click instructions sent');
  const btn = msg.params.reply_markup.inline_keyboard[0][0];
  assert.match(btn.url, /^https:\/\/my\.click\.uz\/services\/pay\/\?service_id=4321&merchant_id=987&amount=\d+\.00&transaction_param=[A-Z0-9]+/);
  ok('bot: "Click orqali" (bk:<id>) sends the instructions with a my.click.uz button');
}

M.server.close();
console.log(`ALL ${n} CLICK CHECKS PASSED`);
process.exit(0);
