import fs from 'node:fs';
import path from 'node:path';

export class TgError extends Error {
  constructor(method, data) {
    super(`${method}: ${data?.description || 'request failed'}`);
    this.code = data?.error_code;
    this.params = data?.parameters;
  }
}

// files: { fieldName: { path | buffer, filename } }
export function createTg(token) {
  const base = `https://api.telegram.org/bot${token}`;

  const stripStyle = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'style' ? undefined : x)));

  async function call(method, params = {}, files = null, signal) {
    let styled = true;
    for (let attempt = 0; attempt < 4; attempt++) {
      let res;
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
        res = await fetch(`${base}/${method}`, { method: 'POST', body: fd, signal });
      } else {
        res = await fetch(`${base}/${method}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal,
        });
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
