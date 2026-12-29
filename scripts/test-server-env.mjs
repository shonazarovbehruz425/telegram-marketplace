// Server settings (.env) for the VPS: src/envfile.mjs (names, checks, masking, a rewrite that keeps other lines), src/setup.mjs (set-up
// mode: one token-protected page, paste from Render, restart when complete) and Admin -> Server (GET / POST /server/env, POST
// /server/restart: masked values only, the admin password again, systemd restart). Temp files only. Usage: node scripts/test-server-env.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createAdmin } from '../src/admin.mjs';
import { createStorage } from '../src/storage.mjs';
import { ENV_KEYS, ENV_PROCESS_NAMES, envCheck, envMask, parseEnvText, readEnvFile, writeEnvFile } from '../src/envfile.mjs';
import { createSetupServer, setupToken } from '../src/setup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-env-'));
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const TOKEN = '123456789:AAEhBOweik9ai2o4ryAexample-token-xyz';   // shaped like a bot token, not a real one
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));

// ---------- envfile ----------
{
  assert.equal(envCheck('BOT_TOKEN', 'nope'), 'Format: 123456789:ABC... (BotFather bergan token)'); assert.equal(envCheck('BOT_TOKEN', TOKEN), null);
  assert.ok(envCheck('PUBLIC_URL', 'http://x.y')); assert.equal(envCheck('PUBLIC_URL', 'https://18-222-28-99.sslip.io'), null);
  assert.ok(envCheck('ADMIN_IDS', '12a')); assert.equal(envCheck('ADMIN_IDS', '123456, 987654'), null);
  assert.ok(envCheck('ADMIN_PASSWORD', 'short')); assert.ok(envCheck('NOPE_VAR', 'x')); assert.ok(envCheck('FISH_API_KEY', 'a\nb'), 'no newlines');
  assert.ok(envCheck('DATABASE_URL', 'mysql://x')); assert.equal(envCheck('DATABASE_URL', 'postgresql://u:p@h/db?sslmode=require'), null);
  assert.equal(envMask('FISH_API_KEY', 'abcdefghijklmnopqrstu-9xyz'), '•••• 9xyz'); assert.equal(envMask('FISH_API_KEY', 'short-secret'), '••••', 'short secrets: nothing shown');
  assert.equal(envMask('PUBLIC_URL', 'https://a.b'), 'https://a.b', 'non-secret shown as is');
  assert.ok(ENV_PROCESS_NAMES.has('FISH_API_KEY_10') && ENV_PROCESS_NAMES.has('SERVICE_MANAGED') && ENV_PROCESS_NAMES.has('DEV_AUTH'));
  assert.ok(ENV_KEYS.every((k) => k.help && k.group));
  const p = parseEnvText(`BOT_TOKEN=${TOKEN}\nexport PUBLIC_URL="https://a.b"\n# comment\nRANDOM_THING=1\nfish_api_key_2 = k2value\n\nNODE_VERSION=24`);
  assert.deepEqual(p.values, { BOT_TOKEN: TOKEN, PUBLIC_URL: 'https://a.b', FISH_API_KEY_2: 'k2value' }); assert.deepEqual(p.unknown.sort(), ['NODE_VERSION', 'RANDOM_THING']);
  const f = path.join(tmp, 'a.env');
  fs.writeFileSync(f, '# my notes\nPORT=8080\nOTHER=keep me\nFISH_API_KEY=old\n');
  writeEnvFile(f, { FISH_API_KEY: 'new-value', FISH_API_KEY_2: 'second', PORT: null });
  assert.equal(fs.readFileSync(f, 'utf8'), '# my notes\nOTHER=keep me\nFISH_API_KEY=new-value\nFISH_API_KEY_2=second\n', 'comments / unknown lines kept, removed gone, new appended');
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600, 'owner-only');
  assert.deepEqual(readEnvFile(f), { OTHER: 'keep me', FISH_API_KEY: 'new-value', FISH_API_KEY_2: 'second' });
  assert.ok(!fs.readdirSync(tmp).some((x) => x.startsWith('.env.tmp')), 'no temp file left');
}
ok('envfile: checks per variable, masking (last 4 at most), paste parser (known names only), rewrite keeps other lines, 0600, atomic');

// ---------- set-up mode ----------
{
  const envFile = path.join(tmp, 'setup.env');
  const dataDir = path.join(tmp, 'data');
  const t1 = setupToken(dataDir); assert.match(t1, /^[\w-]{32}$/); assert.equal(setupToken(dataDir), t1, 'the same token until set up');
  let restarted = 0;
  const srv = createSetupServer({ envFile, token: t1, managed: true, restart: () => { restarted++; } });
  const base = await listen(srv);
  assert.equal((await fetch(`${base}/telegram-plugin/setup?t=wrong`)).status, 404, 'no token, no page');
  const pg = await fetch(`${base}/telegram-plugin/setup?t=${t1}`); assert.equal(pg.status, 200);
  const html = await pg.text(); assert.ok(html.includes('Serverni sozlash') && html.includes('Render'));
  assert.equal(pg.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await fetch(`${base}/`)).status, 503, 'nothing else is served');
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  let st = await (await fetch(`${base}/telegram-plugin/setup/state?t=${t1}`)).json();
  assert.deepEqual(st.missing, ['BOT_TOKEN', 'ADMIN_LOGIN', 'ADMIN_PASSWORD']);
  const save = async (body) => { const r = await fetch(`${base}/telegram-plugin/setup/save`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ t: t1, ...body }) }); return { status: r.status, body: await r.json() }; };
  assert.equal((await save({ text: 'BOT_TOKEN=bad' })).status, 400, 'checked before writing'); assert.equal(fs.existsSync(envFile), false);
  let r = await save({ text: `BOT_TOKEN=${TOKEN}\nDATABASE_URL=postgresql://u:p@db.example/x\nIGNORED=1` });
  assert.equal(r.status, 200); assert.deepEqual(r.body.saved.sort(), ['BOT_TOKEN', 'DATABASE_URL']); assert.deepEqual(r.body.missing, ['ADMIN_LOGIN', 'ADMIN_PASSWORD']);
  assert.equal(r.body.restarting, false); assert.equal(restarted, 0, 'not complete: no restart');
  assert.ok(!JSON.stringify(r.body).includes(TOKEN) && !JSON.stringify(r.body).includes('u:p@'), 'secrets never sent back');
  // Render's PUBLIC_URL / PORT must not replace this server's own
  writeEnvFile(envFile, { PUBLIC_URL: 'https://18-222-28-99.sslip.io', PORT: '8080' });
  r = await save({ text: 'PUBLIC_URL=https://old.onrender.com\nPORT=10000\nFISH_API_KEY=fish-key-from-render-abcdef' });
  assert.deepEqual(r.body.kept.sort(), ['PORT', 'PUBLIC_URL']); assert.deepEqual(r.body.saved, ['FISH_API_KEY']);
  assert.equal(readEnvFile(envFile).PUBLIC_URL, 'https://18-222-28-99.sslip.io'); assert.equal(readEnvFile(envFile).PORT, '8080');
  r = await save({ values: { ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'a-long-password-1' } });
  assert.equal(r.body.restarting, true); assert.equal(restarted, 1, 'complete + systemd: restarts itself');
  assert.equal(readEnvFile(envFile).BOT_TOKEN, TOKEN);
  for (let i = 0; i < 20; i++) await fetch(`${base}/telegram-plugin/setup/state?t=guess${i}`);
  assert.equal((await fetch(`${base}/telegram-plugin/setup/state?t=${t1}`)).status, 404, 'locked after 20 wrong tokens');
  srv.close();
}
ok('set-up mode: token-protected page only, paste from Render (known names), checked before writing, secrets never echoed, restart once complete, 20 wrong tokens lock');

// ---------- Admin -> Server ----------
{
  const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
  const db = await createDb(conn, { stockKey: 'env-test-stock-key-0123456789abcd' });
  const storage = createStorage({ r2: null, dataDir: path.join(tmp, 'st') });
  const tg = { token: '1:t', call: async (m) => (m === 'getMe' ? { id: 1, username: 'b' } : { message_id: 1 }) };
  const envFile = path.join(tmp, 'admin.env');
  const SECRET_FISH = 'fish-secret-value-abcdefghijkl-7777';
  fs.writeFileSync(envFile, `BOT_TOKEN=${TOKEN}\nADMIN_LOGIN=boss\nADMIN_PASSWORD=correct-horse-battery\nFISH_API_KEY=${SECRET_FISH}\nPUBLIC_URL=https://shop.example.test\nADMIN_IDS=9001\n`);
  const mk = async (envExtra) => {
    const env = { ...readEnvFile(envFile), ...envExtra };
    const core = createCore({ db, tg, env, root, storage }); await core.init();
    let restarts = 0;
    const admin = createAdmin({ db, core, tg, env, root, envFile, restart: () => { restarts++; } });
    const srv = http.createServer((req, res) => admin.handle(req, res, new URL(req.url, 'http://x')));
    const base = await listen(srv);
    const lr = await fetch(`${base}/telegram-plugin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'boss', password: 'correct-horse-battery' }) });
    const cookie = lr.headers.get('set-cookie').split(';')[0];
    const A = async (p, body) => { const r = await fetch(`${base}/telegram-plugin/api${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
    return { A, srv, restarts: () => restarts };
  };
  const S = await mk({});
  let r = await S.A('/server/env');
  assert.equal(r.status, 200);
  const k = (name) => r.body.keys.find((x) => x.name === name);
  assert.deepEqual([k('FISH_API_KEY').set, k('FISH_API_KEY').shown, k('FISH_API_KEY').secret], [true, '•••• 7777', true]);
  assert.equal(k('PUBLIC_URL').shown, 'https://shop.example.test'); assert.equal(k('FISH_API_KEY_5').set, false); assert.equal(k('BOT_TOKEN').required, true);
  const raw = JSON.stringify(r.body); assert.ok(!raw.includes(SECRET_FISH) && !raw.includes(TOKEN) && !raw.includes('correct-horse-battery'), 'no secret in the answer');
  assert.equal(r.body.managed, false); assert.deepEqual(r.body.pending, [], 'file = running settings');
  assert.deepEqual(r.body.groups.map((g) => g[0]), ['main', 'db', 'r2', 'fish', 'click', 'reseller', 'translate']);
  // the admin password again: a stolen session alone cannot change keys
  r = await S.A('/server/env', { password: 'wrong', set: { FISH_API_KEY_5: 'new-fifth-key-value-1234567' } });
  assert.equal(r.status, 403); assert.equal(r.body.field, 'password'); assert.equal(readEnvFile(envFile).FISH_API_KEY_5, undefined);
  r = await S.A('/server/env', { password: 'correct-horse-battery', set: { FISH_API_KEY_5: 'new-fifth-key-value-1234567', PUBLIC_URL: 'http://bad' } });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'PUBLIC_URL'); assert.equal(readEnvFile(envFile).FISH_API_KEY_5, undefined, 'all-or-nothing');
  r = await S.A('/server/env', { password: 'correct-horse-battery', set: { FISH_API_KEY_5: 'new-fifth-key-value-1234567', FISH_API_KEY_6: 'sixth-key-value-abcdefg-9876' } });
  assert.equal(r.status, 200); assert.deepEqual(r.body.pending.sort(), ['FISH_API_KEY_5', 'FISH_API_KEY_6'], 'waits for a restart');
  assert.equal(readEnvFile(envFile).FISH_API_KEY_6, 'sixth-key-value-abcdefg-9876'); assert.equal(readEnvFile(envFile).FISH_API_KEY, SECRET_FISH, 'others untouched');
  assert.equal(r.body.keys.find((x) => x.name === 'FISH_API_KEY_6').shown, '•••• 9876');
  assert.equal((await S.A('/server/env', { password: 'correct-horse-battery', unset: ['BOT_TOKEN'] })).status, 400, 'required ones cannot be removed');
  r = await S.A('/server/env', { password: 'correct-horse-battery', unset: ['FISH_API_KEY_6'] }); assert.equal(r.status, 200); assert.equal(readEnvFile(envFile).FISH_API_KEY_6, undefined);
  assert.equal((await S.A('/server/env', { password: 'correct-horse-battery', set: { NOT_A_VAR: 'x' } })).status, 400);
  // restart: only a systemd-managed server restarts itself
  r = await S.A('/server/restart', { password: 'correct-horse-battery' }); assert.equal(r.status, 409); assert.equal(S.restarts(), 0);
  S.srv.close();
  const M = await mk({ SERVICE_MANAGED: '1' });
  assert.equal((await M.A('/server/env')).body.managed, true);
  assert.equal((await M.A('/server/restart', { password: 'nope' })).status, 403); assert.equal(M.restarts(), 0);
  r = await M.A('/server/restart', { password: 'correct-horse-battery' }); assert.equal(r.status, 200); assert.equal(r.body.restarting, true); assert.equal(M.restarts(), 1);
  // without a session nothing at all
  assert.equal((await fetch(M.srv.address() ? `http://127.0.0.1:${M.srv.address().port}/telegram-plugin/api/server/env` : '')).status, 401);
  M.srv.close(); await db.close?.();
  const adminJs = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8');
  assert.ok(adminJs.includes('server: serverPage') && adminJs.includes("api('/server/restart'"), 'admin panel page');
  assert.ok(fs.readFileSync(path.join(root, 'admin', 'index.html'), 'utf8').includes('data-v="server"'), 'menu item');
}
ok('Admin -> Server: masked values only, admin password required (403), all-or-nothing checks, pending until restart, required ones stay, restart only under systemd');

// the server reads the same names; set-up mode when the required ones are missing
{
  const s = fs.readFileSync(path.join(root, 'src', 'server.mjs'), 'utf8');
  assert.ok(s.includes('ENV_PROCESS_NAMES.has(k)') && s.includes('createSetupServer(') && s.includes("ENV_REQUIRED.filter((n) => !env[n] || envCheck(n, env[n]))"));
  assert.ok(!/process\.exit\(1\)/.test(s), 'a missing setting no longer stops the server: it starts in set-up mode');
}
ok('src/server.mjs: one list of names, set-up mode instead of exiting when settings are missing');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nALL ${n} SERVER ENV CHECKS PASSED`);
process.exit(0);
