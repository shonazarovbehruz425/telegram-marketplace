import crypto from 'node:crypto';
import { esc, fmt } from './core.mjs';

const PAGE = 8;

export function createBot({ db, tg, core, env }) {
  const { tgSafe } = core;
  let me = null;
  const webhookSecret = crypto.createHash('sha256').update('wh:' + env.BOT_TOKEN).digest('hex').slice(0, 48);
  const send = (chat_id, text, extra = {}) => tgSafe('sendMessage', { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  const answer = (id, text, alert = false) => tgSafe('answerCallbackQuery', { callback_query_id: id, text, show_alert: alert });

  // ---------- views ----------
  function priceLine(p) {
    return `💰 ⭐ <b>${fmt(p.price_stars)} Stars</b>  •  💳 <b>${fmt(p.price_uzs)} so'm</b>`;
  }

  function caption(p, owned) {
    const feats = p.features.map((f) => `✅ ${esc(f)}`).join('\n');
    let c = `<b>${esc(p.name)}</b> · v${p.version}\n<i>${esc(p.tagline)}</i>\n\n${esc(p.description)}\n\n${feats}\n\n${owned ? '✔️ <b>Siz sotib olgansiz</b>' : priceLine(p)}`;
    if (c.length > 1000) c = `<b>${esc(p.name)}</b> · v${p.version}\n<i>${esc(p.tagline)}</i>\n\n${feats}\n\n${owned ? '✔️ <b>Siz sotib olgansiz</b>' : priceLine(p)}`;
    return c;
  }

  function productKeyboard(p, userId) {
    const rows = [];
    const paid = db.paidOrderFor(userId, p.id);
    if (paid) rows.push([{ text: '⬇️ Faylni qayta yuborish', callback_data: `dl:${paid.id}` }]);
    else {
      rows.push([{ text: `⭐ Stars bilan sotib olish (${fmt(p.price_stars)})`, callback_data: `bs:${p.id}` }]);
      if (core.cardText()) rows.push([{ text: `💳 Karta orqali (${fmt(p.price_uzs)} so'm)`, callback_data: `bc:${p.id}` }]);
    }
    const base = core.httpsUrl();
    if (base) rows.push([{ text: '🛒 Mini appda ochish', web_app: { url: `${base}/?p=${encodeURIComponent(p.id)}` } }]);
    rows.push([{ text: '⬅️ Orqaga', callback_data: 'pg:0' }]);
    return { inline_keyboard: rows };
  }

  async function showProduct(chatId, userId, id) {
    const p = core.product(id);
    if (!p?.available) return send(chatId, 'Bu mahsulot hozir mavjud emas.');
    const owned = core.owns(userId, id);
    const key = `vid:${p.id}:${p.size}:${core.manifest()[p.id]?.preview?.size}`;
    const cached = db.getCache(key);
    const params = { chat_id: chatId, video: cached || undefined, caption: caption(p, owned), parse_mode: 'HTML', supports_streaming: true, reply_markup: productKeyboard(p, userId) };
    const r = await tgSafe('sendVideo', params, cached ? null : { video: { path: p.previewFile, filename: `${p.id}.mp4` } });
    if (r?.video?.file_id) db.putCache(key, r.video.file_id);
    else if (!r) await send(chatId, caption(p, owned), { reply_markup: productKeyboard(p, userId) });
  }

  function catalogPage(page, userId) {
    const all = core.products();
    if (!all.length) return { text: '📦 Katalog hozircha bo\'sh. Tez orada yangi plaginlar qo\'shiladi.', markup: { inline_keyboard: [[{ text: '⬅️ Orqaga', callback_data: 'home' }]] } };
    const pages = Math.max(1, Math.ceil(all.length / PAGE));
    page = Math.min(Math.max(0, page), pages - 1);
    const slice = all.slice(page * PAGE, page * PAGE + PAGE);
    const rows = slice.map((p) => [{ text: `${core.owns(userId, p.id) ? '✔️' : '🎬'} ${p.name} - ⭐${fmt(p.price_stars)}`, callback_data: `p:${p.id}` }]);
    const nav = [];
    if (page > 0) nav.push({ text: '⬅️', callback_data: `pg:${page - 1}` });
    nav.push({ text: `${page + 1}/${pages}`, callback_data: 'noop' });
    if (page < pages - 1) nav.push({ text: '➡️', callback_data: `pg:${page + 1}` });
    rows.push(nav);
    const base = core.httpsUrl();
    if (base) rows.push([{ text: '🛒 Mini appda ochish', web_app: { url: base } }]);
    rows.push([{ text: '⬅️ Orqaga', callback_data: 'home' }]);
    return { text: `📦 <b>Plaginlar katalogi</b> (${all.length} ta)\nBirini tanlang - namuna videosi va narxi ko'rsatiladi.`, markup: { inline_keyboard: rows } };
  }

  async function sendCatalog(chatId, userId, page = 0, editMsg = null) {
    const v = catalogPage(page, userId);
    if (editMsg) return tgSafe('editMessageText', { chat_id: chatId, message_id: editMsg, text: v.text, parse_mode: 'HTML', reply_markup: v.markup });
    return send(chatId, v.text, { reply_markup: v.markup });
  }

  async function sendPurchases(chatId, userId) {
    const paid = db.userPaid(userId);
    if (!paid.length) return send(chatId, 'Sizda hali xaridlar yo\'q.', { reply_markup: { inline_keyboard: [[{ text: '📦 Katalog', callback_data: 'pg:0' }]] } });
    const rows = paid.map((o) => [{ text: `⬇️ ${core.product(o.product_id)?.name || o.product_id}`, callback_data: `dl:${o.id}` }]);
    rows.push([{ text: '⬅️ Orqaga', callback_data: 'pg:0' }]);
    return send(chatId, `🧾 <b>Xaridlaringiz</b> (${paid.length})\nFaylni qayta olish uchun tanlang:`, { reply_markup: { inline_keyboard: rows } });
  }

  function homeView(firstName) {
    const base = core.httpsUrl();
    const rows = [];
    if (base) rows.push([{ text: '🛒 Do\'konni ochish', web_app: { url: base } }]);
    rows.push([{ text: '📦 Katalog', callback_data: 'pg:0' }, { text: '🧾 Xaridlarim', callback_data: 'my' }]);
    const n = core.products().length;
    return {
      text: `Salom, <b>${esc(firstName)}</b>! 👋\n\n🎬 Bu yerda <b>${n} ta AI video plagini</b> sotiladi (Claude, Codex, Antigravity va boshqalar uchun).\nHar bir plagin uchun <b>namuna video</b> bor - ko'rib, ishonch hosil qilib sotib oling.\n\n⭐ Telegram Stars yoki 💳 karta orqali to'lang - fayl darhol yuboriladi.`,
      markup: { inline_keyboard: rows },
    };
  }

  async function sendStart(msg) {
    const v = homeView(msg.from.first_name);
    await send(msg.chat.id, v.text, { reply_markup: v.markup });
  }

  // ---------- admin ----------
  const adminHelp = `🛠 <b>Admin buyruqlari</b>
/products - mahsulotlar va narxlar
/setprice &lt;id&gt; &lt;stars&gt; [so'm] - narx
/setcard &lt;matn&gt; - karta rekvizitlari (karta to'lovini yoqadi)
/orders - oxirgi buyurtmalar
/grant &lt;user_id&gt; &lt;id&gt; - qo'lda berish
/refund &lt;order_id&gt; - Stars qaytarish
/redeliver &lt;order_id&gt; - qayta yuborish
/hide &lt;id&gt; | /show &lt;id&gt; - sotuvdan olish/qaytarish
/addadmin &lt;user_id&gt; | /broadcast &lt;matn&gt; | /stats`;

  async function adminCommand(msg, cmd, arg) {
    const chat = msg.chat.id;
    const parts = arg.split(/\s+/).filter(Boolean);
    switch (cmd) {
      case 'admin': case 'stats': {
        const s = db.stats();
        const top = s.perProduct.slice(0, 5).map((r) => `• ${esc(core.product(r.product_id)?.name || r.product_id)}: ${r.n}`).join('\n') || '-';
        return send(chat, `📊 <b>Statistika</b>\n👥 Foydalanuvchilar: ${s.users}\n✅ To'langan: ${s.paid}\n⭐ Stars: ${fmt(s.stars)}\n💳 So'm: ${fmt(s.uzs)}\n🕓 Chek kutmoqda: ${s.review}\n\n🏆 Top:\n${top}\n\n🌐 Mini app: ${core.publicUrl() || '<b>sozlanmagan</b>'}\n💳 Karta: ${core.cardText() ? 'yoqilgan' : "o'chiq (/setcard)"}\n\n${adminHelp}`);
      }
      case 'products': {
        const lines = core.catalog.map((c) => { const p = core.product(c.id); return `${p.available ? '🟢' : '🔴'} <code>${p.id}</code> ⭐${fmt(p.price_stars)} / ${fmt(p.price_uzs)} so'm`; });
        return send(chat, lines.join('\n'));
      }
      case 'setprice': {
        const [id, stars, uzs] = parts;
        const p = core.product(id);
        if (!p || !/^\d+$/.test(stars || '')) return send(chat, 'Format: /setprice &lt;id&gt; &lt;stars&gt; [so\'m]');
        const s = Number(stars);
        if (s < 1 || s > 100000) return send(chat, 'Stars 1..100000 oralig\'ida bo\'lsin.');
        const u = /^\d+$/.test(uzs || '') ? Number(uzs) : p.price_uzs;
        db.setPrice(id, s, u);
        return send(chat, `✅ ${esc(p.name)}: ⭐${fmt(s)} / ${fmt(u)} so'm`);
      }
      case 'setcard': {
        if (!arg.trim()) return send(chat, 'Format: /setcard Karta: 8600 xxxx xxxx xxxx\nEgasi: ...');
        db.setSetting('card_text', arg.trim());
        return send(chat, '✅ Karta to\'lovi yoqildi. Mijozga ko\'rinadigan matn:\n\n' + esc(arg.trim()));
      }
      case 'orders': {
        const rows = db.recentOrders(15).map((o) => `#${o.id} ${o.status} · ${o.method} · ${fmt(o.amount)} ${o.currency} · u${o.user_id} · ${esc(o.product_id)}`);
        return send(chat, rows.join('\n') || 'Buyurtma yo\'q');
      }
      case 'grant': {
        const [uid, pid] = parts;
        if (!/^\d+$/.test(uid || '') || !core.product(pid)) return send(chat, 'Format: /grant &lt;user_id&gt; &lt;product_id&gt;');
        const id = db.createOrder(Number(uid), pid, 'grant', 0, 'XTR', 'paid');
        db.markPaid(id, null);
        const ok = await core.deliver(db.getOrder(id));
        return send(chat, ok ? `✅ #${id} yuborildi` : `⚠️ #${id} yaratildi, lekin yuborilmadi (foydalanuvchi botni boshlaganmi?)`);
      }
      case 'refund': {
        const o = db.getOrder(Number(parts[0]));
        if (!o || o.status !== 'paid' || o.method !== 'stars' || !o.charge_id) return send(chat, 'Faqat to\'langan Stars buyurtmasini qaytarish mumkin.');
        const r = await tgSafe('refundStarPayment', { user_id: o.user_id, telegram_payment_charge_id: o.charge_id });
        if (!r) return send(chat, '❌ Telegram qaytarishni rad etdi.');
        db.setStatus(o.id, 'refunded');
        return send(chat, `✅ #${o.id} qaytarildi (${fmt(o.amount)} ⭐)`);
      }
      case 'redeliver': {
        const o = db.getOrder(Number(parts[0]));
        if (!o || o.status !== 'paid') return send(chat, 'Buyurtma topilmadi yoki to\'lanmagan.');
        const ok = await core.deliver(o);
        return send(chat, ok ? '✅ Yuborildi' : '⚠️ Yuborilmadi');
      }
      case 'hide': case 'show': {
        if (!core.product(parts[0])) return send(chat, 'Mahsulot topilmadi.');
        db.setActive(parts[0], cmd === 'show');
        return send(chat, cmd === 'show' ? '🟢 Ko\'rinadi' : '🔴 Yashirildi');
      }
      case 'addadmin': {
        if (!/^\d+$/.test(parts[0] || '')) return send(chat, 'Format: /addadmin &lt;user_id&gt;');
        db.touchUser({ id: Number(parts[0]), first_name: '' });
        db.setAdmin(Number(parts[0]), true);
        return send(chat, '✅ Admin qo\'shildi');
      }
      case 'broadcast': {
        if (!arg.trim()) return send(chat, 'Format: /broadcast &lt;matn&gt;');
        const ids = db.allUserIds();
        let ok = 0;
        for (const id of ids) { if (await send(id, arg.trim())) ok++; await new Promise((r) => setTimeout(r, 40)); }
        return send(chat, `📣 Yuborildi: ${ok}/${ids.length}`);
      }
      default: return false;
    }
  }

  // ---------- updates ----------
  async function onMessage(msg) {
    if (msg.chat.type !== 'private' || !msg.from || msg.from.is_bot) return;
    db.touchUser(msg.from);
    const uid = msg.from.id;

    if (msg.successful_payment) {
      const sp = msg.successful_payment;
      const m = /^o:(\d+)$/.exec(sp.invoice_payload || '');
      if (!m) return;
      const order = await core.completeOrder(Number(m[1]), sp.telegram_payment_charge_id);
      if (order) {
        const p = core.product(order.product_id);
        await core.notifyAdmins(`💰 <b>Yangi sotuv</b> #${order.id}\n${esc(p?.name)} · ⭐${fmt(order.amount)}\n👤 ${esc(msg.from.first_name)} ${msg.from.username ? '@' + esc(msg.from.username) : ''} (<code>${uid}</code>)`);
      }
      return;
    }

    const text = msg.text || '';
    const cm = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
    if (cm) {
      const cmd = cm[1].toLowerCase();
      const arg = cm[2] || '';
      if (cmd === 'start') {
        const payload = arg.trim();
        if (payload.startsWith('p_') && core.product(payload.slice(2))?.available) return showProduct(msg.chat.id, uid, payload.slice(2));
        return sendStart(msg);
      }
      if (cmd === 'catalog' || cmd === 'shop') return sendCatalog(msg.chat.id, uid, 0);
      if (cmd === 'my' || cmd === 'purchases') return sendPurchases(msg.chat.id, uid);
      if (cmd === 'help') return send(msg.chat.id, 'Katalog: /catalog\nXaridlarim: /my\nMuammo bo\'lsa shu chatga yozing - admin javob beradi.');
      if (cmd === 'claim') {
        const code = db.getSetting('setup_code');
        if (code && arg.trim() === code) {
          db.setAdmin(uid, true);
          db.setSetting('setup_code', '');
          return send(msg.chat.id, `✅ Siz admin bo'ldingiz.\n\n${adminHelp}`);
        }
        return send(msg.chat.id, 'Kod noto\'g\'ri yoki ishlatilgan.');
      }
      if (core.isAdmin(uid)) { const r = await adminCommand(msg, cmd, arg); if (r !== false) return r; }
      return send(msg.chat.id, 'Noma\'lum buyruq. /catalog');
    }

    // payment receipt (photo / image document)
    const photo = msg.photo?.at(-1);
    const doc = msg.document && /^(image\/|application\/pdf)/.test(msg.document.mime_type || '') ? msg.document : null;
    if (photo || doc) {
      const order = db.latestAwaiting(uid);
      if (!order) return send(msg.chat.id, 'Avval mahsulotni tanlang va "💳 Karta orqali" tugmasini bosing. /catalog');
      const fileId = photo ? photo.file_id : doc.file_id;
      const kind = photo ? 'photo' : 'document';
      db.setReceipt(order.id, fileId, kind);
      const p = core.product(order.product_id);
      await send(msg.chat.id, `🕓 Chek qabul qilindi (buyurtma #${order.id}). Admin tekshirib tasdiqlaydi - odatda bir necha daqiqa.`);
      const cap = `🧾 <b>Yangi chek</b> #${order.id}\n📦 ${esc(p?.name)}\n💰 ${fmt(order.amount)} so'm\n👤 ${esc(msg.from.first_name)} ${msg.from.username ? '@' + esc(msg.from.username) : ''} (<code>${uid}</code>)`;
      const markup = { inline_keyboard: [[{ text: '✅ Tasdiqlash', callback_data: `ap:${order.id}` }, { text: '❌ Rad etish', callback_data: `rj:${order.id}` }]] };
      for (const a of core.adminIds()) {
        await tgSafe(kind === 'photo' ? 'sendPhoto' : 'sendDocument', { chat_id: a, [kind]: fileId, caption: cap, parse_mode: 'HTML', reply_markup: markup });
      }
      if (!core.adminIds().length) console.warn('No admin configured - receipt can not be reviewed. Use /claim <code>.');
      return;
    }
    if (text) return send(msg.chat.id, 'Katalog uchun /catalog ni bosing.');
  }

  async function onCallback(cb) {
    const uid = cb.from.id;
    const chat = cb.message?.chat?.id ?? uid;
    db.touchUser(cb.from);
    const [kind, arg] = [cb.data.split(':')[0], cb.data.slice(cb.data.indexOf(':') + 1)];

    if (cb.data === 'noop') return answer(cb.id);
    if (cb.data === 'home') {
      await answer(cb.id);
      const v = homeView(cb.from.first_name);
      if (cb.message?.text) return tgSafe('editMessageText', { chat_id: chat, message_id: cb.message.message_id, text: v.text, parse_mode: 'HTML', reply_markup: v.markup });
      return send(chat, v.text, { reply_markup: v.markup });
    }
    if (cb.data === 'my') { await answer(cb.id); return sendPurchases(chat, uid); }
    const m = cb.message;
    const deletable = !!(m && (m.video || m.invoice));
    if (kind === 'pg') {
      await answer(cb.id);
      if (m?.text) return sendCatalog(chat, uid, Number(arg), m.message_id);
      if (deletable) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
      return sendCatalog(chat, uid, Number(arg));
    }
    if (kind === 'p') {
      await answer(cb.id);
      if (m && (m.text || deletable)) await tgSafe('deleteMessage', { chat_id: chat, message_id: m.message_id });
      return showProduct(chat, uid, arg);
    }

    if (kind === 'bs') {
      const p = core.product(arg);
      if (!p?.available) return answer(cb.id, 'Mahsulot mavjud emas', true);
      const paid = db.paidOrderFor(uid, p.id);
      if (paid) { await answer(cb.id, 'Siz allaqachon sotib olgansiz - fayl yuborilmoqda'); return core.deliver(paid); }
      await answer(cb.id);
      const order = core.starsOrderFor(uid, p.id);
      const r = await core.sendInvoice(chat, order).catch((e) => { console.error(e.message); return null; });
      if (!r) await send(chat, '❌ Hisob-faktura yaratib bo\'lmadi. Keyinroq urinib ko\'ring.');
      return;
    }
    if (kind === 'bc') {
      const p = core.product(arg);
      if (!p?.available) return answer(cb.id, 'Mahsulot mavjud emas', true);
      if (!core.cardText()) return answer(cb.id, 'Karta orqali to\'lov hozircha yoqilmagan. Stars dan foydalaning.', true);
      if (db.paidOrderFor(uid, p.id)) return answer(cb.id, 'Siz allaqachon sotib olgansiz', true);
      await answer(cb.id);
      return send(chat, core.cardInstructions(core.cardOrderFor(uid, p.id)), { reply_markup: { inline_keyboard: [[{ text: '⬅️ Orqaga', callback_data: `p:${p.id}` }]] } });
    }
    if (kind === 'dl') {
      const o = db.getOrder(Number(arg));
      if (!o || o.user_id !== uid || o.status !== 'paid') return answer(cb.id, 'Topilmadi', true);
      await answer(cb.id, 'Yuborilmoqda...');
      return core.deliver(o);
    }
    if (kind === 'ap' || kind === 'rj') {
      if (!core.isAdmin(uid)) return answer(cb.id, 'Ruxsat yo\'q', true);
      const o = db.getOrder(Number(arg));
      if (!o || o.status !== 'review') return answer(cb.id, `Holat: ${o?.status || 'topilmadi'}`, true);
      const who = `${cb.from.first_name}${cb.from.username ? ' @' + cb.from.username : ''}`;
      if (kind === 'ap') {
        db.markPaid(o.id, null);
        await core.deliver(db.getOrder(o.id));
        await answer(cb.id, 'Tasdiqlandi, fayl yuborildi');
      } else {
        db.setStatus(o.id, 'awaiting_receipt');
        await send(o.user_id, `❌ Buyurtma #${o.id} cheki tasdiqlanmadi. Iltimos to'g'ri chekni qayta yuboring yoki admin bilan bog'laning.`);
        await answer(cb.id, 'Rad etildi');
      }
      const mark = kind === 'ap' ? `✅ Tasdiqlandi - ${who}` : `❌ Rad etildi - ${who}`;
      return tgSafe('editMessageCaption', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, caption: (cb.message.caption || '') + `\n\n${mark}`, reply_markup: { inline_keyboard: [] } });
    }
    return answer(cb.id);
  }

  async function onPreCheckout(q) {
    const m = /^o:(\d+)$/.exec(q.invoice_payload || '');
    const o = m && db.getOrder(Number(m[1]));
    const p = o && core.product(o.product_id);
    const ok = !!(o && p?.available && o.user_id === q.from.id && o.method === 'stars' && o.status === 'pending' && q.currency === 'XTR' && q.total_amount === o.amount);
    if (ok && db.paidOrderFor(o.user_id, o.product_id)) return tgSafe('answerPreCheckoutQuery', { pre_checkout_query_id: q.id, ok: false, error_message: 'Siz bu plaginni allaqachon sotib olgansiz.' });
    return tgSafe('answerPreCheckoutQuery', ok
      ? { pre_checkout_query_id: q.id, ok: true }
      : { pre_checkout_query_id: q.id, ok: false, error_message: 'Narx yoki buyurtma o\'zgargan. Iltimos qaytadan urinib ko\'ring.' });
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
    await tgSafe('setMyCommands', { commands: [
      { command: 'start', description: 'Boshlash' }, { command: 'catalog', description: 'Plaginlar katalogi' },
      { command: 'my', description: 'Xaridlarim' }, { command: 'help', description: 'Yordam' } ] });
    if (base && base !== lastMenuUrl) {
      const r = await tgSafe('setChatMenuButton', { menu_button: { type: 'web_app', text: '🛒 Do\'kon', web_app: { url: base } } });
      if (r) lastMenuUrl = base;
    }
  }

  async function start({ webhook = false } = {}) {
    me = await tg.call('getMe');
    await tgSafe('setMyDescription', { description: 'AI video plaginlar do\'koni: har bir plagin uchun namuna video. Stars yoki karta bilan to\'lang - fayl darhol yuboriladi.' });
    await tgSafe('setMyShortDescription', { short_description: 'AI video plaginlar do\'koni 🎬' });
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

  return { start, handle, webhookSecret, get me() { return me; } };
}
