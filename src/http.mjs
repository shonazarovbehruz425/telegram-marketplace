import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { tr, isLang } from './i18n.mjs';
import { esc, fmt } from './util.mjs';
import { tagCatalog } from './tts-tags.mjs';
import { createMcp, id3Tag, tagTitle, MCP_NAME, newMcpKey, mcpKeyHash, voiceAlias } from './mcp.mjs';
import { WS_COOKIE, WS_DAYS } from './weblogin.mjs';

// what the Mini App may report (anything else is ignored)
const TRACK_NAMES = new Set(['open', 'view', 'product', 'play', 'buy', 'pay_opt', 'filter', 'search', 'topup_open', 'topup_pay', 'promo_try', 'promo_ok', 'lang',
  'lang_gate', 'share', 'ref_copy', 'phone', 'fullscreen', 'faq', 'hist_all', 'dl', 'send_bot', 'id_copy', 'section', 'item_view', 'item_copy',
  'tts_gen', 'tts_voice', 'tts_play', 'tts_dl', 'tts_tag', 'tts_vlang', 'ref_join', 'ref_join_ok', 'ref_open', 'ref_later', 'gate_show', 'gate_ok', 'gate_open', 'mcp_key', 'mcp_del', 'mcp_promo']);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webmanifest': 'application/manifest+json',
};

export function verifyInitData(initData, botToken, maxAgeSec = 86400) {
  if (!initData || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calc = crypto.createHmac('sha256', secret).update(check).digest('hex');
  const a = Buffer.from(calc, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const age = Math.floor(Date.now() / 1000) - Number(params.get('auth_date') || 0);
  if (!(age >= 0 && age <= maxAgeSec)) return null;
  try { const u = JSON.parse(params.get('user') || ''); return u?.id ? u : null; } catch { return null; }
}

export function serveFile(req, res, file, { type, name, cache = 'no-store' } = {}) {
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404).end('Not found'); return; }
  const size = st.size;
  const headers = { 'Content-Type': type || MIME[path.extname(file)] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' };
  if (name) headers['Content-Disposition'] = `attachment; filename="${name.replace(/[^\w.\-+]/g, '_')}"`;
  let start = 0;
  let end = size - 1;
  let status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; } else { start = Math.max(0, size - Number(m[2])); }
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end(); return; }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  pipeline(fs.createReadStream(file, { start, end }), res).catch(() => res.destroy());
}

// small text assets: gzip once (cached by mtime), ETag + 304 so revalidation costs nothing on slow phones
const zcache = new Map();
const TEXTY = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);
// build id = hash of the Mini App's own files; index.html points to /app.js?v=<id> so a phone that cached an old script can never keep it
function buildId(dir) {
  try { return crypto.createHash('sha1').update(['index.html', 'app.js', 'i18n.js', 'style.css'].map((f) => { const t = fs.statSync(path.join(dir, f)); return `${t.size}:${Math.floor(t.mtimeMs)}`; }).join('|')).digest('hex').slice(0, 8); }
  catch { return '0'; }
}
function serveStatic(req, res, file) {
  const ext = path.extname(file);
  if (!TEXTY.has(ext)) return serveFile(req, res, file, { cache: 'no-cache' });
  const st = fs.statSync(file);
  const isIndex = path.basename(file) === 'index.html' && path.basename(path.dirname(file)) !== 'admin';
  const bid = isIndex ? buildId(path.dirname(file)) : '';
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}${bid}"`;
  const base = { 'Content-Type': MIME[ext], 'Cache-Control': isIndex ? 'no-store' : 'no-cache', ETag: etag, 'X-Content-Type-Options': 'nosniff', Vary: 'Accept-Encoding' };
  if (!isIndex && req.headers['if-none-match'] === etag) return res.writeHead(304, base).end();
  let ent = zcache.get(file);
  if (!ent || ent.etag !== etag) {
    let raw = fs.readFileSync(file);
    if (isIndex) raw = Buffer.from(raw.toString('utf8').replace('href="/style.css"', `href="/style.css?v=${bid}"`).replace('src="/app.js"', `src="/app.js?v=${bid}"`).replace('src="/i18n.js"', `src="/i18n.js?v=${bid}"`).replace('__BUILD__', bid));
    ent = { etag, raw, gz: raw.length > 600 ? zlib.gzipSync(raw, { level: 9 }) : null }; zcache.set(file, ent);
  }
  const useGz = ent.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const body = useGz ? ent.gz : ent.raw;
  res.writeHead(200, { ...base, ...(useGz ? { 'Content-Encoding': 'gzip' } : {}), 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}
// JSON answers over 1.5 KB are gzipped when the client allows it (the state payload is polled every 5 s)
function jsonZ(req, res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
  if (body.length > 1536 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const z = zlib.gzipSync(body, { level: 6 });
    return res.writeHead(code, { ...h, 'Content-Encoding': 'gzip', 'Content-Length': z.length }).end(z);
  }
  return res.writeHead(code, { ...h, 'Content-Length': body.length }).end(body);
}

const json = (res, code, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) }).end(body);
};

async function readJson(req, limit = 65536) {
  let n = 0;
  const chunks = [];
  for await (const c of req) { n += c.length; if (n > limit) throw new Error('too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return {}; }
}

export function createHttp({ db, core, bot, env, root, admin }) {
  const pub = path.join(root, 'public');
  const sampleMem = new Map();   // stored voice samples (small): key -> bytes
  const buckets = new Map();
  const touchCache = new Map();
  setInterval(() => { const old = Date.now() - 600000; for (const [k, v] of touchCache) if (v.t < old) touchCache.delete(k); }, 60000).unref();
  const limited = (key, max = 120, windowMs = 60000) => {
    const now = Date.now();
    const b = buckets.get(key) || { n: 0, t: now };
    if (now - b.t > windowMs) { b.n = 0; b.t = now; }
    b.n++;
    buckets.set(key, b);
    return b.n > max;
  };
  setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.t > 120000) buckets.delete(k); }, 60000).unref();
  const mcp = createMcp({ db, core, limited });
  const mcpBase = () => { const b = core.httpsUrl(); return b ? `${b}/mcp` : ''; };
  // ---- white label for the Mini App / website: voices go out under a short alias (v_...), their samples / logos through THIS server
  // (/tts-vs/<alias>, /tts-vc/<alias>), so nothing in the browser (ids, addresses, files) names the voice provider ----
  const aliasMap = () => { const m = new Map(); for (const v of core.tts.voices()) m.set(voiceAlias(v.id), v); return m; };
  // an alias (or, from an app opened before this change, the real id) -> the voice id, else null
  const voiceFrom = (x) => { if (x === null || x === undefined || x === '') return null; const s = String(x); const v = aliasMap().get(s) || core.tts.voices().find((y) => y.id === s); return v ? v.id : undefined; };
  const assetVer = (u) => crypto.createHash('sha1').update(String(u || '')).digest('hex').slice(0, 8);
  const servable = (u) => /^https:\/\//i.test(u || '') || /^https?:\/\/[^/]+\/tts-(?:sample|cover)\/[A-Za-z0-9_-]{8,64}\.\w{3,4}(\?v=\d{1,16})?$/i.test(u || '');   // https, or our own stored file
  const sampleLink = (v) => (servable(v.sample) ? `/tts-vs/${voiceAlias(v.id)}?v=${assetVer(v.sample)}` : '');
  const coverLink = (v) => (servable(v.cover) ? `/tts-vc/${voiceAlias(v.id)}?v=${assetVer(v.cover)}` : '');
  // fetched once from wherever the admin's link points (bounded, 24 h), then served from memory with byte ranges
  const extMem = new Map(); let extBytes = 0; const extLoad = new Map();
  const EXT_MAX_ONE = 12 * 1048576, EXT_MAX = 64 * 1048576, EXT_TTL = 24 * 3600e3;
  async function extAsset(u) {
    const hit = extMem.get(u);
    if (hit && Date.now() - hit.at < EXT_TTL) { extMem.delete(u); extMem.set(u, hit); return hit; }
    if (extLoad.has(u)) return extLoad.get(u);
    const p = (async () => {
      const r = await fetch(u, { signal: AbortSignal.timeout(15000), redirect: 'follow' }).catch(() => null);
      if (!r?.ok) return null;
      const len = Number(r.headers.get('content-length') || 0); if (len > EXT_MAX_ONE) return null;
      const buf = Buffer.from(await r.arrayBuffer()); if (!buf.length || buf.length > EXT_MAX_ONE) return null;
      const type = String(r.headers.get('content-type') || '').split(';')[0].trim();
      const e = { buf, type: /^(audio|image)\//.test(type) ? type : (/\.(png)(\?|$)/i.test(u) ? 'image/png' : /\.(jpe?g)(\?|$)/i.test(u) ? 'image/jpeg' : /\.(webp)(\?|$)/i.test(u) ? 'image/webp' : 'audio/mpeg'), at: Date.now() };
      if (hit) { extBytes -= hit.buf.length; extMem.delete(u); }
      extMem.set(u, e); extBytes += buf.length;
      while (extBytes > EXT_MAX && extMem.size > 1) { const [k, v] = extMem.entries().next().value; extMem.delete(k); extBytes -= v.buf.length; }
      return e;
    })().finally(() => extLoad.delete(u));
    extLoad.set(u, p);
    return p;
  }
  function sendBytes(req, res, buf, type, cache = 'public, max-age=86400') {
    const size = buf.length; let start = 0, end = size - 1, status = 200;
    const h = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' };
    const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (rg && (rg[1] || rg[2])) {   // iOS / Safari will not play audio without byte ranges
      if (rg[1]) { start = Number(rg[1]); end = rg[2] ? Math.min(Number(rg[2]), size - 1) : size - 1; } else start = Math.max(0, size - Number(rg[2]));
      if (start > end || start >= size) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      status = 206; h['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    h['Content-Length'] = end - start + 1;
    res.writeHead(status, h);
    return res.end(req.method === 'HEAD' ? undefined : buf.subarray(start, end + 1));
  }
  // one voice's own stored sample / logo (admin panel) by the voice id -> bytes, else null
  async function storedAsset(kind, id) {
    let all = {}; try { all = JSON.parse(db.getSetting(kind === 'cover' ? 'tts_covers' : 'tts_samples') || '{}') || {}; } catch { /* none */ }
    const meta = all[id]; if (!meta) return null;
    let buf = sampleMem.get(meta.key);
    if (!buf) { buf = await core.storage.getBuffer(meta.key).catch(() => null); if (!buf) return null; if (buf.length <= 3 * 1048576) sampleMem.set(meta.key, buf); }
    return { buf, type: { mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[meta.ext] || 'application/octet-stream' };
  }

  async function mcpState(uid) {
    const k = await db.mcpKeyInfo(uid);
    return { on: !!mcpBase() && core.tts.enabled(), has: !!k, uses: k?.uses || 0, created: Number(k?.created) || 0, used: Number(k?.used) || 0, base: mcpBase() };
  }

  // ---- the Mini App as a website (src/weblogin.mjs): the session cookie, set after the customer approved the sign-in in the bot ----
  const cookieOf = (req, name) => { for (const p of String(req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0 && p.slice(0, i).trim() === name) return decodeURIComponent(p.slice(i + 1).trim()); } return ''; };
  const httpsReq = (req) => req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted;
  const wsCookie = (req, v, maxAge) => `${WS_COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${httpsReq(req) ? '; Secure' : ''}`;
  // the visitor's address as OUR proxy saw it (Caddy / Render): the LAST X-Forwarded-For entry - everything left of it is whatever the
  // client sent and may be faked freely (a limit keyed on it could be dodged by changing the header)
  const clientIp = (req) => { const xs = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean); return xs[xs.length - 1] || req.socket.remoteAddress || 'ip'; };
  async function webAuth(req, res, url) {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
    if (req.headers['x-web'] !== '1') return json(res, 403, { error: 'forbidden' });   // our own page only (a custom header needs CORS, which is not offered)
    if (url.pathname === '/auth/tg/start') {
      if (limited(`wl-ip:${clientIp(req)}`, 20, 10 * 60e3)) return json(res, 429, { error: tr(null).e_many });
      if (!bot.me?.username) return json(res, 503, { error: tr(null).e_open_tg });
      const s = core.web.start({ ua: req.headers['user-agent'] });
      if (!s) return json(res, 503, { error: tr(null).e_many });
      return json(res, 200, { poll: s.poll, code: s.code, expiresIn: s.expiresIn, link: `https://t.me/${bot.me.username}?start=wl_${s.token}`, bot: bot.me.username });
    }
    if (url.pathname === '/auth/tg/poll') {
      if (limited(`wl-poll:${clientIp(req)}`, 120, 60e3)) return json(res, 429, { status: 'pending' });
      const body = await readJson(req, 4096);
      const r = await core.web.claim(typeof body.poll === 'string' ? body.poll : '');
      if (r.status !== 'ok') return json(res, 200, { status: r.status });
      res.setHeader('Set-Cookie', wsCookie(req, r.sid, WS_DAYS * 86400));
      return json(res, 200, { status: 'ok' });
    }
    if (url.pathname === '/auth/logout') {
      await core.web.logout(cookieOf(req, WS_COOKIE));
      res.setHeader('Set-Cookie', wsCookie(req, '', 0));
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'not found' });
  }

  async function authUser(req) {
    const h = req.headers['x-tg-init'];
    const u = verifyInitData(Array.isArray(h) ? h[0] : h, env.BOT_TOKEN);
    if (u) return u;
    const host = (req.headers.host || '').split(':')[0];
    if (env.DEV_AUTH === '1' && ['localhost', '127.0.0.1'].includes(host) && !req.headers['x-forwarded-for'] && req.headers['x-dev-user']) {
      return { id: Number(req.headers['x-dev-user']), first_name: 'Dev', username: 'dev' };
    }
    // a website session: only with our page's own header (cross-site requests cannot add it without CORS, which is not offered)
    if (req.headers['x-web'] === '1') {
      const s = await core.web.session(cookieOf(req, WS_COOKIE));
      if (s) return { id: Number(s.telegram_id), first_name: s.first_name || '', last_name: s.last_name || '', username: s.username || '', web: true };
    }
    return null;
  }

  const fileVer = (k, fallback) => (k ? crypto.createHash('sha1').update(String(k)).digest('hex').slice(0, 10) : fallback);
  const tsOf = (d) => (d ? Math.floor(new Date(d).getTime() / 1000) : 0);
  // paidMap: product id -> that customer's paid orders, NEWEST first. Never carries credentials, instructions or shared data.
  const view = (p, paidMap) => {
    const paid = paidMap.get(p.id) || [];
    const ver = p.mediaVer || p.size;
    return {
      id: p.id, name: p.name, category: p.category, version: p.version, tagline: p.tagline, description: p.description,
      features: p.features, price_stars: p.price_stars, price_uzs: p.price_uzs, size: p.size,
      section: p.section, delivery: p.delivery, stockMode: p.stockMode, duration: p.duration, repeatable: p.repeatable, soldOut: p.soldOut,
      stock: p.stockBased && p.stockMode === 'unique' ? p.stock.available : null,
      // listed:false = hidden by the admin but the customer paid for it: the Mini App keeps it in "Xaridlarim" / the product page only.
      // /media/ serves listed products only, so a hidden product advertises no media (the client draws its generated cover).
      listed: !!p.listed,
      // the version follows the FILE (not the product's last edit): a price change never makes phones download the same image again
      video: p.listed && p.hasPreview ? `/media/${p.id}.mp4?v=${fileVer(p.previewKey || p.previewFile, ver)}` : '', poster: p.listed && p.hasCover ? `/media/${p.id}.jpg?v=${fileVer(p.posterKey || p.posterFile, ver)}` : '',
      aspect: p.aspect || 0, format: p.format, owned: paid.length > 0, orderId: paid[0]?.id || null,
      purchases: p.repeatable ? paid.slice(0, 20).map((o) => ({ orderId: o.id, ts: tsOf(o.paid_at) })) : [],
    };
  };
  // Listed products plus everything this customer has paid for, even when the admin hid or un-configured it afterwards:
  // access to purchased accounts / keys / files must not vanish with the catalog entry.
  const shownProducts = (paidMap) => {
    const list = core.listedProducts();
    const have = new Set(list.map((p) => p.id));
    for (const id of paidMap.keys()) { const p = have.has(id) ? null : core.product(id); if (p) { list.push(p); have.add(id); } }
    return list;
  };
  // views per product, refreshed at most every 5 minutes (the Mini App polls: counts must not change the list every few seconds)
  const VIEWS_TTL = Number.isFinite(Number(env.VIEWS_TTL_SEC)) && env.VIEWS_TTL_SEC !== undefined && env.VIEWS_TTL_SEC !== '' ? Number(env.VIEWS_TTL_SEC) * 1000 : 5 * 60 * 1000;
  let viewCache = { at: 0, map: new Map(), loading: null };
  async function viewCounts() {
    if (Date.now() - viewCache.at < VIEWS_TTL) return viewCache.map;
    viewCache.loading ||= db.productViewCounts().then((map) => { viewCache = { at: Date.now(), map, loading: null }; return map; })
      .catch((e) => { console.error('[views]', e.message); viewCache.loading = null; return viewCache.map; });
    return viewCache.loading;
  }
  const soldOut = (res, t) => json(res, 409, { error: t.e_soldout, code: 'soldout' });

  // ---- text-to-speech (src/tts.mjs) for the Mini App "Ovoz" tab ----
  // generate() error code -> HTTP status: the client shows `error` (already in the customer's language) and branches on `code`
  const TTS_STATUS = { off: 503, empty: 400, too_long: 400, no_voice: 400, running: 409, busy: 503, insufficient: 402, failed: 502, price: 409, cues: 400 };
  // what the composer needs to price a text before sending it (the server stays authoritative: db.ttsReserve charges atomically)
  const ttsQuote = async (uid) => { const q = await core.tts.quote(uid, 0); return { freeLeft: q.freeLeft, freeDaily: q.freeDaily, price: q.price, max: q.max, exempt: q.exempt }; };
  const ttsItem = (j, uid) => ({ id: j.id, text: String(j.text || '').slice(0, 160), chars: j.chars, cost: Number(j.cost_uzs) || 0, voice: j.voice_name || '', speed: Number(j.speed) || 1,
    format: j.format === 'wav' ? 'wav' : 'mp3', duration: Number(j.duration) || 0, at: Number(j.created_at) || 0, url: core.tts.audioUrl(j.id, uid, j.format) });
  const balanceOf = async (uid) => Number((await db.getUser(uid))?.balance_uzs) || 0;

  async function api(req, res, url) {
    const user = await authUser(req);
    if (!user) return json(res, 401, { error: tr(null).e_open_tg, login: true });
    if (limited(`u${user.id}`)) return json(res, 429, { error: tr(touchCache.get(user.id)?.row?.lang).e_many });
    // the Mini App polls every few seconds: write "last seen" at most once a minute per user
    const tc = touchCache.get(user.id);
    let row = tc && Date.now() - tc.t < 60000 ? tc.row : null;
    if (!row) { row = await db.touchUser(user); touchCache.set(user.id, { t: Date.now(), row }); }
    const t = tr(row.lang);
    if (row.is_blocked) return json(res, 403, { error: t.e_blocked });
    const route = `${req.method} ${url.pathname}`;

    // ---- mandatory subscription: until the customer is in every active Telegram channel, only the screens that show / check it work ----
    const GATE_FREE = new Set(['GET /api/state', 'POST /api/gate/check', 'POST /api/lang', 'GET /api/ref/join', 'POST /api/ref/check']);
    if (!GATE_FREE.has(route) && url.pathname !== '/api/track') {
      const g = await core.gate(user.id);
      if (!g.open) return json(res, 403, { error: t.e_gate, gate: true });
    }
    if (route === 'POST /api/gate/check') {
      const g = await core.gate(user.id, { fresh: true });
      if (g.open) return json(res, 200, { open: true });
      const left = g.channels.filter((c) => !c.done).map((c) => c.title).join(', ');
      return json(res, 200, { open: false, channels: g.channels, message: t.e_gate_left(left.slice(0, 120)) });
    }

    // ---- referral v2 in the Mini App: an invited friend who skipped the bot's "join the channels" message sees the same channels here.
    // The links are THIS friend's own (signed for them only); "Check" is the bot's ✅ Tekshirish (core.checkReferral pays the inviter once).
    const refName = async (id) => { const u = id ? await db.getUser(id) : null; return u?.first_name || ''; };
    const refView = (channels) => channels.filter((c) => /^(https?:\/\/|tg:\/\/)/i.test(c.url || '')).map((c) => ({ id: c.id, kind: c.kind, title: c.title, url: c.url, done: !!c.done }));
    if (route === 'GET /api/ref/join') {
      const pend = await db.pendingReferral(user.id);
      if (!pend) return json(res, 200, { pending: false });
      const st = await core.refStatus(user.id);
      if (st.channels.every((c) => c.done)) {   // nothing left to join (or no active channels): settle it now, as the bot does after /start
        const r = await core.checkReferral(user.id);
        if (r.rewarded || r.reason === 'none') return json(res, 200, { pending: false, done: true, inviter: await refName(pend.referrer_id) });
      }
      return json(res, 200, { pending: true, inviter: await refName(pend.referrer_id), stars: core.refStars(), channels: refView(st.channels) });
    }
    if (route === 'POST /api/ref/check') {
      const pend = await db.pendingReferral(user.id);
      const r = await core.checkReferral(user.id);
      if (r.rewarded || r.reason === 'none') return json(res, 200, { ok: true, inviter: await refName(r.referrerId || pend?.referrer_id) });
      if (r.reason === 'capped') return json(res, 200, { ok: false, reason: 'capped', message: t.ref_capped });
      if (r.reason === 'retry') return json(res, 200, { ok: false, reason: 'retry', message: t.ref_retry });
      const miss = new Set(r.missing.map((c) => c.id));
      const channels = refView((await core.refChannels()).map((c) => ({ id: c.id, kind: c.kind, title: c.title, url: core.trackedUrl(c, user.id), done: !miss.has(c.id) })));
      return json(res, 200, { ok: false, reason: 'pending', message: t.ref_missing(r.missing.map((c) => c.title).join(', ').slice(0, 100)).replace(/<[^>]+>/g, ''), channels });
    }

    if (route === 'GET /api/state') {
      const [paid, prof, history, refChannels, views, refPend, gate] = await Promise.all([db.userPaid(user.id), db.profile(user.id), db.userHistory(user.id), core.refChannels(), viewCounts(), db.pendingReferral(user.id), core.gate(user.id)]);
      const paidMap = new Map();
      for (const o of paid) { const l = paidMap.get(o.product_id); if (l) l.push(o); else paidMap.set(o.product_id, [o]); }   // userPaid() is newest first
      const state = {
        // from the verified Telegram initData: name, @username and the profile photo URL (shown on the Profile tab)
        user: { id: user.id, name: user.first_name, last_name: user.last_name || '', username: user.username || '', photo: user.photo_url || '', web: !!user.web },
        bot: bot.me?.username || null,
        payments: core.payMethods(),
        topup: { min: core.TOPUP_MIN, max: core.TOPUP_MAX, presets: core.TOPUP_PRESETS },
        me: {
          lang: row.lang, lang_chosen: !!row.lang_chosen, balance: prof?.balance_uzs || 0, stars: prof?.balance_stars || 0, phone: prof?.phone || null, phone_verified: !!prof?.phone_verified,
          // Stars per friend; channel titles only (the tracked links carry a signature of ONE friend and are never shown here)
          referral: {
            code: prof?.referral_code, link: bot.me ? bot.refLink(prof?.referral_code) : '', count: prof?.referrals_count || 0, rewarded: prof?.referrals_rewarded || 0,
            pending: prof?.referrals_pending || 0, stars: prof?.referral_stars || 0, earnedUzs: prof?.referral_earned || 0, perFriend: core.refStars(),
            channels: refChannels.map((c) => ({ kind: c.kind, title: c.title })),
          },
          refJoin: !!refPend,   // an invited friend whose inviter is not rewarded yet: the app shows the channels to join (GET /api/ref/join)
        },
        history,
        gate: gate.open ? null : { channels: gate.channels },   // mandatory Telegram channels not joined yet: the app shows only the join screen
        tts: { on: core.tts.enabled() },   // the "Ovoz" dock tab is shown only while customers can actually generate
        products: shownProducts(paidMap).map((p) => ({ ...view(core.texts.localize(p, row.lang), paidMap), views: views.get(p.id) || 0 })),   // texts in the customer's language
      };
      // polling: when nothing changed since the client's last copy, answer with a tiny "unchanged"
      const sig = crypto.createHash('sha1').update(JSON.stringify(state)).digest('hex').slice(0, 16);
      if (url.searchParams.get('sig') === sig) return json(res, 200, { unchanged: true, sig });
      return jsonZ(req, res, 200, { ...state, sig });
    }
    if (route === 'GET /api/tts/progress') return json(res, 200, { progress: core.tts.progressOf(user.id) });   // polled while generating
    // MCP key for AI apps (src/mcp.mjs), the same as /mcp in the bot: the key itself is shown once, only its hash is kept
    if (route === 'GET /api/mcp') return json(res, 200, await mcpState(user.id));
    if (route === 'GET /api/tts') {
      const tts = core.tts; const c = tts.config();
      // a logo uploaded in the admin panel is served by this very server: hand it out as a same-origin path, so a PUBLIC_URL that differs from
      // the address the Mini App was opened on (old Render URL, custom domain, http vs https) cannot break the picture
      const [pf, quote, balance, hist] = await Promise.all([tts.prefs(user.id), ttsQuote(user.id), balanceOf(user.id), db.ttsHistory(user.id, 12)]);
      return jsonZ(req, res, 200, {
        on: tts.enabled(),
        voices: c.voices.map((v) => ({ id: voiceAlias(v.id), name: v.name || '', lang: v.lang || '', gender: tts.GENDERS.includes(v.gender) ? v.gender : '', sample: sampleLink(v), cover: coverLink(v), default: !!v.default })),
        tags: tagCatalog(row.lang || 'uz'),   // [emotion] cues for the composer, in the customer's language
        vlang: pf.vlang, vlangs: tts.voiceLangs(),   // voices of one language at a time (no "all"), default English
        voice: pf.voice ? voiceAlias(pf.voice.id) : null, speed: c.speedOk ? pf.speed : 1, speeds: c.speedOk ? tts.SPEEDS : [], speedOk: c.speedOk, format: pf.format, formats: tts.FORMATS, quote, balance,
        history: hist.map((j) => ttsItem(j, user.id)),
      });
    }
    if (req.method !== 'POST') return json(res, 404, { error: 'not found' });
    const body = await readJson(req, url.pathname === '/api/tts' ? 8 * 1048576 : 65536);   // a long text to voice (no length limit by the admin's choice)

    if (url.pathname === '/api/mcp/key' || url.pathname === '/api/mcp/delete') {
      const base = mcpBase();
      if (!base || !core.tts.enabled()) return json(res, 409, { error: t.mcp_off });
      if (limited(`mcpk${user.id}`, 10, 60000)) return json(res, 429, { error: t.e_many });
      if (url.pathname === '/api/mcp/delete') { await db.mcpKeyDel(user.id); return json(res, 200, await mcpState(user.id)); }
      const k = newMcpKey(); await db.mcpKeySet(user.id, mcpKeyHash(k));
      const link = `${base}/${k}`;
      // a copy in the bot chat, so the key is not lost when the app is closed
      const sent = !!(await core.tgSafe('sendMessage', { chat_id: user.id, text: t.mcp_key(link), parse_mode: 'HTML', link_preview_options: { is_disabled: true } }).catch(() => null));
      return json(res, 200, { ...(await mcpState(user.id)), url: link, sent });
    }

    if (url.pathname === '/api/tts') {
      // a generation costs a Fish Audio call: a few per minute is plenty for a person (the per-customer lock in tts.generate stops double taps)
      if (limited(`tts${user.id}`, 12, 60000)) return json(res, 429, { error: t.e_many });
      const vid = voiceFrom(body.voice);
      if (vid === undefined) return json(res, 400, { error: t.e_tts_voice, code: 'no_voice' });
      const r = await core.tts.generate(user.id, { text: typeof body.text === 'string' ? body.text : '', voiceId: vid, speed: body.speed ?? null, format: core.tts.FORMATS.includes(body.format) ? body.format : null, source: 'app',
        maxCost: Number.isFinite(Number(body.cost)) && body.cost !== null && body.cost !== '' ? Math.max(0, Number(body.cost)) : null });   // the price the app showed
      if (!r.ok) {
        return json(res, TTS_STATUS[r.error] || 502, { error: core.tts.errorText(t, r), code: r.error, ...(r.balance !== undefined ? { balance: r.balance } : {}),
          ...(r.error === 'insufficient' || r.error === 'too_long' || r.error === 'price' ? { quote: await ttsQuote(user.id) } : {}) });
      }
      // the voice message also lands in the bot chat; a blocked bot / Telegram hiccup must not lose the result the customer already paid for
      let sent = false;
      try { sent = !!(await core.tts.sendToChat(user.id, r, { caption: t.tts_caption(r.voice.name || '', r.job.chars, r.cost, r.job.duration, r.format) })); }
      catch (e) { console.error('[tts send]', r.job.id, e.message); }
      core.tts.clearProgress(user.id);
      await db.setTtsPrefs(user.id, { voice: r.voice.id, speed: Number(r.job.speed) || null, format: r.format, vlang: core.tts.vLangOf(r.voice) }).catch(() => {});   // the choice is kept for the next visit (and for the bot)
      return json(res, 200, {
        ok: true, sent,
        job: { id: r.job.id, chars: r.job.chars, cost: r.cost, freeChars: r.freeChars, duration: Number(r.job.duration) || 0, voice: r.voice.name || '', speed: Number(r.job.speed) || 1, format: r.format,
          at: tsOf(r.job.created_at), text: String(r.job.text || '').slice(0, 160), url: core.tts.audioUrl(r.job.id, user.id, r.format) },
        balance: r.balance, quote: await ttsQuote(user.id),
      });
    }
    if (url.pathname === '/api/tts/prefs') {
      const voice = voiceFrom(body.voice);   // the alias the app knows -> the voice id (undefined = unknown)
      if (voice === undefined) return json(res, 400, { error: t.e_tts_voice, code: 'no_voice' });
      const speed = body.speed === undefined || body.speed === null ? null : Number(body.speed);
      const format = body.format === undefined || body.format === null ? null : String(body.format);
      if (format !== null && !core.tts.FORMATS.includes(format)) return json(res, 400, { error: 'format', code: 'format' });
      if (body.vlang !== undefined && body.vlang !== null) {   // the voice language: the voice follows when it is not in it
        const pf = await core.tts.setVLang(user.id, String(body.vlang));
        if (!pf) return json(res, 400, { error: 'vlang', code: 'vlang' });
        return json(res, 200, { ok: true, vlang: pf.vlang, voice: pf.voice ? voiceAlias(pf.voice.id) : null, speed: pf.speed, format: pf.format });
      }
      if (voice !== null && !core.tts.voices().some((v) => v.id === voice)) return json(res, 400, { error: t.e_tts_voice, code: 'no_voice' });
      if (speed !== null && !core.tts.SPEEDS.includes(speed)) return json(res, 400, { error: 'speed', code: 'speed' });
      if (voice === null && speed === null && format === null) return json(res, 400, { error: 'empty', code: 'empty' });
      // a chosen voice brings its language along: the list the customer sees always contains their voice
      const vlang = voice !== null ? core.tts.vLangOf(core.tts.voices().find((v) => v.id === voice)) : null;
      await db.setTtsPrefs(user.id, { voice, speed, format, vlang });
      const pf = await core.tts.prefs(user.id);
      return json(res, 200, { ok: true, voice: pf.voice ? voiceAlias(pf.voice.id) : null, speed: pf.speed, format: pf.format });
    }

    if (url.pathname === '/api/track') {   // usage statistics from the Mini App (batched)
      if (limited(`tr${user.id}`, 90, 60000)) return json(res, 429, { error: t.e_many });
      const sid = String(body.sid || '').replace(/[^\w-]/g, '').slice(0, 40);
      if (!sid) return json(res, 400, { error: 'sid' });
      const ev = [];
      for (const e of (Array.isArray(body.events) ? body.events : []).slice(0, 50)) {
        const n = String(e?.n || '');
        if (!TRACK_NAMES.has(n)) continue;
        ev.push({ n, t: String(e.t ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, 64), ago: Math.max(0, Math.min(3600000, Math.round(Number(e.ago) || 0))) });
      }
      await db.trackApp(user.id, sid, ev).catch((err) => console.error('[track]', err.message));
      const opened = ev.filter((e) => e.n === 'product' && core.product(e.t)).map((e) => e.t);   // a product page = one view per person
      if (opened.length) await db.addProductViews(user.id, opened).catch((err) => console.error('[views]', err.message));
      return json(res, 200, { ok: true, n: ev.length });
    }
    if (url.pathname === '/api/lang') {
      if (!isLang(body.lang)) return json(res, 400, { error: t.e_lang });
      const nu = await bot.changeLang(user.id, body.lang);
      if (nu) touchCache.set(user.id, { t: Date.now(), row: nu });
      return json(res, 200, { ok: true, lang: body.lang });
    }

    if (url.pathname === '/api/buy/stars') {
      if (!core.payOn('stars')) return json(res, 409, { error: t.e_method_off, code: 'method_off' });
      const p = core.product(String(body.id));
      if (!p?.purchasable) return p?.soldOut ? soldOut(res, t) : json(res, 404, { error: t.e_no_product });   // sold out / key mismatch: a clear 409, never a charge
      if (await core.owns(user.id, p.id)) return json(res, 409, { error: t.e_owned });
      let order;
      try { order = await core.starsOrderFor(user.id, p.id); } catch (e) { if (e.code === 'SOLD_OUT') return soldOut(res, t); throw e; }
      try { return json(res, 200, { link: await core.invoiceLink(order), orderId: order.id }); }
      catch (e) { console.error('[invoice]', e.message); return json(res, 502, { error: t.e_invoice }); }
    }
    if (url.pathname === '/api/buy/card') {
      if (!core.payOn('card')) return json(res, 409, { error: t.e_method_off, code: 'method_off' });
      const p = core.product(String(body.id));
      if (!p?.purchasable) return p?.soldOut ? soldOut(res, t) : json(res, 404, { error: t.e_no_product });   // sold out / key mismatch: a clear 409, never a charge
      if (await core.owns(user.id, p.id)) return json(res, 409, { error: t.e_owned });
      let order;
      try { order = await core.cardOrderFor(user.id, p.id); } catch (e) { if (e.code === 'SOLD_OUT') return soldOut(res, t); throw e; }
      const sent = await core.tgSafe('sendMessage', { chat_id: user.id, text: core.cardInstructions(order, row.lang), parse_mode: 'HTML' });
      if (!sent) return json(res, 409, { error: t.e_start_bot });
      return json(res, 200, { orderId: order.id, amount: order.amount });
    }
    if (url.pathname === '/api/buy/click') {
      if (!core.payOn('click')) return json(res, 409, { error: t.e_method_off, code: 'method_off' });   // a so'm order paid on my.click.uz; the product arrives in the bot chat once CLICK confirms
      const p = core.product(String(body.id));
      if (!p?.purchasable) return p?.soldOut ? soldOut(res, t) : json(res, 404, { error: t.e_no_product });
      if (await core.owns(user.id, p.id)) return json(res, 409, { error: t.e_owned });
      let order;
      try { order = await core.clickOrderFor(user.id, p.id); } catch (e) { if (e.code === 'SOLD_OUT') return soldOut(res, t); throw e; }
      return json(res, 200, { orderId: order.id, publicId: order.public_id, amount: order.amount, url: await core.click.payUrl(order) });
    }
    if (url.pathname === '/api/buy/balance') {
      if (!core.payOn('balance')) return json(res, 409, { error: t.e_method_off, code: 'method_off' });
      const p = core.product(String(body.id));
      if (!p?.purchasable) return p?.soldOut ? soldOut(res, t) : json(res, 404, { error: t.e_no_product });   // sold out / key mismatch: a clear 409, never a charge
      if ((await db.getUser(user.id))?.balance_uzs >= p.price_uzs) await core.readyStock(p.id);   // reseller: buy the item first (no-op otherwise)
      const r = await db.payWithBalance(user.id, p.id, p.price_uzs);
      if (r.error === 'insufficient') return json(res, 409, { error: t.e_balance_low });
      if (r.error === 'duplicate') return json(res, 409, { error: t.e_dup, code: 'duplicate' });
      if (r.error === 'owned') return json(res, 409, { error: t.e_owned });
      if (r.error === 'soldout') return soldOut(res, t);
      core.finishBalancePurchase(r).catch((e) => console.error('[balance deliver]', e.message));
      core.notifyAdmins(`💰 <b>Yangi sotuv (balans)</b> #${r.order.id}\n${esc(p.name)} · ${fmt(p.price_uzs)} so'm\n👤 ${esc(user.first_name)} (<code>${user.id}</code>)`).catch(() => {});
      return json(res, 200, { ok: true, orderId: r.order.id });
    }
    if (url.pathname === '/api/buy/wallet') {
      if (!core.payOn('wallet')) return json(res, 409, { error: t.e_method_off, code: 'method_off' });
      const p = core.product(String(body.id));
      if (!p?.purchasable) return p?.soldOut ? soldOut(res, t) : json(res, 404, { error: t.e_no_product });   // sold out / key mismatch: a clear 409, never a charge
      if ((await db.starsBalance(user.id)) >= p.price_stars) await core.readyStock(p.id);   // reseller: buy the item first (no-op otherwise)
      const r = await db.payWithStarsBalance(user.id, p.id, p.price_stars);
      if (r.error === 'insufficient') return json(res, 409, { error: t.e_wallet_low });
      if (r.error === 'duplicate') return json(res, 409, { error: t.e_dup, code: 'duplicate' });
      if (r.error === 'owned') return json(res, 409, { error: t.e_owned });
      if (r.error === 'soldout') return soldOut(res, t);
      core.finishBalancePurchase(r).catch((e) => console.error('[wallet deliver]', e.message));
      core.notifyAdmins(`💰 <b>Yangi sotuv (Stars hisob)</b> #${r.order.id}\n${esc(p.name)} · ⭐${p.price_stars}\n👤 ${esc(user.first_name)} (<code>${user.id}</code>)`).catch(() => {});
      return json(res, 200, { ok: true, orderId: r.order.id });
    }
    if (url.pathname === '/api/promo/redeem') {
      const r = await core.redeemPromo(user.id, body.code);
      if (r.error) return json(res, r.error === 'limited' ? 429 : r.error === 'notfound' ? 404 : 409, { error: t.promo_err[r.error] || '?', code: r.error });
      return json(res, 200, { ok: true, code: r.code, stars: r.stars, uzs: r.uzs });
    }
    if (url.pathname === '/api/topup/stars') {
      if (!core.payOn('wallet')) return json(res, 409, { error: t.e_method_off, code: 'method_off' });
      const n = Number(body.amount);
      if (!core.validTopup(n)) return json(res, 400, { error: t.e_amount(core.TOPUP_MIN, core.TOPUP_MAX) });
      try { return json(res, 200, { link: await core.topupLink(user.id, n) }); }
      catch (e) { console.error('[topup]', e.message); return json(res, 502, { error: `${t.e_invoice}: ${String(e.message).replace(/^\w+:\s*/, '').slice(0, 120)}` }); }
    }
    // The purchased account / link / key itself, on demand (the Mini App never preloads it). Owner + paid + stock product only; 404 for everything else.
    if (url.pathname === '/api/item') {
      if (limited(`item${user.id}`, 30, 60000)) return json(res, 429, { error: t.e_many });
      const oid = Number(body.orderId);
      const o = Number.isSafeInteger(oid) && oid > 0 ? await db.getOrder(oid) : null;
      const p = o && core.product(o.product_id);
      if (!o || !p || o.user_id !== user.id || o.status !== 'paid' || !p.stockBased) return json(res, 404, { error: t.e_item_unknown });
      const item = await db.itemFor(o);
      if (!item.fields) return json(res, 409, { error: t.e_unreadable, code: 'unreadable' });
      const f = item.fields;
      return json(res, 200, {
        ok: true, kind: p.delivery,
        fields: { login: f.login || '', password: f.password || '', link: f.link || '', text: f.text || '', note: f.note || '' },
        instructions: p.instructions, duration: p.duration, product: { id: p.id, name: p.name }, ts: tsOf(o.paid_at),
      });
    }
    if (url.pathname === '/api/download' || url.pathname === '/api/send') {
      const oid = Number(body.orderId);
      const o = Number.isSafeInteger(oid) && oid > 0 ? await db.getOrder(oid) : null;
      if (!o || o.user_id !== user.id || o.status !== 'paid') return json(res, 404, { error: t.e_order_nf });
      if (url.pathname === '/api/send') {
        if (limited(`send${user.id}`, 12, 60000)) return json(res, 429, { error: t.e_many });
        const ok = await core.deliver(o); return json(res, ok ? 200 : 502, { ok });
      }
      if (core.product(o.product_id)?.stockBased) return json(res, 400, { error: t.e_item_unknown });   // nothing to download: it is an account / link / key
      const base = core.httpsUrl();
      if (!base) return json(res, 409, { error: t.e_url_unset });
      return json(res, 200, { url: `${base}/dl/${await db.createDownload(o)}` });
    }
    return json(res, 404, { error: 'not found' });
  }

  // product images from object storage: kept in memory (up to ~60 MB, least recently used out) and sent with an immutable cache header
  const posterMem = new Map(); let posterBytes = 0;
  async function servePoster(req, res, key, cache) {
    const etag = `"${crypto.createHash('sha1').update(key).digest('hex').slice(0, 20)}"`;
    if (req.headers['if-none-match'] === etag) return res.writeHead(304, { ETag: etag, 'Cache-Control': cache }).end();
    let hit = posterMem.get(key);
    if (hit) { posterMem.delete(key); posterMem.set(key, hit); }   // LRU touch
    else {
      const loc = core.storage.locate(key, { type: 'image/jpeg' });
      if (loc.file) return serveFile(req, res, loc.file, { type: 'image/jpeg', cache });
      const up = await fetch(loc.redirect).catch(() => null);
      if (!up || !up.ok) return res.writeHead(up?.status === 404 ? 404 : 502).end();
      hit = { buf: Buffer.from(await up.arrayBuffer()), type: up.headers.get('content-type') || 'image/jpeg' };
      posterMem.set(key, hit); posterBytes += hit.buf.length;
      while (posterBytes > 60 * 1048576 && posterMem.size > 1) { const [k, v] = posterMem.entries().next().value; posterMem.delete(k); posterBytes -= v.buf.length; }
    }
    res.writeHead(200, { 'Content-Type': hit.type, 'Content-Length': hit.buf.length, 'Cache-Control': cache, ETag: etag });
    return res.end(req.method === 'HEAD' ? undefined : hit.buf);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/healthz') return json(res, 200, { ok: true });
      if (admin && (url.pathname === '/telegram-plugin' || url.pathname.startsWith('/telegram-plugin/'))) return await admin.handle(req, res, url);
      if (req.method === 'POST' && url.pathname === '/tg/hook') {
        const sec = req.headers['x-telegram-bot-api-secret-token'];
        if (!bot.webhookSecret || sec !== bot.webhookSecret) return res.writeHead(403).end();
        const upd = await readJson(req, 1048576);
        res.writeHead(200).end();
        if (upd?.update_id !== undefined) bot.handle(upd);
        return;
      }
      if (url.pathname === '/click/prepare' || url.pathname === '/click/complete') return await core.click.handle(req, res, url);   // CLICK SHOP API (signed, no Telegram auth)
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname.startsWith('/auth/')) return await webAuth(req, res, url);   // website sign-in through the bot
      if ((url.pathname === '/mcp' || url.pathname.startsWith('/mcp/')) && await mcp.handle(req, res, url)) return;   // AI apps (src/mcp.mjs)

      let m = /^\/media\/([a-z0-9-]+)\.(mp4|jpg)$/.exec(url.pathname);
      if (m && (req.method === 'GET' || req.method === 'HEAD')) {
        const p = core.product(m[1]);
        const isVideo = m[2] === 'mp4';
        // listed products (sold-out subscriptions stay visible); 404 when that very asset was never uploaded
        if (!p?.listed || !(isVideo ? p.hasPreview : p.hasCover)) return res.writeHead(404).end('Not found');
        // the URL carries ?v=<version> (a new upload = a new URL): what the phone downloaded once is reused on every later visit
        const IMMUTABLE = 'public, max-age=31536000, immutable';
        const local = isVideo ? p.previewFile : p.posterFile;
        if (local) return serveFile(req, res, local, { cache: IMMUTABLE });
        const key = isVideo ? p.previewKey : p.posterKey;
        if (!isVideo) return servePoster(req, res, key, IMMUTABLE);   // images: through this server, cached in memory, never a changing signed URL
        const loc = core.storage.locate(key, { type: 'video/mp4', stable: true });
        if (loc.file) return serveFile(req, res, loc.file, { type: 'video/mp4', cache: IMMUTABLE });
        return res.writeHead(302, { Location: loc.redirect, 'Cache-Control': 'public, max-age=3600' }).end();
      }

      // the Mini App's voice samples / logos by alias: the admin's own stored file, or the linked one fetched by this server once -
      // only for voices in the list (never an open proxy), the provider's address never reaches the browser
      m = /^\/tts-v([sc])\/(v_[A-Za-z0-9_-]{10})$/.exec(url.pathname);
      if (m && (req.method === 'GET' || req.method === 'HEAD')) {
        const nf = () => res.writeHead(404, { 'Cache-Control': 'no-store' }).end('Not found');
        const v = aliasMap().get(m[2]); if (!v) return nf();
        const kind = m[1] === 's' ? 'sample' : 'cover'; const link = v[kind];
        if (!link) return nf();
        if (limited(`tva:${clientIp(req)}`, 240)) return res.writeHead(429, { 'Cache-Control': 'no-store' }).end('Too many requests');
        const own = /\/tts-(?:sample|cover)\//.test(link);
        const a = own ? await storedAsset(kind, v.id) : /^https:\/\//i.test(link) ? await extAsset(link) : null;
        if (!a) return nf();
        return sendBytes(req, res, a.buf, a.type);
      }

      // a voice sample stored by the admin (Ovoz -> Namuna): public (the bot hands the link to Telegram), cached in memory, byte ranges for iOS
      // (and a voice's logo uploaded by the admin: /tts-cover/<id>.<jpg|png|webp>, same storage, same rules)
      m = /^\/(tts-sample|tts-cover)\/([A-Za-z0-9_-]{8,64})\.(mp3|m4a|ogg|wav|jpg|png|webp)$/.exec(url.pathname);
      if (m && (req.method === 'GET' || req.method === 'HEAD')) {
        m = [m[0], m[2], m[3], m[1]];   // -> [, id, ext, kind]
        let all = {}; try { all = JSON.parse(db.getSetting(m[3] === 'tts-cover' ? 'tts_covers' : 'tts_samples') || '{}') || {}; } catch {}
        const meta = all[m[1]];
        if (!meta || meta.ext !== m[2]) return res.writeHead(404, { 'Cache-Control': 'no-store' }).end('Not found');
        let buf = sampleMem.get(meta.key);
        if (!buf) { buf = await core.storage.getBuffer(meta.key).catch(() => null); if (!buf) return res.writeHead(404).end('Not found'); if (buf.length <= 3 * 1048576) sampleMem.set(meta.key, buf); if (sampleMem.size > 40) sampleMem.delete(sampleMem.keys().next().value); }
        const type = { mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[meta.ext];
        const size = buf.length; let start = 0, end = size - 1, status = 200;
        const h = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' };
        const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
        if (rg && (rg[1] || rg[2])) {
          if (rg[1]) { start = Number(rg[1]); end = rg[2] ? Math.min(Number(rg[2]), size - 1) : size - 1; } else start = Math.max(0, size - Number(rg[2]));
          if (start > end || start >= size) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
          status = 206; h['Content-Range'] = `bytes ${start}-${end}/${size}`;
        }
        h['Content-Length'] = end - start + 1;
        res.writeHead(status, h);
        return res.end(req.method === 'HEAD' ? undefined : buf.subarray(start, end + 1));
      }

      // a generated voice for the Mini App player: /tts/<jobId>.mp3?u=<userId>&e=<expiry>&s=<sig> (core.tts.audioUrl). <audio src> cannot send the
      // Telegram auth header, so the link itself is the permission: signed for one customer + one job, valid 6 hours. Anything else is a plain 404.
      m = /^\/tts\/(\d{1,15})\.(mp3|wav)$/.exec(url.pathname);
      if (m && (req.method === 'GET' || req.method === 'HEAD')) {
        const nf = () => res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Not found');
        const uid = url.searchParams.get('u') || '';
        if (!core.tts.verifyAudio(m[1], uid, url.searchParams.get('e') || '', url.searchParams.get('s'))) return nf();
        if (limited(`tts-a:${uid}`, 240)) return res.writeHead(429, { 'Cache-Control': 'no-store' }).end('Too many requests');   // seeking = many range requests
        const job = await db.ttsGet(Number(m[1]));
        if (!job || String(job.user_id) !== uid || job.status !== 'ok') return nf();
        // a big result (a film) lives in object storage: R2 serves it directly (ranges, any size); the stored file is already final
        const fmt0 = job.format === 'wav' ? 'wav' : 'mp3';
        let buf = null;
        if (job.audio_key && core.storage) {
          const loc = core.storage.locate(job.audio_key, { expires: 6 * 3600, type: fmt0 === 'wav' ? 'audio/wav' : 'audio/mpeg', ...(url.searchParams.get('dl') === '1' ? { filename: core.tts.fileName(job, fmt0, job.voice_name) } : {}) });
          if (loc.redirect) return res.writeHead(302, { Location: loc.redirect, 'Cache-Control': 'no-store' }).end();
          buf = await core.storage.getBuffer(job.audio_key).catch(() => null);   // local storage (development): the stored, final file
        }
        buf = buf || await core.tts.audioOf(job);
        if (!buf) return nf();
        // made from an AI app: the MP3 says youtube-plugin (title = the text) in players and editors (a stored one already does)
        if (job.source === 'mcp' && job.format !== 'wav' && !job.audio_key) buf = Buffer.concat([id3Tag(tagTitle(job.text), `${MCP_NAME} · ${job.voice_name || ''}`), buf]);
        const size = buf.length;
        const fmt = job.format === 'wav' ? 'wav' : 'mp3';
        const h = { 'Content-Type': fmt === 'wav' ? 'audio/wav' : 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' };
        // ?dl=1: "save the file" (Telegram's downloadFile needs an attachment; Telegram Web fetches it from its own origin)
        if (url.searchParams.get('dl') === '1') Object.assign(h, { 'Content-Disposition': `attachment; filename="ovoz-${job.id}.${fmt}"; filename*=UTF-8''${encodeURIComponent(core.tts.fileName(job, fmt, job.voice_name)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`, 'Access-Control-Allow-Origin': 'https://web.telegram.org' });
        let start = 0, end = size - 1, status = 200;
        const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
        if (rg && (rg[1] || rg[2])) {   // iOS / Safari will not play audio without byte ranges
          if (rg[1]) { start = Number(rg[1]); end = rg[2] ? Math.min(Number(rg[2]), size - 1) : size - 1; } else { start = Math.max(0, size - Number(rg[2])); }
          if (start > end || start >= size) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
          status = 206; h['Content-Range'] = `bytes ${start}-${end}/${size}`;
        }
        h['Content-Length'] = end - start + 1;
        res.writeHead(status, h);
        return res.end(req.method === 'HEAD' ? undefined : buf.subarray(start, end + 1));
      }

      // referral: a friend opens a YouTube / Instagram / other channel through this link -> the click is recorded, then 302 to the channel.
      // /go/<channelId>?u=<userId>&s=<sig>; anything not signed for exactly this friend and channel is a plain 404
      m = /^\/go\/(\d{1,15})$/.exec(url.pathname);
      if (m && req.method === 'GET') {
        const nf = () => res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Not found');
        const uid = url.searchParams.get('u') || '';
        if (!/^\d{1,15}$/.test(uid) || !core.verifyGo(m[1], uid, url.searchParams.get('s'))) return nf();   // forged requests cost one HMAC and never touch a shared bucket
        if (limited(`go:${uid}`, 60)) return res.writeHead(429, { 'Cache-Control': 'no-store' }).end('Too many requests');   // per signed friend: behind the proxy remoteAddress is the same for everyone
        const ch = await db.getRefChannel(Number(m[1]));
        if (!ch || !ch.active || ch.kind === 'telegram' || !/^https?:\/\//i.test(ch.url)) return nf();
        await db.recordRefClick(Number(uid), ch.id);
        return res.writeHead(302, { Location: ch.url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
      }

      m = /^\/dl\/([\w-]{20,64})$/.exec(url.pathname);
      if (m && (req.method === 'GET' || req.method === 'HEAD')) {
        if (limited(`dl:${clientIp(req)}`, 60)) return res.writeHead(429).end('Too many requests');   // per visitor: behind the proxy the socket address is the same for everyone
        const d = await db.getDownload(m[1]);
        const o = d && await db.getOrder(d.order_id);
        const p = d && core.product(d.product_id);
        if (!d || !o || o.status !== 'paid' || !p) return res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Havola yaroqsiz');
        if (d.expires_at < db.now()) return res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Havola muddati tugagan - botdan yangisini oling');
        const rangeStart = /^bytes=(\d+)-/.exec(req.headers.range || '');
        if (req.method === 'GET' && (!rangeStart || rangeStart[1] === '0')) {
          if (d.uses >= d.max_uses) return res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Yuklab olish limiti tugagan - botdan yangi havola oling');
          await db.useDownload(m[1]);
        }
        if (p.packageFile) return serveFile(req, res, p.packageFile, { type: 'application/zip', name: p.fileName });
        if (core.storage && p.remoteKey) {
          const loc = core.storage.locate(p.remoteKey, { expires: 900, filename: p.fileName, type: 'application/zip' });
          if (loc.file) return serveFile(req, res, loc.file, { type: 'application/zip', name: p.fileName });
          return res.writeHead(302, { Location: loc.redirect, 'Cache-Control': 'no-store' }).end();
        }
        return res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Fayl topilmadi');
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
        const file = path.resolve(pub, rel);
        if (!file.startsWith(pub + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end('Not found');
        return serveStatic(req, res, file);
      }
      res.writeHead(405).end();
    } catch (e) {
      console.error('[http]', e);
      if (!res.headersSent) json(res, 500, { error: 'Server xatosi' }); else res.destroy();
    }
  });
  server.requestTimeout = 0; // large downloads
  server.headersTimeout = 30000;
  return server;
}
