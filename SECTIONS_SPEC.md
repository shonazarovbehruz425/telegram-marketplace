# SECTIONS_SPEC - "Dasturlar" and "AI obunalari" sections (shared contract)

This file is the single source of truth for every work-stream. Read it fully before touching code. Where it is silent, copy the
conventions of the existing code (read the surrounding code first). Where reality contradicts it, STOP and report the deviation
(do not silently invent a different design - other work-streams build on this contract).

## 0. Goal

The store (Telegram bot + Mini App + admin panel, Node 24, zero-dependency HTTP server, Postgres via `pg` / PGlite in dev) sells
AI video **plugins**. The owner now adds two more catalog sections:

1. **Plaginlar** (`plugin`) - exactly as today. Must keep working byte-for-byte the same (regression-free).
2. **Dasturlar** (`program`) - programs the owner built himself. Delivered as a downloadable file (ZIP/EXE inside ZIP, like plugins) or,
   alternatively, as a link or text/key.
3. **Sun'iy intellekt obunalari** (`ai`) - AI subscriptions. Delivery varies per product: an **account** (login + password),
   a **link**, or **other text** (key, code, instruction). Mostly each sale consumes ONE unique item from a stock the admin
   uploads; sometimes everybody gets the same link/text (**shared** mode).

Customers pick the section in the Mini App with 3 tabs under the "Katalog" title. Switching sections plays a **robot ("bot")
transition animation** during which the target section is fully loaded (data rendered + cover images preloaded). The bot gets a
section chooser. The admin panel manages all three sections, including a stock manager for subscriptions.

Non-negotiables: zero regressions for plugins; no new npm dependencies; everything customer-visible exists in **uz / en / ru**
(Uzbek is the default and the fallback); never log, track, echo in errors or send to admins any credential; HTML-escape all
dynamic text; mobile-first, works on weak phones (respect the existing `html.lite` mode and `prefers-reduced-motion`); admin
panel must be fully responsive (phone layout exists: slide-in menu, tables become cards - keep it working for new screens);
the Mini App stays neo-brutalism + liquid-glass (sun-yellow `--yellow`, `--ink`, `--mint`, fonts as in `public/style.css`).

## 1. Vocabulary / constants (`src/sections.mjs`, already created - import from it)

- `section`: `'plugin' | 'program' | 'ai'` (default `'plugin'`).
- `delivery`: `'file' | 'account' | 'link' | 'text'`. Allowed per section (`SECTION_DELIVERIES`): plugin `file`; program `file|link|text`;
  ai `account|link|text`.
- `stock_mode` (only when `delivery != 'file'`): `'unique'` (each sale consumes one stock item) | `'shared'` (one payload for everybody, unlimited).
- Item fields (`ITEM_FIELDS`): account `{login,password,note}`, link `{link,note}`, text `{text,note}`; required: account login+password, link link, text text.
  Max 2000 chars per field. Same shape for shared payloads.
- Repeatable: `isRepeatable(section, stockMode)` = `section === 'ai' && stockMode !== 'shared'` - a customer may buy the same AI product several times (each purchase = own order + own item).
  A SHARED AI product (one link / text for everybody) is one-per-customer like programs and plugins: a second purchase would only deliver the identical content.
- Double-tap guard: for repeatable products, `payWithBalance` / `payWithStarsBalance` take a per-(customer, product) advisory lock and refuse (`{ error: 'duplicate' }`, HTTP 409 `code: 'duplicate'`)
  a purchase from the same wallet (currency) made within 5 s of the previous one - that is the same tap, not a new purchase. Nothing is debited or reserved.
  Plugins/programs: one purchase per customer (as today).

## 2. Database (backend owns; `db/schema.sql` AND `migrate()` in `src/db.mjs` get the SAME statements; both idempotent)

```sql
ALTER TABLE products ADD COLUMN IF NOT EXISTS section      TEXT NOT NULL DEFAULT 'plugin' CHECK (section IN ('plugin','program','ai'));
ALTER TABLE products ADD COLUMN IF NOT EXISTS delivery     TEXT NOT NULL DEFAULT 'file'   CHECK (delivery IN ('file','account','link','text'));
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_mode   TEXT NOT NULL DEFAULT 'unique' CHECK (stock_mode IN ('unique','shared'));
ALTER TABLE products ADD COLUMN IF NOT EXISTS shared_data  TEXT;                 -- sealed JSON of item fields (shared mode)
ALTER TABLE products ADD COLUMN IF NOT EXISTS shared_enc   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS instructions TEXT;                 -- shown to the buyer together with the delivery (<= 2000)
ALTER TABLE products ADD COLUMN IF NOT EXISTS duration     TEXT;                 -- free text on the card, e.g. "1 oy" (<= 40)

CREATE TABLE IF NOT EXISTS product_stock (
  id BIGSERIAL PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  data TEXT NOT NULL,                      -- sealed JSON of item fields (see 4)
  enc BOOLEAN NOT NULL DEFAULT FALSE,
  fp TEXT NOT NULL,                        -- sha256 fingerprint of the plain fields -> duplicates are skipped
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','sold')),
  order_id BIGINT REFERENCES orders(id) ON DELETE SET NULL,
  reserved_until TIMESTAMPTZ,
  sold_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, fp)
);
CREATE INDEX IF NOT EXISTS product_stock_avail_idx ON product_stock (product_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS product_stock_order_uidx ON product_stock (order_id) WHERE order_id IS NOT NULL;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS repeatable BOOLEAN NOT NULL DEFAULT FALSE;
-- the "one purchase per customer" rule must not block repeatable (AI) products:
DROP INDEX IF EXISTS orders_one_paid_per_product;
CREATE UNIQUE INDEX IF NOT EXISTS orders_one_paid_per_product ON orders (user_id, product_id) WHERE status = 'paid' AND NOT repeatable;
```
The migration must be safe on an existing production DB (Neon) that already has data and the OLD index: no data loss, idempotent, works
when run on every boot, and does not break `user_overview` etc. (A previous deploy crashed on a view type change - be careful; test the
upgrade of an OLD schema: `git show HEAD:db/schema.sql` is the pre-change schema.) `deleted_products` tombstones keep working.
Existing products get `section='plugin', delivery='file'` automatically via defaults.

`catalog.json` seeds only plugins; it needs no change. The products cache in `db.mjs` (`cache.products`) already holds `SELECT *`, so the new columns appear automatically.

## 3. Stock lifecycle (exact rules; all state changes are atomic SQL, safe under concurrency - use `FOR UPDATE SKIP LOCKED` / single-statement updates / transactions)

Applies to products with `delivery != 'file'` and `stock_mode = 'unique'`.
- **available count** = rows with `status='available'` OR (`status='reserved'` AND `reserved_until < now()`). Expired reservations silently become available again.
- **reserve** (`db.reserveStock(orderId, productId, ttlSec)`): called when an order for such a product is CREATED or RENEWED (Stars invoice order, card order).
  If the order already holds a reservation, extend it. Otherwise take the oldest available row (`ORDER BY id`) -> `reserved`, `order_id`, `reserved_until = now()+ttl`.
  No row -> return `null` (caller throws `SOLD_OUT`). TTL = `ORDER_TTL_SEC + 300`.
- **sell**: when the order becomes paid (`db.markPaid`, `payWithBalance`, `payWithStarsBalance`, admin grant) the SAME transaction turns the order's reserved row into
  `sold` (`sold_at=now()`), or - for instant methods (balance / Stars wallet) and grants - atomically takes the oldest available row straight to `sold`.
  If no row can be obtained the transaction is rolled back and the caller gets `'soldout'` / `NO_STOCK` (see 5).
- **release**: orders that end `cancelled` / `rejected` / back to `awaiting_receipt`-after-reject / expired free their reservation immediately (`status='available'`, `order_id=NULL`).
  (`db.expireStale` and `db.setStatus` must do this.) A `refunded` order keeps its row `sold` (the buyer already saw the credentials).
- **shared mode**: no rows are consumed; `available` iff `shared_data` is set. Orders carry no stock row; delivery reads `products.shared_data`.
- Counts per product: `{available, reserved, sold}` (reserved = actively reserved, not expired). Kept in an **in-memory cache** inside `db.mjs`
  (refreshed on every stock mutation, in `reload()`, and by a 15 s interval so expiries show up) because `core.product()` is synchronous.
- Adding items (`db.addStock(productId, fieldsList)`): inserts, skipping duplicates by `(product_id, fp)`; returns `{added, duplicates}`.
- Deleting (`db.deleteStock(productId, stockId)`): only rows that are `available` (or reserved-but-expired). Sold rows are never deletable (audit).
- Deleting a PRODUCT: existing rules (blocked by paid/refunded/review orders) apply; its unsold stock rows are removed by cascade.

## 4. Secrets (`src/secrets.mjs`, backend creates)

`createSealer(keyString)` -> `{ configured: boolean, seal(obj) -> { data: string, enc: boolean }, open(data, enc) -> obj | null }`.
AES-256-GCM, key = SHA-256(`'stock:' + keyString`), random 12-byte IV, stored as `v1:<iv b64url>:<tag b64url>:<ct b64url>`. If no key configured:
`seal` stores plain JSON (`enc=false`) and `configured=false`. `open` of an `enc=true` row without the right key returns `null` (never throws).
The key comes from env `STOCK_KEY` (add it to the env allow-list in `src/server.mjs`, to `render.yaml` as `sync: false`, and document it in `README.md`).
Admin `/me` reports `stockKey: { configured }` and the admin panel shows a persistent warning when it is NOT configured and any non-file product exists
("parollar bazada ochiq matnda saqlanyapti"), and an error state for items that cannot be decrypted. Never log or return key material.

## 5. Core / db API (names are part of the contract)

`src/sections.mjs` pure helpers (backend may extend): `parseStockText(text, delivery) -> { items: [fields], invalid: [{ line, reason }] }`
- account: one per line, `login<sep>password[<sep>note]`; separator is `|` if the line contains `|`, else a TAB, else the FIRST `:` (password = everything after it); trim; both required.
- link: one URL per line (`http(s)://`), optional ` | note` after it.
- text: entries separated by a line containing only `---`; if the text has no `---`, every non-empty line is an entry. Optional note not supported for text blocks.
- ignore blank lines; cap 500 entries per call; each field <= 2000 chars; return `invalid` with 1-based line numbers and a short Uzbek reason.

`core.product(id)` (sync) returns everything it returns today PLUS:
`section, delivery, stockMode, duration, instructions, hasShared, repeatable, hasCover (poster present), stock ({available,reserved,sold} | null for file delivery),
listed, available, soldOut`.
- `available` = can be bought RIGHT NOW. plugin: exactly today's rule. program/file: active && file present (cover/preview optional). stock-based:
  active && (shared ? hasShared : stock.available > 0).
- `listed` = shown to customers. plugin: `listed === available` (unchanged). program/file: = available. stock-based: `active && configured` (shared: hasShared; unique: any stock row ever
  exists OR shared) so a sold-out subscription stays visible with a "Tugagan" badge. `soldOut = listed && !available`.
- For `program`/`ai`, `hasPreview` = a preview video exists (optional); the poster is `hasCover` (optional). Plugins keep needing both.
- `core.listedProducts(section?)` -> listed products sorted by `sort_order` (optionally filtered). `core.products()` keeps returning only `available` ones (compat).
- `core.coverUpload(p)` -> `{ photo: { path | buffer, filename } } | null` (the `files` argument for `sendPhoto`), `p.mediaVer` changes when the cover changes (used in file_id cache keys).
- Orders: `core.starsOrderFor(userId, productId)` and `core.cardOrderFor(...)` RESERVE stock for unique stock products and set `orders.repeatable` from the section;
  they throw `Object.assign(new Error('sold out'), { code: 'SOLD_OUT' })` when nothing is left. `core.owns(userId, productId)` is always false for repeatable products.
  Callers that checked "already owned" before creating an order must skip that check for repeatable products.
- `db.payWithBalance` / `db.payWithStarsBalance` additionally return `{ error: 'soldout' }`; they allocate + sell inside their transaction.
- `core.completeOrder(orderId, chargeId)` / `db.markPaid` on a stock product whose item cannot be obtained: transaction rolled back, then `core.completeOrder`
  (a) for `method='stars'`: refunds via Telegram `refundStarPayment`, sets the order `refunded`, tells the buyer (`t.nostock_refund`) and the admins,
  (b) always throws `Object.assign(new Error('no stock'), { code: 'NO_STOCK' })` so callers can react (bot `ap` callback, admin approve route, bot `successful_payment`).
- `core.deliver(order, opts)` - see 6. `core.finishBalancePurchase(r)` unchanged in shape.
- After a sale of a unique-stock product, if `available <= 2` notify admins (`core.notifyAdmins`, Uzbek): low stock / sold out. Never include credentials.
- Admin helper: `core.stockSummary()` -> `[{ id, name, section, available, reserved, sold }]` for stock-based unique products (used by dashboard).

## 6. Delivery (`core.deliver`) by `delivery`

- `file`: today's behaviour (document upload / `/dl/<token>` link, `editMessageMedia` for the purchases list). Text depends on section: plugin -> today's `t.deliver`;
  program -> new `t.deliver_program` (same facts, WITHOUT the plugin INSTALL.md steps; shows `instructions` if set).
- `account | link | text` (unique or shared): one text message (or `editMessageText` when `opts.edit`) built from `t.deliver_item(...)`: product name, duration, payment ID,
  then the fields (`<code>` for login / password / link text / key so a tap copies), the `note`, the product `instructions` in a `<blockquote>`, and a short warning not to share.
  Sent with `protect_content: true` (no forwarding/saving). Buttons: purchases + catalog (like today). Marks `delivered`. Re-delivery returns the SAME item (the one bound to the order).
  If the sealed item cannot be decrypted: do not send garbage; tell the buyer the admin will send it, notify admins ("kalit mos kelmadi"), `delivered=false`.
- All dynamic values HTML-escaped; message must stay < 4000 chars (truncate `instructions`, never the credentials).
- New server-side i18n keys go to `src/i18n/shop_core.mjs` (`{ uz:{...}, en:{...}, ru:{...} }`, all three languages for every key).

## 7. Mini App server API (`src/http.mjs`, backend)

- `GET /api/state`: `products` = `core.listedProducts()` (all sections). Each product view =
  `{ id, name, category, version, tagline, description, features, price_stars, price_uzs, size,
     section, delivery, stockMode, duration, repeatable, soldOut, stock (number | null; only unique stock mode, else null),
     video: '/media/<id>.mp4?v=..' | '' (only if a preview video exists), poster: '/media/<id>.jpg?v=..' | '' (only if a cover exists),
     aspect, format, owned, orderId (latest paid order), purchases: [{ orderId, ts }] (repeatable only, newest first, <= 20) }`.
  Plugins: `video` and `poster` always present exactly as today. Never put credentials, `instructions` or shared data in the state.
  Add a `sections` summary is NOT needed (the client counts).
- `/media/<id>.(mp4|jpg)` must serve for LISTED products (not only `available`) and 404 when that asset does not exist.
- `POST /api/item { orderId }` -> `200 { ok, kind: 'account'|'link'|'text', fields: { login, password, link, text, note }, instructions, duration, product: { id, name }, ts }`.
  Only for the order's owner, `status='paid'`, stock-based product. `Cache-Control: no-store`. Rate limit ~30/min/user. 404 for anything else (do not leak existence). Decrypt failure -> 409 `code:'unreadable'`.
- `POST /api/buy/stars|card|balance|wallet`: handle `SOLD_OUT`/`'soldout'` -> `409 { error: t.e_soldout, code: 'soldout' }`; skip the "already owned" check for repeatable products.
- `POST /api/send` works for every kind (calls `core.deliver`); `POST /api/download` only for `delivery='file'` (others -> 400).
- `POST /api/track` allow-list adds: `section`, `item_view`, `item_copy`.
- State `sig` (polling) must change when stock/soldOut changes.

## 8. Admin API (`src/admin.mjs`, backend; all under `/telegram-plugin/api`, same auth/CSRF rules as today)

- `GET /products` rows gain: `section, delivery, stock_mode, duration, instructions, has_shared, stock: { available, reserved, sold } | null, soldOut, listed, hasCover, hasPreview`.
  Never returns shared data or stock contents.
- `POST /products` (create) and `POST /products/:id` (edit) accept the new fields: `section, delivery, stock_mode, duration, instructions, shared: { login, password, link, text, note }`.
  Validation (Uzbek errors, `field` set like today): section/delivery combination allowed; `delivery='file'` for program requires a package like plugins (preview/poster OPTIONAL for program and ai;
  still REQUIRED for plugin exactly as today); stock-based requires `delivery` and, for `shared`, a valid shared payload on create; `version` optional for program, hidden/optional for ai (store '' -> default);
  `format/aspect` only meaningful for plugin; `duration` <= 40, `instructions` <= 2000. Changing `section`/`delivery` of a product that has paid orders or (when changing kind) stock rows -> 409 with a clear message.
  Switching `stock_mode` unique<->shared allowed only when it has no sold rows. Editing `shared` replaces the payload (omit = keep).
- `GET /products/:id/stock?status=all|available|reserved|sold&page=1` -> `{ counts: {available,reserved,sold,total}, items: [{ id, status, preview (safe masked string), note, created_at, sold_at, order: { id, public_id } | null, buyer: { id, name, username } | null, unreadable: bool }], total, page, per }` (25/page, newest first).
- `POST /products/:id/stock { text }` -> bulk add using `parseStockText` for the product's delivery -> `{ ok, added, duplicates, invalid: [{ line, reason }] }`. Product must be stock-based + `unique`. Max 500 entries.
- `POST /products/:id/stock/:sid/delete` -> 200 or 409 (sold / not found).
- `POST /products/:id/stock/:sid/reveal` -> `{ fields }` (admin only; audited: `console.log('[stock] reveal', productId, sid)` WITHOUT values).
- `GET /me` adds `stockKey: { configured }`.
- `GET /dashboard` `stats` adds `lowStock: [{ id, name, available }]` (active unique-stock products with available <= 2), `sections: { plugin: n, program: n, ai: n }` (listed product counts).
- `POST /users/:id/grant` and `/orders/:id/approve` work for every kind (grant of a stock product takes one item; NO_STOCK -> 409 `Zaxira tugagan`).
- Analytics (`db.analytics`) adds `sections: [{ id, sessions }]` = distinct sessions that emitted `section` events per target (`plugin|program|ai`), and each `products[]` row gains `section`.

## 9. Bot UX (`src/bot.mjs` + `src/i18n/shop_bot.mjs`; bot work-stream)

- Home "Katalog" button and `/catalog` open a **section chooser** (3 buttons with emoji + counts of listed products: "🧩 Plaginlar (N)", "💻 Dasturlar (N)", "🤖 AI obunalar (N)" - texts per language), then the existing paged list for that section.
  Plugins' list/cards/flows stay as they are. OLD callback data in old chat messages (`pg:N`, `pg:N:ret`, `p:id`, ...) MUST keep working (`pg:N` = plugin list). Back buttons return to the right screen (chooser / section list / product).
- Section lists show listed products of that section: available = green button with price, soldOut = red "Tugagan"; inactive/unconfigured are hidden (plugins keep today's behaviour of red "sotuvda yo'q").
- Product card for `program` / `ai`: if a preview video exists send it like plugins; else if a cover exists `sendPhoto` (cache `file_id` like videos, key includes `p.mediaVer`); else plain text. Caption: name, duration, delivery type, tagline, description, features, price (Stars + so'm), stock line "Qoldi: N" only when `stock <= 5`.
  Buttons: same payment buttons as plugins (Stars, Stars-wallet, balance, card, open Mini App); sold out -> no pay buttons, a "Tugagan" line. For repeatable products paid buttons stay visible even if already bought, plus "Ma'lumotlarim" (re-sends the last delivery).
- Catch `SOLD_OUT` from `core.starsOrderFor/cardOrderFor`, `'soldout'` from balance/wallet purchases -> `answerCallbackQuery` alert `t.a_soldout`. Catch `NO_STOCK` in `successful_payment`, the admin `ap` callback and anywhere else `completeOrder` is called (admin gets `Zaxira tugagan`).
- "Xaridlarim" lists every paid order (repeatable products once per order, with date); tapping re-delivers that order (`dm:`).
- `/start` deep links `p_<id>` keep working for any section. New i18n keys go to `src/i18n/shop_bot.mjs` (uz/en/ru for every key).
- Track nothing sensitive. Admin help text gets nothing new except (optional) `/stock <product_id>` -> counts.

## 10. Mini App UX (`public/*`; Mini App work-stream)

**Catalog tabs.** Under the "Katalog" heading + count, above the search: a sticky-feeling segmented control with 3 tabs: Plaginlar / Dasturlar / AI obunalar (en: Plugins / Programs / AI Subscriptions;
ru: Плагины / Программы / ИИ-подписки; compact labels fit 375 px; each with a small icon and a count badge), a sliding indicator, section accent colours from the existing palette.
Default = Plaginlar; the last choice is remembered (`localStorage 'sec'`), but a deep link to a product (`?p=`) opens normally. Search + chips operate inside the current section
(plugins: existing kind/category chips + Long marquee + shorts grid exactly as today; program/ai: category chips only, a 2-column grid of cards). Empty section = friendly empty state ("Tez orada" + robot), never a blank screen.
If the search finds nothing in this section but other sections have matches, show "Boshqa bo'limlarda N ta natija" with a tap to switch.
Cards: program = cover (or generated gradient/emoji cover when none) + name + price + category/version; ai = cover/brand-initial tile + name + duration chip + delivery chip (Akkaunt / Havola / Kod) + price + "Qoldi: N" when <= 5 or a "Tugagan" ribbon (not tappable to buy, page still opens).
Plugin cards unchanged. Autoplay previews only for cards that have a video.

**Product page.** plugin: unchanged. program: like plugin but the player only if a video exists, else the cover image; owned -> "Yuklab olish" / "Botga yuborish" (file) or the delivery card (link/text).
ai: cover, title, chips (duration, delivery kind, stock), tagline, features, description, price/buy bar (disabled "Tugagan" when soldOut; buying again allowed when owned).
When the customer has purchases of a stock-based product: a "Ma'lumotlarim" list, one card per purchase (newest first): a **Ko'rsatish** button fetches `POST /api/item` on demand (never preloaded), shows login/password/link/text/note with
per-field copy buttons, shows `instructions`, auto-hides after 60 s and when the page closes; password masked until revealed; track `item_view` / `item_copy`; "Botga yuborish" re-sends through the bot.
Payment sheet / top-up / promo unchanged; handle `409 soldout` with a clear message and refresh.

**"Xaridlarim"** lists purchased items of all sections (section badge; repeatable shows `×N`).

**Robot transition.** Whenever the section tab changes (all 6 directions; the 1->2 case is the headline) play the robot animation: module `public/botfx.js` (animation work-stream, ES module or classic script exposing
`window.BotFX`), consumed by `app.js`:
```
BotFX.run({ dir: 1|-1, toLabel: 'Dasturlar', color: '<css color>', texts: { loading: '...', done: '...' },
            load: async (progress /* (done,total)=>void */) => {...},   // renders the target section into a detached/hidden buffer, preloads + decodes its cover images; reports real progress
            swap: () => {...},                                            // called while the screen is fully covered: puts the new section into the DOM
          }) -> Promise<void>                                              // resolves after the reveal finished
```
Timing: curtain+robot in ~280 ms, minimum total ~900 ms, the swap happens only when `load()` has resolved (max wait 4 s, then proceed anyway), reveal ~350 ms. Only `transform`/`opacity` animations; a lite/low-end
variant (`html.lite`) and `prefers-reduced-motion` variant (no motion, quick cross-fade, still waits for `load`). The robot is an SVG character in the app style (yellow body, ink outline, antenna with the bolt logo, blinking eyes,
waving arm), carrying a progress bar driven by the real `progress` callback, with the localized "Dasturlar yuklanmoqda…" caption. Taps during the animation are ignored; a second tab tap while running queues the latest target. No layout shift, no scroll jump (scroll resets to the section top at swap).
Also prefetch (idle time) the cover images of the other sections after the first render so later switches are instant.

## 11. Admin UI (`admin/*`; admin work-stream)

- **Mahsulotlar** page: segmented tabs **Plaginlar / Dasturlar / AI obunalar** with counts; "Yangi" creates in the current section (section preselected, locked for the form's section-specific fields); the existing kind/category filters apply to plugins, categories to the others;
  search works inside the tab. Cards show a section badge; stock-based cards show `Zaxira: N` (red at 0, amber at <=2) + sold count and a **Zaxira** button.
- **Editor** adapts to the section: plugin = today's form untouched. program: name, id, category, version(optional), tagline, description, features, prices, active; delivery selector (Fayl / Havola / Matn-kalit);
  for `file` the package upload (same uploader/progress/checks as plugins), optional preview video + cover image; for link/text either shared payload or unique stock. ai: delivery selector (Akkaunt / Havola / Boshqa matn), mode (Har biriga alohida / Hammaga bir xil),
  duration, category (datalist of existing ones), optional cover image, instructions, shared payload fields when shared. Unsaved-changes guard and error display exactly like the existing editor. Changing section/delivery of a sold product is blocked with the server message.
- **Zaxira manager** (modal/drawer from the card or the editor): counters (available / reserved / sold), a bulk-add textarea with a format hint for the product's delivery kind (examples), live parsing preview (valid N, invalid lines with reasons) before saving, result toast
  (added / duplicates / invalid), paginated list with status filter chips, masked preview + "Ko'rsatish" (reveal, auto re-mask after 30 s) + copy, delete for unsold items, buyer + order link for sold items. Works on phones.
- **Dashboard**: a "Zaxira kam / tugagan" alert card (from `stats.lowStock`) linking to the stock manager; listed counts per section.
- **Analitika**: a "Bo'limlar" card (share of sessions per section) from `analytics.sections`; plugin table gains a section column.
- Banner when `stockKey.configured === false` and any non-file product exists (see 4). Everything responsive (<=720 px cards, no horizontal overflow on any page, 16 px inputs).
- Admin copy stays Uzbek.

## 12. i18n rules

- Server/bot: new keys only in `src/i18n/shop_core.mjs` (backend) / `src/i18n/shop_bot.mjs` (bot). Every key in uz, en and ru. Functions take raw values and escape internally (see `src/i18n/uz.mjs`).
- Mini App: `public/i18n.js` (`window.I18N`), every key in all three languages; category names remain free text.
- Product texts (name/tagline/description) stay as the admin typed them (single language) - out of scope.

## 13. Dev recipe

```
# seed demo data into YOUR OWN dir and run YOUR OWN server (pick the name/port from your task)
sed 's#pgdemo#pgdemo_NAME#' scripts/seed-demo.mjs > scripts/_seed_NAME.mjs && node scripts/_seed_NAME.mjs && rm scripts/_seed_NAME.mjs
(DATABASE_URL=pglite:./data/pgdemo_NAME PORT=PORT NO_BOT=1 DEV_AUTH=1 ADMIN_LOGIN=demo ADMIN_PASSWORD=demo-pass-12345 STOCK_KEY=dev-stock-key-123456 timeout 3000 node src/server.mjs > /tmp/NAME.log 2>&1 &)
# Mini App: http://localhost:PORT/?dev=<any telegram id>   (first visit shows the language picker; pick one)
# Admin:    http://localhost:PORT/telegram-plugin  login demo / demo-pass-12345
# tests:    npm test   (db + bot + admin suites; in-memory PGlite; ~1 min)
```
Browser: use the `mcp__Claude_Browser__*` tools; open YOUR OWN tab (`tabs_create`) and pass `tabId` on every call (other agents use the same pane). Test phone layouts with `resize_window` (mobile preset 375x812) on YOUR tab and reset it to `desktop` when done.
Do not `git commit`/`git push`/`git checkout`/`git stash` (the orchestrator commits). Never run `rm -rf` on shared paths; leave temp data dirs / scripts for the orchestrator (a safety hook may block removals - do not work around it).
Edit shared files with small anchored `Edit` calls (re-read the region right before), never overwrite a whole file you do not own. Syntax-check with `node --check`.

## 14. Ownership (strict) and reporting

| Work-stream | Files it may edit |
|---|---|
| backend | `db/schema.sql`, `src/db.mjs`, `src/core.mjs`, `src/http.mjs`, `src/admin.mjs`, `src/server.mjs`, `src/secrets.mjs`, `src/sections.mjs`, `src/i18n/shop_core.mjs`, `render.yaml`, `README.md` |
| anim | `public/botfx.js`, `public/botfx.css` (new), `public/_botfx_demo.html` (temporary demo page) |
| bot | `src/bot.mjs`, `src/i18n/shop_bot.mjs` |
| miniapp | `public/index.html`, `public/app.js`, `public/style.css`, `public/i18n.js` (+ may include `botfx.*` via `<script>/<link>` tags) |
| adminui | `admin/index.html`, `admin/admin.js`, `admin/admin.css` |
| tests (later) | `scripts/*`, `package.json` |

If you need a change in a file you do not own, do NOT make it: describe it precisely in `needs`.
Final answer of every work-stream: `{ summary, filesChanged[], deviations[] (from this contract, with reasons), needs[] (for other owners), openIssues[] }`.
