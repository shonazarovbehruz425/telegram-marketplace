-- Plugin marketplace: PostgreSQL (Neon) schema. Safe to re-run.

-- ============ USERS ============
CREATE TABLE IF NOT EXISTS users (
  telegram_id     BIGINT PRIMARY KEY,
  first_name      TEXT        NOT NULL DEFAULT '',
  last_name       TEXT,
  username        TEXT,
  phone           TEXT CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{7,15}$'),
  phone_verified  BOOLEAN     NOT NULL DEFAULT FALSE,   -- true only when taken from Telegram "share contact" of the same user
  language        TEXT        NOT NULL DEFAULT 'uz',
  is_admin        BOOLEAN     NOT NULL DEFAULT FALSE,
  is_blocked      BOOLEAN     NOT NULL DEFAULT FALSE,
  balance_uzs     BIGINT      NOT NULL DEFAULT 0 CHECK (balance_uzs >= 0),   -- bot balance, so'm
  referral_code   TEXT        NOT NULL UNIQUE DEFAULT upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8)),
  referred_by     BIGINT      REFERENCES users(telegram_id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (referred_by IS NULL OR referred_by <> telegram_id)
);
CREATE INDEX IF NOT EXISTS users_username_idx ON users (lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS users_phone_uidx ON users (phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_referred_by_idx ON users (referred_by);

-- ============ PRODUCTS ============
CREATE TABLE IF NOT EXISTS products (
  id          TEXT PRIMARY KEY,
  name        TEXT   NOT NULL,
  price_stars INTEGER NOT NULL CHECK (price_stars > 0),
  price_uzs   BIGINT  NOT NULL CHECK (price_uzs > 0),
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  category    TEXT,
  version     TEXT,
  tagline     TEXT,
  description TEXT,
  features    JSONB,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  pkg_key     TEXT,        -- uploaded plugin zip (object storage key)
  pkg_size    BIGINT,
  pkg_sha256  TEXT,
  pkg_name    TEXT,
  preview_key TEXT,        -- sample video
  preview_size BIGINT,
  poster_key  TEXT,        -- video poster image
  aspect      REAL,        -- video width / height (9:16 = 0.5625, 16:9 = 1.778, 4:3 = 1.333)
  format      TEXT,        -- what the plugin produces: 'long' | 'shorts' | 'adaptive'
  custom      BOOLEAN NOT NULL DEFAULT FALSE,   -- created from the admin panel
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- migrations for databases created by an older version of this script (idempotent)
ALTER TABLE products ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS version TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS tagline TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS features JSONB;
ALTER TABLE products ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS pkg_key TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS pkg_size BIGINT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS pkg_sha256 TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS pkg_name TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS preview_key TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS preview_size BIGINT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS poster_key TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS aspect REAL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS format TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS custom BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- ===== catalog sections (plugin | program | ai) and delivery kinds - see SECTIONS_SPEC.md =====
ALTER TABLE products ADD COLUMN IF NOT EXISTS section      TEXT NOT NULL DEFAULT 'plugin' CHECK (section IN ('plugin','program','ai'));
ALTER TABLE products ADD COLUMN IF NOT EXISTS delivery     TEXT NOT NULL DEFAULT 'file'   CHECK (delivery IN ('file','account','link','text'));
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_mode   TEXT NOT NULL DEFAULT 'unique' CHECK (stock_mode IN ('unique','shared'));
ALTER TABLE products ADD COLUMN IF NOT EXISTS shared_data  TEXT;                 -- sealed JSON of item fields (shared mode)
ALTER TABLE products ADD COLUMN IF NOT EXISTS shared_enc   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS instructions TEXT;                 -- shown to the buyer together with the delivery (<= 2000)
ALTER TABLE products ADD COLUMN IF NOT EXISTS duration     TEXT;                 -- free text on the card, e.g. "1 oy" (<= 40)

-- ============ PAYMENT PUBLIC ID (unique per payment, e.g. P-7K3F9Q2M) ============
CREATE OR REPLACE FUNCTION gen_public_id() RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE chars TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; s TEXT := ''; i INT;
BEGIN
  FOR i IN 1..8 LOOP s := s || substr(chars, 1 + floor(random() * 32)::INT, 1); END LOOP;
  RETURN 'P-' || s;
END $$;

-- ============ ORDERS ============
CREATE TABLE IF NOT EXISTS orders (
  id               BIGSERIAL PRIMARY KEY,
  public_id        TEXT   NOT NULL DEFAULT gen_public_id(),   -- the payment's own unique ID shown to the customer
  user_id          BIGINT NOT NULL REFERENCES users(telegram_id),
  product_id       TEXT   NOT NULL REFERENCES products(id),
  method           TEXT   NOT NULL CHECK (method IN ('stars','card','balance','grant','click')),
  amount           BIGINT NOT NULL CHECK (amount >= 0),
  currency         TEXT   NOT NULL CHECK (currency IN ('XTR','UZS')),
  status           TEXT   NOT NULL CHECK (status IN ('pending','awaiting_receipt','review','paid','rejected','refunded','cancelled')),
  charge_id        TEXT,
  receipt_file_id  TEXT,
  receipt_kind     TEXT,
  delivered        BOOLEAN NOT NULL DEFAULT FALSE,
  note             TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at          TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id, status);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status);
-- ===== migrations for databases created by an older version of this script (idempotent) =====
ALTER TABLE orders ADD COLUMN IF NOT EXISTS public_id TEXT;
UPDATE orders SET public_id = gen_public_id() WHERE public_id IS NULL;
ALTER TABLE orders ALTER COLUMN public_id SET DEFAULT gen_public_id();
ALTER TABLE orders ALTER COLUMN public_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orders_public_id_uidx ON orders (public_id);
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'orders'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%awaiting_receipt%' AND pg_get_constraintdef(oid) NOT LIKE '%cancelled%'
  LOOP EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', c.conname); END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'orders'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%cancelled%') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_status_check
      CHECK (status IN ('pending','awaiting_receipt','review','paid','rejected','refunded','cancelled'));
  END IF;
END $$;

-- a user can own a product only once - except repeatable (AI subscription) products: every purchase there is its own order
ALTER TABLE orders ADD COLUMN IF NOT EXISTS repeatable BOOLEAN NOT NULL DEFAULT FALSE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'orders_one_paid_per_product' AND indexdef NOT LIKE '%repeatable%') THEN
    DROP INDEX orders_one_paid_per_product;   -- the pre-sections index (no "NOT repeatable"); swapped inside this one transaction
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'orders_one_paid_per_product') THEN
    CREATE UNIQUE INDEX orders_one_paid_per_product ON orders (user_id, product_id) WHERE status = 'paid' AND NOT repeatable;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS orders_charge_uidx ON orders (charge_id) WHERE charge_id IS NOT NULL;

-- ============ PRODUCT STOCK (unique items of "account | link | text" products: one row = one sale) ============
CREATE TABLE IF NOT EXISTS product_stock (
  id BIGSERIAL PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  data TEXT NOT NULL,                      -- sealed JSON of item fields (see src/secrets.mjs)
  enc BOOLEAN NOT NULL DEFAULT FALSE,
  fp TEXT NOT NULL,                        -- fingerprint of the plain fields (HMAC keyed from STOCK_KEY, 'h1:' prefix; plain sha256 without a key) -> duplicates are skipped
  kid TEXT NOT NULL DEFAULT '',            -- id of the STOCK_KEY the row was sealed with ('' = plain / unknown): rows of another key are never sold
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','sold')),
  order_id BIGINT REFERENCES orders(id) ON DELETE SET NULL,
  reserved_until TIMESTAMPTZ,
  sold_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, fp)
);
ALTER TABLE product_stock ADD COLUMN IF NOT EXISTS kid TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS product_stock_avail_idx ON product_stock (product_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS product_stock_order_uidx ON product_stock (order_id) WHERE order_id IS NOT NULL;

-- ============ DOWNLOAD LINKS ============
CREATE TABLE IF NOT EXISTS downloads (
  token       TEXT PRIMARY KEY,
  order_id    BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id  TEXT   NOT NULL REFERENCES products(id),
  user_id     BIGINT NOT NULL REFERENCES users(telegram_id),
  expires_at  TIMESTAMPTZ NOT NULL,
  uses        INTEGER NOT NULL DEFAULT 0,
  max_uses    INTEGER NOT NULL DEFAULT 10
);
CREATE INDEX IF NOT EXISTS downloads_order_idx ON downloads (order_id);

-- ============ BALANCE LEDGER (every balance change is recorded) ============
CREATE TABLE IF NOT EXISTS balance_tx (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(telegram_id),
  delta         BIGINT NOT NULL CHECK (delta <> 0),
  balance_after BIGINT NOT NULL CHECK (balance_after >= 0),
  type          TEXT   NOT NULL CHECK (type IN ('topup','referral','purchase','refund','admin')),
  order_id      BIGINT REFERENCES orders(id),
  note          TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS balance_tx_user_idx ON balance_tx (user_id, created_at DESC);
-- ============ STARS WALLET (second balance next to so'm) ============
ALTER TABLE users ADD COLUMN IF NOT EXISTS balance_stars BIGINT NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'users_stars_nonneg') THEN
    ALTER TABLE users ADD CONSTRAINT users_stars_nonneg CHECK (balance_stars >= 0);
  END IF;
END $$;
ALTER TABLE balance_tx ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'UZS';
ALTER TABLE balance_tx ADD COLUMN IF NOT EXISTS charge_id TEXT;   -- Telegram payment charge (top-ups): unique => a payment can credit only once
CREATE UNIQUE INDEX IF NOT EXISTS balance_tx_charge_uidx ON balance_tx (charge_id) WHERE charge_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS balance_tx_cur_idx ON balance_tx (currency, type);
-- a referral bonus can be paid only once per order
CREATE UNIQUE INDEX IF NOT EXISTS balance_tx_referral_once ON balance_tx (order_id) WHERE type = 'referral';

-- ============ REFERRALS ============
CREATE TABLE IF NOT EXISTS referrals (
  referred_id  BIGINT PRIMARY KEY REFERENCES users(telegram_id) ON DELETE CASCADE,  -- one referrer per user
  referrer_id  BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  total_bonus  BIGINT NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (referrer_id <> referred_id)
);
CREATE INDEX IF NOT EXISTS referrals_referrer_idx ON referrals (referrer_id);

-- Referral v2 (35 Stars per invited friend). Every row that exists BEFORE this block is 'legacy' (old 10 % so'm scheme, never paid in Stars);
-- the default then flips to 'pending' for new rows. One DO block = one transaction, and every statement is safe to run any number of times.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'referrals' AND column_name = 'status') THEN
    ALTER TABLE referrals ADD COLUMN status TEXT NOT NULL DEFAULT 'legacy' CHECK (status IN ('legacy','pending','rewarded'));
  END IF;
  ALTER TABLE referrals ALTER COLUMN status SET DEFAULT 'pending';
END $$;
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS bonus_stars BIGINT NOT NULL DEFAULT 0;
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS rewarded_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS referrals_rewarded_idx ON referrals (referrer_id, rewarded_at) WHERE status = 'rewarded';

-- channels a friend must join before the inviter is rewarded (managed in the admin panel)
CREATE TABLE IF NOT EXISTS ref_channels (
  id          BIGSERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('telegram','youtube','instagram','other')),
  title       TEXT NOT NULL,
  url         TEXT NOT NULL CHECK (url ~* '^https?://'),
  chat_id     TEXT,                                   -- telegram only: '@username' or '-100...'
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order  INT NOT NULL DEFAULT 0,
  check_state TEXT NOT NULL DEFAULT 'unknown' CHECK (check_state IN ('ok','not_admin','not_found','unknown')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- non-telegram channels cannot be verified by API: the friend must open our tracked link (/go/...)
CREATE TABLE IF NOT EXISTS ref_clicks (
  user_id    BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  channel_id BIGINT NOT NULL REFERENCES ref_channels(id) ON DELETE CASCADE,
  clicked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel_id)
);

-- private messages an admin sent to ONE customer from the user card (text, optional attachment / button); ok = Telegram accepted it
CREATE TABLE IF NOT EXISTS admin_messages (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  text        TEXT NOT NULL DEFAULT '',
  media_kind  TEXT CHECK (media_kind IN ('photo','video','document')),
  media_name  TEXT,
  button_text TEXT,
  button_url  TEXT,
  buttons     TEXT,                                   -- JSON rows of the inline keyboard [[{kind,text,url?,product?}]]
  ok          BOOLEAN NOT NULL,
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_messages_user_idx ON admin_messages (user_id, id DESC);

-- who opened which product page (Mini App or bot card): one row per person per product = the "views" shown on the cards (catalog order)
CREATE TABLE IF NOT EXISTS product_views (
  product_id TEXT NOT NULL,
  user_id    BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  first_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, user_id)
);

-- Click (SHOP API) payments: one row per Click transaction; id = merchant_prepare_id = merchant_confirm_id
CREATE TABLE IF NOT EXISTS click_transactions (
  id              BIGSERIAL PRIMARY KEY,
  click_trans_id  BIGINT NOT NULL UNIQUE,
  click_paydoc_id BIGINT,
  order_id        BIGINT NOT NULL REFERENCES orders(id),
  amount          BIGINT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','completed','cancelled')),
  note            TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at    TIMESTAMPTZ,
  followup        TEXT,                                -- after CLICK heard "success": deliver | delivering | undo | undoing | done | manual
  followup_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS click_tx_order_idx ON click_transactions (order_id);

-- Reseller API (AI subscriptions bought on demand from a wholesale supplier). Removable: drop these two tables + src/reseller.mjs.
-- sid = the supplier's product id; product_id = our products row ('rs-...') once the admin put it on sale
CREATE TABLE IF NOT EXISTS reseller_products (
  sid        TEXT PRIMARY KEY,
  product_id TEXT UNIQUE,
  enabled    BOOLEAN NOT NULL DEFAULT FALSE,
  price_uzs   BIGINT,                                 -- the admin's own price (NULL = automatic: cost x rate x (1 + markup))
  price_stars INTEGER,                                -- NULL = from the so'm price
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- switched off by the sync because the supplier ran out (not by the admin): switched back on by itself when it returns
ALTER TABLE reseller_products ADD COLUMN IF NOT EXISTS auto_off BOOLEAN NOT NULL DEFAULT FALSE;
-- one row per purchase from the supplier (external_order_id is unique: a retry never charges twice)
CREATE TABLE IF NOT EXISTS reseller_orders (
  id          BIGSERIAL PRIMARY KEY,
  external_id TEXT NOT NULL UNIQUE,
  product_id  TEXT NOT NULL,
  sid         TEXT NOT NULL,
  supplier_id TEXT,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ok','failed','hold')),   -- pending = outcome unknown (re-asked with the same external id); hold = item received, not stocked
  cost        NUMERIC(14,4),
  error       TEXT,
  item_data   TEXT,                                   -- the received item, sealed with STOCK_KEY (recovery if stocking failed)
  item_enc    BOOLEAN,
  tries       INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- product texts in uz / en / ru (src/translate.mjs): src_hash = the source texts they were made from; manual = corrected by the admin
CREATE TABLE IF NOT EXISTS product_i18n (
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
);

-- text-to-speech (src/tts.mjs, Fish Audio): one row per generation. free_chars = part covered by the daily free allowance,
-- cost_uzs = what was taken from the so'm balance (given back if the generation fails). The audio itself lives in Telegram (file_id).
CREATE TABLE IF NOT EXISTS tts_jobs (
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
);
CREATE INDEX IF NOT EXISTS tts_jobs_user_idx ON tts_jobs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tts_jobs_created_idx ON tts_jobs (created_at);
ALTER TABLE users ADD COLUMN IF NOT EXISTS tts_voice TEXT;                      -- the customer's chosen voice (Fish Audio model id)
ALTER TABLE users ADD COLUMN IF NOT EXISTS tts_speed REAL NOT NULL DEFAULT 1;   -- 0.75 .. 1.5
ALTER TABLE users ADD COLUMN IF NOT EXISTS tts_format TEXT;                     -- 'mp3' (default) | 'wav': the file the customer gets
ALTER TABLE users ADD COLUMN IF NOT EXISTS tts_vlang TEXT;                      -- voice language shown: uz | en | ru | other (default en)
ALTER TABLE tts_jobs ADD COLUMN IF NOT EXISTS format TEXT NOT NULL DEFAULT 'mp3';
-- speed report (admin -> Ovoz -> Tezlik): pieces, waited for a free Fish slot (ms), the slowest Fish request (ms), "too many at once" answers
ALTER TABLE tts_jobs ADD COLUMN IF NOT EXISTS pieces INTEGER;
ALTER TABLE tts_jobs ADD COLUMN IF NOT EXISTS wait_ms INTEGER;
ALTER TABLE tts_jobs ADD COLUMN IF NOT EXISTS slow_ms INTEGER;
ALTER TABLE tts_jobs ADD COLUMN IF NOT EXISTS n429 INTEGER;
ALTER TABLE tts_jobs ADD COLUMN IF NOT EXISTS audio_key TEXT;   -- a big result (a film) kept in object storage (R2)
-- MCP (src/mcp.mjs): voices made from AI apps have source 'mcp' (older databases get the wider check here)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'tts_jobs'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%mcp%') THEN
    ALTER TABLE tts_jobs DROP CONSTRAINT IF EXISTS tts_jobs_source_check;
    ALTER TABLE tts_jobs ADD CONSTRAINT tts_jobs_source_check CHECK (source IN ('bot','app','admin','mcp'));
  END IF; END $$;
-- the Mini App as a website (src/weblogin.mjs): sessions made by signing in through the bot; only SHA-256 of the cookie value
CREATE TABLE IF NOT EXISTS web_sessions (
  id_hash      TEXT PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(telegram_id),
  ua           TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS web_sessions_user_idx ON web_sessions (user_id);
-- one personal MCP key per customer (made in the bot: /mcp); only its SHA-256 is stored, the key itself is shown once
CREATE TABLE IF NOT EXISTS mcp_keys (
  user_id      BIGINT PRIMARY KEY REFERENCES users(telegram_id),
  key_hash     TEXT NOT NULL UNIQUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  uses         INTEGER NOT NULL DEFAULT 0
);

-- automatic broadcasts (admin panel -> "Avto xabarlar"; timing rules in src/schedule.mjs, Tashkent time). media = { kind, key, filename, size, fileId }
-- (the file lives in object storage, fileId = Telegram's id after the first upload). next_run_at = when it goes out next (NULL = nothing planned);
-- slot_at = the regular moment that run belongs to (later than it only while a running broadcast keeps it waiting).
CREATE TABLE IF NOT EXISTS scheduled_messages (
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
);
CREATE INDEX IF NOT EXISTS scheduled_messages_due_idx ON scheduled_messages (next_run_at) WHERE enabled;

-- ============ SETTINGS / FILE CACHE ============
CREATE TABLE IF NOT EXISTS settings   (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS file_cache (k TEXT PRIMARY KEY, file_id TEXT NOT NULL);

INSERT INTO settings (k, v) VALUES ('ref_stars', '35') ON CONFLICT (k) DO NOTHING;       -- Stars per invited friend (admin-editable)
INSERT INTO settings (k, v) VALUES ('ref_daily_cap', '0') ON CONFLICT (k) DO NOTHING;    -- max rewards per inviter per 24 h (0 = unlimited)

-- ============ FUNCTIONS ============
-- Atomic balance change + ledger row. Raises if the balance would go negative.
CREATE OR REPLACE FUNCTION credit_balance(
  p_user BIGINT, p_delta BIGINT, p_type TEXT, p_order BIGINT DEFAULT NULL, p_note TEXT DEFAULT NULL
) RETURNS BIGINT LANGUAGE plpgsql AS $$
DECLARE v_new BIGINT;
BEGIN
  UPDATE users SET balance_uzs = balance_uzs + p_delta, updated_at = now()
   WHERE telegram_id = p_user AND balance_uzs + p_delta >= 0
   RETURNING balance_uzs INTO v_new;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'insufficient balance or unknown user %', p_user USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO balance_tx (user_id, delta, balance_after, type, order_id, note)
  VALUES (p_user, p_delta, v_new, p_type, p_order, p_note);
  RETURN v_new;
END $$;

-- Same as credit_balance, for the Stars wallet. p_charge makes a top-up idempotent (duplicate charge -> unique violation).
CREATE OR REPLACE FUNCTION credit_stars(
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
END $$;

-- Attach a NEW user to an inviter by referral code: the user row is at most 10 minutes old and has no order at all (any status); no self, no A<->B cycle, once.
CREATE OR REPLACE FUNCTION register_referral(p_user BIGINT, p_code TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE v_ref BIGINT;
BEGIN
  SELECT telegram_id INTO v_ref FROM users WHERE referral_code = upper(trim(p_code));
  IF v_ref IS NULL OR v_ref = p_user THEN RETURN FALSE; END IF;
  IF EXISTS (SELECT 1 FROM users WHERE telegram_id = v_ref AND referred_by = p_user) THEN RETURN FALSE; END IF;  -- no A<->B cycle
  UPDATE users SET referred_by = v_ref, updated_at = now()
   WHERE telegram_id = p_user AND referred_by IS NULL
     AND created_at > now() - interval '10 minutes'
     AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = p_user);
  IF NOT FOUND THEN RETURN FALSE; END IF;
  INSERT INTO referrals (referred_id, referrer_id, status) VALUES (p_user, v_ref, 'pending') ON CONFLICT DO NOTHING;
  RETURN TRUE;
END $$;

-- The old 10 % so'm commission is gone. Kept (same signature) because purchase transactions still call it: it always returns 0.
CREATE OR REPLACE FUNCTION pay_referral_bonus(p_order BIGINT)
RETURNS BIGINT LANGUAGE plpgsql AS $$
BEGIN
  RETURN 0;
END $$;

-- Pays the inviter of p_user p_stars Stars, exactly once (a second / concurrent call finds no 'pending' row and returns NULL).
-- Returns the inviter's id, or NULL when nothing was paid.
CREATE OR REPLACE FUNCTION reward_referral(p_user BIGINT, p_stars BIGINT)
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
END $$;

-- ============ VIEWS ============
-- DROP + CREATE (never CREATE OR REPLACE with changed columns: an older database may hold the view with other columns / types)
DROP VIEW IF EXISTS user_overview;
CREATE VIEW user_overview AS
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
FROM users u;

CREATE OR REPLACE VIEW purchases AS
SELECT o.id AS order_id, o.user_id, u.username, u.first_name, u.phone, o.product_id, p.name AS product_name,
       o.method, o.amount, o.currency, o.paid_at, o.public_id
FROM orders o JOIN users u ON u.telegram_id = o.user_id JOIN products p ON p.id = o.product_id
WHERE o.status = 'paid';

-- ============ DELETED PRODUCTS (a deleted product must never be re-seeded) ============
CREATE TABLE IF NOT EXISTS deleted_products (id TEXT PRIMARY KEY, deleted_at TIMESTAMPTZ NOT NULL DEFAULT now());

-- ============ PRODUCT SEED (same as catalog.json) ============
INSERT INTO products (id, name, price_stars, price_uzs)
SELECT v.id, v.name, v.price_stars, v.price_uzs FROM (VALUES
  ('stickman-studio',       'Stickman Studio',       500,  100000),
  ('toonreel-video',        'ToonReel',              1500, 300000),
  ('toonworld-shorts',      'Toonworld Shorts',      1500, 300000),
  ('reelforge',             'Reelforge 3D',          1500, 300000),
  ('roblox-story-studio',   'Roblox Story Studio',   1000, 200000),
  ('polystory',             'PolyStory',             1000, 200000),
  ('lowpoly-studio',        'LowPoly Studio',        1500, 300000),
  ('voxeltale',             'VoxelTale',             800,  160000),
  ('vox-animation',         'Vox Animation',         800,  160000),
  ('ballmap-video',         'BallMap Video',         800,  160000),
  ('geomap-video',          'GeoMap Video',          800,  160000),
  ('geoglobe',              'GeoGlobe',              800,  160000),
  ('mathbattle-studio',     'MathBattle Studio',     600,  120000),
  ('casefile-video',        'CaseFile Video',        1000, 200000),
  ('inkstory-video',        'InkStory Video',        800,  160000),
  ('chronicle-video',       'Chronicle',             1200, 240000),
  ('paperlore-studio',      'PaperLore Studio',      1500, 300000),
  ('blender-object-bundle', 'Blender Object Bundle', 600,  120000),
  ('google-flow',           'Google Flow Plugin',    500,  100000),
  ('flow-studio',           'AI Flow Studio',        700,  140000)
) AS v(id, name, price_stars, price_uzs)
WHERE NOT EXISTS (SELECT 1 FROM deleted_products d WHERE d.id = v.id)
ON CONFLICT (id) DO NOTHING;   -- never overwrite what you edited in the admin panel
