// Set-up mode: the server starts without its settings (a new VPS) -> instead of the shop it serves ONE page where the owner pastes the
// variables (e.g. copied from Render -> Environment) or types them. The page is protected by a one-time token kept in data/setup-token
// (printed in the server log); nothing else is served. After saving, a systemd-managed server restarts itself and starts normally.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ENV_KEYS, ENV_GROUPS, ENV_REQUIRED, ENV_SERVER_OWN, envCheck, envMask, parseEnvText, readEnvFile, writeEnvFile } from './envfile.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeEq = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(); const y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };

export function setupToken(dataDir) {
  const f = path.join(dataDir, 'setup-token');
  try { const t = fs.readFileSync(f, 'utf8').trim(); if (/^[\w-]{32,}$/.test(t)) return t; } catch { /* new */ }
  const t = crypto.randomBytes(24).toString('base64url');
  fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(f, t, { mode: 0o600 });
  return t;
}

export function createSetupServer({ envFile, token, managed = false, restart = () => setTimeout(() => process.exit(0), 500) }) {
  let fails = 0; let lockUntil = 0;
  const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(b) }).end(b); };
  const tokenOk = (t) => {
    if (Date.now() < lockUntil) return false;
    const ok = typeof t === 'string' && safeEq(t, token);
    if (!ok && ++fails >= 20) { fails = 0; lockUntil = Date.now() + 10 * 60e3; }
    return ok;
  };
  const state = () => {
    const cur = readEnvFile(envFile);
    return {
      keys: ENV_KEYS.map((k) => ({ name: k.name, group: k.group, help: k.help, secret: !!k.secret, set: !!cur[k.name], shown: envMask(k.name, cur[k.name]), required: ENV_REQUIRED.includes(k.name) })),
      missing: ENV_REQUIRED.filter((n) => !cur[n] || envCheck(n, cur[n])), managed,
    };
  };
  function page() {
    return `<!doctype html><html lang="uz"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sozlash · Marketplace</title><meta name="robots" content="noindex">
<style>:root{color-scheme:dark}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;background:#0a0c12;color:#e9ecf4}main{max-width:760px;margin:0 auto;padding:28px 18px 60px}
h1{font-size:24px;margin:0 0 6px}p{color:#8a93a8;margin:6px 0}.card{background:#11141c;border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:18px;margin:16px 0}
textarea,input{width:100%;box-sizing:border-box;background:#171b26;border:1px solid rgba(255,255,255,.14);border-radius:10px;color:#e9ecf4;font:13px/1.45 ui-monospace,Consolas,monospace;padding:10px}
textarea{min-height:180px}label{display:block;margin:10px 0 4px;font-weight:600;font-size:13px}small{color:#8a93a8}button{margin-top:14px;background:linear-gradient(135deg,#8b6cff,#3ec6f0);border:0;border-radius:12px;color:#fff;font:700 15px system-ui;padding:12px 18px;cursor:pointer}
.req{color:#ffb84d}.ok{color:#35d07f}.bad{color:#ff6470}.grid{display:grid;grid-template-columns:1fr 1fr;gap:4px 14px}@media(max-width:640px){.grid{grid-template-columns:1fr}}h2{font-size:16px;margin:18px 0 4px}code{background:#171b26;padding:1px 6px;border-radius:6px}</style></head>
<body><main><h1>⚙️ Serverni sozlash</h1><p>Server yangi: sozlamalar (ENV) hali kiritilmagan. Ularni shu yerda kiriting - saqlangach server o'zi qayta ishga tushadi va do'kon ishlaydi.
Keyinchalik hammasini <b>Admin panel → Server</b> bo'limida o'zgartirasiz.</p>
<div class="card"><b>1. Tez yo'l: Render'dan nusxalash</b><p>Render → xizmatingiz → <b>Environment</b> → har bir qatorni <code>NOM=qiymat</code> ko'rinishida shu yerga qo'ying (bir nechta qator birdan).</p>
<textarea id="paste" placeholder="BOT_TOKEN=...&#10;DATABASE_URL=postgresql://...&#10;ADMIN_LOGIN=...&#10;ADMIN_PASSWORD=..."></textarea><small id="found"></small></div>
<div class="card"><b>2. Yoki bittalab</b> <small>(bo'sh qoldirilganlari o'zgarmaydi)</small><div id="form"></div></div>
<div class="card"><div id="miss"></div><button id="save">Saqlash va ishga tushirish</button> <span id="msg"></span></div></main>
<script>
const T=new URLSearchParams(location.search).get('t');const G=${JSON.stringify(ENV_GROUPS)};let S=null;
const e=(s)=>String(s??'').replace(/[&<>"']/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function load(){const r=await fetch('/telegram-plugin/setup/state?t='+encodeURIComponent(T));S=await r.json();draw();}
function draw(){document.getElementById('form').innerHTML=G.map(([g,l])=>'<h2>'+e(l)+'</h2><div class="grid">'+S.keys.filter((k)=>k.group===g).map((k)=>'<div><label>'+e(k.name)+(k.required?' <span class="req">*</span>':'')+(k.set?' <span class="ok">✓ '+e(k.shown)+'</span>':'')+'</label><input data-k="'+e(k.name)+'" type="'+(k.secret?'password':'text')+'" autocomplete="off" placeholder="'+e(k.help)+'"></div>').join('')+'</div>').join('');
document.getElementById('miss').innerHTML=S.missing.length?'<span class="req">Majburiy: '+S.missing.map(e).join(', ')+'</span>':'<span class="ok">Majburiylari kiritilgan</span>';}
document.getElementById('paste').addEventListener('input',(ev)=>{const n=(ev.target.value.match(/^\\s*[A-Za-z_][A-Za-z0-9_]*\\s*[=:]/gm)||[]).length;document.getElementById('found').textContent=n?n+' ta qator topildi':'';});
document.getElementById('save').addEventListener('click',async()=>{const values={};document.querySelectorAll('[data-k]').forEach((i)=>{if(i.value.trim())values[i.dataset.k]=i.value.trim();});
const m=document.getElementById('msg');m.textContent='Saqlanmoqda…';m.className='';
const r=await fetch('/telegram-plugin/setup/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({t:T,text:document.getElementById('paste').value,values})});const d=await r.json();
if(!r.ok){m.textContent=d.error||'Xato';m.className='bad';return;}
if(d.kept&&d.kept.length)m.dataset.kept=' (bu serverniki saqlandi: '+d.kept.join(', ')+')';
m.innerHTML=d.restarting?'<span class="ok">Saqlandi ('+d.saved.length+' ta)'+(m.dataset.kept||'')+'. Server qayta ishga tushmoqda… 15 soniyadan keyin <a href="/telegram-plugin">admin panelga</a> kiring.</span>':'<span class="ok">Saqlandi ('+d.saved.length+' ta).</span>'+(d.missing.length?' <span class="req">Hali yetishmaydi: '+d.missing.map(e).join(', ')+'</span>':' Serverni qayta ishga tushiring.');
document.getElementById('paste').value='';document.querySelectorAll('[data-k]').forEach((i)=>{i.value='';});S=d.state;draw();});
load();</script></body></html>`;
  }
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/healthz') return json(res, 200, { ok: true, setup: true });
      if (url.pathname === '/telegram-plugin/setup' && req.method === 'GET') {
        if (!tokenOk(url.searchParams.get('t'))) return res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' }).end(page());
      }
      if (url.pathname === '/telegram-plugin/setup/state' && req.method === 'GET') {
        if (!tokenOk(url.searchParams.get('t'))) return json(res, 404, { error: 'Not found' });
        return json(res, 200, state());
      }
      if (url.pathname === '/telegram-plugin/setup/save' && req.method === 'POST') {
        let n = 0; const chunks = [];
        for await (const c of req) { n += c.length; if (n > 256 * 1024) return json(res, 413, { error: 'Juda katta' }); chunks.push(c); }
        let b = {}; try { b = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* empty */ }
        if (!tokenOk(b.t)) return json(res, 404, { error: 'Not found' });
        const pasted = parseEnvText(b.text).values;
        // this server's own address / port / mode stay when pasting from another host (Render's PUBLIC_URL is the old address)
        const cur0 = readEnvFile(envFile); const kept = [];
        for (const k of ENV_SERVER_OWN) if (pasted[k] !== undefined && cur0[k] && pasted[k] !== cur0[k]) { delete pasted[k]; kept.push(k); }
        const values = { ...pasted, ...(b.values && typeof b.values === 'object' ? b.values : {}) };
        const changes = {}; const errors = [];
        for (const [k, v] of Object.entries(values)) { const s = String(v ?? '').trim(); if (!s) continue; const err = envCheck(k, s); if (err) errors.push(`${k}: ${err}`); else changes[k] = s; }
        if (errors.length) return json(res, 400, { error: errors.join(' · ') });
        if (!Object.keys(changes).length) return json(res, 400, { error: kept.length ? `Faqat bu serverga tegishli qiymatlar topildi (${kept.join(', ')}) - ular o'zgartirilmadi` : "Hech narsa kiritilmadi" });
        writeEnvFile(envFile, changes);
        const st = state();
        const ready = !st.missing.length;
        console.log(`[setup] saved ${Object.keys(changes).length} variable(s): ${Object.keys(changes).join(', ')}${ready ? ' - complete' : ` - still missing ${st.missing.join(', ')}`}`);
        json(res, 200, { ok: true, saved: Object.keys(changes), kept, missing: st.missing, state: st, restarting: ready && managed });
        if (ready && managed) restart();
        return;
      }
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '60' }).end('<!doctype html><meta charset="utf-8"><title>Sozlanmoqda</title><body style="font:16px system-ui;background:#0a0c12;color:#e9ecf4;display:grid;place-items:center;height:100vh;margin:0"><p>⚙️ Server sozlanmoqda. Birozdan keyin qayta oching.</p>');
    } catch (e) { console.error('[setup]', e); if (!res.headersSent) json(res, 500, { error: 'Server xatosi' }); }
  });
}
export { esc as setupEsc };
