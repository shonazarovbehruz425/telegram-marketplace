// Product texts in the customer's language: keeps product_i18n in step with the products (every 2 minutes + right after an admin save)
// and serves localize(product, lang). A translation is used only while it was made from the CURRENT source texts (src_hash);
// otherwise the original texts are shown until the new translation is ready.
import { createTranslator, srcHash, LANGS } from './translate.mjs';

export function createProductText({ env, db, core, fetchImpl }) {
  const tr = createTranslator({ env, ...(fetchImpl ? { fetchImpl } : {}) });
  let rows = new Map();   // productId -> { lang -> row }
  async function load() {
    const m = new Map();
    for (const r of await db.i18nAll()) { if (!m.has(r.product_id)) m.set(r.product_id, {}); m.get(r.product_id)[r.lang] = { ...r, features: Array.isArray(r.features) ? r.features : [] }; }
    rows = m;
  }
  const fresh = (p) => { const h = srcHash(p); const r = rows.get(p.id); return !!r && LANGS.every((l) => r[l]?.src_hash === h); };

  // the product with its texts in `lang` (falls back to the original texts)
  function localize(p, lang) {
    if (!p || !LANGS.includes(lang)) return p;
    const r = rows.get(p.id)?.[lang];
    if (!r || r.src_hash !== srcHash(p)) return p;
    return { ...p, tagline: r.tagline || p.tagline, description: r.description || p.description, features: r.features.length ? r.features : p.features };
  }

  // translate everything that is missing or stale; manual corrections of the same source are kept
  let running = null; const wanted = new Set();
  async function translateOne(p) {
    const h = srcHash(p);
    const have = rows.get(p.id) || {};
    if (LANGS.every((l) => have[l]?.src_hash === h)) return false;
    const src = { tagline: p.tagline || '', description: p.description || '', features: p.features || [] };
    const { from, out } = await tr.translateProduct(src);
    for (const l of LANGS) {
      if (have[l]?.manual && have[l].src_hash === h) continue;
      await db.i18nSave(p.id, l, out[l], h, from, false);
    }
    return true;
  }
  async function run(ids = null) {
    if (running) { (ids || []).forEach((x) => wanted.add(x)); return running; }
    running = (async () => {
      await load();
      const list = (ids ? ids.map((id) => core.product(id)) : core.allProducts()).filter(Boolean);
      let done = 0;
      for (const p of list) {
        if (fresh(p)) continue;
        try { if (await translateOne(p)) { done++; await load(); } } catch (e) { console.error('[translate]', p.id, e.message); break; }   // provider down: try again next round
        await new Promise((r) => setTimeout(r, 250));
      }
      if (done) console.log(`[translate] ${done} product(s) translated (${tr.status().provider})`);
    })().finally(() => { running = null; if (wanted.size) { const next = [...wanted]; wanted.clear(); run(next).catch(() => {}); } });
    return running;
  }
  const touch = (id) => { setTimeout(() => run([id]).catch(() => {}), 50); };

  // admin: the three versions of one product
  function forAdmin(id) {
    const p = core.product(id); if (!p) return null;
    const h = srcHash(p); const r = rows.get(id) || {};
    return {
      source: { tagline: p.tagline || '', description: p.description || '', features: p.features || [] },
      from: Object.values(r)[0]?.src_lang || null, status: tr.status(),
      langs: Object.fromEntries(LANGS.map((l) => [l, r[l] ? { tagline: r[l].tagline, description: r[l].description, features: r[l].features, manual: r[l].manual, fresh: r[l].src_hash === h } : null])),
    };
  }
  async function saveManual(id, lang, t) {
    const p = core.product(id); if (!p || !LANGS.includes(lang)) return false;
    const feats = (Array.isArray(t.features) ? t.features : String(t.features ?? '').split('\n')).map((x) => String(x).trim().slice(0, 80)).filter(Boolean).slice(0, 8);
    await db.i18nSave(id, lang, { tagline: String(t.tagline ?? '').trim().slice(0, 160), description: String(t.description ?? '').trim().slice(0, 1200), features: feats }, srcHash(p), rows.get(id)?.[lang]?.src_lang || null, true);
    await load();
    return true;
  }
  async function redo(id) { await db.i18nDelete(id); await load(); await run([id]); return forAdmin(id); }

  let timer = null;
  const start = () => { if (timer) return; setTimeout(() => run().catch(() => {}), 20000).unref?.(); timer = setInterval(() => run().catch(() => {}), 120000); timer.unref?.(); };
  return { load, localize, run, touch, start, forAdmin, saveManual, redo, status: tr.status };
}
