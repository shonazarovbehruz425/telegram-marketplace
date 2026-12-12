// Runs db/schema.sql + the data layer against an in-memory Postgres (PGlite). Usage: node scripts/test-db.mjs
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

// stars purchase by Bob -> Alice gets 10% of price_uzs
const stickman = db.getProduct('stickman-studio');
const oid = await db.createOrder(2002, 'stickman-studio', 'stars', stickman.price_stars, 'XTR', 'pending');
const r1 = await db.markPaid(oid, 'charge_1');
assert.equal(r1.transitioned, true);
assert.equal(r1.bonus, stickman.price_uzs / 10);
assert.equal(r1.referrerId, 1001);
assert.equal((await db.getUser(1001)).balance_uzs, stickman.price_uzs / 10);
const r2 = await db.markPaid(oid, 'charge_1');
assert.equal(r2.transitioned, false, 'markPaid idempotent');
assert.equal((await db.getUser(1001)).balance_uzs, stickman.price_uzs / 10, 'no double bonus');
ok('stars purchase pays 10% referral bonus once');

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
assert.equal(p.referral_earned, stickman.price_uzs / 10);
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

console.log(`\nALL ${n} CHECK GROUPS PASSED`);
await db.close();
process.exit(0);
