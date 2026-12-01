/* · knob feedback while dragging + keyboard (arrow keys reuse each knob's own wheel handler) */
(function () {
  'use strict';
  document.addEventListener('pointerdown', function (e) {
    var k = e.target.closest && e.target.closest('.hx-knob'); if (!k) return;
    var c = k.closest('.hx-kcard'); if (c) c.classList.add('is-drag');
  });
  var off = function () { document.querySelectorAll('.hx-kcard.is-drag').forEach(function (c) { c.classList.remove('is-drag'); }); };
  window.addEventListener('pointerup', off); window.addEventListener('pointercancel', off); window.addEventListener('blur', off);
  document.addEventListener('keydown', function (e) {
    var k = e.target.closest && e.target.closest('.hx-knob'); if (!k) return;
    var dir = { ArrowUp: -1, ArrowRight: -1, ArrowDown: 1, ArrowLeft: 1 }[e.key]; if (!dir) return;
    e.preventDefault();
    k.dispatchEvent(new WheelEvent('wheel', { deltaY: dir, shiftKey: true, bubbles: true, cancelable: true }));
  });
})();
