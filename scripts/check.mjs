// Static check used by `npm run check`: syntax-check (node --check) every source file of the project, and make sure that no real
// file refers to a scratch file (scripts/_tmp_*). Usage: node scripts/check.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIR = new Set(['node_modules', 'fixtures', 'data', '.git', 'uploads']);
const isScratch = (f) => path.basename(f).startsWith('_');   // _tmp_*.mjs, _botfx_demo.html ...: temporary files of the build, never checked or shipped

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) walk(p, exts, out); } else if (exts.includes(path.extname(e.name))) out.push(p);
  }
  return out;
}

const files = [
  ...walk(path.join(root, 'src'), ['.mjs', '.js']),
  ...walk(path.join(root, 'scripts'), ['.mjs', '.js']).filter((f) => !isScratch(f)),
  ...walk(path.join(root, 'public'), ['.js']).filter((f) => !isScratch(f)),
  ...walk(path.join(root, 'admin'), ['.js']),
].sort();

let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) { failed++; console.error(`FAIL ${path.relative(root, f)}\n${(r.stderr || r.stdout || '').trim()}\n`); }
}

// nothing shipped or run by npm may depend on a scratch file
const refs = [];
const scan = [...files, path.join(root, 'package.json'), path.join(root, 'render.yaml'), path.join(root, 'README.md'),
  ...walk(path.join(root, 'public'), ['.html', '.css']).filter((f) => !isScratch(f)), ...walk(path.join(root, 'admin'), ['.html', '.css'])];
for (const f of scan) {
  if (!fs.existsSync(f) || path.resolve(f) === path.resolve(fileURLToPath(import.meta.url))) continue;
  const text = fs.readFileSync(f, 'utf8');
  if (/\b_tmp_[a-z0-9_]+/i.test(text)) refs.push(path.relative(root, f));
}
if (refs.length) { failed++; console.error(`FAIL scratch files are referenced from: ${refs.join(', ')}`); }

console.log(failed ? `check: ${failed} problem(s)` : `check: ${files.length} files OK, no scratch references`);
process.exit(failed ? 1 : 0);
