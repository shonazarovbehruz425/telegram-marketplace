// Connection adapters exposing the same tiny interface: { query(text, params) -> rows[], tx(fn(query)), close() }
//   DATABASE_URL=postgresql://...   -> Neon / any Postgres via `pg`
//   DATABASE_URL=pglite:./data/pg   -> embedded Postgres (local development and tests only)
import fs from 'node:fs';
import path from 'node:path';

export async function connect(url, { root, schemaFile } = {}) {
  if (!url) throw new Error('DATABASE_URL is not set (Neon connection string, or pglite:./data/pg for local dev)');

  if (url.startsWith('pglite:')) {
    const { PGlite } = await import('@electric-sql/pglite');
    const target = url.slice('pglite:'.length) || './data/pg';
    const mem = target === ':memory:';
    const dir = mem ? undefined : path.resolve(root || '.', target);
    if (dir) fs.mkdirSync(path.dirname(dir), { recursive: true });
    const pg = new PGlite(dir, { parsers: { 20: (v) => Number(v) } });
    await pg.waitReady;
    if (schemaFile) await pg.exec(fs.readFileSync(schemaFile, 'utf8'));
    return {
      kind: 'pglite',
      query: async (t, p) => (await pg.query(t, p)).rows,
      tx: (fn) => pg.transaction(async (c) => fn(async (t, p) => (await c.query(t, p)).rows)),
      close: () => pg.close(),
    };
  }

  const pg = (await import('pg')).default;
  pg.types.setTypeParser(20, (v) => Number(v)); // BIGINT -> number (Telegram ids and so'm amounts are far below 2^53)
  const u = new URL(url);
  u.searchParams.delete('channel_binding');
  const pool = new pg.Pool({ connectionString: u.toString(), max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 20000 });
  pool.on('error', (e) => console.error('[pg pool]', e.message));
  const query = async (t, p) => (await pool.query(t, p)).rows;
  const conn = {
    kind: 'pg',
    query,
    tx: async (fn) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const r = await fn(async (t, p) => (await c.query(t, p)).rows);
        await c.query('COMMIT');
        return r;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { c.release(); }
    },
    close: () => pool.end(),
  };
  const ok = await query("SELECT to_regclass('public.users') AS u, to_regproc('pay_referral_bonus') AS f");
  if (!ok[0].u || !ok[0].f) throw new Error('Database schema is missing: run db/schema.sql in the Neon SQL editor first.');
  return conn;
}
