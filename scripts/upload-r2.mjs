// Uploads the paid zips from data/manifest.json to R2 under unguessable keys and writes packages.json (commit that file).
// Reads R2_* from .env. Usage: node scripts/upload-r2.mjs [productId ...]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { r2FromEnv } from '../src/s3.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = {};
for (const l of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) { const m = /^\s*(R2_[A-Z_]+)\s*=\s*(.*?)\s*$/.exec(l); if (m) env[m[1]] = m[2]; }
const r2 = r2FromEnv(env);
if (!r2) { console.error('R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET_NAME missing in .env'); process.exit(1); }

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'manifest.json'), 'utf8'));
const outFile = path.join(ROOT, 'packages.json');
const out = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : {};
const only = new Set(process.argv.slice(2));
const mb = (n) => (n / 1048576).toFixed(1) + 'MB';

for (const [id, m] of Object.entries(manifest)) {
  if (only.size && !only.has(id)) continue;
  const pkg = m.package;
  const prev = out[id];
  if (prev && prev.sha256 === pkg.sha256) {
    const h = await r2.head(prev.key).catch(() => null);
    if (h && h.size === pkg.size) { console.log(`SKIP ${id} (already in R2)`); continue; }
  }
  const key = `pkg/${crypto.randomBytes(16).toString('hex')}/${pkg.fileName}`;
  const t0 = Date.now();
  process.stdout.write(`UP   ${id} ${mb(pkg.size)} ... `);
  try {
    await r2.putFile(key, pkg.file, 'application/zip');
    const h = await r2.head(key);
    if (!h || h.size !== pkg.size) throw new Error(`size mismatch after upload (${h?.size} vs ${pkg.size})`);
    out[id] = { key, size: pkg.size, sha256: pkg.sha256, fileName: pkg.fileName };
    fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
    console.log(`ok ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  } catch (e) { console.log('FAIL', e.message); }
}
console.log(`\npackages.json: ${Object.keys(out).length} product(s) in R2`);
