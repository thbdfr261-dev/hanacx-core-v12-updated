/* =====================================================================
 AURA OS — DYNAMIC EQ (4 bands, level-dependent, AudioWorklet)
 Per band: band-pass detector -> level (dB) vs threshold -> modulates a peaking biquad's gain.
 Mode "above": acts when the band is loud (de-harsh / de-mud). Mode "below": acts when it is quiet (loudness fill).
 Chain: sharedLimiter -> 3-Band Dynamics -> Dynamic EQ -> Master Stage -> monitor
 ===================================================================== */
(() => {
  const DEQ = `
  class AuraDEQ extends AudioWorkletProcessor {
    constructor(){ super(); const fs = sampleRate; const co = ms => 1-Math.exp(-1/(fs*ms/1000)); this.co = co;
      this.B = [0,1,2,3].map(() => ({ on:false, fc:1000, q:1, rg:0, th:-20, mode:0, at:12, rl:140, ca:co(12), cr:co(140), dg:0, env:0, dz1:0, dz2:0, pz:new Float64Array(4), cw:1, al:0.5, db0:0, da1:0, da2:0, pb0:1, pb1:0, pb2:0, pa1:0, pa2:0 }));
      this.ra = co(4); this.rf = co(70); this.da = co(12); this.dr = co(140);
      this.on = false; this.wet = 0; this.cnt = 0; this.k = 0; this.rel = false; this.lt = 0; this.ltc = co(2500); this.off = 0;
      this.port.onmessage = e => { this.on = !!e.data.on; this.rel = !!e.data.rel; (e.data.bands || []).forEach((c, i) => this.set(this.B[i], c)); }; }
    set(b, c){ if(!b) return; b.on = !!c.on; b.fc = Math.min(Math.max(c.fc, 20), sampleRate*0.45); b.q = Math.min(Math.max(c.q, 0.3), 8);
      b.rg = c.rg; b.th = c.th; b.mode = c.mode === 'below' ? 1 : 0;
      b.at = Number.isFinite(c.at) ? Math.min(Math.max(c.at, 1), 200) : 12; b.rl = Number.isFinite(c.rl) ? Math.min(Math.max(c.rl, 20), 2000) : 140; b.ca = this.co(b.at); b.cr = this.co(b.rl);
      const w = 2*Math.PI*b.fc/sampleRate, sn = Math.sin(w); b.cw = Math.cos(w); b.al = sn/(2*b.q);
      const ad = sn/(2*Math.max(0.7, b.q)), a0 = 1+ad; b.db0 = ad/a0; b.da1 = -2*b.cw/a0; b.da2 = (1-ad)/a0; this.coef(b); }
    coef(b){ const A = Math.pow(10, b.dg/40), a0 = 1+b.al/A; b.pb0 = (1+b.al*A)/a0; b.pb1 = -2*b.cw/a0; b.pb2 = (1-b.al*A)/a0; b.pa1 = b.pb1; b.pa2 = (1-b.al/A)/a0; }
    pk(b, ch, v){ const o = ch*2, z = b.pz, y = b.pb0*v + z[o]; z[o] = b.pb1*v - b.pa1*y + z[o+1]; z[o+1] = b.pb2*v - b.pa2*y; return y; }
    process(inp, out){
      const x = inp[0], y = out[0]; if(!x || !x.length || !y || !y.length) return true;
      const nc = Math.min(x.length, y.length, 2), n = x[0].length, B = this.B;
      const want = (this.on && B.some(b => b.on)) ? 1 : 0;
      if(!want && this.wet < 0.001){ for(let ch = 0; ch < nc; ch++) y[ch].set(x[ch]);
        for(const b of B){ b.dg = 0; b.env = 0; b.dz1 = b.dz2 = 0; b.pz.fill(0); this.coef(b); }
        if(++this.k >= 12){ this.port.postMessage({ dg:[0,0,0,0] }); this.k = 0; } return true; }
      for(let i = 0; i < n; i++){
        this.wet += (want - this.wet)*0.002;
        let v0 = x[0][i], v1 = nc > 1 ? x[1][i] : v0; if (v0 - v0 !== 0) v0 = 0; if (v1 - v1 !== 0) v1 = 0; const m = 0.5*(x[0][i] + (nc > 1 ? x[1][i] : x[0][i]));
        this.cnt = (this.cnt + 1) | 0;
        this.lt += this.ltc*(m*m - this.lt);
        if((this.cnt & 15) === 0){ const tg = this.rel ? Math.min(15, Math.max(-15, 10*Math.log10(this.lt + 1e-12) + 20)) : 0; this.off += 0.05*(tg - this.off); }
        for(const b of B){
          if(!(b.on || Math.abs(b.dg) > 0.01)) continue;
          const yd = b.db0*m + b.dz1; b.dz1 = -b.da1*yd + b.dz2; b.dz2 = -b.db0*m - b.da2*yd;
          const a = Math.abs(yd); b.env += (a > b.env ? this.ra : this.rf)*(a - b.env);
          const lvl = 20*Math.log10(b.env + 1e-9), th = b.th + this.off, over = b.mode ? (th - lvl) : (lvl - th);
          const tgt = (want && b.on) ? b.rg*Math.min(1, Math.max(0, over/12)) : 0;
          b.dg += (tgt - b.dg)*(Math.abs(tgt) > Math.abs(b.dg) ? b.ca : b.cr);
          if((this.cnt & 15) === 0) this.coef(b);
          v0 = this.pk(b, 0, v0); if(nc > 1) v1 = this.pk(b, 1, v1);
        }
        y[0][i] = x[0][i]*(1-this.wet) + v0*this.wet; if(nc > 1) y[1][i] = x[1][i]*(1-this.wet) + v1*this.wet;
      }
      if(++this.k >= 12){ this.port.postMessage({ dg: B.map(b => b.dg) }); this.k = 0; }
      return true;
    }
  }
  registerProcessor('aura-deq', AuraDEQ);`;

  const mk = (fc, q, rg, th, mode, on = false) => ({ on, fc, q, rg, th, mode, at: 12, rl: 140 });
  const DEF = () => [mk(100, 1.0, 4, -32, 'below'), mk(300, 1.2, -3, -18, 'above'), mk(3500, 1.5, -4, -20, 'above'), mk(9000, 0.9, -4, -24, 'above')];
  state.deq = { on: false, sel: 0, rel: false, bands: DEF() };
  try { const s = JSON.parse(localStorage.getItem('aura.deq.v1') || 'null');
    if (s && Array.isArray(s.bands) && s.bands.length === 4) { state.deq.on = !!s.on; state.deq.rel = s.rel === true; state.deq.bands = s.bands.map((b, i) => Object.assign(DEF()[i], { on: !!b.on, mode: b.mode === 'below' ? 'below' : 'above' }, ['fc', 'q', 'rg', 'th', 'at', 'rl'].reduce((o, k) => (Number.isFinite(b[k]) && (o[k] = b[k]), o), {}))); }
  } catch (_) {}
  const save = () => { try { localStorage.setItem('aura.deq.v1', JSON.stringify({ on: state.deq.on, rel: state.deq.rel, bands: state.deq.bands })); } catch (_) {} };

  hxAudio.deqNode = null; hxAudio._deqBusy = false; hxAudio._deqLast = '';
  hxAudio.initDeq = function () {
    if (this._deqBusy || this.deqNode || !this.mbNode) return; this._deqBusy = true;
    const url = URL.createObjectURL(new Blob([DEQ], { type: 'application/javascript' }));
    this.ctx.audioWorklet.addModule(url).then(() => {
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(this.ctx, 'aura-deq', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
      try { this.mbNode.disconnect(this.advNode); } catch (_) {}
      this.mbNode.connect(node); node.connect(this.advNode);
      node.port.onmessage = e => { const el = document.getElementById('deq-live'); if (el) el.textContent = e.data.dg.map((g, i) => `B${i + 1} ${g >= 0 ? '+' : ''}${g.toFixed(1)}`).join(' · ') + ' dB'; };
      this.deqNode = node; this._deqLast = ''; this.syncDsp();
    }).catch(err => { this._deqBusy = false; console.warn('AURA Dynamic EQ unavailable:', err); });
  };
  const prevSync = hxAudio.syncDsp.bind(hxAudio);
  hxAudio.syncDsp = function () {
    prevSync();
    if (this.mbNode && !this.deqNode) this.initDeq();
    if (!this.deqNode) return;
    const off = state.dsp.bypass || state.dsp.autoBypassTriggered;
    const cfg = { on: state.deq.on && !off, rel: state.deq.rel, bands: state.deq.bands };
    const j = JSON.stringify(cfg); if (j !== this._deqLast) { this._deqLast = j; this.deqNode.port.postMessage(cfg); }
  };

  /* ---------- UI ---------- */
  const fmt = { fc: v => v >= 1000 ? (v / 1000).toFixed(2) + ' kHz' : Math.round(v) + ' Hz', rg: v => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB', th: v => v + ' dB', q: v => v.toFixed(1), at: v => Math.round(v) + ' ms', rl: v => Math.round(v) + ' ms' };
  const f2s = f => Math.round(1000 * Math.log(f / 40) / Math.log(400));
  window.deqSlider = (k, raw) => {
    const b = state.deq.bands[state.deq.sel]; const r = parseFloat(raw);
    b[k] = k === 'fc' ? Math.round(40 * Math.pow(400, r / 1000)) : r;
    const el = document.getElementById('deq-v-' + k); if (el) el.textContent = fmt[k](b[k]);
    save(); hxAudio.syncDsp();
  };
  window.deqAct = (a, v) => {
    const d = state.deq, b = d.bands[d.sel];
    if (a === 'master') d.on = !d.on; else if (a === 'rel') d.rel = !d.rel; else if (a === 'band') b.on = !b.on; else if (a === 'mode') b.mode = b.mode === 'above' ? 'below' : 'above'; else if (a === 'sel') d.sel = v;
    else if (a === 'preset') {
      if (v === 'off') d.on = false;
      else { d.on = true; d.bands = v === 'loud'
        ? [mk(90, 0.9, 6, -34, 'below', true), mk(300, 1.2, -3, -18, 'above'), mk(3500, 1.5, -4, -20, 'above'), mk(9500, 0.8, 4, -34, 'below', true)]
        : [mk(100, 1.0, 4, -32, 'below'), mk(250, 1.1, -3, -20, 'above', true), mk(3400, 1.6, -4, -22, 'above', true), mk(7500, 1.2, -5, -26, 'above', true)]; }
    }
    save(); hxAudio.syncDsp(); renderApp();
  };

  const baseDyn = renderProDynamicsSection;
  renderProDynamicsSection = function (d) {
    const q = state.deq, b = q.bands[q.sel];
    const sl = (k, label, min, max, step, val, shown, sub) => `
      <div class="flex flex-col gap-1.5">
        <div class="flex justify-between items-center text-xs"><span class="font-medium">${label}</span><span id="deq-v-${k}" class="tnum font-semibold">${shown}</span></div>
        <input type="range" min="${min}" max="${max}" step="${step}" value="${val}" class="hx-slider w-full" oninput="deqSlider('${k}', this.value)">
        <span class="micro-label" style="color: var(--text-secondary);">${sub}</span>
      </div>`;
    const pill = (on, fn, a, c) => `<button onclick="${fn}" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${on ? 'aura-accent-pill' : 'aura-subsurface'}">${a}</button>`;
    return baseDyn(d) + `
      <div class="aura-card p-5 flex flex-col gap-4 mt-4">
        <div class="flex items-start justify-between gap-3">
          <div>
            <h3 class="text-xs font-semibold flex items-center gap-1.5">Dynamic EQ ${statusBadgeHtml('connected')}</h3>
            <p class="micro-label mt-0.5" style="color: var(--text-secondary);">EQ 4 แถบที่ปรับตามระดับสัญญาณ: วัดความดังของแต่ละย่านแล้วเพิ่ม/ลดเกนอัตโนมัติ · เปิด Threshold ตามความดังเพลงเพื่อให้ค่าเลื่อนตามเพลงดัง/เบา (อ้างอิง -20 dBFS, ±15 dB)</p>
          </div>
          ${pill(q.on, "deqAct('master')", q.on ? 'ON' : 'OFF')}
        </div>
        <div class="flex flex-wrap gap-2">
          ${pill(false, "deqAct('preset','harsh')", 'ลดแหลมบาดหู')}${pill(false, "deqAct('preset','loud')", 'Loudness ฟังเบาๆ')}${pill(false, "deqAct('preset','off')", 'ปิดทั้งหมด')}
        </div>
        <div class="grid grid-cols-4 gap-2">
          ${q.bands.map((x, i) => `<button onclick="deqAct('sel', ${i})" class="py-2 aura-ctrl tnum micro-label font-semibold ${i === q.sel ? 'aura-accent-pill' : 'aura-subsurface'}" style="${x.on ? '' : 'opacity:.55'}">B${i + 1}<br>${fmt.fc(x.fc)}</button>`).join('')}
        </div>
        <div class="flex flex-wrap gap-2">
          ${pill(b.on, "deqAct('band')", b.on ? 'แถบนี้: ON' : 'แถบนี้: OFF')}
          ${pill(false, "deqAct('mode')", b.mode === 'above' ? 'ทำงานเมื่อ: สัญญาณดัง' : 'ทำงานเมื่อ: สัญญาณเบา')}
          ${pill(q.rel, "deqAct('rel')", q.rel ? 'Threshold ตามความดังเพลง: ON' : 'Threshold ตามความดังเพลง: OFF')}
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${sl('fc', 'Frequency', 0, 1000, 5, f2s(b.fc), fmt.fc(b.fc), 'ย่านความถี่ที่ตรวจจับและปรับ')}
          ${sl('rg', 'Range (เกนสูงสุด)', -12, 12, 0.5, b.rg, fmt.rg(b.rg), 'ลบ = ลดเมื่อทำงาน · บวก = เพิ่ม')}
          ${sl('th', 'Threshold', -60, 0, 1, b.th, fmt.th(b.th), b.mode === 'above' ? 'ดังเกินค่านี้จึงเริ่มทำงาน' : 'เบากว่าค่านี้จึงเริ่มทำงาน')}
          ${sl('q', 'Q (ความแคบ)', 0.5, 4, 0.1, b.q, fmt.q(b.q), 'สูง = แคบเฉพาะจุด')}
          ${sl('at', 'Attack', 1, 100, 1, b.at, fmt.at(b.at), 'เร็ว = ตอบสนองไวขึ้น')}
          ${sl('rl', 'Release', 20, 1000, 10, b.rl, fmt.rl(b.rl), 'ช้า = เกนคลายตัวนุ่มขึ้น')}
        </div>
        <span id="deq-live" class="micro-label tnum" style="color: var(--text-secondary);">B1 +0.0 · B2 +0.0 · B3 +0.0 · B4 +0.0 dB</span>
      </div>`;
  };

  PR116_MATRIX_ITEMS.push({ group: 'Parametric EQ', name: 'Dynamic EQ (4-band level-dependent)', status: 'connected', hook: 'AudioWorklet · band-pass detector → modulated peaking biquad' });
})();
