// Admin panel API test: real http server + admin + db (PGlite), fake Telegram. Usage: node scripts/test-admin.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';
import { createHttp } from '../src/http.mjs';
import { createAdmin } from '../src/admin.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn);
const calls = [];
const tg = { token: '1:test', call: async (method, params = {}) => {
  calls.push({ method, params });
  if (method === 'getMe') return { username: 'testbot' };
  if (method === 'sendDocument') return { document: { file_id: 'd' } };
  if (method === 'getFile') return { file_path: 'photos/x.jpg' };
  return { message_id: 1 };
} };

async function boot(env) {
  const core = createCore({ db, tg, env, root }); await core.init();
  const bot = createBot({ db, tg, core, env }); await bot.init();
  const admin = createAdmin({ db, core, tg, env, root });
  const server = createHttp({ db, core, bot, env, root, admin });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}`, core };
}
let n = 0; const ok = (s) => console.log(`ok ${++n} ${s}`);

// disabled without credentials
const off = await boot({ BOT_TOKEN: '1:test' });
assert.equal((await fetch(off.url + '/telegram-plugin')).status, 404);
assert.equal((await fetch(off.url + '/telegram-plugin/api/dashboard')).status, 404);
off.server.close();
ok('panel disabled (404) when ADMIN_LOGIN/ADMIN_PASSWORD are not set');

const weak = await boot({ BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'short' });
assert.equal((await fetch(weak.url + '/telegram-plugin')).status, 404);
weak.server.close();
ok('weak password (<10) keeps panel disabled');

const { server, url } = await boot({ BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery' });
let cookie = '';
const call = async (p, body, hdr = {}) => {
  const r = await fetch(url + '/telegram-plugin/api' + p, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }), ...hdr },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
};

// page + assets + security headers
const page = await fetch(url + '/telegram-plugin');
assert.equal(page.status, 200);
assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
assert.equal(page.headers.get('x-frame-options'), 'DENY');
assert.equal((await fetch(url + '/telegram-plugin/assets/admin.js')).status, 200);
assert.equal((await fetch(url + '/telegram-plugin/assets/../../.env')).status, 404);
assert.equal((await fetch(url + '/telegram-plugin/assets/secret.js')).status, 404);
ok('login page, assets, CSP / frame headers, no traversal');

// auth
assert.equal((await call('/dashboard')).status, 401);
assert.equal((await call('/login', { login: 'boss', password: 'wrong' })).status, 401);
assert.equal((await call('/login', { login: 'nope', password: 'correct-horse-battery' })).status, 401);
const li = await call('/login', { login: 'boss', password: 'correct-horse-battery' });
assert.equal(li.status, 200);
const sc = li.headers.get('set-cookie');
assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Path=\/telegram-plugin/);
cookie = sc.split(';')[0];
assert.equal((await call('/dashboard')).status, 200);
assert.equal((await call('/dashboard', undefined, { cookie: 'tp_admin=123.forged' })).status, 401);
ok('login, cookie flags, forged cookie rejected');

// CSRF: state-changing request without custom header
const csrf = await fetch(url + '/telegram-plugin/api/settings', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' });
assert.equal(csrf.status, 403);
ok('POST without x-admin header rejected (CSRF)');

// data
await db.touchUser({ id: 1001, first_name: '<img src=x onerror=alert(1)>', username: 'alice' });
await db.touchUser({ id: 2002, first_name: 'Bob', username: 'bob' });
await db.setPhone(1001, '+998901234567', true);
const us = await call('/users?q=alice');
assert.equal(us.body.total, 1);
assert.equal((await call('/users?q=998901')).body.total, 1);
assert.equal((await call('/users?q=%25')).body.total, 0, 'LIKE wildcards are escaped');
assert.equal((await call("/users?q=' OR 1=1 --")).body.total, 0, 'SQL injection is inert');
const det = await call('/users/1001');
assert.equal(det.body.profile.phone, '+998901234567');
ok('users: search (name / phone), wildcard + SQLi safe, detail');

// balance
let r = await call('/users/1001/balance', { delta: '50000', note: 'bonus' });
assert.equal(r.body.balance, 50000);
assert.equal((await call('/users/1001/balance', { delta: '-999999' })).status, 409);
assert.equal((await call('/users/1001/balance', { delta: 'abc' })).status, 400);
assert.equal((await call('/users/1001/balance', { delta: '0' })).status, 400);
assert.ok(calls.some((c) => c.method === 'sendMessage' && c.params.chat_id === 1001 && /50 000/.test(c.params.text)));
ok('balance add/overdraw/validation + user notified');

// grant plugin
r = await call('/users/2002/grant', { product: 'stickman-studio' });
assert.equal(r.status, 200);
assert.equal((await call('/users/2002/grant', { product: 'stickman-studio' })).status, 409);
assert.equal((await call('/users/2002/grant', { product: 'nope' })).status, 400);
ok('grant plugin once');

// receipt approval flow
const oid = await db.createOrder(1001, 'lowpoly-studio', 'card', 300000, 'UZS', 'awaiting_receipt');
await db.setReceipt(oid, 'rcpt_file', 'photo');
let orders = await call('/orders?status=review');
assert.equal(orders.body.total, 1);
assert.equal(orders.body.rows[0].has_receipt, true);
const rc = await fetch(url + `/telegram-plugin/api/receipt/${oid}`, { headers: { cookie } });
assert.ok([200, 502].includes(rc.status)); // 502: fake network for file download is fine here
assert.equal((await fetch(url + `/telegram-plugin/api/receipt/${oid}`)).status, 401, 'receipt needs auth');
assert.equal((await call(`/orders/${oid}/approve`, {})).status, 200);
assert.equal((await call(`/orders/${oid}/approve`, {})).status, 409, 'cannot approve twice');
assert.equal((await db.getOrder(oid)).status, 'paid');
ok('receipt review -> approve (once) -> delivered');

// reject flow
const oid2 = await db.createOrder(2002, 'reelforge', 'card', 300000, 'UZS', 'awaiting_receipt');
await db.setReceipt(oid2, 'rcpt2', 'photo');
assert.equal((await call(`/orders/${oid2}/reject`, {})).status, 200);
assert.equal((await db.getOrder(oid2)).status, 'awaiting_receipt');
ok('reject returns order to awaiting_receipt');

// refund (stars)
const oid3 = await db.createOrder(2002, 'geoglobe', 'stars', 800, 'XTR', 'pending');
await db.markPaid(oid3, 'chg_x');
assert.equal((await call(`/orders/${oid3}/refund`, {})).status, 200);
assert.equal((await db.getOrder(oid3)).status, 'refunded');
assert.equal((await call(`/orders/${oid}/refund`, {})).status, 409, 'card orders cannot be refunded here');
ok('stars refund');

// payment ID search + cancelled filter
{
  const o = await db.getOrder(oid);
  const bySearch = await call('/orders?q=' + encodeURIComponent(o.public_id.toLowerCase()));
  assert.equal(bySearch.body.total, 1); assert.equal(bySearch.body.rows[0].public_id, o.public_id);
  const old = await db.createOrder(2002, 'chronicle-video', 'card', 240000, 'UZS', 'awaiting_receipt');
  await db.setStatus(old, 'cancelled');
  assert.equal((await call('/orders?status=cancelled')).body.total, 1);
  assert.equal((await call('/orders?q=' + encodeURIComponent("' OR 1=1 --"))).body.total, 0);
  ok('orders: search by payment ID, cancelled filter, injection-safe');
}

// products + settings
assert.equal((await call('/products/stickman-studio', { price_stars: 700, price_uzs: 150000, active: true })).status, 200);
assert.equal(db.getProduct('stickman-studio').price_stars, 700);
assert.equal((await call('/products/stickman-studio', { price_stars: 0, price_uzs: 150000, active: true })).status, 400);
assert.equal((await call('/settings', { card_text: 'Karta: 8600', referral_percent: 15 })).status, 200);
assert.equal(db.getSetting('card_text'), 'Karta: 8600');
assert.equal(db.getSetting('referral_percent'), '15');
assert.equal((await call('/settings', { card_text: '', referral_percent: 99 })).status, 400);
ok('products and settings validation');

// dashboard + broadcast
const dsh = await call('/dashboard');
assert.ok(dsh.body.stats.users >= 2 && Array.isArray(dsh.body.sales));
assert.equal((await call('/broadcast', { text: '<b>Salom</b>' })).status, 200);
await new Promise((res) => setTimeout(res, 400));
assert.ok(calls.filter((c) => c.method === 'sendMessage' && /Salom/.test(c.params.text || '')).length >= 2);
ok('dashboard and broadcast');

// logout
assert.equal((await call('/logout', {})).status, 200);

// brute force lock
const ipHdr = { 'x-forwarded-for': '9.9.9.9' };
for (let i = 0; i < 5; i++) await fetch(url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr }, body: JSON.stringify({ login: 'boss', password: 'bad' + i }) });
const locked = await fetch(url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json', ...ipHdr }, body: JSON.stringify({ login: 'boss', password: 'correct-horse-battery' }) });
assert.equal(locked.status, 429);
ok('5 failed logins lock the IP (429), even with the right password');

console.log(`\nALL ${n} ADMIN CHECKS PASSED`);
server.close(); await db.close(); process.exit(0);
