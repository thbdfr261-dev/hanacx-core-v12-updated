/* — Lab Real-time Crest Factor (§11): วัด CF = 20·log10(peak/RMS) หน้าต่างเลื่อน 300ms จาก preAnalyser
 αdyn = clamp((CF−4)/8, 0.35, 1.00); Geff = αdyn·Gpreset (ลดเฉพาะบูสต์ — ส่วนตัด Cut คงเดิม 100%)
 ทำงานเฉพาะตอนใช้พรีเซ็ตหมวด Lab · ไม่แก้ state/พรีเซ็ตที่บันทึก: สเกลค่าชั่วคราวเฉพาะตอน syncDsp แล้วคืนค่าทันที */
(function () {
  'use strict';
  try {
    if (typeof hxAudio === 'undefined' || typeof state === 'undefined') return;
    const KEY = 'hx.labAutoCF', SK = ['bass', 'treble', 'clarity', 'bassEnhance', 'vBassAmount', 'exciterAmount', 'airAmount'];
    const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
    const R = { on: true, cf: 12, alpha: 1, applied: 1, ring: [], buf: null, lastApply: 0, lastPreset: '', hold: true, lufs: -16, cls: 'audio', clsApplied: 'audio', cand: 'audio', candN: 0, kring: [], kz: [0, 0, 0, 0], kfs: 0, kc: null };
    /* §14.2 ตารางชดเชยตามประเภทมาสเตอร์ (LUFS ระยะสั้น 3s แบบ K-weighted ตาม ITU-R BS.1770) */
    const CLS = { audio: { n: 'Audiophile', a: 1.00 }, stream: { n: 'Streaming', a: 0.85 }, pop: { n: 'Modern Pop', a: 0.62, pre: -1.2 }, edm: { n: 'Loud/EDM', a: 0.40, cap: 2.5, ceil: -0.5 } };
    const clsOf = L => L > -7.75 ? 'edm' : L > -10.75 ? 'pop' : L > -14 ? 'stream' : 'audio';
    const kCoef = fs => {   // ตัวกรอง K-weighting: high-shelf 1681.97Hz +4dB และ high-pass 38.135Hz (BS.1770)
      let K = Math.tan(Math.PI * 1681.974450955533 / fs), Q = 0.7071752369554196, Vh = Math.pow(10, 3.999843853973347 / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K;
      const s1 = [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
      K = Math.tan(Math.PI * 38.13547087602444 / fs); Q = 0.5003270373238773; a0 = 1 + K / Q + K * K;
      return { s1, s2: [1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
    };
    try { R.on = localStorage.getItem(KEY) !== '0'; } catch (e) {}
    const isLab = () => { try { const p = SOUND_LAB_PRESETS[state.activePreset]; return !!(p && p.cat === 'lab'); } catch (e) { return false; } };
    const eff = () => (R.on && isLab()) ? clamp(R.applied, 0.35, 1) : 1;   /* ค่า 99 เป็นแค่ธง 'บังคับ sync' ห้ามใช้เป็นตัวคูณ */

    /* §10 Transducer Offset Matrix — ชดเชยตามประเภทหูฟัง (ปรับชั่วคราวตอน sync แล้วคืนค่า ไม่แตะพรีเซ็ตที่บันทึก) */
    const XK = 'hx.labXdcr', XN = { none: 'ไม่ชดเชย', iem: 'Single Dynamic IEM', multiba: 'Multi-BA / Hybrid IEM', deep: 'Deep-Insertion IEM', planar: 'Planar Magnetic', open: 'Open-Back Over-Ear' };
    let XD = 'none'; try { XD = localStorage.getItem(XK) || 'none'; } catch (e) {} if (!XN[XD]) XD = 'none';
    const gs = (f, f0, g, sg) => g * Math.exp(-Math.pow(Math.log(f / f0) / Math.LN2, 2) / (2 * sg * sg));
    const xdcr = (d, bands, tmp) => {
      const nm = state.activePreset || ''; let extra = 0;
      const addB = fn => bands.forEach(b => { if (!b.enabled || b.type === 'highpass' || b.type === 'lowpass') return; const dg = fn(b.fc); if (dg) { b.gain = clamp(b.gain + dg, -15, 15); if (dg > extra) extra = dg; } });
      if (XD === 'iem') { if (d.bassEnhance > 0) tmp('bassEnhance', d.bassEnhance * 0.9); }                                   // ไดรเวอร์แรงปะทะสูง: BassEnhance −10%
      else if (XD === 'multiba') { if (nm.indexOf('LAB-15') === 0 && d.exciterAmount > 0) tmp('exciterAmount', Math.min(100, d.exciterAmount * 1.1)); if (d.transientKeep > 70) tmp('transientKeep', 70); }   // Triode +10%, TransientKeep ≤70
      else if (XD === 'deep') addB(f => gs(f, 8000, -3.5, 0.3) + (nm.indexOf('LAB-03') === 0 ? gs(f, 8000, -2.5, 0.3) : 0));  // เรโซแนนซ์เลื่อนขึ้น: ลด 8kHz (Pinna −2.5 เพิ่ม)
      else if (XD === 'planar') { if (nm.indexOf('LAB-01') === 0) bands.forEach(b => { if (b.enabled && b.fc <= 38 && b.type === 'peaking' && b.gain < 2) b.gain = 2; }); }   // ปลดล็อกซับ 31Hz: −9 → +2 dB
      else if (XD === 'open') { addB(f => gs(f, 65, 2.5, 0.8)); if (nm.indexOf('LAB-04') === 0) bands.forEach(b => { if (b.enabled && b.gain < 0 && b.fc >= 1500 && b.fc <= 5000) b.gain = 0; }); }   // ไม่มี Occlusion: ปิด Open Meatus, เบส +2.5 @65Hz
      return extra;
    };

    /* ครอบ syncDsp: ชดเชยหูฟัง + สเกลบูสต์ด้วย α ชั่วคราว → sync → คืนค่าเดิม (ปลอดภัยต่อ UI/การบันทึก) */
    const base = hxAudio.syncDsp.bind(hxAudio);
    hxAudio.syncDsp = function () {
      const a = eff(), x = isLab() && XD !== 'none', cl = (isLab() && R.on) ? R.cls : 'audio', ck = cl === 'pop' || cl === 'edm';
      if (a >= 0.999 && !x && !ck) return base();
      const d = state.dsp, save = {}, bands = d.peqBands || [], gs0 = bands.map(b => b.gain);
      const tmp = (k, v) => { if (!(k in save)) save[k] = d[k]; d[k] = v; };
      try {
        if (x) { const ex = xdcr(d, bands, tmp); if (ex > 0) tmp('monitorGain', (d.monitorGain || 0) - ex); }   // เบสเพิ่ม → ลดพรีแอมป์ชดเชยเฮดรูม
        if (cl === 'pop') tmp('monitorGain', (d.monitorGain || 0) + CLS.pop.pre);   // Preamp −1.2 dB กัน Inter-Sample Peak
        if (cl === 'edm') {   // จำกัดบูสต์สูงสุด +2.5 dB, เปิด 4x True-Peak Limiter ที่ −0.5 dBTP
          ['bass', 'treble', 'clarity'].forEach(k => { if (typeof d[k] === 'number' && d[k] > CLS.edm.cap) tmp(k, CLS.edm.cap); });
          bands.forEach(b => { if (b.enabled && b.gain > CLS.edm.cap && b.type !== 'highpass' && b.type !== 'lowpass') b.gain = CLS.edm.cap; });
          tmp('limiterCeiling', Math.min(typeof d.limiterCeiling === 'number' ? d.limiterCeiling : 0, CLS.edm.ceil)); tmp('truePeak', true); tmp('limAdaptive', true);
        }
        if (a < 0.999) {
          SK.forEach(k => { if (typeof d[k] === 'number' && d[k] > 0) tmp(k, d[k] * a); });
          bands.forEach(b => { if (b.enabled && b.gain > 0 && b.type !== 'highpass' && b.type !== 'lowpass') b.gain = b.gain * a; });
        }
        return base();
      } finally {
        Object.keys(save).forEach(k => { d[k] = save[k]; });
        bands.forEach((b, i) => { b.gain = gs0[i]; });
      }
    };
    window.hxLabXdcr = { names: XN, get: () => XD, set(v) { if (!XN[v]) return; XD = v; try { localStorage.setItem(XK, v); } catch (e) {} R.applied = 99; R.lastApply = 0; hxAudio.syncDsp(); } };

    /* ตัววัด สเตอริโอ K-weighted ตาม BS.1770 — Short-term 3s + Integrated (gate −70 LUFS / −10 LU) + CF
 tap แยก L/R ผ่าน ChannelSplitter + AnalyserNode (ตัวรับอย่างเดียว ไม่เปลี่ยนเสียง) */
    const ABK = 'hx.abMatch'; R.abOn = true; try { R.abOn = localStorage.getItem(ABK) !== '0'; } catch (e) {}
    R.abDelta = 0; R.ibl = 0; R.integ = null; R.stl = -16; R.preRing = []; R.postRing = []; R.lastBlock = 0; R.lastBypass = false;
    const binC = new Float64Array(801), binE = new Float64Array(801);
    const iReset = () => { binC.fill(0); binE.fill(0); R.ibl = 0; R.integ = null; R.stl = -16; R.lufs = -16; R.preRing = []; R.postRing = []; R.cls = 'audio'; R.candN = 0; };
    const kProc = (z, c, buf) => { const c1 = c.s1, c2 = c.s2; let ks = 0;
      for (let i = 0; i < buf.length; i++) { const x = buf[i], y1 = c1[0] * x + z[0]; z[0] = c1[1] * x - c1[3] * y1 + z[1]; z[1] = c1[2] * x - c1[4] * y1;
        const y2 = c2[0] * y1 + z[2]; z[2] = c2[1] * y1 - c2[3] * y2 + z[3]; z[3] = c2[2] * y1 - c2[4] * y2; ks += y2 * y2; } return ks; };
    const mkTap = node => { const c = hxAudio.ctx, sp = c.createChannelSplitter(2), L = c.createAnalyser(), Rr = c.createAnalyser(); L.fftSize = 1024; Rr.fftSize = 1024;
      node.connect(sp); sp.connect(L, 0); sp.connect(Rr, 1); return { L, R: Rr, bl: new Float32Array(1024), br: new Float32Array(1024), zl: [0, 0, 0, 0], zr: [0, 0, 0, 0] }; };
    const meas = tap => { tap.L.getFloatTimeDomainData(tap.bl); tap.R.getFloatTimeDomainData(tap.br);
      let kl = kProc(tap.zl, R.kc, tap.bl), kr = kProc(tap.zr, R.kc, tap.br); if (kr < 1e-14 && kl > 1e-12) kr = kl;   // แหล่งโมโน: ช่อง R ว่าง → ใช้ L ซ้ำ
      return kl + kr; };
    const tail = (ring, samples) => { let k = 0, n = 0; for (let i = ring.length - 1; i >= 0; i--) { k += ring[i][0]; n += ring[i][1]; if (n >= samples) break; } return [k, n]; };
    const iCalc = () => { let c0 = 0, e0 = 0; for (let i = 0; i < 801; i++) { c0 += binC[i]; e0 += binE[i]; } if (!c0) return;
      const gr = -0.691 + 10 * Math.log10(e0 / c0) - 10, i0 = Math.max(0, Math.ceil((gr + 70) * 10)); let c = 0, e = 0;
      for (let i = i0; i < 801; i++) { c += binC[i]; e += binE[i]; } if (c) R.integ = -0.691 + 10 * Math.log10(e / c); };
    const bypassed = () => !!(state.dsp.bypass || state.dsp.autoBypassTriggered);

    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!hxAudio.ready || !hxAudio.ctx || hxAudio.ctx.state !== 'running') return;
      if (R.noTap) return;
      if (!R.pre) { try { R.pre = mkTap(hxAudio.inputGain); R.post = mkTap(hxAudio.monitorGain); } catch (e) { R.noTap = true; console.warn('stereo tap unavailable', e); return; } }
      const fs = hxAudio.ctx.sampleRate; if (!R.kc || R.kfs !== fs) { R.kc = kCoef(fs); R.kfs = fs; R.pre.zl = [0, 0, 0, 0]; R.pre.zr = [0, 0, 0, 0]; R.post.zl = [0, 0, 0, 0]; R.post.zr = [0, 0, 0, 0]; }
      const kp = meas(R.pre), kq = meas(R.post), n = R.pre.bl.length;
      let g = 1; try { g = Math.max(0.05, hxAudio.inputGain.gain.value || 1); } catch (e) {} const g2 = g * g;   // คืนเกนชดเชยที่อยู่ก่อน tap
      R.preRing.push([kp, n]); R.postRing.push([kq, n]); if (R.preRing.length > 170) R.preRing.shift(); if (R.postRing.length > 170) R.postRing.shift();
      /* Integrated: block 400ms ทุก 100ms, absolute gate −70 LUFS, relative gate −10 LU */
      const now = performance.now();
      if (now - R.lastBlock >= 100) { R.lastBlock = now; const [k4, n4] = tail(R.preRing, 0.4 * fs);
        if (n4 >= 0.3 * fs) { const ms = k4 / n4 / g2; if (ms > 1e-12) { const Lb = -0.691 + 10 * Math.log10(ms); if (Lb > -70) { const bi = clamp(Math.round((Lb + 70) * 10), 0, 800); binC[bi]++; binE[bi] += ms; R.ibl++; iCalc(); } } } }
      const [k3, n3] = tail(R.preRing, 3 * fs); if (n3 >= fs) { const ms = k3 / n3 / g2; if (ms > 1e-12) R.stl = -0.691 + 10 * Math.log10(ms); }
      R.lufs = (R.ibl >= 100 && R.integ != null) ? R.integ : R.stl;   // < ~10s แรก ใช้ short-term ก่อน
      /* A/B Loudness Match: Δ = ความดังหลังประมวลผล − ต้นฉบับ (ตัดเกน Monitor ออก) วัดเฉพาะตอนไม่ Bypass */
      const byp = bypassed();
      if (R.abOn && !byp) { const [a1, an] = tail(R.preRing, fs), [b1, bn] = tail(R.postRing, fs);
        if (an >= 0.7 * fs && bn >= 0.7 * fs) { const mp = a1 / an / g2, mq = b1 / bn;
          if (mp > 1e-10 && mq > 1e-10) { let mg = 0; try { mg = 20 * Math.log10(Math.max(1e-3, hxAudio.monitorGain.gain.value)); } catch (e) {}
            R.abDelta += (clamp(10 * Math.log10(mq / mp) - mg, -6, 6) - R.abDelta) * 0.05; } } }
      if (byp !== R.lastBypass) { R.lastBypass = byp; hxAudio.syncDsp(); }
      /* ---- ส่วนควบคุม α: เฉพาะพรีเซ็ต Lab ---- */
      if (R.lastPreset !== state.activePreset) { R.lastPreset = state.activePreset; R.lastApply = 0; R.applied = 99; }
      if (!isLab() || !R.on) { if (R.applied !== 1) { R.applied = 1; hxAudio.syncDsp(); } return; }
      let pk = 0, ss = 0;
      for (let i = 0; i < n; i++) { const a = Math.abs(R.pre.bl[i]), b = Math.abs(R.pre.br[i]); if (a > pk) pk = a; if (b > pk) pk = b; ss += R.pre.bl[i] * R.pre.bl[i] + R.pre.br[i] * R.pre.br[i]; }
      R.ring.push([pk, ss, 2 * n]);
      const maxN = Math.ceil(0.3 * fs / n); while (R.ring.length > maxN) R.ring.shift();
      let P = 0, S = 0, N = 0; R.ring.forEach(r => { if (r[0] > P) P = r[0]; S += r[1]; N += r[2]; });
      const rms = Math.sqrt(S / Math.max(1, N));
      R.hold = rms < 3e-4;
      if (!R.hold) {
        const cf = 20 * Math.log10(P / rms); R.cf += (cf - R.cf) * 0.2;
        const tcf = clamp((R.cf - 4) / 8, 0.35, 1);
        const cand = clsOf(R.lufs); if (cand === R.cls) R.candN = 0; else if (cand === R.cand) { if (++R.candN >= 40) { R.cls = cand; R.candN = 0; } } else { R.cand = cand; R.candN = 1; }
        const t = R.cls === 'audio' ? 1 : Math.min(tcf, CLS[R.cls].a);
        R.alpha += (t - R.alpha) * (t < R.alpha ? 0.25 : 0.012);
      }
      if ((Math.abs(R.alpha - R.applied) >= 0.03 || R.applied === 99 || R.cls !== R.clsApplied) && now - R.lastApply > 150) {
        R.clsApplied = R.cls; R.applied = Math.round(R.alpha * 50) / 50; R.lastApply = now; hxAudio.syncDsp();
      }
    };
    const timer = setInterval(() => { try { tick(); } catch (e) {} }, 25);

    /* สถานะ CF ฝังในการ์ด Presets (ไม่ลอยทับเมนู/มินิเพลเยอร์/บอทท้อมชีต) แตะเพื่อเปิด/ปิด */
    const line = () => R.on ? (R.hold ? 'CF รอเสียง · α ' + Math.round(eff() * 100) + '%' : 'CF ' + R.cf.toFixed(1) + ' dB · ' + R.lufs.toFixed(1) + (R.ibl >= 100 ? ' LUFS-I · ' : ' LUFS-S · ') + CLS[R.cls].n + ' · α ' + Math.round(eff() * 100) + '%') + '  (แตะเพื่อปิด Auto-α)' : 'CF Auto-α ปิดอยู่ (แตะเพื่อเปิด)';
    const abLine = () => 'A/B ชดเชยความดัง: ' + (R.abOn ? 'เปิด (Δ ' + (R.abDelta >= 0 ? '+' : '') + R.abDelta.toFixed(1) + ' dB)' : 'ปิด');
    const upd = (id, t) => { const el = document.getElementById(id); if (el && el.__t !== t) { el.__t = t; el.textContent = t; } };
    const ui = () => { try { upd('hx-lab-cf', line()); upd('hx-ab-match', abLine()); } catch (e) {} };   /* เขียน DOM เฉพาะเมื่อข้อความเปลี่ยน → ไม่กระพริบ */
    if (typeof window.hxPresetPanel === 'function') {
      const basePanel = window.hxPresetPanel;
      window.hxPresetPanel = function () {
        const h = basePanel.apply(this, arguments);
        return h + '<button type="button" id="hx-ab-match" onclick="hxABMatch.enable(!hxABMatch.on())" class="hxp-now-b" style="margin:6px 0 0;padding:4px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:transparent;color:inherit;font-size:10px;opacity:.85;cursor:pointer">' + abLine() + '</button>' + (isLab() ? '<button type="button" id="hx-lab-cf" onclick="hxLabCF.enable(!hxLabCF.status().on)" class="hxp-now-b" style="margin:6px 0 0;padding:4px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:transparent;color:inherit;font-size:10px;opacity:.85;cursor:pointer">' + line() + '</button>' + '<label class="hxp-now-b" style="display:flex;align-items:center;gap:6px;margin-top:6px;font-size:10px">หูฟัง <select onchange="hxLabXdcr.set(this.value)" style="flex:1;min-width:0;padding:3px 6px;border-radius:8px;background:transparent;color:inherit;border:1px solid rgba(255,255,255,.14);font-size:10px">' + Object.keys(XN).map(k => '<option value="' + k + '"' + (k === XD ? ' selected' : '') + ' style="color:#000">' + XN[k] + '</option>').join('') + '</select></label>' : '');
      };
    }
    setInterval(ui, 400);
    {   /* A/B Match: ตอน Bypass เพิ่ม/ลดเกนทางบายพาสเท่าส่วนต่างความดัง ให้ A/B ดังเท่ากัน */
      const outer = hxAudio.syncDsp;
      hxAudio.syncDsp = function () {
        const r = outer.apply(this, arguments);
        try { if (R.abOn && bypassed() && this.bypassGain) this.bypassGain.gain.setTargetAtTime(Math.pow(10, R.abDelta / 20), this.ctx.currentTime, 0.05); } catch (e) {}
        return r;
      };
      window.hxABMatch = { on: () => R.abOn, delta: () => +R.abDelta.toFixed(2), enable(v) { R.abOn = !!v; try { localStorage.setItem(ABK, R.abOn ? '1' : '0'); } catch (e) {} hxAudio.syncDsp(); ui(); } };
      try { if (typeof playTrackByIndex === 'function') { const pt = playTrackByIndex; playTrackByIndex = function () { try { iReset(); } catch (e) {} return pt.apply(this, arguments); }; } } catch (e) {}
      window.hxLoudnessReset = iReset;
    }

    window.hxLabCF = {
      enable(v) { R.on = !!v; try { localStorage.setItem(KEY, R.on ? '1' : '0'); } catch (e) {} R.applied = 99; R.lastApply = 0; hxAudio.syncDsp(); ui(); },
      status() { return { integ: R.integ == null ? null : +R.integ.toFixed(1), short: +R.stl.toFixed(1), abDelta: +R.abDelta.toFixed(2), lufs: +R.lufs.toFixed(1), cls: R.cls, on: R.on, active: isLab(), crestDb: +R.cf.toFixed(2), alpha: +R.alpha.toFixed(3), applied: R.applied, silent: R.hold }; },
      stop() { clearInterval(timer); R.on = false; R.applied = 1; hxAudio.syncDsp(); }
    };
  } catch (e) { console.warn('lab crest-factor unavailable', e); }
})();
