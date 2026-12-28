// Referral v2 (N Stars per invited friend who joined every active channel): data layer, migration of an OLD database, core rules with a fake Telegram,
// the tracked /go redirect, /api/state, and the admin API. REFERRAL_SPEC.md sections 1 and 2. Usage: node scripts/test-referral.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { createCore } from '../src/core.mjs';
import { createBot } from '../src/bot.mjs';
import { createHttp } from '../src/http.mjs';
import { createAdmin } from '../src/admin.mjs';
import { TABLES, LANGS } from '../src/i18n.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schemaFile = path.join(root, 'db', 'schema.sql');
let n = 0; const ok = (m) => console.log(`ok ${++n} ${m}`);
const code = async (p) => { try { await p; return null; } catch (e) { return e.code || e.message; } };

// =====================================================================================================================
// 1. an OLD database (pre-sections schema, 10 % so'm referrals) is upgraded: every existing referral row becomes 'legacy', for good
// =====================================================================================================================
{
  const pg = new PGlite(undefined, { parsers: { 20: (v) => Number(v) } });
  await pg.waitReady;
  await pg.exec(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'schema.pre-sections.sql'), 'utf8'));
  const conn = { kind: 'pglite', query: async (t, p) => (await pg.query(t, p)).rows, tx: (fn) => pg.transaction(async (c) => fn(async (t, p) => (await c.query(t, p)).rows)), close: () => pg.close() };
  for (const id of [1, 2, 3, 4]) await conn.query('INSERT INTO users (telegram_id, first_name) VALUES ($1, $2)', [id, 'U' + id]);
  await conn.query('UPDATE users SET referred_by = 1 WHERE telegram_id IN (2, 3)');
  await conn.query('UPDATE users SET referred_by = 2 WHERE telegram_id = 4');
  await conn.query('INSERT INTO referrals (referred_id, referrer_id, total_bonus) VALUES (2, 1, 10000), (3, 1, 0), (4, 2, 500)');
  const cols = async () => (await conn.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'referrals' AND table_schema = current_schema() ORDER BY 1`)).map((r) => r.column_name);
  assert.ok(!(await cols()).includes('status'), 'the fixture is the OLD schema (no referrals.status)');
  assert.equal((await conn.query(`SELECT to_regclass('ref_channels') AS t`))[0].t, null);

  let db = await createDb(conn);   // boot 1: migrate()
  const rows = () => conn.query('SELECT referred_id, referrer_id, total_bonus, status, bonus_stars, rewarded_at FROM referrals ORDER BY referred_id');
  const legacy = [
    { referred_id: 2, referrer_id: 1, total_bonus: 10000, status: 'legacy', bonus_stars: 0, rewarded_at: null },
    { referred_id: 3, referrer_id: 1, total_bonus: 0, status: 'legacy', bonus_stars: 0, rewarded_at: null },
    { referred_id: 4, referrer_id: 2, total_bonus: 500, status: 'legacy', bonus_stars: 0, rewarded_at: null },
  ];
  assert.deepEqual(await rows(), legacy, 'every existing row is legacy, nothing paid in Stars, so\'m history intact');
  assert.equal((await conn.query(`SELECT column_default FROM information_schema.columns WHERE table_name = 'referrals' AND column_name = 'status'`))[0].column_default.replace(/::text/, ''), "'pending'", 'new rows default to pending');
  for (const t of ['ref_channels', 'ref_clicks']) assert.ok((await conn.query('SELECT to_regclass($1) AS t', [t]))[0].t, t);
  assert.equal(db.getSetting('ref_stars'), '35'); assert.equal(db.getSetting('ref_daily_cap'), '0');
  const p1 = await db.profile(1);
  assert.deepEqual([p1.referrals_count, p1.referral_earned, p1.referral_stars, p1.referrals_rewarded, p1.referrals_pending], [2, 10000, 0, 0, 0], 'user_overview: legacy so\'m kept, new columns zero');
  assert.deepEqual((await db.referralList(1)).map((r) => [r.status, r.bonus_stars]).sort(), [['legacy', 0], ['legacy', 0]]);
  ok('old database -> migrate(): existing referral rows are legacy, so\'m history intact, new default is pending, tables / settings / view columns exist');

  // migrate() again and again (every boot), and db/schema.sql on top (the PGlite boot path): legacy stays legacy, nothing duplicated
  const db2 = await createDb(conn); await createDb(conn);
  await pg.exec(fs.readFileSync(schemaFile, 'utf8')); await pg.exec(fs.readFileSync(schemaFile, 'utf8'));
  assert.deepEqual(await rows(), legacy, 'legacy rows survive repeated migrate() and schema.sql');
  assert.equal((await conn.query(`SELECT count(*) AS c FROM settings WHERE k IN ('ref_stars','ref_daily_cap')`))[0].c, 2);
  assert.deepEqual((await cols()).filter((c) => ['status', 'bonus_stars', 'rewarded_at'].includes(c)), ['bonus_stars', 'rewarded_at', 'status']);
  ok('migrate() x3 + schema.sql x2 on the upgraded database: legacy rows untouched, no duplicate columns / settings');

  // a NEW referral after the upgrade is pending, gets rewarded, and a later migrate() does not turn it back into legacy
  await db2.touchUser({ id: 5, first_name: 'Newcomer' });
  assert.equal(await db2.registerReferral(5, (await db2.getUser(1)).referral_code), 1);
  assert.equal((await db2.pendingReferral(5)).referrer_id, 1);
  assert.equal(await db2.rewardReferral(5, 35), 1);
  assert.equal(await db2.starsBalance(1), 35);
  await createDb(conn); await pg.exec(fs.readFileSync(schemaFile, 'utf8'));
  const after = await rows();
  assert.deepEqual(after.filter((r) => r.referred_id !== 5), legacy);
  assert.equal(after.find((r) => r.referred_id === 5).status, 'rewarded'); assert.equal(after.find((r) => r.referred_id === 5).bonus_stars, 35);
  assert.equal(await db2.rewardReferral(2, 35), null, 'a legacy row is never paid in Stars'); assert.equal(await db2.starsBalance(1), 35);
  const p1b = await db2.profile(1);
  assert.deepEqual([p1b.referrals_count, p1b.referral_earned, p1b.referral_stars, p1b.referrals_rewarded, p1b.referrals_pending], [3, 10000, 35, 1, 0]);
  assert.equal(Number((await conn.query('SELECT pay_referral_bonus(1) AS b'))[0].b), 0);
  ok('after the upgrade: new rows are pending -> rewarded and stay so across migrate(); legacy rows can never be rewarded; pay_referral_bonus() = 0');
  await db.close?.();
}

// =====================================================================================================================
// the rest runs on a fresh database with a fake Telegram
// =====================================================================================================================
const conn = await connect('pglite::memory:', { root, schemaFile });
const db = await createDb(conn);
const calls = [];
const chats = new Map();           // '@name' | '-100..' -> { id, type, title, username }
const members = new Map();         // `${chat}:${user}` -> { status, is_member }
const broken = new Set();          // chats whose getChatMember fails like "bot is not an admin"
const botAdminIn = new Set();      // chats where getChatMember(bot) says administrator
const BOT_ID = 1;
const tg = { token: '1:test', call: async (method, params = {}, files) => {
  calls.push({ method, params, files });
  if (method === 'getMe') return { id: BOT_ID, username: 'testbot' };
  if (method === 'getChat') { const c = chats.get(String(params.chat_id)); if (!c) throw new Error('Bad Request: chat not found'); return c; }
  if (method === 'getChatMember') {
    const key = String(params.chat_id);
    const c = chats.get(key) || [...chats.values()].find((x) => String(x.id) === key);
    if (!c) throw new Error('Bad Request: chat not found');
    if (params.user_id === BOT_ID) return { status: botAdminIn.has(c.title) ? 'administrator' : 'member', user: { id: BOT_ID } };
    if (broken.has(c.title)) throw new Error('Bad Request: not enough rights to get chat member');
    return members.get(`${c.title}:${params.user_id}`) || { status: 'left' };
  }
  return { message_id: 1 };
} };
const env = { BOT_TOKEN: '1:test-token-for-referral-tests', ADMIN_IDS: '9001', PUBLIC_URL: 'https://shop.example.test', ADMIN_LOGIN: 'boss', ADMIN_PASSWORD: 'correct-horse-battery', DEV_AUTH: '1' };
const core = createCore({ db, tg, env, root }); await core.init();
const bot = createBot({ db, tg, core, env }); await bot.init();
const admin = createAdmin({ db, core, tg, env, root });
const server = createHttp({ db, core, bot, env, root, admin });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
const sentTo = (to, re) => calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === to && re.test(String(c.params.text || '')));
const clear = () => (calls.length = 0);
let next = 100;
const user = async (name, lang = 'uz') => { const id = ++next; await db.touchUser({ id, first_name: name }); if (lang !== 'uz') await db.setLang(id, lang); return id; };
// inviter + N friends who came through the inviter's link
const family = async (k, lang) => {
  const inviter = await user('Inviter', lang); const code = (await db.getUser(inviter)).referral_code; const friends = [];
  for (let i = 0; i < k; i++) { const f = await user('Friend' + i); assert.equal(await db.registerReferral(f, code), inviter); friends.push(f); }
  return { inviter, friends };
};
const addChan = (o) => db.addRefChannel({ kind: 'telegram', title: 'Kanal', url: 'https://t.me/kanal', chat_id: '@kanal', check_state: 'ok', ...o });
const wipeChannels = async () => { for (const c of await db.refChannels()) await db.deleteRefChannel(c.id); };
const goFetch = (u) => fetch(u, { redirect: 'manual' });

// ---------- registration: new users only ----------
{
  const a = await user('A'), b = await user('B'), c = await user('C'); const ca = (await db.getUser(a)).referral_code;
  assert.equal(await db.registerReferral(b, ca), a);
  assert.deepEqual((await conn.query('SELECT status, bonus_stars, rewarded_at FROM referrals WHERE referred_id = $1', [b]))[0], { status: 'pending', bonus_stars: 0, rewarded_at: null });
  assert.equal(await db.registerReferral(b, ca), null, 'once');
  assert.equal(await db.registerReferral(a, (await db.getUser(b)).referral_code), null, 'no A<->B cycle');
  assert.equal(await db.registerReferral(a, ca), null, 'no self');
  assert.equal(await db.registerReferral(c, 'ZZZZZZZZ'), null, 'unknown code');
  assert.equal(await db.registerReferral(c, ` ${ca.toLowerCase()} `), a, 'code is trimmed / case-insensitive');
  // not new: row older than 10 minutes
  const old = await user('Old'); await conn.query(`UPDATE users SET created_at = now() - interval '11 minutes' WHERE telegram_id = $1`, [old]);
  assert.equal(await db.registerReferral(old, ca), null, 'a user created 11 minutes ago is not new');
  const edge = await user('Edge'); await conn.query(`UPDATE users SET created_at = now() - interval '9 minutes' WHERE telegram_id = $1`, [edge]);
  assert.equal(await db.registerReferral(edge, ca), a, '9 minutes is still new');
  // ANY order (even an unpaid one) means "not new"
  for (const [status, method, cur] of [['pending', 'stars', 'XTR'], ['awaiting_receipt', 'card', 'UZS'], ['cancelled', 'card', 'UZS'], ['rejected', 'card', 'UZS']]) {
    const u = await user('Orderer');
    await conn.query(`INSERT INTO orders (user_id, product_id, method, amount, currency, status) VALUES ($1, 'stickman-studio', $2, 1, $3, $4)`, [u, method, cur, status]);
    assert.equal(await db.registerReferral(u, ca), null, `a user with a ${status} order is not new`);
    assert.equal((await db.getUser(u)).referred_by, null);
  }
  ok('registration: new users only (created < 10 min ago, no order of any status); once, no self, no cycle, trimmed code');
}

// ---------- reward_referral: exactly once, also under concurrency ----------
{
  const { inviter, friends: [f] } = await family(1);
  assert.equal(await db.rewardReferral(f, 0), null, 'zero stars pays nothing'); assert.equal((await db.pendingReferral(f)).referrer_id, inviter);
  const rs = await Promise.all(Array.from({ length: 8 }, () => db.rewardReferral(f, 35)));
  assert.equal(rs.filter((x) => x === inviter).length, 1, 'exactly one of 8 simultaneous calls pays'); assert.equal(rs.filter((x) => x === null).length, 7);
  assert.equal(await db.starsBalance(inviter), 35);
  const tx = await conn.query(`SELECT delta, type, currency, order_id, note, balance_after FROM balance_tx WHERE user_id = $1`, [inviter]);
  assert.equal(tx.length, 1); assert.deepEqual({ ...tx[0] }, { delta: 35, type: 'referral', currency: 'XTR', order_id: null, note: `Referal: do'st ${f}`, balance_after: 35 });
  const row = (await conn.query('SELECT status, bonus_stars, rewarded_at FROM referrals WHERE referred_id = $1', [f]))[0];
  assert.equal(row.status, 'rewarded'); assert.equal(row.bonus_stars, 35); assert.ok(row.rewarded_at);
  assert.equal(await db.pendingReferral(f), null); assert.equal(await db.rewardReferral(f, 35), null); assert.equal(await db.starsBalance(inviter), 35, 'still one credit');
  assert.equal(await db.rewardReferral(999999, 35), null, 'unknown user');
  const p = await db.profile(inviter);
  assert.deepEqual([p.referrals_count, p.referrals_rewarded, p.referrals_pending, p.referral_stars, p.referral_earned, p.balance_stars], [1, 1, 0, 35, 0, 35]);
  const list = await db.referralList(inviter); assert.deepEqual([list[0].status, list[0].bonus_stars], ['rewarded', 35]);
  ok('reward_referral: one credit (XTR, type referral, note), status/bonus_stars/rewarded_at set, idempotent under 8 concurrent calls; view + referralList carry the new fields');
}

// ---------- the old so'm commission is gone; nothing announces it ----------
{
  const { inviter, friends: [buyer] } = await family(1, 'en');
  const stick = db.getProduct('stickman-studio');
  const oid = await db.createOrder(buyer, 'stickman-studio', 'stars', stick.price_stars, 'XTR', 'pending');
  clear();
  const done = await core.completeOrder(oid, 'ch_ref_1');
  assert.ok(done);
  assert.equal(Number((await conn.query('SELECT pay_referral_bonus($1) AS b', [oid]))[0].b), 0, 'pay_referral_bonus always returns 0');
  assert.equal((await db.getUser(inviter)).balance_uzs, 0, 'no so\'m commission');
  assert.equal((await conn.query(`SELECT count(*) AS c FROM balance_tx WHERE user_id = $1`, [inviter]))[0].c, 0);
  assert.equal(sentTo(inviter, /./).length, 0, 'the inviter hears nothing about the purchase');
  assert.equal((await db.pendingReferral(buyer)).referrer_id, inviter, 'buying does not reward the inviter either: only the channels do');
  const u2 = (await family(1)).friends[0]; await db.creditBalance(u2, 500000, 'admin', 'x'); await db.creditStars(u2, 5000, 'admin', 'x');
  const r1 = await db.payWithBalance(u2, 'stickman-studio', stick.price_uzs); assert.equal(r1.bonus, 0); assert.equal(r1.referrerId, null);
  const r2 = await db.payWithStarsBalance(u2, 'reelforge', db.getProduct('reelforge').price_stars); assert.equal(r2.bonus, 0); assert.equal(r2.referrerId, null);
  for (const l of LANGS) assert.ok(!('ref_bonus' in TABLES[l]), 'the old ref_bonus message is gone');
  ok('purchases pay no so\'m commission (all three payment paths), pay_referral_bonus = 0, no "referral bonus" message exists or is sent');
}

// ---------- settings ----------
{
  assert.equal(core.refStars(), 35); assert.equal(core.refDailyCap(), 0);
  for (const bad of ['abc', '0', '-5', '10001', '3.5', '']) { await db.setSetting('ref_stars', bad); assert.equal(core.refStars(), 35, `ref_stars "${bad}" falls back to 35`); }
  await db.setSetting('ref_stars', '50'); assert.equal(core.refStars(), 50);
  await db.setSetting('ref_stars', '10000'); assert.equal(core.refStars(), 10000);
  await db.setSetting('ref_stars', '35');
  await db.setSetting('ref_daily_cap', 'zzz'); assert.equal(core.refDailyCap(), 0); await db.setSetting('ref_daily_cap', '0');
  ok('refStars() = setting 1..10000 (else 35), refDailyCap() = setting >= 0 (else 0)');
}

// ---------- no active channels -> reward at once ----------
{
  await wipeChannels();
  const { inviter, friends: [f] } = await family(1, 'en');
  assert.deepEqual(await core.refStatus(f), { pending: true, channels: [] });
  assert.deepEqual(await core.refChannels(), []);
  clear();
  const r = await core.checkReferral(f);
  assert.deepEqual(r, { rewarded: true, stars: 35, referrerId: inviter });
  assert.equal(await db.starsBalance(inviter), 35);
  const msg = sentTo(inviter, /\+35 ⭐/); assert.equal(msg.length, 1, 'inviter told once'); assert.match(msg[0].params.text, /completed the steps/, 'in the inviter\'s language (English)'); assert.match(msg[0].params.text, /Your Stars balance: <b>35 ⭐/);
  assert.equal(msg[0].params.parse_mode, 'HTML');
  assert.deepEqual(await core.checkReferral(f), { rewarded: false, missing: [], reason: 'none' }); assert.equal(await db.starsBalance(inviter), 35);
  assert.deepEqual(await core.refStatus(f), { pending: false, channels: [] });
  assert.deepEqual(await core.checkReferral(await user('Nobody')), { rewarded: false, missing: [], reason: 'none' });
  // the amount follows the admin setting
  await db.setSetting('ref_stars', '50'); const fam2 = await family(1); assert.equal((await core.checkReferral(fam2.friends[0])).stars, 50); assert.equal(await db.starsBalance(fam2.inviter), 50); await db.setSetting('ref_stars', '35');
  // concurrency at the core level: six taps -> one reward, one message
  const fam3 = await family(1, 'ru'); clear();
  const rs = await Promise.all(Array.from({ length: 6 }, () => core.checkReferral(fam3.friends[0])));
  assert.equal(rs.filter((x) => x.rewarded).length, 1); assert.equal(await db.starsBalance(fam3.inviter), 35); assert.equal(sentTo(fam3.inviter, /\+35 ⭐/).length, 1);
  assert.match(sentTo(fam3.inviter, /\+35/)[0].params.text, /выполнил/);
  ok('no active channels: the friend is rewarded at once (stars follow the setting), inviter notified once in their language, second / concurrent checks pay nothing');
}

// ---------- telegram channels ----------
{
  await wipeChannels();
  const ch = await addChan({ title: 'Kanal', chat_id: '@kanal' }); chats.set('@kanal', { id: -1001, type: 'channel', title: 'Kanal', username: 'kanal' });
  const { inviter, friends: [f1, f2, f3, f4, f5, f6] } = await family(6);
  const st = await core.refStatus(f1);
  assert.equal(st.pending, true); assert.deepEqual(st.channels, [{ id: ch.id, kind: 'telegram', title: 'Kanal', url: 'https://t.me/kanal', done: false }], 'telegram links open directly');
  let r = await core.checkReferral(f1);
  assert.equal(r.rewarded, false); assert.equal(r.reason, 'pending'); assert.deepEqual(r.missing.map((c) => c.id), [ch.id]); assert.equal(r.missing[0].url, 'https://t.me/kanal');
  assert.equal(await db.starsBalance(inviter), 0);
  // membership: member / administrator / creator / restricted-with-is_member count; left / kicked / restricted-without do not
  const asStatus = async (u, m) => { members.set(`Kanal:${u}`, m); return (await core.checkReferral(u)).rewarded; };
  assert.equal(await asStatus(f1, { status: 'left' }), false); assert.equal(await asStatus(f2, { status: 'kicked' }), false);
  assert.equal(await asStatus(f3, { status: 'restricted', is_member: false }), false);
  assert.equal(await asStatus(f1, { status: 'member' }), true); assert.equal(await asStatus(f2, { status: 'administrator' }), true);
  assert.equal(await asStatus(f3, { status: 'restricted', is_member: true }), true); assert.equal(await asStatus(f4, { status: 'creator' }), true);
  assert.equal(await db.starsBalance(inviter), 35 * 4);
  // the question asked to Telegram
  const q = calls.filter((c) => c.method === 'getChatMember' && c.params.user_id === f1).pop(); assert.deepEqual(q.params, { chat_id: '@kanal', user_id: f1 });
  // an inactive channel is not required
  await db.updateRefChannel(ch.id, { active: false }); assert.deepEqual(await core.refChannels(), []);
  assert.equal((await core.checkReferral(f5)).rewarded, true, 'inactive channel does not block');
  await db.updateRefChannel(ch.id, { active: true });
  // API failure (bot not admin / chat missing / network) = done, admins warned ONCE per channel
  broken.add('Kanal'); clear();
  assert.equal((await core.checkReferral(f6)).rewarded, true, 'a failing check never blocks the customer');
  const fam = await family(2); assert.equal((await core.checkReferral(fam.friends[0])).rewarded, true); assert.equal((await core.checkReferral(fam.friends[1])).rewarded, true);
  const warn = sentTo(9001, /Referal kanali/); assert.equal(warn.length, 1, 'ONE warning per channel per 6 h'); assert.match(warn[0].params.text, /Kanal/); assert.match(warn[0].params.text, /ADMIN/);
  assert.equal((await db.getRefChannel(ch.id)).check_state, 'not_admin', 'the badge follows the failure');
  broken.delete('Kanal');
  // Telegram unreachable (network error / 429 / 5xx): NOT done (fake accounts must not slip through), reason 'retry', no admin alert;
  // once Telegram answers again the real member is paid (by "Check" or by the sweeper)
  const orig = tg.call; clear();
  const fam2 = await family(3);
  const failWith = (err) => { tg.call = async (m, p, f) => { if (m === 'getChatMember') throw err; return orig(m, p, f); }; };
  for (const [i, err] of [new TypeError('fetch failed'), Object.assign(new Error('getChatMember: Too Many Requests'), { code: 429 }), Object.assign(new Error('getChatMember: Bad Gateway'), { code: 502 })].entries()) {
    failWith(err);
    const rr = await core.checkReferral(fam2.friends[i]);
    assert.equal(rr.rewarded, false, `transient failure ${i} is not done`); assert.equal(rr.reason, 'retry'); assert.deepEqual(rr.missing.map((c) => c.id), [ch.id]);
  }
  assert.equal(sentTo(9001, /Referal kanali/).length, 0, 'no admin alert for a Telegram hiccup');
  assert.equal(await db.starsBalance(fam2.inviter), 0);
  tg.call = orig;
  members.set(`Kanal:${fam2.friends[0]}`, { status: 'member' }); members.set(`Kanal:${fam2.friends[1]}`, { status: 'left' });
  assert.equal((await core.checkReferral(fam2.friends[0])).rewarded, true, 'a real member is paid once Telegram answers');
  assert.equal((await core.checkReferral(fam2.friends[1])).reason, 'pending', 'a fake account that never joined stays unpaid');
  assert.equal(await db.starsBalance(fam2.inviter), 35);
  // "user not found" is about the friend, not about the channel
  tg.call = async (m, p, f) => { if (m === 'getChatMember') throw new Error('Bad Request: user not found'); return orig(m, p, f); };
  const fam3 = await family(1); assert.equal((await core.checkReferral(fam3.friends[0])).rewarded, false); tg.call = orig;
  // a good answer repairs the badge
  const fam4 = await family(1); members.set(`Kanal:${fam4.friends[0]}`, { status: 'member' }); assert.equal((await core.checkReferral(fam4.friends[0])).rewarded, true);
  assert.equal((await db.getRefChannel(ch.id)).check_state, 'ok');
  ok('telegram channels: member / administrator / creator / restricted+is_member done; left / kicked do not; inactive ignored; config failure = done + one admin warning per 6 h; Telegram unreachable = retry, never done');
}

// ---------- non-telegram channels: the tracked /go redirect ----------
{
  await wipeChannels(); broken.clear();
  const yt = await db.addRefChannel({ kind: 'youtube', title: 'My YouTube', url: 'https://www.youtube.com/@mychannel' });
  const ig = await db.addRefChannel({ kind: 'instagram', title: 'My Insta', url: 'https://instagram.com/mychannel' });
  const { inviter, friends: [f, g] } = await family(2);
  const st = await core.refStatus(f);
  assert.deepEqual(st.channels.map((c) => [c.kind, c.title, c.done]), [['youtube', 'My YouTube', false], ['instagram', 'My Insta', false]]);
  const link = (c, u) => core.trackedUrl(c, u);
  const ytUrl = st.channels[0].url; assert.equal(ytUrl, link(yt, f)); assert.match(ytUrl, new RegExp(`^https://shop\\.example\\.test/go/${yt.id}\\?u=${f}&s=[A-Za-z0-9_-]{16}$`));
  assert.equal(link(yt, g) === ytUrl, false, 'the signature belongs to one friend');
  assert.equal(core.trackedUrl({ id: 5, kind: 'telegram', url: 'https://t.me/x' }, f), 'https://t.me/x', 'telegram channels link directly');
  // opening the link records the click and redirects to the channel
  const rel = (u) => u.replace('https://shop.example.test', url);
  let r = await goFetch(rel(ytUrl)); assert.equal(r.status, 302); assert.equal(r.headers.get('location'), 'https://www.youtube.com/@mychannel'); assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual([...await db.refClicks(f)], [yt.id]); assert.deepEqual([...await db.refClicks(g)], []);
  assert.equal((await goFetch(rel(ytUrl))).status, 302); assert.equal((await conn.query('SELECT count(*) AS c FROM ref_clicks WHERE user_id = $1', [f]))[0].c, 1, 'a second click is not a second row');
  let c = await core.checkReferral(f); assert.equal(c.rewarded, false); assert.deepEqual(c.missing.map((x) => x.title), ['My Insta']);
  assert.equal((await goFetch(rel(link(ig, f)))).status, 302);
  assert.equal((await core.checkReferral(f)).rewarded, true); assert.equal(await db.starsBalance(inviter), 35);
  // invalid requests: always a plain 404, never a click
  const sig = (u) => /[?&]s=([^&]+)/.exec(u)[1];
  const bad = [
    `${url}/go/${yt.id}?u=${g}&s=${sig(ytUrl)}`,            // friend F's signature on friend G
    `${url}/go/${ig.id}?u=${f}&s=${sig(ytUrl)}`,            // signature of another channel
    `${url}/go/${yt.id}?u=${g}&s=AAAAAAAAAAAAAAAA`, `${url}/go/${yt.id}?u=${g}`, `${url}/go/${yt.id}?s=${sig(ytUrl)}`, `${url}/go/${yt.id}?u=abc&s=${sig(ytUrl)}`,
    `${url}/go/${yt.id}?u=${g}&s=${sig(link(yt, g)).slice(0, 8)}`, `${url}/go/${yt.id}?u=${g}&s=${sig(link(yt, g))}x`, `${url}/go/99999?u=${g}&s=${sig(link(yt, g))}`, `${url}/go/abc?u=${g}`,
    `${url}/go/${yt.id}?u=${'9'.repeat(20)}&s=${sig(link(yt, g))}`,
  ];
  for (const b of bad) { const x = await goFetch(b); assert.equal(x.status, 404, b); assert.equal(x.headers.get('location'), null); }
  assert.deepEqual([...await db.refClicks(g)], [], 'no click recorded by any invalid request');
  // an inactive channel, a telegram channel and a deleted channel are 404 even with a valid signature
  await db.updateRefChannel(yt.id, { active: false }); assert.equal((await goFetch(rel(link(yt, g)))).status, 404); await db.updateRefChannel(yt.id, { active: true });
  const tgc = await addChan({ title: 'T', chat_id: '@t' }); assert.equal((await goFetch(`${url}/go/${tgc.id}?u=${g}&s=${sig(core.trackedUrl({ ...tgc, kind: 'youtube' }, g))}`)).status, 404, 'telegram channels never redirect');
  await db.deleteRefChannel(tgc.id);
  assert.equal(core.verifyGo(yt.id, g, sig(link(yt, g))), true); assert.equal(core.verifyGo(yt.id, f, sig(link(yt, g))), false); assert.equal(core.verifyGo(yt.id, g, undefined), false);
  // a multi-byte signature is a plain 404 (no throw / 500), and forged requests never use up the rate limit of real friends
  assert.equal(core.verifyGo(yt.id, g, 'é'.repeat(16)), false); assert.equal(core.verifyGo(yt.id, g, '\u00e9'.repeat(8)), false);
  assert.equal((await goFetch(`${url}/go/${yt.id}?u=${g}&s=${encodeURIComponent('é'.repeat(16))}`)).status, 404);
  for (let i = 0; i < 80; i++) await goFetch(`${url}/go/${yt.id}?u=${g}&s=AAAAAAAAAAAAAAAA`);
  assert.equal((await goFetch(rel(link(yt, g)))).status, 302, '80 forged requests do not lock out a real friend'); await conn.query('DELETE FROM ref_clicks WHERE user_id = $1', [g]);
  // a click of a user that does not exist (FK) is just ignored
  assert.equal(await db.recordRefClick(424242, yt.id), false);
  // mixed list: every active channel is needed
  const tgm = await addChan({ title: 'Kanal M', chat_id: '@mixed' }); chats.set('@mixed', { id: -1002, type: 'channel', title: 'Kanal M', username: 'mixed' });
  const fam = await family(1); const h = fam.friends[0];
  await goFetch(rel(link(yt, h))); await goFetch(rel(link(ig, h)));
  c = await core.checkReferral(h); assert.deepEqual(c.missing.map((x) => x.title), ['Kanal M']);
  members.set(`Kanal M:${h}`, { status: 'member' }); assert.equal((await core.checkReferral(h)).rewarded, true);
  ok('non-telegram channels need a click through /go (signed per friend + channel; invalid / foreign / inactive / telegram -> 404, no-store); mixed lists need everything');
  // without a public address nothing can be tracked: such channels cannot block
  const core2 = createCore({ db, tg, env: { ...env, PUBLIC_URL: '' }, root }); const fam5 = await family(1);
  await db.updateRefChannel(tgm.id, { active: false });
  assert.equal(core2.trackedUrl(yt, 1), 'https://www.youtube.com/@mychannel'); assert.equal((await core2.checkReferral(fam5.friends[0])).rewarded, true);
  ok('no PUBLIC_URL: non-telegram channels fall back to their plain link and never block');
}

// ---------- daily cap ----------
{
  await wipeChannels();
  const { inviter, friends: [a, b, c] } = await family(3);
  await db.setSetting('ref_daily_cap', '2');
  assert.equal((await core.checkReferral(a)).rewarded, true); assert.equal((await core.checkReferral(b)).rewarded, true);
  assert.equal(await db.rewardsToday(inviter), 2);
  assert.deepEqual(await core.checkReferral(c), { rewarded: false, missing: [], reason: 'capped' });
  assert.equal((await db.pendingReferral(c)).referrer_id, inviter, 'the capped referral stays pending'); assert.equal(await db.starsBalance(inviter), 70);
  // other inviters are not affected
  const other = await family(1); assert.equal((await core.checkReferral(other.friends[0])).rewarded, true);
  // 25 hours later the first reward no longer counts
  await conn.query(`UPDATE referrals SET rewarded_at = now() - interval '25 hours' WHERE referred_id = $1`, [a]);
  assert.equal(await db.rewardsToday(inviter), 1);
  assert.equal((await core.checkReferral(c)).rewarded, true); assert.equal(await db.starsBalance(inviter), 105);
  // simultaneous completions never exceed the cap
  const big = await family(5); await db.setSetting('ref_daily_cap', '3');
  const rs = await Promise.all(big.friends.map((f) => core.checkReferral(f)));
  assert.equal(rs.filter((x) => x.rewarded).length, 3); assert.equal(rs.filter((x) => x.reason === 'capped').length, 2);
  await db.setSetting('ref_daily_cap', '0');
  const still = big.friends.filter((_, i) => !rs[i].rewarded); for (const f of still) assert.equal((await core.checkReferral(f)).rewarded, true, 'cap 0 = unlimited: the waiting ones are paid');
  // the sweeper pays a capped friend without the friend coming back (only once the inviter is under the cap)
  const sw = await family(2); await db.setSetting('ref_daily_cap', '1');
  assert.equal((await core.checkReferral(sw.friends[0])).rewarded, true); assert.equal((await core.checkReferral(sw.friends[1])).reason, 'capped');
  await core.sweepReferrals(); assert.ok(await db.pendingReferral(sw.friends[1]), 'inviter at the cap: not paid'); assert.equal(await db.starsBalance(sw.inviter), 35);
  await conn.query(`UPDATE referrals SET rewarded_at = now() - interval '25 hours' WHERE referred_id = $1`, [sw.friends[0]]);
  assert.ok(await core.sweepReferrals() >= 1, 'cap window rolled over: the sweeper pays'); assert.equal(await db.pendingReferral(sw.friends[1]), null); assert.equal(await db.starsBalance(sw.inviter), 70);
  await db.setSetting('ref_daily_cap', '0');
  ok('daily cap: n rewards per inviter per 24 h, the rest stays pending (not lost), other inviters unaffected, concurrent completions respect it, 0 = unlimited');
}

// ---------- verifyTelegramChannel ----------
{
  chats.set('@pubchan', { id: -1003, type: 'channel', title: 'Public Channel', username: 'pubchan' });
  chats.set('-100777', { id: -100777, type: 'supergroup', title: 'Private Group' });
  botAdminIn.add('Public Channel');
  for (const input of ['@pubchan', 'pubchan', 't.me/pubchan', 'https://t.me/pubchan', 'http://t.me/pubchan/', 'https://t.me/pubchan/123', 'https://telegram.me/pubchan', ' @pubchan ', 'https://t.me/pubchan?start=x']) {
    clear(); const v = await core.verifyTelegramChannel(input);
    assert.deepEqual(v, { chat_id: '-1003', title: 'Public Channel', url: 'https://t.me/pubchan', check_state: 'ok' }, input);
    assert.equal(calls.find((c) => c.method === 'getChat').params.chat_id, '@pubchan', input);
  }
  clear(); const pv = await core.verifyTelegramChannel('-100777');
  assert.equal(calls.find((c) => c.method === 'getChat').params.chat_id, '-100777'); assert.deepEqual(pv, { chat_id: '-100777', title: 'Private Group', url: '', check_state: 'not_admin' }, 'bot is only a member: not_admin; private chats have no public url');
  for (const bad of ['', '   ', 'a', 'ab', 'a b', '12345', 'https://example.com/x', 'https://t.me/', '@', '-12', '@bad-name', 'x'.repeat(40)]) assert.equal(await code(core.verifyTelegramChannel(bad)), 'BAD_REF', `"${bad}" is not a chat reference`);
  assert.equal(await code(core.verifyTelegramChannel('@nosuchchannel')), 'NOT_FOUND');
  chats.set('@someone', { id: 55, type: 'private', title: 'x' }); assert.equal(await code(core.verifyTelegramChannel('@someone')), 'NOT_FOUND', 'a person is not a channel');
  const orig = tg.call; tg.call = async (m, p, f) => { if (m === 'getChatMember') throw new Error('Bad Request: chat not found'); return orig(m, p, f); };
  assert.equal((await core.verifyTelegramChannel('@pubchan')).check_state, 'not_found'); tg.call = orig;
  ok('verifyTelegramChannel: @name / t.me / https / -100 forms normalised, bot-admin state, private chats, bad input BAD_REF, unknown / person NOT_FOUND');
}

// ---------- /api/state ----------
{
  await wipeChannels(); await db.setSetting('ref_daily_cap', '0');
  const yt = await db.addRefChannel({ kind: 'youtube', title: 'YT <b>', url: 'https://youtube.com/@x' }); const tgc = await addChan({ title: 'TG', chat_id: '@kanal', url: 'https://t.me/kanal' });
  const { inviter, friends: [a, b, c] } = await family(3);
  await db.rewardReferral(a, 35); await db.rewardReferral(b, 35);
  const state = async (id) => (await (await fetch(`${url}/api/state`, { headers: { 'x-dev-user': String(id) } })).json());
  const s = await state(inviter);
  assert.deepEqual(Object.keys(s.me.referral).sort(), ['channels', 'code', 'count', 'earnedUzs', 'link', 'pending', 'perFriend', 'rewarded', 'stars'].sort());
  assert.equal(s.me.referral.count, 3); assert.equal(s.me.referral.rewarded, 2); assert.equal(s.me.referral.pending, 1); assert.equal(s.me.referral.stars, 70); assert.equal(s.me.referral.earnedUzs, 0); assert.equal(s.me.referral.perFriend, 35);
  assert.deepEqual(s.me.referral.channels, [{ kind: 'youtube', title: 'YT <b>' }, { kind: 'telegram', title: 'TG' }], 'channel kind + title only, in list order');
  assert.ok(!('percent' in s.me.referral)); assert.equal(s.me.stars, 70);
  const raw = JSON.stringify({ ...s, gate: null }); assert.ok(!raw.includes('/go/') && !raw.includes('youtube.com/@x') && !raw.includes('t.me/kanal'), 'no channel url (and so no signature of any friend) in the Mini App state');
  assert.deepEqual(s.gate, { channels: [{ id: tgc.id, title: 'TG', url: 'https://t.me/kanal', done: false }] }, 'mandatory join screen: only the Telegram channel, its public link');
  assert.ok(!JSON.stringify(s.gate).includes('/go/'));
  assert.match(s.me.referral.link, /start=ref_[A-F0-9]{8}$/);
  await db.setSetting('ref_stars', '40'); assert.equal((await state(inviter)).me.referral.perFriend, 40); await db.setSetting('ref_stars', '35');
  // legacy so'm earnings show up as earnedUzs
  const lg = await user('LegacyInviter'); const lf = await user('LegacyFriend'); await conn.query(`INSERT INTO referrals (referred_id, referrer_id, status, total_bonus) VALUES ($1, $2, 'legacy', 12000)`, [lf, lg]);
  const ls = (await state(lg)).me.referral; assert.deepEqual([ls.count, ls.rewarded, ls.pending, ls.stars, ls.earnedUzs], [1, 0, 0, 0, 12000]);
  ok('/api/state me.referral: { link, count, rewarded, pending, stars, earnedUzs, perFriend, channels:[{kind,title}] } and no percent / no urls');
}

// ---------- Mini App: the invited friend sees the channels to join (GET /api/ref/join), "Check" = POST /api/ref/check ----------
{
  await wipeChannels(); await db.setSetting('ref_daily_cap', '0');
  const tgc = await addChan({ title: 'MiniKanal', chat_id: '@minikanal', url: 'https://t.me/minikanal' });
  chats.set('@minikanal', { id: -100777, type: 'channel', title: 'MiniKanal', username: 'minikanal' });
  const yt = await db.addRefChannel({ kind: 'youtube', title: 'MiniYT', url: 'https://youtube.com/@mini' });
  const { inviter, friends: [f, g] } = await family(2);
  const U = (id, p, body) => fetch(`${url}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-dev-user': String(id), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const st = async (id) => (await U(id, '/api/state')).body;
  assert.equal((await st(f)).me.refJoin, true, 'pending friend: the app is told to show the channels');
  assert.equal((await st(inviter)).me.refJoin, false, 'not invited: nothing to show');
  assert.deepEqual((await U(inviter, '/api/ref/join')).body, { pending: false });
  const iname = (await db.getUser(inviter)).first_name;   // dev auth renames a user who opened the app
  let r = await U(f, '/api/ref/join');
  assert.equal(r.status, 200); assert.equal(r.body.pending, true); assert.equal(r.body.inviter, iname); assert.equal(r.body.stars, 35);
  assert.deepEqual(r.body.channels.map((c) => [c.kind, c.title, c.done]), [['telegram', 'MiniKanal', false], ['youtube', 'MiniYT', false]]);
  assert.equal(r.body.channels[0].url, 'https://t.me/minikanal');
  assert.match(r.body.channels[1].url, new RegExp(`^https://shop\\.example\\.test/go/${yt.id}\\?u=${f}&s=`), 'the YouTube link is this friend\'s own tracked link');
  const gl = (await U(g, '/api/ref/join')).body.channels[1].url; assert.notEqual(gl, r.body.channels[1].url, 'every friend has a different signature');
  // check before joining: not done, the marks come back, nothing paid
  r = await U(f, '/api/ref/check', {});
  assert.equal(r.body.ok, false); assert.equal(r.body.reason, 'pending'); assert.match(r.body.message, /MiniKanal/); assert.doesNotMatch(r.body.message, /<b>/);
  assert.deepEqual(r.body.channels.map((c) => c.done), [false, false]); assert.equal(await db.starsBalance(inviter), 0);
  // joins the Telegram channel + opens the YouTube link -> check pays the inviter once
  members.set(`MiniKanal:${f}`, { status: 'member' });
  assert.equal((await goFetch(r.body.channels[1].url.replace('https://shop.example.test', url))).status, 302);
  r = await U(f, '/api/ref/check', {});
  assert.deepEqual(r.body, { ok: true, inviter: iname }); assert.equal(await db.starsBalance(inviter), 35);
  assert.equal(sentTo(inviter, /35/).length >= 1, true, 'the inviter is told in the bot');
  assert.equal((await st(f)).me.refJoin, false, 'done: the app stops asking');
  assert.deepEqual((await U(f, '/api/ref/check', {})).body.ok, true, 'a second tap is harmless'); assert.equal(await db.starsBalance(inviter), 35, 'paid once');
  // a friend already in everything: opening the app settles it at once
  members.set(`MiniKanal:${g}`, { status: 'member' }); assert.equal((await goFetch(gl.replace('https://shop.example.test', url))).status, 302);
  assert.deepEqual((await U(g, '/api/ref/join')).body, { pending: false, done: true, inviter: iname }); assert.equal(await db.starsBalance(inviter), 70);
  // the page side: sheet, buttons, events allowed
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8'); const i18n = fs.readFileSync(path.join(root, 'public', 'i18n.js'), 'utf8');
  assert.ok(appJs.includes("api('/api/ref/join')") && appJs.includes("api('/api/ref/check', {})") && /refJoin && !\$\('#refJ'\)\) refJoinShow\(\)/.test(appJs));
  for (const k of ['refj_h', 'refj_p', 'refj_check', 'refj_later', 'refj_done']) assert.equal((i18n.match(new RegExp(`\\b${k}:`, 'g')) || []).length, 3, `${k} in uz / en / ru`);
  await wipeChannels(); chats.delete('@minikanal');
  ok('Mini App: an invited friend gets the channels (own links) on open, "Check" pays the inviter once, done = no more asking');
}

// ---------- mandatory subscription: every Mini App user must be in the active TELEGRAM channels (not YouTube / Instagram) ----------
{
  await wipeChannels();
  const yt = await db.addRefChannel({ kind: 'youtube', title: 'GateYT', url: 'https://youtube.com/@gate' });
  const U = (id, p, body) => fetch(`${url}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-dev-user': String(id), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const u1 = await user('Gate1');
  assert.equal((await U(u1, '/api/state')).body.gate, null, 'only a YouTube channel: nothing is mandatory');
  assert.equal((await U(u1, '/api/tts')).status, 200);
  const g1 = await addChan({ title: 'GateKanal', chat_id: '@gatekanal', url: 'https://t.me/gatekanal' });
  chats.set('@gatekanal', { id: -100888, type: 'channel', title: 'GateKanal', username: 'gatekanal' });
  let s = (await U(u1, '/api/state')).body;
  assert.deepEqual(s.gate, { channels: [{ id: g1.id, title: 'GateKanal', url: 'https://t.me/gatekanal', done: false }] }, 'a new Telegram channel locks at once (not cached under the old set)');
  assert.ok(Array.isArray(s.products), 'the state itself still loads (the join screen is drawn over it)');
  for (const [m, p, b] of [['GET', '/api/tts'], ['POST', '/api/promo/redeem', { code: 'X' }], ['POST', '/api/buy/balance', { productId: 'x' }], ['POST', '/api/topup/stars', { amount: 100 }]]) {
    const r = await U(u1, p, b); assert.equal(r.status, 403, `${m} ${p} locked`); assert.equal(r.body.gate, true); assert.match(r.body.error, /a'zo/);
  }
  assert.equal((await U(u1, '/api/lang', { lang: 'uz' })).status, 200, 'the language can still be chosen');
  // check: not a member yet -> the channel listed; joins -> open, everything works again
  let c = (await U(u1, '/api/gate/check', {})).body;
  assert.equal(c.open, false); assert.match(c.message, /GateKanal/); assert.deepEqual(c.channels.map((x) => x.done), [false]);
  members.set(`GateKanal:${u1}`, { status: 'member' });
  c = (await U(u1, '/api/gate/check', {})).body;
  assert.deepEqual(c, { open: true });
  assert.equal((await U(u1, '/api/state')).body.gate, null); assert.equal((await U(u1, '/api/tts')).status, 200);
  // left the channel: remembered as a member for a while; a fresh check locks again
  members.set(`GateKanal:${u1}`, { status: 'left' });
  assert.equal((await U(u1, '/api/tts')).status, 200, 'members are remembered for 10 minutes (no getChatMember on every tap)');
  assert.equal((await U(u1, '/api/gate/check', {})).body.open, false);
  assert.equal((await U(u1, '/api/tts')).status, 403);
  // admins are never locked; a misconfigured channel (bot not admin) never locks anybody; Telegram down does not lock either
  assert.equal((await U(9001, '/api/state')).body.gate, null, 'admin');
  const u2 = await user('Gate2');
  broken.add('GateKanal');
  assert.equal((await U(u2, '/api/state')).body.gate, null, 'misconfigured channel counts as joined'); broken.delete('GateKanal');
  const u3 = await user('Gate3');
  const orig = tg.call; tg.call = async (m, p, f) => { if (m === 'getChatMember') throw new TypeError('fetch failed'); return orig(m, p, f); };
  assert.equal((await U(u3, '/api/state')).body.gate, null, 'Telegram unreachable: no lock'); tg.call = orig;
  assert.notEqual((await U(u3, '/api/state')).body.gate, null, '...and not cached: the next request checks again');
  // a paused channel does not lock
  await db.updateRefChannel(g1.id, { active: false });
  assert.equal((await U(u3, '/api/state')).body.gate, null, 'inactive channel: nothing mandatory');
  // the page
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes("api('/api/gate/check', {})") && appJs.includes('if (d.gate) gateShow(d.gate)') && !/data-gatelater|gate.*Keyinroq/.test(appJs), 'join screen without a close button');
  await wipeChannels(); chats.delete('@gatekanal');
  ok('mandatory subscription: active Telegram channels lock every Mini App API but state / lang / check; YouTube not mandatory; admins, misconfigured channel, Telegram down never lock');
}

// ---------- admin API ----------
{
  await wipeChannels();
  let cookie = '';
  const call = async (p, body, hdr = {}) => {
    const r = await fetch(`${url}/telegram-plugin/api${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-admin': '1' }), ...hdr }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  assert.equal((await call('/referral')).status, 401);
  const li = await fetch(`${url}/telegram-plugin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin': '1' }, body: JSON.stringify({ login: 'boss', password: 'correct-horse-battery' }) });
  assert.equal(li.status, 200); cookie = li.headers.get('set-cookie').split(';')[0];
  // CSRF
  for (const p of ['/referral/settings', '/referral/channels', '/referral/channels/1', '/referral/channels/1/delete', '/referral/channels/1/move', '/referral/channels/1/check']) {
    const r = await fetch(`${url}/telegram-plugin/api${p}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' }); assert.equal(r.status, 403, p);
  }
  let o = (await call('/referral')).body;
  assert.deepEqual(Object.keys(o).sort(), ['channels', 'dailyCap', 'stars', 'stats']); assert.equal(o.stars, 35); assert.equal(o.dailyCap, 0); assert.deepEqual(o.channels, []);
  assert.deepEqual(Object.keys(o.stats).sort(), ['invited', 'pending', 'rewarded', 'starsPaid', 'today']);
  // settings
  for (const [b, field] of [[{ stars: 0 }, 'stars'], [{ stars: 10001 }, 'stars'], [{ stars: 'abc' }, 'stars'], [{ stars: 3.5 }, 'stars'], [{ stars: '' }, 'stars'], [{ dailyCap: -1 }, 'dailyCap'], [{ dailyCap: 'x' }, 'dailyCap'], [{ dailyCap: 100001 }, 'dailyCap'], [{ stars: 40, dailyCap: -3 }, 'dailyCap']]) {
    const r = await call('/referral/settings', b); assert.equal(r.status, 400, JSON.stringify(b)); assert.equal(r.body.field, field); assert.ok(r.body.error);
  }
  assert.equal(core.refStars(), 35, 'a rejected request changes nothing');
  assert.equal((await call('/referral/settings', { stars: 40, dailyCap: 5 })).status, 200); assert.equal(core.refStars(), 40); assert.equal(core.refDailyCap(), 5);
  assert.equal((await call('/referral/settings', { stars: '25', dailyCap: '0' })).status, 200); assert.equal(core.refStars(), 25); assert.equal(core.refDailyCap(), 0);
  assert.equal((await call('/referral/settings', { stars: 10000 })).status, 200); assert.equal(core.refStars(), 10000); assert.equal((await call('/referral/settings', { stars: 35 })).status, 200);
  assert.equal((await call('/settings')).body.referral_percent, undefined, 'the % field is gone from GET /settings');
  ok('admin: auth + CSRF on every referral route; GET /referral shape; settings validated (stars 1..10000, dailyCap 0..100000) with field names');

  // adding channels
  const admChat = { id: -1004, type: 'channel', title: 'Admin Channel', username: 'admchan' }; chats.set('@admchan', admChat); chats.set('-1004', admChat); botAdminIn.add('Admin Channel');
  chats.set('-1005', { id: -1005, type: 'channel', title: 'Secret Channel' });
  let r = await call('/referral/channels', { kind: 'telegram', chat: 't.me/admchan' });
  assert.equal(r.status, 200); let tgch = r.body.channel;
  assert.deepEqual({ ...tgch, id: 0, created_at: 0, sort_order: 0 }, { id: 0, kind: 'telegram', title: 'Admin Channel', url: 'https://t.me/admchan', chat_id: '-1004', active: true, sort_order: 0, check_state: 'ok', created_at: 0 });
  r = await call('/referral/channels', { kind: 'telegram', chat: '@admchan', title: 'Dup' }); assert.equal(r.status, 409); assert.equal(r.body.field, 'chat');
  r = await call('/referral/channels', { kind: 'telegram', chat: 'x y' }); assert.equal(r.status, 400); assert.equal(r.body.field, 'chat');
  r = await call('/referral/channels', { kind: 'telegram', chat: '@missingchan' }); assert.equal(r.status, 400); assert.equal(r.body.field, 'chat'); assert.match(r.body.error, /ADMIN/);
  r = await call('/referral/channels', { kind: 'telegram', chat: '-1005' }); assert.equal(r.status, 400); assert.equal(r.body.field, 'url', 'a private channel needs an invite link');
  r = await call('/referral/channels', { kind: 'telegram', chat: '-1005', url: 'javascript:alert(1)' }); assert.equal(r.status, 400); assert.equal(r.body.field, 'url');
  r = await call('/referral/channels', { kind: 'telegram', chat: '-1005', url: 'https://t.me/+AbCdEf', title: 'Maxfiy' }); assert.equal(r.status, 200);
  assert.deepEqual([r.body.channel.title, r.body.channel.url, r.body.channel.chat_id, r.body.channel.check_state], ['Maxfiy', 'https://t.me/+AbCdEf', '-1005', 'not_admin']);
  const priv = r.body.channel;
  r = await call('/referral/channels', { kind: 'youtube', title: 'YouTube', url: 'https://youtube.com/@x' }); assert.equal(r.status, 200); assert.equal(r.body.warning, undefined); assert.equal(r.body.channel.chat_id, null); assert.equal(r.body.channel.check_state, 'unknown'); const yt = r.body.channel;
  r = await call('/referral/channels', { kind: 'instagram', title: 'Insta', url: 'https://example.com/me' }); assert.equal(r.status, 200); assert.match(r.body.warning, /Instagram/, 'a wrong host is a warning, not an error'); const ig = r.body.channel;
  r = await call('/referral/channels', { kind: 'other', title: 'Sayt', url: 'http://example.org/join' }); assert.equal(r.status, 200); const other = r.body.channel;
  for (const [b, field] of [[{ kind: 'youtube', title: 'X', url: 'ftp://example.com/x' }, 'url'], [{ kind: 'youtube', title: 'X', url: 'javascript:alert(1)' }, 'url'], [{ kind: 'other', title: 'X', url: 'data:text/html,hi' }, 'url'],
    [{ kind: 'other', title: 'X', url: '//example.com' }, 'url'], [{ kind: 'other', title: 'X', url: 'https://exa mple.com' }, 'url'], [{ kind: 'other', title: 'X' }, 'url'],
    [{ kind: 'other', title: '', url: 'https://example.com' }, 'title'], [{ kind: 'other', title: 'Y', url: 'x' }, 'url'], [{ kind: 'weird', title: 'X', url: 'https://example.com' }, 'kind'], [{ title: 'X', url: 'https://example.com' }, 'kind']]) {
    const x = await call('/referral/channels', b); assert.equal(x.status, 400, JSON.stringify(b)); assert.equal(x.body.field, field, JSON.stringify(b));
  }
  assert.deepEqual((await call('/referral')).body.channels.map((c) => c.title), ['Admin Channel', 'Maxfiy', 'YouTube', 'Insta', 'Sayt'], 'added in order');
  ok('admin: add channels (telegram verified through getChat / getChatMember, private needs an invite link, duplicates 409, host mismatch = warning, only http(s) urls, Uzbek errors with field)');

  // edit / toggle / move / check / delete
  r = await call(`/referral/channels/${yt.id}`, { title: 'YT 2', url: 'https://youtu.be/abc', active: false }); assert.equal(r.status, 200); assert.deepEqual([r.body.channel.title, r.body.channel.url, r.body.channel.active], ['YT 2', 'https://youtu.be/abc', false]);
  assert.deepEqual((await core.refChannels()).map((c) => c.title), ['Admin Channel', 'Maxfiy', 'Insta', 'Sayt'], 'inactive channels are not required');
  r = await call(`/referral/channels/${yt.id}`, { active: true }); assert.equal(r.body.channel.title, 'YT 2', 'a partial update keeps the other fields'); assert.equal(r.body.channel.active, true);
  for (const [b, field] of [[{ title: '  ' }, 'title'], [{ url: 'ftp://x.y' }, 'url'], [{ url: '' }, 'url']]) { const x = await call(`/referral/channels/${yt.id}`, b); assert.equal(x.status, 400); assert.equal(x.body.field, field); }
  assert.equal((await call('/referral/channels/999999', { title: 'x' })).status, 404); assert.equal((await call('/referral/channels/999999/delete', {})).status, 404); assert.equal((await call('/referral/channels/999999/move', { dir: 1 })).status, 404);
  const order = async () => (await call('/referral')).body.channels.map((c) => c.title);
  assert.equal((await call(`/referral/channels/${yt.id}/move`, { dir: -1 })).body.moved, true); assert.deepEqual(await order(), ['Admin Channel', 'YT 2', 'Maxfiy', 'Insta', 'Sayt']);
  assert.equal((await call(`/referral/channels/${yt.id}/move`, { dir: 1 })).body.moved, true); assert.deepEqual(await order(), ['Admin Channel', 'Maxfiy', 'YT 2', 'Insta', 'Sayt']);
  assert.equal((await call(`/referral/channels/${tgch.id}/move`, { dir: -1 })).body.moved, false, 'the first cannot go up'); assert.equal((await call(`/referral/channels/${other.id}/move`, { dir: 1 })).body.moved, false, 'the last cannot go down');
  assert.equal((await call(`/referral/channels/${yt.id}/move`, { dir: 0 })).status, 400); assert.equal((await call(`/referral/channels/${yt.id}/move`, { dir: 'up' })).status, 400); assert.deepEqual(await order(), ['Admin Channel', 'Maxfiy', 'YT 2', 'Insta', 'Sayt']);
  assert.deepEqual((await core.refChannels()).map((c) => c.title), ['Admin Channel', 'Maxfiy', 'YT 2', 'Insta', 'Sayt'], 'customers see the same order');
  // re-check a telegram channel
  botAdminIn.delete('Admin Channel'); r = await call(`/referral/channels/${tgch.id}/check`, {}); assert.equal(r.status, 200); assert.equal(r.body.channel.check_state, 'not_admin');
  botAdminIn.add('Admin Channel'); r = await call(`/referral/channels/${tgch.id}/check`, {}); assert.equal(r.body.channel.check_state, 'ok'); assert.equal((await db.getRefChannel(tgch.id)).check_state, 'ok');
  chats.delete('@admchan'); chats.delete('-1004'); r = await call(`/referral/channels/${tgch.id}/check`, {}); assert.equal(r.body.channel.check_state, 'not_found'); chats.set('@admchan', admChat); chats.set('-1004', admChat);
  assert.equal((await call(`/referral/channels/${tgch.id}/check`, {})).body.channel.check_state, 'ok');
  { const o = tg.call; tg.call = async (m, p, x) => { if (m === 'getChat') throw new Error('fetch failed'); return o(m, p, x); };   // transient Telegram failure keeps the stored state
    r = await call(`/referral/channels/${tgch.id}/check`, {}); tg.call = o; assert.equal(r.status, 200); assert.equal(r.body.unreachable, true); assert.equal((await db.getRefChannel(tgch.id)).check_state, 'ok'); }
  assert.equal((await call(`/referral/channels/${yt.id}/check`, {})).status, 400, 'only telegram channels can be verified');
  r = await call(`/referral/channels/${priv.id}/delete`, {}); assert.equal(r.status, 200); assert.equal(await db.getRefChannel(priv.id), null);
  // deleting a channel removes its clicks, and a friend who clicked it is not stuck
  const f = (await family(1)).friends[0]; await db.recordRefClick(f, ig.id); assert.equal((await db.refClicks(f)).size, 1);
  assert.equal((await call(`/referral/channels/${ig.id}/delete`, {})).status, 200); assert.equal((await db.refClicks(f)).size, 0);
  // the 10-channel ceiling
  for (let i = (await db.refChannels()).length; i < 10; i++) assert.equal((await call('/referral/channels', { kind: 'other', title: 'C' + i, url: `https://example.com/${i}` })).status, 200);
  assert.equal((await call('/referral/channels', { kind: 'other', title: 'Eleven', url: 'https://example.com/11' })).status, 409);
  ok('admin: edit (partial, validated), toggle active, move up / down (edges), re-check telegram (ok / not_admin / not_found), delete (clicks cascade), 10-channel ceiling, 404 for unknown ids');

  // stats + dashboard + users
  await wipeChannels();
  const fam = await family(3); await core.checkReferral(fam.friends[0]); await core.checkReferral(fam.friends[1]);
  o = (await call('/referral')).body; assert.ok(o.stats.invited >= 3 && o.stats.rewarded >= 2 && o.stats.pending >= 1 && o.stats.starsPaid >= 70 && o.stats.today >= 2);
  const st = await db.referralStats(); assert.deepEqual(o.stats, st);
  const dsh = (await call('/dashboard')).body; assert.deepEqual(dsh.referral, st); assert.ok(dsh.inviters.every((x) => 'stars' in x));
  const ul = (await call(`/users?q=${fam.inviter}`)).body.rows[0]; assert.equal(ul.referral_stars, 70); assert.equal(ul.referrals_pending, 1); assert.equal(ul.referrals_rewarded, 2); assert.equal(ul.referrals_count, 3);
  const ud = (await call(`/users/${fam.inviter}`)).body; assert.equal(ud.profile.referral_stars, 70); assert.deepEqual(ud.refs.map((x) => x.status).sort(), ['pending', 'rewarded', 'rewarded']); assert.deepEqual(ud.refs.map((x) => x.bonus_stars).sort((a, b) => a - b), [0, 35, 35]);
  assert.equal((await call('/payments?type=bonus')).body.rows.filter((x) => x.user_id === fam.inviter).length, 2, 'Stars rewards appear in the payments list as referral bonuses');
  ok('admin: GET /referral stats, /dashboard.referral, users list / detail carry referral_stars, referrals_pending / rewarded, per-friend status + bonus_stars');
}

// ---------- i18n ----------
{
  for (const l of LANGS) {
    const s = TABLES[l].ref_rewarded('A<b>&"', 35, 1234);
    assert.equal(typeof s, 'string'); assert.ok(s.includes('A&lt;b&gt;&amp;"'), `${l}: the friend's name is HTML-escaped`); assert.ok(s.includes('+35 ⭐') && s.includes('1 234 ⭐'), l); assert.ok(!/undefined|NaN/.test(s));
  }
  assert.equal(new Set(LANGS.map((l) => TABLES[l].ref_rewarded('x', 1, 1))).size, 3, 'three different translations');
  ok('ref_rewarded(name, stars, balance) exists in uz / en / ru, escapes the name');
  // every referral key exists in all three languages with the same type and arity; the inviter notice shows Stars, not a percent
  for (const k of ['ref_rewarded', 'ref_joined', 'ref_join', 'ref_join_done', 'btn_ref_check', 'ref_missing', 'ref_capped', 'ref_retry', 'home', 'profile', 'refs']) {
    for (const l of LANGS) assert.ok(k in TABLES[l], `${l}: missing key ${k}`);
    assert.equal(new Set(LANGS.map((l) => typeof TABLES[l][k])).size, 1, `${k}: same type in every language`);
    if (typeof TABLES.uz[k] === 'function') assert.equal(new Set(LANGS.map((l) => TABLES[l][k].length)).size, 1, `${k}: same arity in every language`);
  }
  for (const l of LANGS) { const j = TABLES[l].ref_joined('Ali', 35); assert.ok(j.includes('35') && !/%/.test(j), `${l}: ref_joined shows Stars, not a percent`); }
  ok('referral i18n keys: present in uz / en / ru with equal type and arity, Stars wording without percent');
}

console.log(`\nALL ${n} REFERRAL CHECKS PASSED`);
server.close(); await db.close(); process.exit(0);
