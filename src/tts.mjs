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
import { speakableChars, cueCount } from './tts-tags.mjs';
const CUE_MAX = 60;   // [emotion] cues per request

export const TTS_DEFAULTS = { on: false, model: 'auto', freeDaily: 500, price: 1000, max: 1500 };
export const SPEEDS = [0.75, 0.9, 1, 1.15, 1.3, 1.5];
// the file the customer gets: MP3 (small, plays everywhere; Telegram's music player) or WAV (uncompressed, for video editing)
export const FORMATS = ['mp3', 'wav'];
export const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav' };
const MP3_KBPS = 192;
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
export const audioSeconds = (buf, format) => (format === 'wav' ? wavSeconds(buf) : mp3Seconds(buf.length));

export function createTts({ env, db, core, tg, fetchImpl = (...a) => fetch(...a) }) {
  const key = String(env.FISH_API_KEY || '').trim();
  const envModel = String(env.FISH_MODEL || '').trim().toLowerCase();   // set in Render: wins over the admin panel's choice
  const num = (k, d, lo, hi) => { const v = Number(db.getSetting(k)); return Number.isFinite(v) && db.getSetting(k) !== null && db.getSetting(k) !== '' ? Math.min(hi, Math.max(lo, v)) : d; };

  function voices() {
    try {
      const v = JSON.parse(db.getSetting('tts_voices') || '[]');
      return Array.isArray(v) ? v.filter((x) => x && typeof x.id === 'string' && x.id) : [];
    } catch { return []; }
  }
  function config() {
    const vs = voices();
    return {
      on: db.getSetting('tts_on') === '1',
      keySet: !!key,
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
  let active = 0; const queue = [];
  const MAX_PARALLEL = 4;   // Fish Audio allows 5 concurrent API requests on the base plan; one is left for the admin "test" button
  const slot = () => new Promise((r) => { if (active < MAX_PARALLEL) { active++; r(); } else queue.push(r); });
  const release = () => { const n = queue.shift(); if (n) n(); else active--; };
  const busy = () => active >= MAX_PARALLEL && queue.length >= 20;

  // 2 minutes + ~90 ms per character (4 000 characters ~ 8 min), at most 30 minutes: long texts are minutes of audio to generate
  const fishTimeout = (text) => Math.min(30 * 60e3, 120e3 + [...String(text)].length * 90);
  // Fish's free models refuse prosody.speed ("does not support custom prosody speed control ... use a paid model"): they read at 1x
  const speedOk = (model) => !/-free$/.test(String(model));
  // REAL progress (MP3): Fish's /v1/tts/stream/with-timestamp sends the audio as SSE events while it generates, each with the text
  // already voiced (alignment.segments, cumulative per chunk_seq). progress = voiced characters / speakable characters of the text.
  // Concatenating the MP3 chunks gives a normal MP3 file. A stream Fish refuses as such (404 / 405 / 415 / 501) -> the plain call.
  async function fishStream(text, body, model, onProgress) {
    const r = await fetchImpl('https://api.fish.audio/v1/tts/stream/with-timestamp', {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', model },
      body: JSON.stringify(body), signal: AbortSignal.timeout(fishTimeout(text)),
    });
    if (!r.ok) {
      const j = await r.json().catch(() => null);
      throw Object.assign(new Error(`fish ${r.status}: ${j?.message || j?.detail || r.statusText || 'error'}`), { status: r.status, stream: true });
    }
    // not an event stream (a proxy / an older API answering with plain audio): the bytes are the file, progress simply jumps to the end
    if (!/event-stream/i.test(r.headers.get('content-type') || '')) {
      const raw = Buffer.from(await r.arrayBuffer());
      if (raw.length < 200) throw Object.assign(new Error('fish: empty audio'), { status: 502 });
      return raw;
    }
    const total = Math.max(1, speakableChars(text));
    const voiced = new Map();   // chunk_seq -> characters already voiced in it (the latest snapshot wins)
    const parts = []; let pct = 0; let rest = '';
    const take = (block) => {
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
      if (!data || data === '[DONE]') return;
      let e; try { e = JSON.parse(data); } catch { return; }
      if (e.audio_base64) parts.push(Buffer.from(e.audio_base64, 'base64'));
      const seq = Number(e.chunk_seq) || 0;
      const segs = e.alignment?.segments;
      const n = Array.isArray(segs) ? segs.reduce((a, s) => a + speakableChars(s?.text || ''), 0) : e.audio_base64 ? speakableChars(e.content || '') : 0;
      if (n > (voiced.get(seq) || 0)) voiced.set(seq, n);
      const p = Math.min(99, Math.floor(([...voiced.values()].reduce((a, b) => a + b, 0) / total) * 100));
      if (p > pct) { pct = p; try { onProgress(pct); } catch {} }
    };
    const dec = new TextDecoder();
    for await (const chunk of r.body) {
      rest += dec.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
      let i;
      while ((i = rest.indexOf('\n\n')) >= 0) { take(rest.slice(0, i)); rest = rest.slice(i + 2); }
    }
    if (rest.trim()) take(rest);
    const buf = Buffer.concat(parts);
    if (buf.length < 200) throw Object.assign(new Error('fish: empty audio'), { status: 502 });
    return buf;
  }
  async function fishOnce(text, voiceId, speed, model, format = 'mp3', { noProsody = false, onProgress = null } = {}) {
    const prosody = noProsody ? null : speedOk(model) ? { speed, normalize_loudness: true } : null;
    if (onProgress && format === 'mp3') {
      const body = { text, reference_id: voiceId, format, mp3_bitrate: MP3_KBPS, normalize: true, latency: 'normal', ...(prosody ? { prosody } : {}) };
      try { return await fishStream(text, body, model, onProgress); }
      catch (e) { if (!(e.stream && [404, 405, 415, 501].includes(e.status))) throw e; }   // no streaming here: the plain call below
    }
    const r = await fetchImpl('https://api.fish.audio/v1/tts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', model },
      // WAV at 24 kHz mono (plenty for speech): ~48 KB/s, so even the longest allowed text stays under Telegram's 20 MB download limit
      // (the Mini App plays older results back through getFile)
      body: JSON.stringify({ text, reference_id: voiceId, format, ...(format === 'mp3' ? { mp3_bitrate: MP3_KBPS } : { sample_rate: 24000 }), normalize: true, latency: 'normal', ...(prosody ? { prosody } : {}) }),
      signal: AbortSignal.timeout(fishTimeout(text)),
    });
    if (!r.ok) {
      const j = await r.json().catch(() => null);
      throw Object.assign(new Error(`fish ${r.status}: ${j?.message || j?.detail || r.statusText || 'error'}`), { status: r.status });
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 200) throw Object.assign(new Error('fish: empty audio'), { status: 502 });
    return buf;
  }
  // model 'auto': the paid model, and the free one when the Fish Audio account has no credit (402)
  async function fish(text, voiceId, speed, format = 'mp3', onProgress = null) {
    const m = config().model;
    const order = m === 'auto' ? ['s3-pro', 's3-pro-free'] : [m];
    let last;
    for (const model of order) {
      try { return { audio: await fishOnce(text, voiceId, speed, model, format, { onProgress }), model }; }
      catch (e) {
        last = e;
        // a model that turns out not to take prosody (Fish may change which ones do): the same request once more without it, at 1x
        if (e.status === 400 && /prosody/i.test(e.message)) {
          try { return { audio: await fishOnce(text, voiceId, speed, model, format, { noProsody: true, onProgress }), model }; } catch (e2) { last = e2; }
        }
        if (last.status !== 402) break;
      }
    }
    throw last;
  }

  // recently made audio, so the Mini App plays it at once (Telegram is asked only for older ones)
  const mem = new Map(); let memBytes = 0;
  const remember = (id, buf) => {
    mem.set(String(id), buf); memBytes += buf.length;
    while (memBytes > 40 * 1048576 && mem.size > 1) { const [k, v] = mem.entries().next().value; mem.delete(k); memBytes -= v.length; }
  };
  async function audioOf(job) {
    const hit = mem.get(String(job.id));
    if (hit) return hit;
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
  const running = new Set();
  // where each customer's generation is: { stage: 'queue' | 'gen' | 'send', pct: 0-100 | null (WAV: Fish gives no progress), at }
  const progress = new Map();
  const setProgress = (uid, p) => progress.set(uid, { ...(progress.get(uid) || {}), ...p, at: Date.now() });
  const progressOf = (uid) => { const p = progress.get(uid); return p && Date.now() - p.at < 35 * 60e3 ? { stage: p.stage, pct: p.pct ?? null } : null; };
  const inFlight = new Set();   // job ids between reserve and done / fail: never swept as "interrupted"
  const sweep = (minutes = 35) => db.ttsFailStale(minutes, [...inFlight]);   // longer than the longest Fish wait (30 min)

  // Make one voice. -> { ok, job, audio, cost, freeChars, balance, quote } | { error: code, ... }
  // codes: off | empty | too_long | busy | running | insufficient | no_voice | failed
  // maxCost: the price the customer was shown; a higher real price (free allowance used up elsewhere meanwhile) is refused, not charged
  async function generate(userId, { text, voiceId = null, speed = null, format = null, source = 'bot', maxCost = null } = {}) {
    if (!enabled()) return { error: 'off' };
    const c = config();
    const clean = cleanText(text);
    // speakable characters only: [emotion] cues are free on the S2 / S3 models that read them; the old S1 model takes (parentheses)
    // and would read [brackets] aloud, so there everything counts
    const chars = c.model === 's1' ? [...clean].length : charCount(clean);
    if (!chars) return { error: 'empty' };
    if (chars > c.max) return { error: 'too_long', max: c.max, chars };
    // free cues must not carry an unlimited payload to Fish (paid by the shop): at most CUE_MAX cues and a raw text at most
    // twice the limit + 500 characters (every cue is <= 50 characters, so honest texts never hit it)
    const cues = cueCount(clean);
    if (cues > CUE_MAX || [...clean].length > c.max * 2 + 500) return { error: 'cues', max: CUE_MAX, cues };
    if (running.has(userId)) return { error: 'running' };
    if (busy()) return { error: 'busy' };
    running.add(userId);   // taken before the first await: two taps arriving together cannot both pass
    try {
      const pf = await prefs(userId);
      const voice = voiceId ? voices().find((v) => v.id === voiceId) : pf.voice;
      if (!voice) return { error: 'no_voice' };
      const sp = SPEEDS.includes(Number(speed)) ? Number(speed) : pf.speed;
      const fmt = FORMATS.includes(format) ? format : pf.format;
      const r = await db.ttsReserve(userId, { text: clean, chars, voiceId: voice.id, voiceName: voice.name || '', speed: sp, model: c.model, format: fmt, source,
        freeDaily: c.freeDaily, price: c.price, dayStart: tashkentDayStart(), exempt: core.isAdmin(userId), maxCost });
      if (r.error === 'price') return { error: 'price', cost: r.cost, balance: r.balance, quote: await quote(userId, chars) };
      if (r.error) return r.error === 'insufficient' ? { error: 'insufficient', cost: r.cost, balance: r.balance, quote: await quote(userId, chars) } : { error: 'failed' };
      inFlight.add(r.job.id);
      try {
        setProgress(userId, { stage: 'queue', pct: fmt === 'mp3' ? 0 : null });
        await slot();
        setProgress(userId, { stage: 'gen' });
        let out;
        try { out = await fish(clean, voice.id, sp, fmt, fmt === 'mp3' ? (pct) => setProgress(userId, { stage: 'gen', pct }) : null); }
        catch (e) {
          const f = await db.ttsFail(r.job.id, e.message).catch(() => null);
          console.error('[tts]', r.job.id, e.message);
          if (e.status === 401 || e.status === 402 || e.status === 400) core.notifyAdmins?.(`🎙 <b>Ovoz yaratilmadi</b> (Fish Audio): <code>${String(e.message).replace(/[<&>]/g, '')}</code>`).catch?.(() => {});
          return { error: 'failed', refunded: f?.refunded || 0, balance: f?.balance ?? r.balance, reason: e.status === 400 ? 'voice' : 'provider' };
        } finally { release(); }
        setProgress(userId, { stage: 'send', pct: fmt === 'mp3' ? 100 : null });
        remember(r.job.id, out.audio);
        const secs = audioSeconds(out.audio, fmt);
        const job = await db.ttsDone(r.job.id, { sizeBytes: out.audio.length, duration: secs, model: out.model })
          || { ...r.job, status: 'ok', size_bytes: out.audio.length, duration: secs };
        return { ok: true, job, audio: out.audio, voice, format: fmt, cost: r.cost, freeChars: r.freeChars, balance: r.balance };
      } finally { inFlight.delete(r.job.id); }
    } catch (e) { progress.delete(userId); throw e; }
    finally { running.delete(userId); if (progress.get(userId)?.stage !== 'send') progress.delete(userId); }   // 'send': the caller clears it after the chat upload
  }

  // admin: voices from the Fish Audio library (own ones with self=true) to pick from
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
    await slot();
    try { return await fish(clean, voiceId, SPEEDS.includes(Number(speed)) ? Number(speed) : 1); } finally { release(); }
  }

  // the voice message in the customer's chat (bot reply and Mini App result): uploaded once, then known by its Telegram file_id
  // "Uz 2 - Assalomu alaykum bugun.mp3": readable in the chat and in the customer's downloads (no characters a file system rejects)
  function fileName(job, format, voiceName = '') {
    // cut by code points, never inside an emoji (a lone surrogate breaks encodeURIComponent of the download name)
    const words = [...String(job?.text || '').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ')].slice(0, 48).join('').trim();
    const base = [String(voiceName || '').replace(/[\\/:*?"<>|]+/g, '').trim(), words].filter(Boolean).join(' - ') || `ovoz-${job?.id}`;
    return `${base}.${format === 'wav' ? 'wav' : 'mp3'}`;
  }
  // The result goes to the customer's chat as a FILE they can save / forward / use in a video editor:
  //   MP3 -> sendAudio (Telegram's music player, with title + performer), WAV -> sendDocument (Telegram plays only MP3 / M4A as audio).
  // If the audio form is refused the same bytes go as a document. Throws only when nothing could be delivered.
  async function sendToChat(chatId, r, { caption = '', reply_markup, reply_to } = {}) {
    if (!tg) return null;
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
  return { progressOf, setProgress, clearProgress, voiceLangs, voicesIn, vLangOf, setVLang, FORMATS, fileName, sweep, sendToChat, errorText, config, enabled, voices, voiceOf, prefs, quote, generate, audioOf, audioUrl, verifyAudio, remember, searchVoices, test, SPEEDS };
}
