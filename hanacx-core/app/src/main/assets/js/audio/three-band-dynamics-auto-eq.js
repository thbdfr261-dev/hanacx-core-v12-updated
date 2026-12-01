/* =====================================================================
 AURA OS — 3-BAND DYNAMICS (AudioWorklet, LR4 crossover) + SMART AUTO-EQ
 ===================================================================== */
(() => {
  const MB = `
  const bq = (t, f, fs) => { f = Math.min(f, fs*0.45); const w = 2*Math.PI*f/fs, c = Math.cos(w), s = Math.sin(w), al = s/(2*0.70710678); let b0, b1, b2;
    if (t === 'lp') { b0 = (1-c)/2; b1 = 1-c; b2 = b0; } else if (t === 'hp') { b0 = (1+c)/2; b1 = -(1+c); b2 = b0; } else { b0 = 1-al; b1 = -2*c; b2 = 1+al; }
    const a0 = 1+al; return { b0: b0/a0, b1: b1/a0, b2: b2/a0, a1: -2*c/a0, a2: (1-al)/a0, z: new Float64Array(4) }; };
  const run = (f, x, ch) => { const o = ch*2, y = f.b0*x + f.z[o]; f.z[o] = f.b1*x - f.a1*y + f.z[o+1]; f.z[o+1] = f.b2*x - f.a2*y; return y; };
  class AuraMB extends AudioWorkletProcessor {
    constructor(){ super(); const fs = sampleRate, f1 = 160, f2 = 3200;
      this.lo = [bq('lp',f1,fs), bq('lp',f1,fs), bq('ap',f2,fs)]; this.up = [bq('hp',f1,fs), bq('hp',f1,fs)];
      this.md = [bq('lp',f2,fs), bq('lp',f2,fs)]; this.hi = [bq('hp',f2,fs), bq('hp',f2,fs)];
      const co = ms => 1-Math.exp(-1/(fs*ms/1000));
      this.at = [co(25), co(10), co(3)]; this.rl = [co(220), co(140), co(80)]; this.base = [-15, -17, -21];
      this.env = [0,0,0]; this.gr = [0,0,0]; this.wet = 0; this.k = 0;
      this.c = { amt: 0, t: [0,0,0], x: [160,3200], th: 0 }; this.x = [160,3200];
      this.port.onmessage = e => { Object.assign(this.c, e.data); this.updX(); }; }
    updX(){ const fs = sampleRate, x = this.c.x; if (!x || (x[0] === this.x[0] && x[1] === this.x[1])) return; this.x = [x[0], x[1]];
      const set = (f, t, fq) => { const n = bq(t, fq, fs); f.b0 = n.b0; f.b1 = n.b1; f.b2 = n.b2; f.a1 = n.a1; f.a2 = n.a2; };
      set(this.lo[0],'lp',x[0]); set(this.lo[1],'lp',x[0]); set(this.lo[2],'ap',x[1]);
      set(this.up[0],'hp',x[0]); set(this.up[1],'hp',x[0]);
      set(this.md[0],'lp',x[1]); set(this.md[1],'lp',x[1]); set(this.hi[0],'hp',x[1]); set(this.hi[1],'hp',x[1]); }
    fz(a){ for (let q = 0; q < a.length; q++) { const v = a[q]; if (v - v !== 0 || (v < 1e-30 && v > -1e-30)) a[q] = 0; } } /* NaN reset + denormal flush */
    process(inp, out){
      const x = inp[0], y = out[0]; if (!x || !x.length || !y || !y.length) return true;
      const n = x[0].length, nc = Math.min(x.length, y.length, 2), c = this.c;
      const active = c.amt > 0 || c.t[0] || c.t[1] || c.t[2], wt = active ? 1 : 0;
      const rat = 1 + c.amt*0.03, tg = c.t.map(d => Math.pow(10, d/20));
      for (let i = 0; i < n; i++) {
        this.wet += (wt - this.wet)*0.002;
        const b = [[0,0],[0,0],[0,0]];
        for (let ch = 0; ch < nc; ch++) {
          let v = x[ch][i]; if (v - v !== 0) v = 0; let l = v; for (const f of this.lo) l = run(f, l, ch);
          let u = v; for (const f of this.up) u = run(f, u, ch);
          let m = u; for (const f of this.md) m = run(f, m, ch); let h = u; for (const f of this.hi) h = run(f, h, ch);
          b[0][ch] = l; b[1][ch] = m; b[2][ch] = h;
        }
        const g = [1,1,1];
        for (let k = 0; k < 3; k++) {
          const lv = Math.max(Math.abs(b[k][0]), Math.abs(b[k][1]));
          this.env[k] += (lv > this.env[k] ? this.at[k] : this.rl[k])*(lv - this.env[k]);
          const over = 20*Math.log10(this.env[k]+1e-9) - (this.base[k] - c.amt*0.1 + c.th);
          const gr = over < -3 ? 0 : (over > 3 ? over : (over+3)*(over+3)/12)*(1-1/rat);
          if (gr > this.gr[k]) this.gr[k] = gr; g[k] = Math.pow(10, -gr/20)*tg[k];
        }
        for (let ch = 0; ch < nc; ch++) { const w = b[0][ch]*g[0] + b[1][ch]*g[1] + b[2][ch]*g[2], xv = x[ch][i]; y[ch][i] = (xv - xv !== 0 ? 0 : xv)*(1-this.wet) + w*this.wet; } /* never pass NaN/Inf through the dry path */
      }
      for (const a of [this.lo, this.up, this.md, this.hi]) for (const f of a) this.fz(f.z);
      for (let k = 0; k < 3; k++) if (this.env[k] - this.env[k] !== 0) this.env[k] = 0;
      if (this.wet - this.wet !== 0) this.wet = 0;
      if (++this.k >= 12) { this.port.postMessage({ gr: this.gr }); this.gr = [0,0,0]; this.k = 0; }
      return true;
    }
  }
  registerProcessor('aura-mb', AuraMB);`;

  Object.assign(state.dsp, { mbX1: 160, mbX2: 3200, mbThresh: 0 });
  Object.assign(NEW_DSP_RANGES, { mbX1: [80, 400], mbX2: [1500, 8000], mbThresh: [-12, 12] });
  try { const sv = JSON.parse(localStorage.getItem('hx.v3') || '{}');
    if (sv && sv.dsp) { const pp = {}; ['mbX1', 'mbX2', 'mbThresh'].forEach(k => { if (sv.dsp[k] !== undefined) pp[k] = sv.dsp[k]; }); Object.assign(state.dsp, sanitizeDsp(pp)); } } catch (_) {}
  const fxHz = v => v >= 1000 ? (v / 1000).toFixed(1).replace('.0', '') + ' kHz' : Math.round(v) + ' Hz';
  window.mbX = (k, raw) => {
    updateDspParam(k, raw); const d = state.dsp, set = (id, t) => { const e = document.getElementById(id); if (e) e.textContent = t; };
    set('r22-v-mbX1', fxHz(d.mbX1)); set('r22-v-mbX2', fxHz(d.mbX2)); set('r22-v-mbThresh', (d.mbThresh > 0 ? '+' : '') + d.mbThresh + ' dB');
    set('mb-sub-low', 'ต่ำกว่า ' + fxHz(d.mbX1)); set('mb-sub-mid', fxHz(d.mbX1) + ' – ' + fxHz(d.mbX2)); set('mb-sub-high', 'สูงกว่า ' + fxHz(d.mbX2));
  };
  hxAudio.mbNode = null; hxAudio._mbBusy = false; hxAudio._mbLast = ''; hxAudio.mbGr = [0, 0, 0];

  hxAudio.initMultiband = function () {
    if (this._mbBusy || this.mbNode || !this.advNode) return;
    this._mbBusy = true;
    const url = URL.createObjectURL(new Blob([MB], { type: 'application/javascript' }));
    this.ctx.audioWorklet.addModule(url).then(() => {
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(this.ctx, 'aura-mb', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
      try { this.sharedLimiter.disconnect(this.advNode); } catch (_) {}
      this.sharedLimiter.connect(node); node.connect(this.advNode);
      node.port.onmessage = e => { this.mbGr = e.data.gr; const el = document.getElementById('mb-gr'); if (el) el.textContent = `GR  Low -${e.data.gr[0].toFixed(1)} · Mid -${e.data.gr[1].toFixed(1)} · High -${e.data.gr[2].toFixed(1)} dB`; };
      this.mbNode = node; this._mbLast = ''; this.syncDsp();
    }).catch(err => { this._mbBusy = false; console.warn('AURA multiband unavailable:', err); });
  };

  const baseSync = hxAudio.syncDsp.bind(hxAudio);
  hxAudio.syncDsp = function () {
    baseSync();
    if (this.advNode && !this.mbNode) this.initMultiband();
    if (!this.mbNode) return;
    const d = state.dsp, off = d.bypass || d.autoBypassTriggered;
    const cfg = { amt: off ? 0 : d.mbAmount, t: off ? [0,0,0] : [d.mbLow, d.mbMid, d.mbHigh], x: [d.mbX1, d.mbX2], th: d.mbThresh };
    const j = JSON.stringify(cfg); if (j !== this._mbLast) { this._mbLast = j; this.mbNode.port.postMessage(cfg); }
  };

  /* ---------- Smart Auto-EQ: average pre-DSP spectrum -> correct toward a tilted target ---------- */
  const cl = (v, a, b) => Math.max(a, Math.min(b, v));
  const legacyEq = () => { const a = Array(10).fill(0); if (!isThirdOct()) state.dsp.peqBands.slice(0, 10).forEach((b, k) => { a[k] = b.enabled ? b.gain : 0; }); state.dsp.eq10 = a; };
  let aeqUndo = null;
  const say = t => { const el = document.getElementById('aeq-status'); if (el) el.textContent = t; };
  hxAudio.autoEqRun = async function () {
    if (!this.ctx || !this.inputGain) return say('เอนจินยังไม่เริ่ม — กดเล่นเพลงก่อน');
    if (this.ctx.state !== 'running') return say('เล่นเพลงก่อนแล้วกดวิเคราะห์ใหม่');
    if (this._aeqBusy) return; this._aeqBusy = true;
    if (!this._aeqAn) { this._aeqAn = this.ctx.createAnalyser(); this._aeqAn.fftSize = 8192; this._aeqAn.smoothingTimeConstant = 0; this.inputGain.connect(this._aeqAn); }
    const third = isThirdOct(), FR = third ? THIRD_OCT_FREQS : EQ10_FREQS, WID = third ? Math.pow(2, 1 / 6) : Math.SQRT2;
    this._aeqAn.fftSize = third ? 32768 : 8192; // 1.5 Hz/bin @48k so the 20–40 Hz thirds still contain several bins
    const an = this._aeqAn, buf = new Float32Array(an.frequencyBinCount), hz = this.ctx.sampleRate / an.fftSize;
    const fr = [];
    for (let t = 0; t < 80; t++) {
      say(`กำลังวิเคราะห์สเปกตรัม… ${Math.round((t + 1) / 0.8)}%`);
      await new Promise(r => setTimeout(r, 100));
      an.getFloatFrequencyData(buf);
      let tot = 0; for (let k = 1; k < buf.length; k++) tot += Math.pow(10, buf[k] / 10);
      const totDb = 10 * Math.log10(tot + 1e-20);
      if (totDb < -62) continue;
      const row = new Float64Array(FR.length);
      FR.forEach((f, i) => { const lo = Math.max(1, Math.floor(f / WID / hz)), hi = Math.min(buf.length - 1, Math.ceil(f * WID / hz)); let s = 0; for (let k = lo; k <= hi; k++) s += Math.pow(10, buf[k] / 10); row[i] = s; });
      fr.push({ db: totDb, row, tot });
    }
    this._aeqBusy = false;
    if (fr.length < 10) return say('สัญญาณเงียบเกินไป ลองเล่นช่วงที่เสียงดังขึ้น');
    // ใช้เฉพาะเฟรมที่ดังไม่ต่ำกว่า 10 dB จากระดับเฟรมดังทั่วไป (เปอร์เซ็นไทล์ 80) แล้วเฉลี่ย "รูปทรงสเปกตรัม" ของแต่ละเฟรม
    const sdb = fr.map(x => x.db).sort((a, b) => a - b), gate = sdb[Math.floor((sdb.length - 1) * 0.8)] - 10;
    const use = fr.filter(x => x.db >= gate);
    if (use.length < 10) return say('ช่วงที่ดังพอมีน้อยเกินไป ลองเล่นท่อนเต็มวงแล้ววิเคราะห์ใหม่');
    const acc = new Float64Array(FR.length), frames = use.length;
    use.forEach(x => { for (let i = 0; i < FR.length; i++) acc[i] += x.row[i] / x.tot; });
    const d = state.dsp, tilt = d.autoEqTilt, k = d.autoEqStrength / 100 * 0.7;
    const extra = [-3, -1, 0, 0, 0, 0, 0, 0, 0, -2];
    // "extra" target offsets are defined at the 10 octave centres; interpolate on a log-frequency axis for 1/3-oct bands
    const extraAt = (f, i) => {
      if (!third) return extra[i];
      if (f <= EQ10_FREQS[0]) return extra[0]; if (f >= EQ10_FREQS[9]) return extra[9];
      let j = 0; while (EQ10_FREQS[j + 1] < f) j++;
      const t = Math.log2(f / EQ10_FREQS[j]); return extra[j] + (extra[j + 1] - extra[j]) * t;
    };
    const dev = Array.from(acc, (a, i) => 10 * Math.log10(a / frames + 1e-20) - (tilt * Math.log2(FR[i] / 1000) + extraAt(FR[i], i)));
    const refIdx = FR.map((f, i) => i).filter(i => FR[i] >= 125 && FR[i] <= 4000); // 125 Hz–4 kHz anchor (same span as before)
    const ref = refIdx.reduce((a, i) => a + dev[i], 0) / refIdx.length;
    const c = dev.map(v => -(v - ref) * k), nB = FR.length;
    const sm = c.map((v, i) => 0.25 * c[Math.max(0, i - 1)] + 0.5 * v + 0.25 * c[Math.min(nB - 1, i + 1)]);
    aeqUndo = d.peqBands.map(b => b.gain);
    const out = [];
    if (third) {
      const tgt = sm.map((v, i) => { const edge = FR[i] <= 40 || FR[i] >= 16000; return cl(v, edge ? -3 : -6, edge ? 3 : 4); });
      const g = fitThirdOctGains(tgt); // compensate neighbour overlap so the real curve lands on the target
      g.forEach((v, i) => { const b = d.peqBands[i]; if (!b || !b.enabled) return; b.gain = Math.round(cl(v, -12, 12) * 2) / 2; out.push(b.gain); });
    } else {
      sm.forEach((v, i) => { const b = d.peqBands[i]; if (!b || !b.enabled || b.type !== 'peaking') return; const lim = (i === 0 || i === 9) ? [-3, 3] : [-6, 4]; b.gain = Math.round(cl(v, lim[0], lim[1]) * 2) / 2; out.push(b.gain); });
    }
    legacyEq(); state.activePreset = 'Smart Auto-EQ'; this.syncDsp(); renderApp();
    say(third
      ? `ปรับ 1/3 octave ${out.length} ย่านแล้ว · ตั้งแต่ ${Math.min(...out) > 0 ? '+' : ''}${Math.min(...out)} ถึง ${Math.max(...out) > 0 ? '+' : ''}${Math.max(...out)} dB · ใช้ ${use.length}/${fr.length} เฟรมที่ดังพอ`
      : 'ปรับแล้ว: ' + d.peqBands.slice(0, 10).map(b => (b.gain > 0 ? '+' : '') + b.gain).join(' / ') + ' dB · ใช้ ' + use.length + '/' + fr.length + ' เฟรมที่ดังพอ');
  };
  hxAudio.autoEqUndo = function () {
    if (!aeqUndo) return say('ยังไม่มีค่าให้ย้อนกลับ');
    if (aeqUndo.length !== state.dsp.peqBands.length) { aeqUndo = null; return say('จำนวนย่าน EQ เปลี่ยนไปแล้ว ย้อนกลับไม่ได้'); }
    aeqUndo.forEach((g, i) => { if (state.dsp.peqBands[i]) state.dsp.peqBands[i].gain = g; });
    aeqUndo = null; legacyEq(); this.syncDsp(); renderApp();
  };

  /* ---------- UI ---------- */
  const baseDyn = renderProDynamicsSection;
  renderProDynamicsSection = function (d) {
    const sl = (k, label, min, max, step, val, unit, sub) => `
      <div class="flex flex-col gap-1.5">
        <div class="flex justify-between items-center text-xs">
          <span class="font-medium flex items-center gap-1.5">${label} ${statusBadgeHtml('connected')}</span>
          <span id="r22-v-${k}" class="tnum font-semibold">${val}${unit}</span>
        </div>
        <input type="range" min="${min}" max="${max}" step="${step}" value="${val}" class="hx-slider w-full"
          oninput="updateDspParam('${k}', this.value); document.getElementById('r22-v-${k}').textContent = this.value + '${unit}'">
        <span class="micro-label" style="color: var(--text-secondary);">${sub}</span>
      </div>`;
    const xs = (k, label, min, max, step, val, shown, sub) => `
      <div class="flex flex-col gap-1.5">
        <div class="flex justify-between items-center text-xs"><span class="font-medium">${label}</span><span id="r22-v-${k}" class="tnum font-semibold">${shown}</span></div>
        <input type="range" min="${min}" max="${max}" step="${step}" value="${val}" class="hx-slider w-full" oninput="mbX('${k}', this.value)">
        <span class="micro-label" style="color: var(--text-secondary);">${sub}</span>
      </div>`;
    const btn = (fn, label, accent) => `<button onclick="${fn}" class="px-3 py-2 aura-ctrl micro-label font-semibold ${accent ? 'aura-accent-pill' : 'aura-card'}">${label}</button>`;
    return baseDyn(d) + `
      <div class="aura-card p-5 flex flex-col gap-4 mt-4">
        <div>
          <h3 class="text-xs font-semibold">3-Band Dynamics</h3>
          <p class="micro-label mt-0.5" style="color: var(--text-secondary);">แยก Low / Mid / High (LR4 ปรับจุดตัดได้) คอมเพรสแยกแถบ พร้อมปรับระดับและ Threshold ของแต่ละแถบ</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${sl('mbAmount', 'Multiband Amount', 0, 100, 5, d.mbAmount, '%', 'ความแรงของการคอมเพรส (สูงสุด 4:1)')}
          ${sl('mbLow', 'Low Trim', -6, 6, 0.5, d.mbLow, ' dB', '<span id="mb-sub-low">ต่ำกว่า ' + fxHz(d.mbX1) + '</span>')}
          ${sl('mbMid', 'Mid Trim', -6, 6, 0.5, d.mbMid, ' dB', '<span id="mb-sub-mid">' + fxHz(d.mbX1) + ' – ' + fxHz(d.mbX2) + '</span>')}
          ${sl('mbHigh', 'High Trim', -6, 6, 0.5, d.mbHigh, ' dB', '<span id="mb-sub-high">สูงกว่า ' + fxHz(d.mbX2) + '</span>')}
          ${xs('mbX1', 'Crossover Low/Mid', 80, 400, 5, d.mbX1, fxHz(d.mbX1), 'จุดตัดระหว่างเบสกับย่านกลาง')}
          ${xs('mbX2', 'Crossover Mid/High', 1500, 8000, 100, d.mbX2, fxHz(d.mbX2), 'จุดตัดระหว่างย่านกลางกับแหลม')}
          ${xs('mbThresh', 'Threshold Shift', -12, 12, 1, d.mbThresh, (d.mbThresh > 0 ? '+' : '') + d.mbThresh + ' dB', 'ลบ = คอมเพรสเร็วขึ้น · บวก = ปล่อยไดนามิกมากขึ้น (ชดเชยเพลงที่เบา/ดังกว่าปกติ)')}
        </div>
        <span id="mb-gr" class="micro-label tnum" style="color: var(--text-secondary);">GR  Low -0.0 · Mid -0.0 · High -0.0 dB</span>
      </div>
      <div class="aura-card p-5 flex flex-col gap-4 mt-4">
        <div>
          <h3 class="text-xs font-semibold">Smart Auto-EQ</h3>
          <p class="micro-label mt-0.5" style="color: var(--text-secondary);">วัดสเปกตรัมเพลงที่กำลังเล่น 8 วินาที (ก่อนเข้า DSP) ใช้เฉพาะช่วงที่ดังพอ ไม่นับอินโทร/ช่วงเบา แล้วปรับ PEQ 10 แถบแรกเข้าหาเส้นเป้าหมาย</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${sl('autoEqStrength', 'Correction Strength', 0, 100, 5, d.autoEqStrength, '%', 'ยิ่งสูงยิ่งปรับเข้าเป้าแรง')}
          ${sl('autoEqTilt', 'Target Tilt', -3, 1, 0.5, d.autoEqTilt, ' dB/oct', '-1.0 = สมดุลทั่วไป · -2.0 = อุ่นขึ้น')}
        </div>
        <div class="flex flex-wrap gap-2">${btn('hxAudio.autoEqRun()', 'วิเคราะห์ & ปรับ (8 วิ · ละเอียดตามโหมด EQ)', true)}${btn('hxAudio.autoEqUndo()', 'ย้อนกลับ', false)}</div>
        <span id="aeq-status" class="micro-label tnum" style="color: var(--text-secondary);">พร้อมใช้งาน — เล่นเพลงแล้วกดวิเคราะห์</span>
      </div>`;
  };

  PR116_MATRIX_ITEMS.push(
    { group: 'Bass & Dynamics', name: '3-Band Dynamics (LR4 160 Hz / 3.2 kHz)', status: 'connected', hook: 'AudioWorklet · per-band soft-knee compressor + trims' },
    { group: 'Parametric EQ', name: 'Smart Auto-EQ (8 s spectrum average)', status: 'connected', hook: 'Analyser 8192 FFT → PEQ bands 1-10' }
  );
})();
