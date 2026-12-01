/* SMOOTH: ลดภาระเธรดหลักตอนปรับค่า — ไม่แตะสายเสียง/อัลกอริทึม/ความละเอียดใด ๆ (คุณภาพเสียงเท่าเดิม)
 1) syncDsp: เรียกครั้งแรกทันที ที่เหลือในเฟรมเดียวกันรวมเป็นครั้งเดียว (trailing) + กันเรียกซ้อน
 2) ระหว่างลากสไลเดอร์: วาดภาพ (rAF) เหลือ ~30 fps ชั่วคราว คืน 60 fps ทันทีที่ปล่อย
 3) hxPerf: วัดเวลา syncDsp / long task เพื่อหาตัวการจริง */
(function () {
  'use strict';
  var O = window.requestAnimationFrame.bind(window), C = window.cancelAnimationFrame.bind(window);
  var perf = window.hxPerf = { sync: 0, coalesced: 0, maxMs: 0, avgMs: 0, long: 0, longMax: 0, drag: false,
    report: function () { return { syncRuns: this.sync, merged: this.coalesced, syncMaxMs: +this.maxMs.toFixed(2), syncAvgMs: +this.avgMs.toFixed(2), longTasks: this.long, longTaskMaxMs: Math.round(this.longMax) }; } };
  try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { perf.long++; if (e.duration > perf.longMax) perf.longMax = e.duration; }); }).observe({ entryTypes: ['longtask'] }); } catch (_) {}

  /* 2) drag-aware rAF */
  var drag = false, M = new Map(), U = 1e9;
  var isR = function (e) { var t = e.target; return t && t.tagName === 'INPUT' && t.type === 'range'; };
  window.addEventListener('pointerdown', function (e) { if (isR(e)) perf.drag = drag = true; }, true);
  ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'blur'].forEach(function (n) { window.addEventListener(n, function () { perf.drag = drag = false; }, true); });
  window.requestAnimationFrame = function (cb) {
    if (!drag) return O(cb);
    var id = ++U, skipped = false;                       /* per-request parity: every loop runs every 2nd frame, none starves */
    var step = function (t) { if (!skipped) { skipped = true; M.set(id, O(step)); return; } M.delete(id); cb(t); };
    M.set(id, O(step)); return id;
  };
  window.cancelAnimationFrame = function (id) { if (M.has(id)) { C(M.get(id)); M.delete(id); } else C(id); };

  /* 1) coalesced syncDsp (ติดตั้งหลังทุก wrapper โหลดครบ) */
  function install() {
    var h = window.hxAudio; if (!h || h.__r130 || typeof h.syncDsp !== 'function') return;
    var inner = h.syncDsp, running = false, pending = false, queued = 0, last = 0;
    function run(self) {
      running = true; var t0 = performance.now();
      try { return inner.call(self); }
      finally { running = false; var d = performance.now() - t0; perf.sync++; perf.avgMs += (d - perf.avgMs) / perf.sync; if (d > perf.maxMs) perf.maxMs = d; last = performance.now(); }
    }
    function flush() { queued = 0; if (!pending) return; pending = false; run(h); }
    h.syncDsp = function () {
      if (running) { pending = true; perf.coalesced++; if (!queued) queued = O(flush); return; }   /* re-entrant call: defer, never recurse */
      if (performance.now() - last > 14 && !queued) return run(this);                              /* first call: immediate */
      pending = true; perf.coalesced++; if (!queued) queued = O(flush);
    };
    h.__r130 = true;
  }
  function boot() { install(); }
  if (document.readyState === 'complete') setTimeout(boot, 0); else window.addEventListener('load', function () { setTimeout(boot, 0); });
})();
