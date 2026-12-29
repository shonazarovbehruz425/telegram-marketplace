// The Mini App as a website (src/weblogin.mjs): sign-in through the bot with a code, the HttpOnly session cookie, the custom-header
// rule (no cross-site use), approve / cancel / expired / reused requests, sign-out here and everywhere (bot), blocked customers,
// and the client side (no initData -> the sign-in screen). Fake Telegram. Usage: node scripts/test-web.mjs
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
import { uaName } from '../src/weblogin.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'web-test-stock-key-0123456789abcdef' });
const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-web-')) });
let n = 0; const ok = (m) => console.log('ok', ++n, m);

const calls = [];
const members = new Set();
const tg = { token: '1:test', call: async (method, params = {}) => {
  calls.push({ method, params });
  if (method === 'getMe') return { id: 1, username: 'testbot' };
  if (method === 'getChat') return { id: -1001, type: 'channel', title: 'Kanal', username: 'kanal' };
  if (method === 'getChatMember') return { status: params.user_id === 1 ? 'administrator' : members.has(params.user_id) ? 'member' : 'left' };
  return { message_id: 1 };
} };
const env = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test' };
const core = createCore({ db, tg, env, root, storage }); await core.init();
const bot = createBot({ db, tg, core, env }); await bot.init();
const admin = createAdmin({ db, core, tg, env, root });
const server = createHttp({ db, core, bot, env, root, admin });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const post = async (p, body, headers = {}) => {
  const r = await fetch(url + p, { method: 'POST', headers: { 'x-web': '1', 'user-agent': CHROME, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie') || '' };
};
const state = (cookie, headers = { 'x-web': '1' }) => fetch(`${url}/api/state`, { headers: { ...(cookie ? { cookie } : {}), ...headers } }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const from = (id, lang = 'uz') => ({ id, first_name: 'W' + id, last_name: 'Last', username: 'w' + id, is_bot: false, language_code: lang });
let uid = 0;
const msg = (id, text, lang) => bot.handle({ update_id: ++uid, message: { message_id: uid, chat: { id, type: 'private' }, from: from(id, lang), text } });
const cbq = (id, data, message = { message_id: 70, chat: { id }, text: 'x' }) => bot.handle({ update_id: ++uid, callback_query: { id: 'c' + uid, from: from(id), data, message } });
const lastSent = (id) => calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === id).at(-1);
const btns = (c) => (c?.params.reply_markup?.inline_keyboard || []).flat();
const tokenOf = (link) => /start=wl_([\w-]+)$/.exec(link)[1];
const sessCookie = (setCookie) => /^ws=([^;]+)/.exec(setCookie)?.[1];

assert.equal(uaName(CHROME), 'Chrome · Windows');
assert.equal(uaName('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'), 'Safari · iOS');
assert.equal(uaName('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'), 'Chrome · Android');

// ---------- not signed in ----------
let s = await state(null);
assert.equal(s.status, 401); assert.equal(s.body.login, true, 'the site shows the sign-in screen');
ok('no session: /api/state 401 { login: true }; browser name for the bot message');

// ---------- the whole sign-in ----------
const U1 = 7401;
let st = await post('/auth/tg/start');
assert.equal(st.status, 200);
assert.match(st.body.code, /^\d{4}$/); assert.match(st.body.poll, /^[\w-]{32}$/); assert.equal(st.body.bot, 'testbot'); assert.equal(st.body.expiresIn, 600);
assert.match(st.body.link, /^https:\/\/t\.me\/testbot\?start=wl_[\w-]{24}$/);
assert.ok(!st.body.link.includes(st.body.poll), 'the poll secret is not in the bot link');
assert.deepEqual((await post('/auth/tg/poll', { poll: st.body.poll })).body, { status: 'pending' });
// the bot: /start wl_<token> -> the same code, the browser, approve / cancel (even before the language is chosen)
calls.length = 0; await msg(U1, `/start wl_${tokenOf(st.body.link)}`);
let ask = lastSent(U1);
assert.ok(ask.params.text.includes(`Kod: <b>${st.body.code}</b>`) && ask.params.text.includes('Chrome · Windows'), 'code + browser in the bot');
assert.deepEqual(btns(ask).map((b) => b.callback_data.split(':')[0]), ['wla', 'wlx']);
assert.ok(!calls.some((c) => /Til|til/.test(c.params.text || '') && c.params.reply_markup?.inline_keyboard?.flat().some((b) => /^ls:/.test(b.callback_data || ''))), 'no language picker in between');
// the session can only be claimed with the poll secret; the start token itself is worth nothing to the browser
assert.deepEqual((await post('/auth/tg/poll', { poll: tokenOf(st.body.link) })).body, { status: 'expired' });
calls.length = 0; await cbq(U1, btns(ask)[0].callback_data);
const okMsg = calls.find((c) => c.method === 'editMessageText');
assert.ok(/Saytga kirdingiz/.test(okMsg.params.text) && btns(okMsg)[0].callback_data === 'wlo', 'thank-you + "sign out everywhere"');
let pr = await post('/auth/tg/poll', { poll: st.body.poll });
assert.equal(pr.body.status, 'ok');
assert.match(pr.cookie, /^ws=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/, 'HttpOnly, Lax, 30 days (no Secure on plain http)');
const C1 = `ws=${sessCookie(pr.cookie)}`;
assert.deepEqual((await post('/auth/tg/poll', { poll: st.body.poll })).body, { status: 'expired' }, 'one session per request');
const stored = await conn.query('SELECT id_hash, user_id, ua FROM web_sessions');
assert.equal(stored.length, 1); assert.equal(Number(stored[0].user_id), U1); assert.equal(stored[0].ua, 'Chrome · Windows');
assert.ok(!JSON.stringify(stored).includes(sessCookie(pr.cookie)), 'only the hash is stored');
// signed in: the app works with the cookie + our header
s = await state(C1);
assert.equal(s.status, 200); assert.equal(s.body.user.id, U1); assert.equal(s.body.user.name, 'W7401'); assert.equal(s.body.user.web, true);
assert.equal(s.body.user.username, 'w7401');
assert.equal((await fetch(`${url}/api/tts`, { headers: { cookie: C1, 'x-web': '1' } })).status, 200, 'other routes too');
ok('sign-in: code + poll secret, the bot shows the same code + browser, ✅ -> HttpOnly cookie once, only the hash stored, the app works');

// ---------- cross-site: the cookie alone is not enough ----------
assert.equal((await state(C1, {})).status, 401, 'no x-web header -> not signed in (a cross-site page cannot add it)');
assert.equal((await fetch(`${url}/api/state`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-headers': 'x-web' } })).headers.get('access-control-allow-origin'), null, 'no CORS for /api');
assert.equal((await post('/auth/tg/start', null, { 'x-web': '' })).status, 403, 'sign-in endpoints need the header too');
assert.equal((await fetch(`${url}/auth/tg/start`)).status, 405);
ok('the cookie works only with our page\'s own x-web header (no CORS): no cross-site use');

// ---------- cancel, wrong / used / expired requests ----------
{
  st = await post('/auth/tg/start');
  calls.length = 0; await msg(U1, `/start wl_${tokenOf(st.body.link)}`);
  ask = lastSent(U1);
  calls.length = 0; await cbq(U1, btns(ask)[1].callback_data);
  assert.ok(/bekor qilindi/.test(calls.find((c) => c.method === 'editMessageText').params.text));
  assert.deepEqual((await post('/auth/tg/poll', { poll: st.body.poll })).body, { status: 'denied' });
  assert.equal((await post('/auth/tg/poll', { poll: st.body.poll })).body.status, 'expired');
  // pressing the old button again / a made-up token
  calls.length = 0; await cbq(U1, btns(ask)[0].callback_data);
  assert.ok(calls.some((c) => c.method === 'answerCallbackQuery' && /eskirgan/.test(c.params.text || '')), 'used request: polite alert');
  calls.length = 0; await msg(U1, '/start wl_madeUpToken0000000000000');
  assert.match(lastSent(U1).params.text, /eskirgan/);
  // expired after 10 minutes
  st = await post('/auth/tg/start');
  const realNow = Date.now; Date.now = () => realNow() + 11 * 60e3;
  try {
    calls.length = 0; await msg(U1, `/start wl_${tokenOf(st.body.link)}`);
    assert.match(lastSent(U1).params.text, /eskirgan/, 'expired: not offered in the bot');
    assert.equal((await post('/auth/tg/poll', { poll: st.body.poll })).body.status, 'expired');
  } finally { Date.now = realNow; }
}
ok('cancel -> denied; a used / made-up / 10-minute-old request is refused in the bot and on the site');

// ---------- the mandatory channel: the bot still signs in, the site shows the join screen ----------
{
  const ch = await db.addRefChannel({ kind: 'telegram', title: 'Kanal', url: 'https://t.me/kanal', chat_id: '@kanal', check_state: 'ok' });
  const U2 = 7402;
  st = await post('/auth/tg/start');
  calls.length = 0; await msg(U2, `/start wl_${tokenOf(st.body.link)}`);
  ask = lastSent(U2); assert.ok(/Kod/.test(ask.params.text), 'sign-in is not blocked by the channel');
  await cbq(U2, btns(ask)[0].callback_data);
  pr = await post('/auth/tg/poll', { poll: st.body.poll }); const C2 = `ws=${sessCookie(pr.cookie)}`;
  s = await state(C2);
  assert.equal(s.status, 200); assert.deepEqual(s.body.gate.channels.map((c) => c.title), ['Kanal'], 'the site shows the join screen');
  assert.equal((await fetch(`${url}/api/tts`, { headers: { cookie: C2, 'x-web': '1' } })).status, 403, 'locked until joined');
  await db.deleteRefChannel(ch.id);
}
ok('the mandatory channel: sign-in works, the website then shows the join screen and locks the rest');

// ---------- sign out: here, everywhere (bot), blocked customer ----------
{
  // a second browser of U1
  st = await post('/auth/tg/start'); await msg(U1, `/start wl_${tokenOf(st.body.link)}`); await cbq(U1, btns(lastSent(U1))[0].callback_data);
  const C1b = `ws=${sessCookie((await post('/auth/tg/poll', { poll: st.body.poll })).cookie)}`;
  assert.equal((await state(C1b)).status, 200);
  // sign out here
  const lo = await post('/auth/logout', null, { cookie: C1b });
  assert.equal(lo.status, 200); assert.match(lo.cookie, /^ws=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0/);
  assert.equal((await state(C1b)).status, 401, 'this browser is signed out');
  assert.equal((await state(C1)).status, 200, 'the other one is not');
  // "sign out everywhere" from the bot
  calls.length = 0; await cbq(U1, 'wlo');
  assert.ok(calls.some((c) => c.method === 'answerCallbackQuery' && /1 ta qurilmadan chiqildi/.test(c.params.text || '')));
  assert.equal((await state(C1)).status, 401, 'signed out everywhere at once (no stale cache)');
  // a blocked customer cannot sign in: the bot ignores them, the request stays unapproved
  const U3 = 7403; await db.touchUser(from(U3));
  await conn.query('UPDATE users SET is_blocked = TRUE WHERE telegram_id = $1', [U3]);
  st = await post('/auth/tg/start');
  calls.length = 0; await msg(U3, `/start wl_${tokenOf(st.body.link)}`);
  assert.equal(lastSent(U3), undefined, 'no sign-in message for a blocked customer');
  assert.deepEqual((await post('/auth/tg/poll', { poll: st.body.poll })).body, { status: 'pending' });
  // a session unused for 30 days ends
  st = await post('/auth/tg/start'); await msg(U1, `/start wl_${tokenOf(st.body.link)}`); await cbq(U1, btns(lastSent(U1))[0].callback_data);
  const C4 = `ws=${sessCookie((await post('/auth/tg/poll', { poll: st.body.poll })).cookie)}`;
  await conn.query(`UPDATE web_sessions SET last_seen_at = now() - interval '31 days'`);
  const h = (await conn.query('SELECT id_hash FROM web_sessions'))[0].id_hash;
  assert.equal(await db.webSessionUser(h, 30), null, 'older than 30 days: gone');
  void C4;
}
ok('sign out here (cookie cleared), "🚪 sign out everywhere" in the bot ends every browser at once, a blocked customer cannot sign in, 30 days unused ends a session');

// ---------- limits, texts, client ----------
{
  let last;
  for (let i = 0; i < 25; i++) last = await post('/auth/tg/start', null, { 'x-forwarded-for': '203.0.113.9' });
  assert.equal(last.status, 429, 'at most 20 sign-in requests per 10 minutes from one address');
  // a faked first entry does not help: the address is the LAST one (what our proxy appended)
  last = await post('/auth/tg/start', null, { 'x-forwarded-for': `10.9.9.${Math.floor(Math.random() * 200)}, 203.0.113.9` });
  assert.equal(last.status, 429, 'changing the client-written part of X-Forwarded-For does not dodge the limit');
  assert.equal((await post('/auth/tg/start', null, { 'x-forwarded-for': '203.0.113.9, 198.51.100.7' })).status, 200, 'another real visitor is not blocked');
  const { TABLES } = await import('../src/i18n.mjs');
  for (const l of ['uz', 'en', 'ru']) for (const k of ['wl_ask', 'btn_wl_ok', 'btn_wl_no', 'btn_wl_out', 'wl_ok', 'wl_no', 'wl_old', 'wl_out']) assert.ok(TABLES[l][k], `${l}.${k}`);
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes("const tg = window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null;"), 'in a browser tg is null (Telegram-only calls take their fallbacks)');
  assert.ok(appJs.includes("const headers = { 'x-tg-init': initData, 'x-web': '1' };") && appJs.includes('webLoginShow()') && appJs.includes("fetch('/auth/tg/poll'") && appJs.includes('data-weblogout'), 'client: header, sign-in screen, poll, sign out');
  assert.ok(!appJs.includes("_t('open_in_tg')"), 'no more "open in Telegram" dead end');
  const i18n = fs.readFileSync(path.join(root, 'public', 'i18n.js'), 'utf8');
  for (const k of ['wl_h', 'wl_btn', 'wl_steps', 'wl_open', 'wl_wait', 'wl_expired', 'wl_denied', 'wl_logout']) assert.equal((i18n.match(new RegExp(`\\b${k}:`, 'g')) || []).length, 3, `${k} in uz / en / ru`);
}
ok('20 sign-in requests per 10 minutes per address; bot + site texts in uz / en / ru; the client signs in instead of "open in Telegram"');

server.close(); await db.close?.();
console.log(`\nALL ${n} WEB CHECKS PASSED`);
process.exit(0);
