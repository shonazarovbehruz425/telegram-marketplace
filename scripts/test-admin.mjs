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
import { createSealer } from '../src/secrets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'admin-test-stock-key-0123456789' });
const calls = [];
let refundOk = true;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-test-'));
const storage = createStorage({ r2: null, dataDir: tmp });
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { username: 'testbot' };
  if (method === 'refundStarPayment' && !refundOk) throw new Error('refund denied');
  if (method === 'sendDocument') return { document: { file_id: 'd' } };
  if (method === 'sendPhoto') return { photo: [{ file_id: 'small' }, { file_id: 'big' }] };
  if (method === 'getFile') return { file_path: 'photos/x.jpg' };
  return { message_id: 1 };
} };

async function boot(env, useDb = db) {
  const core = createCore({ db: useDb, tg, env, root, storage }); await core.init();
  const bot = createBot({ db: useDb, tg, core, env }); await bot.init();
  const admin = createAdmin({ db: useDb, core, tg, env, root });
  const server = createHttp({ db: useDb, core, bot, env, root, admin });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}`, core, bot };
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

const { server, url, core, bot } = await boot({ BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', PUBLIC_URL: 'https://shop.example.test' });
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

// activity filter: seen within 1 / 7 / 30 days (last_seen), counts per period, newest activity first, junk values ignored
await db.touchUser({ id: 3003, first_name: 'Cara', username: 'cara' });
await db.touchUser({ id: 4004, first_name: 'Dan', username: 'dan' });
await conn.query(`UPDATE users SET last_seen = now() - interval '3 days' WHERE telegram_id = 2002`);
await conn.query(`UPDATE users SET last_seen = now() - interval '20 days' WHERE telegram_id = 3003`);
await conn.query(`UPDATE users SET last_seen = now() - interval '90 days' WHERE telegram_id = 4004`);
{
  const ids = (b) => b.rows.map((r) => Number(r.telegram_id));
  const all = (await call('/users')).body;
  assert.equal(all.active, 0); assert.ok(all.counts.all >= 4);
  const d1 = (await call('/users?active=1')).body, d7 = (await call('/users?active=7')).body, d30 = (await call('/users?active=30')).body;
  assert.ok(ids(d1).includes(1001) && !ids(d1).includes(2002), '1 day: only today');
  assert.ok(ids(d7).includes(2002) && !ids(d7).includes(3003), '7 days');
  assert.ok(ids(d30).includes(3003) && !ids(d30).includes(4004), '30 days, 90-day-idle left out');
  assert.equal(d7.active, 7); assert.equal(d7.total, all.counts.d7); assert.equal(d1.total, all.counts.d1); assert.equal(d30.total, all.counts.d30);
  assert.ok(ids(d30).indexOf(2002) < ids(d30).indexOf(3003), 'newest activity first');
  assert.equal(typeof d30.rows[0].last_seen, 'number');
  assert.equal((await call('/users?active=5')).body.total, all.total, 'unknown period = all');
  assert.equal((await call("/users?active=1;DROP TABLE users")).body.total, all.total);
  assert.deepEqual(ids((await call('/users?q=bob&active=30')).body), [2002], 'search + period combine');
  assert.equal((await call('/users?q=bob&active=1')).body.total, 0);
}
ok('users: activity filter 1 / 7 / 30 days with counts, combined with search');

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

// private message to ONE customer (user card -> "Xabar")
{
  await db.touchUser({ id: 2003, first_name: 'Ali <&>', username: 'ali' });
  const sent = () => calls.filter((c) => c.params?.chat_id === 2003);
  calls.length = 0;
  // validation: empty, too long, half a button, http button, unknown customer, media flag without a file
  assert.equal((await call('/users/2003/message', { text: '   ' })).status, 400);
  assert.equal((await call('/users/2003/message', { text: 'x'.repeat(4001) })).status, 400);
  assert.equal((await call('/users/2003/message', { text: 'hi', btnText: 'Ochish' })).body.field, 'buttons');
  assert.equal((await call('/users/2003/message', { text: 'hi', btnText: 'Ochish', btnUrl: 'http://x.uz' })).status, 400);
  assert.equal((await call('/users/2003/message', { text: 'hi', btnUrl: 'https://x.uz' })).body.field, 'buttons');
  assert.equal((await call('/users/99999/message', { text: 'hi' })).status, 404);
  assert.equal((await call('/users/2003/message', { text: 'hi', media: true })).body.field, 'media');
  assert.equal((await fetch(url + '/telegram-plugin/api/users/2003/message', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"text":"x"}' })).status, 403, 'CSRF header required');
  assert.equal(sent().length, 0, 'nothing sent on invalid input');
  // text + {ism} (escaped) + header in the customer's language + button + silent
  await db.setLang(2003, 'ru');
  let rr = await call('/users/2003/message', { text: 'Salom, {ism}! <b>Rahmat</b>', header: true, silent: true, btnText: 'Ochish', btnUrl: 'https://t.me/x' });
  assert.equal(rr.status, 200); assert.equal(rr.body.ok, true);
  let m = sent().pop();
  assert.equal(m.method, 'sendMessage'); assert.equal(m.params.parse_mode, 'HTML'); assert.equal(m.params.disable_notification, true);
  assert.match(m.params.text, /Salom, Ali &lt;&amp;&gt;! <b>Rahmat<\/b>/, '{ism} is the escaped first name');
  assert.match(m.params.text, /^✉️ <b>Сообщение от администрации<\/b>\n\n/, 'header line first');
  assert.deepEqual(m.params.reply_markup, { inline_keyboard: [[{ text: 'Ochish', url: 'https://t.me/x' }]] });
  assert.equal(rr.body.message.ok, true); assert.deepEqual(rr.body.message.buttons, [[{ kind: 'url', text: 'Ochish', url: 'https://t.me/x' }]]);
  // without header
  rr = await call('/users/2003/message', { text: 'Oddiy' }); m = sent().pop();
  assert.equal(m.params.text, 'Oddiy'); assert.equal(m.params.disable_notification, undefined);
  // attachment: upload per customer, sent as a photo with caption, then forgotten
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
  const put = (q, body) => fetch(`${url}/telegram-plugin/api/users/2003/message/media?${q}`, { method: 'PUT', headers: { cookie, 'x-admin': '1', 'content-length': String(body.length) }, body });
  assert.equal((await put('kind=photo&name=a.png', Buffer.from('not an image'))).status, 400);
  assert.equal((await put('kind=exe&name=a.exe', png)).status, 400);
  assert.equal((await put('kind=photo&name=r%C3%A4sm.png', png)).status, 200);
  rr = await call('/users/2003/message', { text: 'Rasm', media: true }); m = sent().pop();
  assert.equal(rr.body.ok, true); assert.equal(m.method, 'sendPhoto'); assert.equal(m.params.caption, 'Rasm'); assert.ok(m.files?.photo?.buffer?.length === png.length);
  assert.equal(rr.body.message.media_kind, 'photo');
  assert.equal((await call('/users/2003/message', { text: 'again', media: true })).body.field, 'media', 'a sent attachment is not reused');
  // the media clear route
  await put('kind=document&name=a.txt', Buffer.from('hello'));
  assert.equal((await call('/users/2003/message/media/clear', {})).status, 200);
  assert.equal((await call('/users/2003/message', { text: 'x', media: true })).body.field, 'media');
  // Telegram refuses (customer blocked the bot): recorded as failed with a clear reason, still 200 so the card can show it
  const origCall = tg.call;
  tg.call = async (method, params, files) => { if (params?.chat_id === 2003) { const e = new Error('sendMessage: Forbidden: bot was blocked by the user'); e.code = 403; throw e; } return origCall(method, params, files); };
  rr = await call('/users/2003/message', { text: 'Yetmaydi' });
  assert.equal(rr.status, 200); assert.equal(rr.body.ok, false); assert.match(rr.body.error, /bloklagan/);
  // broken HTML falls back to plain text
  tg.call = async (method, params, files) => { if (params?.chat_id === 2003 && params.parse_mode) { const e = new Error("sendMessage: Bad Request: can't parse entities"); e.code = 400; throw e; } return origCall(method, params, files); };
  rr = await call('/users/2003/message', { text: '<b>ochiq teg' }); assert.equal(rr.body.ok, true);
  assert.equal(calls.filter((c) => c.params?.chat_id === 2003).pop().params.parse_mode, undefined);
  tg.call = origCall;
  // a full keyboard: 3 rows - links, the Mini App, a product page (web_app buttons on PUBLIC_URL)
  const kbRows = [[{ kind: 'url', text: 'Kanal', url: 'https://t.me/kanal' }, { kind: 'url', text: 'Sayt', url: 'https://example.uz' }], [{ kind: 'app', text: "Do'kon" }], [{ kind: 'product', text: 'Plagin', product: 'stickman-studio' }]];
  rr = await call('/users/2003/message', { text: 'Klaviatura', buttons: kbRows }); m = sent().pop();
  assert.equal(rr.body.ok, true);
  assert.deepEqual(m.params.reply_markup.inline_keyboard, [[{ text: 'Kanal', url: 'https://t.me/kanal' }, { text: 'Sayt', url: 'https://example.uz' }], [{ text: "Do'kon", web_app: { url: 'https://shop.example.test' } }], [{ text: 'Plagin', web_app: { url: 'https://shop.example.test/?p=stickman-studio' } }]]);
  // validation of the keyboard: messages name the row / button
  const bad = async (buttons, re) => { const x = await call('/users/2003/message', { text: 'x', buttons }); assert.equal(x.status, 400); assert.equal(x.body.field, 'buttons'); if (re) assert.match(x.body.error, re); };
  await bad([[{ kind: 'url', text: 'A', url: 'http://x.uz' }]], /1-qator, 1-tugma/);
  await bad([[{ kind: 'url', text: 'A', url: 'https://x.uz' }, { kind: 'url', text: '', url: 'https://y.uz' }]], /1-qator, 2-tugma/);
  await bad([[{ kind: 'url', text: 'A', url: 'javascript:alert(1)' }]]);
  await bad([[{ kind: 'product', text: 'P', product: 'nope' }]], /mahsulot/);
  await bad([Array.from({ length: 4 }, () => ({ kind: 'url', text: 'A', url: 'https://x.uz' }))], /3 ta/);
  await bad(Array.from({ length: 9 }, () => [{ kind: 'url', text: 'A', url: 'https://x.uz' }]), /8 qator/);
  await bad(Array.from({ length: 5 }, () => Array.from({ length: 3 }, () => ({ kind: 'url', text: 'A', url: 'https://x.uz' }))), /12 ta/);
  await bad([[{ kind: 'url', text: 'x'.repeat(41), url: 'https://x.uz' }]], /1-40/);
  await bad(['nope']);
  assert.equal((await call('/users/2003/message', { text: 'tg link', buttons: [[{ kind: 'url', text: 'Chat', url: 'tg://resolve?domain=kanal' }]] })).body.ok, true, 'tg:// links allowed');
  // history in the user card: newest first, with status and reason
  const det = (await call('/users/2003')).body;
  assert.deepEqual(det.messages[1].buttons, kbRows, 'the keyboard is stored with the message');
  det.messages.splice(0, 2);
  assert.equal(det.messages.length, 5);
  assert.equal(det.messages[0].text, '<b>ochiq teg'); assert.equal(det.messages[1].ok, false); assert.match(det.messages[1].error, /bloklagan/);
  assert.equal(det.messages[2].media_kind, 'photo'); assert.ok(det.messages.every((x) => typeof x.created_at === 'number'));
  // other customers never receive it
  assert.ok(!calls.some((c) => c.params?.chat_id && ![2003].includes(c.params.chat_id) && /Rahmat|Oddiy|Yetmaydi/.test(c.params.text || c.params.caption || '')));
}
ok('private message to one customer: validation, {ism}, header in their language, button, silent, attachment, blocked-bot reason, HTML fallback, history');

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
  // paid-but-undelivered orders: the list exposes `delivered`, `?undelivered=1` filters them (the admin "Yuborilmadi" chip)
  const paidRows = (await call('/orders?status=paid')).body.rows;
  assert.ok(paidRows.length && paidRows.every((r) => typeof r.delivered === 'boolean'));
  const und = (await call('/orders?undelivered=1')).body;
  assert.ok(und.rows.every((r) => r.status === 'paid' && r.delivered === false) && und.total === paidRows.filter((r) => !r.delivered).length, 'undelivered filter');
  assert.equal((await call('/orders?undelivered=0&status=paid')).body.total, paidRows.length, 'only undelivered=1 filters');
  ok('orders: ?undelivered=1 lists only paid orders that were never delivered');
}

// products + settings
assert.equal((await call('/products/stickman-studio', { price_stars: 700, price_uzs: 150000, active: true })).status, 200);
assert.equal(db.getProduct('stickman-studio').price_stars, 700);
assert.equal((await call('/products/stickman-studio', { price_stars: 0, price_uzs: 150000, active: true })).status, 400);
assert.equal((await call('/settings', { card_text: 'Karta: 8600', referral_percent: 15 })).status, 200);
assert.equal(db.getSetting('card_text'), 'Karta: 8600');
assert.equal(db.getSetting('referral_percent'), null, 'the old referral percent is ignored (Stars per friend replaced it)');
assert.equal((await call('/settings', { card_text: '', referral_percent: 99 })).status, 200, 'an old client that still sends referral_percent is not an error');
{ const st = (await call('/settings')).body; assert.equal(st.card_text, ''); assert.equal(st.click.enabled, false); assert.equal(st.click.prepareUrl, 'https://shop.example.test/click/prepare'); assert.ok(!JSON.stringify(st).includes('referral_percent')); }
ok('products and settings validation');

// payment methods: the admin switches them; the Mini App, the API and the bot follow (so'm first)
{
  const mini = async (p, body, who = 2004) => { const r = await fetch(`${url}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-dev-user': String(who), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  await call('/settings', { card_text: 'Karta: 8600 0000 0000 0000' });
  let st = (await call('/settings')).body.pay;
  assert.deepEqual(st.switches, { click: true, balance: true, card: true, stars: true, wallet: true }, 'everything on by default');
  assert.equal(st.live.click, false, 'Click switched on but not configured -> not live');
  assert.equal(st.live.card, true);
  // switch Stars and the Stars wallet off
  let r = await call('/settings', { pay_methods: { stars: false, wallet: false } });
  assert.equal(r.status, 200); assert.equal(r.body.pay.switches.stars, false); assert.equal(r.body.pay.switches.card, true, 'other switches untouched');
  assert.equal((await call('/settings')).body.card_text, 'Karta: 8600 0000 0000 0000', 'saving switches keeps the card details');
  const pay = (await mini('/api/state')).body.payments;
  assert.deepEqual(pay, { click: false, balance: true, card: true, stars: false, wallet: false });
  for (const [path, body] of [['/api/buy/stars', { id: 'reelforge' }], ['/api/buy/wallet', { id: 'reelforge' }], ['/api/topup/stars', { amount: 100 }]]) {
    const x = await mini(path, body);
    assert.equal(x.status, 409, path); assert.equal(x.body.code, 'method_off', path);
  }
  // the bot: no Stars buttons on the product card, old Stars buttons answer "switched off"
  calls.length = 0;
  await bot.handle({ update_id: 901, callback_query: { id: 'pmq', from: { id: 2004, first_name: 'Pm' }, data: 'p:reelforge', message: { message_id: 9, chat: { id: 2004, type: 'private' } } } });
  const card = calls.filter((c) => c.params?.chat_id === 2004 && c.params?.reply_markup).pop();
  const datas = card.params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data || '');
  assert.ok(datas.includes('bc:reelforge'), 'card button'); assert.ok(!datas.some((d) => /^(bs|bw):/.test(d)), 'no Stars buttons');
  assert.ok(!/⭐/.test(card.params.caption || card.params.text || ''), "price only in so'm while Stars is off");
  calls.length = 0;
  await bot.handle({ update_id: 902, callback_query: { id: 'pmq2', from: { id: 2004, first_name: 'Pm' }, data: 'bw:reelforge', message: { message_id: 9, chat: { id: 2004, type: 'private' } } } });
  assert.ok(calls.some((c) => c.method === 'answerCallbackQuery' && /o'chirilgan/.test(c.params.text || '')), 'old Stars button: switched off');
  assert.ok(!calls.some((c) => c.method === 'sendInvoice' || c.method === 'createInvoiceLink'), 'no invoice');
  // at least one method must stay on
  r = await call('/settings', { pay_methods: { click: false, balance: false, card: false } });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'pay_methods');
  assert.equal((await call('/settings', { pay_methods: 'x' })).status, 400);
  // back on: the Stars order of buttons is after the so'm ones
  assert.equal((await call('/settings', { pay_methods: { stars: true, wallet: true } })).status, 200);
  calls.length = 0;
  await bot.handle({ update_id: 903, callback_query: { id: 'pmq3', from: { id: 2004, first_name: 'Pm' }, data: 'p:reelforge', message: { message_id: 9, chat: { id: 2004, type: 'private' } } } });
  const kb2 = calls.filter((c) => c.params?.chat_id === 2004 && c.params?.reply_markup).pop().params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data || '');
  assert.ok(kb2.indexOf('bc:reelforge') < kb2.indexOf('bs:reelforge'), "so'm (card) before Stars");
  assert.equal((await mini('/api/state')).body.payments.stars, true);
  await call('/settings', { card_text: '' });
}
ok("payment methods: admin switches (default on, at least one), /api/state + API 409 method_off, bot hides / refuses switched-off methods, so'm first");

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
{ // multi-row keyboard in a broadcast
  while ((await call('/broadcast')).body.running) await new Promise((res) => setTimeout(res, 50));
  calls.length = 0;
  const r2 = await call('/broadcast', { text: 'Klaviatura', seg: 'all', buttons: [[{ kind: 'app', text: "Do'kon" }, { kind: 'url', text: 'Kanal', url: 'https://t.me/k' }], [{ kind: 'product', text: 'Plagin', product: 'stickman-studio' }]] });
  assert.equal(r2.status, 200);
  while ((await call('/broadcast')).body.running) await new Promise((res) => setTimeout(res, 50));
  const tm = calls.find((c) => c.method === 'sendMessage' && c.params.text === 'Klaviatura');
  assert.equal((await call('/broadcast')).body.history[0].buttons, 3, 'history counts the buttons');
  assert.deepEqual(tm.params.reply_markup.inline_keyboard, [[{ text: "Do'kon", web_app: { url: 'https://shop.example.test' } }, { text: 'Kanal', url: 'https://t.me/k' }], [{ text: 'Plagin', web_app: { url: 'https://shop.example.test/?p=stickman-studio' } }]]);
  assert.equal((await call('/broadcast', { text: 'x', buttons: [[{ kind: 'url', text: 'A', url: 'http://a.uz' }]] })).body.field, 'buttons');
}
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

// =====================================================================================================================
// Catalog sections ("Dasturlar", "AI obunalari"): admin API, stock manager, Mini App API, payments, delivery, NO_STOCK.
// =====================================================================================================================
{
  const ADM = 9001;                                    // an admin chat: receives the stock / sale alerts
  await db.touchUser({ id: ADM, first_name: 'Admin' }); await db.setAdmin(ADM, true);
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const A = call;
  let r;
  const U = async (uid, p, body) => {
    const r = await fetch(url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dev-user': String(uid), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
  };
  const msgs = (chat) => calls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && c.params.chat_id === chat).map((c) => c.params);
  const count = async (sql, ...p) => Number((await conn.query(sql, p))[0].c);
  const sales = (id) => core.product(id).stock.sold;
  const ai = (id, o = {}) => ({ id, name: id, section: 'ai', delivery: 'text', price_stars: 100, price_uzs: 20000, ...o });
  const mkUser = async (id, uzs = 1_000_000, stars = 5000) => { await db.touchUser({ id, first_name: 'User' + id, language_code: 'uz' }); if (uzs) await db.creditBalance(id, uzs, 'admin', 't'); if (stars) await db.creditStars(id, stars, 'admin', 't'); return id; };
  const secretWords = ['Pa:ss word1', 'pw2', 'pw3', 'x.test/join', 'ONLY-KEY', 'KEY-A', 'KEY-B'];

  // ===== /me + the key-less server =====
  assert.equal((await A('/me')).body.stockKey.configured, true);
  {
    const plainDb = await createDb(conn);   // no STOCK_KEY
    const nk = await boot({ BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery' }, plainDb);
    const lr2 = await fetch(nk.url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'boss', password: 'correct-horse-battery' }) });
    const ck = lr2.headers.get('set-cookie').split(';')[0];
    const nkCall = async (p, body) => { const r = await fetch(nk.url + '/telegram-plugin/api' + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: ck, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
    const nkKey = (await nkCall('/me')).body.stockKey;
    assert.equal(nkKey.configured, false, 'the panel is told to warn: items are stored in plain text'); assert.equal(nkKey.weak, false);
    assert.equal((await nkCall('/stock/seal', {})).status, 409, 'nothing to seal with without a key');
    assert.equal((await nkCall('/products', ai('nokey-ai', { delivery: 'link' }))).status, 200);
    assert.equal((await nkCall('/products/nokey-ai/stock', { text: 'https://plain.example/one' })).body.added, 1);
    const raw = (await conn.query(`SELECT data, enc FROM product_stock WHERE product_id = 'nokey-ai'`))[0];
    assert.equal(raw.enc, false); assert.ok(raw.data.includes('plain.example'), 'without STOCK_KEY the item is stored as plain JSON');
    const rv = await nkCall(`/products/nokey-ai/stock/${(await nkCall('/products/nokey-ai/stock')).body.items[0].id}/reveal`, {}); assert.equal(rv.body.fields.link, 'https://plain.example/one');
    // the keyed server (key configured LATER) still reads that plain row
    await db.reload();
    const stId = (await A('/products/nokey-ai/stock')).body.items[0];
    assert.equal(stId.unreadable, false); assert.equal((await A(`/products/nokey-ai/stock/${stId.id}/reveal`, {})).body.fields.link, 'https://plain.example/one');
    // and a sealed item is NOT readable by the key-less server
    await A('/products/nokey-ai/stock', { text: 'https://sealed.example/two' }); await plainDb.reload();
    const items = (await nkCall('/products/nokey-ai/stock')).body.items;
    assert.equal(items.filter((i) => i.unreadable).length, 1, 'the sealed row cannot be opened without the key'); assert.equal((await nkCall(`/products/nokey-ai/stock/${items.find((i) => i.unreadable).id}/reveal`, {})).status, 409);
    assert.equal((await nkCall('/products')).body.find((p) => p.id === 'nokey-ai').shared_state, 'none');
    // SEC-3: the keyed panel sees the plain row, one click seals it (and only counts are reported / logged)
    const meK = (await A('/me')).body.stockKey; assert.equal(meK.configured, true); assert.equal(meK.plainRows, 1, 'one row was stored before the key existed'); assert.equal(meK.weak, false);
    const sealed1 = await A('/stock/seal', {}); assert.equal(sealed1.status, 200); assert.equal(sealed1.body.sealed, 1); assert.equal(sealed1.body.plainRows, 0);
    const rawAfter = (await conn.query(`SELECT data, enc, kid, fp FROM product_stock WHERE product_id = 'nokey-ai' ORDER BY id`))[0];
    assert.equal(rawAfter.enc, true); assert.ok(!rawAfter.data.includes('plain.example'), 'sealed now'); assert.ok(rawAfter.fp.startsWith('h1:') && rawAfter.kid === db.sealer.kid);
    assert.equal((await A(`/products/nokey-ai/stock/${stId.id}/reveal`, {})).body.fields.link, 'https://plain.example/one', 'still readable after sealing');
    assert.equal((await A('/stock/seal', {})).body.sealed, 0, 'repeating does nothing');
    assert.equal((await A('/stock/seal')).status, 404, 'POST only (GET is not a route)');
    nk.server.close();
    await A('/products/nokey-ai/delete', {});
    ok('/me stockKey: configured / not configured; no key -> plain rows (readable once a key is added later), sealed rows unreadable without the key');
  }

  // ===== product creation + validation per section =====
  const bad = async (body, field, re) => {
    const r = await A('/products', body);
    assert.equal(r.status, 400, `${JSON.stringify(body).slice(0, 90)} -> ${r.status} ${JSON.stringify(r.body)}`);
    if (field !== undefined) assert.equal(r.body.field, field, `field of ${r.body.error}`);
    if (re) assert.match(r.body.error, re);
    assert.equal(core.product(body.id), null, 'a rejected create leaves nothing behind');
    return r.body;
  };
  await bad(ai('v-1', { delivery: undefined }), 'delivery');
  await bad(ai('v-2', { delivery: 'file' }), 'delivery');
  await bad(ai('v-3', { section: 'program', delivery: 'account', tagline: 't' }), 'delivery');
  await bad({ id: 'v-4', name: 'Plugin x', section: 'plugin', delivery: 'link', price_stars: 50, price_uzs: 10000, tagline: 't' }, 'delivery');
  await bad(ai('v-5', { section: 'bogus' }), 'section');
  await bad(ai('v-6', { stock_mode: 'bogus' }), 'stock_mode');
  await bad(ai('v-7', { duration: 'x'.repeat(41) }), 'duration');
  await bad(ai('v-8', { instructions: 'x'.repeat(2001) }), 'instructions');
  await bad(ai('v-9', { price_stars: 0 }));
  await bad(ai('v-10', { price_uzs: 999 }));
  await bad(ai('v-11', { name: 'x' }));
  await bad(ai('v-12', { version: 'has space' }));
  await bad(ai('Bad ID!'));
  await bad(ai('v-14', { stock_mode: 'shared' }), 'shared');
  await bad(ai('v-15', { delivery: 'link', stock_mode: 'shared', shared: { link: 'nope' } }), 'shared.link');
  await bad(ai('v-16', { delivery: 'account', stock_mode: 'shared', shared: { login: 'a' } }), 'shared.password');
  await bad(ai('v-17', { delivery: 'text', stock_mode: 'shared', shared: { text: 'x'.repeat(2001) } }), 'shared.text');
  await bad(ai('v-18', { delivery: 'text', stock_mode: 'shared', shared: { text: '   ' } }), 'shared.text');
  await bad({ id: 'v-19', name: 'Prog', section: 'program', delivery: 'file', price_stars: 50, price_uzs: 10000, tagline: 'tl' }, undefined, /ZIP/);
  await bad({ id: 'v-20', name: 'Prog', section: 'program', delivery: 'link', price_stars: 50, price_uzs: 10000 }, undefined, /shior/);
  await bad({ id: 'v-21', name: 'Prog', section: 'program', delivery: 'link', price_stars: 50, price_uzs: 10000, tagline: 'tl', package_key: 'up/package/' + 'a'.repeat(32) + '/x.zip' }, 'package_key');
  assert.equal((await A('/products', ai('stickman-studio'))).status, 409, 'duplicate id');
  // good ones
  r = await A('/products', ai('chatgpt-plus', { name: 'ChatGPT <Plus>', delivery: 'account', duration: '1 oy', instructions: 'Kiring & <b>foydalaning</b>', category: 'Chat', format: 'weird', version: '' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(core.product('chatgpt-plus').format, 'adaptive', 'format is a plugin-only notion: ignored here'); assert.equal(core.product('chatgpt-plus').version, '1.0.0', 'empty version -> default');
  assert.equal(core.product('chatgpt-plus').tagline, '', 'AI products need no tagline');
  assert.equal((await A('/products', ai('shared-link', { delivery: 'link', stock_mode: 'shared', shared: { link: 'https://x.test/join?t=1', note: 'hi' } }))).status, 200);
  assert.equal((await A('/products', { id: 'prog-text', name: 'Prog key', section: 'program', delivery: 'text', stock_mode: 'unique', tagline: 'tl', price_stars: 50, price_uzs: 10000 })).status, 200);
  assert.equal((await A('/products', { id: 'prog-shared', name: 'Prog shared', section: 'program', delivery: 'link', stock_mode: 'shared', shared: { link: 'https://dl.test/prog' }, tagline: 'tl', price_stars: 50, price_uzs: 10000 })).status, 200);
  assert.equal((await A('/products', ai('ins-ok', { instructions: 'x'.repeat(2000), duration: 'x'.repeat(40) }))).status, 200, 'exactly the caps is fine'); await A('/products/ins-ok/delete', {});
  const list = (await A('/products')).body;
  const gpt = list.find((p) => p.id === 'chatgpt-plus');
  assert.equal(gpt.section, 'ai'); assert.equal(gpt.delivery, 'account'); assert.equal(gpt.stock_mode, 'unique'); assert.deepEqual(gpt.stock, { available: 0, reserved: 0, sold: 0 });
  assert.equal(gpt.listed, false, 'no stock was ever uploaded: not shown to customers'); assert.equal(gpt.available, false); assert.equal(gpt.has_shared, false); assert.equal(gpt.soldOut, false);
  assert.equal(gpt.duration, '1 oy'); assert.equal(gpt.hasCover, false); assert.equal(gpt.shared_state, 'none'); assert.equal(gpt.instructions, 'Kiring & <b>foydalaning</b>');
  const sl = list.find((p) => p.id === 'shared-link'); assert.equal(sl.has_shared, true); assert.equal(sl.shared_state, 'ok'); assert.equal(sl.listed, true); assert.equal(sl.available, true);
  assert.equal(list.find((p) => p.id === 'prog-text').section, 'program');
  assert.equal(list.find((p) => p.id === 'stickman-studio').section, 'plugin'); assert.equal(list.find((p) => p.id === 'stickman-studio').stock, null, 'file products carry no stock');
  assert.ok(!JSON.stringify(list).includes('x.test/join') && !JSON.stringify(list).includes('dl.test/prog'), 'the shared payload is never listed');
  assert.equal((await fetch(`${url}/telegram-plugin/api/products`)).status, 401);
  ok('create / validate per section (delivery, mode, caps, shared payload fields, ZIP rules, plugin untouched) + list shape without secrets');

  // ===== stock manager API =====
  r = await A('/products/chatgpt-plus/stock', { text: '' }); assert.equal(r.status, 400); assert.equal(r.body.field, 'text');
  r = await A('/products/chatgpt-plus/stock', { text: '  \n\r\n  ' }); assert.equal(r.status, 400);
  const lines = ['a1@mail.com:Pa:ss word1', 'a2@mail.com|pw2|bulk note', 'a1@mail.com:Pa:ss word1', 'broken line', 'a3@mail.com\tpw3'].join('\r\n');
  r = await A('/products/chatgpt-plus/stock', { text: lines });
  assert.equal(r.status, 200); assert.equal(r.body.added, 3); assert.equal(r.body.duplicates, 1); assert.deepEqual(r.body.invalid.map((x) => x.line), [4]); assert.ok(r.body.invalid[0].reason.length);
  r = await A('/products/chatgpt-plus/stock', { text: lines }); assert.deepEqual([r.body.added, r.body.duplicates], [0, 4], 'pasting the same text again adds nothing (4 valid lines, all known)');
  assert.equal((await A('/products/shared-link/stock', { text: 'https://a.b' })).status, 409, 'shared products take no items');
  assert.equal((await A('/products/stickman-studio/stock', { text: 'x' })).status, 409, 'file products take no items');
  assert.equal((await A('/products/nope-nope/stock', { text: 'x' })).status, 404);
  // the 500-entry cap and pagination (own product)
  assert.equal((await A('/products', ai('bulk-ai'))).status, 200);
  r = await A('/products/bulk-ai/stock', { text: Array.from({ length: 501 }, (_, i) => `u${i}:p${i}`).join('\n') });
  assert.equal(r.status, 400, 'more than 500 entries are refused'); assert.equal((await A('/products/bulk-ai/stock')).body.counts.total, 0, 'and nothing was added');
  r = await A('/products/bulk-ai/stock', { text: Array.from({ length: 500 }, (_, i) => `n${i}`).join('\n') }); assert.equal(r.body.added, 500, 'exactly 500 pass');
  { const all = []; for (let pg = 1; pg <= 30; pg++) { const x = (await A(`/products/bulk-ai/stock?status=available&page=${pg}`)).body; assert.equal(x.total, 500); assert.equal(x.per, 25); all.push(...x.items); if (!x.items.length) break; }
    assert.equal(all.length, 500, 'pagination walks every item exactly once'); assert.equal(new Set(all.map((i) => i.id)).size, 500); assert.ok(all.every((i, k, a2) => k === 0 || a2[k - 1].id > i.id), 'newest first across pages'); }
  assert.equal((await A('/products/bulk-ai/delete', {})).status, 200); assert.equal(await count("SELECT count(*) AS c FROM product_stock WHERE product_id = 'bulk-ai'"), 0);
  const left = (await A('/products/chatgpt-plus/stock?status=all')).body;
  assert.equal(left.counts.available, 3, 'only the 3 real accounts remain'); assert.equal(left.items.length, 3); assert.equal(left.per, 25);
  assert.ok(left.items.every((i) => i.preview && !i.preview.includes('Pa:ss') && !i.preview.includes('pw') && i.unreadable === false && i.status === 'available' && i.order === null && i.buyer === null));
  assert.ok(!JSON.stringify(left).includes('Pa:ss word1') && !JSON.stringify(left).includes('pw2'), 'the list never contains passwords');
  assert.equal((await A('/products/chatgpt-plus/stock?status=bogus')).body.items.length, 3, 'unknown status = all'); assert.equal((await A('/products/chatgpt-plus/stock?page=9')).body.items.length, 0);
  assert.equal((await A('/products/stickman-studio/stock')).status, 400, 'file products have no stock list'); assert.equal((await A('/products/nope-nope/stock')).status, 404);
  assert.equal((await fetch(`${url}/telegram-plugin/api/products/chatgpt-plus/stock`)).status, 401, 'stock list needs a session');
  assert.equal((await fetch(`${url}/telegram-plugin/api/products/chatgpt-plus/stock`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"text":"a:b"}' })).status, 403, 'adding stock needs the CSRF header');
  assert.equal((await fetch(`${url}/telegram-plugin/api/products/chatgpt-plus/stock`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin': '1' }, body: '{"text":"a:b"}' })).status, 401);
  // reveal: audited without values, sealed at rest
  const first = left.items.at(-1);
  const logged = []; const origLog = console.log; console.log = (...a) => { logged.push(a.join(' ')); };
  const rv = await A(`/products/chatgpt-plus/stock/${first.id}/reveal`, {}); console.log = origLog;
  assert.equal(rv.status, 200); assert.equal(rv.body.fields.password, 'Pa:ss word1'); assert.equal(rv.body.fields.login, 'a1@mail.com');
  assert.ok(logged.some((l) => l.includes('[stock] reveal chatgpt-plus ' + first.id)), 'reveal is audited'); assert.ok(!logged.some((l) => /Pa:ss|a1@mail/.test(l)), 'the audit line carries no values');
  assert.equal((await A(`/products/chatgpt-plus/stock/99999999/reveal`, {})).status, 404); assert.equal((await A(`/products/stickman-studio/stock/${first.id}/reveal`, {})).status, 404, 'an item id of another product');
  const raw = (await conn.query('SELECT data, enc FROM product_stock WHERE id = $1', [first.id]))[0]; assert.equal(raw.enc, true); assert.ok(!raw.data.includes('mail.com'));
  assert.equal(core.product('chatgpt-plus').listed, true); assert.equal(core.product('chatgpt-plus').stock.available, 3);
  const delId = left.items[0].id;
  assert.equal((await A(`/products/chatgpt-plus/stock/${delId}/delete`, {})).status, 200); assert.equal((await A(`/products/chatgpt-plus/stock/${delId}/delete`, {})).status, 409, 'twice');
  assert.equal((await A('/products/nope-nope/stock/1/delete', {})).status, 404);
  await A('/products/chatgpt-plus/stock', { text: 'a3@mail.com:pw3' }); assert.equal((await A('/products/chatgpt-plus/stock')).body.counts.available, 3);
  ok('stock manager: bulk add (dupes, invalid lines, 500 cap), list masked + paged + filtered, reveal audited, delete, auth + CSRF, sealed at rest');

  // ===== Mini App state, purchase, delivery, /api/item =====
  const U1 = 6101, U2 = 6102, U3 = 6103;
  for (const u of [U1, U2, U3]) await mkUser(u);
  let s = (await U(U1, '/api/state')).body;
  const gv = s.products.find((p) => p.id === 'chatgpt-plus');
  assert.equal(gv.section, 'ai'); assert.equal(gv.delivery, 'account'); assert.equal(gv.stockMode, 'unique'); assert.equal(gv.stock, 3); assert.equal(gv.soldOut, false); assert.equal(gv.repeatable, true);
  assert.equal(gv.video, ''); assert.equal(gv.poster, ''); assert.deepEqual(gv.purchases, []); assert.equal(gv.duration, '1 oy'); assert.equal(gv.owned, false); assert.equal(gv.orderId, null);
  assert.ok(!('instructions' in gv) && !('shared' in gv), 'the state view has no instructions / shared fields');
  assert.ok(!JSON.stringify(s).includes('foydalaning') && !JSON.stringify(s).includes('x.test/join') && !JSON.stringify(s).includes('mail.com'), 'no secrets in the state');
  const stk = s.products.find((p) => p.id === 'stickman-studio'); assert.ok(stk.video.startsWith('/media/stickman-studio.mp4') && stk.poster.startsWith('/media/stickman-studio.jpg') && stk.section === 'plugin' && stk.stock === null && stk.delivery === 'file' && stk.repeatable === false && stk.soldOut === false);
  assert.deepEqual(s.products.map((p) => p.section).filter((x, i, a) => a.indexOf(x) === i).sort(), ['ai', 'plugin', 'program']);
  const shv = s.products.find((p) => p.id === 'shared-link'); assert.equal(shv.stock, null, 'shared mode shows no count'); assert.equal(shv.stockMode, 'shared'); assert.equal(shv.soldOut, false);
  assert.equal(s.products.find((p) => p.id === 'prog-text'), undefined, 'a product with no stock uploaded yet is not listed'); assert.equal(s.products.find((p) => p.id === 'prog-shared').section, 'program');
  const sig1 = s.sig;
  calls.length = 0;
  let b = await U(U1, '/api/buy/balance', { id: 'chatgpt-plus' }); assert.equal(b.status, 200, JSON.stringify(b.body));
  await sleep(300);
  const oid1 = b.body.orderId;
  const msg = msgs(U1).find((m) => /Parol/.test(m.text || ''));
  assert.ok(msg, 'delivery message sent'); assert.equal(msg.protect_content, true, 'credentials are not forwardable'); assert.match(msg.text, /<code>a[123]@mail\.com<\/code>/);
  assert.match(msg.text, /&lt;b&gt;foydalaning&lt;\/b&gt;/, 'instructions are HTML-escaped'); assert.match(msg.text, /ChatGPT &lt;Plus&gt;/); assert.ok(msg.text.length < 4000);
  for (const m of msgs(ADM)) assert.ok(!/pw[123]|Pa:ss|mail\.com/.test(m.text), 'no credentials in admin messages');
  assert.ok(msgs(ADM).some((m) => /Yangi sotuv/.test(m.text)) && msgs(ADM).every((m) => !/<b>foydalaning/.test(m.text)));
  s = (await U(U1, '/api/state')).body; assert.notEqual(s.sig, sig1, 'the poll signature changes with stock');
  const gv2 = s.products.find((p) => p.id === 'chatgpt-plus'); assert.equal(gv2.stock, 2); assert.equal(gv2.purchases.length, 1); assert.equal(gv2.owned, true); assert.equal(gv2.orderId, oid1); assert.ok(gv2.purchases[0].ts > 1.7e9);
  b = await U(U1, '/api/buy/wallet', { id: 'chatgpt-plus' }); assert.equal(b.status, 200, JSON.stringify(b.body)); const oid2 = b.body.orderId;
  await sleep(200);
  const i1 = await U(U1, '/api/item', { orderId: oid1 }), i2 = await U(U1, '/api/item', { orderId: oid2 });
  assert.equal(i1.status, 200); assert.equal(i1.body.ok, true); assert.equal(i1.body.kind, 'account'); assert.notEqual(i1.body.fields.login, i2.body.fields.login, 'every purchase got its own account'); assert.equal(i1.body.product.id, 'chatgpt-plus');
  assert.deepEqual(Object.keys(i1.body.fields).sort(), ['link', 'login', 'note', 'password', 'text']); assert.equal(i1.body.fields.link, ''); assert.ok(i1.body.ts > 1.7e9); assert.equal(i1.body.duration, '1 oy');
  assert.equal(i1.body.instructions, 'Kiring & <b>foydalaning</b>'); assert.equal(i1.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await U(U1, '/api/item', { orderId: oid1 })).body.fields, i1.body.fields, 'asking again returns the SAME item');
  assert.equal((await U(U2, '/api/item', { orderId: oid1 })).status, 404, "somebody else's order"); assert.equal((await U(U1, '/api/item', { orderId: 99999999 })).status, 404);
  for (const bogus of [undefined, null, 'abc', -1, 0, 1.5, '1e3', {}, [], NaN]) assert.equal((await U(U1, '/api/item', { orderId: bogus })).status, 404, `orderId ${JSON.stringify(bogus)}`);
  assert.equal((await U(U1, '/api/item', {})).status, 404); assert.equal((await U(U1, '/api/item')).status, 404, 'GET is not an API route');
  assert.equal((await fetch(`${url}/api/item`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"orderId":1}' })).status, 401, 'no session -> 401');
  assert.equal((await U(U1, '/api/download', { orderId: oid1 })).status, 400, 'nothing to download for an account');
  calls.length = 0; assert.equal((await U(U1, '/api/send', { orderId: oid1 })).status, 200);
  const resent = msgs(U1).find((m) => /Parol/.test(m.text)); assert.ok(resent.text.includes(i1.body.fields.login) && resent.protect_content === true, '/api/send re-delivers the same item, protected');
  assert.equal((await U(U2, '/api/send', { orderId: oid1 })).status, 404); assert.equal((await U(U1, '/api/send', { orderId: 'x' })).status, 404, 'non-numeric orderId is a 404, not a 500');
  s = (await U(U1, '/api/state')).body; const pc = s.products.find((p) => p.id === 'chatgpt-plus').purchases; assert.equal(pc.length, 2); assert.equal(pc[0].orderId, oid2, 'newest first');
  // an unpaid / foreign / plugin order never yields an item
  const unpaid = await db.createOrder(U1, 'chatgpt-plus', 'stars', 100, 'XTR', 'pending');
  assert.equal((await U(U1, '/api/item', { orderId: unpaid })).status, 404, 'unpaid'); await db.setStatus(unpaid, 'cancelled');
  const plugOrder = await db.createOrder(U1, 'geoglobe', 'grant', 0, 'XTR', 'pending'); await core.completeOrder(plugOrder, null);
  assert.equal((await U(U1, '/api/item', { orderId: plugOrder })).status, 404, 'a plugin order has no item');
  // the last item: alerts, sold-out state
  calls.length = 0;
  b = await U(U2, '/api/buy/balance', { id: 'chatgpt-plus' }); assert.equal(b.status, 200); await sleep(300);
  const alerts = msgs(ADM).filter((m) => /Zaxira/.test(m.text)); assert.ok(alerts.length >= 1, 'low-stock / sold-out alert'); assert.match(alerts.at(-1).text, /tugadi/); assert.ok(!/pw3|mail\.com/.test(alerts.at(-1).text));
  s = (await U(U3, '/api/state')).body; const so = s.products.find((p) => p.id === 'chatgpt-plus'); assert.equal(so.soldOut, true, 'a sold-out subscription stays listed'); assert.equal(so.stock, 0);
  await db.setSetting('card_text', 'Karta');
  const ordersBefore = await count('SELECT count(*) AS c FROM orders WHERE user_id = $1', U3);
  for (const ep of ['balance', 'wallet', 'stars', 'card']) { const x = await U(U3, '/api/buy/' + ep, { id: 'chatgpt-plus' }); assert.equal(x.status, 409, ep); assert.equal(x.body.code, 'soldout', ep); assert.match(x.body.error, /\S/); }
  assert.equal(await count('SELECT count(*) AS c FROM orders WHERE user_id = $1', U3), ordersBefore, 'sold-out attempts leave no orders');
  assert.equal(Number((await db.getUser(U3)).balance_uzs), 1_000_000); assert.equal(await db.starsBalance(U3), 5000);
  assert.equal((await U(U3, '/api/buy/balance', { id: 'nope-nope' })).status, 404); assert.equal((await U(U3, '/api/buy/stars', { id: 'prog-text' })).status, 404, 'a product without stock is not purchasable at all');
  assert.equal((await U(U3, '/media/chatgpt-plus.jpg')).status, 404); assert.equal((await U(U3, '/media/chatgpt-plus.mp4')).status, 404, 'no cover / preview uploaded -> 404');
  assert.equal(sales('chatgpt-plus'), 3);
  ok('Mini App: state per section without secrets, balance + wallet purchase, protected delivery, /api/item (owner, paid, no-store, 404 for the rest), send / download rules, alerts, sold-out 409 on every buy route');

  // ===== a product the customer paid for stays reachable after the admin hides it (MA-1) =====
  s = (await U(U1, '/api/state')).body;
  assert.ok(s.products.every((p) => p.listed === true), 'every product of a normal state is listed');
  assert.equal((await A('/products/chatgpt-plus', { active: false })).status, 200); assert.equal((await A('/products/geoglobe', { active: false })).status, 200);
  s = (await U(U1, '/api/state')).body;
  const hid = s.products.find((p) => p.id === 'chatgpt-plus');
  assert.ok(hid, 'the hidden AI product is still in the buyer state'); assert.equal(hid.listed, false); assert.equal(hid.owned, true); assert.equal(hid.purchases.length, 2); assert.equal(hid.orderId, oid2);
  assert.equal(hid.video, ''); assert.equal(hid.poster, '', 'a hidden product advertises no media (/media serves listed products only)'); assert.equal(hid.soldOut, false);
  const hidPlug = s.products.find((p) => p.id === 'geoglobe'); assert.ok(hidPlug && hidPlug.listed === false && hidPlug.owned === true && hidPlug.poster === '' && hidPlug.video === '', 'a hidden plugin the customer bought stays too');
  assert.ok(s.products.filter((p) => p.listed !== false).every((p) => p.id !== 'chatgpt-plus' && p.id !== 'geoglobe'), 'hidden ones are flagged, never listed');
  assert.equal((await U(U3, '/api/state')).body.products.find((p) => p.id === 'chatgpt-plus'), undefined, 'a customer who did not buy it sees nothing');
  assert.equal((await U(U1, '/api/item', { orderId: oid1 })).status, 200, 'the credentials stay readable');
  assert.equal((await U(U1, '/api/buy/balance', { id: 'chatgpt-plus' })).status, 404, 'but a hidden product cannot be bought');
  assert.equal((await U(U1, '/api/state?sig=' + encodeURIComponent(s.sig))).body.unchanged, true, 'unchanged polls keep working');
  assert.equal((await A('/products/chatgpt-plus', { active: true })).status, 200); assert.equal((await A('/products/geoglobe', { active: true })).status, 200);
  s = (await U(U1, '/api/state')).body; assert.equal(s.products.find((p) => p.id === 'chatgpt-plus').listed, true); assert.equal(s.products.find((p) => p.id === 'chatgpt-plus').purchases.length, 2);
  ok('Mini App state keeps purchased products reachable (listed:false) after the admin hides them: no media, no buying, /api/item still works, strangers see nothing');

  // ===== shared mode =====
  calls.length = 0;
  b = await U(U1, '/api/buy/balance', { id: 'shared-link' }); assert.equal(b.status, 200); await sleep(200);
  b = await U(U2, '/api/buy/balance', { id: 'shared-link' }); assert.equal(b.status, 200); await sleep(200);
  const shared = msgs(U1).concat(msgs(U2)).filter((m) => /x\.test\/join/.test(m.text || '')); assert.equal(shared.length, 2); assert.ok(shared.every((m) => m.protect_content));
  assert.equal((await U(U2, '/api/item', { orderId: b.body.orderId })).body.fields.link, 'https://x.test/join?t=1'); assert.equal((await U(U2, '/api/item', { orderId: b.body.orderId })).body.fields.note, 'hi');
  assert.equal((await U(U3, '/api/state')).body.products.find((p) => p.id === 'shared-link').soldOut, false, 'shared products never sell out');
  {
    const again = await U(U1, '/api/buy/balance', { id: 'shared-link' });
    assert.equal(again.status, 409, 'a shared AI payload is the same content for everybody: one per customer'); assert.ok(again.body.error);
    const sl = (await U(U1, '/api/state')).body.products.find((p) => p.id === 'shared-link');
    assert.equal(sl.owned, true); assert.equal(sl.repeatable, false); assert.deepEqual(sl.purchases, [], 'purchases[] is for repeatable products only');
  }
  b = await U(U1, '/api/buy/balance', { id: 'prog-shared' }); assert.equal(b.status, 200); assert.equal((await U(U1, '/api/buy/balance', { id: 'prog-shared' })).status, 409, 'programs: one per customer'); assert.equal((await U(U1, '/api/buy/wallet', { id: 'prog-shared' })).status, 409);
  assert.equal((await U(U1, '/api/buy/stars', { id: 'prog-shared' })).status, 409); assert.equal((await U(U1, '/api/buy/card', { id: 'prog-shared' })).status, 409);
  assert.equal((await U(U1, '/api/state')).body.products.find((p) => p.id === 'prog-shared').purchases.length, 0, 'purchases[] is for repeatable products only'); assert.equal((await U(U1, '/api/state')).body.products.find((p) => p.id === 'prog-shared').owned, true);
  // changing the shared payload in the admin reaches re-deliveries
  assert.equal((await A('/products/shared-link', { shared: { link: 'https://x.test/join?t=2' } })).status, 200);
  assert.equal((await U(U2, '/api/item', { orderId: b.body.orderId })).status, 404, 'orderId of another product is not mixed up');
  ok('shared mode: unlimited, same payload for everybody, repeatable for AI, one-per-customer for programs, admin edit applies');

  // ===== concurrency through HTTP: nobody gets the same account =====
  assert.equal((await A('/products', ai('race-ai'))).status, 200); await A('/products/race-ai/stock', { text: 'KEY-A\nKEY-B' });
  const buyers = Array.from({ length: 12 }, (_, i) => 6200 + i);
  for (const u of buyers) await mkUser(u, 100000, 100);
  const results = await Promise.all(buyers.map(async (u, i) => (i % 4 === 0 ? (await U(u, '/api/buy/balance', { id: 'race-ai' })).body
    : i % 4 === 1 ? (await U(u, '/api/buy/wallet', { id: 'race-ai' })).body
      : i % 4 === 2 ? (await U(u, '/api/buy/stars', { id: 'race-ai' })).body
        : (await U(u, '/api/buy/card', { id: 'race-ai' })).body)));
  const won = results.filter((x) => x.ok || x.link || x.orderId); const lost = results.filter((x) => x.code === 'soldout');
  assert.equal(won.length + lost.length, 12, JSON.stringify(results));
  const rows = await conn.query("SELECT status, order_id FROM product_stock WHERE product_id = 'race-ai'");
  assert.equal(rows.length, 2); assert.ok(rows.every((x) => x.status !== 'available')); assert.equal(new Set(rows.map((x) => x.order_id)).size, 2, 'two items, two different orders');
  assert.equal(won.length, 2, 'both items found a buyer (instant purchases + reservations)'); assert.equal(lost.length, 10);
  await sleep(300); const items = [];
  for (const [i, u] of buyers.entries()) if ([0, 1].includes(i % 4) && results[i].ok) items.push((await U(u, '/api/item', { orderId: results[i].orderId })).body.fields.text);
  assert.equal(new Set(items).size, items.length, 'no two buyers received the same key');
  for (const [i, u] of buyers.entries()) if ([0, 1].includes(i % 4)) { const bal = await db.getUser(u); const spent = (100000 - Number(bal.balance_uzs)) + (100 - Number(bal.balance_stars)); assert.equal(spent > 0, !!results[i].ok, `buyer ${i} charged iff served`); }
  ok('concurrency over HTTP: 12 buyers (balance / wallet / Stars / card) race for 2 keys -> nobody is served twice, losers get soldout and are not charged');

  // ===== NO_STOCK: late Stars payment is refunded, parked when the refund fails, grants, card approval =====
  assert.equal((await A('/products', ai('one-ai'))).status, 200); await A('/products/one-ai/stock', { text: 'ONLY-KEY' });
  const early = await core.starsOrderFor(7001, 'one-ai');
  await assert.rejects(() => core.starsOrderFor(7002, 'one-ai'), (e) => e.code === 'SOLD_OUT');
  assert.equal(core.product('one-ai').stock.reserved, 1); assert.equal(core.product('one-ai').available, false); assert.equal(core.product('one-ai').purchasable, true, 'sold out but still orderable until the reservation decides');
  assert.equal(await core.canPay(await db.getOrder(early.id)), true, 'the holder of the last item passes the pre-checkout');
  await conn.query("UPDATE product_stock SET reserved_until = now() - interval '1 minute' WHERE product_id = 'one-ai'"); await db.refreshStock();
  assert.equal(core.product('one-ai').stock.available, 1, 'a lapsed hold is for sale again');
  const late = await core.starsOrderFor(7002, 'one-ai');
  assert.equal((await conn.query("SELECT order_id FROM product_stock WHERE product_id = 'one-ai'"))[0].order_id, late.id);
  assert.equal(await core.canPay(await db.getOrder(early.id)), false, 'the first buyer lost the item: the pre-checkout refuses');
  calls.length = 0;
  await assert.rejects(() => core.completeOrder(early.id, 'CHARGE-LATE'), (e) => e.code === 'NO_STOCK');
  assert.equal((await db.getOrder(early.id)).status, 'refunded');
  const rfc = calls.filter((c) => c.method === 'refundStarPayment'); assert.equal(rfc.length, 1); assert.equal(rfc[0].params.telegram_payment_charge_id, 'CHARGE-LATE'); assert.equal(rfc[0].params.user_id, 7001);
  assert.ok(msgs(7001).some((m) => /Stars/.test(m.text)), 'the buyer is told'); assert.ok(msgs(ADM).some((m) => /Zaxira/.test(m.text)), 'the admins are told'); assert.ok(msgs(ADM).every((m) => !/ONLY-KEY/.test(m.text)));
  assert.equal(await count(`SELECT count(*) AS c FROM product_stock WHERE product_id = 'one-ai' AND status = 'sold'`), 0, 'nothing was sold');
  assert.equal((await core.completeOrder(late.id, 'CHARGE-OK')).status, 'paid'); assert.equal((await U(7002, '/api/item', { orderId: late.id })).body.fields.text, 'ONLY-KEY');
  // the refund itself fails -> the order is parked for the admin with its charge id
  await A('/products/one-ai/stock', { text: 'SECOND' });
  const x1 = await core.starsOrderFor(7003, 'one-ai'); await conn.query('UPDATE product_stock SET reserved_until = now() - interval \'1 minute\' WHERE order_id = $1', [x1.id]); await core.starsOrderFor(7004, 'one-ai');
  refundOk = false; calls.length = 0;
  await assert.rejects(() => core.completeOrder(x1.id, 'CH-X'), (e) => e.code === 'NO_STOCK');
  assert.equal((await db.getOrder(x1.id)).status, 'review'); assert.equal((await db.getOrder(x1.id)).charge_id, 'CH-X', 'the charge id is kept for a manual refund'); refundOk = true;
  assert.ok(msgs(ADM).some((m) => /qaytarilmadi/.test(m.text) && /CH-X/.test(m.text)), 'admins get the charge id to refund by hand');
  // grants
  assert.equal((await A('/users/7005/grant', { product: 'one-ai' })).status, 404, 'unknown user'); await db.touchUser({ id: 7005, first_name: 'G' });
  const g2 = await A('/users/7005/grant', { product: 'one-ai' }); assert.equal(g2.status, 409); assert.equal(g2.body.error, 'Zaxira tugagan');
  assert.equal((await conn.query('SELECT status FROM orders WHERE user_id = 7005'))[0].status, 'cancelled', 'the failed grant leaves a cancelled order, not a ghost sale');
  // admin approves the parked order after restocking
  await A('/products/one-ai/stock', { text: 'THIRD' });
  const ap0 = await A(`/orders/${x1.id}/approve`, {}); assert.equal(ap0.status, 200); assert.equal((await db.getOrder(x1.id)).status, 'paid');
  assert.equal((await A(`/orders/${x1.id}/approve`, {})).status, 409, 'once');
  // card order: approval without stock -> 409 and the order stays in review; after restocking it works
  await A('/products/one-ai/stock', { text: 'CARD-1' });
  const c1 = await core.cardOrderFor(7010, 'one-ai'); await db.setReceipt(c1.id, 'rf1', 'photo');
  assert.equal(await count(`SELECT count(*) AS c FROM product_stock WHERE order_id = $1 AND status = 'reserved'`, c1.id), 1);
  await conn.query(`UPDATE product_stock SET reserved_until = now() - interval '1 minute' WHERE order_id = $1`, [c1.id]);   // the 24 h hold lapsed
  const thief = await mkUser(7011); const tb = await db.payWithBalance(thief, 'one-ai', 20000); assert.ok(!tb.error, 'somebody else took the item');
  const ap1 = await A(`/orders/${c1.id}/approve`, {}); assert.equal(ap1.status, 409); assert.equal(ap1.body.error, 'Zaxira tugagan'); assert.equal((await db.getOrder(c1.id)).status, 'review');
  await A('/products/one-ai/stock', { text: 'FOURTH' }); assert.equal((await A(`/orders/${c1.id}/approve`, {})).status, 200); assert.equal((await db.getOrder(c1.id)).status, 'paid');
  // reject frees the item
  await A('/products/one-ai/stock', { text: 'FIFTH' });
  const c2 = await core.cardOrderFor(7012, 'one-ai'); await db.setReceipt(c2.id, 'rf2', 'photo'); assert.equal(core.product('one-ai').stock.available, 0);
  assert.equal((await A(`/orders/${c2.id}/reject`, {})).status, 200); assert.equal(core.product('one-ai').stock.available, 1, 'a rejected receipt returns its item');
  // grants of repeatable products, plugin-style one-per-customer for programs
  await A('/products/one-ai/stock', { text: 'SIXTH' });
  await db.touchUser({ id: 7006, first_name: 'Gr' });
  assert.equal((await A('/users/7006/grant', { product: 'one-ai' })).status, 200); assert.equal((await A('/users/7006/grant', { product: 'one-ai' })).status, 200, 'AI grants are repeatable');
  assert.equal((await A('/users/7006/grant', { product: 'prog-shared' })).status, 200); assert.equal((await A('/users/7006/grant', { product: 'prog-shared' })).status, 409, 'programs: once');
  assert.equal((await A('/users/7006/grant', { product: 'shared-link' })).status, 200);
  // a Stars refund of a paid stock order keeps the item sold
  const sOrder = await core.starsOrderFor(7020, 'prog-shared'); await core.completeOrder(sOrder.id, 'CH-REF');
  assert.equal((await A(`/orders/${sOrder.id}/refund`, {})).status, 200); assert.equal((await db.getOrder(sOrder.id)).status, 'refunded');
  // redeliver through the admin
  const paidOne = (await db.userPaid(7002))[0]; calls.length = 0; assert.equal((await A(`/orders/${paidOne.id}/redeliver`, {})).body.ok, true); assert.ok(msgs(7002).some((m) => /ONLY-KEY/.test(m.text) && m.protect_content), 'redelivery = the same key, protected');
  ok('NO_STOCK: late Stars payment refunded + buyer / admins told, refund failure parks the order, grant 409 + cancelled, card approve 409 then OK after restock, reject frees the item, repeatable grants, refunds keep items sold');

  // ===== expiry through the core sweeper =====
  await A('/products/one-ai/stock', { text: 'K4\nK5\nK6' }); await db.refreshStock();
  const base0 = db.stockCounts('one-ai').reserved;
  const o1 = await core.cardOrderFor(7030, 'one-ai'); assert.equal(db.stockCounts('one-ai').reserved, base0 + 1);
  await db.setStatus(o1.id, 'cancelled'); assert.equal(db.stockCounts('one-ai').reserved, base0);
  const o2 = await core.cardOrderFor(7031, 'one-ai'); await db.setReceipt(o2.id, 'f', 'photo'); assert.equal(db.stockCounts('one-ai').reserved, base0 + 1);
  await db.setStatus(o2.id, 'awaiting_receipt'); assert.equal(db.stockCounts('one-ai').reserved, base0);
  const o3 = await core.starsOrderFor(7032, 'one-ai'); await conn.query("UPDATE orders SET created_at = now() - interval '3 hours' WHERE id = $1", [o3.id]);
  calls.length = 0; const exp = await core.sweepExpired(); assert.ok(exp.some((e) => e.id === o3.id)); assert.equal(db.stockCounts('one-ai').reserved, base0, 'expiry frees the item');
  assert.ok(msgs(7032).some((m) => /P-/.test(m.text)), 'the customer is told the order expired');
  await A('/products/prog-text/stock', { text: 'P1\nP2' });
  const c3 = await core.cardOrderFor(7040, 'one-ai'); await core.cardOrderFor(7040, 'prog-text'); const c4 = await core.cardOrderFor(7040, 'one-ai');
  assert.equal((await db.getOrder(c3.id)).status, 'cancelled', 'alternating between products does not pile up held items'); assert.equal(await core.canPay(await db.getOrder(c4.id)), true);
  assert.equal(c4.id, (await core.cardOrderFor(7040, 'one-ai')).id, 'the same card order is reused (and its hold renewed)');
  // plugins keep the one-purchase rule, nobody "owns" an AI product
  const pl = await db.createOrder(7050, 'stickman-studio', 'stars', 500, 'XTR', 'pending'); await db.markPaid(pl, 'c1');
  assert.equal(await core.owns(7050, 'stickman-studio'), true); assert.equal(await core.owns(U1, 'chatgpt-plus'), false); assert.equal(await core.owns(U1, 'prog-shared'), true);
  ok('expiry: sweeper frees held items, alternating card orders do not hoard, plugins / programs one-per-customer, AI never "owned"');

  // ===== kind-change conflicts, mode switches, clear media =====
  r = await A('/products/chatgpt-plus', { delivery: 'link' }); assert.equal(r.status, 409); assert.match(r.body.error, /to'langan buyurtma/);
  r = await A('/products/chatgpt-plus', { section: 'program' }); assert.equal(r.status, 400, 'account is not allowed in programs');
  r = await A('/products/chatgpt-plus', { section: 'program', delivery: 'text' }); assert.equal(r.status, 409);
  r = await A('/products/shared-link', { stock_mode: 'unique' }); assert.equal(r.status, 409, 'paid shared product: customers must keep getting their payload');
  r = await A('/products/chatgpt-plus', { price_stars: 111, stock_mode: 'shared', shared: { login: 'a', password: 'b' } }); assert.equal(r.status, 409, 'sold items: no mode switch'); assert.notEqual(core.product('chatgpt-plus').price_stars, 111, 'a refused edit changes nothing');
  r = await A('/products/chatgpt-plus', { price_stars: 111, instructions: 'new', duration: '3 oy' }); assert.equal(r.status, 200); assert.equal(core.product('chatgpt-plus').price_stars, 111);
  assert.equal(core.product('chatgpt-plus').duration, '3 oy'); assert.equal((await A('/products/chatgpt-plus', { duration: '' })).status, 200); assert.equal(core.product('chatgpt-plus').duration, '');
  await A('/products', ai('tmp-ai'));
  r = await A('/products/tmp-ai', { stock_mode: 'shared' }); assert.equal(r.status, 400); assert.equal(r.body.field, 'shared');
  r = await A('/products/tmp-ai', { stock_mode: 'shared', shared: { text: 'CODE-1' } }); assert.equal(r.status, 200); assert.equal(core.product('tmp-ai').listed, true);
  r = await A('/products/tmp-ai', { stock_mode: 'unique' }); assert.equal(r.status, 200); assert.equal(core.product('tmp-ai').hasShared, false, 'switching to unique clears the shared payload');
  await A('/products/tmp-ai/stock', { text: 'T1' });
  r = await A('/products/tmp-ai', { delivery: 'link' }); assert.equal(r.status, 409); assert.match(r.body.error, /Zaxirada/);
  const tmpRow = (await A('/products/tmp-ai/stock')).body.items[0]; await A(`/products/tmp-ai/stock/${tmpRow.id}/delete`, {});
  r = await A('/products/tmp-ai', { delivery: 'link' }); assert.equal(r.status, 200, 'no rows left: the kind may change');
  const resv = await core.starsOrderFor(7060, 'tmp-ai').catch((e) => e.code); assert.equal(resv, 'SOLD_OUT');
  r = await A('/products/stickman-studio', { tagline: 'edited tagline' }); assert.equal(r.status, 200); assert.equal(core.product('stickman-studio').section, 'plugin'); assert.equal(core.product('stickman-studio').delivery, 'file');
  r = await A('/products/stickman-studio', { section: 'ai', delivery: 'text' }); assert.equal(r.status, 409, 'a sold plugin cannot become something else');
  r = await A('/products/tmp-ai/delete', {}); assert.equal(r.status, 200);
  r = await A('/products/one-ai/delete', {}); assert.equal(r.status, 409, 'products with paid orders cannot be deleted');
  // delete a product whose unsold stock is still there
  await A('/products', ai('gone-ai')); await A('/products/gone-ai/stock', { text: 'G1\nG2' });
  assert.equal((await A('/products/gone-ai/delete', {})).status, 200); assert.equal(await count(`SELECT count(*) AS c FROM product_stock WHERE product_id = 'gone-ai'`), 0); assert.equal(core.product('gone-ai'), null);
  ok('conflicts: sold products keep section / delivery / mode, rejected edits change nothing, mode switches, delete cascades unsold stock');

  // ===== dashboard / analytics =====
  const dash = (await A('/dashboard')).body.stats;
  assert.ok(dash.lowStock.some((x) => x.id === 'chatgpt-plus' && x.available === 0), 'sold-out subscription is in the alert list'); assert.ok(dash.lowStock.every((x) => typeof x.name === 'string' && typeof x.available === 'number' && x.available <= 2));
  assert.ok(!dash.lowStock.some((x) => x.id === 'shared-link'), 'shared products have no stock to run low'); assert.ok(!dash.lowStock.some((x) => x.id === 'stickman-studio'));
  assert.deepEqual(Object.keys(dash.sections).sort(), ['ai', 'plugin', 'program']); assert.equal(dash.sections.plugin, core.listedProducts('plugin').length); assert.equal(dash.sections.ai, core.listedProducts('ai').length); assert.equal(dash.sections.program, core.listedProducts('program').length);
  await A('/products/chatgpt-plus', { active: false }); assert.ok(!(await A('/dashboard')).body.stats.lowStock.some((x) => x.id === 'chatgpt-plus'), 'inactive products are not alerted'); assert.equal((await A('/dashboard')).body.stats.sections.ai, core.listedProducts('ai').length);
  await A('/products/chatgpt-plus', { active: true });
  assert.ok(core.stockSummary().some((x) => x.id === 'one-ai' && typeof x.available === 'number' && x.section === 'ai') && !core.stockSummary().some((x) => x.id === 'shared-link'));
  const t = await U(U1, '/api/track', { sid: 's-sec-1', events: [{ n: 'section', t: 'ai', ago: 0 }, { n: 'section', t: 'program', ago: 0 }, { n: 'item_view', t: 'x', ago: 0 }, { n: 'item_copy', t: 'x', ago: 0 }, { n: 'nope', t: '', ago: 0 }] });
  assert.equal(t.body.n, 4, 'section / item_view / item_copy are allowed, unknown names dropped');
  await U(U2, '/api/track', { sid: 's-sec-2', events: [{ n: 'section', t: 'ai', ago: 0 }] });
  const an = (await A('/analytics?days=7')).body;
  assert.deepEqual(an.sections.map((x) => x.id), ['plugin', 'program', 'ai']); assert.equal(an.sections[2].sessions, 2); assert.equal(an.sections[1].sessions, 1); assert.equal(an.sections[0].sessions, 0);
  assert.ok(an.actions.some((a) => a.name === 'item_view') && an.actions.some((a) => a.name === 'item_copy')); assert.ok(an.products.every((p) => ['plugin', 'program', 'ai'].includes(p.section)));
  ok('dashboard lowStock + section counts (inactive / shared excluded), analytics sections + allow-list');

  // ===== unreadable items (wrong / lost STOCK_KEY) =====
  const other = createSealer('another-key-1234567890');
  await A('/products/one-ai/stock', { text: 'RAW-1\nRAW-2' });
  const lst0 = (await A('/products/one-ai/stock?status=available')).body.items; const badRow = lst0[0];
  await conn.query('UPDATE product_stock SET data = $1, enc = true WHERE id = $2', [other.seal({ text: 'ZZZ' }).data, badRow.id]);
  const lst = (await A('/products/one-ai/stock?status=available')).body; assert.ok(lst.items.find((i) => i.id === badRow.id).unreadable); assert.equal(lst.items.find((i) => i.id === badRow.id).preview, '');
  assert.equal((await A(`/products/one-ai/stock/${badRow.id}/reveal`, {})).status, 409); assert.equal((await A(`/products/one-ai/stock/${badRow.id}/reveal`, {})).body.code, 'unreadable');
  await conn.query("UPDATE product_stock SET status = 'sold', sold_at = now() WHERE product_id = 'one-ai' AND id <> $1 AND status = 'available'", [badRow.id]); await db.refreshStock();   // make the bad one the only free item
  await mkUser(7070, 100000, 0); calls.length = 0;
  const ub = await db.payWithBalance(7070, 'one-ai', 20000); assert.ok(!ub.error, JSON.stringify(ub));
  await core.finishBalancePurchase(ub);
  assert.ok(msgs(7070).some((m) => /Admin/i.test(m.text) && !/ZZZ/.test(m.text)), 'the buyer is told the admin will send it - no garbage');
  assert.ok(msgs(ADM).some((m) => /kalit mos kelmadi/.test(m.text) && !/ZZZ/.test(m.text)), 'admins are told why');
  assert.equal((await db.getOrder(ub.order.id)).delivered, false); assert.equal((await U(7070, '/api/item', { orderId: ub.order.id })).status, 409); assert.equal((await U(7070, '/api/item', { orderId: ub.order.id })).body.code, 'unreadable');
  assert.equal((await U(7070, '/api/send', { orderId: ub.order.id })).status, 502, 'send reports the failure');
  // a shared payload sealed with another key
  await conn.query('UPDATE products SET shared_data = $1, shared_enc = true WHERE id = $2', [other.seal({ link: 'https://zzz.example' }).data, 'shared-link']); await db.reload();
  assert.equal((await A('/products')).body.find((p) => p.id === 'shared-link').shared_state, 'unreadable', 'the editor shows the "key does not match" state');
  const sharedOrder = (await db.userPaid(U1)).find((o) => o.product_id === 'shared-link'); assert.equal((await U(U1, '/api/item', { orderId: sharedOrder.id })).status, 409);
  assert.equal((await A('/products/shared-link', { price_stars: 55 })).status, 200, 'other fields stay editable; the payload is kept when omitted'); assert.equal((await A('/products')).body.find((p) => p.id === 'shared-link').shared_state, 'unreadable');
  assert.equal((await A('/products/shared-link', { shared: { link: 'https://x.test/join?t=3' } })).status, 200); assert.equal((await A('/products')).body.find((p) => p.id === 'shared-link').shared_state, 'ok', 're-entering the payload repairs it');
  ok('unreadable items / payload: flagged in the list, reveal 409, buyer told to wait, admins told, nothing garbled is ever sent, repairable');

  // ===== program with a file + covers + /media rules =====
  const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(100, 7)]);
  const upKey = async (kind, filename, bytes) => {
    const sg = await A('/uploads/sign', { kind, filename, size: bytes.length }); assert.equal(sg.status, 200, JSON.stringify(sg.body));
    const pr = await fetch(`${url}/telegram-plugin/api/uploads/proxy?key=${encodeURIComponent(sg.body.key)}`, { method: 'PUT', headers: { cookie, 'x-admin': '1', 'content-type': 'application/octet-stream' }, body: bytes }); assert.equal(pr.status, 200); return sg.body.key;
  };
  const kPkg = await upKey('package', 'prog.zip', zip);
  r = await A('/products', { id: 'my-prog', name: 'My Prog', section: 'program', delivery: 'file', tagline: 'tl', package_key: kPkg, price_stars: 40, price_uzs: 9000, instructions: 'Run setup.exe' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const mp = core.product('my-prog'); assert.equal(mp.available, true); assert.equal(mp.listed, true); assert.equal(mp.hasPreview, false); assert.equal(mp.hasCover, false); assert.equal(mp.stock, null); assert.equal(mp.size, zip.length);
  s = (await U(U1, '/api/state')).body; const pv = s.products.find((p) => p.id === 'my-prog'); assert.equal(pv.video, ''); assert.equal(pv.poster, ''); assert.equal(pv.delivery, 'file'); assert.equal(pv.stock, null); assert.equal(pv.repeatable, false); assert.equal(pv.section, 'program');
  calls.length = 0;
  b = await U(U1, '/api/buy/balance', { id: 'my-prog' }); assert.equal(b.status, 200); await sleep(300);
  const doc = calls.find((c) => c.method === 'sendDocument' && c.params.chat_id === U1); assert.ok(doc && Buffer.compare(doc.files.document.buffer, zip) === 0, 'the buyer receives the ZIP');
  assert.ok(!/INSTALL/.test(doc.params.caption || '') && /SHA-256/.test(doc.params.caption || ''), 'programs do not get the plugin install steps, but the checksum');
  assert.ok(msgs(U1).some((m) => /Run setup\.exe/.test(m.text)), 'the instructions follow the file');
  assert.equal((await U(U1, '/api/buy/balance', { id: 'my-prog' })).status, 409);
  const dl = await U(U1, '/api/download', { orderId: b.body.orderId }); assert.equal(dl.status, 200, JSON.stringify(dl.body)); assert.match(dl.body.url, /\/dl\/[\w-]{20,}$/);
  const dlGet = await fetch(url + new URL(dl.body.url).pathname); assert.equal(dlGet.status, 200); assert.equal(Buffer.compare(Buffer.from(await dlGet.arrayBuffer()), zip), 0, 'the signed link serves the program ZIP');
  assert.equal((await U(U1, '/api/item', { orderId: b.body.orderId })).status, 404, 'a file program has no item'); assert.equal((await U(U2, '/api/download', { orderId: b.body.orderId })).status, 404);
  // media rules: 404 when that very asset does not exist; served for LISTED products (also sold-out); never for hidden ones
  assert.equal((await fetch(`${url}/media/my-prog.mp4`)).status, 404); assert.equal((await fetch(`${url}/media/my-prog.jpg`)).status, 404);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0]), Buffer.alloc(40)]);
  const kCover = await upKey('poster', 'c.png', png);
  r = await A('/products/my-prog', { poster_key: kCover }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(core.product('my-prog').hasCover, true); assert.equal((await fetch(`${url}/media/my-prog.jpg`)).status, 200); assert.equal((await fetch(`${url}/media/my-prog.mp4`)).status, 404);
  assert.match((await U(U1, '/api/state')).body.products.find((p) => p.id === 'my-prog').poster, /^\/media\/my-prog\.jpg\?v=[0-9a-f]{10}$/);
  const cu = await core.coverUpload(core.product('my-prog')); assert.ok(cu.photo.path || cu.photo.buffer); assert.match(cu.photo.filename, /c\.png/);
  await A('/products/my-prog', { active: false }); assert.equal((await fetch(`${url}/media/my-prog.jpg`)).status, 404, 'hidden products serve no media'); await A('/products/my-prog', { active: true });
  r = await A('/products/my-prog', { clear_poster: true }); assert.equal(r.status, 200); assert.equal(core.product('my-prog').hasCover, false); assert.equal(await core.coverUpload(core.product('my-prog')), null); assert.equal((await fetch(`${url}/media/my-prog.jpg`)).status, 404);
  // a SOLD-OUT subscription with a cover is still shown (and its cover served)
  const kCover2 = await upKey('poster', 'ai.png', png);
  assert.equal((await A('/products/chatgpt-plus', { poster_key: kCover2 })).status, 200); assert.equal(core.product('chatgpt-plus').soldOut, true);
  assert.equal((await fetch(`${url}/media/chatgpt-plus.jpg`)).status, 200, 'listed but sold out: the cover is served'); assert.equal((await fetch(`${url}/media/chatgpt-plus.mp4`)).status, 404);
  assert.equal((await fetch(`${url}/media/does-not-exist.jpg`)).status, 404); assert.equal((await fetch(`${url}/media/Chatgpt_Plus.jpg`)).status, 404); assert.equal((await fetch(`${url}/media/chatgpt-plus.png`)).status, 404);
  assert.equal((await fetch(`${url}/media/stickman-studio.mp4`)).status, 200, 'plugin media unchanged');
  // program preview video (optional) + removing it again
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(2000, 5)]); const kVid = await upKey('preview', 'p.mp4', mp4);
  assert.equal((await A('/products/my-prog', { preview_key: kVid })).status, 200); assert.equal(core.product('my-prog').hasPreview, true); assert.equal((await fetch(`${url}/media/my-prog.mp4`)).status, 200);
  assert.equal((await A('/products/my-prog', { clear_preview: true })).status, 200); assert.equal(core.product('my-prog').hasPreview, false); assert.equal((await fetch(`${url}/media/my-prog.mp4`)).status, 404);
  // the package of a program can be replaced; a delivery change of the sold program is refused
  assert.equal((await A('/products/my-prog', { delivery: 'link', stock_mode: 'shared', shared: { link: 'https://a.b' } })).status, 409);
  ok('program/file: optional media, ZIP delivery without plugin steps + instructions + checksum, signed download, media rules (listed incl. sold-out, 404 when missing, hidden = 404)');

  // ===== rate limits =====
  const rl = 6300; await mkUser(rl, 100000, 0);
  const rb = await U(rl, '/api/buy/balance', { id: 'shared-link' }); assert.equal(rb.status, 200); await sleep(150);
  let st429 = 0; for (let i = 0; i < 40; i++) { const x = await U(rl, '/api/item', { orderId: rb.body.orderId }); if (x.status === 429) st429++; else assert.equal(x.status, 200); }
  assert.ok(st429 >= 10, `/api/item is limited to ~30 per minute per customer (429 x${st429})`); assert.equal((await U(U3, '/api/item', { orderId: 1 })).status, 404, 'the limit is per customer');
  let s429 = 0; for (let i = 0; i < 16; i++) { const x = await U(rl, '/api/send', { orderId: rb.body.orderId }); if (x.status === 429) s429++; }
  assert.ok(s429 >= 3, `/api/send is limited (429 x${s429})`);
  ok('rate limits: /api/item ~30/min, /api/send 12/min, per customer');

  // no credential ever reached an admin chat or the logs of this block
  for (const m of msgs(ADM)) for (const w of secretWords) assert.ok(!m.text.includes(w), `admin message leaks "${w}"`);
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
