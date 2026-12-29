import fs from 'node:fs';
import net from 'node:net';
import dns from 'node:dns';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { connect } from './pgconn.mjs';
import { createDb } from './db.mjs';
import { createTg } from './tg.mjs';
import { createCore } from './core.mjs';
import { createBot } from './bot.mjs';
import { createHttp } from './http.mjs';
import { r2FromEnv } from './s3.mjs';
import { createStorage } from './storage.mjs';
import { createAdmin } from './admin.mjs';
import { readEnvFile, ENV_PROCESS_NAMES, ENV_REQUIRED, envCheck } from './envfile.mjs';
import { createSetupServer, setupToken } from './setup.mjs';

// Outgoing connections (Telegram, Fish Audio, R2...): Node tries IPv6 and IPv4 addresses one after another ("happy eyeballs") with
// only 250 ms per attempt, so on a slow cloud network EVERY attempt can time out (ETIMEDOUT) even though IPv4 works. IPv4 first, 2 s each.
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// settings: the .env file (on the VPS the only source: Admin panel -> Server edits it) + the same names from the process environment
// (platforms like Render set them there; those win)
const envFile = path.join(root, '.env');
const env = { ...readEnvFile(envFile), ...Object.fromEntries(Object.entries(process.env).filter(([k]) => ENV_PROCESS_NAMES.has(k))) };
const dataDir = path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });

// a new server without its settings: set-up mode - one token-protected page to paste / type them (src/setup.mjs), nothing else
const missing = ENV_REQUIRED.filter((n) => !env[n] || envCheck(n, env[n]));
if (missing.length) {
  const token = setupToken(dataDir);
  const port = Number(env.PORT || 8787);
  createSetupServer({ envFile, token, managed: env.SERVICE_MANAGED === '1' }).listen(port, env.HOST || '0.0.0.0', () => {
    console.log(`[setup] settings missing (${missing.join(', ')}): set-up mode on :${port}`);
    console.log(`[setup] open: ${(env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, '')}/telegram-plugin/setup?t=${token}`);
  });
  await new Promise(() => {});   // the set-up server runs until it restarts the process with the settings saved
}
try { fs.rmSync(path.join(dataDir, 'setup-token'), { force: true }); } catch { /* none */ }   // set up: the one-time link is gone

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

const r2 = r2FromEnv(env);
const conn = await connect(env.DATABASE_URL, { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: env.STOCK_KEY });   // STOCK_KEY seals account / link / key stock at rest (AES-256-GCM)
console.log(`[db] connected (${conn.kind})`);
if (!db.sealer.configured) console.warn('[stock] STOCK_KEY is not set: account / link / key stock is stored as PLAIN text in the database. Set STOCK_KEY (see README) before adding real stock.');
else if (db.sealer.weak) console.warn('[stock] STOCK_KEY is short (under 16 characters) - it can be brute-forced from the database: use 32+ random characters.');
{
  const hz = await db.stockHealth();   // counts only
  if (db.sealer.configured && (hz.plainRows || hz.plainShared)) console.warn(`[stock] ${hz.plainRows} stock row(s) and ${hz.plainShared} shared payload(s) are still stored as plain text (added before STOCK_KEY was set): admin panel -> seal them (POST /telegram-plugin/api/stock/seal).`);
  if (hz.unreadableRows || hz.unreadableShared) console.warn(`[stock] ${hz.unreadableRows} stock row(s) and ${hz.unreadableShared} shared payload(s) cannot be opened with the current STOCK_KEY: they are NOT for sale until the right key is back.`);
}
const tg = createTg(env.BOT_TOKEN);
const storage = createStorage({ r2, dataDir });
console.log(`[storage] ${storage.mode === 'r2' ? 'Cloudflare R2' : 'local folder data/uploads (set R2_* env for production)'}`);
const core = createCore({ db, tg, env, root, r2, storage });
await core.init();
await core.reseller.init();   // which products are reseller products, before the first request
await core.texts.load().catch(() => {});   // product texts in uz / en / ru
if (!db.getSetting('tts_gender_auto')) core.tts.fillGenders().catch((e) => console.error('[tts] genders', e.message));   // once: voices' gender from the library tags
// voices cut off by a restart / crash: failed + refunded. Also every few minutes: a job younger than the threshold at boot is caught later
// (a generation takes at most ~2.5 min: Fish timeout 120 s + upload, so 6 minutes is safely "dead")
const ttsSweep = () => core.tts.sweep(35).then((n) => n && console.log(`[tts] ${n} interrupted generation(s) refunded`)).catch(() => {});
await ttsSweep();
setInterval(ttsSweep, 3 * 60e3).unref();
const bot = createBot({ db, tg, core, env });

if (!core.adminIds().length && !db.getSetting('setup_code')) await db.setSetting('setup_code', crypto.randomBytes(5).toString('hex'));
const setup = db.getSetting('setup_code');
if (setup && !core.adminIds().length) {
  console.log(`[admin] No admin yet. Send this to your bot to become admin:  /claim ${setup}`);
}

const admin = createAdmin({ db, core, tg, env, root, envFile });
const server = createHttp({ db, core, bot, env, root, admin });
const port = Number(env.PORT || 8787);
server.listen(port, env.HOST || '0.0.0.0', () => console.log(`[http] listening on :${port}  products: ${core.products().length}`));
if (env.NO_BOT !== '1') core.startSweeper(); // cancels unpaid orders after 2 hours and tells the customer
if (env.NO_BOT !== '1') admin.startScheduler();   // automatic broadcasts of the admin panel: due ones go out (checked every 30 s)
core.reseller.start();   // Reseller API (AI subscriptions on demand): catalog / price / stock sync every 3 minutes
core.texts.start();   // translates new / changed product texts into uz / en / ru (every 2 minutes)
core.click.start();   // CLICK follow-ups (delivery / refund) that a crash or an error left behind, every 2 minutes
// Telegram unreachable at start-up (network hiccup) must not take the whole server down: the shop, the admin panel and the webhook
// route keep working while the bot set-up is retried in the background (5 s, 10 s, 20 s ... at most 2 min apart).
(async function startBot(attempt = 1) {
  try { await (env.NO_BOT === '1' ? bot.init() : bot.start({ webhook: !!env.RENDER || env.WEBHOOK === '1' })); if (attempt > 1) console.log(`[bot] started (attempt ${attempt})`); }
  catch (e) {
    const wait = Math.min(120, 5 * 2 ** (attempt - 1));
    console.error(`[bot] start failed (attempt ${attempt}): ${e?.cause?.code || e?.code || ''} ${e.message} - retrying in ${wait} s`);
    setTimeout(() => startBot(attempt + 1), wait * 1000);
  }
})();

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { try { await db.close?.(); } catch {} process.exit(0); });
