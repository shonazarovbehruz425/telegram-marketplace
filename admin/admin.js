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
const clean = (s) => String(s ?? '').normalize('NFKC')
  .replace(/([\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}])[\p{M}\p{Cf}]+/gu, '$1')   // decorations stuck to Latin/Cyrillic/Greek letters
  .replace(/\p{M}{2,}/gu, '').replace(/\s+/g, ' ').trim();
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
  orders: ['Buyurtmalar', 'Cheklarni tekshiring va to\'lovlarni boshqaring'], analytics: ['Analitika', "Mijozlar qayerga kirib, nimani bosib, qayerdan chiqib ketayotgani"], promos: ['Promokodlar', "Stars yoki so'm sovg'a qiluvchi kodlar"], payments: ["To'lovlar tarixi", "Barcha to'lovlar, Stars to'ldirishlar, bonuslar va qaytarishlar"], products: ['Mahsulotlar', 'Narx va ko\'rinishni boshqaring'],
  broadcast: ['Xabar yuborish', 'Barcha mijozlarga bir vaqtda'], settings: ['Sozlamalar', 'Karta rekvizitlari va referal dasturi'],
};
let view = 'dash';
const stAn = { days: 7 };
const st = { users: { q: '', page: 1 }, orders: { status: '', page: 1, q: '' }, payments: { type: '', cur: '', page: 1, q: '' } };
let productsCache = [];

// ---------- infra ----------
async function api(path, body) {
  const opt = { credentials: 'same-origin', headers: {} };
  if (body !== undefined) { opt.method = 'POST'; opt.headers['content-type'] = 'application/json'; opt.headers['x-admin'] = '1'; opt.body = JSON.stringify(body); }
  const r = await fetch(`${BASE}/api${path}`, opt);
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && d.error === 'auth') { showLogin(); throw new Error('Sessiya tugadi'); }
  if (!r.ok) throw Object.assign(new Error(d.error || `Xato ${r.status}`), { field: d.field });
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
async function enter() {
  $('#login').hidden = true; $('#app').hidden = false; await show(view); pollBadge();
  // uploads on Render's temporary disk vanish at the next deploy: say so loudly instead of letting products lose their files
  api('/me').then((m) => { const w = $('#warnbar'); w.hidden = !m.ephemeral; if (m.ephemeral) w.innerHTML = `${ic('x')}<span><b>Fayllar vaqtinchalik diskda saqlanyapti.</b> Render qayta ishga tushganda yangi yuklangan video va ZIP fayllar yo'qoladi. Render → Environment bo'limida <code>R2_ACCOUNT_ID</code>, <code>R2_ACCESS_KEY_ID</code>, <code>R2_SECRET_ACCESS_KEY</code>, <code>R2_BUCKET_NAME</code> ni to'g'ri kiriting.</span>`; }).catch(() => {});
}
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
$('#nav').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { show(b.dataset.v); document.body.classList.remove('nav-open'); } });
// phone: the menu is a slide-in panel
$('#menuBtn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
$('#navScrim').addEventListener('click', () => document.body.classList.remove('nav-open'));
// phone: tables turn into cards, every cell needs its column name
function labelTables(root) {
  root.querySelectorAll('.tbl table').forEach((t) => {
    const heads = [...t.querySelectorAll('thead th')].map((h) => h.textContent.trim());
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => { if (heads[i] && td.getAttribute('data-label') !== heads[i]) td.setAttribute('data-label', heads[i]); }));
  });
}
new MutationObserver(() => labelTables($('#view'))).observe($('#view'), { childList: true, subtree: true });
$('#gs').addEventListener('keydown', (e) => { if (e.key === 'Enter') { st.users = { q: e.target.value.trim(), page: 1 }; show('users'); } });
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !$('#app').hidden) { e.preventDefault(); $('#gs').focus(); }
  if (e.key === 'Escape') { if (document.body.classList.contains('nav-open')) { document.body.classList.remove('nav-open'); return; } if (!$('#dlg').hidden) return $('#dlgNo').click(); if (!$('#pmodal').hidden) { $('#pmodal').hidden = true; return; } if (!$('#lightbox').hidden) return closeLightbox(); if (ed) return void tryCloseEditor(); closeDrawer(); }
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
  try { await ({ dash, analytics, users, orders, payments, promos, products, settings, broadcast }[v])(el); }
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
      ${kpi('star', 'warn', 'Stars hisoblar', s.star_wallets || 0, "mijozlar hisobidagi ⭐ jami", null, '')}
      ${kpi('star', 'acc', "Stars to'ldirishlar", s.star_topups || 0, `${fmt(s.star_topup_n || 0)} ta to'ldirish`, null, '')}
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
    <div class="tbl"><div class="tbl-scroll"><table><thead><tr><th>Mijoz</th><th>Telefon</th><th class="num">Balans (so'm)</th><th class="num">Stars hisob</th><th class="num">Xaridlar</th><th class="num">Referal</th><th>Qo'shildi</th></tr></thead><tbody>
    ${d.rows.map((r) => `<tr class="click" data-open-user="${r.telegram_id}"><td>${who(r)}</td><td>${r.phone ? `${esc(r.phone)} ${r.phone_verified ? `<span class="ok" title="Tasdiqlangan">${ic('check')}</span>` : ''}` : '<span class="dim">—</span>'}</td><td class="num"><b>${fmt(r.balance_uzs)}</b>${srcChips(r.src?.uzs)}</td><td class="num">${r.balance_stars ? `<b class="starv">⭐ ${fmt(r.balance_stars)}</b>${srcChips(r.src?.stars)}` : '<span class="dim">0</span>'}</td><td class="num">${r.purchases_count}</td><td class="num">${r.referrals_count}</td><td class="muted">${ago(epoch(r.created_at))} ${r.is_blocked ? '<span class="tag bad">blok</span>' : ''}${r.is_admin ? '<span class="tag acc">admin</span>' : ''}</td></tr>`).join('') || `<tr><td colspan="7">${emptyState('Mijoz topilmadi', "Boshqa so'z bilan urinib ko'ring")}</td></tr>`}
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
      <dt>Til</dt><dd>${({ uz: "🇺🇿 O'zbekcha", en: '🇬🇧 English', ru: '🇷🇺 Русский' })[u.lang] || esc(u.lang || '-')}</dd>
      <dt>Referal kodi</dt><dd><code>${esc(p.referral_code)}</code></dd>${u.referred_by ? `<dt>Taklif qilgan</dt><dd><a href="#" data-open-user="${u.referred_by}" style="color:var(--acc)">${u.referred_by}</a></dd>` : ''}
      <dt>Qo'shildi</dt><dd>${dt(epoch(p.created_at))}</dd><dt>Oxirgi faollik</dt><dd>${ago(epoch(p.last_seen))}</dd></dl>
      <h4>Balansni o'zgartirish</h4>
      <form id="balform" class="inline-form" data-uid="${id}"><select name="cur" id="balcur"><option value="UZS">So'm</option><option value="XTR">⭐ Stars</option></select><input name="delta" placeholder="+50000 yoki -20000" inputmode="numeric" required><input name="note" placeholder="Izoh (ixtiyoriy)"><button class="btn primary">Saqlash</button></form>
      <label class="bc-silent paidchk"><input type="checkbox" form="balform" name="paid" id="balpaid"> Mijoz kartaga o'tkazma qildi <em class="muted">(tushum sifatida hisoblanadi; belgilanmasa - sovg'a/tuzatish, tushumga kirmaydi)</em></label>
      <div class="quick" id="quickUzs">${[10000, 50000, 100000, -10000].map((v) => `<button class="btn sm" type="button" data-quick="${v}">${v > 0 ? '+' : ''}${fmt(v)}</button>`).join('')}</div>
      <div class="quick" id="quickXtr" hidden>${[50, 100, 500, -50].map((v) => `<button class="btn sm" type="button" data-quick="${v}">${v > 0 ? '+' : ''}${fmt(v)} ⭐</button>`).join('')}</div>
      <h4>Plagin sovg'a qilish</h4>
      <form id="grantform" class="inline-form" data-uid="${id}"><select name="product">${productsCache.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select><button class="btn">${ic('gift')}Berish va yuborish</button></form>
      <h4>Holat</h4><button class="btn ${u.is_blocked ? 'good' : 'danger'}" data-block="${u.is_blocked ? 0 : 1}">${ic('ban')}${u.is_blocked ? 'Blokdan chiqarish' : 'Bloklash'}</button>`;
  } else if (tab === 'orders') {
    body = d.orders.length ? d.orders.map((o) => `<div class="list-i"><div class="l"><b>${esc(o.product_name)}</b><span>${pid(o)} · ${method(o.method)} · ${dt(o.created_at)}</span></div><div class="r">${money(o)}<small>${pill(o.status)}</small></div></div>`).join('') : emptyState("Buyurtma yo'q");
  } else if (tab === 'balance') {
    const tm = (t) => (t.currency === 'XTR' ? `⭐ ${fmt(Math.abs(t.delta))}` : `${fmt(Math.abs(t.delta))} so'm`);
    body = `<div class="list-i" style="background:var(--acc-bg)"><div class="l"><b>Balans</b><span>so'm hisob</span>${srcChips(d.src?.uzs)}</div><div class="r" style="font-size:18px">${fmt(p.balance_uzs)} so'm</div></div>
      <div class="list-i" style="background:var(--warn-bg)"><div class="l"><b>Stars hisob</b><span>hozirgi hisob qayerdan kelgan</span>${srcChips(d.src?.stars)}</div><div class="r" style="font-size:18px">⭐ ${fmt(p.balance_stars)}</div></div>`
      + (d.tx.length ? d.tx.map((t) => `<div class="list-i"><div class="l"><b>${t.currency === 'XTR' ? '⭐ ' : ''}${t.paid_real ? '💳 ' : ''}${esc({ topup: "To'ldirish", referral: 'Referal bonus', purchase: 'Xarid', refund: 'Qaytarish', admin: 'Admin', promo: 'Promokod' }[t.type] || t.type)}</b><span>${esc(t.note || '')} · ${dt(t.created_at)}</span>${t.type === 'topup' && t.has_charge ? `<button class="btn sm" style="margin-top:6px" data-rtopup="${t.id}">↩ Telegram orqali qaytarish</button>` : ''}</div><div class="r ${t.delta > 0 ? 'ok' : 'bad'}">${t.delta > 0 ? '+' : '-'}${tm(t)}<small>qoldiq ${fmt(t.balance_after)}${t.currency === 'XTR' ? ' ⭐' : ''}</small></div></div>`).join('') : emptyState("Harakat yo'q"));
  } else {
    body = `<div class="list-i" style="background:var(--acc-bg)"><div class="l"><b>Jami daromad</b><span>${p.referrals_count} ta taklif</span></div><div class="r">${fmt(p.referral_earned)} so'm</div></div>`
      + (d.refs.length ? d.refs.map((r) => `<div class="list-i" data-open-user="${r.telegram_id}" style="cursor:pointer"><div class="l">${who(r)}</div><div class="r">${fmt(r.total_bonus)} so'm</div></div>`).join('') : emptyState("Hali hech kimni taklif qilmagan"));
  }
  $('#dbody').innerHTML = `<div class="dh">${avatar({ ...p }, 'lg')}<div><h2>${esc(fullName(p))}</h2><div class="muted">${p.username ? '@' + esc(p.username) : 'username yo\'q'} ${u.is_blocked ? '<span class="tag bad">bloklangan</span>' : ''}${u.is_admin ? '<span class="tag acc">admin</span>' : ''}</div></div></div>
    <div class="dstats"><div class="dstat"><span>Balans (so'm)</span><b>${fmt(p.balance_uzs)}</b></div><div class="dstat star"><span>Stars hisob</span><b>⭐ ${fmt(p.balance_stars)}</b></div><div class="dstat"><span>Xaridlar</span><b>${p.purchases_count}</b></div><div class="dstat"><span>Referal</span><b>${p.referrals_count}</b></div></div>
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

// ---------- analytics: where customers go, what they tap, where they leave ----------
const AN_SCREEN = { catalog: 'Katalog', mine: 'Xaridlarim', 'profile:acc': 'Profil · Hisob', 'profile:hist': 'Profil · Tarix', 'profile:ref': 'Profil · Referal', 'profile:help': 'Profil · Yordam', profile: 'Profil' };
const AN_PAYOPT = { stars: 'Telegram Stars', wallet: 'Stars hisobidan', balance: "So'm balans", card: 'Karta orqali' };
const AN_LANG = { uz: "O'zbekcha", en: 'English', ru: 'Русский' };
const AN_FAQ = ['Plagin nima?', "Plaginni qanday o'rnataman?", 'Qaysi AI agentlar bilan ishlaydi?', "To'lovni qanday qilaman?", 'Karta bilan to\'lasam fayl qachon keladi?', "To'lov ID nima?",
  "Faylni yo'qotib qo'ysam?", 'Referal dasturi', "Balansni qanday to'ldiraman?", 'Promokod nima?', 'Long / Shorts / Moslashuvchan nima?', 'Namuna video nima uchun?', 'Telefon raqam nima uchun?'];
const AN_BTN = { pg: 'Katalog sahifasi', p: 'Plagin kartasi', bs: 'Stars bilan sotib olish', bb: "So'm balans bilan", bw: 'Stars hisobidan', bc: 'Karta orqali', dl: 'Faylni qayta olish', dm: 'Xaridlardan fayl', my: 'Xaridlarim',
  pf: 'Profil', refs: 'Referallar', about: 'Plagin nima?', tu: "Stars to'ldirish", pm: 'Promokod', ph: 'Telefon raqam', lg: 'Til tanlash', ls: "Tilni o'zgartirish", home: 'Bosh sahifa', mb: 'Xaridlarga qaytish', na: 'Sotuvda yo\'q plagin' };
// where a balance came from: chips under the number (a single source shows just its name)
const SRC = { pay: ["💳 To'lov", 'ok'], promo: ['🎁 Promokod', 'warn'], admin: ['🛠 Admin', 'acc'], referral: ['🤝 Referal', 'info'], refund: ['↩ Qaytarilgan', 'bad'], other: ['Boshqa', 'dim'] };
const srcChips = (list, unit = '') => (list && list.length
  ? `<div class="srcs">${list.map((x) => `<span class="src ${SRC[x.k][1]}" title="${fmt(x.n)}${unit}">${SRC[x.k][0]}${list.length > 1 ? ` ${fmt(x.n)}` : ''}</span>`).join('')}</div>` : '');
const pctOf = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);
const pf = (v) => `${String(v).replace('.', ',')}%`;
function anBars(rows, { color = 'var(--acc)', empty = "Hali ma'lumot yo'q" } = {}) {
  if (!rows.length) return `<div class="muted" style="padding:14px 4px">${empty}</div>`;
  const max = Math.max(...rows.map((r) => r.pct), 1);
  return `<div class="an-bars">${rows.map((r) => `<div class="an-row"><div class="an-l" title="${esc(r.label)}">${r.label}</div><div class="an-t"><i style="width:${Math.max(2, (r.pct / max) * 100)}%;background:${r.color || color}"></i></div><div class="an-v"><b>${pf(r.pct)}</b><span>${fmt(r.n)}</span></div></div>`).join('')}</div>`;
}
async function analytics(el) {
  const [d, prods] = await Promise.all([api(`/analytics?days=${stAn.days}`), api('/products')]);
  const pname = (id) => esc(prods.find((p) => p.id === id)?.name || id);
  const S = d.sessions;
  const f = d.funnel;
  const steps = [
    { k: 'open', label: 'Ilovaga kirdi', n: f.sessions },
    { k: 'product', label: 'Plagin sahifasini ochdi', n: f.product },
    { k: 'buy', label: 'Sotib olish tugmasini bosdi', n: f.buy },
    { k: 'payopt', label: "To'lov usulini tanladi", n: f.payopt },
    { k: 'paid', label: 'Xarid qildi', n: f.paid },
  ];
  // biggest loss between two steps
  let worst = null;
  steps.forEach((s, i) => { if (i) { s.drop = pctOf(steps[i - 1].n - s.n, steps[i - 1].n); if (steps[i - 1].n >= 3 && (!worst || s.drop > worst.drop)) worst = { i, drop: s.drop }; } });
  const loc = (key) => {
    if (key === '__paid__') return '✅ Xarid qildi';
    if (key === '__none__') return "Hech narsa ochmay chiqib ketdi";
    const [name, ...rest] = key.split(':'); const t = rest.join(':');
    if (name === 'view') return `Sahifa: ${AN_SCREEN[t] || t}`;
    if (name === 'product') return `Plagin sahifasi: ${pname(t)}`;
    if (name === 'buy') return `To'lov oynasi (usul tanlamadi): ${pname(t)}`;
    if (name === 'pay_opt') return `To'lov usulini tanlab to'lamadi: ${AN_PAYOPT[t] || t}`;
    if (name === 'topup_open') return "Stars to'ldirish oynasida chiqdi";
    if (name === 'topup_pay') return `Stars to'ldirishni boshlab to'lamadi (${esc(t)} ⭐)`;
    return esc(key);
  };
  const exitRows = d.exits.map((e) => ({ label: loc(e.loc), n: e.n, pct: pctOf(e.n, S), color: e.loc === '__paid__' ? 'var(--ok)' : e.loc === '__none__' ? 'var(--mut)' : 'var(--bad)', key: e.loc }));
  const topExit = exitRows.find((e) => e.key !== '__paid__' && e.key !== '__none__');
  const act = (a) => {
    const t = a.target;
    switch (a.name) {
      case 'filter': return `Filtr: ${t.startsWith('kind:') ? ({ long: 'Long videolar', shorts: 'Shorts videolar', adaptive: 'Moslashuvchan' })[t.slice(5)] : t === 'Hammasi' ? 'Hammasi' : esc(t)}`;
      case 'pay_opt': return `To'lov usuli: ${AN_PAYOPT[t] || esc(t)}`;
      case 'topup_open': return "Stars to'ldirish oynasini ochdi";
      case 'topup_pay': return `Stars to'ldirishni bosdi (${esc(t)} ⭐)`;
      case 'promo_try': return 'Promokod kiritdi'; case 'promo_ok': return 'Promokod muvaffaqiyatli';
      case 'lang': return `Tilni tanladi: ${AN_LANG[t] || esc(t)}`; case 'lang_gate': return 'Til tanlash oynasi ko\'rindi';
      case 'share': return t === 'ref' ? 'Referal havolani ulashdi' : `Plaginni ulashdi: ${pname(t.replace('product:', ''))}`;
      case 'ref_copy': return 'Referal havolani nusxaladi'; case 'id_copy': return 'ID ni nusxaladi'; case 'phone': return 'Raqam ulashishni bosdi';
      case 'fullscreen': return `Videoni to'liq ekran qildi: ${pname(t)}`; case 'faq': return `FAQ: ${esc(AN_FAQ[Number(t)] || t)}`;
      case 'hist_all': return "To'lovlar tarixini to'liq ochdi"; case 'dl': return `Faylni yuklab oldi: ${pname(t)}`; case 'send_bot': return `Faylni botga yubordi: ${pname(t)}`;
      default: return esc(`${a.name} ${t}`);
    }
  };
  // ---- plain-language advice from the numbers
  const tips = [];
  if (S >= 5) {
    const msgs = {
      1: `Ilovaga kirganlarning <b>${pf(steps[1].drop)}</b> i hech qaysi plaginni ochmayapti. Katalogdagi poster, nom va narxlarni yaxshilang, eng yaxshi plaginlarni tepaga qo'ying.`,
      2: `Plagin sahifasiga kirganlarning <b>${pf(steps[2].drop)}</b> i «Sotib olish» ni bosmayapti. Narx, tavsif yoki namuna videoni tekshiring: video yaxshi ko'rinishi va natijani ko'rsatishi kerak.`,
      3: `To'lov oynasini ochganlarning <b>${pf(steps[3].drop)}</b> i usul tanlamayapti. Narx yoki to'lov usullari tushunarsiz bo'lishi mumkin: Stars hisobini to'ldirishni osonlashtiring.`,
      4: `To'lov usulini tanlab ham <b>${pf(steps[4].drop)}</b> i to'lamayapti. To'lov jarayonida muammo bo'lishi mumkin (karta rekvizitlari, Stars hisob-faktura, kutish).`,
    };
    if (worst && worst.drop >= 30) tips.push(`<b>Eng katta yo'qotish:</b> «${steps[worst.i - 1].label}» → «${steps[worst.i].label}» (−${pf(worst.drop)}). ${msgs[worst.i]}`);
    if (topExit) tips.push(`<b>Eng ko'p chiqib ketilgan joy:</b> ${topExit.label} (sessiyalarning ${pf(topExit.pct)}). Shu sahifani soddalashtiring yoki keyingi qadamga olib boruvchi aniq tugma qo'shing.`);
    const v = d.video;
    if (v.played >= 5 && v.unplayed >= 5) {
      const a = pctOf(v.played_buy, v.played), b = pctOf(v.unplayed_buy, v.unplayed);
      if (a > b + 3) tips.push(`<b>Namuna video ishlayapti:</b> videoni ko'rganlarning ${pf(a)} i sotib olishga o'tgan, ko'rmaganlarda esa ${pf(b)}. Videoni sahifada ko'proq ko'rinadigan qiling.`);
      else if (b > a + 3) tips.push(`<b>Namuna video yordam bermayapti:</b> videoni ko'rganlarda sotib olishga o'tish ${pf(a)}, ko'rmaganlarda ${pf(b)}. Video sifati yoki uzunligini tekshiring.`);
    }
    const weak = d.products.filter((p) => p.opened >= 5 && pctOf(p.buy, p.opened) < 10).sort((x, y) => y.opened - x.opened)[0];
    if (weak) tips.push(`<b>«${pname(weak.id)}»</b> sahifasiga ${weak.opened} marta kirilgan, lekin faqat ${pf(pctOf(weak.buy, weak.opened))} i sotib olishga o'tgan: narx va tavsifni qayta ko'rib chiqing.`);
  }
  const range = [[1, '24 soat'], [7, '7 kun'], [20, '20 kun']];
  const kpi = (label, val, sub) => `<div class="card kpi"><div class="kpi-top"><span>${label}</span></div><b>${val}</b><small>${sub}</small></div>`;
  const conv = pctOf(f.paid_any, S);
  const dmax = Math.max(1, ...d.daily.map((x) => x.sessions));
  el.innerHTML = `<div class="toolbar"><div class="chips">${range.map(([k, l]) => `<button data-andays="${k}" class="${k === stAn.days ? 'on' : ''}">${l}</button>`).join('')}</div><span class="muted" style="margin-left:auto">Mini App sessiyalari asosida (bitta sessiya = ilovani bir marta ochish)</span></div>
    ${S ? '' : `<div class="card empty" style="margin-bottom:16px">${ic('trend')}<b>Hali ma'lumot yo'q</b><span>Statistika Mini App ning yangi versiyasi ochilgandan boshlab yig'iladi. Biroz kutib, sahifani yangilang.</span></div>`}
    <div class="grid kpis" style="margin-bottom:16px">
      ${kpi('Sessiyalar', fmt(S), `${fmt(d.users)} ta alohida mijoz`)}
      ${kpi('Sotib oldi', `${pf(conv)}`, `${fmt(f.paid_any)} ta sessiya xarid bilan tugagan`)}
      ${kpi('Plagin ochdi', `${pf(pctOf(f.product, S))}`, `${fmt(f.product)} ta sessiya`)}
      ${kpi("O'rtacha harakat", S ? (d.events / S).toFixed(1).replace('.', ',') : '0', 'bitta sessiyada bosish/ko\'rish')}
    </div>
    ${tips.length ? `<div class="card an-tips"><div class="card-h"><h3>💡 Nimani yaxshilash kerak</h3></div><ul>${tips.map((t) => `<li>${t}</li>`).join('')}</ul></div>` : ''}
    <div class="grid cols-2" style="margin-bottom:16px">
      <div class="card"><div class="card-h"><h3>Voronka: mijoz qayerda to'xtaydi</h3><span class="muted">sessiyalar</span></div>
        <div class="an-funnel">${steps.map((s, i) => `<div class="an-step ${worst && worst.i === i ? 'worst' : ''}"><div class="an-sb"><i style="width:${Math.max(3, pctOf(s.n, steps[0].n))}%"></i><span>${s.label}</span></div>
          <div class="an-sv"><b>${fmt(s.n)}</b><span>${pf(pctOf(s.n, steps[0].n))}</span>${i ? (s.drop > 0 ? `<em class="${s.drop >= 50 ? 'bad' : ''}">−${pf(s.drop)} ketdi</em>` : '<em>hamma o\'tdi</em>') : ''}</div></div>`).join('')}</div></div>
      <div class="card"><div class="card-h"><h3>Qayerdan chiqib ketishdi</h3><span class="muted">oxirgi ko'rgan joy, % sessiya</span></div>${anBars(exitRows.slice(0, 12))}</div>
    </div>
    <div class="grid cols-2" style="margin-bottom:16px">
      <div class="card"><div class="card-h"><h3>Qaysi sahifalarga kirishdi</h3><span class="muted">% sessiya</span></div>${anBars(d.screens.map((s) => ({ label: AN_SCREEN[s.target] || esc(s.target), n: s.sessions, pct: pctOf(s.sessions, S) })), { color: 'var(--info)' })}</div>
      <div class="card"><div class="card-h"><h3>Nimalarni ko'p bosishdi</h3><span class="muted">bosishlar soni</span></div>${anBars(d.actions.slice(0, 12).map((a) => ({ label: act(a), n: a.n, pct: pctOf(a.sessions, S) })), { color: 'var(--warn)' })}<div class="muted" style="font-size:12px;margin-top:6px">Foiz = shu harakatni qilgan sessiyalar ulushi</div></div>
    </div>
    <div class="tbl" style="margin-bottom:16px"><div class="tbl-scroll"><table><thead><tr><th>Plagin</th><th class="num">Ochildi</th><th class="num">Video</th><th class="num">«Sotib olish»</th><th class="num">Sotildi</th><th class="num">Ochdi → bosdi</th><th class="num">Botda ochildi</th></tr></thead><tbody>
      ${d.products.slice().sort((x, y) => y.opened - x.opened).map((p) => `<tr><td><b>${pname(p.id)}</b></td><td class="num">${fmt(p.opened)}</td><td class="num">${fmt(p.played)}${p.opened ? ` <span class="muted">(${pf(pctOf(p.played, p.opened))})</span>` : ''}</td><td class="num">${fmt(p.buy)}</td><td class="num">${fmt(p.paid)}</td>
        <td class="num"><b class="${p.opened >= 5 && pctOf(p.buy, p.opened) < 10 ? 'bad' : ''}">${p.opened ? pf(pctOf(p.buy, p.opened)) : '-'}</b></td><td class="num">${fmt(p.bot)}</td></tr>`).join('') || `<tr><td colspan="7">${emptyState("Hali plagin ochilmagan")}</td></tr>`}</tbody></table></div></div>
    <div class="grid cols-2">
      <div class="card"><div class="card-h"><h3>Qidiruv so'zlari</h3><span class="muted">mijozlar nima qidirdi</span></div>${anBars(d.searches.map((s) => ({ label: esc(s.q), n: s.n, pct: pctOf(s.sessions, S) })), { color: 'var(--acc)', empty: "Hali qidiruv bo'lmagan" })}</div>
      <div class="card"><div class="card-h"><h3>Botdagi tugmalar va buyruqlar</h3><span class="muted">bosilgan soni</span></div>${anBars(d.bot.slice(0, 12).map((b) => ({ label: b.name === 'cmd' ? `/${esc(b.target)}` : (AN_BTN[b.target] || esc(b.target)), n: b.n, pct: pctOf(b.users, Math.max(1, ...d.bot.map((x) => x.users))) })), { color: 'var(--ok)' })}<div class="muted" style="font-size:12px;margin-top:6px">Foiz = eng faol tugma bosgan mijozlarga nisbatan</div></div>
    </div>
    <div class="card" style="margin-top:16px"><div class="card-h"><h3>Kunlik sessiyalar</h3><span class="muted">bazada ${fmt(d.storage.rows)} yozuv · ${(d.storage.bytes / 1048576).toFixed(1).replace('.', ',')} MB · oxirgi ${d.storage.keepDays} kun saqlanadi</span></div><div class="an-days">${d.daily.map((x) => `<div title="${x.d}: ${x.sessions} sessiya, ${x.users} mijoz"><i style="height:${Math.max(3, (x.sessions / dmax) * 100)}%"></i><span>${x.d.slice(5)}</span></div>`).join('') || '<span class="muted">Ma\'lumot yo\'q</span>'}</div></div>`;
}

// ---------- payments history ----------
const PAY_TYPES = [['', 'Hammasi'], ['order', 'Xaridlar'], ['topup', "Stars to'ldirish"], ['bonus', 'Referal bonus'], ['promo', 'Promokod'], ['refund', 'Qaytarishlar'], ['admin', 'Admin']];
const TX_LABEL = { topup: ["⭐ Stars to'ldirish", 'ok'], referral: ['🤝 Referal bonus', 'info'], refund: ['↩ Qaytarish', 'bad'], admin: ['🛠 Admin', 'acc'], promo: ['🎁 Promokod', 'warn'] };
function payRow(r) {
  const isOrder = r.kind === 'order';
  const [lbl0, tone] = isOrder ? ['🛍 Xarid', 'ok'] : (TX_LABEL[r.title] || [r.title, 'acc']);
  const lbl = !isOrder && r.title === 'admin' && r.paid_real ? '💳 Admin (karta)' : lbl0;
  const minus = isOrder ? (r.status === 'paid' && r.sub === 'balance') : r.amount < 0;
  const plus = !isOrder && r.amount > 0;
  const val = isOrder ? money(r) : (r.currency === 'XTR' ? `⭐ ${fmt(Math.abs(r.amount))}` : `${fmt(Math.abs(r.amount))} so'm`);
  const desc = isOrder ? `<b>${esc(r.title)}</b><span>${pid(r)} · ${method(r.sub)}</span>` : `<b>${esc(r.sub || lbl.replace(/^\S+\s/, ''))}</b><span>${r.currency === 'XTR' ? 'Stars hisob' : "So'm hisob"}</span>`;
  return `<tr class="click" data-open-user="${r.user_id}"><td class="muted">${dt(r.ts)}</td><td>${who(r)}</td><td><span class="tag ${tone}">${lbl}</span></td><td><div class="pdesc">${desc}</div></td>
    <td class="num"><b class="${plus ? 'ok' : minus ? 'bad' : ''}">${plus ? '+' : minus ? '−' : ''}${val}</b></td><td>${isOrder ? pill(r.status) : '<span class="dim">—</span>'}</td></tr>`;
}
async function payments(el) {
  const { type, cur, page, q } = st.payments;
  const d = await api(`/payments?type=${encodeURIComponent(type)}&cur=${cur}&q=${encodeURIComponent(q)}&page=${page}`);
  const s = d.sum;
  el.innerHTML = `<div class="toolbar"><label class="gsearch grow" style="width:auto">${ic('search')}<input id="pq" placeholder="Mijoz, @username, ID yoki to'lov ID (P-XXXXXXXX)" value="${esc(q)}" autocomplete="off"></label><span class="muted">${fmt(d.total)} ta yozuv</span></div>
    <div class="toolbar"><div class="chips">${PAY_TYPES.map(([k, l]) => `<button data-ptype="${k}" class="${k === type ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="chips" style="margin-left:auto">${[['', 'Hammasi'], ['UZS', "So'm"], ['XTR', '⭐ Stars']].map(([k, l]) => `<button data-pcur="${k}" class="${k === cur ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="pay-sum"><div class="card"><span>Xaridlar (so'm)</span><b>${fmt(s.uzs_sales)}</b></div><div class="card"><span>Xaridlar (⭐)</span><b>⭐ ${fmt(s.stars_sales)}</b></div><div class="card"><span>Stars to'ldirishlar</span><b>⭐ ${fmt(s.topups)}</b></div></div>
    <div class="tbl"><div class="tbl-scroll"><table><thead><tr><th>Vaqt</th><th>Mijoz</th><th>Turi</th><th>Tavsif</th><th class="num">Summa</th><th>Holat</th></tr></thead><tbody>
    ${d.rows.map(payRow).join('') || `<tr><td colspan="6">${emptyState("To'lov topilmadi", "Filtrni o'zgartiring")}</td></tr>`}</tbody></table></div></div>${pager(d.page, d.total, d.per, 'payments')}`;
  const inp = $('#pq');
  inp.addEventListener('input', () => { clearTimeout(uTimer); uTimer = setTimeout(() => { st.payments = { ...st.payments, q: inp.value.trim(), page: 1 }; show('payments').then(() => { const n = $('#pq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 380); });
}

// ---------- promo codes ----------
let promoCache = [];
const AUD = { all: 'Hamma mijozlar', new: 'Yangi mijozlar (xarid qilmaganlar)', buyers: 'Xaridorlar', ids: 'Tanlangan mijozlar' };
const promoState = (p) => {
  const now = Date.now() / 1000;
  if (!p.active) return ['off', "O'chirilgan"];
  if (p.starts_at && p.starts_at > now) return ['wait', 'Boshlanmagan'];
  if (p.expires_at && p.expires_at <= now) return ['bad', 'Muddati tugagan'];
  if (p.max_uses && p.used_count >= p.max_uses) return ['bad', 'Limit tugagan'];
  return ['ok', 'Faol'];
};
const promoReward = (p) => [p.stars > 0 ? `⭐ ${fmt(p.stars)}` : '', p.uzs > 0 ? `${fmt(p.uzs)} so'm` : ''].filter(Boolean).join(' + ');
const localDt = (s) => { if (!s) return ''; const d = new Date(s * 1000); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
async function promos(el) {
  promoCache = (await api('/promos')).promos;
  const act = promoCache.filter((p) => promoState(p)[0] === 'ok').length;
  el.innerHTML = `<div class="toolbar"><span class="muted">${promoCache.length} ta promokod · ${act} ta faol</span><button class="btn primary" style="margin-left:auto" data-pnew-promo>${ic('plus')}Yangi promokod</button></div>
    <div class="tbl"><div class="tbl-scroll"><table><thead><tr><th>Kod</th><th>Mukofot</th><th>Kimlar uchun</th><th>Ishlatilgan</th><th>Muddat</th><th>Holat</th><th></th></tr></thead><tbody>
    ${promoCache.map((p) => { const [tone, lbl] = promoState(p); const pct = p.max_uses ? Math.min(100, Math.round((p.used_count / p.max_uses) * 100)) : 0;
      return `<tr><td><code class="pid" data-copy="${esc(p.code)}" title="Nusxalash">${esc(p.code)}</code>${p.note ? `<div class="muted" style="font-size:12px;margin-top:3px">${esc(p.note)}</div>` : ''}</td>
        <td><b>${promoReward(p)}</b></td><td>${esc(AUD[p.audience])}${p.audience === 'ids' ? ` <span class="muted">(${p.allowed_ids.length})</span>` : ''}</td>
        <td><b>${fmt(p.used_count)}</b>${p.max_uses ? ` / ${fmt(p.max_uses)}<div class="mini-bar"><i style="width:${pct}%"></i></div>` : ' <span class="muted">/ cheksiz</span>'}</td>
        <td class="muted">${p.starts_at ? dt(p.starts_at) : 'hozirdan'}<br>${p.expires_at ? '→ ' + dt(p.expires_at) : '→ muddatsiz'}</td>
        <td><span class="pill ${tone === 'ok' ? 'paid' : tone === 'wait' ? 'pending' : tone === 'bad' ? 'cancelled' : 'rejected'}">${lbl}</span></td>
        <td class="num" style="white-space:nowrap"><button class="btn sm" data-promo-users="${p.id}">${ic('users')}</button> <button class="btn sm" data-promo-edit="${p.id}">${ic('edit')}Tahrirlash</button></td></tr>`; }).join('')
      || `<tr><td colspan="7">${emptyState("Promokod yo'q", "«Yangi promokod» tugmasi bilan yarating")}</td></tr>`}</tbody></table></div></div>`;
}
const randCode = () => { const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 8; i++) s += c[Math.floor(Math.random() * c.length)]; return s; };
function openPromo(id) {
  const p = id ? promoCache.find((x) => x.id === id) : null;
  const v = p || { code: randCode(), stars: 50, uzs: 0, max_uses: 100, audience: 'all', allowed_ids: [], starts_at: null, expires_at: null, active: true, note: '' };
  $('#pmcard').innerHTML = `<form id="promoform" data-id="${p ? p.id : ''}"><h3>${p ? 'Promokodni tahrirlash' : 'Yangi promokod'}</h3>
    <div class="pm-grid">
      <label class="field full"><span>Kod *</span><div class="inline-form"><input name="code" value="${esc(v.code)}" maxlength="32" required style="text-transform:uppercase;letter-spacing:.08em;font-weight:700"><button type="button" class="btn sm" data-pm-rand>${ic('refresh')}Tasodifiy</button></div></label>
      <label class="field"><span>⭐ Stars</span><input name="stars" type="number" min="0" step="1" value="${v.stars}"></label>
      <label class="field"><span>So'm</span><input name="uzs" type="number" min="0" step="1000" value="${v.uzs}"></label>
      <label class="field"><span>Necha kishi ishlata oladi <em class="muted">(bo'sh = cheksiz)</em></span><input name="max_uses" type="number" min="1" step="1" value="${v.max_uses ?? ''}" placeholder="cheksiz"></label>
      <label class="field"><span>Kimlar uchun</span><select name="audience" id="pmAud">${Object.entries(AUD).map(([k, l]) => `<option value="${k}" ${v.audience === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field full" id="pmIdsF" ${v.audience === 'ids' ? '' : 'hidden'}><span>Foydalanuvchi ID lari <em class="muted">(bo'sh joy yoki vergul bilan)</em></span><textarea name="ids" style="min-height:70px" placeholder="7000000000, 7000000137">${esc(v.allowed_ids.join(', '))}</textarea></label>
      <label class="field"><span>Boshlanishi <em class="muted">(ixtiyoriy)</em></span><input name="starts_at" type="datetime-local" value="${localDt(v.starts_at)}"></label>
      <label class="field"><span>Tugashi <em class="muted">(ixtiyoriy)</em></span><input name="expires_at" type="datetime-local" value="${localDt(v.expires_at)}"></label>
      <label class="field full"><span>Izoh <em class="muted">(faqat admin ko'radi)</em></span><input name="note" value="${esc(v.note)}" maxlength="200" placeholder="Masalan: Instagram aksiyasi"></label>
      <label class="bc-silent full"><input type="checkbox" name="active" ${v.active ? 'checked' : ''}> Faol <em class="muted">(o'chirilsa, mijozlar ishlata olmaydi)</em></label>
    </div>
    <div id="pm-err" class="form-err" hidden></div>
    <div class="dlg-act" style="margin-top:16px">${p ? `<button type="button" class="btn danger" data-pm-del="${p.id}" style="margin-right:auto">${ic('x')}O'chirish</button>` : ''}<button type="button" class="btn" data-pm-close>Bekor qilish</button><button class="btn primary">${ic('check')}Saqlash</button></div></form>`;
  $('#pmodal').hidden = false;
  $('#pmAud').addEventListener('change', (e) => { $('#pmIdsF').hidden = e.target.value !== 'ids'; });
}
async function openPromoUsers(id) {
  const p = promoCache.find((x) => x.id === id); const d = await api(`/promos/${id}/redemptions`);
  $('#pmcard').innerHTML = `<h3>${esc(p.code)} · ishlatganlar</h3><div class="muted" style="margin-bottom:12px">${fmt(d.rows.length)} ta · ${promoReward(p)} dan</div>
    <div class="pm-list">${d.rows.length ? d.rows.map((r) => `<div class="list-i" data-open-user="${r.user_id}" style="cursor:pointer"><div class="l">${who(r)}</div><div class="r">${dt(r.created_at)}</div></div>`).join('') : emptyState('Hali hech kim ishlatmagan')}</div>
    <div class="dlg-act" style="margin-top:14px"><button class="btn" data-pm-close>Yopish</button></div>`;
  $('#pmodal').hidden = false;
}

// ---------- products ----------
const mediaUrl = (p, ext) => `${BASE}/api/media/${encodeURIComponent(p.id)}.${ext}?v=${p.mediaVer || 0}`;
let pfilter = { q: '', cat: '', kind: '' };
// what a plugin makes: long-form, shorts (vertical) or both
const KIND = { long: 'Long videolar', shorts: 'Shorts videolar', adaptive: 'Moslashuvchan' };
const KIND_S = { long: 'Long', shorts: 'Shorts', adaptive: 'Moslashuvchan' };
const AR_KNOWN = [[0.5625, '9:16'], [0.75, '3:4'], [0.8, '4:5'], [1, '1:1'], [1.3333, '4:3'], [1.7778, '16:9'], [2.3333, '21:9']];
function arText(a) {
  a = Number(a); if (!(a > 0)) return '';
  let best = AR_KNOWN[0]; for (const k of AR_KNOWN) if (Math.abs(k[0] - a) < Math.abs(best[0] - a)) best = k;
  return Math.abs(best[0] - a) / best[0] < 0.06 ? best[1] : a.toFixed(2);
}
const kindOf = (p) => (KIND[p.format] ? p.format : 'adaptive');

function productCards() {
  const q = pfilter.q.toLowerCase();
  const list = productsCache.filter((p) => (!pfilter.cat || p.category === pfilter.cat) && (!pfilter.kind || kindOf(p) === pfilter.kind) && (!q || `${p.name} ${p.id} ${p.category} ${p.tagline}`.toLowerCase().includes(q)));
  if (!list.length) return `<div class="card" style="grid-column:1/-1">${emptyState('Mahsulot topilmadi', "Boshqa so'z bilan qidiring yoki yangi mahsulot qo'shing")}</div>`;
  return list.map((p) => `<div class="card pc ${p.active ? '' : 'off'}" data-pid="${esc(p.id)}">
    <div class="pc-media" ${p.hasPreview ? `data-pplay="${esc(p.id)}" title="Videoni ko'rish"` : ''}>${p.hasPreview ? `<span class="pbg" style="background-image:url('${mediaUrl(p, 'jpg')}')"></span><img class="pimg" src="${mediaUrl(p, 'jpg')}" alt="" loading="lazy">` : ''}
      ${p.hasPreview ? `<span class="play">${ic('play')}</span>` : `<span class="noprev">${ic('image')}Video yo'q</span>`}
      <span class="fmtb k-${kindOf(p)}">${esc(KIND_S[kindOf(p)])}${p.aspect ? ` · ${arText(p.aspect)}` : ''}</span>
      <div class="badges">${!p.active ? '<span class="tag">Yashirin</span>' : ''}${p.active && !p.available ? `<span class="tag bad">${!p.hasPackage ? 'ZIP yo\'q' : 'Video yo\'q'}</span>` : ''}${p.custom ? '<span class="tag acc">Yangi</span>' : ''}</div>
    </div>
    <div class="pc-body"><div class="pc-title"><b>${esc(p.name)}</b><span class="muted">v${esc(p.version)}</span></div>
      <div class="muted pc-meta">${esc(p.category)} · ${p.hasPackage ? mb(p.size) : 'fayl yo\'q'}</div>
      <p class="pc-tag">${esc(p.tagline)}</p>
      <div class="pc-prices"><span class="chipx">⭐ ${fmt(p.price_stars)}</span><span class="chipx">${fmt(p.price_uzs)} so'm</span><span class="chipx dim" title="Sotuvlar">${ic('trend')}${p.sales.n}</span></div></div>
    <div class="pc-foot"><label class="switch"><input type="checkbox" data-ptoggle="${esc(p.id)}" ${p.active ? 'checked' : ''}><i></i>Sotuvda</label>
      <div class="row-act">${p.hasPreview ? `<button class="btn sm" data-pplay="${esc(p.id)}">${ic('play')}Ko'rish</button>` : ''}<button class="btn sm primary" data-pedit="${esc(p.id)}">${ic('edit')}Tahrirlash</button></div></div></div>`).join('');
}

async function products(el) {
  productsCache = await api('/products');
  const cats = [...new Set(productsCache.map((p) => p.category))].sort();
  el.innerHTML = `<div class="toolbar"><label class="gsearch grow" style="width:auto">${ic('search')}<input id="pq" placeholder="Mahsulot qidirish…" value="${esc(pfilter.q)}" autocomplete="off"></label>
    <button class="btn primary" data-pnew>${ic('plus')}Yangi mahsulot</button></div>
    <div class="toolbar"><div class="chips"><button data-pkind="" class="${!pfilter.kind ? 'on' : ''}">Barcha turlar</button>${Object.entries(KIND).map(([k, l]) => `<button data-pkind="${k}" class="${pfilter.kind === k ? 'on' : ''}">${l} (${productsCache.filter((p) => kindOf(p) === k).length})</button>`).join('')}</div></div>
    <div class="toolbar"><div class="chips"><button data-pcat="" class="${!pfilter.cat ? 'on' : ''}">Hammasi (${productsCache.length})</button>${cats.map((c) => `<button data-pcat="${esc(c)}" class="${pfilter.cat === c ? 'on' : ''}">${esc(c)}</button>`).join('')}</div></div>
    <div class="grid pgrid" id="pgrid">${productCards()}</div>`;
  $('#pq').addEventListener('input', (e) => { pfilter.q = e.target.value; $('#pgrid').innerHTML = productCards(); });
}

// ---------- video / image viewer ----------
function playVideo(p) {
  const v = $('#lbvid'); $('#lbimg').hidden = true; v.hidden = false;
  v.poster = mediaUrl(p, 'jpg'); v.src = mediaUrl(p, 'mp4'); $('#lightbox').hidden = false;
  $('#lbcap').textContent = `${p.name} · ${KIND_S[kindOf(p)]}${p.aspect ? ' · ' + arText(p.aspect) : ''} · v${p.version}`;
  v.play().catch(() => {}); v.focus({ preventScroll: true });   // Space / arrows work right away
}
function closeLightbox() { const v = $('#lbvid'); v.pause(); v.removeAttribute('src'); v.load(); $('#lbimg').removeAttribute('src'); $('#lbcap').textContent = ''; $('#lightbox').hidden = true; }

// ---------- product editor (create / edit / upload) ----------
let ed = null;
const slug = (s) => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const sizeOf = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

function xhrPut(url, file, onp, headers = {}) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onp(e.loaded / e.total); };
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) return resolve();
      let msg = `Yuklash xatosi (${x.status})`; try { msg = JSON.parse(x.responseText).error || msg; } catch {}
      reject(Object.assign(new Error(msg), { network: false }));
    };
    x.onerror = () => reject(Object.assign(new Error('Tarmoq xatosi'), { network: true }));
    x.send(file);
  });
}
// browser -> R2 directly (fast, needs bucket CORS); falls back to browser -> this server -> R2
async function uploadFile(kind, file, onp) {
  const s = await api('/uploads/sign', { kind, filename: file.name, size: file.size });
  if (s.direct) { try { await xhrPut(s.direct, file, onp); return s.key; } catch (e) { if (!e.network) throw e; onp(0); } }
  await xhrPut(`${BASE}/api/uploads/proxy?key=${encodeURIComponent(s.key)}`, file, onp, { 'x-admin': '1' });
  return s.key;
}
function makePoster(file) {
  return new Promise((resolve) => {
    const v = document.createElement('video'); const u = URL.createObjectURL(file);
    v.muted = true; v.playsInline = true; v.preload = 'metadata'; v.src = u;
    const done = (b) => { const ratio = v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 0; URL.revokeObjectURL(u); if (!b) return resolve(null); const f = new File([b], 'poster.jpg', { type: 'image/jpeg' }); f.aspect = ratio; resolve(f); };
    v.onloadedmetadata = () => { v.currentTime = Math.min(1.5, (v.duration || 2) / 2); };
    v.onseeked = () => {
      const w = Math.min(540, v.videoWidth || 540); const h = Math.round((w * (v.videoHeight || 720)) / (v.videoWidth || 540));
      const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(v, 0, 0, w, h);
      c.toBlob(done, 'image/jpeg', 0.82);
    };
    v.onerror = () => done(null);
  });
}

function openEditor(id) {
  const p = id ? productsCache.find((x) => x.id === id) : null;
  ed = { id, isNew: !p, files: { package: null, preview: null, poster: null }, keys: {}, idTouched: false, blobs: [] };
  const cats = [...new Set(productsCache.map((x) => x.category))];
  const v = p || { name: '', id: '', category: '', version: '1.0.0', tagline: '', description: '', features: [], price_stars: 500, price_uzs: 100000, active: true, sort_order: 0, format: 'adaptive' };
  $('#editor').innerHTML = `<div class="ed-card"><form id="pform" autocomplete="off">
    <header class="ed-h"><div><h2>${p ? 'Mahsulotni tahrirlash' : 'Yangi mahsulot'}</h2><div class="muted">${p ? esc(p.name) + ' · ' + esc(p.id) : "Barcha maydonlarni to'ldiring va fayllarni yuklang"}</div></div><button type="button" class="icon-btn" data-ecancel aria-label="Yopish">${ic('x')}</button></header>
    <div class="ed-body">
      <section class="ed-sec"><h4>Asosiy</h4><div class="two-f">
        <label class="field"><span>Nomi *</span><input name="name" value="${esc(v.name)}" maxlength="60" required></label>
        <label class="field"><span>ID (havola nomi) *</span><input name="slug" value="${esc(v.id)}" maxlength="40" ${p ? 'readonly' : ''} placeholder="masalan: my-plugin" required></label>
        <label class="field"><span>Kategoriya</span><input name="category" list="catlist" value="${esc(v.category)}" maxlength="30" placeholder="Animatsiya, 3D video…"><datalist id="catlist">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
        <label class="field"><span>Versiya</span><input name="version" value="${esc(v.version)}" maxlength="20"></label>
        <label class="field" style="grid-column:1/-1"><span>Video turi * <em class="muted">(plagin qanday video yasaydi - Mini App'da alohida bo'limda ko'rinadi)</em></span>
          <select name="format"><option value="long" ${v.format === 'long' ? 'selected' : ''}>Long video - uzun, yotiq (16:9)</option><option value="shorts" ${v.format === 'shorts' ? 'selected' : ''}>Shorts - qisqa, tik (9:16)</option><option value="adaptive" ${!['long', 'shorts'].includes(v.format) ? 'selected' : ''}>Moslashuvchan - ikkala formatda ham</option></select></label>
      </div></section>
      <section class="ed-sec"><h4>Narx va holat</h4><div class="two-f">
        <label class="field"><span>Narx, Stars *</span><input name="price_stars" type="number" min="1" max="100000" value="${v.price_stars}" required></label>
        <label class="field"><span>Narx, so'm *</span><input name="price_uzs" type="number" min="1000" step="1000" value="${v.price_uzs}" required></label>
        <label class="field"><span>Tartib raqami (kichik = tepada)</span><input name="sort_order" type="number" min="0" max="9999" value="${v.sort_order || 0}"></label>
        <div class="field"><span>Do'konda</span><label class="switch" style="margin-top:6px"><input name="active" type="checkbox" ${v.active ? 'checked' : ''}><i></i>Sotuvda</label></div>
      </div></section>
      <section class="ed-sec full"><h4>Matn</h4>
        <label class="field"><span>Qisqa shior * <em class="muted">(katalogda ko'rinadi)</em></span><input name="tagline" value="${esc(v.tagline)}" maxlength="160" required></label>
        <label class="field"><span>Batafsil tavsif</span><textarea name="description" maxlength="1200" style="min-height:96px">${esc(v.description)}</textarea></label>
        <label class="field"><span>Imkoniyatlar <em class="muted">(har qatorga bittadan, ko'pi bilan 8 ta)</em></span><textarea name="features" style="min-height:96px" placeholder="1080p render&#10;Ovoz va subtitr&#10;Tayyor namunalar">${esc((v.features || []).join('\n'))}</textarea></label>
      </section>
      <section class="ed-sec full"><h4>Fayllar</h4><div class="files">
        <div class="fbox" data-kind="package"><div class="fh">${ic('box')}<b>Plagin fayli (ZIP) ${p ? '' : '*'}</b></div>
          <div class="fcur" id="cur-package">${p?.hasPackage ? `<code>${esc(p.fileName || 'fayl')}</code> · ${sizeOf(p.size)}<br><span class="dim">SHA-256: ${esc((p.sha256 || '').slice(0, 20))}…</span>` : '<span class="dim">Hali yuklanmagan</span>'}</div>
          <label class="drop"><input type="file" name="f_package" accept=".zip,application/zip" hidden>${ic('plus')}<span id="nm-package">${p ? 'Yangi ZIP tanlash (almashtirish)' : 'ZIP faylni tanlang'}</span></label>
          <div class="prog hidden" id="pg-package"><i></i></div></div>
        <div class="fbox" data-kind="preview"><div class="fh">${ic('play')}<b>Namuna video ${p ? '' : '*'}</b></div>
          <div class="vwrap" id="cur-preview">${p?.hasPreview ? `<video controls preload="metadata" playsinline src="${mediaUrl(p, 'mp4')}" poster="${mediaUrl(p, 'jpg')}"></video>` : '<span class="dim">Hali yuklanmagan</span>'}</div>
          <label class="drop"><input type="file" name="f_preview" accept="video/mp4,video/webm,video/quicktime,.mp4,.mov,.webm" hidden>${ic('plus')}<span id="nm-preview">${p ? 'Yangi video tanlash (almashtirish)' : 'MP4 videoni tanlang'}</span></label>
          <button type="button" class="btn sm" data-framepick title="Videoni kerakli joyda to'xtating, keyin bosing">${ic('image')}Shu kadrni poster qilish</button>
          <div class="hint">MP4 (H.264), tavsiya: 720p, 50 MB dan kichik, 15-60 soniya</div>
          <div class="prog hidden" id="pg-preview"><i></i></div></div>
        <div class="fbox" data-kind="poster"><div class="fh">${ic('image')}<b>Poster rasm</b></div>
          <div class="pwrap" id="cur-poster">${p?.hasPreview ? `<img alt="" src="${mediaUrl(p, 'jpg')}">` : '<span class="dim">Video tanlansa, avtomatik olinadi</span>'}</div>
          <label class="drop"><input type="file" name="f_poster" accept="image/jpeg,image/png,image/webp" hidden>${ic('plus')}<span id="nm-poster">O'z rasmingizni tanlash (ixtiyoriy)</span></label>
          <div class="prog hidden" id="pg-poster"><i></i></div></div>
      </div></section>
      <div id="ed-err" class="form-err" hidden></div>
    </div>
    <footer class="ed-f">${p ? `<button type="button" class="btn danger" data-pdelete="${esc(p.id)}">${ic('x')}O'chirish</button>` : '<span></span>'}<div class="row-act"><button type="button" class="btn" data-ecancel>Bekor qilish</button><button class="btn primary" id="psubmit">${ic('check')}Saqlash</button></div></footer>
  </form></div>`;
  $('#editor').hidden = false; document.body.classList.add('noscroll');
  ed.snap = formSnapshot();
}
const formSnapshot = () => JSON.stringify([...new FormData($('#pform') || document.createElement('form')).entries()].filter(([, v]) => typeof v === 'string'));
const editorDirty = () => !!ed && (formSnapshot() !== ed.snap || !!(ed.files.package || ed.files.preview || ed.files.poster));
// closing with unsaved changes (Esc, outside click, Cancel, X) always asks first
async function tryCloseEditor() {
  if (!ed) return;
  if (editorDirty() && !(await confirmDlg("O'zgarishlar saqlansinmi?", "Siz o'zgartirgan maydonlar yoki tanlangan fayllar saqlanmagan. Yopsangiz, ular yo'qoladi.", 'Saqlamasdan yopish', true))) return;
  closeEditor();
}
function closeEditor() {
  $('#editor').hidden = true; $('#editor').innerHTML = ''; document.body.classList.remove('noscroll');
  for (const u of ed?.blobs || []) URL.revokeObjectURL(u);
  ed = null;
}
const setErr = (m) => { const e = $('#ed-err'); if (!e) return; e.textContent = m || ''; e.hidden = !m; if (m) e.scrollIntoView({ block: 'nearest' }); };
function progress(kind, f) { const b = $(`#pg-${kind}`); if (!b) return; b.classList.remove('hidden'); b.firstElementChild.style.width = Math.round(f * 100) + '%'; }

async function onFilePicked(kind, file) {
  if (!file) return;
  const lim = { package: [2048, ['.zip']], preview: [50, ['.mp4', '.mov', '.webm']], poster: [3, ['.jpg', '.jpeg', '.png', '.webp']] }[kind];
  const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (!lim[1].includes(ext)) return setErr(`Fayl turi noto'g'ri: ${lim[1].join(', ')}`);
  if (file.size > lim[0] * 1048576) return setErr(`Fayl juda katta (${sizeOf(file.size)}). Ruxsat: ${lim[0]} MB gacha`);
  setErr('');
  ed.files[kind] = file; ed.keys[kind] = null;
  $(`#nm-${kind}`).textContent = `${file.name} · ${sizeOf(file.size)}`;
  $(`#pg-${kind}`).classList.add('hidden');
  const blobUrl = URL.createObjectURL(file); ed.blobs.push(blobUrl);
  if (kind === 'preview') {
    $('#cur-preview').innerHTML = `<video controls preload="metadata" playsinline src="${blobUrl}"></video>`;
    if (!ed.posterPicked) {
      const pf = await makePoster(file);
      if (pf && ed) { ed.aspect = pf.aspect || 0; ed.files.poster = pf; ed.keys.poster = null; const u = URL.createObjectURL(pf); ed.blobs.push(u); $('#cur-poster').innerHTML = `<img alt="" src="${u}">`; $('#nm-poster').textContent = 'Videodan avtomatik olindi'; }
    }
  } else if (kind === 'poster') { ed.posterPicked = true; $('#cur-poster').innerHTML = `<img alt="" src="${blobUrl}">`; }
  else $('#cur-package').innerHTML = `<code>${esc(file.name)}</code> · ${sizeOf(file.size)} <span class="tag acc">yuklanishi kutilmoqda</span>`;
}

async function saveEditor(form) {
  setErr('');
  const fd = Object.fromEntries(new FormData(form));
  const body = {
    name: fd.name, category: fd.category, format: fd.format, version: fd.version, tagline: fd.tagline, description: fd.description, features: fd.features,
    price_stars: fd.price_stars, price_uzs: fd.price_uzs, sort_order: fd.sort_order, active: form.active.checked,
  };
  if (ed.isNew) {
    body.id = String(fd.slug || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(body.id)) return setErr('ID: 3-40 belgi, faqat kichik lotin harflari, raqam va "-"');
    if (!ed.files.package && !ed.keys.package) return setErr('Plagin ZIP faylini tanlang');
    if (!ed.files.preview && !ed.keys.preview) return setErr('Namuna videoni tanlang');
    if (!ed.files.poster && !ed.keys.poster) return setErr("Poster rasm olinmadi. O'z rasmingizni tanlang");
  }
  const btn = $('#psubmit'); btn.disabled = true; btn.textContent = 'Yuklanmoqda…';
  try {
    for (const kind of ['package', 'preview', 'poster']) {
      if (!ed.files[kind] || ed.keys[kind]) continue;
      progress(kind, 0);
      ed.keys[kind] = await uploadFile(kind, ed.files[kind], (f) => progress(kind, f));
      progress(kind, 1);
    }
    if (ed.keys.package) body.package_key = ed.keys.package;
    if (ed.keys.preview) body.preview_key = ed.keys.preview;
    if (ed.keys.poster) body.poster_key = ed.keys.poster;
    if (ed.files.preview && ed.aspect) body.aspect = Math.round(ed.aspect * 1000) / 1000;
    btn.textContent = 'Tekshirilmoqda…';
    await api(ed.isNew ? '/products' : `/products/${ed.id}`, body);
    toast(ed.isNew ? "Mahsulot qo'shildi" : 'Saqlandi');
    closeEditor();
    const keepY = window.scrollY; await show('products'); window.scrollTo(0, keepY);
  } catch (e) {
    if (e.field) { const k = { package_key: 'package', preview_key: 'preview', poster_key: 'poster' }[e.field]; if (k && ed) { ed.keys[k] = null; ed.files[k] = null; $(`#nm-${k}`).textContent = 'Boshqa fayl tanlang'; $(`#pg-${k}`)?.classList.add('hidden'); } }
    if (ed) { setErr(/Tarmoq|Failed to fetch|NetworkError/i.test(e.message) ? `${e.message}. Katta fayl bo'lsa, R2 bucket CORS sozlamasini tekshiring (README).` : e.message); btn.disabled = false; btn.innerHTML = `${ic('check')}Saqlash`; }
  }
}

// ---------- settings ----------
const bubbleText = (t) => esc(t).replace(/&lt;(\/?)(b|i|u|s|code|blockquote|tg-spoiler)&gt;/g, (m, c, tg) => tg === 'tg-spoiler' ? `<${c}span class="spoil">` : `<${c}${tg}>`);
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
const BC_TPL = [
  ['🔥 Yangi plagin', '🔥 <b>Yangi plagin chiqdi!</b>\n\n<blockquote>Qisqa tavsif: nima qiladi va kimga kerak.</blockquote>\n\nBotda ko\'rish: /start'],
  ['🎁 Chegirma', '🎁 <b>Maxsus taklif!</b>\n\nBugun barcha plaginlar uchun <b>chegirma</b> bor. Ulgurib qoling.'],
  ['📣 Yangilanish', '📣 <b>Yangilanish</b>\n\nPlaginlarimiz yangilandi:\n• yangi imkoniyat\n• tezroq render\n• xatolar tuzatildi'],
];
const BC_SEG = { all: 'Hammaga', buyers: 'Xaridorlarga', nobuyers: 'Xarid qilmaganlarga', lang_uz: "🇺🇿 O'zbekcha", lang_en: '🇬🇧 English', lang_ru: '🇷🇺 Русский' };
async function broadcast(el) {
  const aud = await api('/broadcast/audience').catch(() => ({ all: 0, buyers: 0, nobuyers: 0 }));
  el.innerHTML = `<form id="bform" class="two"><div class="card"><div class="card-h"><h3>Yangi xabar</h3><span class="muted" id="bAud"></span></div>
    <div class="chips" id="bSeg" style="margin-bottom:12px">${Object.entries(BC_SEG).map(([k, v], i) => `<button type="button" class="${i ? "" : "on"}" data-bseg="${k}">${v} <b>${fmt(aud[k])}</b></button>`).join('')}</div>
    <div class="fmt-bar"><button type="button" class="btn sm" data-fmt="b" title="Qalin"><b>B</b></button><button type="button" class="btn sm" data-fmt="i" title="Qiya"><i>I</i></button><button type="button" class="btn sm" data-fmt="u" title="Tagiga chizilgan"><u>U</u></button><button type="button" class="btn sm" data-fmt="s" title="O'chirilgan"><s>S</s></button><button type="button" class="btn sm" data-fmt="blockquote">❝ Iqtibos</button><button type="button" class="btn sm" data-fmt="code">&lt;/&gt;</button><button type="button" class="btn sm" data-fmt="tg-spoiler">Spoyler</button><button type="button" class="btn sm" data-bemoji>😊</button><select id="bTpl" class="btn sm" style="margin-left:auto"><option value="">Shablon…</option>${BC_TPL.map((t, i) => `<option value="${i}">${t[0]}</option>`).join('')}</select></div>
    <textarea name="text" id="bText" style="min-height:200px" maxlength="4000" placeholder="Xabar matni…"></textarea>
    <div class="bc-media"><label class="drop"><input type="file" id="bFile" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.pdf,.zip,.txt,.doc,.docx,.xlsx,.mp3,.json" hidden>${ic('plus')}<span id="bFileNm">Rasm, video yoki fayl biriktirish <em class="muted">(ixtiyoriy · rasm 10 MB, video/fayl 48 MB gacha)</em></span></label><div class="bc-mrow" id="bMRow" hidden><span class="muted" id="bMInfo"></span><label class="bc-silent" id="bAsDocL" style="margin:0"><input type="checkbox" id="bAsDoc"> Fayl sifatida (siqmasdan)</label><button type="button" class="btn sm danger" id="bMDel">Olib tashlash</button></div><div class="prog hidden" id="bMProg"><i></i></div></div>
    <div class="bc-btn"><span class="muted">Havola tugmasi <em>(ixtiyoriy)</em></span><div class="grid2"><input name="btnText" id="bBtnT" maxlength="32" placeholder="Tugma matni, masalan: Ochish"><input name="btnUrl" id="bBtnU" placeholder="https://t.me/youtube_pluginBot"></div></div>
    <label class="bc-silent"><input type="checkbox" name="silent" id="bSilent"> Ovozsiz yuborish <em class="muted">(bildirishnoma tovushisiz)</em></label>
    <div class="row-act" style="justify-content:space-between;margin-top:12px"><span class="muted" id="bCount">0 / 4000</span><span class="row-act"><button type="button" class="btn" id="bTest">${ic('send')}O'zimga test</button><button class="btn primary" id="bSend">${ic('send')}Yuborish</button></span></div>
    <div id="bProg" hidden><div class="prog"><i id="bBar" style="width:0"></i></div><div class="row-act" style="justify-content:space-between;margin-top:8px"><p class="muted" id="bStat" style="margin:0"></p><button type="button" class="btn sm danger" id="bCancel" hidden>To'xtatish</button></div></div>
    <div id="bHist"></div></div>
    <div><div class="muted" style="margin:0 0 8px;font-weight:600">Telegramdagi ko'rinishi</div><div class="bubble-wrap"><div id="bPrevMedia"></div><div class="bubble" id="bPrev"><i class="dim">Matn shu yerda ko'rinadi…</i></div><div class="bubble-btn" id="bPrevBtn" hidden></div><div class="bubble-meta muted" id="bPrevMeta"></div></div></div></form>`;
  const t = $('#bText'); let seg = 'all';
  const upd = () => {
    $('#bCount').textContent = `${t.value.length} / 4000`;
    $('#bPrev').innerHTML = t.value.trim() ? bubbleText(t.value) : '<i class="dim">Matn shu yerda ko\'rinadi…</i>';
    const bt = $('#bBtnT').value.trim(); $('#bPrevBtn').hidden = !bt; $('#bPrevBtn').textContent = bt ? '🔗 ' + bt : '';
    $('#bAud').textContent = `${fmt(aud[seg])} ta qabul qiluvchi`;
    $('#bPrevMeta').textContent = ($('#bSilent').checked ? '🔕 ovozsiz · ' : '') + BC_SEG[seg];
  };
  el.addEventListener('input', upd); $('#bSilent').addEventListener('change', upd);
  $('#bSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-bseg]'); if (!b) return; seg = b.dataset.bseg; el.querySelectorAll('[data-bseg]').forEach((x) => x.classList.toggle('on', x === b)); upd(); });
  $('#bTpl').addEventListener('change', (e) => { if (e.target.value === '') return; if (!t.value.trim() || confirm('Joriy matn almashtirilsinmi?')) { t.value = BC_TPL[Number(e.target.value)][1]; upd(); } e.target.value = ''; });
  el.querySelector('[data-bemoji]').addEventListener('click', () => { const em = ['🔥', '🎁', '✅', '🚀', '⭐', '📣', '💡', '🎬', '👇', '❤️']; const i = (el._em = ((el._em ?? -1) + 1) % em.length); t.setRangeText(em[i], t.selectionStart, t.selectionEnd, 'end'); upd(); t.focus(); });
  $('#bTest').addEventListener('click', async () => {
    if (!t.value.trim() && !(bMedia && bMedia.ready)) return toast('Avval matn yozing yoki fayl biriktiring', true);
    const r = await act(() => api('/broadcast/test', bcPayload()), 'Test o\'zingizga yuborildi'); void r;
  });
  $('#bCancel').addEventListener('click', async () => { await act(() => api('/broadcast/cancel', {}), "To'xtatilmoqda…"); });
  const bcPayload = () => ({ text: t.value, seg, btnText: $('#bBtnT').value, btnUrl: $('#bBtnU').value, silent: $('#bSilent').checked, media: !!(bMedia && bMedia.ready) });
  // ----- attachment -----
  let bMedia = null; let bUrl = null;
  const kindFor = (f, asDoc) => asDoc ? 'document' : /^image\/(jpeg|png|webp)$/.test(f.type) ? 'photo' : /^video\/(mp4|webm|quicktime)$/.test(f.type) ? 'video' : 'document';
  const KL = { photo: 'Rasm', video: 'Video', document: 'Fayl' };
  const showMedia = () => {
    const box = $('#bPrevMedia'); box.innerHTML = '';
    $('#bMRow').hidden = !bMedia;
    if (!bMedia) { $('#bFileNm').firstChild.textContent = 'Rasm, video yoki fayl biriktirish '; return; }
    $('#bMInfo').textContent = `${KL[bMedia.kind]} · ${bMedia.file.name} · ${(bMedia.file.size / 1048576).toFixed(1)} MB${bMedia.ready ? ' · tayyor ✓' : ' · yuklanmoqda…'}`;
    $('#bAsDocL').hidden = !/^(image|video)\//.test(bMedia.file.type);
    if (bMedia.kind === 'photo') box.innerHTML = `<img class="bmedia" src="${bUrl}" alt="">`;
    else if (bMedia.kind === 'video') box.innerHTML = `<video class="bmedia" src="${bUrl}" controls playsinline preload="metadata"></video>`;
    else box.innerHTML = `<div class="bmedia bdoc">${ic('box')}<span>${esc(bMedia.file.name)}</span></div>`;
  };
  const uploadMedia = async () => {
    if (!bMedia) return; const m = bMedia; m.ready = false; showMedia();
    const pg = $('#bMProg'); pg.classList.remove('hidden'); const bar = pg.querySelector('i'); bar.style.width = '0';
    $('#bSend').disabled = true;
    try { await xhrPut(`${BASE}/api/broadcast/media?kind=${m.kind}&name=${encodeURIComponent(m.file.name)}`, m.file, (r) => { bar.style.width = Math.round(r * 100) + '%'; }, { 'x-admin': '1' }); if (bMedia === m) m.ready = true; }
    catch (e) { toast(e.message, true); if (bMedia === m) { bMedia = null; $('#bFile').value = ''; } }
    pg.classList.add('hidden'); $('#bSend').disabled = false; showMedia(); upd();
  };
  $('#bFile').addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (bUrl) URL.revokeObjectURL(bUrl); bUrl = URL.createObjectURL(f);
    $('#bAsDoc').checked = false; bMedia = { file: f, kind: kindFor(f, false), ready: false }; uploadMedia();
  });
  $('#bAsDoc').addEventListener('change', (e) => { if (!bMedia) return; bMedia.kind = kindFor(bMedia.file, e.target.checked); uploadMedia(); });
  $('#bMDel').addEventListener('click', async () => { bMedia = null; $('#bFile').value = ''; showMedia(); upd(); await api('/broadcast/media/clear', {}).catch(() => {}); });
  el._payload = bcPayload; el._seg = () => seg; el._aud = aud;
  upd();
  clearInterval(bcTimer);
  const b = await api('/broadcast').catch(() => null);
  renderBcHistory(b?.history || []);
  if (b?.running) watchBroadcast();
}
function renderBcHistory(h) {
  const el = $('#bHist'); if (!el) return;
  el.innerHTML = h.length ? `<h4 style="margin:22px 0 8px">Oxirgi yuborilganlar</h4>${h.map((x) => `<div class="bc-h"><div class="bc-ht">${esc(x.text) || '(faqat fayl)'}</div><div class="muted">${x.media ? { photo: '🖼 rasm', video: '🎬 video', document: '📎 fayl' }[x.media] + ' · ' : ''}${new Date(x.at).toLocaleString('uz-UZ')} · ${BC_SEG[x.seg] || ''} · ${x.sent}/${x.total} yuborildi${x.failed ? ` · ${x.failed} xato` : ''}${x.cancelled ? ' · to\'xtatilgan' : ''}</div></div>`).join('')}` : '';
}
async function watchBroadcast() {
  clearInterval(bcTimer);
  const tick = async () => {
    const b = await api('/broadcast').catch(() => null); const bar = $('#bBar');
    if (!b || !bar) return clearInterval(bcTimer);
    $('#bProg').hidden = false; $('#bCancel').hidden = !b.running; $('#bSend').disabled = b.running;
    bar.style.width = (b.total ? ((b.sent + b.failed) / b.total) * 100 : 0) + '%';
    $('#bStat').textContent = `${b.running ? 'Yuborilmoqda…' : b.cancelled ? "To'xtatildi" : 'Tugadi ✓'} ${b.sent} yuborildi · ${b.failed} xato · jami ${b.total}`;
    if (!b.running) { clearInterval(bcTimer); renderBcHistory(b.history || []); }
  };
  bcTimer = setInterval(tick, 1000); tick();
}

// ---------- events ----------
document.addEventListener('change', (e) => {
  if (e.target.id !== 'balcur') return;
  const x = e.target.value === 'XTR'; $('#quickUzs').hidden = x; $('#quickXtr').hidden = !x;
  $('#balform').delta.placeholder = x ? '+100 yoki -50 (Stars)' : '+50000 yoki -20000';
});
document.addEventListener('click', async (e) => {
  const t = e.target;
  let x;
  if ((x = t.closest('[data-pg]'))) { const [k, p] = x.dataset.pg.split(':'); st[k].page = Math.max(1, Number(p)); return show(view); }
  if ((x = t.closest('[data-go]'))) return show(x.dataset.go);
  if ((x = t.closest('[data-seg]'))) { chartState.metric = x.dataset.seg; return renderChart(); }
  if (t.closest('[data-pnew-promo]')) return openPromo(null);
  if ((x = t.closest('[data-promo-edit]'))) return openPromo(Number(x.dataset.promoEdit));
  if ((x = t.closest('[data-promo-users]'))) return void act(() => openPromoUsers(Number(x.dataset.promoUsers)));
  if (t.closest('[data-pm-rand]')) { $('#promoform').code.value = randCode(); return; }
  if (t.closest('[data-pm-close]') || t.id === 'pmodal') { $('#pmodal').hidden = true; return; }
  if ((x = t.closest('[data-pm-del]'))) {
    const p = promoCache.find((q) => q.id === Number(x.dataset.pmDel));
    $('#pmodal').hidden = true;
    if (await confirmDlg("Promokod o'chirilsinmi?", `${p.code} va uning ishlatilish tarixi o'chadi (mijozlarga tushgan Stars/so'm qoladi). Faqat vaqtincha to'xtatish uchun "Faol" belgisini oling.`, "O'chirish", true)) {
      if (await act(() => api(`/promos/${p.id}/delete`, {}), "O'chirildi")) show('promos');
    } else $('#pmodal').hidden = false;
    return;
  }
  if ((x = t.closest('[data-open-user]')) && !$('#pmodal').hidden) $('#pmodal').hidden = true;
  if ((x = t.closest('[data-andays]'))) { stAn.days = Number(x.dataset.andays); return show('analytics'); }
  if ((x = t.closest('[data-ptype]'))) { st.payments = { ...st.payments, type: x.dataset.ptype, page: 1 }; return show('payments'); }
  if ((x = t.closest('[data-pcur]'))) { st.payments = { ...st.payments, cur: x.dataset.pcur, page: 1 }; return show('payments'); }
  if ((x = t.closest('[data-ost]'))) { st.orders = { ...st.orders, status: x.dataset.ost, page: 1 }; return show('orders'); }
  if ((x = t.closest('[data-receipt]'))) { const v = $('#lbvid'); v.pause(); v.hidden = true; $('#lbcap').textContent = `Chek · buyurtma ${x.dataset.receipt}`; $('#lbimg').hidden = false; $('#lbimg').src = `${BASE}/api/receipt/${encodeURIComponent(x.dataset.receipt)}`; $('#lightbox').hidden = false; return; }
  if (t.id === 'lightbox' || t.closest('#lightbox .close')) { closeLightbox(); return; }
  if (t.closest('#lightbox')) return;
  // ----- products -----
  if ((x = t.closest('[data-pplay]'))) { const p = productsCache.find((q) => q.id === x.dataset.pplay); if (p) playVideo(p); return; }
  if (t.closest('[data-pnew]')) return openEditor(null);
  if ((x = t.closest('[data-pedit]'))) return openEditor(x.dataset.pedit);
  if ((x = t.closest('[data-pcat]'))) { pfilter.cat = x.dataset.pcat; return show('products'); }
  if ((x = t.closest('[data-pkind]'))) { pfilter.kind = x.dataset.pkind; return show('products'); }
  if (t.closest('[data-ecancel]') || t.id === 'editor') return tryCloseEditor();
  if (t.closest('[data-framepick]')) {
    const v = $('#cur-preview video');
    if (!v || v.readyState < 2 || !v.videoWidth) return toast("Avval videoni yuklang va kerakli kadrda to'xtating", true);
    const w = Math.min(640, v.videoWidth), h = Math.round((w * v.videoHeight) / v.videoWidth);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    try { c.getContext('2d').drawImage(v, 0, 0, w, h); } catch { return toast('Bu videodan kadr olib bo\'lmadi', true); }
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    if (!blob) return toast('Kadr olinmadi', true);
    const f = new File([blob], 'poster.jpg', { type: 'image/jpeg' }); f.aspect = v.videoWidth / v.videoHeight;
    const u = URL.createObjectURL(f); ed.blobs.push(u);
    ed.files.poster = f; ed.keys.poster = null; ed.posterPicked = true;
    $('#cur-poster').innerHTML = `<img alt="" src="${u}">`; $('#nm-poster').textContent = `Tanlangan kadr (${Math.floor(v.currentTime / 60)}:${String(Math.floor(v.currentTime % 60)).padStart(2, '0')})`;
    toast('Poster tanlandi - "Saqlash" ni bosing'); return;
  }
  if ((x = t.closest('[data-pdelete]'))) {
    const id = x.dataset.pdelete;
    if (!(await confirmDlg("Mahsulot o'chirilsinmi?", "Mahsulot va uning fayllari butunlay o'chadi. Sotilgan mahsulotni o'chirib bo'lmaydi (uni yashiring).", "O'chirish", true))) return;
    if (await act(() => api(`/products/${id}/delete`, {}), "O'chirildi")) { closeEditor(); show('products'); }
    return;
  }
  if ((x = t.closest('[data-copy]'))) { try { await navigator.clipboard.writeText(x.dataset.copy); toast('Nusxalandi'); } catch { toast(x.dataset.copy); } return; }
  if ((x = t.closest('[data-open-user]'))) { e.preventDefault(); return act(() => openUser(x.dataset.openUser)); }
  if ((x = t.closest('[data-dtab]'))) { dstate.tab = x.dataset.dtab; return renderDrawer(); }
  if ((x = t.closest('[data-rtopup]'))) {
    if (!(await confirmDlg('Stars qaytarilsinmi?', "Stars mijozning Telegram hisobiga qaytariladi va Stars hisobidan ayiriladi. Faqat mijozda yetarli Stars bo'lsa mumkin.", 'Qaytarish', true))) return;
    if (await act(() => api(`/users/${dstate.id}/topup-refund`, { tx: x.dataset.rtopup }), 'Qaytarildi')) openUser(dstate.id, 'balance');
    return;
  }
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
});
// editor: auto-id from the name, file pickers
document.addEventListener('input', (e) => {
  if (!ed) return;
  if (e.target.name === 'slug') ed.idTouched = true;
  if (e.target.name === 'name' && ed.isNew && !ed.idTouched) $('#pform').slug.value = slug(e.target.value);
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.matches('input[type=file][name^=f_]')) { await onFilePicked(t.name.slice(2), t.files[0]); t.value = ''; return; }
  if (t.matches('[data-ptoggle]')) {
    const ok = await act(() => api(`/products/${t.dataset.ptoggle}`, { active: t.checked }), t.checked ? "Sotuvga qo'yildi" : 'Yashirildi');
    if (!ok) t.checked = !t.checked; else { const p = productsCache.find((q) => q.id === t.dataset.ptoggle); if (p) { p.active = t.checked; $('#pgrid').innerHTML = productCards(); } }
  }
});
document.addEventListener('error', (e) => { const i = e.target; if (i.tagName === 'IMG' && i.dataset.fb) i.replaceWith(Object.assign(document.createElement('span'), { innerHTML: ic('image') })); }, true);

document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (f.id === 'loginForm') return;
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(f));
  if (f.id === 'pform') { await saveEditor(f); return; }
  if (f.id === 'promoform') {
    const err = $('#pm-err'); err.hidden = true;
    const body = { id: f.dataset.id || null, code: fd.code, stars: fd.stars, uzs: fd.uzs, max_uses: fd.max_uses, audience: fd.audience, ids: fd.ids || '',
      starts_at: fd.starts_at ? new Date(fd.starts_at).toISOString() : '', expires_at: fd.expires_at ? new Date(fd.expires_at).toISOString() : '', note: fd.note, active: !!f.active.checked };
    try { await api('/promos', body); $('#pmodal').hidden = true; toast('Promokod saqlandi'); if (view === 'promos') show('promos'); }
    catch (e2) { if (e2.message !== 'Sessiya tugadi') { err.textContent = e2.message; err.hidden = false; } }
    return;
  }
  if (f.id === 'balform') {
    const r = await act(() => api(`/users/${f.dataset.uid}/balance`, { delta: fd.delta, note: fd.note, cur: fd.cur, paid: !!$('#balpaid')?.checked }), 'Balans yangilandi');
    if (r) openUser(f.dataset.uid, 'info');
  } else if (f.id === 'grantform') {
    if (!(await confirmDlg('Plagin sovg\'a qilinsinmi?', 'Fayl bepul beriladi va foydalanuvchiga botda yuboriladi.', 'Berish'))) return;
    const r = await act(() => api(`/users/${f.dataset.uid}/grant`, { product: fd.product }));
    if (r) { toast(r.delivered ? 'Berildi va yuborildi' : 'Berildi, lekin yuborilmadi (mijoz botni boshlaganmi?)', !r.delivered); openUser(f.dataset.uid, 'orders'); }
  } else if (f.id === 'sform') {
    await act(() => api('/settings', { card_text: fd.card_text, referral_percent: fd.referral_percent }), 'Saqlandi');
  } else if (f.id === 'bform') {
    const seg = $('#bSeg .on')?.dataset.bseg || 'all';
    if (!(await confirmDlg('Xabar yuborilsinmi?', `${BC_SEG[seg]} yuboriladi (${$('#bAud').textContent}). Bekor qilib bo'lmaydi - avval "O'zimga test" bilan tekshiring.`, 'Yuborish'))) return;
    if (await act(() => api('/broadcast', { text: fd.text, media: $('#bMRow') && !$('#bMRow').hidden && !$('#bSend').disabled, seg, btnText: fd.btnText, btnUrl: fd.btnUrl, silent: !!f.silent.checked }), 'Yuborish boshlandi')) watchBroadcast();
  }
});

// ---------- boot ----------
(async () => { try { await api('/me'); await enter(); } catch { showLogin(); } })();
