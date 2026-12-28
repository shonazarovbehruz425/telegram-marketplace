// The Mini App as a website: sign-in through the Telegram bot (no password, no BotFather domain set-up).
//   1. the site asks POST /auth/tg/start -> a short code (shown on the site), a private poll secret (kept by the browser) and the bot
//      link t.me/<bot>?start=wl_<token>
//   2. the customer opens the bot: it shows the same code + the browser and asks "✅ Kirish" / "❌ Bekor" (a login link sent by
//      somebody else is refused there: the codes do not match what the customer sees)
//   3. the site polls POST /auth/tg/poll with its secret; once approved it gets an HttpOnly session cookie (30 days, sliding)
// The start token is only good for opening the bot message; the session can only be claimed with the poll secret, which never leaves
// the browser. Sessions live in the database (only SHA-256 of the cookie value); pending logins live 10 minutes in memory.
import crypto from 'node:crypto';

export const WS_COOKIE = 'ws';
export const WS_DAYS = 30;
const PENDING_MS = 10 * 60e3;
const rand = (n) => crypto.randomBytes(n).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(`web-session:${s}`).digest('hex');

// "Chrome · Windows": what the bot shows about the browser asking to sign in
export function uaName(ua) {
  const s = String(ua || '');
  const b = /YaBrowser\//.test(s) ? 'Yandex' : /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /SamsungBrowser/.test(s) ? 'Samsung Internet'
    : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Brauzer';
  const o = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad|iPod/.test(s) ? 'iOS' : /Mac OS X|Macintosh/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : '';
  return o ? `${b} · ${o}` : b;
}

export function createWebLogin({ db }) {
  const byId = new Map(); const byToken = new Map(); const byPoll = new Map();
  const drop = (e) => { byId.delete(e.id); byToken.delete(e.token); byPoll.delete(e.poll); };
  const sweep = () => { const now = Date.now(); for (const e of byId.values()) if (now - e.at > PENDING_MS + 60e3) drop(e); };
  setInterval(sweep, 60e3).unref?.();
  const live = (e) => e && Date.now() - e.at <= PENDING_MS;

  // a new sign-in request from a browser -> { token (bot link), poll (browser only), code, expiresIn } | null when flooded
  function start({ ua = '' } = {}) {
    sweep();
    if (byId.size > 5000) return null;
    const e = { id: rand(6), token: rand(18), poll: rand(24), code: String(crypto.randomInt(1000, 10000)), ua: uaName(ua), at: Date.now(), status: 'pending', userId: null };
    byId.set(e.id, e); byToken.set(e.token, e); byPoll.set(e.poll, e);
    return { token: e.token, poll: e.poll, code: e.code, expiresIn: Math.round(PENDING_MS / 1000) };
  }
  // the bot: /start wl_<token> -> the request to show (pending and fresh), else null
  function request(token) { const e = byToken.get(String(token || '')); return live(e) && e.status === 'pending' ? { id: e.id, code: e.code, ua: e.ua } : null; }
  // the bot's buttons: approve by this Telegram user / deny -> { ua } when it changed something, else null
  function decide(id, userId, approve) {
    const e = byId.get(String(id || ''));
    if (!live(e) || e.status !== 'pending') return null;
    e.status = approve ? 'ok' : 'denied'; e.userId = approve ? Number(userId) : null; e.decidedAt = Date.now();
    return { ua: e.ua };
  }
  // the browser asks how its request is going -> { status: 'pending' | 'denied' | 'expired' } | { status: 'ok', sid, userId }
  async function claim(poll) {
    const e = byPoll.get(String(poll || ''));
    if (!e) return { status: 'expired' };
    if (e.status === 'denied') { drop(e); return { status: 'denied' }; }
    if (e.status === 'pending') { if (!live(e)) { drop(e); return { status: 'expired' }; } return { status: 'pending' }; }
    drop(e);   // approved: exactly one session per request
    const sid = rand(32);
    await db.webSessionAdd(sha(sid), e.userId, e.ua);
    return { status: 'ok', sid, userId: e.userId };
  }

  // sessions: a short cache in front of the database (the app polls every few seconds)
  const cache = new Map();   // hash -> { user, t }
  async function session(sid) {
    if (!sid || sid.length < 20 || sid.length > 80) return null;
    const h = sha(sid);
    const c = cache.get(h);
    if (c && Date.now() - c.t < 60e3) return c.user;
    const user = await db.webSessionUser(h, WS_DAYS);
    if (user) { cache.set(h, { user, t: Date.now() }); if (cache.size > 20000) cache.delete(cache.keys().next().value); } else cache.delete(h);
    return user;
  }
  async function logout(sid) { if (!sid) return; const h = sha(sid); cache.delete(h); await db.webSessionDel(h); }
  // the bot "🚪 sign out everywhere": every browser of this customer
  async function logoutAll(userId) {
    for (const [h, c] of cache) if (Number(c.user?.telegram_id) === Number(userId)) cache.delete(h);
    return db.webSessionDelUser(userId);
  }
  return { start, request, decide, claim, session, logout, logoutAll };
}
