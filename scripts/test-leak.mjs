// Credential-leak test. Usage: node scripts/test-leak.mjs
// AI accounts / links / keys are bought through EVERY route (bot Stars, Stars wallet, balance, card + admin approval, /grant,
// Mini App Stars / wallet / balance / card, admin API grant / approve, re-delivery in all forms, failures, refunds, NO_STOCK, unreadable items).
// Every credential carries a unique canary token (LKT + 12 hex). The test then proves that a token appears ONLY in
//   - the protected message sent to the buyer who owns that item (protect_content = true),
//   - the owner's POST /api/item response and the admin's explicit stock "reveal" response,
// and NOWHERE else: not in /api/state, any database table in plain text (the stock is sealed), the events / balance_tx / orders tables,
// the admin lists, any admin notification, any other user's messages, any other HTTP response, or the console output.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';
import { createHttp } from '../src/http.mjs';
import { createAdmin } from '../src/admin.mjs';
import { createStorage } from '../src/storage.mjs';
import { createSealer } from '../src/secrets.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
// ---------- console capture: every line the server code prints during the run ----------
const consoleLines = [];
for (const lvl of ['log', 'info', 'warn', 'error', 'debug']) {
  console[lvl] = (...a) => { consoleLines.push(`[${lvl}] ${a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: 6, breakLength: Infinity }))).join(' ')}`); };
}
let n = 0; const ok = (s) => out(`ok ${++n} ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 4000) {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) assert.fail(`timeout waiting for ${what}`); await sleep(25); }
}

// ---------- canaries ----------
const TOKEN_RE = /LKT[0-9a-f]{12}/g;
const mint = () => `LKT${crypto.randomBytes(6).toString('hex')}`;
const allTokens = new Set();
const T = () => { const t = mint(); allTokens.add(t); return t; };
const tokensIn = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? String(x) : x)); return [...new Set(s.match(TOKEN_RE) || [])]; };
const account = () => { const l = T(); const p = T(); const nt = T(); return { login: `${l}@leak.test`, password: `Pw<${p}>&"'x:y`, note: `n ${nt}`, tokens: [l, p, nt] }; };
const accLine = (a) => `${a.login}|${a.password}|${a.note}`;

// ---------- server under test ----------
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'leak-test-stock-key-0123456789' });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-leak-'));
const storage = createStorage({ r2: null, dataDir: tmp });
const ADMIN = 9001;
const calls = [];
let failProtected = 0;
let refundOk = true;
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files: files ? Object.keys(files) : null });
  if (method === 'getMe') return { username: 'testbot' };
  if (method === 'sendMessage' && params.protect_content && failProtected > 0) { failProtected--; throw new Error('sendMessage: Forbidden: bot was blocked by the user'); }
  if (method === 'refundStarPayment') { if (!refundOk) throw new Error('refundStarPayment: refund denied'); return true; }
  if (method === 'createInvoiceLink') return 'https://t.me/$leak-invoice';
  if (method === 'sendDocument') return { message_id: 1, document: { file_id: 'd' } };
  if (method === 'sendPhoto') return { message_id: 1, photo: [{ file_id: 'small' }, { file_id: 'big' }] };
  return { message_id: 1 };
} };
const env = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: String(ADMIN), PUBLIC_URL: 'https://example.test' };
const core = createCore({ db, tg, env, root, storage }); await core.init();
const bot = createBot({ db, tg, core, env }); await bot.init();
const admin = createAdmin({ db, core, tg, env, root });
const server = createHttp({ db, core, bot, env, root, admin });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;

// ---------- HTTP helpers (every response body is recorded for the final sweep) ----------
const httpLog = [];   // { who, path, status, text, allowed }
const lr = await fetch(url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'boss', password: 'correct-horse-battery' }) });
assert.equal(lr.status, 200);
const cookie = lr.headers.get('set-cookie').split(';')[0];
// allowed = this endpoint legitimately returns the credentials (owner's /api/item, admin's explicit reveal)
async function A(p, body, allowed = false) {
  const r = await fetch(url + '/telegram-plugin/api' + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  httpLog.push({ who: 'admin', path: p, status: r.status, text, allowed });
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, body: json, text };
}
async function U(uid, p, body, allowed = false) {
  const r = await fetch(url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dev-user': String(uid), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  httpLog.push({ who: `user ${uid}`, path: p, status: r.status, text, allowed });
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, body: json, text, headers: r.headers };
}

// ---------- bot helpers ----------
let uid = 0; const seen = new Set();
const USER = (id, name) => ({ id, first_name: name, username: name.toLowerCase(), is_bot: false });
const prep = async (from) => { if (seen.has(from.id)) return; seen.add(from.id); await db.touchUser({ ...from, language_code: 'uz' }); await db.setLang(from.id, 'uz'); };
const msg = async (from, text, extra = {}) => { await prep(from); return bot.handle({ update_id: ++uid, message: { message_id: uid, chat: { id: from.id, type: 'private' }, from, text, ...extra } }); };
const cbq = async (from, data, message) => { await prep(from); return bot.handle({ update_id: ++uid, callback_query: { id: 'c' + uid, from, data, message: message || { message_id: 5, chat: { id: from.id }, text: 'x', photo: [{}] } } }); };
const preCheckout = async (from, orderId, amount) => bot.handle({ update_id: ++uid, pre_checkout_query: { id: 'pq' + uid, from, currency: 'XTR', total_amount: amount, invoice_payload: `o:${orderId}` } });
const pay = (from, orderId, charge) => msg(from, '', { successful_payment: { invoice_payload: `o:${orderId}`, telegram_payment_charge_id: charge, currency: 'XTR' } });
const mark = () => calls.length;
const since = (i, fn = () => true) => calls.slice(i).filter(fn);
const toChat = (id) => (c) => c.params.chat_id === id;
const protectedTo = (id, i) => since(i, (c) => c.method === 'sendMessage' && c.params.chat_id === id && c.params.protect_content === true);
const adminCardApprove = async (i) => {
  const rv = since(i, (c) => c.method === 'sendPhoto' && c.params.chat_id === ADMIN).at(-1);
  assert.ok(rv, 'receipt forwarded to the admin');
  const ap = rv.params.reply_markup.inline_keyboard.flat().find((b) => /^ap:/.test(b.callback_data));
  assert.ok(ap, 'approve button');
  return ap.callback_data;
};

// ---------- fixtures: everything created through the real admin API ----------
const accs = Array.from({ length: 20 }, account);        // ai-acc stock
const keys = Array.from({ length: 4 }, () => ({ text: `KEY-${T()}-${T()}` }));
const sharedLink = `https://leak.test/join/${T()}?auth=${T()}`;
const sharedKey = `SHARED-${T()}`;
const sharedNote = `n ${T()}`;
const instrToken = 'Kirish: https://leak.test/how?x=1';   // instructions are NOT credentials; they legitimately travel to buyers and admins
let r = await A('/products', { id: 'ai-acc', name: 'ChatGPT <Plus> & Co', section: 'ai', delivery: 'account', stock_mode: 'unique', duration: '1 oy', instructions: instrToken, category: 'Chat', price_stars: 100, price_uzs: 20000 });
assert.equal(r.status, 200, r.text);
const junk = `${T()} no separator here`;   // an invalid pasted line that carries a canary: it must never be echoed back or logged
const dupe = accs[0];
const addRes = r = await A('/products/ai-acc/stock', { text: [...accs.map(accLine), accLine(dupe), junk].join('\r\n') });
assert.equal(r.status, 200, r.text); assert.equal(r.body.added, accs.length); assert.equal(r.body.duplicates, 1); assert.deepEqual(r.body.invalid.map((x) => x.line), [accs.length + 2]);
r = await A('/products', { id: 'ai-key', name: 'Claude Key', section: 'ai', delivery: 'text', stock_mode: 'unique', duration: '3 oy', price_stars: 50, price_uzs: 10000 });
assert.equal(r.status, 200, r.text);
r = await A('/products/ai-key/stock', { text: keys.map((k) => k.text).join('\n---\n') });
assert.equal(r.status, 200, r.text); assert.equal(r.body.added, keys.length);
r = await A('/products', { id: 'ai-link', name: 'Gemini Link', section: 'ai', delivery: 'link', stock_mode: 'shared', shared: { link: sharedLink, note: sharedNote }, duration: '3 oy', price_stars: 40, price_uzs: 8000 });
assert.equal(r.status, 200, r.text);
r = await A('/products', { id: 'prog-key', name: 'Prog Key', section: 'program', delivery: 'text', stock_mode: 'shared', shared: { text: sharedKey }, tagline: 'tl', price_stars: 30, price_uzs: 6000 });
assert.equal(r.status, 200, r.text);
r = await A('/products', { id: 'ai-last', name: 'Last One', section: 'ai', delivery: 'text', stock_mode: 'unique', price_stars: 30, price_uzs: 6000 });
assert.equal(r.status, 200, r.text);
const lastItem = { text: `LAST-${T()}` };
r = await A('/products/ai-last/stock', { text: lastItem.text }); assert.equal(r.body.added, 1);
r = await A('/products', { id: 'ai-sealed', name: 'Wrong Key', section: 'ai', delivery: 'text', stock_mode: 'unique', price_stars: 30, price_uzs: 6000 });
assert.equal(r.status, 200, r.text);
const wrongKeyItem = `WRONGKEY-${T()}`;
await db.refreshStock();
// a row that CLAIMS the current key (kid) but cannot be opened (damaged / tampered): the delivery-time safety net. (Rows sealed with another key are not sold at all: see test-backend-fixes.)
await conn.query('INSERT INTO product_stock (product_id, data, enc, kid, fp, status) VALUES ($1,$2,true,$3,$4,\'available\')', ['ai-sealed', createSealer('some-other-key-9876543210').seal({ text: wrongKeyItem }).data, db.sealer.kid, crypto.randomBytes(16).toString('hex')]);
await db.refreshStock();
const sharedTokens = { 'ai-link': tokensIn([sharedLink, sharedNote]), 'prog-key': tokensIn(sharedKey) };
await db.setSetting('card_text', 'Karta: 8600 0000 0000 0000');
assert.equal(core.product('ai-acc').stock.available, accs.length);
ok(`fixtures through the admin API: ${accs.length} accounts, ${keys.length} keys, 2 shared payloads, ${allTokens.size} canary tokens; invalid pasted line not echoed`);
assert.ok(!addRes.text.includes(junk.slice(0, 15)), 'the rejected line is not echoed back');

// ---------- the buyers ----------
const NAMES = ['Ann', 'Bob', 'Cid', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jon', 'Kim', 'Lee', 'Max', 'Nia', 'Oto', 'Pam', 'Quin', 'Rex'];
const buyer = {}; NAMES.forEach((nm, i) => { buyer[nm] = USER(1001 + i, nm); });
const admUser = USER(ADMIN, 'Admin');
for (const u of [...Object.values(buyer), admUser]) {
  await prep(u);
  await db.creditBalance(u.id, 1_000_000, 'admin', 'test'); await db.creditStars(u.id, 5000, 'admin', 'test');
}
// userPaid() is newest first: 'latest' (default) or 'first' = the customer's oldest paid order of that product
const orderOf = async (userId, productId, which = 'latest') => { const l = (await db.userPaid(userId)).filter((o) => o.product_id === productId); return which === 'first' ? l.at(-1) : l[0]; };
const sold = []; // { route, user, order }
async function expectDelivered(route, user, order, i) {
  assert.ok(order, `${route}: paid order exists`);
  assert.equal(order.status, 'paid', `${route}: order paid`);
  const item = await db.itemFor(order); assert.ok(item.fields, `${route}: item bound to the order`);
  await until(async () => (await db.getOrder(order.id)).delivered, `${route}: delivered flag`);
  const msgs = protectedTo(user.id, i);
  assert.ok(msgs.length >= 1, `${route}: protected message sent to the buyer`);
  const want = tokensIn(item.fields);
  assert.ok(want.length >= 1, `${route}: item has canary tokens`);
  assert.ok(msgs.some((m) => want.every((t) => m.params.text.includes(t))), `${route}: buyer got ALL tokens of its own item in one protected message`);
  sold.push({ route, user, order });
}

// ===== routes =====
let i0;
// R1 bot Stars invoice -> pre-checkout -> successful_payment
i0 = mark(); await cbq(buyer.Ann, 'bs:ai-acc');
let inv = since(i0, (c) => c.method === 'sendInvoice').at(-1); assert.ok(inv, 'invoice');
let oid = Number(/^o:(\d+)$/.exec(inv.params.payload)[1]);
await preCheckout(buyer.Ann, oid, 100); await pay(buyer.Ann, oid, 'CHG-ANN');
await expectDelivered('bot Stars', buyer.Ann, await orderOf(buyer.Ann.id, 'ai-acc'), i0);
// R2 bot Stars wallet
i0 = mark(); await cbq(buyer.Bob, 'bw:ai-acc'); await expectDelivered('bot wallet', buyer.Bob, await orderOf(buyer.Bob.id, 'ai-acc'), i0);
// R3 bot balance
i0 = mark(); await cbq(buyer.Cid, 'bb:ai-acc'); await expectDelivered('bot balance', buyer.Cid, await orderOf(buyer.Cid.id, 'ai-acc'), i0);
// R4 bot card -> receipt -> admin presses approve
i0 = mark(); await cbq(buyer.Dee, 'bc:ai-acc');
await msg(buyer.Dee, '', { photo: [{ file_id: 'rcpt-dee' }] });
await cbq(admUser, await adminCardApprove(i0), { message_id: 77, chat: { id: ADMIN }, caption: 'c', photo: [{}] });
await expectDelivered('bot card + admin button', buyer.Dee, await orderOf(buyer.Dee.id, 'ai-acc'), i0);
// R5 admin /grant in the bot
i0 = mark(); await msg(admUser, `/grant ${buyer.Eve.id} ai-acc`); await expectDelivered('bot /grant', buyer.Eve, await orderOf(buyer.Eve.id, 'ai-acc'), i0);
// R6 Mini App balance
i0 = mark(); let b = await U(buyer.Fay.id, '/api/buy/balance', { id: 'ai-acc' }); assert.equal(b.status, 200, b.text);
await expectDelivered('Mini App balance', buyer.Fay, await db.getOrder(b.body.orderId), i0);
// R7 Mini App wallet
i0 = mark(); b = await U(buyer.Gus.id, '/api/buy/wallet', { id: 'ai-acc' }); assert.equal(b.status, 200, b.text);
await expectDelivered('Mini App wallet', buyer.Gus, await db.getOrder(b.body.orderId), i0);
// R8 Mini App Stars invoice, paid in Telegram
i0 = mark(); b = await U(buyer.Hal.id, '/api/buy/stars', { id: 'ai-acc' }); assert.equal(b.status, 200, b.text);
await preCheckout(buyer.Hal, b.body.orderId, 100); await pay(buyer.Hal, b.body.orderId, 'CHG-HAL');
await expectDelivered('Mini App Stars', buyer.Hal, await db.getOrder(b.body.orderId), i0);
// R9 Mini App card -> receipt in the bot -> admin API approve
i0 = mark(); b = await U(buyer.Ivy.id, '/api/buy/card', { id: 'ai-acc' }); assert.equal(b.status, 200, b.text);
await msg(buyer.Ivy, '', { photo: [{ file_id: 'rcpt-ivy' }] });
r = await A(`/orders/${b.body.orderId}/approve`, {}); assert.equal(r.status, 200, r.text);
await expectDelivered('Mini App card + admin API approve', buyer.Ivy, await db.getOrder(b.body.orderId), i0);
// R10 admin API grant
i0 = mark(); r = await A(`/users/${buyer.Jon.id}/grant`, { product: 'ai-acc' }); assert.equal(r.status, 200, r.text);
await expectDelivered('admin API grant', buyer.Jon, await orderOf(buyer.Jon.id, 'ai-acc'), i0);
// R11 other kinds: unique key (bot balance), shared link (Mini App balance), shared program key (bot balance)
i0 = mark(); await cbq(buyer.Kim, 'bb:ai-key'); await expectDelivered('unique key, bot balance', buyer.Kim, await orderOf(buyer.Kim.id, 'ai-key'), i0);
i0 = mark(); b = await U(buyer.Lee.id, '/api/buy/balance', { id: 'ai-link' }); assert.equal(b.status, 200, b.text);
{ await until(async () => (await db.getOrder(b.body.orderId))?.delivered, 'shared link delivered'); assert.ok(protectedTo(buyer.Lee.id, i0).some((m) => m.params.text.includes(sharedTokens['ai-link'][0]))); }
i0 = mark(); await cbq(buyer.Lee, 'bb:prog-key'); await until(async () => (await orderOf(buyer.Lee.id, 'prog-key'))?.delivered, 'shared program key delivered');
assert.ok(protectedTo(buyer.Lee.id, i0).some((m) => m.params.text.includes(sharedTokens['prog-key'][0])));
// the SAME customer buys the same account product again (repeatable) through the bot and the Mini App
i0 = mark(); await cbq(buyer.Ann, 'bb:ai-acc'); await expectDelivered('repeat purchase (bot balance)', buyer.Ann, await orderOf(buyer.Ann.id, 'ai-acc'), i0);
i0 = mark(); b = await U(buyer.Ann.id, '/api/buy/wallet', { id: 'ai-acc' }); assert.equal(b.status, 200, b.text);
await expectDelivered('repeat purchase (Mini App wallet)', buyer.Ann, await db.getOrder(b.body.orderId), i0);
ok(`bought through ${sold.length + 3} routes: bot Stars / wallet / balance / card+button / grant, Mini App balance / wallet / Stars / card+API approve, API grant, key, shared link, shared key, repeats`);

// ===== re-delivery in every form =====
{
  const o = await orderOf(buyer.Ann.id, 'ai-acc', 'first');
  const want = tokensIn((await db.itemFor(o)).fields);
  // Mini App: item on demand (the legitimate sink), re-send through the bot
  const it = await U(buyer.Ann.id, '/api/item', { orderId: o.id }, true);
  assert.equal(it.status, 200, it.text); assert.equal(it.headers.get('cache-control'), 'no-store');
  assert.deepEqual(tokensIn(it.body.fields).sort(), want.sort());
  i0 = mark(); r = await U(buyer.Ann.id, '/api/send', { orderId: o.id }); assert.equal(r.status, 200, r.text);
  assert.ok(protectedTo(buyer.Ann.id, i0).some((m) => want.every((t) => m.params.text.includes(t))), '/api/send re-delivers the same item, protected');
  // bot: Ma'lumotlarim (dl:), purchases list (dm:), admin redeliver
  i0 = mark(); await cbq(buyer.Ann, `dl:${o.id}`); assert.ok(protectedTo(buyer.Ann.id, i0).some((m) => want.every((t) => m.params.text.includes(t))));
  i0 = mark(); await cbq(buyer.Ann, `dm:${o.id}`, { message_id: 301, chat: { id: buyer.Ann.id }, text: 'list' }); assert.ok(protectedTo(buyer.Ann.id, i0).some((m) => want.every((t) => m.params.text.includes(t))));
  i0 = mark(); r = await A(`/orders/${o.id}/redeliver`, {}); assert.equal(r.status, 200, r.text);
  assert.ok(protectedTo(buyer.Ann.id, i0).some((m) => want.every((t) => m.params.text.includes(t))), 'admin re-delivery goes to the buyer');
  assert.ok(!since(i0, toChat(ADMIN)).some((c) => tokensIn(c).length), 'admin re-delivery trigger does not copy credentials to the admin');
  // other users cannot read it
  for (const other of [buyer.Bob, buyer.Pam]) {
    const x = await U(other.id, '/api/item', { orderId: o.id }); assert.equal(x.status, 404, x.text);
    const y = await U(other.id, '/api/send', { orderId: o.id }); assert.equal(y.status, 404, y.text);
    const z = await U(other.id, '/api/download', { orderId: o.id }); assert.equal(z.status, 404, z.text);
  }
  i0 = mark(); await cbq(buyer.Bob, `dm:${o.id}`, { message_id: 302, chat: { id: buyer.Bob.id }, text: 'list' });
  await cbq(buyer.Bob, `dl:${o.id}`);
  assert.ok(!since(i0, toChat(buyer.Bob.id)).some((c) => want.some((t) => JSON.stringify(c.params).includes(t))), 'a stranger pressing dm:/dl: of somebody else\'s order gets nothing');
  assert.equal((await U(buyer.Ann.id, '/api/item', { orderId: 'abc' })).status, 404);
  assert.equal((await U(buyer.Ann.id, '/api/item', {})).status, 404);
  // the other HTTP owners read their own item
  for (const s of sold.filter((x) => /^Mini App/.test(x.route))) {
    const item = (await db.itemFor(s.order)).fields;
    const got = await U(s.user.id, '/api/item', { orderId: s.order.id }, true);
    assert.equal(got.status, 200, `${s.route}: ${got.text}`); assert.deepEqual(tokensIn(got.body.fields).sort(), tokensIn(item).sort());
  }
  // usage tracking the Mini App sends when the customer looks at / copies the data (values are never part of it)
  r = await U(buyer.Ann.id, '/api/track', { sid: 'leak1', events: [{ n: 'item_view', t: 'ai-acc', ago: 0 }, { n: 'item_copy', t: 'ai-acc', ago: 0 }, { n: 'section', t: 'ai', ago: 0 }] });
  assert.equal(r.status, 200, r.text);
  ok('re-delivery: /api/item, /api/send, dl:, dm:, admin redeliver all hand the SAME item to its owner only; strangers get 404 / nothing');
}

// ===== failure paths =====
{
  // Telegram refuses the protected message (customer blocked the bot): order stays undelivered, admins are told WITHOUT credentials, redeliver works
  failProtected = 1; i0 = mark();
  b = await U(buyer.Max.id, '/api/buy/balance', { id: 'ai-acc' }); assert.equal(b.status, 200, b.text);
  await until(async () => since(i0, (c) => c.method === 'sendMessage' && c.params.chat_id === ADMIN && /yetkazilmadi/.test(c.params.text)).length, 'admin told about the failed delivery');
  const failed = await db.getOrder(b.body.orderId); assert.equal(failed.delivered, false);
  assert.ok(!since(i0, toChat(ADMIN)).some((c) => tokensIn(c).length), 'failed-delivery alert carries no credentials');
  i0 = mark(); r = await A(`/orders/${failed.id}/redeliver`, {}); assert.equal(r.status, 200, r.text);
  await expectDelivered('admin redeliver after Telegram failure', buyer.Max, await db.getOrder(failed.id), i0);

  // sold-out race: the Stars invoice holder loses the item, pays anyway -> NO_STOCK -> automatic refund; admins told without the item
  i0 = mark(); await cbq(buyer.Nia, 'bs:ai-last');
  inv = since(i0, (c) => c.method === 'sendInvoice').at(-1); oid = Number(/^o:(\d+)$/.exec(inv.params.payload)[1]);
  await db.releaseStock(oid);
  await cbq(buyer.Oto, 'bb:ai-last');
  assert.ok(protectedTo(buyer.Oto.id, i0).some((m) => m.params.text.includes(lastItem.text)), 'the winner got the last item');
  await pay(buyer.Nia, oid, 'CHG-NIA');
  assert.equal((await db.getOrder(oid)).status, 'refunded');
  assert.ok(since(i0, (c) => c.method === 'refundStarPayment').length === 1, 'Stars refunded');
  assert.ok(!since(i0, toChat(buyer.Nia.id)).some((c) => c.params.text && c.params.text.includes(lastItem.text)), 'the loser never sees the winner\'s item');
  assert.ok(since(i0, toChat(ADMIN)).some((c) => /Zaxira/.test(c.params.text || '')), 'admins told about the empty shelf');

  // the same, but the refund fails -> parked in review
  refundOk = false;
  await A('/products/ai-last/stock', { text: `LAST2-${T()}` });
  i0 = mark(); await cbq(buyer.Pam, 'bs:ai-last');
  inv = since(i0, (c) => c.method === 'sendInvoice').at(-1); const oid2 = Number(/^o:(\d+)$/.exec(inv.params.payload)[1]);
  await db.releaseStock(oid2); await cbq(buyer.Quin, 'bb:ai-last');
  await pay(buyer.Pam, oid2, 'CHG-PAM'); refundOk = true;
  assert.equal((await db.getOrder(oid2)).status, 'review');

  // an item sealed with another key: never sent, buyer told the admin will send it, admin told why - no content anywhere
  i0 = mark(); await cbq(buyer.Rex, 'bb:ai-sealed');
  await until(async () => since(i0, (c) => c.method === 'sendMessage' && c.params.chat_id === ADMIN && /kalit mos kelmadi/.test(c.params.text || '')).length, 'admin told about the unreadable item');
  const bad = await orderOf(buyer.Rex.id, 'ai-sealed'); assert.equal(bad.delivered, false);
  r = await U(buyer.Rex.id, '/api/item', { orderId: bad.id }); assert.equal(r.status, 409, r.text); assert.equal(r.body.code, 'unreadable');

  // card receipt rejected by the admin (API), then an Stars order refunded by the admin (API)
  i0 = mark(); await cbq(buyer.Quin, 'bc:ai-acc'); await msg(buyer.Quin, '', { photo: [{ file_id: 'rcpt-quin' }] });
  const cardOrder = (await db.latestAwaiting?.(buyer.Quin.id)) || null;
  const pend = (await conn.query("SELECT id FROM orders WHERE user_id = $1 AND product_id = 'ai-acc' AND status = 'review' ORDER BY id DESC LIMIT 1", [buyer.Quin.id]))[0];
  assert.ok(pend || cardOrder, 'card order in review');
  r = await A(`/orders/${(pend || cardOrder).id}/reject`, {}); assert.equal(r.status, 200, r.text);
  i0 = mark(); await cbq(buyer.Rex, 'bs:ai-acc');
  inv = since(i0, (c) => c.method === 'sendInvoice').at(-1); const oid3 = Number(/^o:(\d+)$/.exec(inv.params.payload)[1]);
  await preCheckout(buyer.Rex, oid3, 100); await pay(buyer.Rex, oid3, 'CHG-REX');
  await expectDelivered('bot Stars (later refunded)', buyer.Rex, await db.getOrder(oid3), i0);
  r = await A(`/orders/${oid3}/refund`, {}); assert.equal(r.status, 200, r.text);
  assert.equal((await db.getOrder(oid3)).status, 'refunded');
  ok('failure paths: blocked bot, NO_STOCK refund (ok / failing), unreadable item, rejected receipt, admin refund - no credential in any alert');
}

// ===== sold-out / low stock alerts =====
{
  const left = core.product('ai-acc').stock.available;
  assert.ok(left >= 0);
  // drain what is left so the "sold out" and "low stock" admin alerts fire
  for (let k = 0; k < left; k++) { const u = USER(5000 + k, `Z${k}`); await prep(u); await db.creditBalance(u.id, 100000, 'admin', 't'); i0 = mark(); await cbq(u, 'bb:ai-acc'); await until(async () => (await orderOf(u.id, 'ai-acc'))?.delivered, 'drain delivery'); }
  assert.equal(core.product('ai-acc').soldOut, true);
  assert.ok(calls.some((c) => c.params.chat_id === ADMIN && /Zaxira (tugadi|kam)/.test(c.params.text || '')), 'stock alerts reached the admin');
  ok('stock alerts (low / sold out) reached the admins');
}

// ===== sweeps =====
// ownership: which tokens may each buyer see?
const ownedBy = new Map();   // userId -> Set(tokens)
const addOwned = (u, ts) => { if (!ownedBy.has(u)) ownedBy.set(u, new Set()); ts.forEach((t) => ownedBy.get(u).add(t)); };
const stockRows = await conn.query("SELECT ps.id, ps.product_id, o.user_id FROM product_stock ps JOIN orders o ON o.id = ps.order_id WHERE ps.status = 'sold'");
for (const row of stockRows) { const rv = await db.revealStock(row.product_id, row.id); if (rv.fields) addOwned(Number(row.user_id), tokensIn(rv.fields)); }
const paidShared = await conn.query("SELECT user_id, product_id FROM orders WHERE status IN ('paid','refunded') AND product_id IN ('ai-link','prog-key')");
for (const row of paidShared) addOwned(Number(row.user_id), sharedTokens[row.product_id]);
assert.ok(ownedBy.size >= 15, `ownership map covers the buyers (${ownedBy.size})`);

// S1 Telegram traffic: the only messages with a token are protected deliveries to the owner of exactly those tokens
{
  let withTokens = 0;
  for (const c of calls) {
    const found = tokensIn({ method: c.method, params: c.params });
    if (!found.length) continue;
    withTokens++;
    const to = c.params.chat_id;
    const label = `${c.method} -> ${to}: ${JSON.stringify(c.params).slice(0, 140)}`;
    assert.notEqual(to, ADMIN, `credential sent to an admin chat: ${label}`);
    assert.ok(to !== undefined && ownedBy.has(Number(to)), `credential sent to a chat that owns nothing: ${label}`);
    assert.equal(c.method, 'sendMessage', `credential in a non-protected method: ${label}`);
    assert.equal(c.params.protect_content, true, `credential message without protect_content: ${label}`);
    for (const t of found) assert.ok(ownedBy.get(Number(to)).has(t), `buyer ${to} received a token of somebody else's item: ${label}`);
  }
  assert.ok(withTokens >= sold.length, `deliveries seen (${withTokens})`);
  const admins = calls.filter(toChat(ADMIN));
  assert.ok(admins.length >= 15, `admin notifications seen (${admins.length})`);
  for (const c of admins) assert.deepEqual(tokensIn({ method: c.method, params: c.params, files: c.files }), [], `admin notification leaks: ${JSON.stringify(c.params).slice(0, 160)}`);
  for (const c of calls.filter((x) => x.params.chat_id === undefined)) assert.deepEqual(tokensIn(c.params), [], `${c.method} without chat leaks`);
  ok(`Telegram traffic: ${withTokens} credential messages, all protected and sent to the item's own buyer only; ${admins.length} admin notifications clean`);
}

// S2 every HTTP response (except the owner's /api/item and the admin reveal) is free of tokens
{
  const bad = httpLog.filter((h) => !h.allowed && tokensIn(h.text).length);
  assert.deepEqual(bad.map((h) => `${h.who} ${h.path} -> ${h.status}`), [], 'responses leaking credentials');
  assert.ok(httpLog.length > 30, `HTTP responses recorded (${httpLog.length})`);
  const allowed = httpLog.filter((h) => h.allowed);
  for (const h of allowed) assert.equal(h.status, 200, `${h.who} ${h.path}`);
  ok(`HTTP: ${httpLog.length} responses recorded, only ${allowed.length} deliberate /api/item responses carry credentials`);
}

// S3 /api/state for every user (buyers, a stranger, an admin) + forbidden keys
{
  const FORBIDDEN = new Set(['login', 'password', 'fields', 'shared', 'shared_data', 'sharedData', 'instructions', 'note', 'text', 'link', 'data', 'secret', 'stockKey', 'fp']);
  const walk = (v, p = '') => { if (Array.isArray(v)) v.forEach((x, k) => walk(x, `${p}[${k}]`)); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { assert.ok(!FORBIDDEN.has(k), `forbidden key "${k}" in /api/state at ${p}`); walk(x, `${p}.${k}`); } };
  const users = [...Object.values(buyer).map((u) => u.id), 424242];
  for (const id of users) {
    const s = await U(id, '/api/state'); assert.equal(s.status, 200, s.text);
    assert.deepEqual(tokensIn(s.text), [], `/api/state of ${id}`);
    walk(s.body.products, "products");   // (me.referral.link is the user's own invite link and legitimately named "link")
    assert.ok(!s.text.includes('Kirish: https://leak.test/how'), '/api/state carries no instructions');
  }
  const own = await U(buyer.Ann.id, '/api/state'); const view = own.body.products.find((p) => p.id === 'ai-acc');
  assert.ok(view.purchases.length >= 3 && view.purchases.every((x) => Object.keys(x).sort().join() === 'orderId,ts'), 'purchases list carries only orderId + ts');
  ok(`/api/state for ${users.length} users: no tokens, no credential-like keys, no instructions`);
}

// S4 the database: nothing but sealed ciphertext
{
  const tables = (await conn.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1")).map((x) => x.table_name);
  assert.ok(['product_stock', 'products', 'orders', 'events', 'balance_tx', 'users'].every((t) => tables.includes(t)), tables.join());
  const hits = [];
  for (const t of tables) {
    const rows = await conn.query(`SELECT * FROM "${t}"`);
    const f = tokensIn(rows);
    if (f.length) hits.push(`${t}: ${f.slice(0, 3).join(',')}`);
  }
  assert.deepEqual(hits, [], 'tokens found in plain text in the database');
  const stock = await conn.query('SELECT enc, data FROM product_stock'); assert.ok(stock.length >= 20);
  assert.ok(stock.every((x) => x.enc === true && /^v1:[\w-]+:[\w-]+:[\w-]+$/.test(x.data)), 'every stock row is AES-GCM sealed');
  const sh = await conn.query("SELECT id, shared_enc, shared_data FROM products WHERE shared_data IS NOT NULL"); assert.deepEqual(sh.map((x) => x.id).sort(), ['ai-link', 'prog-key']);
  assert.ok(sh.every((x) => x.shared_enc === true && /^v1:/.test(x.shared_data)), 'shared payloads sealed');
  const ev = await conn.query('SELECT count(*)::int AS c FROM events'); assert.ok(ev[0].c > 0);
  const notes = await conn.query('SELECT count(*)::int AS c FROM balance_tx'); assert.ok(notes[0].c > 10);
  ok(`database: ${tables.length} tables scanned (orders, orders.note, balance_tx, events, users, cache ...): no plain token; stock + shared payloads sealed`);
}

// S5 admin lists + detail views (fresh GETs after everything happened)
{
  const lists = ['/me', '/dashboard', '/products', '/orders', '/payments', '/payments?type=purchase', '/users', '/analytics?days=30', '/promos', '/settings', '/broadcast', '/broadcast/audience'];
  for (const p of lists) { const x = await A(p); assert.ok(x.status < 500, `${p}: ${x.status}`); assert.deepEqual(tokensIn(x.text), [], `admin ${p} leaks`); }
  for (const u of Object.values(buyer)) { const x = await A(`/users/${u.id}`); assert.equal(x.status, 200, x.text); assert.deepEqual(tokensIn(x.text), [], `admin /users/${u.id} leaks`); }
  for (const pid of ['ai-acc', 'ai-key', 'ai-last', 'ai-sealed']) for (const st of ['all', 'available', 'reserved', 'sold']) {
    const x = await A(`/products/${pid}/stock?status=${st}`); assert.equal(x.status, 200, x.text);
    // the seller's own free-text `note` is part of the list by contract (spec 8: items[].note); login / password / link / key are masked in `preview`
    assert.deepEqual(tokensIn(x.body.items.map(({ note, ...rest }) => rest)), [], `admin stock list ${pid}/${st} leaks (previews are masked)`);
    assert.deepEqual(tokensIn({ ...x.body, items: undefined }), []);
  }
  const pr = (await A('/products')).body.find((p) => p.id === 'ai-link'); assert.equal(pr.has_shared, true); assert.equal(pr.shared_state, 'ok');
  const dash = (await A('/dashboard')).body; assert.ok(Array.isArray(dash.stats.lowStock));
  // the sold items show who bought them, never what they were
  const soldList = (await A('/products/ai-acc/stock?status=sold')).body;
  assert.ok(soldList.items.length >= 10 && soldList.items.every((x) => x.buyer && x.order && typeof x.preview === 'string'));
  ok(`admin: ${lists.length} lists, ${Object.keys(buyer).length} user views and 16 stock lists are free of credentials; stock previews are masked`);
}

// S6 the explicit admin reveal: returns the value to the admin, logs only ids
{
  const sid = (await A('/products/ai-acc/stock?status=sold')).body.items[0].id;
  const before = consoleLines.length;
  r = await A(`/products/ai-acc/stock/${sid}/reveal`, {}, true);
  assert.equal(r.status, 200, r.text); assert.ok(tokensIn(r.body.fields).length >= 2);
  const lines = consoleLines.slice(before).filter((l) => /reveal/.test(l));
  assert.equal(lines.length, 1); assert.match(lines[0], new RegExp(`^\\[log\\] \\[stock\\] reveal ai-acc ${sid}$`));
  assert.deepEqual(tokensIn(consoleLines.slice(before)), [], 'reveal logs no values');
  assert.equal((await A(`/products/ai-acc/stock/${sid}/delete`, {})).status, 409, 'sold item is not deletable');
  ok('admin reveal: values only in its own response, console shows ids only');
}

// S7 console output of the whole run
{
  assert.ok(consoleLines.length > 5, `console lines captured (${consoleLines.length})`);
  const leaked = consoleLines.filter((l) => tokensIn(l).length);
  assert.deepEqual(leaked, [], 'console output leaks credentials');
  assert.ok(!consoleLines.some((l) => /\[update\]|\[http\]|\[admin\]/.test(l)), `unexpected server errors: ${consoleLines.filter((l) => /\[update\]|\[http\]|\[admin\]/.test(l)).slice(0, 3).join(' | ')}`);
  assert.ok(consoleLines.some((l) => /\[stock\] add ai-acc added=\d+ duplicates=1 invalid=1/.test(l)), 'bulk add logs counts only');
  ok(`console: ${consoleLines.length} lines printed during the run, none contains a credential, no unhandled errors`);
}

// S8 the canaries really travelled: sanity that the test could have failed
{
  const delivered = new Set(); for (const c of calls) tokensIn({ p: c.params }).forEach((t) => delivered.add(t));
  assert.ok(delivered.size >= sold.length * 3, `tokens seen in deliveries: ${delivered.size}`);
  assert.ok(allTokens.size >= 70);
  ok(`self-check: ${delivered.size} of ${allTokens.size} canary tokens were delivered to buyers, none anywhere else`);
}

out(`\nALL ${n} LEAK CHECKS PASSED`);
server.close();
await db.close?.();
process.exit(0);
