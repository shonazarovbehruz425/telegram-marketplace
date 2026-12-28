// MCP server "youtube-plugin": AI apps (Claude, Cursor, ...) make voices with the shop's text-to-speech.
//   POST /mcp            Authorization: Bearer ytp_...      (clients that can send headers)
//   POST /mcp/<ytp_key>                                     (clients that only take a URL, e.g. Claude custom connectors)
// Streamable HTTP transport, stateless, plain JSON answers (no SSE). Protocol: https://modelcontextprotocol.io/specification
// Every customer has one personal key (bot: /mcp); only its SHA-256 is stored. Generations run through core.tts.generate exactly like
// the bot / Mini App (daily free allowance, never money: maxCost 0), source 'mcp', and the file also lands in the customer's bot chat.
// White label: nothing that leaves here names the provider or its model; voices are known by their shop names / short aliases.
import crypto from 'node:crypto';
import { tr } from './i18n.mjs';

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

const TOOLS = [
  {
    name: 'list_voices',
    title: 'List voices',
    description: 'Lists the youtube-plugin voices that can read a text aloud. Each voice has an id, a name and a language (uz = Uzbek, en = English, ru = Russian, other). Call this first to pick a voice for generate_voice.',
    inputSchema: { type: 'object', properties: { language: { type: 'string', enum: ['uz', 'en', 'ru', 'other'], description: 'Only the voices of this language.' } }, additionalProperties: false },
    annotations: { title: 'List voices', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'generate_voice',
    title: 'Generate voice',
    description: 'Turns a text into speech with a youtube-plugin voice. The result carries the AUDIO FILE ITSELF (audio content, plus a file link for clients that take one) and the file name. '
      + 'Give the user the file, not just links: if you can write files or run commands on the user\'s computer, save the audio (or download download_url) into their Downloads folder under file_name and tell them the full path; '
      + 'otherwise present the attached audio. The file is also sent to the user\'s Telegram chat with the youtube-plugin bot. '
      + 'Emotions: put a cue in square brackets before the words it applies to, e.g. "[happy] Hello! [whispering] This is a secret." Common cues: [happy] [excited] [sad] [calm] [angry] [whispering] [laughing] [break]. '
      + 'Uses the user\'s free daily characters; long texts take up to a few minutes. '
      + 'SPEED: up to 4 generate_voice calls of one user run AT THE SAME TIME - for several texts (or a long text split into parts) send the calls in parallel instead of one after another.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, description: 'The text to read aloud (with optional [emotion] cues).' },
        voice: { type: 'string', description: 'Voice id or name from list_voices. Without it the user\'s saved voice is used.' },
        format: { type: 'string', enum: ['mp3', 'wav'], description: 'mp3 (default, small) or wav (uncompressed, for editing).' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { title: 'Generate voice', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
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

  const publicVoices = () => tts.voices().map((v) => ({ id: aliasOf(v.id), name: v.name || aliasOf(v.id), language: tts.vLangOf(v), default: !!v.default, _id: v.id }));
  function findVoice(q) {
    const s = String(q || '').trim(); if (!s) return null;
    const all = publicVoices();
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
      case 'running': return `${r.max || 4} voices of this user are already being generated at once (the limit). Wait until one is ready, then send the next.`;
      case 'busy': return 'The voice service is busy. Try again in a minute.';
      default: return 'The voice could not be generated. Nothing was charged. Try again in a minute.';
    }
  }

  async function callTool(name, args, user) {
    const uid = Number(user.telegram_id);
    if (!tts.enabled()) return fail('Voice generation is switched off right now. Try again later.');
    // the mandatory channels of the shop apply here too
    const g = await core.gate(uid).catch(() => ({ open: true }));
    if (!g.open) return fail(`First join the channel(s): ${g.channels.filter((c) => !c.done).map((c) => `${c.title} ${c.url}`).join(', ')}. Then call the tool again.`);

    if (name === 'list_voices') {
      const lang = ['uz', 'en', 'ru', 'other'].includes(args.language) ? args.language : null;
      const vs = publicVoices().filter((v) => !lang || v.language === lang).map(({ _id, ...v }) => v);
      if (!vs.length) return text(lang ? `No ${LANG_NAMES[lang]} voices yet.` : 'No voices yet.', { voices: [] });
      const lines = vs.map((v) => `- ${v.name} (id: ${v.id}, ${LANG_NAMES[v.language] || v.language})${v.default ? ' [default]' : ''}`);
      return text(`${vs.length} voice(s):\n${lines.join('\n')}`, { voices: vs });
    }

    if (name === 'get_usage') {
      const u = await usage(uid);
      if (!u.unlimited && !u.free_characters_left_today) return text(`${(NO_CHARS[user.lang] || NO_CHARS.uz).out}${RELAY}`, u);
      return text(u.unlimited ? `Unlimited. At most ${u.max_characters_per_request} characters per request.`
        : `${u.free_characters_left_today} free characters left today (of ${u.free_characters_per_day} per day). At most ${u.max_characters_per_request} characters per request.`, u);
    }

    if (name === 'generate_voice') {
      if (typeof args.text !== 'string' || !args.text.trim()) return fail('"text" is required.');
      if (args.format !== undefined && !['mp3', 'wav'].includes(args.format)) return fail('"format" must be "mp3" or "wav".');
      let voiceId = null;
      if (args.voice !== undefined && args.voice !== null && String(args.voice).trim()) {
        const v = findVoice(args.voice);
        if (!v) return fail(`Unknown voice "${String(args.voice).slice(0, 60)}". Call list_voices for the ids.`);
        voiceId = v._id;
      }
      if (limited(`mcp-gen:${uid}`, 30, 60000)) return fail('Too many requests. Wait a minute.');
      // maxCost 0: an AI never spends the customer's money, only the free allowance
      const r = await tts.generate(uid, { text: args.text, voiceId, format: args.format || null, source: 'mcp', maxCost: 0 });
      if (!r.ok) {
        if (r.error === 'price' || r.error === 'insufficient') {   // never money: the free characters are what is left
          const left = Math.max(0, Number(r.quote?.freeLeft) || 0); const need = Number(r.quote?.chars) || 0;
          const L = NO_CHARS[user.lang] || NO_CHARS.uz;
          return fail(`${left > 0 ? L.short(left, need) : L.out}${RELAY}`, { error: left > 0 ? 'not_enough_characters' : 'no_characters_left', characters_left_today: left, characters_needed: need, renews: 'tomorrow 00:00 Asia/Tashkent' });
        }
        return fail(genError(r));
      }
      const t = tr(user.lang);
      try { await tts.sendToChat(uid, r, { caption: t.tts_caption(r.voice.name || '', r.job.chars, r.cost, r.job.duration, r.format) }); }
      catch (e) { console.error('[mcp send]', r.job.id, e.message); }
      const path = tts.audioUrl(r.job.id, uid, r.format, 7 * 24 * 3600);
      const out = {
        url: abs(path), download_url: abs(`${path}&dl=1`), format: r.format, duration_seconds: Math.round((Number(r.job.duration) || 0) * 10) / 10,
        characters: r.job.chars, voice: r.voice.name || aliasOf(r.voice.id), voice_id: aliasOf(r.voice.id), link_valid_days: 7, sent_to_telegram: true,
        ...(await usage(uid)),
      };
      const d = Math.round(out.duration_seconds);
      const ranOut = !out.unlimited && out.free_characters_left_today === 0 ? `\n\n${(NO_CHARS[user.lang] || NO_CHARS.uz).out}${RELAY}` : '';   // this one used the last characters
      // the file itself: the same bytes the download link serves (an MP3 says youtube-plugin in its tag)
      const fileName = tts.fileName(r.job, r.format, r.voice.name);
      const mime = r.format === 'wav' ? 'audio/wav' : 'audio/mpeg';
      const bytes = r.format === 'wav' ? r.audio : Buffer.concat([id3Tag(tagTitle(r.job.text), `${MCP_NAME} · ${r.voice.name || ''}`), r.audio]);
      const proto = VERSIONS.includes(user.proto) ? user.proto : '2025-03-26';   // no header = 2025-03-26 (the spec's rule)
      const inline = proto >= '2025-03-26' && bytes.length <= INLINE_MAX;   // audio content exists since 2025-03-26
      Object.assign(out, { file_name: fileName, size_bytes: bytes.length, mime_type: mime, audio_attached: inline });
      const say = `Voice ready: ${fileName} (${Math.floor(d / 60)}:${String(d % 60).padStart(2, '0')}, ${out.voice}, ${out.format.toUpperCase()}, ${Math.max(1, Math.round(bytes.length / 1024))} KB).\n`
        + (inline ? 'The audio file is attached to this result. ' : 'The file is too large to attach; ')
        + `Deliver the FILE to the user, not just links: if you can write files or run commands on the user's computer, save it to their Downloads folder as "${fileName}" (download: ${out.download_url}) and tell them the full path; otherwise ${inline ? 'present the attached audio' : 'give them the download link'}.\n`
        + `Play: ${out.url}\nDownload: ${out.download_url}\nThe file was also sent to the user's Telegram chat. The links work for 7 days.${ranOut}`;
      const res = text(say, out);
      if (inline) res.content.push({ type: 'audio', data: bytes.toString('base64'), mimeType: mime });
      if (proto >= '2025-06-18') res.content.push({ type: 'resource_link', uri: out.download_url, name: fileName, title: fileName, mimeType: mime, size: bytes.length, description: `youtube-plugin voice (${out.voice})` });
      return res;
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
            + 'put [emotion] cues like [happy] or [whispering] before words to change how they are read. get_usage shows the free characters left today.',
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
    if (limited(`mcp-ip:${req.headers['x-forwarded-for'] || req.socket.remoteAddress}`, 300, 60000)) { send(res, 429, rpcErr(null, -32000, 'Too many requests')); return true; }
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
