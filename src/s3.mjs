// Minimal Cloudflare R2 (S3 API) client: SigV4 presigned URLs, streaming upload, buffer download. No dependencies.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (k) => k.split('/').map(enc).join('/');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const sha = (d) => crypto.createHash('sha256').update(d).digest('hex');

export function r2FromEnv(env) {
  const t = (k) => String(env[k] || '').replace(/\s+/g, '');
  const accountId = t('R2_ACCOUNT_ID'), accessKeyId = t('R2_ACCESS_KEY_ID'), secret = t('R2_SECRET_ACCESS_KEY'), bucket = t('R2_BUCKET_NAME');
  if (!accountId || !accessKeyId || !secret || !bucket) return null;
  return createR2({ accountId, accessKeyId, secret, bucket });
}

export function createR2({ accountId, accessKeyId, secret, bucket }) {
  const host = `${accountId}.r2.cloudflarestorage.com`;
  const region = 'auto';

  // at = signing time; a fixed time (start of the UTC day) gives the SAME URL all day, so browsers can cache what it points to
  function presign(method, key, { expires = 600, query = {}, at = new Date() } = {}) {
    const amz = at.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const date = amz.slice(0, 8);
    const scope = `${date}/${region}/s3/aws4_request`;
    const q = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${accessKeyId}/${scope}`, 'X-Amz-Date': amz,
      'X-Amz-Expires': String(expires), 'X-Amz-SignedHeaders': 'host', ...query,
    };
    const canonQuery = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join('&');
    const canonPath = key === '' ? `/${bucket}` : `/${bucket}/${encPath(key)}`;
    const canon = [method, canonPath, canonQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
    const sts = ['AWS4-HMAC-SHA256', amz, scope, sha(canon)].join('\n');
    const kSign = hmac(hmac(hmac(hmac('AWS4' + secret, date), region), 's3'), 'aws4_request');
    return `https://${host}${canonPath}?${canonQuery}&X-Amz-Signature=${hmac(kSign, sts).toString('hex')}`;
  }

  return {
    bucket,
    presignGet: (key, { expires = 900, filename, type, cache, at } = {}) => presign('GET', key, {
      expires, ...(at ? { at } : {}),
      query: {
        ...(filename ? { 'response-content-disposition': `attachment; filename="${filename.replace(/[^\w.\-+]/g, '_')}"` } : {}),
        ...(type ? { 'response-content-type': type } : {}),
        ...(cache ? { 'response-cache-control': cache } : {}),
      },
    }),
    async head(key) {
      const r = await fetch(presign('HEAD', key), { method: 'HEAD' });
      return r.ok ? { size: Number(r.headers.get('content-length')) } : null;
    },
    async getBuffer(key) {
      const r = await fetch(presign('GET', key));
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`R2 GET ${r.status}${r.status === 401 || r.status === 403 ? ' - R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_ACCOUNT_ID / R2_BUCKET_NAME noto\'g\'ri yoki ruxsati yo\'q' : ''}`);
      return Buffer.from(await r.arrayBuffer());
    },
    async putFile(key, file, contentType = 'application/octet-stream') {
      const size = fs.statSync(file).size;
      const r = await fetch(presign('PUT', key, { expires: 3600 }), {
        method: 'PUT', body: Readable.toWeb(fs.createReadStream(file)), duplex: 'half',
        headers: { 'content-length': String(size), 'content-type': contentType },
      });
      if (!r.ok) throw new Error(`R2 PUT ${r.status} ${(await r.text()).slice(0, 200)}`);
    },
    async putBuffer(key, buf, contentType = 'application/octet-stream') {
      const r = await fetch(presign('PUT', key, { expires: 600 }), { method: 'PUT', body: buf, headers: { 'content-type': contentType } });
      if (!r.ok) throw new Error(`R2 PUT ${r.status} ${(await r.text()).slice(0, 200)}`);
    },
    // browser uploads straight to R2 with this URL (bucket needs a CORS rule for the admin origin)
    presignPut: (key, expires = 3600) => presign('PUT', key, { expires }),
    // server-side streaming upload (fallback when the browser cannot reach R2 directly)
    async putStream(key, readable, size, contentType = 'application/octet-stream') {
      const r = await fetch(presign('PUT', key, { expires: 3600 }), {
        method: 'PUT', body: Readable.toWeb(readable), duplex: 'half',
        headers: { 'content-length': String(size), 'content-type': contentType },
      });
      if (!r.ok) throw new Error(`R2 PUT ${r.status} ${(await r.text()).slice(0, 200)}`);
    },
    // raw GET response (stream / Range support)
    getResponse: (key, headers = {}) => fetch(presign('GET', key), { headers }),
    async del(key) {
      const r = await fetch(presign('DELETE', key), { method: 'DELETE' });
      if (!r.ok && r.status !== 404) throw new Error(`R2 DELETE ${r.status}`);
    },
  };
}
