// Web admin panel served at /telegram-plugin (login/password from ADMIN_LOGIN / ADMIN_PASSWORD).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fmt } from './core.mjs';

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
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  };
  const send = (res, code, body, headers = {}) => { res.writeHead(code, { ...secHeaders, ...headers }); res.end(body); };
  const json = (res, code, obj, headers = {}) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', ...headers });

  async function readJson(req) {
    let n = 0;
    const chunks = [];
    for await (const c of req) { n += c.length; if (n > 65536) throw new Error('too large'); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return {}; }
  }

  // ---------- broadcast ----------
  const bc = { running: false, total: 0, sent: 0, failed: 0 };
  async function startBroadcast(text) {
    if (bc.running) return false;
    const ids = await db.allUserIds();
    Object.assign(bc, { running: true, total: ids.length, sent: 0, failed: 0 });
    (async () => {
      for (const id of ids) {
        let r = await core.tgSafe('sendMessage', { chat_id: id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
        if (!r) r = await core.tgSafe('sendMessage', { chat_id: id, text }); // bad HTML -> plain
        if (r) bc.sent++; else bc.failed++;
        await new Promise((ok) => setTimeout(ok, 45));
      }
      bc.running = false;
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
    if (route === 'GET /me') return json(res, 200, { ok: true, publicUrl: core.publicUrl() });

    if (route === 'GET /dashboard') return json(res, 200, await db.adminDashboard());

    if (route === 'GET /users') {
      const page = Math.max(1, int(url.searchParams.get('page')) || 1);
      return json(res, 200, { ...(await db.adminUsers({ q: url.searchParams.get('q') || '', limit: 25, offset: (page - 1) * 25 })), page, per: 25 });
    }
    let m = /^GET \/users\/(\d+)$/.exec(route);
    if (m) { const d = await db.adminUserDetail(Number(m[1])); return d ? json(res, 200, d) : json(res, 404, { error: 'Topilmadi' }); }

    m = /^POST \/users\/(\d+)\/(balance|block|grant)$/.exec(route);
    if (m) {
      const uid = Number(m[1]);
      const b = await readJson(req);
      const u = await db.getUser(uid);
      if (!u) return json(res, 404, { error: 'Foydalanuvchi topilmadi' });
      if (m[2] === 'balance') {
        const delta = int(b.delta);
        if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1_000_000_000) return json(res, 400, { error: 'Summa noto\'g\'ri' });
        const nb = await db.creditBalance(uid, delta, 'admin', String(b.note || 'Admin panel').slice(0, 200));
        if (nb === null) return json(res, 409, { error: 'Balans manfiy bo\'lib qolardi' });
        if (delta > 0) await core.tgSafe('sendMessage', { chat_id: uid, parse_mode: 'HTML', text: `💰 Balansingizga <b>+${fmt(delta)} so'm</b> qo'shildi.\nHozirgi balans: <b>${fmt(nb)} so'm</b>` });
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
        await core.tgSafe('sendMessage', { chat_id: o.user_id, parse_mode: 'HTML', text: `❌ <b>Buyurtma #${o.id}</b> cheki tasdiqlanmadi.\n<i>To'g'ri chekni qayta yuboring yoki admin bilan bog'laning.</i>` });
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

    if (route === 'GET /products') {
      return json(res, 200, core.catalog.map((c) => { const p = core.product(c.id); return { id: p.id, name: p.name, category: p.category, version: p.version, price_stars: p.price_stars, price_uzs: p.price_uzs, active: db.getProduct(p.id).active, available: p.available, size: p.size }; }));
    }
    m = /^POST \/products\/([a-z0-9-]+)$/.exec(route);
    if (m) {
      const p = core.product(m[1]);
      if (!p) return json(res, 404, { error: 'Mahsulot topilmadi' });
      const b = await readJson(req);
      const stars = int(b.price_stars), uzs = int(b.price_uzs);
      if (!(stars >= 1 && stars <= 100000) || !(uzs >= 1000 && uzs <= 100000000)) return json(res, 400, { error: 'Narx noto\'g\'ri (Stars 1-100000, so\'m 1000+)' });
      await db.setPrice(p.id, stars, uzs);
      await db.setActive(p.id, !!b.active);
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

    if (route === 'GET /broadcast') return json(res, 200, bc);
    if (route === 'POST /broadcast') {
      const b = await readJson(req);
      const text = String(b.text || '').trim();
      if (!text || text.length > 4000) return json(res, 400, { error: 'Matn 1-4000 belgi bo\'lsin' });
      if (!(await startBroadcast(text))) return json(res, 409, { error: 'Oldingi yuborish tugamagan' });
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
