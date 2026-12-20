// Product texts in the customer's language: keeps product_i18n in step with the products (every 2 minutes + right after an admin save)
// and serves localize(product, lang). A translation is used only while it was made from the CURRENT source texts (src_hash);
// otherwise the original texts are shown until the new translation is ready.
import { createTranslator, srcHash, guessLang, LANGS } from './translate.mjs';

export function createProductText({ env, db, core, fetchImpl }) {
  const tr = createTranslator({ env, ...(fetchImpl ? { fetchImpl } : {}) });
  let rows = new Map();   // productId -> { lang -> row }
  async function load() {
    const m = new Map();
    for (const r of await db.i18nAll()) { if (!m.has(r.product_id)) m.set(r.product_id, {}); m.get(r.product_id)[r.lang] = { ...r, features: Array.isArray(r.features) ? r.features : [] }; }
    rows = m;
  }
  // translation memory: identical source texts (shared feature lines, the same description on several products) are translated once
  const memo = {
    map: new Map(),
    key: (t, to, from) => `${from}|${to}|${t}`,
    get(t, to, from) { return this.map.get(this.key(t, to, from)) ?? null; },
    set(t, to, from, out) { if (out) this.map.set(this.key(t, to, from), out); },
    rebuild() {
      this.map.clear();
      for (const p of core.allProducts()) {
        const r = rows.get(p.id); if (!r) continue;
        const h = srcHash(p);
        for (const l of LANGS) {
          const x = r[l]; if (!x || x.src_hash !== h || !x.src_lang || x.src_lang === l) continue;
          this.set(p.tagline || '', l, x.src_lang, x.tagline); this.set(p.description || '', l, x.src_lang, x.description);
          if ((p.features || []).length && x.features.length) this.set(p.features.join('\n'), l, x.src_lang, x.features.join('\n'));
        }
      }
    },
  };
  const fresh = (p) => { const h = srcHash(p); const r = rows.get(p.id); return !!r && LANGS.every((l) => r[l]?.src_hash === h); };

  // the product with its texts in `lang` (falls back to the original texts)
  function localize(p, lang) {
    if (!p || !LANGS.includes(lang)) return p;
    const r = rows.get(p.id)?.[lang];
    if (!r || r.src_hash !== srcHash(p)) return p;
    return { ...p, tagline: r.tagline || p.tagline, description: r.description || p.description, features: r.features.length ? r.features : p.features };
  }

  // translate everything that is missing or stale; manual corrections of the same source are kept
  let running = null; const wanted = new Set(); let wantForce = false;
  async function translateOne(p, from0 = null, force = false) {
    const h = srcHash(p);
    const have = rows.get(p.id) || {};
    if (LANGS.every((l) => have[l]?.src_hash === h)) return false;
    const src = { tagline: p.tagline || '', description: p.description || '', features: p.features || [] };
    const { from, out } = await tr.translateProduct(src, { from: from0, memo, force });
    for (const l of LANGS) {
      if (have[l]?.manual && have[l].src_hash === h) continue;
      await db.i18nSave(p.id, l, out[l], h, from, false);
    }
    return true;
  }
  // what customers can see: listed products, every plugin (the bot lists off-sale plugins too) and products whose translation an admin
  // save asked for but could not finish yet (retried every round). Hidden subscriptions do not use up the free limits.
  const retry = new Set();
  const visible = () => {
    const seen = new Set(); const out = [];
    for (const p of [...[...retry].map((id) => core.product(id)), ...core.allProducts().filter((x) => x.listed || x.section === 'plugin')]) {
      if (p && !seen.has(p.id)) { seen.add(p.id); out.push(p); }
    }
    return out;
  };
  // ids: just these products (admin saves, force = also try providers pausing after an error); otherwise the background pass
  let lastErr = '';
  async function run(ids = null, { force = false } = {}) {
    if (running) { (ids || []).forEach((x) => wanted.add(x)); if (force) wantForce = true; return running; }
    running = (async () => {
      await load(); memo.rebuild();
      const list = (ids ? ids.map((id) => core.product(id)) : visible()).filter(Boolean);
      let done = 0;
      for (const [i, p] of list.entries()) {
        if (fresh(p)) { retry.delete(p.id); continue; }
        try { if (await translateOne(p, null, force)) { done++; retry.delete(p.id); await load(); } } catch (e) {   // provider down / limit reached: next round
          if (ids) list.slice(i).forEach((x) => retry.add(x.id));
          if (e.message !== lastErr && !e.paused) console.error('[translate]', p.id, e.message);
          lastErr = e.message; break;
        }
        lastErr = '';
        await new Promise((r) => setTimeout(r, 250));
      }
      if (done) console.log(`[translate] ${done} product(s) translated (${tr.status().provider})`);
    })().finally(() => { running = null; if (wanted.size) { const next = [...wanted]; const f = wantForce; wanted.clear(); wantForce = false; run(next, { force: f }).catch(() => {}); } });
    return running;
  }
  const touch = (id) => { setTimeout(() => run([id], { force: true }).catch(() => {}), 50); };

  // admin: the three versions of one product
  function forAdmin(id) {
    const p = core.product(id); if (!p) return null;
    const h = srcHash(p); const r = rows.get(id) || {};
    return {
      source: { tagline: p.tagline || '', description: p.description || '', features: p.features || [] },
      from: Object.values(r).find((x) => x.src_hash === h && x.src_lang)?.src_lang || null, status: tr.status(),
      langs: Object.fromEntries(LANGS.map((l) => [l, r[l] ? { tagline: r[l].tagline, description: r[l].description, features: r[l].features, manual: r[l].manual, fresh: r[l].src_hash === h } : null])),
    };
  }
  async function saveManual(id, lang, t) {
    const p = core.product(id); if (!p || !LANGS.includes(lang)) return false;
    const feats = (Array.isArray(t.features) ? t.features : String(t.features ?? '').split('\n')).map((x) => String(x).trim().slice(0, 80)).filter(Boolean).slice(0, 8);
    const h = srcHash(p);
    const srcLang = Object.values(rows.get(id) || {}).find((x) => x.src_hash === h && x.src_lang)?.src_lang || guessLang([p.tagline, p.description, ...(p.features || [])].filter(Boolean).join('\n'));
    await db.i18nSave(id, lang, { tagline: String(t.tagline ?? '').trim().slice(0, 160), description: String(t.description ?? '').trim().slice(0, 1200), features: feats }, h, srcLang, true);
    await load();
    return true;
  }
  // translate again from scratch (manual corrections dropped); from = the source language when the admin sets it
  async function redo(id, from = null) {
    while (running) await running.catch(() => {});   // a finishing pass may start the next one: wait until none runs
    let release; running = new Promise((r) => { release = r; });   // and hold the slot so no pass writes this product meanwhile
    try { return await redoNow(id, from); } finally { running = null; release(); if (wanted.size) { const next = [...wanted]; const f = wantForce; wanted.clear(); wantForce = false; run(next, { force: f }).catch(() => {}); } }
  }
  async function redoNow(id, from) {
    const p = core.product(id); if (!p) return null;
    const src = { tagline: p.tagline || '', description: p.description || '', features: p.features || [] };
    // no translation memory here (it would hand back the same texts); the old rows stay until the new ones are ready
    const r = await tr.translateProduct(src, { from: LANGS.includes(from) ? from : null, force: true });
    const h = srcHash(p);
    for (const l of LANGS) await db.i18nSave(id, l, r.out[l], h, r.from, false);
    await load();
    return forAdmin(id);
  }

  let timer = null;
  const start = () => { if (timer) return; setTimeout(() => run().catch(() => {}), 20000).unref?.(); timer = setInterval(() => run().catch(() => {}), 120000); timer.unref?.(); };
  return { load, localize, run, touch, start, forAdmin, saveManual, redo, status: tr.status };
}
