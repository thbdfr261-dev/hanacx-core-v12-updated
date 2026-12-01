(function () {
  'use strict';
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var canAnim = !reduce && typeof Element.prototype.animate === 'function';
  var EASE = 'cubic-bezier(.22,1,.36,1)';
  var $ = function (id) { return document.getElementById(id); };
  var raf = function (fn) { var q = 0; return function () { if (!q) q = requestAnimationFrame(function () { q = 0; fn(); }); }; };

  /* 1 · bottom-nav pill slides between tabs */
  var nav = $('main-nav'), grid = nav && nav.firstElementChild, pill = null;
  function activeBtn() { return grid && (grid.querySelector(':scope > button.aura-accent-pill') || grid.querySelector(':scope > button[aria-current="page"]')); }
  function place() {
    var b = activeBtn(); if (!b || !pill) return;
    var w = b.offsetWidth, h = b.offsetHeight; if (!w || !h) return;
    pill.style.width = w + 'px'; pill.style.height = h + 'px';
    pill.style.transform = 'translate3d(' + b.offsetLeft + 'px,' + b.offsetTop + 'px,0)';
    nav.classList.add('hx-pill-on');
  }
  if (grid) {
    pill = document.createElement('div'); pill.id = 'hx-nav-pill'; pill.setAttribute('aria-hidden', 'true');
    grid.appendChild(pill);
    pill.style.transition = 'none'; place();
    var sched = raf(place);
    new MutationObserver(sched).observe(grid, { attributes: true, attributeFilter: ['class'], subtree: true });
    window.addEventListener('resize', sched);
    if (window.ResizeObserver) new ResizeObserver(sched).observe(grid);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(sched);
    setTimeout(function () { pill.style.transition = ''; place(); }, 1200);   /* no slide while the page is still settling */
  }

  /* 2 · overlays ease in when their "hidden" class is removed */
  var fade = [{ opacity: 0 }, { opacity: 1 }];
  var rise = function (y, s) { return [{ opacity: 0, transform: 'translateY(' + y + 'px) scale(' + s + ')' }, { opacity: 1, transform: 'none' }]; };
  var SPECS = [
    ['now-playing-drawer', rise(34, .985), 380], ['np-backdrop', fade, 260],
    ['hx-bottom-sheet', rise(46, 1), 340], ['hx-bottom-sheet-backdrop', fade, 240],
    ['np-tools-menu', rise(-6, .93), 220],
    ['preset-json-modal', fade, 220], ['save-preset-modal', fade, 220], ['scan-folder-modal', fade, 220]
  ];
  if (canAnim) SPECS.forEach(function (sp) {
    var el = $(sp[0]); if (!el) return;
    var was = el.classList.contains('hidden');
    new MutationObserver(function () {
      var h = el.classList.contains('hidden');
      if (was && !h) { try { el.animate(sp[1], { duration: sp[2], easing: EASE }); } catch (e) {} }
      was = h;
    }).observe(el, { attributes: true, attributeFilter: ['class'] });
  });

  /* 3 · content staggers in when the tab / sub-page / lab mode changes (not on every re-render) */
  var vp = $('app-viewport');
  function st() { return typeof state !== 'undefined' && state ? state : null; }
  function viewKey() { var s = st(); return s ? [s.currentTab, s.settingsSubPage || '', s.labMode || ''].join('|') : ''; }
  function tabIdx() { var b = activeBtn(); return b ? Array.prototype.indexOf.call(grid.children, b) : 0; }
  function depth() { var s = st(); return s && s.settingsSubPage ? 1 : 0; }
  var lastKey = viewKey(), lastIdx = tabIdx(), lastDepth = depth();
  function stagger(dir) {
    var host = vp.children.length === 1 ? vp.firstElementChild : vp, kids = host.children;
    for (var i = 0, n = Math.min(kids.length, 8); i < n; i++) {
      try {
        kids[i].animate([{ opacity: 0, transform: 'translate3d(' + (dir * 16) + 'px,10px,0)' }, { opacity: 1, transform: 'none' }],
          { duration: 420, delay: i * 40, easing: EASE, fill: 'backwards' });
      } catch (e) {}
    }
  }
  if (canAnim && vp) new MutationObserver(raf(function () {
    var k = viewKey(); if (k === lastKey) return;
    var idx = tabIdx(), d = depth();
    var dir = idx !== lastIdx ? (idx > lastIdx ? 1 : -1) : (d !== lastDepth ? (d > lastDepth ? 1 : -1) : 0);
    lastKey = k; lastIdx = idx; lastDepth = d; stagger(dir);
  })).observe(vp, { childList: true });
})();
