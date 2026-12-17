// Regression tests for the backend review fixes: reservation hoarding (SEC-1), keyed fingerprints (SEC-2), plain-row sealing (SEC-3),
// weak keys (SEC-4), absurd ids / pages (SEC-5), admin login lockout (SEC-6), racing card / Stars orders (STK-1), parked Stars orders (STK-4),
// double delivery (STK-6), card text without a version (STK-7), stock sealed with another key (MA-6 / ADM-1), duplicate-owned approvals (ADM-6).
// Real http server + admin + bot + core + db (PGlite), fake Telegram. Usage: node scripts/test-backend-fixes.mjs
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
import { createSealer, STOCK_KEY_MIN } from '../src/secrets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = 'fixes-test-stock-key-0123456789';
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: KEY });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-fixes-'));
const storage = createStorage({ r2: null, dataDir: tmp });
const quiet = process.env.VERBOSE ? () => {} : null;
if (quiet === null) { const o = console.log; console.log = (...a) => { if (/^(ok |ALL )/.test(String(a[0]))) o(...a); }; const e = console.error; console.error = () => {}; void e; }

// ---------- fake Telegram ----------
const calls = [];
let refundFailures = 0;          // the next N refund calls fail
let refundCalls = 0;
const tg = {
  token: '1:test',
  call: async (method, params = {}, files) => {
    calls.push({ method, params });
    if (method === 'getMe') return { username: 'testbot' };
    if (method === 'refundStarPayment') { refundCalls++; if (refundFailures > 0) { refundFailures--; throw new Error('refund denied'); } return true; }
    if (method === 'createInvoiceLink') return 'https://t.me/$inv';
    if (method === 'sendPhoto') return { message_id: 1, photo: [{ file_id: 's' }, { file_id: 'b' }] };
    return { message_id: 1 };
  },
};
const sentTo = (chat, re) => calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === chat && re.test(String(c.params.text)));

async function boot(useDb, env = {}) {
  const e = { BOT_TOKEN: '1:test', ADMIN_IDS: '9001', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', PUBLIC_URL: 'https://shop.example.test', ...env };
  const core = createCore({ db: useDb, tg, env: e, root, storage }); await core.init();
  const bot = createBot({ db: useDb, tg, core, env: e }); await bot.init();
  const admin = createAdmin({ db: useDb, core, tg, env: e, root });
  const server = createHttp({ db: useDb, core, bot, env: e, root, admin });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}`, core, bot };
}
const main = await boot(db);
const { core, url } = main;
let cookie = '';
const login = async (u = url, hdr = {}, password = 'correct-horse-battery') => fetch(u + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json', ...hdr }, body: JSON.stringify({ login: 'boss', password }) });
cookie = (await login()).headers.get('set-cookie').split(';')[0];
const adminCall = (u0, ck) => async (p, body, hdr = {}) => {
  const r = await fetch(u0 + '/telegram-plugin/api' + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: ck, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }), ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const A = adminCall(url, cookie);
const U = async (id, p, body) => {
  const r = await fetch(url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', 'x-dev-user': String(id) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
let n = 0; const ok = (s) => console.log(`ok ${++n} ${s}`);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const one = async (sql, ...p) => (await conn.query(sql, p))[0];
const num = async (sql, ...p) => Number((await one(sql, ...p)).n);
const base = { price_stars: 100, price_uzs: 20000, category: 'Chat', version: '1.0.0', tagline: 't', description: 'd' };
let sortNo = 500;
const mk = async (id, o = {}) => { await db.createProduct({ ...base, id, name: id, section: 'ai', delivery: 'text', stock_mode: 'unique', sort_order: ++sortNo, ...o }); };
const texts = (k, prefix) => Array.from({ length: k }, (_, i) => ({ text: `${prefix}-${i + 1}-${crypto.randomBytes(3).toString('hex')}` }));
const mkUser = async (id, uzs = 0, stars = 0) => { await db.touchUser({ id, first_name: 'U' + id, language_code: 'uz' }); if (uzs) await db.creditBalance(id, uzs, 'admin', 't'); if (stars) await db.creditStars(id, stars, 'admin', 't'); return id; };
await db.setSetting('card_text', 'Karta 8600 0000 0000 0000');

// ======================================================================================================
// SEC-2 / SEC-4 (unit): keyed fingerprint, key id, weak flag
{
  const s = createSealer(KEY); const s2 = createSealer(KEY + 'x'); const w = createSealer('abc'); const none = createSealer('');
  assert.equal(s.weak, false); assert.equal(w.weak, true); assert.equal(w.configured, true); assert.equal(none.weak, false); assert.equal(STOCK_KEY_MIN, 16);
  assert.match(s.kid, /^[0-9a-f]{16}$/); assert.notEqual(s.kid, s2.kid); assert.equal(none.kid, '');
  assert.equal(s.seal({ a: 1 }).kid, s.kid); assert.equal(none.seal({ a: 1 }).kid, '');
  const fp = s.fingerprint('account\0bob@example.com\0hunter2');
  assert.ok(fp.startsWith('h1:')); assert.notEqual(fp.slice(3), sha('account\0bob@example.com\0hunter2'), 'not the plain hash');
  assert.equal(fp, s.fingerprint('account\0bob@example.com\0hunter2'), 'stable'); assert.notEqual(fp, s2.fingerprint('account\0bob@example.com\0hunter2'), 'depends on the key');
  assert.equal(none.fingerprint('x'), sha('x'), 'no key: the plain hash (nothing to protect)');
  assert.equal(s.open(s.seal({ a: 1 }).data, true).a, 1);
  ok('sealer: key id, weak flag (< 16 chars), keyed fingerprint (HMAC, own key), plain hash without a key');
}

// SEC-2: stored fingerprints are keyed; legacy rows are backfilled; duplicates are still caught
{
  await mk('fp-acc', { delivery: 'account' });
  const r = await db.addStock('fp-acc', [{ login: 'bob@example.com', password: 'hunter2' }]);
  assert.equal(r.added, 1);
  const row = await one(`SELECT fp, kid, enc FROM product_stock WHERE product_id = 'fp-acc'`);
  assert.ok(row.fp.startsWith('h1:') && row.enc && row.kid === db.sealer.kid);
  for (const guess of ['hunter2', 'password']) assert.notEqual(row.fp, sha(['account', 'bob@example.com', guess].join('\0')), 'a dictionary attack on the dump finds nothing');
  assert.equal((await db.addStock('fp-acc', [{ login: 'bob@example.com', password: 'hunter2', note: 'other note' }])).duplicates, 1, 'same login + password = duplicate');
  // a row written by the old code: plain SHA-256 fingerprint, sealed data without a key id
  const legacy = db.sealer.seal({ login: 'old@example.com', password: 'oldpw' });
  const legacyFp = sha(['account', 'old@example.com', 'oldpw'].join('\0'));
  await conn.query(`INSERT INTO product_stock (product_id, data, enc, fp, kid) VALUES ('fp-acc', $1, TRUE, $2, '')`, [legacy.data, legacyFp]);
  await db.refreshStock(); assert.equal(db.stockCounts('fp-acc').available, 1, 'a sealed row without key id is not sold until it is adopted');
  await db.migrate();
  await db.refreshStock();
  const rows = await conn.query(`SELECT fp, kid FROM product_stock WHERE product_id = 'fp-acc' ORDER BY id`);
  assert.ok(rows.every((x) => x.fp.startsWith('h1:') && x.kid === db.sealer.kid), 'migrate() rewrote the fingerprint and adopted the row');
  assert.equal(db.stockCounts('fp-acc').available, 2);
  assert.equal((await db.addStock('fp-acc', [{ login: 'old@example.com', password: 'oldpw' }])).duplicates, 1, 'the backfilled fingerprint still detects the duplicate');
  await db.migrate(); assert.equal(await num(`SELECT count(*) AS n FROM product_stock WHERE product_id = 'fp-acc' AND fp NOT LIKE 'h1:%'`), 0, 'idempotent');
  ok('SEC-2: stock fingerprints are HMACs (a dump cannot be dictionary-attacked), legacy rows are backfilled on boot, duplicates still caught');
}

// ======================================================================================================
// MA-6 / ADM-1: stock sealed with another or lost key is never sold; the admin can clear it; the right key brings it back
{
  await mk('key-acc', { delivery: 'account' }); await mk('key-shared', { delivery: 'link', stock_mode: 'shared', shared: { link: 'https://shared.example/join' } });
  await db.addStock('key-acc', [{ login: 'a@x.test', password: 'p1' }, { login: 'b@x.test', password: 'p2' }, { login: 'c@x.test', password: 'p3' }]);
  await db.reload();
  assert.equal(core.product('key-acc').stock.available, 3); assert.equal(core.product('key-shared').available, true);
  // the same database, booted with a WRONG key (and without any key)
  const dbWrong = await createDb(conn, { stockKey: 'a-completely-wrong-key-0000' });
  const dbNone = await createDb(conn);
  await mkUser(7002, 1_000_000, 5000);
  for (const d of [dbWrong, dbNone]) {
    assert.equal(d.stockCounts('key-acc').available, 0, 'nothing readable is left to sell'); assert.equal(d.stockCounts('key-acc').total, 3);
    assert.equal(d.unreadableCount('key-acc'), 3); assert.equal(d.sharedOk('key-shared'), false);
    assert.equal(await d.reserveStock(await d.createOrder(7001, 'key-acc', 'stars', 100, 'XTR', 'pending'), 'key-acc', 600), null, 'cannot reserve');
    assert.deepEqual(await d.payWithBalance(7002, 'key-acc', 20000), { error: 'soldout' }, 'balance purchase refused, nothing charged');
    assert.deepEqual(await d.payWithStarsBalance(7002, 'key-acc', 100), { error: 'soldout' });
  }
  assert.equal(await db.starsBalance(7002), 5000); assert.equal((await db.profile(7002)).balance_uzs, 1_000_000); assert.equal(await num(`SELECT count(*) AS n FROM orders WHERE user_id = 7002`), 0, 'no order, no charge');
  const lw = await dbWrong.listStock('key-acc', { status: 'available' });
  assert.equal(lw.unreadable, 3); assert.equal(lw.items.length, 3, 'the admin still sees the rows'); assert.ok(lw.items.every((i) => i.unreadable));
  // a server running on the wrong key tells customers "sold out" and refuses every purchase route, without charging
  const wrongSrv = await boot(dbWrong, { ADMIN_LOGIN: 'boss2' });
  const Uw = async (id, p, body) => { const r = await fetch(wrongSrv.url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', 'x-dev-user': String(id) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const st = (await Uw(7002, '/api/state')).body.products;
  for (const id of ['key-acc', 'key-shared']) { const p = st.find((x) => x.id === id); assert.ok(p, id + ' stays visible'); assert.equal(p.soldOut, true, id + ' shows as sold out'); }
  assert.equal(st.find((x) => x.id === 'key-acc').stock, 0);
  for (const route of ['balance', 'wallet', 'stars', 'card']) for (const id of ['key-acc', 'key-shared']) { const r = await Uw(7002, '/api/buy/' + route, { id }); assert.equal(r.status, 409, `${route} ${id}`); assert.equal(r.body.code, 'soldout'); }
  assert.equal(await num(`SELECT count(*) AS n FROM orders WHERE user_id = 7002`), 0); assert.equal((await db.profile(7002)).balance_uzs, 1_000_000);
  // the admin can clear rows of a lost key (they are not "available" for sale, but they are free)
  const dead = lw.items[0];
  assert.equal(await dbWrong.deleteStock('key-acc', dead.id), true, 'unreadable free rows can be deleted');
  assert.equal(await dbWrong.deleteStock('key-acc', dead.id), false);
  // a readable plain item is sold even when unreadable rows sit before it
  const dbMixed = await createDb(conn);
  await dbMixed.addStock('key-acc', [{ login: 'plain@x.test', password: 'plainpw' }]);
  assert.equal(dbMixed.stockCounts('key-acc').available, 1);
  const buyMixed = await dbMixed.payWithBalance(7002, 'key-acc', 20000); assert.ok(buyMixed.order, 'the readable plain row was sold, not an unreadable sealed one');
  assert.equal((await dbMixed.itemFor(buyMixed.order)).fields.login, 'plain@x.test');
  // the right key brings everything back; a row from before key ids existed is adopted by it
  const legacy = db.sealer.seal({ login: 'legacy@x.test', password: 'lp' });
  await conn.query(`INSERT INTO product_stock (product_id, data, enc, fp, kid) VALUES ('key-acc', $1, TRUE, 'legacy-fp', '')`, [legacy.data]);
  const dbBack = await createDb(conn, { stockKey: KEY });
  assert.equal(dbBack.stockCounts('key-acc').available, 3, '2 left of the 3 sealed + the adopted legacy row (the plain one was sold)'); assert.equal(dbBack.unreadableCount('key-acc'), 0);
  assert.equal(dbBack.sharedOk('key-shared'), true);
  const hz = await db.stockHealth(); assert.equal(typeof hz.plainRows, 'number'); assert.equal(hz.unreadableShared, 0);
  const hw = await dbWrong.stockHealth(); assert.ok(hw.unreadableRows >= 2); assert.equal(hw.unreadableShared, 1);
  wrongSrv.server.close();
  ok('MA-6 / ADM-1: rows and shared payloads of another / lost key are never sold or charged for (every buy route 409 soldout), stay visible + deletable, a readable row is sold instead, the right key restores them');
}

// ======================================================================================================
// SEC-1: one account cannot pin the shelf
{
  const prods = [];
  for (let i = 0; i < 6; i++) { const id = `hoard-${i}`; await mk(id); await db.addStock(id, texts(2, id)); prods.push(id); }
  await db.reload();
  const C = await mkUser(7101), D = await mkUser(7102, 1_000_000);
  // the report: stars + card on a 2-item product used to take BOTH items
  assert.equal((await U(C, '/api/buy/stars', { id: 'hoard-0' })).status, 200);
  assert.equal((await U(C, '/api/buy/card', { id: 'hoard-0' })).status, 200);
  assert.equal(core.product('hoard-0').stock.reserved, 1, 'a customer holds one item, not one per payment method');
  const buyD = await U(D, '/api/buy/balance', { id: 'hoard-0' }); assert.equal(buyD.status, 200, 'another customer can still buy the second item: ' + JSON.stringify(buyD.body));
  // one reservation per customer across ALL products
  for (const id of prods) { const a = await U(C, '/api/buy/stars', { id }); assert.equal(a.status, 200, id); }
  for (const id of prods) { const a = await U(C, '/api/buy/card', { id }); assert.equal(a.status, 200, id); }
  const heldByC = await num(`SELECT count(*) AS n FROM product_stock s JOIN orders o ON o.id = s.order_id WHERE o.user_id = $1 AND s.status = 'reserved'`, C);
  assert.equal(heldByC, 1, 'six products, still one held item');
  const ttl = Number((await one(`SELECT extract(epoch from (s.reserved_until - now())) AS n FROM product_stock s JOIN orders o ON o.id = s.order_id WHERE o.user_id = $1 AND s.status = 'reserved'`, C)).n);
  assert.ok(ttl > 25 * 60 && ttl <= 30 * 60 + 5, `an unpaid hold lasts about 30 minutes (got ${Math.round(ttl)} s)`);
  assert.equal(core.STOCK_TTL_SEC, 30 * 60);
  // the order that lost its hold re-takes an item when the customer actually pays (Stars pre-checkout path)
  const losing = await one(`SELECT id FROM orders WHERE user_id = $1 AND method = 'stars' AND product_id = 'hoard-2' AND status = 'pending'`, C);
  assert.equal(await core.canPay(await db.getOrder(losing.id)), true, 'pre-checkout takes an item again');
  assert.equal(await num(`SELECT count(*) AS n FROM product_stock s JOIN orders o ON o.id = s.order_id WHERE o.user_id = $1 AND s.status = 'reserved'`, C), 1, 'still only one');
  // a stale order renewed inside its window keeps one item at most
  await conn.query(`UPDATE orders SET created_at = now() - interval '119 minutes' WHERE user_id = $1`, [C]);
  assert.equal((await U(C, '/api/buy/stars', { id: 'hoard-3' })).status, 200);
  assert.equal(await num(`SELECT count(*) AS n FROM product_stock s JOIN orders o ON o.id = s.order_id WHERE o.user_id = $1 AND s.status = 'reserved'`, C), 1);
  // paying (balance) with a hold still works and consumes the held item
  await db.creditBalance(C, 1_000_000, 'admin', 't');
  assert.equal((await U(C, '/api/buy/balance', { id: 'hoard-3' })).status, 200);
  ok('SEC-1: unpaid holds are one per customer (stars + card + six products), last 30 minutes, are re-taken at pre-checkout; other customers can still buy');
}
{
  // receipts in review: ONE long hold per customer; later receipts get the short hold; a lapsed hold is re-taken
  await mk('rcpt-a'); await mk('rcpt-b'); await mk('rcpt-c');
  for (const id of ['rcpt-a', 'rcpt-b', 'rcpt-c']) await db.addStock(id, texts(2, id));
  const E = await mkUser(7201);
  const secsLeft = async (orderId) => Number((await one(`SELECT extract(epoch from (reserved_until - now())) AS n FROM product_stock WHERE order_id = $1 AND status = 'reserved'`, orderId))?.n ?? 0);
  const o1 = await core.cardOrderFor(E, 'rcpt-a'); await db.setReceipt(o1.id, 'f1', 'photo');
  assert.ok(await secsLeft(o1.id) > 23 * 3600, 'the first receipt holds its item for a day');
  const o2 = await core.cardOrderFor(E, 'rcpt-b'); await db.setReceipt(o2.id, 'f2', 'photo');
  const s2 = await secsLeft(o2.id); assert.ok(s2 > 0 && s2 <= 7200 + 5, `a second receipt only gets the short hold (${Math.round(s2)} s)`);
  assert.ok(await secsLeft(o1.id) > 23 * 3600, 'the first long hold is untouched (receipts in review are never released by a new order)');
  const o3 = await core.cardOrderFor(E, 'rcpt-c'); await db.setReceipt(o3.id, 'f3', 'photo');
  assert.ok(await secsLeft(o3.id) <= 7200 + 5);
  // a lapsed hold is taken again when the receipt arrives (bank transfers are slower than the payment-window hold)
  const F = await mkUser(7202);
  const f1 = await core.cardOrderFor(F, 'rcpt-a');
  await conn.query(`UPDATE product_stock SET reserved_until = now() - interval '1 minute' WHERE order_id = $1`, [f1.id]);
  assert.equal(await db.holdsStock(f1.id), false);
  await db.setReceipt(f1.id, 'fz', 'photo');
  assert.equal(await db.holdsStock(f1.id), true, 'the receipt re-reserved an item');
  // nothing left: the receipt still goes to review, the order simply holds nothing
  await mk('rcpt-none'); await db.addStock('rcpt-none', texts(1, 'x'));
  const g1 = await core.cardOrderFor(await mkUser(7203), 'rcpt-none'); await conn.query(`UPDATE product_stock SET status = 'sold' WHERE product_id = 'rcpt-none'`); await db.refreshStock();
  await db.setReceipt(g1.id, 'fg', 'photo'); assert.equal((await db.getOrder(g1.id)).status, 'review'); assert.equal(await db.holdsStock(g1.id), false);
  ok('SEC-1: one 24 h receipt hold per customer, later receipts get 2 h, a lapsed hold is re-taken at receipt time, sold-out receipts still reach the admin');
}

// ======================================================================================================
// STK-1: racing card / Stars orders of one customer
{
  await mk('race-ai'); await db.addStock('race-ai', texts(12, 'race'));
  await db.reload();
  for (let round = 0; round < 4; round++) {
    const u = await mkUser(7300 + round);
    const rs = await Promise.all([core.cardOrderFor(u, 'race-ai'), core.cardOrderFor(u, 'race-ai'), core.cardOrderFor(u, 'race-ai')]);
    assert.equal(new Set(rs.map((x) => x.id)).size, 1, 'one order for three simultaneous taps');
    const live = await db.latestAwaiting(u); assert.equal(live.id, rs[0].id); assert.equal(live.status, 'awaiting_receipt');
    assert.equal(await db.holdsStock(live.id), true);
  }
  const uS = await mkUser(7310);
  const ss = await Promise.all([core.starsOrderFor(uS, 'race-ai'), core.starsOrderFor(uS, 'race-ai')]);
  assert.equal(ss[0].id, ss[1].id); assert.equal(await num(`SELECT count(*) AS n FROM orders WHERE user_id = 7310`), 1);
  // over HTTP (the Mini App double tap)
  const uH = await mkUser(7311);
  const hs = await Promise.all([U(uH, '/api/buy/card', { id: 'race-ai' }), U(uH, '/api/buy/card', { id: 'race-ai' })]);
  assert.deepEqual(hs.map((x) => x.status), [200, 200]); assert.equal(hs[0].body.orderId, hs[1].body.orderId);
  assert.equal((await db.getOrder(hs[0].body.orderId)).status, 'awaiting_receipt', 'the order the customer is told about is alive');
  // db level: only OLDER orders are replaced
  await mk('sup-ai'); await db.addStock('sup-ai', texts(3, 'sup'));
  const u2 = await mkUser(7312);
  const a = await db.createOrder(u2, 'sup-ai', 'card', 1, 'UZS', 'awaiting_receipt'); const b = await db.createOrder(u2, 'sup-ai', 'card', 1, 'UZS', 'awaiting_receipt');
  assert.equal(await db.supersedeCardOrders(u2, 'sup-ai', a), 0, 'the newer order is never cancelled by the older one'); assert.equal((await db.getOrder(b)).status, 'awaiting_receipt');
  assert.equal(await db.supersedeCardOrders(u2, 'sup-ai', b), 1); assert.equal((await db.getOrder(a)).status, 'cancelled'); assert.equal((await db.getOrder(b)).status, 'awaiting_receipt');
  const c = await db.createOrder(u2, 'sup-ai', 'card', 1, 'UZS', 'awaiting_receipt'); assert.equal(await db.supersedeCardOrders(u2, 'sup-ai', 0), 2, '0 = replace every awaiting card order'); void c;
  ok('STK-1: simultaneous card / Stars taps (core and HTTP) give ONE live order with its item; supersede only replaces older orders');
}

// ======================================================================================================
// STK-6: a double approve delivers once
{
  await mk('dbl-ai'); await db.addStock('dbl-ai', texts(2, 'dbl'));
  const u = await mkUser(7401); const o = await core.cardOrderFor(u, 'dbl-ai'); await db.setReceipt(o.id, 'rf', 'photo');
  calls.length = 0;
  const res = await Promise.all([core.completeOrder(o.id, null), core.completeOrder(o.id, null), core.completeOrder(o.id, null)]);
  assert.ok(res.every((x) => x.status === 'paid'));
  assert.equal(sentTo(u, /dbl-\d/).length, 1, 'the credentials were sent exactly once');
  assert.equal(await num(`SELECT count(*) AS n FROM product_stock WHERE product_id = 'dbl-ai' AND status = 'sold'`), 1);
  assert.equal((await db.getOrder(o.id)).delivered, true);
  // through the panel: two approve clicks
  const o2 = await core.cardOrderFor(await mkUser(7402), 'dbl-ai'); await db.setReceipt(o2.id, 'rf', 'photo'); calls.length = 0;
  const ap = await Promise.all([A(`/orders/${o2.id}/approve`, {}), A(`/orders/${o2.id}/approve`, {})]);
  assert.ok(ap.some((x) => x.status === 200)); assert.equal(sentTo(7402, /dbl-\d/).length, 1);
  ok('STK-6: concurrent completeOrder / double approve delivers the item once');
}

// ======================================================================================================
// STK-4: Stars order parked after a failed refund can be refunded; reject is refused; the refund is retried
{
  await mk('park-ai'); await db.addStock('park-ai', texts(1, 'park'));
  const mkParked = async (uid, charge) => {
    await mkUser(uid); const o = await core.starsOrderFor(uid, 'park-ai');
    await conn.query(`UPDATE product_stock SET status = 'sold', order_id = NULL, reserved_until = NULL WHERE product_id = 'park-ai'`); await db.refreshStock();   // somebody else took it
    return { o, charge };
  };
  // transient failures: the second attempt works, the customer is refunded automatically
  refundFailures = 1; refundCalls = 0; calls.length = 0;
  let { o } = await mkParked(7501, 'ch-1');
  await assert.rejects(core.completeOrder(o.id, 'ch-1'), (e) => e.code === 'NO_STOCK');
  assert.equal(refundCalls, 2, 'the refund was retried'); assert.equal((await db.getOrder(o.id)).status, 'refunded');
  await conn.query(`UPDATE product_stock SET status = 'available', order_id = NULL WHERE product_id = 'park-ai'`); await db.refreshStock();
  // Telegram keeps refusing: parked in review with its charge id
  refundFailures = 99; refundCalls = 0;
  ({ o } = await mkParked(7502, 'ch-2'));
  await assert.rejects(core.completeOrder(o.id, 'ch-2'), (e) => e.code === 'NO_STOCK');
  assert.equal(refundCalls, 3, 'three attempts, then parked'); refundFailures = 0;
  const parked = await db.getOrder(o.id); assert.equal(parked.status, 'review'); assert.equal(parked.charge_id, 'ch-2');
  // reject makes no sense for a Stars order (no receipt)
  const rj = await A(`/orders/${o.id}/reject`, {}); assert.equal(rj.status, 409); assert.match(rj.body.error, /Stars/);
  assert.equal((await db.getOrder(o.id)).status, 'review', 'nothing changed'); assert.equal(sentTo(7502, /cheki tasdiqlanmadi|chek/i).length, 0, 'no bogus receipt message');
  // the panel can refund it
  calls.length = 0; refundCalls = 0;
  const rf = await A(`/orders/${o.id}/refund`, {}); assert.equal(rf.status, 200, JSON.stringify(rf.body)); assert.equal(refundCalls, 1);
  assert.equal((await db.getOrder(o.id)).status, 'refunded'); assert.equal(sentTo(7502, /qaytarildi/).length, 1, 'the customer is told');
  assert.equal((await A(`/orders/${o.id}/refund`, {})).status, 409, 'not twice');
  // ... and so can the bot command
  await conn.query(`UPDATE product_stock SET status = 'available', order_id = NULL WHERE product_id = 'park-ai'`); await db.refreshStock(); refundFailures = 99;
  ({ o } = await mkParked(7503, 'ch-3')); await assert.rejects(core.completeOrder(o.id, 'ch-3'), (e) => e.code === 'NO_STOCK'); refundFailures = 0;
  assert.equal((await db.getOrder(o.id)).status, 'review');
  calls.length = 0; await main.bot.handle({ update_id: 9000001, message: { message_id: 1, chat: { id: 9001, type: 'private' }, from: { id: 9001, first_name: 'Admin' }, text: `/refund ${o.id}` } });
  assert.equal((await db.getOrder(o.id)).status, 'refunded'); assert.ok(sentTo(9001, /qaytarildi/).length >= 1);
  ok('STK-4: a refund that fails is retried; a parked Stars order can be refunded from the panel and the bot; reject is refused with a clear message');
}

// STK-7: the card message of a subscription carries no fake version
{
  await mk('ver-ai'); await db.addStock('ver-ai', texts(1, 'v'));
  await mk('ver-prog', { section: 'program', delivery: 'link', stock_mode: 'shared', shared: { link: 'https://x.example/dl' }, version: '2.5.1' });
  const u = await mkUser(7601);
  const oa = await core.cardOrderFor(u, 'ver-ai'); const t1 = core.cardInstructions(oa, 'uz'); assert.doesNotMatch(t1, /1\.0\.0/); assert.doesNotMatch(t1, /· v/);
  for (const lang of ['en', 'ru']) assert.doesNotMatch(core.cardInstructions(oa, lang), /1\.0\.0/);
  const op = await core.cardOrderFor(u, 'ver-prog'); assert.match(core.cardInstructions(op, 'uz'), /2\.5\.1/, 'programs keep their version');
  const http = await U(7601, '/api/buy/card', { id: 'ver-ai' }); assert.equal(http.status, 200);
  const msgTo = calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === 7601 && /Karta|karta/.test(String(c.params.text))).pop();
  assert.ok(msgTo && !/1\.0\.0/.test(msgTo.params.text), 'the Mini App card message has no version either');
  ok('STK-7: card payment text of AI products has no version (programs keep theirs), also via the Mini App');
}

// ======================================================================================================
// ADM-6: approving a card order of a product the customer already owns
{
  await mk('own-prog', { section: 'program', delivery: 'link', stock_mode: 'shared', shared: { link: 'https://x.example/own' } });
  const u = await mkUser(7701, 1_000_000);
  const co = await db.createOrder(u, 'own-prog', 'card', 20000, 'UZS', 'awaiting_receipt'); await db.setReceipt(co, 'rf', 'photo');
  const bought = await db.payWithBalance(u, 'own-prog', 20000); assert.ok(bought.order);
  calls.length = 0;
  const ap = await A(`/orders/${co}/approve`, {});
  assert.equal(ap.status, 409); assert.equal(ap.body.refresh, true); assert.match(ap.body.error, /allaqachon/);
  const after = await db.getOrder(co); assert.equal(after.status, 'rejected'); assert.match(after.note, /qo'lda qaytariladi/);
  assert.equal(sentTo(u, /allaqachon bor/i).length >= 1 || sentTo(u, /already own/i).length >= 1, true, 'the customer is told');
  assert.ok(sentTo(9001, /allaqachon bor/).length >= 1, 'the admins are told to refund by hand');
  assert.equal(await num(`SELECT count(*) AS n FROM orders WHERE user_id = $1 AND status = 'paid' AND product_id = 'own-prog'`, u), 1);
  ok('ADM-6: approving a duplicate purchase closes the order loudly: customer + admins told, refresh hint for the panel, money flagged for a manual refund');
}

// ======================================================================================================
// SEC-5: absurd ids and pages are 404 / empty, never a 500
{
  await mk('big-ai'); await db.addStock('big-ai', texts(2, 'big'));
  const huge = '99999999999999999999';
  const cases = [
    ['GET', `/products/big-ai/stock?page=${huge}`, 200], ['GET', '/products/big-ai/stock?page=100000000000', 200],
    ['POST', `/products/big-ai/stock/${huge}/reveal`, 404], ['POST', `/products/big-ai/stock/${huge}/delete`, 404],
    ['POST', '/products/big-ai/stock/0/delete', 404], ['POST', '/products/big-ai/stock/0/reveal', 404],
    ['GET', `/users/${huge}`, 404], ['POST', `/orders/${huge}/approve`, 404], ['GET', `/receipt/${huge}`, 404], ['GET', `/users?page=${huge}`, 200], ['GET', `/orders?page=${huge}`, 200], ['GET', `/payments?page=${huge}`, 200],
  ];
  for (const [m, p, want] of cases) { const r = m === 'GET' ? await A(p) : await A(p, {}); assert.equal(r.status, want, `${m} ${p} -> ${r.status} ${JSON.stringify(r.body)?.slice(0, 80)}`); }
  assert.equal((await A(`/products/big-ai/stock?page=${huge}`)).body.items.length, 0);
  assert.equal((await A('/users/1/topup-refund', { tx: 1e30 })).status, 400);
  const real = (await A('/products/big-ai/stock')).body.items[0];
  assert.equal((await A(`/products/big-ai/stock/${real.id}/reveal`, {})).status, 200, 'real ids still work');
  ok('SEC-5: out-of-range page / id values answer 404 or an empty page, never 500');
}

// ======================================================================================================
// SEC-3 / SEC-4: /me health
{
  const me = (await A('/me')).body.stockKey; assert.equal(me.configured, true); assert.equal(me.weak, false); assert.equal(typeof me.plainRows, 'number'); assert.equal(me.unreadableShared, 0);
  const wconn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
  const dbWeak = await createDb(wconn, { stockKey: 'abc' });
  const weakSrv = await boot(dbWeak, { ADMIN_LOGIN: 'boss' });
  const ck = (await login(weakSrv.url)).headers.get('set-cookie').split(';')[0]; const W = adminCall(weakSrv.url, ck);
  const wm = (await W('/me')).body.stockKey; assert.equal(wm.configured, true); assert.equal(wm.weak, true, 'a 3-character key is flagged');
  const sealWeak = await W('/stock/seal', {}); assert.equal(sealWeak.status, 409); assert.match(sealWeak.body.error, /qisqa/);
  weakSrv.server.close();
  ok('SEC-3 / SEC-4: /me exposes plain / unreadable counts and the weak-key flag; sealing refuses a weak key');
}

// ======================================================================================================
// SEC-6: the login lockout cannot be dodged by rotating the first X-Forwarded-For entry; a global ceiling backs it up
{
  const fresh = await boot(db, { ADMIN_LOGIN: 'boss' });
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await login(fresh.url, { 'x-forwarded-for': `9.9.9.${i}, 10.0.0.1` }, 'wrong-password')).status);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429, 429, 429], 'the proxy-appended (last) entry is the client: rotating the first one does nothing');
  assert.equal((await login(fresh.url, { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' })).status, 429, 'even the right password from that address is locked');
  assert.equal((await login(fresh.url, { 'x-forwarded-for': '1.2.3.4, 10.0.0.2' })).status, 200, 'another real address is not');
  const fresh2 = await boot(db, { ADMIN_LOGIN: 'boss' });
  const burst = await Promise.all(Array.from({ length: 45 }, (_, i) => login(fresh2.url, { 'x-forwarded-for': `172.16.${i}.1` }, 'wrong-password')));
  assert.ok(burst.filter((r) => r.status === 401).length >= 40);
  assert.equal((await login(fresh2.url, { 'x-forwarded-for': '203.0.113.9' })).status, 429, 'after 40 failures from anywhere, logins pause for everyone');
  fresh.server.close(); fresh2.server.close();
  ok('SEC-6: lockout keys on the proxy-appended address (rotation does not help) + a global failure ceiling');
}

console.log(`ALL ${n} BACKEND FIX CHECKS PASSED`);
process.exit(0);
