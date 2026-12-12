import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.mjs';
import { createTg } from './tg.mjs';
import { createCore } from './core.mjs';
import { createBot } from './bot.mjs';
import { createHttp } from './http.mjs';
import { r2FromEnv } from './s3.mjs';
import { restoreDb, startBackup } from './backup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = { ...loadEnv(path.join(root, '.env')), ...Object.fromEntries(Object.entries(process.env).filter(([k]) => ['BOT_TOKEN', 'PORT', 'PUBLIC_URL', 'ADMIN_IDS', 'DEV_AUTH', 'RENDER', 'RENDER_EXTERNAL_URL', 'WEBHOOK', 'BACKUP', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME'].includes(k))) };
if (!/^\d+:[\w-]{30,}$/.test(env.BOT_TOKEN || '')) { console.error('BOT_TOKEN missing/invalid in .env'); process.exit(1); }

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

const dataDir = path.join(root, 'data');
const r2 = r2FromEnv(env);
const hosted = !!env.RENDER || env.BACKUP === '1'; // never let a dev machine overwrite the production snapshot
if (hosted && r2) await restoreDb(r2, dataDir);
const db = openDb(dataDir);
const tg = createTg(env.BOT_TOKEN);
const core = createCore({ db, tg, env, root, r2 });
if (hosted && r2) startBackup({ r2, db, dataDir });
else if (hosted) console.warn('[backup] hosted without R2 credentials - the database will NOT survive restarts');
const bot = createBot({ db, tg, core, env });

if (!core.adminIds().length && !db.getSetting('setup_code')) {
  db.setSetting('setup_code', crypto.randomBytes(5).toString('hex'));
}
const setup = db.getSetting('setup_code');
if (setup && !core.adminIds().length) {
  fs.writeFileSync(path.join(dataDir, 'setup-code.txt'), `/claim ${setup}\n`);
  console.log(`[admin] No admin yet. Send this to your bot to become admin:  /claim ${setup}   (also saved in data/setup-code.txt)`);
}

const server = createHttp({ db, core, bot, env, root });
const port = Number(env.PORT || 8787);
server.listen(port, '0.0.0.0', () => console.log(`[http] listening on :${port}  products: ${core.products().length}`));
bot.start({ webhook: !!env.RENDER || env.WEBHOOK === '1' }).catch((e) => { console.error('[bot] fatal', e); process.exit(1); });
