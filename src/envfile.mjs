// The server's settings (.env): which variables exist, what they mean, how a value is checked, and a safe rewrite of the file.
// Used by src/server.mjs (reading), src/admin.mjs (Admin -> Server: view masked / change / restart) and src/setup.mjs (first start).
// On the VPS the app reads ONLY this file (systemd sets no variables of these names), so a change here + a restart takes effect.
import fs from 'node:fs';
import path from 'node:path';

const FISH_EXTRA = Array.from({ length: 9 }, (_, i) => `FISH_API_KEY_${i + 2}`);
// name, group, secret (shown masked, never sent back in full), short help (Uzbek), check
export const ENV_KEYS = [
  { name: 'BOT_TOKEN', group: 'main', secret: true, help: "Telegram bot tokeni (@BotFather → /mybots → API Token)", check: (v) => /^\d+:[\w-]{30,}$/.test(v) || "Format: 123456789:ABC... (BotFather bergan token)" },
  { name: 'PUBLIC_URL', group: 'main', help: "Saytning https manzili (Mini App, webhook, havolalar)", check: (v) => /^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(v) || "https:// bilan boshlanadigan manzil" },
  { name: 'ADMIN_IDS', group: 'main', help: "Adminlarning Telegram ID'lari, vergul bilan", check: (v) => /^\s*\d{3,15}(\s*,\s*\d{3,15})*\s*$/.test(v) || "Raqamlar, vergul bilan: 123456789,987654321" },
  { name: 'ADMIN_LOGIN', group: 'main', help: 'Admin panel logini (3+ belgi)', check: (v) => v.trim().length >= 3 || 'Kamida 3 belgi' },
  { name: 'ADMIN_PASSWORD', group: 'main', secret: true, help: 'Admin panel paroli (10+ belgi)', check: (v) => v.length >= 10 || 'Kamida 10 belgi' },
  { name: 'WEBHOOK', group: 'main', help: "1 = Telegram webhook (tavsiya), bo'sh = polling", check: (v) => ['1', '0', ''].includes(v) || '1 yoki 0' },
  { name: 'PORT', group: 'main', help: "Ichki port (Caddy shunga ulanadi)", check: (v) => (/^\d{2,5}$/.test(v) && Number(v) < 65536) || 'Port raqami' },
  { name: 'DATABASE_URL', group: 'db', secret: true, help: "PostgreSQL (Neon) ulanish manzili", check: (v) => /^(postgres(ql)?:\/\/\S+|pglite:\S*)$/.test(v) || "postgres://... yoki postgresql://..." },
  { name: 'STOCK_KEY', group: 'db', secret: true, danger: true, help: "Akkaunt / kalit zaxirasini shifrlash kaliti. O'ZGARTIRMANG: eski zaxira ochilmay qoladi", check: (v) => v.length >= 16 || 'Kamida 16 belgi (32+ tavsiya)' },
  { name: 'R2_ACCOUNT_ID', group: 'r2', help: 'Cloudflare R2: Account ID' },
  { name: 'R2_ACCESS_KEY_ID', group: 'r2', secret: true, help: 'Cloudflare R2: Access Key ID' },
  { name: 'R2_SECRET_ACCESS_KEY', group: 'r2', secret: true, help: 'Cloudflare R2: Secret Access Key' },
  { name: 'R2_BUCKET_NAME', group: 'r2', help: 'Cloudflare R2: bucket nomi' },
  { name: 'FISH_API_KEY', group: 'fish', secret: true, help: 'Fish Audio asosiy kaliti' },
  ...FISH_EXTRA.map((name) => ({ name, group: 'fish', secret: true, help: "Qo'shimcha Fish kaliti (boshqa akkauntdan - tezroq)" })),
  { name: 'FISH_API_KEYS', group: 'fish', secret: true, help: "Bir nechta Fish kaliti, vergul bilan (ixtiyoriy)" },
  { name: 'FISH_MODEL', group: 'fish', help: "Model: auto | s3-pro | s3-pro-free | s2.1-pro ... (bo'sh = admin paneldagi tanlov)" },
  { name: 'CLICK_SERVICE_ID', group: 'click', help: 'Click: service_id' },
  { name: 'CLICK_MERCHANT_ID', group: 'click', help: 'Click: merchant_id' },
  { name: 'CLICK_SECRET_KEY', group: 'click', secret: true, help: 'Click: secret key' },
  { name: 'CLICK_MERCHANT_USER_ID', group: 'click', help: 'Click: merchant_user_id' },
  { name: 'CLICK_SPIC', group: 'click', help: 'Click: IKPU (SPIC)' },
  { name: 'CLICK_PACKAGE_CODE', group: 'click', help: 'Click: package code' },
  { name: 'CLICK_VAT_PERCENT', group: 'click', help: 'Click: QQS foizi' },
  { name: 'CLICK_TIN', group: 'click', help: 'Click: STIR (TIN)' },
  { name: 'CLICK_PINFL', group: 'click', help: 'Click: JShShIR (PINFL)' },
  { name: 'CLICK_RETURN_URL', group: 'click', help: "Click: to'lovdan keyin qaytish manzili" },
  { name: 'RESELLER_API_KEY', group: 'reseller', secret: true, help: 'AI reseller: API kaliti' },
  { name: 'RESELLER_API_URL', group: 'reseller', help: 'AI reseller: API manzili' },
  { name: 'GOOGLE_TRANSLATE_KEY', group: 'translate', secret: true, help: 'Google Translate API kaliti' },
  { name: 'AZURE_TRANSLATOR_KEY', group: 'translate', secret: true, help: 'Azure Translator kaliti' },
  { name: 'AZURE_TRANSLATOR_REGION', group: 'translate', help: 'Azure Translator hududi' },
  { name: 'MYMEMORY_EMAIL', group: 'translate', help: 'MyMemory: email (bepul limitni oshiradi)' },
];
export const ENV_GROUPS = [
  ['main', 'Asosiy'], ['db', "Ma'lumotlar bazasi"], ['r2', 'Fayllar (Cloudflare R2)'], ['fish', 'Ovoz (Fish Audio)'],
  ['click', "To'lov (Click)"], ['reseller', 'AI reseller'], ['translate', 'Tarjima'],
];
const BY_NAME = new Map(ENV_KEYS.map((k) => [k.name, k]));
// names the app takes from the process environment too (platforms like Render set them there); the panel edits the file
export const ENV_PROCESS_NAMES = new Set([...ENV_KEYS.map((k) => k.name), 'DEV_AUTH', 'RENDER', 'RENDER_EXTERNAL_URL', 'NO_BOT', 'SERVICE_MANAGED', 'HOST']);
// this server's own address / port / mode: kept when variables are pasted from another host (Render's PUBLIC_URL must not replace ours)
export const ENV_SERVER_OWN = ['PUBLIC_URL', 'PORT', 'WEBHOOK'];
// the minimum the server needs to run normally (otherwise it starts in set-up mode, src/setup.mjs)
export const ENV_REQUIRED = ['BOT_TOKEN', 'ADMIN_LOGIN', 'ADMIN_PASSWORD'];
export const envKnown = (name) => BY_NAME.has(name);

// one value -> error text | null (unknown names, newlines and very long values are always refused)
export function envCheck(name, value) {
  const k = BY_NAME.get(name);
  if (!k) return "Noma'lum o'zgaruvchi";
  const v = String(value ?? '');
  if (/[\r\n\0]/.test(v)) return 'Bir qatorda bo\'lsin';
  if (v.length > 4096) return 'Juda uzun';
  if (!v.trim()) return "Bo'sh qiymat (o'chirish uchun «O'chirish» ni bosing)";
  const r = k.check ? k.check(v.trim()) : true;
  return r === true ? null : r;
}
// shown in the panel: secrets as "•••• ab12" (the last 4 only, never more), the rest as they are
export function envMask(name, value) {
  const v = String(value ?? ''); if (!v) return '';
  if (!BY_NAME.get(name)?.secret) return v;
  return v.length >= 16 ? `•••• ${v.slice(-4)}` : '••••';
}

export function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}
// "KEY=value" lines pasted from another host (Render -> Environment): known names only, last one wins
export function parseEnvText(text) {
  const out = {}; const unknown = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/^\s*export\s+/, '');
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*[=:]\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const name = m[1].toUpperCase(); const v = m[2].replace(/^["']|["']$/g, '');
    if (BY_NAME.has(name)) out[name] = v; else unknown.push(name);
  }
  return { values: out, unknown };
}
// set / remove some variables, keep every other line (comments, unknown names) as it was; atomic, owner-only (0600)
export function writeEnvFile(file, changes) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const left = new Map(Object.entries(changes));
  const out = [];
  for (const line of lines) {
    const m = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
    if (m && !line.trim().startsWith('#') && left.has(m[1])) {
      const v = left.get(m[1]); left.delete(m[1]);
      if (v !== null && v !== undefined) out.push(`${m[1]}=${v}`);
      continue;
    }
    out.push(line);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  for (const [k, v] of left) if (v !== null && v !== undefined) out.push(`${k}=${v}`);
  const tmp = path.join(path.dirname(file), `.env.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, out.join('\n') + '\n', { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch { /* Windows */ }
  fs.renameSync(tmp, file);
}
