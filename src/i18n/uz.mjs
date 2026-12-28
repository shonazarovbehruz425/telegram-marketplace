// O'zbekcha (default language and the fallback for missing keys). Functions get raw values and escape them where needed.
import { esc, fmt } from '../util.mjs';

export default {
  code: 'uz', name: "O'zbekcha", flag: '🇺🇿', ttl: '2 soat',
  back: '⬅️ Orqaga', cancel: 'Bekor qilish', cancelled: 'Bekor qilindi.',
  format: { long: 'Long video', shorts: 'Shorts', adaptive: 'Moslashuvchan' },

  // ---- product card ----
  whats_inside: 'Nimalar bor:',
  owned_tail: '✔️ <b>Siz sotib olgansiz</b>',
  price_tail: (uzs, stars) => `💰 <b>${fmt(uzs)} so'm</b>${stars ? `  ·  yoki <b>⭐ ${fmt(stars)}</b> Stars` : ''}`,
  uzs_short: "so'm",
  btn_dl_again: '⬇️ Faylni qayta yuborish',
  btn_buy_stars: (n) => `⭐ Stars bilan sotib olish (${fmt(n)})`,
  btn_buy_wallet: (price, bal) => `⭐ Stars hisobidan (${fmt(price)} / ${fmt(bal)})`,
  btn_buy_balance: (uzs) => `💰 Balans bilan (${fmt(uzs)} so'm)`,
  btn_buy_card: (uzs) => `💳 Karta orqali (${fmt(uzs)} so'm)`,
  btn_open_app: '🛒 Mini appda ochish',
  product_gone: 'Bu mahsulot hozir mavjud emas.',
  product_gone_short: 'Mahsulot mavjud emas',

  // ---- catalog / purchases ----
  catalog_empty: "📦 Katalog hozircha bo'sh. Tez orada yangi plaginlar qo'shiladi.",
  cat_unavail: (name) => `⛔ ${name} - sotuvda yo'q`,
  cat_head: (total, live) => `📦 <b>Plaginlar katalogi</b> · ${total} ta\n<i>🟢 sotuvda: ${live}${live < total ? ` · 🔴 sotuvda yo'q: ${total - live}` : ''}. Birini tanlang - namuna video va narx chiqadi.</i>`,
  not_for_sale: "Bu plagin hozir sotuvda yo'q. Keyinroq qaytib ko'ring.",
  btn_catalog: '📦 Katalog',
  btn_open_catalog: '📦 Katalogni ochish',
  purchases_none: "🧾 <b>Xaridlaringiz</b>\n<i>Sizda hali xaridlar yo'q.</i>",
  purchases_head: (n) => `🧾 <b>Xaridlaringiz</b> · ${n} ta\n<i>Faylni qayta olish uchun tanlang:</i>`,

  // ---- home / about ----
  btn_shop: "🛒 Do'konni ochish", btn_profile: '👤 Profil', btn_my: '🧾 Xaridlarim', btn_about: '❓ Plagin nima?',
  home: (name, stars) => `👋 Salom, <b>${esc(name)}</b>!\n\n🎬 <b>AI video plaginlar do'koni</b>\n<blockquote>Claude, Codex va Antigravity uchun <b>tayyor plaginlar</b> - doimiy yangilanib boradi.\nHar birining <i>namuna videosi</i> bor - ko'ring, keyin sotib oling.</blockquote>\n\n⭐ <i>Telegram Stars yoki karta bilan to'lang - fayl darhol keladi.</i>\n👥 <i>Do'st taklif qiling: kanallarga a'zo bo'lsa, har biri uchun ${stars} ⭐ olasiz.</i>`,
  about: `❓ <b>Plagin nima?</b>\n\n<blockquote><b>Plagin</b> - AI agentingizga (Claude, Codex, Antigravity va boshqalar) qo'shiladigan tayyor <i>qo'shimcha</i>. U agentga yangi qobiliyat beradi: masalan, <b>bitta buyruq bilan to'liq video yasash</b>.</blockquote>\n\n<b>Misol:</b>\n<blockquote>"Stickman Studio" o'rnatilgach agentga <i>"futbol haqida video yasa"</i> desangiz - u stsenariy yozadi, animatsiyani chizadi, ovoz qo'shadi va tayyor video beradi.</blockquote>\n\n<b>Qanday ishlaydi:</b>\n1️⃣ Plaginni tanlang va <b>namuna videosini</b> ko'ring\n2️⃣ Stars, karta yoki balans bilan to'lang\n3️⃣ Fayl (ZIP) shu chatga keladi\n4️⃣ ZIPni <b>arxivdan chiqaring</b> (o'ng tugma - Extract), chiqqan papkadagi <code>INSTALL.md</code> ni AI agentingizga ko'rsating - u o'zi o'rnatadi\n5️⃣ Agentga video g'oyangizni ayting - plagin ishga tushadi\n\n<b>Nimalar kerak:</b>\n• AI agent (Claude Code / Claude Desktop, Codex yoki Antigravity)\n• Kompyuter (Windows yoki Mac)\n• Ba'zi plaginlar ovoz uchun alohida kalit so'raydi - ko'rsatma ZIP ichida\n\n<i>Plagin bir marta sotib olinadi. Faylni istalgan payt "Xaridlarim" bo'limidan qayta yuklab olasiz.</i>`,

  // ---- profile ----
  profile_missing: 'Profil topilmadi. /start',
  profile: (p) => `👤 <b>Profil</b>\n\n`
    + `<blockquote><b>${esc(p.name)}</b>\n`
    + `${p.username ? '@' + esc(p.username) : "<i>username yo'q</i>"}\n`
    + `ID: <code>${p.id}</code>\n`
    + `📱 ${p.phone ? `<code>${esc(p.phone)}</code>${p.verified ? ' ✅' : ''}` : '<i>telefon ulanmagan</i>'}</blockquote>\n\n`
    + `💰 <b>Balans: ${fmt(p.balUzs)} so'm</b>\n⭐ <b>Stars hisob: ${fmt(p.balStars)}</b>\n\n`
    + `🛍 <b>Xaridlar</b> (${p.purchases})\n<blockquote>${p.plugins.length ? p.plugins.map((n) => `• ${esc(n)}`).join('\n') : "<i>hali yo'q</i>"}</blockquote>\n\n`
    + `👥 <b>Referal</b>: ${p.refs} do'st · ✅ ${p.refRewarded}${p.refPending ? ` · ⏳ ${p.refPending}` : ''}\n`
    + `⭐ Ishlangan: <b>${fmt(p.refStars)} ⭐</b>${p.refEarned > 0 ? ` (+ ${fmt(p.refEarned)} so'm - eski bonus)` : ''}\n`
    + `<blockquote><code>${p.link}</code></blockquote>\n`
    + `<i>Har bir do'st uchun <b>${fmt(p.perFriend)} ⭐</b>: u shu havola orqali botni ochib, kanallarga a'zo bo'lganda hisobingizga tushadi.</i>`,
  btn_topup: "⭐ Stars bilan hisobni to'ldirish", btn_promo: '🎁 Promokod',
  btn_phone: (has) => (has ? '📱 Raqamni yangilash' : '📱 Raqamni ulashish'),
  btn_invite: "🔗 Do'stlarga yuborish", share_text: "AI video plaginlar do'koni 🎬 - namuna videolarni ko'ring:",
  btn_refs: '👥 Referallar / tarix', btn_lang: '🌐 Til / Language',

  // ---- referrals ----
  refs: (p, list, hist) => {
    const types = { topup: "To'ldirish", referral: 'Referal', purchase: 'Xarid', refund: 'Qaytarish', admin: 'Admin', promo: 'Promokod' };
    const mark = (r) => (r.status === 'rewarded' ? `✅ +${fmt(r.bonus_stars)} ⭐` : r.status === 'pending' ? '⏳ kutilmoqda' : r.total_bonus > 0 ? `<b>${fmt(r.total_bonus)}</b> so'm` : '');
    const names = list.length ? list.map((r) => `• ${esc(r.first_name || 'Foydalanuvchi')}${r.username ? ' @' + esc(r.username) : ''}${mark(r) ? ' - ' + mark(r) : ''}`).join('\n') : "<i>Hali hech kim yo'q</i>";
    const h = hist.length ? hist.map((t) => `${t.delta > 0 ? '➕' : '➖'} ${fmt(Math.abs(t.delta))} ${t.currency === 'XTR' ? '⭐' : "so'm"} - ${types[t.type] || t.type}`).join('\n') : "<i>Harakatlar yo'q</i>";
    return `👥 <b>Referallar</b>: ${p.refs} ta (✅ ${p.refRewarded}${p.refPending ? ` · ⏳ ${p.refPending}` : ''})\n⭐ Ishlangan: <b>${fmt(p.refStars)} ⭐</b>${p.refEarned > 0 ? ` · eski bonus: ${fmt(p.refEarned)} so'm` : ''}\n<i>Har bir do'st uchun ${fmt(p.perFriend)} ⭐ (kanallarga a'zo bo'lganda)</i>\n<blockquote>${names}</blockquote>\n\n🧮 <b>Balans tarixi</b>\n<blockquote>${h}</blockquote>\n\n💰 <b>Balans: ${fmt(p.balUzs)} so'm</b>\n⭐ <b>Stars hisob: ${fmt(p.balStars)}</b>`;
  },
  ref_joined: (name, stars) => `🎉 Yangi do'st qo'shildi: <b>${esc(name)}</b>. U kanallarga a'zo bo'lgach, hisobingizga <b>+${fmt(stars)} ⭐</b> tushadi.`,
  ref_join: (inviter, stars) => `🎁 <b>Do'stingizga ${fmt(stars)} ⭐ sovg'a qiling!</b>\n\n${inviter ? `Sizni <b>${esc(inviter)}</b> taklif qildi. ` : ''}Quyidagi kanallarga a'zo bo'ling (havolalarni oching) va <b>«✅ Tekshirish»</b> tugmasini bosing - taklif qilgan do'stingiz <b>${fmt(stars)} ⭐</b> oladi.`,
  ref_join_done: (inviter) => `✅ <b>Rahmat!</b> ${inviter ? `<b>${esc(inviter)}</b> sovg'asini oldi.` : "Do'stingiz sovg'asini oldi."} Xush kelibsiz! 🎉`,
  btn_ref_check: '✅ Tekshirish',
  ref_missing: (titles) => `Hali bajarilmadi: ${titles}. Havolani oching, a'zo bo'ling va yana «Tekshirish» ni bosing.`,
  dm_header: '✉️ <b>Admin xabari</b>',
  ref_capped: "Taklif qilgan do'stingizning kunlik limiti to'ldi. Biroz keyinroq «Tekshirish» ni qayta bosing.",
  ref_retry: "Telegram hozir javob bermadi, a'zolikni tekshira olmadik. Bir daqiqadan keyin «Tekshirish» ni qayta bosing.",
  plugin_word: 'plagin',

  // ---- promo ----
  promo_err: {
    notfound: 'Bunday promokod topilmadi. Kodni tekshirib qayta kiriting.', inactive: "Bu promokod o'chirilgan.", notstarted: 'Bu promokod hali boshlanmagan.',
    expired: 'Bu promokodning muddati tugagan.', exhausted: 'Bu promokodning foydalanish limiti tugagan.', used: 'Siz bu promokodni allaqachon ishlatgansiz.',
    audience: 'Bu promokod siz uchun emas.', blocked: 'Akkaunt bloklangan.', limited: "Juda ko'p noto'g'ri urinish. 10 daqiqadan keyin qayta urinib ko'ring.",
  },
  promo_prompt: '🎁 <b>Promokod</b>\n\nPromokodni shu chatga yozib yuboring.\n<i>Yoki: <code>/promo KOD</code></i>',
  promo_hint: '🎁 Promokodni yozib yuboring yoki: <code>/promo KOD</code>',
  promo_ok: (reward, balUzs, balStars) => `🎁 <b>Promokod qabul qilindi!</b>\n<blockquote>+ ${reward}</blockquote>\n${[balUzs !== null ? `💰 Balans: <b>${fmt(balUzs)} so'm</b>` : '', balStars !== null ? `⭐ Stars hisob: <b>${fmt(balStars)} ⭐</b>` : ''].filter(Boolean).join('\n')}`,
  reward: (stars, uzs) => [stars > 0 ? `${fmt(stars)} ⭐` : '', uzs > 0 ? `${fmt(uzs)} so'm` : ''].filter(Boolean).join(' + '),
  promo_cancel_btn: '⬅️ Bekor qilish',

  // ---- top-up ----
  topup: (bal, min, max) => `⭐ <b>Stars hisobini to'ldirish</b>\n\n<blockquote>Hozirgi Stars hisob: <b>${fmt(bal)} ⭐</b></blockquote>\n\n`
    + `Miqdorni tanlang yoki o'zingiz yozing: <code>/topup 300</code> (${min} - ${fmt(max)} ⭐).\n`
    + `<i>To'lov Telegram Stars orqali, Stars darhol hisobingizga tushadi. Keyin plaginlarni shu hisobdan bir bosishda sotib olasiz.</i>`,
  topup_bad: (min, max) => `Miqdor ${min} dan ${fmt(max)} gacha butun son bo'lsin. Masalan: <code>/topup 300</code>`,
  invoice_fail: "❌ Hisob-faktura yaratib bo'lmadi. Keyinroq urinib ko'ring.",
  topup_done: (stars, bal) => `✅ <b>+${fmt(stars)} ⭐</b> hisobingizga tushdi.\nHozirgi Stars hisob: <b>${fmt(bal)} ⭐</b>\n<i>Endi plaginni "⭐ Stars hisobidan" tugmasi bilan sotib oling.</i>`,
  topup_lost: (stars) => `⚠️ To'lovingiz qabul qilindi (${fmt(stars)} ⭐), lekin hisobga tushirishda xatolik bo'ldi. Admin tez orada qo'lda qo'shadi - xavotir olmang.`,
  topup_invoice_title: "Stars hisobini to'ldirish",
  topup_invoice_desc: (n) => `Hisobingizga ${n} ⭐ qo'shiladi. Keyin plaginlarni shu hisobdan bir bosishda sotib olasiz.`,
  pay_btn: (n) => `⭐ ${n} Stars to'lash`,
  admin_credit_uzs: (sum, bal) => `💰 Balansingizga <b>+${fmt(sum)} so'm</b> qo'shildi. Hozir: <b>${fmt(bal)} so'm</b>`,
  admin_credit_stars: (n, bal) => `⭐ Stars hisobingizga <b>+${fmt(n)}</b> qo'shildi. Hozir: <b>${fmt(bal)} ⭐</b>`,
  stars_refunded_wallet: (n, bal) => `⭐ <b>${fmt(n)}</b> Stars hisobingizga qaytarildi. Hozir: <b>${fmt(bal)} ⭐</b>`,
  stars_refunded_tg: (n, bal) => `↩️ <b>${fmt(n)} ⭐</b> Telegram orqali qaytarildi.\nStars hisob: <b>${fmt(bal)} ⭐</b>`,
  topup_fixed: (n, bal) => `✅ <b>+${fmt(n)} ⭐</b> hisobingizga tushdi. Hozir: <b>${fmt(bal)} ⭐</b>`,

  // ---- phone ----
  btn_share_phone: '📱 Raqamni ulashish',
  ask_phone: "📱 <b>Telefon raqamingizni ulashing</b>\n<blockquote>Buyurtma va yordam uchun kerak. Faqat do'kon admini ko'radi.</blockquote>\n<i>Ixtiyoriy - pastdagi tugmani bosing.</i>",
  phone_only_own: "Faqat o'z raqamingizni ulashing.", phone_saved: '✅ Raqamingiz saqlandi.',
  phone_taken: "⚠️ Bu raqam boshqa akkauntga ulangan. Admin bilan bog'laning.", phone_bad: "⚠️ Raqam noto'g'ri formatda.",

  // ---- misc messages ----
  help: "Katalog: /catalog\nProfil, balans, referal: /profile\nXaridlarim: /my\nTil: /lang\nMuammo bo'lsa shu chatga yozing - admin javob beradi.",
  unknown_cmd: "Noma'lum buyruq. /catalog", plain_text: 'Katalog uchun /catalog ni bosing.',
  need_card_first: 'Avval mahsulotni tanlang va "💳 Karta orqali" tugmasini bosing. /catalog',
  receipt_old_cancelled: (name, id, ttl) => `⏰ <b>${esc(name)}</b> buyurtmasi (<code>${id}</code>) ${ttl} ichida to'lanmagani uchun bekor qilingan.\n<i>To'lov qilgan bo'lsangiz, admin bilan bog'lanib shu ID ni ayting. Yangi buyurtma uchun /catalog.</i>`,
  order_word: 'Buyurtma',
  receipt_ok: (id) => `🕓 <b>Chek qabul qilindi</b>\n🆔 To'lov ID: <code>${id}</code>\n<i>Admin tekshirib tasdiqlaydi - odatda bir necha daqiqa.</i>`,
  receipt_rejected: (id) => `❌ Buyurtma #${id} cheki tasdiqlanmadi. Iltimos to'g'ri chekni qayta yuboring yoki admin bilan bog'laning.`,

  // ---- callback answers ----
  a_wallet_low: 'Stars hisobingiz yetarli emas', a_balance_low: 'Balansingiz yetarli emas', a_owned: 'Siz allaqachon sotib olgansiz',
  a_owned_sending: 'Siz allaqachon sotib olgansiz - fayl yuborilmoqda', a_paid_wallet: "Stars hisobidan to'landi ✅", a_paid_balance: "Balansdan to'landi ✅",
  a_method_off: "Bu to'lov usuli hozircha o'chirilgan.", a_card_off: "Karta orqali to'lov hozircha yoqilmagan. Stars dan foydalaning.", a_not_found: 'Topilmadi', a_loading: 'Yuklanmoqda...', a_sending: 'Yuborilmoqda...',

  // ---- pre-checkout errors ----
  pre_topup: "Miqdor noto'g'ri. Qaytadan urinib ko'ring.",
  pre_cancelled: (id, ttl) => `Buyurtma (${id}) ${ttl} ichida to'lanmagani uchun bekor qilingan. Iltimos, qaytadan buyurtma bering.`,
  pre_owned: "Siz bu plaginni allaqachon sotib olgansiz.", pre_changed: "Narx yoki buyurtma o'zgargan. Iltimos qaytadan urinib ko'ring.",

  // ---- payment (invoice / card / delivery) ----
  invoice_desc: (tagline, id, ttl) => `${tagline}\n🆔 To'lov ID: ${id}\n⏳ ${ttl} ichida to'lang, aks holda bekor qilinadi.`,
  card_instr: (name, version, amount, id, cardText, ttl) => `💳 <b>Karta orqali to'lov</b>\n\n📦 <b>${esc(name)}</b> · <i>v${version}</i>\n💰 Summa: <b>${fmt(amount)} so'm</b>\n🆔 To'lov ID: <code>${id}</code>\n\n<blockquote>${esc(cardText)}</blockquote>\n\n<b>Qanday to'lanadi:</b>\n1️⃣ Kartaga <b>${fmt(amount)} so'm</b> o'tkazing (izohga <code>${id}</code> yozing)\n2️⃣ <b>Chek rasmini</b> shu chatga yuboring\n3️⃣ Admin tasdiqlaydi - fayl avtomatik keladi\n\n⏳ <b>${ttl}</b> ichida to'lanmasa, buyurtma <b>avtomatik bekor qilinadi</b>.`,
  expired: (id, name, method, ttl) => `⏰ <b>Buyurtma bekor qilindi</b>\n\n🆔 To'lov ID: <code>${id}</code>\n📦 <b>${esc(name)}</b>\n<blockquote>${method === 'card' ? `Chek ${ttl} ichida yuborilmadi` : `${ttl} ichida to'lov qilinmadi`}, shuning uchun buyurtma avtomatik bekor qilindi.</blockquote>\n<i>Xohlasangiz, qaytadan buyurtma bering. Agar to'lov qilgan bo'lsangiz, admin bilan bog'lanib shu ID ni ayting.</i>`,
  btn_reorder: '🔄 Qayta buyurtma berish',
  deliver: (name, version, mb, id, sha) => `✅ <b>To'lov qabul qilindi - rahmat!</b>\n\n📦 <b>${esc(name)}</b> · <i>v${version}</i> · ${mb} MB\n🆔 To'lov ID: <code>${id}</code>\n🔐 SHA-256: <code>${sha}…</code>\n\n<b>O'rnatish:</b>\n<blockquote>1. ZIP faylni kompyuteringizga yuklab oling\n2. Uni <b>arxivdan chiqaring</b> (o'ng tugma - Extract / Barchasini chiqarish)\n3. Chiqqan papkadagi <code>INSTALL.md</code> (yoki <code>README.md</code>) ni AI agentingizga ko'rsating - u o'zi o'rnatadi</blockquote>`,
  deliver_link_note: '⬇️ <i>Havola 7 kun amal qiladi (10 martagacha).</i>',
  deliver_pending: '⏳ Yuklab olish havolasi tayyorlanmoqda, admin yuboradi.',
  btn_download: '⬇️ Yuklab olish', btn_my_back: '⬅️ Xaridlarim',

  // ---- language ----
  lang_pick: '🌐 <b>Tilni tanlang</b>\n<b>Choose your language</b>\n<b>Выберите язык</b>',
  lang_changed: (name) => `✅ Til: <b>${name}</b>`,
  lang_current: (name) => `🌐 Hozirgi til: <b>${name}</b>\nO'zgartirish uchun tanlang:`,

  // ---- bot profile (menu, descriptions) ----
  cmd: { start: 'Boshlash', catalog: 'Plaginlar katalogi', about: 'Plagin nima?', profile: 'Profil, balans, referal', my: 'Xaridlarim', lang: 'Til / Language', help: 'Yordam' },
  menu_btn: "🛒 Do'kon",
  bot_desc: "AI video plaginlar do'koni: har bir plagin uchun namuna video. So'mda (Click, karta) yoki Stars bilan to'lang - fayl darhol yuboriladi.",
  bot_short: "AI video plaginlar do'koni 🎬",

  // ---- Mini App API errors ----
  gate_bot: "📢 <b>Botdan foydalanish uchun kanalimizga a'zo bo'ling</b>\n\nQuyidagi kanalga a'zo bo'ling, so'ng <b>«✅ Tekshirish»</b> tugmasini bosing.", gate_bot_ok: "✅ Rahmat! Endi botdan foydalanishingiz mumkin.",
  // website sign-in through the bot (src/weblogin.mjs)
  wl_ask: (code, ua) => `🔐 <b>Saytga kirish</b>\n\nBrauzerdan sizning hisobingizga kirish so'raldi.\n🖥 ${esc(ua)}\n🔢 Kod: <b>${esc(code)}</b>\n\nSaytda ham aynan shu kod ko'rinayotgan bo'lsa, «✅ Kirish» ni bosing. Siz so'ramagan bo'lsangiz, «❌ Bekor qilish» ni bosing.`,
  btn_wl_ok: '✅ Kirish', btn_wl_no: '❌ Bekor qilish', btn_wl_out: '🚪 Hamma qurilmalardan chiqish',
  wl_ok: (ua) => `✅ <b>Saytga kirdingiz</b> · ${esc(ua)}\n\nBrauzerga qayting: sahifa o'zi ochiladi. Bu siz bo'lmasangiz, pastdagi tugma bilan hamma qurilmalardan chiqing.`,
  wl_no: "❌ Kirish bekor qilindi. Saytga hech kim kirmadi.", wl_old: "Bu so'rov eskirgan yoki ishlatilgan. Saytda qayta «Telegram orqali kirish» ni bosing.",
  wl_out: (n) => `🚪 ${n} ta qurilmadan chiqildi.`,
  e_gate: "Avval kanalga a'zo bo'ling", e_gate_left: (t) => `Hali a'zo emassiz: ${t}. Kanalga a'zo bo'ling va «Tekshirish» ni bosing.`,
  e_open_tg: 'Telegram ichida oching (initData tasdiqlanmadi)', e_many: "Juda ko'p so'rov", e_blocked: 'Akkaunt bloklangan',
  e_no_product: 'Mahsulot mavjud emas', e_owned: 'Siz allaqachon sotib olgansiz', e_invoice: "Hisob-faktura yaratib bo'lmadi",
  e_method_off: "Bu to'lov usuli hozircha o'chirilgan", e_card_off: "Karta orqali to'lov hozircha yoqilmagan", e_start_bot: 'Avval botga /start yuboring', e_wallet_low: 'Stars hisob yetarli emas', e_balance_low: 'Balans yetarli emas',
  e_amount: (min, max) => `Miqdor ${min} dan ${max} gacha bo'lsin`, e_order_nf: 'Buyurtma topilmadi', e_url_unset: 'Server manzili sozlanmagan', e_lang: "Til noto'g'ri",
};
