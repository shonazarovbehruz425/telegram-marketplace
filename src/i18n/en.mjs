// English
import { esc, fmt } from '../util.mjs';

export default {
  code: 'en', name: 'English', flag: '🇬🇧', ttl: '2 hours',
  back: '⬅️ Back', cancel: 'Cancel', cancelled: 'Cancelled.',
  format: { long: 'Long video', shorts: 'Shorts', adaptive: 'Adaptive' },

  whats_inside: "What's inside:",
  owned_tail: '✔️ <b>You own this</b>',
  price_tail: (uzs, stars) => `💰 <b>${fmt(uzs)} UZS</b>${stars ? `  ·  or <b>⭐ ${fmt(stars)}</b> Stars` : ''}`,
  uzs_short: 'UZS',
  btn_dl_again: '⬇️ Send the file again',
  btn_buy_stars: (n) => `⭐ Buy with Stars (${fmt(n)})`,
  btn_buy_wallet: (price, bal) => `⭐ From Stars balance (${fmt(price)} / ${fmt(bal)})`,
  btn_buy_balance: (uzs) => `💰 From balance (${fmt(uzs)} UZS)`,
  btn_buy_card: (uzs) => `💳 By card (${fmt(uzs)} UZS)`,
  btn_open_app: '🛒 Open in Mini App',
  product_gone: 'This product is not available right now.',
  product_gone_short: 'Product is not available',

  catalog_empty: '📦 The catalog is empty for now. New plugins are coming soon.',
  cat_unavail: (name) => `⛔ ${name} - not on sale`,
  cat_head: (total, live) => `📦 <b>Plugin catalog</b> · ${total}\n<i>🟢 on sale: ${live}${live < total ? ` · 🔴 not on sale: ${total - live}` : ''}. Pick one to see the sample video and price.</i>`,
  not_for_sale: 'This plugin is not on sale right now. Please check back later.',
  btn_catalog: '📦 Catalog',
  btn_open_catalog: '📦 Open the catalog',
  purchases_none: "🧾 <b>Your purchases</b>\n<i>You have no purchases yet.</i>",
  purchases_head: (n) => `🧾 <b>Your purchases</b> · ${n}\n<i>Pick one to get the file again:</i>`,

  btn_shop: '🛒 Open the shop', btn_profile: '👤 Profile', btn_my: '🧾 My purchases', btn_about: '❓ What is a plugin?',
  home: (name, stars) => `👋 Hi, <b>${esc(name)}</b>!\n\n🎬 <b>AI video plugin store</b>\n<blockquote>Ready-made <b>plugins</b> for Claude, Codex and Antigravity - updated all the time.\nEvery one has a <i>sample video</i> - watch it first, then buy.</blockquote>\n\n⭐ <i>Pay with Telegram Stars or by card - the file arrives instantly.</i>\n👥 <i>Invite a friend: when they join our channels you get ${stars} ⭐ for each one.</i>`,
  about: `❓ <b>What is a plugin?</b>\n\n<blockquote>A <b>plugin</b> is a ready-made <i>add-on</i> for your AI agent (Claude, Codex, Antigravity and others). It gives the agent a new skill, for example <b>making a full video with a single command</b>.</blockquote>\n\n<b>Example:</b>\n<blockquote>After installing "Stickman Studio", tell the agent <i>"make a video about football"</i> - it writes the script, draws the animation, adds the voice and hands you a finished video.</blockquote>\n\n<b>How it works:</b>\n1️⃣ Pick a plugin and watch its <b>sample video</b>\n2️⃣ Pay with Stars, card or balance\n3️⃣ The file (ZIP) arrives in this chat\n4️⃣ <b>Extract the ZIP</b> (right click - Extract), show the <code>INSTALL.md</code> from the extracted folder to your AI agent - it installs itself\n5️⃣ Tell the agent your video idea - the plugin starts working\n\n<b>What you need:</b>\n• An AI agent (Claude Code / Claude Desktop, Codex or Antigravity)\n• A computer (Windows or Mac)\n• Some plugins ask for a separate key for voice - the instructions are inside the ZIP\n\n<i>A plugin is bought once. You can download the file again at any time from "My purchases".</i>`,

  profile_missing: 'Profile not found. /start',
  profile: (p) => `👤 <b>Profile</b>\n\n`
    + `<blockquote><b>${esc(p.name)}</b>\n`
    + `${p.username ? '@' + esc(p.username) : '<i>no username</i>'}\n`
    + `ID: <code>${p.id}</code>\n`
    + `📱 ${p.phone ? `<code>${esc(p.phone)}</code>${p.verified ? ' ✅' : ''}` : '<i>phone not linked</i>'}</blockquote>\n\n`
    + `💰 <b>Balance: ${fmt(p.balUzs)} UZS</b>\n⭐ <b>Stars balance: ${fmt(p.balStars)}</b>\n\n`
    + `🛍 <b>Purchases</b> (${p.purchases})\n<blockquote>${p.plugins.length ? p.plugins.map((n) => `• ${esc(n)}`).join('\n') : '<i>none yet</i>'}</blockquote>\n\n`
    + `👥 <b>Referrals</b>: ${p.refs} friends · ✅ ${p.refRewarded}${p.refPending ? ` · ⏳ ${p.refPending}` : ''}\n`
    + `⭐ Earned: <b>${fmt(p.refStars)} ⭐</b>${p.refEarned > 0 ? ` (+ ${fmt(p.refEarned)} UZS - old bonus)` : ''}\n`
    + `<blockquote><code>${p.link}</code></blockquote>\n`
    + `<i><b>${fmt(p.perFriend)} ⭐</b> for every friend: it is added to your account when they open the bot through this link and join our channels.</i>`,
  btn_topup: '⭐ Top up with Stars', btn_promo: '🎁 Promo code',
  btn_phone: (has) => (has ? '📱 Update phone number' : '📱 Share phone number'),
  btn_invite: '🔗 Send to friends', share_text: 'AI video plugin store 🎬 - watch the sample videos:',
  btn_refs: '👥 Referrals / history', btn_lang: '🌐 Til / Language',

  refs: (p, list, hist) => {
    const types = { topup: 'Top-up', referral: 'Referral', purchase: 'Purchase', refund: 'Refund', admin: 'Admin', promo: 'Promo code' };
    const mark = (r) => (r.status === 'rewarded' ? `✅ +${fmt(r.bonus_stars)} ⭐` : r.status === 'pending' ? '⏳ pending' : r.total_bonus > 0 ? `<b>${fmt(r.total_bonus)}</b> UZS` : '');
    const names = list.length ? list.map((r) => `• ${esc(r.first_name || 'User')}${r.username ? ' @' + esc(r.username) : ''}${mark(r) ? ' - ' + mark(r) : ''}`).join('\n') : '<i>Nobody yet</i>';
    const h = hist.length ? hist.map((t) => `${t.delta > 0 ? '➕' : '➖'} ${fmt(Math.abs(t.delta))} ${t.currency === 'XTR' ? '⭐' : 'UZS'} - ${types[t.type] || t.type}`).join('\n') : '<i>No activity</i>';
    return `👥 <b>Referrals</b>: ${p.refs} (✅ ${p.refRewarded}${p.refPending ? ` · ⏳ ${p.refPending}` : ''})\n⭐ Earned: <b>${fmt(p.refStars)} ⭐</b>${p.refEarned > 0 ? ` · old bonus: ${fmt(p.refEarned)} UZS` : ''}\n<i>${fmt(p.perFriend)} ⭐ for every friend (when they join the channels)</i>\n<blockquote>${names}</blockquote>\n\n🧮 <b>Balance history</b>\n<blockquote>${h}</blockquote>\n\n💰 <b>Balance: ${fmt(p.balUzs)} UZS</b>\n⭐ <b>Stars balance: ${fmt(p.balStars)}</b>`;
  },
  ref_joined: (name, stars) => `🎉 A new friend joined: <b>${esc(name)}</b>. Once they join the channels, <b>+${fmt(stars)} ⭐</b> is added to your account.`,
  ref_join: (inviter, stars) => `🎁 <b>Give your friend a ${fmt(stars)} ⭐ gift!</b>\n\n${inviter ? `You were invited by <b>${esc(inviter)}</b>. ` : ''}Join the channels below (open the links) and tap <b>"✅ Check"</b> - the friend who invited you gets <b>${fmt(stars)} ⭐</b>.`,
  ref_join_done: (inviter) => `✅ <b>Thank you!</b> ${inviter ? `<b>${esc(inviter)}</b> received the gift.` : 'Your friend received the gift.'} Welcome! 🎉`,
  btn_ref_check: '✅ Check',
  ref_missing: (titles) => `Not done yet: ${titles}. Open the link, join and tap "Check" again.`,
  dm_header: '✉️ <b>Message from the admin</b>',
  ref_capped: "Your friend's daily limit is reached. Please tap \"Check\" again a bit later.",
  ref_retry: 'Telegram did not answer, so we could not check your membership. Tap "Check" again in a minute.',
  plugin_word: 'a plugin',

  promo_err: {
    notfound: 'This promo code was not found. Check it and try again.', inactive: 'This promo code is disabled.', notstarted: 'This promo code has not started yet.',
    expired: 'This promo code has expired.', exhausted: 'This promo code has reached its usage limit.', used: 'You have already used this promo code.',
    audience: 'This promo code is not available for you.', blocked: 'Account is blocked.', limited: 'Too many wrong attempts. Try again in 10 minutes.',
  },
  promo_prompt: '🎁 <b>Promo code</b>\n\nSend the promo code to this chat.\n<i>Or: <code>/promo CODE</code></i>',
  promo_hint: '🎁 Send the promo code or use: <code>/promo CODE</code>',
  promo_ok: (reward, balUzs, balStars) => `🎁 <b>Promo code accepted!</b>\n<blockquote>+ ${reward}</blockquote>\n${[balUzs !== null ? `💰 Balance: <b>${fmt(balUzs)} UZS</b>` : '', balStars !== null ? `⭐ Stars balance: <b>${fmt(balStars)} ⭐</b>` : ''].filter(Boolean).join('\n')}`,
  reward: (stars, uzs) => [stars > 0 ? `${fmt(stars)} ⭐` : '', uzs > 0 ? `${fmt(uzs)} UZS` : ''].filter(Boolean).join(' + '),
  promo_cancel_btn: '⬅️ Cancel',

  topup: (bal, min, max) => `⭐ <b>Top up Stars balance</b>\n\n<blockquote>Current Stars balance: <b>${fmt(bal)} ⭐</b></blockquote>\n\n`
    + `Pick an amount or type your own: <code>/topup 300</code> (${min} - ${fmt(max)} ⭐).\n`
    + `<i>Paid with Telegram Stars; the Stars reach your balance instantly. Then you can buy plugins from it in one tap.</i>`,
  topup_bad: (min, max) => `The amount must be a whole number from ${min} to ${fmt(max)}. Example: <code>/topup 300</code>`,
  invoice_fail: '❌ Could not create the invoice. Please try again later.',
  topup_done: (stars, bal) => `✅ <b>+${fmt(stars)} ⭐</b> added to your balance.\nCurrent Stars balance: <b>${fmt(bal)} ⭐</b>\n<i>Now buy a plugin with the "⭐ From Stars balance" button.</i>`,
  topup_lost: (stars) => `⚠️ Your payment was received (${fmt(stars)} ⭐), but crediting it failed. The admin will add it manually soon - don't worry.`,
  topup_invoice_title: 'Top up Stars balance',
  topup_invoice_desc: (n) => `${n} ⭐ will be added to your balance. Then you can buy plugins from it in one tap.`,
  pay_btn: (n) => `⭐ Pay ${n} Stars`,
  admin_credit_uzs: (sum, bal) => `💰 <b>+${fmt(sum)} UZS</b> was added to your balance. Now: <b>${fmt(bal)} UZS</b>`,
  admin_credit_stars: (n, bal) => `⭐ <b>+${fmt(n)}</b> was added to your Stars balance. Now: <b>${fmt(bal)} ⭐</b>`,
  stars_refunded_wallet: (n, bal) => `⭐ <b>${fmt(n)}</b> Stars were returned to your Stars balance. Now: <b>${fmt(bal)} ⭐</b>`,
  stars_refunded_tg: (n, bal) => `↩️ <b>${fmt(n)} ⭐</b> were refunded through Telegram.\nStars balance: <b>${fmt(bal)} ⭐</b>`,
  topup_fixed: (n, bal) => `✅ <b>+${fmt(n)} ⭐</b> added to your balance. Now: <b>${fmt(bal)} ⭐</b>`,

  btn_share_phone: '📱 Share phone number',
  ask_phone: '📱 <b>Share your phone number</b>\n<blockquote>Needed for orders and support. Only the shop admin sees it.</blockquote>\n<i>Optional - tap the button below.</i>',
  phone_only_own: 'Please share your own number only.', phone_saved: '✅ Your number was saved.',
  phone_taken: '⚠️ This number is linked to another account. Contact the admin.', phone_bad: '⚠️ The number format is invalid.',

  help: 'Catalog: /catalog\nProfile, balance, referrals: /profile\nMy purchases: /my\nLanguage: /lang\nIf you have a problem, write to this chat - the admin will reply.',
  unknown_cmd: 'Unknown command. /catalog', plain_text: 'Tap /catalog to open the catalog.',
  need_card_first: 'First pick a product and tap "💳 By card". /catalog',
  receipt_old_cancelled: (name, id, ttl) => `⏰ Your order for <b>${esc(name)}</b> (<code>${id}</code>) was cancelled because it was not paid within ${ttl}.\n<i>If you did pay, contact the admin and give this ID. For a new order use /catalog.</i>`,
  order_word: 'Order',
  receipt_ok: (id) => `🕓 <b>Receipt received</b>\n🆔 Payment ID: <code>${id}</code>\n<i>The admin will check and confirm - usually within a few minutes.</i>`,
  receipt_rejected: (id) => `❌ The receipt for order #${id} was not accepted. Please send the correct receipt again or contact the admin.`,

  a_wallet_low: 'Not enough Stars on your balance', a_balance_low: 'Not enough balance', a_owned: 'You already own this',
  a_owned_sending: 'You already own this - sending the file', a_paid_wallet: 'Paid from Stars balance ✅', a_paid_balance: 'Paid from balance ✅',
  a_method_off: 'This payment method is switched off for now.', a_card_off: 'Card payment is not enabled yet. Please use Stars.', a_not_found: 'Not found', a_loading: 'Loading...', a_sending: 'Sending...',

  pre_topup: 'The amount is invalid. Please try again.',
  pre_cancelled: (id, ttl) => `Order (${id}) was cancelled because it was not paid within ${ttl}. Please place a new order.`,
  pre_owned: 'You already bought this plugin.', pre_changed: 'The price or order has changed. Please try again.',

  invoice_desc: (tagline, id, ttl) => `${tagline}\n🆔 Payment ID: ${id}\n⏳ Pay within ${ttl}, otherwise the order is cancelled.`,
  card_instr: (name, version, amount, id, cardText, ttl) => `💳 <b>Card payment</b>\n\n📦 <b>${esc(name)}</b> · <i>v${version}</i>\n💰 Amount: <b>${fmt(amount)} UZS</b>\n🆔 Payment ID: <code>${id}</code>\n\n<blockquote>${esc(cardText)}</blockquote>\n\n<b>How to pay:</b>\n1️⃣ Transfer <b>${fmt(amount)} UZS</b> to the card (put <code>${id}</code> in the comment)\n2️⃣ Send the <b>receipt photo</b> to this chat\n3️⃣ The admin confirms - the file arrives automatically\n\n⏳ If not paid within <b>${ttl}</b>, the order is <b>cancelled automatically</b>.`,
  expired: (id, name, method, ttl) => `⏰ <b>Order cancelled</b>\n\n🆔 Payment ID: <code>${id}</code>\n📦 <b>${esc(name)}</b>\n<blockquote>${method === 'card' ? `No receipt was sent within ${ttl}` : `No payment was made within ${ttl}`}, so the order was cancelled automatically.</blockquote>\n<i>You can order again any time. If you did pay, contact the admin and give this ID.</i>`,
  btn_reorder: '🔄 Order again',
  deliver: (name, version, mb, id, sha) => `✅ <b>Payment received - thank you!</b>\n\n📦 <b>${esc(name)}</b> · <i>v${version}</i> · ${mb} MB\n🆔 Payment ID: <code>${id}</code>\n🔐 SHA-256: <code>${sha}…</code>\n\n<b>Installation:</b>\n<blockquote>1. Download the ZIP file to your computer\n2. <b>Extract</b> it (right click - Extract / Extract All)\n3. Show the <code>INSTALL.md</code> (or <code>README.md</code>) in the extracted folder to your AI agent - it installs itself</blockquote>`,
  deliver_link_note: '⬇️ <i>The link is valid for 7 days (up to 10 downloads).</i>',
  deliver_pending: '⏳ The download link is being prepared, the admin will send it.',
  btn_download: '⬇️ Download', btn_my_back: '⬅️ My purchases',

  lang_pick: '🌐 <b>Tilni tanlang</b>\n<b>Choose your language</b>\n<b>Выберите язык</b>',
  lang_changed: (name) => `✅ Language: <b>${name}</b>`,
  lang_current: (name) => `🌐 Current language: <b>${name}</b>\nPick a new one:`,

  cmd: { start: 'Start', catalog: 'Plugin catalog', about: 'What is a plugin?', profile: 'Profile, balance, referrals', my: 'My purchases', lang: 'Til / Language', help: 'Help' },
  menu_btn: '🛒 Shop',
  bot_desc: 'AI video plugin store: a sample video for every plugin. Pay in UZS (Click, card) or with Stars - the file is delivered instantly.',
  bot_short: 'AI video plugin store 🎬',

  gate_bot: '📢 <b>Join our channel to use the bot</b>\n\nJoin the channel below, then tap <b>"✅ Check"</b>.', gate_bot_ok: '✅ Thank you! You can use the bot now.',
  wl_ask: (code, ua) => `🔐 <b>Sign in to the website</b>\n\nA browser asked to sign in to your account.\n🖥 ${esc(ua)}\n🔢 Code: <b>${esc(code)}</b>\n\nIf the website shows exactly this code, tap "✅ Sign in". If it was not you, tap "❌ Cancel".`,
  btn_wl_ok: '✅ Sign in', btn_wl_no: '❌ Cancel', btn_wl_out: '🚪 Sign out everywhere',
  wl_ok: (ua) => `✅ <b>You are signed in</b> · ${esc(ua)}\n\nGo back to the browser: the page opens by itself. If it was not you, sign out everywhere with the button below.`,
  wl_no: '❌ Sign-in cancelled. Nobody got in.', wl_old: 'This request has expired or was already used. Tap "Sign in with Telegram" on the website again.',
  wl_out: (n) => `🚪 Signed out of ${n} device(s).`,
  e_gate: 'Join the channel first', e_gate_left: (t) => `Not joined yet: ${t}. Join the channel and tap "Check".`,
  e_open_tg: 'Open inside Telegram (initData was not verified)', e_many: 'Too many requests', e_blocked: 'Account is blocked',
  e_no_product: 'Product is not available', e_owned: 'You already own this', e_invoice: 'Could not create the invoice',
  e_method_off: 'This payment method is switched off for now', e_card_off: 'Card payment is not enabled yet', e_start_bot: 'Send /start to the bot first', e_wallet_low: 'Not enough Stars on your balance', e_balance_low: 'Not enough balance',
  e_amount: (min, max) => `The amount must be between ${min} and ${max}`, e_order_nf: 'Order not found', e_url_unset: 'Server address is not configured', e_lang: 'Invalid language',
};
