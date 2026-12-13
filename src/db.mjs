import crypto from 'node:crypto';

// Postgres data layer. Hot read-mostly tables (products, settings, file cache, admin ids) are mirrored in memory
// (write-through) so the sync helpers used while building keyboards stay cheap. Everything else is async.
import { isLang, fromTelegram } from './i18n.mjs';

const promoRow = (r) => ({
  id: Number(r.id), code: r.code, stars: Number(r.stars), uzs: Number(r.uzs), max_uses: r.max_uses === null ? null : Number(r.max_uses),
  used_count: Number(r.used_count), audience: r.audience, allowed_ids: (r.allowed_ids || []).map(Number),
  starts_at: r.starts === null || r.starts === undefined ? null : Number(r.starts), expires_at: r.expires === null || r.expires === undefined ? null : Number(r.expires),
  active: !!r.active, note: r.note || '', created_at: Number(r.created),
});

export async function createDb(conn) {
  const { query, tx } = conn;
  const now = () => Math.floor(Date.now() / 1000);
  const cache = { products: new Map(), settings: new Map(), files: new Map(), admins: new Set() };

  async function reload() {
    cache.products = new Map((await query('SELECT * FROM products')).map((r) => [r.id, r]));
    cache.settings = new Map((await query('SELECT k, v FROM settings')).map((r) => [r.k, r.v]));
    cache.files = new Map((await query('SELECT k, file_id FROM file_cache')).map((r) => [r.k, r.file_id]));
    cache.admins = new Set((await query('SELECT telegram_id FROM users WHERE is_admin')).map((r) => r.telegram_id));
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
        FROM orders WHERE status = 'paid' AND method IN ('stars', 'card')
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
             u.balance_stars
      FROM users u`);
  }

  const ensureUser = (q, id) => q('INSERT INTO users (telegram_id, first_name) VALUES ($1, $2) ON CONFLICT (telegram_id) DO NOTHING', [id, '']);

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
      for (const k of ['referrals_count', 'referral_earned', 'purchases_count', 'balance_uzs', 'balance_stars']) r[k] = Number(r[k]) || 0;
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
    allUserIds: async () => (await query('SELECT telegram_id FROM users WHERE NOT is_blocked')).map((r) => r.telegram_id),
    // audience: all | buyers (>=1 paid order) | nobuyers
    async audienceIds(seg = 'all') {
      const paid = `EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.telegram_id AND o.status = 'paid')`;
      const lang = /^lang_(uz|en|ru)$/.exec(seg);
      const where = seg === 'buyers' ? ` AND ${paid}` : seg === 'nobuyers' ? ` AND NOT ${paid}` : lang ? ` AND u.lang = '${lang[1]}'` : '';
      return (await query(`SELECT u.telegram_id FROM users u WHERE NOT u.is_blocked${where}`)).map((r) => r.telegram_id);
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
    referralList: (id) => query(
      `SELECT u.first_name, u.username, r.total_bonus, r.created_at FROM referrals r JOIN users u ON u.telegram_id = r.referred_id
       WHERE r.referrer_id = $1 ORDER BY r.created_at DESC LIMIT 10`, [id]),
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
    // Buy with the Stars wallet: atomic (debit + paid order + referral bonus). Errors: 'insufficient' | 'owned'.
    async payWithStarsBalance(userId, productId, stars) {
      if (await api.paidOrderFor(userId, productId)) return { error: 'owned' };
      try {
        return await tx(async (q) => {
          const o = (await q(`INSERT INTO orders (user_id, product_id, method, amount, currency, status) VALUES ($1,$2,'balance',$3,'XTR','pending') RETURNING *`, [userId, productId, stars]))[0];
          await q(`SELECT credit_stars($1, $2, 'purchase', $3, $4)`, [userId, -stars, o.id, `Xarid: ${productId}`]);
          await q(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [o.id]);
          const bonus = Number((await q('SELECT pay_referral_bonus($1) AS b', [o.id]))[0].b) || 0;
          const referrerId = bonus > 0 ? (await q('SELECT referred_by FROM users WHERE telegram_id = $1', [userId]))[0].referred_by : null;
          await q(`INSERT INTO events (user_id, src, name, target) VALUES ($1, 'srv', 'paid', $2)`, [userId, productId]);
          return { order: o, bonus, referrerId };
        });
      } catch (e) {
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
    allProducts: () => [...cache.products.values()].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || a.id.localeCompare(b.id)),
    // admin panel: create / update / delete
    async createProduct(p) {
      await query(
        `INSERT INTO products (id, name, price_stars, price_uzs, active, category, version, tagline, description, features, sort_order,
           pkg_key, pkg_size, pkg_sha256, pkg_name, preview_key, preview_size, poster_key, aspect, format, custom)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,TRUE)`,
        [p.id, p.name, p.price_stars, p.price_uzs, p.active !== false, p.category, p.version, p.tagline, p.description, JSON.stringify(p.features || []),
          p.sort_order || 0, p.pkg_key, p.pkg_size, p.pkg_sha256, p.pkg_name, p.preview_key, p.preview_size, p.poster_key, p.aspect ?? null, p.format || 'adaptive']);
      await query('DELETE FROM deleted_products WHERE id = $1', [p.id]);
      await reload();
    },
    async updateProduct(id, patch) {
      const allowed = ['name', 'price_stars', 'price_uzs', 'active', 'category', 'version', 'tagline', 'description', 'features', 'sort_order',
        'pkg_key', 'pkg_size', 'pkg_sha256', 'pkg_name', 'preview_key', 'preview_size', 'poster_key', 'aspect', 'format'];
      const sets = []; const vals = [id];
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
          await q('DELETE FROM products WHERE id = $1', [id]);
          await q('INSERT INTO deleted_products (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [id]);
        });
      } catch (e) { if (e.code === '23503') return { error: 'has_orders', sold: 0, waiting: 0 }; throw e; }
      await reload();
      return { ok: true };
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

    // ---------- orders ----------
    async createOrder(userId, productId, method, amount, currency, status) {
      await ensureUser(query, userId);
      return (await query(
        'INSERT INTO orders (user_id, product_id, method, amount, currency, status) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [userId, productId, method, amount, currency, status]))[0].id;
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
    openStarsOrder: async (u, p) => (await query(`SELECT * FROM orders WHERE user_id = $1 AND product_id = $2 AND method = 'stars' AND status = 'pending' ORDER BY id DESC LIMIT 1`, [u, p]))[0] || null,
    setStatus: (id, s) => query('UPDATE orders SET status = $2 WHERE id = $1', [id, s]),
    setReceipt: (id, fileId, kind) => query(`UPDATE orders SET receipt_file_id = $2, receipt_kind = $3, status = 'review' WHERE id = $1`, [id, fileId, kind]),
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
    expireStale: (ttlSec) => query(
      `UPDATE orders SET status = 'cancelled', note = COALESCE(note || ' · ', '') || 'Vaqt tugadi'
       WHERE status IN ('pending', 'awaiting_receipt') AND created_at < now() - ($1::int * interval '1 second')
       RETURNING id, public_id, user_id, product_id, method, amount, currency`, [ttlSec]),
    async recentCancelled(userId, withinSec = 86400) {
      return (await query(`SELECT id, public_id, product_id FROM orders WHERE user_id = $1 AND status = 'cancelled' AND method = 'card'
        AND created_at > now() - ($2::int * interval '1 second') ORDER BY id DESC LIMIT 1`, [userId, withinSec]))[0] || null;
    },

    // Marks an order paid exactly once and pays the referral bonus. Returns { transitioned, bonus, referrerId }.
    markPaid: (id, chargeId) => tx(async (q) => {
      const r = await q(`UPDATE orders SET status = 'paid', paid_at = now(), charge_id = COALESCE($2, charge_id) WHERE id = $1 AND status <> 'paid' RETURNING *`, [id, chargeId || null]);
      if (!r.length) return { transitioned: false, bonus: 0, referrerId: null };
      const bonus = Number((await q('SELECT pay_referral_bonus($1) AS b', [id]))[0].b) || 0;
      const referrerId = bonus > 0 ? (await q('SELECT referred_by FROM users WHERE telegram_id = $1', [r[0].user_id]))[0].referred_by : null;
      if (r[0].method !== 'grant') await q(`INSERT INTO events (user_id, src, name, target) VALUES ($1, 'srv', 'paid', $2)`, [r[0].user_id, r[0].product_id]);
      return { transitioned: true, bonus, referrerId, order: r[0] };
    }),

    // Buy with bot balance: atomic (balance debit + paid order + referral bonus). Errors: 'insufficient' | 'owned'.
    async payWithBalance(userId, productId, amountUzs) {
      if (await api.paidOrderFor(userId, productId)) return { error: 'owned' };
      try {
        return await tx(async (q) => {
          const o = (await q(`INSERT INTO orders (user_id, product_id, method, amount, currency, status) VALUES ($1,$2,'balance',$3,'UZS','pending') RETURNING *`, [userId, productId, amountUzs]))[0];
          await q(`SELECT credit_balance($1, $2, 'purchase', $3, $4)`, [userId, -amountUzs, o.id, `Xarid: ${productId}`]);
          await q(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [o.id]);
          const bonus = Number((await q('SELECT pay_referral_bonus($1) AS b', [o.id]))[0].b) || 0;
          const referrerId = bonus > 0 ? (await q('SELECT referred_by FROM users WHERE telegram_id = $1', [userId]))[0].referred_by : null;
          await q(`INSERT INTO events (user_id, src, name, target) VALUES ($1, 'srv', 'paid', $2)`, [userId, productId]);
          return { order: o, bonus, referrerId };
        });
      } catch (e) {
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
      const inviters = await query(`SELECT u.telegram_id, u.first_name, u.username, count(*)::bigint AS n, COALESCE(sum(r.total_bonus), 0)::bigint AS earned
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
               o.amount::bigint AS amount, o.currency, o.status, o.public_id AS ref, o.user_id, u.first_name, u.last_name, u.username, FALSE AS paid_real
          FROM orders o JOIN products p ON p.id = o.product_id JOIN users u ON u.telegram_id = o.user_id WHERE o.method <> 'grant'
        UNION ALL
        SELECT 'tx', t.id, extract(epoch from t.created_at)::bigint, t.type, COALESCE(t.note, ''), t.delta, t.currency, 'done', NULL, t.user_id, u.first_name, u.last_name, u.username, t.paid_real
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
      const paidBy = await query(`SELECT target AS id, count(*) AS n FROM events WHERE name = 'paid' AND ts >= $1 GROUP BY target`, [since]);
      const botOpens = await query(`SELECT target AS id, count(*) AS n FROM events WHERE src = 'bot' AND name = 'product' AND ts >= $1 GROUP BY target`, [since]);
      const actions = await query(`SELECT name, target, count(*) AS n, count(DISTINCT sid) AS sessions FROM events
        WHERE ${A} AND name NOT IN ('open','view','product','play','buy','search') GROUP BY name, target ORDER BY n DESC LIMIT 40`, [since]);
      const searches = await query(`SELECT lower(target) AS q, count(*) AS n, count(DISTINCT sid) AS sessions FROM events WHERE ${A} AND name = 'search' AND target <> '' GROUP BY 1 ORDER BY n DESC LIMIT 15`, [since]);
      const bot = await query(`SELECT name, target, count(*) AS n, count(DISTINCT user_id) AS users FROM events WHERE src = 'bot' AND name IN ('cmd','btn') AND ts >= $1 GROUP BY name, target ORDER BY n DESC LIMIT 30`, [since]);
      const daily = await query(`SELECT to_char(date_trunc('day', ts), 'YYYY-MM-DD') AS d, count(DISTINCT sid) AS sessions, count(DISTINCT user_id) AS users FROM events WHERE ${A} GROUP BY 1 ORDER BY 1`, [since]);
      const entries = await query(`SELECT target, count(*) AS n FROM events WHERE ${A} AND name = 'open' GROUP BY target`, [since]);
      const n = (rows) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /^\d+$/.test(v) && !['id', 'target', 'name', 'q', 'loc', 'd'].includes(k) ? Number(v) : v])));
      return {
        days, sessions: num(f.sessions), users: num(f.users), events,
        storage: await (async () => { const r = (await query(`SELECT pg_total_relation_size('events') AS b, (SELECT count(*) FROM events) AS n`))[0]; return { bytes: num(r.b), rows: num(r.n), keepDays: 20 }; })(),
        funnel: { sessions: num(f.sessions), product: num(f.prod), buy: num(f.buy), payopt: num(f.po), paid: num(f.paid), paid_any: num(f.paid_any) },
        video: { played: num(f.played), played_buy: num(f.played_buy), unplayed: num(f.unplayed), unplayed_buy: num(f.unplayed_buy) },
        screens: n(screens), exits: n(exits), actions: n(actions), searches: n(searches), bot: n(bot), daily: n(daily), entries: n(entries),
        products: n(products).map((p) => ({ ...p, paid: num(paidBy.find((x) => x.id === p.id)?.n), bot: num(botOpens.find((x) => x.id === p.id)?.n) })),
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
    async adminUsers({ q = '', limit = 25, offset = 0 }) {
      const s = String(q).trim();
      let where = 'TRUE';
      const params = [];
      if (s) {
        const like = `%${s.toLowerCase().replace(/^@/, '').replace(/[\\%_]/g, (m) => '\\' + m)}%`;
        params.push(like, s.replace(/\D/g, '') || 'x');
        where = `(lower(coalesce(o.username,'')) LIKE $1 OR lower(o.first_name) LIKE $1 OR lower(coalesce(o.last_name,'')) LIKE $1 OR coalesce(o.phone,'') LIKE '%' || $2 || '%' OR o.telegram_id::text = $2)`;
      }
      const base = `FROM user_overview o JOIN users u ON u.telegram_id = o.telegram_id WHERE ${where}`;
      const total = Number((await query(`SELECT count(*) AS c ${base}`, params))[0].c);
      const rows = await query(
        `SELECT o.*, u.is_blocked, u.is_admin ${base} ORDER BY o.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]);
      for (const r of rows) {
        for (const k of ['referrals_count', 'referral_earned', 'purchases_count', 'balance_uzs', 'balance_stars']) r[k] = Number(r[k]) || 0;
        r.created_at = Math.floor(new Date(r.created_at).getTime() / 1000);
      }
      const src = await api.balanceSources(rows.map((r) => r.telegram_id));
      for (const r of rows) r.src = src[r.telegram_id] || { uzs: [], stars: [] };
      return { rows, total };
    },
    async adminUserDetail(id) {
      const profile = await api.profile(id);
      if (!profile) return null;
      const user = await api.getUser(id);
      const orders = await query(`SELECT o.id, o.public_id, o.product_id, p.name AS product_name, o.method, o.amount, o.currency, o.status, o.delivered,
        extract(epoch from o.created_at)::bigint AS created_at FROM orders o JOIN products p ON p.id = o.product_id WHERE o.user_id = $1 ORDER BY o.id DESC LIMIT 50`, [id]);
      const tx = await query(`SELECT id, delta, balance_after, type, note, currency, paid_real, (charge_id IS NOT NULL) AS has_charge, extract(epoch from created_at)::bigint AS created_at FROM balance_tx WHERE user_id = $1 ORDER BY id DESC LIMIT 40`, [id]);
      const refs = await query(`SELECT u.telegram_id, u.first_name, u.username, r.total_bonus FROM referrals r JOIN users u ON u.telegram_id = r.referred_id WHERE r.referrer_id = $1 ORDER BY r.created_at DESC LIMIT 50`, [id]);
      const src = (await api.balanceSources([id]))[id] || { uzs: [], stars: [] };
      return { profile, src, user: { is_blocked: user.is_blocked, is_admin: user.is_admin, referred_by: user.referred_by, lang: user.lang }, orders, tx, refs };
    },
    async adminOrders({ status = null, limit = 25, offset = 0, q = '' }) {
      const conds = [];
      const params = [];
      if (status) { params.push(status); conds.push(`o.status = $${params.length}`); }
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
  setInterval(() => query(`DELETE FROM events WHERE ts < now() - interval '20 days'`).catch((e) => console.error('[events purge]', e.message)), 6 * 3600 * 1000).unref();
  return api;
}
