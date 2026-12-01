/* AURA OS — Vocal tools card (Vocal & Clarity tab): Vocal Drive (harmonic saturation) + Doubler.
   DSP: AuraMaster worklet (master-stage-worklet.js) and natively include/hanacx/dsp/vocal.hpp.
   UI: foldable card + groups (<details>, remembered), ON/OFF pills, and two live graphs drawn from the same maths as the DSP:
   the Drive transfer curve (biased tanh, unit small-signal gain) and the Doubler stage (delay of each voice vs. stereo position). */
(() => {
  const LS = 'hx.vt.open', DEF = { card: true, drive: true, dbl: true }, LAST = {};
  const load = () => { try { return Object.assign({}, DEF, JSON.parse(localStorage.getItem(LS) || '{}')); } catch (_) { return Object.assign({}, DEF); } };
  const n2 = v => (Math.round(v * 100) / 100);

  /* ---- graphs ---- */
  const driveSvg = d => {
    const k = d.vocalDrive / 100, g = Math.pow(10, k), bias = 0.35 * d.vocalWarmth / 100, tb = Math.tanh(bias), s2 = 1 - tb * tb, mix = d.vocalMix / 100;
    const X = x => 10 + (x + 0.5) * 220, Y = y => 50 - Math.max(-0.62, Math.min(0.62, y)) * 80;
    let fwd = '', back = '', ticks = '';
    for (let i = 0; i < 80; i++) { const x = -0.5 + i / 79, yS = (Math.tanh(g * x + bias) - tb) / (g * s2), y = x + mix * (yS - x); fwd += (i ? 'L' : 'M') + n2(X(x)) + ' ' + n2(Y(y)); }
    for (let i = 79; i >= 0; i--) { const x = -0.5 + i / 79; back += 'L' + n2(X(x)) + ' ' + n2(Y(x)); }
    for (let i = 1; i < 8; i++) { const x = 10 + i * 27.5; ticks += `<line x1="${x}" y1="${i === 4 ? 10 : 48}" x2="${x}" y2="${i === 4 ? 90 : 52}" stroke="var(--border-hairline)"/>`; }
    return `<svg viewBox="0 0 240 100" class="w-full" style="height:98px" role="img" aria-label="Vocal Drive transfer curve">
      <defs><linearGradient id="vt-gd" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".34"/><stop offset="1" stop-color="var(--accent)" stop-opacity=".06"/></linearGradient></defs>
      <rect x="10" y="10" width="220" height="80" rx="10" fill="none" stroke="var(--border-hairline)"/>${ticks}<line x1="10" y1="50" x2="230" y2="50" stroke="var(--border-hairline)"/>
      <path d="${fwd}${back}Z" fill="url(#vt-gd)"/>
      <line x1="${X(-0.5)}" y1="${Y(-0.5)}" x2="${X(0.5)}" y2="${Y(0.5)}" stroke="var(--text-secondary)" stroke-dasharray="2 4" opacity=".5"/>
      <path d="${fwd}" fill="none" stroke="var(--accent)" stroke-width="7" opacity=".16" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="${fwd}" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="17" y="23" font-size="8" letter-spacing=".08em" fill="var(--text-secondary)">OUT</text><text x="223" y="85" font-size="8" letter-spacing=".08em" text-anchor="end" fill="var(--text-secondary)">IN</text>
      <text x="223" y="23" font-size="9.5" text-anchor="end" fill="var(--accent)" font-weight="700">+${n2(20 * k).toFixed(1)} dB</text></svg>`;
  };
  /* mono check: |1 + g(e^-jw tA + e^-jw tB)| over 180 Hz..7 kHz, g = 0.2 * amount (same law as the DSP, so the bound is -4.4 dB at amount 100 %) */
  const monoSvg = d => {
    const t = d.dblTime / 1000, a = d.dblAmount / 100, g = 0.2 * a, N = 120; let line = '', area = '', lo = 0;
    const X = f => 10 + Math.log(f / 180) / Math.log(7000 / 180) * 220, Y = db => 50 - Math.max(-7, Math.min(7, db)) * 5.4;
    for (let i = 0; i < N; i++) {
      const f = 180 * Math.pow(7000 / 180, i / (N - 1)), w = 2 * Math.PI * f, re = 1 + g * (Math.cos(w * 0.86 * t) + Math.cos(w * 1.14 * t)), im = -g * (Math.sin(w * 0.86 * t) + Math.sin(w * 1.14 * t));
      const db = 20 * Math.log10(Math.max(1e-6, Math.hypot(re, im))); lo = Math.min(lo, db); line += (i ? 'L' : 'M') + n2(X(f)) + ' ' + n2(Y(db)); area += (i ? 'L' : 'M') + n2(X(f)) + ' ' + n2(Y(db));
    }
    const lab = [200, 1000, 5000].map(f => `<text x="${n2(X(f))}" y="97" font-size="7.5" text-anchor="middle" fill="var(--text-secondary)">${f >= 1000 ? f / 1000 + 'k' : f}</text>`).join('');
    return `<svg viewBox="0 0 240 100" class="w-full" style="height:78px" role="img" aria-label="Doubler mono-sum response">
      <rect x="10" y="12" width="220" height="76" rx="10" fill="none" stroke="var(--border-hairline)"/><line x1="10" y1="50" x2="230" y2="50" stroke="var(--border-hairline)" stroke-dasharray="2 4"/>
      <path d="${area}L${n2(X(7000))} 50L${n2(X(180))} 50Z" fill="var(--accent)" opacity=".16"/><path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="17" y="24" font-size="8" letter-spacing=".08em" fill="var(--text-secondary)">MONO CHECK</text><text x="223" y="24" font-size="9.5" text-anchor="end" fill="var(--accent)" font-weight="700">${a > 0 ? (lo > -0.05 ? '0.0' : n2(lo).toFixed(1)) + ' dB' : '—'}</text>${lab}</svg>`;
  };
  const dblSvg = d => {
    const t = d.dblTime, a = d.dblAmount / 100, s = d.dblSpread / 100, mod = 2.5 * d.dblDepth / 100;
    const Y = ms => 16 + ms / 60 * 74, ax = 120 - 92 * s, bx = 120 + 92 * s, ta = 0.86 * t, tbm = 1.14 * t, r = 3 + 5 * a, op = 0.35 + 0.65 * a;
    const wob = (x, ms) => `<line x1="${n2(x)}" y1="${n2(Y(ms - mod))}" x2="${n2(x)}" y2="${n2(Y(ms + mod))}" stroke="var(--accent)" stroke-width="2" opacity=".45" stroke-linecap="round"/>`;
    return `<svg viewBox="0 0 240 100" class="w-full" style="height:92px" role="img" aria-label="Doubler: voice delays and stereo positions">
      <rect x="10" y="6" width="220" height="88" rx="8" fill="none" stroke="var(--border-hairline)"/>
      <line x1="120" y1="8" x2="120" y2="92" stroke="var(--border-hairline)"/>
      <line x1="120" y1="16" x2="${n2(ax)}" y2="${n2(Y(ta))}" stroke="var(--accent)" stroke-dasharray="2 3" opacity="${op}"/><line x1="120" y1="16" x2="${n2(bx)}" y2="${n2(Y(tbm))}" stroke="var(--accent)" stroke-dasharray="2 3" opacity="${op}"/>
      ${wob(ax, ta)}${wob(bx, tbm)}
      <circle cx="120" cy="16" r="5" fill="var(--text-secondary)"/><circle cx="${n2(ax)}" cy="${n2(Y(ta))}" r="${n2(r)}" fill="var(--accent)" opacity="${n2(op)}"/><circle cx="${n2(bx)}" cy="${n2(Y(tbm))}" r="${n2(r)}" fill="var(--accent)" opacity="${n2(op)}"/>
      <text x="18" y="18" font-size="9" fill="var(--text-secondary)">L</text><text x="222" y="18" font-size="9" text-anchor="end" fill="var(--text-secondary)">R</text>
      <text x="128" y="19" font-size="8.5" fill="var(--text-secondary)">dry</text>
      <text x="${n2(Math.max(ax + r + 3, 18))}" y="${n2(Y(ta) + 3)}" font-size="8.5" fill="var(--accent)">${n2(ta).toFixed(1)} ms</text>
      <text x="${n2(Math.min(bx - r - 3, 222))}" y="${n2(Y(tbm) + 3)}" font-size="8.5" text-anchor="end" fill="var(--accent)">${n2(tbm).toFixed(1)} ms</text></svg>`;
  };

  /* ---- live refresh (called from every slider) ---- */
  const PILL = { drive: ['vocalDrive', 'DRIVE'], dbl: ['dblAmount', 'DOUBLER'] };
  window.hxVtSum = () => {
    const d = state.dsp, $ = id => document.getElementById(id), on = d.vocalDrive > 0 || d.dblAmount > 0;
    const sum = $('vt-sum'); if (sum) { sum.textContent = on ? `DRIVE ${d.vocalDrive}% · DOUBLER ${d.dblAmount}%` : 'OFF'; sum.style.color = on ? 'var(--accent)' : 'var(--text-secondary)'; }
    Object.keys(PILL).forEach(g => { const p = $('vt-pill-' + g); if (p) { const v = d[PILL[g][0]] > 0; p.textContent = v ? 'ON' : 'OFF'; p.className = 'vt-pill ' + (v ? 'aura-accent-pill' : 'aura-subsurface'); } });
    const a = $('vt-g-drive'), b = $('vt-g-dbl'); if (a) a.innerHTML = driveSvg(d); if (b) b.innerHTML = dblSvg(d) + monoSvg(d);
    Object.keys(PILL).forEach(g => { const pn = $('vt-panel-' + g); if (pn) pn.classList.toggle('on', d[PILL[g][0]] > 0); });
  };
  const CHIPS = { 'Natural': { vocalDrive: 25, vocalWarmth: 30, vocalMix: 100, dblAmount: 0 },
    'Thick': { vocalDrive: 45, vocalWarmth: 40, vocalMix: 100, dblAmount: 20, dblTime: 22, dblDepth: 50, dblSpread: 80 },
    'Warm Tube': { vocalDrive: 55, vocalWarmth: 80, vocalMix: 90, dblAmount: 0 },
    'Wide Double': { vocalDrive: 20, vocalWarmth: 30, vocalMix: 100, dblAmount: 35, dblTime: 26, dblDepth: 60, dblSpread: 100 },
    'Off': { vocalDrive: 0, dblAmount: 0 } };
  window.hxVtChip = name => { const c = CHIPS[name]; if (!c) return; Object.keys(c).forEach(k => updateDspParam(k, c[k])); renderApp(); };
  window.hxVtToggle = (id, open) => { try { const o = load(); o[id] = !!open; localStorage.setItem(LS, JSON.stringify(o)); } catch (_) {} };
  window.hxVtPower = (g, ev) => {
    ev.preventDefault(); ev.stopPropagation();
    const k = PILL[g][0], d = state.dsp;
    if (d[k] > 0) { LAST[k] = d[k]; updateDspParam(k, 0); } else updateDspParam(k, LAST[k] || (g === 'drive' ? 40 : 25));
    renderApp();
  };

  if (!document.getElementById('vt-css')) {
    const st = document.createElement('style'); st.id = 'vt-css';
    st.textContent = '.vt-sum{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:10px;-webkit-tap-highlight-color:transparent}' +
      '.vt-sum::-webkit-details-marker{display:none}.vt-sum:active{opacity:.75}' +
      '.vt-panel{border-radius:16px;padding:13px 15px;background:linear-gradient(160deg,rgba(127,127,127,.09),rgba(127,127,127,.03));border:1px solid var(--border-hairline);transition:box-shadow .25s,border-color .25s}' +
      '.vt-panel.on{border-color:var(--accent);box-shadow:0 10px 30px -16px var(--accent),inset 0 1px 0 rgba(255,255,255,.06)}' +
      '.vt-panel[open]>div{animation:vtIn .24s ease both}@keyframes vtIn{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}' +
      '.vt-pill{border-radius:999px;padding:4px 14px;font-size:10px;font-weight:700;letter-spacing:.06em;cursor:pointer;border:0;transition:transform .12s}.vt-pill:active{transform:scale(.94)}' +
      '.vt-val{border-radius:999px;padding:1px 10px;background:var(--border-hairline);font-size:11px;letter-spacing:.01em}' +
      '.vt-chips{display:flex;gap:8px;overflow-x:auto;padding:2px 0 4px;scrollbar-width:none}.vt-chips::-webkit-scrollbar{display:none}' +
      '.vt-chip{flex:none;border-radius:999px;padding:6px 13px;font-size:11px;font-weight:600;border:1px solid var(--border-hairline);background:transparent;color:inherit;cursor:pointer;transition:transform .12s,border-color .2s}' +
      '.vt-chip:active{transform:scale(.95);border-color:var(--accent)}@media (prefers-reduced-motion:reduce){.vt-panel[open]>div,.vt-pill,.vt-chip{animation:none;transition:none}}';
    document.head.appendChild(st);
  }

  const base = renderProVocalSection;
  renderProVocalSection = function (d) {
    const o = load(), on = d.vocalDrive > 0 || d.dblAmount > 0;
    const sl = (k, label, min, max, step, unit, sub) => `
      <div class="flex flex-col gap-1">
        <div class="flex justify-between items-center text-xs"><span class="font-medium">${label}</span><span id="vt-v-${k}" class="tnum font-semibold vt-val">${d[k]}${unit}</span></div>
        <input type="range" min="${min}" max="${max}" step="${step}" value="${d[k]}" class="hx-slider w-full" aria-label="${label}"
          oninput="updateDspParam('${k}', this.value); document.getElementById('vt-v-${k}').textContent = this.value + '${unit}'; hxVtSum()">
        <span class="micro-label" style="color: var(--text-secondary);">${sub}</span>
      </div>`;
    const grp = (id, title, sub, graph, inner) => `<details id="vt-panel-${id}" ${o[id] ? 'open' : ''} ontoggle="hxVtToggle('${id}', this.open)" class="vt-panel ${d[PILL[id][0]] > 0 ? 'on' : ''}">
      <summary class="vt-sum"><div><span class="text-xs font-semibold">${title}</span><span class="micro-label block" style="color: var(--text-secondary);">${sub}</span></div>
        <button type="button" id="vt-pill-${id}" onclick="hxVtPower('${id}', event)" class="vt-pill ${d[PILL[id][0]] > 0 ? 'aura-accent-pill' : 'aura-subsurface'}" aria-label="${title} on/off">${d[PILL[id][0]] > 0 ? 'ON' : 'OFF'}</button></summary>
      <div id="vt-g-${id}" class="mt-3">${graph}</div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3.5 mt-3">${inner}</div></details>`;
    return base(d) + `
      <details ${o.card ? 'open' : ''} ontoggle="if (event.target === this) hxVtToggle('card', this.open)" class="aura-card p-5 mt-4">
        <summary class="vt-sum">
          <div><h3 class="text-xs font-semibold flex items-center gap-1.5">Vocal Drive &amp; Doubler ${statusBadgeHtml('connected')}</h3>
            <p class="micro-label mt-0.5" style="color: var(--text-secondary);">เสียงกลาง (Mid) 180 Hz–6 kHz · เบสและกลองไม่ถูกแตะ · ไม่เพิ่มความหน่วง</p></div>
          <span id="vt-sum" class="tnum micro-label font-semibold" style="color: ${on ? 'var(--accent)' : 'var(--text-secondary)'};">${on ? `DRIVE ${d.vocalDrive}% · DOUBLER ${d.dblAmount}%` : 'OFF'}</span>
        </summary>
        <div class="flex flex-col gap-3 mt-4">
          <div class="vt-chips" role="group" aria-label="Vocal presets">${Object.keys(CHIPS).map(n => `<button type="button" class="vt-chip" onclick="hxVtChip('${n}')">${n}</button>`).join('')}</div>
          ${grp('drive', 'VOCAL DRIVE', 'เพิ่มความอิ่มและคาแรคเตอร์ · ความดังคงเดิม', driveSvg(d),
            sl('vocalDrive', 'DRIVE', 0, 100, 1, '%', 'ดันสัญญาณเข้าวงจรสร้างฮาร์มอนิก ให้เสียงร้องหนา อุ่น พุ่งออกจากดนตรี') +
            sl('vocalWarmth', 'WARMTH', 0, 100, 1, '%', 'ฮาร์มอนิกคู่แบบหลอด + ลดความแข็งของยอดแหลม') +
            sl('vocalMix', 'MIX', 0, 100, 1, '%', 'ผสมเสียงต้นฉบับ ↔ เสียงที่ผ่าน saturation') +
            sl('vocalLow', 'BAND LOW', 100, 500, 10, ' Hz', 'ขอบล่างของย่านเสียงร้อง') + sl('vocalHigh', 'BAND HIGH', 2000, 10000, 100, ' Hz', 'ขอบบนของย่านเสียงร้อง'))}
          ${grp('dbl', 'DOUBLER', 'เสียงร้องซ้อน (Stereo ADT) · รวม mono ไม่ตกเกิน −4.4 dB', dblSvg(d) + monoSvg(d),
            sl('dblAmount', 'AMOUNT', 0, 100, 1, '%', 'ระดับเสียงซ้อน (สูงสุดประมาณ −8 dB จากต้นฉบับ)') +
            sl('dblTime', 'TIME', 8, 50, 1, ' ms', 'ระยะหน่วง 15–30 ms ให้เสียงซ้อนธรรมชาติ') +
            sl('dblDepth', 'DEPTH', 0, 100, 1, '%', 'ความแกว่งของเวลา (เพี้ยนไม่เกิน ~13 cents)') +
            sl('dblSpread', 'SPREAD', 0, 100, 1, '%', '0 = กึ่งกลาง (mono) · 100 = ซ้าย/ขวาสุด'))}
          <div class="flex gap-2"><button onclick="['vocalDrive','dblAmount'].forEach(k => updateDspParam(k, 0)); renderApp();" class="px-3 py-1 aura-ctrl tnum micro-label font-semibold aura-card">RESET</button></div>
        </div>
      </details>`;
  };
})();
