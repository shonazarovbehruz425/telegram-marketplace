// End-to-end bot logic test: real bot + core + db (PGlite), fake Telegram. Usage: node scripts/test-bot.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';
import { TABLES } from '../src/i18n.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn);

const log = [];
const allHtml = [];
const allMarkups = [];
const tg = {
  call: async (method, params = {}, files) => {
    log.push({ method, params, files: !!files });
    if (params.reply_markup?.inline_keyboard) allMarkups.push(params.reply_markup);
    if (params.parse_mode === 'HTML') allHtml.push(String(params.text ?? params.caption ?? ''));
    if (method === 'getMe') return { username: 'testbot' };
    if (method === 'getChatMember' && globalThis.__member) return globalThis.__member(params);   // referral tests decide who is a channel member
    if (method === 'sendVideo') return { message_id: 1, video: { file_id: 'vid_' + params.chat_id } };
    if (method === 'sendDocument') return { message_id: 1, document: { file_id: 'doc_' + params.chat_id } };
    if (method === 'editMessageMedia') return globalThis.__failEdit ? null : { message_id: params.message_id, document: { file_id: 'edoc_' + params.chat_id } };
    if (method === 'createInvoiceLink') return 'https://t.me/$inv';
    return { message_id: 1 };
  },
};
const env = { BOT_TOKEN: '1:test', ADMIN_IDS: '9001', PUBLIC_URL: 'https://example.test', MENU_PACE_MS: '0' };
const core = createCore({ db, tg, env, root });
await core.init();
const bot = createBot({ db, tg, core, env });
await bot.init();

const sent = (to, re) => log.some((l) => l.params.chat_id === to && re.test(`${l.params.text || ''}${l.params.caption || ''}`));
const clear = () => (log.length = 0);
let uid = 0;
const U = (id, name, username) => ({ id, first_name: name, username, is_bot: false });
// every test customer starts with Uzbek already chosen (the language picker has its own test at the end)
const fresh = new Set(); const seenU = new Set();
const prep = async (from) => { if (seenU.has(from.id) || fresh.has(from.id)) return; seenU.add(from.id); await db.touchUser(from); await db.setLang(from.id, 'uz'); };
const msg = async (from, text, extra = {}) => { await prep(from); return msgRaw(from, text, extra); };
const msgRaw = (from, text, extra = {}) => bot.handle({ update_id: ++uid, message: { message_id: uid, chat: { id: from.id, type: 'private' }, from, text, ...extra } });
const cbq = async (from, data, message = { message_id: 5, chat: { id: from.id }, text: 'x' }) => { await prep(from); return cbqRaw(from, data, message); };
const cbqRaw = (from, data, message = { message_id: 5, chat: { id: from.id }, text: 'x' }) => bot.handle({ update_id: ++uid, callback_query: { id: 'c' + uid, from, data, message } });
let n = 0;
const ok = (s) => console.log(`ok ${++n} ${s}`);

const alice = U(1001, 'Alice', 'alice');
const bob = U(2002, 'Bob', 'bob');
const admin = U(9001, 'Admin', 'boss');

// 1. alice starts, is new -> welcome, NO phone prompt
await msg(alice, '/start');
assert.ok(sent(1001, /Salom/));
assert.ok(!log.some((l) => l.params.reply_markup?.keyboard?.[0]?.[0]?.request_contact), 'phone is never requested on /start');
ok('/start welcomes and does not ask for phone');

// 2. contact sharing: own contact saved, foreign contact refused
clear();
await msg(alice, '', { contact: { user_id: 1001, phone_number: '998 90 123-45-67' } });
assert.equal((await db.getUser(1001)).phone, '+998901234567');
assert.ok(sent(1001, /Raqamingiz saqlandi/));
clear();
await msg(alice, '', { contact: { user_id: 555, phone_number: '998901111111' } });
assert.ok(sent(1001, /o'z raqamingizni/));
assert.equal((await db.getUser(1001)).phone, '+998901234567');
ok('phone saved only for own contact');

// 3. profile shows referral link
clear();
await msg(alice, '/profile');
const code = (await db.getUser(1001)).referral_code;
assert.ok(sent(1001, new RegExp(`start=ref_${code}`)), 'referral link in profile');
assert.ok(sent(1001, /\+998901234567/));
ok('/profile shows phone, balance and referral link');

// 3b. "Xaridlarim" edits the current message instead of sending a new one
clear();
await cbq(alice, 'my', { message_id: 77, chat: { id: 1001 }, text: 'menu' });
assert.ok(log.some((l) => l.method === 'editMessageText' && l.params.message_id === 77 && /Xaridlaringiz/.test(l.params.text)), 'edited in place');
assert.ok(!log.some((l) => l.method === 'sendMessage'), 'no new message');
assert.ok(log.find((l) => l.method === 'editMessageText').params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'home'));
clear();
await cbq(alice, 'my:pf', { message_id: 78, chat: { id: 1001 }, text: 'profile' });
assert.ok(log.find((l) => l.method === 'editMessageText').params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'pf'), 'back goes to the profile');
ok('Xaridlarim edits in place (back -> home / profile)');

// 3c. "Plagin nima?" explains what a plugin is, in place, with back + catalog buttons
{
  clear();
  await msg(alice, '/start');
  const home = log.find((l) => l.method === 'sendMessage' && /Salom/.test(l.params.text || ''));
  assert.ok(home.params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'about' && /Plagin nima/.test(b.text)), 'home has the "Plagin nima?" button');
  clear();
  await cbq(alice, 'about', { message_id: 91, chat: { id: 1001 }, text: 'menu' });
  const ed = log.find((l) => l.method === 'editMessageText' && l.params.message_id === 91);
  assert.ok(ed, 'edited in place');
  for (const must of [/Plagin nima\?/, /AI agent/, /bitta buyruq/, /INSTALL\.md/, /namuna videosi/, /Xaridlarim/]) assert.match(ed.params.text, must);
  const kb = ed.params.reply_markup.inline_keyboard.flat();
  assert.ok(kb.some((b) => b.callback_data === 'cs:about') && kb.some((b) => b.callback_data === 'home'));
  clear();
  await msg(alice, '/about');
  assert.ok(sent(1001, /Plagin nima\?/));
  ok('"Plagin nima?" button + /about explain what a plugin is');
}

// 3d. purchases list: pressing a plugin edits THAT message into the file (no new message)
{
  const bought = await db.userPaid(1001);
  if (!bought.length) { const oid = await db.createOrder(1001, 'polystory', 'grant', 0, 'XTR', 'pending'); await core.completeOrder(oid, null); }
  const mine = (await db.userPaid(1001))[0];
  clear();
  await cbq(alice, 'my', { message_id: 120, chat: { id: 1001 }, text: 'menu' });
  const list = log.find((l) => l.method === 'editMessageText' && l.params.message_id === 120);
  assert.ok(list.params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === `dm:${mine.id}`), 'list buttons edit in place');
  clear();
  await cbq(alice, `dm:${mine.id}`, { message_id: 120, chat: { id: 1001 }, text: 'list' });
  const em = log.find((l) => l.method === 'editMessageMedia');
  assert.ok(em && em.params.message_id === 120 && em.params.media.type === 'document', 'the list message becomes the file');
  assert.match(em.params.media.caption, /To'lov qabul qilindi/);
  assert.ok(em.params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'mb'), 'back button on the file card');
  assert.ok(!log.some((l) => l.method === 'sendDocument' || l.method === 'sendMessage'), 'no new message was sent');
  // back from the file card: it is replaced by a fresh list
  clear();
  await cbq(alice, 'mb', { message_id: 120, chat: { id: 1001 }, document: { file_id: 'x' } });
  assert.ok(log.some((l) => l.method === 'deleteMessage' && l.params.message_id === 120));
  assert.ok(sent(1001, /Xaridlaringiz/));
  // if Telegram refuses to edit, the file is still delivered as a new message
  globalThis.__failEdit = true; clear();
  await cbq(alice, `dm:${mine.id}`, { message_id: 121, chat: { id: 1001 }, text: 'list' });
  globalThis.__failEdit = false;
  assert.ok(log.some((l) => l.method === 'sendDocument' && l.params.chat_id === 1001), 'fallback: new message with the file');
  ok('Xaridlarim: plugin button edits the list message into the file; fallback to a new message');
}

// 3e. the catalog's back button returns to where the customer came from (the file card)
{
  const mine = (await db.userPaid(1001))[0];
  clear();
  await cbq(alice, `dm:${mine.id}`, { message_id: 130, chat: { id: 1001 }, text: 'list' });
  const card = log.find((l) => l.method === 'editMessageMedia');
  const toCat = card.params.reply_markup.inline_keyboard.flat().find((b) => /^(cs|pg:0)/.test(b.callback_data));
  assert.equal(toCat.callback_data, `cs:dm:${mine.id}`, 'the Katalog button of a delivery opens the section chooser, with a return address');
  clear();
  await cbq(alice, toCat.callback_data, { message_id: 130, chat: { id: 1001 }, document: { file_id: 'f' } });
  const chooser = log.find((l) => l.method === 'sendMessage' && /Bo'limni tanlang/.test(l.params.text || ''));
  assert.ok(chooser, 'chooser (the file card stays, the chooser is a new message)');
  const chKb = chooser.params.reply_markup.inline_keyboard.flat();
  assert.ok(chKb.some((b) => b.callback_data === `dm:${mine.id}` && /Orqaga/.test(b.text)), 'chooser back -> the file card');
  const toPlugins = chKb.find((b) => /^pg:0/.test(b.callback_data));
  assert.equal(toPlugins.callback_data, `pg:0:cs:dm:${mine.id}`, 'plugin list opened from the chooser remembers the chain');
  clear();
  await cbq(alice, toPlugins.callback_data, { message_id: 131, chat: { id: 1001 }, text: 'chooser' });
  const cat2 = log.find((l) => l.method === 'editMessageText' && /katalogi/.test(l.params.text || ''));
  const kb2 = cat2.params.reply_markup.inline_keyboard.flat();
  assert.ok(kb2.some((b) => b.callback_data === `cs:dm:${mine.id}` && /Orqaga/.test(b.text)), 'catalog back -> the chooser (which leads back to the file card)');
  assert.ok(!kb2.some((b) => b.callback_data === 'home'), 'not the main menu');
  assert.ok(kb2.filter((b) => /^p:/.test(b.callback_data)).every((b) => b.callback_data.endsWith(`:cs:dm:${mine.id}`)), 'product buttons keep the return address');
  // product card inside that catalog: its back goes to the catalog page, which still remembers the origin
  clear();
  await cbq(alice, kb2.find((b) => /^p:/.test(b.callback_data)).callback_data, { message_id: 131, chat: { id: 1001 }, text: 'cat' });
  const prod = log.find((l) => l.method === 'sendVideo');
  assert.ok(prod.params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === `pg:0:cs:dm:${mine.id}`), 'product back keeps the chain');
  // pagination keeps it too; forged return addresses are ignored
  const nextBtn = kb2.find((b) => /^pg:1/.test(b.callback_data));
  assert.equal(nextBtn.style, 'danger', 'page arrows are red');
  assert.equal(nextBtn.callback_data, `pg:1:cs:dm:${mine.id}`);
  clear();
  await cbq(alice, 'pg:0:evil:payload', { message_id: 132, chat: { id: 1001 }, text: 'cat' });
  assert.ok(log.find((l) => l.method === 'editMessageText').params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'home'), 'unknown return address -> main menu');
  // coming back converts the catalog message into the file card again
  clear();
  await cbq(alice, `dm:${mine.id}`, { message_id: 133, chat: { id: 1001 }, text: 'catalog' });
  assert.ok(log.some((l) => l.method === 'editMessageMedia' && l.params.message_id === 133), 'catalog message becomes the file card again');
  ok('catalog opened from the file card returns to the file card (chain kept through pages and products)');
}

// 4. bob joins via alice's link -> alice notified
clear();
await msg(bob, `/start ref_${code}`);
assert.equal((await db.getUser(2002)).referred_by, 1001);
assert.ok(sent(1001, /Yangi do'st qo'shildi/));
ok('/start ref_CODE attaches inviter and notifies');

// 5. catalog: section chooser first, then the plugin list; product card (video) + back buttons
clear();
await msg(bob, '/catalog');
{
  const ch = log.find((l) => l.method === 'sendMessage' && /Bo'limni tanlang/.test(l.params.text));
  assert.ok(ch, '/catalog opens the section chooser');
  const cb = ch.params.reply_markup.inline_keyboard.flat();
  assert.ok(cb.some((b) => b.callback_data === 'pg:0:cs' && /^🧩 Plaginlar \(\d+\)$/.test(b.text)), 'chooser offers the plugin list with a count');
  assert.ok(cb.some((b) => b.callback_data === 'sl:program:0:cs') && cb.some((b) => b.callback_data === 'sl:ai:0:cs'), 'chooser offers programs and AI subscriptions');
  assert.ok(cb.some((b) => b.callback_data === 'home'), 'chooser back -> home');
}
clear();
await cbq(bob, 'pg:0:cs', { message_id: 5, chat: { id: 2002 }, text: 'chooser' });
const cat = log.find((l) => l.method === 'editMessageText' && /katalogi/.test(l.params.text));
assert.ok(cat, 'plugin list opened from the chooser');
const flat = cat.params.reply_markup.inline_keyboard.flat();
assert.ok(flat.some((b) => b.callback_data === 'cs' && /Orqaga/.test(b.text)) && !flat.some((b) => b.callback_data === 'home'), 'back from the plugin list -> chooser');
assert.ok(flat.filter((b) => /^p:/.test(b.callback_data)).length === 8, '8 products per page');
clear();
await cbq(bob, 'p:stickman-studio');
const card = log.find((l) => l.method === 'sendVideo');
assert.ok(card, 'video card sent');
assert.ok(card.params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'pg:0' && /Orqaga/.test(b.text)), 'back from card');
assert.ok(!card.params.reply_markup.inline_keyboard.flat().some((b) => /^bb:/.test(b.callback_data)), 'no balance button without balance');
ok('catalog, product card, back buttons');

// 5b. green = on sale, red = not on sale
{
  const btns = cat.params.reply_markup.inline_keyboard.flat().filter((b) => /^p:/.test(b.callback_data));
  assert.ok(btns.every((b) => b.style === 'success'), 'on-sale items are green');
  await db.setActive('voxeltale', false);
  clear();
  await cbq(bob, 'pg:0', { message_id: 5, chat: { id: 2002 }, text: 'x' });
  const edited = log.find((l) => l.method === 'editMessageText');
  const flatB = edited.params.reply_markup.inline_keyboard.flat();
  const red = flatB.find((b) => /^na:voxeltale/.test(b.callback_data));
  assert.ok(red && red.style === 'danger' && /sotuvda yo'q/.test(red.text), 'hidden product is red');
  assert.ok(!flatB.some((b) => b.callback_data === 'p:voxeltale'));
  clear();
  await cbq(bob, 'na:voxeltale');
  assert.ok(log.some((l) => l.method === 'answerCallbackQuery' && l.params.show_alert && /sotuvda yo'q/.test(l.params.text)));
  await db.setActive('voxeltale', true);
  ok('catalog: green on sale, red when not on sale (alert on tap)');
}

// 5c. tg client retries without `style` if Telegram rejects it
{
  const { createTg } = await import('../src/tg.mjs');
  const real = globalThis.fetch; const bodies = [];
  globalThis.fetch = async (u, o) => { bodies.push(String(o.body)); const first = bodies.length === 1;
    return { json: async () => (first ? { ok: false, error_code: 400, description: "Bad Request: can't parse inline keyboard button: unknown field style" } : { ok: true, result: { message_id: 1 } }) }; };
  const r = await createTg('1:x').call('sendMessage', { chat_id: 1, text: 'hi', reply_markup: { inline_keyboard: [[{ text: 'a', callback_data: 'b', style: 'success' }]] } });
  globalThis.fetch = real;
  assert.equal(r.message_id, 1); assert.equal(bodies.length, 2);
  assert.ok(/style/.test(bodies[0]) && !/style/.test(bodies[1]));
  ok('style rejected by Telegram -> retried without style');
}

// 5d. Telegram unreachable (Render deploy: "fetch failed" ETIMEDOUT) -> retried; errors after the request went out are not (no double send)
{
  const { createTg, isConnectError } = await import('../src/tg.mjs');
  const netErr = (code, multi = false) => Object.assign(new TypeError('fetch failed'), { cause: multi ? Object.assign(new AggregateError([Object.assign(new Error('x'), { code }), Object.assign(new Error('y'), { code })]), { code }) : Object.assign(new Error(code), { code }) });
  assert.equal(isConnectError(netErr('ETIMEDOUT', true)), true); assert.equal(isConnectError(netErr('ECONNRESET')), false); assert.equal(isConnectError(new Error('x')), false);
  let n = 0;
  const flaky = async () => { n++; if (n < 3) throw netErr('ETIMEDOUT', true); return { json: async () => ({ ok: true, result: { id: 1, username: 'b' } }) }; };
  const me = await createTg('1:x', { fetchImpl: flaky, retryDelay: 1 }).call('getMe');
  assert.equal(me.username, 'b'); assert.equal(n, 3, 'two timeouts, then success');
  n = 0;
  const reset = async () => { n++; throw netErr('ECONNRESET'); };
  await assert.rejects(createTg('1:x', { fetchImpl: reset, retryDelay: 1 }).call('sendMessage', { chat_id: 1, text: 'x' }));
  assert.equal(n, 1, 'a reset after sending is not retried (the message may have been sent)');
  n = 0;
  const down = async () => { n++; throw netErr('ETIMEDOUT', true); };
  await assert.rejects(createTg('1:x', { fetchImpl: down, retryDelay: 1 }).call('getMe'), /fetch failed/);
  assert.equal(n, 4, 'gives up after 3 retries');
  ok('Telegram unreachable: connection errors retried 3 times, errors after sending never');
}

// 5d. product card shows the video type and format
{
  clear();
  await cbq(bob, 'p:casefile-video', { message_id: 140, chat: { id: 2002 }, text: 'cat' });
  const v = log.find((l) => l.method === 'sendVideo');
  assert.match(v.params.caption, /Long video/);
  clear();
  await cbq(bob, 'p:reelforge', { message_id: 141, chat: { id: 2002 }, text: 'cat' });
  assert.match(log.find((l) => l.method === 'sendVideo').params.caption, /Shorts/);
  ok('product card caption shows the video type (Long / Shorts)');
}

// 6. Stars purchase by bob via successful_payment -> delivered; alice gets NO so'm commission (referral v2 pays Stars when the friend joins the channels)
clear();
await cbq(bob, 'bs:stickman-studio', { message_id: 6, chat: { id: 2002 }, video: {} });
const inv = log.find((l) => l.method === 'sendInvoice');
assert.ok(inv && inv.params.currency === 'XTR' && inv.params.prices[0].amount === 500);
const orderId = Number(/^o:(\d+)$/.exec(inv.params.payload)[1]);
clear();
await bot.handle({ update_id: ++uid, pre_checkout_query: { id: 'pq', from: bob, currency: 'XTR', total_amount: 500, invoice_payload: `o:${orderId}` } });
assert.equal(log.find((l) => l.method === 'answerPreCheckoutQuery').params.ok, true);
clear();
await msg(bob, '', { successful_payment: { invoice_payload: `o:${orderId}`, telegram_payment_charge_id: 'ch_1' } });
assert.ok(sent(2002, /To'lov qabul qilindi/), 'delivered to buyer');
assert.ok(!sent(1001, /Referal bonus/), 'no referral-bonus message after a purchase any more');
assert.equal((await db.getUser(1001)).balance_uzs, 0);
assert.ok(sent(9001, /Yangi sotuv/), 'admin notified');
ok('stars payment -> delivery, admin alert, no so\'m referral bonus');

// 7. tampered pre-checkout is rejected
clear();
await bot.handle({ update_id: ++uid, pre_checkout_query: { id: 'pq2', from: bob, currency: 'XTR', total_amount: 1, invoice_payload: `o:${orderId}` } });
assert.equal(log.find((l) => l.method === 'answerPreCheckoutQuery').params.ok, false);
ok('wrong amount / already-paid pre-checkout rejected');

// 8. admin tops up alice; alice buys with balance
clear();
await msg(admin, '/addbalance 1001 150000 test');
assert.equal((await db.getUser(1001)).balance_uzs, 150000);
clear();
await cbq(alice, 'p:stickman-studio');
const aliceCard = log.find((l) => l.method === 'sendVideo');
assert.ok(aliceCard.params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'bb:stickman-studio'), 'balance button visible');
clear();
await cbq(alice, 'bb:stickman-studio', { message_id: 7, chat: { id: 1001 }, video: {} });
assert.equal((await db.getUser(1001)).balance_uzs, 50000);
assert.ok(sent(1001, /To'lov qabul qilindi/));
clear();
await cbq(alice, 'bb:stickman-studio', { message_id: 7, chat: { id: 1001 }, video: {} });
assert.ok(log.some((l) => l.method === 'answerCallbackQuery' && /allaqachon/.test(l.params.text)), 'second purchase blocked');
ok('balance purchase debits balance once');

// 9. card flow: receipt -> admin approve -> delivered
await msg(admin, '/setcard Karta: 8600 0000 0000 0000');
clear();
await cbq(bob, 'bc:lowpoly-studio');
assert.ok(sent(2002, /Karta orqali/));
clear();
await msg(bob, '', { photo: [{ file_id: 'ph1' }] });
const review = log.find((l) => l.method === 'sendPhoto' && l.params.chat_id === 9001);
assert.ok(review, 'receipt forwarded to admin');
const apId = review.params.reply_markup.inline_keyboard[0][0].callback_data;
clear();
await cbq(admin, apId, { message_id: 9, chat: { id: 9001 }, caption: 'c', photo: [{}] });
assert.ok(sent(2002, /To'lov qabul qilindi/), 'delivered after approval');
assert.equal((await db.paidOrderFor(2002, 'lowpoly-studio')).status, 'paid');
// bob was referred by alice -> alice's so'm balance does not move (no 10 % commission any more)
assert.equal((await db.getUser(1001)).balance_uzs, 50000);
ok('card receipt -> admin approval -> delivery, no so\'m referral bonus');

// 10. admin /user and non-admin cannot use admin commands
clear();
await msg(admin, '/user 1001');
assert.ok(sent(9001, /Alice[\s\S]*998901234567/));
clear();
await msg(bob, '/addbalance 2002 999999');
assert.equal((await db.getUser(2002)).balance_uzs, 0);
ok('admin /user works, non-admin blocked');

// 10b. unique payment IDs + 2-hour payment window
{
  const dave = U(4004, 'Dave', 'dave');
  await msg(dave, '/start');
  clear();
  await cbq(dave, 'bc:geomap-video');
  const instr = log.find((l) => /Karta orqali/.test(l.params.text || ''));
  const cardPid = /<code>(P-[A-HJ-NP-Z2-9]{8})<\/code>/.exec(instr.params.text)[1];
  assert.match(instr.params.text, /2 soat/); assert.match(instr.params.text, /avtomatik bekor/);
  const cardOrder = await db.latestAwaiting(4004);
  assert.equal(cardOrder.public_id, cardPid);
  clear();
  await cbq(dave, 'bs:geoglobe', { message_id: 8, chat: { id: 4004 }, video: {} });
  const inv2 = log.find((l) => l.method === 'sendInvoice');
  const starsOrder = await db.getOrder(Number(/^o:(\d+)$/.exec(inv2.params.payload)[1]));
  assert.ok(inv2.params.description.includes(starsOrder.public_id) && /soat/.test(inv2.params.description), 'invoice shows the payment ID and the 2h window');
  assert.notEqual(starsOrder.public_id, cardPid, 'every payment has its own ID');

  // nothing is cancelled while the window is open; a receipt under review is never auto-cancelled
  const rv = await db.createOrder(1001, 'reelforge', 'card', 300000, 'UZS', 'awaiting_receipt');
  await db.setReceipt(rv, 'r', 'photo');
  assert.equal((await core.sweepExpired()).length, 0);
  await conn.query(`UPDATE orders SET created_at = now() - interval '2 hours 5 minutes' WHERE user_id IN (4004, 1001) AND status IN ('pending','awaiting_receipt','review')`);
  clear();
  const cancelled = await core.sweepExpired();
  assert.equal(cancelled.length, 2, 'only the two unpaid orders are cancelled');
  assert.equal((await db.getOrder(rv)).status, 'review', 'receipt under review is kept');
  assert.equal((await db.getOrder(cardOrder.id)).status, 'cancelled');
  const note = log.filter((l) => l.params.chat_id === 4004 && /Buyurtma bekor qilindi/.test(l.params.text || ''));
  assert.equal(note.length, 2, 'customer is told about each cancellation');
  assert.ok(note.some((l) => l.params.text.includes(cardPid)) && note.some((l) => l.params.text.includes(starsOrder.public_id)));
  assert.ok(note[0].params.reply_markup.inline_keyboard.flat().some((b) => /^p:/.test(b.callback_data)), 'reorder button');

  // paying a cancelled Stars invoice is refused with a clear message
  clear();
  await bot.handle({ update_id: ++uid, pre_checkout_query: { id: 'pq9', from: dave, currency: 'XTR', total_amount: starsOrder.amount, invoice_payload: `o:${starsOrder.id}` } });
  const pc = log.find((l) => l.method === 'answerPreCheckoutQuery');
  assert.equal(pc.params.ok, false); assert.match(pc.params.error_message, /bekor qilingan/);

  // a receipt for the cancelled order is explained, not silently accepted
  clear();
  await msg(dave, '', { photo: [{ file_id: 'late' }] });
  assert.ok(sent(4004, /bekor qilingan[\s\S]*admin bilan/), 'late receipt explained');

  // coming back restarts the window; receipt may name the payment ID in its caption
  await cbq(dave, 'bc:geomap-video');
  const again = await db.latestAwaiting(4004);
  assert.notEqual(again.public_id, cardPid, 'a cancelled order is never reused');
  await conn.query(`UPDATE orders SET created_at = now() - interval '1 hour 58 minutes' WHERE id = ${again.id}`);
  await cbq(dave, 'bc:geomap-video');
  assert.equal((await db.latestAwaiting(4004)).id, again.id, 'open order is reused');
  const age = (await conn.query(`SELECT extract(epoch from now() - created_at)::int AS s FROM orders WHERE id = ${again.id}`))[0].s;
  assert.ok(age < 60, 'window restarted on return');
  clear();
  await msg(dave, '', { photo: [{ file_id: 'ph9' }], caption: `to'lov ${again.public_id}` });
  assert.ok(sent(9001, new RegExp(again.public_id)), 'admin sees the payment ID on the receipt');
  ok('unique payment IDs; 2h expiry cancels, notifies customer, blocks late payment');
}

// 11. blocked users are ignored
await msg(admin, '/ban 2002');
clear();
await msg(bob, '/start');
assert.equal(log.length, 0);
ok('blocked user ignored');



// ---------- Stars wallet: top-up, pay from wallet, refunds, idempotency ----------
{
  const eve = U(5005, 'Eve', 'eve');
  await msg(eve, '/start'); clear();
  await msg(eve, '/topup');
  assert.ok(sent(5005, /Stars hisobini to'ldirish/), 'topup menu');
  clear(); await cbq(eve, 'tu:100');
  const inv = log.find((l) => l.method === 'sendInvoice');
  assert.equal(inv.params.payload, 't:5005:100'); assert.equal(inv.params.currency, 'XTR'); assert.equal(inv.params.prices[0].amount, 100);
  clear(); await msg(eve, '/topup 5');
  assert.ok(!log.some((l) => l.method === 'sendInvoice') && sent(5005, /gacha butun son/), 'amount below the minimum is refused');
  // pre-checkout: only own, exact amount
  const pre = async (from, payload, amount) => { clear(); await bot.handle({ update_id: ++uid, pre_checkout_query: { id: 'tq' + uid, from, currency: 'XTR', total_amount: amount, invoice_payload: payload } }); return log.find((l) => l.method === 'answerPreCheckoutQuery').params.ok; };
  assert.equal(await pre(eve, 't:5005:100', 100), true);
  assert.equal(await pre(eve, 't:5005:100', 99), false, 'amount mismatch');
  assert.equal(await pre(bob, 't:5005:100', 100), false, "somebody else's invoice");
  // payment credits the wallet exactly once
  clear();
  const pay = () => msg(eve, '', { successful_payment: { invoice_payload: 't:5005:100', telegram_payment_charge_id: 'tch_1', currency: 'XTR', total_amount: 100 } });
  await pay(); await pay();
  assert.equal(await db.starsBalance(5005), 100, 'credited once, duplicate charge ignored');
  assert.ok(sent(5005, /\+100 ⭐/) && sent(9001, /Hisob to'ldirildi/));
  await msg(eve, '/profile');
  assert.ok(sent(5005, /Stars hisob: 100/), 'profile shows the Stars wallet');
  // forged payload (other user / wrong amount) never credits
  await msg(eve, '', { successful_payment: { invoice_payload: 't:5005:100', telegram_payment_charge_id: 'tch_x', currency: 'XTR', total_amount: 5 } });
  await msg(eve, '', { successful_payment: { invoice_payload: 't:9999:100', telegram_payment_charge_id: 'tch_y', currency: 'XTR', total_amount: 100 } });
  assert.equal(await db.starsBalance(5005), 100);
  // buy a 500-star plugin: not enough -> refused; add stars -> works, order is a paid wallet order
  const prod = core.products().find((p) => p.price_stars > 100 && p.available);
  clear(); await cbq(eve, `bw:${prod.id}`);
  assert.ok(log.some((l) => l.method === 'answerCallbackQuery' && /yetarli emas/.test(l.params.text || '')));
  await db.creditStars(5005, prod.price_stars, 'admin', 'test');
  clear(); await cbq(eve, `bw:${prod.id}`);
  assert.equal(await db.starsBalance(5005), 100, 'wallet debited by the price');
  const po = await db.paidOrderFor(5005, prod.id);
  assert.ok(po && po.method === 'balance' && po.currency === 'XTR' && po.amount === prod.price_stars);
  assert.ok(log.some((l) => l.method === 'sendDocument' && l.params.chat_id === 5005), 'file delivered');
  clear(); await cbq(eve, `bw:${prod.id}`);
  assert.ok(log.some((l) => l.method === 'answerCallbackQuery' && /allaqachon/.test(l.params.text || '')), 'cannot buy twice');
  // admin refund of a wallet order returns the Stars
  clear(); await msg(admin, `/refund ${po.id}`);
  assert.equal(await db.starsBalance(5005), 100 + prod.price_stars);
  // ledger rows carry the currency and the charge id
  const hist = await db.balanceHistory(5005, 10);
  assert.ok(hist.some((h) => h.type === 'topup' && h.currency === 'XTR') && hist.every((h) => h.currency === 'XTR'));
  // admin /addstars
  clear(); await msg(admin, '/addstars 5005 -50 korreksiya');
  assert.equal(await db.starsBalance(5005), 50 + prod.price_stars);
  clear(); await msg(admin, `/addstars 5005 -${50 + prod.price_stars + 1}`);
  assert.equal(await db.starsBalance(5005), 50 + prod.price_stars, 'wallet can never go negative');
  ok('Stars wallet: top-up invoice, validation, idempotent credit, pay from wallet, refund, /addstars');
}

// ---------- promo codes in the bot ----------
{
  const pat = U(6006, 'Pat', 'pat');
  await msg(pat, '/start');
  await conn.query(`INSERT INTO promo_codes (code, stars, uzs, max_uses) VALUES ('BOTPROMO', 30, 5000, 1)`);
  clear(); await msg(pat, '/promo nonsense1');
  assert.ok(sent(6006, /topilmadi/), 'unknown code');
  clear(); await cbq(pat, 'pm');
  assert.ok(sent(6006, /Promokodni shu chatga yozib/), 'prompt shown');
  clear(); await msg(pat, 'botpromo');   // plain text right after the button
  assert.ok(sent(6006, /Promokod qabul qilindi/) && sent(6006, /30 ⭐ \+ 5 000 so'm/));
  assert.equal(await db.starsBalance(6006), 30); assert.equal((await db.getUser(6006)).balance_uzs, 5000);
  clear(); await msg(pat, '/promo BOTPROMO');
  assert.ok(sent(6006, /allaqachon ishlatgansiz/));
  const pam = U(6007, 'Pam', 'pam'); await msg(pam, '/start'); clear();
  await msg(pam, '/start promo_BOTPROMO');
  assert.ok(sent(6007, /limiti tugagan/), 'deep link + exhausted');
  clear(); await msg(pam, 'just chatting');   // not waiting for a code -> normal text, no promo attempt
  assert.ok(!sent(6007, /Promokod/));
  ok('promo codes in the bot: /promo, button + text, deep link, errors');
}

// ---------- languages: picker on first /start, chat + Mini App follow the choice, /lang switch ----------
{
  const lia = U(7007, 'Lia', 'lia'); fresh.add(7007);
  clear(); await msgRaw(lia, '/start');
  const pick = log.find((l) => l.method === 'sendMessage' && l.params.chat_id === 7007);
  assert.ok(/Tilni tanlang/.test(pick.params.text) && /Choose your language/.test(pick.params.text) && /Выберите язык/.test(pick.params.text), 'trilingual title');
  const btns = pick.params.reply_markup.inline_keyboard.flat().map((b) => b.text);
  assert.deepEqual(btns, ["🇺🇿 O'zbekcha", '🇬🇧 English', '🇷🇺 Русский'], 'three languages with flags');
  assert.ok(!sent(7007, /Salom|Hi,|Привет/), 'no home screen before choosing');
  assert.equal((await db.getUser(7007)).lang_chosen, false);
  clear(); await cbqRaw(lia, 'ls:en', { message_id: 9, chat: { id: 7007 }, text: 'x' });
  assert.equal((await db.getUser(7007)).lang, 'en'); assert.equal((await db.getUser(7007)).lang_chosen, true);
  assert.ok(sent(7007, /Hi, <b>Lia<\/b>/), 'home in English right after choosing');
  assert.ok(log.some((l) => l.method === 'setChatMenuButton' && l.params.chat_id === 7007 && /Shop/.test(l.params.menu_button.text)), 'menu button in English');
  clear(); await msgRaw(lia, '/start');
  assert.ok(sent(7007, /Hi, <b>Lia/) && !log.some((l) => /Tilni tanlang/.test(l.params.text || '')), 'chosen once, never asked again');
  clear(); await msgRaw(lia, '/profile'); assert.ok(sent(7007, /Profile/) && sent(7007, /Stars balance/));
  clear(); await msgRaw(lia, '/catalog'); assert.ok(sent(7007, /Choose a section/) && sent(7007, /AI subscriptions/), 'chooser in English');
  clear(); await cbqRaw(lia, 'pg:0:cs', { message_id: 5, chat: { id: 7007 }, text: 'x' }); assert.ok(log.some((l) => l.method === 'editMessageText' && /Plugin catalog/.test(l.params.text)));
  clear(); await msgRaw(lia, '/promo NOPE1234'); assert.ok(sent(7007, /was not found/));
  clear(); await msgRaw(lia, '/topup 3'); assert.ok(sent(7007, /whole number/));
  clear(); await msgRaw(lia, 'hello'); assert.ok(sent(7007, /Tap \/catalog/));
  // switch to Russian from the chat
  clear(); await msgRaw(lia, '/lang');
  assert.ok(sent(7007, /Current language: <b>🇬🇧 English/));
  assert.ok(log.at(-1).params.reply_markup.inline_keyboard.flat().some((b) => b.text === '🇬🇧 English ✓'), 'current language marked');
  clear(); await cbqRaw(lia, 'ls:ru', { message_id: 9, chat: { id: 7007 }, text: 'x' });
  assert.equal((await db.getUser(7007)).lang, 'ru'); assert.ok(log.some((l) => l.method === 'editMessageText' && /Текущий язык/.test(l.params.text)));
  clear(); await msgRaw(lia, '/profile'); assert.ok(sent(7007, /Профиль/) && sent(7007, /Счёт Stars/));
  clear(); await msgRaw(lia, '/catalog'); assert.ok(sent(7007, /Выберите раздел/) && sent(7007, /ИИ-подписки/), 'chooser in Russian');
  clear(); await cbqRaw(lia, 'pg:0:cs', { message_id: 5, chat: { id: 7007 }, text: 'x' }); assert.ok(log.some((l) => l.method === 'editMessageText' && /Каталог плагинов/.test(l.params.text)));
  // from the profile / home button the same screen is re-rendered in the new language
  clear(); await cbqRaw(lia, 'lg:pf', { message_id: 9, chat: { id: 7007 }, text: 'x' }); assert.ok(log.some((l) => /Текущий язык/.test(l.params.text || '')));
  clear(); await cbqRaw(lia, 'ls:uz:pf', { message_id: 9, chat: { id: 7007 }, text: 'x' }); assert.ok(log.some((l) => l.method === 'editMessageText' && /Profil/.test(l.params.text) && /Stars hisob/.test(l.params.text)));
  clear(); await cbqRaw(lia, 'ls:ru:home', { message_id: 9, chat: { id: 7007 }, text: 'x' }); assert.ok(log.some((l) => l.method === 'editMessageText' && /Привет, <b>Lia/.test(l.params.text)));
  // admin-triggered messages arrive in the customer's own language
  clear(); await msg(admin, '/addstars 7007 5'); assert.ok(sent(7007, /зачислено/), 'admin credit in Russian');
  // Russian "cancel" on the phone keyboard
  clear(); await msgRaw(lia, 'Отмена'); assert.ok(sent(7007, /Отменено/));
  // deep link before choosing: continue after the pick
  const kai = U(7008, 'Kai', 'kai'); fresh.add(7008);
  const pid = core.products().find((p) => p.available).id;
  clear(); await msgRaw(kai, `/start p_${pid}`);
  assert.ok(!log.some((l) => l.method === 'sendVideo' || (l.params.caption || '').includes('🎬')), 'nothing before the language is chosen');
  clear(); await cbqRaw(kai, 'ls:en', { message_id: 9, chat: { id: 7008 }, text: 'x' });
  const card = log.find((l) => (l.method === 'sendVideo' || l.method === 'sendMessage') && /What's inside/.test(l.params.caption || l.params.text || ''));
  assert.ok(card, 'the product from the link opens in English after the choice');
  // the Telegram language suggests the default but never skips the question
  const rus = { ...U(7009, 'Ivan', 'ivan'), language_code: 'ru-RU' }; fresh.add(7009);
  await msgRaw(rus, '/start'); assert.equal((await db.getUser(7009)).lang, 'ru'); assert.equal((await db.getUser(7009)).lang_chosen, false);
  // referral + new customer: the inviter is notified in the inviter's language
  const inv = U(7010, 'Inviter', 'inv'); await msg(inv, '/start'); await db.setLang(7010, 'en');
  const code = (await db.getUser(7010)).referral_code; const newb = U(7011, 'Newbie', 'nb'); fresh.add(7011);
  clear(); await msgRaw(newb, `/start ref_${code}`);
  assert.ok(sent(7010, /A new friend joined/), 'inviter told in English');
  ok('languages: trilingual picker on first /start, saved choice, chat follows, /lang + buttons switch, deep link continues, admin messages localized');
}

// ---------- referral v2 in the bot: join message, "Tekshirish" (rc), rewards, profile, /refstars ----------
{
  const callbackOf = (re) => log.filter((l) => l.method === 'sendMessage' && re.test(l.params.text || '')).pop();
  const buttons = (l) => (l?.params.reply_markup?.inline_keyboard || []).flat();
  const inv = U(7100, 'Ref<Inviter>', 'refinv'); await msg(inv, '/start');
  const rcode = (await db.getUser(7100)).referral_code;
  const stars = () => db.starsBalance(7100);
  const rcAlert = (id) => log.filter((l) => l.method === 'answerCallbackQuery' && l.params.show_alert).pop();
  const pend = async (id) => !!(await db.pendingReferral(id));

  // (a) no active channels: the Stars are paid as soon as the friend starts the bot; the friend gets no join message
  const f1 = U(7101, 'Friend1', 'f1');
  clear(); await msg(f1, `/start ref_${rcode}`);
  assert.ok(sent(7100, /Yangi do'st qo'shildi/) && sent(7100, /\+35 ⭐/), 'inviter told about the new friend (35 Stars)');
  assert.ok(sent(7100, /shartlarni bajardi/), 'inviter told about the reward');
  assert.equal(await stars(), 35, '35 Stars on the wallet'); assert.ok(!(await pend(7101)), 'reward is final');
  assert.ok(!log.some((l) => l.params.chat_id === 7101 && /Tekshirish/.test(JSON.stringify(l.params.reply_markup || {}))), 'no join message without channels');
  clear(); await msg(f1, '/start'); assert.equal(await stars(), 35, 'a later /start pays nothing');

  // (b) channels: join message with one URL button per channel + Tekshirish; rc lists what is missing, edits the message on success
  const tgc = await db.addRefChannel({ kind: 'telegram', title: 'Kanal <1>', url: 'https://t.me/kanal', chat_id: '@kanal', check_state: 'ok' });
  const yt = await db.addRefChannel({ kind: 'youtube', title: 'My YouTube', url: 'https://www.youtube.com/@mychannel' });
  const member = new Set(); globalThis.__member = (p) => ({ status: member.has(`${p.chat_id}:${p.user_id}`) ? 'member' : 'left' });
  member.add('@kanal:7100');   // the inviter is in the channel (the Telegram channel is mandatory for everybody)
  const f2 = U(7102, 'Friend2', 'f2');
  clear(); await msg(f2, `/start ref_${rcode}`);
  // mandatory subscription first: only the Telegram channel + "Tekshirish" (gc); the referral join message waits for it
  const gm = callbackOf(/kanalimizga a'zo/); assert.ok(gm && gm.params.chat_id === 7102, 'gate message on /start');
  assert.deepEqual(buttons(gm).map((x) => x.url || x.callback_data), ['https://t.me/kanal', 'gc'], 'gate: the Telegram channel only (no YouTube), then check');
  assert.ok(!callbackOf(/sovg'a qiling/), 'no referral join message while locked'); assert.ok(await pend(7102), 'the referral is registered anyway');
  assert.ok(sent(7100, /Yangi do'st qo'shildi/), 'inviter told when the friend joins');
  clear(); await msg(f2, '/profile'); assert.ok(callbackOf(/kanalimizga a'zo/) && !log.some((l) => /Profil/.test(l.params.text || '')), 'commands locked');
  clear(); await msg(f2, 'salom dunyo'); assert.ok(callbackOf(/kanalimizga a'zo/), 'plain text (voice) locked');
  clear(); await cbq(f2, 'cs', { message_id: 50, chat: { id: 7102 }, text: 'x' });
  assert.ok(rcAlert() && /a'zo/.test(rcAlert().params.text) && !log.some((l) => l.method === 'editMessageText'), 'buttons of old messages locked');
  clear(); await msg(f2, '/lang'); assert.ok(sent(7102, /til/i) && !callbackOf(/kanalimizga a'zo/), '/lang stays open');
  clear(); await cbq(f2, 'gc', { message_id: 54, chat: { id: 7102 }, text: 'g' });
  assert.ok(/Kanal <1>/.test(rcAlert()?.params.text || ''), 'check: alert names the channel'); assert.ok(!callbackOf(/sovg'a qiling/));
  assert.ok(log.some((l) => l.method === 'editMessageReplyMarkup' && l.params.message_id === 54), 'gate buttons refreshed');
  member.add('@kanal:7102');
  clear(); await cbq(f2, 'gc', { message_id: 54, chat: { id: 7102 }, text: 'g' });
  assert.ok(log.some((l) => l.method === 'deleteMessage' && l.params.message_id === 54), 'gate message removed once joined');
  assert.ok(log.some((l) => l.method === 'answerCallbackQuery' && /Rahmat/.test(l.params.text || '')), 'thank-you toast');
  const join = callbackOf(/sovg'a qiling/); assert.ok(join, 'join message sent'); assert.equal(join.params.chat_id, 7102);
  assert.ok(/Ref&lt;Inviter&gt;/.test(join.params.text), 'inviter name escaped in the join text');
  let b = buttons(join);
  assert.equal(b.length, 3, 'two channels + check'); assert.equal(b[0].url, 'https://t.me/kanal', 'telegram channel opens directly');
  assert.ok(/^https:\/\/example\.test\/go\/\d+\?u=7102&s=[\w-]{16}$/.test(b[1].url), 'youtube goes through the tracked redirect: ' + b[1].url);
  assert.equal(b[2].callback_data, 'rc'); assert.equal(b[2].text, '✅ Tekshirish');
  assert.ok(b[0].text.includes('Kanal <1>'), 'button text is plain (Telegram does not parse HTML in buttons)');
  assert.equal(await stars(), 35, 'nothing paid yet'); assert.ok(await pend(7102));
  assert.ok(b[0].text.startsWith('✅') && !b[1].text.startsWith('✅'), 'the joined Telegram channel is already marked');
  // member of the Telegram channel: only YouTube is missing, the telegram button gets a check mark
  const MSG = { message_id: 55, chat: { id: 7102 }, text: 'join' };
  clear(); await cbq(f2, 'rc', MSG);
  let al = rcAlert(); assert.ok(al.params.text.length <= 200); assert.ok(!log.some((l) => l.method === 'editMessageText'), 'message stays while something is missing');
  al = rcAlert(); assert.ok(al && !/Kanal/.test(al.params.text) && /My YouTube/.test(al.params.text), 'alert lists only the missing channel');
  const mk = log.find((l) => l.method === 'editMessageReplyMarkup'); assert.ok(mk && mk.params.message_id === 55, 'buttons refreshed');
  assert.ok(mk.params.reply_markup.inline_keyboard[0][0].text.startsWith('✅') && !mk.params.reply_markup.inline_keyboard[1][0].text.startsWith('✅'), 'done channel marked');
  assert.equal(await stars(), 35);
  // opens the YouTube link through the tracked redirect (the click is recorded by /go) -> reward
  await db.recordRefClick(7102, yt.id);
  clear(); await cbq(f2, 'rc', MSG);
  const ed = log.find((l) => l.method === 'editMessageText' && l.params.message_id === 55); assert.ok(ed && /Rahmat/.test(ed.params.text), 'message edited to the thank-you text');
  assert.ok(/Ref&lt;Inviter&gt;/.test(ed.params.text));
  assert.equal(await stars(), 70, '+35 Stars'); assert.ok(sent(7100, /shartlarni bajardi/) && sent(7100, /70 ⭐/), 'inviter told with the new balance'); assert.ok(!(await pend(7102)));
  // a double tap pays nothing more and still answers politely
  clear(); await cbq(f2, 'rc', MSG); assert.equal(await stars(), 70); assert.ok(log.some((l) => l.method === 'editMessageText'), 'double tap shows the thank-you again');
  clear(); await msg(f2, '/start'); assert.ok(!callbackOf(/sovg'a qiling/), 'no join message once done');

  // (c) first visit: language first, the join message follows in the chosen language; it comes back on every /start while pending
  const f3 = U(7103, 'Friend3', 'f3'); fresh.add(7103);
  clear(); await msgRaw(f3, `/start ref_${rcode}`);
  assert.ok(sent(7103, /Til|til/) && !callbackOf(/sovg'a qiling|gift/), 'language picker first, no join message yet');
  clear(); await cbqRaw(f3, 'ls:en', { message_id: 9, chat: { id: 7103 }, text: 'x' });
  const g3 = callbackOf(/Join our channel/); assert.ok(g3 && buttons(g3).at(-1).text === '✅ Check' && !callbackOf(/gift/), 'gate in English after the pick');
  member.add('@kanal:7103'); clear(); await cbqRaw(f3, 'gc', { message_id: 8, chat: { id: 7103 }, text: 'g' });
  const j3 = callbackOf(/gift/); assert.ok(j3 && j3.params.chat_id === 7103, 'join message in English after the pick'); assert.equal(buttons(j3).at(-1).text, '✅ Check');
  clear(); await msgRaw(f3, '/start'); assert.ok(callbackOf(/gift/), 'shown again on the next /start');
  clear(); await cbqRaw(f3, 'rc', { message_id: 10, chat: { id: 7103 }, text: 'x' });
  al = rcAlert(); assert.ok(/Not done yet/.test(al.params.text), 'alert in English');

  // (d) daily cap: stays pending (the friend is not bothered), pays on a later /start after the limit was lifted
  await db.updateRefChannel(yt.id, { active: false }); member.add('@kanal:7104'); await db.setSetting('ref_daily_cap', 2);
  const f4 = U(7104, 'Friend4', 'f4');
  clear(); await msg(f4, `/start ref_${rcode}`);
  assert.equal(await stars(), 70, 'capped: nothing paid'); assert.ok(await pend(7104), 'still pending'); assert.ok(!callbackOf(/sovg'a qiling/), 'no join message when only the cap blocks');
  await db.setSetting('ref_daily_cap', 0);
  clear(); await msg(f4, '/start'); assert.equal(await stars(), 105); assert.ok(sent(7104, /Rahmat/), 'friend thanked'); assert.ok(!(await pend(7104)));
  // capped via the button: polite alert, still pending
  await db.setSetting('ref_daily_cap', 3);
  const f5 = U(7105, 'Friend5', 'f5'); member.add('@kanal:7105'); await msg(f5, `/start ref_${rcode}`);   // 3 rewards already today -> capped
  assert.ok(await pend(7105)); clear(); await cbq(f5, 'rc', { message_id: 77, chat: { id: 7105 }, text: 'j' });
  al = rcAlert(); assert.ok(al && /limit/.test(al.params.text), 'capped alert'); assert.ok(await pend(7105)); assert.equal(await stars(), 105);
  await db.setSetting('ref_daily_cap', 0); await db.updateRefChannel(yt.id, { active: true });

  // (e) profile + referral list: Stars wording, no percent, per-friend marks
  clear(); await msg(inv, '/profile');
  const pf = log.find((l) => l.method === 'sendMessage' && /Profil/.test(l.params.text || '')).params.text;
  assert.ok(/35 ⭐<\/b>: u shu havola/.test(pf) && /✅ 3/.test(pf) && /⏳ 2/.test(pf) && /105 ⭐/.test(pf), 'profile: per-friend Stars, rewarded / pending, earned');
  assert.ok(!/%/.test(pf) && !/eski bonus/.test(pf), 'no percent, no legacy line when there is none');
  clear(); await cbq(inv, 'refs');
  const rf = log.find((l) => l.method === 'editMessageText').params.text;
  assert.ok(/Friend1.*✅ \+35 ⭐/.test(rf) && /Friend5.*⏳/.test(rf) && /Stars hisob: 105/.test(rf), 'referral list marks each friend');
  clear(); await msg(inv, '/start'); assert.ok(/35 ⭐/.test(log.find((l) => /Salom/.test(l.params.text || ''))?.params.text), 'home text names the 35 Stars');
  for (const l of ['en', 'ru']) { await db.setLang(7100, l); clear(); await msg(inv, '/profile'); assert.ok(!/undefined|NaN|%/.test(log.at(-1).params.text), l + ' profile clean'); }
  await db.setLang(7100, 'uz');

  // (f) admin: /refstars replaces /refpercent
  clear(); await msg(admin, '/refstars 50'); assert.equal(core.refStars(), 50); assert.ok(sent(9001, /50 ⭐/));
  clear(); await msg(admin, '/refstars 0'); assert.equal(core.refStars(), 50); assert.ok(sent(9001, /Format: \/refstars/));
  clear(); await msg(admin, '/refstars 10001'); assert.equal(core.refStars(), 50);
  clear(); await msg(admin, '/refstars abc'); assert.equal(core.refStars(), 50);
  clear(); await msg(admin, '/refpercent 10'); assert.ok(sent(9001, /almashtirildi/) && sent(9001, /refstars/)); assert.equal(core.refStars(), 50);
  clear(); await msg(admin, '/setref 10'); assert.ok(sent(9001, /almashtirildi/));
  clear(); await msg(admin, '/stats'); assert.ok(sent(9001, /Referallar: \d+ \(✅ \d+ · ⏳ \d+\)/) && !sent(9001, /foiz/) && sent(9001, /\/refstars/), '/stats shows Stars stats and the new command');
  clear(); await msg(admin, '/user 7100'); assert.ok(sent(9001, /105 ⭐/));
  await msg(admin, '/refstars 35'); assert.equal(core.refStars(), 35);
  await db.deleteRefChannel(tgc.id); await db.deleteRefChannel(yt.id); globalThis.__member = null;
  ok('referral v2 in the bot: mandatory Telegram channel (gate message, commands / text / old buttons locked, /lang open, gc check), no-channel instant reward, join message + rc (alert lists missing, buttons refreshed, edit on success, double tap), language-first flow, daily cap, profile / list wording, /refstars');
}

// ---------- admin credits: only "karta" marks them as income ----------
{
  const rv = U(6100, 'Rev', 'rev'); await msg(rv, '/start');
  const u0 = (await db.stats()).uzs, s0 = (await db.stats()).stars;
  await msg(admin, '/addbalance 6100 50000 sovga');
  await msg(admin, '/addstars 6100 10 sovga');
  assert.equal((await db.stats()).uzs, u0); assert.equal((await db.stats()).stars, s0);
  await msg(admin, '/addbalance 6100 120000 karta Click orqali');
  await msg(admin, '/addstars 6100 15 karta');
  assert.equal((await db.stats()).uzs, u0 + 120000); assert.equal((await db.stats()).stars, s0 + 15);
  const note = (await db.balanceHistory(6100, 10)).find((h) => h.delta === 120000);
  assert.equal(note.note, 'Click orqali', 'the "karta" keyword is not part of the note');
  ok('admin credits count as income only when marked "karta"');
}

// ---------- the shop moved to a new address: every chat's own menu button is pointed at it, once per address ----------
{
  await db.setSetting('menu_url', 'https://old.onrender.example');
  const blocked = (await conn.query('SELECT telegram_id FROM users WHERE is_blocked')).map((r) => Number(r.telegram_id));
  const en = (await conn.query(`SELECT telegram_id FROM users WHERE lang = 'en' AND NOT is_blocked LIMIT 1`))[0];
  log.length = 0;
  await bot.moveMenuButtons('https://example.test');
  const set = log.filter((l) => l.method === 'setChatMenuButton' && l.params.chat_id);
  const users = await db.menuTargets();
  assert.equal(set.length, users.length, 'every reachable chat'); assert.ok(set.length >= 5);
  assert.ok(set.every((l) => l.params.menu_button.type === 'web_app' && l.params.menu_button.web_app.url === 'https://example.test'), 'the new address');
  assert.ok(!set.some((l) => blocked.includes(Number(l.params.chat_id))), 'blocked customers skipped');
  if (en) assert.equal(set.find((l) => Number(l.params.chat_id) === Number(en.telegram_id)).params.menu_button.text, TABLES.en.menu_btn, 'in the customer\'s language');
  assert.equal(db.getSetting('menu_url'), 'https://example.test');
  log.length = 0; await bot.moveMenuButtons('https://example.test');
  assert.equal(log.filter((l) => l.method === 'setChatMenuButton').length, 0, 'once per address');
  ok('the shop moved: every chat\'s own menu button opens the new address (its language, blocked skipped), once per address');
}

// every HTML message must have balanced Telegram-supported tags, and captions must fit 1024 chars
const ALLOWED = new Set(['b', 'i', 'u', 's', 'code', 'pre', 'a', 'blockquote', 'tg-spoiler']);
for (const t of allHtml) {
  const stack = [];
  for (const m of t.matchAll(/<(\/?)([a-z-]+)[^>]*>/g)) {
    assert.ok(ALLOWED.has(m[2]), `unsupported tag <${m[2]}> in: ${t.slice(0, 80)}`);
    if (m[1]) assert.equal(stack.pop(), m[2], `unbalanced </${m[2]}> in: ${t.slice(0, 80)}`);
    else stack.push(m[2]);
  }
  assert.equal(stack.length, 0, `unclosed tags in: ${t.slice(0, 80)}`);
  assert.ok(!/<(?!\/?(?:b|i|u|s|code|pre|a|blockquote)\b)[^>]*>/.test(t.replace(/&lt;|&gt;/g, '')), 'stray < in text');
}
ok(`all ${allHtml.length} HTML messages have valid, balanced tags`);

// Telegram rejects callback_data over 64 bytes: check every keyboard the bot produced in this run
{
  let buttons = 0;
  for (const mk of allMarkups) for (const row of mk.inline_keyboard) for (const btn of row) {
    buttons++;
    assert.ok(String(btn.text).length > 0, 'button without text');
    if (btn.callback_data !== undefined) assert.ok(Buffer.byteLength(btn.callback_data) <= 64, `callback_data too long: ${btn.callback_data}`);
  }
  assert.ok(buttons > 50, 'keyboards were collected');
  ok(`all ${buttons} inline buttons have callback_data <= 64 bytes`);
}

console.log(`\nALL ${n} BOT FLOWS PASSED`);
await db.close();
process.exit(0);
