// Texts used by the server side of the Programs / AI-subscription sections (delivery messages, API errors).
// Owned by the "backend" work-stream. Same shape as uz.mjs / en.mjs / ru.mjs; keys here win over the base tables.
// Functions take RAW values and escape them here. Credentials are only ever rendered by deliver_item* (never logged).
import { esc, fmt } from '../util.mjs';

// Fit user text (admin instructions) into what is left of a Telegram message: cut the RAW text until its escaped form fits.
function fit(raw, budget) {
  const s = String(raw ?? '').trim();
  if (budget < 8) return '';
  if (esc(s).length <= budget) return esc(s);
  let lo = 0; let hi = s.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (esc(s.slice(0, mid)).length <= budget - 1) lo = mid; else hi = mid - 1; }
  let cut = s.slice(0, lo);
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);   // never split an emoji in half
  return `${esc(cut.trimEnd())}…`;
}
const MSG_BUDGET = 3900;   // stay well under Telegram's 4096

// One builder for all languages: L = labels of that language.
function itemMessage(L, name, duration, id, kind, fields, instructions) {
  const f = fields || {};
  const lines = [];
  if (kind === 'account') {
    lines.push(`👤 ${L.login}: <code>${esc(f.login)}</code>`, `🔑 ${L.password}: <code>${esc(f.password)}</code>`);
  } else if (kind === 'link') lines.push(`🔗 ${L.link}: <code>${esc(f.link)}</code>`);
  else lines.push(`🔐 ${L.text}:\n<code>${esc(f.text)}</code>`);
  if (f.note) lines.push(`📝 ${L.note}: ${esc(f.note)}`);
  const head = `✅ <b>${L.paid}</b>\n\n📦 <b>${esc(name)}</b>${duration ? ` · ⏳ ${esc(duration)}` : ''}\n🆔 ${L.pay_id}: <code>${esc(id)}</code>\n\n`;
  const core = head + lines.join('\n');
  const tail = `\n\n⚠️ <i>${L.warn}</i>`;
  const budget = MSG_BUDGET - core.length - tail.length - 40;
  const ins = instructions && budget > 40 ? fit(instructions, budget) : '';
  return core + (ins ? `\n\n<b>${L.instructions}:</b>\n<blockquote>${ins}</blockquote>` : '') + tail;
}

const labels = {
  uz: { paid: "To'lov qabul qilindi - rahmat!", pay_id: "To'lov ID", login: 'Login', password: 'Parol', link: 'Havola', text: 'Kalit / matn', note: 'Izoh', instructions: "Ko'rsatma", warn: "Bu ma'lumotlarni hech kimga bermang va ulashmang." },
  en: { paid: 'Payment received - thank you!', pay_id: 'Payment ID', login: 'Login', password: 'Password', link: 'Link', text: 'Key / text', note: 'Note', instructions: 'Instructions', warn: 'Do not share these details with anyone.' },
  ru: { paid: 'Оплата получена - спасибо!', pay_id: 'ID платежа', login: 'Логин', password: 'Пароль', link: 'Ссылка', text: 'Ключ / текст', note: 'Заметка', instructions: 'Инструкция', warn: 'Никому не передавайте эти данные.' },
};

export default {
  uz: {
    // ---- Click ----
    btn_buy_click: (uzs) => `🔵 Click orqali (${fmt(uzs)} so'm)`,
    btn_click_pay: (uzs) => `🔵 Click'da to'lash · ${fmt(uzs)} so'm`,
    click_instr: (name, version, amount, id, ttl) => `🔵 <b>Click orqali to'lov</b>\n\n📦 <b>${esc(name)}</b>${version ? ` · <i>v${esc(version)}</i>` : ''}\n💰 Summa: <b>${fmt(amount)} so'm</b>\n🆔 To'lov ID: <code>${esc(id)}</code>\n\n<blockquote>Pastdagi tugmani bosing - Click sahifasida karta (Uzcard / Humo) yoki Click ilovasi orqali to'lang. To'lov o'tishi bilan mahsulot <b>avtomatik</b> shu chatga keladi.</blockquote>\n\n⏳ <i>Havola ${esc(ttl)} amal qiladi.</i>`,
    click_off: "Click orqali to'lov hozircha yoqilmagan",
    click_back: (name, id, amount) => `😔 <b>"${esc(name)}" ni berib bo'lmadi</b> (zaxira tugagan yoki sizda allaqachon bor).\n\n🆔 To'lov ID: <code>${esc(id)}</code>\n<blockquote>To'lagan <b>${fmt(amount)} so'm</b> Click orqali kartangizga qaytarildi.</blockquote>`,
    click_to_balance: (name, id, amount) => `😔 <b>"${esc(name)}" ni berib bo'lmadi</b> (zaxira tugagan yoki sizda allaqachon bor).\n\n🆔 To'lov ID: <code>${esc(id)}</code>\n<blockquote>To'lagan <b>${fmt(amount)} so'm</b> bot balansingizga qo'shildi - boshqa mahsulot olishingiz mumkin. Pulni qaytarish kerak bo'lsa, adminga yozing.</blockquote>`,
    // referral v2: the inviter's message when a friend joined every channel (name = RAW first name)
    ref_rewarded: (name, stars, balance) => `🎉 <b>${esc(name)}</b> shartlarni bajardi: <b>+${fmt(stars)} ⭐</b> hisobingizga qo'shildi.\nStars hisobingiz: <b>${fmt(balance)} ⭐</b>`,
    e_soldout: "Hozircha tugagan - zaxirada qolmadi",
    e_dup: "Xarid hozirgina amalga oshirildi. Yana olish uchun bir necha soniya kuting.",
    e_unreadable: "Ma'lumotni ochib bo'lmadi. Admin bilan bog'laning.",
    e_item_unknown: 'Topilmadi',
    item_labels: labels.uz,
    nostock_refund: (name, id, stars) => `😔 <b>Afsuski, "${esc(name)}" hozirgina tugab qoldi.</b>\n\n🆔 To'lov ID: <code>${esc(id)}</code>\n<blockquote>To'lagan <b>${stars} ⭐</b> Stars Telegram orqali avtomatik qaytarildi.</blockquote>\n<i>Zaxira yangilanganda yana urinib ko'ring.</i>`,
    owned_dup: (name, id) => `⚠️ <b>"${esc(name)}" sizda allaqachon bor.</b>\n\n🆔 To'lov ID: <code>${esc(id)}</code>\n<blockquote>Bu buyurtmani yakunlab bo'lmadi. To'lagan summangiz qo'lda qaytariladi - admin siz bilan bog'lanadi.</blockquote>`,
    nostock_wait: (name, id) => `😔 <b>Afsuski, "${esc(name)}" hozirgina tugab qoldi.</b>\n\n🆔 To'lov ID: <code>${esc(id)}</code>\n<blockquote>To'lovingiz qabul qilindi, ammo mahsulot tugagan. Admin siz bilan bog'lanadi yoki pulni qaytaradi.</blockquote>`,
    deliver_program: (name, version, mb, id, sha) => `✅ <b>To'lov qabul qilindi - rahmat!</b>\n\n💻 <b>${esc(name)}</b>${version ? ` · <i>v${esc(version)}</i>` : ''} · ${mb} MB\n🆔 To'lov ID: <code>${esc(id)}</code>\n🔐 SHA-256: <code>${esc(sha)}…</code>\n\n<i>Faylni yuklab oling va ishga tushiring.</i>`,
    deliver_instructions: (text) => `<b>${labels.uz.instructions}:</b>\n<blockquote>${fit(text, 3800)}</blockquote>`,
    deliver_item: (name, duration, id, kind, fields, instructions) => itemMessage(labels.uz, name, duration, id, kind, fields, instructions),
    deliver_item_part: (label, value, last) => `<b>${esc(label)}:</b>\n<code>${esc(value)}</code>${last ? `\n\n⚠️ <i>${labels.uz.warn}</i>` : ''}`,
    deliver_item_head: (name, duration, id) => `✅ <b>${labels.uz.paid}</b>\n\n📦 <b>${esc(name)}</b>${duration ? ` · ⏳ ${esc(duration)}` : ''}\n🆔 ${labels.uz.pay_id}: <code>${esc(id)}</code>`,
    deliver_unreadable: (name, id) => `✅ <b>To'lov qabul qilindi - rahmat!</b>\n\n📦 <b>${esc(name)}</b>\n🆔 To'lov ID: <code>${esc(id)}</code>\n<blockquote>Ma'lumotni hozir yuborib bo'lmadi. Admin uni tez orada o'zi yuboradi - xavotir olmang, to'lovingiz saqlangan.</blockquote>`,
  },
  en: {
    // ---- Click ----
    btn_buy_click: (uzs) => `🔵 Via Click (${fmt(uzs)} UZS)`,
    btn_click_pay: (uzs) => `🔵 Pay in Click · ${fmt(uzs)} UZS`,
    click_instr: (name, version, amount, id, ttl) => `🔵 <b>Payment via Click</b>\n\n📦 <b>${esc(name)}</b>${version ? ` · <i>v${esc(version)}</i>` : ''}\n💰 Amount: <b>${fmt(amount)} UZS</b>\n🆔 Payment ID: <code>${esc(id)}</code>\n\n<blockquote>Tap the button below and pay on the Click page with a card (Uzcard / Humo) or the Click app. As soon as the payment goes through, the product arrives in this chat <b>automatically</b>.</blockquote>\n\n⏳ <i>The link is valid for ${esc(ttl)}.</i>`,
    click_off: 'Payment via Click is not enabled yet',
    click_back: (name, id, amount) => `😔 <b>"${esc(name)}" could not be delivered</b> (sold out or you already own it).\n\n🆔 Payment ID: <code>${esc(id)}</code>\n<blockquote>The <b>${fmt(amount)} UZS</b> you paid went back to your card through Click.</blockquote>`,
    click_to_balance: (name, id, amount) => `😔 <b>"${esc(name)}" could not be delivered</b> (sold out or you already own it).\n\n🆔 Payment ID: <code>${esc(id)}</code>\n<blockquote>The <b>${fmt(amount)} UZS</b> you paid was added to your bot balance - you can buy another product with it. Write to the admin if you want the money back.</blockquote>`,
    ref_rewarded: (name, stars, balance) => `🎉 <b>${esc(name)}</b> completed the steps: <b>+${fmt(stars)} ⭐</b> was added to your account.\nYour Stars balance: <b>${fmt(balance)} ⭐</b>`,
    e_soldout: 'Sold out - nothing left in stock right now',
    e_dup: 'Just purchased. Wait a few seconds if you want to buy it again.',
    e_unreadable: 'The details could not be opened. Please contact the admin.',
    e_item_unknown: 'Not found',
    item_labels: labels.en,
    nostock_refund: (name, id, stars) => `😔 <b>Sorry, "${esc(name)}" has just sold out.</b>\n\n🆔 Payment ID: <code>${esc(id)}</code>\n<blockquote>The <b>${stars} ⭐</b> Stars you paid were refunded automatically through Telegram.</blockquote>\n<i>Please try again when it is back in stock.</i>`,
    owned_dup: (name, id) => `⚠️ <b>You already own "${esc(name)}".</b>\n\n🆔 Payment ID: <code>${esc(id)}</code>\n<blockquote>This order could not be completed. The money you paid will be returned manually - the admin will contact you.</blockquote>`,
    nostock_wait: (name, id) => `😔 <b>Sorry, "${esc(name)}" has just sold out.</b>\n\n🆔 Payment ID: <code>${esc(id)}</code>\n<blockquote>Your payment was received but the item is gone. The admin will contact you or refund the money.</blockquote>`,
    deliver_program: (name, version, mb, id, sha) => `✅ <b>Payment received - thank you!</b>\n\n💻 <b>${esc(name)}</b>${version ? ` · <i>v${esc(version)}</i>` : ''} · ${mb} MB\n🆔 Payment ID: <code>${esc(id)}</code>\n🔐 SHA-256: <code>${esc(sha)}…</code>\n\n<i>Download the file and run it.</i>`,
    deliver_instructions: (text) => `<b>${labels.en.instructions}:</b>\n<blockquote>${fit(text, 3800)}</blockquote>`,
    deliver_item: (name, duration, id, kind, fields, instructions) => itemMessage(labels.en, name, duration, id, kind, fields, instructions),
    deliver_item_part: (label, value, last) => `<b>${esc(label)}:</b>\n<code>${esc(value)}</code>${last ? `\n\n⚠️ <i>${labels.en.warn}</i>` : ''}`,
    deliver_item_head: (name, duration, id) => `✅ <b>${labels.en.paid}</b>\n\n📦 <b>${esc(name)}</b>${duration ? ` · ⏳ ${esc(duration)}` : ''}\n🆔 ${labels.en.pay_id}: <code>${esc(id)}</code>`,
    deliver_unreadable: (name, id) => `✅ <b>Payment received - thank you!</b>\n\n📦 <b>${esc(name)}</b>\n🆔 Payment ID: <code>${esc(id)}</code>\n<blockquote>The details cannot be sent right now. The admin will send them shortly - do not worry, your payment is saved.</blockquote>`,
  },
  ru: {
    // ---- Click ----
    btn_buy_click: (uzs) => `🔵 Через Click (${fmt(uzs)} сум)`,
    btn_click_pay: (uzs) => `🔵 Оплатить в Click · ${fmt(uzs)} сум`,
    click_instr: (name, version, amount, id, ttl) => `🔵 <b>Оплата через Click</b>\n\n📦 <b>${esc(name)}</b>${version ? ` · <i>v${esc(version)}</i>` : ''}\n💰 Сумма: <b>${fmt(amount)} сум</b>\n🆔 ID платежа: <code>${esc(id)}</code>\n\n<blockquote>Нажмите кнопку ниже и оплатите на странице Click картой (Uzcard / Humo) или через приложение Click. Как только оплата пройдёт, товар придёт в этот чат <b>автоматически</b>.</blockquote>\n\n⏳ <i>Ссылка действует ${esc(ttl)}.</i>`,
    click_off: 'Оплата через Click пока не включена',
    click_back: (name, id, amount) => `😔 <b>«${esc(name)}» выдать не удалось</b> (закончился или уже есть у вас).\n\n🆔 ID платежа: <code>${esc(id)}</code>\n<blockquote>Оплаченные <b>${fmt(amount)} сум</b> возвращены на вашу карту через Click.</blockquote>`,
    click_to_balance: (name, id, amount) => `😔 <b>«${esc(name)}» выдать не удалось</b> (закончился или уже есть у вас).\n\n🆔 ID платежа: <code>${esc(id)}</code>\n<blockquote>Оплаченные <b>${fmt(amount)} сум</b> зачислены на баланс бота - можно купить другой товар. Если нужен возврат денег, напишите администратору.</blockquote>`,
    ref_rewarded: (name, stars, balance) => `🎉 <b>${esc(name)}</b> выполнил(а) условия: <b>+${fmt(stars)} ⭐</b> зачислено на ваш счёт.\nВаш баланс Stars: <b>${fmt(balance)} ⭐</b>`,
    e_soldout: 'Закончилось - сейчас нет в наличии',
    e_dup: 'Покупка только что оформлена. Подождите несколько секунд, чтобы купить ещё раз.',
    e_unreadable: 'Не удалось открыть данные. Свяжитесь с админом.',
    e_item_unknown: 'Не найдено',
    item_labels: labels.ru,
    nostock_refund: (name, id, stars) => `😔 <b>К сожалению, «${esc(name)}» только что закончился.</b>\n\n🆔 ID платежа: <code>${esc(id)}</code>\n<blockquote>Оплаченные <b>${stars} ⭐</b> Stars автоматически возвращены через Telegram.</blockquote>\n<i>Попробуйте снова, когда товар появится.</i>`,
    owned_dup: (name, id) => `⚠️ <b>«${esc(name)}» у вас уже есть.</b>\n\n🆔 ID платежа: <code>${esc(id)}</code>\n<blockquote>Этот заказ нельзя завершить. Оплаченная сумма будет возвращена вручную - админ свяжется с вами.</blockquote>`,
    nostock_wait: (name, id) => `😔 <b>К сожалению, «${esc(name)}» только что закончился.</b>\n\n🆔 ID платежа: <code>${esc(id)}</code>\n<blockquote>Оплата получена, но товара уже нет. Админ свяжется с вами или вернёт деньги.</blockquote>`,
    deliver_program: (name, version, mb, id, sha) => `✅ <b>Оплата получена - спасибо!</b>\n\n💻 <b>${esc(name)}</b>${version ? ` · <i>v${esc(version)}</i>` : ''} · ${mb} МБ\n🆔 ID платежа: <code>${esc(id)}</code>\n🔐 SHA-256: <code>${esc(sha)}…</code>\n\n<i>Скачайте файл и запустите его.</i>`,
    deliver_instructions: (text) => `<b>${labels.ru.instructions}:</b>\n<blockquote>${fit(text, 3800)}</blockquote>`,
    deliver_item: (name, duration, id, kind, fields, instructions) => itemMessage(labels.ru, name, duration, id, kind, fields, instructions),
    deliver_item_part: (label, value, last) => `<b>${esc(label)}:</b>\n<code>${esc(value)}</code>${last ? `\n\n⚠️ <i>${labels.ru.warn}</i>` : ''}`,
    deliver_item_head: (name, duration, id) => `✅ <b>${labels.ru.paid}</b>\n\n📦 <b>${esc(name)}</b>${duration ? ` · ⏳ ${esc(duration)}` : ''}\n🆔 ${labels.ru.pay_id}: <code>${esc(id)}</code>`,
    deliver_unreadable: (name, id) => `✅ <b>Оплата получена - спасибо!</b>\n\n📦 <b>${esc(name)}</b>\n🆔 ID платежа: <code>${esc(id)}</code>\n<blockquote>Сейчас данные отправить не удаётся. Админ вышлет их в ближайшее время - не волнуйтесь, ваш платёж сохранён.</blockquote>`,
  },
};
