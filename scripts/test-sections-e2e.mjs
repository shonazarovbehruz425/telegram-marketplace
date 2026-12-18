// Sections end-to-end: admin API (create / validate / stock / reveal / delete), Mini App API (state, buy, item, send), delivery, concurrency, expiry, NO_STOCK refunds, modes. Real server on PGlite, fake Telegram. Usage: node scripts/test-sections-e2e.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';
import { createHttp } from '../src/http.mjs';
import { createAdmin } from '../src/admin.mjs';
import { createStorage } from '../src/storage.mjs';
import { createSealer } from '../src/secrets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'test-stock-key-0123456789' });
const calls = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-sec-'));
const storage = createStorage({ r2: null, dataDir: tmp });
let refundOk = true;
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { username: 'testbot' };
  if (method === 'refundStarPayment') { if (!refundOk) throw new Error('refund denied'); return true; }
  if (method === 'sendDocument') return { document: { file_id: 'd' } };
  if (method === 'sendPhoto') return { photo: [{ file_id: 'small' }, { file_id: 'big' }] };
  return { message_id: 1 };
} };
const env = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: '9001', VIEWS_TTL_SEC: '0' };
const core = createCore({ db, tg, env, root, storage }); await core.init();
const bot = createBot({ db, tg, core, env }); await bot.init();
const admin = createAdmin({ db, core, tg, env, root });
const server = createHttp({ db, core, bot, env, root, admin });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const lr = await fetch(url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'boss', password: 'correct-horse-battery' }) });
const cookie = lr.headers.get('set-cookie').split(';')[0];
const A = async (p, body) => {
  const r = await fetch(url + '/telegram-plugin/api' + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const U = async (uid, p, body) => {
  const r = await fetch(url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dev-user': String(uid), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
};
const sentTexts = () => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => c.params);

assert.equal((await A('/me')).body.stockKey.configured, true); ok('/me stockKey');

// ===== product creation / validation =====
let r = await A('/products', { id: 'chatgpt-plus', name: 'ChatGPT Plus', section: 'ai', price_stars: 100, price_uzs: 20000 });
assert.equal(r.status, 400); assert.equal(r.body.field, 'delivery');
r = await A('/products', { id: 'chatgpt-plus', name: 'ChatGPT Plus', section: 'ai', delivery: 'file', price_stars: 100, price_uzs: 20000 });
assert.equal(r.status, 400); assert.equal(r.body.field, 'delivery');
r = await A('/products', { id: 'chatgpt-plus', name: 'ChatGPT <Plus>', section: 'ai', delivery: 'account', duration: 'x'.repeat(41), price_stars: 100, price_uzs: 20000 });
assert.equal(r.status, 400); assert.equal(r.body.field, 'duration');
r = await A('/products', { id: 'chatgpt-plus', name: 'ChatGPT <Plus>', section: 'ai', delivery: 'account', duration: '1 oy', instructions: 'Kiring & <b>foydalaning</b>', category: 'Chat', price_stars: 100, price_uzs: 20000 });
assert.equal(r.status, 200, JSON.stringify(r.body));
r = await A('/products', { id: 'shared-link', name: 'Shared', section: 'ai', delivery: 'link', stock_mode: 'shared', price_stars: 50, price_uzs: 10000 });
assert.equal(r.status, 400); assert.equal(r.body.field, 'shared');
r = await A('/products', { id: 'shared-link', name: 'Shared', section: 'ai', delivery: 'link', stock_mode: 'shared', shared: { link: 'nope' }, price_stars: 50, price_uzs: 10000 });
assert.equal(r.status, 400); assert.equal(r.body.field, 'shared.link');
r = await A('/products', { id: 'shared-link', name: 'Shared', section: 'ai', delivery: 'link', stock_mode: 'shared', shared: { link: 'https://x.test/join?t=1', note: 'hi' }, price_stars: 50, price_uzs: 10000 });
assert.equal(r.status, 200, JSON.stringify(r.body));
r = await A('/products', { id: 'prog-file', name: 'Prog', section: 'program', delivery: 'file', tagline: 'tl', price_stars: 50, price_uzs: 10000 });
assert.equal(r.status, 400); assert.match(r.body.error, /ZIP/);
r = await A('/products', { id: 'prog-text', name: 'Prog key', section: 'program', delivery: 'text', stock_mode: 'unique', tagline: 'tl', price_stars: 50, price_uzs: 10000 });
assert.equal(r.status, 200);
r = await A('/products', { id: 'bad-sec', name: 'Bad', section: 'plugin', delivery: 'link', price_stars: 50, price_uzs: 10000 });
assert.equal(r.status, 400);
const list = (await A('/products')).body;
const gpt = list.find((p) => p.id === 'chatgpt-plus');
assert.equal(gpt.section, 'ai'); assert.equal(gpt.delivery, 'account'); assert.equal(gpt.stock_mode, 'unique'); assert.deepEqual(gpt.stock, { available: 0, reserved: 0, sold: 0 });
assert.equal(gpt.listed, false); assert.equal(gpt.available, false); assert.equal(gpt.has_shared, false);
assert.equal(list.find((p) => p.id === 'shared-link').has_shared, true);
assert.equal(list.find((p) => p.id === 'stickman-studio').section, 'plugin');
assert.ok(!JSON.stringify(list).includes('x.test/join'));
ok('create / validate / list shapes');

// ===== stock add / list / reveal / delete =====
r = await A('/products/chatgpt-plus/stock', { text: '' }); assert.equal(r.status, 400);
const lines = ['a1@mail.com:Pa:ss word1', 'a2@mail.com|pw2|bulk note', 'a1@mail.com:Pa:ss word1', 'broken line', 'a3@mail.com\tpw3'].join('\r\n');
r = await A('/products/chatgpt-plus/stock', { text: lines });
assert.equal(r.status, 200); assert.equal(r.body.added, 3); assert.equal(r.body.duplicates, 1); assert.deepEqual(r.body.invalid.map((x) => x.line), [4]);
r = await A('/products/chatgpt-plus/stock', { text: lines }); assert.equal(r.body.added, 0);
r = await A('/products/shared-link/stock', { text: 'https://a.b' }); assert.equal(r.status, 409);
r = await A('/products/stickman-studio/stock', { text: 'x' }); assert.equal(r.status, 409);
r = await A('/products/chatgpt-plus/stock', { text: Array.from({ length: 501 }, (_, i) => `u${i}:p${i}`).join('\n') }); assert.equal(r.status, 400);
const st = await A('/products/chatgpt-plus/stock?status=all'); assert.equal(st.body.counts.available, 3); assert.equal(st.body.items.length, 3);
assert.ok(st.body.items.every((i) => i.preview && !i.preview.includes('Pa:ss') && !i.preview.includes('pw') && i.unreadable === false));
assert.ok(!JSON.stringify(st.body).includes('Pa:ss word1'));
const first = st.body.items.at(-1);
const rv = await A(`/products/chatgpt-plus/stock/${first.id}/reveal`, {}); assert.equal(rv.status, 200); assert.equal(rv.body.fields.password, 'Pa:ss word1');
const raw = (await conn.query('SELECT data, enc FROM product_stock WHERE id = $1', [first.id]))[0]; assert.equal(raw.enc, true); assert.ok(!raw.data.includes('mail.com'));
assert.equal(core.product('chatgpt-plus').listed, true); assert.equal(core.product('chatgpt-plus').stock.available, 3);
const delId = st.body.items[0].id;
assert.equal((await A(`/products/chatgpt-plus/stock/${delId}/delete`, {})).status, 200);
assert.equal((await A(`/products/chatgpt-plus/stock/${delId}/delete`, {})).status, 409);
await A('/products/chatgpt-plus/stock', { text: 'a3@mail.com:pw3' });
assert.equal((await A('/products/chatgpt-plus/stock')).body.counts.available, 3);
ok('stock bulk add (dups / invalid / cap), sealed at rest, list masked, reveal, delete');

// ===== state, purchase, delivery, /api/item =====
const U1 = 5001, U2 = 5002, U3 = 5003;
for (const u of [U1, U2, U3]) { await db.touchUser({ id: u, first_name: 'User' + u, language_code: 'uz' }); await db.creditBalance(u, 1_000_000, 'admin', 't'); await db.creditStars(u, 5000, 'admin', 't'); }
let s = (await U(U1, '/api/state')).body;
const gv = s.products.find((p) => p.id === 'chatgpt-plus');
assert.equal(gv.section, 'ai'); assert.equal(gv.delivery, 'account'); assert.equal(gv.stock, 3); assert.equal(gv.soldOut, false); assert.equal(gv.repeatable, true);
assert.equal(gv.video, ''); assert.equal(gv.poster, ''); assert.deepEqual(gv.purchases, []); assert.equal(gv.duration, '1 oy');
assert.ok(!JSON.stringify(s).includes('foydalaning')); assert.ok(!JSON.stringify(s).includes('x.test/join'));
const stk = s.products.find((p) => p.id === 'stickman-studio'); assert.ok(stk.video.startsWith('/media/stickman-studio.mp4') && stk.poster.startsWith('/media/stickman-studio.jpg') && stk.section === 'plugin' && stk.stock === null);
assert.equal(s.products.find((p) => p.id === 'shared-link').stock, null);
assert.equal(s.products.find((p) => p.id === 'prog-text'), undefined, 'unconfigured -> unlisted');
const sig1 = s.sig;
calls.length = 0;
let b = await U(U1, '/api/buy/balance', { id: 'chatgpt-plus' }); assert.equal(b.status, 200, JSON.stringify(b.body));
await sleep(300);
const oid1 = b.body.orderId;
const msg = sentTexts().find((m) => m.chat_id === U1 && /Parol/.test(m.text || ''));
assert.ok(msg, 'delivery message sent'); assert.equal(msg.protect_content, true); assert.match(msg.text, /<code>a[123]@mail\.com<\/code>/);
assert.match(msg.text, /&lt;b&gt;foydalaning&lt;\/b&gt;/); assert.match(msg.text, /ChatGPT &lt;Plus&gt;/);
assert.ok(msg.text.length < 4000);
for (const m of sentTexts().filter((m) => m.chat_id === 9001)) assert.ok(!/pw[123]|Pa:ss/.test(m.text), 'no credentials in admin messages');
s = (await U(U1, '/api/state')).body; assert.notEqual(s.sig, sig1, 'sig changes with stock');
const gv2 = s.products.find((p) => p.id === 'chatgpt-plus'); assert.equal(gv2.stock, 2); assert.equal(gv2.purchases.length, 1); assert.equal(gv2.owned, true);
b = await U(U1, '/api/buy/wallet', { id: 'chatgpt-plus' }); assert.equal(b.status, 200, JSON.stringify(b.body)); const oid2 = b.body.orderId;
{ // a double tap right after: the same wallet within a few seconds is the same tap - refused, nothing taken
  const stockBefore = (await U(U1, '/api/state')).body.products.find((p) => p.id === 'chatgpt-plus').stock;
  const taps = await Promise.all([U(U1, '/api/buy/wallet', { id: 'chatgpt-plus' }), U(U1, '/api/buy/wallet', { id: 'chatgpt-plus' })]);
  for (const t of taps) { assert.equal(t.status, 409, JSON.stringify(t.body)); assert.equal(t.body.code, 'duplicate'); assert.ok(t.body.error); }
  assert.equal((await U(U1, '/api/state')).body.products.find((p) => p.id === 'chatgpt-plus').stock, stockBefore, 'the double tap consumed nothing');
}
await sleep(200);
const i1 = (await U(U1, '/api/item', { orderId: oid1 })).body, i2 = (await U(U1, '/api/item', { orderId: oid2 })).body;
assert.equal(i1.ok, true); assert.equal(i1.kind, 'account'); assert.notEqual(i1.fields.login, i2.fields.login); assert.equal(i1.product.id, 'chatgpt-plus');
assert.equal(i1.instructions, 'Kiring & <b>foydalaning</b>'); assert.equal((await U(U1, '/api/item', { orderId: oid1 })).headers.get('cache-control'), 'no-store');
assert.equal((await U(U2, '/api/item', { orderId: oid1 })).status, 404);
assert.equal((await U(U1, '/api/item', { orderId: 99999 })).status, 404);
assert.equal((await U(U1, '/api/item', {})).status, 404);
assert.equal((await U(U1, '/api/download', { orderId: oid1 })).status, 400);
calls.length = 0; assert.equal((await U(U1, '/api/send', { orderId: oid1 })).status, 200);
assert.ok(sentTexts().find((m) => /Parol/.test(m.text)).text.includes(i1.fields.login));
s = (await U(U1, '/api/state')).body; const pc = s.products.find((p) => p.id === 'chatgpt-plus').purchases; assert.equal(pc.length, 2); assert.equal(pc[0].orderId, oid2);
calls.length = 0;
b = await U(U2, '/api/buy/balance', { id: 'chatgpt-plus' }); assert.equal(b.status, 200); await sleep(300);
const alerts = sentTexts().filter((m) => m.chat_id === 9001 && /Zaxira/.test(m.text)); assert.ok(alerts.length >= 1); assert.match(alerts.at(-1).text, /tugadi/);
s = (await U(U3, '/api/state')).body; const so = s.products.find((p) => p.id === 'chatgpt-plus'); assert.equal(so.soldOut, true); assert.equal(so.stock, 0);
await db.setSetting('card_text', 'Karta');
for (const ep of ['balance', 'wallet', 'stars', 'card']) { const x = await U(U3, '/api/buy/' + ep, { id: 'chatgpt-plus' }); assert.equal(x.status, 409, ep); assert.equal(x.body.code, 'soldout'); }
assert.equal((await conn.query('SELECT count(*) AS c FROM orders WHERE user_id = $1', [U3]))[0].c, 0, 'sold-out attempts leave no orders');
assert.equal((await U(U3, '/media/chatgpt-plus.jpg')).status, 404); assert.equal((await U(U3, '/media/chatgpt-plus.mp4')).status, 404);
assert.equal(core.product('chatgpt-plus').stock.sold, 3);
ok('purchase: balance + wallet, repeatable, /api/item, redelivery, sold-out state, alerts, no leaks');

// ===== shared =====
calls.length = 0;
b = await U(U1, '/api/buy/balance', { id: 'shared-link' }); assert.equal(b.status, 200); await sleep(200);
b = await U(U2, '/api/buy/balance', { id: 'shared-link' }); assert.equal(b.status, 200); await sleep(200);
const sh = sentTexts().filter((m) => /x\.test\/join/.test(m.text || '')); assert.equal(sh.length, 2); assert.ok(sh.every((m) => m.protect_content));
assert.equal((await U(U2, '/api/item', { orderId: b.body.orderId })).body.fields.link, 'https://x.test/join?t=1');
assert.equal((await U(U3, '/api/state')).body.products.find((p) => p.id === 'shared-link').soldOut, false);
ok('shared mode: unlimited, same payload');

// ===== concurrency =====
await A('/products', { id: 'race-ai', name: 'Race', section: 'ai', delivery: 'text', price_stars: 10, price_uzs: 5000 });
await A('/products/race-ai/stock', { text: 'KEY-A\nKEY-B' });
const buyers = Array.from({ length: 12 }, (_, i) => 6000 + i);
for (const u of buyers) { await db.touchUser({ id: u, first_name: 'R' + u }); await db.creditBalance(u, 100000, 'admin', 't'); await db.creditStars(u, 100, 'admin', 't'); }
const prod = core.product('race-ai');
const results = await Promise.all(buyers.map((u, i) => (i % 3 === 0 ? db.payWithBalance(u, 'race-ai', prod.price_uzs)
  : i % 3 === 1 ? db.payWithStarsBalance(u, 'race-ai', prod.price_stars)
    : core.starsOrderFor(u, 'race-ai').then((o) => ({ res: o }), (e) => ({ error: e.code })))));
const won = results.filter((x) => x.order || x.res); const lost = results.filter((x) => x.error === 'soldout' || x.error === 'SOLD_OUT');
assert.equal(won.length, 2, JSON.stringify(results.map((x) => x.error || 'won'))); assert.equal(lost.length, 10);
const rows = await conn.query("SELECT status, order_id FROM product_stock WHERE product_id = 'race-ai'");
assert.equal(rows.length, 2); assert.ok(rows.every((x) => x.status !== 'available')); assert.equal(new Set(rows.map((x) => x.order_id)).size, 2);
await db.refreshStock(); const cnt = db.stockCounts('race-ai'); assert.equal(cnt.available, 0); assert.equal(cnt.sold + cnt.reserved, 2);
for (const [i, u] of buyers.entries()) { const bal = await db.getUser(u); const spent = (100000 - Number(bal.balance_uzs)) + (100 - Number(bal.balance_stars)); assert.equal(spent > 0, !!results[i].order, `buyer ${i} debit matches outcome`); }
ok('concurrency: 12 buyers race for 2 items -> exactly 2 win, losers not charged, no duplicates');

// ===== reservation expiry + NO_STOCK refund =====
await A('/products', { id: 'one-ai', name: 'One', section: 'ai', delivery: 'text', price_stars: 10, price_uzs: 5000 });
await A('/products/one-ai/stock', { text: 'ONLY-KEY' });
const early = await core.starsOrderFor(7001, 'one-ai');
await assert.rejects(() => core.starsOrderFor(7002, 'one-ai'), (e) => e.code === 'SOLD_OUT');
assert.equal(core.product('one-ai').stock.reserved, 1); assert.equal(core.product('one-ai').available, false);
await conn.query("UPDATE product_stock SET reserved_until = now() - interval '1 minute' WHERE product_id = 'one-ai'");
await db.refreshStock(); assert.equal(core.product('one-ai').stock.available, 1);
const late = await core.starsOrderFor(7002, 'one-ai');
assert.equal((await conn.query("SELECT order_id FROM product_stock WHERE product_id = 'one-ai'"))[0].order_id, late.id);
calls.length = 0;
await assert.rejects(() => core.completeOrder(early.id, 'CHARGE-LATE'), (e) => e.code === 'NO_STOCK');
assert.equal((await db.getOrder(early.id)).status, 'refunded');
assert.ok(calls.some((c) => c.method === 'refundStarPayment' && c.params.telegram_payment_charge_id === 'CHARGE-LATE'));
assert.ok(sentTexts().some((m) => m.chat_id === 7001 && /Stars/.test(m.text))); assert.ok(sentTexts().some((m) => m.chat_id === 9001 && /Zaxira/.test(m.text)));
const paidLate = await core.completeOrder(late.id, 'CHARGE-OK'); assert.equal(paidLate.status, 'paid');
assert.equal((await U(7002, '/api/item', { orderId: late.id })).body.fields.text, 'ONLY-KEY');
await A('/products/one-ai/stock', { text: 'SECOND' });
const x1 = await core.starsOrderFor(7003, 'one-ai');
await conn.query("UPDATE product_stock SET reserved_until = now() - interval '1 minute' WHERE order_id = $1", [x1.id]);
await core.starsOrderFor(7004, 'one-ai');
refundOk = false;
await assert.rejects(() => core.completeOrder(x1.id, 'CH-X'), (e) => e.code === 'NO_STOCK');
assert.equal((await db.getOrder(x1.id)).status, 'review'); assert.equal((await db.getOrder(x1.id)).charge_id, 'CH-X'); refundOk = true;
assert.equal((await A('/users/7005/grant', { product: 'one-ai' })).status, 404);
await db.touchUser({ id: 7005, first_name: 'G' });
const g2 = await A('/users/7005/grant', { product: 'one-ai' }); assert.equal(g2.status, 409); assert.equal(g2.body.error, 'Zaxira tugagan');
assert.equal((await conn.query('SELECT status FROM orders WHERE user_id = 7005'))[0].status, 'cancelled');
await A('/products/one-ai/stock', { text: 'THIRD' });
const ap = await A(`/orders/${x1.id}/approve`, {}); assert.equal(ap.status, 200); assert.equal((await db.getOrder(x1.id)).status, 'paid');
ok('expiry returns item; late payer -> NO_STOCK + Stars refund; refund failure parks in review; grant 409; approve after restock');

// ===== release on cancel / reject / expire sweeper =====
await A('/products/one-ai/stock', { text: 'K4\nK5\nK6' });
await db.refreshStock();
const base0 = db.stockCounts('one-ai').reserved;
const o1 = await core.cardOrderFor(7010, 'one-ai'); assert.equal(db.stockCounts('one-ai').reserved, base0 + 1);
await db.setStatus(o1.id, 'cancelled'); assert.equal(db.stockCounts('one-ai').reserved, base0);
const o2 = await core.cardOrderFor(7011, 'one-ai'); await db.setReceipt(o2.id, 'f', 'photo'); assert.equal(db.stockCounts('one-ai').reserved, base0 + 1);
await db.setStatus(o2.id, 'awaiting_receipt'); assert.equal(db.stockCounts('one-ai').reserved, base0);
const o3 = await core.starsOrderFor(7012, 'one-ai'); await conn.query("UPDATE orders SET created_at = now() - interval '3 hours' WHERE id = $1", [o3.id]);
const exp = await core.sweepExpired(); assert.ok(exp.some((e) => e.id === o3.id)); assert.equal(db.stockCounts('one-ai').reserved, base0);
await A('/products/prog-text/stock', { text: 'P1\nP2' });
const c1 = await core.cardOrderFor(7020, 'one-ai'); await core.cardOrderFor(7020, 'prog-text'); const c3 = await core.cardOrderFor(7020, 'one-ai');
assert.equal((await db.getOrder(c1.id)).status, 'cancelled');
assert.equal(await core.canPay(await db.getOrder(c3.id)), true);
ok('release on cancel / reject / expiry; card alternation does not hoard; canPay');

// ===== plugins keep one-purchase rule =====
const pl = await db.createOrder(7030, 'stickman-studio', 'stars', 500, 'XTR', 'pending'); await db.markPaid(pl, 'c1');
const pl2 = await db.createOrder(7030, 'stickman-studio', 'stars', 500, 'XTR', 'pending'); await assert.rejects(() => db.markPaid(pl2, 'c2'), (e) => e.code === '23505');
assert.equal(await core.owns(7030, 'stickman-studio'), true); assert.equal(await core.owns(5001, 'chatgpt-plus'), false);
ok('plugins keep one-purchase rule');

// ===== kind-change conflicts, mode switches =====
r = await A('/products/chatgpt-plus', { delivery: 'link' }); assert.equal(r.status, 409);
r = await A('/products/chatgpt-plus', { section: 'program' }); assert.equal(r.status, 400);
r = await A('/products/chatgpt-plus', { section: 'program', delivery: 'text' }); assert.equal(r.status, 409);
r = await A('/products/shared-link', { stock_mode: 'unique' }); assert.equal(r.status, 409, 'paid shared product');
r = await A('/products/chatgpt-plus', { price_stars: 111, stock_mode: 'shared', shared: { login: 'a', password: 'b' } }); assert.equal(r.status, 409);
r = await A('/products/chatgpt-plus', { price_stars: 111 }); assert.equal(r.status, 200); assert.equal(core.product('chatgpt-plus').price_stars, 111);
await A('/products', { id: 'tmp-ai', name: 'Tmp', section: 'ai', delivery: 'text', price_stars: 10, price_uzs: 5000 });
r = await A('/products/tmp-ai', { stock_mode: 'shared' }); assert.equal(r.status, 400);
r = await A('/products/tmp-ai', { stock_mode: 'shared', shared: { text: 'CODE-1' } }); assert.equal(r.status, 200); assert.equal(core.product('tmp-ai').listed, true);
r = await A('/products/tmp-ai', { stock_mode: 'unique' }); assert.equal(r.status, 200); assert.equal(core.product('tmp-ai').hasShared, false);
r = await A('/products/tmp-ai', { delivery: 'link' }); assert.equal(r.status, 200);
r = await A('/products/stickman-studio', { tagline: 'edited tagline' }); assert.equal(r.status, 200); assert.equal(core.product('stickman-studio').section, 'plugin');
r = await A('/products/tmp-ai/delete', {}); assert.equal(r.status, 200);
const dash = (await A('/dashboard')).body.stats;
assert.ok(dash.lowStock.some((x) => x.id === 'chatgpt-plus' && x.available === 0)); assert.ok(dash.sections.ai >= 3); assert.equal(dash.sections.plugin, core.listedProducts('plugin').length);
ok('kind-change conflicts, mode switches, dashboard lowStock / sections');

// ===== unreadable key =====
const other = createSealer('another-key-1234567890');
await conn.query("UPDATE product_stock SET data = $1 WHERE id = (SELECT id FROM product_stock WHERE product_id = 'one-ai' AND status = 'available' ORDER BY id LIMIT 1)", [other.seal({ text: 'ZZZ' }).data]);
const lst = (await A('/products/one-ai/stock?status=available')).body; assert.ok(lst.items.some((i) => i.unreadable));
const bad = lst.items.find((i) => i.unreadable);
assert.equal((await A(`/products/one-ai/stock/${bad.id}/reveal`, {})).status, 409);
// buy until the unreadable one is bound to an order, then the buyer is told the admin will send it
await conn.query("UPDATE product_stock SET status = 'sold' WHERE product_id = 'one-ai' AND id <> $1 AND status = 'available'", [bad.id]);
await db.touchUser({ id: 7040, first_name: 'Z' }); await db.creditBalance(7040, 100000, 'admin', 't');
calls.length = 0;
const ub = await db.payWithBalance(7040, 'one-ai', 5000); assert.ok(!ub.error, JSON.stringify(ub));
await core.finishBalancePurchase(ub);
assert.ok(sentTexts().some((m) => m.chat_id === 7040 && /Admin/i.test(m.text) && !/ZZZ/.test(m.text)));
assert.ok(sentTexts().some((m) => m.chat_id === 9001 && /kalit mos kelmadi/.test(m.text)));
assert.equal((await db.getOrder(ub.order.id)).delivered, false);
assert.equal((await U(7040, '/api/item', { orderId: ub.order.id })).status, 409);
ok('unreadable item: flagged, never sent, admin told');

// ===== track + analytics =====
const t = await U(U1, '/api/track', { sid: 's1', events: [{ n: 'section', t: 'ai', ago: 0 }, { n: 'item_view', t: 'x', ago: 0 }, { n: 'item_copy', t: 'x', ago: 0 }, { n: 'nope', t: '', ago: 0 }] });
assert.equal(t.body.n, 3);
const an = (await A('/analytics?days=7')).body; assert.deepEqual(an.sections.map((x) => x.id), ['plugin', 'program', 'ai']); assert.equal(an.sections[2].sessions, 1);
ok('track allow-list + analytics.sections');

// ===== program file via storage + media rules =====
const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(100)]);
const key = storage.newKey('package', 'prog.zip'); await storage.putStream(key, Readable.from([zip]), zip.length);
r = await A('/products', { id: 'my-prog', name: 'My Prog', section: 'program', delivery: 'file', tagline: 'tl', package_key: key, price_stars: 40, price_uzs: 9000, instructions: 'Run setup.exe' });
assert.equal(r.status, 200, JSON.stringify(r.body));
const mp = core.product('my-prog'); assert.equal(mp.available, true); assert.equal(mp.listed, true); assert.equal(mp.hasPreview, false); assert.equal(mp.hasCover, false); assert.equal(mp.stock, null);
s = (await U(U1, '/api/state')).body; const pv = s.products.find((p) => p.id === 'my-prog'); assert.equal(pv.video, ''); assert.equal(pv.poster, ''); assert.equal(pv.delivery, 'file');
calls.length = 0;
b = await U(U1, '/api/buy/balance', { id: 'my-prog' }); assert.equal(b.status, 200); await sleep(300);
assert.ok(calls.some((c) => c.method === 'sendDocument' && !/INSTALL/.test(c.params.caption || '') && /SHA-256/.test(c.params.caption || '')));
assert.ok(sentTexts().some((m) => m.chat_id === U1 && /Run setup\.exe/.test(m.text)));
assert.equal((await U(U1, '/api/buy/balance', { id: 'my-prog' })).status, 409);
assert.equal((await U(U1, '/media/my-prog.mp4')).status, 404); assert.equal((await U(U1, '/media/my-prog.jpg')).status, 404);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0]), Buffer.alloc(40)]);
const pk = storage.newKey('poster', 'c.png'); await storage.putStream(pk, Readable.from([png]), png.length);
r = await A('/products/my-prog', { poster_key: pk }); assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(core.product('my-prog').hasCover, true); assert.equal((await U(U1, '/media/my-prog.jpg')).status, 200); assert.equal((await U(U1, '/media/my-prog.mp4')).status, 404);
const cu = await core.coverUpload(core.product('my-prog')); assert.ok(cu.photo.path || cu.photo.buffer); assert.match(cu.photo.filename, /c\.png/);
r = await A('/products/my-prog', { clear_poster: true }); assert.equal(r.status, 200); assert.equal(core.product('my-prog').hasCover, false); assert.equal(await core.coverUpload(core.product('my-prog')), null);
ok('program/file: optional media, delivery text, instructions follow-up, media 404 rules, cover upload / clear');

assert.ok(core.stockSummary().some((x) => x.id === 'one-ai' && typeof x.available === 'number'));
// ---------- views: people who opened a product page (catalog order + "N ko'rish") ----------
{
  const st0 = (await U(6101, '/api/state')).body.products;
  const listed = st0.filter((p) => p.listed);
  assert.ok(listed.length >= 3 && listed.every((p) => Number.isInteger(p.views)), 'every product carries views');
  const [a, b, c] = listed.slice(-3).map((p) => p.id);
  const v0 = Object.fromEntries(st0.map((p) => [p.id, p.views]));
  const T = (uid, events) => U(uid, '/api/track', { sid: `s${uid}`, events });
  // a: 3 people (one of them twice, also via a repeated event in one batch), b: 1 person, c: nobody; unknown ids / other events never count
  await T(6101, [{ n: 'product', t: a, ago: 0 }, { n: 'product', t: a, ago: 10 }, { n: 'view', t: 'catalog', ago: 0 }]);
  await T(6101, [{ n: 'product', t: a, ago: 0 }]);
  await T(6102, [{ n: 'product', t: a, ago: 0 }, { n: 'product', t: b, ago: 0 }]);
  await T(6103, [{ n: 'product', t: a, ago: 0 }, { n: 'product', t: 'no-such-product', ago: 0 }, { n: 'buy', t: c, ago: 0 }]);
  const st1 = (await U(6104, '/api/state')).body.products;
  const v = (id) => st1.find((p) => p.id === id).views;
  assert.equal(v(a) - v0[a], 3, 'unique people, not page loads'); assert.equal(v(b) - v0[b], 1); assert.equal(v(c), v0[c], "'buy' is not a view");
  assert.ok(!st1.some((p) => p.id === 'no-such-product'));
  assert.equal((await db.productViewCounts()).get('no-such-product'), undefined, 'unknown ids are not stored');
  // the bot's product card is a view too (callback p:<id>)
  await db.touchUser({ id: 6105, first_name: 'V' });
  await bot.handle({ update_id: 1, callback_query: { id: 'cbv', from: { id: 6105, first_name: 'V' }, data: `p:${c}`, message: { message_id: 1, chat: { id: 6105, type: 'private' } } } }).catch(() => {});
  await sleep(50);
  assert.equal(((await db.productViewCounts()).get(c) || 0) - v0[c], 1, 'bot card opened = a view');
}
ok("views: one per person per product (Mini App product page + bot card), unknown ids / other events ignored, served in /api/state");

console.log('ALL SECTION E2E CHECKS PASSED');
process.exit(0);
