import fs from 'node:fs';
import path from 'node:path';

export class TgError extends Error {
  constructor(method, data) {
    super(`${method}: ${data?.description || 'request failed'}`);
    this.code = data?.error_code;
    this.params = data?.parameters;
  }
}

// network errors that happen BEFORE the request reaches Telegram (no connection made): safe to retry, nothing can be sent twice
const CONNECT_ERR = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT']);
export const isConnectError = (e) => {
  const c = e?.cause;
  return !!c && (CONNECT_ERR.has(c.code) || (Array.isArray(c.errors) && c.errors.length > 0 && c.errors.every((x) => CONNECT_ERR.has(x?.code))));
};

// files: { fieldName: { path | buffer, filename } }
export function createTg(token, { fetchImpl = (...a) => fetch(...a), retryDelay = 1000 } = {}) {
  const base = `https://api.telegram.org/bot${token}`;

  const stripStyle = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'style' ? undefined : x)));

  async function call(method, params = {}, files = null, signal) {
    let styled = true; let netTries = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      let res;
      try {
      if (files) {
        const fd = new FormData();
        for (const [k, v] of Object.entries(params)) {
          if (v === undefined || v === null) continue;
          fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
        }
        for (const [k, f] of Object.entries(files)) {
          const buf = f.buffer || (await fs.promises.readFile(f.path));
          fd.append(k, new Blob([buf]), f.filename || path.basename(f.path));
        }
        res = await fetchImpl(`${base}/${method}`, { method: 'POST', body: fd, signal });
      } else {
        res = await fetchImpl(`${base}/${method}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal,
        });
      }
      } catch (e) {   // could not connect at all: wait and try again (3 times); errors after the request went out are not retried
        if (signal?.aborted || !isConnectError(e) || netTries >= 3) throw e;
        netTries++; attempt--;
        await new Promise((r) => setTimeout(r, retryDelay * netTries));
        continue;
      }
      const data = await res.json().catch(() => null);
      if (data?.ok) return data.result;
      if (data?.error_code === 429 && attempt < 3) {
        await new Promise((r) => setTimeout(r, ((data.parameters?.retry_after || 1) + 0.5) * 1000));
        continue;
      }
      if (styled && params.reply_markup && /style|button|BUTTON/i.test(data?.description || '') && data?.error_code === 400) {
        styled = false; params = { ...params, reply_markup: stripStyle(params.reply_markup) }; attempt--; continue;
      }
      throw new TgError(method, data);
    }
  }

  return { call, token };
}
