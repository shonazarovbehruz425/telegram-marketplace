// Texts used by the bot UI of the catalog sections (section chooser, section lists, program / AI product cards, buttons).
// Owned by the "bot" work-stream. Same shape as uz.mjs / en.mjs / ru.mjs; keys here win over the base tables.
// Functions take RAW values and escape them here. Callback answers / pre-checkout errors are plain text (no HTML).
import { esc, fmt } from '../util.mjs';

const EMOJI = { plugin: '🧩', program: '💻', ai: '🤖' };

// card text of a card payment (the base table's version always prints "v<version>" and promises "the file"; programs / AI products have neither)
const cardInstr = {
  uz: (name, version, amount, id, cardText, ttl) => `💳 <b>Karta orqali to'lov</b>\n\n📦 <b>${esc(name)}</b>${version ? ` · <i>v${esc(version)}</i>` : ''}\n💰 Summa: <b>${fmt(amount)} so'm</b>\n🆔 To'lov ID: <code>${esc(id)}</code>\n\n<blockquote>${esc(cardText)}</blockquote>\n\n<b>Qanday to'lanadi:</b>\n1️⃣ Kartaga <b>${fmt(amount)} so'm</b> o'tkazing (izohga <code>${esc(id)}</code> yozing)\n2️⃣ <b>Chek rasmini</b> shu chatga yuboring\n3️⃣ Admin tasdiqlaydi - mahsulot avtomatik keladi\n\n⏳ <b>${ttl}</b> ichida to'lanmasa, buyurtma <b>avtomatik bekor qilinadi</b>.`,
  en: (name, version, amount, id, cardText, ttl) => `💳 <b>Card payment</b>\n\n📦 <b>${esc(name)}</b>${version ? ` · <i>v${esc(version)}</i>` : ''}\n💰 Amount: <b>${fmt(amount)} UZS</b>\n🆔 Payment ID: <code>${esc(id)}</code>\n\n<blockquote>${esc(cardText)}</blockquote>\n\n<b>How to pay:</b>\n1️⃣ Transfer <b>${fmt(amount)} UZS</b> to the card (put <code>${esc(id)}</code> in the comment)\n2️⃣ Send the <b>receipt photo</b> to this chat\n3️⃣ The admin confirms - your purchase arrives automatically\n\n⏳ If not paid within <b>${ttl}</b>, the order is <b>cancelled automatically</b>.`,
  ru: (name, version, amount, id, cardText, ttl) => `💳 <b>Оплата картой</b>\n\n📦 <b>${esc(name)}</b>${version ? ` · <i>v${esc(version)}</i>` : ''}\n💰 Сумма: <b>${fmt(amount)} сум</b>\n🆔 ID платежа: <code>${esc(id)}</code>\n\n<blockquote>${esc(cardText)}</blockquote>\n\n<b>Как оплатить:</b>\n1️⃣ Переведите <b>${fmt(amount)} сум</b> на карту (в комментарии укажите <code>${esc(id)}</code>)\n2️⃣ Отправьте <b>фото чека</b> в этот чат\n3️⃣ Админ подтвердит - покупка придёт автоматически\n\n⏳ Если не оплатить в течение <b>${ttl}</b>, заказ будет <b>автоматически отменён</b>.`,
};

export default {
  uz: {
    // ---- section chooser / lists ----
    sec: { plugin: 'Plaginlar', program: 'Dasturlar', ai: 'AI obunalar' },
    btn_sec: (sec, n) => `${EMOJI[sec]} ${{ plugin: 'Plaginlar', program: 'Dasturlar', ai: 'AI obunalar' }[sec]} (${n})`,
    choose_head: "📦 <b>Katalog</b>\n\n🧩 <b>Plaginlar</b> - AI video plaginlar\n💻 <b>Dasturlar</b> - tayyor dasturlar\n🤖 <b>AI obunalar</b> - akkaunt, havola yoki kalit\n\n<i>Bo'limni tanlang:</i>",
    sec_head: (sec, total, live) => `${EMOJI[sec]} <b>${{ plugin: 'Plaginlar', program: 'Dasturlar', ai: 'AI obunalar' }[sec]}</b> · ${total} ta\n<i>🟢 sotuvda: ${live}${live < total ? ` · 🔴 tugagan: ${total - live}` : ''}. Birini tanlang - narx va tafsilotlar chiqadi.</i>`,
    sec_empty: (sec) => `${EMOJI[sec]} <b>${{ plugin: 'Plaginlar', program: 'Dasturlar', ai: 'AI obunalar' }[sec]}</b>\n\n<i>Bu bo'limga tez orada yangi mahsulotlar qo'shiladi. 🤖</i>`,
    btn_soldout: (name) => `❌ ${name} - Tugagan`,

    // ---- program / AI product card ----
    dk: { file: 'Fayl', account: 'Akkaunt (login va parol)', link: 'Havola', text: 'Kod / kalit' },
    card_meta: (kind, duration) => `🚚 <b>${kind}</b>${duration ? ` · ⏳ ${esc(duration)}` : ''}`,
    soldout_line: "❌ <b>Tugagan</b> - hozircha zaxirada yo'q",
    stock_left: (n) => `📦 Qoldi: <b>${n}</b>`,
    bought_n: (n) => `✔️ Xaridlaringiz: <b>${n}</b>`,
    held_line: "🔒 <b>Sizga band qilingan</b> - to'lovni yakunlang",
    btn_my_data: "🔑 Ma'lumotlarim",

    // ---- purchases ----
    purchases_head: (n, page = 0, pages = 1) => `🧾 <b>Xaridlaringiz</b> · ${n} ta${pages > 1 ? ` · ${page + 1}/${pages}` : ''}\n<i>Qayta olish uchun tanlang:</i>`,

    // ---- answers / errors ----
    a_soldout: "Tugagan - hozircha zaxirada yo'q",
    a_dup: "Xarid hozirgina amalga oshirildi. Yana olish uchun bir necha soniya kuting.",
    pre_soldout: "Afsuski, mahsulot tugab qoldi. To'lov qilmang - keyinroq qayta urinib ko'ring.",
    pre_owned: 'Siz buni allaqachon sotib olgansiz.',
    a_owned_sending: 'Siz allaqachon sotib olgansiz - yuborilmoqda',
    receipt_nostock: (id, name) => `🕓 <b>Chek qabul qilindi</b>\n🆔 To'lov ID: <code>${esc(id)}</code>\n\n😔 Afsuski, <b>"${esc(name)}"</b> hozirgina tugab qoldi. Admin chekni ko'rib chiqadi: zaxira qo'shilsa mahsulot avtomatik yuboriladi, aks holda admin siz bilan bog'lanadi yoki pulni qaytaradi.`,
    profile_more: (k) => `... va yana ${k} ta (to'liq ro'yxat: Xaridlarim)`,

    // ---- home / profile of the bot ----
    home: (name, stars) => `👋 Salom, <b>${esc(name)}</b>!\n\n🛍 <b>Raqamli mahsulotlar do'koni</b>\n<blockquote>🧩 <b>Plaginlar</b> - Claude, Codex va Antigravity uchun tayyor AI video plaginlar\n💻 <b>Dasturlar</b> - tayyor dasturlar\n🤖 <b>AI obunalar</b> - akkaunt, havola yoki kalit</blockquote>\n\n⭐ <i>So'mda to'lang (Click, karta yoki balans) - mahsulot darhol keladi.</i>\n👥 <i>Do'st taklif qiling: kanallarga a'zo bo'lsa, har biri uchun ${stars} ⭐ olasiz.</i>`,
    cmd: { start: 'Boshlash', catalog: 'Katalog', about: 'Plagin nima?', profile: 'Profil, balans, referal', my: 'Xaridlarim', lang: 'Til / Language', help: 'Yordam' },
    bot_desc: "Plaginlar, dasturlar va AI obunalar do'koni. So'mda (Click, karta) yoki Stars bilan to'lang - mahsulot darhol yuboriladi.",
    bot_short: "Plaginlar, dasturlar, AI obunalar 🛍",
    card_instr: cardInstr.uz,
  },

  en: {
    sec: { plugin: 'Plugins', program: 'Programs', ai: 'AI subscriptions' },
    btn_sec: (sec, n) => `${EMOJI[sec]} ${{ plugin: 'Plugins', program: 'Programs', ai: 'AI subscriptions' }[sec]} (${n})`,
    choose_head: '📦 <b>Catalog</b>\n\n🧩 <b>Plugins</b> - AI video plugins\n💻 <b>Programs</b> - ready-made programs\n🤖 <b>AI subscriptions</b> - an account, a link or a key\n\n<i>Choose a section:</i>',
    sec_head: (sec, total, live) => `${EMOJI[sec]} <b>${{ plugin: 'Plugins', program: 'Programs', ai: 'AI subscriptions' }[sec]}</b> · ${total}\n<i>🟢 on sale: ${live}${live < total ? ` · 🔴 sold out: ${total - live}` : ''}. Pick one to see the price and details.</i>`,
    sec_empty: (sec) => `${EMOJI[sec]} <b>${{ plugin: 'Plugins', program: 'Programs', ai: 'AI subscriptions' }[sec]}</b>\n\n<i>New products are coming to this section soon. 🤖</i>`,
    btn_soldout: (name) => `❌ ${name} - Sold out`,

    dk: { file: 'File', account: 'Account (login and password)', link: 'Link', text: 'Code / key' },
    card_meta: (kind, duration) => `🚚 <b>${kind}</b>${duration ? ` · ⏳ ${esc(duration)}` : ''}`,
    soldout_line: '❌ <b>Sold out</b> - nothing in stock right now',
    stock_left: (n) => `📦 Left: <b>${n}</b>`,
    bought_n: (n) => `✔️ Your purchases: <b>${n}</b>`,
    held_line: '🔒 <b>Reserved for you</b> - complete your payment',
    btn_my_data: '🔑 My details',

    purchases_head: (n, page = 0, pages = 1) => `🧾 <b>Your purchases</b> · ${n}${pages > 1 ? ` · ${page + 1}/${pages}` : ''}\n<i>Pick one to get it again:</i>`,

    a_soldout: 'Sold out - nothing in stock right now',
    a_dup: 'Just purchased. Wait a few seconds if you want to buy it again.',
    pre_soldout: 'Sorry, this item has just sold out. Please do not pay - try again later.',
    pre_owned: 'You already bought this.',
    a_owned_sending: 'You already own this - sending it',
    receipt_nostock: (id, name) => `🕓 <b>Receipt received</b>\n🆔 Payment ID: <code>${esc(id)}</code>\n\n😔 Sorry, <b>"${esc(name)}"</b> has just sold out. The admin will review the receipt: if stock is added your purchase is sent automatically, otherwise the admin will contact you or refund the money.`,
    profile_more: (k) => `... and ${k} more (full list: My purchases)`,

    home: (name, stars) => `👋 Hi, <b>${esc(name)}</b>!\n\n🛍 <b>Digital products store</b>\n<blockquote>🧩 <b>Plugins</b> - ready-made AI video plugins for Claude, Codex and Antigravity\n💻 <b>Programs</b> - ready-made programs\n🤖 <b>AI subscriptions</b> - an account, a link or a key</blockquote>\n\n⭐ <i>Pay in UZS (Click, card or balance) - your purchase arrives instantly.</i>\n👥 <i>Invite a friend: when they join our channels you get ${stars} ⭐ for each one.</i>`,
    cmd: { start: 'Start', catalog: 'Catalog', about: 'What is a plugin?', profile: 'Profile, balance, referrals', my: 'My purchases', lang: 'Til / Language', help: 'Help' },
    bot_desc: 'Store of plugins, programs and AI subscriptions. Pay in UZS (Click, card) or with Stars - your purchase is sent instantly.',
    bot_short: 'Plugins, programs, AI subscriptions 🛍',
    card_instr: cardInstr.en,
  },

  ru: {
    sec: { plugin: 'Плагины', program: 'Программы', ai: 'ИИ-подписки' },
    btn_sec: (sec, n) => `${EMOJI[sec]} ${{ plugin: 'Плагины', program: 'Программы', ai: 'ИИ-подписки' }[sec]} (${n})`,
    choose_head: '📦 <b>Каталог</b>\n\n🧩 <b>Плагины</b> - плагины для AI-видео\n💻 <b>Программы</b> - готовые программы\n🤖 <b>ИИ-подписки</b> - аккаунт, ссылка или ключ\n\n<i>Выберите раздел:</i>',
    sec_head: (sec, total, live) => `${EMOJI[sec]} <b>${{ plugin: 'Плагины', program: 'Программы', ai: 'ИИ-подписки' }[sec]}</b> · ${total}\n<i>🟢 в продаже: ${live}${live < total ? ` · 🔴 закончилось: ${total - live}` : ''}. Выберите - появятся цена и подробности.</i>`,
    sec_empty: (sec) => `${EMOJI[sec]} <b>${{ plugin: 'Плагины', program: 'Программы', ai: 'ИИ-подписки' }[sec]}</b>\n\n<i>Скоро в этом разделе появятся новые товары. 🤖</i>`,
    btn_soldout: (name) => `❌ ${name} - Закончилось`,

    dk: { file: 'Файл', account: 'Аккаунт (логин и пароль)', link: 'Ссылка', text: 'Код / ключ' },
    card_meta: (kind, duration) => `🚚 <b>${kind}</b>${duration ? ` · ⏳ ${esc(duration)}` : ''}`,
    soldout_line: '❌ <b>Закончилось</b> - сейчас нет в наличии',
    stock_left: (n) => `📦 Осталось: <b>${n}</b>`,
    bought_n: (n) => `✔️ Ваших покупок: <b>${n}</b>`,
    held_line: '🔒 <b>Зарезервировано для вас</b> - завершите оплату',
    btn_my_data: '🔑 Мои данные',

    purchases_head: (n, page = 0, pages = 1) => `🧾 <b>Ваши покупки</b> · ${n}${pages > 1 ? ` · ${page + 1}/${pages}` : ''}\n<i>Выберите, чтобы получить снова:</i>`,

    a_soldout: 'Закончилось - сейчас нет в наличии',
    a_dup: 'Покупка только что оформлена. Подождите несколько секунд, чтобы купить ещё раз.',
    pre_soldout: 'К сожалению, товар только что закончился. Не оплачивайте - попробуйте позже.',
    pre_owned: 'Вы уже купили это.',
    a_owned: 'Вы уже купили это',
    a_owned_sending: 'Вы уже купили это - отправляем',
    receipt_nostock: (id, name) => `🕓 <b>Чек получен</b>\n🆔 ID платежа: <code>${esc(id)}</code>\n\n😔 К сожалению, <b>«${esc(name)}»</b> только что закончился. Админ проверит чек: если товар пополнят, покупка придёт автоматически, иначе админ свяжется с вами или вернёт деньги.`,
    profile_more: (k) => `... и ещё ${k} (весь список: Мои покупки)`,

    home: (name, stars) => `👋 Привет, <b>${esc(name)}</b>!\n\n🛍 <b>Магазин цифровых товаров</b>\n<blockquote>🧩 <b>Плагины</b> - готовые плагины для AI-видео (Claude, Codex, Antigravity)\n💻 <b>Программы</b> - готовые программы\n🤖 <b>ИИ-подписки</b> - аккаунт, ссылка или ключ</blockquote>\n\n⭐ <i>Платите в сумах (Click, карта или баланс) - покупка придёт сразу.</i>\n👥 <i>Пригласите друга: когда он подпишется на каналы, вы получите ${stars} ⭐ за каждого.</i>`,
    cmd: { start: 'Начать', catalog: 'Каталог', about: 'Что такое плагин?', profile: 'Профиль, баланс, рефералы', my: 'Мои покупки', lang: 'Til / Language', help: 'Помощь' },
    bot_desc: 'Магазин плагинов, программ и ИИ-подписок. Платите в сумах (Click, карта) или Stars - покупка приходит сразу.',
    bot_short: 'Плагины, программы, ИИ-подписки 🛍',
    card_instr: cardInstr.ru,
  },
};
