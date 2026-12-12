// Builds data/previews/*.mp4 (+poster jpg), data/packages/*.zip (folder products) and data/manifest.json.
// Usage: node scripts/prepare.mjs [productId ...]   (no args = everything; already-built assets are reused)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const PREV = path.join(DATA, 'previews');
const PKG = path.join(DATA, 'packages');
fs.mkdirSync(PREV, { recursive: true });
fs.mkdirSync(PKG, { recursive: true });

const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog.json'), 'utf8'));
const manifestPath = path.join(DATA, 'manifest.json');
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
const only = new Set(process.argv.slice(2));
const TAR = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar';

const norm = (p) => p.replace(/\//g, path.sep);
const mb = (n) => (n / 1048576).toFixed(1) + 'MB';

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} failed: ${(r.stderr || '').split('\n').slice(-6).join('\n')}`);
}

async function buildPackage(p) {
  const spec = p.package;
  const src = norm(spec.path);
  if (spec.kind === 'zip') {
    if (!fs.existsSync(src)) throw new Error(`package missing: ${src}`);
    if (src.includes('$Recycle.Bin')) {
      const dest = path.join(PKG, `${p.id}-${p.version}.zip`);
      if (!fs.existsSync(dest)) fs.copyFileSync(src, dest);
      return dest;
    }
    return src;
  }
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error(`package folder missing: ${src}`);
  const dest = path.join(PKG, `${p.id}-${p.version}.zip`);
  if (fs.existsSync(dest)) fs.rmSync(dest);
  const args = ['-a', '-c', '-f', dest];
  for (const ex of spec.exclude || []) args.push(`--exclude=${ex}`);
  args.push('-C', path.dirname(src), path.basename(src));
  run(TAR, args);
  return dest;
}

function buildPreview(p) {
  const pv = p.preview;
  const src = norm(pv.src);
  if (!fs.existsSync(src)) throw new Error(`preview source missing: ${src}`);
  const out = path.join(PREV, `${p.id}.mp4`);
  const poster = path.join(PREV, `${p.id}.jpg`);
  if (!fs.existsSync(out)) {
    run('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-ss', String(pv.start || 0), '-t', String(pv.duration || 45), '-i', src,
      '-vf', "scale='min(720,iw)':-2,format=yuv420p",
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-maxrate', '2500k', '-bufsize', '5000k',
      '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', out,
    ]);
  }
  if (!fs.existsSync(poster)) {
    run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '1.5', '-i', out, '-frames:v', '1', '-vf', "scale='min(540,iw)':-2", '-q:v', '4', poster]);
  }
  return { out, poster };
}

let failed = 0;
for (const p of catalog.products) {
  if (only.size && !only.has(p.id)) continue;
  const entry = manifest[p.id] || {};
  try {
    const pkgFile = await buildPackage(p);
    const st = fs.statSync(pkgFile);
    if (entry.package?.file !== pkgFile || entry.package?.size !== st.size || entry.package?.mtimeMs !== st.mtimeMs) {
      entry.package = { file: pkgFile, size: st.size, mtimeMs: st.mtimeMs, sha256: await sha256(pkgFile), fileName: path.basename(pkgFile) };
    }
    const { out, poster } = buildPreview(p);
    entry.preview = { file: out, size: fs.statSync(out).size, poster };
    manifest[p.id] = entry;
    console.log(`OK   ${p.id.padEnd(22)} package ${mb(entry.package.size).padStart(9)}  preview ${mb(entry.preview.size)}`);
  } catch (e) {
    failed++;
    delete manifest[p.id];
    console.log(`FAIL ${p.id.padEnd(22)} ${String(e.message).split('\n')[0]}`);
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}
console.log(failed ? `\n${failed} product(s) failed - they stay hidden from the store until fixed.` : '\nAll products ready.');
process.exit(0);
