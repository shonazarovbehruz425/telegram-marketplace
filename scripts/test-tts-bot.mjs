// Text-to-speech in the bot: a plain text becomes a voice message (free at once, paid after a confirm button), the "🎙 Ovoz yaratish"
// screen, the voice / speed pickers and /voice. Real bot + core + db (PGlite), fake Telegram and fake Fish Audio.
// Usage: node scripts/test-tts-bot.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'tts-bot-test-stock-key-0123456789' });
let n = 0; const ok = (m) => console.log(`ok ${++n} ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- fake Fish Audio ----------
const fish = { calls: [], fail: null, delay: 0 };
const ttsFetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.hostname === 'api.fish.audio' && u.pathname === '/v1/tts') {
    fish.calls.push({ ...JSON.parse(opts.body), model: opts.headers.model });
    if (fish.delay) await sleep(fish.delay);
    if (fish.fail) return new Response(JSON.stringify({ status: fish.fail, message: 'boom' }), { status: fish.fail });
    return new Response(Buffer.alloc(32000, 7), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }
  return new Response('nf', { status: 404 });
};

// ---------- fake Telegram ----------
const log = [];
const markups = [];
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  log.push({ method, params, files });
  if (params.reply_markup?.inline_keyboard) markups.push(params.reply_markup);
  if (method === 'getMe') return { id: 1, username: 'testbot' };
  if (method === 'sendVoice') return { message_id: 900 + log.length, voice: { file_id: `VOICE-${log.length}`, duration: 2 } };
  if (method === 'setWebhook') return true;
  return { message_id: 500 + log.length };
} };
const env = { BOT_TOKEN: '1:test', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test', FISH_API_KEY: 'fish-test-key' };
const core = createCore({ db, tg, env, root, ttsFetch });
await core.init();
const bot = createBot({ db, tg, core, env });
await bot.init();

let uid = 0;
const U = (id, name, lang = 'uz') => ({ id, first_name: name, username: name.toLowerCase(), is_bot: false, language_code: lang });
const seen = new Set();
const prep = async (from) => { if (seen.has(from.id)) return; seen.add(from.id); await db.touchUser(from); await db.setLang(from.id, from.language_code); };
const msg = async (from, text) => { await prep(from); const id = ++uid; await bot.handle({ update_id: id, message: { message_id: id, chat: { id: from.id, type: 'private' }, from, text } }); return id; };
const cbq = async (from, data, message = { message_id: 5, chat: { id: from.id }, text: 'x' }) => { await prep(from); return bot.handle({ update_id: ++uid, callback_query: { id: 'c' + uid, from, data, message } }); };
const clear = () => { log.length = 0; };
const of = (method, chat) => log.filter((l) => l.method === method && (chat === undefined || l.params.chat_id === chat));
const lastOf = (method, chat) => of(method, chat).at(-1);
const btns = (l) => (l?.params.reply_markup?.inline_keyboard || []).flat();
const alerts = () => of('answerCallbackQuery').map((l) => l.params.text || '');
const bal = async (id) => Number((await db.getUser(id)).balance_uzs);
const commandsOf = () => of('setMyCommands').filter((l) => !l.params.language_code).at(-1)?.params.commands.map((c) => c.command) || [];

const alice = U(1001, 'Alice');
const bob = U(2002, 'Bob');
const eve = U(3003, 'Eve', 'en');

// ---------- switched off: today's behaviour ----------
await msg(alice, '/start');
assert.ok(!btns(lastOf('sendMessage', 1001)).some((b) => b.callback_data === 'tt'), 'no voice button on the home screen while off');
clear();
await msg(alice, 'salom, bu oddiy matn');
assert.match(lastOf('sendMessage', 1001).params.text, /\/catalog/, 'plain_text hint');
assert.equal(fish.calls.length, 0);
assert.equal(of('sendVoice').length, 0);
clear();
await msg(alice, '/voice');
assert.match(lastOf('sendMessage', 1001).params.text, /o'chirilgan/);
clear();
await cbq(alice, 'tt');
assert.ok(of('answerCallbackQuery').some((l) => l.params.show_alert && /o'chirilgan/.test(l.params.text)), 'old buttons say it is off');
clear();
await bot.start({ webhook: true });
assert.ok(!commandsOf().includes('voice'), '/voice is not in the command list while off');
ok('switched off: a plain text gets the /catalog hint, no voice, no /voice command');

// ---------- switch on: 10 voices (32-hex ids, like Fish Audio), 20 free chars a day, 1000 so'm / 1000 chars, at most 200 chars ----------
const hex = (i) => i.toString(16).padStart(2, '0').repeat(16);
const VOICES = Array.from({ length: 10 }, (_, i) => ({ id: hex(i + 1), name: `Ovoz ${i + 1}`, lang: ['uz', 'ru', 'en', 'xx'][i % 4], ...(i === 0 ? { default: true } : {}) }));
await db.setSetting('tts_on', '1');
await db.setSetting('tts_voices', JSON.stringify(VOICES));
await db.setSetting('tts_free_daily', '20'); await db.setSetting('tts_price', '1000'); await db.setSetting('tts_max', '200');
assert.equal(core.tts.enabled(), true);
clear();
await bot.start({ webhook: true });
assert.ok(commandsOf().includes('voice'), '/voice listed once TTS is on');
assert.equal(of('setMyCommands').find((l) => l.params.language_code === 'ru').params.commands.find((c) => c.command === 'voice').description, 'Озвучка текста');
ok('switched on: /voice joins the command list in every language');

// ---------- free text -> voice at once ----------
clear();
const m1 = await msg(alice, 'salom dunyo');   // 11 chars, all free
assert.ok(of('sendChatAction', 1001).some((l) => l.params.action === 'record_voice'), '"recording voice" shown');
const v1 = lastOf('sendVoice', 1001);
assert.ok(v1, 'voice message sent');
assert.equal(v1.params.reply_parameters.message_id, m1, 'replies to the text');
assert.match(v1.params.caption, /Ovoz 1/); assert.match(v1.params.caption, /11 belgi/); assert.match(v1.params.caption, /bepul/);
assert.ok(v1.files.voice.buffer.length > 0);
assert.ok(btns(v1).some((b) => b.callback_data === 'tv:0'), 'change voice button');
assert.ok(btns(v1).some((b) => b.web_app?.url === 'https://shop.example.test/?tts=1'), 'Mini App voice screen button');
assert.equal(fish.calls.length, 1); assert.equal(fish.calls[0].text, 'salom dunyo'); assert.equal(fish.calls[0].reference_id, hex(1));
assert.equal(await bal(1001), 0);
const job1 = (await db.ttsHistory(1001, 1))[0];
assert.equal(job1.source, 'bot'); assert.equal(job1.cost_uzs, 0);
ok('free text: record_voice action, a voice reply with caption, change-voice + Mini App buttons, nothing charged');

// ---------- paid text: quote first, charged only after the confirm button, once on a double tap ----------
await db.creditBalance(1001, 5000, 'admin', 'test');
clear();
const m2 = await msg(alice, 'a'.repeat(30));   // 9 free left + 21 paid -> 21 so'm
assert.equal(fish.calls.length, 1, 'nothing generated before the confirm');
assert.equal(of('sendVoice').length, 0);
assert.equal(await bal(1001), 5000, 'nothing charged before the confirm');
const quote = lastOf('sendMessage', 1001);
assert.match(quote.params.text, /30<\/b> belgi/); assert.match(quote.params.text, /21 so'm/);
assert.equal(quote.params.reply_parameters.message_id, m2);
const yes = btns(quote).find((b) => /^ty:/.test(b.callback_data));
const no = btns(quote).find((b) => /^tn:/.test(b.callback_data));
assert.equal(yes.text, "✅ Ovozlash · 21 so'm"); assert.equal(yes.style, 'success'); assert.ok(no);
clear();
fish.delay = 120;
const qmsg = { message_id: 77, chat: { id: 1001 }, text: 'quote' };
await Promise.all([cbq(alice, yes.callback_data, qmsg), cbq(alice, yes.callback_data, qmsg)]);
fish.delay = 0;
assert.equal(fish.calls.length, 2, 'generated once');
assert.equal(of('sendVoice', 1001).length, 1, 'one voice message');
assert.equal(await bal(1001), 5000 - 21, 'charged exactly once');
assert.match(lastOf('sendVoice', 1001).params.caption, /21 so'm/);
assert.equal(lastOf('sendVoice', 1001).params.reply_parameters.message_id, m2, 'the voice replies to the text, not to the quote');
assert.ok(of('editMessageText', 1001).some((l) => l.params.message_id === 77 && /tayyorlanmoqda/.test(l.params.text)), 'the quote turns into "preparing"');
assert.ok(of('deleteMessage', 1001).some((l) => l.params.message_id === 77), 'then it is removed');
clear();
await cbq(alice, yes.callback_data, qmsg);
assert.ok(of('answerCallbackQuery').some((l) => l.params.show_alert && /eskirgan/.test(l.params.text)), 'a later tap: expired');
assert.equal(await bal(1001), 5000 - 21);
ok("paid text: quote with '✅ Ovozlash · N so'm', charged only after confirm, exactly once on a double tap");

// ---------- cancel ----------
clear();
await msg(alice, 'b'.repeat(50));
const q2 = lastOf('sendMessage', 1001);
const no2 = btns(q2).find((b) => /^tn:/.test(b.callback_data)); const yes2 = btns(q2).find((b) => /^ty:/.test(b.callback_data));
clear();
await cbq(alice, no2.callback_data, { message_id: 78, chat: { id: 1001 }, text: 'quote' });
assert.match(lastOf('editMessageText', 1001).params.text, /bekor qilindi/);
await cbq(alice, yes2.callback_data, { message_id: 78, chat: { id: 1001 }, text: 'quote' });
assert.equal(fish.calls.length, 2); assert.equal(await bal(1001), 5000 - 21);
assert.ok(alerts().some((a) => /eskirgan/.test(a)));
ok('cancel: nothing charged, the confirm button of a cancelled quote is dead');

// a newer text replaces the pending one: the older quote's button no longer works
clear();
await msg(alice, 'c'.repeat(40));
const oldYes = btns(lastOf('sendMessage', 1001)).find((b) => /^ty:/.test(b.callback_data));
await msg(alice, 'd'.repeat(45));
const newYes = btns(lastOf('sendMessage', 1001)).find((b) => /^ty:/.test(b.callback_data));
assert.notEqual(oldYes.callback_data, newYes.callback_data);
clear();
await cbq(alice, oldYes.callback_data);
assert.ok(alerts().some((a) => /eskirgan/.test(a)));
await cbq(alice, newYes.callback_data);
assert.equal(of('sendVoice', 1001).length, 1); assert.equal(fish.calls.at(-1).text, 'd'.repeat(45));
assert.equal(await bal(1001), 5000 - 21 - 45);
ok('only the latest quote can be confirmed');

// ---------- not enough balance ----------
await msg(bob, 'e'.repeat(20));   // bob's free allowance used up
clear();
await msg(bob, 'f'.repeat(15));
const low = lastOf('sendMessage', 2002);
assert.match(low.params.text, /Balans yetarli emas/); assert.match(low.params.text, /15 so'm/);
assert.ok(btns(low).some((b) => b.callback_data === 'pf') && btns(low).some((b) => b.callback_data === 'pm'), 'profile + promo buttons');
assert.ok(!btns(low).some((b) => /^ty:/.test(b.callback_data)), 'no confirm button');
assert.equal(of('sendVoice', 2002).length, 0);
ok('not enough balance: explained, profile / promo buttons, nothing generated');

// ---------- too long ----------
clear();
const before = fish.calls.length;
await msg(alice, 'g'.repeat(201));
assert.match(lastOf('sendMessage', 1001).params.text, /juda uzun/); assert.match(lastOf('sendMessage', 1001).params.text, /200/);
assert.equal(fish.calls.length, before);
ok('too long -> the limit is named, nothing generated');

// ---------- Fish Audio fails after a confirm ----------
await db.creditBalance(2002, 1000, 'admin', 'test');
clear();
await msg(bob, 'i'.repeat(10));
const qb2 = btns(lastOf('sendMessage', 2002)).find((b) => /^ty:/.test(b.callback_data));
assert.ok(qb2, 'a quote for bob');
const bobBal = await bal(2002);
fish.fail = 503;
await cbq(bob, qb2.callback_data, { message_id: 80, chat: { id: 2002 }, text: 'quote' });
fish.fail = null;
assert.match(lastOf('sendMessage', 2002).params.text, /Ovoz yaratilmadi/); assert.match(lastOf('sendMessage', 2002).params.text, /qaytarildi/);
assert.equal(await bal(2002), bobBal, 'refunded');
ok('Fish Audio failure after confirm: error text, money back');

// ---------- the TTS screen, voice and speed pickers ----------
clear();
await msg(alice, '/start');
const home = lastOf('sendMessage', 1001);
const ttBtn = btns(home).find((b) => b.callback_data === 'tt');
assert.ok(ttBtn && ttBtn.style === 'success', 'home has the voice button');
clear();
await cbq(alice, 'tt', { message_id: 90, chat: { id: 1001 }, text: 'home' });
let scr = lastOf('editMessageText', 1001);
assert.match(scr.params.text, /Matndan ovoz yaratish/); assert.match(scr.params.text, /Ovoz 1/); assert.match(scr.params.text, /1x/);
assert.match(scr.params.text, /Bugun bepul: <b>0 belgi/); assert.match(scr.params.text, /1 000 so'm \/ 1000 belgi/); assert.match(scr.params.text, /200<\/b> belgigacha/);
assert.ok(btns(scr).some((b) => b.callback_data === 'tv:0') && btns(scr).some((b) => b.callback_data === 'tsp'));
assert.ok(btns(scr).some((b) => b.web_app?.url?.endsWith('/?tts=1')) && btns(scr).some((b) => b.callback_data === 'home'));
clear();
await cbq(alice, 'tv:0', { message_id: 90, chat: { id: 1001 }, text: 'tts' });
scr = lastOf('editMessageText', 1001);
const vb = btns(scr).filter((b) => /^tvs:/.test(b.callback_data));
assert.equal(vb.length, 8, '8 voices per page');
assert.match(vb[0].text, /^🇺🇿 Ovoz 1 ✓$/); assert.match(vb[1].text, /^🇷🇺 Ovoz 2$/); assert.match(vb[3].text, /^🌐 Ovoz 4$/);
assert.ok(btns(scr).some((b) => b.callback_data === 'tv:1') && btns(scr).some((b) => b.text === '1/2'));
clear();
await cbq(alice, 'tv:1', { message_id: 90, chat: { id: 1001 }, text: 'voices' });
scr = lastOf('editMessageText', 1001);
const vb2 = btns(scr).filter((b) => /^tvs:/.test(b.callback_data));
assert.equal(vb2.length, 2);
clear();
await cbq(alice, vb2[1].callback_data, { message_id: 90, chat: { id: 1001 }, text: 'voices' });   // Ovoz 10
assert.equal((await db.getTtsPrefs(1001)).tts_voice, hex(10));
assert.ok(alerts().some((a) => /Ovoz 10/.test(a)));
assert.match(lastOf('editMessageText', 1001).params.text, /Ovoz 10/);
assert.ok(btns(lastOf('editMessageText', 1001)).some((b) => b.callback_data === 'tv:1'), 'the voice button opens the page of the current voice');
clear();
await cbq(alice, 'tsp', { message_id: 90, chat: { id: 1001 }, text: 'tts' });
scr = lastOf('editMessageText', 1001);
const sb = btns(scr).filter((b) => /^tss:/.test(b.callback_data));
assert.deepEqual(sb.map((b) => b.text), ['0.75x', '0.9x', '1x ✓', '1.15x', '1.3x', '1.5x']);
await cbq(alice, 'tss:4', { message_id: 90, chat: { id: 1001 }, text: 'speed' });
assert.equal(Number((await db.getTtsPrefs(1001)).tts_speed), 1.3);
assert.match(lastOf('editMessageText', 1001).params.text, /1\.3x/);
clear();
await cbq(alice, 'tvs:3:deadbeef');
assert.ok(of('answerCallbackQuery').some((l) => l.params.show_alert && /mavjud emas/.test(l.params.text)), 'a stale voice button');
await cbq(alice, 'tss:99');
assert.equal(Number((await db.getTtsPrefs(1001)).tts_speed), 1.3, 'a bad speed index changes nothing');
// the next voice uses the chosen voice + speed
await db.setAdmin(1001, true);   // an admin is never charged: generated at once
clear();
await msg(alice, 'yangi ovoz bilan');
assert.equal(fish.calls.at(-1).reference_id, hex(10)); assert.equal(fish.calls.at(-1).prosody.speed, 1.3);
assert.match(lastOf('sendVoice', 1001).params.caption, /Ovoz 10/);
clear();
await cbq(alice, 'tt', { message_id: 91, chat: { id: 1001 }, text: 'x' });
assert.match(lastOf('editMessageText', 1001).params.text, /Bugun bepul: <b>cheksiz/);
await db.setAdmin(1001, false);
ok('TTS screen + voice picker (8 per page, ✓, flags) + speed picker save the preferences and are used next time');

// ---------- /voice, other languages ----------
clear();
await msg(eve, '/voice');
assert.match(lastOf('sendMessage', 3003).params.text, /Text to voice/);
await msg(eve, 'hello there');
assert.match(lastOf('sendVoice', 3003).params.caption, /free/);
assert.ok(btns(lastOf('sendVoice', 3003)).some((b) => b.text === '🗣 Change voice'));
ok('/voice opens the screen; English customers get English texts');

// ---------- every callback_data the bot produced fits Telegram's 64-byte limit ----------
const datas = markups.flatMap((mk) => mk.inline_keyboard.flat()).map((b) => b.callback_data).filter(Boolean);
assert.ok(datas.some((d) => d.startsWith('tvs:')) && datas.some((d) => d.startsWith('ty:')));
for (const d of datas) assert.ok(Buffer.byteLength(d) < 64, `callback_data too long: ${d}`);
ok(`all ${datas.length} callback_data values are < 64 bytes`);

// ---------- blocked customers get nothing ----------
await db.setBlocked(2002, true);
clear();
await msg(bob, 'blocked text');
assert.equal(log.filter((l) => l.params.chat_id === 2002).length, 0);
ok('blocked customers are ignored');

console.log(`\nALL ${n} TTS BOT CHECKS PASSED`);
process.exit(0);
