// Object storage for uploaded plugin zips, preview videos and posters.
//   R2 configured -> Cloudflare R2 (production)    |    otherwise -> local folder data/uploads (development / tests)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

export const LIMITS = {
  package: { max: 2 * 1024 ** 3, ext: ['.zip'], label: 'ZIP' },
  preview: { max: 50 * 1024 ** 2, ext: ['.mp4', '.mov', '.webm'], label: 'MP4/WebM video' },
  poster: { max: 3 * 1024 ** 2, ext: ['.jpg', '.jpeg', '.png', '.webp'], label: 'JPG/PNG rasm' },
};
const KEY_RE = /^up\/(package|preview|poster)\/[a-f0-9]{32}\/[A-Za-z0-9._-]{1,120}$/;

export const keyKind = (key) => KEY_RE.exec(String(key))?.[1] || null;
export const isUploadKey = (key) => KEY_RE.test(String(key));

export function createStorage({ r2, dataDir }) {
  const mode = r2 ? 'r2' : 'local';
  const dir = path.join(dataDir, 'uploads');
  const localPath = (key) => {
    const p = path.resolve(dir, key);
    if (!p.startsWith(dir + path.sep)) throw new Error('bad key');
    return p;
  };

  return {
    mode,
    newKey(kind, filename) {
      const ext = path.extname(String(filename)).toLowerCase().replace(/[^.a-z0-9]/g, '');
      const base = path.basename(String(filename), path.extname(String(filename))).normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'file';
      return `up/${kind}/${crypto.randomBytes(16).toString('hex')}/${base}${ext}`;
    },
    presignPut: (key) => (r2 ? r2.presignPut(key) : null),

    async head(key) {
      if (r2) return r2.head(key);
      try { return { size: fs.statSync(localPath(key)).size }; } catch { return null; }
    },
    async getBuffer(key) {
      if (r2) return r2.getBuffer(key);
      try { return await fs.promises.readFile(localPath(key)); } catch { return null; }
    },
    async firstBytes(key, n = 4) {
      if (r2) { const r = await r2.getResponse(key, { Range: `bytes=0-${n - 1}` }); return r.ok ? Buffer.from(await r.arrayBuffer()).subarray(0, n) : null; }
      try { const fd = await fs.promises.open(localPath(key), 'r'); const b = Buffer.alloc(n); await fd.read(b, 0, n, 0); await fd.close(); return b; } catch { return null; }
    },
    async sha256(key) {
      const h = crypto.createHash('sha256');
      if (r2) {
        const r = await r2.getResponse(key);
        if (!r.ok) throw new Error(`R2 GET ${r.status}`);
        for await (const chunk of Readable.fromWeb(r.body)) h.update(chunk);
      } else for await (const chunk of fs.createReadStream(localPath(key))) h.update(chunk);
      return h.digest('hex');
    },
    // streaming upload through this server (used when the browser cannot PUT to R2 directly, and in local mode)
    async putStream(key, readable, size) {
      if (r2) return r2.putStream(key, readable, size);
      const p = localPath(key);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      await pipeline(readable, fs.createWriteStream(p));
    },
    // where a client should fetch the object: { redirect } (R2 presigned URL) or { file } (local path)
    // stable: the same signed URL for the whole UTC day (valid 2 days) with a browser cache header -> repeat visits load it from cache
    locate(key, { expires = 900, filename, type, stable = false } = {}) {
      if (r2 && stable) {
        const day = new Date(); day.setUTCHours(0, 0, 0, 0);
        return { redirect: r2.presignGet(key, { expires: 2 * 86400, filename, type, at: day, cache: 'public, max-age=86400' }) };
      }
      if (r2) return { redirect: r2.presignGet(key, { expires, filename, type }) };
      return { file: localPath(key) };
    },
    // proxy an object to the response with Range support (admin panel playback)
    async pipeTo(req, res, key, { type }) {
      if (!r2) return false;
      const up = await r2.getResponse(key, req.headers.range ? { Range: req.headers.range } : {});
      if (!up.ok && up.status !== 206) { res.writeHead(up.status === 404 ? 404 : 502).end(); return true; }
      const h = { 'Content-Type': type || up.headers.get('content-type') || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=300' };
      for (const k of ['content-length', 'content-range']) if (up.headers.get(k)) h[k] = up.headers.get(k);
      res.writeHead(up.status, h);
      if (req.method === 'HEAD') { res.end(); return true; }
      await pipeline(Readable.fromWeb(up.body), res).catch(() => res.destroy());
      return true;
    },
    async remove(key) {
      if (!isUploadKey(key)) return; // never delete legacy / seed objects
      try { if (r2) await r2.del(key); else await fs.promises.rm(path.dirname(localPath(key)), { recursive: true, force: true }); } catch (e) { console.error('[storage remove]', e.message); }
    },
  };
}
