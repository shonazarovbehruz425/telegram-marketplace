import crypto from 'node:crypto';
import { esc, fmt } from './util.mjs';
import { aspectLabel } from './format.mjs';
import { tr, LANGS, TABLES, isLang } from './i18n.mjs';

const PAGE = 8;
// "where did the customer come from": a screen's back button returns there. Only known screens are accepted from callback data.
const RET_OK = /^(home|my|my:pf|pf|about|dm:\d+)$/;
const retArg = (s) => (RET_OK.test(s || '') ? s : '');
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
  function caption(p, owned, t) {
    const feats = p.features.map((f) => `✅ ${esc(f)}`).join('\n');
    const tail = owned ? t.owned_tail : t.price_tail(p.price_stars, p.price_uzs);
    const head = `🎬 <b>${esc(p.name)}</b> · <i>v${p.version}</i>\n<i>${esc(p.tagline)}</i>\n🎞 <b>${t.format[p.format] || t.format.adaptive}</b>${p.aspect ? ` · ${aspectLabel(p.aspect)}` : ''}`;
    let c = `${head}\n\n<blockquote>${esc(p.description)}</blockquote>\n\n<b>${t.whats_inside}</b>\n<blockquote>${feats}</blockquote>\n\n${tail}`;
    if (c.length > 1000) c = `${head}\n\n<b>${t.whats_inside}</b>\n<blockquote>${feats}</blockquote>\n\n${tail}`;
    return c;
  }

  async function productKeyboard(p, userId, ret = '', t = tr('uz')) {
    const rows = [];
    const paid = await db.paidOrderFor(userId, p.id);
    if (paid) rows.push([{ text: t.btn_dl_again, callback_data: `dl:${paid.id}` }]);
    else {
      rows.push([{ text: t.btn_buy_stars(p.price_stars), callback_data: `bs:${p.id}`, style: 'success' }]);
      const u = await db.getUser(userId);
      if (u && u.balance_stars >= p.price_stars) rows.push([{ text: t.btn_buy_wallet(p.price_stars, u.balance_stars), callback_data: `bw:${p.id}`, style: 'success' }]);
      if (u && u.balance_uzs >= p.price_uzs) rows.push([{ text: t.btn_buy_balance(p.price_uzs), callback_data: `bb:${p.id}`, style: 'success' }]);
      if (core.cardText()) rows.push([{ text: t.btn_buy_card(p.price_uzs), callback_data: `bc:${p.id}`, style: 'success' }]);
    }
    const base = core.httpsUrl();
    if (base) rows.push([{ text: t.btn_open_app, web_app: { url: `${base}/?p=${encodeURIComponent(p.id)}` } }]);
    rows.push(backRow(withRet('pg:0', ret), t));
    return { inline_keyboard: rows };
  }

  async function showProduct(chatId, userId, id, ret = '') {
    const t = await tOf(userId);
    const p = core.product(id);
    if (!p?.available) return send(chatId, t.product_gone);
    const owned = await core.owns(userId, id);
    // cache key changes whenever the preview video is replaced (new storage key / file)
    const key = `vid:${p.id}:${p.previewKey || p.previewSize || p.size}:${p.mediaVer}`;
    const cached = db.getCache(key);
    const markup = await productKeyboard(p, userId, ret, t);
    let files = null;
    if (!cached) {
      if (p.previewFile) files = { video: { path: p.previewFile, filename: `${p.id}.mp4` } };
      else if (p.previewKey) {
        const buf = await core.storage.getBuffer(p.previewKey).catch((e) => { console.error('[preview]', e.message); return null; });
        if (buf) files = { video: { buffer: buf, filename: `${p.id}.mp4` } };
      }
    }
    const r = (cached || files) ? await tgSafe('sendVideo', { chat_id: chatId, video: cached || undefined, caption: caption(p, owned, t), parse_mode: 'HTML', supports_streaming: true, reply_markup: markup }, files) : null;
    if (r?.video?.file_id) await db.putCache(key, r.video.file_id);
    else if (!r) await send(chatId, caption(p, owned, t), { reply_markup: markup });
  }

  async function catalogPage(page, userId, ret = '') {
    const t = await tOf(userId);
    const all = core.allProducts();
    if (!all.length) return { text: t.catalog_empty, markup: { inline_keyboard: [backRow('home', t)] } };
    const owned = new Set((await db.userPaid(userId)).map((o) => o.product_id));
    const pages = Math.max(1, Math.ceil(all.length / PAGE));
    page = Math.min(Math.max(0, page), pages - 1);
    const slice = all.slice(page * PAGE, page * PAGE + PAGE);
    const rows = slice.map((p) => (p.available
      ? [{ text: `${owned.has(p.id) ? '✔️' : '🎬'} ${p.name} - ⭐${fmt(p.price_stars)}`, callback_data: withRet(`p:${p.id}`, ret), style: 'success' }]
      : [{ text: t.cat_unavail(p.name), callback_data: `na:${p.id}`, style: 'danger' }]));
    const nav = [];
    if (page > 0) nav.push({ text: '⬅️', callback_data: withRet(`pg:${page - 1}`, ret), style: 'danger' });
    nav.push({ text: `${page + 1}/${pages}`, callback_data: 'noop' });
    if (page < pages - 1) nav.push({ text: '➡️', callback_data: withRet(`pg:${page + 1}`, ret), style: 'danger' });
    rows.push(nav);
    const base = core.httpsUrl();
    if (base) rows.push([{ text: t.btn_open_app, web_app: { url: base } }]);
    rows.push(backRow(ret || 'home', t));
    const live = all.filter((p) => p.available).length;
    return { text: t.cat_head(all.length, live), markup: { inline_keyboard: rows } };
  }

  async function sendCatalog(chatId, userId, page = 0, editMsg = null, ret = '') {
    const v = await catalogPage(page, userId, ret);
    if (editMsg) return tgSafe('editMessageText', { chat_id: chatId, message_id: editMsg, text: v.text, parse_mode: 'HTML', reply_markup: v.markup });
    return send(chatId, v.text, { reply_markup: v.markup });
  }

  async function purchasesView(userId, back = 'home') {
    const t = await tOf(userId);
    const paid = await db.userPaid(userId);
    if (!paid.length) return { text: t.purchases_none, markup: { inline_keyboard: [[{ text: t.btn_catalog, callback_data: withRet('pg:0', back === 'pf' ? 'my:pf' : 'my') }], backRow(back, t)] } };
    const rows = paid.map((o) => [{ text: `⬇️ ${core.product(o.product_id)?.name || o.product_id}`, callback_data: `dm:${o.id}` }]);
    rows.push(backRow(back, t));
    return { text: t.purchases_head(paid.length), markup: { inline_keyboard: rows } };
  }
  async function sendPurchases(chatId, userId) {
    const v = await purchasesView(userId);
    return send(chatId, v.text, { reply_markup: v.markup });
  }

  // ---------- home / profile / referral ----------
  function homeView(firstName, t) {
    const base = core.httpsUrl();
    const rows = [];
    if (base) rows.push([{ text: t.btn_shop, web_app: { url: base } }]);
    rows.push([{ text: t.btn_catalog, callback_data: 'pg:0' }, { text: t.btn_profile, callback_data: 'pf' }]);
    rows.push([{ text: t.btn_my, callback_data: 'my' }, { text: t.btn_about, callback_data: 'about' }]);
    rows.push([{ text: t.btn_lang, callback_data: 'lg:home' }]);
    return { text: t.home(firstName, core.refPercent()), markup: { inline_keyboard: rows } };
  }

  // "What is a plugin?" - plain-language explanation for first-time buyers
  function aboutView(t) {
    return { text: t.about, markup: { inline_keyboard: [[{ text: t.btn_open_catalog, callback_data: 'pg:0:about', style: 'success' }], backRow('home', t)] } };
  }

  async function profileView(userId) {
    const t = await tOf(userId);
    const p = await db.profile(userId);
    if (!p) return { text: t.profile_missing, markup: { inline_keyboard: [] } };
    const link = refLink(p.referral_code);
    const text = t.profile({
      name: `${p.first_name} ${p.last_name || ''}`.trim(), username: p.username, id: p.telegram_id, phone: p.phone, verified: p.phone_verified,
      balUzs: p.balance_uzs, balStars: p.balance_stars, purchases: p.purchases_count, plugins: p.purchased_plugins ? p.purchased_plugins.split(', ') : [],
      refs: p.referrals_count, refEarned: p.referral_earned, link, pct: core.refPercent(),
    });
    const rows = [
      [{ text: t.btn_topup, callback_data: 'tu', style: 'success' }, { text: t.btn_promo, callback_data: 'pm' }],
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
    return send(chat, t.promo_ok(t.reward(r.stars, r.uzs), r.balance, r.starsBalance), { reply_markup: { inline_keyboard: [[{ text: t.btn_catalog, callback_data: 'pg:0' }, { text: t.btn_profile, callback_data: 'pf' }]] } });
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
    return { text: t.refs({ refs: p.referrals_count, refEarned: p.referral_earned, balUzs: p.balance_uzs }, list, hist), markup: { inline_keyboard: [backRow('pf', t)] } };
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
    if (cb.message?.text) return tgSafe('editMessageText', { chat_id: chat, message_id: cb.message.message_id, text: v.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: v.markup });
    return send(chat, v.text, { reply_markup: v.markup });
  }

  // ---------- admin ----------
  const adminHelp = `🛠 <b>Admin buyruqlari</b>
/products - mahsulotlar va narxlar
/setprice &lt;id&gt; &lt;stars&gt; [so'm] - narx
/setcard &lt;matn&gt; - karta rekvizitlari (karta to'lovini yoqadi)
/orders - oxirgi buyurtmalar (to'lov ID bilan)
/order &lt;P-XXXXXXXX&gt; - bitta to'lovni ID bo'yicha ko'rish
/user &lt;id|@username&gt; - foydalanuvchi profili
/addbalance &lt;id&gt; &lt;so'm&gt; [karta] [izoh] - balans qo'shish (minus = ayirish). "karta" = mijoz kartaga o'tkazdi (tushum hisoblanadi)
/addstars &lt;id&gt; &lt;stars&gt; [karta] [izoh] - Stars hisobga qo'shish (minus = ayirish). "karta" = mijoz to'lov qildi (tushum hisoblanadi)
/topupfix &lt;id&gt; &lt;stars&gt; &lt;charge_id&gt; - tushmay qolgan to'lovni qo'shish
/setref &lt;foiz&gt; - referal bonus foizi
/grant &lt;user_id&gt; &lt;id&gt; - qo'lda berish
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
        const s = await db.stats();
        const top = s.perProduct.slice(0, 5).map((r) => `• ${esc(core.product(r.product_id)?.name || r.product_id)}: ${r.n}`).join('\n') || '-';
        return send(chat, `📊 <b>Statistika</b>\n👥 Foydalanuvchilar: ${s.users} (telefon: ${s.phones})\n✅ To'langan: ${s.paid}\n⭐ Stars: ${fmt(s.stars)}\n💳 So'm: ${fmt(s.uzs)}\n🕓 Chek kutmoqda: ${s.review}\n🤝 Referallar: ${s.referrals} · foiz: ${core.refPercent()}%\n💰 Foydalanuvchilar balansi jami: ${fmt(s.balances)} so'm\n\n🏆 Top:\n${top}\n\n🌐 Mini app: ${core.publicUrl() || '<b>sozlanmagan</b>'}\n💳 Karta: ${core.cardText() ? 'yoqilgan' : "o'chiq (/setcard)"}\n\n${adminHelp}`);
      }
      case 'products': {
        const lines = core.allProducts().map((p) => { return `${p.available ? '🟢' : '🔴'} <code>${p.id}</code> ⭐${fmt(p.price_stars)} / ${fmt(p.price_uzs)} so'm`; });
        return send(chat, lines.join('\n'));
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
      case 'setref': {
        const n = Number(parts[0]);
        if (!Number.isInteger(n) || n < 0 || n > 50) return send(chat, 'Format: /setref &lt;0-50&gt;');
        await db.setSetting('referral_percent', n);
        return send(chat, `✅ Referal bonus: ${n}%`);
      }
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
        return send(chat, `👤 <b>${esc(p.first_name)}</b> ${p.username ? '@' + esc(p.username) : ''}\nID: <code>${p.telegram_id}</code>\n📱 ${p.phone ? esc(p.phone) : '-'}\n💰 ${fmt(p.balance_uzs)} so'm\n🛍 ${p.purchases_count}: ${esc(p.purchased_plugins || '-')}\n👥 ${p.referrals_count} do'st / ${fmt(p.referral_earned)} so'm\n🔗 kod: <code>${p.referral_code}</code>${u.referred_by ? ` · taklif qilgan: <code>${u.referred_by}</code>` : ''}${u.is_blocked ? '\n⛔ bloklangan' : ''}`);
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
        if (await db.paidOrderFor(Number(uid), pid)) return send(chat, 'Foydalanuvchida bu plagin allaqachon bor.');
        const id = await db.createOrder(Number(uid), pid, 'grant', 0, 'XTR', 'pending');
        const o = await core.completeOrder(id, null);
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
        if (!o || o.status !== 'paid' || o.method !== 'stars' || !o.charge_id) return send(chat, 'Faqat to\'langan Stars buyurtmasini qaytarish mumkin.');
        const r = await tgSafe('refundStarPayment', { user_id: o.user_id, telegram_payment_charge_id: o.charge_id });
        if (!r) return send(chat, '❌ Telegram qaytarishni rad etdi.');
        await db.setStatus(o.id, 'refunded');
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

  // ---------- updates ----------
  const pendingStart = new Map();   // userId -> deep-link payload that arrived before the language was chosen
  async function afterStart(msg, payload, lang) {
    const chat = msg.chat.id; const uid = msg.from.id;
    if (payload.startsWith('promo_')) { await sendStart(msg, lang); return applyPromo(chat, uid, payload.slice(6)); }
    if (payload.startsWith('p_') && core.product(payload.slice(2))?.available) return showProduct(chat, uid, payload.slice(2));
    return sendStart(msg, lang);   // the phone number is never asked automatically (only via the optional profile button)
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
        await send(chat, t.topup_done(stars, r.balance), { reply_markup: { inline_keyboard: [[{ text: t.btn_catalog, callback_data: 'pg:0' }]] } });
        return core.notifyAdmins(`⭐ <b>Hisob to'ldirildi</b> · ${fmt(stars)} ⭐\n👤 ${esc(msg.from.first_name)} ${msg.from.username ? '@' + esc(msg.from.username) : ''} (<code>${uid}</code>)\nStars hisob: ${fmt(r.balance)}`);
      }
      const m = /^o:(\d+)$/.exec(sp.invoice_payload || '');
      if (!m) return;
      const order = await core.completeOrder(Number(m[1]), sp.telegram_payment_charge_id);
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
    if (cm) {
      const cmd = cm[1].toLowerCase();
      const arg = cm[2] || '';
      db.trackBot(uid, 'cmd', cmd).catch(() => {});
      if (cmd === 'start') {
        const payload = arg.trim();
        if (payload.startsWith('ref_')) {
          const inviter = await db.registerReferral(uid, payload.slice(4));
          if (inviter) await send(inviter, (await tOf(inviter)).ref_joined(msg.from.first_name, core.refPercent()));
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
      if (cmd === 'catalog' || cmd === 'shop') return sendCatalog(chat, uid, 0);
      if (cmd === 'about') { const v = aboutView(t); return send(chat, v.text, { reply_markup: v.markup }); }
      if (cmd === 'my' || cmd === 'purchases') return sendPurchases(chat, uid);
      if (cmd === 'profile' || cmd === 'balance' || cmd === 'ref') { const v = await profileView(uid); return send(chat, v.text, { reply_markup: v.markup }); }
      if (cmd === 'help') return send(chat, t.help);
      if (cmd === 'claim') {
        const code = db.getSetting('setup_code');
        if (code && arg.trim() === code) {
          await db.setAdmin(uid, true);
          await db.setSetting('setup_code', '');
          return send(chat, `✅ Siz admin bo'ldingiz.\n\n${adminHelp}`);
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
      await db.setReceipt(order.id, fileId, kind);
      const p = core.product(order.product_id);
      await send(chat, t.receipt_ok(order.public_id));
      const cap = `🧾 <b>Yangi chek</b> · <code>${order.public_id}</code>\n📦 ${esc(p?.name)}\n💰 ${fmt(order.amount)} so'm\n👤 ${esc(msg.from.first_name)} ${msg.from.username ? '@' + esc(msg.from.username) : ''} (<code>${uid}</code>)`;
      const markup = { inline_keyboard: [[{ text: '✅ Tasdiqlash', callback_data: `ap:${order.id}`, style: 'success' }, { text: '❌ Rad etish', callback_data: `rj:${order.id}`, style: 'danger' }]] };
      for (const a of core.adminIds()) {
        await tgSafe(kind === 'photo' ? 'sendPhoto' : 'sendDocument', { chat_id: a, [kind]: fileId, caption: cap, parse_mode: 'HTML', reply_markup: markup });
      }
      if (!core.adminIds().length) console.warn('No admin configured - receipt can not be reviewed. Use /claim <code>.');
      return;
    }
    if (text) return send(chat, t.plain_text);
  }

  async function onCallback(cb) {
    const uid = cb.from.id;
    const chat = cb.message?.chat?.id ?? uid;
    const user = await db.touchUser(cb.from);
    if (user.is_blocked) return answer(cb.id);
    let t = tr(user.lang);
    const m = cb.message;
    const [kind, arg] = [cb.data.split(':')[0], cb.data.slice(cb.data.indexOf(':') + 1)];
    const deletable = !!(m && (m.video || m.invoice));

    if (cb.data !== 'noop') {   // usage statistics: which buttons are pressed
      db.trackBot(uid, 'btn', kind).catch(() => {});
      if (kind === 'p') db.trackBot(uid, 'product', arg.split(':')[0]).catch(() => {});
    }
    if (cb.data === 'noop') return answer(cb.id);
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
    if (cb.data === 'refs') { await answer(cb.id); return editOrSend(cb, await refsView(uid)); }
    // "Xaridlarim": edit the current message in place (from the profile it goes back to the profile)
    if (cb.data === 'my' || cb.data === 'my:pf') { await answer(cb.id); return editOrSend(cb, await purchasesView(uid, cb.data === 'my:pf' ? 'pf' : 'home')); }
    if (cb.data === 'pm') {
      await answer(cb.id);
      promoWait.set(uid, Date.now() + 300000);
      return send(chat, t.promo_prompt, { reply_markup: { inline_keyboard: [[{ text: t.promo_cancel_btn, callback_data: 'pmx' }]] } });
    }
    if (cb.data === 'pmx') { promoWait.delete(uid); await answer(cb.id, t.cancelled.replace('.', '')); return tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id }); }
    if (cb.data === 'tu') {
      await answer(cb.id);
      const v = await topupView(uid);
      if (deletable) { await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id }); return send(chat, v.text, { reply_markup: v.markup }); }
      return editOrSend(cb, v);
    }
    if (kind === 'tu') { await answer(cb.id); return startTopup(chat, uid, Number(arg)); }
    if (kind === 'bw') {
      const p = core.product(arg);
      if (!p?.available) return answer(cb.id, t.product_gone_short, true);
      const r = await db.payWithStarsBalance(uid, p.id, p.price_stars);
      if (r.error === 'insufficient') return answer(cb.id, t.a_wallet_low, true);
      if (r.error === 'owned') return answer(cb.id, t.a_owned, true);
      await answer(cb.id, t.a_paid_wallet);
      await core.finishBalancePurchase(r);
      return core.notifyAdmins(`💰 <b>Yangi sotuv (Stars hisob)</b> · <code>${r.order.public_id}</code>\n${esc(p.name)} · ⭐${fmt(p.price_stars)}\n👤 ${esc(cb.from.first_name)} (<code>${uid}</code>)`);
    }
    if (cb.data === 'ph') { await answer(cb.id); return askPhone(chat, uid); }

    if (kind === 'na') return answer(cb.id, t.not_for_sale, true);
    if (kind === 'pg') {
      await answer(cb.id);
      const [pageNo, ...rest] = arg.split(':');
      const ret = retArg(rest.join(':'));
      if (m?.text) return sendCatalog(chat, uid, Number(pageNo), m.message_id, ret);
      if (deletable) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
      return sendCatalog(chat, uid, Number(pageNo), null, ret);
    }
    if (kind === 'p') {
      await answer(cb.id);
      const [pid, ...rest] = arg.split(':');
      if (m && (m.text || deletable)) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
      return showProduct(chat, uid, pid, retArg(rest.join(':')));
    }

    if (kind === 'bs') {
      const p = core.product(arg);
      if (!p?.available) return answer(cb.id, t.product_gone_short, true);
      const paid = await db.paidOrderFor(uid, p.id);
      if (paid) { await answer(cb.id, t.a_owned_sending); return core.deliver(paid); }
      await answer(cb.id);
      const order = await core.starsOrderFor(uid, p.id);
      const r = await core.sendInvoice(chat, order).catch((e) => { console.error(e.message); return null; });
      if (!r) await send(chat, t.invoice_fail);
      return;
    }
    if (kind === 'bb') {
      const p = core.product(arg);
      if (!p?.available) return answer(cb.id, t.product_gone_short, true);
      const r = await db.payWithBalance(uid, p.id, p.price_uzs);
      if (r.error === 'insufficient') return answer(cb.id, t.a_balance_low, true);
      if (r.error === 'owned') return answer(cb.id, t.a_owned, true);
      await answer(cb.id, t.a_paid_balance);
      await core.finishBalancePurchase(r);
      return core.notifyAdmins(`💰 <b>Yangi sotuv (balans)</b> · <code>${r.order.public_id}</code>\n${esc(p.name)} · ${fmt(p.price_uzs)} so'm\n👤 ${esc(cb.from.first_name)} (<code>${uid}</code>)`);
    }
    if (kind === 'bc') {
      const p = core.product(arg);
      if (!p?.available) return answer(cb.id, t.product_gone_short, true);
      if (!core.cardText()) return answer(cb.id, t.a_card_off, true);
      if (await db.paidOrderFor(uid, p.id)) return answer(cb.id, t.a_owned, true);
      await answer(cb.id);
      return send(chat, core.cardInstructions(await core.cardOrderFor(uid, p.id), user.lang), { reply_markup: { inline_keyboard: [backRow(`p:${p.id}`, t)] } });
    }
    // purchases list: the pressed message itself turns into the file (no new message at the bottom)
    if (kind === 'dm') {
      const o = await db.getOrder(Number(arg));
      if (!o || o.user_id !== uid || o.status !== 'paid') return answer(cb.id, t.a_not_found, true);
      await answer(cb.id, t.a_loading);
      return core.deliver(o, m ? { edit: { chat_id: chat, message_id: m.message_id } } : {});
    }
    // back from that file card to the list (a file message cannot become text, so it is replaced)
    if (cb.data === 'mb') {
      await answer(cb.id);
      if (m?.text) return editOrSend(cb, await purchasesView(uid));
      if (m) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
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
          if (e.code === '23505') { await db.setStatus(o.id, 'rejected'); return answer(cb.id, 'Bu foydalanuvchida plagin allaqachon bor - rad etildi', true); }
          throw e;
        }
        await answer(cb.id, 'Tasdiqlandi, fayl yuborildi');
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
    let ok = !!(o && p?.available && o.user_id === q.from.id && o.method === 'stars' && o.status === 'pending' && q.currency === 'XTR' && q.total_amount === o.amount);
    if (ok && await db.paidOrderFor(o.user_id, o.product_id)) return tgSafe('answerPreCheckoutQuery', { pre_checkout_query_id: q.id, ok: false, error_message: t.pre_owned });
    return tgSafe('answerPreCheckoutQuery', ok
      ? { pre_checkout_query_id: q.id, ok: true }
      : { pre_checkout_query_id: q.id, ok: false, error_message: t.pre_changed });
  }

  async function handle(u) {
    try {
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
    const cmds = (T) => ['start', 'catalog', 'about', 'profile', 'my', 'lang', 'help'].map((command) => ({ command, description: T.cmd[command] }));
    await tgSafe('setMyCommands', { commands: cmds(TABLES.uz) });
    for (const l of ['en', 'ru']) await tgSafe('setMyCommands', { commands: cmds(TABLES[l]), language_code: l });
    if (base && base !== lastMenuUrl) {
      const r = await tgSafe('setChatMenuButton', { menu_button: { type: 'web_app', text: TABLES.uz.menu_btn, web_app: { url: base } } });
      if (r) lastMenuUrl = base;
    }
  }

  async function start({ webhook = false } = {}) {
    me = await tg.call('getMe');
    await tgSafe('setMyDescription', { description: TABLES.uz.bot_desc });
    await tgSafe('setMyShortDescription', { short_description: TABLES.uz.bot_short });
    for (const l of ['en', 'ru']) {
      await tgSafe('setMyDescription', { description: TABLES[l].bot_desc, language_code: l });
      await tgSafe('setMyShortDescription', { short_description: TABLES[l].bot_short, language_code: l });
    }
    await syncProfile();
    setInterval(() => syncProfile().catch(() => {}), 30000).unref();
    if (webhook) {
      const base = core.httpsUrl();
      if (!base) throw new Error('Webhook mode needs an https PUBLIC_URL / RENDER_EXTERNAL_URL');
      const ok = await tg.call('setWebhook', { url: `${base}/tg/hook`, secret_token: webhookSecret, allowed_updates: ['message', 'callback_query', 'pre_checkout_query'], max_connections: 20 });
      console.log(`[bot] @${me.username} webhook ${ok ? 'set' : 'FAILED'} -> ${base}/tg/hook`);
      return;
    }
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

  return { start, init, handle, webhookSecret, profileView, refLink, changeLang, get me() { return me; } };
}
