/* AURA OS — Premium Skin controller (UI only) */
(() => {
  'use strict';
  const root = document.documentElement;
  const LS = 'hx.px.v1';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const bt = (th, en, ja) => (typeof bsT === 'function' ? bsT(th, en, ja) : th);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const LIM = { gloss: [0, 150], glow: [0, 150], depth: [0, 150], barOpacity: [0, 100], barBlur: [0, 50], sat: [100, 200], aurora: [0, 100] };
  const UNIT = { gloss: '%', glow: '%', depth: '%', barOpacity: '%', barBlur: 'px', sat: '%', aurora: '%' };
  const DEF = { gloss: 100, glow: 100, depth: 100, barOpacity: 80, barBlur: 30, sat: 135, aurora: 100 };
  const PRESETS = {
    crystal: { gloss: 140, glow: 125, depth: 115, barOpacity: 30, barBlur: 10, sat: 150, aurora: 100, card: 14, cblur: 4 },
    satin:   { gloss: 100, glow: 100, depth: 100, barOpacity: 50, barBlur: 12, sat: 130, aurora: 100, card: 40, cblur: 8 },
    matte:   { gloss: 35,  glow: 55,  depth: 80,  barOpacity: 68, barBlur: 8,  sat: 110, aurora: 45,  card: 62, cblur: 10 }
  };
  const P = Object.assign({}, DEF);
  try {
    const s = JSON.parse(localStorage.getItem(LS) || '{}');
    Object.keys(LIM).forEach(k => { if (Number.isFinite(s[k])) P[k] = clamp(Math.round(s[k]), LIM[k][0], LIM[k][1]); });
  } catch (_) {}
  const save = () => { try { localStorage.setItem(LS, JSON.stringify(P)); } catch (_) {} };

  /* ---------- ค่าที่คำนวณแล้ว -> CSS variables ---------- */
  function apply() {
    const g = P.gloss / 100, gl = P.glow / 100, d = P.depth / 100, set = (k, v) => root.style.setProperty(k, v);
    set('--px-sh1', (0.075 * g).toFixed(3)); set('--px-sh1x', (0.11 * g).toFixed(3)); set('--px-sh2', (0.018 * g).toFixed(3));
    set('--px-hl', (0.11 * g).toFixed(3)); set('--px-hl2', (0.06 * g).toFixed(3)); set('--px-spot', (0.07 * g).toFixed(3));
    set('--px-art-hi', (0.2 * g).toFixed(3)); set('--px-pill-hi', (0.26 * g).toFixed(3));
    set('--px-bloom', (9 * gl).toFixed(1) + '%'); set('--px-bloomx', (14 * gl).toFixed(1) + '%');
    set('--px-edge', Math.min(60, 22 * gl).toFixed(1) + '%'); set('--px-glowpct', Math.min(100, 70 * gl).toFixed(1) + '%');
    set('--px-glowo', Math.min(1, 0.55 * gl).toFixed(2));
    set('--px-sh-a', Math.min(0.95, 0.5 * d).toFixed(3)); set('--px-sh-b', Math.min(0.8, 0.35 * d).toFixed(3));
    set('--px-sat', (P.sat / 100).toFixed(2)); set('--px-bar', P.barOpacity + '%'); set('--px-bar-blur', P.barBlur + 'px');
    set('--px-aurora', (P.aurora / 100).toFixed(2));
    root.classList.toggle('px-no-aurora', P.aurora === 0);
  }

  /* ---------- สไลเดอร์ไล่สีตามค่า (bipolar จากศูนย์เมื่อช่วงมีค่าลบ) ---------- */
  function fill(el) {
    if (!el || el.tagName !== 'INPUT' || el.type !== 'range') return;
    const mn = el.min === '' ? 0 : parseFloat(el.min), mx = el.max === '' ? 100 : parseFloat(el.max), v = parseFloat(el.value);
    if (![mn, mx, v].every(Number.isFinite) || mx === mn) return;
    const span = mx - mn, p = clamp((v - mn) / span * 100, 0, 100), z = (mn < 0 && mx > 0) ? (-mn / span * 100) : 0;
    el.style.setProperty('--f0', Math.min(z, p).toFixed(2) + '%');
    el.style.setProperty('--f1', Math.max(z, p).toFixed(2) + '%');
    el.__pxv = el.value;
  }
  const fillAll = () => document.querySelectorAll('input[type="range"]').forEach(fill);
  document.addEventListener('input', e => fill(e.target), true);
  document.addEventListener('change', e => fill(e.target), true);
  let raf = 0;
  const soon = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; fillAll(); }); };
  new MutationObserver(ms => { if (ms.some(m => m.addedNodes.length)) soon(); }).observe(document.body, { childList: true, subtree: true });
  setInterval(() => {                                  // ค่าที่สคริปต์อื่นตั้งให้ (ไม่มี event) เช่น มิเตอร์/พรีเซ็ต
    if (document.hidden) return;
    document.querySelectorAll('input[type="range"]').forEach(el => { if (el.__pxv !== el.value) fill(el); });
  }, 800);

  /* ---------- แสงเรืองตามเมาส์บนการ์ด (เฉพาะเมาส์) ---------- */
  if (window.matchMedia && matchMedia('(hover:hover) and (pointer:fine)').matches) {
    let last = null, ev = null, r2 = 0;
    const reset = el => { if (el) { el.style.removeProperty('--mx'); el.style.removeProperty('--my'); } };
    document.addEventListener('pointermove', e => {
      if (e.pointerType === 'touch') return;
      ev = e;
      if (!r2) r2 = requestAnimationFrame(() => {
        r2 = 0;
        const t = ev && ev.target && ev.target.closest ? ev.target.closest('.aura-card') : null;
        if (t !== last) { reset(last); last = t; }
        if (!t) return;
        const b = t.getBoundingClientRect();
        t.style.setProperty('--mx', (ev.clientX - b.left).toFixed(0) + 'px');
        t.style.setProperty('--my', (ev.clientY - b.top).toFixed(0) + 'px');
      });
    }, { passive: true });
    document.addEventListener('pointerleave', () => { reset(last); last = null; }, true);
  }

  /* ---------- แผงปรับค่า ---------- */
  const T = {
    title: ['สไตล์พรีเมียม (Premium Skin)', 'Premium Skin', 'プレミアムスキン'],
    desc: ['ปรับความมัน แสงเรืองขอบ เงา และกระจกของแถบหัว แถบเมนู มินิเพลเยอร์ และการ์ดทั้งหมด', 'Tune gloss, edge glow, depth and glass of the header, nav bar, mini player and every card', 'ヘッダー・ナビ・ミニプレーヤー・全カードの光沢、縁の光、奥行き、ガラス感を調整します'],
    reset: ['รีเซ็ต', 'Reset', 'リセット'],
    crystal: ['คริสตัล', 'Crystal', 'クリスタル'], satin: ['ซาติน', 'Satin', 'サテン'], matte: ['แมต', 'Matte', 'マット'],
    gloss: ['ความมัน (Gloss)', 'Gloss', '光沢'], glossS: ['ประกายสะท้อนบนผิวการ์ดและปุ่ม', 'Specular highlights on cards and buttons', 'カードやボタンの反射ハイライト'],
    glow: ['แสงเรืองขอบ', 'Edge glow', '縁の光'], glowS: ['ขอบเรืองสีเน้นของการ์ดที่ใช้งาน ปุ่ม และแถบ', 'Accent glow on active cards, buttons and bars', 'アクティブなカード・ボタン・バーのアクセント発光'],
    depth: ['ความลึกของเงา', 'Shadow depth', '影の深さ'], depthS: ['ยิ่งสูงการ์ดยิ่งลอยจากพื้น', 'Higher lifts cards off the surface', '高いほどカードが浮き上がります'],
    barOpacity: ['ความทึบของแถบ (หัว / เมนู / มินิเพลเยอร์)', 'Bar opacity (header / nav / mini player)', 'バーの不透明度（ヘッダー／ナビ／ミニプレーヤー）'], barOpacityS: ['ต่ำ = ใสเห็นเนื้อหาด้านหลัง', 'Lower = see-through', '低いほど透過します'],
    barBlur: ['ความเบลอกระจกของแถบ', 'Bar glass blur', 'バーのガラスぼかし'],
    sat: ['ความสดของกระจก', 'Glass saturation', 'ガラスの彩度'], satS: ['เพิ่มสีสันของสิ่งที่อยู่หลังกระจก', 'Boosts colour seen through the glass', 'ガラス越しの色を鮮やかにします'],
    aurora: ['พื้นหลังแสง Aurora', 'Aurora background', 'オーロラ背景'], auroraS: ['0 = ปิด (ประหยัดแบต) · ลดอัตโนมัติในธีม OLED และปิดใน E-Ink', '0 = off (saves battery) · auto-reduced in OLED, off in E-Ink', '0 = オフ（省電力）· OLEDでは自動で控えめ、E-Inkではオフ']
  };
  const tx = k => { const r = T[k]; return bt(r[0], r[1], r[2]); };

  function row(k) {
    const [mn, mx] = LIM[k], sub = T[k + 'S'] ? `<span class="micro-label" style="color:var(--text-secondary)">${esc(tx(k + 'S'))}</span>` : '';
    return `<label class="np-field">
      <span class="np-field-head"><span class="font-medium">${esc(tx(k))}</span><strong class="tnum" data-px-val="${k}">${P[k]}${UNIT[k]}</strong></span>
      <input type="range" class="hx-slider w-full" min="${mn}" max="${mx}" step="1" value="${P[k]}" data-px-key="${k}" oninput="pxSet('${k}', this.value)" aria-label="${esc(tx(k))}">
      ${sub}</label>`;
  }
  function card() {
    const chip = id => `<button type="button" onclick="pxPreset('${id}')" class="py-2 aura-ctrl aura-subsurface tnum micro-label font-semibold">${esc(tx(id))}</button>`;
    return `<div class="aura-card p-5 flex flex-col gap-3.5 hx-nofold" id="hx-px-card">
      <div class="hx-px-head flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0"><span class="text-xs font-semibold block">${esc(tx('title'))}</span><span class="micro-label" style="color:var(--text-secondary)">${esc(tx('desc'))}</span></div>
        <button type="button" onclick="pxReset()" class="px-3 py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold">${esc(tx('reset'))}</button>
      </div>
      <div class="grid grid-cols-3 gap-2" role="group">${chip('crystal')}${chip('satin')}${chip('matte')}</div>
      ${['gloss', 'glow', 'depth', 'barOpacity', 'barBlur', 'sat'].map(row).join('')}
    </div>`;
  }
  function syncPanel() {
    document.querySelectorAll('[data-px-key]').forEach(el => { const k = el.dataset.pxKey; if (P[k] !== undefined) { el.value = P[k]; fill(el); } });
    document.querySelectorAll('[data-px-val]').forEach(el => { const k = el.dataset.pxVal; if (P[k] !== undefined) el.textContent = P[k] + UNIT[k]; });
  }
  window.pxSet = (k, v) => {
    if (!LIM[k]) return;
    const n = Number(v); if (!Number.isFinite(n)) return;
    P[k] = clamp(Math.round(n), LIM[k][0], LIM[k][1]);
    apply(); save();
    const el = document.querySelector('[data-px-val="' + k + '"]'); if (el) el.textContent = P[k] + UNIT[k];
  };
  window.pxPreset = id => {
    const p = PRESETS[id]; if (!p) return;
    Object.keys(LIM).forEach(k => { if (p[k] !== undefined) P[k] = p[k]; });
    apply(); save(); syncPanel();
    if (typeof window.setUiLook === 'function') { window.setUiLook('opacity', p.card); if (p.cblur !== undefined) window.setUiLook('blur', p.cblur); }   // ความใส+เบลอของการ์ดตามพรีเซ็ต
  };
  window.pxReset = () => { Object.assign(P, DEF); apply(); save(); syncPanel(); };

  /* ฝังแผงไว้ใต้การ์ดธีมในหน้า ตั้งค่า > Theme & Appearance */
  const baseLook = window.renderUiLookControls;
  window.renderUiLookControls = function () { return card() + (typeof baseLook === 'function' ? baseLook.apply(this, arguments) : ''); };

  apply();
  fillAll();
})();
