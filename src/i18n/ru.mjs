// Русский
import { esc, fmt } from '../util.mjs';

export default {
  code: 'ru', name: 'Русский', flag: '🇷🇺', ttl: '2 часа',
  back: '⬅️ Назад', cancel: 'Отмена', cancelled: 'Отменено.',
  format: { long: 'Длинное видео', shorts: 'Shorts', adaptive: 'Адаптивный' },

  whats_inside: 'Что внутри:',
  owned_tail: '✔️ <b>Вы уже купили</b>',
  price_tail: (uzs, stars) => `💰 <b>${fmt(uzs)} сум</b>${stars ? `  ·  или <b>⭐ ${fmt(stars)}</b> Stars` : ''}`,
  uzs_short: 'сум',
  btn_dl_again: '⬇️ Отправить файл ещё раз',
  btn_buy_stars: (n) => `⭐ Купить за Stars (${fmt(n)})`,
  btn_buy_wallet: (price, bal) => `⭐ Со счёта Stars (${fmt(price)} / ${fmt(bal)})`,
  btn_buy_balance: (uzs) => `💰 С баланса (${fmt(uzs)} сум)`,
  btn_buy_card: (uzs) => `💳 Картой (${fmt(uzs)} сум)`,
  btn_open_app: '🛒 Открыть в Mini App',
  product_gone: 'Этот товар сейчас недоступен.',
  product_gone_short: 'Товар недоступен',

  catalog_empty: '📦 Каталог пока пуст. Скоро появятся новые плагины.',
  cat_unavail: (name) => `⛔ ${name} - нет в продаже`,
  cat_head: (total, live) => `📦 <b>Каталог плагинов</b> · ${total}\n<i>🟢 в продаже: ${live}${live < total ? ` · 🔴 нет в продаже: ${total - live}` : ''}. Выберите плагин - появятся демо-видео и цена.</i>`,
  not_for_sale: 'Этого плагина сейчас нет в продаже. Загляните позже.',
  btn_catalog: '📦 Каталог',
  btn_open_catalog: '📦 Открыть каталог',
  purchases_none: '🧾 <b>Ваши покупки</b>\n<i>У вас пока нет покупок.</i>',
  purchases_head: (n) => `🧾 <b>Ваши покупки</b> · ${n}\n<i>Выберите, чтобы получить файл снова:</i>`,

  btn_shop: '🛒 Открыть магазин', btn_profile: '👤 Профиль', btn_my: '🧾 Мои покупки', btn_about: '❓ Что такое плагин?',
  home: (name, stars) => `👋 Привет, <b>${esc(name)}</b>!\n\n🎬 <b>Магазин плагинов для AI-видео</b>\n<blockquote>Готовые <b>плагины</b> для Claude, Codex и Antigravity - постоянно обновляются.\nУ каждого есть <i>демо-видео</i> - посмотрите, потом покупайте.</blockquote>\n\n⭐ <i>Платите Telegram Stars или картой - файл придёт сразу.</i>\n👥 <i>Пригласите друга: когда он подпишется на каналы, вы получите ${stars} ⭐ за каждого.</i>`,
  about: `❓ <b>Что такое плагин?</b>\n\n<blockquote><b>Плагин</b> - это готовое <i>дополнение</i> для вашего AI-агента (Claude, Codex, Antigravity и других). Оно даёт агенту новую способность, например <b>сделать целое видео одной командой</b>.</blockquote>\n\n<b>Пример:</b>\n<blockquote>После установки «Stickman Studio» скажите агенту <i>«сделай видео про футбол»</i> - он напишет сценарий, нарисует анимацию, добавит озвучку и выдаст готовое видео.</blockquote>\n\n<b>Как это работает:</b>\n1️⃣ Выберите плагин и посмотрите <b>демо-видео</b>\n2️⃣ Оплатите Stars, картой или с баланса\n3️⃣ Файл (ZIP) придёт в этот чат\n4️⃣ <b>Распакуйте ZIP</b> (правая кнопка - Extract), покажите <code>INSTALL.md</code> из папки вашему AI-агенту - он установит всё сам\n5️⃣ Расскажите агенту идею видео - плагин заработает\n\n<b>Что нужно:</b>\n• AI-агент (Claude Code / Claude Desktop, Codex или Antigravity)\n• Компьютер (Windows или Mac)\n• Некоторым плагинам нужен отдельный ключ для озвучки - инструкция внутри ZIP\n\n<i>Плагин покупается один раз. Файл можно скачать снова в любой момент в разделе «Мои покупки».</i>`,

  profile_missing: 'Профиль не найден. /start',
  profile: (p) => `👤 <b>Профиль</b>\n\n`
    + `<blockquote><b>${esc(p.name)}</b>\n`
    + `${p.username ? '@' + esc(p.username) : '<i>нет username</i>'}\n`
    + `ID: <code>${p.id}</code>\n`
    + `📱 ${p.phone ? `<code>${esc(p.phone)}</code>${p.verified ? ' ✅' : ''}` : '<i>телефон не привязан</i>'}</blockquote>\n\n`
    + `💰 <b>Баланс: ${fmt(p.balUzs)} сум</b>\n⭐ <b>Счёт Stars: ${fmt(p.balStars)}</b>\n\n`
    + `🛍 <b>Покупки</b> (${p.purchases})\n<blockquote>${p.plugins.length ? p.plugins.map((n) => `• ${esc(n)}`).join('\n') : '<i>пока нет</i>'}</blockquote>\n\n`
    + `👥 <b>Рефералы</b>: ${p.refs} друзей · ✅ ${p.refRewarded}${p.refPending ? ` · ⏳ ${p.refPending}` : ''}\n`
    + `⭐ Заработано: <b>${fmt(p.refStars)} ⭐</b>${p.refEarned > 0 ? ` (+ ${fmt(p.refEarned)} сум - старый бонус)` : ''}\n`
    + `<blockquote><code>${p.link}</code></blockquote>\n`
    + `<i><b>${fmt(p.perFriend)} ⭐</b> за каждого друга: зачисляются, когда он откроет бота по этой ссылке и подпишется на наши каналы.</i>`,
  btn_topup: '⭐ Пополнить Stars', btn_promo: '🎁 Промокод',
  btn_phone: (has) => (has ? '📱 Обновить номер' : '📱 Поделиться номером'),
  btn_invite: '🔗 Отправить друзьям', share_text: 'Магазин плагинов для AI-видео 🎬 - посмотрите демо-видео:',
  btn_refs: '👥 Рефералы / история', btn_lang: '🌐 Til / Language',

  refs: (p, list, hist) => {
    const types = { topup: 'Пополнение', referral: 'Реферал', purchase: 'Покупка', refund: 'Возврат', admin: 'Админ', promo: 'Промокод' };
    const mark = (r) => (r.status === 'rewarded' ? `✅ +${fmt(r.bonus_stars)} ⭐` : r.status === 'pending' ? '⏳ ожидание' : r.total_bonus > 0 ? `<b>${fmt(r.total_bonus)}</b> сум` : '');
    const names = list.length ? list.map((r) => `• ${esc(r.first_name || 'Пользователь')}${r.username ? ' @' + esc(r.username) : ''}${mark(r) ? ' - ' + mark(r) : ''}`).join('\n') : '<i>Пока никого нет</i>';
    const h = hist.length ? hist.map((t) => `${t.delta > 0 ? '➕' : '➖'} ${fmt(Math.abs(t.delta))} ${t.currency === 'XTR' ? '⭐' : 'сум'} - ${types[t.type] || t.type}`).join('\n') : '<i>Операций нет</i>';
    return `👥 <b>Рефералы</b>: ${p.refs} (✅ ${p.refRewarded}${p.refPending ? ` · ⏳ ${p.refPending}` : ''})\n⭐ Заработано: <b>${fmt(p.refStars)} ⭐</b>${p.refEarned > 0 ? ` · старый бонус: ${fmt(p.refEarned)} сум` : ''}\n<i>${fmt(p.perFriend)} ⭐ за каждого друга (когда он подпишется на каналы)</i>\n<blockquote>${names}</blockquote>\n\n🧮 <b>История баланса</b>\n<blockquote>${h}</blockquote>\n\n💰 <b>Баланс: ${fmt(p.balUzs)} сум</b>\n⭐ <b>Счёт Stars: ${fmt(p.balStars)}</b>`;
  },
  ref_joined: (name, stars) => `🎉 Присоединился новый друг: <b>${esc(name)}</b>. Когда он подпишется на каналы, на ваш счёт поступит <b>+${fmt(stars)} ⭐</b>.`,
  ref_join: (inviter, stars) => `🎁 <b>Подарите другу ${fmt(stars)} ⭐!</b>\n\n${inviter ? `Вас пригласил(а) <b>${esc(inviter)}</b>. ` : ''}Подпишитесь на каналы ниже (откройте ссылки) и нажмите <b>«✅ Проверить»</b> - пригласивший вас друг получит <b>${fmt(stars)} ⭐</b>.`,
  ref_join_done: (inviter) => `✅ <b>Спасибо!</b> ${inviter ? `<b>${esc(inviter)}</b> получил(а) подарок.` : 'Ваш друг получил подарок.'} Добро пожаловать! 🎉`,
  btn_ref_check: '✅ Проверить',
  ref_missing: (titles) => `Ещё не выполнено: ${titles}. Откройте ссылку, подпишитесь и снова нажмите «Проверить».`,
  dm_header: '✉️ <b>Сообщение от администрации</b>',
  ref_capped: 'Дневной лимит вашего друга исчерпан. Нажмите «Проверить» ещё раз чуть позже.',
  ref_retry: 'Telegram сейчас не ответил, проверить подписку не удалось. Нажмите «Проверить» ещё раз через минуту.',
  plugin_word: 'плагин',

  promo_err: {
    notfound: 'Такой промокод не найден. Проверьте код и повторите.', inactive: 'Этот промокод отключён.', notstarted: 'Этот промокод ещё не начал действовать.',
    expired: 'Срок действия этого промокода истёк.', exhausted: 'Лимит использований этого промокода исчерпан.', used: 'Вы уже использовали этот промокод.',
    audience: 'Этот промокод вам недоступен.', blocked: 'Аккаунт заблокирован.', limited: 'Слишком много неверных попыток. Повторите через 10 минут.',
  },
  promo_prompt: '🎁 <b>Промокод</b>\n\nОтправьте промокод в этот чат.\n<i>Или: <code>/promo КОД</code></i>',
  promo_hint: '🎁 Отправьте промокод или используйте: <code>/promo КОД</code>',
  promo_ok: (reward, balUzs, balStars) => `🎁 <b>Промокод принят!</b>\n<blockquote>+ ${reward}</blockquote>\n${[balUzs !== null ? `💰 Баланс: <b>${fmt(balUzs)} сум</b>` : '', balStars !== null ? `⭐ Счёт Stars: <b>${fmt(balStars)} ⭐</b>` : ''].filter(Boolean).join('\n')}`,
  reward: (stars, uzs) => [stars > 0 ? `${fmt(stars)} ⭐` : '', uzs > 0 ? `${fmt(uzs)} сум` : ''].filter(Boolean).join(' + '),
  promo_cancel_btn: '⬅️ Отмена',

  topup: (bal, min, max) => `⭐ <b>Пополнение счёта Stars</b>\n\n<blockquote>Текущий счёт Stars: <b>${fmt(bal)} ⭐</b></blockquote>\n\n`
    + `Выберите сумму или напишите свою: <code>/topup 300</code> (${min} - ${fmt(max)} ⭐).\n`
    + `<i>Оплата через Telegram Stars, Stars сразу поступают на счёт. Потом плагины можно покупать с него в одно касание.</i>`,
  topup_bad: (min, max) => `Сумма должна быть целым числом от ${min} до ${fmt(max)}. Например: <code>/topup 300</code>`,
  invoice_fail: '❌ Не удалось создать счёт. Попробуйте позже.',
  topup_done: (stars, bal) => `✅ <b>+${fmt(stars)} ⭐</b> зачислено на ваш счёт.\nТекущий счёт Stars: <b>${fmt(bal)} ⭐</b>\n<i>Теперь купите плагин кнопкой «⭐ Со счёта Stars».</i>`,
  topup_lost: (stars) => `⚠️ Ваш платёж получен (${fmt(stars)} ⭐), но зачислить его не удалось. Админ скоро добавит вручную - не волнуйтесь.`,
  topup_invoice_title: 'Пополнение счёта Stars',
  topup_invoice_desc: (n) => `На ваш счёт будет зачислено ${n} ⭐. Потом плагины можно покупать с него в одно касание.`,
  pay_btn: (n) => `⭐ Оплатить ${n} Stars`,
  admin_credit_uzs: (sum, bal) => `💰 На ваш баланс зачислено <b>+${fmt(sum)} сум</b>. Сейчас: <b>${fmt(bal)} сум</b>`,
  admin_credit_stars: (n, bal) => `⭐ На ваш счёт Stars зачислено <b>+${fmt(n)}</b>. Сейчас: <b>${fmt(bal)} ⭐</b>`,
  stars_refunded_wallet: (n, bal) => `⭐ <b>${fmt(n)}</b> Stars возвращено на ваш счёт Stars. Сейчас: <b>${fmt(bal)} ⭐</b>`,
  stars_refunded_tg: (n, bal) => `↩️ <b>${fmt(n)} ⭐</b> возвращено через Telegram.\nСчёт Stars: <b>${fmt(bal)} ⭐</b>`,
  topup_fixed: (n, bal) => `✅ <b>+${fmt(n)} ⭐</b> зачислено на ваш счёт. Сейчас: <b>${fmt(bal)} ⭐</b>`,

  btn_share_phone: '📱 Поделиться номером',
  ask_phone: '📱 <b>Поделитесь номером телефона</b>\n<blockquote>Нужен для заказов и поддержки. Его видит только админ магазина.</blockquote>\n<i>Необязательно - нажмите кнопку ниже.</i>',
  phone_only_own: 'Делитесь только своим номером.', phone_saved: '✅ Ваш номер сохранён.',
  phone_taken: '⚠️ Этот номер привязан к другому аккаунту. Свяжитесь с админом.', phone_bad: '⚠️ Неверный формат номера.',

  help: 'Каталог: /catalog\nПрофиль, баланс, рефералы: /profile\nМои покупки: /my\nЯзык: /lang\nЕсли возникла проблема, напишите в этот чат - админ ответит.',
  unknown_cmd: 'Неизвестная команда. /catalog', plain_text: 'Нажмите /catalog, чтобы открыть каталог.',
  need_card_first: 'Сначала выберите товар и нажмите «💳 Картой». /catalog',
  receipt_old_cancelled: (name, id, ttl) => `⏰ Заказ <b>${esc(name)}</b> (<code>${id}</code>) отменён, так как не был оплачен в течение ${ttl}.\n<i>Если вы оплатили, свяжитесь с админом и назовите этот ID. Для нового заказа - /catalog.</i>`,
  order_word: 'Заказ',
  receipt_ok: (id) => `🕓 <b>Чек получен</b>\n🆔 ID платежа: <code>${id}</code>\n<i>Админ проверит и подтвердит - обычно за несколько минут.</i>`,
  receipt_rejected: (id) => `❌ Чек заказа #${id} не принят. Пожалуйста, отправьте правильный чек ещё раз или свяжитесь с админом.`,

  a_wallet_low: 'Недостаточно Stars на счёте', a_balance_low: 'Недостаточно средств на балансе', a_owned: 'Вы уже купили этот плагин',
  a_owned_sending: 'Вы уже купили этот плагин - отправляем файл', a_paid_wallet: 'Оплачено со счёта Stars ✅', a_paid_balance: 'Оплачено с баланса ✅',
  a_method_off: 'Этот способ оплаты сейчас отключён.', a_card_off: 'Оплата картой пока не включена. Используйте Stars.', a_not_found: 'Не найдено', a_loading: 'Загрузка...', a_sending: 'Отправляем...',

  pre_topup: 'Неверная сумма. Попробуйте ещё раз.',
  pre_cancelled: (id, ttl) => `Заказ (${id}) отменён, так как не был оплачен в течение ${ttl}. Пожалуйста, оформите заказ заново.`,
  pre_owned: 'Вы уже купили этот плагин.', pre_changed: 'Цена или заказ изменились. Попробуйте ещё раз.',

  invoice_desc: (tagline, id, ttl) => `${tagline}\n🆔 ID платежа: ${id}\n⏳ Оплатите в течение ${ttl}, иначе заказ будет отменён.`,
  card_instr: (name, version, amount, id, cardText, ttl) => `💳 <b>Оплата картой</b>\n\n📦 <b>${esc(name)}</b> · <i>v${version}</i>\n💰 Сумма: <b>${fmt(amount)} сум</b>\n🆔 ID платежа: <code>${id}</code>\n\n<blockquote>${esc(cardText)}</blockquote>\n\n<b>Как оплатить:</b>\n1️⃣ Переведите <b>${fmt(amount)} сум</b> на карту (в комментарии укажите <code>${id}</code>)\n2️⃣ Отправьте <b>фото чека</b> в этот чат\n3️⃣ Админ подтвердит - файл придёт автоматически\n\n⏳ Если не оплатить в течение <b>${ttl}</b>, заказ будет <b>автоматически отменён</b>.`,
  expired: (id, name, method, ttl) => `⏰ <b>Заказ отменён</b>\n\n🆔 ID платежа: <code>${id}</code>\n📦 <b>${esc(name)}</b>\n<blockquote>${method === 'card' ? `Чек не был отправлен в течение ${ttl}` : `Оплата не поступила в течение ${ttl}`}, поэтому заказ отменён автоматически.</blockquote>\n<i>Можете оформить заказ заново. Если вы оплатили, свяжитесь с админом и назовите этот ID.</i>`,
  btn_reorder: '🔄 Заказать снова',
  deliver: (name, version, mb, id, sha) => `✅ <b>Оплата получена - спасибо!</b>\n\n📦 <b>${esc(name)}</b> · <i>v${version}</i> · ${mb} МБ\n🆔 ID платежа: <code>${id}</code>\n🔐 SHA-256: <code>${sha}…</code>\n\n<b>Установка:</b>\n<blockquote>1. Скачайте ZIP-файл на компьютер\n2. <b>Распакуйте</b> его (правая кнопка - Extract / Извлечь всё)\n3. Покажите <code>INSTALL.md</code> (или <code>README.md</code>) из папки вашему AI-агенту - он установит всё сам</blockquote>`,
  deliver_link_note: '⬇️ <i>Ссылка действует 7 дней (до 10 скачиваний).</i>',
  deliver_pending: '⏳ Ссылка для скачивания готовится, админ отправит её.',
  btn_download: '⬇️ Скачать', btn_my_back: '⬅️ Мои покупки',

  lang_pick: '🌐 <b>Tilni tanlang</b>\n<b>Choose your language</b>\n<b>Выберите язык</b>',
  lang_changed: (name) => `✅ Язык: <b>${name}</b>`,
  lang_current: (name) => `🌐 Текущий язык: <b>${name}</b>\nВыберите новый:`,

  cmd: { start: 'Начать', catalog: 'Каталог плагинов', about: 'Что такое плагин?', profile: 'Профиль, баланс, рефералы', my: 'Мои покупки', lang: 'Til / Language', help: 'Помощь' },
  menu_btn: '🛒 Магазин',
  bot_desc: 'Магазин плагинов для AI-видео: у каждого плагина есть демо-видео. Платите в сумах (Click, карта) или Stars - файл приходит сразу.',
  bot_short: 'Магазин плагинов для AI-видео 🎬',

  gate_bot: '📢 <b>Чтобы пользоваться ботом, подпишитесь на наш канал</b>\n\nПодпишитесь на канал ниже и нажмите <b>«✅ Проверить»</b>.', gate_bot_ok: '✅ Спасибо! Теперь вы можете пользоваться ботом.',
  wl_ask: (code, ua) => `🔐 <b>Вход на сайт</b>\n\nБраузер запросил вход в ваш аккаунт.\n🖥 ${esc(ua)}\n🔢 Код: <b>${esc(code)}</b>\n\nЕсли на сайте показан именно этот код, нажмите «✅ Войти». Если это были не вы, нажмите «❌ Отмена».`,
  btn_wl_ok: '✅ Войти', btn_wl_no: '❌ Отмена', btn_wl_out: '🚪 Выйти на всех устройствах',
  wl_ok: (ua) => `✅ <b>Вы вошли на сайт</b> · ${esc(ua)}\n\nВернитесь в браузер: страница откроется сама. Если это были не вы, выйдите на всех устройствах кнопкой ниже.`,
  wl_no: '❌ Вход отменён. Никто не вошёл.', wl_old: 'Запрос устарел или уже использован. Нажмите «Войти через Telegram» на сайте ещё раз.',
  wl_out: (n) => `🚪 Выполнен выход на ${n} устр.`,
  e_gate: 'Сначала подпишитесь на канал', e_gate_left: (t) => `Вы ещё не подписаны: ${t}. Подпишитесь и нажмите «Проверить».`,
  e_open_tg: 'Откройте внутри Telegram (initData не подтверждён)', e_many: 'Слишком много запросов', e_blocked: 'Аккаунт заблокирован',
  e_no_product: 'Товар недоступен', e_owned: 'Вы уже купили этот плагин', e_invoice: 'Не удалось создать счёт',
  e_method_off: 'Этот способ оплаты сейчас отключён', e_card_off: 'Оплата картой пока не включена', e_start_bot: 'Сначала отправьте боту /start', e_wallet_low: 'Недостаточно Stars на счёте', e_balance_low: 'Недостаточно средств на балансе',
  e_amount: (min, max) => `Сумма должна быть от ${min} до ${max}`, e_order_nf: 'Заказ не найден', e_url_unset: 'Адрес сервера не настроен', e_lang: 'Неверный язык',
};
