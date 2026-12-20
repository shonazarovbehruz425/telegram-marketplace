// Automatic product text translation (uz / en / ru). The admin writes a product's short line, description and features in ANY one
// language; this module detects it and translates into the other two. Results live in product_i18n and are only redone when the source
// text changes. The admin can correct a translation by hand; a corrected text is kept until the source text changes again.
//
// Providers, first that works: Google Cloud Translation v2 (env GOOGLE_TRANSLATE_KEY - official, best quality),
// Google's public web endpoint (no key, may be rate-limited), MyMemory (no key, limited per day).
import crypto from 'node:crypto';

export const LANGS = ['uz', 'en', 'ru'];
const FIELDS = ['tagline', 'description', 'features'];

// a rough language guess for providers that cannot detect: Cyrillic -> ru, Uzbek Latin marks -> uz, otherwise en
export function guessLang(text) {
  const t = String(text || '');
  const cyr = (t.match(/[\u0400-\u04FF]/g) || []).length; const lat = (t.match(/[A-Za-z]/g) || []).length;
  if (cyr > lat) return /[ўқғҳЎҚҒҲ]/.test(t) ? 'uz' : 'ru';
  if (/[og]['ʻ’`]/i.test(t) || /\b(va|uchun|bilan|qiling|hisob|mumkin|kerak|yoki|emas|oy|yil|tarif|akkaunt|orqali)\b/i.test(t)) return 'uz';
  return 'en';
}

export function createTranslator({ env, fetchImpl = (...a) => fetch(...a) }) {
  const key = String(env.GOOGLE_TRANSLATE_KEY || '').trim();
  const state = { provider: '', error: '', failsUntil: {} };
  const cooling = (p) => (state.failsUntil[p] || 0) > Date.now();
  const cool = (p, ms) => { state.failsUntil[p] = Date.now() + ms; };

  async function google(text, to) {
    const r = await fetchImpl(`https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(key)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: text, target: to, format: 'text' }), signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => null);
    const t = j?.data?.translations?.[0];
    if (!r.ok || !t) throw new Error(j?.error?.message || `google ${r.status}`);
    return { text: t.translatedText, from: t.detectedSourceLanguage || null };
  }
  async function gtx(text, to) {
    const r = await fetchImpl(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${to}&dt=t`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ q: text }).toString(), signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(j?.[0])) throw new Error(`gtx ${r.status}`);
    return { text: j[0].map((x) => x?.[0] || '').join(''), from: typeof j[2] === 'string' ? j[2] : null };
  }
  async function mymemory(text, to, from) {
    const src = from || guessLang(text);
    if (src === to) return { text, from: src };
    const out = [];
    for (let i = 0; i < text.length; i += 450) {   // the free API takes ~500 bytes per request
      const part = text.slice(i, i + 450);
      const r = await fetchImpl(`https://api.mymemory.translated.net/get?langpair=${src}|${to}&q=${encodeURIComponent(part)}`, { signal: AbortSignal.timeout(15000) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.responseData?.translatedText || Number(j.responseStatus) !== 200) throw new Error(`mymemory ${j?.responseDetails || r.status}`);
      out.push(j.responseData.translatedText);
    }
    return { text: out.join(''), from: src };
  }
  // one text -> target language: { text, from }
  async function translate(text, to, from = null) {
    const chain = [...(key ? [['google', google]] : []), ['gtx', gtx], ['mymemory', (t, l) => mymemory(t, l, from)]];
    let last;
    const allCooling = chain.every(([name]) => cooling(name));   // all failed recently: try again anyway (a run is one product at a time and stops at the first failure)
    for (const [name, fn] of chain) {
      if (cooling(name) && !allCooling) continue;
      try { const r = await fn(text, to); state.provider = name; state.error = ''; return r; }
      catch (e) { last = e; cool(name, name === 'mymemory' ? 30 * 60e3 : 10 * 60e3); }
    }
    state.error = last?.message || 'translation failed';
    throw last || new Error('translation failed');
  }

  // all three languages of one product's texts. src = { tagline, description, features[] } -> { lang: { tagline, description, features }, ... , from }
  async function translateProduct(src) {
    const blob = [src.tagline, src.description, ...(src.features || [])].filter(Boolean).join('\n');
    if (!blob.trim()) return { from: null, out: Object.fromEntries(LANGS.map((l) => [l, { tagline: '', description: '', features: [] }])) };
    // detect once (the first translation reports the source language)
    const probe = await translate(blob.slice(0, 400), 'en');
    let from = String(probe.from || guessLang(blob)).toLowerCase().split('-')[0];
    if (!LANGS.includes(from)) from = guessLang(blob);
    const out = {};
    for (const lang of LANGS) {
      if (lang === from) { out[lang] = { tagline: src.tagline || '', description: src.description || '', features: [...(src.features || [])] }; continue; }
      const tr = async (t) => (t ? (await translate(t, lang, from)).text.trim() : '');
      const feats = src.features?.length ? (await tr(src.features.join('\n'))).split('\n').map((x) => x.trim()).filter(Boolean).slice(0, src.features.length) : [];
      out[lang] = { tagline: await tr(src.tagline), description: await tr(src.description), features: feats };
    }
    return { from, out };
  }
  return { translate, translateProduct, status: () => ({ ...state, keySet: !!key }) };
}

// fingerprint of the source texts: translations are redone only when this changes
export const srcHash = (p) => crypto.createHash('sha1').update(JSON.stringify(FIELDS.map((f) => (f === 'features' ? (p.features || []) : (p[f] || ''))))).digest('hex').slice(0, 16);
