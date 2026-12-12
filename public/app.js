const tg = window.Telegram?.WebApp;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const mb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(n > 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const ic = (n, c = '') => `<svg class="ic ${c}"><use href="#i-${n}"/></svg>`;

const initData = tg?.initData || '';
const devUser = new URLSearchParams(location.search).get('dev');
const state = {
  products: [], payments: { stars: true, card: false, balance: true }, bot: null, loaded: false,
  me: { balance: 0, phone: null, phone_verified: false, referral: {} },
  tab: 'home', q: '', cat: 'Hammasi', open: null,
};

if (tg) {
  tg.ready(); tg.expand();
  try { tg.setHeaderColor('#FFE17C'); tg.setBackgroundColor('#FFE17C'); tg.setBottomBarColor?.('#FFE17C'); tg.disableVerticalSwipes?.(); } catch {}
}

async function api(path, body) {
  const headers = { 'x-tg-init': initData };
  if (devUser) headers['x-dev-user'] = devUser;
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Xatolik');
  return d;
}

let toastT;
function toast(msg, err = false) {
  const t = $('#toast');
  $('#toastT').textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3200);
  tg?.HapticFeedback?.notificationOccurred(err ? 'error' : 'success');
}

// ---------- derived data ----------
const owned = () => state.products.filter((p) => p.owned);
const cats = () => ['Hammasi', ...new Set(state.products.map((p) => p.category))];
function filtered() {
  const q = state.q.trim().toLowerCase();
  return state.products.filter((p) => (state.cat === 'Hammasi' || p.category === state.cat) && (!q || `${p.name} ${p.tagline} ${p.category}`.toLowerCase().includes(q)));
}
// video shape: 9:16 (0.5625) ... 16:9 (1.778) ... 4:3 (1.333); clamped so extreme files still fit the layout
const clampAr = (a) => Math.min(2.2, Math.max(0.5625, Number(a) || 1.7778));
const hue = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const avatar = (p) => `<span class="yt-av" style="background:hsl(${hue(p.category)} 75% 72%)">${esc((p.name.trim()[0] || 'P').toUpperCase())}</span>`;

// ---------- components (YouTube-style) ----------
function thumb(p, { small = false } = {}) {
  return `<div class="yt-thumb" data-vid="${esc(p.video)}" ${small ? '' : `style="--ar:${clampAr(p.aspect)}" data-known="${p.aspect ? 1 : 0}"`}>
    <span class="bgb" style="background-image:url('${esc(p.poster)}')"></span><img src="${esc(p.poster)}" alt="" loading="lazy">
    <span class="yt-play">${ic('play')}</span>
    ${small ? '' : '<span class="yt-badge l">▶ NAMUNA</span>'}
    ${p.owned ? '<span class="yt-badge r mint">✓ Sizniki</span>' : `<span class="yt-badge r tnum">⭐ ${fmt(p.price_stars)}</span>`}
  </div>`;
}
function ytCard(p, { mine = false } = {}) {
  return `<article class="yt" data-open="${esc(p.id)}">
    ${thumb(p)}
    <div class="yt-meta">${avatar(p)}
      <div class="yt-txt"><h3>${esc(p.name)} - ${esc(p.tagline)}</h3>
        <p class="tnum">${esc(p.category)} · v${esc(p.version)} · ${mb(p.size)}</p>
        <p class="pr tnum">${p.owned ? 'Sotib olingan ✓' : `⭐ ${fmt(p.price_stars)} · ${fmt(p.price_uzs)} so'm`}</p></div>
      ${mine ? '' : p.owned ? `<button class="btn-mint btn-sm yt-act" data-dl="${p.orderId}" aria-label="Yuklab olish">${ic('down', 'sm')}</button>` : `<button class="btn-ink btn-sm yt-act" data-buy="${esc(p.id)}">Olish</button>`}
    </div>
    ${mine ? `<div class="mine-acts"><button class="btn-mint btn-block" data-dl="${p.orderId}">${ic('down', 'sm')}Yuklab olish</button><button class="btn-glass btn-block" data-send="${p.orderId}">${ic('send', 'sm')}Botga yuborish</button></div>` : ''}
  </article>`;
}
function shortsCard(p) {
  return `<article class="sh" data-open="${esc(p.id)}" style="background-image:url('${esc(p.poster)}')">
    <span class="pl">${ic('play')}</span>${p.owned ? '<span class="pb mint">✓</span>' : `<span class="pb tnum">⭐ ${fmt(p.price_stars)}</span>`}
    <div class="txt"><b>${esc(p.name)}</b><span>${esc(p.category)} · v${esc(p.version)}</span></div></article>`;
}
const emptyBox = (icon, title, text) => `<div class="empty glass">${ic(icon)}<b>${esc(title)}</b><span>${esc(text)}</span></div>`;
const searchBar = () => `<form class="search glass-pill" role="search" onsubmit="return false"><svg class="ic"><use href="#i-search"/></svg><input id="q" type="search" placeholder="Plagin, AI yoki kategoriya qidiring…" value="${esc(state.q)}" autocomplete="off" aria-label="Qidirish"></form>`;
const chipsBar = () => `<nav class="chips" id="chips" aria-label="Kategoriyalar">${cats().map((c) => `<button data-cat="${esc(c)}" class="${c === state.cat ? 'on' : ''}">${esc(c)}</button>`).join('')}</nav>`;
const noResult = () => emptyBox('search-off', 'Hech narsa topilmadi', "Boshqa kalit so'z yoki kategoriya tanlab ko'ring.");

// ---------- views ----------
function listHtml(items) {
  if (!items.length) return noResult();
  return state.tab === 'catalog' ? `<div class="shorts">${items.map(shortsCard).join('')}</div>` : `<div class="feed">${items.map((p) => ytCard(p)).join('')}</div>`;
}
const viewHome = () => `${searchBar()}${chipsBar()}<div id="plist">${listHtml(filtered())}</div>`;
const viewCatalog = () => `<section class="sec"><div class="sec-h"><h2>Katalog</h2><span class="tnum" id="cnt">${filtered().length} ta plagin</span></div></section>${searchBar()}${chipsBar()}<div id="plist">${listHtml(filtered())}</div>`;
function viewMine() {
  const items = owned();
  return `<section class="sec"><div class="sec-h"><h2>Xaridlarim</h2><span class="tnum">${items.length} ta</span></div></section>
    ${items.length ? `<div class="feed">${items.map((p) => ytCard(p, { mine: true })).join('')}</div>` : `${emptyBox('bag', "Hali xaridlar yo'q", "Lentadan namuna videolarni ko'rib tanlang.")}<button class="btn-ink btn-block" data-tab="home">Lentaga o'tish</button>`}`;
}
function viewProfile() {
  const m = state.me; const r = m.referral || {};
  return `<section class="sec"><div class="sec-h"><h2>Profil</h2><span>${esc(state.user?.name || '')}</span></div></section>
    <article class="card glass"><span class="sub">BALANS</span><div class="stat-big tnum">${fmt(m.balance)} <small style="font:700 14px var(--f-body)">so'm</small></div>
      <div><div class="kv"><span>Telefon</span><b>${m.phone ? esc(m.phone) + (m.phone_verified ? ' ✓' : '') : 'ulanmagan'}</b></div>
      <div class="kv"><span>Xaridlar</span><b class="tnum">${owned().length} ta</b></div></div>
      ${m.phone ? '' : `<button class="btn-yellow btn-block" id="getPhone">${ic('phone', 'sm')}Raqamni ulashish</button>`}</article>
    <article class="card glass"><div class="sec-h"><h2 style="font-size:20px">Referal dasturi</h2><span class="tag">${r.percent ?? 10}% bonus</span></div>
      <div class="kv"><span>Taklif qilinganlar</span><b class="tnum">${r.count || 0}</b></div><div class="kv"><span>Daromad</span><b class="tnum">${fmt(r.earned || 0)} so'm</b></div>
      <p class="note">Do'stingiz havolangiz orqali plagin sotib olsa, balansingizga ${r.percent ?? 10}% tushadi. Balans bilan keyingi plaginlarni sotib olasiz.</p>
      <div class="reflink">${esc(r.link || '')}</div>
      <div class="row-btns"><button class="btn-glass" data-copy>${ic('copy', 'sm')}Nusxalash</button><button class="btn-ink" data-share>${ic('share', 'sm')}Ulashish</button></div></article>`;
}

function renderHeader() {
  $('#hBalV').textContent = fmt(state.me.balance);
  const n = owned().length; const c = $('#hCount'); c.hidden = !n; c.textContent = n;
  $$('.dock button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
}
function render() {
  stopPlay();
  const views = { home: viewHome, catalog: viewCatalog, mine: viewMine, profile: viewProfile };
  $('#main').innerHTML = state.loaded ? views[state.tab]() : '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  renderHeader(); wireDynamic(); observeFeed();
}
function renderList() {
  stopPlay();
  const items = filtered();
  $('#plist').innerHTML = listHtml(items);
  const cnt = $('#cnt'); if (cnt) cnt.textContent = `${items.length} ta plagin`;
  const ch = $('#chips'); if (ch) ch.outerHTML = chipsBar();
  observeFeed();
}
function wireDynamic() {
  $('#q')?.addEventListener('input', (e) => { state.q = e.target.value; renderList(); });
  $('#getPhone')?.addEventListener('click', () => {
    if (!tg?.requestContact) return toast('Botda /profile orqali ulang', true);
    tg.requestContact((ok) => { if (ok) { toast('Raqam yuborildi'); setTimeout(() => refresh().catch(() => {}), 1500); } });
  });
}

// ---------- feed autoplay: the video that is mostly in view plays (muted), like a YouTube feed ----------
let io = null; let playingEl = null;
function stopPlay() {
  if (!playingEl) return;
  const v = playingEl.querySelector('video');
  if (v) { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); }
  playingEl.classList.remove('playing'); playingEl = null;
}
function startPlay(t) {
  const v = document.createElement('video');
  v.muted = true; v.loop = true; v.playsInline = true; v.autoplay = true; v.preload = 'auto'; v.src = t.dataset.vid;
  t.appendChild(v); v.play().catch(() => {}); t.classList.add('playing'); playingEl = t;
}
function pickPlayer() {
  let best = null; let br = 0.6;
  for (const t of $$('#main .yt-thumb[data-vid]')) if ((t._ratio || 0) > br) { best = t; br = t._ratio; }
  if (best === playingEl) return;
  stopPlay(); if (best && !state.open) startPlay(best);
}
function observeFeed() {
  io?.disconnect(); io = null;
  if (navigator.connection?.saveData || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const thumbs = $$('#main .yt-thumb[data-vid]'); if (!thumbs.length) return;
  io = new IntersectionObserver((entries) => { for (const e of entries) e.target._ratio = e.isIntersecting ? e.intersectionRatio : 0; pickPlayer(); }, { threshold: [0, 0.25, 0.5, 0.6, 0.75, 0.9, 1] });
  thumbs.forEach((t) => io.observe(t));
}

function setTab(t) {
  closeSheet(); state.tab = t; render(); window.scrollTo({ top: 0 });
  tg?.HapticFeedback?.selectionChanged();
}

// ---------- watch page (product sheet) ----------
function buyBar(p) {
  const bar = $('#buybar');
  if (p.owned) {
    bar.innerHTML = `<button class="btn-glass" data-send="${p.orderId}">${ic('send', 'sm')}Botga yuborish</button><button class="btn-mint" data-dl="${p.orderId}">${ic('down', 'sm')}Yuklab olish</button>`;
  } else {
    bar.innerHTML = `<button class="btn-ink" data-buy="${esc(p.id)}"><span class="col tnum">Sotib olish<small>⭐ ${fmt(p.price_stars)} · ${fmt(p.price_uzs)} so'm</small></span></button>`;
  }
}
function openProduct(id) {
  const p = state.products.find((x) => x.id === id); if (!p) return;
  stopPlay(); state.open = p;
  const rel = state.products.filter((x) => x.id !== p.id && (x.category === p.category || true)).sort((a, b) => (b.category === p.category) - (a.category === p.category)).slice(0, 6);
  const desc = [p.description, ...(p.features?.length ? ['', ...p.features.map((f) => '✓ ' + f)] : [])].filter((x) => x !== undefined).join('\n');
  const ar = clampAr(p.aspect);
  $('#sBody').innerHTML = `<div class="watch">
    <div class="pwrap ${ar < 1 ? 'vert' : ''}" id="pwrap"><div class="player" id="pbox" style="--ar:${ar}"><video id="vid" playsinline loop muted controls preload="metadata" poster="${esc(p.poster)}" src="${esc(p.video)}"></video></div></div>
    <div class="pad">
      <div><h1>${esc(p.name)}</h1><p class="meta-l tnum">${esc(p.category)} · v${esc(p.version)} · ${mb(p.size)}${p.owned ? ' · <b>✓ Sizniki</b>' : ''}</p>
        <p class="tagline" style="margin-top:6px">${esc(p.tagline)}</p></div>
      <div class="acts">
        ${p.owned ? `<button class="btn-mint" data-dl="${p.orderId}">${ic('down', 'sm')}Yuklab olish</button><button class="btn-glass" data-send="${p.orderId}">${ic('send', 'sm')}Botga yuborish</button>`
          : `<button class="btn-ink tnum" data-buy="${esc(p.id)}">Sotib olish · ⭐ ${fmt(p.price_stars)}</button>`}
        <button class="btn-glass" data-pshare="${esc(p.id)}">${ic('share', 'sm')}Ulashish</button>
      </div>
      <div class="chan">${avatar(p)}<div><b>Plugin Market</b><span>${state.products.length} ta plagin · ${esc(p.category)}</span></div></div>
      <div class="dbox" data-dbox><p>${esc(desc)}</p><div class="more">…ko'proq</div></div>
      <div class="rel"><h4>Keyingi plaginlar</h4>${rel.map((r) => `<div class="rel-i" data-open="${esc(r.id)}">${thumb(r, { small: true })}<div class="yt-txt"><h3>${esc(r.name)}</h3><p>${esc(r.category)}</p><p class="pr tnum">${r.owned ? 'Sotib olingan ✓' : `⭐ ${fmt(r.price_stars)}`}</p></div></div>`).join('')}</div>
    </div></div>`;
  buyBar(p);
  $('#sheet').hidden = false; $('#sBody').scrollTop = 0;
  const v = $('#vid'); v.muted = true; v.play().catch(() => {});
  // the file itself is the source of truth for its shape: correct the layout once its size is known
  v.addEventListener('loadedmetadata', () => { if (v.videoWidth && v.videoHeight) { const a = clampAr(v.videoWidth / v.videoHeight); $('#pbox').style.setProperty('--ar', a); $('#pwrap').classList.toggle('vert', a < 1); } });
  tg?.BackButton?.show(); tg?.HapticFeedback?.impactOccurred('light');
}
function closeSheet() {
  if ($('#sheet').hidden) return;
  const v = $('#vid'); if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
  $('#sheet').hidden = true; state.open = null; $('#pay').hidden = true; tg?.BackButton?.hide();
  pickPlayer();
}

// ---------- payment ----------
function openPay(p) {
  const canBal = state.me.balance >= p.price_uzs;
  $('#payCard').innerHTML = `<h3>${esc(p.name)} · to'lov usuli</h3>
    <button class="pay-opt stars" data-pay="stars" data-id="${esc(p.id)}"><div><b>${ic('star', 'sm fill')} Telegram Stars</b><small>Telegram ichida to'lanadi, fayl darhol keladi</small></div><span class="amt tnum">⭐ ${fmt(p.price_stars)}</span></button>
    ${canBal ? `<button class="pay-opt bal" data-pay="balance" data-id="${esc(p.id)}"><div><b>${ic('wallet', 'sm')} Balans bilan</b><small>Balansingiz: ${fmt(state.me.balance)} so'm</small></div><span class="amt tnum">${fmt(p.price_uzs)}</span></button>` : ''}
    ${state.payments.card ? `<button class="pay-opt bank" data-pay="card" data-id="${esc(p.id)}"><div><b>${ic('card', 'sm')} Karta orqali</b><small>Chek yuborasiz, admin tasdiqlaydi</small></div><span class="amt tnum">${fmt(p.price_uzs)}</span></button>` : ''}
    <button class="btn-glass btn-block" data-payclose>Yopish</button>`;
  $('#pay').hidden = false;
}
async function refresh() {
  const d = await api('/api/state');
  Object.assign(state, { products: d.products, payments: d.payments, bot: d.bot, me: d.me, user: d.user, loaded: true });
  if (state.cat !== 'Hammasi' && !cats().includes(state.cat)) state.cat = 'Hammasi';
  if (!state.open) render(); else { renderHeader(); state.open = state.products.find((x) => x.id === state.open.id) || null; if (state.open) buyBar(state.open); }
}
async function waitOwned(id) {
  for (let i = 0; i < 25; i++) {
    await refresh().catch(() => {});
    if (state.products.find((p) => p.id === id)?.owned) { if (state.open) openProduct(id); return true; }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return false;
}
async function payStars(p, btn) {
  btn.disabled = true;
  try {
    const { link } = await api('/api/buy/stars', { id: p.id });
    if (!tg?.openInvoice) { window.open(link, '_blank'); btn.disabled = false; return; }
    tg.openInvoice(link, async (status) => {
      btn.disabled = false;
      if (status === 'paid') {
        $('#pay').hidden = true; toast("To'lov qabul qilindi! Fayl botga yuborilmoqda…");
        if (!(await waitOwned(p.id))) toast("To'lov o'tdi, fayl bot chatida bo'ladi. Biroz kuting.");
      } else if (status === 'failed') toast("To'lov amalga oshmadi", true);
    });
  } catch (e) { btn.disabled = false; toast(e.message, true); }
}
async function payBalance(p, btn) {
  btn.disabled = true;
  try { await api('/api/buy/balance', { id: p.id }); $('#pay').hidden = true; toast("Balansdan to'landi! Fayl botga yuborilmoqda…"); await waitOwned(p.id); }
  catch (e) { btn.disabled = false; toast(e.message, true); }
}
async function payCard(p, btn) {
  btn.disabled = true;
  try {
    const r = await api('/api/buy/card', { id: p.id });
    $('#payCard').innerHTML = `<h3>Buyurtma qabul qilindi</h3>
      <div class="panel glass"><p>💳 Rekvizitlar <b>bot chatiga</b> yuborildi. <b>${fmt(r.amount)} so'm</b> o'tkazing va <b>chek rasmini botga yuboring</b>. Admin tasdiqlagach fayl avtomatik keladi.</p></div>
      <p class="note">⏳ 2 soat ichida to'lanmasa, buyurtma avtomatik bekor qilinadi.</p>
      <button class="btn-ink btn-block" data-tobot>Botga o'tish</button>`;
  } catch (e) { btn.disabled = false; toast(e.message, true); }
}
async function download(orderId) {
  try { const { url } = await api('/api/download', { orderId }); if (tg?.openLink) tg.openLink(url); else window.open(url, '_blank'); }
  catch (e) { toast(e.message, true); }
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const t = e.target; let x;
  if ((x = t.closest('[data-pay]'))) {
    const p = state.products.find((q) => q.id === x.dataset.id); if (!p) return;
    return ({ stars: payStars, balance: payBalance, card: payCard }[x.dataset.pay])(p, x);
  }
  if (t.closest('[data-payclose]') || t.id === 'pay') { $('#pay').hidden = true; return; }
  if (t.closest('[data-tobot]')) { tg ? tg.close() : null; return; }
  if ((x = t.closest('[data-buy]'))) { const p = state.products.find((q) => q.id === x.dataset.buy); if (p) openPay(p); return; }
  if ((x = t.closest('[data-dl]'))) { download(Number(x.dataset.dl)); return; }
  if ((x = t.closest('[data-send]'))) {
    x.disabled = true;
    try { await api('/api/send', { orderId: Number(x.dataset.send) }); toast('Fayl bot chatiga yuborildi'); } catch (err) { toast(err.message, true); }
    x.disabled = false; return;
  }
  if ((x = t.closest('[data-pshare]'))) {
    const link = state.bot ? `https://t.me/${state.bot}?start=p_${x.dataset.pshare}` : (state.me.referral?.link || '');
    const p = state.products.find((q) => q.id === x.dataset.pshare);
    const u = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(`${p?.name || 'Plagin'} - namuna videoni ko'ring 🎬`)}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(u); else window.open(u, '_blank'); return;
  }
  if ((x = t.closest('[data-dbox]'))) { x.classList.toggle('open'); const m = x.querySelector('.more'); m.textContent = x.classList.contains('open') ? 'Kamroq' : "…ko'proq"; return; }
  if ((x = t.closest('[data-cat]'))) { state.cat = x.dataset.cat; renderList(); return; }
  if ((x = t.closest('[data-tab]'))) { e.preventDefault(); setTab(x.dataset.tab); return; }
  if (t.closest('#back')) { closeSheet(); return; }
  if (t.closest('[data-copy]')) { try { await navigator.clipboard.writeText(state.me.referral?.link || ''); toast('Nusxalandi'); } catch { toast(state.me.referral?.link || ''); } return; }
  if (t.closest('[data-share]')) {
    const u = `https://t.me/share/url?url=${encodeURIComponent(state.me.referral?.link || '')}&text=${encodeURIComponent("AI video plaginlar do'koni 🎬 - namuna videolarni ko'ring:")}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(u); else window.open(u, '_blank'); return;
  }
  if ((x = t.closest('[data-open]'))) { openProduct(x.dataset.open); }
});
// feed cards without a stored aspect take it from the poster once it has loaded
document.addEventListener('load', (e) => {
  const i = e.target;
  if (i.tagName !== 'IMG') return;
  const t = i.closest('.yt-thumb[data-known="0"]');
  if (t && i.naturalWidth && i.naturalHeight) { t.style.setProperty('--ar', clampAr(i.naturalWidth / i.naturalHeight)); t.dataset.known = '1'; }
}, true);
tg?.BackButton?.onClick(closeSheet);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopPlay(); else if (state.loaded) refresh().catch(() => {}); });

// ---------- boot ----------
(async () => {
  render();
  if (!initData && !devUser) {
    $('#main').innerHTML = `<div class="empty glass center-note">${ic('bolt')}<b>Telegram Mini App</b><span>Botni Telegramda oching va "Do'kon" tugmasini bosing.</span></div>`;
    return;
  }
  try {
    await refresh();
    const want = new URLSearchParams(location.search).get('p');
    if (want) openProduct(want);
  } catch (e) {
    $('#main').innerHTML = `<div class="empty glass center-note">${ic('search-off')}<b>Xatolik</b><span>${esc(e.message)}</span></div>`;
  }
})();
