// Pure unit tests of the catalog-section helpers: vocabulary, stock text parser, item validation, sealed secrets.
// No database, no network. Usage: node scripts/test-sections.mjs
import assert from 'node:assert/strict';
import {
  SECTIONS, DELIVERIES, STOCK_MODES, SECTION_DELIVERIES, ITEM_FIELDS, ITEM_REQUIRED, ITEM_MAX, STOCK_MAX_ENTRIES,
  isSection, isDelivery, isStockDelivery, isRepeatableSection, parseStockText, cleanItemFields, isHttpUrl,
} from '../src/sections.mjs';
import { createSealer } from '../src/secrets.mjs';

let n = 0;
const ok = (m) => console.log(`ok ${++n} ${m}`);

// ---------- vocabulary ----------
assert.deepEqual(SECTIONS, ['plugin', 'program', 'ai']);
assert.deepEqual(DELIVERIES, ['file', 'account', 'link', 'text']);
assert.deepEqual(STOCK_MODES, ['unique', 'shared']);
assert.deepEqual(SECTION_DELIVERIES, { plugin: ['file'], program: ['file', 'link', 'text'], ai: ['account', 'link', 'text'] });
assert.ok(isSection('ai') && isSection('plugin') && isSection('program'));
for (const bad of ['', 'AI', 'plugins', null, undefined, 5, {}]) assert.equal(isSection(bad), false, `section ${String(bad)}`);
assert.ok(DELIVERIES.every(isDelivery) && !isDelivery('zip') && !isDelivery(''));
assert.equal(isStockDelivery('file'), false);
for (const d of ['account', 'link', 'text']) assert.equal(isStockDelivery(d), true);
assert.equal(isRepeatableSection('ai'), true);
assert.equal(isRepeatableSection('plugin'), false);
assert.equal(isRepeatableSection('program'), false);
assert.equal(isRepeatableSection(undefined), false);
// every stock delivery has fields, and every required field is a field
for (const d of ['account', 'link', 'text']) assert.ok(ITEM_REQUIRED[d].every((f) => ITEM_FIELDS[d].includes(f)) && ITEM_FIELDS[d].includes('note'));
assert.equal(ITEM_FIELDS.file, undefined);
assert.equal(ITEM_MAX, 2000); assert.equal(STOCK_MAX_ENTRIES, 500);
// no section allows a delivery that does not exist
for (const s of SECTIONS) assert.ok(SECTION_DELIVERIES[s].every(isDelivery));
ok('vocabulary: sections, deliveries, repeatable, allowed combinations');

// ---------- isHttpUrl ----------
for (const good of ['https://a.b', 'http://x', 'HTTPS://X.COM/Path?q=1&r=2#frag', 'https://user@host.test:8443/a%20b', 'https://t.me/+AbCdEf']) assert.equal(isHttpUrl(good), true, good);
for (const bad of ['https://', 'http://', 'ftp://x.y', '//x.y', 'x.y', ' https://x.y', 'https://x .y', 'javascript:alert(1)', 'data:text/html,x', 'https:/x.y', '', 5, null, undefined, {}]) assert.equal(isHttpUrl(bad), false, String(bad));
ok('isHttpUrl: only http(s) with a host and no whitespace');

// ---------- parseStockText: account ----------
let r = parseStockText('a@b.com:pa:ss word\r\nlog|p ass|note one|two\n\n  tab\tpw\tn  \nbad\n:x\nx:\n| \n', 'account');
assert.deepEqual(r.items, [
  { login: 'a@b.com', password: 'pa:ss word' },
  { login: 'log', password: 'p ass', note: 'note one|two' },
  { login: 'tab', password: 'pw', note: 'n' },
]);
assert.deepEqual(r.invalid.map((x) => x.line), [5, 6, 7, 8], 'invalid lines keep their 1-based number in the pasted text');
assert.ok(r.invalid.every((x) => typeof x.reason === 'string' && x.reason.length > 0));
assert.equal(r.truncated, false);
r = parseStockText('us:er|pa:ss', 'account'); assert.deepEqual(r.items, [{ login: 'us:er', password: 'pa:ss' }], 'a pipe beats a colon');
r = parseStockText('a\tb\tc|d', 'account'); assert.deepEqual(r.items, [{ login: 'a\tb\tc', password: 'd' }], 'a pipe beats a TAB');
r = parseStockText('a\tb:c', 'account'); assert.deepEqual(r.items, [{ login: 'a', password: 'b:c' }], 'a TAB beats a colon');
r = parseStockText('a:b:c', 'account'); assert.deepEqual(r.items, [{ login: 'a', password: 'b:c' }], 'the FIRST colon splits, the password keeps the rest');
r = parseStockText('\uFEFFa:b\rc:d\r\ne:f\ng:h', 'account'); assert.deepEqual(r.items.map((x) => x.login), ['a', 'c', 'e', 'g'], 'BOM, CR, CRLF and LF are all line breaks');
r = parseStockText('логин:пароль😀\n用户|密码', 'account'); assert.deepEqual(r.items.map((x) => x.password), ['пароль😀', '密码'], 'unicode survives');
r = parseStockText('  spaced login  |  spaced pw  ', 'account'); assert.deepEqual(r.items, [{ login: 'spaced login', password: 'spaced pw' }], 'fields are trimmed');
r = parseStockText('x\u0000y:z', 'account'); assert.deepEqual(r.items, [{ login: 'xy', password: 'z' }], 'NUL bytes are stripped');
r = parseStockText('a:b\na:b', 'account'); assert.equal(r.items.length, 2, 'the parser keeps duplicates (the database skips them)');
r = parseStockText(`a:${'x'.repeat(2000)}\nb:${'x'.repeat(2001)}\n${'l'.repeat(2001)}:p\nc|p|${'n'.repeat(2001)}`, 'account');
assert.equal(r.items.length, 1, 'exactly 2000 chars still fits'); assert.deepEqual(r.invalid.map((x) => x.line), [2, 3, 4]); assert.ok(r.invalid.every((x) => /2000/.test(x.reason)));
ok('parseStockText account: separators, precedence, CRLF/BOM, unicode, trim, caps, line numbers');

// ---------- caps on the number of entries ----------
const many = Array.from({ length: 501 }, (_, i) => `u${i}:p${i}`).join('\n');
r = parseStockText(many, 'account');
assert.equal(r.items.length, 500); assert.equal(r.truncated, true); assert.equal(r.invalid.at(-1).line, 501); assert.match(r.invalid.at(-1).reason, /500/);
r = parseStockText(many.split('\n').slice(0, 500).join('\n') + '\n\n\n', 'account'); assert.equal(r.items.length, 500); assert.equal(r.truncated, false, 'exactly 500 + blank lines is fine');
r = parseStockText(Array.from({ length: 500 }, (_, i) => `u${i}:p${i}`).join('\n') + '\nbad line', 'account');
assert.equal(r.truncated, true, 'invalid lines count towards the cap as well'); assert.equal(r.items.length, 500);
r = parseStockText(Array.from({ length: 600 }, (_, i) => `https://x.test/${i}`).join('\n'), 'link'); assert.equal(r.items.length, 500); assert.equal(r.truncated, true);
r = parseStockText(Array.from({ length: 600 }, (_, i) => `K${i}`).join('\n'), 'text'); assert.equal(r.items.length, 500); assert.equal(r.truncated, true);
r = parseStockText(Array.from({ length: 501 }, (_, i) => `K${i}`).join('\n---\n'), 'text'); assert.equal(r.items.length, 500); assert.equal(r.truncated, true, 'the cap also applies to --- separated blocks');
ok('parseStockText: 500 entries per call (account / link / text / blocks)');

// ---------- link ----------
r = parseStockText('https://x.y/z?a=1&b=2 | note here\nhttp://a.b\nftp://no\nhttps://sp ace.com\njavascript:alert(1)\n   \nhttps://ok.com|n|m', 'link');
assert.deepEqual(r.items, [{ link: 'https://x.y/z?a=1&b=2', note: 'note here' }, { link: 'http://a.b' }, { link: 'https://ok.com', note: 'n|m' }]);
assert.deepEqual(r.invalid.map((x) => x.line), [3, 4, 5]);
assert.match(r.invalid[1].reason, /bo'sh joy/, 'whitespace inside the URL has its own reason');
r = parseStockText('HTTPS://X.COM/a | n\nhttps://\nhttp://x', 'link'); assert.equal(r.items.length, 2); assert.deepEqual(r.invalid.map((x) => x.line), [2], 'scheme is case-insensitive; a bare scheme is invalid');
ok('parseStockText link: urls, optional note, invalid reasons');

// ---------- text ----------
r = parseStockText('KEY-1\nKEY-2\n\nKEY-3', 'text'); assert.deepEqual(r.items.map((x) => x.text), ['KEY-1', 'KEY-2', 'KEY-3'], 'no --- : every non-empty line is an entry');
r = parseStockText('line a\nline b\n---\n\n---\n\nblock2\r\n  with indent\n---\n', 'text');
assert.deepEqual(r.items.map((x) => x.text), ['line a\nline b', 'block2\n  with indent'], 'blocks keep inner line breaks + indentation; empty blocks vanish');
r = parseStockText('---\nA\n  ---  \nB\n---', 'text'); assert.deepEqual(r.items.map((x) => x.text), ['A', 'B'], 'a separator may be surrounded by spaces');
r = parseStockText('a\n---\n---\n---\nb', 'text'); assert.deepEqual(r.items.map((x) => x.text), ['a', 'b']);
r = parseStockText('a\n----\nb', 'text'); assert.deepEqual(r.items.map((x) => x.text), ['a', '----', 'b'], 'only exactly --- separates');
r = parseStockText('k1\n---\nk2 --- x', 'text'); assert.deepEqual(r.items.map((x) => x.text), ['k1', 'k2 --- x'], '--- inside a line is content');
r = parseStockText(`${'z'.repeat(2001)}\nok`, 'text'); assert.equal(r.items.length, 1); assert.equal(r.invalid[0].line, 1);
r = parseStockText(`first\n---\n${'z'.repeat(2001)}\nmore\n---\nthird`, 'text'); assert.deepEqual(r.items.map((x) => x.text), ['first', 'third']); assert.equal(r.invalid[0].line, 3, 'an oversized block is reported at the line it starts on');
r = parseStockText('x\u0000y', 'text'); assert.equal(r.items[0].text, 'xy');
r = parseStockText('multi\nline\nwith: colon | and pipe\n---\nsecond', 'text'); assert.equal(r.items[0].text, 'multi\nline\nwith: colon | and pipe', 'text is never split on : or |');
ok('parseStockText text: lines vs --- blocks, indentation, caps');

// ---------- degenerate input ----------
for (const d of ['account', 'link', 'text']) {
  for (const empty of ['', '   \n\r\n \t\n', null, undefined]) assert.deepEqual(parseStockText(empty, d), { items: [], invalid: [], truncated: false }, `${d} / ${JSON.stringify(empty)}`);
}
assert.equal(parseStockText(12345, 'text').items[0].text, '12345', 'non-strings are stringified');
for (const bad of ['file', 'nope', '', undefined]) { const x = parseStockText('x:y', bad); assert.deepEqual(x.items, []); assert.equal(x.invalid.length, 1); assert.equal(x.invalid[0].line, 0); }
ok('parseStockText: empty input, non-strings, wrong delivery');

// ---------- cleanItemFields ----------
assert.deepEqual(cleanItemFields('account', { login: ' a ', password: 'b', note: '  ', junk: 1 }).fields, { login: 'a', password: 'b' }, 'trim, empty note dropped, unknown keys dropped');
assert.equal(cleanItemFields('account', { login: 'a' }).field, 'password');
assert.equal(cleanItemFields('account', { password: 'p' }).field, 'login');
assert.equal(cleanItemFields('account', {}).field, 'login');
assert.equal(cleanItemFields('account', null).field, 'login');
assert.equal(cleanItemFields('link', { link: 'nope' }).field, 'link');
assert.equal(cleanItemFields('link', { link: '' }).field, 'link');
assert.deepEqual(cleanItemFields('link', { link: 'https://a.b', note: 'n' }).fields, { link: 'https://a.b', note: 'n' });
assert.deepEqual(cleanItemFields('text', { text: ' k ', note: '', junk: 1 }).fields, { text: 'k' });
assert.equal(cleanItemFields('text', { text: 'x'.repeat(2001) }).field, 'text');
assert.equal(cleanItemFields('text', { text: 'x'.repeat(2000) }).fields.text.length, 2000);
assert.equal(cleanItemFields('text', { text: 'ok', note: 'n'.repeat(2001) }).field, 'note');
assert.equal(cleanItemFields('text', { text: 'a\r\nb\rc' }).fields.text, 'a\nb\nc', 'line breaks are normalised');
assert.equal(cleanItemFields('text', { text: 'a\u0000b' }).fields.text, 'ab');
assert.equal(cleanItemFields('text', { text: 5 }).fields.text, '5');
assert.equal(cleanItemFields('file', { text: 'x' }).field, 'delivery'); assert.equal(cleanItemFields('nope', {}).field, 'delivery');
assert.ok(cleanItemFields('account', { login: 'a' }).error.length > 0, 'errors are Uzbek sentences');
ok('cleanItemFields: required fields, caps, trimming, unknown keys, bad delivery');

// ---------- sealed secrets ----------
{
  const s = createSealer('key-one-123456'); assert.equal(s.configured, true);
  const obj = { login: 'a@b', password: 'p:|\n"\'ü😀', note: 'n' };
  const sealed = s.seal(obj);
  assert.equal(sealed.enc, true); assert.match(sealed.data, /^v1:[\w-]+:[\w-]+:[\w-]+$/);
  assert.ok(!sealed.data.includes('a@b') && !sealed.data.includes('key-one'), 'neither the value nor the key appear in the sealed text');
  assert.deepEqual(s.open(sealed.data, true), obj, 'round trip');
  assert.notEqual(s.seal(obj).data, sealed.data, 'random IV: sealing twice gives different text');
  assert.equal(createSealer('other-key').open(sealed.data, true), null, 'wrong key');
  assert.equal(createSealer('').open(sealed.data, true), null, 'no key');
  assert.equal(createSealer('key-one-123456 ').open(sealed.data, true)?.login, 'a@b', 'surrounding spaces of the key are ignored');
  const parts = sealed.data.split(':');
  const flip = (i) => { const q = [...parts]; q[i] = (q[i][0] === 'A' ? 'B' : 'A') + q[i].slice(1); return q.join(':'); };
  for (const i of [1, 2, 3]) assert.equal(s.open(flip(i), true), null, `tampered part ${i}`);
  assert.equal(s.open(sealed.data.slice(0, -4), true), null, 'truncated ciphertext');
  assert.equal(s.open(sealed.data + 'AA', true), null, 'extended ciphertext');
  for (const bad of ['', 'v1', 'v1:a:b:c', 'v2:a:b:c', 'v1::::', 'a:b:c:d', null, undefined, 5, {}, []]) assert.equal(s.open(bad, true), null, `garbage ${JSON.stringify(bad)}`);
  // plain mode
  const plain = createSealer(''); assert.equal(plain.configured, false);
  for (const k of [undefined, null, '   ', 5]) assert.equal(createSealer(k).configured, false, `key ${String(k)} = not configured`);
  const ps = plain.seal(obj); assert.equal(ps.enc, false); assert.deepEqual(plain.open(ps.data, false), obj);
  assert.deepEqual(s.open(ps.data, false), obj, 'plain rows stay readable once a key is configured');
  assert.equal(plain.open(ps.data, true), null, 'enc=true without a key is unreadable, never "parsed anyway"');
  assert.equal(s.open(sealed.data, false), null, 'a sealed value flagged as plain is not parsed');
  assert.equal(s.open('not json', false), null); assert.equal(s.open('[1]', false), null); assert.equal(s.open('"x"', false), null); assert.equal(s.open('null', false), null);
  for (const bad of ['x', 5, null, undefined, [1], () => 1]) assert.throws(() => s.seal(bad), TypeError, `seal(${String(bad)})`);
  // big payloads: 5 fields x 2000 chars of multibyte text
  const big = { login: 'ü'.repeat(2000), password: '😀'.repeat(1000), note: 'n'.repeat(2000) };
  assert.deepEqual(s.open(s.seal(big).data, true), big);
  assert.deepEqual(s.open(s.seal({}).data, true), {}, 'empty object');
  // nothing in the module writes to the console
  const spy = []; const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a) => spy.push(a.join(' '));
  try { s.open('v1:x:y:z', true); createSealer('zzz').open(sealed.data, true); } finally { Object.assign(console, orig); }
  assert.equal(spy.length, 0, 'failed opens are silent (no key material or values in logs)');
  ok('sealer: AES-GCM round trip, random IV, wrong / no key, tamper, garbage, plain mode, big payloads, silent');
}

console.log(`\nALL ${n} SECTION UNIT CHECKS PASSED`);
process.exit(0);
