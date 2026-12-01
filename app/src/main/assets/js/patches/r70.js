(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var root = document.documentElement;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var canAnim = !reduce && typeof Element.prototype.animate === 'function';
  var clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };
  var tryF = function (f) { try { return f(); } catch (e) {} };
  var LS = 'hx.r70', S = { cov: false, react: true, inten: 70 };  /* cover theme starts OFF; set it later in Theme & Appearance */
  tryF(function () { var j = JSON.parse(localStorage.getItem(LS) || 'null'); if (j) { S.cov = j.cov === true && j.v === 79; S.react = j.react !== false; S.inten = clamp(+j.inten || 70, 0, 100); } });
  var save = function () { tryF(function () { localStorage.setItem(LS, JSON.stringify({ cov: S.cov, react: S.react, inten: S.inten, v: 79 })); }); };
  window.hxCoverOn = function () { return S.cov; };

  /* ---------- 3 · cover colour -> whole app ---------- */
  var amb = document.createElement('div'); amb.id = 'hx-ambient'; amb.setAttribute('aria-hidden', 'true'); document.body.appendChild(amb);
  var cur = { r: 128, g: 128, b: 128, a: 0 }, tgt = { r: 128, g: 128, b: 128, a: 0 }, lerpRaf = 0, srcKey = '';
  function hsl2rgb(h, s, l) { var a = s * Math.min(l, 1 - l), f = function (n) { var k = (n + h * 12) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); }; return [f(0) * 255, f(8) * 255, f(4) * 255]; }
  function sample(img) {
    var c = document.createElement('canvas'); c.width = c.height = 24;
    var d = window.hxCoverPixels(img); if (!d) throw 0;
    var r = 0, g = 0, b = 0, n = 0;
    for (var i = 0; i < d.length; i += 4) {
      var mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]), sat = mx - mn, k = 0.2 + (sat / 40) * (sat / 40) + (mx > 40 && mx < 235 ? 1 : 0);
      r += d[i] * k; g += d[i + 1] * k; b += d[i + 2] * k; n += k;
    }
    r /= n; g /= n; b /= n;
    var mx2 = Math.max(r, g, b) / 255, mn2 = Math.min(r, g, b) / 255, l = (mx2 + mn2) / 2, dl = mx2 - mn2, s = dl === 0 ? 0 : dl / (1 - Math.abs(2 * l - 1)), h = 0;
    if (dl) { if (mx2 === r / 255) h = ((g - b) / 255 / dl + (g < b ? 6 : 0)); else if (mx2 === g / 255) h = (b - r) / 255 / dl + 2; else h = (r - g) / 255 / dl + 4; h /= 6; }
    s = s < .1 ? s : clamp(s * 1.15, .5, .92); l = clamp(l, .5, .66);
    return hsl2rgb(h, s, l);
  }
  function validImg(id) { var im = $(id); return im && im.getAttribute('src') && !im.classList.contains('hidden') && im.complete && im.naturalWidth ? im : null; }
  function setVars() {
    root.style.setProperty('--cov', 'rgb(' + (cur.r | 0) + ' ' + (cur.g | 0) + ' ' + (cur.b | 0) + ')');
    root.style.setProperty('--cov-rgb', (cur.r | 0) + ' ' + (cur.g | 0) + ' ' + (cur.b | 0));
    root.style.setProperty('--cov-a', cur.a.toFixed(3));
  }
  function glide() {
    lerpRaf = 0; var k = .09, done = true;
    ['r', 'g', 'b', 'a'].forEach(function (p) { var dlt = tgt[p] - cur[p]; if (Math.abs(dlt) > (p === 'a' ? .004 : .4)) { cur[p] += dlt * k; done = false; } else cur[p] = tgt[p]; });
    setVars(); root.classList.toggle('hx-cov-on', cur.a > .01);
    if (!done) lerpRaf = requestAnimationFrame(glide);
  }
  function retint() {
    var im = validImg('mini-cover-img') || validImg('np-cover-img');
    var key = S.cov && im ? (im.currentSrc || im.src) : '';
    if (key === srcKey) return; srcKey = key;
    if (!key) tgt.a = 0;
    else { var c = tryF(function () { return sample(im); }); if (c) { tgt.r = c[0]; tgt.g = c[1]; tgt.b = c[2]; if (cur.a < .01) { cur.r = c[0]; cur.g = c[1]; cur.b = c[2]; } tgt.a = 1; } else tgt.a = 0; }
    if (!lerpRaf) lerpRaf = requestAnimationFrame(glide);
  }
  ['mini-cover-img', 'np-cover-img'].forEach(function (id) {
    var im = $(id); if (!im) return; im.addEventListener('load', retint);
    new MutationObserver(retint).observe(im, { attributes: true, attributeFilter: ['src', 'class'] });
  });
  setInterval(retint, 1500); retint();
  window.addEventListener('hx-cover-ready', function () { srcKey = '\0'; retint(); });
  window.hxReactOn = function () { return S.react; };
  window.hxPulseInten = function () { return S.inten / 100; };

  /* ---------- 2 · UI breathes with the music ---------- */
  var bass = 0, kick = 0, avg = 0, pk = 0, lastBeat = 0, lastT = 0, miniBox = null, npBox = null;
  var HB = window.hxBeat = { bass: 0, kick: 0 };
  function band(f, lo, hi) {
    var n = f.length, ny = tryF(function () { return hxAudio.postAnalyser.context.sampleRate / 2; }) || 24000, a = Math.max(1, Math.floor(lo / ny * n)), z = Math.max(a + 1, Math.ceil(hi / ny * n)), s = 0;
    for (var i = a; i < z && i < n; i++) s += f[i]; return s / (z - a) / 255;
  }
  function react(now) {
    requestAnimationFrame(react);
    if (now - lastT < 32 || document.hidden) return; lastT = now;
    var on = S.react && !reduce, playing = tryF(function () { return state.isPlaying && hxAudio.ready && hxAudio.postFft; });
    var I = S.inten / 100;
    if (on && playing) {
      var f = hxAudio.postFft, b0 = band(f, 35, 160);
      pk = Math.max(b0, pk * .996);                         /* adaptive peak: quiet and loud tracks both pulse */
      var b = clamp(b0 / Math.max(pk, .22), 0, 1); b = b * b;
      bass += (b - bass) * (b > bass ? .7 : .16);
      var flux = b - avg; avg += (b - avg) * .08;
      if (flux > .16 && b > .35 && now - lastBeat > 170) { kick = 1; lastBeat = now; }
    } else { bass *= .88; pk *= .98; }
    kick *= .82; if (kick < .01) kick = 0;
    HB.bass = bass; HB.kick = kick;
    var covA = cur.a, o = covA * clamp(.5 + .5 * bass * I * 1.4 + kick * .25 * I, 0, 1);
    amb.style.opacity = o.toFixed(3);
    amb.style.transform = kick || bass > .05 ? 'scale(' + (1 + (kick * .035 + bass * .02) * I).toFixed(4) + ')' : '';
    miniBox = miniBox && miniBox.isConnected ? miniBox : tryF(function () { return $('mini-cover-img').parentElement; });
    npBox = npBox && npBox.isConnected ? npBox : document.querySelector('#now-playing-drawer .hx-np-cover');
    var sc = (kick * .07 + bass * .025) * I;
    var covMo = typeof window.hxCoverMotionOn === 'function' ? window.hxCoverMotionOn() : true;  /* Motion OFF = every cover stays still */
    if (miniBox) { miniBox.style.scale = covMo && sc > .002 ? (1 + sc).toFixed(4) : ''; miniBox.style.filter = covMo && sc > .002 ? 'brightness(' + (1 + sc * 1.6).toFixed(3) + ')' : ''; }
    if (npBox) npBox.style.scale = covMo && sc > .002 ? (1 + sc * .45).toFixed(4) : '';
  }
  requestAnimationFrame(react);

  /* ---------- 5 · cover flies between mini player and Now Playing ---------- */
  var fly = { el: null, anim: null, hide: [] };
  function endFly() {
    if (fly.anim) tryF(function () { fly.anim.cancel(); }); if (fly.el) fly.el.remove();
    fly.hide.forEach(function (e) { e.style.visibility = ''; }); fly = { el: null, anim: null, hide: [] };
  }
  function miniInfo() {
    var mp = $('mini-player'), im = validImg('mini-cover-img'); if (!mp || mp.classList.contains('hidden') || !im) return null;
    var r = im.parentElement.getBoundingClientRect(); if (r.width < 10 || r.bottom < 0 || r.top > innerHeight) return null;
    return { rect: r, src: im.currentSrc || im.src, radius: getComputedStyle(im.parentElement).borderRadius, box: im.parentElement };
  }
  function launch(src, a, b, ra, rb, hide, after) {
    endFly();
    var el = document.createElement('div'); el.className = 'hx-fly'; el.style.backgroundImage = 'url("' + src.replace(/"/g, '%22') + '")'; document.body.appendChild(el);
    var px = function (r, rad) { return { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: rad }; };
    hide.forEach(function (e) { e.style.visibility = 'hidden'; });
    var an = el.animate([px(a, ra), px(b, rb)], { duration: 470, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'forwards' });
    fly = { el: el, anim: an, hide: hide };
    an.onfinish = function () { var h = hide; endFly(); if (after) after(h); };
  }
  var baseOpen = window.openNowPlayingDrawer, baseClose = window.closeNowPlayingDrawer;
  if (canAnim && baseOpen && baseClose) {
    window.openNowPlayingDrawer = function () {
      var from = miniInfo(), r = baseOpen.apply(this, arguments);
      tryF(function () {
        var box = document.querySelector('#now-playing-drawer .hx-np-cover'); if (!from || !box) return;
        var t = box.getBoundingClientRect(); if (t.width < 10) return;
        launch(from.src, from.rect, t, from.radius, getComputedStyle(box).borderRadius, [box, from.box]);
      });
      return r;
    };
    window.closeNowPlayingDrawer = function () {
      var dr = $('now-playing-drawer'), info = null;
      if (dr && !dr.classList.contains('hidden')) tryF(function () {
        var m = miniInfo(), box = dr.querySelector('.hx-np-cover'); if (!m || !box) return;
        var t = box.getBoundingClientRect(); if (t.width < 10) return; info = { m: m, box: box, t: t, rad: getComputedStyle(box).borderRadius };
      });
      var r = baseClose.apply(this, arguments);
      if (info) tryF(function () {
        launch(info.m.src, info.t, info.m.box.getBoundingClientRect(), info.rad, info.m.radius, [info.box, info.m.box], function (h) {
          h[1].animate([{ scale: 1.1 }, { scale: 1 }], { duration: 260, easing: 'cubic-bezier(.34,1.5,.64,1)' });
        });
      });
      return r;
    };
  }

  /* ---------- settings card (Theme & Appearance) ---------- */
  var bt = function (th, en, ja) { return typeof bsT === 'function' ? bsT(th, en, ja) : th; };
  function card() {
    var sw = function (id, on, label) { return '<button type="button" class="h70-sw" id="' + id + '" role="switch" aria-checked="' + on + '" aria-label="' + label + '" onclick="hxR70Toggle(\'' + id + '\')"><i></i></button>'; };
    var t1 = bt('ธีมสีตามปกอัลบั้ม', 'Cover theme', 'ジャケット連動テーマ'), t2 = bt('UI ตอบสนองต่อเสียง', 'Audio-reactive UI', 'サウンド連動UI');
    return '<div class="aura-card p-5 flex flex-col gap-4 hx-nofold" id="hx-r70-card">' +
      '<div class="h70-row"><div><b>' + t1 + '</b><span>' + bt('แสงและไฮไลต์ทั้งแอปเปลี่ยนสีตามปกเพลงที่เล่น', 'App-wide glow and highlights follow the playing cover', 'ジャケットの色が全体の光とハイライトに反映') + '</span></div>' + sw('h70-cov', S.cov, t1) + '</div>' +
      '<div class="h70-row"><div><b>' + t2 + '</b><span>' + bt('แสงและปกเต้นตามเบส/จังหวะจริงจากเสียงที่เล่น', 'Glow and covers pulse with real bass and beats', '実際の低音とビートに合わせて発光・脈動') + '</span></div>' + sw('h70-react', S.react, t2) + '</div>' +
      '<label class="flex flex-col gap-1.5"><span class="h70-row"><b>' + bt('ความแรงของการเต้น', 'Pulse strength', '脈動の強さ') + '</b><strong class="tnum" id="h70-iv">' + S.inten + '%</strong></span>' +
      '<input type="range" class="hx-slider w-full" aria-label="Pulse strength" min="0" max="100" step="1" value="' + S.inten + '" oninput="hxR70Inten(this.value)"></label></div>';
  }
  window.hxR70Toggle = function (id) {
    if (id === 'h70-cov') S.cov = !S.cov; else S.react = !S.react; save();
    var b = $(id); if (b) b.setAttribute('aria-checked', String(id === 'h70-cov' ? S.cov : S.react));
    if (id === 'h70-cov') { srcKey = '\0'; retint(); try { window.dispatchEvent(new CustomEvent('hx-cov-change', { detail: S.cov })); } catch (e) {} }
  };
  window.hxR70Inten = function (v) { S.inten = clamp(+v || 0, 0, 100); var e = $('h70-iv'); if (e) e.textContent = S.inten + '%'; save(); };
  var baseLook = window.renderUiLookControls;
  window.renderUiLookControls = function () { return card() + (typeof baseLook === 'function' ? baseLook.apply(this, arguments) : ''); };
})();
