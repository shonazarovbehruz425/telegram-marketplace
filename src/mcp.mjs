// MCP server "youtube-plugin": AI apps (Claude, Cursor, ...) make voices with the shop's text-to-speech.
//   POST /mcp            Authorization: Bearer ytp_...      (clients that can send headers)
//   POST /mcp/<ytp_key>                                     (clients that only take a URL, e.g. Claude custom connectors)
// Streamable HTTP transport, stateless, plain JSON answers (no SSE). Protocol: https://modelcontextprotocol.io/specification
// Every customer has one personal key (bot: /mcp); only its SHA-256 is stored. Generations run through core.tts.generate exactly like
// the bot / Mini App (daily free allowance, never money: maxCost 0), source 'mcp', and the file also lands in the customer's bot chat.
// White label: nothing that leaves here names the provider or its model; voices are known by their shop names / short aliases.
import crypto from 'node:crypto';
import { tr } from './i18n.mjs';
import { TAG_GROUPS, cueCount, speakableChars } from './tts-tags.mjs';

export const MCP_NAME = 'youtube-plugin';
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const KEY_RE = /^ytp_[A-Za-z0-9_-]{32}$/;
export const newMcpKey = () => `ytp_${crypto.randomBytes(24).toString('base64url')}`;
export const mcpKeyHash = (k) => crypto.createHash('sha256').update(`mcp-key:${k}`).digest('hex');

// ID3v2.3 tag in front of an MP3: title = the text, artist / album / encoder = youtube-plugin (what players and editors show)
export function id3Tag(title, album = MCP_NAME) {
  const frame = (id, s) => {
    const body = Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(String(s), 'utf16le')]);   // UTF-16 with BOM
    const h = Buffer.alloc(10); h.write(id, 0, 'latin1'); h.writeUInt32BE(body.length, 4);
    return Buffer.concat([h, body]);
  };
  const body = Buffer.concat([frame('TIT2', title || MCP_NAME), frame('TPE1', MCP_NAME), frame('TALB', album || MCP_NAME), frame('TSSE', MCP_NAME)]);
  const n = body.length;
  return Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([3, 0, 0, (n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]), body]);
}

const INLINE_MAX = 12 * 1048576;   // audio up to this size goes inside the answer (base64); bigger ones only as a link
export const tagTitle = (s) => [...String(s || '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 80).join('');
const LANG_NAMES = { uz: 'Uzbek', en: 'English', ru: 'Russian', other: 'Other' };
// the customer is told plainly (in their language) when the characters ran out - none left, or fewer than this text needs
const NO_CHARS = {
  uz: { out: "Hisobingizda belgilar tugadi. Bugungi bepul belgilaringizning hammasi ishlatildi. Belgilar ertaga soat 00:00 da (Toshkent vaqti) yangilanadi.",
    short: (left, need) => `Hisobingizda belgilar yetmaydi: ${left} ta belgi qoldi, bu matnga ${need} ta kerak. Matnni qisqartiring yoki belgilar ertaga soat 00:00 da (Toshkent vaqti) yangilanishini kuting.` },
  en: { out: 'Your account has run out of characters. All of today\'s free characters are used. They renew tomorrow at 00:00 (Tashkent time).',
    short: (left, need) => `Your account does not have enough characters: ${left} left, this text needs ${need}. Shorten the text or wait until they renew tomorrow at 00:00 (Tashkent time).` },
  ru: { out: 'На вашем счёте закончились символы. Все бесплатные символы на сегодня израсходованы. Они обновятся завтра в 00:00 (по Ташкенту).',
    short: (left, need) => `На вашем счёте не хватает символов: осталось ${left}, для этого текста нужно ${need}. Сократите текст или дождитесь обновления завтра в 00:00 (по Ташкенту).` },
};
const RELAY = '\n\n(Tell the user this message as it is, in their language.)';
// a voice's public id: short, stable, unrelated to the provider's id
const aliasOf = (id) => `v_${crypto.createHash('sha256').update(`ytp-voice:${id}`).digest('base64url').slice(0, 10)}`;
export const voiceAlias = aliasOf;   // the same public voice id in the Mini App / website (src/http.mjs): the provider's id never leaves

// how to make the voice expressive: AIs send flat text unless they are told plainly that cues are expected, free and how to place them
const CUE_LIST = TAG_GROUPS.map((g) => `${g.name.en}: ${g.tags.map((t) => `[${t[0]}]`).join(' ')}`).join('; ');
const EMOTION_GUIDE = 'EMOTIONS ARE EXPECTED - without [cues] the voice reads flat and monotone, so ALWAYS direct the delivery with cues unless the user asks for a neutral read. '
  + 'A cue is an English word or short phrase in square brackets, put right BEFORE the words it colours; it is not read aloud and costs NOTHING (cues are not counted as characters). '
  + 'Cues are always English, also inside Uzbek or Russian text. Read the meaning of every sentence and give most sentences a fitting cue - about one cue per 1-2 sentences, change it when the mood changes; '
  + 'mix in sounds and pauses where a person would make them. Cues: ' + CUE_LIST + '. '
  + 'Free-form English also works, e.g. [whispering nervously], [laughing softly], [angry and shouting]. Up to about one cue per 40 characters (at least 60 per text). '
  + 'Example (Uzbek): "[excited] Salom, do\'stlar! [happy] Bugun sizga ajoyib yangilik bor. [break] [whispering] Lekin bu hozircha sir... [laughing] Ha-ha! [calm] Keling, boshlaymiz."';
// a text of a few sentences sent without a single cue: remind the AI right in the result (it reads results, not always descriptions)
const flatHint = (t) => (!cueCount(t) && speakableChars(t) >= 60
  ? '\n\nNote: this text had NO [emotion] cues, so it was read flat. From the next request on, put English cues before the words, e.g. "[excited] ... [sad] ... [break] [whispering] ..." - they are free and make the voice expressive (see generate_voice).'
  : '');
// films / audiobooks with roles: one voice per character in ONE request, the server joins the lines in order
const DIALOGUE_GUIDE = 'SEVERAL CHARACTERS (film or series dubbing, an audiobook with roles, a dialogue, an interview): give EVERY character its OWN voice - '
  + 'send "segments" instead of "text": a list of { "voice": <voice id>, "text": <that line with its [emotion] cues> } in reading order. '
  + 'First call list_voices and cast the roles: a distinct voice for each character matching its gender (male / female / child) and language, '
  + 'and a separate voice for the narrator; keep the SAME voice for the same character all the way through (also across several requests). '
  + 'One audio file comes back with all lines in order; [break] / [long-break] at the start of a line makes a pause between speakers. '
  + 'Only the spoken text counts as characters. Example: segments = [{"voice":"<narrator id>","text":"[calm] Kech tushdi."},'
  + '{"voice":"<female id>","text":"[worried] Qayerda eding?"},{"voice":"<male id>","text":"[sighing] Kechir, ishda qoldim."}].';
const SEGMENTS = {
  type: 'array', minItems: 1, maxItems: 5000,
  description: 'Instead of "text": the lines of a dialogue / film in reading order, every character with its own voice (see the tool description). Do not send "text" together with it.',
  items: { type: 'object', properties: {
    voice: { type: 'string', description: 'The voice id (or name) from list_voices for the character speaking this line.' },
    text: { type: 'string', minLength: 1, description: 'The line, with [emotion] cues before the words they colour.' },
  }, required: ['voice', 'text'], additionalProperties: false },
};
const TEXT_HINT = 'One voice: the text to read aloud (several characters: use "segments" instead) WITH [emotion] cues before the words they colour, e.g. "[happy] Salom! [sad] Afsuski... [break] [excited] Lekin yaxshi xabar bor!" - cues are free and make the voice alive.';

const TOOLS = [
  {
    name: 'list_voices',
    title: 'List voices',
    description: 'Lists the youtube-plugin voices that can read a text aloud. Each voice has an id, a name, a language (uz = Uzbek, en = English, ru = Russian, other), '
      + 'a gender (male / female / child, or unknown) and sometimes a short description of how it sounds. Call this first to pick a voice for generate_voice - '
      + 'e.g. a female Uzbek voice: language "uz" + gender "female". For a film / dialogue, cast ONE distinct voice per character (and one for the narrator) and pass them in generate_voice / start_voice "segments".',
    inputSchema: { type: 'object', properties: {
      language: { type: 'string', enum: ['uz', 'en', 'ru', 'other'], description: 'Only the voices of this language.' },
      gender: { type: 'string', enum: ['male', 'female', 'child'], description: 'Only the voices of this gender.' },
    }, additionalProperties: false },
    annotations: { title: 'List voices', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'generate_voice',
    title: 'Generate voice',
    description: 'Turns a text into speech with a youtube-plugin voice. The result carries the AUDIO FILE ITSELF (audio content, plus a file link for clients that take one) and the file name. '
      + 'Give the user the file, not just links: if you can write files or run commands on the user\'s computer, save the audio (or download download_url) into their Downloads folder under file_name and tell them the full path; '
      + 'otherwise present the attached audio. The file is also sent to the user\'s Telegram chat with the youtube-plugin bot. '
      + EMOTION_GUIDE + ' '
      + DIALOGUE_GUIDE + ' '
      + 'Uses the user\'s free daily characters; long texts take up to a few minutes. '
      + 'SPEED: up to 4 generate_voice calls of one user run AT THE SAME TIME - for several texts (or a long text split into parts) send the calls in parallel instead of one after another. '
      + 'LONG texts (over ~3 000 characters: films, audiobooks): use start_voice + get_voice instead - one call this long may time out in your app.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, description: TEXT_HINT },
        voice: { type: 'string', description: 'Voice id or name from list_voices (pick by language / gender there). Without it the user\'s saved voice is used.' },
        format: { type: 'string', enum: ['mp3', 'wav'], description: 'mp3 (default, small) or wav (uncompressed, for editing).' },
        segments: SEGMENTS,
      },
      additionalProperties: false,
    },
    annotations: { title: 'Generate voice', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'start_voice',
    title: 'Start a long voice',
    description: 'Starts turning a LONG text (a film translation, an audiobook - tens of thousands of characters) into speech and answers at once with a job_id; '
      + 'the server works on it (all voice channels at once, several minutes for a film). Then call get_voice with the job_id about every 20 seconds: '
      + 'it shows the parts done, and when ready it returns the audio file like generate_voice (attached when small enough, else a download link; always the best MP3 quality, 192 kbps). '
      + 'If it stops part-way, start_voice again with the SAME text and voice (or the same segments): finished parts are reused. Up to 4 jobs of one user run at the same time. '
      + 'A whole film with many characters: ONE start_voice with "segments" (a voice per character). ' + EMOTION_GUIDE + ' ' + DIALOGUE_GUIDE,
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, description: TEXT_HINT },
        voice: { type: 'string', description: 'Voice id or name from list_voices. Without it the user\'s saved voice is used.' },
        format: { type: 'string', enum: ['mp3', 'wav'], description: 'mp3 (default, small) or wav (uncompressed: an hour is about 170 MB).' },
        segments: SEGMENTS,
      },
      additionalProperties: false,
    },
    annotations: { title: 'Start a long voice', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'get_voice',
    title: 'Get a started voice',
    description: 'Progress or result of a start_voice job: "running" with the parts done so far (call again in ~20 s), or the finished audio file with its links (as generate_voice returns it), or why it failed.',
    inputSchema: { type: 'object', properties: { job_id: { type: 'string', description: 'The job_id start_voice returned.' } }, required: ['job_id'], additionalProperties: false },
    annotations: { title: 'Get a started voice', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_usage',
    title: 'Usage and limits',
    description: 'Shows how many free characters the user has left today, the daily free amount and the longest text one request may have.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Usage and limits', readOnlyHint: true, openWorldHint: false },
  },
];

export function createMcp({ db, core, limited = () => false }) {
  const tts = core.tts;
  const send = (res, code, obj, extra = {}) => {
    const body = obj === null ? '' : JSON.stringify(obj);
    res.writeHead(code, { ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}), 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body), ...cors, ...extra }).end(body);
  };
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Mcp-Session-Id' };
  const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
  const text = (s, structured, isError = false) => ({ content: [{ type: 'text', text: s }], ...(structured ? { structuredContent: structured } : {}), ...(isError ? { isError: true } : {}) });
  const fail = (s, structured = null) => text(s, structured, true);

  async function readBody(req, limit = 4 * 1048576) {
    let n = 0; const chunks = [];
    for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('too large'), { code: 413 }); chunks.push(c); }
    return Buffer.concat(chunks).toString('utf8');
  }

  const publicVoices = () => tts.voices().map((v) => ({ id: aliasOf(v.id), name: v.name || aliasOf(v.id), language: tts.vLangOf(v), gender: tts.GENDERS.includes(v.gender) ? v.gender : 'unknown',
    ...(v.desc ? { description: v.desc } : {}), default: !!v.default, _id: v.id }));
  function findVoice(q, all = publicVoices()) {
    const s = String(q || '').trim(); if (!s) return null;
    return all.find((v) => v.id === s) || all.find((v) => v.name.toLowerCase() === s.toLowerCase()) || null;
  }
  const abs = (p) => { const base = core.httpsUrl(); return base ? base + p : p; };

  async function usage(uid) {
    const q = await tts.quote(uid, 0);
    return { free_characters_left_today: q.exempt ? null : q.freeLeft, unlimited: !!q.exempt, free_characters_per_day: q.freeDaily, max_characters_per_request: q.max };
  }

  // the error codes of tts.generate -> plain English for the AI (never the provider's own message)
  function genError(r) {
    switch (r.error) {
      case 'off': case 'no_voice': return 'Voice generation is switched off right now. Try again later.';
      case 'empty': return 'The text has nothing to read aloud (only [cues] or spaces).';
      case 'too_long': return `The text is too long: ${r.chars} characters, at most ${r.max} per request. Split it and call generate_voice for each part.`;
      case 'cues': return `Too many [emotion] cues: at most ${r.max} per text.`;
      case 'segments': return `Too many segments: at most ${r.max} lines per request. Split the film into parts (one start_voice per part, same voices).`;
      case 'running': return `${r.max || 4} voices of this user are already being generated at once (the limit). Wait until one is ready, then send the next.`;
      case 'busy': return 'The voice service is busy. Try again in a minute.';
      default: return 'The voice could not be generated. Nothing was charged. Try again in a minute.';
    }
  }

  // ---- results: the file itself + links (shared by generate_voice / get_voice) ----
  const jobs = new Map();   // start_voice jobs of this server: id -> { uid, status, done, total, at, d | r }
  function jobPut(id, e) {
    const now = Date.now();
    for (const [k, x] of jobs) { if (now - x.at > 6 * 3600e3) jobs.delete(k); else if (x.d?.audio && x.doneAt && now - x.doneAt > 30 * 60e3) x.d.audio = null; }   // links stay, big buffers go
    jobs.set(id, e);
  }
  async function toChat(r, user) {
    try { const m = await tts.sendToChat(Number(user.telegram_id), r, { caption: tr(user.lang).tts_caption(r.voice.name || '', r.job.chars, r.cost, r.job.duration, r.format) }); return m ? (m.linkOnly ? 'link' : true) : false; }
    catch (e) { console.error('[mcp send]', r.job.id, e.message); return false; }
  }
  // a failed / refused generation -> the honest reason (free characters in the customer's language; a long text that broke part-way:
  // the same call again reuses the finished parts)
  function genFail(r, user) {
    if (r.error === 'price' || r.error === 'insufficient') {   // never money: the free characters are what is left
      const left = Math.max(0, Number(r.quote?.freeLeft) || 0); const need = Number(r.quote?.chars) || 0;
      const L = NO_CHARS[user.lang] || NO_CHARS.uz;
      return fail(`${left > 0 ? L.short(left, need) : L.out}${RELAY}`, { error: left > 0 ? 'not_enough_characters' : 'no_characters_left', characters_left_today: left, characters_needed: need, renews: 'tomorrow 00:00 Asia/Tashkent' });
    }
    if (r.error === 'failed' && r.resumable?.done) {
      return fail(`The voice stopped after ${r.resumable.done} of ${r.resumable.total} parts (the voice service did not answer). Nothing was charged. `
        + `Call the same tool again with the SAME text and voice: the ${r.resumable.done} finished parts are reused, only the rest is made.`, { error: 'failed', parts_done: r.resumable.done, parts_total: r.resumable.total, resumable: true });
    }
    return fail(genError(r));
  }
  async function deliver(d, user) {
    const uid = Number(user.telegram_id); const job = d.job; const format = d.format === 'wav' ? 'wav' : 'mp3';
    const path = tts.audioUrl(job.id, uid, format, 7 * 24 * 3600);
    const out = {
      ...(d.jobId ? { job_id: d.jobId, status: 'ready' } : {}),
      url: abs(path), download_url: abs(`${path}&dl=1`), format, duration_seconds: Math.round((Number(job.duration) || 0) * 10) / 10,
      characters: job.chars, emotion_cues: cueCount(job.text || ''), voice: d.voiceName || aliasOf(d.voiceKey), voice_id: aliasOf(d.voiceKey), link_valid_days: 7, sent_to_telegram: d.sent === 'link' ? 'download_link' : !!d.sent,
      ...(await usage(uid)),
    };
    const dsec = Math.round(out.duration_seconds);
    const ranOut = !out.unlimited && out.free_characters_left_today === 0 ? `\n\n${(NO_CHARS[user.lang] || NO_CHARS.uz).out}${RELAY}` : '';   // this one used the last characters
    // the file itself: the same bytes the download link serves (an MP3 says youtube-plugin in its tag)
    const fileName = tts.fileName(job, format, d.voiceName);
    const mime = format === 'wav' ? 'audio/wav' : 'audio/mpeg';
    const size = d.audio ? d.audio.length + (format === 'mp3' ? 512 : 0) : Number(job.size_bytes) || 0;
    let bytes = null;
    if (size <= INLINE_MAX) {
      if (d.audio) bytes = format === 'wav' ? d.audio : Buffer.concat([id3Tag(tagTitle(job.text), `${MCP_NAME} · ${d.voiceName || ''}`), d.audio]);
      else if (job.audio_key && core.storage) bytes = await core.storage.getBuffer(job.audio_key).catch(() => null);   // stored = final
      else { const raw = await tts.audioOf(job).catch(() => null); if (raw) bytes = format === 'wav' ? raw : Buffer.concat([id3Tag(tagTitle(job.text), `${MCP_NAME} · ${d.voiceName || ''}`), raw]); }
    }
    const proto = VERSIONS.includes(user.proto) ? user.proto : '2025-03-26';   // no header = 2025-03-26 (the spec's rule)
    const inline = !!bytes && proto >= '2025-03-26' && bytes.length <= INLINE_MAX;   // audio content exists since 2025-03-26
    const realSize = bytes ? bytes.length : Number(job.size_bytes) || size;
    Object.assign(out, { file_name: fileName, size_bytes: realSize, mime_type: mime, audio_attached: inline });
    const mb = realSize >= 1048576 ? `${(realSize / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(realSize / 1024))} KB`;
    const say = `Voice ready: ${fileName} (${Math.floor(dsec / 60)}:${String(dsec % 60).padStart(2, '0')}, ${out.voice}, ${format.toUpperCase()}, ${mb}).\n`
      + (inline ? 'The audio file is attached to this result. ' : 'The file is too large to attach; ')
      + `Deliver the FILE to the user, not just links: if you can write files or run commands on the user's computer, save it to their Downloads folder as "${fileName}" (download: ${out.download_url}) and tell them the full path; otherwise ${inline ? 'present the attached audio' : 'give them the download link'}.\n`
      + `Play: ${out.url}\nDownload: ${out.download_url}\n`
      + (d.sent === 'link' ? "It is over 50 MB (Telegram's limit for bots), so the user's Telegram chat got a website download button instead of the file. " : d.sent ? "The file was also sent to the user's Telegram chat. " : realSize > 49 * 1048576 ? 'It is too big for Telegram (over 50 MB) - use the download link. ' : '')
      + `The links work for 7 days.${flatHint(job.text || '')}${ranOut}`;
    const res = text(say, out);
    if (inline) res.content.push({ type: 'audio', data: bytes.toString('base64'), mimeType: mime });
    if (proto >= '2025-06-18') res.content.push({ type: 'resource_link', uri: out.download_url, name: fileName, title: fileName, mimeType: mime, size: realSize, description: `youtube-plugin voice (${out.voice})` });
    return res;
  }

  async function callTool(name, args, user) {
    const uid = Number(user.telegram_id);
    if (!tts.enabled()) return fail('Voice generation is switched off right now. Try again later.');
    // the mandatory channels of the shop apply here too
    const g = await core.gate(uid).catch(() => ({ open: true }));
    if (!g.open) return fail(`First join the channel(s): ${g.channels.filter((c) => !c.done).map((c) => `${c.title} ${c.url}`).join(', ')}. Then call the tool again.`);

    if (name === 'list_voices') {
      const lang = ['uz', 'en', 'ru', 'other'].includes(args.language) ? args.language : null;
      const gender = tts.GENDERS.includes(args.gender) ? args.gender : null;
      const vs = publicVoices().filter((v) => (!lang || v.language === lang) && (!gender || v.gender === gender)).map(({ _id, ...v }) => v);
      if (!vs.length) return text(`No ${[gender, lang ? LANG_NAMES[lang] : ''].filter(Boolean).join(' ')} voices yet.`.replace(/\s+/g, ' '), { voices: [] });
      const lines = vs.map((v) => `- ${v.name} (id: ${v.id}, ${LANG_NAMES[v.language] || v.language}, ${v.gender})${v.description ? ` - ${v.description}` : ''}${v.default ? ' [default]' : ''}`);
      return text(`${vs.length} voice(s):\n${lines.join('\n')}`, { voices: vs });
    }

    if (name === 'get_usage') {
      const u = await usage(uid);
      if (!u.unlimited && !u.free_characters_left_today) return text(`${(NO_CHARS[user.lang] || NO_CHARS.uz).out}${RELAY}`, u);
      return text(u.unlimited ? `Unlimited. At most ${u.max_characters_per_request} characters per request.`
        : `${u.free_characters_left_today} free characters left today (of ${u.free_characters_per_day} per day). At most ${u.max_characters_per_request} characters per request.`, u);
    }

    if (name === 'generate_voice' || name === 'start_voice') {
      // several characters: segments = [{ voice, text }] (every line its own voice) instead of text
      let segments = null;
      if (args.segments !== undefined && args.segments !== null) {
        if (args.text !== undefined && args.text !== null && String(args.text).trim()) return fail('Send either "text" (one voice) or "segments" (a voice per character), not both.');
        if (!Array.isArray(args.segments) || !args.segments.length) return fail('"segments" must be a non-empty list of { "voice": <id>, "text": <line> }.');
        if (args.segments.length > 5000) return fail('Too many segments: at most 5000 lines per request. Split the film into parts (one start_voice per part, same voices).');
        const all = publicVoices(); segments = [];
        for (const [i, sg] of args.segments.entries()) {
          if (!sg || typeof sg !== 'object' || typeof sg.text !== 'string' || typeof sg.voice !== 'string' || !sg.voice.trim()) return fail(`segments[${i}] needs "voice" (an id from list_voices) and "text".`);
          const v = findVoice(sg.voice, all);
          if (!v) return fail(`segments[${i}]: unknown voice "${sg.voice.slice(0, 60)}". Call list_voices for the ids.`);
          segments.push({ voiceId: v._id, text: sg.text });
        }
      } else if (typeof args.text !== 'string' || !args.text.trim()) return fail('"text" is required (or "segments": a voice per character).');
      if (args.format !== undefined && !['mp3', 'wav'].includes(args.format)) return fail('"format" must be "mp3" or "wav".');
      let voiceId = null;
      if (args.voice !== undefined && args.voice !== null && String(args.voice).trim()) {
        const v = findVoice(args.voice);
        if (!v) return fail(`Unknown voice "${String(args.voice).slice(0, 60)}". Call list_voices for the ids.`);
        voiceId = v._id;
      }
      if (limited(`mcp-gen:${uid}`, 30, 60000)) return fail('Too many requests. Wait a minute.');
      // maxCost 0: an AI never spends the customer's money, only the free allowance
      const opts = { text: segments ? '' : args.text, voiceId, segments, format: args.format || null, source: 'mcp', maxCost: 0 };
      if (name === 'generate_voice') {
        const r = await tts.generate(uid, opts);
        if (!r.ok) return genFail(r, user);
        const sent = await toChat(r, user);
        return deliver({ job: r.job, voiceName: r.voice.name, voiceKey: r.voice.id, format: r.format, audio: r.audio, sent }, user);
      }
      // start_voice: answers as soon as the job is reserved; the generation goes on here, get_voice reads its progress / result
      const holder = { id: null }; let first; const firstP = new Promise((ok) => { first = ok; });
      tts.generate(uid, {
        ...opts,
        onReserved: (job) => { holder.id = String(job.id); jobPut(holder.id, { uid, status: 'running', done: 0, total: 0, at: Date.now(), chars: job.chars }); first({ job }); },
        onProgress: (p) => { const e = jobs.get(holder.id); if (e) { e.done = p.done; e.total = p.total; } },
      }).then(async (r) => {
        if (!holder.id) return first({ r });
        const e = jobs.get(holder.id); if (!e) return;
        if (!r.ok) { Object.assign(e, { status: 'failed', r: { error: r.error, resumable: r.resumable || null }, doneAt: Date.now() }); return; }
        const sent = await toChat(r, user);
        Object.assign(e, { status: 'ok', doneAt: Date.now(), d: { job: r.job, voiceName: r.voice.name, voiceKey: r.voice.id, format: r.format, audio: r.audio.length <= INLINE_MAX ? r.audio : null, sent } });
      }).catch((err) => {
        console.error('[mcp start]', err);
        if (!holder.id) first({ err }); else { const e = jobs.get(holder.id); if (e) Object.assign(e, { status: 'failed', r: { error: 'failed' }, doneAt: Date.now() }); }
      });
      const f = await firstP;
      if (f.err) return fail('The voice could not be started. Try again in a minute.');
      if (f.r) return genFail(f.r, user);
      const id = String(f.job.id);
      return text(`Started: job_id ${id} (${f.job.chars} characters). It runs on the server now - call get_voice with job_id "${id}" about every 20 seconds until it is ready `
        + `(a film takes a few minutes). You may start up to 4 jobs at the same time.${flatHint(segments ? segments.map((x) => x.text).join(' ') : args.text)}`, { job_id: id, status: 'running', characters: f.job.chars, check_every_seconds: 20 });
    }

    if (name === 'get_voice') {
      const id = String(args.job_id ?? '').trim();
      if (!/^\d{1,15}$/.test(id)) return fail('"job_id" (from start_voice) is required.');
      const e = jobs.get(id);
      if (e && e.uid === uid) {
        if (e.status === 'running') {
          const secs = Math.round((Date.now() - e.at) / 1000);
          return text(`Still generating: ${e.done}/${e.total || '?'} parts ready after ${secs} s. Call get_voice again in about 20 seconds.`, { job_id: id, status: 'running', parts_done: e.done, parts_total: e.total || null, seconds: secs });
        }
        if (e.status === 'failed') return genFail(e.r, user);
        return deliver({ ...e.d, jobId: id }, user);
      }
      // not in this server's memory (an older job / a restart): the database knows how it ended
      const job = await db.ttsGet(Number(id));
      if (!job || Number(job.user_id) !== uid || job.source !== 'mcp') return fail(`Unknown job_id "${id}".`);
      if (job.status === 'pending') return text('Still generating. Call get_voice again in about 20 seconds.', { job_id: id, status: 'running' });
      if (job.status === 'failed') return genFail({ error: 'failed', resumable: null }, user);
      return deliver({ job, voiceName: job.voice_name, voiceKey: job.voice_id, format: job.format, audio: null, sent: !!job.file_id, jobId: id }, user);
    }
    return null;
  }

  async function handleOne(msg, user) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && (msg.result !== undefined || msg.error !== undefined)) return null;   // a response from the client: nothing to answer
      return rpcErr(msg?.id, -32600, 'Invalid request');
    }
    const { id, method } = msg; const params = msg.params || {};
    const note = id === undefined || id === null;   // notifications get no answer
    let r;
    switch (method) {
      case 'initialize': {
        const want = String(params.protocolVersion || '');
        r = ok(id, {
          protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_NAME, title: 'YouTube Plugin', version: '1.0.0' },
          instructions: 'youtube-plugin turns text into natural speech. Use list_voices to choose a voice (Uzbek, English, Russian ...), then generate_voice with the text; '
            + 'up to 4 generate_voice calls run at the same time, so send several texts in parallel to finish sooner; '
            + 'for long texts (films, audiobooks) use start_voice and poll get_voice; '
            + 'get_usage shows the free characters left today. ' + EMOTION_GUIDE + ' ' + DIALOGUE_GUIDE,
        });
        break;
      }
      case 'ping': r = ok(id, {}); break;
      case 'tools/list': r = ok(id, { tools: TOOLS }); break;
      case 'tools/call': {
        const name = params.name; const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        if (!TOOLS.some((x) => x.name === name)) { r = rpcErr(id, -32602, `Unknown tool: ${String(name).slice(0, 60)}`); break; }
        try { r = ok(id, await callTool(name, args, user)); }
        catch (e) { console.error('[mcp]', name, e); r = ok(id, fail('Something went wrong. Try again in a minute.')); }
        break;
      }
      default:
        if (method.startsWith('notifications/')) return null;
        r = rpcErr(id, -32601, `Method not found: ${method.slice(0, 60)}`);
    }
    return note ? null : r;
  }

  // -> true when the request was for /mcp
  async function handle(req, res, url) {
    const m = /^\/mcp(?:\/(ytp_[A-Za-z0-9_-]+))?\/?$/.exec(url.pathname);
    if (!m) return false;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version', 'Access-Control-Max-Age': '86400' }).end();
      return true;
    }
    if (req.method !== 'POST') { send(res, 405, rpcErr(null, -32000, 'Use POST (this server has no event stream)'), { Allow: 'POST, OPTIONS' }); return true; }
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1] || '';
    const key = m[1] || bearer;
    const xs = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);   // the last entry: set by our proxy, not the client
    if (limited(`mcp-ip:${xs[xs.length - 1] || req.socket.remoteAddress}`, 300, 60000)) { send(res, 429, rpcErr(null, -32000, 'Too many requests')); return true; }
    const user = KEY_RE.test(key) ? await db.mcpKeyUser(mcpKeyHash(key)) : null;
    if (!user || user.is_blocked) {
      send(res, 401, rpcErr(null, -32001, 'Invalid or missing youtube-plugin key. Get your personal key in the youtube-plugin Telegram bot with the /mcp command.'), { 'WWW-Authenticate': `Bearer realm="${MCP_NAME}"` });
      return true;
    }
    if (limited(`mcp:${user.telegram_id}`, 120, 60000)) { send(res, 429, rpcErr(null, -32000, 'Too many requests')); return true; }
    user.proto = String(req.headers['mcp-protocol-version'] || '');   // which content types this client understands
    let msg;
    try { msg = JSON.parse(await readBody(req)); }
    catch (e) { send(res, e.code === 413 ? 413 : 400, rpcErr(null, -32700, e.code === 413 ? 'Request too large' : 'Parse error')); return true; }
    if (Array.isArray(msg)) {   // a batch (2025-03-26 clients)
      if (!msg.length) { send(res, 400, rpcErr(null, -32600, 'Empty batch')); return true; }
      const out = (await Promise.all(msg.slice(0, 20).map((x) => handleOne(x, user)))).filter(Boolean);
      if (!out.length) send(res, 202, null); else send(res, 200, out);
      return true;
    }
    const out = await handleOne(msg, user);
    if (!out) send(res, 202, null); else send(res, 200, out);
    return true;
  }

  return { handle, TOOLS };
}
