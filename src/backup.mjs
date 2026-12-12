// Keeps market.db alive on hosts with an ephemeral disk (Render free/starter without a disk):
// restore from R2 at boot when no local DB exists, snapshot to R2 shortly after every change and on shutdown.
import fs from 'node:fs';
import path from 'node:path';

const KEY = 'backup/market.db';

export async function restoreDb(r2, dataDir) {
  const file = path.join(dataDir, 'market.db');
  if (!r2 || fs.existsSync(file)) return false;
  const buf = await r2.getBuffer(KEY);
  if (!buf) return false;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, buf);
  console.log(`[backup] restored market.db from R2 (${buf.length} bytes)`);
  return true;
}

export function startBackup({ r2, db, dataDir }) {
  const tmp = path.join(dataDir, 'snapshot.db');
  let timer = null;
  let running = false;
  let again = false;

  async function snapshot() {
    if (running) { again = true; return; }
    running = true;
    try {
      fs.rmSync(tmp, { force: true });
      db.raw.exec(`VACUUM INTO '${tmp.replace(/\\/g, '/').replace(/'/g, "''")}'`);
      await r2.putBuffer(KEY, fs.readFileSync(tmp));
    } catch (e) { console.error('[backup]', e.message); }
    finally { running = false; if (again) { again = false; kick(); } }
  }
  function kick() {
    if (timer) return;
    timer = setTimeout(() => { timer = null; snapshot(); }, 3000);
  }
  db.hooks.onWrite = kick;
  kick();
  const flush = async () => { if (timer) { clearTimeout(timer); timer = null; } await snapshot(); process.exit(0); };
  process.on('SIGTERM', flush);
  process.on('SIGINT', flush);
  console.log('[backup] DB snapshots to R2 enabled');
}
