'use strict';
const BASE = '/telegram-plugin';
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const dt = (s) => (s ? new Date(s * 1000).toLocaleString('uz-UZ', { hour12: false }) : '-');
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
const STATUS = { pending: 'Kutilmoqda', awaiting_receipt: 'Chek kutilmoqda', review: 'Tekshiruvda', paid: "To'langan", rejected: 'Rad etilgan', refunded: 'Qaytarilgan' };
const METHOD = { stars: '⭐ Stars', card: '💳 Karta', balance: '💰 Balans', grant: '🎁 Sovg\'a' };
const pill = (s) => `<span class="pill ${esc(s)}">${esc(STATUS[s] || s)}</span>`;
const who = (r) => `${esc(r.first_name || '-')}${r.username ? ` <span class="muted">@${esc(r.username)}</span>` : ''}`;
const money = (o) => (o.currency === 'XTR' ? `⭐ ${fmt(o.amount)}` : `${fmt(o.amount)} so'm`);

let view = 'dash';
const st = { users: { q: '', page: 1 }, orders: { status: '', page: 1 } };

async function api(path, body) {
  const opt = { credentials: 'same-origin', headers: {} };
  if (body !== undefined) { opt.method = 'POST'; opt.headers['content-type'] = 'application/json'; opt.headers['x-admin'] = '1'; opt.body = JSON.stringify(body); }
  const r = await fetch(`${BASE}/api${path}`, opt);
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && d.error === 'auth') { showLogin(); throw new Error('Sessiya tugadi'); }
  if (!r.ok) throw new Error(d.error || `Xato ${r.status}`);
  return d;
}

let tt;
function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(tt); tt = setTimeout(() => (t.hidden = true), 3500);
}
const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(e.message, true); return null; } };

// ---------- shell ----------
function showLogin() { $('#shell').hidden = true; $('#login').hidden = false; $('#pw').value = ''; }
async function enter() { $('#login').hidden = true; $('#shell').hidden = false; await show(view); }

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#lerr'); err.hidden = true;
  const btn = e.target.querySelector('button'); btn.disabled = true;
  try {
    const r = await fetch(`${BASE}/api/login`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: $('#lg').value, password: $('#pw').value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { err.textContent = d.error || 'Xatolik'; err.hidden = false; } else await enter();
  } catch { err.textContent = 'Server bilan aloqa yo\'q'; err.hidden = false; }
  btn.disabled = false;
});
$('#logout').addEventListener('click', async () => { await act(() => api('/logout', {})); showLogin(); });
$('#nav').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) show(b.dataset.v); });
$('#mclose').addEventListener('click', closeModal);
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
function openModal(html) { $('#mbody').innerHTML = html; $('#modal').hidden = false; }
function closeModal() { $('#modal').hidden = true; $('#mbody').innerHTML = ''; }

async function show(v) {
  view = v;
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  const el = $('#view');
  el.innerHTML = '<p class="muted">Yuklanmoqda...</p>';
  try { await ({ dash, users, orders, products, settings, broadcast }[v])(el); } catch (e) { if (e.message !== 'Sessiya tugadi') el.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

function pager(page, total, per, key) {
  const pages = Math.max(1, Math.ceil(total / per));
  return `<div class="pager"><span>${total} ta · ${page}/${pages}</span><button class="btn sm" data-pg="${key}:${page - 1}" ${page <= 1 ? 'disabled' : ''}>←</button><button class="btn sm" data-pg="${key}:${page + 1}" ${page >= pages ? 'disabled' : ''}>→</button></div>`;
}

// ---------- dashboard ----------
async function dash(el) {
  const d = await api('/dashboard');
  const s = d.stats;
  const badge = $('#badge'); badge.hidden = !s.review; badge.textContent = s.review;
  const max = Math.max(1, ...d.sales.map((x) => Number(x.n)));
  const bars = d.sales.length ? d.sales.map((x) => `<div class="bar" title="${esc(x.d)}: ${x.n} ta, ${fmt(x.uzs)} so'm, ⭐${fmt(x.stars)}"><i style="height:${Math.max(3, (Number(x.n) / max) * 100)}px"></i><b>${x.n}</b><span>${esc(x.d.slice(5))}</span></div>`).join('') : '<p class="muted">So\'nggi 14 kunda sotuv yo\'q</p>';
  el.innerHTML = `<h2>📊 Dashboard</h2>
    <div class="cards">
      <div class="stat"><small>Foydalanuvchilar</small><b>${fmt(s.users)}</b></div>
      <div class="stat"><small>Telefon ulagan</small><b>${fmt(s.phones)}</b></div>
      <div class="stat"><small>To'langan buyurtmalar</small><b>${fmt(s.paid)}</b></div>
      <div class="stat"><small>Stars tushumi</small><b>⭐ ${fmt(s.stars)}</b></div>
      <div class="stat"><small>So'm tushumi</small><b>${fmt(s.uzs)}</b></div>
      <div class="stat"><small>Chek kutmoqda</small><b class="${s.review ? 'warn' : ''}">${fmt(s.review)}</b></div>
      <div class="stat"><small>Referallar</small><b>${fmt(s.referrals)}</b></div>
      <div class="stat"><small>Balanslar jami</small><b>${fmt(s.balances)}</b></div>
    </div>
    <div class="panel"><h3>So'nggi 14 kun (sotuvlar soni)</h3><div class="bars">${bars}</div></div>
    <div class="panel"><h3>🏆 Eng ko'p sotilgan</h3>${s.perProduct.length ? s.perProduct.slice(0, 8).map((r) => `<div class="row"><b>${esc(r.product_id)}</b><span class="muted">${r.n} ta</span></div>`).join('') : '<p class="muted">Hali sotuv yo\'q</p>'}</div>
    <div class="panel"><h3>🕓 Tasdiq kutayotgan cheklar</h3>${d.pending.length ? ordersTable(d.pending) : '<p class="muted">Yo\'q</p>'}</div>`;
}

// ---------- users ----------
async function users(el) {
  const { q, page } = st.users;
  const d = await api(`/users?q=${encodeURIComponent(q)}&page=${page}`);
  el.innerHTML = `<h2>👥 Foydalanuvchilar</h2>
    <form class="tools" id="uform"><input id="uq" placeholder="Ism, @username, telefon yoki ID" value="${esc(q)}"><button class="btn primary">Qidirish</button></form>
    <div class="tablewrap"><table><thead><tr><th>ID</th><th>Foydalanuvchi</th><th>Telefon</th><th>Balans</th><th>Xaridlar</th><th>Referal</th><th>Qo'shildi</th></tr></thead><tbody>
    ${d.rows.map((r) => `<tr class="click" data-uid="${r.telegram_id}"><td>${r.telegram_id}</td><td>${who(r)} ${r.is_blocked ? '<span class="pill rejected">blok</span>' : ''}${r.is_admin ? ' <span class="pill">admin</span>' : ''}</td><td>${esc(r.phone || '-')} ${r.phone_verified ? '✅' : ''}</td><td>${fmt(r.balance_uzs)}</td><td>${r.purchases_count}</td><td>${r.referrals_count} / ${fmt(r.referral_earned)}</td><td>${dt(r.created_at)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Topilmadi</td></tr>'}
    </tbody></table></div>${pager(d.page, d.total, d.per, 'users')}`;
}

async function userModal(id) {
  const d = await api(`/users/${id}`);
  const p = d.profile;
  const prods = await api('/products');
  openModal(`<h2 style="margin:0">${esc(`${p.first_name} ${p.last_name || ''}`.trim())} ${p.username ? `<span class="muted">@${esc(p.username)}</span>` : ''}</h2>
    <dl class="kv" style="margin-top:12px"><dt>Telegram ID</dt><dd>${p.telegram_id}</dd><dt>Telefon</dt><dd>${esc(p.phone || '-')} ${p.phone_verified ? '✅' : ''}</dd>
    <dt>Balans</dt><dd><b>${fmt(p.balance_uzs)} so'm</b></dd><dt>Referal kodi</dt><dd>${esc(p.referral_code)}${d.user.referred_by ? ` · taklif qilgan: ${d.user.referred_by}` : ''}</dd>
    <dt>Referallar</dt><dd>${p.referrals_count} ta · ${fmt(p.referral_earned)} so'm</dd><dt>Qo'shildi</dt><dd>${dt(Math.floor(new Date(p.created_at).getTime() / 1000))}</dd></dl>
    <h3>💰 Balansni o'zgartirish</h3>
    <form class="row" id="balform" data-uid="${id}"><input name="delta" placeholder="+50000 yoki -20000" style="max-width:190px" required><input name="note" placeholder="Izoh" style="max-width:240px"><button class="btn primary">Saqlash</button></form>
    <h3>🎁 Plagin berish</h3>
    <form class="row" id="grantform" data-uid="${id}"><select name="product" style="max-width:260px">${prods.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select><button class="btn">Berish va yuborish</button></form>
    <h3>⛔ Holat</h3><button class="btn ${d.user.is_blocked ? 'good' : 'danger'}" id="blockbtn" data-uid="${id}" data-blocked="${d.user.is_blocked ? 0 : 1}">${d.user.is_blocked ? 'Blokdan chiqarish' : 'Bloklash'}</button>
    <h3>🛍 Buyurtmalar</h3>${d.orders.length ? `<div class="tablewrap"><table><tbody>${d.orders.map((o) => `<tr><td>#${o.id}</td><td>${esc(o.product_name)}</td><td>${METHOD[o.method] || o.method}</td><td>${money(o)}</td><td>${pill(o.status)}</td><td>${dt(o.created_at)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Yo\'q</p>'}
    <h3>🧮 Balans tarixi</h3>${d.tx.length ? `<div class="tablewrap"><table><tbody>${d.tx.map((t) => `<tr><td class="${t.delta > 0 ? 'ok' : 'bad'}">${t.delta > 0 ? '+' : ''}${fmt(t.delta)}</td><td>${fmt(t.balance_after)}</td><td>${esc(t.type)}</td><td>${esc(t.note || '')}</td><td>${dt(t.created_at)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Yo\'q</p>'}
    <h3>👥 Taklif qilganlari</h3>${d.refs.length ? d.refs.map((r) => `<div class="row"><span>${who(r)}</span><span class="muted">${fmt(r.total_bonus)} so'm</span></div>`).join('') : '<p class="muted">Yo\'q</p>'}`);
}

// ---------- orders ----------
function ordersTable(rows) {
  return `<div class="tablewrap"><table><thead><tr><th>#</th><th>Foydalanuvchi</th><th>Mahsulot</th><th>Usul</th><th>Summa</th><th>Holat</th><th>Sana</th><th></th></tr></thead><tbody>
  ${rows.map((o) => `<tr><td>#${o.id}</td><td class="click" data-uid="${o.user_id}">${who(o)}</td><td>${esc(o.product_name)}</td><td>${METHOD[o.method] || o.method}</td><td>${money(o)}</td><td>${pill(o.status)}</td><td>${dt(o.paid_at || o.created_at)}</td>
  <td class="row">${o.has_receipt ? `<button class="btn sm" data-receipt="${o.id}">🧾 Chek</button>` : ''}
  ${o.status === 'review' ? `<button class="btn sm good" data-oact="approve:${o.id}">✅</button><button class="btn sm danger" data-oact="reject:${o.id}">❌</button>` : ''}
  ${o.status === 'paid' ? `<button class="btn sm" data-oact="redeliver:${o.id}">📤 Qayta yuborish</button>` : ''}
  ${o.status === 'paid' && o.method === 'stars' ? `<button class="btn sm danger" data-oact="refund:${o.id}">↩️ Qaytarish</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">Yo\'q</td></tr>'}
  </tbody></table></div>`;
}
async function orders(el) {
  const { status, page } = st.orders;
  const d = await api(`/orders?status=${encodeURIComponent(status)}&page=${page}`);
  el.innerHTML = `<h2>🧾 Buyurtmalar</h2><div class="tools"><select id="ost"><option value="">Hammasi</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === status ? 'selected' : ''}>${v}</option>`).join('')}</select></div>${ordersTable(d.rows)}${pager(d.page, d.total, d.per, 'orders')}`;
}

// ---------- products ----------
async function products(el) {
  const list = await api('/products');
  el.innerHTML = `<h2>📦 Mahsulotlar</h2><p class="muted">Narxni o'zgartirib "Saqlash" ni bosing. Faylsiz mahsulot do'konda ko'rinmaydi.</p>
  <div class="tablewrap"><table><thead><tr><th>Nomi</th><th>Versiya</th><th>Hajm</th><th>Stars</th><th>So'm</th><th>Sotuvda</th><th>Holat</th><th></th></tr></thead><tbody>
  ${list.map((p) => `<tr data-pid="${esc(p.id)}"><td><b>${esc(p.name)}</b><br><span class="muted">${esc(p.id)}</span></td><td>${esc(p.version)}</td><td>${mb(p.size)}</td>
  <td><input name="stars" type="number" min="1" value="${p.price_stars}" style="width:90px"></td><td><input name="uzs" type="number" min="1000" step="1000" value="${p.price_uzs}" style="width:120px"></td>
  <td><input name="active" type="checkbox" ${p.active ? 'checked' : ''} style="width:auto"></td><td>${p.available ? '<span class="ok">tayyor</span>' : '<span class="bad">fayl yo\'q</span>'}</td>
  <td><button class="btn sm primary" data-psave="${esc(p.id)}">Saqlash</button></td></tr>`).join('')}</tbody></table></div>`;
}

// ---------- settings ----------
async function settings(el) {
  const s = await api('/settings');
  el.innerHTML = `<h2>⚙️ Sozlamalar</h2><form id="sform" class="panel" style="max-width:640px">
    <label>Karta rekvizitlari (bo'sh qoldirsangiz karta to'lovi o'chadi)<textarea name="card_text" placeholder="Karta: 8600 0000 0000 0000&#10;Egasi: Ism Familiya">${esc(s.card_text)}</textarea></label>
    <label>Referal bonus foizi (0-50%)<input name="referral_percent" type="number" min="0" max="50" value="${s.referral_percent}" style="max-width:140px"></label>
    <div style="margin-top:14px"><button class="btn primary">Saqlash</button></div></form>`;
}

// ---------- broadcast ----------
let bcTimer;
async function broadcast(el) {
  el.innerHTML = `<h2>📣 Xabar yuborish</h2><form id="bform" class="panel" style="max-width:640px">
    <p class="muted" style="margin-top:0">Barcha (bloklanmagan) foydalanuvchilarga yuboriladi. Formatlash: &lt;b&gt;qalin&lt;/b&gt;, &lt;i&gt;qiya&lt;/i&gt;, &lt;blockquote&gt;iqtibos&lt;/blockquote&gt;.</p>
    <textarea name="text" placeholder="Xabar matni" required></textarea><div style="margin-top:12px"><button class="btn primary">Yuborish</button></div><p id="bstat" class="muted"></p></form>`;
  const poll = async () => {
    const b = await api('/broadcast').catch(() => null);
    const s = $('#bstat'); if (!s || !b) return clearInterval(bcTimer);
    s.textContent = b.total ? `${b.running ? 'Yuborilmoqda' : 'Tugadi'}: ${b.sent} yuborildi, ${b.failed} xato (${b.total} dan)` : '';
    if (!b.running) clearInterval(bcTimer);
  };
  clearInterval(bcTimer); poll();
}

// ---------- delegated events ----------
document.addEventListener('click', async (e) => {
  const t = e.target;
  const pg = t.closest('[data-pg]');
  if (pg) { const [k, p] = pg.dataset.pg.split(':'); st[k].page = Math.max(1, Number(p)); return show(view); }
  const row = t.closest('tr[data-uid], td[data-uid]');
  if (row && !t.closest('button')) return act(() => userModal(row.dataset.uid));
  const rc = t.closest('[data-receipt]');
  if (rc) return openModal(`<h3>Chek #${esc(rc.dataset.receipt)}</h3><img alt="chek" src="${BASE}/api/receipt/${encodeURIComponent(rc.dataset.receipt)}">`);
  const oa = t.closest('[data-oact]');
  if (oa) {
    const [a, id] = oa.dataset.oact.split(':');
    const label = { approve: 'Tasdiqlaysizmi? Fayl foydalanuvchiga yuboriladi.', reject: 'Chekni rad etasizmi?', refund: 'Stars qaytarilsinmi? Foydalanuvchi puli qaytadi.', redeliver: 'Fayl qayta yuborilsinmi?' }[a];
    if (!confirm(`#${id}: ${label}`)) return;
    oa.disabled = true;
    const r = await act(() => api(`/orders/${id}/${a}`, {}), 'Bajarildi');
    if (r) show(view); else oa.disabled = false;
    return;
  }
  const ps = t.closest('[data-psave]');
  if (ps) {
    const tr = ps.closest('tr');
    await act(() => api(`/products/${ps.dataset.psave}`, { price_stars: tr.querySelector('[name=stars]').value, price_uzs: tr.querySelector('[name=uzs]').value, active: tr.querySelector('[name=active]').checked }), 'Saqlandi');
    return;
  }
  const bb = t.closest('#blockbtn');
  if (bb) {
    if (!confirm(bb.dataset.blocked === '1' ? 'Foydalanuvchi bloklansinmi?' : 'Blokdan chiqarilsinmi?')) return;
    await act(() => api(`/users/${bb.dataset.uid}/block`, { blocked: bb.dataset.blocked === '1' }), 'Bajarildi');
    return userModal(bb.dataset.uid);
  }
});

document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (f.id === 'loginForm') return;
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(f));
  if (f.id === 'uform') { st.users = { q: $('#uq').value, page: 1 }; return show('users'); }
  if (f.id === 'balform') {
    const r = await act(() => api(`/users/${f.dataset.uid}/balance`, { delta: fd.delta, note: fd.note }), "Balans yangilandi");
    if (r) userModal(f.dataset.uid);
  }
  if (f.id === 'grantform') {
    if (!confirm('Plagin foydalanuvchiga bepul beriladi va botga yuboriladi. Davom etasizmi?')) return;
    const r = await act(() => api(`/users/${f.dataset.uid}/grant`, { product: fd.product }));
    if (r) { toast(r.delivered ? 'Berildi va yuborildi' : 'Berildi, lekin yuborilmadi (foydalanuvchi botni boshlaganmi?)', !r.delivered); userModal(f.dataset.uid); }
  }
  if (f.id === 'sform') await act(() => api('/settings', { card_text: fd.card_text, referral_percent: fd.referral_percent }), 'Saqlandi');
  if (f.id === 'bform') {
    if (!confirm('Xabar barcha foydalanuvchilarga yuboriladi. Davom etasizmi?')) return;
    const r = await act(() => api('/broadcast', { text: fd.text }), 'Yuborish boshlandi');
    if (r) { bcTimer = setInterval(async () => { const b = await api('/broadcast').catch(() => null); const s = $('#bstat'); if (!s || !b) return clearInterval(bcTimer); s.textContent = `${b.running ? 'Yuborilmoqda' : 'Tugadi'}: ${b.sent} yuborildi, ${b.failed} xato (${b.total} dan)`; if (!b.running) clearInterval(bcTimer); }, 1500); }
  }
});
document.addEventListener('change', (e) => { if (e.target.id === 'ost') { st.orders = { status: e.target.value, page: 1 }; show('orders'); } });

// ---------- boot ----------
(async () => {
  try { await api('/me'); await enter(); } catch { showLogin(); }
})();
