import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'market.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, username TEXT, first_name TEXT, is_admin INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY, price_stars INTEGER NOT NULL, price_uzs INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, product_id TEXT NOT NULL,
      method TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL,
      status TEXT NOT NULL, charge_id TEXT, receipt_file_id TEXT, receipt_kind TEXT,
      created_at INTEGER NOT NULL, paid_at INTEGER, delivered INTEGER NOT NULL DEFAULT 0, note TEXT
    );
    CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, status);
    CREATE TABLE IF NOT EXISTS downloads (
      token TEXT PRIMARY KEY, order_id INTEGER NOT NULL, product_id TEXT NOT NULL, user_id INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, max_uses INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS file_cache (k TEXT PRIMARY KEY, file_id TEXT NOT NULL);
  `);

  const now = () => Math.floor(Date.now() / 1000);
  const q = {
    upsertUser: db.prepare(`INSERT INTO users(id,username,first_name,created_at,last_seen) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, last_seen=excluded.last_seen`),
    getUser: db.prepare('SELECT * FROM users WHERE id=?'),
    admins: db.prepare('SELECT id FROM users WHERE is_admin=1'),
    setAdmin: db.prepare('UPDATE users SET is_admin=? WHERE id=?'),
    allUsers: db.prepare('SELECT id FROM users'),
    getProduct: db.prepare('SELECT * FROM products WHERE id=?'),
    insProduct: db.prepare('INSERT OR IGNORE INTO products(id,price_stars,price_uzs,active) VALUES(?,?,?,1)'),
    setPrice: db.prepare('UPDATE products SET price_stars=?, price_uzs=? WHERE id=?'),
    setActive: db.prepare('UPDATE products SET active=? WHERE id=?'),
    allProducts: db.prepare('SELECT * FROM products'),
    insOrder: db.prepare(`INSERT INTO orders(user_id,product_id,method,amount,currency,status,created_at) VALUES(?,?,?,?,?,?,?)`),
    getOrder: db.prepare('SELECT * FROM orders WHERE id=?'),
    paidOrderFor: db.prepare(`SELECT * FROM orders WHERE user_id=? AND product_id=? AND status='paid' ORDER BY id DESC LIMIT 1`),
    userPaid: db.prepare(`SELECT * FROM orders WHERE user_id=? AND status='paid' ORDER BY paid_at DESC`),
    latestAwaiting: db.prepare(`SELECT * FROM orders WHERE user_id=? AND status='awaiting_receipt' ORDER BY id DESC LIMIT 1`),
    openStars: db.prepare(`SELECT * FROM orders WHERE user_id=? AND product_id=? AND method='stars' AND status='pending' ORDER BY id DESC LIMIT 1`),
    setStatus: db.prepare('UPDATE orders SET status=? WHERE id=?'),
    setReceipt: db.prepare(`UPDATE orders SET receipt_file_id=?, receipt_kind=?, status='review' WHERE id=?`),
    markPaid: db.prepare(`UPDATE orders SET status='paid', paid_at=?, charge_id=COALESCE(?,charge_id) WHERE id=?`),
    setDelivered: db.prepare('UPDATE orders SET delivered=? WHERE id=?'),
    recentOrders: db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT ?'),
    undelivered: db.prepare(`SELECT * FROM orders WHERE status='paid' AND delivered=0`),
    insDl: db.prepare('INSERT INTO downloads(token,order_id,product_id,user_id,expires_at,max_uses) VALUES(?,?,?,?,?,?)'),
    getDl: db.prepare('SELECT * FROM downloads WHERE token=?'),
    useDl: db.prepare('UPDATE downloads SET uses=uses+1 WHERE token=?'),
    getSet: db.prepare('SELECT v FROM settings WHERE k=?'),
    putSet: db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v'),
    getCache: db.prepare('SELECT file_id FROM file_cache WHERE k=?'),
    putCache: db.prepare('INSERT INTO file_cache(k,file_id) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET file_id=excluded.file_id'),
    stats: db.prepare(`SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM orders WHERE status='paid') AS paid,
      (SELECT COALESCE(SUM(amount),0) FROM orders WHERE status='paid' AND currency='XTR') AS stars,
      (SELECT COALESCE(SUM(amount),0) FROM orders WHERE status='paid' AND currency='UZS') AS uzs,
      (SELECT COUNT(*) FROM orders WHERE status='review') AS review`),
    perProduct: db.prepare(`SELECT product_id, COUNT(*) AS n FROM orders WHERE status='paid' GROUP BY product_id ORDER BY n DESC`),
  };

  const api = {
    raw: db,
    now,
    touchUser: (u) => q.upsertUser.run(u.id, u.username || null, u.first_name || '', now(), now()),
    getUser: (id) => q.getUser.get(id),
    adminIds: () => q.admins.all().map((r) => r.id),
    setAdmin: (id, v) => q.setAdmin.run(v ? 1 : 0, id),
    allUserIds: () => q.allUsers.all().map((r) => r.id),
    seedProduct: (p) => q.insProduct.run(p.id, p.price_stars, p.price_uzs ?? Math.round((p.price_stars * 200) / 1000) * 1000),
    getProduct: (id) => q.getProduct.get(id),
    allProducts: () => q.allProducts.all(),
    setPrice: (id, stars, uzs) => q.setPrice.run(stars, uzs, id),
    setActive: (id, v) => q.setActive.run(v ? 1 : 0, id),
    createOrder: (userId, productId, method, amount, currency, status) =>
      Number(q.insOrder.run(userId, productId, method, amount, currency, status, now()).lastInsertRowid),
    getOrder: (id) => q.getOrder.get(id),
    paidOrderFor: (u, p) => q.paidOrderFor.get(u, p),
    userPaid: (u) => q.userPaid.all(u),
    latestAwaiting: (u) => q.latestAwaiting.get(u),
    openStarsOrder: (u, p) => q.openStars.get(u, p),
    setStatus: (id, s) => q.setStatus.run(s, id),
    setReceipt: (id, fileId, kind) => q.setReceipt.run(fileId, kind, id),
    markPaid: (id, chargeId) => q.markPaid.run(now(), chargeId || null, id),
    setDelivered: (id, v) => q.setDelivered.run(v ? 1 : 0, id),
    recentOrders: (n) => q.recentOrders.all(n),
    undelivered: () => q.undelivered.all(),
    createDownload: (order, ttlSec = 7 * 86400, maxUses = 10) => {
      const token = crypto.randomBytes(24).toString('base64url');
      q.insDl.run(token, order.id, order.product_id, order.user_id, now() + ttlSec, maxUses);
      return token;
    },
    getDownload: (t) => q.getDl.get(t),
    useDownload: (t) => q.useDl.run(t),
    getSetting: (k) => q.getSet.get(k)?.v ?? null,
    setSetting: (k, v) => q.putSet.run(k, String(v)),
    getCache: (k) => q.getCache.get(k)?.file_id ?? null,
    putCache: (k, v) => q.putCache.run(k, v),
    stats: () => ({ ...q.stats.get(), perProduct: q.perProduct.all() }),
  };
  // change notification (used to snapshot the DB to R2 on hosts with an ephemeral disk)
  api.hooks = { onWrite: () => {} };
  for (const n of ['setAdmin', 'setPrice', 'setActive', 'createOrder', 'setStatus', 'setReceipt', 'markPaid', 'setDelivered', 'createDownload', 'setSetting', 'putCache', 'useDownload']) {
    const fn = api[n];
    api[n] = (...a) => { const r = fn(...a); api.hooks.onWrite(); return r; };
  }
  return api;
}
