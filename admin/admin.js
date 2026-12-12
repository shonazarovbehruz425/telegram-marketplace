'use strict';
const BASE = '/telegram-plugin';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const compact = (n) => { n = Number(n) || 0; return n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : String(n); };
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
const ic = (n, c = '') => `<svg class="ic ${c}"><use href="#i-${n}"/></svg>`;
const dt = (s) => (s ? new Date(s * 1000).toLocaleString('uz-UZ', { hour12: false, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-');
function ago(s) {
  if (!s) return '-';
  const d = Math.max(0, Date.now() / 1000 - s);
  if (d < 60) return 'hozir';
  if (d < 3600) return `${Math.floor(d / 60)} daq. oldin`;
  if (d < 86400) return `${Math.floor(d / 3600)} soat oldin`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)} kun oldin`;
  return dt(s).slice(0, 8);
}
const epoch = (v) => (typeof v === 'number' ? v : Math.floor(new Date(v).getTime() / 1000));
const STATUS = { pending: 'Kutilmoqda', awaiting_receipt: 'Chek kutilmoqda', review: 'Tekshiruvda', paid: "To'langan", rejected: 'Rad etilgan', refunded: 'Qaytarilgan', cancelled: 'Bekor qilingan (2 soat)' };
// fancy Unicode names (math/bold letters, combining underline) render as empty boxes in many fonts: show them as plain text
const clean = (s) => String(s ?? '').normalize('NFKC').replace(/[\u0300-\u036f\u20d0-\u20ff]/g, '');
const pid = (o) => `<code class="pid" data-copy="${esc(o.public_id)}" title="Nusxalash">${esc(o.public_id)}</code>`;
const METHOD = { stars: ['star', 'Stars'], card: ['card', 'Karta'], balance: ['wallet', 'Balans'], grant: ['gift', "Sovg'a"] };
const pill = (s) => `<span class="pill ${esc(s)}">${esc(STATUS[s] || s)}</span>`;
const method = (m) => { const x = METHOD[m] || ['card', m]; return `<span class="muted" style="display:inline-flex;gap:6px;align-items:center">${ic(x[0])}${esc(x[1])}</span>`; };
const money = (o) => (o.currency === 'XTR' ? `⭐ ${fmt(o.amount)}` : `${fmt(o.amount)} so'm`);
const fullName = (r) => `${clean(r.first_name)} ${clean(r.last_name)}`.trim() || 'Nomsiz';
const initials = (r) => (fullName(r).match(/[\p{L}\p{N}]/gu) || ['?']).slice(0, 2).join('');
const avatar = (r, cls = '') => `<span class="av ${cls}" style="background:hsl(${(Number(r.telegram_id ?? r.user_id ?? 0) * 47) % 360} 55% 45%)">${esc(initials(r))}</span>`;
const who = (r) => `<div class="who">${avatar({ ...r, telegram_id: r.telegram_id ?? r.user_id })}<div><b>${esc(fullName(r))}</b><span>${r.username ? '@' + esc(r.username) : 'ID ' + (r.telegram_id ?? r.user_id)}</span></div></div>`;

const TITLES = {
  dash: ['Dashboard', "Do'kon holati bir qarashda"], users: ['Mijozlar', 'Qidiring, balans bering, plagin sovg\'a qiling'],
  orders: ['Buyurtmalar', 'Cheklarni tekshiring va to\'lovlarni boshqaring'], products: ['Mahsulotlar', 'Narx va ko\'rinishni boshqaring'],
  broadcast: ['Xabar yuborish', 'Barcha mijozlarga bir vaqtda'], settings: ['Sozlamalar', 'Karta rekvizitlari va referal dasturi'],
};
let view = 'dash';
const st = { users: { q: '', page: 1 }, orders: { status: '', page: 1, q: '' } };
let productsCache = [];

// ---------- infra ----------
async function api(path, body) {
  const opt = { credentials: 'same-origin', headers: {} };
  if (body !== undefined) { opt.method = 'POST'; opt.headers['content-type'] = 'application/json'; opt.headers['x-admin'] = '1'; opt.body = JSON.stringify(body); }
  const r = await fetch(`${BASE}/api${path}`, opt);
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && d.error === 'auth') { showLogin(); throw new Error('Sessiya tugadi'); }
  if (!r.ok) throw new Error(d.error || `Xato ${r.status}`);
  return d;
}
function toast(msg, err = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.innerHTML = `${ic(err ? 'x' : 'check')}<span>${esc(msg)}</span>`;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), err ? 5000 : 3000);
}
const act = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { if (e.message !== 'Sessiya tugadi') toast(e.message, true); return null; } };
function confirmDlg(title, text, label = 'Tasdiqlash', danger = false) {
  return new Promise((res) => {
    $('#dlgT').textContent = title; $('#dlgP').textContent = text;
    const y = $('#dlgYes'); y.textContent = label; y.className = 'btn ' + (danger ? 'danger' : 'primary');
    $('#dlg').hidden = false; y.focus();
    const done = (v) => { $('#dlg').hidden = true; y.onclick = $('#dlgNo').onclick = null; res(v); };
    y.onclick = () => done(true); $('#dlgNo').onclick = () => done(false);
  });
}
const skeleton = (h = 120, n = 1) => Array.from({ length: n }, () => `<div class="skel" style="height:${h}px;margin-bottom:14px"></div>`).join('');

// theme
function setTheme(t) { document.documentElement.dataset.theme = t; localStorage.setItem('tp_theme', t); $('#themeIc').setAttribute('href', t === 'dark' ? '#i-sun' : '#i-moon'); $('meta[name=theme-color]').content = t === 'dark' ? '#0a0c12' : '#f3f5fa'; }
setTheme(localStorage.getItem('tp_theme') || 'dark');
$('#theme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

// ---------- shell ----------
function showLogin() { $('#app').hidden = true; $('#login').hidden = false; $('#pw').value = ''; }
async function enter() { $('#login').hidden = true; $('#app').hidden = false; await show(view); pollBadge(); }
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#lerr'); err.hidden = true;
  const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
  try {
    const r = await fetch(`${BASE}/api/login`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: $('#lg').value, password: $('#pw').value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { err.textContent = d.error || 'Xatolik'; err.hidden = false; } else await enter();
  } catch { err.textContent = "Server bilan aloqa yo'q"; err.hidden = false; }
  btn.disabled = false;
});
$('#logout').addEventListener('click', async () => { await act(() => api('/logout', {})); showLogin(); });
$('#refresh').addEventListener('click', () => show(view));
$('#nav').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) show(b.dataset.v); });
$('#gs').addEventListener('keydown', (e) => { if (e.key === 'Enter') { st.users = { q: e.target.value.trim(), page: 1 }; show('users'); } });
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !$('#app').hidden) { e.preventDefault(); $('#gs').focus(); }
  if (e.key === 'Escape') { closeDrawer(); $('#lightbox').hidden = true; if (!$('#dlg').hidden) $('#dlgNo').click(); }
});
async function pollBadge() {
  if ($('#app').hidden) return;
  const d = await api('/orders?status=review&page=1').catch(() => null);
  if (d) { const b = $('#badge'); b.hidden = !d.total; b.textContent = d.total; }
}
setInterval(pollBadge, 45000);

async function show(v) {
  view = v;
  $$('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  $('#title').textContent = TITLES[v][0]; $('#subtitle').textContent = TITLES[v][1];
  const el = $('#view');
  el.innerHTML = skeleton(110, 3);
  try { await ({ dash, users, orders, products, settings, broadcast }[v])(el); }
  catch (e) { if (e.message !== 'Sessiya tugadi') el.innerHTML = `<div class="card empty">${ic('x')}<b>Xatolik</b><span>${esc(e.message)}</span></div>`; }
  el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
}

// ---------- shared components ----------
const emptyState = (title, text = '') => `<div class="empty">${ic('inbox')}<b>${esc(title)}</b><span>${esc(text)}</span></div>`;
function pager(page, total, per, key) {
  const pages = Math.max(1, Math.ceil(total / per));
  return `<div class="pager"><span>Jami <b>${fmt(total)}</b> ta</span><div class="btns"><button class="btn sm" data-pg="${key}:${page - 1}" ${page <= 1 ? 'disabled' : ''}>${ic('left')}</button><span style="align-self:center">${page} / ${pages}</span><button class="btn sm" data-pg="${key}:${page + 1}" ${page >= pages ? 'disabled' : ''}>${ic('right')}</button></div></div>`;
}
function spark(vals, color) {
  const v = vals.slice(-14); const max = Math.max(1, ...v); const w = 120, h = 40;
  const pts = v.map((x, i) => `${(i / Math.max(1, v.length - 1)) * w},${h - 4 - (x / max) * (h - 10)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><defs><linearGradient id="sg${color.slice(1)}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".35"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><polygon points="0,${h} ${pts.join(' ')} ${w},${h}" fill="url(#sg${color.slice(1)})"/><polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
}
function last30(rows, key) {
  const map = new Map(rows.map((r) => [r.d, Number(r[key]) || 0]));
  return Array.from({ length: 30 }, (_, i) => { const d = new Date(Date.now() - (29 - i) * 864e5).toISOString().slice(0, 10); return { d, v: map.get(d) || 0 }; });
}
const sum = (a) => a.reduce((s, x) => s + x.v, 0);
function delta(series) {
  const cur = sum(series.slice(-7)), prev = sum(series.slice(-14, -7));
  if (!cur && !prev) return '<span class="delta flat">—</span>';
  if (!prev) return `<span class="delta up">${ic('trend')}yangi</span>`;
  const p = Math.round(((cur - prev) / prev) * 100);
  return `<span class="delta ${p > 0 ? 'up' : p < 0 ? 'down' : 'flat'}">${p > 0 ? '+' : ''}${p}%</span>`;
}
function animateCounts(root) {
  $$('[data-count]', root).forEach((el) => {
    const to = Number(el.dataset.count) || 0; const t0 = performance.now(); const pre = el.dataset.pre || ''; const suf = el.dataset.suf || '';
    const tick = (t) => { const k = Math.min(1, (t - t0) / 600); const e = 1 - Math.pow(1 - k, 3); el.textContent = pre + fmt(to * e) + suf; if (k < 1) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
}

// ---------- dashboard ----------
let chartState = { metric: 'n', series: {} };
function chartHtml() {
  const s = chartState.series[chartState.metric]; const max = Math.max(1, ...s.map((x) => x.v));
  const nice = (m) => { const p = Math.pow(10, Math.floor(Math.log10(m))); const f = m / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
  const top = (chartState.metric === 'n' || chartState.metric === 'users') ? Math.max(4, Math.ceil(max / 4) * 4) : nice(max); const W = 760, H = 250, L = 46, B = 28, T = 10, R = 6;
  const cw = (W - L - R) / s.length; const bw = Math.max(4, cw * 0.58);
  const lines = [0, 1, 2, 3, 4].map((i) => { const y = T + ((H - T - B) * i) / 4; return `<line class="grid-l" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text class="axis" x="${L - 8}" y="${y + 3}" text-anchor="end">${compact(top - (top * i) / 4)}</text>`; }).join('');
  const bars = s.map((x, i) => { const h = ((H - T - B) * x.v) / top; const cx = L + i * cw;
    return `<g class="col" data-i="${i}"><rect class="bar-bg" x="${cx}" y="${T}" width="${cw}" height="${H - T - B}" rx="6"/><rect class="bar" x="${cx + (cw - bw) / 2}" y="${H - B - h}" width="${bw}" height="${Math.max(x.v ? 3 : 0, h)}"/></g>`
      + (i % 5 === 0 || i === s.length - 1 ? `<text class="axis" x="${cx + cw / 2}" y="${H - 8}" text-anchor="middle">${x.d.slice(8)}.${x.d.slice(5, 7)}</text>` : ''); }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${lines}${bars}</svg><div class="tip" hidden></div>`;
}
const METRIC = { n: ['Sotuvlar', ''], uzs: ["So'm", " so'm"], stars: ['Stars', ' ⭐'], users: ['Yangi mijozlar', ''] };
function renderChart() {
  const s = chartState.series[chartState.metric];
  $('#chart').innerHTML = chartHtml();
  $('#chartTotal').innerHTML = `<div><b>${fmt(sum(s))}${METRIC[chartState.metric][1]}</b><span>oxirgi 30 kun</span></div><div><b>${fmt(sum(s.slice(-7)))}</b><span>oxirgi 7 kun</span></div><div><b>${fmt(Math.max(...s.map((x) => x.v)))}</b><span>eng yaxshi kun</span></div>`;
  $$('#seg button').forEach((b) => b.classList.toggle('on', b.dataset.seg === chartState.metric));
}

async function dash(el) {
  const [d, prods] = await Promise.all([api('/dashboard'), api('/products')]);
  productsCache = prods;
  const s = d.stats;
  const badge = $('#badge'); badge.hidden = !s.review; badge.textContent = s.review;
  const sN = last30(d.sales, 'n'), sU = last30(d.sales, 'uzs'), sS = last30(d.sales, 'stars'), sUsers = last30(d.signups, 'n');
  chartState = { metric: 'n', series: { n: sN, uzs: sU, stars: sS, users: sUsers } };
  const names = new Map(prods.map((p) => [p.id, p.name]));
  const topMax = Math.max(1, ...s.perProduct.map((r) => Number(r.n)));
  const kpi = (icon, tone, label, val, sub, series, color, extra = '') => `<div class="card kpi ${extra}"><div class="kpi-top"><span>${label}</span><span class="chip-ic ${tone}">${ic(icon)}</span></div><b data-count="${val}">0</b><small>${sub}</small>${series ? spark(series.map((x) => x.v), color) : ''}</div>`;
  el.innerHTML = `
    <div class="grid kpis" style="margin-bottom:16px">
      ${kpi('users', 'acc', 'Mijozlar', s.users, `${delta(sUsers)} <span>7 kun</span>`, sUsers, '#8b6cff')}
      ${kpi('trend', 'ok', 'Sotuvlar', s.paid, `${delta(sN)} <span>7 kun</span>`, sN, '#35d07f')}
      ${kpi('wallet', 'info', "So'm tushumi", s.uzs, `${delta(sU)} <span>7 kun</span>`, sU, '#5b9bff')}
      ${kpi('star', 'warn', 'Stars tushumi', s.stars, `${delta(sS)} <span>7 kun</span>`, sS, '#ffb84d')}
      ${kpi('clock', s.review ? 'warn' : 'ok', 'Chek kutmoqda', s.review, s.review ? '<span class="warn">Tekshirish kerak</span>' : "Hammasi joyida", null, '', s.review ? 'alert' : '')}
      ${kpi('phone', 'acc', 'Telefon ulagan', s.phones, `${s.users ? Math.round((s.phones / s.users) * 100) : 0}% mijozlar`, null, '')}
      ${kpi('link', 'info', 'Referallar', s.referrals, 'taklif qilingan do\'stlar', null, '')}
      ${kpi('wallet', 'ok', 'Mijozlar balansi', s.balances, "jami so'm", null, '')}
    </div>
    <div class="grid cols-2" style="margin-bottom:16px">
      <div class="card"><div class="card-h"><h3>So'nggi 30 kun</h3><div class="seg" id="seg">${Object.entries(METRIC).map(([k, v]) => `<button data-seg="${k}">${v[0]}</button>`).join('')}</div></div>
        <div class="total-line" id="chartTotal"></div><div class="chart" id="chart"></div></div>
      <div class="card"><div class="card-h"><h3>Tasdiq kutayotgan cheklar</h3>${s.review ? `<button class="btn sm" data-go="orders">Hammasi</button>` : ''}</div>
        ${d.pending.length ? d.pending.slice(0, 5).map(pendingRow).join('') : emptyState('Hammasi tekshirilgan', "Yangi cheklar shu yerda chiqadi")}</div>
    </div>
    <div class="grid cols-3">
      <div class="card"><div class="card-h"><h3>Eng ko'p sotilgan</h3></div>${s.perProduct.length ? s.perProduct.slice(0, 6).map((r) => `<div class="hbar-row"><span class="nm">${esc(names.get(r.product_id) || r.product_id)}</span><div class="hbar"><i style="width:${(Number(r.n) / topMax) * 100}%"></i></div><span class="v">${r.n}</span></div>`).join('') : emptyState("Hali sotuv yo'q")}</div>
      <div class="card"><div class="card-h"><h3>So'nggi buyurtmalar</h3><button class="btn sm" data-go="orders">Hammasi</button></div><div class="feed">${d.recent.length ? d.recent.map((o) => `<div class="feed-i" data-open-user="${o.user_id}" style="cursor:pointer">${avatar({ ...o, telegram_id: o.user_id })}<div class="t"><b>${esc(fullName(o))}</b><span>${esc(o.product_name)}</span></div><div class="r">${money(o)}<small>${pill(o.status)}</small></div></div>`).join('') : emptyState("Buyurtma yo'q")}</div></div>
      <div class="card"><div class="card-h"><h3>Eng faol taklif qiluvchilar</h3></div><div class="feed">${d.inviters.length ? d.inviters.map((u) => `<div class="feed-i" data-open-user="${u.telegram_id}" style="cursor:pointer">${avatar(u)}<div class="t"><b>${esc(fullName(u))}</b><span>${u.username ? '@' + esc(u.username) : 'ID ' + u.telegram_id}</span></div><div class="r">${u.n} ta<small>${fmt(u.earned)} so'm</small></div></div>`).join('') : emptyState("Hali referal yo'q", "Do'stlarini taklif qilganlar shu yerda")}</div></div>
    </div>`;
  renderChart(); animateCounts(el);
}
function pendingRow(o) {
  return `<div class="pend"><div class="th" data-receipt="${o.id}">${o.has_receipt ? `<img loading="lazy" data-fb="1" alt="" src="${BASE}/api/receipt/${o.id}">` : ic('image')}</div>
    <div class="t"><b>${esc(fullName(o))}</b><span>${esc(o.product_name)} · ${money(o)} · ${ago(o.created_at)}</span></div>
    <div class="act"><button class="btn sm good" title="Tasdiqlash" data-oact="approve:${o.id}">${ic('check')}</button><button class="btn sm danger" title="Rad etish" data-oact="reject:${o.id}">${ic('x')}</button></div></div>`;
}

// ---------- users ----------
let uTimer;
async function users(el) {
  const { q, page } = st.users;
  const d = await api(`/users?q=${encodeURIComponent(q)}&page=${page}`);
  el.innerHTML = `<div class="toolbar"><label class="gsearch grow" style="width:auto">${ic('search')}<input id="uq" placeholder="Ism, @username, telefon yoki ID" value="${esc(q)}" autocomplete="off"></label><span class="muted">${fmt(d.total)} ta mijoz</span></div>
    <div class="tbl"><div class="tbl-scroll"><table><thead><tr><th>Mijoz</th><th>Telefon</th><th class="num">Balans</th><th class="num">Xaridlar</th><th class="num">Referal</th><th>Qo'shildi</th></tr></thead><tbody>
    ${d.rows.map((r) => `<tr class="click" data-open-user="${r.telegram_id}"><td>${who(r)}</td><td>${r.phone ? `${esc(r.phone)} ${r.phone_verified ? `<span class="ok" title="Tasdiqlangan">${ic('check')}</span>` : ''}` : '<span class="dim">—</span>'}</td><td class="num"><b>${fmt(r.balance_uzs)}</b></td><td class="num">${r.purchases_count}</td><td class="num">${r.referrals_count}</td><td class="muted">${ago(epoch(r.created_at))} ${r.is_blocked ? '<span class="tag bad">blok</span>' : ''}${r.is_admin ? '<span class="tag acc">admin</span>' : ''}</td></tr>`).join('') || `<tr><td colspan="6">${emptyState('Mijoz topilmadi', "Boshqa so'z bilan urinib ko'ring")}</td></tr>`}
    </tbody></table></div></div>${pager(d.page, d.total, d.per, 'users')}`;
  const inp = $('#uq');
  inp.addEventListener('input', () => { clearTimeout(uTimer); uTimer = setTimeout(() => { st.users = { q: inp.value.trim(), page: 1 }; show('users').then(() => { const n = $('#uq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 380); });
}

// drawer
let dstate = null;
function closeDrawer() { $('#drawer').hidden = true; dstate = null; }
$('#dclose').addEventListener('click', closeDrawer);
$('#drawer .scrim').addEventListener('click', closeDrawer);
async function openUser(id, tab = 'info') {
  $('#drawer').hidden = false; $('#dbody').innerHTML = `<div style="padding:30px">${skeleton(70, 4)}</div>`;
  const [d, prods] = await Promise.all([api(`/users/${id}`), productsCache.length ? productsCache : api('/products')]);
  productsCache = prods; dstate = { id, d, tab };
  renderDrawer();
}
function renderDrawer() {
  const { id, d, tab } = dstate; const p = d.profile; const u = d.user;
  const tabs = [['info', 'Umumiy'], ['orders', `Buyurtmalar (${d.orders.length})`], ['balance', 'Balans'], ['refs', `Referal (${d.refs.length})`]];
  let body = '';
  if (tab === 'info') {
    body = `<h4>Ma'lumotlar</h4><dl class="kv"><dt>Telegram ID</dt><dd>${p.telegram_id}<button class="icon-btn sm" data-copy="${p.telegram_id}" title="Nusxalash">${ic('copy')}</button></dd>
      <dt>Telefon</dt><dd>${p.phone ? esc(p.phone) + (p.phone_verified ? ` <span class="tag ok">tasdiqlangan</span>` : '') : '<span class="dim">ulanmagan</span>'}</dd>
      <dt>Referal kodi</dt><dd><code>${esc(p.referral_code)}</code></dd>${u.referred_by ? `<dt>Taklif qilgan</dt><dd><a href="#" data-open-user="${u.referred_by}" style="color:var(--acc)">${u.referred_by}</a></dd>` : ''}
      <dt>Qo'shildi</dt><dd>${dt(epoch(p.created_at))}</dd><dt>Oxirgi faollik</dt><dd>${ago(epoch(p.last_seen))}</dd></dl>
      <h4>Balansni o'zgartirish</h4>
      <form id="balform" class="inline-form" data-uid="${id}"><input name="delta" placeholder="+50000 yoki -20000" inputmode="numeric" required><input name="note" placeholder="Izoh (ixtiyoriy)"><button class="btn primary">Saqlash</button></form>
      <div class="quick">${[10000, 50000, 100000, -10000].map((v) => `<button class="btn sm" type="button" data-quick="${v}">${v > 0 ? '+' : ''}${fmt(v)}</button>`).join('')}</div>
      <h4>Plagin sovg'a qilish</h4>
      <form id="grantform" class="inline-form" data-uid="${id}"><select name="product">${productsCache.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select><button class="btn">${ic('gift')}Berish va yuborish</button></form>
      <h4>Holat</h4><button class="btn ${u.is_blocked ? 'good' : 'danger'}" data-block="${u.is_blocked ? 0 : 1}">${ic('ban')}${u.is_blocked ? 'Blokdan chiqarish' : 'Bloklash'}</button>`;
  } else if (tab === 'orders') {
    body = d.orders.length ? d.orders.map((o) => `<div class="list-i"><div class="l"><b>${esc(o.product_name)}</b><span>${pid(o)} · ${method(o.method)} · ${dt(o.created_at)}</span></div><div class="r">${money(o)}<small>${pill(o.status)}</small></div></div>`).join('') : emptyState("Buyurtma yo'q");
  } else if (tab === 'balance') {
    body = `<div class="list-i" style="background:var(--acc-bg)"><div class="l"><b>Hozirgi balans</b></div><div class="r" style="font-size:18px">${fmt(p.balance_uzs)} so'm</div></div>`
      + (d.tx.length ? d.tx.map((t) => `<div class="list-i"><div class="l"><b>${esc({ topup: "To'ldirish", referral: 'Referal bonus', purchase: 'Xarid', refund: 'Qaytarish', admin: 'Admin' }[t.type] || t.type)}</b><span>${esc(t.note || '')} · ${dt(t.created_at)}</span></div><div class="r ${t.delta > 0 ? 'ok' : 'bad'}">${t.delta > 0 ? '+' : ''}${fmt(t.delta)}<small>qoldiq ${fmt(t.balance_after)}</small></div></div>`).join('') : emptyState("Harakat yo'q"));
  } else {
    body = `<div class="list-i" style="background:var(--acc-bg)"><div class="l"><b>Jami daromad</b><span>${p.referrals_count} ta taklif</span></div><div class="r">${fmt(p.referral_earned)} so'm</div></div>`
      + (d.refs.length ? d.refs.map((r) => `<div class="list-i" data-open-user="${r.telegram_id}" style="cursor:pointer"><div class="l">${who(r)}</div><div class="r">${fmt(r.total_bonus)} so'm</div></div>`).join('') : emptyState("Hali hech kimni taklif qilmagan"));
  }
  $('#dbody').innerHTML = `<div class="dh">${avatar({ ...p }, 'lg')}<div><h2>${esc(fullName(p))}</h2><div class="muted">${p.username ? '@' + esc(p.username) : 'username yo\'q'} ${u.is_blocked ? '<span class="tag bad">bloklangan</span>' : ''}${u.is_admin ? '<span class="tag acc">admin</span>' : ''}</div></div></div>
    <div class="dstats"><div class="dstat"><span>Balans</span><b>${fmt(p.balance_uzs)}</b></div><div class="dstat"><span>Xaridlar</span><b>${p.purchases_count}</b></div><div class="dstat"><span>Referal</span><b>${p.referrals_count}</b></div></div>
    <div class="tabs">${tabs.map(([k, l]) => `<button class="${k === tab ? 'on' : ''}" data-dtab="${k}">${l}</button>`).join('')}</div><div class="dsec">${body}</div>`;
}

// ---------- orders ----------
function ordersTable(rows) {
  return `<div class="tbl"><div class="tbl-scroll"><table><thead><tr><th>To'lov ID</th><th>Mijoz</th><th>Mahsulot</th><th>Usul</th><th class="num">Summa</th><th>Holat</th><th>Vaqt</th><th></th></tr></thead><tbody>
  ${rows.map((o) => `<tr><td>${pid(o)}</td><td class="click" data-open-user="${o.user_id}">${who(o)}</td><td>${esc(o.product_name)}</td><td>${method(o.method)}</td><td class="num"><b>${money(o)}</b></td><td>${pill(o.status)}</td><td class="muted" title="${dt(o.paid_at || o.created_at)}">${ago(o.paid_at || o.created_at)}</td>
  <td><div class="row-act">${o.has_receipt ? `<button class="btn sm" data-receipt="${o.id}" title="Chekni ko'rish">${ic('image')}Chek</button>` : ''}
  ${o.status === 'review' ? `<button class="btn sm good" data-oact="approve:${o.id}" title="Tasdiqlash">${ic('check')}</button><button class="btn sm danger" data-oact="reject:${o.id}" title="Rad etish">${ic('x')}</button>` : ''}
  ${o.status === 'paid' ? `<button class="icon-btn sm" data-oact="redeliver:${o.id}" title="Faylni qayta yuborish">${ic('send')}</button>` : ''}
  ${o.status === 'paid' && o.method === 'stars' ? `<button class="icon-btn sm" data-oact="refund:${o.id}" title="Stars qaytarish">${ic('undo')}</button>` : ''}</div></td></tr>`).join('') || `<tr><td colspan="8">${emptyState("Buyurtma yo'q")}</td></tr>`}
  </tbody></table></div></div>`;
}
async function orders(el) {
  const { status, page, q } = st.orders;
  const d = await api(`/orders?status=${encodeURIComponent(status)}&q=${encodeURIComponent(q)}&page=${page}`);
  const filters = [['', 'Hammasi'], ['review', 'Tekshiruvda'], ['paid', "To'langan"], ['awaiting_receipt', 'Chek kutilmoqda'], ['pending', 'Kutilmoqda'], ['cancelled', 'Bekor qilingan'], ['rejected', 'Rad etilgan'], ['refunded', 'Qaytarilgan']];
  el.innerHTML = `<div class="toolbar"><label class="gsearch grow" style="width:auto">${ic('search')}<input id="oq" placeholder="To'lov ID (P-XXXXXXXX), mijoz yoki ID" value="${esc(q)}" autocomplete="off"></label></div>
    <div class="toolbar"><div class="chips">${filters.map(([k, l]) => `<button data-ost="${k}" class="${k === status ? 'on' : ''}">${l}</button>`).join('')}</div></div>${ordersTable(d.rows)}${pager(d.page, d.total, d.per, 'orders')}`;
  const inp = $('#oq');
  inp.addEventListener('input', () => { clearTimeout(uTimer); uTimer = setTimeout(() => { st.orders = { ...st.orders, q: inp.value.trim(), page: 1 }; show('orders').then(() => { const n = $('#oq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 380); });
}

// ---------- products ----------
async function products(el) {
  const list = await api('/products'); productsCache = list;
  el.innerHTML = `<div class="toolbar"><span class="muted">${list.length} ta mahsulot · o'zgartirgach "Saqlash" tugmasi yonadi</span></div><div class="grid pgrid">
  ${list.map((p) => `<div class="card pc" data-pid="${esc(p.id)}"><div class="pc-h"><div class="pc-img" style="background-image:url('/media/${esc(p.id)}.jpg?v=${p.size}')"></div><div><b>${esc(p.name)}</b><small>${esc(p.category)} · v${esc(p.version)} · ${mb(p.size)}</small><div style="margin-top:4px;font-size:12px">${p.available ? `<span class="ok"><i class="dot ok"></i>sotuvga tayyor</span>` : `<span class="bad"><i class="dot bad"></i>do'konda ko'rinmaydi</span>`}</div></div></div>
  <div class="pc-f"><label class="field"><span>Stars</span><input name="stars" type="number" min="1" value="${p.price_stars}"></label><label class="field"><span>So'm</span><input name="uzs" type="number" min="1000" step="1000" value="${p.price_uzs}"></label></div>
  <div class="pc-foot"><label class="switch"><input name="active" type="checkbox" ${p.active ? 'checked' : ''}><i></i>Sotuvda</label><button class="btn primary sm" data-psave="${esc(p.id)}" disabled>Saqlash</button></div></div>`).join('')}</div>`;
}

// ---------- settings ----------
const bubbleText = (t) => esc(t).replace(/&lt;(\/?)(b|i|u|s|code|blockquote)&gt;/g, '<$1$2>');
async function settings(el) {
  const s = await api('/settings');
  el.innerHTML = `<form id="sform" class="two"><div class="card"><h3>Karta orqali to'lov</h3><p class="muted" style="margin:4px 0 0">Mijozga to'lov bosqichida ko'rsatiladi. Bo'sh qoldirsangiz karta to'lovi o'chadi.</p>
      <label class="field"><span>Rekvizitlar</span><textarea name="card_text" id="cardText" placeholder="Karta: 8600 0000 0000 0000&#10;Egasi: Ism Familiya">${esc(s.card_text)}</textarea></label>
      <h3 style="margin-top:24px">Referal dasturi</h3><p class="muted" style="margin:4px 0 12px">Do'st xarid qilganda taklif qiluvchi balansiga tushadigan foiz.</p>
      <div class="range"><input type="range" name="referral_percent" id="refRange" min="0" max="50" value="${s.referral_percent}"><output id="refOut">${s.referral_percent}%</output></div>
      <div style="margin-top:20px"><button class="btn primary">Saqlash</button></div></div>
    <div><div class="muted" style="margin:0 0 8px;font-weight:600">Mijoz ko'radigan ko'rinish</div><div class="bubble-wrap"><div class="bubble" id="cardPrev"></div></div></div></form>`;
  const prev = () => { const t = $('#cardText').value.trim(); $('#cardPrev').innerHTML = `💳 <b>Karta orqali to'lov</b>\n\n<blockquote>${t ? esc(t) : '<i>Karta o\'chiq - mijozga ko\'rinmaydi</i>'}</blockquote>\n\n<b>Qanday to'lanadi:</b>\n1️⃣ Kartaga summani o'tkazing\n2️⃣ <b>Chek rasmini</b> shu chatga yuboring\n3️⃣ Admin tasdiqlaydi - fayl avtomatik keladi`; };
  $('#cardText').addEventListener('input', prev); prev();
  $('#refRange').addEventListener('input', (e) => { $('#refOut').textContent = e.target.value + '%'; });
}

// ---------- broadcast ----------
let bcTimer;
async function broadcast(el) {
  const total = (await api('/dashboard')).stats.users;
  el.innerHTML = `<form id="bform" class="two"><div class="card"><div class="card-h"><h3>Yangi xabar</h3><span class="muted">${fmt(total)} ta qabul qiluvchi</span></div>
    <div class="fmt-bar"><button type="button" class="btn sm" data-fmt="b"><b>B</b></button><button type="button" class="btn sm" data-fmt="i"><i>I</i></button><button type="button" class="btn sm" data-fmt="blockquote">❝ Iqtibos</button><button type="button" class="btn sm" data-fmt="code">&lt;/&gt;</button></div>
    <textarea name="text" id="bText" style="min-height:200px" maxlength="4000" placeholder="Xabar matni…" required></textarea>
    <div class="row-act" style="justify-content:space-between;margin-top:12px"><span class="muted" id="bCount">0 / 4000</span><button class="btn primary">${ic('send')}Hammaga yuborish</button></div>
    <div id="bProg" hidden><div class="prog"><i id="bBar" style="width:0"></i></div><p class="muted" id="bStat" style="margin:8px 0 0"></p></div></div>
    <div><div class="muted" style="margin:0 0 8px;font-weight:600">Ko'rinishi</div><div class="bubble-wrap"><div class="bubble" id="bPrev"><i class="dim">Matn shu yerda ko'rinadi…</i></div></div></div></form>`;
  const t = $('#bText');
  const upd = () => { $('#bCount').textContent = `${t.value.length} / 4000`; $('#bPrev').innerHTML = t.value.trim() ? bubbleText(t.value) : '<i class="dim">Matn shu yerda ko\'rinadi…</i>'; };
  t.addEventListener('input', upd);
  clearInterval(bcTimer);
  const b = await api('/broadcast').catch(() => null);
  if (b?.running) watchBroadcast();
}
async function watchBroadcast() {
  clearInterval(bcTimer);
  const tick = async () => {
    const b = await api('/broadcast').catch(() => null); const bar = $('#bBar');
    if (!b || !bar) return clearInterval(bcTimer);
    $('#bProg').hidden = false; bar.style.width = (b.total ? ((b.sent + b.failed) / b.total) * 100 : 0) + '%';
    $('#bStat').textContent = `${b.running ? 'Yuborilmoqda…' : 'Tugadi ✓'} ${b.sent} yuborildi · ${b.failed} xato · jami ${b.total}`;
    if (!b.running) clearInterval(bcTimer);
  };
  bcTimer = setInterval(tick, 1200); tick();
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const t = e.target;
  let x;
  if ((x = t.closest('[data-pg]'))) { const [k, p] = x.dataset.pg.split(':'); st[k].page = Math.max(1, Number(p)); return show(view); }
  if ((x = t.closest('[data-go]'))) return show(x.dataset.go);
  if ((x = t.closest('[data-seg]'))) { chartState.metric = x.dataset.seg; return renderChart(); }
  if ((x = t.closest('[data-ost]'))) { st.orders = { ...st.orders, status: x.dataset.ost, page: 1 }; return show('orders'); }
  if ((x = t.closest('[data-receipt]'))) { $('#lbimg').src = `${BASE}/api/receipt/${encodeURIComponent(x.dataset.receipt)}`; $('#lightbox').hidden = false; return; }
  if (t.closest('#lightbox')) { $('#lightbox').hidden = true; return; }
  if ((x = t.closest('[data-copy]'))) { try { await navigator.clipboard.writeText(x.dataset.copy); toast('Nusxalandi'); } catch { toast(x.dataset.copy); } return; }
  if ((x = t.closest('[data-open-user]'))) { e.preventDefault(); return act(() => openUser(x.dataset.openUser)); }
  if ((x = t.closest('[data-dtab]'))) { dstate.tab = x.dataset.dtab; return renderDrawer(); }
  if ((x = t.closest('[data-quick]'))) { const f = $('#balform'); f.delta.value = x.dataset.quick; f.delta.focus(); return; }
  if ((x = t.closest('[data-fmt]'))) {
    const ta = $('#bText'); const tag = x.dataset.fmt; const [a, b] = [ta.selectionStart, ta.selectionEnd];
    ta.setRangeText(`<${tag}>${ta.value.slice(a, b) || 'matn'}</${tag}>`, a, b, 'end'); ta.dispatchEvent(new Event('input')); ta.focus(); return;
  }
  if ((x = t.closest('[data-block]'))) {
    const block = x.dataset.block === '1';
    if (!(await confirmDlg(block ? 'Bloklashmi?' : 'Blokdan chiqarasizmi?', block ? "Foydalanuvchi botdan foydalana olmaydi." : 'Foydalanuvchi yana botdan foydalana oladi.', block ? 'Bloklash' : 'Chiqarish', block))) return;
    if (await act(() => api(`/users/${dstate.id}/block`, { blocked: block }), 'Bajarildi')) openUser(dstate.id, 'info');
    return;
  }
  if ((x = t.closest('[data-oact]'))) {
    const [a, id] = x.dataset.oact.split(':');
    const cfg = { approve: ['Chekni tasdiqlaysizmi?', 'Fayl foydalanuvchiga darhol yuboriladi.', 'Tasdiqlash', false], reject: ['Chekni rad etasizmi?', "Foydalanuvchiga qayta chek yuborish so'raladi.", 'Rad etish', true], refund: ['Stars qaytarilsinmi?', "Mablag' foydalanuvchiga qaytariladi.", 'Qaytarish', true], redeliver: ['Fayl qayta yuborilsinmi?', 'Foydalanuvchiga fayl yana jo\'natiladi.', 'Yuborish', false] }[a];
    if (!(await confirmDlg(`#${id}: ${cfg[0]}`, cfg[1], cfg[2], cfg[3]))) return;
    x.disabled = true;
    const r = await act(() => api(`/orders/${id}/${a}`, {}), 'Bajarildi');
    if (r) { show(view); pollBadge(); } else x.disabled = false;
    return;
  }
  if ((x = t.closest('[data-psave]'))) {
    const card = x.closest('.pc');
    const r = await act(() => api(`/products/${x.dataset.psave}`, { price_stars: card.querySelector('[name=stars]').value, price_uzs: card.querySelector('[name=uzs]').value, active: card.querySelector('[name=active]').checked }), 'Saqlandi');
    if (r) x.disabled = true;
  }
});
document.addEventListener('input', (e) => { const c = e.target.closest('.pc'); if (c) c.querySelector('[data-psave]').disabled = false; });
document.addEventListener('change', (e) => { const c = e.target.closest('.pc'); if (c) c.querySelector('[data-psave]').disabled = false; });
document.addEventListener('error', (e) => { const i = e.target; if (i.tagName === 'IMG' && i.dataset.fb) i.replaceWith(Object.assign(document.createElement('span'), { innerHTML: ic('image') })); }, true);

document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (f.id === 'loginForm') return;
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(f));
  if (f.id === 'balform') {
    const r = await act(() => api(`/users/${f.dataset.uid}/balance`, { delta: fd.delta, note: fd.note }), 'Balans yangilandi');
    if (r) openUser(f.dataset.uid, 'info');
  } else if (f.id === 'grantform') {
    if (!(await confirmDlg('Plagin sovg\'a qilinsinmi?', 'Fayl bepul beriladi va foydalanuvchiga botda yuboriladi.', 'Berish'))) return;
    const r = await act(() => api(`/users/${f.dataset.uid}/grant`, { product: fd.product }));
    if (r) { toast(r.delivered ? 'Berildi va yuborildi' : 'Berildi, lekin yuborilmadi (mijoz botni boshlaganmi?)', !r.delivered); openUser(f.dataset.uid, 'orders'); }
  } else if (f.id === 'sform') {
    await act(() => api('/settings', { card_text: fd.card_text, referral_percent: fd.referral_percent }), 'Saqlandi');
  } else if (f.id === 'bform') {
    if (!(await confirmDlg('Xabar yuborilsinmi?', "Xabar barcha mijozlarga yuboriladi. Bekor qilib bo'lmaydi.", 'Yuborish'))) return;
    if (await act(() => api('/broadcast', { text: fd.text }), 'Yuborish boshlandi')) watchBroadcast();
  }
});

// ---------- boot ----------
(async () => { try { await api('/me'); await enter(); } catch { showLogin(); } })();
