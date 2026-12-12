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

## Products from the admin panel
Admin panel → Mahsulotlar: create products, edit every field, replace the plugin ZIP / sample video / poster, play the sample video, hide or delete (sold products can only be hidden).
Product data lives in the database (`catalog.json` only seeds missing products); uploaded files go to Cloudflare R2 (local `data/uploads` when R2 is not configured).
Files are uploaded straight from the browser to R2 (fast, no size limit through Render). That needs a CORS rule on the bucket (Cloudflare → R2 → bucket → Settings → CORS policy):
```json
[{"AllowedOrigins":["https://<your-service>.onrender.com"],"AllowedMethods":["PUT","GET","HEAD"],"AllowedHeaders":["*"],"MaxAgeSeconds":3600}]
```
Without the rule the panel automatically falls back to uploading through the server (works for smaller files).
Limits: ZIP ≤ 2 GB, sample video ≤ 50 MB (MP4/WebM, Telegram's upload limit), poster ≤ 3 MB.
