import crypto from 'node:crypto';
import { esc, fmt } from './util.mjs';
import { aspectLabel } from './format.mjs';
import { tr, LANGS, TABLES, isLang } from './i18n.mjs';
import { SECTIONS, isSection } from './sections.mjs';
import { cleanText, charCount } from './tts.mjs';
import { tagCatalog, cueCount } from './tts-tags.mjs';
import { newMcpKey, mcpKeyHash } from './mcp.mjs';

const PAGE = 8;
const BUY_PAGE = 20;   // purchases per page of "Xaridlarim"
const PROFILE_ITEMS = 15;   // distinct products listed in the profile (the rest: "... and K more")
const ITEM_EMOJI = { plugin: '🎬', program: '💻', ai: '🤖' };
// "where did the customer come from": a screen's back button returns there. Only known screens are accepted from callback data.
// A list opened from the section chooser carries "cs" (or "cs:<where the chooser itself came from>"), so its back button leads to the chooser.
const RET_BASE = /^(home|my|my:pf|pf|about|dm:\d+)$/;
const RET_OK = /^(?:home|my|my:pf|pf|about|dm:\d+|cs(?::(?:home|my|my:pf|pf|about|dm:\d+))?)$/;
const retArg = (s) => (RET_OK.test(s || '') ? s : '');
const baseArg = (s) => (RET_BASE.test(s || '') ? s : '');
// "12.05 14:30" in Tashkent time (UTC+5): tells apart several purchases of the same repeatable product
const shortDate = (ts) => {
  const d = new Date(new Date(ts).getTime() + 5 * 3600e3);
  if (Number.isNaN(d.getTime())) return '';
  const p2 = (n) => String(n).padStart(2, '0');
  return `${p2(d.getUTCDate())}.${p2(d.getUTCMonth() + 1)} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
};
// a raw text cut so that its HTML-escaped form fits `budget` characters (an emoji is never split in half)
function fitEsc(raw, budget) {
  const s = String(raw ?? '').trim();
  if (budget < 8) return '';
  if (esc(s).length <= budget) return esc(s);
  let lo = 0; let hi = s.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (esc(s.slice(0, mid)).length <= budget - 1) lo = mid; else hi = mid - 1; }
  let cut = s.slice(0, lo);
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  return `${esc(cut.trimEnd())}…`;
}
const withRet = (base, ret) => (ret ? `${base}:${ret}` : base);
const enc = encodeURIComponent;

export function createBot({ db, tg, core, env }) {
  const { tgSafe } = core;
  let me = null;
  const webhookSecret = crypto.createHash('sha256').update('wh:' + env.BOT_TOKEN).digest('hex').slice(0, 48);
  const send = (chat_id, text, extra = {}) => tgSafe('sendMessage', { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  const answer = (id, text, alert = false) => tgSafe('answerCallbackQuery', { callback_query_id: id, text, show_alert: alert });
  const refLink = (code) => `https://t.me/${me?.username}?start=ref_${code}`;
  const backRow = (cb = 'home', t = tr('uz')) => [{ text: t.back, callback_data: cb }];
  // the customer's language: one cheap lookup per screen
  const tOf = async (userId) => tr((await db.getUser(userId))?.lang);

  // ---------- catalog views ----------
  // a message that must never be edited or deleted by navigation buttons: it carries credentials (protected content)
  const keep = (m) => !!m?.has_protected_content;
  const canEdit = (m) => !!(m?.text && !keep(m));

  // plugin card caption (unchanged since the plugin-only days)
  function caption(p, owned, t) {
    p = core.texts.localize(p, t.code);   // tagline / description / features in the customer's language
    const feats = p.features.map((f) => `✅ ${esc(f)}`).join('\n');
    const tail = owned ? t.owned_tail : t.price_tail(p.price_uzs, starsShown() ? p.price_stars : 0);
    const head = `🎬 <b>${esc(p.name)}</b> · <i>v${p.version}</i>\n<i>${esc(p.tagline)}</i>\n🎞 <b>${t.format[p.format] || t.format.adaptive}</b>${p.aspect ? ` · ${aspectLabel(p.aspect)}` : ''}`;
    let c = `${head}\n\n<blockquote>${esc(p.description)}</blockquote>\n\n<b>${t.whats_inside}</b>\n<blockquote>${feats}</blockquote>\n\n${tail}`;
    if (c.length > 1000) c = `${head}\n\n<b>${t.whats_inside}</b>\n<blockquote>${feats}</blockquote>\n\n${tail}`;
    return c;
  }

  // program / AI product card text. st = { owned, bought }; limit = 1000 for a photo / video caption, ~3900 for a plain message.
  // The description is the first thing to shrink, then the feature list; name, kind, price and stock state always stay.
  function itemCaption(p, st, t, limit) {
    p = core.texts.localize(p, t.code);
    const ver = p.section === 'program' && p.version ? ` · <i>v${esc(p.version)}</i>` : '';
    const head = `${ITEM_EMOJI[p.section] || '📦'} <b>${esc(p.name)}</b>${ver}${p.tagline ? `\n<i>${esc(p.tagline)}</i>` : ''}\n${t.card_meta(esc(t.dk[p.delivery] || p.delivery), p.duration)}`;
    const feats = p.features.length ? `<b>${t.whats_inside}</b>\n<blockquote>${p.features.map((f) => `✅ ${esc(f)}`).join('\n')}</blockquote>` : '';
    const tail = [];
    if (st.owned) tail.push(t.owned_tail);
    else {
      tail.push(t.price_tail(p.price_uzs, starsShown() ? p.price_stars : 0));
      if (st.held) tail.push(t.held_line);
      else if (p.soldOut) tail.push(t.soldout_line);
      else if (p.stockBased && p.stockMode === 'unique' && p.stock && p.stock.available <= 5) tail.push(t.stock_left(p.stock.available));
      if (st.bought > 0) tail.push(t.bought_n(st.bought));
    }
    const build = (desc, withFeats) => [head, desc ? `<blockquote>${desc}</blockquote>` : '', withFeats ? feats : '', tail.join('\n')].filter(Boolean).join('\n\n');
    let c = build(p.description ? esc(p.description) : '', true);
    if (c.length <= limit) return c;
    const budget = limit - build('', true).length - 40;
    if (p.description && budget > 60) {
      c = build(fitEsc(p.description, budget), true);
      if (c.length <= limit) return c;
    }
    c = build('', true);
    if (c.length <= limit) return c;
    return build('', false);
  }

  // the section's products in the order of its list; plugins keep today's rule (everything is listed, off-sale ones in red)
  const listOf = (section) => (section === 'plugin' ? core.allProducts().filter((p) => p.section === 'plugin') : core.listedProducts(section));
  // back button of a product card: the list page that holds the product (carries the chooser address, if any)
  function listBack(p, ret) {
    const sec = p.section || 'plugin';
    const idx = listOf(sec).findIndex((x) => x.id === p.id);
    const page = idx > 0 ? Math.floor(idx / PAGE) : 0;
    return withRet(sec === 'plugin' ? `pg:${page}` : `sl:${sec}:${page}`, ret);
  }

  // the Stars price is mentioned only while a Stars method is switched on
  const starsShown = () => core.payOn('stars') || core.payOn('wallet');
  // the payment buttons of a product, so'm first: Click, so'm balance (when it covers the price), card; then Stars, Stars wallet.
  // Only the methods the admin switched on (admin panel -> Sozlamalar -> To'lov usullari).
  async function payRows(p, userId, t) {
    const rows = [];
    const u = await db.getUser(userId);
    if (core.payOn('click')) rows.push([{ text: t.btn_buy_click(p.price_uzs), callback_data: `bk:${p.id}`, style: 'success' }]);
    if (core.payOn('balance') && u && u.balance_uzs >= p.price_uzs) rows.push([{ text: t.btn_buy_balance(p.price_uzs), callback_data: `bb:${p.id}`, style: 'success' }]);
    if (core.payOn('card')) rows.push([{ text: t.btn_buy_card(p.price_uzs), callback_data: `bc:${p.id}`, style: 'success' }]);
    if (core.payOn('stars')) rows.push([{ text: t.btn_buy_stars(p.price_stars), callback_data: `bs:${p.id}` }]);
    if (core.payOn('wallet') && u && u.balance_stars >= p.price_stars) rows.push([{ text: t.btn_buy_wallet(p.price_stars, u.balance_stars), callback_data: `bw:${p.id}` }]);
    return rows;
  }
  const appRow = (p, t) => {
    const base = core.httpsUrl();
    return base ? [[{ text: t.btn_open_app, web_app: { url: `${base}/?p=${encodeURIComponent(p.id)}` } }]] : [];
  };

  // The customer's own unpaid orders of this unique-stock product that hold an item right now (a Stars invoice or card instructions
  // they already received). They are why the product can look "sold out" to them while the item is in fact reserved for them.
  async function heldOrders(userId, p) {
    if (!p.stockBased || p.stockMode !== 'unique') return [];
    const open = [];
    const stars = await db.openStarsOrder(userId, p.id);
    if (stars) open.push(stars);
    const card = await db.latestAwaiting(userId);
    if (card && card.product_id === p.id) open.push(card);
    const held = [];
    for (const o of open) if (await db.holdsStock(o.id)) held.push(o);
    return held;
  }

  // One purchase action at a time per customer and product: a double tap (two callbacks handled at once) must not create two orders
  // that each hold an item, or pay twice for a single press.
  const queues = new Map();
  function serial(key, fn) {
    const run = (queues.get(key) || Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => {});
    queues.set(key, tail);
    tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return run;
  }

  // Creating a Stars / card order when the last item is held by this customer's own OTHER unpaid order of the product (e.g. a Stars invoice,
  // and now they choose card): that order is cancelled - freeing the item - and the creation is retried once.
  async function orderFreeingOwnHold(userId, p, make) {
    try { return await make(); }
    catch (e) {
      if (e?.code !== 'SOLD_OUT') throw e;
      const held = await heldOrders(userId, p);
      if (!held.length) throw e;
      for (const o of held) await db.setStatus(o.id, 'cancelled');
      return make();
    }
  }

  // Wallet / balance payment. A buyer who holds the last item through their own unpaid order is told "sold out" by the payment itself
  // (the item is reserved, so nothing is free): their own open orders for this product are cancelled - that frees the item - and the payment
  // is retried once. Only done when they can afford it, so a failed attempt never costs them their hold for nothing.
  async function payFreeingOwnHold(userId, p, affordable, attempt) {
    const r = await attempt();
    if (r.error !== 'soldout' || !(await affordable())) return r;
    const held = await heldOrders(userId, p);
    if (!held.length) return r;
    for (const o of held) await db.setStatus(o.id, 'cancelled');
    return attempt();
  }

  async function productKeyboard(p, userId, ret = '', t = tr('uz')) {
    const rows = [];
    const paid = await db.paidOrderFor(userId, p.id);
    if (paid) rows.push([{ text: t.btn_dl_again, callback_data: `dl:${paid.id}` }]);
    else rows.push(...await payRows(p, userId, t));
    rows.push(...appRow(p, t));
    rows.push(backRow(listBack(p, ret), t));
    return { inline_keyboard: rows };
  }

  // program / AI card buttons. `last` = the customer's latest paid order of this product (or null).
  // Repeatable (AI) products keep their pay buttons after a purchase; one-time products swap them for "send again".
  // A sold-out card keeps its pay buttons for the customer who holds the last item (`held`): it is theirs to pay for.
  async function itemKeyboard(p, userId, ret, t, last, held = false) {
    const rows = [];
    const canPay = !p.soldOut || held;
    if (p.repeatable) {
      if (canPay) rows.push(...await payRows(p, userId, t));
      if (last) rows.push([{ text: t.btn_my_data, callback_data: `dl:${last.id}` }]);
    } else if (last) rows.push([{ text: p.delivery === 'file' ? t.btn_dl_again : t.btn_my_data, callback_data: `dl:${last.id}` }]);
    else if (canPay) rows.push(...await payRows(p, userId, t));
    rows.push(...appRow(p, t));
    rows.push(backRow(listBack(p, ret), t));
    return { inline_keyboard: rows };
  }

  // the upload argument of sendVideo for a preview video, or null
  async function previewFiles(p) {
    if (p.previewFile) return { video: { path: p.previewFile, filename: `${p.id}.mp4` } };
    if (p.previewKey && core.storage) {
      const buf = await core.storage.getBuffer(p.previewKey).catch((e) => { console.error('[preview]', e.message); return null; });
      if (buf) return { video: { buffer: buf, filename: `${p.id}.mp4` } };
    }
    return null;
  }

  async function showProduct(chatId, userId, id, ret = '') {
    const t = await tOf(userId);
    const p = core.product(id);
    if (!p?.listed) return send(chatId, t.product_gone);
    if (p.section !== 'plugin') return showItemCard(chatId, userId, p, ret, t);
    const owned = await core.owns(userId, id);
    // cache key changes whenever the preview video is replaced (new storage key / file)
    const key = `vid:${p.id}:${p.previewKey || p.previewSize || p.size}:${p.mediaVer}`;
    const cached = db.getCache(key);
    const markup = await productKeyboard(p, userId, ret, t);
    const files = cached ? null : await previewFiles(p);
    const r = (cached || files) ? await tgSafe('sendVideo', { chat_id: chatId, video: cached || undefined, caption: caption(p, owned, t), parse_mode: 'HTML', supports_streaming: true, reply_markup: markup }, files) : null;
    if (r?.video?.file_id) await db.putCache(key, r.video.file_id);
    else if (!r) await send(chatId, caption(p, owned, t), { reply_markup: markup });
  }

  // program / AI card: preview video if there is one, else the cover photo, else plain text (each step is also the fallback of the one before)
  async function showItemCard(chatId, userId, p, ret, t) {
    const mine = (await db.userPaid(userId)).filter((o) => o.product_id === p.id);
    const held = p.soldOut && (!mine.length || p.repeatable) && (await heldOrders(userId, p)).length > 0;
    const st = { owned: !p.repeatable && mine.length > 0, bought: p.repeatable ? mine.length : 0, held };
    const markup = await itemKeyboard(p, userId, ret, t, mine[0] || null, held);
    const cap = itemCaption(p, st, t, 1000);
    const sendMedia = async (method, field, key, getFiles, pick, extra = {}) => {
      const base = { chat_id: chatId, caption: cap, parse_mode: 'HTML', reply_markup: markup, ...extra };
      const cached = db.getCache(key);
      let res = cached ? await tgSafe(method, { ...base, [field]: cached }) : null;
      if (!res) {   // no cached file_id, or Telegram no longer accepts it: upload the file itself
        const files = await getFiles();
        if (files) res = await tgSafe(method, base, files);
      }
      const fid = res && pick(res);
      if (fid && fid !== cached) await db.putCache(key, fid);
      return res;
    };
    let r = null;
    if (p.hasPreview) r = await sendMedia('sendVideo', 'video', `vid:${p.id}:${p.previewKey || p.previewSize || p.size}:${p.mediaVer}`, () => previewFiles(p), (x) => x.video?.file_id, { supports_streaming: true });
    if (!r && p.hasCover) r = await sendMedia('sendPhoto', 'photo', `img:${p.id}:${p.posterKey || p.posterFile || 'cover'}:${p.mediaVer}`, () => core.coverUpload(p), (x) => (Array.isArray(x.photo) ? x.photo.at(-1)?.file_id : null));
    if (!r) await send(chatId, itemCaption(p, st, t, 3900), { reply_markup: markup });
  }

  // ----- section chooser + section lists -----
  async function chooserView(userId, origin = '') {
    const t = await tOf(userId);
    const all = core.allProducts();
    const ret = origin && origin !== 'home' ? `cs:${origin}` : 'cs';   // every list opened from here returns to this chooser
    const rows = SECTIONS.map((s) => [{
      text: t.btn_sec(s, all.filter((p) => p.section === s && p.listed).length),
      callback_data: s === 'plugin' ? `pg:0:${ret}` : `sl:${s}:0:${ret}`,
    }]);
    const base = core.httpsUrl();
    if (base) rows.push([{ text: t.btn_open_app, web_app: { url: base } }]);
    rows.push(backRow(origin || 'home', t));
    return { text: t.choose_head, markup: { inline_keyboard: rows } };
  }

  async function listView(section, page, userId, ret = '') {
    const t = await tOf(userId);
    const all = listOf(section);
    const backTo = ret || (section === 'plugin' ? 'home' : 'cs');
    if (!all.length) return { text: section === 'plugin' ? t.catalog_empty : t.sec_empty(section), markup: { inline_keyboard: [backRow(backTo, t)] } };
    const owned = new Set((await db.userPaid(userId)).map((o) => o.product_id));
    const pages = Math.max(1, Math.ceil(all.length / PAGE));
    page = Math.min(Math.max(0, Number(page) || 0), pages - 1);
    const slice = all.slice(page * PAGE, page * PAGE + PAGE);
    const to = (n) => withRet(section === 'plugin' ? `pg:${n}` : `sl:${section}:${n}`, ret);
    const rows = slice.map((p) => {
      if (section === 'plugin') {
        return p.available
          ? [{ text: `${owned.has(p.id) ? '✔️' : '🎬'} ${p.name} - ${fmt(p.price_uzs)} ${t.uzs_short}`, callback_data: withRet(`p:${p.id}`, ret), style: 'success' }]
          : [{ text: t.cat_unavail(p.name), callback_data: `na:${p.id}`, style: 'danger' }];
      }
      // programs / AI products: a sold-out card still opens (it says "Tugagan" and offers no pay buttons)
      if (p.soldOut) return [{ text: t.btn_soldout(p.name), callback_data: withRet(`p:${p.id}`, ret), style: 'danger' }];
      const mark = owned.has(p.id) && !p.repeatable ? '✔️' : ITEM_EMOJI[p.section];
      return [{ text: `${mark} ${p.name}${p.duration ? ` · ${p.duration}` : ''} - ${fmt(p.price_uzs)} ${t.uzs_short}`, callback_data: withRet(`p:${p.id}`, ret), style: 'success' }];
    });
    const nav = [];
    if (page > 0) nav.push({ text: '⬅️', callback_data: to(page - 1), style: 'danger' });
    nav.push({ text: `${page + 1}/${pages}`, callback_data: 'noop' });
    if (page < pages - 1) nav.push({ text: '➡️', callback_data: to(page + 1), style: 'danger' });
    rows.push(nav);
    const base = core.httpsUrl();
    if (base) rows.push([{ text: t.btn_open_app, web_app: { url: base } }]);
    rows.push(backRow(backTo, t));
    const live = all.filter((p) => p.available).length;
    return { text: section === 'plugin' ? t.cat_head(all.length, live) : t.sec_head(section, all.length, live), markup: { inline_keyboard: rows } };
  }

  // shows a screen in place of the pressed message: text messages are edited, media cards (video / photo / invoice) are replaced,
  // everything else (a delivered file, a message with credentials) stays and the screen arrives as a new message
  async function screen(cb, v) {
    const m = cb.message;
    const chat = m?.chat?.id ?? cb.from.id;
    if (canEdit(m)) return tgSafe('editMessageText', { chat_id: chat, message_id: m.message_id, text: v.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: v.markup });
    if (m && !keep(m) && (m.video || m.photo || m.invoice)) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
    return send(chat, v.text, { reply_markup: v.markup });
  }
  const sendChooser = async (chatId, userId) => { const v = await chooserView(userId); return send(chatId, v.text, { reply_markup: v.markup }); };

  // ----- purchases ("Xaridlarim"): every paid order, newest first; repeatable products once per order with the date -----
  async function purchasesView(userId, back = 'home', page = 0) {
    const t = await tOf(userId);
    const paid = await db.userPaid(userId);
    if (!paid.length) return { text: t.purchases_none, markup: { inline_keyboard: [[{ text: t.btn_catalog, callback_data: withRet('cs', back === 'pf' ? 'my:pf' : 'my') }], backRow(back, t)] } };
    const pages = Math.max(1, Math.ceil(paid.length / BUY_PAGE));
    page = Math.min(Math.max(0, Number(page) || 0), pages - 1);
    const rows = paid.slice(page * BUY_PAGE, (page + 1) * BUY_PAGE).map((o) => {
      const p = core.product(o.product_id);
      const name = p?.name || o.product_id;
      const label = !p || p.section === 'plugin' ? `⬇️ ${name}` : `${ITEM_EMOJI[p.section] || '📦'} ${name}${p.repeatable ? ` · ${shortDate(o.paid_at)}` : ''}`;
      return [{ text: label, callback_data: `dm:${o.id}` }];
    });
    if (pages > 1) {
      const sfx = back === 'pf' ? ':pf' : '';
      const nav = [];
      if (page > 0) nav.push({ text: '⬅️', callback_data: page - 1 === 0 ? (back === 'pf' ? 'my:pf' : 'my') : `mp:${page - 1}${sfx}`, style: 'danger' });
      nav.push({ text: `${page + 1}/${pages}`, callback_data: 'noop' });
      if (page < pages - 1) nav.push({ text: '➡️', callback_data: `mp:${page + 1}${sfx}`, style: 'danger' });
      rows.push(nav);
    }
    rows.push(backRow(back, t));
    return { text: t.purchases_head(paid.length, page, pages), markup: { inline_keyboard: rows } };
  }
  async function sendPurchases(chatId, userId) {
    const v = await purchasesView(userId);
    return send(chatId, v.text, { reply_markup: v.markup });
  }


  // ---------- home / profile / referral ----------
  function homeView(firstName, t) {
    const base = core.httpsUrl();
    const rows = [];
    if (base) rows.push([{ text: t.btn_shop, web_app: { url: base }, style: 'success' }]);
    rows.push([{ text: t.btn_catalog, callback_data: 'cs' }, { text: t.btn_profile, callback_data: 'pf' }]);
    if (core.tts.enabled()) rows.push([{ text: t.btn_tts, callback_data: 'tt', style: 'success' }]);
    rows.push([{ text: t.btn_my, callback_data: 'my' }, { text: t.btn_about, callback_data: 'about' }]);
    rows.push([{ text: t.btn_lang, callback_data: 'lg:home', style: 'danger' }]);
    return { text: t.home(firstName, core.refStars()), markup: { inline_keyboard: rows } };
  }

  // "What is a plugin?" - plain-language explanation for first-time buyers
  function aboutView(t) {
    return { text: t.about, markup: { inline_keyboard: [[{ text: t.btn_open_catalog, callback_data: 'cs:about', style: 'success' }], backRow('home', t)] } };
  }

  async function profileView(userId) {
    const t = await tOf(userId);
    const p = await db.profile(userId);
    if (!p) return { text: t.profile_missing, markup: { inline_keyboard: [] } };
    const link = refLink(p.referral_code);
    // purchases: one line per product (a repeatable product bought N times is "Name ×N"), newest first, capped so the profile always fits a message
    const counts = new Map();
    for (const o of await db.userPaid(userId)) counts.set(o.product_id, (counts.get(o.product_id) || 0) + 1);
    const names = [...counts].map(([id, n]) => `${core.product(id)?.name || id}${n > 1 ? ` ×${n}` : ''}`);
    const shown = names.slice(0, PROFILE_ITEMS);
    if (names.length > shown.length) shown.push(t.profile_more(names.length - shown.length));
    const text = t.profile({
      name: `${p.first_name} ${p.last_name || ''}`.trim(), username: p.username, id: p.telegram_id, phone: p.phone, verified: p.phone_verified,
      balUzs: p.balance_uzs, balStars: p.balance_stars, purchases: p.purchases_count, plugins: shown,
      refs: p.referrals_count, refRewarded: p.referrals_rewarded, refPending: p.referrals_pending, refStars: p.referral_stars, refEarned: p.referral_earned, perFriend: core.refStars(), link,
    });
    const rows = [
      core.payOn('wallet') ? [{ text: t.btn_topup, callback_data: 'tu', style: 'success' }, { text: t.btn_promo, callback_data: 'pm' }] : [{ text: t.btn_promo, callback_data: 'pm' }],
      [{ text: t.btn_phone(!!p.phone), callback_data: 'ph' }],
      [{ text: t.btn_invite, url: `https://t.me/share/url?url=${enc(link)}&text=${enc(t.share_text)}` }],
      [{ text: t.btn_my, callback_data: 'my:pf' }, { text: t.btn_refs, callback_data: 'refs' }],
      [{ text: t.btn_lang, callback_data: 'lg:pf' }],
      backRow('home', t),
    ];
    return { text, markup: { inline_keyboard: rows } };
  }

  // ---- promo codes ----
  const promoWait = new Map();   // userId -> expiry; the next plain text message from that user is read as a code
  async function applyPromo(chat, userId, code) {
    const t = await tOf(userId);
    const r = await core.redeemPromo(userId, code);
    if (r.error) return send(chat, `❌ ${t.promo_err[r.error] || '?'}`);
    return send(chat, t.promo_ok(t.reward(r.stars, r.uzs), r.balance, r.starsBalance), { reply_markup: { inline_keyboard: [[{ text: t.btn_catalog, callback_data: 'cs' }, { text: t.btn_profile, callback_data: 'pf' }]] } });
  }

  async function topupView(userId) {
    const t = await tOf(userId);
    const bal = await db.starsBalance(userId);
    const ps = core.TOPUP_PRESETS;
    const rows = [];
    for (let i = 0; i < ps.length; i += 3) rows.push(ps.slice(i, i + 3).map((n) => ({ text: `⭐ ${fmt(n)}`, callback_data: `tu:${n}` })));
    rows.push(backRow('pf', t));
    return { text: t.topup(bal, core.TOPUP_MIN, core.TOPUP_MAX), markup: { inline_keyboard: rows } };
  }
  async function startTopup(chat, userId, n) {
    const t = await tOf(userId);
    if (!core.validTopup(n)) return send(chat, t.topup_bad(core.TOPUP_MIN, core.TOPUP_MAX));
    const r = await core.sendTopupInvoice(chat, userId, n).catch((e) => { console.error(e.message); return null; });
    if (!r) await send(chat, t.invoice_fail);
  }

  async function refsView(userId) {
    const t = await tOf(userId);
    const [list, hist, p] = await Promise.all([db.referralList(userId), db.balanceHistory(userId, 8), db.profile(userId)]);
    return { text: t.refs({ refs: p.referrals_count, refRewarded: p.referrals_rewarded, refPending: p.referrals_pending, refStars: p.referral_stars, refEarned: p.referral_earned, perFriend: core.refStars(), balUzs: p.balance_uzs, balStars: p.balance_stars }, list, hist), markup: { inline_keyboard: [backRow('pf', t)] } };
  }

  // ---- referral v2: the invited friend joins the channels, the inviter gets Stars (core.checkReferral pays and tells the inviter) ----
  const REF_ICON = { telegram: '✈️', youtube: '▶️', instagram: '📸', other: '🔗' };
  const cutText = (x, n) => { const a = Array.from(String(x ?? '')); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };
  // one URL button per channel (✅ once done) + "Check"; a channel without a usable link is only listed in the missing alert
  const refJoinMarkup = (channels, t) => ({ inline_keyboard: [
    ...channels.filter((c) => /^(https?:\/\/|tg:\/\/)/i.test(c.url || '')).map((c) => [{ text: `${c.done ? '✅' : REF_ICON[c.kind] || '🔗'} ${cutText(c.title, 40)}`, url: c.url }]),
    [{ text: t.btn_ref_check, callback_data: 'rc', style: 'success' }],
  ] });
  const inviterName = async (id) => { const u = id ? await db.getUser(id) : null; return u?.first_name || ''; };
  const refDoneView = async (t, inviterId) => ({ text: t.ref_join_done(await inviterName(inviterId)), markup: { inline_keyboard: [[{ text: t.btn_catalog, callback_data: 'cs' }, { text: t.btn_profile, callback_data: 'pf' }]] } });
  // right after /start (and after the language pick): a friend with a PENDING referral gets the join message again every time until it is done
  async function sendRefJoin(chat, uid) {
    const pend = await db.pendingReferral(uid);
    if (!pend) return;
    const t = await tOf(uid);
    const st = await core.refStatus(uid);
    if (!st.pending) return;
    if (st.channels.every((c) => c.done)) {   // no active channels (or the friend is already in all of them): pay at once
      const r = await core.checkReferral(uid);
      if (r.rewarded) { if (st.channels.length) { const v = await refDoneView(t, pend.referrer_id); await send(chat, v.text, { reply_markup: v.markup }); } return; }
      if (r.reason === 'capped') { await send(chat, t.ref_capped, { reply_markup: refJoinMarkup(st.channels, t) }); return; }   // stays pending: the sweeper pays it later, "Check" retries
      if (r.reason !== 'pending') return;   // 'none': paid a moment ago
    }
    await send(chat, t.ref_join(await inviterName(pend.referrer_id), core.refStars()), { reply_markup: refJoinMarkup(st.channels, t) });
  }
  // "✅ Tekshirish" (callback rc)
  async function onRefCheck(cb, t) {
    const uid = cb.from.id; const m = cb.message;
    try {
      const r = await core.checkReferral(uid);
      if (r.rewarded || r.reason === 'none') {   // 'none' = a double tap right after success, or nothing to do: treated as done
        await answer(cb.id);
        const v = await refDoneView(t, r.referrerId);
        return editOrSend(cb, v);
      }
      if (r.reason === 'capped') return answer(cb.id, t.ref_capped, true);
      if (r.reason === 'retry') return answer(cb.id, t.ref_retry, true);   // Telegram did not answer: nothing is decided, the sweeper re-checks too
      const miss = new Set(r.missing.map((c) => c.id));
      const titles = cutText(r.missing.map((c) => c.title).join(', '), 100);
      await answer(cb.id, t.ref_missing(titles), true);   // alert text is limited to 200 characters
      if (m?.message_id) {   // refresh the ✅ marks of the buttons
        const list = (await core.refChannels()).map((c) => ({ kind: c.kind, title: c.title, url: core.trackedUrl(c, uid), done: !miss.has(c.id) }));
        await tgSafe('editMessageReplyMarkup', { chat_id: m.chat.id, message_id: m.message_id, reply_markup: refJoinMarkup(list, t) });
      }
    } catch (e) { console.error('[ref check]', e.message); await answer(cb.id); }
  }

  // ---- mandatory subscription: nothing in the chat works until the customer is in every active TELEGRAM channel (core.gate; admins,
  // a misconfigured channel or Telegram not answering never lock). Payments, the language picker and the checks themselves stay open.
  const gateWait = new Map();   // userId -> the /start payload to continue with once the channels are joined
  const gateMarkup = (channels, t) => ({ inline_keyboard: [
    ...channels.filter((c) => /^(https?:\/\/|tg:\/\/)/i.test(c.url || '')).map((c) => [{ text: `${c.done ? '✅' : '✈️'} ${cutText(c.title, 40)}`, url: c.url }]),
    [{ text: t.btn_ref_check, callback_data: 'gc', style: 'success' }],
  ] });
  // true = locked (the join message was sent); payload !== undefined remembers where /start wanted to go
  async function gateBlock(chat, uid, t, payload) {
    let g;
    try { g = await core.gate(uid); } catch (e) { console.error('[gate]', e.message); return false; }
    if (g.open) return false;
    if (payload !== undefined) { gateWait.set(uid, payload); if (gateWait.size > 20000) gateWait.delete(gateWait.keys().next().value); }
    db.trackBot(uid, 'gate', 'show').catch(() => {});
    await send(chat, t.gate_bot, { reply_markup: gateMarkup(g.channels, t) });
    return true;
  }
  // "✅ Tekshirish" under the join message (callback gc)
  async function onGateCheck(cb, t, lang) {
    const uid = cb.from.id; const m = cb.message; const chat = m?.chat?.id ?? uid;
    let g;
    try { g = await core.gate(uid, { fresh: true }); } catch (e) { console.error('[gate check]', e.message); return answer(cb.id, t.ref_retry, true); }
    if (!g.open) {
      const left = cutText(g.channels.filter((c) => !c.done).map((c) => c.title).join(', '), 100);
      await answer(cb.id, t.e_gate_left(left), true);
      if (m?.message_id) await tgSafe('editMessageReplyMarkup', { chat_id: chat, message_id: m.message_id, reply_markup: gateMarkup(g.channels, t) });
      return;
    }
    db.trackBot(uid, 'gate', 'ok').catch(() => {});
    await answer(cb.id, t.gate_bot_ok);
    if (m?.message_id) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
    const payload = gateWait.get(uid) ?? ''; gateWait.delete(uid);
    return afterStart({ chat: { id: chat }, from: cb.from }, payload, lang);
  }

  const phoneKeyboard = (t) => ({ keyboard: [[{ text: t.btn_share_phone, request_contact: true }], [{ text: t.cancel }]], resize_keyboard: true, one_time_keyboard: true });
  const askPhone = async (chat, userId) => { const t = await tOf(userId); return send(chat, t.ask_phone, { reply_markup: phoneKeyboard(t) }); };

  // ---------- language ----------
  const langKeyboard = (current, back) => ({ inline_keyboard: [
    ...LANGS.map((l) => [{ text: `${TABLES[l].flag} ${TABLES[l].name}${l === current ? ' ✓' : ''}`, callback_data: `ls:${l}${back ? ':' + back : ''}` }]),
    ...(back ? [[{ text: tr(current).back, callback_data: back }]] : []),
  ] });
  // sets the chat menu button to the customer's language ("Shop" / "Do'kon" / "Магазин")
  async function applyMenuButton(chatId, lang) {
    const base = core.httpsUrl();
    if (base) await tgSafe('setChatMenuButton', { chat_id: chatId, menu_button: { type: 'web_app', text: tr(lang).menu_btn, web_app: { url: base } } });
  }

  async function sendStart(msg, lang) {
    const t = tr(lang);
    const v = homeView(msg.from.first_name, t);
    await send(msg.chat.id, v.text, { reply_markup: v.markup });
  }

  async function editOrSend(cb, v) {
    const chat = cb.message?.chat?.id ?? cb.from.id;
    if (canEdit(cb.message)) return tgSafe('editMessageText', { chat_id: chat, message_id: cb.message.message_id, text: v.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: v.markup });
    return send(chat, v.text, { reply_markup: v.markup });
  }

  // ---------- text -> voice (Fish Audio, src/tts.mjs) ----------
  // A plain text message becomes an MP3 / WAV file in the chat. A free one (daily allowance / admin) is generated at once; a paid one is
  // quoted first and charged only after "✅ Generatsiya qilish": the text waits here (one per customer, 10 min) and the button carries a
  // short token, never the text. Under every file: generate the same text again - same set-up, another voice, or the other format.
  const TTS_PAGE = 8;
  const TTS_TTL = 600000;
  const ttsPending = new Map();   // userId -> { tok, text, cost, msgId, until, used, over: { voiceId, speed, format } }
  const LANG_FLAG = { uz: '🇺🇿', ru: '🇷🇺', en: '🇬🇧', tr: '🇹🇷', kk: '🇰🇿', ky: '🇰🇬', tg: '🇹🇯', de: '🇩🇪', fr: '🇫🇷', es: '🇪🇸', it: '🇮🇹', pt: '🇵🇹', ar: '🇸🇦', zh: '🇨🇳', ja: '🇯🇵', ko: '🇰🇷', hi: '🇮🇳' };
  const flagOf = (l) => LANG_FLAG[String(l || '').slice(0, 2).toLowerCase()] || '🌐';
  // voice ids are 32 hex chars: a button holds its list index plus a short id prefix (a list edited by the admin meanwhile is detected)
  const vKey = (v) => String(v.id).replace(/[^\w-]/g, '').slice(0, 8);
  const voiceAt = (i, key) => { const vs = core.tts.voices(); return vs[Number(i)] && vKey(vs[Number(i)]) === key ? vs[Number(i)] : vs.find((x) => vKey(x) === key) || null; };
  // the customer sees the voices of ONE language (owner: no "all", English by default). Buttons still carry the GLOBAL index into
  // core.tts.voices() (voiceAt), so a filtered page, a sample message and the buttons under a file all resolve the same way.
  const vlName = (t, code) => `${flagOf(code)} ${t.tts_vlang_name(code)}`;
  const voicePage = (v, lang) => Math.floor(Math.max(0, core.tts.voicesIn(lang).findIndex((x) => x.id === v?.id)) / TTS_PAGE);
  const ttsAppRow = (t) => { const base = core.httpsUrl(); return base ? [[{ text: t.btn_tts_app, web_app: { url: `${base}/?tts=1` } }]] : []; };
  const balanceOf = async (uid) => Number((await db.getUser(uid))?.balance_uzs) || 0;
  const replyTo = (id) => (id ? { reply_parameters: { message_id: id, allow_sending_without_reply: true } } : {});
  const ttsLowMarkup = (t) => ({ inline_keyboard: [[{ text: t.btn_profile, callback_data: 'pf' }, { text: t.btn_promo, callback_data: 'pm' }], [{ text: t.btn_tts_settings, callback_data: 'tt' }]] });
  const ttsConfirmMarkup = (t, tok, cost) => ({ inline_keyboard: [[{ text: t.btn_tts_confirm(cost), callback_data: `ty:${tok}`, style: 'success' }], [{ text: t.btn_tts_cancel, callback_data: `tn:${tok}` }]] });
  const newTok = () => crypto.randomBytes(4).toString('hex');
  const sweepPending = () => { const now = Date.now(); for (const [k, p] of ttsPending) if (p.until < now) ttsPending.delete(k); };
  const otherFormat = (f) => (f === 'wav' ? 'mp3' : 'wav');
  // the set-up a text is generated with: the customer's saved choice, overridden per request (buttons under a file)
  async function ttsSetup(uid, over = {}) {
    const pf = await core.tts.prefs(uid);
    const voice = (over.voiceId && core.tts.voices().find((v) => v.id === over.voiceId)) || pf.voice;
    const speed = core.tts.SPEEDS.includes(Number(over.speed)) ? Number(over.speed) : pf.speed;
    const format = core.tts.FORMATS.includes(over.format) ? over.format : pf.format;
    return { voice, speed, format };
  }

  async function ttsView(userId) {
    const t = await tOf(userId);
    const c = core.tts.config();
    const [pf, q, bal] = await Promise.all([core.tts.prefs(userId), core.tts.quote(userId, 0), balanceOf(userId)]);
    const name = pf.voice?.name || '-';
    const rows = [
      ...(core.tts.voiceLangs().length ? [[{ text: t.btn_tts_vlang(vlName(t, pf.vlang)), callback_data: 'tl', style: 'success' }]] : []),
      [{ text: t.btn_tts_voice(name), callback_data: `tv:${voicePage(pf.voice, pf.vlang)}` }],
      [...(c.speedOk ? [{ text: t.btn_tts_speed(pf.speed), callback_data: 'tsp' }] : []), { text: t.btn_tts_format(pf.format), callback_data: 'tfm' }],
      [{ text: t.btn_tts_emo, callback_data: 'tem:0' }],
      ...(core.httpsUrl() ? [[{ text: t.btn_tts_mcp, callback_data: 'mc' }]] : []),   // AI apps (MCP): the key + how to connect
      ...ttsAppRow(t),
      backRow('home', t),
    ];
    return { text: t.tts_home(name, pf.speed, pf.format, q.freeLeft, c.price, c.max, bal, vlName(t, pf.vlang)), markup: { inline_keyboard: rows } };
  }

  // "🌐 Til": one button per language that has voices (with its count); the current one is green ✓
  async function ttsLangView(userId) {
    const t = await tOf(userId);
    const cur = (await core.tts.prefs(userId)).vlang;
    const rows = core.tts.voiceLangs().map(({ code, count }) => [{
      text: `${t.btn_tts_vlang_pick(vlName(t, code), count)}${code === cur ? ' ✓' : ''}`, callback_data: `tls:${code}`, ...(code === cur ? { style: 'success' } : {}),
    }]);
    rows.push(backRow('tt', t));
    return { text: t.tts_vlang_head(vlName(t, cur)), markup: { inline_keyboard: rows } };
  }

  async function ttsVoicesView(userId, page) {
    const t = await tOf(userId);
    const pf = await core.tts.prefs(userId);
    const vs = core.tts.voicesIn(pf.vlang);
    const gi = new Map(core.tts.voices().map((v, i) => [v.id, i]));   // global index for the buttons
    const cur = pf.voice?.id;
    const pages = Math.max(1, Math.ceil(vs.length / TTS_PAGE));
    page = Math.min(Math.max(0, Number(page) || 0), pages - 1);
    // [name -> choose] [▶ -> listen to its sample first]: a voice is picked by ear, not by its name
    const rows = vs.slice(page * TTS_PAGE, (page + 1) * TTS_PAGE).map((v) => [{
      text: `${flagOf(v.lang)} ${v.name || vKey(v)}${{ male: ' ♂', female: ' ♀', child: ' 🧒' }[v.gender] || ''}${v.id === cur ? ' ✓' : ''}`, callback_data: `tvs:${gi.get(v.id)}:${vKey(v)}`, ...(v.id === cur ? { style: 'success' } : {}),
    }, ...(/^https:\/\//i.test(v.sample || '') ? [{ text: '▶️', callback_data: `tvp:${gi.get(v.id)}:${vKey(v)}` }] : [])]);
    if (pages > 1) {
      const nav = [];
      if (page > 0) nav.push({ text: '⬅️', callback_data: `tv:${page - 1}`, style: 'danger' });
      nav.push({ text: `${page + 1}/${pages}`, callback_data: 'noop' });
      if (page < pages - 1) nav.push({ text: '➡️', callback_data: `tv:${page + 1}`, style: 'danger' });
      rows.push(nav);
    }
    rows.push(backRow('tt', t));
    return { text: t.tts_voices_head(page, pages, vs.length, vlName(t, pf.vlang)) + (vs.some((v) => /^https:\/\//i.test(v.sample || '')) ? `\n${t.tts_voices_listen}` : ''), markup: { inline_keyboard: rows } };
  }

  // ▶ next to a voice: its sample (from Fish Audio) as an audio message with "✅ choose this voice" under it. Sent by URL (Telegram
  // fetches it), or downloaded here when Telegram cannot; its file_id is cached, so the next listener gets it at once.
  async function ttsSendSample(chat, t, v, idx) {
    const caption = t.tts_sample_caption(v.name || vKey(v));
    const params = { chat_id: chat, caption, parse_mode: 'HTML', title: `${v.name || vKey(v)}`.slice(0, 60), performer: t.tts_sample_performer,
      reply_markup: { inline_keyboard: [[{ text: t.btn_tts_pick(v.name || vKey(v)), callback_data: `tvs:${idx}:${vKey(v)}`, style: 'success' }]] } };
    const key = `tts-sample:${v.id}:${crypto.createHash('sha1').update(String(v.sample)).digest('hex').slice(0, 12)}`;   // a new sample -> a new cached file
    const fidOf = (m) => m?.audio?.file_id || m?.voice?.file_id || m?.document?.file_id || null;
    tgSafe('sendChatAction', { chat_id: chat, action: 'upload_voice' });
    const cached = db.getCache(key);
    let m = cached ? await tgSafe('sendAudio', { ...params, audio: cached }) : null;
    if (!m) m = await tgSafe('sendAudio', { ...params, audio: v.sample });
    if (!m) {   // Telegram could not fetch the link itself: bring the bytes here (samples are short; 15 MB cap)
      const r = await fetch(v.sample, { signal: AbortSignal.timeout(20000) }).catch(() => null);
      const buf = r?.ok && Number(r.headers.get('content-length') || 0) <= 15 * 1048576 ? Buffer.from(await r.arrayBuffer()) : null;
      if (buf && buf.length && buf.length <= 15 * 1048576) m = await tgSafe('sendAudio', params, { audio: { buffer: buf, filename: `${vKey(v)}-namuna.mp3` } });
    }
    const fid = fidOf(m);
    if (fid && fid !== cached) db.putCache(key, fid).catch?.(() => {});
    return m;
  }

  async function ttsSpeedView(userId) {
    const t = await tOf(userId);
    const cur = (await core.tts.prefs(userId)).speed;
    const S = core.tts.SPEEDS;
    const rows = [];
    for (let i = 0; i < S.length; i += 3) rows.push(S.slice(i, i + 3).map((s, j) => ({ text: `${s}x${s === cur ? ' ✓' : ''}`, callback_data: `tss:${i + j}`, ...(s === cur ? { style: 'success' } : {}) })));
    rows.push(backRow('tt', t));
    return { text: t.tts_speed_head(cur), markup: { inline_keyboard: rows } };
  }

  // "🎭 Emotsiyalar": how to make the voice laugh / whisper / pause - one tag group per screen (tem:<group index>), the groups in one
  // row, the Mini App's tag picker (inserts a tag at the cursor) for those who would rather tap than type
  async function ttsEmoView(userId, gi) {
    const u = await db.getUser(userId);
    const t = tr(u?.lang);
    const groups = tagCatalog(isLang(u?.lang) ? u.lang : 'uz');
    const i = Math.min(Math.max(0, Math.trunc(Number(gi)) || 0), groups.length - 1);
    const rows = [
      groups.map((g, j) => ({ text: `${g.emoji} ${g.name}${j === i ? ' ✓' : ''}`, callback_data: `tem:${j}`, ...(j === i ? { style: 'success' } : {}) })),
      ...(core.httpsUrl() ? [[{ text: t.btn_tts_emo_app, web_app: { url: `${core.httpsUrl()}/?tts=1` } }]] : []),
      backRow('tt', t),
    ];
    return { text: t.tts_emo(groups[i], i, groups.length), markup: { inline_keyboard: rows } };
  }

  // the buttons under a generated file: again / up to 3 other voices / the other format / settings / Mini App
  function ttsResultMarkup(t, job, voice) {
    const vs = core.tts.voices();
    // same language first (the customer listens in one language), then the rest; stable sort keeps the admin's order
    const same = (v) => (voice && core.tts.vLangOf(v) === core.tts.vLangOf(voice) ? 1 : 0);
    const others = vs.map((v, i) => ({ v, i })).filter(({ v }) => v.id !== voice?.id).sort((a, b) => same(b.v) - same(a.v)).slice(0, 3);
    const fmt2 = otherFormat(job.format);
    return { inline_keyboard: [
      [{ text: t.btn_tts_again, callback_data: `tra:${job.id}`, style: 'success' }, { text: t.btn_tts_as(fmt2), callback_data: `trf:${job.id}` }],
      ...(others.length ? [others.map(({ v, i }) => ({ text: t.btn_tts_other(v.name || vKey(v)), callback_data: `trv:${job.id}:${i}:${vKey(v)}` }))] : []),
      [{ text: t.btn_tts_settings, callback_data: 'tt' }, ...ttsAppRow(t).flat()],
    ] };
  }

  // generate + send the file. A "⏳ Generatsiya qilinmoqda..." line shows the set-up while Fish works (removed afterwards), and the
  // chat header says "sending a file..." the whole time (Telegram clears a chat action after ~5 s).
  // maxCost: the price the customer saw / confirmed; a higher price at the moment of charging is refused (shown again), never taken
  async function ttsRun(chat, uid, t, text, { replyId = null, maxCost = null, over = {} } = {}) {
    const su = await ttsSetup(uid, over);
    const status = await send(chat, t.tts_progress(su.voice?.name || '-', su.speed, su.format, charCount(text)), replyTo(replyId));
    const act = () => tgSafe('sendChatAction', { chat_id: chat, action: 'upload_document' });
    act();
    const timer = setInterval(act, 4000); timer.unref?.();
    let r;
    // the seconds since the request started, edited into the progress line every 5 s (Telegram edit limits); no invented percent
    let lastEdit = Date.now();
    const base = t.tts_progress(su.voice?.name || '-', su.speed, su.format, charCount(text));
    const prog = setInterval(() => {
      const p = core.tts.progressOf(uid);
      if (!status?.message_id || !p || Date.now() - lastEdit < 5000) return;
      lastEdit = Date.now();
      tgSafe('editMessageText', { chat_id: chat, message_id: status.message_id, text: `${base}\n⏱ <b>${p.secs} s</b>`, parse_mode: 'HTML' });
    }, 1000); prog.unref?.();
    try { r = await core.tts.generate(uid, { text, source: 'bot', maxCost, voiceId: su.voice?.id || null, speed: su.speed, format: su.format }); }
    finally { clearInterval(timer); clearInterval(prog); if (status?.message_id) tgSafe('deleteMessage', { chat_id: chat, message_id: status.message_id }); }
    if (r.error) {
      if (r.error === 'insufficient') await send(chat, t.tts_low(r.cost ?? 0, r.balance ?? 0), { reply_markup: ttsLowMarkup(t), ...replyTo(replyId) });
      else await send(chat, esc(core.tts.errorText(t, r)), replyTo(replyId));
      return r;
    }
    const caption = t.tts_caption(r.voice?.name || '', r.job?.chars ?? charCount(text), r.cost, r.job?.duration, r.format, cueCount(text));
    const m = await core.tts.sendToChat(chat, r, { caption, reply_to: replyId, reply_markup: ttsResultMarkup(t, r.job, r.voice) }).catch((e) => { console.error('[tts send]', r.job?.id, e.message); return null; });
    core.tts.clearProgress(uid);
    if (!m) {   // nothing reached the chat (bot-only result): the customer must not pay for it
      const f = await db.ttsUndeliverable(r.job.id, 'telegram refused the file').catch(() => null);
      await send(chat, t.tts_send_fail(f?.refunded || 0));
    }
    return r;
  }

  // one request: free -> generated at once; paid -> quote + confirm; too long -> offer the first part
  async function ttsRequest(chat, uid, t, rawText, { replyId = null, over = {} } = {}) {
    const text = cleanText(rawText);
    const chars = charCount(text);
    if (!chars) return send(chat, t.e_tts_empty);
    const c = core.tts.config();
    sweepPending();
    if (chars > c.max) {   // the cut part waits like a quote; the button generates it (and goes through the price check like any text)
      const tok = newTok();
      ttsPending.set(uid, { tok, text: [...text].slice(0, c.max).join(''), cost: null, msgId: replyId, until: Date.now() + TTS_TTL, used: false, over, cut: true });
      return send(chat, t.tts_long(c.max, chars), { reply_markup: { inline_keyboard: [[{ text: t.btn_tts_cut(c.max), callback_data: `tc:${tok}`, style: 'success' }], [{ text: t.btn_tts_settings, callback_data: 'tt' }]] }, ...replyTo(replyId) });
    }
    db.trackBot(uid, 'tts', String(chars)).catch(() => {});
    const q = await core.tts.quote(uid, chars);
    if (!q.cost) return ttsRun(chat, uid, t, text, { replyId, maxCost: 0, over });
    const bal = await balanceOf(uid);
    if (bal < q.cost) return send(chat, t.tts_low(q.cost, bal), { reply_markup: ttsLowMarkup(t), ...replyTo(replyId) });
    const su = await ttsSetup(uid, over);
    const tok = newTok();
    // the voice / speed / format shown in the quote are fixed now: changing the settings before "✅" does not change what was confirmed
    const fixed = { voiceId: su.voice?.id || null, speed: su.speed, format: su.format };
    ttsPending.set(uid, { tok, text, cost: q.cost, msgId: replyId, until: Date.now() + TTS_TTL, used: false, over: fixed });
    return send(chat, t.tts_quote(chars, q.freeChars, q.cost, q.price, bal, su.voice?.name || '-', su.speed, su.format), { reply_markup: ttsConfirmMarkup(t, tok, q.cost), ...replyTo(replyId) });
  }

  // a plain text message while TTS is on
  const ttsFromText = (msg, t) => ttsRequest(msg.chat.id, msg.from.id, t, msg.text, { replyId: msg.message_id });

  // "✅ Generatsiya qilish" / "✖️ Bekor qilish" under a quote (ty / tn), "✂️ Birinchi N belgi" under a too-long text (tc)
  async function onTtsConfirm(cb, t, kind, tok) {
    const uid = cb.from.id; const m = cb.message;
    const chat = m?.chat?.id ?? uid;
    const p = ttsPending.get(uid);
    if (!p || p.tok !== tok || p.until < Date.now()) {
      if (p && p.tok === tok) ttsPending.delete(uid);
      await answer(cb.id, t.tts_expired, true);
      return canEdit(m) ? editOrSend(cb, { text: t.tts_expired, markup: { inline_keyboard: [] } }) : null;
    }
    if (p.used) return answer(cb.id, t.e_tts_running);   // a double tap: the first one is already generating (and charging) it
    if (kind === 'tn') { ttsPending.delete(uid); await answer(cb.id); return editOrSend(cb, { text: t.tts_cancelled, markup: { inline_keyboard: [] } }); }
    if (!core.tts.enabled()) return answer(cb.id, t.e_tts_off, true);
    if (kind === 'tc') {   // the first part of a too-long text: priced like any other text (free at once / quote)
      if (!p.cut) return answer(cb.id);
      ttsPending.delete(uid);
      await answer(cb.id);
      if (canEdit(m)) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
      return ttsRequest(chat, uid, t, p.text, { replyId: p.msgId, over: p.over });
    }
    if (p.cut) return answer(cb.id);
    p.used = true;   // taken before the first await: two taps arriving together cannot both start a paid generation
    try {
      const chars = charCount(p.text);
      const q = await core.tts.quote(uid, chars);
      if (q.cost > p.cost) {   // the free allowance was spent meanwhile (e.g. in the Mini App): the new price is confirmed again
        const bal = await balanceOf(uid);
        await answer(cb.id);
        if (bal < q.cost) { ttsPending.delete(uid); return editOrSend(cb, { text: t.tts_low(q.cost, bal), markup: ttsLowMarkup(t) }); }
        const su = await ttsSetup(uid, p.over);
        Object.assign(p, { tok: newTok(), cost: q.cost, until: Date.now() + TTS_TTL, used: false });
        return editOrSend(cb, { text: t.tts_quote(chars, q.freeChars, q.cost, q.price, bal, su.voice?.name || '-', su.speed, su.format), markup: ttsConfirmMarkup(t, p.tok, q.cost) });
      }
      await answer(cb.id);
      if (canEdit(m)) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });   // the progress line + the file reply to the text itself
      await ttsRun(chat, uid, t, p.text, { replyId: p.msgId, maxCost: p.cost, over: p.over });
    } finally {
      if (ttsPending.get(uid) === p && p.used) ttsPending.delete(uid);
    }
  }

  // buttons under a generated file: tra:<job> (again), trv:<job>:<voice index>:<id prefix> (another voice), trf:<job> (the other format)
  // The text comes from the customer's own job (never from the button); the choice made here also becomes their saved choice.
  async function onTtsAgain(cb, t, kind, arg) {
    const uid = cb.from.id; const m = cb.message;
    const chat = m?.chat?.id ?? uid;
    const [jid, i, key] = arg.split(':');
    const job = /^\d{1,15}$/.test(jid || '') ? await db.ttsGet(Number(jid)) : null;
    if (!job || Number(job.user_id) !== Number(uid)) return answer(cb.id, t.tts_job_gone, true);
    const over = { voiceId: job.voice_id, speed: Number(job.speed) || 1, format: job.format === 'wav' ? 'wav' : 'mp3' };
    if (kind === 'trv') {
      const v = voiceAt(i, key);
      if (!v) return answer(cb.id, t.tts_voice_gone, true);
      over.voiceId = v.id;
      await db.setTtsPrefs(uid, { voice: v.id, vlang: core.tts.vLangOf(v) });   // the list then shows this voice's language
      await answer(cb.id, t.tts_voice_set(v.name || vKey(v)));
    } else if (kind === 'trf') {
      over.format = otherFormat(over.format);
      await db.setTtsPrefs(uid, { format: over.format });
      await answer(cb.id, t.tts_format_set(over.format));
    } else await answer(cb.id);
    if (!core.tts.voices().some((v) => v.id === over.voiceId)) over.voiceId = null;   // the voice was removed by the admin: the saved / default one
    return ttsRequest(chat, uid, t, job.text, { replyId: m?.message_id || null, over });
  }

  // ---------- admin ----------
  const adminHelp = () => `🛠 <b>Admin buyruqlari</b>
/products - mahsulotlar va narxlar
/setprice &lt;id&gt; &lt;stars&gt; [so'm] - narx
/setcard &lt;matn&gt; - karta rekvizitlari (karta to'lovini yoqadi)
/orders - oxirgi buyurtmalar (to'lov ID bilan)
/order &lt;P-XXXXXXXX&gt; - bitta to'lovni ID bo'yicha ko'rish
/user &lt;id|@username&gt; - foydalanuvchi profili
/addbalance &lt;id&gt; &lt;so'm&gt; [karta] [izoh] - balans qo'shish (minus = ayirish). "karta" = mijoz kartaga o'tkazdi (tushum hisoblanadi)
/addstars &lt;id&gt; &lt;stars&gt; [karta] [izoh] - Stars hisobga qo'shish (minus = ayirish). "karta" = mijoz to'lov qildi (tushum hisoblanadi)
/topupfix &lt;id&gt; &lt;stars&gt; &lt;charge_id&gt; - tushmay qolgan to'lovni qo'shish
/refstars &lt;1-10000&gt; - har bir taklif qilingan do'st uchun Stars (hozir: ${core.refStars()} ⭐)
/grant &lt;user_id&gt; &lt;id&gt; - qo'lda berish
/stock [id] - zaxira qoldig'i (akkaunt / kalit)
/refund &lt;order_id&gt; - Stars qaytarish
/redeliver &lt;order_id&gt; - qayta yuborish
/hide &lt;id&gt; | /show &lt;id&gt; - sotuvdan olish/qaytarish
/ban &lt;id&gt; | /unban &lt;id&gt; | /addadmin &lt;id&gt;
/broadcast &lt;matn&gt; | /stats`;

  async function adminCommand(msg, cmd, arg) {
    const chat = msg.chat.id;
    const parts = arg.split(/\s+/).filter(Boolean);
    switch (cmd) {
      case 'admin': case 'stats': {
        const [s, rs] = await Promise.all([db.stats(), db.referralStats()]);
        const top = s.perProduct.slice(0, 5).map((r) => `• ${esc(core.product(r.product_id)?.name || r.product_id)}: ${r.n}`).join('\n') || '-';
        return send(chat, `📊 <b>Statistika</b>\n👥 Foydalanuvchilar: ${s.users} (telefon: ${s.phones})\n✅ To'langan: ${s.paid}\n⭐ Stars: ${fmt(s.stars)}\n💳 So'm: ${fmt(s.uzs)}\n🕓 Chek kutmoqda: ${s.review}\n🤝 Referallar: ${rs.invited} (✅ ${rs.rewarded} · ⏳ ${rs.pending}) · to'langan: ${fmt(rs.starsPaid)} ⭐ · har biri ${core.refStars()} ⭐\n💰 Foydalanuvchilar balansi jami: ${fmt(s.balances)} so'm\n\n🏆 Top:\n${top}\n\n🌐 Mini app: ${core.publicUrl() || '<b>sozlanmagan</b>'}\n💳 Karta: ${core.cardText() ? 'yoqilgan' : "o'chiq (/setcard)"}\n\n${adminHelp()}`);
      }
      case 'products': {
        const lines = core.allProducts().map((p) => { return `${p.available ? '🟢' : '🔴'} ${ITEM_EMOJI[p.section] || ''} <code>${p.id}</code> ⭐${fmt(p.price_stars)} / ${fmt(p.price_uzs)} so'm${p.stockBased && p.stockMode === 'unique' ? ` · zaxira: ${p.stock.available}` : ''}`; });
        return send(chat, lines.join('\n'));
      }
      case 'stock': {   // stock counts of the unique-stock products (never any content)
        const flag = (n) => (n === 0 ? '🔴' : n <= 2 ? '🟠' : '🟢');
        if (!parts[0]) {
          const rows = core.stockSummary().slice(0, 40).map((r) => `${flag(r.available)} <code>${esc(r.id)}</code> ${esc(r.name)}: <b>${r.available}</b> (band: ${r.reserved}, sotilgan: ${r.sold})`);
          return send(chat, rows.join('\n') || "Zaxirali mahsulot yo'q.");
        }
        const p = core.product(parts[0]);
        if (!p || !p.stockBased) return send(chat, 'Format: /stock &lt;id&gt; (akkaunt / havola / matn mahsuloti topilmadi)');
        if (p.stockMode === 'shared') return send(chat, `📦 <b>${esc(p.name)}</b>\nHammaga bir xil ma'lumot (cheksiz) · ${p.hasShared ? 'tayyor' : "kiritilmagan"}`);
        return send(chat, `📦 <b>${esc(p.name)}</b>\n${flag(p.stock.available)} Mavjud: <b>${p.stock.available}</b>\n⏳ Band: ${p.stock.reserved}\n✅ Sotilgan: ${p.stock.sold}`);
      }
      case 'setprice': {
        const [id, stars, uzs] = parts;
        const p = core.product(id);
        if (!p || !/^\d+$/.test(stars || '')) return send(chat, 'Format: /setprice &lt;id&gt; &lt;stars&gt; [so\'m]');
        const s = Number(stars);
        if (s < 1 || s > 100000) return send(chat, 'Stars 1..100000 oralig\'ida bo\'lsin.');
        const u = /^\d+$/.test(uzs || '') ? Number(uzs) : p.price_uzs;
        await db.setPrice(id, s, u);
        return send(chat, `✅ ${esc(p.name)}: ⭐${fmt(s)} / ${fmt(u)} so'm`);
      }
      case 'setcard': {
        if (!arg.trim()) return send(chat, 'Format: /setcard Karta: 8600 xxxx xxxx xxxx\nEgasi: ...');
        await db.setSetting('card_text', arg.trim());
        return send(chat, '✅ Karta to\'lovi yoqildi. Mijozga ko\'rinadigan matn:\n\n' + esc(arg.trim()));
      }
      case 'refstars': {
        if (!/^\d{1,5}$/.test(parts[0] || '') || Number(parts[0]) < 1 || Number(parts[0]) > 10000) return send(chat, `Format: /refstars &lt;1-10000&gt; (hozir: ${core.refStars()} ⭐ har bir do'st uchun)`);
        await db.setSetting('ref_stars', Number(parts[0]));
        return send(chat, `✅ Referal bonus: har bir do'st uchun <b>${core.refStars()} ⭐</b>`);
      }
      case 'refpercent': case 'setref':
        return send(chat, `ℹ️ Foizli referal tizimi almashtirildi: endi har bir do'st uchun <b>${core.refStars()} ⭐</b> beriladi. O'zgartirish: /refstars &lt;1-10000&gt;. Kanallar va limit: admin panel - Sozlamalar - Referal.`);
      case 'orders': {
        const rows = (await db.recentOrders(15)).map((o) => `<code>${o.public_id}</code> ${o.status} · ${o.method} · ${fmt(o.amount)} ${o.currency} · u${o.user_id} · ${esc(o.product_id)}`);
        return send(chat, rows.join('\n') || 'Buyurtma yo\'q');
      }
      case 'order': {
        const o = parts[0] && await db.findOrder(parts[0]);
        if (!o) return send(chat, 'Format: /order &lt;P-XXXXXXXX | raqam&gt; (topilmadi)');
        const u = await db.getUser(o.user_id);
        return send(chat, `🆔 <code>${o.public_id}</code> (#${o.id})\n📦 ${esc(core.product(o.product_id)?.name || o.product_id)}\n💰 ${fmt(o.amount)} ${o.currency} · ${o.method}\n📌 Holat: <b>${o.status}</b>${o.delivered ? ' · yuborilgan' : ''}\n👤 ${esc(u?.first_name || '')} ${u?.username ? '@' + esc(u.username) : ''} (<code>${o.user_id}</code>)${o.note ? `\n📝 ${esc(o.note)}` : ''}`);
      }
      case 'user': {
        const u = parts[0] && await db.findUser(parts[0]);
        if (!u) return send(chat, 'Format: /user &lt;id|@username&gt; (topilmadi)');
        const p = await db.profile(u.telegram_id);
        return send(chat, `👤 <b>${esc(p.first_name)}</b> ${p.username ? '@' + esc(p.username) : ''}\nID: <code>${p.telegram_id}</code>\n📱 ${p.phone ? esc(p.phone) : '-'}\n💰 ${fmt(p.balance_uzs)} so'm\n🛍 ${p.purchases_count}: ${esc(p.purchased_plugins || '-')}\n👥 ${p.referrals_count} do'st (✅ ${p.referrals_rewarded} · ⏳ ${p.referrals_pending}) / ${fmt(p.referral_stars)} ⭐${p.referral_earned > 0 ? ` + ${fmt(p.referral_earned)} so'm (eski)` : ''}\n🔗 kod: <code>${p.referral_code}</code>${u.referred_by ? ` · taklif qilgan: <code>${u.referred_by}</code>` : ''}${u.is_blocked ? '\n⛔ bloklangan' : ''}`);
      }
      case 'addbalance': {
        const u = parts[0] && await db.findUser(parts[0]);
        const sum = Number(parts[1]);
        if (!u || !Number.isInteger(sum) || sum === 0) return send(chat, 'Format: /addbalance &lt;id|@username&gt; &lt;so\'m&gt; [izoh]');
        const paid = /^(karta|card)$/i.test(parts[2] || '');
        const nb = await db.creditBalance(u.telegram_id, sum, 'admin', parts.slice(paid ? 3 : 2).join(' ') || 'Admin', { paid });
        if (nb === null) return send(chat, '❌ Balans manfiy bo\'lib qolardi.');
        if (sum > 0) await send(u.telegram_id, (await tOf(u.telegram_id)).admin_credit_uzs(sum, nb));
        return send(chat, `✅ Balans: ${fmt(nb)} so'm`);
      }
      case 'topupfix': {   // credit a paid top-up that failed to land (idempotent per charge id)
        const u = parts[0] && await db.findUser(parts[0]);
        const n = Number(parts[1]); const ch = parts[2];
        if (!u || !core.validTopup(n) || !ch) return send(chat, 'Format: /topupfix &lt;id&gt; &lt;stars&gt; &lt;charge_id&gt;');
        const r = await db.topupStars(u.telegram_id, n, ch);
        if (r.dup) return send(chat, 'ℹ️ Bu to\'lov allaqachon hisobga tushgan.');
        if (r.error) return send(chat, '❌ Foydalanuvchi topilmadi.');
        await send(u.telegram_id, (await tOf(u.telegram_id)).topup_fixed(n, r.balance));
        return send(chat, `✅ Qo'shildi. Stars hisob: ${fmt(r.balance)} ⭐`);
      }
      case 'addstars': {
        const u = parts[0] && await db.findUser(parts[0]);
        const n = Number(parts[1]);
        if (!u || !Number.isInteger(n) || n === 0) return send(chat, 'Format: /addstars &lt;id|@username&gt; &lt;stars&gt; [izoh]');
        const paid = /^(karta|card)$/i.test(parts[2] || '');
        const nb = await db.creditStars(u.telegram_id, n, 'admin', parts.slice(paid ? 3 : 2).join(' ') || 'Admin', { paid });
        if (nb === null) return send(chat, '❌ Stars hisob manfiy bo\'lib qolardi.');
        if (n > 0) await send(u.telegram_id, (await tOf(u.telegram_id)).admin_credit_stars(n, nb));
        return send(chat, `✅ Stars hisob: ${fmt(nb)} ⭐`);
      }
      case 'grant': {
        const [uid, pid] = parts;
        if (!/^\d+$/.test(uid || '') || !core.product(pid)) return send(chat, 'Format: /grant &lt;user_id&gt; &lt;product_id&gt;');
        if (await core.owns(Number(uid), pid)) return send(chat, 'Foydalanuvchida bu mahsulot allaqachon bor.');
        const id = await db.createOrder(Number(uid), pid, 'grant', 0, 'XTR', 'pending');
        let o;
        try { o = await core.completeOrder(id, null); }
        catch (e) {
          if (e?.code === 'NO_STOCK') return send(chat, `❌ #${id}: Zaxira tugagan - berib bo'lmadi (buyurtma bekor qilindi).`);
          throw e;
        }
        return send(chat, o?.delivered ? `✅ #${id} yuborildi` : `⚠️ #${id} yaratildi, lekin yuborilmadi (foydalanuvchi botni boshlaganmi?)`);
      }
      case 'refund': {
        const o = await db.getOrder(Number(parts[0]));
        if (o && o.status === 'paid' && o.method === 'balance' && o.currency === 'XTR') {
          const nb = await db.creditStars(o.user_id, o.amount, 'refund', `Qaytarish: #${o.public_id}`, { orderId: o.id });
          await db.setStatus(o.id, 'refunded');
          await send(o.user_id, (await tOf(o.user_id)).stars_refunded_wallet(o.amount, nb));
          return send(chat, `✅ #${o.id} Stars hisobga qaytarildi (${fmt(o.amount)} ⭐).`);
        }
        // paid Stars orders, and Stars orders parked in review after the automatic refund failed (the item had run out)
        const parked = !!o && o.status === 'review' && o.method === 'stars' && !!o.charge_id;
        if (!o || (!parked && o.status !== 'paid') || o.method !== 'stars' || !o.charge_id) return send(chat, 'Faqat to\'langan Stars buyurtmasini qaytarish mumkin.');
        const r = await tgSafe('refundStarPayment', { user_id: o.user_id, telegram_payment_charge_id: o.charge_id });
        if (!r) return send(chat, '❌ Telegram qaytarishni rad etdi.');
        if (parked) await db.markRefunded(o.id, o.charge_id, 'Qo\'lda qaytarildi (zaxira tugagan)'); else await db.setStatus(o.id, 'refunded');
        return send(chat, `✅ #${o.id} qaytarildi (${fmt(o.amount)} ⭐). Referal bonusi o'zgarmadi.`);
      }
      case 'redeliver': {
        const o = await db.getOrder(Number(parts[0]));
        if (!o || o.status !== 'paid') return send(chat, 'Buyurtma topilmadi yoki to\'lanmagan.');
        return send(chat, (await core.deliver(o)) ? '✅ Yuborildi' : '⚠️ Yuborilmadi');
      }
      case 'hide': case 'show': {
        if (!core.product(parts[0])) return send(chat, 'Mahsulot topilmadi.');
        await db.setActive(parts[0], cmd === 'show');
        return send(chat, cmd === 'show' ? '🟢 Ko\'rinadi' : '🔴 Yashirildi');
      }
      case 'ban': case 'unban': {
        const u = parts[0] && await db.findUser(parts[0]);
        if (!u) return send(chat, 'Foydalanuvchi topilmadi.');
        await db.setBlocked(u.telegram_id, cmd === 'ban');
        return send(chat, cmd === 'ban' ? '⛔ Bloklandi' : '✅ Blokdan chiqarildi');
      }
      case 'addadmin': {
        if (!/^\d+$/.test(parts[0] || '')) return send(chat, 'Format: /addadmin &lt;user_id&gt;');
        await db.setAdmin(Number(parts[0]), true);
        return send(chat, '✅ Admin qo\'shildi');
      }
      case 'broadcast': {
        if (!arg.trim()) return send(chat, 'Format: /broadcast &lt;matn&gt;');
        const ids = await db.allUserIds();
        let ok = 0;
        for (const id of ids) { if (await send(id, arg.trim())) ok++; await new Promise((r) => setTimeout(r, 40)); }
        return send(chat, `📣 Yuborildi: ${ok}/${ids.length}`);
      }
      default: return false;
    }
  }

  // ---------- MCP (src/mcp.mjs): the customer's personal key for AI apps ----------
  const mcpUrl = () => { const b = core.httpsUrl(); return b ? `${b}/mcp` : ''; };
  async function mcpView(uid, t) {
    if (!mcpUrl() || !core.tts.enabled()) return { text: t.mcp_off, markup: { inline_keyboard: [] } };
    const k = await db.mcpKeyInfo(uid);
    return { text: t.mcp_home(!!k, k?.uses || 0), markup: { inline_keyboard: [
      [{ text: k ? t.btn_mcp_rotate : t.btn_mcp_new, callback_data: 'mk', style: 'success' }],
      ...(k ? [[{ text: t.btn_mcp_del, callback_data: 'mkd' }]] : []),
      [{ text: t.back, callback_data: 'tt' }],   // back to the voice screen
    ] } };
  }

  // ---------- updates ----------
  const pendingStart = new Map();   // userId -> deep-link payload that arrived before the language was chosen
  async function startFlow(msg, payload, lang) {
    const chat = msg.chat.id; const uid = msg.from.id;
    if (payload.startsWith('promo_')) { await sendStart(msg, lang); return applyPromo(chat, uid, payload.slice(6)); }
    if (payload.startsWith('p_') && core.product(payload.slice(2))?.listed) return showProduct(chat, uid, payload.slice(2));
    // t.me/<bot>?start=tts_uz: the voice screen with that language's voices (the Mini App button there opens them too)
    const tl = /^tts(?:_(uz|en|ru|other))?$/i.exec(payload);
    if (tl && core.tts.enabled()) {
      if (tl[1]) await core.tts.setVLang(uid, tl[1].toLowerCase()).catch(() => null);
      const v = await ttsView(uid); return send(chat, v.text, { reply_markup: v.markup });
    }
    return sendStart(msg, lang);   // the phone number is never asked automatically (only via the optional profile button)
  }

  async function afterStart(msg, payload, lang) {
    if (await gateBlock(msg.chat.id, msg.from.id, tr(lang), payload)) return;   // the join message first; "Check" continues from here
    await startFlow(msg, payload, lang);
    await sendRefJoin(msg.chat.id, msg.from.id).catch((e) => console.error('[ref join]', e.message));
  }

  async function onMessage(msg) {
    if (msg.chat.type !== 'private' || !msg.from || msg.from.is_bot) return;
    const user = await db.touchUser(msg.from);
    if (user.is_blocked) return;
    const uid = msg.from.id;
    const chat = msg.chat.id;
    const t = tr(user.lang);

    if (msg.successful_payment) {
      const sp = msg.successful_payment;
      const tp = /^t:(\d+):(\d+)$/.exec(sp.invoice_payload || '');
      if (tp) {
        const stars = Number(tp[2]);
        if (Number(tp[1]) !== uid || sp.currency !== 'XTR' || sp.total_amount !== stars) { console.error('[topup] payload mismatch', sp.invoice_payload); return core.notifyAdmins(`⚠️ Topup mos kelmadi: <code>${esc(sp.invoice_payload)}</code> · ${sp.total_amount} ${esc(sp.currency)} · <code>${esc(sp.telegram_payment_charge_id)}</code>`); }
        let r;
        for (let i = 0; i < 3 && !r; i++) {
          try { r = await db.topupStars(uid, stars, sp.telegram_payment_charge_id); }
          catch (e) { console.error('[topup] credit failed', e.message); await new Promise((ok) => setTimeout(ok, 1500 * (i + 1))); }
        }
        if (!r || r.error) {
          await send(chat, t.topup_lost(stars));
          return core.notifyAdmins(`🚨 <b>Topup hisobga tushmadi!</b>\n👤 ${esc(msg.from.first_name)} (<code>${uid}</code>) · ${fmt(stars)} ⭐\nCharge: <code>${esc(sp.telegram_payment_charge_id)}</code>\nQo'shish: <code>/topupfix ${uid} ${stars} ${esc(sp.telegram_payment_charge_id)}</code>`);
        }
        if (r.dup) return;
        await send(chat, t.topup_done(stars, r.balance), { reply_markup: { inline_keyboard: [[{ text: t.btn_catalog, callback_data: 'cs' }]] } });
        return core.notifyAdmins(`⭐ <b>Hisob to'ldirildi</b> · ${fmt(stars)} ⭐\n👤 ${esc(msg.from.first_name)} ${msg.from.username ? '@' + esc(msg.from.username) : ''} (<code>${uid}</code>)\nStars hisob: ${fmt(r.balance)}`);
      }
      const m = /^o:(\d+)$/.exec(sp.invoice_payload || '');
      if (!m) return;
      let order;
      try { order = await core.completeOrder(Number(m[1]), sp.telegram_payment_charge_id); }
      catch (e) {
        // the last item went to somebody else: completeOrder has already refunded the Stars, told the buyer and notified the admins
        if (e?.code === 'NO_STOCK') { console.error('[stock] payment for a sold-out product, order', m[1]); return; }
        throw e;
      }
      if (order) {
        const p = core.product(order.product_id);
        await core.notifyAdmins(`💰 <b>Yangi sotuv</b> · <code>${order.public_id}</code>\n${esc(p?.name)} · ⭐${fmt(order.amount)}\n👤 ${esc(msg.from.first_name)} ${msg.from.username ? '@' + esc(msg.from.username) : ''} (<code>${uid}</code>)`);
      }
      return;
    }

    if (msg.contact) {
      if (msg.contact.user_id !== uid) return send(chat, t.phone_only_own, { reply_markup: { remove_keyboard: true } });
      const phone = '+' + String(msg.contact.phone_number).replace(/\D/g, '');
      const r = await db.setPhone(uid, phone, true);
      if (r.ok) {
        await send(chat, t.phone_saved, { reply_markup: { remove_keyboard: true } });
        const v = await profileView(uid);
        return send(chat, v.text, { reply_markup: v.markup });
      }
      return send(chat, r.error === 'taken' ? t.phone_taken : t.phone_bad, { reply_markup: { remove_keyboard: true } });
    }

    const text = msg.text || '';
    if (Object.values(TABLES).some((T) => T.cancel === text)) return send(chat, t.cancelled, { reply_markup: { remove_keyboard: true } });
    const cm = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
    // /start decides after the language pick (afterStart), /lang and /claim stay open; everything else waits for the channels
    if (!['start', 'lang', 'claim'].includes(cm?.[1]?.toLowerCase()) && await gateBlock(chat, uid, t)) return;
    if (cm) {
      const cmd = cm[1].toLowerCase();
      const arg = cm[2] || '';
      db.trackBot(uid, 'cmd', cmd).catch(() => {});
      if (cmd === 'start') {
        const payload = arg.trim();
        if (payload.startsWith('wl_')) {   // website sign-in: the code + browser, approve / cancel (before the language picker and the channels)
          const q = core.web.request(payload.slice(3));
          if (!q) return send(chat, t.wl_old);
          db.trackBot(uid, 'web_login', 'ask').catch(() => {});
          return send(chat, t.wl_ask(q.code, q.ua), { reply_markup: { inline_keyboard: [[{ text: t.btn_wl_ok, callback_data: `wla:${q.id}`, style: 'success' }], [{ text: t.btn_wl_no, callback_data: `wlx:${q.id}` }]] } });
        }
        if (payload.startsWith('ref_')) {
          const inviter = await db.registerReferral(uid, payload.slice(4));
          if (inviter) await send(inviter, (await tOf(inviter)).ref_joined(msg.from.first_name, core.refStars()));
        }
        // first visit: choose the language first, then continue with whatever the link asked for
        if (!user.lang_chosen) {
          pendingStart.set(uid, payload);
          return send(chat, t.lang_pick, { reply_markup: langKeyboard(null, '') });
        }
        return afterStart(msg, payload, user.lang);
      }
      if (cmd === 'lang') return send(chat, t.lang_current(`${t.flag} ${t.name}`), { reply_markup: langKeyboard(user.lang, '') });
      if (cmd === 'promo') { promoWait.delete(uid); if (!arg.trim()) { promoWait.set(uid, Date.now() + 300000); return send(chat, t.promo_hint); } return applyPromo(chat, uid, arg); }
      if (cmd === 'topup') { const n = Number(String(arg).trim()); if (!arg.trim()) { const v = await topupView(uid); return send(chat, v.text, { reply_markup: v.markup }); } return startTopup(chat, uid, n); }
      if (cmd === 'catalog' || cmd === 'shop') return sendChooser(chat, uid);
      if (cmd === 'about') { const v = aboutView(t); return send(chat, v.text, { reply_markup: v.markup }); }
      if (cmd === 'my' || cmd === 'purchases') return sendPurchases(chat, uid);
      if (cmd === 'profile' || cmd === 'balance' || cmd === 'ref') { const v = await profileView(uid); return send(chat, v.text, { reply_markup: v.markup }); }
      if (cmd === 'help') return send(chat, t.help);
      if (cmd === 'voice' || cmd === 'tts') { if (!core.tts.enabled()) return send(chat, t.e_tts_off); const v = await ttsView(uid); return send(chat, v.text, { reply_markup: v.markup }); }
      if (cmd === 'mcp') { const v = await mcpView(uid, t); return send(chat, v.text, { reply_markup: v.markup }); }
      if (cmd === 'emotions' || cmd === 'emo') { if (!core.tts.enabled()) return send(chat, t.e_tts_off); const v = await ttsEmoView(uid, 0); return send(chat, v.text, { reply_markup: v.markup }); }
      if (cmd === 'claim') {
        const code = db.getSetting('setup_code');
        if (code && arg.trim() === code) {
          await db.setAdmin(uid, true);
          await db.setSetting('setup_code', '');
          return send(chat, `✅ Siz admin bo'ldingiz.\n\n${adminHelp()}`);
        }
        return send(chat, 'Kod noto\'g\'ri yoki ishlatilgan.');
      }
      if (core.isAdmin(uid)) { const r = await adminCommand(msg, cmd, arg); if (r !== false) return r; }
      return send(chat, t.unknown_cmd);
    }

    // payment receipt (photo / image document)
    if (text && promoWait.has(uid)) {
      const until = promoWait.get(uid); promoWait.delete(uid);
      if (until > Date.now() && text.length <= 64) return applyPromo(chat, uid, text);
    }
    const photo = msg.photo?.at(-1);
    const doc = msg.document && /^(image\/|application\/pdf)/.test(msg.document.mime_type || '') ? msg.document : null;
    if (photo || doc) {
      // the customer may name the payment ID in the caption; otherwise the latest unpaid card order is used
      const named = /P-[A-Z0-9]{8}/i.exec(msg.caption || '');
      let order = named ? await db.getOrderByPublicId(named[0]) : null;
      if (order && (order.user_id !== uid || order.status !== 'awaiting_receipt')) order = null;
      order = order || await db.latestAwaiting(uid);
      if (!order) {
        const old = await db.recentCancelled(uid);
        if (old) return send(chat, t.receipt_old_cancelled(core.product(old.product_id)?.name || t.order_word, old.public_id, t.ttl));
        return send(chat, t.need_card_first);
      }
      const fileId = photo ? photo.file_id : doc.file_id;
      const kind = photo ? 'photo' : 'document';
      const p = core.product(order.product_id);
      // A unique-stock order must hold its item while the receipt waits. A rejected receipt released it, so a re-sent receipt takes one again;
      // when the last item went to somebody else meanwhile, the buyer is told at once. The receipt still reaches the admin (the money may
      // really have been paid) with a warning: restock + approve delivers it, otherwise it is refunded by hand.
      // (a reseller product buys its item only when the admin approves the receipt)
      const gone = !!(p?.stockBased && p.stockMode === 'unique') && !core.reseller.isReseller(p.id) && !(await db.reserveStock(order.id, p.id, core.STOCK_TTL_SEC));
      await db.setReceipt(order.id, fileId, kind);
      await send(chat, gone ? t.receipt_nostock(order.public_id, p.name) : t.receipt_ok(order.public_id));
      const cap = `🧾 <b>Yangi chek</b> · <code>${order.public_id}</code>\n📦 ${esc(p?.name)}\n💰 ${fmt(order.amount)} so'm\n👤 ${esc(msg.from.first_name)} ${msg.from.username ? '@' + esc(msg.from.username) : ''} (<code>${uid}</code>)${gone ? "\n\n⚠️ <b>Zaxira tugagan!</b> Mahsulot qolmadi: zaxira qo'shib tasdiqlang yoki pulni qaytaring. Mijozga ogohlantirish yuborildi." : ''}`;
      const markup = { inline_keyboard: [[{ text: '✅ Tasdiqlash', callback_data: `ap:${order.id}`, style: 'success' }, { text: '❌ Rad etish', callback_data: `rj:${order.id}`, style: 'danger' }]] };
      for (const a of core.adminIds()) {
        await tgSafe(kind === 'photo' ? 'sendPhoto' : 'sendDocument', { chat_id: a, [kind]: fileId, caption: cap, parse_mode: 'HTML', reply_markup: markup });
      }
      if (!core.adminIds().length) console.warn('No admin configured - receipt can not be reviewed. Use /claim <code>.');
      return;
    }
    if (text) return core.tts.enabled() ? ttsFromText(msg, t) : send(chat, t.plain_text);
  }

  async function onCallback(cb) {
    const uid = cb.from.id;
    const chat = cb.message?.chat?.id ?? uid;
    const user = await db.touchUser(cb.from);
    if (user.is_blocked) return answer(cb.id);
    let t = tr(user.lang);
    const m = cb.message;
    const [kind, arg] = [cb.data.split(':')[0], cb.data.slice(cb.data.indexOf(':') + 1)];
    const deletable = !!(m && (m.video || m.photo || m.invoice));

    if (cb.data !== 'noop') {   // usage statistics: which buttons are pressed
      db.trackBot(uid, 'btn', kind).catch(() => {});
      if (kind === 'p') {
        const pid = arg.split(':')[0];
        db.trackBot(uid, 'product', pid).catch(() => {});
        if (core.product(pid)) db.addProductViews(uid, [pid]).catch(() => {});   // the product card in the chat is a view too
      }
    }
    if (cb.data === 'noop') return answer(cb.id);
    if (cb.data === 'gc') return onGateCheck(cb, t, user.lang);
    // website sign-in (src/weblogin.mjs): approve / cancel, and "sign out everywhere"; free of the channel lock (the site shows it)
    if (kind === 'wla' || kind === 'wlx') {
      const d = core.web.decide(arg, uid, kind === 'wla');
      if (!d) { await answer(cb.id, t.wl_old, true); return editOrSend(cb, { text: t.wl_old, markup: { inline_keyboard: [] } }); }
      await answer(cb.id);
      db.trackBot(uid, 'web_login', kind === 'wla' ? 'ok' : 'no').catch(() => {});
      return editOrSend(cb, kind === 'wla' ? { text: t.wl_ok(d.ua), markup: { inline_keyboard: [[{ text: t.btn_wl_out, callback_data: 'wlo' }]] } } : { text: t.wl_no, markup: { inline_keyboard: [] } });
    }
    if (cb.data === 'wlo') {
      const n = await core.web.logoutAll(uid);
      await answer(cb.id, t.wl_out(n), true);
      return editOrSend(cb, { text: t.wl_out(n), markup: { inline_keyboard: [] } });
    }
    if (!['lg', 'ls', 'rc'].includes(kind)) {   // mandatory channels: buttons of old messages are locked too
      let g = { open: true };
      try { g = await core.gate(uid); } catch (e) { console.error('[gate]', e.message); }
      if (!g.open) {
        await answer(cb.id, t.e_gate, true);
        db.trackBot(uid, 'gate', 'show').catch(() => {});
        return send(chat, t.gate_bot, { reply_markup: gateMarkup(g.channels, t) });
      }
    }
    if (cb.data === 'home') { await answer(cb.id); return editOrSend(cb, homeView(cb.from.first_name, t)); }
    if (cb.data === 'about') { await answer(cb.id); return editOrSend(cb, aboutView(t)); }
    // ----- language -----
    if (kind === 'lg') {   // open the picker (arg = the screen to return to)
      await answer(cb.id);
      const back = arg === 'pf' || arg === 'home' ? arg : '';
      return editOrSend(cb, { text: t.lang_current(`${t.flag} ${t.name}`), markup: langKeyboard(user.lang, back) });
    }
    if (kind === 'ls') {   // chosen: ls:<lang>[:<back>]
      const [lang, back = ''] = arg.split(':');
      if (!isLang(lang)) return answer(cb.id, tr(user.lang).e_lang, true);
      await db.setLang(uid, lang);
      t = tr(lang);
      await answer(cb.id, t.lang_changed(`${t.flag} ${t.name}`).replace(/<[^>]+>/g, ''));
      applyMenuButton(chat, lang).catch(() => {});
      if (pendingStart.has(uid)) {   // very first choice: continue where the /start link wanted to go
        const payload = pendingStart.get(uid); pendingStart.delete(uid);
        if (m) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
        return afterStart({ chat: { id: chat }, from: cb.from }, payload, lang);
      }
      if (back === 'pf') return editOrSend(cb, await profileView(uid));
      if (back === 'home') return editOrSend(cb, homeView(cb.from.first_name, t));
      return editOrSend(cb, { text: t.lang_current(`${t.flag} ${t.name}`), markup: langKeyboard(lang, '') });
    }
    if (cb.data === 'pf') { await answer(cb.id); return editOrSend(cb, await profileView(uid)); }
    // ----- MCP key: mk = new / replace (the key is shown once, in a message of its own), mkd = delete -----
    if (cb.data === 'mk' || cb.data === 'mkd' || cb.data === 'mc') {
      if (!mcpUrl() || !core.tts.enabled()) return answer(cb.id, t.mcp_off, true);
      if (cb.data === 'mk') {
        const k = newMcpKey(); await db.mcpKeySet(uid, mcpKeyHash(k));
        await answer(cb.id);
        await editOrSend(cb, await mcpView(uid, t));
        return send(chat, t.mcp_key(`${mcpUrl()}/${k}`));
      }
      if (cb.data === 'mkd') { await db.mcpKeyDel(uid); await answer(cb.id, t.mcp_deleted, true); }
      else await answer(cb.id);
      return editOrSend(cb, await mcpView(uid, t));
    }
    // ----- text -> voice -----
    if (kind === 'ty' || kind === 'tn' || kind === 'tc') return onTtsConfirm(cb, t, kind, arg);
    if (['tra', 'trv', 'trf'].includes(kind)) {
      if (!core.tts.enabled()) return answer(cb.id, t.e_tts_off, true);
      return onTtsAgain(cb, t, kind, arg);
    }
    if (['tt', 'tl', 'tls', 'tv', 'tvs', 'tvp', 'tsp', 'tss', 'tfm', 'tem'].includes(kind)) {
      if (!core.tts.enabled()) return answer(cb.id, t.e_tts_off, true);
      if (kind === 'tfm') {   // MP3 <-> WAV
        const f = otherFormat((await core.tts.prefs(uid)).format);
        await db.setTtsPrefs(uid, { format: f });
        await answer(cb.id, t.tts_format_set(f));
        return editOrSend(cb, await ttsView(uid));
      }
      if (kind === 'tt') { await answer(cb.id); return editOrSend(cb, await ttsView(uid)); }
      if (kind === 'tl') { await answer(cb.id); return editOrSend(cb, await ttsLangView(uid)); }
      if (kind === 'tls') {   // tls:<en|uz|ru|other>; the voice follows when it is not in that language (core.tts.setVLang)
        const p = await core.tts.setVLang(uid, arg);
        if (!p) { await answer(cb.id); return editOrSend(cb, await ttsLangView(uid)); }   // a language the admin emptied meanwhile
        await answer(cb.id, t.tts_vlang_set(vlName(t, p.vlang)));
        return editOrSend(cb, await ttsView(uid));
      }
      if (kind === 'tem') { await answer(cb.id); return editOrSend(cb, await ttsEmoView(uid, arg)); }
      if (kind === 'tv') { await answer(cb.id); return editOrSend(cb, await ttsVoicesView(uid, Number(arg) || 0)); }
      if (kind === 'tsp') { await answer(cb.id); return editOrSend(cb, await ttsSpeedView(uid)); }
      if (kind === 'tvp') {   // tvp:<index>:<id prefix> - listen to a voice's sample
        const [i, key] = arg.split(':');
        const v = voiceAt(i, key);
        if (!v) { await answer(cb.id, t.tts_voice_gone, true); return editOrSend(cb, await ttsVoicesView(uid, 0)); }
        if (!/^https:\/\//i.test(v.sample || '')) return answer(cb.id, t.tts_no_sample, true);
        await answer(cb.id, t.tts_sample_loading);
        const idx = core.tts.voices().findIndex((x) => x.id === v.id);
        if (!(await ttsSendSample(chat, t, v, idx))) await send(chat, t.tts_sample_fail);
        return;
      }
      if (kind === 'tvs') {   // tvs:<index>:<id prefix>
        const [i, key] = arg.split(':');
        const v = voiceAt(i, key);
        if (!v) { await answer(cb.id, t.tts_voice_gone, true); return editOrSend(cb, await ttsVoicesView(uid, 0)); }
        await db.setTtsPrefs(uid, { voice: v.id, vlang: core.tts.vLangOf(v) });   // chosen under a sample: its language becomes the shown one
        await answer(cb.id, t.tts_voice_set(v.name || vKey(v)));
        return editOrSend(cb, await ttsView(uid));
      }
      const sp = core.tts.SPEEDS[Number(arg)];   // tss:<index into SPEEDS>
      if (sp === undefined) return answer(cb.id);
      await db.setTtsPrefs(uid, { speed: sp });
      await answer(cb.id, t.tts_speed_set(sp));
      return editOrSend(cb, await ttsView(uid));
    }
    if (cb.data === 'rc') return onRefCheck(cb, t);
    if (cb.data === 'refs') { await answer(cb.id); return editOrSend(cb, await refsView(uid)); }
    // "Xaridlarim": edit the current message in place (from the profile it goes back to the profile)
    if (cb.data === 'my' || cb.data === 'my:pf') { await answer(cb.id); return editOrSend(cb, await purchasesView(uid, cb.data === 'my:pf' ? 'pf' : 'home')); }
    if (kind === 'mp') {   // later pages of the purchases list: mp:<page>[:pf]
      await answer(cb.id);
      const [pageNo, back = ''] = arg.split(':');
      return editOrSend(cb, await purchasesView(uid, back === 'pf' ? 'pf' : 'home', Number(pageNo) || 0));
    }
    if (cb.data === 'pm') {
      await answer(cb.id);
      promoWait.set(uid, Date.now() + 300000);
      return send(chat, t.promo_prompt, { reply_markup: { inline_keyboard: [[{ text: t.promo_cancel_btn, callback_data: 'pmx' }]] } });
    }
    if (cb.data === 'pmx') { promoWait.delete(uid); await answer(cb.id, t.cancelled.replace('.', '')); return tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id }); }
    // a payment method the admin switched off: the old buttons in the chat say so instead of paying
    const PAY_CB = { bs: 'stars', bw: 'wallet', bb: 'balance', bc: 'card', bk: 'click', tu: 'wallet' };
    if (PAY_CB[kind] && !core.payOn(PAY_CB[kind])) return answer(cb.id, t.a_method_off, true);
    if (cb.data === 'tu') {
      await answer(cb.id);
      const v = await topupView(uid);
      if (deletable) { await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id }); return send(chat, v.text, { reply_markup: v.markup }); }
      return editOrSend(cb, v);
    }
    if (kind === 'tu') { await answer(cb.id); return startTopup(chat, uid, Number(arg)); }
    if (kind === 'bw') {
      const p = core.product(arg);
      if (!p?.purchasable) return answer(cb.id, t.product_gone_short, true);
      return serial(`${uid}:${p.id}`, async () => {
        const r = await payFreeingOwnHold(uid, p, async () => (await db.starsBalance(uid)) >= p.price_stars, async () => { await core.readyStock(p.id); return db.payWithStarsBalance(uid, p.id, p.price_stars); });
        if (r.error === 'insufficient') return answer(cb.id, t.a_wallet_low, true);
        if (r.error === 'duplicate') return answer(cb.id, t.a_dup, true);
        if (r.error === 'owned') return answer(cb.id, t.a_owned, true);
        if (r.error === 'soldout') return answer(cb.id, t.a_soldout, true);
        await answer(cb.id, t.a_paid_wallet);
        await core.finishBalancePurchase(r);
        return core.notifyAdmins(`💰 <b>Yangi sotuv (Stars hisob)</b> · <code>${r.order.public_id}</code>\n${esc(p.name)} · ⭐${fmt(p.price_stars)}\n👤 ${esc(cb.from.first_name)} (<code>${uid}</code>)`);
      });
    }
    if (cb.data === 'ph') { await answer(cb.id); return askPhone(chat, uid); }

    if (kind === 'na') return answer(cb.id, t.not_for_sale, true);
    // section chooser: cs[:<screen it was opened from>]
    if (kind === 'cs') { await answer(cb.id); return screen(cb, await chooserView(uid, cb.data === 'cs' ? '' : baseArg(arg))); }
    // section lists: pg:<page>[:ret] (plugins - the original format, kept for old chat messages) | sl:<section>:<page>[:ret]
    if (kind === 'pg' || kind === 'sl') {
      await answer(cb.id);
      const rest = arg.split(':');
      const section = kind === 'sl' ? rest.shift() : 'plugin';
      if (!isSection(section)) return;
      const pageNo = rest.shift();
      return screen(cb, await listView(section, Number(pageNo) || 0, uid, retArg(rest.join(':'))));
    }
    if (kind === 'p') {
      await answer(cb.id);
      const [pid, ...rest] = arg.split(':');
      if (m && !keep(m) && (m.text || deletable)) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
      return showProduct(chat, uid, pid, retArg(rest.join(':')));
    }

    if (kind === 'bs') {
      const p = core.product(arg);
      if (!p?.purchasable) return answer(cb.id, t.product_gone_short, true);
      return serial(`${uid}:${p.id}`, async () => {
        const paid = p.repeatable ? null : await db.paidOrderFor(uid, p.id);   // AI products may be bought again and again
        if (paid) { await answer(cb.id, t.a_owned_sending); return core.deliver(paid); }
        // no "sold out" shortcut here: the order itself decides. It reuses (and extends) the hold this customer already has, so the buyer of
        // the last item can always reopen their own payment; only a real SOLD_OUT is refused.
        let order;
        try { order = await orderFreeingOwnHold(uid, p, () => core.starsOrderFor(uid, p.id)); }
        catch (e) { if (e?.code === 'SOLD_OUT') return answer(cb.id, t.a_soldout, true); throw e; }
        await answer(cb.id);
        const r = await core.sendInvoice(chat, order).catch((e) => { console.error(e.message); return null; });
        if (!r) await send(chat, t.invoice_fail);
      });
    }
    if (kind === 'bb') {
      const p = core.product(arg);
      if (!p?.purchasable) return answer(cb.id, t.product_gone_short, true);
      return serial(`${uid}:${p.id}`, async () => {
        const r = await payFreeingOwnHold(uid, p, async () => ((await db.getUser(uid))?.balance_uzs ?? 0) >= p.price_uzs, async () => { await core.readyStock(p.id); return db.payWithBalance(uid, p.id, p.price_uzs); });
        if (r.error === 'insufficient') return answer(cb.id, t.a_balance_low, true);
        if (r.error === 'duplicate') return answer(cb.id, t.a_dup, true);
        if (r.error === 'owned') return answer(cb.id, t.a_owned, true);
        if (r.error === 'soldout') return answer(cb.id, t.a_soldout, true);
        await answer(cb.id, t.a_paid_balance);
        await core.finishBalancePurchase(r);
        return core.notifyAdmins(`💰 <b>Yangi sotuv (balans)</b> · <code>${r.order.public_id}</code>\n${esc(p.name)} · ${fmt(p.price_uzs)} so'm\n👤 ${esc(cb.from.first_name)} (<code>${uid}</code>)`);
      });
    }
    if (kind === 'bk') {   // Click: create (or reuse) the so'm order, then a URL button to my.click.uz
      const p = core.product(arg);
      if (!p?.purchasable) return answer(cb.id, t.product_gone_short, true);
      if (!core.click.enabled()) return answer(cb.id, t.click_off, true);
      return serial(`${uid}:${p.id}`, async () => {
        if (await core.owns(uid, p.id)) return answer(cb.id, t.a_owned, true);
        let order;
        try { order = await orderFreeingOwnHold(uid, p, () => core.clickOrderFor(uid, p.id)); }
        catch (e) { if (e?.code === 'SOLD_OUT') return answer(cb.id, t.a_soldout, true); throw e; }
        await answer(cb.id);
        return send(chat, t.click_instr(p.name, p.section === 'ai' ? '' : p.version, order.amount, order.public_id, t.ttl), { reply_markup: { inline_keyboard: [[{ text: t.btn_click_pay(order.amount), url: await core.click.payUrl(order) }], backRow(`p:${p.id}`, t)] } });
      });
    }
    if (kind === 'bc') {
      const p = core.product(arg);
      if (!p?.purchasable) return answer(cb.id, t.product_gone_short, true);
      if (!core.cardText()) return answer(cb.id, t.a_card_off, true);
      return serial(`${uid}:${p.id}`, async () => {
        if (await core.owns(uid, p.id)) return answer(cb.id, t.a_owned, true);
        // as with Stars: no "sold out" shortcut - cardOrderFor hands the customer's own hold back (and extends it), so the instructions can be shown again
        let order;
        try { order = await orderFreeingOwnHold(uid, p, () => core.cardOrderFor(uid, p.id)); }
        catch (e) { if (e?.code === 'SOLD_OUT') return answer(cb.id, t.a_soldout, true); throw e; }
        await answer(cb.id);
        // the version only means something for plugins and programs
        return send(chat, t.card_instr(p.name, p.section === 'ai' ? '' : p.version, order.amount, order.public_id, core.cardText(), t.ttl), { reply_markup: { inline_keyboard: [backRow(`p:${p.id}`, t)] } });
      });
    }
    // purchases list: the pressed message itself turns into the file (no new message at the bottom)
    if (kind === 'dm') {
      const o = await db.getOrder(Number(arg));
      if (!o || o.user_id !== uid || o.status !== 'paid') return answer(cb.id, t.a_not_found, true);
      await answer(cb.id, t.a_loading);
      return core.deliver(o, m && !keep(m) ? { edit: { chat_id: chat, message_id: m.message_id } } : {});
    }
    // back from that file card to the list (a file message cannot become text, so it is replaced)
    if (cb.data === 'mb') {
      await answer(cb.id);
      if (canEdit(m)) return editOrSend(cb, await purchasesView(uid));
      if (m && !keep(m)) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });   // a file card is replaced; a message with credentials stays
      return sendPurchases(chat, uid);
    }
    if (kind === 'dl') {
      const o = await db.getOrder(Number(arg));
      if (!o || o.user_id !== uid || o.status !== 'paid') return answer(cb.id, t.a_not_found, true);
      await answer(cb.id, t.a_sending);
      return core.deliver(o);
    }
    if (kind === 'ap' || kind === 'rj') {
      if (!core.isAdmin(uid)) return answer(cb.id, 'Ruxsat yo\'q', true);
      const o = await db.getOrder(Number(arg));
      if (!o || o.status !== 'review') return answer(cb.id, `Holat: ${o?.status || 'topilmadi'}`, true);
      const who = `${cb.from.first_name}${cb.from.username ? ' @' + cb.from.username : ''}`;
      if (kind === 'ap') {
        try { await core.completeOrder(o.id, null); }
        catch (e) {
          if (e?.code === 'NO_STOCK') return noStockOnApprove(cb, o);
          if (e.code === '23505') { await db.setStatus(o.id, 'rejected'); return answer(cb.id, 'Bu foydalanuvchida mahsulot allaqachon bor - rad etildi', true); }
          throw e;
        }
        await answer(cb.id, 'Tasdiqlandi, mahsulot yuborildi');
      } else {
        await db.setStatus(o.id, 'awaiting_receipt');
        await send(o.user_id, (await tOf(o.user_id)).receipt_rejected(o.id));
        await answer(cb.id, 'Rad etildi');
      }
      const mark = kind === 'ap' ? `✅ Tasdiqlandi - ${who}` : `❌ Rad etildi - ${who}`;
      return tgSafe('editMessageCaption', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, caption: (cb.message.caption || '') + `\n\n${mark}`, reply_markup: { inline_keyboard: [] } });
    }
    return answer(cb.id);
  }

  // An admin approved a receipt but no item is left (core has already refunded / parked a Stars order and told its buyer). A card payment
  // cannot be returned automatically: the order stays in review, the buyer is told once, and the admins get a message that stays in the chat.
  const nostockTold = new Set();
  async function noStockOnApprove(cb, o) {
    if (o.method !== 'stars' && !nostockTold.has(o.id)) {
      nostockTold.add(o.id);
      const p = core.product(o.product_id);
      const bt = await tOf(o.user_id);
      await send(o.user_id, bt.nostock_wait(p?.name || o.product_id, o.public_id));
      await core.notifyAdmins(`🚨 <b>Zaxira tugagan - to'langan buyurtma</b> · <code>${esc(o.public_id)}</code>\n📦 ${esc(p?.name || o.product_id)} · ${fmt(o.amount)} so'm (👤 <code>${o.user_id}</code>)\nBuyurtma tekshiruvda qoldi, mijozga xabar yuborildi. Zaxira qo'shib qayta tasdiqlang yoki pulni qo'lda qaytaring va chekni rad eting (#${o.id}).`);
    }
    return answer(cb.id, "Zaxira tugagan - buyurtma tekshiruvda qoldi. Zaxira qo'shib, qayta tasdiqlang.", true);
  }

  async function onPreCheckout(q) {
    const t = await tOf(q.from.id);
    const tp = /^t:(\d+):(\d+)$/.exec(q.invoice_payload || '');
    if (tp) {
      const stars = Number(tp[2]);
      const ok = Number(tp[1]) === q.from.id && q.currency === 'XTR' && q.total_amount === stars && core.validTopup(stars) && !!(await db.getUser(q.from.id));
      if (!ok) console.error('[topup] pre-checkout refused', q.from.id, q.invoice_payload, q.currency, q.total_amount);
      return tgSafe('answerPreCheckoutQuery', ok ? { pre_checkout_query_id: q.id, ok: true } : { pre_checkout_query_id: q.id, ok: false, error_message: t.pre_topup });
    }
    const m = /^o:(\d+)$/.exec(q.invoice_payload || '');
    const o = m && await db.getOrder(Number(m[1]));
    const p = o && core.product(o.product_id);
    if (o && o.status === 'cancelled' && o.user_id === q.from.id) return tgSafe('answerPreCheckoutQuery', { pre_checkout_query_id: q.id, ok: false, error_message: t.pre_cancelled(o.public_id, t.ttl) });
    const valid = !!(o && p && o.user_id === q.from.id && o.method === 'stars' && o.status === 'pending' && q.currency === 'XTR' && q.total_amount === o.amount);
    if (valid && !p.repeatable && await db.paidOrderFor(o.user_id, o.product_id)) return tgSafe('answerPreCheckoutQuery', { pre_checkout_query_id: q.id, ok: false, error_message: t.pre_owned });
    // canPay also holds (or takes) the stock item for this order, so the buyer who holds the last item is let through
    const ok = valid && await core.canPay(o);
    if (valid && !ok && p.stockBased) return tgSafe('answerPreCheckoutQuery', { pre_checkout_query_id: q.id, ok: false, error_message: t.pre_soldout });
    return tgSafe('answerPreCheckoutQuery', ok
      ? { pre_checkout_query_id: q.id, ok: true }
      : { pre_checkout_query_id: q.id, ok: false, error_message: t.pre_changed });
  }

  async function handle(u) {
    try {
      if (!me) me = await tg.call('getMe').catch(() => null);   // start-up could not reach Telegram yet: the bot's own username (referral links) on demand
      if (u.pre_checkout_query) return await onPreCheckout(u.pre_checkout_query);
      if (u.callback_query) return await onCallback(u.callback_query);
      if (u.message) return await onMessage(u.message);
    } catch (e) { console.error('[update]', u.update_id, e); }
  }

  // ---------- lifecycle ----------
  let lastMenuUrl = null;
  async function syncProfile() {
    const base = core.httpsUrl();
    // command list in every language (Telegram shows the one that matches the customer's app language; Uzbek is the default)
    // /voice and /emotions are listed only while text-to-speech is usable (this runs every 30 s, so switching it in the admin panel shows up soon)
    const list = ['start', 'catalog', ...(core.tts.enabled() ? ['voice', 'emotions', ...(base ? ['mcp'] : [])] : []), 'about', 'profile', 'my', 'lang', 'help'];
    const own = { voice: 'cmd_voice', emotions: 'cmd_emotions', mcp: 'cmd_mcp' };
    const cmds = (T) => list.map((command) => ({ command, description: own[command] ? T[own[command]] : T.cmd[command] }));
    await tgSafe('setMyCommands', { commands: cmds(TABLES.uz) });
    for (const l of ['en', 'ru']) await tgSafe('setMyCommands', { commands: cmds(TABLES[l]), language_code: l });
    if (base && base !== lastMenuUrl) {
      const r = await tgSafe('setChatMenuButton', { menu_button: { type: 'web_app', text: TABLES.uz.menu_btn, web_app: { url: base } } });
      if (r) lastMenuUrl = base;
    }
    moveMenuButtons(base);
  }
  // The shop moved to another address (e.g. a new server): every chat whose OWN menu button was set at /start / the language pick still
  // opens the old one (a chat's button wins over the default). In the background, ~20 chats a second, each in its language; the
  // setting menu_url remembers the address so it runs once per move (a restart half-way simply runs it again).
  let menuMove = null;
  function moveMenuButtons(base) {
    if (menuMove || !base || db.getSetting('menu_url') === base) return menuMove;
    menuMove = (async () => {
      const users = await db.menuTargets(); let ok = 0;
      for (const u of users) {
        if (core.httpsUrl() !== base) return;   // moved again meanwhile: the next sync starts over with the newer address
        const body = { chat_id: u.telegram_id, menu_button: { type: 'web_app', text: tr(u.lang).menu_btn, web_app: { url: base } } };
        for (let a = 0; a < 3; a++) {
          try { await tg.call('setChatMenuButton', body); ok++; break; }
          catch (e) { if (!/too many requests|retry after/i.test(e.message || '')) break; await new Promise((r) => setTimeout(r, 3000 * (a + 1))); }   // blocked / deleted chats: skipped quietly
        }
        await new Promise((r) => setTimeout(r, menuPace));
      }
      await db.setSetting('menu_url', base);
      console.log(`[menu] ${ok}/${users.length} chat menu buttons now open ${base}`);
    })().catch((e) => console.error('[menu]', e.message)).finally(() => { menuMove = null; });
    return menuMove;
  }
  const menuPace = Number(env.MENU_PACE_MS) >= 0 && env.MENU_PACE_MS !== undefined ? Number(env.MENU_PACE_MS) : 50;

  // the bot's descriptions: Telegram limits how often they may be set (429 with a long wait), so only when the texts changed
  async function syncDescriptions() {
    const want = ['uz', 'en', 'ru'].map((l) => `${l}:${TABLES[l].bot_desc}\u0001${TABLES[l].bot_short}`).join('\u0002');
    const sig = crypto.createHash('sha256').update(want).digest('hex').slice(0, 32);
    if (db.getSetting('bot_desc_sig') === sig) return;
    let ok = !!(await tgSafe('setMyDescription', { description: TABLES.uz.bot_desc })) & !!(await tgSafe('setMyShortDescription', { short_description: TABLES.uz.bot_short }));
    for (const l of ['en', 'ru']) {
      ok &= !!(await tgSafe('setMyDescription', { description: TABLES[l].bot_desc, language_code: l }));
      ok &= !!(await tgSafe('setMyShortDescription', { short_description: TABLES[l].bot_short, language_code: l }));
    }
    if (ok) await db.setSetting('bot_desc_sig', sig);
  }

  async function start({ webhook = false } = {}) {
    me = await tg.call('getMe');
    if (webhook) {   // first: updates must reach this server even while the slower profile calls below wait on Telegram
      const base = core.httpsUrl();
      if (!base) throw new Error('Webhook mode needs an https PUBLIC_URL / RENDER_EXTERNAL_URL');
      const ok = await tg.call('setWebhook', { url: `${base}/tg/hook`, secret_token: webhookSecret, allowed_updates: ['message', 'callback_query', 'pre_checkout_query'], max_connections: 20 });
      console.log(`[bot] @${me.username} webhook ${ok ? 'set' : 'FAILED'} -> ${base}/tg/hook`);
    }
    syncDescriptions().catch((e) => console.error('[bot] descriptions', e.message));
    await syncProfile().catch((e) => console.error('[bot] profile', e.message));
    setInterval(() => syncProfile().catch(() => {}), 30000).unref();
    if (webhook) return;
    await tgSafe('deleteWebhook', { drop_pending_updates: false });
    console.log(`[bot] @${me.username} polling`);
    let offset = 0;
    for (;;) {
      try {
        const updates = await tg.call('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query', 'pre_checkout_query'] });
        for (const u of updates) { offset = u.update_id + 1; handle(u); }
      } catch (e) {
        console.error('[poll]', e.message);
        await new Promise((r) => setTimeout(r, e.code === 409 ? 5000 : 2000));
      }
    }
  }

  const init = async () => { me = await tg.call('getMe'); };

  // language change from the Mini App (same effect as the chat picker); returns the updated user row
  async function changeLang(userId, lang) {
    const u = await db.setLang(userId, lang);
    if (u) applyMenuButton(userId, lang).catch(() => {});
    return u;
  }

  return { start, init, handle, webhookSecret, profileView, refLink, changeLang, moveMenuButtons, get me() { return me; } };
}
