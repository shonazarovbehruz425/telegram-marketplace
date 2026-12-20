// Mini App "Ovoz" tab API: GET /api/tts (voices, prefs, quote, history), POST /api/tts (generate + voice message in the chat),
// POST /api/tts/prefs (validated), the signed /tts/<id>.mp3 player route and /api/state tts.on. Fake Fish Audio + fake Telegram.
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'tts-app-test-stock-key-0123456789ab' });
const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-ttsapp-')) });
let n = 0; const ok = (m) => console.log('ok', ++n, m);

// ---------- fake Fish Audio: a recognisable MP3-ish body per call ----------
const fish = { calls: [], fail: null };
const ttsFetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.hostname === 'api.fish.audio' && u.pathname === '/v1/tts') {
    const body = JSON.parse(opts.body);
    fish.calls.push({ ...body, model: opts.headers.model });
    if (fish.fail) return new Response(JSON.stringify({ message: 'boom' }), { status: fish.fail });
    const buf = Buffer.alloc(16000, fish.calls.length % 250); buf.write('ID3', 0);   // 16000 bytes = 1 s at 128 kbps
    return new Response(buf, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }
  return new Response('nf', { status: 404 });
};
// ---------- fake Telegram ----------
const calls = []; const tgState = { voiceFail: false };
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { id: 1, username: 'testbot' };
  if (method === 'sendVoice') { if (tgState.voiceFail) throw Object.assign(new Error('Forbidden: bot was blocked by the user'), { code: 403 }); if (tgState.voiceForbidden) throw Object.assign(new Error('Bad Request: VOICE_MESSAGES_FORBIDDEN'), { code: 400 }); return { message_id: 5, voice: { file_id: `VOICE-${calls.length}`, duration: 1 } }; }
  return { message_id: 1 };
} };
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
assert.equal(r.status, 503); assert.equal(r.body.code, 'off'); assert.equal(r.body.error, "Ovoz yaratish hozircha o'chirilgan");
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
assert.deepEqual(r.body.voices.map((v) => v.id), ['v-uz', 'v-ru']);
assert.deepEqual(Object.keys(r.body.voices[0]).sort(), ['cover', 'default', 'id', 'lang', 'name', 'sample']);
assert.equal(r.body.voices[0].sample, 'https://cdn.example.test/aziz.mp3'); assert.equal(r.body.voices[1].sample, '', 'only https sample links reach the page');
assert.equal(r.body.voices[1].default, true);
assert.equal(r.body.voice, 'v-ru', 'no preference yet -> the default voice'); assert.equal(r.body.speed, 1);
assert.deepEqual(r.body.speeds, [0.75, 0.9, 1, 1.15, 1.3, 1.5]);
assert.deepEqual(r.body.quote, { freeLeft: 20, freeDaily: 20, price: 1000, max: 200, exempt: false });
assert.equal(r.body.balance, 0); assert.deepEqual(r.body.history, []);
const aq = (await U(ADMIN, '/api/tts')).body.quote; assert.equal(aq.exempt, true); assert.equal(aq.freeLeft, null, 'admins: no limit');
ok('GET /api/tts: voices (https-only samples), default voice + speed, speeds, quote, balance, empty history');

// ---------- prefs ----------
r = await U(U1, '/api/tts/prefs', { voice: 'nope' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'no_voice');
r = await U(U1, '/api/tts/prefs', { speed: 2 }); assert.equal(r.status, 400); assert.equal(r.body.code, 'speed');
r = await U(U1, '/api/tts/prefs', { speed: 'fast' }); assert.equal(r.status, 400, 'not a number');
r = await U(U1, '/api/tts/prefs', {}); assert.equal(r.status, 400);
r = await U(U1, '/api/tts/prefs', { voice: 'v-uz', speed: 1.15 }); assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true, voice: 'v-uz', speed: 1.15 });
r = await U(U1, '/api/tts/prefs', { speed: 0.9 }); assert.equal(r.body.voice, 'v-uz', 'voice kept when only the speed changes'); assert.equal(r.body.speed, 0.9);
r = await U(U1, '/api/tts'); assert.equal(r.body.voice, 'v-uz'); assert.equal(r.body.speed, 0.9);
ok('POST /api/tts/prefs: unknown voice / speed refused, partial updates kept');

// ---------- generate: free allowance, chat voice message, history ----------
const before = calls.length;
r = await U(U1, '/api/tts', { text: '  Salom,   dunyo!  ' });   // cleaned: "Salom, dunyo!" = 13 chars, all free
assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(r.body.ok, true); assert.equal(r.body.sent, true);
assert.equal(r.body.job.chars, 13); assert.equal(r.body.job.cost, 0); assert.equal(r.body.job.voice, 'Aziz'); assert.equal(r.body.job.speed, 0.9);
assert.equal(r.body.job.duration, 1);
assert.match(r.body.job.url, new RegExp(`^/tts/${r.body.job.id}\\.mp3\\?u=${U1}&e=\\d+&s=[\\w-]{22}$`));
assert.equal(r.body.balance, 0); assert.equal(r.body.quote.freeLeft, 7);
assert.equal(fish.calls.at(-1).reference_id, 'v-uz'); assert.equal(fish.calls.at(-1).prosody.speed, 0.9); assert.equal(fish.calls.at(-1).text, 'Salom, dunyo!');
const sv = calls.slice(before).find((c) => c.method === 'sendVoice');
assert.ok(sv, 'sendVoice called'); assert.equal(sv.params.chat_id, U1); assert.ok(sv.files.voice.buffer.length > 1000);
assert.match(sv.params.caption, /Aziz/); assert.match(sv.params.caption, /bepul/);
const job1 = r.body.job;
assert.equal((await db.ttsGet(job1.id)).file_id, `VOICE-${calls.indexOf(sv) + 1}`, 'the Telegram file_id is stored on the job');
assert.equal((await db.ttsGet(job1.id)).source, 'app');
r = await U(U1, '/api/tts');
assert.equal(r.body.history.length, 1);
assert.deepEqual(Object.keys(r.body.history[0]).sort(), ['at', 'chars', 'cost', 'duration', 'id', 'speed', 'text', 'url', 'voice']);
assert.equal(r.body.history[0].id, job1.id); assert.equal(r.body.history[0].text, 'Salom, dunyo!'); assert.ok(r.body.history[0].at > 1e9);
ok('POST /api/tts: free characters first, Fish Audio called with the chosen voice + speed, voice message sent to the chat, file_id kept, history');

// explicit voice / speed in the request win; an unknown voice is refused
r = await U(U1, '/api/tts', { text: 'abc', voice: 'v-ru', speed: 1.5 });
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
assert.match(calls.filter((c) => c.method === 'sendVoice').at(-1).params.caption, /146 UZS/);
r = await U(U1, '/api/tts', { text: 'z'.repeat(201) }); assert.match(r.body.error, /too long/);
await U(U1, '/api/lang', { lang: 'uz' });
ok("paid from the so'm balance (rounded up); captions and errors in the customer's language");

// Telegram refuses the voice message: the customer still gets the result
tgState.voiceFail = true;
r = await U(U1, '/api/tts', { text: 'bloklangan' });
assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.sent, false);
tgState.voiceFail = false;
const job2 = r.body.job;
// voice messages forbidden by the customer's privacy settings: the same MP3 goes as an audio file
tgState.voiceForbidden = true;
await U(7799, '/api/state'); r = await U(7799, '/api/tts', { text: 'ovozli xabar yopiq' });   // another customer: U1 is near its per-minute limit
assert.equal(r.body.sent, true); assert.equal(calls.at(-1).method, 'sendAudio'); assert.ok(calls.at(-1).files.audio.buffer.length > 0);
tgState.voiceForbidden = false;
// Fish Audio fails: refunded, 502 with the message
fish.fail = 503;
r = await U(U1, '/api/tts', { text: 'q'.repeat(10) });
assert.equal(r.status, 502); assert.equal(r.body.code, 'failed'); assert.match(r.body.error, /10 so'm balansga qaytarildi/); assert.equal(r.body.balance, (await db.getUser(U1)).balance_uzs);
fish.fail = null;
ok('a failed chat send does not fail the request (sent:false); a Fish Audio failure -> 502 + refund message');

// ---------- signed audio route ----------
let a = await raw(job1.url);
assert.equal(a.status, 200); assert.equal(a.headers.get('content-type'), 'audio/mpeg'); assert.equal(a.headers.get('content-length'), '16000');
assert.equal(a.headers.get('cache-control'), 'private, max-age=3600'); assert.equal(a.headers.get('accept-ranges'), 'bytes');
let ab = Buffer.from(await a.arrayBuffer()); assert.equal(ab.subarray(0, 3).toString(), 'ID3');
a = await raw(job1.url, { range: 'bytes=0-99' });
assert.equal(a.status, 206); assert.equal(a.headers.get('content-range'), 'bytes 0-99/16000'); assert.equal((await a.arrayBuffer()).byteLength, 100);
a = await raw(job1.url, { range: 'bytes=99999-' }); assert.equal(a.status, 416); await a.arrayBuffer();
a = await raw(job1.url + '&dl=1'); assert.match(a.headers.get('content-disposition'), new RegExp(`attachment; filename="ovoz-${job1.id}.mp3"`)); await a.arrayBuffer();
a = await fetch(url + job1.url, { method: 'HEAD' }); assert.equal(a.status, 200); assert.equal(a.headers.get('content-length'), '16000');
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
ok('/tts/<id>.mp3: signed link plays (200 / 206 ranges / HEAD / download); wrong customer, bad or foreign signature, expired, failed job -> 404');

// an older job no longer in memory comes back from Telegram by its file_id (getFile + file download)
{
  const core2 = createCore({ db, tg: { token: '1:test', call: async (m, p) => (m === 'getFile' ? { file_path: `voice/${p.file_id}.oga` } : { message_id: 1 }) }, env, root, storage,
    ttsFetch: async (u) => (String(u).startsWith('https://api.telegram.org/file/bot1:test/voice/') ? new Response(Buffer.from('FROMTG'), { status: 200 }) : new Response('nf', { status: 404 })) });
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

// ---------- switched off again ----------
await db.setSetting('tts_on', '0');
assert.equal((await U(U1, '/api/state')).body.tts.on, false);
assert.equal((await U(U1, '/api/tts')).body.on, false);
ok('switching off hides the tab again');

server.close();
console.log(`\nALL ${n} TTS MINI APP CHECKS PASSED`);
process.exit(0);
