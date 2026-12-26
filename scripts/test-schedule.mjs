// Automatic broadcasts ("Avto xabarlar"): the timing rules of src/schedule.mjs (Tashkent time, month ends, weekdays, every-N-hours, once),
// the admin API (auth, validation, CRUD, toggle, delete removes the stored file, preview, test / run), the stored attachment (uploaded once,
// then sent by Telegram file_id), the re-engagement audiences (inactive_3/7/30) and the scheduler (due -> one run even with two
// overlapping passes or two server instances, busy -> postponed, more than an hour late -> skipped, once -> off). Usage: node scripts/test-schedule.mjs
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
import { validateSchedule, nextRun, nextRuns, latestSlot, TZ_OFFSET_MS } from '../src/schedule.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
// Tashkent wall clock -> epoch ms (UTC+5)
const T = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - 5 * HOUR;
const S = (raw) => { const v = validateSchedule(raw); assert.ok(v.schedule, `valid: ${JSON.stringify(raw)} -> ${v.error}`); return v.schedule; };

// ======================= pure timing rules =======================
{
  assert.equal(TZ_OFFSET_MS, 5 * HOUR);
  // daily, strictly after
  const d930 = S({ kind: 'daily', time: '9:30' });
  assert.deepEqual(d930, { kind: 'daily', time: '09:30' }, 'normalised, zero-padded');
  assert.equal(nextRun(d930, T(2026, 1, 15, 9, 29)), T(2026, 1, 15, 9, 30));
  assert.equal(nextRun(d930, T(2026, 1, 15, 9, 30)), T(2026, 1, 16, 9, 30), 'exactly at the moment -> the next day (strictly after)');
  assert.equal(nextRun(d930, T(2026, 12, 31, 10)), T(2027, 1, 1, 9, 30), 'over the year end');
  // Tashkent midnight edges: 19:00 UTC is already the next Tashkent day
  const d0 = S({ kind: 'daily', time: '00:00' });
  assert.equal(nextRun(d0, T(2026, 1, 15, 23, 59)), T(2026, 1, 16, 0, 0));
  assert.equal(T(2026, 1, 16, 0, 0), Date.UTC(2026, 0, 15, 19, 0), 'Tashkent 00:00 = 19:00 UTC the day before');
  assert.equal(nextRun(S({ kind: 'daily', time: '00:30' }), Date.UTC(2026, 0, 15, 20, 0)), T(2026, 1, 17, 0, 30), '20:00 UTC = 01:00 Tashkent on the 16th: 00:30 of the 16th has passed');
  assert.equal(nextRun(S({ kind: 'daily', time: '23:59' }), Date.UTC(2026, 0, 15, 18, 58)), T(2026, 1, 15, 23, 59));
  ok('daily: strictly after, year end, Tashkent midnight edges (UTC+5)');

  // every N hours, aligned to Tashkent midnight
  const h5 = S({ kind: 'hourly', every: 5, minute: 15 });
  assert.deepEqual(h5, { kind: 'hourly', every: 5, minute: 15 });
  assert.equal(nextRun(h5, T(2026, 1, 15, 4, 16)), T(2026, 1, 15, 5, 15));
  assert.equal(nextRun(h5, T(2026, 1, 15, 21, 0)), T(2026, 1, 16, 0, 15), 'after 20:15 the next slot is 00:15 (a new day starts again at midnight)');
  assert.deepEqual(nextRuns(h5, T(2026, 1, 15, 0, 0), 6), [0, 5, 10, 15, 20].map((h) => T(2026, 1, 15, h, 15)).concat([T(2026, 1, 16, 0, 15)]));
  assert.equal(nextRun(S({ kind: 'hourly', every: 1, minute: 0 }), T(2026, 1, 15, 10, 0)), T(2026, 1, 15, 11, 0));
  assert.equal(nextRun(S({ kind: 'hourly', every: '1', minute: '0' }), T(2026, 1, 15, 10, 0, 0) + 1), T(2026, 1, 15, 11, 0), 'digit strings accepted');
  assert.equal(nextRun(S({ kind: 'hourly', every: 24, minute: 0 }), T(2026, 1, 15, 0, 1)), T(2026, 1, 16, 0, 0), 'every 24 h = daily at 00:mm');
  assert.equal(S({ kind: 'hourly', every: 3 }).minute, 0, 'minute defaults to 0');
  assert.deepEqual(nextRuns(S({ kind: 'hourly', every: 8, minute: 0 }), T(2026, 1, 15, 23, 0), 3), [T(2026, 1, 16, 0), T(2026, 1, 16, 8), T(2026, 1, 16, 16)]);
  ok('hourly: every N hours aligned to Tashkent midnight (0, N, 2N ...), minute, wrap to the next day');

  // weekdays (1 = Monday). 2026-01-15 is a Thursday.
  assert.equal(new Date(Date.UTC(2026, 0, 15)).getUTCDay(), 4);
  const monWed = S({ kind: 'weekly', days: [3, 1, 3], time: '10:00' });
  assert.deepEqual(monWed.days, [1, 3], 'deduplicated + sorted');
  assert.equal(nextRun(monWed, T(2026, 1, 15, 12)), T(2026, 1, 19, 10), 'Thu -> Mon');
  assert.equal(nextRun(monWed, T(2026, 1, 19, 10)), T(2026, 1, 21, 10), 'Mon 10:00 exactly -> Wed');
  const thu = S({ kind: 'weekly', days: [4], time: '10:00' });
  assert.equal(nextRun(thu, T(2026, 1, 15, 9)), T(2026, 1, 15, 10), 'same day, later');
  assert.equal(nextRun(thu, T(2026, 1, 15, 12)), T(2026, 1, 22, 10), 'same weekday, a week later');
  assert.equal(nextRun(S({ kind: 'weekly', days: [7], time: '08:00' }), T(2026, 1, 15)), T(2026, 1, 18, 8), '7 = Sunday');
  // Monday 00:10 Tashkent is still Sunday in UTC: the weekday is Tashkent's
  assert.equal(nextRun(S({ kind: 'weekly', days: [1], time: '00:10' }), T(2026, 1, 19, 0, 0)), T(2026, 1, 19, 0, 10));
  assert.deepEqual(nextRuns(S({ kind: 'weekly', days: [1, 2, 3, 4, 5, 6, 7], time: '07:00' }), T(2026, 1, 15, 8), 3), [16, 17, 18].map((d) => T(2026, 1, d, 7)), 'every day of the week = daily');
  ok('weekly: weekday sets, same-day / next-week, Sunday = 7, the weekday is Tashkent\'s');

  // monthly: short months use their last day
  const m31 = S({ kind: 'monthly', monthday: 31, time: '08:00' });
  assert.equal(nextRun(m31, T(2026, 1, 31, 9)), T(2026, 2, 28, 8), '31 -> 28 February 2026');
  assert.equal(nextRun(m31, T(2028, 1, 31, 9)), T(2028, 2, 29, 8), '31 -> 29 February 2028 (leap year)');
  assert.equal(nextRun(m31, T(2026, 2, 28, 8)), T(2026, 3, 31, 8));
  assert.deepEqual(nextRuns(m31, T(2026, 1, 1), 5), [T(2026, 1, 31, 8), T(2026, 2, 28, 8), T(2026, 3, 31, 8), T(2026, 4, 30, 8), T(2026, 5, 31, 8)]);
  assert.equal(nextRun(S({ kind: 'monthly', monthday: 30, time: '10:00' }), T(2026, 1, 30, 10)), T(2026, 2, 28, 10));
  assert.equal(nextRun(S({ kind: 'monthly', monthday: 15, time: '10:00' }), T(2026, 12, 20)), T(2027, 1, 15, 10), 'over the year end');
  assert.equal(nextRun(S({ kind: 'monthly', monthday: 1, time: '00:00' }), Date.UTC(2026, 0, 31, 19, 0) - 1), T(2026, 2, 1, 0, 0), 'the 1st at Tashkent midnight = 19:00 UTC on the last day');
  ok('monthly: day 31 in February (normal + leap year), 30-day months, year end, midnight of the 1st');

  // once
  const once = S({ kind: 'once', date: '2026-03-08', time: '9:05' });
  assert.deepEqual(once, { kind: 'once', date: '2026-03-08', time: '09:05' });
  assert.equal(nextRun(once, T(2026, 3, 8, 9, 4)), T(2026, 3, 8, 9, 5));
  assert.equal(nextRun(once, T(2026, 3, 8, 9, 5)), null, 'at the moment -> null (strictly after)');
  assert.equal(nextRun(once, T(2026, 4, 1)), null, 'in the past -> null');
  assert.deepEqual(nextRuns(once, T(2026, 1, 1), 5), [T(2026, 3, 8, 9, 5)], 'once yields one moment');
  ok('once: its moment if still ahead, else null');

  // latestSlot: a newer regular moment that already passed counts
  const h1 = S({ kind: 'hourly', every: 1, minute: 0 });
  assert.equal(latestSlot(h1, T(2026, 1, 15, 10), T(2026, 1, 15, 12, 30)), T(2026, 1, 15, 12));
  assert.equal(latestSlot(h1, T(2026, 1, 15, 10), T(2026, 1, 15, 10, 59)), T(2026, 1, 15, 10));
  assert.equal(latestSlot(once, T(2026, 3, 8, 9, 5), T(2026, 5, 1)), T(2026, 3, 8, 9, 5));

  // validation
  const bad = [
    null, [], 'daily', {}, { kind: 'yearly', time: '10:00' },
    { kind: 'daily' }, { kind: 'daily', time: '24:00' }, { kind: 'daily', time: '10:60' }, { kind: 'daily', time: '1000' }, { kind: 'daily', time: 'ab:cd' },
    { kind: 'hourly', every: 0 }, { kind: 'hourly', every: 25 }, { kind: 'hourly', every: 1.5 }, { kind: 'hourly', every: '' }, { kind: 'hourly', every: true }, { kind: 'hourly', every: 2, minute: 60 }, { kind: 'hourly', every: 2, minute: -1 }, { kind: 'hourly' },
    { kind: 'weekly', time: '10:00' }, { kind: 'weekly', days: [], time: '10:00' }, { kind: 'weekly', days: [0], time: '10:00' }, { kind: 'weekly', days: [8], time: '10:00' }, { kind: 'weekly', days: [1], time: '' }, { kind: 'weekly', days: '1,2', time: '10:00' },
    { kind: 'monthly', monthday: 0, time: '10:00' }, { kind: 'monthly', monthday: 32, time: '10:00' }, { kind: 'monthly', time: '10:00' },
    { kind: 'once', date: '2026-02-30', time: '10:00' }, { kind: 'once', date: '2026-13-01', time: '10:00' }, { kind: 'once', date: '15.01.2026', time: '10:00' }, { kind: 'once', time: '10:00' }, { kind: 'once', date: '2026-01-15' },
  ];
  for (const b of bad) { const v = validateSchedule(b); assert.ok(v.error && v.field === 'schedule', `rejected: ${JSON.stringify(b)}`); assert.equal(nextRun(b, 0), null); }
  assert.deepEqual(S({ kind: 'daily', time: '10:00', days: [1], every: 3 }), { kind: 'daily', time: '10:00' }, 'keys of other kinds are dropped');
  assert.ok(validateSchedule({ kind: 'once', date: '2020-01-01', time: '10:00' }).schedule, 'a past once is a valid schedule (it just never runs)');
  ok('validateSchedule: strict ranges and formats, normalised output; latestSlot');
}

// ======================= server =======================
const calls = []; let uploadN = 0;
const BLOCKED_TG = 102;   // blocked the bot in Telegram (each attempt fails; the HTML retry makes it two calls)
const tg = {
  token: '1:test',
  call: async (method, params = {}, files = null) => {
    calls.push({ method, params, files });
    if (method === 'getMe') return { id: 1, username: 'testbot' };
    if (params.chat_id === BLOCKED_TG) throw Object.assign(new Error('Forbidden: bot was blocked by the user'), { code: 403 });
    if (method === 'sendPhoto') return { message_id: 1, photo: [{ file_id: 'thumb' }, { file_id: files ? `PHOTO-${++uploadN}` : params.photo }] };
    if (method === 'sendDocument') return { message_id: 1, document: { file_id: files ? `DOC-${++uploadN}` : params.document } };
    return { message_id: 1 };
  },
};
const ENV = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test', NO_BOT: '1' };
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'schedule-test-stock-key-0123456789' });
const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-sched-')) });
const core = createCore({ db, tg, env: ENV, root, storage }); await core.init();
const bot = createBot({ db, tg, core, env: ENV }); await bot.init();
const admin = createAdmin({ db, core, tg, env: ENV, root });
const admin2 = createAdmin({ db, core, tg, env: ENV, root });   // a second server instance on the same database (Render deploy overlap)
const server = createHttp({ db, core, bot, env: ENV, root, admin });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
const lr = await fetch(url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: ENV.ADMIN_LOGIN, password: ENV.ADMIN_PASSWORD }) });
const cookie = lr.headers.get('set-cookie').split(';')[0];
const A = async (p, body) => {
  const r = await fetch(url + '/telegram-plugin/api' + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const PUT = async (p, buf) => { const r = await fetch(url + '/telegram-plugin/api' + p, { method: 'PUT', headers: { cookie, 'x-admin': '1' }, body: buf }); return { status: r.status, body: await r.json() }; };
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]);
const bcIdle = async () => { for (let k = 0; k < 400; k++) { if (!(await A('/broadcast')).body.running) return; await sleep(25); } throw new Error('broadcast did not finish'); };
const runsOf = async (id, want) => { for (let k = 0; k < 400; k++) { const s = await db.schedGet(id); if (s.runs >= want) return s; await sleep(25); } throw new Error(`schedule ${id} never reached ${want} runs`); };
const sentTo = (re) => [...new Set(calls.filter((c) => /^send/.test(c.method) && re.test(c.params.text || c.params.caption || '')).map((c) => c.params.chat_id))].sort((a, b) => a - b);
// how many messages one (not blocked) customer got
const countTo = (id, re) => calls.filter((c) => /^send/.test(c.method) && c.params.chat_id === id && re.test(c.params.text || c.params.caption || '')).length;

// audience: last_seen ages (users not seen for N days), languages, one blocked
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
for (const [id, lang, days, blocked] of [[101, 'uz', 0, false], [102, 'uz', 4, false], [103, 'en', 8, false], [104, 'ru', 31, false], [105, 'en', 1, false], [106, 'uz', 40, true]]) {
  await conn.query('INSERT INTO users (telegram_id, first_name, lang, last_seen, is_blocked) VALUES ($1, $2, $3, $4, $5)', [id, 'U' + id, lang, ago(days), blocked]);
}
const everyone = (await db.audienceIds('all')).sort((a, b) => a - b);

// ---------- auth ----------
{
  let r = await fetch(url + '/telegram-plugin/api/schedules');
  assert.equal(r.status, 401, 'GET without session -> 401');
  for (const p of ['/schedules', '/schedules/1', '/schedules/1/toggle', '/schedules/1/delete', '/schedules/1/run', '/schedules/1/test', '/schedules/test', '/schedules/next', '/schedules/media/clear']) {
    r = await fetch(url + '/telegram-plugin/api' + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin': '1' }, body: '{}' });
    assert.equal(r.status, 401, `${p}: no session -> 401`);
    r = await fetch(url + '/telegram-plugin/api' + p, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403, `${p}: no x-admin -> 403`);
  }
  r = await fetch(url + '/telegram-plugin/api/schedules/media?kind=photo&name=a.jpg', { method: 'PUT', headers: { 'x-admin': '1' }, body: JPG });
  assert.equal(r.status, 401);
  r = await fetch(url + '/telegram-plugin/api/schedules/media?kind=photo&name=a.jpg', { method: 'PUT', headers: { cookie }, body: JPG });
  assert.equal(r.status, 403);
  assert.equal(await db.schedCount(), 0, 'nothing created by rejected requests');
  ok('auth: 401 without the session, 403 without x-admin (every schedule route, media upload too)');
}

// ---------- inactive audiences ----------
{
  const ids = async (seg) => (await db.audienceIds(seg)).sort((a, b) => a - b);
  assert.deepEqual(await ids('inactive_3'), [102, 103, 104], 'not seen for 3+ days, blocked excluded');
  assert.deepEqual(await ids('inactive_7'), [103, 104]);
  assert.deepEqual(await ids('inactive_30'), [104]);
  assert.ok(!everyone.includes(106) && everyone.includes(101) && everyone.includes(105));
  assert.deepEqual(await ids("inactive_3'; DELETE FROM users; --"), everyone, 'unknown segment = everybody (never SQL)');
  const aud = (await A('/broadcast/audience')).body;
  assert.equal(aud.inactive_3, 3); assert.equal(aud.inactive_7, 2); assert.equal(aud.inactive_30, 1); assert.equal(aud.all, everyone.length);
  const g = await A('/schedules');
  assert.equal(g.status, 200);
  assert.deepEqual(g.body.items, []); assert.equal(g.body.max, 20); assert.equal(g.body.broadcastRunning, false);
  assert.ok(Math.abs(g.body.now - Date.now()) < 5000);
  assert.deepEqual(g.body.audience, aud, 'the same counts as the manual broadcast');
  // the manual broadcast accepts the new segments too
  calls.length = 0;
  assert.equal((await A('/broadcast', { text: 'Sizni sogindik', seg: 'inactive_7' })).status, 200);
  await bcIdle();
  assert.deepEqual(sentTo(/sogindik/), [103, 104]);
  ok('inactive_3 / 7 / 30: by last_seen, blocked excluded, parameterised; offered by GET /broadcast/audience, GET /schedules and the manual broadcast');
}

// ---------- validation ----------
const tomorrow = (() => { const t = new Date(Date.now() + TZ_OFFSET_MS + DAY); return t.toISOString().slice(0, 10); })();   // Tashkent date of tomorrow
const base = { title: 'Kunlik eslatma', text: '<b>Yangi</b> plaginlar!', seg: 'all', silent: false, enabled: true, schedule: { kind: 'daily', time: '10:00' }, media: 'none' };
{
  const bad = [
    [{ title: '' }, 'title'], [{ title: '   ' }, 'title'], [{ title: 'x'.repeat(61) }, 'title'],
    [{ text: '' }, 'text'], [{ text: 'x'.repeat(4001) }, 'text'],
    [{ seg: 'vip' }, 'seg'],
    [{ schedule: { kind: 'weekly', days: [], time: '10:00' } }, 'schedule'], [{ schedule: null }, 'schedule'], [{ schedule: { kind: 'hourly', every: 30 } }, 'schedule'],
    [{ schedule: { kind: 'once', date: '2020-01-01', time: '10:00' } }, 'schedule'],   // enabled + already past
    [{ buttons: [[{ kind: 'url', text: 'A', url: 'http://a.uz' }]] }, 'buttons'], [{ buttons: [[{ kind: 'product', text: 'P', product: 'nope' }]] }, 'buttons'],
    [{ media: 'pending' }, 'media'], [{ media: 'keep' }, 'media'], [{ media: 'bogus' }, 'media'],
  ];
  for (const [patch, field] of bad) {
    const r = await A('/schedules', { ...base, ...patch });
    assert.equal(r.status, 400, `rejected: ${JSON.stringify(patch).slice(0, 80)}`);
    assert.equal(r.body.field, field, JSON.stringify(patch).slice(0, 80)); assert.ok(r.body.error);
  }
  assert.equal(await db.schedCount(), 0);
  // a past 'once' may be saved switched off (a draft), but not switched on
  const off = await A('/schedules', { ...base, title: 'Eski', enabled: false, schedule: { kind: 'once', date: '2020-01-01', time: '10:00' } });
  assert.equal(off.status, 200); assert.equal(off.body.item.enabled, false); assert.equal(off.body.item.nextRunAt, null);
  const t = await A(`/schedules/${off.body.item.id}/toggle`, { enabled: true });
  assert.equal(t.status, 400); assert.equal(t.body.field, 'schedule');
  assert.equal((await A(`/schedules/${off.body.item.id}/delete`, {})).status, 200);
  assert.equal((await A('/schedules/999/toggle', { enabled: true })).status, 404);
  assert.equal((await A('/schedules/999', base)).status, 404);
  assert.equal((await A('/schedules/99999999999999999999/delete', {})).status, 404);
  // preview
  let r = await A('/schedules/next', { schedule: { kind: 'daily', time: '10:00' } });
  assert.equal(r.status, 200); assert.equal(r.body.next.length, 5);
  assert.ok(r.body.next[0] > Date.now() && r.body.next.every((x, i) => i === 0 || x - r.body.next[i - 1] === DAY));
  r = await A('/schedules/next', { schedule: { kind: 'once', date: tomorrow, time: '12:00' } });
  assert.equal(r.body.next.length, 1);
  r = await A('/schedules/next', { schedule: { kind: 'once', date: '2020-01-01', time: '12:00' } });
  assert.deepEqual(r.body.next, [], 'a past once has no next moment');
  r = await A('/schedules/next', { schedule: { kind: 'weekly', days: [9], time: '12:00' } });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'schedule');
  ok('validation: title / text / seg / schedule / buttons / media; past once only as switched off; /schedules/next preview');
}

// ---------- CRUD + toggle + media persisted ----------
let daily, photoSched, photoKey;
{
  const r = await A('/schedules', { ...base, buttons: [[{ kind: 'app', text: "Do'kon" }]] });
  assert.equal(r.status, 200);
  daily = r.body.item;
  assert.deepEqual(Object.keys(daily).sort(), ['buttons', 'createdAt', 'enabled', 'id', 'lastResult', 'lastRunAt', 'media', 'nextRunAt', 'runs', 'schedule', 'seg', 'silent', 'text', 'title'].sort(), 'Sched shape of the contract');
  assert.equal(daily.enabled, true); assert.equal(daily.media, null); assert.equal(daily.runs, 0); assert.equal(daily.lastRunAt, null); assert.equal(daily.lastResult, null);
  assert.equal(new Date(daily.nextRunAt + TZ_OFFSET_MS).toISOString().slice(11, 16), '10:00', 'next run at 10:00 Tashkent');
  assert.ok(daily.nextRunAt > Date.now() && daily.nextRunAt <= Date.now() + DAY);
  assert.deepEqual(daily.buttons, [[{ kind: 'app', text: "Do'kon" }]]);

  // media: bad uploads, then a pending photo
  assert.equal((await PUT('/schedules/media?kind=gif&name=a.gif', JPG)).status, 400);
  assert.equal((await PUT('/schedules/media?kind=photo&name=a.jpg', Buffer.from('not an image at all'))).status, 400);
  const up = await PUT('/schedules/media?kind=photo&name=Aksiya rasm.jpg', JPG);
  assert.equal(up.status, 200); assert.equal(up.body.kind, 'photo'); assert.equal(up.body.size, JPG.length); assert.equal(up.body.filename, 'Aksiya rasm.jpg');
  assert.equal((await A('/schedules/media/clear', {})).body.ok, true);
  assert.equal((await A('/schedules', { ...base, title: 'Rasmli', text: '', media: 'pending' })).body.field, 'media', 'cleared -> no pending attachment');
  await PUT('/schedules/media?kind=photo&name=pic.jpg', JPG);
  const p = await A('/schedules', { ...base, title: 'Rasmli', text: '', seg: 'lang_en', media: 'pending', schedule: { kind: 'weekly', days: [1, 5], time: '18:30' } });
  assert.equal(p.status, 200);
  photoSched = p.body.item;
  assert.deepEqual(photoSched.media, { kind: 'photo', filename: 'pic.jpg', size: JPG.length }, 'storage key / file_id are not exposed');
  photoKey = (await db.schedGet(photoSched.id)).media.key;
  assert.ok(photoKey.startsWith('up/') && /sched-pic\.jpg$/.test(photoKey));
  assert.deepEqual(await storage.getBuffer(photoKey), JPG, 'the attachment is persisted in object storage');
  assert.equal((await A('/schedules', { ...base, title: 'Yana', media: 'pending' })).body.field, 'media', 'the pending attachment was taken by the save');

  // edit: keep the file; text-less without the file is refused
  let e = await A(`/schedules/${photoSched.id}`, { ...base, title: 'Rasmli (tahrir)', text: '', seg: 'lang_en', media: 'keep', schedule: { kind: 'weekly', days: [1, 5], time: '18:30' } });
  assert.equal(e.status, 200); assert.equal(e.body.item.title, 'Rasmli (tahrir)'); assert.equal(e.body.item.media.filename, 'pic.jpg');
  assert.equal((await db.schedGet(photoSched.id)).media.key, photoKey, 'kept');
  e = await A(`/schedules/${photoSched.id}`, { ...base, text: '', media: 'none' });
  assert.equal(e.status, 400); assert.equal(e.body.field, 'text');
  assert.ok(await storage.head(photoKey), 'a refused edit removes nothing');

  // toggle off / on
  let t = await A(`/schedules/${daily.id}/toggle`, { enabled: false });
  assert.equal(t.status, 200); assert.equal(t.body.item.enabled, false); assert.equal(t.body.item.nextRunAt, null);
  assert.ok(!(await db.schedDue(Date.now() + 30 * DAY)).some((x) => x.id === daily.id), 'a switched-off schedule is never due');
  t = await A(`/schedules/${daily.id}/toggle`, { enabled: true });
  assert.equal(t.body.item.enabled, true); assert.equal(t.body.item.nextRunAt, daily.nextRunAt, 'enabling recomputes the next run from now');

  // replace the file of a second schedule, then drop it: the old objects are removed
  await PUT('/schedules/media?kind=document&name=price.pdf', Buffer.from('%PDF-1.4 test'));
  const d = (await A('/schedules', { ...base, title: 'Hujjat', media: 'pending' })).body.item;
  const k1 = (await db.schedGet(d.id)).media.key;
  await PUT('/schedules/media?kind=photo&name=new.jpg', JPG);
  e = await A(`/schedules/${d.id}`, { ...base, title: 'Hujjat', media: 'pending' });
  assert.equal(e.body.item.media.kind, 'photo');
  const k2 = (await db.schedGet(d.id)).media.key;
  assert.notEqual(k1, k2); assert.equal(await storage.head(k1), null, 'replaced file removed'); assert.ok(await storage.head(k2));
  e = await A(`/schedules/${d.id}`, { ...base, title: 'Hujjat', media: 'none' });
  assert.equal(e.body.item.media, null); assert.equal(await storage.head(k2), null, 'dropped file removed');
  // delete removes the stored file
  await PUT('/schedules/media?kind=photo&name=del.jpg', JPG);
  const x = (await A('/schedules', { ...base, title: "O'chiriladi", media: 'pending' })).body.item;
  const kx = (await db.schedGet(x.id)).media.key;
  assert.ok(await storage.head(kx));
  assert.equal((await A(`/schedules/${x.id}/delete`, {})).body.ok, true);
  assert.equal(await storage.head(kx), null, 'delete removes the stored file');
  assert.equal(await db.schedGet(x.id), null);
  assert.equal((await A(`/schedules/${x.id}/delete`, {})).status, 404);
  assert.equal((await A(`/schedules/${d.id}/delete`, {})).status, 200);

  const list = (await A('/schedules')).body.items;
  assert.deepEqual(list.map((s) => s.id), [daily.id, photoSched.id], 'listed in creation order');
  ok('CRUD: create / edit (keep / pending / none) / toggle / delete; attachment persisted, replaced and deleted files removed from storage');
}

// ---------- max 20 ----------
{
  const have = await db.schedCount();
  const extra = [];
  for (let i = have; i < 20; i++) extra.push((await A('/schedules', { ...base, title: `T${i}`, enabled: false })).body.item.id);
  const r = await A('/schedules', { ...base, title: 'Ortiqcha' });
  assert.equal(r.status, 409); assert.ok(r.body.error);
  for (const id of extra) await A(`/schedules/${id}/delete`, {});
  assert.equal(await db.schedCount(), have);
  ok('at most 20 schedules (409 beyond)');
}

// ---------- test sends (to the admins only) ----------
{
  calls.length = 0;
  let r = await A('/schedules/test', { text: 'Qoralama sinov', buttons: [[{ kind: 'url', text: 'Kanal', url: 'https://t.me/k' }]] });
  assert.equal(r.status, 200); assert.equal(r.body.sent, 1);
  assert.deepEqual(sentTo(/Qoralama/), [9001], 'a draft goes to the admins only');
  assert.equal(calls.at(-1).params.reply_markup.inline_keyboard[0][0].url, 'https://t.me/k');
  assert.equal((await A('/schedules/test', { text: '' })).body.field, 'text');
  assert.equal((await A('/schedules/test', { text: 'x', media: 'pending' })).body.field, 'media');
  assert.equal((await A('/schedules/test', { text: 'x', buttons: [[{ kind: 'url', text: 'A', url: 'ftp://x' }]] })).body.field, 'buttons');
  calls.length = 0;
  r = await A(`/schedules/${daily.id}/test`, {});
  assert.equal(r.status, 200); assert.equal(r.body.sent, 1);
  assert.deepEqual(sentTo(/Yangi/), [9001]);
  assert.equal((await db.schedGet(daily.id)).runs, 0, 'a test is not a run');
  ok('test sends: an unsaved draft and a saved schedule, admins only');
}

// ---------- the photo is uploaded once, then sent by file_id ----------
{
  calls.length = 0;
  const r = await A(`/schedules/${photoSched.id}/run`, {});
  assert.equal(r.status, 200); assert.equal(r.body.total, 2, 'lang_en: 103 + 105');
  assert.equal((await A(`/schedules/${photoSched.id}/run`, {})).status, 409, 'a second run while the first one is sending -> 409');
  const s = await runsOf(photoSched.id, 1);
  await bcIdle();
  const photos = calls.filter((c) => c.method === 'sendPhoto');
  assert.deepEqual(photos.map((c) => c.params.chat_id).sort(), [103, 105]);
  assert.equal(photos.filter((c) => c.files).length, 1, 'uploaded to Telegram once');
  assert.equal(photos.find((c) => !c.files).params.photo, 'PHOTO-1', 'then reused by file_id');
  assert.equal(s.media.fileId, 'PHOTO-1', 'file_id persisted with the schedule');
  assert.deepEqual(s.lastResult, { total: 2, sent: 2, failed: 0 });
  assert.ok(s.lastRunAt > Date.now() - 60e3); assert.equal(s.nextRunAt, photoSched.nextRunAt, 'run now leaves the schedule unchanged');
  assert.equal(s.enabled, true);
  // the next run (e.g. after a restart): no upload at all
  calls.length = 0;
  await A(`/schedules/${photoSched.id}/run`, {});
  await runsOf(photoSched.id, 2); await bcIdle();
  const again = calls.filter((c) => c.method === 'sendPhoto');
  assert.equal(again.length, 2); assert.ok(again.every((c) => !c.files && c.params.photo === 'PHOTO-1'), 'second run: no upload');
  assert.equal((await A('/schedules')).body.items.find((x) => x.id === photoSched.id).media.fileId, undefined, 'file_id never leaves the server');
  // editing with "keep" keeps the file_id
  await A(`/schedules/${photoSched.id}`, { ...base, title: 'Rasmli', text: 'Izoh', seg: 'lang_en', media: 'keep', schedule: { kind: 'weekly', days: [1, 5], time: '18:30' } });
  assert.equal((await db.schedGet(photoSched.id)).media.fileId, 'PHOTO-1');
  ok('stored photo: uploaded once, file_id cached and persisted, later runs send no file; /run = 409 while busy, schedule unchanged');
}

// ---------- the scheduler ----------
{
  await A(`/schedules/${photoSched.id}/toggle`, { enabled: false });   // only the schedules of each step are due, whatever weekday today is
  // due -> sent to the audience exactly once, even with two overlapping passes AND a second instance
  calls.length = 0;
  let s = await db.schedGet(daily.id);
  const now = s.nextRunAt + 1000;
  const results = (await Promise.all([admin.tick({ now }), admin.tick({ now }), admin2.tick({ now })])).flat();
  const mine = results.filter((r) => r.id === daily.id);
  assert.equal(mine.filter((r) => r.action === 'sent').length, 1, `exactly one pass sends (${JSON.stringify(results)})`);
  assert.ok(mine.every((r) => ['sent', 'lost'].includes(r.action)));
  s = await runsOf(daily.id, 1);
  await bcIdle(); await sleep(everyone.length * 60 + 200);   // the other instance's sender, if it won
  assert.deepEqual(sentTo(/Yangi/), everyone, 'every customer once (the blocked one never)');
  for (const id of everyone.filter((x) => x !== BLOCKED_TG)) assert.equal(countTo(id, /Yangi/), 1, `customer ${id}: exactly one message`);
  assert.equal(calls.filter((c) => c.params.chat_id === 106).length, 0);
  assert.deepEqual(s.lastResult, { total: everyone.length, sent: everyone.length - 1, failed: 1 }, 'the customer who blocked the bot counts as failed');
  assert.equal(s.runs, 1); assert.equal(s.lastRunAt, now);
  assert.equal(s.nextRunAt, now - 1000 + DAY, 'moved to tomorrow 10:00'); assert.equal(s.enabled, true);
  assert.equal(calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === 101)[0].params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://shop.example.test');
  assert.deepEqual(await admin.tick({ now }), [], 'nothing due any more');
  ok('scheduler: due -> one run to the audience (two overlapping passes + a second instance), result / runs / next run recorded');

  // busy -> postponed 5 minutes; then it goes out
  calls.length = 0;
  const due = s.nextRunAt;
  assert.equal((await A('/broadcast', { text: 'Qolda yuborilgan', seg: 'all' })).status, 200);
  let r = await admin.tick({ now: due + 1000 });
  assert.deepEqual(r, [{ id: daily.id, action: 'postponed' }]);
  s = await db.schedGet(daily.id);
  assert.equal(s.nextRunAt, due + 1000 + 5 * MIN); assert.equal(s.slotAt, due, 'the regular moment is remembered');
  assert.equal(s.runs, 1); assert.equal((await A('/schedules')).body.broadcastRunning, true);
  await bcIdle();
  assert.deepEqual(await admin.tick({ now: due + 2 * MIN }), [], 'not due before the postponed moment');
  r = await admin.tick({ now: due + 6 * MIN });
  assert.deepEqual(r, [{ id: daily.id, action: 'sent' }]);
  s = await runsOf(daily.id, 2); await bcIdle();
  assert.equal(s.nextRunAt, due + DAY, 'back on the regular day rhythm'); assert.equal(s.slotAt, due + DAY);
  assert.equal(sentTo(/Yangi/).length, everyone.length);
  ok('scheduler: busy sender -> postponed 5 min (manual broadcast first), then sent; next run back on the regular rhythm');

  // busy for over an hour -> skipped as 'busy'
  calls.length = 0;
  const due2 = s.nextRunAt;
  await conn.query('UPDATE scheduled_messages SET next_run_at = $2::timestamptz WHERE id = $1', [daily.id, new Date(due2 + 55 * MIN).toISOString()]);   // postponed many times
  r = await admin.tick({ now: due2 + 61 * MIN });
  assert.deepEqual(r, [{ id: daily.id, action: 'skipped' }]);
  s = await db.schedGet(daily.id);
  assert.deepEqual(s.lastResult, { total: 0, sent: 0, failed: 0, skipped: 'busy' }); assert.equal(s.runs, 2, 'a skip is not a run');
  assert.equal(s.nextRunAt, due2 + DAY); assert.equal(calls.filter((c) => /^send/.test(c.method)).length, 0);

  // missed by more than an hour (server was down) -> not sent late, next regular moment
  const due3 = s.nextRunAt;
  r = await admin.tick({ now: due3 + 61 * MIN });
  assert.deepEqual(r, [{ id: daily.id, action: 'skipped' }]);
  s = await db.schedGet(daily.id);
  assert.deepEqual(s.lastResult, { total: 0, sent: 0, failed: 0, skipped: 'missed' });
  assert.equal(s.nextRunAt, due3 + DAY); assert.equal(s.runs, 2); assert.equal(s.enabled, true);
  assert.equal(calls.filter((c) => /^send/.test(c.method)).length, 0, 'nothing sent late');
  // down for three days, back 30 minutes after a regular moment: that latest moment still goes out (once), the older ones do not
  const due4 = s.nextRunAt;
  r = await admin.tick({ now: due4 + 3 * DAY + 30 * MIN });
  assert.deepEqual(r, [{ id: daily.id, action: 'sent' }]);
  s = await runsOf(daily.id, 3); await bcIdle();
  assert.equal(s.nextRunAt, due4 + 4 * DAY); assert.equal(sentTo(/Yangi/).length, everyone.length); assert.equal(countTo(101, /Yangi/), 1, 'one message per customer, not four');
  ok('scheduler: over an hour late -> skipped (busy / missed), nothing sent late; after a long outage only the latest moment (if < 1 h ago)');

  // once -> switched off after its run
  calls.length = 0;
  const o = (await A('/schedules', { ...base, title: 'Bir martalik', text: 'Bir martalik aksiya', seg: 'inactive_30', schedule: { kind: 'once', date: tomorrow, time: '12:00' } })).body.item;
  assert.equal(o.nextRunAt, T(...tomorrow.split('-').map(Number), 12, 0));
  r = await admin.tick({ now: o.nextRunAt + 1000 });
  assert.deepEqual(r, [{ id: o.id, action: 'sent' }]);
  s = await runsOf(o.id, 1); await bcIdle();
  assert.equal(s.enabled, false); assert.equal(s.nextRunAt, null);
  assert.deepEqual(sentTo(/Bir martalik/), [104]);
  assert.deepEqual(await admin.tick({ now: o.nextRunAt + DAY }), []);
  // a missed once is switched off without sending
  calls.length = 0;
  const o2 = (await A('/schedules', { ...base, title: "O'tkazib yuborilgan", text: 'Kechikkan', schedule: { kind: 'once', date: tomorrow, time: '13:00' } })).body.item;
  r = await admin.tick({ now: o2.nextRunAt + 2 * HOUR });
  assert.deepEqual(r, [{ id: o2.id, action: 'skipped' }]);
  s = await db.schedGet(o2.id);
  assert.equal(s.enabled, false); assert.equal(s.nextRunAt, null); assert.equal(s.lastResult.skipped, 'missed'); assert.equal(sentTo(/Kechikkan/).length, 0);
  ok('once: switched off after its run; a missed once is switched off without sending');

  // one broken schedule never stops the loop
  await conn.query(`UPDATE scheduled_messages SET schedule = '{"kind":"broken"}'::jsonb, next_run_at = $2::timestamptz, slot_at = $2::timestamptz WHERE id = $1`, [o2.id, new Date(Date.now() - MIN).toISOString()]);
  await conn.query(`UPDATE scheduled_messages SET enabled = TRUE WHERE id = $1`, [o2.id]);
  const orig = db.claimDue;
  db.claimDue = async (id, ...rest) => { if (id === o2.id) throw new Error('boom'); return orig(id, ...rest); };
  s = await db.schedGet(daily.id);
  const err = console.error; console.error = () => {};
  r = await admin.tick({ now: s.nextRunAt + 1000 });
  console.error = err;
  db.claimDue = orig;
  assert.deepEqual(r.map((x) => x.action).sort(), ['error', 'sent'], JSON.stringify(r));
  await runsOf(daily.id, 4); await bcIdle();
  await A(`/schedules/${o2.id}/delete`, {});
  ok('a failing schedule is logged and skipped; the others still go out');
}

// ---------- review fixes: "Hozir yuborish" covers the next regular moment within the hour; a storage error is retried, never lost ----------
{
  // hourly: the next regular moment is at most an hour away
  let c = await A('/schedules', { ...base, title: 'Soatlik', text: 'Soatlik xabar', schedule: { kind: 'hourly', every: 1, minute: 0 } });
  assert.equal(c.status, 200); const hr = c.body.item;
  calls.length = 0;
  assert.equal((await A(`/schedules/${hr.id}/run`, {})).status, 200); await bcIdle();
  assert.equal(sentTo(/Soatlik xabar/).length, everyone.length, 'sent by hand');
  calls.length = 0;
  let r = await admin.tick({ now: hr.nextRunAt + 1000 });
  assert.deepEqual(r, [{ id: hr.id, action: 'skipped' }], 'the regular moment right after a manual send is skipped');
  let s2 = await db.schedGet(hr.id);
  assert.equal(s2.lastResult.skipped, 'manual'); assert.equal(s2.nextRunAt, hr.nextRunAt + HOUR); assert.equal(sentTo(/Soatlik xabar/).length, 0, 'nobody got it twice');
  r = await admin.tick({ now: hr.nextRunAt + HOUR + 1000 });
  assert.deepEqual(r, [{ id: hr.id, action: 'sent' }], 'the moment after that goes out normally'); await bcIdle();
  await A(`/schedules/${hr.id}/delete`, {});

  // a photo that was never sent (no Telegram file_id yet) and object storage failing once at run time
  assert.equal((await PUT('/schedules/media?kind=photo&name=retry.jpg', JPG)).status, 200);
  c = await A('/schedules', { ...base, title: 'Rasmli', text: 'Rasmli xabar', media: 'pending' });
  assert.equal(c.status, 200); const ph = c.body.item;
  const getBuffer = storage.getBuffer; let fails = 1;
  storage.getBuffer = async (...x) => { if (fails-- > 0) throw new Error('R2 500'); return getBuffer.apply(storage, x); };
  const err = console.error; console.error = () => {};
  r = await admin.tick({ now: ph.nextRunAt + 1000 });
  console.error = err;
  assert.deepEqual(r, [{ id: ph.id, action: 'postponed' }], 'storage error -> retried, not dropped');
  s2 = await db.schedGet(ph.id);
  assert.equal(s2.nextRunAt, ph.nextRunAt + 1000 + 5 * MIN); assert.equal(s2.runs, 0); assert.equal(s2.lastResult, null);
  calls.length = 0;
  r = await admin.tick({ now: ph.nextRunAt + 6 * MIN + 1000 });
  storage.getBuffer = getBuffer;
  assert.deepEqual(r, [{ id: ph.id, action: 'sent' }]);
  s2 = await runsOf(ph.id, 1); await bcIdle();
  assert.equal(sentTo(/Rasmli xabar/).length, everyone.length);
  assert.equal(s2.nextRunAt, ph.nextRunAt + DAY, 'back on the regular rhythm');
  await A(`/schedules/${ph.id}/delete`, {});
  ok('a manual "Hozir yuborish" covers the next moment within the hour (no double send); a storage error at run time is retried in 5 minutes');
}

// ---------- the scheduler starts only when asked, its timer does not keep the process alive ----------
{
  assert.equal(typeof admin.startScheduler, 'function'); assert.equal(typeof admin.tick, 'function');
  admin2.startScheduler(); admin2.startScheduler();   // idempotent; unref'd (this script still exits on its own below)
  ok('startScheduler / tick exposed on the admin object');
}

// ---------- migrate on an existing database creates the table (Neon boot path) ----------
{
  const colsOf = async () => (await conn.query(`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'scheduled_messages' ORDER BY column_name`));
  const fromSchemaSql = await colsOf();   // this database was created by db/schema.sql
  assert.deepEqual(fromSchemaSql.map((c) => c.column_name), ['buttons', 'created_at', 'enabled', 'id', 'last_result', 'last_run_at', 'media', 'next_run_at', 'runs', 'schedule', 'seg', 'silent', 'slot_at', 'text', 'title', 'updated_at']);
  await conn.query('DROP TABLE scheduled_messages');
  await db.migrate(); await db.migrate();
  assert.deepEqual((await colsOf()).map(({ column_default, ...c }) => ({ ...c, d: String(column_default).replace(/scheduled_messages_id_seq\d*/, 'seq') })),
    fromSchemaSql.map(({ column_default, ...c }) => ({ ...c, d: String(column_default).replace(/scheduled_messages_id_seq\d*/, 'seq') })));
  assert.equal((await conn.query(`SELECT count(*) AS c FROM pg_indexes WHERE indexname = 'scheduled_messages_due_idx'`))[0].c, 1);
  ok('migrate() creates scheduled_messages (idempotent), same columns as db/schema.sql');
}

console.log(`\nALL ${n} SCHEDULE CHECKS PASSED`);
server.close();
process.exit(0);
