// Web admin panel served at /telegram-plugin (login/password from ADMIN_LOGIN / ADMIN_PASSWORD).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fmt } from './core.mjs';
import { esc } from './util.mjs';
import { tr } from './i18n.mjs';
import { LIMITS, keyKind, isUploadKey } from './storage.mjs';
import { serveFile } from './http.mjs';
import { aspectOf } from './imgsize.mjs';
import { FORMATS } from './format.mjs';
import { isSection, SECTION_DELIVERIES, STOCK_MODES, isStockDelivery, cleanItemFields, parseStockText, STOCK_MAX_ENTRIES } from './sections.mjs';
import { MODELS as TTS_MODEL_IDS } from './tts.mjs';
import { validateSchedule, nextRun, nextRuns, latestSlot } from './schedule.mjs';
import { ENV_KEYS, ENV_GROUPS, ENV_REQUIRED, envCheck, envKnown, envMask, readEnvFile, writeEnvFile } from './envfile.mjs';

const BASE = '/telegram-plugin';
const SESSION_TTL = 12 * 3600;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const STATUSES = ['pending', 'awaiting_receipt', 'review', 'paid', 'rejected', 'refunded', 'cancelled'];

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const int = (v) => (Number.isInteger(Number(v)) && String(v).trim() !== '' ? Number(v) : NaN);

export function createAdmin({ db, core, tg, env, root, envFile = path.join(root, '.env'), restart = () => setTimeout(() => process.exit(0), 600) }) {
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
  // The client's address as the platform proxy saw it: the LAST X-Forwarded-For entry (the proxy APPENDS the address it received the request from;
  // everything to the left of it is whatever the client claimed and may be rotated freely). No proxy header -> the socket address.
  const clientIp = (req) => { const xs = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean); return xs[xs.length - 1] || req.socket.remoteAddress || 'ip'; };

  // brute-force guard: 5 failures -> 15 min lock per IP; plus a global ceiling (an attacker who controls the address still cannot guess faster than this)
  const fails = new Map();
  const GLOBAL_FAILS = 40; const LOCK_MS = 15 * 60000;
  let globalFails = [];
  const locked = (ip) => { const f = fails.get(ip); return f && f.until > Date.now(); };
  const globalLocked = () => { const from = Date.now() - LOCK_MS; globalFails = globalFails.filter((t) => t > from); return globalFails.length >= GLOBAL_FAILS; };
  function failed(ip) {
    const f = fails.get(ip) || { n: 0, until: 0 };
    f.n += 1;
    if (f.n >= 5) { f.until = Date.now() + LOCK_MS; f.n = 0; }
    fails.set(ip, f);
    globalFails.push(Date.now());
  }
  // page numbers and ids from the URL: bound them so an absurd value is an empty page / 404, never a database error
  const pageOf = (url) => Math.min(1_000_000, Math.max(1, int(url.searchParams.get('page')) || 1));
  const sint = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : NaN; };

  const secHeaders = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    // *.fish.audio: voice covers and samples in the Ovoz page come straight from Fish Audio's public storage
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https://*.fish.audio; media-src 'self' blob: https://*.fish.audio; connect-src 'self' https://*.r2.cloudflarestorage.com; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  };
  const send = (res, code, body, headers = {}) => { res.writeHead(code, { ...secHeaders, ...headers }); res.end(body); };
  const json = (res, code, obj, headers = {}) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', ...headers });

  async function readJson(req, limit = 65536) {
    let n = 0;
    const chunks = [];
    for await (const c of req) { n += c.length; if (n > limit) throw new Error('too large'); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return {}; }
  }

  // ---------- product validation ----------
  const text = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
  // kind = { section, delivery, stockMode } (already resolved by resolveKind)
  function checkProductFields(b, creating, kind = { section: 'plugin' }) {
    const f = {};
    const plugin = kind.section === 'plugin';
    const has = (k) => creating || b[k] !== undefined;
    if (has('name')) { f.name = text(b.name, 60); if (f.name.length < 2) return { error: 'Nomi kamida 2 belgidan iborat bo\'lsin' }; }
    if (has('category')) f.category = text(b.category, 30) || 'Boshqa';
    if (has('version')) { f.version = text(b.version, 20) || '1.0.0'; if (!/^[\w.+-]+$/.test(f.version)) return { error: 'Versiya noto\'g\'ri (masalan 1.0.0)' }; }
    if (has('tagline')) { f.tagline = text(b.tagline, 160); if (!f.tagline && kind.section !== 'ai') return { error: 'Qisqa tavsif (shior) kiriting' }; }
    if (has('description')) f.description = text(b.description, 1200);
    if (has('features')) {
      const arr = Array.isArray(b.features) ? b.features : String(b.features ?? '').split('\n');
      f.features = arr.map((x) => text(x, 80)).filter(Boolean).slice(0, 8);
    }
    if (has('price_stars')) { const n = int(b.price_stars); if (!(n >= 1 && n <= 100000)) return { error: 'Stars narxi 1-100000 oralig\'ida bo\'lsin' }; f.price_stars = n; }
    if (has('price_uzs')) { const n = int(b.price_uzs); if (!(n >= 1000 && n <= 100000000)) return { error: 'So\'m narxi 1 000 dan 100 000 000 gacha bo\'lsin' }; f.price_uzs = n; }
    if (plugin && has('format')) { const v = b.format === undefined || b.format === '' ? 'adaptive' : String(b.format); if (!FORMATS.includes(v)) return { error: 'Video turi noto\'g\'ri (long / shorts / adaptive)' }; f.format = v; }
    else if (!plugin && creating) f.format = 'adaptive';   // video format is a plugin-only notion
    if (has('duration')) { const d = String(b.duration ?? '').trim(); if (d.length > 40) return { error: 'Davomiyligi 40 belgidan oshmasin', field: 'duration' }; f.duration = d || null; }
    if (has('instructions')) { const s = text(b.instructions, 100000); if (s.length > 2000) return { error: 'Ko\'rsatma 2000 belgidan oshmasin', field: 'instructions' }; f.instructions = s || null; }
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
  // section / delivery / stock mode of the product being saved (body value, else the stored one, else the default of the section)
  function resolveKind(b, creating, ex) {
    const given = (k) => b[k] !== undefined && b[k] !== null && b[k] !== '';
    const section = given('section') ? String(b.section) : creating ? 'plugin' : (isSection(ex.section) ? ex.section : 'plugin');
    if (!isSection(section)) return { error: 'Bo\'lim noto\'g\'ri (plugin / program / ai)', field: 'section' };
    const delivery = given('delivery') ? String(b.delivery) : creating ? (section === 'ai' ? '' : 'file') : (ex.delivery || 'file');
    if (!delivery) return { error: 'Yetkazib berish turini tanlang', field: 'delivery' };
    if (!SECTION_DELIVERIES[section].includes(delivery)) return { error: 'Bu bo\'lim uchun bunday yetkazib berish turi mumkin emas', field: 'delivery' };
    const stockBased = isStockDelivery(delivery);
    const stockMode = !stockBased ? 'unique' : given('stock_mode') ? String(b.stock_mode) : creating ? 'unique' : (ex.stock_mode || 'unique');
    if (!STOCK_MODES.includes(stockMode)) return { error: 'Rejim noto\'g\'ri (unique / shared)', field: 'stock_mode' };
    return { section, delivery, stockMode, stockBased };
  }
  const uzPlural = (n) => `${n} ta`;
  // Changing what a product IS is blocked once history depends on it. Returns an error string or ''.
  async function kindConflict(id, ex, kind) {
    const sectionChanged = kind.section !== ex.section;
    const deliveryChanged = kind.delivery !== ex.delivery;
    const modeChanged = kind.stockBased && isStockDelivery(ex.delivery) && kind.stockMode !== ex.stock_mode;
    if (!sectionChanged && !deliveryChanged && !modeChanged) return '';
    const u = await db.productUsage(id);
    if ((sectionChanged || deliveryChanged) && u.paid) return `Bu mahsulotda ${uzPlural(u.paid)} to'langan buyurtma bor - bo'lim yoki yetkazib berish turini o'zgartirib bo'lmaydi. Yangi mahsulot yarating.`;
    if (deliveryChanged && u.stock) return `Zaxirada ${uzPlural(u.stock)} element bor - yetkazib berish turini o'zgartirishdan oldin ularni o'chiring.`;
    if (modeChanged && u.sold) return `${uzPlural(u.sold)} element sotilgan - zaxira rejimini (alohida / hammaga bir xil) o'zgartirib bo'lmaydi.`;
    if (modeChanged && u.paid && ex.stock_mode === 'shared') return `Bu mahsulot ${uzPlural(u.paid)} marta sotilgan - rejimni o'zgartirib bo'lmaydi (mijozlar ma'lumotni qayta olishi kerak).`;
    if (modeChanged && u.reserved) return `${uzPlural(u.reserved)} element hozir buyurtma uchun band qilingan - birozdan keyin urinib ko'ring.`;
    return '';
  }

  // Verifies the files the browser uploaded (right place, right size, right file type) and returns the DB columns to store.
  // ctx = { section, delivery, ex }: plugin = package + preview + poster all required on create (as always); program / ai: only the package of a file delivery.
  async function finalizeFiles(b, creating, ctx = { section: 'plugin', delivery: 'file', ex: null }) {
    const fields = {};
    const plugin = ctx.section === 'plugin';
    const exp = ctx.ex && core.product(ctx.ex.id);
    const hasPkg = !!(exp && (exp.packageFile || exp.remoteKey));
    const required = { package: ctx.delivery === 'file' && (creating || !hasPkg), preview: plugin && creating, poster: plugin && creating };
    if (ctx.delivery !== 'file' && b.package_key) return { error: 'Bu yetkazib berish turi uchun ZIP fayl kerak emas', field: 'package_key' };
    // only the offending upload is discarded; the other uploaded files stay so the admin can retry with a corrected one
    const fail = async (error, badKey, field) => { if (badKey && isUploadKey(badKey)) await core.storage.remove(badKey); return { error, field }; };
    const kinds = [['package', 'package_key'], ['preview', 'preview_key'], ['poster', 'poster_key']];
    for (const [kind, prop] of kinds) {
      const key = b[prop];
      if (!key) { if (required[kind]) return fail(`${{ package: plugin ? 'Plagin ZIP fayli' : 'Dastur ZIP fayli', preview: 'Namuna video', poster: 'Poster rasm' }[kind]} yuklanmagan`); continue; }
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
  const SEGS = ['all', 'buyers', 'nobuyers', 'lang_uz', 'lang_en', 'lang_ru', 'inactive_3', 'inactive_7', 'inactive_30'];
  const loadHist = () => { try { return JSON.parse(db.getSetting('bc_history') || '[]'); } catch { return []; } };
  // ---- inline keyboard under a message (broadcast + private message) ----
  // rows = [[{ kind: 'url' | 'app' | 'product', text, url?, product? }]]: a link, the Mini App, or one product's page in the Mini App
  const KB = { rows: 8, perRow: 3, total: 12, text: 40 };
  const KB_URL = /^(https:\/\/|tg:\/\/)[^\s]{3,500}$/i;
  function parseButtons(b) {
    let rows = Array.isArray(b.buttons) ? b.buttons : null;
    if (!rows && (String(b.btnText || '').trim() || String(b.btnUrl || '').trim())) rows = [[{ kind: 'url', text: b.btnText, url: b.btnUrl }]];   // the old single button
    if (!rows) return { rows: [] };
    if (!rows.every(Array.isArray)) return { error: 'Tugmalar noto\'g\'ri', field: 'buttons' };
    rows = rows.filter((r) => r.length);
    if (rows.length > KB.rows) return { error: `Ko'pi bilan ${KB.rows} qator tugma`, field: 'buttons' };
    if (rows.reduce((a, r) => a + r.length, 0) > KB.total) return { error: `Ko'pi bilan ${KB.total} ta tugma`, field: 'buttons' };
    const out = [];
    for (const [i, r] of rows.entries()) {
      if (r.length > KB.perRow) return { error: `${i + 1}-qator: bir qatorda ko'pi bilan ${KB.perRow} ta tugma`, field: 'buttons' };
      const row = [];
      for (const [j, x] of r.entries()) {
        const at = `${i + 1}-qator, ${j + 1}-tugma`;
        const kind = ['url', 'app', 'product'].includes(x?.kind) ? x.kind : 'url';
        const text = String(x?.text ?? '').trim();
        if (!text || Array.from(text).length > KB.text) return { error: `${at}: matn 1-${KB.text} belgi bo'lsin`, field: 'buttons' };
        if (kind === 'url') {
          const url = String(x.url ?? '').trim();
          if (!KB_URL.test(url)) return { error: `${at}: havola https:// (yoki tg://) bilan boshlansin`, field: 'buttons' };
          row.push({ kind, text, url });
        } else {
          if (!core.httpsUrl()) return { error: `${at}: Mini App tugmasi uchun PUBLIC_URL (https) sozlanmagan`, field: 'buttons' };
          if (kind === 'product') {
            const p = core.product(String(x.product || ''));
            if (!p || !p.listed) return { error: `${at}: mahsulot topilmadi yoki sotuvda emas`, field: 'buttons' };
            row.push({ kind, text, product: p.id });
          } else row.push({ kind, text });
        }
      }
      out.push(row);
    }
    return { rows: out };
  }
  const kbMarkup = (rows) => rows.map((r) => r.map((x) => (x.kind === 'url' ? { text: x.text, url: x.url }
    : { text: x.text, web_app: { url: x.kind === 'product' ? `${core.httpsUrl()}/?p=${encodeURIComponent(x.product)}` : core.httpsUrl() } })));
  const msgExtra = (o) => ({
    link_preview_options: { is_disabled: true },
    ...(o.silent ? { disable_notification: true } : {}),
    ...(o.buttons?.length ? { reply_markup: { inline_keyboard: kbMarkup(o.buttons) } } : {}),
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
  // o.onDone(result) (optional): awaited after the last message, before the sender is free again (a scheduled run records its result there)
  async function startBroadcast(o) {
    if (bc.running && !o.reserved) return false;   // o.reserved: the scheduler took the sender itself (see schedTickOne)
    bc.running = true;   // taken before the first await: a manual broadcast and a scheduled one can never both pass the check
    let ids;
    try { ids = await db.audienceIds(o.seg); } catch (e) { bc.running = false; throw e; }
    Object.assign(bc, { total: ids.length, sent: 0, failed: 0, cancelled: false, seg: o.seg, startedAt: Date.now(), sched: o.sched || null });
    (async () => {
      for (const id of ids) {
        if (bc.cancelled) break;
        if (await sendOne(id, o)) bc.sent++; else bc.failed++;
        await new Promise((ok) => setTimeout(ok, 45));
      }
      if (o.onDone) await Promise.resolve().then(() => o.onDone({ total: bc.total, sent: bc.sent, failed: bc.failed, ...(bc.cancelled ? { cancelled: true } : {}) })).catch((e) => console.error('[broadcast done]', e.message));
      bc.running = false;
      if (o.media && bcMedia === o.media) bcMedia = null;
      const h = [{ at: bc.startedAt, seg: o.seg, total: bc.total, sent: bc.sent, failed: bc.failed, cancelled: bc.cancelled, media: o.media?.kind || null, buttons: (o.buttons || []).reduce((a, r) => a + r.length, 0), text: o.text.slice(0, 160), ...(o.sched ? { sched: o.sched } : {}) }, ...loadHist()].slice(0, 10);
      await db.setSetting('bc_history', JSON.stringify(h)).catch(() => {});
    })().catch((e) => { console.error('[broadcast]', e); bc.running = false; });
    return true;
  }

  // one attachment from a raw PUT body (broadcast / automatic broadcast) -> { media } | { status, error }
  async function readMedia(req, url) {
    const kind = url.searchParams.get('kind');
    if (!MEDIA[kind]) return { status: 400, error: 'Tur noto\'g\'ri' };
    const size = Number(req.headers['content-length']);
    if (!(size > 0) || size > MEDIA[kind].max) return { status: 413, error: `Fayl hajmi chegaradan oshdi (${MEDIA[kind].max >> 20} MB gacha)` };
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > MEDIA[kind].max) return { status: 413, error: 'Fayl juda katta' }; chunks.push(c); }
    const buffer = Buffer.concat(chunks);
    if (!mediaOk(kind, buffer)) return { status: 400, error: kind === 'photo' ? 'Rasm JPG, PNG yoki WEBP bo\'lsin' : kind === 'video' ? 'Video MP4 yoki WEBM bo\'lsin' : 'Fayl bo\'sh' };
    const filename = (url.searchParams.get('name') || 'file').replace(/[^\w.\- ]+/g, '_').slice(-80) || 'file';
    return { media: { kind, buffer, filename, fileId: null, size: n } };
  }

  // ---------- automatic broadcasts: stored messages that go out by a schedule (timing rules: src/schedule.mjs, Tashkent time) ----------
  const SCHED_MAX = 20;
  const SCHED_TICK_MS = 30e3;
  const SCHED_LATE_MS = 60 * 60e3;   // more than an hour late (the server was down, or a long broadcast held it): skipped, never sent late
  const SCHED_BUSY_MS = 5 * 60e3;    // the sender is busy with another broadcast: look again in 5 minutes
  // storage.remove() deletes only keys of the upload kinds (KEY_RE in src/storage.mjs): an 'up/sched/...' key could never be removed again,
  // so the attachment is stored under the 'preview' kind, its file name prefixed with "sched-"
  const SCHED_KEY_KIND = 'preview';
  let schedMedia = null;   // the attachment waiting for the next save of the editor { kind, buffer, filename, fileId, size }
  const schedOut = (s) => ({ id: s.id, title: s.title, enabled: s.enabled, text: s.text, buttons: s.buttons, seg: s.seg, silent: s.silent,
    media: s.media ? { kind: s.media.kind, filename: s.media.filename, size: s.media.size } : null, schedule: s.schedule,
    nextRunAt: s.nextRunAt, lastRunAt: s.lastRunAt, lastResult: s.lastResult, runs: s.runs, createdAt: s.createdAt });
  // the editor's body -> { fields, mode } | { error, field }; ex = the stored schedule when editing (its attachment may be kept)
  function checkSched(b, ex) {
    const title = String(b.title ?? '').replace(/\s+/g, ' ').trim();
    if (!title || [...title].length > 60) return { error: 'Nomi 1-60 belgi bo\'lsin', field: 'title' };
    const body = String(b.text ?? '').replace(/\r/g, '').trim();
    if (body.length > 4000) return { error: 'Matn 4000 belgidan oshmasin', field: 'text' };
    const seg = b.seg === undefined || b.seg === null || b.seg === '' ? 'all' : String(b.seg);
    if (!SEGS.includes(seg)) return { error: 'Auditoriya noto\'g\'ri', field: 'seg' };
    const kb = parseButtons(b);
    if (kb.error) return kb;
    const v = validateSchedule(b.schedule);
    if (v.error) return v;
    const mode = b.media === undefined || b.media === null ? (ex ? 'keep' : 'none') : String(b.media);
    if (!(ex ? ['keep', 'pending', 'none'] : ['pending', 'none']).includes(mode)) return { error: 'Fayl holati noto\'g\'ri', field: 'media' };
    if (mode === 'pending' && !schedMedia) return { error: 'Biriktirilgan fayl topilmadi - qayta biriktiring', field: 'media' };
    if (!body && !(mode === 'pending' || (mode === 'keep' && ex?.media))) return { error: 'Matn 1-4000 belgi bo\'lsin (yoki fayl biriktiring)', field: 'text' };
    const enabled = b.enabled === undefined ? true : !!b.enabled;
    const nextRunAt = enabled ? nextRun(v.schedule, Date.now()) : null;
    if (enabled && nextRunAt === null) return { error: 'Bu vaqt o\'tib ketgan - kelajakdagi sana va vaqtni tanlang', field: 'schedule' };
    return { fields: { title, enabled, text: body, buttons: kb.rows, seg, silent: !!b.silent, schedule: v.schedule, nextRunAt }, mode };
  }
  // the pending attachment -> object storage (it must outlive restarts: a monthly message goes out weeks later)
  async function storeSchedMedia() {
    const m = schedMedia;
    const key = core.storage.newKey(SCHED_KEY_KIND, `sched-${m.filename}`);
    await core.storage.putStream(key, Readable.from([m.buffer]), m.size);
    return { kind: m.kind, key, filename: m.filename, size: m.size, fileId: m.fileId || null };   // a draft test may already have given a file_id
  }
  // a stored attachment ready for sendOne: Telegram's file_id when known (no upload at all), else the bytes. undefined = the file is gone
  async function schedMediaOf(s) {
    if (!s.media) return null;
    const { kind, filename, fileId, key } = s.media;
    if (fileId) return { kind, filename, fileId, buffer: null };
    const buffer = await core.storage.getBuffer(key);
    return buffer ? { kind, filename, fileId: null, buffer } : undefined;
  }
  // sendOne writes the file_id into the media object after the first upload: keep it for the next runs
  const keepFileId = async (s, media) => {
    if (s.media && media?.fileId && media.fileId !== s.media.fileId) await db.schedSetFileId(s.id, s.media.key, media.fileId).catch((e) => console.error('[schedule] file_id', e.message));
  };
  const schedMsg = (s, media) => ({ text: s.text, seg: s.seg, buttons: s.buttons, silent: s.silent, media, sched: s.title });
  // hands a schedule to the single sender. ranAt = what is recorded as last_run_at. -> { total } | { busy } | { lost } (attachment gone, no text)
  async function runSched(s, ranAt, { reserved = false, preloaded } = {}) {
    let media = preloaded;
    if (preloaded === undefined || preloaded === 'none') {
      try { media = preloaded === 'none' ? undefined : await schedMediaOf(s); } catch (e) { if (reserved) bc.running = false; throw e; }
    }
    if (media === undefined) {
      console.error('[schedule]', s.id, 'attachment missing in storage', s.media?.key);
      if (!s.text) { if (reserved) bc.running = false; return { lost: true }; }
    }
    const o = { ...schedMsg(s, media || null), reserved,
      onDone: async (r) => { await db.schedSaveResult(s.id, r, ranAt); await keepFileId(s, o.media); } };
    try { if (!(await startBroadcast(o))) return { busy: true }; } catch (e) { bc.running = false; throw e; }
    return { total: bc.total };
  }
  const SKIP = (skipped) => ({ total: 0, sent: 0, failed: 0, skipped });
  // one due schedule (s was read with next_run_at <= now). Every write is a claimDue: whatever another instance did first wins, nothing runs twice.
  async function schedTickOne(s, now) {
    const slot = latestSlot(s.schedule, s.slotAt ?? s.nextRunAt, now);   // a newer regular moment may have passed meanwhile: that one counts
    // "Hozir yuborish" of this very schedule started less than an hour before this moment (or is still sending): the same people
    // already got it - this regular moment is skipped, not sent twice
    const manual = manualRuns.get(s.id);
    if (manual && slot - manual < SCHED_LATE_MS && slot >= manual - SCHED_BUSY_MS) {
      if (!(await db.claimDue(s.id, s.nextRunAt, nextRun(s.schedule, now)))) return 'lost';
      manualRuns.delete(s.id);
      await db.schedSaveResult(s.id, SKIP('manual'));
      return 'skipped';
    }
    if (now - slot > SCHED_LATE_MS) {
      const next = nextRun(s.schedule, now);
      if (!(await db.claimDue(s.id, s.nextRunAt, next))) return 'lost';
      await db.schedSaveResult(s.id, SKIP(s.slotAt !== null && s.nextRunAt > s.slotAt ? 'busy' : 'missed'));
      return 'skipped';
    }
    if (bc.running) return (await db.claimDue(s.id, s.nextRunAt, now + SCHED_BUSY_MS, slot)) ? 'postponed' : 'lost';
    // the attachment is read BEFORE the claim: a passing storage error (R2 500) means "try again in 5 minutes", never a silently lost run
    let media;
    try { media = await schedMediaOf(s); }
    catch (e) { console.error('[schedule]', s.id, 'attachment read failed, retrying', e.message); return (await db.claimDue(s.id, s.nextRunAt, now + SCHED_BUSY_MS, slot)) ? 'postponed' : 'lost'; }
    bc.running = true;   // the sender is taken across the claim: a manual broadcast started meanwhile gets "busy", not a second sender
    let claimed;
    try { claimed = await db.claimDue(s.id, s.nextRunAt, nextRun(s.schedule, now)); } catch (e) { bc.running = false; throw e; }
    if (!claimed) { bc.running = false; return 'lost'; }
    let r;
    try { r = await runSched(claimed, now, { reserved: true, preloaded: media === undefined ? 'none' : media }); }
    catch (e) {   // e.g. the audience query failed after the claim: put this moment back, it is retried in 5 minutes
      bc.running = false;
      console.error('[schedule]', s.id, 'start failed, retrying', e.message);
      await db.claimDue(s.id, claimed.nextRunAt, now + SCHED_BUSY_MS, slot).catch(() => {});
      return 'postponed';
    }
    if (r.lost) { await db.schedSaveResult(s.id, SKIP('media')); return 'skipped'; }
    return 'sent';
  }
  // every enabled schedule that is due at `now`; one failing schedule never stops the others. -> [{ id, action }] (for tests / logs)
  const manualRuns = new Map();   // schedule id -> when its "Hozir yuborish" started (this process)
  const schedBusy = new Set();   // ids this process is handling right now: an overlapping pass leaves them alone (other instances: claimDue)
  async function tick({ now = Date.now() } = {}) {
    const out = [];
    for (const s of await db.schedDue(now)) {
      if (schedBusy.has(s.id)) continue;
      schedBusy.add(s.id);
      try { out.push({ id: s.id, action: await schedTickOne(s, now) }); }
      catch (e) { console.error('[schedule]', s.id, e.message); out.push({ id: s.id, action: 'error' }); }
      finally { schedBusy.delete(s.id); }
    }
    return out;
  }
  let schedTimer = null; let ticking = false;
  function startScheduler() {
    if (schedTimer) return;
    const run = () => { if (ticking) return; ticking = true; tick().catch((e) => console.error('[schedule]', e.message)).finally(() => { ticking = false; }); };
    schedTimer = setInterval(run, SCHED_TICK_MS); schedTimer.unref();
    setTimeout(run, 5000).unref();   // first look shortly after boot (the database is warm by then)
  }

  // ---------- private message to ONE customer (user card -> "Xabar") ----------
  // the attachment waits per customer (an admin may prepare two cards at once); forgotten after 30 minutes
  const dmMedia = new Map();
  const DM_TTL = 30 * 60 * 1000;
  const dmMediaOf = (uid) => { const m = dmMedia.get(uid); if (m && Date.now() - m.at > DM_TTL) { dmMedia.delete(uid); return null; } return m || null; };
  // Telegram's answer in words the admin understands
  function dmError(e) {
    const d = String(e?.message || ''); const c = e?.code;
    if (c === 403 || /blocked by the user|user is deactivated|bot can't initiate/i.test(d)) return "Mijoz botni bloklagan yoki akkauntini o'chirgan - xabar yetkazilmadi";
    if (/chat not found|peer_id_invalid/i.test(d)) return 'Mijoz botni hali ishga tushirmagan - xabar yetkazilmadi';
    if (c === 429) return "Telegram cheklovi - bir daqiqadan keyin qayta urinib ko'ring";
    if (c === undefined || c === null || c >= 500) return "Telegram'ga ulanib bo'lmadi - qayta urinib ko'ring";
    return `Telegram xatosi: ${d.replace(/^\w+:\s*/, '').slice(0, 140)}`;
  }
  const badHtml = (e) => /can't parse entities|unsupported start tag|can't find end tag|unexpected end tag/i.test(String(e?.message || ''));
  // like sendOne, but keeps Telegram's error (the admin must know WHY one message did not arrive). -> { r } | { e }
  async function dmSend(uid, o) {
    const call = async (method, params, files = null) => { try { return { r: await tg.call(method, params, files) }; } catch (e) { return { e }; } };
    const extra = msgExtra(o);
    const m = o.media;
    if (!m) {
      let x = await call('sendMessage', { chat_id: uid, text: o.text, parse_mode: 'HTML', ...extra });
      if (x.e && badHtml(x.e)) x = await call('sendMessage', { chat_id: uid, text: o.text, ...extra });   // broken HTML -> plain text
      return x;
    }
    const { link_preview_options, reply_markup, ...base } = extra; void link_preview_options;
    const cap = o.text.length <= 1024;   // a longer text follows as its own message (it carries the button)
    const go = (html) => call(MEDIA[m.kind].method, { chat_id: uid, ...base, ...(m.kind === 'video' ? { supports_streaming: true } : {}),
      ...(cap ? { ...(o.text ? { caption: o.text, ...(html ? { parse_mode: 'HTML' } : {}) } : {}), ...(reply_markup ? { reply_markup } : {}) } : {}) },
    { [m.kind]: { buffer: m.buffer, filename: m.filename } });
    let x = await go(true);
    if (x.e && badHtml(x.e)) x = await go(false);
    if (x.e || cap) return x;
    return dmSend(uid, { ...o, media: null });
  }

  // the bot's @username for the "Botga o'tish" preset (asked once)
  let botName = null;
  async function botUser() {
    if (botName === null) { try { botName = (await tg.call('getMe'))?.username || ''; } catch { return ''; } }
    return botName;
  }

  // ---------- referral helpers ----------
  const REF_KINDS = ['telegram', 'youtube', 'instagram', 'other'];
  const REF_MAX_CHANNELS = 10;   // one URL button each in the bot's join message
  const REF_HOSTS = { youtube: /(^|\.)(youtube\.com|youtu\.be)$/i, instagram: /(^|\.)(instagram\.com|instagr\.am)$/i };
  // only http(s) links are ever stored (the bot opens them as buttons / redirects); returns the trimmed text or ''
  function cleanHttpUrl(v) {
    const sv = String(v ?? '').trim();
    if (!sv || sv.length > 500 || /\s/.test(sv)) return '';
    try { const u = new URL(sv); return u.protocol === 'http:' || u.protocol === 'https:' ? sv : ''; } catch { return ''; }
  }
  // a youtube / instagram link that points elsewhere is a WARNING, not an error (shortened links, custom domains)
  function hostWarning(kind, url) {
    const re = REF_HOSTS[kind];
    if (!re) return '';
    let host = ''; try { host = new URL(url).hostname; } catch { /* checked before */ }
    return re.test(host) ? '' : `Havola ${kind === 'youtube' ? 'YouTube' : 'Instagram'} manziliga o'xshamaydi (${host}). Baribir saqlandi.`;
  }
  async function referralOverview() {
    return { stars: core.refStars(), dailyCap: core.refDailyCap(), channels: await db.refChannels(), stats: await db.referralStats() };
  }

  // ---------- text -> voice (Fish Audio) ----------
  // [body key, setting, min, max, label]: the same bounds the customer side clamps to, so what is saved is what customers get
  // only a lower bound: how generous the free allowance / how long a request may be is the owner's call
  const TTS_NUMS = [['free_daily', 'tts_free_daily', 0, 'Kunlik bepul belgilar'], ['price', 'tts_price', 0, '1000 belgi narxi'], ['max', 'tts_max', 1, 'Bir so\'rovdagi belgilar']];
  const TTS_MODELS = ['auto', ...TTS_MODEL_IDS];
  const TTS_LANGS = ['uz', 'en', 'ru'];
  const TTS_MAX_VOICES = 200;   // the bot lists voices 8 per page, the Mini App by language: 200 stays easy to browse
  const VOICE_ID = /^[a-zA-Z0-9_-]{8,64}$/;
  // sample / cover links end up in <img> / <audio> of this panel and the Mini App: only plain https links are kept
  const httpsLink = (v) => { const s = String(v ?? '').trim(); if (!s || s.length > 500 || !/^https:\/\/[^\s"'<>\\]+$/i.test(s)) return ''; try { return new URL(s).protocol === 'https:' ? s : ''; } catch { return ''; } };
  let ttsTesting = false;
  // ---- voice samples made here (Fish "listen" text or an uploaded file), for voices without a Fish sample (added by ID) ----
  // stored in object storage; settings tts_samples = { voiceId: { key, ext, size, v } }; served publicly as /tts-sample/<id>.<ext>?v=
  // so the bot (Telegram fetches the link) and the Mini App can play it
  const SAMPLE_TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav' };
  const SAMPLE_MAX = 10 * 1048576;
  const samplesAll = () => { try { return JSON.parse(db.getSetting('tts_samples') || '{}') || {}; } catch { return {}; } };
  // what kind of audio the bytes are (the name / header the browser sends is not trusted)
  function audioKind(b) {
    if (b.length < 12) return null;
    if (b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
    if (b.toString('latin1', 0, 4) === 'OggS') return 'ogg';
    if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE') return 'wav';
    if (b.toString('latin1', 4, 8) === 'ftyp') return 'm4a';
    return null;
  }
  async function setVoiceSample(voiceId, sample) {
    const vs = core.tts.voices().map((v) => (v.id === voiceId ? { ...v, sample } : v));
    await db.setSetting('tts_voices', JSON.stringify(vs));
  }
  async function storeSample(voiceId, buf, ext) {
    const base = core.httpsUrl();
    if (!base) return { status: 400, error: "PUBLIC_URL (https) sozlanmagan - namuna havolasi bo'lmaydi" };
    const all = samplesAll(); const old = all[voiceId];
    const key = core.storage.newKey('preview', `sample-${voiceId}.${ext}`);   // 'preview' kind: storage.remove() can delete it later
    await core.storage.putStream(key, Readable.from([buf]), buf.length);
    const v = Date.now();
    all[voiceId] = { key, ext, size: buf.length, v };
    await db.setSetting('tts_samples', JSON.stringify(all));
    await setVoiceSample(voiceId, `${base}/tts-sample/${voiceId}.${ext}?v=${v}`);
    if (old?.key && old.key !== key) await core.storage.remove(old.key);
    return { ok: true };
  }
  async function dropSample(voiceId) {
    const all = samplesAll(); const old = all[voiceId];
    if (old) { delete all[voiceId]; await db.setSetting('tts_samples', JSON.stringify(all)); if (old.key) await core.storage.remove(old.key); }
    if (core.tts.voices().some((v) => v.id === voiceId && /\/tts-sample\//.test(v.sample || ''))) await setVoiceSample(voiceId, '');
  }
  // ---- a voice's logo (cover) uploaded here: voices added by ID come without Fish's picture ----
  // same design as the samples: settings tts_covers = { voiceId: { key, ext, size, v } }, 'preview' kind, public /tts-cover/<id>.<ext>?v=
  const COVER_MAX = 10 * 1048576;
  const coversAll = () => { try { return JSON.parse(db.getSetting('tts_covers') || '{}') || {}; } catch { return {}; } };
  // the picture's kind from its first bytes (an SVG or HTML renamed to .png never gets an image/* type from this server)
  function imageKind(b) {
    if (b.length < 12) return null;
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
    if (b.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
    if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
    return null;
  }
  async function setVoiceCover(voiceId, cover) {
    const vs = core.tts.voices().map((v) => (v.id === voiceId ? { ...v, cover } : v));
    await db.setSetting('tts_voices', JSON.stringify(vs));
  }
  async function storeCover(voiceId, buf, ext) {
    const base = core.httpsUrl();
    if (!base) return { status: 400, error: "PUBLIC_URL (https) sozlanmagan - logo havolasi bo'lmaydi" };
    const all = coversAll(); const old = all[voiceId];
    const key = core.storage.newKey('preview', `cover-${voiceId}.${ext}`);
    await core.storage.putStream(key, Readable.from([buf]), buf.length);
    const v = Date.now();
    all[voiceId] = { key, ext, size: buf.length, v };
    await db.setSetting('tts_covers', JSON.stringify(all));
    await setVoiceCover(voiceId, `${base}/tts-cover/${voiceId}.${ext}?v=${v}`);
    if (old?.key && old.key !== key) await core.storage.remove(old.key);
    return { ok: true };
  }
  async function dropCover(voiceId) {
    const all = coversAll(); const old = all[voiceId];
    if (old) { delete all[voiceId]; await db.setSetting('tts_covers', JSON.stringify(all)); if (old.key) await core.storage.remove(old.key); }
    if (core.tts.voices().some((v) => v.id === voiceId && /\/tts-cover\//.test(v.cover || ''))) await setVoiceCover(voiceId, '');
  }
  async function ttsOverview(days) {
    const d = [1, 7, 30].includes(Number(days)) ? Number(days) : 7;
    await core.tts.teamsReady?.();   // which Fish accounts the keys belong to (cached 6 h): the header shows accounts / parallel slots
    const config = core.tts.config();
    return { config, keySet: config.keySet, enabled: core.tts.enabled(), speeds: core.tts.SPEEDS, maxVoices: TTS_MAX_VOICES,
      speed: { live: core.tts.speedInfo(), report: await db.ttsSpeed(d) }, stats: await db.ttsStats(d) };
  }
  // the voice list as the admin arranged it -> { voices } | { error, field }; order is kept (the first ones are shown first to customers)
  function checkVoices(list) {
    if (!Array.isArray(list)) return { error: 'Ovozlar ro\'yxati noto\'g\'ri', field: 'voices' };
    if (list.length > TTS_MAX_VOICES) return { error: `Ko'pi bilan ${TTS_MAX_VOICES} ta ovoz`, field: 'voices' };
    const out = []; const seen = new Set();
    for (const [i, v] of list.entries()) {
      const at = `${i + 1}-ovoz`;
      const id = String(v?.id ?? '').trim();
      if (!VOICE_ID.test(id)) return { error: `${at}: ID noto'g'ri (8-64 ta harf, raqam, _ yoki -)`, field: 'voices', index: i };
      if (seen.has(id)) return { error: `${at}: bu ovoz ro'yxatda allaqachon bor`, field: 'voices', index: i };
      seen.add(id);
      const name = String(v.name ?? '').replace(/\s+/g, ' ').trim();
      if (!name || [...name].length > 40) return { error: `${at}: nomi 1-40 belgi bo'lsin`, field: 'voices', index: i };
      const lang = v.lang === undefined || v.lang === null ? '' : String(v.lang);
      if (lang && !TTS_LANGS.includes(lang)) return { error: `${at}: til uz / en / ru (yoki bo'sh) bo'lsin`, field: 'voices', index: i };
      const gender = v.gender === undefined || v.gender === null ? '' : String(v.gender);
      if (gender && !core.tts.GENDERS.includes(gender)) return { error: `${at}: jinsi male / female / child (yoki bo'sh) bo'lsin`, field: 'voices', index: i };
      const desc = String(v.desc ?? '').replace(/\s+/g, ' ').trim();
      if ([...desc].length > 80) return { error: `${at}: tavsif 80 belgigacha bo'lsin`, field: 'voices', index: i };
      out.push({ id, name, lang, ...(gender ? { gender } : {}), ...(desc ? { desc } : {}), default: v.default === true, sample: httpsLink(v.sample), cover: httpsLink(v.cover) });
    }
    const defs = out.filter((v) => v.default).length;
    if (defs > 1) return { error: 'Faqat bitta ovoz asosiy (standart) bo\'lishi mumkin', field: 'voices' };
    if (out.length && !defs) out[0].default = true;   // customers who never picked a voice get the first one
    return { voices: out };
  }

  // ---------- Server (ENV): the .env file this server reads (secrets masked: the last 4 characters at most) ----------
  // a change asks for the admin password again (a stolen session alone cannot read or replace keys), takes effect after a restart
  async function passOk(p, ip) {
    if (locked(ip) || globalLocked()) return false;
    if (typeof p === 'string' && safeEq(p, password)) { fails.delete(ip); return true; }
    failed(ip); await new Promise((r) => setTimeout(r, 600)); return false;
  }
  function envState() {
    const file = readEnvFile(envFile);
    const keys = ENV_KEYS.map((k) => {
      const fv = file[k.name] ?? ''; const pv = process.env[k.name];
      const fromProcess = pv !== undefined && pv !== '';
      return { name: k.name, group: k.group, help: k.help, secret: !!k.secret, danger: !!k.danger, required: ENV_REQUIRED.includes(k.name),
        set: !!fv, shown: envMask(k.name, fv), fromProcess, pending: !fromProcess && (fv || '') !== (env[k.name] || '') };
    });
    return { groups: ENV_GROUPS, keys, managed: env.SERVICE_MANAGED === '1', pending: keys.filter((k) => k.pending).map((k) => k.name), file: path.basename(envFile) };
  }

  // ---------- API ----------
  async function api(req, res, url) {
    const route = `${req.method} ${url.pathname.slice(BASE.length + 4)}`; // strip "/telegram-plugin/api"
    const ip = clientIp(req);
    // ids in the path are bigint columns: anything beyond 15 digits cannot exist (and would only make the database throw)
    if (/\/\d{16,}(\/|$)/.test(url.pathname)) return json(res, 404, { error: 'Topilmadi' });

    if (route === 'POST /login') {
      if (locked(ip) || globalLocked()) return json(res, 429, { error: 'Ko\'p urinish. 15 daqiqadan keyin qayta urinib ko\'ring.' });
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
    if (route === 'GET /server/env') return json(res, 200, envState());
    if (route === 'POST /server/env') {   // { password, set: { NAME: value }, unset: [NAME] } - all checked before anything is written
      const b = await readJson(req);
      if (!(await passOk(b.password, ip))) return json(res, 403, { error: "Admin paroli noto'g'ri", field: 'password' });
      const changes = {};
      for (const [k, v] of Object.entries(b.set && typeof b.set === 'object' ? b.set : {})) {
        const err = envCheck(k, String(v ?? '').trim()); if (err) return json(res, 400, { error: `${k}: ${err}`, field: k });
        changes[k] = String(v).trim();
      }
      for (const k of Array.isArray(b.unset) ? b.unset : []) {
        if (!envKnown(k)) return json(res, 400, { error: `${k}: noma'lum`, field: k });
        if (ENV_REQUIRED.includes(k)) return json(res, 400, { error: `${k} majburiy - o'chirib bo'lmaydi (yangi qiymat kiriting)`, field: k });
        changes[k] = null;
      }
      if (!Object.keys(changes).length) return json(res, 400, { error: "Hech narsa o'zgarmadi" });
      writeEnvFile(envFile, changes);
      const names = Object.keys(changes);
      console.log('[env] changed from the admin panel:', names.join(', '));   // names only, never values
      core.notifyAdmins?.(`⚙️ <b>Server sozlamalari o'zgartirildi</b> (admin panel): ${names.map((n) => `<code>${n}</code>`).join(', ')}\nQayta ishga tushirilganda kuchga kiradi.`)?.catch?.(() => {});
      return json(res, 200, envState());
    }
    if (route === 'POST /server/restart') {   // { password }: systemd starts the process again with the saved .env
      const b = await readJson(req);
      if (!(await passOk(b.password, ip))) return json(res, 403, { error: "Admin paroli noto'g'ri", field: 'password' });
      if (env.SERVICE_MANAGED !== '1') return json(res, 409, { error: "Bu server avtomatik qayta ishga tushmaydi (systemd emas) - qo'lda qayta ishga tushiring" });
      const file = readEnvFile(envFile);
      const miss = ENV_REQUIRED.filter((n) => !process.env[n] && (!file[n] || envCheck(n, file[n])));
      if (miss.length) return json(res, 409, { error: `Avval kiriting: ${miss.join(', ')}` });
      console.log('[env] restart requested from the admin panel');
      json(res, 200, { ok: true, restarting: true });
      restart();
      return;
    }
    if (route === 'GET /me') return json(res, 200, { ok: true, publicUrl: core.publicUrl(), appUrl: core.httpsUrl(), botUser: await botUser(), storage: core.storage.mode, ephemeral: core.storage.mode === 'local' && !!env.RENDER, stockKey: { configured: db.sealer.configured, weak: db.sealer.weak, ...(await db.stockHealth()) } });
    // seals stock that was added before STOCK_KEY existed (counts only in the answer and the log, never values)
    if (route === 'POST /stock/seal') {
      if (!db.sealer.configured) return json(res, 409, { error: 'STOCK_KEY sozlanmagan - avval serverda STOCK_KEY ni kiriting' });
      if (db.sealer.weak) return json(res, 409, { error: 'STOCK_KEY juda qisqa (16 belgidan kam) - 32+ tasodifiy belgi qo\'ying, so\'ng shifrlang' });
      const r = await db.sealPlainStock();
      console.log('[stock] seal', `rows=${r.sealed} shared=${r.shared}`);
      return json(res, 200, { ok: true, ...r, ...(await db.stockHealth()) });
    }

    if (route === 'GET /dashboard') {
      const d = await db.adminDashboard();
      const all = core.allProducts();
      d.stats.lowStock = all.filter((p) => p.active && p.stockBased && p.stockMode === 'unique' && p.stock.available <= 2)
        .map((p) => ({ id: p.id, name: p.name, available: p.stock.available })).sort((a, b) => a.available - b.available || a.name.localeCompare(b.name));
      d.stats.sections = { plugin: 0, program: 0, ai: 0 };
      for (const p of all) if (p.listed) d.stats.sections[p.section] += 1;
      d.referral = await db.referralStats();   // { invited, pending, rewarded, starsPaid, today }
      return json(res, 200, d);
    }

    if (route === 'GET /users') {
      const page = pageOf(url);
      return json(res, 200, { ...(await db.adminUsers({ q: url.searchParams.get('q') || '', active: Number(url.searchParams.get('active')) || 0, limit: 25, offset: (page - 1) * 25 })), page, per: 25 });
    }
    let m = /^GET \/users\/(\d+)$/.exec(route);
    if (m) { const d = await db.adminUserDetail(Number(m[1])); return d ? json(res, 200, d) : json(res, 404, { error: 'Topilmadi' }); }

    // ---- private message to this customer ----
    m = /^PUT \/users\/(\d+)\/message\/media$/.exec(route);
    if (m) {
      const uid = Number(m[1]); const kind = url.searchParams.get('kind');
      if (!(await db.getUser(uid))) return json(res, 404, { error: 'Mijoz topilmadi' });
      if (!MEDIA[kind]) return json(res, 400, { error: 'Tur noto\'g\'ri' });
      const size = Number(req.headers['content-length']);
      if (!(size > 0) || size > MEDIA[kind].max) return json(res, 413, { error: `Fayl hajmi chegaradan oshdi (${MEDIA[kind].max >> 20} MB gacha)` });
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > MEDIA[kind].max) return json(res, 413, { error: 'Fayl juda katta' }); chunks.push(c); }
      const buffer = Buffer.concat(chunks);
      if (!mediaOk(kind, buffer)) return json(res, 400, { error: kind === 'photo' ? 'Rasm JPG, PNG yoki WEBP bo\'lsin' : kind === 'video' ? 'Video MP4 yoki WEBM bo\'lsin' : 'Fayl bo\'sh' });
      const filename = (url.searchParams.get('name') || 'file').replace(/[^\w.\- ]+/g, '_').slice(-80) || 'file';
      dmMedia.set(uid, { kind, buffer, filename, size: n, at: Date.now() });
      return json(res, 200, { ok: true, kind, size: n, filename });
    }
    m = /^POST \/users\/(\d+)\/message\/media\/clear$/.exec(route);
    if (m) { dmMedia.delete(Number(m[1])); return json(res, 200, { ok: true }); }
    m = /^POST \/users\/(\d+)\/message$/.exec(route);
    if (m) {
      const uid = Number(m[1]);
      const user = await db.getUser(uid);
      if (!user) return json(res, 404, { error: 'Mijoz topilmadi' });
      const b = await readJson(req);
      const raw = String(b.text ?? '').trim();
      const media = b.media ? dmMediaOf(uid) : null;
      if (b.media && !media) return json(res, 400, { error: 'Biriktirilgan fayl topilmadi - qayta biriktiring', field: 'media' });
      if ((!raw && !media) || raw.length > 4000) return json(res, 400, { error: 'Matn 1-4000 belgi bo\'lsin (yoki fayl biriktiring)', field: 'text' });
      const kb = parseButtons(b);
      if (kb.error) return json(res, 400, { error: kb.error, field: kb.field });
      const buttons = kb.rows;
      // {ism} = the customer's first name; the optional header line is in the customer's language
      const body = raw.replace(/\{ism\}/gi, esc(user.first_name || ''));
      const text = b.header ? (body ? `${tr(user.lang).dm_header}\n\n${body}` : tr(user.lang).dm_header) : body;
      const x = await dmSend(uid, { text, buttons, silent: !!b.silent, media });
      const error = x.e ? dmError(x.e) : null;
      if (x.e) console.error('[dm]', uid, x.e.message);
      const row = await db.addAdminMessage({ userId: uid, text, mediaKind: media?.kind, mediaName: media?.filename, buttons, ok: !x.e, error });
      if (!x.e && media) dmMedia.delete(uid);
      const message = { ...row, text, media_kind: media?.kind || null, media_name: media?.filename || null, buttons, ok: !x.e, error };
      return json(res, 200, x.e ? { ok: false, error, message } : { ok: true, message });
    }

    m = /^POST \/users\/(\d+)\/topup-refund$/.exec(route);
    if (m) {
      const b = await readJson(req);
      if (!Number.isSafeInteger(Number(b.tx))) return json(res, 400, { error: 'To\'ldirish ID si noto\'g\'ri' });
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
      if (!p.repeatable && await db.paidOrderFor(uid, p.id)) return json(res, 409, { error: 'Foydalanuvchida bu mahsulot allaqachon bor' });
      const id = await db.createOrder(uid, p.id, 'grant', 0, 'XTR', 'pending');
      let o;
      try { o = await core.completeOrder(id, null); } catch (e) { if (e.code === 'NO_STOCK') return json(res, 409, { error: 'Zaxira tugagan' }); throw e; }
      return json(res, 200, { ok: true, orderId: id, delivered: !!o?.delivered });
    }

    if (route === 'GET /orders') {
      const st = url.searchParams.get('status');
      const page = pageOf(url);
      return json(res, 200, { ...(await db.adminOrders({ status: STATUSES.includes(st) ? st : null, undelivered: url.searchParams.get('undelivered') === '1', q: url.searchParams.get('q') || '', limit: 25, offset: (page - 1) * 25 })), page, per: 25 });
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
      const r = await db.savePromo(b.id ? sint(b.id) || -1 : null, { code, stars, uzs, max_uses, audience, allowed_ids, starts_at, expires_at, active: b.active !== false, note: String(b.note || '').slice(0, 200) });
      if (r.error === 'exists') return json(res, 409, { error: 'Bu kod allaqachon mavjud', field: 'code' });
      if (r.error) return json(res, 404, { error: 'Promokod topilmadi' });
      return json(res, 200, { ok: true, promo: r.promo });
    }
    m = /^POST \/promos\/(\d+)\/delete$/.exec(route);
    if (m) return (await db.deletePromo(Number(m[1]))) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'Topilmadi' });

    if (route === 'GET /analytics') return json(res, 200, await db.analytics(int(url.searchParams.get('days')) || 7));
    if (route === 'GET /payments') {
      const page = pageOf(url);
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
          if (e.code === 'NO_STOCK') return json(res, 409, { error: 'Zaxira tugagan' });
          if (e.code === '23505') {
            // paid, but the customer already owns it: the order is closed, the customer and the admins are told (the money is returned by hand)
            await core.onDuplicateOwned(o.id);
            return json(res, 409, { error: 'Foydalanuvchida bu mahsulot allaqachon bor - buyurtma rad etildi, mijozga xabar yuborildi. Pulni qo\'lda qaytaring.', refresh: true });
          }
          throw e;
        }
        return json(res, 200, { ok: true });
      }
      if (act === 'reject') {
        if (o.status !== 'review') return json(res, 409, { error: `Holat: ${o.status}` });
        // a Stars order parked in review (refund failed after the item ran out) has no receipt to reject: refund it or approve it after restocking
        if (o.method === 'stars') return json(res, 409, { error: 'Stars buyurtmasida chek yo\'q - uni rad etib bo\'lmaydi. Stars ni qaytaring yoki zaxira qo\'shib tasdiqlang.' });
        await db.setStatus(o.id, 'awaiting_receipt');
        await core.tgSafe('sendMessage', { chat_id: o.user_id, parse_mode: 'HTML', text: tr(await core.langOf(o.user_id)).receipt_rejected(o.id) });
        return json(res, 200, { ok: true });
      }
      if (act === 'refund') {
        // paid Stars orders, and Stars orders parked in review after the automatic refund failed (the item had run out)
        const parked = o.status === 'review' && o.method === 'stars' && !!o.charge_id;
        if (!parked && (o.status !== 'paid' || o.method !== 'stars' || !o.charge_id)) return json(res, 409, { error: 'Faqat to\'langan Stars buyurtmasini qaytarish mumkin' });
        const r = await core.tgSafe('refundStarPayment', { user_id: o.user_id, telegram_payment_charge_id: o.charge_id });
        if (!r) return json(res, 502, { error: 'Telegram qaytarishni rad etdi' });
        if (parked) {
          await db.markRefunded(o.id, o.charge_id, 'Qo\'lda qaytarildi (zaxira tugagan)');
          const p = core.product(o.product_id);
          await core.tgSafe('sendMessage', { chat_id: o.user_id, parse_mode: 'HTML', text: tr(await core.langOf(o.user_id)).nostock_refund(p ? p.name : o.product_id, o.public_id, o.amount) });
        } else await db.setStatus(o.id, 'refunded');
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
        // sections / stock (never the shared payload or any item content)
        section: p.section, delivery: p.delivery, stock_mode: p.stockMode, duration: p.duration, instructions: p.instructions, has_shared: p.hasShared,
        shared_state: p.stockBased ? db.sharedState(p.id) : 'none', unreadable: p.unreadable, stock: p.stock, soldOut: p.soldOut, listed: p.listed, hasCover: p.hasCover,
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
      const isVideo = m[2] === 'mp4';
      if (!p || !(isVideo ? p.hasPreview : p.hasCover)) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
      const type = isVideo ? 'video/mp4' : 'image/jpeg';
      const local = isVideo ? p.previewFile : p.posterFile;
      if (local) return serveFile(req, res, local, { type, cache: 'private, max-age=300' });
      const key = isVideo ? p.previewKey : p.posterKey;
      const loc = core.storage.locate(key, { type });
      if (loc.file) return serveFile(req, res, loc.file, { type, cache: 'private, max-age=300' });
      await core.storage.pipeTo(req, res, key, { type });
      return;
    }
    // ---------- stock manager (account / link / text items of a product) ----------
    m = /^GET \/products\/([a-z0-9-]+)\/stock$/.exec(route);
    if (m) {
      const p = core.product(m[1]);
      if (!p) return json(res, 404, { error: 'Mahsulot topilmadi' });
      if (!p.stockBased) return json(res, 400, { error: 'Bu mahsulotda zaxira yo\'q (fayl bilan yetkaziladi)' });
      const st = url.searchParams.get('status');
      const page = pageOf(url);
      return json(res, 200, await db.listStock(p.id, { status: ['available', 'reserved', 'sold'].includes(st) ? st : 'all', page, per: 25 }));
    }
    m = /^POST \/products\/([a-z0-9-]+)\/stock$/.exec(route);
    if (m) {
      const p = core.product(m[1]);
      if (!p) return json(res, 404, { error: 'Mahsulot topilmadi' });
      if (!p.stockBased || p.stockMode !== 'unique') return json(res, 409, { error: 'Zaxira faqat "har biriga alohida" rejimidagi akkaunt / havola / matn mahsulotlariga qo\'shiladi' });
      let b;
      try { b = await readJson(req, 4 * 1024 * 1024); } catch { return json(res, 413, { error: 'Matn juda katta (bir martada 500 tagacha yozuv)' }); }
      const txt = String(b.text ?? '');
      if (!txt.trim()) return json(res, 400, { error: 'Zaxira matnini kiriting', field: 'text' });
      const parsed = parseStockText(txt, p.delivery);
      if (parsed.truncated) return json(res, 400, { error: `Bir martada ko'pi bilan ${STOCK_MAX_ENTRIES} ta yozuv qo'shish mumkin - matnni bo'lib yuboring`, field: 'text' });
      const r = parsed.items.length ? await db.addStock(p.id, parsed.items) : { added: 0, duplicates: 0 };
      console.log('[stock] add', p.id, `added=${r.added} duplicates=${r.duplicates} invalid=${parsed.invalid.length}`);   // counts only, never values
      return json(res, 200, { ok: true, added: r.added, duplicates: r.duplicates, invalid: parsed.invalid });
    }
    m = /^POST \/products\/([a-z0-9-]+)\/stock\/(\d+)\/delete$/.exec(route);
    if (m) {
      if (!db.getProduct(m[1])) return json(res, 404, { error: 'Mahsulot topilmadi' });
      if (!sint(m[2])) return json(res, 404, { error: 'Element topilmadi' });
      return (await db.deleteStock(m[1], sint(m[2]))) ? json(res, 200, { ok: true }) : json(res, 409, { error: 'Bu element topilmadi yoki sotilgan / band qilingan - o\'chirib bo\'lmaydi' });
    }
    m = /^POST \/products\/([a-z0-9-]+)\/stock\/(\d+)\/reveal$/.exec(route);
    if (m) {
      const r = sint(m[2]) ? await db.revealStock(m[1], sint(m[2])) : { found: false };
      if (!r.found) return json(res, 404, { error: 'Element topilmadi' });
      console.log('[stock] reveal', m[1], m[2]);   // audit trail: who / what, never the values
      if (!r.fields) return json(res, 409, { error: 'Kalit mos kelmadi - element ochilmadi (STOCK_KEY tekshiring)', code: 'unreadable' });
      return json(res, 200, { ok: true, fields: r.fields });
    }

    if (route === 'POST /products' || /^POST \/products\/[a-z0-9-]+$/.test(route)) {
      const b = await readJson(req);
      const creating = route === 'POST /products';
      const id = creating ? String(b.id || '').toLowerCase().trim() : route.split('/').pop();
      const existing = db.getProduct(id);
      if (creating) {
        if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(id)) return json(res, 400, { error: 'ID: 3-40 belgi, faqat kichik lotin harflari, raqam va "-"' });
        if (id.startsWith('rs-')) return json(res, 400, { error: '"rs-" bilan boshlanadigan ID Reseller API uchun band', field: 'id' });
        if (existing) return json(res, 409, { error: 'Bu ID band, boshqasini tanlang' });
      } else if (!existing) return json(res, 404, { error: 'Mahsulot topilmadi' });
      const kind = resolveKind(b, creating, existing || {});
      if (kind.error) return json(res, 400, { error: kind.error, field: kind.field });
      if (!creating) { const why = await kindConflict(id, existing, kind); if (why) return json(res, 409, { error: why }); }
      const v = checkProductFields(b, creating, kind);
      if (v.error) return json(res, 400, { error: v.error, ...(v.field ? { field: v.field } : {}) });
      // shared payload (same link / text / account for every buyer): undefined = keep, null = drop, object = replace
      let shared;
      if (kind.stockBased && kind.stockMode === 'shared') {
        if (b.shared !== undefined && b.shared !== null) {
          const c = cleanItemFields(kind.delivery, b.shared);
          if (c.error) return json(res, 400, { error: c.error, field: `shared.${c.field}` });
          shared = c.fields;
        } else if (creating || kind.delivery !== existing.delivery || existing.stock_mode !== 'shared' || !existing.shared_data) {
          return json(res, 400, { error: 'Hamma uchun bir xil ma\'lumotni kiriting', field: 'shared' });
        }
      } else if (!creating && existing.shared_data) shared = null;
      const files = await finalizeFiles(b, creating, { section: kind.section, delivery: kind.delivery, ex: existing });
      if (files.error) return json(res, 400, { error: files.error, field: files.field });
      const kindFields = { section: kind.section, delivery: kind.delivery, stock_mode: kind.stockMode };
      // optional media of programs / AI products can be removed again
      if (kind.section !== 'plugin' && !creating) {
        if (b.clear_preview && !files.fields.preview_key) Object.assign(files.fields, { preview_key: null, preview_size: null });
        if (b.clear_poster && !files.fields.poster_key) Object.assign(files.fields, { poster_key: null });
      }
      if (creating) await db.createProduct({ id, active: true, ...files.fields, ...v.fields, ...kindFields, ...(shared ? { shared } : {}) });
      else await db.updateProduct(id, { ...files.fields, ...v.fields, ...kindFields, ...(shared !== undefined ? { shared } : {}) });
      // uploaded files that were replaced are no longer needed (legacy seed files are never deleted)
      for (const col of ['pkg_key', 'preview_key', 'poster_key']) {
        if (files.fields[col] !== undefined && existing?.[col] && existing[col] !== files.fields[col]) await core.storage.remove(existing[col]);
      }
      core.texts.touch(id);   // translate the (new) texts into uz / en / ru in the background
      return json(res, 200, { ok: true, id });
    }
    // ---- product texts in three languages: view, correct by hand, translate again ----
    m = /^GET \/products\/([a-z0-9-]+)\/i18n$/.exec(route);
    if (m) { const d = core.texts.forAdmin(m[1]); return d ? json(res, 200, d) : json(res, 404, { error: 'Mahsulot topilmadi' }); }
    m = /^POST \/products\/([a-z0-9-]+)\/i18n$/.exec(route);
    if (m) {
      const b = await readJson(req);
      if (!['uz', 'en', 'ru'].includes(b.lang)) return json(res, 400, { error: 'Til noto\'g\'ri', field: 'lang' });
      if (!(await core.texts.saveManual(m[1], b.lang, b))) return json(res, 404, { error: 'Mahsulot topilmadi' });
      return json(res, 200, core.texts.forAdmin(m[1]));
    }
    m = /^POST \/products\/([a-z0-9-]+)\/i18n\/redo$/.exec(route);
    if (m) {
      if (!core.product(m[1])) return json(res, 404, { error: 'Mahsulot topilmadi' });
      const b = await readJson(req);
      try { return json(res, 200, await core.texts.redo(m[1], b.from)); } catch (e) { return json(res, 502, { error: `Tarjima qilinmadi: ${e.message}` }); }
    }
    m = /^POST \/products\/([a-z0-9-]+)\/delete$/.exec(route);
    if (m) {
      const p = db.getProduct(m[1]);
      if (!p) return json(res, 404, { error: 'Mahsulot topilmadi' });
      const r = await db.deleteProduct(m[1]);
      if (r.error) {
        const why = [r.sold ? `${r.sold} ta to'langan/qaytarilgan buyurtma` : '', r.waiting ? `${r.waiting} ta chek tekshiruvi kutilmoqda` : ''].filter(Boolean).join(' va ');
        return json(res, 409, { error: `Bu mahsulotni o'chirib bo'lmaydi${why ? `: ${why} bor` : ''}. Mijozlar sotib olgan mahsulotni qayta olishi uchun u saqlanadi. "Sotuvda" kalitini o'chirib yashiring.` });
      }
      for (const k of [p.pkg_key, p.preview_key, p.poster_key]) if (k) await core.storage.remove(k);
      return json(res, 200, { ok: true });
    }

    // ---------- Reseller API (AI subscriptions bought on demand from the supplier, +markup) ----------
    if (route === 'GET /reseller') return json(res, 200, await core.reseller.overview());
    if (route === 'POST /reseller/sync') { await core.reseller.sync(); return json(res, 200, await core.reseller.overview()); }
    if (route === 'POST /reseller/on') {
      const b = await readJson(req);
      if (b.on && !core.reseller.enabled()) return json(res, 400, { error: "Avval Render'da RESELLER_API_KEY ni sozlang", field: 'on' });
      await core.reseller.setOn(!!b.on);
      return json(res, 200, await core.reseller.overview());
    }
    if (route === 'POST /reseller/settings') {
      const r = await core.reseller.saveSettings(await readJson(req));
      if (r.error) return json(res, 400, r);
      return json(res, 200, await core.reseller.overview());
    }
    if (route === 'POST /reseller/price') {   // { sid, uzs, stars }: '' = automatic again
      const b = await readJson(req);
      const r = await core.reseller.setPrice(String(b.sid ?? '').trim(), b.uzs, b.stars);
      if (r.error) return json(res, 400, r);
      return json(res, 200, await core.reseller.overview());
    }
    // how a reseller product looks in the Mini App: name, short line, description, category, duration, features, cover image.
    // Prices / stock stay with the reseller module; the 3-minute sync never touches these fields.
    if (route === 'POST /reseller/meta') {
      const b = await readJson(req);
      const pid = core.reseller.productOf(String(b.sid ?? '').trim());
      const existing = pid && db.getProduct(pid);
      if (!existing) return json(res, 404, { error: "Avval mahsulotni sotuvga qo'ying", field: 'sid' });
      const pick = Object.fromEntries(['name', 'tagline', 'description', 'category', 'features'].filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
      const v = checkProductFields(pick, false, { section: 'ai' });
      if (v.error) return json(res, 400, { error: v.error, field: v.field || 'name' });
      if (b.duration !== undefined) { v.fields.duration = text(b.duration, 40) || null; }
      const files = await finalizeFiles({ poster_key: b.poster_key }, false, { section: 'ai', delivery: 'text', ex: existing });
      if (files.error) return json(res, 400, { error: files.error, field: files.field || 'poster_key' });
      if (b.clear_poster && !files.fields.poster_key) files.fields.poster_key = null;
      await db.updateProduct(pid, { ...v.fields, ...files.fields });
      core.texts.touch(pid);
      if (files.fields.poster_key !== undefined && existing.poster_key && existing.poster_key !== files.fields.poster_key) await core.storage.remove(existing.poster_key);
      return json(res, 200, await core.reseller.overview());
    }
    if (route === 'POST /reseller/product') {
      const b = await readJson(req);
      const sid = String(b.sid ?? '').trim();
      if (!sid || sid.length > 120) return json(res, 400, { error: 'Mahsulot ID noto\'g\'ri', field: 'sid' });
      const r = await core.reseller.setProduct(sid, !!b.enabled);
      if (r.error) return json(res, 400, r);
      return json(res, 200, await core.reseller.overview());
    }

    // ---------- text -> voice (Fish Audio): switch, model, prices, the voice list, a listen button, statistics ----------
    if (route === 'GET /tts') return json(res, 200, await ttsOverview(url.searchParams.get('days')));
    m = /^GET \/tts\/jobs\/(\d{1,15})$/.exec(route);
    if (m) {   // one generation in full: the whole text, the provider's error, model / format / timing (the "xato" tag opens it)
      const j = await db.ttsJobAdmin(Number(m[1]));
      if (!j) return json(res, 404, { error: 'Topilmadi' });
      return json(res, 200, { job: { id: j.id, userId: j.user_id, name: [j.first_name, j.last_name].filter(Boolean).join(' '), username: j.username || '', source: j.source, text: j.text,
        chars: j.chars, freeChars: j.free_chars, cost: Number(j.cost_uzs) || 0, voice: j.voice_name, voiceId: j.voice_id, speed: Number(j.speed) || 1, model: j.model, format: j.format,
        status: j.status, error: j.error || '', duration: Number(j.duration) || 0, size: Number(j.size_bytes) || 0, created: Number(j.created) || 0, done: Number(j.done) || 0,
        pieces: j.pieces ?? null, waitMs: j.wait_ms ?? null, slowMs: j.slow_ms ?? null, n429: j.n429 ?? null } });
    }
    if (route === 'POST /tts/settings') {   // { on, model, latency, free_daily, price, max }: every key optional; all are checked before anything is stored
      const b = await readJson(req);
      const set = [];
      if (b.model !== undefined) { if (!TTS_MODELS.includes(b.model)) return json(res, 400, { error: `Model noto'g'ri (${TTS_MODELS.join(' / ')})`, field: 'model' }); set.push(['tts_model', b.model]); }
      if (b.latency !== undefined) { if (!core.tts.LATENCIES.includes(b.latency)) return json(res, 400, { error: `Tezlik rejimi noto'g'ri (${core.tts.LATENCIES.join(' / ')})`, field: 'latency' }); set.push(['tts_latency', b.latency]); }
      for (const [k, s, lo, label] of TTS_NUMS) {
        if (b[k] === undefined) continue;
        const v = int(b[k]);
        if (!(Number.isSafeInteger(v) && v >= lo)) return json(res, 400, { error: `${label}: ${fmt(lo)} yoki undan katta butun son kiriting`, field: k });
        set.push([s, String(v)]);
      }
      if (b.on !== undefined) {
        if (b.on && !core.tts.config().keySet) return json(res, 400, { error: "Avval Render'da FISH_API_KEY ni sozlang", field: 'on' });
        set.push(['tts_on', b.on ? '1' : '0']);
      }
      for (const [k, v] of set) await db.setSetting(k, v);
      return json(res, 200, await ttsOverview(url.searchParams.get('days')));
    }
    if (route === 'POST /tts/voices') {
      const r = checkVoices((await readJson(req)).voices);
      if (r.error) return json(res, 400, r);
      await db.setSetting('tts_voices', JSON.stringify(r.voices));
      for (const id of Object.keys(samplesAll())) if (!r.voices.some((v) => v.id === id)) await dropSample(id);   // a removed voice: its stored sample goes too
      for (const id of Object.keys(coversAll())) if (!r.voices.some((v) => v.id === id)) await dropCover(id);   // ...and its uploaded logo
      return json(res, 200, await ttsOverview(url.searchParams.get('days')));
    }
    if (route === 'POST /tts/voices/genders') {   // voices without a gender: from the voice library's tags (male / female / child)
      const r = await core.tts.fillGenders();
      return json(res, 200, { ...(await ttsOverview(url.searchParams.get('days'))), genders: r });
    }
    if (route === 'GET /tts/search') {
      if (!core.tts.config().keySet) return json(res, 400, { error: "FISH_API_KEY sozlanmagan - Render'da kalitni qo'shing" });
      const lang = url.searchParams.get('language') || '';
      try {
        return json(res, 200, await core.tts.searchVoices({ q: String(url.searchParams.get('q') || '').trim().slice(0, 80), language: TTS_LANGS.includes(lang) ? lang : '',
          self: url.searchParams.get('self') === '1', page: Math.min(500, pageOf(url)) }));
      } catch (e) { console.error('[tts] search', e.message); return json(res, 502, { error: `Fish Audio javob bermadi: ${e.message}` }); }
    }
    // the admin listens to a voice before offering it: a short sample, not billed to anybody; one at a time (a double click is not two Fish requests)
    // ---- one voice's sample: made by Fish from a text, uploaded as a file, or removed ----
    m = /^(POST|PUT) \/tts\/voices\/([A-Za-z0-9_-]{8,64})\/sample(\/clear)?$/.exec(route);
    if (m) {
      const voiceId = m[2];
      if (!core.tts.voices().some((v) => v.id === voiceId)) return json(res, 404, { error: 'Ovoz ro\'yxatda topilmadi' });
      if (m[3]) { await dropSample(voiceId); return json(res, 200, await ttsOverview(url.searchParams.get('days'))); }
      let out;
      if (m[1] === 'PUT') {   // an uploaded file (MP3 / M4A / OGG / WAV, up to 10 MB)
        const size = Number(req.headers['content-length']);
        if (!(size > 0) || size > SAMPLE_MAX) return json(res, 413, { error: 'Fayl 10 MB gacha bo\'lsin' });
        const chunks = []; let n = 0;
        for await (const c of req) { n += c.length; if (n > SAMPLE_MAX) return json(res, 413, { error: 'Fayl juda katta' }); chunks.push(c); }
        const buf = Buffer.concat(chunks); const ext = audioKind(buf);
        if (!ext) return json(res, 400, { error: 'Audio fayl MP3, M4A, OGG yoki WAV bo\'lsin' });
        out = await storeSample(voiceId, buf, ext);
      } else {   // Fish reads the given text in this voice
        const b = await readJson(req);
        const text = String(b.text ?? '').replace(/\s+/g, ' ').trim();
        if (!text || [...text].length > 300) return json(res, 400, { error: 'Namuna matni 1-300 belgi bo\'lsin', field: 'text' });
        if (!core.tts.config().keySet) return json(res, 400, { error: "FISH_API_KEY sozlanmagan - Render'da kalitni qo'shing" });
        if (ttsTesting) return json(res, 429, { error: 'Oldingi sinov hali tayyorlanmoqda - biroz kuting' });
        ttsTesting = true;
        let gen;
        try { gen = await core.tts.test(voiceId, text, b.speed); }
        catch (e) { console.error('[tts] sample', e.message); return json(res, 502, { error: e.status === 400 || e.status === 404 ? `Fish Audio: ${e.message}` : `Fish Audio: ${e.message}` }); }
        finally { ttsTesting = false; }
        out = await storeSample(voiceId, gen.audio, 'mp3');
      }
      if (out.error) return json(res, out.status || 400, { error: out.error });
      return json(res, 200, await ttsOverview(url.searchParams.get('days')));
    }
    // ---- one voice's logo: an uploaded JPG / PNG / WEBP (up to 10 MB), or removed ----
    m = /^(POST|PUT) \/tts\/voices\/([A-Za-z0-9_-]{8,64})\/cover(\/clear)?$/.exec(route);
    if (m && (m[1] === 'PUT') !== Boolean(m[3])) {   // PUT = upload, POST …/clear = remove
      const voiceId = m[2];
      if (!core.tts.voices().some((v) => v.id === voiceId)) return json(res, 404, { error: 'Ovoz ro\'yxatda topilmadi' });
      if (m[3]) { await dropCover(voiceId); return json(res, 200, await ttsOverview(url.searchParams.get('days'))); }
      const size = Number(req.headers['content-length']);
      if (!(size > 0) || size > COVER_MAX) return json(res, 413, { error: 'Rasm 10 MB gacha bo\'lsin' });
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > COVER_MAX) return json(res, 413, { error: 'Rasm juda katta' }); chunks.push(c); }
      const buf = Buffer.concat(chunks); const ext = imageKind(buf);
      if (!ext) return json(res, 400, { error: 'Rasm JPG, PNG yoki WEBP bo\'lsin' });
      const out = await storeCover(voiceId, buf, ext);
      if (out.error) return json(res, out.status || 400, { error: out.error });
      return json(res, 200, await ttsOverview(url.searchParams.get('days')));
    }
    if (route === 'POST /tts/test') {
      const b = await readJson(req);
      const voice = String(b.voice ?? '').trim();
      if (!VOICE_ID.test(voice)) return json(res, 400, { error: 'Ovoz ID noto\'g\'ri', field: 'voice' });
      const t = String(b.text ?? '').trim();
      if ([...t].length > 300) return json(res, 400, { error: 'Sinov matni 300 belgidan oshmasin', field: 'text' });
      if (!core.tts.config().keySet) return json(res, 400, { error: "FISH_API_KEY sozlanmagan - Render'da kalitni qo'shing" });
      if (ttsTesting) return json(res, 429, { error: 'Oldingi sinov hali tayyorlanmoqda - biroz kuting' });
      ttsTesting = true;
      let out;
      try { out = await core.tts.test(voice, t, b.speed); }
      catch (e) { console.error('[tts] test', e.message); return json(res, 502, { error: e.status === 400 || e.status === 404 ? 'Fish Audio bu ovozni topmadi (ID ni tekshiring)' : `Fish Audio: ${e.message}` }); }
      finally { ttsTesting = false; }
      return send(res, 200, out.audio, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(out.audio.length), 'X-Tts-Model': out.model });
    }

    if (route === 'GET /settings') {
      const base = core.httpsUrl() || core.publicUrl();
      const ck = core.click;
      return json(res, 200, { card_text: db.getSetting('card_text') || '', pay: { switches: core.paySwitches(), live: core.payMethods() },
        click: { enabled: ck.enabled(), merchantApi: ck.merchantApi(), fiscal: ck.fiscal(), serviceId: ck.cfg.serviceId, merchantId: ck.cfg.merchantId,
          prepareUrl: base ? `${base}/click/prepare` : '', completeUrl: base ? `${base}/click/complete` : '', https: !!core.httpsUrl(),
          stats: await db.clickStats() } });
    }
    if (route === 'POST /settings') {   // referral_percent (the old 10 % scheme) is ignored if an old client still sends it
      const b = await readJson(req);
      if (b.card_text !== undefined) await db.setSetting('card_text', String(b.card_text ?? '').slice(0, 1000).trim());
      if (b.pay_methods !== undefined) {   // { click, balance, card, stars, wallet }: true / false; at least one must stay on
        if (!b.pay_methods || typeof b.pay_methods !== 'object') return json(res, 400, { error: "To'lov usullari noto'g'ri", field: 'pay_methods' });
        const next = { ...core.paySwitches() };
        for (const m of core.PAY_METHODS) if (typeof b.pay_methods[m] === 'boolean') next[m] = b.pay_methods[m];
        if (!core.PAY_METHODS.some((m) => next[m])) return json(res, 400, { error: "Kamida bitta to'lov usuli yoqilgan bo'lishi kerak", field: 'pay_methods' });
        await db.setSetting('pay_methods', JSON.stringify(next));
      }
      return json(res, 200, { ok: true, pay: { switches: core.paySwitches(), live: core.payMethods() } });
    }

    // ---------- referral: Stars per friend + the channels a friend must join ----------
    if (route === 'GET /referral') return json(res, 200, await referralOverview());
    if (route === 'POST /referral/settings') {
      const b = await readJson(req);
      const stars = b.stars === undefined ? undefined : int(b.stars);
      const cap = b.dailyCap === undefined ? undefined : int(b.dailyCap);
      if (stars !== undefined && !(stars >= 1 && stars <= 10000)) return json(res, 400, { error: 'Har bir do\'st uchun Stars 1-10000 oralig\'ida bo\'lsin', field: 'stars' });
      if (cap !== undefined && !(cap >= 0 && cap <= 100000)) return json(res, 400, { error: 'Kunlik chegara 0-100000 oralig\'ida bo\'lsin (0 = cheklanmagan)', field: 'dailyCap' });
      if (stars !== undefined) await db.setSetting('ref_stars', stars);
      if (cap !== undefined) await db.setSetting('ref_daily_cap', cap);
      return json(res, 200, { ok: true, stars: core.refStars(), dailyCap: core.refDailyCap() });
    }
    if (route === 'POST /referral/channels') {
      const b = await readJson(req);
      const kind = String(b.kind ?? '');
      if (!REF_KINDS.includes(kind)) return json(res, 400, { error: 'Turi noto\'g\'ri (telegram, youtube, instagram yoki other)', field: 'kind' });
      if ((await db.refChannels()).length >= REF_MAX_CHANNELS) return json(res, 409, { error: `Kanallar soni ${REF_MAX_CHANNELS} tadan oshmasin` });
      const title = text(b.title, 120);
      let fields; let warning = '';
      if (kind === 'telegram') {
        const chat = String(b.chat ?? b.url ?? '').trim();
        if (!chat) return json(res, 400, { error: 'Kanalni kiriting: @kanal yoki https://t.me/kanal', field: 'chat' });
        let v;
        try { v = await core.verifyTelegramChannel(chat); }
        catch (e) {
          if (e.code === 'BAD_REF') return json(res, 400, { error: 'Kanal manzili noto\'g\'ri. Masalan: @kanal yoki https://t.me/kanal yoki -100...', field: 'chat' });
          return json(res, 400, { error: 'Kanal topilmadi. Avval botni kanalga ADMIN qilib qo\'shing, so\'ng qayta urinib ko\'ring.', field: 'chat' });
        }
        if ((await db.refChannels()).some((c) => c.chat_id && c.chat_id === v.chat_id)) return json(res, 409, { error: 'Bu kanal allaqachon qo\'shilgan', field: 'chat' });
        // an optional invite link (needed for private channels): "https://t.me/+..." or "t.me/+..."; with no "chat" field the link itself names the channel
        const given = b.chat === undefined ? '' : String(b.url ?? '').trim();
        const link = !given ? '' : cleanHttpUrl(/^https?:\/\//i.test(given) ? given : /^(www\.)?(t|telegram)\.me\//i.test(given) ? `https://${given}` : '');
        if (given && !link) return json(res, 400, { error: 'Taklif havolasi http(s):// bilan boshlansin', field: 'url' });
        const url = link || v.url;
        if (!url) return json(res, 400, { error: 'Shaxsiy kanal uchun taklif havolasini kiriting (https://t.me/+...)', field: 'url' });
        fields = { kind, title: title || v.title, url, chat_id: v.chat_id, check_state: v.check_state };
      } else {
        const url = cleanHttpUrl(b.url);
        if (!url) return json(res, 400, { error: 'Havola http:// yoki https:// bilan boshlansin', field: 'url' });
        if (title.length < 2) return json(res, 400, { error: 'Sarlavhani kiriting (kamida 2 belgi)', field: 'title' });
        warning = hostWarning(kind, url);
        fields = { kind, title, url, chat_id: null, check_state: 'unknown' };
      }
      const channel = await db.addRefChannel(fields);
      return json(res, 200, { ok: true, channel, ...(warning ? { warning } : {}) });
    }
    m = /^POST \/referral\/channels\/(\d+)(?:\/(delete|move|check))?$/.exec(route);
    if (m) {
      const id = Number(m[1]);
      const ch = await db.getRefChannel(id);
      if (!ch) return json(res, 404, { error: 'Kanal topilmadi' });
      const b = await readJson(req);
      if (m[2] === 'delete') { await db.deleteRefChannel(id); return json(res, 200, { ok: true }); }
      if (m[2] === 'move') {
        const dir = int(b.dir);
        if (dir !== -1 && dir !== 1) return json(res, 400, { error: 'Yo\'nalish noto\'g\'ri (-1 yoki 1)', field: 'dir' });
        return json(res, 200, { ok: true, moved: await db.moveRefChannel(id, dir) });
      }
      if (m[2] === 'check') {
        if (ch.kind !== 'telegram' || !ch.chat_id) return json(res, 400, { error: 'Faqat Telegram kanallarini tekshirish mumkin (YouTube / Instagram uchun "havolani ochdi" hisoblanadi)' });
        let state;
        try { state = (await core.verifyTelegramChannel(ch.chat_id)).check_state; }
        catch (e) {
          if (e.code === 'NOT_FOUND') state = 'not_found';
          else if (e.code === 'TG_ERROR' && e.state) state = e.state;
          else return json(res, 200, { ok: true, unreachable: true, channel: ch });   // transient Telegram failure: the stored state stays
        }
        return json(res, 200, { ok: true, channel: await db.updateRefChannel(id, { check_state: state }) });
      }
      const f = {}; let warning = '';
      if (b.title !== undefined) { f.title = text(b.title, 120); if (!f.title) return json(res, 400, { error: 'Sarlavhani kiriting', field: 'title' }); }
      if (b.url !== undefined) {
        const url = cleanHttpUrl(b.url);
        if (!url) return json(res, 400, { error: 'Havola http:// yoki https:// bilan boshlansin', field: 'url' });
        f.url = url; warning = ch.kind === 'telegram' ? '' : hostWarning(ch.kind, url);
      }
      if (b.active !== undefined) f.active = !!b.active;
      return json(res, 200, { ok: true, channel: await db.updateRefChannel(id, f), ...(warning ? { warning } : {}) });
    }

    // ---------- automatic broadcasts ----------
    if (route === 'GET /schedules') {
      const counts = await Promise.all(SEGS.map((sg) => db.audienceIds(sg).then((a) => a.length)));
      return json(res, 200, { items: (await db.schedList()).map(schedOut), now: Date.now(), audience: Object.fromEntries(SEGS.map((sg, i) => [sg, counts[i]])), broadcastRunning: bc.running, max: SCHED_MAX });
    }
    if (route === 'PUT /schedules/media') {
      const r = await readMedia(req, url);
      if (r.error) return json(res, r.status, { error: r.error });
      schedMedia = r.media;
      return json(res, 200, { ok: true, kind: r.media.kind, size: r.media.size, filename: r.media.filename });
    }
    if (route === 'POST /schedules/media/clear') { schedMedia = null; return json(res, 200, { ok: true }); }
    if (route === 'POST /schedules/next') {
      const v = validateSchedule((await readJson(req)).schedule);
      if (v.error) return json(res, 400, v);
      return json(res, 200, { next: nextRuns(v.schedule, Date.now(), 5) });
    }
    // an unsaved draft to the admins (the pending attachment stays for the save; its file_id is kept and reused)
    if (route === 'POST /schedules/test') {
      const b = await readJson(req);
      const body = String(b.text ?? '').replace(/\r/g, '').trim();
      if (b.media === 'pending' && !schedMedia) return json(res, 400, { error: 'Biriktirilgan fayl topilmadi - qayta biriktiring', field: 'media' });
      const media = b.media === 'pending' ? schedMedia : null;
      if ((!body && !media) || body.length > 4000) return json(res, 400, { error: 'Matn 1-4000 belgi bo\'lsin (yoki fayl biriktiring)', field: 'text' });
      const kb = parseButtons(b);
      if (kb.error) return json(res, 400, { error: kb.error, field: kb.field });
      let n = 0;
      for (const id of core.adminIds()) if (await sendOne(id, { text: body, buttons: kb.rows, silent: !!b.silent, media })) n++;
      if (!n) return json(res, 502, { error: 'Test yuborilmadi (botni /start qilganmisiz?)' });
      return json(res, 200, { ok: true, sent: n });
    }
    if (route === 'POST /schedules') {
      const b = await readJson(req);
      const v = checkSched(b, null);
      if (v.error) return json(res, 400, { error: v.error, field: v.field });
      if ((await db.schedCount()) >= SCHED_MAX) return json(res, 409, { error: `Ko'pi bilan ${SCHED_MAX} ta avto xabar` });
      const media = v.mode === 'pending' ? await storeSchedMedia() : null;
      if (media) schedMedia = null;
      return json(res, 200, { item: schedOut(await db.schedCreate({ ...v.fields, media })) });
    }
    m = /^POST \/schedules\/(\d+)(?:\/(toggle|delete|run|test))?$/.exec(route);
    if (m) {
      const id = Number(m[1]);
      const ex = await db.schedGet(id);
      if (!ex) return json(res, 404, { error: 'Avto xabar topilmadi' });
      const act = m[2];
      if (act === 'delete') {
        await db.schedDelete(id);
        if (ex.media?.key) await core.storage.remove(ex.media.key);
        return json(res, 200, { ok: true });
      }
      if (act === 'toggle') {
        const on = !!(await readJson(req)).enabled;
        const next = on ? nextRun(ex.schedule, Date.now()) : null;
        if (on && next === null) return json(res, 400, { error: 'Bu vaqt o\'tib ketgan - avval sana va vaqtni o\'zgartiring', field: 'schedule' });
        return json(res, 200, { item: schedOut(await db.schedSetEnabled(id, on, next)) });
      }
      if (act === 'run') {
        if (bc.running) return json(res, 409, { error: 'Boshqa xabar yuborilmoqda - tugashini kuting' });
        const startedAt = Date.now();
        const r = await runSched(ex, startedAt);
        if (r.total !== undefined) manualRuns.set(ex.id, startedAt);
        if (r.busy) return json(res, 409, { error: 'Boshqa xabar yuborilmoqda - tugashini kuting' });
        if (r.lost) return json(res, 409, { error: 'Biriktirilgan fayl omborda topilmadi - faylni qayta biriktiring' });
        return json(res, 200, { ok: true, total: r.total });
      }
      if (act === 'test') {
        const media = await schedMediaOf(ex);
        if (media === undefined && !ex.text) return json(res, 409, { error: 'Biriktirilgan fayl omborda topilmadi - faylni qayta biriktiring' });
        const o = schedMsg(ex, media || null);
        let n = 0;
        for (const uid of core.adminIds()) if (await sendOne(uid, o)) n++;
        await keepFileId(ex, o.media);
        if (!n) return json(res, 502, { error: 'Test yuborilmadi (botni /start qilganmisiz?)' });
        return json(res, 200, { ok: true, sent: n });
      }
      const b = await readJson(req);
      const v = checkSched(b, ex);
      if (v.error) return json(res, 400, { error: v.error, field: v.field });
      const media = v.mode === 'keep' ? ex.media : v.mode === 'pending' ? await storeSchedMedia() : null;
      if (v.mode === 'pending') schedMedia = null;
      const item = await db.schedUpdate(id, { ...v.fields, media });
      if (!item) { if (v.mode === 'pending') await core.storage.remove(media.key); return json(res, 404, { error: 'Avto xabar topilmadi' }); }   // deleted meanwhile
      if (ex.media?.key && ex.media.key !== media?.key) await core.storage.remove(ex.media.key);   // the replaced / dropped file
      return json(res, 200, { item: schedOut(item) });
    }

    if (route === 'GET /broadcast') return json(res, 200, { ...bc, history: loadHist() });
    if (route === 'GET /broadcast/audience') {
      const counts = await Promise.all(SEGS.map((s) => db.audienceIds(s).then((a) => a.length)));
      return json(res, 200, Object.fromEntries(SEGS.map((s, i) => [s, counts[i]])));
    }
    if (route === 'PUT /broadcast/media') {
      const r = await readMedia(req, url);
      if (r.error) return json(res, r.status, { error: r.error });
      bcMedia = r.media;
      return json(res, 200, { ok: true, kind: r.media.kind, size: r.media.size, filename: r.media.filename });
    }
    if (route === 'POST /broadcast/media/clear') { bcMedia = null; return json(res, 200, { ok: true }); }
    if (route === 'POST /broadcast/cancel') { bc.cancelled = true; return json(res, 200, { ok: true }); }
    if (route === 'POST /broadcast' || route === 'POST /broadcast/test') {
      const b = await readJson(req);
      const text = String(b.text || '').trim();
      if ((!text && !(b.media && bcMedia)) || text.length > 4000) return json(res, 400, { error: 'Matn 1-4000 belgi bo\'lsin (yoki fayl biriktiring)' });
      const seg = SEGS.includes(b.seg) ? b.seg : 'all';
      const kb = parseButtons(b);
      if (kb.error) return json(res, 400, { error: kb.error, field: kb.field });
      const useMedia = !!b.media && !!bcMedia;
      const o = { text, seg, buttons: kb.rows, silent: !!b.silent, media: useMedia ? bcMedia : null };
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

  // startScheduler: called by src/server.mjs (not with NO_BOT=1); tick({ now }): one scheduler pass, for tests
  return { handle, enabled, BASE, startScheduler, tick };
}
