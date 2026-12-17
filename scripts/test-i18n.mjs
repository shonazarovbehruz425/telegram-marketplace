// i18n consistency test. Usage: node scripts/test-i18n.mjs
//  - server / bot tables (src/i18n.mjs TABLES, plus every source table on its own): same keys in uz / en / ru, no empty strings,
//    function-valued keys have the same arity and render a clean string in every language
//  - Mini App table (window.I18N in public/i18n.js, loaded in a vm sandbox): the same rules
//  - every key the code uses (_t('key') / t.key / data-i18n) exists in the Uzbek table, hence (by parity) in all languages
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { TABLES, LANGS } from '../src/i18n.mjs';
import uzBase from '../src/i18n/uz.mjs';
import enBase from '../src/i18n/en.mjs';
import ruBase from '../src/i18n/ru.mjs';
import shopCore from '../src/i18n/shop_core.mjs';
import shopBot from '../src/i18n/shop_bot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let n = 0; const ok = (s) => console.log(`ok ${++n} ${s}`);
const fail = (title, list) => assert.fail(`${title} (${list.length}):\n  - ${list.slice(0, 40).join('\n  - ')}${list.length > 40 ? `\n  ... and ${list.length - 40} more` : ''}`);

// ---------- helpers ----------
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
// flatten { a: 1, b: { c: 2 } } -> Map('a' -> 1, 'b.c' -> 2); functions and arrays are leaves (arrays also add '#len')
function flatten(obj, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (isObj(v)) flatten(v, p, out); else out.set(p, v);
  }
  return out;
}
const SAMPLES = [
  ['Sample <b>', 7, 'x', 3, 'uz', 2],
  [7, 3, 12, 5, 2, 9],
  ['ai', 5, 12000, 'x', 3, 2],
  [{ a: 1 }, 2, 3],
  [[1, 2], 3, 4],
  [],
];
const BAD_OUT = /undefined|\bNaN\b|\[object |null\b/;
// a function value must return a string that does not leak "undefined" / "NaN" for at least one plausible argument set
function renders(fn) {
  for (const args of SAMPLES) {
    try { const s = fn(...args); if (typeof s === 'string' && s.length && !BAD_OUT.test(s)) return { good: true, args }; } catch { /* next sample */ }
  }
  return { good: false };
}

function checkParity(label, tables) {
  const flats = Object.fromEntries(LANGS.map((l) => [l, flatten(tables[l] || {})]));
  const problems = [];
  const all = new Set(LANGS.flatMap((l) => [...flats[l].keys()]));
  for (const key of all) {
    const missing = LANGS.filter((l) => !flats[l].has(key));
    if (missing.length) problems.push(`${label}: key "${key}" missing in ${missing.join(', ')}`);
  }
  for (const key of all) {
    const vals = LANGS.map((l) => flats[l].get(key));
    if (vals.some((v) => v === undefined)) continue;
    const kinds = vals.map((v) => (typeof v === 'function' ? 'fn' : Array.isArray(v) ? 'array' : typeof v));
    if (new Set(kinds).size > 1) { problems.push(`${label}: key "${key}" has different value types (${LANGS.map((l, i) => `${l}:${kinds[i]}`).join(' ')})`); continue; }
    if (kinds[0] === 'fn') {
      const ar = vals.map((f) => f.length);
      if (new Set(ar).size > 1) problems.push(`${label}: function "${key}" has different arity (${LANGS.map((l, i) => `${l}:${ar[i]}`).join(' ')})`);
    } else if (kinds[0] === 'array') {
      if (new Set(vals.map((a) => a.length)).size > 1) problems.push(`${label}: array "${key}" has different lengths`);
    }
  }
  return problems;
}

function checkValues(label, tables, { allowEmpty = [] } = {}) {
  const problems = [];
  for (const l of LANGS) {
    for (const [key, v] of flatten(tables[l] || {})) {
      if (typeof v === 'string') {
        if (!v.trim() && !allowEmpty.includes(key)) problems.push(`${label}.${l}.${key}: empty string`);
        if (/\bundefined\b|\[object /.test(v)) problems.push(`${label}.${l}.${key}: contains "undefined"/"[object"`);
      } else if (Array.isArray(v)) {
        v.forEach((x, i) => { if (typeof x === 'string' && !x.trim()) problems.push(`${label}.${l}.${key}[${i}]: empty string`); });
      } else if (typeof v === 'function') {
        // the Uzbek version decides if a function is callable with the samples; then every language must be too
      } else if (v === undefined || v === null) problems.push(`${label}.${l}.${key}: ${v}`);
    }
  }
  // functions: render in every language with the same argument set that works for Uzbek
  const flats = Object.fromEntries(LANGS.map((l) => [l, flatten(tables[l] || {})]));
  for (const [key, fn] of flats.uz) {
    if (typeof fn !== 'function') continue;
    const r = renders(fn);
    if (!r.good) continue;           // needs structured arguments the sample sets do not provide; arity parity above still applies
    for (const l of LANGS) {
      const f = flats[l].get(key);
      if (typeof f !== 'function') continue;
      let s; try { s = f(...r.args); } catch (e) { problems.push(`${label}.${l}.${key}(): throws ${e.message}`); continue; }
      if (typeof s !== 'string' || !s.trim() || BAD_OUT.test(s)) problems.push(`${label}.${l}.${key}(): bad output ${JSON.stringify(String(s)).slice(0, 80)}`);
    }
  }
  return problems;
}

// ---------- 1. server / bot tables ----------
{
  const sources = { base: { uz: uzBase, en: enBase, ru: ruBase }, shop_core: shopCore, shop_bot: shopBot, merged: TABLES };
  const problems = [];
  for (const [label, t] of Object.entries(sources)) {
    for (const l of LANGS) assert.ok(t[l] && Object.keys(t[l]).length, `${label} has a ${l} table`);
    if (label === 'shop_core' || label === 'shop_bot') {
      // a section table may override a base key in one language only (the base supplies the rest); keys that do NOT exist in the base
      // must be complete in all three languages
      const fresh = Object.fromEntries(LANGS.map((l) => [l, Object.fromEntries(Object.entries(t[l]).filter(([k]) => !(k in uzBase)))]));
      problems.push(...checkParity(label + ' (new keys)', fresh));
    } else problems.push(...checkParity(label, t));
  }
  if (problems.length) fail('server/bot i18n key parity', problems);
  ok(`server/bot tables: same keys, value types and function arity in uz/en/ru (base ${Object.keys(uzBase).length}, shop_core ${Object.keys(shopCore.uz).length}, shop_bot ${Object.keys(shopBot.uz).length}, merged ${Object.keys(TABLES.uz).length})`);

  const bad = [];
  for (const [label, t] of Object.entries(sources)) bad.push(...checkValues(label, t));
  if (bad.length) fail('server/bot i18n values', [...new Set(bad)]);
  ok('server/bot tables: no empty strings, every function renders a clean string in every language');

  // keys that shadow a base key must keep the base shape (a string must not turn into a function, or the other way round)
  const shape = [];
  for (const [label, t] of [['shop_core', shopCore], ['shop_bot', shopBot]]) {
    for (const key of Object.keys(t.uz)) {
      if (!(key in uzBase)) continue;
      const a = uzBase[key]; const b = t.uz[key];
      if (typeof a !== typeof b) shape.push(`${label}.${key}: base is ${typeof a}, override is ${typeof b}`);
      else if (typeof a === 'function' && a.length !== b.length) shape.push(`${label}.${key}: base arity ${a.length}, override arity ${b.length} (callers pass the base arguments)`);
    }
  }
  if (shape.length) fail('overriding keys changed shape', shape);
  ok('shop_core / shop_bot overrides keep the base key shape and arity');
}

// ---------- 2. Mini App table ----------
const sandbox = { window: {}, console };
vm.createContext(sandbox);
vm.runInContext(read('public/i18n.js'), sandbox, { filename: 'public/i18n.js' });
const I18N = sandbox.window.I18N;
assert.ok(I18N && LANGS.every((l) => isObj(I18N[l])), 'window.I18N has uz / en / ru');
{
  // `cats` maps free-text category names (Uzbek, the identity) to a translation: uz is empty on purpose, en / ru only list known names
  for (const l of LANGS) for (const [k, v] of Object.entries(I18N[l].cats || {})) assert.ok(typeof v === 'string' && v.trim(), `I18N.${l}.cats.${k} is a non-empty string`);
  const tables = Object.fromEntries(LANGS.map((l) => [l, Object.fromEntries(Object.entries(I18N[l]).filter(([k]) => k !== 'cats'))]));
  const problems = checkParity('I18N', tables);
  if (problems.length) fail('Mini App i18n key parity', problems);
  ok(`Mini App table: same keys, value types and function arity in uz/en/ru (${Object.keys(I18N.uz).length} keys)`);
  // cats is the admin-extensible category map and is allowed to be empty
  const bad = checkValues('I18N', tables);
  if (bad.length) fail('Mini App i18n values', [...new Set(bad)]);
  ok('Mini App table: no empty strings, every function renders a clean string in every language');
  for (const l of LANGS) { assert.ok(I18N[l].name && I18N[l].flag, `${l} has name and flag`); }
  // plural helpers: counts must read right for 0, 1, 2, 5, 11, 21
  for (const key of ['plugins_n', 'programs_n', 'ai_n', 'mine_n']) {
    if (typeof I18N.uz[key] !== 'function') continue;
    for (const l of LANGS) for (const c of [0, 1, 2, 5, 11, 21, 101]) {
      const s = I18N[l][key](c);
      assert.ok(typeof s === 'string' && s.includes(String(c)) && !BAD_OUT.test(s), `${l}.${key}(${c}) = ${s}`);
    }
  }
  // exact singular / plural forms (MINI-I18N-1)
  const want = {
    en: { plugins_n: ['0 plugins', '1 plugin', '2 plugins'], programs_n: ['0 programs', '1 program', '2 programs'], ai_n: ['0 subscriptions', '1 subscription', '2 subscriptions'] },
    ru: { plugins_n: ['0 плагинов', '1 плагин', '2 плагина', '5 плагинов', '11 плагинов', '21 плагин', '22 плагина', '101 плагин'], programs_n: ['1 программа', '2 программы', '5 программ', '21 программа'], ai_n: ['1 подписка', '3 подписки', '11 подписок', '21 подписка'] },
  };
  for (const [l, keys] of Object.entries(want)) for (const [key, list] of Object.entries(keys)) for (const w of list) assert.equal(I18N[l][key](parseInt(w, 10)), w, `${l}.${key}`);
  assert.equal(I18N.en.plugins_in(1, 'AI'), '1 plugin · AI'); assert.equal(I18N.ru.plugins_in(2, 'AI'), '2 плагина · AI'); assert.equal(I18N.ru.plugins_in(5, 'AI'), '5 плагинов · AI');
  ok('Mini App plural / count helpers render for 0, 1, 2, 5, 11, 21, 101');
}

// ---------- 3. keys used by the code exist ----------
// strip comments conservatively (line comments that start a line or follow whitespace; not "http://")
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

// --- 3a. Mini App: _t('key') literals, data-i18n / data-i18n-aria attributes, string-prefix families
{
  const files = ['public/app.js', 'public/index.html'];
  const used = new Map();   // key -> files
  const prefixes = new Map();
  const add = (map, key, f) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(f); };
  for (const f of files) {
    const src = read(f);
    const code = f.endsWith('.js') ? stripComments(src) : src;
    // data-i18n="key" / data-i18n-aria="key" / data-i18n-ph / data-i18n-title ...
    for (const m of code.matchAll(/data-i18n(?:-[a-z]+)?=["']([a-z][a-z0-9_]*)["']/g)) add(used, m[1], f);
    if (!f.endsWith('.js')) continue;
    // _t( ... ) first argument: scan balanced parens, take the part up to the first top-level comma
    for (const m of code.matchAll(/(?<![\w$.])_t\(/g)) {
      let i = m.index + m[0].length; let depth = 1; let first = ''; let inFirst = true; let q = null;
      for (; i < code.length && depth > 0; i++) {
        const c = code[i];
        if (q) { if (c === '\\') { if (inFirst) first += c + code[i + 1]; i++; continue; } if (c === q) q = null; if (inFirst) first += c; continue; }
        if (c === '"' || c === "'" || c === '`') { q = c; if (inFirst) first += c; continue; }
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) break; }
        else if (c === ',' && depth === 1) inFirst = false;
        if (inFirst) first += c;
      }
      // drop comparison operands: sec === 'plugin'
      const cleaned = first.replace(/(?:===?|!==?)\s*(['"])[^'"]*\1/g, '').replace(/(['"])[^'"]*\1\s*(?:===?|!==?)/g, '');
      for (const lit of cleaned.matchAll(/(['"])([A-Za-z_][\w]*)\1(\s*\+)?/g)) {
        if (lit[2].startsWith('_')) continue;   // suffix of a computed key (k + '_i'): covered by the paidMsg family check below
        if (lit[3]) add(prefixes, lit[2], f); else add(used, lit[2], f);
      }
      if (/`[^`]*\$\{/.test(cleaned)) for (const t of cleaned.matchAll(/`([a-z][a-z0-9_]*)\$\{/g)) add(prefixes, t[1], f);
    }
    // paidMsg(p, 'paid_wait') -> _t(stockBased(p) ? k + '_i' : k): both variants must exist
    for (const m of code.matchAll(/paidMsg\([^,()]+,\s*'([a-z][a-z0-9_]*)'\)/g)) { add(used, m[1], f); add(used, m[1] + '_i', f); }
    // lookup tables that feed _t(): DL_KEY = { file: 'dl_file', ... }, SEC keys, etc.
    for (const m of code.matchAll(/\b(DL_KEY|[A-Z_]*I18N_KEYS?)\s*=\s*\{([^}]*)\}/g)) for (const v of m[2].matchAll(/:\s*'([a-z][a-z0-9_]*)'/g)) add(used, v[1], f);
    // direct table reads: I18N[LANG].key / I18N.uz.key
    for (const m of code.matchAll(/I18N(?:\[[A-Za-z_]+\]|\.(?:uz|en|ru))\??\.([a-z][a-z0-9_]*)/g)) add(used, m[1], f);
  }
  // fixed families built at runtime from a known value set
  const FAMILIES = { sec_: ['plugin', 'program', 'ai'], sect_: ['plugin', 'program', 'ai'], search_ph_: ['program', 'ai'], dl_: ['file', 'account', 'link', 'text'], soon_: ['plugin', 'program', 'ai'], next_: ['program', 'ai'] };
  const missing = [];
  for (const [key, fs_] of used) for (const l of LANGS) if (!(key in I18N[l])) missing.push(`${key} (used in ${[...fs_].join(', ')}) missing in I18N.${l}`);
  for (const [pre, fs_] of prefixes) {
    const fam = FAMILIES[pre];
    if (fam) { for (const v of fam) for (const l of LANGS) if (!((pre + v) in I18N[l])) missing.push(`${pre}${v} (family ${pre}*, used in ${[...fs_].join(', ')}) missing in I18N.${l}`); }
    else if (!Object.keys(I18N.uz).some((k) => k.startsWith(pre))) missing.push(`no key starts with "${pre}" (dynamic _t(prefix + x) in ${[...fs_].join(', ')})`);
  }
  if (used.size < 100) assert.fail(`key scan found only ${used.size} keys - extraction is broken`);
  if (missing.length) fail('Mini App keys used by the code but missing from window.I18N', missing);
  // status / transaction label families used through I18N[LANG]['st_' + x] / ['tx_' + x]
  const dyn = [];
  for (const l of LANGS) for (const s of ['pending', 'awaiting_receipt', 'review', 'paid', 'cancelled', 'rejected', 'refunded']) if (!(('st_' + s) in I18N[l])) dyn.push(`st_${s} missing in ${l}`);
  if (dyn.length) fail('order status labels', dyn);
  ok(`Mini App: ${used.size} literal keys + ${prefixes.size} dynamic families used by app.js / index.html exist in uz/en/ru`);
}

// --- 3b. server side: t.key, tr(x).key, (await tOf(x)).key in bot / core / http / admin
{
  const files = ['src/bot.mjs', 'src/core.mjs', 'src/http.mjs', 'src/admin.mjs'];
  // identifiers that are plain JS values named `t` in these files (not the language table) - listed by property, never by file
  // local variables that are named `t` but are NOT the language table (string, rate-limit record, fs.Stats), reviewed one by one
  const NOT_KEYS = new Set(['src/core.mjs:replace', 'src/core.mjs:n', 'src/core.mjs:t', 'src/http.mjs:size', 'src/http.mjs:mtimeMs']);
  const used = new Map();
  const add = (key, f) => { if (!used.has(key)) used.set(key, new Set()); used.get(key).add(f); };
  for (const f of files) {
    const code = stripComments(read(f));
    for (const m of code.matchAll(/(?<![\w$./])t\.([A-Za-z_]\w*)/g)) add(m[1], f);
    for (const m of code.matchAll(/(?<![\w$.])tr\((?:[^()]|\([^()]*(?:\([^()]*\))?[^()]*\))*\)\.([A-Za-z_]\w*)/g)) add(m[1], f);
    for (const m of code.matchAll(/\(await tOf\([^()]*(?:\([^()]*\))?[^()]*\)\)\.([A-Za-z_]\w*)/g)) add(m[1], f);
    for (const m of code.matchAll(/(?<![\w$.])tOf\([^()]*\)\)\.([A-Za-z_]\w*)/g)) add(m[1], f);
  }
  const missing = [];
  for (const [key, fs_] of used) {
    const where = [...fs_].filter((f) => !NOT_KEYS.has(f + ':' + key));
    if (!where.length) continue;
    for (const l of LANGS) if (!(key in TABLES[l])) missing.push(`${key} (used in ${where.join(', ')}) missing in TABLES.${l}`);
  }
  if (used.size < 100) assert.fail(`server key scan found only ${used.size} keys - extraction is broken`);
  if (missing.length) fail('server/bot keys used by the code but missing from the tables', missing);
  ok(`server/bot: ${used.size} t.key / tr(..).key references in bot, core, http, admin resolve in uz/en/ru`);
}

// --- 3c. bot-only keys referenced through other helpers (t[key], buttons built from a table) stay resolvable
{
  const dynamic = [];
  for (const l of LANGS) {
    const t = TABLES[l];
    for (const sec of ['plugin', 'program', 'ai']) {
      if (typeof t.btn_sec !== 'function' || !String(t.btn_sec(sec, 3)).includes('3')) dynamic.push(`${l}.btn_sec(${sec})`);
      if (!t.sec || !t.sec[sec]) dynamic.push(`${l}.sec.${sec}`);
      if (typeof t.sec_head === 'function' && /undefined/.test(t.sec_head(sec, 3, 2))) dynamic.push(`${l}.sec_head(${sec})`);
      if (typeof t.sec_empty === 'function' && /undefined/.test(t.sec_empty(sec))) dynamic.push(`${l}.sec_empty(${sec})`);
    }
    for (const k of ['file', 'account', 'link', 'text']) if (!t.dk || !t.dk[k]) dynamic.push(`${l}.dk.${k}`);
  }
  if (dynamic.length) fail('section / delivery label lookups', dynamic);
  ok('bot section and delivery-kind label tables are complete for plugin / program / ai and file / account / link / text');
}

// ---------- 4. language switch coverage ----------
{
  // every key the Mini App reads for a language must also be defined for the language names picker
  for (const l of LANGS) assert.equal(typeof I18N[l].name, 'string');
  assert.deepEqual(Object.keys(I18N).sort(), [...LANGS].sort(), 'no stray languages in window.I18N');
  assert.deepEqual(Object.keys(TABLES).sort(), [...LANGS].sort());
  ok('language sets match between the server tables and the Mini App');
}
console.log(`ALL ${n} I18N CHECKS PASSED`);
