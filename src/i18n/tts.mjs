// Text-to-speech (src/tts.mjs) texts: the bot screens and the voice message caption (bot + Mini App), plus the API errors.
// Merged on top of the base tables in src/i18n.mjs. Functions get raw values and escape them where needed.
import { esc, fmt } from '../util.mjs';

const dur = (s) => { s = Math.max(1, Math.round(Number(s) || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export default {
  uz: {
    // caption under every generated voice message (bot and Mini App)
    tts_caption: (voice, chars, cost, seconds) => `🎙 <b>${esc(voice)}</b> · ${fmt(chars)} belgi${seconds ? ` · ${dur(seconds)}` : ''}${cost ? ` · ${fmt(cost)} so'm` : ' · bepul'}`,
    e_tts_off: "Ovoz yaratish hozircha o'chirilgan", e_tts_empty: 'Matn kiriting', e_tts_long: (max) => `Matn juda uzun: ko'pi bilan ${fmt(max)} belgi`,
    e_tts_running: 'Oldingi ovoz hali tayyorlanmoqda', e_tts_busy: "Navbat to'la, birozdan keyin urinib ko'ring", e_tts_low: (cost, bal) => `Balans yetarli emas: kerak ${fmt(cost)} so'm, balansda ${fmt(bal)} so'm`,
    e_tts_voice: 'Ovoz topilmadi', e_tts_price: (cost) => `Narx o'zgardi: endi ${fmt(cost)} so'm (bugungi bepul belgilar tugagan). Yangi narxni tasdiqlash uchun qayta urinib ko'ring.`, e_tts_failed: (refunded) => `Ovoz yaratilmadi.${refunded ? ` ${fmt(refunded)} so'm balansga qaytarildi.` : ''} Birozdan keyin qayta urinib ko'ring.`,
    // ---- bot screens: text -> voice ----
    btn_tts: '🎙 Ovoz yaratish', cmd_voice: 'Matndan ovoz yaratish',
    tts_home: (voice, speed, freeLeft, price, max, balance) => `🎙 <b>Matndan ovoz yaratish</b>\n\nIstalgan matnni shu chatga yozib yuboring - bot uni tanlangan ovozda o'qib, <b>ovozli xabar</b> qilib qaytaradi.\n\n<blockquote>🗣 Ovoz: <b>${esc(voice)}</b>\n⚡ Tezlik: <b>${speed}x</b>\n🎁 Bugun bepul: <b>${freeLeft === null ? 'cheksiz' : `${fmt(freeLeft)} belgi`}</b>\n💰 Keyin: <b>${price ? `${fmt(price)} so'm / 1000 belgi` : 'bepul'}</b>\n📏 Bir martada: <b>${fmt(max)}</b> belgigacha\n👛 Balans: <b>${fmt(balance)} so'm</b></blockquote>\n\n<i>Bepul limit har kuni yarim tunda (Toshkent vaqti) yangilanadi.</i>`,
    btn_tts_voice: (name) => `🗣 Ovoz: ${name}`, btn_tts_speed: (speed) => `⚡ Tezlik: ${speed}x`, btn_tts_app: '📱 Mini Appda ochish', btn_tts_change: '🗣 Ovozni almashtirish',
    tts_voices_head: (page, pages, total) => `🗣 <b>Ovozni tanlang</b>\n\nJami ${fmt(total)} ta ovoz${pages > 1 ? ` · ${page + 1}/${pages}-sahifa` : ''}. Tanlangani ✓ bilan belgilangan.`,
    tts_speed_head: (speed) => `⚡ <b>O'qish tezligi</b>\n\nHozir: <b>${speed}x</b>. 1x - oddiy tezlik, kichigi sekinroq, kattasi tezroq.`,
    tts_voice_set: (name) => `✅ Ovoz: ${name}`, tts_speed_set: (speed) => `✅ Tezlik: ${speed}x`, tts_voice_gone: 'Bu ovoz endi mavjud emas',
    tts_quote: (chars, freeChars, cost, price, balance) => `🎙 <b>Ovozlashga tayyor</b>\n\n<blockquote>📝 Matn: <b>${fmt(chars)}</b> belgi\n🎁 Bepul: <b>${fmt(freeChars)}</b> belgi\n💰 Pullik: <b>${fmt(chars - freeChars)}</b> belgi × ${fmt(price)} so'm / 1000\n👛 Balans: ${fmt(balance)} so'm</blockquote>\n\nJami: <b>${fmt(cost)} so'm</b>. Tasdiqlasangiz, balansdan yechiladi.`,
    btn_tts_confirm: (cost) => `✅ Ovozlash · ${fmt(cost)} so'm`, btn_tts_cancel: '✖️ Bekor qilish',
    tts_low: (cost, balance) => `👛 <b>Balans yetarli emas</b>\n\nBu matnni ovozlash <b>${fmt(cost)} so'm</b> turadi, balansingizda <b>${fmt(balance)} so'm</b>.\n\nMatnni qisqartiring, ertangi bepul limitni kuting yoki balansni to'ldiring (promokod yoki admin orqali).`,
    tts_long: (max, chars) => `📏 <b>Matn juda uzun</b>: ${fmt(chars)} belgi.\nBir martada ko'pi bilan <b>${fmt(max)}</b> belgi ovozlanadi - matnni bo'lib yuboring.`,
    tts_making: '⏳ Ovoz tayyorlanmoqda...', tts_cancelled: '✖️ Ovozlash bekor qilindi.', tts_expired: "Bu so'rov eskirgan. Matnni qaytadan yuboring.",
    tts_send_fail: (refunded) => `⚠️ Telegram ovozni qabul qilmadi.${refunded ? ` ${fmt(refunded)} so'm balansga qaytarildi.` : ''} Ovozni Mini App'dan ham yaratishingiz mumkin.`,
  },
  en: {
    tts_caption: (voice, chars, cost, seconds) => `🎙 <b>${esc(voice)}</b> · ${fmt(chars)} chars${seconds ? ` · ${dur(seconds)}` : ''}${cost ? ` · ${fmt(cost)} UZS` : ' · free'}`,
    e_tts_off: 'Voice generation is turned off for now', e_tts_empty: 'Enter some text', e_tts_long: (max) => `Text is too long: ${fmt(max)} characters at most`,
    e_tts_running: 'Your previous voice is still being made', e_tts_busy: 'The queue is full, try again in a moment', e_tts_low: (cost, bal) => `Not enough balance: ${fmt(cost)} UZS needed, you have ${fmt(bal)} UZS`,
    e_tts_voice: 'Voice not found', e_tts_price: (cost) => `The price changed: now ${fmt(cost)} UZS (today's free characters are used up). Try again to confirm the new price.`, e_tts_failed: (refunded) => `The voice could not be made.${refunded ? ` ${fmt(refunded)} UZS returned to your balance.` : ''} Please try again shortly.`,
    btn_tts: '🎙 Make a voice', cmd_voice: 'Text to voice',
    tts_home: (voice, speed, freeLeft, price, max, balance) => `🎙 <b>Text to voice</b>\n\nSend any text to this chat - the bot reads it in the chosen voice and sends it back as a <b>voice message</b>.\n\n<blockquote>🗣 Voice: <b>${esc(voice)}</b>\n⚡ Speed: <b>${speed}x</b>\n🎁 Free today: <b>${freeLeft === null ? 'unlimited' : `${fmt(freeLeft)} chars`}</b>\n💰 Then: <b>${price ? `${fmt(price)} UZS / 1000 chars` : 'free'}</b>\n📏 Per request: up to <b>${fmt(max)}</b> chars\n👛 Balance: <b>${fmt(balance)} UZS</b></blockquote>\n\n<i>The free allowance renews every day at midnight (Tashkent time).</i>`,
    btn_tts_voice: (name) => `🗣 Voice: ${name}`, btn_tts_speed: (speed) => `⚡ Speed: ${speed}x`, btn_tts_app: '📱 Open in Mini App', btn_tts_change: '🗣 Change voice',
    tts_voices_head: (page, pages, total) => `🗣 <b>Choose a voice</b>\n\n${fmt(total)} voices${pages > 1 ? ` · page ${page + 1}/${pages}` : ''}. The current one is marked ✓.`,
    tts_speed_head: (speed) => `⚡ <b>Reading speed</b>\n\nNow: <b>${speed}x</b>. 1x is normal, lower is slower, higher is faster.`,
    tts_voice_set: (name) => `✅ Voice: ${name}`, tts_speed_set: (speed) => `✅ Speed: ${speed}x`, tts_voice_gone: 'This voice is no longer available',
    tts_quote: (chars, freeChars, cost, price, balance) => `🎙 <b>Ready to voice</b>\n\n<blockquote>📝 Text: <b>${fmt(chars)}</b> chars\n🎁 Free: <b>${fmt(freeChars)}</b> chars\n💰 Paid: <b>${fmt(chars - freeChars)}</b> chars × ${fmt(price)} UZS / 1000\n👛 Balance: ${fmt(balance)} UZS</blockquote>\n\nTotal: <b>${fmt(cost)} UZS</b>. Confirm and it is taken from your balance.`,
    btn_tts_confirm: (cost) => `✅ Voice it · ${fmt(cost)} UZS`, btn_tts_cancel: '✖️ Cancel',
    tts_low: (cost, balance) => `👛 <b>Not enough balance</b>\n\nVoicing this text costs <b>${fmt(cost)} UZS</b>, your balance is <b>${fmt(balance)} UZS</b>.\n\nShorten the text, wait for tomorrow's free allowance or top up your balance (promo code or via the admin).`,
    tts_long: (max, chars) => `📏 <b>The text is too long</b>: ${fmt(chars)} chars.\nUp to <b>${fmt(max)}</b> chars can be voiced at once - send it in parts.`,
    tts_making: '⏳ Making the voice...', tts_cancelled: '✖️ Voicing cancelled.', tts_expired: 'This request has expired. Send the text again.',
    tts_send_fail: (refunded) => `⚠️ Telegram did not accept the voice.${refunded ? ` ${fmt(refunded)} UZS returned to your balance.` : ''} You can also make it in the Mini App.`,
  },
  ru: {
    tts_caption: (voice, chars, cost, seconds) => `🎙 <b>${esc(voice)}</b> · ${fmt(chars)} симв.${seconds ? ` · ${dur(seconds)}` : ''}${cost ? ` · ${fmt(cost)} сум` : ' · бесплатно'}`,
    e_tts_off: 'Озвучка сейчас отключена', e_tts_empty: 'Введите текст', e_tts_long: (max) => `Текст слишком длинный: не больше ${fmt(max)} символов`,
    e_tts_running: 'Предыдущая озвучка ещё готовится', e_tts_busy: 'Очередь заполнена, попробуйте чуть позже', e_tts_low: (cost, bal) => `Недостаточно средств: нужно ${fmt(cost)} сум, на балансе ${fmt(bal)} сум`,
    e_tts_voice: 'Голос не найден', e_tts_price: (cost) => `Цена изменилась: теперь ${fmt(cost)} сум (бесплатные символы на сегодня закончились). Повторите, чтобы подтвердить новую цену.`, e_tts_failed: (refunded) => `Не удалось озвучить.${refunded ? ` ${fmt(refunded)} сум возвращено на баланс.` : ''} Попробуйте чуть позже.`,
    btn_tts: '🎙 Озвучить текст', cmd_voice: 'Озвучка текста',
    tts_home: (voice, speed, freeLeft, price, max, balance) => `🎙 <b>Озвучка текста</b>\n\nОтправьте в этот чат любой текст - бот прочитает его выбранным голосом и пришлёт <b>голосовое сообщение</b>.\n\n<blockquote>🗣 Голос: <b>${esc(voice)}</b>\n⚡ Скорость: <b>${speed}x</b>\n🎁 Бесплатно сегодня: <b>${freeLeft === null ? 'без лимита' : `${fmt(freeLeft)} симв.`}</b>\n💰 Дальше: <b>${price ? `${fmt(price)} сум / 1000 симв.` : 'бесплатно'}</b>\n📏 За раз: до <b>${fmt(max)}</b> симв.\n👛 Баланс: <b>${fmt(balance)} сум</b></blockquote>\n\n<i>Бесплатный лимит обновляется каждый день в полночь (по Ташкенту).</i>`,
    btn_tts_voice: (name) => `🗣 Голос: ${name}`, btn_tts_speed: (speed) => `⚡ Скорость: ${speed}x`, btn_tts_app: '📱 Открыть в Mini App', btn_tts_change: '🗣 Сменить голос',
    tts_voices_head: (page, pages, total) => `🗣 <b>Выберите голос</b>\n\nВсего голосов: ${fmt(total)}${pages > 1 ? ` · стр. ${page + 1}/${pages}` : ''}. Текущий отмечен ✓.`,
    tts_speed_head: (speed) => `⚡ <b>Скорость чтения</b>\n\nСейчас: <b>${speed}x</b>. 1x - обычная, меньше - медленнее, больше - быстрее.`,
    tts_voice_set: (name) => `✅ Голос: ${name}`, tts_speed_set: (speed) => `✅ Скорость: ${speed}x`, tts_voice_gone: 'Этот голос больше недоступен',
    tts_quote: (chars, freeChars, cost, price, balance) => `🎙 <b>Готово к озвучке</b>\n\n<blockquote>📝 Текст: <b>${fmt(chars)}</b> симв.\n🎁 Бесплатно: <b>${fmt(freeChars)}</b> симв.\n💰 Платно: <b>${fmt(chars - freeChars)}</b> симв. × ${fmt(price)} сум / 1000\n👛 Баланс: ${fmt(balance)} сум</blockquote>\n\nИтого: <b>${fmt(cost)} сум</b>. После подтверждения сумма спишется с баланса.`,
    btn_tts_confirm: (cost) => `✅ Озвучить · ${fmt(cost)} сум`, btn_tts_cancel: '✖️ Отмена',
    tts_low: (cost, balance) => `👛 <b>Недостаточно средств</b>\n\nОзвучка этого текста стоит <b>${fmt(cost)} сум</b>, на балансе <b>${fmt(balance)} сум</b>.\n\nСократите текст, дождитесь завтрашнего бесплатного лимита или пополните баланс (промокод или через администратора).`,
    tts_long: (max, chars) => `📏 <b>Текст слишком длинный</b>: ${fmt(chars)} симв.\nЗа раз можно озвучить не больше <b>${fmt(max)}</b> симв. - отправьте его частями.`,
    tts_making: '⏳ Готовлю озвучку...', tts_cancelled: '✖️ Озвучка отменена.', tts_expired: 'Запрос устарел. Отправьте текст ещё раз.',
    tts_send_fail: (refunded) => `⚠️ Telegram не принял озвучку.${refunded ? ` ${fmt(refunded)} сум возвращено на баланс.` : ''} Её можно сделать и в Mini App.`,
  },
};
