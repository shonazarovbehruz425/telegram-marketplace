// Admin panel front-end logic (admin/admin.js) that can be tested without a browser: the pure helpers are cut out of the real source
// (no copy that could drift) and run in a vm sandbox, then compared with the server. Usage: node scripts/test-admin-ui.mjs
//  - ADM-2  the bulk-add preview counts duplicates exactly like the server (note is not part of the identity)
//  - ADM-3  analytics labels of item_view / item_copy
//  - ADM-5  no plugin / file wording left in the shared dialogs and messages
//  - ADM-7  paid-but-undelivered orders are flagged; the "Yuborilmadi" filter and the payments rows carry the data
//  - ADM-8  a "shared" product that still holds unique items keeps its stock manager
//  - ADM-9  a rejected upload restores the stored file box
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { connect } from '../src/pgconn.mjs';
import { createDb } from '../src/db.mjs';
import { parseStockText } from '../src/sections.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'admin', 'admin.js'), 'utf8').replace(/\r\n/g, '\n');
let n = 0;
const ok = (m) => console.log(`ok ${++n} ${m}`);

// ---------- cut pieces of the real source ----------
function constLine(name) {
  const m = new RegExp(`^const ${name} = .*$`, 'm').exec(src);
  assert.ok(m, `admin.js: const ${name} not found`);
  return m[0];
}
function fnSource(name) {
  const at = src.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  assert.ok(at >= 0, `admin.js: function ${name} not found`);
  let i = src.indexOf('{', at), depth = 0, inStr = null, esc = false;
  for (; i < src.length; i++) {   // brace matching that skips strings / template text well enough for this file's style
    const c = src[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
const helpers = ['esc', 'FIELD_L', 'ITEM_FIELDS', 'ITEM_REQ', 'itemKey', 'isStock', 'isUnique', 'stockRows', 'hasOrphan', 'isHttpUrl', 'STATUS', 'undeliv']
  .map(constLine).join('\n') + '\n' + fnSource('parseStockClient');
const sb = { URL };
vm.createContext(sb);
vm.runInContext(`${helpers}\nthis.api = { parseStockClient, itemKey, hasOrphan, isUnique, undeliv, stockRows };`, sb);
const A = sb.api;

// ---------- ADM-2: preview == server ----------
const preview = (text, d) => {   // exactly what skPreview() computes
  const r = A.parseStockClient(text, d), seen = new Set(); let dup = 0;
  for (const it of r.items) { const k = A.itemKey(d, it); if (seen.has(k)) dup++; else seen.add(k); }
  return { ok: r.items.length - dup, dup, bad: r.invalid.length };
};
assert.deepEqual(preview('d1|pw|n1\nd1|pw|n2', 'account'), { ok: 1, dup: 1, bad: 0 }, 'same login+password, different note = one item');
assert.deepEqual(preview('d1|pw|n1\nd1|pw2|n1', 'account'), { ok: 2, dup: 0, bad: 0 }, 'different password = different item');
assert.deepEqual(preview('https://a.b/x | one\nhttps://a.b/x | two\nhttps://a.b/y', 'link'), { ok: 2, dup: 1, bad: 0 });
assert.deepEqual(preview('K1\nK1\n\nK2', 'text'), { ok: 2, dup: 1, bad: 0 });
ok('ADM-2: preview dedupe ignores the note (repro: d1|pw|n1 + d1|pw|n2 -> 1 valid, 1 duplicate)');

const conn = await connect('pglite::memory:', { root, schemaFile: path.join(root, 'db', 'schema.sql') });
const db = await createDb(conn, { stockKey: 'admin-ui-test-key-0123456789' });
const mk = async (id, delivery) => { await db.createProduct({ id, name: id, price_stars: 10, price_uzs: 5000, category: 'T', version: '', tagline: '', description: '', features: [], section: 'ai', delivery, stock_mode: 'unique' }); return id; };
const pids = { account: await mk('ui-acc', 'account'), link: await mk('ui-link', 'link'), text: await mk('ui-text', 'text') };
let seed = 20260101;
const rnd = (k) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % k; };
const pick = (a) => a[rnd(a.length)];
const gen = {
  account: () => { const l = pick(['a', 'b', 'c@x.io']), p = pick(['p1', 'p2']), note = pick(['', '|n1', '|n2', '|n3']); return pick([`${l}|${p}${note}`, `${l}:${p}`, `${l}\t${p}${note.replace('|', '\t')}`, `${l}|`, '', '  ']); },
  link: () => { const u = pick(['https://a.io/1', 'https://a.io/2', 'http://b.io']), note = pick(['', ' | n1', ' | n2']); return pick([`${u}${note}`, `${u}${note}`, 'nope', '', 'ftp://x.y']); },
  text: () => pick(['K1', 'K2', 'K3', '', '  K1  ', 'x y']),
};
let compared = 0, mism = 0;
for (const d of ['account', 'link', 'text']) {
  for (let round = 0; round < 40; round++) {
    const text = Array.from({ length: 1 + rnd(14) }, gen[d]).join('\n');
    const pv = preview(text, d);
    const pid = `${pids[d]}-r${round}`;
    await mk(pid, d);
    const parsed = parseStockText(text, d);
    const sv = parsed.items.length ? await db.addStock(pid, parsed.items) : { added: 0, duplicates: 0 };   // what POST /products/:id/stock does (empty product: no db duplicates)
    compared++;
    if (pv.ok !== sv.added || pv.dup !== sv.duplicates || pv.bad !== parsed.invalid.length) { mism++; console.error('MISMATCH', d, JSON.stringify(text), pv, sv, parsed.invalid.length); }
  }
}
assert.equal(mism, 0, `${mism} of ${compared} previews differ from the server`);
ok(`ADM-2: ${compared} random pastes (account / link / text): preview valid / duplicate / invalid == server added / duplicates / invalid`);

// ---------- ADM-3: analytics labels ----------
{   // the label function lives inside analytics(); check it by its source and by evaluating the case blocks with the real FIELD_L / pname stand-in
  const m = /case 'item_view': [^\n]*\n\s*case 'item_copy': \{[\s\S]*?\n\s*\}\n/.exec(src);
  assert.ok(m, 'item_view / item_copy cases not found');
  const label = (name, t) => vm.runInContext(`(function (a) { const t = a.target; const pname = (id) => 'P(' + id + ')'; switch (a.name) { ${m[0]} } })(${JSON.stringify({ name, target: t })})`, sb);
  assert.equal(label('item_copy', 'password:rv-ai-acc'), 'Parol nusxaladi: P(rv-ai-acc)', 'field name is a label, the product a name');
  assert.equal(label('item_copy', 'login:a:b'), 'Login nusxaladi: P(a:b)', 'only the first colon splits');
  assert.equal(label('item_copy', 'note:'), 'Izoh nusxaladi', 'no dangling colon without a product');
  assert.equal(label('item_copy', 'claude-pro'), "Xarid ma'lumotini nusxaladi: P(claude-pro)", 'legacy event without a field');
  assert.equal(label('item_view', ''), "Xarid ma'lumotini ochdi", 'no dangling colon for an empty target');
  assert.equal(label('item_view', 'p1'), "Xarid ma'lumotini ochdi: P(p1)");
  ok('ADM-3: item_copy shows "<field> nusxaladi: <product>", item_view / item_copy never end with a colon');
}

// ---------- ADM-5: wording ----------
{
  const bad = [];
  for (const [what, re] of [['approve dialog', /'Fayl foydalanuvchiga darhol yuboriladi/], ['redeliver dialog', /Fayl qayta yuborilsinmi/], ['redeliver title', /title="Faylni qayta yuborish"/],
    ['funnel step', /label: 'Plagin sahifasini ochdi'/], ['kpi', /kpi\('Plagin ochdi'/], ['lightbox caption without section check', /\$\('#lbcap'\)\.textContent = `\$\{p\.name\} · \$\{KIND_S/]]) if (re.test(src)) bad.push(what);
  assert.deepEqual(bad, [], `plugin-era wording left: ${bad.join(', ')}`);
  const adminMjs = fs.readFileSync(path.join(root, 'src', 'admin.mjs'), 'utf8');
  assert.ok(!/Foydalanuvchida bu plagin allaqachon/.test(adminMjs) && !/sotib olgan faylni qayta/.test(adminMjs), 'server messages are generic');
  // lightbox caption: only plugins show the format label and the "v" prefix
  const sbx = { $: () => ({ hidden: false, textContent: '', pause() {}, play() { return Promise.resolve(); }, focus() {}, removeAttribute() {}, load() {} }), SECTIONS: { plugin: { one: 'Plagin' }, program: { one: 'Dastur' }, ai: { one: 'AI obuna' } }, KIND_S: { long: 'Long', adaptive: 'Moslashuvchan' } };
  const caps = {};
  sbx.$ = (sel) => (caps[sel] ??= { hidden: false, textContent: '', pause() {}, play() { return Promise.resolve(); }, focus() {}, removeAttribute() {}, load() {} });
  vm.createContext(sbx);
  vm.runInContext(`const secOf = (p) => (SECTIONS[p?.section] ? p.section : 'plugin'); const kindOf = () => 'adaptive'; const arText = () => ''; const mediaUrl = () => '/m'; ${fnSource('playVideo')}\nthis.pv = playVideo;`, sbx);
  sbx.pv({ name: 'Prog', section: 'program', version: '1.0.0' }); assert.equal(caps['#lbcap'].textContent, 'Prog · Dastur · v1.0.0');
  sbx.pv({ name: 'Bot', section: 'ai', version: '1.0.0' }); assert.equal(caps['#lbcap'].textContent, 'Bot · AI obuna');
  sbx.pv({ name: 'Plug', section: 'plugin', version: '2.0' }); assert.equal(caps['#lbcap'].textContent, 'Plug · Moslashuvchan · v2.0');
  ok('ADM-5: dialogs / funnel / messages use generic wording; the lightbox caption shows the plugin format only for plugins');
}

// ---------- ADM-7: undelivered paid orders ----------
{
  assert.equal(A.undeliv({ status: 'paid', delivered: false }).includes('Yuborilmadi'), true);
  for (const o of [{ status: 'paid', delivered: true }, { status: 'review', delivered: false }, { status: 'paid' }, { status: 'paid', delivered: null }, null]) assert.equal(A.undeliv(o), '', JSON.stringify(o));
  const u1 = 8100, u2 = 8101;
  await mk('ui-ord', 'text'); await db.addStock('ui-ord', [{ text: 'A1' }, { text: 'A2' }, { text: 'A3' }]);
  const make = async (uid, status, delivered) => { const id = await db.createOrder(uid, 'ui-ord', 'balance', 5000, 'UZS', 'pending'); if (status === 'paid') await db.markPaid(id, null); else await db.setStatus(id, status); if (delivered != null) await db.setDelivered(id, delivered); return id; };
  const a = await make(u1, 'paid', false), b = await make(u1, 'paid', true), c = await make(u2, 'paid', false), d = await make(u2, 'cancelled', null);
  const all = await db.adminOrders({ status: 'paid' });
  assert.deepEqual(all.rows.filter((r) => r.delivered === false).map((r) => r.id).sort(), [a, c].sort(), 'rows expose delivered');
  const un = await db.adminOrders({ undelivered: true });
  assert.deepEqual(un.rows.map((r) => r.id).sort(), [a, c].sort(), 'undelivered filter: only paid + not delivered');
  assert.equal(un.total, 2);
  const un2 = await db.adminOrders({ status: 'paid', undelivered: true, q: String(u2) });
  assert.deepEqual(un2.rows.map((r) => r.id), [c], 'combines with the search');
  assert.ok(!(await db.adminOrders({ undelivered: true })).rows.some((r) => r.id === b || r.id === d));
  const pay = await db.adminPayments({ type: 'order', limit: 50 });
  const byId = new Map(pay.rows.filter((r) => r.kind === 'order').map((r) => [r.id, r]));
  assert.equal(byId.get(a).delivered, false); assert.equal(byId.get(b).delivered, true);
  assert.ok((await db.adminPayments({ limit: 50 })).rows.every((r) => typeof r.delivered === 'boolean'), 'payment rows always carry delivered');
  ok('ADM-7: "Yuborilmadi" pill logic, adminOrders({undelivered}) filter and delivered on payment rows');
}

// ---------- ADM-8: orphaned stock stays reachable ----------
{
  const uniq = { delivery: 'text', stock_mode: 'unique', stock: { available: 3, reserved: 0, sold: 0 } };
  assert.equal(A.hasOrphan(uniq), false, 'unique products are not orphans');
  assert.equal(A.hasOrphan({ ...uniq, stock_mode: 'shared' }), true, 'shared product with 3 unsold rows');
  assert.equal(A.hasOrphan({ ...uniq, stock_mode: 'shared', stock: { available: 0, reserved: 0, sold: 0 } }), false);
  assert.equal(A.hasOrphan({ delivery: 'file', stock: { available: 5 } }), false, 'file products have no stock');
  assert.equal(A.hasOrphan({ ...uniq, stock_mode: 'shared', stock: null }), false);
  assert.ok(/prev\.stock\.available > 0 && !prev\.stock\.sold/.test(src) && /Zaxira ishlatilmay qoladi/.test(src), 'save asks before orphaning unsold stock');
  ok('ADM-8: shared products that still hold unique rows are detected (Zaxira button, warning, confirm before saving)');
}

// ---------- ADM-9: rejected upload restores the stored box ----------
{
  const boxes = { '#cur-package': { innerHTML: '<code>a.zip</code> · 1 MB' }, '#nm-package': { textContent: 'Yangi ZIP tanlash' }, '#pg-package': { classList: { add(c) { this.c = c; } } },
    '#cur-preview': { innerHTML: '<video></video>' }, '#nm-preview': { textContent: 'Yangi video tanlash' }, '#pg-preview': { classList: { add() {} } },
    '#cur-poster': { innerHTML: '<img>' }, '#nm-poster': { textContent: 'Yangi rasm tanlash' }, '#pg-poster': { classList: { add() {} } } };
  const env = { $: (s) => boxes[s] || null, ed: null };
  vm.createContext(env);
  vm.runInContext(`${fnSource('captureStored')}\n${fnSource('resetPicked')}\nthis.run = (e) => { ed = e; };`, env);
  const edObj = { files: { package: null, preview: null, poster: null }, keys: {}, posterPicked: false };
  env.run(edObj); vm.runInContext('captureStored()', env);
  // the user picks files; the editor repaints the boxes
  boxes['#cur-package'].innerHTML = '<code>fake.zip</code> yuklanishi kutilmoqda'; edObj.files.package = { name: 'fake.zip' }; edObj.keys.package = 'k1';
  vm.runInContext("resetPicked('package', 'Boshqa fayl tanlang')", env);
  assert.equal(boxes['#cur-package'].innerHTML, '<code>a.zip</code> · 1 MB', 'stored file shown again');
  assert.equal(boxes['#nm-package'].textContent, 'Boshqa fayl tanlang');
  assert.equal(edObj.files.package, null); assert.equal(edObj.keys.package, null); assert.equal(boxes['#pg-package'].classList.c, 'hidden');
  // a rejected video also drops the poster that was taken from it
  boxes['#cur-preview'].innerHTML = '<video src="blob:x"></video>'; boxes['#cur-poster'].innerHTML = '<img src="blob:y">'; boxes['#nm-poster'].textContent = 'Videodan avtomatik olindi';
  edObj.files.preview = {}; edObj.files.poster = {}; edObj.keys.poster = 'k2';
  vm.runInContext("resetPicked('preview', 'Boshqa fayl tanlang')", env);
  assert.equal(boxes['#cur-preview'].innerHTML, '<video></video>'); assert.equal(boxes['#cur-poster'].innerHTML, '<img>'); assert.equal(boxes['#nm-poster'].textContent, 'Yangi rasm tanlash');
  assert.equal(edObj.files.poster, null);
  // a poster picked by hand survives a rejected video
  edObj.posterPicked = true; edObj.files.poster = { name: 'mine.png' }; boxes['#cur-poster'].innerHTML = '<img src="blob:mine">'; edObj.files.preview = {};
  vm.runInContext("resetPicked('preview')", env);
  assert.deepEqual(edObj.files.poster, { name: 'mine.png' }); assert.equal(boxes['#cur-poster'].innerHTML, '<img src="blob:mine">');
  assert.equal((src.match(/resetPicked\(k, 'Boshqa fayl tanlang'\)/g) || []).length, 2, 'both editors (plugin and section) use it');
  assert.ok(!/\$\(`#nm-\$\{k\}`\)\.textContent = 'Boshqa fayl tanlang'; \$\(`#pg-\$\{k\}`\)/.test(src), 'no inline reset left that skips #cur-<kind>');
  ok('ADM-9: a rejected upload restores #cur-<kind> (stored file / hint) in both editors; a hand-picked poster is kept');
}

console.log(`\nALL ${n} ADMIN UI CHECKS PASSED`);
process.exit(0);
