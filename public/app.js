const tg = window.Telegram?.WebApp;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const mb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(n > 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

const initData = tg?.initData || '';
const devUser = new URLSearchParams(location.search).get('dev');
const state = { products: [], payments: { stars: true, card: false, balance: true }, cat: 'Hammasi', q: '', open: null, bot: null, me: { balance: 0, phone: null, referral: {} } };

if (tg) {
  tg.ready(); tg.expand();
  try { tg.setHeaderColor('#0d0f14'); tg.setBackgroundColor('#0d0f14'); tg.disableVerticalSwipes?.(); } catch {}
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
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3200);
  tg?.HapticFeedback?.notificationOccurred(err ? 'error' : 'success');
}

function thumbStyle(p) { return `background-image:url('${esc(p.poster)}')`; }

function render() {
  const cats = ['Hammasi', ...new Set(state.products.map((p) => p.category))];
  $('#chips').innerHTML = cats.map((c) => `<button data-c="${esc(c)}" class="${c === state.cat ? 'on' : ''}">${esc(c)}</button>`).join('');
  const q = state.q.trim().toLowerCase();
  const list = state.products.filter((p) => (state.cat === 'Hammasi' || p.category === state.cat) && (!q || (p.name + p.tagline + p.category).toLowerCase().includes(q)));
  $('#grid').innerHTML = list.map((p) => `
    <button class="card" data-id="${esc(p.id)}">
      <div class="thumb" style="${thumbStyle(p)}">${p.owned ? '<span class="badge">✔ Sizniki</span>' : ''}</div>
      <div class="cbody"><b>${esc(p.name)}</b><span>${esc(p.tagline)}</span>
        <div class="price">${p.owned ? '<small>Sotib olingan</small>' : `⭐ ${fmt(p.price_stars)} <small>· ${fmt(p.price_uzs)} so'm</small>`}</div></div>
    </button>`).join('');
  const emptyEl = $('#empty');
  emptyEl.hidden = list.length > 0;
  emptyEl.textContent = state.products.length ? 'Hech narsa topilmadi' : "Katalog hozircha bo'sh";

  const mine = state.products.filter((p) => p.owned);
  $('#mineList').innerHTML = mine.length ? mine.map((p) => `
    <div class="row"><div class="th" style="${thumbStyle(p)}"></div>
      <div class="rt"><b>${esc(p.name)}</b><small>v${esc(p.version)} · ${mb(p.size)}</small></div>
      <button class="pbtn ok" data-dl="${p.orderId}">⬇️ Yuklash</button></div>`).join('')
    : '<div class="empty">Hali xaridlaringiz yo\'q.<br>Do\'konda namuna videolarni ko\'rib tanlang.</div>';
  renderProfile();
}

function renderProfile() {
  const m = state.me, r = m.referral || {};
  const mine = state.products.filter((p) => p.owned);
  $('#prof').innerHTML = `
    <div class="pcard"><h3>💰 Balans</h3><div class="bal">${fmt(m.balance)} so'm</div>
      <div class="kv"><span>📱 Telefon</span><b>${m.phone ? esc(m.phone) + (m.phone_verified ? ' ✅' : '') : 'ulanmagan'}</b></div>
      <div class="kv"><span>🛍 Xaridlar</span><b>${mine.length} ta</b></div>
      ${m.phone ? '' : '<div class="btnrow"><button class="pbtn" id="getPhone">📱 Raqamni ulashish</button></div>'}</div>
    <div class="pcard"><h3>👥 Referal dasturi</h3>
      <div class="kv"><span>Taklif qilinganlar</span><b>${r.count || 0}</b></div>
      <div class="kv"><span>Daromad</span><b>${fmt(r.earned || 0)} so'm</b></div>
      <p style="color:var(--mut);margin:8px 0 0;font-size:13px">Do'stingiz sizning havolangiz orqali plagin sotib olsa, balansingizga ${r.percent ?? 10}% bonus tushadi. Balans bilan keyingi plaginlarni sotib olasiz.</p>
      <div class="reflink">${esc(r.link || '')}</div>
      <div class="btnrow"><button class="ghost-btn" id="copyRef">📋 Nusxalash</button><button class="pbtn" id="shareRef">🔗 Ulashish</button></div></div>`;
  $('#getPhone')?.addEventListener('click', () => {
    if (!tg?.requestContact) return toast('Botda /profile orqali ulang', true);
    tg.requestContact(async (ok) => { if (ok) { toast('Raqam yuborildi'); setTimeout(() => refresh().catch(() => {}), 1500); } });
  });
  $('#copyRef')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.link); toast('Nusxalandi'); } catch { toast(r.link); } });
  $('#shareRef')?.addEventListener('click', () => {
    const u = `https://t.me/share/url?url=${encodeURIComponent(r.link)}&text=${encodeURIComponent("AI video plaginlar do'koni 🎬 - namuna videolarni ko'ring:")}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(u); else window.open(u, '_blank');
  });
}

function buyBar(p) {
  const bar = $('#buybar');
  if (p.owned) {
    bar.innerHTML = `<button class="ghost-btn" id="bSend">📩 Botga yuborish</button><button class="pbtn ok" id="bDl">⬇️ Yuklab olish<small>${mb(p.size)}</small></button>`;
    $('#bDl').onclick = () => download(p.orderId);
    $('#bSend').onclick = async (e) => {
      e.target.disabled = true;
      try { await api('/api/send', { orderId: p.orderId }); toast('Fayl bot chatiga yuborildi'); } catch (err) { toast(err.message, true); }
      e.target.disabled = false;
    };
  } else {
    bar.innerHTML = `<button class="pbtn" id="bBuy">Sotib olish<small>⭐ ${fmt(p.price_stars)}${state.payments.card ? ` · ${fmt(p.price_uzs)} so'm` : ''}</small></button>`;
    $('#bBuy').onclick = () => openPay(p);
  }
}

function openProduct(id) {
  const p = state.products.find((x) => x.id === id);
  if (!p) return;
  state.open = p;
  $('#dCat').textContent = p.category; $('#dVer').textContent = 'v' + p.version; $('#dSize').textContent = mb(p.size);
  $('#dName').textContent = p.name; $('#dTag').textContent = p.tagline; $('#dDesc').textContent = p.description;
  $('#dFeat').innerHTML = p.features.map((f) => `<li>${esc(f)}</li>`).join('');
  const v = $('#vid');
  v.poster = p.poster; v.src = p.video; v.muted = true;
  v.play().catch(() => {});
  buyBar(p);
  $('#sheet').hidden = false;
  $('.sheet-body').scrollTop = 0;
  tg?.BackButton?.show();
  tg?.HapticFeedback?.impactOccurred('light');
}

function closeProduct() {
  const v = $('#vid'); v.pause(); v.removeAttribute('src'); v.load();
  $('#sheet').hidden = true; state.open = null; $('#pay').hidden = true;
  tg?.BackButton?.hide();
}

function openPay(p) {
  $('#payTitle').textContent = `${p.name} - to'lov usuli`;
  const btns = [`<button class="pbtn star" id="payStars">⭐ Telegram Stars - ${fmt(p.price_stars)}</button>`];
  const canBal = state.me.balance >= p.price_uzs;
  if (canBal) btns.push(`<button class="pbtn bal2" id="payBal">💰 Balans bilan - ${fmt(p.price_uzs)} so'm <small>(balans: ${fmt(state.me.balance)})</small></button>`);
  if (state.payments.card) btns.push(`<button class="pbtn" id="payCard">💳 Karta orqali - ${fmt(p.price_uzs)} so'm</button><div class="note">Karta: rekvizitlar botga yuboriladi, chekni botga tashlaysiz, admin tasdiqlagach fayl keladi.</div>`);
  else btns.push('<div class="note">Stars: Telegram ichida to\'lanadi, fayl darhol yuboriladi.</div>');
  $('#payBtns').innerHTML = btns.join('');
  $('#pay').hidden = false;
  $('#payStars').onclick = () => payStars(p);
  if (canBal) $('#payBal').onclick = () => payBalance(p);
  if (state.payments.card) $('#payCard').onclick = () => payCard(p);
}

async function refresh() {
  const d = await api('/api/state');
  state.products = d.products; state.payments = d.payments; state.bot = d.bot; state.me = d.me;
  render();
  if (state.open) { state.open = state.products.find((x) => x.id === state.open.id) || null; if (state.open) buyBar(state.open); }
}

async function waitOwned(id) {
  for (let i = 0; i < 25; i++) {
    await refresh().catch(() => {});
    if (state.products.find((p) => p.id === id)?.owned) return true;
    await new Promise((r) => setTimeout(r, 1200));
  }
  return false;
}

async function payStars(p) {
  const b = $('#payStars'); b.disabled = true;
  try {
    const { link } = await api('/api/buy/stars', { id: p.id });
    if (!tg?.openInvoice) { window.open(link, '_blank'); b.disabled = false; return; }
    tg.openInvoice(link, async (status) => {
      b.disabled = false;
      if (status === 'paid') {
        $('#pay').hidden = true;
        toast('To\'lov qabul qilindi! Fayl botga yuborilmoqda...');
        const ok = await waitOwned(p.id);
        if (!ok) toast('To\'lov o\'tdi, fayl bot chatida bo\'ladi. Biroz kuting.');
      } else if (status === 'failed') toast('To\'lov amalga oshmadi', true);
    });
  } catch (e) { b.disabled = false; toast(e.message, true); }
}

async function payBalance(p) {
  const b = $('#payBal'); b.disabled = true;
  try {
    await api('/api/buy/balance', { id: p.id });
    $('#pay').hidden = true;
    toast('Balansdan to\'landi! Fayl botga yuborilmoqda...');
    await waitOwned(p.id);
  } catch (e) { b.disabled = false; toast(e.message, true); }
}

async function payCard(p) {
  const b = $('#payCard'); b.disabled = true;
  try {
    const r = await api('/api/buy/card', { id: p.id });
    $('#payTitle').textContent = `Buyurtma #${r.orderId}`;
    $('#payBtns').innerHTML = `<div class="note">💳 Rekvizitlar bot chatiga yuborildi. ${fmt(r.amount)} so'm o'tkazing va <b>chek rasmini botga yuboring</b>. Admin tasdiqlagach fayl avtomatik keladi.</div><button class="pbtn" id="toBot">Botga o'tish</button>`;
    $('#toBot').onclick = () => (tg ? tg.close() : null);
  } catch (e) { b.disabled = false; toast(e.message, true); }
}

async function download(orderId) {
  try {
    const { url } = await api('/api/download', { orderId });
    if (tg?.openLink) tg.openLink(url); else window.open(url, '_blank');
  } catch (e) { toast(e.message, true); }
}

// ---------- events ----------
$('#tabs').onclick = (e) => {
  const t = e.target.closest('button'); if (!t) return;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b === t));
  $('#shop').hidden = t.dataset.tab !== 'shop'; $('#mine').hidden = t.dataset.tab !== 'mine'; $('#prof').hidden = t.dataset.tab !== 'prof';
  $('#empty').hidden = t.dataset.tab !== 'shop' ? true : state.products.length > 0;
  if (t.dataset.tab !== 'shop') refresh().catch(() => {});
};
$('#chips').onclick = (e) => { const b = e.target.closest('button'); if (b) { state.cat = b.dataset.c; render(); } };
$('#q').oninput = (e) => { state.q = e.target.value; render(); };
$('#grid').onclick = (e) => { const c = e.target.closest('.card'); if (c) openProduct(c.dataset.id); };
$('#mineList').onclick = (e) => { const b = e.target.closest('[data-dl]'); if (b) download(Number(b.dataset.dl)); };
$('#back').onclick = closeProduct;
$('#payClose').onclick = () => ($('#pay').hidden = true);
$('#pay').onclick = (e) => { if (e.target.id === 'pay') $('#pay').hidden = true; };
tg?.BackButton?.onClick(closeProduct);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh().catch(() => {}); });

// ---------- boot ----------
(async () => {
  if (!initData && !devUser) {
    $('#shop').hidden = true; $('#tabs').hidden = true;
    const e = $('#empty'); e.hidden = false;
    e.innerHTML = 'Bu sahifa <b>Telegram Mini App</b> sifatida ishlaydi.<br>Botni Telegramda oching va "🛒 Do\'kon" tugmasini bosing.';
    return;
  }
  try {
    await refresh();
    const want = new URLSearchParams(location.search).get('p');
    if (want) openProduct(want);
  } catch (e) {
    $('#empty').hidden = false; $('#empty').textContent = e.message;
  }
})();
