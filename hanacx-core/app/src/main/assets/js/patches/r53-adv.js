/* · slider fill (bipolar sliders fill from centre), tab fade, cover tint. UI only; no audio code touched */
(function () {
  'use strict';
  function fill(r) {
    var mn = +r.min || 0, mx = r.max === '' ? 100 : +r.max, v = +r.value;
    var p = function (x) { return mx > mn ? (x - mn) / (mx - mn) * 100 : 0; };
    var c = mn < 0 && mx > 0 ? p(0) : 0, t = p(v);
    var a = Math.min(c, t) + '%', b = Math.max(c, t) + '%';
    if (r.__hxa !== a || r.__hxb !== b) { r.__hxa = a; r.__hxb = b; r.style.setProperty('--hx-a', a); r.style.setProperty('--hx-b', b); }
  }
  function all() { document.querySelectorAll('input[type="range"].hx-slider').forEach(fill); }
  document.addEventListener('input', function (e) {
    var t = e.target; if (t && t.matches && t.matches('input[type="range"].hx-slider')) fill(t);
  }, true);
  var q = 0, vp = document.getElementById('app-viewport');
  if (vp) new MutationObserver(function () { if (!q) q = requestAnimationFrame(function () { q = 0; all(); }); }).observe(vp, { childList: true, subtree: true });
  setInterval(function () { if (!document.hidden) all(); }, 500);
  all();

  var sw = window.switchTab;
  if (typeof sw === 'function' && !sw.__hx53) {
    var w = function () {
      var v = document.getElementById('app-viewport');
      if (v) { v.classList.remove('hx53-swap'); void v.offsetWidth; v.classList.add('hx53-swap'); }
      return sw.apply(this, arguments);
    };
    w.__hx53 = 1; window.switchTab = w;
    if (vp) vp.addEventListener('animationend', function (e) { if (e.target === vp) vp.classList.remove('hx53-swap'); });
  }

  var img = document.getElementById('mini-cover-img'), mp = document.getElementById('mini-player');
  function tint() {
    if (!img || !mp) return;
    try {
      if (window.hxCoverOn && !window.hxCoverOn()) { mp.style.removeProperty('--hx-cov'); return; }
      if (!img.getAttribute('src') || img.classList.contains('hidden') || !img.complete || !img.naturalWidth) { mp.style.removeProperty('--hx-cov'); return; }
      var c = document.createElement('canvas'); c.width = c.height = 8;
      var x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 8, 8);
      var d = x.getImageData(0, 0, 8, 8).data, r = 0, g = 0, b = 0, n = 0;
      for (var i = 0; i < d.length; i += 4) {
        var s = Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]), k = 1 + s / 32;
        r += d[i] * k; g += d[i + 1] * k; b += d[i + 2] * k; n += k;
      }
      mp.style.setProperty('--hx-cov', 'rgb(' + (r / n | 0) + ' ' + (g / n | 0) + ' ' + (b / n | 0) + ')');
    } catch (e) { mp.style.removeProperty('--hx-cov'); }
  }
  if (img) {
    img.addEventListener('load', tint);
    new MutationObserver(tint).observe(img, { attributes: true, attributeFilter: ['src', 'class'] });
    window.addEventListener('hx-cov-change', tint);
    tint();
  }
})();
