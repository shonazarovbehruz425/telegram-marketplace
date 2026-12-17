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
Profile (phone, balance, purchases) and referral program live in the DB; referral bonus % is `settings.referral_percent` (`/setref` in the bot).

## Admin panel
`https://<host>/telegram-plugin` - login with `ADMIN_LOGIN` / `ADMIN_PASSWORD` (env, 10+ char password; without them the panel is disabled and returns 404).
Dashboard, users (search, balance, grant, block), orders (receipt review, refund, resend), products (prices, visibility), settings (card text, referral %), broadcast.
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
