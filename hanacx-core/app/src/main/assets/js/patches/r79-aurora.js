/* · Aurora 2.0 — ribbons + nebula + grain, audio reactive, palette crossfade. UI layer only: reads the analyser, never touches the audio graph. */
(function () {
  'use strict';
  if (window.hxAurora) return;
  var doc = document, root = doc.documentElement;
  var tryF = function (f, d) { try { return f(); } catch (e) { return d; } };
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var T = function (th, en, ja) { return typeof bsT === 'function' ? bsT(th, en, ja) : th; };
  var reduce = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var LS = 'hx.r79.au';

  /* ---------- palettes · default is NEUTRAL (no colour) until the user picks one ---------- */
  var PALS = {
    neutral:  { c: [[214, 218, 228], [168, 174, 190], [240, 241, 247]], k: .3,  n: ['ไม่มีสี', 'Neutral', 'ニュートラル'] },
    cover:    { c: null, k: 1, n: ['ตามปกเพลง', 'From cover', 'ジャケット'] },
    accent:   { c: null, k: 1, n: ['ตามสีเน้น', 'Accent', 'アクセント'] },
    northern: { c: [[64, 255, 170], [40, 190, 255], [176, 112, 255]], k: 1, n: ['แสงเหนือ', 'Northern', 'オーロラ'] },
    sunset:   { c: [[255, 142, 72], [255, 72, 142], [150, 92, 255]], k: 1, n: ['พระอาทิตย์ตก', 'Sunset', 'サンセット'] },
    ocean:    { c: [[40, 214, 255], [62, 122, 255], [40, 240, 200]], k: 1, n: ['มหาสมุทร', 'Ocean', 'オーシャン'] },
    rose:     { c: [[255, 112, 172], [200, 112, 255], [255, 172, 142]], k: 1, n: ['กุหลาบ', 'Rose', 'ローズ'] },
    ember:    { c: [[255, 172, 42], [255, 84, 62], [255, 212, 122]], k: 1, n: ['ถ่านไฟ', 'Ember', 'エンバー'] }
  };
  var ORDER = ['neutral', 'cover', 'accent', 'northern', 'sunset', 'ocean', 'rose', 'ember'];
  var S = { mode: 'neutral', speed: 55, react: true };
  tryF(function () {
    var j = JSON.parse(localStorage.getItem(LS) || 'null');
    if (j) { if (PALS[j.mode]) S.mode = j.mode; if (isFinite(j.speed)) S.speed = clamp(+j.speed, 10, 100); S.react = j.react !== false; }
  });
  var save = function () { tryF(function () { localStorage.setItem(LS, JSON.stringify(S)); }); };

  /* ---------- colour helpers ---------- */
  function hsl2rgb(h, s, l) { h = ((h % 360) + 360) % 360 / 360; var a = s * Math.min(l, 1 - l), f = function (n) { var k = (n + h * 12) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); }; return [f(0) * 255, f(8) * 255, f(4) * 255]; }
  function rgb2hsl(r, g, b) { r /= 255; g /= 255; b /= 255; var mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn, h = 0, s = 0; if (d) { s = d / (1 - Math.abs(2 * l - 1)); if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; } return [h, s, l]; }
  function parseCol(v) {
    v = (v || '').trim(); var m;
    if ((m = /^#([0-9a-f]{6})$/i.exec(v))) return [parseInt(m[1].substr(0, 2), 16), parseInt(m[1].substr(2, 2), 16), parseInt(m[1].substr(4, 2), 16)];
    if ((m = /^#([0-9a-f]{3})$/i.exec(v))) return [parseInt(m[1][0] + m[1][0], 16), parseInt(m[1][1] + m[1][1], 16), parseInt(m[1][2] + m[1][2], 16)];
    if ((m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/i.exec(v))) return [+m[1], +m[2], +m[3]];
    return null;
  }
  function accentPal() {
    var c = parseCol(tryF(function () { return getComputedStyle(root).getPropertyValue('--accent'); }, ''));
    if (!c) return null; var h = rgb2hsl(c[0], c[1], c[2]);
    if (h[1] < .14) return null;                      /* white / black / grey accent = nothing to tint with */
    var s = clamp(h[1], .62, 1);
    return [hsl2rgb(h[0], s, .6), hsl2rgb(h[0] + 42, s, .62), hsl2rgb(h[0] - 36, s, .64)];
  }
  var coverKey = '', coverCols = null, tiny = doc.createElement('canvas'); tiny.width = tiny.height = 24;
  var tctx = tiny.getContext('2d', { willReadFrequently: true });
  function validImg(id) { var im = doc.getElementById(id); return im && im.getAttribute('src') && !im.classList.contains('hidden') && im.complete && im.naturalWidth ? im : null; }
  function coverPal() {
    var im = validImg('mini-cover-img') || validImg('np-cover-img'); if (!im) { coverKey = ''; coverCols = null; return null; }
    var key = im.currentSrc || im.src; if (key === coverKey) return coverCols; coverKey = key;
    coverCols = tryF(function () {
      var d = window.hxCoverPixels(im); if (!d) return null;
      var bk = [], i, k;
      for (i = 0; i < 12; i++) bk.push({ w: 0, r: 0, g: 0, b: 0 });
      for (i = 0; i < d.length; i += 4) {
        var hh = rgb2hsl(d[i], d[i + 1], d[i + 2]), w = hh[1] * hh[1] * (1 - Math.abs(2 * hh[2] - 1)) + .0008;
        if (hh[2] < .1 || hh[2] > .92) continue;
        var b = bk[Math.floor(hh[0] / 30) % 12]; b.w += w; b.r += d[i] * w; b.g += d[i + 1] * w; b.b += d[i + 2] * w;
      }
      var ord = bk.map(function (b, n) { return { n: n, b: b }; }).filter(function (o) { return o.b.w > .004; }).sort(function (a, b) { return b.b.w - a.b.w; }), out = [];
      ord.forEach(function (o) { if (out.length < 3 && out.every(function (p) { var dk = Math.abs(p.n - o.n); return Math.min(dk, 12 - dk) >= 2; })) out.push(o); });
      var res = out.map(function (o) { var h = rgb2hsl(o.b.r / o.b.w, o.b.g / o.b.w, o.b.b / o.b.w); return hsl2rgb(h[0], clamp(h[1] * 1.1, .55, .95), clamp(h[2], .54, .68)); });
      if (!res.length) return null;
      var h0 = rgb2hsl(res[0][0], res[0][1], res[0][2])[0];
      while (res.length < 3) res.push(hsl2rgb(h0 + (res.length === 1 ? 42 : -36), .75, .62));
      return res;
    }, null);
    return coverCols;
  }
  var tgt = PALS.neutral.c, tgtK = PALS.neutral.k;
  function retarget() {                                   /* cheap to call; heavy colour reads happen here, not per frame */
    var m = S.mode, p = PALS[m] || PALS.neutral, c = m === 'cover' ? coverPal() : m === 'accent' ? accentPal() : p.c;
    if (!c) { tgt = PALS.neutral.c; tgtK = PALS.neutral.k; } else { tgt = c; tgtK = p.k; }
  }

  /* ---------- canvas layers ---------- */
  var cv = doc.createElement('canvas'); cv.id = 'hx-aurora'; cv.setAttribute('aria-hidden', 'true');
  var grain = doc.createElement('div'); grain.id = 'hx-aurora-grain'; grain.setAttribute('aria-hidden', 'true');
  doc.body.insertBefore(grain, doc.body.firstChild); doc.body.insertBefore(cv, doc.body.firstChild);
  var ctx = cv.getContext('2d', { alpha: true }), W = 0, H = 0;
  function resize() {
    var w = Math.max(60, Math.min(260, Math.round(innerWidth / 4))), h = Math.max(100, Math.min(420, Math.round(innerHeight / 4)));
    if (w !== W || h !== H) { W = cv.width = w; H = cv.height = h; if (!raf) tick(performance.now(), true); }
  }
  var spr = [0, 1, 2, 3].map(function () { var c = doc.createElement('canvas'); c.width = 1; c.height = 64; return { c: c, x: c.getContext('2d'), k: '' }; });
  function paintSprite(s, col) {
    var key = Math.round(col[0]) + ',' + Math.round(col[1]) + ',' + Math.round(col[2]); if (s.k === key) return; s.k = key;
    var g = s.x.createLinearGradient(0, 0, 0, 64);
    g.addColorStop(0, 'rgba(' + key + ',0)'); g.addColorStop(.5, 'rgba(' + key + ',.2)'); g.addColorStop(.8, 'rgba(' + key + ',.88)'); g.addColorStop(1, 'rgba(' + key + ',.1)');
    s.x.clearRect(0, 0, 1, 64); s.x.fillStyle = g; s.x.fillRect(0, 0, 1, 64);
  }
  var rgba = function (c, a) { return 'rgba(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ',' + clamp(a, 0, 1).toFixed(3) + ')'; };

  /* ---------- audio (read-only) ---------- */
  var bass = 0, mid = 0, hi = 0, kick = 0, avg = 0, lastBeat = 0;
  function bandE(f, lo, up) {
    var ny = tryF(function () { return hxAudio.postAnalyser.context.sampleRate / 2; }, 24000), n = f.length, a = Math.max(1, Math.floor(lo / ny * n)), z = Math.max(a + 1, Math.ceil(up / ny * n)), s = 0;
    for (var i = a; i < z && i < n; i++) s += f[i]; return s / (z - a) / 255;
  }
  function listen(now) {
    var f = S.react && !reduce ? tryF(function () { return state.isPlaying && hxAudio.ready && hxAudio.postFft; }) : null;
    if (f) {
      var b = bandE(f, 35, 160), m = bandE(f, 300, 2200), h = bandE(f, 2500, 9000);
      bass += (b - bass) * (b > bass ? .6 : .12); mid += (m - mid) * (m > mid ? .4 : .1); hi += (h - hi) * (h > hi ? .5 : .15);
      var flux = b - avg; avg += (b - avg) * .06;
      if (flux > .07 && b > .42 && now - lastBeat > 200) { kick = 1; lastBeat = now; }
    } else { bass *= .93; mid *= .93; hi *= .93; }
    kick *= .86; if (kick < .01) kick = 0;
  }

  /* ---------- scene ---------- */
  var cur = [[214, 218, 228], [168, 174, 190], [240, 241, 247]], curK = .5;
  var BL = [
    { a: .10, b: .07, p: 0.0, q: 1.3, r: .66, ci: 0, cx: .22, cy: .16, ax: .30, ay: .20, al: .30 },
    { a: .075, b: .11, p: 2.1, q: .4, r: .58, ci: 1, cx: .82, cy: .46, ax: .30, ay: .28, al: .26 },
    { a: .06, b: .085, p: 4.2, q: 2.6, r: .72, ci: 2, cx: .46, cy: .88, ax: .34, ay: .12, al: .24 }
  ];
  var RB = [
    { by: .13, ph: .3, f1: 4.6, f2: 9.7, s1: .42, s2: .66, hh: .22, ci: 0, al: .62 },
    { by: .30, ph: 2.4, f1: 3.7, f2: 8.1, s1: .33, s2: .52, hh: .24, ci: 1, al: .5 },
    { by: .50, ph: 4.9, f1: 5.4, f2: 12.3, s1: .5, s2: .72, hh: .2, ci: 2, al: .38 },
    { by: .86, ph: 1.7, f1: 3.1, f2: 7.3, s1: .28, s2: .46, hh: .2, ci: 0, al: .34 }
  ];
  var tt = 0;
  function draw() {
    var sp = .25 + S.speed / 100 * 1.35, k = curK * .8, boost = 1 + bass * .5 + kick * .2;
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1; ctx.clearRect(0, 0, W, H);
    var c0 = cur[0], c1 = cur[1], c2 = cur[2], g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, rgba(c0, .17 * k * boost)); g.addColorStop(.5, rgba(c1, .025 * k)); g.addColorStop(1, rgba(c2, .13 * k * boost));
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    var m = Math.min(W, H), i, j;
    for (i = 0; i < BL.length; i++) {
      var o = BL[i], x = W * (o.cx + o.ax * Math.sin(tt * o.a * sp * 6 + o.p)), y = H * (o.cy + o.ay * Math.sin(tt * o.b * sp * 6 + o.q));
      var r = (o.r + .1 * Math.sin(tt * .13 * sp * 6 + o.p)) * Math.max(W, H * .62) * (1 + bass * .2 + kick * .08), col = cur[o.ci];
      var rg = ctx.createRadialGradient(x, y, 0, x, y, r);
      rg.addColorStop(0, rgba(col, o.al * k * boost)); rg.addColorStop(.55, rgba(col, o.al * k * boost * .32)); rg.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
    }
    var shimmer = 1 + hi * .9, lift = 1 + mid * .6 + kick * .25;
    for (i = 0; i < RB.length; i++) {
      var rb = RB[i], s = spr[i]; paintSprite(s, cur[rb.ci]);
      var tr = tt * sp * 6, baseA = rb.al * k * (.55 + bass * .85 + kick * .3);
      for (j = 0; j < W; j++) {
        var u = j / W,
          yb = H * (rb.by + .055 * Math.sin(u * rb.f1 + tr * rb.s1 * .16 + rb.ph) + .03 * Math.sin(u * rb.f2 - tr * rb.s2 * .16 * shimmer + rb.ph * 1.7)),
          hh = H * rb.hh * (.62 + .38 * Math.sin(u * 3.1 + tr * rb.s1 * .1 + rb.ph * 2)) * lift,
          a = baseA * (.4 + .6 * (.5 + .5 * Math.sin(u * 7.7 + tr * rb.s2 * .2 + rb.ph)));
        if (a < .01) continue;
        ctx.globalAlpha = a; ctx.drawImage(s.c, 0, 0, 1, 64, j, yb - hh, 1.6, hh);
      }
    }
    ctx.globalAlpha = 1;
  }

  /* ---------- loop ---------- */
  var raf = 0, last = 0, gap = 33, cost = 0, idle = 0, dimmed = false, off = false;
  function npOpen() { var d = doc.getElementById('now-playing-drawer'); return !!(d && !d.classList.contains('hidden')) || !!(doc.getElementById('np-backdrop') && !doc.getElementById('np-backdrop').classList.contains('hidden')); }
  function isOff() {
    var th = root.getAttribute('data-theme');
    return th === 'eink' || root.classList.contains('px-no-aurora') || (doc.body && doc.body.getAttribute('data-oled-dimmed') === 'true') || npOpen();
  }
  function glide() {
    var t = tgt, tk = tgtK, moved = false;
    for (var i = 0; i < 3; i++) for (var c = 0; c < 3; c++) { var d = t[i][c] - cur[i][c]; if (Math.abs(d) > .4) { cur[i][c] += d * .06; moved = true; } else cur[i][c] = t[i][c]; }
    var dk = tk - curK; if (Math.abs(dk) > .004) { curK += dk * .06; moved = true; } else curK = tk;
    return moved;
  }
  function tick(now, force) {
    if (!force) { raf = requestAnimationFrame(tick); if (doc.hidden || now - last < gap) return; }
    var dt = last ? Math.min(100, now - last) : 33; last = now;
    off = isOff(); if (off && !force) return;
    var t0 = performance.now();
    listen(now); glide(); tt += dt / 1000 * (reduce ? 0 : 1); draw();
    cost += (performance.now() - t0 - cost) * .1;
    gap = cost > 10 ? 50 : 33;                           /* slow device → 20 fps */
  }
  function start() { if (!raf && !reduce) raf = requestAnimationFrame(tick); else if (reduce) tick(performance.now(), true); }
  window.addEventListener('resize', resize, { passive: true });
  doc.addEventListener('visibilitychange', function () { last = 0; });
  new MutationObserver(function () { if (reduce) { glide(); tick(performance.now(), true); } }).observe(root, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
  setInterval(function () { retarget(); if (reduce) { glide(); tick(performance.now(), true); } }, 600);
  ['mini-cover-img', 'np-cover-img'].forEach(function (id) { var im = doc.getElementById(id); if (im) im.addEventListener('load', function () { coverKey = '\0'; retarget(); }); });
  window.addEventListener('hx-cover-ready', function () { coverKey = '\0'; retarget(); });

  /* ---------- API for the settings card ---------- */
  function ui() { if (typeof window.hxAuSync === 'function') window.hxAuSync(); }
  window.hxAurora = {
    state: S, modes: ORDER, pals: PALS,
    name: function (k) { var n = PALS[k].n; return T(n[0], n[1], n[2]); },
    swatch: function (k) {
      var c = PALS[k].c || (k === 'accent' ? (accentPal() || PALS.neutral.c) : (coverCols || [[255, 120, 200], [120, 200, 255], [255, 210, 120]]));
      return c.map(function (v) { return 'rgb(' + (v[0] | 0) + ' ' + (v[1] | 0) + ' ' + (v[2] | 0) + ')'; });
    },
    set: function (m) { if (!PALS[m]) return; S.mode = m; coverKey = '\0'; save(); retarget(); ui(); if (reduce) { glide(); tick(performance.now(), true); } },
    speed: function (v) { S.speed = clamp(+v || 0, 10, 100); save(); },
    react: function (b) { S.react = !!b; save(); ui(); }
  };
  window.addEventListener('hx-cov-change', function (e) {
    var on = e && e.detail;
    if (on && S.mode === 'neutral') window.hxAurora.set('cover'); else if (!on && S.mode === 'cover') window.hxAurora.set('neutral');
    retarget();
  });
  resize(); retarget(); cur = tgt.map(function (a) { return a.slice(); }); curK = tgtK;
  tick(performance.now(), true); start();
})();
