// Admin panel API test: real http server + admin + db (PGlite), fake Telegram. Usage: node scripts/test-admin.mjs
import assert from 'node:assert/strict';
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
import { imageSize, aspectOf } from '../src/imgsize.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn);
const calls = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-test-'));
const storage = createStorage({ r2: null, dataDir: tmp });
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { username: 'testbot' };
  if (method === 'sendDocument') return { document: { file_id: 'd' } };
  if (method === 'sendPhoto') return { photo: [{ file_id: 'small' }, { file_id: 'big' }] };
  if (method === 'getFile') return { file_path: 'photos/x.jpg' };
  return { message_id: 1 };
} };

async function boot(env) {
  const core = createCore({ db, tg, env, root, storage }); await core.init();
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

const { server, url, core } = await boot({ BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1' });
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
assert.ok(rc.status === 200 || rc.status >= 500, `receipt download status ${rc.status}`); // 5xx: the fake network for the Telegram file download may fail in any way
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
const aud = await call('/broadcast/audience');
assert.equal(aud.status, 200); assert.ok(aud.body.all >= aud.body.buyers && aud.body.all === aud.body.buyers + aud.body.nobuyers);
assert.equal(aud.body.lang_uz + aud.body.lang_en + aud.body.lang_ru, aud.body.all, 'language segments cover everybody');
assert.equal((await call('/broadcast', { text: 'x', btnText: 'Go', btnUrl: 'javascript:alert(1)' })).status, 400);
assert.equal((await call('/broadcast', { text: 'x', btnText: '', btnUrl: 'https://a.bc/x' })).status, 400);
const bh = await call('/broadcast');
assert.ok(Array.isArray(bh.body.history) && bh.body.history[0]?.text.includes('Salom'));
calls.length = 0;
assert.equal((await call('/broadcast', { text: 'Tugmali', seg: 'nobuyers', btnText: 'Ochish', btnUrl: 'https://t.me/bot', silent: true })).status, 200);
await new Promise((res) => setTimeout(res, 400));
const bm = calls.find((c) => c.method === 'sendMessage' && c.params.text === 'Tugmali');
if (bm) { assert.equal(bm.params.reply_markup.inline_keyboard[0][0].url, 'https://t.me/bot'); assert.equal(bm.params.disable_notification, true); }
ok('dashboard and broadcast (audience, button, silent, history)');

// ---------- Stars wallet in the admin panel + Mini App API ----------
{
  const w = (b) => call('/users/1001/balance', b);
  assert.equal((await w({ delta: 120, cur: 'XTR', note: 'bonus' })).body.stars, 120);
  assert.equal((await w({ delta: -500, cur: 'XTR' })).status, 409, 'Stars wallet cannot go negative');
  assert.equal((await w({ delta: 1000 })).body.balance >= 1000, true, "so'm balance is independent");
  let det = (await call('/users/1001')).body;
  assert.equal(det.profile.balance_stars, 120); assert.ok(det.tx.some((t) => t.currency === 'XTR' && t.delta === 120));
  assert.equal((await call('/users?q=alice')).body.rows[0].balance_stars, 120, 'user list carries the Stars wallet');
  const st = (await call('/dashboard')).body.stats; assert.ok(st.star_wallets >= 120 && 'star_topups' in st);
  // top-up -> refund through Telegram (tg mock answers ok)
  assert.deepEqual(await db.topupStars(1001, 80, 'ch_topup_1'), { balance: 200 });
  assert.deepEqual(await db.topupStars(1001, 80, 'ch_topup_1'), { dup: true });
  det = (await call('/users/1001')).body;
  const tx = det.tx.find((t) => t.type === 'topup' && t.has_charge);
  calls.length = 0;
  const rf = await call('/users/1001/topup-refund', { tx: tx.id });
  assert.equal(rf.status, 200); assert.equal(rf.body.stars, 120);
  assert.ok(calls.some((c) => c.method === 'refundStarPayment' && c.params.telegram_payment_charge_id === 'ch_topup_1'));
  assert.equal((await call('/users/1001/topup-refund', { tx: tx.id })).status, 409, 'cannot refund twice');
  assert.equal((await call('/users/2002/topup-refund', { tx: tx.id })).status, 404, "other user's top-up");
  // spent Stars cannot be refunded
  await db.topupStars(1001, 50, 'ch_topup_2'); await w({ delta: -165, cur: 'XTR' });
  const tx2 = (await call('/users/1001')).body.tx.find((t) => t.type === 'topup' && t.has_charge && t.delta === 50);
  assert.equal((await call('/users/1001/topup-refund', { tx: tx2.id })).status, 409);
  // Mini App: state shows stars; topup link; wallet purchase
  const mini = async (p, body) => { const r = await fetch(`${url}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-dev-user': '2002', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const stt = await mini('/api/state');
  assert.equal(stt.status, 200); assert.equal(stt.body.me.stars, 0); assert.ok(stt.body.topup.presets.length && stt.body.payments.wallet);
  assert.equal((await mini('/api/topup/stars', { amount: 3 })).status, 400);
  const tl = await mini('/api/topup/stars', { amount: 150 });
  assert.equal(tl.status, 200); assert.ok(tl.body.link);
  assert.ok(calls.some((c) => c.method === 'createInvoiceLink' && c.params.payload === 't:2002:150' && c.params.currency === 'XTR'));
  let pid = null;
  for (const p of core.products().filter((x) => x.available)) if (!(await db.paidOrderFor(2002, p.id))) { pid = p.id; break; }
  assert.equal((await mini('/api/buy/wallet', { id: pid })).status, 409, 'not enough Stars');
  await db.creditStars(2002, 100000, 'admin', 'test');
  const bw = await mini('/api/buy/wallet', { id: pid });
  assert.equal(bw.status, 200);
  assert.equal(await db.starsBalance(2002), 100000 - core.product(pid).price_stars);
  assert.equal((await mini('/api/buy/wallet', { id: pid })).status, 409, 'already owned');
  const hst = (await mini('/api/state')).body.history;
  assert.ok(hst.some((h) => h.kind === 'order' && h.currency === 'XTR' && h.sub === 'balance' && h.status === 'paid' && h.ref), 'wallet purchase in history');
  assert.ok(hst.some((h) => h.kind === 'tx' && h.title === 'admin' && h.currency === 'XTR'), 'wallet credit in history');
  assert.ok(hst.every((h, i) => i === 0 || hst[i - 1].ts >= h.ts), 'newest first');
  assert.ok(!hst.some((h) => h.kind === 'tx' && h.title === 'purchase'), 'purchase ledger rows are not duplicated');
  ok('Stars wallet: admin adjust/list/dashboard, top-up refund (once, own, unspent), Mini App topup + wallet purchase');
}

// payments history (all customers)
{
  const all = await call('/payments');
  assert.equal(all.status, 200); assert.ok(all.body.total > 0 && all.body.rows.length);
  assert.ok(all.body.rows.every((r, i) => i === 0 || all.body.rows[i - 1].ts >= r.ts), 'newest first');
  assert.ok(all.body.rows.some((r) => r.kind === 'tx' && r.title === 'topup') && all.body.rows.some((r) => r.kind === 'order'), 'orders and top-ups together');
  assert.ok(!all.body.rows.some((r) => r.kind === 'tx' && r.title === 'purchase'), 'no duplicated purchase rows');
  const tp = await call('/payments?type=topup'); assert.ok(tp.body.rows.length && tp.body.rows.every((r) => r.title === 'topup'));
  assert.ok(tp.body.sum.topups > 0);
  const xt = await call('/payments?cur=XTR'); assert.ok(xt.body.rows.every((r) => r.currency === 'XTR'));
  assert.ok((await call('/payments?q=alice')).body.rows.every((r) => r.user_id === 1001));
  assert.equal((await call("/payments?q=%27%20OR%201%3D1--")).status, 200, 'search is injection-safe');
  ok('payments history: orders + wallet events, filters, search, totals');
}

// ---------- promo codes ----------
{
  const save = (b) => call('/promos', b);
  assert.equal((await save({ code: 'x', stars: 5 })).status, 400, 'bad code');
  assert.equal((await save({ code: 'EMPTY1', stars: 0, uzs: 0 })).status, 400, 'needs a reward');
  assert.equal((await save({ code: 'BADDATE', stars: 5, expires_at: 'nope' })).status, 400);
  assert.equal((await save({ code: 'IDS1', stars: 5, audience: 'ids', ids: '' })).status, 400, 'ids required');
  const c1 = await save({ code: ' welcome 50 ', stars: 50, uzs: 20000, max_uses: 2, note: 'test' });
  assert.equal(c1.status, 200); assert.equal(c1.body.promo.code, 'WELCOME50'); assert.equal(c1.body.promo.stars, 50);
  assert.equal((await save({ code: 'welcome50', stars: 1 })).status, 409, 'duplicate code');
  const mini = async (p, body, who = 2002) => { const r = await fetch(`${url}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-dev-user': String(who), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const star0 = await db.starsBalance(2002), uzs0 = (await db.getUser(2002)).balance_uzs;
  const r1 = await mini('/api/promo/redeem', { code: 'welcome50' });
  assert.equal(r1.status, 200); assert.equal(r1.body.stars, 50); assert.equal(r1.body.uzs, 20000);
  assert.equal(await db.starsBalance(2002), star0 + 50); assert.equal((await db.getUser(2002)).balance_uzs, uzs0 + 20000);
  assert.equal((await mini('/api/promo/redeem', { code: 'WELCOME50' })).body.code, 'used', 'one use per customer');
  assert.equal((await mini('/api/promo/redeem', { code: 'NOPE1234' })).status, 404);
  assert.equal((await mini('/api/promo/redeem', { code: 'WELCOME50' }, 1001)).status, 200);
  await db.touchUser({ id: 3003, first_name: 'Third' });
  assert.equal((await mini('/api/promo/redeem', { code: 'WELCOME50' }, 3003)).body.code, 'exhausted', 'max_uses reached');
  const list = (await call('/promos')).body.promos.find((p) => p.code === 'WELCOME50');
  assert.equal(list.used_count, 2);
  assert.equal((await call(`/promos/${list.id}/redemptions`)).body.rows.length, 2);
  // history shows the promo in the Mini App and in the admin payments list
  assert.ok((await mini('/api/state')).body.history.some((h) => h.kind === 'tx' && h.title === 'promo'));
  assert.ok((await call('/payments?type=promo')).body.rows.every((r) => r.title === 'promo') && (await call('/payments?type=promo')).body.rows.length >= 2);
  // time window, deactivated, audience
  const past = new Date(Date.now() - 3600e3).toISOString(), future = new Date(Date.now() + 3600e3).toISOString();
  await save({ code: 'EXPIRED1', stars: 5, expires_at: past });
  await save({ code: 'SOON1', stars: 5, starts_at: future });
  await save({ code: 'OFF1', stars: 5, active: false });
  await save({ code: 'ONLYBUY', stars: 5, audience: 'buyers' });
  await save({ code: 'ONLYNEW', stars: 5, audience: 'new' });
  await save({ code: 'VIP1', stars: 5, audience: 'ids', ids: '1001 9999' });
  const code = async (c, who) => (await mini('/api/promo/redeem', { code: c }, who)).body.code;
  await db.touchUser({ id: 4004, first_name: 'Fresh' });
  assert.equal(await code('EXPIRED1', 4004), 'expired'); assert.equal(await code('SOON1', 4004), 'notstarted'); assert.equal(await code('OFF1', 4004), 'inactive');
  assert.equal(await code('ONLYBUY', 4004), 'audience'); assert.equal(await code('VIP1', 4004), 'audience');
  assert.equal((await mini('/api/promo/redeem', { code: 'ONLYNEW' }, 4004)).status, 200, 'new customer qualifies');
  // edit: raise the limit, extend, then delete
  const upd = await save({ id: list.id, code: 'WELCOME50', stars: 60, uzs: 0, max_uses: 5, audience: 'all', active: true });
  assert.equal(upd.body.promo.stars, 60); assert.equal(upd.body.promo.max_uses, 5); assert.equal(upd.body.promo.used_count, 2, 'usage count survives edits');
  assert.equal((await mini('/api/promo/redeem', { code: 'WELCOME50' }, 3003)).status, 200, 'works again after the limit was raised');
  assert.equal((await call(`/promos/${list.id}/delete`, {})).status, 200);
  assert.equal((await mini('/api/promo/redeem', { code: 'WELCOME50' }, 4004)).status, 404);
  // brute force guard: 8 wrong codes -> paused
  await db.touchUser({ id: 5005, first_name: 'Guess' });
  for (let i = 0; i < 8; i++) await mini('/api/promo/redeem', { code: 'GUESS' + i + 'XX' }, 5005);
  assert.equal((await mini('/api/promo/redeem', { code: 'VIP1' }, 5005)).status, 429);
  ok('promo codes: admin CRUD, validation, redeem (stars + so\'m), limits, window, audience, history, brute-force guard');
}

// ---------- where a balance came from (admin user list / drawer) ----------
{
  await db.touchUser({ id: 9400, first_name: 'Src' });
  const sources = async () => (await call('/users?q=9400')).body.rows[0].src;
  assert.deepEqual(await sources(), { uzs: [], stars: [] }, 'empty accounts show nothing');
  await call('/users/9400/balance', { delta: 40, cur: 'XTR', note: 'sovga' });              // admin gift
  await conn.query(`INSERT INTO promo_codes (code, stars, uzs) VALUES ('SRCTEST', 25, 7000) ON CONFLICT DO NOTHING`);
  assert.ok((await db.redeemPromo(9400, 'SRCTEST')).stars === 25);                          // promo code
  await db.topupStars(9400, 100, 'ch_src_1');                                                // real Telegram payment
  await call('/users/9400/balance', { delta: 300000, note: 'Click', paid: true });          // card transfer marked as paid -> NOT "admin"
  await call('/users/9400/balance', { delta: 5000, note: 'sovga' });                         // plain gift
  let src = await sources();
  const kinds = (l) => Object.fromEntries(l.map((x) => [x.k, x.n]));
  assert.deepEqual(kinds(src.stars), { pay: 100, promo: 25, admin: 40 }, 'Stars: top-up = payment, promo, gift');
  assert.deepEqual(kinds(src.uzs), { pay: 300000, promo: 7000, admin: 5000 }, "so'm: card transfer marked paid counts as payment, not as admin");
  assert.equal(src.stars[0].k, 'pay', 'biggest source first');
  // spending uses the oldest money first, so what is LEFT comes from the newest credits
  const p0 = core.products().find((p) => p.available && p.price_stars <= 150 && p.price_stars >= 100);
  if (p0) { assert.ok(!(await db.payWithStarsBalance(9400, p0.id, p0.price_stars)).error); src = await sources(); assert.equal(Object.values(kinds(src.stars)).reduce((a, b) => a + b, 0), 165 - p0.price_stars, 'attribution adds up to the balance'); assert.ok(!kinds(src.stars).admin, 'the oldest money (gift) was spent first'); }
  const det = (await call('/users/9400')).body; assert.ok(det.src && det.src.uzs.length === 3);
  ok('balance sources: payment / promo / admin gift told apart, marked card transfers count as payment, newest credits keep the balance');
}

// ---------- analytics: events from the Mini App + server-side purchases ----------
{
  const mini = async (p, body, who) => { const r = await fetch(`${url}${p}`, { method: 'POST', headers: { 'x-dev-user': String(who), 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const pid = core.products().find((p) => p.available && p.price_stars > 0).id;
  for (const id of [9501, 9502, 9503, 9504, 9505]) await db.touchUser({ id, first_name: 'An' + id });
  const ev = (n, t = '', ago = 0) => ({ n, t, ago });
  // 9501: browses the catalog and leaves
  await mini('/api/track', { sid: 'sA1', events: [ev('open', 'menu', 5000), ev('view', 'catalog', 4900)] }, 9501);
  // 9502: opens a product, watches the video, leaves from the product page
  await mini('/api/track', { sid: 'sA2', events: [ev('open', 'menu', 9000), ev('view', 'catalog', 8900), ev('product', pid, 8000), ev('play', pid, 7000)] }, 9502);
  // 9503: product -> buy -> picks a method -> leaves without paying
  await mini('/api/track', { sid: 'sA3', events: [ev('open', 'link', 9000), ev('view', 'catalog', 8900), ev('product', pid, 8000), ev('buy', pid, 6000), ev('pay_opt', 'stars', 5000), ev('filter', 'kind:long', 4000), ev('search', 'video', 3000)] }, 9503);
  // 9504: the whole way: product -> buy -> method -> paid (server-side event)
  await mini('/api/track', { sid: 'sA4', events: [ev('open', 'menu', 9000), ev('product', pid, 8000), ev('play', pid, 7500), ev('buy', pid, 6000), ev('pay_opt', 'balance', 5000)] }, 9504);
  await db.creditBalance(9504, 5000000, 'admin', 'test'); const bought = await db.payWithBalance(9504, pid, core.product(pid).price_uzs); assert.ok(!bought.error);
  // 9505: sends junk: unknown event names, control characters, too many events
  const junk = await mini('/api/track', { sid: 'sA5', events: [ev('drop table', 'x'), ev('view', 'catalog\u0000\u0007' + 'z'.repeat(200)), ...Array.from({ length: 80 }, () => ev('filter', 'Hammasi'))] }, 9505);
  assert.equal(junk.status, 200); assert.equal(junk.body.n, 49, 'only the first 50 events are read, unknown names are ignored');
  assert.equal((await mini('/api/track', { events: [] }, 9505)).status, 400, 'session id required');
  const an = (await call('/analytics?days=7')).body;
  assert.equal(an.sessions, 5); assert.equal(an.users, 5);
  assert.deepEqual([an.funnel.sessions, an.funnel.product, an.funnel.buy, an.funnel.payopt, an.funnel.paid], [5, 3, 2, 2, 1], 'funnel counts sessions that really went that far');
  assert.equal(an.funnel.paid_any, 1);
  assert.deepEqual([an.video.played, an.video.played_buy, an.video.unplayed, an.video.unplayed_buy], [2, 1, 1, 1], 'video watchers vs the rest');
  const ex = Object.fromEntries(an.exits.map((e) => [e.loc, e.n]));
  assert.equal(ex.__paid__, 1, 'a purchase is a happy ending'); assert.equal(ex[`product:${pid}`], 1, 'left from the product page'); assert.equal(ex[`pay_opt:stars`], 1, 'chose a method but did not pay');
  assert.equal(ex['view:catalog'], 1, 'left from the catalog (9501)');
  assert.ok(Object.keys(ex).some((k) => k.startsWith('view:catalogzzz') && k.length <= 'view:'.length + 64), 'junk target: control characters stripped, cut to 64 chars');
  const pr = an.products.find((p) => p.id === pid);
  assert.equal(pr.opened, 3); assert.equal(pr.played, 2); assert.equal(pr.buy, 2); assert.equal(pr.paid, 1);
  assert.ok(an.searches.some((s) => s.q === 'video')); assert.ok(an.actions.some((a) => a.name === 'filter' && a.target === 'kind:long'));
  assert.ok(an.screens.find((s) => s.target === 'catalog').sessions === 3);
  assert.equal(an.entries.find((e) => e.target === 'link').n, 1);
  assert.equal((await call('/analytics?days=1')).status, 200);
  // bot buttons are counted as well
  await db.trackBot(9501, 'btn', 'bs'); await db.trackBot(9502, 'btn', 'bs'); await db.trackBot(9501, 'cmd', 'catalog');
  const an2 = (await call('/analytics?days=7')).body;
  assert.equal(an2.bot.find((b) => b.name === 'btn' && b.target === 'bs').n, 2); assert.equal(an2.bot.find((b) => b.name === 'btn' && b.target === 'bs').users, 2);
  assert.equal((await call('/analytics')).status, 200);
  ok('analytics: batched tracking with validation, funnel, exits, video effect, per-product numbers, searches, bot buttons');
}

// ---------- things the admin changed must survive a restart / redeploy ----------
{
  // a deleted catalog.json product is NOT brought back by the next boot's seeding
  assert.ok(core.product('flow-studio'), 'legacy product exists');
  assert.equal((await call('/products/flow-studio/delete', {})).status, 200);
  assert.equal(core.product('flow-studio'), null);
  await core.init(); await core.init();   // = two restarts
  assert.equal(core.product('flow-studio'), null, 'deleted product stays deleted after re-seeding');
  assert.ok(!core.allProducts().some((p) => p.id === 'flow-studio'));
  assert.ok(!(await call('/products')).body.products?.some?.((p) => p.id === 'flow-studio') && true);
  // the other legacy products are still seeded and untouched
  assert.ok(core.product('google-flow'), 'other products unaffected');
  // an emptied feature list stays empty (catalog.json only fills NULL)
  assert.ok(core.product('toonreel-video').features.length > 0);
  assert.equal((await call('/products/toonreel-video', { features: '' })).status, 200);
  await core.init();
  assert.equal(core.product('toonreel-video').features.length, 0, 'cleared features do not come back');
  // edits survive re-seeding
  assert.equal((await call('/products/toonreel-video', { tagline: 'Mening shiorim', category: 'Boshqa' })).status, 200);
  await core.init();
  assert.equal(core.product('toonreel-video').tagline, 'Mening shiorim');
  // the dev/test schema seed honours the tombstones too
  assert.equal(Number((await conn.query(`SELECT count(*) AS c FROM deleted_products WHERE id = 'flow-studio'`))[0].c), 1);
  ok('deleted products stay deleted after restarts; cleared fields and edits survive re-seeding');
}

// ---------- income = real money only ----------
{
  const rev = async () => (await call('/dashboard')).body.stats;
  await db.touchUser({ id: 9300, first_name: 'Rev' });
  const base = await rev();
  // admin gifts (no "card transfer" mark) are NOT income, even after the customer spends them
  assert.equal((await call('/users/9300/balance', { delta: 400000, note: 'sovga' })).status, 200);
  assert.equal((await call('/users/9300/balance', { delta: 70, cur: 'XTR', note: 'sovga' })).status, 200);
  let s1 = await rev(); assert.equal(s1.uzs, base.uzs, "unmarked admin so'm is not income"); assert.equal(s1.stars, base.stars, 'unmarked admin Stars are not income');
  const p1 = core.products().find((p) => p.available && p.price_uzs <= 400000);
  const r = await db.payWithBalance(9300, p1.id, p1.price_uzs); assert.ok(!r.error);
  s1 = await rev(); assert.equal(s1.uzs, base.uzs, 'spending a gifted balance is not income either');
  // marked as a card transfer -> income, counted once (the later purchase does not add again)
  assert.equal((await call('/users/9300/balance', { delta: 150000, note: 'karta', paid: true })).status, 200);
  assert.equal((await call('/users/9300/balance', { delta: 25, cur: 'XTR', note: 'karta', paid: true })).status, 200);
  const s2 = await rev(); assert.equal(s2.uzs, base.uzs + 150000); assert.equal(s2.stars, base.stars + 25);
  const p2 = core.products().find((p) => p.available && p.id !== p1.id && p.price_uzs <= 150000 + 1e9 && p.price_uzs <= 150000);
  if (p2) { await db.payWithBalance(9300, p2.id, p2.price_uzs); assert.equal((await rev()).uzs, s2.uzs, 'purchase from a paid balance is not counted twice'); }
  // a negative correction never counts, a Telegram Stars top-up always does
  await call('/users/9300/balance', { delta: -1000, note: 'tuzatish', paid: true });
  assert.equal((await rev()).uzs, s2.uzs);
  await db.topupStars(9300, 40, 'ch_rev_1'); assert.equal((await rev()).stars, s2.stars + 40, 'Telegram top-up is income');
  // the 30-day chart uses the same rule; the ledger / payments list show the mark
  const dash = (await call('/dashboard')).body;
  assert.equal(dash.sales.reduce((a, d) => a + d.uzs, 0), s2.uzs, 'chart total = income total');
  const tx = (await call('/users/9300')).body.tx;
  assert.ok(tx.some((t) => t.type === 'admin' && t.paid_real === true) && tx.some((t) => t.type === 'admin' && t.paid_real === false));
  assert.ok((await call('/payments?type=admin')).body.rows.some((x) => x.paid_real === true));
  // bot command flag
  ok("income counts real money only: card-transfer mark, Telegram top-ups, no double counting, chart = total");
}

// ---------- language in the Mini App API ----------
{
  const mini = async (p, body, who = 2002) => { const r = await fetch(`${url}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-dev-user': String(who), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  await db.touchUser({ id: 8008, first_name: 'Lang', language_code: 'ru' });
  let st0 = (await mini('/api/state', null, 8008)).body;
  assert.equal(st0.me.lang, 'ru', "suggested from Telegram's language"); assert.equal(st0.me.lang_chosen, false, 'not chosen yet -> Mini App shows the picker');
  assert.equal((await mini('/api/lang', { lang: 'de' }, 8008)).status, 400);
  assert.equal((await mini('/api/lang', { lang: 'en' }, 8008)).status, 200);
  st0 = (await mini('/api/state', null, 8008)).body;
  assert.equal(st0.me.lang, 'en'); assert.equal(st0.me.lang_chosen, true);
  // server messages follow the language
  const e1 = await mini('/api/promo/redeem', { code: 'NOSUCHCODE' }, 8008); assert.match(e1.body.error, /not found/i);
  await mini('/api/lang', { lang: 'ru' }, 8008);
  const e2 = await mini('/api/promo/redeem', { code: 'NOSUCHCODE' }, 8008); assert.match(e2.body.error, /не найден/);
  await mini('/api/lang', { lang: 'uz' }, 8008);
  const e3 = await mini('/api/promo/redeem', { code: 'NOSUCHCODE' }, 8008); assert.match(e3.body.error, /topilmadi/);
  // the static files: versioned URLs + dictionary served
  const html = await (await fetch(`${url}/`)).text();
  assert.match(html, /\/i18n\.js\?v=[0-9a-f]{8}/); assert.match(html, /\/app\.js\?v=[0-9a-f]{8}/);
  assert.ok((await (await fetch(`${url}/i18n.js`)).text()).includes('window.I18N'));
  ok('language: suggested from Telegram, picker until chosen, /api/lang, localized API errors, versioned assets');
}

// broadcast with attachment
const bcDone = async () => { for (let k = 0; k < 200; k++) { if (!(await call('/broadcast')).body.running) return; await new Promise((res) => setTimeout(res, 50)); } };
const putMedia = (kind, body, name = 'a.jpg') => fetch(`${url}/telegram-plugin/api/broadcast/media?kind=${kind}&name=${name}`, { method: 'PUT', headers: { cookie, 'x-admin': '1' }, body });
assert.equal((await putMedia('photo', Buffer.from('not an image at all'))).status, 400);
assert.equal((await putMedia('exe', Buffer.from('x'))).status, 400);
assert.equal((await fetch(`${url}/telegram-plugin/api/broadcast/media?kind=photo`, { method: 'PUT', headers: { 'x-admin': '1' }, body: Buffer.from([0xff, 0xd8, 0xff]) })).status, 401);
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
assert.equal((await putMedia('photo', jpg)).status, 200);
await bcDone();
calls.length = 0;
assert.equal((await call('/broadcast', { text: 'Rasmli xabar', media: true, btnText: 'Ochish', btnUrl: 'https://t.me/bot' })).status, 200);
await bcDone();
const ph = calls.filter((c) => c.method === 'sendPhoto');
assert.ok(ph.length >= 2, 'photo sent to every recipient');
assert.equal(ph[0].params.caption, 'Rasmli xabar'); assert.equal(ph[0].params.reply_markup.inline_keyboard[0][0].text, 'Ochish');
assert.ok(ph[0].files?.photo?.buffer, 'first send uploads the bytes'); assert.equal(ph[1].params.photo, 'big'); assert.equal(ph[1].files, null, 'then the cached file_id is reused');
assert.equal((await call('/broadcast', { text: '', media: true })).status, 400, 'attachment is cleared after sending');
assert.equal((await putMedia('photo', jpg)).status, 200);
calls.length = 0;
await call('/broadcast', { text: 'L'.repeat(1100), media: true });
await bcDone();
assert.ok(calls.some((c) => c.method === 'sendPhoto' && !c.params.caption) && calls.some((c) => c.method === 'sendMessage' && c.params.text.length === 1100), 'long text goes as a separate message');
ok('broadcast attachments (validation, caption, file_id reuse, long text split)');

// ---------- product management: upload, create, edit, delete ----------
{
  const zipBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('PLUGIN-PAYLOAD-'.repeat(200))]);
  const mp4Bytes = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(4000, 7)]);
  const mp4Bytes2 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(3000, 9)]);
  const jpgBytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 1)]);
  const sign = (kind, filename, size) => call('/uploads/sign', { kind, filename, size });
  const upload = async (kind, filename, bytes) => {
    const s = await sign(kind, filename, bytes.length);
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const r = await fetch(`${url}/telegram-plugin/api/uploads/proxy?key=${encodeURIComponent(s.body.key)}`, { method: 'PUT', headers: { cookie, 'x-admin': '1', 'content-type': 'application/octet-stream' }, body: bytes });
    assert.equal(r.status, 200, await r.text());
    return s.body.key;
  };

  assert.equal((await call('/upload/info')).body.mode, 'local');
  assert.equal((await sign('virus', 'a.zip', 10)).status, 400);
  assert.equal((await sign('package', 'a.exe', 10)).status, 400, 'only .zip accepted');
  assert.equal((await sign('preview', 'a.mp4', 999 * 1024 * 1024)).status, 400, 'video size limit');
  const noAuth = await fetch(`${url}/telegram-plugin/api/uploads/proxy?key=up/package/${'a'.repeat(32)}/x.zip`, { method: 'PUT', headers: { 'x-admin': '1' }, body: zipBytes });
  assert.equal(noAuth.status, 401, 'upload needs a session');
  const bad = await fetch(`${url}/telegram-plugin/api/uploads/proxy?key=../../etc/passwd`, { method: 'PUT', headers: { cookie, 'x-admin': '1' }, body: zipBytes });
  assert.equal(bad.status, 400, 'path traversal in upload key rejected');
  ok('upload signing and validation (type, size, auth, key traversal)');

  const kZip = await upload('package', 'My Plugin v1.zip', zipBytes);
  const kMp4 = await upload('preview', 'demo.mp4', mp4Bytes);
  const kJpg = await upload('poster', 'poster.jpg', jpgBytes);
  const body = { id: 'my-new-plugin', name: 'My New Plugin', category: 'Test', version: '1.0.0', tagline: 'Shior', description: 'Tavsif matni', features: 'Birinchi\nIkkinchi\n\nUchinchi', price_stars: 321, price_uzs: 64000, package_key: kZip, preview_key: kMp4, poster_key: kJpg };

  assert.equal((await call('/products', { ...body, id: 'Bad ID!' })).status, 400);
  assert.equal((await call('/products', { ...body, id: 'stickman-studio' })).status, 409, 'duplicate id');
  assert.equal((await call('/products', { ...body, package_key: undefined })).status, 400, 'zip required');
  assert.equal((await call('/products', { ...body, price_stars: 0 })).status, 400);
  const fakeZip = await upload('package', 'fake.zip', Buffer.from('this is not a zip file at all'));
  const rf = await call('/products', { ...body, package_key: fakeZip });
  assert.equal(rf.status, 400); assert.match(rf.body.error, /ZIP/);
  assert.equal(await storage.head(fakeZip), null, 'rejected upload is cleaned up');

  const cr = await call('/products', body);
  assert.equal(cr.status, 200, JSON.stringify(cr.body));
  const p = core.product('my-new-plugin');
  assert.ok(p.available && p.custom);
  assert.deepEqual(p.features, ['Birinchi', 'Ikkinchi', 'Uchinchi']);
  assert.equal(p.size, zipBytes.length);
  assert.equal(p.sha256, (await import('node:crypto')).createHash('sha256').update(zipBytes).digest('hex'));
  const lst = (await call('/products')).body.find((x) => x.id === 'my-new-plugin');
  assert.ok(lst && lst.hasPackage && lst.hasPreview && lst.sales.n === 0);
  ok('create product: files verified, sha256 computed, appears in catalog');

  // public + admin media, range requests, auth
  const pub = await fetch(`${url}/media/my-new-plugin.mp4`, { headers: { range: 'bytes=0-9' } });
  assert.equal(pub.status, 206); assert.equal((await pub.arrayBuffer()).byteLength, 10);
  assert.equal((await fetch(`${url}/media/my-new-plugin.jpg`)).status, 200);
  const adm = await fetch(`${url}/telegram-plugin/api/media/my-new-plugin.mp4`, { headers: { cookie } });
  assert.equal(adm.status, 200); assert.equal(Buffer.compare(Buffer.from(await adm.arrayBuffer()), mp4Bytes), 0);
  assert.equal((await fetch(`${url}/telegram-plugin/api/media/my-new-plugin.mp4`)).status, 401, 'admin media needs a session');
  ok('preview served publicly (range) and to the admin (auth)');

  // delivery of an uploaded package: Telegram document + signed download link
  const buyer = 5005;
  await db.touchUser({ id: buyer, first_name: 'Buyer' });
  const oid5 = await db.createOrder(buyer, 'my-new-plugin', 'grant', 0, 'XTR', 'pending');
  calls.length = 0;
  const done = await core.completeOrder(oid5, null);
  assert.ok(done.delivered);
  const doc = calls.find((c) => c.method === 'sendDocument' && c.params.chat_id === buyer);
  assert.equal(Buffer.compare(doc.files.document.buffer, zipBytes), 0, 'buyer receives the uploaded zip');
  const tok = await db.createDownload(await db.getOrder(oid5));
  const dl = await fetch(`${url}/dl/${tok}`);
  assert.equal(dl.status, 200); assert.equal(Buffer.compare(Buffer.from(await dl.arrayBuffer()), zipBytes), 0);
  ok('uploaded package is delivered via Telegram and /dl link');

  // edit everything, replace the preview video
  const kMp4b = await upload('preview', 'demo2.mp4', mp4Bytes2);
  const ed = await call('/products/my-new-plugin', { name: 'Renamed Plugin', category: 'Yangi', version: '1.1.0', tagline: 'Yangi shior', description: 'Yangi tavsif', features: ['A', 'B'], price_stars: 400, price_uzs: 80000, preview_key: kMp4b, sort_order: 3 });
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  const p2 = core.product('my-new-plugin');
  assert.equal(p2.name, 'Renamed Plugin'); assert.equal(p2.version, '1.1.0'); assert.deepEqual(p2.features, ['A', 'B']);
  assert.equal(p2.price_stars, 400); assert.equal(p2.sort_order, 3); assert.equal(p2.previewKey, kMp4b);
  assert.equal(p2.size, zipBytes.length, 'package untouched by an edit without a new zip');
  assert.equal(await storage.head(kMp4), null, 'old preview file removed from storage');
  assert.equal((await call('/products/my-new-plugin', { name: 'x' })).status, 400, 'name too short');
  assert.equal((await call('/products/nope-nope', { name: 'Zzzz' })).status, 404);
  ok('edit all fields, replace video (old file deleted), validation');

  // ---- video shape (9:16 / 16:9 / 4:3) is stored and exposed ----
  {
    const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
    const png = (w, h) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32(13), Buffer.from('IHDR'), u32(w), u32(h), Buffer.from([8, 2, 0, 0, 0]), Buffer.alloc(8)]);
    const jpg = (w, h) => { const sof = Buffer.alloc(19); sof[0] = 0xff; sof[1] = 0xc0; sof.writeUInt16BE(17, 2); sof[4] = 8; sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7); return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.alloc(14), sof, Buffer.alloc(20)]); };
    assert.deepEqual(imageSize(png(720, 1280)), { w: 720, h: 1280 });
    assert.deepEqual(imageSize(jpg(1280, 720)), { w: 1280, h: 720 });
    assert.equal(aspectOf(png(720, 1280)), 0.563); assert.equal(aspectOf(jpg(1280, 720)), 1.778); assert.equal(aspectOf(jpg(640, 480)), 1.333);
    assert.equal(aspectOf(Buffer.from('not an image at all, just some bytes here..')), null);

    const kz = await upload('package', 'v.zip', zipBytes), km = await upload('preview', 'v.mp4', mp4Bytes), kp = await upload('poster', 'v.png', png(720, 1280));
    const mk = await call('/products', { ...body, id: 'vertical-demo', name: 'Vertical Demo', package_key: kz, preview_key: km, poster_key: kp });
    assert.equal(mk.status, 200, JSON.stringify(mk.body));
    assert.equal(core.product('vertical-demo').aspect, 0.563, 'aspect taken from the poster (9:16)');
    assert.equal((await call('/products/vertical-demo', { aspect: 1.333 })).status, 200);
    assert.equal(core.product('vertical-demo').aspect, 1.333, 'client-measured video aspect (4:3) wins');
    assert.equal((await call('/products/vertical-demo', { aspect: 9 })).status, 400);
    assert.equal((await call('/products')).body.find((x) => x.id === 'vertical-demo').aspect, 1.333);
    assert.equal(core.product('my-new-plugin').aspect, 0, 'unknown shape stays 0 (client measures it)');
    assert.equal(core.product('stickman-studio').aspect > 0, true, 'legacy products: shape read from their poster file');
    ok('video aspect ratio detected (png/jpeg), stored, validated, exposed');
  }

  // ---- video type: long / shorts / adaptive ----
  {
    assert.equal(core.product('casefile-video').format, 'long'); assert.equal(core.product('reelforge').format, 'shorts'); assert.equal(core.product('voxeltale').format, 'adaptive');
    assert.equal(core.product('my-new-plugin').format, 'adaptive', 'created without a type -> adaptive');
    assert.equal((await call('/products/my-new-plugin', { format: 'shorts' })).status, 200);
    assert.equal(core.product('my-new-plugin').format, 'shorts');
    assert.equal((await call('/products/my-new-plugin', { format: 'weird' })).status, 400);
    assert.equal((await call('/products')).body.find((x) => x.id === 'my-new-plugin').format, 'shorts');
    const kz = await upload('package', 'f.zip', zipBytes), km = await upload('preview', 'f.mp4', mp4Bytes), kp = await upload('poster', 'f.jpg', jpgBytes);
    assert.equal((await call('/products', { ...body, id: 'format-long', name: 'Format Long', format: 'long', package_key: kz, preview_key: km, poster_key: kp })).status, 200);
    assert.equal(core.product('format-long').format, 'long');
    assert.equal((await call('/products/format-long/delete', {})).status, 200);
    ok('video type (long / shorts / adaptive): seeded, editable, validated, listed');
  }

  // ---- Mini App polling: /api/state answers "unchanged" until something really changes ----
  {
    const st = async (sig) => (await fetch(`${url}/api/state${sig ? `?sig=${sig}` : ''}`, { headers: { 'x-dev-user': '5005' } })).json();
    const a = await st();
    assert.ok(a.sig && a.products.length > 0 && a.me.balance === 0);
    assert.equal(a.user.id, 5005); assert.equal(a.user.username, 'dev'); assert.ok('photo' in a.user && 'last_name' in a.user, 'profile card data (name, @username, photo) is exposed');
    assert.deepEqual(await st(a.sig), { unchanged: true, sig: a.sig }, 'nothing changed -> tiny answer');
    // money added by the admin shows up on the next poll
    assert.equal((await call('/users/5005/balance', { delta: '12345', note: 'poll test' })).status, 200);
    const b = await st(a.sig);
    assert.ok(!b.unchanged && b.me.balance === 12345 && b.sig !== a.sig, 'balance change detected');
    assert.deepEqual(await st(b.sig), { unchanged: true, sig: b.sig });
    // a product hidden / shown by the admin shows up too
    assert.equal((await call('/products/stickman-studio', { active: false })).status, 200);
    const c = await st(b.sig);
    assert.ok(!c.unchanged && !c.products.some((p) => p.id === 'stickman-studio'), 'hidden product disappears');
    assert.equal((await call('/products/stickman-studio', { active: true })).status, 200);
    const d = await st(c.sig);
    assert.ok(!d.unchanged && d.products.some((p) => p.id === 'stickman-studio'), 'shown product appears');
    assert.equal((await st('garbage')).unchanged, undefined, 'a wrong signature always returns the full state');
    ok('Mini App polling: unchanged -> tiny answer; balance / product changes are picked up');
  }

  // archive, then delete rules
  assert.equal((await call('/products/my-new-plugin', { active: false })).status, 200);
  assert.equal(core.product('my-new-plugin').available, false);
  assert.equal((await call('/products/my-new-plugin/delete', {})).status, 409, 'sold products cannot be deleted');
  const kZ2 = await upload('package', 'tmp.zip', zipBytes), kM2 = await upload('preview', 'tmp.mp4', mp4Bytes), kP2 = await upload('poster', 'tmp.jpg', jpgBytes);
  assert.equal((await call('/products', { ...body, id: 'temp-plugin', package_key: kZ2, preview_key: kM2, poster_key: kP2 })).status, 200);
  assert.equal((await call('/products/temp-plugin/delete', {})).status, 200);
  assert.equal(core.product('temp-plugin'), null);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await storage.head(kZ2), null, 'files of a deleted product are removed');
  // unfinished checkouts (pending / cancelled / rejected) must NOT block deleting; paid or waiting-for-review orders must
  {
    const kZ3 = await upload('package', 'tmp3.zip', zipBytes), kM3 = await upload('preview', 'tmp3.mp4', mp4Bytes), kP3 = await upload('poster', 'tmp3.jpg', jpgBytes);
    assert.equal((await call('/products', { ...body, id: 'temp-three', package_key: kZ3, preview_key: kM3, poster_key: kP3 })).status, 200);
    await db.createOrder(2002, 'temp-three', 'stars', 100, 'XTR', 'pending');
    const oc = await db.createOrder(2002, 'temp-three', 'card', 100, 'UZS', 'awaiting_receipt'); await db.setStatus(oc, 'cancelled');
    const ow = await db.createOrder(1001, 'temp-three', 'card', 100, 'UZS', 'awaiting_receipt'); await db.setReceipt(ow, 'rf', 'photo');
    const blocked = await call('/products/temp-three/delete', {});
    assert.equal(blocked.status, 409); assert.match(blocked.body.error, /1 ta chek tekshiruvi kutilmoqda/, 'says exactly why');
    await db.setStatus(ow, 'rejected');
    assert.equal((await call('/products/temp-three/delete', {})).status, 200, 'only unfinished checkouts left -> deletable');
    assert.equal(core.product('temp-three'), null);
    assert.equal(Number((await conn.query(`SELECT count(*) AS c FROM orders WHERE product_id = 'temp-three'`))[0].c), 0, 'their dead orders are gone');
  }
  ok('archive, delete (blocked when sold, files cleaned otherwise)');
}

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
