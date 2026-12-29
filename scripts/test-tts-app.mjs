// Mini App "Ovoz" tab API: GET /api/tts (voices, prefs, format, quote, history), POST /api/tts (generate + the FILE in the chat:
// MP3 -> sendAudio with title/performer, WAV -> sendDocument), POST /api/tts/prefs (validated, incl. format), the signed
// /tts/<id>.(mp3|wav) player route and /api/state tts.on. Fake Fish Audio (MP3 or a real WAV header) + fake Telegram.
// Usage: node scripts/test-tts-app.mjs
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
import { CUE_RE, tagCatalog } from '../src/tts-tags.mjs';
import { charCount, cleanText } from '../src/tts.mjs';
import { voiceAlias as AL } from '../src/mcp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'tts-app-test-stock-key-0123456789ab' });
const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-ttsapp-')) });
let n = 0; const ok = (m) => console.log('ok', ++n, m);

// ---------- fake Fish Audio: a recognisable MP3-ish body per call, or a real-looking WAV when asked for one ----------
const WAV_RATE = 48000;   // 24 kHz, 16-bit mono -> 48000 bytes per second
const fakeWav = (seconds, fill) => {
  const data = Math.round(WAV_RATE * seconds); const b = Buffer.alloc(44 + data, fill);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24);
  b.writeUInt32LE(WAV_RATE, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(0xFFFFFFFF, 40);   // streamed: placeholder data size, as Fish sends it
  return b;
};
const MP3_BYTES = 24000;   // 1 s at 192 kbps (src/tts.mjs MP3_KBPS)
const fish = { calls: [], fail: null };
const ttsFetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.hostname === 'api.fish.audio' && u.pathname === '/v1/tts') {
    const body = JSON.parse(opts.body);
    fish.calls.push({ ...body, model: opts.headers.model });
    if (fish.fail) return new Response(JSON.stringify({ message: 'boom' }), { status: fish.fail });
    if (body.format === 'wav') return new Response(fakeWav(2, fish.calls.length % 250), { status: 200, headers: { 'content-type': 'audio/wav' } });
    const buf = Buffer.alloc(MP3_BYTES, fish.calls.length % 250); buf.write('ID3', 0);
    return new Response(buf, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }
  return new Response('nf', { status: 404 });
};
// ---------- fake Telegram ----------
const calls = []; const tgState = { blocked: false, audioRefused: false };
const blockedErr = () => Object.assign(new Error('Forbidden: bot was blocked by the user'), { code: 403 });
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { id: 1, username: 'testbot' };
  if (method === 'sendVoice') throw new Error('sendVoice must not be used any more: results are files');
  if (method === 'sendAudio') {
    if (tgState.blocked) throw blockedErr();
    if (tgState.audioRefused) throw Object.assign(new Error('Bad Request: wrong file type'), { code: 400 });
    return { message_id: 5, audio: { file_id: `AUDIO-${calls.length}`, duration: 1 } };
  }
  if (method === 'sendDocument') { if (tgState.blocked) throw blockedErr(); return { message_id: 6, document: { file_id: `DOC-${calls.length}` } }; }
  return { message_id: 1 };
} };
const sends = (from) => calls.slice(from).filter((c) => c.method === 'sendAudio' || c.method === 'sendDocument' || c.method === 'sendVoice');
const env = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test', FISH_API_KEY: 'fish-test-key' };
const core = createCore({ db, tg, env, root, storage, ttsFetch }); await core.init();
const bot = createBot({ db, tg, core, env }); await bot.init();
const admin = createAdmin({ db, core, tg, env, root });
const server = createHttp({ db, core, bot, env, root, admin });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
const U = async (uid, p, body) => { const r = await fetch(url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dev-user': String(uid), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const raw = (p, headers = {}) => fetch(url + p, { headers });

const U1 = 7101, U2 = 7102, ADMIN = 9001;
for (const id of [U1, U2, ADMIN]) await db.touchUser({ id, first_name: 'T' + id, username: 'u' + id, language_code: 'uz' });

// ---------- switched off: no tab, generation refused ----------
let st = await U(U1, '/api/state');
assert.equal(st.status, 200); assert.deepEqual(st.body.tts, { on: false }, '/api/state says the feature is off');
let r = await U(U1, '/api/tts');
assert.equal(r.status, 200); assert.equal(r.body.on, false); assert.deepEqual(r.body.voices, []);
r = await U(U1, '/api/tts', { text: 'salom' });
assert.equal(r.status, 503); assert.equal(r.body.code, 'off'); assert.equal(r.body.error, "Ovoz generatsiya qilish hozircha o'chirilgan");
assert.doesNotMatch(r.body.error, /yaratish/, 'customer wording: "Generatsiya qilish", never "yaratish"');
assert.equal((await fetch(url + '/api/tts')).status, 401, 'no Telegram auth -> 401');
ok('off by default: /api/state tts.on=false, POST /api/tts -> 503 off, unauthenticated -> 401');

// ---------- configured ----------
await db.setSetting('tts_on', '1');
await db.setSetting('tts_voices', JSON.stringify([
  { id: 'v-uz', name: 'Aziz', lang: 'uz', sample: 'https://cdn.example.test/aziz.mp3', cover: 'https://cdn.example.test/aziz.jpg' },
  { id: 'v-ru', name: 'Olga <b>', lang: 'ru', default: true, sample: 'javascript:alert(1)' },
]));
await db.setSetting('tts_free_daily', '20'); await db.setSetting('tts_price', '1000'); await db.setSetting('tts_max', '200');
st = await U(U1, '/api/state');
assert.equal(st.body.tts.on, true, '/api/state tts.on follows the settings');
r = await U(U1, '/api/tts');
assert.equal(r.status, 200);
assert.equal(r.body.on, true);
assert.deepEqual(r.body.voices.map((v) => v.id), [AL('v-uz'), AL('v-ru')], 'voices go out under an alias, never the provider id');
assert.deepEqual(Object.keys(r.body.voices[0]).sort(), ['cover', 'default', 'gender', 'id', 'lang', 'name', 'sample']);
assert.match(r.body.voices[0].sample, new RegExp(`^/tts-vs/${AL('v-uz')}\\?v=[0-9a-f]{8}$`), 'a sample through this server'); assert.equal(r.body.voices[1].sample, '', 'only https sample links');
assert.equal(r.body.voices[1].default, true);
assert.match(r.body.voices[0].cover, new RegExp(`^/tts-vc/${AL('v-uz')}\\?v=[0-9a-f]{8}$`), 'a logo through this server');
{ const raw = JSON.stringify(r.body); assert.ok(!raw.includes('cdn.example.test') && !raw.includes('"v-uz"') && !raw.includes('"v-ru"'), 'no provider address / id anywhere in the answer'); }
// own stored logos / samples keep working through the alias route too; plain http links are dropped
{
  const keep = db.getSetting('tts_voices');
  const covers = ['https://old-name.onrender.com/tts-cover/v-uz-logo1.webp?v=1798442551794', 'http://localhost:9/tts-cover/v-uz-logo1.png', 'http://evil.example.test/x.png', 'https://a.test/x.png'];
  await db.setSetting('tts_voices', JSON.stringify(covers.map((cover, i) => ({ id: `v-c${i}xxxxx`, name: 'C' + i, lang: 'uz', cover }))));
  const got = (await U(U1, '/api/tts')).body.voices.map((v) => v.cover);
  assert.ok(/^\/tts-vc\/v_/.test(got[0]) && /^\/tts-vc\/v_/.test(got[1]) && got[2] === '' && /^\/tts-vc\/v_/.test(got[3]), JSON.stringify(got));
  await db.setSetting('tts_voices', keep);
}
// the alias routes: the provider's sample / logo fetched by THIS server once (cached), byte ranges for iOS; nothing else is proxied
{
  const realFetch = globalThis.fetch; let ext = 0;
  const SAMPLE = Buffer.alloc(5000, 9), LOGO = Buffer.from('fake-jpeg-bytes');
  globalThis.fetch = async (u, o) => {
    const s = String(u);
    if (s === 'https://cdn.example.test/aziz.mp3') { ext++; return new Response(SAMPLE, { status: 200, headers: { 'content-type': 'audio/mpeg' } }); }
    if (s === 'https://cdn.example.test/aziz.jpg') { ext++; return new Response(LOGO, { status: 200, headers: { 'content-type': 'image/jpeg' } }); }
    return realFetch(u, o);
  };
  try {
    const sp = new URL(url + r.body.voices[0].sample);
    let a = await raw(sp.pathname + sp.search);
    assert.equal(a.status, 200); assert.equal(a.headers.get('content-type'), 'audio/mpeg'); assert.ok(Buffer.from(await a.arrayBuffer()).equals(SAMPLE));
    a = await raw(sp.pathname, { range: 'bytes=0-99' }); assert.equal(a.status, 206); assert.equal(a.headers.get('content-range'), 'bytes 0-99/5000'); await a.arrayBuffer();
    assert.equal(ext, 1, 'fetched once, then served from memory');
    const cp = new URL(url + r.body.voices[0].cover);
    a = await raw(cp.pathname + cp.search); assert.equal(a.status, 200); assert.equal(a.headers.get('content-type'), 'image/jpeg'); assert.ok(Buffer.from(await a.arrayBuffer()).equals(LOGO));
    assert.equal((await raw(`/tts-vs/${AL('v-ru')}`)).status, 404, 'a javascript: "sample" is never fetched');
    assert.equal((await raw('/tts-vs/v_0123456789')).status, 404, 'unknown alias');
    assert.equal((await raw('/tts-vs/../../.env')).status, 404);
    assert.equal(ext, 2);
  } finally { globalThis.fetch = realFetch; }
}
const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
assert.ok(!/fish/i.test(appJs) && !/fish/i.test(fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8')) && !/fish/i.test(fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8')) && !/fish/i.test(fs.readFileSync(path.join(root, 'public', 'i18n.js'), 'utf8')), 'the page source never names the voice provider');
assert.match(appJs, /<img src="\$\{esc\(v\.cover\)\}" alt="" decoding="async"/, 'voice logos load eagerly (a lazy image inside a hidden tab may never start)');
assert.equal(r.body.voice, AL('v-ru'), 'no preference yet -> the default voice'); assert.equal(r.body.speed, 1);
assert.equal(r.body.vlang, 'ru', 'no English voice: the shown language is the default voice\'s');
assert.deepEqual(r.body.vlangs, [{ code: 'uz', count: 1 }, { code: 'ru', count: 1 }], 'only languages that have voices, in order en, uz, ru, other');
assert.deepEqual(r.body.speeds, [0.75, 0.9, 1, 1.15, 1.3, 1.5]);
assert.equal(r.body.format, 'mp3', 'no preference yet -> MP3'); assert.deepEqual(r.body.formats, ['mp3', 'wav']);
assert.deepEqual(r.body.quote, { freeLeft: 20, freeDaily: 20, price: 1000, max: 200, exempt: false });
assert.equal(r.body.balance, 0); assert.deepEqual(r.body.history, []);
// [emotion] cues for the composer chips / picker, in the customer's language
assert.deepEqual(r.body.tags, tagCatalog('uz'), 'GET /api/tts carries the cue catalog');
assert.deepEqual(r.body.tags.map((g) => g.id), ['emo', 'tone', 'sound', 'pause']);
for (const k of ['happy', 'excited', 'sad', 'whispering', 'laughing', 'sighing', 'break', 'angry']) assert.ok(r.body.tags.some((g) => g.tags.some((t) => t.tag === k)), `quick chip ${k} exists in the catalog`);
assert.ok(r.body.tags.every((g) => g.name && g.tags.every((t) => t.tag && t.emoji && t.label)));
// the Mini App prices on the device: its copy of CUE_RE and its character count must be the server's, or the live price lies
{ const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  const line = (re) => { const m = app.match(re); assert.ok(m, 'app.js: ' + re); return m[0]; };
  const appRe = line(/^const CUE_RE = .+;$/m);
  assert.equal(appRe, `const CUE_RE = ${CUE_RE.toString()};`, 'public/app.js CUE_RE == src/tts-tags.mjs CUE_RE');
  const ttsLen = new Function(`${line(/^const ttsClean = .+;$/m)}\n${appRe}\n${line(/^const ttsLen = .+;/m)}\nreturn ttsLen;`)();
  for (const t of ['Salom!', '  [happy]   Salom!  [laughing] Ha-ha ', '[whispering] Bu sir.\n\n\n[break] Tamom', '<whisper>sekin</whisper> va [whispering nervously] yana', '[break]', '😊 [sad]emoji\t\tbor', '[unclosed salom', '[a][b][c] x', 'a\r\nb [' + 'x'.repeat(60) + '] c'])
    assert.equal(ttsLen(t), charCount(cleanText(t)), `device count == server count for ${JSON.stringify(t)}`); }
const aq = (await U(ADMIN, '/api/tts')).body.quote; assert.equal(aq.exempt, true); assert.equal(aq.freeLeft, null, 'admins: no limit');
ok('GET /api/tts: voices (https-only samples), default voice + speed + format (mp3), speeds, formats, quote, balance, empty history');

// ---------- prefs ----------
r = await U(U1, '/api/tts/prefs', { voice: 'nope' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'no_voice');
r = await U(U1, '/api/tts/prefs', { speed: 2 }); assert.equal(r.status, 400); assert.equal(r.body.code, 'speed');
r = await U(U1, '/api/tts/prefs', { speed: 'fast' }); assert.equal(r.status, 400, 'not a number');
r = await U(U1, '/api/tts/prefs', {}); assert.equal(r.status, 400);
r = await U(U1, '/api/tts/prefs', { format: 'ogg' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'format');
r = await U(U1, '/api/tts/prefs', { format: 'WAV' }); assert.equal(r.status, 400, 'format is exact: lower-case only');
r = await U(U1, '/api/tts/prefs', { voice: AL('v-uz'), format: 'ogg' }); assert.equal(r.status, 400, 'a bad format refuses the whole update');
assert.equal((await U(U1, '/api/tts')).body.voice, AL('v-ru'), 'nothing saved from a refused update');
r = await U(U1, '/api/tts/prefs', { voice: AL('v-uz'), speed: 1.15 }); assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true, voice: AL('v-uz'), speed: 1.15, format: 'mp3' });
r = await U(U1, '/api/tts/prefs', { speed: 0.9 }); assert.equal(r.body.voice, AL('v-uz'), 'voice kept when only the speed changes'); assert.equal(r.body.speed, 0.9);
r = await U(U1, '/api/tts/prefs', { format: 'wav' }); assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true, voice: AL('v-uz'), speed: 0.9, format: 'wav' });
r = await U(U1, '/api/tts'); assert.equal(r.body.voice, AL('v-uz')); assert.equal(r.body.speed, 0.9); assert.equal(r.body.format, 'wav', 'format persisted');
assert.equal((await db.getTtsPrefs(U1)).tts_format, 'wav');
r = await U(U1, '/api/tts/prefs', { format: 'mp3' }); assert.equal(r.body.format, 'mp3'); assert.equal(r.body.speed, 0.9, 'speed kept when only the format changes');
ok('GET /api/tts: cue catalog (uz) with the quick chips; the Mini App cue regex + character count match the server');
ok('POST /api/tts/prefs: unknown voice / speed / format refused (400 format), partial updates kept, format persisted');

// ---------- generate: free allowance, chat voice message, history ----------
const before = calls.length;
r = await U(U1, '/api/tts', { text: '  Salom,   dunyo!  ' });   // cleaned: "Salom, dunyo!" = 13 chars, all free
assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(r.body.ok, true); assert.equal(r.body.sent, true);
assert.equal(r.body.job.chars, 13); assert.equal(r.body.job.cost, 0); assert.equal(r.body.job.voice, 'Aziz'); assert.equal(r.body.job.speed, 0.9);
assert.equal(r.body.job.duration, 1);
assert.equal(r.body.job.format, 'mp3');
assert.match(r.body.job.url, new RegExp(`^/tts/${r.body.job.id}\\.mp3\\?u=${U1}&e=\\d+&s=[\\w-]{22}$`));
assert.equal(r.body.balance, 0); assert.equal(r.body.quote.freeLeft, 7);
assert.equal(fish.calls.at(-1).reference_id, 'v-uz'); assert.equal(fish.calls.at(-1).prosody.speed, 0.9); assert.equal(fish.calls.at(-1).text, 'Salom, dunyo!');
assert.equal(fish.calls.at(-1).format, 'mp3'); assert.equal(fish.calls.at(-1).mp3_bitrate, 192);
const sent1 = sends(before);
assert.equal(sent1.length, 1, 'exactly one file sent'); const sv = sent1[0];
assert.equal(sv.method, 'sendAudio', 'MP3 goes to the chat as an audio file (music player)');
assert.equal(sv.params.chat_id, U1); assert.equal(sv.files.audio.buffer.length, MP3_BYTES);
assert.equal(sv.files.audio.filename, 'Aziz - Salom, dunyo!.mp3', 'file name: "<voice> - <first words>.mp3"');
assert.equal(sv.params.title, 'Salom, dunyo!', 'title = the text'); assert.equal(sv.params.performer, 'Aziz', 'performer = the voice'); assert.equal(sv.params.duration, 1);
assert.match(sv.params.caption, /Aziz/); assert.match(sv.params.caption, /bepul/); assert.match(sv.params.caption, /MP3/);
assert.equal(sv.params.parse_mode, 'HTML');
const job1 = r.body.job;
assert.equal((await db.ttsGet(job1.id)).file_id, `AUDIO-${calls.indexOf(sv) + 1}`, 'the Telegram file_id is stored on the job');
assert.equal((await db.ttsGet(job1.id)).source, 'app'); assert.equal((await db.ttsGet(job1.id)).format, 'mp3');
r = await U(U1, '/api/tts');
assert.equal(r.body.history.length, 1);
assert.deepEqual(Object.keys(r.body.history[0]).sort(), ['at', 'chars', 'cost', 'duration', 'format', 'id', 'speed', 'text', 'url', 'voice']);
assert.equal(r.body.history[0].id, job1.id); assert.equal(r.body.history[0].text, 'Salom, dunyo!'); assert.ok(r.body.history[0].at > 1e9);
assert.equal(r.body.history[0].format, 'mp3'); assert.match(r.body.history[0].url, /^\/tts\/\d+\.mp3\?/);
ok('POST /api/tts: free characters first, Fish Audio called with voice + speed + mp3 @192, MP3 file sent via sendAudio (title/performer/duration), file_id kept, history with format');

// explicit voice / speed in the request win; an unknown voice is refused
r = await U(U1, '/api/tts', { text: 'abc', voice: AL('v-ru'), speed: 1.5 });
assert.equal(r.status, 200); assert.equal(r.body.job.voice, 'Olga <b>'); assert.equal(fish.calls.at(-1).prosody.speed, 1.5);
r = await U(U1, '/api/tts', { text: 'abc', voice: 'ghost' });
assert.equal(r.status, 400); assert.equal(r.body.code, 'no_voice');
ok('POST /api/tts: voice + speed from the request; unknown voice -> 400');

// ---------- too long / empty / insufficient ----------
r = await U(U1, '/api/tts', { text: 'x'.repeat(201) });
assert.equal(r.status, 400); assert.equal(r.body.code, 'too_long'); assert.match(r.body.error, /200/); assert.equal(r.body.quote.max, 200);
r = await U(U1, '/api/tts', { text: '   ' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'empty');
r = await U(U1, '/api/tts', { text: 42 }); assert.equal(r.body.code, 'empty', 'a non-string text is empty, never a crash');
const fishN = fish.calls.length;
r = await U(U1, '/api/tts', { text: 'y'.repeat(150) });   // 4 free left -> 146 paid -> 146 so'm, balance 0
assert.equal(r.status, 402); assert.equal(r.body.code, 'insufficient');
assert.equal(r.body.error, "Balans yetarli emas: kerak 146 so'm, balansda 0 so'm");
assert.equal(r.body.balance, 0); assert.equal(r.body.quote.freeLeft, 4);
assert.equal(fish.calls.length, fishN, 'nothing sent to Fish Audio without the money');
ok('too long -> 400 (+ max), empty -> 400, insufficient -> 402 with the amount needed and nothing generated');

// paid from the balance; the language follows the customer
await db.creditBalance(U1, 1000, 'admin', 'test');
await U(U1, '/api/lang', { lang: 'en' });
r = await U(U1, '/api/tts', { text: 'y'.repeat(150) });
assert.equal(r.status, 200); assert.equal(r.body.job.cost, 146); assert.equal(r.body.balance, 854); assert.equal(r.body.quote.freeLeft, 0);
assert.match(calls.filter((c) => c.method === 'sendAudio').at(-1).params.caption, /146 UZS/);
r = await U(U1, '/api/tts', { text: 'z'.repeat(201) }); assert.match(r.body.error, /too long/);
await U(U1, '/api/lang', { lang: 'uz' });
ok("paid from the so'm balance (rounded up); captions and errors in the customer's language");

// the bot is blocked: the customer still gets the result in the app (and nothing else is tried after a 403)
tgState.blocked = true;
let mark = calls.length;
r = await U(U1, '/api/tts', { text: 'bloklangan' });
assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.sent, false);
assert.deepEqual(sends(mark).map((c) => c.method), ['sendAudio'], '403 -> no sendDocument retry');
tgState.blocked = false;
const job2 = r.body.job;
// the audio form refused (400): the same MP3 bytes go as a document
tgState.audioRefused = true;
await U(7799, '/api/state'); mark = calls.length;
r = await U(7799, '/api/tts', { text: 'audio rad etildi' });   // another customer: U1 is near its per-minute limit
assert.equal(r.body.sent, true);
assert.deepEqual(sends(mark).map((c) => c.method), ['sendAudio', 'sendDocument'], 'falls back to sendDocument');
assert.equal(calls.at(-1).files.document.buffer.length, MP3_BYTES); assert.match(calls.at(-1).files.document.filename, /\.mp3$/);
assert.equal((await db.ttsGet(r.body.job.id)).file_id, `DOC-${calls.length}`, 'the document file_id is kept');
tgState.audioRefused = false;
// Fish Audio fails: refunded, 502 with the message
fish.fail = 503;
r = await U(U1, '/api/tts', { text: 'q'.repeat(10) });
assert.equal(r.status, 502); assert.equal(r.body.code, 'failed'); assert.match(r.body.error, /10 so'm balansga qaytarildi/); assert.equal(r.body.balance, (await db.getUser(U1)).balance_uzs);
fish.fail = null;
ok('a blocked bot does not fail the request (sent:false); refused audio -> sendDocument; a Fish Audio failure -> 502 + refund message');

// ---------- WAV: Fish asked for wav, the chat gets a .wav document, the job + link carry the format ----------
const U3 = 7103;
await db.touchUser({ id: U3, first_name: 'T' + U3, username: 'u' + U3, language_code: 'uz' });
await db.creditBalance(U3, 1000, 'admin', 'test');   // past the 20 free characters
mark = calls.length; const fishW = fish.calls.length;
r = await U(U3, '/api/tts', { text: 'Salom do‘stlar, bugun', voice: AL('v-uz'), format: 'wav' });
assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.sent, true);
assert.equal(fish.calls.length, fishW + 1); assert.equal(fish.calls.at(-1).format, 'wav', 'Fish Audio asked for WAV');
assert.equal(fish.calls.at(-1).mp3_bitrate, undefined, 'no mp3_bitrate for WAV');
const wjob = r.body.job;
assert.equal(wjob.format, 'wav');
assert.match(wjob.url, new RegExp(`^/tts/${wjob.id}\\.wav\\?u=${U3}&e=\\d+&s=[\\w-]{22}$`));
assert.equal(wjob.duration, 2, 'WAV duration from the header byte rate (data size placeholder ignored)');
const ws = sends(mark);
assert.equal(ws.length, 1); assert.equal(ws[0].method, 'sendDocument', 'WAV goes as a document');
assert.equal(ws[0].params.chat_id, U3);
assert.equal(ws[0].files.document.filename, 'Aziz - Salom do‘stlar, bugun.wav');
assert.equal(ws[0].files.document.buffer.toString('ascii', 0, 4), 'RIFF'); assert.equal(ws[0].files.document.buffer.toString('ascii', 8, 12), 'WAVE');
assert.match(ws[0].params.caption, /WAV/); assert.doesNotMatch(ws[0].params.caption, /MP3/);
const wrow = await db.ttsGet(wjob.id);
assert.equal(wrow.format, 'wav'); assert.equal(wrow.file_id, `DOC-${calls.indexOf(ws[0]) + 1}`);
r = await U(U3, '/api/tts');
assert.equal(r.body.format, 'wav', 'the format used is kept as the preference');
assert.equal(r.body.history[0].id, wjob.id); assert.equal(r.body.history[0].format, 'wav'); assert.match(r.body.history[0].url, /^\/tts\/\d+\.wav\?/);
// the saved preference is used when the request names no format; an unknown format in the request falls back to it
mark = calls.length;
r = await U(U3, '/api/tts', { text: 'ikkinchi' }); assert.equal(r.body.job.format, 'wav'); assert.equal(fish.calls.at(-1).format, 'wav');
r = await U(U3, '/api/tts', { text: 'uchinchi', format: 'flac' }); assert.equal(r.status, 200); assert.equal(r.body.job.format, 'wav', 'unknown format ignored -> preference');
assert.ok(sends(mark).every((c) => c.method === 'sendDocument'));
r = await U(U3, '/api/tts', { text: 'mp3 ga', format: 'mp3' }); assert.equal(r.body.job.format, 'mp3'); assert.equal(calls.at(-1).method, 'sendAudio');
assert.equal((await U(U3, '/api/tts')).body.format, 'mp3');
ok('POST /api/tts format:wav: Fish called with wav, .wav document in the chat (caption WAV), job.format + .wav link, duration from the header, preference kept');

// ---------- signed audio route ----------
let a = await raw(job1.url);
assert.equal(a.status, 200); assert.equal(a.headers.get('content-type'), 'audio/mpeg'); assert.equal(a.headers.get('content-length'), String(MP3_BYTES));
assert.equal(a.headers.get('cache-control'), 'private, max-age=3600'); assert.equal(a.headers.get('accept-ranges'), 'bytes');
let ab = Buffer.from(await a.arrayBuffer()); assert.equal(ab.subarray(0, 3).toString(), 'ID3');
a = await raw(job1.url, { range: 'bytes=0-99' });
assert.equal(a.status, 206); assert.equal(a.headers.get('content-range'), `bytes 0-99/${MP3_BYTES}`); assert.equal((await a.arrayBuffer()).byteLength, 100);
a = await raw(job1.url, { range: 'bytes=99999-' }); assert.equal(a.status, 416); await a.arrayBuffer();
a = await raw(job1.url + '&dl=1'); let cd = a.headers.get('content-disposition'); await a.arrayBuffer();
assert.match(cd, new RegExp(`^attachment; filename="ovoz-${job1.id}\\.mp3"; filename\\*=UTF-8''`));
assert.equal(decodeURIComponent(cd.split("filename*=UTF-8''")[1]), 'Aziz - Salom, dunyo!.mp3');
assert.equal(a.headers.get('access-control-allow-origin'), 'https://web.telegram.org');
a = await raw(job1.url); assert.equal(a.headers.get('content-disposition'), null, 'no attachment without ?dl=1'); await a.arrayBuffer();
a = await fetch(url + job1.url, { method: 'HEAD' }); assert.equal(a.status, 200); assert.equal(a.headers.get('content-length'), String(MP3_BYTES));
// WAV job: audio/wav, the RIFF bytes, ranges, a .wav attachment with a UTF-8 name
a = await raw(wjob.url);
assert.equal(a.status, 200); assert.equal(a.headers.get('content-type'), 'audio/wav'); assert.equal(a.headers.get('content-length'), String(44 + 2 * WAV_RATE));
ab = Buffer.from(await a.arrayBuffer()); assert.equal(ab.toString('ascii', 0, 4), 'RIFF'); assert.equal(ab.readUInt32LE(28), WAV_RATE);
a = await raw(wjob.url, { range: 'bytes=0-43' }); assert.equal(a.status, 206); assert.equal(a.headers.get('content-type'), 'audio/wav'); assert.equal((await a.arrayBuffer()).byteLength, 44);
a = await raw(wjob.url + '&dl=1'); cd = a.headers.get('content-disposition'); await a.arrayBuffer();
assert.match(cd, new RegExp(`^attachment; filename="ovoz-${wjob.id}\\.wav"; filename\\*=UTF-8''`));
assert.equal(decodeURIComponent(cd.split("filename*=UTF-8''")[1]), 'Aziz - Salom do‘stlar, bugun.wav', 'UTF-8 file name survives');
assert.match(cd, /^[\x20-\x7e]+$/, 'header stays ASCII');
// the extension in the link does not decide the type: the job's own format does
const wq = new URL(wjob.url, url).searchParams;
a = await raw(`/tts/${wjob.id}.mp3?u=${U3}&e=${wq.get('e')}&s=${wq.get('s')}`); assert.equal(a.status, 200); assert.equal(a.headers.get('content-type'), 'audio/wav'); await a.arrayBuffer();
assert.equal((await raw(`/tts/${wjob.id}.ogg?u=${U3}&e=${wq.get('e')}&s=${wq.get('s')}`)).status, 404, 'unknown extension -> 404');
const q1 = new URL(job1.url, url).searchParams;
const other = core.tts.audioUrl(job1.id, U2);   // a valid signature, but for someone who does not own the job
assert.equal((await raw(other)).status, 404, 'signed for another customer -> 404');
assert.equal((await raw(`/tts/${job1.id}.mp3?u=${U2}&e=${q1.get('e')}&s=${q1.get('s')}`)).status, 404, 'u swapped -> bad signature');
assert.equal((await raw(`/tts/${job1.id}.mp3?u=${U1}&e=${q1.get('e')}&s=${q1.get('s').replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))}`)).status, 404, 'bad signature');
assert.equal((await raw(`/tts/${job2.id}.mp3?u=${U1}&e=${q1.get('e')}&s=${q1.get('s')}`)).status, 404, 'signature of another job');
const past = Math.floor(Date.now() / 1000) - 10;
assert.equal((await raw(`/tts/${job1.id}.mp3?u=${U1}&e=${past}&s=${q1.get('s')}`)).status, 404, 'expired');
assert.equal((await raw(`/tts/${job1.id}.mp3`)).status, 404, 'no signature');
// a failed job is never served, even with a valid link
const failed = (await conn.query(`SELECT id FROM tts_jobs WHERE status = 'failed' ORDER BY id DESC LIMIT 1`))[0];
assert.ok(failed?.id, 'a failed job exists');
assert.equal((await raw(core.tts.audioUrl(failed.id, U1))).status, 404, 'failed job -> 404');
ok('/tts/<id>.(mp3|wav): audio/mpeg vs audio/wav by job format, 200 / 206 / HEAD / UTF-8 download name; wrong customer, bad or foreign signature, expired, failed job -> 404');

// an older job no longer in memory comes back from Telegram by its file_id (getFile + file download)
{
  const core2 = createCore({ db, tg: { token: '1:test', call: async (m, p) => (m === 'getFile' ? { file_path: `music/${p.file_id}.mp3` } : { message_id: 1 }) }, env, root, storage,
    ttsFetch: async (u) => (String(u).startsWith('https://api.telegram.org/file/bot1:test/music/') ? new Response(Buffer.from('FROMTG'), { status: 200 }) : new Response('nf', { status: 404 })) });
  await core2.init();
  const srv2 = createHttp({ db, core: core2, bot, env, root, admin });
  await new Promise((res) => srv2.listen(0, '127.0.0.1', res));
  const r2 = await fetch(`http://127.0.0.1:${srv2.address().port}${job1.url}`);
  assert.equal(r2.status, 200); assert.equal(Buffer.from(await r2.arrayBuffer()).toString(), 'FROMTG');
  srv2.close();
}
ok('audio not in memory any more is fetched back from Telegram by file_id');

// ---------- per-customer isolation + rate limit ----------
r = await U(U2, '/api/tts'); assert.deepEqual(r.body.history, [], 'history is per customer');
r = await U(U1, '/api/tts'); assert.ok(r.body.history.length >= 4); assert.ok(r.body.history.every((h) => h.url.includes(`u=${U1}&`)));
assert.ok(r.body.history[0].id > r.body.history.at(-1).id, 'newest first');
let limitedHit = false;
for (let i = 0; i < 14 && !limitedHit; i++) { const x = await U(U2, '/api/tts', { text: '' }); if (x.status === 429) limitedHit = true; }
assert.ok(limitedHit, 'POST /api/tts is rate-limited per customer');
ok('history per customer, newest first; POST /api/tts rate-limited');

// ---------- voice language: one at a time from the server, default English, the voice follows a switch ----------
{
  await db.setSetting('tts_voices', JSON.stringify([
    { id: 'v-uz-1', name: 'Aziz', lang: 'uz', default: true }, { id: 'v-uz-2', name: 'Dilnoza', lang: 'uz' },
    { id: 'v-en-1', name: 'Anna', lang: 'en' }, { id: 'v-en-2', name: 'Mark', lang: 'en' },
    { id: 'v-ru-1', name: 'Olga', lang: 'ru' }, { id: 'v-xx-1', name: 'Hans', lang: '' },
  ]));
  const U5 = 7105, U6 = 7106;
  for (const id of [U5, U6]) await db.touchUser({ id, first_name: 'T' + id, username: 'u' + id, language_code: 'uz' });
  r = await U(U5, '/api/tts');
  assert.equal(r.body.vlang, 'en', 'no saved choice -> English (the owner\'s default), even though the "Asosiy" voice is Uzbek');
  assert.deepEqual(r.body.vlangs, [{ code: 'en', count: 2 }, { code: 'uz', count: 2 }, { code: 'ru', count: 1 }, { code: 'other', count: 1 }]);
  assert.equal(r.body.voice, AL('v-en-1'), '...and an English voice (its first one: none of them is "Asosiy")');
  assert.ok(!('all' in Object.fromEntries(r.body.vlangs.map((x) => [x.code, 1]))), 'no "all" language');
  // switching: the voice follows to the language's "Asosiy" voice, else its first one
  r = await U(U5, '/api/tts/prefs', { vlang: 'uz' });
  assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true, vlang: 'uz', voice: AL('v-uz-1'), speed: 1, format: 'mp3' });
  r = await U(U5, '/api/tts'); assert.equal(r.body.vlang, 'uz', 'persisted'); assert.equal(r.body.voice, AL('v-uz-1'));
  assert.deepEqual([(await db.getTtsPrefs(U5)).tts_vlang, (await db.getTtsPrefs(U5)).tts_voice], ['uz', 'v-uz-1']);
  // a voice of the shown language picked, then the same language again -> the voice stays
  r = await U(U5, '/api/tts/prefs', { voice: AL('v-uz-2'), speed: 1.15 }); assert.equal(r.body.voice, AL('v-uz-2'), 'the alias is understood');
  r = await U(U5, '/api/tts/prefs', { vlang: 'uz' }); assert.deepEqual(r.body, { ok: true, vlang: 'uz', voice: AL('v-uz-2'), speed: 1.15, format: 'mp3' }, 'already in the language: kept (speed kept too)');
  r = await U(U5, '/api/tts/prefs', { vlang: 'ru' }); assert.equal(r.body.voice, AL('v-ru-1'));
  r = await U(U5, '/api/tts/prefs', { vlang: 'other' }); assert.deepEqual([r.body.vlang, r.body.voice], ['other', AL('v-xx-1')], '"Boshqa" = voices without a language');
  r = await U(U5, '/api/tts/prefs', { vlang: 'en' }); assert.deepEqual([r.body.vlang, r.body.voice], ['en', AL('v-en-1')]);
  // unknown languages refused, nothing changes
  for (const bad of ['all', 'de', '', 'EN', 'en ', 5, { x: 1 }]) {
    r = await U(U5, '/api/tts/prefs', { vlang: bad }); assert.equal(r.status, 400, `vlang ${JSON.stringify(bad)} -> 400`); assert.equal(r.body.code, 'vlang');
  }
  r = await U(U5, '/api/tts'); assert.deepEqual([r.body.vlang, r.body.voice], ['en', AL('v-en-1')], 'nothing saved by refused switches');
  // one customer's language is not another's
  assert.equal((await U(U6, '/api/tts')).body.vlang, 'en');
  await U(U6, '/api/tts/prefs', { vlang: 'ru' });
  assert.deepEqual([(await U(U5, '/api/tts')).body.vlang, (await U(U6, '/api/tts')).body.vlang], ['en', 'ru']);
  // the admin removes the Russian voices: that customer falls back to English (its voice too); a language with no voices cannot be chosen
  await db.setSetting('tts_voices', JSON.stringify([{ id: 'v-uz-1', name: 'Aziz', lang: 'uz', default: true }, { id: 'v-en-1', name: 'Anna', lang: 'en' }]));
  r = await U(U6, '/api/tts'); assert.deepEqual([r.body.vlang, r.body.voice], ['en', AL('v-en-1')]);
  assert.deepEqual(r.body.vlangs, [{ code: 'en', count: 1 }, { code: 'uz', count: 1 }]);
  assert.equal((await U(U6, '/api/tts/prefs', { vlang: 'ru' })).status, 400);
  // one language only: one entry (the Mini App shows no chips)
  await db.setSetting('tts_voices', JSON.stringify([{ id: 'v-uz-1', name: 'Aziz', lang: 'uz', default: true }]));
  r = await U(U6, '/api/tts'); assert.deepEqual([r.body.vlang, r.body.vlangs, r.body.voice], ['uz', [{ code: 'uz', count: 1 }], AL('v-uz-1')]);
  // the Mini App: the language comes from the server, no "all" chip, no device-only choice; a tap POSTs it and applies the returned voice
  const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  const i18n = fs.readFileSync(path.join(root, 'public', 'i18n.js'), 'utf8');
  const sec = app.slice(app.indexOf('// ---- voices by language'), app.indexOf('function voiceCard('));
  assert.ok(sec.length > 500, 'voice-language section found');
  assert.ok(!/'all'|tts_vl_all|localStorage|vLangSel/.test(sec), 'no "all" chip, no localStorage choice');
  assert.ok(!/tts_vl_all/.test(app + i18n), 'the "Hammasi" label is gone');
  assert.match(sec, /api\('\/api\/tts\/prefs', \{ vlang: l \}\)/, 'a tap saves the language on the server');
  assert.match(sec, /T\.voice = r\.voice/, 'the voice the server picked is applied');
  assert.match(sec, /if \(list\.length < 2\) return ''/, 'chips hidden with one language');
  assert.match(sec, /restart\(row, 'tv-swap'\)/, 'cards slide in');
  assert.match(app, /T\.vlangs = Array\.isArray\(d\.vlangs\)/); assert.match(app, /T\.vlang = d\.vlang/);
  assert.match(sec, /data-tvlang="\$\{esc\(l\)\}"/);
  ok('voice language: GET /api/tts vlang + vlangs (default English, only languages with voices, no "all"), POST prefs { vlang } switches + the voice follows, unknown -> 400, per customer, falls back when emptied; Mini App uses it');
}

// ---------- switched off again ----------
await db.setSetting('tts_on', '0');
assert.equal((await U(U1, '/api/state')).body.tts.on, false);
assert.equal((await U(U1, '/api/tts')).body.on, false);
ok('switching off hides the tab again');

// ---------- real progress for the Mini App's button: idle -> null; set by the generator -> shown; per customer ----------
{
  let r = await U(U1, '/api/tts/progress');
  assert.equal(r.status, 200); assert.equal(r.body.progress, null, 'nothing running');
  core.tts.setProgress(U1, { stage: 'gen' });
  r = await U(U1, '/api/tts/progress'); assert.deepEqual(r.body.progress, { stage: 'gen', secs: 0 }, 'stage + seconds, no percent');
  assert.equal((await U(U2, '/api/tts/progress')).body.progress, null, 'another customer sees only their own');
  core.tts.clearProgress(U1);
  assert.equal((await U(U1, '/api/tts/progress')).body.progress, null);
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes("api('/api/tts/progress')") && /function ttsProgPaint/.test(appJs), 'the button polls the real progress');
}
ok('GET /api/tts/progress: the real generation progress per customer (null when idle)');

server.close();
console.log(`\nALL ${n} TTS MINI APP CHECKS PASSED`);
process.exit(0);
