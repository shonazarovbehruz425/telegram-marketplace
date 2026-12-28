// Text-to-speech in the bot: a plain text becomes an MP3 / WAV FILE (free at once, paid after a "✅ Generatsiya qilish" button), with
// "again / another voice / other format" buttons under the file, the "🎙 Ovoz generatsiya qilish" screen, the voice / speed / format
// pickers and /voice. Real bot + core + db (PGlite), fake Telegram and fake Fish Audio.
// Usage: node scripts/test-tts-bot.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';
import { tr } from '../src/i18n.mjs';
import { esc } from '../src/util.mjs';
import { tagCatalog } from '../src/tts-tags.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'tts-bot-test-stock-key-0123456789' });
let n = 0; const ok = (m) => console.log(`ok ${++n} ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tu = tr('uz'); const te = tr('en');

// ---------- fake Fish Audio: MP3 bytes, or a real WAV (16 kHz mono 16-bit = 32000 bytes/s, 2 s of data) ----------
function wavBuf(seconds = 2) {
  const data = 32000 * seconds; const b = Buffer.alloc(44 + data, 0);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8, 'ascii'); b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36, 'ascii'); b.writeUInt32LE(data, 40);
  return b;
}
const fish = { calls: [], fail: null, delay: 0 };
const ttsFetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.hostname === 'api.fish.audio' && u.pathname === '/v1/tts') {
    const body = JSON.parse(opts.body);
    fish.calls.push({ ...body, model: opts.headers.model });
    if (fish.delay) await sleep(fish.delay);
    if (fish.fail) return new Response(JSON.stringify({ status: fish.fail, message: 'boom' }), { status: fish.fail });
    if (body.format === 'wav') return new Response(wavBuf(2), { status: 200, headers: { 'content-type': 'audio/wav' } });
    return new Response(Buffer.alloc(32000, 7), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }
  return new Response('nf', { status: 404 });
};

// ---------- fake Telegram (tg.fail[method] = error code: that method throws) ----------
const log = [];
const all = [];   // never cleared: the wording check at the end
const markups = [];
let mid = 1000;
const tg = { token: '1:test', fail: {}, call: async (method, params = {}, files) => {
  const e = { method, params, files };
  log.push(e); all.push(e);
  if (params.reply_markup?.inline_keyboard) markups.push(params.reply_markup);
  if (tg.fail[method]) throw Object.assign(new Error(`${method} refused`), { code: tg.fail[method] });
  let r;
  if (method === 'getMe') r = { id: 1, username: 'testbot' };
  else if (method === 'setWebhook') r = true;
  else if (method === 'sendVoice') r = { message_id: ++mid, voice: { file_id: `VOICE-${mid}`, duration: 2 } };
  else if (method === 'sendAudio') r = { message_id: ++mid, audio: { file_id: `AUDIO-${mid}`, duration: 2 } };
  else if (method === 'sendDocument') r = { message_id: ++mid, document: { file_id: `DOC-${mid}` } };
  else r = { message_id: ++mid };
  e.ret = r;
  return r;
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
const fileMsg = (l) => ({ message_id: l.ret.message_id, chat: { id: l.params.chat_id }, caption: l.params.caption, ...(l.method === 'sendAudio' ? { audio: {} } : { document: {} }) });
const clear = () => { log.length = 0; };
const of = (method, chat) => log.filter((l) => l.method === method && (chat === undefined || l.params.chat_id === chat));
const lastOf = (method, chat) => of(method, chat).at(-1);
const btns = (l) => (l?.params.reply_markup?.inline_keyboard || []).flat();
const btn = (l, re) => btns(l).find((b) => re.test(b.callback_data || ''));
const alerts = () => of('answerCallbackQuery').map((l) => l.params.text || '');
const bal = async (id) => Number((await db.getUser(id)).balance_uzs);
const commandsOf = () => of('setMyCommands').filter((l) => !l.params.language_code).at(-1)?.params.commands.map((c) => c.command) || [];
const files = (chat) => log.filter((l) => ['sendVoice', 'sendAudio', 'sendDocument'].includes(l.method) && (chat === undefined || l.params.chat_id === chat));
const lastJob = async (id) => (await db.ttsHistory(id, 1))[0];
// the "⏳ Generatsiya qilinmoqda..." line: sent before the file, deleted afterwards
function progressChecked(chat, t, voice, speed, format, chars, replyId) {
  const st = of('sendMessage', chat).find((l) => l.params.text === t.tts_progress(voice, speed, format, chars));
  assert.ok(st, `progress line for ${voice} / ${format} / ${chars}`);
  if (replyId !== undefined) assert.equal(st.params.reply_parameters?.message_id, replyId, 'the progress line replies to the text');
  const del = log.findIndex((l) => l.method === 'deleteMessage' && l.params.chat_id === chat && l.params.message_id === st.ret.message_id);
  assert.ok(del > log.indexOf(st), 'the progress line is deleted afterwards');
  return st;
}

const alice = U(1001, 'Alice');
const bob = U(2002, 'Bob');
const eve = U(3003, 'Eve', 'en');
const carol = U(4004, 'Carol');
const dave = U(5005, 'Dave');
const frank = U(6006, 'Frank');
const grace = U(7007, 'Grace');
const henry = U(8008, 'Henry');

// ---------- switched off: today's behaviour ----------
await msg(alice, '/start');
assert.ok(!btns(lastOf('sendMessage', 1001)).some((b) => b.callback_data === 'tt'), 'no voice button on the home screen while off');
clear();
await msg(alice, 'salom, bu oddiy matn');
assert.match(lastOf('sendMessage', 1001).params.text, /\/catalog/, 'plain_text hint');
assert.equal(fish.calls.length, 0);
assert.equal(files().length, 0);
clear();
await msg(alice, '/voice');
assert.ok(lastOf('sendMessage', 1001).params.text.includes(tu.e_tts_off), '/voice says it is off');
clear();
await cbq(alice, 'tt');
assert.ok(of('answerCallbackQuery').some((l) => l.params.show_alert && l.params.text === tu.e_tts_off), 'old buttons say it is off');
clear();
await cbq(alice, 'tra:1');
assert.ok(of('answerCallbackQuery').some((l) => l.params.show_alert && l.params.text === tu.e_tts_off), 'old file buttons say it is off');
assert.equal(fish.calls.length, 0);
clear();
await bot.start({ webhook: true });
assert.ok(!commandsOf().includes('voice'), '/voice is not in the command list while off');
ok('switched off: a plain text gets the /catalog hint, no file, no /voice command, old buttons answer "off"');

// ---------- switch on: 10 voices (32-hex ids, like Fish Audio), 20 free chars a day, 1000 so'm / 1000 chars, at most 200 chars ----------
// The admin's default "Ovoz 1" is English: a customer without a saved choice gets an English voice (owner's default language), so
// "Ovoz 1" stays everybody's starting voice here. Languages: en = Ovoz 1, 5, 9 · ru = 2, 6, 10 · uz = 3, 7 · other (xx) = 4, 8.
// The "admin default in another language -> still English" case has its own block below ("🌐 voice language").
const hex = (i) => i.toString(16).padStart(2, '0').repeat(16);
const VOICES = Array.from({ length: 10 }, (_, i) => ({ id: hex(i + 1), name: `Ovoz ${i + 1}`, lang: ['en', 'ru', 'uz', 'xx'][i % 4], ...(i === 0 ? { default: true } : {}) }));
await db.setSetting('tts_on', '1');
await db.setSetting('tts_voices', JSON.stringify(VOICES));
await db.setSetting('tts_free_daily', '20'); await db.setSetting('tts_price', '1000'); await db.setSetting('tts_max', '200');
assert.equal(core.tts.enabled(), true);
clear();
await bot.start({ webhook: true });
assert.ok(commandsOf().includes('voice'), '/voice listed once TTS is on');
assert.equal(of('setMyCommands').find((l) => l.params.language_code === 'ru').params.commands.find((c) => c.command === 'voice').description, tr('ru').cmd_voice);
assert.equal(of('setMyCommands').find((l) => !l.params.language_code).params.commands.find((c) => c.command === 'voice').description, tu.cmd_voice);
ok('switched on: /voice joins the command list in every language');

// ---------- free text -> progress line, "sending a file...", an MP3 audio file with result buttons ----------
clear();
const m1 = await msg(alice, 'salom dunyo');   // 11 chars, all free
const job1 = await lastJob(1001);
assert.equal(job1.format, 'mp3'); assert.equal(job1.source, 'bot'); assert.equal(Number(job1.cost_uzs), 0);
const st1 = progressChecked(1001, tu, 'Ovoz 1', 1, 'mp3', 11, m1);
assert.match(st1.params.text, /Generatsiya qilinmoqda/);
assert.ok(of('sendChatAction', 1001).some((l) => l.params.action === 'upload_document'), '"sending a file" shown');
assert.ok(!of('sendChatAction', 1001).some((l) => l.params.action === 'record_voice'), 'no "recording voice" any more');
assert.equal(of('sendVoice').length, 0, 'not a voice message');
const a1 = lastOf('sendAudio', 1001);
assert.ok(a1, 'an audio file sent');
assert.ok(log.indexOf(st1) < log.indexOf(a1), 'the progress line comes first');
assert.equal(a1.params.reply_parameters.message_id, m1, 'replies to the text');
assert.equal(a1.params.parse_mode, 'HTML');
assert.match(a1.params.caption, /MP3/);
assert.equal(a1.params.caption, tu.tts_caption('Ovoz 1', 11, 0, Number(job1.duration), 'mp3'));
assert.match(a1.params.caption, /11 belgi/); assert.match(a1.params.caption, /bepul/);
assert.equal(a1.params.title, 'salom dunyo'); assert.equal(a1.params.performer, 'Ovoz 1'); assert.equal(a1.params.duration, Math.round(Number(job1.duration)));
assert.equal(a1.files.audio.filename, 'Ovoz 1 - salom dunyo.mp3');
assert.ok(a1.files.audio.buffer.length > 0);
assert.equal((await db.ttsGet(job1.id)).file_id, a1.ret.audio.file_id, 'the Telegram file_id is kept for the Mini App');
const rk = a1.params.reply_markup.inline_keyboard;
assert.deepEqual(rk[0].map((b) => b.callback_data), [`tra:${job1.id}`, `trf:${job1.id}`]);
assert.deepEqual(rk[0].map((b) => b.text), [tu.btn_tts_again, tu.btn_tts_as('wav')]);
// three OTHER voices, the same language (English: Ovoz 5, 9) first, then the admin's order (Ovoz 2); global indexes in the data
assert.deepEqual(rk[1].map((b) => b.callback_data), [5, 9, 2].map((i) => `trv:${job1.id}:${i - 1}:${hex(i).slice(0, 8)}`), 'three OTHER voices, same language first');
assert.deepEqual(rk[1].map((b) => b.text), [5, 9, 2].map((i) => tu.btn_tts_other(`Ovoz ${i}`)));
assert.equal(rk[2][0].callback_data, 'tt'); assert.equal(rk[2][0].text, tu.btn_tts_settings);
assert.equal(rk[2][1].web_app?.url, 'https://shop.example.test/?tts=1', 'Mini App voice screen button');
for (const b of btns(a1)) if (b.callback_data) assert.ok(Buffer.byteLength(b.callback_data) < 64, `callback_data too long: ${b.callback_data}`);
assert.equal(fish.calls.length, 1); assert.equal(fish.calls[0].text, 'salom dunyo'); assert.equal(fish.calls[0].reference_id, hex(1));
assert.equal(fish.calls[0].format, 'mp3'); assert.equal(fish.calls[0].mp3_bitrate, 192);
assert.equal(await bal(1001), 0);
ok('free text: progress line sent + deleted, upload_document action, sendAudio (not sendVoice) replying with an MP3 caption, tra/trf/trv/tt + Mini App buttons');

// ---------- paid text: quote first, charged only after the confirm button, once on a double tap ----------
await db.creditBalance(1001, 5000, 'admin', 'test');
clear();
const m2 = await msg(alice, 'a'.repeat(30));   // 9 free left + 21 paid -> 21 so'm
assert.equal(fish.calls.length, 1, 'nothing generated before the confirm');
assert.equal(files().length, 0);
assert.equal(await bal(1001), 5000, 'nothing charged before the confirm');
const quote = lastOf('sendMessage', 1001);
assert.equal(quote.params.text, tu.tts_quote(30, 9, 21, 1000, 5000, 'Ovoz 1', 1, 'mp3'));
assert.match(quote.params.text, /MP3/);
assert.equal(quote.params.reply_parameters.message_id, m2);
const yes = btn(quote, /^ty:/);
const no = btn(quote, /^tn:/);
assert.equal(yes.text, tu.btn_tts_confirm(21)); assert.match(yes.text, /Generatsiya qilish/); assert.equal(yes.style, 'success');
assert.equal(no.text, tu.btn_tts_cancel);
clear();
fish.delay = 120;
const qmsg = { message_id: 77, chat: { id: 1001 }, text: 'quote' };
await Promise.all([cbq(alice, yes.callback_data, qmsg), cbq(alice, yes.callback_data, qmsg)]);
fish.delay = 0;
assert.equal(fish.calls.length, 2, 'generated once');
assert.equal(files(1001).length, 1, 'one file');
assert.equal(of('sendAudio', 1001).length, 1);
assert.equal(await bal(1001), 5000 - 21, 'charged exactly once');
assert.ok(alerts().includes(tu.e_tts_running), 'the second tap: "still generating"');
const a2 = lastOf('sendAudio', 1001);
assert.match(a2.params.caption, /21 so'm/); assert.match(a2.params.caption, /MP3/);
assert.equal(a2.params.reply_parameters.message_id, m2, 'the file replies to the text, not to the quote');
assert.ok(of('deleteMessage', 1001).some((l) => l.params.message_id === 77), 'the quote is removed');
assert.ok(log.findIndex((l) => l.method === 'deleteMessage' && l.params.message_id === 77) < log.indexOf(a2), '...before the file arrives');
assert.ok(!of('editMessageText', 1001).some((l) => l.params.message_id === 77), 'the quote is not edited into a progress text any more');
progressChecked(1001, tu, 'Ovoz 1', 1, 'mp3', 30, m2);
clear();
await cbq(alice, yes.callback_data, qmsg);
assert.ok(of('answerCallbackQuery').some((l) => l.params.show_alert && l.params.text === tu.tts_expired), 'a later tap: expired');
assert.equal(await bal(1001), 5000 - 21);
assert.equal(fish.calls.length, 2);
ok("paid text: quote with set-up + '✅ Generatsiya qilish · N so'm', charged once on a double tap, quote deleted, file sent");

// ---------- cancel ----------
clear();
await msg(alice, 'b'.repeat(50));
const q2 = lastOf('sendMessage', 1001);
const no2 = btn(q2, /^tn:/); const yes2 = btn(q2, /^ty:/);
clear();
await cbq(alice, no2.callback_data, { message_id: 78, chat: { id: 1001 }, text: 'quote' });
assert.equal(lastOf('editMessageText', 1001).params.text, tu.tts_cancelled);
await cbq(alice, yes2.callback_data, { message_id: 78, chat: { id: 1001 }, text: 'quote' });
assert.equal(fish.calls.length, 2); assert.equal(await bal(1001), 5000 - 21);
assert.ok(alerts().includes(tu.tts_expired));
ok('cancel: nothing charged, the confirm button of a cancelled quote is dead');

// a newer text replaces the pending one: the older quote's button no longer works
clear();
await msg(alice, 'c'.repeat(40));
const oldYes = btn(lastOf('sendMessage', 1001), /^ty:/);
await msg(alice, 'd'.repeat(45));
const newYes = btn(lastOf('sendMessage', 1001), /^ty:/);
assert.notEqual(oldYes.callback_data, newYes.callback_data);
clear();
await cbq(alice, oldYes.callback_data);
assert.ok(alerts().includes(tu.tts_expired));
await cbq(alice, newYes.callback_data);
assert.equal(files(1001).length, 1); assert.equal(fish.calls.at(-1).text, 'd'.repeat(45));
assert.equal(await bal(1001), 5000 - 21 - 45);
ok('only the latest quote can be confirmed');

// ---------- not enough balance ----------
await msg(bob, 'e'.repeat(20));   // bob's free allowance used up
clear();
await msg(bob, 'f'.repeat(15));
const low = lastOf('sendMessage', 2002);
assert.equal(low.params.text, tu.tts_low(15, 0));
assert.ok(btns(low).some((b) => b.callback_data === 'pf') && btns(low).some((b) => b.callback_data === 'pm'), 'profile + promo buttons');
assert.ok(btns(low).some((b) => b.callback_data === 'tt' && b.text === tu.btn_tts_settings), 'settings button');
assert.ok(!btns(low).some((b) => /^ty:/.test(b.callback_data)), 'no confirm button');
assert.equal(files(2002).length, 0);
ok('not enough balance: explained, profile / promo / settings buttons, nothing generated');

// ---------- too long (paid customer): "✂️ first 200 chars" -> priced like any text -> quote -> confirm ----------
clear();
const before = fish.calls.length;
const balA = await bal(1001);
const mLong = await msg(alice, 'g'.repeat(201));
const longMsg = lastOf('sendMessage', 1001);
assert.equal(longMsg.params.text, tu.tts_long(200, 201));
assert.equal(longMsg.params.reply_parameters.message_id, mLong);
const cut = btn(longMsg, /^tc:/);
assert.ok(cut, 'a "first part" button');
assert.equal(cut.text, tu.btn_tts_cut(200)); assert.equal(cut.style, 'success');
assert.ok(btns(longMsg).some((b) => b.callback_data === 'tt' && b.text === tu.btn_tts_settings));
assert.equal(fish.calls.length, before, 'nothing generated yet');
clear();
await cbq(alice, cut.callback_data, { message_id: 81, chat: { id: 1001 }, text: 'long' });
assert.ok(of('deleteMessage', 1001).some((l) => l.params.message_id === 81), 'the "too long" message is removed');
assert.equal(fish.calls.length, before, 'paid: still nothing generated');
const cutQuote = lastOf('sendMessage', 1001);
assert.equal(cutQuote.params.text, tu.tts_quote(200, 0, 200, 1000, balA, 'Ovoz 1', 1, 'mp3'));
assert.equal(cutQuote.params.reply_parameters.message_id, mLong, 'the quote replies to the original text');
clear();
await cbq(alice, cut.callback_data, { message_id: 81, chat: { id: 1001 }, text: 'long' });
assert.ok(alerts().includes(tu.tts_expired), 'the cut button works once');
clear();
await cbq(alice, btn(cutQuote, /^ty:/).callback_data, { message_id: 82, chat: { id: 1001 }, text: 'quote' });
assert.equal(fish.calls.length, before + 1); assert.equal(fish.calls.at(-1).text, 'g'.repeat(200), 'the first 200 chars');
assert.equal(await bal(1001), balA - 200);
assert.equal(lastOf('sendAudio', 1001).params.reply_parameters.message_id, mLong);
ok('too long (paid): the limit is named, "✂️ first 200" re-enters the price flow -> quote -> confirm -> first 200 chars, charged');

// ---------- too long (free customer: an admin is never charged) -> generated at once ----------
await prep(carol); await db.setAdmin(4004, true);
clear();
const mLongC = await msg(carol, 'Ж'.repeat(205));
const cutC = btn(lastOf('sendMessage', 4004), /^tc:/);
const fc = fish.calls.length;
clear();
await cbq(carol, cutC.callback_data, { message_id: 83, chat: { id: 4004 }, text: 'long' });
assert.equal(fish.calls.length, fc + 1, 'free: generated at once');
assert.equal(fish.calls.at(-1).text, 'Ж'.repeat(200));
assert.equal(of('sendMessage', 4004).filter((l) => btn(l, /^ty:/)).length, 0, 'no quote');
const aC = lastOf('sendAudio', 4004);
assert.ok(aC); assert.equal(aC.params.reply_parameters.message_id, mLongC);
assert.equal(aC.params.caption, tu.tts_caption('Ovoz 1', 200, 0, Number((await lastJob(4004)).duration), 'mp3'));
progressChecked(4004, tu, 'Ovoz 1', 1, 'mp3', 200, mLongC);
await db.setAdmin(4004, false);
ok('too long (free): "✂️ first 200" generates the first 200 chars at once');

// ---------- Fish Audio fails after a confirm ----------
await db.creditBalance(2002, 1000, 'admin', 'test');
clear();
await msg(bob, 'i'.repeat(10));
const qb2 = btn(lastOf('sendMessage', 2002), /^ty:/);
assert.ok(qb2, 'a quote for bob');
const bobBal = await bal(2002);
fish.fail = 503;
clear();
await cbq(bob, qb2.callback_data, { message_id: 80, chat: { id: 2002 }, text: 'quote' });
fish.fail = null;
assert.equal(lastOf('sendMessage', 2002).params.text, esc(tu.e_tts_failed(10)));
assert.match(lastOf('sendMessage', 2002).params.text, /generatsiya qilinmadi/); assert.match(lastOf('sendMessage', 2002).params.text, /qaytarildi/);
assert.equal(await bal(2002), bobBal, 'refunded');
assert.equal(files(2002).length, 0);
progressChecked(2002, tu, 'Ovoz 1', 1, 'mp3', 10);
ok('Fish Audio failure after confirm: error text, money back, the progress line removed');

// ---------- buttons under a file: again / another voice / other format ----------
clear();
const mD = await msg(dave, 'bir ikki');   // 8 chars, free
const fD = lastOf('sendAudio', 5005);
const jobD = await lastJob(5005);
assert.equal(fD.params.reply_parameters.message_id, mD);
// tra: the same text again, the same voice and format (free: 16 of 20 used)
clear();
await cbq(dave, `tra:${jobD.id}`, fileMsg(fD));
assert.equal(fish.calls.at(-1).text, 'bir ikki'); assert.equal(fish.calls.at(-1).reference_id, hex(1)); assert.equal(fish.calls.at(-1).format, 'mp3');
const fD2 = lastOf('sendAudio', 5005);
assert.ok(fD2, 'again: a new file');
assert.equal(fD2.params.reply_parameters.message_id, fD.ret.message_id, 'replies to the file whose button was tapped');
assert.equal(fD2.params.caption, tu.tts_caption('Ovoz 1', 8, 0, Number((await lastJob(5005)).duration), 'mp3'));
progressChecked(5005, tu, 'Ovoz 1', 1, 'mp3', 8, fD.ret.message_id);
ok('tra: the same text again in the same voice + format');

// trv: another voice (Ovoz 2) -> now paid (4 free + 4 paid): quote in that voice -> confirm; the voice becomes the saved choice
await db.creditBalance(5005, 1000, 'admin', 'test');
const trv = btns(fD).find((b) => b.callback_data === `trv:${jobD.id}:1:${hex(2).slice(0, 8)}`);
assert.ok(trv, 'an "Ovoz 2" button');
clear();
await cbq(dave, trv.callback_data, fileMsg(fD));
assert.ok(alerts().includes(tu.tts_voice_set('Ovoz 2')));
assert.equal((await db.getTtsPrefs(5005)).tts_voice, hex(2), 'saved as the customer\'s voice');
assert.equal((await db.getTtsPrefs(5005)).tts_vlang, 'ru', '...and its language becomes the shown one (the list keeps the ✓ voice)');
const qD = lastOf('sendMessage', 5005);
assert.equal(qD.params.text, tu.tts_quote(8, 4, 4, 1000, 1000, 'Ovoz 2', 1, 'mp3'));
clear();
await cbq(dave, btn(qD, /^ty:/).callback_data, { message_id: 84, chat: { id: 5005 }, text: 'quote' });
assert.equal(fish.calls.at(-1).reference_id, hex(2)); assert.equal(fish.calls.at(-1).text, 'bir ikki');
const fD3 = lastOf('sendAudio', 5005);
assert.match(fD3.params.caption, /Ovoz 2/); assert.equal(fD3.params.performer, 'Ovoz 2');
assert.equal(fD3.files.audio.filename, 'Ovoz 2 - bir ikki.mp3');
assert.ok(!btns(fD3).some((b) => /^trv:/.test(b.callback_data) && b.text === tu.btn_tts_other('Ovoz 2')), 'the voice just used is not offered again');
assert.equal(await bal(5005), 996);
ok('trv: another voice -> quote in that voice -> file; also saved as the customer\'s choice');

// trf: the other format of the first job (its voice Ovoz 1, WAV) -> a document .wav; the format becomes the saved choice
const trf = btns(fD).find((b) => b.callback_data === `trf:${jobD.id}`);
clear();
await cbq(dave, trf.callback_data, fileMsg(fD));
assert.ok(alerts().includes(tu.tts_format_set('wav')));
assert.equal((await db.getTtsPrefs(5005)).tts_format, 'wav', 'saved as the customer\'s format');
const qF = lastOf('sendMessage', 5005);
assert.equal(qF.params.text, tu.tts_quote(8, 0, 8, 1000, 996, 'Ovoz 1', 1, 'wav'));
clear();
await cbq(dave, btn(qF, /^ty:/).callback_data, { message_id: 85, chat: { id: 5005 }, text: 'quote' });
assert.equal(fish.calls.at(-1).format, 'wav'); assert.equal(fish.calls.at(-1).mp3_bitrate, undefined);
assert.equal(fish.calls.at(-1).reference_id, hex(1), 'the job\'s voice');
assert.equal(of('sendAudio', 5005).length, 0, 'WAV is not sent as audio');
const dW = lastOf('sendDocument', 5005);
assert.ok(dW, 'WAV goes as a document');
assert.equal(dW.files.document.filename, 'Ovoz 1 - bir ikki.wav');
const jobW = await lastJob(5005);
assert.equal(jobW.format, 'wav'); assert.equal(Number(jobW.duration), 2, 'duration from the WAV header');
assert.equal(dW.params.caption, tu.tts_caption('Ovoz 1', 8, 8, 2, 'wav')); assert.match(dW.params.caption, /WAV/); assert.match(dW.params.caption, /0:02/);
assert.equal((await db.ttsGet(jobW.id)).file_id, dW.ret.document.file_id);
assert.ok(btns(dW).some((b) => b.callback_data === `trf:${jobW.id}` && b.text === tu.btn_tts_as('mp3')), 'under a WAV: "get as MP3"');
progressChecked(5005, tu, 'Ovoz 1', 1, 'wav', 8, fD.ret.message_id);
assert.equal(await bal(5005), 988);
ok('trf: the other format -> sendDocument with .wav, WAV caption + duration; the format becomes the saved choice');

// a job of ANOTHER customer (or a junk id): "not found", nothing generated, nothing saved
const fishBefore = fish.calls.length;
const davePrefs = await db.getTtsPrefs(5005);
for (const data of [`tra:${jobD.id}`, `trf:${jobD.id}`, `trv:${jobD.id}:2:${hex(3).slice(0, 8)}`, 'tra:abc', 'tra:999999', 'trv:1']) {
  clear();
  await cbq(eve, data, fileMsg(fD));
  assert.ok(of('answerCallbackQuery').some((l) => l.params.show_alert && l.params.text === te.tts_job_gone), `${data}: tts_job_gone`);
  assert.equal(of('sendMessage', 3003).length + files(3003).length + of('sendChatAction', 3003).length, 0, `${data}: nothing sent`);
}
assert.equal(fish.calls.length, fishBefore, 'nothing generated');
assert.deepEqual(await db.getTtsPrefs(5005), davePrefs, 'the owner\'s choice untouched');
const eveP = await db.getTtsPrefs(3003);
assert.ok(!eveP.tts_voice && (eveP.tts_format ?? 'mp3') === 'mp3', 'nothing saved for the tapper either');
ok('a job of another customer: tts_job_gone alert, nothing generated or saved');

// ---------- the TTS screen: voice, speed and format pickers ----------
clear();
await msg(alice, '/start');
const home = lastOf('sendMessage', 1001);
const ttBtn = btns(home).find((b) => b.callback_data === 'tt');
assert.ok(ttBtn && ttBtn.style === 'success', 'home has the voice button');
assert.equal(ttBtn.text, tu.btn_tts); assert.match(ttBtn.text, /generatsiya qilish/i);
clear();
await cbq(alice, 'tt', { message_id: 90, chat: { id: 1001 }, text: 'home' });
let scr = lastOf('editMessageText', 1001);
const balNow = await bal(1001);
assert.equal(scr.params.text, tu.tts_home('Ovoz 1', 1, 'mp3', 0, 1000, 200, balNow, '🇬🇧 English'));
assert.ok(scr.params.text.includes('🌐 Til: <b>🇬🇧 English</b>'), 'the language line');
assert.deepEqual(scr.params.reply_markup.inline_keyboard[0], [{ text: tu.btn_tts_vlang('🇬🇧 English'), callback_data: 'tl', style: 'success' }], 'first row: the green language button');
assert.match(scr.params.text, /Matndan ovoz generatsiya qilish/); assert.match(scr.params.text, /MP3 fayl/);
assert.ok(btns(scr).some((b) => b.callback_data === 'tv:0') && btns(scr).some((b) => b.callback_data === 'tsp'));
assert.ok(btns(scr).some((b) => b.callback_data === 'tfm' && b.text === tu.btn_tts_format('mp3')), 'format toggle');
assert.ok(btns(scr).some((b) => b.web_app?.url?.endsWith('/?tts=1')) && btns(scr).some((b) => b.callback_data === 'home'));
// format toggle: MP3 -> WAV -> MP3, persisted
clear();
await cbq(alice, 'tfm', { message_id: 90, chat: { id: 1001 }, text: 'tts' });
assert.equal((await db.getTtsPrefs(1001)).tts_format, 'wav');
assert.ok(alerts().includes(tu.tts_format_set('wav')));
scr = lastOf('editMessageText', 1001);
assert.equal(scr.params.message_id, 90);
assert.ok(btns(scr).some((b) => b.callback_data === 'tfm' && b.text === tu.btn_tts_format('wav')));
assert.match(scr.params.text, /WAV fayl/);
clear();
await cbq(alice, 'tfm', { message_id: 90, chat: { id: 1001 }, text: 'tts' });
assert.equal((await db.getTtsPrefs(1001)).tts_format, 'mp3');
assert.ok(btns(lastOf('editMessageText', 1001)).some((b) => b.callback_data === 'tfm' && b.text === tu.btn_tts_format('mp3')));
ok('settings screen: new wording, format toggle tfm MP3 <-> WAV persisted');

clear();
await cbq(alice, 'tv:0', { message_id: 90, chat: { id: 1001 }, text: 'tts' });
scr = lastOf('editMessageText', 1001);
const vb = btns(scr).filter((b) => /^tvs:/.test(b.callback_data));
// only the shown language (English, the default): Ovoz 1, 5, 9 - the buttons keep their GLOBAL index
assert.deepEqual(vb.map((b) => b.text), ['🇬🇧 Ovoz 1 ✓', '🇬🇧 Ovoz 5', '🇬🇧 Ovoz 9'], 'only English voices');
assert.deepEqual(vb.map((b) => b.callback_data), [1, 5, 9].map((i) => `tvs:${i - 1}:${hex(i).slice(0, 8)}`));
assert.ok(!btns(scr).some((b) => b.text === '1/2'), 'one page');
assert.equal(scr.params.text, tu.tts_voices_head(0, 1, 3, '🇬🇧 English'));
// switch to Russian: the voice follows (Ovoz 2, the first Russian voice)
clear();
await cbq(alice, 'tls:ru', { message_id: 90, chat: { id: 1001 }, text: 'langs' });
assert.ok(alerts().includes(tu.tts_vlang_set('🇷🇺 Русский')));
assert.equal((await db.getTtsPrefs(1001)).tts_voice, hex(2));
clear();
await cbq(alice, 'tv:0', { message_id: 90, chat: { id: 1001 }, text: 'tts' });
const vb2 = btns(lastOf('editMessageText', 1001)).filter((b) => /^tvs:/.test(b.callback_data));
assert.deepEqual(vb2.map((b) => b.text), ['🇷🇺 Ovoz 2 ✓', '🇷🇺 Ovoz 6', '🇷🇺 Ovoz 10']);
clear();
await cbq(alice, vb2[2].callback_data, { message_id: 90, chat: { id: 1001 }, text: 'voices' });   // Ovoz 10
assert.equal(vb2[2].callback_data, `tvs:9:${hex(10).slice(0, 8)}`);
assert.equal((await db.getTtsPrefs(1001)).tts_voice, hex(10));
assert.ok(alerts().includes(tu.tts_voice_set('Ovoz 10')));
assert.match(lastOf('editMessageText', 1001).params.text, /Ovoz 10/);
assert.ok(btns(lastOf('editMessageText', 1001)).some((b) => b.callback_data === 'tv:0'), 'the voice button opens the page of the current voice (within its language)');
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
assert.ok(of('answerCallbackQuery').some((l) => l.params.show_alert && l.params.text === tu.tts_voice_gone), 'a stale voice button');
await cbq(alice, 'tss:99');
assert.equal(Number((await db.getTtsPrefs(1001)).tts_speed), 1.3, 'a bad speed index changes nothing');
// the next file uses the chosen voice + speed + format (WAV -> a document)
await cbq(alice, 'tfm', { message_id: 90, chat: { id: 1001 }, text: 'tts' });
assert.equal((await db.getTtsPrefs(1001)).tts_format, 'wav');
await db.setAdmin(1001, true);   // an admin is never charged: generated at once
clear();
await msg(alice, 'yangi ovoz bilan');
assert.equal(fish.calls.at(-1).reference_id, hex(10)); assert.equal(fish.calls.at(-1).prosody.speed, 1.3); assert.equal(fish.calls.at(-1).format, 'wav');
assert.equal(of('sendAudio', 1001).length, 0);
const dA = lastOf('sendDocument', 1001);
assert.ok(dA, 'WAV generation sends a document');
assert.match(dA.params.caption, /Ovoz 10/); assert.match(dA.params.caption, /WAV/);
assert.equal(dA.files.document.filename, 'Ovoz 10 - yangi ovoz bilan.wav');
progressChecked(1001, tu, 'Ovoz 10', 1.3, 'wav', 16);
clear();
await cbq(alice, 'tt', { message_id: 91, chat: { id: 1001 }, text: 'x' });
assert.match(lastOf('editMessageText', 1001).params.text, /Bugun bepul: <b>cheksiz/);
await db.setAdmin(1001, false);
await db.setTtsPrefs(1001, { format: 'mp3' });
ok('voice picker (the shown language only, ✓, flags, global indexes) + speed picker + format save the preferences; a WAV choice is sent as a document');

// ---------- sendAudio refused -> the same bytes as a document ----------
tg.fail = { sendAudio: 400 };
clear();
const mF = await msg(frank, 'hujjat bo\'lib boradi');
tg.fail = {};
assert.equal(of('sendAudio', 6006).length, 1, 'tried as audio first');
const dF = lastOf('sendDocument', 6006);
assert.ok(dF, 'fell back to a document');
assert.equal(dF.files.document.filename, "Ovoz 1 - hujjat bo'lib boradi.mp3");
assert.equal(dF.params.reply_parameters.message_id, mF);
assert.match(dF.params.caption, /MP3/);
assert.ok(btns(dF).some((b) => /^tra:/.test(b.callback_data)), 'result buttons kept');
const jobF = await lastJob(6006);
assert.ok(jobF, 'the job stays ok'); assert.equal((await db.ttsGet(jobF.id)).file_id, dF.ret.document.file_id);
assert.ok(!of('sendMessage', 6006).some((l) => l.params.text === tu.tts_send_fail(0)), 'no failure message');
ok('sendAudio refused -> falls back to sendDocument (same name, caption, buttons)');

// ---------- nothing delivered -> refund + tts_send_fail ----------
await prep(grace); await db.creditBalance(7007, 1000, 'admin', 'test');
clear();
await msg(grace, 'h'.repeat(30));   // 20 free + 10 paid
const qG = lastOf('sendMessage', 7007);
assert.equal(qG.params.text, tu.tts_quote(30, 20, 10, 1000, 1000, 'Ovoz 1', 1, 'mp3'));
tg.fail = { sendAudio: 400, sendDocument: 400 };
clear();
await cbq(grace, btn(qG, /^ty:/).callback_data, { message_id: 86, chat: { id: 7007 }, text: 'quote' });
tg.fail = {};
assert.equal(of('sendAudio', 7007).length, 1); assert.equal(of('sendDocument', 7007).length, 1);
assert.equal(lastOf('sendMessage', 7007).params.text, tu.tts_send_fail(10));
assert.equal(await bal(7007), 1000, 'refunded');
assert.equal((await db.ttsHistory(7007)).length, 0, 'the job is not a result');
assert.equal((await core.tts.quote(7007, 0)).freeLeft, 20, 'the free characters are back too');
// 403 (the bot is blocked): no second try
tg.fail = { sendAudio: 403 };
clear();
await msg(henry, 'bloklangan');
tg.fail = {};
assert.equal(of('sendAudio', 8008).length, 1); assert.equal(of('sendDocument', 8008).length, 0, 'no document after a 403');
assert.equal(lastOf('sendMessage', 8008).params.text, tu.tts_send_fail(0));
ok('nothing delivered: refund + tts_send_fail; a 403 is not retried as a document');

// ---------- /voice, other languages ----------
clear();
await msg(eve, '/voice');
assert.match(lastOf('sendMessage', 3003).params.text, /Generate a voice from text/);
clear();
await msg(eve, 'hello there');
const aE = lastOf('sendAudio', 3003);
assert.match(aE.params.caption, /free/); assert.match(aE.params.caption, /MP3/);
assert.ok(btns(aE).some((b) => b.text === te.btn_tts_again) && btns(aE).some((b) => b.text === te.btn_tts_settings));
progressChecked(3003, te, 'Ovoz 1', 1, 'mp3', 11);
ok('/voice opens the screen; English customers get English texts');

// ---------- "🎭 Emotsiyalar": the cue guide (tem:<group>), /emotions, cues in texts (sent to Fish, not billed) ----------
{
  const ivan = U(9101, 'Ivan', 'ru'); const kate = U(9103, 'Kate'); const liam = U(9104, 'Liam');
  const groups = (l) => tagCatalog(l);
  // the TTS screen has the button and one line about emotions
  clear();
  await cbq(kate, 'tt', { message_id: 91, chat: { id: 9103 }, text: 'home' });
  const s0 = lastOf('editMessageText', 9103);
  const emoBtn = btns(s0).find((b) => b.callback_data === 'tem:0');
  assert.ok(emoBtn, 'the TTS screen has the emotions button'); assert.equal(emoBtn.text, tu.btn_tts_emo);
  assert.match(s0.params.text, /🎭 <b>Emotsiya:<\/b>/); assert.match(s0.params.text, /<code>\[happy\]<\/code>/);
  // every group in every language: <code>[tag]</code> lines, the group row with the current one marked, Mini App, back to tt
  for (const [who, lang, chat] of [[kate, 'uz', 9103], [eve, 'en', 3003], [ivan, 'ru', 9101]]) {
    const T = tr(lang); const G = groups(lang);
    assert.equal(G.length, 4);
    for (let i = 0; i < G.length; i++) {
      clear();
      await cbq(who, `tem:${i}`, { message_id: 92, chat: { id: chat }, text: 'tts' });
      const s = lastOf('editMessageText', chat);
      assert.ok(s, `${lang} group ${i} shown`);
      assert.equal(s.params.text, T.tts_emo(G[i], i, G.length));
      assert.equal(s.params.parse_mode, 'HTML');
      assert.ok([...s.params.text].length < 4096, `${lang} group ${i}: ${[...s.params.text].length} chars`);
      for (const x of G[i].tags) assert.ok(s.params.text.includes(`${x.emoji} ${esc(x.label)} — <code>[${esc(x.tag)}]</code>`), `${lang} ${x.tag} line`);
      assert.match(s.params.text, /<code>\[whispering nervously\]<\/code>/);
      const kb = s.params.reply_markup.inline_keyboard;
      assert.deepEqual(kb[0].map((b) => b.callback_data), ['tem:0', 'tem:1', 'tem:2', 'tem:3']);
      assert.ok(kb[0][i].text.endsWith('✓') && kb[0][i].style === 'success' && kb[0].filter((b) => b.style === 'success').length === 1, 'the current group is marked');
      assert.equal(kb[1][0].text, T.btn_tts_emo_app); assert.equal(kb[1][0].web_app?.url, 'https://shop.example.test/?tts=1');
      assert.deepEqual(kb.at(-1).map((b) => b.callback_data), ['tt']);
      for (const b of kb.flat()) if (b.callback_data) assert.ok(Buffer.byteLength(b.callback_data) < 64);
    }
  }
  assert.match(tu.tts_emo(groups('uz')[0], 0, 4), /<code>\[happy\] Salom! \[laughing\] Ha-ha<\/code>/);
  assert.match(tr('ru').tts_emo(groups('ru')[2], 2, 4), /Смех/);
  // a broken / out of range index: the nearest group, never a crash
  clear();
  await cbq(kate, 'tem:99', { message_id: 92, chat: { id: 9103 }, text: 'tts' });
  assert.equal(lastOf('editMessageText', 9103).params.text, tu.tts_emo(groups('uz')[3], 3, 4));
  clear();
  await cbq(kate, 'tem:x', { message_id: 92, chat: { id: 9103 }, text: 'tts' });
  assert.equal(lastOf('editMessageText', 9103).params.text, tu.tts_emo(groups('uz')[0], 0, 4));
  // /emotions: a new message with the first group; listed in the command menu while TTS is on
  clear();
  await msg(ivan, '/emotions');
  assert.equal(lastOf('sendMessage', 9101).params.text, tr('ru').tts_emo(groups('ru')[0], 0, 4));
  const cmdsUz = all.filter((l) => l.method === 'setMyCommands' && !l.params.language_code).at(-1).params.commands;
  assert.equal(cmdsUz.find((c) => c.command === 'emotions')?.description, tu.cmd_emotions);
  ok('🎭 guide: button + home line, 4 groups x uz/en/ru with <code>[tag]</code> lines, current group marked, Mini App + back, < 4096 chars, /emotions');

  // cue-only text: nothing to read -> "Matn kiriting", nothing generated
  const calls0 = fish.calls.length;
  clear();
  await msg(liam, '[happy] [break]  [laughing]');
  assert.equal(lastOf('sendMessage', 9104).params.text, tu.e_tts_empty);
  assert.equal(fish.calls.length, calls0); assert.equal(files(9104).length, 0);
  // a free text with cues: the cues go to Fish, the caption counts only the spoken characters and shows "🎭 2"
  clear();
  await msg(liam, '[whispering] salom [laughing] Ha-ha');   // spoken: "salom Ha-ha" = 11 chars
  assert.equal(fish.calls.at(-1).text, '[whispering] salom [laughing] Ha-ha', 'the cues reach Fish');
  const fl = lastOf('sendAudio', 9104);
  assert.equal(fl.params.caption, tu.tts_caption('Ovoz 1', 11, 0, Number((await lastJob(9104)).duration), 'mp3', 2));
  assert.match(fl.params.caption, /11 belgi · 🎭 2/);
  progressChecked(9104, tu, 'Ovoz 1', 1, 'mp3', 11);
  // a paid text with a cue: quoted and charged for the spoken characters only (9 free left + 21 paid)
  await db.creditBalance(9104, 100, 'admin', 'test');
  clear();
  await msg(liam, `[excited] ${'b'.repeat(30)}`);
  const lq = lastOf('sendMessage', 9104);
  assert.equal(lq.params.text, tu.tts_quote(30, 9, 21, 1000, 100, 'Ovoz 1', 1, 'mp3'));
  clear();
  await cbq(liam, btn(lq, /^ty:/).callback_data, { message_id: 93, chat: { id: 9104 }, text: 'quote' });
  assert.equal(await bal(9104), 79, 'charged 21 so\'m: the cue is free');
  assert.equal(Number((await lastJob(9104)).chars), 30);
  assert.match(lastOf('sendAudio', 9104).params.caption, /30 belgi · 🎭 1/);
  ok('cues: a cue-only text is empty, cues are sent to Fish but not counted / billed, the caption shows "🎭 N"');
}

// ---------- 🌐 voice language: green first row, language screen with counts, switching (the voice follows), filtered list ----------
{
  const saved = db.getSetting('tts_voices');
  // the admin's default ("Asosiy") is Uzbek, yet a new customer starts in English; mixed order so global != filtered indexes
  const vid = (c, i) => `${c}${String(i).padStart(2, '0')}`.padEnd(32, '0');
  const E = Array.from({ length: 10 }, (_, i) => ({ id: vid('e', i + 1), name: `E${i + 1}`, lang: 'en' }));
  const LV = [{ id: vid('a', 1), name: 'U1', lang: 'uz', default: true }, { id: vid('b', 1), name: 'R1', lang: 'ru' }, ...E.slice(0, 5),
    { id: vid('a', 2), name: 'U2', lang: 'uz' }, ...E.slice(5), { id: vid('c', 1), name: 'X1', lang: 'tr' }];
  await db.setSetting('tts_voices', JSON.stringify(LV));
  const gIx = (name) => LV.findIndex((v) => v.name === name);
  const tvsOf = (name) => `tvs:${gIx(name)}:${LV[gIx(name)].id.slice(0, 8)}`;
  const nora = U(9201, 'Nora'); const NM = { message_id: 95, chat: { id: 9201 }, text: 'tts' };
  const screen = () => lastOf('editMessageText', 9201);
  const vNames = (l) => btns(l).filter((b) => /^tvs:/.test(b.callback_data)).map((b) => b.text);
  const pf = async () => db.getTtsPrefs(9201);
  // the default: English (E1), not the admin's Uzbek "Asosiy"
  assert.equal((await core.tts.prefs(9201)).voice.name, 'E1');
  clear(); await cbq(nora, 'tt', NM);
  let s0 = screen();
  assert.equal(s0.params.text, tu.tts_home('E1', 1, 'mp3', 20, 1000, 200, 0, '🇬🇧 English'));
  assert.deepEqual(s0.params.reply_markup.inline_keyboard[0], [{ text: tu.btn_tts_vlang('🇬🇧 English'), callback_data: 'tl', style: 'success' }], 'green language row on top');
  assert.equal(tu.btn_tts_vlang('🇬🇧 English'), '🌐 Til: 🇬🇧 English');
  assert.equal(s0.params.reply_markup.inline_keyboard[1][0].callback_data, 'tv:0');
  clear(); const mN = await msg(nora, 'salom');
  assert.equal(fish.calls.at(-1).reference_id, vid('e', 1), 'generated in the English default voice');
  progressChecked(9201, tu, 'E1', 1, 'mp3', 5, mN);
  // under the file: other voices of the same language first (E2-E4), although U1 / R1 come first in the admin's list
  const fN = lastOf('sendAudio', 9201);
  assert.deepEqual(btns(fN).filter((b) => /^trv:/.test(b.callback_data)).map((b) => b.text), ['E2', 'E3', 'E4'].map((x) => tu.btn_tts_other(x)));
  assert.equal(btn(fN, /^trv:/).callback_data, `trv:${(await lastJob(9201)).id}:${gIx('E2')}:${vid('e', 2).slice(0, 8)}`, 'global index');
  // the language screen: every language that has voices with its count, the current one green ✓, back to tt
  clear(); await cbq(nora, 'tl', NM);
  let L = screen();
  assert.equal(L.params.text, tu.tts_vlang_head('🇬🇧 English'));
  const kb = L.params.reply_markup.inline_keyboard;
  assert.deepEqual(kb.map((r) => r.map((b) => b.callback_data)), [['tls:en'], ['tls:uz'], ['tls:ru'], ['tls:other'], ['tt']]);
  assert.deepEqual(kb.slice(0, 4).map((r) => r[0].text), [`${tu.btn_tts_vlang_pick('🇬🇧 English', 10)} ✓`, tu.btn_tts_vlang_pick("🇺🇿 O'zbekcha", 2), tu.btn_tts_vlang_pick('🇷🇺 Русский', 1), tu.btn_tts_vlang_pick('🌐 Boshqa', 1)]);
  assert.equal(kb[0][0].text, '🇬🇧 English · 10 ta ovoz ✓'); assert.equal(kb[1][0].text, "🇺🇿 O'zbekcha · 2 ta ovoz");
  assert.deepEqual(kb.flat().map((b) => b.style || null), ['success', null, null, null, null], 'only the current language is green');
  // the list: only English, 8 per page within the 10 English voices, global indexes, the language in the header
  clear(); await cbq(nora, 'tv:0', NM);
  L = screen();
  assert.deepEqual(vNames(L), ['🇬🇧 E1 ✓', ...[2, 3, 4, 5, 6, 7, 8].map((i) => `🇬🇧 E${i}`)]);
  assert.deepEqual(btns(L).filter((b) => /^tvs:/.test(b.callback_data)).map((b) => b.callback_data), [1, 2, 3, 4, 5, 6, 7, 8].map((i) => tvsOf(`E${i}`)));
  assert.ok(btns(L).some((b) => b.callback_data === 'tv:1') && btns(L).some((b) => b.text === '1/2'));
  assert.equal(L.params.text, tu.tts_voices_head(0, 2, 10, '🇬🇧 English')); assert.match(L.params.text, /🗣 <b>Ovozni tanlang<\/b> · 🇬🇧 English/);
  clear(); await cbq(nora, 'tv:1', NM);
  assert.deepEqual(vNames(screen()), ['🇬🇧 E9', '🇬🇧 E10']);
  assert.ok(!btns(screen()).some((b) => /U\d|R1|X1/.test(b.text)), 'no voices of other languages');
  clear(); await cbq(nora, tvsOf('E10'), NM);
  assert.equal((await pf()).tts_voice, vid('e', 10));
  assert.equal(screen().params.reply_markup.inline_keyboard[1][0].callback_data, 'tv:1', 'the voice button opens E10\'s page of the English list');
  // switch to Uzbek: the voice follows to the language's default (U1); the screen and the list follow
  clear(); await cbq(nora, 'tls:uz', NM);
  assert.ok(alerts().includes(tu.tts_vlang_set("🇺🇿 O'zbekcha")));
  assert.deepEqual([(await pf()).tts_vlang, (await pf()).tts_voice], ['uz', vid('a', 1)]);
  s0 = screen();
  assert.equal(s0.params.text, tu.tts_home('U1', 1, 'mp3', 15, 1000, 200, 0, "🇺🇿 O'zbekcha"));
  assert.equal(s0.params.reply_markup.inline_keyboard[0][0].text, tu.btn_tts_vlang("🇺🇿 O'zbekcha"));
  clear(); await cbq(nora, 'tv:0', NM);
  assert.deepEqual(vNames(screen()), ['🇺🇿 U1 ✓', '🇺🇿 U2']); assert.equal(screen().params.text, tu.tts_voices_head(0, 1, 2, "🇺🇿 O'zbekcha"));
  assert.equal(btns(screen()).find((b) => b.text === '🇺🇿 U2').callback_data, tvsOf('U2'), 'U2 keeps its global index (7)');
  // a voice already in the language stays: U2 -> tls:uz keeps U2; another language -> its first voice (no default there)
  await cbq(nora, tvsOf('U2'), NM);
  await cbq(nora, 'tls:uz', NM); assert.equal((await pf()).tts_voice, vid('a', 2));
  await cbq(nora, 'tls:ru', NM); assert.deepEqual([(await pf()).tts_vlang, (await pf()).tts_voice], ['ru', vid('b', 1)]);
  await cbq(nora, 'tls:other', NM); assert.deepEqual([(await pf()).tts_vlang, (await pf()).tts_voice], ['other', vid('c', 1)]);
  clear(); await cbq(nora, 'tv:0', NM); assert.deepEqual(vNames(screen()), ['🇹🇷 X1 ✓']);
  await cbq(nora, 'tls:en', NM); assert.deepEqual([(await pf()).tts_vlang, (await pf()).tts_voice], ['en', vid('e', 1)], 'English again: its first voice');
  // an unknown / junk language: nothing changes, the language screen again
  clear(); await cbq(nora, 'tls:xx', NM);
  assert.equal((await pf()).tts_vlang, 'en'); assert.equal(screen().params.text, tu.tts_vlang_head('🇬🇧 English'));
  // English and Russian customers: their texts
  clear(); await cbq(eve, 'tl', { message_id: 96, chat: { id: 3003 }, text: 'tts' });
  let le = lastOf('editMessageText', 3003);
  assert.equal(le.params.text, te.tts_vlang_head('🇬🇧 English'));
  assert.deepEqual(btns(le).slice(0, 4).map((b) => b.text), ['🇬🇧 English · 10 voices ✓', "🇺🇿 O'zbekcha · 2 voices", '🇷🇺 Русский · 1 voice', '🌐 Other · 1 voice']);
  clear(); await cbq(eve, 'tls:ru', { message_id: 96, chat: { id: 3003 }, text: 'tts' });
  assert.ok(alerts().includes(te.tts_vlang_set('🇷🇺 Русский')));
  le = lastOf('editMessageText', 3003);
  assert.equal(le.params.reply_markup.inline_keyboard[0][0].text, '🌐 Language: 🇷🇺 Русский'); assert.match(le.params.text, /🌐 Language: <b>🇷🇺 Русский<\/b>/);
  const olga = U(9202, 'Olga', 'ru'); const tR = tr('ru');
  clear(); await cbq(olga, 'tl', { message_id: 97, chat: { id: 9202 }, text: 'tts' });
  const lr = lastOf('editMessageText', 9202);
  assert.equal(lr.params.text, tR.tts_vlang_head('🇬🇧 English')); assert.match(lr.params.text, /Язык голоса/);
  assert.deepEqual(btns(lr).slice(0, 4).map((b) => b.text), ['🇬🇧 English · голосов: 10 ✓', "🇺🇿 O'zbekcha · голосов: 2", '🇷🇺 Русский · голосов: 1', '🌐 Другие · голосов: 1']);
  clear(); await cbq(olga, 'tv:0', { message_id: 97, chat: { id: 9202 }, text: 'tts' });
  assert.match(lastOf('editMessageText', 9202).params.text, /Выберите голос<\/b> · 🇬🇧 English/);
  // a single language: the green row is still there and offers the one option
  await db.setSetting('tts_voices', JSON.stringify(E.slice(0, 2)));
  clear(); await cbq(nora, 'tt', NM);
  assert.equal(screen().params.reply_markup.inline_keyboard[0][0].callback_data, 'tl');
  clear(); await cbq(nora, 'tl', NM);
  assert.deepEqual(screen().params.reply_markup.inline_keyboard.map((r) => r[0].callback_data), ['tls:en', 'tt']);
  for (const mk of markups) for (const b of mk.inline_keyboard.flat()) if (b.callback_data) assert.ok(Buffer.byteLength(b.callback_data) < 64, b.callback_data);
  await db.setSetting('tts_voices', saved);
  // a shared link t.me/<bot>?start=tts_uz: the voice screen with the Uzbek voices; ?start=tts keeps the saved language
  const lu = U(9203, 'LinkUz');
  clear(); await msg(lu, '/start tts_uz');
  assert.equal((await db.getTtsPrefs(9203)).tts_vlang, 'uz', 'language saved from the link');
  const ls = lastOf('sendMessage', 9203); assert.ok(ls && ls.params.text.includes("O'zbekcha") && btns(ls).some((b) => b.callback_data === 'tl'), 'the voice screen in Uzbek voices');
  assert.ok(!of('sendMessage', 9203).some((l) => /Salom|Assalomu/.test(l.params.text || '') && !btns(l).some((b) => b.callback_data === 'tl')), 'not the home menu');
  clear(); await msg(lu, '/start tts'); assert.equal((await db.getTtsPrefs(9203)).tts_vlang, 'uz', 'plain tts: language kept');
  clear(); await msg(lu, '/start tts_xx'); assert.ok(!of('sendMessage', 9203).some((l) => btns(l).some((b) => b.callback_data === 'tl')), 'unknown language: normal start');
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes('function ttsLink()') && appJs.includes('start_param') && appJs.includes('ttsVLang(tl.lang)'), 'Mini App: startapp=tts_uz opens the voices in Uzbek');
}
ok('🌐 voice language: green "Til" row on top, English default (not the admin\'s Uzbek default), screen with counts + ✓, switching (voice follows / stays), list filtered + paginated with global indexes, same-language "other voices", uz/en/ru texts');

// ---------- every callback_data the bot produced fits Telegram's 64-byte limit ----------
const datas = markups.flatMap((mk) => mk.inline_keyboard.flat()).map((b) => b.callback_data).filter(Boolean);
for (const p of ['tvs:', 'tls:', 'ty:', 'tc:', 'tra:', 'trf:', 'trv:']) assert.ok(datas.some((d) => d.startsWith(p)), `${p} seen`);
for (const d of datas) assert.ok(Buffer.byteLength(d) < 64, `callback_data too long: ${d}`);
ok(`all ${datas.length} callback_data values are < 64 bytes`);

// ---------- customers never see the old wording ----------
const shown = all.filter((l) => l.params?.chat_id !== 9001).flatMap((l) => [l.params?.text, l.params?.caption, ...btns(l).map((b) => b.text)]).filter((s) => typeof s === 'string');
for (const s of shown) assert.ok(!/Ovozlash|Ovoz yaratish|ovoz yaratish|yaratilmadi/.test(s), `old wording: ${s}`);
for (const lang of ['uz', 'en', 'ru']) {
  const T = tr(lang);
  for (const k of ['btn_tts', 'btn_tts_confirm', 'tts_home', 'tts_progress', 'tts_making', 'btn_tts_cut', 'btn_tts_again']) {
    const v = typeof T[k] === 'function' ? T[k]('Ovoz 1', 1, 'mp3', 10, 1000, 200, 0) : T[k];
    assert.ok(!/yaratish|Ovozlash/i.test(String(v)), `${lang}.${k} still says the old word`);
  }
}
assert.match(tu.btn_tts_confirm(5), /Generatsiya qilish/); assert.match(te.btn_tts_confirm(5), /Generate/); assert.match(tr('ru').btn_tts_confirm(5), /Сгенерировать/);
ok('no "Ovozlash" / "Ovoz yaratish" anywhere a customer looks; "Generatsiya qilish" / "Generate" / "Сгенерировать"');

// ---------- blocked customers get nothing ----------
await db.setBlocked(2002, true);
clear();
await msg(bob, 'blocked text');
assert.equal(log.filter((l) => l.params.chat_id === 2002).length, 0);
ok('blocked customers are ignored');

// ---------- ▶ voice samples in the voice list: listen before choosing ----------
{
  const saved = db.getSetting('tts_voices');
  await db.setSetting('tts_voices', JSON.stringify([
    { id: 'aaaaaaaa11111111aaaaaaaa11111111', name: 'Samplo', lang: 'uz', default: true, sample: 'https://cdn.fish.example/a.mp3' },
    { id: 'bbbbbbbb22222222bbbbbbbb22222222', name: 'Jim', lang: 'uz' },   // same language: both are in the (only) list
  ]));
  const sam = U(9101, 'Sam');
  clear(); await cbq(sam, 'tv:0');
  const ts = tr((await db.getUser(9101)).lang);   // the customer's own language
  const view = lastOf('editMessageText', 9101) || lastOf('sendMessage', 9101);
  const rows = view.params.reply_markup.inline_keyboard;
  assert.match(rows[0][1].callback_data, /^tvp:0:aaaaaaaa$/, '▶ next to a voice with a sample'); assert.equal(rows[0][1].text, '▶️');
  assert.equal(rows[1].length, 1, 'no ▶ without a sample');
  assert.ok(view.params.text.includes(ts.tts_voices_listen));
  // ▶ -> the sample by URL, with "choose this voice" under it; the choice itself is not changed by listening
  clear(); await cbq(sam, 'tvp:0:aaaaaaaa');
  let a1 = lastOf('sendAudio', 9101);
  assert.equal(a1.params.audio, 'https://cdn.fish.example/a.mp3'); assert.equal(a1.params.caption, ts.tts_sample_caption('Samplo'));
  assert.equal(btns(a1)[0].callback_data, 'tvs:0:aaaaaaaa'); assert.equal(btns(a1)[0].text, ts.btn_tts_pick('Samplo'));
  const sKey = `tts-sample:aaaaaaaa11111111aaaaaaaa11111111:${crypto.createHash('sha1').update('https://cdn.fish.example/a.mp3').digest('hex').slice(0, 12)}`;
  assert.equal(db.getCache(sKey), a1.ret.audio.file_id, 'file_id cached for this very sample link (a new sample = a new file)');
  // the next listener gets the cached file at once
  clear(); await cbq(U(9102, 'Tom'), 'tvp:0:aaaaaaaa');
  assert.equal(lastOf('sendAudio', 9102).params.audio, a1.ret.audio.file_id);
  // a voice without a sample -> an alert, nothing sent
  clear(); await cbq(sam, 'tvp:1:bbbbbbbb');
  assert.equal(of('sendAudio').length, 0); assert.ok(alerts().includes(ts.tts_no_sample));
  // "choose this voice" under the sample
  clear(); await cbq(sam, 'tvs:0:aaaaaaaa', { message_id: a1.ret.message_id, chat: { id: 9101 }, caption: 'x', audio: {} });
  assert.equal((await db.getTtsPrefs(9101)).tts_voice, 'aaaaaaaa11111111aaaaaaaa11111111');
  await db.setSetting('tts_voices', saved);
}
ok('▶ voice samples: listed next to voices that have one, sent by URL with a "choose" button, cached file_id reused, alert without a sample');

console.log(`\nALL ${n} TTS BOT CHECKS PASSED`);
process.exit(0);
