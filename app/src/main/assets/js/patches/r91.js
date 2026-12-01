/* · regroup Theme & Appearance. The panel HTML is re-sorted before it is drawn, so nothing flashes and every card keeps its own handlers. */
(function () {
  'use strict';
  var LS = 'hx.grp91', tryF = function (f, d) { try { return f(); } catch (e) { return d; } };
  var T = function (a, b, c) { return typeof bsT === 'function' ? bsT(a, b, c) : a; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var store = tryF(function () { return JSON.parse(localStorage.getItem(LS) || 'null'); }, null) || { skin: 1, cover: 1 };   /* 1 = collapsed */
  var save = function () { tryF(function () { localStorage.setItem(LS, JSON.stringify(store)); }); };
  var ic = function (p) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>'; };
  var G = [
    { k: 'theme', i: '<circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 22a10 10 0 1 1 10-10c0 2.8-2.2 4-4.5 4H15a2 2 0 0 0-1.5 3.3c.6.8.3 2.7-1.5 2.7z"/>', t: ['ธีมและสี', 'Theme & colour', 'テーマとカラー'], d: ['ธีมวัสดุ สีเน้น ลายจุด', 'Materials, accent, dot grid', 'マテリアル・アクセント・ドット'] },
    { k: 'react', i: '<path d="M3 12h2.5l2-6 3.5 12 3-9 2 3H21"/>', t: ['ตอบสนองเพลง', 'Music reactive', '音楽連動'], d: ['สีตามปก เต้นตามเบส ความแรง', 'Cover colour, bass pulse, strength', 'ジャケット色・低音・強さ'] },
    { k: 'bg', i: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="1.6"/><path d="m21 15-4.5-4.5L8 19"/>', t: ['พื้นหลังและแสง', 'Background & light', '背景とライト'], d: ['ออโรร่า วอลเปเปอร์ ถนอมจอ OLED', 'Aurora, wallpaper, OLED dimming', 'オーロラ・壁紙・OLED保護'] },
    { k: 'skin', i: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4"/>', t: ['ความโปร่งใสและสกิน', 'Transparency & skin', '透明度とスキン'], d: ['ความทึบ เบลอ ความมัน แสงขอบ', 'Opacity, blur, gloss, edge glow', '不透明度・ぼかし・光沢'] },
    { k: 'cover', i: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M12 5a7 7 0 0 1 7 7"/>', t: ['ปุ่มและรูปปก', 'Knobs & artwork', 'ノブとジャケット'], d: ['สไตล์ปุ่มหมุน รูปปกเพลง ไอคอนแบรนด์', 'Knob style, cover art, brand icon', 'ノブ・ジャケット・アイコン'] },
    { k: 'misc', i: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>', t: ['อื่นๆ', 'Other', 'その他'], d: ['ตัวเลือกเพิ่มเติม', 'More options', 'その他の設定'] }
  ];
  function kindOf(h) {
    if (h.indexOf('id="hx-theme-card"') >= 0) return 'theme';
    if (h.indexOf('id="hx-r70-card"') >= 0) return 'react';
    if (h.indexOf('id="hx-au-card"') >= 0 || h.indexOf('triggerUploadWallpaper') >= 0 || h.indexOf('toggleOledIdleGuard') >= 0) return 'bg';
    if (h.indexOf('id="hx-px-card"') >= 0 || h.indexOf('resetUiLook') >= 0) return 'skin';
    if (h.indexOf('id="hx-knobstyle-card"') >= 0 || /triggerUploadCoverArt|requestCoverArtChange|triggerUploadHeaderAvatar/.test(h)) return 'cover';
    return 'misc';
  }
  var li = function () { var l = window.__LANG || 'th'; return l === 'ja' ? 2 : l === 'en' ? 1 : 0; };
  function chip(k) {
    return tryF(function () {
      if (k === 'theme') { var t = THEME_LIST.find(function (x) { return x.id === state.theme; }); return t ? String(t.name).replace(/^\d+\.\s*/, '') : ''; }
      if (k === 'react') { var n = (window.hxCoverOn && window.hxCoverOn() ? 1 : 0) + (window.hxReactOn && window.hxReactOn() ? 1 : 0); return n ? n + '/2 ON' : 'OFF'; }
      if (k === 'bg') { var A = window.hxAurora; return A ? A.name(A.state.mode) : ''; }
      if (k === 'skin') { var p = getComputedStyle(document.documentElement).getPropertyValue('--ui-pct').trim(); return p ? T('ทึบ ', 'Opacity ', '不透明 ') + p : ''; }
      return '';
    }, '') || '';
  }
  window.hxGrpRefresh = function () { document.querySelectorAll('.hx-grp-chip[data-chip]').forEach(function (e) { e.textContent = chip(e.getAttribute('data-chip')); }); };
  function setOpen(el, open) {
    el.setAttribute('data-open', open ? '1' : '0');
    var b = el.querySelector('.hx-grp-head'); if (b) b.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  window.hxGrpToggle = function (k) {
    var el = document.querySelector('.hx-grp[data-g="' + k + '"]'); if (!el) return;
    var open = el.getAttribute('data-open') !== '1'; setOpen(el, open); store[k] = open ? 0 : 1; save();
    if (open) setTimeout(function () { window.dispatchEvent(new Event('resize')); }, 380);
  };
  window.hxGrpAll = function (open) {
    document.querySelectorAll('.hx-grp').forEach(function (el) { setOpen(el, open); store[el.getAttribute('data-g')] = open ? 0 : 1; }); save();
    if (open) setTimeout(function () { window.dispatchEvent(new Event('resize')); }, 380);
  };
  function regroup(html) {
    var tpl = document.createElement('template'); tpl.innerHTML = html;
    var items = []; [].forEach.call(tpl.content.children, function (n) { if (n.matches('.aura-card')) items.push(n); else [].forEach.call(n.children, function (c) { items.push(c); }); });
    if (items.length < 3) return html;
    var buckets = {}; items.forEach(function (n) { var k = kindOf(n.outerHTML); (buckets[k] = buckets[k] || []).push(n); });
    var L = li(), out = document.createElement('div'); out.className = 'hx-grps';
    var used = G.filter(function (g) { return buckets[g.k]; });
    out.innerHTML = '<div class="hx-grp-bar"><span>' + used.length + ' ' + esc(T('หมวด · แตะหัวข้อเพื่อหุบ/เปิด', 'sections · tap a header to fold', 'セクション・見出しで開閉')) + '</span><div>' +
      '<button type="button" onclick="hxGrpAll(false)">' + esc(T('หุบทั้งหมด', 'Collapse all', 'すべて閉じる')) + '</button>' +
      '<button type="button" onclick="hxGrpAll(true)">' + esc(T('เปิดทั้งหมด', 'Expand all', 'すべて開く')) + '</button></div></div>';
    used.forEach(function (g) {
      var open = !store[g.k], el = document.createElement('div');
      el.className = 'hx-grp aura-card hx-nofold'; el.setAttribute('data-g', g.k); el.setAttribute('data-open', open ? '1' : '0');
      el.innerHTML = '<button type="button" class="hx-grp-head" aria-expanded="' + open + '" aria-controls="hx-grp-b-' + g.k + '" onclick="hxGrpToggle(\'' + g.k + '\')">' +
        '<span class="hx-grp-ic">' + ic(g.i) + '</span><span class="hx-grp-tx"><b>' + esc(g.t[L]) + '</b><small>' + esc(g.d[L]) + '</small></span>' +
        '<span class="hx-grp-chip" data-chip="' + g.k + '">' + esc(chip(g.k)) + '</span><span class="hx-grp-chev" aria-hidden="true"></span></button>' +
        '<div class="hx-grp-body" id="hx-grp-b-' + g.k + '"><div class="hx-grp-inner"></div></div>';
      var inner = el.querySelector('.hx-grp-inner'); buckets[g.k].forEach(function (n) { inner.appendChild(n); });
      out.appendChild(el);
    });
    return out.outerHTML;
  }
  /* keep the older per-card folders (Premium Skin / Knob style) from folding inside a section */
  document.addEventListener('click', function (e) { var h = e.target.closest && e.target.closest('.hx-grp .hx-px-head,.hx-grp .hx-ks-head'); if (h && !(e.target.closest('button'))) e.stopImmediatePropagation(); }, true);
  document.addEventListener('keydown', function (e) { var h = e.target.closest && e.target.closest('.hx-grp .hx-px-head,.hx-grp .hx-ks-head'); if (h && e.target === h) e.stopImmediatePropagation(); }, true);
  function unfold() { document.querySelectorAll('.hx-grp .hx-f69c').forEach(function (c) { c.classList.remove('hx-f69c'); }); }
  var vp = document.getElementById('app-viewport'), q = 0;
  if (vp) new MutationObserver(function () { if (!q) q = requestAnimationFrame(function () { q = 0; unfold(); }); }).observe(vp, { childList: true, subtree: true });
  document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('.hx-grp-inner')) setTimeout(window.hxGrpRefresh, 80); });
  var base = typeof renderSettingsVisualsPanel === 'function' ? renderSettingsVisualsPanel : null;
  if (base) window.renderSettingsVisualsPanel = function () { var html = base.apply(this, arguments); try { return regroup(html); } catch (e) { console.warn('', e); return html; } };
  setTimeout(unfold, 50);
})();
