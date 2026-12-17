// Sealed storage for stock items / shared payloads (logins, passwords, links, keys).
//   createSealer(keyString) -> { configured, weak, kid, seal(obj) -> { data, enc, kid }, open(data, enc) -> obj | null, fingerprint(text) -> string }
// AES-256-GCM, key = SHA-256('stock:' + keyString), random 96-bit IV per value, stored as  v1:<iv>:<tag>:<ciphertext>  (base64url).
// Without a key the object is stored as plain JSON (enc = false) and `configured` is false (the admin panel warns about it).
// open() NEVER throws: a wrong / missing key, a damaged value or garbage returns null. Nothing here logs key material or values.
//
// Two more values are derived from the key by separate one-way steps (never the AES key itself):
//   kid          short id of the key: stored next to every sealed row, so SQL can tell "sealed with the CURRENT key" without decrypting
//   fingerprint  duplicate detector of the plain secret. HMAC-SHA256 with its own key when a key is configured (a database dump alone
//                cannot be used for a dictionary attack on guessable passwords / keys); plain SHA-256 without a key (nothing to protect then)
import crypto from 'node:crypto';

const PREFIX = 'v1';
const FP_PREFIX = 'h1:';
// shorter keys still work (stock that is already sealed must stay readable) but are flagged `weak`: a short key can be brute-forced offline from any ciphertext
export const STOCK_KEY_MIN = 16;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest();

export function createSealer(keyString) {
  const raw = typeof keyString === 'string' ? keyString.trim() : '';
  const configured = raw.length > 0;
  const weak = configured && raw.length < STOCK_KEY_MIN;
  const key = configured ? sha256(`stock:${raw}`) : null;
  const fpKey = configured ? sha256(`stockfp:${raw}`) : null;
  const kid = configured ? sha256(`stockkid:${raw}`).toString('hex').slice(0, 16) : '';

  function seal(obj) {
    if (!isPlainObject(obj)) throw new TypeError('seal() needs a plain object');
    const json = JSON.stringify(obj);
    if (!configured) return { data: json, enc: false, kid: '' };
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { data: [PREFIX, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join(':'), enc: true, kid };
  }

  function open(data, enc) {
    try {
      if (typeof data !== 'string' || !data) return null;
      let json;
      if (enc) {
        if (!configured) return null;
        const parts = data.split(':');
        if (parts.length !== 4 || parts[0] !== PREFIX) return null;
        const iv = Buffer.from(parts[1], 'base64url');
        const tag = Buffer.from(parts[2], 'base64url');
        const ct = Buffer.from(parts[3], 'base64url');
        if (iv.length !== 12 || tag.length !== 16) return null;
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        json = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
      } else json = data;
      const obj = JSON.parse(json);
      return isPlainObject(obj) ? obj : null;
    } catch { return null; }
  }

  function fingerprint(text) {
    const s = String(text);
    if (!configured) return sha256(s).toString('hex');
    return FP_PREFIX + crypto.createHmac('sha256', fpKey).update(s).digest('hex');
  }

  return { configured, weak, kid, seal, open, fingerprint };
}

// is this fingerprint the keyed kind? (rows written before the key existed / before this scheme carry a plain SHA-256)
export const isKeyedFingerprint = (fp) => typeof fp === 'string' && fp.startsWith(FP_PREFIX);
