// Automatic product text translation (uz / en / ru). The admin writes a product's short line, description and features in ANY one
// language; this module detects it and translates into the other two. Results live in product_i18n and are only redone when the source
// text changes. The admin can correct a translation by hand; a corrected text is kept until the source text changes again.
//
// Providers, first that works:
//   Google Cloud Translation v2   env GOOGLE_TRANSLATE_KEY                 official, 500 000 chars / month free
//   Microsoft Azure Translator    env AZURE_TRANSLATOR_KEY (+ _REGION)      official, 2 000 000 chars / month free (F0)
//   Google public web endpoint    no key                                   often blocked from data-centre IPs (Render)
//   MyMemory                      no key; env MYMEMORY_EMAIL -> 10x limit   ~5 000 chars / day anonymous, ~50 000 with an email
// A provider that reports "daily / monthly limit reached" is not asked again until its limit resets (no wasted calls every 2 minutes).
import crypto from 'node:crypto';

export const LANGS = ['uz', 'en', 'ru'];
const FIELDS = ['tagline', 'description', 'features'];

// language guess without any network call: Cyrillic -> ru (uz if it has ў қ ғ ҳ); Latin -> Uzbek vs English by word / suffix scores
const EN_WORDS = /\b(the|and|of|to|for|with|you|your|is|are|in|on|it|this|that|from|by|all|access|account|month|year|plan|unlimited|get|use|free|fast|new)\b/gi;
const UZ_WORDS = /\b(va|uchun|bilan|qiling|hisob|mumkin|kerak|yoki|emas|oy|yil|tarif|akkaunt|orqali|bu|siz|sizning|barcha|hamma|yangi|tez|oson|cheksiz|ham|bor|yo'q|qo'llab|ishlaydi|dastur|obuna|muddat|kirish|foydalanish|imkoniyat\w*)\b/gi;
// distinctive Uzbek endings only (short ones like -ni / -ga / -da / -ish also end English and brand words: "Gemini", "Stylish")
const UZ_SUFFIX = /\b\w{2,}(lar|larni|larga|lari|larda|ning|dagi|lash|ladi|lamoq|moq|ingiz|imiz|siz|lik|adi|aydi|ydi|gan|dan)\b/gi;
export function guessLang(text) {
  const t = String(text || '');
  const cyr = (t.match(/[\u0400-\u04FF]/g) || []).length; const lat = (t.match(/[A-Za-z]/g) || []).length;
  if (cyr > lat) return /[ўқғҳЎҚҒҲ]/.test(t) ? 'uz' : 'ru';
  if (/\b\w*[og]['ʻ’`]\w/i.test(t)) return 'uz';   // o' g' (o'zbek, bog'lanish) - not English
  const en = (t.match(EN_WORDS) || []).length * 2;
  const uz = (t.match(UZ_WORDS) || []).length * 2 + (t.match(UZ_SUFFIX) || []).length + Math.min(2, (t.match(/q/gi) || []).length * 0.5) - (t.match(/\b\w*(tion|ing|ed|ly|ness|ment)\b/gi) || []).length;
  return uz >= 1 && uz > en ? 'uz' : 'en';
}

// split a text into pieces of at most `max` UTF-8 bytes, on line / sentence / word boundaries, keeping every separator
export function chunkBytes(text, max = 450) {
  const bytes = (s) => Buffer.byteLength(s, 'utf8');
  if (bytes(text) <= max) return [text];
  const units = text.match(/[^\n.!?]+[.!?]*\s*|\n+|[.!?]+\s*/g) || [text];
  const out = []; let cur = '';
  const push = (u) => {
    if (bytes(cur + u) <= max) { cur += u; return; }
    if (cur) { out.push(cur); cur = ''; }
    if (bytes(u) <= max) { cur = u; return; }
    for (const w of u.match(/\S+\s*|\s+/g) || [u]) {   // one long sentence: by words (a single giant word: by characters)
      if (bytes(cur + w) <= max) { cur += w; continue; }
      if (cur) { out.push(cur); cur = ''; }
      if (bytes(w) <= max) { cur = w; continue; }
      for (const ch of w) { if (bytes(cur + ch) > max) { out.push(cur); cur = ''; } cur += ch; }
    }
  };
  for (const u of units) push(u);
  if (cur) out.push(cur);
  return out;
}

// "NEXT AVAILABLE IN 23 HOURS 59 MINUTES 10 SECONDS" -> ms (MyMemory's daily limit message)
export function quotaWait(msg) {
  const m = /NEXT AVAILABLE IN\s+(?:(\d+)\s*HOURS?)?\s*(?:(\d+)\s*MINUTES?)?\s*(?:(\d+)\s*SECONDS?)?/i.exec(String(msg || ''));
  if (!m) return 0;
  return ((Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0)) * 1000;
}
const QUOTA_RE = /USED ALL AVAILABLE FREE|quota|limit exceeded|daily limit|monthly limit|429001|403001/i;
class QuotaError extends Error { constructor(msg, waitMs) { super(msg); this.quota = true; this.waitMs = waitMs; } }

export function createTranslator({ env, fetchImpl = (...a) => fetch(...a), now = () => Date.now() }) {
  const gkey = String(env.GOOGLE_TRANSLATE_KEY || '').trim();
  const akey = String(env.AZURE_TRANSLATOR_KEY || '').trim();
  const aregion = String(env.AZURE_TRANSLATOR_REGION || '').trim();
  const email = String(env.MYMEMORY_EMAIL || '').trim();
  // failsUntil: short pause after an error (retried when every provider is pausing); quotaUntil: hard stop until the limit resets
  const state = { provider: '', error: '', quota: false, quotaMsg: '', failsUntil: {}, quotaUntil: {}, chars: 0 };
  const cooling = (p) => (state.failsUntil[p] || 0) > now();
  const blocked = (p) => (state.quotaUntil[p] || 0) > now();
  const T = () => AbortSignal.timeout(15000);

  async function google(text, to, from) {
    const r = await fetchImpl(`https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(gkey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: text, target: to, format: 'text', ...(from ? { source: from } : {}) }), signal: T() });
    const j = await r.json().catch(() => null);
    const t = j?.data?.translations?.[0];
    if (r.status === 403 && QUOTA_RE.test(j?.error?.message || '')) throw new QuotaError(`google: ${j.error.message}`, 3600e3);
    if (!r.ok || !t) throw new Error(`google: ${j?.error?.message || r.status}`);
    return { text: t.translatedText, from: t.detectedSourceLanguage || from || null };
  }
  async function azure(text, to, from) {
    const r = await fetchImpl(`https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to=${to}${from ? `&from=${from}` : ''}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Ocp-Apim-Subscription-Key': akey, ...(aregion ? { 'Ocp-Apim-Subscription-Region': aregion } : {}) },
      body: JSON.stringify([{ Text: text }]), signal: T() });
    const j = await r.json().catch(() => null);
    if (r.status === 403 || r.status === 429) {
      const msg = j?.error?.message || String(r.status);
      if (QUOTA_RE.test(msg) || String(j?.error?.code || '').startsWith('403') || r.status === 429) throw new QuotaError(`azure: ${msg}`, r.status === 429 ? 60e3 : 3600e3);
    }
    const t = j?.[0]?.translations?.[0];
    if (!r.ok || !t) throw new Error(`azure: ${j?.error?.message || r.status}`);
    return { text: t.text, from: j[0].detectedLanguage?.language || from || null };
  }
  async function gtx(text, to, from) {
    const r = await fetchImpl(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${from || 'auto'}&tl=${to}&dt=t`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ q: text }).toString(), signal: T() });
    const j = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(j?.[0])) throw new Error(`google (kalitsiz): ${r.status === 429 ? 'bu server IP manzili bloklangan' : r.status}`);
    return { text: j[0].map((x) => x?.[0] || '').join(''), from: typeof j[2] === 'string' ? j[2] : from || null };
  }
  async function mymemory(text, to, from) {
    const src = from || guessLang(text);
    if (src === to) return { text, from: src };
    const out = [];
    for (const part of chunkBytes(text, 450)) {   // the free API takes up to 500 BYTES per request (Cyrillic = 2 bytes a letter)
      const core = part.trim();
      if (!core) { out.push(part); continue; }
      const lead = part.slice(0, part.indexOf(core)); const tail = part.slice(part.indexOf(core) + core.length);
      const r = await fetchImpl(`https://api.mymemory.translated.net/get?langpair=${src}|${to}&mt=1${email ? `&de=${encodeURIComponent(email)}` : ''}&q=${encodeURIComponent(core)}`, { signal: T() });
      const j = await r.json().catch(() => null);
      // limit check on the API's own fields only (a translated text may well say "limit" or "quota")
      const detail = String(j?.responseDetails || '');
      const warn = /^MYMEMORY WARNING/i.test(String(j?.responseData?.translatedText || '')) ? String(j.responseData.translatedText) : '';
      if (j?.quotaFinished === true || Number(j?.responseStatus) === 429 || warn || (Number(j?.responseStatus) !== 200 && QUOTA_RE.test(detail))) {
        const msg = [detail, warn].find((x) => quotaWait(x)) || warn || detail || 'limit';
        throw new QuotaError(`mymemory: ${msg}`, quotaWait(msg) || 6 * 3600e3);
      }
      if (!r.ok || !j?.responseData?.translatedText || Number(j.responseStatus) !== 200) throw new Error(`mymemory: ${detail || r.status}`);
      // MyMemory mixes in human "translation memory" matches, which for short texts can be junk; its machine translation (MT!) is reliable
      const mt = (j.matches || []).find((m) => m?.['created-by'] === 'MT!' && m.translation);
      out.push(lead + String(mt ? mt.translation : j.responseData.translatedText).trim() + tail);
    }
    return { text: out.join(''), from: src };
  }

  const chain = () => [...(gkey ? [['google', google]] : []), ...(akey ? [['azure', azure]] : []), ['gtx', gtx], ['mymemory', mymemory]];
  // one text -> target language: { text, from }
  // from = known source language (null: the provider detects it); hint = our guess, for providers that cannot detect (MyMemory)
  // force: an admin action (save / re-translate) - try providers that are only pausing after an error (never ones out of their limit)
  async function translate(text, to, from = null, hint = null, { force = false } = {}) {
    const all = chain().filter(([name]) => !blocked(name));
    if (!all.length) {
      const until = Math.min(...Object.values(state.quotaUntil).filter((x) => x > now()));
      state.quota = true; state.error = state.quotaMsg || state.error || 'translation limit reached';
      throw new QuotaError(state.error, until - now());
    }
    const ready = all.filter(([name]) => force || !cooling(name));
    if (!ready.length) {   // background: wait for the pauses, no wasted calls
      if (blocked('mymemory')) throw Object.assign(new QuotaError(state.quotaMsg || 'translation limit reached', state.quotaUntil.mymemory - now()), { paused: true });
      throw Object.assign(new Error(state.error || 'translation paused'), { paused: true });
    }
    let last; const errs = {};
    for (const [name, fn] of ready) {
      try {
        const r = await fn(text, to, name === 'mymemory' ? from || hint : from);
        state.provider = name; state.error = ''; state.quota = false; state.chars += text.length; delete state.failsUntil[name];
        return r;
      } catch (e) {
        last = e; errs[name] = e;
        if (e.quota) { state.quotaUntil[name] = now() + Math.max(60e3, e.waitMs || 3600e3); state.quotaMsg = e.message; }
        else state.failsUntil[name] = now() + (name === 'gtx' ? 30 * 60e3 : name === 'mymemory' ? 5 * 60e3 : 10 * 60e3);
      }
    }
    // what the admin should see: a problem with their own key first (fixable), then a used-up free limit when the keyless Google is
    // merely blocked (Render's IP), otherwise the last error
    const keyed = errs.google || errs.azure;
    const limited = !keyed && !errs.mymemory && blocked('mymemory') ? new QuotaError(state.quotaMsg || 'translation limit reached', state.quotaUntil.mymemory - now()) : null;
    last = keyed || limited || last;
    state.error = last?.message || 'translation failed';
    state.quota = !!last?.quota;
    throw last || new Error('translation failed');
  }

  // all three languages of one product's texts. src = { tagline, description, features[] }; memo (optional) = { get(text, to), set(text, to, out) }
  // reuses translations of identical texts (from other products) so the free limits go further.
  async function translateProduct(src, { from: hint = null, memo = null, force = false } = {}) {
    const blob = [src.tagline, src.description, ...(src.features || [])].filter(Boolean).join('\n');
    if (!blob.trim()) return { from: null, out: Object.fromEntries(LANGS.map((l) => [l, { tagline: '', description: '', features: [] }])) };
    let from = LANGS.includes(hint) ? hint : guessLang(blob);
    let confirmed = LANGS.includes(hint), switched = false;
    const one = async (t, lang) => {
      if (!t) return '';
      const hit = memo?.get(t, lang, from); if (hit != null) return hit;
      // the first real call lets Google / Azure detect the language; later calls use what was found
      const r = await translate(t, lang, confirmed ? from : null, from, { force });
      const det = String(r.from || '').toLowerCase().split('-')[0];
      // a provider's detection overrides our guess only on a real sentence (short brand lists like "GPT-4o" fool every detector)
      if (!confirmed && det && det !== from && LANGS.includes(det) && !switched && t.replace(/\s+/g, ' ').trim().length >= 40) {   // our guess was wrong ("English" text was Uzbek): start over, once
        switched = true; confirmed = true; throw Object.assign(new Error('relang'), { relang: det });
      }
      confirmed = true;
      const out = String(r.text || '').trim();
      memo?.set(t, lang, from, out);
      return out;
    };
    const build = async () => {
      const out = {};
      for (const lang of LANGS) {
        if (lang === from) { out[lang] = { tagline: src.tagline || '', description: src.description || '', features: [...(src.features || [])] }; continue; }
        // longest text first: it is the one the provider detects the language from
        const description = await one(src.description, lang); const tagline = await one(src.tagline, lang);
        const feats = src.features?.length ? (await one(src.features.join('\n'), lang)).split('\n').map((x) => x.trim()).filter(Boolean).slice(0, src.features.length) : [];
        out[lang] = { tagline, description, features: feats };
      }
      return out;
    };
    let out;
    try { out = await build(); } catch (e) { if (!e.relang) throw e; from = e.relang; out = await build(); }
    return { from, out };
  }
  return {
    translate, translateProduct,
    status: () => ({
      provider: state.provider, error: state.error, quota: state.quota, chars: state.chars,
      quotaUntil: Object.fromEntries(Object.entries(state.quotaUntil).filter(([, v]) => v > now())),
      providers: chain().map(([n]) => n), keySet: !!(gkey || akey), email: !!email,
    }),
  };
}

// fingerprint of the source texts: translations are redone only when this changes
export const srcHash = (p) => crypto.createHash('sha1').update(JSON.stringify(FIELDS.map((f) => (f === 'features' ? (p.features || []) : (p[f] || ''))))).digest('hex').slice(0, 16);
