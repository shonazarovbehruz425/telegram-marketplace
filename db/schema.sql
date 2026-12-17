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
  method           TEXT   NOT NULL CHECK (method IN ('stars','card','balance','grant')),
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

-- ============ SETTINGS / FILE CACHE ============
CREATE TABLE IF NOT EXISTS settings   (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS file_cache (k TEXT PRIMARY KEY, file_id TEXT NOT NULL);

INSERT INTO settings (k, v) VALUES ('referral_percent', '10')
ON CONFLICT (k) DO NOTHING;   -- % of each referred friend's purchase credited to the inviter's balance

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

-- Attach a new user to an inviter by referral code. Only for users without paid orders, no cycles, once.
CREATE OR REPLACE FUNCTION register_referral(p_user BIGINT, p_code TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE v_ref BIGINT;
BEGIN
  SELECT telegram_id INTO v_ref FROM users WHERE referral_code = upper(trim(p_code));
  IF v_ref IS NULL OR v_ref = p_user THEN RETURN FALSE; END IF;
  IF EXISTS (SELECT 1 FROM users WHERE telegram_id = v_ref AND referred_by = p_user) THEN RETURN FALSE; END IF;  -- no A<->B cycle
  UPDATE users SET referred_by = v_ref, updated_at = now()
   WHERE telegram_id = p_user AND referred_by IS NULL
     AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = p_user AND o.status = 'paid');
  IF NOT FOUND THEN RETURN FALSE; END IF;
  INSERT INTO referrals (referred_id, referrer_id) VALUES (p_user, v_ref) ON CONFLICT DO NOTHING;
  RETURN TRUE;
END $$;

-- Call after an order becomes paid. Credits referral_percent of the price (in so'm) to the inviter. Idempotent.
CREATE OR REPLACE FUNCTION pay_referral_bonus(p_order BIGINT)
RETURNS BIGINT LANGUAGE plpgsql AS $$
DECLARE o orders%ROWTYPE; v_ref BIGINT; v_pct INT; v_base BIGINT; v_amount BIGINT;
BEGIN
  SELECT * INTO o FROM orders WHERE id = p_order AND status = 'paid';
  IF NOT FOUND OR o.method = 'grant' THEN RETURN 0; END IF;
  SELECT referred_by INTO v_ref FROM users WHERE telegram_id = o.user_id;
  IF v_ref IS NULL THEN RETURN 0; END IF;
  IF EXISTS (SELECT 1 FROM balance_tx WHERE type = 'referral' AND order_id = p_order) THEN RETURN 0; END IF;
  SELECT COALESCE(NULLIF(v, '')::INT, 10) INTO v_pct FROM settings WHERE k = 'referral_percent';
  v_pct := COALESCE(v_pct, 10);
  v_base := CASE WHEN o.currency = 'UZS' THEN o.amount ELSE (SELECT price_uzs FROM products WHERE id = o.product_id) END;
  v_amount := (v_base * v_pct) / 100;
  IF v_amount <= 0 THEN RETURN 0; END IF;
  PERFORM credit_balance(v_ref, v_amount, 'referral', p_order, 'Referal bonusi (' || v_pct || '%)');
  UPDATE referrals SET total_bonus = total_bonus + v_amount WHERE referred_id = o.user_id;
  RETURN v_amount;
END $$;

-- ============ VIEWS ============
CREATE OR REPLACE VIEW user_overview AS
SELECT u.telegram_id, u.first_name, u.last_name, u.username, u.phone, u.phone_verified,
       u.balance_uzs, u.referral_code, u.referred_by, u.created_at, u.last_seen,
       (SELECT count(*) FROM referrals r WHERE r.referrer_id = u.telegram_id)                      AS referrals_count,
       (SELECT COALESCE(sum(r.total_bonus), 0)::BIGINT FROM referrals r WHERE r.referrer_id = u.telegram_id) AS referral_earned,
       (SELECT count(*) FROM orders o WHERE o.user_id = u.telegram_id AND o.status = 'paid')         AS purchases_count,
       (SELECT string_agg(p.name, ', ' ORDER BY o.paid_at)
          FROM orders o JOIN products p ON p.id = o.product_id
         WHERE o.user_id = u.telegram_id AND o.status = 'paid')                                      AS purchased_plugins,
       u.balance_stars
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
