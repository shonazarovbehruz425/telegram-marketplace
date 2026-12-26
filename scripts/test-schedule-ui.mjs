// "Avtomatik xabar" page of the admin panel (admin/admin.js): the pure helpers are cut out of the real source (no copy that could drift)
// and run in a vm sandbox, with the process in a far-away time zone so a browser-zone slip shows up. Usage: node scripts/test-schedule-ui.mjs
//  - SCH-UI-1  schedule sentences ("Har kuni 10:00", "Har 3 soatda, :15 da", ...)
//  - SCH-UI-2  next / last run labels are Tashkent time (bugun / ertaga / kecha / date)
//  - SCH-UI-3  last result text, hourly note, the payload carries only the chosen kind's fields
//  - SCH-UI-4  the page is registered (nav, title, show map, overlay), the re-engagement segments exist, no inline handlers (CSP), only contract endpoints
process.env.TZ = 'America/Los_Angeles';   // UTC-8: any formatting done in the PC's zone instead of Tashkent's (UTC+5) gives other days and hours
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8').replace(/\r\n/g, '\n');
const html = fs.readFileSync(path.join(root, 'admin', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
let n = 0;
const ok = (m) => console.log(`ok ${++n} ${m}`);

function constLine(name) {
  const m = new RegExp(`^const ${name} = .*$`, 'm').exec(src);
  assert.ok(m, `admin.js: const ${name} not found`);
  return m[0];
}
// the pure block: from the section header up to the page state (no DOM there)
const from = src.indexOf('// ---------- automatic messages (scheduled broadcasts) ----------');
const to = src.indexOf('let scTimer = null;');
assert.ok(from > 0 && to > from, 'admin.js: schedule section not found');
const sb = {};
vm.createContext(sb);
vm.runInContext(`const BC_TPL = [];\n${['esc', 'fmt', 'BC_SEG'].map(constLine).join('\n')}\n${src.slice(from, to)}\nthis.api = { scText, scWhen, scResult, scHoursText, scSchedule, scDay, scDefault, BC_SEG, SC_KIND };`, sb);
const A = sb.api;

// ---------- SCH-UI-1 ----------
assert.equal(A.scText({ kind: 'daily', time: '10:00' }), 'Har kuni 10:00');
assert.equal(A.scText({ kind: 'hourly', every: 3, minute: 15 }), 'Har 3 soatda, :15 da');
assert.equal(A.scText({ kind: 'hourly', every: 1, minute: 0 }), 'Har soatda, :00 da');
assert.equal(A.scText({ kind: 'weekly', days: [3, 1], time: '09:30' }), 'Dushanba, Chorshanba · 09:30');
assert.equal(A.scText({ kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:30' }), 'Ish kunlari (Du–Ju) · 09:30');
assert.equal(A.scText({ kind: 'weekly', days: [7, 6], time: '11:00' }), 'Dam olish kunlari · 11:00');
assert.equal(A.scText({ kind: 'monthly', monthday: 1, time: '12:00' }), 'Har oyning 1-kuni · 12:00');
assert.equal(A.scText({ kind: 'once', date: '2026-12-25', time: '18:00' }), 'Bir marta: 25.12.2026 18:00');
assert.deepEqual(Object.keys(A.SC_KIND), ['once', 'hourly', 'daily', 'weekly', 'monthly']);
ok('SCH-UI-1: schedule sentences');

// ---------- SCH-UI-2 ----------
const tk = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h - 5, mi);   // a Tashkent wall-clock time -> epoch ms
const now = tk(2026, 12, 24, 10, 0);
assert.equal(A.scWhen(tk(2026, 12, 24, 10, 0), now), 'bugun 10:00');
assert.equal(A.scWhen(tk(2026, 12, 24, 23, 59), now), 'bugun 23:59');
assert.equal(A.scWhen(tk(2026, 12, 25, 0, 30), now), 'ertaga 00:30', 'just after Tashkent midnight is tomorrow (in Los Angeles it is still the 24th)');
assert.equal(A.scWhen(tk(2026, 12, 23, 10, 0), now), 'kecha 10:00');
assert.equal(A.scWhen(tk(2026, 12, 28, 9, 5), now), '28.12 09:05');
assert.equal(A.scWhen(tk(2027, 1, 5, 10, 0), now), '05.01.2027 10:00');
assert.equal(A.scWhen(null, now), '—');
assert.equal(A.scDay(tk(2026, 12, 25, 0, 30)), '2026-12-25');
assert.equal(A.scDefault(now).date, '2026-12-25', 'a new one-off message defaults to tomorrow in Tashkent');
ok('SCH-UI-2: next / last run labels in Tashkent time');

// ---------- SCH-UI-3 ----------
assert.equal(A.scResult({ total: 420, sent: 412, failed: 8 }), '412/420 yuborildi · 8 xato');
assert.equal(A.scResult({ total: 1500, sent: 1500, failed: 0 }), '1 500/1 500 yuborildi');
assert.equal(A.scResult({ total: 10, sent: 3, failed: 0, cancelled: true }), "3/10 yuborildi · to'xtatilgan");
assert.match(A.scResult({ total: 0, sent: 0, failed: 0, skipped: 'missed' }), /server o'chiq edi/);
assert.match(A.scResult({ total: 0, sent: 0, failed: 0, skipped: 'busy' }), /band edi/);
assert.equal(A.scResult(null), '');
assert.match(A.scHoursText({ every: 3, minute: 15 }), /00:15, 03:15, 06:15, 09:15, 12:15, 15:15, 18:15, 21:15\./);
assert.doesNotMatch(A.scHoursText({ every: 3, minute: 15 }), /oraliq/);
assert.match(A.scHoursText({ every: 5, minute: 0 }), /00:00, 05:00, 10:00, 15:00, 20:00\..*oxirgi oraliq 4 soat/);
assert.match(A.scHoursText({ every: 24, minute: 7 }), /: 00:07\./);
const all = { kind: 'daily', time: '10:00', minute: 5, every: 3, days: [5, 1], monthday: 31, date: '2026-12-25' };
const pick = (kind) => JSON.parse(JSON.stringify(A.scSchedule({ ...all, kind })));
assert.deepEqual(pick('once'), { kind: 'once', date: '2026-12-25', time: '10:00' });
assert.deepEqual(pick('hourly'), { kind: 'hourly', every: 3, minute: 5 });
assert.deepEqual(pick('daily'), { kind: 'daily', time: '10:00' });
assert.deepEqual(pick('weekly'), { kind: 'weekly', days: [1, 5], time: '10:00' });
assert.deepEqual(pick('monthly'), { kind: 'monthly', monthday: 31, time: '10:00' });
ok('SCH-UI-3: result text, hourly note, payload per kind');

// ---------- SCH-UI-4 ----------
assert.match(html, /<button data-v="sched">/, 'sidebar entry');
assert.match(html, /<div id="sced" class="ed" hidden><\/div>/, 'editor overlay');
assert.match(src, /^\s+sched: \['⏰ Avtomatik xabar', /m, 'title');
assert.match(src, /sched: schedPage \}\[v\]\)\(el\)/, 'show() map');
assert.match(src, /if \(v !== 'sched'\) scStop\(\);/, 'the refresh timer stops when leaving the page');
for (const k of ['inactive_3', 'inactive_7', 'inactive_30']) assert.ok(A.BC_SEG[k], `BC_SEG.${k}`);
assert.match(A.BC_SEG.inactive_3, /3 kundan beri kirmaganlar/);
for (const [f, s] of [['admin.js', src], ['index.html', html]]) assert.doesNotMatch(s, /\son[a-z]+="/, `${f}: inline event handler (blocked by the CSP)`);
const sec = src.slice(from, src.indexOf('// ---------- events ----------'));
const used = new Set([...sec.matchAll(/api\(`?'?(\/schedules[^`'?]*)/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, ':id')));
used.add('/schedules/media');   // the upload goes through xhrPut
const contract = new Set(['/schedules', '/schedules/media', '/schedules/media/clear', '/schedules/:id', '/schedules/:id/toggle', '/schedules/:id/delete', '/schedules/:id/run', '/schedules/:id/test', '/schedules/test', '/schedules/next']);
for (const u of used) assert.ok(contract.has(u), `endpoint outside the contract: ${u}`);
assert.match(sec, /\$\{BASE\}\/api\/schedules\/media\?kind=/);
ok(`SCH-UI-4: page registered, segments, no inline handlers, ${used.size} contract endpoints`);

console.log(`\nall ${n} schedule UI checks passed`);
