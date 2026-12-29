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
const METHOD = { stars: ['star', 'Stars'], card: ['card', 'Karta'], click: ['card', 'Click'], balance: ['wallet', 'Balans'], grant: ['gift', "Sovg'a"] };
const pill = (s) => `<span class="pill ${esc(s)}">${esc(STATUS[s] || s)}</span>`;
// a paid order whose delivery never reached the buyer (blocked bot, undecryptable stock item, ...): needs a manual redeliver
const undeliv = (o) => (o && o.status === 'paid' && o.delivered === false ? '<span class="pill nodeliv" title="To\'langan, lekin mijozga yetib bormagan. Qayta yuborib ko\'ring">Yuborilmadi</span>' : '');
const method = (m) => { const x = METHOD[m] || ['card', m]; return `<span class="muted" style="display:inline-flex;gap:6px;align-items:center">${ic(x[0])}${esc(x[1])}</span>`; };
const money = (o) => (o.currency === 'XTR' ? `⭐ ${fmt(o.amount)}` : `${fmt(o.amount)} so'm`);
const fullName = (r) => `${clean(r.first_name)} ${clean(r.last_name)}`.trim() || 'Nomsiz';
const initials = (r) => (fullName(r).match(/[\p{L}\p{N}]/gu) || ['?']).slice(0, 2).join('');
const avatar = (r, cls = '') => `<span class="av ${cls}" style="background:hsl(${(Number(r.telegram_id ?? r.user_id ?? 0) * 47) % 360} 48% 36%)">${esc(initials(r))}</span>`;
const who = (r) => `<div class="who">${avatar({ ...r, telegram_id: r.telegram_id ?? r.user_id })}<div><b>${esc(fullName(r))}</b><span>${r.username ? '@' + esc(r.username) : 'ID ' + (r.telegram_id ?? r.user_id)}</span></div></div>`;

const TITLES = {
  server: ['Server', "Sozlamalar (ENV): kalitlar, ma'lumotlar bazasi, to'lov - o'zgartirish va qayta ishga tushirish"],
  dash: ['Dashboard', "Do'kon holati bir qarashda"], users: ['Mijozlar', 'Qidiring, balans bering, plagin sovg\'a qiling'],
  orders: ['Buyurtmalar', 'Cheklarni tekshiring va to\'lovlarni boshqaring'], analytics: ['Analitika', "Mijozlar qayerga kirib, nimani bosib, qayerdan chiqib ketayotgani"], promos: ['Promokodlar', "Stars yoki so'm sovg'a qiluvchi kodlar"], payments: ["To'lovlar tarixi", "Barcha to'lovlar, Stars to'ldirishlar, bonuslar va qaytarishlar"], products: ['Mahsulotlar', 'Plaginlar, dasturlar va AI obunalari: narx, zaxira va ko\'rinish'],
  broadcast: ['Xabar yuborish', 'Barcha mijozlarga bir vaqtda'], settings: ['Sozlamalar', "To'lov usullari va karta rekvizitlari"], click: ['Click', "Avtomatik to'lov: holat, statistika, kabinet manzillari"], reseller: ['AI reseller', "Yetkazuvchidan avtomatik sotiladigan AI obunalari (+ustama)"], referral: ['Referal dasturi', "Do'st taklif qilganlarga Stars va majburiy kanallar"],
  tts: ['Ovoz', "Matndan ovoz (Fish Audio): model, narxlar, ovozlar va statistika"],
  sched: ['⏰ Avtomatik xabar', "Belgilangan vaqtda o'zi yuboriladigan xabarlar (Toshkent vaqti)"],
};
let view = 'dash';
const stAn = { days: 7 };
const st = { users: { q: '', page: 1, active: 0 }, orders: { status: '', page: 1, q: '' }, payments: { type: '', cur: '', page: 1, q: '' } };
let productsCache = [];
let meInfo = null;   // GET /me (stockKey state, storage)

// ---------- catalog sections ----------
const SECTIONS = {
  plugin: { label: 'Plaginlar', one: 'Plagin', add: 'Yangi plagin', icon: 'box', tone: 'acc' },
  program: { label: 'Dasturlar', one: 'Dastur', add: 'Yangi dastur', icon: 'code', tone: 'info' },
  ai: { label: 'AI obunalari', one: 'AI obuna', add: 'Yangi AI obuna', icon: 'spark', tone: 'ok' },
};
const secOf = (p) => (SECTIONS[p?.section] ? p.section : 'plugin');
const DELIVERY = {
  program: { file: 'Fayl (ZIP)', link: 'Havola', text: 'Matn / kalit' },
  ai: { account: 'Akkaunt (login + parol)', link: 'Havola', text: 'Boshqa matn (kod, kalit)' },
};
const DELIVERY_S = { file: 'Fayl', account: 'Akkaunt', link: 'Havola', text: 'Matn' };
const isStock = (p) => !!p && p.delivery && p.delivery !== 'file';
const isUnique = (p) => isStock(p) && p.stock_mode !== 'shared';
const stockRows = (p) => (p && p.stock ? (p.stock.available || 0) + (p.stock.reserved || 0) + (p.stock.sold || 0) : 0);
// a "shared" product that still holds unique items (switched from unique): they are never sold, but must stay visible and deletable
const hasOrphan = (p) => isStock(p) && !isUnique(p) && stockRows(p) > 0;
const FIELD_L = { login: 'Login', password: 'Parol', link: 'Havola', text: 'Matn / kalit', note: 'Izoh' };
const ITEM_FIELDS = { account: ['login', 'password', 'note'], link: ['link', 'note'], text: ['text', 'note'] };
const ITEM_REQ = { account: ['login', 'password'], link: ['link'], text: ['text'] };
// identity of a stock item = its required fields only (the same rule as the server's fingerprint): a different note does not make a new item
const itemKey = (d, it) => JSON.stringify((ITEM_REQ[d] || []).map((k) => it[k] ?? ''));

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
// a Fish Audio cover that fails to load leaves the coloured initial behind it (inline onerror is blocked by the CSP)
document.addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement && e.target.closest('.tt-cv')) e.target.remove(); }, true);
function showLogin() { $('#app').hidden = true; $('#login').hidden = false; $('#pw').value = ''; }
async function enter() {
  $('#login').hidden = true; $('#app').hidden = false; await show(view); pollBadge();
  // uploads on Render's temporary disk vanish at the next deploy: say so loudly instead of letting products lose their files
  api('/settings').then((st) => { const d = $('#clickDot'); if (d) { d.hidden = !!st.click?.enabled; d.title = 'Click sozlanmagan'; } }).catch(() => {});
  // the voice feature switched on but not working (no key / no voice): a dot on "Ovoz"
  api('/tts?days=1').then((t) => { const d = $('#ttsDot'); if (d) { d.hidden = !(t.config.on && !t.enabled); d.title = 'Ovoz yoqilgan, lekin ishlamayapti'; } }).catch(() => {});
  api('/me').then((m) => { meInfo = m; updateKeyBars(); const w = $('#warnbar'); w.hidden = !m.ephemeral; if (m.ephemeral) w.innerHTML = `${ic('x')}<span><b>Fayllar vaqtinchalik diskda saqlanyapti.</b> Render qayta ishga tushganda yangi yuklangan video va ZIP fayllar yo'qoladi. Render → Environment bo'limida <code>R2_ACCOUNT_ID</code>, <code>R2_ACCESS_KEY_ID</code>, <code>R2_SECRET_ACCESS_KEY</code>, <code>R2_BUCKET_NAME</code> ni to'g'ri kiriting.</span>`; }).catch(() => {});
}
// STOCK_KEY: without it account / key stock is stored as plain text; with a wrong one the sealed items cannot be opened
function updateKeyBars() {
  const a = $('#keybar'), b = $('#keybar2');
  const stock = productsCache.filter(isStock);
  const open = meInfo && meInfo.stockKey && meInfo.stockKey.configured === false && stock.length > 0;
  a.hidden = !open;
  if (open) a.innerHTML = `${ic('alert')}<span><b>Parollar bazada ochiq matnda saqlanyapti.</b> Akkaunt, havola va kalit zaxirasi (${stock.length} ta mahsulot) shifrlanmagan. Render → Environment bo'limida <code>STOCK_KEY</code> ga uzun tasodifiy qator (32+ belgi) kiriting; keyin qo'shiladigan elementlar shifrlanadi (avvalgilari ochiq qoladi). Kalitni keyin o'zgartirmang va yo'qotmang.</span>`;
  const bad = productsCache.filter((p) => p.shared_state === 'unreadable');
  b.hidden = !bad.length;
  if (bad.length) b.innerHTML = `${ic('x')}<span><b>Ba'zi ma'lumotlarni o'qib bo'lmayapti.</b> ${esc(bad.map((p) => p.name).join(', '))}: umumiy ma'lumot shifrlangan, lekin <code>STOCK_KEY</code> mos kelmayapti. Mijozlarga bu ma'lumot berilmaydi. To'g'ri kalitni qaytaring yoki ma'lumotni qaytadan kiriting.</span>`;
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
$('#gs').addEventListener('keydown', (e) => { if (e.key === 'Enter') { st.users = { q: e.target.value.trim(), page: 1, active: 0 }; show('users'); } });
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !$('#app').hidden) { e.preventDefault(); $('#gs').focus(); }
  if (e.key === 'Escape') { if (document.body.classList.contains('nav-open')) { document.body.classList.remove('nav-open'); return; } if (!$('#dlg').hidden) return $('#dlgNo').click(); if (!$('#sced').hidden) return void scTryClose(); if (!$('#drawer').hidden && $('#drawer').classList.contains('over')) return closeDrawer(); if (!$('#stockmodal').hidden) return void tryCloseStock(); if (!$('#pmodal').hidden) { $('#pmodal').hidden = true; ttStop(); return; } if (!$('#lightbox').hidden) return closeLightbox(); if (ed) return void tryCloseEditor(); closeDrawer(); }
});
async function pollBadge() {
  if ($('#app').hidden) return;
  const d = await api('/orders?status=review&page=1').catch(() => null);
  if (d) { const b = $('#badge'); b.hidden = !d.total; b.textContent = d.total; }
}
setInterval(pollBadge, 45000);

async function show(v) {
  view = v; ttStop(); if (v !== 'sched') scStop();
  $$('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  $('#title').textContent = TITLES[v][0]; $('#subtitle').textContent = TITLES[v][1];
  const el = $('#view');
  el.innerHTML = skeleton(110, 3);
  try { await ({ dash, analytics, users, orders, payments, promos, products, settings, broadcast, click: clickPage, referral, reseller: resellerPage, tts: ttsPage, sched: schedPage, server: serverPage }[v])(el); }
  catch (e) { if (e.message !== 'Sessiya tugadi') el.innerHTML = `<div class="card empty">${ic('x')}<b>Xatolik</b><span>${esc(e.message)}</span></div>`; }
  el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
}

// ---------- Server (ENV): the server's .env, secrets masked; every change needs the admin password again ----------
let envPass = { v: '', at: 0 };   // remembered 10 minutes in this tab only
const envPw = () => (envPass.v && Date.now() - envPass.at < 10 * 60e3 ? envPass.v : '');
async function serverPage(el) {
  const d = await api('/server/env');
  const row = (k) => `<tr><td><code>${esc(k.name)}</code>${k.required ? ' <span class="tag warn">majburiy</span>' : ''}${k.danger ? ' <span class="tag bad" title="Ehtiyot bo\'ling">⚠</span>' : ''}<div class="muted" style="font-size:12px">${esc(k.help)}</div></td>
    <td>${k.fromProcess ? '<span class="tag info" title="Qiymat tizim muhitidan keladi (masalan Render): panel uni o\'zgartira olmaydi">tizim muhitidan</span>' : k.set ? `<span class="ok">✓</span> <code>${esc(k.shown)}</code>` : '<span class="muted">yo\'q</span>'}${k.pending ? ' <span class="tag acc" title="Qayta ishga tushirilganda kuchga kiradi">kutilmoqda</span>' : ''}</td>
    <td style="width:1%"><div style="display:flex;gap:6px;justify-content:flex-end;white-space:nowrap"><button class="btn sm" data-envset="${esc(k.name)}"${k.fromProcess ? ' disabled' : ''}>${ic('edit')}${k.set ? "O'zgartirish" : 'Kiritish'}</button>${k.set && !k.required && !k.fromProcess ? `<button class="icon-btn sm" data-envdel="${esc(k.name)}" title="O'chirish">${ic('trash')}</button>` : ''}</div></td></tr>`;
  el.innerHTML = `<div class="card"><div class="card-h"><h3>${ic('key')}Server sozlamalari (ENV)</h3>
      <div>${d.managed ? '<span class="tag ok" title="systemd: qayta ishga tushirish shu yerdan">avtomatik qayta ishga tushadi</span>' : '<span class="tag warn">qo\'lda qayta ishga tushiriladi</span>'}</div></div>
      <p class="muted" style="margin:0 0 10px;font-size:13px">Qiymatlar serverdagi <code>${esc(d.file)}</code> faylida saqlanadi. Maxfiy kalitlar to'liq ko'rsatilmaydi (oxirgi 4 belgi). Har bir o'zgarish admin parolini so'raydi va <b>qayta ishga tushirilganda</b> kuchga kiradi.</p>
      ${d.pending.length ? `<div class="dm-note warn">${ic('alert')}<span><b>${d.pending.length} ta o'zgarish</b> qayta ishga tushirishni kutmoqda: ${d.pending.map((n) => `<code>${esc(n)}</code>`).join(', ')}</span></div>` : ''}
      <div class="row-act" style="margin-top:10px"><button class="btn primary" id="envRestart"${d.managed ? '' : ' disabled'}>${ic('refresh')}Qayta ishga tushirish</button></div></div>
    ${d.groups.map(([g, label]) => `<div class="card" style="margin-top:16px"><div class="card-h"><h3>${esc(label)}</h3></div><div class="tbl"><div class="tbl-scroll"><table><tbody>${d.keys.filter((k) => k.group === g).map(row).join('')}</tbody></table></div></div></div>`).join('')}`;
  const redraw = () => serverPage(el);
  el.querySelectorAll('[data-envset]').forEach((b) => b.addEventListener('click', () => envDialog(d.keys.find((k) => k.name === b.dataset.envset), redraw)));
  el.querySelectorAll('[data-envdel]').forEach((b) => b.addEventListener('click', () => envDialog(d.keys.find((k) => k.name === b.dataset.envdel), redraw, true)));
  $('#envRestart').addEventListener('click', () => envDialog(null, redraw, false, true));
}
// one dialog for: set a value / delete it / restart - with the admin password (remembered 10 minutes)
function envDialog(k, redraw, del = false, restart = false) {
  const title = restart ? 'Serverni qayta ishga tushirish' : del ? `${k.name} ni o'chirish` : `${k.name}`;
  $('#pmcard').innerHTML = `<form id="envForm" novalidate><h3>${esc(title)}</h3>
    ${restart ? '<p class="muted">Server 10-20 soniya ishlamaydi, keyin saqlangan sozlamalar bilan ishga tushadi.</p>' : del ? '<p class="muted">Bu sozlama serverdan olib tashlanadi.</p>'
      : `<p class="muted" style="margin-top:0">${esc(k.help)}${k.set ? ` · hozir: <code>${esc(k.shown)}</code>` : ''}</p>${k.danger ? `<div class="dm-note warn">${ic('alert')}<span>Ehtiyot bo'ling: bu kalit o'zgarsa, eski shifrlangan zaxira ochilmay qoladi.</span></div>` : ''}
      <label class="field"><span>Yangi qiymat</span><input name="value" type="${k.secret ? 'password' : 'text'}" autocomplete="off" spellcheck="false" required></label>`}
    <label class="field"${envPw() ? ' hidden' : ''}><span>Admin paroli <em class="muted">(tasdiqlash uchun)</em></span><input name="password" type="password" autocomplete="current-password" value="${esc(envPw())}"></label>
    <div id="envErr" class="form-err" hidden></div>
    <div class="dlg-act" style="margin-top:16px"><button type="button" class="btn" data-pm-close>Bekor qilish</button><button class="btn ${del || restart ? 'danger' : 'primary'}">${ic(restart ? 'refresh' : del ? 'trash' : 'check')}${restart ? 'Qayta ishga tushirish' : del ? "O'chirish" : 'Saqlash'}</button></div></form>`;
  $('#pmodal').hidden = false;
  const f = $('#envForm'); (f.value || f.password)?.focus();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#envErr'); err.hidden = true;
    const pw = f.password.value; const btn = f.querySelector('button.btn:not([data-pm-close])'); btn.disabled = true;
    try {
      if (restart) {
        await api('/server/restart', { password: pw });
        envPass = { v: pw, at: Date.now() }; $('#pmodal').hidden = true;
        toast('Server qayta ishga tushmoqda…');
        $('#view').innerHTML = `<div class="card empty">${ic('refresh')}<b>Qayta ishga tushmoqda…</b><span>Sahifa o'zi yangilanadi</span></div>`;
        const t0 = Date.now(); await new Promise((r) => setTimeout(r, 4000));
        for (;;) { try { const r = await fetch(`${BASE}/api/server/env`, { credentials: 'same-origin' }); if (r.ok || r.status === 401) break; } catch { /* still down */ } if (Date.now() - t0 > 90000) break; await new Promise((r) => setTimeout(r, 2000)); }
        location.reload(); return;
      }
      const body = del ? { password: pw, unset: [k.name] } : { password: pw, set: { [k.name]: f.value.value } };
      await api('/server/env', body);
      envPass = { v: pw, at: Date.now() };
      $('#pmodal').hidden = true; toast(del ? "O'chirildi - qayta ishga tushiring" : 'Saqlandi - qayta ishga tushiring'); redraw();
    } catch (e2) {
      if (e2.message === 'Sessiya tugadi') return;
      if (e2.field === 'password') { envPass = { v: '', at: 0 }; f.password.closest('label').hidden = false; f.password.value = ''; }
      err.textContent = e2.message; err.hidden = false; btn.disabled = false;
    }
  });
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
      ${kpi('link', 'info', 'Referallar', s.referrals, d.referral ? `${fmt(d.referral.rewarded)} ta shart bajargan · ⭐ ${fmt(d.referral.starsPaid)} berilgan` : 'taklif qilingan do\'stlar', null, '')}
      ${kpi('wallet', 'ok', 'Mijozlar balansi', s.balances, "jami so'm", null, '')}
      ${kpi('star', 'warn', 'Stars hisoblar', s.star_wallets || 0, "mijozlar hisobidagi ⭐ jami", null, '')}
      ${kpi('star', 'acc', "Stars to'ldirishlar", s.star_topups || 0, `${fmt(s.star_topup_n || 0)} ta to'ldirish`, null, '')}
    </div>
    ${(s.lowStock || []).length ? `<div class="grid cols-2" style="margin-bottom:16px">${stockCard(s.lowStock)}${sectionsCard(s.sections)}</div>` : `<div style="margin-bottom:16px">${sectionsCard(s.sections, true)}</div>`}
    <div class="grid cols-2" style="margin-bottom:16px">
      <div class="card"><div class="card-h"><h3>So'nggi 30 kun</h3><div class="seg" id="seg">${Object.entries(METRIC).map(([k, v]) => `<button data-seg="${k}">${v[0]}</button>`).join('')}</div></div>
        <div class="total-line" id="chartTotal"></div><div class="chart" id="chart"></div></div>
      <div class="card"><div class="card-h"><h3>Tasdiq kutayotgan cheklar</h3>${s.review ? `<button class="btn sm" data-go="orders">Hammasi</button>` : ''}</div>
        ${d.pending.length ? d.pending.slice(0, 5).map(pendingRow).join('') : emptyState('Hammasi tekshirilgan', "Yangi cheklar shu yerda chiqadi")}</div>
    </div>
    <div class="grid cols-3">
      <div class="card"><div class="card-h"><h3>Eng ko'p sotilgan</h3></div>${s.perProduct.length ? s.perProduct.slice(0, 6).map((r) => `<div class="hbar-row"><span class="nm">${esc(names.get(r.product_id) || r.product_id)}</span><div class="hbar"><i style="width:${(Number(r.n) / topMax) * 100}%"></i></div><span class="v">${r.n}</span></div>`).join('') : emptyState("Hali sotuv yo'q")}</div>
      <div class="card"><div class="card-h"><h3>So'nggi buyurtmalar</h3><button class="btn sm" data-go="orders">Hammasi</button></div><div class="feed">${d.recent.length ? d.recent.map((o) => `<div class="feed-i" data-open-user="${o.user_id}" style="cursor:pointer">${avatar({ ...o, telegram_id: o.user_id })}<div class="t"><b>${esc(fullName(o))}</b><span>${esc(o.product_name)}</span></div><div class="r">${money(o)}<small>${pill(o.status)}</small></div></div>`).join('') : emptyState("Buyurtma yo'q")}</div></div>
      <div class="card"><div class="card-h"><h3>Eng faol taklif qiluvchilar</h3></div><div class="feed">${d.inviters.length ? d.inviters.map((u) => `<div class="feed-i" data-open-user="${u.telegram_id}" style="cursor:pointer">${avatar(u)}<div class="t"><b>${esc(fullName(u))}</b><span>${u.username ? '@' + esc(u.username) : 'ID ' + u.telegram_id}</span></div><div class="r">${u.n} ta<small>⭐ ${fmt(u.stars)}${Number(u.earned) > 0 ? ` · ${fmt(u.earned)} so'm` : ''}</small></div></div>`).join('') : emptyState("Hali referal yo'q", "Do'stlarini taklif qilganlar shu yerda")}</div></div>
    </div>`;
  renderChart(); animateCounts(el); updateKeyBars();
}
// "Zaxira kam / tugagan": active unique-stock products with <= 2 items left (stats.lowStock)
function stockCard(low) {
  const out = low.some((x) => x.available === 0);
  return `<div class="card ${low.length ? `alert${out ? ' crit' : ''}` : ''}"><div class="card-h"><h3>Zaxira kam / tugagan</h3>${low.length ? `<span class="tag ${out ? 'bad' : 'warn'}">${low.length} ta mahsulot</span>` : ''}</div>
    ${low.length ? low.map((x) => `<div class="lowrow"><span class="chip-ic ${x.available ? 'warn' : 'bad'}">${ic('alert')}</span><div class="t"><b>${esc(x.name)}</b><span>${x.available ? `Faqat <i class="warn">${x.available} ta</i> qoldi` : '<i class="bad">Tugagan</i>: mijozlar sotib ola olmaydi'}</span></div><button class="btn sm ${x.available ? '' : 'primary'}" data-stock="${esc(x.id)}">${ic('layers')}Zaxira</button></div>`).join('')
      : emptyState('Zaxira yetarli', "Akkaunt, havola va kalit mahsulotlarida 2 tadan ko'p element bor")}</div>`;
}
function sectionsCard(sec, stockOk = false) {
  sec = sec || {};
  return `<div class="card${stockOk ? ' secs-wide' : ''}"><div class="card-h"><h3>Sotuvdagi mahsulotlar</h3>${stockOk ? `<span class="tag ok" title="Akkaunt, havola va kalit mahsulotlarida 2 tadan ko'p element bor">${ic('check')}Zaxira yetarli</span>` : '<span class="muted">bo\'limlar bo\'yicha</span>'}</div><div class="secs">${Object.entries(SECTIONS).map(([k, v]) => `<button class="sec-t ${v.tone}" data-gosec="${k}">${ic(v.icon)}<b>${fmt(sec[k] || 0)}</b><span>${v.label}</span></button>`).join('')}</div></div>`;
}
function pendingRow(o) {
  return `<div class="pend"><div class="th" data-receipt="${o.id}">${o.has_receipt ? `<img loading="lazy" data-fb="1" alt="" src="${BASE}/api/receipt/${o.id}">` : ic('image')}</div>
    <div class="t"><b>${esc(fullName(o))}</b><span>${esc(o.product_name)} · ${money(o)} · ${ago(o.created_at)}</span></div>
    <div class="act"><button class="btn sm good" title="Tasdiqlash" data-oact="approve:${o.id}">${ic('check')}<span>Tasdiqlash</span></button><button class="btn sm danger" title="Rad etish" data-oact="reject:${o.id}">${ic('x')}<span>Rad</span></button></div></div>`;
}

// ---------- users ----------
let uTimer;
// referral status of one invited friend (legacy = invited under the old 10 % scheme)
const refSt = (r) => (r.status === 'rewarded' ? `<span class="starv">+⭐ ${fmt(r.bonus_stars)}</span><small>shart bajargan</small>` : r.status === 'pending' ? `<span class="warn">Kutmoqda</span><small>shartni bajarmagan</small>` : `${fmt(r.total_bonus)} so'm<small>eski tizim</small>`);
const refCell = (r) => `${r.referrals_count}${r.referral_stars ? ` <b class="starv" title="Referaldan topilgan Stars">⭐ ${fmt(r.referral_stars)}</b>` : ''}${r.referrals_pending ? ` <span class="tag warn" title="Shartni hali bajarmagan do'stlar">${fmt(r.referrals_pending)} kutmoqda</span>` : ''}`;
async function users(el) {
  const { q, page, active = 0 } = st.users;
  const d = await api(`/users?q=${encodeURIComponent(q)}&page=${page}${active ? `&active=${active}` : ''}`);
  const c = d.counts || {};
  const chips = [[0, 'Hammasi', c.all], [1, '1 kun ichida aktiv', c.d1], [7, '7 kun ichida aktiv', c.d7], [30, '30 kun ichida aktiv', c.d30]]
    .map(([v, l, n]) => `<button class="u-act${(d.active || 0) === v ? ' on' : ''}" data-uact="${v}">${v ? '<i></i>' : ''}${l}<b>${fmt(n || 0)}</b></button>`).join('');
  el.innerHTML = `<div class="toolbar"><label class="gsearch grow" style="width:auto">${ic('search')}<input id="uq" placeholder="Ism, @username, telefon yoki ID" value="${esc(q)}" autocomplete="off"></label><span class="muted">${fmt(d.total)} ta mijoz</span></div>
    <div class="u-acts" title="Bot yoki Mini App'dan oxirgi foydalangan vaqti bo'yicha">${chips}</div>
    <div class="tbl t-users"><div class="tbl-scroll"><table><thead><tr><th>Mijoz</th><th>Telefon</th><th class="num">Balans (so'm)</th><th class="num">Stars hisob</th><th class="num">Xaridlar</th><th class="num">Referal</th><th>Oxirgi faollik</th><th>Qo'shildi</th></tr></thead><tbody>
    ${d.rows.map((r) => `<tr class="click" data-open-user="${r.telegram_id}"><td>${who(r)}</td><td>${r.phone ? `${esc(r.phone)} ${r.phone_verified ? `<span class="ok" title="Tasdiqlangan">${ic('check')}</span>` : ''}` : '<span class="dim">—</span>'}</td><td class="num"><b>${fmt(r.balance_uzs)}</b>${srcChips(r.src?.uzs)}</td><td class="num">${r.balance_stars ? `<b class="starv">⭐ ${fmt(r.balance_stars)}</b>${srcChips(r.src?.stars)}` : '<span class="dim">0</span>'}</td><td class="num">${r.purchases_count}</td><td class="num">${refCell(r)}</td><td class="muted">${r.last_seen ? ago(epoch(r.last_seen)) : '<span class="dim">—</span>'}</td><td class="muted">${ago(epoch(r.created_at))} ${r.is_blocked ? '<span class="tag bad">blok</span>' : ''}${r.is_admin ? '<span class="tag acc">admin</span>' : ''}</td></tr>`).join('') || `<tr><td colspan="8">${active ? emptyState('Bu davrda aktiv mijoz yo\'q', "Boshqa davrni tanlang") : emptyState('Mijoz topilmadi', "Boshqa so'z bilan urinib ko'ring")}</td></tr>`}
    </tbody></table></div></div>${pager(d.page, d.total, d.per, 'users')}`;
  el.querySelectorAll('[data-uact]').forEach((b) => b.addEventListener('click', () => { st.users = { ...st.users, active: Number(b.dataset.uact), page: 1 }; show('users'); }));
  const inp = $('#uq');
  inp.addEventListener('input', () => { clearTimeout(uTimer); uTimer = setTimeout(() => { st.users = { q: inp.value.trim(), page: 1, active: st.users.active }; show('users').then(() => { const n = $('#uq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 380); });
}

// drawer
let dstate = null;
function closeDrawer() { $('#drawer').hidden = true; $('#drawer').classList.remove('over'); dstate = null; }
$('#dclose').addEventListener('click', closeDrawer);
$('#drawer .scrim').addEventListener('click', closeDrawer);
async function openUser(id, tab = 'info') {
  $('#drawer').hidden = false; $('#drawer').classList.toggle('over', !$('#stockmodal').hidden);   // opened from the stock manager: show it above
  $('#dbody').innerHTML = `<div style="padding:30px">${skeleton(70, 4)}</div>`;
  const [d, prods] = await Promise.all([api(`/users/${id}`), productsCache.length ? productsCache : api('/products')]);
  productsCache = prods; dstate = { id, d, tab };
  renderDrawer();
}
// grant picker: plugins first (as always), then programs and AI products; an empty stock is marked
function grantOptions() {
  const one = (x) => `<option value="${esc(x.id)}">${esc(x.name)}${isUnique(x) && x.stock && x.stock.available === 0 ? ' (zaxira yo\'q)' : ''}</option>`;
  const groups = Object.entries(SECTIONS).map(([k, v]) => [v.label, productsCache.filter((x) => secOf(x) === k)]).filter(([, l]) => l.length);
  return groups.length === 1 ? groups[0][1].map(one).join('') : groups.map(([l, list]) => `<optgroup label="${esc(l)}">${list.map(one).join('')}</optgroup>`).join('');
}
function renderDrawer() {
  const { id, d, tab } = dstate; const p = d.profile; const u = d.user;
  const tabs = [['info', 'Umumiy'], ['msg', `Xabar${d.messages?.length ? ` (${d.messages.length})` : ''}`], ['orders', `Buyurtmalar (${d.orders.length})`], ['balance', 'Balans'], ['refs', `Referal (${p.referrals_count})`]];
  let body = '';
  if (tab === 'msg') {
    body = dmHtml();
  } else if (tab === 'info') {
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
      <h4>Mahsulot sovg'a qilish</h4>
      <form id="grantform" class="inline-form" data-uid="${id}"><select name="product">${grantOptions()}</select><button class="btn">${ic('gift')}Berish va yuborish</button></form>
      <h4>Holat</h4><button class="btn ${u.is_blocked ? 'good' : 'danger'}" data-block="${u.is_blocked ? 0 : 1}">${ic('ban')}${u.is_blocked ? 'Blokdan chiqarish' : 'Bloklash'}</button>`;
  } else if (tab === 'orders') {
    body = d.orders.length ? d.orders.map((o) => `<div class="list-i"><div class="l"><b>${esc(o.product_name)}</b><span>${pid(o)} · ${method(o.method)} · ${dt(o.created_at)}</span></div><div class="r">${money(o)}<small>${pill(o.status)}${undeliv(o)}</small></div></div>`).join('') : emptyState("Buyurtma yo'q");
  } else if (tab === 'balance') {
    const tm = (t) => (t.currency === 'XTR' ? `⭐ ${fmt(Math.abs(t.delta))}` : `${fmt(Math.abs(t.delta))} so'm`);
    body = `<div class="list-i" style="background:var(--acc-bg)"><div class="l"><b>Balans</b><span>so'm hisob</span>${srcChips(d.src?.uzs)}</div><div class="r" style="font-size:18px">${fmt(p.balance_uzs)} so'm</div></div>
      <div class="list-i" style="background:var(--warn-bg)"><div class="l"><b>Stars hisob</b><span>hozirgi hisob qayerdan kelgan</span>${srcChips(d.src?.stars)}</div><div class="r" style="font-size:18px">⭐ ${fmt(p.balance_stars)}</div></div>`
      + (d.tx.length ? d.tx.map((t) => `<div class="list-i"><div class="l"><b>${t.currency === 'XTR' ? '⭐ ' : ''}${t.paid_real ? '💳 ' : ''}${esc({ topup: "To'ldirish", referral: 'Referal bonus', purchase: 'Xarid', refund: 'Qaytarish', admin: 'Admin', promo: 'Promokod' }[t.type] || t.type)}</b><span>${esc(t.note || '')} · ${dt(t.created_at)}</span>${t.type === 'topup' && t.has_charge ? `<button class="btn sm" style="margin-top:6px" data-rtopup="${t.id}">↩ Telegram orqali qaytarish</button>` : ''}</div><div class="r ${t.delta > 0 ? 'ok' : 'bad'}">${t.delta > 0 ? '+' : '-'}${tm(t)}<small>qoldiq ${fmt(t.balance_after)}${t.currency === 'XTR' ? ' ⭐' : ''}</small></div></div>`).join('') : emptyState("Harakat yo'q"));
  } else {
    body = `<div class="list-i" style="background:var(--warn-bg)"><div class="l"><b>Jami daromad</b><span>${p.referrals_count} ta taklif · ${fmt(p.referrals_rewarded)} ta shart bajargan${p.referrals_pending ? ` · ${fmt(p.referrals_pending)} ta kutmoqda` : ''}</span></div><div class="r" style="font-size:18px">⭐ ${fmt(p.referral_stars)}${Number(p.referral_earned) > 0 ? `<small>eski bonus: ${fmt(p.referral_earned)} so'm</small>` : ''}</div></div>`
      + (d.refs.length ? d.refs.map((r) => `<div class="list-i" data-open-user="${r.telegram_id}" style="cursor:pointer"><div class="l">${who(r)}</div><div class="r">${refSt(r)}</div></div>`).join('') : emptyState("Hali hech kimni taklif qilmagan"));
  }
  $('#dbody').innerHTML = `<div class="dh">${avatar({ ...p }, 'lg')}<div><h2>${esc(fullName(p))}</h2><div class="muted">${p.username ? '@' + esc(p.username) : 'username yo\'q'} ${u.is_blocked ? '<span class="tag bad">bloklangan</span>' : ''}${u.is_admin ? '<span class="tag acc">admin</span>' : ''}</div></div>${tab === 'msg' ? '' : `<button class="btn sm dm-open" data-dtab="msg">${ic('send')}Xabar yozish</button>`}</div>
    <div class="dstats"><div class="dstat"><span>Balans (so'm)</span><b>${fmt(p.balance_uzs)}</b></div><div class="dstat star"><span>Stars hisob</span><b>⭐ ${fmt(p.balance_stars)}</b></div><div class="dstat"><span>Xaridlar</span><b>${p.purchases_count}</b></div><div class="dstat"><span>Referal</span><b>${p.referrals_count}</b>${p.referrals_count ? `<small class="muted">⭐ ${fmt(p.referral_stars)}${p.referrals_pending ? ` · ${fmt(p.referrals_pending)} kutmoqda` : ''}</small>` : ''}</div></div>
    <div class="tabs">${tabs.map(([k, l]) => `<button class="${k === tab ? 'on' : ''}" data-dtab="${k}">${l}</button>`).join('')}</div><div class="dsec">${body}</div>`;
  if (tab === 'msg') wireDm();
}

// ---------- private message to this customer (drawer tab "Xabar") ----------
const DM_TPL = [
  ['👋 Salom', 'Assalomu alaykum, {ism}! '],
  ["✅ To'lov qabul qilindi", "Assalomu alaykum, {ism}! To'lovingiz qabul qilindi ✅ Mahsulot botda sizga yuborildi."],
  ['📦 Mahsulot yuborildi', "{ism}, buyurtmangiz tayyor 📦 Botdagi <b>Xaridlarim</b> bo'limidan yuklab olishingiz mumkin."],
  ['🛠 Yordam', "{ism}, savolingizni ko'rdik. Muammoni batafsilroq yozib yuboring - albatta yordam beramiz 🙌"],
  ['🙏 Rahmat', "{ism}, xaridingiz uchun rahmat! 🙏 Fikringizni yozib qoldirsangiz, juda xursand bo'lamiz."],
];
const DM_KIND = { photo: ['🖼', 'Rasm'], video: ['🎬', 'Video'], document: ['📎', 'Fayl'] };
const dmDraft = () => (dstate.dm ||= { text: '', rows: [], header: true, silent: false, media: null, url: null });
// the customer's name inside the preview (the server puts the same, escaped, into the real message)
const dmFill = (t) => t.replace(/\{ism\}/gi, dstate.d.profile.first_name || '');
function dmBubble(m) {
  const k = m.media_kind ? DM_KIND[m.media_kind] : null;
  return `<div class="dm-msg ${m.ok ? '' : 'fail'}">
    ${k ? `<div class="dm-att">${k[0]} ${k[1]}${m.media_name ? ` · ${esc(m.media_name)}` : ''}</div>` : ''}
    ${m.text ? `<div class="dm-txt">${bubbleText(m.text)}</div>` : ''}
    ${kbStatic(m.buttons)}
    <div class="dm-meta">${dt(m.created_at)} · ${m.ok ? `<span class="ok">${ic('check')}Yetkazildi</span>` : `<span class="bad" title="${esc(m.error || '')}">${ic('x')}${esc(m.error || 'Yetkazilmadi')}</span>`}</div></div>`;
}
function dmHtml() {
  const { d } = dstate; const u = d.user; const f = dmDraft(); const list = [...(d.messages || [])].reverse();
  return `<div class="dm">
    ${u.is_blocked ? `<div class="dm-note warn">${ic('alert')}Bu mijoz do'konda bloklangan - xabar baribir yetkaziladi.</div>` : ''}
    <div class="dm-thread" id="dmThread">${list.length ? list.map(dmBubble).join('') : `<div class="dm-empty">${ic('send')}<b>Hali xabar yozilmagan</b><span>Bu yerda yozgan xabaringiz faqat shu mijozga, bot orqali boradi.</span></div>`}
      <div class="dm-msg draft" id="dmDraftB"${f.text.trim() || f.media ? '' : ' hidden'}><div class="dm-att" id="dmDraftAtt" hidden></div><div class="dm-txt" id="dmDraftTxt"></div><div id="dmDraftKb"></div><div class="dm-meta">Ko'rinishi · hali yuborilmagan</div></div></div>
    <form id="dmform" class="dm-box" data-uid="${dstate.id}">
      <div class="dm-tpl">${DM_TPL.map((x, i) => `<button type="button" class="btn sm" data-dmtpl="${i}">${x[0]}</button>`).join('')}</div>
      <div class="fmt-bar"><button type="button" class="btn sm" data-fmt="b" title="Qalin"><b>B</b></button><button type="button" class="btn sm" data-fmt="i" title="Qiya"><i>I</i></button><button type="button" class="btn sm" data-fmt="u" title="Tagiga chizilgan"><u>U</u></button><button type="button" class="btn sm" data-fmt="s" title="O'chirilgan"><s>S</s></button><button type="button" class="btn sm" data-fmt="blockquote">❝</button><button type="button" class="btn sm" data-fmt="code">&lt;/&gt;</button><button type="button" class="btn sm" data-dmname title="Mijozning ismi qo'yiladi">{ism}</button></div>
      <textarea name="text" id="dmText" maxlength="4000" placeholder="Faqat shu mijozga boradigan xabar…  (Ctrl+Enter - yuborish)">${esc(f.text)}</textarea>
      <div class="bc-media"><label class="drop"><input type="file" id="dmFile" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.pdf,.zip,.txt,.doc,.docx,.xlsx,.mp3,.json" hidden>${ic('plus')}<span id="dmFileNm">Rasm, video yoki fayl biriktirish <em class="muted">(ixtiyoriy)</em></span></label>
        <div class="bc-mrow" id="dmMRow" hidden><span class="muted" id="dmMInfo"></span><button type="button" class="btn sm danger" id="dmMDel">Olib tashlash</button></div><div class="prog hidden" id="dmMProg"><i></i></div></div>
      <div class="kb" id="dmKb"></div>
      <div class="dm-opts"><label class="bc-silent"><input type="checkbox" id="dmHeader"${f.header ? ' checked' : ''}> «✉️ Admin xabari» sarlavhasi <em class="muted">(mijoz tilida)</em></label><label class="bc-silent"><input type="checkbox" id="dmSilent"${f.silent ? ' checked' : ''}> Ovozsiz</label></div>
      <div class="row-act dm-foot"><span class="muted" id="dmCount">0 / 4000</span><button class="btn primary" id="dmSend">${ic('send')}Yuborish</button></div>
    </form></div>`;
}
function wireDm() {
  const f = dmDraft(); const t = $('#dmText'); if (!t) return;
  const th = $('#dmThread'); th.scrollTop = th.scrollHeight;
  const upd = () => {
    f.text = t.value; f.header = $('#dmHeader').checked; f.silent = $('#dmSilent').checked;
    $('#dmCount').textContent = `${t.value.length} / 4000`;
    const body = dmFill(t.value.trim());
    const hdr = f.header ? `✉️ <b>${({ en: 'Message from the admin', ru: 'Сообщение от администрации' })[dstate.d.user.lang] || 'Admin xabari'}</b>` : '';
    const has = !!(body || f.media);
    const b = $('#dmDraftB'); b.hidden = !has;
    $('#dmDraftTxt').innerHTML = has ? bubbleText(hdr && body ? `${hdr}\n\n${body}` : hdr || body).replace(/&lt;(\/?)b&gt;/g, '<$1b>') : '';
    $('#dmDraftKb').innerHTML = kbPreview(f.rows);
    const att = $('#dmDraftAtt'); att.hidden = !f.media;
    if (f.media) att.innerHTML = f.media.kind === 'photo' && f.url ? `<img src="${f.url}" alt="">` : `${DM_KIND[f.media.kind][0]} ${esc(f.media.file.name)}`;
    $('#dmMRow').hidden = !f.media;
    if (f.media) $('#dmMInfo').textContent = `${DM_KIND[f.media.kind][1]} · ${f.media.file.name} · ${(f.media.file.size / 1048576).toFixed(1)} MB${f.media.ready ? ' · tayyor ✓' : ' · yuklanmoqda…'}`;
    $('#dmSend').disabled = !!(f.media && !f.media.ready) || !has;
    if (b.getBoundingClientRect().bottom > th.getBoundingClientRect().bottom) th.scrollTop = th.scrollHeight;
  };
  $('#dmform').addEventListener('input', upd); $('#dmform').addEventListener('change', upd);
  kbMount($('#dmKb'), f.rows, upd);
  t.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!$('#dmSend').disabled) $('#dmform').requestSubmit(); } });
  $('#dmFile').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (f.url) URL.revokeObjectURL(f.url); f.url = URL.createObjectURL(file);
    const kind = /^image\/(jpeg|png|webp)$/.test(file.type) ? 'photo' : /^video\/(mp4|webm|quicktime)$/.test(file.type) ? 'video' : 'document';
    const m = (f.media = { file, kind, ready: false }); upd();
    const pg = $('#dmMProg'); pg.classList.remove('hidden'); const bar = pg.querySelector('i'); bar.style.width = '0';
    try { await xhrPut(`${BASE}/api/users/${dstate.id}/message/media?kind=${kind}&name=${encodeURIComponent(file.name)}`, file, (r) => { bar.style.width = Math.round(r * 100) + '%'; }, { 'x-admin': '1' }); if (f.media === m) m.ready = true; }
    catch (err) { toast(err.message, true); if (f.media === m) f.media = null; }
    $('#dmMProg')?.classList.add('hidden'); if ($('#dmText')) upd();
  });
  $('#dmMDel').addEventListener('click', async () => { f.media = null; $('#dmFile').value = ''; upd(); await api(`/users/${dstate.id}/message/media/clear`, {}).catch(() => {}); });
  upd(); t.focus(); t.setSelectionRange(t.value.length, t.value.length);
}
async function sendDm(form) {
  const f = dmDraft(); const uid = form.dataset.uid; const btn = $('#dmSend');
  if (!f.text.trim() && !f.media) return toast('Xabar matnini yozing yoki fayl biriktiring', true);
  btn.disabled = true; btn.classList.add('busy');
  const r = await act(() => api(`/users/${uid}/message`, { text: f.text, buttons: kbPayload(f.rows), header: f.header, silent: f.silent, media: !!(f.media && f.media.ready) }));
  if (!dstate || String(dstate.id) !== String(uid)) return;   // the drawer moved on meanwhile
  btn.disabled = false; btn.classList.remove('busy');
  if (!r) return;
  (dstate.d.messages ||= []).unshift(r.message);
  if (r.ok) { toast('Xabar yuborildi ✓'); if (f.url) URL.revokeObjectURL(f.url); dstate.dm = { ...f, text: '', rows: [], media: null, url: null }; $('#dmFile') && ($('#dmFile').value = ''); }
  else toast(r.error || 'Xabar yetkazilmadi', true);
  renderDrawer();
}

// ---------- orders ----------
function ordersTable(rows) {
  return `<div class="tbl t-orders"><div class="tbl-scroll"><table><thead><tr><th>To'lov ID</th><th>Mijoz</th><th>Mahsulot</th><th>Usul</th><th class="num">Summa</th><th>Holat</th><th>Vaqt</th><th class="act-col">Amallar</th></tr></thead><tbody>
  ${rows.map((o) => `<tr><td>${pid(o)}</td><td class="click" data-open-user="${o.user_id}">${who(o)}</td><td>${esc(o.product_name)}</td><td>${method(o.method)}</td><td class="num"><b>${money(o)}</b></td><td>${pill(o.status)}${undeliv(o)}</td><td class="muted" title="${dt(o.paid_at || o.created_at)}">${ago(o.paid_at || o.created_at)}</td>
  <td class="act-col"><div class="row-act">${o.has_receipt ? `<button class="btn sm" data-receipt="${o.id}" title="Chekni ko'rish">${ic('image')}Chek</button>` : ''}
  ${o.status === 'review' ? `<button class="btn sm good" data-oact="approve:${o.id}">${ic('check')}Tasdiqlash</button><button class="btn sm danger" data-oact="reject:${o.id}">${ic('x')}Rad etish</button>` : ''}
  ${o.status === 'paid' ? `<button class="btn sm${o.delivered === false ? ' warnb' : ''}" data-oact="redeliver:${o.id}" title="Mahsulotni mijozga qayta yuborish">${ic('send')}${o.delivered === false ? 'Yuborish' : 'Qayta yuborish'}</button>` : ''}
  ${o.status === 'paid' && o.method === 'stars' ? `<button class="btn sm ghost" data-oact="refund:${o.id}" title="Stars qaytarish">${ic('undo')}Qaytarish</button>` : ''}</div></td></tr>`).join('') || `<tr><td colspan="8">${emptyState("Buyurtma yo'q")}</td></tr>`}
  </tbody></table></div></div>`;
}
async function orders(el) {
  const { status, page, q } = st.orders;
  const d = await api(`/orders?status=${status === 'undelivered' ? 'paid&undelivered=1' : encodeURIComponent(status)}&q=${encodeURIComponent(q)}&page=${page}`);
  const filters = [['', 'Hammasi'], ['review', 'Tekshiruvda'], ['paid', "To'langan"], ['undelivered', 'Yuborilmadi'], ['awaiting_receipt', 'Chek kutilmoqda'], ['pending', 'Kutilmoqda'], ['cancelled', 'Bekor qilingan'], ['rejected', 'Rad etilgan'], ['refunded', 'Qaytarilgan']];
  el.innerHTML = `<div class="toolbar"><label class="gsearch grow" style="width:auto">${ic('search')}<input id="oq" placeholder="To'lov ID (P-XXXXXXXX), mijoz yoki ID" value="${esc(q)}" autocomplete="off"></label></div>
    <div class="toolbar"><div class="chips">${filters.map(([k, l]) => `<button data-ost="${k}" class="${k === status ? 'on' : ''}">${l}</button>`).join('')}</div></div>${ordersTable(d.rows)}${pager(d.page, d.total, d.per, 'orders')}`;
  const inp = $('#oq');
  inp.addEventListener('input', () => { clearTimeout(uTimer); uTimer = setTimeout(() => { st.orders = { ...st.orders, q: inp.value.trim(), page: 1 }; show('orders').then(() => { const n = $('#oq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 380); });
}

// ---------- analytics: where customers go, what they tap, where they leave ----------
const AN_SCREEN = { catalog: 'Katalog', mine: 'Xaridlarim', voice: '🎙 Ovoz generatsiya', 'profile:acc': 'Profil · Hisob', 'profile:hist': 'Profil · Tarix', 'profile:ref': 'Profil · Referal', 'profile:help': 'Profil · Yordam', profile: 'Profil' };
const AN_PAYOPT = { stars: 'Telegram Stars', wallet: 'Stars hisobidan', balance: "So'm balans", card: 'Karta orqali' };
const AN_LANG = { uz: "O'zbekcha", en: 'English', ru: 'Русский' };
const AN_FAQ = ['Plagin nima?', "Plaginni qanday o'rnataman?", 'Qaysi AI agentlar bilan ishlaydi?', "To'lovni qanday qilaman?", 'Karta bilan to\'lasam fayl qachon keladi?', "To'lov ID nima?",
  "Faylni yo'qotib qo'ysam?", 'Referal dasturi', "Balansni qanday to'ldiraman?", 'Promokod nima?', 'Long / Shorts / Moslashuvchan nima?', 'Namuna video nima uchun?', 'Telefon raqam nima uchun?'];
const AN_BTN = { pg: 'Katalog sahifasi', p: 'Mahsulot kartasi', bs: 'Stars bilan sotib olish', bb: "So'm balans bilan", bw: 'Stars hisobidan', bc: 'Karta orqali', dl: 'Faylni qayta olish', dm: 'Xaridlardan mahsulot', my: 'Xaridlarim',
  pf: 'Profil', refs: 'Referallar', about: 'Plagin nima?', tu: "Stars to'ldirish", pm: 'Promokod', ph: 'Telefon raqam', lg: 'Til tanlash', ls: "Tilni o'zgartirish", home: 'Bosh sahifa', mb: 'Xaridlarga qaytish', na: 'Sotuvda yo\'q plagin',
  // text -> voice (bot)
  tt: '🎙 Ovoz generatsiya ekrani', tv: "🗣 Ovozlar ro'yxati", tvs: '🗣 Ovoz tanladi', tsp: '⚡ Tezlik ekrani', tss: '⚡ Tezlik tanladi', tfm: '🎼 Formatni almashtirdi',
  tra: '🔁 Qayta generatsiya', trv: '🗣 Boshqa ovoz bilan generatsiya', trf: '🎼 Boshqa formatda generatsiya', tc: '✂️ Uzun matnning boshini generatsiya',
  ty: "✅ Pullik generatsiyani tasdiqladi", tn: '✖️ Generatsiyani bekor qildi' };
const AN_TTS_CMD = { voice: '/voice buyrug\'i', tts: '/tts buyrug\'i' };
// where a balance came from: chips under the number (a single source shows just its name)
const SRC = { pay: ["💳 To'lov", 'ok'], promo: ['🎁 Promokod', 'warn'], admin: ['🛠 Admin', 'acc'], referral: ['🤝 Referal', 'info'], refund: ['↩ Qaytarilgan', 'bad'], other: ['Boshqa', 'dim'] };
const srcChips = (list, unit = '') => (list && list.length
  ? `<div class="srcs">${list.map((x) => `<span class="src ${SRC[x.k][1]}" title="${fmt(x.n)}${unit}">${SRC[x.k][0]}${list.length > 1 ? ` ${fmt(x.n)}` : ''}</span>`).join('')}</div>` : '');
const pctOf = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);
const pf = (v) => `${String(v).replace('.', ',')}%`;
function anBars(rows, { color = 'var(--acc)', empty = "Hali ma'lumot yo'q" } = {}) {
  if (!rows.length) return `<div class="muted" style="padding:14px 4px">${empty}</div>`;
  const max = Math.max(...rows.map((r) => r.pct), 1);
  return `<div class="an-bars">${rows.map((r) => `<div class="an-row"><div class="an-l" title="${esc(r.title ?? r.label)}">${r.label}</div><div class="an-t"><i style="width:${Math.max(2, (r.pct / max) * 100)}%;background:${r.color || color}"></i></div><div class="an-v"><b>${pf(r.pct)}</b><span>${fmt(r.n)}</span></div></div>`).join('')}</div>`;
}
async function analytics(el) {
  const [d, prods] = await Promise.all([api(`/analytics?days=${stAn.days}`), api('/products')]);
  const pname = (id) => esc(prods.find((p) => p.id === id)?.name || id);
  const S = d.sessions;
  const f = d.funnel;
  const steps = [
    { k: 'open', label: 'Ilovaga kirdi', n: f.sessions },
    { k: 'product', label: 'Mahsulot sahifasini ochdi', n: f.product },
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
    if (name === 'product') return `Mahsulot sahifasi: ${pname(t)}`;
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
      case 'share': return t === 'ref' ? 'Referal havolani ulashdi' : `Mahsulotni ulashdi: ${pname(t.replace('product:', ''))}`;
      case 'ref_copy': return 'Referal havolani nusxaladi'; case 'id_copy': return 'ID ni nusxaladi'; case 'phone': return 'Raqam ulashishni bosdi';
      case 'fullscreen': return `Videoni to'liq ekran qildi: ${pname(t)}`; case 'faq': return `FAQ: ${esc(AN_FAQ[Number(t)] || t)}`;
      case 'section': return `Bo'limni ochdi: ${SECTIONS[t]?.label || esc(t)}`;
      case 'item_view': return `Xarid ma'lumotini ochdi${t ? `: ${pname(t)}` : ''}`;
      case 'item_copy': {   // the Mini App sends `<field>:<productId>`
        const i = t.indexOf(':'), fk = i < 0 ? t : t.slice(0, i), id = i < 0 ? (FIELD_L[t] ? '' : t) : t.slice(i + 1);
        return `${FIELD_L[fk] ? `${FIELD_L[fk]} nusxaladi` : "Xarid ma'lumotini nusxaladi"}${id ? `: ${pname(id)}` : ''}`;
      }
      case 'tts_gen': return '🎙 Ovoz generatsiya qildi'; case 'tts_dl': return '🎙 Ovoz faylini yuklab oldi';
      case 'tts_play': return t === 's' ? '🎙 Ovoz namunasini tingladi' : '🎙 Generatsiya qilingan ovozni tingladi';
      case 'tts_voice': { const v = (d.tts?.voiceNames || {})[t]; return `🎙 Ovoz tanladi${v ? `: ${esc(v)}` : ''}`; }
      case 'hist_all': return "To'lovlar tarixini to'liq ochdi"; case 'dl': return `Faylni yuklab oldi: ${pname(t)}`; case 'send_bot': return `Botga yubordi: ${pname(t)}`;
      default: return esc(`${a.name} ${t}`);
    }
  };
  // ---- plain-language advice from the numbers
  const tips = [];
  if (S >= 5) {
    const msgs = {
      1: `Ilovaga kirganlarning <b>${pf(steps[1].drop)}</b> i hech qaysi mahsulotni ochmayapti. Katalogdagi poster, nom va narxlarni yaxshilang, eng yaxshi mahsulotlarni tepaga qo'ying.`,
      2: `Mahsulot sahifasiga kirganlarning <b>${pf(steps[2].drop)}</b> i «Sotib olish» ni bosmayapti. Narx, tavsif yoki namuna videoni tekshiring: video yaxshi ko'rinishi va natijani ko'rsatishi kerak.`,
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
  const secColor = { plugin: 'var(--acc)', program: 'var(--info)', ai: 'var(--ok)' };
  const secRows = (d.sections || []).map((x) => ({ label: SECTIONS[x.id]?.label || esc(x.id), n: x.sessions, pct: pctOf(x.sessions, S), color: secColor[x.id] }));
  const range = [[1, '24 soat'], [7, '7 kun'], [20, '20 kun']];
  const kpi = (label, val, sub) => `<div class="card kpi"><div class="kpi-top"><span>${label}</span></div><b>${val}</b><small>${sub}</small></div>`;
  const conv = pctOf(f.paid_any, S);
  const dmax = Math.max(1, ...d.daily.map((x) => x.sessions));
  el.innerHTML = `<div class="toolbar"><div class="chips">${range.map(([k, l]) => `<button data-andays="${k}" class="${k === stAn.days ? 'on' : ''}">${l}</button>`).join('')}</div><span class="muted" style="margin-left:auto">Mini App sessiyalari asosida (bitta sessiya = ilovani bir marta ochish)</span></div>
    ${S ? '' : `<div class="card empty" style="margin-bottom:16px">${ic('trend')}<b>Hali ma'lumot yo'q</b><span>Statistika Mini App ning yangi versiyasi ochilgandan boshlab yig'iladi. Biroz kutib, sahifani yangilang.</span></div>`}
    <div class="grid kpis" style="margin-bottom:16px">
      ${kpi('Sessiyalar', fmt(S), `${fmt(d.users)} ta alohida mijoz`)}
      ${kpi('Sotib oldi', `${pf(conv)}`, `${fmt(f.paid_any)} ta sessiya xarid bilan tugagan`)}
      ${kpi('Mahsulot ochdi', `${pf(pctOf(f.product, S))}`, `${fmt(f.product)} ta sessiya`)}
      ${kpi("O'rtacha harakat", S ? (d.events / S).toFixed(1).replace('.', ',') : '0', 'bitta sessiyada bosish/ko\'rish')}
    </div>
    ${tips.length ? `<div class="card an-tips"><div class="card-h"><h3>💡 Nimani yaxshilash kerak</h3></div><ul>${tips.map((t) => `<li>${t}</li>`).join('')}</ul></div>` : ''}
    <div class="grid cols-2" style="margin-bottom:16px">
      <div class="card"><div class="card-h"><h3>Voronka: mijoz qayerda to'xtaydi</h3><span class="muted">sessiyalar</span></div>
        <div class="an-funnel">${steps.map((s, i) => `<div class="an-step ${worst && worst.i === i ? 'worst' : ''}"><div class="an-sb"><i style="width:${Math.max(3, pctOf(s.n, steps[0].n))}%"></i><span>${s.label}</span></div>
          <div class="an-sv"><b>${fmt(s.n)}</b><span>${pf(pctOf(s.n, steps[0].n))}</span>${i ? (s.drop > 0 ? `<em class="${s.drop >= 50 ? 'bad' : ''}">−${pf(s.drop)} ketdi</em>` : '<em>hamma o\'tdi</em>') : ''}</div></div>`).join('')}</div></div>
      <div class="card"><div class="card-h"><h3>Qayerdan chiqib ketishdi</h3><span class="muted">oxirgi ko'rgan joy, % sessiya</span></div>${anBars(exitRows.slice(0, 12))}</div>
    </div>
    <div class="grid cols-3" style="margin-bottom:16px">
      <div class="card"><div class="card-h"><h3>Bo'limlar</h3><span class="muted">% sessiya</span></div>${anBars(secRows, { color: 'var(--acc)', empty: "Hali bo'lim ochilmagan" })}<div class="muted" style="font-size:12px;margin-top:6px">Foiz = shu bo'limni ochgan sessiyalar ulushi (Katalog tablari)</div></div>
      <div class="card"><div class="card-h"><h3>Qaysi sahifalarga kirishdi</h3><span class="muted">% sessiya</span></div>${anBars(d.screens.map((s) => ({ label: AN_SCREEN[s.target] || esc(s.target), n: s.sessions, pct: pctOf(s.sessions, S) })), { color: 'var(--info)' })}</div>
      <div class="card"><div class="card-h"><h3>Nimalarni ko'p bosishdi</h3><span class="muted">bosishlar soni</span></div>${anBars(d.actions.slice(0, 12).map((a) => ({ label: act(a), n: a.n, pct: pctOf(a.sessions, S) })), { color: 'var(--warn)' })}<div class="muted" style="font-size:12px;margin-top:6px">Foiz = shu harakatni qilgan sessiyalar ulushi</div></div>
    </div>
    ${ttsAnCard(d.tts, S)}
    <div class="tbl" style="margin-bottom:16px"><div class="tbl-scroll"><table><thead><tr><th>Mahsulot</th><th>Bo'lim</th><th class="num">Ochildi</th><th class="num">Video</th><th class="num">«Sotib olish»</th><th class="num">Sotildi</th><th class="num">Ochdi → bosdi</th><th class="num">Botda ochildi</th></tr></thead><tbody>
      ${d.products.slice().sort((x, y) => y.opened - x.opened).map((p) => `<tr><td><b>${pname(p.id)}</b></td><td><span class="tag sec-${SECTIONS[p.section] ? p.section : 'plugin'}">${esc(SECTIONS[p.section]?.one || 'Plagin')}</span></td><td class="num">${fmt(p.opened)}</td><td class="num">${fmt(p.played)}${p.opened ? ` <span class="muted">(${pf(pctOf(p.played, p.opened))})</span>` : ''}</td><td class="num">${fmt(p.buy)}</td><td class="num">${fmt(p.paid)}</td>
        <td class="num"><b class="${p.opened >= 5 && pctOf(p.buy, p.opened) < 10 ? 'bad' : ''}">${p.opened ? pf(pctOf(p.buy, p.opened)) : '-'}</b></td><td class="num">${fmt(p.bot)}</td></tr>`).join('') || `<tr><td colspan="8">${emptyState("Hali mahsulot ochilmagan")}</td></tr>`}</tbody></table></div></div>
    <div class="grid cols-2">
      <div class="card"><div class="card-h"><h3>Qidiruv so'zlari</h3><span class="muted">mijozlar nima qidirdi</span></div>${anBars(d.searches.map((s) => ({ label: esc(s.q), n: s.n, pct: pctOf(s.sessions, S) })), { color: 'var(--acc)', empty: "Hali qidiruv bo'lmagan" })}</div>
      <div class="card"><div class="card-h"><h3>Botdagi tugmalar va buyruqlar</h3><span class="muted">bosilgan soni</span></div>${anBars(d.bot.slice(0, 12).map((b) => ({ label: b.name === 'cmd' ? (AN_TTS_CMD[b.target] || `/${esc(b.target)}`) : (AN_BTN[b.target] || esc(b.target)), n: b.n, pct: pctOf(b.users, Math.max(1, ...d.bot.map((x) => x.users))) })), { color: 'var(--ok)' })}<div class="muted" style="font-size:12px;margin-top:6px">Foiz = eng faol tugma bosgan mijozlarga nisbatan</div></div>
    </div>
    <div class="card" style="margin-top:16px"><div class="card-h"><h3>Kunlik sessiyalar</h3><span class="muted">bazada ${fmt(d.storage.rows)} yozuv · ${(d.storage.bytes / 1048576).toFixed(1).replace('.', ',')} MB · oxirgi ${d.storage.keepDays} kun saqlanadi</span></div><div class="an-days">${d.daily.map((x) => `<div title="${x.d}: ${x.sessions} sessiya, ${x.users} mijoz"><i style="height:${Math.max(3, (x.sessions / dmax) * 100)}%"></i><span>${x.d.slice(5)}</span></div>`).join('') || '<span class="muted">Ma\'lumot yo\'q</span>'}</div></div>`;
}

// ---------- one generation in full: what went wrong in plain words + the raw provider error ----------
function ttExplain(err) {
  const e = String(err || '');
  const R = [
    [/abort|timed? ?out|timeout/i, ['⏱ Vaqt tugadi', "Fish Audio ovozni belgilangan vaqtda tayyorlab bera olmadi. Odatda juda uzun matnlarda bo'ladi (minglab belgi = bir necha daqiqalik ovoz). Endi kutish vaqti matn uzunligiga moslangan; xato takrorlansa, matnni qismlarga bo'lib yuborish yoki «Bir so'rovda ko'pi bilan» limitini kamaytirish mumkin."]],
    [/prosody|speed control/i, ['⚡ Bepul model tezlikni qo\'llamaydi', "Tanlangan bepul model (s3-pro-free) o'qish tezligini o'zgartirishga ruxsat bermaydi. Tuzatildi: bepul modelda ovoz endi 1x tezlikda generatsiya qilinadi va tezlik tanlash yashirildi. Tezlik kerak bo'lsa, Render'da FISH_MODEL=s3-pro (pullik) qiling."]],
    [/fish 402|payment required|credit/i, ['💳 Fish Audio krediti tugagan', "Fish Audio hisobingizda pul (API credit) qolmagan. fish.audio → Billing'da hisobni to'ldiring yoki Render'da FISH_MODEL=s3-pro-free qiling (bepul model)."]],
    [/fish 401|fish 403|unauthor|forbidden|invalid.*(key|token)/i, ['🔑 Kalit noto\'g\'ri', "FISH_API_KEY noto'g'ri yoki bekor qilingan. Render → Environment'da kalitni tekshiring."]],
    [/fish 400|reference not found|reference/i, ['🗣 Ovoz bilan muammo', "Fish Audio bu ovozni topmadi yoki u bilan ishlamadi (ovoz o'chirilgan / yopiq bo'lishi mumkin). Ovozni «🔊» bilan sinab ko'ring; ishlamasa, ro'yxatdan olib tashlang va boshqasini qo'shing."]],
    [/fish 429|rate|too many|fair use|quota|limit/i, ['🚦 Fish Audio cheklovi', "Juda ko'p so'rov yoki bepul modelning (s3-pro-free) adolatli foydalanish chegarasi. Birozdan keyin o'tadi; doimiy bo'lsa, pullik modelga (s3-pro) o'ting."]],
    [/fish 5\d\d|overload|unavailable|bad gateway/i, ['🛠 Fish Audio serveri band', "Fish Audio tomonida vaqtinchalik nosozlik. Odatda bir necha daqiqada o'tadi."]],
    [/empty audio/i, ['🔇 Bo\'sh ovoz', "Fish Audio bo'sh fayl qaytardi. Matnda o'qiladigan so'z bormi, tekshiring yoki boshqa ovozni sinang."]],
    [/interrupted/i, ['🔄 Server qayta ishga tushdi', "Generatsiya paytida server qayta ishga tushdi (masalan, yangi deploy). Mijozning puli avtomatik qaytarildi."]],
    [/telegram refused/i, ['📵 Telegram faylni qabul qilmadi', "Ovoz tayyor bo'ldi, lekin Telegram uni mijozga yetkazmadi (botni bloklagan yoki fayl juda katta - 50 MB dan ortiq). Pul qaytarildi."]],
    [/fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|network/i, ['🌐 Tarmoq xatosi', "Server Fish Audio'ga ulana olmadi. Odatda vaqtinchalik."]],
  ];
  const hit = R.find(([re]) => re.test(e));
  return hit ? hit[1] : ['❓ Noma\'lum xato', "Quyidagi asl xato matnini ko'ring."];
}
async function ttJobDialog(id) {
  const { job: j } = await api(`/tts/jobs/${id}`);
  const failed = j.status === 'failed';
  const [title, why] = failed ? ttExplain(j.error) : j.status === 'ok' ? ['✅ Tayyor', 'Ovoz muvaffaqiyatli generatsiya qilindi va yuborildi.'] : ['⏳ Jarayonda', 'Ovoz hozir generatsiya qilinmoqda.'];
  const secs = j.done && j.created ? j.done - j.created : 0;
  const row = (k, v) => `<div class="tj-r"><span>${k}</span><b>${v}</b></div>`;
  $('#pmcard').innerHTML = `<div class="card-h" style="margin-bottom:10px"><h3>Ovoz #${fmt(j.id)}</h3><button type="button" class="icon-btn sm" data-pm-close>${ic('x')}</button></div>
    <div class="tj-why ${failed ? 'bad' : j.status === 'ok' ? 'ok' : 'warn'}"><b>${esc(title)}</b><p>${esc(why)}</p></div>
    ${failed && j.error ? `<div class="tj-raw"><span class="muted">Asl xato matni (Fish Audio / server):</span><code>${esc(j.error)}</code></div>` : ''}
    <div class="tj-grid">
      ${row('Mijoz', `<a href="#" data-open-user="${Number(j.userId)}">${esc(j.name || String(j.userId))}</a>${j.username ? ` <span class="muted">@${esc(j.username)}</span>` : ''}`)}
      ${row('Qayerdan', esc((TT_SRC[j.source] || [j.source])[0]))}
      ${row('Ovoz', `${esc(j.voice || '-')} <span class="muted">· ${esc(j.voiceId || '')}</span>`)}
      ${row('Model · format · tezlik', `${esc(j.model || '-')} · ${esc(String(j.format || 'mp3').toUpperCase())} · ${esc(String(j.speed))}x`)}
      ${row('Belgilar', `${fmt(j.chars)}${j.freeChars ? ` <span class="muted">(${fmt(j.freeChars)} bepul)</span>` : ''}`)}
      ${row('Narx', j.cost ? `${fmt(j.cost)} so'm${failed ? ' <span class="ok">· qaytarilgan</span>' : ''}` : '<span class="ok">bepul</span>')}
      ${row('Boshlandi', esc(dt(j.created)))}
      ${row(failed ? 'Xato vaqti' : 'Tugadi', j.done ? `${esc(dt(j.done))}${secs ? ` <span class="muted">(${secs >= 60 ? `${Math.floor(secs / 60)} daq ${secs % 60} s` : `${secs} s`})</span>` : ''}` : '-')}
      ${j.status === 'ok' && j.pieces ? row('Tezlik', `${fmt(j.pieces)} bo'lak · navbatda ${((j.waitMs || 0) / 1000).toFixed(1)} s · eng sekin so'rov ${((j.slowMs || 0) / 1000).toFixed(1)} s${j.n429 ? ` · <span class="warn">429 × ${fmt(j.n429)}</span>` : ''}`) : ''}
      ${j.status === 'ok' && j.duration ? row('Ovoz uzunligi', `${Math.floor(j.duration / 60)}:${String(Math.round(j.duration % 60)).padStart(2, '0')}`) : ''}
    </div>
    <div class="tj-text"><span class="muted">Matn (${fmt(j.chars)} belgi):</span><div>${esc(j.text)}</div></div>
    <div class="dlg-act" style="margin-top:14px;display:flex;justify-content:flex-end;gap:8px"><button type="button" class="btn" data-pm-close>Yopish</button></div>`;
  $('#pmodal').hidden = false;
}

// ---------- analytics: text -> voice (what was generated, how customers got there in the Mini App and in the bot) ----------
function ttsAnCard(tt, S) {
  if (!tt) return '';
  const used = tt.ok + tt.failed + tt.app.opened + tt.bot.texts + tt.bot.buttons.length;
  const head = `<div class="card-h"><h3>🎙 Ovoz generatsiya</h3><span class="muted">tanlangan davr bo'yicha · batafsil: Ovoz sahifasi</span></div>`;
  if (!used) return `<div class="card" style="margin-bottom:16px">${head}<div class="muted" style="padding:6px 2px 4px">Bu davrda hech kim ovoz generatsiya qilmagan va «Ovoz» bo'limini ochmagan.</div></div>`;
  const mins = tt.seconds >= 60 ? `${Math.round(tt.seconds / 60)} daqiqa audio` : `${tt.seconds} soniya audio`;
  const a = tt.app;
  const base = Math.max(a.opened, a.gen, 1);
  const steps = [
    { label: "«Ovoz» bo'limini ochdi", n: a.opened },
    { label: 'Ovoz tanladi yoki namunani tingladi', n: Math.max(a.picked, a.sample) },
    { label: '«Generatsiya qilish» ni bosdi', n: a.gen },
    { label: 'Natijani tingladi', n: a.played },
    { label: 'Faylni yuklab oldi', n: a.dl },
  ];
  const srcRows = [['🤖 Bot (matn yuborib)', tt.source.bot, 'var(--ok)'], ['📱 Mini App', tt.source.app, 'var(--info)'], ['🛠 Admin (sinov)', tt.source.admin, 'var(--mut)']]
    .filter(([, nn], i) => nn || i < 2).map(([label, nn, color]) => ({ label, n: nn, pct: pctOf(nn, Math.max(1, tt.ok)), color }));
  const fmtRows = [['MP3', tt.format.mp3, 'var(--acc)'], ['WAV', tt.format.wav, 'var(--warn)']].map(([label, nn, color]) => ({ label, n: nn, pct: pctOf(nn, Math.max(1, tt.ok)), color }));
  const voiceRows = tt.voices.map((v) => ({ label: `${esc(v.name || '—')} <span class="muted">· ${fmt(v.users)} mijoz</span>`, title: `${v.name || '—'} · ${fmt(v.users)} mijoz`, n: v.n, pct: pctOf(v.n, Math.max(1, tt.ok)) }));
  const speedRows = tt.speeds.map((x) => ({ label: `${String(x.speed).replace('.', ',')}x`, n: x.n, pct: pctOf(x.n, Math.max(1, tt.ok)) }));
  const btnMax = Math.max(1, ...tt.bot.buttons.map((b) => b.users));
  const btnRows = tt.bot.buttons.map((b) => ({ label: AN_BTN[b.target] || AN_TTS_CMD[b.target] || esc(b.target), n: b.n, pct: pctOf(b.users, btnMax) }));
  const dmax = Math.max(1, ...tt.daily.map((x) => x.n));
  return `<div class="card" style="margin-bottom:16px">${head}
    <div class="ck-stats an-tts-k">
      <div><b class="tnum">${fmt(tt.ok)}</b><span>generatsiya · ${fmt(tt.users)} mijoz</span></div>
      <div><b class="tnum">${fmt(tt.chars)}</b><span>belgi · ${mins}</span></div>
      <div><b class="tnum">${fmt(tt.bot.texts)}</b><span>botga matn yuborildi · ${fmt(tt.bot.users)} mijoz</span></div>
      <div><b class="tnum">${fmt(a.opened)}</b><span>Mini App «Ovoz» sessiyasi${S ? ` · ${pf(pctOf(a.opened, S))}` : ''}</span></div>
      <div class="${tt.failed ? 'bad' : ''}"><b class="tnum">${fmt(tt.failed)}</b><span>xato (pul qaytgan)${tt.revenue ? ` · ${fmt(tt.revenue)} so'm tushum` : ''}</span></div>
    </div>
    <div class="grid cols-3" style="margin-top:4px">
      <div><div class="an-sub">Mini App: qadam-baqadam <span class="muted">sessiyalar</span></div>
        <div class="an-funnel">${steps.map((s, i) => `<div class="an-step"><div class="an-sb"><i style="width:${Math.max(3, pctOf(s.n, base))}%"></i><span>${s.label}</span></div><div class="an-sv"><b>${fmt(s.n)}</b><span>${pf(pctOf(s.n, base))}</span>${i === 2 && a.genTaps > a.gen ? `<em>${fmt(a.genTaps)} marta</em>` : ''}</div></div>`).join('')}</div></div>
      <div><div class="an-sub">Qayerdan generatsiya qilishdi</div>${anBars(srcRows, { empty: "Hali generatsiya yo'q" })}
        <div class="an-sub" style="margin-top:12px">Format</div>${anBars(fmtRows, { empty: "Hali generatsiya yo'q" })}</div>
      <div><div class="an-sub">Eng ko'p tanlangan ovozlar</div>${anBars(voiceRows, { color: 'var(--ok)', empty: "Hali generatsiya yo'q" })}
        <div class="an-sub" style="margin-top:12px">Tezlik</div>${anBars(speedRows, { color: 'var(--info)', empty: "Hali generatsiya yo'q" })}</div>
    </div>
    <div class="grid cols-2" style="margin-top:12px">
      <div><div class="an-sub">Botda nimalarni bosishdi <span class="muted">bosilgan soni</span></div>${anBars(btnRows, { color: 'var(--warn)', empty: "Hali bosilmagan" })}<div class="muted" style="font-size:12px;margin-top:6px">Foiz = eng ko'p bosilgan tugmani bosgan mijozlarga nisbatan</div></div>
      <div><div class="an-sub">Kunlik generatsiyalar</div><div class="an-days">${tt.daily.map((x) => `<div title="${x.d}: ${x.n} generatsiya, ${x.users} mijoz"><i style="height:${Math.max(3, (x.n / dmax) * 100)}%"></i><span>${x.d.slice(5)}</span></div>`).join('') || '<span class="muted">Ma\'lumot yo\'q</span>'}</div></div>
    </div></div>`;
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
    <td class="num"><b class="${plus ? 'ok' : minus ? 'bad' : ''}">${plus ? '+' : minus ? '−' : ''}${val}</b></td><td>${isOrder ? pill(r.status) + undeliv(r) : '<span class="dim">—</span>'}</td></tr>`;
}
async function payments(el) {
  const { type, cur, page, q } = st.payments;
  const d = await api(`/payments?type=${encodeURIComponent(type)}&cur=${cur}&q=${encodeURIComponent(q)}&page=${page}`);
  const s = d.sum;
  el.innerHTML = `<div class="toolbar"><label class="gsearch grow" style="width:auto">${ic('search')}<input id="pq" placeholder="Mijoz, @username, ID yoki to'lov ID (P-XXXXXXXX)" value="${esc(q)}" autocomplete="off"></label><span class="muted">${fmt(d.total)} ta yozuv</span></div>
    <div class="toolbar fgroups"><div class="fgroup"><span class="flabel">Turi</span><div class="chips">${PAY_TYPES.map(([k, l]) => `<button data-ptype="${k}" class="${k === type ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="fgroup"><span class="flabel">Valyuta</span><div class="seg">${[['', 'Hammasi'], ['UZS', "So'm"], ['XTR', '⭐ Stars']].map(([k, l]) => `<button data-pcur="${k}" class="${k === cur ? 'on' : ''}">${l}</button>`).join('')}</div></div></div>
    <div class="pay-sum"><div class="card"><span>Xaridlar (so'm)</span><b>${fmt(s.uzs_sales)}</b></div><div class="card"><span>Xaridlar (⭐)</span><b>⭐ ${fmt(s.stars_sales)}</b></div><div class="card"><span>Stars to'ldirishlar</span><b>⭐ ${fmt(s.topups)}</b></div></div>
    <div class="tbl t-pay"><div class="tbl-scroll"><table><thead><tr><th>Vaqt</th><th>Mijoz</th><th>Turi</th><th>Tavsif</th><th class="num">Summa</th><th>Holat</th></tr></thead><tbody>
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
let pfilter = { q: '', cat: '', kind: '', sec: 'plugin' };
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

// deterministic gradient for products without a cover image
const phGrad = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return `linear-gradient(135deg,hsl(${h} 62% 46%),hsl(${(h + 48) % 360} 70% 32%))`; };
// stock line of a card: unique stock -> "Zaxira: N" (red at 0, amber at <= 2) + sold count; shared -> "Hammaga bir xil"
function stockInfo(p) {
  if (!isStock(p)) return '';
  if (!isUnique(p)) return `<div class="pc-stock"><span class="stk shared">${ic('layers')}Hammaga bir xil</span>${hasOrphan(p) ? `<span class="stk warn" title="Bu elementlar mijozlarga berilmaydi">${ic('alert')}Ishlatilmayotgan zaxira: ${fmt(stockRows(p))}</span>` : ''}${p.shared_state === 'unreadable' ? `<span class="stk bad">${ic('alert')}Ochib bo'lmaydi</span>` : ''}</div>`;
  const s = p.stock || { available: 0, reserved: 0, sold: 0 };
  const cls = s.available === 0 ? 'bad' : s.available <= 2 ? 'warn' : '';
  return `<div class="pc-stock"><span class="stk ${cls}">Zaxira: ${fmt(s.available)}</span><span class="muted">sotilgan ${fmt(s.sold)}${s.reserved ? ` · band ${fmt(s.reserved)}` : ''}</span></div>`;
}
function pluginCard(p) {
  return `<div class="card pc ${p.active ? '' : 'off'}" data-pid="${esc(p.id)}">
    <div class="pc-media" ${p.hasPreview ? `data-pplay="${esc(p.id)}" title="Videoni ko'rish"` : ''}>${p.hasPreview ? `<span class="pbg" style="background-image:url('${mediaUrl(p, 'jpg')}')"></span><img class="pimg" src="${mediaUrl(p, 'jpg')}" alt="" loading="lazy">` : ''}
      ${p.hasPreview ? `<span class="play">${ic('play')}</span>` : `<span class="noprev">${ic('image')}Video yo'q</span>`}
      <span class="fmtb k-${kindOf(p)}">${esc(KIND_S[kindOf(p)])}${p.aspect ? ` · ${arText(p.aspect)}` : ''}</span>
      <div class="badges"><span class="tag sec-plugin">Plagin</span>${!p.active ? '<span class="tag">Yashirin</span>' : ''}${p.active && !p.available ? `<span class="tag bad">${!p.hasPackage ? 'ZIP yo\'q' : 'Video yo\'q'}</span>` : ''}${p.custom ? '<span class="tag acc">Yangi</span>' : ''}</div>
    </div>
    <div class="pc-body"><div class="pc-title"><b>${esc(p.name)}</b><span class="muted">v${esc(p.version)}</span></div>
      <div class="muted pc-meta">${esc(p.category)} · ${p.hasPackage ? mb(p.size) : 'fayl yo\'q'}</div>
      <p class="pc-tag">${esc(p.tagline)}</p>
      <div class="pc-prices"><span class="chipx">⭐ ${fmt(p.price_stars)}</span><span class="chipx">${fmt(p.price_uzs)} so'm</span><span class="chipx dim" title="Sotuvlar">${ic('trend')}${p.sales.n}</span></div></div>
    <div class="pc-foot"><label class="switch"><input type="checkbox" data-ptoggle="${esc(p.id)}" ${p.active ? 'checked' : ''}><i></i>Sotuvda</label>
      <div class="row-act">${p.hasPreview ? `<button class="btn sm" data-pplay="${esc(p.id)}">${ic('play')}Ko'rish</button>` : ''}<button class="btn sm primary" data-pedit="${esc(p.id)}">${ic('edit')}Tahrirlash</button></div></div></div>`;
}
// programs and AI subscriptions: optional cover, delivery kind, stock
function otherCard(p) {
  const sec = secOf(p), S = SECTIONS[sec], stock = isStock(p);
  const initial = (clean(p.name).match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase();
  const tags = [`<span class="tag sec-${sec}">${S.one}</span>`];
  if (!p.active) tags.push('<span class="tag">Yashirin</span>');
  if (p.active && p.soldOut) tags.push('<span class="tag bad">Tugagan</span>');
  else if (p.active && !p.listed) tags.push(`<span class="tag bad">${!stock ? 'ZIP yo\'q' : isUnique(p) ? 'Zaxira yo\'q' : 'Ma\'lumot yo\'q'}</span>`);
  if (p.shared_state === 'unreadable') tags.push('<span class="tag bad">Kalit mos kelmadi</span>');
  const sub = sec === 'ai' ? (p.duration ? esc(p.duration) : '') : (p.version ? `v${esc(p.version)}` : '');
  const meta = [esc(p.category), esc((DELIVERY[sec] && DELIVERY[sec][p.delivery]) ? DELIVERY_S[p.delivery] : p.delivery), p.delivery === 'file' ? (p.hasPackage ? mb(p.size) : "fayl yo'q") : '', sec === 'program' && p.duration ? esc(p.duration) : ''].filter(Boolean).join(' · ');
  return `<div class="card pc ${p.active ? '' : 'off'}" data-pid="${esc(p.id)}">
    <div class="pc-media" ${p.hasPreview ? `data-pplay="${esc(p.id)}" title="Videoni ko'rish"` : ''}>${p.hasCover ? `<span class="pbg" style="background-image:url('${mediaUrl(p, 'jpg')}')"></span><img class="pimg" src="${mediaUrl(p, 'jpg')}" alt="" loading="lazy">` : `<span class="ph" style="background:${phGrad(p.id)}"><span class="ph-in">${ic(S.icon)}<b>${esc(initial)}</b></span></span>`}
      ${p.hasPreview ? `<span class="play">${ic('play')}</span>` : ''}
      <div class="badges">${tags.join('')}</div>
    </div>
    <div class="pc-body"><div class="pc-title"><b>${esc(p.name)}</b><span class="muted">${sub}</span></div>
      <div class="muted pc-meta" title="${meta}">${meta}</div>
      <p class="pc-tag">${esc(p.tagline)}</p>
      <div class="pc-prices"><span class="chipx">⭐ ${fmt(p.price_stars)}</span><span class="chipx">${fmt(p.price_uzs)} so'm</span><span class="chipx dim" title="Sotuvlar">${ic('trend')}${p.sales.n}</span></div>${stockInfo(p)}</div>
    <div class="pc-foot"><label class="switch"><input type="checkbox" data-ptoggle="${esc(p.id)}" ${p.active ? 'checked' : ''}><i></i>Sotuvda</label>
      <div class="row-act">${isUnique(p) || hasOrphan(p) ? `<button class="btn sm" data-stock="${esc(p.id)}">${ic('layers')}Zaxira</button>` : ''}${p.hasPreview ? `<button class="btn sm" data-pplay="${esc(p.id)}">${ic('play')}Ko'rish</button>` : ''}<button class="btn sm primary" data-pedit="${esc(p.id)}">${ic('edit')}Tahrirlash</button></div></div></div>`;
}
function productCards() {
  const q = pfilter.q.trim().toLowerCase(); const sec = pfilter.sec;
  const inSec = productsCache.filter((p) => secOf(p) === sec);
  const list = inSec.filter((p) => (!pfilter.cat || p.category === pfilter.cat) && (sec !== 'plugin' || !pfilter.kind || kindOf(p) === pfilter.kind) && (!q || `${p.name} ${p.id} ${p.category} ${p.tagline}`.toLowerCase().includes(q)));
  if (!list.length) return `<div class="card" style="grid-column:1/-1">${inSec.length ? emptyState('Mahsulot topilmadi', "Boshqa so'z bilan qidiring yoki filtrni o'zgartiring") : emptyState(`${SECTIONS[sec].label} hali yo'q`, `«${SECTIONS[sec].add}» tugmasi bilan birinchisini qo'shing`)}</div>`;
  return list.map((p) => (sec === 'plugin' ? pluginCard(p) : otherCard(p))).join('');
}

async function products(el) {
  productsCache = await api('/products');
  drawProducts(el);
  updateKeyBars();
}
function drawProducts(el = $('#view')) {
  const sec = pfilter.sec;
  const inSec = productsCache.filter((p) => secOf(p) === sec);
  const cats = [...new Set(inSec.map((p) => p.category))].sort();
  if (pfilter.cat && !cats.includes(pfilter.cat)) pfilter.cat = '';
  el.innerHTML = `<div class="stabs" role="tablist" aria-label="Bo'limlar">${Object.entries(SECTIONS).map(([k, v]) => `<button class="stab ${v.tone} ${sec === k ? 'on' : ''}" role="tab" aria-selected="${sec === k}" data-psec="${k}">${ic(v.icon)}<span class="t">${v.label}</span><span class="n">${productsCache.filter((p) => secOf(p) === k).length}</span></button>`).join('')}</div>
    <div class="toolbar"><label class="gsearch grow" style="width:auto">${ic('search')}<input id="pq" placeholder="${esc(SECTIONS[sec].label)} ichidan qidirish…" value="${esc(pfilter.q)}" autocomplete="off"></label>
    <button class="btn primary" data-pnew>${ic('plus')}${SECTIONS[sec].add}</button></div>
    ${sec === 'plugin' ? `<div class="toolbar"><div class="chips"><button data-pkind="" class="${!pfilter.kind ? 'on' : ''}">Barcha turlar</button>${Object.entries(KIND).map(([k, l]) => `<button data-pkind="${k}" class="${pfilter.kind === k ? 'on' : ''}">${l} (${inSec.filter((p) => kindOf(p) === k).length})</button>`).join('')}</div></div>` : ''}
    <div class="toolbar"><div class="chips"><button data-pcat="" class="${!pfilter.cat ? 'on' : ''}">Hammasi (${inSec.length})</button>${cats.map((c) => `<button data-pcat="${esc(c)}" class="${pfilter.cat === c ? 'on' : ''}">${esc(c)}</button>`).join('')}</div></div>
    <div class="grid pgrid" id="pgrid">${productCards()}</div>`;
  $('#pq').addEventListener('input', (e) => { pfilter.q = e.target.value; $('#pgrid').innerHTML = productCards(); });
}

// ---------- video / image viewer ----------
function playVideo(p) {
  const v = $('#lbvid'); $('#lbimg').hidden = true; v.hidden = false;
  v.poster = mediaUrl(p, 'jpg'); v.src = mediaUrl(p, 'mp4'); $('#lightbox').hidden = false;
  $('#lbcap').textContent = secOf(p) === 'plugin' ? `${p.name} · ${KIND_S[kindOf(p)]}${p.aspect ? ' · ' + arText(p.aspect) : ''} · v${p.version}`
    : `${p.name} · ${SECTIONS[secOf(p)].one}${p.version && secOf(p) === 'program' ? ` · v${p.version}` : ''}`;   // format / aspect are plugin-only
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
  const sec = p ? secOf(p) : pfilter.sec;
  if (sec !== 'plugin') return openSectionEditor(p, sec);   // programs / AI products have their own form; the plugin form below is unchanged
  ed = { id, isNew: !p, section: 'plugin', files: { package: null, preview: null, poster: null }, keys: {}, idTouched: false, blobs: [] };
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
    <footer class="ed-f">${p ? `<button type="button" class="btn danger" data-pdelete="${esc(p.id)}">${ic('x')}O'chirish</button>` : '<span></span>'}<div class="row-act">${p ? `<button type="button" class="btn" data-i18n="${esc(p.id)}" title="Tavsifning o'zbek / ingliz / rus tarjimalari">🌐 Tarjimalar</button>` : ''}<button type="button" class="btn" data-ecancel>Bekor qilish</button><button class="btn primary" id="psubmit">${ic('check')}Saqlash</button></div></footer>
  </form></div>`;
  $('#editor').hidden = false; document.body.classList.add('noscroll');
  captureStored();
  ed.snap = formSnapshot();
}
const formSnapshot = () => JSON.stringify([...new FormData($('#pform') || document.createElement('form')).entries()].filter(([, v]) => typeof v === 'string'));
const editorDirty = () => !!ed && (formSnapshot() !== ed.snap || !!(ed.files.package || ed.files.preview || ed.files.poster) || !!(ed.clear && (ed.clear.preview || ed.clear.poster)));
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
// remembers what the three file boxes showed when the editor opened (the stored files), to restore it after a rejected upload
function captureStored() { ed.stored = {}; for (const k of ['package', 'preview', 'poster']) { const c = $(`#cur-${k}`), n = $(`#nm-${k}`); if (c) ed.stored[k] = { cur: c.innerHTML, nm: n ? n.textContent : '' }; } }
function resetPicked(kind, hint) {
  if (!ed) return;
  ed.keys[kind] = null; ed.files[kind] = null;
  const c = $(`#cur-${kind}`), n = $(`#nm-${kind}`), s = ed.stored?.[kind];
  if (c && s) c.innerHTML = s.cur;
  if (n) n.textContent = hint || s?.nm || '';
  $(`#pg-${kind}`)?.classList.add('hidden');
  // the poster that was taken automatically from a rejected video is stale too
  if (kind === 'preview' && !ed.posterPicked && ed.files.poster) { resetPicked('poster'); ed.aspect = 0; }
}
function progress(kind, f) { const b = $(`#pg-${kind}`); if (!b) return; b.classList.remove('hidden'); b.firstElementChild.style.width = Math.round(f * 100) + '%'; }

async function onFilePicked(kind, file) {
  if (!file) return;
  if (ed?.clear) { ed.clear[kind] = false; const cb = $(`[data-clear="${kind}"]`); if (cb) cb.textContent = 'Olib tashlash'; }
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
      if (pf && ed) { if (ed.clear) { ed.clear.poster = false; const cb = $('[data-clear="poster"]'); if (cb) cb.textContent = 'Olib tashlash'; } ed.aspect = pf.aspect || 0; ed.files.poster = pf; ed.keys.poster = null; const u = URL.createObjectURL(pf); ed.blobs.push(u); $('#cur-poster').innerHTML = `<img alt="" src="${u}">`; $('#nm-poster').textContent = 'Videodan avtomatik olindi'; }
    }
  } else if (kind === 'poster') { ed.posterPicked = true; $('#cur-poster').innerHTML = `<img alt="" src="${blobUrl}">`; }
  else $('#cur-package').innerHTML = `<code>${esc(file.name)}</code> · ${sizeOf(file.size)} <span class="tag acc">yuklanishi kutilmoqda</span>`;
}

async function saveEditor(form) {
  if (ed.section && ed.section !== 'plugin') return saveSectionEditor(form);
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
    if (e.field) { const k = { package_key: 'package', preview_key: 'preview', poster_key: 'poster' }[e.field]; if (k && ed) resetPicked(k, 'Boshqa fayl tanlang'); }
    if (ed) { setErr(/Tarmoq|Failed to fetch|NetworkError/i.test(e.message) ? `${e.message}. Katta fayl bo'lsa, R2 bucket CORS sozlamasini tekshiring (README).` : e.message); btn.disabled = false; btn.innerHTML = `${ic('check')}Saqlash`; }
  }
}

// ---------- section editor: programs and AI subscriptions (the plugin form above is untouched) ----------
const DL_HINT = {
  file: 'Mijoz faylni Telegram orqali yoki yuklab olish havolasi bilan oladi.',
  account: 'Mijoz login va parolni xariddan keyin oladi (bosib nusxalash mumkin).',
  link: 'Mijoz havolani xariddan keyin oladi.',
  text: 'Mijoz matn yoki kalitni xariddan keyin oladi.',
};
const MODE_HINT = { unique: 'Har bir sotuvga zaxiradan bitta alohida element beriladi. Zaxira tugasa, mahsulot "Tugagan" bo\'ladi.', shared: 'Hamma xaridorga bir xil havola yoki matn beriladi. Zaxira kerak emas, cheksiz sotiladi.' };

function openSectionEditor(p, sec) {
  const ai = sec === 'ai', S = SECTIONS[sec];
  ed = { id: p ? p.id : null, isNew: !p, section: sec, files: { package: null, preview: null, poster: null }, keys: {}, idTouched: false, blobs: [], clear: { preview: false, poster: false }, orig: {} };
  const cats = [...new Set(productsCache.map((x) => x.category))];
  const v = p || { name: '', id: '', category: '', version: '1.0.0', duration: '', tagline: '', description: '', features: [], price_stars: 300, price_uzs: 60000, active: true, sort_order: 0, instructions: '', delivery: ai ? 'account' : 'file', stock_mode: 'unique' };
  const dl = v.delivery || (ai ? 'account' : 'file');
  const mode = v.stock_mode === 'shared' ? 'shared' : 'unique';
  const sel = (a, b) => (a === b ? 'selected' : '');
  const shState = p?.has_shared ? (p.shared_state === 'unreadable'
    ? `<div class="inf bad">${ic('x')}<span><b>Saqlangan ma'lumotni o'qib bo'lmayapti</b> (STOCK_KEY mos kelmayapti). Mijozlarga berilmaydi: quyida qaytadan kiriting.</span></div>`
    : `<div class="inf">${ic('key')}<span>Saqlangan ma'lumot xavfsizlik uchun ko'rsatilmaydi. Almashtirish uchun yangisini yozing; bo'sh qoldirsangiz o'zgarmaydi.</span></div>`) : '';
  const pkgBox = ai ? '' : `<div class="fbox" data-kind="package" id="fbox-package"><div class="fh">${ic('box')}<b>Dastur fayli (ZIP) <span id="pkg-req">${p?.hasPackage ? '' : '*'}</span></b></div>
          <div class="fcur" id="cur-package">${p?.hasPackage ? `<code>${esc(p.fileName || 'fayl')}</code> · ${sizeOf(p.size)}<br><span class="dim">SHA-256: ${esc((p.sha256 || '').slice(0, 20))}…</span>` : '<span class="dim">Hali yuklanmagan</span>'}</div>
          <label class="drop"><input type="file" name="f_package" accept=".zip,application/zip" hidden>${ic('plus')}<span id="nm-package">${p?.hasPackage ? 'Yangi ZIP tanlash (almashtirish)' : 'ZIP faylni tanlang'}</span></label>
          <div class="hint">ZIP ichida EXE yoki o'rnatuvchi bo'lishi mumkin (2 GB gacha)</div>
          <div class="prog hidden" id="pg-package"><i></i></div></div>`;
  const prevBox = ai ? '' : `<div class="fbox" data-kind="preview"><div class="fh">${ic('play')}<b>Namuna video <span class="muted">(ixtiyoriy)</span></b></div>
          <div class="vwrap" id="cur-preview">${p?.hasPreview ? `<video controls preload="metadata" playsinline src="${mediaUrl(p, 'mp4')}"${p.hasCover ? ` poster="${mediaUrl(p, 'jpg')}"` : ''}></video>` : '<span class="dim">Hali yuklanmagan</span>'}</div>
          <label class="drop"><input type="file" name="f_preview" accept="video/mp4,video/webm,video/quicktime,.mp4,.mov,.webm" hidden>${ic('plus')}<span id="nm-preview">${p?.hasPreview ? 'Yangi video tanlash (almashtirish)' : 'MP4 videoni tanlang'}</span></label>
          <button type="button" class="btn sm" data-framepick title="Videoni kerakli joyda to'xtating, keyin bosing">${ic('image')}Shu kadrni muqova qilish</button>
          ${p?.hasPreview ? '<button type="button" class="btn sm danger" data-clear="preview">Olib tashlash</button>' : ''}
          <div class="hint">MP4 (H.264), tavsiya: 720p, 50 MB dan kichik</div>
          <div class="prog hidden" id="pg-preview"><i></i></div></div>`;
  const coverBox = `<div class="fbox" data-kind="poster"><div class="fh">${ic('image')}<b>Muqova rasm <span class="muted">(ixtiyoriy)</span></b></div>
          <div class="pwrap" id="cur-poster">${p?.hasCover ? `<img alt="" src="${mediaUrl(p, 'jpg')}">` : `<span class="dim">${ai ? 'Rasm bo\'lmasa, nomning bosh harfi ko\'rsatiladi' : 'Rasm bo\'lmasa, rangli muqova ko\'rsatiladi'}</span>`}</div>
          <label class="drop"><input type="file" name="f_poster" accept="image/jpeg,image/png,image/webp" hidden>${ic('plus')}<span id="nm-poster">${p?.hasCover ? 'Yangi rasm tanlash (almashtirish)' : 'Rasm tanlang (JPG, PNG, WEBP)'}</span></label>
          ${p?.hasCover ? '<button type="button" class="btn sm danger" data-clear="poster">Olib tashlash</button>' : ''}
          <div class="hint">Kvadrat yoki yotiq rasm, 3 MB gacha</div>
          <div class="prog hidden" id="pg-poster"><i></i></div></div>`;
  $('#editor').innerHTML = `<div class="ed-card"><form id="pform" autocomplete="off">
    <header class="ed-h"><div><h2>${p ? `${S.one}ni tahrirlash` : S.add}</h2><div class="muted">${p ? esc(p.name) + ' · ' + esc(p.id) : (ai ? "Obuna nomi, yetkazib berish turi va narxini kiriting" : "Dastur ma'lumotlari va faylini kiriting")}</div></div><button type="button" class="icon-btn" data-ecancel aria-label="Yopish">${ic('x')}</button></header>
    <div class="ed-body">
      <section class="ed-sec"><h4>Asosiy</h4><div class="two-f">
        <label class="field"><span>Nomi *</span><input name="name" value="${esc(v.name)}" maxlength="60" required></label>
        <label class="field"><span>ID (havola nomi) *</span><input name="slug" value="${esc(v.id)}" maxlength="40" ${p ? 'readonly' : ''} placeholder="${ai ? 'masalan: chatgpt-plus' : 'masalan: my-program'}" required></label>
        <label class="field"><span>Kategoriya</span><input name="category" list="catlist" value="${esc(v.category)}" maxlength="30" placeholder="${ai ? 'Chat, Rasm, Dizayn…' : 'Montaj, Ofis…'}"><datalist id="catlist">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
        ${ai ? '' : `<label class="field"><span>Versiya <em class="muted">(ixtiyoriy)</em></span><input name="version" value="${esc(v.version)}" maxlength="20"></label>`}
        <label class="field"><span>Davomiyligi <em class="muted">(${ai ? 'masalan: 1 oy' : 'ixtiyoriy, masalan: Umrbod'})</em></span><input name="duration" value="${esc(v.duration || '')}" maxlength="40" placeholder="${ai ? '1 oy' : 'Umrbod'}"></label>
      </div></section>
      <section class="ed-sec"><h4>Narx va holat</h4><div class="two-f">
        <label class="field"><span>Narx, Stars *</span><input name="price_stars" type="number" min="1" max="100000" value="${v.price_stars}" required></label>
        <label class="field"><span>Narx, so'm *</span><input name="price_uzs" type="number" min="1000" step="1000" value="${v.price_uzs}" required></label>
        <label class="field"><span>Tartib raqami (kichik = tepada)</span><input name="sort_order" type="number" min="0" max="9999" value="${v.sort_order || 0}"></label>
        <div class="field"><span>Do'konda</span><label class="switch" style="margin-top:6px"><input name="active" type="checkbox" ${v.active ? 'checked' : ''}><i></i>Sotuvda</label></div>
      </div></section>
      <section class="ed-sec full"><h4>Yetkazib berish</h4><div class="two-f">
        <label class="field"><span>Mijoz nimani oladi? *</span><select name="delivery">${Object.entries(DELIVERY[sec]).map(([k, l]) => `<option value="${k}" ${sel(dl, k)}>${l}</option>`).join('')}</select></label>
        <label class="field" id="mode-wrap"><span>Zaxira rejimi *</span><select name="stock_mode"><option value="unique" ${sel(mode, 'unique')}>Har biriga alohida (zaxira)</option><option value="shared" ${sel(mode, 'shared')}>Hammaga bir xil</option></select></label>
      </div>
      <div class="hint" id="dl-hint" style="margin-top:6px"></div>
      <div class="inf" id="sec-unique" hidden>${ic('layers')}<span><b>Zaxira rejimi.</b> Akkaunt, havola yoki kodlar "Zaxira" oynasida ko'p qatorli matn sifatida qo'shiladi (har biri bir marta sotiladi). ${p ? `<br><button type="button" class="btn sm" data-stock="${esc(p.id)}" style="margin-top:8px">${ic('layers')}Zaxirani boshqarish</button>` : "Mahsulotni saqlaganingizdan keyin zaxira oynasi o'zi ochiladi."}</span></div>
      <div class="sh-box" id="sec-shared" hidden><h4 style="margin-bottom:0">Hammaga beriladigan ma'lumot</h4>${shState}<div class="two-f">
        <label class="field" data-f="login"><span>Login *</span><input class="mono" name="sh_login" maxlength="2000" autocomplete="off" spellcheck="false"></label>
        <label class="field" data-f="password"><span>Parol *</span><input class="mono" name="sh_password" maxlength="2000" autocomplete="off" spellcheck="false"></label>
        <label class="field" data-f="link" style="grid-column:1/-1"><span>Havola * <em class="muted">(http:// yoki https://)</em></span><input class="mono" name="sh_link" maxlength="2000" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://"></label>
        <label class="field" data-f="text" style="grid-column:1/-1"><span>Matn / kalit *</span><textarea class="mono" name="sh_text" maxlength="2000" style="min-height:84px" spellcheck="false"></textarea></label>
        <label class="field" data-f="note" style="grid-column:1/-1"><span>Izoh <em class="muted">(ixtiyoriy, mijozga ko'rinadi)</em></span><input name="sh_note" maxlength="2000" autocomplete="off"></label>
      </div></div></section>
      <section class="ed-sec full"><h4>Matn</h4>
        <label class="field"><span>Qisqa shior ${ai ? '<em class="muted">(ixtiyoriy)</em>' : '*'} <em class="muted">(katalogda ko'rinadi)</em></span><input name="tagline" value="${esc(v.tagline)}" maxlength="160" ${ai ? '' : 'required'}></label>
        <label class="field"><span>Batafsil tavsif</span><textarea name="description" maxlength="1200" style="min-height:96px">${esc(v.description)}</textarea></label>
        <label class="field"><span>Imkoniyatlar <em class="muted">(har qatorga bittadan, ko'pi bilan 8 ta)</em></span><textarea name="features" style="min-height:96px" placeholder="${ai ? 'Cheksiz so\'rov&#10;Tezkor javob' : 'Avto-subtitr&#10;Tayyor shablonlar'}">${esc((v.features || []).join('\n'))}</textarea></label>
        <label class="field"><span>Ko'rsatma <em class="muted">(xariddan keyin mijozga ma'lumot bilan birga ko'rsatiladi, 2000 belgigacha)</em></span><textarea name="instructions" maxlength="2000" style="min-height:96px" placeholder="${ai ? 'Parolni o\'zgartirmang. Bir vaqtda faqat bitta qurilmadan kiring.' : 'O\'rnatish va ishga tushirish bo\'yicha qisqa yo\'riqnoma'}">${esc(v.instructions || '')}</textarea></label>
      </section>
      <section class="ed-sec full"><h4>Fayllar</h4><div class="files auto">${pkgBox}${prevBox}${coverBox}</div></section>
      <div id="ed-err" class="form-err" hidden></div>
    </div>
    <footer class="ed-f">${p ? `<button type="button" class="btn danger" data-pdelete="${esc(p.id)}">${ic('x')}O'chirish</button>` : '<span></span>'}<div class="row-act">${p ? `<button type="button" class="btn" data-i18n="${esc(p.id)}" title="Tavsifning o'zbek / ingliz / rus tarjimalari">🌐 Tarjimalar</button>` : ''}<button type="button" class="btn" data-ecancel>Bekor qilish</button><button class="btn primary" id="psubmit">${ic('check')}Saqlash</button></div></footer>
  </form></div>`;
  $('#editor').hidden = false; document.body.classList.add('noscroll');
  syncKind();
  captureStored();
  ed.snap = formSnapshot();
}
// shows only what the chosen delivery kind / stock mode needs
function syncKind() {
  const f = $('#pform'); if (!f || !f.elements.delivery) return;
  const d = f.elements.delivery.value, stock = d !== 'file', shared = stock && f.elements.stock_mode.value === 'shared';
  $('#mode-wrap').hidden = !stock;
  $('#sec-shared').hidden = !shared; $('#sec-unique').hidden = !(stock && !shared);
  $$('[data-f]', f).forEach((l) => { l.hidden = !(ITEM_FIELDS[d] || []).includes(l.dataset.f); });
  const pk = $('#fbox-package'); if (pk) pk.hidden = d !== 'file';
  $('#dl-hint').textContent = `${DL_HINT[d] || ''}${stock ? ' ' + MODE_HINT[f.elements.stock_mode.value] : ''}`;
}
// highlights the input a server / client error is about
function markField(field, msg) {
  const f = $('#pform'); if (!f || !field) return;
  let name = String(field).startsWith('shared.') ? 'sh_' + field.slice(7) : field;
  if (field === 'shared') name = { account: 'sh_login', link: 'sh_link', text: 'sh_text' }[f.elements.delivery?.value];
  const el = name && f.elements[name];
  if (!el || el.type === 'file' || el.length) return;
  el.classList.add('invalid');
  const box = el.closest('.field');
  if (box && msg && !box.querySelector('.ferr')) box.insertAdjacentHTML('beforeend', `<div class="ferr">${esc(msg)}</div>`);
  try { el.focus(); } catch { /* hidden */ }
}
const isHttpUrl = (s) => { if (typeof s !== 'string' || /\s/.test(s) || !/^https?:\/\//i.test(s)) return false; try { return !!new URL(s).hostname; } catch { return false; } };

async function saveSectionEditor(form) {
  setErr(''); $$('.invalid', form).forEach((x) => x.classList.remove('invalid')); $$('.ferr', form).forEach((x) => x.replaceWith());
  const sec = ed.section, ai = sec === 'ai';
  const fd = Object.fromEntries(new FormData(form));
  const delivery = fd.delivery, stock = delivery !== 'file', mode = stock ? fd.stock_mode : null;
  const prev = ed.isNew ? null : productsCache.find((x) => x.id === ed.id);
  const body = {
    section: sec, delivery, name: fd.name, category: fd.category, duration: fd.duration, tagline: fd.tagline, description: fd.description, features: fd.features, instructions: fd.instructions,
    price_stars: fd.price_stars, price_uzs: fd.price_uzs, sort_order: fd.sort_order, active: form.active.checked,
  };
  if (!ai) body.version = fd.version;
  if (stock) body.stock_mode = mode;
  const fail = (m, field, kind) => { setErr(m); if (field) markField(field, m); if (kind) $(`#cur-${kind}`)?.scrollIntoView?.({ block: 'nearest' }); };
  if (ed.isNew) {
    body.id = String(fd.slug || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(body.id)) return fail('ID: 3-40 belgi, faqat kichik lotin harflari, raqam va "-"', 'slug');
  }
  if (delivery === 'file' && !ed.files.package && !ed.keys.package && !prev?.hasPackage) return fail('Dastur ZIP faylini tanlang');
  if (stock && mode === 'shared') {
    const sh = {}; let any = false;
    for (const k of ITEM_FIELDS[delivery]) { sh[k] = String(fd['sh_' + k] ?? '').trim(); if (sh[k]) any = true; }
    const keep = prev && prev.delivery === delivery && prev.stock_mode === 'shared' && prev.has_shared;
    if (any || !keep) {
      const need = { account: ['login', 'password'], link: ['link'], text: ['text'] }[delivery];
      for (const k of need) if (!sh[k]) return fail(`${FIELD_L[k]} kiriting (hamma uchun bir xil ma'lumot)`, `shared.${k}`);
      if (delivery === 'link' && !isHttpUrl(sh.link)) return fail('Havola http:// yoki https:// bilan boshlansin', 'shared.link');
      body.shared = sh;
    }
  }
  if (prev && isUnique(prev) && stock && mode === 'shared' && prev.delivery === delivery && prev.stock && prev.stock.available > 0 && !prev.stock.sold   // (with sold items the server refuses the switch anyway)
    && !(await confirmDlg('Zaxira ishlatilmay qoladi', `Zaxirada ${fmt(prev.stock.available)} ta sotilmagan element bor. «Hammaga bir xil» rejimida ular mijozlarga berilmaydi. Ularni keyin «Zaxira» tugmasi orqali ko'rish va o'chirish yoki rejimni qaytarish mumkin.`, 'Baribir saqlash', true))) return;
  const btn = $('#psubmit'); btn.disabled = true; btn.textContent = 'Yuklanmoqda…';
  try {
    for (const kind of ['package', 'preview', 'poster']) {
      if ((kind === 'package' && delivery !== 'file') || (kind === 'preview' && ai)) continue;
      if (!ed.files[kind] || ed.keys[kind]) continue;
      progress(kind, 0);
      ed.keys[kind] = await uploadFile(kind, ed.files[kind], (f) => progress(kind, f));
      progress(kind, 1);
    }
    if (delivery === 'file' && ed.keys.package) body.package_key = ed.keys.package;
    if (!ai && ed.keys.preview) body.preview_key = ed.keys.preview;
    if (ed.keys.poster) body.poster_key = ed.keys.poster;
    if (!ai && ed.files.preview && ed.aspect) body.aspect = Math.round(ed.aspect * 1000) / 1000;
    if (!ed.isNew) {
      if (!ai && ed.clear.preview && !ed.files.preview) body.clear_preview = true;
      if (ed.clear.poster && !ed.files.poster) body.clear_poster = true;
    }
    btn.textContent = 'Tekshirilmoqda…';
    await api(ed.isNew ? '/products' : `/products/${ed.id}`, body);
    const wasNew = ed.isNew, id = ed.isNew ? body.id : ed.id;
    toast(wasNew ? `${SECTIONS[sec].one} qo'shildi` : 'Saqlandi');
    closeEditor();
    const keepY = window.scrollY; await show('products'); window.scrollTo(0, keepY);
    if (wasNew && stock && mode === 'unique') act(() => openStock(id));   // a new stock product starts empty: go straight to adding items
  } catch (e) {
    if (e.field) { const k = { package_key: 'package', preview_key: 'preview', poster_key: 'poster' }[e.field]; if (k && ed) resetPicked(k, 'Boshqa fayl tanlang'); }
    if (ed) {
      setErr(/Tarmoq|Failed to fetch|NetworkError/i.test(e.message) ? `${e.message}. Katta fayl bo'lsa, R2 bucket CORS sozlamasini tekshiring (README).` : e.message);
      markField(e.field, e.message);
      btn.disabled = false; btn.innerHTML = `${ic('check')}Saqlash`;
    }
  }
}

// ---------- stock manager (account / link / text items of a product) ----------
const STOCK_ST = { available: 'Mavjud', reserved: 'Band', sold: 'Sotilgan' };
const SK_HELP = {
  account: { t: "Har qatorga bitta akkaunt: <code>login:parol</code>. Izoh kerak bo'lsa <code>|</code> ishlating: <code>login|parol|izoh</code>. Ajratuvchi: qatorda <code>|</code> bo'lsa shu, bo'lmasa TAB, bo'lmasa birinchi <code>:</code> (parolda <code>:</code> bo'lishi mumkin).", ex: "ali@mail.com:Parol123\nvali@mail.com|Parol:456|2FA yo'q", ph: 'login:parol' },
  link: { t: "Har qatorga bitta havola (<code>http://</code> yoki <code>https://</code>). Izoh: havoladan keyin <code>|</code>.", ex: "https://example.com/invite/abc123\nhttps://example.com/invite/def456 | 30 kun amal qiladi", ph: 'https://…' },
  text: { t: "Har qator bitta kod. Ko'p qatorli yozuvlar uchun ularni faqat <code>---</code> yozilgan qator bilan ajrating.", ex: "KEY-1111-2222\nKEY-3333-4444\n\nyoki ko'p qatorli:\nKod: ABCD\nMuddat: 1 oy\n---\nKod: EFGH\nMuddat: 1 oy", ph: 'KEY-1111-2222' },
};
const maskItem = (delivery, f) => {
  if (delivery === 'account') return `${f.login} · ••••••${f.note ? ` · ${f.note}` : ''}`;
  if (delivery === 'link') { let h = f.link; try { h = new URL(f.link).host; } catch { /* keep */ } return `${h}/…${f.note ? ` · ${f.note}` : ''}`; }
  return `${f.text.slice(0, 5)}•••`;
};
// the same rules as the server (src/sections.mjs parseStockText) so the preview matches what will be saved
function parseStockClient(text, delivery) {
  const MAX = 500, items = [], invalid = []; let truncated = false;
  const names = ITEM_FIELDS[delivery];
  if (!names) return { items, invalid, truncated };
  const lines = String(text ?? '').replace(/\u0000/g, '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const fin = (fields) => {
    const out = {};
    for (const k of names) { const v = String(fields[k] ?? '').replace(/\r\n?/g, '\n').trim(); if (v.length > 2000) return { reason: `${FIELD_L[k]} 2000 belgidan oshmasin` }; if (v) out[k] = v; }
    for (const k of ITEM_REQ[delivery]) if (!out[k]) return { reason: `${FIELD_L[k]} kiriting` };
    if (delivery === 'link' && !isHttpUrl(out.link)) return { reason: 'Havola http:// yoki https:// bilan boshlansin' };
    return { fields: out };
  };
  const add = (line, parsed) => {
    if (items.length + invalid.length >= MAX) { if (!truncated) { truncated = true; invalid.push({ line, reason: `Bir martada ko'pi bilan ${MAX} ta yozuv qabul qilinadi` }); } return false; }
    if (parsed.reason) invalid.push({ line, reason: parsed.reason }); else items.push(parsed.fields);
    return true;
  };
  if (delivery === 'text') {
    const hasSep = lines.some((l) => l.trim() === '---');
    if (hasSep) {
      let buf = [], start = 0;
      const flush = () => { const body = buf.join('\n').trim(), at = start; buf = []; start = 0; if (!body) return true; return add(at, fin({ text: body })); };
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim() === '---') { if (!flush()) return { items, invalid, truncated }; continue; }
        if (!buf.length && !lines[i].trim()) continue;
        if (!buf.length) start = i + 1;
        buf.push(lines[i]);
      }
      flush();
    } else for (let i = 0; i < lines.length; i++) { const l = lines[i].trim(); if (!l) continue; if (!add(i + 1, fin({ text: l }))) break; }
    return { items, invalid, truncated };
  }
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    let fields;
    if (delivery === 'account') {
      let parts;
      if (raw.includes('|')) parts = raw.split('|');
      else if (raw.includes('\t')) parts = raw.split('\t');
      else {
        const k = raw.indexOf(':');
        if (k < 0) { if (!add(i + 1, { reason: 'Ajratuvchi topilmadi (login:parol yoki login|parol)' })) break; continue; }
        parts = [raw.slice(0, k), raw.slice(k + 1)];
      }
      fields = { login: parts[0], password: parts[1] ?? '', note: parts.slice(2).join(raw.includes('|') ? '|' : '\t') };
      if (!String(fields.login).trim() || !String(fields.password).trim()) { if (!add(i + 1, { reason: "Login yoki parol bo'sh" })) break; continue; }
    } else {
      const k = raw.indexOf('|'), url = (k < 0 ? raw : raw.slice(0, k)).trim();
      if (!isHttpUrl(url)) { if (!add(i + 1, { reason: /\s/.test(url) ? "Havola ichida bo'sh joy bo'lmasin" : 'Havola http:// yoki https:// bilan boshlansin' })) break; continue; }
      fields = { link: url, note: k < 0 ? '' : raw.slice(k + 1) };
    }
    if (!add(i + 1, fin(fields))) break;
  }
  return { items, invalid, truncated };
}
// after a save: keep only the lines / blocks that were rejected so they can be fixed and resubmitted
function keepInvalid(text, invalid, delivery) {
  const bad = new Set(invalid.map((x) => x.line));
  const lines = String(text).split(/\r\n|\r|\n/);
  if (delivery !== 'text' || !lines.some((l) => l.trim() === '---')) return lines.filter((_, i) => bad.has(i + 1)).join('\n');
  const out = []; let buf = [], start = 0;
  const flush = () => { if (buf.length && bad.has(start)) out.push(buf.join('\n')); buf = []; start = 0; };
  lines.forEach((l, i) => { if (l.trim() === '---') { flush(); return; } if (!buf.length && !l.trim()) return; if (!buf.length) start = i + 1; buf.push(l); });
  flush();
  return out.join('\n---\n');
}
async function copyText(v) {
  try { await navigator.clipboard.writeText(v); toast('Nusxalandi'); }
  catch { const t = document.createElement('textarea'); t.value = v; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { /* none */ } t.remove(); toast(ok ? 'Nusxalandi' : "Nusxalab bo'lmadi", !ok); }
}

let sk = null;
async function openStock(id) {
  let p = productsCache.find((x) => x.id === id);
  if (!p) { productsCache = await api('/products'); p = productsCache.find((x) => x.id === id); }
  if (!p) throw new Error('Mahsulot topilmadi');
  if (!isStock(p)) throw new Error("Bu mahsulotda zaxira yo'q (fayl bilan yetkaziladi)");
  if (sk?.timer) clearInterval(sk.timer);
  sk = { id, p, status: 'all', page: 1, data: null, rev: new Map(), timer: null, changed: false };
  const h = SK_HELP[p.delivery], unique = isUnique(p), orphan = hasOrphan(p);
  $('#skcard').innerHTML = `<header class="sk-h"><div><h2>${esc(p.name)}</h2><div class="muted">Zaxira boshqaruvi · ${esc(SECTIONS[secOf(p)].one)} · ${esc(DELIVERY_S[p.delivery])} · <code>${esc(p.id)}</code></div></div><button type="button" class="icon-btn" data-skclose aria-label="Yopish">${ic('x')}</button></header>
    <div class="sk-body"><div id="sk-keywarn"></div><div class="sk-stats" id="sk-stats"></div>
    ${unique ? `<div class="sk-add"><h3>Ko'p qatorli qo'shish</h3><div class="muted" style="font-size:12.5px;line-height:1.5">${h.t}</div><pre class="sk-ex">${esc(h.ex)}</pre>
      <textarea class="sk-ta" id="sk-ta" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="Shu yerga qo'ying…&#10;${esc(h.ph)}"></textarea>
      <div class="sk-pv" id="sk-pv"></div><div id="sk-detail"></div>
      <div class="sk-act-row"><span class="muted" style="font-size:12.5px">Bir martada 500 tagacha yozuv. Takroriy yozuvlar (bazada borlari ham; izoh hisobga olinmaydi) o'tkazib yuboriladi, shuning uchun qo'shilgan son kamroq bo'lishi mumkin.</span><div class="row-act"><button type="button" class="btn" id="sk-clear">Tozalash</button><button type="button" class="btn primary" id="sk-save" disabled>${ic('plus')}Qo'shish</button></div></div>
      <div class="sk-res" id="sk-res"></div></div>`
      : orphan ? `<div class="inf warn">${ic('alert')}<span>Bu mahsulot <b>hammaga bir xil</b> rejimida: quyidagi <b>${fmt(stockRows(p))}</b> ta element mijozlarga <b>berilmaydi</b>. Ularni o'chirishingiz mumkin yoki mahsulotni tahrirlab «Har biriga alohida» rejimiga qaytarishingiz mumkin.</span></div>`
      : `<div class="inf">${ic('layers')}<span>Bu mahsulot <b>hammaga bir xil</b> ma'lumot beradi, zaxira kerak emas. Ma'lumotni mahsulot tahrirlash oynasida o'zgartiring.</span></div>`}
    ${unique || orphan ? `<div class="sk-list-h"><h3>Elementlar</h3><div class="chips" id="sk-chips"></div></div><div id="sk-list">${skeleton(64, 3)}</div><div id="sk-pg"></div>` : ''}</div>`;
  $('#stockmodal').hidden = false; document.body.classList.add('noscroll');
  $('#skcard').onclick = skClick;
  if (unique) {
    const ta = $('#sk-ta'); let tm;
    ta.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(skPreview, 140); });
    $('#sk-clear').onclick = () => { ta.value = ''; $('#sk-res').innerHTML = ''; skPreview(); ta.focus(); };
    $('#sk-save').onclick = skSave;
    skPreview();
    await loadStock();
  } else if (orphan) await loadStock();
  else skStats(p.stock || { available: 0, reserved: 0, sold: 0 });
}
async function tryCloseStock() {
  const ta = $('#sk-ta');
  if (ta && ta.value.trim() && !(await confirmDlg('Yozilgan matn saqlanmagan', "Zaxiraga hali qo'shilmagan qatorlar yo'qoladi. Yopasizmi?", 'Yopish', true))) return;
  closeStock();
}
function closeStock() {
  const changed = !!sk?.changed;
  if (sk?.timer) clearInterval(sk.timer);
  sk = null; $('#stockmodal').hidden = true; $('#skcard').innerHTML = '';
  if (!ed) document.body.classList.remove('noscroll');
  if (changed && ['products', 'dash'].includes(view)) { const y = window.scrollY; show(view).then(() => window.scrollTo(0, y)); }
}
function skStats(c) {
  const el = $('#sk-stats'); if (!el) return;
  const unique = isUnique(sk.p) || hasOrphan(sk.p);
  el.innerHTML = unique
    ? `<div class="dstat"><span>Mavjud</span><b class="${c.available === 0 ? 'bad' : c.available <= 2 ? 'warn' : 'ok'}">${fmt(c.available)}</b></div><div class="dstat"><span>Band (to'lov kutilmoqda)</span><b>${fmt(c.reserved)}</b></div><div class="dstat"><span>Sotilgan</span><b>${fmt(c.sold)}</b></div><div class="dstat"><span>Jami</span><b>${fmt(c.total ?? c.available + c.reserved + c.sold)}</b></div>`
    : `<div class="dstat"><span>Sotilgan</span><b>${fmt(sk.p.sales?.n || 0)}</b></div>`;
}
function skPreview() {
  const ta = $('#sk-ta'); if (!ta || !sk) return;
  const d = sk.p.delivery, r = parseStockClient(ta.value, d);
  const seen = new Map(); let dup = 0;   // first occurrence wins, like the server
  for (const it of r.items) { const k = itemKey(d, it); if (seen.has(k)) dup++; else seen.set(k, it); }
  const ok = r.items.length - dup, bad = r.invalid.length;
  const pv = $('#sk-pv');
  pv.innerHTML = ta.value.trim() ? `<span class="tag ok">${ic('check')} To'g'ri: ${fmt(ok)}</span>${bad ? `<span class="tag bad">Xato: ${fmt(bad)}</span>` : ''}${dup ? `<span class="tag warn" title="${{ account: 'Login va parol bir xil bo\'lsa, izoh boshqacha bo\'lsa ham takror hisoblanadi', link: 'Havola bir xil bo\'lsa takror hisoblanadi', text: 'Matn bir xil bo\'lsa takror hisoblanadi' }[d] || ''}">Matnda takror: ${fmt(dup)}</span>` : ''}${r.truncated ? '<span class="tag bad">500 tadan oshdi</span>' : ''}` : '<span class="muted" style="font-size:12.5px">Matn kiritilsa, qanday o\'qilgani shu yerda ko\'rinadi</span>';
  const samples = [...seen.values()].slice(0, 3);
  $('#sk-detail').innerHTML = (samples.length ? `<div class="sk-smp" title="Birinchi yozuvlar qanday o'qildi">${samples.map((s) => `<div>${esc(maskItem(d, s))}</div>`).join('')}</div>` : '')
    + (bad ? `<div class="sk-bad">${r.invalid.slice(0, 8).map((x) => `<div><span class="ln">${x.line}-qator</span><span class="rs">${esc(x.reason)}${x.line ? ` <code>${esc((ta.value.split(/\r\n|\r|\n/)[x.line - 1] || '').trim().slice(0, 24))}${(ta.value.split(/\r\n|\r|\n/)[x.line - 1] || '').trim().length > 24 ? '…' : ''}</code>` : ''}</span></div>`).join('')}${bad > 8 ? `<div><span class="ln"></span><span class="rs muted">… yana ${bad - 8} ta xato</span></div>` : ''}</div>` : '');
  const btn = $('#sk-save'); btn.disabled = !ok || r.truncated || ta.disabled;
  btn.innerHTML = `${ic('plus')}${ok ? `${fmt(ok)} ta qo'shish` : "Qo'shish"}`;
}
async function skSave() {
  const ta = $('#sk-ta'), btn = $('#sk-save'), my = sk; if (!ta || !my) return;
  const text = ta.value; ta.disabled = true; btn.disabled = true; btn.textContent = "Qo'shilmoqda…";
  let r = null;
  try { r = await api(`/products/${my.id}/stock`, { text }); }
  catch (e) { if (e.message !== 'Sessiya tugadi') { toast(e.message, true); if (sk === my) $('#sk-res').innerHTML = `<div class="inf bad">${ic('x')}<span>${esc(e.message)}</span></div>`; } }
  if (sk !== my) return;
  ta.disabled = false;
  if (r) {
    my.changed = true;
    const parts = [`Qo'shildi: ${fmt(r.added)}`, r.duplicates ? `takroriy: ${fmt(r.duplicates)}` : '', r.invalid.length ? `xato: ${fmt(r.invalid.length)}` : ''].filter(Boolean);
    toast(parts.join(' · '), !r.added && !!r.invalid.length);
    ta.value = r.invalid.length ? keepInvalid(text, r.invalid, my.p.delivery) : '';
    $('#sk-res').innerHTML = `<div class="inf ${r.added ? '' : 'warn'}">${ic(r.added ? 'check' : 'alert')}<span><b>${fmt(r.added)} ta qo'shildi</b>${r.duplicates ? `, ${fmt(r.duplicates)} ta takroriy o'tkazib yuborildi` : ''}${r.invalid.length ? `, ${fmt(r.invalid.length)} ta qator xato: ular matn maydonida qoldirildi, tuzatib qayta yuboring` : ''}.</span></div>`;
    my.page = 1; await loadStock();
  }
  skPreview();
}
async function loadStock() {
  const my = sk; if (!my) return;
  try {
    const d = await api(`/products/${my.id}/stock?status=${my.status}&page=${my.page}`);
    if (sk !== my) return;
    if (!d.items.length && my.page > 1) { my.page = Math.max(1, Math.ceil(d.total / d.per)); return loadStock(); }
    my.data = d;
    const p = productsCache.find((x) => x.id === my.id);
    if (p) { p.stock = { available: d.counts.available, reserved: d.counts.reserved, sold: d.counts.sold }; if (d.counts.total) p.listed = true; }
  } catch (e) { if (sk === my && e.message !== 'Sessiya tugadi') $('#sk-list').innerHTML = `<div class="card empty">${ic('x')}<b>Xatolik</b><span>${esc(e.message)}</span></div>`; return; }
  renderStockList();
}
function skItemHtml(it) {
  const d = sk.p.delivery, rev = sk.rev.get(it.id);
  const b = it.buyer;
  return `<div class="sk-item" data-sid="${it.id}"><div class="sk-main">
      <div class="sk-top"><span class="sid">#${it.id}</span><span class="pill s-${it.status}">${STOCK_ST[it.status]}</span><span title="Qo'shilgan vaqt">${dt(it.created_at)}</span>${it.sold_at ? `<span title="Sotilgan vaqt">· sotildi ${ago(it.sold_at)}</span>` : ''}${it.unreadable ? '<span class="tag bad">Ochib bo\'lmaydi (kalit mos emas)</span>' : ''}</div>
      <div class="sk-val">${it.unreadable ? '<span class="dim">••••••••</span>' : esc(it.preview) || '<span class="dim">—</span>'}${it.note ? ` <span class="muted">· ${esc(it.note)}</span>` : ''}</div>
      ${b || it.order ? `<div class="sk-buy">${b ? `<div class="who" data-open-user="${b.id}" title="Mijozni ochish">${avatar({ telegram_id: b.id, first_name: b.name })}<div><b>${esc(clean(b.name))}</b><span>${b.username ? '@' + esc(b.username) : 'ID ' + b.id}</span></div></div>` : ''}${it.order ? pid(it.order) : ''}${it.status === 'reserved' ? '<span class="muted">to\'lov kutilmoqda</span>' : ''}</div>` : ''}
    </div>
    <div class="sk-act">${it.unreadable ? '' : `<button type="button" class="btn sm" data-sk-${rev ? 'hide' : 'reveal'}="${it.id}">${ic(rev ? 'eyeoff' : 'eye')}${rev ? 'Yashirish' : "Ko'rsatish"}</button>`}${it.status === 'available' ? `<button type="button" class="btn sm danger" data-sk-del="${it.id}" title="Zaxiradan o'chirish">${ic('trash')}O'chirish</button>` : ''}</div>
    ${rev ? skRevealHtml(it, rev, d) : ''}</div>`;
}
function skRevealHtml(it, r, d) {
  const rows = ITEM_FIELDS[d].filter((k) => r.fields[k]).map((k) => `<div class="sk-f"><span>${FIELD_L[k]}</span><code>${esc(r.fields[k])}</code><button type="button" class="icon-btn sm" data-sk-copy="${it.id}:${k}" title="Nusxalash">${ic('copy')}</button></div>`).join('');
  return `<div class="sk-rev">${rows}<div class="sk-rev-f"><span>Avtomatik yashiriladi: <b data-sk-cd="${it.id}">${Math.max(0, Math.ceil((r.until - Date.now()) / 1000))}</b> s</span>${d === 'account' ? `<button type="button" class="btn sm" data-sk-copyall="${it.id}">${ic('copy')}login:parol</button>` : ''}</div></div>`;
}
function renderStockList() {
  const d = sk?.data; if (!d) return;
  skStats(d.counts);
  const c = d.counts;
  const warn = [];
  if (meInfo && meInfo.stockKey && meInfo.stockKey.configured === false) warn.push(`<div class="inf warn">${ic('alert')}<span><b>STOCK_KEY kiritilmagan:</b> bu zaxira bazada ochiq matnda saqlanadi.</span></div>`);
  if (d.items.some((x) => x.unreadable)) warn.push(`<div class="inf bad">${ic('x')}<span><b>Ba'zi elementlarni o'qib bo'lmayapti.</b> Ular shifrlangan kalit bilan saqlangan, hozirgi <code>STOCK_KEY</code> mos kelmayapti. Mijozga berilmaydi; to'g'ri kalitni qaytaring yoki elementlarni o'chirib qaytadan qo'shing.</span></div>`);
  $('#sk-keywarn').innerHTML = warn.join('');
  $('#sk-chips').innerHTML = [['all', 'Hammasi', c.total], ['available', 'Mavjud', c.available], ['reserved', 'Band', c.reserved], ['sold', 'Sotilgan', c.sold]].map(([k, l, n]) => `<button type="button" data-skst="${k}" class="${sk.status === k ? 'on' : ''}">${l} (${fmt(n)})</button>`).join('');
  $('#sk-list').innerHTML = d.items.length ? d.items.map(skItemHtml).join('') : emptyState(c.total ? "Bu filtrda element yo'q" : "Zaxira bo'sh", c.total ? "Boshqa filtrni tanlang" : !isUnique(sk.p) ? "Ishlatilmayotgan elementlar qolmadi" : "Yuqoridagi maydonga akkaunt, havola yoki kodlarni qo'ying");
  const pages = Math.max(1, Math.ceil(d.total / d.per));
  $('#sk-pg').innerHTML = d.total > d.per ? `<div class="sk-pg"><span>Jami <b>${fmt(d.total)}</b> ta</span><div class="btns"><button type="button" class="btn sm" data-skpg="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>${ic('left')}</button><span>${d.page} / ${pages}</span><button type="button" class="btn sm" data-skpg="${d.page + 1}" ${d.page >= pages ? 'disabled' : ''}>${ic('right')}</button></div></div>` : '';
}
function skTick() {
  if (!sk) return;
  let expired = false;
  for (const [sid, r] of sk.rev) {
    const left = Math.ceil((r.until - Date.now()) / 1000);
    if (left <= 0) { sk.rev.delete(sid); expired = true; } else { const c = $(`[data-sk-cd="${sid}"]`); if (c) c.textContent = left; }
  }
  if (expired) renderStockList();
  if (!sk.rev.size && sk.timer) { clearInterval(sk.timer); sk.timer = null; }
}
async function skClick(e) {
  const t = e.target, my = sk; if (!my) return;
  let x;
  if (t.closest('[data-skclose]')) return void tryCloseStock();
  if ((x = t.closest('[data-skst]'))) { my.status = x.dataset.skst; my.page = 1; my.rev.clear(); return loadStock(); }
  if ((x = t.closest('[data-skpg]'))) { my.page = Math.max(1, Number(x.dataset.skpg)); my.rev.clear(); return loadStock(); }
  if ((x = t.closest('[data-sk-reveal]'))) {
    const sid = Number(x.dataset.skReveal); x.disabled = true;
    try {
      const r = await api(`/products/${my.id}/stock/${sid}/reveal`, {});
      if (sk !== my) return;
      my.rev.set(sid, { fields: r.fields, until: Date.now() + 30000 });
      if (!my.timer) my.timer = setInterval(skTick, 1000);
    } catch (err) { if (err.message !== 'Sessiya tugadi') toast(err.message, true); }
    if (sk === my) renderStockList();
    return;
  }
  if ((x = t.closest('[data-sk-hide]'))) { my.rev.delete(Number(x.dataset.skHide)); return renderStockList(); }
  if ((x = t.closest('[data-sk-copy]'))) { const [sid, k] = x.dataset.skCopy.split(':'); const r = my.rev.get(Number(sid)); if (r && r.fields[k]) copyText(r.fields[k]); return; }
  if ((x = t.closest('[data-sk-copyall]'))) { const r = my.rev.get(Number(x.dataset.skCopyall)); if (r) copyText(`${r.fields.login}:${r.fields.password}`); return; }
  if ((x = t.closest('[data-sk-del]'))) {
    const sid = Number(x.dataset.skDel);
    if (!(await confirmDlg("Element o'chirilsinmi?", "Bu element zaxiradan butunlay o'chadi. Sotilgan yoki band qilingan elementlarni o'chirib bo'lmaydi.", "O'chirish", true))) return;
    x.disabled = true;
    const r = await act(() => api(`/products/${my.id}/stock/${sid}/delete`, {}), "O'chirildi");
    if (sk !== my) return;
    if (r) { my.changed = true; my.rev.delete(sid); await loadStock(); } else { x.disabled = false; await loadStock(); }
  }
}

// ---------- settings ----------
const bubbleText = (t) => esc(t).replace(/&lt;(\/?)(b|i|u|s|code|blockquote|tg-spoiler)&gt;/g, (m, c, tg) => tg === 'tg-spoiler' ? `<${c}span class="spoil">` : `<${c}${tg}>`);
// payment methods the customers see (so'm first). A switched-on method that cannot work yet says why.
const PAY_INFO = {
  click: ['🔵', 'Click', "Uzcard / Humo / Click ilovasi - avtomatik", (s) => (s.click?.enabled ? '' : "Click sozlanmagan (Render: CLICK_SERVICE_ID, CLICK_MERCHANT_ID, CLICK_SECRET_KEY)")],
  balance: ['💰', "So'm balans", "Mijozning bot balansidan", () => ''],
  card: ['💳', 'Karta orqali (chek)', "Mijoz chek yuboradi, siz tasdiqlaysiz", (s) => (s.card_text ? '' : "Karta rekvizitlari yozilmagan (pastdagi \"Karta orqali to'lov\")")],
  stars: ['⭐', 'Telegram Stars', "Telegram ichida, darhol", () => ''],
  wallet: ['🌟', 'Stars hisobi', "Mijoz oldindan to'ldirgan Stars hisobidan (to'ldirish ham shu)", () => ''],
};
function payCard(pay, s) {
  if (!pay) return '';
  return `<div class="card pm-card" style="margin-top:18px"><div class="card-h"><h3>To'lov usullari</h3><span class="muted">mijozlarga ko'rinadigan usullar · so'm birinchi</span></div>
    <div class="pm-list">${Object.entries(PAY_INFO).map(([k, [icon, name, sub, why]]) => {
      const on = !!pay.switches[k]; const live = !!pay.live[k]; const reason = on && !live ? why(s) : '';
      return `<label class="pm-row${on ? ' on' : ''}"><span class="pm-ic">${icon}</span><span class="pm-t"><b>${name}</b><small>${esc(sub)}</small>${reason ? `<em class="warn">${esc(reason)}</em>` : ''}</span>
        <span class="switch"><input type="checkbox" data-paym="${k}"${on ? ' checked' : ''}><i></i></span></label>`;
    }).join('')}</div>
    <p class="muted" style="font-size:12.5px;margin:10px 0 0">Narxlar mijozlarga so'mda ko'rsatiladi. Stars narxi faqat Telegram Stars yoki Stars hisobi yoqilgan bo'lsa qo'shimcha ko'rinadi.</p></div>`;
}
// Click: status, the two URLs for the Click cabinet, what is still missing
function clickCard(c) {
  if (!c) return '';
  const st = (on, yes, no) => `<span class="tag ${on ? 'ok' : 'warn'}">${on ? yes : no}</span>`;
  const url = (l, u) => `<div class="ck-url"><span class="muted">${l}</span>${u ? `<code>${esc(u)}</code><button type="button" class="icon-btn sm" data-copy="${esc(u)}" title="Nusxalash">${ic('copy')}</button>` : '<i class="dim">PUBLIC_URL sozlanmagan</i>'}</div>`;
  return `<div class="card ck-card" style="margin-top:18px"><div class="card-h"><h3><i class="ck-logo"></i>Click to'lov tizimi</h3>${st(c.enabled, 'Yoqilgan', "O'chiq")}</div>
    ${c.enabled ? `<div class="ck-stats"><div><b class="tnum">${fmt(c.stats.paid)}</b><span>Click to'lovlar</span></div><div><b class="tnum">${fmt(c.stats.uzs)}</b><span>so'm tushgan</span></div><div><b class="tnum">${fmt(c.stats.today)}</b><span>so'nggi 24 soat</span></div><div><b>${c.stats.last ? ago(c.stats.last) : '—'}</b><span>oxirgi to'lov</span></div></div>` : ''}
    <dl class="kv ck-kv"><dt>Service ID</dt><dd>${c.serviceId ? `<code>${esc(c.serviceId)}</code>` : '<span class="dim">yo\'q</span>'}</dd><dt>Merchant ID</dt><dd>${c.merchantId ? `<code>${esc(c.merchantId)}</code>` : '<span class="dim">yo\'q</span>'}</dd>
      <dt>Avtomatik qaytarish</dt><dd>${st(c.merchantApi, 'Merchant API ulangan', "CLICK_MERCHANT_USER_ID yo'q - pul balansga o'tadi")}</dd>
      <dt>Fiskal chek (OFD)</dt><dd>${st(c.fiscal, 'Yuboriladi', "O'chiq (CLICK_SPIC + CLICK_PACKAGE_CODE)")}</dd></dl>
    <h4 style="margin:16px 0 8px">Click kabinetiga qo'yiladigan manzillar</h4>
    ${url('Prepare URL', c.prepareUrl)}${url('Complete URL', c.completeUrl)}
    ${c.prepareUrl && !c.https ? `<p class="bad" style="font-size:12.5px;margin:6px 0 0">PUBLIC_URL https bilan boshlanishi kerak.</p>` : ''}
    ${c.enabled ? '' : `<p class="muted" style="font-size:12.5px;margin:12px 0 0">Yoqish uchun Render → Environment'ga <code>CLICK_SERVICE_ID</code>, <code>CLICK_MERCHANT_ID</code>, <code>CLICK_SECRET_KEY</code> qo'shing (Click kabinetidagi qiymatlar).</p>`}
  </div>`;
}
async function settings(el) {
  const s = await api('/settings');
  el.innerHTML = `<form id="sform" class="two"><div class="card"><h3>Karta orqali to'lov</h3><p class="muted" style="margin:4px 0 0">Mijozga to'lov bosqichida ko'rsatiladi. Bo'sh qoldirsangiz karta to'lovi o'chadi.</p>
      <label class="field"><span>Rekvizitlar</span><textarea name="card_text" id="cardText" placeholder="Karta: 8600 0000 0000 0000&#10;Egasi: Ism Familiya">${esc(s.card_text)}</textarea></label>
      <div style="margin-top:20px"><button class="btn primary">Saqlash</button></div></div>
    <div><div class="muted" style="margin:0 0 8px;font-weight:600">Mijoz ko'radigan ko'rinish</div><div class="bubble-wrap"><div class="bubble" id="cardPrev"></div></div></div></form>
    ${payCard(s.pay, s)}
    <div class="go-cards"><button class="card go-card" data-go="click"><span class="chip-ic info">${ic('card')}</span><span><b>Click to'lov tizimi</b><small>${s.click?.enabled ? "Yoqilgan · holat, statistika va kabinet manzillari" : "Sozlanmagan · qanday ulanadi"}</small></span>${ic('right')}</button>
      <button class="card go-card" data-go="referral"><span class="chip-ic acc">${ic('link')}</span><span><b>Referal dasturi</b><small>Stars miqdori, kunlik chegara, majburiy kanallar</small></span>${ic('right')}</button></div>`;
  const prev = () => { const t = $('#cardText').value.trim(); $('#cardPrev').innerHTML = `💳 <b>Karta orqali to'lov</b>\n\n<blockquote>${t ? esc(t) : '<i>Karta o\'chiq - mijozga ko\'rinmaydi</i>'}</blockquote>\n\n<b>Qanday to'lanadi:</b>\n1️⃣ Kartaga summani o'tkazing\n2️⃣ <b>Chek rasmini</b> shu chatga yuboring\n3️⃣ Admin tasdiqlaydi - mahsulot avtomatik keladi`; };
  $('#cardText').addEventListener('input', prev); prev();
}
// ---------- Reseller API: AI subscriptions bought from the supplier at payment time, sold with a markup ----------
let rsQ = '';
async function resellerPage(el, data) {
  const d = data || await api('/reseller');
  const s = d.settings;
  const usd = (n) => (n === null || n === undefined ? '—' : `${Number(n).toFixed(2)} USDT`);
  const items = d.items.filter((x) => !rsQ || `${x.name} ${x.category || ''} ${x.sid}`.toLowerCase().includes(rsQ.toLowerCase()));
  const on = d.items.filter((x) => x.enabled).length;
  const profit = (x) => (x.price && s.rateUsed && x.cost ? x.price.uzs - Math.round(x.cost * s.rateUsed) : null);
  el.innerHTML = `<div class="card rs-top">
      <div class="card-h"><h3>${ic('spark')}Reseller API</h3><label class="switch rs-master"><input type="checkbox" id="rsOn"${d.on ? ' checked' : ''}${d.keySet ? '' : ' disabled'}><i></i>${d.on ? 'Yoqilgan' : "O'chiq"}</label></div>
      ${d.keySet ? '' : `<div class="dm-note warn">${ic('alert')}Render → Environment'ga <code>RESELLER_API_KEY</code> qo'shing (yetkazuvchi botidagi API kalit). Kalitsiz hech narsa sotilmaydi.</div>`}
      ${d.error ? `<div class="dm-note warn">${ic('alert')}${esc(d.error)}</div>` : ''}
      <div class="ck-stats rs-stats">
        <div><b class="tnum">${usd(d.balance)}</b><span>API balansi</span></div>
        <div><b class="tnum">${on}</b><span>sotuvdagi mahsulot</span></div>
        <div><b class="tnum">${fmt(d.stats.ok)}</b><span>yetkazuvchidan olingan${d.stats.failed ? ` · ${fmt(d.stats.failed)} xato` : ''}</span></div>
        <div><b class="tnum">${usd(d.stats.spent)}</b><span>sarflangan</span></div>
      </div>
      <p class="muted" style="margin:0;font-size:12.5px">Mijoz to'lagan zahoti mahsulot yetkazuvchidan sotib olinadi va avtomatik yuboriladi. Olinmasa - mijozning puli avtomatik qaytariladi. Zaxira har 3 daqiqada tekshiriladi: yetkazuvchida tugagan mahsulot o'zi o'chiriladi (kalitcha ham), qaytsa o'zi yana yoqiladi va sotuvga chiqadi. Siz qo'lda o'chirganlar o'chiq qoladi.
        ${d.syncedAt ? `Oxirgi yangilanish: ${ago(d.syncedAt)}.` : ''} <button class="btn sm" id="rsSync">${ic('refresh')}Yangilash</button></p>
    </div>
    <form class="card rs-set" id="rsForm" style="margin-top:16px"><div class="card-h"><h3>Narx qoidasi</h3><span class="muted">narx = tannarx × kurs × (1 + ustama)</span></div>
      <div class="rs-grid">
        <label class="field"><span>Ustama (foyda), %</span><input name="markup" inputmode="decimal" value="${esc(s.markup)}"></label>
        <label class="field"><span>Dollar kursi, so'm <em class="muted">(bo'sh = Markaziy bank${s.autoRate ? `: ${fmt(Math.round(s.autoRate))}` : ''})</em></span><input name="rate" inputmode="decimal" placeholder="${s.autoRate ? Math.round(s.autoRate) : 'masalan 12800'}" value="${s.rate ?? ''}"></label>
        <label class="field"><span>1 ⭐ Stars = so'm</span><input name="starUzs" inputmode="decimal" value="${esc(s.starUzs)}"></label>
        <label class="field"><span>Oldindan olinadigan zaxira <em class="muted">(1-50)</em></span><input name="pool" inputmode="numeric" value="${esc(s.pool)}"></label>
      </div>
      <div class="row-act" style="justify-content:space-between;margin-top:12px"><span class="muted" style="font-size:12.5px">Hozirgi kurs: <b>${s.rateUsed ? `${fmt(Math.round(s.rateUsed))} so'm` : "noma'lum"}</b> · narxlar 1 000 so'mgacha yuqoriga yaxlitlanadi</span><button class="btn primary">Saqlash</button></div>
    </form>
    <div class="card" style="margin-top:16px"><div class="card-h"><h3>Yetkazuvchi mahsulotlari</h3><label class="gsearch" style="width:280px">${ic('search')}<input id="rsQ" placeholder="Qidirish…" value="${esc(rsQ)}"></label></div>
      ${d.items.length ? `<div class="tbl"><div class="tbl-scroll"><table><thead><tr><th>Mahsulot</th><th class="num">Tannarx</th><th class="num">Zaxira</th><th class="num">Sotuv narxi</th><th class="num">Foyda</th><th>Holat</th><th class="act-col">Sotuvda</th></tr></thead><tbody>
        ${items.map((x) => `<tr><td><div class="rs-name">${x.shown?.hasCover ? `<span class="rs-thumb" style="background-image:url('${mediaUrl({ id: x.productId, mediaVer: x.shown.mediaVer }, 'jpg')}')"></span>` : ''}<div><b>${esc(x.shown?.name || x.name)}</b>
          <div class="muted" style="font-size:12px">${esc([x.shown?.category || x.category, x.shown?.duration || x.duration].filter(Boolean).join(' · ') || x.sid)}${x.shown && x.shown.name !== x.name ? ` · <span title="Yetkazuvchidagi nomi">${esc(x.name)}</span>` : ''}</div>
          ${x.productId ? `<button type="button" class="btn sm rs-meta" data-rsmeta="${esc(x.sid)}">${ic('edit')}Ko'rinish va rasm</button><button type="button" class="btn sm" data-i18n="${esc(x.productId)}">🌐 Tarjimalar</button>` : ''}</div></div></td>
          <td class="num">${x.cost ? `${x.cost.toFixed(2)} $` : '—'}</td><td class="num">${x.stock === null || x.stock === undefined ? '∞' : fmt(x.stock)}</td>
          <td class="num rs-pc">${x.price ? `<button type="button" class="rs-price${x.price.custom ? ' custom' : ''}" data-rsedit="${esc(x.sid)}" title="${x.productId ? "Narxni o'zgartirish" : "Avval sotuvga qo'ying"}"${x.productId ? '' : ' disabled'}>
              <b>${fmt(x.price.uzs)} so'm</b><span class="muted">⭐ ${fmt(x.price.stars)}</span>${x.price.custom ? `<em class="tag acc">qo'lda</em>` : ''}${x.productId ? ic('edit') : ''}</button>` : '—'}
            <form class="rs-pform" data-rsform="${esc(x.sid)}" hidden>
              <label><span>so'm</span><input name="uzs" inputmode="numeric" value="${x.price?.custom ? x.price.uzs : ''}" placeholder="${x.auto ? x.auto.uzs : ''}"></label>
              <label><span>⭐</span><input name="stars" inputmode="numeric" value="${x.price?.custom && x.price.stars !== Math.ceil(x.price.uzs / s.starUzs) ? x.price.stars : ''}" placeholder="avto"></label>
              <div class="rs-pact"><button class="btn sm primary">${ic('check')}Saqlash</button>${x.price?.custom ? `<button type="button" class="btn sm ghost" data-rsauto="${esc(x.sid)}">Avtomatik</button>` : ''}<button type="button" class="btn sm ghost" data-rscancel>${ic('x')}</button></div>
              ${x.auto ? `<small class="muted">Avtomatik: ${fmt(x.auto.uzs)} so'm · ⭐ ${fmt(x.auto.stars)}</small>` : ''}
            </form></td>
          <td class="num">${profit(x) !== null ? `<span class="ok">+${fmt(profit(x))}</span>` : '—'}</td>
          <td>${x.autoOff && !x.enabled ? `<span class="tag warn" title="Yetkazuvchida tugagani uchun o'zi o'chirildi. Qaytib kelsa o'zi yana yoqiladi va sotuvga chiqadi">${x.missing ? "yetkazuvchida yo'q" : 'zaxira tugagan'} · avto o'chirildi</span>`
            : x.missing ? '<span class="tag bad">yetkazuvchida yo\'q</span>' : !x.enabled ? '<span class="tag">o\'chiq</span>' : x.live ? '<span class="tag ok">sotilmoqda</span>'
            : x.stock === 0 || x.active === false ? '<span class="tag warn" title="Yetkazuvchida qolmadi: mijozlarga ko\'rinmaydi. Qaytib kelsa o\'zi yana sotuvga chiqadi">zaxira tugagan · yashirildi</span>'
            : d.balance !== null && x.cost && d.balance < x.cost ? '<span class="tag bad" title="API balansini to\'ldiring">API balansi yetmaydi</span>' : '<span class="tag warn">vaqtincha yo\'q</span>'}${x.sold ? ` <span class="muted" style="font-size:12px">${fmt(x.sold)} ta sotilgan</span>` : ''}</td>
          <td class="act-col"><label class="switch"><input type="checkbox" data-rsp="${esc(x.sid)}"${x.enabled ? ' checked' : ''}><i></i></label></td></tr>`).join('') || `<tr><td colspan="7">${emptyState('Topilmadi')}</td></tr>`}
      </tbody></table></div></div>` : emptyState(d.keySet ? "Mahsulotlar yuklanmadi" : 'API kalit kerak', d.keySet ? '"Yangilash" ni bosing' : "RESELLER_API_KEY sozlangach ro'yxat shu yerda chiqadi")}
    </div>
    <div class="card" style="margin-top:16px"><div class="card-h"><h3>Yetkazuvchidan olinganlar</h3></div>
      ${d.orders.length ? d.orders.map((o) => `<div class="list-i"><div class="l"><b>${esc(o.product_name || o.product_id)}</b><span><code>${esc(o.external_id)}</code>${o.supplier_id ? ` · #${esc(o.supplier_id)}` : ''} · ${ago(o.created_at)}${o.error ? ` · <span class="bad">${esc(o.error)}</span>` : ''}</span></div><div class="r">${o.cost !== null ? `${Number(o.cost).toFixed(2)} $` : ''}<small>${o.status === 'ok' ? '<span class="tag ok">olingan</span>' : o.status === 'pending' ? '<span class="tag warn">kutilmoqda</span>' : '<span class="tag bad">xato</span>'}</small></div></div>`).join('') : emptyState("Hali buyurtma yo'q", "Mijoz AI obunasini sotib olganda shu yerda ko'rinadi")}
    </div>
    ${d.sample ? `<details class="card" style="margin-top:16px"><summary class="muted" style="cursor:pointer;font-weight:600">Yetkazuvchi javobi namunasi (texnik)</summary><pre class="rs-raw">${esc(JSON.stringify(d.sample, null, 2)).slice(0, 3000)}</pre></details>` : ''}`;
  const redraw = (x) => resellerPage(el, x);
  $('#rsSync')?.addEventListener('click', async (e) => { e.preventDefault(); e.target.disabled = true; const r = await act(() => api('/reseller/sync', {}), 'Yangilandi'); if (r) redraw(r); else e.target.disabled = false; });
  $('#rsOn')?.addEventListener('change', async (e) => { const r = await act(() => api('/reseller/on', { on: e.target.checked }), e.target.checked ? 'Yoqildi' : "O'chirildi"); if (r) redraw(r); else e.target.checked = !e.target.checked; });
  $('#rsForm').addEventListener('submit', async (e) => { e.preventDefault(); e.stopPropagation(); const fd = Object.fromEntries(new FormData(e.target)); const r = await act(() => api('/reseller/settings', fd), 'Saqlandi'); if (r) redraw(r); });
  el.querySelectorAll('[data-rsp]').forEach((c) => c.addEventListener('change', async () => { c.disabled = true; const r = await act(() => api('/reseller/product', { sid: c.dataset.rsp, enabled: c.checked }), c.checked ? 'Sotuvga qo\'yildi' : 'Sotuvdan olindi'); if (r) redraw(r); else { c.checked = !c.checked; c.disabled = false; } }));
  el.querySelectorAll('[data-rsmeta]').forEach((b) => b.addEventListener('click', () => rsMetaDialog(d.items.find((x) => x.sid === b.dataset.rsmeta), redraw)));
  // own price per product: click the price -> small form; empty = automatic again
  el.querySelectorAll('[data-rsedit]').forEach((b) => b.addEventListener('click', () => {
    el.querySelectorAll('.rs-pform').forEach((f) => { f.hidden = true; }); el.querySelectorAll('.rs-price').forEach((x) => { x.hidden = false; });
    const f = el.querySelector(`[data-rsform="${CSS.escape(b.dataset.rsedit)}"]`); b.hidden = true; f.hidden = false; f.uzs.focus(); f.uzs.select();
  }));
  el.querySelectorAll('[data-rscancel]').forEach((b) => b.addEventListener('click', () => { const f = b.closest('form'); f.hidden = true; f.parentElement.querySelector('.rs-price').hidden = false; }));
  const savePrice = async (sid, uzs, stars) => { const r = await act(() => api('/reseller/price', { sid, uzs, stars }), uzs === '' ? 'Avtomatik narx' : 'Narx saqlandi'); if (r) redraw(r); };
  el.querySelectorAll('[data-rsform]').forEach((f) => f.addEventListener('submit', (e) => { e.preventDefault(); e.stopPropagation(); savePrice(f.dataset.rsform, f.uzs.value, f.stars.value); }));
  el.querySelectorAll('[data-rsauto]').forEach((b) => b.addEventListener('click', () => savePrice(b.dataset.rsauto, '', '')));
  const q = $('#rsQ'); q?.addEventListener('input', () => { clearTimeout(q._t); q._t = setTimeout(() => { rsQ = q.value.trim(); redraw(d).then(() => { const n = $('#rsQ'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 250); });
}
// how a reseller product looks in the Mini App: name, texts, category, duration, features, cover image (with a live card preview)
function rsMetaDialog(x, done) {
  if (!x?.productId) return;
  const sh = x.shown || {}; let file = null; let fileUrl = null; let clear = false;
  const curImg = sh.hasCover ? mediaUrl({ id: x.productId, mediaVer: sh.mediaVer }, 'jpg') : '';
  $('#pmcard').innerHTML = `<form id="rsMetaForm" class="rs-meta-f"><div class="card-h" style="margin-bottom:10px"><h3>Mini App'dagi ko'rinishi</h3><button type="button" class="icon-btn sm" data-pm-close>${ic('x')}</button></div>
    <div class="rs-meta-grid"><div class="rs-meta-fields">
      <label class="field"><span>Nomi *</span><input name="name" maxlength="60" value="${esc(sh.name || x.name)}" required></label>
      <label class="field"><span>Qisqa tavsif <em class="muted">(kartada nom ostida)</em></span><input name="tagline" maxlength="160" value="${esc(sh.tagline || '')}"></label>
      <div class="grid2"><label class="field"><span>Kategoriya</span><input name="category" maxlength="30" value="${esc(sh.category || '')}" placeholder="ChatGPT"></label>
        <label class="field"><span>Muddati</span><input name="duration" maxlength="40" value="${esc(sh.duration || '')}" placeholder="1 oy"></label></div>
      <label class="field"><span>Batafsil tavsif</span><textarea name="description" maxlength="1200" style="min-height:110px">${esc(sh.description || '')}</textarea></label>
      <label class="field"><span>Imkoniyatlar <em class="muted">(har qatorda bittadan, 8 tagacha)</em></span><textarea name="features" style="min-height:90px">${esc((sh.features || []).join('\n'))}</textarea></label>
      <div class="field"><span>Rasm (muqova) <em class="muted">JPG / PNG / WEBP</em></span>
        <div class="rs-img-row"><label class="btn sm"><input type="file" id="rsImg" accept="image/jpeg,image/png,image/webp" hidden>${ic('image')}Rasm tanlash</label><button type="button" class="btn sm ghost" id="rsImgDel"${curImg ? '' : ' hidden'}>${ic('trash')}Olib tashlash</button><span class="muted" id="rsImgNm"></span></div>
        <div class="prog hidden" id="rsImgProg"><i></i></div></div>
      <p class="pm-err bad" id="rsMetaErr" hidden></p>
    </div>
    <div class="rs-prev"><span class="muted" style="font-size:12px;font-weight:600">Mijoz shunday ko'radi</span><div class="rs-card" id="rsCard"></div></div></div>
    <div class="dlg-act" style="margin-top:14px;display:flex;justify-content:flex-end;gap:8px"><button type="button" class="btn" data-pm-close>Bekor qilish</button><button class="btn primary" id="rsMetaSave">${ic('check')}Saqlash</button></div></form>`;
  $('#pmodal').hidden = false;
  const f = $('#rsMetaForm');
  const hue = [...String(x.productId)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
  const paint = () => {
    const img = clear ? '' : fileUrl || curImg;
    const name = f.name.value.trim() || x.name; const dur = f.duration.value.trim();
    $('#rsCard').innerHTML = `<div class="rs-cv" style="background:linear-gradient(135deg,hsl(${hue} 82% 70%),hsl(${(hue + 52) % 360} 78% 58%))">${img ? `<img src="${img}" alt="">` : `<b>${esc((name.match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase())}</b>`}<span class="rs-pb">${fmt(x.price?.uzs || 0)} so'm</span></div>
      <div class="rs-cb"><b>${esc(name)}</b>${f.tagline.value.trim() ? `<small>${esc(f.tagline.value.trim())}</small>` : ''}${dur ? `<i>${ic('clock')}${esc(dur)}</i>` : ''}</div>`;
  };
  f.addEventListener('input', paint);
  $('#rsImg').addEventListener('change', (e) => { const fl = e.target.files[0]; if (!fl) return; if (fileUrl) URL.revokeObjectURL(fileUrl); file = fl; fileUrl = URL.createObjectURL(fl); clear = false; $('#rsImgNm').textContent = fl.name; $('#rsImgDel').hidden = false; paint(); });
  $('#rsImgDel').addEventListener('click', () => { file = null; if (fileUrl) URL.revokeObjectURL(fileUrl); fileUrl = null; clear = true; $('#rsImg').value = ''; $('#rsImgNm').textContent = ''; $('#rsImgDel').hidden = true; paint(); });
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); e.stopPropagation();
    const err = $('#rsMetaErr'); err.hidden = true; const btn = $('#rsMetaSave'); btn.disabled = true;
    try {
      let poster_key;
      if (file) { const pg = $('#rsImgProg'); pg.classList.remove('hidden'); poster_key = await uploadFile('poster', file, (r) => { pg.querySelector('i').style.width = Math.round(r * 100) + '%'; }); pg.classList.add('hidden'); }
      const r = await api('/reseller/meta', { sid: x.sid, name: f.name.value, tagline: f.tagline.value, category: f.category.value, duration: f.duration.value, description: f.description.value,
        features: f.features.value.split('\n'), ...(poster_key ? { poster_key } : {}), ...(clear && !poster_key ? { clear_poster: true } : {}) });
      if (fileUrl) URL.revokeObjectURL(fileUrl);
      $('#pmodal').hidden = true; toast('Saqlandi - Mini App yangilandi'); done(r);
    } catch (e2) { if (e2.message !== 'Sessiya tugadi') { err.textContent = e2.message; err.hidden = false; } btn.disabled = false; }
  });
  paint(); f.name.focus();
}

// ---------- product texts in 3 languages: auto-translated, editable per language ----------
const I18N_L = { uz: "O'zbekcha", en: 'English', ru: 'Русский' };
const I18N_PROV = { google: 'Google Cloud', azure: 'Microsoft Azure', gtx: 'Google (kalitsiz)', mymemory: 'MyMemory' };
// translator problems in plain words + what fixes them for good
function i18nIssue(st) {
  if (!st.error) return '';
  const until = Object.values(st.quotaUntil || {}).filter(Boolean);
  const when = until.length ? new Date(Math.min(...until)).toLocaleString('uz-UZ', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '';
  const fix = st.keySet ? '' : `<br>Doimiy va cheklovsiz ishlashi uchun Render → Environment'ga qo'shing: <b>AZURE_TRANSLATOR_KEY</b> (+ <b>AZURE_TRANSLATOR_REGION</b>; oyiga 2 mln belgi bepul) yoki <b>GOOGLE_TRANSLATE_KEY</b> (oyiga 500 ming belgi bepul).${st.email ? '' : ` Tezkor yechim: <b>MYMEMORY_EMAIL</b> = o'zingizning emailingiz - bepul limit 10 baravar oshadi.`}`;
  const head = st.quota ? `Bepul tarjima limiti tugadi${when ? ` - ${esc(when)} dan keyin avtomatik davom etadi` : ''}. Shu vaqtgacha mijozlar asl matnni ko'radi.` : `Tarjimon xatosi: ${esc(st.error)}`;
  return `<p class="${st.quota ? 'warn' : 'bad'}" style="font-size:12.5px;margin:8px 0 0;line-height:1.5;padding:9px 11px;border-radius:10px;background:var(${st.quota ? '--warn-bg' : '--bad-bg'})">${head}${fix}</p>`;
}
async function i18nDialog(id) {
  let d = await api(`/products/${encodeURIComponent(id)}/i18n`);
  let cur = 'uz';
  const tagOf = (l) => {
    const r = d.langs[l];
    if (d.from === l && (!r || (r.fresh && !r.manual))) return '<span class="tag info">Asl matn</span>';
    if (!r) return '<span class="tag">Kutilmoqda</span>';
    if (!r.fresh) return `<span class="tag warn" title="Asl matn o'zgargan - yangi tarjima navbatda">Eskirgan</span>`;
    return r.manual ? '<span class="tag ok">Qo\'lda ✓</span>' : '<span class="tag ok">Avtomatik ✓</span>';
  };
  const draw = () => {
    const r = d.langs[cur] || (d.from === cur ? d.source : null) || { tagline: '', description: '', features: [] };
    const st = d.status || {};
    $('#pmcard').innerHTML = `<form id="i18nForm"><div class="card-h" style="margin-bottom:10px"><h3>🌐 Tarjimalar</h3><button type="button" class="icon-btn sm" data-pm-close>${ic('x')}</button></div>
      <p class="muted" style="margin:0 0 12px;font-size:13px">Tavsifni bitta tilda yozasiz - u avtomatik o'zbek, ingliz va rus tillariga tarjima qilinadi. Asl matn o'zgarsa, tarjimalar ham yangilanadi. Mijoz botda qaysi tilni tanlasa, shu tilda ko'radi. Kerak bo'lsa, tarjimani qo'lda tuzating.</p>
      <div class="seg" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">${Object.keys(I18N_L).map((l) => `<button type="button" class="btn sm${l === cur ? ' primary' : ''}" data-i18l="${l}">${I18N_L[l]} ${tagOf(l)}</button>`).join('')}</div>
      <label class="field"><span>Qisqa tavsif</span><input name="tagline" maxlength="160" value="${esc(r.tagline || '')}"></label>
      <label class="field"><span>Batafsil tavsif</span><textarea name="description" maxlength="1200" style="min-height:130px">${esc(r.description || '')}</textarea></label>
      <label class="field"><span>Imkoniyatlar <em class="muted">(har qatorda bittadan)</em></span><textarea name="features" style="min-height:90px">${esc((r.features || []).join('\n'))}</textarea></label>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:12px;margin:6px 0 0" class="muted">
        <span>Asl til: <select id="i18nFrom" style="width:auto;padding:4px 8px;font-size:12px" title="Noto'g'ri aniqlangan bo'lsa, tanlang va «Qaytadan tarjima qilish»ni bosing"><option value="">Avtomatik aniqlash</option>${Object.keys(I18N_L).map((l) => `<option value="${l}"${l === d.from ? ' selected' : ''}>${I18N_L[l]}</option>`).join('')}</select></span>
        ${st.provider ? `<span>Tarjimon: <b>${esc(I18N_PROV[st.provider] || st.provider)}</b></span>` : ''}</div>
      ${i18nIssue(st)}
      <p class="pm-err bad" id="i18nErr" hidden></p>
      <div class="dlg-act" style="margin-top:14px;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><button type="button" class="btn" id="i18nRedo" title="Qo'lda tuzatishlar o'chadi">↻ Qaytadan tarjima qilish</button>
        <div style="display:flex;gap:8px"><button type="button" class="btn" data-pm-close>Yopish</button><button class="btn primary" id="i18nSave">${ic('check')}${I18N_L[cur]} saqlash</button></div></div></form>`;
    $('#pmodal').hidden = false;
    const f = $('#i18nForm'), err = $('#i18nErr');
    const fail = (e) => { if (e.message !== 'Sessiya tugadi') { err.textContent = e.message; err.hidden = false; } };
    f.querySelectorAll('[data-i18l]').forEach((b) => b.addEventListener('click', () => { cur = b.dataset.i18l; draw(); }));
    $('#i18nRedo').addEventListener('click', async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Tarjima qilinmoqda…'; err.hidden = true;
      try { d = await api(`/products/${encodeURIComponent(id)}/i18n/redo`, { from: $('#i18nFrom').value || null }); toast('Qayta tarjima qilindi'); draw(); } catch (e2) { fail(e2); b.disabled = false; b.textContent = '↻ Qaytadan tarjima qilish'; }
    });
    f.addEventListener('submit', async (e) => {
      e.preventDefault(); e.stopPropagation(); err.hidden = true; const b = $('#i18nSave'); b.disabled = true;
      try {
        d = await api(`/products/${encodeURIComponent(id)}/i18n`, { lang: cur, tagline: f.tagline.value, description: f.description.value, features: f.features.value.split('\n') });
        toast(`${I18N_L[cur]} tarjima saqlandi`); draw();
      } catch (e2) { fail(e2); b.disabled = false; }
    });
  };
  draw();
}
// sidebar pages split out of Sozlamalar
async function clickPage(el) {
  const s = await api('/settings');
  el.innerHTML = clickCard(s.click).replace('style="margin-top:18px"', '');
}
async function referral(el) {
  const rd = await api('/referral');
  el.innerHTML = '<div class="card rf" id="rfCard"></div>';
  referralCard($('#rfCard'), rd);
}

// ---------- text -> voice (Fish Audio): switch, model, prices, voices, statistics ----------
const ttsSt = { days: 7, text: 'Salom! Bu ovoz namunasi.', speed: 1 };
const TT_GENDER = { male: '♂ Erkak', female: '♀ Ayol', child: '🧒 Bola' };
// the gender a library voice's tags say (the same rule as the server's genderFromTags)
const ttGenderOf = (tags = [], text = '') => { const s = ` ${[...tags, text].join(' ').toLowerCase()} `; if (/\b(child|kid|kids|children)\b/.test(s)) return 'child'; const f = /\b(female|woman|women|girl|lady|feminine)\b/.test(s); const m = /\b(male|man|men|boy|guy|masculine)\b/.test(s); return f && !m ? 'female' : m && !f ? 'male' : ''; };
const TT_LANG = { uz: "O'zbekcha", en: 'English', ru: 'Русский' };
const TT_MODEL = {
  auto: ['Avtomatik (tavsiya)', "s3-pro ishlatiladi (eng sifatli, $15 / 1 mln bayt). Fish Audio hisobida kredit tugasa - o'zi bepul s3-pro-free ga o'tadi, mijoz kutib qolmaydi."],
  's3-pro': ['Faqat s3-pro', "Pullik, eng sifatli: $15 / 1 mln bayt. Kredit tugasa ovoz yaratilmaydi va mijozning puli avtomatik qaytariladi."],
  's3-pro-free': ['Faqat s3-pro-free', "Bepul ($0), Fish Audio'ning adolatli foydalanish (fair use) chegarasi bilan. Sinov va kichik hajm uchun."],
  's2.1-pro': ['S2.1 Pro', "Oldingi avlod, pullik. S3 ovozingizga mos kelmasa sinab ko'ring."],
  's2.1-pro-free': ['S2.1 Pro (bepul)', "Oldingi avlod, bepul (fair use chegarasi bilan)."],
  's2-pro': ['S2 Pro', "Oldingi avlod, pullik: $15 / 1 mln bayt."],
  'drama-3': ['Drama 3', "Hissiyotli, o'yinli (drama) o'qish uchun maxsus model."],
  s1: ['S1 (eski)', "Eski model, 2026-yil 31-dekabrda o'chiriladi - tavsiya etilmaydi."],
};
// the model as Render's FISH_MODEL sets it (locked here) or as chosen in this form
const ttModelLock = (c) => (c.modelEnv ? `<p class="tt-hint" style="color:var(--warn)">🔒 Model Render → Environment → <b>FISH_MODEL</b> = <code>${esc(c.modelEnv)}</code> orqali tanlangan. O'zgartirish uchun Render'da qiymatni o'zgartiring (yoki o'chirib, shu yerdan tanlang).</p>` : '')
  + (c.modelEnvBad ? `<p class="tt-hint" style="color:var(--bad)">⚠️ Render'dagi <b>FISH_MODEL</b> = <code>${esc(c.modelEnvBad)}</code> noto'g'ri, e'tiborsiz qoldirildi. To'g'ri qiymatlar: ${Object.keys(TT_MODEL).map((k) => `<code>${esc(k)}</code>`).join(', ')}.</p>` : '');
const TT_SRC = { bot: ['Bot', 'info'], app: ['Mini App', 'acc'], admin: ['Admin', ''], mcp: ['MCP · AI', 'warn'] };
// generation time: "38 s" / "2 daq 14 s"; green under 30 s, amber under 2 min, red above; still running = seconds so far
// ---------- ⚡ Tezlik: how long voices take, where the time goes, and every Fish key's state ----------
const ttS1 = (v) => (v === null || v === undefined ? '—' : v < 60 ? `${Number(v).toFixed(v < 10 ? 1 : 0)} s` : ttSecs(v));
function ttSpeedCard(d) {
  const sp = d.speed; if (!sp || !d.keySet) return '';
  const r = sp.report; const lv = sp.live;
  const tone = (v) => (v === null ? '' : v < 30 ? 'ok' : v < 120 ? 'warn' : 'bad');
  const tile = (v, label, title, cls = tone(v)) => `<div class="${cls}" title="${esc(title)}"><b class="tnum">${v === null ? '—' : typeof v === 'number' ? ttS1(v) : v}</b><span>${label}</span></div>`;
  const by = [['s', '≤ 300 belgi'], ['m', '301 – 1 000'], ['l', '1 000+']].map(([k, l]) => `<span class="tt-sp-by"><b>${l}</b>${r.by[k].n ? `${ttS1(r.by[k].avg)} <small class="muted">· ${fmt(r.by[k].n)} ta</small>` : '<small class="muted">yo\'q</small>'}</span>`).join('');
  // what the numbers say, in plain words (the biggest cause first)
  const tips = [];
  if (r.n429 > 0) tips.push(`Fish ${fmt(r.n429)} marta «bir vaqtda juda ko'p» dedi: akkauntlar limiti to'lgan. Yana alohida Fish akkaunti kaliti qo'shing (FISH_API_KEY_${lv.keys.length + 1}).`);
  if (r.wait !== null && r.wait >= 5) tips.push(`So'rovlar o'rtacha ${ttS1(r.wait)} navbatda kutdi: slotlar yetmayapti - akkaunt qo'shing yoki Fish tarifini oshiring.`);
  if (r.by.s.n && r.by.s.avg !== null && r.by.s.avg >= 20) tips.push(`Qisqa matn ham ${ttS1(r.by.s.avg)} oladi: bu Fish bepul modelining har so'rovdagi kutishi. Faqat pullik s3-pro model kamaytiradi.`);
  if (lv.keys.some((k) => k.off)) tips.push("Ba'zi kalit xato bergani uchun 30 daqiqaga to'xtatilgan (jadvalda qizil) - kalit yoki akkaunt balansini tekshiring.");
  if (!tips.length && r.n) tips.push("Hammasi joyida: navbat yo'q, limit to'lmagan.");
  const keyRow = (k) => {
    const st = k.off ? `<span class="tag bad" title="${esc(k.lastErr || '')}">to'xtatilgan · ${esc(new Date(k.off * 1000).toLocaleTimeString('uz-UZ', { hour: '2-digit', minute: '2-digit', hour12: false }))} gacha</span>`
      : k.squeezed ? '<span class="tag warn" title="Fish «juda ko\'p» dedi - 30 soniya kamroq yuboriladi">sekinlatilgan</span>'
      : k.running ? `<span class="tag acc">ishlayapti · ${k.running}</span>` : '<span class="tag ok">tayyor</span>';
    return `<tr><td><code>${esc(k.name)}</code></td><td>${k.accountKnown ? `Akkaunt ${k.account}` : '<span class="muted" title="Fish hali javob bermadi">aniqlanmoqda</span>'}</td>
      <td class="num tnum">${k.teamRunning} / ${k.cap}</td><td class="num tnum">${fmt(k.reqs)}</td><td class="num tnum">${k.avgMs === null ? '—' : ttS1(k.avgMs / 1000)}</td>
      <td class="num tnum ${k.n429 ? 'warn' : ''}">${fmt(k.n429)}</td><td class="num tnum ${k.fails ? 'bad' : ''}" title="${esc(k.lastErr || '')}">${fmt(k.fails)}</td><td>${st}${k.voicesOff ? ` <span class="muted" title="Bu akkaunt ba'zi shaxsiy ovozlardan foydalana olmaydi - ular asosiy kalitga boradi">${k.voicesOff} ovoz</span>` : ''}</td></tr>`;
  };
  return `<div class="card tt-speed" style="margin-top:16px"><div class="card-h"><h3>⚡ Tezlik</h3><span class="muted" style="font-size:12px">${r.days === 1 ? '24 soat' : `${r.days} kun`} · ${fmt(r.n)} ta ovoz${r.failed ? ` · ${fmt(r.failed)} xato` : ''}</span></div>
    <div class="ck-stats tt-stats">
      ${tile(r.avg, "o'rtacha", "So'rovdan fayl tayyor bo'lguncha (Telegram'ga yuborish kirmaydi)")}
      ${tile(r.p50, 'yarmi shundan tez', 'Mediana: ovozlarning yarmi shundan tezroq tayyor bo\'ldi')}
      ${tile(r.p90, '90% shundan tez', 'Eng sekin 10% dan tashqari hammasi shundan tez')}
      ${tile(r.wait, 'navbatda kutish', "Bo'sh Fish sloti kutilgan o'rtacha vaqt (0 ga yaqin bo'lishi kerak)", r.wait === null ? '' : r.wait < 2 ? 'ok' : r.wait < 10 ? 'warn' : 'bad')}
      ${tile(r.n429 === null ? null : fmt(r.n429), '«juda ko\'p» (429)', "Fish akkaunt limiti to'lgani uchun qaytargan so'rovlar (kutib qayta yuborilgan)", r.n429 ? 'warn' : 'ok')}
    </div>
    <div class="tt-sp-row">${by}</div>
    <div class="dm-note" style="margin:10px 0">${ic('spark')}<span>${tips.map(esc).join('<br>')}</span></div>
    <div class="tt-sp-live"><b>Hozir</b><span>${fmt(lv.running)} ta so'rov ishlayapti · ${fmt(lv.queued)} ta navbatda · ${lv.accounts ? `${lv.accounts} ta akkaunt` : 'akkauntlar aniqlanmoqda'} · ${fmt(lv.slots)} parallel · ${esc(lv.latency)}</span></div>
    <div class="tbl"><div class="tbl-scroll"><table><thead><tr><th>Kalit</th><th>Akkaunt</th><th class="num" title="Akkauntda hozir ishlayotgan / limit">Band</th><th class="num">So'rovlar</th><th class="num" title="Bitta Fish so'rovining o'rtacha vaqti">O'rtacha</th><th class="num">429</th><th class="num">Xato</th><th>Holat</th></tr></thead>
      <tbody>${lv.keys.map(keyRow).join('')}</tbody></table></div></div>
    <p class="muted" style="font-size:12px;margin:8px 0 0">Kalitlar jadvali server oxirgi marta ishga tushgandan beri (${esc(dt(lv.since))}) hisoblanadi. Yangi kalit: Render → Environment → FISH_API_KEY_${lv.keys.length + 1} = boshqa Fish akkauntining kaliti.</p></div>`;
}
const ttSecs = (n) => { n = Math.max(0, Math.round(Number(n) || 0)); return n < 60 ? `${n} s` : `${Math.floor(n / 60)} daq${n % 60 ? ` ${n % 60} s` : ''}`; };
const ttTook = (r) => {
  if (r.took === null || r.took === undefined) return '<span class="dim">—</span>';
  const n = Number(r.took); const tone = r.status === 'pending' ? 'warn' : n < 30 ? 'ok' : n < 120 ? 'warn' : 'bad';
  const audio = Number(r.duration) ? `Ovoz uzunligi: ${ttSecs(r.duration)}` : '';
  return `<span class="${tone}" title="${esc(r.status === 'pending' ? 'Hali tugamagan - hozirgacha o\'tgan vaqt' : `Generatsiya ${ttSecs(n)} davom etdi${audio ? ` · ${audio}` : ''}`)}">${r.status === 'pending' ? '⏳ ' : ''}${ttSecs(n)}</span>`;
};
const ttFirst = (s) => (clean(s).match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase();
const ttHue = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
// an uploaded logo lives on this server: shown by its path, so a PUBLIC_URL that points elsewhere cannot hide it here either
const ttCoverSrc = (u) => String(u || '').replace(/^https?:\/\/[^/]+(?=\/tts-cover\/)/i, '');
const ttCover = (v) => `<span class="tt-cv" style="background:linear-gradient(135deg,hsl(${ttHue(v.id)} 62% 52%),hsl(${(ttHue(v.id) + 50) % 360} 70% 38%))">${v.cover ? `<img src="${esc(ttCoverSrc(v.cover))}" alt="" loading="lazy">` : ''}<b>${esc(ttFirst(v.name || v.title))}</b></span>`;
// one player for the page: a new sample stops the previous one; leaving the page or closing the dialog stops it
const ttPlay = { a: null, url: null, btn: null };
function ttStop() {
  if (ttPlay.a) { ttPlay.a.onended = ttPlay.a.onerror = null; ttPlay.a.pause(); }
  if (ttPlay.url) URL.revokeObjectURL(ttPlay.url);
  ttPlay.btn?.classList.remove('playing');
  ttPlay.a = ttPlay.url = ttPlay.btn = null;
}
function ttStart(src, btn, blobUrl = null) {
  ttStop();
  const a = new Audio(src);
  Object.assign(ttPlay, { a, url: blobUrl, btn });
  btn?.classList.add('playing');
  a.onended = () => { if (ttPlay.a === a) ttStop(); };
  a.onerror = () => { if (ttPlay.a === a) { ttStop(); toast('Ovozni ijro etib bo\'lmadi', true); } };
  a.play().catch(() => { if (ttPlay.a === a) ttStop(); });
}
// 🔊: Fish Audio reads the test text in this voice (not billed to anybody); the answer is MP3 bytes, not JSON
async function ttTest(voice, btn) {
  if (btn.classList.contains('playing')) return ttStop();
  if (btn.classList.contains('busy')) return;
  btn.classList.add('busy'); btn.disabled = true;
  try {
    const r = await fetch(`${BASE}/api/tts/test`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-admin': '1' }, body: JSON.stringify({ voice, text: ttsSt.text, speed: ttsSt.speed }) });
    if (r.status === 401) { showLogin(); return; }
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || `Xato ${r.status}`); }
    const u = URL.createObjectURL(await r.blob());
    ttStart(u, btn, u);
  } catch (e) { toast(e.message, true); } finally { btn.classList.remove('busy'); btn.disabled = false; }
}
const ttPlayBtn = (sample) => (sample ? `<button type="button" class="icon-btn sm tt-play" data-ttsample="${esc(sample)}" title="Namunani tinglash">${ic('play')}${ic('stop', 'st')}</button>` : '');
const ttTestBtn = (id) => `<button type="button" class="icon-btn sm tt-play" data-tttest="${esc(id)}" title="Sinov matnini shu ovozda tinglash">${ic('volume')}${ic('stop', 'st')}</button>`;
// what the numbers mean for a customer, live while typing
function ttCalc(f) {
  const free = Math.max(0, Number(f.free_daily.value) || 0), price = Math.max(0, Number(f.price.value) || 0), max = Math.max(0, Number(f.max.value) || 0);
  const n = Math.min(1000, max || 1000), paid = Math.max(0, n - free);
  return `${ic('spark')}<span>Misol: mijoz bugun ${fmt(n)} belgili matn yuboradi → ${fmt(Math.min(n, free))} belgi bepul${paid ? `, ${fmt(paid)} belgi uchun <b>${fmt(Math.ceil((paid * price) / 1000))} so'm</b>` : ' - <b>to\'lov yo\'q</b>'}. Fish Audio tannarxi shu ${fmt(paid)} belgiga ≈ $${((paid * 15) / 1e6).toFixed(3)} (lotin) / $${((paid * 30) / 1e6).toFixed(3)} (kirill).</span>`;
}
async function ttsPage(el, data) {
  const d = data || await api(`/tts?days=${ttsSt.days}`);
  const c = d.config, s = d.stats, vs = c.voices;
  const why = [!d.keySet && "FISH_API_KEY yo'q", !c.on && "o'chirilgan", !vs.length && "ovoz qo'shilmagan"].filter(Boolean);
  const dot = $('#ttsDot'); if (dot) { dot.hidden = !(c.on && !d.enabled); dot.title = 'Ovoz yoqilgan, lekin ishlamayapti'; }
  el.innerHTML = `<div class="card tt-top">
      <div class="card-h"><h3>${ic('mic')}Matndan ovoz · Fish Audio</h3>
        <div class="tt-hr">${d.enabled ? '<span class="tag ok">Mijozlarga ochiq</span>' : `<span class="tag warn">Mijozlarga yopiq: ${esc(why.join(', '))}</span>`}
          ${c.keys > 1 ? `<span class="tag acc" title="Uzun matn bo'laklari kalitlar orasida taqsimlanadi (FISH_API_KEY, FISH_API_KEY_2 ...)">🔑 ${c.keys} ta kalit${c.accounts ? ` · ${c.accounts} ta akkaunt` : ''}</span>` : ''}
          ${d.keySet ? `<span class="tag" title="Fish Audio bir vaqtda shuncha so'rovni bajaradi. Cheklov kalitga emas, AKKAUNTGA bog'liq: bitta akkauntning hamma kalitlari bitta 5 talik limitni bo'lishadi. Tezroq bo'lishi uchun kalitlar alohida akkauntlardan bo'lsin (yoki Fish tarifini oshiring).">⚡ ${c.slots} parallel</span>` : ''}
          <label class="switch"><input type="checkbox" id="ttOn"${c.on ? ' checked' : ''}${d.keySet || c.on ? '' : ' disabled'}><i></i>${c.on ? 'Yoqilgan' : "O'chiq"}</label></div></div>
      ${d.keySet ? '' : `<div class="dm-note warn tt-key">${ic('alert')}<span><b>FISH_API_KEY sozlanmagan.</b> Render → Environment → <code>FISH_API_KEY</code> = fish.audio API kaliti (fish.audio → API Keys). Saqlang - server qayta ishga tushadi, keyin shu yerda yoqing.</span></div>`}
      ${d.keySet && !vs.length ? `<div class="dm-note warn tt-key">${ic('alert')}<span>Kamida bitta ovoz qo'shing - ovozsiz mijozlarga funksiya ko'rinmaydi.</span></div>` : ''}
      <p class="muted tt-how">Mijoz botga yoki Mini App'ga matn yozadi → server Fish Audio orqali ovoz yaratadi → ovozli xabar bo'lib mijozga keladi. Har kuni bir qism belgilar bepul, qolgani so'm balansidan yechiladi; ovoz yaratilmasa pul avtomatik qaytadi. Adminlar bepul foydalanadi.</p>
      <div class="tt-sh"><b>Statistika</b><div class="seg" id="ttDays">${[[1, '24 soat'], [7, '7 kun'], [30, '30 kun']].map(([v, l]) => `<button type="button" data-ttdays="${v}" class="${s.days === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="ck-stats tt-stats">
        <div><b class="tnum">${fmt(s.ok)}</b><span>ovoz yaratildi</span></div>
        <div><b class="tnum">${fmt(s.chars)}</b><span>belgi · ≈ $${((s.bytes * 15) / 1e6).toFixed(2)} Fish</span></div>
        <div><b class="tnum">${fmt(s.revenue)}</b><span>so'm tushum</span></div>
        <div><b class="tnum">${fmt(s.users)}</b><span>mijoz</span></div>
        <div class="${s.failed ? 'bad' : ''}"><b class="tnum">${fmt(s.failed)}</b><span>xato (pul qaytgan)</span></div>
      </div>
    </div>
    ${ttSpeedCard(d)}
    <div class="two tt-two">
    <form class="card" id="ttForm" novalidate><div class="card-h"><h3>Model va narxlar</h3><span class="muted" style="font-size:12px">Fish: s3-pro $15 / 1 mln bayt</span></div>
      <label class="field" style="margin-top:0"><span>Fish Audio modeli</span><select name="model"${c.modelEnv ? ' disabled' : ''}>${Object.entries(TT_MODEL).map(([k, [l]]) => `<option value="${k}"${c.model === k ? ' selected' : ''}>${esc(l)} - ${k}</option>`).join('')}</select></label>
      <p class="tt-hint" id="ttModelHint">${esc(TT_MODEL[c.model]?.[1] || '')}</p>${ttModelLock(c)}
      <label class="field"><span>Tezlik / sifat</span><select name="latency">${[['balanced', 'Tezroq (balanced) - Fish standarti'], ['normal', 'Eng yuqori sifat (normal) - sekinroq']].map(([k, l]) => `<option value="${k}"${c.latency === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      ${c.keys > 1 && c.accounts === 1 ? `<div class="dm-note warn" style="margin-top:8px">${ic('alert')}<span><b>${c.keys} ta kalitning hammasi bitta Fish akkauntida.</b> Fish cheklovi akkauntga bog'liq, shuning uchun ular birga ham ${c.slots} ta so'rovdan ko'p bajarmaydi. Tezlik uchun kalitlarni boshqa-boshqa Fish akkauntlarida oching.</span></div>` : ''}
      <div class="tt-grid">
        <label class="field"><span>Kunlik bepul belgilar <em class="muted">(har mijozga, 0 = yo'q)</em></span><input name="free_daily" inputmode="numeric" value="${esc(c.freeDaily)}"></label>
        <label class="field"><span>Narx: 1 000 belgi uchun, so'm</span><input name="price" inputmode="numeric" value="${esc(c.price)}"><small class="muted">Fish tannarxi / 1 000 belgi: ~$0.015 lotin · ~$0.03 kirill</small></label>
        <label class="field"><span>Bir so'rovda ko'pi bilan <em class="muted">(belgi, cheklanmagan)</em></span><input name="max" inputmode="numeric" value="${esc(c.max)}"><small class="muted">Botda bitta xabar Telegram qoidasi bilan 4 096 belgigacha. Mini App'da cheklov yo'q, lekin Telegram ~50 MB dan katta faylni (MP3 ≈ 30 000 belgi) chatga qabul qilmaydi - u holda fayl faqat Mini App'da qoladi.</small></label>
      </div>
      <div class="dm-note tt-calc" id="ttCalc"></div>
      <p class="pm-err bad" id="ttErr" hidden></p>
      <div class="row-act" style="margin-top:12px"><button class="btn primary">${ic('check')}Saqlash</button></div>
    </form>
    <div class="card"><div class="card-h"><h3>Ovozlar <span class="muted tnum">${vs.length} / ${d.maxVoices || 200}</span></h3><div style="display:flex;gap:6px">${vs.some((v) => !v.gender) && d.keySet ? `<button type="button" class="btn sm ghost" id="ttGenders" title="Jinsi ko'rsatilmagan ovozlar uchun kutubxona teglaridan (male / female) aniqlaydi">♀♂ Jinsini to'ldirish</button>` : ''}<button type="button" class="btn primary sm" id="ttAdd"${d.keySet ? '' : ' disabled title="Avval FISH_API_KEY"'}>${ic('plus')}Ovoz qo'shish</button></div></div>
      <div class="tt-testbar"><label class="field"><span>Sinov matni <em class="muted">(${ic('volume')} shu matnni o'qiydi)</em></span><input id="ttText" maxlength="300" value="${esc(ttsSt.text)}"></label>
        <label class="field"><span>Tezlik</span><select id="ttSpeed">${(d.speeds || [1]).map((x) => `<option value="${x}"${x === ttsSt.speed ? ' selected' : ''}>${x}×</option>`).join('')}</select></label></div>
      <div class="tt-voices" id="ttVoices">${vs.length ? vs.map((v, i) => `<div class="tt-v${v.default ? ' def' : ''}">
          <button type="button" class="tt-cvb${v.cover ? '' : ' need'}" data-vcover="${i}" title="${v.cover ? 'Logoni almashtirish / o\'chirish' : "Logo yo'q - yuklash"}">${ttCover(v)}<i aria-hidden="true">🖼</i></button>
          <div class="tt-vm"><input class="tt-name" data-vname="${i}" maxlength="40" value="${esc(v.name)}" aria-label="Nomi"><input class="tt-desc" data-vdesc="${i}" maxlength="80" value="${esc(v.desc || '')}" placeholder="Tavsif (AI uchun): masalan, tinch hikoyachi" aria-label="Tavsif"><code class="tt-id" data-copy="${esc(v.id)}" title="Nusxalash">${esc(v.id)}</code></div>
          <div class="tt-vx"><select class="tt-lang tt-gen" data-vgender="${i}" aria-label="Jinsi" title="Mijozlarga ♀/♂ belgisi, AI ilovalarga (MCP) jinsi"><option value="">Jinsi —</option>${Object.entries(TT_GENDER).map(([k, l]) => `<option value="${k}"${v.gender === k ? ' selected' : ''}>${l}</option>`).join('')}</select><select class="tt-lang" data-vlang="${i}" aria-label="Til"><option value="">Til —</option>${Object.entries(TT_LANG).map(([k, l]) => `<option value="${k}"${v.lang === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
          <label class="tt-def" title="Ovoz tanlamagan mijozlarga shu ovoz"><input type="radio" name="ttDef" data-vdef="${i}"${v.default ? ' checked' : ''}><span>Asosiy</span></label>
          <div class="tt-va">${ttPlayBtn(v.sample)}${ttTestBtn(v.id)}<button type="button" class="icon-btn sm tt-smp${v.sample ? '' : ' need'}" data-vsample="${i}" title="${v.sample ? 'Namunani almashtirish' : "Namuna yo'q - qo'shish"}">${ic('mic')}</button>
            <button type="button" class="icon-btn sm" data-vmove="${i}:-1" title="Yuqoriga"${i ? '' : ' disabled'}>${ic('up')}</button><button type="button" class="icon-btn sm" data-vmove="${i}:1" title="Pastga"${i < vs.length - 1 ? '' : ' disabled'}>${ic('down')}</button>
            <button type="button" class="icon-btn sm tt-del" data-vdel="${i}" title="Olib tashlash">${ic('trash')}</button></div></div></div>`).join('')
      : emptyState("Hali ovoz yo'q", "\"Ovoz qo'shish\" → o'zingizning ovozlaringiz yoki Fish Audio kutubxonasidan tanlang")}</div>
      <p class="muted" style="font-size:12px;margin:10px 0 0">Tartib = mijozga ko'rinish tartibi. Nomi va tili mijozga ko'rinadi.</p>
    </div></div>
    <div class="card" style="margin-top:16px"><div class="card-h"><h3>So'nggi ovozlar</h3><span class="muted" style="font-size:12px">oxirgi 25 ta</span></div>
      ${s.recent.length ? `<div class="tbl"><div class="tbl-scroll"><table class="tt-tbl"><thead><tr><th>Mijoz</th><th>Matn</th><th class="num">Belgi</th><th class="num">Narx</th><th>Ovoz</th><th>Holat</th><th class="num">Davomiylik</th><th>Vaqt</th></tr></thead><tbody>
        ${s.recent.map((r) => { const src = TT_SRC[r.source] || [r.source || '-', '']; return `<tr><td><a href="#" data-open-user="${Number(r.user_id)}" class="tt-who">${who(r)}</a></td>
          <td class="tt-txt" tabindex="0" title="Bosing - to'liq matn ochilib turadi (skrinshot uchun), yana bosing - yopiladi">${esc(r.text)}</td><td class="num tnum">${fmt(r.chars)}</td>
          <td class="num tnum">${Number(r.cost_uzs) ? `${fmt(r.cost_uzs)} so'm` : '<span class="ok">bepul</span>'}</td>
          <td>${esc(r.voice_name || '-')} <span class="tag ${src[1]}">${esc(src[0])}</span></td>
          <td><button type="button" class="tag-btn" data-ttjob="${Number(r.id)}" title="Batafsil">${r.status === 'ok' ? '<span class="tag ok">tayyor</span>' : r.status === 'failed' ? `<span class="tag bad">xato ${ic('alert')}</span>` : '<span class="tag warn">jarayonda</span>'}</button></td>
          <td class="num tnum">${ttTook(r)}</td>
          <td class="muted" title="${esc(dt(r.created_at))}">${ago(r.created_at)}</td></tr>`; }).join('')}
      </tbody></table></div></div>` : emptyState("Hali ovoz yaratilmagan", "Mijozlar matn yuborganda shu yerda ko'rinadi")}
    </div>`;
  // a click pins the whole text open (hover alone disappears when a screenshot is taken); a second click closes it
  el.querySelectorAll('.tt-txt').forEach((c) => {
    const flip = () => c.classList.toggle('open');
    c.addEventListener('click', () => { if (!getSelection()?.toString()) flip(); });   // selecting text to copy does not close it
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
  });
  el.querySelectorAll('[data-ttjob]').forEach((b) => b.addEventListener('click', () => ttJobDialog(Number(b.dataset.ttjob)).catch((e2) => toast(e2.message, true))));
  const redraw = (x) => ttsPage(el, x);
  const save = async (voices, msg) => { const r = await act(() => api(`/tts/voices?days=${ttsSt.days}`, { voices }), msg); redraw(r || d); return r; };
  const list = () => vs.map((v) => ({ ...v }));
  $('#ttOn').addEventListener('change', async (e) => { const r = await act(() => api(`/tts/settings?days=${ttsSt.days}`, { on: e.target.checked }), e.target.checked ? 'Yoqildi' : "O'chirildi"); if (r) redraw(r); else e.target.checked = !e.target.checked; });
  el.querySelectorAll('[data-ttdays]').forEach((b) => b.addEventListener('click', () => { ttsSt.days = Number(b.dataset.ttdays); ttsPage(el).catch((e2) => toast(e2.message, true)); }));
  const f = $('#ttForm');
  const calc = () => { $('#ttCalc').innerHTML = ttCalc(f); };
  f.addEventListener('input', (e) => { if (e.target.name === 'model') $('#ttModelHint').textContent = TT_MODEL[e.target.value]?.[1] || ''; calc(); });
  f.model.addEventListener('change', () => { $('#ttModelHint').textContent = TT_MODEL[f.model.value]?.[1] || ''; });
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); e.stopPropagation();
    const err = $('#ttErr'); err.hidden = true; $$('.invalid', f).forEach((x) => x.classList.remove('invalid'));
    try { const r = await api(`/tts/settings?days=${ttsSt.days}`, { ...(f.model.disabled ? {} : { model: f.model.value }), latency: f.latency.value, free_daily: f.free_daily.value.trim(), price: f.price.value.trim(), max: f.max.value.trim() }); toast('Saqlandi'); redraw(r); }
    catch (e2) { if (e2.message === 'Sessiya tugadi') return; err.textContent = e2.message; err.hidden = false; if (e2.field && f[e2.field]) { f[e2.field].classList.add('invalid'); f[e2.field].focus(); } }
  });
  calc();
  $('#ttText').addEventListener('input', (e) => { ttsSt.text = e.target.value; });
  $('#ttSpeed').addEventListener('change', (e) => { ttsSt.speed = Number(e.target.value) || 1; });
  $('#ttAdd').addEventListener('click', () => ttAddDialog(d, redraw));
  const box = $('#ttVoices');
  box.addEventListener('change', (e) => {
    const t = e.target; const next = list();
    if (t.dataset.vname !== undefined) { const nm = t.value.trim(); if (!nm) { t.value = vs[t.dataset.vname].name; return toast('Nomi bo\'sh bo\'lmasin', true); } if (nm === vs[t.dataset.vname].name) return; next[t.dataset.vname].name = nm; return void save(next, 'Nomi saqlandi'); }
    if (t.dataset.vlang !== undefined) { next[t.dataset.vlang].lang = t.value; return void save(next, 'Til saqlandi'); }
    if (t.dataset.vgender !== undefined) { next[t.dataset.vgender].gender = t.value; return void save(next, 'Jinsi saqlandi'); }
    if (t.dataset.vdesc !== undefined) { const ds = t.value.replace(/\s+/g, ' ').trim(); if (ds === (vs[t.dataset.vdesc].desc || '')) return; next[t.dataset.vdesc].desc = ds; return void save(next, 'Tavsif saqlandi'); }
    if (t.dataset.vdef !== undefined) { next.forEach((v, i) => { v.default = i === Number(t.dataset.vdef); }); return void save(next, 'Asosiy ovoz tanlandi'); }
  });
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.target.dataset.vname !== undefined || e.target.dataset.vdesc !== undefined)) { e.preventDefault(); e.target.blur(); } });
  $('#ttGenders')?.addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Aniqlanmoqda…';
    const r = await act(() => api(`/tts/voices/genders?days=${ttsSt.days}`, {}));
    if (r) { toast(r.genders.filled ? `${r.genders.filled} ta ovozning jinsi aniqlandi` : "Teglardan aniqlab bo'lmadi - qo'lda tanlang"); redraw(r); } else b.disabled = false;
  });
  box.addEventListener('click', async (e) => {
    const t = e.target; let x;
    if ((x = t.closest('[data-ttsample]'))) return x.classList.contains('playing') ? ttStop() : ttStart(x.dataset.ttsample, x);
    if ((x = t.closest('[data-tttest]'))) return ttTest(x.dataset.tttest, x);
    if ((x = t.closest('[data-vsample]'))) return ttSampleDialog(vs[Number(x.dataset.vsample)], redraw);
    if ((x = t.closest('[data-vcover]'))) return ttCoverDialog(vs[Number(x.dataset.vcover)], redraw);
    if ((x = t.closest('[data-vmove]'))) { const [i, dir] = x.dataset.vmove.split(':').map(Number); const next = list(); const j = i + dir; if (j < 0 || j >= next.length) return; [next[i], next[j]] = [next[j], next[i]]; return void save(next); }
    if ((x = t.closest('[data-vdel]'))) {
      const v = vs[Number(x.dataset.vdel)];
      if (!(await confirmDlg('Ovozni olib tashlash', `"${v.name}" ro'yxatdan olib tashlanadi. Uni tanlagan mijozlarga asosiy ovoz ishlatiladi.`, 'Olib tashlash', true))) return;
      return void save(list().filter((y) => y.id !== v.id), 'Olib tashlandi');
    }
  });
}
// ---------- a voice's sample: made by Fish from a short text (ready texts per language) or an uploaded audio file ----------
// customers hear it before choosing a voice (bot ▶️, Mini App ▶); voices added by ID have none until it is made here
const TT_SAMPLE_TXT = {
  // every way of reading the text names gets its own cue right before it (Fish reads each part in that mood)
  uz: "[happy] Assalomu alaykum! Men sizning yangi ovozingizman. [excited] Har qanday matnni tabiiy va jonli o'qib beraman: [happy] quvnoq, [calm] sokin [whispering] yoki hatto pichirlab. [excited] Qani, o'z matningizni yozib, sinab ko'ring!",
  ru: '[happy] Здравствуйте! Я ваш новый голос. [excited] Прочитаю любой текст живо и естественно: [happy] радостно, [calm] спокойно [whispering] или даже шёпотом. [excited] Напишите свой текст и попробуйте!',
  en: "[happy] Hi there! I'm your new voice. [excited] I can read any text naturally and with feeling: [happy] cheerful, [calm] calm, [whispering] or even in a whisper. [excited] Type your own text and give it a try!",
};
function ttSampleDialog(v, redraw) {
  if (!v) return;
  const txt = TT_SAMPLE_TXT[v.lang] || TT_SAMPLE_TXT.uz;
  $('#pmcard').innerHTML = `<div class="card-h" style="margin-bottom:10px"><h3>🎧 Namuna: ${esc(v.name)}</h3><button type="button" class="icon-btn sm" data-pm-close>${ic('x')}</button></div>
    <p class="muted" style="font-size:13px;margin:0 0 12px">Mijozlar ovozni tanlashdan oldin shu namunani eshitadi (botda ▶️, Mini App'da ▶). ID bilan qo'shilgan ovozlarda namuna bo'lmaydi - shu yerda yarating yoki fayl yuklang.</p>
    ${v.sample ? `<div class="tt-smp-cur">${ttPlayBtn(v.sample)}<span>Hozirgi namuna</span><button type="button" class="btn sm ghost danger" id="smpDel">${ic('trash')}O'chirish</button></div>` : `<div class="tt-smp-cur none">${ic('alert')}<span>Bu ovozda hali namuna yo'q</span></div>`}
    <div class="tt-smp-box"><b>🎙 Matndan yaratish <em class="muted">(Fish Audio shu ovozda o'qiydi)</em></b>
      <textarea id="smpText" maxlength="300" rows="4">${esc(txt)}</textarea>
      <div class="row-act" style="justify-content:space-between;align-items:center"><span class="muted" id="smpCnt" style="font-size:12px"></span>
        <span class="row-act"><button type="button" class="btn sm ghost" id="smpReset" title="Ovoz tiliga mos tayyor matn">Tayyor matn</button><button type="button" class="btn primary sm" id="smpGen">${ic('mic')}Yaratish</button></span></div>
      <small class="muted">Maslahat: 10-20 soniyalik, ovozning xarakterini ko'rsatadigan matn yaxshi. <code>[happy]</code>, <code>[whispering]</code> kabi teglar ham ishlaydi.</small></div>
    <div class="tt-smp-box"><b>📁 Fayl yuklash <em class="muted">(MP3, M4A, OGG yoki WAV · 10 MB gacha)</em></b>
      <label class="btn sm"><input type="file" id="smpFile" accept="audio/mpeg,audio/mp3,audio/mp4,audio/x-m4a,audio/ogg,audio/wav,audio/x-wav,.mp3,.m4a,.ogg,.wav" hidden>${ic('plus')}Faylni tanlash</label>
      <div class="prog hidden" id="smpProg"><i></i></div></div>
    <p class="pm-err bad" id="smpErr" hidden></p>`;
  $('#pmodal').hidden = false;
  const ta = $('#smpText'), err = $('#smpErr');
  const cnt = () => { $('#smpCnt').textContent = `${[...ta.value].length} / 300`; };
  cnt(); ta.addEventListener('input', cnt);
  const fail = (e) => { if (e.message !== 'Sessiya tugadi') { err.textContent = e.message; err.hidden = false; } };
  const done = (d, msg) => { ttStop(); $('#pmodal').hidden = true; toast(msg); redraw(d); };
  $('#smpReset').addEventListener('click', () => { ta.value = txt; cnt(); });
  $('#smpGen').addEventListener('click', async (e) => {
    const b = e.currentTarget; err.hidden = true;
    if (!ta.value.trim()) return fail(new Error('Matn yozing'));
    b.disabled = true; const label = b.innerHTML; b.innerHTML = `${ic('mic')}Yaratilmoqda…`;
    try { done(await api(`/tts/voices/${encodeURIComponent(v.id)}/sample?days=${ttsSt.days}`, { text: ta.value }), 'Namuna yaratildi'); }
    catch (e2) { fail(e2); b.disabled = false; b.innerHTML = label; }
  });
  $('#smpFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return; err.hidden = true;
    if (f.size > 10 * 1048576) { e.target.value = ''; return fail(new Error('Fayl 10 MB gacha bo\'lsin')); }
    const pg = $('#smpProg'); pg.classList.remove('hidden'); const bar = pg.querySelector('i'); bar.style.width = '0';
    try {
      await xhrPut(`${BASE}/api/tts/voices/${encodeURIComponent(v.id)}/sample`, f, (r) => { bar.style.width = Math.round(r * 100) + '%'; }, { 'x-admin': '1' });
      done(await api(`/tts?days=${ttsSt.days}`), 'Namuna yuklandi');
    } catch (e2) { fail(e2); pg.classList.add('hidden'); e.target.value = ''; }
  });
  $('#smpDel')?.addEventListener('click', async () => {
    if (!(await confirmDlg('Namunani o\'chirish', `"${v.name}" ovozining namunasi o'chiriladi.`, "O'chirish", true))) return;
    try { done(await api(`/tts/voices/${encodeURIComponent(v.id)}/sample/clear?days=${ttsSt.days}`, {}), "Namuna o'chirildi"); } catch (e2) { fail(e2); }
  });
}
// ---------- a voice's logo: voices added by ID come without Fish's picture; an uploaded JPG / PNG / WEBP is what customers see ----------
// the server checks the bytes (an SVG / HTML renamed to .png is refused); here only the type + size, so a wrong file fails before the upload
const TT_COVER_MAX = 10 * 1048576;
const ttCoverBad = (f) => (!/^image\/(jpeg|png|webp)$/.test(f.type) ? 'Rasm JPG, PNG yoki WEBP bo\'lsin' : f.size > TT_COVER_MAX ? 'Rasm 10 MB gacha bo\'lsin' : '');
// the logo is shown as a 58 px circle: a big photo (up to 10 MB) is centre-cropped to a square and scaled to 512 px here before the upload,
// so the Mini App loads a few dozen KB instead of megabytes; a picture the browser cannot decode / re-encode is sent as it is
async function ttCoverShrink(file, side = 512) {
  try {
    const bmp = await createImageBitmap(file);
    const s = Math.min(bmp.width, bmp.height); const out = Math.min(side, s);
    if (!s) return file;
    const cv = document.createElement('canvas'); cv.width = cv.height = out;
    const cx = cv.getContext('2d'); cx.imageSmoothingQuality = 'high';
    cx.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, out, out); bmp.close?.();
    const enc = (type, q) => new Promise((r) => cv.toBlob(r, type, q));
    let b = await enc('image/webp', 0.9);
    if (!b || b.type !== 'image/webp') b = await enc('image/png');   // no WEBP encoder (older Safari): PNG keeps transparency
    if (!b || !/^image\/(webp|png)$/.test(b.type)) return file;
    return b.size < file.size || file.size > 1048576 ? new File([b], `logo.${b.type === 'image/webp' ? 'webp' : 'png'}`, { type: b.type }) : file;
  } catch { return file; }
}
const ttCoverPut = async (v, file, onp) => xhrPut(`${BASE}/api/tts/voices/${encodeURIComponent(v.id)}/cover`, await ttCoverShrink(file), onp, { 'x-admin': '1' });
function ttCoverDialog(v, redraw) {
  if (!v) return;
  const own = /\/tts-cover\//.test(v.cover || '');   // only an uploaded logo can be removed here; Fish's picture comes back with the voice
  $('#pmcard').innerHTML = `<div class="card-h" style="margin-bottom:10px"><h3>🖼 Logo: ${esc(v.name)}</h3><button type="button" class="icon-btn sm" data-pm-close>${ic('x')}</button></div>
    <p class="muted" style="font-size:13px;margin:0 0 12px">Mijozlar ovozni shu rasm bilan ko'radi (Mini App kartalari). ID bilan qo'shilgan ovozlarda rasm bo'lmaydi - shu yerda yuklang.</p>
    <div class="tt-smp-cur tt-cv-cur">${ttCover(v)}<span>${v.cover ? (own ? 'Yuklangan logo' : 'Fish Audio rasmi') : "Logo yo'q - nomning birinchi harfi ko'rinadi"}</span>${own ? `<button type="button" class="btn sm ghost danger" id="cvDel">${ic('trash')}O'chirish</button>` : ''}</div>
    <div class="tt-smp-box"><b>📁 Rasm yuklash <em class="muted">(JPG, PNG yoki WEBP · 10 MB gacha · kvadrat rasm yaxshi)</em></b>
      <label class="btn sm"><input type="file" id="cvFile" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" hidden>${ic('plus')}${v.cover ? 'Almashtirish' : 'Rasmni tanlash'}</label>
      <div class="prog hidden" id="cvProg"><i></i></div></div>
    <p class="pm-err bad" id="cvErr" hidden></p>`;
  $('#pmodal').hidden = false;
  const err = $('#cvErr');
  const fail = (e) => { if (e.message !== 'Sessiya tugadi') { err.textContent = e.message; err.hidden = false; } };
  const done = (d, msg) => { $('#pmodal').hidden = true; toast(msg); redraw(d); };
  $('#cvFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return; err.hidden = true;
    const bad = ttCoverBad(f); if (bad) { e.target.value = ''; return fail(new Error(bad)); }
    const pg = $('#cvProg'); pg.classList.remove('hidden'); const bar = pg.querySelector('i'); bar.style.width = '0';
    try { await ttCoverPut(v, f, (r) => { bar.style.width = Math.round(r * 100) + '%'; }); done(await api(`/tts?days=${ttsSt.days}`), 'Logo yuklandi'); }
    catch (e2) { fail(e2); pg.classList.add('hidden'); e.target.value = ''; }
  });
  $('#cvDel')?.addEventListener('click', async () => {
    if (!(await confirmDlg('Logoni o\'chirish', `"${v.name}" ovozining logosi o'chiriladi.`, "O'chirish", true))) return;
    try { done(await api(`/tts/voices/${encodeURIComponent(v.id)}/cover/clear?days=${ttsSt.days}`, {}), "Logo o'chirildi"); } catch (e2) { fail(e2); }
  });
}
// add a voice: own voices (self=1), the Fish Audio library (search + language), or a model ID pasted from fish.audio
function ttAddDialog(d0, onSaved) {
  let cur = d0;
  const st = { tab: cur.config.voices.length ? 'lib' : 'self', q: '', lang: '', page: 1, seq: 0 };
  const has = (id) => cur.config.voices.some((v) => v.id === id);
  const langOf = (ls) => (ls || []).find((l) => TT_LANG[l]) || '';
  $('#pmcard').innerHTML = `<div class="tt-dlg"><div class="card-h" style="margin-bottom:10px"><h3>${ic('mic')}Ovoz qo'shish</h3><button type="button" class="icon-btn sm" data-pm-close>${ic('x')}</button></div>
    <div class="seg tt-tabs"><button type="button" data-tttab="self">Mening ovozlarim</button><button type="button" data-tttab="lib">Kutubxona</button></div>
    <form class="tt-search" id="ttSearch"><label class="gsearch">${ic('search')}<input name="q" placeholder="Ovoz nomi… (masalan: uzbek, narrator)" autocomplete="off"></label>
      <select name="language" aria-label="Til"><option value="">Barcha tillar</option>${Object.entries(TT_LANG).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select><button class="btn">${ic('search')}Qidirish</button></form>
    <div class="tt-res" id="ttRes"></div>
    <div class="tt-pg" id="ttPg"></div>
    <form class="tt-byid" id="ttById"><b>ID bo'yicha qo'shish</b><span class="muted">fish.audio'da ovoz sahifasi manzilidagi ID (masalan …/m/<code>7f92f8afb8ec43bf81429cc1c9199cb1</code>)</span>
      <div class="tt-byid-r"><input name="id" placeholder="Ovoz ID" maxlength="64" autocomplete="off"><input name="name" placeholder="Nomi (mijozga ko'rinadi)" maxlength="40"><select name="lang" aria-label="Til"><option value="">Til —</option>${Object.entries(TT_LANG).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select><button class="btn primary">${ic('plus')}Qo'shish</button></div>
      <label class="tt-logo"><input type="file" name="logo" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" hidden><span class="tt-logo-pv" id="ttLogoPv">🖼</span><span>Logo (rasm) <em class="muted">ixtiyoriy · JPG, PNG yoki WEBP · 10 MB gacha</em></span><button type="button" class="icon-btn sm" id="ttLogoX" title="Rasmni olib tashlash" hidden>${ic('x')}</button></label></form>
    <div class="dlg-act" style="margin-top:12px;display:flex;justify-content:flex-end"><button type="button" class="btn" data-pm-close>Yopish</button></div></div>`;
  $('#pmcard').classList.add('tt-wide');
  $('#pmodal').hidden = false;
  const res = $('#ttRes'), pg = $('#ttPg'), sf = $('#ttSearch');
  const add = async (v, btn) => {
    if (has(v.id)) return toast("Bu ovoz ro'yxatda bor", true);
    const maxV = cur.maxVoices || 200;
    if (cur.config.voices.length >= maxV) return toast(`Ko'pi bilan ${maxV} ta ovoz`, true);
    if (btn) btn.disabled = true;
    const r = await act(() => api(`/tts/voices?days=${ttsSt.days}`, { voices: [...cur.config.voices, v] }), `"${v.name}" qo'shildi`);
    if (!r) { if (btn) btn.disabled = false; return false; }
    cur = r; onSaved(r);
    if (btn) { btn.innerHTML = `${ic('check')}Qo'shilgan`; btn.classList.remove('primary'); }
    return true;
  };
  const card = (m) => `<div class="tt-item">${ttCover(m)}
      <div class="tt-im"><b title="${esc(m.title)}">${esc(m.title || 'Nomsiz')}</b>
        <div class="tt-il">${(m.languages || []).slice(0, 4).map((l) => `<span class="tag${TT_LANG[l] ? ' acc' : ''}">${esc(l)}</span>`).join('')}<span class="muted">♥ ${compact(m.likes)} · ${compact(m.uses)} marta</span></div>
        ${m.description ? `<small class="muted">${esc(m.description)}</small>` : ''}</div>
      <div class="tt-ia">${ttPlayBtn(m.sample)}${has(m.id) ? `<button type="button" class="btn sm" disabled>${ic('check')}Qo'shilgan</button>` : `<button type="button" class="btn sm primary" data-ttpick="${esc(m.id)}">${ic('plus')}Qo'shish</button>`}</div></div>`;
  let items = [];
  const load = async () => {
    const my = ++st.seq;
    $$('[data-tttab]').forEach((b) => b.classList.toggle('on', b.dataset.tttab === st.tab));
    sf.language.hidden = st.tab === 'self';
    res.innerHTML = skeleton(64, 3); pg.innerHTML = '';
    const qs = new URLSearchParams({ q: st.q, page: String(st.page), ...(st.tab === 'self' ? { self: '1' } : { language: st.lang }) });
    let r;
    try { r = await api(`/tts/search?${qs}`); } catch (e) { if (my === st.seq) res.innerHTML = `<div class="dm-note warn">${ic('alert')}<span>${esc(e.message)}</span></div>`; return; }
    if (my !== st.seq) return;
    items = r.items || [];
    res.innerHTML = items.length ? items.map(card).join('') : emptyState(st.tab === 'self' ? "Sizda hali o'z ovozingiz yo'q" : 'Hech narsa topilmadi', st.tab === 'self' ? "fish.audio'da ovozingizni yarating (klon) yoki Kutubxonadan tanlang" : "Boshqa so'z yoki tilni sinab ko'ring");
    const pages = Math.max(1, Math.ceil((r.total || 0) / 20));
    pg.innerHTML = pages > 1 ? `<button type="button" class="btn sm" data-ttpage="-1"${st.page > 1 ? '' : ' disabled'}>‹ Oldingi</button><span class="muted tnum">${st.page} / ${fmt(pages)} · ${fmt(r.total)} ta</span><button type="button" class="btn sm" data-ttpage="1"${st.page < pages ? '' : ' disabled'}>Keyingi ›</button>` : '';
  };
  $('#pmcard').querySelector('.tt-dlg').addEventListener('click', (e) => {
    const t = e.target; let x;
    if ((x = t.closest('[data-tttab]'))) { st.tab = x.dataset.tttab; st.page = 1; return void load(); }
    if ((x = t.closest('[data-ttpage]'))) { st.page = Math.max(1, st.page + Number(x.dataset.ttpage)); return void load(); }
    if ((x = t.closest('[data-ttsample]'))) return x.classList.contains('playing') ? ttStop() : ttStart(x.dataset.ttsample, x);
    if ((x = t.closest('[data-ttpick]'))) {
      const m = items.find((y) => y.id === x.dataset.ttpick); if (!m) return;
      return void add({ id: m.id, name: [...(clean(m.title).trim() || 'Ovoz')].slice(0, 40).join('').trim(), lang: langOf(m.languages), gender: ttGenderOf(m.tags, [m.title, m.description].join(' ')), default: false, sample: m.sample || '', cover: m.cover || '' }, x);
    }
  });
  sf.addEventListener('submit', (e) => { e.preventDefault(); e.stopPropagation(); st.q = sf.q.value.trim(); st.lang = sf.language.value; st.page = 1; load(); });
  sf.language.addEventListener('change', () => { st.lang = sf.language.value; st.page = 1; load(); });
  const bf = $('#ttById');
  const pv = $('#ttLogoPv'), lx = $('#ttLogoX'); let logoUrl = null;
  const logoReset = () => { if (logoUrl) URL.revokeObjectURL(logoUrl); logoUrl = null; bf.logo.value = ''; pv.textContent = '🖼'; pv.classList.remove('on'); lx.hidden = true; };
  bf.logo.addEventListener('change', () => {
    const f = bf.logo.files[0]; if (!f) return logoReset();
    const bad = ttCoverBad(f); if (bad) { logoReset(); return toast(bad, true); }
    if (logoUrl) URL.revokeObjectURL(logoUrl);
    logoUrl = URL.createObjectURL(f);
    const img = document.createElement('img'); img.alt = ''; img.src = logoUrl;
    pv.replaceChildren(img); pv.classList.add('on'); lx.hidden = false;
  });
  lx.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); logoReset(); });
  bf.addEventListener('submit', async (e) => {
    e.preventDefault(); e.stopPropagation();
    const id = bf.id.value.trim().replace(/^.*\/m\//, '').replace(/[/?#].*$/, ''); const name = bf.name.value.trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) { bf.id.classList.add('invalid'); return toast("ID noto'g'ri (8-64 ta harf / raqam)", true); }
    if (!name) { bf.name.classList.add('invalid'); bf.name.focus(); return toast('Nomini kiriting', true); }
    bf.id.classList.remove('invalid'); bf.name.classList.remove('invalid');
    const logo = bf.logo.files[0];
    if (!(await add({ id, name, lang: bf.lang.value, default: false }, null))) return;
    if (logo) {   // the voice exists now: its logo goes to the voice's own route (a failed upload leaves the voice, just without a picture)
      try { await ttCoverPut({ id }, logo, () => {}); cur = await api(`/tts?days=${ttsSt.days}`); onSaved(cur); toast('Logo yuklandi'); }
      catch (e2) { if (e2.message !== 'Sessiya tugadi') toast(`Ovoz qo'shildi, lekin logo yuklanmadi: ${e2.message}`, true); }
    }
    logoReset(); bf.reset();
  });
  load();
}

// ---------- referral program: Stars per friend + the channels a friend must join ----------
const RF_KIND = { telegram: ['✈️', 'Telegram kanal'], youtube: ['▶️', 'YouTube'], instagram: ['📸', 'Instagram'], other: ['🔗', 'Boshqa havola'] };
const RF_MAX = 10;
// check_state of a telegram channel -> [tag tone, label, tooltip]
const RF_CHECK = {
  ok: ['ok', 'Bot admin ✓', "Bot kanalda admin: a'zolik tekshiriladi"],
  not_admin: ['warn', "Bot kanalda admin emas — a'zolikni tekshirib bo'lmaydi", "Botni kanalga ADMIN qilib qo'shing. Shu vaqtgacha do'st to'sib qo'yilmaydi: shart bajarilgan hisoblanadi."],
  not_found: ['bad', 'Topilmadi', "Telegram bu kanalni topa olmadi (o'chirilgan, nomi o'zgargan yoki bot unda yo'q). Do'st to'sib qo'yilmaydi."],
  unknown: ['', 'Tekshirilmagan', "Telegram javob bermadi. \"Qayta tekshirish\" tugmasini bosing."],
};
const rfBadge = (c) => {
  if (c.kind !== 'telegram') return `<span class="tag info" title="${esc("YouTube / Instagram obunasini tekshirib bo'lmaydi: do'st havolani ochsa, shart bajarilgan hisoblanadi")}">Havolani ochdi</span>`;
  const b = RF_CHECK[c.check_state] || RF_CHECK.unknown;
  return `<span class="tag ${b[0]}" title="${esc(b[2])}">${esc(b[1])}</span>`;
};
function rfRow(c, i, n, editing) {
  const k = RF_KIND[c.kind] || RF_KIND.other;
  if (editing) return `<form class="rc rc-edit" data-rc-form="${c.id}" novalidate><span class="rc-k">${k[0]}</span>
    <div class="rc-f"><label class="field"><span>Sarlavha</span><input name="title" value="${esc(c.title)}" maxlength="120" autocomplete="off"></label>
    <label class="field"><span>${c.kind === 'telegram' ? 'Taklif havolasi' : 'Havola'}</span><input name="url" value="${esc(c.url)}" placeholder="https://" autocomplete="off"></label></div>
    <div class="rc-a"><button class="btn primary sm">Saqlash</button><button type="button" class="btn sm" data-rc-cancel>Bekor qilish</button></div></form>`;
  const link = isHttpUrl(c.url) ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer" title="${esc(c.url)}">${esc(c.url)}</a>` : `<span class="dim">havola yo'q</span>`;
  return `<div class="rc ${c.active ? '' : 'off'}"><span class="rc-k" title="${esc(k[1])}">${k[0]}</span>
    <div class="rc-m"><b>${esc(c.title)}</b>${c.active ? '' : ' <span class="tag">o\'chiq</span>'}<div class="rc-u">${link}</div><div class="rc-b"><span class="muted">${esc(k[1])}</span>${rfBadge(c)}</div></div>
    <div class="rc-a"><label class="switch" title="Shartga kiradi / kirmaydi"><input type="checkbox" data-rc-act="${c.id}" ${c.active ? 'checked' : ''}><i></i></label>
      <button class="icon-btn sm" data-rc-move="${c.id}:-1" title="Yuqoriga" ${i === 0 ? 'disabled' : ''}>↑</button><button class="icon-btn sm" data-rc-move="${c.id}:1" title="Pastga" ${i === n - 1 ? 'disabled' : ''}>↓</button>
      ${c.kind === 'telegram' ? `<button class="icon-btn sm" data-rc-chk="${c.id}" title="Qayta tekshirish">${ic('refresh')}</button>` : ''}
      <button class="icon-btn sm" data-rc-edit="${c.id}" title="Tahrirlash">${ic('edit')}</button><button class="icon-btn sm alert" data-rc-del="${c.id}" title="O'chirish">${ic('trash')}</button></div></div>`;
}
function referralCard(card, init) {
  let d = init, editing = null;
  const mark = (form, field, msg) => {
    const x = form.elements[field]; if (!x || x.length) return false;
    x.classList.add('invalid');
    const box = x.closest('.field'); if (box && !box.querySelector('.ferr')) box.insertAdjacentHTML('beforeend', `<div class="ferr">${esc(msg)}</div>`);
    try { x.focus(); } catch { /* hidden */ }
    return true;
  };
  const clear = (form) => { $$('.invalid', form).forEach((x) => x.classList.remove('invalid')); $$('.ferr', form).forEach((x) => x.remove()); };
  // runs a request for a form: disables its button, shows the server's error under the field it names (or as a toast)
  const run = async (form, fn, okMsg) => {
    clear(form);
    const btn = form.querySelector('button:not([type=button])'); if (btn) btn.disabled = true;
    try { const r = await fn(); if (okMsg) toast(okMsg); return r; }
    catch (e) { if (e.message !== 'Sessiya tugadi' && !(e.field && mark(form, e.field, e.message))) toast(e.message, true); return null; }
    finally { if (btn) btn.disabled = false; }
  };
  const reload = async () => { try { d = await api('/referral'); } catch (e) { if (e.message !== 'Sessiya tugadi') toast(e.message, true); } paint(); };
  const stats = () => {
    const s = d.stats; const cap = d.dailyCap;
    return `<div class="rf-stats">${[['Taklif qilingan', fmt(s.invited), ''], ['Shart bajargan', fmt(s.rewarded), ''], ['Kutmoqda', fmt(s.pending), s.pending ? 'warn' : ''], ['Berilgan Stars', `⭐ ${fmt(s.starsPaid)}`, 'star'], ['Oxirgi 24 soat', `${fmt(s.today)} ta`, '']]
      .map(([l, v, t]) => `<div class="dstat ${t === 'star' ? 'star' : ''}"><span>${l}</span><b class="${t === 'warn' ? 'warn' : ''}">${v}</b></div>`).join('')}</div>`
      + (cap ? `<p class="hint" style="margin:8px 0 0">Kunlik chegara: oxirgi 24 soatda ${fmt(s.today)} / ${fmt(cap)} ta mukofot berilgan${s.today >= cap ? " — chegara to'ldi, yangi do'stlar keyingi kunni kutadi" : ''}.</p>` : '');
  };
  const list = () => {
    const ch = d.channels;
    return ch.length ? ch.map((c, i) => rfRow(c, i, ch.length, editing === c.id)).join('')
      : `<div class="empty" style="padding:20px 10px">${ic('link')}<b>Kanal qo'shilmagan</b><span>Do'st botni ishga tushirishi bilan mukofot beriladi</span></div>`;
  };
  const paint = () => { $('#rfStats', card).innerHTML = stats(); $('#rfList', card).innerHTML = list(); $('#rfCount', card).textContent = `${d.channels.length} / ${RF_MAX}`; $('#rfAdd', card).hidden = d.channels.length >= RF_MAX; $('#rfFull', card).hidden = d.channels.length < RF_MAX; };
  card.innerHTML = `<div class="card-h"><h3>Referal dasturi</h3><span class="tag acc" id="rfTag">+${fmt(d.stars)} ⭐ har bir do'st</span></div>
    <p class="muted" style="margin:0 0 14px">Taklif qiluvchi har bir do'sti uchun hisobiga Stars oladi: do'st uning havolasi orqali botni ochsa va quyidagi kanallarning hammasiga a'zo bo'lsa. Kanal qo'shilmagan bo'lsa, mukofot do'st botni ishga tushirishi bilan beriladi.</p>
    <div id="rfStats"></div>
    <form id="rfForm" class="rf-set" novalidate><label class="field"><span>Har bir do'st uchun Stars</span><input name="stars" type="number" inputmode="numeric" step="1" value="${esc(d.stars)}"><span class="hint">1 dan 10 000 gacha</span></label>
      <label class="field"><span>Kunlik chegara</span><input name="dailyCap" type="number" inputmode="numeric" step="1" value="${esc(d.dailyCap)}"><span class="hint">Bitta taklif qiluvchiga 24 soatda nechta mukofot. 0 = cheklanmagan (sukut bo'yicha o'chirilgan: ikkinchi akkaunt orqali suiiste'mol xavfi bor, 20-50 qo'yish tavsiya etiladi)</span></label>
      <div class="rf-save"><button class="btn primary">Saqlash</button></div></form>
    <div class="card-h" style="margin:26px 0 6px"><h3>Majburiy kanallar</h3><span class="muted" id="rfCount"></span></div>
    <div class="dm-note" style="margin:0 0 10px">${ic('alert')}<span><b>Telegram kanallar hamma uchun majburiy:</b> faol Telegram kanalga a'zo bo'lmagan mijoz bot va Mini App'dan foydalana olmaydi - avval a'zo bo'lib «Tekshirish» ni bosadi. YouTube / Instagram majburiy emas (faqat referal sharti). Adminlar to'silmaydi.</span></div>
    <p class="hint" style="margin:0 0 12px;font-size:12.5px;line-height:1.55">Telegram kanalda a'zolikni tekshirish uchun bot o'sha kanalga <b>ADMIN</b> qilib qo'shilgan bo'lishi kerak. Bot admin bo'lmasa yoki Telegram javob bermasa, do'st to'sib qo'yilmaydi — shart bajarilgan hisoblanadi, sizga esa ogohlantirish keladi. YouTube va Instagram obunasini tekshirib bo'lmaydi: do'st havolani ochgan bo'lsa ("havolani ochdi"), shart bajarilgan hisoblanadi.</p>
    <div id="rfList"></div>
    <form id="rfAdd" class="rf-add" novalidate><h4 style="margin:0 0 4px;font-size:13px">Kanal qo'shish</h4>
      <div class="two-f"><label class="field"><span>Turi</span><select name="kind" id="rfKind">${Object.entries(RF_KIND).map(([k, v]) => `<option value="${k}">${v[0]} ${v[1]}</option>`).join('')}</select></label>
        <label class="field" id="rfChatF"><span>Kanal</span><input name="chat" placeholder="@kanal yoki t.me/kanal" autocomplete="off"></label></div>
      <div class="two-f"><label class="field"><span id="rfUrlL">Taklif havolasi</span><input name="url" id="rfUrl" placeholder="https://t.me/+..." autocomplete="off"></label>
        <label class="field"><span id="rfTitleL">Sarlavha</span><input name="title" maxlength="120" autocomplete="off"></label></div>
      <p class="hint" id="rfAddHint" style="margin:8px 0 0"></p>
      <div style="margin-top:14px"><button class="btn primary">${ic('plus')}Qo'shish</button></div></form>
    <p class="muted" id="rfFull" hidden style="margin:14px 0 0">Kanallar soni ${RF_MAX} tadan oshmasin: yangisini qo'shish uchun avval bittasini o'chiring.</p>`;
  const kindSync = () => {
    const tg = $('#rfKind', card).value === 'telegram';
    $('#rfChatF', card).hidden = !tg;
    $('#rfUrlL', card).textContent = tg ? "Taklif havolasi (ixtiyoriy)" : 'Havola';
    $('#rfUrl', card).placeholder = tg ? 'https://t.me/+...' : { youtube: 'https://youtube.com/@kanal', instagram: 'https://instagram.com/profil' }[$('#rfKind', card).value] || 'https://';
    $('#rfTitleL', card).textContent = tg ? "Sarlavha (ixtiyoriy)" : "Sarlavha (do'stga ko'rinadi)";
    $('#rfAddHint', card).textContent = tg ? "Ochiq kanal uchun faqat @kanal yetarli, sarlavha kanal nomidan olinadi. Shaxsiy kanal uchun taklif havolasi (https://t.me/+...) majburiy." : "Do'st shu havolani bot orqali ochganida shart bajarilgan hisoblanadi.";
  };
  kindSync(); paint();
  card.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.id === 'rfKind') return kindSync();
    if (t.matches('[data-rc-act]')) {
      t.disabled = true;
      const r = await act(() => api(`/referral/channels/${t.dataset.rcAct}`, { active: t.checked }), t.checked ? "Shartga qo'shildi" : "Shartdan chiqarildi");
      if (r) await reload(); else t.checked = !t.checked;
      t.disabled = false;
    }
  });
  card.addEventListener('click', async (e) => {
    const t = e.target; let x;
    if ((x = t.closest('[data-rc-move]'))) {
      const [id, dir] = x.dataset.rcMove.split(':'); x.disabled = true;
      await act(() => api(`/referral/channels/${id}/move`, { dir: Number(dir) })); return reload();
    }
    if ((x = t.closest('[data-rc-edit]'))) { editing = Number(x.dataset.rcEdit); paint(); const f = $('[data-rc-form]', card); if (f) f.elements.title.focus(); return; }
    if (t.closest('[data-rc-cancel]')) { editing = null; return paint(); }
    if ((x = t.closest('[data-rc-chk]'))) {
      x.disabled = true; x.classList.add('spin');
      const r = await act(() => api(`/referral/channels/${x.dataset.rcChk}/check`, {}));
      if (r) { const st = r.unreachable ? '' : r.channel?.check_state; toast(st === 'ok' ? 'Bot kanalda admin ✓' : st === 'not_admin' ? "Bot kanalda admin emas: a'zolikni tekshirib bo'lmaydi" : st === 'not_found' ? 'Kanal topilmadi' : 'Telegram javob bermadi', st !== 'ok'); }
      return reload();
    }
    if ((x = t.closest('[data-rc-del]'))) {
      const c = d.channels.find((q) => q.id === Number(x.dataset.rcDel)); if (!c) return;
      if (!(await confirmDlg("Kanal o'chirilsinmi?", `«${c.title}» ro'yxatdan olib tashlanadi: endi do'stlardan bu kanalga a'zo bo'lish talab qilinmaydi. Allaqachon berilgan mukofotlarga ta'sir qilmaydi.`, "O'chirish", true))) return;
      x.disabled = true;
      await act(() => api(`/referral/channels/${c.id}/delete`, {}), "O'chirildi"); if (editing === c.id) editing = null; return reload();
    }
  });
  card.addEventListener('input', (e) => { if (e.target.classList?.contains('invalid')) { e.target.classList.remove('invalid'); e.target.closest('.field')?.querySelector('.ferr')?.remove(); } });
  card.addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target; const fd = Object.fromEntries(new FormData(f));
    if (f.id === 'rfForm') {
      const r = await run(f, () => api('/referral/settings', { stars: fd.stars, dailyCap: fd.dailyCap }), 'Saqlandi');
      if (r) { d.stars = r.stars; d.dailyCap = r.dailyCap; f.stars.value = r.stars; f.dailyCap.value = r.dailyCap; $('#rfTag', card).textContent = `+${fmt(r.stars)} ⭐ har bir do'st`; paint(); }
    } else if (f.id === 'rfAdd') {
      const tg = fd.kind === 'telegram';
      const r = await run(f, () => api('/referral/channels', tg ? { kind: 'telegram', chat: fd.chat, url: fd.url, title: fd.title } : { kind: fd.kind, url: fd.url, title: fd.title }), "Kanal qo'shildi");
      if (r) { f.chat.value = ''; f.url.value = ''; f.elements.title.value = ''; if (r.warning) toast(r.warning); await reload(); }
    } else if (f.dataset.rcForm) {
      const id = Number(f.dataset.rcForm);
      const r = await run(f, () => api(`/referral/channels/${id}`, { title: fd.title, url: fd.url }), 'Saqlandi');
      if (r) { editing = null; if (r.warning) toast(r.warning); await reload(); }
    }
  });
}

// ---------- inline keyboard builder (broadcast + private message) ----------
// rows = [[{ kind: 'url' | 'app' | 'product', text, url, product }]] - the same shape the server checks (8 rows, 3 per row, 12 buttons)
const KB = { rows: 8, perRow: 3, total: 12 };
const KB_KIND = { url: ['🔗', 'Havola'], app: ['🛍', 'Mini App'], product: ['📦', 'Mahsulot sahifasi'] };
const kbCount = (rows) => rows.reduce((a, r) => a + r.length, 0);
const kbClean = (rows) => rows.map((r) => r.filter((x) => x.text.trim() || (x.kind === 'url' && x.url.trim()))).filter((r) => r.length);
const kbBtn = (kind = 'url', text = '', extra = {}) => ({ kind, text, url: '', product: '', ...extra });
function kbProductOpts(sel) {
  const list = productsCache.filter((x) => x.active !== false && x.listed !== false);
  return `<option value="">Mahsulotni tanlang…</option>${list.map((x) => `<option value="${esc(x.id)}"${x.id === sel ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}`;
}
function kbRender(box) {
  const { rows } = box._kb; const app = !!meInfo?.appUrl; const n = kbCount(rows);
  const presets = [
    ['app', `🛍 Do'konni ochish`, app],
    ['bot', `🤖 Botga o'tish`, !!meInfo?.botUser],
    ['product', '📦 Mahsulot sahifasi', app],
    ['url', '🔗 Havola', true],
  ];
  box.innerHTML = `<div class="kb-head"><span class="muted">Tugmalar <em>(ixtiyoriy · ${n}/${KB.total})</em></span>${rows.length ? `<button type="button" class="btn sm ghost" data-kb="clear">Hammasini o'chirish</button>` : ''}</div>
    ${rows.map((r, i) => `<div class="kb-row" data-row="${i}">
      <div class="kb-btns">${r.map((x, j) => `<div class="kb-b" data-i="${i}" data-j="${j}">
        <div class="kb-b1"><select data-f="kind" title="Tugma turi">${Object.entries(KB_KIND).map(([k, v]) => `<option value="${k}"${k === x.kind ? ' selected' : ''}${k !== 'url' && !app ? ' disabled' : ''}>${v[0]} ${v[1]}</option>`).join('')}</select><button type="button" class="icon-btn sm" data-kb="del" title="Tugmani o'chirish">${ic('x')}</button></div>
        <input data-f="text" maxlength="40" placeholder="Tugma matni" value="${esc(x.text)}">
        ${x.kind === 'url' ? `<input data-f="url" placeholder="https://t.me/... yoki https://..." value="${esc(x.url)}">` : x.kind === 'product' ? `<select data-f="product">${kbProductOpts(x.product)}</select>` : `<div class="kb-note muted">Mini App ochiladi</div>`}
      </div>`).join('')}</div>
      <div class="kb-ract">${r.length < KB.perRow && n < KB.total ? `<button type="button" class="btn sm" data-kb="add" title="Shu qatorga tugma">${ic('plus')}</button>` : ''}<button type="button" class="btn sm" data-kb="up" title="Yuqoriga"${i ? '' : ' disabled'}>↑</button><button type="button" class="btn sm" data-kb="down" title="Pastga"${i < rows.length - 1 ? '' : ' disabled'}>↓</button></div>
    </div>`).join('')}
    <div class="kb-add">${rows.length < KB.rows && n < KB.total ? presets.map(([k, l, on]) => `<button type="button" class="btn sm" data-kbp="${k}"${on ? '' : ' disabled title="PUBLIC_URL (https) sozlanmagan"'}>${l}</button>`).join('') : `<span class="muted">Chegara: ${KB.rows} qator, ${KB.total} ta tugma</span>`}</div>
    ${!app ? `<p class="muted kb-warn">Mini App tugmalari uchun Render'da <code>PUBLIC_URL</code> (https) sozlang.</p>` : ''}`;
}
function kbMount(box, rows, onChange) {
  box._kb = { rows, onChange }; kbRender(box);
  if (box._wired) return; box._wired = true;
  const at = (el) => { const b = el.closest('.kb-b'); return b ? [Number(b.dataset.i), Number(b.dataset.j)] : null; };
  const changed = (re) => { if (re) kbRender(box); box._kb.onChange(); };
  box.addEventListener('input', (e) => { const p = at(e.target); const f = e.target.dataset.f; if (!p || !f || f === 'kind') return; const x = box._kb.rows[p[0]][p[1]]; x[f] = e.target.value; if (f === 'text') x.autoText = false; changed(false); });
  box.addEventListener('change', (e) => {
    const p = at(e.target); const f = e.target.dataset.f; if (!p || !f) return;
    const x = box._kb.rows[p[0]][p[1]]; x[f] = e.target.value;
    if (f === 'kind' && !x.text.trim()) x.text = x.kind === 'app' ? "🛍 Do'konni ochish" : x.kind === 'product' ? '📦 Ko\'rish' : '';
    if (f === 'product' && (!x.text.trim() || x.autoText)) { const pr = productsCache.find((q) => q.id === x.product); if (pr) { x.text = `📦 ${pr.name}`.slice(0, 40); x.autoText = true; } }
    changed(f === 'kind' || f === 'product');
  });
  box.addEventListener('click', async (e) => {
    const rows = box._kb.rows; let b;
    if ((b = e.target.closest('[data-kbp]'))) {
      const k = b.dataset.kbp;
      if (k === 'product' && !productsCache.length) productsCache = await api('/products').catch(() => []);
      rows.push([k === 'app' ? kbBtn('app', "🛍 Do'konni ochish") : k === 'bot' ? kbBtn('url', "🤖 Botga o'tish", { url: `https://t.me/${meInfo.botUser}` }) : k === 'product' ? kbBtn('product', '', { autoText: true }) : kbBtn('url')]);
      changed(true); const last = [...box.querySelectorAll('.kb-row')].pop(); last?.querySelector(k === 'product' ? 'select[data-f="product"]' : 'input[data-f="text"]')?.focus(); return;
    }
    if (!(b = e.target.closest('[data-kb]'))) return;
    const a = b.dataset.kb; const row = Number(b.closest('.kb-row')?.dataset.row);
    if (a === 'clear') rows.length = 0;
    else if (a === 'add') rows[row].push(kbBtn('url'));
    else if (a === 'del') { const p = at(b); rows[p[0]].splice(p[1], 1); if (!rows[p[0]].length) rows.splice(p[0], 1); }
    else if (a === 'up' && row > 0) [rows[row - 1], rows[row]] = [rows[row], rows[row - 1]];
    else if (a === 'down' && row < rows.length - 1) [rows[row + 1], rows[row]] = [rows[row], rows[row + 1]];
    changed(true);
  });
}
// what Telegram shows under the bubble
const kbPreview = (rows) => {
  const r = kbClean(rows); if (!r.length) return '';
  return `<div class="kb-prev">${r.map((row) => `<div class="kb-pr">${row.map((x) => `<span title="${esc(x.kind === 'url' ? x.url : x.kind === 'product' ? 'Mahsulot sahifasi (Mini App)' : 'Mini App')}">${esc(x.text || '…')}${x.kind === 'url' ? '<i>↗</i>' : ''}</span>`).join('')}</div>`).join('')}</div>`;
};
const kbPayload = (rows) => kbClean(rows).map((r) => r.map((x) => ({ kind: x.kind, text: x.text, url: x.url, product: x.product })));
// stored messages (history): the same rows, read-only
const kbStatic = (rows) => (rows?.length ? `<div class="kb-prev sm">${rows.map((row) => `<div class="kb-pr">${row.map((x) => `<span>${esc(x.text)}${x.kind === 'url' ? '<i>↗</i>' : ''}</span>`).join('')}</div>`).join('')}</div>` : '');

// ---------- broadcast ----------
let bcTimer; let bcDraftRows = null;   // the keyboard being built survives leaving the page
const BC_TPL = [
  ['🔥 Yangi plagin', '🔥 <b>Yangi plagin chiqdi!</b>\n\n<blockquote>Qisqa tavsif: nima qiladi va kimga kerak.</blockquote>\n\nBotda ko\'rish: /start'],
  ['🎁 Chegirma', '🎁 <b>Maxsus taklif!</b>\n\nBugun barcha plaginlar uchun <b>chegirma</b> bor. Ulgurib qoling.'],
  ['📣 Yangilanish', '📣 <b>Yangilanish</b>\n\nPlaginlarimiz yangilandi:\n• yangi imkoniyat\n• tezroq render\n• xatolar tuzatildi'],
];
const BC_SEG = { all: 'Hammaga', buyers: 'Xaridorlarga', nobuyers: 'Xarid qilmaganlarga', lang_uz: "🇺🇿 O'zbekcha", lang_en: '🇬🇧 English', lang_ru: '🇷🇺 Русский', inactive_3: '😴 3 kundan beri kirmaganlar', inactive_7: '😴 7 kundan beri kirmaganlar', inactive_30: '😴 30 kundan beri kirmaganlar' };
// attachment kind the server sends it as (a photo / video can be forced to a file so Telegram does not recompress it): broadcast + automatic messages
const mediaKind = (f, asDoc) => (asDoc ? 'document' : /^image\/(jpeg|png|webp)$/.test(f.type) ? 'photo' : /^video\/(mp4|webm|quicktime)$/.test(f.type) ? 'video' : 'document');
const MEDIA_L = { photo: 'Rasm', video: 'Video', document: 'Fayl' };
const MEDIA_ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.pdf,.zip,.txt,.doc,.docx,.xlsx,.mp3,.json';
async function broadcast(el) {
  if (!productsCache.length) productsCache = await api('/products').catch(() => []);   // the "Mahsulot sahifasi" button lists them
  const aud = await api('/broadcast/audience').catch(() => ({ all: 0, buyers: 0, nobuyers: 0 }));
  el.innerHTML = `<form id="bform" class="two"><div class="card"><div class="card-h"><h3>Yangi xabar</h3><span class="muted" id="bAud"></span></div>
    <div class="chips" id="bSeg" style="margin-bottom:12px">${Object.entries(BC_SEG).map(([k, v], i) => `<button type="button" class="${i ? "" : "on"}" data-bseg="${k}">${v} <b>${fmt(aud[k])}</b></button>`).join('')}</div>
    <div class="fmt-bar"><button type="button" class="btn sm" data-fmt="b" title="Qalin"><b>B</b></button><button type="button" class="btn sm" data-fmt="i" title="Qiya"><i>I</i></button><button type="button" class="btn sm" data-fmt="u" title="Tagiga chizilgan"><u>U</u></button><button type="button" class="btn sm" data-fmt="s" title="O'chirilgan"><s>S</s></button><button type="button" class="btn sm" data-fmt="blockquote">❝ Iqtibos</button><button type="button" class="btn sm" data-fmt="code">&lt;/&gt;</button><button type="button" class="btn sm" data-fmt="tg-spoiler">Spoyler</button><button type="button" class="btn sm" data-bemoji>😊</button><select id="bTpl" class="btn sm" style="margin-left:auto"><option value="">Shablon…</option>${BC_TPL.map((t, i) => `<option value="${i}">${t[0]}</option>`).join('')}</select></div>
    <textarea name="text" id="bText" style="min-height:200px" maxlength="4000" placeholder="Xabar matni…"></textarea>
    <div class="bc-media"><label class="drop"><input type="file" id="bFile" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.pdf,.zip,.txt,.doc,.docx,.xlsx,.mp3,.json" hidden>${ic('plus')}<span id="bFileNm">Rasm, video yoki fayl biriktirish <em class="muted">(ixtiyoriy · rasm 10 MB, video/fayl 48 MB gacha)</em></span></label><div class="bc-mrow" id="bMRow" hidden><span class="muted" id="bMInfo"></span><label class="bc-silent" id="bAsDocL" style="margin:0"><input type="checkbox" id="bAsDoc"> Fayl sifatida (siqmasdan)</label><button type="button" class="btn sm danger" id="bMDel">Olib tashlash</button></div><div class="prog hidden" id="bMProg"><i></i></div></div>
    <div class="kb" id="bKb"></div>
    <label class="bc-silent"><input type="checkbox" name="silent" id="bSilent"> Ovozsiz yuborish <em class="muted">(bildirishnoma tovushisiz)</em></label>
    <div class="row-act" style="justify-content:space-between;margin-top:12px"><span class="muted" id="bCount">0 / 4000</span><span class="row-act"><button type="button" class="btn" id="bTest">${ic('send')}O'zimga test</button><button class="btn primary" id="bSend">${ic('send')}Yuborish</button></span></div>
    <div id="bProg" hidden><div class="prog"><i id="bBar" style="width:0"></i></div><div class="row-act" style="justify-content:space-between;margin-top:8px"><p class="muted" id="bStat" style="margin:0"></p><button type="button" class="btn sm danger" id="bCancel" hidden>To'xtatish</button></div></div>
    <div id="bHist"></div></div>
    <div><div class="muted" style="margin:0 0 8px;font-weight:600">Telegramdagi ko'rinishi</div><div class="bubble-wrap"><div id="bPrevMedia"></div><div class="bubble" id="bPrev"><i class="dim">Matn shu yerda ko'rinadi…</i></div><div id="bPrevKb"></div><div class="bubble-meta muted" id="bPrevMeta"></div></div></div></form>`;
  const t = $('#bText'); let seg = 'all';
  const bRows = (bcDraftRows ||= []);
  const upd = () => {
    $('#bCount').textContent = `${t.value.length} / 4000`;
    $('#bPrev').innerHTML = t.value.trim() ? bubbleText(t.value) : '<i class="dim">Matn shu yerda ko\'rinadi…</i>';
    $('#bPrevKb').innerHTML = kbPreview(bRows);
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
  const bcPayload = () => ({ text: t.value, seg, buttons: kbPayload(bRows), silent: $('#bSilent').checked, media: !!(bMedia && bMedia.ready) });
  // ----- attachment -----
  let bMedia = null; let bUrl = null;
  const kindFor = mediaKind; const KL = MEDIA_L;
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
  kbMount($('#bKb'), bRows, upd);
  upd();
  clearInterval(bcTimer);
  const b = await api('/broadcast').catch(() => null);
  renderBcHistory(b?.history || []);
  if (b?.running) watchBroadcast();
}
function renderBcHistory(h) {
  const el = $('#bHist'); if (!el) return;
  el.innerHTML = h.length ? `<h4 style="margin:22px 0 8px">Oxirgi yuborilganlar</h4>${h.map((x) => `<div class="bc-h"><div class="bc-ht">${esc(x.text) || '(faqat fayl)'}</div><div class="muted">${x.media ? { photo: '🖼 rasm', video: '🎬 video', document: '📎 fayl' }[x.media] + ' · ' : ''}${x.buttons ? `🔘 ${x.buttons} tugma · ` : ''}${new Date(x.at).toLocaleString('uz-UZ')} · ${BC_SEG[x.seg] || ''} · ${x.sent}/${x.total} yuborildi${x.failed ? ` · ${x.failed} xato` : ''}${x.cancelled ? ' · to\'xtatilgan' : ''}</div></div>`).join('')}` : '';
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

// ---------- automatic messages (scheduled broadcasts) ----------
// every time on this page is Tashkent time (UTC+5, no DST) whatever zone the admin's PC is in: the server plans in the same zone
const SC_MAX = 20;
const SC_TZ = 'Asia/Tashkent';
const SC_KIND = { once: 'Bir marta', hourly: 'Har N soatda', daily: 'Har kuni', weekly: 'Haftaning kunlari', monthly: 'Har oyda' };
const SC_WD = ['', 'Du', 'Se', 'Ch', 'Pa', 'Ju', 'Sh', 'Ya'];
const SC_WDL = ['', 'Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba', 'Yakshanba'];
const SC_WDN = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const SC_TPL = [...BC_TPL, ['👋 Qaytib keling', "👋 <b>Sizni sog'indik!</b>\n\nDo'konimizda yangi mahsulotlar paydo bo'ldi. Ko'rib chiqing, balki aynan sizga keragi bordir 👇"], ['⏳ Eslatma', '⏳ <b>Eslatma</b>\n\nChegirma tugashiga oz qoldi. Ulgurib qoling!']];
const scFmt = new Intl.DateTimeFormat('en-GB', { timeZone: SC_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
const scParts = (ms) => Object.fromEntries(scFmt.formatToParts(new Date(ms)).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
const scDay = (ms) => { const p = scParts(ms); return `${p.year}-${p.month}-${p.day}`; };
const p2 = (n) => String(n).padStart(2, '0');
// "bugun 10:00" / "ertaga 10:00" / "kecha 10:00" / "28.12 10:00" (the year only when it is not this year)
function scWhen(ms, now) {
  if (!ms) return '—';
  const p = scParts(ms), d = scDay(ms), hm = `${p.hour}:${p.minute}`;
  if (d === scDay(now)) return `bugun ${hm}`;
  if (d === scDay(now + 864e5)) return `ertaga ${hm}`;
  if (d === scDay(now - 864e5)) return `kecha ${hm}`;
  return `${p.day}.${p.month}${p.year === scParts(now).year ? '' : '.' + p.year} ${hm}`;
}
// the schedule as a sentence: "Har kuni 10:00", "Har 3 soatda, :15 da", "Dushanba, Chorshanba · 09:30", "Har oyning 1-kuni · 12:00", "Bir marta: 25.12.2026 18:00"
function scText(s) {
  if (!s) return '—';
  const t = s.time || '';
  if (s.kind === 'once') { const [y, m, d] = String(s.date || '').split('-'); return `Bir marta: ${d}.${m}.${y} ${t}`; }
  if (s.kind === 'hourly') return `${Number(s.every) === 1 ? 'Har soatda' : `Har ${Number(s.every)} soatda`}, :${p2(Number(s.minute) || 0)} da`;
  if (s.kind === 'daily') return `Har kuni ${t}`;
  if (s.kind === 'weekly') {
    const d = [...new Set((s.days || []).map(Number))].sort((a, b) => a - b), k = d.join();
    return `${d.length === 7 ? 'Har kuni' : k === '1,2,3,4,5' ? 'Ish kunlari (Du–Ju)' : k === '6,7' ? 'Dam olish kunlari' : d.map((x) => SC_WDL[x]).join(', ')} · ${t}`;
  }
  if (s.kind === 'monthly') return `Har oyning ${Number(s.monthday)}-kuni · ${t}`;
  return '—';
}
function scResult(r) {
  if (!r) return '';
  if (r.skipped === 'missed') return "o'tkazib yuborildi (server o'chiq edi)";
  if (r.skipped === 'busy') return "o'tkazib yuborildi (band edi: boshqa xabar yuborilayotgan edi)";
  if (r.skipped === 'manual') return "o'tkazildi: shu xabar qo'lda «Hozir yuborish» bilan yuborilgan edi";
  if (r.skipped === 'media') return "yuborilmadi: biriktirilgan fayl omborda topilmadi - faylni qayta biriktiring";
  return `${fmt(r.sent)}/${fmt(r.total)} yuborildi${r.failed ? ` · ${fmt(r.failed)} xato` : ''}${r.cancelled ? " · to'xtatilgan" : ''}`;
}
// "every N hours" counts from Tashkent midnight (hours 0, N, 2N ...): when 24 is not a multiple of N the last gap of the day is shorter
function scHoursText(s) {
  const n = Math.min(24, Math.max(1, Number(s.every) || 1)), mm = p2(Number(s.minute) || 0);
  const hrs = Array.from({ length: Math.ceil(24 / n) }, (_, i) => i * n);
  const list = hrs.length > 8 ? `${hrs.slice(0, 4).map((h) => `${p2(h)}:${mm}`).join(', ')} … ${p2(hrs[hrs.length - 1])}:${mm}` : hrs.map((h) => `${p2(h)}:${mm}`).join(', ');
  const gap = 24 - hrs[hrs.length - 1];
  return `Har kuni shu vaqtlarda: ${list}.${gap !== n ? ` Hisob har kuni 00:${mm} dan qaytadan boshlanadi (oxirgi oraliq ${gap} soat).` : ''}`;
}
// exactly the fields of the chosen kind (the contract): the other kinds' leftovers in the editor state are not sent
function scSchedule(s) {
  const k = s.kind;
  return k === 'once' ? { kind: k, date: s.date, time: s.time } : k === 'hourly' ? { kind: k, every: Number(s.every), minute: Number(s.minute) }
    : k === 'daily' ? { kind: k, time: s.time } : k === 'weekly' ? { kind: k, days: [...s.days].map(Number).sort((a, b) => a - b), time: s.time } : { kind: 'monthly', monthday: Number(s.monthday), time: s.time };
}
const scDefault = (now) => ({ kind: 'daily', time: '10:00', minute: 0, every: 3, days: [1, 3, 5], monthday: 1, date: scDay(now + 864e5) });

let scTimer = null; let scData = null; let scSkew = 0; let se = null;   // se = the open editor
const scNow = () => Date.now() + scSkew;   // the server's clock: "bugun / ertaga" must not depend on a wrong PC clock
function scStop() { clearInterval(scTimer); scTimer = null; }
async function scLoad() { const d = await api('/schedules'); scSkew = (Number(d.now) || Date.now()) - Date.now(); d.items ||= []; scData = d; return d; }
const scFind = (id) => scData?.items.find((x) => String(x.id) === String(id));
function scPut(it) { if (!it || !scData) return; const i = scData.items.findIndex((x) => String(x.id) === String(it.id)); if (i >= 0) scData.items[i] = it; else scData.items.push(it); }
async function scRefresh() { try { await scLoad(); scPaint(); } catch (e) { if (e.message !== 'Sessiya tugadi') toast(e.message, true); } }
// next / last run change on their own: refresh while the page is open (stopped by show() when leaving)
function scTick() { if (view !== 'sched' || !$('#scPage')) return scStop(); if (document.hidden) return; scLoad().then(scPaint).catch(() => {}); }
const scTestToast = (r) => (r.sent ? toast(`Test yuborildi (${fmt(r.sent)} ta admin)`) : toast("Test hech kimga yetib bormadi: botni /start qilganingizni tekshiring", true));

async function schedPage(el) {
  scStop();
  if (!productsCache.length) productsCache = await api('/products').catch(() => []);   // the "Mahsulot sahifasi" button lists them
  await scLoad();
  el.innerHTML = `<div id="scPage">
    <div class="card sc-top"><div class="card-h"><h3>${ic('clock')}Avtomatik xabarlar</h3><div class="row-act" style="align-items:center"><span class="tag" id="scCount"></span><button type="button" class="btn primary" id="scNew">${ic('plus')}Yangi avtomatik xabar</button></div></div>
      <p class="muted" style="margin:0;line-height:1.55">Xabarni bir marta yozasiz, bot uni o'zi belgilangan vaqtda yuboradi: bir marta, har N soatda, har kuni, haftaning tanlangan kunlarida yoki har oyda. Barcha vaqtlar <b>Toshkent vaqti</b> bilan.</p>
      <div id="scBusy"></div></div>
    <div class="card an-tips sc-tip"><div class="card-h"><h3>💡 Qanchalik tez-tez yuborish kerak?</h3></div><ul>
      <li>Juda tez-tez (masalan, <b>har soatda</b>) yuborilsa, odamlar botni ovozsiz qiladi yoki bloklaydi, keyin hech bir xabaringiz yetib bormaydi.</li>
      <li>Kuniga 1 marta yoki haftasiga 2-3 marta yetarli. «3 / 7 / 30 kundan beri kirmaganlar» uchun haftasiga 1-2 marta eng yaxshi natija beradi.</li>
      <li>Foydali narsa yozing: yangi mahsulot, chegirma, promokod. «🛍 Do'konni ochish» tugmasini qo'shing, shunda qaytish oson bo'ladi.</li>
      <li>Kechasi yubormang: 09:00 – 21:00 oralig'ini tanlang.</li></ul></div>
    <div id="scList" class="sc-list"></div></div>`;
  const page = $('#scPage');
  page.addEventListener('click', async (e) => {
    let b;
    if (e.target.closest('#scNew')) return scOpen(null);
    if ((b = e.target.closest('[data-scedit]'))) { const x = scFind(b.dataset.scedit); if (x) scOpen(x); return; }
    if ((b = e.target.closest('[data-sctest]'))) { b.disabled = true; const r = await act(() => api(`/schedules/${encodeURIComponent(b.dataset.sctest)}/test`, {})); b.disabled = false; if (r) scTestToast(r); return; }
    if ((b = e.target.closest('[data-scrun]'))) {
      const x = scFind(b.dataset.scrun); if (!x) return;
      if (!(await confirmDlg('Hozir yuborilsinmi?', `«${x.title}» hozir yuboriladi. Kimga: ${BC_SEG[x.seg] || x.seg} (${fmt(scData.audience?.[x.seg])} ta). Jadval o'zgarmaydi. Bekor qilib bo'lmaydi: avval «O'zimga test» bilan tekshiring.`, 'Yuborish'))) return;
      b.disabled = true;
      const r = await act(() => api(`/schedules/${encodeURIComponent(x.id)}/run`, {}));
      b.disabled = false;
      if (r) { toast(`Yuborish boshlandi: ${fmt(r.total)} ta qabul qiluvchi`); scRefresh(); }
      return;
    }
    if ((b = e.target.closest('[data-scdel]'))) {
      const x = scFind(b.dataset.scdel); if (!x) return;
      if (!(await confirmDlg("Avtomatik xabar o'chirilsinmi?", `«${x.title}» va uning fayli butunlay o'chadi. Vaqtincha to'xtatish uchun shunchaki o'ng yuqoridagi tugmani o'chiring.`, "O'chirish", true))) return;
      b.disabled = true;
      if (await act(() => api(`/schedules/${encodeURIComponent(x.id)}/delete`, {}), "O'chirildi")) { scData.items = scData.items.filter((q) => q !== x); scPaint(); scRefresh(); } else b.disabled = false;
    }
  });
  page.addEventListener('change', async (e) => {
    const t = e.target; if (!t.dataset.sctoggle) return;
    t.disabled = true;
    const r = await act(() => api(`/schedules/${encodeURIComponent(t.dataset.sctoggle)}/toggle`, { enabled: t.checked }), t.checked ? 'Yoqildi' : "To'xtatildi");
    t.disabled = false;
    if (!r) { t.checked = !t.checked; return; }
    scPut(r.item); scPaint();
  });
  scPaint();
  scStop();   // two overlapping opens of the page (slow first load) must not leave an orphan interval behind
  if (view === 'sched') scTimer = setInterval(scTick, 20000);
}
function scPaint() {
  const box = $('#scList'); if (!box || !scData) return;
  const d = scData, n = d.items.length, max = d.max || SC_MAX, now = scNow();
  $('#scCount').textContent = `${n} / ${max}`;
  const nb = $('#scNew'); nb.disabled = n >= max; nb.title = n >= max ? `Ko'pi bilan ${max} ta: yangisi uchun bittasini o'chiring` : '';
  $('#scBusy').innerHTML = d.broadcastRunning ? `<p class="sc-busy">${ic('send')}<span>Hozir xabar yuborilmoqda. Shu payt vaqti kelgan avtomatik xabar navbatda turadi: yuborish 1 soat ichida tugasa, kechikib yuboriladi, aks holda shu safar o'tkazib yuboriladi.</span></p>` : '';
  box.innerHTML = n ? d.items.map((x) => scCard(x, d, now)).join('') : `<div class="card sc-empty">${emptyState("Avtomatik xabar yo'q", "«Yangi avtomatik xabar» tugmasi bilan birinchisini yarating")}</div>`;
}
function scCard(x, d, now) {
  const id = esc(x.id), nb = kbCount(x.buttons || []), r = x.lastResult;
  const media = x.media ? `<span class="tag">${{ photo: '🖼', video: '🎬' }[x.media.kind] || '📎'} ${esc(MEDIA_L[x.media.kind] || 'Fayl')}</span>` : '';
  const next = !x.enabled ? `<span class="muted">To'xtatilgan: yuborilmaydi</span>` : x.nextRunAt ? `Keyingi: <b>${esc(scWhen(x.nextRunAt, now))}</b>`
    : `<span class="muted">${x.schedule?.kind === 'once' && x.runs ? "Yuborib bo'lingan" : "Keyingi vaqt yo'q"}</span>`;
  // a skipped moment is stored without a run time: its reason is shown on its own, never next to an older successful run
  const rTag = r ? `<span class="${r.skipped ? 'warn' : r.failed ? 'bad' : ''}">${esc(scResult(r))}</span>` : '';
  const last = r?.skipped ? `Oxirgi: ${rTag}${x.lastRunAt ? ` <span class="muted">(oxirgi yuborilgani: ${esc(scWhen(x.lastRunAt, now))})</span>` : ''}`
    : x.lastRunAt ? `Oxirgi: ${esc(scWhen(x.lastRunAt, now))}${rTag ? ` · ${rTag}` : ''}` : '<span class="muted">Hali yuborilmagan</span>';
  const plain = String(x.text || '').replace(/<[^>]+>/g, '').trim();
  return `<div class="card sc-card${x.enabled ? '' : ' off'}">
    <div class="sc-h"><div class="sc-t"><b>${esc(x.title)}</b><span class="sc-when">${ic('clock')}${esc(scText(x.schedule))}</span></div>
      <label class="switch" title="${x.enabled ? "Yoqilgan (o'chirish uchun bosing)" : "O'chirilgan (yoqish uchun bosing)"}"><input type="checkbox" data-sctoggle="${id}"${x.enabled ? ' checked' : ''}><i></i></label></div>
    <div class="sc-txt">${plain ? esc(plain) : '<i class="dim">(faqat fayl)</i>'}</div>
    <div class="sc-tags"><span class="tag acc">${esc(BC_SEG[x.seg] || x.seg)} · ${fmt(d.audience?.[x.seg])}</span>${media}${nb ? `<span class="tag">🔘 ${nb} tugma</span>` : ''}${x.silent ? '<span class="tag">🔕 ovozsiz</span>' : ''}</div>
    <div class="sc-st"><span>${next}</span><span>${last}</span>${x.runs ? `<span class="muted">Jami ${fmt(x.runs)} marta yuborilgan</span>` : ''}</div>
    <div class="sc-act"><button type="button" class="btn sm" data-scedit="${id}">${ic('edit')}Tahrirlash</button><button type="button" class="btn sm" data-sctest="${id}">${ic('send')}O'zimga test</button><button type="button" class="btn sm" data-scrun="${id}">${ic('play')}Hozir yuborish</button><button type="button" class="btn sm danger" data-scdel="${id}">${ic('trash')}O'chirish</button></div></div>`;
}

// ----- editor -----
function scWhenHtml(s) {
  const time = `<label class="field"><span>Soat</span><input type="time" name="sc_time" value="${esc(s.time)}" required></label>`;
  if (s.kind === 'once') return `<div class="two-f"><label class="field"><span>Sana</span><input type="date" name="sc_date" value="${esc(s.date)}" required></label>${time}</div>`;
  if (s.kind === 'hourly') return `<div class="two-f"><label class="field"><span>Har necha soatda</span><select name="sc_every">${Array.from({ length: 24 }, (_, i) => i + 1).map((v) => `<option value="${v}"${v === Number(s.every) ? ' selected' : ''}>${v === 1 ? 'Har soatda' : `Har ${v} soatda`}</option>`).join('')}</select></label>
    <label class="field"><span>Daqiqa</span><select name="sc_minute">${Array.from({ length: 60 }, (_, i) => `<option value="${i}"${i === Number(s.minute) ? ' selected' : ''}>:${p2(i)}</option>`).join('')}</select></label></div><p class="hint sc-note" id="scHours">${esc(scHoursText(s))}</p>`;
  if (s.kind === 'weekly') return `<div class="field"><span>Kunlar</span><div class="chips sc-wd">${[1, 2, 3, 4, 5, 6, 7].map((d) => `<button type="button" data-scwd="${d}" class="${s.days.map(Number).includes(d) ? 'on' : ''}" title="${SC_WDL[d]}">${SC_WD[d]}</button>`).join('')}</div></div><div class="two-f">${time}</div>`;
  if (s.kind === 'monthly') return `<div class="two-f"><label class="field"><span>Oyning kuni</span><select name="sc_monthday">${Array.from({ length: 31 }, (_, i) => i + 1).map((v) => `<option value="${v}"${v === Number(s.monthday) ? ' selected' : ''}>${v}-kuni</option>`).join('')}</select></label>${time}</div><p class="hint sc-note" id="scMday"${Number(s.monthday) >= 29 ? '' : ' hidden'}>Bu kun bo'lmagan oylarda (masalan, fevralda) xabar oyning oxirgi kunida yuboriladi.</p>`;
  return `<div class="two-f">${time}</div>`;
}
function scOpen(x) {
  if (!x && scData && scData.items.length >= (scData.max || SC_MAX)) return toast(`Ko'pi bilan ${scData.max || SC_MAX} ta avtomatik xabar: yangisi uchun bittasini o'chiring`, true);
  if (se) scClose();
  const now = scNow(), aud = scData?.audience || {};
  se = { id: x ? x.id : null, item: x, dirty: false, seq: 0, nt: null, seg: x?.seg && BC_SEG[x.seg] ? x.seg : 'all',
    rows: (x?.buttons || []).map((r) => r.map((b) => kbBtn(b.kind, b.text || '', { url: b.url || '', product: b.product || '' }))),
    sch: { ...scDefault(now), ...(x?.schedule || {}) },
    media: { mode: x?.media ? 'keep' : 'none', prev: x?.media ? 'keep' : 'none', file: null, kind: null, ready: false, url: null, uploaded: false, tok: null } };
  se.sch.days = [...(se.sch.days || [])].map(Number);
  const m = $('#sced');
  m.innerHTML = `<div class="ed-card sc-ed"><form id="scform" autocomplete="off" novalidate>
    <header class="ed-h"><div><h2>${x ? 'Avtomatik xabarni tahrirlash' : 'Yangi avtomatik xabar'}</h2><div class="muted">${x ? esc(x.title) : 'Xabarni yozing va qachon yuborilishini tanlang'}</div></div><button type="button" class="icon-btn" data-scclose aria-label="Yopish">${ic('x')}</button></header>
    <div class="ed-body">
      <section class="ed-sec full"><div class="sc-row1">
        <label class="field" data-scf="title"><span>Nomi * <em class="muted">(faqat sizga ko'rinadi)</em></span><input name="title" maxlength="60" value="${esc(x?.title || '')}" placeholder="Masalan: Haftalik chegirma eslatmasi"></label>
        <div class="field"><span>Holati</span><label class="switch" style="margin-top:8px"><input type="checkbox" name="enabled"${!x || x.enabled ? ' checked' : ''}><i></i>Yoqilgan</label></div></div></section>
      <section class="ed-sec"><h4>Xabar</h4>
        <div class="fmt-bar" style="margin-top:10px"><button type="button" class="btn sm" data-fmt="b" title="Qalin"><b>B</b></button><button type="button" class="btn sm" data-fmt="i" title="Qiya"><i>I</i></button><button type="button" class="btn sm" data-fmt="u" title="Tagiga chizilgan"><u>U</u></button><button type="button" class="btn sm" data-fmt="s" title="O'chirilgan"><s>S</s></button><button type="button" class="btn sm" data-fmt="blockquote">❝ Iqtibos</button><button type="button" class="btn sm" data-fmt="code">&lt;/&gt;</button><button type="button" class="btn sm" data-fmt="tg-spoiler">Spoyler</button><button type="button" class="btn sm" data-scemoji>😊</button><select id="scTpl" class="btn sm" style="margin-left:auto;width:auto;min-width:130px"><option value="">Shablon…</option>${SC_TPL.map((t, i) => `<option value="${i}">${esc(t[0])}</option>`).join('')}</select></div>
        <div data-scf="text"><textarea name="text" id="scText" style="min-height:180px" maxlength="4000" placeholder="Xabar matni…">${esc(x?.text || '')}</textarea><div class="sc-cnt muted" id="scCnt"></div></div>
        <div class="bc-media" data-scf="media"><label class="drop"><input type="file" id="scFile" accept="${MEDIA_ACCEPT}" hidden>${ic('plus')}<span id="scFileNm"></span></label>
          <div class="bc-mrow" id="scMRow" hidden><span class="muted" id="scMInfo"></span><label class="bc-silent" id="scAsDocL" style="margin:0"><input type="checkbox" id="scAsDoc"> Fayl sifatida (siqmasdan)</label><button type="button" class="btn sm" id="scMUndo" hidden>Qaytarish</button><button type="button" class="btn sm danger" id="scMDel">Olib tashlash</button></div>
          <div class="prog hidden" id="scMProg"><i></i></div></div>
        <div class="kb" id="scKb" data-scf="buttons"></div>
        <label class="bc-silent"><input type="checkbox" name="silent"${x?.silent ? ' checked' : ''}> Ovozsiz yuborish <em class="muted">(bildirishnoma tovushisiz)</em></label>
      </section>
      <section class="ed-sec"><h4>Telegramdagi ko'rinishi</h4><div class="bubble-wrap sc-prev"><div id="scPrevMedia"></div><div class="bubble" id="scPrev"></div><div id="scPrevKb"></div><div class="bubble-meta muted" id="scPrevMeta"></div></div></section>
      <section class="ed-sec full"><h4>Kimga</h4><div class="chips sc-seg" id="scSeg" data-scf="seg">${Object.entries(BC_SEG).map(([k, v]) => `<button type="button" class="${k === se.seg ? 'on' : ''}" data-scseg="${k}">${esc(v)} <b>${fmt(aud[k])}</b></button>`).join('')}</div></section>
      <section class="ed-sec full"><h4>Qachon <em class="muted" style="text-transform:none;letter-spacing:0">(Toshkent vaqti)</em></h4>
        <div class="seg sc-kind" id="scKind">${Object.entries(SC_KIND).map(([k, l]) => `<button type="button" data-sckind="${k}">${l}</button>`).join('')}</div>
        <div id="scWhen" data-scf="schedule"></div>
        <div class="sc-next"><b>Keyingi yuborishlar:</b><div id="scNext" class="muted">…</div></div></section>
    </div>
    <div id="scErr" class="form-err sc-err" hidden></div>
    <footer class="ed-f"><button type="button" class="btn" data-scclose>Bekor qilish</button><span class="row-act"><button type="button" class="btn" id="scTest">${ic('send')}O'zimga test</button><button class="btn primary" id="scSave">${ic('check')}Saqlash</button></span></footer>
  </form></div>`;
  m.hidden = false; document.body.classList.add('noscroll');
  const f = $('#scform');
  f.addEventListener('submit', (e) => { e.preventDefault(); scSave(); });
  const onEdit = (e) => {
    if (!se) return; const t = e.target;
    if (t.id === 'scFile' || t.id === 'scAsDoc' || t.id === 'scTpl') return;
    se.dirty = true;
    const bad = t.closest('.sc-bad'); if (bad) { bad.classList.remove('sc-bad'); bad.querySelector('.ferr')?.remove(); $('#scErr').hidden = true; }
    if (t.name?.startsWith('sc_') || t.name === 'enabled') { scReadWhen(); scNextSoon(); }
    scUpd();
  };
  f.addEventListener('input', onEdit); f.addEventListener('change', onEdit);
  f.addEventListener('click', (e) => {
    if (!se) return; let b;
    if (e.target.closest('[data-scclose]')) return void scTryClose();
    if ((b = e.target.closest('[data-sckind]'))) { se.sch.kind = b.dataset.sckind; se.dirty = true; return scWhenPaint(); }
    if ((b = e.target.closest('[data-scwd]'))) {
      const d = Number(b.dataset.scwd), i = se.sch.days.indexOf(d);
      if (i >= 0) se.sch.days.splice(i, 1); else se.sch.days.push(d);
      b.classList.toggle('on', i < 0); se.dirty = true; scNextSoon(); return scUpd();
    }
    if ((b = e.target.closest('[data-scseg]'))) { se.seg = b.dataset.scseg; $$('#scSeg [data-scseg]').forEach((q) => q.classList.toggle('on', q === b)); se.dirty = true; return scUpd(); }
    if (e.target.closest('[data-scemoji]')) { const t = $('#scText'), em = ['🔥', '🎁', '✅', '🚀', '⭐', '📣', '💡', '🎬', '👇', '❤️', '👋', '⏳']; const i = (se.em = ((se.em ?? -1) + 1) % em.length); t.setRangeText(em[i], t.selectionStart, t.selectionEnd, 'end'); se.dirty = true; scUpd(); return t.focus(); }
    if (e.target.closest('#scTest')) return void scTestDraft();
    if (e.target.closest('#scMDel')) return void scMediaDrop();
    if (e.target.closest('#scMUndo')) { scMediaDrop(); se.media.mode = 'keep'; se.dirty = true; scMediaShow(); return scUpd(); }
  });
  $('#scTpl').addEventListener('change', async (e) => {
    const v = e.target.value; e.target.value = ''; if (v === '') return;
    const t = $('#scText');
    if (t.value.trim() && !(await confirmDlg('Matn almashtirilsinmi?', 'Yozilgan matn shablon bilan almashtiriladi.', 'Almashtirish'))) return;
    t.value = SC_TPL[Number(v)][1]; se.dirty = true; scUpd(); t.focus();
  });
  $('#scFile').addEventListener('change', (e) => {
    const file = e.target.files[0]; if (!file || !se) return;
    const md = se.media; if (md.url) URL.revokeObjectURL(md.url);
    if (md.mode !== 'pending') md.prev = md.mode;
    Object.assign(md, { file, kind: mediaKind(file, false), url: URL.createObjectURL(file), mode: 'pending', ready: false });
    $('#scAsDoc').checked = false; se.dirty = true; scUpload();
  });
  $('#scAsDoc').addEventListener('change', (e) => { if (!se?.media.file) return; se.media.kind = mediaKind(se.media.file, e.target.checked); scUpload(); });
  kbMount($('#scKb'), se.rows, () => { if (se) { se.dirty = true; scUpd(); } });
  scWhenPaint(); scMediaShow();
  (x ? $('#scText') : f.elements.title).focus({ preventScroll: true });
}
function scWhenPaint() {
  if (!se) return;
  $('#scWhen').innerHTML = scWhenHtml(se.sch);
  $$('#scKind [data-sckind]').forEach((b) => b.classList.toggle('on', b.dataset.sckind === se.sch.kind));
  scNextSoon(); scUpd();
}
function scReadWhen() {
  const f = $('#scform'); if (!f || !se) return; const g = (n) => f.elements[n], s = se.sch;
  if (g('sc_time')) s.time = g('sc_time').value;
  if (g('sc_date')) s.date = g('sc_date').value;
  if (g('sc_every')) s.every = Number(g('sc_every').value);
  if (g('sc_minute')) s.minute = Number(g('sc_minute').value);
  if (g('sc_monthday')) s.monthday = Number(g('sc_monthday').value);
  if ($('#scHours')) $('#scHours').textContent = scHoursText(s);
  if ($('#scMday')) $('#scMday').hidden = s.monthday < 29;
}
// the next 5 times come from the server (POST /schedules/next): the one place that knows the rules, so the preview cannot disagree with what really happens
function scNextSoon() {
  if (!se) return; clearTimeout(se.nt);
  const box = $('#scNext'), s = scSchedule(se.sch), mine = se, my = ++se.seq;
  const local = s.kind === 'weekly' && !s.days.length ? 'Kamida bitta kunni tanlang' : 'time' in s && !/^\d{2}:\d{2}$/.test(s.time || '') ? 'Soatni kiriting' : s.kind === 'once' && !s.date ? 'Sanani kiriting' : '';
  if (local) { box.innerHTML = `<span class="warn">${esc(local)}</span>`; return; }
  box.classList.add('sc-wait');
  se.nt = setTimeout(async () => {
    let r, err = null;
    try { r = await api('/schedules/next', { schedule: s }); } catch (e) { err = e; }
    if (se !== mine || my !== se.seq) return;
    const b = $('#scNext'); b.classList.remove('sc-wait');
    if (err) { b.innerHTML = `<span class="bad">${esc(err.message)}</span>`; return; }
    const now = scNow(), off = !$('#scform').elements.enabled.checked, next = r.next || [];
    b.innerHTML = (next.length ? `<ol class="sc-nl">${next.map((ms) => `<li><b>${SC_WD[SC_WDN[scParts(ms).weekday]] || ''}</b> ${esc(scWhen(ms, now))}</li>`).join('')}</ol>`
      : `<span class="warn">${s.kind === 'once' ? "Bu vaqt o'tib ketgan: kelajakdagi sana va soatni tanlang" : "Yaqin orada yuborish vaqti yo'q"}</span>`)
      + (off ? `<p class="hint" style="margin:6px 0 0">O'chirilgan: yoqmaguningizcha yuborilmaydi.</p>` : '');
  }, 350);
}
function scUpd() {
  const f = $('#scform'); if (!f || !se) return; const t = f.elements.text.value;
  $('#scCnt').textContent = `${t.length} / 4000`;
  $('#scPrev').innerHTML = t.trim() ? bubbleText(t) : '<i class="dim">Matn shu yerda ko\'rinadi…</i>';
  $('#scPrevKb').innerHTML = kbPreview(se.rows);
  $('#scPrevMeta').textContent = `${f.elements.silent.checked ? '🔕 ovozsiz · ' : ''}${BC_SEG[se.seg] || ''} · ${fmt(scData?.audience?.[se.seg])} ta · ${scText(scSchedule(se.sch))}`;
}
function scMediaShow() {
  if (!se) return; const md = se.media, it = se.item?.media, box = $('#scPrevMedia');
  const local = md.mode === 'pending' && md.file;
  $('#scMRow').hidden = !(local || it);
  $('#scMDel').hidden = !(local || (it && md.mode === 'keep'));
  $('#scMUndo').hidden = !(it && md.mode === 'none');
  $('#scAsDocL').hidden = !(local && /^(image|video)\//.test(md.file.type));
  $('#scFileNm').innerHTML = local || md.mode === 'keep' ? 'Boshqa fayl bilan almashtirish' : 'Rasm, video yoki fayl biriktirish <em class="muted">(ixtiyoriy · rasm 10 MB, video/fayl 48 MB gacha)</em>';
  box.innerHTML = '';
  if (local) {
    $('#scMInfo').textContent = `${MEDIA_L[md.kind]} · ${md.file.name} · ${sizeOf(md.file.size)}${md.ready ? ' · tayyor ✓' : ' · yuklanmoqda…'}`;
    if (md.kind === 'photo') box.innerHTML = `<img class="bmedia" src="${esc(md.url)}" alt="">`;
    else if (md.kind === 'video') box.innerHTML = `<video class="bmedia" src="${esc(md.url)}" controls playsinline preload="metadata"></video>`;
    else box.innerHTML = `<div class="bmedia bdoc">${ic('box')}<span>${esc(md.file.name)}</span></div>`;
  } else if (it && md.mode === 'keep') {
    $('#scMInfo').textContent = `${MEDIA_L[it.kind] || 'Fayl'} · ${it.filename || ''}${it.size ? ' · ' + sizeOf(it.size) : ''} · saqlangan`;
    box.innerHTML = `<div class="bmedia bdoc">${ic(it.kind === 'photo' ? 'image' : it.kind === 'video' ? 'play' : 'box')}<span>${esc(it.filename || MEDIA_L[it.kind] || 'Fayl')}</span></div>`;
  } else if (it) $('#scMInfo').textContent = `Saqlangan fayl (${it.filename || MEDIA_L[it.kind] || ''}) saqlaganda olib tashlanadi`;
}
async function scUpload() {
  const mine = se, md = se.media, file = md.file, tok = (md.tok = {}); md.ready = false; scMediaShow();
  const pg = $('#scMProg'); pg.classList.remove('hidden'); const bar = pg.querySelector('i'); bar.style.width = '0';
  try {
    await xhrPut(`${BASE}/api/schedules/media?kind=${md.kind}&name=${encodeURIComponent(file.name)}`, file, (r) => { if (md.tok === tok) bar.style.width = Math.round(r * 100) + '%'; }, { 'x-admin': '1' });
    if (md.tok === tok) { md.ready = true; md.uploaded = true; }
  } catch (e) {
    if (md.tok !== tok) return;
    toast(e.message, true); md.file = null; md.mode = md.prev; if (md.url) URL.revokeObjectURL(md.url); md.url = null; if (se === mine) $('#scFile').value = '';
  }
  if (se !== mine || md.tok !== tok) return;
  pg.classList.add('hidden'); scMediaShow(); scUpd();
}
// drops the picked file (and the server's pending copy); a stored attachment of the item is marked for removal
function scMediaDrop() {
  const md = se.media; md.tok = null;
  if (md.url) URL.revokeObjectURL(md.url);
  if (md.uploaded) api('/schedules/media/clear', {}).catch(() => {});
  Object.assign(md, { file: null, kind: null, url: null, ready: false, uploaded: false, mode: 'none' });
  $('#scFile').value = ''; $('#scMProg').classList.add('hidden'); se.dirty = true; scMediaShow(); scUpd();
}
function scErr(msg, field) {
  const box = $('#scErr'); box.textContent = msg; box.hidden = false;
  const el = field && $(`#scform [data-scf="${field}"]`);
  if (!el) return box.scrollIntoView({ block: 'nearest' });
  el.classList.add('sc-bad'); el.querySelector('.ferr')?.remove(); el.insertAdjacentHTML('beforeend', `<div class="ferr">${esc(msg)}</div>`);
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.querySelector('input:not([type=file]):not([type=checkbox]),textarea')?.focus({ preventScroll: true });
}
function scClearErrs() { $('#scErr').hidden = true; $$('#scform .sc-bad').forEach((x) => { x.classList.remove('sc-bad'); x.querySelector('.ferr')?.remove(); }); }
async function scSave() {
  if (!se) return; const f = $('#scform'), md = se.media, mine = se; scClearErrs(); scReadWhen();
  const title = f.elements.title.value.trim(), text = f.elements.text.value;
  if (!title) return scErr('Nomini yozing', 'title');
  if (md.mode === 'pending' && !md.ready) return scErr('Fayl hali yuklanmoqda: biroz kuting', 'media');
  if (!text.trim() && !(md.mode === 'keep' || md.mode === 'pending')) return scErr('Matn yozing yoki fayl biriktiring', 'text');
  if (se.sch.kind === 'weekly' && !se.sch.days.length) return scErr('Kamida bitta kunni tanlang', 'schedule');
  const body = { title, text, buttons: kbPayload(se.rows), seg: se.seg, silent: f.elements.silent.checked, enabled: f.elements.enabled.checked, schedule: scSchedule(se.sch), media: se.id ? md.mode : md.mode === 'pending' ? 'pending' : 'none' };
  const btn = $('#scSave'); btn.disabled = true;
  try {
    const r = await api(se.id ? `/schedules/${encodeURIComponent(se.id)}` : '/schedules', body);
    if (se !== mine) return;
    md.uploaded = false;   // the server took the pending file: closing must not clear it
    scPut(r.item); scClose(); scPaint();
    toast(r.item?.enabled && r.item.nextRunAt ? `Saqlandi · keyingi: ${scWhen(r.item.nextRunAt, scNow())}` : 'Saqlandi');
    scRefresh();
  } catch (e) { if (se === mine && e.message !== 'Sessiya tugadi') scErr(e.message, e.field); }
  finally { btn.disabled = false; }
}
async function scTestDraft() {
  const f = $('#scform'), md = se.media, text = f.elements.text.value;
  if (md.mode === 'pending' && !md.ready) return toast('Fayl hali yuklanmoqda: biroz kuting', true);
  const pend = md.mode === 'pending';
  if (!text.trim() && !pend) return toast(md.mode === 'keep' ? "Saqlangan fayl bilan sinash uchun ro'yxatdagi «O'zimga test» tugmasini bosing" : 'Avval matn yozing yoki fayl biriktiring', true);
  const b = $('#scTest'); b.disabled = true;
  const r = await act(() => api('/schedules/test', { text, buttons: kbPayload(se.rows), seg: se.seg, silent: f.elements.silent.checked, media: pend ? 'pending' : 'none' }));
  b.disabled = false;
  if (!r) return;
  scTestToast(r);
  if (md.mode === 'keep') toast("Saqlangan fayl bu testga qo'shilmadi: uni ro'yxatdagi «O'zimga test» bilan tekshiring");
}
async function scTryClose() { if (se?.dirty && !(await confirmDlg('Saqlanmagan o\'zgarishlar bor', "Yopsangiz, yozganlaringiz saqlanmaydi.", 'Yopish', true))) return; scClose(); }
function scClose() {
  if (!se) return; clearTimeout(se.nt);
  if (se.media.url) URL.revokeObjectURL(se.media.url);
  if (se.media.uploaded) api('/schedules/media/clear', {}).catch(() => {});   // an uploaded but never saved file must not ride along with the next save
  se = null; const m = $('#sced'); m.hidden = true; m.innerHTML = ''; document.body.classList.remove('noscroll');
}
$('#sced').addEventListener('click', (e) => { if (e.target.id === 'sced') scTryClose(); });

// ---------- events ----------
document.addEventListener('change', async (e) => {
  if (e.target.dataset?.paym) {
    const el = e.target; const k = el.dataset.paym;
    el.disabled = true;
    const r = await act(() => api('/settings', { pay_methods: { [k]: el.checked } }), el.checked ? 'Yoqildi' : "O'chirildi");
    if (!r) el.checked = !el.checked;
    if (view === 'settings') show('settings');
    return;
  }
  if (e.target.id !== 'balcur') return;
  const x = e.target.value === 'XTR'; $('#quickUzs').hidden = x; $('#quickXtr').hidden = !x;
  $('#balform').delta.placeholder = x ? '+100 yoki -50 (Stars)' : '+50000 yoki -20000';
});
document.addEventListener('click', async (e) => {
  const t = e.target;
  let x;
  if ((x = t.closest('[data-pg]'))) { const [k, p] = x.dataset.pg.split(':'); st[k].page = Math.max(1, Number(p)); return show(view); }
  if ((x = t.closest('[data-go]'))) return show(x.dataset.go);
  if ((x = t.closest('[data-psec]'))) { pfilter.sec = x.dataset.psec; pfilter.cat = ''; pfilter.kind = ''; return drawProducts(); }
  if ((x = t.closest('[data-gosec]'))) { pfilter.sec = x.dataset.gosec; pfilter.cat = ''; pfilter.kind = ''; return show('products'); }
  if ((x = t.closest('[data-stock]'))) return void act(() => openStock(x.dataset.stock));
  if (t.id === 'stockmodal') return void tryCloseStock();
  if ((x = t.closest('[data-clear]')) && ed?.clear) {
    const k = x.dataset.clear, box = $(`#cur-${k}`); ed.clear[k] = !ed.clear[k];
    if (ed.clear[k]) { ed.orig[k] = box.innerHTML; box.innerHTML = '<span class="dim">Saqlaganda olib tashlanadi</span>'; ed.files[k] = null; ed.keys[k] = null; } else box.innerHTML = ed.orig[k];
    x.textContent = ed.clear[k] ? 'Qaytarish' : 'Olib tashlash'; return;
  }
  if ((x = t.closest('[data-seg]'))) { chartState.metric = x.dataset.seg; return renderChart(); }
  if (t.closest('[data-pnew-promo]')) return openPromo(null);
  if ((x = t.closest('[data-promo-edit]'))) return openPromo(Number(x.dataset.promoEdit));
  if ((x = t.closest('[data-promo-users]'))) return void act(() => openPromoUsers(Number(x.dataset.promoUsers)));
  if (t.closest('[data-pm-rand]')) { $('#promoform').code.value = randCode(); return; }
  if (t.closest('[data-pm-close]') || t.id === 'pmodal') { $('#pmodal').hidden = true; ttStop(); return; }
  if ((x = t.closest('[data-i18n]'))) { i18nDialog(x.dataset.i18n).catch((e) => toast(e.message, true)); return; }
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
  if ((x = t.closest('[data-dmtpl]'))) {
    const ta = $('#dmText'); const tpl = DM_TPL[Number(x.dataset.dmtpl)][1];
    if (ta.value.trim() && !(await confirmDlg('Matn almashtirilsinmi?', 'Yozilgan matn shablon bilan almashtiriladi.', 'Almashtirish'))) return;
    ta.value = tpl; ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus(); return;
  }
  if ((x = t.closest('[data-dmname]'))) { const ta = $('#dmText'); ta.setRangeText('{ism}', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus(); return; }
  if ((x = t.closest('[data-quick]'))) { const f = $('#balform'); f.delta.value = x.dataset.quick; f.delta.focus(); return; }
  if ((x = t.closest('[data-fmt]'))) {
    const ta = x.closest('form')?.querySelector('textarea') || $('#bText'); const tag = x.dataset.fmt; const [a, b] = [ta.selectionStart, ta.selectionEnd];
    ta.setRangeText(`<${tag}>${ta.value.slice(a, b) || 'matn'}</${tag}>`, a, b, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus(); return;
  }
  if ((x = t.closest('[data-block]'))) {
    const block = x.dataset.block === '1';
    if (!(await confirmDlg(block ? 'Bloklashmi?' : 'Blokdan chiqarasizmi?', block ? "Foydalanuvchi botdan foydalana olmaydi." : 'Foydalanuvchi yana botdan foydalana oladi.', block ? 'Bloklash' : 'Chiqarish', block))) return;
    if (await act(() => api(`/users/${dstate.id}/block`, { blocked: block }), 'Bajarildi')) openUser(dstate.id, 'info');
    return;
  }
  if ((x = t.closest('[data-oact]'))) {
    const [a, id] = x.dataset.oact.split(':');
    const cfg = { approve: ['Chekni tasdiqlaysizmi?', 'Mahsulot foydalanuvchiga darhol yuboriladi.', 'Tasdiqlash', false], reject: ['Chekni rad etasizmi?', "Foydalanuvchiga qayta chek yuborish so'raladi.", 'Rad etish', true], refund: ['Stars qaytarilsinmi?', "Mablag' foydalanuvchiga qaytariladi.", 'Qaytarish', true], redeliver: ['Mahsulot qayta yuborilsinmi?', 'Foydalanuvchiga mahsulot (xarid ma\'lumoti) yana jo\'natiladi.', 'Yuborish', false] }[a];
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
  e.target.classList?.remove('invalid'); e.target.closest?.('.field')?.querySelector('.ferr')?.replaceWith();
  if (e.target.name === 'slug') ed.idTouched = true;
  if (e.target.name === 'name' && ed.isNew && !ed.idTouched) $('#pform').slug.value = slug(e.target.value);
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (ed && t.matches('#pform [name=delivery], #pform [name=stock_mode]')) syncKind();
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
  if (f.id === 'dmform') return sendDm(f);
  if (f.id === 'balform') {
    const r = await act(() => api(`/users/${f.dataset.uid}/balance`, { delta: fd.delta, note: fd.note, cur: fd.cur, paid: !!$('#balpaid')?.checked }), 'Balans yangilandi');
    if (r) openUser(f.dataset.uid, 'info');
  } else if (f.id === 'grantform') {
    if (!(await confirmDlg('Mahsulot sovg\'a qilinsinmi?', 'Mahsulot bepul beriladi va foydalanuvchiga botda yuboriladi (zaxirali mahsulotdan bitta element olinadi).', 'Berish'))) return;
    const r = await act(() => api(`/users/${f.dataset.uid}/grant`, { product: fd.product }));
    if (r) { toast(r.delivered ? 'Berildi va yuborildi' : 'Berildi, lekin yuborilmadi (mijoz botni boshlaganmi?)', !r.delivered); openUser(f.dataset.uid, 'orders'); }
  } else if (f.id === 'sform') {
    await act(() => api('/settings', { card_text: fd.card_text }), 'Saqlandi');
  } else if (f.id === 'bform') {
    const seg = $('#bSeg .on')?.dataset.bseg || 'all';
    if (!(await confirmDlg('Xabar yuborilsinmi?', `${BC_SEG[seg]} yuboriladi (${$('#bAud').textContent}). Bekor qilib bo'lmaydi - avval "O'zimga test" bilan tekshiring.`, 'Yuborish'))) return;
    if (await act(() => api('/broadcast', { text: fd.text, media: $('#bMRow') && !$('#bMRow').hidden && !$('#bSend').disabled, seg, buttons: kbPayload(bcDraftRows || []), silent: !!f.silent.checked }), 'Yuborish boshlandi')) watchBroadcast();
  }
});

// ---------- boot ----------
(async () => { try { await api('/me'); await enter(); } catch { showLogin(); } })();
