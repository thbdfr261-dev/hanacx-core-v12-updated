/* =====================================================================
 AURA OS — Preset Browser (premium compact UI)
 Now-Playing strip + หมวดแบบ chip เลื่อนข้าง + ค้นหา + รายการเลื่อนในกรอบ
 ใช้ applySoundLabPreset / hxDelPreset เดิมทั้งหมด ไม่แตะลอจิกเสียง
 ===================================================================== */
(() => {
  'use strict';
  if (window.hxPresetPanel) return;
  const CATS = [['all', 'ทั้งหมด'], ['ref', 'Reference'], ['vocal', 'Vocal'], ['genre', 'Genre'], ['spatial', 'Spatial'], ['util', 'Utility'], ['lab', 'Lab'], ['user', 'ของฉัน']];
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const css = `
.hxp-wrap{display:flex;flex-direction:column;gap:7px}
.hxp-now{position:relative;padding:11px 13px;border-radius:14px;border:1px solid color-mix(in srgb,var(--accent) 38%,transparent);background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 14%,transparent),transparent 70%)}
.hxp-now-k{font-size:9.5px;letter-spacing:.16em;font-weight:700;color:var(--accent);opacity:.9}
.hxp-now-n{font-size:15px;font-weight:700;line-height:1.25;margin-top:2px}
.hxp-now-b{font-size:10px;letter-spacing:.08em;opacity:.65;margin-top:1px}
.hxp-det{margin-top:7px;border-top:1px solid color-mix(in srgb,currentColor 12%,transparent);padding-top:5px}.hxp-det>summary{cursor:pointer;font-size:10.5px;font-weight:700;color:var(--accent);list-style:none}.hxp-det>summary::-webkit-details-marker{display:none}
.hxp-now-d{font-size:11.5px;line-height:1.45;opacity:.78;margin-top:6px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.hxp-search{width:100%;padding:5px 10px;border-radius:10px;font-size:11px;outline:none;background:color-mix(in srgb,currentColor 6%,transparent);border:1px solid color-mix(in srgb,currentColor 12%,transparent);color:inherit}
.hxp-search:focus{border-color:var(--accent)}
.hxp-chips{display:flex;gap:5px;overflow-x:auto;scrollbar-width:none;padding:1px 0}
.hxp-chips::-webkit-scrollbar{display:none}
.hxp-chip{flex:0 0 auto;padding:3px 9px;border-radius:999px;font-size:10px;font-weight:600;letter-spacing:.02em;border:1px solid color-mix(in srgb,currentColor 16%,transparent);background:transparent;color:inherit;opacity:.72;transition:opacity .16s,border-color .16s,background .16s}
.hxp-chip[aria-pressed="true"]{opacity:1;border-color:var(--accent);color:var(--accent);background:color-mix(in srgb,var(--accent) 13%,transparent)}
.hxp-chip i{font-style:normal;opacity:.55;margin-left:4px;font-variant-numeric:tabular-nums}
.hxp-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;max-height:230px;overflow-y:auto;overscroll-behavior:contain;padding:2px;scrollbar-width:thin}
@media(min-width:640px){.hxp-list{grid-template-columns:repeat(3,minmax(0,1fr))}}
.hxp-item{position:relative}
.hxp-card{width:100%;text-align:left;padding:6px 9px;border-radius:10px;border:1px solid color-mix(in srgb,currentColor 11%,transparent);background:color-mix(in srgb,currentColor 4%,transparent);color:inherit;transition:border-color .16s,background .16s,transform .12s}
.hxp-card:active{transform:scale(.98)}
.hxp-card[aria-current="true"]{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent)}
.hxp-nm{display:block;font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-right:10px}
.hxp-bd{display:block;font-size:8.5px;letter-spacing:.05em;opacity:.55;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hxp-dot{position:absolute;top:8px;right:9px;width:5px;height:5px;border-radius:50%;background:var(--accent);box-shadow:0 0 8px var(--accent)}
.hxp-del{position:absolute;bottom:4px;right:7px;font-size:12px;opacity:.6;background:none;border:0;color:inherit}
.hxp-tg{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:inherit;background:none;border:0;min-width:0;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent;
  /* whole header strip (left edge, top edge and up to the Save button) is the tap target, not just the word */
  flex:1 1 auto;align-self:stretch;margin:-16px 0 -8px -16px;padding:16px 8px 8px 16px;min-height:44px}
.hxp-tg svg{flex:0 0 auto;transition:transform .2s}
.hxp-tg[aria-expanded="false"] svg{transform:rotate(-90deg)}
.hxp-tg .hxp-n{font-size:10px;opacity:.5;font-variant-numeric:tabular-nums}
.hxp-tg .hxp-cur{font-size:10.5px;font-weight:500;opacity:.6;max-width:120px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hxp-tg[aria-expanded="true"] .hxp-cur{display:none}
.hxp-empty{padding:18px;text-align:center;font-size:12px;opacity:.6}`;
  if (typeof document !== 'undefined' && !document.getElementById('hx-preset-ui-css')) {
    const st = document.createElement('style'); st.id = 'hx-preset-ui-css'; st.textContent = css; document.head.appendChild(st);
  }

  const catOf = n => {
    const u = (typeof userPresets === 'object' && userPresets && userPresets[n]);
    if (u) return 'user';
    return (SOUND_LAB_PRESETS[n] && SOUND_LAB_PRESETS[n].cat) || 'other';
  };

  window.hxPresetFilter = () => {
    const c = window.__hxPC || 'all', q = (window.__hxPQ || '').trim().toLowerCase();
    let n = 0;
    document.querySelectorAll('.hxp-item').forEach(el => {
      const ok = (c === 'all' || el.dataset.c === c) && (!q || el.dataset.s.indexOf(q) > -1);
      el.style.display = ok ? '' : 'none'; if (ok) n++;
    });
    document.querySelectorAll('.hxp-chip').forEach(b => b.setAttribute('aria-pressed', b.dataset.c === c ? 'true' : 'false'));
    const e = document.getElementById('hxp-empty'); if (e) e.style.display = n ? 'none' : '';
  };
  window.hxSetPresetCat = c => { window.__hxPC = c; window.hxPresetFilter(); };

  window.hxPIsOpen = () => { try { return localStorage.getItem('hxPresetOpen') !== '0'; } catch (e) { return true; } };
  window.hxTogglePresets = () => {
    const o = !window.hxPIsOpen();
    try { localStorage.setItem('hxPresetOpen', o ? '1' : '0'); } catch (e) {}
    const w = document.getElementById('hxp-wrap'); if (w) w.style.display = o ? '' : 'none';
    const b = document.getElementById('hxp-toggle'); if (b) b.setAttribute('aria-expanded', o ? 'true' : 'false');
  };
  window.hxPHead = () => `<button type="button" id="hxp-toggle" class="hxp-tg" aria-expanded="${window.hxPIsOpen() ? 'true' : 'false'}" onclick="hxTogglePresets()" title="หุบ/ขยาย Presets">
    <span>Presets</span><span class="hxp-cur">· ${esc(state.activePreset)}</span></button>`;

  window.hxPresetPanel = () => {
    const names = Object.keys(SOUND_LAB_PRESETS), act = state.activePreset;
    if (!window.__hxPC) window.__hxPC = (names.includes(act) && catOf(act) !== 'other') ? catOf(act) : 'all';
    const c = window.__hxPC, q = (window.__hxPQ || '').trim().toLowerCase();
    const counts = { all: names.length };
    names.forEach(n => { const k = catOf(n); counts[k] = (counts[k] || 0) + 1; });
    if (c !== 'all' && !counts[c]) window.__hxPC = 'all';
    const cc = window.__hxPC;
    const cur = SOUND_LAB_PRESETS[act];
    const now = `<div class="hxp-now"><div class="hxp-now-k">ACTIVE PRESET</div><div class="hxp-now-n">${esc(act)}</div>`
      + (cur && cur.badge ? `<div class="hxp-now-b">${esc(cur.badge)}</div>` : '')
      + (cur && cur.desc ? `<div class="hxp-now-d">${esc(cur.desc)}</div>` : '')
      + (cur && cur.guard ? `<div class="hxp-now-b" style="color:var(--accent);opacity:.9">● ${esc(cur.guard)}</div>` : '')
      + (() => { const f = cur && cur.fx; if (!f || !f.dsp) return ''; const t = [], n = ((f.deq && f.deq.bands) || []).filter(b => b.on).length;
          t.push(cur.loudnessMatch ? 'Loudness Match' : 'Raw gain'); if (f.dsp.crossfeedOn) t.push('Crossfeed ' + f.dsp.crossfeedLevelDb + ' dB'); if (n) t.push('Dynamic EQ ×' + n);
          if (f.dsp.loudAutoOn) t.push('LUFS ' + f.dsp.loudTarget); if (f.dsp.roomBleed) t.push('Room Bleed ' + f.dsp.roomBleed + '%'); if (f.dsp.vBassAmount) t.push('Virtual Bass ' + f.dsp.vBassAmount + '%');
          return `<div class="hxp-now-b" style="opacity:.75;margin-top:3px">${t.map(esc).join(' · ')}</div>`; })()
      + (() => { const h = window.hxPresetCard ? window.hxPresetCard(act) : ''; return h ? `<details class="hxp-det" ${window.__hxpDetOpen ? 'open' : ''} ontoggle="window.__hxpDetOpen=this.open"><summary>รายละเอียดพรีเซ็ต ▾</summary>${h}</details>` : ''; })() + `</div>`;
    const chips = CATS.filter(x => counts[x[0]]).map(x =>
      `<button type="button" class="hxp-chip" data-c="${x[0]}" aria-pressed="${cc === x[0]}" onclick="hxSetPresetCat('${x[0]}')">${x[1]}<i>${counts[x[0]]}</i></button>`).join('');
    const items = names.map(n => {
      const p = SOUND_LAB_PRESETS[n] || {}, k = catOf(n), on = act === n;
      const hay = (n + ' ' + (p.badge || '') + ' ' + (p.desc || '')).toLowerCase();
      const show = (cc === 'all' || k === cc) && (!q || hay.indexOf(q) > -1);
      return `<div class="hxp-item" data-c="${k}" data-s="${esc(hay)}" style="${show ? '' : 'display:none'}">
        <button type="button" class="hxp-card" ${on ? 'aria-current="true"' : ''} data-pn="${esc(n)}" onclick="applySoundLabPreset(this.dataset.pn)" title="${esc(p.desc || '')}">
          <span class="hxp-nm">${esc(n)}</span><span class="hxp-bd">${esc(p.badge || (k === 'user' ? 'CUSTOM' : ''))}</span>
        </button>${on ? '<span class="hxp-dot"></span>' : ''}
        ${k === 'user' ? `<button type="button" class="hxp-del" data-pn="${esc(n)}" onclick="hxDelPreset(this.dataset.pn)" title="ลบพรีเซ็ต">×</button>` : ''}
      </div>`;
    }).join('');
    return `<div class="hxp-wrap" id="hxp-wrap" style="${window.hxPIsOpen() ? '' : 'display:none'}">
      <input type="search" class="hxp-search" placeholder="ค้นหาพรีเซ็ต เช่น vocal, bass, เกม…" value="${esc(window.__hxPQ || '')}" oninput="window.__hxPQ=this.value;hxPresetFilter()">
      <div class="hxp-chips">${chips}</div>
      <div class="hxp-list">${items}<div id="hxp-empty" class="hxp-empty" style="display:none;grid-column:1/-1">ไม่พบพรีเซ็ตที่ตรงกัน</div></div>
    </div>`;
  };
})();
