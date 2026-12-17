/* BotFX - robot section transition for the Mini App (classic script, defines window.BotFX).

   BotFX.run({ dir: 1|-1, toLabel, color, texts: { loading, done },
               load: async (progress) => {...},   // progress(done,total); render + preload the target section, report real progress
               swap: () => {...},                                           // called while the area is fully covered
               onReveal?: () => {} })                                       // optional: the curtain starts to leave
     -> Promise<void>                                                       // resolves after the reveal has finished
   BotFX.preload(urls, progressCb, timeoutMs) -> Promise<{ total, ok, failed, timedOut }>   // never rejects
   BotFX.prefetch(urls)       // idle-time warm-up of images (decoded copies are kept in a small cache)
   BotFX.reduced() / BotFX.lite() / BotFX.running / BotFX.abort() / BotFX.config({...}) / BotFX.last

   Rules: min total ~900 ms (lite ~580, reduced ~330); swap() only after load() settled (max wait 4 s, then it proceeds);
   hard stop after 6 s; only the latest queued request survives; DOM + will-change are removed at the end.
   Only transform / opacity are animated (Web Animations API). */
(function (global) {
  'use strict';
  if (global.BotFX && global.BotFX.__v) return;
  const doc = global.document, rootEl = doc.documentElement;

  const cfg = { header: '.hdr', canvas: '.canvas', dock: '.dock', z: 29, tint: '#92F2FE' };
  const LOAD_MAX = 4000, HARD = 6000, PW_EXTRA = 28, EWX = 30;
  const TIM = {
    full: { inD: 280, bar: 400, hold: 150, outD: 350 },     // 400 + 150 + 350 = 900 ms minimum
    lite: { inD: 200, bar: 260, hold: 80, outD: 240 },      // ~580 ms minimum
    reduced: { inD: 120, bar: 0, hold: 90, outD: 160 }      // ~330 ms minimum, no motion
  };
  const EASE = {
    out: 'cubic-bezier(.16,1,.3,1)', io: 'cubic-bezier(.65,0,.35,1)', in: 'cubic-bezier(.55,0,.85,.45)',
    soft: 'ease-in-out', wipe: 'cubic-bezier(.5,0,.25,1)'
  };
  const canAnimate = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
  const mq = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduced = () => !!(mq && mq.matches);
  const isLite = () => rootEl.classList.contains('lite');

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const now = () => global.performance.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  const sleepUntil = (t) => sleep(t - now());
  const frames = (n) => new Promise((resolve) => {
    let left = n || 1, dead = false;
    const tick = () => { if (dead) return; if (--left <= 0) { dead = true; resolve(); } else global.requestAnimationFrame(tick); };
    global.requestAnimationFrame(tick);
    setTimeout(() => { if (!dead) { dead = true; resolve(); } }, 120 * (n || 1));   // a hidden page does not fire rAF
  });
  const fin = (a) => (a ? a.finished.then(() => {}, () => {}) : Promise.resolve());
  const T = (x, y) => `translate3d(${x}px,${y || 0}px,0)`;

  // ---------------------------------------------------------------- markup
  const ROBOT = '<svg class="bfx-svg" viewBox="0 0 200 244" aria-hidden="true" focusable="false">' +
    '<defs><linearGradient id="bfxY" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFEB86"/><stop offset=".55" stop-color="#FFD646"/><stop offset="1" stop-color="#FFC21F"/></linearGradient>' +
    '<clipPath id="bfxBar"><rect x="74" y="142" width="52" height="16" rx="6"/></clipPath></defs>' +
    '<g transform="translate(0 10)">' +
    '<g transform="translate(100 217)"><ellipse class="bfx-gsh" rx="50" ry="6" fill="#0D0D0D" opacity=".22"/></g>' +
    '<g fill="#0D0D0D"><rect x="59" y="117" width="92" height="80" rx="24"/><rect x="39" y="39" width="132" height="82" rx="30"/></g>' +
    '<g transform="translate(76 201)"><g class="bfx-wh"><circle r="13" fill="#0D0D0D"/><circle r="9" fill="#FFF8EF"/><path d="M-9 0H9M-4.5-7.8 4.5 7.8M4.5-7.8-4.5 7.8" stroke="#0D0D0D" stroke-width="2.5" stroke-linecap="round" fill="none"/><circle r="3.2" fill="#0D0D0D"/></g></g>' +
    '<g transform="translate(124 201)"><g class="bfx-wh"><circle r="13" fill="#0D0D0D"/><circle r="9" fill="#FFF8EF"/><path d="M-9 0H9M-4.5-7.8 4.5 7.8M4.5-7.8-4.5 7.8" stroke="#0D0D0D" stroke-width="2.5" stroke-linecap="round" fill="none"/><circle r="3.2" fill="#0D0D0D"/></g></g>' +
    '<g fill="#F2A60F" stroke="#0D0D0D" stroke-width="4"><rect x="24" y="62" width="16" height="30" rx="7"/><rect x="160" y="62" width="16" height="30" rx="7"/></g>' +
    '<g transform="translate(100 36)"><g class="bfx-ant"><path d="M0 4V-20" stroke="#0D0D0D" stroke-width="4.5" stroke-linecap="round" fill="none"/>' +
    '<g transform="translate(0 -28)"><circle class="bfx-glow" r="15" fill="#FFE17C" opacity="0"/><rect x="-10" y="-10" width="20" height="20" rx="6" fill="#0D0D0D"/>' +
    '<path d="M13 2 4 14h7l-1 8 9-12h-7z" transform="translate(-7.4 -7.4) scale(.62)" fill="#FFE17C"/></g></g></g>' +
    '<rect x="54" y="112" width="92" height="80" rx="24" fill="url(#bfxY)" stroke="#0D0D0D" stroke-width="4"/>' +
    '<path d="M66 134Q66 124 80 122" stroke="#fff" stroke-opacity=".6" stroke-width="5" stroke-linecap="round" fill="none"/>' +
    '<rect x="68" y="136" width="64" height="28" rx="9" fill="#0D0D0D"/><rect x="74" y="142" width="52" height="16" rx="6" fill="#FFF8EF"/>' +
    '<g clip-path="url(#bfxBar)"><g class="bfx-fillg"><rect x="74" y="142" width="52" height="16" rx="6" fill="#34D399"/><rect x="74" y="142" width="52" height="6" fill="#fff" opacity=".38"/>' +
    '<rect class="bfx-sheen" x="74" y="142" width="12" height="16" fill="#fff" opacity=".45"/></g></g>' +
    '<g stroke="#0D0D0D" stroke-width="2.2"><circle cx="86" cy="178" r="3.6" fill="#34D399"/><circle cx="100" cy="178" r="3.6" fill="#FFF8EF"/><circle cx="114" cy="178" r="3.6" fill="#FF6B70"/></g>' +
    '<rect x="34" y="34" width="132" height="82" rx="30" fill="url(#bfxY)" stroke="#0D0D0D" stroke-width="4"/>' +
    '<path d="M52 50Q56 42 74 41H112" stroke="#fff" stroke-opacity=".6" stroke-width="5" stroke-linecap="round" fill="none"/>' +
    '<rect x="46" y="46" width="108" height="58" rx="22" fill="#FFF8EF" stroke="#0D0D0D" stroke-width="3"/>' +
    '<g transform="translate(0 74)"><g class="bfx-blink"><g class="bfx-look">' +
    '<ellipse cx="76" rx="9" ry="11.5" fill="#0D0D0D"/><circle cx="73" cy="-4" r="3.4" fill="#fff"/><circle cx="79" cy="4" r="1.6" fill="#fff" opacity=".8"/>' +
    '<ellipse cx="124" rx="9" ry="11.5" fill="#0D0D0D"/><circle cx="121" cy="-4" r="3.4" fill="#fff"/><circle cx="127" cy="4" r="1.6" fill="#fff" opacity=".8"/>' +
    '</g></g>' +
    '<g class="bfx-heyes" opacity="0" fill="none" stroke="#0D0D0D" stroke-width="4.5" stroke-linecap="round"><path d="M67 3Q76-9 85 3"/><path d="M115 3Q124-9 133 3"/></g></g>' +
    '<g fill="#FF6B70" opacity=".5"><circle cx="61" cy="90" r="6.5"/><circle cx="139" cy="90" r="6.5"/></g>' +
    '<g transform="translate(100 91)"><g class="bfx-mL"><ellipse rx="6.5" ry="5" fill="#0D0D0D"/><ellipse cx="-1.8" cy="-1.6" rx="2" ry="1.2" fill="#fff" opacity=".5"/></g>' +
    '<g class="bfx-mH" opacity="0"><path d="M-15 -5Q0 18 15 -5Z" fill="#0D0D0D" stroke="#0D0D0D" stroke-width="3" stroke-linejoin="round"/><ellipse cy="3.4" rx="6.5" ry="3" fill="#FF6B70"/></g></g>' +
    '<g transform="translate(54 130)"><g class="bfx-armL"><path d="M0 0V22" stroke="#0D0D0D" stroke-width="14" stroke-linecap="round"/><path d="M0 0V22" stroke="#FFD646" stroke-width="7" stroke-linecap="round"/><circle cy="27" r="8.5" fill="#FFF8EF" stroke="#0D0D0D" stroke-width="3.5"/></g></g>' +
    '<g transform="translate(146 130)"><g class="bfx-armR"><path d="M0 0V22" stroke="#0D0D0D" stroke-width="14" stroke-linecap="round"/><path d="M0 0V22" stroke="#FFD646" stroke-width="7" stroke-linecap="round"/><circle cy="27" r="8.5" fill="#FFF8EF" stroke="#0D0D0D" stroke-width="3.5"/></g></g>' +
    '</g></svg>';
  const TEMPLATE = '<div class="bfx-panel"></div><div class="bfx-streaks"></div><div class="bfx-stage">' +
    '<div class="bfx-tagw"><span class="bfx-tag"></span></div>' +
    '<div class="bfx-slot"><div class="bfx-puffs"></div><div class="bfx-sparks"></div><div class="bfx-xw"><div class="bfx-sq"><div class="bfx-bob">' + ROBOT + '</div></div></div></div>' +
    '<div class="bfx-capw"><span class="bfx-cap"><span class="bfx-led"></span><svg class="bfx-ok" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg><span class="bfx-capt"></span></span></div></div>';
  const BOLT = '<svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z" fill="#FFE17C" stroke="#0D0D0D" stroke-width="2.2" stroke-linejoin="round"/></svg>';
  const STAR = '<svg viewBox="0 0 24 24"><path d="M12 1l2.6 8.4L23 12l-8.4 2.6L12 23l-2.6-8.4L1 12l8.4-2.6z" fill="#fff" stroke="#0D0D0D" stroke-width="2" stroke-linejoin="round"/></svg>';

  function edgeSvg(h, side) {
    const step = 28, n = Math.ceil(h / step) + 1, H = n * step;
    let d = 'M24 0';
    for (let i = 1; i <= n; i++) d += 'A14 14 0 0 0 24 ' + i * step;
    return '<svg class="bfx-edge bfx-edge-' + side + '" width="30" height="' + H + '" viewBox="0 0 30 ' + H + '" aria-hidden="true">' +
      '<path class="es" d="' + d + 'L30 ' + H + 'L30 0Z" transform="translate(-5 0)"/><path class="ef" d="' + d + 'L30 ' + H + 'L30 0Z"/><path class="eo" d="' + d + '"/></svg>';
  }

  // ---------------------------------------------------------------- geometry
  function measure() {
    const vw = rootEl.clientWidth || global.innerWidth, vh = global.innerHeight;
    const q = (s) => { try { return s ? doc.querySelector(s) : null; } catch (e) { return null; } };
    const cv = q(cfg.canvas), hd = q(cfg.header), dk = q(cfg.dock);
    let l = 0, w = vw, t = 0, pb = 0;
    if (cv) { const r = cv.getBoundingClientRect(); if (r.width > 40) { l = Math.max(0, r.left); w = Math.min(r.width, vw - l); } }
    if (hd) { const r = hd.getBoundingClientRect(); if (r.height > 0) t = clamp(r.bottom, 0, vh * 0.5); }
    if (dk) { const r = dk.getBoundingClientRect(); if (r.height > 0 && r.top < vh && r.top > t) pb = vh - r.top + 6; }
    const H = Math.max(120, vh - t);
    const s = clamp(Math.min((H - pb) / 340, w / 300), 0.5, 1);
    return { l, t, w, H, pb, s };
  }
  const safeColor = (c) => {
    if (typeof c !== 'string' || !c) return cfg.tint;
    try { if (global.CSS && global.CSS.supports && global.CSS.supports('color', c)) return c; } catch (e) { /* fall through */ }
    return /^#[0-9a-f]{3,8}$/i.test(c) ? c : cfg.tint;
  };

  // ---------------------------------------------------------------- animation plumbing
  function anim(ctx, el, kf, opt) {
    if (ctx.dead || !el || !canAnimate) return null;
    const o = Object.assign({ fill: 'both', easing: 'linear' }, opt);
    o.duration = (o.duration || 0) * ctx.ts;
    if (o.delay) o.delay *= ctx.ts;
    try { const a = el.animate(kf, o); ctx.anims.push(a); return a; } catch (e) { return null; }
  }
  const kfx = (pts) => pts.map((p) => ({ offset: p[0], transform: T(p[1]), easing: p[2] || 'linear' }));
  const kfr = (ctx, pts) => pts.map((p) => ({ offset: p[0], transform: 'rotate(' + (p[1] / ctx.rpx * 57.2958).toFixed(1) + 'deg)', easing: p[2] || 'linear' }));
  const rot = (deg) => 'rotate(' + deg + 'deg)';

  function setBar(ctx, p) { if (ctx.p.fillg) ctx.p.fillg.style.transform = 'translate(' + ((clamp(p, 0, 1) - 1) * 52).toFixed(2) + 'px,0)'; }

  function startBar(ctx) {
    const capDur = Math.max(1, ctx.ms(ctx.P.bar - 130));
    ctx.barT0 = now() + ctx.ms(60);
    let last = now();
    const step = (t) => {
      if (ctx.dead || ctx.barStop) return;
      const dt = Math.min(64, t - last); last = t;
      const cap = clamp((t - ctx.barT0) / capDur, 0, 1);                     // an instant load still fills the bar visibly
      let goal = ctx.go ? 1 : Math.min(ctx.target, 0.94);
      goal = Math.min(goal, 0.06 + 0.94 * cap);
      const tau = (ctx.go ? 45 : 110) * ctx.ts;
      ctx.shown += (goal - ctx.shown) * (1 - Math.exp(-dt / tau));
      setBar(ctx, ctx.shown);
      ctx.raf = global.requestAnimationFrame(step);
    };
    setBar(ctx, ctx.shown);
    ctx.raf = global.requestAnimationFrame(step);
  }

  function startLoad(ctx) {
    if (ctx.loadP) return ctx.loadP;
    ctx.loadStart = now();
    const markGo = () => { if (!ctx.go) { ctx.go = true; ctx.goAt = now(); } };
    ctx.loadP = (async () => {
      try { await ctx.req.load(ctx.progress); }
      catch (e) { ctx.loadFailed = true; try { console.warn('[BotFX] load failed', e && e.message); } catch (e2) { /* ignore */ } }
      ctx.loaded = true; markGo();
    })();
    ctx.markGo = markGo;
    return ctx.loadP;
  }
  function loadGate(ctx) {
    const left = ctx.ms(LOAD_MAX) - (now() - ctx.t0);
    return Promise.race([startLoad(ctx), sleep(left).then(() => { if (!ctx.loaded) { ctx.timedOut = true; ctx.markGo(); } })]);
  }
  function swapOnce(ctx) {
    if (ctx.swapP) return ctx.swapP;
    ctx.swapP = (async () => {
      try {
        const r = ctx.req.swap();
        if (r && typeof r.then === 'function') await Promise.race([r, sleep(2500)]);
      } catch (e) { try { console.error('[BotFX] swap failed', e); } catch (e2) { /* ignore */ } }
      ctx.swapped = true; ctx.swapAt = now();
    })();
    return ctx.swapP;
  }

  // ---------------------------------------------------------------- decorations
  function puffs(ctx, delay, sign) {
    if (ctx.mode !== 'full') return;
    const k = ctx.s;
    for (let i = 0; i < 3; i++) {
      const el = doc.createElement('i'); el.className = 'bfx-pf'; ctx.p.puffs.appendChild(el);
      const sx = (i === 1 ? -1 : 1) * 0; // keeps keyframes symmetrical for readability
      anim(ctx, el, [
        { transform: T(sx + (i - 1) * 12 * k, 0) + ' scale(.45)', opacity: 0, offset: 0 },
        { transform: T(sx + sign * (14 + i * 8) * k + (i - 1) * 12 * k, -(4 + i * 4) * k) + ' scale(1)', opacity: 0.9, offset: 0.3, easing: 'ease-out' },
        { transform: T(sx + sign * (34 + i * 16) * k + (i - 1) * 12 * k, -(10 + i * 7) * k) + ' scale(1.55)', opacity: 0, offset: 1 }
      ], { duration: 460, delay: delay + i * 28, easing: EASE.out });
    }
  }
  function burst(ctx, n, delay, rmin, rmax, seed) {
    if (ctx.mode !== 'full') return;
    const k = ctx.s;
    for (let i = 0; i < n; i++) {
      const a = seed + (i / n) * Math.PI * 2 + (i % 2 ? 0.25 : -0.15);
      const r = (rmin + (rmax - rmin) * (((i * 37) % 10) / 10)) * k;
      const dx = Math.cos(a) * r, dy = Math.sin(a) * r * 0.8 - 6 * k, rz = (i % 2 ? 1 : -1) * (80 + (i * 29) % 60);
      const el = doc.createElement('i'); el.className = 'bfx-sp'; el.innerHTML = i % 3 === 2 ? STAR : BOLT; ctx.p.sparks.appendChild(el);
      anim(ctx, el, [
        { transform: T(0, 0) + ' scale(.2) ' + rot(0), opacity: 0, offset: 0 },
        { transform: T(dx * 0.62, dy * 0.62) + ' scale(1) ' + rot(rz * 0.5), opacity: 1, offset: 0.35, easing: 'ease-out' },
        { transform: T(dx, dy) + ' scale(.3) ' + rot(rz), opacity: 0, offset: 1 }
      ], { duration: 520, delay, easing: EASE.out });
    }
  }
  function sweepStreaks(ctx, delay, dur) {
    if (ctx.mode !== 'full') return;
    const d = ctx.dir, W = ctx.W, kids = ctx.p.streaks.children;
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i], w = parseFloat(el.style.width) || 100, x = d * (W / 2 + w + 40);
      anim(ctx, el, [
        { transform: T(x, 0), opacity: 0, offset: 0 },
        { transform: T(x * 0.45, 0), opacity: 0.9, offset: 0.3 },
        { transform: T(-x, 0), opacity: 0, offset: 1 }
      ], { duration: dur * 1.1, delay: delay + i * 18, easing: 'cubic-bezier(.3,.2,.4,1)' });
    }
  }

  // ---------------------------------------------------------------- build / teardown
  function build(ctx) {
    const g = measure();
    ctx.W = g.w; ctx.H = g.H; ctx.s = g.s; ctx.rw = 150 * g.s; ctx.rpx = 13 * ctx.rw / 200;
    const el = doc.createElement('div');
    el.className = 'bfx bfx--' + ctx.mode + (ctx.dir < 0 ? ' bfx--rev' : '');
    el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); el.setAttribute('aria-busy', 'true');
    const st = el.style;
    st.setProperty('--bfx-l', g.l + 'px'); st.setProperty('--bfx-t', g.t + 'px'); st.setProperty('--bfx-w', g.w + 'px');
    st.setProperty('--bfx-padb', g.pb + 'px'); st.setProperty('--bfx-s', String(g.s)); st.setProperty('--bfx-tint', ctx.color);
    st.setProperty('--bfx-z', String(cfg.z));
    el.innerHTML = TEMPLATE;
    const $ = (s) => el.querySelector(s);
    ctx.el = el;
    ctx.p = {
      panel: $('.bfx-panel'), streaks: $('.bfx-streaks'), tagw: $('.bfx-tagw'), tag: $('.bfx-tag'), puffs: $('.bfx-puffs'), sparks: $('.bfx-sparks'),
      xw: $('.bfx-xw'), sq: $('.bfx-sq'), bob: $('.bfx-bob'), gsh: $('.bfx-gsh'), wheels: Array.from(el.querySelectorAll('.bfx-wh')),
      ant: $('.bfx-ant'), glow: $('.bfx-glow'), armL: $('.bfx-armL'), armR: $('.bfx-armR'), blink: $('.bfx-blink'), look: $('.bfx-look'),
      heyes: $('.bfx-heyes'), mL: $('.bfx-mL'), mH: $('.bfx-mH'), fillg: $('.bfx-fillg'), sheen: $('.bfx-sheen'),
      capw: $('.bfx-capw'), cap: $('.bfx-cap'), led: $('.bfx-led'), capt: $('.bfx-capt')
    };
    ctx.p.tag.textContent = ctx.label; ctx.p.capt.textContent = ctx.textLoading;
    if (!ctx.label) ctx.p.tagw.style.display = 'none';
    if (ctx.mode === 'full') {
      ctx.p.panel.insertAdjacentHTML('beforeend', edgeSvg(g.H, 'l') + edgeSvg(g.H, 'r'));
      const ys = [16, 33, 51, 68, 84];
      ys.forEach((y, i) => {
        const s = doc.createElement('i'); s.className = 'bfx-sk' + (i % 2 ? ' k' : '');
        s.style.top = y + '%'; s.style.width = (70 + ((i * 37) % 60)) + 'px'; ctx.p.streaks.appendChild(s);
      });
    }
    const stop = (e) => { if (e.cancelable) e.preventDefault(); };
    el.addEventListener('wheel', stop, { passive: false });
    el.addEventListener('touchmove', stop, { passive: false });
    doc.body.appendChild(el);
  }
  function teardown(ctx) {
    ctx.dead = true;
    if (ctx.raf) global.cancelAnimationFrame(ctx.raf);
    clearTimeout(ctx.blinkT);
    for (const a of ctx.anims) { try { a.cancel(); } catch (e) { /* ignore */ } }
    ctx.anims.length = 0;
    if (ctx.el && ctx.el.parentNode) ctx.el.parentNode.removeChild(ctx.el);
    ctx.el = null;
  }

  // ---------------------------------------------------------------- choreography
  function blinkLoop(ctx, first) {
    const go = () => {
      if (ctx.dead || ctx.blinkOff) return;
      anim(ctx, ctx.p.blink, [{ transform: 'scaleY(1)' }, { transform: 'scaleY(.08)', offset: 0.5 }, { transform: 'scaleY(1)' }], { duration: 150, fill: 'none' });
      ctx.blinkT = setTimeout(go, ctx.ms(1500 + Math.random() * 1300));
    };
    ctx.blinkT = setTimeout(go, ctx.ms(first));
  }

  function startIdle(ctx, delay) {
    const p = ctx.p, full = ctx.mode === 'full', inf = Infinity;
    anim(ctx, p.bob, [{ transform: T(0, 0), easing: EASE.soft }, { transform: T(0, -6 * ctx.s), easing: EASE.soft }, { transform: T(0, 0) }], { duration: 1100, delay, iterations: inf });
    anim(ctx, p.sheen, [{ transform: 'translate(-16px,0)' }, { transform: 'translate(60px,0)' }], { duration: 900, iterations: inf });
    anim(ctx, p.led, [{ transform: 'scale(1)' }, { transform: 'scale(1.3)', offset: 0.5 }, { transform: 'scale(1)' }], { duration: 700, iterations: inf, easing: EASE.soft });
    blinkLoop(ctx, ctx.P.inD * 0.8 + 120);
    if (!full) return;
    anim(ctx, p.gsh, [{ transform: 'scale(1,1)', easing: EASE.soft }, { transform: 'scale(.86,.86)', easing: EASE.soft }, { transform: 'scale(1,1)' }], { duration: 1100, delay, iterations: inf });
    anim(ctx, p.glow, [{ opacity: 0, transform: 'scale(.7)' }, { opacity: 0.6, transform: 'scale(1.15)', offset: 0.5 }, { opacity: 0, transform: 'scale(.7)' }], { duration: 900, iterations: inf });
    anim(ctx, p.look, [{ transform: 'translate(0,0)' }, { transform: 'translate(0,0)', offset: 0.2 }, { transform: 'translate(-3px,0)', offset: 0.3 }, { transform: 'translate(-3px,0)', offset: 0.5 },
      { transform: 'translate(3px,0)', offset: 0.6 }, { transform: 'translate(3px,0)', offset: 0.8 }, { transform: 'translate(0,0)' }], { duration: 3200, delay: delay + 200, iterations: inf, easing: EASE.soft });
    anim(ctx, p.mL, [{ transform: 'scale(1,1)' }, { transform: 'scale(1,.55)', offset: 0.25 }, { transform: 'scale(1,1)', offset: 0.45 }, { transform: 'scale(1,.8)', offset: 0.65 }, { transform: 'scale(1,.5)', offset: 0.85 }, { transform: 'scale(1,1)' }], { duration: 1100, iterations: inf });
    anim(ctx, p.armL, [{ transform: rot(14), easing: EASE.soft }, { transform: rot(8), easing: EASE.soft }, { transform: rot(14) }], { duration: 1300, delay, iterations: inf });
    anim(ctx, p.armR, [{ transform: rot(-14), easing: EASE.soft }, { transform: rot(-8), easing: EASE.soft }, { transform: rot(-14) }], { duration: 1300, delay: delay + 150, iterations: inf });
    anim(ctx, p.ant, [{ transform: rot(0), easing: EASE.soft }, { transform: rot(2.5), easing: EASE.soft }, { transform: rot(-2.5), easing: EASE.soft }, { transform: rot(0) }], { duration: 2400, delay: delay + 700, iterations: inf });
    p.wheels.forEach((w) => anim(ctx, w, [{ transform: rot(0), easing: EASE.soft }, { transform: rot(-7), easing: EASE.soft }, { transform: rot(0) }], { duration: 1100, delay, iterations: inf }));
  }

  function playIn(ctx) {
    const { P, p, dir: d, W } = ctx, full = ctx.mode === 'full', D = P.inD;
    const exP = d * (W + PW_EXTRA + EWX + 6), ex = d * (W / 2 + ctx.rw / 2 + 30), L = -d * 8;
    const xs = full ? [[0, ex, EASE.out], [0.74, -d * 16, EASE.io], [1, 0]] : [[0, ex, EASE.out], [1, 0]];
    // curtain
    anim(ctx, p.panel, full
      ? [{ offset: 0, transform: T(exP), easing: EASE.out }, { offset: 0.82, transform: T(-d * 10), easing: EASE.io }, { offset: 1, transform: T(0) }]
      : [{ transform: T(exP) }, { transform: T(0) }], { duration: D - 20, delay: 20, easing: full ? 'linear' : EASE.out });
    // robot travel + rolling wheels + squash/stretch
    anim(ctx, p.xw, kfx(xs), { duration: D - 10 });
    if (full) {
      p.wheels.forEach((w) => anim(ctx, w, kfr(ctx, xs), { duration: D - 10 }));
      anim(ctx, p.sq, [
        { offset: 0, transform: rot(L) + ' scale(1.06,.95)' }, { offset: 0.5, transform: rot(L * 0.9) + ' scale(1.08,.94)' },
        { offset: 0.74, transform: rot(-L * 0.8) + ' scale(1.16,.84)', easing: EASE.out }, { offset: 0.88, transform: rot(L * 0.15) + ' scale(.97,1.04)', easing: EASE.io },
        { offset: 1, transform: rot(0) + ' scale(1,1)' }], { duration: D - 10 });
      // arms trail behind, antenna lags then whips (anticipation + overshoot)
      const tr = -d * 38, arm = (el, rest) => anim(ctx, el, [
        { offset: 0, transform: rot(rest), easing: EASE.out }, { offset: 0.15, transform: rot(tr) }, { offset: 0.62, transform: rot(tr), easing: EASE.out },
        { offset: 0.78, transform: rot(-tr * 0.45), easing: EASE.io }, { offset: 1, transform: rot(rest) }], { duration: D - 10 });
      arm(p.armL, 14); arm(p.armR, -14);
      anim(ctx, p.ant, [{ offset: 0, transform: rot(0), easing: EASE.out }, { offset: 1, transform: rot(d * 18) }], { duration: (D - 10) * 0.74 });
      anim(ctx, p.ant, [{ offset: 0, transform: rot(d * 18), easing: EASE.soft }, { offset: 0.25, transform: rot(-d * 14), easing: EASE.soft }, { offset: 0.5, transform: rot(d * 8), easing: EASE.soft },
        { offset: 0.72, transform: rot(-d * 4), easing: EASE.soft }, { offset: 0.9, transform: rot(d * 1.5), easing: EASE.soft }, { offset: 1, transform: rot(0) }], { duration: 650, delay: (D - 10) * 0.74 });
      anim(ctx, p.look, [{ transform: 'translate(0,0)' }, { transform: 'translate(' + (-d * 4) + 'px,0)', offset: 0.1 }, { transform: 'translate(' + (-d * 4) + 'px,0)', offset: 0.7 }, { transform: 'translate(0,0)' }], { duration: D - 10 });
      puffs(ctx, (D - 10) * 0.7, -d);
      burst(ctx, 4, (D - 10) * 0.74, 28, 46, d > 0 ? 3.6 : 5.8);
      sweepStreaks(ctx, 0, D);
    } else {
      anim(ctx, p.sq, [{ transform: rot(0) + ' scale(1.05,.95)' }, { transform: rot(0) + ' scale(1,1)' }], { duration: D, easing: EASE.out });
    }
    // label + caption ride in a beat behind the robot
    const slide = (el, delay, over) => anim(ctx, el, kfx(full ? [[0, d * (W + 20), EASE.out], [0.78, -d * over, EASE.io], [1, 0]] : [[0, d * (W + 20), EASE.out], [1, 0]]), { duration: D - 40, delay });
    slide(p.tagw, 40, 10); slide(p.capw, 70, 14);
    startIdle(ctx, D);
  }

  function doneBeat(ctx) {
    ctx.done = true; ctx.blinkOff = true; ctx.barStop = false;
    const { p, dir: d } = ctx, full = ctx.mode === 'full';
    ctx.el.classList.add('is-done');
    p.capt.textContent = ctx.textDone; ctx.el.setAttribute('aria-busy', 'false');
    anim(ctx, p.blink, [{ opacity: 1 }, { opacity: 0 }], { duration: 80 });
    anim(ctx, p.heyes, [{ opacity: 0, transform: 'translate(0,4px)' }, { opacity: 1, transform: 'translate(0,0)' }], { duration: 180, easing: EASE.out });
    anim(ctx, p.mL, [{ opacity: 1 }, { opacity: 0 }], { duration: 80 });
    anim(ctx, p.mH, [{ opacity: 0, transform: 'scale(.4)' }, { opacity: 1, transform: 'scale(1.15)', offset: 0.6 }, { opacity: 1, transform: 'scale(1)' }], { duration: 240, easing: EASE.out });
    anim(ctx, p.cap, [{ transform: 'scale(1)' }, { transform: 'scale(1.09)', offset: 0.4 }, { transform: 'scale(1)' }], { duration: 260, easing: EASE.out });
    if (!full) {
      anim(ctx, p.armR, [{ transform: rot(-150) }], { duration: 1 });
      return;
    }
    anim(ctx, p.sq, [
      { offset: 0, transform: T(0, 0) + ' ' + rot(0) + ' scale(1,1)', easing: EASE.out }, { offset: 0.14, transform: T(0, 0) + ' ' + rot(0) + ' scale(1.08,.9)', easing: EASE.out },
      { offset: 0.5, transform: T(0, -14 * ctx.s) + ' ' + rot(0) + ' scale(.95,1.07)', easing: EASE.in }, { offset: 0.8, transform: T(0, 0) + ' ' + rot(0) + ' scale(1.07,.93)', easing: EASE.io },
      { offset: 1, transform: T(0, 0) + ' ' + rot(0) + ' scale(1,1)' }], { duration: 280 });
    // right arm: raise, then wave on (keeps waving while the robot rolls out)
    anim(ctx, p.armR, [{ offset: 0.65, transform: rot(-162), easing: EASE.soft }, { offset: 1, transform: rot(-150) }], { duration: 220, easing: EASE.out });
    anim(ctx, p.armR, [{ transform: rot(-150), easing: EASE.soft }, { transform: rot(-172), easing: EASE.soft }, { transform: rot(-128), easing: EASE.soft }, { transform: rot(-150) }], { duration: 640, delay: 220, iterations: Infinity });
    anim(ctx, p.ant, [{ offset: 0.3, transform: rot(-d * 12), easing: EASE.soft }, { offset: 0.6, transform: rot(d * 8), easing: EASE.soft }, { offset: 1, transform: rot(0) }], { duration: 450 });
    anim(ctx, p.glow, [{ opacity: 0, transform: 'scale(.7)' }, { opacity: 0.95, transform: 'scale(1.6)', offset: 0.35 }, { opacity: 0, transform: 'scale(1.9)' }], { duration: 480, easing: EASE.out });
    burst(ctx, 8, 30, 42, 74, -1.57);
  }

  function playOut(ctx) {
    const { P, p, dir: d, W } = ctx, full = ctx.mode === 'full', D = P.outD, L = -d * 8;
    const far = d * (W / 2 + ctx.rw / 2 + 40), exP = d * (W + PW_EXTRA + EWX + 6);
    if (typeof ctx.req.onReveal === 'function') { try { ctx.req.onReveal(); } catch (e) { /* ignore */ } }
    const xs = full ? [[0, 0, EASE.out], [0.14, d * 9, EASE.in], [1, -far]] : [[0, 0, EASE.in], [1, -far]];
    const out = [];
    out.push(anim(ctx, p.panel, [{ transform: T(0) }, { transform: T(-exP) }], { duration: D - (full ? 70 : 40), delay: full ? 70 : 40, easing: full ? EASE.wipe : EASE.in }));
    out.push(anim(ctx, p.xw, kfx(xs), { duration: D - 30 }));
    if (full) {
      p.wheels.forEach((w) => anim(ctx, w, kfr(ctx, xs), { duration: D - 30 }));
      anim(ctx, p.sq, [
        { offset: 0.14, transform: T(0, 0) + ' ' + rot(-L * 1.2) + ' scale(1.1,.88)', easing: EASE.out }, { offset: 0.4, transform: T(0, 0) + ' ' + rot(L * 1.3) + ' scale(1.12,.93)' },
        { offset: 1, transform: T(0, 0) + ' ' + rot(L * 1.5) + ' scale(1.15,.9)' }], { duration: D - 30 });
      anim(ctx, p.armL, [{ offset: 0.2, transform: rot(d * 20), easing: EASE.out }, { offset: 0.5, transform: rot(-d * 38) }, { offset: 1, transform: rot(-d * 38) }], { duration: D - 30 });
      anim(ctx, p.ant, [{ offset: 0.2, transform: rot(-d * 10), easing: EASE.out }, { offset: 0.6, transform: rot(d * 20) }, { offset: 1, transform: rot(d * 16) }], { duration: D - 30 });
      anim(ctx, p.look, [{ offset: 0.2, transform: 'translate(' + (-d * 4) + 'px,0)' }, { offset: 1, transform: 'translate(' + (-d * 4) + 'px,0)' }], { duration: D - 30 });
      puffs(ctx, (D - 30) * 0.2, d);
      sweepStreaks(ctx, 20, D - 20);
    }
    const slideOut = (el, delay) => anim(ctx, el, kfx(full ? [[0, 0, EASE.out], [0.14, d * 8, EASE.in], [1, -d * (W + 40)]] : [[0, 0, EASE.in], [1, -d * (W + 40)]]), { duration: D - 20, delay });
    out.push(slideOut(p.tagw, 15), slideOut(p.capw, 35));
    return Promise.race([Promise.all(out.map(fin)), sleep(ctx.ms(D) + 250)]);   // never wait on a throttled compositor
  }

  async function visual(ctx) {
    const P = ctx.P;
    if (ctx.mode === 'reduced') return visualReduced(ctx);
    playIn(ctx); startBar(ctx);
    await frames(1);
    if (ctx.dead) return;
    startLoad(ctx);                                           // after the first frame, so a heavy render never delays the curtain start
    await Promise.all([loadGate(ctx), sleepUntil(ctx.t0 + ctx.ms(P.bar))]);
    if (ctx.dead) return;
    const need = (ctx.goAt || now()) + ctx.ms(70) - now();    // let the bar visibly reach 100%
    if (need > 0) await sleep(need);
    if (ctx.dead) return;
    const td = now(); ctx.doneAt = td;
    doneBeat(ctx);
    await sleep(ctx.ms(40));
    if (ctx.dead) return;
    await swapOnce(ctx);                                      // the area is fully covered here
    await frames(1);
    if (ctx.dead) return;
    ctx.barStop = true; setBar(ctx, 1);
    await sleepUntil(td + ctx.ms(P.hold));
    if (ctx.dead) return;
    await playOut(ctx);
  }

  async function visualReduced(ctx) {
    const P = ctx.P, p = ctx.p;
    anim(ctx, ctx.el, [{ opacity: 0 }, { opacity: 1 }], { duration: P.inD, easing: 'ease-out' });
    setBar(ctx, 0.06);
    await frames(1);
    if (ctx.dead) return;
    startLoad(ctx);
    await Promise.all([loadGate(ctx), sleep(ctx.ms(P.inD))]);
    if (ctx.dead) return;
    setBar(ctx, 1); ctx.done = true; ctx.el.classList.add('is-done'); ctx.el.setAttribute('aria-busy', 'false');
    p.capt.textContent = ctx.textDone;
    p.mL.style.opacity = '0'; p.mH.style.opacity = '1'; p.blink.style.opacity = '0'; p.heyes.style.opacity = '1';
    await swapOnce(ctx);
    await frames(1);
    if (ctx.dead) return;
    await sleep(ctx.ms(P.hold));
    if (ctx.dead) return;
    if (typeof ctx.req.onReveal === 'function') { try { ctx.req.onReveal(); } catch (e) { /* ignore */ } }
    await Promise.race([fin(anim(ctx, ctx.el, [{ opacity: 1 }, { opacity: 0 }], { duration: P.outD, easing: 'ease-in' })), sleep(ctx.ms(P.outD) + 250)]);
  }

  // ---------------------------------------------------------------- job + queue
  async function runJob(req) {
    const mode = req.mode || (reduced() || !canAnimate ? 'reduced' : (isLite() ? 'lite' : 'full'));
    const ctx = {
      req, mode, P: TIM[mode], dir: req.dir, ts: req.timeScale, ms: null, color: req.color, label: req.label,
      textLoading: req.textLoading, textDone: req.textDone, anims: [], shown: 0.06, target: 0, go: false, t0: now()
    };
    ctx.ms = (v) => v * ctx.ts;
    ctx.progress = (a, b) => {
      if (ctx.dead) return;
      a = Number(a); b = Number(b);
      const v = isFinite(b) && b > 0 ? a / b : a;
      if (!isFinite(v)) return;
      ctx.target = Math.max(ctx.target, clamp(v, 0, 1));
      if (ctx.mode === 'reduced') setBar(ctx, Math.max(0.06, ctx.target));
    };
    let hardT, bailFn;
    const hardP = new Promise((r) => { hardT = setTimeout(() => { ctx.hard = true; r(); }, HARD * Math.max(1, ctx.ts)); });
    const bailP = new Promise((r) => { bailFn = r; });
    req.abortFn = () => { ctx.wasHidden = true; bailFn(); };
    const onVis = () => { if (doc.hidden) { ctx.wasHidden = true; bailFn(); } };
    doc.addEventListener('visibilitychange', onVis);
    rootEl.classList.add('botfx-run');
    try {
      if (doc.hidden || !doc.body) ctx.wasHidden = true;
      else { build(ctx); await Promise.race([visual(ctx).catch((e) => { try { console.error('[BotFX]', e); } catch (e2) { /* ignore */ } }), bailP, hardP]); }
    } catch (e) { try { console.error('[BotFX]', e); } catch (e2) { /* ignore */ } }
    teardown(ctx);                                            // DOM + will-change gone, animations cancelled
    try {
      if (!ctx.swapped) {                                     // cancelled / hard stop: the UI must still end up on the target section
        startLoad(ctx);
        const left = ctx.ms(LOAD_MAX) - (now() - ctx.t0);
        if (!ctx.hard && left > 0) await Promise.race([ctx.loadP, sleep(left)]);
        await swapOnce(ctx);
      }
    } finally {
      clearTimeout(hardT);
      doc.removeEventListener('visibilitychange', onVis);
      rootEl.classList.remove('botfx-run');
      api.last = { mode, ms: Math.round(now() - ctx.t0), swapAt: ctx.swapAt ? Math.round(ctx.swapAt - ctx.t0) : null,
        loadMs: ctx.loadStart && ctx.loaded ? Math.round((ctx.goAt || now()) - ctx.t0) : null,
        timedOut: !!ctx.timedOut, loadFailed: !!ctx.loadFailed, hard: !!ctx.hard, hidden: !!ctx.wasHidden };
    }
  }

  let cur = null, pending = null;
  function start(req) {
    cur = req; api.running = true;
    runJob(req).catch((e) => { try { console.error('[BotFX]', e); } catch (e2) { /* ignore */ } }).then(() => {
      const waiters = req.waiters, next = pending;
      cur = null; pending = null; api.running = false;
      for (const f of waiters) { try { f(); } catch (e) { /* ignore */ } }
      if (next) start(next);
    });
  }
  const text = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  function run(opts) {
    return new Promise((resolve) => {
      const o = opts || {}, tx = o.texts || {}, label = text(o.toLabel, 40);
      const req = {
        dir: Number(o.dir) < 0 ? -1 : 1, label, color: safeColor(o.color),
        textLoading: text(tx.loading, 80) || (label ? label + '…' : '…'), textDone: text(tx.done, 80) || '✓',
        load: typeof o.load === 'function' ? o.load : () => {}, swap: typeof o.swap === 'function' ? o.swap : () => {},
        onReveal: o.onReveal, mode: o.mode === 'full' || o.mode === 'lite' || o.mode === 'reduced' ? o.mode : null,
        timeScale: clamp(Number(o.timeScale) || 1, 0.1, 20), waiters: [resolve]
      };
      if (cur) { if (pending) req.waiters = pending.waiters.concat(req.waiters); pending = req; return; }   // only the latest queued request survives
      start(req);
    });
  }

  // ---------------------------------------------------------------- image helpers
  const imgCache = new Map();
  const uniqueUrls = (urls) => { const out = [], seen = new Set(); for (const u of Array.isArray(urls) ? urls : []) { if (typeof u === 'string' && u && !seen.has(u)) { seen.add(u); out.push(u); if (out.length >= 80) break; } } return out; };
  function remember(url, img) { imgCache.delete(url); imgCache.set(url, img); if (imgCache.size > 160) imgCache.delete(imgCache.keys().next().value); }
  function loadOne(url) {
    return new Promise((resolve) => {
      const hit = imgCache.get(url);
      if (hit && hit.complete && hit.naturalWidth) return resolve(true);
      let img; try { img = new global.Image(); } catch (e) { return resolve(false); }
      img.decoding = 'async';
      img.onload = () => { const ok = () => { remember(url, img); resolve(true); }; if (img.decode) img.decode().then(ok, ok); else ok(); };
      img.onerror = () => resolve(false);
      img.src = url;
    });
  }
  function preload(urls, progress, timeoutMs) {
    return new Promise((resolve) => {
      const list = uniqueUrls(urls), total = list.length, res = { total, ok: 0, failed: 0, timedOut: false };
      if (!total) return resolve(res);
      let done = 0, closed = false, next = 0, active = 0, timer = 0;
      const report = () => { if (typeof progress === 'function') { try { progress(done, total); } catch (e) { /* never break the loader */ } } };
      const finish = (to) => { if (closed) return; closed = true; clearTimeout(timer); res.timedOut = !!to; resolve(res); };
      timer = setTimeout(() => finish(true), Math.max(200, Number(timeoutMs) || 3500));
      const pump = () => {
        while (!closed && active < 6 && next < total) {
          active++;
          loadOne(list[next++]).then((ok) => {
            active--; done++; if (ok) res.ok++; else res.failed++;
            if (closed) return;
            report();
            if (done >= total) finish(false); else pump();
          });
        }
      };
      report(); pump();
    });
  }
  const pq = []; let pActive = 0;
  const idle = (fn) => (global.requestIdleCallback ? global.requestIdleCallback(fn, { timeout: 2500 }) : setTimeout(fn, 400));
  function pumpPrefetch() {
    idle(() => {
      while (pActive < 2 && pq.length) { pActive++; loadOne(pq.shift()).then(() => { pActive--; if (pq.length) pumpPrefetch(); }); }
    });
  }
  function prefetch(urls) {
    try { if (global.navigator && global.navigator.connection && global.navigator.connection.saveData) return; } catch (e) { /* ignore */ }
    for (const u of uniqueUrls(urls)) if (!imgCache.has(u) && pq.indexOf(u) < 0) pq.push(u);
    if (pq.length) pumpPrefetch();
  }

  const api = {
    __v: 1, version: '1.0.0', run, preload, prefetch, reduced, lite: isLite, running: false, last: null,
    config(o) { if (o && typeof o === 'object') for (const k of ['header', 'canvas', 'dock', 'z', 'tint']) if (k in o) cfg[k] = o[k]; return Object.assign({}, cfg); },
    abort() { if (pending) { pending = null; } if (cur && cur.abortFn) cur.abortFn(); }
  };
  global.BotFX = api;
})(window);
