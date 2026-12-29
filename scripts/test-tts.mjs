// Text-to-speech (Fish Audio): daily free allowance, so'm charging, refunds on failure, per-customer lock, model fallback,
// signed audio links; then the bot / Mini App / admin flows. Usage: node scripts/test-tts.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createStorage } from '../src/storage.mjs';
import { tashkentDayStart, cleanText, charCount, mp3Seconds, wavSeconds, createTts } from '../src/tts.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'tts-test-stock-key-0123456789abcdef' });
const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-tts-')) });
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- helpers ----------
assert.equal(tashkentDayStart(Date.parse('2026-12-20T18:59:00Z')), '2026-12-19T19:00:00.000Z', '23:59 in Tashkent is still the same day');
assert.equal(tashkentDayStart(Date.parse('2026-12-20T19:00:00Z')), '2026-12-20T19:00:00.000Z', 'midnight in Tashkent starts a new day');
assert.equal(cleanText('  salom\r\n\r\n\r\n\r\ndunyo\u0007  '), 'salom\n\ndunyo');
assert.equal(charCount('ok 👍'), 4);
assert.equal(mp3Seconds(24000), 1, '192 kbps MP3');
{ const w = Buffer.alloc(44 + 88200 * 2); w.write('RIFF', 0, 'ascii'); w.write('WAVE', 8, 'ascii'); w.writeUInt32LE(88200, 28); assert.equal(wavSeconds(w), 2, 'WAV length from its byte rate'); assert.equal(wavSeconds(Buffer.from('nope')), 0); }
ok('helpers: Tashkent day, text cleanup, character count, duration');

// ---------- fake Fish Audio ----------
const fish = { calls: [], fail: null, noCredit: false, delay: 0 };
const ttsFetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.hostname === 'api.fish.audio' && u.pathname === '/v1/tts') {
    const body = JSON.parse(opts.body); const model = opts.headers.model;
    fish.calls.push({ ...body, model, auth: opts.headers.Authorization });
    if (fish.delay) await sleep(fish.delay);
    if (fish.fail) return new Response(JSON.stringify({ status: fish.fail, message: 'boom' }), { status: fish.fail });
    if (fish.noCredit && model === 's3-pro') return new Response(JSON.stringify({ status: 402, message: 'Payment required' }), { status: 402 });
    if (body.format === 'wav') { const w = Buffer.alloc(44 + 44100 * 2, 1); w.write('RIFF', 0, 'ascii'); w.write('WAVE', 8, 'ascii'); w.writeUInt32LE(44100 * 2, 28); return new Response(w, { status: 200, headers: { 'content-type': 'audio/wav' } }); }
    return new Response(Buffer.alloc(4000, 7), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }
  if (u.hostname === 'api.fish.audio' && u.pathname === '/model') {
    return new Response(JSON.stringify({ total: 1, items: [{ _id: 'v-public', title: 'Narrator', languages: ['en'], tags: ['male'], cover_image: 'coverimage/x', samples: [{ audio: 'https://x/a.mp3' }], like_count: 3, task_count: 9 }] }), { status: 200 });
  }
  return new Response('nf', { status: 404 });
};
const calls = [];
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { id: 1, username: 'testbot' };
  if (method === 'sendVoice') return { message_id: 5, voice: { file_id: `VOICE-${calls.length}`, duration: 1 } };
  return { message_id: 1 };
} };
const env = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test', FISH_API_KEY: 'fish-test-key' };
const core = createCore({ db, tg, env, root, storage, ttsFetch }); await core.init();
const tts = core.tts;

const U1 = 7001, U2 = 7002, ADMIN = 9001;
for (const id of [U1, U2, ADMIN]) await db.touchUser({ id, first_name: 'T' + id, username: 'u' + id, language_code: 'uz' });

// ---------- off until configured ----------
assert.equal(tts.enabled(), false);
assert.equal((await tts.generate(U1, { text: 'salom' })).error, 'off');
await db.setSetting('tts_on', '1');
assert.equal(tts.enabled(), false, 'no voice yet');
await db.setSetting('tts_voices', JSON.stringify([{ id: 'v-uz', name: 'Aziz', lang: 'uz' }, { id: 'v-ru', name: 'Olga', lang: 'ru', default: true }]));
assert.equal(tts.enabled(), true);
assert.equal(tts.voiceOf(null).id, 'v-ru', 'the default voice');
ok('switched off until on + FISH_API_KEY + at least one voice');

// ---------- free allowance, then the so'm balance ----------
await db.setSetting('tts_free_daily', '10'); await db.setSetting('tts_price', '1000'); await db.setSetting('tts_max', '100');
let r = await tts.generate(U1, { text: 'salom dunyo', source: 'bot' });   // 11 chars: 10 free + 1 paid -> 1 so'm, no balance
assert.equal(r.error, 'insufficient'); assert.equal(r.cost, 1);
assert.equal(fish.calls.length, 0, 'nothing sent to Fish Audio without the money');
r = await tts.generate(U1, { text: 'salom' });
assert.equal(r.ok, true); assert.equal(r.cost, 0); assert.equal(r.freeChars, 5);
assert.equal(fish.calls.at(-1).reference_id, 'v-ru'); assert.equal(fish.calls.at(-1).format, 'mp3'); assert.equal(fish.calls.at(-1).model, 's3-pro'); assert.equal(fish.calls.at(-1).auth, 'Bearer fish-test-key');
assert.equal((await tts.quote(U1, 8)).freeLeft, 5);
await db.creditBalance(U1, 5000, 'admin', 'test');
r = await tts.generate(U1, { text: 'x'.repeat(30), voiceId: 'v-uz', speed: 1.3 });   // 5 free + 25 paid -> 25 so'm
assert.equal(r.ok, true); assert.equal(r.cost, 25); assert.equal(r.balance, 4975); assert.equal(r.job.voice_name, 'Aziz');
assert.equal(fish.calls.at(-1).prosody.speed, 1.3);
assert.equal((await tts.quote(U1, 1)).freeLeft, 0);
assert.equal((await tts.generate(U1, { text: 'y'.repeat(101) })).error, 'too_long');
assert.equal((await tts.generate(U1, { text: '   \n ' })).error, 'empty');
ok("daily free characters first, the rest from the so'm balance (rounded up), limits per request");

// ---------- Fish Audio fails -> money and free characters come back ----------
fish.fail = 503;
const bal0 = (await db.getUser(U2))?.balance_uzs ?? 0;
await db.creditBalance(U2, 3000, 'admin', 'test');
r = await tts.generate(U2, { text: 'z'.repeat(40) });   // 10 free + 30 paid
assert.equal(r.error, 'failed'); assert.equal(r.refunded, 30); assert.equal(r.balance, bal0 + 3000);
assert.equal((await tts.quote(U2, 1)).freeLeft, 10, 'free characters of a failed job count again');
fish.fail = null;
ok('a failed generation refunds the balance and the free allowance');

// ---------- the paid model falls back to the free one when the Fish account has no credit ----------
fish.noCredit = true;
r = await tts.generate(U2, { text: 'kredit yo\'q' });
assert.equal(r.ok, true); assert.equal(r.job.model, 's3-pro-free');
assert.deepEqual(fish.calls.slice(-2).map((c) => c.model), ['s3-pro', 's3-pro-free']);
fish.noCredit = false;
ok("model 'auto': s3-pro, and s3-pro-free when the account has no credit (402)");

// ---------- one generation at a time per customer; admins are not charged ----------
fish.delay = 150;
const [a1, a2] = await Promise.all([tts.generate(U2, { text: 'birinchi' }), tts.generate(U2, { text: 'ikkinchi' })]);
assert.equal(a1.ok, true); assert.equal(a2.error, 'running');
fish.delay = 0;
r = await tts.generate(ADMIN, { text: 'a'.repeat(90) });
assert.equal(r.ok, true); assert.equal(r.cost, 0);
ok('a double tap cannot spend twice; admins generate for free');

// ---------- interrupted jobs are refunded at start-up ----------
const res = await db.ttsReserve(U1, { text: 'yarim', chars: 5, voiceId: 'v-uz', freeDaily: 0, price: 1000, dayStart: tashkentDayStart() });
assert.equal(res.cost, 5);
await conn.query(`UPDATE tts_jobs SET created_at = now() - interval '1 hour' WHERE id = $1`, [res.job.id]);
const before = Number((await db.getUser(U1)).balance_uzs);
assert.equal(await db.ttsFailStale(10), 1);
assert.equal(Number((await db.getUser(U1)).balance_uzs), before + 5);
assert.equal(await db.ttsFail(res.job.id, 'again'), null, 'refunded only once');
ok('jobs cut off by a restart are failed and refunded exactly once');

// ---------- signed audio links ----------
const link = tts.audioUrl(42, U1);
const q = new URL(link, 'http://x').searchParams;
assert.equal(tts.verifyAudio(42, U1, q.get('e'), q.get('s')), true);
assert.equal(tts.verifyAudio(42, U2, q.get('e'), q.get('s')), false, 'bound to the customer');
assert.equal(tts.verifyAudio(43, U1, q.get('e'), q.get('s')), false, 'bound to the job');
assert.equal(tts.verifyAudio(42, U1, String(Math.floor(Date.now() / 1000) - 5), q.get('s')), false, 'expires');
const job = (await db.ttsHistory(U1, 1))[0];
assert.ok((await tts.audioOf(job))?.length > 0, 'recent audio served from memory');
ok('audio links are signed per customer + job and expire');

// ---------- admin voice search ----------
const sv = await tts.searchVoices({ q: 'narr', language: 'en' });
assert.equal(sv.items[0].id, 'v-public'); assert.equal(sv.items[0].sample, 'https://x/a.mp3'); assert.match(sv.items[0].cover, /^https:/);
ok('admin voice search maps the Fish Audio model list');

// ---------- review fixes ----------
{
  // the shown price is a ceiling: free allowance spent elsewhere meanwhile -> refused, nothing charged, nothing generated
  const U3 = 7003; await db.touchUser({ id: U3, first_name: 'P', username: 'p3', language_code: 'uz' }); await db.creditBalance(U3, 1000, 'admin', 'test');
  const calls0 = fish.calls.length;
  let rr = await tts.generate(U3, { text: 'a'.repeat(30), maxCost: 0 });   // 10 free + 20 paid = 20 so'm, but 0 was shown
  assert.equal(rr.error, 'price'); assert.equal(rr.cost, 20); assert.equal(fish.calls.length, calls0);
  assert.equal(Number((await db.getUser(U3)).balance_uzs), 1000);
  rr = await tts.generate(U3, { text: 'a'.repeat(30), maxCost: 20 }); assert.equal(rr.ok, true); assert.equal(rr.cost, 20);
  // delivered nowhere (bot chat refused everything) -> money + free characters back, once
  const und = await db.ttsUndeliverable(rr.job.id, 'test');
  assert.equal(und.refunded, 20); assert.equal(Number((await db.getUser(U3)).balance_uzs), 1000);
  assert.equal(await db.ttsUndeliverable(rr.job.id, 'again'), null);
  // the sweep never touches a job this process is still working on (queued behind busy Fish slots)
  fish.delay = 400;
  const pending = tts.generate(U3, { text: 'kutmoqda' });
  await sleep(100);
  const live = (await conn.query(`SELECT id FROM tts_jobs WHERE status = 'pending' ORDER BY id DESC LIMIT 1`))[0].id;
  await conn.query(`UPDATE tts_jobs SET created_at = now() - interval '1 hour' WHERE id = $1`, [live]);
  assert.equal(await tts.sweep(6), 0, 'in-flight job kept');
  assert.equal((await pending).ok, true); fish.delay = 0;
}
ok('review fixes: shown price is a ceiling, undeliverable voices refunded once, in-flight jobs survive the sweep');

// ---------- FISH_MODEL (Render env) picks the model and wins over the admin panel ----------
{
  await db.setSetting('tts_model', 's3-pro-free');
  const mk = (FISH_MODEL) => createTts({ env: { ...env, FISH_MODEL }, db, core, tg, fetchImpl: ttsFetch });
  let t2 = mk('s2.1-pro');
  assert.equal(t2.config().model, 's2.1-pro'); assert.equal(t2.config().modelEnv, 's2.1-pro');
  const r2 = await t2.generate(ADMIN, { text: 'env model' });
  assert.equal(r2.ok, true); assert.equal(fish.calls.at(-1).model, 's2.1-pro'); assert.equal(r2.job.model, 's2.1-pro');
  t2 = mk('S3-PRO-FREE'); assert.equal(t2.config().model, 's3-pro-free', 'case-insensitive');
  t2 = mk('gpt-voice'); assert.equal(t2.config().model, 's3-pro-free', 'a typo is ignored: the admin choice stays'); assert.equal(t2.config().modelEnvBad, 'gpt-voice'); assert.equal(t2.config().modelEnv, null);
  t2 = mk(''); assert.equal(t2.config().modelEnv, null); assert.equal(t2.config().model, 's3-pro-free');
  await db.setSetting('tts_model', 'auto');
}
ok('FISH_MODEL env: picks the Fish model (any documented one), overrides the admin panel, typos ignored + reported');

// ---------- the result is a FILE: MP3 -> audio (title + performer), WAV -> document; format = request > saved choice ----------
{
  const U4 = 7004; await db.touchUser({ id: U4, first_name: 'F', username: 'f4', language_code: 'uz' }); await db.creditBalance(U4, 10000, 'admin', 'test');
  let rr = await tts.generate(U4, { text: 'Salom, bu MP3 fayl' });
  assert.equal(rr.ok, true); assert.equal(rr.format, 'mp3'); assert.equal(rr.job.format, 'mp3'); assert.equal(fish.calls.at(-1).format, 'mp3'); assert.equal(fish.calls.at(-1).mp3_bitrate, 192);
  const before = calls.length;
  await tts.sendToChat(U4, rr, { caption: 'c' });
  const sent = calls.slice(before);
  assert.deepEqual(sent.map((c) => c.method), ['sendAudio']); assert.equal(sent[0].params.performer, 'Olga'); assert.equal(sent[0].params.title, 'Salom, bu MP3 fayl');
  assert.match(sent[0].files.audio.filename, /^Olga - Salom, bu MP3 fayl\.mp3$/);
  await db.setTtsPrefs(U4, { format: 'wav' });
  assert.equal((await tts.prefs(U4)).format, 'wav');
  rr = await tts.generate(U4, { text: 'Endi WAV' });
  assert.equal(rr.format, 'wav'); assert.equal(fish.calls.at(-1).format, 'wav'); assert.equal(fish.calls.at(-1).mp3_bitrate, undefined); assert.equal(Number(rr.job.duration), 1);
  const b2 = calls.length; await tts.sendToChat(U4, rr, {});
  assert.deepEqual(calls.slice(b2).map((c) => c.method), ['sendDocument']); assert.match(calls.at(-1).files.document.filename, /\.wav$/);
  rr = await tts.generate(U4, { text: 'So\'rovda MP3', format: 'mp3' }); assert.equal(rr.format, 'mp3', 'the request wins over the saved choice');
  assert.match(tts.audioUrl(5, U4, 'wav'), /^\/tts\/5\.wav\?/); assert.match(tts.audioUrl(5, U4), /^\/tts\/5\.mp3\?/);
  assert.equal(tts.fileName({ id: 9, text: 'a/b:c*d?"e<f>g|h' }, 'wav', 'V/1'), 'V1 - a b c d e f.wav', 'no characters a file system rejects; 6 words at most');
}
{
  // review fixes: no emoji cut in half (encodeURIComponent of the download name must not throw); WAV at 24 kHz
  const nm = tts.fileName({ id: 8, text: 'a'.repeat(47) + '😀😀 x' }, 'wav', 'Uz 2');
  assert.doesNotThrow(() => encodeURIComponent(nm)); assert.ok(nm.endsWith('😀.wav'));
  const wavCall = fish.calls.filter((c) => c.format === 'wav').at(-1); assert.equal(wavCall.sample_rate, 24000);
}
ok('result is a file: MP3 via sendAudio (title, performer, 192 kbps), WAV via sendDocument; saved / requested format; safe file names');

// ---------- free models refuse prosody.speed: it is left out (and a 400 about prosody is retried without it) ----------
{
  const seen = [];
  const f2 = async (url, opts = {}) => {
    const b = JSON.parse(opts.body); seen.push({ model: opts.headers.model, prosody: b.prosody });
    if (b.prosody?.speed !== undefined && /-free$/.test(opts.headers.model)) return new Response(JSON.stringify({ status: 400, message: 'Model s3-pro-free does not support custom prosody speed control (prosody.speed).' }), { status: 400 });
    if (b.prosody && opts.headers.model === 's2-pro' && fish.s2Refuses) return new Response(JSON.stringify({ status: 400, message: 'prosody not supported' }), { status: 400 });
    return new Response(Buffer.alloc(24000, 3), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  const mk = (FISH_MODEL) => createTts({ env: { ...env, FISH_MODEL }, db, core, tg, fetchImpl: f2 });
  let t2 = mk('s3-pro-free');
  assert.equal(t2.config().speedOk, false);
  let r = await t2.generate(ADMIN, { text: 'bepul model', speed: 1.3 });
  assert.equal(r.ok, true, 'generated'); assert.equal(seen.at(-1).prosody, undefined, 'no prosody sent to a free model');
  assert.equal(seen.filter((x) => x.model === 's3-pro-free').length, 1, 'one call, no error');
  t2 = mk('s3-pro'); assert.equal(t2.config().speedOk, true);
  r = await t2.generate(ADMIN, { text: 'pullik model', speed: 1.3 }); assert.equal(seen.at(-1).prosody.speed, 1.3);
  fish.s2Refuses = true; seen.length = 0;
  t2 = mk('s2-pro'); r = await t2.generate(ADMIN, { text: 'eski model', speed: 1.15 });
  assert.equal(r.ok, true); assert.deepEqual(seen.map((x) => !!x.prosody), [true, false], 'a 400 about prosody -> once more without it');
  fish.s2Refuses = false;
}
ok('free Fish models: speed left out (they read at 1x), a prosody 400 is retried without it; paid models keep the speed');

// ---------- [emotion] cues: free, but not an unlimited free payload; S1 (parenthesised markers) counts everything ----------
{
  const calls0 = fish.calls.length;
  let r = await tts.generate(ADMIN, { text: 'Salom ' + '[happy] '.repeat(61) });
  assert.equal(r.error, 'cues'); assert.equal(r.max, 60); assert.equal(fish.calls.length, calls0, 'nothing sent to Fish');
  r = await tts.generate(ADMIN, { text: 'Hi ' + ('[' + 'a'.repeat(48) + ']').repeat(55) });
  assert.equal(r.error, 'cues', 'raw text far over the limit'); 
  r = await tts.generate(ADMIN, { text: '[happy] [break] [laughing]' }); assert.equal(r.error, 'empty', 'cues only');
  r = await tts.generate(ADMIN, { text: '[whispering] Bu sir. [laughing] Ha-ha' });
  assert.equal(r.ok, true); assert.equal(r.job.chars, 13, 'cues are not counted'); assert.match(fish.calls.at(-1).text, /^\[whispering\] Bu sir\. \[laughing\] Ha-ha$/, 'sent to Fish as typed');
  const s1 = createTts({ env: { ...env, FISH_MODEL: 's1' }, db, core, tg, fetchImpl: ttsFetch });
  r = await s1.generate(ADMIN, { text: '[happy] Salom' }); assert.equal(r.job.chars, 13, 'S1 reads brackets aloud: counted');
}
ok('emotion cues: free and passed through; at most 60 per text and a bounded raw size; cue-only text is empty; S1 counts brackets');

// ---------- every emoji the Mini App shows for cues has its Fluent 3D image (public/emoji/<code points>.png) ----------
{
  const { TAG_GROUPS } = await import('../src/tts-tags.mjs');
  const hex = (ch) => [...ch].map((c) => c.codePointAt(0).toString(16)).filter((h) => h !== 'fe0f').join('-');
  const need = new Set(['🎭', '💡']); for (const g of TAG_GROUPS) { need.add(g.emoji); for (const t of g.tags) need.add(t[1]); }
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  for (const ch of need) {
    const f = path.join(root, 'public', 'emoji', `${hex(ch)}.png`);
    assert.ok(fs.existsSync(f), `image for ${ch} (${hex(ch)})`);
    assert.equal(fs.readFileSync(f).subarray(1, 4).toString('latin1'), 'PNG');
    assert.ok(appJs.includes(`'${hex(ch)}'`), `${ch} listed in app.js EMO`);
  }
  assert.ok(fs.existsSync(path.join(root, 'public', 'emoji', 'LICENSE')), 'MIT licence kept next to the images');
}
ok('Fluent 3D emoji: an image for every cue / group / tab emoji, listed in the Mini App, licence included');

// ---------- the customer's voice always belongs to the language they see (admin re-tags a voice afterwards) ----------
{
  const saved = db.getSetting('tts_voices');
  await db.setSetting('tts_voices', JSON.stringify([{ id: 'v-en1', name: 'Emma', lang: 'en', default: true }, { id: 'v-en2', name: 'Adam', lang: 'en' }, { id: 'v-uz1', name: 'Aziz', lang: 'uz' }]));
  const UL = 7051; await db.touchUser({ id: UL, first_name: 'L', username: 'l7051', language_code: 'uz' });
  let pf = await tts.prefs(UL); assert.equal(pf.vlang, 'en'); assert.equal(pf.voice.id, 'v-en1', 'English by default');
  await db.setTtsPrefs(UL, { voice: 'v-en2', vlang: 'en' });
  assert.equal((await tts.prefs(UL)).voice.id, 'v-en2');
  // the admin moves Adam to Uzbek: the customer still sees English, so their voice becomes the English default
  await db.setSetting('tts_voices', JSON.stringify([{ id: 'v-en1', name: 'Emma', lang: 'en', default: true }, { id: 'v-en2', name: 'Adam', lang: 'uz' }, { id: 'v-uz1', name: 'Aziz', lang: 'uz' }]));
  pf = await tts.prefs(UL); assert.equal(pf.vlang, 'en'); assert.equal(pf.voice.id, 'v-en1', 'never a voice from another language');
  pf = await tts.setVLang(UL, 'uz'); assert.equal(pf.vlang, 'uz'); assert.ok(['v-en2', 'v-uz1'].includes(pf.voice.id));
  assert.equal(await tts.setVLang(UL, 'ru'), null, 'a language without voices');
  await db.setSetting('tts_voices', saved);
}
ok('voice language: English default, the voice always belongs to the shown language (also after the admin re-tags a voice), unknown language refused');

// ---------- speed + reliability: short text = ONE Fish request; long text = sentence pieces, 3 at once per customer, shared slots,
// joined in order (MP3 / one valid WAV); a timed-out piece is retried once, a hard error fails the job; progress = stage + seconds ----------
{
  const { splitPieces, joinWav, wavSeconds: ws } = await import('../src/tts.mjs');
  const { speakableChars: sc } = await import('../src/tts-tags.mjs');
  const short = '[happy] Birinchi gap shu yerda. Ikkinchi gap ham bor.';
  assert.deepEqual(splitPieces(short), [short], 'short text: one request');
  const long = Array.from({ length: 80 }, (_, k) => `${k % 4 ? '' : '[calm] '}Bu ${k + 1}-gap, u biroz uzunroq bo'lishi kerak.`).join(' ');
  const lp = splitPieces(long);
  assert.ok(lp.length >= 4 && lp.every((x) => [...x].length <= 500 && sc(x) > 0), `pieces <= 500 chars, never cue-only (${lp.length})`);
  assert.equal(lp.join(' ').replace(/\s+/g, ' '), long, 'nothing lost, nothing added');
  let live = 0, peak = 0; const calls = []; let failNext = null;
  const slow = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.pathname !== '/v1/tts') return ttsFetch(url, opts);
    const body = JSON.parse(opts.body); calls.push(body);
    if (failNext && body.text === failNext.text && failNext.n-- > 0) { await sleep(5); throw Object.assign(new Error('The operation was aborted due to timeout'), { name: failNext.name || 'TimeoutError' }); }
    live++; peak = Math.max(peak, live); await sleep(60); live--;
    const idx = lp.indexOf(body.text);
    if (body.format === 'wav') { const n = 4800; const w = Buffer.alloc(44 + n, idx + 1); w.write('RIFF', 0, 'latin1'); w.writeUInt32LE(36 + n, 4); w.write('WAVE', 8, 'latin1'); w.write('fmt ', 12, 'latin1'); w.writeUInt32LE(16, 16); w.writeUInt16LE(1, 20); w.writeUInt16LE(1, 22); w.writeUInt32LE(24000, 24); w.writeUInt32LE(48000, 28); w.writeUInt16LE(2, 32); w.writeUInt16LE(16, 34); w.write('data', 36, 'latin1'); w.writeUInt32LE(n, 40); return new Response(w, { status: 200 }); }
    return new Response(Buffer.alloc(1000, idx + 1), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  const t3 = createTts({ env, db, core, tg, fetchImpl: slow });
  await t3.teamsReady();
  // generate() cuts by the free Fish slots (1 key = 1 account = 5 slots -> 4 for one customer): 250..600 characters, one round
  lp.splice(0, lp.length, ...t3.piecesOf(long));
  assert.ok(lp.length >= 4 && lp.every((x) => [...x].length <= 600 && sc(x) > 0), `pieces of at most 600 characters, at least 4 (${lp.length})`);
  assert.equal(lp.join(' ').replace(/\s+/g, ' '), long);
  assert.deepEqual(t3.piecesOf('a'.repeat(300)), ['a'.repeat(300)], 'up to 300 characters: one request');
  const UP = 7061; await db.touchUser({ id: UP, first_name: 'P', username: 'p7061', language_code: 'uz' }); await db.creditBalance(UP, 10000000, 'admin', 'test');
  await db.setSetting('tts_max', '5000');
  // short: one request, latency normal
  let r = await t3.generate(UP, { text: short, format: 'mp3' });
  assert.equal(r.ok, true); assert.equal(calls.length, 1); assert.equal(calls[0].text, short); assert.equal(calls[0].latency, 'balanced', 'Fish default latency');
  t3.clearProgress(UP);
  await db.setSetting('tts_latency', 'normal'); calls.length = 0;
  r = await t3.generate(UP, { text: short, format: 'mp3' }); assert.equal(calls[0].latency, 'normal', 'admin choice: best quality'); t3.clearProgress(UP);
  await db.setSetting('tts_latency', 'nonsense'); assert.equal(t3.config().latency, 'balanced'); await db.setSetting('tts_latency', '');
  // long MP3: parallel, in order, progress = seconds
  calls.length = 0; const seen = [];
  const t0 = Date.now(); const job = t3.generate(UP, { text: long, format: 'mp3' });
  let done = false; job.then(() => { done = true; });
  while (!done) { const pg = t3.progressOf(UP); if (pg) seen.push(pg); await sleep(10); }
  r = await job; const took = Date.now() - t0;
  assert.equal(r.ok, true); assert.equal(calls.length, lp.length, 'one request per piece');
  assert.equal(peak, 4, 'four pieces at once for one customer (5 slots, one kept for others)');
  assert.ok(took < 60 * lp.length * 0.6, `parallel is faster than one by one (${took} ms for ${lp.length} pieces)`);
  assert.deepEqual([...r.audio].filter((_, k) => k % 1000 === 0), lp.map((_, k) => k + 1), 'joined in the text order');
  assert.ok(seen.every((p) => !('pct' in p) && Number.isInteger(p.secs)), 'stage + seconds, no percent');
  t3.clearProgress(UP);
  // long WAV: one valid file
  calls.length = 0; peak = 0;
  r = await t3.generate(UP, { text: long, format: 'wav' });
  assert.equal(r.ok, true); assert.equal(r.audio.readUInt32LE(40), 4800 * lp.length); assert.ok(Math.abs(ws(r.audio) - 0.1 * lp.length) < 1e-6);
  assert.deepEqual(joinWav([r.audio]), r.audio); t3.clearProgress(UP);
  // a piece that times out once is asked again; the job still succeeds
  calls.length = 0; failNext = { text: lp[2], n: 1 };
  r = await t3.generate(UP, { text: long, format: 'mp3' });
  assert.equal(r.ok, true, 'one timeout is retried'); assert.equal(calls.filter((c) => c.text === lp[2]).length, 2); t3.clearProgress(UP);
  // the same piece timing out twice: the job fails and the customer is refunded
  calls.length = 0; failNext = { text: lp[1], n: 2 };
  r = await t3.generate(UP, { text: long, format: 'mp3' });
  assert.equal(r.error, 'failed'); assert.ok(calls.length < lp.length + 2, 'the rest stops after a hard failure');
  assert.equal(t3.progressOf(UP), null);
  // two customers at once never exceed the shared limit of 4 Fish requests
  failNext = null; peak = 0; const UQ = 7062; await db.touchUser({ id: UQ, first_name: 'Q', username: 'q7062', language_code: 'uz' }); await db.creditBalance(UQ, 10000000, 'admin', 'test');
  const both = await Promise.all([t3.generate(UP, { text: long, format: 'mp3' }), t3.generate(UQ, { text: long, format: 'mp3' })]);
  assert.ok(both.every((x) => x.ok)); assert.equal(peak, 5, 'shared slots: 5 at most (the Fish account limit)');
  t3.clearProgress(UP); t3.clearProgress(UQ);
  await db.setSetting('tts_max', '1500');
}
ok('speed: short text one request (latency balanced / admin normal); long text cut for the free slots, parallel (4 per customer, 5 per account), joined in order (MP3 / WAV), timeout retried once, hard error refunds');

// ---------- several Fish keys: pieces spread over them (4 at once per key), a voice an extra key cannot use goes back to the main key ----------
{
  const { splitPieces } = await import('../src/tts.mjs');
  const long = Array.from({ length: 120 }, (_, k) => `Bu ${k + 1}-gap, u biroz uzunroq bo'lishi kerak va yana davom etadi.`).join(' ');
  const lp = splitPieces(long);
  const env2 = { ...env, FISH_API_KEY_2: 'fish-k2', FISH_API_KEYS: 'fish-k3, fish-test-key ,' };
  const live = {}, peak = {}, used = {}; let deny = null;
  const multi = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.pathname !== '/v1/tts') return ttsFetch(url, opts);
    const k = opts.headers.Authorization.replace('Bearer ', '');
    if (deny && deny(k)) return new Response(JSON.stringify({ message: 'model not found' }), { status: deny.status, headers: { 'content-type': 'application/json' } });
    used[k] = (used[k] || 0) + 1; live[k] = (live[k] || 0) + 1; peak[k] = Math.max(peak[k] || 0, live[k]);
    await sleep(40); live[k]--;
    const idx = lp.indexOf(JSON.parse(opts.body).text);
    return new Response(Buffer.alloc(1000, idx + 1), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  const t4 = createTts({ env: env2, db, core, tg, fetchImpl: multi });
  lp.splice(0, lp.length, ...t4.piecesOf(long));   // the cut generate() uses (3 accounts -> 15 slots)
  assert.equal(t4.config().keys, 3, 'FISH_API_KEY + FISH_API_KEY_2 + FISH_API_KEYS, duplicates and blanks dropped');
  assert.equal(createTts({ env, db, core, tg, fetchImpl: multi }).config().keys, 1);
  await db.setSetting('tts_max', '10000');
  const UK = 7063; await db.touchUser({ id: UK, first_name: 'K', username: 'k7063', language_code: 'uz' }); await db.creditBalance(UK, 10000000, 'admin', 'test');
  let r = await t4.generate(UK, { text: long, format: 'mp3' });
  assert.equal(r.ok, true); t4.clearProgress(UK);
  assert.deepEqual(Object.keys(used).sort(), ['fish-k2', 'fish-k3', 'fish-test-key'], 'every key works');
  assert.ok(Object.values(peak).every((n) => n <= 5), 'at most 5 at once per key (unknown accounts: every key its own)');
  assert.ok(Object.values(peak).reduce((a, b) => a + b, 0) > 5, 'more than one key at the same time');
  assert.deepEqual([...r.audio].filter((_, k) => k % 1000 === 0), lp.map((_, k) => k + 1), 'joined in order');
  // a private voice: the extra keys answer 404 -> those pieces are made with the main key, the job succeeds, extra keys are left alone for it
  for (const k in used) delete used[k];
  deny = Object.assign((k) => k !== 'fish-test-key', { status: 404 });
  r = await t4.generate(UK, { text: long, format: 'mp3' });
  assert.equal(r.ok, true, 'private voice still works'); t4.clearProgress(UK);
  assert.deepEqual(Object.keys(used), ['fish-test-key']);
  for (const k in used) delete used[k];
  r = await t4.generate(UK, { text: long, format: 'mp3' });
  assert.equal(r.ok, true); t4.clearProgress(UK);
  assert.deepEqual(Object.keys(used), ['fish-test-key'], 'the same voice goes straight to the main key afterwards');
  // the main key itself refusing is a real error (nothing to fall back to)
  deny = Object.assign(() => true, { status: 401 });
  r = await t4.generate(UK, { text: long, format: 'mp3' });
  assert.equal(r.error, 'failed'); deny = null;
  await db.setSetting('tts_max', '1500');
  const { ENV_PROCESS_NAMES } = await import('../src/envfile.mjs');
  assert.ok(ENV_PROCESS_NAMES.has('FISH_API_KEYS') && ENV_PROCESS_NAMES.has('FISH_API_KEY_2') && ENV_PROCESS_NAMES.has('FISH_API_KEY_10'), 'Render env names pass the server whitelist');
}
ok('several Fish keys: pieces spread over FISH_API_KEY / _2.. / FISH_API_KEYS, private voice falls back to the main key');

// ---------- the Fish limit is per ACCOUNT (team): keys of one team share 5 slots; the header teaches the real limit; 429 = wait ----------
{
  const long = Array.from({ length: 60 }, (_, k) => `Bu ${k + 1}-gap, u biroz uzunroq bo'lishi kerak va yana davom etadi.`).join(' ');
  const team = { 'fish-test-key': 'T1', 'fish-k2': 'T1', 'fish-k3': 'T2' };
  const live = {}, peak = {}; let limitT2 = null, cap429 = null, n429 = 0, selfCalls = 0;
  let pieces = [];
  const fx = async (url, opts = {}) => {
    const u = new URL(url); const k = opts.headers.Authorization.replace('Bearer ', ''); const tm = team[k];
    if (u.pathname === '/apikey/self') { selfCalls++; return new Response(JSON.stringify({ _id: 'id-' + k, team_id: tm, key_type: 'classic' }), { status: 200, headers: { 'content-type': 'application/json' } }); }
    if (u.pathname !== '/v1/tts') return ttsFetch(url, opts);
    const h = { 'content-type': 'audio/mpeg', ...(tm === 'T2' && limitT2 ? { 'ratelimit-limit-concurrency': String(limitT2) } : {}) };
    if (cap429 && tm === 'T1' && (live.T1 || 0) >= cap429) { n429++; return new Response(JSON.stringify({ message: 'Too many concurrent requests' }), { status: 429, headers: { 'content-type': 'application/json', 'x-fish-error-code': 'concurrency_exceeded' } }); }
    live[tm] = (live[tm] || 0) + 1; peak[tm] = Math.max(peak[tm] || 0, live[tm]);
    await sleep(30); live[tm]--;
    return new Response(Buffer.alloc(1000, pieces.indexOf(JSON.parse(opts.body).text) + 1), { status: 200, headers: h });
  };
  const t5 = createTts({ env: { ...env, FISH_API_KEY_2: 'fish-k2', FISH_API_KEY_3: 'fish-k3', TTS_BACKOFF_MS: '5' }, db, core, tg, fetchImpl: fx });
  assert.equal(t5.config().accounts, null, 'unknown until /apikey/self answers'); assert.equal(t5.config().slots, 15);
  await t5.teamsReady();
  assert.equal(t5.config().accounts, 2, 'three keys, two accounts'); assert.equal(t5.config().slots, 10, '5 per account, not per key');
  await t5.teamsReady(); assert.equal(selfCalls, 3, 'teams are looked up once (cached)');
  await db.setSetting('tts_max', '20000');
  const UT = 7064; await db.touchUser({ id: UT, first_name: 'T', username: 't7064', language_code: 'uz' }); await db.creditBalance(UT, 10000000, 'admin', 'test');
  pieces = t5.piecesOf(long); assert.ok(pieces.length >= 9 && pieces.length <= 10, `10 slots -> ~9 pieces for one customer (${pieces.length})`);
  let r = await t5.generate(UT, { text: long, format: 'mp3' }); t5.clearProgress(UT);
  assert.equal(r.ok, true); assert.ok(peak.T1 <= 5 && peak.T2 <= 5, `per account at most 5 (${peak.T1} / ${peak.T2})`); assert.ok(peak.T1 + peak.T2 > 5);
  assert.deepEqual([...r.audio].filter((_, k) => k % 1000 === 0), pieces.map((_, k) => k + 1), 'joined in order');
  // the account's real limit from the header (e.g. after a plan change)
  limitT2 = 2; peak.T2 = 0;
  r = await t5.generate(UT, { text: long, format: 'mp3' }); t5.clearProgress(UT);
  assert.equal(r.ok, true); assert.equal(t5.config().slots, 7, 'T2 learned 2 from ratelimit-limit-concurrency');
  peak.T2 = 0; pieces = t5.piecesOf(long);
  r = await t5.generate(UT, { text: long, format: 'mp3' }); t5.clearProgress(UT);
  assert.ok(r.ok && peak.T2 <= 2, 'the learned limit is respected');
  // the account is busy elsewhere: 429 above 2 at once -> waits and retries, the job still succeeds, nothing refunded
  cap429 = 2; n429 = 0; limitT2 = null; pieces = t5.piecesOf(long);
  const bal = Number((await db.getUser(UT)).balance_uzs);
  r = await t5.generate(UT, { text: long, format: 'mp3' }); t5.clearProgress(UT);
  assert.equal(r.ok, true, '429 is waited out, not a failure'); assert.ok(n429 > 0, 'the fake did refuse');
  // the speed report: the job keeps its pieces / wait / slowest request / 429s; every key has live counters, by its Render name
  const jr = (await conn.query('SELECT pieces, wait_ms, slow_ms, n429 FROM tts_jobs WHERE id = $1', [r.job.id]))[0];
  assert.equal(jr.pieces, pieces.length); assert.equal(jr.n429, n429, '429s of this job'); assert.ok(jr.slow_ms >= 30 && jr.wait_ms >= 0);
  const si = t5.speedInfo();
  assert.deepEqual(si.keys.map((k) => k.name), ['FISH_API_KEY', 'FISH_API_KEY_2', 'FISH_API_KEY_3']);
  assert.deepEqual(si.keys.map((k) => k.account), [1, 1, 2], 'accounts numbered, keys of one account together'); assert.ok(si.keys.every((k) => k.accountKnown));
  assert.ok(si.keys.reduce((a, k) => a + k.n429, 0) === n429 && si.keys.reduce((a, k) => a + k.ok, 0) > 0 && si.keys.every((k) => k.avgMs === null || k.avgMs >= 30));
  assert.equal(si.accounts, 2); assert.equal(si.running, 0); assert.equal(si.queued, 0);
  assert.ok(!JSON.stringify(si).includes('fish-k2') && !JSON.stringify(si).includes('fish-test-key'), 'never the keys themselves');
  const sp = await db.ttsSpeed(1);
  assert.ok(sp.n > 0 && sp.avg >= 0 && sp.p50 !== null && sp.p90 >= sp.p50 && sp.n429 >= n429 && sp.by.l.n + sp.by.m.n + sp.by.s.n === sp.n, JSON.stringify(sp)); assert.ok(Number((await db.getUser(UT)).balance_uzs) < bal, 'charged normally');
  assert.deepEqual([...r.audio].filter((_, k) => k % 1000 === 0), pieces.map((_, k) => k + 1));
  cap429 = null;
  // keys without /apikey/self (old fake): every key its own account, as before
  const t6 = createTts({ env: { ...env, FISH_API_KEY_2: 'fish-k2' }, db, core, tg, fetchImpl: ttsFetch });
  await t6.teamsReady(); assert.equal(t6.config().accounts, null); assert.equal(t6.config().slots, 10);
  await db.setSetting('tts_max', '1500');
}
ok('Fish limit per account: keys grouped by /apikey/self team_id (5 slots per account), ratelimit-limit-concurrency learned, 429 waited out; speed report per job + per key (names only)');

// ---------- one long text uses every slot but one, beyond the old cap of 16 (4 accounts = 20 slots -> 19 at once) ----------
{
  let live = 0, peak = 0; const seenKbps = new Set();
  const wide = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.pathname === '/apikey/self') return new Response(JSON.stringify({ team_id: 'T-' + opts.headers.Authorization.slice(-2) }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.pathname !== '/v1/tts') return ttsFetch(url, opts);
    seenKbps.add(JSON.parse(opts.body).mp3_bitrate);
    live++; peak = Math.max(peak, live); await sleep(40); live--;
    return new Response(Buffer.alloc(1000, 1), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  const t7 = createTts({ env: { ...env, FISH_API_KEY_2: 'fish-kk2', FISH_API_KEY_3: 'fish-kk3', FISH_API_KEY_4: 'fish-kk4', TTS_BACKOFF_MS: '5' }, db, core, tg, fetchImpl: wide });
  await t7.teamsReady(); assert.equal(t7.config().slots, 20);
  await db.setSetting('tts_max', '50000');
  const UW = 7071; await db.touchUser({ id: UW, first_name: 'W', username: 'w7071', language_code: 'uz' }); await db.creditBalance(UW, 100000000, 'admin', 'test');
  const text = Array.from({ length: 300 }, (_, k) => `Film ${k + 1}-gapi, uzunroq jumla bo'lib davom etadi.`).join(' ');
  assert.ok(t7.piecesOf(text).length >= 19);
  const r = await t7.generate(UW, { text, format: 'mp3' }); t7.clearProgress(UW);
  assert.equal(r.ok, true); assert.equal(peak, 19, 'one job: 19 of 20 slots at once');
  assert.deepEqual([...seenKbps], [192], 'always the best MP3: 192 kbps');
  await db.setSetting('tts_max', '1500');
}
ok('one long text uses every slot but one (20 slots -> 19 at once, beyond the old 16); always 192 kbps');

// ---------- gender: read from the voice library's tags, filled once for voices without one; the admin's own choice is kept ----------
{
  const { genderFromTags } = await import('../src/tts.mjs');
  assert.equal(genderFromTags(['male', 'young']), 'male'); assert.equal(genderFromTags(['female', 'calm']), 'female');
  assert.equal(genderFromTags([], 'Warm woman narrator'), 'female'); assert.equal(genderFromTags(['narration'], 'Deep man voice'), 'male');
  assert.equal(genderFromTags(['male', 'female']), '', 'both said: unknown'); assert.equal(genderFromTags(['kid']), 'child'); assert.equal(genderFromTags(['narration']), '');
  const tagsOf = { 'g-voice-1aaaa': ['male', 'deep'], 'g-voice-2bbbb': ['female'], 'g-voice-3cccc': ['narration'] };
  const gf = async (url, opts = {}) => {
    const m = /\/model\/([\w-]+)$/.exec(new URL(url).pathname);
    if (m) return tagsOf[m[1]] ? new Response(JSON.stringify({ _id: m[1], title: 'T', description: '', tags: tagsOf[m[1]] }), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('nf', { status: 404 });
    return ttsFetch(url, opts);
  };
  const saved = db.getSetting('tts_voices');
  await db.setSetting('tts_voices', JSON.stringify([{ id: 'g-voice-1aaaa', name: 'A', lang: 'uz' }, { id: 'g-voice-2bbbb', name: 'B', lang: 'en', sample: 'https://old.example/tts-sample/g-voice-2bbbb.mp3?v=1' },
    { id: 'g-voice-3cccc', name: 'C', lang: 'ru' }, { id: 'g-voice-4dddd', name: 'D', lang: 'ru', gender: 'female' }]));
  const tg8 = createTts({ env, db, core, tg, fetchImpl: gf });
  const r8 = await tg8.fillGenders();
  assert.deepEqual(r8, { checked: 3, filled: 2 });
  const now = JSON.parse(db.getSetting('tts_voices'));
  assert.deepEqual(now.map((v) => v.gender || ''), ['male', 'female', '', 'female'], 'clear tags filled, unclear left, the admin\'s choice kept');
  assert.equal(now[1].sample, 'https://old.example/tts-sample/g-voice-2bbbb.mp3?v=1', 'the stored list keeps its own links (not rewritten)');
  assert.equal(db.getSetting('tts_gender_auto'), '1', 'done once');
  await db.setSetting('tts_voices', saved);
}
ok('gender: library tags -> male / female / child (unclear -> unknown), filled once for voices without one, the admin\'s own choice kept');

// CORE_TESTS_END

console.log(`\nALL ${n} TTS CHECKS PASSED`);
process.exit(0);
