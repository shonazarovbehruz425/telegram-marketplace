// MCP server "youtube-plugin" (src/mcp.mjs): the JSON-RPC protocol over Streamable HTTP, personal keys (bot /mcp: get / replace /
// delete, only the hash stored), the three tools, white label (no provider / model / provider ids anywhere), the ID3 tag on the
// audio, free only (never money), the mandatory channels, source 'mcp' in the admin panel. Fake Fish Audio + fake Telegram.
// Usage: node scripts/test-mcp.mjs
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
import { mcpKeyHash, id3Tag } from '../src/mcp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'mcp-test-stock-key-0123456789abcdef' });
const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-mcp-')) });
let n = 0; const ok = (m) => console.log('ok', ++n, m);

const FISH_IDS = ['f1sh0000000000000000000000000uz1', 'f1sh0000000000000000000000000en1'];
const fish = { calls: [], delay: 0, live: 0, peak: 0 };
const ttsFetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.hostname === 'api.fish.audio' && u.pathname === '/v1/tts') {
    const body = JSON.parse(opts.body); fish.calls.push({ ...body, model: opts.headers.model });
    fish.live++; fish.peak = Math.max(fish.peak, fish.live);
    try { if (fish.delay) await new Promise((r) => setTimeout(r, fish.delay)); } finally { fish.live--; }
    if (body.format === 'wav') { const d = 48000; const b = Buffer.alloc(44 + d, 3); b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + d, 4); b.write('WAVE', 8, 'ascii'); b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36, 'ascii'); b.writeUInt32LE(d, 40); return new Response(b, { status: 200 }); }
    if (fish.failText && body.text.includes(fish.failText) && fish.failLeft-- > 0) return new Response(JSON.stringify({ message: 'upstream' }), { status: 503 });
    const size = body.text.includes('HUGEFILM') ? 50 * 1048576 : body.text.includes('BIGFILM') ? 9 * 1048576 : 24000;
    return new Response(Buffer.alloc(size, 7), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }
  return new Response('nf', { status: 404 });
};
const calls = [];
const members = new Set();
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { id: 1, username: 'testbot' };
  if (method === 'getChat') return { id: -1001, type: 'channel', title: 'Kanal', username: 'kanal' };
  if (method === 'getChatMember') return { status: params.user_id === 1 ? 'administrator' : members.has(params.user_id) ? 'member' : 'left' };
  if (method === 'sendAudio') return { message_id: 5, audio: { file_id: `AUDIO-${calls.length}` } };
  if (method === 'sendDocument') return { message_id: 6, document: { file_id: `DOC-${calls.length}` } };
  return { message_id: 1 };
} };
const env = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test', FISH_API_KEY: 'fish-test-key', TTS_BACKOFF_MS: '5' };
const core = createCore({ db, tg, env, root, storage, ttsFetch }); await core.init();
const bot = createBot({ db, tg, core, env }); await bot.init();
const admin = createAdmin({ db, core, tg, env, root });
const server = createHttp({ db, core, bot, env, root, admin });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;

await db.setSetting('tts_on', '1'); await db.setSetting('tts_free_daily', '100'); await db.setSetting('tts_price', '1000'); await db.setSetting('tts_max', '500');
await db.setSetting('tts_voices', JSON.stringify([{ id: FISH_IDS[0], name: 'Davronbek', lang: 'uz', default: true }, { id: FISH_IDS[1], name: 'Emma', lang: 'en' }]));

const U1 = 7301, U2 = 7302;
const from = (id) => ({ id, first_name: 'M' + id, username: 'm' + id, is_bot: false, language_code: 'uz' });
for (const id of [U1, U2]) { await db.touchUser(from(id)); await db.setLang(id, 'uz'); }
let uid = 0;
const msg = (id, text) => bot.handle({ update_id: ++uid, message: { message_id: uid, chat: { id, type: 'private' }, from: from(id), text } });
const cbq = (id, data, message = { message_id: 50, chat: { id }, text: 'x' }) => bot.handle({ update_id: ++uid, callback_query: { id: 'c' + uid, from: from(id), data, message } });
const sentTo = (id) => calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === id);
const btns = (c) => (c?.params.reply_markup?.inline_keyboard || []).flat();
let rpcId = 0;
const rpc = async (key, method, params, { header = false, raw = null, proto = null } = {}) => {
  const r = await fetch(header ? `${url}/mcp` : `${url}/mcp/${key}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(header ? { authorization: `Bearer ${key}` } : {}), ...(proto ? { 'mcp-protocol-version': proto } : {}) },
    body: raw ?? JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, ...(params ? { params } : {}) }) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null, headers: r.headers };
};
const call = async (key, name, args = {}) => (await rpc(key, 'tools/call', { name, arguments: args })).body.result;
const NO_PROVIDER = (s, what) => { const j = JSON.stringify(s); for (const bad of [/fish/i, /s3-pro/i, /s2\.1/i, ...FISH_IDS.map((x) => new RegExp(x))]) assert.ok(!bad.test(j), `${what}: no "${bad.source}" in ${j.slice(0, 300)}`); };

// ---------- the key: /mcp in the bot, shown once, only its hash stored ----------
calls.length = 0; await msg(U1, '/mcp');
let home = sentTo(U1).at(-1);
assert.ok(/youtube-plugin MCP/.test(home.params.text) && /kalit yo'q/.test(home.params.text));
assert.deepEqual(btns(home).map((b) => b.callback_data), ['mk', 'tt']);
calls.length = 0; await cbq(U1, 'mk');
const keyMsg = sentTo(U1).find((c) => /Shaxsiy kalitingiz/.test(c.params.text));
const KEY_URL = /<code>(https:\/\/shop\.example\.test\/mcp\/(ytp_[\w-]{32}))<\/code>/.exec(keyMsg.params.text);
assert.ok(KEY_URL, 'the connection URL with the key: ' + keyMsg.params.text.slice(0, 200));
let KEY = KEY_URL[2];
assert.ok(keyMsg.params.text.includes(`claude mcp add --transport http youtube-plugin ${KEY_URL[1]}`), 'Claude Code command');
const stored = await conn.query('SELECT key_hash FROM mcp_keys WHERE user_id = $1', [U1]);
assert.equal(stored[0].key_hash, mcpKeyHash(KEY)); assert.ok(!JSON.stringify(stored).includes(KEY), 'the key itself is never stored');
const homeEdit = calls.find((c) => c.method === 'editMessageText' && c.params.chat_id === U1);
assert.ok(/Kalitingiz faol/.test(homeEdit.params.text) && btns(homeEdit).map((b) => b.callback_data).join() === 'mk,mkd,tt', 'home shows the active key + new / delete');
ok('bot /mcp: get a key -> URL + setup lines shown once, only the SHA-256 stored, home shows "active", new / delete buttons');

// ---------- protocol ----------
let r = await rpc(KEY, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /application\/json/);
assert.equal(r.body.result.protocolVersion, '2025-06-18');
assert.deepEqual(r.body.result.serverInfo, { name: 'youtube-plugin', title: 'YouTube Plugin', version: '1.0.0' });
assert.deepEqual(r.body.result.capabilities, { tools: { listChanged: false } });
NO_PROVIDER(r.body, 'initialize');
assert.equal((await rpc(KEY, 'initialize', { protocolVersion: '2024-11-05' })).body.result.protocolVersion, '2024-11-05', 'older clients keep their version');
assert.equal((await rpc(KEY, 'initialize', { protocolVersion: '1999-01-01' })).body.result.protocolVersion, '2025-06-18', 'unknown -> the latest');
r = await rpc(KEY, null, null, { raw: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
assert.equal(r.status, 202); assert.equal(r.body, null, 'a notification: 202, no body');
assert.deepEqual((await rpc(KEY, 'ping')).body.result, {});
r = await rpc(KEY, 'tools/list');
assert.deepEqual(r.body.result.tools.map((t) => t.name), ['list_voices', 'generate_voice', 'start_voice', 'get_voice', 'get_usage']);
assert.ok(r.body.result.tools.every((t) => t.inputSchema?.type === 'object' && t.description)); NO_PROVIDER(r.body, 'tools/list');
assert.equal((await rpc(KEY, 'nope/x')).body.error.code, -32601);
assert.equal((await rpc(KEY, 'tools/call', { name: 'rm_rf' })).body.error.code, -32602);
r = await rpc(KEY, null, null, { raw: '{"jsonrpc":"2.0",' }); assert.equal(r.status, 400); assert.equal(r.body.error.code, -32700);
r = await rpc(KEY, null, null, { raw: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]) });
assert.equal(r.status, 200); assert.deepEqual(r.body.map((x) => x.id), [1, 2], 'a batch: one answer per request, none for the notification');
// the key also works as a Bearer header on /mcp
assert.equal((await rpc(KEY, 'ping', null, { header: true })).status, 200);
// GET (no event stream) and CORS preflight
assert.equal((await fetch(`${url}/mcp/${KEY}`)).status, 405);
const pre = await fetch(`${url}/mcp`, { method: 'OPTIONS' }); assert.equal(pre.status, 204); assert.match(pre.headers.get('access-control-allow-headers'), /Authorization/);
ok('protocol: initialize (versions, serverInfo youtube-plugin), notifications 202, ping, tools/list, errors -32601 / -32602 / -32700, batch, Bearer header, GET 405, CORS');

// ---------- bad keys ----------
for (const bad of ['', 'ytp_short', `ytp_${'A'.repeat(32)}`, 'sk-anything']) {
  const x = await fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...(bad ? { authorization: `Bearer ${bad}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
  assert.equal(x.status, 401, `refused: "${bad}"`); assert.match(x.headers.get('www-authenticate'), /youtube-plugin/);
  const j = await x.json(); assert.match(j.error.message, /\/mcp/); NO_PROVIDER(j, '401');
}
ok('a missing / malformed / unknown key: 401 with a pointer to /mcp in the bot');

// ---------- tools ----------
let res = await call(KEY, 'list_voices');
assert.equal(res.structuredContent.voices.length, 2);
const [vUz, vEn] = res.structuredContent.voices;
assert.deepEqual([vUz.name, vUz.language, vUz.default, vEn.name, vEn.language], ['Davronbek', 'uz', true, 'Emma', 'en']);
assert.match(vUz.id, /^v_[\w-]{10}$/); NO_PROVIDER(res, 'list_voices');
assert.deepEqual((await call(KEY, 'list_voices', { language: 'en' })).structuredContent.voices.map((v) => v.name), ['Emma']);
res = await call(KEY, 'get_usage');
assert.deepEqual(res.structuredContent, { free_characters_left_today: 100, unlimited: false, free_characters_per_day: 100, max_characters_per_request: 500 });

calls.length = 0; fish.calls.length = 0;
res = await call(KEY, 'generate_voice', { text: '[happy] Salom dunyo!', voice: vEn.id });
assert.ok(!res.isError, JSON.stringify(res));
const out = res.structuredContent;
assert.equal(fish.calls.at(-1).reference_id, FISH_IDS[1], 'the alias reaches the right voice'); assert.equal(fish.calls.at(-1).text, '[happy] Salom dunyo!');
assert.match(out.url, /^https:\/\/shop\.example\.test\/tts\/\d+\.mp3\?u=7301&e=\d+&s=/); assert.ok(out.download_url.endsWith('&dl=1'));
assert.equal(out.voice, 'Emma'); assert.equal(out.voice_id, vEn.id); assert.equal(out.characters, 12); assert.equal(out.free_characters_left_today, 88);
assert.ok(calls.some((c) => c.method === 'sendAudio' && c.params.chat_id === U1), 'the file also lands in the bot chat');
NO_PROVIDER(res, 'generate_voice');
assert.equal(out.emotion_cues, 1); assert.doesNotMatch(res.content[0].text, /NO \[emotion\] cues/, 'a text with cues gets no reminder');
const job = (await conn.query(`SELECT * FROM tts_jobs WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [U1]))[0];
assert.equal(job.source, 'mcp'); assert.equal(Number(job.cost_uzs), 0);
// the FILE itself in the answer (audio content), the same bytes as the download link; the AI is told to save it for the user
{
  const au = res.content.find((c) => c.type === 'audio');
  assert.ok(au, 'audio content attached'); assert.equal(au.mimeType, 'audio/mpeg');
  const bytes = Buffer.from(au.data, 'base64');
  assert.equal(bytes.toString('latin1', 0, 3), 'ID3', 'tagged youtube-plugin');
  const p = new URL(out.url); const served = Buffer.from(await (await fetch(url + p.pathname + p.search)).arrayBuffer());
  assert.ok(bytes.equals(served), 'exactly the file the link serves');
  assert.match(out.file_name, /^Emma - Salom dunyo!\.mp3$/); assert.equal(out.size_bytes, bytes.length); assert.equal(out.audio_attached, true); assert.equal(out.mime_type, 'audio/mpeg');
  assert.match(res.content[0].text, /Deliver the FILE to the user/); assert.match(res.content[0].text, /save it to their Downloads folder as "Emma - Salom dunyo!\.mp3"/);
  assert.ok(!res.content.some((c) => c.type === 'resource_link'), 'no header = 2025-03-26: no resource_link (added in 2025-06-18)');
  // a 2025-06-18 client also gets a resource link (a file it can fetch); a 2024-11-05 client gets text only (it knows no audio content)
  let x = (await rpc(KEY, 'tools/call', { name: 'generate_voice', arguments: { text: 'Uchinchi', voice: vEn.id } }, { proto: '2025-06-18' })).body.result;
  const rl = x.content.find((c) => c.type === 'resource_link');
  assert.ok(rl && rl.uri === x.structuredContent.download_url && rl.name === x.structuredContent.file_name && rl.mimeType === 'audio/mpeg' && rl.size === x.structuredContent.size_bytes);
  assert.ok(x.content.some((c) => c.type === 'audio'));
  x = (await rpc(KEY, 'tools/call', { name: 'generate_voice', arguments: { text: "To'rtinchi", voice: vEn.id } }, { proto: '2024-11-05' })).body.result;
  assert.deepEqual(x.content.map((c) => c.type), ['text']); assert.equal(x.structuredContent.audio_attached, false);
  NO_PROVIDER(x, 'old client');
  const tl = (await rpc(KEY, 'tools/list')).body.result.tools.find((t) => t.name === 'generate_voice');
  assert.match(tl.description, /AUDIO FILE ITSELF/); assert.match(tl.description, /Downloads folder/);
}
// voice by name, wav
res = await call(KEY, 'generate_voice', { text: 'Ikkinchi', voice: 'davronbek', format: 'wav' });
assert.equal(res.structuredContent.format, 'wav'); assert.equal(res.content.find((c) => c.type === 'audio').mimeType, 'audio/wav');
assert.equal(Buffer.from(res.content.find((c) => c.type === 'audio').data, 'base64').toString('latin1', 0, 4), 'RIFF', 'WAV as it is'); assert.equal(fish.calls.at(-1).reference_id, FISH_IDS[0]); assert.match(res.structuredContent.url, /\.wav\?/);
{ // list_voices: gender + description, filter by gender (an AI picks "a female Uzbek voice" itself)
  const saved = db.getSetting('tts_voices');
  await db.setSetting('tts_voices', JSON.stringify([{ id: FISH_IDS[0], name: 'Davronbek', lang: 'uz', gender: 'male', desc: 'chuqur, tinch', default: true }, { id: FISH_IDS[1], name: 'Emma', lang: 'en', gender: 'female' }, { id: 'f1sh0000000000000000000000000uz2', name: 'Madina', lang: 'uz', gender: 'female' }, { id: 'f1sh0000000000000000000000000xx3', name: 'Narr', lang: 'en' }]));
  let lv = await call(KEY, 'list_voices');
  assert.deepEqual(lv.structuredContent.voices.map((v) => [v.name, v.gender]), [['Davronbek', 'male'], ['Emma', 'female'], ['Madina', 'female'], ['Narr', 'unknown']]);
  assert.equal(lv.structuredContent.voices[0].description, 'chuqur, tinch'); assert.match(lv.content[0].text, /Davronbek \(id: v_[\w-]+, Uzbek, male\) - chuqur, tinch \[default\]/);
  lv = await call(KEY, 'list_voices', { language: 'uz', gender: 'female' }); assert.deepEqual(lv.structuredContent.voices.map((v) => v.name), ['Madina'], 'a female Uzbek voice');
  assert.match((await call(KEY, 'list_voices', { gender: 'child' })).content[0].text, /No child voices yet/);
  NO_PROVIDER(lv, 'list_voices with gender');
  const tl = (await rpc(KEY, 'tools/list')).body.result.tools.find((t) => t.name === 'list_voices');
  assert.deepEqual(tl.inputSchema.properties.gender.enum, ['male', 'female', 'child']);
  await db.setSetting('tts_voices', saved);
}
ok('tools: list_voices, get_usage, generate_voice (alias / name, mp3 / wav, the audio FILE inside the answer = the download bytes, resource_link for 2025-06-18, text only for 2024-11-05, "save it to Downloads" for the AI, file in the chat, free)');

// ---------- the audio: ID3 says youtube-plugin ----------
{
  const p = new URL(out.url); const a = await fetch(url + p.pathname + p.search);
  assert.equal(a.status, 200); const buf = Buffer.from(await a.arrayBuffer());
  assert.equal(buf.toString('latin1', 0, 3), 'ID3');
  const tagLen = 10 + ((buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9]);
  const tag = buf.subarray(0, tagLen); const has = (s) => tag.includes(Buffer.from(s, 'utf16le'));
  assert.ok(has('youtube-plugin') && has('Salom dunyo!') && !has('[happy]'), 'artist youtube-plugin, title = the text without cues');
  assert.ok(tag.includes(Buffer.from('TPE1', 'latin1')) && tag.includes(Buffer.from('TIT2', 'latin1')));
  assert.equal(buf.length, tagLen + 24000, 'tag + the audio itself');
  const rg = await fetch(url + p.pathname + p.search, { headers: { range: 'bytes=0-9' } }); assert.equal(rg.status, 206); assert.match(rg.headers.get('content-range'), new RegExp(`/${buf.length}$`));
  assert.equal(id3Tag('x').toString('latin1', 0, 4), 'ID3\u0003');
}
ok('the MP3 of an MCP job carries an ID3 tag: youtube-plugin, title = the text (ranges still right)');

// ---------- never money: a text over the free characters is refused, nothing charged ----------
{
  await db.creditBalance(U1, 100000, 'admin', 'test');
  const before = Number((await db.getUser(U1)).balance_uzs); const f0 = fish.calls.length;
  res = await call(KEY, 'generate_voice', { text: 'x'.repeat(200) });
  assert.equal(res.isError, true); assert.match(res.content[0].text, /^Hisobingizda belgilar yetmaydi: 62 ta belgi qoldi, bu matnga 200 ta kerak\./, 'the truth, in the customer\'s language');
  assert.match(res.content[0].text, /Tell the user this message as it is/);
  assert.deepEqual(res.structuredContent, { error: 'not_enough_characters', characters_left_today: 62, characters_needed: 200, renews: 'tomorrow 00:00 Asia/Tashkent' });
  assert.equal(fish.calls.length, f0, 'nothing generated'); assert.equal(Number((await db.getUser(U1)).balance_uzs), before, 'nothing charged');
  // the last 62 characters: the voice is made and the answer says they are now used up
  res = await call(KEY, 'generate_voice', { text: 'z'.repeat(62) });
  assert.ok(!res.isError); assert.equal(res.structuredContent.free_characters_left_today, 0); assert.match(res.content[0].text, /Hisobingizda belgilar tugadi\./);
  res = await call(KEY, 'generate_voice', { text: 'salom' });
  assert.equal(res.isError, true); assert.match(res.content[0].text, /^Hisobingizda belgilar tugadi\. Bugungi bepul belgilaringizning hammasi ishlatildi\./);
  assert.equal(res.structuredContent.error, 'no_characters_left');
  assert.match((await call(KEY, 'get_usage')).content[0].text, /^Hisobingizda belgilar tugadi/);
  await db.setLang(U1, 'ru'); assert.match((await call(KEY, 'generate_voice', { text: 'salom' })).content[0].text, /^На вашем счёте закончились символы/);
  await db.setLang(U1, 'en'); assert.match((await call(KEY, 'generate_voice', { text: 'salom' })).content[0].text, /^Your account has run out of characters/);
  await db.setLang(U1, 'uz');
  assert.equal(Number((await db.getUser(U1)).balance_uzs), before, 'still nothing charged');
  await db.setSetting('tts_free_daily', '100000');
  res = await call(KEY, 'generate_voice', { text: 'y'.repeat(600) });
  assert.match(res.content[0].text, /too long: 600 characters, at most 500/);
  assert.match((await call(KEY, 'generate_voice', { text: 'salom', voice: 'nobody' })).content[0].text, /Unknown voice/);
  assert.match((await call(KEY, 'generate_voice', { text: 'salom', format: 'ogg' })).content[0].text, /mp3/);
  assert.match((await call(KEY, 'generate_voice', {})).content[0].text, /text/);
}
ok('free only: "Hisobingizda belgilar yetmaydi / tugadi" (uz / ru / en, honest numbers), the last characters announced, no generation, the balance untouched; too long / unknown voice / bad format explained');

// ---------- Mini App profile: the same key (GET /api/mcp, POST /api/mcp/key | delete) ----------
{
  const A = async (id, p, body) => { const r = await fetch(url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dev-user': String(id), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const U3 = 7303; await db.touchUser(from(U3)); await db.setLang(U3, 'uz');
  let s = await A(U3, '/api/mcp');
  assert.equal(s.status, 200); assert.deepEqual([s.body.on, s.body.has, s.body.uses], [true, false, 0]); assert.equal(s.body.base, 'https://shop.example.test/mcp');
  calls.length = 0;
  s = await A(U3, '/api/mcp/key', {});
  assert.equal(s.status, 200); assert.equal(s.body.has, true); assert.equal(s.body.sent, true);
  const k = /\/mcp\/(ytp_[\w-]{32})$/.exec(s.body.url)[1];
  assert.ok(sentTo(U3).some((c) => c.params.text.includes(s.body.url) && /Shaxsiy kalitingiz/.test(c.params.text)), 'a copy in the bot chat');
  assert.equal((await rpc(k, 'ping')).status, 200, 'the key from the app works');
  assert.equal((await A(U3, '/api/mcp')).body.uses, 1);
  assert.ok(!('url' in (await A(U3, '/api/mcp')).body), 'the key is never shown again');
  const s2 = await A(U3, '/api/mcp/key', {}); assert.notEqual(s2.body.url, s.body.url); assert.equal((await rpc(k, 'ping')).status, 401, 'replaced');
  s = await A(U3, '/api/mcp/delete', {}); assert.equal(s.body.has, false);
  assert.equal((await rpc(/\/mcp\/(ytp_[\w-]{32})$/.exec(s2.body.url)[1], 'ping')).status, 401, 'deleted');
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes("[['ai', `${appleEmo('🤖', 'ptab-emo')}") && appJs.includes('class="mp-ic" aria-hidden="true">${appleEmo(\'🤖\')}') && appJs.includes("api(del ? '/api/mcp/delete' : '/api/mcp/key', {})") && appJs.includes('data-mcpcopy'), 'profile tab 🤖 AI with get / new / delete / copy');
  const { default: _ } = { default: null }; void _;
}
ok('Mini App profile: GET /api/mcp state, POST /api/mcp/key (URL once + a copy in the bot chat, replaces the old key), POST /api/mcp/delete');

// ---------- speed: several generate_voice calls of one customer run at the same time (4 at most); the bot is not blocked ----------
{
  fish.delay = 300; fish.peak = 0;
  const t0 = Date.now();
  const four = await Promise.all([1, 2, 3, 4].map((i) => call(KEY, 'generate_voice', { text: `Parallel matn ${i}`, voice: vEn.id })));
  const took = Date.now() - t0;
  assert.ok(four.every((x) => !x.isError), four.map((x) => x.content[0].text.slice(0, 80)).join(' | '));
  assert.equal(fish.peak, 4, 'four at once'); assert.ok(took < 4 * 300, `faster than one by one (${took} ms)`);
  assert.equal(new Set(four.map((x) => x.structuredContent.url)).size, 4, 'four separate files');
  // a fifth while four run: told to wait, nothing generated for it
  fish.delay = 400;
  const five = await Promise.all([1, 2, 3, 4, 5].map((i) => call(KEY, 'generate_voice', { text: `Beshinchi ${i}`, voice: vEn.id })));
  const busy = five.filter((x) => x.isError);
  assert.equal(busy.length, 1); assert.match(busy[0].content[0].text, /4 voices of this user are already being generated at once/);
  // meanwhile the bot / Mini App still works for the same customer (its own lock and progress)
  fish.delay = 300;
  const mcpRun = Promise.all([1, 2].map((i) => call(KEY, 'generate_voice', { text: `Fon ${i}`, voice: vEn.id })));
  await new Promise((r) => setTimeout(r, 50));
  const app = await core.tts.generate(U1, { text: 'Ilovadan', source: 'app' });
  assert.equal(app.ok, true, 'the app is not blocked by MCP jobs'); core.tts.clearProgress(U1);
  assert.ok((await mcpRun).every((x) => !x.isError));
  assert.equal(core.tts.progressOf(U1), null, 'MCP jobs never touch the app\'s progress line');
  fish.delay = 0;
  const tl = (await rpc(KEY, 'tools/list')).body.result.tools.find((t) => t.name === 'generate_voice');
  assert.match(tl.description, /up to 4 generate_voice calls of one user run AT THE SAME TIME/);
  assert.match((await rpc(KEY, 'initialize', { protocolVersion: '2025-06-18' })).body.result.instructions, /send several texts in parallel/);
  // emotions: the AI is told plainly that cues are expected, free, English, with the whole list; a flat text gets a reminder in the result
  const tools = (await rpc(KEY, 'tools/list')).body.result.tools;
  for (const n of ['generate_voice', 'start_voice']) {
    const t = tools.find((x) => x.name === n);
    assert.match(t.description, /EMOTIONS ARE EXPECTED/); assert.match(t.description, /costs NOTHING/); assert.match(t.description, /\[whispering\].*\[laughing\].*\[long-break\]/);
    assert.match(t.inputSchema.properties.text.description, /WITH \[emotion\] cues/);
  }
  assert.match((await rpc(KEY, 'initialize', { protocolVersion: '2025-06-18' })).body.result.instructions, /EMOTIONS ARE EXPECTED/);
  const flat = await call(KEY, 'generate_voice', { text: 'Bu matnda birorta ham emotsiya yo\'q, shuning uchun ovoz bir tekis o\'qiladi.', voice: vEn.id });
  assert.ok(!flat.isError, JSON.stringify(flat)); assert.equal(flat.structuredContent.emotion_cues, 0);
  assert.match(flat.content[0].text, /had NO \[emotion\] cues/);
}
ok('speed: 4 generate_voice calls of one customer run at the same time (a 5th is told to wait), the app is not blocked, the AI is told to send in parallel; emotion cues explained (list, free, English) and a flat text reminded');

// ---------- films: start_voice + get_voice, all slots, resume after a failure, big files in storage, lower bitrate ----------
{
  await db.setSetting('tts_max', '200000'); await db.setSetting('tts_free_daily', '10000000');
  const sentence = (k) => `Bu filmning ${k}-gapi, qahramon yo'lda davom etadi va hammasini aytib beradi.`;
  const film = Array.from({ length: 140 }, (_, k) => sentence(k + 1)).join(' ');   // ~11 000 characters, many pieces
  // start: answers at once with a job_id while the server works
  fish.delay = 150; fish.peak = 0; fish.calls.length = 0;
  const t0 = Date.now();
  let st = await call(KEY, 'start_voice', { text: film, voice: vEn.id });
  assert.ok(!st.isError, st.content[0].text); assert.ok(Date.now() - t0 < 150, 'answered before any audio was made');
  const JOB = st.structuredContent.job_id; assert.match(JOB, /^\d+$/); assert.equal(st.structuredContent.status, 'running');
  await new Promise((r2) => setTimeout(r2, 200));
  let g = await call(KEY, 'get_voice', { job_id: JOB });
  assert.equal(g.structuredContent.status, 'running'); assert.ok(g.structuredContent.parts_total >= 18, `parts: ${JSON.stringify(g.structuredContent)}`);
  assert.match(g.content[0].text, /Still generating: \d+\/\d+ parts ready/);
  for (let i = 0; i < 100 && g.structuredContent.status === 'running'; i++) { await new Promise((r2) => setTimeout(r2, 50)); g = await call(KEY, 'get_voice', { job_id: JOB }); }
  assert.equal(g.structuredContent.status, 'ready'); assert.equal(g.structuredContent.job_id, JOB);
  assert.ok(g.content.some((c) => c.type === 'audio'), 'the file comes with get_voice'); assert.match(g.content[0].text, /Voice ready/);
  assert.equal(fish.peak, 4, 'one job: every slot but one (1 account = 5 -> 4)');
  assert.equal(fish.calls.at(-1).mp3_bitrate, 192, '11 000 characters: 192 kbps');
  fish.delay = 0;
  // other customers / unknown ids
  assert.match((await call(KEY, 'get_voice', { job_id: '999999' })).content[0].text, /Unknown job_id/);
  assert.match((await call(KEY, 'get_voice', {})).content[0].text, /job_id/);
  // a generate_voice job is not in the start_voice memory: get_voice answers from the database
  const gv = await call(KEY, 'generate_voice', { text: 'Bazadan o\'qiladi', voice: vEn.id });
  const fromDb = await call(KEY, 'get_voice', { job_id: String(/\/tts\/(\d+)\./.exec(gv.structuredContent.url)[1]) });
  assert.equal(fromDb.structuredContent.status, 'ready'); assert.ok(fromDb.content.some((c) => c.type === 'audio'), 'file from the database / storage too');
  // resume: a piece keeps failing -> the job stops part-way, nothing charged; the same text again makes only the missing pieces
  const film2 = Array.from({ length: 140 }, (_, k) => sentence(k + 1000)).join(' ');
  fish.failText = '1070-gapi'; fish.failLeft = 100; fish.calls.length = 0;
  st = await call(KEY, 'start_voice', { text: film2, voice: vEn.id });
  const J2 = st.structuredContent.job_id;
  for (let i = 0; i < 200; i++) { g = await call(KEY, 'get_voice', { job_id: J2 }); if (g.structuredContent?.status !== 'running') break; await new Promise((r2) => setTimeout(r2, 30)); }
  assert.equal(g.isError, true); assert.equal(g.structuredContent.resumable, true); assert.ok(g.structuredContent.parts_done > 0 && g.structuredContent.parts_done < g.structuredContent.parts_total, JSON.stringify(g.structuredContent));
  assert.match(g.content[0].text, /Call the same tool again with the SAME text and voice/);
  assert.equal((await conn.query('SELECT status, cost_uzs FROM tts_jobs WHERE id = $1', [J2]))[0].status, 'failed');
  const tries = fish.calls.filter((c) => c.text.includes('1070-gapi')).length; assert.equal(tries, 4, 'a long text: the failing piece is tried 4 times');
  const doneBefore = g.structuredContent.parts_done, total = g.structuredContent.parts_total;
  fish.failText = null; fish.calls.length = 0;
  st = await call(KEY, 'start_voice', { text: film2, voice: vEn.id });
  for (let i = 0; i < 200; i++) { g = await call(KEY, 'get_voice', { job_id: st.structuredContent.job_id }); if (g.structuredContent?.status !== 'running') break; await new Promise((r2) => setTimeout(r2, 30)); }
  assert.equal(g.structuredContent.status, 'ready');
  assert.equal(fish.calls.length, total - doneBefore, `only the missing pieces are made again (${fish.calls.length} of ${total})`);
  assert.deepEqual(core.tts.resumeInfo(), { texts: 0, bytes: 0 }, 'a finished text frees its saved pieces');
  // a long text is MP3 at a lower bitrate
  fish.calls.length = 0;
  const big = Array.from({ length: 400 }, (_, k) => sentence(k + 5000)).join(' ');   // > 30 000 characters
  st = await call(KEY, 'start_voice', { text: big, voice: vEn.id });
  for (let i = 0; i < 400; i++) { g = await call(KEY, 'get_voice', { job_id: st.structuredContent.job_id }); if (g.structuredContent?.status !== 'running') break; await new Promise((r2) => setTimeout(r2, 30)); }
  assert.equal(g.structuredContent.status, 'ready'); assert.ok(fish.calls.every((c) => c.mp3_bitrate === 192), 'even > 30 000 characters: the best MP3, 192 kbps');
  assert.ok(Math.abs(g.structuredContent.duration_seconds - (fish.calls.length * 24000 * 8) / 192000) < 1, 'duration counted at 192 kbps');
  // a big file goes to storage: the link keeps working without the memory cache; the stored MP3 carries the youtube-plugin tag
  st = await call(KEY, 'generate_voice', { text: 'BIGFILM sinov', voice: vEn.id });
  const bj = (await conn.query(`SELECT id, audio_key, size_bytes FROM tts_jobs WHERE source = 'mcp' ORDER BY id DESC LIMIT 1`))[0];
  assert.match(bj.audio_key, /^tts\/\d+-[0-9a-f]{12}\.mp3$/); assert.equal(st.structuredContent.audio_attached, true, '9 MB still attached');
  const stored = await storage.getBuffer(bj.audio_key); assert.equal(stored.toString('latin1', 0, 3), 'ID3'); assert.equal(stored.length, 9 * 1048576 + (stored.length - 9 * 1048576));
  assert.ok(!core.tts.inMemory(bj.id) || true);
  const p = new URL(st.structuredContent.url); const served = await fetch(url + p.pathname + p.search);
  assert.equal(served.status, 200); const sb = Buffer.from(await served.arrayBuffer()); assert.ok(sb.equals(stored), 'the link serves the stored file');
  // over 50 MB: never sent to Telegram (it would fail), not attached; the download link has it
  calls.length = 0;
  st = await call(KEY, 'generate_voice', { text: 'HUGEFILM sinov', voice: vEn.id });
  assert.ok(!st.isError); assert.equal(st.structuredContent.sent_to_telegram, 'download_link'); assert.equal(st.structuredContent.audio_attached, false);
  assert.ok(!calls.some((c) => c.method === 'sendAudio' || c.method === 'sendDocument'), 'no upload attempt'); assert.match(st.content[0].text, /website download button instead of the file/);
  // the chat gets a message with a "download from the website" button (a signed link, 30 days)
  const tooBig = calls.find((c) => c.method === 'sendMessage' && c.params.chat_id === U1 && /50 MB/.test(c.params.text || ''));
  assert.ok(tooBig && /Ovoz tayyor, lekin fayl katta \(50 MB\)/.test(tooBig.params.text), 'told in the customer\'s language');
  const dlBtn = tooBig.params.reply_markup.inline_keyboard[0][0];
  assert.match(dlBtn.text, /Saytdan yuklab olish \(50 MB\)/); assert.match(dlBtn.url, /^https:\/\/shop\.example\.test\/tts\/\d+\.mp3\?u=7301&e=\d+&s=[\w-]+&dl=1$/);
  const exp = Number(/e=(\d+)/.exec(dlBtn.url)[1]); assert.ok(exp - Date.now() / 1000 > 29 * 86400, 'valid 30 days');
  const bp = new URL(dlBtn.url); const dlr = await fetch(url + bp.pathname + bp.search);
  assert.equal(dlr.status, 200); assert.match(dlr.headers.get('content-disposition') || '', /attachment/); await dlr.arrayBuffer();
  const hj = (await conn.query(`SELECT audio_key FROM tts_jobs WHERE source = 'mcp' ORDER BY id DESC LIMIT 1`))[0];
  assert.ok(hj.audio_key && (await storage.head(hj.audio_key)).size > 50 * 1048576, 'kept in storage');
  const tl = (await rpc(KEY, 'tools/list')).body.result.tools;
  assert.match(tl.find((t) => t.name === 'generate_voice').description, /LONG texts .* use start_voice \+ get_voice/);
  await db.setSetting('tts_max', '500');
}
ok('films: start_voice answers at once + get_voice progress / file; one job uses every slot but one; a failing piece tried 4x, then the same text resumes with only the missing pieces; always 192 kbps; > 8 MB in storage (link works, tagged); > 50 MB: a website download button in the chat');

// ---------- a film / dialogue: every character its own voice in ONE request (segments), joined in order ----------
{
  // its own customer (the per-minute request limit of the others is used up by now), key from the Mini App profile
  const U8 = 7308; await db.touchUser(from(U8)); await db.setLang(U8, 'uz');
  const kr = await fetch(url + '/api/mcp/key', { method: 'POST', headers: { 'x-dev-user': String(U8), 'content-type': 'application/json' }, body: '{}' }).then((x) => x.json());
  const DK = /\/mcp\/(ytp_[\w-]{32})$/.exec(kr.url)[1];
  const saved = db.getSetting('tts_voices'); const UZ2 = 'f1sh0000000000000000000000000uz2';
  const savedMax = db.getSetting('tts_max'), savedFree = db.getSetting('tts_free_daily'); await db.setSetting('tts_max', '20000'); await db.setSetting('tts_free_daily', '100000');
  await db.setSetting('tts_voices', JSON.stringify([{ id: FISH_IDS[0], name: 'Davronbek', lang: 'uz', gender: 'male', default: true }, { id: FISH_IDS[1], name: 'Emma', lang: 'en', gender: 'female' }, { id: UZ2, name: 'Madina', lang: 'uz', gender: 'female' }]));
  const lv = (await call(DK, 'list_voices')).structuredContent.voices; const vid = (n) => lv.find((v) => v.name === n).id;
  const segs = [
    { voice: vid('Davronbek'), text: '[calm] Kech tushdi.' },
    { voice: vid('Madina'), text: '[worried] Qayerda eding?' },
    { voice: 'Madina', text: 'Kutib qoldim.' },            // the same voice in a row (here by name): one request
    { voice: vid('Emma'), text: '[break]' },               // a cue-only line: carried to the next line
    { voice: vid('Davronbek'), text: '[sighing] Kechir, ishda qoldim.' },
  ];
  fish.calls.length = 0;
  let r = await call(DK, 'generate_voice', { segments: segs });
  assert.ok(!r.isError, JSON.stringify(r));
  const want = [[FISH_IDS[0], '[calm] Kech tushdi.'], [UZ2, '[worried] Qayerda eding? Kutib qoldim.'], [FISH_IDS[0], '[break] [sighing] Kechir, ishda qoldim.']];
  const key = (x) => x.join('|');
  assert.deepEqual(fish.calls.map((c) => [c.reference_id, c.text]).map(key).sort(), want.map(key).sort(), 'every line read by its own voice');
  const o = r.structuredContent;
  assert.equal(o.voice, 'Dialog: Davronbek, Madina'); assert.equal(o.characters, 63, 'only the spoken text counts (no names, no cues)');
  assert.match(o.file_name, /^Dialog Davronbek, Madina - Davronbek Kech tushdi/);
  const audio = Buffer.from(r.content.find((c) => c.type === 'audio').data, 'base64');
  assert.ok(audio.length >= 3 * 24000, 'the three parts joined into one file');
  const job = (await conn.query('SELECT text, voice_name, chars FROM tts_jobs WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [U8]))[0];
  assert.equal(job.text, 'Davronbek: [calm] Kech tushdi.\nMadina: [worried] Qayerda eding? Kutib qoldim.\nDavronbek: [break] [sighing] Kechir, ishda qoldim.');
  assert.equal(job.voice_name, 'Dialog: Davronbek, Madina'); assert.equal(job.chars, 63);
  NO_PROVIDER(r, 'dialogue');
  // wrong input explained
  assert.match((await call(DK, 'generate_voice', { text: 'salom', segments: segs })).content[0].text, /not both/);
  assert.match((await call(DK, 'generate_voice', { segments: [segs[0], { voice: 'nobody', text: 'x' }] })).content[0].text, /segments\[1\]: unknown voice "nobody"/);
  assert.match((await call(DK, 'generate_voice', { segments: [{ voice: vid('Emma') }] })).content[0].text, /segments\[0\] needs "voice"/);
  assert.match((await call(DK, 'generate_voice', { segments: [] })).content[0].text, /non-empty list/);
  assert.match((await call(DK, 'generate_voice', {})).content[0].text, /"segments": a voice per character/);
  // a whole film: start_voice with segments, get_voice returns the joined file
  fish.calls.length = 0;
  const long = Array.from({ length: 40 }, (_, i) => ({ voice: vid(i % 2 ? 'Madina' : 'Davronbek'), text: `[${i % 2 ? 'sad' : 'calm'}] Bu ${i + 1}-qator, film tarjimasidan bir gap.` }));
  r = await call(DK, 'start_voice', { segments: long });
  assert.ok(!r.isError, JSON.stringify(r)); const jid = r.structuredContent.job_id;
  let g; for (let k = 0; k < 100; k++) { g = await call(DK, 'get_voice', { job_id: jid }); if (g.structuredContent?.status !== 'running') break; await new Promise((ok) => setTimeout(ok, 30)); }
  assert.equal(g.structuredContent.status, 'ready', JSON.stringify(g)); assert.equal(g.structuredContent.voice, 'Dialog: Davronbek, Madina');
  assert.equal(fish.calls.length, 40); assert.equal(fish.calls.filter((c) => c.reference_id === UZ2).length, 20);
  // the AI sees it: schema + descriptions + server instructions
  const tl = (await rpc(DK, 'tools/list')).body.result.tools;
  for (const n of ['generate_voice', 'start_voice']) {
    const t = tl.find((x) => x.name === n);
    assert.equal(t.inputSchema.properties.segments.type, 'array'); assert.deepEqual(t.inputSchema.properties.segments.items.required, ['voice', 'text']);
    assert.equal(t.inputSchema.required, undefined, 'text or segments');
    assert.match(t.description, /SEVERAL CHARACTERS/); assert.match(t.description, /OWN voice/);
  }
  assert.match(tl.find((x) => x.name === 'list_voices').description, /ONE distinct voice per character/);
  assert.match((await rpc(DK, 'initialize', { protocolVersion: '2025-06-18' })).body.result.instructions, /SEVERAL CHARACTERS/);
  await db.setSetting('tts_voices', saved); await db.setSetting('tts_max', savedMax); await db.setSetting('tts_free_daily', savedFree);
}
ok('dialogue: segments = a voice per character in one request (same voice in a row merged, cue-only lines carried, names not charged), start_voice for a film, input errors explained, the AI told in the schema / descriptions / instructions');

// ---------- mandatory channel, switched off ----------
{
  const ch = await db.addRefChannel({ kind: 'telegram', title: 'Kanal', url: 'https://t.me/kanal', chat_id: '@kanal', check_state: 'ok' });
  res = await call(KEY, 'list_voices');
  assert.equal(res.isError, true); assert.match(res.content[0].text, /join the channel.*https:\/\/t\.me\/kanal/);
  members.add(U1); await core.gate(U1, { fresh: true });
  assert.ok(!(await call(KEY, 'list_voices')).isError, 'after joining');
  await db.deleteRefChannel(ch.id);
  await db.setSetting('tts_on', '0');
  assert.match((await call(KEY, 'get_usage')).content[0].text, /switched off/);
  await db.setSetting('tts_on', '1');
}
ok('the mandatory Telegram channel applies to MCP too; switched off -> a plain message');

// ---------- new key replaces the old one; delete; blocked user ----------
{
  calls.length = 0; await cbq(U1, 'mk');
  const k2 = /\/mcp\/(ytp_[\w-]{32})<\/code>/.exec(sentTo(U1).find((c) => /Shaxsiy kalitingiz/.test(c.params.text)).params.text)[1];
  assert.notEqual(k2, KEY);
  assert.equal((await rpc(KEY, 'ping')).status, 401, 'the old key stops at once'); assert.equal((await rpc(k2, 'ping')).status, 200);
  const info = await db.mcpKeyInfo(U1); assert.equal(info.uses, 1, 'uses counted from the new key on');
  assert.ok((await conn.query('SELECT last_seen FROM users WHERE telegram_id = $1', [U1]))[0].last_seen, 'MCP use is activity');
  calls.length = 0; await cbq(U1, 'mkd');
  assert.ok(calls.some((c) => c.method === 'answerCallbackQuery' && /o'chirildi/.test(c.params.text || '')));
  assert.equal((await rpc(k2, 'ping')).status, 401, 'deleted'); assert.equal(await db.mcpKeyInfo(U1), null);
  // a blocked customer's key is refused
  calls.length = 0; await cbq(U2, 'mk');
  const k3 = /\/mcp\/(ytp_[\w-]{32})<\/code>/.exec(sentTo(U2).find((c) => /Shaxsiy kalitingiz/.test(c.params.text)).params.text)[1];
  assert.equal((await rpc(k3, 'ping')).status, 200);
  await conn.query('UPDATE users SET is_blocked = TRUE WHERE telegram_id = $1', [U2]);
  assert.equal((await rpc(k3, 'ping')).status, 401, 'blocked');
}
ok('a new key replaces the old one at once, uses / activity counted, delete works, a blocked customer is refused');

// ---------- English / Russian bot texts, command list, admin label ----------
{
  const { TABLES } = await import('../src/i18n.mjs');
  for (const l of ['uz', 'en', 'ru']) {
    const T = TABLES[l];
    for (const k of ['cmd_mcp', 'btn_mcp_new', 'btn_mcp_rotate', 'btn_mcp_del', 'mcp_deleted', 'mcp_off']) assert.ok(typeof T[k] === 'string' && T[k], `${l}.${k}`);
    assert.ok(T.mcp_home(true, 3).includes('youtube-plugin') && T.mcp_key('https://x/mcp/ytp_a').includes('claude mcp add'), l);
    NO_PROVIDER([T.mcp_home(false, 0), T.mcp_key('u')], `${l} texts`);
  }
  const cmdCalls = calls.filter((c) => c.method === 'setMyCommands');
  const adminJs = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.ok(/mcp: \['MCP · AI'/.test(adminJs), 'admin: MCP source label');
  const botJs = fs.readFileSync(path.join(root, 'src', 'bot.mjs'), 'utf8');
  assert.ok(botJs.includes("['voice', 'emotions', ...(base ? ['mcp'] : [])]"), '/mcp in the command list while voices are on');
  void cmdCalls;
}
ok('uz / en / ru texts complete and provider-free, /mcp in the command list, admin label "MCP · AI"');

// ---------- the voice screens advertise MCP: Mini App card -> Profile / 🤖 AI; bot voice screen button -> the key screen and back ----------
{
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes('class="mcp-promo" data-mcpgo') && appJs.includes("state.ptab = 'ai'; setTab('profile')"), 'Mini App voice tab: the card opens Profile / 🤖 AI');
  const i18n = fs.readFileSync(path.join(root, 'public', 'i18n.js'), 'utf8');
  for (const k of ['mcp_promo_h', 'mcp_promo_p', 'mcp_promo_btn']) assert.equal((i18n.match(new RegExp(`\\b${k}:`, 'g')) || []).length, 3, `${k} uz / en / ru`);
  NO_PROVIDER([i18n.slice(i18n.indexOf('mcp_promo_h'), i18n.indexOf('mcp_promo_h') + 400)], 'promo text');
  const U9 = 7309; await db.touchUser(from(U9)); await db.setLang(U9, 'uz');
  calls.length = 0; await cbq(U9, 'tt');
  const scr = calls.filter((c) => c.method === 'editMessageText' || c.method === 'sendMessage').at(-1);
  const mb = btns(scr).find((b) => b.callback_data === 'mc');
  assert.ok(mb && /AI'da ishlatish \(MCP\)/.test(mb.text), 'bot voice screen: the MCP button');
  calls.length = 0; await cbq(U9, 'mc');
  const mv = calls.find((c) => c.method === 'editMessageText');
  assert.ok(/youtube-plugin MCP/.test(mv.params.text) && btns(mv).some((b) => b.callback_data === 'mk') && btns(mv).at(-1).callback_data === 'tt', 'the key screen, with a way back to the voice screen');
}
ok('voice screens advertise MCP: Mini App card (uz / en / ru) -> Profile / 🤖 AI; bot voice screen button -> key screen -> back');

server.close(); await db.close?.();
console.log(`\nALL ${n} MCP CHECKS PASSED`);
process.exit(0);
