/* ตัวตรวจ: ถ้าข้อความสั้น (<=32 ตัวอักษร) ถูกตัดเป็นหลายบรรทัด -> ใส่ .hx-nw ให้เอง (ครอบคลุมทุกแท็บ/ทุกการ์ดที่เรนเดอร์ใหม่) */
(() => {
  'use strict';
  const SEL = 'span,button,label,b,strong,small,a,i,em';
  function wrapped(el) {
    if (el.children.length) return false;
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt || txt.length > 32) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.whiteSpace === 'nowrap') return false;
    const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) * 1.3);
    const h = el.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    return h > lh * 1.45 || el.getClientRects().length > 1;
  }
  function scan(root) {
    try {
      (root || document.body).querySelectorAll(SEL).forEach(el => {
        if (el.classList.contains('hx-nw') || el.closest('#hx-stem-body, .hx-stem-card')) return;
        if (wrapped(el)) el.classList.add('hx-nw');
      });
    } catch (e) { console.warn('[AURA nowrap]', e); }
  }
  let timer = 0;
  const soon = () => { if (timer) return; timer = setTimeout(() => { timer = 0; scan(); }, 120); };
  function init() {
    scan();
    new MutationObserver(ms => { if (ms.some(m => m.type === 'characterData' || [...m.addedNodes].some(n => n.nodeType === 1 || n.nodeType === 3))) soon(); })
      .observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', soon);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.AURA_NOWRAP = { scan };
})();
