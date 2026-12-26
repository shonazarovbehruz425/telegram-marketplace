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

// ---------- REAL progress: Fish's SSE stream (MP3) -> voiced characters / speakable characters; audio = the concatenated chunks ----------
{
  const text = 'Birinchi gap shu yerda. Ikkinchi gap ham bor. Uchinchi gap tugadi.';   // 63 characters
  const ev = (o) => `event: message\ndata: ${JSON.stringify(o)}\n\n`;
  const a = Buffer.alloc(300, 1), b = Buffer.alloc(300, 2), c = Buffer.alloc(300, 3);
  const events = [
    ev({ chunk_seq: 0, content: 'Birinchi gap shu yerda.', audio_base64: a.toString('base64'), alignment: { segments: [{ text: 'Birinchi gap', start: 0, end: 1 }] } }),
    ev({ chunk_seq: 0, content: 'Birinchi gap shu yerda.', audio_base64: b.toString('base64'), alignment: { segments: [{ text: 'Birinchi gap', start: 0, end: 1 }, { text: 'shu yerda.', start: 1, end: 2 }] } }),
    ev({ chunk_seq: 1, content: 'Ikkinchi gap ham bor. Uchinchi gap tugadi.', audio_base64: c.toString('base64'), alignment: { segments: [{ text: 'Ikkinchi gap ham bor. Uchinchi gap tugadi.', start: 0, end: 3 }] } }),
  ];
  const seenUrls = [];
  const sse = async (url, opts = {}) => {
    seenUrls.push(new URL(url).pathname);
    if (new URL(url).pathname === '/v1/tts/stream/with-timestamp') {
      let i = 0; const enc = new TextEncoder();
      // split one event across two network chunks: the parser must join them
      const pieces = [events[0].slice(0, 25), events[0].slice(25), events[1], events[2]];
      return new Response(new ReadableStream({ pull(ctl) { if (i < pieces.length) ctl.enqueue(enc.encode(pieces[i++])); else ctl.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return ttsFetch(url, opts);
  };
  const t2 = createTts({ env, db, core, tg, fetchImpl: sse });
  let r = await t2.generate(ADMIN, { text, format: 'mp3' });
  assert.equal(r.ok, true); assert.deepEqual(r.audio, Buffer.concat([a, b, c]), 'MP3 = the chunks in arrival order');
  assert.ok(seenUrls.includes('/v1/tts/stream/with-timestamp'));
  // a slow stream: the progress board is read while Fish works (as the Mini App does)
  const slow = async (url, opts = {}) => {
    if (new URL(url).pathname !== '/v1/tts/stream/with-timestamp') return ttsFetch(url, opts);
    let i = 0; const enc = new TextEncoder();
    return new Response(new ReadableStream({ async pull(ctl) { await sleep(60); if (i < events.length) ctl.enqueue(enc.encode(events[i++])); else ctl.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const t3 = createTts({ env, db, core, tg, fetchImpl: slow });
  const UP = 7061; await db.touchUser({ id: UP, first_name: 'P', username: 'p7061', language_code: 'uz' }); await db.creditBalance(UP, 100000, 'admin', 'test');
  const seen = [];
  const job = t3.generate(UP, { text, format: 'mp3' });
  let done = false; job.then(() => { done = true; });
  while (!done) { const pg = t3.progressOf(UP); if (pg && (!seen.length || seen.at(-1).pct !== pg.pct || seen.at(-1).stage !== pg.stage)) seen.push(pg); await sleep(5); }
  r = await job; assert.equal(r.ok, true);
  const { speakableChars: sc } = await import('../src/tts-tags.mjs');
  const first = Math.floor(sc('Birinchi gap') / sc(text) * 100), second = Math.floor((sc('Birinchi gap') + sc('shu yerda.')) / sc(text) * 100);
  const gen = seen.filter((x) => x.stage === 'gen').map((x) => x.pct);
  // the last step is Fish's own segment text (spaces / punctuation between segments are not in it): close to, not exactly, 99
  assert.ok(gen.includes(first) && gen.includes(second) && gen.at(-1) >= 90 && gen.at(-1) <= 99, `real steps ${JSON.stringify(gen)} (expected ${first}, ${second}, then 90-99)`);
  assert.ok(gen.every((x, k) => k === 0 || x >= gen[k - 1]), 'never backwards');
  assert.ok(!gen.includes(100), '100 only when the file is complete');
  assert.deepEqual(t3.progressOf(UP), { stage: 'send', pct: 100 }, 'done -> 100 % while the caller sends the file');
  t3.clearProgress(UP); assert.equal(t3.progressOf(UP), null);
  // WAV: no stream (no reliable way to join WAV chunks) -> plain call, progress stays null
  seenUrls.length = 0;
  r = await t2.generate(ADMIN, { text: 'wav matn', format: 'wav' });
  assert.equal(r.ok, true); assert.ok(!seenUrls.includes('/v1/tts/stream/with-timestamp')); assert.ok(seenUrls.includes('/v1/tts'));
  // a Fish without the stream endpoint (404) -> the plain call, still fine
  const nostream = async (url, opts = {}) => (new URL(url).pathname.endsWith('with-timestamp') ? new Response('nf', { status: 404 }) : ttsFetch(url, opts));
  r = await createTts({ env, db, core, tg, fetchImpl: nostream }).generate(ADMIN, { text: 'oddiy', format: 'mp3' });
  assert.equal(r.ok, true);
}
ok('real progress: Fish SSE stream parsed (split events, cumulative alignment per chunk), MP3 chunks joined, WAV and no-stream fall back to the plain call');

// CORE_TESTS_END

console.log(`\nALL ${n} TTS CHECKS PASSED`);
process.exit(0);
