import crypto from 'node:crypto';

// Postgres data layer. Hot read-mostly tables (products, settings, file cache, admin ids) are mirrored in memory
// (write-through) so the sync helpers used while building keyboards stay cheap. Everything else is async.
import { isLang, fromTelegram } from './i18n.mjs';
import { createSealer } from './secrets.mjs';
import { isRepeatable, cleanItemFields, ITEM_REQUIRED } from './sections.mjs';

// Reserved stock of a customer's receipt that waits for the admin (card orders in "review") is held for a day, not for the 2 h payment window.
export const STOCK_REVIEW_HOLD_SEC = 24 * 3600;
const STOCK_ZERO = Object.freeze({ available: 0, reserved: 0, sold: 0, total: 0 });
const noStock = () => Object.assign(new Error('no stock'), { code: 'NO_STOCK' });
// A reservation taken for an UNPAID order that already holds a stock item is capped per customer; a card receipt waiting for the admin
// keeps its item for a day, but only ONE such long hold per customer (a second receipt gets the short hold below).
export const STOCK_REVIEW_SHORT_SEC = 2 * 3600;
// rows nobody holds: free ones + reservations that ran out (p = optional table alias prefix, e.g. 's.')
const stockFree = (p = '') => `(${p}status = 'available' OR (${p}status = 'reserved' AND (${p}reserved_until IS NULL OR ${p}reserved_until < now())))`;
const fpInput = (delivery, fields) => [delivery, ...ITEM_REQUIRED[delivery].map((k) => fields[k] ?? '')].join('\u0000');

const promoRow = (r) => ({
  id: Number(r.id), code: r.code, stars: Number(r.stars), uzs: Number(r.uzs), max_uses: r.max_uses === null ? null : Number(r.max_uses),
  used_count: Number(r.used_count), audience: r.audience, allowed_ids: (r.allowed_ids || []).map(Number),
  starts_at: r.starts === null || r.starts === undefined ? null : Number(r.starts), expires_at: r.expires === null || r.expires === undefined ? null : Number(r.expires),
  active: !!r.active, note: r.note || '', created_at: Number(r.created),
});

const refChannelRow = (r) => ({
  id: Number(r.id), kind: r.kind, title: r.title, url: r.url, chat_id: r.chat_id || null, active: !!r.active,
  sort_order: Number(r.sort_order) || 0, check_state: r.check_state, created_at: Math.floor(new Date(r.created_at).getTime() / 1000),
});

// automatic broadcasts: times travel as epoch ms (the scheduler compares numbers; ISO strings in, so a claim matches to the millisecond)
const SCHED_COLS = `id, title, enabled, text, buttons, seg, silent, media, schedule, last_result, runs,
  (extract(epoch from next_run_at) * 1000)::bigint AS next_ms, (extract(epoch from slot_at) * 1000)::bigint AS slot_ms,
  (extract(epoch from last_run_at) * 1000)::bigint AS last_ms, (extract(epoch from created_at) * 1000)::bigint AS created_ms`;
const msOrNull = (v) => (v === null || v === undefined ? null : Number(v));
const isoOrNull = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());
const schedRow = (r) => r && ({
  id: Number(r.id), title: r.title, enabled: !!r.enabled, text: r.text, buttons: r.buttons || [], seg: r.seg, silent: !!r.silent, media: r.media || null,
  schedule: r.schedule, nextRunAt: msOrNull(r.next_ms), slotAt: msOrNull(r.slot_ms), lastRunAt: msOrNull(r.last_ms), lastResult: r.last_result || null,
  runs: Number(r.runs) || 0, createdAt: msOrNull(r.created_ms),
});

// opts.stockKey = env STOCK_KEY: seals stock items / shared payloads (see src/secrets.mjs). Without it they are stored as plain JSON.
export async function createDb(conn, opts = {}) {
  const { query, tx } = conn;
  const now = () => Math.floor(Date.now() / 1000);
  const sealer = createSealer(opts.stockKey);
  // "readable" = the row can be opened with the CURRENT key (plain rows always; sealed rows when they carry this key's id). Rows sealed with
  // another / lost key are never sold: the customer would pay for something that cannot be delivered. (kid is hex: safe to inline.)
  const readable = (p = '') => (sealer.configured ? `(${p}enc = FALSE OR ${p}kid = '${sealer.kid}')` : `${p}enc = FALSE`);
  // rows a buyer can take right now
  const stockAvail = (p = '') => `(${stockFree(p)} AND ${readable(p)})`;
  const cache = { products: new Map(), settings: new Map(), files: new Map(), admins: new Set(), stock: new Map(), unread: new Map(), sharedOk: new Map() };

  // ---- stock counters (in memory: core.product() is synchronous). Coalesced so a burst of purchases costs one query, not one each. ----
  let stockRun = null; let stockAgain = false;
  function refreshStock() {
    if (stockRun) { stockAgain = true; return stockRun; }
    stockRun = (async () => {
      try {
        do {
          stockAgain = false;
          const rows = await query(`SELECT product_id,
            count(*) FILTER (WHERE ${stockAvail()}) AS available,
            count(*) FILTER (WHERE status = 'reserved' AND reserved_until >= now()) AS reserved,
            count(*) FILTER (WHERE status = 'sold') AS sold, count(*) AS total,
            count(*) FILTER (WHERE ${stockFree()} AND NOT ${readable()}) AS unreadable
            FROM product_stock GROUP BY product_id`);
          cache.stock = new Map(rows.map((r) => [r.product_id, { available: Number(r.available), reserved: Number(r.reserved), sold: Number(r.sold), total: Number(r.total) }]));
          cache.unread = new Map(rows.filter((r) => Number(r.unreadable) > 0).map((r) => [r.product_id, Number(r.unreadable)]));
        } while (stockAgain);
      } finally { stockRun = null; }
    })();
    return stockRun;
  }
  const touchStock = () => refreshStock().catch((e) => console.error('[stock refresh]', e.message));
  // a product whose sales consume one stock row each
  const needsStock = (row) => !!row && !!row.delivery && row.delivery !== 'file' && row.stock_mode === 'unique';
  // AI products with their own item per sale (not a shared payload) may be bought again; see sections.isRepeatable
  const isRepeatableProduct = (productId) => { const r = cache.products.get(productId); return !!r && isRepeatable(r.section, r.stock_mode); };
  // Double-tap guard for repeatable wallet purchases. The one-paid-order unique index does not cover them, so inside the buying
  // transaction (after a per-customer+product advisory lock) a purchase of the same product from the same wallet (currency) within
  // REBUY_GUARD_SEC is the same tap.
  const REBUY_GUARD_SEC = 5;
  // the body of markPaid, inside a caller's transaction (st.stocked tells the caller to refresh the stock counters)
  async function paidInTx(q, id, chargeId, st) {
    const r = await q(`UPDATE orders SET status = 'paid', paid_at = now(), charge_id = COALESCE($2, charge_id) WHERE id = $1 AND status <> 'paid' RETURNING *`, [id, chargeId || null]);
    if (!r.length) return { transitioned: false, bonus: 0, referrerId: null };
    if (needsStock(cache.products.get(r[0].product_id))) {
      st.stocked = true;
      if (!(await takeStock(q, id, r[0].product_id))) throw noStock();
    }
    const bonus = Number((await q('SELECT pay_referral_bonus($1) AS b', [id]))[0].b) || 0;
    const referrerId = bonus > 0 ? (await q('SELECT referred_by FROM users WHERE telegram_id = $1', [r[0].user_id]))[0].referred_by : null;
    if (r[0].method !== 'grant') await q(`INSERT INTO events (user_id, src, name, target) VALUES ($1, 'srv', 'paid', $2)`, [r[0].user_id, r[0].product_id]);
    return { transitioned: true, bonus, referrerId, order: r[0] };
  }
  const duplicateTap = () => Object.assign(new Error('duplicate purchase'), { code: 'DUPLICATE' });
  async function guardRebuy(q, userId, productId, currency) {
    await q('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`rebuy:${userId}:${productId}`]);
    const recent = await q(`SELECT 1 FROM orders WHERE user_id = $1 AND product_id = $2 AND status = 'paid' AND method = 'balance' AND currency = $4
      AND paid_at > now() - make_interval(secs => $3) LIMIT 1`, [userId, productId, REBUY_GUARD_SEC, currency]);
    if (recent.length) throw duplicateTap();
  }

  async function reload() {
    cache.products = new Map((await query('SELECT * FROM products')).map((r) => [r.id, r]));
    cache.settings = new Map((await query('SELECT k, v FROM settings')).map((r) => [r.k, r.v]));
    cache.files = new Map((await query('SELECT k, file_id FROM file_cache')).map((r) => [r.k, r.file_id]));
    cache.admins = new Set((await query('SELECT telegram_id FROM users WHERE is_admin')).map((r) => r.telegram_id));
    // shared payloads that cannot be opened with the current key: the product is not for sale until the key is back
    cache.sharedOk = new Map([...cache.products.values()].filter((p) => p.shared_data).map((p) => [p.id, !!sealer.open(p.shared_data, p.shared_enc)]));
    await refreshStock();
  }

  // Same statements as the migration block in db/schema.sql, so an already-provisioned database upgrades itself on boot.
  async function migrate() {
    await query(`CREATE OR REPLACE FUNCTION gen_public_id() RETURNS TEXT LANGUAGE plpgsql AS $$
      DECLARE chars TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; s TEXT := ''; i INT;
      BEGIN FOR i IN 1..8 LOOP s := s || substr(chars, 1 + floor(random() * 32)::INT, 1); END LOOP; RETURN 'P-' || s; END $$`);
    await query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS public_id TEXT');
    await query('UPDATE orders SET public_id = gen_public_id() WHERE public_id IS NULL');
    await query('ALTER TABLE orders ALTER COLUMN public_id SET DEFAULT gen_public_id()');
    await query('ALTER TABLE orders ALTER COLUMN public_id SET NOT NULL');
    await query('CREATE UNIQUE INDEX IF NOT EXISTS orders_public_id_uidx ON orders (public_id)');
    await query(`DO $$
      DECLARE c RECORD;
      BEGIN
        FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'orders'::regclass AND contype = 'c'
                 AND pg_get_constraintdef(oid) LIKE '%awaiting_receipt%' AND pg_get_constraintdef(oid) NOT LIKE '%cancelled%'
        LOOP EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', c.conname); END LOOP;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'orders'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%cancelled%') THEN
          ALTER TABLE orders ADD CONSTRAINT orders_status_check
            CHECK (status IN ('pending','awaiting_receipt','review','paid','rejected','refunded','cancelled'));
        END IF;
      END $$`);
    for (const col of [
      'category TEXT', 'version TEXT', 'tagline TEXT', 'description TEXT', 'features JSONB', 'sort_order INTEGER NOT NULL DEFAULT 0',
      'pkg_key TEXT', 'pkg_size BIGINT', 'pkg_sha256 TEXT', 'pkg_name TEXT', 'preview_key TEXT', 'preview_size BIGINT', 'poster_key TEXT',
      'aspect REAL', 'format TEXT', 'custom BOOLEAN NOT NULL DEFAULT FALSE', 'updated_at TIMESTAMPTZ NOT NULL DEFAULT now()',
    ]) await query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS ${col}`);

    // ---- Stars wallet (same as db/schema.sql) ----
    await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS balance_stars BIGINT NOT NULL DEFAULT 0');
    await query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'users_stars_nonneg') THEN
        ALTER TABLE users ADD CONSTRAINT users_stars_nonneg CHECK (balance_stars >= 0);
      END IF; END $$`);
    await query(`ALTER TABLE balance_tx ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'UZS'`);
    await query('ALTER TABLE balance_tx ADD COLUMN IF NOT EXISTS charge_id TEXT');
    await query('CREATE UNIQUE INDEX IF NOT EXISTS balance_tx_charge_uidx ON balance_tx (charge_id) WHERE charge_id IS NOT NULL');
    await query('CREATE INDEX IF NOT EXISTS balance_tx_cur_idx ON balance_tx (currency, type)');
    await query(`CREATE OR REPLACE FUNCTION credit_stars(
      p_user BIGINT, p_delta BIGINT, p_type TEXT, p_order BIGINT DEFAULT NULL, p_note TEXT DEFAULT NULL, p_charge TEXT DEFAULT NULL
    ) RETURNS BIGINT LANGUAGE plpgsql AS $$
    DECLARE v_new BIGINT;
    BEGIN
      UPDATE users SET balance_stars = balance_stars + p_delta, updated_at = now()
       WHERE telegram_id = p_user AND balance_stars + p_delta >= 0
       RETURNING balance_stars INTO v_new;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'insufficient stars or unknown user %', p_user USING ERRCODE = 'P0001';
      END IF;
      INSERT INTO balance_tx (user_id, delta, balance_after, type, order_id, note, currency, charge_id)
      VALUES (p_user, p_delta, v_new, p_type, p_order, p_note, 'XTR', p_charge);
      RETURN v_new;
    END $$`);
    // ---- analytics: what customers do (Mini App screens / taps, bot buttons, server-side purchases) ----
    await query(`CREATE TABLE IF NOT EXISTS events (
      id BIGSERIAL PRIMARY KEY, ts TIMESTAMPTZ NOT NULL DEFAULT now(), user_id BIGINT, sid TEXT,
      src TEXT NOT NULL DEFAULT 'app', name TEXT NOT NULL, target TEXT NOT NULL DEFAULT '')`);
    // slim on purpose (Neon's free plan has 0.5 GB): one time index, a tiny index for purchases, nothing else; 20 days are kept
    await query('CREATE INDEX IF NOT EXISTS events_ts_idx ON events (ts)');
    await query(`CREATE INDEX IF NOT EXISTS events_paid_idx ON events (user_id, ts) WHERE name = 'paid'`);
    await query('DROP INDEX IF EXISTS events_sid_idx');
    await query('DROP INDEX IF EXISTS events_name_idx');
    await query(`DELETE FROM events WHERE ts < now() - interval '20 days'`);

    // ---- deleted products stay deleted: catalog.json / the schema seed must never bring them back on a restart ----
    await query('CREATE TABLE IF NOT EXISTS deleted_products (id TEXT PRIMARY KEY, deleted_at TIMESTAMPTZ NOT NULL DEFAULT now())');

    // ---- revenue = real money only ----
    // balance_tx.paid_real: an admin credit that the customer really paid for (card transfer). Telegram Stars top-ups (charge_id) are always real.
    await query('ALTER TABLE balance_tx ADD COLUMN IF NOT EXISTS paid_real BOOLEAN NOT NULL DEFAULT FALSE');
    await query('DROP VIEW IF EXISTS revenue_events');
    await query(`CREATE VIEW revenue_events AS
      SELECT paid_at AS ts, (CASE WHEN currency = 'UZS' THEN amount ELSE 0 END)::bigint AS uzs, (CASE WHEN currency = 'XTR' THEN amount ELSE 0 END)::bigint AS stars
        FROM orders WHERE status = 'paid' AND method IN ('stars', 'card', 'click')
      UNION ALL
      SELECT created_at, (CASE WHEN currency = 'UZS' THEN delta ELSE 0 END)::bigint, (CASE WHEN currency = 'XTR' THEN delta ELSE 0 END)::bigint
        FROM balance_tx WHERE delta > 0 AND type IN ('admin', 'topup') AND (paid_real OR charge_id IS NOT NULL)
      UNION ALL
      SELECT created_at, 0::bigint, delta::bigint FROM balance_tx WHERE type = 'refund' AND currency = 'XTR' AND note LIKE 'topup:%'`);

    // ---- interface language (existing customers keep Uzbek and are not asked again; new ones pick on /start) ----
    await query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'lang') THEN
        ALTER TABLE users ADD COLUMN lang TEXT NOT NULL DEFAULT 'uz';
        ALTER TABLE users ADD COLUMN lang_chosen BOOLEAN NOT NULL DEFAULT TRUE;
        ALTER TABLE users ALTER COLUMN lang_chosen SET DEFAULT FALSE;
      END IF; END $$`);
    // ---- promo codes ----
    await query(`DO $$ DECLARE c RECORD; BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'balance_tx'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%promo%') THEN
        FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'balance_tx'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%referral%'
        LOOP EXECUTE format('ALTER TABLE balance_tx DROP CONSTRAINT %I', c.conname); END LOOP;
        ALTER TABLE balance_tx ADD CONSTRAINT balance_tx_type_check CHECK (type IN ('topup','referral','purchase','refund','admin','promo'));
      END IF; END $$`);
    await query(`CREATE TABLE IF NOT EXISTS promo_codes (
      id BIGSERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{3,32}$'),
      stars BIGINT NOT NULL DEFAULT 0 CHECK (stars >= 0),
      uzs BIGINT NOT NULL DEFAULT 0 CHECK (uzs >= 0),
      max_uses INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
      used_count INTEGER NOT NULL DEFAULT 0,
      audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all','new','buyers','ids')),
      allowed_ids BIGINT[],
      starts_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK (stars > 0 OR uzs > 0)
    )`);
    await query(`CREATE TABLE IF NOT EXISTS promo_redemptions (
      id BIGSERIAL PRIMARY KEY,
      promo_id BIGINT NOT NULL REFERENCES promo_codes(id) ON DELETE CASCADE,
      user_id BIGINT NOT NULL REFERENCES users(telegram_id),
      stars BIGINT NOT NULL,
      uzs BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (promo_id, user_id)
    )`);
    await query('CREATE INDEX IF NOT EXISTS promo_red_user_idx ON promo_redemptions (user_id)');
    // ---- Referral v2: 35 Stars per invited friend (same statements as db/schema.sql; see REFERRAL_SPEC.md) ----
    // every row that exists before the column does is 'legacy' (old 10 % so'm scheme, never paid in Stars); new rows default to 'pending'.
    // One DO block = one transaction; every statement is safe to run any number of times.
    await query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'referrals' AND column_name = 'status') THEN
        ALTER TABLE referrals ADD COLUMN status TEXT NOT NULL DEFAULT 'legacy' CHECK (status IN ('legacy','pending','rewarded'));
      END IF;
      ALTER TABLE referrals ALTER COLUMN status SET DEFAULT 'pending';
    END $$`);
    await query('ALTER TABLE referrals ADD COLUMN IF NOT EXISTS bonus_stars BIGINT NOT NULL DEFAULT 0');
    await query('ALTER TABLE referrals ADD COLUMN IF NOT EXISTS rewarded_at TIMESTAMPTZ');
    await query(`CREATE INDEX IF NOT EXISTS referrals_rewarded_idx ON referrals (referrer_id, rewarded_at) WHERE status = 'rewarded'`);
    await query(`CREATE TABLE IF NOT EXISTS ref_channels (
      id          BIGSERIAL PRIMARY KEY,
      kind        TEXT NOT NULL CHECK (kind IN ('telegram','youtube','instagram','other')),
      title       TEXT NOT NULL,
      url         TEXT NOT NULL CHECK (url ~* '^https?://'),
      chat_id     TEXT,
      active      BOOLEAN NOT NULL DEFAULT TRUE,
      sort_order  INT NOT NULL DEFAULT 0,
      check_state TEXT NOT NULL DEFAULT 'unknown' CHECK (check_state IN ('ok','not_admin','not_found','unknown')),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await query(`CREATE TABLE IF NOT EXISTS ref_clicks (
      user_id    BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
      channel_id BIGINT NOT NULL REFERENCES ref_channels(id) ON DELETE CASCADE,
      clicked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, channel_id)
    )`);
    await query(`CREATE TABLE IF NOT EXISTS admin_messages (
      id          BIGSERIAL PRIMARY KEY,
      user_id     BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
      text        TEXT NOT NULL DEFAULT '',
      media_kind  TEXT CHECK (media_kind IN ('photo','video','document')),
      media_name  TEXT,
      button_text TEXT,
      button_url  TEXT,
      ok          BOOLEAN NOT NULL,
      error       TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await query('CREATE INDEX IF NOT EXISTS admin_messages_user_idx ON admin_messages (user_id, id DESC)');
    await query('ALTER TABLE admin_messages ADD COLUMN IF NOT EXISTS buttons TEXT');   // JSON rows of the inline keyboard
    await query(`CREATE TABLE IF NOT EXISTS product_views (
      product_id TEXT NOT NULL,
      user_id    BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
      first_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (product_id, user_id)
    )`);
    // once: the product pages people opened before this table existed (the events log keeps 20 days)
    if (!(await query(`SELECT 1 FROM settings WHERE k = 'pv_backfill'`)).length) {
      await query(`INSERT INTO product_views (product_id, user_id, first_at)
        SELECT e.target, e.user_id, min(e.ts) FROM events e JOIN users u ON u.telegram_id = e.user_id
         WHERE e.name = 'product' AND e.target <> '' GROUP BY e.target, e.user_id
        ON CONFLICT DO NOTHING`);
      await query(`INSERT INTO settings (k, v) VALUES ('pv_backfill', '1') ON CONFLICT (k) DO NOTHING`);
    }
    // ---- Click payments: the 'click' order method + one row per Click transaction ----
    await query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_method_check' AND pg_get_constraintdef(oid) LIKE '%click%') THEN
        ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_method_check;
        ALTER TABLE orders ADD CONSTRAINT orders_method_check CHECK (method IN ('stars','card','balance','grant','click'));
      END IF;
    END $$`);
    await query(`CREATE TABLE IF NOT EXISTS click_transactions (
      id              BIGSERIAL PRIMARY KEY,
      click_trans_id  BIGINT NOT NULL UNIQUE,
      click_paydoc_id BIGINT,
      order_id        BIGINT NOT NULL REFERENCES orders(id),
      amount          BIGINT NOT NULL,
      status          TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','completed','cancelled')),
      note            TEXT,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      completed_at    TIMESTAMPTZ
    )`);
    await query('CREATE INDEX IF NOT EXISTS click_tx_order_idx ON click_transactions (order_id)');
    await query('ALTER TABLE click_transactions ADD COLUMN IF NOT EXISTS followup TEXT');      // deliver | delivering | undo | undoing | done | manual
    await query('ALTER TABLE click_transactions ADD COLUMN IF NOT EXISTS followup_at TIMESTAMPTZ');
    // ---- reseller API (on-demand AI subscriptions); see src/reseller.mjs ----
    await query(`CREATE TABLE IF NOT EXISTS reseller_products (
      sid        TEXT PRIMARY KEY,
      product_id TEXT UNIQUE,
      enabled    BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await query('ALTER TABLE reseller_products ADD COLUMN IF NOT EXISTS price_uzs BIGINT');      // admin's own price (NULL = automatic)
    await query('ALTER TABLE reseller_products ADD COLUMN IF NOT EXISTS price_stars INTEGER');
    // switched off BY THE SYNC because the supplier ran out (not by the admin): switched back on by itself when it returns
    await query('ALTER TABLE reseller_products ADD COLUMN IF NOT EXISTS auto_off BOOLEAN NOT NULL DEFAULT FALSE');
    await query(`CREATE TABLE IF NOT EXISTS reseller_orders (
      id          BIGSERIAL PRIMARY KEY,
      external_id TEXT NOT NULL UNIQUE,
      product_id  TEXT NOT NULL,
      sid         TEXT NOT NULL,
      supplier_id TEXT,
      status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ok','failed','hold')),
      cost        NUMERIC(14,4),
      error       TEXT,
      item_data   TEXT,
      item_enc    BOOLEAN,
      tries       INTEGER NOT NULL DEFAULT 0,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await query(`CREATE TABLE IF NOT EXISTS product_i18n (
      product_id  TEXT NOT NULL,
      lang        TEXT NOT NULL CHECK (lang IN ('uz','en','ru')),
      tagline     TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      features    JSONB NOT NULL DEFAULT '[]'::jsonb,
      src_hash    TEXT NOT NULL,
      src_lang    TEXT,
      manual      BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (product_id, lang)
    )`);
    await query(`CREATE TABLE IF NOT EXISTS tts_jobs (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(telegram_id),
  source      TEXT NOT NULL DEFAULT 'bot' CHECK (source IN ('bot','app','admin','mcp')),
  text        TEXT NOT NULL,
  chars       INTEGER NOT NULL,
  free_chars  INTEGER NOT NULL DEFAULT 0,
  cost_uzs    BIGINT NOT NULL DEFAULT 0,
  voice_id    TEXT NOT NULL,
  voice_name  TEXT NOT NULL DEFAULT '',
  speed       REAL NOT NULL DEFAULT 1,
  model       TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ok','failed')),
  file_id     TEXT,
  size_bytes  INTEGER,
  duration    REAL,
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at     TIMESTAMPTZ
)`);
    await query('CREATE INDEX IF NOT EXISTS tts_jobs_user_idx ON tts_jobs (user_id, created_at DESC)');
    await query('CREATE INDEX IF NOT EXISTS tts_jobs_created_idx ON tts_jobs (created_at)');
    await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS tts_voice TEXT');
    await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS tts_speed REAL NOT NULL DEFAULT 1');
    await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS tts_format TEXT');
    await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS tts_vlang TEXT');
    await query(`ALTER TABLE tts_jobs ADD COLUMN IF NOT EXISTS format TEXT NOT NULL DEFAULT 'mp3'`);
    // speed report (admin -> Ovoz -> Tezlik): pieces, waited for a free Fish slot, the slowest Fish request, "too many at once" answers
    for (const c of ['pieces', 'wait_ms', 'slow_ms', 'n429']) await query(`ALTER TABLE tts_jobs ADD COLUMN IF NOT EXISTS ${c} INTEGER`);
    await query('ALTER TABLE tts_jobs ADD COLUMN IF NOT EXISTS audio_key TEXT');   // a big result (a film) in object storage (R2)
    // MCP (src/mcp.mjs): AI apps generate voices too -> source 'mcp'; one personal key per customer, only its SHA-256 is stored
    await query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'tts_jobs'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%mcp%') THEN
        ALTER TABLE tts_jobs DROP CONSTRAINT IF EXISTS tts_jobs_source_check;
        ALTER TABLE tts_jobs ADD CONSTRAINT tts_jobs_source_check CHECK (source IN ('bot','app','admin','mcp'));
      END IF; END $$`);
    // the Mini App as a website (src/weblogin.mjs): signed in through the bot; only SHA-256 of the cookie value is stored
    await query(`CREATE TABLE IF NOT EXISTS web_sessions (
  id_hash      TEXT PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(telegram_id),
  ua           TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`);
    await query('CREATE INDEX IF NOT EXISTS web_sessions_user_idx ON web_sessions (user_id)');
    await query(`CREATE TABLE IF NOT EXISTS mcp_keys (
  user_id      BIGINT PRIMARY KEY REFERENCES users(telegram_id),
  key_hash     TEXT NOT NULL UNIQUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  uses         INTEGER NOT NULL DEFAULT 0
)`);
    // automatic broadcasts (same as db/schema.sql)
    await query(`CREATE TABLE IF NOT EXISTS scheduled_messages (
  id          BIGSERIAL PRIMARY KEY,
  title       TEXT NOT NULL,
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  text        TEXT NOT NULL DEFAULT '',
  buttons     JSONB NOT NULL DEFAULT '[]'::jsonb,
  seg         TEXT NOT NULL DEFAULT 'all',
  silent      BOOLEAN NOT NULL DEFAULT FALSE,
  media       JSONB,
  schedule    JSONB NOT NULL,
  next_run_at TIMESTAMPTZ,
  slot_at     TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_result JSONB,
  runs        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
)`);
    await query('CREATE INDEX IF NOT EXISTS scheduled_messages_due_idx ON scheduled_messages (next_run_at) WHERE enabled');
    await query(`INSERT INTO settings (k, v) VALUES ('ref_stars', '35') ON CONFLICT (k) DO NOTHING`);
    await query(`INSERT INTO settings (k, v) VALUES ('ref_daily_cap', '0') ON CONFLICT (k) DO NOTHING`);
    await query(`CREATE OR REPLACE FUNCTION register_referral(p_user BIGINT, p_code TEXT)
    RETURNS BOOLEAN LANGUAGE plpgsql AS $$
    DECLARE v_ref BIGINT;
    BEGIN
      SELECT telegram_id INTO v_ref FROM users WHERE referral_code = upper(trim(p_code));
      IF v_ref IS NULL OR v_ref = p_user THEN RETURN FALSE; END IF;
      IF EXISTS (SELECT 1 FROM users WHERE telegram_id = v_ref AND referred_by = p_user) THEN RETURN FALSE; END IF;
      UPDATE users SET referred_by = v_ref, updated_at = now()
       WHERE telegram_id = p_user AND referred_by IS NULL
         AND created_at > now() - interval '10 minutes'
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = p_user);
      IF NOT FOUND THEN RETURN FALSE; END IF;
      INSERT INTO referrals (referred_id, referrer_id, status) VALUES (p_user, v_ref, 'pending') ON CONFLICT DO NOTHING;
      RETURN TRUE;
    END $$`);
    await query(`CREATE OR REPLACE FUNCTION pay_referral_bonus(p_order BIGINT)
    RETURNS BIGINT LANGUAGE plpgsql AS $$
    BEGIN
      RETURN 0;
    END $$`);
    await query(`CREATE OR REPLACE FUNCTION reward_referral(p_user BIGINT, p_stars BIGINT)
    RETURNS BIGINT LANGUAGE plpgsql AS $$
    DECLARE v_ref BIGINT;
    BEGIN
      IF p_stars IS NULL OR p_stars <= 0 THEN RETURN NULL; END IF;
      UPDATE referrals SET status = 'rewarded', bonus_stars = p_stars, rewarded_at = now()
       WHERE referred_id = p_user AND status = 'pending'
       RETURNING referrer_id INTO v_ref;
      IF v_ref IS NULL THEN RETURN NULL; END IF;
      PERFORM credit_stars(v_ref, p_stars, 'referral', NULL, 'Referal: do''st ' || p_user);
      RETURN v_ref;
    END $$`);
    // DROP + CREATE (not REPLACE): an older database may hold the view with different column types (e.g. numeric referral_earned)
    await query('DROP VIEW IF EXISTS user_overview');
    await query(`CREATE VIEW user_overview AS
      SELECT u.telegram_id, u.first_name, u.last_name, u.username, u.phone, u.phone_verified,
             u.balance_uzs, u.referral_code, u.referred_by, u.created_at, u.last_seen,
             (SELECT count(*) FROM referrals r WHERE r.referrer_id = u.telegram_id)                      AS referrals_count,
             (SELECT COALESCE(sum(r.total_bonus), 0)::BIGINT FROM referrals r WHERE r.referrer_id = u.telegram_id) AS referral_earned,
             (SELECT count(*) FROM orders o WHERE o.user_id = u.telegram_id AND o.status = 'paid')         AS purchases_count,
             (SELECT string_agg(p.name, ', ' ORDER BY o.paid_at)
                FROM orders o JOIN products p ON p.id = o.product_id
               WHERE o.user_id = u.telegram_id AND o.status = 'paid')                                      AS purchased_plugins,
             u.balance_stars,
             (SELECT COALESCE(sum(r.bonus_stars), 0)::BIGINT FROM referrals r WHERE r.referrer_id = u.telegram_id)  AS referral_stars,
             (SELECT count(*) FROM referrals r WHERE r.referrer_id = u.telegram_id AND r.status = 'rewarded')       AS referrals_rewarded,
             (SELECT count(*) FROM referrals r WHERE r.referrer_id = u.telegram_id AND r.status = 'pending')        AS referrals_pending
      FROM users u`);

    // ---- catalog sections + delivery kinds + stock (same as db/schema.sql; see SECTIONS_SPEC.md) ----
    for (const col of [
      `section TEXT NOT NULL DEFAULT 'plugin' CHECK (section IN ('plugin','program','ai'))`,
      `delivery TEXT NOT NULL DEFAULT 'file' CHECK (delivery IN ('file','account','link','text'))`,
      `stock_mode TEXT NOT NULL DEFAULT 'unique' CHECK (stock_mode IN ('unique','shared'))`,
      'shared_data TEXT', 'shared_enc BOOLEAN NOT NULL DEFAULT FALSE', 'instructions TEXT', 'duration TEXT',
    ]) await query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS ${col}`);
    await query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS repeatable BOOLEAN NOT NULL DEFAULT FALSE');
    // swap the "one paid order per customer and product" index for the repeatable-aware one inside ONE statement (= one transaction):
    // there is no moment without the guarantee, and a boot that finds the new index does nothing
    await query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'orders_one_paid_per_product' AND indexdef NOT LIKE '%repeatable%') THEN
        DROP INDEX orders_one_paid_per_product;   -- the pre-sections index (no "NOT repeatable"); swapped inside this one transaction
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'orders_one_paid_per_product') THEN
        CREATE UNIQUE INDEX orders_one_paid_per_product ON orders (user_id, product_id) WHERE status = 'paid' AND NOT repeatable;
      END IF;
    END $$`);
    await query(`CREATE TABLE IF NOT EXISTS product_stock (
      id BIGSERIAL PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      enc BOOLEAN NOT NULL DEFAULT FALSE,
      fp TEXT NOT NULL,
      kid TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','sold')),
      order_id BIGINT REFERENCES orders(id) ON DELETE SET NULL,
      reserved_until TIMESTAMPTZ,
      sold_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (product_id, fp)
    )`);
    await query("ALTER TABLE product_stock ADD COLUMN IF NOT EXISTS kid TEXT NOT NULL DEFAULT ''");
    await query('CREATE INDEX IF NOT EXISTS product_stock_avail_idx ON product_stock (product_id, status)');
    await query('CREATE UNIQUE INDEX IF NOT EXISTS product_stock_order_uidx ON product_stock (order_id) WHERE order_id IS NOT NULL');
    await backfillStock();
  }

  // With a key configured, rows written before keyed fingerprints / key ids existed are brought up to date: the fingerprint is recomputed as an
  // HMAC (the old plain SHA-256 of the secret sits in any database dump) and sealed rows that THIS key opens get its id. Rows the key cannot
  // open are left alone (they stay out of sale until the right key is back; they are re-checked on every boot). Idempotent, batched.
  async function backfillStock() {
    if (!sealer.configured) return;
    let last = 0;
    for (;;) {
      const rows = await query(`SELECT s.id, s.data, s.enc, s.kid, s.fp, p.delivery FROM product_stock s JOIN products p ON p.id = s.product_id
        WHERE s.id > $1 AND ((s.enc AND s.kid = '') OR s.fp NOT LIKE 'h1:%') ORDER BY s.id LIMIT 500`, [last]);
      if (!rows.length) break;
      for (const r of rows) {
        last = r.id;
        const f = sealer.open(r.data, r.enc);
        if (!f || !ITEM_REQUIRED[r.delivery]) continue;
        try { await query('UPDATE product_stock SET fp = $2, kid = CASE WHEN enc THEN $3 ELSE kid END WHERE id = $1', [r.id, sealer.fingerprint(fpInput(r.delivery, f)), sealer.kid]); }
        catch (e) { if (e.code !== '23505') throw e; }   // two rows of one product with the same secret: keep the old fingerprint of the second
      }
    }
  }

  const ensureUser = (q, id) => q('INSERT INTO users (telegram_id, first_name) VALUES ($1, $2) ON CONFLICT (telegram_id) DO NOTHING', [id, '']);

  // ---- stock internals ----
  // Turns the order's reserved item into 'sold'; an order that lost / never had a reservation takes the oldest free item instead.
  // Must run inside the paying transaction. Returns the stock id or null (nothing left). SKIP LOCKED: concurrent buyers never wait for or share a row.
  async function takeStock(q, orderId, productId) {
    const own = await q(`UPDATE product_stock SET status = 'sold', sold_at = now(), reserved_until = NULL
      WHERE order_id = $1 AND status = 'reserved' AND ${readable()} RETURNING id`, [orderId]);
    if (own.length) return own[0].id;
    // a held item that the current key cannot open (the key changed while it was held) goes back; another readable one is taken instead
    await q(`UPDATE product_stock SET status = 'available', order_id = NULL, reserved_until = NULL WHERE order_id = $1 AND status = 'reserved'`, [orderId]);
    const r = await q(`UPDATE product_stock SET status = 'sold', sold_at = now(), reserved_until = NULL, order_id = $1
      WHERE id = (SELECT id FROM product_stock WHERE product_id = $2 AND ${stockAvail()} ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id`, [orderId, productId]);
    return r.length ? r[0].id : null;
  }
  // fingerprint of the plain REQUIRED fields (the note does not make an account "different") -> duplicates are skipped on upload
  // keyed with STOCK_KEY when there is one (a stolen database cannot be used for a dictionary attack on weak passwords / keys)
  const fpOf = (delivery, fields) => sealer.fingerprint(fpInput(delivery, fields));
  const maskValue = (s) => { s = String(s ?? ''); return s.length <= 4 ? '••••' : s.length <= 8 ? s[0] + '••••' : s.slice(0, 2) + '••••' + s.slice(-2); };
  // what the admin list may show without "reveal": never a password, never a full login / link / key
  function previewOf(delivery, f) {
    if (delivery === 'account') {
      const l = String(f.login ?? ''); const at = l.indexOf('@');
      return `${at > 1 ? l.slice(0, Math.min(2, at)) + '•••' + l.slice(at) : maskValue(l)} · ••••••••`;
    }
    if (delivery === 'link') { try { const u = new URL(f.link); return `${u.protocol}//${u.host}/••••`; } catch { return maskValue(f.link); } }
    return maskValue(f.text);
  }

  const api = {
    kind: conn.kind,
    now,
    close: conn.close,
    reload,
    migrate,

    // ---------- users ----------
    async touchUser(u) {
      const r = await query(
        `INSERT INTO users (telegram_id, first_name, last_name, username, language, lang) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (telegram_id) DO UPDATE SET first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name,
           username = EXCLUDED.username, last_seen = now()
         RETURNING *, (xmax = 0) AS is_new`,
        [u.id, u.first_name || '', u.last_name || null, u.username || null, (u.language_code || 'uz').slice(0, 5), fromTelegram(u.language_code)],
      );
      return r[0];
    },
    async setLang(id, lang) {
      if (!isLang(lang)) return null;
      return (await query('UPDATE users SET lang = $2, lang_chosen = TRUE, updated_at = now() WHERE telegram_id = $1 RETURNING *', [id, lang]))[0] || null;
    },
    getUser: async (id) => (await query('SELECT * FROM users WHERE telegram_id = $1', [id]))[0] || null,
    async findUser(q) {
      const s = String(q).trim().replace(/^@/, '');
      if (/^\d+$/.test(s)) return (await query('SELECT * FROM users WHERE telegram_id = $1', [Number(s)]))[0] || null;
      return (await query('SELECT * FROM users WHERE lower(username) = lower($1)', [s]))[0] || null;
    },
    async profile(id) {
      const r = (await query('SELECT * FROM user_overview WHERE telegram_id = $1', [id]))[0];
      if (!r) return null;
      for (const k of ['referrals_count', 'referral_earned', 'referral_stars', 'referrals_rewarded', 'referrals_pending', 'purchases_count', 'balance_uzs', 'balance_stars']) r[k] = Number(r[k]) || 0;
      return r;
    },
    async setPhone(id, phone, verified) {
      try {
        const r = await query('UPDATE users SET phone = $2, phone_verified = $3, updated_at = now() WHERE telegram_id = $1 RETURNING *', [id, phone, verified]);
        return { ok: r.length > 0 };
      } catch (e) {
        if (e.code === '23505') return { ok: false, error: 'taken' };
        if (e.code === '23514') return { ok: false, error: 'invalid' };
        throw e;
      }
    },
    setBlocked: (id, v) => query('UPDATE users SET is_blocked = $2 WHERE telegram_id = $1', [id, v]),
    // every reachable chat with its language, the most recently active first (menu buttons pointed at a new address)
    menuTargets: async () => query('SELECT telegram_id, lang FROM users WHERE NOT is_blocked ORDER BY last_seen DESC NULLS LAST'),
    allUserIds: async () => (await query('SELECT telegram_id FROM users WHERE NOT is_blocked')).map((r) => r.telegram_id),
    // audience: all | buyers (>=1 paid order) | nobuyers | lang_uz|en|ru | inactive_3|7|30 (not seen for N days: last_seen moves on every
    // bot update and every Mini App visit - see touchUser - so these are the people a re-engagement message is for)
    async audienceIds(seg = 'all') {
      const paid = `EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.telegram_id AND o.status = 'paid')`;
      const lang = /^lang_(uz|en|ru)$/.exec(seg);
      const idle = /^inactive_(3|7|30)$/.exec(seg);
      const where = seg === 'buyers' ? ` AND ${paid}` : seg === 'nobuyers' ? ` AND NOT ${paid}` : lang ? ' AND u.lang = $1' : idle ? ' AND u.last_seen < now() - make_interval(days => $1)' : '';
      const params = lang ? [lang[1]] : idle ? [Number(idle[1])] : [];
      return (await query(`SELECT u.telegram_id FROM users u WHERE NOT u.is_blocked${where}`, params)).map((r) => r.telegram_id);
    },
    adminIds: () => [...cache.admins],
    async setAdmin(id, v) {
      await query('INSERT INTO users (telegram_id, first_name, is_admin) VALUES ($1, $3, $2) ON CONFLICT (telegram_id) DO UPDATE SET is_admin = $2', [id, v, '']);
      if (v) cache.admins.add(id); else cache.admins.delete(id);
    },

    // ---------- referral / balance ----------
    async registerReferral(userId, code) {
      const ok = (await query('SELECT register_referral($1, $2) AS ok', [userId, code]))[0].ok;
      if (!ok) return null;
      return (await query('SELECT referred_by FROM users WHERE telegram_id = $1', [userId]))[0].referred_by;
    },
    // status: legacy (old 10 % scheme, nothing to show) | pending (waiting for the channels) | rewarded (bonus_stars paid)
    referralList: (id) => query(
      `SELECT u.first_name, u.username, r.total_bonus, r.status, r.bonus_stars, r.created_at FROM referrals r JOIN users u ON u.telegram_id = r.referred_id
       WHERE r.referrer_id = $1 ORDER BY r.created_at DESC LIMIT 10`, [id]).then((rows) => rows.map((r) => ({ ...r, total_bonus: Number(r.total_bonus) || 0, bonus_stars: Number(r.bonus_stars) || 0 }))),
    // ---------- referral v2: channels, tracked clicks, rewards ----------
    // kind: telegram | youtube | instagram | other. Ordered by sort_order. activeOnly: what customers must join.
    async refChannels({ activeOnly = false } = {}) {
      return (await query(`SELECT * FROM ref_channels ${activeOnly ? 'WHERE active' : ''} ORDER BY sort_order, id`)).map(refChannelRow);
    },
    async getRefChannel(id) { return (await query('SELECT * FROM ref_channels WHERE id = $1', [id])).map(refChannelRow)[0] || null; },
    async addRefChannel({ kind, title, url, chat_id = null, check_state = 'unknown', active = true }) {
      const r = await query(`INSERT INTO ref_channels (kind, title, url, chat_id, check_state, active, sort_order)
        VALUES ($1, $2, $3, $4, $5, $6, (SELECT COALESCE(max(sort_order), 0) + 1 FROM ref_channels)) RETURNING *`, [kind, title, url, chat_id, check_state, !!active]);
      return refChannelRow(r[0]);
    },
    // only the fields that are given (title, url, active, chat_id, check_state) change
    async updateRefChannel(id, fields) {
      const cols = ['title', 'url', 'active', 'chat_id', 'check_state'].filter((c) => fields[c] !== undefined);
      if (!cols.length) return api.getRefChannel(id);
      const r = await query(`UPDATE ref_channels SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [id, ...cols.map((c) => fields[c])]);
      return r.length ? refChannelRow(r[0]) : null;
    },
    async deleteRefChannel(id) { return (await query('DELETE FROM ref_channels WHERE id = $1 RETURNING id', [id])).length > 0; },
    // dir -1 = up, 1 = down: swaps places with the neighbour and renumbers the whole list. Returns false when there is nothing to move.
    async moveRefChannel(id, dir) {
      return tx(async (q) => {
        const ids = (await q('SELECT id FROM ref_channels ORDER BY sort_order, id FOR UPDATE')).map((r) => Number(r.id));
        const i = ids.indexOf(Number(id)); const j = i + (Number(dir) < 0 ? -1 : 1);
        if (i < 0 || j < 0 || j >= ids.length) return false;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        for (let k = 0; k < ids.length; k++) await q('UPDATE ref_channels SET sort_order = $2 WHERE id = $1 AND sort_order <> $2', [ids[k], k + 1]);
        return true;
      });
    },
    // the friend opened a tracked link of a non-telegram channel. true = first click, false = already known / unknown user or channel.
    async recordRefClick(userId, channelId) {
      try { return (await query('INSERT INTO ref_clicks (user_id, channel_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1 AS ok', [userId, channelId])).length > 0; }
      catch (e) { if (e.code === '23503') return false; throw e; }
    },
    async refClicks(userId) { return new Set((await query('SELECT channel_id FROM ref_clicks WHERE user_id = $1', [userId])).map((r) => Number(r.channel_id))); },
    // the inviter this user is still waiting to reward (status 'pending'), or null
    async pendingReferral(userId) {
      const r = (await query(`SELECT referrer_id, created_at FROM referrals WHERE referred_id = $1 AND status = 'pending'`, [userId]))[0];
      return r ? { referrer_id: Number(r.referrer_id), created_at: r.created_at } : null;
    },
    // pays the inviter exactly once (SQL reward_referral). Returns the inviter's id, or null when nothing was paid (not pending / already rewarded).
    async rewardReferral(userId, stars) {
      const r = (await query('SELECT reward_referral($1, $2) AS r', [userId, stars]))[0].r;
      return r === null || r === undefined ? null : Number(r);
    },
    // rewards this inviter received in the last 24 hours (daily cap)
    async rewardsToday(referrerId) {
      return Number((await query(`SELECT count(*) AS c FROM referrals WHERE referrer_id = $1 AND status = 'rewarded' AND rewarded_at > now() - interval '24 hours'`, [referrerId]))[0].c);
    },
    // pending friends (last 30 days) whose inviter is under the daily cap (cap 0 = no cap): the sweeper re-checks a few of them, a capped friend is paid without coming back
    async refSweepCandidates(cap, limit) {
      return (await query(`SELECT r.referred_id FROM referrals r WHERE r.status = 'pending' AND r.created_at > now() - interval '30 days'
        AND ($1::int = 0 OR (SELECT count(*) FROM referrals x WHERE x.referrer_id = r.referrer_id AND x.status = 'rewarded' AND x.rewarded_at > now() - interval '24 hours') < $1::int)
        ORDER BY random() LIMIT $2::int`, [cap, limit])).map((r) => Number(r.referred_id));
    },
    async referralStats() {
      const r = (await query(`SELECT count(*) AS invited, count(*) FILTER (WHERE status = 'pending') AS pending, count(*) FILTER (WHERE status = 'rewarded') AS rewarded,
        COALESCE(sum(bonus_stars), 0) AS stars_paid, count(*) FILTER (WHERE status = 'rewarded' AND rewarded_at > now() - interval '24 hours') AS today FROM referrals`))[0];
      return { invited: Number(r.invited), pending: Number(r.pending), rewarded: Number(r.rewarded), starsPaid: Number(r.stars_paid), today: Number(r.today) };
    },
    // paid = the customer really paid for this credit (card transfer): it then counts as income on the dashboard
    async creditBalance(id, delta, type, note, { paid = false } = {}) {
      try {
        return await tx(async (q) => {
          const b = (await q('SELECT credit_balance($1, $2, $3, NULL, $4) AS b', [id, delta, type, note || null]))[0].b;
          if (paid && delta > 0) await q('UPDATE balance_tx SET paid_real = TRUE WHERE id = (SELECT max(id) FROM balance_tx WHERE user_id = $1)', [id]);
          return b;
        });
      } catch (e) { if (e.code === 'P0001') return null; throw e; }
    },
    balanceHistory: (id, n = 10) => query('SELECT delta, balance_after, type, note, currency, created_at FROM balance_tx WHERE user_id = $1 ORDER BY id DESC LIMIT $2', [id, n]),
    // ---------- Stars wallet ----------
    async creditStars(id, delta, type, note, { orderId = null, chargeId = null, paid = false } = {}) {
      try {
        return await tx(async (q) => {
          const b = Number((await q('SELECT credit_stars($1, $2, $3, $4, $5, $6) AS b', [id, delta, type, orderId, note || null, chargeId]))[0].b);
          if (paid && delta > 0) await q('UPDATE balance_tx SET paid_real = TRUE WHERE id = (SELECT max(id) FROM balance_tx WHERE user_id = $1)', [id]);
          return b;
        });
      } catch (e) { if (e.code === 'P0001') return null; if (e.code === '23505') return 'dup'; throw e; }
    },
    // Telegram Stars payment -> wallet. Idempotent per charge id. Returns { balance } | { dup: true }
    async topupStars(userId, stars, chargeId) {
      const r = await api.creditStars(userId, stars, 'topup', `Stars bilan to'ldirish`, { chargeId });
      if (r === 'dup') return { dup: true };
      if (r !== null) await query(`INSERT INTO events (user_id, src, name, target) VALUES ($1, 'srv', 'topup_paid', $2)`, [userId, String(stars)]);
      return r === null ? { error: 'user' } : { balance: r };
    },
    async starsBalance(id) { return Number((await query('SELECT balance_stars FROM users WHERE telegram_id = $1', [id]))[0]?.balance_stars) || 0; },
    // Refund a top-up: only if the wallet still holds those Stars. Caller then calls Telegram refundStarPayment.
    async reverseTopup(txId, userId) {
      const t = (await query(`SELECT * FROM balance_tx WHERE id = $1 AND user_id = $2 AND type = 'topup' AND currency = 'XTR' AND charge_id IS NOT NULL`, [txId, userId]))[0];
      if (!t) return { error: 'notfound' };
      const cnt = async (type, note) => Number((await query(`SELECT count(*) AS c FROM balance_tx WHERE type = $1 AND currency = 'XTR' AND note = $2`, [type, note]))[0].c);
      if ((await cnt('refund', `topup:${t.id}`)) > (await cnt('topup', `Qaytarish bekor: topup:${t.id}`))) return { error: 'done' };
      const r = await api.creditStars(t.user_id, -Number(t.delta), 'refund', `topup:${t.id}`);
      if (r === null) return { error: 'spent' };
      return { tx: t, balance: r };
    },
    // Buy with the Stars wallet: atomic (debit + paid order + stock item + referral bonus). Errors: 'insufficient' | 'owned' | 'soldout'.
    async payWithStarsBalance(userId, productId, stars) {
      const repeatable = isRepeatableProduct(productId);
      if (!repeatable && await api.paidOrderFor(userId, productId)) return { error: 'owned' };
      const stocked = needsStock(cache.products.get(productId));
      try {
        const r = await tx(async (q) => {
          if (repeatable) await guardRebuy(q, userId, productId, 'XTR');
          const o = (await q(`INSERT INTO orders (user_id, product_id, method, amount, currency, status, repeatable) VALUES ($1,$2,'balance',$3,'XTR','pending',$4) RETURNING *`, [userId, productId, stars, repeatable]))[0];
          if (stocked && !(await takeStock(q, o.id, productId))) throw noStock();
          await q(`SELECT credit_stars($1, $2, 'purchase', $3, $4)`, [userId, -stars, o.id, `Xarid: ${productId}`]);
          await q(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [o.id]);
          const bonus = Number((await q('SELECT pay_referral_bonus($1) AS b', [o.id]))[0].b) || 0;
          const referrerId = bonus > 0 ? (await q('SELECT referred_by FROM users WHERE telegram_id = $1', [userId]))[0].referred_by : null;
          await q(`INSERT INTO events (user_id, src, name, target) VALUES ($1, 'srv', 'paid', $2)`, [userId, productId]);
          return { order: { ...o, status: 'paid' }, bonus, referrerId };
        });
        if (stocked) await touchStock();
        return r;
      } catch (e) {
        if (e.code === 'NO_STOCK') return { error: 'soldout' };
        if (e.code === 'DUPLICATE') return { error: 'duplicate' };
        if (e.code === 'P0001') return { error: 'insufficient' };
        if (e.code === '23505') return { error: 'owned' };
        throw e;
      }
    },

    // ---------- products (cached) ----------
    // catalog.json only seeds products that are missing / fill empty fields; whatever was edited in the admin panel wins
    async seedProducts(list) {
      const gone = new Set((await query('SELECT id FROM deleted_products')).map((r) => r.id));
      let i = 0;
      for (const p of list) {
        i += 1;
        if (gone.has(p.id)) continue;   // the admin deleted it on purpose
        await query(
          `INSERT INTO products (id, name, price_stars, price_uzs, category, version, tagline, description, features, sort_order, format)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)
           ON CONFLICT (id) DO UPDATE SET
             category = COALESCE(products.category, EXCLUDED.category), version = COALESCE(products.version, EXCLUDED.version),
             tagline = COALESCE(products.tagline, EXCLUDED.tagline), description = COALESCE(products.description, EXCLUDED.description),
             features = COALESCE(products.features, EXCLUDED.features), format = COALESCE(products.format, EXCLUDED.format),
             sort_order = CASE WHEN products.sort_order = 0 THEN EXCLUDED.sort_order ELSE products.sort_order END`,
          [p.id, p.name, p.price_stars, p.price_uzs ?? Math.round((p.price_stars * 200) / 1000) * 1000, p.category || null, p.version || null,
            p.tagline || null, p.description || null, JSON.stringify(p.features || []), i, p.format || null]);
      }
      await reload();
    },
    getProduct: (id) => cache.products.get(id) || null,
    isRepeatable: (id) => isRepeatableProduct(id),
    allProducts: () => [...cache.products.values()].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || a.id.localeCompare(b.id)),
    // admin panel: create / update / delete
    async createProduct(p) {
      const shared = p.shared ? sealer.seal(p.shared) : { data: null, enc: false };   // p.shared = plain item fields (shared mode)
      await query(
        `INSERT INTO products (id, name, price_stars, price_uzs, active, category, version, tagline, description, features, sort_order,
           pkg_key, pkg_size, pkg_sha256, pkg_name, preview_key, preview_size, poster_key, aspect, format, custom,
           section, delivery, stock_mode, shared_data, shared_enc, instructions, duration)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,TRUE,$21,$22,$23,$24,$25,$26,$27)`,
        [p.id, p.name, p.price_stars, p.price_uzs, p.active !== false, p.category, p.version, p.tagline, p.description, JSON.stringify(p.features || []),
          p.sort_order || 0, p.pkg_key ?? null, p.pkg_size ?? null, p.pkg_sha256 ?? null, p.pkg_name ?? null, p.preview_key ?? null, p.preview_size ?? null, p.poster_key ?? null, p.aspect ?? null, p.format || 'adaptive',
          p.section || 'plugin', p.delivery || 'file', p.stock_mode || 'unique', shared.data, shared.enc, p.instructions || null, p.duration || null]);
      await query('DELETE FROM deleted_products WHERE id = $1', [p.id]);
      await reload();
    },
    async updateProduct(id, patch) {
      const allowed = ['name', 'price_stars', 'price_uzs', 'active', 'category', 'version', 'tagline', 'description', 'features', 'sort_order',
        'pkg_key', 'pkg_size', 'pkg_sha256', 'pkg_name', 'preview_key', 'preview_size', 'poster_key', 'aspect', 'format',
        'section', 'delivery', 'stock_mode', 'instructions', 'duration'];
      const sets = []; const vals = [id];
      // patch.shared: plain item fields (replaces the shared payload) | null (clears it) | undefined (keeps it)
      if (patch.shared !== undefined) {
        const s = patch.shared ? sealer.seal(patch.shared) : { data: null, enc: false };
        vals.push(s.data, s.enc);
        sets.push(`shared_data = $${vals.length - 1}`, `shared_enc = $${vals.length}`);
      }
      for (const k of allowed) {
        if (patch[k] === undefined) continue;
        vals.push(k === 'features' ? JSON.stringify(patch[k]) : patch[k]);
        sets.push(`${k} = $${vals.length}${k === 'features' ? '::jsonb' : ''}`);
      }
      if (!sets.length) return;
      await query(`UPDATE products SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
      await reload();
    },
    // Deleting is blocked only by real money / ownership: paid or refunded orders (incl. gifts) and receipts waiting for review.
    // Unfinished checkouts (pending, cancelled, rejected) carry nothing of value and are removed together with the product.
    async deleteProduct(id) {
      const c = (await query(`SELECT
        count(*) FILTER (WHERE status IN ('paid','refunded')) AS sold,
        count(*) FILTER (WHERE status IN ('review','awaiting_receipt')) AS waiting FROM orders WHERE product_id = $1`, [id]))[0];
      const sold = Number(c.sold), waiting = Number(c.waiting);
      if (sold || waiting) return { error: 'has_orders', sold, waiting };
      try {
        await tx(async (q) => {
          await q(`DELETE FROM downloads WHERE product_id = $1`, [id]);
          await q(`DELETE FROM orders WHERE product_id = $1 AND status IN ('pending','cancelled','rejected')`, [id]);
          await q('DELETE FROM product_i18n WHERE product_id = $1', [id]);
          await q('DELETE FROM products WHERE id = $1', [id]);
          await q('INSERT INTO deleted_products (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [id]);
        });
      } catch (e) { if (e.code === '23503') return { error: 'has_orders', sold: 0, waiting: 0 }; throw e; }
      await reload();
      return { ok: true };
    },
    // what ties a product to history: paid / refunded orders and its stock rows (used before the admin changes section / delivery / mode)
    async productUsage(id) {
      const r = (await query(`SELECT
          (SELECT count(*) FROM orders WHERE product_id = $1 AND status IN ('paid', 'refunded')) AS paid,
          count(*) AS stock, count(*) FILTER (WHERE status = 'sold') AS sold,
          count(*) FILTER (WHERE status = 'reserved' AND reserved_until >= now()) AS reserved
        FROM product_stock WHERE product_id = $1`, [id]))[0];
      return { paid: Number(r.paid), stock: Number(r.stock), sold: Number(r.sold), reserved: Number(r.reserved) };
    },
    async productSales() {
      const rows = await query(`SELECT product_id, count(*)::bigint AS n,
        COALESCE(sum(CASE WHEN currency = 'UZS' THEN amount ELSE 0 END), 0)::bigint AS uzs,
        COALESCE(sum(CASE WHEN currency = 'XTR' THEN amount ELSE 0 END), 0)::bigint AS stars
        FROM orders WHERE status = 'paid' AND method <> 'grant' GROUP BY product_id`);
      return new Map(rows.map((r) => [r.product_id, { n: Number(r.n), uzs: Number(r.uzs), stars: Number(r.stars) }]));
    },
    async setPrice(id, stars, uzs) { await query('UPDATE products SET price_stars = $2, price_uzs = $3 WHERE id = $1', [id, stars, uzs]); await reload(); },
    async setActive(id, v) { await query('UPDATE products SET active = $2 WHERE id = $1', [id, v]); await reload(); },

    // ---------- stock (account / link / text items) ----------
    sealer,
    refreshStock,
    needsStock: (productId) => needsStock(cache.products.get(productId)),
    // in-memory counters: { available, reserved, sold, total } (zeros when the product has no rows)
    stockCounts: (productId) => cache.stock.get(productId) || STOCK_ZERO,
    // Reserve one item for an order (or extend the reservation it already holds). Returns the stock id, or null when nothing is left.
    // opts.exclusive: the customer may hold ONE unpaid reservation at a time - taking / extending this one first frees the others of the same
    // customer (their orders stay; they re-take an item when the customer pays or sends the receipt). Receipts in review are not touched.
    // This is what stops one account from emptying the shelf with unpaid Stars / card orders.
    async reserveStock(orderId, productId, ttlSec, { exclusive = false } = {}) {
      const ttl = Math.max(60, Math.floor(Number(ttlSec) || 0));
      const attemptOnce = async (q) => {
        if (exclusive) {
          const u = (await q('SELECT user_id FROM orders WHERE id = $1', [orderId]))[0];
          if (u) {
            await q('SELECT pg_advisory_xact_lock($1::bigint)', [u.user_id]);
            await q(`UPDATE product_stock SET status = 'available', order_id = NULL, reserved_until = NULL
              WHERE status = 'reserved' AND order_id <> $1 AND order_id IN (SELECT id FROM orders WHERE user_id = $2 AND status IN ('pending', 'awaiting_receipt'))`, [orderId, u.user_id]);
          }
        }
        const ext = await q(`UPDATE product_stock SET reserved_until = now() + ($2::int * interval '1 second') WHERE order_id = $1 AND status = 'reserved' RETURNING id`, [orderId, ttl]);
        if (ext.length) return ext[0].id;
        const r = await q(`UPDATE product_stock SET status = 'reserved', order_id = $1, reserved_until = now() + ($3::int * interval '1 second')
          WHERE id = (SELECT id FROM product_stock WHERE product_id = $2 AND ${stockAvail()} ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id`, [orderId, productId, ttl]);
        return r.length ? r[0].id : null;
      };
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const id = exclusive ? await tx(attemptOnce) : await attemptOnce(query);
          await touchStock();
          return id;
        } catch (e) { if (e.code !== '23505') throw e; }   // the same order reserved twice at the same moment: the other call won -> extend on the next round
      }
      return null;
    },
    // free what an order holds (cancel / reject / expiry). Returns how many items went back on sale.
    releaseStock: async (orderId) => (await query(`UPDATE product_stock SET status = 'available', order_id = NULL, reserved_until = NULL WHERE order_id = $1 AND status = 'reserved' RETURNING id`, [orderId])).length,
    // does the order hold a live reservation right now?
    holdsStock: async (orderId) => (await query(`SELECT 1 FROM product_stock WHERE order_id = $1 AND status = 'reserved' AND reserved_until >= now()`, [orderId])).length > 0,
    // fieldsList = [{ login, password, note } | { link, note } | { text, note }] (validated again here). Duplicates (same product + same fingerprint) are skipped.
    // Returns { added, duplicates, invalid }
    async addStock(productId, fieldsList) {
      const p = cache.products.get(productId);
      if (!needsStock(p)) throw Object.assign(new Error('not a unique-stock product'), { code: 'NOT_STOCK' });
      const rows = []; let invalid = 0;
      for (const f of fieldsList || []) {
        const c = cleanItemFields(p.delivery, f);
        if (c.error) { invalid++; continue; }
        const s = sealer.seal(c.fields);
        rows.push({ d: s.data, e: s.enc, k: s.kid, f: fpOf(p.delivery, c.fields) });
      }
      let added = 0;
      for (let i = 0; i < rows.length; i += 250) {
        const part = rows.slice(i, i + 250);
        const r = await query(`INSERT INTO product_stock (product_id, data, enc, kid, fp)
          SELECT $1, x.d, x.e, x.k, x.f FROM unnest($2::text[], $3::boolean[], $4::text[], $5::text[]) AS x(d, e, f, k) ON CONFLICT (product_id, fp) DO NOTHING RETURNING id`,
        [productId, part.map((x) => x.d), part.map((x) => x.e), part.map((x) => x.f), part.map((x) => x.k)]);
        added += r.length;
      }
      await touchStock();
      return { added, duplicates: rows.length - added, invalid };
    },
    // stock nobody holds right now / stock not sold yet (free + live reservations): the reseller module keeps a small pool
    freeStock: async (productId) => Number((await query(`SELECT count(*) AS n FROM product_stock WHERE product_id = $1 AND ${stockFree()}`, [productId]))[0].n),
    unsoldStock: async (productId) => Number((await query(`SELECT count(*) AS n FROM product_stock WHERE product_id = $1 AND status <> 'sold'`, [productId]))[0].n),
    // ---- reseller API ----
    resellerMap: async () => (await query('SELECT sid, product_id, enabled, auto_off, price_uzs, price_stars FROM reseller_products')).map((r) => ({ ...r, price_uzs: r.price_uzs === null ? null : Number(r.price_uzs), price_stars: r.price_stars === null ? null : Number(r.price_stars) })),
    resellerPrice: (sid, uzs, stars) => query('UPDATE reseller_products SET price_uzs = $2, price_stars = $3, updated_at = now() WHERE sid = $1', [sid, uzs, stars]),
    async resellerUpsert(sid, productId, enabled) {
      await query(`INSERT INTO reseller_products (sid, product_id, enabled) VALUES ($1, $2, $3)
        ON CONFLICT (sid) DO UPDATE SET product_id = COALESCE(EXCLUDED.product_id, reseller_products.product_id), enabled = EXCLUDED.enabled, auto_off = FALSE, updated_at = now()`, [sid, productId, enabled]);
    },   // the admin's own choice: never undone by the automatic switch
    // the sync's automatic switch: off while the supplier has none (auto_off = TRUE), back on when it returns
    resellerAuto: (sid, enabled, autoOff) => query('UPDATE reseller_products SET enabled = $2, auto_off = $3, updated_at = now() WHERE sid = $1', [sid, enabled, autoOff]),
    async resellerOrderStart(externalId, productId, sid, cost) {
      return (await query(`INSERT INTO reseller_orders (external_id, product_id, sid, cost) VALUES ($1, $2, $3, $4) RETURNING id`, [externalId, productId, sid, cost]))[0];
    },
    resellerOrderDone: (externalId, status, supplierId, error) => query(`UPDATE reseller_orders SET status = $2, supplier_id = COALESCE($3, supplier_id), error = $4, tries = tries + 1 WHERE external_id = $1`,
      [externalId, status, supplierId || null, error ? String(error).slice(0, 300) : null]),
    // keep the received item (sealed) BEFORE it goes into stock: a failed insert can be retried, nothing bought is ever lost
    resellerOrderItem: (externalId, text) => { const s2 = sealer.seal({ text }); return query('UPDATE reseller_orders SET item_data = $2, item_enc = $3 WHERE external_id = $1', [externalId, s2.data, s2.enc]); },
    resellerOrderItemText(row) { const o = row?.item_data ? sealer.open(row.item_data, row.item_enc) : null; return o?.text || null; },
    // purchases whose outcome is unknown (re-asked) / received but not stocked (re-stocked); oldest first
    resellerOpen: () => query(`SELECT * FROM reseller_orders WHERE status IN ('pending', 'hold') AND created_at < now() - interval '20 seconds' ORDER BY id LIMIT 20`),
    resellerOpenCount: async (productId) => Number((await query(`SELECT count(*) AS n FROM reseller_orders WHERE product_id = $1 AND status IN ('pending', 'hold')`, [productId]))[0].n),
    resellerOrderAge: async (externalId) => Number((await query('SELECT extract(epoch from now() - created_at)::bigint AS s FROM reseller_orders WHERE external_id = $1', [externalId]))[0]?.s || 0),
    resellerOrders: (limit = 30) => query(`SELECT o.id, o.external_id, o.product_id, p.name AS product_name, o.sid, o.supplier_id, o.status, o.cost, o.error, o.tries,
      extract(epoch from o.created_at)::bigint AS created_at FROM reseller_orders o LEFT JOIN products p ON p.id = o.product_id ORDER BY o.id DESC LIMIT $1`, [limit]),
    async resellerStats() {
      const r = (await query(`SELECT count(*) FILTER (WHERE status = 'ok') AS ok, count(*) FILTER (WHERE status = 'failed') AS failed,
        COALESCE(sum(cost) FILTER (WHERE status = 'ok'), 0) AS spent FROM reseller_orders`))[0];
      return { ok: Number(r.ok), failed: Number(r.failed), spent: Number(r.spent) };
    },
    // only items nobody holds can be deleted (available, or a reservation that ran out); sold items are the audit trail
    async deleteStock(productId, stockId) {
      const r = await query(`DELETE FROM product_stock WHERE id = $1 AND product_id = $2 AND ${stockFree()} RETURNING id`, [stockId, productId]);
      await touchStock();
      return r.length > 0;
    },
    // admin list: { counts, items: [{ id, status, preview, note, created_at, sold_at, order, buyer, unreadable }], total, page, per }  (newest first)
    async listStock(productId, { status = 'all', page = 1, per = 25 } = {}) {
      const p = cache.products.get(productId);
      const delivery = p?.delivery || 'text';
      const cnt = (await query(`SELECT count(*) FILTER (WHERE ${stockAvail()}) AS available,
          count(*) FILTER (WHERE status = 'reserved' AND reserved_until >= now()) AS reserved,
          count(*) FILTER (WHERE status = 'sold') AS sold, count(*) AS total,
          count(*) FILTER (WHERE ${stockFree()} AND NOT ${readable()}) AS unreadable FROM product_stock WHERE product_id = $1`, [productId]))[0];
      const counts = { available: Number(cnt.available), reserved: Number(cnt.reserved), sold: Number(cnt.sold), total: Number(cnt.total) };
      const unreadable = Number(cnt.unreadable);   // free rows sealed with another / lost key: not for sale, listed so the admin can see and clear them
      // the "available" filter shows every free row (also the ones nobody can sell any more)
      const where = status === 'available' ? ` AND ${stockFree('s.')}` : status === 'reserved' ? ` AND s.status = 'reserved' AND s.reserved_until >= now()` : status === 'sold' ? ` AND s.status = 'sold'` : '';
      const total = status === 'all' ? counts.total : status === 'available' ? counts.available + unreadable : counts[status] ?? counts.total;
      const pg = Math.min(1e6, Math.max(1, Math.floor(Number(page)) || 1));
      const rows = await query(`SELECT s.id, s.data, s.enc, s.status, s.reserved_until, extract(epoch from s.created_at)::bigint AS created_at, extract(epoch from s.sold_at)::bigint AS sold_at,
          o.id AS order_id, o.public_id, u.telegram_id AS buyer_id, u.first_name, u.last_name, u.username,
          (s.status = 'reserved' AND (s.reserved_until IS NULL OR s.reserved_until < now())) AS expired
        FROM product_stock s LEFT JOIN orders o ON o.id = s.order_id LEFT JOIN users u ON u.telegram_id = o.user_id
        WHERE s.product_id = $1${where} ORDER BY s.id DESC LIMIT $2 OFFSET $3`, [productId, per, (pg - 1) * per]);
      const items = rows.map((r) => {
        const f = sealer.open(r.data, r.enc);
        const eff = r.status === 'reserved' && r.expired ? 'available' : r.status;
        const holder = eff === 'available' ? null : r;   // an expired reservation no longer belongs to its old order
        return {
          id: Number(r.id), status: eff, preview: f ? previewOf(delivery, f) : '', note: f?.note || '',
          created_at: Number(r.created_at), sold_at: r.sold_at === null ? null : Number(r.sold_at),
          order: holder && r.order_id ? { id: Number(r.order_id), public_id: r.public_id } : null,
          buyer: holder && r.buyer_id ? { id: Number(r.buyer_id), name: [r.first_name, r.last_name].filter(Boolean).join(' ') || String(r.buyer_id), username: r.username || '' } : null,
          unreadable: !f,
        };
      });
      return { counts, unreadable, items, total, page: pg, per };
    },
    // one item's fields for the admin ("reveal"): { found, fields } - fields is null when it cannot be decrypted
    async revealStock(productId, stockId) {
      const r = (await query('SELECT data, enc FROM product_stock WHERE id = $1 AND product_id = $2', [stockId, productId]))[0];
      return r ? { found: true, fields: sealer.open(r.data, r.enc) } : { found: false, fields: null };
    },
    // what the buyer of a paid order gets: { fields } | { unreadable: true } | { missing: true } (nothing is bound to the order)
    async itemFor(order) {
      const p = cache.products.get(order.product_id);
      if (!p || p.delivery === 'file') return { missing: true };
      if (p.stock_mode === 'shared') {
        if (!p.shared_data) return { missing: true };
        const f = sealer.open(p.shared_data, p.shared_enc);
        return f ? { fields: f } : { unreadable: true };
      }
      const r = (await query(`SELECT data, enc FROM product_stock WHERE order_id = $1 AND status = 'sold'`, [order.id]))[0];
      if (!r) return { missing: true };
      const f = sealer.open(r.data, r.enc);
      return f ? { fields: f } : { unreadable: true };
    },
    // free rows of the product that the current key cannot open: not for sale (sync, from the counters)
    unreadableCount: (productId) => cache.unread.get(productId) || 0,
    // can the shared payload of this product be opened right now? (sync; false when there is none)
    sharedOk: (productId) => cache.sharedOk.get(productId) === true,
    // key / storage health for the admin warnings: rows sealed with another or lost key, rows / payloads still stored in plain text
    async stockHealth() {
      const r = (await query(`SELECT
        (SELECT count(*) FROM product_stock WHERE NOT ${readable()}) AS unreadable_rows,
        (SELECT count(*) FROM product_stock WHERE NOT enc) AS plain_rows,
        (SELECT count(*) FROM products WHERE shared_data IS NOT NULL AND NOT shared_enc) AS plain_shared`))[0];
      const unreadableShared = [...cache.sharedOk.values()].filter((v) => !v).length;
      return { unreadableRows: Number(r.unreadable_rows), unreadableShared, plainRows: Number(r.plain_rows), plainShared: Number(r.plain_shared) };
    },
    // Seals every row / shared payload that is still stored in plain text (stock added before STOCK_KEY was set). Needs a configured key.
    // Returns { sealed, shared } (counts only). Safe to repeat; a row changed meanwhile is left alone.
    async sealPlainStock() {
      if (!sealer.configured) return { sealed: 0, shared: 0 };
      let sealed = 0; let shared = 0; let last = 0;
      for (;;) {
        const rows = await query(`SELECT s.id, s.data, p.delivery FROM product_stock s JOIN products p ON p.id = s.product_id WHERE NOT s.enc AND s.id > $1 ORDER BY s.id LIMIT 200`, [last]);
        if (!rows.length) break;
        for (const r of rows) {
          last = r.id;
          const f = sealer.open(r.data, false);
          if (!f || !ITEM_REQUIRED[r.delivery]) continue;
          const s = sealer.seal(f);
          try { sealed += (await query('UPDATE product_stock SET data = $2, enc = TRUE, kid = $3, fp = $4 WHERE id = $1 AND NOT enc AND data = $5 RETURNING id', [r.id, s.data, s.kid, fpOf(r.delivery, f), r.data])).length; }
          catch (e) { if (e.code !== '23505') throw e; }
        }
      }
      for (const p of [...cache.products.values()].filter((x) => x.shared_data && !x.shared_enc)) {
        const f = sealer.open(p.shared_data, false);
        if (!f) continue;
        const s = sealer.seal(f);
        shared += (await query('UPDATE products SET shared_data = $2, shared_enc = TRUE WHERE id = $1 AND NOT shared_enc AND shared_data = $3 RETURNING id', [p.id, s.data, p.shared_data])).length;
      }
      await reload();
      return { sealed, shared };
    },
    // how many items of the product cannot be decrypted with the current key (wrong / missing STOCK_KEY) - for the admin warning
    async unreadableStock(productId) {
      const rows = await query('SELECT data, enc FROM product_stock WHERE product_id = $1', [productId]);
      return rows.filter((r) => !sealer.open(r.data, r.enc)).length;
    },
    // is the shared payload of this product readable? 'none' | 'ok' | 'unreadable'
    sharedState(productId) {
      const p = cache.products.get(productId);
      if (!p?.shared_data) return 'none';
      return sealer.open(p.shared_data, p.shared_enc) ? 'ok' : 'unreadable';
    },

    // ---------- orders ----------
    // repeatable (AI subscriptions: the same customer may buy again) comes from the product's section
    async createOrder(userId, productId, method, amount, currency, status) {
      await ensureUser(query, userId);
      return (await query(
        'INSERT INTO orders (user_id, product_id, method, amount, currency, status, repeatable) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [userId, productId, method, amount, currency, status, isRepeatableProduct(productId)]))[0].id;
    },
    // an order that never got going (sold out right at creation) leaves no trace
    dropOrder: async (id) => (await query(`DELETE FROM orders WHERE id = $1 AND status IN ('pending', 'awaiting_receipt') RETURNING id`, [id])).length > 0,
    // a customer re-ordering the same stock product by card replaces their older unpaid card orders (and frees what those held).
    // keepId = the new order: only OLDER orders (id < keepId) are replaced, so two racing calls can never cancel each other; 0 = every one
    async supersedeCardOrders(userId, productId, keepId) {
      const r = await query(`WITH x AS (
          UPDATE orders SET status = 'cancelled', note = COALESCE(note || ' · ', '') || 'Almashtirildi'
           WHERE user_id = $1 AND product_id = $2 AND method = 'card' AND status = 'awaiting_receipt' AND ($3::bigint = 0 OR id < $3::bigint) RETURNING id),
        r AS (UPDATE product_stock SET status = 'available', order_id = NULL, reserved_until = NULL
               WHERE order_id IN (SELECT id FROM x) AND status = 'reserved' RETURNING id)
        SELECT (SELECT count(*) FROM x) AS n`, [userId, productId, keepId]);
      await touchStock();
      return Number(r[0].n);
    },
    getOrder: async (id) => (await query('SELECT * FROM orders WHERE id = $1', [id]))[0] || null,
    paidOrderFor: async (u, p) => (await query(`SELECT * FROM orders WHERE user_id = $1 AND product_id = $2 AND status = 'paid' LIMIT 1`, [u, p]))[0] || null,
    // payments timeline for the Profile tab: orders (every status) + wallet movements (top-ups, bonuses, refunds, admin)
    async userHistory(u, n = 40) {
      const rows = await query(`
        SELECT * FROM (
          SELECT 'order' AS kind, o.id, extract(epoch from COALESCE(o.paid_at, o.created_at))::bigint AS ts, p.name AS title,
                 o.method AS sub, o.amount::bigint AS amount, o.currency, o.status, o.public_id AS ref
            FROM orders o JOIN products p ON p.id = o.product_id WHERE o.user_id = $1 AND o.method <> 'grant'
          UNION ALL
          SELECT 'tx', t.id, extract(epoch from t.created_at)::bigint, t.type, COALESCE(t.note, ''), t.delta, t.currency, 'done', NULL
            FROM balance_tx t WHERE t.user_id = $1 AND t.type <> 'purchase'
        ) h ORDER BY ts DESC, id DESC LIMIT $2`, [u, n]);
      return rows.map((r) => ({ ...r, id: Number(r.id), ts: Number(r.ts), amount: Number(r.amount) }));
    },
    userPaid: (u) => query(`SELECT * FROM orders WHERE user_id = $1 AND status = 'paid' ORDER BY paid_at DESC`, [u]),
    latestAwaiting: async (u) => (await query(`SELECT * FROM orders WHERE user_id = $1 AND status = 'awaiting_receipt' ORDER BY id DESC LIMIT 1`, [u]))[0] || null,
    openClickOrder: async (u, p) => (await query(`SELECT * FROM orders WHERE user_id = $1 AND product_id = $2 AND method = 'click' AND status = 'pending' ORDER BY id DESC LIMIT 1`, [u, p]))[0] || null,
    // ---- Click transactions ----
    // Prepare: one row per click_trans_id (a repeated Prepare returns the same row)
    async clickPrepare(clickTransId, paydocId, orderId, amount) {
      const r = await query(`INSERT INTO click_transactions (click_trans_id, click_paydoc_id, order_id, amount) VALUES ($1, $2, $3, $4)
        ON CONFLICT (click_trans_id) DO UPDATE SET click_trans_id = EXCLUDED.click_trans_id RETURNING *`, [clickTransId, paydocId, orderId, amount]);
      return r[0];
    },
    clickTx: async (id) => (await query('SELECT * FROM click_transactions WHERE id = $1', [id]))[0] || null,
    // prepared -> completed | cancelled, exactly once; returns the row when THIS call changed it
    async clickFinish(id, status, note = null) {
      return (await query(`UPDATE click_transactions SET status = $2, note = COALESCE($3, note), completed_at = now() WHERE id = $1 AND status = 'prepared' RETURNING *`, [id, status, note]))[0] || null;
    },
    async clickStats() {
      const r = (await query(`SELECT count(*) FILTER (WHERE status = 'completed') AS paid, COALESCE(sum(amount) FILTER (WHERE status = 'completed'), 0) AS uzs,
        count(*) FILTER (WHERE status = 'completed' AND completed_at > now() - interval '24 hours') AS today, max(completed_at) FILTER (WHERE status = 'completed') AS last
        FROM click_transactions`))[0];
      return { paid: Number(r.paid), uzs: Number(r.uzs), today: Number(r.today), last: r.last ? Math.floor(new Date(r.last).getTime() / 1000) : null };
    },
    clickTxByTrans: async (clickTransId) => (await query('SELECT * FROM click_transactions WHERE click_trans_id = $1', [clickTransId]))[0] || null,
    // the money arrived but cannot buy the product: completed + follow-up 'undo' (refund), exactly once
    async clickCompleteUndo(id, note) {
      return (await query(`UPDATE click_transactions SET status = 'completed', completed_at = now(), followup = 'undo', note = $2 WHERE id = $1 AND status = 'prepared' RETURNING *`, [id, note]))[0] || null;
    },
    clickSetPaydoc: (id, paydoc) => query('UPDATE click_transactions SET click_paydoc_id = $2 WHERE id = $1 AND click_paydoc_id IS NULL', [id, paydoc]),
    // follow-up state machine: deliver -> delivering -> done | undo -> undoing -> done | manual. Returns the row when THIS call moved it.
    async clickFollowup(id, from, to, note = null) {
      return (await query(`UPDATE click_transactions SET followup = $3, note = COALESCE($4, note), followup_at = now() WHERE id = $1 AND followup = $2 RETURNING *`, [id, from, to, note]))[0] || null;
    },
    // unfinished follow-ups (a crash / an error after CLICK heard "success"): ready ones, and running ones stuck for over 10 minutes
    clickFollowupsDue: () => query(`SELECT * FROM click_transactions WHERE (followup IN ('deliver', 'undo') AND completed_at < now() - interval '1 minute')
      OR (followup IN ('delivering', 'undoing') AND followup_at < now() - interval '10 minutes') ORDER BY id LIMIT 20`),
    // refunded only when the order is still unpaid at THIS moment (never overwrites a payment that landed meanwhile)
    async closeOrderIfUnpaid(id, status, note) {
      const r = await query(`UPDATE orders SET status = $2, note = COALESCE(note || ' · ', '') || $3 WHERE id = $1 AND status <> 'paid' RETURNING id`, [id, status, note || '']);
      if (r.length && (await api.releaseStock(id))) await touchStock();
      return r.length > 0;
    },
    clickTxOfOrder: async (orderId) => (await query(`SELECT * FROM click_transactions WHERE order_id = $1 AND status = 'completed' ORDER BY id DESC LIMIT 1`, [orderId]))[0] || null,
    openStarsOrder: async (u, p) => (await query(`SELECT * FROM orders WHERE user_id = $1 AND product_id = $2 AND method = 'stars' AND status = 'pending' ORDER BY id DESC LIMIT 1`, [u, p]))[0] || null,
    // an order that ends cancelled / rejected / back to awaiting_receipt frees its reserved stock item at once ('refunded' keeps it sold)
    async setStatus(id, s) {
      await query('UPDATE orders SET status = $2 WHERE id = $1', [id, s]);
      if (s === 'cancelled' || s === 'rejected' || s === 'awaiting_receipt') { if (await api.releaseStock(id)) await touchStock(); }
    },
    // the money is in but nothing can be given: the order is closed as refunded (Telegram already returned the Stars) ...
    async markRefunded(id, chargeId, note) {
      await query(`UPDATE orders SET status = 'refunded', charge_id = COALESCE($2, charge_id), note = COALESCE(note || ' · ', '') || $3 WHERE id = $1`, [id, chargeId || null, note || '']);
    },
    // ... or parked in 'review' (keeps the charge id) so an admin can refund by hand / approve it after restocking
    async holdOrder(id, chargeId, note) {
      await query(`UPDATE orders SET status = 'review', charge_id = COALESCE($2, charge_id), note = COALESCE(note || ' · ', '') || $3 WHERE id = $1`, [id, chargeId || null, note || '']);
    },
    // an order that cannot be completed any more (e.g. the customer got the product another way): final status + a note for the admin, stock freed
    async closeOrder(id, status, note) {
      await query('UPDATE orders SET status = $2, note = COALESCE(note || \' · \', \'\') || $3 WHERE id = $1', [id, status, note || '']);
      if (await api.releaseStock(id)) await touchStock();
    },
    // the receipt waits for the admin: its stock item stays reserved for a day (not only for the 2 h payment window).
    // A customer may have ONE long (24 h) hold in review; a second receipt only gets the short hold. A hold that lapsed meanwhile
    // (the payment window is shorter than the time a bank transfer can take) is taken again if an item is still free.
    async setReceipt(id, fileId, kind) {
      const o = (await query(`UPDATE orders SET receipt_file_id = $2, receipt_kind = $3, status = 'review' WHERE id = $1 RETURNING user_id, product_id`, [id, fileId, kind]))[0];
      if (!o || !needsStock(cache.products.get(o.product_id))) return;
      const other = (await query(`SELECT 1 FROM product_stock s JOIN orders x ON x.id = s.order_id
        WHERE x.user_id = $1 AND x.id <> $2 AND x.status = 'review' AND s.status = 'reserved' AND s.reserved_until > now() + ($3::int * interval '1 second') LIMIT 1`, [o.user_id, id, STOCK_REVIEW_SHORT_SEC])).length > 0;
      await api.reserveStock(id, o.product_id, other ? STOCK_REVIEW_SHORT_SEC : STOCK_REVIEW_HOLD_SEC, { exclusive: true });
    },
    setDelivered: (id, v) => query('UPDATE orders SET delivered = $2 WHERE id = $1', [id, v]),
    recentOrders: (n) => query('SELECT * FROM orders ORDER BY id DESC LIMIT $1', [n]),
    // customer came back to an unpaid order: restart its payment window
    renewOrder: (id) => query(`UPDATE orders SET created_at = now() WHERE id = $1 AND status IN ('pending', 'awaiting_receipt')`, [id]),
    getOrderByPublicId: async (pid) => (await query('SELECT * FROM orders WHERE public_id = $1', [String(pid).toUpperCase()]))[0] || null,
    // 'P-XXXXXXXX' or a plain numeric id
    async findOrder(ref) {
      const r = String(ref).trim();
      if (/^\d+$/.test(r)) return (await query('SELECT * FROM orders WHERE id = $1', [Number(r)]))[0] || null;
      return (await query('SELECT * FROM orders WHERE public_id = $1', [r.toUpperCase()]))[0] || null;
    },
    // orders still waiting for the customer's payment for longer than ttl are cancelled; returns what was cancelled
    // (their reserved stock items go back on sale in the same statement)
    async expireStale(ttlSec) {
      const rows = await query(
        `WITH x AS (
           UPDATE orders SET status = 'cancelled', note = COALESCE(note || ' · ', '') || 'Vaqt tugadi'
            WHERE status IN ('pending', 'awaiting_receipt') AND created_at < now() - ($1::int * interval '1 second')
            RETURNING id, public_id, user_id, product_id, method, amount, currency),
         r AS (UPDATE product_stock SET status = 'available', order_id = NULL, reserved_until = NULL
                WHERE order_id IN (SELECT id FROM x) AND status = 'reserved' RETURNING id)
         SELECT * FROM x`, [ttlSec]);
      if (rows.length) await touchStock();
      return rows;
    },
    async recentCancelled(userId, withinSec = 86400) {
      return (await query(`SELECT id, public_id, product_id FROM orders WHERE user_id = $1 AND status = 'cancelled' AND method = 'card'
        AND created_at > now() - ($2::int * interval '1 second') ORDER BY id DESC LIMIT 1`, [userId, withinSec]))[0] || null;
    },

    // Marks an order paid exactly once and pays the referral bonus. Returns { transitioned, bonus, referrerId }.
    // A stock product's order also turns its reserved item (or, when it lost the reservation, the oldest free one) into 'sold' in the
    // same transaction. No item left -> everything is rolled back and the call throws an error with code 'NO_STOCK' (core refunds / reports).
    async markPaid(id, chargeId) {
      const st = { stocked: false };
      const r = await tx((q) => paidInTx(q, id, chargeId, st));
      if (st.stocked) await touchStock();
      return r;
    },
    // CLICK Complete: the transaction turns 'completed' (follow-up 'deliver') and the order 'paid' in ONE database transaction:
    // either both are stored or neither (a crash in between can never leave CLICK's money without an order). -> { claimed, transitioned, ... }
    // NO_STOCK / a unique violation (already owned) roll everything back and throw, like markPaid.
    async clickCompletePay(txId, orderId, chargeId) {
      const st = { stocked: false };
      const r = await tx(async (q) => {
        if (!(await q(`UPDATE click_transactions SET status = 'completed', completed_at = now(), followup = 'deliver' WHERE id = $1 AND status = 'prepared' RETURNING id`, [txId])).length) return { claimed: false };
        const p = await paidInTx(q, orderId, chargeId, st);
        if (!p.transitioned) await q(`UPDATE click_transactions SET followup = 'undo', note = 'order already paid' WHERE id = $1`, [txId]);   // a second CLICK payment for one order
        return { claimed: true, ...p };
      });
      if (st.stocked) await touchStock();
      return r;
    },

    // Buy with bot balance: atomic (balance debit + paid order + stock item + referral bonus). Errors: 'insufficient' | 'owned' | 'soldout'.
    async payWithBalance(userId, productId, amountUzs) {
      const repeatable = isRepeatableProduct(productId);
      if (!repeatable && await api.paidOrderFor(userId, productId)) return { error: 'owned' };
      const stocked = needsStock(cache.products.get(productId));
      try {
        const r = await tx(async (q) => {
          if (repeatable) await guardRebuy(q, userId, productId, 'UZS');
          const o = (await q(`INSERT INTO orders (user_id, product_id, method, amount, currency, status, repeatable) VALUES ($1,$2,'balance',$3,'UZS','pending',$4) RETURNING *`, [userId, productId, amountUzs, repeatable]))[0];
          if (stocked && !(await takeStock(q, o.id, productId))) throw noStock();
          await q(`SELECT credit_balance($1, $2, 'purchase', $3, $4)`, [userId, -amountUzs, o.id, `Xarid: ${productId}`]);
          await q(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [o.id]);
          const bonus = Number((await q('SELECT pay_referral_bonus($1) AS b', [o.id]))[0].b) || 0;
          const referrerId = bonus > 0 ? (await q('SELECT referred_by FROM users WHERE telegram_id = $1', [userId]))[0].referred_by : null;
          await q(`INSERT INTO events (user_id, src, name, target) VALUES ($1, 'srv', 'paid', $2)`, [userId, productId]);
          return { order: { ...o, status: 'paid' }, bonus, referrerId };
        });
        if (stocked) await touchStock();
        return r;
      } catch (e) {
        if (e.code === 'NO_STOCK') return { error: 'soldout' };
        if (e.code === 'DUPLICATE') return { error: 'duplicate' };
        if (e.code === 'P0001') return { error: 'insufficient' };
        if (e.code === '23505') return { error: 'owned' };
        throw e;
      }
    },

    // ---------- download links ----------
    async createDownload(order, ttlSec = 7 * 86400, maxUses = 10) {
      const token = crypto.randomBytes(24).toString('base64url');
      await query('INSERT INTO downloads (token, order_id, product_id, user_id, expires_at, max_uses) VALUES ($1,$2,$3,$4, to_timestamp($5), $6)',
        [token, order.id, order.product_id, order.user_id, now() + ttlSec, maxUses]);
      return token;
    },
    getDownload: async (t) => (await query(
      'SELECT token, order_id, product_id, user_id, uses, max_uses, extract(epoch from expires_at)::bigint AS expires_at FROM downloads WHERE token = $1', [t]))[0] || null,
    useDownload: (t) => query('UPDATE downloads SET uses = uses + 1 WHERE token = $1', [t]),

    // ---------- settings / file cache (cached) ----------
    getSetting: (k) => cache.settings.get(k) ?? null,
    async setSetting(k, v) {
      await query('INSERT INTO settings (k, v) VALUES ($1,$2) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v', [k, String(v)]);
      cache.settings.set(k, String(v));
    },
    getCache: (k) => cache.files.get(k) ?? null,
    async putCache(k, v) {
      cache.files.set(k, v);
      await query('INSERT INTO file_cache (k, file_id) VALUES ($1,$2) ON CONFLICT (k) DO UPDATE SET file_id = EXCLUDED.file_id', [k, v]).catch((e) => console.error('[cache]', e.message));
    },

    // ---------- admin panel queries ----------
    async adminDashboard() {
      const stats = await api.stats();
      // n = plugins sold (every payment method); uzs / stars = REAL income only (see revenue_events)
      const sales = await query(`SELECT d, sum(n)::bigint AS n, sum(uzs)::bigint AS uzs, sum(stars)::bigint AS stars FROM (
          SELECT to_char(date_trunc('day', paid_at), 'YYYY-MM-DD') AS d, count(*)::bigint AS n, 0::bigint AS uzs, 0::bigint AS stars
            FROM orders WHERE status = 'paid' AND method <> 'grant' AND paid_at > now() - interval '30 days' GROUP BY 1
          UNION ALL
          SELECT to_char(date_trunc('day', ts), 'YYYY-MM-DD'), 0::bigint, sum(uzs)::bigint, sum(stars)::bigint
            FROM revenue_events WHERE ts > now() - interval '30 days' GROUP BY 1
        ) x GROUP BY d ORDER BY d`);
      const signups = await query(`SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS d, count(*) AS n
        FROM users WHERE created_at > now() - interval '30 days' GROUP BY 1 ORDER BY 1`);
      const pending = await api.adminOrders({ status: 'review', limit: 20, offset: 0 });
      const recent = await api.adminOrders({ status: null, limit: 8, offset: 0 });
      const inviters = await query(`SELECT u.telegram_id, u.first_name, u.username, count(*)::bigint AS n, COALESCE(sum(r.total_bonus), 0)::bigint AS earned, COALESCE(sum(r.bonus_stars), 0)::bigint AS stars, count(*) FILTER (WHERE r.status = 'rewarded')::bigint AS rewarded
        FROM referrals r JOIN users u ON u.telegram_id = r.referrer_id GROUP BY u.telegram_id, u.first_name, u.username ORDER BY n DESC, earned DESC LIMIT 5`);
      return { stats, sales, signups, pending: pending.rows, recent: recent.rows, inviters };
    },
    // every payment event of every customer: orders (all statuses) + wallet movements (top-ups, bonuses, refunds, admin)
    async adminPayments({ type = '', cur = '', q = '', limit = 25, offset = 0 }) {
      const params = []; const conds = [];
      if (type === 'order') conds.push(`kind = 'order'`);
      else if (type === 'topup') conds.push(`kind = 'tx' AND title = 'topup'`);
      else if (type === 'bonus') conds.push(`kind = 'tx' AND title = 'referral'`);
      else if (type === 'admin') conds.push(`kind = 'tx' AND title = 'admin'`);
      else if (type === 'promo') conds.push(`kind = 'tx' AND title = 'promo'`);
      else if (type === 'refund') conds.push(`((kind = 'tx' AND title = 'refund') OR (kind = 'order' AND status = 'refunded'))`);
      if (cur === 'XTR' || cur === 'UZS') { params.push(cur); conds.push(`currency = $${params.length}`); }
      const qq = String(q).trim();
      if (qq) {
        params.push(`%${qq.toLowerCase().replace(/^@/, '').replace(/[\\%_]/g, (m) => '\\' + m)}%`, /^#?\d+$/.test(qq) ? qq.replace(/\D/g, '') : 'x');
        const a = params.length - 1, b = params.length;
        conds.push(`(lower(coalesce(ref,'')) LIKE $${a} OR lower(coalesce(username,'')) LIKE $${a} OR lower(first_name) LIKE $${a} OR user_id::text = $${b})`);
      }
      const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
      const base = `WITH h AS (
        SELECT 'order' AS kind, o.id, extract(epoch from COALESCE(o.paid_at, o.created_at))::bigint AS ts, p.name AS title, o.method AS sub,
               o.amount::bigint AS amount, o.currency, o.status, o.public_id AS ref, o.user_id, u.first_name, u.last_name, u.username, FALSE AS paid_real, o.delivered
          FROM orders o JOIN products p ON p.id = o.product_id JOIN users u ON u.telegram_id = o.user_id WHERE o.method <> 'grant'
        UNION ALL
        SELECT 'tx', t.id, extract(epoch from t.created_at)::bigint, t.type, COALESCE(t.note, ''), t.delta, t.currency, 'done', NULL, t.user_id, u.first_name, u.last_name, u.username, t.paid_real, TRUE
          FROM balance_tx t JOIN users u ON u.telegram_id = t.user_id WHERE t.type <> 'purchase'
      )`;
      const sum = (await query(`${base} SELECT count(*) AS total,
          COALESCE(sum(amount) FILTER (WHERE kind = 'order' AND status = 'paid' AND currency = 'UZS'), 0)::bigint AS uzs_sales,
          COALESCE(sum(amount) FILTER (WHERE kind = 'order' AND status = 'paid' AND currency = 'XTR'), 0)::bigint AS stars_sales,
          COALESCE(sum(amount) FILTER (WHERE kind = 'tx' AND title = 'topup' AND currency = 'XTR'), 0)::bigint AS topups
        FROM h ${where}`, params))[0];
      const rows = await query(`${base} SELECT * FROM h ${where} ORDER BY ts DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, offset]);
      for (const r of rows) { r.id = Number(r.id); r.ts = Number(r.ts); r.amount = Number(r.amount); }
      return { rows, total: Number(sum.total), sum: { uzs_sales: Number(sum.uzs_sales), stars_sales: Number(sum.stars_sales), topups: Number(sum.topups) } };
    },
    // ---------- promo codes ----------
    promoNormalize: (c) => String(c ?? '').toUpperCase().replace(/\s+/g, ''),
    async listPromos() {
      return (await query(`SELECT *, extract(epoch from starts_at)::bigint AS starts, extract(epoch from expires_at)::bigint AS expires,
        extract(epoch from created_at)::bigint AS created FROM promo_codes ORDER BY id DESC`)).map(promoRow);
    },
    async getPromo(id) { const r = (await query('SELECT *, extract(epoch from starts_at)::bigint AS starts, extract(epoch from expires_at)::bigint AS expires, extract(epoch from created_at)::bigint AS created FROM promo_codes WHERE id = $1', [id]))[0]; return r ? promoRow(r) : null; },
    async savePromo(id, f) {   // id = null -> create. Returns { promo } | { error: 'exists' }
      const vals = [f.code, f.stars, f.uzs, f.max_uses, f.audience, f.audience === 'ids' ? f.allowed_ids : null, f.starts_at, f.expires_at, f.active, f.note];
      try {
        const r = id
          ? await query(`UPDATE promo_codes SET code=$1, stars=$2, uzs=$3, max_uses=$4, audience=$5, allowed_ids=$6, starts_at=$7, expires_at=$8, active=$9, note=$10 WHERE id=$11 RETURNING id`, [...vals, id])
          : await query(`INSERT INTO promo_codes (code, stars, uzs, max_uses, audience, allowed_ids, starts_at, expires_at, active, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, vals);
        return r.length ? { promo: await api.getPromo(r[0].id) } : { error: 'notfound' };
      } catch (e) { if (e.code === '23505') return { error: 'exists' }; throw e; }
    },
    async deletePromo(id) { return (await query('DELETE FROM promo_codes WHERE id = $1 RETURNING id', [id])).length > 0; },
    promoRedemptions: (id) => query(`SELECT r.user_id, r.stars, r.uzs, extract(epoch from r.created_at)::bigint AS created_at, u.first_name, u.last_name, u.username
      FROM promo_redemptions r JOIN users u ON u.telegram_id = r.user_id WHERE r.promo_id = $1 ORDER BY r.id DESC LIMIT 200`, [id]),
    // Atomic redeem. Returns { stars, uzs, code } or { error: notfound|inactive|notstarted|expired|exhausted|used|audience|blocked }
    async redeemPromo(userId, rawCode) {
      const code = api.promoNormalize(rawCode);
      if (!/^[A-Z0-9_-]{3,32}$/.test(code)) return { error: 'notfound' };
      try {
        return await tx(async (q) => {
          const p = (await q('SELECT * FROM promo_codes WHERE code = $1 FOR UPDATE', [code]))[0];
          if (!p) return { error: 'notfound' };
          const u = (await q('SELECT is_blocked FROM users WHERE telegram_id = $1', [userId]))[0];
          if (!u || u.is_blocked) return { error: 'blocked' };
          if (!p.active) return { error: 'inactive' };
          const nowMs = Date.now();
          if (p.starts_at && new Date(p.starts_at).getTime() > nowMs) return { error: 'notstarted' };
          if (p.expires_at && new Date(p.expires_at).getTime() <= nowMs) return { error: 'expired' };
          if ((await q('SELECT 1 FROM promo_redemptions WHERE promo_id = $1 AND user_id = $2', [p.id, userId])).length) return { error: 'used' };
          if (p.max_uses && p.used_count >= p.max_uses) return { error: 'exhausted' };
          if (p.audience === 'ids' && !(p.allowed_ids || []).map(Number).includes(Number(userId))) return { error: 'audience' };
          if (p.audience === 'new' || p.audience === 'buyers') {
            const has = (await q(`SELECT 1 FROM orders WHERE user_id = $1 AND status = 'paid' AND method <> 'grant' LIMIT 1`, [userId])).length > 0;
            if ((p.audience === 'new' && has) || (p.audience === 'buyers' && !has)) return { error: 'audience' };
          }
          await q('INSERT INTO promo_redemptions (promo_id, user_id, stars, uzs) VALUES ($1,$2,$3,$4)', [p.id, userId, p.stars, p.uzs]);
          await q('UPDATE promo_codes SET used_count = used_count + 1 WHERE id = $1', [p.id]);
          const note = `Promokod: ${p.code}`;
          let balance = null, stars = null;
          if (Number(p.uzs) > 0) balance = Number((await q(`SELECT credit_balance($1, $2, 'promo', NULL, $3) AS b`, [userId, Number(p.uzs), note]))[0].b);
          if (Number(p.stars) > 0) stars = Number((await q(`SELECT credit_stars($1, $2, 'promo', NULL, $3) AS b`, [userId, Number(p.stars), note]))[0].b);
          return { code: p.code, stars: Number(p.stars), uzs: Number(p.uzs), balance, starsBalance: stars };
        });
      } catch (e) { if (e.code === '23505') return { error: 'used' }; throw e; }
    },
    // ---------- analytics ----------
    // Mini App batch: events = [{ n, t, ago }] (ago = ms before "now"), validated by the caller
    async trackApp(userId, sid, events) {
      if (!events.length) return;
      await query(`INSERT INTO events (ts, user_id, sid, src, name, target)
        SELECT now() - (x.ago * interval '1 millisecond'), $1, $2, 'app', x.n, x.t FROM unnest($3::text[], $4::text[], $5::int[]) AS x(n, t, ago)`,
      [userId, sid, events.map((e) => e.n), events.map((e) => e.t), events.map((e) => e.ago)]);
    },
    // product page opened: the first time per person counts (returns how many NEW views were added)
    async addProductViews(userId, ids) {
      const list = [...new Set((ids || []).map((x) => String(x || '').slice(0, 64)).filter(Boolean))].slice(0, 20);
      if (!list.length) return 0;
      return (await query(`INSERT INTO product_views (product_id, user_id) SELECT unnest($2::text[]), $1 ON CONFLICT DO NOTHING RETURNING 1 AS x`, [userId, list])).length;
    },
    // product id -> people who opened it
    async productViewCounts() {
      return new Map((await query('SELECT product_id, count(*) AS n FROM product_views GROUP BY product_id')).map((r) => [r.product_id, Number(r.n)]));
    },
    // ---------- text-to-speech (src/tts.mjs) ----------
    // Reserve one generation: under a lock on the customer's row, take what is left of today's free allowance, charge the rest from
    // the so'm balance and record a 'pending' job. -> { job, cost, freeChars, balance } | { error: 'insufficient', cost, balance } | { error: 'user' }
    async ttsReserve(userId, { text, chars, voiceId, voiceName = '', speed = 1, model = '', format = 'mp3', source = 'bot', freeDaily = 0, price = 0, dayStart, exempt = false, maxCost = null }) {
      try {
        return await tx(async (q) => {
          const u = (await q('SELECT balance_uzs FROM users WHERE telegram_id = $1 FOR UPDATE', [userId]))[0];
          if (!u) return { error: 'user' };
          const used = Number((await q(`SELECT COALESCE(sum(free_chars), 0) AS n FROM tts_jobs WHERE user_id = $1 AND status <> 'failed' AND created_at >= $2`, [userId, dayStart]))[0].n);
          const freeChars = exempt ? chars : Math.max(0, Math.min(chars, freeDaily - used));
          const cost = exempt ? 0 : Math.ceil(((chars - freeChars) * price) / 1000);
          let balance = Number(u.balance_uzs);
          if (maxCost !== null && maxCost !== undefined && Number.isFinite(Number(maxCost)) && cost > Number(maxCost)) return { error: 'price', cost, balance };
          if (cost > balance) return { error: 'insufficient', cost, balance };
          const job = (await q(`INSERT INTO tts_jobs (user_id, source, text, chars, free_chars, cost_uzs, voice_id, voice_name, speed, model, format)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, [userId, source, text, chars, freeChars, cost, voiceId, voiceName, speed, model, format === 'wav' ? 'wav' : 'mp3']))[0];
          if (cost > 0) balance = Number((await q(`SELECT credit_balance($1, $2, 'purchase', NULL, $3) AS b`, [userId, -cost, `Ovoz #${job.id}: ${chars} belgi`]))[0].b);
          return { job, cost, freeChars, balance };
        });
      } catch (e) { if (e.code === 'P0001') return { error: 'insufficient', cost: null, balance: null }; throw e; }
    },
    async ttsDone(id, { fileId = null, sizeBytes = null, duration = null, model = null, pieces = null, waitMs = null, slowMs = null, n429 = null, audioKey = null } = {}) {
      const int = (v) => (Number.isFinite(Number(v)) && v !== null ? Math.round(Number(v)) : null);
      return (await query(`UPDATE tts_jobs SET status = 'ok', file_id = COALESCE($2, file_id), size_bytes = $3, duration = $4, model = COALESCE($5, model), done_at = now(),
        pieces = $6, wait_ms = $7, slow_ms = $8, n429 = $9, audio_key = $10 WHERE id = $1 AND status = 'pending' RETURNING *`, [id, fileId, sizeBytes, duration, model, int(pieces), int(waitMs), int(slowMs), int(n429), audioKey]))[0] || null;
    },
    // admin -> Ovoz -> Tezlik: how long generations took in the period (request -> file ready), by text length too
    async ttsSpeed(days = 7) {
      const since = new Date(Date.now() - days * 86400e3).toISOString();
      const secs = 'extract(epoch from (done_at - created_at))';
      const r = (await query(`SELECT count(*)::int AS n, avg(${secs}) AS avg_s, percentile_cont(0.5) WITHIN GROUP (ORDER BY ${secs}) AS p50,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY ${secs}) AS p90, max(${secs}) AS max_s, avg(wait_ms) / 1000.0 AS wait_s, max(wait_ms) / 1000.0 AS wait_max,
        COALESCE(sum(n429), 0)::int AS n429, avg(pieces) AS pieces, avg(slow_ms) / 1000.0 AS slow_s
        FROM tts_jobs WHERE status = 'ok' AND done_at IS NOT NULL AND created_at >= $1`, [since]))[0];
      const by = await query(`SELECT CASE WHEN chars <= 300 THEN 's' WHEN chars <= 1000 THEN 'm' ELSE 'l' END AS b, count(*)::int AS n, avg(${secs}) AS avg_s
        FROM tts_jobs WHERE status = 'ok' AND done_at IS NOT NULL AND created_at >= $1 GROUP BY 1`, [since]);
      const f = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
      const failed = Number((await query(`SELECT count(*)::int AS n FROM tts_jobs WHERE status = 'failed' AND created_at >= $1`, [since]))[0].n);
      return { days, n: r.n, failed, avg: f(r.avg_s), p50: f(r.p50), p90: f(r.p90), max: f(r.max_s), wait: f(r.wait_s), waitMax: f(r.wait_max), n429: r.n429, pieces: f(r.pieces), slow: f(r.slow_s),
        by: Object.fromEntries(['s', 'm', 'l'].map((k) => { const x = by.find((y) => y.b === k); return [k, x ? { n: x.n, avg: f(x.avg_s) } : { n: 0, avg: null }]; })) };
    },
    setTtsFile: (id, fileId) => query('UPDATE tts_jobs SET file_id = $2 WHERE id = $1', [id, fileId]),
    // a failed generation: the free characters count again and the money goes back (once: only a 'pending' job is failed)
    async ttsFail(id, error) {
      return tx(async (q) => {
        const j = (await q(`UPDATE tts_jobs SET status = 'failed', error = $2, done_at = now() WHERE id = $1 AND status = 'pending' RETURNING *`, [id, String(error || '').slice(0, 300)]))[0];
        if (!j) return null;
        let balance = null;
        if (Number(j.cost_uzs) > 0) balance = Number((await q(`SELECT credit_balance($1, $2, 'refund', NULL, $3) AS b`, [j.user_id, Number(j.cost_uzs), `Ovoz #${j.id} qaytarildi`]))[0].b);
        return { job: j, refunded: Number(j.cost_uzs), balance };
      });
    },
    // made but could not be delivered anywhere (bot chat only): treated as failed, money + free characters back
    async ttsUndeliverable(id, error) {
      await query(`UPDATE tts_jobs SET status = 'pending' WHERE id = $1 AND status = 'ok'`, [id]);
      return api.ttsFail(id, error);
    },
    // jobs left 'pending' by a restart: failed + refunded
    async ttsFailStale(minutes = 10, alive = []) {   // alive: jobs this process is still working on (queued behind busy Fish slots)
      const keep = new Set(alive.map(Number));
      const ids = (await query(`SELECT id FROM tts_jobs WHERE status = 'pending' AND created_at < now() - ($1 || ' minutes')::interval`, [String(minutes)])).map((r) => r.id).filter((id) => !keep.has(Number(id)));
      for (const id of ids) await api.ttsFail(id, 'interrupted');
      return ids.length;
    },
    ttsGet: async (id) => (await query('SELECT * FROM tts_jobs WHERE id = $1', [id]))[0] || null,
    ttsJobAdmin: async (id) => (await query(`SELECT j.*, extract(epoch from j.created_at)::bigint AS created, extract(epoch from j.done_at)::bigint AS done,
      u.first_name, u.last_name, u.username FROM tts_jobs j LEFT JOIN users u ON u.telegram_id = j.user_id WHERE j.id = $1`, [id]))[0] || null,
    async ttsFreeUsed(userId, dayStart) {
      return Number((await query(`SELECT COALESCE(sum(free_chars), 0) AS n FROM tts_jobs WHERE user_id = $1 AND status <> 'failed' AND created_at >= $2`, [userId, dayStart]))[0].n);
    },
    // ---- website sessions (src/weblogin.mjs) ----
    webSessionAdd: (hash, userId, ua = '') => query('INSERT INTO web_sessions (id_hash, user_id, ua) VALUES ($1, $2, $3)', [hash, userId, String(ua).slice(0, 80)]),
    // the customer behind a session that was used within `days` (sliding: last_seen is moved on at most once an hour)
    webSessionUser: async (hash, days = 30) => {
      const r = (await query(`SELECT u.telegram_id, u.first_name, u.last_name, u.username, u.is_blocked, s.last_seen_at < now() - interval '1 hour' AS stale
        FROM web_sessions s JOIN users u ON u.telegram_id = s.user_id WHERE s.id_hash = $1 AND s.last_seen_at > now() - make_interval(days => $2)`, [hash, days]))[0];
      if (!r) return null;
      if (r.stale) await query('UPDATE web_sessions SET last_seen_at = now() WHERE id_hash = $1', [hash]);
      delete r.stale; return r;
    },
    webSessionDel: (hash) => query('DELETE FROM web_sessions WHERE id_hash = $1', [hash]),
    webSessionDelUser: async (userId) => (await query('DELETE FROM web_sessions WHERE user_id = $1 RETURNING 1', [userId])).length,
    webSessionCount: async (userId) => Number((await query('SELECT count(*)::int AS n FROM web_sessions WHERE user_id = $1', [userId]))[0]?.n) || 0,
    // ---- MCP keys (src/mcp.mjs) ----
    mcpKeySet: async (userId, hash) => (await query(`INSERT INTO mcp_keys (user_id, key_hash) VALUES ($1, $2)
      ON CONFLICT (user_id) DO UPDATE SET key_hash = EXCLUDED.key_hash, created_at = now(), last_used_at = NULL, uses = 0 RETURNING user_id`, [userId, hash])).length > 0,
    mcpKeyDel: async (userId) => (await query('DELETE FROM mcp_keys WHERE user_id = $1 RETURNING user_id', [userId])).length > 0,
    mcpKeyInfo: async (userId) => (await query(`SELECT extract(epoch from created_at)::bigint AS created, extract(epoch from last_used_at)::bigint AS used, uses FROM mcp_keys WHERE user_id = $1`, [userId]))[0] || null,
    // the customer behind a key (blocked ones too: the caller refuses them); counts the use
    mcpKeyUser: async (hash) => {
      const u = (await query(`UPDATE mcp_keys k SET last_used_at = now(), uses = k.uses + 1 FROM users u
        WHERE k.key_hash = $1 AND u.telegram_id = k.user_id RETURNING u.telegram_id, u.first_name, u.lang, u.is_blocked`, [hash]))[0] || null;
      if (u) await query('UPDATE users SET last_seen = now() WHERE telegram_id = $1', [u.telegram_id]);   // MCP use counts as activity
      return u;
    },
    ttsHistory: (userId, n = 12) => query(`SELECT id, source, text, chars, free_chars, cost_uzs, voice_id, voice_name, speed, format, status, duration, extract(epoch from created_at)::bigint AS created_at
      FROM tts_jobs WHERE user_id = $1 AND status = 'ok' ORDER BY id DESC LIMIT $2`, [userId, n]),
    async setTtsPrefs(userId, { voice, speed, format, vlang } = {}) {
      const f = format === 'wav' || format === 'mp3' ? format : null;
      const l = ['uz', 'en', 'ru', 'other'].includes(vlang) ? vlang : null;
      await query('UPDATE users SET tts_voice = COALESCE($2, tts_voice), tts_speed = COALESCE($3, tts_speed), tts_format = COALESCE($4, tts_format), tts_vlang = COALESCE($5, tts_vlang) WHERE telegram_id = $1',
        [userId, voice ?? null, speed ?? null, f, l]);
    },
    getTtsPrefs: async (userId) => (await query('SELECT tts_voice, tts_speed, tts_format, tts_vlang FROM users WHERE telegram_id = $1', [userId]))[0] || null,
    // admin: totals for a period + the latest jobs
    async ttsStats(days = 7) {
      const since = new Date(Date.now() - days * 86400e3).toISOString();
      const r = (await query(`SELECT count(*) FILTER (WHERE status = 'ok') AS ok, count(*) FILTER (WHERE status = 'failed') AS failed,
        COALESCE(sum(chars) FILTER (WHERE status = 'ok'), 0) AS chars, COALESCE(sum(octet_length(text)) FILTER (WHERE status = 'ok'), 0) AS bytes,
        COALESCE(sum(cost_uzs) FILTER (WHERE status = 'ok'), 0) AS revenue, count(DISTINCT user_id) FILTER (WHERE status = 'ok') AS users
        FROM tts_jobs WHERE created_at >= $1`, [since]))[0];
      const recent = await query(`SELECT j.id, j.user_id, u.first_name, u.username, j.source, left(j.text, 120) AS text, j.chars, j.cost_uzs, j.voice_name, j.status, j.error,
        extract(epoch from j.created_at)::bigint AS created_at, j.duration,
        -- how long the generation took (request -> file ready / failed); still running: seconds so far
        round(extract(epoch from (COALESCE(j.done_at, now()) - j.created_at)))::int AS took
        FROM tts_jobs j LEFT JOIN users u ON u.telegram_id = j.user_id ORDER BY j.id DESC LIMIT 25`);
      return { days, ok: Number(r.ok), failed: Number(r.failed), chars: Number(r.chars), bytes: Number(r.bytes), revenue: Number(r.revenue), users: Number(r.users), recent };
    },
    // ---- automatic broadcasts (src/schedule.mjs decides the times; src/admin.mjs sends) ----
    schedList: async () => (await query(`SELECT ${SCHED_COLS} FROM scheduled_messages ORDER BY id`)).map(schedRow),
    schedGet: async (id) => schedRow((await query(`SELECT ${SCHED_COLS} FROM scheduled_messages WHERE id = $1`, [id]))[0]) || null,
    schedCount: async () => Number((await query('SELECT count(*) AS n FROM scheduled_messages'))[0].n),
    // f = { title, enabled, text, buttons, seg, silent, media, schedule, nextRunAt }: slot_at starts equal to next_run_at
    async schedCreate(f) {
      return schedRow((await query(`INSERT INTO scheduled_messages (title, enabled, text, buttons, seg, silent, media, schedule, next_run_at, slot_at)
        VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb, $8::jsonb, $9::timestamptz, $9::timestamptz) RETURNING ${SCHED_COLS}`,
      [f.title, !!f.enabled, f.text, JSON.stringify(f.buttons || []), f.seg, !!f.silent, f.media ? JSON.stringify(f.media) : null, JSON.stringify(f.schedule), isoOrNull(f.nextRunAt)]))[0]);
    },
    async schedUpdate(id, f) {
      return schedRow((await query(`UPDATE scheduled_messages SET title = $2, enabled = $3, text = $4, buttons = $5::jsonb, seg = $6, silent = $7, media = $8::jsonb,
        schedule = $9::jsonb, next_run_at = $10::timestamptz, slot_at = $10::timestamptz, updated_at = now() WHERE id = $1 RETURNING ${SCHED_COLS}`,
      [id, f.title, !!f.enabled, f.text, JSON.stringify(f.buttons || []), f.seg, !!f.silent, f.media ? JSON.stringify(f.media) : null, JSON.stringify(f.schedule), isoOrNull(f.nextRunAt)]))[0]) || null;
    },
    async schedSetEnabled(id, enabled, nextRunAt) {
      return schedRow((await query(`UPDATE scheduled_messages SET enabled = $2, next_run_at = $3::timestamptz, slot_at = $3::timestamptz, updated_at = now()
        WHERE id = $1 RETURNING ${SCHED_COLS}`, [id, !!enabled, isoOrNull(nextRunAt)]))[0]) || null;
    },
    schedDelete: async (id) => schedRow((await query(`DELETE FROM scheduled_messages WHERE id = $1 RETURNING ${SCHED_COLS}`, [id]))[0]) || null,
    // enabled schedules whose moment has come (nowMs: the scheduler's clock, so tests can move time)
    schedDue: async (nowMs) => (await query(`SELECT ${SCHED_COLS} FROM scheduled_messages WHERE enabled AND next_run_at <= $1::timestamptz ORDER BY next_run_at, id`, [isoOrNull(nowMs)])).map(schedRow),
    // Moves a due schedule on - only if nobody else did since it was read: two server instances (Render runs the old and the new one side by side
    // during a deploy) both see the row, exactly one UPDATE matches the old next_run_at, and only that one sends. nextRunAt null = nothing more
    // to do (a 'once' that ran / was missed): it is switched off. Returns the updated row or null (another instance won).
    async claimDue(id, expectedNextRunAt, nextRunAt, slotAt = nextRunAt) {
      return schedRow((await query(`UPDATE scheduled_messages SET next_run_at = $3::timestamptz, slot_at = $4::timestamptz, enabled = enabled AND $3::timestamptz IS NOT NULL, updated_at = now()
        WHERE id = $1 AND enabled AND next_run_at = $2::timestamptz RETURNING ${SCHED_COLS}`, [id, isoOrNull(expectedNextRunAt), isoOrNull(nextRunAt), isoOrNull(slotAt)]))[0]) || null;
    },
    // result of a run ({ total, sent, failed, cancelled? }) or of a skipped one ({ ..., skipped }); ranAt = null -> not a run (last_run_at / runs stay)
    async schedSaveResult(id, result, ranAt = null) {
      await query(`UPDATE scheduled_messages SET last_result = $2::jsonb, last_run_at = COALESCE($3::timestamptz, last_run_at), runs = runs + CASE WHEN $3::timestamptz IS NULL THEN 0 ELSE 1 END
        WHERE id = $1`, [id, JSON.stringify(result), isoOrNull(ranAt)]);
    },
    // Telegram's file_id of the stored attachment (later runs send it without uploading); only while that same file is still attached
    schedSetFileId: (id, key, fileId) => query(`UPDATE scheduled_messages SET media = jsonb_set(media, '{fileId}', to_jsonb($3::text)) WHERE id = $1 AND media->>'key' = $2`, [id, key, fileId]),

    // ---- product texts in three languages ----
    i18nAll: () => query('SELECT product_id, lang, tagline, description, features, src_hash, src_lang, manual FROM product_i18n'),
    async i18nSave(productId, lang, t, srcHash, srcLang, manual = false) {
      await query(`INSERT INTO product_i18n (product_id, lang, tagline, description, features, src_hash, src_lang, manual, updated_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8, now())
        ON CONFLICT (product_id, lang) DO UPDATE SET tagline = EXCLUDED.tagline, description = EXCLUDED.description, features = EXCLUDED.features,
          src_hash = EXCLUDED.src_hash, src_lang = EXCLUDED.src_lang, manual = EXCLUDED.manual, updated_at = now()`,
      [productId, lang, t.tagline || '', t.description || '', JSON.stringify(t.features || []), srcHash, srcLang || null, !!manual]);
    },
    i18nDelete: (productId) => query('DELETE FROM product_i18n WHERE product_id = $1', [productId]),
    trackBot: (userId, name, target = '') => query(`INSERT INTO events (user_id, src, name, target) VALUES ($1, 'bot', $2, $3)`, [userId, name, String(target).slice(0, 64)]),
    async analytics(days = 7) {
      days = [1, 7, 20].includes(days) ? days : 7;
      const since = new Date(Date.now() - days * 86400e3).toISOString();
      const A = `src = 'app' AND sid IS NOT NULL AND ts >= $1`;
      const num = (v) => Number(v) || 0;
      // one row per Mini App session with what the visitor did, and whether the same person paid during / right after it
      const sess = `WITH s AS (
          SELECT sid, user_id, min(ts) AS t0, max(ts) AS t1,
                 bool_or(name = 'product') AS prod, bool_or(name = 'play') AS pl, bool_or(name = 'buy') AS buy, bool_or(name = 'pay_opt') AS po
            FROM events WHERE ${A} GROUP BY sid, user_id),
        s2 AS (SELECT s.*, EXISTS (SELECT 1 FROM events e WHERE e.name = 'paid' AND e.user_id = s.user_id AND e.ts BETWEEN s.t0 AND s.t1 + interval '2 hours') AS paid FROM s)`;
      const f = (await query(`${sess} SELECT count(*) AS sessions, count(DISTINCT user_id) AS users,
          count(*) FILTER (WHERE prod) AS prod,
          count(*) FILTER (WHERE prod AND buy) AS buy,
          count(*) FILTER (WHERE prod AND buy AND po) AS po,
          count(*) FILTER (WHERE prod AND buy AND po AND paid) AS paid,
          count(*) FILTER (WHERE paid) AS paid_any,
          count(*) FILTER (WHERE prod AND pl) AS played, count(*) FILTER (WHERE prod AND pl AND buy) AS played_buy,
          count(*) FILTER (WHERE prod AND NOT pl) AS unplayed, count(*) FILTER (WHERE prod AND NOT pl AND buy) AS unplayed_buy
        FROM s2`, [since]))[0];
      const events = num((await query(`SELECT count(*) AS n FROM events WHERE ${A}`, [since]))[0].n);
      const screens = await query(`SELECT target, count(DISTINCT sid) AS sessions, count(*) AS n FROM events WHERE ${A} AND name = 'view' GROUP BY target ORDER BY sessions DESC, n DESC`, [since]);
      // where visits ended: the last "place" event of each session (a purchase counts as a happy ending)
      const exits = await query(`${sess},
        last AS (SELECT DISTINCT ON (sid) sid, name, target FROM events
                  WHERE ${A} AND name IN ('view','product','buy','pay_opt','topup_open','topup_pay') ORDER BY sid, ts DESC, id DESC)
        SELECT CASE WHEN s2.paid THEN '__paid__' WHEN l.name IS NULL THEN '__none__' ELSE l.name || ':' || l.target END AS loc, count(*) AS n
          FROM s2 LEFT JOIN last l ON l.sid = s2.sid GROUP BY 1 ORDER BY n DESC LIMIT 30`, [since]);
      const products = await query(`SELECT target AS id,
          count(DISTINCT sid) FILTER (WHERE name = 'product') AS opened, count(DISTINCT sid) FILTER (WHERE name = 'play') AS played,
          count(DISTINCT sid) FILTER (WHERE name = 'buy') AS buy
        FROM events WHERE ${A} AND name IN ('product','play','buy') GROUP BY target`, [since]);
      const sectionRows = await query(`SELECT target AS id, count(DISTINCT sid) AS sessions FROM events WHERE ${A} AND name = 'section' AND target IN ('plugin','program','ai') GROUP BY target`, [since]);
      const paidBy = await query(`SELECT target AS id, count(*) AS n FROM events WHERE name = 'paid' AND ts >= $1 GROUP BY target`, [since]);
      const botOpens = await query(`SELECT target AS id, count(*) AS n FROM events WHERE src = 'bot' AND name = 'product' AND ts >= $1 GROUP BY target`, [since]);
      const actions = await query(`SELECT name, target, count(*) AS n, count(DISTINCT sid) AS sessions FROM events
        WHERE ${A} AND name NOT IN ('open','view','product','play','buy','search','tts_gen','tts_voice','tts_play','tts_dl') GROUP BY name, target ORDER BY n DESC LIMIT 40`, [since]);   // tts_*: the voice card
      const searches = await query(`SELECT lower(target) AS q, count(*) AS n, count(DISTINCT sid) AS sessions FROM events WHERE ${A} AND name = 'search' AND target <> '' GROUP BY 1 ORDER BY n DESC LIMIT 15`, [since]);
      const bot = await query(`SELECT name, target, count(*) AS n, count(DISTINCT user_id) AS users FROM events WHERE src = 'bot' AND name IN ('cmd','btn') AND ts >= $1 GROUP BY name, target ORDER BY n DESC LIMIT 30`, [since]);
      const daily = await query(`SELECT to_char(date_trunc('day', ts), 'YYYY-MM-DD') AS d, count(DISTINCT sid) AS sessions, count(DISTINCT user_id) AS users FROM events WHERE ${A} GROUP BY 1 ORDER BY 1`, [since]);
      const entries = await query(`SELECT target, count(*) AS n FROM events WHERE ${A} AND name = 'open' GROUP BY target`, [since]);
      const n = (rows) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /^\d+$/.test(v) && !['id', 'target', 'name', 'q', 'loc', 'd'].includes(k) ? Number(v) : v])));
      // ---- text -> voice: what was generated (tts_jobs) + how customers got there (Mini App events, bot buttons / texts) ----
      const tj = (await query(`SELECT count(*) FILTER (WHERE status = 'ok') AS ok, count(*) FILTER (WHERE status = 'failed') AS failed,
          count(*) FILTER (WHERE status = 'ok' AND source = 'bot') AS bot, count(*) FILTER (WHERE status = 'ok' AND source = 'app') AS app,
          count(*) FILTER (WHERE status = 'ok' AND source = 'admin') AS adm, count(*) FILTER (WHERE status = 'ok' AND format = 'wav') AS wav,
          count(DISTINCT user_id) FILTER (WHERE status = 'ok') AS users, COALESCE(sum(chars) FILTER (WHERE status = 'ok'), 0) AS chars,
          COALESCE(sum(cost_uzs) FILTER (WHERE status = 'ok'), 0) AS revenue, COALESCE(sum(duration) FILTER (WHERE status = 'ok'), 0) AS seconds
        FROM tts_jobs WHERE created_at >= $1`, [since]))[0];
      const ttsVoices = await query(`SELECT voice_name AS name, count(*) AS n, count(DISTINCT user_id) AS users FROM tts_jobs WHERE status = 'ok' AND created_at >= $1
        GROUP BY voice_name ORDER BY n DESC LIMIT 10`, [since]);
      const ttsSpeeds = await query(`SELECT speed, count(*) AS n FROM tts_jobs WHERE status = 'ok' AND created_at >= $1 GROUP BY speed ORDER BY speed`, [since]);
      const ttsDaily = await query(`SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS d, count(*) FILTER (WHERE status = 'ok') AS n, count(DISTINCT user_id) AS users
        FROM tts_jobs WHERE created_at >= $1 GROUP BY 1 ORDER BY 1`, [since]);
      const ta = (await query(`SELECT count(DISTINCT sid) FILTER (WHERE name = 'view' AND target = 'voice') AS opened,
          count(DISTINCT sid) FILTER (WHERE name = 'tts_voice') AS picked, count(DISTINCT sid) FILTER (WHERE name = 'tts_play' AND target = 's') AS sample,
          count(DISTINCT sid) FILTER (WHERE name = 'tts_gen') AS gen, count(*) FILTER (WHERE name = 'tts_gen') AS gen_n,
          count(DISTINCT sid) FILTER (WHERE name = 'tts_play' AND target = 'j') AS played, count(DISTINCT sid) FILTER (WHERE name = 'tts_dl') AS dl, count(*) FILTER (WHERE name = 'tts_dl') AS dl_n
        FROM events WHERE ${A} AND (name IN ('tts_voice', 'tts_play', 'tts_gen', 'tts_dl') OR (name = 'view' AND target = 'voice'))`, [since]))[0];
      const ttsBtns = await query(`SELECT target, count(*) AS n, count(DISTINCT user_id) AS users FROM events WHERE src = 'bot' AND ts >= $1 AND
        ((name = 'btn' AND target IN ('tt', 'tv', 'tvs', 'tsp', 'tss', 'tfm', 'tra', 'trv', 'trf', 'tc', 'ty', 'tn')) OR (name = 'cmd' AND target IN ('voice', 'tts')))
        GROUP BY target ORDER BY n DESC`, [since]);
      const tb = (await query(`SELECT count(*) AS n, count(DISTINCT user_id) AS users FROM events WHERE src = 'bot' AND name = 'tts' AND ts >= $1`, [since]))[0];
      const tts = {
        ok: num(tj.ok), failed: num(tj.failed), users: num(tj.users), chars: num(tj.chars), revenue: num(tj.revenue), seconds: Math.round(Number(tj.seconds) || 0),
        source: { bot: num(tj.bot), app: num(tj.app), admin: num(tj.adm) }, format: { wav: num(tj.wav), mp3: num(tj.ok) - num(tj.wav) },
        app: { opened: num(ta.opened), picked: num(ta.picked), sample: num(ta.sample), gen: num(ta.gen), genTaps: num(ta.gen_n), played: num(ta.played), dl: num(ta.dl), dlTaps: num(ta.dl_n) },
        bot: { texts: num(tb.n), users: num(tb.users), buttons: n(ttsBtns) },
        voices: n(ttsVoices), speeds: ttsSpeeds.map((r) => ({ speed: Number(r.speed), n: num(r.n) })), daily: n(ttsDaily),
        // Mini App 'tts_voice' events carry the voice id: the admin page shows its name
        voiceNames: (() => { try { return Object.fromEntries(JSON.parse(cache.settings.get('tts_voices') || '[]').map((v) => [v.id, v.name || ''])); } catch { return {}; } })(),
      };
      return {
        tts,
        days, sessions: num(f.sessions), users: num(f.users), events,
        storage: await (async () => { const r = (await query(`SELECT pg_total_relation_size('events') AS b, (SELECT count(*) FROM events) AS n`))[0]; return { bytes: num(r.b), rows: num(r.n), keepDays: 20 }; })(),
        funnel: { sessions: num(f.sessions), product: num(f.prod), buy: num(f.buy), payopt: num(f.po), paid: num(f.paid), paid_any: num(f.paid_any) },
        video: { played: num(f.played), played_buy: num(f.played_buy), unplayed: num(f.unplayed), unplayed_buy: num(f.unplayed_buy) },
        screens: n(screens), exits: n(exits), actions: n(actions), searches: n(searches), bot: n(bot), daily: n(daily), entries: n(entries),
        // distinct Mini App sessions that switched to / opened each catalog section (event "section", target plugin | program | ai)
        sections: ['plugin', 'program', 'ai'].map((id) => ({ id, sessions: num(sectionRows.find((x) => x.id === id)?.sessions) })),
        products: n(products).map((p) => ({ ...p, section: cache.products.get(p.id)?.section || 'plugin', paid: num(paidBy.find((x) => x.id === p.id)?.n), bot: num(botOpens.find((x) => x.id === p.id)?.n) })),
      };
    },
    // Where the money on a customer's accounts came from. The CURRENT balance is attributed to the most recent credits
    // (money received first is spent first). pay = Telegram Stars top-up or an admin credit marked "paid by card transfer".
    async balanceSources(ids) {
      if (!ids.length) return {};
      const bal = await query('SELECT telegram_id, balance_uzs, balance_stars FROM users WHERE telegram_id = ANY($1::bigint[])', [ids]);
      const tx = await query(`SELECT user_id, currency, delta, type, paid_real FROM balance_tx WHERE user_id = ANY($1::bigint[]) AND delta > 0 ORDER BY id DESC`, [ids]);
      const kind = (t) => (t.type === 'topup' || (t.type === 'admin' && t.paid_real) ? 'pay' : t.type === 'promo' ? 'promo' : t.type === 'admin' ? 'admin' : t.type === 'referral' ? 'referral' : t.type === 'refund' ? 'refund' : 'other');
      const out = {};
      for (const u of bal) {
        const one = (cur, left) => {
          const m = new Map();
          for (const t of tx) {
            if (left <= 0) break;
            if (t.user_id !== u.telegram_id || t.currency !== cur) continue;
            const take = Math.min(left, Number(t.delta)); left -= take;
            m.set(kind(t), (m.get(kind(t)) || 0) + take);
          }
          if (left > 0) m.set('other', (m.get('other') || 0) + left);
          return [...m].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n);
        };
        out[u.telegram_id] = { uzs: one('UZS', Number(u.balance_uzs) || 0), stars: one('XTR', Number(u.balance_stars) || 0) };
      }
      return out;
    },
    async adminUsers({ q = '', active = 0, limit = 25, offset = 0 }) {
      const s = String(q).trim();
      let where = 'TRUE';
      const params = [];
      if (s) {
        const like = `%${s.toLowerCase().replace(/^@/, '').replace(/[\\%_]/g, (m) => '\\' + m)}%`;
        params.push(like, s.replace(/\D/g, '') || 'x');
        where = `(lower(coalesce(o.username,'')) LIKE $1 OR lower(o.first_name) LIKE $1 OR lower(coalesce(o.last_name,'')) LIKE $1 OR coalesce(o.phone,'') LIKE '%' || $2 || '%' OR o.telegram_id::text = $2)`;
      }
      // active = 1 | 7 | 30: seen (any bot update or Mini App visit, see touchUser) within the last N days; newest activity first
      const days = [1, 7, 30].includes(Number(active)) ? Number(active) : 0;
      const counts = await query(`SELECT count(*) FILTER (WHERE u.last_seen >= now() - interval '1 day') AS d1,
        count(*) FILTER (WHERE u.last_seen >= now() - interval '7 days') AS d7,
        count(*) FILTER (WHERE u.last_seen >= now() - interval '30 days') AS d30, count(*) AS all
        FROM user_overview o JOIN users u ON u.telegram_id = o.telegram_id WHERE ${where}`, params);
      const act = Object.fromEntries(Object.entries(counts[0]).map(([k, v]) => [k, Number(v) || 0]));
      if (days) { params.push(days); where += ` AND u.last_seen >= now() - make_interval(days => $${params.length})`; }
      const base = `FROM user_overview o JOIN users u ON u.telegram_id = o.telegram_id WHERE ${where}`;
      const total = Number((await query(`SELECT count(*) AS c ${base}`, params))[0].c);
      const rows = await query(
        `SELECT o.*, u.is_blocked, u.is_admin ${base} ORDER BY ${days ? 'u.last_seen DESC, ' : ''}o.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]);
      for (const r of rows) {
        for (const k of ['referrals_count', 'referral_earned', 'referral_stars', 'referrals_rewarded', 'referrals_pending', 'purchases_count', 'balance_uzs', 'balance_stars']) r[k] = Number(r[k]) || 0;
        r.created_at = Math.floor(new Date(r.created_at).getTime() / 1000);
        r.last_seen = r.last_seen ? Math.floor(new Date(r.last_seen).getTime() / 1000) : null;
      }
      const src = await api.balanceSources(rows.map((r) => r.telegram_id));
      for (const r of rows) r.src = src[r.telegram_id] || { uzs: [], stars: [] };
      return { rows, total, active: days, counts: act };
    },
    async adminUserDetail(id) {
      const profile = await api.profile(id);
      if (!profile) return null;
      const user = await api.getUser(id);
      const orders = await query(`SELECT o.id, o.public_id, o.product_id, p.name AS product_name, o.method, o.amount, o.currency, o.status, o.delivered,
        extract(epoch from o.created_at)::bigint AS created_at FROM orders o JOIN products p ON p.id = o.product_id WHERE o.user_id = $1 ORDER BY o.id DESC LIMIT 50`, [id]);
      const tx = await query(`SELECT id, delta, balance_after, type, note, currency, paid_real, (charge_id IS NOT NULL) AS has_charge, extract(epoch from created_at)::bigint AS created_at FROM balance_tx WHERE user_id = $1 ORDER BY id DESC LIMIT 40`, [id]);
      const refs = await query(`SELECT u.telegram_id, u.first_name, u.username, r.total_bonus, r.status, r.bonus_stars FROM referrals r JOIN users u ON u.telegram_id = r.referred_id WHERE r.referrer_id = $1 ORDER BY r.created_at DESC LIMIT 50`, [id]);
      const src = (await api.balanceSources([id]))[id] || { uzs: [], stars: [] };
      const messages = await api.adminMessages(id);
      return { profile, src, user: { is_blocked: user.is_blocked, is_admin: user.is_admin, referred_by: user.referred_by, lang: user.lang }, orders, tx, refs, messages };
    },
    // ---- private admin -> customer messages (user card) ----
    async addAdminMessage(m) {
      const first = m.buttons?.[0]?.[0];
      const r = await query(`INSERT INTO admin_messages (user_id, text, media_kind, media_name, button_text, button_url, buttons, ok, error)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, extract(epoch from created_at)::bigint AS created_at`,
      [m.userId, m.text || '', m.mediaKind || null, m.mediaName || null, first?.text || null, first?.url || null, m.buttons?.length ? JSON.stringify(m.buttons) : null, !!m.ok, m.error || null]);
      return { id: Number(r[0].id), created_at: Number(r[0].created_at) };
    },
    async adminMessages(userId, limit = 50) {
      const parse = (r) => { try { const b = r.buttons ? JSON.parse(r.buttons) : null; if (Array.isArray(b)) return b; } catch { /* fall through */ } return r.button_text ? [[{ kind: 'url', text: r.button_text, url: r.button_url }]] : []; };
      return (await query(`SELECT id, text, media_kind, media_name, button_text, button_url, buttons, ok, error, extract(epoch from created_at)::bigint AS created_at
        FROM admin_messages WHERE user_id = $1 ORDER BY id DESC LIMIT $2`, [userId, limit])).map((r) => ({ id: Number(r.id), text: r.text, media_kind: r.media_kind, media_name: r.media_name, buttons: parse(r), ok: r.ok, error: r.error, created_at: Number(r.created_at) }));
    },
    async adminOrders({ status = null, undelivered = false, limit = 25, offset = 0, q = '' }) {
      const conds = [];
      const params = [];
      if (status) { params.push(status); conds.push(`o.status = $${params.length}`); }
      if (undelivered) conds.push(`o.status = 'paid' AND NOT o.delivered`);   // paid, but the buyer never received it
      const qq = String(q).trim();
      if (qq) {
        const like = `%${qq.toLowerCase().replace(/^@/, '').replace(/[\\%_]/g, (m) => '\\' + m)}%`;
        params.push(like, /^#?\d+$/.test(qq) ? qq.replace(/\D/g, '') : 'x');   // numeric id match only for purely numeric queries
        const a = params.length - 1, b = params.length;
        conds.push(`(lower(o.public_id) LIKE $${a} OR lower(coalesce(u.username,'')) LIKE $${a} OR lower(u.first_name) LIKE $${a} OR o.id::text = $${b} OR o.user_id::text = $${b})`);
      }
      const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
      const total = Number((await query(`SELECT count(*) AS c FROM orders o JOIN users u ON u.telegram_id = o.user_id ${where}`, params))[0].c);
      const rows = await query(
        `SELECT o.id, o.public_id, o.user_id, u.first_name, u.username, o.product_id, p.name AS product_name, o.method, o.amount, o.currency, o.status, o.delivered,
           (o.receipt_file_id IS NOT NULL) AS has_receipt, extract(epoch from o.created_at)::bigint AS created_at, extract(epoch from o.paid_at)::bigint AS paid_at
         FROM orders o JOIN users u ON u.telegram_id = o.user_id JOIN products p ON p.id = o.product_id ${where}
         ORDER BY o.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, offset]);
      return { rows, total };
    },
    getReceipt: async (orderId) => (await query('SELECT receipt_file_id, receipt_kind FROM orders WHERE id = $1', [orderId]))[0] || null,

    // ---------- stats ----------
    async stats() {
      const s = (await query(`SELECT
        (SELECT count(*) FROM users) AS users,
        (SELECT count(*) FROM users WHERE phone IS NOT NULL) AS phones,
        (SELECT count(*) FROM orders WHERE status = 'paid') AS paid,
        (SELECT COALESCE(sum(stars),0) FROM revenue_events)::bigint AS stars,
        (SELECT COALESCE(sum(uzs),0) FROM revenue_events)::bigint AS uzs,
        (SELECT count(*) FROM orders WHERE status = 'review') AS review,
        (SELECT count(*) FROM referrals) AS referrals,
        (SELECT COALESCE(sum(balance_uzs),0) FROM users)::bigint AS balances,
        (SELECT COALESCE(sum(balance_stars),0) FROM users)::bigint AS star_wallets,
        (SELECT COALESCE(sum(delta),0) FROM balance_tx WHERE type = 'topup' AND currency = 'XTR')::bigint AS star_topups,
        (SELECT count(*) FROM balance_tx WHERE type = 'topup' AND currency = 'XTR') AS star_topup_n`))[0];
      s.perProduct = await query(`SELECT product_id, count(*) AS n FROM orders WHERE status = 'paid' GROUP BY product_id ORDER BY n DESC`);
      return s;
    },
  };

  await migrate();
  await reload();
  setInterval(() => reload().catch((e) => console.error('[db reload]', e.message)), 60000).unref();
  setInterval(() => touchStock(), 15000).unref();   // reservations that ran out show up as available again
  setInterval(() => query(`DELETE FROM events WHERE ts < now() - interval '20 days'`).catch((e) => console.error('[events purge]', e.message)), 6 * 3600 * 1000).unref();
  return api;
}
