// Text-to-speech (src/tts.mjs) texts: the bot screens and the caption under the generated file (bot + Mini App), plus the API errors.
// Merged on top of the base tables in src/i18n.mjs. Functions get raw values and escape them where needed.
// Customer wording (owner's request): "Generatsiya qilish" (generate), never "yaratish".
import { esc, fmt } from '../util.mjs';

const dur = (s) => { s = Math.max(1, Math.round(Number(s) || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const F = (f) => (f === 'wav' ? 'WAV' : 'MP3');
// "Uz 2 · 1x · MP3" - the set-up a text will be generated with
const setup = (voice, speed, format) => `🗣 <b>${esc(voice)}</b> · ⚡ ${speed}x · 🎼 ${F(format)}`;
// the "🎭 Emotsiyalar" guide (bot): one group of tagCatalog() per screen, every cue in <code> - one tap in Telegram copies it
const cue = (tag) => `<code>${esc(`[${tag}]`)}</code>`;
const tagLines = (g) => g.tags.map((x) => `${x.emoji} ${esc(x.label)} — ${cue(x.tag)}`).join('\n');
const emoHead = (g, i, n, about) => `${g.emoji} <b>${esc(g.name)}</b> · ${i + 1}/${n}\n<i>${about[g.id] || ''}</i>\n\n${tagLines(g)}`;
const EMO_ABOUT = {
  uz: { emo: 'Gap qaysi kayfiyatda aytilsin', tone: 'Qanday ovozda: pichirlab, baqirib, shoshib...', sound: "Kulgi, xo'rsinish kabi tovushlar - keyin mos so'zni ham yozing", pause: "To'xtab olish: gaplar orasiga qo'ying" },
  en: { emo: 'The mood a sentence is said in', tone: 'How it sounds: whispered, shouted, hurried...', sound: 'Laughs, sighs and other sounds - write the matching word after them', pause: 'A stop: put it between sentences' },
  ru: { emo: 'С каким настроением сказать фразу', tone: 'Как звучит: шёпотом, криком, торопливо...', sound: 'Смех, вздох и другие звуки - после них напишите подходящее слово', pause: 'Остановка: ставьте между фразами' },
};
const cues = (n) => (n ? ` · 🎭 ${n}` : '');
// the voice language (bot "🌐 Til"): the voice list shows only this language; names are the endonyms, "other" in the customer's language
const VL = { uz: "O'zbekcha", en: 'English', ru: 'Русский' };
const vlang = (other) => (code) => VL[code] || other;
const vlLine = (label, lang, note) => (lang ? `🌐 ${label}: <b>${esc(lang)}</b> <i>(${note})</i>\n` : '');

export default {
  uz: {
    tts_voices_listen: "▶️ - ovoz namunasini tinglash (tanlashdan oldin eshitib ko'ring)",
    tts_sample_caption: (name) => `🎧 <b>${esc(name)}</b> - ovoz namunasi\n<i>Yoqsa, pastdagi tugmani bosing.</i>`, tts_sample_performer: 'Ovoz namunasi',
    btn_tts_pick: (name) => `✅ «${name}» ovozini tanlash`, tts_no_sample: "Bu ovozning namunasi yo'q", tts_sample_loading: '🎧 Namuna yuborilmoqda...',
    tts_sample_fail: "⚠️ Namunani yuborib bo'lmadi. Ovozni tanlab, qisqa matn bilan sinab ko'ring.",
    e_tts_cues: (max) => `Emotsiya teglari juda ko'p: bitta matnda ko'pi bilan ${fmt(max)} ta`,
    // caption under every generated file (bot and Mini App)
    tts_caption: (voice, chars, cost, seconds, format, n = 0) => `🎙 <b>${esc(voice)}</b> · ${F(format)} · ${fmt(chars)} belgi${cues(n)}${seconds ? ` · ${dur(seconds)}` : ''}${cost ? ` · ${fmt(cost)} so'm` : ' · bepul'}`,
    e_tts_off: "Ovoz generatsiya qilish hozircha o'chirilgan", e_tts_empty: 'Matn kiriting', e_tts_long: (max) => `Matn juda uzun: ko'pi bilan ${fmt(max)} belgi`,
    e_tts_running: 'Oldingi ovoz hali generatsiya qilinmoqda', e_tts_busy: "Navbat to'la, birozdan keyin urinib ko'ring", e_tts_low: (cost, bal) => `Balans yetarli emas: kerak ${fmt(cost)} so'm, balansda ${fmt(bal)} so'm`,
    e_tts_voice: 'Ovoz topilmadi', e_tts_price: (cost) => `Narx o'zgardi: endi ${fmt(cost)} so'm (bugungi bepul belgilar tugagan). Yangi narxni tasdiqlash uchun qayta urinib ko'ring.`,
    e_tts_failed: (refunded) => `Ovoz generatsiya qilinmadi.${refunded ? ` ${fmt(refunded)} so'm balansga qaytarildi.` : ''} Birozdan keyin qayta urinib ko'ring.`,
    // ---- bot: text -> voice ----
    btn_tts: '🎙 Ovoz generatsiya qilish', cmd_voice: 'Matndan ovoz generatsiya qilish',
    // ---- MCP: AI apps (Claude, Cursor ...) generate voices with the customer's personal key ----
    cmd_mcp: 'AI uchun ovoz (MCP)', btn_tts_mcp: "🤖 AI'da ishlatish (MCP) · bepul",
    mcp_home: (has, uses) => `🤖 <b>AI uchun ovoz · youtube-plugin MCP</b>\n\nClaude, Cursor va boshqa AI ilovalar shu botdagi ovozlar bilan matnni ovozga aylantira oladi: AI'ga «shu matnni o'zbekcha ovozda o'qib ber» deysiz, tayyor fayl havolasi keladi va fayl shu chatga ham tushadi.\n\nBepul: kunlik bepul belgilaringiz ishlatiladi, pul hech qachon yechilmaydi.\n\n${has ? `🔑 Kalitingiz faol · ${fmt(uses)} marta ishlatilgan` : "🔑 Hali kalit yo'q - «Kalit olish» ni bosing."}`,
    btn_mcp_new: '🔑 Kalit olish', btn_mcp_rotate: '🔄 Yangi kalit', btn_mcp_del: "🗑 Kalitni o'chirish",
    mcp_key: (url) => `🔑 <b>Shaxsiy kalitingiz tayyor</b>\n\nUlash manzili (kalit uning ichida):\n<code>${esc(url)}</code>\n\n<b>Claude (claude.ai / desktop):</b> Settings → Connectors → Add custom connector → shu manzilni qo'ying.\n<b>Claude Code:</b>\n<code>claude mcp add --transport http youtube-plugin ${esc(url)}</code>\n<b>Cursor va boshqalar:</b> MCP server turi «HTTP» (Streamable HTTP), URL - yuqoridagi manzil.\n\n⚠️ Manzilni hech kimga bermang: u bilan sizning bepul belgilaringiz ishlatiladi. «Yangi kalit» olsangiz, eskisi darhol ishlamay qoladi.`,
    mcp_deleted: "Kalit o'chirildi: u bilan endi hech qaysi AI ilova ishlay olmaydi.",
    mcp_off: "AI uchun ovoz hozircha ishlamayapti. Keyinroq qaytib keling.",
    tts_home: (voice, speed, format, freeLeft, price, max, balance, lang) => `🎙 <b>Matndan ovoz generatsiya qilish</b>\n\nIstalgan matnni shu chatga yozib yuboring - bot uni tanlangan ovozda o'qib, <b>${F(format)} fayl</b> qilib yuboradi. Faylni saqlab olishingiz, videoga qo'yishingiz yoki boshqalarga yuborishingiz mumkin.\n\n<blockquote>${vlLine('Til', lang, "faqat shu tildagi ovozlar")}${setup(voice, speed, format)}\n🎁 Bugun bepul: <b>${freeLeft === null ? 'cheksiz' : `${fmt(freeLeft)} belgi`}</b>\n💰 Keyin: <b>${price ? `${fmt(price)} so'm / 1000 belgi` : 'bepul'}</b>\n📏 Bir martada: <b>${fmt(max)}</b> belgigacha\n👛 Balans: <b>${fmt(balance)} so'm</b></blockquote>\n\n🎭 <b>Emotsiya:</b> matnga ${cue('happy')}, ${cue('whispering')}, ${cue('laughing')} kabi teglar qo'shing - ro'yxati «🎭 Emotsiyalar» tugmasida.\n\n<i>MP3 - kichik fayl, hamma joyda ochiladi. WAV - siqilmagan, video montaj uchun. Bepul limit har kuni yarim tunda (Toshkent vaqti) yangilanadi.</i>`,
    btn_tts_vlang: (lang) => `🌐 Til: ${lang}`, btn_tts_vlang_pick: (lang, n) => `${lang} · ${fmt(n)} ta ovoz`, tts_vlang_name: vlang('Boshqa'),
    tts_vlang_head: (lang) => `🌐 <b>Ovoz tili</b>\n\nHozir: <b>${esc(lang)}</b>. Ovozlar ro'yxatida faqat tanlangan tildagi ovozlar chiqadi - matningiz tiliga mosini tanlang.`,
    tts_vlang_set: (lang) => `✅ Til: ${lang}`,
    btn_tts_voice: (name) => `🗣 Ovoz: ${name}`, btn_tts_speed: (speed) => `⚡ Tezlik: ${speed}x`, btn_tts_format: (format) => `🎼 Format: ${F(format)}`,
    btn_tts_app: '📱 Mini Appda ochish', btn_tts_change: '🗣 Ovozni almashtirish', btn_tts_settings: '⚙️ Sozlamalar',
    tts_voices_head: (page, pages, total, lang) => `🗣 <b>Ovozni tanlang</b>${lang ? ` · ${esc(lang)}` : ''}\n\nShu tilda ${fmt(total)} ta ovoz${pages > 1 ? ` · ${page + 1}/${pages}-sahifa` : ''}. Tanlangani ✓ bilan belgilangan.`,
    tts_speed_head: (speed) => `⚡ <b>O'qish tezligi</b>\n\nHozir: <b>${speed}x</b>. 1x - oddiy tezlik, kichigi sekinroq, kattasi tezroq.`,
    tts_voice_set: (name) => `✅ Ovoz: ${name}`, tts_speed_set: (speed) => `✅ Tezlik: ${speed}x`, tts_format_set: (format) => `✅ Format: ${F(format)}`, tts_voice_gone: 'Bu ovoz endi mavjud emas',
    tts_quote: (chars, freeChars, cost, price, balance, voice, speed, format) => `🎙 <b>Generatsiyaga tayyor</b>\n\n<blockquote>${setup(voice, speed, format)}\n📝 Matn: <b>${fmt(chars)}</b> belgi\n🎁 Bepul: <b>${fmt(freeChars)}</b> belgi\n💰 Pullik: <b>${fmt(chars - freeChars)}</b> belgi × ${fmt(price)} so'm / 1000\n👛 Balans: ${fmt(balance)} so'm</blockquote>\n\nJami: <b>${fmt(cost)} so'm</b>. Tasdiqlasangiz, balansdan yechiladi.`,
    btn_tts_confirm: (cost) => `✅ Generatsiya qilish · ${fmt(cost)} so'm`, btn_tts_cancel: '✖️ Bekor qilish',
    tts_low: (cost, balance) => `👛 <b>Balans yetarli emas</b>\n\nBu matnni generatsiya qilish <b>${fmt(cost)} so'm</b> turadi, balansingizda <b>${fmt(balance)} so'm</b>.\n\nMatnni qisqartiring, ertangi bepul limitni kuting yoki balansni to'ldiring (promokod yoki admin orqali).`,
    tts_long: (max, chars) => `📏 <b>Matn juda uzun</b>: ${fmt(chars)} belgi.\nBir martada ko'pi bilan <b>${fmt(max)}</b> belgi generatsiya qilinadi. Matnni bo'lib yuboring yoki birinchi qismini hozir generatsiya qiling.`,
    btn_tts_cut: (max) => `✂️ Birinchi ${fmt(max)} belgini generatsiya qilish`,
    tts_progress: (voice, speed, format, chars) => `⏳ <b>Generatsiya qilinmoqda...</b>\n${setup(voice, speed, format)} · ${fmt(chars)} belgi`,
    tts_making: '⏳ Generatsiya qilinmoqda...', tts_cancelled: '✖️ Generatsiya bekor qilindi.', tts_expired: "Bu so'rov eskirgan. Matnni qaytadan yuboring.",
    tts_too_big: (mb) => `📦 Ovoz tayyor, lekin fayl katta (${mb} MB): Telegram botlarga 50 MB dan katta fayl yuborishga ruxsat bermaydi. Pastdagi tugma bilan saytdan yuklab oling (havola 30 kun ishlaydi).`,
    btn_tts_dl_site: (mb) => `⬇️ Saytdan yuklab olish (${mb} MB)`,
    tts_send_fail: (refunded) => `⚠️ Telegram faylni qabul qilmadi.${refunded ? ` ${fmt(refunded)} so'm balansga qaytarildi.` : ''} Ovozni Mini App'da ham generatsiya qilishingiz mumkin.`,
    // buttons under a generated file: one tap = the same text again (another voice / format)
    btn_tts_again: '🔁 Qayta generatsiya', btn_tts_other: (name) => `🗣 ${name}`, btn_tts_as: (format) => `🎼 ${F(format)} qilib olish`,
    tts_job_gone: "Bu ovoz topilmadi. Matnni qaytadan yuboring.",
    // ---- bot: the emotion cues guide ----
    btn_tts_emo: '🎭 Emotsiyalar', btn_tts_emo_app: "📱 Mini App'da tanlash", cmd_emotions: 'Emotsiya teglari ro\'yxati',
    tts_emo: (g, i, n) => `🎭 <b>Emotsiya bilan gapirtirish</b>\n\nMatnga kvadrat qavsda inglizcha so'z qo'shing - ovoz o'sha joyni shunday o'qiydi:\n<code>[happy] Salom! [laughing] Ha-ha</code>\n\n${emoHead(g, i, n, EMO_ABOUT.uz)}\n\n💡 <b>Maslahatlar</b>\n• Tegni gapning oldiga yozing\n• ${cue('laughing')} dan keyin kulgini ham yozing: "Ha-ha"\n• Bir gapda 2-3 tadan ko'p emas, bitta asosiy hissiyot\n• Erkin inglizcha ham ishlaydi: ${cue('whispering nervously')}\n• Teglar belgiga hisoblanmaydi - bepul\n\n<i>Tegga bossangiz nusxa olinadi. Qisqa gaplarda eng yaxshi chiqadi.</i>`,
  },
  en: {
    tts_voices_listen: '▶️ - listen to a voice sample (hear it before you choose)',
    tts_sample_caption: (name) => `🎧 <b>${esc(name)}</b> - voice sample\n<i>Like it? Tap the button below.</i>`, tts_sample_performer: 'Voice sample',
    btn_tts_pick: (name) => `✅ Choose «${name}»`, tts_no_sample: 'This voice has no sample', tts_sample_loading: '🎧 Sending the sample...',
    tts_sample_fail: '⚠️ Could not send the sample. Choose the voice and try it with a short text.',
    e_tts_cues: (max) => `Too many emotion cues: ${fmt(max)} at most per text`,
    tts_caption: (voice, chars, cost, seconds, format, n = 0) => `🎙 <b>${esc(voice)}</b> · ${F(format)} · ${fmt(chars)} chars${cues(n)}${seconds ? ` · ${dur(seconds)}` : ''}${cost ? ` · ${fmt(cost)} UZS` : ' · free'}`,
    e_tts_off: 'Voice generation is turned off for now', e_tts_empty: 'Enter some text', e_tts_long: (max) => `Text is too long: ${fmt(max)} characters at most`,
    e_tts_running: 'Your previous voice is still being generated', e_tts_busy: 'The queue is full, try again in a moment', e_tts_low: (cost, bal) => `Not enough balance: ${fmt(cost)} UZS needed, you have ${fmt(bal)} UZS`,
    e_tts_voice: 'Voice not found', e_tts_price: (cost) => `The price changed: now ${fmt(cost)} UZS (today's free characters are used up). Try again to confirm the new price.`,
    e_tts_failed: (refunded) => `The voice could not be generated.${refunded ? ` ${fmt(refunded)} UZS returned to your balance.` : ''} Please try again shortly.`,
    btn_tts: '🎙 Generate voice', cmd_voice: 'Generate a voice from text',
    cmd_mcp: 'Voices for AI apps (MCP)', btn_tts_mcp: '🤖 Use in AI apps (MCP) · free',
    mcp_home: (has, uses) => `🤖 <b>Voices for AI · youtube-plugin MCP</b>\n\nClaude, Cursor and other AI apps can turn text into speech with the voices of this bot: ask the AI to "read this text in an English voice", you get a link to the file, and the file lands in this chat too.\n\nFree: your daily free characters are used, money is never taken.\n\n${has ? `🔑 Your key is active · used ${fmt(uses)} times` : '🔑 No key yet - tap "Get a key".'}`,
    btn_mcp_new: '🔑 Get a key', btn_mcp_rotate: '🔄 New key', btn_mcp_del: '🗑 Delete the key',
    mcp_key: (url) => `🔑 <b>Your personal key is ready</b>\n\nConnection URL (the key is inside it):\n<code>${esc(url)}</code>\n\n<b>Claude (claude.ai / desktop):</b> Settings → Connectors → Add custom connector → paste this URL.\n<b>Claude Code:</b>\n<code>claude mcp add --transport http youtube-plugin ${esc(url)}</code>\n<b>Cursor and others:</b> MCP server type "HTTP" (Streamable HTTP), URL - the one above.\n\n⚠️ Never share this URL: it uses your free characters. A "New key" stops the old one at once.`,
    mcp_deleted: 'Key deleted: no AI app can use it any more.',
    mcp_off: 'Voices for AI are not available right now. Please come back later.',
    tts_home: (voice, speed, format, freeLeft, price, max, balance, lang) => `🎙 <b>Generate a voice from text</b>\n\nSend any text to this chat - the bot reads it in the chosen voice and sends it back as a <b>${F(format)} file</b>. Save it, put it in a video or forward it.\n\n<blockquote>${vlLine('Language', lang, 'only voices of this language')}${setup(voice, speed, format)}\n🎁 Free today: <b>${freeLeft === null ? 'unlimited' : `${fmt(freeLeft)} chars`}</b>\n💰 Then: <b>${price ? `${fmt(price)} UZS / 1000 chars` : 'free'}</b>\n📏 Per request: up to <b>${fmt(max)}</b> chars\n👛 Balance: <b>${fmt(balance)} UZS</b></blockquote>\n\n🎭 <b>Emotions:</b> add cues like ${cue('happy')}, ${cue('whispering')}, ${cue('laughing')} to the text - the full list is under «🎭 Emotions».\n\n<i>MP3 - small, opens everywhere. WAV - uncompressed, for video editing. The free allowance renews every day at midnight (Tashkent time).</i>`,
    btn_tts_vlang: (lang) => `🌐 Language: ${lang}`, btn_tts_vlang_pick: (lang, n) => `${lang} · ${fmt(n)} ${n === 1 ? 'voice' : 'voices'}`, tts_vlang_name: vlang('Other'),
    tts_vlang_head: (lang) => `🌐 <b>Voice language</b>\n\nNow: <b>${esc(lang)}</b>. The voice list shows only the voices of the chosen language - pick the language of your text.`,
    tts_vlang_set: (lang) => `✅ Language: ${lang}`,
    btn_tts_voice: (name) => `🗣 Voice: ${name}`, btn_tts_speed: (speed) => `⚡ Speed: ${speed}x`, btn_tts_format: (format) => `🎼 Format: ${F(format)}`,
    btn_tts_app: '📱 Open in Mini App', btn_tts_change: '🗣 Change voice', btn_tts_settings: '⚙️ Settings',
    tts_voices_head: (page, pages, total, lang) => `🗣 <b>Choose a voice</b>${lang ? ` · ${esc(lang)}` : ''}\n\n${fmt(total)} voices in this language${pages > 1 ? ` · page ${page + 1}/${pages}` : ''}. The current one is marked ✓.`,
    tts_speed_head: (speed) => `⚡ <b>Reading speed</b>\n\nNow: <b>${speed}x</b>. 1x is normal, lower is slower, higher is faster.`,
    tts_voice_set: (name) => `✅ Voice: ${name}`, tts_speed_set: (speed) => `✅ Speed: ${speed}x`, tts_format_set: (format) => `✅ Format: ${F(format)}`, tts_voice_gone: 'This voice is no longer available',
    tts_quote: (chars, freeChars, cost, price, balance, voice, speed, format) => `🎙 <b>Ready to generate</b>\n\n<blockquote>${setup(voice, speed, format)}\n📝 Text: <b>${fmt(chars)}</b> chars\n🎁 Free: <b>${fmt(freeChars)}</b> chars\n💰 Paid: <b>${fmt(chars - freeChars)}</b> chars × ${fmt(price)} UZS / 1000\n👛 Balance: ${fmt(balance)} UZS</blockquote>\n\nTotal: <b>${fmt(cost)} UZS</b>. Confirm and it is taken from your balance.`,
    btn_tts_confirm: (cost) => `✅ Generate · ${fmt(cost)} UZS`, btn_tts_cancel: '✖️ Cancel',
    tts_low: (cost, balance) => `👛 <b>Not enough balance</b>\n\nGenerating this text costs <b>${fmt(cost)} UZS</b>, your balance is <b>${fmt(balance)} UZS</b>.\n\nShorten the text, wait for tomorrow's free allowance or top up your balance (promo code or via the admin).`,
    tts_long: (max, chars) => `📏 <b>The text is too long</b>: ${fmt(chars)} chars.\nUp to <b>${fmt(max)}</b> chars are generated at once. Send it in parts or generate the first part now.`,
    btn_tts_cut: (max) => `✂️ Generate the first ${fmt(max)} chars`,
    tts_progress: (voice, speed, format, chars) => `⏳ <b>Generating...</b>\n${setup(voice, speed, format)} · ${fmt(chars)} chars`,
    tts_making: '⏳ Generating...', tts_cancelled: '✖️ Generation cancelled.', tts_expired: 'This request has expired. Send the text again.',
    tts_too_big: (mb) => `📦 The voice is ready, but the file is big (${mb} MB): Telegram does not let bots send files over 50 MB. Download it from the website with the button below (the link works for 30 days).`,
    btn_tts_dl_site: (mb) => `⬇️ Download from the website (${mb} MB)`,
    tts_send_fail: (refunded) => `⚠️ Telegram did not accept the file.${refunded ? ` ${fmt(refunded)} UZS returned to your balance.` : ''} You can also generate it in the Mini App.`,
    btn_tts_again: '🔁 Generate again', btn_tts_other: (name) => `🗣 ${name}`, btn_tts_as: (format) => `🎼 Get as ${F(format)}`,
    tts_job_gone: 'This voice was not found. Send the text again.',
    btn_tts_emo: '🎭 Emotions', btn_tts_emo_app: '📱 Pick in the Mini App', cmd_emotions: 'Emotion cues list',
    tts_emo: (g, i, n) => `🎭 <b>Speak with emotion</b>\n\nAdd an English word in square brackets to the text - the voice reads that spot that way:\n<code>[happy] Hello! [laughing] Ha-ha</code>\n\n${emoHead(g, i, n, EMO_ABOUT.en)}\n\n💡 <b>Tips</b>\n• Put the cue before the sentence\n• After ${cue('laughing')} write the laugh too: "Ha-ha"\n• 2-3 cues per sentence at most, one main emotion\n• Free English works too: ${cue('whispering nervously')}\n• Cues are not counted as characters - free\n\n<i>Tap a cue to copy it. Works best in short sentences.</i>`,
  },
  ru: {
    tts_voices_listen: '▶️ - прослушать образец голоса (послушайте перед выбором)',
    tts_sample_caption: (name) => `🎧 <b>${esc(name)}</b> - образец голоса\n<i>Понравился? Нажмите кнопку ниже.</i>`, tts_sample_performer: 'Образец голоса',
    btn_tts_pick: (name) => `✅ Выбрать «${name}»`, tts_no_sample: 'У этого голоса нет образца', tts_sample_loading: '🎧 Отправляю образец...',
    tts_sample_fail: '⚠️ Не удалось отправить образец. Выберите голос и попробуйте на коротком тексте.',
    e_tts_cues: (max) => `Слишком много эмоциональных тегов: не больше ${fmt(max)} в одном тексте`,
    tts_caption: (voice, chars, cost, seconds, format, n = 0) => `🎙 <b>${esc(voice)}</b> · ${F(format)} · ${fmt(chars)} симв.${cues(n)}${seconds ? ` · ${dur(seconds)}` : ''}${cost ? ` · ${fmt(cost)} сум` : ' · бесплатно'}`,
    e_tts_off: 'Генерация голоса сейчас отключена', e_tts_empty: 'Введите текст', e_tts_long: (max) => `Текст слишком длинный: не больше ${fmt(max)} символов`,
    e_tts_running: 'Предыдущий голос ещё генерируется', e_tts_busy: 'Очередь заполнена, попробуйте чуть позже', e_tts_low: (cost, bal) => `Недостаточно средств: нужно ${fmt(cost)} сум, на балансе ${fmt(bal)} сум`,
    e_tts_voice: 'Голос не найден', e_tts_price: (cost) => `Цена изменилась: теперь ${fmt(cost)} сум (бесплатные символы на сегодня закончились). Повторите, чтобы подтвердить новую цену.`,
    e_tts_failed: (refunded) => `Не удалось сгенерировать голос.${refunded ? ` ${fmt(refunded)} сум возвращено на баланс.` : ''} Попробуйте чуть позже.`,
    btn_tts: '🎙 Сгенерировать голос', cmd_voice: 'Генерация голоса из текста',
    cmd_mcp: 'Голоса для ИИ (MCP)', btn_tts_mcp: '🤖 В ИИ-приложениях (MCP) · бесплатно',
    mcp_home: (has, uses) => `🤖 <b>Голоса для ИИ · youtube-plugin MCP</b>\n\nClaude, Cursor и другие ИИ-приложения могут озвучивать текст голосами этого бота: попросите ИИ «озвучь этот текст русским голосом», получите ссылку на файл, а сам файл придёт и в этот чат.\n\nБесплатно: расходуются ваши бесплатные символы на день, деньги не списываются никогда.\n\n${has ? `🔑 Ключ активен · использован ${fmt(uses)} раз` : '🔑 Ключа пока нет - нажмите «Получить ключ».'}`,
    btn_mcp_new: '🔑 Получить ключ', btn_mcp_rotate: '🔄 Новый ключ', btn_mcp_del: '🗑 Удалить ключ',
    mcp_key: (url) => `🔑 <b>Ваш личный ключ готов</b>\n\nАдрес подключения (ключ внутри него):\n<code>${esc(url)}</code>\n\n<b>Claude (claude.ai / desktop):</b> Settings → Connectors → Add custom connector → вставьте этот адрес.\n<b>Claude Code:</b>\n<code>claude mcp add --transport http youtube-plugin ${esc(url)}</code>\n<b>Cursor и другие:</b> тип MCP-сервера «HTTP» (Streamable HTTP), URL - адрес выше.\n\n⚠️ Никому не передавайте адрес: по нему расходуются ваши бесплатные символы. «Новый ключ» сразу отключает старый.`,
    mcp_deleted: 'Ключ удалён: ни одно ИИ-приложение больше не сможет им пользоваться.',
    mcp_off: 'Голоса для ИИ сейчас недоступны. Загляните позже.',
    tts_home: (voice, speed, format, freeLeft, price, max, balance, lang) => `🎙 <b>Генерация голоса из текста</b>\n\nОтправьте в этот чат любой текст - бот прочитает его выбранным голосом и пришлёт <b>файл ${F(format)}</b>. Его можно сохранить, вставить в видео или переслать.\n\n<blockquote>${vlLine('Язык', lang, 'только голоса этого языка')}${setup(voice, speed, format)}\n🎁 Бесплатно сегодня: <b>${freeLeft === null ? 'без лимита' : `${fmt(freeLeft)} симв.`}</b>\n💰 Дальше: <b>${price ? `${fmt(price)} сум / 1000 симв.` : 'бесплатно'}</b>\n📏 За раз: до <b>${fmt(max)}</b> симв.\n👛 Баланс: <b>${fmt(balance)} сум</b></blockquote>\n\n🎭 <b>Эмоции:</b> добавьте в текст теги вроде ${cue('happy')}, ${cue('whispering')}, ${cue('laughing')} - весь список под кнопкой «🎭 Эмоции».\n\n<i>MP3 - небольшой файл, открывается везде. WAV - без сжатия, для монтажа. Бесплатный лимит обновляется каждый день в полночь (по Ташкенту).</i>`,
    btn_tts_vlang: (lang) => `🌐 Язык: ${lang}`, btn_tts_vlang_pick: (lang, n) => `${lang} · голосов: ${fmt(n)}`, tts_vlang_name: vlang('Другие'),
    tts_vlang_head: (lang) => `🌐 <b>Язык голоса</b>\n\nСейчас: <b>${esc(lang)}</b>. В списке голосов показываются только голоса выбранного языка - выберите язык вашего текста.`,
    tts_vlang_set: (lang) => `✅ Язык: ${lang}`,
    btn_tts_voice: (name) => `🗣 Голос: ${name}`, btn_tts_speed: (speed) => `⚡ Скорость: ${speed}x`, btn_tts_format: (format) => `🎼 Формат: ${F(format)}`,
    btn_tts_app: '📱 Открыть в Mini App', btn_tts_change: '🗣 Сменить голос', btn_tts_settings: '⚙️ Настройки',
    tts_voices_head: (page, pages, total, lang) => `🗣 <b>Выберите голос</b>${lang ? ` · ${esc(lang)}` : ''}\n\nГолосов на этом языке: ${fmt(total)}${pages > 1 ? ` · стр. ${page + 1}/${pages}` : ''}. Текущий отмечен ✓.`,
    tts_speed_head: (speed) => `⚡ <b>Скорость чтения</b>\n\nСейчас: <b>${speed}x</b>. 1x - обычная, меньше - медленнее, больше - быстрее.`,
    tts_voice_set: (name) => `✅ Голос: ${name}`, tts_speed_set: (speed) => `✅ Скорость: ${speed}x`, tts_format_set: (format) => `✅ Формат: ${F(format)}`, tts_voice_gone: 'Этот голос больше недоступен',
    tts_quote: (chars, freeChars, cost, price, balance, voice, speed, format) => `🎙 <b>Готово к генерации</b>\n\n<blockquote>${setup(voice, speed, format)}\n📝 Текст: <b>${fmt(chars)}</b> симв.\n🎁 Бесплатно: <b>${fmt(freeChars)}</b> симв.\n💰 Платно: <b>${fmt(chars - freeChars)}</b> симв. × ${fmt(price)} сум / 1000\n👛 Баланс: ${fmt(balance)} сум</blockquote>\n\nИтого: <b>${fmt(cost)} сум</b>. После подтверждения сумма спишется с баланса.`,
    btn_tts_confirm: (cost) => `✅ Сгенерировать · ${fmt(cost)} сум`, btn_tts_cancel: '✖️ Отмена',
    tts_low: (cost, balance) => `👛 <b>Недостаточно средств</b>\n\nГенерация этого текста стоит <b>${fmt(cost)} сум</b>, на балансе <b>${fmt(balance)} сум</b>.\n\nСократите текст, дождитесь завтрашнего бесплатного лимита или пополните баланс (промокод или через администратора).`,
    tts_long: (max, chars) => `📏 <b>Текст слишком длинный</b>: ${fmt(chars)} симв.\nЗа раз генерируется не больше <b>${fmt(max)}</b> симв. Отправьте его частями или сгенерируйте первую часть сейчас.`,
    btn_tts_cut: (max) => `✂️ Сгенерировать первые ${fmt(max)} симв.`,
    tts_progress: (voice, speed, format, chars) => `⏳ <b>Генерация...</b>\n${setup(voice, speed, format)} · ${fmt(chars)} симв.`,
    tts_making: '⏳ Генерация...', tts_cancelled: '✖️ Генерация отменена.', tts_expired: 'Запрос устарел. Отправьте текст ещё раз.',
    tts_too_big: (mb) => `📦 Голос готов, но файл большой (${mb} МБ): Telegram не разрешает ботам отправлять файлы больше 50 МБ. Скачайте его с сайта кнопкой ниже (ссылка работает 30 дней).`,
    btn_tts_dl_site: (mb) => `⬇️ Скачать с сайта (${mb} МБ)`,
    tts_send_fail: (refunded) => `⚠️ Telegram не принял файл.${refunded ? ` ${fmt(refunded)} сум возвращено на баланс.` : ''} Голос можно сгенерировать и в Mini App.`,
    btn_tts_again: '🔁 Сгенерировать ещё раз', btn_tts_other: (name) => `🗣 ${name}`, btn_tts_as: (format) => `🎼 Получить в ${F(format)}`,
    tts_job_gone: 'Этот голос не найден. Отправьте текст ещё раз.',
    btn_tts_emo: '🎭 Эмоции', btn_tts_emo_app: '📱 Выбрать в Mini App', cmd_emotions: 'Список тегов эмоций',
    tts_emo: (g, i, n) => `🎭 <b>Озвучка с эмоциями</b>\n\nДобавьте в текст английское слово в квадратных скобках - голос прочитает это место именно так:\n<code>[happy] Привет! [laughing] Ха-ха</code>\n\n${emoHead(g, i, n, EMO_ABOUT.ru)}\n\n💡 <b>Советы</b>\n• Ставьте тег перед фразой\n• После ${cue('laughing')} напишите и сам смех: "Ха-ха"\n• Не больше 2-3 тегов на фразу, одна главная эмоция\n• Работает и свободный английский: ${cue('whispering nervously')}\n• Теги не считаются символами - бесплатно\n\n<i>Нажмите на тег, чтобы скопировать. Лучше всего работает в коротких фразах.</i>`,
  },
};
