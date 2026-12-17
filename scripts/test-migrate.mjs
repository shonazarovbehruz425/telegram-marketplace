// Upgrade-path test: a database created by the PRE-SECTIONS schema (scripts/fixtures/schema.pre-sections.sql = `git show <last pre-sections commit>:db/schema.sql`)
// filled with real data, then brought up by the current code: createDb() / migrate() (Neon boot path) and db/schema.sql (PGlite boot path).
// Checks: no data loss, views + tombstones intact, defaults on old rows, idempotency, the swapped unique index, constraints. Usage: node scripts/test-migrate.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { createDb } from '../src/db.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const oldSchema = path.join(root, 'scripts', 'fixtures', 'schema.pre-sections.sql');
const newSchema = path.join(root, 'db', 'schema.sql');
let n = 0; const ok = (m) => console.log(`ok ${++n} ${m}`);
// the same adapter shape as src/pgconn.mjs, plus exec() for multi-statement files (schema.sql)
async function makeConn(schemaFile) {
  const pg = new PGlite(undefined, { parsers: { 20: (v) => Number(v) } });
  await pg.waitReady;
  if (schemaFile) await pg.exec(fs.readFileSync(schemaFile, 'utf8'));
  return { kind: 'pglite', exec: (sql) => pg.exec(sql), query: async (t, p) => (await pg.query(t, p)).rows, tx: (fn) => pg.transaction(async (c) => fn(async (t, p) => (await c.query(t, p)).rows)), close: () => pg.close() };
}
const code = async (p) => { try { await p; return null; } catch (e) { return e.code || e.message; } };

// ---------- the OLD database, with data ----------
const oldSql = fs.readFileSync(oldSchema, 'utf8');
assert.ok(!/section/i.test(oldSql.replace(/--.*$/gm, '')) || !/product_stock/.test(oldSql), 'the fixture really is the pre-sections schema');
const conn = await makeConn(oldSchema);
const cols = async (t) => (await conn.query(`SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND table_schema = current_schema() ORDER BY 1`, [t])).map((r) => r.column_name);
assert.ok(!(await cols('products')).includes('section') && !(await cols('orders')).includes('repeatable'));
assert.equal((await conn.query(`SELECT to_regclass('product_stock') AS t`))[0].t, null, 'old schema has no stock table');

for (const id of [1, 2, 3, 4]) await conn.query(`INSERT INTO users (telegram_id, first_name) VALUES ($1, $2)`, [id, 'U' + id]);
await conn.query(`INSERT INTO products (id, name, price_stars, price_uzs, custom, active) VALUES ('my-custom','My custom',99,19000,true,false)`);
const ins = (u, p, method, amt, cur, status, paid) => conn.query(`INSERT INTO orders (user_id, product_id, method, amount, currency, status, paid_at) VALUES ($1,$2,$3,$4,$5,$6,${paid ? 'now()' : 'NULL'})`, [u, p, method, amt, cur, status]);
await ins(1, 'stickman-studio', 'stars', 500, 'XTR', 'paid', true);
await ins(2, 'stickman-studio', 'card', 100000, 'UZS', 'paid', true);
await ins(3, 'reelforge', 'stars', 1500, 'XTR', 'pending', false);
await ins(4, 'reelforge', 'card', 300000, 'UZS', 'review', false);
await ins(1, 'reelforge', 'stars', 1500, 'XTR', 'refunded', true);
await conn.query(`INSERT INTO deleted_products (id) VALUES ('ghost')`);
await conn.query(`INSERT INTO settings (k, v) VALUES ('card_text', 'Karta 8600') ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`);
// the OLD one-purchase-per-customer index is in force
assert.equal(await code(ins(1, 'stickman-studio', 'stars', 500, 'XTR', 'paid', true)), '23505');
const idxOld = (await conn.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'orders_one_paid_per_product'`))[0].indexdef;
assert.ok(!idxOld.includes('repeatable'));
const snapshot = async () => ({
  orders: await conn.query('SELECT id, user_id, product_id, method, amount, currency, status, public_id, paid_at IS NULL AS unpaid FROM orders ORDER BY id'),
  users: await conn.query('SELECT telegram_id, first_name, balance_uzs, balance_stars FROM users ORDER BY 1'),
  products: await conn.query('SELECT id, name, price_stars, price_uzs, active, custom, category, version, tagline, sort_order FROM products ORDER BY id'),
  tomb: await conn.query('SELECT id FROM deleted_products ORDER BY 1'),
  overview: await conn.query('SELECT telegram_id, purchases_count, purchased_plugins, balance_stars FROM user_overview ORDER BY 1'),
  purchases: (await conn.query('SELECT count(*) AS c FROM purchases'))[0].c,
});
const before = await snapshot();
assert.equal(before.orders.length, 5); assert.equal(before.purchases, 2);
ok('old (pre-sections) database created and filled; the old one-per-customer index is enforced');

// ---------- boot 1: the Neon path. schema.sql is NOT executed, createDb() -> migrate() does everything ----------
let db = await createDb(conn);
for (const c of ['section', 'delivery', 'stock_mode', 'shared_data', 'shared_enc', 'instructions', 'duration']) assert.ok((await cols('products')).includes(c), `products.${c}`);
assert.ok((await cols('orders')).includes('repeatable'));
assert.deepEqual(await cols('product_stock'), ['created_at', 'data', 'enc', 'fp', 'id', 'kid', 'order_id', 'product_id', 'reserved_until', 'sold_at', 'status']);
const idx1 = await conn.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'orders_one_paid_per_product'`);
assert.equal(idx1.length, 1, 'exactly one such index'); assert.match(idx1[0].indexdef, /UNIQUE/); assert.match(idx1[0].indexdef, /NOT repeatable/);
for (const i of ['product_stock_avail_idx', 'product_stock_order_uidx']) assert.equal((await conn.query(`SELECT 1 FROM pg_indexes WHERE indexname = $1`, [i])).length, 1, i);
const after1 = await snapshot();
assert.deepEqual(after1.orders, before.orders, 'every order unchanged');
assert.deepEqual(after1.users, before.users); assert.deepEqual(after1.tomb, before.tomb, 'tombstones intact');
assert.deepEqual(after1.overview, before.overview, 'user_overview unchanged'); assert.equal(after1.purchases, before.purchases, 'purchases view unchanged');
// old products: untouched, plus defaults of the new columns
for (const b of before.products) { const a = after1.products.find((x) => x.id === b.id); assert.deepEqual(a, b, `product ${b.id} untouched`); }
for (const p of db.allProducts()) { assert.equal(p.section, 'plugin', p.id); assert.equal(p.delivery, 'file', p.id); assert.equal(p.stock_mode, 'unique', p.id); assert.equal(p.shared_data, null); assert.equal(p.shared_enc, false); assert.equal(p.instructions, null); assert.equal(p.duration, null); }
assert.equal((await conn.query(`SELECT count(*) AS c FROM orders WHERE repeatable`))[0].c, 0, 'old orders are not repeatable');
assert.equal((await conn.query(`SELECT count(*) AS c FROM product_stock`))[0].c, 0);
assert.ok(db.getProduct('my-custom') && db.getProduct('stickman-studio'), 'products visible through the data layer');
assert.equal(db.getProduct('ghost'), null, 'a tombstoned product is not resurrected by the boot seeding');
assert.equal(db.getSetting('card_text'), 'Karta 8600');
assert.equal((await db.profile(1)).purchases_count, 1);
ok('boot on the OLD database (migrate only): columns, table, indexes, defaults; orders / users / views / tombstones intact');

// the upgraded database behaves
const pr = db.getProduct('reelforge');
const dup = await db.createOrder(2, 'stickman-studio', 'stars', 500, 'XTR', 'pending');
assert.equal((await code(db.markPaid(dup, 'x'))), '23505', 'plugin: one paid order per customer still enforced after the upgrade');
assert.equal((await db.getOrder(dup)).status, 'pending', 'the failed markPaid rolled back');
assert.ok((await db.markPaid(await db.createOrder(3, 'reelforge', 'stars', pr.price_stars, 'XTR', 'pending'), 'c3')).transitioned);

// ---------- every boot: migrate again, then schema.sql (the PGlite boot path) on top, twice ----------
await db.migrate(); await db.migrate();
const snapA = await snapshot();
const execFile = () => conn.exec(fs.readFileSync(newSchema, 'utf8'));   // the PGlite boot path runs the whole file every start
await execFile(); await execFile();
db = await createDb(conn); await db.migrate();
assert.equal((await conn.query(`SELECT count(*) AS c FROM pg_indexes WHERE indexname = 'orders_one_paid_per_product'`))[0].c, 1);
assert.match((await conn.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'orders_one_paid_per_product'`))[0].indexdef, /NOT repeatable/, 'index definition stable');
const snapB = await snapshot();
assert.deepEqual(snapB.users.map((u) => u.telegram_id), snapA.users.map((u) => u.telegram_id));
assert.equal(snapB.orders.length, snapA.orders.length, 'no order lost or duplicated by re-running');
assert.deepEqual(snapB.tomb, before.tomb);
assert.equal(db.allProducts().length, 21, '20 catalog products + the custom one: nothing duplicated or dropped');
assert.equal((await conn.query(`SELECT count(*) AS c FROM pg_constraint WHERE conrelid = 'products'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%section%'`))[0].c, 1, 'one section CHECK, not one per boot');
ok('idempotent: migrate x4 + schema.sql x2 on the upgraded database; nothing duplicated');

// ---------- constraints ----------
const prod = (extra) => conn.query(`INSERT INTO products (id, name, price_stars, price_uzs, ${Object.keys(extra).join(', ')}) VALUES ('chk-${Math.random().toString(36).slice(2, 8)}','X',1,1, ${Object.keys(extra).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(extra));
assert.equal(await code(prod({ section: 'bogus' })), '23514', 'bad section');
assert.equal(await code(prod({ delivery: 'bogus' })), '23514', 'bad delivery');
assert.equal(await code(prod({ stock_mode: 'bogus' })), '23514', 'bad stock mode');
assert.equal(await code(prod({ section: 'ai', delivery: 'account', stock_mode: 'shared' })), null, 'valid values pass');
const stockRow = (o) => conn.query(`INSERT INTO product_stock (product_id, data, fp, status, order_id) VALUES ($1, 'd', $2, $3, $4)`, [o.product || 'chk-none', o.fp || 'fp', o.status || 'available', o.order ?? null]);
const aiId = (await conn.query(`SELECT id FROM products WHERE section = 'ai' LIMIT 1`))[0].id;
assert.equal(await code(stockRow({ product: aiId, status: 'bogus' })), '23514', 'bad stock status');
assert.equal(await code(stockRow({ product: 'no-such-product' })), '23503', 'stock needs a product');
assert.equal(await code(stockRow({ product: aiId, fp: 'dup' })), null);
assert.equal(await code(stockRow({ product: aiId, fp: 'dup' })), '23505', 'same fingerprint twice for one product');
assert.equal(await code(stockRow({ product: 'stickman-studio', fp: 'dup' })), null, 'the same fingerprint is fine for another product');
const oid = (await conn.query(`INSERT INTO orders (user_id, product_id, method, amount, currency, status) VALUES (4,'reelforge','card',1,'UZS','pending') RETURNING id`))[0].id;
assert.equal(await code(stockRow({ product: aiId, fp: 'o1', order: oid })), null);
assert.equal(await code(stockRow({ product: aiId, fp: 'o2', order: oid })), '23505', 'one stock row per order');
// deleting a product removes its stock rows (cascade); deleting an order only unlinks the row
await conn.query(`DELETE FROM orders WHERE id = $1`, [oid]);
assert.equal((await conn.query(`SELECT count(*) AS c FROM product_stock WHERE fp = 'o1'`))[0].c, 1, 'deleting the order keeps the stock row (order link is cleared)');
assert.equal((await conn.query(`SELECT order_id FROM product_stock WHERE fp = 'o1'`))[0].order_id, null);
await conn.query(`DELETE FROM products WHERE id = $1`, [aiId]);
assert.equal((await conn.query(`SELECT count(*) AS c FROM product_stock WHERE product_id = $1`, [aiId]))[0].c, 0, 'stock rows go with their product');
await conn.query(`DELETE FROM product_stock WHERE product_id = 'stickman-studio'`);
ok('constraints: section / delivery / stock_mode / stock status checks, fingerprint + order uniqueness, product FK');

// ---------- unique-index semantics ----------
await db.reload();
await conn.query(`INSERT INTO users (telegram_id, first_name) VALUES (9, 'Z') ON CONFLICT DO NOTHING`);
await conn.query(`INSERT INTO products (id, name, price_stars, price_uzs, section, delivery, stock_mode, custom) VALUES ('ai-x','AI X',10,2000,'ai','account','unique',true)`);
await db.reload();
const rep = async () => (await conn.query(`INSERT INTO orders (user_id, product_id, method, amount, currency, status, paid_at, repeatable) VALUES (9,'ai-x','stars',10,'XTR','paid',now(),true) RETURNING id`))[0].id;
await rep(); await rep(); await rep();
assert.equal((await conn.query(`SELECT count(*) AS c FROM orders WHERE user_id = 9 AND product_id = 'ai-x' AND status = 'paid'`))[0].c, 3, 'repeatable orders may repeat');
assert.equal(await code(ins(1, 'stickman-studio', 'stars', 500, 'XTR', 'paid', true)), '23505', 'non-repeatable: still one per customer and product');
const viaDb = await db.createOrder(9, 'ai-x', 'stars', 10, 'XTR', 'pending');
assert.equal((await db.getOrder(viaDb)).repeatable, true, 'createOrder derives repeatable from the section'); await conn.query('DELETE FROM orders WHERE id = $1', [viaDb]);
const viaDb2 = await db.createOrder(9, 'stickman-studio', 'stars', 10, 'XTR', 'pending');
assert.equal((await db.getOrder(viaDb2)).repeatable, false); await conn.query('DELETE FROM orders WHERE id = $1', [viaDb2]);
await db.creditStars(9, 1000, 'admin', 't');
assert.equal((await db.payWithStarsBalance(9, 'ai-x', 10)).error, 'soldout', 'a stock product without stock cannot be sold');
assert.equal(await db.starsBalance(9), 1000, 'sold-out attempt does not charge');
ok('unique index: repeatable orders repeat, others do not; createOrder / payWith* honour it');

// ---------- a half-upgraded database (crash between steps) recovers ----------
{
  const c2 = await makeConn(oldSchema);
  await c2.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS section TEXT NOT NULL DEFAULT 'plugin' CHECK (section IN ('plugin','program','ai'))`);   // the process died after the first statements
  await c2.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS repeatable BOOLEAN NOT NULL DEFAULT FALSE`);
  const d2 = await createDb(c2);
  assert.ok(d2.getProduct('stickman-studio'));
  assert.match((await c2.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'orders_one_paid_per_product'`))[0].indexdef, /NOT repeatable/);
  assert.equal((await c2.query(`SELECT to_regclass('product_stock') AS t`))[0].t !== null, true);
  assert.ok((await c2.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'products'`)).some((r) => r.column_name === 'shared_data'));
  assert.equal(await code(c2.query(`UPDATE products SET section = 'bogus'`)), '23514');
  await d2.close();
  ok('a half-applied earlier migration is completed by the next boot');
}

console.log(`\nALL ${n} MIGRATION CHECKS PASSED`);
await db.close();
process.exit(0);
