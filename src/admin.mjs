// Web admin panel served at /telegram-plugin (login/password from ADMIN_LOGIN / ADMIN_PASSWORD).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fmt } from './core.mjs';
import { tr } from './i18n.mjs';
import { LIMITS, keyKind, isUploadKey } from './storage.mjs';
import { serveFile } from './http.mjs';
import { aspectOf } from './imgsize.mjs';
import { FORMATS } from './format.mjs';

const BASE = '/telegram-plugin';
const SESSION_TTL = 12 * 3600;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const STATUSES = ['pending', 'awaiting_receipt', 'review', 'paid', 'rejected', 'refunded', 'cancelled'];

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const int = (v) => (Number.isInteger(Number(v)) && String(v).trim() !== '' ? Number(v) : NaN);

export function createAdmin({ db, core, tg, env, root }) {
  const login = (env.ADMIN_LOGIN || '').trim();
  const password = env.ADMIN_PASSWORD || '';
  const enabled = login.length >= 3 && password.length >= 10;
  if (!enabled) console.log('[admin-panel] disabled: set ADMIN_LOGIN (3+ chars) and ADMIN_PASSWORD (10+ chars) to enable /telegram-plugin');
  else console.log(`[admin-panel] enabled at ${BASE}`);

  const key = sha(`admin-session:${password}:${env.BOT_TOKEN}`);
  const sign = (v) => crypto.createHmac('sha256', key).update(v).digest('base64url');
  const makeSession = () => { const exp = Math.floor(Date.now() / 1000) + SESSION_TTL; return `${exp}.${sign(String(exp))}`; };
  const validSession = (tok) => {
    const [exp, mac] = String(tok || '').split('.');
    if (!exp || !mac || !/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return false;
    const want = sign(exp);
    return mac.length === want.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want));
  };
  const cookieOf = (req, name) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split(/=(.*)/s)).find((c) => c[0] === name)?.[1];
  const isHttps = (req) => (req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https';
  const clientIp = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'ip';

  // brute-force guard: 5 failures -> 15 min lock per IP
  const fails = new Map();
  const locked = (ip) => { const f = fails.get(ip); return f && f.until > Date.now(); };
  function failed(ip) {
    const f = fails.get(ip) || { n: 0, until: 0 };
    f.n += 1;
    if (f.n >= 5) { f.until = Date.now() + 15 * 60000; f.n = 0; }
    fails.set(ip, f);
  }

  const secHeaders = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https://*.r2.cloudflarestorage.com; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  };
  const send = (res, code, body, headers = {}) => { res.writeHead(code, { ...secHeaders, ...headers }); res.end(body); };
  const json = (res, code, obj, headers = {}) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', ...headers });

  async function readJson(req) {
    let n = 0;
    const chunks = [];
    for await (const c of req) { n += c.length; if (n > 65536) throw new Error('too large'); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return {}; }
  }

  // ---------- product validation ----------
  const text = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
  function checkProductFields(b, creating) {
    const f = {};
    const has = (k) => creating || b[k] !== undefined;
    if (has('name')) { f.name = text(b.name, 60); if (f.name.length < 2) return { error: 'Nomi kamida 2 belgidan iborat bo\'lsin' }; }
    if (has('category')) f.category = text(b.category, 30) || 'Boshqa';
    if (has('version')) { f.version = text(b.version, 20) || '1.0.0'; if (!/^[\w.+-]+$/.test(f.version)) return { error: 'Versiya noto\'g\'ri (masalan 1.0.0)' }; }
    if (has('tagline')) { f.tagline = text(b.tagline, 160); if (!f.tagline) return { error: 'Qisqa tavsif (shior) kiriting' }; }
    if (has('description')) f.description = text(b.description, 1200);
    if (has('features')) {
      const arr = Array.isArray(b.features) ? b.features : String(b.features ?? '').split('\n');
      f.features = arr.map((x) => text(x, 80)).filter(Boolean).slice(0, 8);
    }
    if (has('price_stars')) { const n = int(b.price_stars); if (!(n >= 1 && n <= 100000)) return { error: 'Stars narxi 1-100000 oralig\'ida bo\'lsin' }; f.price_stars = n; }
    if (has('price_uzs')) { const n = int(b.price_uzs); if (!(n >= 1000 && n <= 100000000)) return { error: 'So\'m narxi 1 000 dan 100 000 000 gacha bo\'lsin' }; f.price_uzs = n; }
    if (has('format')) { const v = b.format === undefined || b.format === '' ? 'adaptive' : String(b.format); if (!FORMATS.includes(v)) return { error: 'Video turi noto\'g\'ri (long / shorts / adaptive)' }; f.format = v; }
    if (b.active !== undefined) f.active = !!b.active;
    if (b.sort_order !== undefined && b.sort_order !== '') { const n = int(b.sort_order); if (!(n >= 0 && n <= 9999)) return { error: 'Tartib raqami 0-9999' }; f.sort_order = n; }
    if (b.aspect !== undefined && b.aspect !== '' && b.aspect !== null) {
      const a = Number(b.aspect);
      if (!(a >= 0.25 && a <= 4)) return { error: 'Video nisbati noto\'g\'ri' };
      f.aspect = Math.round(a * 1000) / 1000;
    }
    return { fields: f };
  }

  const MAGIC = {
    package: (b) => b?.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05),
    poster: (b) => b?.length >= 4 && ((b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0x52 && b[1] === 0x49)),
    preview: (b) => b?.length >= 8 && (b.subarray(4, 8).toString() === 'ftyp' || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)),
  };
  // Verifies the files the browser uploaded (right place, right size, right file type) and returns the DB columns to store.
  async function finalizeFiles(b, creating) {
    const fields = {};
    // only the offending upload is discarded; the other uploaded files stay so the admin can retry with a corrected one
    const fail = async (error, badKey, field) => { if (badKey && isUploadKey(badKey)) await core.storage.remove(badKey); return { error, field }; };
    const kinds = [['package', 'package_key'], ['preview', 'preview_key'], ['poster', 'poster_key']];
    for (const [kind, prop] of kinds) {
      const key = b[prop];
      if (!key) { if (creating) return fail(`${{ package: 'Plagin ZIP fayli', preview: 'Namuna video', poster: 'Poster rasm' }[kind]} yuklanmagan`); continue; }
      if (!isUploadKey(key) || keyKind(key) !== kind) return fail('Fayl kaliti noto\'g\'ri');
      const head = await core.storage.head(key);
      if (!head || !(head.size > 0)) return fail('Fayl omborda topilmadi - qaytadan yuklang', null, prop);
      if (head.size > LIMITS[kind].max) return fail('Fayl hajmi chegaradan oshgan', key, prop);
      if (!MAGIC[kind](await core.storage.firstBytes(key, 12))) return fail(`${LIMITS[kind].label} formati noto'g'ri`, key, prop);
      if (kind === 'package') {
        Object.assign(fields, { pkg_key: key, pkg_size: head.size, pkg_sha256: await core.storage.sha256(key), pkg_name: key.split('/').pop() });
      } else if (kind === 'preview') Object.assign(fields, { preview_key: key, preview_size: head.size });
      else { fields.poster_key = key; const a = aspectOf(await core.storage.firstBytes(key, 262144)); if (a) fields.aspect = a; }
    }
    return { fields };
  }

  // ---------- broadcast ----------
  const bc = { running: false, total: 0, sent: 0, failed: 0, cancelled: false, seg: 'all', startedAt: 0 };
  const SEGS = ['all', 'buyers', 'nobuyers', 'lang_uz', 'lang_en', 'lang_ru'];
  const loadHist = () => { try { return JSON.parse(db.getSetting('bc_history') || '[]'); } catch { return []; } };
  const msgExtra = (o) => ({
    link_preview_options: { is_disabled: true },
    ...(o.silent ? { disable_notification: true } : {}),
    ...(o.button ? { reply_markup: { inline_keyboard: [[{ text: o.button.text, url: o.button.url }]] } } : {}),
  });
  // one pending attachment (photo | video | document); Telegram file_id is cached after the first delivery
  let bcMedia = null;
  const MEDIA = { photo: { method: 'sendPhoto', max: 10 * 1024 * 1024 }, video: { method: 'sendVideo', max: 48 * 1024 * 1024 }, document: { method: 'sendDocument', max: 48 * 1024 * 1024 } };
  const mediaOk = (kind, b) => kind === 'photo'
    ? (b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') || (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP')
    : kind === 'video' ? b.toString('latin1', 4, 8) === 'ftyp' || (b[0] === 0x1a && b[1] === 0x45) : b.length > 0;
  const fileIdOf = (r) => r?.video?.file_id || r?.document?.file_id || r?.photo?.at(-1)?.file_id || r?.animation?.file_id || null;
  async function sendOne(id, o) {
    const extra = msgExtra(o);
    const m = o.media;
    if (!m) {
      let r = await core.tgSafe('sendMessage', { chat_id: id, text: o.text, parse_mode: 'HTML', ...extra });
      if (!r) { const { reply_markup, ...rest } = extra; r = await core.tgSafe('sendMessage', { chat_id: id, text: o.text, ...rest, ...(reply_markup ? { reply_markup } : {}) }); } // bad HTML -> plain
      return r;
    }
    const { link_preview_options, reply_markup, ...base } = extra;
    const cap = o.text.length <= 1024;
    const go = async (html) => {
      const params = { chat_id: id, [m.kind]: m.fileId || undefined, ...base, ...(m.kind === 'video' ? { supports_streaming: true } : {}),
        ...(cap ? { ...(o.text ? { caption: o.text, ...(html ? { parse_mode: 'HTML' } : {}) } : {}), ...(reply_markup ? { reply_markup } : {}) } : {}) };
      const files = m.fileId ? null : { [m.kind]: { buffer: m.buffer, filename: m.filename } };
      const r = await core.tgSafe(MEDIA[m.kind].method, params, files);
      if (r && !m.fileId) m.fileId = fileIdOf(r);
      return r;
    };
    const r = (await go(true)) || (await go(false));
    if (r && !cap) return sendOne(id, { ...o, media: null }); // long text: separate message (carries the button)
    return r;
  }
  async function startBroadcast(o) {
    if (bc.running) return false;
    const ids = await db.audienceIds(o.seg);
    Object.assign(bc, { running: true, total: ids.length, sent: 0, failed: 0, cancelled: false, seg: o.seg, startedAt: Date.now() });
    (async () => {
      for (const id of ids) {
        if (bc.cancelled) break;
        if (await sendOne(id, o)) bc.sent++; else bc.failed++;
        await new Promise((ok) => setTimeout(ok, 45));
      }
      bc.running = false;
      if (o.media && bcMedia === o.media) bcMedia = null;
      const h = [{ at: bc.startedAt, seg: o.seg, total: bc.total, sent: bc.sent, failed: bc.failed, cancelled: bc.cancelled, media: o.media?.kind || null, text: o.text.slice(0, 160) }, ...loadHist()].slice(0, 10);
      await db.setSetting('bc_history', JSON.stringify(h)).catch(() => {});
    })().catch((e) => { console.error('[broadcast]', e); bc.running = false; });
    return true;
  }

  // ---------- API ----------
  async function api(req, res, url) {
    const route = `${req.method} ${url.pathname.slice(BASE.length + 4)}`; // strip "/telegram-plugin/api"
    const ip = clientIp(req);

    if (route === 'POST /login') {
      if (locked(ip)) return json(res, 429, { error: 'Ko\'p urinish. 15 daqiqadan keyin qayta urinib ko\'ring.' });
      const b = await readJson(req);
      const ok = safeEq(String(b.login || ''), login) & safeEq(String(b.password || ''), password);
      if (!ok) { failed(ip); await new Promise((r) => setTimeout(r, 600)); return json(res, 401, { error: 'Login yoki parol noto\'g\'ri' }); }
      fails.delete(ip);
      const cookie = `tp_admin=${makeSession()}; HttpOnly; SameSite=Strict; Path=${BASE}; Max-Age=${SESSION_TTL}${isHttps(req) ? '; Secure' : ''}`;
      return json(res, 200, { ok: true }, { 'Set-Cookie': cookie });
    }

    if (!validSession(cookieOf(req, 'tp_admin'))) return json(res, 401, { error: 'auth' });
    if (req.method !== 'GET' && req.headers['x-admin'] !== '1') return json(res, 403, { error: 'csrf' });

    if (route === 'POST /logout') return json(res, 200, { ok: true }, { 'Set-Cookie': `tp_admin=; HttpOnly; SameSite=Strict; Path=${BASE}; Max-Age=0` });
    if (route === 'GET /me') return json(res, 200, { ok: true, publicUrl: core.publicUrl(), storage: core.storage.mode, ephemeral: core.storage.mode === 'local' && !!env.RENDER });

    if (route === 'GET /dashboard') return json(res, 200, await db.adminDashboard());

    if (route === 'GET /users') {
      const page = Math.max(1, int(url.searchParams.get('page')) || 1);
      return json(res, 200, { ...(await db.adminUsers({ q: url.searchParams.get('q') || '', limit: 25, offset: (page - 1) * 25 })), page, per: 25 });
    }
    let m = /^GET \/users\/(\d+)$/.exec(route);
    if (m) { const d = await db.adminUserDetail(Number(m[1])); return d ? json(res, 200, d) : json(res, 404, { error: 'Topilmadi' }); }

    m = /^POST \/users\/(\d+)\/topup-refund$/.exec(route);
    if (m) {
      const b = await readJson(req);
      const r = await db.reverseTopup(Number(b.tx), Number(m[1]));
      if (r.error === 'notfound') return json(res, 404, { error: 'To\'ldirish topilmadi' });
      if (r.error === 'done') return json(res, 409, { error: 'Bu to\'ldirish allaqachon qaytarilgan' });
      if (r.error === 'spent') return json(res, 409, { error: 'Mijoz bu Stars ni ishlatib bo\'lgan - hisobda yetarli Stars yo\'q' });
      const ok = await core.tgSafe('refundStarPayment', { user_id: r.tx.user_id, telegram_payment_charge_id: r.tx.charge_id });
      if (!ok) { await db.creditStars(r.tx.user_id, Number(r.tx.delta), 'topup', `Qaytarish bekor: topup:${r.tx.id}`, { paid: true }).catch(() => {}); return json(res, 502, { error: 'Telegram qaytarishni rad etdi (Stars hisobga qaytarildi)' }); }
      await core.tgSafe('sendMessage', { chat_id: r.tx.user_id, parse_mode: 'HTML', text: tr(await core.langOf(r.tx.user_id)).stars_refunded_tg(Number(r.tx.delta), r.balance) });
      return json(res, 200, { ok: true, stars: r.balance });
    }

    m = /^POST \/users\/(\d+)\/(balance|block|grant)$/.exec(route);
    if (m) {
      const uid = Number(m[1]);
      const b = await readJson(req);
      const u = await db.getUser(uid);
      if (!u) return json(res, 404, { error: 'Foydalanuvchi topilmadi' });
      if (m[2] === 'balance') {
        const delta = int(b.delta);
        if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1_000_000_000) return json(res, 400, { error: 'Summa noto\'g\'ri' });
        const note = String(b.note || 'Admin panel').slice(0, 200);
        if (b.cur === 'XTR') {
          const nb = await db.creditStars(uid, delta, 'admin', note, { paid: !!b.paid });
          if (nb === null) return json(res, 409, { error: 'Stars hisob manfiy bo\'lib qolardi' });
          if (delta > 0) await core.tgSafe('sendMessage', { chat_id: uid, parse_mode: 'HTML', text: tr(u.lang).admin_credit_stars(delta, nb) });
          return json(res, 200, { ok: true, stars: nb });
        }
        const nb = await db.creditBalance(uid, delta, 'admin', note, { paid: !!b.paid });
        if (nb === null) return json(res, 409, { error: 'Balans manfiy bo\'lib qolardi' });
        if (delta > 0) await core.tgSafe('sendMessage', { chat_id: uid, parse_mode: 'HTML', text: tr(u.lang).admin_credit_uzs(delta, nb) });
        return json(res, 200, { ok: true, balance: nb });
      }
      if (m[2] === 'block') { await db.setBlocked(uid, !!b.blocked); return json(res, 200, { ok: true }); }
      const p = core.product(String(b.product));
      if (!p) return json(res, 400, { error: 'Mahsulot topilmadi' });
      if (await db.paidOrderFor(uid, p.id)) return json(res, 409, { error: 'Foydalanuvchida bu plagin allaqachon bor' });
      const id = await db.createOrder(uid, p.id, 'grant', 0, 'XTR', 'pending');
      const o = await core.completeOrder(id, null);
      return json(res, 200, { ok: true, orderId: id, delivered: !!o?.delivered });
    }

    if (route === 'GET /orders') {
      const st = url.searchParams.get('status');
      const page = Math.max(1, int(url.searchParams.get('page')) || 1);
      return json(res, 200, { ...(await db.adminOrders({ status: STATUSES.includes(st) ? st : null, q: url.searchParams.get('q') || '', limit: 25, offset: (page - 1) * 25 })), page, per: 25 });
    }
    // ---------- promo codes ----------
    if (route === 'GET /promos') return json(res, 200, { promos: await db.listPromos() });
    m = /^GET \/promos\/(\d+)\/redemptions$/.exec(route);
    if (m) return json(res, 200, { rows: await db.promoRedemptions(Number(m[1])) });
    if (route === 'POST /promos') {
      const b = await readJson(req);
      const code = db.promoNormalize(b.code);
      if (!/^[A-Z0-9_-]{3,32}$/.test(code)) return json(res, 400, { error: 'Kod 3-32 belgi: lotin harflari, raqam, - yoki _', field: 'code' });
      const stars = b.stars === '' || b.stars == null ? 0 : int(b.stars), uzs = b.uzs === '' || b.uzs == null ? 0 : int(b.uzs);
      if (!Number.isInteger(stars) || !Number.isInteger(uzs) || stars < 0 || uzs < 0 || stars > 1_000_000 || uzs > 1_000_000_000) return json(res, 400, { error: 'Stars yoki so\'m miqdori noto\'g\'ri', field: 'stars' });
      if (stars === 0 && uzs === 0) return json(res, 400, { error: 'Kamida Stars yoki so\'m kiriting', field: 'stars' });
      const max_uses = b.max_uses === '' || b.max_uses == null ? null : int(b.max_uses);
      if (max_uses !== null && (!Number.isInteger(max_uses) || max_uses < 1 || max_uses > 10_000_000)) return json(res, 400, { error: 'Foydalanish limiti 1 dan katta butun son bo\'lsin', field: 'max_uses' });
      const audience = ['all', 'new', 'buyers', 'ids'].includes(b.audience) ? b.audience : 'all';
      let allowed_ids = [];
      if (audience === 'ids') {
        allowed_ids = [...new Set(String(b.ids || '').split(/[\s,;]+/).filter(Boolean).map(Number))];
        if (!allowed_ids.length || allowed_ids.length > 5000 || allowed_ids.some((x) => !Number.isSafeInteger(x) || x <= 0)) return json(res, 400, { error: 'Foydalanuvchi ID larini kiriting (bo\'sh joy yoki vergul bilan)', field: 'ids' });
      }
      const date = (v) => { if (v === '' || v == null) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? undefined : d.toISOString(); };
      const starts_at = date(b.starts_at), expires_at = date(b.expires_at);
      if (starts_at === undefined || expires_at === undefined) return json(res, 400, { error: 'Sana noto\'g\'ri', field: 'expires_at' });
      if (starts_at && expires_at && expires_at <= starts_at) return json(res, 400, { error: 'Tugash sanasi boshlanishdan keyin bo\'lsin', field: 'expires_at' });
      const r = await db.savePromo(b.id ? Number(b.id) : null, { code, stars, uzs, max_uses, audience, allowed_ids, starts_at, expires_at, active: b.active !== false, note: String(b.note || '').slice(0, 200) });
      if (r.error === 'exists') return json(res, 409, { error: 'Bu kod allaqachon mavjud', field: 'code' });
      if (r.error) return json(res, 404, { error: 'Promokod topilmadi' });
      return json(res, 200, { ok: true, promo: r.promo });
    }
    m = /^POST \/promos\/(\d+)\/delete$/.exec(route);
    if (m) return (await db.deletePromo(Number(m[1]))) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'Topilmadi' });

    if (route === 'GET /analytics') return json(res, 200, await db.analytics(int(url.searchParams.get('days')) || 7));
    if (route === 'GET /payments') {
      const page = Math.max(1, int(url.searchParams.get('page')) || 1);
      const type = url.searchParams.get('type') || '', cur = url.searchParams.get('cur') || '';
      return json(res, 200, { ...(await db.adminPayments({ type, cur, q: url.searchParams.get('q') || '', limit: 25, offset: (page - 1) * 25 })), page, per: 25 });
    }
    m = /^POST \/orders\/(\d+)\/(approve|reject|refund|redeliver)$/.exec(route);
    if (m) {
      const o = await db.getOrder(Number(m[1]));
      if (!o) return json(res, 404, { error: 'Buyurtma topilmadi' });
      const act = m[2];
      if (act === 'approve') {
        if (o.status !== 'review') return json(res, 409, { error: `Holat: ${o.status}` });
        try { await core.completeOrder(o.id, null); } catch (e) {
          if (e.code === '23505') { await db.setStatus(o.id, 'rejected'); return json(res, 409, { error: 'Foydalanuvchida bu plagin allaqachon bor - rad etildi' }); }
          throw e;
        }
        return json(res, 200, { ok: true });
      }
      if (act === 'reject') {
        if (o.status !== 'review') return json(res, 409, { error: `Holat: ${o.status}` });
        await db.setStatus(o.id, 'awaiting_receipt');
        await core.tgSafe('sendMessage', { chat_id: o.user_id, parse_mode: 'HTML', text: tr(await core.langOf(o.user_id)).receipt_rejected(o.id) });
        return json(res, 200, { ok: true });
      }
      if (act === 'refund') {
        if (o.status !== 'paid' || o.method !== 'stars' || !o.charge_id) return json(res, 409, { error: 'Faqat to\'langan Stars buyurtmasini qaytarish mumkin' });
        const r = await core.tgSafe('refundStarPayment', { user_id: o.user_id, telegram_payment_charge_id: o.charge_id });
        if (!r) return json(res, 502, { error: 'Telegram qaytarishni rad etdi' });
        await db.setStatus(o.id, 'refunded');
        return json(res, 200, { ok: true });
      }
      if (o.status !== 'paid') return json(res, 409, { error: 'Buyurtma to\'lanmagan' });
      return json(res, 200, { ok: await core.deliver(o) });
    }

    m = /^GET \/receipt\/(\d+)$/.exec(route);
    if (m) {
      const r = await db.getReceipt(Number(m[1]));
      if (!r?.receipt_file_id) return json(res, 404, { error: 'Chek yo\'q' });
      const f = await core.tgSafe('getFile', { file_id: r.receipt_file_id });
      if (!f?.file_path) return json(res, 502, { error: 'Telegram faylni bermadi' });
      const up = await fetch(`https://api.telegram.org/file/bot${tg.token}/${f.file_path}`);
      if (!up.ok) return json(res, 502, { error: 'Faylni olib bo\'lmadi' });
      const ext = path.extname(f.file_path).toLowerCase();
      const type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf' }[ext] || 'application/octet-stream';
      return send(res, 200, Buffer.from(await up.arrayBuffer()), { 'Content-Type': type, 'Content-Disposition': 'inline' });
    }

    // ---------- products: list / upload / create / edit / delete ----------
    if (route === 'GET /products') {
      const sales = await db.productSales();
      return json(res, 200, core.allProducts().map((p) => ({
        id: p.id, name: p.name, category: p.category, version: p.version, tagline: p.tagline, description: p.description, features: p.features,
        price_stars: p.price_stars, price_uzs: p.price_uzs, active: p.active, available: p.available, hasPreview: p.hasPreview,
        hasPackage: !!(p.packageFile || p.remoteKey), size: p.size, sha256: p.sha256, fileName: p.fileName, custom: p.custom, sort_order: p.sort_order,
        mediaVer: p.mediaVer, aspect: p.aspect, format: p.format, previewSize: p.previewSize, sales: sales.get(p.id) || { n: 0, uzs: 0, stars: 0 },
      })));
    }
    if (route === 'GET /upload/info') {
      return json(res, 200, { mode: core.storage.mode, limits: Object.fromEntries(Object.entries(LIMITS).map(([k, v]) => [k, { max: v.max, ext: v.ext, label: v.label }])) });
    }
    if (route === 'POST /uploads/sign') {
      const b = await readJson(req);
      const lim = LIMITS[b.kind];
      const ext = path.extname(String(b.filename || '')).toLowerCase();
      const size = int(b.size);
      if (!lim) return json(res, 400, { error: 'Fayl turi noto\'g\'ri' });
      if (!lim.ext.includes(ext)) return json(res, 400, { error: `${lim.label} bo'lishi kerak (${lim.ext.join(', ')})` });
      if (!(size > 0) || size > lim.max) return json(res, 400, { error: `Fayl hajmi 1 baytdan ${Math.round(lim.max / 1048576)} MB gacha bo'lsin` });
      const key = core.storage.newKey(b.kind, b.filename);
      return json(res, 200, { key, direct: core.storage.presignPut(key) });
    }
    if (route === 'PUT /uploads/proxy') {
      const key = url.searchParams.get('key') || '';
      const kind = keyKind(key);
      const size = Number(req.headers['content-length']);
      if (!kind) return json(res, 400, { error: 'Kalit noto\'g\'ri' });
      if (!(size > 0) || size > LIMITS[kind].max) return json(res, 413, { error: 'Fayl hajmi chegaradan oshdi' });
      try { await core.storage.putStream(key, req, size); } catch (e) { console.error('[upload]', e.message); return json(res, 502, { error: 'Omborga yuklab bo\'lmadi' }); }
      return json(res, 200, { ok: true });
    }
    m = /^GET \/media\/([a-z0-9-]+)\.(mp4|jpg)$/.exec(route);
    if (m) {
      const p = core.product(m[1]);
      if (!p || !p.hasPreview) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
      const isVideo = m[2] === 'mp4';
      const type = isVideo ? 'video/mp4' : 'image/jpeg';
      const local = isVideo ? p.previewFile : p.posterFile;
      if (local) return serveFile(req, res, local, { type, cache: 'private, max-age=300' });
      const key = isVideo ? p.previewKey : p.posterKey;
      const loc = core.storage.locate(key, { type });
      if (loc.file) return serveFile(req, res, loc.file, { type, cache: 'private, max-age=300' });
      await core.storage.pipeTo(req, res, key, { type });
      return;
    }
    if (route === 'POST /products' || /^POST \/products\/[a-z0-9-]+$/.test(route)) {
      const b = await readJson(req);
      const creating = route === 'POST /products';
      const id = creating ? String(b.id || '').toLowerCase().trim() : route.split('/').pop();
      const existing = db.getProduct(id);
      if (creating) {
        if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(id)) return json(res, 400, { error: 'ID: 3-40 belgi, faqat kichik lotin harflari, raqam va "-"' });
        if (existing) return json(res, 409, { error: 'Bu ID band, boshqasini tanlang' });
      } else if (!existing) return json(res, 404, { error: 'Mahsulot topilmadi' });
      const v = checkProductFields(b, creating);
      if (v.error) return json(res, 400, { error: v.error });
      const files = await finalizeFiles(b, creating);
      if (files.error) return json(res, 400, { error: files.error, field: files.field });
      if (creating) await db.createProduct({ id, active: true, ...files.fields, ...v.fields });
      else await db.updateProduct(id, { ...files.fields, ...v.fields });
      // uploaded files that were replaced are no longer needed (legacy seed files are never deleted)
      for (const col of ['pkg_key', 'preview_key', 'poster_key']) {
        if (files.fields[col] && existing?.[col] && existing[col] !== files.fields[col]) await core.storage.remove(existing[col]);
      }
      return json(res, 200, { ok: true, id });
    }
    m = /^POST \/products\/([a-z0-9-]+)\/delete$/.exec(route);
    if (m) {
      const p = db.getProduct(m[1]);
      if (!p) return json(res, 404, { error: 'Mahsulot topilmadi' });
      const r = await db.deleteProduct(m[1]);
      if (r.error) {
        const why = [r.sold ? `${r.sold} ta to'langan/qaytarilgan buyurtma` : '', r.waiting ? `${r.waiting} ta chek tekshiruvi kutilmoqda` : ''].filter(Boolean).join(' va ');
        return json(res, 409, { error: `Bu mahsulotni o'chirib bo'lmaydi${why ? `: ${why} bor` : ''}. Mijozlar sotib olgan faylni qayta yuklab olishi uchun u saqlanadi. "Sotuvda" kalitini o'chirib yashiring.` });
      }
      for (const k of [p.pkg_key, p.preview_key, p.poster_key]) if (k) await core.storage.remove(k);
      return json(res, 200, { ok: true });
    }

    if (route === 'GET /settings') return json(res, 200, { card_text: db.getSetting('card_text') || '', referral_percent: core.refPercent() });
    if (route === 'POST /settings') {
      const b = await readJson(req);
      const pct = int(b.referral_percent);
      if (!(pct >= 0 && pct <= 50)) return json(res, 400, { error: 'Referal foizi 0-50 oralig\'ida bo\'lsin' });
      const card = String(b.card_text ?? '').slice(0, 1000);
      await db.setSetting('card_text', card.trim());
      await db.setSetting('referral_percent', pct);
      return json(res, 200, { ok: true });
    }

    if (route === 'GET /broadcast') return json(res, 200, { ...bc, history: loadHist() });
    if (route === 'GET /broadcast/audience') {
      const counts = await Promise.all(SEGS.map((s) => db.audienceIds(s).then((a) => a.length)));
      return json(res, 200, Object.fromEntries(SEGS.map((s, i) => [s, counts[i]])));
    }
    if (route === 'PUT /broadcast/media') {
      const kind = url.searchParams.get('kind');
      if (!MEDIA[kind]) return json(res, 400, { error: 'Tur noto\'g\'ri' });
      const size = Number(req.headers['content-length']);
      if (!(size > 0) || size > MEDIA[kind].max) return json(res, 413, { error: `Fayl hajmi chegaradan oshdi (${MEDIA[kind].max >> 20} MB gacha)` });
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > MEDIA[kind].max) return json(res, 413, { error: 'Fayl juda katta' }); chunks.push(c); }
      const buffer = Buffer.concat(chunks);
      if (!mediaOk(kind, buffer)) return json(res, 400, { error: kind === 'photo' ? 'Rasm JPG, PNG yoki WEBP bo\'lsin' : kind === 'video' ? 'Video MP4 yoki WEBM bo\'lsin' : 'Fayl bo\'sh' });
      const filename = (url.searchParams.get('name') || 'file').replace(/[^\w.\- ]+/g, '_').slice(-80) || 'file';
      bcMedia = { kind, buffer, filename, fileId: null, size: n };
      return json(res, 200, { ok: true, kind, size: n, filename });
    }
    if (route === 'POST /broadcast/media/clear') { bcMedia = null; return json(res, 200, { ok: true }); }
    if (route === 'POST /broadcast/cancel') { bc.cancelled = true; return json(res, 200, { ok: true }); }
    if (route === 'POST /broadcast' || route === 'POST /broadcast/test') {
      const b = await readJson(req);
      const text = String(b.text || '').trim();
      if ((!text && !(b.media && bcMedia)) || text.length > 4000) return json(res, 400, { error: 'Matn 1-4000 belgi bo\'lsin (yoki fayl biriktiring)' });
      const seg = SEGS.includes(b.seg) ? b.seg : 'all';
      let button = null;
      const bt = String(b.btnText || '').trim(), bu = String(b.btnUrl || '').trim();
      if (bt || bu) {
        if (!bt || bt.length > 32) return json(res, 400, { error: 'Tugma matni 1-32 belgi bo\'lsin' });
        if (!/^https:\/\/[^\s]{3,500}$/i.test(bu)) return json(res, 400, { error: 'Tugma havolasi https:// bilan boshlansin' });
        button = { text: bt, url: bu };
      }
      const useMedia = !!b.media && !!bcMedia;
      const o = { text, seg, button, silent: !!b.silent, media: useMedia ? bcMedia : null };
      if (route.endsWith('/test')) {
        const to = core.adminIds(); let n = 0;
        for (const id of to) if (await sendOne(id, o)) n++;
        if (!n) return json(res, 502, { error: 'Test yuborilmadi (botni /start qilganmisiz?)' });
        return json(res, 200, { ok: true, sent: n });
      }
      if (!(await startBroadcast(o))) return json(res, 409, { error: 'Oldingi yuborish tugamagan' });
      return json(res, 200, { ok: true, total: bc.total });
    }
    return json(res, 404, { error: 'not found' });
  }

  // ---------- entry ----------
  async function handle(req, res, url) {
    if (!enabled) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    try {
      if (url.pathname === BASE || url.pathname === BASE + '/') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, '');
        return send(res, 200, fs.readFileSync(path.join(root, 'admin', 'index.html')), { 'Content-Type': MIME['.html'] });
      }
      const am = /^\/telegram-plugin\/assets\/(admin\.(?:js|css))$/.exec(url.pathname);
      if (am && req.method === 'GET') return send(res, 200, fs.readFileSync(path.join(root, 'admin', am[1])), { 'Content-Type': MIME[path.extname(am[1])] });
      if (url.pathname.startsWith(BASE + '/api/')) return await api(req, res, url);
      return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    } catch (e) {
      console.error('[admin]', e);
      if (!res.headersSent) json(res, 500, { error: 'Server xatosi' }); else res.destroy();
    }
  }

  return { handle, enabled, BASE };
}
