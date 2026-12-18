// Runs db/schema.sql + the data layer against an in-memory Postgres (PGlite): users, referrals, orders, wallets, migration, and the catalog sections
// (stock lifecycle, sealed secrets, repeatable purchases, shared mode, concurrency, expiry). Usage: node scripts/test-db.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn);
let n = 0;
const ok = (name) => console.log(`ok ${++n} ${name}`);

// schema is re-runnable
await conn.query('SELECT 1');
ok('schema applied, 20 seeded products: ' + db.allProducts().length);
assert.equal(db.allProducts().length, 20);

// users
const alice = await db.touchUser({ id: 1001, first_name: 'Alice', username: 'alice' });
assert.equal(alice.is_new, true);
assert.equal((await db.touchUser({ id: 1001, first_name: 'Alice2', username: 'alice' })).is_new, false);
const bob = await db.touchUser({ id: 2002, first_name: 'Bob', username: 'bob' });
const carol = await db.touchUser({ id: 3003, first_name: 'Carol' });
ok('touchUser upsert / is_new');

assert.deepEqual(await db.setPhone(1001, '+998901234567', true), { ok: true });
assert.equal((await db.setPhone(2002, '+998901234567', true)).error, 'taken');
assert.equal((await db.setPhone(2002, 'abc', true)).error, 'invalid');
ok('phone unique + validation');

// referral
const aliceCode = (await db.getUser(1001)).referral_code;
assert.match(aliceCode, /^[A-F0-9]{8}$/);
assert.equal(await db.registerReferral(2002, aliceCode), 1001);
assert.equal(await db.registerReferral(2002, aliceCode), null, 'second registration blocked');
assert.equal(await db.registerReferral(1001, (await db.getUser(2002)).referral_code), null, 'cycle blocked');
assert.equal(await db.registerReferral(3003, 'ZZZZZZZZ'), null, 'unknown code');
assert.equal(await db.registerReferral(1001, aliceCode), null, 'self referral blocked');
ok('referral registration rules');

// stars purchase by Bob -> Alice gets NOTHING in so'm any more (referral v2 pays 35 Stars when the friend joins the channels; see test-referral.mjs)
const stickman = db.getProduct('stickman-studio');
const oid = await db.createOrder(2002, 'stickman-studio', 'stars', stickman.price_stars, 'XTR', 'pending');
const r1 = await db.markPaid(oid, 'charge_1');
assert.equal(r1.transitioned, true);
assert.equal(r1.bonus, 0);
assert.equal(r1.referrerId, null);
assert.equal((await db.getUser(1001)).balance_uzs, 0);
const r2 = await db.markPaid(oid, 'charge_1');
assert.equal(r2.transitioned, false, 'markPaid idempotent');
assert.equal((await db.getUser(1001)).balance_uzs, 0, 'no so\'m bonus');
ok('stars purchase no longer pays the old 10% so\'m referral bonus');

// cannot own the same product twice
const dup = await db.createOrder(2002, 'stickman-studio', 'card', stickman.price_uzs, 'UZS', 'awaiting_receipt');
await assert.rejects(() => db.markPaid(dup, null), (e) => e.code === '23505');
ok('duplicate ownership rejected');

// balance purchase
await db.creditBalance(3003, 500000, 'admin', 'test topup');
assert.equal((await db.getUser(3003)).balance_uzs, 500000);
const big = db.getProduct('lowpoly-studio');
const pb = await db.payWithBalance(3003, 'lowpoly-studio', big.price_uzs);
assert.ok(!pb.error);
assert.equal((await db.getUser(3003)).balance_uzs, 500000 - big.price_uzs);
assert.equal((await db.payWithBalance(3003, 'lowpoly-studio', big.price_uzs)).error, 'owned');
assert.equal((await db.payWithBalance(3003, 'geoglobe', 10_000_000)).error, 'insufficient');
assert.equal((await db.getUser(3003)).balance_uzs, 500000 - big.price_uzs, 'failed payments leave balance untouched');
assert.equal(await db.creditBalance(3003, -10_000_000, 'admin'), null, 'cannot overdraw');
ok('balance purchase atomic (owned / insufficient / overdraw)');

// referral chain via balance purchase: Carol referred by Alice, buys with balance
await db.registerReferral(3003, aliceCode).catch(() => null); // already has purchase -> must stay null
assert.equal((await db.getUser(3003)).referred_by, null, 'users with purchases cannot be re-attached');
ok('late referral blocked');

// profile / overview
const p = await db.profile(1001);
assert.equal(p.referrals_count, 1);
assert.equal(p.referral_earned, 0);
const pb2 = await db.profile(2002);
assert.equal(pb2.purchased_plugins, 'Stickman Studio');
assert.equal(pb2.purchases_count, 1);
ok('user_overview aggregates purchases and referrals');

// downloads
const o = await db.getOrder(oid);
const tok = await db.createDownload(o, 600, 2);
const d = await db.getDownload(tok);
assert.ok(d.expires_at > db.now() && d.expires_at <= db.now() + 600);
await db.useDownload(tok);
assert.equal((await db.getDownload(tok)).uses, 1);
ok('download tokens');

// settings / cache / admins / stats
await db.setSetting('card_text', 'Karta: 8600');
assert.equal(db.getSetting('card_text'), 'Karta: 8600');
await db.putCache('k', 'v');
assert.equal(db.getCache('k'), 'v');
await db.setAdmin(1001, true);
assert.deepEqual(db.adminIds(), [1001]);
const s = await db.stats();
assert.equal(s.paid, 2);
assert.equal(s.users, 3);
assert.equal(s.referrals, 1);
ok('settings, cache, admin, stats');

// migration: an older database (no public_id, no 'cancelled') upgrades itself
await conn.query('DROP VIEW IF EXISTS purchases');
await conn.query('ALTER TABLE orders DROP COLUMN public_id');
await conn.query('ALTER TABLE orders DROP CONSTRAINT orders_status_check');
await conn.query("ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('pending','awaiting_receipt','review','paid','rejected','refunded'))");
await assert.rejects(() => conn.query("INSERT INTO orders (user_id, product_id, method, amount, currency, status) VALUES (1001,'geoglobe','card',1,'UZS','cancelled')"), (e) => e.code === '23514');
await db.migrate();
await db.migrate(); // idempotent
const ids = (await conn.query('SELECT public_id FROM orders')).map((r) => r.public_id);
assert.ok(ids.length >= 3 && ids.every((x) => /^P-[A-HJ-NP-Z2-9]{8}$/.test(x)), 'existing orders got payment IDs');
assert.equal(new Set(ids).size, ids.length, 'payment IDs are unique');
const nid = await db.createOrder(1001, 'geoglobe', 'card', 160000, 'UZS', 'awaiting_receipt');
assert.match((await db.getOrder(nid)).public_id, /^P-[A-HJ-NP-Z2-9]{8}$/, 'new orders get an ID by default');
await conn.query(`UPDATE orders SET created_at = now() - interval '3 hours' WHERE id = ${nid}`);
const gone = await db.expireStale(7200);
assert.deepEqual(gone.map((o) => o.id), [nid]);
assert.equal((await db.getOrder(nid)).status, 'cancelled');
assert.equal((await db.findOrder((await db.getOrder(nid)).public_id.toLowerCase())).id, nid, 'lookup by payment ID (any case)');
ok('migration adds public_id + cancelled; 2h expiry cancels only stale unpaid orders');

// =====================================================================================================================
// Catalog sections + stock (see SECTIONS_SPEC.md): data layer only. A second data layer with a STOCK_KEY runs on the same database.
// =====================================================================================================================
const dbk = await createDb(conn, { stockKey: 'db-test-stock-key-0123456789' });
const code = async (p) => { try { await p; return null; } catch (e) { return e.code || e.message; } };
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
let nextUid = 70000;
const mkUser = async (uzs = 200000, stars = 2000) => {
  const id = nextUid++;
  await dbk.touchUser({ id, first_name: 'U' + id });
  if (uzs) await dbk.creditBalance(id, uzs, 'admin', 't');
  if (stars) await dbk.creditStars(id, stars, 'admin', 't');
  return id;
};
const mkProd = async (id, o = {}) => { await dbk.createProduct({ id, name: id, price_stars: 10, price_uzs: 5000, category: 'T', version: '', tagline: '', description: '', features: [], section: 'ai', delivery: 'text', stock_mode: 'unique', ...o }); return id; };
// a "later" purchase: the double-tap guard only looks at the last few seconds
const age = (uid) => conn.query("UPDATE orders SET paid_at = paid_at - interval '1 minute' WHERE user_id = $1 AND status = 'paid'", [uid]);
const keys = (n, prefix = 'K') => Array.from({ length: n }, (_, i) => ({ text: `${prefix}-${i + 1}` }));
const stockRows = (pid) => conn.query('SELECT id, status, order_id, enc, data, reserved_until, sold_at FROM product_stock WHERE product_id = $1 ORDER BY id', [pid]);
// the invariants that must hold after ANY sequence of operations: nobody gets one item twice, nobody shares an item
async function invariants(pid, label = '') {
  const rows = await stockRows(pid);
  const seen = new Set();
  for (const r of rows) {
    if (r.order_id !== null) { assert.ok(!seen.has(r.order_id), `${label}: order ${r.order_id} holds two items`); seen.add(r.order_id); }
    if (r.status === 'available') assert.equal(r.order_id, null, `${label}: a free item must not point at an order`);
    if (r.status === 'sold') { assert.ok(r.order_id !== null && r.sold_at, `${label}: sold item without order / time`); const o = await dbk.getOrder(r.order_id); assert.ok(['paid', 'refunded'].includes(o.status), `${label}: sold item belongs to a ${o.status} order`); }
    if (r.status === 'reserved') assert.ok(r.order_id !== null, `${label}: reserved item without order`);
  }
  const paid = await conn.query(`SELECT count(*) AS c FROM orders WHERE product_id = $1 AND status IN ('paid','refunded')`, [pid]);
  assert.equal(Number(paid[0].c), rows.filter((r) => r.status === 'sold').length, `${label}: one sold item per paid order`);
  const c = (await dbk.listStock(pid)).counts;
  assert.equal(c.available + c.reserved + c.sold, c.total, `${label}: counters add up`);
  await dbk.refreshStock();
  assert.deepEqual(dbk.stockCounts(pid), c, `${label}: in-memory counters equal the database`);
  return c;
}

// ---------- defaults + CHECK constraints through the data layer ----------
for (const p of dbk.allProducts().filter((x) => !x.custom)) assert.ok(p.section === 'plugin' && p.delivery === 'file' && p.stock_mode === 'unique' && !p.shared_data && !p.instructions && !p.duration, `${p.id} stays a plain plugin`);
await mkProd('sec-ai');
const sp = dbk.getProduct('sec-ai');
assert.equal(sp.section, 'ai'); assert.equal(sp.delivery, 'text'); assert.equal(sp.stock_mode, 'unique'); assert.equal(sp.shared_data, null); assert.equal(sp.custom, true);
assert.equal(await code(mkProd('sec-bad1', { section: 'bogus' })), '23514'); assert.equal(await code(mkProd('sec-bad2', { delivery: 'zip' })), '23514'); assert.equal(await code(mkProd('sec-bad3', { stock_mode: 'x' })), '23514');
assert.equal(await code(dbk.updateProduct('sec-ai', { section: 'nope' })), '23514'); assert.equal(dbk.getProduct('sec-ai').section, 'ai', 'a rejected update changes nothing');
assert.equal(dbk.getProduct('sec-bad1'), null);
assert.equal(dbk.needsStock('sec-ai'), true); assert.equal(dbk.needsStock('stickman-studio'), false); assert.equal(dbk.needsStock('nope'), false);
assert.deepEqual(dbk.stockCounts('sec-ai'), { available: 0, reserved: 0, sold: 0, total: 0 }); assert.deepEqual(dbk.stockCounts('does-not-exist'), { available: 0, reserved: 0, sold: 0, total: 0 });
await dbk.updateProduct('sec-ai', { duration: '1 oy', instructions: 'Kiring', section: 'ai' });
assert.equal(dbk.getProduct('sec-ai').duration, '1 oy'); assert.equal(dbk.getProduct('sec-ai').instructions, 'Kiring');
ok('sections: plugin defaults on seeded products, CHECK constraints reject bad section / delivery / mode, rejected updates leave no trace');

// ---------- addStock: validation, duplicates, ordering, which products accept stock ----------
await mkProd('stock-acc', { delivery: 'account' });
let ar = await dbk.addStock('stock-acc', [{ login: 'a@x.io', password: 'p1' }, { login: 'b@x.io', password: 'p2', note: 'n' }, { login: 'a@x.io', password: 'p1', note: 'other note' }, { login: 'c', password: '' }, { login: '', password: 'x' }, { login: 'd@x.io', password: 'p4' }]);
assert.deepEqual(ar, { added: 3, duplicates: 1, invalid: 2 }, 'the fingerprint is login + password (a different note is the same account); invalid ones are counted');
assert.deepEqual(await dbk.addStock('stock-acc', [{ login: 'a@x.io', password: 'p1' }]), { added: 0, duplicates: 1, invalid: 0 }, 'dupes against stored rows');
assert.deepEqual(await dbk.addStock('stock-acc', [{ login: 'a@x.io', password: 'DIFFERENT' }]), { added: 1, duplicates: 0, invalid: 0 }, 'same login, other password = other account');
assert.deepEqual(await dbk.addStock('stock-acc', []), { added: 0, duplicates: 0, invalid: 0 });
assert.deepEqual(dbk.stockCounts('stock-acc'), { available: 4, reserved: 0, sold: 0, total: 4 });
await mkProd('stock-link', { delivery: 'link' });
assert.deepEqual(await dbk.addStock('stock-link', [{ link: 'https://a.b/1' }, { link: 'ftp://nope' }, { link: 'https://a.b/1', note: 'x' }]), { added: 1, duplicates: 1, invalid: 1 }, 'links are validated again in the data layer');
assert.equal(await code(dbk.addStock('stickman-studio', [{ text: 'x' }])), 'NOT_STOCK', 'a plugin has no stock');
await mkProd('stock-shared', { delivery: 'text', stock_mode: 'shared', shared: { text: 'CODE' } });
assert.equal(await code(dbk.addStock('stock-shared', [{ text: 'x' }])), 'NOT_STOCK', 'shared products take no items');
assert.equal(await code(dbk.addStock('no-such-product', [{ text: 'x' }])), 'NOT_STOCK');
// 600 rows in one call (internally chunked)
await mkProd('stock-bulk');
assert.deepEqual(await dbk.addStock('stock-bulk', keys(600)), { added: 600, duplicates: 0, invalid: 0 });
assert.equal(dbk.stockCounts('stock-bulk').available, 600);
ok('addStock: fingerprint dedupe (login + password), validation, only unique-stock products accept items, bulk of 600');

// ---------- sealed at rest, key handling ----------
{
  const raw = await stockRows('stock-acc');
  assert.ok(raw.every((r) => r.enc === true && r.data.startsWith('v1:')), 'every item is sealed');
  assert.ok(!raw.map((r) => r.data).join('').includes('x.io'), 'no plaintext in the table');
  const shared = (await conn.query(`SELECT shared_data, shared_enc FROM products WHERE id = 'stock-shared'`))[0];
  assert.equal(shared.shared_enc, true); assert.ok(!shared.shared_data.includes('CODE'), 'shared payload sealed too');
  const first = raw[0];
  assert.deepEqual((await dbk.revealStock('stock-acc', first.id)).fields, { login: 'a@x.io', password: 'p1' });
  assert.deepEqual(await dbk.revealStock('stock-acc', 999999999), { found: false, fields: null });
  assert.equal((await dbk.revealStock('stock-link', first.id)).found, false, 'an id of another product is not found');
  // a data layer WITHOUT a key sees the table but cannot read sealed rows (and never throws)
  await db.reload();
  assert.equal(db.sealer.configured, false);
  assert.deepEqual(await db.revealStock('stock-acc', first.id), { found: true, fields: null });
  assert.equal(await db.unreadableStock('stock-acc'), 4);
  assert.equal(db.sharedState('stock-shared'), 'unreadable'); assert.equal(dbk.sharedState('stock-shared'), 'ok'); assert.equal(dbk.sharedState('stock-acc'), 'none');
  assert.deepEqual((await db.listStock('stock-acc')).items.map((i) => [i.unreadable, i.preview]).filter(([u, p]) => !u || p), [], 'unreadable items have no preview');
  // WRONG key
  const dbWrong = await createDb(conn, { stockKey: 'a-completely-different-key-00' });
  assert.equal(await dbWrong.unreadableStock('stock-acc'), 4); assert.equal(dbWrong.sharedState('stock-shared'), 'unreadable');
  assert.deepEqual(await dbWrong.revealStock('stock-acc', first.id), { found: true, fields: null });
  // rows added while no key was configured stay plain and remain readable after a key is set later
  await db.reload();
  assert.deepEqual(await db.addStock('stock-link', [{ link: 'https://plain.example/x' }]), { added: 1, duplicates: 0, invalid: 0 });
  const plainRow = (await stockRows('stock-link')).find((r) => r.enc === false);
  assert.ok(plainRow && plainRow.data.includes('plain.example'), 'no key: plain JSON, flagged enc=false');
  assert.equal((await dbk.revealStock('stock-link', plainRow.id)).fields.link, 'https://plain.example/x');
  assert.equal(await dbk.unreadableStock('stock-link'), 0);
  ok('secrets: sealed at rest, wrong key / no key -> unreadable (never throws), plain rows stay readable after a key is added');
}

// ---------- reserve / extend / release ----------
{
  await mkProd('res-ai'); await dbk.addStock('res-ai', keys(3, 'R'));
  const u1 = await mkUser(), u2 = await mkUser(), u3 = await mkUser(), u4 = await mkUser();
  const o1 = await dbk.createOrder(u1, 'res-ai', 'stars', 10, 'XTR', 'pending'), o2 = await dbk.createOrder(u2, 'res-ai', 'stars', 10, 'XTR', 'pending');
  const o3 = await dbk.createOrder(u3, 'res-ai', 'card', 5000, 'UZS', 'awaiting_receipt'), o4 = await dbk.createOrder(u4, 'res-ai', 'stars', 10, 'XTR', 'pending');
  const ids = (await stockRows('res-ai')).map((r) => r.id);
  assert.equal(await dbk.reserveStock(o1, 'res-ai', 7500), ids[0], 'the OLDEST free item goes first');
  assert.equal(await dbk.reserveStock(o2, 'res-ai', 7500), ids[1]);
  assert.equal(await dbk.holdsStock(o1), true); assert.equal(await dbk.holdsStock(o4), false);
  assert.deepEqual(dbk.stockCounts('res-ai'), { available: 1, reserved: 2, sold: 0, total: 3 });
  const before = (await stockRows('res-ai'))[0].reserved_until;
  await sleepMs(30);
  assert.equal(await dbk.reserveStock(o1, 'res-ai', 7500), ids[0], 'the same order again extends its hold: same item');
  assert.ok(new Date((await stockRows('res-ai'))[0].reserved_until) > new Date(before), 'extended');
  assert.equal((await stockRows('res-ai')).filter((r) => r.order_id === o1).length, 1, 'never two items for one order');
  assert.equal(await dbk.reserveStock(o3, 'res-ai', 7500), ids[2]);
  assert.equal(await dbk.reserveStock(o4, 'res-ai', 7500), null, 'nothing left -> null');
  assert.deepEqual(dbk.stockCounts('res-ai'), { available: 0, reserved: 3, sold: 0, total: 3 });
  // ttl floor: a silly ttl cannot create an instantly-expired hold
  await dbk.releaseStock(o3); assert.equal(await dbk.reserveStock(o3, 'res-ai', 0), ids[2]);
  assert.ok(new Date((await stockRows('res-ai'))[2].reserved_until) > new Date(Date.now() + 30_000), 'at least a minute');
  // release (idempotent)
  assert.equal(await dbk.releaseStock(o1), 1); assert.equal(await dbk.releaseStock(o1), 0); assert.equal(await dbk.holdsStock(o1), false);
  await dbk.refreshStock(); assert.equal(dbk.stockCounts('res-ai').available, 1);
  assert.equal(await dbk.reserveStock(o4, 'res-ai', 7500), ids[0], 'a released item is reusable at once');
  // status changes release
  await dbk.setStatus(o4, 'cancelled'); assert.equal(dbk.stockCounts('res-ai').reserved, 2);
  assert.equal(await dbk.reserveStock(o4, 'res-ai', 7500), ids[0]); await dbk.setStatus(o4, 'rejected'); assert.equal(dbk.stockCounts('res-ai').reserved, 2);
  await dbk.setReceipt(o3, 'file', 'photo');   // card receipt under review: the item is held for a day
  const held = new Date((await stockRows('res-ai')).find((r) => r.order_id === o3).reserved_until);
  assert.ok(held > new Date(Date.now() + 23 * 3600e3), 'a receipt under review holds its item ~24 h'); assert.equal((await dbk.getOrder(o3)).status, 'review');
  await dbk.setStatus(o3, 'awaiting_receipt'); assert.equal((await stockRows('res-ai')).filter((r) => r.order_id === o3).length, 0, 'rejected receipt -> item back on sale');
  await dbk.setStatus(o2, 'pending'); assert.equal(await dbk.holdsStock(o2), true, 'other transitions keep the hold');
  // an expired reservation counts as available and is taken first (oldest id) by the next buyer
  await conn.query(`UPDATE product_stock SET reserved_until = now() - interval '1 minute' WHERE order_id = $1`, [o2]);
  await dbk.refreshStock();
  assert.equal(dbk.stockCounts('res-ai').available, 3, 'expired hold = available again'); assert.equal(dbk.stockCounts('res-ai').reserved, 0);
  assert.equal(await dbk.holdsStock(o2), false);
  assert.equal(await dbk.reserveStock(o4, 'res-ai', 7500), ids[0]); assert.equal(await dbk.reserveStock(o3, 'res-ai', 7500), ids[1], 'taking the expired item of o2 (lowest id after o4)');
  assert.equal(await dbk.reserveStock(o2, 'res-ai', 7500), ids[2]);
  await invariants('res-ai', 'reserve');
  ok('reserve: oldest first, extend instead of double-take, null when empty, ttl floor, release on cancel / reject / back to receipt, review hold 24 h, expired hold = available');
}

// ---------- sell: markPaid / payWith* / grant, NO_STOCK rollback ----------
{
  await mkProd('sell-ai'); await dbk.addStock('sell-ai', keys(3, 'S'));
  const ids = (await stockRows('sell-ai')).map((r) => r.id);
  const a = await mkUser(), b = await mkUser(), c = await mkUser(), d = await mkUser();
  // reserved order -> paid: the reserved item becomes sold, bound to the order
  const oa = await dbk.createOrder(a, 'sell-ai', 'stars', 10, 'XTR', 'pending'); await dbk.reserveStock(oa, 'sell-ai', 7500);
  const ra = await dbk.markPaid(oa, 'ch-a'); assert.equal(ra.transitioned, true);
  const rowA = (await stockRows('sell-ai'))[0]; assert.equal(rowA.status, 'sold'); assert.equal(rowA.order_id, oa); assert.ok(rowA.sold_at); assert.equal(rowA.reserved_until, null);
  assert.deepEqual((await dbk.itemFor(await dbk.getOrder(oa))).fields, { text: 'S-1' });
  assert.equal((await dbk.markPaid(oa, 'ch-a')).transitioned, false, 'idempotent'); assert.equal((await stockRows('sell-ai')).filter((r) => r.status === 'sold').length, 1, 'no second item for a repeated payment');
  // no reservation (e.g. it ran out): takes the oldest free item at payment time
  const ob = await dbk.createOrder(b, 'sell-ai', 'stars', 10, 'XTR', 'pending'); await dbk.markPaid(ob, 'ch-b');
  assert.equal((await stockRows('sell-ai'))[1].order_id, ob); assert.equal((await stockRows('sell-ai'))[1].status, 'sold');
  // a LOST reservation (expired and re-taken by someone else) -> the order still gets a free item, not the other buyer's
  const oc = await dbk.createOrder(c, 'sell-ai', 'stars', 10, 'XTR', 'pending'); await dbk.reserveStock(oc, 'sell-ai', 7500);
  await conn.query(`UPDATE product_stock SET reserved_until = now() - interval '1 second' WHERE order_id = $1`, [oc]);
  const od = await dbk.createOrder(d, 'sell-ai', 'card', 5000, 'UZS', 'awaiting_receipt'); assert.equal(await dbk.reserveStock(od, 'sell-ai', 7500), ids[2], 'the other buyer takes the item whose hold ran out');
  const bal = Number((await dbk.getUser(c)).balance_uzs);
  const refC = await code(dbk.markPaid(oc, 'ch-c'));
  assert.equal(refC, 'NO_STOCK', 'nothing left for the late payer');
  assert.equal((await dbk.getOrder(oc)).status, 'pending', 'the failed payment is rolled back completely'); assert.equal((await dbk.getOrder(oc)).charge_id, null); assert.equal((await dbk.getOrder(oc)).paid_at, null);
  assert.equal((await conn.query(`SELECT count(*) AS c FROM events WHERE name = 'paid' AND user_id = $1`, [c]))[0].c, 0, 'no "paid" event for a rolled-back payment');
  assert.equal(Number((await dbk.getUser(c)).balance_uzs), bal);
  assert.ok((await dbk.markPaid(od, 'ch-d')).transitioned, 'the real holder of the last item can pay'); assert.equal((await stockRows('sell-ai'))[2].order_id, od);
  // referral bonus is not paid for a payment that rolls back
  const refUser = await mkUser(0, 0), buyer = await mkUser(0, 0); const rc = (await dbk.getUser(refUser)).referral_code;
  assert.equal(await dbk.registerReferral(buyer, rc), refUser);
  const ox = await dbk.createOrder(buyer, 'sell-ai', 'stars', 10, 'XTR', 'pending');
  assert.equal(await code(dbk.markPaid(ox, 'ch-x')), 'NO_STOCK'); assert.equal(Number((await dbk.getUser(refUser)).balance_uzs), 0, 'no bonus for a rolled-back payment');
  // instant methods: soldout, nothing charged, no order left behind
  const rich = await mkUser(); const orders0 = Number((await conn.query('SELECT count(*) AS c FROM orders WHERE user_id = $1', [rich]))[0].c);
  assert.deepEqual(await dbk.payWithBalance(rich, 'sell-ai', 5000), { error: 'soldout' }); assert.deepEqual(await dbk.payWithStarsBalance(rich, 'sell-ai', 10), { error: 'soldout' });
  assert.equal(Number((await dbk.getUser(rich)).balance_uzs), 200000); assert.equal(await dbk.starsBalance(rich), 2000);
  assert.equal(Number((await conn.query('SELECT count(*) AS c FROM orders WHERE user_id = $1', [rich]))[0].c), orders0, 'a sold-out attempt leaves no order');
  assert.equal((await conn.query(`SELECT count(*) AS c FROM balance_tx WHERE user_id = $1 AND type = 'purchase'`, [rich]))[0].c, 0, 'and no ledger row');
  // restock -> the same customer can buy now (balance path)
  await dbk.addStock('sell-ai', [{ text: 'S-4' }]);
  const pb = await dbk.payWithBalance(rich, 'sell-ai', 5000); assert.ok(!pb.error); assert.equal(Number((await dbk.getUser(rich)).balance_uzs), 195000);
  assert.deepEqual((await dbk.itemFor(pb.order)).fields, { text: 'S-4' });
  assert.equal(pb.order.repeatable, true);
  // grant orders consume an item as well
  await dbk.addStock('sell-ai', [{ text: 'S-5' }]);
  const og = await dbk.createOrder(rich, 'sell-ai', 'grant', 0, 'XTR', 'pending'); assert.ok((await dbk.markPaid(og, null)).transitioned);
  assert.deepEqual((await dbk.itemFor(await dbk.getOrder(og))).fields, { text: 'S-5' });
  assert.equal((await conn.query(`SELECT count(*) AS c FROM events WHERE name = 'paid' AND user_id = $1 AND target = 'sell-ai'`, [rich]))[0].c, 1, 'grants are not counted as paid events: only the real sale is');
  await invariants('sell-ai', 'sell');
  // a refunded order keeps its item sold (the customer saw it); a paid order cannot be released
  await dbk.setStatus(oa, 'refunded'); assert.equal((await stockRows('sell-ai'))[0].status, 'sold');
  assert.equal(await dbk.releaseStock(ob), 0, 'sold items cannot be released');
  await dbk.setStatus(ob, 'cancelled'); assert.equal((await stockRows('sell-ai'))[1].status, 'sold', 'even a (wrong) status change on a paid order does not free the item');
  ok('sell: reserved -> sold, free item at pay time, late payer NO_STOCK with full rollback (no event / bonus), payWith* soldout leaves nothing, grants, refunded stays sold');
}

// ---------- itemFor edge cases ----------
{
  const u = await mkUser();
  assert.deepEqual(await dbk.itemFor(await dbk.getOrder(await dbk.createOrder(u, 'stickman-studio', 'stars', 1, 'XTR', 'pending'))), { missing: true }, 'file product: no item');
  const oPending = await dbk.createOrder(u, 'sell-ai', 'stars', 10, 'XTR', 'pending');
  assert.deepEqual(await dbk.itemFor(await dbk.getOrder(oPending)), { missing: true }, 'unpaid order: no item');
  ok('itemFor: file products and unpaid orders have nothing to show');
}

// ---------- repeatable (AI) vs one-per-customer (plugin / program) ----------
{
  await mkProd('rep-ai'); await dbk.addStock('rep-ai', keys(5, 'AI'));
  await mkProd('rep-prog', { section: 'program', delivery: 'text' }); await dbk.addStock('rep-prog', keys(3, 'PG'));
  const u = await mkUser(); const v = await mkUser();
  const items = [];
  for (let i = 0; i < 3; i++) { if (i) await age(u); const r = await dbk.payWithBalance(u, 'rep-ai', 5000); assert.ok(!r.error, `AI purchase ${i + 1}`); items.push((await dbk.itemFor(r.order)).fields.text); assert.equal(r.order.repeatable, true); }
  assert.equal(new Set(items).size, 3, 'each AI purchase = its own item'); assert.equal((await dbk.userPaid(u)).filter((o) => o.product_id === 'rep-ai').length, 3);
  assert.ok(!(await dbk.payWithStarsBalance(u, 'rep-ai', 10)).error, 'wallet too');
  // program: once
  const p1 = await dbk.payWithBalance(u, 'rep-prog', 5000); assert.ok(!p1.error); assert.equal(p1.order.repeatable, false);
  assert.deepEqual(await dbk.payWithBalance(u, 'rep-prog', 5000), { error: 'owned' }); assert.deepEqual(await dbk.payWithStarsBalance(u, 'rep-prog', 10), { error: 'owned' });
  assert.equal(dbk.stockCounts('rep-prog').sold, 1, 'the refused repeat consumed nothing');
  // two pending orders of one program for the same customer: the second payment hits the unique index and rolls the item back
  const w = await mkUser();
  const q1 = await dbk.createOrder(w, 'rep-prog', 'stars', 10, 'XTR', 'pending'), q2 = await dbk.createOrder(w, 'rep-prog', 'stars', 10, 'XTR', 'pending');
  await dbk.reserveStock(q1, 'rep-prog', 7500); await dbk.reserveStock(q2, 'rep-prog', 7500);
  assert.ok((await dbk.markPaid(q1, 'c1')).transitioned); assert.equal(await code(dbk.markPaid(q2, 'c2')), '23505');
  assert.equal((await dbk.getOrder(q2)).status, 'pending'); assert.equal(await dbk.holdsStock(q2), true, 'the failed order still holds its reservation (released by status change / expiry)');
  await dbk.setStatus(q2, 'cancelled'); assert.equal(dbk.stockCounts('rep-prog').available, 1);
  // plugins unchanged
  const pl = await dbk.createOrder(v, 'geoglobe', 'stars', 1, 'XTR', 'pending'); await dbk.markPaid(pl, 'p1');
  assert.equal((await dbk.getOrder(pl)).repeatable, false);
  assert.equal(await code(dbk.markPaid(await dbk.createOrder(v, 'geoglobe', 'stars', 1, 'XTR', 'pending'), 'p2')), '23505');
  await invariants('rep-ai', 'rep-ai'); await invariants('rep-prog', 'rep-prog');
  ok('repeatable: AI products can be bought again (own order + own item each), programs / plugins stay one-per-customer, a refused repeat consumes nothing');
}

// ---------- double-tap guard (repeatable wallet purchases) + shared AI = one per customer ----------
{
  await mkProd('tap-ai'); await dbk.addStock('tap-ai', keys(6, 'TP'));
  await mkProd('tap-shared', { delivery: 'link', stock_mode: 'shared', shared: { link: 'https://join.example/shared' } });
  const u = await mkUser();
  // two taps at once: exactly one purchase, one item, one debit; the other tap is told it was a duplicate
  const bal0 = (await dbk.getUser(u)).balance_uzs;
  const taps = await Promise.all([dbk.payWithBalance(u, 'tap-ai', 5000), dbk.payWithBalance(u, 'tap-ai', 5000), dbk.payWithBalance(u, 'tap-ai', 5000)]);
  assert.equal(taps.filter((r) => !r.error).length, 1, JSON.stringify(taps.map((r) => r.error || 'paid')));
  assert.deepEqual(taps.filter((r) => r.error).map((r) => r.error), ['duplicate', 'duplicate']);
  assert.equal((await dbk.getUser(u)).balance_uzs, bal0 - 5000, 'debited once');
  assert.equal(dbk.stockCounts('tap-ai').sold, 1, 'one item consumed'); assert.equal((await dbk.userPaid(u)).filter((o) => o.product_id === 'tap-ai').length, 1);
  // an immediate second tap (sequential) is the same tap too
  assert.deepEqual(await dbk.payWithBalance(u, 'tap-ai', 5000), { error: 'duplicate' });
  // the other wallet is another purchase, not the same tap
  assert.ok(!(await dbk.payWithStarsBalance(u, 'tap-ai', 10)).error, 'Stars wallet right after the UZS balance is allowed');
  assert.deepEqual(await dbk.payWithStarsBalance(u, 'tap-ai', 10), { error: 'duplicate' });
  // someone else is not affected
  const v = await mkUser(); assert.ok(!(await dbk.payWithBalance(v, 'tap-ai', 5000)).error, 'another customer buys at the same moment');
  // a real second purchase later goes through
  await age(u); assert.ok(!(await dbk.payWithBalance(u, 'tap-ai', 5000)).error, 'after the window a repeat is a new purchase');
  assert.equal((await dbk.userPaid(u)).filter((o) => o.product_id === 'tap-ai').length, 3);
  // a duplicate leaves nothing behind: no pending order, no reservation
  assert.equal(Number((await conn.query(`SELECT count(*) AS c FROM orders WHERE user_id = $1 AND status = 'pending'`, [u]))[0].c), 0);
  await invariants('tap-ai', 'tap-ai');
  // shared AI product: the same content for everybody, so it is one per customer (not repeatable)
  assert.equal(dbk.isRepeatable('tap-ai'), true); assert.equal(dbk.isRepeatable('tap-shared'), false); assert.equal(dbk.isRepeatable('geoglobe'), false);
  const s1 = await dbk.payWithBalance(u, 'tap-shared', 5000); assert.ok(!s1.error); assert.equal(s1.order.repeatable, false);
  assert.deepEqual(await dbk.payWithBalance(u, 'tap-shared', 5000), { error: 'owned' }); assert.deepEqual(await dbk.payWithStarsBalance(u, 'tap-shared', 10), { error: 'owned' });
  const o2 = await dbk.createOrder(u, 'tap-shared', 'stars', 10, 'XTR', 'pending'); assert.equal((await dbk.getOrder(o2)).repeatable, false);
  assert.equal(await code(dbk.markPaid(o2, 'dup1')), '23505', 'the unique index covers a shared AI product');
  ok('double-tap guard: parallel taps buy once, other wallet / customer / later purchase unaffected, nothing left behind; shared AI is one-per-customer');
}

// ---------- shared mode ----------
{
  await mkProd('shr-link', { delivery: 'link', stock_mode: 'shared', shared: { link: 'https://join.example/abc', note: 'welcome' } });
  const buyers = []; for (let i = 0; i < 6; i++) buyers.push(await mkUser());
  const orders = [];
  for (const u of buyers) { const r = await dbk.payWithBalance(u, 'shr-link', 5000); assert.ok(!r.error, 'shared: never sold out'); orders.push(r.order); }
  assert.equal((await dbk.listStock('shr-link')).counts.total, 0, 'no rows are consumed'); assert.equal((await stockRows('shr-link')).length, 0);
  for (const o of orders) assert.deepEqual((await dbk.itemFor(o)).fields, { link: 'https://join.example/abc', note: 'welcome' });
  assert.deepEqual(await dbk.payWithStarsBalance(buyers[0], 'shr-link', 10), { error: 'owned' }, 'shared content: the same customer cannot buy it twice');
  // editing the shared payload applies to every re-delivery
  await dbk.updateProduct('shr-link', { shared: { link: 'https://join.example/new' } });
  assert.deepEqual((await dbk.itemFor(orders[0])).fields, { link: 'https://join.example/new' });
  assert.equal(dbk.sharedState('shr-link'), 'ok');
  await dbk.updateProduct('shr-link', { price_stars: 11 }); assert.equal(dbk.sharedState('shr-link'), 'ok', 'omitting shared keeps it');
  await dbk.updateProduct('shr-link', { shared: null }); assert.equal(dbk.sharedState('shr-link'), 'none'); assert.deepEqual(await dbk.itemFor(orders[0]), { missing: true });
  // the wrong-key layer reports unreadable, not garbage
  await dbk.updateProduct('shr-link', { shared: { link: 'https://join.example/again' } });
  const wrong = await createDb(conn, { stockKey: 'another-wrong-key-123456' });
  assert.deepEqual(await wrong.itemFor(orders[0]), { unreadable: true });
  assert.deepEqual((await dbk.itemFor(orders[0])).fields, { link: 'https://join.example/again' });
  // switching mode back to unique via the data layer does not touch rows; a stock product without rows is simply sold out
  assert.equal(await dbk.itemFor({ id: 1, product_id: 'nope' }).then((x) => x.missing), true, 'unknown product');
  ok('shared mode: unlimited sales, no rows, one payload for all, edits apply to re-delivery, clear / keep / replace semantics, wrong key -> unreadable');
}

// ---------- concurrency: nobody gets the same item, losers are not charged ----------
{
  // a) 30 buyers, 5 items, every purchase path at once
  await mkProd('race-a'); await dbk.addStock('race-a', keys(5, 'RA'));
  const buyers = []; for (let i = 0; i < 30; i++) buyers.push(await mkUser(100000, 100));
  const starsOrders = [];
  const results = await Promise.all(buyers.map(async (u, i) => {
    if (i % 3 === 0) return { kind: 'bal', r: await dbk.payWithBalance(u, 'race-a', 5000) };
    if (i % 3 === 1) return { kind: 'wal', r: await dbk.payWithStarsBalance(u, 'race-a', 10) };
    const o = await dbk.createOrder(u, 'race-a', 'stars', 10, 'XTR', 'pending'); starsOrders.push(o);
    const held = await dbk.reserveStock(o, 'race-a', 7500);
    if (!held) return { kind: 'res', r: { error: 'soldout' } };
    return { kind: 'res', r: { order: { id: o }, paid: await dbk.markPaid(o, 'chr-' + o) } };
  }));
  const winners = results.filter((x) => !x.r.error); const losers = results.filter((x) => x.r.error);
  assert.equal(winners.length, 5, `exactly 5 winners, got ${winners.length}`); assert.equal(losers.length, 25); assert.ok(losers.every((x) => x.r.error === 'soldout'));
  const c = await invariants('race-a', 'race a'); assert.deepEqual([c.available, c.reserved, c.sold], [0, 0, 5]);
  assert.equal(new Set((await stockRows('race-a')).map((r) => r.order_id)).size, 5);
  for (const [i, u] of buyers.entries()) {
    const bal = await dbk.getUser(u); const spent = (100000 - Number(bal.balance_uzs)) + (100 - Number(bal.balance_stars));
    if (results[i].kind === 'res') assert.equal(spent, 0, 'reserve + markPaid path charges nothing here (Telegram would)'); else assert.equal(spent > 0, !results[i].r.error, `buyer ${i}: charged iff won`);
  }
  assert.equal(Number((await conn.query(`SELECT count(*) AS c FROM orders WHERE product_id = 'race-a' AND method = 'balance' AND status <> 'paid'`))[0].c), 0, 'instant-payment losers leave no order behind');
  // b) the SAME order reserving 12 times at once -> one item
  await mkProd('race-b'); await dbk.addStock('race-b', keys(4, 'RB'));
  const ub = await mkUser(); const ob = await dbk.createOrder(ub, 'race-b', 'stars', 10, 'XTR', 'pending');
  const same = await Promise.all(Array.from({ length: 12 }, () => dbk.reserveStock(ob, 'race-b', 7500)));
  assert.ok(same.every((x) => x !== null) && new Set(same).size === 1, 'every call returns the one item of that order');
  assert.equal((await stockRows('race-b')).filter((r) => r.order_id === ob).length, 1); assert.equal(dbk.stockCounts('race-b').available, 3);
  // c) 20 orders reserve 4 items
  const ords = []; for (let i = 0; i < 20; i++) ords.push(await dbk.createOrder(await mkUser(0, 0), 'race-b', 'card', 5000, 'UZS', 'awaiting_receipt'));
  const got = await Promise.all(ords.map((o) => dbk.reserveStock(o, 'race-b', 7500)));
  assert.equal(got.filter(Boolean).length, 3, '3 items were still free'); assert.equal(new Set(got.filter(Boolean)).size, 3, 'all different');
  await invariants('race-b', 'race b');
  // d) one order paid 6 times at once: one sale, one item (and no so'm referral bonus)
  await mkProd('race-d'); await dbk.addStock('race-d', keys(3, 'RD'));
  const ref = await mkUser(0, 0), bd = await mkUser(0, 0); await dbk.registerReferral(bd, (await dbk.getUser(ref)).referral_code);
  const od = await dbk.createOrder(bd, 'race-d', 'stars', 10, 'XTR', 'pending'); await dbk.reserveStock(od, 'race-d', 7500);
  const pays = await Promise.all(Array.from({ length: 6 }, () => dbk.markPaid(od, 'dup-charge')));
  assert.equal(pays.filter((x) => x.transitioned).length, 1); assert.equal(dbk.stockCounts('race-d').sold, 1);
  assert.equal(Number((await dbk.getUser(ref)).balance_uzs), 0, 'no so\'m referral bonus any more');
  await invariants('race-d', 'race d');
  // e) bulk adds of the same lines at once -> no duplicates
  await mkProd('race-e');
  const adds = await Promise.all(Array.from({ length: 5 }, () => dbk.addStock('race-e', keys(40, 'E'))));
  assert.equal(adds.reduce((s, x) => s + x.added, 0), 40); assert.equal(adds.reduce((s, x) => s + x.duplicates, 0), 160); assert.equal((await stockRows('race-e')).length, 40);
  // f) delete vs reserve on the same single item: exactly one wins
  await mkProd('race-f'); await dbk.addStock('race-f', keys(1, 'F'));
  for (let i = 0; i < 6; i++) {
    const only = (await stockRows('race-f'))[0]; assert.ok(only, 'one item on the shelf');
    const of = await dbk.createOrder(await mkUser(0, 0), 'race-f', 'stars', 10, 'XTR', 'pending');
    const [deleted, reserved] = i % 2 ? await Promise.all([dbk.deleteStock('race-f', only.id), dbk.reserveStock(of, 'race-f', 7500)]) : (await Promise.all([dbk.reserveStock(of, 'race-f', 7500), dbk.deleteStock('race-f', only.id)])).reverse();
    assert.ok(deleted !== !!reserved, `round ${i}: either deleted or reserved, never both (${deleted}/${reserved})`);
    await dbk.setStatus(of, 'cancelled');                                   // frees it again when it was reserved
    if (deleted) await dbk.addStock('race-f', keys(1, 'F' + i));
    assert.equal((await stockRows('race-f')).length, 1);
  }
  // g) expiry sweeper racing buyers
  await mkProd('race-g'); await dbk.addStock('race-g', keys(6, 'G'));
  const stale = []; for (let i = 0; i < 6; i++) { const o = await dbk.createOrder(await mkUser(0, 0), 'race-g', 'stars', 10, 'XTR', 'pending'); await dbk.reserveStock(o, 'race-g', 7500); stale.push(o); }
  await conn.query(`UPDATE orders SET created_at = now() - interval '3 hours' WHERE id = ANY($1::bigint[])`, [stale]);
  const fresh = []; for (let i = 0; i < 6; i++) fresh.push(await mkUser());
  const mixed = await Promise.all([dbk.expireStale(7200), ...fresh.map((u) => dbk.payWithBalance(u, 'race-g', 5000)), dbk.expireStale(7200)]);
  await invariants('race-g', 'race g');
  const sold = mixed.slice(1, 7).filter((x) => !x.error).length; assert.ok(sold >= 0 && sold <= 6);
  assert.equal(dbk.stockCounts('race-g').sold, sold, 'every successful buyer holds exactly one sold item');
  assert.equal(dbk.stockCounts('race-g').reserved, 0, 'every stale reservation was released');
  ok('concurrency: 30 buyers / 5 items through balance + wallet + reserve + pay, same-order reserve x12, 20 orders / 3 items, payment x6, bulk add x5, delete vs reserve, expiry vs buyers');
}

// ---------- expiry ----------
{
  await mkProd('exp-ai'); await dbk.addStock('exp-ai', keys(4, 'X'));
  const u = [await mkUser(0, 0), await mkUser(0, 0), await mkUser(0, 0), await mkUser(0, 0)];
  const oStars = await dbk.createOrder(u[0], 'exp-ai', 'stars', 10, 'XTR', 'pending'), oCard = await dbk.createOrder(u[1], 'exp-ai', 'card', 5000, 'UZS', 'awaiting_receipt');
  const oRev = await dbk.createOrder(u[2], 'exp-ai', 'card', 5000, 'UZS', 'awaiting_receipt'), oFresh = await dbk.createOrder(u[3], 'exp-ai', 'stars', 10, 'XTR', 'pending');
  for (const o of [oStars, oCard, oRev, oFresh]) await dbk.reserveStock(o, 'exp-ai', 7500);
  await dbk.setReceipt(oRev, 'rf', 'photo');                         // under review: not "waiting for the customer" any more
  await conn.query(`UPDATE orders SET created_at = now() - interval '3 hours' WHERE id = ANY($1::bigint[])`, [[oStars, oCard, oRev]]);
  assert.equal(dbk.stockCounts('exp-ai').reserved, 4);
  const gone = await dbk.expireStale(7200);
  assert.deepEqual(gone.map((o) => o.id).sort((a, b) => a - b), [oStars, oCard].sort((a, b) => a - b), 'only unpaid, not-yet-reviewed, stale orders expire');
  assert.equal((await dbk.getOrder(oStars)).status, 'cancelled'); assert.equal((await dbk.getOrder(oRev)).status, 'review'); assert.equal((await dbk.getOrder(oFresh)).status, 'pending');
  assert.deepEqual(dbk.stockCounts('exp-ai'), { available: 2, reserved: 2, sold: 0, total: 4 }, 'released in the same statement: counters are right at once');
  assert.equal(await dbk.holdsStock(oRev), true, 'the receipt under review keeps its item'); assert.equal(await dbk.holdsStock(oFresh), true);
  assert.deepEqual(await dbk.expireStale(7200), [], 'idempotent');
  await invariants('exp-ai', 'expiry');
  // a lapsed hold of a still-pending order: the item is sellable to somebody else, and the late payer gets NO_STOCK only when truly nothing is left
  await conn.query(`UPDATE product_stock SET reserved_until = now() - interval '1 minute' WHERE order_id = $1`, [oFresh]); await dbk.refreshStock();
  assert.equal(dbk.stockCounts('exp-ai').available, 3);
  ok('expiry: stale unpaid orders cancel and free their item in one statement; review / fresh orders keep theirs; a lapsed hold counts as available');
}

// ---------- supersede (card re-order) ----------
{
  await mkProd('sup-ai'); await dbk.addStock('sup-ai', keys(5, 'SU'));
  const u = await mkUser(0, 0), other = await mkUser(0, 0);
  const a = await dbk.createOrder(u, 'sup-ai', 'card', 5000, 'UZS', 'awaiting_receipt'); await dbk.reserveStock(a, 'sup-ai', 7500);
  const s = await dbk.createOrder(u, 'sup-ai', 'stars', 10, 'XTR', 'pending'); await dbk.reserveStock(s, 'sup-ai', 7500);
  const o2 = await dbk.createOrder(other, 'sup-ai', 'card', 5000, 'UZS', 'awaiting_receipt'); await dbk.reserveStock(o2, 'sup-ai', 7500);
  const b = await dbk.createOrder(u, 'sup-ai', 'card', 5000, 'UZS', 'awaiting_receipt'); await dbk.reserveStock(b, 'sup-ai', 7500);
  assert.equal(await dbk.supersedeCardOrders(u, 'sup-ai', b), 1, 'only the same customer\'s older CARD orders of that product');
  assert.equal((await dbk.getOrder(a)).status, 'cancelled'); assert.match((await dbk.getOrder(a)).note, /Almashtirildi/);
  for (const o of [s, o2, b]) assert.ok(await dbk.holdsStock(o), `order ${o} keeps its item`);
  assert.equal(dbk.stockCounts('sup-ai').reserved, 3); assert.equal(await dbk.supersedeCardOrders(u, 'sup-ai', b), 0);
  assert.equal(await dbk.releaseStock(b), 1); assert.equal(await dbk.dropOrder(b), true, 'an order that never got going can be dropped'); assert.equal(await dbk.getOrder(b), null);
  const paidO = await dbk.createOrder(other, 'sup-ai', 'card', 5000, 'UZS', 'pending'); await dbk.markPaid(paidO, null);
  assert.equal(await dbk.dropOrder(paidO), false, 'a paid order is never dropped');
  await invariants('sup-ai', 'supersede');
  ok('supersede / drop: older card orders of the same customer + product are replaced and freed; others untouched; paid orders cannot be dropped');
}

// ---------- deleting items and products ----------
{
  await mkProd('del-ai'); await dbk.addStock('del-ai', keys(5, 'D'));
  const rows = await stockRows('del-ai'); const u = await mkUser();
  const live = await dbk.createOrder(u, 'del-ai', 'stars', 10, 'XTR', 'pending'); await dbk.reserveStock(live, 'del-ai', 7500);   // row 0
  const sold = await dbk.payWithBalance(u, 'del-ai', 5000); assert.ok(!sold.error);                                           // row 1
  assert.equal(await dbk.deleteStock('del-ai', rows[0].id), false, 'a live reservation cannot be deleted');
  assert.equal(await dbk.deleteStock('del-ai', rows[1].id), false, 'sold items are the audit trail');
  assert.equal(await dbk.deleteStock('other-product', rows[2].id), false, 'the product id must match');
  assert.equal(await dbk.deleteStock('del-ai', rows[2].id), true); assert.equal(await dbk.deleteStock('del-ai', rows[2].id), false, 'twice');
  await conn.query(`UPDATE product_stock SET status = 'reserved', reserved_until = now() - interval '1 minute', order_id = NULL WHERE id = $1`, [rows[3].id]);
  assert.equal(await dbk.deleteStock('del-ai', rows[3].id), true, 'a lapsed reservation counts as unsold');
  assert.deepEqual(dbk.stockCounts('del-ai'), { available: 1, reserved: 1, sold: 1, total: 3 });
  // product delete: blocked by a paid order, allowed otherwise; its unsold rows cascade away
  assert.equal((await dbk.deleteProduct('del-ai')).error, 'has_orders');
  await mkProd('del-free'); await dbk.addStock('del-free', keys(3, 'DF'));
  const dfo = await dbk.createOrder(u, 'del-free', 'stars', 10, 'XTR', 'pending'); await dbk.reserveStock(dfo, 'del-free', 7500);
  assert.deepEqual(await dbk.deleteProduct('del-free'), { ok: true }, 'an unfinished checkout holding an item does not block deleting');
  assert.equal((await conn.query(`SELECT count(*) AS c FROM product_stock WHERE product_id = 'del-free'`))[0].c, 0); assert.equal(dbk.getProduct('del-free'), null);
  await dbk.refreshStock(); assert.equal(dbk.stockCounts('del-free').total, 0, 'counters follow');
  assert.equal((await conn.query(`SELECT count(*) AS c FROM deleted_products WHERE id = 'del-free'`))[0].c, 1, 'tombstone written');
  await mkProd('del-free'); assert.equal(await dbk.getProduct('del-free').section, 'ai', 'the id can be reused and the tombstone is lifted');
  // a product with only an awaiting-receipt order is blocked (existing rule)
  await mkProd('del-wait'); await dbk.addStock('del-wait', keys(1)); const w = await dbk.createOrder(u, 'del-wait', 'card', 5000, 'UZS', 'awaiting_receipt'); await dbk.reserveStock(w, 'del-wait', 7500);
  assert.equal((await dbk.deleteProduct('del-wait')).error, 'has_orders');
  ok('deleteStock: only unsold items of that product; deleteProduct cascades unsold stock, blocked by paid / review orders, tombstones kept');
}

// ---------- the admin list ----------
{
  await mkProd('lst-acc', { delivery: 'account' });
  await dbk.addStock('lst-acc', Array.from({ length: 30 }, (_, i) => ({ login: `user${i}@mail.test`, password: `secret-password-${i}`, note: i === 0 ? 'first note' : undefined })));
  const u = await mkUser(); const sold = await dbk.payWithBalance(u, 'lst-acc', 5000); assert.ok(!sold.error);
  const hold = await dbk.createOrder(await mkUser(0, 0), 'lst-acc', 'stars', 10, 'XTR', 'pending'); await dbk.reserveStock(hold, 'lst-acc', 7500);
  const all = await dbk.listStock('lst-acc');
  assert.deepEqual(all.counts, { available: 28, reserved: 1, sold: 1, total: 30 }); assert.equal(all.total, 30); assert.equal(all.per, 25); assert.equal(all.page, 1); assert.equal(all.items.length, 25);
  assert.ok(all.items.every((x, i, a) => i === 0 || a[i - 1].id > x.id), 'newest first');
  const p2 = await dbk.listStock('lst-acc', { page: 2 }); assert.equal(p2.items.length, 5); assert.equal(p2.page, 2);
  assert.equal((await dbk.listStock('lst-acc', { page: 3 })).items.length, 0); assert.equal((await dbk.listStock('lst-acc', { page: -4 })).page, 1); assert.equal((await dbk.listStock('lst-acc', { page: 'abc' })).page, 1);
  assert.equal((await dbk.listStock('lst-acc', { per: 10 })).items.length, 10);
  const av = await dbk.listStock('lst-acc', { status: 'available' }); assert.equal(av.total, 28); assert.ok(av.items.every((x) => x.status === 'available' && x.order === null && x.buyer === null));
  const rs = await dbk.listStock('lst-acc', { status: 'reserved' }); assert.equal(rs.total, 1); assert.equal(rs.items[0].order.id, hold);
  const sd = await dbk.listStock('lst-acc', { status: 'sold' }); assert.equal(sd.total, 1);
  assert.equal(sd.items[0].order.id, sold.order.id); assert.match(sd.items[0].order.public_id, /^P-/); assert.equal(sd.items[0].buyer.id, u); assert.equal(sd.items[0].buyer.name, 'U' + u); assert.ok(sd.items[0].sold_at > 0);
  const pages = await Promise.all([1, 2].map((page) => dbk.listStock('lst-acc', { page })));
  assert.equal(new Set(pages.flatMap((p) => p.items.map((i) => i.id))).size, 30, 'pages do not overlap');
  const json = JSON.stringify(all) + JSON.stringify(p2) + JSON.stringify(sd);
  assert.ok(!json.includes('secret-password'), 'passwords never appear in the list'); assert.ok(!/user\d+@mail\.test/.test(json), 'logins are masked');
  assert.match(all.items.at(-1).preview, /^us•••@mail\.test · ••••••••$/, 'login masked in the middle, password hidden entirely');
  assert.equal(sd.items[0].note, 'first note', 'the (non-secret) note is shown');
  assert.ok(all.items.every((x) => x.unreadable === false));
  // other kinds' previews
  await mkProd('lst-link', { delivery: 'link' }); await dbk.addStock('lst-link', [{ link: 'https://secret.example.com/invite/abcdef?t=1' }]);
  assert.equal((await dbk.listStock('lst-link')).items[0].preview, 'https://secret.example.com/••••');
  await mkProd('lst-txt'); await dbk.addStock('lst-txt', [{ text: 'LONG-LICENSE-KEY-1234' }, { text: 'abc' }, { text: 'abcdefg' }]);
  const tp = (await dbk.listStock('lst-txt')).items.map((i) => i.preview).sort(); assert.deepEqual(tp, ['LO••••34', 'a••••', '••••'].sort());
  assert.ok(!JSON.stringify(tp).includes('LICENSE'));
  // a lapsed reservation shows as available and loses its buyer
  await conn.query(`UPDATE product_stock SET reserved_until = now() - interval '1 minute' WHERE order_id = $1`, [hold]);
  const lapsed = (await dbk.listStock('lst-acc', { status: 'available' })); assert.equal(lapsed.total, 29); assert.ok(lapsed.items.every((i) => i.order === null && i.buyer === null && i.status === 'available'));
  ok('listStock: counts, 25 per page, newest first, filters, buyer + order for sold items, masked previews (account / link / text), no secrets, lapsed holds read as available');
}

// ---------- analytics: sections ----------
{
  const t = async (u, sid, evs) => dbk.trackApp(u, sid, evs.map(([n, tg, ago = 0]) => ({ n, t: tg, ago })));
  const u1 = await mkUser(0, 0), u2 = await mkUser(0, 0), u3 = await mkUser(0, 0);
  await t(u1, 'sec-s1', [['section', 'ai'], ['section', 'ai'], ['section', 'program'], ['open', 'menu']]);
  await t(u2, 'sec-s2', [['section', 'ai'], ['section', 'plugin']]);
  await t(u3, 'sec-s3', [['section', 'bogus'], ['item_view', 'x'], ['item_copy', 'x'], ['section', '']]);
  const an = await dbk.analytics(7);
  const bySec = Object.fromEntries(an.sections.map((x) => [x.id, x.sessions]));
  assert.deepEqual(an.sections.map((x) => x.id), ['plugin', 'program', 'ai'], 'always the three sections, in catalog order');
  assert.deepEqual(bySec, { plugin: 1, program: 1, ai: 2 }, 'distinct sessions per section; unknown targets ignored');
  assert.ok(an.actions.some((a) => a.name === 'item_view') && an.actions.some((a) => a.name === 'item_copy'), 'item_view / item_copy appear among the actions');
  await t(u1, 'sec-s4', [['product', 'rep-ai'], ['product', 'stickman-studio']]);
  const an2 = await dbk.analytics(7); assert.equal(an2.products.find((p) => p.id === 'rep-ai').section, 'ai'); assert.equal(an2.products.find((p) => p.id === 'stickman-studio').section, 'plugin');
  ok('analytics: sections = distinct sessions per section, products carry their section');
}

// ---------- stock counters follow the database (interval refresh + reload) ----------
{
  await mkProd('cnt-ai'); await dbk.addStock('cnt-ai', keys(2, 'C'));
  await conn.query(`UPDATE product_stock SET status = 'sold', sold_at = now() WHERE product_id = 'cnt-ai' AND id = (SELECT min(id) FROM product_stock WHERE product_id = 'cnt-ai')`);
  assert.equal(dbk.stockCounts('cnt-ai').available, 2, 'cache is only refreshed on mutations / reload / the 15 s tick');
  await dbk.reload(); assert.deepEqual(dbk.stockCounts('cnt-ai'), { available: 1, reserved: 0, sold: 1, total: 2 });
  await Promise.all(Array.from({ length: 10 }, () => dbk.refreshStock())); assert.equal(dbk.stockCounts('cnt-ai').total, 2, 'coalesced refreshes still end consistent');
  ok('stock counters: refreshed by reload() and refreshStock(), coalesced under bursts');
}

console.log(`\nALL ${n} CHECK GROUPS PASSED`);
await db.close();
process.exit(0);
