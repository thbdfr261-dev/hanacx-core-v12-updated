(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var canAnim = !reduce && typeof Element.prototype.animate === 'function';
  var IOS = 'cubic-bezier(.32,.72,0,1)', OUT = 'cubic-bezier(.4,0,1,1)';
  var clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };
  var tryF = function (f) { try { return f(); } catch (e) {} };

  /* ---------- 1 · exit animations (drawer, menu, backdrops, preset modals) ---------- */
  function patchExit(id, frames, dur) {
    var el = $(id); if (!el || el.__h69) return; el.__h69 = 1;
    var cl = el.classList, add = cl.add.bind(cl), rem = cl.remove.bind(cl), tog = cl.toggle.bind(cl);
    var closing = false, anim = null, deferred = [];
    function clean() { el.style.transform = ''; el.style.opacity = ''; el.style.borderRadius = ''; el.style.transition = ''; el.classList.remove('hx-dragging'); el.__from = null; }
    function finish() { var a = anim; closing = false; anim = null; add('hidden'); clean(); deferred.splice(0).forEach(function (n) { rem(n); }); if (a) tryF(function () { a.cancel(); }); }
    cl.add = function () {
      var a = [].slice.call(arguments), i = a.indexOf('hidden');
      if (i < 0 || closing) { if (closing && i < 0) add.apply(null, a); return; }
      a.splice(i, 1); if (a.length) add.apply(null, a);
      if (!canAnim || !el.getClientRects().length) { add('hidden'); clean(); return; }
      closing = true;
      anim = el.animate(frames(el), { duration: dur(el), easing: el.__from ? IOS : OUT, fill: 'forwards' });
      anim.onfinish = finish;
      // Android WebView may cancel a Web Animations API exit animation when the page is
      // backgrounded/restored. Without oncancel, `closing` stays true and the visible
      // backdrop never receives `hidden`, leaving an invisible full-screen tap shield.
      anim.oncancel = function () { if (closing) finish(); };
    };
    cl.remove = function () {
      var a = [].slice.call(arguments);
      if (closing) {
        if (a.indexOf('hidden') > -1) { closing = false; deferred = []; tryF(function () { anim.cancel(); }); anim = null; clean(); }
        else { deferred.push.apply(deferred, a); return; }
      }
      rem.apply(null, a);
    };
    cl.toggle = function (n, f) {
      if (n !== 'hidden') return tog.apply(null, arguments);
      var hide = f === undefined ? (!cl.contains('hidden') || closing) && !closing : !!f;
      if (f === undefined && closing) hide = false;
      hide ? cl.add('hidden') : cl.remove('hidden'); return hide;
    };
  }
  var vh = function () { return window.innerHeight || 800; };
  var curOp = function (el) { return parseFloat(getComputedStyle(el).opacity) || 1; };
  var fadeOut = function (el) { return [{ opacity: curOp(el) }, { opacity: 0 }]; };
  patchExit('now-playing-drawer', function (el) {
    var f = el.__from;
    return f ? [{ transform: 'translate3d(0,' + f.dy + 'px,0) scale(' + f.s + ')', opacity: f.o }, { transform: 'translate3d(0,' + vh() + 'px,0) scale(.94)', opacity: .2 }]
             : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translate3d(0,44px,0) scale(.985)' }];
  }, function (el) { return el.__from ? 320 : 270; });
  patchExit('np-backdrop', fadeOut, function () { return 280; });
  patchExit('hx-bottom-sheet-backdrop', fadeOut, function () { return 240; });
  patchExit('np-tools-menu', function () { return [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px) scale(.93)' }]; }, function () { return 170; });
  ['preset-json-modal', 'save-preset-modal', 'scan-folder-modal'].forEach(function (id) {
    patchExit(id, fadeOut, function () { return 200; });
    var m = $(id), box = m && m.firstElementChild;
    if (box) new MutationObserver(function () {   /* inner dialog dips while the veil fades */
      if (canAnim && !m.classList.contains('hidden') && m.getAnimations && m.getAnimations().some(function (a) { return a.playState === 'running' && a.effect && a.effect.getKeyframes()[1].opacity === '0'; }))
        tryF(function () { box.animate([{ transform: 'none' }, { transform: 'translateY(14px) scale(.96)' }], { duration: 200, easing: OUT, fill: 'forwards' }); });
    }).observe(m, { attributes: true, attributeFilter: ['class', 'style'] });
  });


  /* Repair a restored/stale bottom-sheet veil before it can block the whole app. */
  function repairOrphanedSheetVeil() {
    var sheet = $('hx-bottom-sheet'), back = $('hx-bottom-sheet-backdrop');
    if (sheet && back && sheet.classList.contains('hidden') && !back.classList.contains('hidden')) {
      back.classList.add('hidden');
    }
    var drawer = $('now-playing-drawer');
    if (sheet && sheet.classList.contains('hidden') && (!drawer || drawer.classList.contains('hidden')) &&
        document.body.classList.contains('hx-overlay-open')) {
      document.body.classList.remove('hx-overlay-open');
    }
  }
  repairOrphanedSheetVeil();
  window.addEventListener('pageshow', repairOrphanedSheetVeil);

  /* ---------- 2 · swipe down to dismiss (Now Playing + bottom sheet) ---------- */
  function dismissable(el, o) {
    var sy = 0, sx = 0, ly = 0, lt = 0, vy = 0, dy = 0, act = false, lock = null, mouse = false;
    function start(y, x, t) { act = true; lock = null; sy = ly = y; sx = x; lt = t; vy = 0; dy = 0; }
    function move(y, x, t, ev) {
      if (!act) return;
      var ddy = y - sy, ddx = x - sx;
      if (lock === null) {
        if (Math.abs(ddy) < 7 && Math.abs(ddx) < 7) return;
        lock = ddy > 0 && Math.abs(ddy) > Math.abs(ddx) * 1.15 && o.scroller().scrollTop <= 0 ? 'y' : 'n';
        if (lock === 'n') { act = false; return; }
        o.begin();
      }
      if (ev && ev.cancelable) ev.preventDefault();
      dy = Math.max(0, ddy);
      var dt = t - lt; if (dt > 0) vy = vy * .6 + ((y - ly) / dt) * .4; ly = y; lt = t;
      o.move(dy);
    }
    function end(cancel) {
      if (!act) return; act = false; if (lock !== 'y') return; lock = null;
      var h = el.offsetHeight || vh();
      (!cancel && (dy > h * .2 || (vy > .5 && dy > 24))) ? o.close(dy, vy) : o.reset(dy);
    }
    el.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1 || !o.open() || e.target.closest(o.skip) || (o.handle && e.target.closest(o.handle))) return;
      if (o.scroller().scrollTop > 0) return;
      start(e.touches[0].clientY, e.touches[0].clientX, e.timeStamp);
    }, { passive: true });
    el.addEventListener('touchmove', function (e) { if (act) move(e.touches[0].clientY, e.touches[0].clientX, e.timeStamp, e); }, { passive: false });
    el.addEventListener('touchend', function () { end(false); }, { passive: true });
    el.addEventListener('touchcancel', function () { end(true); }, { passive: true });
    if (o.handle) {   /* handle works with mouse + touch (it has touch-action:none) */
      var hd = el.querySelector(o.handle);
      if (hd) {
        hd.addEventListener('pointerdown', function (e) { mouse = true; tryF(function () { hd.setPointerCapture(e.pointerId); }); start(e.clientY, e.clientX, e.timeStamp); });
        hd.addEventListener('pointermove', function (e) { if (mouse) move(e.clientY, e.clientX, e.timeStamp, e); });
        var up = function (c) { return function () { if (!mouse) return; mouse = false; end(c); }; };
        hd.addEventListener('pointerup', up(false)); hd.addEventListener('pointercancel', up(true));
      }
    }
  }
  var drawer = $('now-playing-drawer');
  if (drawer) {
    var grab = document.createElement('div'); grab.className = 'hx-np-grab'; grab.setAttribute('aria-hidden', 'true'); drawer.insertBefore(grab, drawer.firstChild);
    var dState = { dy: 0, s: 1, o: 1 };
    dismissable(drawer, {
      skip: '#np-progress-track,input,textarea,select,[role=slider],.np-lyrics-body,#np-tools-menu,canvas',
      open: function () { return !drawer.classList.contains('hidden'); },
      scroller: function () { return drawer; },
      begin: function () { drawer.classList.add('hx-dragging'); drawer.style.transition = 'none'; },
      move: function (dy) {
        var p = clamp(dy / vh(), 0, 1); dState = { dy: dy, s: +(1 - p * .06).toFixed(4), o: +(1 - p * .5).toFixed(3) };
        drawer.style.transform = 'translate3d(0,' + dy + 'px,0) scale(' + dState.s + ')';
        drawer.style.borderRadius = Math.min(32, dy / 3) + 'px'; drawer.style.opacity = dState.o;
        var b = $('np-backdrop'); if (b) b.style.opacity = clamp(1 - dy / (vh() * .6), 0, 1);
      },
      close: function () { drawer.__from = dState; tryF(function () { navigator.vibrate && navigator.vibrate(6); }); window.closeNowPlayingDrawer(); var b = $('np-backdrop'); if (b) b.style.opacity = ''; },
      reset: function () {
        var b = $('np-backdrop'), from = drawer.style.transform;
        if (b) b.style.opacity = '';
        var a = canAnim ? drawer.animate([{ transform: from || 'none', opacity: drawer.style.opacity || 1 }, { transform: 'none', opacity: 1 }], { duration: 420, easing: 'cubic-bezier(.34,1.3,.64,1)' }) : null;
        drawer.classList.remove('hx-dragging'); drawer.style.transform = ''; drawer.style.opacity = ''; drawer.style.borderRadius = ''; drawer.style.transition = '';
        if (a) a.onfinish = function () { drawer.style.overflow = ''; };
      }
    });
  }
  var sheet = $('hx-bottom-sheet');
  if (sheet) {
    var sBack = function () { return $('hx-bottom-sheet-backdrop'); };
    var rawClose = window.closeBottomSheet;
    window.closeBottomSheet = function () {   /* preserve navigation even if the core close hook failed to register */
      if (typeof rawClose === 'function') {
        rawClose.apply(this, arguments);
      } else {
        // Defensive fallback: never let a missing core hook throw and abort switchTab().
        sheet.classList.add('hidden');
        sheet.style.transform = '';
        sheet.style.transition = '';
        var back = sBack();
        if (back) { back.classList.add('hidden'); back.style.opacity = ''; }
        var dr = $('now-playing-drawer');
        if (!dr || dr.classList.contains('hidden')) document.body.classList.remove('hx-overlay-open');
      }
      clearTimeout(window.__hxSheetT);
      window.__hxSheetT = setTimeout(function () { sheet.classList.add('hidden'); sheet.style.transition = ''; var b = sBack(); if (b) b.style.opacity = ''; }, 380);
    };
    window.addEventListener('pointerdown', function (e) { if (e.target.closest('#hx-sheet-handle')) e.stopImmediatePropagation(); }, true);  /* replaces the old handle-only drag */
    dismissable(sheet, {
      skip: 'input,textarea,select,[role=slider],canvas',
      handle: '#hx-sheet-handle',
      open: function () { return !sheet.classList.contains('hidden'); },
      scroller: function () { return $('hx-bottom-sheet-body') || sheet; },
      begin: function () { sheet.style.transition = 'none'; },
      move: function (dy) { sheet.style.transform = 'translateY(' + dy + 'px)'; var b = sBack(); if (b) b.style.opacity = clamp(1 - dy / (sheet.offsetHeight || 400), 0, 1); },
      close: function () { sheet.style.transition = 'transform .38s ' + IOS; window.closeBottomSheet(); },
      reset: function () {
        sheet.style.transition = 'transform .45s cubic-bezier(.34,1.3,.64,1)'; sheet.style.transform = 'translateY(0)';
        var b = sBack(); if (b) b.style.opacity = '';
        setTimeout(function () { sheet.style.transition = ''; }, 460);
      }
    });
  }

  /* ---------- 3 · EQ: presets glide instead of jumping ---------- */
  (function () {
    if (typeof applySoundLabPreset !== 'function' || typeof state === 'undefined') return;
    var orig = applySoundLabPreset, raf = 0, finishNow = null;
    var snap = function () { var d = state.dsp, o = {}; Object.keys(d).forEach(function (k) { if (typeof d[k] === 'number') o[k] = d[k]; }); o.eq10 = (d.eq10 || []).slice(); return o; };
    var put = function (o) { var d = state.dsp; Object.keys(o).forEach(function (k) { if (k === 'eq10') o.eq10.forEach(function (v, i) { d.eq10[i] = v; }); else d[k] = o[k]; }); };
    function paint() {
      tryF(function () { document.querySelectorAll('.hx-knob').forEach(function (el) { var v = state.dsp[el.dataset.key]; if (typeof v === 'number') setKnob(el, v); }); });
      tryF(function () { hxAudio.syncDsp(); }); tryF(function () { drawSpectrumAndCurveCanvas(); });
    }
    applySoundLabPreset = function () {
      var from = snap(); orig.apply(this, arguments); var to = snap();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (reduce) return;
      var moved = Object.keys(to).some(function (k) { return k === 'eq10' ? to.eq10.some(function (v, i) { return v !== from.eq10[i]; }) : typeof from[k] === 'number' && from[k] !== to[k]; });
      if (!moved) return;
      var lerp = function (a, b, e) { return typeof a === 'number' ? a + (b - a) * e : b; };
      put(from); paint();
      var t0 = performance.now(), D = 640;
      finishNow = function () { if (raf) cancelAnimationFrame(raf); raf = 0; put(to); paint(); finishNow = null; };
      (function step(now) {
        var t = clamp((now - t0) / D, 0, 1), e = 1 - Math.pow(1 - t, 3), cur = {};
        Object.keys(to).forEach(function (k) { cur[k] = k === 'eq10' ? to.eq10.map(function (v, i) { return lerp(from.eq10[i], v, e); }) : lerp(from[k], to[k], e); });
        put(t >= 1 ? to : cur); paint();
        if (t < 1) raf = requestAnimationFrame(step); else { raf = 0; finishNow = null; }
      })(t0);
    };
    document.addEventListener('pointerdown', function (e) { if (finishNow && e.target.closest && e.target.closest('.hx-knob,input[type=range],canvas')) finishNow(); }, true);
  })();

  /* ---------- 4 · waveform seek bar tinted by the cover ---------- */
  (function () {
    var tr = $('np-progress-track'), fill = $('np-progress-fill'); if (!tr || !fill || !drawer) return;
    var c = document.createElement('canvas'); c.className = 'hx-wfc'; tr.appendChild(c); tr.classList.add('hx-wf');
    var ctx = c.getContext('2d'), N = 180, bub = 0, peaks = null, key = '', born = 0, dispP = 0, run = false, colT = 0, col = { a: '#fff', b: '#fff', t: '#fff' };
    function rng(seed) { var s = 0; for (var i = 0; i < seed.length; i++) s = (Math.imul(s, 31) + seed.charCodeAt(i)) | 0; return function () { s = (s + 0x6D2B79F5) | 0; var t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
    function pseudo(seed) {
      var r = rng(seed || 'aura'), p = .5, o = [], ph = r() * 6, f = 2 + r() * 3;
      for (var i = 0; i < N; i++) { p = p * .5 + r() * .5; var env = .62 + .38 * Math.sin(i / N * Math.PI * f + ph); o.push(clamp(p * env * 1.25 + .14, .12, 1)); }
      return o;
    }
    function real(src, k) {
      if (!src || !window.OfflineAudioContext) return;
      fetch(src).then(function (r) { return r.arrayBuffer(); }).then(function (b) {
        if (b.byteLength > 60e6) return;
        return new OfflineAudioContext(1, 1, 8000).decodeAudioData(b);
      }).then(function (buf) {
        if (!buf || k !== key) return;
        var ch = [], i, j; for (i = 0; i < buf.numberOfChannels; i++) ch.push(buf.getChannelData(i));
        var len = buf.length, step = len / N, o = [], mx = 0.0001;
        for (i = 0; i < N; i++) { var a = Math.floor(i * step), z = Math.min(len, Math.floor((i + 1) * step)), s = 0, n = 0; for (j = a; j < z; j += 3) { var v = 0; for (var q = 0; q < ch.length; q++) v = Math.max(v, Math.abs(ch[q][j])); s += v * v; n++; } var rms = Math.sqrt(s / (n || 1)); o.push(rms); mx = Math.max(mx, rms); }
        peaks = o.map(function (v) { return clamp(Math.pow(v / mx, .7) * .92 + .08, .08, 1); }); born = performance.now() - 200;
      }).catch(function () {});
    }
    function colors() {
      var cs = getComputedStyle(drawer), root = getComputedStyle(document.documentElement);
      var norm = function (v, fb) { ctx.fillStyle = '#000'; ctx.fillStyle = fb; if (v) ctx.fillStyle = v; return ctx.fillStyle; };
      var acc = norm(root.getPropertyValue('--accent').trim(), '#ffffff');
      col = { a: norm(cs.getPropertyValue('--hx-cov').trim(), acc), b: acc, t: norm(root.getPropertyValue('--text-primary').trim(), '#ffffff') };
    }
    function trackKey() {
      var au = tryF(function () { return hxAudio.audioEl; }), st = tryF(function () { return state.sourceType; });
      var title = ($('np-title') || {}).textContent || '';
      return st + '|' + (st === 'file' && au && au.currentSrc ? au.currentSrc : title);
    }
    function draw(now) {
      var w = tr.clientWidth, h = tr.clientHeight; if (!w || !h) return;
      var dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(w * dpr), H = Math.round(h * dpr);
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      var k = trackKey();
      if (k !== key) { key = k; peaks = pseudo(k); born = now; colT = 0; var au = tryF(function () { return hxAudio.audioEl; }); if (tryF(function () { return state.sourceType; }) === 'file' && au) real(au.currentSrc, k); }
      if (now - colT > 700) { colT = now; colors(); }
      var target = clamp((parseFloat(fill.style.width) || 0) / 100, 0, 1), drag = tr.dataset.drag === '1';
      dispP = Math.abs(target - dispP) > .25 ? target : dispP + (target - dispP) * (drag ? .5 : .28);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
      /* · premium waveform: lens around the playhead, glow on played bars, beat-reactive edge, gradient playhead, scrub-time bubble */
      var pl = drawer.dataset.playing === 'true';
      var mo = typeof window.hxCoverMotionOn !== 'function' || window.hxCoverMotionOn(), ro = typeof window.hxReactOn !== 'function' || window.hxReactOn();
      var hb = window.hxBeat || { bass: 0, kick: 0 }, Ik = clamp((typeof window.hxPulseInten === 'function' ? window.hxPulseInten() : .7) / .7, 0, 1.6);
      var beat = pl && mo && ro ? (hb.kick * .9 + hb.bass * .35) * Ik : 0;
      var top = 22, ah = h - top - 3, mid = top + ah / 2, maxH = ah * .96;
      var bw = 3.2, gap = 2.4, n = Math.max(20, Math.floor((w + gap) / (bw + gap))), x0 = (w - n * (bw + gap) + gap) / 2;
      var px = clamp(dispP, 0, 1) * w;
      var gp = ctx.createLinearGradient(x0, 0, Math.max(x0 + 40, px), 0); gp.addColorStop(0, col.a); gp.addColorStop(1, col.b);
      ctx.shadowColor = col.a;
      for (var i = 0; i < n; i++) {
        var u = (i + .5) / n, pi = u * (N - 1), i0 = Math.floor(pi), pv = peaks[i0] + ((peaks[Math.min(N - 1, i0 + 1)] || peaks[i0]) - peaks[i0]) * (pi - i0);
        var rise = clamp((now - born - i * 5) / 520, 0, 1); rise = 1 - Math.pow(1 - rise, 3);
        var d = u - dispP, near = Math.exp(-d * d * 81), edge = Math.exp(-d * d * 196);
        var lens = 1 + .14 * near + (drag ? .32 * near : 0) + beat * .24 * edge * (d <= .01 ? 1 : .55);
        var bh = clamp(pv * maxH * rise * lens, 3.2, ah), x = x0 + i * (bw + gap), played = u <= dispP;
        if (played) { ctx.globalAlpha = .96; ctx.fillStyle = gp; ctx.shadowBlur = near > .12 ? 7 + 12 * near + beat * 8 : 0; }
        else { ctx.globalAlpha = .2 + .1 * near; ctx.fillStyle = col.t; ctx.shadowBlur = 0; }
        if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, mid - bh / 2, bw, bh, bw / 2); ctx.fill(); } else ctx.fillRect(x, mid - bh / 2, bw, bh);
      }
      ctx.shadowBlur = 0; ctx.globalAlpha = 1;
      /* playhead: hairline that fades at both ends + glowing pill */
      var lg = ctx.createLinearGradient(0, top - 4, 0, h); lg.addColorStop(0, 'rgba(255,255,255,0)'); lg.addColorStop(.25, 'rgba(255,255,255,.95)'); lg.addColorStop(.75, 'rgba(255,255,255,.95)'); lg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = lg; ctx.fillRect(px - 1, top - 4, 2, h - top + 4);
      var pw = drag ? 8 : 6, ph = drag ? 32 : 22;
      ctx.shadowColor = col.a; ctx.shadowBlur = (drag ? 20 : 12) + beat * 14; ctx.fillStyle = '#fff'; ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(px - pw / 2, mid - ph / 2, pw, ph, pw / 2); else ctx.rect(px - pw / 2, mid - ph / 2, pw, ph); ctx.fill(); ctx.shadowBlur = 0;
      /* scrub-time bubble while dragging */
      bub += ((drag ? 1 : 0) - bub) * .25; if (bub < .02) bub = 0;
      if (bub > 0) {
        var dm = /(\d+):(\d+)/.exec(($('np-time-dur') || {}).textContent || ''), dur = dm ? +dm[1] * 60 + +dm[2] : 0;
        if (dur) {
          var tt = Math.round(clamp(dispP, 0, 1) * dur), lab = Math.floor(tt / 60) + ':' + ('0' + (tt % 60)).slice(-2), bwid = 46, bx = clamp(px, bwid / 2 + 2, w - bwid / 2 - 2);
          ctx.globalAlpha = bub; ctx.font = '600 11px "IBM Plex Mono",ui-monospace,monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillStyle = 'rgba(16,16,20,.92)'; ctx.strokeStyle = col.a; ctx.lineWidth = 1; ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(bx - bwid / 2, 1 + (1 - bub) * 6, bwid, 18, 9); else ctx.rect(bx - bwid / 2, 1, bwid, 18); ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#fff'; ctx.fillText(lab, bx, 10 + (1 - bub) * 6); ctx.globalAlpha = 1;
        }
      }
    }
    function loop(now) { if (drawer.classList.contains('hidden')) { run = false; return; } draw(now); requestAnimationFrame(loop); }
    function kick() { if (!run && !drawer.classList.contains('hidden')) { run = true; born = performance.now(); key = ''; requestAnimationFrame(loop); } }
    new MutationObserver(kick).observe(drawer, { attributes: true, attributeFilter: ['class'] });
    kick();
  })();

  /* ---------- 5 · knobs: detent haptics + floating value ---------- */
  (function () {
    var cur = null, bub = null, prev = 0, raf = 0, pulseT = 0;
    var buzz = function (p) { tryF(function () { navigator.vibrate && navigator.vibrate(p); }); };
    function detent(strong) {
      buzz(strong ? 16 : 10);
      var card = cur && cur.closest('.hx-kcard');
      if (card) { card.classList.remove('hx-detent'); void card.offsetWidth; card.classList.add('hx-detent'); }
      if (bub) { bub.classList.add('pulse'); clearTimeout(pulseT); pulseT = setTimeout(function () { bub && bub.classList.remove('pulse'); }, 140); }
    }
    function place() {
      var r = cur.getBoundingClientRect(), below = r.top < 64, x = clamp(r.left + r.width / 2, 48, window.innerWidth - 48);
      bub.classList.toggle('below', below);
      bub.style.transform = 'translate3d(' + x + 'px,' + (below ? r.bottom + 6 : r.top - 44) + 'px,0) translateX(-50%)';
    }
    function tick() {
      if (!cur) return;
      var v = parseFloat(cur.getAttribute('aria-valuenow')), mn = +cur.dataset.min, mx = +cur.dataset.max, mid = (mn + mx) / 2;
      if (isFinite(v) && v !== prev) {
        var x = function (pt) { return (prev - pt) * (v - pt) < 0 || (v === pt && prev !== pt); };
        var z = x(0) && mn <= 0 && mx >= 0, m = x(mid);
        if (z || m) detent(m);
        else if ((v === mn || v === mx) && prev !== v) buzz(5);
        prev = v;
        var kl = cur.parentElement.querySelector('.kl'); if (kl && bub) bub.textContent = kl.textContent;
      }
      place(); raf = requestAnimationFrame(tick);
    }
    function stop() {
      if (!cur) return; cancelAnimationFrame(raf); var b = bub; cur = null; bub = null;
      if (b) { b.classList.remove('on'); setTimeout(function () { b.remove(); }, 260); }
    }
    document.addEventListener('pointerdown', function (e) {
      var k = e.target.closest && e.target.closest('.hx-knob'); if (!k) return;
      stop(); cur = k; prev = parseFloat(k.getAttribute('aria-valuenow')); if (!isFinite(prev)) prev = 0;
      bub = document.createElement('div'); bub.className = 'hx-kbub'; bub.setAttribute('aria-hidden', 'true');
      var kl = k.parentElement.querySelector('.kl'); bub.textContent = kl ? kl.textContent : '';
      document.body.appendChild(bub); place(); requestAnimationFrame(function () { bub && bub.classList.add('on'); });
      raf = requestAnimationFrame(tick);
    }, true);
    ['pointerup', 'pointercancel'].forEach(function (ev) { window.addEventListener(ev, stop); });
    window.addEventListener('blur', stop);
  })();

  /* ---------- 6 · collapsible Premium Skin + Knob style cards ---------- */
  (function () {
    var LS = 'hx.fold69', cards = [['hx-px-card', '.hx-px-head', 'px'], ['hx-knobstyle-card', '.hx-ks-head', 'knob']];
    var store = tryF(function () { return JSON.parse(localStorage.getItem(LS) || '{}'); }) || {};
    var save = function () { tryF(function () { localStorage.setItem(LS, JSON.stringify(store)); }); };
    function setState(card, head, on) { card.classList.toggle('hx-f69c', on); head.setAttribute('aria-expanded', on ? 'false' : 'true'); }
    function sync() {
      cards.forEach(function (d) {
        var card = $(d[0]), head = card && card.querySelector(d[1]); if (!card || !head || card.dataset.f69) return;
        card.classList.add('hx-nofold'); card.classList.remove('hx-fold-card', 'hx-collapsed'); delete card.dataset.hxFold;
        card.querySelectorAll(':scope > .hx-fold-btn').forEach(function (x) { x.remove(); });   /* keep the app's generic folder away */
        card.dataset.f69 = d[2]; head.setAttribute('role', 'button'); head.tabIndex = 0;
        setState(card, head, !!store[d[2]]);
      });
    }
    function toggle(head) {
      var card = head.closest('[data-f69]'); if (!card) return;
      var on = !card.classList.contains('hx-f69c'), h0 = card.offsetHeight;
      setState(card, head, on); store[card.dataset.f69] = on ? 1 : 0; save();
      if (!canAnim) return;
      var h1 = card.offsetHeight, ov = card.style.overflow; card.style.overflow = 'hidden';
      var a = card.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: 340, easing: 'cubic-bezier(.22,1,.36,1)' });
      a.onfinish = a.oncancel = function () { card.style.overflow = ov; };
      if (!on) [].forEach.call(card.children, function (ch, i) { if (ch !== head) ch.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 40 + i * 30, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' }); });
    }
    document.addEventListener('click', function (e) {
      var head = e.target.closest && e.target.closest('.hx-px-head,.hx-ks-head'); if (!head || !head.closest('[data-f69]')) return;
      if (e.target.closest('button') && head.classList.contains('hx-px-head')) return;   /* Reset keeps working */
      toggle(head);
    });
    document.addEventListener('keydown', function (e) {
      var head = e.target.closest && e.target.closest('.hx-px-head,.hx-ks-head'); if (!head || e.target !== head || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault(); toggle(head);
    });
    var vp = $('app-viewport'), q = 0;
    if (vp) new MutationObserver(function () { if (!q) q = requestAnimationFrame(function () { q = 0; sync(); }); }).observe(vp, { childList: true, subtree: true });
    sync();
  })();
})();
