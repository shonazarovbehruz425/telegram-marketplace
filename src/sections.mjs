// Catalog sections and delivery kinds - the single source of truth for every module (server, bot, admin).
// See SECTIONS_SPEC.md. Pure data + tiny helpers only (no imports) so it can be used anywhere without cycles.

export const SECTIONS = ['plugin', 'program', 'ai'];
export const DELIVERIES = ['file', 'account', 'link', 'text'];
export const STOCK_MODES = ['unique', 'shared'];

// which delivery kinds a section may use
export const SECTION_DELIVERIES = { plugin: ['file'], program: ['file', 'link', 'text'], ai: ['account', 'link', 'text'] };

export const isSection = (s) => SECTIONS.includes(s);
export const isDelivery = (d) => DELIVERIES.includes(d);
// delivery comes from stock items / shared data instead of an uploaded file
export const isStockDelivery = (delivery) => delivery !== 'file';
// a customer may buy the same product again (each purchase = its own order and its own stock item)
export const isRepeatableSection = (section) => section === 'ai';
// The real rule: only AI products with their OWN item per sale are repeatable. A shared payload (one link / text for everybody)
// gives a second purchase the identical content, so it is one-per-customer like programs and plugins.
export const isRepeatable = (section, stockMode) => isRepeatableSection(section) && stockMode !== 'shared';

// fields a stock item / shared payload may carry, per delivery kind (first = required)
export const ITEM_FIELDS = { account: ['login', 'password', 'note'], link: ['link', 'note'], text: ['text', 'note'] };
export const ITEM_REQUIRED = { account: ['login', 'password'], link: ['link'], text: ['text'] };
export const ITEM_MAX = 2000;   // max chars per field

// ---------------------------------------------------------------------------------------------------------------------
// Stock text parsing + item validation (pure, no I/O). Used by the admin API (bulk add, shared payload) and by tests.
// ---------------------------------------------------------------------------------------------------------------------
export const STOCK_MAX_ENTRIES = 500;   // entries accepted per bulk-add call

const NUL = /\u0000/g;
// \r\n, \r and \n are all line breaks (pasted from Windows / old Mac editors)
const splitLines = (text) => String(text ?? '').replace(NUL, '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);

// Trim + cap check of one item object. Returns { fields } or { error, field }. Unknown keys are dropped.
const FIELD_LABEL = { login: 'Login', password: 'Parol', link: 'Havola', text: 'Matn / kalit', note: 'Izoh' };
export function cleanItemFields(delivery, raw) {
  const names = ITEM_FIELDS[delivery];
  if (!names) return { error: 'Yetkazib berish turi noto\'g\'ri', field: 'delivery' };
  const src = raw && typeof raw === 'object' ? raw : {};
  const fields = {};
  for (const k of names) {
    const v = String(src[k] ?? '').replace(NUL, '').replace(/\r\n?/g, '\n').trim();
    if (v.length > ITEM_MAX) return { error: `${FIELD_LABEL[k]} ${ITEM_MAX} belgidan oshmasin`, field: k };
    if (v) fields[k] = v;
  }
  for (const k of ITEM_REQUIRED[delivery]) if (!fields[k]) return { error: `${FIELD_LABEL[k]} kiriting`, field: k };
  if (delivery === 'link') {
    if (!isHttpUrl(fields.link)) return { error: 'Havola http:// yoki https:// bilan boshlansin', field: 'link' };
  }
  return { fields };
}

export function isHttpUrl(s) {
  if (typeof s !== 'string' || /\s/.test(s) || !/^https?:\/\//i.test(s)) return false;
  try { const u = new URL(s); return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname; } catch { return false; }
}

// text -> { items: [fields], invalid: [{ line, reason }], truncated }   (line numbers are 1-based, in the pasted text)
//  account: one per line  login<sep>password[<sep>note]   sep = "|" if the line has one, else TAB, else the FIRST ":" (password = the rest)
//  link:    one URL per line, optional  " | note"
//  text:    entries separated by a line containing only ---; without any --- every non-empty line is an entry
export function parseStockText(text, delivery) {
  const items = [];
  const invalid = [];
  let truncated = false;
  if (!ITEM_FIELDS[delivery]) return { items, invalid: [{ line: 0, reason: 'Yetkazib berish turi noto\'g\'ri' }], truncated };
  const lines = splitLines(text);
  const add = (line, parsed) => {
    if (items.length + invalid.length >= STOCK_MAX_ENTRIES) {
      if (!truncated) { truncated = true; invalid.push({ line, reason: `Bir martada ko'pi bilan ${STOCK_MAX_ENTRIES} ta yozuv qabul qilinadi` }); }
      return false;
    }
    if (parsed.reason) invalid.push({ line, reason: parsed.reason });
    else items.push(parsed.fields);
    return true;
  };
  const finish = (line, fields) => {
    const c = cleanItemFields(delivery, fields);
    return c.error ? { reason: c.error } : { fields: c.fields };
  };

  if (delivery === 'text') {
    const hasSep = lines.some((l) => l.trim() === '---');
    if (hasSep) {
      let buf = []; let start = 0;
      const flush = () => {
        const body = buf.join('\n').trim();
        const at = start;
        buf = []; start = 0;
        if (!body) return true;
        return add(at, finish(at, { text: body }));
      };
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim() === '---') { if (!flush()) return { items, invalid, truncated }; continue; }
        if (!buf.length && !lines[i].trim()) continue;   // leading blank lines of an entry
        if (!buf.length) start = i + 1;
        buf.push(lines[i]);
      }
      flush();
    } else {
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i].trim();
        if (!l) continue;
        if (!add(i + 1, finish(i + 1, { text: l }))) break;
      }
    }
    return { items, invalid, truncated };
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    let fields;
    if (delivery === 'account') {
      let parts;
      if (raw.includes('|')) parts = raw.split('|');
      else if (raw.includes('\t')) parts = raw.split('\t');
      else {
        const k = raw.indexOf(':');
        if (k < 0) { if (!add(i + 1, { reason: 'Ajratuvchi topilmadi (login:parol yoki login|parol)' })) break; continue; }
        parts = [raw.slice(0, k), raw.slice(k + 1)];
      }
      const sepIsPipe = raw.includes('|');
      const rest = parts.slice(2).join(sepIsPipe ? '|' : '\t');
      fields = { login: parts[0], password: parts[1] ?? '', note: rest };
      if (!String(fields.login).trim() || !String(fields.password).trim()) { if (!add(i + 1, { reason: 'Login yoki parol bo\'sh' })) break; continue; }
    } else {   // link
      const k = raw.indexOf('|');
      const url = (k < 0 ? raw : raw.slice(0, k)).trim();
      const note = k < 0 ? '' : raw.slice(k + 1);
      if (!isHttpUrl(url)) { if (!add(i + 1, { reason: /\s/.test(url) ? 'Havola ichida bo\'sh joy bo\'lmasin' : 'Havola http:// yoki https:// bilan boshlansin' })) break; continue; }
      fields = { link: url, note };
    }
    if (!add(i + 1, finish(i + 1, fields))) break;
  }
  return { items, invalid, truncated };
}
