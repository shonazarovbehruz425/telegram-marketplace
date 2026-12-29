// inside Telegram the Mini App gets signed initData; in a normal browser (the website) telegram-web-app.js is loaded too but has none:
// then tg is null, every Telegram-only call takes its browser fallback, and the customer signs in through the bot (WEB below)
const tg = window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const mb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(n > 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
// Telegram Stars shown as the iOS-style star on every platform (the emoji looks different on Android / Windows)
const STAR = '<svg class="star" viewBox="0 0 64 64" aria-hidden="true"><use href="#i-appstar"/></svg>';
const ic = (n, c = '') => `<svg class="ic ${c}"><use href="#i-${n}"/></svg>`;

// ---------- language ----------
const I18N = window.I18N;
const LANGS = ['uz', 'en', 'ru'];
const tgLang = (() => { const c = String(tg?.initDataUnsafe?.user?.language_code || (tg ? '' : navigator.language) || '').slice(0, 2).toLowerCase(); return LANGS.includes(c) ? c : 'uz'; })();
let LANG = (() => { try { const s = localStorage.getItem('lang'); if (LANGS.includes(s)) return s; } catch {} return tgLang; })();
const _t = (k, ...a) => { const v = I18N[LANG]?.[k] ?? I18N.uz[k]; return typeof v === 'function' ? v(...a) : v; };
// static HTML (dock, aria labels) is filled from the dictionary
function applyStatic() {
  document.documentElement.lang = LANG;
  $$('[data-i18n]').forEach((el) => { el.textContent = _t(el.dataset.i18n); });
  $$('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', _t(el.dataset.i18nAria)); });
}

const EM = (n, c = '') => `<svg class="em ${c}" aria-hidden="true"><use href="#e-${n}"/></svg>`;   // iOS-style emoji drawn as SVG
// category names are free text set by the admin; the well-known ones are translated, others show as written
const catL = (c) => I18N[LANG]?.cats?.[c] || c;

const initData = tg?.initData || '';
const devUser = new URLSearchParams(location.search).get('dev');
const WEB = !initData && !devUser;   // opened as a website: signed in with the session cookie (sign-in through the bot, src/weblogin.mjs)
if (WEB) document.documentElement.classList.add('web');
// catalog sections: plugins (as ever), programs, AI subscriptions
const SECS = ['plugin', 'program', 'ai'];
const SEC_TINT = { plugin: '#92F2FE', program: '#34D399', ai: '#FF9AA2' };   // robot curtain + tab accent
const SEC_ICON = { plugin: 'puzzle', program: 'code', ai: 'spark' };
const DL_ICON = { file: 'down', account: 'user', link: 'link', text: 'key' };
const state = {
  history: [], ptab: 'acc', products: [], payments: { stars: true, card: false, balance: true }, bot: null, loaded: false,
  me: { balance: 0, stars: 0, phone: null, phone_verified: false, referral: {} },
  tab: 'catalog', q: '', cat: 'Hammasi', open: null,
  sec: (() => { try { const s = localStorage.getItem('sec'); if (SECS.includes(s)) return s; } catch {} return 'plugin'; })(),
};

if (tg) {
  tg.ready(); tg.expand();
  try { tg.setHeaderColor('#FFE17C'); tg.setBackgroundColor('#FFE17C'); tg.setBottomBarColor?.('#FFE17C'); tg.disableVerticalSwipes?.(); } catch {}
}
// On a computer (Telegram Desktop / macOS / Unigram / Telegram Web) the Mini App opens in full screen (Bot API 8.0+) and switches to the
// wide layout; where full screen is not supported it simply expands. In full screen Telegram draws its own buttons over the top edge:
// html.tg-fs adds the safe-area padding there.
const DESKTOP_TG = ['tdesktop', 'macos', 'unigram', 'web', 'weba', 'webk'];
const isDesktopTg = !!tg && DESKTOP_TG.includes(tg.platform);
if (isDesktopTg) {
  document.documentElement.classList.add('tg-desktop');
  const syncFs = () => document.documentElement.classList.toggle('tg-fs', !!tg.isFullscreen);
  try {
    tg.onEvent?.('fullscreenChanged', syncFs);
    tg.onEvent?.('fullscreenFailed', () => { try { tg.expand(); } catch {} });
    if (tg.isVersionAtLeast?.('8.0') && !tg.isFullscreen) tg.requestFullscreen?.();
  } catch {}
  syncFs();
}

async function api(path, body) {
  const headers = { 'x-tg-init': initData, 'x-web': '1' };
  if (devUser) headers['x-dev-user'] = devUser;
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (r.status === 403 && d.gate && !path.startsWith('/api/state')) refresh().catch(() => {});   // locked by the mandatory channels: the join screen comes up
  if (r.status === 401 && WEB && d.login) { webLoginShow(); }   // the website session ended (signed out elsewhere / expired)
  if (!r.ok) throw Object.assign(new Error(d.error || _t('err')), { code: d.code || '', status: r.status, gate: !!d.gate });   // code: 'soldout' | 'unreadable' | ...
  return d;
}

// ---------- usage statistics (screens, taps) - batched; read in the admin panel "Analitika" ----------
const SID = (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`).replace(/[^\w]/g, '').slice(0, 16);   // short: it is stored with every event
const trackQ = []; let trackT = 0;
function flushTrack() {
  clearTimeout(trackT); trackT = 0;
  if (!trackQ.length || (!initData && !devUser && !state.loaded)) { trackQ.length = 0; return; }
  const now = Date.now();
  const events = trackQ.splice(0, 50).map((e) => ({ n: e.n, t: e.t, ago: now - e.a }));
  const headers = { 'x-tg-init': initData, 'x-web': '1', 'content-type': 'application/json' };
  if (devUser) headers['x-dev-user'] = devUser;
  fetch('/api/track', { method: 'POST', headers, body: JSON.stringify({ sid: SID, events }), keepalive: true }).catch(() => {});
  if (trackQ.length) trackT = setTimeout(flushTrack, 500);
}
function track(name, target = '') {
  trackQ.push({ n: name, t: String(target ?? '').slice(0, 64), a: Date.now() });
  if (trackQ.length >= 20) flushTrack(); else if (!trackT) trackT = setTimeout(flushTrack, 4000);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) flushTrack(); });
addEventListener('pagehide', flushTrack);
// where the visitor is right now (an exit is "the last place seen")
const placeNow = () => (state.tab === 'profile' ? `profile:${state.ptab}` : state.tab);

// ---------- motion helpers: everything that appears or disappears is animated ----------
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const restart = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };
const hideTok = new WeakMap();
function showAnimated(el) { hideTok.set(el, (hideTok.get(el) || 0) + 1); el.classList.remove('closing'); el.hidden = false; }
// plays the exit animation, then hides; a newer show/hide call cancels the older one
function hideAnimated(el) {
  if (el.hidden || el.classList.contains('closing')) return;
  const tok = (hideTok.get(el) || 0) + 1; hideTok.set(el, tok);
  const done = () => { if (hideTok.get(el) !== tok) return; el.hidden = true; el.classList.remove('closing'); };
  if (reduceMotion) return done();
  el.classList.add('closing'); setTimeout(done, 200);
}
const closePay = () => { const was = !$('#pay').hidden; hideAnimated($('#pay')); if (was && state.open) track('product', state.open.id); };   // closing the payment sheet = back on the product page

let toastT;
function toast(msg, err = false) {
  const t = $('#toast');
  $('#toastT').textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.classList.add('out'); setTimeout(() => { if (t.classList.contains('out')) t.hidden = true; }, 210); }, 3000);
  tg?.HapticFeedback?.notificationOccurred(err ? 'error' : 'success');
}

// ---------- derived data ----------
const owned = () => state.products.filter((p) => p.owned);
// prices are in so'm first; the Stars price is only mentioned while a Stars method is switched on
const sum = (n) => `${fmt(n)} ${_t('uzs')}`;
const starsOn = () => !!(state.payments?.stars || state.payments?.wallet);
const priceSub = (p) => (starsOn() ? `${_t('or_stars')} ${STAR} ${fmt(p.price_stars)}` : '');
// "N marta ko'rilgan" (people who opened the product page), always shown - 0 too
const viewsTxt = (p, short = false) => _t(short ? 'views_s' : 'views', p.views || 0);
const viewsChip = (p) => `<span class="vw tnum">${ic('eye', 'sm')}${esc(viewsTxt(p, true))}</span>`;
// the catalog order: most viewed first. Fixed when the app opens, so the background refresh never shuffles cards under the finger;
// products added later go after the ranked ones (by their own views)
let rank = null;
function rankProducts() {
  const byViews = (a, b) => (b.views || 0) - (a.views || 0);
  if (!rank) { rank = new Map(); [...state.products].sort(byViews).forEach((p, i) => rank.set(p.id, i)); }
  const extra = state.products.filter((p) => !rank.has(p.id)).sort(byViews);
  extra.forEach((p) => rank.set(p.id, rank.size));
  state.products.sort((a, b) => rank.get(a.id) - rank.get(b.id));
}
// sections by what the plugin makes (Long / Shorts / Moslashuvchan) + categories
const KINDS = ['long', 'shorts', 'adaptive'];
const KIND_ICON = { long: 'wide', shorts: 'tall', adaptive: 'flex' };
const KNOWN_AR = [[0.5625, '9:16'], [0.75, '3:4'], [0.8, '4:5'], [1, '1:1'], [1.3333, '4:3'], [1.7778, '16:9'], [2.3333, '21:9']];
function aspectText(a) {
  a = Number(a); if (!(a > 0)) return '';
  let best = KNOWN_AR[0]; for (const k of KNOWN_AR) if (Math.abs(k[0] - a) < Math.abs(best[0] - a)) best = k;
  return Math.abs(best[0] - a) / best[0] < 0.06 ? best[1] : a.toFixed(2);
}
const kindOf = (p) => (KINDS.includes(p.format) ? p.format : 'adaptive');
const secOf = (p) => (SECS.includes(p?.section) ? p.section : 'plugin');
// the server also sends products the customer paid for after the admin hid them (listed:false): they live in "Xaridlarim" and on their own page,
// but never in the catalog tabs, counts, search, chips or "related" lists
const isListed = (p) => p.listed !== false;
const inSec = (s) => state.products.filter((p) => secOf(p) === s && isListed(p));
const stockBased = (p) => !!p.delivery && p.delivery !== 'file';   // the customer receives an account / link / key, not a file
const canBuy = (p) => isListed(p) && !p.soldOut && (!p.owned || !!p.repeatable);   // hidden products cannot be bought; a sold-out one neither; owned ones only when repeatable (AI)
const outOfStock = (p) => isListed(p) && p.soldOut && (!p.owned || !!p.repeatable);   // "Tugagan" only matters where it blocks a purchase (an owned one-off item keeps its details)
const hiddenNote = (p) => (isListed(p) ? '' : `<p class="xsold hid" role="status">${esc(_t('hidden_note'))}</p>`);
// chips of a section: plugins keep the Long / Shorts / adaptive chips + categories, the other sections only categories
const sections = (sec = state.sec) => (sec === 'plugin'
  ? ['Hammasi', ...KINDS.map((k) => 'kind:' + k), ...new Set(inSec('plugin').map((p) => p.category))]
  : ['Hammasi', ...new Set(inSec(sec).map((p) => p.category))]);
const cats = sections;
const matchSection = (p, c) => c === 'Hammasi' || (c.startsWith('kind:') ? kindOf(p) === c.slice(5) : p.category === c);
const searchText = (p) => (secOf(p) === 'plugin' ? `${p.name} ${p.tagline} ${p.category} ${_t('kind_' + kindOf(p))}` : `${p.name} ${p.tagline} ${p.category} ${p.duration || ''} ${_t('dl_' + p.delivery)}`).toLowerCase();
function filtered(sec = state.sec, cat = state.cat, q = state.q) {
  q = String(q || '').trim().toLowerCase();
  return inSec(sec).filter((p) => matchSection(p, cat) && (!q || searchText(p).includes(q)));
}
// video shape: 9:16 (0.5625) ... 16:9 (1.778) ... 4:3 (1.333); clamped so extreme files still fit the layout
const clampAr = (a) => Math.min(2.2, Math.max(0.5625, Number(a) || 1.7778));
// fancy Unicode names (bold math letters, underline marks...) show as empty boxes in some fonts: plain text instead
const clean = (s) => String(s ?? '').normalize('NFKC')
  .replace(/([\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}])[\p{M}\p{Cf}]+/gu, '$1')   // decorations stuck to Latin/Cyrillic/Greek letters
  .replace(/\p{M}{2,}/gu, '').replace(/\s+/g, ' ').trim();
const hue = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const avatar = (p) => `<span class="yt-av" style="background:hsl(${hue(p.category)} 75% 72%)">${esc((p.name.trim()[0] || 'P').toUpperCase())}</span>`;

// ---------- components (YouTube-style) ----------
function thumb(p, { small = false } = {}) {
  return `<div class="yt-thumb" data-vid="${esc(p.video)}" ${small ? '' : `style="--ar:${clampAr(p.aspect)}" data-known="${p.aspect ? 1 : 0}"`}>
    <span class="bgb" style="background-image:url('${esc(p.poster)}')"></span><img class="ph" src="${esc(p.poster)}" alt="" loading="lazy" decoding="async">
    <span class="yt-play">${ic('play')}</span>
    ${small ? '' : `<span class="yt-badge l">${_t('badge_sample')}</span>`}
    ${p.owned ? `<span class="yt-badge r mint">${_t('badge_yours')}</span>` : `<span class="yt-badge r tnum">${sum(p.price_uzs)}</span>`}
  </div>`;
}
function shortsCard(p, i = 0) {
  const nopic = !p.poster;
  return `<article class="sh" data-open="${esc(p.id)}" data-vid="${esc(p.video)}" style="--i:${Math.min(i, 10)}${nopic ? `;${xGrad(p)};background:linear-gradient(135deg,hsl(var(--h1) 82% 70%),hsl(var(--h2) 78% 58%))` : ''}">
    ${nopic ? genCover(p) : `<img class="ph" src="${esc(p.poster)}" alt="" loading="lazy" decoding="async">`}<span class="pl">${ic('play')}</span>${p.owned ? '<span class="pb mint">✓</span>' : `<span class="pb tnum">${sum(p.price_uzs)}</span>`}
    <div class="txt"><div class="fm"><i class="k-${kindOf(p)}">${esc(_t('kshort_' + kindOf(p)))}</i>${p.aspect ? `<i class="mono">${aspectText(p.aspect)}</i>` : ''}</div><b>${esc(p.name)}</b><span>${esc(catL(p.category))} · v${esc(p.version)}</span>${viewsChip(p)}</div></article>`;
}
// ---- program / AI cards: the cover on top (a generated gradient + icon + initial when there is none), the details below ----
const DL_KEY = { file: 'dl_file', account: 'dl_account', link: 'dl_link', text: 'dl_text' };
const initialOf = (s) => (clean(s).match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase();
const genCover = (p) => `<span class="xc-gen">${ic(SEC_ICON[secOf(p)], 'xc-gi')}<b>${esc(initialOf(p.name))}</b></span>`;
const boughtN = (p) => (p.repeatable ? Math.max(p.owned ? 1 : 0, (p.purchases || []).length) : (p.owned ? 1 : 0));
const boughtTxt = (n) => (n > 1 ? ` ×${n >= 20 ? '20+' : n}` : '');
const dlChip = (p, cls = '') => `<i class="dl d-${esc(p.delivery)} ${cls}">${ic(DL_ICON[p.delivery] || 'key', 'sm')}${esc(_t(DL_KEY[p.delivery] || 'dl_text'))}</i>`;
function xcCard(p, i = 0) {
  const sec = secOf(p);
  const h1 = hue(p.id + p.name), h2 = (h1 + 52) % 360;
  const sold = p.soldOut && !p.owned;   // what the customer already bought is theirs: no "Tugagan" ribbon / "Qoldi: N" pill on it
  const left = !p.owned && typeof p.stock === 'number' && p.stock > 0 && p.stock <= 5 && !p.soldOut ? p.stock : null;
  const corner = p.owned ? `<span class="pb mint tnum">✓${boughtTxt(boughtN(p))}</span>` : p.soldOut ? '' : `<span class="pb tnum">${sum(p.price_uzs)}</span>`;
  const meta = sec === 'ai'
    ? `<div class="xc-chips">${p.duration ? `<i class="dur">${ic('clock', 'sm')}${esc(p.duration)}</i>` : ''}${dlChip(p)}</div>`
    : `<span class="xc-m">${esc(catL(p.category))}${p.version ? ` · v${esc(p.version)}` : ''}</span>`;
  const vws = `<span class="xc-v tnum">${ic('eye', 'sm')}${esc(viewsTxt(p, true))}</span>`;
  return `<article class="xc xc-${sec}${sold ? ' sold' : ''}${p.owned ? ' own' : ''}" data-open="${esc(p.id)}" style="--i:${Math.min(i, 10)}">
    <div class="xc-cv" style="--h1:${h1};--h2:${h2}"${p.video ? ` data-vid="${esc(p.video)}"` : ''}>
      ${p.poster ? `<img class="ph" src="${esc(p.poster)}" alt="" loading="lazy" decoding="async">` : genCover(p)}
      ${p.video ? `<span class="pl">${ic('play')}</span>` : ''}${corner}
      ${sold ? `<span class="xc-rib">${esc(_t('soldout'))}</span>` : left !== null ? `<span class="xc-left">${esc(_t('stock_left', left))}</span>` : ''}
    </div>
    <div class="xc-b"><b>${esc(p.name)}</b>${meta}${vws}</div></article>`;
}
const emptyBox = (icon, title, text) => `<div class="empty glass">${ic(icon)}<b>${esc(title)}</b><span>${esc(text)}</span></div>`;
const searchBar = (sec = state.sec) => `<form class="search glass-pill" role="search" onsubmit="return false"><svg class="ic"><use href="#i-search"/></svg><input id="q" type="search" placeholder="${esc(_t(sec === 'plugin' ? 'search_ph' : 'search_ph_' + sec))}" value="${esc(state.q)}" autocomplete="off" aria-label="${esc(_t('search_aria'))}"></form>`;
const chipLabel = (c) => (c === 'Hammasi' ? _t('all') : c.startsWith('kind:') ? _t('kind_' + c.slice(5)) : catL(c));
const chipsBar = (sec = state.sec, cat = state.cat) => {
  const list = inSec(sec);
  return `<nav class="chips" id="chips" aria-label="${esc(_t('chips_aria'))}"${list.length ? '' : ' hidden'}>${sections(sec).map((c) => {
    const n = list.filter((p) => matchSection(p, c)).length;
    const kind = c.startsWith('kind:');
    return `<button data-cat="${esc(c)}" class="${c === cat ? 'on' : ''}${kind ? ' kind' : ''}">${kind ? `<span class="k-ic k-${c.slice(5)}"></span>` : ''}${esc(chipLabel(c))}${c === 'Hammasi' ? '' : ` <em>${n}</em>`}</button>`;
  }).join('')}</nav>`;
};
const noResult = () => emptyBox('search-off', _t('no_result'), _t('no_result_t'));
// an empty section: friendly "coming soon" with the robot (never a blank screen)
const soonBox = (sec) => `<div class="empty glass soon"><svg class="rb" aria-hidden="true"><use href="#e-robot"/></svg><b>${esc(_t('soon_t'))}</b><span>${esc(_t('soon_' + sec))}</span></div>`;
// nothing found in this section but the other ones have matches: say so, one tap switches
function otherHint(sec, q = state.q) {
  if (!String(q || '').trim()) return '';
  const hits = SECS.filter((s) => s !== sec).map((s) => [s, filtered(s, 'Hammasi', q).length]).filter(([, n]) => n > 0);
  if (!hits.length) return '';
  const total = hits.reduce((a, [, n]) => a + n, 0);
  return `<div class="oth glass"><b>${esc(_t('other_secs', total))}</b><div class="oth-b">${hits.map(([s, n]) => `<button class="btn-ink btn-sm" data-gosec="${s}">${ic(SEC_ICON[s], 'sm')}${esc(_t('sec_' + s))} <em class="tnum">${n}</em></button>`).join('')}</div></div>`;
}

// ---------- views ----------
// Long (landscape 16:9) plugins live in two slowly drifting rows, right -> left, looping for ever; everything else stays in the 2-column grid
const LONG_W = 236, LONG_GAP = 12, LONG_SPEED = 19;   // px, px, px per second (slow drift)
function longCard(p) {
  return `<article class="sh lg" data-open="${esc(p.id)}"><img class="ph" src="${esc(p.poster)}" alt="" loading="lazy" decoding="async"><span class="pl">${ic('play')}</span>${p.owned ? '<span class="pb mint">✓</span>' : `<span class="pb tnum">${sum(p.price_uzs)}</span>`}
    <div class="txt"><div class="fm"><i class="k-long">${esc(_t('kshort_long'))}</i><i class="mono">${p.aspect ? aspectText(p.aspect) : '16:9'}</i></div><b>${esc(p.name)}</b><span>${esc(catL(p.category))} · v${esc(p.version)} · ${esc(viewsTxt(p, true))}</span></div></article>`;
}
function longRows(items) {
  const head = `<div class="mq-h"><b>${_t('kind_long')}</b><span class="mono">16:9</span></div>`;
  if (items.length < 3) return `${head}<div class="mq-static">${items.map(longCard).join('')}</div>`;   // too few for a loop
  if (matchMedia('(min-width:900px)').matches) return `${head}<div class="lg-grid">${items.map(longCard).join('')}</div>`;   // a computer screen: every card once, in a grid
  const rows = [[], []];
  items.forEach((p, i) => rows[i % 2].push(p));
  const COPIES = 8;   // identical copies in a row: the drift can wrap silently, and a long flick still never reaches an end
  const track = (list, n) => {
    const setW = list.length * (LONG_W + LONG_GAP);
    const k = Math.max(1, Math.ceil(Math.max(560, innerWidth + 120) / setW));          // one copy must be wider than the screen
    const one = list.map(longCard).join('').repeat(k);
    const hidden = one.replace(/<article /g, '<article aria-hidden="true" ');
    const all = Array.from({ length: COPIES }, (_, i) => (i ? hidden : one)).join('');
    return `<div class="mq-row r${n + 1}" data-speed="${LONG_SPEED - n * 3}" data-copies="${COPIES}"><div class="mq-track">${all}</div></div>`;   // the second row drifts a little slower
  };
  return `${head}<div class="mq">${rows.filter((r) => r.length).map((r, n) => track(r, n)).join('')}</div>`;
}
// "Long videolar" chip: a YouTube-style vertical feed - full-width 16:9 cover, then avatar + title + details underneath
function ytfCard(p, i = 0) {
  const nopic = !p.poster;
  return `<article class="ytf" data-open="${esc(p.id)}" style="--i:${Math.min(i, 8)}">
    <div class="ytf-cv"${p.video ? ` data-vid="${esc(p.video)}"` : ''}${nopic ? ` style="${xGrad(p)}"` : ''}>
      ${nopic ? genCover(p) : `<span class="bgb" style="background-image:url('${esc(p.poster)}')"></span><img class="ph" src="${esc(p.poster)}" alt="" loading="lazy" decoding="async">`}
      ${p.video ? `<span class="yt-play">${ic('play')}</span>` : ''}
      <span class="yt-badge l mono">${p.aspect ? aspectText(p.aspect) : '16:9'}</span>
      ${p.owned ? `<span class="yt-badge r mint">${_t('badge_yours')}</span>` : `<span class="yt-badge r tnum">${sum(p.price_uzs)}</span>`}
    </div>
    <div class="yt-meta">${avatar(p)}<div class="yt-txt"><h3>${esc(p.name)}</h3><p>Plugin Market · ${esc(catL(p.category))}</p><p class="tnum">${esc([viewsTxt(p), p.version ? `v${p.version}` : ''].filter(Boolean).join(' · '))}</p>${p.tagline ? `<p class="ytf-tl">${esc(p.tagline)}</p>` : ''}</div></div>
  </article>`;
}
function listHtml(items, sec = state.sec, cat = state.cat) {
  if (!items.length) return inSec(sec).length ? noResult() + otherHint(sec) : soonBox(sec);
  if (sec !== 'plugin') return `<div class="shorts xg">${items.map(xcCard).join('')}</div>`;
  if (cat === 'kind:long') return `<div class="ytf-list">${items.map(ytfCard).join('')}</div>`;
  const longs = items.filter((p) => kindOf(p) === 'long');
  const rest = items.filter((p) => kindOf(p) !== 'long');
  return `${longs.length ? longRows(longs) : ''}${rest.length ? `${longs.length ? `<div class="mq-h"><b>${_t('shorts_head')}</b></div>` : ''}<div class="shorts">${rest.map(shortsCard).join('')}</div>` : ''}`;
}
// ---- Long rows: they are ordinary scrollable boxes, so touch scrolling feels exactly like the rest of the page (native momentum);
//      on top of that a slow drift to the left runs whenever nobody is touching them, and the endless loop is made by jumping a whole copy.
const mqRows = []; let mqRaf = 0; let mqLast = 0;
function initMarquee() {
  for (let i = mqRows.length - 1; i >= 0; i--) if (!mqRows[i].el.isConnected) mqRows.splice(i, 1);
  $$('#plist .mq-row').forEach((el, i) => {
    if (el._mq) return;
    const copies = Number(el.dataset.copies) || 8;
    const period = el.scrollWidth / copies;
    const r = { el, period, speed: Number(el.dataset.speed) || LONG_SPEED, pos: period * 2, touching: false, lastUser: 0, mouse: null, noclick: 0 };
    el.scrollLeft = r.pos; el._mq = r; mqRows.push(r);
    // any scroll we did not cause = the viewer: pause the drift until the (native) momentum has died down
    el.addEventListener('scroll', () => { if (Math.abs(el.scrollLeft - r.pos) > 2) { r.lastUser = performance.now(); r.pos = el.scrollLeft; } }, { passive: true });
    el.addEventListener('touchstart', () => { r.touching = true; r.lastUser = performance.now(); }, { passive: true });
    for (const ev of ['touchend', 'touchcancel']) el.addEventListener(ev, () => { r.touching = false; r.lastUser = performance.now(); }, { passive: true });
    // a mouse has no touch scrolling: drag with the button held
    el.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button === 0) r.mouse = { x: e.clientX, s: el.scrollLeft, moved: false }; });
    el.addEventListener('pointermove', (e) => {
      const m = r.mouse; if (!m) return;
      const dx = e.clientX - m.x;
      if (!m.moved && Math.abs(dx) > 5) { m.moved = true; try { el.setPointerCapture(e.pointerId); } catch {} }
      if (m.moved) { el.scrollLeft = m.s - dx; r.lastUser = performance.now(); }
    });
    const mend = () => { if (r.mouse?.moved) r.noclick = Date.now() + 80; r.mouse = null; };
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, mend);
    el.addEventListener('click', (e) => { if (Date.now() < r.noclick) { e.stopPropagation(); e.preventDefault(); } }, true);
  });
  if (mqRows.length && !mqRaf) { mqLast = 0; mqRaf = requestAnimationFrame(mqTick); }
}
function mqTick(t) {
  mqRaf = 0;
  for (let i = mqRows.length - 1; i >= 0; i--) if (!mqRows[i].el.isConnected) mqRows.splice(i, 1);
  if (!mqRows.length) return;
  const dt = Math.min(120, t - (mqLast || t)); mqLast = t;   // a slow phone drops frames: keep the real speed
  if (!document.hidden && state.tab === 'catalog' && !reduceMotion) {
    for (const r of mqRows) {
      if (r.touching || r.mouse || t - r.lastUser < 650) continue;   // the viewer is in charge
      const b = r.el.getBoundingClientRect();
      if (b.bottom < 0 || b.top > innerHeight) continue;             // off screen: nothing to draw
      r.pos += (r.speed * dt) / 1000;
      while (r.pos > r.period * 5) r.pos -= r.period * 3;            // the copies are identical, so the jump is invisible
      while (r.pos < r.period * 1.5) r.pos += r.period * 3;
      r.el.scrollLeft = r.pos;
    }
  }
  mqRaf = requestAnimationFrame(mqTick);
}

window.__mq = { rows: mqRows, tick: (t) => mqTick(t) };   // handle for automated checks (drives the drift with fake frame times)
const secCount = (sec, n) => _t(sec === 'plugin' ? 'plugins_n' : sec === 'program' ? 'programs_n' : 'ai_n', n);
// everything under the search field that belongs to ONE section (chips + cards); built detached for the robot transition
const secBodyHtml = (sec, cat = state.cat) => `${chipsBar(sec, cat)}<div id="plist">${listHtml(filtered(sec, cat), sec, cat)}</div>`;
// the heading + the section tabs live outside <main> (see renderSecTabs)
const viewCatalog = () => `${searchBar()}<div class="secbody" id="secbody">${secBodyHtml(state.sec, state.cat)}</div>`;
// ---------- Xaridlarim: the same 3 tabs as the catalog (instant switch, no robot: everything is already loaded) ----------
const ownedIn = (sec) => owned().filter((p) => secOf(p) === sec);
// the open tab: the one the customer picked (or that the last purchase belongs to), else the first section with purchases
const mineSec = () => (SECS.includes(state.msec) ? state.msec : SECS.find((s) => ownedIn(s).length) || 'plugin');
const mineTabsHtml = (cur) => `<div class="mine-tabs"><div class="sectabs" role="tablist" aria-label="${esc(_t('sec_aria'))}" style="--i:${SECS.indexOf(cur)};--acc:${SEC_TINT[cur]}"><i class="st-ind"></i>${SECS.map((s) => `<button role="tab" data-msec="${s}" class="st-${s}${s === cur ? ' on' : ''}" aria-selected="${s === cur}"><span class="st-i">${ic(SEC_ICON[s])}</span><span class="st-l">${esc(_t('sect_' + s))}</span><em class="st-n tnum">${ownedIn(s).length}</em></button>`).join('')}</div></div>`;
const mrThumb = (p) => { const h1 = hue(p.id + p.name), h2 = (h1 + 52) % 360;
  return `<button class="mr-cv" data-open="${esc(p.id)}" style="--h1:${h1};--h2:${h2}" aria-label="${esc(p.name)}">${p.poster ? `<img class="ph" src="${esc(p.poster)}" alt="" loading="lazy" decoding="async">` : `<b>${esc(initialOf(p.name))}</b>`}</button>`; };
const mrMeta = (p) => [p.duration ? `${ic('clock', 'sm')}${esc(p.duration)}` : '', esc(_t(DL_KEY[p.delivery] || 'dl_file'))].filter(Boolean).join(' · ');
const showBtn = (orderId) => `<button class="btn-ink btn-sm it-show" data-reveal="${orderId}">${ic('eye', 'sm')}<span>${esc(_t('show_item'))}</span></button>`;
// one purchased program / AI product: a compact row with its action right there (download, or reveal the account / link / key)
function mineRow(p, i = 0) {
  const st = `style="--i:${Math.min(i, 10)}"`;
  const name = `<div class="it-t" data-open="${esc(p.id)}"><b>${esc(p.name)}</b><small>${mrMeta(p)}</small></div>`;
  if (!stockBased(p)) return `<article class="card glass mrow" ${st}><div class="it-top">${mrThumb(p)}${name}<button class="btn-mint btn-sm" data-dl="${p.orderId}">${ic('down', 'sm')}<span>${esc(_t('download'))}</span></button></div></article>`;
  const list = purchasesOf(p);
  if (list.length <= 1) {
    const o = list[0] || { orderId: p.orderId, ts: 0 };
    const sub = o.ts ? `${esc(histDate(o.ts))} · ${mrMeta(p)}` : mrMeta(p);
    return `<article class="card glass it mrow" data-it="${o.orderId}" ${st}><div class="it-top">${mrThumb(p)}<div class="it-t" data-open="${esc(p.id)}"><b>${esc(p.name)}</b><small>${sub}</small></div>${showBtn(o.orderId)}</div><div class="it-body" hidden></div></article>`;
  }
  // bought several times (AI): one group, each purchase with its date inside
  return `<details class="card glass mgrp" ${st}><summary class="it-top">${mrThumb(p)}<div class="it-t"><b>${esc(p.name)} <em class="mg-n tnum">×${list.length}</em></b><small>${esc(_t('mine_times', list.length))}${p.duration ? ` · ${esc(p.duration)}` : ''}</small></div><span class="mg-chev">${ic('left', 'sm')}</span></summary>
    <div class="mg-list">${list.map((o) => `<article class="it mg-it" data-it="${o.orderId}"><div class="it-top"><span class="it-ic">${ic(DL_ICON[p.delivery] || 'key', 'sm')}</span><div class="it-t"><b>${esc(_t('purchase_n', o.orderId))}</b><small>${o.ts ? esc(histDate(o.ts)) : esc(_t(DL_KEY[p.delivery] || 'dl_text'))}</small></div>${showBtn(o.orderId)}</div><div class="it-body" hidden></div></article>`).join('')}</div></details>`;
}
function mineSecHtml(sec) {
  const l = ownedIn(sec);
  if (!l.length) return `<div class="mine-empty">${emptyBox(SEC_ICON[sec], _t('mine_none_' + sec), _t('mine_none_t'))}<button class="btn-ink btn-block" data-shopsec="${sec}">${ic(SEC_ICON[sec], 'sm')}${esc(_t('mine_shop_' + sec))}</button></div>`;
  if (sec === 'plugin') return `<div class="shorts">${l.map(shortsCard).join('')}</div><p class="note" style="text-align:center">${_t('mine_hint')}</p>`;
  return `<div class="mrows">${l.map(mineRow).join('')}</div><p class="note" style="text-align:center">${_t('mine_hint_x')}</p>`;
}
function viewMine() {
  const items = owned();
  const head = `<section class="sec"><div class="sec-h"><h2>${_t('mine')}</h2><span class="tnum">${_t('mine_n', items.length)}</span></div></section>`;
  if (!items.length) return `${head}${emptyBox('bag', _t('mine_empty'), _t('mine_empty_t'))}<button class="btn-ink btn-block" data-tab="catalog">${_t('goto_catalog')}</button>`;
  const sec = mineSec();
  return `${head}${mineTabsHtml(sec)}<div class="mine-body" id="mineBody">${mineSecHtml(sec)}</div>`;
}
function switchMine(sec) {
  if (!SECS.includes(sec)) return;
  const cur = mineSec(); if (sec === cur) return;
  hideAllReveals(); stopPreview();
  state.msec = sec;
  const tabs = $('.mine-tabs .sectabs');
  if (tabs) {
    tabs.style.setProperty('--i', SECS.indexOf(sec)); tabs.style.setProperty('--acc', SEC_TINT[sec]);
    for (const b of tabs.querySelectorAll('[data-msec]')) { const on = b.dataset.msec === sec; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }
  }
  const body = $('#mineBody');
  if (!body) { render(true); return; }
  body.innerHTML = mineSecHtml(sec); body.classList.toggle('back', SECS.indexOf(sec) < SECS.indexOf(cur)); restart(body, 'mine-in');
  const main = $('#main'); main.dataset.h = '';   // the cached page html no longer matches the DOM
  wireDynamic(); settleImages(); schedAutoplay(300);
  tg?.HapticFeedback?.selectionChanged();
}
// referral: Stars per invited friend (server setting, default 35) and the small icon of a channel kind (telegram / youtube / instagram / other)
const refPer = () => { const n = Number(state.me.referral?.perFriend); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 35; };
const KIND_IC = {
  telegram: '<path d="m21 3-9.5 18-2.2-7.8L2 11z"/><path d="M21 3 9.3 13.2"/>',
  youtube: '<rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10 9.5v5l4.5-2.5z"/>',
  instagram: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="3.8"/><path d="M17.3 6.8h.01"/>',
  other: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>',
};
const kindIc = (k) => `<svg class="ic sm" viewBox="0 0 24 24" aria-hidden="true">${KIND_IC[k] || KIND_IC.other}</svg>`;
function viewProfile() {
  const m = state.me; const r = m.referral || {};
  const u = state.user || {};
  const full = clean(`${u.name || ''} ${u.last_name || ''}`).trim() || _t('user_default');
  const initial = (full.match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase();
  const digits = fmt(m.balance).length;   // long balances get a smaller font so they never overflow
  const accHtml = `<article class="card glass mecard">
      <div class="me-top">
        <div class="me-av" style="background:hsl(${hue(String(u.id || 0))} 70% 70%)"><span>${esc(initial)}</span>${u.photo ? `<img src="${esc(u.photo)}" alt="" referrerpolicy="no-referrer" decoding="async">` : ''}</div>
        <div class="me-t"><h2>${esc(full)}</h2>${u.username ? `<p class="me-un">@${esc(u.username)}</p>` : ''}
          <button class="me-id tnum" data-copyid="${esc(u.id)}" title="${esc(_t('copy'))}">ID: ${esc(u.id)} ${ic('copy', 'sm')}</button></div>
      </div>
      <div class="me-bal ${digits > 10 ? 'long' : ''}"><div><span>${_t('balance_l')}</span><b class="tnum">${fmt(m.balance)} <small>${_t('uzs')}</small></b></div><span class="me-w">${ic('wallet')}</span></div>
      <div class="me-stars"><div><span>${_t('stars_l')}</span><b class="tnum">${STAR} ${fmt(m.stars || 0)}</b></div>${state.payments?.wallet ? `<button class="btn-ink" data-topup>${ic('plus', 'sm')}${_t('topup_btn')}</button>` : ''}</div>
      <div class="me-tiles">
        <div class="me-tile"><span>${_t('phone')}</span><b class="tnum">${m.phone ? `${esc(m.phone)}${m.phone_verified ? ' ✓' : ''}` : _t('not_linked')}</b></div>
        <div class="me-tile"><span>${_t('purchases')}</span><b class="tnum">${owned().length}</b></div>
      </div>
      ${m.phone ? '' : `<button class="btn-yellow btn-sm btn-block" id="getPhone">${ic('phone', 'sm')}${_t('share_phone')}</button>`}
      ${u.web ? `<button class="btn-sm btn-block wl-out" data-weblogout>${ic('x', 'sm')}${esc(_t('wl_logout'))}</button>` : ''}</article>
    ${promoHtml()}
    ${langHtml()}`;
  const per = refPer(); const chs = (r.channels || []).filter((c) => c && c.title);
  const refHtml = `<article class="card glass ref-card"><div class="ref-h"><h3>${_t('ref_title')}</h3><span class="tag ref-tag">+${fmt(per)} ${STAR} ${_t('ref_per')}</span></div>
      <div class="ref-stats three"><div><b class="tnum">${fmt(r.count || 0)}</b><span>${_t('ref_invited')}</span></div><div><b class="tnum">${fmt(r.rewarded || 0)}</b><span>${_t('ref_rewarded')}</span></div><div><b class="tnum">${STAR} ${fmt(r.stars || 0)}</b><span>${_t('ref_earned')}</span></div></div>
      ${r.pending > 0 ? `<p class="ref-pend">${_t('ref_pending', r.pending)}</p>` : ''}
      ${r.earnedUzs > 0 ? `<p class="ref-legacy">${_t('ref_legacy', fmt(r.earnedUzs))}</p>` : ''}
      <p class="ref-note">${_t(chs.length ? 'ref_note' : 'ref_note_free', per)}</p>
      ${chs.length ? `<div class="ref-chs" role="list" aria-label="${esc(_t('ref_ch_h'))}">${chs.map((c) => `<span class="ref-ch k-${esc(KIND_IC[c.kind] ? c.kind : 'other')}" role="listitem">${kindIc(c.kind)}<i>${esc(clean(c.title))}</i></span>`).join('')}</div>` : ''}
      <p class="ref-note ref-new">${_t('ref_new_only')}</p>
      <div class="ref-link"><code>${esc(String(r.link || '').replace(/^https?:\/\//, ''))}</code><button data-copy aria-label="${esc(_t('ref_aria'))}">${ic('copy', 'sm')}</button></div>
      <button class="btn-ink btn-sm btn-block" data-share>${ic('share', 'sm')}${_t('ref_share')}</button></article>`;
  const tabs = [['acc', _t('ptab_acc')], ['hist', `${_t('ptab_hist')}${(state.history || []).length ? ` (${state.history.length})` : ''}`], ['ref', _t('ptab_ref')], ...(ttsOn() ? [['ai', `${appleEmo('🤖', 'ptab-emo')} ${esc(String(_t('ptab_mcp')).replace(/^🤖\s*/u, ''))}`]] : []), ['help', _t('ptab_help')]];
  const cur = tabs.some(([k]) => k === state.ptab) ? state.ptab : 'acc';
  const body = { acc: accHtml, hist: historyHtml(true), ref: refHtml, ai: cur === 'ai' ? mcpHtml() : '', help: faqHtml() }[cur];
  return `<nav class="chips ptabs" aria-label="${esc(_t('ptabs_aria'))}">${tabs.map(([k, l]) => `<button data-ptab="${k}" class="${k === cur ? 'on' : ''}">${l}</button>`).join('')}</nav><div class="pbody" id="pbody">${body}</div>`;
}

// ---------- MCP: the customer's personal key for AI apps (Claude, Cursor ...); the same as /mcp in the bot ----------
// The key is shown once (right after it is made, and as a copy in the bot chat); the server keeps only its hash.
const MC = { loaded: false, loading: null, on: false, has: false, uses: 0, url: '', busy: false, err: '' };
function mcpLoad() {
  MC.loading ||= api('/api/mcp').then((d) => { Object.assign(MC, { loaded: true, err: '', on: !!d.on, has: !!d.has, uses: d.uses || 0 }); })
    .catch((e) => { MC.loaded = true; MC.err = e.message; })
    .finally(() => { MC.loading = null; if (state.tab === 'profile' && state.ptab === 'ai') render(true); });
  return MC.loading;
}
const mcpCmd = () => `claude mcp add --transport http youtube-plugin ${MC.url || '<URL>'}`;
function mcpHtml() {
  if (!MC.loaded) { mcpLoad(); return `<article class="card glass mcp-card"><p class="ref-note">${esc(_t('mcp_loading'))}</p></article>`; }
  const head = `<div class="ref-h"><h3>${appleEmo('🤖')} ${esc(_t('mcp_h'))}</h3><span class="tag ref-tag">${esc(_t('mcp_free'))}</span></div><p class="ref-note">${esc(_t('mcp_p'))}</p>`;
  if (MC.err) return `<article class="card glass mcp-card">${head}<p class="ref-note">${esc(MC.err)}</p></article>`;
  if (!MC.on) return `<article class="card glass mcp-card">${head}<p class="ref-note">${esc(_t('mcp_off'))}</p></article>`;
  return `<article class="card glass mcp-card">${head}
    <div class="mcp-st${MC.has ? ' on' : ''}">${ic('key', 'sm')}<span>${esc(MC.has ? _t('mcp_active', fmt(MC.uses)) : _t('mcp_none'))}</span></div>
    ${MC.url ? `<div class="mcp-new"><b>${esc(_t('mcp_url_h'))}</b><div class="ref-link"><code>${esc(MC.url)}</code><button data-mcpcopy="url" aria-label="${esc(_t('copy'))}">${ic('copy', 'sm')}</button></div><p class="ref-note">${esc(_t('mcp_once'))}</p></div>`
      : MC.has ? `<p class="ref-note">${esc(_t('mcp_lost'))}</p>` : ''}
    <ol class="mcp-steps">
      <li><b>Claude</b> · ${esc(_t('mcp_s_claude'))}</li>
      <li><b>Claude Code</b><div class="ref-link"><code>${esc(mcpCmd())}</code>${MC.url ? `<button data-mcpcopy="cmd" aria-label="${esc(_t('copy'))}">${ic('copy', 'sm')}</button>` : ''}</div></li>
      <li><b>Cursor</b> · ${esc(_t('mcp_s_cursor'))}</li>
    </ol>
    <div class="mcp-act"><button class="btn-ink btn-sm btn-block" data-mcpkey${MC.busy ? ' disabled' : ''}>${ic('key', 'sm')}${esc(_t(MC.has ? 'mcp_new' : 'mcp_get'))}</button>
      ${MC.has ? `<button class="btn-sm btn-block mcp-del" data-mcpdel${MC.busy ? ' disabled' : ''}>${ic('x', 'sm')}${esc(_t('mcp_del'))}</button>` : ''}</div>
    <p class="ref-note mcp-warn">⚠️ ${esc(_t('mcp_warn'))}</p></article>`;
}
// Telegram's own confirm dialog (a plain confirm() outside Telegram)
const askYes = (msg) => new Promise((r) => { if (tg?.showConfirm) { try { tg.showConfirm(msg, (ok) => r(!!ok)); return; } catch { /* old client */ } } r(window.confirm(msg)); });
async function mcpKey(del) {
  if (MC.busy) return;
  if ((del || MC.has) && !(await askYes(_t(del ? 'mcp_del_q' : 'mcp_new_q')))) return;
  MC.busy = true; render(true);
  try {
    const d = await api(del ? '/api/mcp/delete' : '/api/mcp/key', {});
    Object.assign(MC, { has: !!d.has, uses: d.uses || 0, url: del ? '' : d.url || '' });
    track(del ? 'mcp_del' : 'mcp_key');
    toast(_t(del ? 'mcp_deleted' : d.sent ? 'mcp_ready_sent' : 'mcp_ready'));
    tg?.HapticFeedback?.notificationOccurred('success');
  } catch (e) { toast(e.message, true); }
  finally { MC.busy = false; render(true); }
}

// ---------- language ----------
function langHtml() {
  return `<article class="card glass lang-card"><div class="ref-h"><h3>${EM('globe')} ${_t('lang_title')}</h3></div>
    <p class="ref-note">${_t('lang_hint')}</p>
    <div class="lang-row">${LANGS.map((l) => `<button class="lang-b ${l === LANG ? 'on' : ''}" data-lang="${l}"><span class="fl">${EM('flag-' + l, 'flag')}</span><b>${esc(I18N[l].name)}</b></button>`).join('')}</div></article>`;
}
// switch the whole app (text, dock, product page) without a reload
function applyLang(l, { notify = false } = {}) {
  if (!LANGS.includes(l) || l === LANG) return;
  LANG = l; try { localStorage.setItem('lang', l); } catch {}
  applyStatic();
  state.promoNote = null;
  const open = state.open;
  if (state.loaded) { render(); if (open) { closeSheetQuick(); openProduct(open.id); } }
  if (notify) toast(_t('lang_saved'));
}
async function chooseLang(l) {
  track('lang', l);
  const prev = LANG;
  state.langBusy = true;
  applyLang(l);
  hideLangGate();
  try { await api('/api/lang', { lang: l }); state.me.lang = l; state.me.lang_chosen = true; refresh().catch(() => {}); if (state.me.refJoin) refJoinShow(); }   // product texts come back in the new language
  catch (e) { applyLang(prev); toast(e.message, true); }
  state.langBusy = false;
}
function showLangGate() {
  if ($('#langgate')) return;
  track('lang_gate');
  const d = document.createElement('div'); d.id = 'langgate'; d.className = 'modal langgate';
  d.innerHTML = `<div class="modal-card"><h3>${EM('globe')} Tilni tanlang · Choose language · Выберите язык</h3>
    <div class="lang-col">${LANGS.map((l) => `<button class="lang-b big ${l === LANG ? 'on' : ''}" data-lang="${l}"><span class="fl">${EM('flag-' + l, 'flag')}</span><b>${esc(I18N[l].name)}</b></button>`).join('')}</div></div>`;
  document.body.appendChild(d);
}
function hideLangGate() { $('#langgate')?.remove(); }

// ---------- mandatory subscription: the admin's Telegram channels; nothing else works until the customer is in all of them ----------
// no close button; coming back from Telegram (the app becomes visible again) re-checks by itself
let gateS = null;
function gateShow(g) {
  gateS = { ...(gateS || {}), channels: g.channels };
  $('#refJ')?.remove();
  gatePaint();
  if (!gateS.tracked) { gateS.tracked = true; track('gate_show', String(g.channels.length)); }
}
function gatePaint(note = '') {
  if (!gateS) return;
  let m = $('#gateM');
  if (!m) { m = document.createElement('div'); m.id = 'gateM'; m.className = 'modal gatem'; document.body.appendChild(m); }
  const left = gateS.channels.filter((c) => !c.done).length;
  m.innerHTML = `<div class="modal-card refj-card" role="dialog" aria-modal="true" aria-labelledby="gateH">
    <h3 id="gateH">📢 ${esc(_t('gate_h'))}</h3>
    <p class="refj-p">${esc(_t('gate_p'))}</p>
    <div class="refj-list">${gateS.channels.map((c, i) => `<button type="button" class="refj-ch${c.done ? ' done' : ''}" data-gatech="${i}" style="--i:${i}"><span class="refj-ic">${c.done ? '✅' : '✈️'}</span><b>${esc(c.title)}</b><span class="refj-go">${c.done ? esc(_t('refj_joined')) : esc(_t('refj_open'))}</span></button>`).join('')}</div>
    <p class="refj-msg bad" role="status"${note ? '' : ' hidden'}>${esc(note)}</p>
    <button type="button" class="btn-ink btn-block" data-gatecheck${gateS.checking ? ' disabled' : ''}>${esc(_t('refj_check'))}${left ? ` <small class="tnum">(${left})</small>` : ''}</button></div>`;
}
// ---------- website sign-in through the Telegram bot (src/weblogin.mjs) ----------
// "Telegram orqali kirish" -> a 4-digit code here + the bot opens with the same code and "✅ Kirish" -> this page polls and reloads signed in
const WL = { poll: '', code: '', link: '', busy: false, timer: 0, until: 0, note: '', state: 'idle' };
function webLoginShow() {
  let m = $('#wlM');
  if (!m) { m = document.createElement('div'); m.id = 'wlM'; m.className = 'modal wlm'; document.body.appendChild(m); }
  webLoginPaint();
}
function webLoginHide() { clearTimeout(WL.timer); const m = $('#wlM'); if (m) m.remove(); }
function webLoginPaint() {
  const m = $('#wlM'); if (!m) return;
  const waiting = WL.state === 'wait';
  m.innerHTML = `<div class="modal-card wl-card" role="dialog" aria-modal="true" aria-labelledby="wlH">
    <div class="wl-logo" aria-hidden="true">${ic('bolt')}</div>
    <h3 id="wlH">${esc(_t('wl_h'))}</h3>
    ${waiting ? `<p class="refj-p">${esc(_t('wl_steps'))}</p>
      <div class="wl-code" aria-label="${esc(_t('wl_code_h'))}"><small>${esc(_t('wl_code_h'))}</small><b class="tnum">${esc(WL.code)}</b></div>
      <a class="btn-tg btn-block" href="${esc(WL.link)}" target="_blank" rel="noopener">${ic('send', 'sm')}${esc(_t('wl_open'))}</a>
      <p class="wl-wait"><i class="wl-spin" aria-hidden="true"></i>${esc(_t('wl_wait'))}</p>
      <button type="button" class="wl-link" data-wlagain>${esc(_t('wl_again'))}</button>`
    : `<p class="refj-p">${esc(_t('wl_p'))}</p>
      <button type="button" class="btn-tg btn-block" data-wlstart${WL.busy ? ' disabled' : ''}>${ic('send', 'sm')}${esc(_t('wl_btn'))}</button>`}
    <p class="refj-msg bad" role="status"${WL.note ? '' : ' hidden'}>${esc(WL.note)}</p>
    <p class="wl-note">🔒 ${esc(_t('wl_note'))}</p></div>`;
}
async function webLoginStart() {
  if (WL.busy) return;
  WL.busy = true; WL.note = ''; webLoginPaint();
  try {
    const r = await fetch('/auth/tg/start', { method: 'POST', headers: { 'x-web': '1' } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || _t('err'));
    Object.assign(WL, { poll: d.poll, code: d.code, link: d.link, until: Date.now() + (Number(d.expiresIn) || 600) * 1000, state: 'wait' });
    webLoginPaint();
    window.open(d.link, '_blank', 'noopener');   // straight to the bot (a blocked pop-up: the button on the screen opens it)
    clearTimeout(WL.timer); WL.timer = setTimeout(webLoginPoll, 2000);
  } catch (e) { WL.note = e.message; WL.state = 'idle'; webLoginPaint(); }
  finally { WL.busy = false; if (WL.state !== 'wait') webLoginPaint(); }
}
async function webLoginPoll() {
  clearTimeout(WL.timer);
  if (WL.state !== 'wait' || !WL.poll) return;
  if (Date.now() > WL.until) { Object.assign(WL, { state: 'idle', poll: '', note: _t('wl_expired') }); return webLoginPaint(); }
  try {
    const r = await fetch('/auth/tg/poll', { method: 'POST', headers: { 'x-web': '1', 'content-type': 'application/json' }, body: JSON.stringify({ poll: WL.poll }) });
    const d = await r.json().catch(() => ({}));
    if (d.status === 'ok') { WL.state = 'done'; location.reload(); return; }
    if (d.status === 'denied' || d.status === 'expired') { Object.assign(WL, { state: 'idle', poll: '', note: _t(d.status === 'denied' ? 'wl_denied' : 'wl_expired') }); return webLoginPaint(); }
  } catch { /* offline for a moment: keep asking */ }
  WL.timer = setTimeout(webLoginPoll, document.hidden ? 5000 : 2000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && WL.state === 'wait') webLoginPoll(); });   // back from Telegram: check at once
async function webLogout() {
  if (!(await new Promise((r) => r(window.confirm(_t('wl_logout_q')))))) return;
  try { await fetch('/auth/logout', { method: 'POST', headers: { 'x-web': '1' } }); } catch { /* the cookie is cleared by the reload anyway */ }
  location.reload();
}
function gateHide() { const m = $('#gateM'); if (!m) return; gateS = null; m.classList.add('closing'); setTimeout(() => m.remove(), 180); }
async function gateCheck(quiet = false) {
  if (!gateS || gateS.checking) return;
  gateS.checking = true; if (!quiet) gatePaint();
  try {
    const r = await api('/api/gate/check', {});
    if (!gateS) return;
    gateS.checking = false;
    if (r.open) { track('gate_ok'); gateHide(); tg?.HapticFeedback?.notificationOccurred('success'); toast(_t('gate_ok')); state.sig = ''; refresh().catch(() => {}); return; }
    gateS.channels = r.channels || gateS.channels;
    gatePaint(quiet ? '' : r.message || ''); if (!quiet) tg?.HapticFeedback?.notificationOccurred('warning');
  } catch (e) { if (gateS) { gateS.checking = false; gatePaint(quiet ? '' : e.message); } }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#gateM')) setTimeout(() => gateCheck(true), 600); });

// ---------- referral: an invited friend joins the admin's channels (same as the bot's message after /start) ----------
// shown on every app start while the referral is pending (like the bot after every /start); "Later" hides it for this session only.
// Coming back from a channel (the app becomes visible again) re-reads the marks without a tap.
const REF_IC = { telegram: '✈️', youtube: '▶️', instagram: '📸', other: '🔗' };
let refJ = null;
async function refJoinShow(force = false) {
  if (!force) { try { if (sessionStorage.getItem('refLater') === '1') return; } catch {} }
  if ($('#langgate') || $('#gateM') || refJ?.busy) return;
  refJ = { ...(refJ || {}), busy: true };
  try {
    const d = await api('/api/ref/join');
    if (!d.pending) { refJoinClose(); if (d.done && refJ?.shown) refJoinDone(d.inviter); return; }
    refJ = { ...refJ, ...d, shown: true }; refJoinPaint();
    if (!refJ.tracked) { refJ.tracked = true; track('ref_join', String(d.channels.length)); }
  } catch {} finally { if (refJ) refJ.busy = false; }
}
function refJoinPaint(note = '', ok = false) {
  if (!refJ?.channels) return;
  let m = $('#refJ');
  if (!m) { m = document.createElement('div'); m.id = 'refJ'; m.className = 'modal refj'; document.body.appendChild(m); }
  const left = refJ.channels.filter((c) => !c.done).length;
  m.innerHTML = `<div class="modal-card refj-card" role="dialog" aria-modal="true" aria-labelledby="refJh">
    <h3 id="refJh">${EM('gift')} ${esc(_t('refj_h', fmt(refJ.stars || 0)))}</h3>
    <p class="refj-p">${refJ.inviter ? `${esc(_t('refj_by', refJ.inviter))} ` : ''}${esc(_t('refj_p'))}</p>
    <div class="refj-list">${refJ.channels.map((c, i) => `<button type="button" class="refj-ch${c.done ? ' done' : ''}" data-refch="${i}" style="--i:${i}"><span class="refj-ic">${c.done ? '✅' : REF_IC[c.kind] || '🔗'}</span><b>${esc(c.title)}</b><span class="refj-go">${c.done ? esc(_t('refj_joined')) : esc(_t('refj_open'))}</span></button>`).join('')}</div>
    <p class="refj-msg ${ok ? 'ok' : 'bad'}" role="status"${note ? '' : ' hidden'}>${esc(note)}</p>
    <button type="button" class="btn-ink btn-block" data-refcheck${refJ.checking ? ' disabled' : ''}>${esc(_t('refj_check'))}${left ? ` <small class="tnum">(${left})</small>` : ''}</button>
    <button type="button" class="refj-later" data-reflater>${esc(_t('refj_later'))}</button></div>`;
}
function refJoinClose() { const m = $('#refJ'); if (!m) return; m.classList.add('closing'); setTimeout(() => m.remove(), 180); }
function refJoinDone(inviter) {
  refJoinClose(); refJ = null;
  toast(_t('refj_done', inviter || '')); tg?.HapticFeedback?.notificationOccurred('success');
  refresh().catch(() => {});
}
async function refJoinCheck() {
  if (!refJ || refJ.checking) return;
  refJ.checking = true; refJoinPaint();
  try {
    const r = await api('/api/ref/check', {});
    refJ.checking = false;
    if (r.ok) { track('ref_join_ok'); return refJoinDone(r.inviter); }
    if (r.channels) refJ.channels = r.channels;
    refJoinPaint(r.message || '', false); tg?.HapticFeedback?.notificationOccurred('warning');
  } catch (e) { refJ.checking = false; refJoinPaint(e.message, false); }
}
function refJoinOpen(i) {
  const c = refJ?.channels?.[i]; if (!c) return;
  track('ref_open', c.kind);
  if (/^https:\/\/t\.me\//i.test(c.url) && tg?.openTelegramLink) tg.openTelegramLink(c.url);
  else if (tg?.openLink && /^https?:\/\//i.test(c.url)) tg.openLink(c.url);
  else window.open(c.url, '_blank', 'noopener');
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#refJ')) setTimeout(() => refJoinShow(true), 600); });

// ---------- promo code (profile) ----------
function promoHtml() {
  return `<article class="card glass promo"><div class="ref-h"><h3>${EM('gift')} ${_t('promo_title')}</h3></div>
    <p class="ref-note">${_t('promo_note')}</p>
    <form class="promo-f" id="promoForm" autocomplete="off"><input id="promoIn" type="text" inputmode="text" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="32" placeholder="${esc(_t('promo_ph'))}" aria-label="${esc(_t('promo_ph'))}"><button class="btn-ink" type="submit">${_t('promo_btn')}</button></form>
    <p class="promo-msg ${state.promoNote?.ok ? 'ok' : 'bad'}" id="promoMsg" role="status" ${state.promoNote ? '' : 'hidden'}>${esc(state.promoNote?.t || '')}</p></article>`;
}
async function redeemPromo(form) {
  const inp = $('#promoIn'); const msg = $('#promoMsg'); const btn = form.querySelector('button');
  const code = inp.value.trim();
  const show = (t, ok) => { state.promoNote = { t, ok }; msg.textContent = t; msg.className = 'promo-msg ' + (ok ? 'ok' : 'bad'); msg.hidden = false; };
  if (!code) return show(_t('promo_empty'), false);
  btn.disabled = true; track('promo_try');
  try {
    const r = await api('/api/promo/redeem', { code });
    const parts = [r.stars > 0 ? `${fmt(r.stars)} ⭐` : '', r.uzs > 0 ? `${fmt(r.uzs)} ${_t('uzs')}` : ''].filter(Boolean).join(' + ');
    track('promo_ok'); inp.value = ''; show(_t('promo_ok', parts), true); toast(_t('promo_toast', parts));
    tg?.HapticFeedback?.notificationOccurred('success');
    refresh().catch(() => {});
  } catch (e) { show(e.message, false); tg?.HapticFeedback?.notificationOccurred('error'); }
  btn.disabled = false;
}

// ---------- payment history (profile) ----------
const H_TONE = { paid: 'ok', pending: 'wait', awaiting_receipt: 'wait', review: 'wait', rejected: 'bad', cancelled: 'bad', refunded: 'bad' };
const H_METHOD = (h) => (h.sub === 'stars' ? _t('m_stars') : h.sub === 'card' ? _t('m_card') : h.sub === 'click' ? 'Click' : h.sub === 'balance' ? (h.currency === 'XTR' ? _t('m_wallet') : _t('m_balance')) : h.sub);
const H_TX_EM = { topup: '⭐', referral: '🤝', refund: '↩️', admin: '🛠', promo: 'GIFT' };
const histDate = (ts) => { const d = new Date(ts * 1000); const p2 = (n) => String(n).padStart(2, '0'); return `${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };
const histAmt = (cur, n) => (cur === 'XTR' ? `${STAR} ${fmt(Math.abs(n))}` : `${fmt(Math.abs(n))} ${_t('uzs')}`);
function historyRow(h) {
  if (h.kind === 'order') {
    const st = I18N[LANG]['st_' + h.status] || h.status; const tone = H_TONE[h.status] || 'wait';
    const minus = h.status === 'paid' && h.sub === 'balance';
    return `<li class="hi"><span class="hi-ic">🛍</span><div class="hi-t"><b>${esc(clean(h.title))}</b><small>${histDate(h.ts)} · ${esc(H_METHOD(h))}${h.ref ? ` · ${esc(h.ref)}` : ''}</small></div>
      <div class="hi-r"><b class="tnum ${minus ? 'neg' : ''}">${minus ? '−' : ''}${histAmt(h.currency, h.amount)}</b><span class="hi-st ${tone}">${st}</span></div></li>`;
  }
  const label = I18N[LANG]['tx_' + h.title] || h.title; const em = H_TX_EM[h.title] === 'GIFT' ? EM('gift') : (H_TX_EM[h.title] || '•');
  const pos = h.amount > 0;
  return `<li class="hi"><span class="hi-ic">${em}</span><div class="hi-t"><b>${esc(label)}</b><small>${histDate(h.ts)}${h.sub && (h.title === 'admin' || h.title === 'promo') ? ` · ${esc(h.sub)}` : ''}</small></div>
    <div class="hi-r"><b class="tnum ${pos ? 'pos' : 'neg'}">${pos ? '+' : '−'}${histAmt(h.currency, h.amount)}</b></div></li>`;
}
function historyHtml(full = false) {
  const h = state.history || [];
  const shown = full || state.histAll ? h : h.slice(0, 6);
  return `<article class="card glass hist"><div class="ref-h"><h3>${_t('hist_title')}</h3>${h.length ? `<span class="tag">${h.length}</span>` : ''}</div>
    ${h.length ? `<ul class="hlist">${shown.map(historyRow).join('')}</ul>${!full && h.length > 6 ? `<button class="btn-glass btn-sm btn-block" data-histall>${state.histAll ? _t('hist_hide') : _t('hist_all', h.length)}</button>` : ''}`
      : `<p class="ref-note">${_t('hist_empty')}</p>`}</article>`;
}

// ---------- FAQ (profile) ----------
const faqItems = () => _t('faq', refPer());
function faqHtml() {
  return `<section class="faq-sec"><div class="faq-h"><span class="faq-ic">${ic('help')}</span><h3>${_t('faq_title')}</h3></div>
    ${faqItems().map(([q, a], i) => `<div class="faq"><button class="faq-q" data-faq="${i}" aria-expanded="false"><span>${esc(q)}</span>${ic('chev')}</button><div class="faq-a"><div><p>${esc(a)}</p></div></div></div>`).join('')}
  <p class="build-tag">${_t('version')} ${esc(document.querySelector('meta[name=build]')?.content || '')} · autoplay: ${esc(apInfo.state)}${apInfo.err ? ` (${esc(apInfo.err)})` : ''}</p></section>`;
}

// ---------- text to voice ("Ovoz" tab; generated on the server) ----------
// The composer prices the text on the device from the quote (db.ttsReserve charges atomically, so the server stays the authority).
// ONE <audio> plays everything on the page (the result, history rows, voice samples): two voices never talk at once, and every
// element with data-ap="<key>" mirrors that player (playing / waiting / --p progress) - re-rendered HTML picks the state up again.
const T = { loaded: false, loading: null, err: '', on: false, voices: [], vlang: 'en', vlangs: [], voice: null, speed: 1, speeds: [1], quote: { freeLeft: 0, freeDaily: 0, price: 0, max: 1500, exempt: false },
  history: [], last: null, busy: false, fail: '', text: (() => { try { return sessionStorage.getItem('ttsDraft') || ''; } catch { return ''; } })() };
const ttsOn = () => !!state.tts?.on;
// the same cleanup as the server (src/tts.mjs cleanText): what is counted here is what will be charged
const ttsClean = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
// [emotion] cues ("[happy]", "[break]", <whisper>...) are not read aloud: not counted, not billed. A COPY of CUE_RE / speakableChars
// in src/tts-tags.mjs (the source of truth - scripts/test-tts-app.mjs fails if the two drift apart, so the live price stays the server's)
const CUE_RE = /\[[^\[\]\n]{1,48}\]|<\/?(?:whisper|emphasis|soft|fast|slow|stress|forceful)>/gi;
const ttsLen = (s) => [...ttsClean(s).replace(CUE_RE, ' ').replace(/[ \t]{2,}/g, ' ').replace(/\s+/g, ' ').trim()].length;   // emoji = 1, like the server
const cueN = (s) => (String(s ?? '').match(CUE_RE) || []).length;
const durTxt = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// soft: after a generation / error only the money side is refreshed (the voice + speed the customer is choosing stay as they are)
function loadTts({ soft = false } = {}) {
  T.loading ||= api('/api/tts').then((d) => {
    Object.assign(T, { loaded: true, err: '', on: !!d.on, voices: d.voices || [], speeds: d.speeds || [1], formats: d.formats || ['mp3'], tags: Array.isArray(d.tags) ? d.tags : [], quote: d.quote || T.quote, history: d.history || [] });
    T.vlangs = Array.isArray(d.vlangs) ? d.vlangs : [];
    if (!soft || !T.voices.some((v) => v.id === T.voice)) { T.voice = d.voice; T.speed = d.speed; T.format = d.format || 'mp3'; }
    if (!soft || !T.vlangs.some((x) => x.code === T.vlang)) T.vlang = d.vlang || T.vlangs[0]?.code || 'en';
    if (typeof d.balance === 'number') state.me.balance = d.balance;
    return d;
  }).finally(() => { T.loading = null; });
  return T.loading;
}
function ttsCalc() {
  const n = ttsLen(T.text); const q = T.quote || {}; const long = n > (Number(q.max) || 0);
  if (q.exempt) return { n, free: n, cost: 0, left: null, long, low: false };
  const left = Math.max(0, Number(q.freeLeft) || 0); const free = Math.min(n, left);
  const cost = Math.ceil(((n - free) * (Number(q.price) || 0)) / 1000);
  return { n, free, cost, left: left - free, long, low: cost > (Number(state.me.balance) || 0) };
}
// a waveform drawn from the job id (always the same shape for the same voice): base bars + an ink copy clipped to the progress
const waveBars = (seed, n = 46) => { let x = (Number(seed) || 1) * 7919 % 233280; return Array.from({ length: n }, (_, i) => { x = (x * 9301 + 49297) % 233280; const env = 0.55 + 0.45 * Math.sin(Math.PI * (i + 0.5) / n); return `<i style="height:${Math.round(18 + 78 * (0.3 + 0.7 * (x / 233280)) * env)}%"></i>`; }).join(''); };
const apBtnIc = () => `${ic('play', 'fill ap-pl')}${ic('pause', 'ap-pa')}`;
function apHtml(key, src, dur, seed) {
  const bars = waveBars(seed);
  return `<div class="ap" data-ap="${esc(key)}"><button class="ap-b" data-apk="${esc(key)}" data-src="${esc(src)}" aria-label="▶">${apBtnIc()}</button>
    <div class="ap-w" data-apseek="${esc(key)}" data-src="${esc(src)}"><div class="ap-wb">${bars}</div><div class="ap-wb f" aria-hidden="true">${bars}</div></div>
    <span class="ap-t tnum" data-dur="${Number(dur) || 0}">0:00 / ${durTxt(dur)}</span></div>`;
}
const AP = { el: null, key: '', wait: false };
function apAudio() {
  if (AP.el) return AP.el;
  const a = AP.el = new Audio(); a.preload = 'auto';
  for (const ev of ['play', 'pause', 'timeupdate', 'durationchange', 'loadedmetadata']) a.addEventListener(ev, apSync);
  a.addEventListener('waiting', () => { AP.wait = true; apSync(); });
  a.addEventListener('playing', () => { AP.wait = false; apSync(); });
  a.addEventListener('ended', () => { a.currentTime = 0; AP.wait = false; apSync(); });
  a.addEventListener('error', () => { if (!AP.key || !a.getAttribute('src')) return; AP.wait = false; a.pause(); apSync(); toast(_t('tts_play_err'), true); });
  return a;
}
function apSync() {
  const a = AP.el; const playing = !!a && !a.paused && !a.ended;
  const d = a && Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
  for (const el of $$('[data-ap]')) {
    const on = !!a && el.dataset.ap === AP.key;
    el.classList.toggle('playing', on && playing); el.classList.toggle('wait', on && playing && AP.wait);
    el.style.setProperty('--p', `${on && d ? Math.min(100, (a.currentTime / d) * 100).toFixed(2) : 0}%`);
    const tt = el.querySelector('.ap-t');
    if (tt) tt.textContent = `${durTxt(on ? a.currentTime : 0)} / ${durTxt(on && d ? d : tt.dataset.dur)}`;
  }
}
function apToggle(key, src, { quiet = false } = {}) {
  if (!/^(\/tts\/|https:\/\/)/.test(String(src || ''))) return;   // our signed links and the https samples from the server only
  const a = apAudio();
  if (AP.key === key && !a.paused) { a.pause(); return; }
  if (AP.key !== key) { AP.key = key; a.src = src; AP.wait = true; }
  // analytics: counted when playback really starts ('j' = a generated result, 's' = a voice sample), autoplay included, pauses never
  a.play().then(() => track('tts_play', String(key).slice(0, 1)), (e) => { AP.wait = false; apSync(); if (!quiet && e?.name !== 'AbortError') toast(_t('tts_play_err'), true); });
  apSync();
  if (!quiet) tg?.HapticFeedback?.impactOccurred?.('light');
}
function apSeek(key, src, frac) {
  const a = AP.el;
  if (!a || AP.key !== key || !(a.duration > 0)) return apToggle(key, src);   // not this one yet: start it
  a.currentTime = Math.max(0, Math.min(1, frac)) * a.duration; apSync();
}
const apStop = () => { if (AP.el && !AP.el.paused) AP.el.pause(); };

// ---- voices by language: one language at a time, chosen on the server (GET /api/tts vlang + vlangs, default English; the bot shows the same one) ----
// no "all": a customer sees only the voices that read their language. "Boshqa" = voices with no / another language
const vLangOf = (v) => (LANGS.includes(v.lang) ? v.lang : 'other');
const shownVoices = () => { const l = T.voices.filter((v) => vLangOf(v) === T.vlang); return l.length ? l : T.voices; };   // an old answer without vlang: all rather than none
function vLangChips() {
  const list = T.vlangs || [];
  if (list.length < 2) return '';   // one language only: nothing to choose
  const lab = (l) => (l === 'other' ? `${EM('globe', 'flag')}<b>${esc(_t('tts_vl_other'))}</b>` : `${EM('flag-' + l, 'flag')}<b>${esc(I18N[l].name)}</b>`);
  return `<div class="tv-langs" role="tablist" aria-label="${esc(_t('tts_vl_aria'))}">${list.map(({ code: l, count }) => `<button role="tab" class="tvl${l === T.vlang ? ' on' : ''}" data-tvlang="${esc(l)}" aria-selected="${l === T.vlang}">${lab(l)}<em class="tnum">${fmt(count || 0)}</em></button>`).join('')}</div>`;
}
function vLangPaint(anim) {
  const box = $('#ttsVLangs'); if (box) box.innerHTML = vLangChips();
  const row = $('#ttsVoices');
  if (row) {
    const x = row.scrollLeft; row.innerHTML = shownVoices().map(voiceCard).join('');
    if (anim) { row.classList.remove('noanim'); row.scrollLeft = 0; restart(row, 'tv-swap'); } else { row.scrollLeft = x; row.classList.add('noanim'); }
  }
  const c = $('#ttsVCount'); if (c) c.textContent = fmt(shownVoices().length);
  $('#main').dataset.h = ''; apSync();
}
// a tap on a language: the cards of that language slide in at once (the voice follows the way the server will pick it: the language's
// "Asosiy" voice, else its first one), then POST /api/tts/prefs { vlang } is the authority - its voice is applied; a failure puts it back
let vLangSeq = 0;
async function ttsVLang(l) {
  if (l === T.vlang || !(T.vlangs || []).some((x) => x.code === l)) return;
  const prev = { vlang: T.vlang, voice: T.voice }; const my = ++vLangSeq;
  const inL = T.voices.filter((v) => vLangOf(v) === l);
  T.vlang = l;
  if (!inL.some((v) => v.id === T.voice)) T.voice = (inL.find((v) => v.default) || inL[0])?.id || T.voice;
  const optimistic = T.voice;
  track('tts_vlang', l); vLangPaint(true); tg?.HapticFeedback?.selectionChanged();
  try {
    const r = await api('/api/tts/prefs', { vlang: l });
    if (my !== vLangSeq) return;   // another language was tapped meanwhile: its answer decides
    // a voice tapped while this request was on its way is the customer's choice: the server's suggestion must not replace it
    const picked = T.voice !== optimistic;
    const moved = !picked && r.voice && r.voice !== T.voice && T.voices.some((v) => v.id === r.voice);
    if (r.vlang && r.vlang !== T.vlang) { T.vlang = r.vlang; if (moved) T.voice = r.voice; return vLangPaint(true); }
    if (moved) { T.voice = r.voice; vLangPaint(false); }
  } catch (e) {
    if (my !== vLangSeq) return;
    Object.assign(T, prev); vLangPaint(true); toast(e.message, true);
  }
}
const GENDER_MARK = { male: '♂', female: '♀', child: '🧒' };
function voiceCard(v, i = 0) {
  const on = v.id === T.voice; const key = `s:${v.id}`;
  const flag = LANGS.includes(v.lang) ? EM('flag-' + v.lang, 'flag') : v.lang ? `<i class="tv-lc">${esc(String(v.lang).slice(0, 5).toUpperCase())}</i>` : '';
  return `<button class="tv${on ? ' on' : ''}" data-tvoice="${esc(v.id)}" aria-pressed="${on}" style="--i:${Math.min(i, 10)};--h:${hue(v.id + v.name)}">
    <span class="tv-av"><b>${esc(initialOf(v.name || '?'))}</b>${v.cover ? `<img src="${esc(v.cover)}" alt="" decoding="async" referrerpolicy="no-referrer">` : ''}</span>
    ${v.sample ? `<span class="tv-s" role="button" tabindex="0" data-ap="${esc(key)}" data-apk="${esc(key)}" data-src="${esc(v.sample)}" aria-label="${esc(_t('tts_sample'))}" title="${esc(_t('tts_sample'))}">${apBtnIc()}</span>` : ''}
    <span class="tv-n">${esc(clean(v.name) || '-')}${GENDER_MARK[v.gender] ? ` <i class="tv-g g-${v.gender}" title="${esc(_t('gender_' + v.gender))}">${GENDER_MARK[v.gender]}</i>` : ''}</span><span class="tv-l">${flag}</span>${on ? `<span class="tv-ok">${ic('check', 'sm')}</span>` : ''}</button>`;
}
const freePill = () => { const q = T.quote || {}; return q.exempt ? _t('tts_free_unl') : _t('tts_free_pill', fmt(q.freeLeft || 0)); };
function ttsResHtml() {
  const j = T.last; if (!j) return '';
  return `<article class="card glass tts-res" id="ttsRes"><div class="tts-h"><h3>${ic('wave', 'sm')}${esc(_t('tts_res_h'))}</h3><span class="tag tnum">${esc(clean(j.voice))} · ${esc(j.speed)}×</span></div>
    ${apHtml(`j:${j.id}`, j.url, j.duration, j.id)}
    <p class="tts-q">${esc(j.text)}</p>
    <div class="tts-ra"><span class="tts-sent${j.sent ? '' : ' no'}">${ic(j.sent ? 'send' : 'x', 'sm')}${esc(_t(j.sent ? 'tts_sent' : 'tts_not_sent'))}</span><button class="btn-mint btn-sm" data-ttsdl="${j.id}">${ic('down', 'sm')}${esc(_t('tts_dl'))}</button></div></article>`;
}
const HIST_SHOW = 3;   // the list starts short: the newest few, "Show N more" opens the rest; a tap on a text shows it in full
const ttsRow = (x, i) => `<li class="th-i${i >= HIST_SHOW ? ' th-x' : ''}" data-ap="j:${x.id}" style="--i:${Math.min(i, 10)}"><button class="th-pb" data-apk="j:${x.id}" data-src="${esc(x.url)}" aria-label="▶">${apBtnIc()}</button>
  <div class="th-t" data-thtext><b>${esc(x.text)}</b><small class="tnum">${esc(clean(x.voice))} · ${durTxt(x.duration)} · ${esc(_t('tts_chars', fmt(x.chars)))} · ${x.cost ? esc(sum(x.cost)) : esc(_t('tts_free_word'))}${x.at ? ` · ${esc(histDate(x.at))}` : ''}</small></div>
  <button class="th-dl" data-ttsdl="${x.id}" aria-label="${esc(_t('tts_dl'))}" title="${esc(_t('tts_dl'))}">${ic('down', 'sm')}</button><i class="th-p"></i></li>`;
function ttsHistHtml() {
  const h = T.history || [];
  return `<article class="card glass tts-hist"><div class="tts-h"><h3>${ic('clock', 'sm')}${esc(_t('tts_hist_h'))}</h3>${h.length ? `<span class="tag tnum">${h.length}</span>` : ''}</div>
    ${h.length ? `<ul class="th-list${T.histAll ? ' all' : ''}">${h.map(ttsRow).join('')}</ul>` : `<p class="ref-note">${esc(_t('tts_hist_empty'))}</p>`}
    ${h.length > HIST_SHOW ? `<button class="th-more" data-thmore aria-expanded="${!!T.histAll}">${esc(T.histAll ? _t('tts_hist_less') : _t('tts_hist_more', h.length - HIST_SHOW))}${ic('down', 'sm')}</button>` : ''}</article>`;
}
const eqBars = (n) => Array.from({ length: n }, (_, k) => `<i style="--k:${k}"></i>`).join('');
function viewVoice() {
  const offBox = () => `${emptyBox('mic', _t('tts_off_t'), _t('tts_off'))}<button class="btn-ink btn-block" data-tab="catalog">${_t('goto_catalog')}</button>`;
  if (!ttsOn()) return offBox();
  if (T.err) return `${emptyBox('search-off', _t('err'), T.err)}<button class="btn-ink btn-block" data-ttsretry>${ic('wave', 'sm')}${esc(_t('tts_go'))}</button>`;
  if (!T.loaded) {
    loadTts().then(() => { if (state.tab === 'voice') render(true); }).catch((e) => { T.err = e.message; if (state.tab === 'voice') render(true); });
    return '<div class="skel tts-skel"></div><div class="skel"></div>';
  }
  if (!T.on || !T.voices.length) return offBox();
  const q = T.quote || {};
  return `<div class="tts">
    <section class="tts-hero"><span class="th-art" aria-hidden="true">${eqBars(7)}</span>
      <div class="th-t"><h2>${esc(_t('tts_title'))}</h2><p>${esc(_t('tts_lead'))}</p></div>
      <div class="th-pills"><span class="th-pill y">${ic('spark', 'sm')}<span id="ttsFree">${esc(freePill())}</span></span>${q.price > 0 && !q.exempt ? `<span class="th-pill">${ic('wallet', 'sm')}${esc(_t('tts_price_note', fmt(q.price)))}</span>` : ''}</div></section>
    <div class="tts-grid"><div class="tts-main">
      <section class="tts-sec"><div class="tts-sh"><h3>${esc(_t('tts_voices_h'))}</h3><span class="tnum" id="ttsVCount">${fmt(shownVoices().length)}</span></div>
        <div id="ttsVLangs">${vLangChips()}</div>
        <div class="tv-row" id="ttsVoices">${shownVoices().map(voiceCard).join('')}</div></section>
      <article class="card glass tts-card">
        <div class="tts-h"><h3>${ic('text', 'sm')}${esc(_t('tts_text_h'))}</h3><button class="tts-x" data-ttsclear${T.text ? '' : ' hidden'}>${ic('x', 'sm')}${esc(_t('tts_clear'))}</button></div>
        ${cueStrip()}
        <textarea id="ttsText" class="tts-ta" rows="5" maxlength="${(Number(q.max) || 1500) * 2}" placeholder="${esc(_t('tts_ph'))}" aria-label="${esc(_t('tts_text_h'))}" spellcheck="false">${esc(T.text)}</textarea>
        <div class="tts-meter"><span class="tts-mb"><i id="ttsBar"></i></span><span class="tts-cnt tnum" id="ttsCnt">0 / ${fmt(q.max)}</span></div>
        ${(T.tags || []).length ? `<button class="tts-cues" id="ttsCues" data-cuepick="help" hidden><span></span></button>` : ''}
        <p class="tts-cost" id="ttsCost" role="status"></p>
        <div class="tts-sp"${(T.speeds || []).length > 1 ? '' : ' hidden'}><span>${esc(_t('tts_speed_h'))}</span><div class="tts-spc">${(T.speeds || []).map((s) => `<button class="tts-sb${s === T.speed ? ' on' : ''}" data-tspeed="${s}">${s}×</button>`).join('')}</div></div>
        <div class="tts-sp"><span>${esc(_t('tts_format_h'))}</span><div class="tts-fmc">${(T.formats || ['mp3']).map((f) => `<button class="tts-fb${f === T.format ? ' on' : ''}" data-tformat="${f}"><b>${f.toUpperCase()}</b><small>${esc(_t('tts_fmt_' + f))}</small></button>`).join('')}</div></div>
      </article>
      <button class="btn-ink btn-block tts-go" id="ttsGo" data-ttsgo><span class="tg-l">${ic('mic')}<b>${esc(_t('tts_go'))}</b></span><span class="tg-b"><span class="tg-w" aria-hidden="true">${eqBars(9)}</span><b id="ttsGoT">${esc(_t('tts_going'))}</b><em class="tg-pct tnum" id="ttsGoP" hidden></em></span><i class="tg-bar" id="ttsGoBar" aria-hidden="true"></i></button>
      <div class="tts-low" id="ttsLow" hidden><span id="ttsLowT"></span><button class="btn-yellow btn-sm" data-tab="profile">${ic('wallet', 'sm')}${esc(_t('tts_topup'))}</button></div>
      <p class="tts-err" id="ttsErr" role="alert" hidden></p>
      <button class="mcp-promo" data-mcpgo><span class="mp-ic" aria-hidden="true">${appleEmo('🤖')}</span>
        <span class="mp-t"><b>${esc(_t('mcp_promo_h'))}</b><small>${esc(_t('mcp_promo_p'))}</small><span class="mp-apps">Claude · Claude Code · Cursor</span></span>
        <span class="mp-go">${esc(_t('mcp_promo_btn'))} →</span></button>
    </div>
    <div class="tts-side" id="ttsSide">${ttsResHtml()}${ttsHistHtml()}</div></div></div>`;
}
// counter, price line, button and the balance hint follow every keystroke without re-rendering the page (focus + caret stay put)
function ttsLive() {
  const cnt = $('#ttsCnt'); if (!cnt) return;
  const c = ttsCalc(); const q = T.quote || {};
  cnt.textContent = `${fmt(c.n)} / ${fmt(q.max)}`; cnt.classList.toggle('bad', c.long);
  const bar = $('#ttsBar'); bar.style.width = `${Math.min(100, (c.n / (Number(q.max) || 1)) * 100)}%`; bar.classList.toggle('bad', c.long); bar.classList.toggle('warn', !c.long && c.n > (Number(q.max) || 0) * 0.85);
  let txt, tone = '';
  if (c.long) { txt = _t('tts_long', fmt(q.max)); tone = 'bad'; }
  else if (q.exempt) { txt = _t('tts_cost_admin'); tone = 'ok'; }
  else if (!c.n) txt = _t('tts_cost_none', fmt(q.freeLeft || 0));
  else if (!c.cost) { txt = _t('tts_cost_free', fmt(c.left)); tone = 'ok'; }
  else { txt = _t('tts_cost', fmt(c.cost), c.free ? fmt(c.free) : 0); tone = c.low ? 'bad' : 'pay'; }
  const cost = $('#ttsCost'); cost.className = `tts-cost ${tone}`; cost.innerHTML = `${ic(tone === 'bad' ? 'x' : tone === 'ok' ? 'check' : tone === 'pay' ? 'wallet' : 'spark', 'sm')}<span>${esc(txt)}</span>`;
  const go = $('#ttsGo'); go.disabled = T.busy || !c.n || c.long || c.low; go.classList.toggle('busy', T.busy);
  const low = $('#ttsLow'); low.hidden = !c.low || c.long || T.busy;
  if (!low.hidden) $('#ttsLowT').textContent = _t('tts_low', fmt(c.cost), fmt(state.me.balance || 0));
  const er = $('#ttsErr'); er.hidden = !T.fail || T.busy; er.textContent = T.fail ? `⚠️ ${T.fail}` : '';   // the last failure stays until the text changes
  const x = $('[data-ttsclear]'); if (x) x.hidden = !T.text;
  const fp = $('#ttsFree'); if (fp) fp.textContent = freePill();
  const cl = $('#ttsCues');
  if (cl) {   // "🎭 3 ta emotsiya · hisobga kirmaydi": the customer sees why the counter did not grow when a cue was added
    const k = cueN(ttsClean(T.text)); cl.hidden = !k;
    if (k && cl.dataset.k !== String(k)) { cl.firstElementChild.textContent = `🎭 ${_t('cue_count', k)}`; if (cl.dataset.k && !reduceMotion) restart(cl, 'cue-bump'); }
    cl.dataset.k = k ? String(k) : '';
  }
}
const growTa = (ta) => { ta.style.height = 'auto'; ta.style.height = `${Math.min(380, Math.max(140, ta.scrollHeight + 4))}px`; };
let ttsDraftT = 0, ttsPrefT = 0;
function ttsInput(ta) {
  T.text = ta.value; T.fail = ''; growTa(ta); ttsLive();
  clearTimeout(ttsDraftT); ttsDraftT = setTimeout(() => { try { sessionStorage.setItem('ttsDraft', T.text.slice(0, 20000)); } catch {} }, 400);   // a draft survives closing the app by mistake
}
// ---------- [emotion] cues: a one-line chip strip over the textarea + a picker sheet (no layout space taken) ----------
// The voice reads "[happy]", "[whispering]", "[laughing]", "[break]"... placed where they should be heard; the catalog (emoji + name in the
// customer's language) comes with GET /api/tts (src/tts-tags.mjs). The strip offers the few that sound most different; the rest live in the sheet.
const CUE_QUICK = ['happy', 'excited', 'sad', 'whispering', 'laughing', 'sighing', 'break', 'angry'];
const cueAll = () => (T.tags || []).flatMap((g) => g.tags || []);
// Fluent Emoji 3D (Microsoft, MIT licence - public/emoji/LICENSE): the same glossy emoji on every phone / computer instead of each
// platform's own font. File name = the code points without FE0F; anything not in the set falls back to the system emoji.
const EMO = new Set(['1f324', '1f39a', '1f3ad', '1f44f', '1f4a1', '1f4aa', '1f4e2', '1f50a', '1f525', '1f54a', '1f570', '1f5e3', '1f602', '1f60a', '1f60c', '1f60e', '1f60f', '1f61e', '1f61f', '1f620', '1f622', '1f628', '1f62c', '1f62d', '1f62e', '1f62e-200d-1f4a8', '1f631', '1f632', '1f64f', '1f917', '1f929', '1f92b', '1f92d', '1f971', '1f972', '1f975', '1f979', '1f9d0', '23ef', '23f8', '26a1', '2757']);
const EMO_V = 1;   // bump when the images change (they are cached)
// Apple's own emoji images (the owner's choice: the real iOS look), linked from the emoji-datasource-apple package on jsDelivr -
// not copied into this repo (Apple's artwork, no open licence). If the CDN does not answer, the Fluent image above is used,
// then the plain emoji character (see the 'error' listener below).
const APPLE_EMO = (hex) => `https://cdn.jsdelivr.net/npm/emoji-datasource-apple@15.1.2/img/apple/64/${hex}.png`;
function emo(ch, cls = '') {
  const cps = [...String(ch || '')].map((c) => c.codePointAt(0).toString(16));
  const hex = cps.filter((h) => h !== 'fe0f').join('-');   // our Fluent files: without FE0F
  if (!EMO.has(hex)) return esc(ch);
  return `<img class="emo${cls ? ' ' + cls : ''}" src="${APPLE_EMO(cps.join('-'))}" data-fb="/emoji/${hex}.png?v=${EMO_V}" alt="${esc(ch)}" draggable="false" decoding="async" referrerpolicy="no-referrer">`;
}
// any emoji as Apple's own image (the iOS look everywhere, e.g. 🤖 on the MCP card); the character itself if the CDN does not answer
function appleEmo(ch, cls = '') {
  const cps = [...String(ch || '')].map((c) => c.codePointAt(0).toString(16));
  if (!cps.length) return '';
  return `<img class="emo${cls ? ' ' + cls : ''}" src="${APPLE_EMO(cps.join('-'))}" alt="${esc(ch)}" draggable="false" decoding="async" referrerpolicy="no-referrer">`;
}
// an emoji image that fails: Apple CDN -> our Fluent copy -> the character itself (no broken-image icons, ever)
document.addEventListener('error', (e) => {
  const im = e.target;
  if (!(im instanceof HTMLImageElement) || !im.classList.contains('emo')) return;
  if (im.dataset.fb) { const fb = im.dataset.fb; delete im.dataset.fb; im.src = fb; return; }
  im.replaceWith(document.createTextNode(im.alt || ''));
}, true);
const cueChip = (t, cls = 'cue-c', i = 0) => `<button class="${cls}" data-cue="${esc(t.tag)}" style="--i:${Math.min(i, 14)}" title="[${esc(t.tag)}]"><i aria-hidden="true">${emo(t.emoji)}</i><span>${esc(t.label)}</span>${cls === 'cue-g' ? `<code>[${esc(t.tag)}]</code>` : ''}</button>`;
function cueStrip() {
  const all = cueAll(); if (!all.length) return '';
  const quick = CUE_QUICK.map((k) => all.find((t) => t.tag === k)).filter(Boolean);
  return `<div class="cue-strip" role="toolbar" aria-label="${esc(_t('cue_title'))}"><button class="cue-c cue-all" data-cuepick aria-haspopup="dialog"><i aria-hidden="true">${emo('🎭')}</i><span>${esc(_t('cue_all'))}</span></button>${quick.map((t) => cueChip(t)).join('')}</div>`;
}
// where a cue goes when the textarea is not focused (a tap in the sheet): the last caret / selection, else the end of the text
const cueSel = { s: null, e: null };
document.addEventListener('focusout', (e) => { if (e.target.id === 'ttsText') { cueSel.s = e.target.selectionStart; cueSel.e = e.target.selectionEnd; } });
// a chip tap must not steal the focus from the textarea (the phone keyboard would close and the caret would be lost)
for (const ev of ['pointerdown', 'mousedown']) document.addEventListener(ev, (e) => { if (e.target.closest?.('.cue-strip [data-cue]') && document.activeElement?.id === 'ttsText') e.preventDefault(); });
// "[tag] " at the caret; a selection is wrapped as "[tag] selected" (the cue applies to what follows it)
function cueInsert(tag, from) {
  const ta = $('#ttsText'); if (!ta || !tag) return;
  const had = document.activeElement === ta; const v = ta.value; const len = v.length;
  let s = had ? ta.selectionStart : cueSel.s ?? len, e = had ? ta.selectionEnd : cueSel.e ?? len;
  s = Math.min(Math.max(0, s), len); e = Math.min(Math.max(s, e), len);
  const pre = v.slice(0, s), sel = v.slice(s, e), post = v.slice(e);
  const sp = !sel && /^[ \t]/.test(post);   // already a space after the caret: do not double it
  const ins = `${pre && !/\s$/.test(pre) ? ' ' : ''}[${tag}]${sel ? ` ${sel}` : sp ? '' : ' '}`;
  ta.setRangeText(ins, s, e, 'end');
  const end = s + ins.length + (sp ? 1 : 0); ta.setSelectionRange(end, end); cueSel.s = cueSel.e = end;
  if (had || matchMedia('(pointer:fine)').matches) ta.focus({ preventScroll: true });   // a phone keyboard is not opened just for a chip from the sheet
  ttsInput(ta);
  track('tts_tag', tag); tg?.HapticFeedback?.selectionChanged();
  if (from && !reduceMotion) { restart(from, 'cue-pop'); cueFly(from, tag, ta); }
  restart(ta, 'cue-glow');
}
// a small "[tag]" ghost flies from the chip into the textarea (one element, transform + opacity only: cheap even in lite mode)
function cueFly(from, tag, ta) {
  const a = from.getBoundingClientRect(), b = ta.getBoundingClientRect(); if (!a.width || !b.width) return;
  const g = document.createElement('span'); g.className = 'cue-ghost'; g.textContent = `[${tag}]`; g.setAttribute('aria-hidden', 'true');
  g.style.left = `${a.left}px`; g.style.top = `${a.top}px`; document.body.appendChild(g);
  const dx = b.left + 18 - a.left, dy = Math.min(b.bottom - 34, Math.max(b.top + 14, b.top + b.height / 2 - 12)) - a.top;
  const an = g.animate?.([{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: `translate(${dx * 0.55}px,${dy * 0.55 - 26}px) scale(1.06)`, opacity: 1, offset: 0.5 },
    { transform: `translate(${dx}px,${dy}px) scale(.55)`, opacity: 0 }], { duration: 380, easing: 'cubic-bezier(.3,.6,.4,1)' });
  if (an) an.onfinish = an.oncancel = () => g.remove(); else g.remove();
}

// the picker: tabs per group + "how it works" (an animated demo + tips); opens on "how it works" the first time
const CUE = { el: null, tab: 0, demoT: 0 };
const cueTabs = () => [...(T.tags || []).map((g) => ({ emoji: g.emoji, name: g.name })), { emoji: '💡', name: _t('cue_help_tab') }];
function cueBodyHtml(i) {
  const g = (T.tags || [])[i];
  if (g) return `<div class="cue-grid">${(g.tags || []).map((t, k) => cueChip(t, 'cue-g', k)).join('')}</div><p class="cue-free">${esc(_t('cue_free'))}</p>`;
  return `<div class="cue-how"><div class="cue-demo" aria-hidden="true"><span class="cue-dt" id="cueDemo"></span><i class="cue-caret"></i></div>
    <ul class="cue-tips">${[1, 2, 3, 4].map((k, j) => `<li style="--i:${j}">${esc(_t('cue_tip' + k))}</li>`).join('')}</ul><p class="cue-free">${esc(_t('cue_note'))}</p></div>`;
}
// the demo types the sample sentence; a cue lights up as a pill the moment its "]" is typed
const cueDemoHtml = (s) => esc(s).replace(/\[[^\[\]]{1,48}\]/g, (m) => `<b class="cue-pill">${m}</b>`).replace(/\[[^\[\]]*$/, (m) => `<span class="cue-part">${m}</span>`);
function cueDemo() {
  clearTimeout(CUE.demoT); const el = $('#cueDemo'); if (!el) return;
  const full = _t('cue_demo'); const ch = [...full];
  if (reduceMotion) { el.innerHTML = cueDemoHtml(full); return; }
  let n = 0;
  const step = () => {
    if (!el.isConnected) return;
    n = n >= ch.length ? 0 : n + 1; el.innerHTML = cueDemoHtml(ch.slice(0, n).join(''));
    if (ch[n - 1] === ']') el.querySelector('.cue-pill:last-of-type')?.classList.add('cue-lit');   // only the pill just closed lights up
    CUE.demoT = setTimeout(step, n === ch.length ? 1900 : n === 0 ? 500 : ch[n - 1] === ']' ? 260 : 55);
  };
  step();
}
function cueTab(i, first = false) {
  const tabs = cueTabs(); i = Math.max(0, Math.min(tabs.length - 1, Number(i) || 0)); CUE.tab = i;
  const m = CUE.el; if (!m) return;
  m.querySelector('.cue-tabs').style.setProperty('--i', i);
  m.querySelectorAll('[data-cuetab]').forEach((b) => { const on = Number(b.dataset.cuetab) === i; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
  const body = m.querySelector('.cue-body'); body.innerHTML = cueBodyHtml(i); body.scrollTop = 0;
  if (!first) restart(body, 'cue-sw');
  clearTimeout(CUE.demoT); if (i === tabs.length - 1) cueDemo();
  try { sessionStorage.setItem('cueTab', String(i)); } catch {}
}
function cueOpen(help = false) {
  if (!(T.tags || []).length) return;
  if (CUE.el) cueClose(true);
  const tabs = cueTabs(); let seen = false, last = 0;
  try { seen = localStorage.getItem('cueSeen') === '1'; localStorage.setItem('cueSeen', '1'); last = Number(sessionStorage.getItem('cueTab')) || 0; } catch {}
  const m = document.createElement('div'); m.className = 'modal cue-m'; m.id = 'cueM';
  m.innerHTML = `<div class="modal-card cue-card" role="dialog" aria-modal="true" aria-labelledby="cueMh">
    <div class="cue-top"><h3 id="cueMh"><i aria-hidden="true">${emo('🎭')}</i>${esc(_t('cue_title'))}</h3><button class="cue-x" data-cueclose aria-label="${esc(_t('cue_close'))}">${ic('x', 'sm')}</button></div>
    <p class="cue-lead">${esc(_t('cue_lead'))}</p>
    <div class="cue-tabs" role="tablist" style="--n:${tabs.length};--i:0"><i class="cue-ind" aria-hidden="true"></i>${tabs.map((t, i) => `<button role="tab" data-cuetab="${i}" aria-selected="false"><i aria-hidden="true">${emo(t.emoji)}</i><span>${esc(t.name)}</span></button>`).join('')}</div>
    <div class="cue-body" role="tabpanel"></div></div>`;
  document.body.appendChild(m); CUE.el = m;
  cueTab(help || !seen ? tabs.length - 1 : Math.min(last, tabs.length - 1), true);
  document.body.classList.add('lock'); tg?.BackButton?.show(); tg?.HapticFeedback?.impactOccurred?.('light');
  track('tts_tags', help ? 'help' : 'open');
}
function cueClose(now = false) {
  const m = CUE.el; if (!m) return; CUE.el = null; clearTimeout(CUE.demoT);
  if ($('#sheet')?.hidden !== false) { document.body.classList.remove('lock'); tg?.BackButton?.hide(); }   // a product page under it keeps its own
  if (now || reduceMotion) { m.remove(); return; }
  m.classList.add('closing'); setTimeout(() => m.remove(), 190);
}

// the voice / speed choice is kept on the server (the bot uses the same one); a few quick taps = one request
const savePrefs = () => { clearTimeout(ttsPrefT); ttsPrefT = setTimeout(() => api('/api/tts/prefs', { voice: T.voice, speed: T.speed, format: T.format }).catch(() => {}), 500); };
function ttsVoice(id) {
  if (id === T.voice || !T.voices.some((v) => v.id === id)) return;
  T.voice = id; track('tts_voice', id);
  const row = $('#ttsVoices'); if (row) { const x = row.scrollLeft; row.innerHTML = shownVoices().map(voiceCard).join(''); row.scrollLeft = x; row.classList.add('noanim'); }
  $('#main').dataset.h = ''; apSync(); savePrefs(); tg?.HapticFeedback?.selectionChanged();
}
function ttsSpeed(s) {
  if (s === T.speed || !(T.speeds || []).includes(s)) return;
  T.speed = s; $$('[data-tspeed]').forEach((b) => b.classList.toggle('on', Number(b.dataset.tspeed) === s));
  $('#main').dataset.h = ''; savePrefs(); tg?.HapticFeedback?.selectionChanged();
}
// MP3 (small, plays everywhere) or WAV (uncompressed, for video editing): the file the chat gets and the download
function ttsFormat(f) {
  if (f === T.format || !(T.formats || []).includes(f)) return;
  T.format = f; $$('[data-tformat]').forEach((b) => b.classList.toggle('on', b.dataset.tformat === f));
  $('#main').dataset.h = ''; savePrefs(); tg?.HapticFeedback?.selectionChanged();
}
function ttsPaintSide(fresh = false) {
  const side = $('#ttsSide'); if (!side) return;
  side.innerHTML = ttsResHtml() + ttsHistHtml(); $('#main').dataset.h = '';
  if (fresh) { const r = $('#ttsRes'); if (r) { restart(r, 'tts-pop'); if (matchMedia('(max-width:899px)').matches) setTimeout(() => r.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' }), 80); } }
  apSync();
}
// while the voice is made: the stage (queue / generating / sending) from the server, polled every 2 s, and the seconds since the tap
// counted here (there is no real percent, so none is shown)
let ttsProgT = 0, ttsSecT = 0, ttsStage = null, ttsT0 = 0;
function ttsProgPaint() {
  const t = $('#ttsGoT'), pe = $('#ttsGoP'); if (!t) return;
  const p = ttsStage;
  t.textContent = !p ? _t('tts_going') : p.stage === 'queue' ? _t('tts_queue') : p.stage === 'send' ? _t('tts_sending') : _t('tts_going');
  if (pe) { const s = Math.floor((Date.now() - ttsT0) / 1000); pe.hidden = s < 1; pe.textContent = `${s}s`; }
}
function ttsProgStart() {
  ttsProgStop(); ttsStage = null; ttsT0 = Date.now(); ttsProgPaint();
  ttsSecT = setInterval(() => { if (T.busy) ttsProgPaint(); }, 1000);
  const tick = async () => {
    try { const d = await api('/api/tts/progress'); if (T.busy) { ttsStage = d.progress; ttsProgPaint(); } } catch {}
    if (T.busy) ttsProgT = setTimeout(tick, 2000);
  };
  ttsProgT = setTimeout(tick, 800);
}
function ttsProgStop() { clearTimeout(ttsProgT); clearInterval(ttsSecT); ttsProgT = ttsSecT = 0; }
async function ttsGenerate() {
  const c = ttsCalc();
  if (T.busy || !c.n || c.long) return;
  if (c.low) { toast(_t('tts_low', fmt(c.cost), fmt(state.me.balance || 0)), true); return; }
  T.busy = true; T.fail = ''; apStop(); ttsLive(); track('tts_gen', String(c.n)); ttsProgStart();
  tg?.HapticFeedback?.impactOccurred?.('medium');
  try {
    const r = await api('/api/tts', { text: T.text, voice: T.voice, speed: T.speed, format: T.format, cost: c.cost });   // the server refuses a higher price than shown
    T.quote = r.quote || T.quote; if (typeof r.balance === 'number') state.me.balance = r.balance;
    T.last = { ...r.job, sent: !!r.sent };
    T.history = [r.job, ...T.history.filter((h) => h.id !== r.job.id)].slice(0, 12);
    renderHeader(); ttsPaintSide(true); toast(_t('tts_done'));
    apToggle(`j:${r.job.id}`, r.job.url, { quiet: true });   // plays right away where the WebView allows it (no gesture after an await on iOS)
  } catch (e) {
    toast(e.message, true);
    if (e.code !== 'insufficient') T.fail = e.message;   // "not enough balance" has its own box with the top-up button
    if (e.code === 'off') { state.tts = { on: false }; T.loaded = false; T.busy = false; renderHeader(); render(true); return; }
    loadTts({ soft: true }).then(() => { renderHeader(); ttsLive(); }).catch(() => {});   // the price / balance / free characters may have changed
  } finally { T.busy = false; ttsProgStop(); ttsLive(); }
}
function ttsDownload(id) {
  const j = (T.last?.id === id ? T.last : null) || T.history.find((h) => h.id === id); if (!j) return;
  track('tts_dl');
  const abs = new URL(`${j.url}&dl=1`, location.href).href; const name = `ovoz-${id}.${j.format === 'wav' ? 'wav' : 'mp3'}`;
  // Telegram 8.0+: its own "save file" dialog (a plain download link does nothing inside most WebViews)
  if (tg?.downloadFile && tg.isVersionAtLeast?.('8.0')) { try { tg.downloadFile({ url: abs, file_name: name }); return; } catch {} }
  const a = document.createElement('a'); a.href = abs; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
  toast(_t('tts_dl_started'));
}

function renderHeader() {
  $('#hBalV').textContent = fmt(state.me.balance);
  const hs = $('#hStar'); if (hs) { hs.hidden = !state.me.stars; $('#hStarV').textContent = fmt(state.me.stars || 0); }
  const n = owned().length; const c = $('#hCount'); c.hidden = !n; c.textContent = n;
  // the "Ovoz" tab exists only while voice generation is switched on: the dock is 3 or 4 columns, the indicator follows the visible ones
  const vb = $('.dock [data-tab="voice"]'); if (vb) vb.hidden = !ttsOn();
  const shown = $$('.dock button').filter((b) => !b.hidden).map((b) => b.dataset.tab);
  $$('.dock button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  const dock = $('.dock'); dock.style.setProperty('--n', shown.length); dock.classList.toggle('n4', shown.length > 3);
  dock.style.setProperty('--i', Math.max(0, shown.indexOf(state.tab)));
  renderSecTabs();
}
// ---------- catalog heading + section tabs (outside <main>: they stay above the robot curtain, so a second tap can queue) ----------
const tabsHtml = () => `<div class="sectabs" role="tablist" aria-label="${esc(_t('sec_aria'))}"><i class="st-ind"></i>${SECS.map((s) => `<button role="tab" data-sec="${s}" class="st-${s}" aria-selected="false"><span class="st-i">${ic(SEC_ICON[s])}</span><span class="st-l">${esc(_t('sect_' + s))}</span><em class="st-n tnum">0</em></button>`).join('')}</div>`;
function renderSecTabs() {
  const host = $('#secHost'), head = $('#catHead'); if (!host || !head) return;
  const on = state.tab === 'catalog' && state.loaded;
  host.hidden = !on; head.hidden = !on;
  if (!on) return;
  if (host.dataset.lang !== LANG || !host.firstElementChild) { host.innerHTML = tabsHtml(); host.dataset.lang = LANG; }
  const tabs = host.firstElementChild;
  tabs.style.setProperty('--i', SECS.indexOf(state.sec)); tabs.style.setProperty('--acc', SEC_TINT[state.sec]);
  for (const b of tabs.querySelectorAll('[data-sec]')) {
    const s = b.dataset.sec, sel = s === state.sec;
    b.classList.toggle('on', sel); b.setAttribute('aria-selected', sel ? 'true' : 'false');
    const n = String(inSec(s).length), em = b.querySelector('.st-n'); if (em.textContent !== n) em.textContent = n;
  }
  const hdr = $('.hdr'); if (hdr) document.documentElement.style.setProperty('--hdr-h', hdr.offsetHeight + 'px');
  const cnt = $('#cnt'); if (cnt) cnt.textContent = secCount(state.sec, filtered().length);
}
const settleImages = () => $$('img.ph').forEach((i) => { if (i.complete) i.classList.add('ld'); });
function render(quiet = false) {
  stopPreview();
  const y = window.scrollY;
  const views = { catalog: viewCatalog, mine: viewMine, voice: viewVoice, profile: viewProfile };
  const main = $('#main');
  const first = !state.rendered && state.loaded;
  main.classList.toggle('noanim', quiet);
  const html = state.loaded ? views[state.tab]() : '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  if (!(quiet && main.dataset.h === html)) { main.innerHTML = html; main.dataset.h = html; }
  initMarquee();
  if (first) { state.rendered = true; restart(main, 'page-in'); }
  renderHeader(); wireDynamic(); settleImages();
  if (y) window.scrollTo(0, y);
  schedAutoplay(500);
}
function renderList(quiet = false) {
  stopPreview();
  const items = filtered();
  $('#plist').classList.toggle('noanim', quiet);
  const lh = listHtml(items); const pl = $('#plist');
  if (!(quiet && pl.dataset.h === lh)) { pl.innerHTML = lh; pl.dataset.h = lh; settleImages(); }
  initMarquee();
  const cnt = $('#cnt'); if (cnt) cnt.textContent = secCount(state.sec, items.length);
  schedAutoplay(500);
  const ch = $('#chips'); if (ch) { const cb = chipsBar(); if (ch.dataset.h !== cb) { const x = ch.scrollLeft; ch.outerHTML = cb; $('#chips').scrollLeft = x; $('#chips').dataset.h = cb; } }
}
function wireDynamic() {
  $('#q')?.addEventListener('input', (e) => {
    state.q = e.target.value; renderList();
    clearTimeout(wireDynamic._sq); const q = state.q.trim().toLowerCase();
    if (q.length >= 2) wireDynamic._sq = setTimeout(() => track('search', q), 1400);   // typing paused: that is what they looked for
  });
  const ta = $('#ttsText'); if (ta) { growTa(ta); ttsLive(); }
  apSync();
  $('#getPhone')?.addEventListener('click', () => {
    track('phone');
    if (!tg?.requestContact) { if (state.bot) window.open(`https://t.me/${state.bot}?start=`, '_blank', 'noopener'); return toast(_t('phone_hint'), true); }
    tg.requestContact((ok) => { if (ok) { toast(_t('phone_sent')); setTimeout(() => refresh().catch(() => {}), 1500); } });
  });
}

// ---------- previews in the grid: autoplay while scrolling + touch / hover (like a video feed) ----------
// ONE <video> element is reused for every preview. Some WebViews only let an element play without a gesture after a touch has
// "unlocked" it once; a fresh element per card would stay locked for ever (that is why only tapping worked there before).
let pv = null; let pvIO = null; let pvEl = null;
const apInfo = { state: 'idle', err: '' };   // shown in Profile > Help as a diagnostic line
function sharedVideo() {
  if (!pvEl) {
    pvEl = document.createElement('video');
    pvEl.muted = true; pvEl.defaultMuted = true; pvEl.loop = true; pvEl.playsInline = true; pvEl.preload = 'auto'; pvEl.disablePictureInPicture = true;
    for (const k of ['playsinline', 'webkit-playsinline', 'muted']) pvEl.setAttribute(k, '');
  }
  return pvEl;
}
function stopPreview() {
  pvIO?.disconnect(); pvIO = null;
  if (!pv) return;
  const { card, video } = pv;
  video.pause(); video.removeAttribute('src'); video.load(); video.remove();
  card.classList.remove('playing', 'loading'); pv = null;
}
function startPreview(card) {
  if (pv?.card === card) return;
  stopPreview();
  const v = sharedVideo();
  v.muted = true; v.src = card.dataset.vid;
  card.prepend(v); card.classList.add('playing', 'loading');
  v.addEventListener('playing', () => card.classList.remove('loading'), { once: true });
  pv = { card, video: v };
  const pr = v.play();   // must run synchronously inside a gesture on the strictest WebViews
  if (pr?.then) pr.then(() => { apInfo.state = 'playing'; apInfo.err = ''; }).catch((e) => {
    apInfo.state = 'blocked'; apInfo.err = e?.name || String(e);   // retried on the next touch
    if (pv?.card === card) stopPreview();
  });
  // keep playing while the finger scrolls; stop once the card has left the screen
  pvIO = new IntersectionObserver(([e]) => { if (!e.isIntersecting || e.intersectionRatio < 0.2) stopPreview(); }, { threshold: [0, 0.2] });
  pvIO.observe(card);
}
const PV = '.sh[data-vid],.xc-cv[data-vid],.ytf-cv[data-vid]';   // cards that have a preview video (plugins always, programs / AI only when the admin uploaded one)
document.addEventListener('pointerdown', (e) => { const c = e.target.closest(PV); if (c) startPreview(c); }, { passive: true });

// YouTube-style autoplay: the card nearest the middle of the visible area plays (muted), the rest stay still
let apTimer = 0; let lastScroll = 0;
function pickAutoplay() {
  if (state.tab !== 'catalog' || state.open || document.hidden || !$('#pay')?.hidden || !$('#plist')) return stopPreview();
  const top = 64, bottom = innerHeight - 96, mid = (top + bottom) / 2;   // the sticky header and the floating dock hide the edges
  let best = null, bd = 1e9;
  for (const c of document.querySelectorAll('#plist .sh[data-vid],#plist .xc-cv[data-vid],#plist .ytf-cv[data-vid]')) {
    const r = c.getBoundingClientRect();
    const vis = Math.min(r.bottom, bottom) - Math.max(r.top, top);
    if (vis < Math.min(r.height * 0.7, (bottom - top) * 0.6)) continue;
    const d = Math.abs((r.top + r.bottom) / 2 - mid);
    if (d < bd - 6) { best = c; bd = d; }   // ties (two cards in one row) keep the left one
  }
  if (!best) return stopPreview();
  if (pv?.card !== best) startPreview(best);
}
const schedAutoplay = (ms = 260) => { clearTimeout(apTimer); apTimer = setTimeout(pickAutoplay, ms); };
const onScroll = () => { lastScroll = Date.now(); schedAutoplay(); };
// capture: the scrolling element may be the page or a wrapper; wheel / touchmove cover WebViews that do not send scroll events reliably
addEventListener('scroll', onScroll, { passive: true, capture: true });
addEventListener('wheel', onScroll, { passive: true }); addEventListener('touchmove', onScroll, { passive: true });
// safety net: if no scroll event ever arrives the picker still runs, just not while a scroll is in progress
setInterval(() => { if (!document.hidden && Date.now() - lastScroll > 400) pickAutoplay(); }, 900);
// first touch: start the centred card right inside the gesture, which unlocks playback for the shared video element
const gesturePick = () => { if (apInfo.state !== 'playing') pickAutoplay(); };
for (const ev of ['touchstart', 'pointerdown', 'click']) document.addEventListener(ev, gesturePick, { passive: true, capture: true });
document.addEventListener('visibilitychange', () => (document.hidden ? stopPreview() : schedAutoplay(400)));
document.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') { const c = e.target.closest(PV); if (c) startPreview(c); } }, { passive: true });

// ---------- custom video player for the Mini App ----------
const playerHtml = (p) => `
  <video id="vid" playsinline webkit-playsinline loop preload="auto" poster="${esc(p.poster)}" src="${esc(p.video)}"></video>
  <div class="vp-gest"></div>
  <span class="vp-hint l">${ic('left', 'sm')} 5s</span><span class="vp-hint r">5s ${ic('right', 'sm')}</span>
  <span class="vp-big">${ic('play', 'fill')}</span>
  <i class="vp-spin" hidden></i>
  <button type="button" class="vp-snd">${ic('mute', 'sm')} ${_t('snd_on')}</button>
  <button type="button" class="vp-x" aria-label="${esc(_t('close'))}">${ic('x', 'sm')}</button>
  <span class="vp-mini-tap" role="button" aria-label="${esc(_t('mini_back'))}"></span>
  <button type="button" class="vp-mini-x" aria-label="${esc(_t('close'))}">${ic('x', 'sm')}</button>
  <div class="vp-ctl">
    <button type="button" class="vp-p" aria-label="${esc(_t('aria_pp'))}">${ic('pause', 'sm')}</button>
    <div class="vp-bar" role="slider" aria-label="${esc(_t('aria_time'))}"><i class="buf"></i><i class="cur"></i><b class="knob"></b></div>
    <span class="vp-t tnum">0:00</span>
    <button type="button" class="vp-m" aria-label="${esc(_t('aria_vol'))}">${ic('mute', 'sm')}</button>
    <button type="button" class="vp-f" aria-label="${esc(_t('aria_full'))}">${ic('full', 'sm')}</button>
  </div>`;
// fraction (0..1) along an element's own horizontal axis; the player may be turned 90 degrees in full screen
function frac(e, el) {
  const r = el.getBoundingClientRect();
  const rot = !!el.closest('.vp.rot');
  return Math.max(0, Math.min(1, rot ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width));
}
function initPlayer(box) {
  const v = box.querySelector('video');
  const q = (s) => box.querySelector(s);
  const [gest, ctl, bar, cur, buf, knob, tEl, pBtn, mBtn, fBtn, snd, spin, big] = ['.vp-gest', '.vp-ctl', '.vp-bar', '.cur', '.buf', '.knob', '.vp-t', '.vp-p', '.vp-m', '.vp-f', '.vp-snd', '.vp-spin', '.vp-big'].map(q);
  const hap = (k = 'light') => tg?.HapticFeedback?.impactOccurred(k);
  const t2s = (n) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;
  let hideT; let dragging = false;
  const show = (ms) => { box.classList.add('show'); clearTimeout(hideT); if (!v.paused) hideT = setTimeout(() => box.classList.remove('show'), typeof ms === 'number' ? ms : 2200); };
  const sync = () => {
    const d = v.duration || 0; const pct = d ? (v.currentTime / d) * 100 : 0;
    cur.style.width = pct + '%'; knob.style.left = pct + '%'; tEl.textContent = `${t2s(v.currentTime)} / ${t2s(d)}`;
  };
  const icons = () => {
    pBtn.innerHTML = ic(v.paused ? 'play' : 'pause', 'sm' + (v.paused ? ' fill' : ''));
    mBtn.innerHTML = ic(v.muted ? 'mute' : 'vol', 'sm'); snd.hidden = !v.muted;
    box.classList.toggle('paused', v.paused);
  };
  const flash = (name) => { big.innerHTML = ic(name, 'fill'); big.classList.remove('go'); void big.offsetWidth; big.classList.add('go'); };
  const toggle = () => { if (v.paused) { v.play().catch(() => {}); flash('play'); } else { v.pause(); flash('pause'); } hap(); show(); };
  const seekBy = (d) => { if (v.duration) v.currentTime = Math.max(0, Math.min(v.duration - 0.05, v.currentTime + d)); hap(); show(); };
  v.addEventListener('timeupdate', sync); v.addEventListener('durationchange', sync); v.addEventListener('loadedmetadata', sync);
  v.addEventListener('progress', () => { try { const b = v.buffered; if (b.length && v.duration) buf.style.width = (b.end(b.length - 1) / v.duration) * 100 + '%'; } catch {} });
  v.addEventListener('play', () => { icons(); show(1100); }); v.addEventListener('playing', () => show(1100)); v.addEventListener('pause', () => { icons(); show(); }); v.addEventListener('volumechange', icons);
  v.addEventListener('waiting', () => { spin.hidden = false; }); for (const ev of ['playing', 'canplay', 'seeked']) v.addEventListener(ev, () => { spin.hidden = true; });
  // tap = play/pause, double tap on the left / right side = -5s / +5s
  let lastTap = 0; let tapTimer;
  gest.addEventListener('click', (e) => {
    const x = frac(e, gest); const now = Date.now();
    if (now - lastTap < 300 && (x < 0.38 || x > 0.62)) {
      clearTimeout(tapTimer); lastTap = 0; seekBy(x < 0.5 ? -5 : 5);
      const h = q(x < 0.5 ? '.vp-hint.l' : '.vp-hint.r'); h.classList.remove('go'); void h.offsetWidth; h.classList.add('go'); return;
    }
    lastTap = now; clearTimeout(tapTimer); tapTimer = setTimeout(toggle, 220);
  });
  pBtn.addEventListener('click', toggle);
  const toggleMute = () => { v.muted = !v.muted; if (!v.muted && v.paused) v.play().catch(() => {}); hap(); };
  mBtn.addEventListener('click', toggleMute); snd.addEventListener('click', toggleMute);
  const nativeFs = () => document.fullscreenElement || document.webkitFullscreenElement;
  const wantRot = () => box.classList.contains('pfs') && (v.videoWidth / v.videoHeight || 1.78) > 1.2 && innerHeight > innerWidth * 1.05;   // landscape video on a portrait phone: turn it sideways
  const syncRot = () => { box.classList.toggle('rot', wantRot()); };
  const enterPfs = () => { box.classList.add('pfs'); document.body.classList.add('pfs'); syncRot(); addEventListener('resize', syncRot); show(); };
  const exitPfs = () => { box.classList.remove('pfs', 'rot'); document.body.classList.remove('pfs'); removeEventListener('resize', syncRot); show(); };
  state.exitPfs = exitPfs;
  const toggleFull = () => {
    hap(); track('fullscreen', state.open?.id || '');
    if (box.classList.contains('pfs')) return exitPfs();
    if (nativeFs()) return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    const req = box.requestFullscreen || box.webkitRequestFullscreen;
    if (!req && v.webkitEnterFullscreen) { try { v.webkitEnterFullscreen(); return; } catch {} }   // iPhone: the system video player
    if (req) {
      try { const p = req.call(box); if (p?.catch) p.catch(enterPfs); } catch { return enterPfs(); }
      setTimeout(() => { if (!nativeFs() && !box.classList.contains('pfs')) enterPfs(); }, 450);   // the WebView accepted the call but showed nothing
      return;
    }
    enterPfs();
  };
  fBtn.addEventListener('click', toggleFull);
  q('.vp-x').addEventListener('click', toggleFull);
  const onFsChange = () => { if (!nativeFs()) show(); };
  document.addEventListener('fullscreenchange', onFsChange);
  // scrubbing
  const at = (e) => frac(e, bar);
  bar.addEventListener('pointerdown', (e) => { dragging = true; try { bar.setPointerCapture(e.pointerId); } catch {} if (v.duration) v.currentTime = at(e) * v.duration; show(); clearTimeout(hideT); });
  bar.addEventListener('pointermove', (e) => { if (dragging && v.duration) v.currentTime = at(e) * v.duration; });
  const end = () => { if (dragging) { dragging = false; show(); } };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
  ctl.addEventListener('click', () => show()); box.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') show(); });
  icons(); sync(); show();
  // opened by a tap -> start WITH sound; if the WebView refuses unmuted autoplay, fall back to muted (the "Ovozni yoqish" pill stays)
  v.muted = false; v.volume = 1;
  const started = v.play();
  if (started?.catch) started.catch(() => { v.muted = true; v.play().catch(() => {}); });
}

// ---------- section tabs: switching plays the robot transition (window.BotFX); the target section is built + its covers preloaded meanwhile ----------
let secRun = 0;   // transitions in flight (taps queue inside BotFX: only the latest survives)
const coverUrls = (sec, limit = 14) => filtered(sec, 'Hammasi').map((p) => p.poster).filter(Boolean).slice(0, limit);
function buildSec(sec) {
  const tpl = document.createElement('template');
  tpl.innerHTML = secBodyHtml(sec, 'Hammasi');   // inert: nothing is fetched until it is in the page
  const imgs = tpl.content.querySelectorAll('img.ph');
  for (let i = 0; i < imgs.length && i < 12; i++) imgs[i].loading = 'eager';   // these were just preloaded: show them at once
  return { sec, sig: state.sig, frag: tpl.content };
}
function applySec(b) {
  const body = $('#secbody'); if (!body) return;
  stopPreview();
  body.replaceChildren(b.frag);
  const q = $('#q'); if (q) q.placeholder = _t(b.sec === 'plugin' ? 'search_ph' : 'search_ph_' + b.sec);
  initMarquee(); settleImages(); renderSecTabs();
  window.scrollTo(0, 0); schedAutoplay(700);
}
function prefetchOthers() {
  if (!window.BotFX?.prefetch) return;
  BotFX.prefetch(SECS.filter((s) => s !== state.sec).flatMap((s) => coverUrls(s, 80)));
}
async function switchSection(to) {
  if (!SECS.includes(to) || to === state.sec) return;
  const from = state.sec;
  state.sec = to; state.cat = 'Hammasi';
  try { localStorage.setItem('sec', to); } catch {}
  track('section', to); tg?.HapticFeedback?.selectionChanged();
  stopPreview();
  renderSecTabs();   // the tab indicator slides right away
  if (state.tab !== 'catalog' || !$('#secbody')) return;
  let buf = null;
  const swapIn = () => { if (!buf || buf.sec !== to || buf.sig !== state.sig) buf = buildSec(to); applySec(buf); };   // data changed meanwhile: rebuild (covers are cached)
  secRun++;
  try {
    if (window.BotFX?.run) {
      await BotFX.run({
        dir: SECS.indexOf(to) > SECS.indexOf(from) ? 1 : -1, toLabel: _t('sec_' + to), color: SEC_TINT[to],
        texts: { loading: _t('sec_loading', _t('sec_' + to)), done: _t('sec_ready') },
        load: async (progress) => {
          buf = buildSec(to);
          const urls = coverUrls(to);
          progress(1, 1 + urls.length);
          if (urls.length) await BotFX.preload(urls, (d, t) => progress(1 + d, 1 + t), 3500);
        },
        swap: swapIn,
      });
    } else swapIn();
  } catch (e) { console.error('[section]', e); swapIn(); }
  finally { secRun--; }
  if (!secRun) { prefetchOthers(); if (state.dirty && !pv && !state.open && state.tab === 'catalog') { state.dirty = false; renderList(true); } }
}

const tabScroll = {}; let navTok = 0;
// startapp=tts | tts_uz | tts_en | tts_ru | tts_other (Telegram passes it as start_param), or ?tts=1&vl=uz -> { lang } | null
function ttsLink() {
  const q = new URLSearchParams(location.search);
  const m = /^tts(?:_(uz|en|ru|other))?$/i.exec(String(tg?.initDataUnsafe?.start_param || q.get('tgWebAppStartParam') || ''));
  if (m) return { lang: (m[1] || '').toLowerCase() };
  if (q.get('tts') === '1') { const vl = q.get('vl') || ''; return { lang: /^(uz|en|ru|other)$/.test(vl) ? vl : '' }; }
  return null;
}
function setTab(t) {
  if (t === state.tab && $('#sheet').hidden) { window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' }); return; }
  tabScroll[state.tab] = window.scrollY;
  if (state.tab === 'profile' && t !== 'profile') { state.ptab = 'acc'; tabScroll.profile = 0; }   // coming back to Profil always starts on Hisob
  if (state.tab === 'voice' && t !== 'voice') apStop();
  closeSheet(); stopPreview();
  state.tab = t; renderHeader();            // the dock indicator slides right away
  track('view', placeNow());
  const tok = ++navTok; const main = $('#main');
  main.classList.add('leaving');
  setTimeout(() => {
    if (tok !== navTok) return;
    render(); main.classList.remove('leaving'); restart(main, 'page-in'); window.scrollTo(0, tabScroll[t] || 0);
  }, reduceMotion ? 0 : 110);
  tg?.HapticFeedback?.selectionChanged();
}

// ---------- watch page (product sheet) ----------
function buyBar(p) {
  const bar = $('#buybar');
  if (secOf(p) !== 'plugin') { bar.innerHTML = buyBarX(p); return; }
  if (p.owned) {
    bar.innerHTML = `<button class="btn-glass" data-send="${p.orderId}">${ic('send', 'sm')}${_t('send_bot')}</button><button class="btn-mint" data-dl="${p.orderId}">${ic('down', 'sm')}${_t('download')}</button>`;
  } else {
    bar.innerHTML = `<button class="btn-ink" data-buy="${esc(p.id)}"><span class="col tnum">${_t('buy')} · ${sum(p.price_uzs)}${priceSub(p) ? `<small>${priceSub(p)}</small>` : ''}</span></button>`;
  }
}
// ---------- program / AI product page ----------
const xGrad = (p) => { const h1 = hue(p.id + p.name); return `--h1:${h1};--h2:${(h1 + 52) % 360}`; };
function xChips(p) {
  const low = typeof p.stock === 'number' && p.stock > 0 && p.stock <= 5;
  return [p.duration ? `<i class="x-dur">${ic('clock', 'sm')}${esc(p.duration)}</i>` : '', dlChip(p),
    outOfStock(p) ? `<i class="x-out">${esc(_t('soldout'))}</i>` : low && !p.owned ?  `<i class="x-low">${esc(_t('stock_left', p.stock))}</i>` : '',
    p.stockMode === 'shared' && stockBased(p) ? `<i class="x-sh">${esc(_t('shared_b'))}</i>` : ''].join('');
}
function xActs(p) {
  const share = `<button class="btn-glass" data-pshare="${esc(p.id)}">${ic('share', 'sm')}${_t('share')}</button>`;
  const send = p.owned ? `<button class="btn-glass" data-send="${p.orderId}">${ic('send', 'sm')}${_t('send_bot')}</button>` : '';
  if (p.owned && !stockBased(p)) return `<button class="btn-mint" data-dl="${p.orderId}">${ic('down', 'sm')}${_t('download')}</button>${send}${share}`;
  const buy = !isListed(p) || (p.owned && !p.repeatable) ? '' : p.soldOut ? `<button class="btn-ink" disabled>${_t('soldout_btn')}</button>`
    : `<button class="btn-ink tnum" data-buy="${esc(p.id)}">${_t(p.owned ? 'buy_again' : 'buy')} · ${sum(p.price_uzs)}</button>`;
  return `${buy}${send}${share}`;
}
function buyBarX(p) {
  const send = p.owned ? `<button class="btn-glass" data-send="${p.orderId}">${ic('send', 'sm')}${_t('send_bot')}</button>` : '';
  if (p.owned && !stockBased(p)) return `${send}<button class="btn-mint" data-dl="${p.orderId}">${ic('down', 'sm')}${_t('download')}</button>`;
  if ((p.owned && !p.repeatable) || !isListed(p)) return send;
  const buy = p.soldOut ? `<button class="btn-ink" disabled><span class="col">${_t('soldout_btn')}<small>${_t('soldout_s')}</small></span></button>`
    : `<button class="btn-ink" data-buy="${esc(p.id)}"><span class="col tnum">${_t(p.owned ? 'buy_again' : 'buy')} · ${sum(p.price_uzs)}${priceSub(p) ? `<small>${priceSub(p)}</small>` : ''}</span></button>`;
  return `${send}${buy}`;
}
const xDyn = (p) => `<div class="acts" id="xacts">${xActs(p)}</div>${outOfStock(p) ? `<p class="xsold" role="status">${esc(_t('soldout_page'))}</p>` : hiddenNote(p)}`;
function pageHtmlX(p) {
  const sec = secOf(p);
  const ar = clampAr(p.aspect);
  const hero = p.video
    ? `<div class="pwrap ${ar < 1 ? 'vert' : ''}" id="pwrap"><div class="player vp" id="pbox" style="--ar:${ar}">${playerHtml(p)}</div></div>`
    : `<div class="xhero" style="${xGrad(p)}">${p.poster ? `<img src="${esc(p.poster)}" alt="" decoding="async">` : genCover(p)}${outOfStock(p) ? `<span class="xc-rib">${esc(_t('soldout'))}</span>` : ''}</div>`;
  const desc = [p.description, ...(p.features?.length ? ['', ...p.features.map((f) => '✓ ' + f)] : [])].filter((x) => x !== undefined).join('\n').trim();
  const rel = inSec(sec).filter((x) => x.id !== p.id).sort((a, b) => (b.category === p.category) - (a.category === p.category)).slice(0, 6);
  const meta = [esc(viewsTxt(p)), esc(catL(p.category)), p.version && sec !== 'ai' ? `v${esc(p.version)}` : '', !stockBased(p) && p.size ? mb(p.size) : '', p.owned ? `<b>${_t('yours_b')}</b>` : ''].filter(Boolean).join(' · ');
  return `<div class="watch xpage">
    ${hero}
    <div class="pad">
      <div><h1>${esc(p.name)}</h1><p class="meta-l tnum">${meta}</p><div class="fm lg" id="xchips">${xChips(p)}</div>
        ${p.tagline ? `<p class="tagline" style="margin-top:6px">${esc(p.tagline)}</p>` : ''}</div>
      <div id="xdyn">${xDyn(p)}</div>
      <div id="itemsHost">${itemsHtml(p)}</div>
      <div class="chan">${avatar(p)}<div><b>Plugin Market</b><span>${esc(_t('sec_in', inSec(sec).length, _t('sec_' + sec)))}</span></div></div>
      ${desc ? `<div class="dbox" data-dbox><p>${esc(desc)}</p><div class="more">${_t('more')}</div></div>` : ''}
      ${rel.length ? `<div class="rel"><h4>${esc(_t('next_' + sec))}</h4>${rel.map((r) => `<div class="rel-i" data-open="${esc(r.id)}"><div class="rel-cv" style="${xGrad(r)}">${r.poster ? `<img src="${esc(r.poster)}" alt="" loading="lazy" decoding="async">` : genCover(r)}${r.soldOut && !r.owned ? `<span class="xc-rib sm">${esc(_t('soldout'))}</span>` : ''}</div><div class="yt-txt"><h3>${esc(r.name)}</h3><p>${esc(r.duration || catL(r.category))}</p><p class="pr tnum">${r.owned ? _t('owned_check') : r.soldOut ? esc(_t('soldout')) : sum(r.price_uzs)}</p></div></div>`).join('')}</div>` : ''}
    </div></div>`;
}

// ---- purchased accounts / links / keys: shown only on demand, never preloaded, hidden again after a minute ----
const purchasesOf = (p) => (!stockBased(p) ? [] : p.repeatable ? (p.purchases || []) : p.owned && p.orderId ? [{ orderId: p.orderId, ts: 0 }] : []);
function itemsHtml(p) {
  const list = purchasesOf(p); if (!list.length) return '';
  return `<section class="items" id="items" aria-label="${esc(_t('my_items'))}"><div class="items-h"><span class="items-i">${ic('key', 'sm')}</span><h4>${esc(_t('my_items'))}</h4><span class="tag tnum">${list.length}</span></div>
    ${list.map((o) => `<article class="card glass it" data-it="${o.orderId}"><div class="it-top"><span class="it-ic">${ic(DL_ICON[p.delivery] || 'key')}</span>
      <div class="it-t"><b>${esc(_t('purchase_n', o.orderId))}</b><small>${o.ts ? esc(histDate(o.ts)) : esc(_t(DL_KEY[p.delivery] || 'dl_text'))}</small></div>
      <button class="it-send" data-send="${o.orderId}" aria-label="${esc(_t('send_bot'))}" title="${esc(_t('send_bot'))}">${ic('send', 'sm')}</button>
      <button class="btn-ink btn-sm it-show" data-reveal="${o.orderId}">${ic('eye', 'sm')}<span>${esc(_t('show_item'))}</span></button></div>
      <div class="it-body" hidden></div></article>`).join('')}</section>`;
}
const reveals = new Map();   // orderId -> { d: the /api/item answer, until, tick }; the only place the secrets live (never in an attribute or the state)
const REVEAL_MS = 60000, MASK = '•'.repeat(10);
const FIELD_ORDER = { account: ['login', 'password', 'note'], link: ['link', 'note'], text: ['text', 'note'] };
const itemCardEl = (orderId) => document.querySelector(`.it[data-it="${orderId}"]`);
function hideItem(orderId) {
  const r = reveals.get(orderId); if (r) { clearInterval(r.tick); reveals.delete(orderId); }
  const card = itemCardEl(orderId); if (!card) return;
  const body = card.querySelector('.it-body'); body.textContent = ''; body.hidden = true;   // wipe the values from the DOM
  card.classList.remove('open');
  const b = card.querySelector('.it-show'); if (b) b.innerHTML = `${ic('eye', 'sm')}<span>${esc(_t('show_item'))}</span>`;
}
function hideAllReveals() { for (const id of [...reveals.keys()]) hideItem(id); }
function fieldRow(orderId, k, v) {
  const val = k === 'password' ? `<code class="pw" data-pwv>${MASK}</code>` : `<code class="${k === 'text' || k === 'note' ? 'blk' : ''}">${esc(v)}</code>`;
  const extra = k === 'password' ? `<button class="it-b" data-pwt="${orderId}" aria-label="${esc(_t('show_pw'))}">${ic('eye', 'sm')}</button>`
    : k === 'link' && /^https?:\/\//i.test(v) ? `<button class="it-b" data-olink="${orderId}" aria-label="${esc(_t('open_link'))}">${ic('open', 'sm')}</button>` : '';
  return `<div class="it-f"><span class="it-l">${esc(_t('f_' + k))}</span><div class="it-v">${val}${extra}<button class="it-b" data-copyf="${orderId}:${k}" aria-label="${esc(_t('copy'))}">${ic('copy', 'sm')}</button></div></div>`;
}
function showItem(orderId, d) {
  const card = itemCardEl(orderId); if (!card) return;
  const f = d.fields || {};
  const rows = (FIELD_ORDER[d.kind] || ['text', 'note']).filter((k) => f[k]).map((k) => fieldRow(orderId, k, f[k])).join('');
  const body = card.querySelector('.it-body');
  body.innerHTML = `${rows}${d.instructions ? `<div class="it-f"><span class="it-l">${esc(_t('item_instr'))}</span><blockquote class="it-ins">${esc(d.instructions)}</blockquote></div>` : ''}
    <div class="it-foot"><span class="it-timer tnum" data-timer></span><button class="btn-glass btn-sm" data-unreveal="${orderId}">${ic('eye-off', 'sm')}${esc(_t('hide_item'))}</button></div>
    <p class="it-warn">${esc(_t('item_warn'))}</p>`;
  body.hidden = false; card.classList.add('open');
  const b = card.querySelector('.it-show'); if (b) b.innerHTML = `${ic('eye-off', 'sm')}<span>${esc(_t('hide_item'))}</span>`;
  const r = { d: { kind: d.kind, fields: f }, until: Date.now() + REVEAL_MS, tick: 0 };
  reveals.set(orderId, r);
  const paint = () => {
    const left = Math.max(0, Math.ceil((r.until - Date.now()) / 1000));
    const t = card.querySelector('[data-timer]'); if (t) t.textContent = _t('item_hide_in', left);
    if (left <= 0) { hideItem(orderId); toast(_t('item_hidden')); }
  };
  r.tick = setInterval(paint, 1000); paint();
}
async function toggleItem(orderId, btn) {
  if (reveals.has(orderId)) return hideItem(orderId);
  if (btn.disabled) return;
  btn.disabled = true;
  const card = itemCardEl(orderId);
  try {
    const d = await api('/api/item', { orderId });
    if (!card?.isConnected) return;
    track('item_view', state.open?.id || '');
    showItem(orderId, d);
  } catch (e) {
    if (!card?.isConnected) return;
    if (e.code === 'unreadable') {
      const body = card.querySelector('.it-body');
      body.innerHTML = `<p class="it-err" role="alert">${ic('lock', 'sm')}<span>${esc(_t('item_unreadable'))}</span></p>`; body.hidden = false; card.classList.add('open');
    } else toast(e.message, true);
  } finally { btn.disabled = false; }
}
// copy that also works in WebViews without the async clipboard API
async function copyText(v) {
  try { await navigator.clipboard.writeText(v); return true; } catch { /* fall back */ }
  try {
    const ta = document.createElement('textarea'); ta.value = v; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, v.length);
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}
async function copyField(orderId, k, btn) {
  const v = reveals.get(orderId)?.d.fields?.[k]; if (!v) return;
  const ok = await copyText(v);
  track('item_copy', `${k}:${state.open?.id || ''}`);
  if (ok) { toast(_t('ok_copied')); if (btn) { const keep = btn.innerHTML; btn.innerHTML = ic('check', 'sm'); btn.classList.add('done'); setTimeout(() => { if (btn.isConnected) { btn.innerHTML = keep; btn.classList.remove('done'); } }, 1200); } }
  else toast(_t('copy_fail'), true);
  tg?.HapticFeedback?.notificationOccurred(ok ? 'success' : 'error');
}
function togglePw(orderId, btn) {
  const code = btn.closest('.it-f')?.querySelector('[data-pwv]'); const pw = reveals.get(orderId)?.d.fields?.password;
  if (!code || !pw) return;
  const shown = code.dataset.shown === '1';
  code.textContent = shown ? MASK : pw; code.dataset.shown = shown ? '' : '1';
  btn.innerHTML = ic(shown ? 'eye' : 'eye-off', 'sm'); btn.setAttribute('aria-label', _t(shown ? 'show_pw' : 'hide_pw'));
}
// after a purchase: bring the customer to the new details (never auto-revealed)
function refreshOpenX(was, p) {
  if (secOf(p) === 'plugin') return;
  const chips = $('#xchips'), dyn = $('#xdyn');
  if (chips) chips.innerHTML = xChips(p);
  if (dyn) dyn.innerHTML = xDyn(p);
  if (was.orderId !== p.orderId || (was.purchases || []).length !== (p.purchases || []).length) { hideAllReveals(); const h = $('#itemsHost'); if (h) h.innerHTML = itemsHtml(p); }
}
function wireItems(p) {
  if (state.focusItems !== p.id) return;
  state.focusItems = null;
  const el = $('#items'); if (!el) return;
  setTimeout(() => { const sb = $('#sBody'); if (sb && el.isConnected) sb.scrollTo({ top: Math.max(0, sb.scrollTop + el.getBoundingClientRect().top - sb.getBoundingClientRect().top - 90), behavior: reduceMotion ? 'auto' : 'smooth' }); }, 350);
}
function openProduct(id) {
  const p = state.products.find((x) => x.id === id); if (!p) return;
  stopPreview(); hideAllReveals(); state.open = p; track('product', p.id);
  const rel = inSec('plugin').filter((x) => x.id !== p.id && (x.category === p.category || true)).sort((a, b) => (b.category === p.category) - (a.category === p.category)).slice(0, 6);
  const desc = [p.description, ...(p.features?.length ? ['', ...p.features.map((f) => '✓ ' + f)] : [])].filter((x) => x !== undefined).join('\n');
  const ar = clampAr(p.aspect);
  $('#sBody').innerHTML = secOf(p) !== 'plugin' ? pageHtmlX(p) : `<div class="watch">
    ${p.video ? `<div class="pwrap ${ar < 1 ? 'vert' : ''}" id="pwrap"><div class="player vp" id="pbox" style="--ar:${ar}">${playerHtml(p)}</div></div>` : `<div class="xhero" style="${xGrad(p)}">${genCover(p)}</div>`}
    <div class="pad">
      <div><h1>${esc(p.name)}</h1><p class="meta-l tnum">${esc(viewsTxt(p))} · ${esc(catL(p.category))} · v${esc(p.version)} · ${mb(p.size)}${p.owned ? ` · <b>${_t('yours_b')}</b>` : ''}</p>
        <div class="fm lg"><i class="k-${kindOf(p)}">${esc(_t('kind_' + kindOf(p)))}</i>${p.aspect ? `<i class="mono">${aspectText(p.aspect)}</i>` : ''}</div>
        <p class="tagline" style="margin-top:6px">${esc(p.tagline)}</p></div>
      <div class="acts">
        ${p.owned ? `<button class="btn-mint" data-dl="${p.orderId}">${ic('down', 'sm')}${_t('download')}</button><button class="btn-glass" data-send="${p.orderId}">${ic('send', 'sm')}${_t('send_bot')}</button>`
          : `<button class="btn-ink tnum" data-buy="${esc(p.id)}">${_t('buy')} · ${sum(p.price_uzs)}</button>`}
        <button class="btn-glass" data-pshare="${esc(p.id)}">${ic('share', 'sm')}${_t('share')}</button>
      </div>${hiddenNote(p)}
      <div class="chan">${avatar(p)}<div><b>Plugin Market</b><span>${_t('plugins_in', inSec('plugin').length, esc(catL(p.category)))}</span></div></div>
      <div class="dbox" data-dbox><p>${esc(desc)}</p><div class="more">${_t('more')}</div></div>
      <div class="rel"><h4>${_t('next_plugins')}</h4>${rel.map((r) => `<div class="rel-i" data-open="${esc(r.id)}">${thumb(r, { small: true })}<div class="yt-txt"><h3>${esc(r.name)}</h3><p>${esc(catL(r.category))} · ${esc(viewsTxt(r, true))}</p><p class="pr tnum">${r.owned ? _t('owned_check') : sum(r.price_uzs)}</p></div></div>`).join('')}</div>
    </div></div>`;
  buyBar(p);
  showAnimated($('#sheet')); document.body.classList.add('lock'); $('#sBody').scrollTop = 0;
  const v = $('#vid');
  if (v) wirePlayer(p, v);
  else { const sb = $('#sBody'); if (sb._shrink) { sb.removeEventListener('scroll', sb._shrink); sb._shrink = null; } }
  wireItems(p);
  // pages without a pinned player: the round back button steps aside while the page is scrolled down (it would cover the content)
  { const sbx = $('#sBody'), sh = $('#sheet'); if (sbx._xs) { sbx.removeEventListener('scroll', sbx._xs); sbx._xs = null; } sh.classList.remove('fab-hide');
    if (!v) { let last = 0; sbx._xs = () => { const y = sbx.scrollTop; sh.classList.toggle('fab-hide', y > 120 && y > last); last = y; }; sbx.addEventListener('scroll', sbx._xs, { passive: true }); } }
  tg?.BackButton?.show(); tg?.HapticFeedback?.impactOccurred('light');
}
function wirePlayer(p, v) {
  initPlayer($('#pbox'));
  v.addEventListener('playing', () => track('play', p.id), { once: true });
  // the player scrolls with the page like any content; once a PLAYING video has left the screen it keeps playing in a small floating
  // window in the top corner (tap = back to it, ✕ = pause). The wrapper keeps its height meanwhile, so nothing below jumps.
  const sb = $('#sBody'); const wrap = $('#pwrap'); const box = $('#pbox');
  if (sb._shrink) sb.removeEventListener('scroll', sb._shrink);
  let raf = 0; let dismissed = false;
  const setFloat = (on) => {
    if (on === wrap.classList.contains('float')) return;
    if (on) { wrap.style.height = `${wrap.offsetHeight}px`; wrap.classList.add('float'); }
    else { wrap.classList.remove('float'); wrap.style.height = ''; }
  };
  sb._shrink = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const out = sb.scrollTop > (wrap.classList.contains('float') ? parseFloat(wrap.style.height) || wrap.offsetHeight : wrap.offsetHeight) - 48;
      if (!out) dismissed = false;
      setFloat(out && !dismissed && !v.paused && !document.body.classList.contains('pfs'));
    });
  };
  sb.addEventListener('scroll', sb._shrink, { passive: true });
  v.addEventListener('pause', () => { if (wrap.classList.contains('float')) setFloat(false); });
  v.addEventListener('play', () => sb._shrink());
  box.querySelector('.vp-mini-tap')?.addEventListener('click', (e) => { e.stopPropagation(); sb.scrollTo({ top: 0, behavior: 'smooth' }); });
  box.querySelector('.vp-mini-x')?.addEventListener('click', (e) => { e.stopPropagation(); dismissed = true; v.pause(); setFloat(false); });
  // the file itself is the source of truth for its shape: correct the layout once its size is known
  v.addEventListener('loadedmetadata', () => { if (v.videoWidth && v.videoHeight) { const a = clampAr(v.videoWidth / v.videoHeight); $('#pbox').style.setProperty('--ar', a); $('#pwrap').classList.toggle('vert', a < 1); } });
}
function closeSheetQuick() { hideAllReveals(); document.body.classList.remove('pfs'); const s = $('#sheet'); s.hidden = true; s.classList.remove('closing'); state.open = null; document.body.classList.remove('lock'); }
function closeSheet() {
  if (document.body.classList.contains('pfs') && state.exitPfs) { state.exitPfs(); return; }   // first back = leave full screen
  if ($('#sheet').hidden || $('#sheet').classList.contains('closing')) return;
  hideAllReveals();
  const v = $('#vid'); if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
  if (document.fullscreenElement) document.exitFullscreen?.();
  hideAnimated($('#sheet')); document.body.classList.remove('lock'); state.open = null; closePay(); tg?.BackButton?.hide(); schedAutoplay(600);
  track('view', placeNow());
  if (state.stale && state.loaded && !secRun) { state.stale = false; render(true); }   // the data changed while the page was open (a purchase, new stock): the list behind it catches up
}

// ---------- payment ----------
// one payment option: icon tile, title + one line, amount and a "go" arrow; the recommended one carries a badge
function payOpt({ kind, pay, topup, icon, title, sub, amount, rec = false, off = false, id }) {
  const act = pay ? `data-pay="${pay}" data-id="${esc(id)}"` : `data-topup="${topup}"`;
  return `<button class="po po-${kind}${rec ? ' rec' : ''}${off ? ' off' : ''}" ${act}>
    ${rec ? `<span class="po-badge">${ic('check', 'sm')}${_t('pay_rec')}</span>` : ''}
    <span class="po-ic">${icon}</span>
    <span class="po-t"><b>${title}</b><small>${sub}</small></span>
    <span class="po-r">${off ? `<span class="po-top">${ic('plus', 'sm')}${_t('pay_topup_short')}</span>` : `<span class="po-amt tnum">${amount}</span><span class="po-go">${ic('left')}</span>`}</span>
  </button>`;
}
function openPay(p) {
  if (!isListed(p)) return;
  if (p.soldOut) { toast(_t('soldout_msg'), true); return; }
  track('buy', p.id);
  const pm = state.payments || {};
  const canBal = state.me.balance >= p.price_uzs;
  const canWal = (state.me.stars || 0) >= p.price_stars;
  const lack = p.price_stars - (state.me.stars || 0);
  // so'm first: Click, so'm balance, card; then Telegram Stars and the Stars wallet - only what the admin switched on
  const som = [
    pm.click && { kind: 'click', pay: 'click', icon: '<i class="click-dot"></i>', title: _t('pay_click'), sub: _t('pay_click_s'), amount: sum(p.price_uzs) },
    pm.balance && canBal && { kind: 'bal', pay: 'balance', icon: ic('wallet'), title: _t('pay_bal'), sub: _t('pay_bal_s', fmt(state.me.balance)), amount: sum(p.price_uzs) },
    pm.card && { kind: 'card', pay: 'card', icon: ic('card'), title: _t('pay_card'), sub: _t('pay_card_s'), amount: sum(p.price_uzs) },
  ].filter(Boolean);
  const stars = [
    pm.wallet && canWal && { kind: 'wal', pay: 'wallet', icon: STAR, title: _t('pay_wal'), sub: _t('pay_wal_s', fmt(state.me.stars)), amount: `${STAR} ${fmt(p.price_stars)}` },
    pm.stars && { kind: 'stars', pay: 'stars', icon: STAR, title: _t('pay_stars'), sub: paidMsg(p, 'pay_stars_s'), amount: `${STAR} ${fmt(p.price_stars)}` },
    pm.wallet && !canWal && (state.me.stars || 0) > 0 && { kind: 'wal', topup: lack, off: true, icon: STAR, title: _t('pay_wal'), sub: _t('pay_wal_off', fmt(p.price_stars), fmt(state.me.stars || 0), fmt(lack)) },
  ].filter(Boolean);
  // the first option that pays at once is the recommended one (so'm before Stars)
  const first = [...som, ...stars].find((o) => !o.off);
  if (first) first.rec = true;
  const group = (label, list) => (list.length ? `<div class="po-group"><span class="po-gl">${label}</span>${list.map((o) => payOpt({ ...o, id: p.id })).join('')}</div>` : '');
  $('#payCard').innerHTML = `<div class="po-head"><h3>${_t('pay_choose')}</h3>
      <div class="po-sum"><span class="po-name">${esc(p.name)}</span><b class="tnum">${sum(p.price_uzs)}</b></div></div>
    ${som.length || stars.length ? `${group(_t('pay_g_som'), som)}${group(_t('pay_g_stars'), stars)}<p class="po-hint">${ic('check', 'sm')}${_t('pay_hint')}</p>` : `<p class="note">${_t('pay_none')}</p>`}
    <button class="btn-glass btn-block" data-payclose>${_t('close')}</button>`;
  showAnimated($('#pay'));
}
async function refresh({ quiet = false } = {}) {
  const d = await api('/api/state' + (state.sig ? `?sig=${encodeURIComponent(state.sig)}` : ''));
  if (d.unchanged) return false;
  const prev = { loaded: state.loaded, balance: state.me.balance, stars: state.me.stars || 0, ids: new Set(state.products.map((p) => p.id)), owned: new Set(owned().map((p) => p.id)), orders: new Map(state.products.map((p) => [p.id, p.orderId])) };
  if (d.me?.lang && !state.langBusy && d.me.lang !== LANG && LANGS.includes(d.me.lang)) applyLang(d.me.lang);   // changed in the bot chat
  const ttsWas = ttsOn();
  Object.assign(state, { gate: d.gate || null, history: d.history || [], topup: d.topup, products: d.products, payments: d.payments, bot: d.bot, me: d.me, user: d.user, tts: d.tts || { on: false }, loaded: true, sig: d.sig });
  if (ttsWas !== ttsOn()) T.loaded = false;   // switched on / off in the admin panel: voices and prices are read again
  rankProducts();
  if (state.cat !== 'Hammasi' && !cats().includes(state.cat)) state.cat = 'Hammasi';
  if (quiet && prev.loaded) notifyChanges(prev);
  if (state.open) {
    renderHeader(); state.stale = true; const was = state.open; state.open = state.products.find((x) => x.id === state.open.id) || null;
    if (state.open) { buyBar(state.open); refreshOpenX(was, state.open); }
    return true;
  }
  if (d.gate) gateShow(d.gate); else if ($('#gateM')) gateHide();
  if (d.me && d.me.lang_chosen === false) showLangGate();
  else if (!d.gate && d.me?.refJoin && !$('#refJ')) refJoinShow();
  if (!state.rendered) { render(); return true; }
  renderHeader();
  if (state.tab === 'catalog') { if (pv || secRun) state.dirty = true; else renderList(true); }
  else if (state.tab === 'voice' && ttsWas === ttsOn()) ttsLive();   // never rebuild the composer under the customer's fingers (text, caret, playing audio)
  else render(quiet);
  prefetchOthers();
  return true;
}
// things that changed while the customer was looking at the app: tell them
function notifyChanges(prev) {
  const diff = state.me.balance - prev.balance;
  const sd = (state.me.stars || 0) - (prev.stars || 0);
  if (sd > 0) toast(_t('n_stars', fmt(sd)));
  else if (diff > 0) toast(_t('n_bal', fmt(diff)));
  else {
    const added = state.products.filter((p) => !prev.ids.has(p.id) && isListed(p));
    const got = state.products.filter((p) => p.owned && (!prev.owned.has(p.id) || (p.repeatable && prev.orders.get(p.id) !== p.orderId)));
    if (got.length) toast(_t('n_got', got[0].name));
    else if (added.length) toast(_t(added.every((p) => secOf(p) === 'plugin') ? 'n_new' : 'n_new_item', added.map((p) => p.name).slice(0, 2).join(', '), added.length > 2));
  }
}
// background refresh every 5 s while the app is visible (a tiny "unchanged" answer when nothing happened)
let pollBusy = false;
function startPolling() {
  setInterval(async () => {
    if (document.hidden || pollBusy || !state.loaded) return;
    pollBusy = true;
    try {
      await refresh({ quiet: true });
      if (state.dirty && !pv && !secRun && !state.open && state.tab === 'catalog') { state.dirty = false; renderList(true); }
    } catch { /* offline: try again on the next tick */ }
    pollBusy = false;
  }, 5000);
}
async function waitOwned(id, prevOrder = null) {
  for (let i = 0; i < 25; i++) {
    await refresh().catch(() => {});
    const q = state.products.find((p) => p.id === id);
    if (q?.owned && q.orderId !== prevOrder) { state.msec = secOf(q); if (stockBased(q)) state.focusItems = id; if (state.open) openProduct(id); return true; }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return false;
}
// the product ran out between opening the sheet and paying: say so, refresh the page (the buy button turns into "Tugagan")
function payFail(e, btn) {
  btn.disabled = false;
  if (e.code === 'soldout') { closePay(); toast(e.message || _t('soldout_msg'), true); tg?.HapticFeedback?.notificationOccurred('error'); refresh().catch(() => {}); return; }
  // a double tap: the first tap already bought it - show that purchase instead of an error
  if (e.code === 'duplicate') { closePay(); toast(e.message); refresh().catch(() => {}); return; }
  toast(e.message, true);
}
const paidMsg = (p, k) => _t(stockBased(p) ? k + '_i' : k);
async function payStars(p, btn) {
  track('pay_opt', 'stars');
  btn.disabled = true;
  const prevOrder = p.orderId;
  try {
    const { link } = await api('/api/buy/stars', { id: p.id });
    if (!tg?.openInvoice) { window.open(link, '_blank'); btn.disabled = false; return; }
    tg.openInvoice(link, async (status) => {
      btn.disabled = false;
      if (status === 'paid') {
        closePay(); toast(paidMsg(p, 'paid_wait'));
        if (!(await waitOwned(p.id, prevOrder))) toast(paidMsg(p, 'paid_late'));
      } else if (status === 'failed') toast(_t('pay_failed'), true);
    });
  } catch (e) { payFail(e, btn); }
}
async function payBalance(p, btn) {
  track('pay_opt', 'balance');
  btn.disabled = true;
  const prevOrder = p.orderId;
  try { await api('/api/buy/balance', { id: p.id }); closePay(); toast(paidMsg(p, 'paid_bal')); await waitOwned(p.id, prevOrder); }
  catch (e) { payFail(e, btn); }
}
async function payWallet(p, btn) {
  track('pay_opt', 'wallet');
  btn.disabled = true;
  const prevOrder = p.orderId;
  try { await api('/api/buy/wallet', { id: p.id }); closePay(); toast(paidMsg(p, 'paid_wal')); await waitOwned(p.id, prevOrder); }
  catch (e) { payFail(e, btn); }
}
// ---- Stars wallet top-up ----
function openTopup(prefill = 0) {
  track('topup_open', prefill ? 'short' : 'menu');
  const t = state.topup || { min: 10, max: 25000, presets: [50, 100, 250, 500, 1000] };
  $('#payCard').innerHTML = `<h3>${STAR} ${_t('tp_title')}</h3>
    <div class="tp-bal"><span>${_t('tp_now')}</span><b class="tnum">${STAR} ${fmt(state.me.stars || 0)}</b></div>
    <div class="tp-grid">${t.presets.map((n) => `<button class="tp-b" data-tp="${n}"><b class="tnum">${STAR} ${fmt(n)}</b></button>`).join('')}</div>
    <form class="tp-custom" id="tpForm"><input id="tpIn" type="number" inputmode="numeric" min="${t.min}" max="${t.max}" step="1" placeholder="${esc(_t('tp_other', t.min, fmt(t.max)))}" aria-label="${esc(_t('tp_aria'))}" ${prefill >= t.min ? `value="${Math.min(prefill, t.max)}"` : ''}><button class="btn-ink" type="submit">${_t('tp_pay')}</button></form>
    <p class="tp-err" id="tpErr" role="alert" hidden></p>
    <p class="note">${_t('tp_note')}</p>
    <button class="btn-glass btn-block" data-payclose>${_t('close')}</button>`;
  showAnimated($('#pay'));
}
async function payTopup(n, btn) {
  const t = state.topup || { min: 10, max: 25000 };
  const fail = (msg) => { const e = $('#tpErr'); if (e) { e.textContent = '⚠️ ' + msg; e.hidden = false; } toast(msg, true); if (btn) btn.disabled = false; };
  const e0 = $('#tpErr'); if (e0) e0.hidden = true;
  if (!Number.isInteger(n) || n < t.min || n > t.max) return fail(_t('tp_range', t.min, fmt(t.max)));
  if (btn) btn.disabled = true;
  track('topup_pay', n);
  let link;
  try { ({ link } = await api('/api/topup/stars', { amount: n })); }
  catch (e) { return fail(e.message || _t('tp_fail_inv')); }
  if (!tg?.openInvoice) { window.open(link, '_blank'); if (btn) btn.disabled = false; return; }
  const before = state.me.stars || 0;
  try {
    tg.openInvoice(link, async (status) => {
      if (btn) btn.disabled = false;
      if (status === 'paid') {
        closePay(); toast(_t('tp_paid'));
        for (let i = 0; i < 20; i++) { await refresh().catch(() => {}); if ((state.me.stars || 0) > before) return; await new Promise((r) => setTimeout(r, 1000)); }
        toast(_t('tp_late'), true);
      } else if (status === 'failed') fail(_t('tp_failed'));
      else if (status === 'cancelled') fail(_t('tp_cancel'));
    });
  } catch (e) { fail(_t('tp_open_fail', e.message || e, n)); }
}
// Click: the order is created here, my.click.uz opens outside; CLICK confirms to our server and the product arrives (bot chat + Xaridlarim)
async function payClick(p, btn) {
  track('pay_opt', 'click');
  btn.disabled = true;
  let r;
  try { r = await api('/api/buy/click', { id: p.id }); } catch (e) { return payFail(e, btn); }
  const open = () => { if (tg?.openLink) tg.openLink(r.url); else window.open(r.url, '_blank'); };
  open();
  $('#payCard').innerHTML = `<h3><i class="click-dot"></i>${_t('click_open_t')}</h3>
    <div class="panel glass"><p>${_t('click_open_p', fmt(r.amount), esc(r.publicId))}</p></div>
    <p class="note click-wait"><span class="spin-dot"></span>${_t('click_wait')}</p>
    <button class="btn-ink btn-block" data-clickre>${_t('click_again')}</button>
    <button class="btn-glass btn-block" data-payclose>${_t('close')}</button>`;
  $('#payCard').querySelector('[data-clickre]').addEventListener('click', open);
  const prev = state.products.find((q) => q.id === p.id)?.orderId || null;
  // the customer pays in another window: look for the purchase for a few minutes (the 5 s background refresh keeps going after that)
  for (let i = 0; i < 6; i++) {
    if (await waitOwned(p.id, prev)) { closePay(); toast(_t('click_paid')); return; }
    if ($('#pay').hidden) return;
  }
}
async function payCard(p, btn) {
  track('pay_opt', 'card');
  btn.disabled = true;
  try {
    const r = await api('/api/buy/card', { id: p.id });
    $('#payCard').innerHTML = `<h3>${_t('card_done')}</h3>
      <div class="panel glass"><p>${_t('card_info', fmt(r.amount))}</p></div>
      <p class="note">${_t('card_ttl')}</p>
      <button class="btn-ink btn-block" data-tobot>${_t('to_bot')}</button>`;
  } catch (e) { payFail(e, btn); }
}
async function download(orderId) {
  try { const { url } = await api('/api/download', { orderId }); if (tg?.openLink) tg.openLink(url); else window.open(url, '_blank'); }
  catch (e) { toast(e.message, true); }
}

// ---------- events ----------
document.addEventListener('submit', (e) => { if (e.target.id === 'promoForm') { e.preventDefault(); redeemPromo(e.target); return; } if (e.target.id === 'tpForm') { e.preventDefault(); payTopup(Number($('#tpIn').value), e.target.querySelector('button')); } });
document.addEventListener('click', async (e) => {
  const t = e.target; let x;
  // "Ovoz" tab (the sample button sits inside a voice card: it is checked first, so it plays instead of selecting)
  if ((x = t.closest('[data-apk]'))) { e.preventDefault(); apToggle(x.dataset.apk, x.dataset.src); return; }
  if ((x = t.closest('[data-apseek]'))) { const b = x.getBoundingClientRect(); apSeek(x.dataset.apseek, x.dataset.src, (e.clientX - b.left) / (b.width || 1)); return; }
  if ((x = t.closest('[data-cue]'))) { const inSheet = !!x.closest('#cueM'); cueInsert(x.dataset.cue, x); if (inSheet) cueClose(); return; }
  if ((x = t.closest('[data-cuepick]'))) { cueOpen(x.dataset.cuepick === 'help'); return; }
  if ((x = t.closest('[data-cuetab]'))) { if (Number(x.dataset.cuetab) !== CUE.tab) { cueTab(x.dataset.cuetab); tg?.HapticFeedback?.selectionChanged(); } return; }
  if (t.closest('[data-cueclose]') || t.id === 'cueM') { cueClose(); return; }   // the X or the dimmed backdrop
  if ((x = t.closest('[data-tvlang]'))) { ttsVLang(x.dataset.tvlang); return; }
  if ((x = t.closest('[data-tvoice]'))) { ttsVoice(x.dataset.tvoice); return; }
  if ((x = t.closest('[data-tspeed]'))) { ttsSpeed(Number(x.dataset.tspeed)); return; }
  if ((x = t.closest('[data-tformat]'))) { ttsFormat(x.dataset.tformat); return; }
  if (t.closest('[data-ttsgo]')) { ttsGenerate(); return; }
  if ((x = t.closest('[data-ttsdl]'))) { ttsDownload(Number(x.dataset.ttsdl)); return; }
  if ((x = t.closest('[data-thmore]'))) {   // open / close the older voices in place (no repaint: a playing voice keeps playing)
    T.histAll = !T.histAll; const list = x.closest('.tts-hist')?.querySelector('.th-list'); if (list) list.classList.toggle('all', T.histAll);
    x.setAttribute('aria-expanded', String(T.histAll)); x.firstChild.textContent = T.histAll ? _t('tts_hist_less') : _t('tts_hist_more', (T.history || []).length - HIST_SHOW);
    if (!T.histAll) x.closest('.tts-hist')?.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
    tg?.HapticFeedback?.selectionChanged(); return;
  }
  if ((x = t.closest('[data-thtext]'))) { x.closest('.th-i')?.classList.toggle('open'); return; }
  if (t.closest('[data-ttsclear]')) { const ta = $('#ttsText'); if (ta) { ta.value = ''; ttsInput(ta); ta.focus(); } return; }
  if (t.closest('[data-ttsretry]')) { T.err = ''; render(true); return; }
  if ((x = t.closest('[data-pay]'))) {
    const p = state.products.find((q) => q.id === x.dataset.id); if (!p) return;
    return ({ stars: payStars, wallet: payWallet, balance: payBalance, card: payCard, click: payClick }[x.dataset.pay])(p, x);
  }
  if ((x = t.closest('[data-sec]'))) { if (x.dataset.sec === state.sec) window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' }); else switchSection(x.dataset.sec); return; }
  if ((x = t.closest('[data-gosec]'))) { switchSection(x.dataset.gosec); return; }
  if ((x = t.closest('[data-msec]'))) { switchMine(x.dataset.msec); return; }
  if ((x = t.closest('[data-shopsec]'))) {   // empty purchases tab -> the catalog on that section (the robot plays there if it is another section)
    const to = x.dataset.shopsec; setTab('catalog');
    if (to !== state.sec) setTimeout(() => switchSection(to), reduceMotion ? 0 : 160);
    return;
  }
  if ((x = t.closest('[data-reveal]'))) { toggleItem(Number(x.dataset.reveal), x); return; }
  if ((x = t.closest('[data-unreveal]'))) { hideItem(Number(x.dataset.unreveal)); return; }
  if ((x = t.closest('[data-copyf]'))) { const [o, k] = x.dataset.copyf.split(':'); copyField(Number(o), k, x); return; }
  if ((x = t.closest('[data-pwt]'))) { togglePw(Number(x.dataset.pwt), x); return; }
  if ((x = t.closest('[data-olink]'))) { const u = reveals.get(Number(x.dataset.olink))?.d.fields?.link; if (u && /^https?:\/\//i.test(u)) { if (tg?.openLink) tg.openLink(u); else window.open(u, '_blank', 'noopener'); } return; }
  if ((x = t.closest('[data-lang]'))) { chooseLang(x.dataset.lang); return; }
  if ((x = t.closest('[data-gatech]'))) { const c = gateS?.channels?.[Number(x.dataset.gatech)]; if (c) { track('gate_open'); if (tg?.openTelegramLink && /^https:\/\/t\.me\//i.test(c.url)) tg.openTelegramLink(c.url); else if (tg?.openLink) tg.openLink(c.url); else window.open(c.url, '_blank', 'noopener'); } return; }
  if (t.closest('[data-gatecheck]')) { gateCheck(); return; }
  if ((x = t.closest('[data-refch]'))) { refJoinOpen(Number(x.dataset.refch)); return; }
  if (t.closest('[data-refcheck]')) { refJoinCheck(); return; }
  if (t.closest('[data-reflater]')) { try { sessionStorage.setItem('refLater', '1'); } catch {} track('ref_later'); refJoinClose(); return; }
  if (t.closest('[data-mcpgo]')) { track('mcp_promo'); state.ptab = 'ai'; setTab('profile'); return; }   // the voice tab's MCP card -> Profile -> 🤖 AI
  if (t.closest('[data-mcpkey]')) { mcpKey(false); return; }
  if (t.closest('[data-mcpdel]')) { mcpKey(true); return; }
  if ((x = t.closest('[data-mcpcopy]'))) { const ok = await copyText(x.dataset.mcpcopy === 'cmd' ? mcpCmd() : MC.url); toast(_t(ok ? 'ok_copied' : 'copy_fail'), !ok); return; }
  if ((x = t.closest('[data-ptab]'))) {
    if (x.dataset.ptab === state.ptab) return;
    state.ptab = x.dataset.ptab; track('view', placeNow());
    render(true); const pb = $('#pbody'); if (pb) restart(pb, 'page-in'); return;
  }
  if (t.closest('[data-histall]')) { track('hist_all'); state.histAll = !state.histAll; render(true); return; }
  if ((x = t.closest('[data-topup]'))) { openTopup(Number(x.dataset.topup) || 0); return; }
  if ((x = t.closest('[data-tp]'))) { payTopup(Number(x.dataset.tp), x); return; }
  if (t.closest('[data-payclose]') || t.id === 'pay') { closePay(); return; }
  if (t.closest('[data-tobot]')) { if (tg) tg.close(); else if (state.bot) window.open(`https://t.me/${state.bot}`, '_blank', 'noopener'); return; }
  if (t.closest('[data-wlstart]')) { webLoginStart(); return; }
  if (t.closest('[data-wlagain]')) { webLoginStart(); return; }
  if (t.closest('[data-weblogout]')) { webLogout(); return; }
  if ((x = t.closest('[data-buy]'))) { const p = state.products.find((q) => q.id === x.dataset.buy); if (p) openPay(p); return; }
  if ((x = t.closest('[data-dl]'))) { track('dl', state.open?.id || ''); download(Number(x.dataset.dl)); return; }
  if ((x = t.closest('[data-send]'))) {
    track('send_bot', state.open?.id || '');
    x.disabled = true;
    try { await api('/api/send', { orderId: Number(x.dataset.send) }); toast(_t(state.open && stockBased(state.open) ? 'sent_chat_i' : 'sent_chat')); } catch (err) { toast(err.message, true); }
    x.disabled = false; return;
  }
  if ((x = t.closest('[data-pshare]'))) {
    track('share', `product:${x.dataset.pshare}`);
    const link = state.bot ? `https://t.me/${state.bot}?start=p_${x.dataset.pshare}` : (state.me.referral?.link || '');
    const p = state.products.find((q) => q.id === x.dataset.pshare);
    const u = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(_t('share_plugin', p?.name || _t('plugin_word')))}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(u); else window.open(u, '_blank'); return;
  }
  if ((x = t.closest('[data-dbox]'))) { x.classList.toggle('open'); const m = x.querySelector('.more'); m.textContent = x.classList.contains('open') ? _t('less') : _t('more'); return; }
  if ((x = t.closest('[data-copyid]'))) { track('id_copy'); try { await navigator.clipboard.writeText(x.dataset.copyid); toast(_t('id_copied')); } catch { toast(`ID: ${x.dataset.copyid}`); } return; }
  if ((x = t.closest('[data-faq]'))) {
    const it = x.closest('.faq'); const open = !it.classList.contains('open');
    if (open) track('faq', x.dataset.faq);
    $$('.faq.open').forEach((f) => { f.classList.remove('open'); f.querySelector('.faq-q').setAttribute('aria-expanded', 'false'); });
    if (open) { it.classList.add('open'); x.setAttribute('aria-expanded', 'true'); setTimeout(() => it.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' }), 260); }
    tg?.HapticFeedback?.selectionChanged(); return;
  }
  if ((x = t.closest('[data-cat]'))) { state.cat = x.dataset.cat; track('filter', state.cat); renderList(); return; }
  if ((x = t.closest('[data-tab]'))) { e.preventDefault(); setTab(x.dataset.tab); return; }
  if (t.closest('#back')) { closeSheet(); return; }
  if (t.closest('[data-copy]')) { track('ref_copy'); try { await navigator.clipboard.writeText(state.me.referral?.link || ''); toast(_t('ok_copied')); } catch { toast(state.me.referral?.link || ''); } return; }
  if (t.closest('[data-share]')) {
    track('share', 'ref');
    const u = `https://t.me/share/url?url=${encodeURIComponent(state.me.referral?.link || '')}&text=${encodeURIComponent(_t('share_text'))}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(u); else window.open(u, '_blank'); return;
  }
  if ((x = t.closest('[data-open]'))) { openProduct(x.dataset.open); }
});
document.addEventListener('load', (e) => { if (e.target.classList?.contains('ph')) e.target.classList.add('ld'); }, true);
// program / AI covers: a failed image (503, expired object, offline) is replaced by the generated gradient + icon + initial instead of a broken-image glyph
function coverFallback(img) {
  const host = img.closest('.xc-cv,.xhero,.rel-cv'); if (!host) return false;
  const id = img.closest('[data-open]')?.dataset.open || state.open?.id;
  const p = state.products.find((x) => x.id === id);
  if (!p || secOf(p) === 'plugin') return false;
  img.insertAdjacentHTML('afterend', genCover(p)); img.remove();
  return true;
}
document.addEventListener('error', (e) => {
  if (e.target.tagName === 'IMG' && coverFallback(e.target)) return;
  if (e.target.classList?.contains('ph')) e.target.classList.add('ld');
  if (e.target.closest?.('.me-av,.tv-av')) e.target.remove();   // profile photo / voice cover failed to load -> the initial letter stays
}, true);
// feed cards without a stored aspect take it from the poster once it has loaded
document.addEventListener('load', (e) => {
  const i = e.target;
  if (i.tagName !== 'IMG') return;
  const t = i.closest('.yt-thumb[data-known="0"]');
  if (t && i.naturalWidth && i.naturalHeight) { t.style.setProperty('--ar', clampAr(i.naturalWidth / i.naturalHeight)); t.dataset.known = '1'; }
}, true);
tg?.BackButton?.onClick(closeSheet);
tg?.BackButton?.onClick(() => cueClose());   // the cue picker first (closeSheet ignores a hidden product page)
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && CUE.el) { cueClose(); return; } if (e.key === 'Escape' && document.body.classList.contains('pfs')) state.exitPfs?.(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) hideAllReveals(); else if (state.loaded) refresh({ quiet: true }).catch(() => {}); });   // secrets are wiped as soon as the app goes to the background
addEventListener('pagehide', hideAllReveals);
document.addEventListener('input', (e) => { if (e.target.id === 'ttsText') ttsInput(e.target); });
document.addEventListener('keydown', (e) => { if (e.target.id === 'ttsText' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ttsGenerate(); } });   // Ctrl+Enter on a computer
document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('tv-s')) { e.preventDefault(); e.target.click(); } });   // the sample "button" is a span inside a button
document.addEventListener('visibilitychange', () => { if (document.hidden) apStop(); });

// ---------- boot ----------
(async () => {
  applyStatic();
  window.BotFX?.config?.({ header: '#secHost' });   // the robot curtain starts below the section tabs (they stay on top of it)
  render();
  try {
    try { await refresh(); }
    catch (e) { if (WEB && e.status === 401) { webLoginShow(); return; } throw e; }   // the website, not signed in yet
    if (WEB) webLoginHide();
    startPolling();
    const want = new URLSearchParams(location.search).get('p');
    track('open', want ? 'link' : 'menu'); track('view', placeNow());
    const wp = want && state.products.find((p) => p.id === want);
    if (wp && secOf(wp) !== state.sec) { state.sec = secOf(wp); state.cat = 'Hammasi'; render(); }   // a deep link opens normally; the catalog behind it shows the product's own section (the saved choice is kept)
    track('section', state.sec);
    if (want) openProduct(want);
    else {   // straight into the voices: bot "open in Mini App" buttons (?tts=1[&vl=uz]) or a shared link t.me/<bot>?startapp=tts_uz
      const tl = ttsLink();
      if (tl && ttsOn()) {
        setTab('voice');
        if (tl.lang) (T.loaded ? Promise.resolve() : T.loading || loadTts()).then(() => ttsVLang(tl.lang)).catch(() => {});
      }
    }
    prefetchOthers();
  } catch (e) {
    $('#main').innerHTML = `<div class="empty glass center-note">${ic('search-off')}<b>${_t('err')}</b><span>${esc(e.message)}</span></div>`;
  }
})();

// frame-time probe: if the first second of animations runs below ~28 fps, switch to lite mode (and remember it)
(() => {
  const root = document.documentElement;
  if (root.classList.contains('lite')) return;
  let last = 0, n = 0, slow = 0;
  const step = (t) => {
    if (document.hidden) { last = 0; return requestAnimationFrame(step); }
    if (last) { const d = t - last; if (d > 250) { last = t; return requestAnimationFrame(step); } n++; if (d > 36) slow++; }
    last = t;
    if (n < 60) return requestAnimationFrame(step);
    if (slow / n > 0.35) { root.classList.add('lite'); try { localStorage.setItem('lite', '1'); } catch {} }
  };
  setTimeout(() => requestAnimationFrame(step), 1200);
})();
