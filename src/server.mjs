import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.mjs';
import { createTg } from './tg.mjs';
import { createCore } from './core.mjs';
import { createBot } from './bot.mjs';
import { createHttp } from './http.mjs';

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

const env = { ...loadEnv(path.join(root, '.env')), ...Object.fromEntries(Object.entries(process.env).filter(([k]) => ['BOT_TOKEN', 'PORT', 'PUBLIC_URL', 'ADMIN_IDS', 'DEV_AUTH'].includes(k))) };
if (!/^\d+:[\w-]{30,}$/.test(env.BOT_TOKEN || '')) { console.error('BOT_TOKEN missing/invalid in .env'); process.exit(1); }

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

const dataDir = path.join(root, 'data');
const db = openDb(dataDir);
const tg = createTg(env.BOT_TOKEN);
const core = createCore({ db, tg, env, root });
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
bot.start().catch((e) => { console.error('[bot] fatal', e); process.exit(1); });
