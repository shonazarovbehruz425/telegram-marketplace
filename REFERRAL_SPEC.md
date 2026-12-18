# Referral v2 — 35 ⭐ per invited friend (binding contract)

Owner decision (do not change): the inviter gets **N Stars** (default **35**, admin-editable) into their **Stars wallet**
(`balance_stars`, via `credit_stars`) for **each invited friend** who (1) opens the bot through the inviter's link
(`/start ref_<CODE>`) **and** (2) is subscribed to / has opened **every active channel** in the admin-managed channel list.
Channels can be **Telegram** (membership verified with `getChatMember`), **YouTube**, **Instagram** or **other** links
(cannot be verified by API: the friend must open the link through our tracked redirect). With **no active channels**, the bonus is
paid as soon as the friend starts the bot. The old **10 % so'm commission is removed** (old so'm bonuses stay in balances/history).

All customer text in uz / en / ru. Admin panel and admin bot messages in Uzbek. No secrets in logs. Keep existing behaviour of everything else.

## 1. Data (db/schema.sql AND migrate() in src/db.mjs — identical idempotent statements)
- `referrals` gets: `status TEXT NOT NULL DEFAULT 'legacy' CHECK (status IN ('legacy','pending','rewarded'))`, `bonus_stars BIGINT NOT NULL DEFAULT 0`,
  `rewarded_at TIMESTAMPTZ`. Add the column with default `'legacy'` (every EXISTING row = old scheme, never paid in Stars), then
  `ALTER COLUMN status SET DEFAULT 'pending'` so new rows are pending. Must be safe to run any number of times.
- `ref_channels (id BIGSERIAL PK, kind TEXT NOT NULL CHECK (kind IN ('telegram','youtube','instagram','other')), title TEXT NOT NULL,
  url TEXT NOT NULL, chat_id TEXT (telegram only: '@username' or '-100…'), active BOOLEAN NOT NULL DEFAULT TRUE, sort_order INT NOT NULL DEFAULT 0,
  check_state TEXT NOT NULL DEFAULT 'unknown' (telegram: 'ok' | 'not_admin' | 'not_found' | 'unknown'), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`.
- `ref_clicks (user_id BIGINT REFERENCES users ON DELETE CASCADE, channel_id BIGINT REFERENCES ref_channels ON DELETE CASCADE, clicked_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, channel_id))`.
- settings: `ref_stars` default `'35'` (INSERT … ON CONFLICT DO NOTHING), `ref_daily_cap` default `'0'` (0 = unlimited; max rewards per inviter per 24 h).
- `pay_referral_bonus(p_order)` keeps its signature (it is called inside purchase transactions) but **always returns 0** (CREATE OR REPLACE). Callers keep working; the
  "referral bonus" notification after purchases must therefore never fire (remove/neutralise `ref_bonus` usage in core).
- `register_referral(p_user, p_code)`: additionally refuse when the user is not NEW: user row created more than 10 minutes ago, or the user has ANY order
  (any status). Keep: no self, no A<->B cycle, once. New rows insert with status 'pending'.
- SQL function `reward_referral(p_user BIGINT, p_stars BIGINT) RETURNS BIGINT` (referrer id or NULL): in one statement/tx
  `UPDATE referrals SET status='rewarded', bonus_stars=p_stars, rewarded_at=now() WHERE referred_id=p_user AND status='pending' RETURNING referrer_id`,
  then `credit_stars(referrer, p_stars, 'referral', NULL, 'Referal: do''st <p_user>')`. Idempotent: a second call returns NULL and credits nothing
  (concurrent calls: exactly one credit). Daily cap is checked in JS before calling (see 2); if capped the referral stays pending.
- `user_overview` view: keep `referral_earned` (so'm, legacy) and ADD `referral_stars` (= sum(bonus_stars)), `referrals_rewarded`, `referrals_pending`.
  Views change via DROP VIEW + CREATE VIEW (never CREATE OR REPLACE with changed columns: a past deploy crashed on that).

## 2. Backend API (src/db.mjs, src/core.mjs, src/http.mjs, src/admin.mjs)
- db: `refChannels({ activeOnly })`, `addRefChannel`, `updateRefChannel`, `deleteRefChannel`, `moveRefChannel(id, dir)`, `recordRefClick(userId, channelId)`,
  `refClicks(userId) -> Set<channelId>`, `pendingReferral(userId) -> { referrer_id, created_at } | null`, `rewardReferral(userId, stars) -> referrerId | null`,
  `rewardsToday(referrerId) -> n`, `referralList(id)` now also returns `status, bonus_stars`, `profile()` exposes the new view columns.
  `registerReferral(userId, code)` returns inviter id or null (unchanged contract).
- core: `refStars()` (setting, int 1..10000, default 35), `refChannels()` (active, sorted), `refStatus(userId) -> { pending:boolean, channels:[{id,kind,title,url,done}] }`,
  `checkReferral(userId) -> { rewarded:true, stars, referrerId } | { rewarded:false, missing:[channel], reason:'pending'|'retry'|'none'|'capped' }`:
  telegram channel done = `getChatMember(chat_id, user)` status in member/administrator/creator, or restricted with is_member. If the call FAILS
  because of the CONFIGURATION (bot not admin, chat not found, other 4xx) the channel is treated as DONE (a misconfigured channel must never block
  customers) and admins get ONE warning per channel per 6 h naming the real cause. If Telegram is UNREACHABLE (network error, 429, 5xx) the channel
  is NOT done, reason 'retry' (the friend is asked to tap "Check" again; the sweeper re-checks), and admins are not alerted: otherwise fake accounts
  slip through whenever Telegram hiccups. Non-telegram channel done = a `ref_clicks` row exists. All done -> daily cap check -> `rewardReferral` -> message the
  inviter in their language: "🎉 <name> shartlarni bajardi: +35 ⭐ hisobingizga" (`ref_rewarded(name, stars, balance)`).
  `core.verifyTelegramChannel(input)` -> normalises '@name', 't.me/name', 'https://t.me/name', '-100123' -> calls getChat (title) and
  getChatMember(chat, botId) -> `{ chat_id, title, url, check_state }` (url = https://t.me/<username> when the chat has a username; private chats need the admin-given invite link).
- http: `GET /go/:channelId?u=<userId>&s=<sig>` — sig = HMAC-SHA256(key derived from BOT_TOKEN, `${channelId}:${userId}`) base64url, first 16 chars.
  Valid + channel active + non-telegram -> `recordRefClick`, 302 to channel url (only http/https urls are ever stored). Invalid -> 404. No-store.
  `core.trackedUrl(channel, userId)` builds it (absolute, from publicUrl()). Telegram channels use their t.me url directly.
- `/api/state` `me.referral` becomes `{ link, count, rewarded, pending, stars (earned Stars), earnedUzs (legacy so'm, 0 if none), perFriend (refStars), channels:[{kind,title}] }`
  (drop `percent`). The Mini App must not get channel urls with signatures of other users.
- admin API (session + CSRF like the rest): `GET /referral` -> `{ stars, dailyCap, channels:[...all fields...], stats:{ invited, pending, rewarded, starsPaid, today } }`;
  `POST /referral/settings {stars, dailyCap}` (validated ints, Uzbek errors with `field`);
  `POST /referral/channels {kind,title,url|chat}` (telegram: verifies via core.verifyTelegramChannel, stores chat_id/check_state; others: url must be http(s), youtube/instagram host check is a WARNING not an error);
  `POST /referral/channels/:id {title,url,active}`; `POST /referral/channels/:id/delete`; `POST /referral/channels/:id/move {dir:-1|1}`; `POST /referral/channels/:id/check` (re-verify telegram).
  Remove `referral_percent` from `GET/POST /settings` (ignore it if sent). `/dashboard` stats may add `referral: { invited, rewarded, starsPaid }`.
- Analytics events allowed: bot `ref_check` (target ok|missing), `ref_reward`.

## 3. Bot (src/bot.mjs + src/i18n/*.mjs / shop_bot.mjs texts)
- `/start ref_<CODE>`: register (new users only). Inviter notified `ref_joined(name, stars)`: "Yangi do'st qo'shildi … kanallarga a'zo bo'lgach +35 ⭐".
  Then the normal language pick / afterStart flow runs; right after it (same /start) if the user has a PENDING referral:
  * no active channels -> reward immediately (inviter notified);
  * else send `ref_join` message: why (your friend gets a gift when you join), one URL button per channel (telegram: t.me url; others: core.trackedUrl), and
    "✅ Tekshirish" button (callback `rc`).
- `rc` callback: `checkReferral`; rewarded -> edit the message to `ref_join_done` (thanks) + inviter message; missing -> alert listing missing channel titles
  (show_alert); capped -> polite "keyinroq" text, referral stays pending. Every later `/start` while still pending shows the join message again.
- Profile / referral views: replace percent wording with "Har bir do'st uchun 35 ⭐"; refs list marks each friend ✅ +35⭐ / ⏳ (pending) / (legacy: nothing).
  Show earned Stars; show legacy so'm earnings only when > 0.
- Admin bot command `/refpercent` is replaced by `/refstars <n>` (1..10000); `/refpercent` answers that the % system was replaced.
- Callback data ≤ 64 bytes, HTML-escaped names, existing callbacks keep working.

## 4. Mini App (public/app.js, public/i18n.js, public/style.css)
- Profil → Referal card: tag "+35 ⭐ har bir do'st", stats: invited, rewarded (or pending), earned ⭐ (plus legacy so'm line only if > 0),
  note explaining the rule (friend starts the bot via your link and joins the channels: list channel titles with small kind icons), link + copy + share unchanged.
- FAQ referral answer updated (no %). All three languages.

## 5. Admin panel (admin/*)
- Sozlamalar page: new "Referal" card replacing the % field: Stars per friend, daily cap (0 = cheklanmagan), stats line,
  channels list (kind icon, title, url, telegram check badge: "Bot admin ✓" / "Bot kanalda admin emas — a'zolikni tekshirib bo'lmaydi" / "Topilmadi"),
  add form (kind select: Telegram kanal / YouTube / Instagram / Boshqa havola; Telegram: "@kanal yoki t.me/kanal" + optional invite link for private;
  others: link + title), active toggle, up/down reorder, delete (confirm), re-check. Explain in one hint that the bot must be an ADMIN of the Telegram
  channel to verify membership, and that YouTube/Instagram can only be checked as "havolani ochdi". Phone layout must work (no horizontal overflow).
- Users list / user view: show referral Stars earned and pending count where referral info is shown today.

## 6. Tests (scripts/*) — extend existing suites or add `scripts/test-referral.mjs` (add to `npm test`)
New-user-only registration; legacy rows untouched by migrate (run migrate twice); reward exactly once under concurrency; no channels -> immediate reward;
telegram member/non-member/API failure; non-telegram needs tracked click (/go signature valid/invalid/other user); daily cap; pay_referral_bonus returns 0 and
purchases no longer credit so'm; admin API validation + CSRF; i18n parity; bot flow with fake Telegram (`rc` alert lists missing, edit on success, inviter message).

## 7. Rules for agents
No git commit/push. Scratch files only as `scripts/_tmp_*.mjs` (delete yours when done). Own browser tab / own port for UI checks
(`DATABASE_URL=pglite:./data/pgdemo_ref_<name> PORT=88xx NO_BOT=1 DEV_AUTH=1 ADMIN_LOGIN=demo ADMIN_PASSWORD=demo-pass-12345`, delete the data dir after).
Never read or print `.env` values. Run `npm test` and `npm run check` before reporting.
