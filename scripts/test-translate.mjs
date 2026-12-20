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
import { guessLang, srcHash, chunkBytes, quotaWait, createTranslator } from '../src/translate.mjs';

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
assert.equal(guessLang('Cheksiz kirish, 1 oylik obuna'), 'uz'); assert.equal(guessLang('Shaxsiy akkauntga ulanadi'), 'uz');
assert.equal(guessLang('ChatGPT Plus subscription for 1 month'), 'en'); assert.equal(guessLang("O'zbekcha"), 'uz');
assert.equal(guessLang('Google Gemini Pro'), 'en'); assert.equal(guessLang('Stylish design'), 'en'); assert.equal(guessLang('Canva Pro'), 'en');
ok('language guess: uz latin / uz cyrillic / ru / en');

// ---------- translator unit checks (own fake network, own clock) ----------
{
  const cyr = 'Привет, это длинное описание продукта. '.repeat(40);
  const parts = chunkBytes(cyr, 450);
  assert.ok(parts.length > 1 && parts.every((x) => Buffer.byteLength(x) <= 450), 'Cyrillic is cut by BYTES (2 per letter)');
  assert.equal(parts.join(''), cyr, 'nothing lost or added between chunks');
  assert.ok(chunkBytes('x'.repeat(2000), 450).every((x) => Buffer.byteLength(x) <= 450));
  assert.deepEqual(chunkBytes('short'), ['short']);
  assert.equal(quotaWait('MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY. NEXT AVAILABLE IN 23 HOURS 59 MINUTES 10 SECONDS VISIT ...'), (23 * 3600 + 59 * 60 + 10) * 1000);
  assert.equal(quotaWait('other'), 0);

  let clock = 1_000_000; const log = [];
  const mm = { quota: false, tm: false };
  const f = async (url, opts = {}) => {
    const u = new URL(url); log.push(u.hostname + (u.searchParams.get('de') ? '+de' : ''));
    if (u.hostname === 'translate.googleapis.com') return new Response('<html>Sorry...</html>', { status: 429 });
    if (u.hostname === 'api.mymemory.translated.net') {
      if (mm.text) return new Response(JSON.stringify({ responseStatus: 200, responseDetails: '', quotaFinished: false, responseData: { translatedText: mm.text }, matches: [] }), { status: 200 });
      if (mm.quota) return new Response(JSON.stringify({ responseStatus: 429, quotaFinished: true, responseDetails: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY. NEXT AVAILABLE IN 2 HOURS 00 MINUTES 00 SECONDS', responseData: { translatedText: 'MYMEMORY WARNING' } }), { status: 200 });
      const to = u.searchParams.get('langpair').split('|')[1]; const q = u.searchParams.get('q');
      return new Response(JSON.stringify({ responseStatus: 200, responseData: { translatedText: 'Google TRANSLEON', match: 0.98 },
        matches: [{ translation: 'Google TRANSLEON', 'created-by': 'MateCat' }, { translation: `[${to}] ${q}`, 'created-by': 'MT!' }] }), { status: 200 });
    }
    if (u.hostname === 'api.cognitive.microsofttranslator.com') {
      if (mm.azure401) return new Response(JSON.stringify({ error: { code: 401001, message: 'The request is not authorized because credentials are missing or invalid.' } }), { status: 401 });
      const txt = (() => { try { return JSON.parse(opts.body)[0].Text; } catch { return ''; } })();
      // mm.detect: what the detector says about SHORT texts (brand lists); long texts are read as Uzbek
      return new Response(JSON.stringify([{ detectedLanguage: { language: mm.detect && txt.length < 40 ? mm.detect : 'uz' }, translations: [{ text: `<az-${u.searchParams.get('to')}>`, to: u.searchParams.get('to') }] }]), { status: 200 });
    }
    return new Response('nf', { status: 404 });
  };
  const tr = createTranslator({ env: { MYMEMORY_EMAIL: 'shop@example.test' }, fetchImpl: f, now: () => clock });
  let r = await tr.translate('salom', 'ru', null, 'uz');
  assert.equal(r.text, '[ru] salom', "MyMemory: its machine translation wins over junk 'translation memory' matches");
  assert.ok(log.includes('api.mymemory.translated.net+de'), 'MYMEMORY_EMAIL is sent (10x free limit)');
  mm.quota = true; log.length = 0;
  await assert.rejects(tr.translate('matn', 'en', null, 'uz'), (e) => e.quota === true);
  let st = tr.status(); assert.equal(st.quota, true); assert.ok(st.quotaUntil.mymemory >= clock + 2 * 3600e3 - 1000, 'blocked until the limit resets');
  log.length = 0;
  await assert.rejects(tr.translate('matn', 'en', null, 'uz'), (e) => e.quota === true);
  assert.equal(log.length, 0, 'no calls at all while the limit is used up and keyless Google is pausing (was: every 2 minutes)');
  await assert.rejects(tr.translate('matn', 'en', null, 'uz', { force: true }), (e) => e.quota === true);
  assert.deepEqual(log, ['translate.googleapis.com'], 'an admin action still tries the pausing provider, never the one out of its limit');
  clock += 2 * 3600e3 + 1000; mm.quota = false;
  r = await tr.translate('matn', 'en', null, 'uz'); assert.equal(r.text, '[en] matn', 'resumes by itself once the limit resets');
  assert.equal(tr.status().quota, false);

  // Azure first when its key is set; the language it detects corrects a wrong guess
  const az = createTranslator({ env: { AZURE_TRANSLATOR_KEY: 'k', AZURE_TRANSLATOR_REGION: 'westeurope' }, fetchImpl: f, now: () => clock });
  log.length = 0;
  const desc = 'Rocket Pro Max Ultra Studio Edition 2027 full pack';   // looks English to us, Azure detects Uzbek on a long enough text
  const pr = await az.translateProduct({ tagline: 'Rocket', description: desc, features: [] });
  assert.equal(pr.from, 'uz'); assert.equal(pr.out.uz.description, desc); assert.equal(pr.out.en.description, '<az-en>'); assert.equal(pr.out.ru.tagline, '<az-ru>');
  // a short feature list detected as English does not flip an Uzbek product
  mm.detect = 'en';
  const pu = await az.translateProduct({ tagline: 'ChatGPT Plus obunasi bir oyga', description: 'Bu obuna bir oy davomida barcha imkoniyatlar bilan ishlaydi', features: ['GPT-4o', 'Unlimited DALL-E'] });
  assert.equal(pu.from, 'uz'); assert.deepEqual(pu.out.uz.features, ['GPT-4o', 'Unlimited DALL-E']);
  mm.detect = null;
  assert.ok(log.every((h) => h === 'api.cognitive.microsofttranslator.com'));
  assert.deepEqual(az.status().providers, ['azure', 'gtx', 'mymemory']);

  // a product text that mentions a limit is a translation, not a quota error
  const t2 = createTranslator({ env: {}, fetchImpl: f, now: () => clock });
  mm.text = 'No daily limit, unlimited quota';
  r = await t2.translate("Kunlik limit yo'q", 'en', null, 'uz');
  assert.equal(r.text, 'No daily limit, unlimited quota'); assert.equal(t2.status().quota, false); assert.deepEqual(t2.status().quotaUntil, {});
  mm.text = null;
  // own key misconfigured while MyMemory is out of its limit: the admin sees the key problem, not the limit
  const t3 = createTranslator({ env: { AZURE_TRANSLATOR_KEY: 'bad' }, fetchImpl: f, now: () => clock });
  mm.quota = true; mm.azure401 = true;
  await assert.rejects(t3.translate('matn', 'en', null, 'uz'), /azure: The request is not authorized/);
  assert.ok(t3.status().quotaUntil.mymemory, 'MyMemory was out of its limit in the same call');
  await assert.rejects(t3.translate('matn', 'en', null, 'uz', { force: true }), /azure: The request is not authorized/);
  assert.equal(t3.status().quota, false); assert.match(t3.status().error, /azure/);
  mm.quota = false; mm.azure401 = false;

  // translation memory: identical texts are not sent again
  const seen = new Map(); const memo = { get: (t, to, fr) => seen.get(`${fr}|${to}|${t}`) ?? null, set: (t, to, fr, o) => seen.set(`${fr}|${to}|${t}`, o) };
  await tr.translateProduct({ tagline: 'Tez ishlaydi', description: '', features: [] }, { from: 'uz', memo });
  log.length = 0;
  const again = await tr.translateProduct({ tagline: 'Tez ishlaydi', description: '', features: [] }, { from: 'uz', memo });
  assert.equal(log.length, 0, 'served from memory'); assert.equal(again.out.ru.tagline, '[ru] Tez ishlaydi');
}
ok('translator: byte-safe chunks, MyMemory MT preferred + email, daily limit respected (no wasted calls) and resumed, Azure + detection fix only on real sentences, "limit" in a text is not a quota, key errors shown first, translation memory');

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
    const sl = u.searchParams.get('sl'); const src = sl && sl !== 'auto' ? sl : guessLang(q);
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
await core.texts.run([PID], { force: true });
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

// ---------- background pass skips hidden products; a failed re-translate keeps the old texts ----------
await db.createProduct({ id: 'tr-hidden', name: 'Hidden', price_stars: 1, price_uzs: 1000, active: false, category: 'AI', version: '', tagline: 'Yashirin mahsulot uchun', description: '', features: [], section: 'ai', delivery: 'text', stock_mode: 'unique' });
await core.reload?.(); await core.texts.run();
assert.ok(!(await db.i18nAll()).some((x) => x.product_id === 'tr-hidden'), 'hidden products do not use up the free limit');
await db.createProduct({ id: 'tr-plug', name: 'Plug', price_stars: 1, price_uzs: 1000, active: false, category: 'T', version: '', tagline: 'Botda qizil rangda ko\'rinadi', description: '', features: [], section: 'plugin' });
await core.reload?.(); await core.texts.run([], {}); await core.texts.run(null, { force: true });
assert.ok((await db.i18nAll()).some((x) => x.product_id === 'tr-plug'), 'off-sale plugins (shown in red in the bot) are translated');
// an admin save that fails is retried by the background pass
fake.down = true;
await db.createProduct({ id: 'tr-retry', name: 'R', price_stars: 1, price_uzs: 1000, active: false, category: 'AI', version: '', tagline: 'Qayta urinish uchun matn', description: '', features: [], section: 'ai', delivery: 'text', stock_mode: 'unique' });
await core.reload?.(); await core.texts.run(['tr-retry'], { force: true });
fake.down = false; await core.texts.run(null, { force: true });
assert.ok((await db.i18nAll()).some((x) => x.product_id === 'tr-retry'), 'a hidden product the admin saved during an outage is translated later');
const keep = core.texts.localize(prod(), 'ru').tagline;
fake.down = true;
a = await A(`/products/${PID}/i18n/redo`, {});
assert.equal(a.status, 502); assert.equal(core.texts.localize(prod(), 'ru').tagline, keep, 'old translation kept when the translator fails');
fake.down = false;
a = await A(`/products/${PID}/i18n/redo`, { from: 'uz' });
assert.equal(a.status, 200); assert.equal(a.body.from, 'uz');
// redo during a running pass: serialized, the admin's source language wins
await db.updateProduct(PID, { description: 'Parallel tahrir uchun yangi matn bu yerda' }); await core.reload?.();
const pass = core.texts.run(null, { force: true });
a = await A(`/products/${PID}/i18n/redo`, { from: 'uz' }); await pass; await sleep(300);
assert.equal(a.status, 200);
assert.ok((await db.i18nAll()).filter((x) => x.product_id === PID).every((x) => x.src_lang === 'uz'));
ok('background pass translates only listed products; re-translate failure keeps the old texts; admin can set the source language');

// ---------- product delete removes its translations ----------
await db.createProduct({ id: 'tr-del', name: 'Del', price_stars: 1, price_uzs: 1000, active: false, category: 'AI', version: '', tagline: 'Salom dunyo', description: '', features: [], section: 'ai', delivery: 'text', stock_mode: 'unique' });
await core.reload?.(); await core.texts.run(['tr-del'], { force: true });
assert.ok((await db.i18nAll()).some((x) => x.product_id === 'tr-del'));
assert.ok(fake.calls > 0);
assert.equal((await A('/products/tr-del/delete', {})).status, 200);
assert.ok(!(await db.i18nAll()).some((x) => x.product_id === 'tr-del'));
ok('translation recovers right after an outage; deleting a product deletes its translations');

server.close();
console.log(`\nALL ${n} TRANSLATE TESTS PASSED`);
process.exit(0);
