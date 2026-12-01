(function () {
  'use strict';
  var root = document.documentElement, nav = document.getElementById('main-nav');
  if (!nav) return;
  var rail = window.matchMedia('(min-width:1024px) and (min-height:320px), (min-width:641px) and (max-height:520px)');
  var lastY = Math.max(0, window.pageYOffset || 0), acc = 0, hidden = false, queued = false;
  function set(h) {
    if (h && rail.matches) h = false;
    if (h === hidden) return;
    hidden = h; root.classList.toggle('hx-nav-away', h);
  }
  function frame() {
    queued = false;
    var b = document.body, y = Math.max(0, window.pageYOffset || 0), dy = y - lastY;
    lastY = y;
    if (b.classList.contains('hx-overlay-open') || b.classList.contains('hx-scroll-locked') || Math.abs(dy) < 1) return;
    acc = ((dy > 0) === (acc > 0)) ? acc + dy : dy;
    var max = root.scrollHeight - window.innerHeight;
    if (y <= 24 || y >= max - 4) set(false);      /* top or end of page: show */
    else if (acc > 12) set(true);                  /* scrolling down: hide */
    else if (acc < -8) set(false);                 /* scrolling up: show */
  }
  window.addEventListener('scroll', function () { if (!queued) { queued = true; requestAnimationFrame(frame); } }, { passive: true });
  var sw = window.switchTab;
  if (typeof sw === 'function') window.switchTab = function () { set(false); return sw.apply(this, arguments); };
  nav.addEventListener('focusin', function () { set(false); });
  if (rail.addEventListener) rail.addEventListener('change', function () { set(false); });
})();
