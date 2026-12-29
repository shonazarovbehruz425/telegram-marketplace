// Admin panel "Ovoz" page (text -> voice, Fish Audio): auth, settings validation + persistence, voice list validation,
// library search mapping, the listen button (MP3 bytes, one at a time), statistics. Usage: node scripts/test-tts-admin.mjs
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
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- fake Fish Audio ----------
const fish = { tts: [], models: [], fail: 0, searchFail: false, delay: 0 };
const ttsFetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.hostname === 'api.fish.audio' && u.pathname === '/v1/tts') {
    const body = JSON.parse(opts.body);
    fish.tts.push({ ...body, model: opts.headers.model });
    if (fish.delay) await sleep(fish.delay);
    if (fish.fail) return new Response(JSON.stringify({ status: fish.fail, message: 'reference not found' }), { status: fish.fail });
    return new Response(Buffer.alloc(4000, 7), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }
  if (u.hostname === 'api.fish.audio' && u.pathname === '/model') {
    fish.models.push(Object.fromEntries(u.searchParams));
    if (fish.searchFail) return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
    return new Response(JSON.stringify({ total: 41, items: [
      { _id: 'abcdef0123456789abcdef0123456789', title: 'Uzbek Narrator', description: 'calm male voice', languages: ['uz', 'ru'], tags: ['male', 'calm'], cover_image: 'coverimage/abc', samples: [{ audio: 'https://platform.r2.fish.audio/task/s1.mp3' }], like_count: 12, task_count: 3400 },
      { _id: 'fedcba9876543210fedcba9876543210', title: 'Anna', languages: ['en'], cover_image: 'https://cdn.example/x.png', like_count: '5', task_count: null },
    ] }), { status: 200 });
  }
  return new Response('nf', { status: 404 });
};

async function boot(env) {
  const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
  const db = await createDb(conn, { stockKey: 'tts-admin-test-stock-key-0123456789' });
  const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-ttsa-')) });
  const tg = { token: '1:test', call: async (method) => (method === 'getMe' ? { id: 1, username: 'testbot' } : method === 'sendVoice' ? { message_id: 5, voice: { file_id: 'VOICE-1' } } : { message_id: 1 }) };
  const core = createCore({ db, tg, env, root, storage, ttsFetch }); await core.init();
  const bot = createBot({ db, tg, core, env }); await bot.init();
  const admin = createAdmin({ db, core, tg, env, root });
  const server = createHttp({ db, core, bot, env, root, admin });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const lr = await fetch(url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: env.ADMIN_LOGIN, password: env.ADMIN_PASSWORD }) });
  const cookie = lr.headers.get('set-cookie').split(';')[0];
  const A = async (p, body, extra = {}) => {
    const r = await fetch(url + '/telegram-plugin/api' + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, type, headers: r.headers, body: type.startsWith('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  return { db, core, server, url, cookie, A, conn };
}

const ENV = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test', FISH_API_KEY: 'fish-test-key' };
const { db, core, server, url, cookie, A, conn } = await boot(ENV);

// ---------- auth + CSRF ----------
{
  let r = await fetch(url + '/telegram-plugin/api/tts');
  assert.equal(r.status, 401, 'no session -> 401');
  for (const p of ['/tts/settings', '/tts/voices', '/tts/test']) {
    r = await fetch(url + '/telegram-plugin/api' + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin': '1' }, body: '{}' });
    assert.equal(r.status, 401, `${p}: no session -> 401`);
    r = await fetch(url + '/telegram-plugin/api' + p, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ on: true, voices: [] }) });
    assert.equal(r.status, 403, `${p}: session but no x-admin header -> 403 (csrf)`);
  }
  assert.equal(db.getSetting('tts_on'), null, 'nothing stored by the rejected requests');
  r = await fetch(url + '/telegram-plugin/api/tts/search?q=x');
  assert.equal(r.status, 401);
  const page = await fetch(url + '/telegram-plugin/');
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /img-src [^;]*https:\/\/\*\.fish\.audio/, 'Fish Audio covers may load');
  assert.match(csp, /media-src [^;]*https:\/\/\*\.fish\.audio/, 'Fish Audio samples may play');
  assert.match(csp, /script-src 'self';/, 'scripts are still same-origin only');
  ok('auth: 401 without the session cookie, 403 without x-admin on POST; CSP lets Fish Audio covers / samples in');
}

// ---------- overview shape ----------
{
  const r = await A('/tts');
  assert.equal(r.status, 200);
  const d = r.body;
  assert.equal(d.keySet, true); assert.equal(d.enabled, false);
  assert.deepEqual(Object.keys(d.config).sort(), ['accounts', 'freeDaily', 'keySet', 'keys', 'latency', 'max', 'model', 'modelEnv', 'modelEnvBad', 'on', 'price', 'slots', 'speedOk', 'voices'].sort());
  assert.deepEqual(d.config, { on: false, keySet: true, keys: 1, accounts: null, slots: 5, latency: 'balanced', model: 'auto', modelEnv: null, modelEnvBad: null, freeDaily: 500, price: 1000, max: 1500, voices: [], speedOk: true }, 'defaults');
  assert.deepEqual(d.speeds, [0.75, 0.9, 1, 1.15, 1.3, 1.5]);
  for (const k of ['days', 'ok', 'failed', 'chars', 'bytes', 'revenue', 'users']) assert.equal(typeof d.stats[k], 'number', `stats.${k}`);
  assert.ok(Array.isArray(d.stats.recent));
  assert.equal(d.stats.days, 7, 'default window = 7 days');
  assert.equal((await A('/tts?days=1')).body.stats.days, 1);
  assert.equal((await A('/tts?days=30')).body.stats.days, 30);
  assert.equal((await A('/tts?days=999')).body.stats.days, 7, 'unknown window -> 7');
  assert.equal((await A('/tts?days=abc')).body.stats.days, 7);
  // ⚡ Tezlik: the period's report + the live state of every key (by its Render name, never the key)
  assert.deepEqual(Object.keys(d.speed.report).sort(), ['avg', 'by', 'days', 'failed', 'max', 'n', 'n429', 'p50', 'p90', 'pieces', 'slow', 'wait', 'waitMax'].sort());
  assert.equal(d.speed.report.n, 0); assert.equal(d.speed.report.avg, null);
  assert.deepEqual(d.speed.live.keys.map((k) => k.name), ['FISH_API_KEY']); assert.equal(d.speed.live.slots, 5);
  assert.ok(!JSON.stringify(d.speed).includes(ENV.FISH_API_KEY), 'no key in the admin answer');
  assert.equal((await A('/tts?days=30')).body.speed.report.days, 30);
  const js = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.ok(js.includes('${ttSpeedCard(d)}') && js.includes('function ttSpeedCard(d)'), 'the ⚡ Tezlik card');
  ok('GET /tts: config + keySet + speeds + stats for 1 / 7 / 30 days, ⚡ speed report + live keys (names only)');
}

// ---------- settings ----------
{
  const bad = [
    [{ model: 's2' }, 'model'], [{ model: '' }, 'model'], [{ model: null }, 'model'],
    [{ free_daily: -1 }, 'free_daily'], [{ free_daily: 'abc' }, 'free_daily'], [{ free_daily: 1.5 }, 'free_daily'], [{ free_daily: '' }, 'free_daily'],
    [{ price: -5 }, 'price'], [{ price: '99999999999999999999' }, 'price'],
    [{ max: 0 }, 'max'], [{ max: -3 }, 'max'], [{ max: '' }, 'max'],
    [{ latency: 'low' }, 'latency'], [{ latency: '' }, 'latency'],
  ];
  for (const [b, field] of bad) {
    const r = await A('/tts/settings', b);
    assert.equal(r.status, 400, `rejected: ${JSON.stringify(b)}`);
    assert.equal(r.body.field, field); assert.ok(r.body.error);
  }
  // one bad field -> nothing of the request is stored
  let r = await A('/tts/settings', { model: 's3-pro', free_daily: 10, price: 2000, max: 0 });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'max');
  assert.equal(db.getSetting('tts_model'), null); assert.equal(db.getSetting('tts_free_daily'), null); assert.equal(db.getSetting('tts_price'), null);
  // no upper limit (owner's request): very large numbers are stored as typed
  r = await A('/tts/settings', { free_daily: 100000000, max: 250000, price: 5000000 });
  assert.equal(r.status, 200); assert.equal(r.body.config.freeDaily, 100000000); assert.equal(r.body.config.max, 250000); assert.equal(r.body.config.price, 5000000);
  // bounds are inclusive; numeric strings from the form are fine
  r = await A('/tts/settings', { model: 's3-pro-free', free_daily: '0', price: '0', max: '50' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.config.model, r.body.config.freeDaily, r.body.config.price, r.body.config.max], ['s3-pro-free', 0, 0, 50]);
  r = await A('/tts/settings?days=30', { model: 's3-pro', free_daily: 100000, price: 1000000, max: 5000 });
  assert.equal(r.status, 200); assert.equal(r.body.stats.days, 30, 'the answer keeps the chosen statistics window');
  assert.deepEqual([db.getSetting('tts_model'), db.getSetting('tts_free_daily'), db.getSetting('tts_price'), db.getSetting('tts_max')], ['s3-pro', '100000', '1000000', '5000']);
  assert.equal(r.body.config.latency, 'balanced', 'Fish default latency'); assert.ok(r.body.config.slots >= 5);
  r = await A('/tts/settings', { latency: 'normal' }); assert.equal(r.status, 200); assert.equal(r.body.config.latency, 'normal'); assert.equal(db.getSetting('tts_latency'), 'normal');
  r = await A('/tts/settings', { latency: 'balanced' }); assert.equal(r.body.config.latency, 'balanced');
  r = await A('/tts/settings', { model: 'auto', free_daily: 300, price: 1200, max: 1000 });
  assert.deepEqual(core.tts.config(), { ...core.tts.config(), model: 'auto', freeDaily: 300, price: 1200, max: 1000 }, 'customers get the saved values');
  // partial update: only what is sent changes
  r = await A('/tts/settings', { price: 900 });
  assert.equal(r.status, 200); assert.deepEqual([r.body.config.price, r.body.config.freeDaily, r.body.config.max, r.body.config.model], [900, 300, 1000, 'auto']);
  // on / off
  r = await A('/tts/settings', { on: true });
  assert.equal(r.status, 200); assert.equal(r.body.config.on, true); assert.equal(db.getSetting('tts_on'), '1');
  assert.equal(r.body.enabled, false, 'switched on but no voice yet -> not open to customers');
  r = await A('/tts/settings', { on: false });
  assert.equal(r.body.config.on, false); assert.equal(db.getSetting('tts_on'), '0');
  ok('POST /tts/settings: model / free_daily / price / max validated (all-or-nothing), persisted, partial updates, on/off');
}

// ---------- voices ----------
const V1 = 'abcdef0123456789abcdef0123456789', V2 = 'fedcba9876543210fedcba9876543210', V3 = 'my_voice-0001';
{
  const bad = [
    [{ voices: 'x' }, /noto'g'ri/], [{}, /noto'g'ri/],
    [{ voices: [{ id: 'short', name: 'A' }] }, /ID/], [{ voices: [{ id: 'has space 12345', name: 'A' }] }, /ID/], [{ voices: [{ id: 'x'.repeat(65), name: 'A' }] }, /ID/],
    [{ voices: [{ id: '../../etc/pass', name: 'A' }] }, /ID/], [{ voices: [{ name: 'A' }] }, /ID/],
    [{ voices: [{ id: V1, name: '' }] }, /nomi/], [{ voices: [{ id: V1, name: '   ' }] }, /nomi/], [{ voices: [{ id: V1, name: 'x'.repeat(41) }] }, /nomi/],
    [{ voices: [{ id: V1, name: 'A', lang: 'de' }] }, /til/],
    [{ voices: [{ id: V1, name: 'A' }, { id: V1, name: 'B' }] }, /allaqachon/],
    [{ voices: [{ id: V1, name: 'A', default: true }, { id: V2, name: 'B', default: true }] }, /bitta/],
    [{ voices: Array.from({ length: 201 }, (_, i) => ({ id: `voice-id-${String(i).padStart(3, '0')}`, name: `V${i}` })) }, /200/],
  ];
  for (const [b, re] of bad) {
    const r = await A('/tts/voices', b);
    assert.equal(r.status, 400, `rejected: ${JSON.stringify(b).slice(0, 80)}`);
    assert.match(r.body.error, re); assert.equal(r.body.field, 'voices');
  }
  assert.equal(db.getSetting('tts_voices'), null, 'nothing stored');
  // 200 is fine, emoji names count as one character each
  let r = await A('/tts/voices', { voices: Array.from({ length: 200 }, (_, i) => ({ id: `voice-id-${String(i).padStart(3, '0')}`, name: i ? `V${i}` : '🎙'.repeat(40) })) });
  assert.equal(r.status, 200); assert.equal(r.body.config.voices.length, 200); assert.equal(r.body.maxVoices, 200);
  // gender + a short description (for customers' ♀/♂ and AI apps); checked like everything else
  r = await A('/tts/voices', { voices: [{ id: 'gender-voice-01', name: 'G', gender: 'robot' }] }); assert.equal(r.status, 400); assert.match(r.body.error, /jinsi/);
  r = await A('/tts/voices', { voices: [{ id: 'gender-voice-01', name: 'G', desc: 'x'.repeat(81) }] }); assert.equal(r.status, 400); assert.match(r.body.error, /tavsif/);
  r = await A('/tts/voices', { voices: [{ id: 'gender-voice-01', name: 'G', gender: 'female', desc: '  tinch,   hikoyachi ' }, { id: 'gender-voice-02', name: 'H', gender: '' }] });
  assert.equal(r.status, 200); assert.deepEqual([r.body.config.voices[0].gender, r.body.config.voices[0].desc], ['female', 'tinch, hikoyachi']);
  assert.ok(!('gender' in r.body.config.voices[1]) && !('desc' in r.body.config.voices[1]), 'empty ones are not stored');
  const js = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.ok(js.includes('data-vgender=') && js.includes('data-vdesc=') && js.includes("api(`/tts/voices/genders?days=") && js.includes('gender: ttGenderOf(m.tags'), 'admin: gender select, description, auto-fill button, library voices get their gender');
  // the real list: no default given -> the first one; unsafe links dropped; order kept; names squeezed
  r = await A('/tts/voices', { voices: [
    { id: V1, name: '  Aziz   aka ', lang: 'uz', sample: 'https://platform.r2.fish.audio/task/s1.mp3', cover: 'javascript:alert(1)' },
    { id: V2, name: 'Anna', lang: 'en', sample: 'http://insecure.example/a.mp3', cover: 'https://public-platform.r2.fish.audio/coverimage/x' },
    { id: V3, name: 'Olga', lang: '', sample: 'https://x.example/a" onerror="b', extra: 'dropped' },
  ] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.config.voices, [
    { id: V1, name: 'Aziz aka', lang: 'uz', default: true, sample: 'https://platform.r2.fish.audio/task/s1.mp3', cover: '' },
    { id: V2, name: 'Anna', lang: 'en', default: false, sample: '', cover: 'https://public-platform.r2.fish.audio/coverimage/x' },
    { id: V3, name: 'Olga', lang: '', default: false, sample: '', cover: '' },
  ]);
  assert.deepEqual(JSON.parse(db.getSetting('tts_voices')), r.body.config.voices, 'stored as shown');
  assert.equal(core.tts.voiceOf(null).id, V1, 'customers without a choice get the default voice');
  // move the default to another voice + reorder
  r = await A('/tts/voices', { voices: [{ ...r.body.config.voices[2], default: true }, { ...r.body.config.voices[0], default: false }, r.body.config.voices[1]] });
  assert.equal(r.status, 200); assert.deepEqual(r.body.config.voices.map((v) => [v.id, v.default]), [[V3, true], [V1, false], [V2, false]]);
  assert.equal(core.tts.voiceOf(null).id, V3);
  await A('/tts/settings', { on: true });
  assert.equal((await A('/tts')).body.enabled, true, 'on + key + a voice -> open to customers');
  r = await A('/tts/voices', { voices: [] });
  assert.equal(r.status, 200); assert.deepEqual(r.body.config.voices, []); assert.equal(r.body.enabled, false, 'emptying the list closes it again');
  await A('/tts/voices', { voices: [{ id: V1, name: 'Aziz', lang: 'uz', default: true }, { id: V2, name: 'Anna', lang: 'en' }] });
  ok('POST /tts/voices: id / name / lang / duplicates / one default / max 30 validated; safe links only; order + default persisted');
}

// ---------- library search ----------
{
  let r = await A('/tts/search?q=%20uzbek%20&language=uz&page=2');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 41);
  assert.deepEqual(r.body.items[0], { id: V1, title: 'Uzbek Narrator', description: 'calm male voice', languages: ['uz', 'ru'], tags: ['male', 'calm'],
    cover: 'https://public-platform.r2.fish.audio/coverimage/abc', sample: 'https://platform.r2.fish.audio/task/s1.mp3', likes: 12, uses: 3400 });
  assert.deepEqual(r.body.items[1], { id: V2, title: 'Anna', description: '', languages: ['en'], tags: [], cover: 'https://cdn.example/x.png', sample: '', likes: 5, uses: 0 });
  let q = fish.models.at(-1);
  assert.equal(q.title, 'uzbek'); assert.equal(q.language, 'uz'); assert.equal(q.page_number, '2'); assert.equal(q.self, undefined); assert.equal(q.sort_by, 'score');
  r = await A('/tts/search?self=1&language=uz');
  assert.equal(r.status, 200);
  q = fish.models.at(-1);
  assert.equal(q.self, 'true'); assert.equal(q.sort_by, 'created_at'); assert.equal(q.page_number, '1'); assert.equal(q.title, undefined);
  await A('/tts/search?language=xx&page=-4');
  q = fish.models.at(-1);
  assert.equal(q.language, undefined, 'unknown language filter is ignored'); assert.equal(q.page_number, '1');
  fish.searchFail = true;
  r = await A('/tts/search?q=a');
  assert.equal(r.status, 502); assert.match(r.body.error, /Fish Audio/);
  fish.searchFail = false;
  ok('GET /tts/search: own voices (self=1) / library with language filter, fields mapped, 502 with a message when Fish Audio fails');
}

// ---------- listen button ----------
{
  fish.tts.length = 0;
  let r = await A('/tts/test', { voice: V1, text: 'Assalomu alaykum', speed: 1.15 });
  assert.equal(r.status, 200);
  assert.equal(r.type, 'audio/mpeg'); assert.ok(Buffer.isBuffer(r.body)); assert.equal(r.body.length, 4000);
  assert.equal(r.headers.get('x-tts-model'), 's3-pro');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual([fish.tts[0].reference_id, fish.tts[0].text, fish.tts[0].prosody.speed], [V1, 'Assalomu alaykum', 1.15]);
  r = await A('/tts/test', { voice: V2, text: '', speed: 9 });
  assert.equal(r.status, 200); assert.equal(fish.tts[1].text, 'Salom! Bu ovoz namunasi.', 'empty text -> the default sample sentence'); assert.equal(fish.tts[1].prosody.speed, 1, 'unknown speed -> 1');
  r = await A('/tts/test', { voice: 'bad id!', text: 'x' });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'voice');
  r = await A('/tts/test', { voice: V1, text: 'я'.repeat(301) });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'text');
  const before = await db.ttsStats(30);
  assert.equal(before.ok + before.failed, 0, 'listening is not a customer job and is not billed');
  // one at a time
  fish.delay = 150;
  const [a, b] = await Promise.all([A('/tts/test', { voice: V1, text: 'bir' }), (async () => { await sleep(30); return A('/tts/test', { voice: V1, text: 'ikki' }); })()]);
  fish.delay = 0;
  assert.deepEqual([a.status, b.status].sort(), [200, 429]); assert.match((a.status === 429 ? a : b).body.error, /kuting/);
  assert.equal((await A('/tts/test', { voice: V1, text: 'uch' })).status, 200, 'free again afterwards');
  fish.fail = 400;
  r = await A('/tts/test', { voice: V1, text: 'x' });
  assert.equal(r.status, 502); assert.match(r.body.error, /topmadi/);
  fish.fail = 500;
  r = await A('/tts/test', { voice: V1, text: 'x' });
  assert.equal(r.status, 502); assert.match(r.body.error, /Fish Audio/);
  fish.fail = 0;
  assert.equal((await A('/tts/test', { voice: V1, text: 'yana' })).status, 200, 'the lock is released after a failure');
  ok('POST /tts/test: audio/mpeg bytes, default text / speed, input checks, one at a time (429), Fish errors -> 502, never billed');
}

// ---------- statistics ----------
{
  const U = 7001;
  await db.touchUser({ id: U, first_name: 'Dilnoza', username: 'dili', language_code: 'uz' });
  let g = await core.tts.generate(U, { text: 'Salom dunyo', source: 'bot' });
  assert.ok(g.ok, JSON.stringify(g));
  fish.fail = 500;
  g = await core.tts.generate(U, { text: 'Xato bo\'ladi', source: 'app' });
  assert.equal(g.error, 'failed');
  fish.fail = 0;
  const r = await A('/tts?days=1');
  const s = r.body.stats;
  assert.deepEqual([s.days, s.ok, s.failed, s.chars, s.users, s.revenue], [1, 1, 1, 11, 1, 0]);
  assert.equal(s.bytes, Buffer.byteLength('Salom dunyo'));
  assert.equal(s.recent.length, 2);
  const [last, first] = s.recent;
  assert.equal(last.status, 'failed'); assert.equal(last.source, 'app'); assert.ok(last.error);
  assert.equal(first.status, 'ok'); assert.equal(first.text, 'Salom dunyo'); assert.equal(Number(first.user_id), U); assert.equal(first.first_name, 'Dilnoza'); assert.equal(first.voice_name, 'Anna', 'no saved choice -> the owner\'s default voice language (English) when one exists, not the "Asosiy" Uzbek voice');
  assert.equal((await db.getTtsPrefs(U))?.tts_vlang ?? null, null, 'generating does not save a language for the customer');
  assert.equal(typeof Number(first.created_at), 'number'); assert.ok(Number(first.created_at) > 1.7e9, 'epoch seconds');
  // generation time: done - created in whole seconds (a running job: seconds so far)
  assert.ok(Number.isInteger(first.took) && first.took >= 0 && first.took < 60, `took ${first.took}`); assert.ok(Number.isInteger(last.took));
  await conn.query(`UPDATE tts_jobs SET created_at = done_at - interval '134 seconds' WHERE id = $1`, [first.id]);
  assert.equal((await A('/tts?days=1')).body.stats.recent.find((x) => x.id === first.id).took, 134);
  const ajs = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.match(ajs, /<th class="num">Davomiylik<\/th>/); assert.match(ajs, /\$\{ttTook\(r\)\}/);
  assert.ok(ajs.includes('const ttSecs = (n) =>'));
  ok('stats: generations / failures / characters / bytes / users + recent jobs with customer, text, voice, status, time, generation seconds');
}

// ---------- no FISH_API_KEY on the server ----------
{
  const x = await boot({ ...ENV, FISH_API_KEY: '' });
  let r = await x.A('/tts');
  assert.equal(r.body.keySet, false);
  r = await x.A('/tts/settings', { on: true });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'on'); assert.match(r.body.error, /FISH_API_KEY/);
  assert.equal(x.db.getSetting('tts_on'), null);
  r = await x.A('/tts/settings', { on: false, price: 500 });
  assert.equal(r.status, 200, 'switching off and other settings still work without the key');
  r = await x.A('/tts/search?q=a');
  assert.equal(r.status, 400); assert.match(r.body.error, /FISH_API_KEY/);
  r = await x.A('/tts/test', { voice: V1, text: 'a' });
  assert.equal(r.status, 400); assert.match(r.body.error, /FISH_API_KEY/);
  x.server.close();
  ok('without FISH_API_KEY: cannot switch on, search or listen - with a message that says what to set');
}

// ---------- the page is wired into the panel ----------
{
  const html = fs.readFileSync(path.join(root, 'admin', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.match(html, /<button data-v="tts">.*Ovoz<\/span>/);
  for (const ic of ['mic', 'volume', 'up', 'down', 'stop', 'play', 'trash', 'plus', 'search', 'check', 'alert', 'x', 'spark']) assert.ok(html.includes(`<symbol id="i-${ic}"`), `icon ${ic}`);
  assert.match(js, /tts: \['Ovoz', /, 'page title');
  assert.match(js, /tts: ttsPage[,\s}]/, 'page registered in show()');
  assert.ok(!/onerror=|onclick=|onload=/.test(js), 'no inline handlers (blocked by the CSP)');
  const page = js.slice(js.indexOf('async function ttsPage('), js.indexOf('// ---------- referral program'));
  assert.ok(page.length > 1000);
  // plain-text sinks (confirmDlg sets textContent, toast() escapes) are fine; everything that becomes HTML must go through esc()
  for (const line of page.split('\n').filter((l) => !/confirmDlg\(|qo'shildi`\)/.test(l))) {
    for (const m of line.matchAll(/\$\{(r|v|m)\.(text|name|title|description|error|voice_name|id|sample|cover)\}/g)) assert.fail(`unescaped ${m[0]} in the Ovoz page`);
  }
  ok('admin UI: "Ovoz" in the sidebar, title, show() map, icons present, no inline handlers, customer / Fish texts escaped');
}

// ---------- one job in full: the "xato" tag opens the provider's error, explained ----------
{
  await db.touchUser({ id: 8201, first_name: 'Murod', username: 'murod', language_code: 'uz' });
  const { tashkentDayStart } = await import('../src/tts.mjs');
  const r0 = await db.ttsReserve(8201, { text: 'Bu eshik qishloqlar jannatiga olib boradi', chars: 41, voiceId: 'v-x', voiceName: 'Announcer', format: 'mp3', source: 'app', freeDaily: 1000, price: 0, dayStart: tashkentDayStart() });
  await db.ttsFail(r0.job.id, 'The operation was aborted due to timeout');
  let r = await A(`/tts/jobs/${r0.job.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.job.status, 'failed'); assert.equal(r.body.job.error, 'The operation was aborted due to timeout');
  assert.equal(r.body.job.text, 'Bu eshik qishloqlar jannatiga olib boradi'); assert.equal(r.body.job.name, 'Murod'); assert.equal(r.body.job.voice, 'Announcer'); assert.equal(r.body.job.source, 'app');
  assert.equal((await A('/tts/jobs/999999999')).status, 404);
  assert.equal((await fetch(url + `/telegram-plugin/api/tts/jobs/${r0.job.id}`)).status, 401, 'admins only');
  const js = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.match(js, /data-ttjob="\$\{Number\(r\.id\)\}"/); assert.match(js, /async function ttJobDialog\(id\)/);
  const dlg = js.slice(js.indexOf('function ttExplain('), js.indexOf('// ---------- analytics: text -> voice'));
  assert.ok(/\$\{esc\(j\.error\)\}/.test(dlg) && /\$\{esc\(j\.text\)\}/.test(dlg), 'raw error and text escaped');
  assert.ok(!/\$\{j\.(error|text|name|voice|username)\}/.test(dlg), 'nothing unescaped');
  ok('GET /tts/jobs/:id: the whole job + raw error for the "xato" dialog (admins only, 404 unknown)');
}

// ---------- voice samples made here: by Fish from a text, uploaded as a file, removed; served publicly ----------
{
  const V1 = 'a1112222b3334444c5556666d7778888', V2 = '99990000aaaabbbbccccddddeeeeffff';
  let r = await A('/tts/voices', { voices: [{ id: V1, name: 'Uz yangi 1', lang: 'uz', default: true }, { id: V2, name: 'Uz yangi 2', lang: 'uz' }] });
  assert.equal(r.status, 200);
  // Fish reads the text in this voice -> stored -> the voice gets a public https sample link
  const n0 = fish.tts.length;
  r = await A(`/tts/voices/${V1}/sample`, { text: "[happy] Assalomu alaykum! Men sizning yangi ovozingizman." });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(fish.tts.length, n0 + 1); assert.equal(fish.tts.at(-1).reference_id, V1); assert.match(fish.tts.at(-1).text, /Assalomu alaykum/);
  let v1 = r.body.config.voices.find((v) => v.id === V1);
  assert.match(v1.sample, new RegExp(`^https://shop\\.example\\.test/tts-sample/${V1}\\.mp3\\?v=\\d+$`));
  const path1 = new URL(v1.sample).pathname + new URL(v1.sample).search;
  let g = await fetch(url + path1);
  assert.equal(g.status, 200); assert.equal(g.headers.get('content-type'), 'audio/mpeg'); assert.equal((await g.arrayBuffer()).byteLength, 4000);
  g = await fetch(url + path1, { headers: { range: 'bytes=0-99' } });
  assert.equal(g.status, 206); assert.equal(g.headers.get('content-range'), 'bytes 0-99/4000'); await g.arrayBuffer();
  // validation
  assert.equal((await A(`/tts/voices/${V1}/sample`, { text: '' })).status, 400);
  assert.equal((await A(`/tts/voices/${V1}/sample`, { text: 'x'.repeat(301) })).status, 400);
  assert.equal((await A('/tts/voices/zzzzzzzzzzzzzzzz/sample', { text: 'salom' })).status, 404, 'only voices in the list');
  // an uploaded WAV replaces it (new link, the old file is gone)
  const wav = Buffer.alloc(44 + 8000); wav.write('RIFF', 0, 'latin1'); wav.write('WAVE', 8, 'latin1');
  const put = async (id, buf) => { const x = await fetch(url + `/telegram-plugin/api/tts/voices/${id}/sample`, { method: 'PUT', headers: { cookie, 'x-admin': '1' }, body: buf }); return { status: x.status, body: await x.json().catch(() => null) }; };
  r = await put(V1, wav);
  assert.equal(r.status, 200); v1 = (await A('/tts')).body.config.voices.find((v) => v.id === V1);
  assert.match(v1.sample, /\/tts-sample\/a1112222b3334444c5556666d7778888\.wav\?v=/);
  assert.equal((await fetch(url + path1)).status, 404, 'the old link no longer serves');
  g = await fetch(url + new URL(v1.sample).pathname); assert.equal(g.headers.get('content-type'), 'audio/wav'); await g.arrayBuffer();
  assert.equal((await put(V2, Buffer.from('not audio at all, just text....'))).status, 400, 'not audio -> refused');
  assert.equal((await fetch(url + `/telegram-plugin/api/tts/voices/${V2}/sample`, { method: 'PUT', headers: { cookie }, body: wav })).status, 403, 'csrf header needed');
  // MP3 upload for the second voice, then removing that voice removes its sample too
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(600, 1)]);
  assert.equal((await put(V2, mp3)).status, 200);
  const s2 = JSON.parse(db.getSetting('tts_samples'))[V2]; assert.equal(s2.ext, 'mp3');
  // the Mini App plays the same stored file under the voice's alias (the provider's voice id is not in the address)
  { const { voiceAlias } = await import('../src/mcp.mjs');
    const own = Buffer.from(await (await fetch(url + `/tts-sample/${V2}.mp3`)).arrayBuffer());
    const viaAlias = await fetch(url + `/tts-vs/${voiceAlias(V2)}`); assert.equal(viaAlias.status, 200);
    assert.ok(Buffer.from(await viaAlias.arrayBuffer()).equals(own), 'alias route = the stored sample'); }
  r = await A('/tts/voices', { voices: [{ id: V1, name: 'Uz yangi 1', lang: 'uz', default: true, sample: v1.sample }] });
  assert.equal(r.status, 200); assert.equal(JSON.parse(db.getSetting('tts_samples'))[V2], undefined, 'removed voice -> sample dropped');
  assert.equal((await fetch(url + `/tts-sample/${V2}.mp3`)).status, 404);
  // moved to another host: samples / logos saved with the OLD address (e.g. Render) point at this server's address; foreign links stay
  { const saved = db.getSetting('tts_voices');
    await db.setSetting('tts_voices', JSON.stringify([{ id: V1, name: 'Old', lang: 'uz', sample: `https://old-app.onrender.com/tts-sample/${V1}.mp3?v=3`, cover: `https://old-app.onrender.com/tts-cover/${V1}.webp?v=2` }, { id: V2, name: 'Fish', lang: 'en', sample: 'https://platform.r2.fish.audio/task/x.mp3' }]));
    const [o, f] = core.tts.voices();
    assert.equal(o.sample, `https://shop.example.test/tts-sample/${V1}.mp3?v=3`, 'sample: the current address'); assert.equal(o.cover, `https://shop.example.test/tts-cover/${V1}.webp?v=2`);
    assert.equal(f.sample, 'https://platform.r2.fish.audio/task/x.mp3', 'a foreign link is left alone');
    await db.setSetting('tts_voices', saved); }
  // clear
  r = await A(`/tts/voices/${V1}/sample/clear`, {});
  assert.equal(r.status, 200); assert.equal(r.body.config.voices.find((v) => v.id === V1).sample, '');
  assert.equal((await fetch(url + new URL(v1.sample).pathname)).status, 404);
  assert.equal((await fetch(url + `/telegram-plugin/api/tts/voices/${V1}/sample`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin': '1' }, body: '{}' })).status, 401, 'admins only');
  const js = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.match(js, /data-vsample="\$\{i\}"/); assert.match(js, /function ttSampleDialog\(v, redraw\)/); assert.match(js, /TT_SAMPLE_TXT = \{/);
}
ok('voice samples: made by Fish from a text / uploaded (MP3, M4A, OGG, WAV), public https link with ranges, replaced / cleared / dropped with the voice; admins only');

// ---------- voice logos (covers) uploaded here: JPG / PNG / WEBP checked by bytes, 10 MB, served publicly, replaced / cleared / dropped ----------
{
  const V1 = 'c0c0c0c0d1d1d1d1e2e2e2e2f3f3f3f3', V2 = 'logo-voice-0002';
  let r = await A('/tts/voices', { voices: [{ id: V1, name: 'Logo 1', lang: 'uz', default: true }, { id: V2, name: 'Logo 2', lang: 'en', cover: 'https://public-platform.r2.fish.audio/coverimage/y' }] });
  assert.equal(r.status, 200);
  const put = async (id, buf, h = { 'x-admin': '1' }) => { const x = await fetch(url + `/telegram-plugin/api/tts/voices/${id}/cover?days=30`, { method: 'PUT', headers: { cookie, ...h }, body: buf }); return { status: x.status, body: await x.json().catch(() => null) }; };
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 2)]);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(2000, 3)]);
  const webp = Buffer.alloc(1500, 4); webp.write('RIFF', 0, 'latin1'); webp.write('WEBP', 8, 'latin1');
  const coverOf = async (id) => (await A('/tts')).body.config.voices.find((v) => v.id === id).cover;
  // JPG -> public https link on this server, served with the image type
  r = await put(V1, jpg);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.stats.days, 30, 'answers with the overview like the sample routes');
  let c1 = r.body.config.voices.find((v) => v.id === V1).cover;
  assert.match(c1, new RegExp(`^https://shop\\.example\\.test/tts-cover/${V1}\\.jpg\\?v=\\d+$`));
  assert.equal(core.tts.voices().find((v) => v.id === V1).cover, c1, 'customers see the same link');
  let g = await fetch(url + new URL(c1).pathname + new URL(c1).search);
  assert.equal(g.status, 200); assert.equal(g.headers.get('content-type'), 'image/jpeg'); assert.equal(g.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(Buffer.from(await g.arrayBuffer()).equals(jpg), true, 'the uploaded bytes');
  const k1 = JSON.parse(db.getSetting('tts_covers'))[V1].key;
  assert.equal(await core.storage.getBuffer(k1).then(() => true, () => false), true, 'stored');
  // PNG replaces it: new link, old link 404, old file removed
  r = await put(V1, png);
  assert.equal(r.status, 200); const c2 = await coverOf(V1);
  assert.match(c2, /\/tts-cover\/c0c0c0c0d1d1d1d1e2e2e2e2f3f3f3f3\.png\?v=/);
  assert.equal((await fetch(url + new URL(c1).pathname)).status, 404, 'the old link no longer serves');
  assert.equal(await core.storage.getBuffer(k1).then((b) => Boolean(b), () => false), false, 'the old file is removed');
  g = await fetch(url + new URL(c2).pathname); assert.equal(g.headers.get('content-type'), 'image/png'); await g.arrayBuffer();
  // WEBP on the second voice replaces Fish's picture
  r = await put(V2, webp);
  assert.equal(r.status, 200); const c3 = await coverOf(V2);
  assert.match(c3, /\/tts-cover\/logo-voice-0002\.webp\?v=/);
  g = await fetch(url + new URL(c3).pathname); assert.equal(g.headers.get('content-type'), 'image/webp'); await g.arrayBuffer();
  // refused: not an image by its bytes (an SVG / HTML / audio renamed), too big, unknown voice, empty body
  for (const bad of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'), Buffer.from('<html><script>x</script></html>'), Buffer.concat([Buffer.from('ID3'), Buffer.alloc(600)])]) {
    r = await put(V1, bad); assert.equal(r.status, 400, 'not jpg/png/webp -> 400'); assert.match(r.body.error, /JPG, PNG yoki WEBP/);
  }
  r = await put(V1, Buffer.concat([jpg, Buffer.alloc(10 * 1048576)]));
  assert.equal(r.status, 413, 'over 10 MB -> 413');
  assert.equal(await coverOf(V1), c2, 'refused uploads change nothing');
  assert.equal((await put('zzzzzzzzzzzzzzzz', jpg)).status, 404, 'only voices in the list');
  // admins only + csrf
  assert.equal((await put(V1, jpg, {})).status, 403, 'csrf header needed');
  assert.equal((await fetch(url + `/telegram-plugin/api/tts/voices/${V1}/cover`, { method: 'PUT', headers: { 'x-admin': '1' }, body: jpg })).status, 401, 'no session -> 401');
  assert.equal((await fetch(url + `/telegram-plugin/api/tts/voices/${V1}/cover/clear`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin': '1' }, body: '{}' })).status, 401);
  assert.equal((await fetch(url + `/telegram-plugin/api/tts/voices/${V1}/cover/clear`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })).status, 403);
  assert.equal(await coverOf(V1), c2, 'still there');
  // the voice list saved again from the panel keeps the uploaded link (it is plain https)
  r = await A('/tts/voices', { voices: (await A('/tts')).body.config.voices.map((v) => ({ ...v, name: v.name + '!' })) });
  assert.equal(r.status, 200); assert.equal(r.body.config.voices.find((v) => v.id === V1).cover, c2);
  // removing the second voice drops its logo
  const k3 = JSON.parse(db.getSetting('tts_covers'))[V2].key;
  r = await A('/tts/voices', { voices: r.body.config.voices.filter((v) => v.id === V1) });
  assert.equal(r.status, 200); assert.equal(JSON.parse(db.getSetting('tts_covers'))[V2], undefined, 'removed voice -> logo dropped');
  assert.equal((await fetch(url + `/tts-cover/${V2}.webp`)).status, 404);
  assert.equal(await core.storage.getBuffer(k3).then((b) => Boolean(b), () => false), false, 'its file is removed');
  // clear
  r = await A(`/tts/voices/${V1}/cover/clear`, {});
  assert.equal(r.status, 200); assert.equal(r.body.config.voices.find((v) => v.id === V1).cover, '');
  assert.equal(JSON.parse(db.getSetting('tts_covers'))[V1], undefined);
  assert.equal((await fetch(url + new URL(c2).pathname)).status, 404);
  assert.equal((await fetch(url + `/tts-cover/${V1}.png`, { method: 'HEAD' })).status, 404);
  // the panel: logo in the add-by-ID form + every card's cover opens the logo dialog
  const js = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.match(js, /function ttCoverDialog\(v, redraw\)/); assert.match(js, /data-vcover="\$\{i\}"/);
  assert.match(js, /\/tts\/voices\/\$\{encodeURIComponent\(v\.id\)\}\/cover`/); assert.match(js, /\/tts\/voices\/\$\{encodeURIComponent\(v\.id\)\}\/cover\/clear/);
  const byid = js.slice(js.indexOf('<form class="tt-byid" id="ttById">'), js.indexOf('</form>', js.indexOf('<form class="tt-byid" id="ttById">')));
  assert.match(byid, /type="file" name="logo"[^>]*accept="image\/jpeg,image\/png,image\/webp/);
  // big photos are cropped + scaled to a 512 px square in the browser before every upload (dialog and add-by-ID form share ttCoverPut)
  assert.match(js, /async function ttCoverShrink\(file, side = 512\)/); assert.match(js, /await ttCoverShrink\(file\)/);
  assert.match(js, /src="\$\{esc\(ttCoverSrc\(v\.cover\)\)\}"/, 'the panel shows an uploaded logo by its path');
}
ok('voice logos: JPG / PNG / WEBP by bytes (10 MB), public /tts-cover link with the image type, replaced (old file gone) / cleared / dropped with the voice; admins only + csrf; panel wired');

// ---------- Analitika: the "🎙 Ovoz generatsiya" card ----------
{
  const ids = [8101, 8102, 8103];
  for (const id of ids) await db.touchUser({ id, first_name: 'A' + id, username: 'a' + id, language_code: 'uz' });
  const { tashkentDayStart } = await import('../src/tts.mjs');
  const mk = async (uid, source, format, voiceName, speed = 1, fail = false) => {
    const r = await db.ttsReserve(uid, { text: 'salom dunyo', chars: 11, voiceId: 'v-' + voiceName, voiceName, speed, format, source, freeDaily: 1000, price: 0, dayStart: tashkentDayStart() });
    return fail ? db.ttsFail(r.job.id, 'x') : db.ttsDone(r.job.id, { sizeBytes: 24000, duration: 1 });
  };
  await mk(8101, 'bot', 'mp3', 'Uz 2'); await mk(8101, 'bot', 'wav', 'Uz 2', 1.15); await mk(8102, 'app', 'mp3', 'Uzbel'); await mk(8103, 'bot', 'mp3', 'Uz 2', 1, true);
  // Mini App: session s1 opens the tab, picks a voice, listens to a sample, generates twice, listens, downloads; s2 only opens the tab
  await db.trackApp(8102, 's1', [['view', 'voice'], ['tts_voice', 'v-uzbel'], ['tts_play', 's'], ['tts_gen', '30'], ['tts_gen', '31'], ['tts_play', 'j'], ['tts_dl', '']].map(([nn, t]) => ({ n: nn, t, ago: 0 })));
  await db.trackApp(8103, 's2', [{ n: 'view', t: 'voice', ago: 0 }]);
  await db.trackBot(8101, 'tts', '11'); await db.trackBot(8101, 'tts', '11'); await db.trackBot(8103, 'tts', '11');
  await db.trackBot(8101, 'btn', 'tra'); await db.trackBot(8101, 'btn', 'trf'); await db.trackBot(8103, 'cmd', 'voice'); await db.trackBot(8103, 'btn', 'pf');
  const r = await A('/analytics?days=7');
  assert.equal(r.status, 200);
  const t = r.body.tts;
  assert.ok(t.ok >= 3 && t.failed >= 1, 'generated / failed jobs counted');
  assert.equal(t.source.bot - t.source.app >= 1, true); assert.ok(t.format.wav >= 1 && t.format.mp3 >= 2);
  assert.ok(t.voices.some((v) => v.name === 'Uz 2' && v.n >= 2), 'voices ranked by generations');
  assert.ok(t.speeds.some((x) => x.speed === 1.15));
  assert.deepEqual({ opened: t.app.opened, sample: t.app.sample, picked: t.app.picked, gen: t.app.gen, genTaps: t.app.genTaps, played: t.app.played, dl: t.app.dl },
    { opened: 2, sample: 1, picked: 1, gen: 1, genTaps: 2, played: 1, dl: 1 }, 'Mini App steps per session');
  assert.equal(t.bot.texts, 3); assert.equal(t.bot.users, 2);
  const btn = Object.fromEntries(t.bot.buttons.map((b) => [b.target, b.n]));
  assert.equal(btn.tra, 1); assert.equal(btn.trf, 1); assert.equal(btn.voice, 1); assert.equal(btn.pf, undefined, 'only the voice buttons');
  assert.ok(t.daily.length >= 1);
  assert.ok(!r.body.actions.some((x) => /^tts_/.test(x.name)), 'tts_* events live in the voice card, not in the generic actions list');
  assert.equal(typeof t.voiceNames, 'object');
  // the page: card + readable names instead of raw codes
  const js = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.match(js, /function ttsAnCard\(tt, S\)/); assert.match(js, /\$\{ttsAnCard\(d\.tts, S\)\}/);
  assert.match(js, /voice: '🎙 Ovoz generatsiya'/); assert.match(js, /case 'tts_gen': return/); assert.match(js, /tra: '🔁 Qayta generatsiya'/);
  const card = js.slice(js.indexOf('function ttsAnCard('), js.indexOf('// ---------- payments history'));
  assert.ok(!/\$\{v\.name\}|\$\{b\.target\}/.test(card), 'voice names / codes escaped');
  ok('Analitika: voice card data (generations, sources, formats, voices, speeds, Mini App steps, bot texts + buttons) and readable labels');
}

server.close();
console.log(`\nALL ${n} TTS ADMIN TESTS PASSED`);
process.exit(0);
