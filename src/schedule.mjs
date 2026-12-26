// Automatic (scheduled) broadcasts: the timing rules. Pure functions, no I/O - the admin panel validates with them and the scheduler
// in src/admin.mjs asks them when a message is due next. Every wall-clock time is Tashkent time: UTC+5 all year (Uzbekistan has no DST),
// so a fixed offset is exact and the server's own time zone never matters.
//   once    { date: 'YYYY-MM-DD', time: 'HH:MM' }
//   hourly  { every: 1-24, minute: 0-59 }   every N hours counted from Tashkent midnight: 00:mm, N:mm, 2N:mm ... (a new day starts at 00:mm again)
//   daily   { time }
//   weekly  { days: [1..7] (1 = Monday), time }
//   monthly { monthday: 1-31, time }       a shorter month uses its last day (31 -> 28/29 Feb, 30 Apr ...)
export const TZ_OFFSET_MS = 5 * 3600e3;
export const SCHEDULE_KINDS = ['once', 'hourly', 'daily', 'weekly', 'monthly'];
const DAY_MS = 86400e3;

// a whole number in [lo, hi] given as a number or a digit string (the editor's inputs); anything else (1.5, '', true, '1e1') -> NaN
const intIn = (v, lo, hi) => { const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d{1,4}\s*$/.test(v) ? Number(v) : NaN; return Number.isInteger(n) && n >= lo && n <= hi ? n : NaN; };
const pad = (n) => String(n).padStart(2, '0');
// 'H:MM' / 'HH:MM' -> [h, m] | null
const parseTime = (v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim()); return m && +m[1] <= 23 && +m[2] <= 59 ? [+m[1], +m[2]] : null; };
// 'YYYY-MM-DD' that is a real calendar day -> [y, m (0-based), d] | null
function parseDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2] - 1, +m[3]];
  const t = new Date(Date.UTC(y, mo, d));
  return y >= 2000 && y <= 2100 && t.getUTCMonth() === mo && t.getUTCDate() === d ? [y, mo, d] : null;
}
// Tashkent wall-clock -> epoch ms (Date.UTC rolls an overflowing day / month over, which the loops below rely on)
const at = (y, mo, d, h, mi) => Date.UTC(y, mo, d, h, mi) - TZ_OFFSET_MS;
// the Tashkent calendar day an instant falls on
const dayOf = (ms) => { const t = new Date(ms + TZ_OFFSET_MS); return [t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()]; };
const isoDay = (y, mo, d) => new Date(Date.UTC(y, mo, d)).getUTCDay() || 7;   // 1 = Monday ... 7 = Sunday (Date.UTC rolls d over)

const err = (error) => ({ error, field: 'schedule' });
// what the admin sent -> { schedule } (normalised: only the keys of its kind, numbers as numbers, times zero-padded) | { error, field }
export function validateSchedule(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return err('Jadval tanlanmagan');
  const kind = String(raw.kind ?? '');
  if (!SCHEDULE_KINDS.includes(kind)) return err('Jadval turi noto\'g\'ri (bir marta / har N soatda / har kuni / hafta kunlari / har oy)');
  if (kind === 'hourly') {
    const every = intIn(raw.every, 1, 24);
    if (Number.isNaN(every)) return err('Necha soatda bir marta: 1-24 oralig\'ida butun son');
    const minute = intIn(raw.minute ?? 0, 0, 59);
    if (Number.isNaN(minute)) return err('Daqiqa 0-59 oralig\'ida bo\'lsin');
    return { schedule: { kind, every, minute } };
  }
  const tm = parseTime(raw.time);
  if (!tm) return err('Vaqtni SS:DD ko\'rinishida kiriting (masalan 09:30)');
  const time = `${pad(tm[0])}:${pad(tm[1])}`;
  if (kind === 'daily') return { schedule: { kind, time } };
  if (kind === 'weekly') {
    if (!Array.isArray(raw.days)) return err('Hafta kunlarini tanlang');
    const days = [...new Set(raw.days.map((d) => intIn(d, 1, 7)))];
    if (days.some(Number.isNaN)) return err('Hafta kuni 1 (dushanba) - 7 (yakshanba) bo\'lsin');
    if (!days.length) return err('Kamida bitta hafta kunini tanlang');
    return { schedule: { kind, days: days.sort((a, b) => a - b), time } };
  }
  if (kind === 'monthly') {
    const monthday = intIn(raw.monthday, 1, 31);
    if (Number.isNaN(monthday)) return err('Oy kuni 1-31 oralig\'ida bo\'lsin');
    return { schedule: { kind, monthday, time } };
  }
  const d = parseDate(raw.date);
  if (!d) return err('Sanani YYYY-MM-DD ko\'rinishida kiriting (masalan 2026-01-15)');
  return { schedule: { kind, date: `${d[0]}-${pad(d[1] + 1)}-${pad(d[2])}`, time } };
}

// The first moment of the schedule STRICTLY after afterMs (epoch ms), or null (a 'once' that is not after it / an invalid schedule).
export function nextRun(schedule, afterMs) {
  const v = validateSchedule(schedule);
  if (v.error || !Number.isFinite(afterMs)) return null;
  const s = v.schedule;
  const [y, mo, d] = dayOf(afterMs);
  if (s.kind === 'once') { const [dy, dm, dd] = parseDate(s.date); const [h, mi] = parseTime(s.time); const t = at(dy, dm, dd, h, mi); return t > afterMs ? t : null; }
  if (s.kind === 'hourly') {
    // today's slots, then tomorrow's 00:mm (always there) - so two days are enough
    for (let i = 0; i < 2; i++) for (let h = 0; h < 24; h += s.every) { const t = at(y, mo, d + i, h, s.minute); if (t > afterMs) return t; }
    return null;
  }
  const [h, mi] = parseTime(s.time);
  if (s.kind === 'daily') { const t = at(y, mo, d, h, mi); return t > afterMs ? t : t + DAY_MS; }
  if (s.kind === 'weekly') {
    for (let i = 0; i <= 7; i++) { const t = at(y, mo, d + i, h, mi); if (s.days.includes(isoDay(y, mo, d + i)) && t > afterMs) return t; }
    return null;
  }
  // monthly: this month, else the next one (a day after the last one of a short month is that month's last day)
  for (let i = 0; i < 3; i++) {
    const last = new Date(Date.UTC(y, mo + i + 1, 0)).getUTCDate();
    const t = at(y, mo + i, Math.min(s.monthday, last), h, mi);
    if (t > afterMs) return t;
  }
  return null;
}

// the next n moments after fromMs (the editor's preview); fewer when the schedule ends ('once')
export function nextRuns(schedule, fromMs, n = 5) {
  const out = [];
  let t = fromMs;
  while (out.length < n) { t = nextRun(schedule, t); if (t === null) break; out.push(t); }
  return out;
}

// The latest regular moment of the schedule that is <= nowMs, walking forward from a known slot (used to tell how late a run is
// after the server was down or a long broadcast kept it waiting). Bounded: a year of hourly slots is ~8800 steps.
export function latestSlot(schedule, slotMs, nowMs) {
  let s = slotMs;
  for (let i = 0; i < 20000; i++) { const t = nextRun(schedule, s); if (t === null || t > nowMs) return s; s = t; }
  return s;
}
