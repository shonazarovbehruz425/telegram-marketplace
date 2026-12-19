// Bot side of the catalog sections (chooser, section lists, program / AI cards, protected deliveries, sold-out / NO_STOCK paths, old callbacks, i18n).
// Real bot + core + db (PGlite), fake Telegram. Usage: node scripts/test-bot-sections.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';
import { createStorage } from '../src/storage.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'test-stock-key-0123456789' });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-botsec-'));
const storage = createStorage({ r2: null, dataDir: tmp });
const put = (key, bytes) => { const p = path.join(tmp, 'uploads', key); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, bytes); };

const log = []; const allHtml = []; const allMarkups = [];
let refundOk = true; let failMedia = false;
const errors = [];
const origErr = console.error; console.error = (...a) => { errors.push(a.join(' ')); };
const tg = {
  call: async (method, params = {}, files) => {
    log.push({ method, params, files: files ? Object.keys(files) : null, fileInfo: files });
    if (params.parse_mode === 'HTML') allHtml.push({ text: String(params.text ?? params.caption ?? ''), caption: method !== 'sendMessage' && method !== 'editMessageText', method });
    if (params.reply_markup?.inline_keyboard) allMarkups.push(params.reply_markup);
    if (method === 'getMe') return { username: 'testbot' };
    if (failMedia && /^(sendVideo|sendPhoto)$/.test(method)) return null;
    if (method === 'sendVideo') return { message_id: 1, video: { file_id: 'vid_' + (params.video || 'new') } };
    if (method === 'sendPhoto') return { message_id: 1, photo: [{ file_id: 'small' }, { file_id: 'ph_' + (params.photo || 'new') }] };
    if (method === 'sendDocument') return { message_id: 1, document: { file_id: 'doc_' + params.chat_id } };
    if (method === 'refundStarPayment') { if (!refundOk) throw new Error('refund denied'); return true; }
    if (method === 'createInvoiceLink') return 'https://t.me/$inv';
    return { message_id: 1 };
  },
};
const env = { BOT_TOKEN: '1:test', ADMIN_IDS: '9001', PUBLIC_URL: 'https://example.test' };
const core = createCore({ db, tg, env, root, storage });
await core.init();
const bot = createBot({ db, tg, core, env });
await bot.init();

const clear = () => { log.length = 0; errors.length = 0; };
const texts = (chat) => log.filter((l) => l.params.chat_id === chat && /^(sendMessage|editMessageText|sendVideo|sendPhoto|sendDocument)$/.test(l.method)).map((l) => `${l.params.text || ''}${l.params.caption || ''}`);
const sent = (to, re) => texts(to).some((t) => re.test(t));
let uid = 0; const seen = new Set();
const U = (id, name) => ({ id, first_name: name, username: name.toLowerCase(), is_bot: false });
const prep = async (from, lang = 'uz') => { if (seen.has(from.id)) return; seen.add(from.id); await db.touchUser(from); await db.setLang(from.id, lang); };
const msg = async (from, text, extra = {}) => { await prep(from); return bot.handle({ update_id: ++uid, message: { message_id: uid, chat: { id: from.id, type: 'private' }, from, text, ...extra } }); };
const cbq = async (from, data, message) => { await prep(from); return bot.handle({ update_id: ++uid, callback_query: { id: 'c' + uid, from, data, message: message || { message_id: 5, chat: { id: from.id }, text: 'x' } } }); };
const pre = async (from, orderId, amount) => { clear(); await bot.handle({ update_id: ++uid, pre_checkout_query: { id: 'pq' + uid, from, currency: 'XTR', total_amount: amount, invoice_payload: `o:${orderId}` } }); return log.find((l) => l.method === 'answerPreCheckoutQuery').params; };
const pay = (from, orderId, charge) => msg(from, '', { successful_payment: { invoice_payload: `o:${orderId}`, telegram_payment_charge_id: charge, currency: 'XTR' } });
const answers = () => log.filter((l) => l.method === 'answerCallbackQuery').map((l) => l.params);
const kb = (l) => (l.params.reply_markup?.inline_keyboard || []).flat();
const lastOf = (method, chat) => [...log].reverse().find((l) => l.method === method && (chat === undefined || l.params.chat_id === chat));
let n = 0; const ok = (s) => { console.log(`ok ${++n} ${s}`); };

const alice = U(1001, 'Alice'); const bob = U(2002, 'Bob'); const carl = U(3003, 'Carl'); const dina = U(4004, 'Dina'); const eli = U(5005, 'Eli'); const admin = U(9001, 'Admin');

for (const u of [alice, bob, carl, dina, eli, admin]) await prep(u);
// ---------- fixtures ----------
const hex = (c) => c.repeat(32);
put(`up/poster/${hex('a')}/cover.jpg`, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
put(`up/preview/${hex('b')}/prev.mp4`, Buffer.from('fake-mp4-bytes'));
put(`up/package/${hex('c')}/tool.zip`, Buffer.from('PK-fake-zip'));
const base = { price_stars: 100, price_uzs: 20000, category: 'Chat', version: '1.0.0' };
await db.createProduct({ ...base, id: 'prog-video', name: 'Prog <Video> & Co', section: 'program', delivery: 'file', tagline: 'Fast & "easy"', description: 'Desc <b>x</b>', features: ['Feat <1>', 'Feat 2'], pkg_key: `up/package/${hex('c')}/tool.zip`, pkg_size: 11, pkg_sha256: 'ab'.repeat(32), pkg_name: 'tool.zip', preview_key: `up/preview/${hex('b')}/prev.mp4`, preview_size: 14, poster_key: `up/poster/${hex('a')}/cover.jpg`, instructions: 'Run the exe & enjoy <fast>', sort_order: 101 });
await db.createProduct({ ...base, id: 'prog-photo', name: 'Prog Photo', section: 'program', delivery: 'link', stock_mode: 'shared', shared: { link: 'https://dl.example.test/get?a=1&b=2', note: 'n' }, tagline: 't', description: 'd', poster_key: `up/poster/${hex('a')}/cover.jpg`, sort_order: 102 });
await db.createProduct({ ...base, id: 'prog-text', name: 'Prog Text', section: 'program', delivery: 'text', stock_mode: 'shared', shared: { text: 'KEY-123-<X>' }, tagline: 't', description: 'd', sort_order: 103 });
await db.createProduct({ ...base, id: 'ai-acc', name: 'ChatGPT <Plus>', section: 'ai', delivery: 'account', stock_mode: 'unique', duration: '1 oy', tagline: 'Hesob', description: 'GPT', features: ['A', 'B'], instructions: 'Kiring: <site> & foydalaning', version: '', price_stars: 50, price_uzs: 10000, poster_key: `up/poster/${hex('a')}/cover.jpg`, sort_order: 201 });
await db.createProduct({ ...base, id: 'ai-link', name: 'Gemini Link', section: 'ai', delivery: 'link', stock_mode: 'shared', shared: { link: 'https://join.example.test/x?t=1&u=2' }, duration: '3 oy', tagline: 'Havola', description: 'd', price_stars: 40, price_uzs: 8000, sort_order: 202 });
await db.createProduct({ ...base, id: 'ai-one', name: 'Claude One', section: 'ai', delivery: 'text', stock_mode: 'unique', tagline: 'Kod', description: 'd', price_stars: 30, price_uzs: 6000, sort_order: 203 });
await db.createProduct({ ...base, id: 'ai-two', name: 'Claude Two', section: 'ai', delivery: 'text', stock_mode: 'unique', tagline: 'Kod', description: 'd', price_stars: 30, price_uzs: 6000, sort_order: 204 });
await db.createProduct({ ...base, id: 'ai-empty', name: 'Sold Out AI', section: 'ai', delivery: 'text', stock_mode: 'unique', tagline: 'x', description: 'd', price_stars: 30, price_uzs: 6000, sort_order: 205 });
await db.createProduct({ ...base, id: 'ai-off', name: 'Hidden AI', section: 'ai', delivery: 'text', stock_mode: 'shared', shared: { text: 'zz' }, active: false, sort_order: 206 });
await db.createProduct({ ...base, id: 'ai-unconf', name: 'Unconfigured AI', section: 'ai', delivery: 'text', stock_mode: 'unique', sort_order: 207 });
await db.addStock('ai-acc', [{ login: 'user1@x.test', password: 'p<1>&"q' }, { login: 'user2@x.test', password: 'pass2' }, { login: 'user3@x.test', password: 'pass3' }, { login: 'user4@x.test', password: 'pass4' }, { login: 'user5@x.test', password: 'pass5' }, { login: 'user6@x.test', password: 'pass6' }, { login: 'user7@x.test', password: 'pass7' }]);
await db.addStock('ai-one', [{ text: 'ONE-CODE-1' }]);
await db.addStock('ai-two', [{ text: 'TWO-CODE-1' }]);
await db.addStock('ai-empty', [{ text: 'SOLD-1' }]);
{ // sell the only item of ai-empty -> sold out but still listed
  const oid = await db.createOrder(7777, 'ai-empty', 'grant', 0, 'XTR', 'pending'); await db.touchUser(U(7777, 'Zed'));
  await core.completeOrder(oid, null);
}
await core.listedProducts().length;
assert.equal(core.product('ai-empty').soldOut, true);
assert.equal(core.product('ai-unconf').listed, false);
assert.equal(core.product('ai-off').listed, false);
const listedPlugins = core.listedProducts('plugin').length;
ok(`fixtures: ${listedPlugins} plugins, programs ${core.listedProducts('program').length}, ai ${core.listedProducts('ai').length}`);

// ---------- 1. chooser ----------
clear();
await msg(alice, '/start');
const home = log.find((l) => l.method === 'sendMessage' && /Salom/.test(l.params.text));
assert.ok(kb(home).some((b) => b.callback_data === 'cs' && /Katalog/.test(b.text)), 'home Katalog -> chooser');
clear();
await msg(alice, '/catalog');
const ch = lastOf('sendMessage', 1001);
assert.match(ch.params.text, /Bo'limni tanlang/);
const chb = kb(ch);
assert.equal(chb.find((b) => /Plaginlar/.test(b.text)).text, `🧩 Plaginlar (${listedPlugins})`);
assert.equal(chb.find((b) => /Dasturlar/.test(b.text)).text, '💻 Dasturlar (3)');
assert.equal(chb.find((b) => /AI obunalar/.test(b.text)).text, '🤖 AI obunalar (5)', JSON.stringify(chb.map((b) => b.text)));
assert.deepEqual(chb.filter((b) => /^(pg|sl):/.test(b.callback_data)).map((b) => b.callback_data), ['pg:0:cs', 'sl:program:0:cs', 'sl:ai:0:cs']);
assert.ok(chb.some((b) => b.callback_data === 'home'), 'chooser back -> home');
clear(); await msg(alice, '/shop'); assert.ok(sent(1001, /Bo'limni tanlang/));
// the button edits the home message in place, back from chooser opened from "my" returns there
clear();
await cbq(alice, 'cs', { message_id: 50, chat: { id: 1001 }, text: 'home' });
assert.ok(log.some((l) => l.method === 'editMessageText' && l.params.message_id === 50 && /Bo'limni tanlang/.test(l.params.text)), 'edited in place');
clear();
await cbq(alice, 'cs:my:pf', { message_id: 51, chat: { id: 1001 }, text: 'x' });
const cm = log.find((l) => l.method === 'editMessageText');
assert.ok(kb(cm).some((b) => b.callback_data === 'my:pf'), 'chooser back keeps its origin');
assert.deepEqual(kb(cm).filter((b) => /^(pg|sl):/.test(b.callback_data)).map((b) => b.callback_data), ['pg:0:cs:my:pf', 'sl:program:0:cs:my:pf', 'sl:ai:0:cs:my:pf']);
clear(); await cbq(alice, 'cs:evil:payload', { message_id: 52, chat: { id: 1001 }, text: 'x' });
assert.ok(kb(log.find((l) => l.method === 'editMessageText')).some((b) => b.callback_data === 'home'), 'forged origin ignored');
// chooser pressed on a media card (photo / video): the card is replaced
clear(); await cbq(alice, 'cs', { message_id: 53, chat: { id: 1001 }, photo: [{}] });
assert.ok(log.some((l) => l.method === 'deleteMessage' && l.params.message_id === 53) && sent(1001, /Bo'limni tanlang/));
ok('chooser: home button / /catalog, counts, callbacks, in-place edit, origin chain');

// ---------- 2. section lists ----------
clear();
await cbq(alice, 'sl:program:0:cs');
let lv = log.find((l) => l.method === 'editMessageText');
let b = kb(lv);
assert.match(lv.params.text, /Dasturlar<\/b> · 3 ta/);
assert.deepEqual(b.filter((x) => /^p:/.test(x.callback_data)).map((x) => x.callback_data), ['p:prog-video:cs', 'p:prog-photo:cs', 'p:prog-text:cs']);
assert.ok(b.filter((x) => /^p:/.test(x.callback_data)).every((x) => x.style === 'success'));
assert.ok(b.some((x) => x.callback_data === 'cs' && /Orqaga/.test(x.text)), 'list back -> chooser');
clear();
await cbq(alice, 'sl:ai:0:cs:my');
lv = log.find((l) => l.method === 'editMessageText'); b = kb(lv);
const aiBtns = b.filter((x) => /^p:/.test(x.callback_data));
assert.deepEqual(aiBtns.map((x) => x.callback_data), ['p:ai-acc:cs:my', 'p:ai-link:cs:my', 'p:ai-one:cs:my', 'p:ai-two:cs:my', 'p:ai-empty:cs:my']);
const empt = aiBtns.find((x) => /ai-empty/.test(x.callback_data));
assert.equal(empt.style, 'danger'); assert.match(empt.text, /Tugagan/);
assert.match(aiBtns[0].text, /ChatGPT <Plus> · 1 oy - 10 000 so'm/); assert.equal(aiBtns[0].style, 'success');
assert.ok(!b.some((x) => /ai-off|ai-unconf/.test(x.callback_data)), 'inactive / unconfigured hidden');
assert.match(lv.params.text, /sotuvda: 4 · 🔴 tugagan: 1/);
assert.ok(b.some((x) => x.callback_data === 'cs:my' && /Orqaga/.test(x.text)), 'back -> chooser with origin');
// plugin list through the chooser: only plugins, back -> chooser
clear(); await cbq(alice, 'pg:0:cs');
lv = log.find((l) => l.method === 'editMessageText'); b = kb(lv);
assert.ok(b.filter((x) => /^p:/.test(x.callback_data)).length === 8 && b.every((x) => !/prog-|ai-/.test(x.callback_data)), 'plugin list holds plugins only');
assert.ok(b.some((x) => x.callback_data === 'cs') && !b.some((x) => x.callback_data === 'home'));
assert.ok(b.some((x) => x.callback_data === 'pg:1:cs'), 'next page keeps the chooser address');
// paging of a section + empty section
for (let i = 0; i < 9; i++) await db.createProduct({ ...base, id: `fill-${i}`, name: `Filler ${i}`, section: 'program', delivery: 'text', stock_mode: 'shared', shared: { text: 'k' + i }, tagline: 't', description: 'd', sort_order: 300 + i });
clear(); await cbq(alice, 'sl:program:1:cs');
lv = log.find((l) => l.method === 'editMessageText'); b = kb(lv);
assert.match(lv.params.text, /12 ta/); assert.ok(b.some((x) => x.text === '2/2') && b.some((x) => x.callback_data === 'sl:program:0:cs'));
clear(); await cbq(alice, 'sl:program:99:cs');   // page clamps
assert.ok(kb(log.find((l) => l.method === 'editMessageText')).some((x) => x.text === '2/2'));
clear(); await cbq(alice, 'sl:bogus:0'); assert.ok(!log.some((l) => /^(editMessageText|sendMessage)$/.test(l.method)), 'unknown section ignored');
// product card back goes to the page that holds the product
clear(); await cbq(alice, 'p:fill-8:cs', { message_id: 60, chat: { id: 1001 }, text: 'x' });
const fc = log.find((l) => l.method === 'sendMessage' && l.params.chat_id === 1001);
assert.ok(kb(fc).some((x) => x.callback_data === 'sl:program:1:cs' && /Orqaga/.test(x.text)), JSON.stringify(kb(fc)));
for (let i = 0; i < 9; i++) await db.deleteProduct?.(`fill-${i}`);
ok('section lists: program / ai / plugin, hidden items, sold-out red, paging, back chain, product back = its page');

// empty section text (deactivate every program)
{
  const keep = ['prog-video', 'prog-photo', 'prog-text'];
  const ids = core.listedProducts('program').map((p) => p.id);
  for (const id of ids) await db.setActive(id, false);
  clear(); await cbq(alice, 'sl:program:0:cs');
  const e = log.find((l) => l.method === 'editMessageText');
  assert.match(e.params.text, /tez orada/i); assert.ok(kb(e).some((x) => x.callback_data === 'cs'));
  clear(); await msg(alice, '/catalog');
  assert.equal(kb(lastOf('sendMessage', 1001)).find((x) => /Dasturlar/.test(x.text)).text, '💻 Dasturlar (0)');
  for (const id of ids) await db.setActive(id, true);
  assert.equal(core.listedProducts('program').length >= 3, true);
  void keep;
}
ok('empty section: friendly text, chooser count 0');

// ---------- 3. program / ai cards ----------
// program with video: video card, cached afterwards
clear();
await cbq(alice, 'p:prog-video:cs', { message_id: 70, chat: { id: 1001 }, text: 'list' });
let v = log.find((l) => l.method === 'sendVideo');
assert.ok(v && v.files?.includes('video') && v.fileInfo.video.buffer, 'video uploaded from storage');
assert.ok(log.some((l) => l.method === 'deleteMessage' && l.params.message_id === 70), 'list message replaced');
assert.match(v.params.caption, /💻 <b>Prog &lt;Video&gt; &amp; Co<\/b> · <i>v1\.0\.0<\/i>/);
assert.match(v.params.caption, /Fayl/); assert.match(v.params.caption, /Feat &lt;1&gt;/);
assert.ok(v.params.caption.length <= 1024);
const vb = kb(v);
assert.ok(vb.some((x) => x.callback_data === 'bs:prog-video') && vb.some((x) => x.callback_data === 'sl:program:0:cs'), 'pay buttons + back to the list page');
assert.ok(!vb.some((x) => /^dl:/.test(x.callback_data)));
clear();
await cbq(alice, 'p:prog-video:cs', { message_id: 71, chat: { id: 1001 }, text: 'list' });
v = log.find((l) => l.method === 'sendVideo');
assert.equal(v.files, null, 'second time: cached file_id, no upload'); assert.equal(v.params.video, 'vid_new');
// program with only a cover: photo, cached afterwards
clear();
await cbq(alice, 'p:prog-photo', { message_id: 72, chat: { id: 1001 }, text: 'list' });
let ph = log.find((l) => l.method === 'sendPhoto');
assert.ok(ph && ph.files.includes('photo') && ph.fileInfo.photo.path && fs.existsSync(ph.fileInfo.photo.path), 'photo uploaded from the cover file');
assert.ok(!log.some((l) => l.method === 'sendVideo'));
assert.ok(kb(ph).some((x) => x.callback_data === 'sl:program:0'), 'no ret -> plain list back');
clear();
await cbq(alice, 'p:prog-photo', { message_id: 73, chat: { id: 1001 }, text: 'list' });
ph = log.find((l) => l.method === 'sendPhoto');
assert.equal(ph.files, null); assert.equal(ph.params.photo, 'ph_new');
// program with neither: plain text card
clear();
await cbq(alice, 'p:prog-text:cs', { message_id: 74, chat: { id: 1001 }, text: 'list' });
assert.ok(!log.some((l) => /^(sendVideo|sendPhoto)$/.test(l.method)));
let tx = log.find((l) => l.method === 'sendMessage' && l.params.chat_id === 1001);
assert.match(tx.params.text, /Prog Text/); assert.match(tx.params.text, /Kod \/ kalit/);
// video send refused by Telegram -> falls back to the cover, then to text
failMedia = true; clear();
await cbq(alice, 'p:prog-video', { message_id: 75, chat: { id: 1001 }, text: 'list' });
failMedia = false;
assert.ok(log.some((l) => l.method === 'sendVideo') && log.some((l) => l.method === 'sendPhoto') && log.some((l) => l.method === 'sendMessage' && /Prog &lt;Video&gt;/.test(l.params.text)), 'video -> photo -> text fallback');
// AI card: cover, stock line (7 left -> none), sold-out, shared, unconfigured
clear(); await cbq(alice, 'p:ai-acc:cs', { message_id: 76, chat: { id: 1001 }, text: 'list' });
ph = log.find((l) => l.method === 'sendPhoto');
assert.ok(ph && !/Qoldi/.test(ph.params.caption), '7 left: no stock line');
assert.match(ph.params.caption, /Akkaunt/); assert.match(ph.params.caption, /⏳ 1 oy/); assert.ok(!/v1\.0\.0|<i>v/.test(ph.params.caption), 'no version on AI cards');
assert.match(ph.params.caption, /ChatGPT &lt;Plus&gt;/);
clear(); await cbq(alice, 'p:ai-one', { message_id: 77, chat: { id: 1001 }, text: 'list' });
tx = log.find((l) => l.method === 'sendMessage');
assert.match(tx.params.text, /Qoldi: <b>1<\/b>/, '1 left shows the stock line');
clear(); await cbq(alice, 'p:ai-empty', { message_id: 78, chat: { id: 1001 }, text: 'list' });
tx = log.find((l) => l.method === 'sendMessage');
assert.match(tx.params.text, /<b>Tugagan<\/b>/);
assert.deepEqual(kb(tx).map((x) => x.callback_data).filter((c) => /^(bs|bw|bb|bc|dl):/.test(c)), [], 'sold out: no pay buttons');
assert.ok(kb(tx).some((x) => x.callback_data === 'sl:ai:0'), 'back to its list');
clear(); await cbq(alice, 'p:ai-unconf', { message_id: 79, chat: { id: 1001 }, text: 'list' });
assert.ok(sent(1001, /mavjud emas/), 'unconfigured -> gone');
clear(); await cbq(alice, 'p:ai-off', { message_id: 79, chat: { id: 1001 }, text: 'list' });
assert.ok(sent(1001, /mavjud emas/), 'inactive -> gone');
// very long description / many features still fit
await db.updateProduct('prog-text', { description: 'D'.repeat(3000), features: Array.from({ length: 12 }, (_, i) => `Feature number ${i} ` + 'z'.repeat(60)) });
clear(); await cbq(alice, 'p:prog-text', { message_id: 80, chat: { id: 1001 }, text: 'list' });
tx = log.find((l) => l.method === 'sendMessage' && l.params.chat_id === 1001);
assert.ok(tx.params.text.length <= 3900 && /Prog Text/.test(tx.params.text) && /⭐/.test(tx.params.text));
await db.updateProduct('prog-video', { description: 'E'.repeat(1500) });
clear(); await cbq(alice, 'p:prog-video', { message_id: 81, chat: { id: 1001 }, text: 'list' });
v = log.find((l) => l.method === 'sendVideo');
assert.ok(v.params.caption.length <= 1000 && /…<\/blockquote>/.test(v.params.caption) && /Feat &lt;1&gt;/.test(v.params.caption), 'description truncated to fit the caption, features kept');
await db.updateProduct('prog-video', { description: 'Desc <b>x</b>' });
ok('cards: program video / photo / text, fallbacks, cached file_id, AI cover, stock line, sold-out, hidden, long texts');

// ---------- 4. AI purchase with balance -> protected delivery ----------
await db.creditBalance(1001, 100000, 'admin', 't'); await db.creditStars(1001, 1000, 'admin', 't');
clear();
await cbq(alice, 'p:ai-acc:cs', { message_id: 90, chat: { id: 1001 }, text: 'list' });
const aiCard = log.find((l) => l.method === 'sendPhoto');
const ab = kb(aiCard).map((x) => x.callback_data);
for (const c of ['bs:ai-acc', 'bw:ai-acc', 'bb:ai-acc']) assert.ok(ab.includes(c), c);
clear();
await cbq(alice, 'bb:ai-acc', { message_id: 91, chat: { id: 1001 }, photo: [{}] });
let dm = log.find((l) => l.method === 'sendMessage' && l.params.chat_id === 1001 && /Login/.test(l.params.text));
assert.ok(dm, 'delivery message'); assert.equal(dm.params.protect_content, true, 'protect_content');
assert.match(dm.params.text, /<code>user1@x\.test<\/code>/); assert.match(dm.params.text, /<code>p&lt;1&gt;&amp;"q<\/code>/, 'credentials escaped'); assert.match(dm.params.text, /Kiring: &lt;site&gt; &amp; foydalaning/);
assert.equal(core.product('ai-acc').stock.available, 6);
const o1 = (await db.userPaid(1001)).find((o) => o.product_id === 'ai-acc');
assert.equal(o1.repeatable, true); assert.equal(o1.delivered, true);
assert.ok(sent(9001, /Yangi sotuv \(balans\)/) && !texts(9001).some((t) => /user1@x|p&lt;1|pass/.test(t)), 'admin told, no credentials');
assert.ok(answers().some((a) => /Balansdan to'landi/.test(a.text)));
// card again: pay buttons stay + "Ma'lumotlarim"
clear(); await cbq(alice, 'p:ai-acc', { message_id: 92, chat: { id: 1001 }, text: 'list' });
const again = kb(log.find((l) => l.method === 'sendPhoto')).map((x) => x.callback_data);
assert.ok(again.includes('bs:ai-acc') && again.includes('bb:ai-acc') && again.includes(`dl:${o1.id}`));
assert.match(log.find((l) => l.method === 'sendPhoto').params.caption, /Xaridlaringiz: <b>1<\/b>/);
// "Ma'lumotlarim" re-sends the SAME item, protected
clear(); await cbq(alice, `dl:${o1.id}`, { message_id: 93, chat: { id: 1001 }, photo: [{}] });
dm = log.find((l) => l.method === 'sendMessage' && /Login/.test(l.params.text || ''));
assert.match(dm.params.text, /user1@x\.test/); assert.equal(dm.params.protect_content, true);
ok('AI balance purchase: protected delivery, escaped credentials, no credentials to admin, pay buttons stay, same item re-sent');

// ---------- 5. buy the same AI product twice, Xaridlarim, re-delivery ----------
// a second tap right after the first purchase is a double tap: refused politely, nothing debited, no new item
{
  const bal = (await db.getUser(1001)).balance_uzs, paid0 = (await db.userPaid(1001)).filter((o) => o.product_id === 'ai-acc').length;
  clear(); await cbq(alice, 'bb:ai-acc', { message_id: 93, chat: { id: 1001 }, photo: [{}] });
  assert.ok(answers().some((a) => /hozirgina/.test(a.text || '')), 'double tap: told it was just bought');
  assert.equal((await db.getUser(1001)).balance_uzs, bal); assert.equal((await db.userPaid(1001)).filter((o) => o.product_id === 'ai-acc').length, paid0);
  assert.ok(!log.some((l) => l.method === 'sendMessage' && /Login/.test(l.params.text || '')), 'no second item sent');
}
await conn.query("UPDATE orders SET paid_at = paid_at - interval '1 minute' WHERE user_id = 1001 AND status = 'paid'");   // a real repeat purchase comes later
clear();
await cbq(alice, 'bb:ai-acc', { message_id: 94, chat: { id: 1001 }, photo: [{}] });
assert.ok(!answers().some((a) => /allaqachon/.test(a.text || '')), 'repeat purchase is not "owned"');
dm = log.find((l) => l.method === 'sendMessage' && /Login/.test(l.params.text || ''));
assert.match(dm.params.text, /user2@x\.test/, 'a second, different item');
await cbq(alice, 'bw:ai-acc', { message_id: 95, chat: { id: 1001 }, photo: [{}] });
const paidAi = (await db.userPaid(1001)).filter((o) => o.product_id === 'ai-acc');
assert.equal(paidAi.length, 3);
clear(); await cbq(alice, 'my', { message_id: 100, chat: { id: 1001 }, text: 'menu' });
const pl = log.find((l) => l.method === 'editMessageText');
const pbtn = kb(pl).filter((x) => /^dm:/.test(x.callback_data));
assert.equal(pbtn.length, 3); assert.ok(pbtn.every((x) => /🤖 ChatGPT <Plus> · \d\d\.\d\d \d\d:\d\d$/.test(x.text)), JSON.stringify(pbtn.map((x) => x.text)));
assert.match(pl.params.text, /3 ta/);
// re-deliver the middle purchase: the item bound to THAT order, the list message is replaced
const mid = paidAi.find((o) => /user2/.test(JSON.stringify(o)) ) || null; void mid;
const items = {};
for (const o of paidAi) { clear(); await cbq(alice, `dm:${o.id}`, { message_id: 101, chat: { id: 1001 }, text: 'list' }); const d = log.find((l) => l.method === 'sendMessage' && /Login/.test(l.params.text || '')); items[o.id] = /user\d@x\.test/.exec(d.params.text)[0]; assert.equal(d.params.protect_content, true); assert.ok(log.some((l) => l.method === 'deleteMessage' && l.params.message_id === 101), 'list replaced by the item'); }
assert.equal(new Set(Object.values(items)).size, 3, 'three distinct items');
clear(); await cbq(alice, `dm:${o1.id}`, { message_id: 102, chat: { id: 1001 }, text: 'list' });
assert.match(log.find((l) => l.method === 'sendMessage' && /Login/.test(l.params.text || '')).params.text, new RegExp(items[o1.id].replace('.', '\\.')), 'same item on every re-delivery');
// buttons of the credentials message must not overwrite it
clear(); await cbq(alice, 'mb', { message_id: 103, chat: { id: 1001 }, text: 'Login: ...', has_protected_content: true });
assert.ok(!log.some((l) => l.method === 'deleteMessage' || l.method === 'editMessageText'), 'credentials message untouched by "back"');
assert.ok(sent(1001, /Xaridlaringiz/), 'list arrives as a new message');
clear(); await cbq(alice, 'my', { message_id: 104, chat: { id: 1001 }, text: 'Login: ...', has_protected_content: true });
assert.ok(!log.some((l) => l.method === 'editMessageText') && sent(1001, /Xaridlaringiz/));
clear(); await cbq(alice, 'pg:0:dm:' + o1.id, { message_id: 105, chat: { id: 1001 }, text: 'Login: ...', has_protected_content: true });
assert.ok(!log.some((l) => l.method === 'editMessageText' || l.method === 'deleteMessage') && sent(1001, /katalogi/));
clear(); await cbq(alice, 'cs', { message_id: 106, chat: { id: 1001 }, text: 'Login: ...', has_protected_content: true });
assert.ok(!log.some((l) => l.method === 'editMessageText' || l.method === 'deleteMessage') && sent(1001, /Bo'limni tanlang/));
ok('same AI product twice (balance + wallet), Xaridlarim per order with date, dm: re-delivery = same item, credentials message never overwritten');

// ---------- 6. paging of Xaridlarim ----------
{
  // 24 purchases of one repeatable AI product (own item each); a shared payload would be one-per-customer
  await db.createProduct({ ...base, id: 'ai-many', name: 'Many Keys', section: 'ai', delivery: 'text', stock_mode: 'unique', tagline: '', description: 'd', sort_order: 330 });
  await db.addStock('ai-many', Array.from({ length: 24 }, (_, i) => ({ text: 'MANY-' + i })));
  for (let i = 0; i < 24; i++) { const oid = await db.createOrder(1001, 'ai-many', 'grant', 0, 'XTR', 'pending'); await core.completeOrder(oid, null); }
  await db.updateProduct('ai-many', { active: false });
  clear(); await cbq(alice, 'my', { message_id: 110, chat: { id: 1001 }, text: 'menu' });
  let e = log.find((l) => l.method === 'editMessageText'); let bb = kb(e);
  assert.equal(bb.filter((x) => /^dm:/.test(x.callback_data)).length, 20); assert.ok(bb.some((x) => x.callback_data === 'mp:1'));
  assert.match(e.params.text, /1\/2/);
  clear(); await cbq(alice, 'mp:1', { message_id: 111, chat: { id: 1001 }, text: 'menu' });
  e = log.find((l) => l.method === 'editMessageText'); bb = kb(e);
  assert.ok(bb.filter((x) => /^dm:/.test(x.callback_data)).length > 0 && bb.some((x) => x.callback_data === 'my'), 'previous page of page 1 = "my"');
  clear(); await cbq(alice, 'my:pf', { message_id: 112, chat: { id: 1001 }, text: 'menu' });
  assert.ok(kb(log.find((l) => l.method === 'editMessageText')).some((x) => x.callback_data === 'mp:1:pf'));
  ok('Xaridlarim is paged (20 per page)');
}

// ---------- 7. shared link delivery ----------
clear();
await db.creditBalance(2002, 50000, 'admin', 't');
await cbq(bob, 'bb:ai-link', { message_id: 120, chat: { id: 2002 }, text: 'x' });
dm = log.find((l) => l.method === 'sendMessage' && l.params.chat_id === 2002 && /Havola/.test(l.params.text || ''));
assert.match(dm.params.text, /<code>https:\/\/join\.example\.test\/x\?t=1&amp;u=2<\/code>/); assert.equal(dm.params.protect_content, true);
clear(); await db.creditBalance(3003, 50000, 'admin', 't');
await cbq(carl, 'bb:ai-link', { message_id: 121, chat: { id: 3003 }, text: 'x' });
assert.match(log.find((l) => l.method === 'sendMessage' && l.params.chat_id === 3003 && /Havola/.test(l.params.text || '')).params.text, /join\.example\.test/);
assert.equal(core.product('ai-link').soldOut, false, 'shared never sells out');
// shared program: text key
clear(); await db.creditBalance(2002, 50000, 'admin', 't');
await cbq(bob, 'bb:prog-text', { message_id: 122, chat: { id: 2002 }, text: 'x' });
assert.match(log.find((l) => l.method === 'sendMessage' && l.params.chat_id === 2002 && /KEY-123/.test(l.params.text || '')).params.text, /<code>KEY-123-&lt;X&gt;<\/code>/);
// one-time program: second purchase = owned, card shows "Ma'lumotlarim", no pay buttons
clear(); await cbq(bob, 'bb:prog-text', { message_id: 123, chat: { id: 2002 }, text: 'x' });
assert.ok(answers().some((a) => /allaqachon/.test(a.text)), 'one-time product: already owned');
clear(); await cbq(bob, 'p:prog-text', { message_id: 124, chat: { id: 2002 }, text: 'x' });
const owned = log.find((l) => l.method === 'sendMessage' && l.params.chat_id === 2002);
assert.match(owned.params.text, /Siz sotib olgansiz/); assert.ok(kb(owned).some((x) => /^dl:/.test(x.callback_data) && /Ma'lumotlarim/.test(x.text)) && !kb(owned).some((x) => /^b[swbc]:/.test(x.callback_data)));
// program file delivery (grant): document + instructions message
clear();
await msg(admin, '/grant 2002 prog-video');
assert.ok(log.some((l) => l.method === 'sendDocument' && l.params.chat_id === 2002), 'file delivered');
assert.ok(sent(2002, /Run the exe &amp; enjoy &lt;fast&gt;/), 'instructions sent');
assert.ok(sent(9001, /yuborildi/));
ok('shared link / text delivery, one-time program owned state, program file delivery');

// ---------- 8. sold out: card, alert, every purchase path ----------
clear();
for (const d of ['bs:ai-empty', 'bw:ai-empty', 'bb:ai-empty', 'bc:ai-empty']) {
  if (d === 'bc:ai-empty') await db.setSetting('card_text', 'Karta: 8600');
  await db.creditBalance(4004, 100000, 'admin', 't'); await db.creditStars(4004, 500, 'admin', 't');
  clear(); await cbq(dina, d, { message_id: 130, chat: { id: 4004 }, photo: [{}] });
  const a = answers().at(-1);
  assert.ok(a && a.show_alert === true && /Tugagan/.test(a.text), `${d} -> alert`);
  assert.ok(!log.some((l) => l.method === 'sendInvoice') && !sent(4004, /Karta orqali/), `${d}: nothing created`);
}
assert.equal((await conn.query(`SELECT count(*)::int AS c FROM orders WHERE user_id = 4004 AND product_id = 'ai-empty'`))[0].c, 0, 'no orders for the sold-out product');
// race: card says available but the last item goes first (stale card): SOLD_OUT from core -> alert
{
  clear(); await cbq(eli, 'p:ai-one', { message_id: 131, chat: { id: 5005 }, text: 'x' });   // the card shows the last item as available
  await db.creditBalance(4004, 50000, 'admin', 't');
  await cbq(dina, 'bb:ai-one', { message_id: 132, chat: { id: 4004 }, photo: [{}] });
  assert.ok(sent(4004, /ONE-CODE-1/), 'dina took the last item');
  const stale = core.product('ai-one'); assert.equal(stale.soldOut, true);
  clear(); await cbq(eli, 'bs:ai-one', { message_id: 133, chat: { id: 5005 }, photo: [{}] });
  assert.ok(answers().some((a) => /Tugagan/.test(a.text) && a.show_alert) && !log.some((l) => l.method === 'sendInvoice'));
  // the SOLD_OUT thrown by core (stale cache) is caught as well
  const real = core.product; let first = true;
  core.product = (id) => { const p = real(id); if (id === 'ai-one' && first) { first = false; return { ...p, soldOut: false, purchasable: true }; } return p; };
  clear(); await cbq(eli, 'bs:ai-one', { message_id: 134, chat: { id: 5005 }, photo: [{}] });
  core.product = real;
  assert.ok(answers().some((a) => /Tugagan/.test(a.text) && a.show_alert), 'SOLD_OUT from core -> alert');
  assert.equal(errors.filter((e) => /\[update\]/.test(e)).length, 0, 'no unhandled error');
}
ok('sold-out card without pay buttons + alert on bs / bw / bb / bc, SOLD_OUT from core handled');

// ---------- 9. Stars: reservation, pre-checkout, successful_payment, NO_STOCK ----------
{
  await db.addStock('ai-one', [{ text: 'ONE-CODE-2' }]);
  clear(); await cbq(eli, 'bs:ai-one', { message_id: 140, chat: { id: 5005 }, photo: [{}] });
  const inv = log.find((l) => l.method === 'sendInvoice');
  assert.ok(inv && inv.params.prices[0].amount === 30 && !/ v/.test(inv.params.prices[0].label), 'invoice for the AI product');
  const oid = Number(/^o:(\d+)$/.exec(inv.params.payload)[1]);
  assert.equal(await db.holdsStock(oid), true, 'the stock item is reserved by the order');
  assert.equal(core.product('ai-one').soldOut, true, 'reserved item no longer offered to others');
  // the holder of the last item may pay (canPay), a stranger pays for nothing
  let pc = await pre(eli, oid, 30); assert.equal(pc.ok, true, 'pre-checkout of the reservation holder');
  // successful payment -> delivery + admin alert, the SAME item
  clear(); await pay(eli, oid, 'chg_eli');
  assert.ok(sent(5005, /ONE-CODE-2/), 'delivered after payment'); assert.equal(lastOf('sendMessage', 5005).params.protect_content, true);
  assert.ok(sent(9001, /Yangi sotuv/) && sent(9001, /Zaxira tugadi/), 'sale + sold-out alerts');
  assert.ok(!texts(9001).some((t) => /ONE-CODE/.test(t)), 'no credentials in admin messages');
  // buying again by Stars (repeatable) creates a fresh order / reservation attempt -> sold out now
  clear(); await cbq(eli, 'bs:ai-one', { message_id: 141, chat: { id: 5005 }, photo: [{}] });
  assert.ok(answers().some((a) => /Tugagan/.test(a.text)));
  // NO_STOCK after payment: reservation lost while the invoice was open, the item went to somebody else
  await db.addStock('ai-one', [{ text: 'ONE-CODE-3' }]);
  clear(); await cbq(carl, 'bs:ai-one', { message_id: 142, chat: { id: 3003 }, photo: [{}] });
  const oid2 = Number(/^o:(\d+)$/.exec(log.find((l) => l.method === 'sendInvoice').params.payload)[1]);
  await db.releaseStock(oid2);   // e.g. expired hold
  await db.creditBalance(4004, 50000, 'admin', 't');
  await conn.query("UPDATE orders SET paid_at = paid_at - interval '1 minute' WHERE user_id = 4004 AND status = 'paid'");   // a later purchase, not the same tap
  await cbq(dina, 'bb:ai-one', { message_id: 143, chat: { id: 4004 }, photo: [{}] });
  assert.ok(sent(4004, /ONE-CODE-3/));
  pc = await pre(carl, oid2, 30);   // pre-checkout would have caught it... unless the item got free again; here none left
  assert.equal(pc.ok, false); assert.match(pc.error_message, /tugab qoldi/);
  clear(); await pay(carl, oid2, 'chg_carl');   // Telegram took the Stars anyway
  assert.ok(log.some((l) => l.method === 'refundStarPayment' && l.params.telegram_payment_charge_id === 'chg_carl'), 'auto refund');
  assert.ok(sent(3003, /tugab qoldi/) && sent(9001, /Zaxira tugagan/), 'buyer + admin told');
  assert.equal((await db.getOrder(oid2)).status, 'refunded');
  assert.ok(!sent(9001, /Yangi sotuv/), 'no sale announced');
  assert.equal(errors.filter((e) => /\[update\]/.test(e)).length, 0, 'NO_STOCK is handled, not thrown into the update loop: ' + errors.join(' | '));
  // refund fails -> order parked, buyer told to wait
  await db.addStock('ai-one', [{ text: 'ONE-CODE-4' }]);
  clear(); await cbq(carl, 'bs:ai-one', { message_id: 144, chat: { id: 3003 }, photo: [{}] });
  const oid3 = Number(/^o:(\d+)$/.exec(log.find((l) => l.method === 'sendInvoice').params.payload)[1]);
  await db.releaseStock(oid3); await db.creditBalance(4004, 50000, 'admin', 't'); await conn.query("UPDATE orders SET paid_at = paid_at - interval '1 minute' WHERE user_id = 4004 AND status = 'paid'"); await cbq(dina, 'bb:ai-one', { message_id: 145, chat: { id: 4004 }, photo: [{}] });
  refundOk = false; clear(); await pay(carl, oid3, 'chg_carl2'); refundOk = true;
  assert.equal((await db.getOrder(oid3)).status, 'review'); assert.ok(sent(3003, /Admin siz bilan/) && sent(9001, /Stars qaytarilmadi/));
  ok('Stars flow: reservation, pre-checkout via canPay, delivery, NO_STOCK -> refund / parked, handled quietly');
}

// ---------- 10. card flow: admin approval NO_STOCK ----------
{
  await db.addStock('ai-two', [{ text: 'TWO-CODE-2' }]);   // ai-two still holds TWO-CODE-1 -> 2 items; sell both away below
  const bobCard = U(6006, 'Cardholder'); await db.creditBalance(4004, 100000, 'admin', 't');
  clear(); await cbq(bobCard, 'bc:ai-two', { message_id: 150, chat: { id: 6006 }, photo: [{}] });
  const ci = log.find((l) => l.method === 'sendMessage' && /Karta orqali/.test(l.params.text || ''));
  assert.ok(ci && !/<i>v/.test(ci.params.text), 'card text without a version for AI'); assert.match(ci.params.text, /avtomatik keladi/);
  const order = await db.latestAwaiting(6006); assert.equal(await db.holdsStock(order.id), true);
  clear(); await msg(bobCard, '', { photo: [{ file_id: 'rcpt' }] });
  const rv = log.find((l) => l.method === 'sendPhoto' && l.params.chat_id === 9001);
  const apCb = kb(rv).find((x) => /^ap:/.test(x.callback_data)).callback_data;
  // somebody else takes everything meanwhile
  await db.releaseStock(order.id);
  await cbq(dina, 'bb:ai-two', { message_id: 151, chat: { id: 4004 }, photo: [{}] }); await conn.query("UPDATE orders SET paid_at = paid_at - interval '1 minute' WHERE user_id = 4004 AND status = 'paid'"); await cbq(dina, 'bb:ai-two', { message_id: 152, chat: { id: 4004 }, photo: [{}] });
  assert.equal(core.product('ai-two').stock.available, 0);
  clear(); await cbq(admin, apCb, { message_id: 153, chat: { id: 9001 }, caption: 'c', photo: [{}] });
  const al = answers().at(-1); assert.equal(al.show_alert, true); assert.match(al.text, /Zaxira tugagan/);
  assert.equal((await db.getOrder(order.id)).status, 'review', 'order stays in review for a retry');
  assert.ok(!log.some((l) => l.method === 'editMessageCaption'), 'approval buttons kept');
  assert.equal(errors.filter((e) => /\[update\]/.test(e)).length, 0);
  // restock, approve again -> delivered
  await db.addStock('ai-two', [{ text: 'TWO-CODE-9' }]);
  clear(); await cbq(admin, apCb, { message_id: 153, chat: { id: 9001 }, caption: 'c', photo: [{}] });
  assert.ok(sent(6006, /TWO-CODE-9/), 'approved after restock'); assert.equal((await db.getOrder(order.id)).status, 'paid');
  // admin /grant of an AI product: repeatable, and NO_STOCK message
  clear(); await msg(admin, '/grant 6006 ai-one');
  assert.ok(sent(9001, /Zaxira tugagan/), '/grant NO_STOCK'); assert.ok(!errors.some((e) => /\[update\]/.test(e)));
  await db.addStock('ai-one', [{ text: 'ONE-CODE-5' }]);
  clear(); await msg(admin, '/grant 6006 ai-one'); assert.ok(sent(6006, /ONE-CODE-5/) && sent(9001, /yuborildi/));
  await db.addStock('ai-one', [{ text: 'ONE-CODE-6' }]);
  clear(); await msg(admin, '/grant 6006 ai-one'); assert.ok(sent(6006, /ONE-CODE-6/), 'grant twice (repeatable)');
  clear(); await msg(admin, '/grant 6006 prog-text'); await msg(admin, '/grant 6006 prog-text'); assert.ok(sent(9001, /allaqachon bor/), 'one-time product cannot be granted twice');
  // /stock + /products
  clear(); await msg(admin, '/stock'); assert.ok(sent(9001, /ai-acc/) && !sent(9001, /ONE-CODE|pass/));
  clear(); await msg(admin, '/stock ai-acc'); assert.ok(sent(9001, /Mavjud: <b>\d+<\/b>/));
  clear(); await msg(admin, '/stock ai-link'); assert.ok(sent(9001, /Hammaga bir xil/));
  clear(); await msg(admin, '/products'); assert.ok(sent(9001, /🤖 <code>ai-acc<\/code>/) && sent(9001, /zaxira: /));
  clear(); await msg(admin, '/stock nope'); assert.ok(sent(9001, /Format: \/stock/));
  ok('card flow: admin approve -> NO_STOCK alert + stays in review, restock + approve, /grant (NO_STOCK, repeatable), /stock, /products');
}

// ---------- 11. old callback data + deep links ----------
{
  clear(); await cbq(bob, 'pg:0', { message_id: 160, chat: { id: 2002 }, text: 'old catalog message' });
  let e = log.find((l) => l.method === 'editMessageText'); let bb = kb(e);
  assert.match(e.params.text, /katalogi/); assert.equal(bb.filter((x) => /^p:/.test(x.callback_data)).length, 8); assert.ok(bb.some((x) => x.callback_data === 'home'), 'old pg:0 back -> home');
  assert.ok(bb.every((x) => !/prog-|ai-/.test(x.callback_data)), 'pg lists plugins only');
  clear(); await cbq(bob, 'pg:1', { message_id: 161, chat: { id: 2002 }, text: 'old' }); assert.ok(log.some((l) => l.method === 'editMessageText' && /katalogi/.test(l.params.text)));
  clear(); await cbq(bob, 'p:stickman-studio', { message_id: 162, chat: { id: 2002 }, text: 'old' });
  const pc = log.find((l) => l.method === 'sendVideo'); assert.ok(pc && /🎬/.test(pc.params.caption) && kb(pc).some((x) => x.callback_data === 'pg:0'));
  const mine = (await db.userPaid(2002))[0];
  clear(); await cbq(bob, `dm:${mine.id}`, { message_id: 163, chat: { id: 2002 }, text: 'old list' });
  assert.ok(log.some((l) => /^(editMessageMedia|sendMessage|sendDocument)$/.test(l.method)), 'dm: still delivers');
  clear(); await cbq(bob, 'pg:0:dm:' + mine.id, { message_id: 164, chat: { id: 2002 }, document: { file_id: 'f' } });
  assert.ok(kb(lastOf('sendMessage', 2002)).some((x) => x.callback_data === `dm:${mine.id}`));
  clear(); await cbq(bob, 'na:whatever'); assert.ok(answers().some((a) => a.show_alert));
  // deep links for every section, sold-out and unknown
  clear(); await msg(bob, '/start p_ai-acc'); assert.ok(log.some((l) => l.method === 'sendPhoto' && /ChatGPT/.test(l.params.caption)));
  clear(); await msg(bob, '/start p_prog-photo'); assert.ok(log.some((l) => l.method === 'sendPhoto'));
  clear(); await msg(bob, '/start p_ai-empty'); assert.ok(sent(2002, /Tugagan/) && !sent(2002, /Salom/));
  clear(); await msg(bob, '/start p_stickman-studio'); assert.ok(log.some((l) => l.method === 'sendVideo'));
  clear(); await msg(bob, '/start p_ai-off'); assert.ok(sent(2002, /Salom/), 'hidden product -> home');
  clear(); await msg(bob, '/start p_nope'); assert.ok(sent(2002, /Salom/));
  // a language-less first visit with a deep link continues to the card after the pick
  const fresh = U(8008, 'Fay'); clear();
  await bot.handle({ update_id: ++uid, message: { message_id: uid, chat: { id: 8008, type: 'private' }, from: fresh, text: '/start p_ai-acc' } });
  clear(); await bot.handle({ update_id: ++uid, callback_query: { id: 'x' + uid, from: fresh, data: 'ls:ru', message: { message_id: 9, chat: { id: 8008 }, text: 'x' } } });
  assert.ok(log.some((l) => l.method === 'sendPhoto' && /Аккаунт/.test(l.params.caption)), 'deep link continues in Russian');
  ok('old callbacks (pg:0, pg:1, p:, dm:, na:, pg:0:dm:) and deep links p_<id> in every section');
}

// ---------- 12. languages ----------
{
  for (const [lang, who, exp] of [['en', U(8101, 'Len'), { ch: /Choose a section/, sec: /AI subscriptions/, sold: /Sold out/ }], ['ru', U(8102, 'Lru'), { ch: /Выберите раздел/, sec: /ИИ-подписки/, sold: /Закончилось/ }]]) {
    await prep(who, lang);
    clear(); await msg(who, '/catalog');
    assert.match(lastOf('sendMessage', who.id).params.text, exp.ch);
    assert.ok(kb(lastOf('sendMessage', who.id)).some((x) => exp.sec.test(x.text)));
    clear(); await cbq(who, 'sl:ai:0:cs'); const l = log.find((x) => x.method === 'editMessageText');
    assert.ok(kb(l).some((x) => exp.sold.test(x.text) && x.style === 'danger'));
    clear(); await cbq(who, 'p:ai-empty:cs', { message_id: 170, chat: { id: who.id }, text: 'x' });
    assert.match(lastOf('sendMessage', who.id).params.text, exp.sold);
    clear(); await cbq(who, 'p:ai-acc:cs', { message_id: 171, chat: { id: who.id }, text: 'x' });
    const c = lastOf('sendPhoto', who.id); assert.ok(c && /⏳ 1 oy/.test(c.params.caption));
    await db.creditBalance(who.id, 100000, 'admin', 't');
    clear(); await cbq(who, 'bb:ai-acc', { message_id: 172, chat: { id: who.id }, photo: [{}] });
    const d = lastOf('sendMessage', who.id);
    assert.ok(lang === 'en' ? /Payment received/.test(d.params.text) : /Оплата получена/.test(d.params.text)); assert.equal(d.params.protect_content, true);
    clear(); await cbq(who, 'bs:ai-empty', { message_id: 173, chat: { id: who.id }, photo: [{}] });
    assert.ok(answers().some((a) => exp.sold.test(a.text)));
    clear(); await cbq(who, 'my', { message_id: 174, chat: { id: who.id }, text: 'x' });
    assert.ok(log.some((x) => x.method === 'editMessageText' && (lang === 'en' ? /Your purchases/ : /Ваши покупки/).test(x.params.text)));
    await db.setSetting('card_text', 'Karta: 8600');
    clear(); await cbq(who, 'bc:ai-link', { message_id: 175, chat: { id: who.id }, photo: [{}] });
    assert.ok(sent(who.id, lang === 'en' ? /Card payment/ : /Оплата картой/) && !sent(who.id, /<i>v/));
  }
  ok('en / ru: chooser, list, cards, delivery, sold-out, purchases, card text');
}

// ---------- 12b. review fixes: own holds, double taps, resent receipts, delivery buttons, profile ----------
{
  await db.setSetting('card_text', 'Karta: 8600');
  const zoe = U(6101, 'Zoe'), yan = U(6102, 'Yan'), xia = U(6103, 'Xia'), wes = U(6104, 'Wes'), rita = U(6105, 'Rita'), sam = U(6106, 'Sam'), tim = U(6107, 'Tim'), uma = U(6108, 'Uma');
  for (const u of [zoe, yan, xia, wes, rita, sam, tim, uma]) await prep(u);
  const aiBase = { ...base, section: 'ai', delivery: 'text', tagline: 't', description: 'd', price_stars: 30, price_uzs: 6000 };
  const adminMsg = { message_id: 9, chat: { id: 9001 }, caption: 'c', photo: [{}] };
  const countOf = async (sql, ...p) => Number((await conn.query(sql, p))[0].n);

  // (a) the customer who holds the last item: Stars invoice again, card instead, balance instead - never "sold out" to themselves
  await db.createProduct({ ...aiBase, id: 'ai-last', name: 'Last One', stock_mode: 'unique', sort_order: 310 });
  await db.addStock('ai-last', [{ text: 'LAST-1' }]);
  clear(); await cbq(zoe, 'bs:ai-last');
  assert.ok(log.some((l) => l.method === 'sendInvoice'));
  assert.equal(core.product('ai-last').soldOut, true, 'her pending order holds the only item');
  clear(); await cbq(zoe, 'bs:ai-last');
  assert.ok(log.some((l) => l.method === 'sendInvoice') && !answers().some((a) => a.show_alert), 'second Stars tap reopens the invoice');
  assert.equal(await countOf("SELECT count(*) AS n FROM orders WHERE user_id = 6101 AND product_id = 'ai-last' AND status = 'pending'"), 1, 'still one order');
  clear(); await cbq(zoe, 'bc:ai-last');
  assert.ok(sent(zoe.id, /Karta orqali to'lov/) && !answers().some((a) => a.show_alert), 'switching Stars -> card gives the card instructions');
  // one unpaid hold per customer: the item moved to the card order (the Stars order stays open without a hold; pre-checkout takes an item again)
  assert.equal(await countOf("SELECT count(*) AS n FROM product_stock s JOIN orders o ON o.id = s.order_id WHERE o.user_id = 6101 AND s.status = 'reserved' AND o.method = 'card'"), 1, 'the item is held by the card order');
  assert.equal(await countOf("SELECT count(*) AS n FROM product_stock s JOIN orders o ON o.id = s.order_id WHERE o.user_id = 6101 AND s.status = 'reserved' AND o.method = 'stars'"), 0, 'the Stars order no longer holds it');
  clear(); await cbq(zoe, 'bc:ai-last');
  assert.ok(sent(zoe.id, /Karta orqali to'lov/), 'card instructions can be fetched again');
  clear(); await cbq(zoe, 'p:ai-last:cs', { message_id: 180, chat: { id: zoe.id }, text: 'x' });
  const holderCard = lastOf('sendMessage', zoe.id);
  assert.ok(kb(holderCard).some((b) => b.callback_data === 'bs:ai-last') && kb(holderCard).some((b) => b.callback_data === 'bc:ai-last'), 'the holder keeps the pay buttons');
  assert.match(holderCard.params.text, /Sizga band qilingan/); assert.doesNotMatch(holderCard.params.text, /Tugagan/);
  clear(); await cbq(yan, 'p:ai-last:cs', { message_id: 181, chat: { id: yan.id }, text: 'x' });
  const otherCard = lastOf('sendMessage', yan.id);
  assert.ok(!kb(otherCard).some((b) => /^b[sbwc]:/.test(b.callback_data)) && /Tugagan/.test(otherCard.params.text), 'everybody else sees sold out');
  clear(); await cbq(yan, 'bs:ai-last'); await cbq(yan, 'bc:ai-last');
  assert.equal(answers().filter((a) => a.show_alert && /Tugagan/.test(a.text)).length, 2, 'others are refused');
  assert.equal(await countOf("SELECT count(*) AS n FROM orders WHERE user_id = 6102"), 0, 'a refused attempt leaves no order behind');
  await db.creditBalance(zoe.id, 100000, 'admin', 't');
  clear(); await cbq(zoe, 'bb:ai-last');
  const dz = lastOf('sendMessage', zoe.id);
  assert.ok(/LAST-1/.test(dz.params.text) && dz.params.protect_content === true, 'balance payment uses her own held item');
  assert.equal(await countOf("SELECT count(*) AS n FROM orders WHERE user_id = 6101 AND product_id = 'ai-last' AND status = 'awaiting_receipt'"), 0);
  assert.equal(core.product('ai-last').stock.sold, 1);
  // BOT-2: the Katalog button of the delivery opens the section chooser (and the about button too)
  assert.ok(kb(dz).some((b) => /^cs:dm:\d+$/.test(b.callback_data)), 'delivery -> chooser');
  assert.ok(kb({ params: { reply_markup: { inline_keyboard: (await (async () => { clear(); await cbq(zoe, 'about', { message_id: 182, chat: { id: zoe.id }, text: 'x' }); return log.find((l) => l.method === 'editMessageText').params.reply_markup.inline_keyboard; })()) } } }).some((b) => b.callback_data === 'cs:about'), 'about -> chooser');
  clear(); await cbq(zoe, 'cs:about', { message_id: 182, chat: { id: zoe.id }, text: 'x' });
  assert.ok(kb(log.find((l) => l.method === 'editMessageText')).some((b) => b.callback_data === 'about' && /Orqaga/.test(b.text)), 'chooser opened from about returns to about');

  // (b) double taps: one order, one held item
  await db.createProduct({ ...aiBase, id: 'ai-dbl', name: 'Double', stock_mode: 'unique', sort_order: 311 });
  await db.addStock('ai-dbl', Array.from({ length: 4 }, (_, i) => ({ text: 'D-' + i })));
  clear(); await Promise.all([cbq(xia, 'bs:ai-dbl'), cbq(xia, 'bs:ai-dbl')]);
  assert.equal(await countOf("SELECT count(*) AS n FROM orders WHERE user_id = 6103 AND product_id = 'ai-dbl' AND status = 'pending'"), 1, 'double Stars tap = one pending order');
  assert.equal(core.product('ai-dbl').stock.reserved, 1);
  clear(); await Promise.all([cbq(xia, 'bc:ai-dbl'), cbq(xia, 'bc:ai-dbl')]);
  assert.equal(await countOf("SELECT count(*) AS n FROM orders WHERE user_id = 6103 AND product_id = 'ai-dbl' AND status = 'awaiting_receipt'"), 1, 'double card tap = one card order');
  assert.equal(core.product('ai-dbl').stock.reserved, 1, 'a customer holds ONE unpaid item at a time: the card order took over the one the Stars invoice held');

  // (c) card for P, card for Q, back to P (P has one item, held by the customer's own older order)
  await db.createProduct({ ...aiBase, id: 'ai-p', name: 'P', stock_mode: 'unique', sort_order: 312 });
  await db.createProduct({ ...aiBase, id: 'ai-q', name: 'Q', stock_mode: 'unique', sort_order: 313 });
  await db.addStock('ai-p', [{ text: 'P-1' }]); await db.addStock('ai-q', [{ text: 'Q-1' }, { text: 'Q-2' }]);
  await cbq(wes, 'bc:ai-p'); await cbq(wes, 'bc:ai-q');
  clear(); await cbq(wes, 'bc:ai-p');
  assert.ok(sent(wes.id, /Karta orqali to'lov/) && !answers().some((a) => a.show_alert), 'back to P after Q: instructions, not sold out');
  assert.equal(await countOf("SELECT count(*) AS n FROM orders WHERE user_id = 6104 AND product_id = 'ai-p' AND status = 'awaiting_receipt'"), 1, 'one live order for P');
  assert.equal(core.product('ai-p').stock.reserved, 1);

  // (d) rejected receipt re-sent after the item went to somebody else
  await db.createProduct({ ...aiBase, id: 'ai-rcpt', name: 'Receipt <One>', stock_mode: 'unique', sort_order: 314 });
  await db.addStock('ai-rcpt', [{ text: 'RC-1' }]);
  await cbq(rita, 'bc:ai-rcpt');
  const ro = await db.latestAwaiting(rita.id);
  await msg(rita, '', { photo: [{ file_id: 'rcpt1' }], caption: '' });
  assert.equal((await db.getOrder(ro.id)).status, 'review');
  clear(); await cbq(admin, 'rj:' + ro.id, adminMsg);
  assert.equal(core.product('ai-rcpt').stock.available, 1, 'rejecting frees the item');
  await db.creditBalance(sam.id, 100000, 'admin', 't');
  clear(); await cbq(sam, 'bb:ai-rcpt');
  assert.match(lastOf('sendMessage', sam.id).params.text, /RC-1/);
  clear(); await msg(rita, '', { photo: [{ file_id: 'rcpt2' }], caption: '' });
  assert.ok(sent(rita.id, /hozirgina tugab qoldi/) && !sent(rita.id, /Admin tekshirib tasdiqlaydi/), 'the buyer is told at once that it sold out');
  assert.equal((await db.getOrder(ro.id)).status, 'review', 'the receipt still reaches the admin queue');
  const adminCap = lastOf('sendPhoto', 9001);
  assert.ok(adminCap && /Zaxira tugagan/.test(adminCap.params.caption) && kb(adminCap).some((b) => b.callback_data === 'ap:' + ro.id), 'admin sees the receipt with a sold-out warning');
  clear(); await cbq(admin, 'ap:' + ro.id, adminMsg);
  assert.ok(answers().some((a) => a.show_alert && /Zaxira tugagan/.test(a.text)));
  assert.ok(sent(rita.id, /mahsulot tugagan/), 'the buyer is told (nostock_wait)');
  assert.ok(sent(9001, /Zaxira tugagan - to'langan buyurtma/), 'a persistent admin message, not only an alert');
  assert.equal((await db.getOrder(ro.id)).status, 'review');
  clear(); await cbq(admin, 'ap:' + ro.id, adminMsg);
  assert.ok(!sent(rita.id, /mahsulot tugagan/), 'a second approve attempt does not spam the buyer');
  await db.addStock('ai-rcpt', [{ text: 'RC-2' }]);
  clear(); await cbq(admin, 'ap:' + ro.id, adminMsg);
  assert.equal((await db.getOrder(ro.id)).status, 'paid');
  assert.match(lastOf('sendMessage', rita.id).params.text, /RC-2/);
  // the normal re-sent receipt (item still free) holds an item again
  await db.addStock('ai-rcpt', [{ text: 'RC-3' }]);
  await cbq(tim, 'bc:ai-rcpt'); const to = await db.latestAwaiting(tim.id);
  await msg(tim, '', { photo: [{ file_id: 'rcpt3' }], caption: '' }); await cbq(admin, 'rj:' + to.id, adminMsg);
  clear(); await msg(tim, '', { photo: [{ file_id: 'rcpt4' }], caption: '' });
  assert.ok(sent(tim.id, /Admin tekshirib tasdiqlaydi/) && await db.holdsStock(to.id), 'a re-sent receipt re-reserves its item');

  // (e) the expiry message's Katalog button opens the chooser
  await cbq(uma, 'bc:ai-dbl'); await conn.query("UPDATE orders SET created_at = now() - interval '3 hours' WHERE user_id = 6108");
  clear(); await core.sweepExpired();
  const exp = lastOf('sendMessage', uma.id);
  assert.ok(exp && kb(exp).some((b) => b.callback_data === 'cs'), 'expiry -> chooser');

  // (f) profile: names with commas stay whole, repeats collapse, the list is capped
  const lou = U(6109, 'Lou'); await prep(lou); await db.creditBalance(lou.id, 1e9, 'admin', 't');
  await db.createProduct({ ...aiBase, id: 'ai-comma', name: 'ChatGPT Plus, 1 oy', stock_mode: 'unique', sort_order: 315 });
  await db.addStock('ai-comma', [{ text: 'C-1' }, { text: 'C-2' }, { text: 'C-3' }]);
  for (let i = 0; i < 3; i++) { if (i) await conn.query("UPDATE orders SET paid_at = paid_at - interval '1 minute' WHERE user_id = 6109 AND status = 'paid'"); await cbq(lou, 'bb:ai-comma'); }
  clear(); await msg(lou, '/profile');
  let prof = lastOf('sendMessage', lou.id).params.text;
  assert.match(prof, /• ChatGPT Plus, 1 oy ×3/); assert.doesNotMatch(prof, /• 1 oy/); assert.equal((prof.match(/•/g) || []).length, 1);
  for (let i = 0; i < 20; i++) { await db.createProduct({ ...aiBase, id: 'ai-bulk' + i, name: 'Bulk ' + i, stock_mode: 'shared', shared: { text: 'B' }, sort_order: 320 + i }); await cbq(lou, 'bb:ai-bulk' + i); }
  clear(); await msg(lou, '/profile');
  prof = lastOf('sendMessage', lou.id).params.text;
  assert.equal((prof.match(/•/g) || []).length, 16, 'at most 15 products are listed, then one "and K more" line'); assert.match(prof, /\.\.\. va yana 6 ta/); assert.ok(prof.length < 4096);
  ok('own holds (Stars / card / balance), holder keeps pay buttons, double taps, P-Q-P card, re-sent receipt without stock, Katalog buttons -> chooser, profile list');
}

// ---------- 13. structural checks over EVERYTHING that was sent ----------
const ALLOWED = new Set(['b', 'i', 'u', 's', 'code', 'pre', 'a', 'blockquote', 'tg-spoiler']);
for (const { text: t, caption } of allHtml) {
  const stack = [];
  for (const m of t.matchAll(/<(\/?)([a-z-]+)[^>]*>/g)) {
    assert.ok(ALLOWED.has(m[2]), `unsupported tag <${m[2]}> in: ${t.slice(0, 80)}`);
    if (m[1]) assert.equal(stack.pop(), m[2], `unbalanced </${m[2]}> in: ${t.slice(0, 80)}`); else stack.push(m[2]);
  }
  assert.equal(stack.length, 0, `unclosed tags in: ${t.slice(0, 80)}`);
  assert.ok(!/<(?!\/?(?:b|i|u|s|code|pre|a|blockquote)\b)[^>]*>/.test(t.replace(/&lt;|&gt;/g, '')), `stray < in: ${t.slice(0, 80)}`);
  assert.ok(!/&(?!amp;|lt;|gt;|quot;)/.test(t.replace(/<[^>]*>/g, '')), `raw & in: ${t.slice(0, 80)}`);
  assert.ok(t.length <= (caption ? 1024 : 4096), `too long (${t.length}): ${t.slice(0, 60)}`);
}
let buttons = 0;
for (const mk of allMarkups) for (const row of mk.inline_keyboard) for (const btn of row) {
  buttons++;
  if (btn.callback_data !== undefined) assert.ok(Buffer.byteLength(btn.callback_data) <= 64, `callback_data too long: ${btn.callback_data}`);
  assert.ok(String(btn.text).length > 0);
}
ok(`all ${allHtml.length} HTML messages valid / within limits, all ${buttons} buttons have callback_data <= 64 bytes`);

console.error = origErr;
console.log(`\nALL ${n} SECTION BOT CHECKS PASSED`);
await db.close();
process.exit(0);
