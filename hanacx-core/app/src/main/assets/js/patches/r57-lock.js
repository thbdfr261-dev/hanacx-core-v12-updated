/* · Graph lock (True PEQ Response): update in place, no renderApp => page no longer re-renders, folds or jumps */
(function () {
  'use strict';
  var T = function (a, b, c) { return typeof bsT === 'function' ? bsT(a, b, c) : a; };
  function paint() {
    var on = !!state.graphLocked;
    document.querySelectorAll('button[onclick="toggleScrollLock()"]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('aura-accent-pill', on); b.classList.toggle('aura-subsurface', !on);
      b.innerHTML = '<i data-lucide="' + (on ? 'lock' : 'unlock') + '" class="w-3 h-3"></i><span>' +
        (on ? T('ล็อคกราฟ: ON', 'Graph lock: ON', 'グラフロック: ON') : T('ล็อคกราฟ: OFF', 'Graph lock: OFF', 'グラフロック: OFF')) + '</span>';
      var card = b.closest('.aura-card'), h = card && card.querySelector('span.font-normal.hidden');
      if (h) h.textContent = on ? T('· ล็อคอยู่ แตะไม่ทำงาน', '· Locked: taps do nothing', '· ロック中: タップ無効')
                                : T('· ลากที่จุดได้อิสระ', '· Drag points freely', '· ポイントを自由にドラッグ');
    });
    var c = document.getElementById('lab-spectrum-canvas');
    if (c) { c.style.cursor = on ? 'not-allowed' : ''; c.style.outline = on ? '1px dashed rgba(245,158,11,.6)' : ''; }
    if (window.lucide && lucide.createIcons) lucide.createIcons();
  }
  window.toggleScrollLock = function () {
    window.setGraphLock(!state.graphLocked);
    showToast(state.graphLocked
      ? T('ล็อคกราฟแล้ว: แตะ/ลากบนกราฟจะไม่เปลี่ยนค่า EQ (เลื่อนหน้าจอได้ปกติ)', 'Graph locked: touching the graph will not change EQ values (the page still scrolls)', 'グラフをロックしました: タッチしてもEQ値は変わりません（画面はスクロール可）')
      : T('ปลดล็อคกราฟแล้ว: ลากจุด EQ ได้', 'Graph unlocked: you can drag EQ points', 'ロックを解除しました: EQポイントをドラッグできます'));
    paint();
  };
})();
