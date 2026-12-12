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
function featured() {
  if (!state.products.length) return null;
  const week = Math.floor(Date.now() / (7 * 864e5));
  return state.products[week % state.products.length];
}

// ---------- components ----------
function card(p) {
  return `<article class="card glass" data-open="${esc(p.id)}">
    <header class="card-h"><div class="thumb" style="background-image:url('${esc(p.poster)}')"></div>
      <div class="t"><div class="row"><h3>${esc(p.name)}</h3><span class="tag y mono">v${esc(p.version)}</span></div><p class="sub tnum">${esc(p.category)} · ${mb(p.size)}</p></div></header>
    <p class="desc">${esc(p.tagline)}</p>
    <footer class="card-f">
      ${p.owned ? `<div class="price">Sizniki<small>sotib olingan</small></div>` : `<div class="price tnum">⭐ ${fmt(p.price_stars)}<small>${fmt(p.price_uzs)} so'm</small></div>`}
      ${p.owned ? `<button class="btn-mint btn-sm" data-dl="${p.orderId}">${ic('down', 'sm')}Yuklab olish</button>` : `<button class="btn-ink btn-sm" data-buy="${esc(p.id)}">Sotib olish</button>`}
    </footer></article>`;
}
const emptyBox = (icon, title, text) => `<div class="empty glass">${ic(icon)}<b>${esc(title)}</b><span>${esc(text)}</span></div>`;
const searchBar = () => `<form class="search glass-pill" id="sform" role="search" onsubmit="return false"><svg class="ic"><use href="#i-search"/></svg><input id="q" type="search" placeholder="Plagin, AI yoki kategoriya qidiring…" value="${esc(state.q)}" autocomplete="off" aria-label="Qidirish"><span class="tune">${ic('tune', 'sm')}</span></form>`;
const chipsBar = () => `<nav class="chips" id="chips" aria-label="Kategoriyalar">${cats().map((c) => `<button data-cat="${esc(c)}" class="${c === state.cat ? 'on' : ''}">${esc(c)}</button>`).join('')}</nav>`;
const listHtml = (items) => (items.length ? items.map(card).join('') : emptyBox('search-off', 'Hech narsa topilmadi', "Boshqa kalit so'z yoki kategoriya tanlab ko'ring."));

// ---------- views ----------
function viewHome() {
  const f = featured(); const items = filtered();
  const showFeat = f && !state.q.trim() && state.cat === 'Hammasi';
  return `
    <section class="hero">
      <div><span class="chip glass-pill"><i class="dot"></i>YANGI: ${state.products.length} ta tayyor plagin</span></div>
      <h1>Eng zo'r <span class="hl">plaginlar</span> bir joyda.</h1>
      <p>AI video plaginlarini namuna videosi bilan ko'ring, keyin sotib oling. Fayl darhol botga keladi.</p>
    </section>
    ${searchBar()}${chipsBar()}
    ${showFeat ? `<section class="sec"><div class="sec-h"><h2>Hafta tanlovi</h2><span>Tahririyat tavsiyasi</span></div>
      <article class="card glass feat-card" data-open="${esc(f.id)}">
        <header class="feat-top"><div class="dots"><i style="background:var(--ink)"></i><i style="background:var(--yellow)"></i><i style="background:var(--mint)"></i></div>
          <div class="r"><span class="tag y mono">v${esc(f.version)}</span><span class="tag">${esc(f.category)}</span></div></header>
        <div class="feat-img" style="background-image:url('${esc(f.poster)}')"><span class="play">${ic('play', 'fill')}</span></div>
        <div><h3>${esc(f.name)}</h3><p>${esc(f.tagline)}</p></div>
        <footer class="grid2">
          ${f.owned ? `<button class="btn-mint btn-block" data-dl="${f.orderId}">${ic('down', 'sm')}Yuklab olish</button>` : `<button class="btn-ink btn-block tnum" data-buy="${esc(f.id)}">Sotib olish · ⭐${fmt(f.price_stars)}</button>`}
          <button class="btn-glass btn-block" data-open="${esc(f.id)}">Demo ko'rish</button>
        </footer></article></section>` : ''}
    <section class="sec"><div class="sec-h"><h2>Mashhur plaginlar</h2><span class="tnum" id="cnt">${items.length} ta plagin</span></div>
      <div class="list" id="plist">${listHtml(items.slice(0, state.q.trim() || state.cat !== 'Hammasi' ? 50 : 4))}</div>
      ${!state.q.trim() && state.cat === 'Hammasi' && items.length > 4 ? `<button class="btn-glass btn-block" data-tab="catalog">Barchasini ko'rish (${items.length}) ${ic('grid', 'sm')}</button>` : ''}
    </section>`;
}
function viewCatalog() {
  const items = filtered();
  return `<section class="sec"><div class="sec-h"><h2>Katalog</h2><span class="tnum" id="cnt">${items.length} ta plagin</span></div></section>${searchBar()}${chipsBar()}<div class="list" id="plist">${listHtml(items)}</div>`;
}
function viewMine() {
  const items = owned();
  return `<section class="sec"><div class="sec-h"><h2>Xaridlarim</h2><span class="tnum">${items.length} ta</span></div></section>
    <div class="list">${items.length ? items.map((p) => `<article class="card glass" data-open="${esc(p.id)}">
      <header class="card-h"><div class="thumb" style="background-image:url('${esc(p.poster)}')"></div><div class="t"><div class="row"><h3>${esc(p.name)}</h3><span class="tag y mono">v${esc(p.version)}</span></div><p class="sub tnum">${esc(p.category)} · ${mb(p.size)}</p></div></header>
      <footer class="grid2"><button class="btn-mint btn-block" data-dl="${p.orderId}">${ic('down', 'sm')}Yuklab olish</button><button class="btn-glass btn-block" data-send="${p.orderId}">${ic('send', 'sm')}Botga yuborish</button></footer></article>`).join('')
      : emptyBox('bag', "Hali xaridlar yo'q", "Katalogdan namuna videolarni ko'rib tanlang.")}</div>
    ${items.length ? '' : `<button class="btn-ink btn-block" data-tab="catalog">Katalogga o'tish</button>`}`;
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
  const views = { home: viewHome, catalog: viewCatalog, mine: viewMine, profile: viewProfile };
  $('#main').innerHTML = state.loaded ? views[state.tab]() : '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  renderHeader();
  wireDynamic();
}
function renderList() {
  const items = filtered();
  const limit = state.tab === 'home' && !state.q.trim() && state.cat === 'Hammasi' ? 4 : 50;
  $('#plist').innerHTML = listHtml(items.slice(0, limit));
  const cnt = $('#cnt'); if (cnt) cnt.textContent = `${items.length} ta plagin`;
  const ch = $('#chips'); if (ch) ch.outerHTML = chipsBar();
}
function wireDynamic() {
  const q = $('#q');
  if (q) q.addEventListener('input', (e) => { state.q = e.target.value; if (state.tab === 'home') render(), $('#q').focus(), $('#q').setSelectionRange(state.q.length, state.q.length); else renderList(); });
  $('#getPhone')?.addEventListener('click', () => {
    if (!tg?.requestContact) return toast('Botda /profile orqali ulang', true);
    tg.requestContact((ok) => { if (ok) { toast('Raqam yuborildi'); setTimeout(() => refresh().catch(() => {}), 1500); } });
  });
}

function setTab(t) {
  closeSheet(); state.tab = t; render(); window.scrollTo({ top: 0 });
  tg?.HapticFeedback?.selectionChanged();
}

// ---------- product sheet ----------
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
  state.open = p;
  $('#sTitle').textContent = p.name;
  $('#sBody').innerHTML = `<div class="player"><video id="vid" playsinline loop muted controls preload="metadata" poster="${esc(p.poster)}" src="${esc(p.video)}"></video></div>
    <div class="metas"><span class="tag y mono">v${esc(p.version)}</span><span class="tag">${esc(p.category)}</span><span class="tag mono">${mb(p.size)}</span>${p.owned ? '<span class="tag" style="background:var(--mint)">✓ Sizniki</span>' : ''}</div>
    <div><h1>${esc(p.name)}</h1><p class="tagline">${esc(p.tagline)}</p></div>
    ${p.description ? `<div class="panel glass"><h4>Tavsif</h4><p>${esc(p.description)}</p></div>` : ''}
    ${p.features?.length ? `<div><h4 class="sec-h" style="font:800 14px/18px var(--f-head);text-transform:uppercase;letter-spacing:.5px;margin:0 0 8px">Nimalar bor</h4><ul class="feats">${p.features.map((f) => `<li><span class="ok">${ic('check', 'sm')}</span>${esc(f)}</li>`).join('')}</ul></div>` : ''}`;
  buyBar(p);
  $('#sheet').hidden = false; $('#sBody').scrollTop = 0;
  const v = $('#vid'); v.muted = true; v.play().catch(() => {});
  tg?.BackButton?.show(); tg?.HapticFeedback?.impactOccurred('light');
}
function closeSheet() {
  if ($('#sheet').hidden) return;
  const v = $('#vid'); if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
  $('#sheet').hidden = true; state.open = null; $('#pay').hidden = true; tg?.BackButton?.hide();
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
  if ((x = t.closest('[data-cat]'))) { state.cat = x.dataset.cat; if (state.tab === 'home') render(); else renderList(); return; }
  if ((x = t.closest('[data-tab]'))) { e.preventDefault(); setTab(x.dataset.tab); return; }
  if (t.closest('#back')) { closeSheet(); return; }
  if (t.closest('[data-copy]')) { try { await navigator.clipboard.writeText(state.me.referral?.link || ''); toast('Nusxalandi'); } catch { toast(state.me.referral?.link || ''); } return; }
  if (t.closest('[data-share]')) {
    const u = `https://t.me/share/url?url=${encodeURIComponent(state.me.referral?.link || '')}&text=${encodeURIComponent("AI video plaginlar do'koni 🎬 - namuna videolarni ko'ring:")}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(u); else window.open(u, '_blank'); return;
  }
  if ((x = t.closest('[data-open]'))) { openProduct(x.dataset.open); }
});
tg?.BackButton?.onClick(closeSheet);
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.loaded) refresh().catch(() => {}); });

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
