// Usage: node scripts/set-url.mjs https://your-public-host
// The running server and bot pick it up within ~30s (menu button + Mini App buttons + download links).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const url = (process.argv[2] || '').replace(/\/+$/, '');
if (!/^https:\/\/[^\s/]+/.test(url)) { console.error('Need an https:// URL'); process.exit(1); }
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'public_url.txt'), url + '\n');
console.log('public url set:', url);
