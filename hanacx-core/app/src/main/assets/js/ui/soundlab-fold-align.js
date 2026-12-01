/* AURA OS — Sound Lab fold + align (ไม่แตะ DSP / ไม่ย้าย node: ใช้ class + CSS ซ่อน) */
(() => {
  'use strict';
  const LS = 'aura.fold.v2';
  let store = {};
  try { const s = JSON.parse(localStorage.getItem(LS) || '{}'); if (s && typeof s === 'object') store = s; } catch (_) {}
  const save = () => { try { localStorage.setItem(LS, JSON.stringify(store)); } catch (_) {} };
  /* ค่าเริ่มต้น = หุบ: 1/ไม่มีค่า = หุบ, 0 = ผู้ใช้เปิดไว้เอง */
  const isCol = k => store[k] !== 0;

  const vpEl = () => document.getElementById('app-viewport');
  const clean = t => String(t || '').replace(/\s+/g, ' ').trim();
  const hasState = () => typeof state !== 'undefined' && state;
  const mode = () => (hasState() && state.labMode) || 'quick';
  /* หน้า Settings > Theme & Appearance ใช้ระบบหุบ/เปิดเดียวกัน */
  const isSettings = () => hasState() && state.currentTab === 'settings' && state.settingsSubPage === 'visuals';
  const isDsp = () => hasState() && state.currentTab === 'dsp';

  /* ชื่อการ์ดที่ไม่มีหัวเรื่องของตัวเอง */
  const TITLES = [
    [/NEURAL INSIGHT/i, 'Neural Insight · คำแนะนำเสียง'],
    [/Input[\s\S]*Float32[\s\S]*DSP Worker/i, 'Signal Flow · สายประมวลผล'],
    [/Bass Gain[\s\S]*Mid[\s\S]*Treble/i, 'Tone Controls · Bass / Mid / Treble'],
    [/A\/B|Gain-Match/i, 'A/B Compare · เทียบต้นฉบับ'],
    [/Bass[\s\S]*Vocal Clarity[\s\S]*Stereo Width/i, 'Quick Knobs · ปุ่มลัด'],
    [/Album Cover Art[\s\S]*Header Avatar/i, 'รูปปกเพลง & ไอคอนแบรนด์']
  ];
  const TITLE_SEL = 'h1,h2,h3,h4,.font-semibold,.font-bold';

  function isHeaderRow(el) {
    if (!el || el.nodeType !== 1) return false;
    if (/\bgrid\b/.test(el.className) || el.tagName === 'CANVAS') return false;
    if (el.querySelector('input,canvas,select,textarea,[id^="val-"]')) return false;
    if (el.children.length > 4) return false;
    if (clean(el.textContent).length > 320) return false;
    return !!el.querySelector(TITLE_SEL) || el.id === 'cf-head' || /\bcf-head\b/.test(el.className);
  }
  function headTitle(head) {
    const t = head.querySelector('h1,h2,h3,h4') || head.querySelector('.font-semibold,.font-bold');
    return clean((t || head).textContent).slice(0, 60);
  }
  function synthTitle(el) {
    const txt = clean(el.textContent);
    for (const [re, name] of TITLES) if (re.test(txt)) return name;
    const c = el.previousSibling; if (c && c.nodeType === 8) return clean(c.data).slice(0, 50);
    return txt.slice(0, 28) || 'ส่วนควบคุม';
  }
  const keyOf = (title, seen) => { const st = isSettings(), base = st ? title.replace(/^\d+\.\s*/, '').replace(/\s*\(.*$/, '') : title; const k = (st ? 'visuals' : mode()) + '|' + base; seen[k] = (seen[k] || 0) + 1; return seen[k] > 1 ? k + '#' + seen[k] : k; };

  function mkBtn(label) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'hx-fold-btn'; b.setAttribute('aria-label', 'หุบ/เปิด ' + label);
    return b;
  }
  function setCollapsed(host, on) {
    host.classList.toggle('hx-collapsed', !!on);
    const hd = host.querySelector(':scope > .hx-ch-head');
    if (hd) { hd.setAttribute('role', 'button'); hd.tabIndex = 0; hd.setAttribute('aria-expanded', on ? 'false' : 'true'); }
    const bar = host.querySelector(':scope > .hx-bar .hx-bar-hint');
    if (bar) bar.textContent = on ? 'แตะเพื่อเปิด' : '';
  }
  function placeChevron(card) {
    const head = card.querySelector(':scope > .hx-ch-head'), b = card.querySelector(':scope > .hx-fold-btn');
    if (!head || !b || head.classList.contains('hx-bar')) return;
    b.style.top = (head.offsetTop + Math.max(0, (Math.min(head.offsetHeight, 40) - 22) / 2)) + 'px';
    b.style.left = (head.offsetLeft + 2) + 'px';
  }

  function enhanceCard(card, seen) {
    let head = card.firstElementChild, title, hasBar = false;
    if (isSettings() && head && head.matches && head.matches('span.font-semibold,span.font-bold,h3,h4')) { title = clean(head.textContent).slice(0, 60); head.classList.add('hx-ch-head'); }
    else if (isHeaderRow(head)) { title = headTitle(head); head.classList.add('hx-ch-head'); }
    else {
      title = synthTitle(card); hasBar = true;
      head = document.createElement('div'); head.className = 'hx-ch-head hx-bar';
      head.innerHTML = '<span class="hx-bar-title"></span><span class="hx-bar-hint"></span>';
      head.firstChild.textContent = title;
      card.insertBefore(head, card.firstChild);
    }
    const key = keyOf(title, seen);
    card.classList.add('hx-fold-card'); card.dataset.hxFold = key;
    const btn = mkBtn(title);
    if (hasBar) { head.insertBefore(btn, head.firstChild); head.style.position = 'relative'; btn.style.left = '2px'; btn.style.top = '50%'; btn.style.marginTop = '-11px'; }
    else card.appendChild(btn);
    setCollapsed(card, isCol(key));
    if (!hasBar) placeChevron(card);
  }

  function enhanceGroup(grid, seen) {
    const title = synthTitle(grid), key = keyOf(title, seen);
    const wrap = document.createElement('div'); wrap.className = 'hx-group hx-fold-card'; wrap.dataset.hxFold = key;
    const bar = document.createElement('div'); bar.className = 'hx-ch-head hx-bar aura-card';
    bar.innerHTML = '<span class="hx-bar-title"></span><span class="hx-bar-hint"></span>'; bar.firstChild.textContent = title;
    bar.insertBefore(mkBtn(title), bar.firstChild);
    grid.parentNode.insertBefore(wrap, grid); wrap.appendChild(bar); wrap.appendChild(grid);
    setCollapsed(wrap, isCol(key));
  }

  /* การ์ดระดับบนสุด (ไม่ซ้อนในการ์ดอื่น ไม่ใช่ปุ่ม/nav) */
  function topCards(vp) {
    return [...vp.querySelectorAll('.aura-card')].filter(c =>
      c.tagName !== 'BUTTON' && c.tagName !== 'NAV' && !c.classList.contains('hx-bar') &&
      !c.parentElement.closest('.aura-card') && !c.closest('.hx-bar') && !c.closest('.hx-nofold'));
  }

  function alignControls(vp) {
    vp.querySelectorAll('button').forEach(b => {
      if (b.classList.contains('hx-fold-btn') || b.closest('nav')) return;
      const t = clean(b.textContent);
      if (/^(ON|OFF|ACTIVE)$/i.test(t) || /:\s*(ON|OFF)$/i.test(t)) b.classList.add('hx-tgl');
    });
    vp.querySelectorAll('input[type=range]').forEach(inp => {
      const p = inp.previousElementSibling;
      if (!p || p.tagName !== 'DIV' || p.children.length < 2 || p.classList.contains('hx-row')) return;
      const last = p.lastElementChild;
      if (!last || !/\btnum\b|^B$/.test(last.className + ' ' + last.tagName) || last.querySelector('input,button')) return;
      p.classList.add('hx-row'); last.classList.add('hx-val');
    });
  }

  function foldBar(vp) {
    const nav = vp.querySelector('nav.hx-soundlab-mode-grid, nav'); if (!nav) return;
    if (nav.parentElement.querySelector(':scope > .hx-foldall')) return;
    const d = document.createElement('div'); d.className = 'hx-foldall';
    d.innerHTML = '<span class="hx-foldall-lbl">แตะหัวการ์ดเพื่อหุบ/เปิด</span><button type="button" data-hx-all="close">หุบทั้งหมด</button><button type="button" data-hx-all="open">เปิดทั้งหมด</button>';
    nav.insertAdjacentElement('afterend', d);
  }

  let busy = false;
  function enhance() {
    if (busy) return; const vp = vpEl();
    if (!vp || !hasState() || !(isDsp() || isSettings())) return;
    busy = true;
    try {
      /* ล้างการ์ดที่หัวหาย (ถูก re-render ทับ) แล้วทำใหม่ */
      vp.querySelectorAll('.hx-fold-card').forEach(c => {
        if (c.classList.contains('hx-group')) return;
        if (!c.querySelector(':scope > .hx-ch-head')) { c.classList.remove('hx-fold-card', 'hx-collapsed'); delete c.dataset.hxFold; c.querySelectorAll(':scope > .hx-fold-btn').forEach(x => x.remove()); }
      });
      const seen = {}; vp.querySelectorAll('.hx-fold-card').forEach(c => { if (c.dataset.hxFold) seen[c.dataset.hxFold.split('#')[0]] = (seen[c.dataset.hxFold.split('#')[0]] || 0) + 1; });
      const cards = topCards(vp), doneGroups = new Set();
      cards.forEach(card => {
        if (card.dataset.hxFold) { placeChevron(card); return; }
        const par = card.parentElement;
        if (par && par !== vp && /\bgrid\b/.test(par.className) && [...par.children].every(k => k.classList.contains('aura-card'))) {
          const noHead = [...par.children].every(k => !isHeaderRow(k.firstElementChild));
          if (noHead) { if (!doneGroups.has(par) && !par.parentElement.classList.contains('hx-group')) { doneGroups.add(par); enhanceGroup(par, seen); } return; }
          if (!isHeaderRow(card.firstElementChild)) return;
        }
        enhanceCard(card, seen);
      });
      if (isDsp()) { alignControls(vp); foldBar(vp); }
    } catch (e) { console.warn('[AURA fold]', e); }
    busy = false;
    if (obs) obs.takeRecords();
  }

  function redrawSoon() { [60, 260].forEach(ms => setTimeout(() => window.dispatchEvent(new Event('resize')), ms)); }
  function toggle(host) {
    const key = host.dataset.hxFold, on = !host.classList.contains('hx-collapsed');
    setCollapsed(host, on); store[key] = on ? 1 : 0; save();
    if (!on) { host.querySelectorAll('.hx-fold-card').forEach(() => {}); const card = host; if (card.querySelector(':scope > .hx-ch-head')) placeChevron(card); redrawSoon(); }
  }
  function setAll(on) {
    const vp = vpEl(); if (!vp) return;
    vp.querySelectorAll('.hx-fold-card').forEach(h => { setCollapsed(h, on); store[h.dataset.hxFold] = on ? 1 : 0; });
    save(); if (!on) { vp.querySelectorAll('.hx-fold-card').forEach(c => placeChevron(c)); redrawSoon(); }
  }

  /* ---------- events (ผูกครั้งเดียวที่ #app-viewport) ---------- */
  function bind() {
    const vp = vpEl(); if (!vp || vp.dataset.hxFoldBound) return; vp.dataset.hxFoldBound = '1';
    vp.addEventListener('click', e => {
      const all = e.target.closest('[data-hx-all]');
      if (all) { setAll(all.dataset.hxAll === 'close'); return; }
      const fb = e.target.closest('.hx-fold-btn');
      if (fb && vp.contains(fb)) { const h0 = fb.closest('.hx-fold-card'); if (h0) { e.preventDefault(); toggle(h0); } return; }
      const head = e.target.closest('.hx-ch-head'); if (!head || !vp.contains(head)) return;
      const inter = e.target.closest('button,a,input,select,textarea,label,summary,canvas,[onclick]');
      if (inter && inter !== head && head.contains(inter) && !inter.classList.contains('hx-fold-btn')) return;
      const host = head.classList.contains('hx-bar') && head.parentElement.classList.contains('hx-group') ? head.parentElement : head.closest('.hx-fold-card');
      if (host) toggle(host);
    });
    vp.addEventListener('keydown', e => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('hx-ch-head')) { e.preventDefault(); const h = e.target.closest('.hx-fold-card'); if (h) toggle(h); }
    });
  }

  let obs = null, timer = 0;
  function schedule() { if (timer) return; timer = setTimeout(() => { timer = 0; bind(); enhance(); }, 60); }
  function init() {
    const vp = vpEl(); if (!vp) return;
    bind();
    obs = new MutationObserver(ms => { if (ms.some(m => [...m.addedNodes].some(n => n.nodeType === 1))) schedule(); });
    obs.observe(vp, { childList: true, subtree: true });
    if (typeof renderApp === 'function') {
      const base = renderApp;
      renderApp = function () { const r = base.apply(this, arguments); bind(); enhance(); return r; };
    }
    enhance();
  }
  window.AURA_FOLD = { enhance, setAll, store };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
