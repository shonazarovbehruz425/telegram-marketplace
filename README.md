# telegram-plugin-mmarketplace

Telegram bot + Mini App that sells the AI video plugins (20 products in `catalog.json`).

* Chat: /start, /catalog, /my - every product card sends its preview video; buy with Telegram Stars (invoice in chat) or by card transfer (receipt -> admin approves).
* Mini App: grid, search, categories, preview player, Stars checkout (`openInvoice`), card checkout, "my purchases", download / send-to-bot.
* Delivery: zip is sent to the buyer's chat (<=49 MB) and a per-order signed link `/dl/<token>` (7 days, 10 downloads, resumable) is always created; big files (LowPoly 451 MB, GeoGlobe 194 MB, ...) use the link.
* Security: Mini App API validates Telegram `initData` HMAC; invoices bind order id + user + amount in `pre_checkout_query`; downloads only for paid orders; seller kits and `-key` editions are never sold.

## Run
```
node scripts/prepare.mjs      # one-time: preview videos, posters, zips (data/)
start.cmd                     # or: node src/server.mjs
node scripts/set-url.mjs https://<your https host>   # Mini App needs public HTTPS (domain/VPS or any tunnel -> localhost:8787)
```
Admin: send `/claim <code>` (code is in `data/setup-code.txt` until used), then `/admin`.
Card payments: `/setcard Karta: 8600 .... \n Egasi: ...` (turns the button on). Prices: `/setprice <id> <stars> [so'm]`.

## Database (Neon Postgres)
Run `db/schema.sql` once in the Neon SQL editor, then set `DATABASE_URL` (Neon connection string) in `.env` / Render.
Local development without Neon: `DATABASE_URL=pglite:./data/pg`. Tests (embedded Postgres): `npm test`.
Profile (phone, balance, purchases) and the referral program live in the DB (see **Referral** below).

## Admin panel
`https://<host>/telegram-plugin` - login with `ADMIN_LOGIN` / `ADMIN_PASSWORD` (env, 10+ char password; without them the panel is disabled and returns 404).
Dashboard, users (search, balance, grant, block), orders (receipt review, refund, resend), products (prices, visibility), settings (card text, referral Stars + channels), broadcast.
Login brute-force guard: 5 failures lock an address for 15 min (the address is the LAST `X-Forwarded-For` entry - the one the platform proxy appended - or the socket address), and 40 failures from anywhere pause every login for 15 min.

## Products from the admin panel
Admin panel → Mahsulotlar: create products, edit every field, replace the plugin ZIP / sample video / poster, play the sample video, hide or delete (sold products can only be hidden).
Product data lives in the database (`catalog.json` only seeds missing products); uploaded files go to Cloudflare R2 (local `data/uploads` when R2 is not configured).
Files are uploaded straight from the browser to R2 (fast, no size limit through Render). That needs a CORS rule on the bucket (Cloudflare → R2 → bucket → Settings → CORS policy):
```json
[{"AllowedOrigins":["https://<your-service>.onrender.com"],"AllowedMethods":["PUT","GET","HEAD"],"AllowedHeaders":["*"],"MaxAgeSeconds":3600}]
```
Without the rule the panel automatically falls back to uploading through the server (works for smaller files).
Limits: ZIP ≤ 2 GB, sample video ≤ 50 MB (MP4/WebM, Telegram's upload limit), poster ≤ 3 MB.

## Catalog sections: Plaginlar / Dasturlar / AI obunalari
Every product belongs to a `section`: `plugin` (exactly as before), `program` (your own programs) or `ai` (AI subscriptions). Contract: `SECTIONS_SPEC.md`.
* **Delivery** per product: `file` (ZIP, like plugins; programs only), `account` (login + password; AI only), `link`, `text` (key / code / instruction).
  `unique` mode = every sale consumes ONE stock item the admin uploaded; `shared` mode = everybody gets the same link / text (unlimited).
* **Stock** (admin panel → Mahsulotlar → Zaxira, or `POST /telegram-plugin/api/products/<id>/stock { text }`): one item per line - `login:password`, `login|password|note` or `login<TAB>password`;
  links: `https://... | note`; texts: one per line, or blocks separated by a line containing only `---`. Max 500 entries per call, 2000 chars per field, duplicates are skipped.
* **Reservation**: a Stars / card order reserves its item at once for **30 minutes** (`core.STOCK_TTL_SEC`); the hold is taken again when it matters (Stars pre-checkout, card receipt upload). A customer holds **one** unpaid
  reservation at a time (a new one frees the older ones; their orders stay), so one account cannot park the shelf. A card receipt under review is held 24 h - for ONE receipt per customer; further receipts get 2 h.
  Cancel / reject / 2 h expiry frees an item again.
  Balance / Stars-wallet purchases and admin grants take an item atomically inside the paying transaction. If the money arrives but no item is left (reservation lapsed and was re-taken),
  Stars are refunded automatically through Telegram, the buyer and the admins are told, and the order is closed as `refunded` (if Telegram refuses, it is parked in `review` with its charge id).
* **Low stock**: admins get a Telegram message when a unique-stock product has 2 or fewer items left after a sale (never containing credentials); the dashboard lists them too.
* **Delivery messages** carrying credentials are sent with `protect_content` (no forwarding / saving). The Mini App can also show them on demand (`POST /api/item`, owner only, rate limited, `no-store`).

### STOCK_KEY (encryption of stock at rest)
`STOCK_KEY` (env, `sync: false` in `render.yaml`) seals every stock item and shared payload with AES-256-GCM (key = SHA-256(`stock:` + STOCK_KEY), random IV per value, stored as `v1:<iv>:<tag>:<ciphertext>`).
* Use 32+ random characters (`node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`). Set it BEFORE uploading real stock.
* A key shorter than 16 characters still works (so stock that is already sealed stays readable) but `GET /me` reports `stockKey.weak: true` and the boot log warns: it can be brute-forced offline from any ciphertext.
* **Never change or lose it**: items sealed with another key cannot be decrypted. Every sealed row carries a key id (`product_stock.kid`); rows and shared payloads the CURRENT key cannot open are **not for sale**
  (the product shows "Tugagan", every buy route answers `409 soldout` and nobody is charged), stay visible in the admin list as unreadable and can be deleted; `GET /me` → `stockKey.unreadableRows / unreadableShared`.
  Restoring the right key brings them back on the next boot (rows sealed before key ids existed are adopted automatically).
* Duplicate detection uses a **keyed** fingerprint (HMAC-SHA256 with a key derived from `STOCK_KEY`, prefix `h1:`); a stolen database cannot be used for a dictionary attack on weak passwords / keys. Older rows are rewritten on boot.
* Without `STOCK_KEY` the items are stored as plain JSON and the admin panel shows a persistent warning (`GET /me` → `stockKey.configured`). Stock stored before the key was set stays plain until you seal it:
  `GET /me` → `stockKey.plainRows / plainShared` count it, `POST /telegram-plugin/api/stock/seal` seals it in one go (needs a configured, non-weak key; only counts are returned / logged).
* The key, item contents and shared payloads are never logged, tracked, returned by list endpoints or put into admin notifications. "Reveal" in the admin panel is audited as `[stock] reveal <product> <id>` (no values).

### Upgrading an existing database
`db/schema.sql` and `migrate()` (run on every boot) carry the same idempotent statements: new `products` columns (all with defaults, existing products stay `plugin` / `file`), `orders.repeatable`, the `product_stock` table and the swap of
`orders_one_paid_per_product` to `... WHERE status = 'paid' AND NOT repeatable` (done in one transaction, a boot that finds the new index does nothing). No data is rewritten; Neon only needs the boot (or re-running `db/schema.sql`).

## Click payments (my.click.uz, SHOP API)
`src/click.mjs`. The customer picks **Click orqali** (Mini App pay sheet or the bot's product card); a `click` order in so'm is created
(unique stock is reserved) and my.click.uz opens. CLICK calls `POST /click/prepare` and `POST /click/complete` (form-urlencoded, MD5
`sign_string` checked with `CLICK_SECRET_KEY`, every SHOP API error code). Complete marks the CLICK row `completed` and the order `paid` in
ONE database transaction; delivery / refund are stored follow-ups (`click_transactions.followup`) retried every 2 minutes after a crash.

* Env (Render, `sync: false`): `CLICK_SERVICE_ID`, `CLICK_MERCHANT_ID`, `CLICK_SECRET_KEY` (all three switch Click on),
  `CLICK_MERCHANT_USER_ID` (Merchant API: automatic reversal, fiscal receipt), optional `CLICK_SPIC` (IKPU) + `CLICK_PACKAGE_CODE`
  (+ `CLICK_VAT_PERCENT`, `CLICK_TIN` or `CLICK_PINFL`) to send the OFD receipt, `CLICK_RETURN_URL` (default: the bot chat).
* In the CLICK cabinet set Prepare URL `<PUBLIC_URL>/click/prepare` and Complete URL `<PUBLIC_URL>/click/complete` (shown in
  admin panel → Sozlamalar → Click to'lov tizimi, with stats).
* Money arrived but the product cannot be given (sold out, already owned, order paid twice): CLICK still hears success; the payment is
  reversed through the Merchant API; a definite refusal / no Merchant API credits the customer's so'm balance; an unknown reversal outcome
  (timeout) is never retried automatically - admins are alerted to check by hand.
* Tests: `node scripts/test-click.mjs`.

## Reseller API (AI subscriptions on demand, +50 %) - temporary
`src/reseller.mjs`. Admin -> **AI reseller**: switch the feature on, pick supplier products ("Sotuvda"). Each picked product becomes an
`ai` product `rs-<id>` (delivery `text`, unique stock). Price = supplier cost (USDT) x USD rate (Central Bank, or a manual rate) x (1 +
markup, default 50 %), rounded up to 1 000 so'm; Stars = so'm / "1 Stars = N so'm" (default 200). Prices follow the supplier every 10 min.

* Nothing is bought in advance: the item is bought (POST `?action=order`, unique idempotent `external_order_id`) when the customer really
  pays - Stars pre-checkout, Click Prepare, so'm balance / Stars wallet purchase, card approval, admin gift - and stored as a sealed stock
  item, so delivery, "Xaridlarim", re-delivery and automatic refunds are the existing ones.
* A refused purchase -> the payment fails / is refunded automatically, admins alerted. An unknown outcome (timeout, 5xx, "processing") is
  `pending`: the same external id is asked again on every sync (never a second charge) and the item goes to stock when it arrives; after
  24 h admins are told. Pending purchases and bought-but-unsold items count toward the pool limit (default 2), so unpaid checkouts cannot
  drain the API balance.
* Env (Render, `sync: false`): `RESELLER_API_KEY` (+ optional `RESELLER_API_URL`). Tests: `node scripts/test-reseller.mjs`.
* **Removing it:** switch it off in the admin panel (all `rs-` products disappear at once). To delete the code: remove `src/reseller.mjs`,
  the `reseller` lines in `src/core.mjs` (`createReseller`, `isRs`, `readyStock`, `readyOrder`, the `reseller?.` checks in `product()`),
  `readyOrder` in `src/click.mjs`, `readyStock` in `src/http.mjs` / `src/bot.mjs`, the `/reseller` routes in `src/admin.mjs`, `resellerPage`
  in `admin/admin.js`, the two tables `reseller_products` / `reseller_orders` and `scripts/test-reseller.mjs`.

## Referral (35 Stars per invited friend)
The inviter gets **N Stars** (setting `ref_stars`, default **35**, 1-10000) into the **Stars wallet** for every friend who (1) starts the bot through the inviter's link (`/start ref_<CODE>`)
and (2) joined **every active channel** of the referral channel list. No active channel = the bonus is paid as soon as the friend starts the bot. Only NEW users count (user row at most 10 minutes
old and no order of any status; no self-invite, no A<->B cycle, one inviter per user). The old 10 % so'm commission is gone (old so'm bonuses stay in balances and history; `pay_referral_bonus()` always returns 0).

* **Channels** (admin panel -> Sozlamalar -> Referal, API `GET /referral`, `POST /referral/settings`, `POST /referral/channels[/:id[/delete|move|check]]`): Telegram channels are verified with `getChatMember`
  - **the bot must be an ADMIN of the channel**, otherwise membership cannot be read; such a channel (or a Telegram error / network failure) counts as done so customers are never blocked, and the admins get one warning per channel per 6 h.
  YouTube / Instagram / other links cannot be verified by API: the friend must open the link through our tracked redirect `GET /go/<channelId>?u=<userId>&s=<sig>` (sig = first 16 chars of HMAC-SHA256 keyed from `BOT_TOKEN`
  over `channelId:userId`, base64url); only http(s) links are stored. Needs a public `PUBLIC_URL`, otherwise those channels count as done.
* `ref_daily_cap` (default 0 = unlimited): most rewards one inviter can get per 24 h; a capped friend stays *pending* and is paid on a later check.
* Data: `referrals.status` (`legacy` = every row that existed before this feature, never paid in Stars; `pending`; `rewarded`), `bonus_stars`, `rewarded_at`; tables `ref_channels`, `ref_clicks`; SQL `reward_referral(user, stars)` pays exactly once
  (a second / concurrent call credits nothing). `db/schema.sql` and `migrate()` carry the same idempotent statements (existing rows become `legacy` once, the column default then flips to `pending`).
* Tests: `npm run test:referral` (migration of an old database, rewards, channels, `/go`, admin API).
