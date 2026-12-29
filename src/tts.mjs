// Text-to-speech for customers (bot + Mini App), generated with Fish Audio (https://docs.fish.audio):
//   POST https://api.fish.audio/v1/tts   Authorization: Bearer FISH_API_KEY   header model: s3-pro | s3-pro-free
//   body { text, reference_id, format: 'mp3', mp3_bitrate, normalize, latency, prosody: { speed } }  ->  audio/mpeg bytes
// Billing: every customer has a daily free allowance (characters, Tashkent day); the rest is charged from the so'm balance
// (price per 1000 characters). Money is taken BEFORE the call and given back if Fish Audio fails. The audio is sent to the
// customer's Telegram chat as a voice message; its file_id is kept, so the Mini App can play it again without storing files here.
//
// Settings (admin panel -> Ovoz): tts_on, tts_model, tts_free_daily, tts_price, tts_max, tts_voices (JSON).
// env FISH_MODEL (Render -> Environment) picks the model and overrides the admin panel: auto | s3-pro | s3-pro-free | s2.1-pro | s2.1-pro-free | s2-pro | drama-3 | s1
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { speakableChars, cueCount } from './tts-tags.mjs';
import { id3Tag, tagTitle, MCP_NAME } from './mcp.mjs';
import { tr } from './i18n.mjs';
const CUE_MAX = 60;   // [emotion] cues per request
const DIALOGUE_MAX = 5000;   // lines of one dialogue (every character its own voice)

export const TTS_DEFAULTS = { on: false, model: 'auto', freeDaily: 500, price: 1000, max: 1500 };
export const SPEEDS = [0.75, 0.9, 1, 1.15, 1.3, 1.5];
// the file the customer gets: MP3 (small, plays everywhere; Telegram's music player) or WAV (uncompressed, for video editing)
export const FORMATS = ['mp3', 'wav'];
export const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav' };
const MP3_KBPS = 192;   // the best MP3 Fish makes, for every text (owner's choice: quality first; an hour is ~86 MB, kept in R2)
// the model header values Fish Audio accepts (https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech); 'auto' = s3-pro, then s3-pro-free without credit
export const MODELS = ['s3-pro', 's3-pro-free', 's2.1-pro', 's2.1-pro-free', 's2-pro', 'drama-3', 's1'];
const modelOk = (m) => m === 'auto' || MODELS.includes(m);

// start of the current day in Tashkent (UTC+5, no DST) as an ISO timestamp: the daily free allowance resets at local midnight
export function tashkentDayStart(now = Date.now()) {
  const t = new Date(now + 5 * 3600e3); t.setUTCHours(0, 0, 0, 0);
  return new Date(t.getTime() - 5 * 3600e3).toISOString();
}
// what the customer typed -> what is sent: trimmed, control characters out, runs of blank lines squeezed
export function cleanText(s) {
  return String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
}
// what the customer pays for / what counts against the limits: the characters read aloud - [emotion] cues are not (src/tts-tags.mjs)
export const charCount = (s) => speakableChars(s);
// an approximate duration from the MP3 size at a constant bitrate (128 kbps): good enough for "0:12" in a list
export const mp3Seconds = (bytes, kbps = MP3_KBPS) => Math.round((bytes * 8) / (kbps * 1000) * 10) / 10;
// WAV: bytes per second from the header (Fish streams it, so the data-size field may be a placeholder: the real size is used)
export function wavSeconds(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return 0;
  const byteRate = buf.readUInt32LE(28);
  return byteRate ? Math.round(((buf.length - 44) / byteRate) * 10) / 10 : 0;
}
export const audioSeconds = (buf, format, kbps = MP3_KBPS) => (format === 'wav' ? wavSeconds(buf) : mp3Seconds(buf.length, kbps));
const MEM_ONE_MAX = 16 * 1048576;     // one result kept in memory for the player at most this big (bigger ones: object storage)
const STORE_MIN = 8 * 1048576;        // results from this size on go to object storage (R2): links keep working after the memory cache
const TG_MAX = 49 * 1048576;          // Telegram bots cannot upload more than 50 MB: bigger files are not sent to the chat

// ---- long texts are generated in pieces, several at once: one Fish request for thousands of characters can run past any timeout
// (s3-pro-free took > 6 minutes for 3 000 characters), short ones are fast. Whole sentences packed to ~PIECE_TARGET characters;
// a text up to PIECE_ONE characters stays one request. A piece is never only [cues] (Fish rejects text with nothing to say).
const PIECE_MAX = 500, PIECE_TARGET = 400, PIECE_ONE = 500;
// opts (generate() sizes them to the free Fish slots, see pieceOpts): one = a text up to this stays one request, target = wanted piece
// size, max = no piece longer (a longer sentence is cut at commas / spaces)
// a voice's gender for customers and AI apps (MCP list_voices): set by the admin, or read from the voice library's tags
export const GENDERS = ['male', 'female', 'child'];
export function genderFromTags(tags = [], text = '') {
  const s = ` ${[...(Array.isArray(tags) ? tags : []), text].join(' ').toLowerCase()} `;
  if (/\b(child|kid|kids|children)\b/.test(s)) return 'child';
  const f = /\b(female|woman|women|girl|lady|feminine)\b/.test(s); const m = /\b(male|man|men|boy|guy|masculine)\b/.test(s);
  return f && !m ? 'female' : m && !f ? 'male' : '';
}
export function splitPieces(text, { one = PIECE_ONE, target: want = PIECE_TARGET, max = PIECE_MAX } = {}) {
  const pmax = Math.max(50, max);
  const t = String(text ?? '').trim();
  const len = [...t].length;
  if (len <= one) return t ? [t] : [];
  const parts = Math.ceil(len / Math.max(1, want));
  const target = Math.min(pmax, Math.ceil(len / parts));
  // sentences (with their closing marks / quotes and the space after); a sentence over pmax is cut at commas, then at spaces
  let sents = t.match(/[^.!?…\n]+(?:[.!?…]+["'»”)\]]*\s*|\n+|$)/g) || [t];
  sents = sents.filter((x) => x.length).flatMap((x) => {
    if ([...x].length <= pmax) return [x];
    const words = x.match(/[^,;:\s]+[,;:]?\s*|\s+/g) || [x];
    const out = []; let cur = '';
    for (const w of words) { if ([...cur].length + [...w].length > pmax && cur) { out.push(cur); cur = ''; } cur += w; }
    if (cur) out.push(cur);
    return out;
  });
  const pieces = []; let cur = '';
  for (const x of sents) {
    if (cur && [...cur].length + [...x].length > target && speakableChars(cur) > 0) { pieces.push(cur); cur = ''; }
    cur += x;
  }
  if (cur) { if (speakableChars(cur) > 0 || !pieces.length) pieces.push(cur); else pieces[pieces.length - 1] += cur; }
  const clean = pieces.map((x) => x.trim()).filter(Boolean);
  // a leading cue-only piece (e.g. "[happy]") goes to the next one
  for (let i = 0; i < clean.length - 1; i++) if (!speakableChars(clean[i])) { clean[i + 1] = `${clean[i]} ${clean[i + 1]}`; clean.splice(i, 1); i--; }
  return clean;
}
// several WAV files (same format) -> one: the first file's "fmt " chunk + all "data" chunks back to back, sizes rewritten.
// Fish may stream WAV with a placeholder data size (0 / 0xFFFFFFFF): then the data runs to the end of the file.
export function joinWav(bufs) {
  if (bufs.length === 1) return bufs[0];
  let fmt = null; const datas = [];
  for (const b of bufs) {
    if (b.length < 12 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') throw Object.assign(new Error('fish: not a WAV piece'), { status: 502 });
    let o = 12;
    while (o + 8 <= b.length) {
      const id = b.toString('latin1', o, o + 4); let size = b.readUInt32LE(o + 4);
      if (id === 'fmt ') { if (!fmt) fmt = b.subarray(o, o + 8 + size); o += 8 + size + (size & 1); continue; }
      if (id === 'data') { if (!size || size === 0xffffffff || o + 8 + size > b.length) size = b.length - o - 8; datas.push(b.subarray(o + 8, o + 8 + size)); break; }
      o += 8 + size + (size & 1);
    }
  }
  if (!fmt || !datas.length) throw Object.assign(new Error('fish: bad WAV pieces'), { status: 502 });
  const data = Buffer.concat(datas);
  const head = Buffer.alloc(12); head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(4 + fmt.length + 8 + data.length, 4); head.write('WAVE', 8, 'latin1');
  const dh = Buffer.alloc(8); dh.write('data', 0, 'latin1'); dh.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, fmt, dh, data]);
}

export function createTts({ env, db, core, tg, fetchImpl = (...a) => fetch(...a) }) {
  // several Fish Audio keys (Render: FISH_API_KEY, FISH_API_KEY_2 ... FISH_API_KEY_10, or FISH_API_KEYS = "k1,k2,k3"): the pieces of a long
  // text are spread over them, every key with its own concurrency limit. The first key is the main one (voice search, admin test,
  // private / cloned voices that only its account can use).
  // every key with the name of its Render variable (the admin's speed report shows names, never the keys)
  const keyList = []; const seenKeys = new Set();
  const addKey = (name, v) => { v = String(v || '').trim(); if (v && !seenKeys.has(v)) { seenKeys.add(v); keyList.push({ name, key: v }); } };
  addKey('FISH_API_KEY', env.FISH_API_KEY);
  for (let i = 2; i <= 10; i++) addKey(`FISH_API_KEY_${i}`, env[`FISH_API_KEY_${i}`]);
  String(env.FISH_API_KEYS || '').split(/[\s,;]+/).forEach((v, j) => addKey(`FISH_API_KEYS #${j + 1}`, v));
  const keys = keyList.map((k) => k.key);
  const key = keys[0] || '';
  const envModel = String(env.FISH_MODEL || '').trim().toLowerCase();   // set in Render: wins over the admin panel's choice
  const num = (k, d, lo, hi) => { const v = Number(db.getSetting(k)); return Number.isFinite(v) && db.getSetting(k) !== null && db.getSetting(k) !== '' ? Math.min(hi, Math.max(lo, v)) : d; };

  // samples / logos the admin made or uploaded are stored as full links of the address the shop had THEN (e.g. the old Render one):
  // they always point at this server's current address, so a move to another host never breaks them (bot, Mini App, admin panel)
  const OWN_ASSET = /^https?:\/\/[^/]+(\/tts-(?:sample|cover)\/[A-Za-z0-9_-]{8,64}\.(?:mp3|m4a|ogg|wav|jpg|png|webp)(?:\?v=\d{1,16})?)$/i;
  const ownAsset = (u) => { const m = OWN_ASSET.exec(String(u || '')); const base = core.httpsUrl?.(); return m && base ? base + m[1] : u; };
  function voices() {
    try {
      const v = JSON.parse(db.getSetting('tts_voices') || '[]');
      return Array.isArray(v) ? v.filter((x) => x && typeof x.id === 'string' && x.id).map((x) => ({ ...x, ...(x.sample ? { sample: ownAsset(x.sample) } : {}), ...(x.cover ? { cover: ownAsset(x.cover) } : {}) })) : [];
    } catch { return []; }
  }
  function config() {
    const vs = voices();
    return {
      on: db.getSetting('tts_on') === '1',
      keySet: !!key,
      keys: keys.length,
      // Fish accounts behind the keys (null until GET /apikey/self answered for every key) and the requests that run at once
      accounts: teamsOk ? teamList().length : null,
      slots: capacity(),
      latency: latency(),
      model: modelOk(envModel) ? envModel : modelOk(db.getSetting('tts_model')) ? db.getSetting('tts_model') : 'auto',
      modelEnv: modelOk(envModel) ? envModel : null,          // the admin panel shows the choice as locked
      modelEnvBad: envModel && !modelOk(envModel) ? envModel : null,   // a typo in Render: ignored, shown as a warning
      freeDaily: Math.round(num('tts_free_daily', TTS_DEFAULTS.freeDaily, 0, Number.MAX_SAFE_INTEGER)),
      price: Math.round(num('tts_price', TTS_DEFAULTS.price, 0, Number.MAX_SAFE_INTEGER)),
      max: Math.round(num('tts_max', TTS_DEFAULTS.max, 1, Number.MAX_SAFE_INTEGER)),   // no upper limit (admin's choice)
      voices: vs,
      speedOk: speedOk(modelOk(envModel) ? envModel : db.getSetting('tts_model') || 'auto'),   // free models read at 1x only: the speed choice is hidden
    };
  }
  // usable by customers: switched on, a key on the server and at least one voice
  const enabled = () => { const c = config(); return c.on && c.keySet && c.voices.length > 0; };
  const voiceOf = (id) => { const vs = voices(); return vs.find((v) => v.id === id) || vs.find((v) => v.default) || vs[0] || null; };

  // ---- voice languages: the customer sees the voices of ONE language (no "all"); default English ----
  // a voice without a known language (uz / en / ru) is "other"; only languages that have voices are offered (in VL_ORDER)
  const VL_ORDER = ['en', 'uz', 'ru', 'other'];
  const vLangOf = (v) => (['uz', 'en', 'ru'].includes(v?.lang) ? v.lang : 'other');
  function voiceLangs() {
    const n = {}; for (const v of voices()) n[vLangOf(v)] = (n[vLangOf(v)] || 0) + 1;
    return VL_ORDER.filter((l) => n[l]).map((code) => ({ code, count: n[code] }));
  }
  const voicesIn = (lang) => voices().filter((v) => vLangOf(v) === lang);
  // the saved language; else English (the owner's default); else the language of the admin's "Asosiy" voice; else the first one
  const pickLang = (saved) => {
    const ls = voiceLangs().map((x) => x.code);
    if (ls.includes(saved)) return saved;
    if (ls.includes('en')) return 'en';
    const d = voiceOf(null); return d ? vLangOf(d) : ls[0] || 'en';
  };
  async function prefs(userId) {
    const p = await db.getTtsPrefs(userId).catch(() => null);
    const vlang = pickLang(p?.tts_vlang);
    // the saved voice; else the default voice of the shown language, else its first voice, else the global default
    // only when it belongs to the shown language: the admin may re-tag a voice, or the saved language may have run out of voices -
    // the customer must never generate with a voice they cannot see in the list
    const saved = voices().find((v) => v.id === p?.tts_voice && vLangOf(v) === vlang);
    const inLang = voicesIn(vlang);
    const v = saved || inLang.find((x) => x.default) || inLang[0] || voiceOf(null);
    const speed = config().speedOk && SPEEDS.includes(Number(p?.tts_speed)) ? Number(p.tts_speed) : 1;   // free models: always 1x
    const format = FORMATS.includes(p?.tts_format) ? p.tts_format : 'mp3';
    return { voice: v, speed, format, vlang };
  }
  // switch the shown language; the chosen voice follows when it is not in that language (default of the language, else its first)
  async function setVLang(userId, lang) {
    if (!voiceLangs().some((x) => x.code === lang)) return null;
    const cur = await prefs(userId);
    const inLang = voicesIn(lang);
    const voice = cur.voice && vLangOf(cur.voice) === lang ? cur.voice : inLang.find((x) => x.default) || inLang[0];
    await db.setTtsPrefs(userId, { vlang: lang, voice: voice?.id || null });
    return prefs(userId);
  }
  // what a text of `chars` characters would cost this customer right now (the real charge happens atomically in db.ttsReserve)
  async function quote(userId, chars) {
    const c = config();
    const exempt = core.isAdmin(userId);
    const used = await db.ttsFreeUsed(userId, tashkentDayStart());
    const freeLeft = exempt ? Infinity : Math.max(0, c.freeDaily - used);
    const freeChars = Math.min(chars, freeLeft);
    const cost = exempt ? 0 : Math.ceil(((chars - freeChars) * c.price) / 1000);
    return { chars, freeLeft: exempt ? null : freeLeft, freeChars, cost, price: c.price, freeDaily: c.freeDaily, max: c.max, exempt };
  }

  // ---- Fish Audio ----
  const queue = [];
  // ---- Fish concurrency belongs to the Fish TEAM (account), not to the key: "All API keys on your account share these limits"
  // (docs.fish.audio -> Pricing and rate limits): 5 TTS requests at once without a plan / pay-as-you-go, 10 Starter, 15 Growth, 50 Scale.
  // Every key's team comes from GET /apikey/self (team_id); the keys of one team share ONE pool. Its size is learned from the
  // ratelimit-limit-concurrency header; a 429 (the account is busy elsewhere too, e.g. another app on the same key) shrinks it for 30 s.
  // Until /apikey/self answers every key counts as its own team.
  // A voice another account cannot use (private clone: 400 / 403 / 404) or a dead key (401 / 402) is kept off that lane for 30 min;
  // the main lane (0) is never shut, so every request always has a lane to wait for.
  const TEAM_CAP = 5;
  const backoffMs = Number(env.TTS_BACKOFF_MS) > 0 ? Number(env.TTS_BACKOFF_MS) : 1000;   // first wait after a 429 (tests make it short)
  const lanes = keys.map((k, i) => ({ key: k, name: keyList[i].name, i, active: 0, team: null, st: { reqs: 0, ok: 0, fails: 0, n429: 0, ms: 0, lastErr: '', lastErrAt: 0 } }));
  const startedAt = Date.now();
  const teams = new Map();   // id -> { id, cap, active, soft, softUntil }
  const teamOf = (id) => { let t = teams.get(id); if (!t) { t = { id, cap: TEAM_CAP, active: 0, soft: TEAM_CAP, softUntil: 0 }; teams.set(id, t); } return t; };
  for (const l of lanes) l.team = teamOf(`key:${l.i}`);
  const capOf = (t) => (t.softUntil > Date.now() ? Math.min(t.cap, t.soft) : t.cap);
  const teamList = () => [...new Set(lanes.map((l) => l.team))];
  const capacity = () => teamList().reduce((a, t) => a + t.cap, 0);
  const shut = new Map();   // `${lane}:${voiceId | '*'}` -> until (ms)
  const laneOk = (l, voiceId) => l.i === 0 || !((shut.get(`${l.i}:*`) || 0) > Date.now() || (voiceId && (shut.get(`${l.i}:${voiceId}`) || 0) > Date.now()));
  const shutLane = (l, voiceId) => { if (l && l.i > 0) shut.set(`${l.i}:${voiceId || '*'}`, Date.now() + 30 * 60e3); };
  function pick({ voiceId = null, avoid = null, main = false } = {}) {
    let c = lanes.filter((l) => (main ? l.i === 0 : laneOk(l, voiceId)));
    // a retry goes to another account when there is one, else to another key
    if (avoid && c.some((l) => l.team !== avoid.team)) c = c.filter((l) => l.team !== avoid.team);
    else if (avoid && c.length > 1) c = c.filter((l) => l !== avoid);
    let best = null; let bestLoad = Infinity;
    for (const l of c) {
      const cap = capOf(l.team); if (l.team.active >= cap) continue;
      const load = l.team.active / cap + l.active / 1000;   // the least busy account, inside it the least busy key
      if (load < bestLoad) { best = l; bestLoad = load; }
    }
    return best;
  }
  const take = (l) => { l.active++; l.team.active++; return l; };
  const slot = (o = {}) => new Promise((r) => { const l = pick(o); if (l) r(take(l)); else queue.push({ r, o }); });
  function drain() { for (let k = 0; k < queue.length; k++) { const l = pick(queue[k].o); if (l) { const [q] = queue.splice(k, 1); q.r(take(l)); k--; } } }
  const release = (l) => { if (l) { l.active--; l.team.active--; } drain(); };
  // the account said "too many at once": fewer for 30 s (at least 1), then the learned size again
  function squeeze(l) {
    const t = l.team; t.soft = Math.max(1, Math.min(capOf(t), t.active) - 1); t.softUntil = Date.now() + 30e3;
    setTimeout(drain, 30e3 + 50).unref?.();
  }
  // ratelimit-limit-concurrency on a Fish answer = the account's real limit (a plan upgrade shows up here)
  function learn(l, headers) {
    const lim = Number(headers?.get?.('ratelimit-limit-concurrency'));
    if (l && Number.isInteger(lim) && lim >= 1 && lim <= 200 && lim !== l.team.cap) { l.team.cap = lim; drain(); }
  }
  let teamsAt = 0, teamsOk = false, teamsRun = null;
  // which account every key belongs to (GET /apikey/self -> team_id); again every 6 h, after a failure every 10 min
  function resolveTeams() {
    if (teamsRun) return teamsRun;
    if (!lanes.length || Date.now() - teamsAt < (teamsOk ? 6 * 3600e3 : 10 * 60e3)) return Promise.resolve();
    teamsAt = Date.now();
    teamsRun = Promise.all(lanes.map(async (l) => {
      try {
        const r = await fetchImpl('https://api.fish.audio/apikey/self', { headers: { Authorization: `Bearer ${l.key}` }, signal: AbortSignal.timeout(8000) });
        const j = r.ok ? await r.json().catch(() => null) : null;
        return j && typeof j.team_id === 'string' && j.team_id ? j.team_id : null;
      } catch { return null; }
    })).then((ids) => {
      teamsOk = ids.every(Boolean);
      ids.forEach((id, i) => {
        const l = lanes[i]; const t = teamOf(id ? `team:${id}` : `key:${i}`);
        if (t !== l.team) { l.team.active -= l.active; t.active += l.active; l.team = t; }
      });
      for (const [id, t] of teams) if (!t.active && !lanes.some((l) => l.team === t)) teams.delete(id);
      drain();
    }).catch(() => {}).finally(() => { teamsRun = null; });
    return teamsRun;
  }
  const teamsReady = () => Promise.race([resolveTeams(), new Promise((r) => setTimeout(r, 9000).unref?.())]);
  // full when every account is full and many pieces already wait
  const busy = () => teamList().every((t) => t.active >= capOf(t)) && queue.length >= 15 * Math.max(5, capacity());
  // one customer's long text: every slot but one (a second customer is never stuck behind it) - 6 accounts = 29 at once; the text is
  // cut into that many pieces (250..600 characters) so short ones run in ONE round - every Fish request has a fixed wait before audio
  const piecePar = () => { const c = capacity(); return Math.max(1, Math.min(64, c > 2 ? c - 1 : c)); };
  const pieceOpts = (text) => {
    const len = [...String(text ?? '')].length;
    return { one: 300, target: Math.min(600, Math.max(250, Math.ceil(len / piecePar()))), max: 600 };
  };
  const LATENCIES = ['balanced', 'normal'];
  const latency = () => (LATENCIES.includes(db.getSetting('tts_latency')) ? db.getSetting('tts_latency') : 'balanced');

  // 2 minutes + ~90 ms per character (4 000 characters ~ 8 min), at most 30 minutes: long texts are minutes of audio to generate
  const fishTimeout = (text) => Math.min(30 * 60e3, 120e3 + [...String(text)].length * 90);
  // Fish's free models refuse prosody.speed ("does not support custom prosody speed control ... use a paid model"): they read at 1x
  const speedOk = (model) => !/-free$/.test(String(model));
  async function fishOnce(text, voiceId, speed, model, format = 'mp3', { noProsody = false, lane = null, kbps = MP3_KBPS } = {}) {
    const st = lane?.st; const s0 = Date.now();
    if (st) st.reqs++;
    try {
      const buf = await fishCall(text, voiceId, speed, model, format, { noProsody, lane, kbps });
      if (st) { st.ok++; st.ms += Date.now() - s0; }
      return buf;
    } catch (e) {
      if (st) { if (e.status === 429) st.n429++; else { st.fails++; st.lastErr = String(e.message || e.name || 'error').slice(0, 160); st.lastErrAt = Date.now(); } }
      throw e;
    }
  }
  async function fishCall(text, voiceId, speed, model, format, { noProsody, lane, kbps = MP3_KBPS }) {
    const apiKey = lane?.key || key;
    const prosody = noProsody ? null : speedOk(model) ? { speed, normalize_loudness: true } : null;
    const r = await fetchImpl('https://api.fish.audio/v1/tts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', model },
      // WAV at 24 kHz mono (plenty for speech): ~48 KB/s, so even the longest allowed text stays under Telegram's 20 MB download limit
      // (the Mini App plays older results back through getFile)
      body: JSON.stringify({ text, reference_id: voiceId, format, ...(format === 'mp3' ? { mp3_bitrate: kbps } : { sample_rate: 24000 }), normalize: true, latency: latency(), ...(prosody ? { prosody } : {}) }),
      signal: AbortSignal.timeout(fishTimeout(text)),
    });
    learn(lane, r.headers);
    if (!r.ok) {
      const j = await r.json().catch(() => null);
      throw Object.assign(new Error(`fish ${r.status}: ${j?.message || j?.detail || r.statusText || 'error'}`), { status: r.status, code: r.headers?.get?.('x-fish-error-code') || '' });
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 200) throw Object.assign(new Error('fish: empty audio'), { status: 502 });
    return buf;
  }
  // model 'auto': the paid model, and the free one when the Fish Audio account has no credit (402)
  async function fish(text, voiceId, speed, format = 'mp3', lane = null, kbps = MP3_KBPS) {
    const m = config().model;
    const order = m === 'auto' ? ['s3-pro', 's3-pro-free'] : [m];
    let last;
    for (const model of order) {
      try { return { audio: await fishOnce(text, voiceId, speed, model, format, { lane, kbps }), model }; }
      catch (e) {
        last = e;
        // a model that turns out not to take prosody (Fish may change which ones do): the same request once more without it, at 1x
        if (e.status === 400 && /prosody/i.test(e.message)) {
          try { return { audio: await fishOnce(text, voiceId, speed, model, format, { noProsody: true, lane, kbps }), model }; } catch (e2) { last = e2; }
        }
        if (last.status !== 402) break;
      }
    }
    throw last;
  }

  // the pieces of one text: up to piecePar() requests of this customer at once, every request through the shared per-account slots.
  // A 429 "too many at once" is not an error: the account's pool shrinks for a while and the piece waits (1 s, 2 s, 4 s, 8 s ...,
  // 4 minutes at most). A piece that times out / 5xx is tried once more; the first hard error stops the rest.
  // onStart: the first request got its slot (stage "queue" -> "gen").
  const transient = (e) => e.name === 'TimeoutError' || e.name === 'AbortError' || e.status === 429 || e.status >= 500 || e.status === undefined;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  // Resume: when a long text fails part-way, its finished pieces are kept (memory, 2 h, 160 MB at most) under the text + voice + set-up;
  // generating the same text again (a retry by the customer / the AI) makes only the missing pieces.
  const resumeMem = new Map(); let resumeBytes = 0;
  const RESUME_MS = 2 * 3600e3, RESUME_MAX = 160 * 1048576;
  const resumeDrop = (k) => { const e = resumeMem.get(k); if (e) { resumeBytes -= e.bytes; resumeMem.delete(k); } };
  function resumeKeep(k, e) {
    resumeDrop(k);
    const now = Date.now(); for (const [k2, e2] of resumeMem) if (now - e2.at > RESUME_MS) resumeDrop(k2);
    if (e.bytes > RESUME_MAX) return;
    while (resumeBytes + e.bytes > RESUME_MAX && resumeMem.size) resumeDrop(resumeMem.keys().next().value);
    resumeMem.set(k, e); resumeBytes += e.bytes;
  }
  const resumeKeyOf = (units, speed, format, kbps) => crypto.createHash('sha256').update([speed, format, kbps, config().model, latency(), ...units.flatMap((u) => [u.voiceId, u.text])].join('\u0001')).digest('hex');
  // units: [{ text, voiceId }] read one after another - one unit for a plain text; a dialogue (every character its own voice) has one
  // per line. Every unit is cut into pieces of its own voice; all pieces run in parallel and are joined in order.
  async function fishPieces(units, speed, format, onStart, { kbps = MP3_KBPS, onPiece = null } = {}) {
    const text = units.map((u) => u.text).join(' ');
    const rk = resumeKeyOf(units, speed, format, kbps);
    const saved = resumeMem.get(rk) && Date.now() - resumeMem.get(rk).at < RESUME_MS ? resumeMem.get(rk) : null;
    const po = pieceOpts(text);
    const pieces = saved ? saved.pieces : units.flatMap((u) => splitPieces(u.text, po).map((t) => ({ text: t, voiceId: u.voiceId })));
    const out = saved ? saved.out.slice() : new Array(pieces.length); let model = saved?.model || null; let failed = null; let started = false;
    const todo = pieces.map((_, i) => i).filter((i) => !out[i]); let next = 0; let done = pieces.length - todo.length;
    const resumed = done;
    const t0 = Date.now(); const took = new Array(pieces.length).fill(0); let n429 = 0; let firstAt = 0;
    const tries = pieces.length >= 10 ? 3 : 1;   // a long text: a timeout / 5xx piece is tried up to 3 more times
    onPiece?.({ done, total: pieces.length });
    const once = async (p, avoid) => {
      const l = await slot({ voiceId: p.voiceId, avoid });
      const s = Date.now();
      try { if (!started) { started = true; firstAt = s; onStart?.(); } return { ...(await fish(p.text, p.voiceId, speed, format, l, kbps)), lane: l, ms: Date.now() - s }; }
      catch (e) { e.lane = l; if (e.status === 429) squeeze(l); throw e; } finally { release(l); }
    };
    const worker = async () => {
      while (!failed && next < todo.length) {
        const i = todo[next++];
        try {
          let r, avoid = null, waits = 0, waited = 0;
          for (let attempt = 0; ; attempt++) {
            try { r = await once(pieces[i], avoid); break; }
            catch (e) {
              if (failed) throw e;
              const l = e.lane;
              if (e.status === 429 && waited < 4 * 60e3) {   // the account is full right now: wait, do not count it as a failure
                n429++; attempt--;
                const ms = Math.min(8, 2 ** Math.min(waits++, 3)) * backoffMs + Math.floor(Math.random() * backoffMs * 0.3);
                waited += ms; await pause(ms);
                if (failed) throw e;
                continue;
              }
              avoid = l;
              // an extra key that cannot use this voice / is invalid / has no credit: off this lane, the piece goes to another key
              const laneFault = l && l.i > 0 && [400, 401, 402, 403, 404].includes(e.status);
              if (laneFault) { shutLane(l, [401, 402].includes(e.status) ? null : pieces[i].voiceId); if (attempt < 3) continue; }
              if (transient(e) && attempt < tries) { if (tries > 1) await pause(Math.min(4, attempt + 1) * backoffMs); continue; }   // timeout / 5xx: again (another key when there is one)
              throw e;
            }
          }
          out[i] = r.audio; model = model || r.model; took[i] = r.ms;
          done++; onPiece?.({ done, total: pieces.length });
        } catch (e) { failed = failed || e; }
      }
    };
    if (!started && !todo.length) onStart?.();
    await Promise.all(Array.from({ length: Math.min(piecePar(), todo.length) }, worker));
    if (failed) {   // keep what is finished: the same text again makes only the rest
      const bytes = out.reduce((a, b) => a + (b ? b.length : 0), 0);
      if (bytes) resumeKeep(rk, { pieces, out, model, bytes, at: Date.now() });
      failed.resumable = { done, total: pieces.length };
    } else resumeDrop(rk);
    // where the time went (Render logs): pieces, accounts, slots, the whole job and its slowest Fish request, 429 waits
    console.log(`[tts] ${[...String(text)].length} chars · ${units.length > 1 ? `${new Set(units.map((u) => u.voiceId)).size} voices / ${units.length} lines · ` : ''}${pieces.length} piece(s)${resumed ? ` (${resumed} resumed)` : ''} · ${teamList().length} account(s) / ${capacity()} slots · ${latency()} · ${((Date.now() - t0) / 1000).toFixed(1)} s (slowest Fish request ${(Math.max(0, ...took) / 1000).toFixed(1)} s)${n429 ? ` · 429 x${n429}` : ''}${failed ? ` · FAILED at ${done}/${pieces.length}` : ''}`);
    if (failed) throw failed;
    // for the admin's speed report: waited for a free slot, the slowest single Fish request, "too many at once" answers
    const stats = { pieces: pieces.length, waitMs: Math.max(0, (firstAt || t0) - t0), slowMs: Math.max(0, ...took), n429, resumed };
    return { audio: format === 'wav' ? joinWav(out) : Buffer.concat(out), model, pieces: pieces.length, stats };
  }

  // recently made audio, so the Mini App plays it at once (Telegram is asked only for older ones)
  const mem = new Map(); let memBytes = 0;
  const remember = (id, buf) => {
    if (!buf || buf.length > MEM_ONE_MAX) return;   // a film-length file would push everything else out: it lives in object storage
    mem.set(String(id), buf); memBytes += buf.length;
    while (memBytes > 40 * 1048576 && mem.size > 1) { const [k, v] = mem.entries().next().value; mem.delete(k); memBytes -= v.length; }
  };
  async function audioOf(job) {
    const hit = mem.get(String(job.id));
    if (hit) return hit;
    if (job.audio_key && core.storage) { const b = await core.storage.getBuffer(job.audio_key).catch(() => null); if (b) { remember(job.id, b); return b; } }
    if (!job.file_id || !tg) return null;
    const f = await tg.call('getFile', { file_id: job.file_id }).catch(() => null);
    if (!f?.file_path) return null;
    const r = await fetchImpl(`https://api.telegram.org/file/bot${tg.token}/${f.file_path}`).catch(() => null);
    if (!r?.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    remember(job.id, buf);
    return buf;
  }
  // signed, expiring link for <audio src> in the Mini App (the WebView cannot send the Telegram auth header for media)
  const secret = crypto.createHash('sha256').update(`tts-audio:${env.BOT_TOKEN || ''}:${env.ADMIN_PASSWORD || ''}`).digest();
  const sig = (id, uid, exp) => crypto.createHmac('sha256', secret).update(`${id}.${uid}.${exp}`).digest('base64url').slice(0, 22);
  function audioUrl(id, uid, format = 'mp3', ttlSec = 6 * 3600) {
    const exp = Math.floor(Date.now() / 1000) + ttlSec;
    return `/tts/${id}.${format === 'wav' ? 'wav' : 'mp3'}?u=${uid}&e=${exp}&s=${sig(id, uid, exp)}`;
  }
  function verifyAudio(id, uid, exp, s) {
    if (!/^\d+$/.test(String(id)) || !/^\d+$/.test(String(uid)) || !/^\d+$/.test(String(exp))) return false;
    if (Number(exp) < Date.now() / 1000) return false;
    const want = Buffer.from(sig(id, uid, exp)); const got = Buffer.from(String(s || ''));
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }

  // the per-customer lock: one generation at a time (a double tap / two devices cannot spend the free allowance twice)
  // An AI app (MCP) may send several texts at once to finish sooner: up to MCP_PARALLEL generations of one customer run together there
  // (the free allowance stays exact: db.ttsReserve locks the customer's row). The bot / Mini App keep one at a time and their own progress.
  const MCP_PARALLEL = 4;
  const running = new Map();   // lock key -> generations running
  // where each customer's generation is: { stage: 'queue' | 'gen' | 'send', secs: seconds since the request started } (no percent:
  // Fish reports none; long texts run as parallel pieces, see fishPieces)
  const progress = new Map();
  const setProgress = (uid, p) => { const o = progress.get(uid); progress.set(uid, { since: o?.since ?? Date.now(), ...o, ...p, at: Date.now() }); };
  const progressOf = (uid) => { const p = progress.get(uid); return p && Date.now() - p.at < 35 * 60e3 ? { stage: p.stage, secs: Math.max(0, Math.floor((Date.now() - p.since) / 1000)) } : null; };
  const inFlight = new Set();   // job ids between reserve and done / fail: never swept as "interrupted"
  const sweep = (minutes = 35) => db.ttsFailStale(minutes, [...inFlight]);   // longer than the longest Fish wait (30 min)

  // a dialogue's lines -> units: unknown voices refused, cue-only lines carried to the next line, lines of the same voice in a row merged
  // (fewer, longer requests). -> { units: [{ voice, text }] } | { error: 'no_voice', index } | { error: 'segments', max } | { error: 'empty' }
  function dialogueUnits(segments) {
    if (segments.length > DIALOGUE_MAX) return { error: 'segments', max: DIALOGUE_MAX };
    const vs = voices(); const units = []; let carry = '';
    for (let i = 0; i < segments.length; i++) {
      const sg = segments[i] || {};
      const voice = vs.find((v) => v.id === sg.voiceId);
      if (!voice) return { error: 'no_voice', index: i };
      const t = `${carry}${cleanText(sg.text)}`.trim(); carry = '';
      if (!t) continue;
      if (!speakableChars(t)) { carry = `${t} `; continue; }
      const last = units[units.length - 1];
      if (last && last.voice.id === voice.id) last.text += ` ${t}`; else units.push({ voice, text: t });
    }
    if (carry && units.length) units[units.length - 1].text += ` ${carry.trim()}`;
    if (!units.length) return { error: 'empty' };
    return { units };
  }
  // the job's voice for a dialogue: the first speaker's id, the name lists every voice ("Dialog: Emma, Davronbek")
  function dialogueVoice(units) {
    const names = [...new Set(units.map((u) => u.voice.name || 'Voice'))];
    if (names.length === 1) return units[0].voice;
    const list = names.length > 4 ? `${names.slice(0, 4).join(', ')} +${names.length - 4}` : names.join(', ');
    return { ...units[0].voice, name: `Dialog: ${list}`, dialogue: names.length };
  }

  // Make one voice. -> { ok, job, audio, cost, freeChars, balance, quote } | { error: code, ... }
  // codes: off | empty | too_long | busy | running | insufficient | no_voice | failed
  // maxCost: the price the customer was shown; a higher real price (free allowance used up elsewhere meanwhile) is refused, not charged
  async function generate(userId, { text, voiceId = null, segments = null, speed = null, format = null, source = 'bot', maxCost = null, onReserved = null, onProgress = null } = {}) {
    if (!enabled()) return { error: 'off' };
    const c = config();
    // a dialogue: [{ voiceId, text }] in reading order, every character with its own voice (MCP: films, audiobooks with roles)
    let units = null;
    if (Array.isArray(segments) && segments.length) {
      const d = dialogueUnits(segments);
      if (d.error) return d;
      units = d.units;
      text = units.map((u) => `${u.voice.name || 'Voice'}: ${u.text}`).join('\n');
    }
    const clean = cleanText(text);
    // speakable characters only: [emotion] cues are free on the S2 / S3 models that read them; the old S1 model takes (parentheses)
    // and would read [brackets] aloud, so there everything counts
    const spoken = units ? units.map((u) => u.text).join(' ') : clean;   // a dialogue's "Name:" labels are not read aloud, not charged
    const chars = c.model === 's1' ? [...spoken].length : charCount(spoken);
    if (!chars) return { error: 'empty' };
    if (chars > c.max) return { error: 'too_long', max: c.max, chars };
    // free cues must not carry an unlimited payload to Fish (paid by the shop): at most CUE_MAX cues and a raw text at most
    // twice the limit + 500 characters (every cue is <= 50 characters, so honest texts never hit it)
    // the cue limit grows with the text (about one cue per sentence stays allowed in a film); the raw-length cap bounds the payload
    const cues = cueCount(spoken); const cueMax = Math.max(CUE_MAX, Math.ceil(chars / 40));
    if (cues > cueMax || [...spoken].length > c.max * 2 + 500) return { error: 'cues', max: cueMax, cues };
    const lockKey = source === 'mcp' ? `mcp:${userId}` : userId;
    const lockMax = source === 'mcp' ? MCP_PARALLEL : 1;
    const track = source !== 'mcp';   // the progress line belongs to the bot / Mini App generation
    if ((running.get(lockKey) || 0) >= lockMax) return { error: 'running', max: lockMax };
    if (busy()) return { error: 'busy' };
    running.set(lockKey, (running.get(lockKey) || 0) + 1);   // taken before the first await: two taps arriving together cannot both pass
    try {
      const pf = await prefs(userId);
      const voice = units ? dialogueVoice(units) : voiceId ? voices().find((v) => v.id === voiceId) : pf.voice;
      if (!voice) return { error: 'no_voice' };
      const sp = SPEEDS.includes(Number(speed)) ? Number(speed) : pf.speed;
      const fmt = FORMATS.includes(format) ? format : pf.format;
      const r = await db.ttsReserve(userId, { text: clean, chars, voiceId: voice.id, voiceName: voice.name || '', speed: sp, model: c.model, format: fmt, source,
        freeDaily: c.freeDaily, price: c.price, dayStart: tashkentDayStart(), exempt: core.isAdmin(userId), maxCost });
      if (r.error === 'price') return { error: 'price', cost: r.cost, balance: r.balance, quote: await quote(userId, chars) };
      if (r.error) return r.error === 'insufficient' ? { error: 'insufficient', cost: r.cost, balance: r.balance, quote: await quote(userId, chars) } : { error: 'failed' };
      inFlight.add(r.job.id);
      try { onReserved?.(r.job); } catch { /* the caller's bookkeeping must not stop the generation */ }
      const kbps = MP3_KBPS;
      try {
        if (track) { progress.delete(userId); setProgress(userId, { stage: 'queue' }); }
        let out;
        await teamsReady();
        try { out = await fishPieces(units ? units.map((u) => ({ text: u.text, voiceId: u.voice.id })) : [{ text: clean, voiceId: voice.id }], sp, fmt, () => { if (track) setProgress(userId, { stage: 'gen' }); }, { kbps, onPiece: (p) => { try { onProgress?.(p); } catch { /* ignore */ } } }); }
        catch (e) {
          const f = await db.ttsFail(r.job.id, e.message).catch(() => null);
          console.error('[tts]', r.job.id, e.message);
          if (e.status === 401 || e.status === 402 || e.status === 400) core.notifyAdmins?.(`🎙 <b>Ovoz yaratilmadi</b> (Fish Audio): <code>${String(e.message).replace(/[<&>]/g, '')}</code>`).catch?.(() => {});
          return { error: 'failed', refunded: f?.refunded || 0, balance: f?.balance ?? r.balance, reason: e.status === 400 ? 'voice' : 'provider', job: r.job, resumable: e.resumable || null };
        }
        if (track) setProgress(userId, { stage: 'send' });
        remember(r.job.id, out.audio);
        const secs = audioSeconds(out.audio, fmt, kbps);
        // a big file (a film) goes to object storage: the links and the player keep working after the memory cache and a restart
        let audioKey = null;
        if (out.audio.length >= STORE_MIN && core.storage) {
          const bytes = source === 'mcp' && fmt === 'mp3' ? Buffer.concat([id3Tag(tagTitle(clean), `${MCP_NAME} · ${voice.name || ''}`), out.audio]) : out.audio;
          const k = `tts/${r.job.id}-${crypto.randomBytes(6).toString('hex')}.${fmt === 'wav' ? 'wav' : 'mp3'}`;
          try { await core.storage.putStream(k, Readable.from([bytes]), bytes.length); audioKey = k; }
          catch (e) { console.error('[tts store]', r.job.id, e.message); if (out.audio.length > MEM_ONE_MAX) { mem.set(String(r.job.id), out.audio); memBytes += out.audio.length; } }   // last resort: memory
        }
        const job = await db.ttsDone(r.job.id, { sizeBytes: out.audio.length, duration: secs, model: out.model, audioKey, ...out.stats })
          || { ...r.job, status: 'ok', size_bytes: out.audio.length, duration: secs, audio_key: audioKey };
        return { ok: true, job, audio: out.audio, voice, format: fmt, cost: r.cost, freeChars: r.freeChars, balance: r.balance };
      } finally { inFlight.delete(r.job.id); }
    } catch (e) { if (track) progress.delete(userId); throw e; }
    finally {
      const n = (running.get(lockKey) || 1) - 1; if (n > 0) running.set(lockKey, n); else running.delete(lockKey);
      if (track && progress.get(userId)?.stage !== 'send') progress.delete(userId);   // 'send': the caller clears it after the chat upload
    }   // 'send': the caller clears it after the chat upload
  }

  // admin: voices from the Fish Audio library (own ones with self=true) to pick from
  // the voice library's own description of one voice (tags, title): for the automatic gender
  async function voiceInfo(id) {
    if (!key) return null;
    const r = await fetchImpl(`https://api.fish.audio/model/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!r?.ok) return null;
    const j = await r.json().catch(() => null);
    return j ? { tags: Array.isArray(j.tags) ? j.tags : [], title: String(j.title || ''), description: String(j.description || '') } : null;
  }
  // voices without a gender get it from the library's tags (only where they say it clearly); the admin can change it any time.
  // Works on the stored list itself (its links as saved), one voice at a time.
  let filling = null;
  function fillGenders() {
    if (filling) return filling;
    filling = (async () => {
      let list; try { list = JSON.parse(db.getSetting('tts_voices') || '[]'); } catch { list = []; }
      if (!Array.isArray(list)) list = [];
      let checked = 0, filled = 0;
      for (const v of list) {
        if (!v || !v.id || GENDERS.includes(v.gender)) continue;
        checked++;
        const info = await voiceInfo(v.id);
        const g = info ? genderFromTags(info.tags, `${info.title} ${info.description.slice(0, 200)}`) : genderFromTags([], v.name);
        if (g) { v.gender = g; filled++; }
        await new Promise((r) => setTimeout(r, 150));
      }
      // saved only if the list did not change meanwhile (the admin may be editing): merge the genders into the current one
      let now; try { now = JSON.parse(db.getSetting('tts_voices') || '[]'); } catch { now = []; }
      const got = new Map(list.filter((v) => v?.gender).map((v) => [v.id, v.gender]));
      let changed = 0;
      for (const v of Array.isArray(now) ? now : []) if (v && !GENDERS.includes(v.gender) && got.has(v.id)) { v.gender = got.get(v.id); changed++; }
      if (changed) await db.setSetting('tts_voices', JSON.stringify(now));
      await db.setSetting('tts_gender_auto', '1');
      console.log(`[tts] genders: ${filled} of ${checked} voice(s) filled from the library tags`);
      return { checked, filled: changed };
    })().finally(() => { filling = null; });
    return filling;
  }
  async function searchVoices({ q = '', language = '', self = false, page = 1 } = {}) {
    if (!key) throw new Error('FISH_API_KEY is not set');
    const u = new URL('https://api.fish.audio/model');
    u.searchParams.set('page_size', '20'); u.searchParams.set('page_number', String(Math.max(1, Number(page) || 1)));
    if (q) u.searchParams.set('title', String(q).slice(0, 80));
    if (language) u.searchParams.set('language', String(language).slice(0, 8));
    if (self) u.searchParams.set('self', 'true');
    u.searchParams.set('sort_by', self ? 'created_at' : 'score');
    const r = await fetchImpl(u.toString(), { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`fish ${r.status}: ${j?.message || 'error'}`);
    return {
      total: Number(j?.total) || 0,
      items: (j?.items || []).map((m) => ({
        id: m._id, title: m.title || '', description: String(m.description || '').slice(0, 200), languages: m.languages || [], tags: (m.tags || []).slice(0, 6),
        cover: m.cover_image ? (String(m.cover_image).startsWith('http') ? m.cover_image : `https://public-platform.r2.fish.audio/${m.cover_image}`) : '',
        sample: m.samples?.[0]?.audio || '', likes: Number(m.like_count) || 0, uses: Number(m.task_count) || 0,
      })),
    };
  }
  // admin "listen" button: a short sample in a voice, not billed to anybody (rate-limited by the same slots)
  async function test(voiceId, text, speed = 1) {
    if (!key) throw new Error('FISH_API_KEY is not set');
    const clean = cleanText(text).slice(0, 300) || 'Salom! Bu ovoz namunasi.';
    await teamsReady();
    const l = await slot({ main: true });
    try { return await fish(clean, voiceId, SPEEDS.includes(Number(speed)) ? Number(speed) : 1, 'mp3', l); } finally { release(l); }
  }

  // the voice message in the customer's chat (bot reply and Mini App result): uploaded once, then known by its Telegram file_id
  // "Uz 2 - Assalomu alaykum bugun.mp3": readable in the chat and in the customer's downloads (no characters a file system rejects)
  function fileName(job, format, voiceName = '') {
    // cut by code points, never inside an emoji (a lone surrogate breaks encodeURIComponent of the download name)
    const words = [...String(job?.text || '').replace(/\[[^\]\n]{0,48}\]/g, ' ').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ')].slice(0, 48).join('').trim();
    const base = [String(voiceName || '').replace(/[\\/:*?"<>|]+/g, '').trim(), words].filter(Boolean).join(' - ') || `ovoz-${job?.id}`;
    return `${base}.${format === 'wav' ? 'wav' : 'mp3'}`;
  }
  // The result goes to the customer's chat as a FILE they can save / forward / use in a video editor:
  //   MP3 -> sendAudio (Telegram's music player, with title + performer), WAV -> sendDocument (Telegram plays only MP3 / M4A as audio).
  // If the audio form is refused the same bytes go as a document. Throws only when nothing could be delivered.
  async function sendToChat(chatId, r, { caption = '', reply_markup, reply_to } = {}) {
    if (!tg) return null;
    // Telegram bots cannot upload more than 50 MB: a message with a download button from the website instead (the file is in R2)
    if (r.audio && r.audio.length > TG_MAX) {
      const fmt0 = r.format || r.job?.format || 'mp3'; const base = core.httpsUrl?.() || '';
      const t = tr((await db.getUser(chatId).catch(() => null))?.lang);
      const link = base ? `${base}${audioUrl(r.job.id, chatId, fmt0, 30 * 86400)}&dl=1` : '';
      const mb = Math.round(r.audio.length / 1048576);
      const m = await tg.call('sendMessage', { chat_id: chatId, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, text: `${caption ? `${caption}\n\n` : ''}${t.tts_too_big(mb)}`,
        ...(link ? { reply_markup: { inline_keyboard: [[{ text: t.btn_tts_dl_site(mb), url: link }], ...(reply_markup?.inline_keyboard || [])] } } : reply_markup ? { reply_markup } : {}),
        ...(reply_to ? { reply_parameters: { message_id: reply_to, allow_sending_without_reply: true } } : {}) });
      return m ? { ...m, linkOnly: true } : null;
    }
    const format = r.format || r.job?.format || 'mp3';
    const base = { chat_id: chatId, caption, parse_mode: 'HTML', ...(reply_markup ? { reply_markup } : {}),
      ...(reply_to ? { reply_parameters: { message_id: reply_to, allow_sending_without_reply: true } } : {}) };
    const file = { buffer: r.audio, filename: fileName(r.job, format, r.voice?.name) };
    const title = [...String(r.job?.text || '').replace(/\s+/g, ' ').trim()].slice(0, 60).join('') || `#${r.job.id}`;
    const tries = format === 'mp3'
      ? [['sendAudio', 'audio', { title, performer: r.voice?.name || 'Ovoz', ...(r.job?.duration ? { duration: Math.round(Number(r.job.duration)) } : {}) }], ['sendDocument', 'document', {}]]
      : [['sendDocument', 'document', {}]];
    let m = null; let last;
    for (const [method, field, extra] of tries) {
      try { m = await tg.call(method, { ...base, ...extra }, { [field]: file }); break; } catch (e) { last = e; if (e.code === 403) break; }   // 403 = the bot is blocked: no point trying the others
    }
    if (!m) throw last || new Error('send failed');
    const fid = m?.voice?.file_id || m?.audio?.file_id || m?.document?.file_id || null;
    if (fid) await db.setTtsFile(r.job.id, fid).catch(() => {});
    return m;
  }
  // the error codes of generate() -> customer text (t = the customer's i18n table)
  function errorText(t, r) {
    switch (r.error) {
      case 'off': return t.e_tts_off;
      case 'empty': return t.e_tts_empty;
      case 'too_long': return t.e_tts_long(r.max);
      case 'cues': return t.e_tts_cues(r.max);
      case 'running': return t.e_tts_running;
      case 'busy': return t.e_tts_busy;
      case 'insufficient': return t.e_tts_low(r.cost ?? 0, r.balance ?? 0);
      case 'no_voice': return t.e_tts_voice;
      case 'price': return t.e_tts_price(r.cost ?? 0);
      default: return t.e_tts_failed(r.refunded || 0);
    }
  }
  const clearProgress = (uid) => progress.delete(uid);
  // the admin's live speed report: every key (by its Render name), its account, what runs now, counters since the server started
  function speedInfo() {
    const tl = teamList(); const num = new Map(tl.map((t, i) => [t, i + 1])); const now = Date.now();
    return {
      accounts: teamsOk ? tl.length : null, slots: capacity(), running: tl.reduce((a, t) => a + t.active, 0), queued: queue.length, latency: latency(), since: Math.floor(startedAt / 1000),
      keys: lanes.map((l) => {
        const allOff = l.i > 0 && (shut.get(`${l.i}:*`) || 0) > now;
        const voicesOff = l.i > 0 ? [...shut.entries()].filter(([k, u]) => k.startsWith(`${l.i}:`) && !k.endsWith(':*') && u > now).length : 0;
        return { name: l.name, account: num.get(l.team), accountKnown: !String(l.team.id).startsWith('key:'), running: l.active, teamRunning: l.team.active, cap: capOf(l.team), learnedCap: l.team.cap,
          reqs: l.st.reqs, ok: l.st.ok, fails: l.st.fails, n429: l.st.n429, avgMs: l.st.ok ? Math.round(l.st.ms / l.st.ok) : null,
          lastErr: l.st.lastErr, lastErrAt: l.st.lastErrAt ? Math.floor(l.st.lastErrAt / 1000) : null,
          off: allOff ? Math.floor((shut.get(`${l.i}:*`)) / 1000) : null, voicesOff, squeezed: l.team.softUntil > now };
      }),
    };
  }
  const piecesOf = (text) => splitPieces(text, pieceOpts(text));   // how generate() would cut this text right now (tests, admin)
  const inMemory = (id) => mem.has(String(id));
  const resumeInfo = () => ({ texts: resumeMem.size, bytes: resumeBytes });
  return { fillGenders, GENDERS, inMemory, resumeInfo, speedInfo, MCP_PARALLEL, piecesOf, teamsReady, LATENCIES, progressOf, setProgress, clearProgress, voiceLangs, voicesIn, vLangOf, setVLang, FORMATS, fileName, sweep, sendToChat, errorText, config, enabled, voices, voiceOf, prefs, quote, generate, audioOf, audioUrl, verifyAudio, remember, searchVoices, test, SPEEDS };
}
