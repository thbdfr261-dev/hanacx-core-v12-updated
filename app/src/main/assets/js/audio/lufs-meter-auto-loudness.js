/* =====================================================================
 AURA OS — LUFS METER + AUTO LOUDNESS (ITU-R BS.1770-4)
 - K-weighting (high-shelf +4 dB @ ~1.68 kHz + RLB high-pass @ ~38 Hz), L/R weight = 1
 - Momentary (400 ms) · Short-term (3 s) · Integrated (abs gate -70 LUFS, rel gate -10 LU)
 - Output meter taps monitorGain (what you hear). Source meter taps the dry signal before the DSP.
 - Auto-level applies ONE gain node in front of inputGain, so DSP path and true Bypass are
 normalised identically (A/B stays fair).
 • Local files : whole-track integrated loudness is pre-analysed (decode + BS.1770), static gain, cached
 • Streams / test tones / stems : real-time 3 s source loudness, slow gain slew
 ===================================================================== */
(() => {
  'use strict';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const $ = id => document.getElementById(id);

  /* ---------- settings (live in state.dsp so they persist with the rest of the DSP) ---------- */
  const KEYS = ['loudAutoOn', 'loudTarget', 'loudMaxBoost', 'loudSafe', 'loudContinuous'];
  Object.assign(state.dsp, { loudAutoOn: false, loudTarget: -14, loudMaxBoost: 9, loudSafe: true, loudContinuous: false });
  Object.assign(NEW_DSP_RANGES, { loudTarget: [-30, -9], loudMaxBoost: [0, 18] });
  try {
    const s = JSON.parse(localStorage.getItem('hx.v3') || '{}');
    if (s && s.dsp) {
      const p = {};
      KEYS.forEach(k => { if (s.dsp[k] !== undefined) p[k] = s.dsp[k]; });
      Object.assign(state.dsp, sanitizeDsp(p));
    }
  } catch (_) {}

  /* ---------- K-weighting coefficients (shared by the worklet and the offline analyser) ---------- */
  const KSRC = `
  function kCoefs(fs){
    let f0=1681.974450955533,G=3.999843853973347,Q=0.7071752369554196;
    let K=Math.tan(Math.PI*f0/fs),Vh=Math.pow(10,G/20),Vb=Math.pow(Vh,0.4996667741545416);
    let a0=1+K/Q+K*K;
    const s1={b0:(Vh+Vb*K/Q+K*K)/a0,b1:2*(K*K-Vh)/a0,b2:(Vh-Vb*K/Q+K*K)/a0,a1:2*(K*K-1)/a0,a2:(1-K/Q+K*K)/a0};
    f0=38.13547087602444;Q=0.5003270373238773;K=Math.tan(Math.PI*f0/fs);a0=1+K/Q+K*K;
    const s2={b0:1,b1:-2,b2:1,a1:2*(K*K-1)/a0,a2:(1-K/Q+K*K)/a0};
    return [s1,s2];
  }`;
  const kCoefs = new Function(KSRC + '; return kCoefs;')();

  const LUFS_WK = KSRC + `
  class AuraLufs extends AudioWorkletProcessor {
    constructor(){ super();
      const k = kCoefs(sampleRate); this.k1 = k[0]; this.k2 = k[1];
      this.z = [new Float64Array(4), new Float64Array(4)];
      this.n100 = Math.round(sampleRate*0.1); this.acc = 0; this.cnt = 0;
      this.ring = new Float64Array(30); this.pos = 0; this.filled = 0;
      this.NB = 751; this.hc = new Float64Array(this.NB); this.hs = new Float64Array(this.NB);
      this.port.onmessage = e => { const d = e.data || {};
        if (d.reset) { this.ring.fill(0); this.pos = 0; this.filled = 0; this.acc = 0; this.cnt = 0; this.hc.fill(0); this.hs.fill(0); }
        else if (d.resetI) { this.hc.fill(0); this.hs.fill(0); } };
    }
    lu(e){ return e > 1e-12 ? -0.691 + 10*Math.log10(e) : -120; }
    sub(e){
      const r = this.ring; r[this.pos] = e; this.pos = (this.pos+1)%30; if (this.filled < 30) this.filled++;
      const f = this.filled, m4 = Math.min(4, f);
      let sm = 0; for (let j = 0; j < m4; j++) sm += r[(this.pos-1-j+60)%30];
      let ss = 0; for (let j = 0; j < f; j++) ss += r[(this.pos-1-j+60)%30];
      const em = sm/m4, es = ss/f;
      if (f >= 4) { const L = this.lu(em);
        if (L > -70) { const i = Math.min(this.NB-1, Math.max(0, Math.floor((L+70)*10))); this.hc[i]++; this.hs[i] += em; } }
      this.port.postMessage({ m: this.lu(em), s: this.lu(es), i: this.integ(), n: f });
    }
    integ(){
      let c = 0, s = 0; for (let i = 0; i < this.NB; i++) { c += this.hc[i]; s += this.hs[i]; }
      if (!c) return -120;
      const g = this.lu(s/c) - 10, gi = Math.max(0, Math.ceil((g+70)*10));
      let c2 = 0, s2 = 0; for (let i = gi; i < this.NB; i++) { c2 += this.hc[i]; s2 += this.hs[i]; }
      return c2 ? this.lu(s2/c2) : -120;
    }
    process(inp){
      const x = inp[0]; if (!x || !x.length) return true;
      const n = x[0].length, nc = x.length, k1 = this.k1, k2 = this.k2;
      for (let i = 0; i < n; i++) {
        let e = 0;
        for (let ch = 0; ch < 2; ch++) {
          let v = x[ch < nc ? ch : 0][i]; if (v - v !== 0) v = 0; const z = this.z[ch]; /* NaN/Inf must not poison the K-weighting state */
          const y = k1.b0*v + z[0]; z[0] = k1.b1*v - k1.a1*y + z[1]; z[1] = k1.b2*v - k1.a2*y;
          const w = k2.b0*y + z[2]; z[2] = k2.b1*y - k2.a1*w + z[3]; z[3] = k2.b2*y - k2.a2*w;
          e += w*w;
        }
        this.acc += e;
        if (++this.cnt >= this.n100) { this.sub(this.acc/this.n100); this.acc = 0; this.cnt = 0; }
      }
      return true;
    }
  }
  registerProcessor('aura-lufs', AuraLufs);`;

  /* ---------- offline whole-track analysis (decoded buffer, BS.1770 gated integrated + sample peak) ---------- */
  async function analyzeBuffer(buf) {
    const fs = buf.sampleRate, k = kCoefs(fs), k1 = k[0], k2 = k[1];
    const a = buf.getChannelData(0), b = buf.numberOfChannels > 1 ? buf.getChannelData(1) : a;
    const n = a.length, n100 = Math.round(fs * 0.1), subs = [];
    const z = [new Float64Array(4), new Float64Array(4)];
    let acc = 0, cnt = 0, peak = 0, since = 0;
    for (let i = 0; i < n; i++) {
      let e = 0;
      for (let ch = 0; ch < 2; ch++) {
        const v = ch ? b[i] : a[i], zz = z[ch], av = v < 0 ? -v : v;
        if (av > peak) peak = av;
        const y = k1.b0 * v + zz[0]; zz[0] = k1.b1 * v - k1.a1 * y + zz[1]; zz[1] = k1.b2 * v - k1.a2 * y;
        const w = k2.b0 * y + zz[2]; zz[2] = k2.b1 * y - k2.a1 * w + zz[3]; zz[3] = k2.b2 * y - k2.a2 * w;
        e += w * w;
      }
      acc += e;
      if (++cnt >= n100) { subs.push(acc / n100); acc = 0; cnt = 0; }
      if (++since >= 3000000) { since = 0; await new Promise(r => setTimeout(r, 0)); }
    }
    const lu = e => e > 1e-12 ? -0.691 + 10 * Math.log10(e) : -120;
    const blocks = [];
    if (subs.length >= 4) { for (let j = 3; j < subs.length; j++) blocks.push((subs[j] + subs[j - 1] + subs[j - 2] + subs[j - 3]) / 4); }
    else if (subs.length) blocks.push(subs.reduce((s, v) => s + v, 0) / subs.length);
    const abs = blocks.filter(e => lu(e) > -70);
    if (!abs.length) return null;
    const g = lu(abs.reduce((s, v) => s + v, 0) / abs.length) - 10;
    const rel = abs.filter(e => lu(e) >= g);
    if (!rel.length) return null;
    return { i: lu(rel.reduce((s, v) => s + v, 0) / rel.length), p: 20 * Math.log10(peak + 1e-12) };
  }

  const CK = 'aura.lufs.v1';
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(CK) || '{}') || {}; } catch (_) { cache = {}; }
  const ckey = tr => tr.fileName + '|' + tr.fileSize;
  const cacheSave = () => {
    const ks = Object.keys(cache);
    if (ks.length > 600) ks.slice(0, ks.length - 600).forEach(k => delete cache[k]);
    try { localStorage.setItem(CK, JSON.stringify(cache)); } catch (_) {}
  };

  /* ---------- runtime state ---------- */
  const LU = { ready: false, m: -120, s: -120, i: -120, srcM: -120, srcS: -120, srcN: 0,
    gain: 0, _set: false, mode: 'off', limited: false, srcLufs: null, key: '', analyzing: null, srcNode: null, outNode: null };
  window.AURA_LUFS = LU;

  const curTrack = () => state.songs[state.activeTrackIndex] || null;
  const trimDb = () => 20 * Math.log10((hxAudio.sourceBus && hxAudio.sourceBus.gain.value) || 1);

  function srcInfo() {
    const tr = curTrack();
    const stemsActive = hxAudio.stemBandSum && hxAudio.stemBandSum.gain.value > 0.5;
    // continuous mode follows the real-time short-term loudness even for local files (Push Mode)
    if (state.dsp.loudContinuous && LU.srcN >= 4 && LU.srcS > -65) return { mode: 'live', lufs: LU.srcS, peak: null };
    if (state.sourceType === 'file' && tr && tr.lufs && Number.isFinite(tr.lufs.i) && !stemsActive) {
      const t = trimDb();
      return { mode: 'static', lufs: tr.lufs.i + t, peak: tr.lufs.p + t };
    }
    if (LU.srcN >= 4 && LU.srcS > -65) return { mode: 'live', lufs: LU.srcS, peak: null };
    return null;
  }

  function luApply() {
    const h = hxAudio, d = state.dsp;
    if (!h.normGain) return;
    let g = 0, tau = 0.15;
    if (d.loudAutoOn) {
      const s = srcInfo();
      LU.mode = s ? s.mode : 'wait';
      if (s) {
        const want = d.loudTarget - s.lufs;
        let up = d.loudMaxBoost;
        if (d.loudSafe) up = Math.min(up, s.mode === 'static' ? Math.max(0, -0.5 - s.peak) : 4);
        g = clamp(want, -24, up);
        LU.limited = want > 0 && want > g + 0.05;
        LU.srcLufs = s.lufs;
        tau = s.mode === 'static' ? 0.15 : 1.0;
      } else { g = LU.gain; LU.srcLufs = null; LU.limited = false; }
    } else { LU.mode = 'off'; LU.limited = false; LU.srcLufs = null; }
    if (!LU._set || Math.abs(g - LU.gain) > 0.02) {
      LU.gain = g; LU._set = true;
      h.normGain.gain.setTargetAtTime(Math.pow(10, g / 20), h.ctx.currentTime, tau);
    }
    luPaintSoon();
  }

  async function ensureAnalysis() {
    const tr = curTrack();
    if (!state.dsp.loudAutoOn || state.sourceType !== 'file' || !tr || !tr.isFile || !tr.fileUrl || !hxAudio.ctx) return;
    if (tr.lufs || tr._luBusy || tr._luSkip) return;
    const hit = cache[ckey(tr)];
    if (hit && Number.isFinite(hit.i)) { tr.lufs = hit; luApply(); return; }
    if ((tr.fileSize || 0) > 150e6) { tr._luSkip = true; return; }
    tr._luBusy = true; LU.analyzing = tr.id; luPaintSoon();
    try {
      const ab = await (await fetch(tr.fileUrl)).arrayBuffer();
      const buf = await hxAudio.ctx.decodeAudioData(ab);
      const r = await analyzeBuffer(buf);
      if (r && Number.isFinite(r.i)) { tr.lufs = r; cache[ckey(tr)] = { i: +r.i.toFixed(2), p: +r.p.toFixed(2) }; cacheSave(); }
      else tr._luSkip = true;
    } catch (err) { tr._luSkip = true; console.warn('LUFS analysis failed:', err); }
    finally { tr._luBusy = false; if (LU.analyzing === tr.id) LU.analyzing = null; luApply(); }
  }

  /* ---------- audio graph ---------- */
  /* Fallback meter for WebViews without AudioWorklet (content:// / file:// = not a secure context,
 or blob: addModule blocked). Same BS.1770 processor class, driven by a ScriptProcessorNode. */
  function makeJsLufsNode(c) {
    const Base = class { constructor() { const self = this; this.onOut = null; this.port = { onmessage: null, postMessage(m) { if (self.onOut) self.onOut({ data: m }); } }; } };
    const body = LUFS_WK.replace(/registerProcessor\([^)]*\);?\s*$/, '');
    const Cls = new Function('AudioWorkletProcessor', 'sampleRate', body + '; return AuraLufs;')(Base, c.sampleRate);
    const inst = new Cls();
    const sp = c.createScriptProcessor(4096, 2, 1);
    sp.port = { onmessage: null, postMessage: d => { try { inst.port.onmessage && inst.port.onmessage({ data: d }); } catch (_) {} } };
    inst.onOut = e => { if (sp.port.onmessage) sp.port.onmessage(e); };
    sp.onaudioprocess = ev => {
      const ib = ev.inputBuffer, chs = [];
      for (let i = 0; i < ib.numberOfChannels; i++) chs.push(ib.getChannelData(i));
      try { inst.process([chs]); } catch (_) {}
      const ob = ev.outputBuffer; for (let i = 0; i < ob.numberOfChannels; i++) ob.getChannelData(i).fill(0);
    };
    sp.channelCount = 2; sp.channelCountMode = 'explicit'; sp.channelInterpretation = 'speakers';
    return sp;
  }

  hxAudio.buildLoudness = function () {
    if (this.normGain || this._luBusy) return;
    this._luBusy = true;
    const c = this.ctx;
    let finished = false;
    const finish = mk => {
      if (finished) return; finished = true;
      const pre = c.createGain(), norm = c.createGain();
      [this.stemDirect, this.stemBandSum, this.synthBus].forEach(n => {
        if (!n) return;
        try { n.disconnect(this.inputGain); } catch (_) {}
        n.connect(pre);
      });
      pre.connect(norm); norm.connect(this.inputGain);
      const wrap = () => { const w = mk(); const z = c.createGain(); z.gain.value = 0; w.connect(z); z.connect(c.destination); return w; };
      const src = wrap(), out = wrap();
      pre.connect(src); this.monitorGain.connect(out);
      src.port.onmessage = e => { const d = e.data; LU.srcM = d.m; LU.srcS = d.s; LU.srcN = d.n; if (state.dsp.loudAutoOn) luApply(); };
      out.port.onmessage = e => { const d = e.data; LU.m = d.m; LU.s = d.s; LU.i = d.i; luPaintSoon(); };
      this.normPre = pre; this.normGain = norm;
      LU.srcNode = src; LU.outNode = out; LU.ready = true; LU.key = '';
      luApply();
    };
    const fallback = why => {
      if (finished) return;
      console.warn('AURA LUFS: using ScriptProcessor fallback —', why);
      try { finish(() => makeJsLufsNode(c)); }
      catch (err) { this._luBusy = false; LU.err = String((err && err.message) || err); console.warn('AURA LUFS unavailable:', err); }
    };
    if (!c.audioWorklet || typeof AudioWorkletNode === 'undefined') { fallback('no AudioWorklet'); return; }
    const url = URL.createObjectURL(new Blob([LUFS_WK], { type: 'application/javascript' }));
    const timer = setTimeout(() => fallback('addModule timeout'), 3000);
    c.audioWorklet.addModule(url).then(() => {
      clearTimeout(timer); URL.revokeObjectURL(url);
      if (finished) return;
      try {
        finish(() => new AudioWorkletNode(c, 'aura-lufs', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
          channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' }));
      } catch (err) { finished = false; fallback(err); }
    }).catch(err => { clearTimeout(timer); fallback(err); });
  };

  const baseInit = hxAudio.init.bind(hxAudio);
  hxAudio.init = function () {
    const was = this.ready; baseInit();
    if (!was && this.ready) { try { this.buildLoudness(); } catch (e) { console.warn(e); } setTimeout(() => { try { const a = PA(); if (a && a.P.on) a.applyPush(); } catch (e) { console.warn('[Push] restore', e); } }, 400); }
  };
  if (hxAudio.ready) hxAudio.buildLoudness();
  /* watchdog: if the engine is up but the meter never started, retry (covers failed/blocked init paths) */
  setInterval(() => { try { if (hxAudio.ready && hxAudio.ctx && !LU.ready && !hxAudio.normGain) { if (hxAudio.ctx.state === 'suspended') { try { hxAudio.ctx.resume(); } catch (_) {} } hxAudio.buildLoudness(); } } catch (e) { LU.err = String(e && e.message || e); } }, 1500);

  /* New track / source → reset meters, neutral gain, then re-measure */
  const trackKey = () => {
    const tr = curTrack();
    if (state.sourceType === 'file' || state.sourceType === 'synth') return state.sourceType + '|' + (tr ? tr.id : '');
    if (state.sourceType === 'stream') return 'stream|' + ((state.radio && state.radio.activeStation && state.radio.activeStation.url) || state.streamUrl || '');
    return state.sourceType;
  };
  setInterval(() => {
    if (!LU.ready) return;
    const k = trackKey();
    if (k === LU.key) return;
    LU.key = k; LU.srcN = 0; LU.srcM = LU.srcS = -120; LU.i = -120;
    try { LU.srcNode.port.postMessage({ reset: true }); LU.outNode.port.postMessage({ reset: true }); } catch (_) {}
    LU.gain = 0; LU._set = false;
    ensureAnalysis(); luApply();
  }, 250);

  /* ---------- UI ---------- */
  (function css() {
    if ($('lu-style')) return;
    const st = document.createElement('style'); st.id = 'lu-style';
    st.textContent = `
    .lu-switch{position:relative;width:54px;height:32px;border-radius:999px;border:1px solid var(--border-strong);background:var(--bg-surface);flex:0 0 auto;transition:background .2s,border-color .2s}
    .lu-switch::after{content:'';position:absolute;top:4px;left:4px;width:22px;height:22px;border-radius:50%;background:var(--text-muted);transition:transform .2s,background .2s}
    .lu-switch[aria-checked="true"]{background:var(--accent-soft);border-color:var(--accent)}
    .lu-switch[aria-checked="true"]::after{transform:translateX(22px);background:var(--accent)}
    .lu-switch:focus-visible,.lu-chip:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .lu-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
    .lu-cell{padding:8px 10px;border:1px solid var(--border-hairline);border-radius:10px;background:var(--bg-surface);display:flex;flex-direction:column;gap:2px;min-width:0}
    .lu-cell b{font-family:'IBM Plex Mono',monospace;font-size:1.3rem;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.15}
    .lu-bar{position:relative;height:10px;border-radius:5px;background:var(--border-hairline)}
    .lu-bar i{position:absolute;left:0;top:0;bottom:0;border-radius:5px;background:var(--accent);transition:width .1s linear}
    .lu-bar b{position:absolute;top:-4px;bottom:-4px;width:2px;margin-left:-1px;background:var(--text-primary);border-radius:1px}
    .lu-scale{position:relative;height:14px}
    .lu-scale span{position:absolute;transform:translateX(-50%);font-size:10px;color:var(--text-muted);font-family:'IBM Plex Mono',monospace}
    .lu-chips{display:flex;gap:6px;flex-wrap:wrap}
    .lu-chip{min-height:40px;padding:6px 14px;border:1px solid var(--border-hairline);border-radius:8px;background:var(--bg-surface);font-size:11px;font-weight:600;font-family:'IBM Plex Mono',monospace}
    .lu-chip[aria-pressed="true"]{border-color:var(--accent);background:var(--accent-soft)}
    .lu-details summary{cursor:pointer;font-size:11px;color:var(--text-secondary);min-height:32px;display:flex;align-items:center}
    .lu-card{position:relative;overflow:hidden;transition:border-color .25s,box-shadow .25s}
    .lu-card::before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:linear-gradient(90deg,transparent,var(--accent),transparent);opacity:0;transition:opacity .3s;pointer-events:none}
    .lu-card:not([data-lu-cur="off"])::before{opacity:.85}
    .lu-card.lu-push-on{border-color:var(--accent) !important;box-shadow:0 0 0 1px color-mix(in srgb,var(--accent) 55%,transparent),0 14px 40px -18px var(--accent)}
    .lu-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
    .lu-badge{flex:0 0 auto;padding:4px 10px;border-radius:999px;border:1px solid var(--accent);background:var(--accent-soft);font:600 10px/1.4 'IBM Plex Mono',monospace;letter-spacing:.06em;color:var(--text-primary)}
    .lu-card[data-lu-cur="off"] .lu-badge{border-color:var(--border-strong);background:transparent;color:var(--text-muted)}
    .lu-seg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:4px;border-radius:14px;background:var(--bg-surface);border:1px solid var(--border-hairline)}
    .lu-seg-btn{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;min-height:52px;padding:6px 2px;border-radius:10px;border:1px solid transparent;background:transparent;color:var(--text-secondary);cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .18s,border-color .18s,color .18s,box-shadow .18s}
    .lu-seg-btn b{font:600 11px/1.2 'IBM Plex Mono',monospace;letter-spacing:.03em}
    .lu-seg-btn span{font-size:10px;line-height:1.2;opacity:.8}
    .lu-seg-btn:active{transform:scale(.97)}
    .lu-seg-btn[aria-checked="true"]{background:var(--accent-soft);border-color:var(--accent);color:var(--text-primary);box-shadow:0 0 16px -5px var(--accent)}
    .lu-seg-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .lu-card.lu-push-on .lu-auto-only{display:none !important}
    .lu-bar i{background:var(--accent)}
    .lu-chip{display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.15;gap:1px}
    .lu-chip small{font:500 9px/1.1 system-ui,sans-serif;opacity:.7}
    #lu-card #push-panel{border:1px solid var(--border-hairline);border-left:3px solid var(--accent);animation:luIn .25s ease-out}
    #lu-card #push-panel > button{text-align:left;min-height:44px;padding:10px 12px;line-height:1.35}
    #lu-card #push-panel input[type=range]{touch-action:pan-y}
    @keyframes luIn{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
    @media(prefers-reduced-motion:reduce){#lu-card #push-panel{animation:none}.lu-seg-btn,.lu-card{transition:none}}
    @media(max-width:360px){.lu-seg-btn span{display:none}.lu-seg-btn{min-height:44px}}

    .lu-head{align-items:center}
    .lu-head h3{font-size:.8rem;line-height:1.3}
    .lu-pw{display:flex;flex-direction:column;align-items:center;gap:5px;flex:0 0 auto;min-width:64px}
    .lu-pw .lu-switch{width:58px;height:34px;cursor:pointer;-webkit-tap-highlight-color:transparent}
    .lu-pw .lu-switch::after{top:4px;left:4px;width:24px;height:24px}
    .lu-pw .lu-switch[aria-checked="true"]::after{transform:translateX(24px)}
    .lu-pw .lu-switch[aria-checked="true"]{box-shadow:0 0 14px -4px var(--accent)}
    .lu-pw .lu-badge{padding:0;border:0;background:transparent;font:700 10px/1 'IBM Plex Mono',monospace;letter-spacing:.1em;color:var(--accent)}
    .lu-card[data-lu-cur="off"] .lu-pw .lu-badge{color:var(--text-muted);background:transparent;border:0}
    .lu-card[data-lu-cur="off"] .lu-seg{opacity:.7}
    .lu-seg-btn{min-height:56px}
    .lu-seg-btn b{font-size:12px}
    .lu-grid{gap:8px}
    .lu-cell{padding:10px 12px;gap:3px;border-radius:12px}
    .lu-cell:nth-child(2){border-color:var(--border-strong)}
    .lu-cell b{font-size:1.45rem}
    .lu-bar{height:12px;border-radius:6px;overflow:visible}
    .lu-bar i{border-radius:6px}
    .lu-bar b{top:-5px;bottom:-5px;width:3px;margin-left:-1.5px;border-radius:2px}
    #lu-line{display:flex;align-items:center;gap:6px;padding:8px 12px;border-radius:10px;background:var(--bg-surface);border:1px solid var(--border-hairline);font-size:11px}
    .lu-chips{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
    .lu-chip{min-height:48px;padding:6px 2px;font-size:12px;width:100%}
    .lu-chip small{font-size:9px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .lu-details{border:1px solid var(--border-hairline);border-radius:12px;padding:0 12px 10px;background:color-mix(in srgb,var(--bg-surface) 60%,transparent)}
    .lu-details summary{list-style:none;justify-content:space-between;font-weight:600;min-height:42px}
    .lu-details summary::-webkit-details-marker{display:none}
    .lu-details summary::after{content:'';width:8px;height:8px;border-right:2px solid var(--text-muted);border-bottom:2px solid var(--text-muted);transform:rotate(45deg);transition:transform .2s;margin-right:4px}
    .lu-details[open] summary::after{transform:rotate(-135deg)}
    @media(max-width:360px){.lu-cell b{font-size:1.2rem}.lu-pw{min-width:56px}}
    `;
    document.head.appendChild(st);
  })();

  const f1 = v => v > -100 ? v.toFixed(1) : '−∞';
  const sg = v => (v >= 0 ? '+' : '') + v.toFixed(1);
  const TARGETS = [-14, -16, -18, -23];
  const TARGET_SHORT = { '-14': 'Spotify', '-16': 'Apple', '-18': 'เบาสบาย', '-23': 'EBU R128' };
  const TARGET_HINT = { '-14': 'Spotify / YouTube', '-16': 'Apple Music', '-18': 'เบาสบาย', '-23': 'EBU R128' };

  /* ONE card = LUFS auto-level + Push Mode. Modes: ปิด / Auto / MAX LOUD / NIGHT (Push is a layer on top of auto-level). */
  const PA = () => window.AURA_PUSH || null;
  const pushOn = () => { const a = PA(); return !!(a && a.P.on); };
  const curMode = () => pushOn() ? PA().P.mode : (state.dsp.loudAutoOn ? 'auto' : 'off');
  const tgtVal = () => pushOn() ? PA().P.target : state.dsp.loudTarget;
  const MODE_NAME = { auto: 'AUTO', max: 'MAX LOUD', night: 'NIGHT' };
  const MODE_DESC = {
    off: 'แตะสวิตช์มุมขวาบน หรือเลือกโหมดด้านล่างเพื่อเริ่มปรับระดับเสียง',
    auto: 'ปรับความดังให้เท่ากันทุกเพลงตามเป้าหมาย ไม่บีบอัดเพิ่ม',
    max: 'ดันความดังให้สุดแบบต่อเนื่อง มี Limiter, Dynamic EQ และ Speaker Guard คุมไว้',
    night: 'ฟังเบาๆ ยังชัด: เสียงสม่ำเสมอ ไม่ต้องคอยปรับวอลลุ่ม'
  };
  const SEG = [['auto', 'AUTO', 'ปรับอัตโนมัติ'], ['max', 'MAX', 'ดันเสียง'], ['night', 'NIGHT', 'ฟังเบา']];
  function cardHtml() {
    const d = state.dsp, cur = curMode(), po = pushOn();
    const pos = v => (clamp((v + 40) / 35, 0, 1) * 100).toFixed(1) + '%';
    const tv = tgtVal();
    const mb = ([m, n, sub]) => `<button type="button" role="radio" data-lu-mode="${m}" aria-checked="${cur === m}" onclick="luMode('${m}')" class="lu-seg-btn"><b>${n}</b><span>${sub}</span></button>`;
    return `
    <div id="lu-card" class="aura-card lu-card p-4 flex flex-col gap-3 ${po ? 'lu-push-on' : ''}" data-lu-cur="${cur}" style="margin-bottom:1rem">
      <div class="lu-head">
        <div class="min-w-0">
          <h3 class="text-xs font-semibold">LUFS · ปรับระดับเสียงอัตโนมัติ + Push ดันเสียง</h3>
          <p id="lu-status" class="micro-label mt-1" style="color:var(--text-secondary)"></p>
        </div>
        <div class="lu-pw">
          <button type="button" id="lu-power" role="switch" class="lu-switch" aria-checked="${cur !== 'off'}" aria-label="เปิด/ปิดการปรับระดับเสียงอัตโนมัติ" onclick="luToggle()"></button>
          <span id="lu-badge" class="lu-badge" aria-live="polite">${cur === 'off' ? 'OFF' : MODE_NAME[cur]}</span>
        </div>
      </div>
      <div class="lu-seg" role="radiogroup" aria-label="โหมดความดัง">${SEG.map(mb).join('')}</div>
      <p id="lu-mode-desc" class="micro-label" style="color:var(--text-secondary)">${MODE_DESC[cur]}</p>
      <div class="lu-grid" role="group" aria-label="มิเตอร์ความดัง LUFS">
        <div class="lu-cell"><span class="micro-label" style="color:var(--text-muted)">MOMENTARY</span><b id="lu-m">−∞</b><span class="micro-label" style="color:var(--text-muted)">400 ms</span></div>
        <div class="lu-cell"><span class="micro-label" style="color:var(--text-muted)">SHORT-TERM</span><b id="lu-s">−∞</b><span class="micro-label" style="color:var(--text-muted)">3 s</span></div>
        <div class="lu-cell"><span class="micro-label" style="color:var(--text-muted)">INTEGRATED</span><b id="lu-i">−∞</b><span class="micro-label" style="color:var(--text-muted)">ทั้งเพลง · LUFS</span></div>
      </div>
      <div>
        <div class="lu-bar" aria-hidden="true"><i id="lu-fill" style="width:0%"></i><b id="lu-mark" style="left:${pos(d.loudTarget)}"></b></div>
        <div class="lu-scale" aria-hidden="true">${[-40, -30, -20, -10].map(v => `<span style="left:${pos(v)}">${v}</span>`).join('')}</div>
      </div>
      <div id="lu-line" class="micro-label tnum" style="color:var(--text-secondary)"></div>
      <details class="lu-details" ${window.__luOpen ? 'open' : ''} ontoggle="window.__luOpen=this.open">
        <summary>ตั้งค่าเป้าหมาย &amp; ขั้นสูง</summary>
        <div class="flex flex-col gap-3 pt-2">
          <div class="lu-chips" role="group" aria-label="ค่าเป้าหมาย LUFS">
            ${TARGETS.map(t => `<button type="button" class="lu-chip" data-lu-t="${t}" aria-pressed="${tv === t}" onclick="luSetTarget(${t})" title="${TARGET_HINT[t]}">${t}<small>${TARGET_SHORT[t]}</small></button>`).join('')}
          </div>
          <div class="flex flex-col gap-1.5">
            <div class="flex justify-between text-xs"><label for="lu-s-target" class="font-medium">เป้าหมาย (Target)${po ? ' · Push' : ''}</label><b id="lu-v-target" class="tnum">${tv.toFixed(1)} LUFS</b></div>
            <input id="lu-s-target" type="range" min="-30" max="-9" step="0.5" value="${tv}" class="hx-slider w-full" oninput="luSetTarget(this.value)">
          </div>
          <div class="flex flex-col gap-1.5 lu-auto-only">
            <div class="flex justify-between text-xs"><label for="lu-s-boost" class="font-medium">บูสต์สูงสุด</label><b id="lu-v-boost" class="tnum">+${d.loudMaxBoost.toFixed(1)} dB</b></div>
            <input id="lu-s-boost" type="range" min="0" max="18" step="0.5" value="${d.loudMaxBoost}" class="hx-slider w-full" oninput="luSetBoost(this.value)">
          </div>
          <div class="flex items-center justify-between gap-2 p-3 aura-subsurface lu-auto-only">
            <div class="min-w-0"><span class="text-xs font-medium block">กันเสียงแตก (จำกัดบูสต์ตามพีค)</span><span class="micro-label" style="color:var(--text-secondary)">ไม่ให้เพลงที่เบาแต่พีคสูงถูกดันจนชนเพดาน (โหมด Bypass ไม่มี Limiter)</span></div>
            <button type="button" id="lu-safe" onclick="luToggleSafe()" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold shrink-0"></button>
          </div>
          ${po ? '<p class="micro-label" style="color:var(--text-muted)">ขณะเปิด Push ระบบคุมบูสต์และเพดานให้เอง · กด AUTO เพื่อกลับไปปรับบูสต์/กันเสียงแตกเอง</p>' : ''}
          <div class="flex flex-wrap gap-2">
            <button type="button" onclick="luReset()" class="px-3 py-2 aura-ctrl aura-subsurface tnum micro-label font-semibold">รีเซ็ต Integrated</button>
          </div>
          <p class="micro-label" style="color:var(--text-muted)">มิเตอร์วัดที่เอาต์พุตหลัง DSP (K-weighting ตาม ITU-R BS.1770-4, gate −70 LUFS / −10 LU) · ระดับอัตโนมัติวัดที่ต้นทางก่อน DSP: ไฟล์ในเครื่องวิเคราะห์ทั้งเพลงครั้งเดียวแล้วใช้ค่าคงที่ (เก็บแคชไว้), สตรีม/เสียงทดสอบปรับตามค่า 3 วินาทีแบบช้า ๆ</p>
        </div>
      </details>
      ${po ? PA().panel() : ''}
    </div>`;
  }

  function luPaint() {
    if (!$('lu-card')) return;
    const d = state.dsp, cur = curMode(), po = pushOn(), tv = tgtVal();
    const set = (id, t) => { const e = $(id); if (e && e.textContent !== t) e.textContent = t; };
    set('lu-m', f1(LU.m)); set('lu-s', f1(LU.s)); set('lu-i', f1(LU.i));
    const card = $('lu-card');
    if (card) { card.dataset.luCur = cur; card.classList.toggle('lu-push-on', po); }
    document.querySelectorAll('[data-lu-mode]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.luMode === cur)));
    const pw = $('lu-power'); if (pw) pw.setAttribute('aria-checked', String(cur !== 'off'));
    set('lu-badge', cur === 'off' ? 'OFF' : MODE_NAME[cur]);
    set('lu-mode-desc', MODE_DESC[cur]);
    const fill = $('lu-fill');
    if (fill) {
      fill.style.width = (clamp((LU.m + 40) / 35, 0, 1) * 100).toFixed(1) + '%';
      const df = LU.m - tv;
      fill.style.background = (cur === 'off' || LU.m < -100) ? '' : df > 2 ? '#f59e0b' : df < -4 ? '#60a5fa' : '';
    }
    const mark = $('lu-mark'); if (mark) mark.style.left = (clamp((tv + 40) / 35, 0, 1) * 100).toFixed(1) + '%';
    document.querySelectorAll('[data-lu-t]').forEach(b => b.setAttribute('aria-pressed', String(parseFloat(b.dataset.luT) === tv)));
    const st = $('lu-s-target'); if (st && document.activeElement !== st) st.value = tv;
    const sb = $('lu-s-boost'); if (sb && document.activeElement !== sb) sb.value = d.loudMaxBoost;
    set('lu-v-target', tv.toFixed(1) + ' LUFS'); set('lu-v-boost', '+' + d.loudMaxBoost.toFixed(1) + ' dB');
    const safe = $('lu-safe');
    if (safe) { safe.textContent = d.loudSafe ? 'ON' : 'OFF'; safe.classList.toggle('aura-accent-pill', !!d.loudSafe); safe.classList.toggle('aura-subsurface', !d.loudSafe); }

    let status;
    if (!LU.ready) status = hxAudio.ready ? (LU.err ? 'เริ่มมิเตอร์ไม่ได้: ' + LU.err : 'กำลังเตรียมมิเตอร์…') : 'มิเตอร์จะเริ่มทำงานเมื่อกดเล่นเสียง';
    else if (!d.loudAutoOn) status = 'มิเตอร์ BS.1770 ทำงานอยู่ · การปรับระดับปิดอยู่';
    else if (LU.analyzing != null && LU.mode !== 'static') status = 'กำลังวิเคราะห์ความดังทั้งเพลง… (ใช้ค่าเรียลไทม์ไปก่อน)';
    else if (LU.mode === 'static') status = 'ใช้ความดังทั้งเพลงที่วิเคราะห์จากไฟล์ (ค่าคงที่ ไม่เกิดการปั๊ม)';
    else if (LU.mode === 'live') status = 'เรียลไทม์ — ปรับตามความดัง 3 วินาทีของต้นทาง';
    else status = state.isPlaying ? 'รอสัญญาณเสียงที่ดังพอ…' : 'พร้อม — เล่นเพลงเพื่อเริ่มปรับระดับ';
    if (LU.limited) status += ' · ถึงเพดานบูสต์/พีคแล้ว';
    set('lu-status', status);

    set('lu-line', (d.loudAutoOn && LU.srcLufs != null)
      ? `ต้นทาง ${f1(LU.srcLufs)} LUFS → เป้า ${tv.toFixed(1)} → ปรับ ${sg(LU.gain)} dB`
      : `เป้าหมาย ${tv.toFixed(1)} LUFS`);
  }
  let paintQ = 0;
  function luPaintSoon() { if (paintQ) return; paintQ = requestAnimationFrame(() => { paintQ = 0; luPaint(); }); }

  function luSet(k, v) {
    const s = sanitizeDsp({ [k]: v });
    if (!Object.prototype.hasOwnProperty.call(s, k)) return;
    state.dsp[k] = s[k];
    if (k === 'loudAutoOn' && s[k]) ensureAnalysis();
    luApply(); luPaint();
  }
  window.luSet = luSet;
  /* one entry point for every mode. off / auto = plain auto-level; max / night = Push layered on top of auto-level. */
  let lastOnMode = 'auto';
  window.luMode = m => {
    const a = PA(), on = pushOn();
    if (!['off', 'auto', 'max', 'night'].includes(m)) return;
    if ((m === 'max' || m === 'night') && !a) { try { showToast('Push Mode ยังไม่พร้อม'); } catch (_) {} return; }
    if (m === 'off' || m === 'auto') {
      if (on) a.setOn(false);                       // restores everything Push touched
      luSet('loudContinuous', false);
      luSet('loudAutoOn', m === 'auto');
    } else if (!on) { a.selectMode(m); a.setOn(true); }
    else if (a.P.mode !== m) a.selectMode(m);
    if (m !== 'off') lastOnMode = m;
    try { renderApp(); } catch (_) {}
  };
  window.luToggle = () => window.luMode(curMode() === 'off' ? lastOnMode : 'off');
  window.luSetTarget = v => {
    v = parseFloat(v); if (!Number.isFinite(v)) return;
    if (pushOn() && window.pushSlider) { window.pushSlider('target', v); luApply(); luPaint(); }   // Push owns the target while it is on
    else luSet('loudTarget', v);
  };
  window.luSetBoost = v => luSet('loudMaxBoost', parseFloat(v));
  window.luToggleSafe = () => luSet('loudSafe', !state.dsp.loudSafe);
  window.luReset = () => {
    try { if (LU.outNode) LU.outNode.port.postMessage({ resetI: true }); } catch (_) {}
    LU.i = -120; luPaint(); showToast('รีเซ็ต Integrated แล้ว');
  };

  /* mount: card on top of Sound Lab, repaint after every render */
  const baseSoundLab = renderSoundLabTab;
  renderSoundLabTab = function () { return cardHtml() + baseSoundLab(); };
  const baseRender = renderApp;
  renderApp = function () { baseRender(); luPaint(); };

  PR116_MATRIX_ITEMS.push({ group: 'Bass & Dynamics', name: 'LUFS Meter + Auto Loudness (ITU-R BS.1770-4, M / S / I)', status: 'connected', hook: 'AudioWorklet K-weighting · gated integrated · source-tap gain before DSP/Bypass split' });
})();
