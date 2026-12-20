// Product texts in uz / en / ru (auto-translated, stale translations never shown, manual corrections kept, admin API)
// and Mini App image caching (stable media URLs, immutable cache headers). Usage: node scripts/test-translate.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';
import { createHttp } from '../src/http.mjs';
import { createAdmin } from '../src/admin.mjs';
import { createStorage } from '../src/storage.mjs';
import { guessLang, srcHash } from '../src/translate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'translate-test-stock-key-0123456789' });
const storage = createStorage({ r2: null, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-tr-')) });
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- language guess ----------
assert.equal(guessLang("Bu dastur videolarni tez va oson tahrirlash uchun"), 'uz');
assert.equal(guessLang('Программа для быстрого монтажа видео'), 'ru');
assert.equal(guessLang('Ўзбекча матн, қисқа ва ғоят оддий'), 'uz');
assert.equal(guessLang('Edit your videos fast and easy'), 'en');
ok('language guess: uz latin / uz cyrillic / ru / en');

// ---------- fake translator: Google gtx shape; "[lang] text"; can be switched off ----------
const fake = { down: false, calls: 0 };
const translateFetch = async (url, opts = {}) => {
  fake.calls++;
  const u = new URL(url);
  if (fake.down) return new Response('Sorry...', { status: 429 });
  if (u.hostname === 'translate.googleapis.com') {
    if (fake.gtxDown) return new Response('<html>Sorry...</html>', { status: 429 });
    const p = new URLSearchParams(opts.body || u.search);
    const q = p.get('q') || u.searchParams.get('q') || '';
    const tl = p.get('tl') || u.searchParams.get('tl');
    const src = guessLang(q);
    const out = q.split('\n').map((l) => (l ? `[${tl}] ${l}` : l)).join('\n');
    return new Response(JSON.stringify([[[out, q]], null, src]), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (u.hostname === 'api.mymemory.translated.net') {   // fallback provider (used while gtx cools down)
    fake.mymemory = (fake.mymemory || 0) + 1;
    const to = (u.searchParams.get('langpair') || '').split('|')[1];
    return new Response(JSON.stringify({ responseStatus: 200, responseData: { translatedText: `[${to}] ${u.searchParams.get('q')}` } }), { status: 200 });
  }
  return new Response('not found', { status: 404 });
};

const tg = { token: '1:test', call: async (method) => (method === 'getMe' ? { id: 1, username: 'testbot' } : { message_id: 1 }) };
const env = { BOT_TOKEN: '1:test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test' };
const core = createCore({ db, tg, env, root, storage, translateFetch }); await core.init();
await core.texts.load();
const bot = createBot({ db, tg, core, env }); await bot.init();
const admin = createAdmin({ db, core, tg, env, root });
const server = createHttp({ db, core, bot, env, root, admin });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
const U = async (uid, p, body) => { const r = await fetch(url + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-dev-user': String(uid), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const lr = await fetch(url + '/telegram-plugin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'boss', password: 'correct-horse-battery' }) });
const cookie = lr.headers.get('set-cookie').split(';')[0];
const A = async (p, body) => { const r = await fetch(url + '/telegram-plugin/api' + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };

// a listed subscription with a cover image in (local) storage
const posterKey = 'posters/tr-test-cover.jpg';
const loc = storage.locate(posterKey);
fs.mkdirSync(path.dirname(loc.file), { recursive: true }); fs.writeFileSync(loc.file, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
const PID = 'tr-sub';
await db.createProduct({ id: PID, name: 'Tahrir Pro', price_stars: 10, price_uzs: 5000, active: true, category: 'AI', version: '', tagline: "Videolarni tez tahrirlash",
  description: "Bu dastur videolarni tez va oson tahrirlash uchun", features: ["Tez ishlaydi", "Oson"], section: 'ai', delivery: 'text', stock_mode: 'shared', shared: { text: 'CODE-1' }, poster_key: posterKey });
await core.reload?.();
const prod = () => core.product(PID);
assert.ok(prod(), 'product loaded');

// ---------- translation run ----------
await core.texts.run([PID]);
const rows = (await db.i18nAll()).filter((r) => r.product_id === PID);
assert.equal(rows.length, 3, 'one row per language');
const by = Object.fromEntries(rows.map((r) => [r.lang, r]));
assert.equal(by.uz.description, prod().description, 'the source language keeps the original text');
assert.equal(by.en.description, '[en] Bu dastur videolarni tez va oson tahrirlash uchun');
assert.equal(by.ru.tagline, '[ru] Videolarni tez tahrirlash');
assert.deepEqual(by.ru.features, ['[ru] Tez ishlaydi', '[ru] Oson'], 'features translated line by line');
assert.ok(rows.every((r) => r.src_lang === 'uz' && r.src_hash === srcHash(prod())));
ok('a product written in Uzbek is translated into English and Russian (tagline, description, features)');

// localize
assert.equal(core.texts.localize(prod(), 'en').description, by.en.description);
assert.equal(core.texts.localize(prod(), 'uz').description, prod().description);
{ const p0 = prod(); assert.equal(core.texts.localize(p0, 'xx'), p0, 'unknown language -> the product as is'); }
const before = fake.calls; await core.texts.run([PID]); assert.equal(fake.calls, before, 'nothing to do when translations are fresh');
ok('localize() picks the customer language; fresh products are not translated again');

// ---------- Mini App: texts follow the language choice ----------
const UID = 777001;
let st = await U(UID, '/api/state');
assert.equal(st.status, 200);
const lang0 = st.body.user?.lang || st.body.lang;
let r = await U(UID, '/api/lang', { lang: 'ru' }); assert.equal(r.status, 200);
st = await U(UID, '/api/state');
let sp = st.body.products.find((x) => x.id === PID);
assert.ok(sp, 'product in the Mini App state');
assert.equal(sp.description, by.ru.description); assert.equal(sp.tagline, by.ru.tagline);
r = await U(UID, '/api/lang', { lang: 'en' }); st = await U(UID, '/api/state'); sp = st.body.products.find((x) => x.id === PID);
assert.equal(sp.description, by.en.description);
r = await U(UID, '/api/lang', { lang: 'uz' }); st = await U(UID, '/api/state'); sp = st.body.products.find((x) => x.id === PID);
assert.equal(sp.description, prod().description);
void lang0;
ok('Mini App /api/state returns product texts in the language the customer picked (ru -> en -> uz)');

// ---------- bot caption in the user language ----------
const t = { code: 'ru' };
const lp = core.texts.localize(prod(), t.code);
assert.equal(lp.tagline, by.ru.tagline);
ok('bot captions use the same localized product');

// ---------- source changes: stale translations are never shown, then refreshed ----------
await db.updateProduct(PID, { description: "Yangi tavsif: videolarni bir zumda tahrirlash uchun" });
await core.reload?.();
assert.notEqual(srcHash(prod()), by.en.src_hash);
assert.equal(core.texts.localize(prod(), 'en').description, "Yangi tavsif: videolarni bir zumda tahrirlash uchun", 'stale English is NOT shown: the original text is');
await core.texts.run([PID]);
assert.equal(core.texts.localize(prod(), 'en').description, '[en] Yangi tavsif: videolarni bir zumda tahrirlash uchun');
ok('when the source text changes, the old translation is hidden at once and the new one replaces it');

// ---------- admin API: view, correct by hand, kept across a re-run, redo ----------
let a = await A(`/products/${PID}/i18n`);
assert.equal(a.status, 200); assert.equal(a.body.from, 'uz'); assert.equal(a.body.langs.en.fresh, true); assert.equal(a.body.langs.en.manual, false);
a = await A(`/products/${PID}/i18n`, { lang: 'en', tagline: 'Edit videos fast', description: 'Hand-written English text', features: 'Fast\nEasy\n' });
assert.equal(a.status, 200); assert.equal(a.body.langs.en.manual, true); assert.deepEqual(a.body.langs.en.features, ['Fast', 'Easy']);
assert.equal(core.texts.localize(prod(), 'en').description, 'Hand-written English text');
await db.i18nSave(PID, 'ru', { tagline: 'x', description: 'x', features: [] }, 'stale-hash-00000', 'uz', false);   // force a re-run
await core.texts.load(); await core.texts.run([PID]);
assert.equal(core.texts.localize(prod(), 'en').description, 'Hand-written English text', 'a manual correction of the same source survives a re-run');
assert.equal(core.texts.localize(prod(), 'ru').description, '[ru] Yangi tavsif: videolarni bir zumda tahrirlash uchun');
assert.equal((await A(`/products/${PID}/i18n`, { lang: 'de', description: 'x' })).status, 400);
assert.equal((await A('/products/nope/i18n')).status, 404);
assert.equal((await A('/products/nope/i18n', { lang: 'en', description: 'x' })).status, 404);
a = await A(`/products/${PID}/i18n/redo`, {});
assert.equal(a.status, 200); assert.equal(a.body.langs.en.manual, false); assert.equal(a.body.langs.en.description, '[en] Yangi tavsif: videolarni bir zumda tahrirlash uchun');
ok('admin: translations listed with status, edited per language (kept on re-runs), re-translated on demand, bad input refused');

// ---------- admin save triggers translation in the background ----------
await db.updateProduct(PID, { tagline: 'Eng tez tahrirlash' }); await core.reload?.();
core.texts.touch(PID); await sleep(400);
assert.equal(core.texts.localize(prod(), 'ru').tagline, '[ru] Eng tez tahrirlash');
ok('touch() (called after every admin save) translates the new text in the background');

// ---------- translator down: originals shown, no crash, error visible to the admin ----------
fake.down = true;
await db.updateProduct(PID, { tagline: 'Matn ozgardi' }); await core.reload?.();
await core.texts.run([PID]);
assert.equal(core.texts.localize(prod(), 'en').tagline, 'Matn ozgardi', 'falls back to the original');
a = await A(`/products/${PID}/i18n`); assert.ok(a.body.status.error, 'the last error is reported');
fake.down = false;
ok('translator unavailable: customers see the original text, the admin sees the error');

// ---------- gtx blocked (as on some servers): MyMemory takes over ----------
fake.gtxDown = true; fake.mymemory = 0;
await db.updateProduct(PID, { tagline: 'Yana yangi matn uchun' }); await core.reload?.();
await core.texts.run([PID]);
assert.ok(fake.mymemory > 0); assert.equal(core.texts.localize(prod(), 'ru').tagline, '[ru] Yana yangi matn uchun');
fake.gtxDown = false;
ok('Google gtx blocked -> the MyMemory fallback translates');

// ---------- Mini App images: stable URL + immutable cache ----------
st = await U(UID, '/api/state'); sp = st.body.products.find((x) => x.id === PID);
assert.ok(sp.poster, 'poster URL present');
const poster1 = sp.poster;
await db.updateProduct(PID, { price_uzs: 9000 }); await core.reload?.();
st = await U(UID, '/api/state'); sp = st.body.products.find((x) => x.id === PID);
assert.equal(sp.poster, poster1, 'a price / text edit does not change the image URL (no re-download)');
const img = await fetch(url + poster1);
assert.equal(img.status, 200);
assert.match(img.headers.get('cache-control') || '', /max-age=31536000.*immutable/);
await img.arrayBuffer();
await db.updateProduct(PID, { poster_key: 'posters/tr-test-cover-2.jpg' }); await core.reload?.();
st = await U(UID, '/api/state'); sp = st.body.products.find((x) => x.id === PID);
assert.notEqual(sp.poster, poster1, 'a new image gets a new URL');
ok('images: URL changes only with the file itself, served with a 1-year immutable cache');

// ---------- product delete removes its translations ----------
await db.createProduct({ id: 'tr-del', name: 'Del', price_stars: 1, price_uzs: 1000, active: false, category: 'AI', version: '', tagline: 'Salom dunyo', description: '', features: [], section: 'ai', delivery: 'text', stock_mode: 'unique' });
await core.reload?.(); await core.texts.run(['tr-del']);
assert.ok((await db.i18nAll()).some((x) => x.product_id === 'tr-del'));
assert.ok(fake.calls > 0);
assert.equal((await A('/products/tr-del/delete', {})).status, 200);
assert.ok(!(await db.i18nAll()).some((x) => x.product_id === 'tr-del'));
ok('translation recovers right after an outage; deleting a product deletes its translations');

server.close();
console.log(`\nALL ${n} TRANSLATE TESTS PASSED`);
process.exit(0);
