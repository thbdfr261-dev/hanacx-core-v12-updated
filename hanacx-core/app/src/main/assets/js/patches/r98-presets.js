/* =====================================================================
 AURA OS (+ category spec) — 32 Master Presets (30 + Harman Bass±) (full-chain, zero-leak)
 - ทุกพรีเซ็ตเขียนค่า "ครบทุกระบบ": Tone/De-esser/Limiter/Spatial + True PEQ + eq10 (คำนวณจาก PEQ)
 + Exciter/Air/Glue/3-Band/Limiter-Adaptive + Dynamic EQ 4 แบนด์ (รวม Attack/Release)
 - ไม่มีค่าค้างจากพรีเซ็ตก่อนหน้า (FX/DEQ ถูกรีเซ็ตเป็นศูนย์ทุกครั้งก่อนใส่ค่าใหม่)
 - แพตช์ AURA_FX: เก็บ Attack/Release/rel ของ Dynamic EQ (เดิม normDeq ทิ้งค่าเหล่านี้)
 - ใช้ loader/ morph/Auto-preamp/IndexedDB ของเดิมทั้งหมด ไม่แทนที่ฟังก์ชันใดๆ
 หลักฐานที่ใช้จูน: Harman IE/OE target (Olive & Welti, AES) · ISO 226:2003/2023 (fit ด้วยตัวเลข)
 · Virtual Bass/Missing Fundamental (Aalto DAFx 2020 ฯลฯ) · AES TD1008 / EBU R128 (True Peak -1 dBTP)
 ===================================================================== */
(() => {
  'use strict';
  if (window.__hxR98Presets) return;
  window.__hxR98Presets = true;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const TYPE = { l: 'lowshelf', p: 'peaking', h: 'highshelf', hp: 'highpass', lp: 'lowpass' };
  const EQ10F = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

  const CORE0 = {
    bass: 0, bassFreq: 85, mid: 0, treble: 0, mudCut: 0, clarity: 0,
    deEsserOn: true, deEsserThresh: -18, deEsserDepth: 1.5, sibilanceGuard: true, transientKeep: 50,
    bassEnhance: 0, monitorGain: 0, loudnessMatch: true, limiterOn: true, limiterCeiling: -0.3,
    width: 100, stage: 50, depth: 30, height: 0, earlyRef: 20, lateRef: 15, roomMix: 0, roomSize: 100, roomDamping: 35
  };
  const RANGE = {
    bass: [-12, 12], bassFreq: [40, 200], mid: [-12, 12], treble: [-12, 12], mudCut: [0, 12], clarity: [-6, 12],
    deEsserThresh: [-60, 0], deEsserDepth: [0, 12], transientKeep: [0, 100], bassEnhance: [0, 100],
    monitorGain: [-12, 6], limiterCeiling: [-6, 0], width: [0, 200], stage: [0, 100], depth: [0, 100],
    height: [0, 100], earlyRef: [0, 100], lateRef: [0, 100], roomMix: [0, 100], roomSize: [50, 150], roomDamping: [0, 100]
  };
  const FX0 = {
    mbX1: 160, mbX2: 3200, mbThresh: 0, mbAmount: 0, mbLow: 0, mbMid: 0, mbHigh: 0,
    exciterAmount: 0, exFreq: 110, exWarmth: 0, airAmount: 0,
    vocalDrive: 0, vocalWarmth: 30, vocalMix: 100, vocalLow: 180, vocalHigh: 6000, dblAmount: 0, dblTime: 22, dblDepth: 50, dblSpread: 80,
    glueAmount: 0, glueAttack: 12, glueRelease: 220, glueMix: 100, glueSc: 20, glueMakeup: 0,
    advRelease: 80, advLookahead: true, truePeak: true, limAdaptive: false, limClip: 0
  };
  // ช่อง Dynamic EQ ตัวเลือกปิด (ตำแหน่งตามค่าเริ่มต้นของแอป)
  const DEQ0 = [['below', 100, 1.0, 0, -32], ['above', 300, 1.2, 0, -18], ['above', 3500, 1.5, 0, -20], ['above', 9000, 0.9, 0, -24]];

  /* response (dB) ของ biquad ตาม RBJ cookbook — ใช้สร้าง eq10 จาก PEQ (แหล่งความจริงเดียว) */
  function respDb(b, f, fs = 48000) {
    const w0 = 2 * Math.PI * b.fc / fs, c = Math.cos(w0), s = Math.sin(w0);
    const A = Math.pow(10, b.gain / 40), al = s / (2 * b.q);
    let b0, b1, b2, a0, a1, a2;
    if (b.type === 'peaking') { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; }
    else if (b.type === 'lowshelf' || b.type === 'highshelf') {
      const sq = 2 * Math.sqrt(A) * al, lo = b.type === 'lowshelf', k = lo ? 1 : -1;
      b0 = A * ((A + 1) - k * (A - 1) * c + sq); b1 = k * 2 * A * ((A - 1) - k * (A + 1) * c);
      b2 = A * ((A + 1) - k * (A - 1) * c - sq); a0 = (A + 1) + k * (A - 1) * c + sq;
      a1 = -k * 2 * ((A - 1) + k * (A + 1) * c); a2 = (A + 1) + k * (A - 1) * c - sq;
    } else if (b.type === 'highpass') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
    else { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
    const w = 2 * Math.PI * f / fs, cw = Math.cos(w), sw = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = b0 + b1 * cw + b2 * c2, ni = -(b1 * sw + b2 * s2), dr = a0 + a1 * cw + a2 * c2, di = -(a1 * sw + a2 * s2);
    return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
  }
  const eq10From = bands => EQ10F.map(f => +clamp(bands.reduce((s, b) => s + (b.enabled ? respDb(b, f) : 0), 0), -12, 12).toFixed(1));

  /* ตัวสร้างพรีเซ็ต
 peq : [ชนิด, Hz, dB, Q] (l=lowshelf p=peaking h=highshelf hp=highpass lp=lowpass)
 deq : 4 ช่อง; ใส่ [mode, Hz, Q, rangeDb, threshDb, attackMs, releaseMs] = เปิด, null = ปิด */
  /* R98-T "Stack Balance" — เอนจินคำนวณ Tone stage (mudCut 280Hz Q1.65 · Bass shelf · Clarity 2.8kHz Q1.25)
 "บวก" ซ้อนกับ True PEQ ดังนั้นพรีเซ็ตที่มีทั้งสองอย่างจะตัด/เสริมซ้ำจุดเดียวกัน
 ฟังก์ชันนี้จำกัดผลรวมไม่ให้เกินเพดานต่อกลุ่ม โดยลดเฉพาะค่า Tone ส่วนเกิน (PEQ/FX/DEQ ไม่ถูกแตะ) */
  const SPEECH_LIKE = ['Podcast & Voice', 'Gaming FPS', 'Phone Speaker Boost', 'Laptop Speaker', 'Commute Boost'];
  const BASS_HEAVY = ['Bass Precision', 'EDM & Dark Trap', 'Hip-Hop Punch'];
  function balance(name, cat, c, peq) {
    const r1 = v => +v.toFixed(1);
    // 1) Presence 2–4.5kHz: Clarity + PEQ ไม่เกินเพดาน (ย่านที่หูไวที่สุดตาม ISO 226 — เกินแล้วแสบ/ล้า)
    const pres = peq.filter(t => t[0] === 'p' && t[1] >= 2000 && t[1] <= 4500 && t[2] > 0).map(t => t[2]);
    if (pres.length && c.clarity > 0) {
      const cap = cat === 'ref' ? 3.0 : SPEECH_LIKE.includes(name) ? 5.5 : 4.5, gp = Math.max(...pres);
      if (gp + c.clarity > cap) c.clarity = Math.max(0, r1(cap - gp));
    }
    // 2) Mud 200–360Hz: mudCut + PEQ cut รวม ≤ 4 dB (กันเสียงบาง/กลวง)
    const mud = peq.filter(t => t[0] === 'p' && t[1] >= 200 && t[1] <= 360 && t[2] < 0).map(t => -t[2]);
    if (mud.length && c.mudCut > 0) {
      const pc = Math.max(...mud);
      if (pc + c.mudCut > 4.0) c.mudCut = Math.max(0.6, r1(4.0 - pc));
    }
    // 3) Bass ≤130Hz: Bass + Bass Enhance(×0.035) + PEQ รวมไม่เกินเพดาน เพื่อเหลือ headroom ให้ Limiter
    const lows = peq.filter(t => (t[0] === 'l' || t[0] === 'p') && t[1] <= 130 && t[2] > 0).reduce((s, t) => s + t[2], 0);
    if (c.bass > 0 && lows > 0) {
      const cap = BASS_HEAVY.includes(name) ? 10.5 : cat === 'ref' ? 5.0 : 7.5, tot = c.bass + c.bassEnhance * 0.035 + lows;
      if (tot > cap) c.bass = Math.max(0, r1(c.bass - (tot - cap)));
    }
  }

  /* ===== · Category spec (PEQ min bands · Dynamic EQ · Crossfeed · Auto Loudness · Headroom) =====
 - PEQ: เติมเฉพาะหมวดที่มีแบนด์ใช้งานน้อยกว่าเกณฑ์ (vocal 6 · genre 8 · spatial 6 · util 4) ไม่แตะแบนด์ที่ตั้งไว้แล้ว
 ข้ามความถี่ที่อยู่ใกล้ของเดิม (< 0.24 oct) และไม่ซ้อน shelf/HP/LP ชนิดเดียวกัน; ถ้าทำให้พีคสุทธิสูงขึ้นเกิน 0.4 dB จะลดเกนเฉพาะแบนด์ที่เติม
 - Dynamic EQ: เติมเฉพาะ vocal/genre/spatial ที่ยังไม่มีแถบเปิดอยู่เลย (ของเดิมไม่ถูกแก้)
 - Crossfeed: vocal/genre = ON (genre กว้าง ≥130% = OFF) · ref = ON เฉพาะชื่อ headphone/IEM/over-ear/monitor · spatial/util = OFF
 (รวม Headphone Room — ใช้ Early Reflections สั้นแทน)
 - Loudness Match (A/B): ON ทุกหมวด ยกเว้น util = OFF (ระดับเกนดิบ) · ตัว LUFS Auto Loudness (loudAutoOn) ของพรีเซ็ตเดิมไม่ถูกแตะ
 - Headroom: util ที่ปิด Loudness Match ถ้าพีคสุทธิ > 6.0 dB จะลด Bass tone เท่าที่เกิน */
  const MIN_PEQ = { lab: 0, ref: 0, vocal: 6, genre: 8, spatial: 6, util: 4 };
  const PEQ_TPL = {
    vocal: [['hp', 75, 0, 0.71], ['p', 260, -1.8, 1.8], ['p', 1200, 0.8, 1.2], ['p', 2800, 2.2, 1.4], ['p', 6500, -1.2, 2.5], ['h', 12000, 1.2, 0.71]],
    genre: [['l', 65, 2.0, 0.8], ['p', 140, 1.0, 1.3], ['p', 280, -1.5, 1.6], ['p', 900, -0.5, 1.2], ['p', 2500, 1.5, 1.4], ['p', 5500, 1.0, 1.6], ['h', 11000, 1.5, 0.75], ['lp', 19500, 0, 0.71]],
    spatial: [['hp', 40, 0, 0.71], ['p', 240, -2.0, 1.7], ['p', 1800, 1.0, 1.2], ['p', 4500, 1.4, 1.5], ['h', 10500, 1.8, 0.75], ['p', 14500, 1.2, 1.4]],
    util: [['l', 85, 1.5, 0.8], ['p', 280, -1.5, 1.5], ['p', 2600, 1.8, 1.3], ['h', 10000, 1.0, 0.75]]
  };
  // [mode, Hz, Q, rangeDb, threshDb, attackMs, releaseMs] ต่อช่อง (ช่อง 0-3)
  const DEQ_TPL = {
    vocal:   [null, ['above', 270, 1.8, -3.0, -22, 12, 110], null, ['above', 6500, 2.6, -4.5, -24, 3, 45]],
    genre:   [['above', 95, 1.6, -2.5, -18, 15, 130], ['above', 320, 1.8, -2.0, -21, 10, 95], null, null],
    spatial: [null, ['above', 250, 1.6, -3.0, -21, 14, 140], null, null]
  };
  const HP_REF = /headphone|iem|harman|over-ear|monitor/i;
  const CF_SET = { vocal: { crossfeedLevelDb: 6.5, crossfeedFc: 650, crossfeedDelayUs: 260 }, genre: { crossfeedLevelDb: 9, crossfeedFc: 700, crossfeedDelayUs: 270 }, ref: { crossfeedLevelDb: 11, crossfeedFc: 600, crossfeedDelayUs: 220 } };
  const PROBES = []; for (let f = 25; f <= 18000; f *= 1.0595) PROBES.push(f);
  const toneBands = c => [
    { type: 'lowshelf', fc: c.bassFreq, gain: c.bass + (c.bassEnhance / 100) * 3.5, q: 0.71 }, { type: 'peaking', fc: 280, gain: -Math.abs(c.mudCut), q: 1.65 },
    { type: 'peaking', fc: 1000, gain: c.mid, q: 1.1 }, { type: 'highshelf', fc: 10000, gain: c.treble, q: 0.71 }, { type: 'peaking', fc: 2800, gain: c.clarity, q: 1.25 }];
  const tupleBand = t => ({ type: TYPE[t[0]], fc: t[1], gain: (t[0] === 'hp' || t[0] === 'lp') ? 0 : t[2], q: t[3] || 0.71 });
  const peakDb = (c, peq) => { const bs = toneBands(c).concat(peq.map(tupleBand)); let m = -99; PROBES.forEach(f => { const g = bs.reduce((a, b) => a + respDb(b, f), 0); if (g > m) m = g; }); return m; };
  function enrichPeq(cat, peq, c) {
    const need = MIN_PEQ[cat] || 0, out = peq.map(t => t.slice());
    const act = a => a.filter(t => t[0] !== 'p' || Math.abs(t[2]) >= 0.2).length;
    if (!need || act(out) >= need) return out;
    const base = peakDb(c, out), added = [];
    for (const tpl of PEQ_TPL[cat] || []) {
      if (act(out) >= need) break;
      if (out.some(t => Math.abs(Math.log2(t[1] / tpl[1])) < 0.24)) continue;
      if (tpl[0] !== 'p' && out.some(t => t[0] === tpl[0])) continue;
      if (tpl[0] === 'hp' && ((c.bass > 0.5 && c.bassFreq <= tpl[1] * 1.5) || out.some(t => t[2] > 0 && t[1] <= tpl[1] * 1.6))) continue; // ไม่ตัดทุ้มที่พรีเซ็ตตั้งใจบูสต์
      added.push(out.length); out.push(tpl.slice());
    }
    for (let k = 0; k < 6 && peakDb(c, out) > Math.max(base, 6.0) + 0.4; k++) added.forEach(i => { if (out[i][2] > 0) out[i][2] = +(out[i][2] * 0.6).toFixed(2); });
    return out;
  }
  const CAT = [];
  function P(name, cat, badge, desc, core, peq, fx, deq, rel) {
    const c = Object.assign({}, CORE0, core);
    c.loudnessMatch = cat !== 'util';                       // Loudness Match ON ทุกหมวด ยกเว้น util
    if (BASS_HEAVY.includes(name) && !peq.some(t => t[0] === 'hp')) peq = [['hp', 20, 0, 0.71]].concat(peq); // กรองซับโซนิก <20Hz ลดโหลด Limiter (หูฟังเล่นย่านนี้ไม่ได้อยู่แล้ว)
    peq = enrichPeq(cat, peq, c);                            // PEQ ตามเกณฑ์หมวด
    // AES TD1008 / EBU R128: ≤ -1 dBTP at codec input; -0.5 acceptable for light, dynamics-preserving presets
    const LIGHT = ['Classical Orchestra', 'Solo Piano', 'Acoustic & Jazz'];
    c.limiterCeiling = Math.min(c.limiterCeiling, cat === 'lab' ? -0.3 : ((cat === 'ref' || LIGHT.includes(name)) ? -0.5 : -1.0)); // Lab ใช้เพดานตาม PDF (−0.3/−0.5) เพราะมี True-Peak 4x + Lookahead คุมอยู่
    Object.keys(RANGE).forEach(k => { c[k] = clamp(c[k], RANGE[k][0], RANGE[k][1]); });
    balance(name, cat, c, peq);
    let guard = '';
    if (cat === 'util' && !c.loudnessMatch) {                // Auto-Headroom = พรีแอมป์ลดก่อน (≤2.2 dB) เหลือค่อยลด Bass tone
      let ex = peakDb(c, peq) + c.monitorGain - 6.0;
      if (ex > 0) { const pre = Math.min(2.2, +ex.toFixed(1)); c.monitorGain = clamp(+(c.monitorGain - pre).toFixed(1), -12, 6); ex -= pre; guard = 'Auto-Headroom: Pre-amp -' + pre.toFixed(1) + ' dB'; }
      if (ex > 0.05 && c.bass > 0) { c.bass = Math.max(0, +(c.bass - ex).toFixed(1)); guard += ' · Bass -' + ex.toFixed(1); }
    }
    // Crossfeed ตามหมวด (ค่าที่พรีเซ็ตตั้งไว้เองไม่ถูกทับ)
    fx = Object.assign({ roomBleed: 0, vBassAmount: 0, vBassFreq: 80, vBassWarm: 30 }, fx);
    const hpRoom = false; // spatial ปิด Crossfeed ทุกตัว (Headphone Room ใช้ Early Reflections สั้นแทน)
    if (!hpRoom) {
      const on = (cat === 'vocal' || cat === 'genre') ? c.width < 130 : (cat === 'ref' ? HP_REF.test(name) : (cat === 'lab' ? fx.crossfeedOn === true : false));
      fx.crossfeedOn = on;
      if (on) Object.keys(CF_SET[cat] || {}).forEach(k => { if (fx[k] === undefined) fx[k] = CF_SET[cat][k]; });
    }
    // Dynamic EQ — เติมเฉพาะหมวดที่ยังไม่มีแถบเปิดอยู่
    if (DEQ_TPL[cat] && !(deq && deq.some(Boolean))) deq = DEQ_TPL[cat].map(z => z && z.slice());
    const bands = peq.map((t, i) => ({
      id: i + 1, enabled: true, type: TYPE[t[0]], fc: t[1], gain: t[0] === 'hp' || t[0] === 'lp' ? 0 : clamp(t[2], -12, 12), q: t[3] || 0.71
    }));
    const d = deq || [null, null, null, null];
    const dq = { on: d.some(Boolean), rel: rel === true, bands: DEQ0.map((z, i) => d[i]
      ? { on: true, mode: d[i][0], fc: d[i][1], q: d[i][2], rg: d[i][3], th: d[i][4], at: d[i][5] ?? 10, rl: d[i][6] ?? 140 }
      : { on: false, mode: z[0], fc: z[1], q: z[2], rg: 0, th: z[4], at: 12, rl: 140 }) };
    CAT.push({ name, data: Object.assign({ desc, cat, badge, guard }, c, {
      eq10: eq10From(bands), peqBands: bands, fx: { dsp: Object.assign({}, FX0, fx || {}), deq: dq }
    }) });
  }

  /* ---- แพตช์ AURA_FX: เก็บ at/rl/rel ของ Dynamic EQ ---- */
  const A = window.AURA_FX;
  if (A && !A.__r98) {
    const oApply = A.apply, oGrab = A.grab;
    let userBase = null;
    const EXTRA = ['bassMonoHz', 'vBassAmount', 'vBassFreq', 'vBassWarm', 'roomBleed', 'crossfeedOn', 'crossfeedLevelDb', 'crossfeedFc', 'crossfeedDelayUs', 'loudAutoOn', 'loudTarget', 'loudMaxBoost', 'loudSafe', 'loudContinuous'];
    A.apply = function (fx) {
      const r = oApply.apply(this, arguments);
      try {
        // Headphone Crossfeed + Auto Loudness (LUFS): ตั้งเฉพาะพรีเซ็ตที่ระบุค่าไว้ ที่เหลือคงค่าของผู้ใช้
        // คืนค่าเดิมของผู้ใช้ก่อนทุกครั้ง แล้วค่อยใส่ค่าของพรีเซ็ตนี้ → ไม่มีค่าค้างข้ามพรีเซ็ต
        const ex = {};
        EXTRA.forEach(k => { if (fx && fx.dsp && fx.dsp[k] !== undefined) ex[k] = fx.dsp[k]; });
        if (userBase) Object.assign(state.dsp, sanitizeDsp(userBase));
        if (Object.keys(ex).length) {
          if (!userBase) { userBase = {}; EXTRA.forEach(k => { userBase[k] = state.dsp[k]; }); }
          Object.assign(state.dsp, sanitizeDsp(ex));
        } else userBase = null;
        hxAudio.syncDsp();
      } catch (_) {}
      try {
        if (fx && fx.deq && Array.isArray(fx.deq.bands)) {
          state.deq.rel = fx.deq.rel === true;
          fx.deq.bands.forEach((b, i) => {
            const t = state.deq.bands[i]; if (!t || !b) return;
            if (Number.isFinite(b.at)) t.at = clamp(b.at, 1, 100);
            if (Number.isFinite(b.rl)) t.rl = clamp(b.rl, 20, 1000);
          });
          localStorage.setItem('aura.deq.v1', JSON.stringify({ on: state.deq.on, rel: state.deq.rel, bands: state.deq.bands }));
          hxAudio.syncDsp();
        }
      } catch (_) {}
      return r;
    };
    A.grab = function () { const g = oGrab.apply(this, arguments); g.deq.rel = state.deq.rel === true; EXTRA.forEach(k => { if (state.dsp[k] !== undefined) g.dsp[k] = state.dsp[k]; }); return g; };
    A.__r98 = true;
  }

  /* ================= PRESET DATA (1–10) ================= */
  /* ---------- 1. REFERENCE ---------- */
  P('Studio Reference', 'ref', 'FLAT · ALL FX ZERO',
    'ราบเรียบตรงต้นฉบับ ปิด De-esser/FX/ห้องสะท้อนทั้งหมด เหลือแค่ Limiter กันพีค',
    { deEsserOn: false, transientKeep: 50, limiterCeiling: -0.3 },
    [['l', 45, 0, 0.71], ['p', 120, 0], ['p', 250, 0], ['p', 500, 0], ['p', 1000, 0], ['p', 2500, 0], ['p', 5000, 0], ['p', 8000, 0], ['h', 11000, 0, 0.71], ['p', 16000, 0]]);

  P('Harman IEM 2026', 'ref', 'HARMAN IE TARGET',
    'อิงเส้นโค้ง Harman In-Ear: เบสชั้นลึกมากกว่าแบบ Over-Ear ตัดส่วนเกิน 125–500Hz ที่หูฟังส่วนใหญ่มี คุมพีค 3–6.5kHz และเพิ่มพลังย่านสูงเหนือ 10kHz',
    { bass: 0.8, bassFreq: 65, treble: 0.5, mudCut: 1, clarity: 1.2, deEsserThresh: -20, deEsserDepth: 3, transientKeep: 72, bassEnhance: 8,
      width: 110, stage: 54, depth: 32, height: 8, earlyRef: 20, lateRef: 14, roomMix: 4, roomSize: 96, roomDamping: 42 },
    [['l', 105, 4.0, 0.7], ['p', 220, -1.5, 2.1], ['p', 850, 0.6, 1.4], ['p', 3100, 2.0, 1.3], ['p', 6500, -2.4, 3.8], ['h', 11500, 2.5, 0.71]],
    { airAmount: 12, glueAmount: 8, glueMix: 60, glueSc: 85 });

  P('Harman Over-Ear', 'ref', 'HARMAN OE TARGET',
    'อิงเส้นโค้ง Harman Over-Ear: เบสน้อยกว่าแบบ In-Ear ตามงานวิจัย เสียงร้องไม่ล้ำหน้า แหลมนุ่ม เหมาะหูฟังครอบหู',
    { bass: 0.8, bassFreq: 70, treble: 0.3, mudCut: 1, clarity: 1, deEsserThresh: -20, deEsserDepth: 2.5, transientKeep: 70, bassEnhance: 6,
      width: 112, stage: 56, depth: 34, height: 10, earlyRef: 22, lateRef: 16, roomMix: 6, roomSize: 98, roomDamping: 42 },
    [['l', 100, 1.5, 0.7], ['p', 200, -1.2, 1.4], ['p', 1000, -1.2, 1.0], ['p', 2800, 1.2, 1.2], ['p', 5800, -0.8, 3.0], ['h', 10500, 0.8, 0.71]],
    { airAmount: 10, glueAmount: 8, glueMix: 55, glueSc: 80 });

  /* R98-T: Harman segmentation (Olive et al., AES 2019): ผู้ฟัง 64% ชอบตามเป้า · 15% ชอบเบสมากกว่า · 21% ชอบเบสน้อยกว่า
 สองตัวนี้ใช้ฐาน Harman IE เดิม เปลี่ยนเฉพาะปริมาณเบสให้ตรงกลุ่มผู้ฟัง */
  P('Harman IEM Bass+', 'ref', 'HARMAN IE · MORE BASS (15%)',
    'ฐาน Harman In-Ear เพิ่มเบสต่ำกว่า 105Hz อีกราว 2dB สำหรับผู้ฟังที่ชอบเบสหนักขึ้น คุมย่านกลางและแหลมเท่าเดิม',
    { bass: 0, bassFreq: 65, treble: 0.5, mudCut: 1, clarity: 1.2, deEsserThresh: -20, deEsserDepth: 3, transientKeep: 72, bassEnhance: 8,
      width: 110, stage: 54, depth: 32, height: 8, earlyRef: 20, lateRef: 14, roomMix: 4, roomSize: 96, roomDamping: 42 },
    [['l', 105, 6.0, 0.7], ['p', 220, -1.5, 2.1], ['p', 850, 0.6, 1.4], ['p', 3100, 2.0, 1.3], ['p', 6500, -2.4, 3.8], ['h', 11500, 2.5, 0.71]],
    { airAmount: 12, glueAmount: 8, glueMix: 60, glueSc: 85 });

  P('Harman IEM Bass-', 'ref', 'HARMAN IE · LESS BASS (21%)',
    'ฐาน Harman In-Ear ลดเบสลงราว 2.5dB สำหรับผู้ฟังที่ชอบเบสเบากว่า เสียงโปร่งขึ้น คุมย่านกลางและแหลมเท่าเดิม',
    { bass: 0, bassFreq: 65, treble: 0.5, mudCut: 1, clarity: 1.2, deEsserThresh: -20, deEsserDepth: 3, transientKeep: 72, bassEnhance: 0,
      width: 110, stage: 54, depth: 32, height: 8, earlyRef: 20, lateRef: 14, roomMix: 4, roomSize: 96, roomDamping: 42 },
    [['l', 105, 1.5, 0.7], ['p', 220, -1.0, 2.1], ['p', 850, 0.6, 1.4], ['p', 3100, 2.0, 1.3], ['p', 6500, -2.4, 3.8], ['h', 11500, 2.5, 0.71]],
    { airAmount: 12, glueAmount: 8, glueMix: 60, glueSc: 85 });

  P('Harman Smooth', 'ref', 'HARMAN IE · SIBILANCE SMOOTH',
    'ฐาน Harman In-Ear + Dynamic EQ คุมเสียงซ/ส ที่ 6.8kHz เฉพาะตอนดัง สำหรับคนที่ไวต่อเสียงซิบ (เส้นโค้งอื่นเหมือน Harman IEM 2026) | อิงเส้นโค้ง Harman In-Ear: เบสชั้นลึกมากกว่าแบบ Over-Ear ตัดส่วนเกิน 125–500Hz ที่หูฟังส่วนใหญ่มี คุมพีค 3–6.5kHz และเพิ่มพลังย่านสูงเหนือ 10kHz',
    { bass: 0.8, bassFreq: 65, treble: 0.5, mudCut: 1, clarity: 1.2, deEsserThresh: -20, deEsserDepth: 3, transientKeep: 72, bassEnhance: 8,
      width: 110, stage: 54, depth: 32, height: 8, earlyRef: 20, lateRef: 14, roomMix: 4, roomSize: 96, roomDamping: 42 },
    [['l', 105, 4.0, 0.7], ['p', 220, -1.5, 2.1], ['p', 850, 0.6, 1.4], ['p', 3100, 2.0, 1.3], ['p', 6500, -2.4, 3.8], ['h', 11500, 2.5, 0.71]],
    { airAmount: 12, glueAmount: 8, glueMix: 60, glueSc: 85 },
    [null, null, null, ['above', 6800, 2.6, -2, -20, 6, 120]]);

  P('Neutral Monitor (DF)', 'ref', 'DIFFUSE-FIELD · MASTER',
    'มอนิเตอร์สนามกระจาย แยกชั้นเครื่องดนตรีแม่น คงทรานเชียนต์ต้นฉบับ',
    { bass: 0.4, bassFreq: 60, treble: 0.4, mudCut: 1, clarity: 1.2, deEsserThresh: -19, deEsserDepth: 2.2, transientKeep: 85,
      width: 106, stage: 54, depth: 32, height: 6, earlyRef: 18, lateRef: 12 },
    [['l', 40, 3.0, 0.71], ['p', 240, -1.8, 2.3], ['p', 2900, 2.4, 1.4], ['p', 6800, 0.6, 3.2], ['h', 12500, 1.0, 0.71]],
    { airAmount: 8 });

  P('Mastering Grade', 'ref', 'TRANSPARENT · -1.0 dBTP',
    'แต่งเสียงแบบมาสเตอริง บางเบา กาวเสียงนุ่ม เพิ่มอากาศนิดๆ และกันพีคจริงที่ -1 dBTP',
    { bass: 0.3, treble: 0.3, mudCut: 0.8, clarity: 0.8, deEsserThresh: -20, deEsserDepth: 2, transientKeep: 80, limiterCeiling: -1,
      width: 108, stage: 54, depth: 32, height: 6 },
    [['hp', 22, 0, 0.71], ['l', 60, 0.8, 0.71], ['p', 280, -0.9, 1.6], ['p', 3500, 0.7, 1.1], ['h', 11000, 1.0, 0.71]],
    { airAmount: 7, glueAmount: 14, glueAttack: 30, glueRelease: 180, glueMix: 50, glueSc: 70, mbAmount: 10, limAdaptive: true });

  /* ---------- 2. VOCAL & ACOUSTIC ---------- */
  P('Natural Vocal', 'vocal', 'AIR + DYNAMIC DE-ESS',
    'เสียงร้องคมชัดเป็นธรรมชาติ ตัดขุ่น 265Hz คุม ซ/ส อัตโนมัติ พร้อมประกายอากาศ',
    { bass: 1, bassFreq: 80, mid: 0.6, treble: 0.8, mudCut: 2, clarity: 3.2, deEsserThresh: -22, deEsserDepth: 4.5, transientKeep: 75, bassEnhance: 8, limiterCeiling: -0.4,
      width: 112, stage: 55, depth: 35, height: 12, earlyRef: 24, lateRef: 18, roomMix: 12, roomSize: 94, roomDamping: 45 },
    [['l', 80, 1.2, 0.71], ['p', 265, -2.8, 2.6], ['p', 1100, 0.8, 1.3], ['p', 2750, 3.4, 1.35], ['p', 6800, -2.0, 3.6], ['h', 11500, 1.6, 0.7]],
    { airAmount: 14, glueAmount: 18, glueAttack: 14, glueRelease: 200, glueMix: 75, glueSc: 90 },
    [null, ['above', 270, 2.0, -2.2, -19, 10, 160], null, ['above', 6600, 3.0, -3.0, -22, 4, 110]]);

  P('Acoustic & Jazz', 'vocal', 'INTIMATE CLUB',
    'เนื้อไม้เครื่องสาย ดับเบิลเบสอุ่นนุ่ม และบรรยากาศแจ๊สคลับขนาดกะทัดรัด',
    { bass: 1.5, bassFreq: 75, mid: 0.4, treble: 1, mudCut: 1.6, clarity: 2, deEsserThresh: -20, deEsserDepth: 2.8, transientKeep: 80, bassEnhance: 12,
      width: 122, stage: 60, depth: 44, height: 18, earlyRef: 34, lateRef: 24, roomMix: 18, roomSize: 88, roomDamping: 42 },
    [['l', 70, 2.4, 0.75], ['p', 250, -2.0, 2.2], ['p', 1600, 1.8, 1.4], ['p', 4200, 1.0, 1.6], ['h', 11000, 2.2, 0.7]],
    { airAmount: 16, glueAmount: 14, glueAttack: 20, glueRelease: 240, glueMix: 65, glueSc: 80 });

  P('Anison & J-Pop', 'vocal', 'CRISP LEAD · SIBILANCE GUARD',
    'เสียงร้องนำพุ่งใสเหนือซินธ์และกีตาร์ ตัดย่านรก 240Hz กดแหลมจัด 7.2kHz',
    { bass: 1.8, bassFreq: 65, mid: 0.3, treble: 1.2, mudCut: 2.4, clarity: 3.2, deEsserThresh: -23, deEsserDepth: 5, transientKeep: 78, bassEnhance: 20, limiterCeiling: -0.4,
      width: 124, stage: 62, depth: 38, height: 16, earlyRef: 28, lateRef: 20, roomMix: 14, roomSize: 102, roomDamping: 38 },
    [['l', 55, 3.2, 0.78], ['p', 240, -3.2, 2.4], ['p', 3200, 3.6, 1.4], ['p', 7200, -3.4, 4.2], ['h', 12000, 2.6, 0.71]],
    { airAmount: 24, glueAmount: 26, glueAttack: 10, glueRelease: 180, glueMix: 80, glueSc: 95, limAdaptive: true },
    [null, ['above', 245, 2.2, -2.0, -18, 10, 150], null, ['above', 7000, 3.2, -3.5, -21, 4, 110]]);

  P('K-Pop Gloss', 'vocal', 'GLOSSY · TIGHT LOW',
    'เงางาม ซับเบสแน่น เสียงร้องลอยเด่นเหนือบีตหนัก แหลมสวยไม่แสบ คุมด้วยกาวเร็ว',
    { bass: 1.8, bassFreq: 65, mid: 0.2, treble: 1.8, mudCut: 2, clarity: 3, deEsserThresh: -22, deEsserDepth: 4.5, transientKeep: 80, bassEnhance: 22, limiterCeiling: -0.4,
      width: 122, stage: 60, depth: 36, height: 14, earlyRef: 26, lateRef: 18, roomMix: 8, roomSize: 98 },
    [['l', 50, 4.6, 0.75], ['p', 250, -2.4, 2.2], ['p', 1800, -0.8, 1.2], ['p', 3500, 3.6, 1.4], ['p', 7500, -1.2, 4.0], ['h', 12500, 5.2, 0.7]],
    { airAmount: 22, exciterAmount: 12, exFreq: 100, glueAmount: 30, glueAttack: 8, glueRelease: 150, glueMix: 80, glueSc: 100, limAdaptive: true },
    [null, null, null, ['above', 7400, 3.2, -3.0, -21, 4, 110]]);

  P('Podcast & Voice', 'vocal', 'SPEECH · HPF 70Hz',
    'พูด/พอดแคสต์/ออดิโอบุ๊ก ตัดทุ้มรบกวน เสียงพูดแน่นชัด คุมระดับเสียงให้สม่ำเสมอ',
    { bass: 0, mid: 1.5, treble: 0, mudCut: 2.5, clarity: 3.5, deEsserThresh: -24, deEsserDepth: 5.5, transientKeep: 60, limiterCeiling: -1,
      width: 90, stage: 40, depth: 15, height: 0, earlyRef: 10, lateRef: 6, roomMix: 0 },
    [['hp', 70, 0, 0.71], ['l', 110, 1.5, 0.7], ['p', 250, -2.5, 1.8], ['p', 3200, 2.8, 1.3], ['p', 6800, -2.5, 3.5]],
    { glueAmount: 40, glueAttack: 6, glueRelease: 160, glueMix: 100, glueSc: 100, glueMakeup: 2, limAdaptive: true,
      loudAutoOn: true, loudTarget: -16, loudMaxBoost: 9, loudSafe: true, loudContinuous: false },
    [null, ['above', 280, 1.6, -2.5, -20, 8, 150], null, ['above', 7000, 3.0, -4.0, -22, 4, 100]]);

  /* ---------- 3. GENRE & CHARACTER ---------- */
  P('Bass Precision', 'genre', 'SUB EXCITER + LR4 TIGHT LOW',
    'ซับเบสลึกแน่นกระชับ เสริมฮาร์มอนิกเบสและคุมย่านต่ำด้วย 3-Band LR4 ไม่บวมทับเสียงร้อง',
    { bass: 3, bassFreq: 62, treble: 1, mudCut: 3, clarity: 2.2, deEsserThresh: -19, deEsserDepth: 2.8, transientKeep: 82, bassEnhance: 38, limiterCeiling: -0.5,
      width: 116, stage: 52, depth: 32, height: 6, earlyRef: 20, lateRef: 12, roomMix: 8, roomSize: 92, roomDamping: 42 },
    [['l', 48, 4.5, 0.72], ['p', 95, 0.8, 1.8], ['p', 245, -3.6, 2.5], ['p', 2600, 2.0, 1.4], ['h', 11000, 1.8, 0.71]],
    { exciterAmount: 44, exFreq: 85, exWarmth: 40, mbAmount: 28, mbX1: 140, mbLow: 1.5, mbHigh: 0.5, glueAmount: 22, glueSc: 100, advRelease: 65, limAdaptive: true, limClip: 16 },
    [null, ['above', 250, 1.8, -2.0, -18, 12, 140], null, null]);

  P('Warm Analog', 'genre', 'TUBE HARMONICS · GLUE',
    'ความอุ่นแบบปรีหลอดและเทปอนาล็อก เบสลึกนุ่ม กลางอิ่ม ลดความจัดจ้านย่านแหลม',
    { bass: 2.5, bassFreq: 90, mid: 0.4, treble: -1, mudCut: 1.4, clarity: 1.2, deEsserThresh: -20, deEsserDepth: 3, transientKeep: 62, bassEnhance: 26, limiterCeiling: -0.5,
      width: 110, stage: 54, depth: 42, height: 6, earlyRef: 30, lateRef: 24, roomMix: 16, roomSize: 104, roomDamping: 56 },
    [['l', 65, 3.8, 0.68], ['p', 140, 1.6, 1.1], ['p', 290, -1.8, 2.2], ['p', 4800, -1.6, 1.4], ['h', 10500, -1.8, 0.65]],
    { exciterAmount: 28, exFreq: 105, exWarmth: 65, glueAmount: 30, glueAttack: 16, glueRelease: 260, glueMix: 65, glueSc: 75 });

  P('EDM & Dark Trap', 'genre', '808 SUB IMPACT · CLUB',
    'แรงปะทะซับเบส 808 เต็มพิกัด แหลมคมใส คุมเฮดรูมด้วย Soft-Clip + Adaptive Limiter ไม่ยวบ',
    { bass: 3.5, bassFreq: 58, mid: -0.4, treble: 1.5, mudCut: 3.2, clarity: 2.2, deEsserThresh: -19, deEsserDepth: 2.5, transientKeep: 86, bassEnhance: 44, limiterCeiling: -0.5,
      width: 132, stage: 64, depth: 42, height: 22, earlyRef: 26, lateRef: 18, roomMix: 12, roomSize: 108, roomDamping: 34 },
    [['l', 38, 5.5, 0.75], ['p', 75, 2.2, 1.6], ['p', 230, -4.0, 2.5], ['p', 3500, 2.4, 1.4], ['h', 11000, 2.6, 0.72]],
    { exciterAmount: 50, exFreq: 80, exWarmth: 45, airAmount: 22, mbAmount: 34, mbX1: 130, mbX2: 3400, mbLow: 1.6, mbMid: -0.4, mbHigh: 1,
      glueAmount: 34, glueAttack: 14, glueRelease: 160, glueMix: 80, glueSc: 110, advRelease: 55, limAdaptive: true, limClip: 24 },
    [null, null, null, ['above', 8500, 1.4, -1.5, -20, 6, 120]]);

  P('Rock & Metal', 'genre', 'PUNCHY DRUMS · RIFF CLARITY',
    'หัวกระเดื่องและสแนร์พุ่งชัด แยกริฟฟ์กีตาร์ไม่บวมย่าน 320Hz คุมแฉแหลมบาดหู',
    { bass: 2.5, bassFreq: 75, mid: 1, treble: 1.2, mudCut: 3, clarity: 2.6, deEsserThresh: -20, deEsserDepth: 3, transientKeep: 88, bassEnhance: 24, limiterCeiling: -0.4,
      width: 120, stage: 58, depth: 36, height: 12, earlyRef: 24, lateRef: 16, roomMix: 10, roomSize: 98, roomDamping: 40 },
    [['l', 60, 3.5, 0.8], ['p', 130, 2.0, 1.5], ['p', 320, -3.5, 2.3], ['p', 1800, 2.8, 1.5], ['p', 4200, 2.0, 1.8], ['p', 7500, -2.5, 3.2], ['h', 12000, 1.5, 0.71]],
    { exciterAmount: 22, exFreq: 95, exWarmth: 35, airAmount: 10, glueAmount: 36, glueAttack: 18, glueRelease: 190, glueMix: 85, glueSc: 90, limAdaptive: true, limClip: 14 },
    [null, ['above', 320, 1.8, -2.0, -17, 10, 140], null, ['above', 7500, 2.6, -2.5, -20, 4, 110]]);

  P('Hip-Hop Punch', 'genre', 'KICK + VOCAL FORWARD',
    'กระเดื่อง/808 หนักแน่น เสียงแร็ปอยู่หน้าบีต ตัดย่านขุ่นและเติมแหลมสะอาด',
    { bass: 3, bassFreq: 60, mid: 1.0, treble: 0.6, mudCut: 3, clarity: 2.6, deEsserThresh: -21, deEsserDepth: 3.5, transientKeep: 85, bassEnhance: 36, limiterCeiling: -0.4,
      width: 114, stage: 56, depth: 34, height: 8, earlyRef: 22, lateRef: 14, roomMix: 6, roomSize: 94 },
    [['l', 50, 4.0, 0.75], ['p', 85, 3.0, 1.6], ['p', 280, -3.0, 2.2], ['p', 1000, 2.0, 0.9], ['p', 3200, 2.8, 1.3], ['h', 10000, 0.8, 0.7]],
    { exciterAmount: 36, exFreq: 90, exWarmth: 45, airAmount: 12, mbAmount: 22, mbLow: 1.2, glueAmount: 30, glueAttack: 18, glueRelease: 140, glueMix: 70, glueSc: 100, limAdaptive: true, limClip: 12 },
    [null, ['above', 280, 1.8, -2.0, -18, 10, 140], null, null]);

  P('Classical Orchestra', 'genre', 'FULL DYNAMICS · WIDE HALL',
    'ออร์เคสตราไดนามิกเต็ม ไม่บีบอัด เส้นเสียงนุ่มเป็นธรรมชาติ เวทีกว้างและลึก',
    { bass: 0.8, bassFreq: 65, treble: 0.8, mudCut: 1.2, clarity: 1.2, deEsserThresh: -18, deEsserDepth: 1.5, transientKeep: 92, bassEnhance: 0, limiterCeiling: -0.5,
      width: 128, stage: 78, depth: 62, height: 34, earlyRef: 46, lateRef: 40, roomMix: 24, roomSize: 126, roomDamping: 28 },
    [['hp', 25, 0, 0.71], ['l', 60, 1.0, 0.7], ['p', 250, -1.2, 1.6], ['p', 3000, 0.8, 1.0], ['h', 10500, 1.2, 0.71]],
    { airAmount: 10 });

  P('Solo Piano', 'genre', 'HAMMER ATTACK · RESONANCE',
    'เปียโนเดี่ยวเห็นค้อนกระทบสายชัด ก้องธรรมชาติ ตัดความขุ่นกลางต่ำ ไม่แข็ง',
    { bass: 0.8, bassFreq: 70, treble: 0.8, mudCut: 1.8, clarity: 1.5, deEsserOn: false, transientKeep: 90, limiterCeiling: -0.5,
      width: 118, stage: 62, depth: 48, height: 20, earlyRef: 32, lateRef: 24, roomMix: 14, roomSize: 96, roomDamping: 40 },
    [['l', 70, 1.2, 0.7], ['p', 300, -1.8, 2.0], ['p', 1800, 1.0, 1.2], ['p', 4000, 1.5, 1.3], ['h', 9500, 1.2, 0.7]],
    { airAmount: 12, glueAmount: 8, glueMix: 50, glueSc: 70 });

  P('Electronic Clean', 'genre', 'SYNTH · TECHNO · CRISP',
    'อิเล็กทรอนิกส์สะอาดคม ซับแน่น ซินธ์ใส แหลมละเอียด เวทีกว้างแต่ไม่ฟุ้ง',
    { bass: 2.2, bassFreq: 60, treble: 1.2, mudCut: 2.4, clarity: 2.4, deEsserThresh: -20, deEsserDepth: 2.5, transientKeep: 84, bassEnhance: 22, limiterCeiling: -0.4,
      width: 126, stage: 62, depth: 38, height: 14, earlyRef: 24, lateRef: 16, roomMix: 10, roomSize: 100, roomDamping: 36 },
    [['l', 45, 3.0, 0.75], ['p', 120, 1.0, 1.4], ['p', 300, -2.0, 2.0], ['p', 2500, 1.5, 1.3], ['p', 8000, 1.6, 1.5], ['h', 12500, 2.5, 0.7]],
    { exciterAmount: 24, exFreq: 100, exWarmth: 20, airAmount: 20, mbAmount: 18, mbLow: 0.8, mbHigh: 0.5, glueAmount: 22, glueAttack: 10, glueRelease: 150, glueMix: 70, glueSc: 90, limAdaptive: true });

  P('R&B Silk', 'genre', 'SMOOTH · INTIMATE VOCAL',
    'R&B/Soul นุ่มเนียน เบสกลมลึก เสียงร้องหวานอิ่ม ลดความกร้านย่านแหลม',
    { bass: 2.2, bassFreq: 70, mid: 0.5, treble: 0.4, mudCut: 1.8, clarity: 1.8, deEsserThresh: -21, deEsserDepth: 3.5, transientKeep: 66, bassEnhance: 20, limiterCeiling: -0.5,
      width: 118, stage: 58, depth: 42, height: 10, earlyRef: 28, lateRef: 22, roomMix: 14, roomSize: 100, roomDamping: 50 },
    [['l', 60, 3.0, 0.7], ['p', 150, 1.0, 1.2], ['p', 330, -2.0, 2.0], ['p', 2800, 1.8, 1.2], ['p', 7000, -1.6, 3.0], ['h', 11000, 1.0, 0.7]],
    { exciterAmount: 22, exFreq: 100, exWarmth: 55, airAmount: 10, glueAmount: 20, glueAttack: 20, glueRelease: 240, glueMix: 65, glueSc: 75 },
    [null, null, null, ['above', 7000, 2.4, -2.0, -21, 5, 120]]);

  /* ---------- 4. SPATIAL ---------- */
  P('Spatial Stage', 'spatial', '3D HOLOGRAPHIC · HALL',
    'ขยายเวทีเสียงกว้างและมิติห้องสะท้อน Early/Late แบบ True-Stereo พร้อมประกายอากาศ',
    { bass: 1.8, bassFreq: 75, mid: -0.3, treble: 1.5, mudCut: 2, clarity: 2.4, deEsserThresh: -19, deEsserDepth: 2.5, transientKeep: 72, bassEnhance: 16,
      width: 142, stage: 72, depth: 58, height: 32, earlyRef: 46, lateRef: 38, roomMix: 26, roomSize: 124, roomDamping: 30 },
    [['l', 55, 2.2, 0.72], ['p', 230, -2.4, 2.4], ['p', 2800, 2.2, 1.35], ['h', 12000, 2.4, 0.71]],
    { airAmount: 22, glueAmount: 16, glueMix: 65, glueSc: 85 });

  P('Symphonic Hall', 'spatial', '4-CH CONCERT HALL · RT60 ~2.2s',
    'โถงคอนเสิร์ตเต็มรูปแบบด้วยเอนจิน Late Tail สำหรับออร์เคสตราและไลฟ์',
    { bass: 1.5, bassFreq: 65, mid: -0.2, treble: 0.4, mudCut: 1.4, clarity: 1.2, deEsserThresh: -18, deEsserDepth: 2, transientKeep: 78, bassEnhance: 10,
      width: 136, stage: 82, depth: 68, height: 40, earlyRef: 52, lateRef: 48, roomMix: 36, roomSize: 138, roomDamping: 26 },
    [['hp', 28, 0, 0.71], ['l', 55, 2.8, 0.71], ['p', 130, 2.2, 1.0], ['p', 210, -1.4, 2.1], ['p', 2600, 0.4, 1.3], ['h', 12000, 1.8, 0.71]],
    { airAmount: 20, glueAmount: 10, glueMix: 50, glueSc: 70 });

  P('Headphone Room', 'spatial', 'SPEAKER-IN-ROOM · LOW FATIGUE',
    'จำลองฟังลำโพงในห้องด้วยเสียงสะท้อนสั้น (Early Reflections) ลดอาการเสียงติดในหัว ภาพเสียงอยู่ด้านหน้า ฟังนานไม่ล้า',
    { bass: 1, bassFreq: 70, treble: -0.3, mudCut: 1.5, clarity: 1.2, deEsserThresh: -20, deEsserDepth: 3, transientKeep: 70, bassEnhance: 8,
      width: 92, stage: 58, depth: 48, height: 14, earlyRef: 39, lateRef: 18, roomMix: 16, roomSize: 90, roomDamping: 52 },
    [['l', 70, 1.5, 0.7], ['p', 3000, 0.8, 1.2], ['h', 10000, -1.0, 0.7]],
    { airAmount: 6, glueAmount: 8, glueMix: 50, glueSc: 70, roomBleed: 28 });

  P('Cinema Wide', 'spatial', 'DIALOGUE LOCK · IMMERSIVE',
    'หนัง/ซีรีส์: บทพูดชัดตรงกลาง เอฟเฟกต์กว้างล้อมตัว ระเบิดหนักแต่ไม่กลบบทสนทนา',
    { bass: 2, bassFreq: 60, mid: 1, treble: 1, mudCut: 2, clarity: 2.8, deEsserThresh: -21, deEsserDepth: 3, transientKeep: 85, bassEnhance: 20, limiterCeiling: -1,
      width: 140, stage: 78, depth: 60, height: 38, earlyRef: 44, lateRef: 36, roomMix: 22, roomSize: 120, roomDamping: 34 },
    [['l', 45, 3.5, 0.72], ['p', 160, 1.0, 1.3], ['p', 300, -1.5, 1.8], ['p', 2000, 1.5, 1.2], ['p', 3500, 1.2, 1.3], ['h', 10000, 1.5, 0.7]],
    { mbAmount: 24, mbLow: 1.2, mbMid: 0.8, airAmount: 12, glueAmount: 18, glueAttack: 25, glueRelease: 260, glueMix: 60, glueSc: 90, limAdaptive: true },
    [['below', 90, 0.9, 3.0, -36, 12, 200], null, null, null]);

  /* ---------- 5. UTILITY, NIGHT & SPEAKERS ---------- */
  P('Late Night', 'util', 'LOUDNESS CONTOUR · -2.0 dBTP',
    'ฟังเบาตอนกลางคืน เติมเบสและแหลมสุดตามเส้นโค้ง ISO 226 (ฟังที่ ~65 phon เทียบอ้างอิง 80) ย่านกลาง 2–4kHz ไม่เติมเพราะหูไวอยู่แล้ว',
    { bass: 0.5, bassFreq: 85, mid: 0.5, treble: 0.2, mudCut: 1, clarity: 1.5, deEsserThresh: -22, deEsserDepth: 4, transientKeep: 42, bassEnhance: 20, monitorGain: -2, limiterCeiling: -2,
      width: 108, stage: 48, depth: 28, height: 4, earlyRef: 22, lateRef: 18, roomMix: 12, roomSize: 95, roomDamping: 50 },
    [['l', 160, 4.5, 0.5], ['p', 3500, -0.4, 1.0], ['h', 10000, 1.5, 0.7]],  // fit กับ ISO 226 (70 vs 80 phon) RMS 0.26 dB
    { exciterAmount: 20, exWarmth: 50, airAmount: 12, mbAmount: 35, mbLow: 1, mbMid: 0.5, mbHigh: 0.5, mbThresh: -3, glueAmount: 42, glueAttack: 8, glueRelease: 240, glueMix: 90, glueSc: 80, advRelease: 140, limAdaptive: true,
      loudAutoOn: true, loudTarget: -20, loudMaxBoost: 6, loudSafe: true, loudContinuous: false },
    [['below', 85, 0.9, 2.0, -34, 12, 200], ['above', 280, 1.5, -2.0, -18, 10, 160], null, ['below', 9500, 0.8, 1.0, -34, 12, 200]], true);

  P('Lo-Fi & Chill', 'util', 'VINYL TAPE · COZY ROOM',
    'โทนเทปวินเทจอบอุ่น ลดความคมย่านสูง ใส่ฮาร์มอนิกและบรรยากาศห้องอ่านหนังสือ',
    { bass: 2.2, bassFreq: 85, mid: 0.4, treble: -2, mudCut: 1.2, clarity: -0.5, deEsserThresh: -21, deEsserDepth: 3.5, transientKeep: 48, bassEnhance: 26, limiterCeiling: -0.6,
      width: 112, stage: 46, depth: 38, height: 0, earlyRef: 28, lateRef: 20, roomMix: 16, roomSize: 82, roomDamping: 62 },
    [['l', 75, 3.5, 0.72], ['p', 350, -1.5, 1.8], ['p', 3200, -2.2, 1.2], ['h', 8500, -4.2, 0.65]],
    { exciterAmount: 32, exFreq: 110, exWarmth: 80, glueAmount: 30, glueAttack: 14, glueRelease: 260, glueMix: 75, glueSc: 70 });

  P('Phone Speaker Boost', 'util', 'PSYCHOACOUSTIC BASS · HPF 95Hz',
    'ฮาร์มอนิกเบส (Missing Fundamental) บนลำโพงมือถือ ตัดต่ำกว่า 95Hz กันลำโพงเสียหาย คงย่าน 200–600Hz ที่ใช้สร้างภาพลวงเบส ไม่ตัด',
    { bass: 1, bassFreq: 130, mid: 1.2, treble: 1.5, mudCut: 0.5, clarity: 3, deEsserThresh: -20, deEsserDepth: 3.5, transientKeep: 70, bassEnhance: 55, limiterCeiling: -0.5,
      width: 110, stage: 50, depth: 20, height: 0, roomMix: 0 },
    [['hp', 95, 0, 0.71], ['p', 300, 1.0, 1.2], ['p', 1800, 2.0, 1.2], ['p', 3200, 3.0, 1.3], ['p', 6000, 1.5, 1.5], ['h', 10000, 2.0, 0.7]],
    { exciterAmount: 55, exFreq: 150, exWarmth: 30, glueAmount: 36, glueAttack: 8, glueRelease: 150, glueMix: 85, glueSc: 120, glueMakeup: 3, limAdaptive: true, limClip: 30, crossfeedOn: false });

  P('Laptop Speaker', 'util', 'SMALL DRIVER · HPF 120Hz',
    'ลำโพงโน้ตบุ๊ก/แท็บเล็ต: ตัดทุ้มที่ลำโพงเล็กทำไม่ได้ สร้างฮาร์มอนิกแทนการบูสต์เบสตรงๆ และคงย่าน 200–600Hz ไว้ให้ภาพลวงเบสทำงาน',
    { bass: 0.5, bassFreq: 140, mid: 1, treble: 1.2, mudCut: 0.5, clarity: 2.6, deEsserThresh: -20, deEsserDepth: 3, transientKeep: 70, bassEnhance: 48, limiterCeiling: -0.5,
      width: 118, stage: 52, depth: 20, roomMix: 0 },
    [['hp', 120, 0, 0.71], ['p', 300, 0.5, 1.2], ['p', 2000, 1.5, 1.2], ['p', 4000, 2.0, 1.3], ['h', 9000, 1.5, 0.7]],
    { exciterAmount: 45, exFreq: 130, exWarmth: 30, glueAmount: 30, glueAttack: 10, glueRelease: 170, glueMix: 80, glueSc: 110, glueMakeup: 2, limAdaptive: true, limClip: 20, crossfeedOn: false });

  P('Gaming FPS', 'util', 'FOOTSTEP CLARITY · LOW LATENCY FEEL',
    'เกมยิง: ได้ยินฝีเท้า/การรีโหลดชัด ตัดทุ้มบวม ระเบิดดังไม่กลบเสียงสำคัญ ไม่บีบไดนามิก',
    { bass: -0.5, bassFreq: 70, treble: 1.2, mudCut: 3, clarity: 3.2, deEsserOn: false, transientKeep: 95, bassEnhance: 6, limiterCeiling: -1,
      width: 120, stage: 70, depth: 40, height: 28, earlyRef: 14, lateRef: 6, roomMix: 0 },
    [['hp', 40, 0, 0.71], ['l', 60, -1.5, 0.7], ['p', 250, -2.5, 1.5], ['p', 2200, 2.5, 1.3], ['p', 3800, 3.0, 1.6], ['p', 7500, 1.5, 2.0], ['h', 11000, 1.5, 0.7]],
    { limAdaptive: true },
    [['above', 80, 1.0, -4.0, -14, 4, 180], null, null, null]);

  P('Commute Boost', 'util', 'NOISE-RESISTANT · LOUD CLARITY',
    'ฟังบนรถไฟ/ถนน: ยกเบสและความชัดให้ทะลุเสียงรบกวน บีบไดนามิกให้เสียงเบาไม่จม โดยไม่ต้องเร่งวอลลุ่ม (เป้า -13 LUFS ตามแนว WHO-ITU H.870) กันพีคที่ -1 dBTP',
    { bass: 2.5, bassFreq: 80, mid: 1, treble: 1, mudCut: 2, clarity: 3.2, deEsserThresh: -21, deEsserDepth: 3.5, transientKeep: 55, bassEnhance: 40, limiterCeiling: -1,
      width: 105, stage: 48, depth: 25, roomMix: 0 },
    [['l', 70, 4.0, 0.7], ['p', 180, 1.0, 1.3], ['p', 400, -2.6, 1.6], ['p', 2500, 2.5, 1.2], ['h', 9000, 2.0, 0.7]],
    { mbAmount: 40, mbLow: 1.5, mbMid: 0.5, glueAmount: 45, glueAttack: 6, glueRelease: 180, glueMix: 100, glueSc: 100, glueMakeup: 3, limAdaptive: true, limClip: 10,
      loudAutoOn: true, loudTarget: -13, loudMaxBoost: 6, loudSafe: true, loudContinuous: false },
    [['below', 90, 0.9, 4.0, -34, 12, 200], null, null, ['below', 9000, 0.8, 3.0, -34, 12, 200]], true);

  P('Ear Saver', 'util', 'LOW FATIGUE · -3.0 dBTP',
    'ฟังนานไม่ล้าหู: ลดพีคย่าน 3–7kHz บีบความแรงเสียงแหลม จำกัดพีคที่ -3 dBTP เหมาะฟังต่อเนื่องหลายชั่วโมง',
    { bass: 1, bassFreq: 75, treble: -1, mudCut: 1.5, clarity: 0.5, deEsserThresh: -24, deEsserDepth: 5.5, transientKeep: 35, bassEnhance: 8, monitorGain: -3, limiterCeiling: -3,
      width: 104, stage: 50, depth: 30, roomMix: 8, roomSize: 96, roomDamping: 55 },
    [['l', 60, 1.5, 0.7], ['p', 3200, -2.0, 1.2], ['p', 5500, -2.5, 1.6], ['h', 9500, -2.0, 0.7]],
    { glueAmount: 30, glueAttack: 6, glueRelease: 220, glueMix: 80, glueSc: 90, limAdaptive: true,
      loudAutoOn: true, loudTarget: -18, loudMaxBoost: 0, loudSafe: true, loudContinuous: false },
    [null, null, ['above', 3500, 1.4, -3.0, -22, 5, 120], ['above', 7000, 2.0, -3.0, -22, 5, 120]]);


  /* ===== · Theory-based presets (True PEQ 31-band, ISO 1/3-octave centres, Q 3.2; gains fitted to a target curve) ===== */
  P('Loudness Contour (ISO 226)', 'util', 'EQUAL-LOUDNESS · 60→80 PHON · 31-BAND',
    'ชดเชยเส้นความดังเท่ากัน ISO 226 เมื่อฟังเบากว่าระดับที่มิกซ์ (60 เทียบ 80 phon): เติมเบสและปรับย่าน 4kHz ให้สมดุลโทนเท่าเดิมที่ความดังต่ำ (ยกเบสสูงสุด +6.5dB)',
    { bass: 0, mid: 0, treble: 0, mudCut: 0, clarity: 0, transientKeep: 80, limiterCeiling: -1.0, width: 100, stage: 50, depth: 30, height: 0, roomMix: 0 },
    [['p', 20, 4.79, 3.2], ['p', 25, 3.26, 3.2], ['p', 31.5, 3.4, 3.2], ['p', 40, 3.29, 3.2], ['p', 50, 3.23, 3.2], ['p', 63, 3.35, 3.2], ['p', 80, 3.41, 3.2], ['p', 100, 3.15, 3.2], ['p', 125, 2.81, 3.2], ['p', 160, 2.39, 3.2], ['p', 200, 1.91, 3.2], ['p', 250, 1.58, 3.2], ['p', 315, 1.25, 3.2], ['p', 400, 0.84, 3.2], ['p', 500, 0.54, 3.2], ['p', 630, 0.25, 3.2], ['p', 800, 0.02, 3.2], ['p', 1000, 0.02, 3.2], ['p', 1250, -0.24, 3.2], ['p', 1600, -0.35, 3.2], ['p', 2000, -0.35, 3.2], ['p', 2500, -0.33, 3.2], ['p', 3150, -0.34, 3.2], ['p', 4000, -0.45, 3.2], ['p', 5000, -0.51, 3.2], ['p', 6300, -0.4, 3.2], ['p', 8000, 0.02, 3.2], ['p', 10000, 0.87, 3.2], ['p', 12500, 2.81, 3.2], ['p', 16000, 2.85, 3.2], ['p', 20000, 3.1, 3.2]], {});

  P('Warm Full Bass', 'genre', 'WARM · FULL LOW END · 31-BAND',
    'โทนอุ่นเบสเต็มแบบเสียงสบายหูที่ลำโพง/หูฟังค่ายผู้บริโภคนิยม: เบสยกลึกนุ่ม กลางผ่อน ปลายไม่แสบ (อิงงานวิจัย Olive/Harman ที่ผู้ฟังส่วนใหญ่ชอบเบสสูงกว่าเรียบราว 3–6dB; เป็นการประมาณลักษณะเสียงทั่วไป ไม่ใช่การวัดรุ่นใดรุ่นหนึ่ง)',
    { bass: 0, bassFreq: 80, mid: 0, treble: 0, mudCut: 0, clarity: 0, bassEnhance: 18, deEsserThresh: -21, deEsserDepth: 2.5, transientKeep: 72, limiterCeiling: -1.0, width: 112, stage: 54, depth: 36, height: 8, earlyRef: 24, lateRef: 16, roomMix: 10, roomSize: 96, roomDamping: 48 },
    [['p', 20, 4.05, 3.2], ['p', 25, 2.76, 3.2], ['p', 31.5, 2.89, 3.2], ['p', 40, 2.79, 3.2], ['p', 50, 2.73, 3.2], ['p', 63, 2.84, 3.2], ['p', 80, 2.79, 3.2], ['p', 100, 2.96, 3.2], ['p', 125, 2.46, 3.2], ['p', 160, 2.14, 3.2], ['p', 200, 1.5, 3.2], ['p', 250, 1.02, 3.2], ['p', 315, 0.69, 3.2], ['p', 400, 0.1, 3.2], ['p', 500, 0.12, 3.2], ['p', 630, -0.07, 3.2], ['p', 800, -0.12, 3.2], ['p', 1000, -0.23, 3.2], ['p', 1250, -0.28, 3.2], ['p', 1600, -0.34, 3.2], ['p', 2000, -0.33, 3.2], ['p', 2500, -0.55, 3.2], ['p', 3150, -0.74, 3.2], ['p', 4000, -0.89, 3.2], ['p', 5000, -1.06, 3.2], ['p', 6300, -1.31, 3.2], ['p', 8000, -1.55, 3.2], ['p', 10000, -1.86, 3.2], ['p', 12500, -2.41, 3.2], ['p', 16000, -3.18, 3.2], ['p', 20000, -3.85, 3.2]], { exciterAmount: 14, exFreq: 90, exWarmth: 40, glueAmount: 18, glueMix: 70, glueSc: 100, limAdaptive: true });

  P('House Curve (B&K / Toole)', 'ref', 'IN-ROOM TARGET · 31-BAND',
    'เส้นเป้าหมายห้องฟัง: เบสยก ~4.5dB กลางเรียบ เอียงลง ~1dB/oct เหนือ 1kHz ตามแนวงานวิจัย B&K และ Toole & Olive ให้โทนธรรมชาติแบบฟังลำโพงในห้อง',
    { bass: 0, mid: 0, treble: 0, mudCut: 0, clarity: 0, transientKeep: 85, limiterCeiling: -0.5, width: 100, stage: 50, depth: 30, height: 0, roomMix: 0 },
    [['p', 20, 3.32, 3.2], ['p', 25, 2.27, 3.2], ['p', 31.5, 2.37, 3.2], ['p', 40, 2.31, 3.2], ['p', 50, 2.26, 3.2], ['p', 63, 2.57, 3.2], ['p', 80, 1.95, 3.2], ['p', 100, 1.54, 3.2], ['p', 125, 1.25, 3.2], ['p', 160, 0.92, 3.2], ['p', 200, 0.56, 3.2], ['p', 250, 0.1, 3.2], ['p', 315, 0.2, 3.2], ['p', 400, 0.13, 3.2], ['p', 500, 0.06, 3.2], ['p', 630, -0.05, 3.2], ['p', 800, 0.01, 3.2], ['p', 1000, 0.13, 3.2], ['p', 1250, -0.16, 3.2], ['p', 1600, -0.33, 3.2], ['p', 2000, -0.49, 3.2], ['p', 2500, -0.66, 3.2], ['p', 3150, -0.87, 3.2], ['p', 4000, -1.05, 3.2], ['p', 5000, -1.23, 3.2], ['p', 6300, -1.52, 3.2], ['p', 8000, -1.79, 3.2], ['p', 10000, -2.14, 3.2], ['p', 12500, -2.75, 3.2], ['p', 16000, -3.5, 3.2], ['p', 20000, -4.24, 3.2]], {});

  P('Compact Room', 'spatial', 'EARLY-REFLECTION ROOM · SHORT TAIL · 31-BAND',
    'ห้องฟังกะทัดรัด เน้นเสียงสะท้อนต้นชัด หางเสียงเบาและมืด (ใช้ค่าห้องเล็กสุดของเอนจิน RT60 ~1.0s ระดับหางต่ำ) เสียงอยู่นอกศีรษะโดยไม่ก้อง เส้นโค้งเอียงลงเล็กน้อยตามแนว Toole',
    { bass: 0, mid: 0, treble: 0, mudCut: 0, clarity: 0, transientKeep: 84, limiterCeiling: -0.5, width: 108, stage: 48, depth: 30, height: 8, earlyRef: 44, lateRef: 8, roomMix: 16, roomSize: 65, roomDamping: 75 },
    [['p', 20, 1.11, 3.2], ['p', 25, 0.76, 3.2], ['p', 31.5, 0.79, 3.2], ['p', 40, 0.77, 3.2], ['p', 50, 0.75, 3.2], ['p', 63, 0.78, 3.2], ['p', 80, 0.87, 3.2], ['p', 100, 0.61, 3.2], ['p', 125, 0.49, 3.2], ['p', 160, 0.34, 3.2], ['p', 200, 0.11, 3.2], ['p', 250, 0.15, 3.2], ['p', 315, 0.11, 3.2], ['p', 400, 0.07, 3.2], ['p', 500, 0.04, 3.2], ['p', 630, -0.03, 3.2], ['p', 800, 0, 3.2], ['p', 1000, 0.05, 3.2], ['p', 1250, -0.06, 3.2], ['p', 1600, -0.13, 3.2], ['p', 2000, -0.19, 3.2], ['p', 2500, -0.26, 3.2], ['p', 3150, -0.34, 3.2], ['p', 4000, -0.38, 3.2], ['p', 5000, -0.54, 3.2], ['p', 6300, -0.72, 3.2], ['p', 8000, -0.9, 3.2], ['p', 10000, -1.12, 3.2], ['p', 12500, -1.48, 3.2], ['p', 16000, -1.93, 3.2], ['p', 20000, -2.51, 3.2]], { glueAmount: 8, glueMix: 50, glueSc: 80 });

  P('Jazz Club', 'spatial', 'INTIMATE CLUB · RT60 ~1.4s · 31-BAND',
    'ห้องแสดงดนตรีเล็กอบอุ่น (RT60 ~1.4s): เบสไม้และกลางอุ่น แตรและเสียงร้องมีตัวตน ปลายนุ่ม สะท้อนต้นใกล้ตัว',
    { bass: 0, mid: 0, treble: 0, mudCut: 0, clarity: 0, transientKeep: 76, limiterCeiling: -0.5, width: 120, stage: 62, depth: 48, height: 12, earlyRef: 56, lateRef: 24, roomMix: 24, roomSize: 86, roomDamping: 58 },
    [['p', 20, 0.31, 3.2], ['p', 25, 0.31, 3.2], ['p', 31.5, 0.4, 3.2], ['p', 40, 0.45, 3.2], ['p', 50, 0.52, 3.2], ['p', 63, 0.49, 3.2], ['p', 80, 0.87, 3.2], ['p', 100, 1.31, 3.2], ['p', 125, 1.08, 3.2], ['p', 160, 1.01, 3.2], ['p', 200, 0.91, 3.2], ['p', 250, 0.8, 3.2], ['p', 315, 0.76, 3.2], ['p', 400, 0.52, 3.2], ['p', 500, 0.34, 3.2], ['p', 630, -0.03, 3.2], ['p', 800, 0.35, 3.2], ['p', 1000, 0.67, 3.2], ['p', 1250, 0.43, 3.2], ['p', 1600, 0.33, 3.2], ['p', 2000, 0.32, 3.2], ['p', 2500, -0.04, 3.2], ['p', 3150, -0.35, 3.2], ['p', 4000, -0.54, 3.2], ['p', 5000, -0.76, 3.2], ['p', 6300, -1.13, 3.2], ['p', 8000, -1.14, 3.2], ['p', 10000, -1.23, 3.2], ['p', 12500, -1.81, 3.2], ['p', 16000, -2.47, 3.2], ['p', 20000, -3.09, 3.2]], { airAmount: 8, glueAmount: 12, glueMix: 55, glueSc: 80 });

  P('Cathedral Organ', 'spatial', 'VAULTED STONE · RT60 ~2.6s',
    'อาสนวิหารโค้งหิน หางเสียงยาวสุดของเอนจิน (RT60 ~2.6s): เบสออร์แกนลึก ตัด 250Hz กันความอู้ในหางเสียง เวทีสูงลอยเหนือศีรษะ เหมาะกับดนตรีศักดิ์สิทธิ์และคอรัส',
    { bass: 1.0, bassFreq: 55, mid: 0, treble: 0, mudCut: 2.2, clarity: 1.0, bassEnhance: 8, deEsserThresh: -18, deEsserDepth: 2, transientKeep: 70, limiterCeiling: -0.5, width: 140, stage: 90, depth: 78, height: 55, earlyRef: 34, lateRef: 66, roomMix: 44, roomSize: 150, roomDamping: 14 },
    [['hp', 30, 0, 0.71], ['l', 60, 1.8, 0.71], ['p', 125, 1.0, 1.1], ['p', 250, -2.6, 2.0], ['p', 2500, 0.6, 1.2], ['p', 6000, -1.0, 1.4], ['h', 11000, -0.8, 0.71]],
    { airAmount: 14, glueAmount: 8, glueMix: 50, glueSc: 70 });


  /* ===== · Psychoacoustic presets (Virtual Bass = missing fundamental; anti-masking; 31-band micro-sculpt) ===== */
  P('Phantom Bass (Small Speaker)', 'util', 'MISSING FUNDAMENTAL · SMALL DRIVERS',
    'ลำโพงเล็ก/มือถือ/แล็ปท็อปเล่นเบสต่ำไม่ได้ จึงให้สมองได้ยินเบสจากฮาร์โมนิก (Missing Fundamental): สร้างฮาร์โมนิกที่ 2–5 เท่าของเบส 60–120Hz คงที่ทุกความดัง แล้วเสริมย่าน 140–220Hz ที่ลำโพงเล่นได้ ตัดซับที่เล่นไม่ได้ออกกันแตก',
    { bass: 0, bassFreq: 85, mid: 0, treble: 0, mudCut: 1.5, clarity: 1.5, transientKeep: 78, limiterCeiling: -1.0, width: 104, stage: 50, depth: 30, height: 0, roomMix: 0 },
    [['hp', 45, 0, 0.71], ['p', 140, 2.2, 1.2], ['p', 220, 1.6, 1.3], ['p', 350, -1.8, 1.6], ['p', 2500, 1.4, 1.2], ['h', 9000, 0.8, 0.7]],
    { vBassAmount: 85, vBassFreq: 90, vBassWarm: 45, glueAmount: 12, glueMix: 60, glueSc: 100, limAdaptive: true });

  P('Phantom Bass (Headphone)', 'genre', 'VIRTUAL BASS + REAL SHELF · LOW DISTORTION',
    'เบสลึกบนหูฟังโดยไม่ต้องดันซับสุดแรง: ผสมเบสจริงอ่อนๆ (+2dB) กับ Virtual Bass 50% ให้สมองเติมโน้ตต่ำเอง ลดการกินเฮดรูมและความอู้ที่ซับสูงๆ ทำให้เบสหนักแต่ยังชัด',
    { bass: 1.5, bassFreq: 70, mid: 0, treble: 0.5, mudCut: 1.5, clarity: 1.2, transientKeep: 76, limiterCeiling: -1.0, deEsserThresh: -21, deEsserDepth: 2.5, width: 112, stage: 52, depth: 34, height: 6, earlyRef: 22, lateRef: 14, roomMix: 8, roomSize: 92, roomDamping: 50 },
    [['hp', 22, 0, 0.71], ['l', 60, 2.0, 0.75], ['p', 130, 1.2, 1.2], ['p', 210, 1.0, 1.4], ['p', 320, -1.6, 1.6], ['p', 2600, 1.0, 1.3], ['p', 6300, -0.8, 2.5], ['h', 11000, 1.0, 0.75]],
    { vBassAmount: 50, vBassFreq: 70, vBassWarm: 30, glueAmount: 14, glueMix: 65, glueSc: 100, limAdaptive: true });

  P('Tactile Kick', 'genre', 'PUNCH · TRANSIENT-LED BASS',
    'ความรู้สึกกระเดื่องตุบแน่น: การรับรู้ "พุ่ง" มาจากทรานเชียนต์ ไม่ใช่แค่ระดับเบส — ยกตัวกระเดื่อง 75Hz และเสียงคลิกหัวไม้ 3.4kHz ใช้ Glue อัตราโจมตีช้า 14ms ปล่อยจังหวะแรกผ่าน และเติม Virtual Bass เบาๆ ให้หางเสียงมีเนื้อ',
    { bass: 2.0, bassFreq: 65, mid: 0.4, treble: 0.6, mudCut: 2.0, clarity: 1.6, bassEnhance: 10, transientKeep: 92, limiterCeiling: -1.0, width: 110, stage: 52, depth: 32, height: 4, earlyRef: 20, lateRef: 12, roomMix: 6, roomSize: 90, roomDamping: 50 },
    [['hp', 24, 0, 0.71], ['l', 55, 2.2, 0.8], ['p', 75, 2.0, 1.6], ['p', 300, -2.0, 1.8], ['p', 1500, 0.6, 1.1], ['p', 3400, 2.2, 1.5], ['p', 6500, -0.8, 2.5], ['h', 11000, 0.8, 0.75]],
    { vBassAmount: 30, vBassFreq: 100, vBassWarm: 20, glueAmount: 22, glueAttack: 14, glueRelease: 160, glueMix: 70, glueSc: 120, limAdaptive: true });

  P('Clear Bass (Anti-Masking)', 'genre', 'BASS WITHOUT MASKING MIDS',
    'เบสหนักแต่เสียงกลางไม่จม: เสียงต่ำกลบเสียงสูงกว่าได้ (Upward Spread of Masking) จึงตัด 210–340Hz และใช้ Dynamic EQ กด 250Hz เฉพาะตอนเบสดัง เสริมกลาง 1.2kHz/3kHz ให้เสียงร้องลอย เบสจริงเบาๆ + Virtual Bass ฮาร์โมนิกคี่ให้นิยามเบสชัด',
    { bass: 1.2, bassFreq: 75, mid: 0.3, treble: 0.5, mudCut: 2.8, clarity: 1.4, transientKeep: 80, limiterCeiling: -1.0, width: 110, stage: 52, depth: 32, height: 5, earlyRef: 20, lateRef: 12, roomMix: 6, roomSize: 90, roomDamping: 50 },
    [['hp', 22, 0, 0.71], ['l', 50, 1.6, 0.75], ['p', 90, 1.0, 1.5], ['p', 210, -1.6, 1.8], ['p', 340, -2.4, 1.7], ['p', 1200, 0.8, 1.2], ['p', 3000, 1.2, 1.3], ['h', 10500, 0.8, 0.75]],
    { vBassAmount: 35, vBassFreq: 80, vBassWarm: 0, glueAmount: 10, glueMix: 55, glueSc: 110, limAdaptive: true },
    [null, ['above', 250, 1.6, -3.5, -20, 10, 100], null, ['above', 6500, 2.4, -2.5, -23, 4, 50]]);

  P('Detail Density (31-band)', 'genre', 'MICRO-SCULPT 1.6–16 kHz · 31-BAND',
    'จูนย่าน kHz แบบละเอียด 31 ย่านตามความไวของหู: ดันความชัดคำพูด 1.6–3.2kHz (ส่วนที่ให้ความเข้าใจคำร้อง) ลดซิบ 6.3kHz ก่อนถึงเปิดอากาศ 10–16kHz เพื่อให้ได้รายละเอียดแน่นถี่โดยไม่แสบ เสริม Air Exciter ที่ฟิลเตอร์กันเพี้ยน (ADAA)',
    { bass: 0, mid: 0, treble: 0, mudCut: 0, clarity: 0, transientKeep: 82, limiterCeiling: -1.0, width: 112, stage: 54, depth: 34, height: 8, earlyRef: 22, lateRef: 14, roomMix: 8, roomSize: 90, roomDamping: 50 },
    [['p', 20, 0, 3.2], ['p', 25, 0, 3.2], ['p', 31.5, 0, 3.2], ['p', 40, 0, 3.2], ['p', 50, 0, 3.2], ['p', 63, 0, 3.2], ['p', 80, 0, 3.2], ['p', 100, 0, 3.2], ['p', 125, 0, 3.2], ['p', 160, 0, 3.2], ['p', 200, 0, 3.2], ['p', 250, 0, 3.2], ['p', 315, 0, 3.2], ['p', 400, 0, 3.2], ['p', 500, -0.01, 3.2], ['p', 630, -0.01, 3.2], ['p', 800, -0.01, 3.2], ['p', 1000, -0.12, 3.2], ['p', 1250, 0.14, 3.2], ['p', 1600, 0.27, 3.2], ['p', 2000, 0.53, 3.2], ['p', 2500, 0.76, 3.2], ['p', 3150, 1.44, 3.2], ['p', 4000, 0.59, 3.2], ['p', 5000, -0.59, 3.2], ['p', 6300, -1.32, 3.2], ['p', 8000, -0.56, 3.2], ['p', 10000, 0.71, 3.2], ['p', 12500, 1.41, 3.2], ['p', 16000, 1.25, 3.2], ['p', 20000, 0.54, 3.2]],
    { airAmount: 20, glueAmount: 10, glueMix: 55, glueSc: 100, limAdaptive: true },
    [null, null, ['above', 3200, 1.6, -2.0, -22, 6, 70], ['above', 6500, 2.6, -3.5, -23, 3, 45]]);


  /* ===== LAB · งานวิจัย HANAC-X Monograph (LAB-01…16) · เพิ่มพรีเซ็ตใหม่ได้ไม่จำกัด: เติมแถว LAB ต่อท้ายอาร์เรย์นี้ ===== */
  const LAB_DATA = [
    ["LAB-01 Phantom Octave","MISSING FUNDAMENTAL \u00b7 f0<35Hz","Schouten 1940 / Licklider 1954: \u0e15\u0e31\u0e14\u0e0b\u0e31\u0e1a <35Hz \u0e41\u0e25\u0e49\u0e27\u0e40\u0e23\u0e48\u0e07\u0e2e\u0e32\u0e23\u0e4c\u0e42\u0e21\u0e19\u0e34\u0e01 2\u20133 \u0e40\u0e17\u0e48\u0e32 \u0e2a\u0e21\u0e2d\u0e07\u0e2a\u0e23\u0e49\u0e32\u0e07\u0e42\u0e19\u0e49\u0e15\u0e40\u0e1a\u0e2a\u0e15\u0e48\u0e33\u0e40\u0e2d\u0e07 (EQ 31Hz \u22129 / 62Hz +4.5 / 125Hz +3)",[["p", 31.5, -9, 1.4], ["p", 63, 4.5, 1.4], ["p", 125, 3, 1.4]],{"bassEnhance": 45, "width": 100, "roomMix": 0, "limiterCeiling": -0.5},{"vBassAmount": 45, "vBassFreq": 85}],
    ["LAB-02 Cochlear Unmask","UPWARD MASKING SPREAD","Wegel & Lane 1924: \u0e40\u0e08\u0e32\u0e30\u0e23\u0e48\u0e2d\u0e07 250\u2013280Hz (MudCut 6 dB, EQ250 \u22124) \u0e43\u0e2b\u0e49\u0e40\u0e2a\u0e35\u0e22\u0e07\u0e01\u0e25\u0e32\u0e07\u0e2a\u0e39\u0e07\u0e42\u0e1c\u0e25\u0e48\u0e0a\u0e31\u0e14\u0e42\u0e14\u0e22\u0e44\u0e21\u0e48\u0e1a\u0e39\u0e2a\u0e15\u0e4c\u0e41\u0e2b\u0e25\u0e21",[["p", 250, -4, 1.4]],{"mudCut": 6, "transientKeep": 55},{}],
    ["LAB-03 Zenith Pinna","MEDIAN-PLANE HRTF \u00b7 8kHz","Blauert 1969: \u0e22\u0e2d\u0e14 8kHz +5.5 \u0e40\u0e17\u0e35\u0e22\u0e1a\u0e2b\u0e25\u0e38\u0e21 1kHz \u22123.5 \u0e43\u0e2b\u0e49\u0e20\u0e32\u0e1e\u0e40\u0e2a\u0e35\u0e22\u0e07\u0e22\u0e01\u0e2a\u0e39\u0e07\u0e40\u0e2b\u0e19\u0e37\u0e2d\u0e28\u0e35\u0e23\u0e29\u0e30 (Height 85%, \u0e41\u0e2b\u0e49\u0e07\u0e2a\u0e19\u0e34\u0e17)",[["p", 1000, -3.5, 1.4], ["p", 8000, 5.5, 1.4]],{"height": 85, "roomMix": 0, "stage": 50},{}],
    ["LAB-04 Open Meatus","EAR CANAL RESONANCE \u00b7 2.7\u20133.5kHz","Shaw 1974: \u0e0a\u0e14\u0e40\u0e0a\u0e22\u0e40\u0e23\u0e42\u0e0b\u0e41\u0e19\u0e19\u0e0b\u0e4c\u0e17\u0e48\u0e2d\u0e2b\u0e39\u0e1b\u0e34\u0e14\u0e2a\u0e33\u0e2b\u0e23\u0e31\u0e1a IEM (2kHz \u22123.5 / 4kHz \u22124.5) \u0e04\u0e25\u0e32\u0e22\u0e2d\u0e32\u0e01\u0e32\u0e23\u0e2d\u0e31\u0e14\u0e41\u0e19\u0e48\u0e19\u0e43\u0e19\u0e23\u0e39\u0e2b\u0e39",[["p", 2000, -3.5, 1.4], ["p", 4000, -4.5, 1.4]],{"deEsserThresh": -18, "roomMix": 0},{}],
    ["LAB-05 60-Phon Contour","EQUAL-LOUDNESS \u00b7 ISO 226","Fletcher & Munson 1933: \u0e0a\u0e14\u0e40\u0e0a\u0e22\u0e04\u0e27\u0e32\u0e21\u0e44\u0e27\u0e15\u0e48\u0e33\u0e17\u0e35\u0e48\u0e23\u0e30\u0e14\u0e31\u0e1a\u0e1f\u0e31\u0e07\u0e40\u0e1a\u0e32 \u0e40\u0e1a\u0e2a +5 \u0e17\u0e35\u0e48 75Hz \u0e41\u0e2b\u0e25\u0e21 +3 \u0e04\u0e07\u0e44\u0e14\u0e19\u0e32\u0e21\u0e34\u0e01 100%",[["p", 31.5, 5.5, 1.4], ["p", 63, 3.5, 1.4], ["p", 125, 1.5, 1.4], ["p", 8000, 1.5, 1.4], ["p", 16000, 3, 1.4]],{"bass": 0, "bassFreq": 75, "treble": 0, "monitorGain": -3.5},{}],
    ["LAB-06 Chamber C80","EARLY LATERAL ENERGY","Barron & Marshall 1981: \u0e40\u0e23\u0e48\u0e07\u0e2a\u0e30\u0e17\u0e49\u0e2d\u0e19\u0e15\u0e49\u0e19 15\u201350ms (90%) \u0e15\u0e31\u0e14\u0e2b\u0e32\u0e07 >80ms (4%) \u0e02\u0e22\u0e32\u0e22\u0e2b\u0e49\u0e2d\u0e07\u0e42\u0e14\u0e22\u0e44\u0e21\u0e48\u0e40\u0e2a\u0e35\u0e22\u0e04\u0e27\u0e32\u0e21\u0e04\u0e21\u0e08\u0e31\u0e07\u0e2b\u0e27\u0e30",[],{"earlyRef": 90, "lateRef": 4, "roomMix": 38, "roomDamping": 75},{}],
    ["LAB-07 Rayleigh Shadow","HEAD-SHADOW ILD \u00b7 >2kHz","Rayleigh 1907: \u0e02\u0e22\u0e32\u0e22 M/S \u0e40\u0e09\u0e1e\u0e32\u0e30\u0e22\u0e48\u0e32\u0e19 >2kHz (Width 145%) \u0e23\u0e31\u0e01\u0e29\u0e32\u0e28\u0e39\u0e19\u0e22\u0e4c\u0e01\u0e25\u0e32\u0e07\u0e40\u0e1a\u0e2a \u0e44\u0e23\u0e49 Haas Delay",[],{"width": 145, "height": 60, "stage": 15, "roomMix": 0},{}],
    ["LAB-08 Pink Fractal","1/f SLOPE \u00b7 \u22123 dB/oct","Voss & Clarke 1975: \u0e04\u0e27\u0e32\u0e21\u0e0a\u0e31\u0e19 \u22123dB/octave \u0e15\u0e48\u0e2d\u0e40\u0e19\u0e37\u0e48\u0e2d\u0e07 10 \u0e41\u0e1a\u0e19\u0e14\u0e4c \u0e43\u0e2b\u0e49\u0e17\u0e38\u0e01\u0e41\u0e16\u0e1a\u0e27\u0e34\u0e01\u0e24\u0e15\u0e44\u0e14\u0e49\u0e1e\u0e25\u0e31\u0e07\u0e07\u0e32\u0e19\u0e40\u0e17\u0e48\u0e32\u0e01\u0e31\u0e19",[["p", 31.5, 3, 1.4], ["p", 63, 2.4, 1.4], ["p", 125, 1.8, 1.4], ["p", 250, 1, 1.4], ["p", 500, 0.3, 1.4], ["p", 1000, -0.4, 1.4], ["p", 2000, -1.2, 1.4], ["p", 4000, -2, 1.4], ["p", 8000, -2.8, 1.4], ["p", 16000, -3.5, 1.4]],{"width": 100, "roomMix": 0},{}],
    ["LAB-09 Harman SRF-2018","SEMI-REFLECTIVE TARGET","Olive 2013: \u0e22\u0e01\u0e40\u0e1a\u0e2a +4.5dB \u0e17\u0e35\u0e48 95Hz \u0e08\u0e33\u0e25\u0e2d\u0e07\u0e25\u0e33\u0e42\u0e1e\u0e07\u0e43\u0e19\u0e2b\u0e49\u0e2d\u0e07\u0e01\u0e36\u0e48\u0e07\u0e2a\u0e30\u0e17\u0e49\u0e2d\u0e19 \u0e25\u0e32\u0e14\u0e25\u0e07\u0e22\u0e48\u0e32\u0e19\u0e01\u0e25\u0e32\u0e07\u0e2a\u0e39\u0e07",[["p", 31.5, 5, 1.4], ["p", 63, 4, 1.4], ["p", 125, 2, 1.4], ["p", 1000, -0.5, 1.4], ["p", 2000, -1.5, 1.4], ["p", 4000, -2, 1.4], ["p", 8000, -1, 1.4]],{"bass": 4.5, "bassFreq": 95, "width": 104, "roomMix": 12, "monitorGain": -2.5},{}],
    ["LAB-10 Bauer BS2B","BINAURAL CROSSFEED \u00b7 260\u00b5s","Bauer 1961: \u0e1b\u0e49\u0e2d\u0e19\u0e02\u0e49\u0e32\u0e21\u0e0a\u0e48\u0e2d\u0e07 LPF 700Hz + \u0e2b\u0e19\u0e48\u0e27\u0e07 260\u00b5s \u0e14\u0e36\u0e07\u0e20\u0e32\u0e1e\u0e40\u0e2a\u0e35\u0e22\u0e07\u0e2d\u0e2d\u0e01\u0e2b\u0e19\u0e49\u0e32\u0e28\u0e35\u0e23\u0e29\u0e30 (Width 88%, Stage 65%)",[["p", 31.5, 0.5, 1.4], ["p", 63, 0.5, 1.4], ["p", 1000, -0.5, 1.4], ["p", 2000, -1, 1.4], ["p", 4000, -0.5, 1.4]],{"width": 88, "stage": 65, "depth": 55, "earlyRef": 35},{"crossfeedOn": true, "crossfeedLevelDb": 4.5, "crossfeedFc": 700, "crossfeedDelayUs": 260}],
    ["LAB-11 Haas Precedence","FIRST WAVEFRONT \u00b7 12\u201318ms","Wallach 1949 / Haas 1951: \u0e04\u0e25\u0e37\u0e48\u0e19\u0e15\u0e32\u0e21 12\u201318ms \u0e40\u0e1e\u0e34\u0e48\u0e21\u0e04\u0e27\u0e32\u0e21\u0e25\u0e36\u0e01\u0e42\u0e14\u0e22\u0e44\u0e21\u0e48\u0e22\u0e49\u0e32\u0e22\u0e17\u0e34\u0e28 (Stage 78%, Depth 82%)",[],{"stage": 78, "depth": 82, "earlyRef": 72, "lateRef": 8},{}],
    ["LAB-12 Transient Window","TEMPORAL MASKING","Paterson 2015: \u0e40\u0e1b\u0e34\u0e14\u0e2b\u0e31\u0e27\u0e42\u0e19\u0e49\u0e15 100% \u0e25\u0e14\u0e2b\u0e32\u0e07\u0e1a\u0e14\u0e1a\u0e31\u0e07\u0e44\u0e1b\u0e02\u0e49\u0e32\u0e07\u0e2b\u0e19\u0e49\u0e32 MudCut 2, De-Esser \u221220",[["p", 250, -2, 1.4], ["p", 2000, 1, 1.4], ["p", 8000, 1.5, 1.4], ["p", 16000, 1, 1.4]],{"transientKeep": 100, "deEsserThresh": -20, "mudCut": 2},{}],
    ["LAB-13 Interaural Phase","LF ITD LOCK \u00b7 <250Hz","Wightman & Kistler 1992: \u0e23\u0e27\u0e21\u0e40\u0e1f\u0e2a\u0e40\u0e1a\u0e2a <250Hz \u0e43\u0e2b\u0e49\u0e41\u0e19\u0e48\u0e19\u0e15\u0e23\u0e07\u0e01\u0e25\u0e32\u0e07 \u0e04\u0e07\u0e01\u0e27\u0e49\u0e32\u0e07\u0e40\u0e09\u0e1e\u0e32\u0e30\u0e01\u0e25\u0e32\u0e07\u0e2a\u0e39\u0e07 (Width 94%)",[["p", 31.5, 1, 1.4], ["p", 63, 1.5, 1.4], ["p", 125, 1, 1.4]],{"width": 94, "stage": 35, "bass": 1.5, "bassFreq": 120},{}],
    ["LAB-14 Diffuse HRTF","DIFFUSE-FIELD REFERENCE","Theile 1986: \u0e0a\u0e14\u0e40\u0e0a\u0e22\u0e2a\u0e19\u0e32\u0e21\u0e40\u0e2a\u0e35\u0e22\u0e07\u0e23\u0e2d\u0e1a\u0e17\u0e34\u0e28\u0e41\u0e25\u0e30\u0e23\u0e2d\u0e22\u0e1a\u0e32\u0e01\u0e43\u0e1a\u0e2b\u0e39 \u0e25\u0e14\u0e40\u0e2a\u0e35\u0e22\u0e07\u0e01\u0e49\u0e2d\u0e07\u0e43\u0e19\u0e01\u0e30\u0e42\u0e2b\u0e25\u0e01 (Room 18%, EarlyRef 45%)",[["p", 1000, -1, 1.4], ["p", 2000, -2.5, 1.4], ["p", 4000, -1.5, 1.4], ["p", 8000, 1.5, 1.4], ["p", 16000, 0.5, 1.4]],{"roomMix": 18, "earlyRef": 45, "height": 25, "width": 106},{}],
    ["LAB-15 Triode Harmonics","EVEN-ORDER WARMTH \u00b7 2f0","Hamm 1973: \u0e40\u0e15\u0e34\u0e21\u0e2e\u0e32\u0e23\u0e4c\u0e42\u0e21\u0e19\u0e34\u0e01\u0e04\u0e39\u0e48 2f0 \u0e40\u0e1e\u0e34\u0e48\u0e21\u0e04\u0e27\u0e32\u0e21\u0e2d\u0e38\u0e48\u0e19 \u0e21\u0e49\u0e27\u0e19\u0e1b\u0e25\u0e32\u0e22 8\u201316kHz \u0e40\u0e25\u0e47\u0e01\u0e19\u0e49\u0e2d\u0e22 (BassEnhance 55%)",[["p", 63, 0.5, 1.4], ["p", 125, 1.5, 1.4], ["p", 250, 1, 1.4], ["p", 4000, -0.5, 1.4], ["p", 8000, -1, 1.4], ["p", 16000, -1.5, 1.4]],{"bassEnhance": 55, "bass": 1.5, "bassFreq": 110},{"vBassAmount": 20, "vBassFreq": 110, "vBassWarm": 55}],
    ["LAB-16 Stapedius Relief","AUDITORY FATIGUE \u00b7 2.5\u20135kHz","Borg 1968: \u0e25\u0e14\u0e1e\u0e25\u0e31\u0e07\u0e07\u0e32\u0e19\u0e2a\u0e30\u0e2a\u0e21 2\u20135kHz + De-Esser \u221222dB (3dB) \u0e1b\u0e49\u0e2d\u0e07\u0e01\u0e31\u0e19\u0e25\u0e49\u0e32\u0e40\u0e21\u0e37\u0e48\u0e2d\u0e1f\u0e31\u0e07\u0e40\u0e01\u0e34\u0e19 2 \u0e0a\u0e21.",[["p", 250, -0.5, 1.4], ["p", 2000, -2, 1.4], ["p", 4000, -2.5, 1.4], ["p", 8000, -1.5, 1.4], ["p", 16000, -1, 1.4]],{"deEsserThresh": -22, "deEsserDepth": 3, "sibilanceGuard": true},{}]
  ];
  /* ===== LAB MATH ENGINE เส้นโค้ง EQ คำนวณจากสมการงานวิจัย แล้ว fit ลงตัวกรอง 31 แบนด์ (ISO 1/3-oct, Q 3.2) ด้วย least-squares แบบวนซ้ำ ===== */
  const ISO31 = [20,25,31.5,40,50,63,80,100,125,160,200,250,315,400,500,630,800,1000,1250,1600,2000,2500,3150,4000,5000,6300,8000,10000,12500,16000,20000];
  const lg2 = x => Math.log(x) / Math.LN2;
  const bark = f => 13 * Math.atan(0.00076 * f) + 3.5 * Math.atan(Math.pow(f / 7500, 2));        // Zwicker & Terhardt 1980
  const erb = f => 24.7 * (4.37 * f / 1000 + 1);                                                    // Glasberg & Moore 1990
  const gauss = (f, f0, g, sOct) => g * Math.exp(-Math.pow(lg2(f / f0), 2) / (2 * sOct * sOct));    // bell ใน log-frequency
  const schroeder = dz => 15.81 + 7.5 * (dz + 0.474) - 17.5 * Math.sqrt(1 + Math.pow(dz + 0.474, 2)); // Schroeder 1979 spreading (dB)
  const quarterWave = L => 343 / (4 * L);                                                           // Shaw: f = c/4L
  /* ISO 226:2003 (ตารางพารามิเตอร์ αf, Lu, Tf ที่ 29 ความถี่) — ตรวจแล้ว: Lp(60phon,1kHz)=60.0 · 40phon@100Hz=64.4 dB · @50Hz=77.8 dB */
  const ISO_F = [20,25,31.5,40,50,63,80,100,125,160,200,250,315,400,500,630,800,1000,1250,1600,2000,2500,3150,4000,5000,6300,8000,10000,12500];
  const ISO_A = [.532,.506,.480,.455,.432,.409,.387,.367,.349,.330,.315,.301,.288,.276,.267,.259,.253,.250,.246,.244,.243,.243,.243,.242,.242,.245,.254,.271,.301];
  const ISO_U = [-31.6,-27.2,-23.0,-19.1,-15.9,-13.0,-10.3,-8.1,-6.2,-4.5,-3.1,-2.0,-1.1,-0.4,0.0,0.3,0.5,0.0,-2.7,-4.1,-1.0,1.7,2.5,1.2,-2.1,-7.1,-11.2,-10.7,-3.1];
  const ISO_T = [78.5,68.7,59.5,51.1,44.0,37.5,31.5,26.5,22.1,17.9,14.4,11.4,8.6,6.2,4.4,3.0,2.2,2.4,3.5,1.7,-1.3,-4.2,-6.0,-5.4,-1.5,6.0,12.6,13.9,12.3];
  const isoSpl = (ln, i) => { const A = 4.47e-3 * (Math.pow(10, 0.025 * ln) - 1.15) + Math.pow(0.4 * Math.pow(10, (ISO_T[i] + ISO_U[i]) / 10 - 9), ISO_A[i]); return (10 / ISO_A[i]) * Math.log10(A) - ISO_U[i] + 94; };
  const isoRel = (ln, f) => {   /* SPL ที่ต้องเพิ่มเทียบ 1kHz ที่ระดับ ln phon — สอดแทรกเชิงเส้นบนแกน log-f, ค่าเกิน 12.5kHz คงที่ */
    const x = Math.min(Math.max(f, 20), 12500); let i = 0; while (i < ISO_F.length - 2 && ISO_F[i + 1] < x) i++;
    const t = (Math.log(x) - Math.log(ISO_F[i])) / (Math.log(ISO_F[i + 1]) - Math.log(ISO_F[i]));
    return (1 - t) * (isoSpl(ln, i) - ln) + t * (isoSpl(ln, i + 1) - ln); };
  const iso226Comp = f => isoRel(60, f) - isoRel(80, f);   /* ฟังเบาที่ 60 phon เทียบระดับมิกซ์ 80 phon: +10.5 dB @20Hz → −0.7 dB @4kHz → +3.2 dB @12.5kHz */
  const MATH = {
    /* LAB-01 Schouten: ตัด f0<35Hz แล้วยกฮาร์โมนิก 2f0,3f0,4f0 ของ f0=45Hz ด้วยน้ำหนัก 1/n */
    'LAB-01 Phantom Octave': f => -9 * (1 / (1 + Math.pow(f / 38, 4))) + [2, 3, 4].reduce((a, n) => a + gauss(f, 45 * n, 5.4 / n, 0.16), 0),
    /* LAB-02 Wegel&Lane: ตัดที่ 280Hz กระจายตามฟังก์ชัน Schroeder (ขาขึ้น) เทียบหน่วย Bark */
    'LAB-02 Cochlear Unmask': f => { const dz = bark(f) - bark(280); return -6.0 * Math.pow(10, (schroeder(dz) - schroeder(0)) / 20) * (dz > 0 ? 0.8 : 1); },
    /* LAB-03 Blauert: ยอด 8kHz กว้างตาม ERB, หลุม 1kHz */
    'LAB-03 Zenith Pinna': f => gauss(f, 8000, 5.5, erb(8000) / 8000 / 0.69 * 0.9) + gauss(f, 1000, -3.5, 0.3),
    /* LAB-04 Shaw: เรโซแนนซ์ท่อปลายปิด L=25mm → f=c/4L ≈ 3.43kHz ตัด 4.5dB กว้างตาม ERB */
    'LAB-04 Open Meatus': f => gauss(f, quarterWave(0.025), -4.5, 0.22) + gauss(f, 2000, -2.0, 0.3),
    /* LAB-05 ISO 226 (ค่าประมาณต่างระดับ 60 vs 80 phon): เบสขึ้นตามกำลัง, ปลายสูงเล็กน้อย */
    /* LAB-05 Fletcher–Munson/ISO 226: ผลต่างเส้นโค้งความดังเท่ากัน 60 vs 80 phon (ไม่ใช้ค่าประมาณแล้ว; PDF Graw +10.5 ตรงกับ +10.5 ที่ 20Hz) */
    'LAB-05 60-Phon Contour': f => iso226Comp(f),
    /* LAB-08 Voss&Clarke: ความชัน 1/f (−3dB/oct กำลัง) เทียบ pivot 680Hz → ปรับแบบ tilt 0.7dB/oct */
    'LAB-08 Pink Fractal': f => -0.7 * lg2(f / 680),
    /* LAB-09 Olive: low-shelf 2 ขั้ว +4.5dB ที่ 105Hz + dip presence 3kHz */
    'LAB-09 Harman SRF-2018': f => 4.5 / (1 + Math.pow(f / 105, 2)) - gauss(f, 3000, 1.8, 0.5) + gauss(f, 11000, 0.8, 0.5) * 0,
    /* LAB-13 Wightman&Kistler: ยกเบส <800Hz เพื่อรวมเฟส ITD (ลาดตามฟังก์ชัน Rayleigh 700Hz) */
    'LAB-13 Interaural Phase': f => 1.5 / (1 + Math.pow(f / 160, 2)),
    /* LAB-14 Theile: diffuse-field = รอยบาก 2kHz + ยอด 8kHz */
    'LAB-14 Diffuse HRTF': f => gauss(f, 2000, -2.5, 0.28) + gauss(f, 8000, 1.5, 0.35) - gauss(f, 1000, 1.0, 0.3),
    /* LAB-16 Borg: ลดย่านสะท้อนกล้ามเนื้อ 2.5–5kHz ถ่วงน้ำหนักด้วยความไวหู (Bark) */
    'LAB-16 Stapedius Relief': f => gauss(f, 3800, -2.6, 0.32) + gauss(f, 6300, -1.0, 0.3)
  };
  /* αdyn (§11): ปรับสเกลบูสต์ตาม Crest Factor ของแทร็ก — window.hxLabScale(ชื่อพรีเซ็ต, CF dB) คืนค่า peaking ที่ลดสเกลแล้ว (cut คงเดิม 100%) */
  window.hxLabAlpha = cf => Math.min(1, Math.max(0.35, (cf - 4) / 8));
  window.hxLabScale = (n, cf) => { const p = SOUND_LAB_PRESETS[n], a = window.hxLabAlpha(cf); return p && p.peqBands ? p.peqBands.map(b => Object.assign({}, b, { gain: b.gain > 0 ? +(b.gain * a).toFixed(2) : b.gain })) : []; };
  const fitCurve = fn => {
    const tgt = ISO31.map(fn), g = tgt.slice(), Q = 3.2;
    for (let it = 0; it < 6; it++) {
      const bs = g.map((v, i) => tupleBand(['p', ISO31[i], v, Q]));
      for (let i = 0; i < ISO31.length; i++) { const r = bs.reduce((a, b) => a + respDb(b, ISO31[i]), 0); g[i] = Math.max(-12, Math.min(12, g[i] + 0.8 * (tgt[i] - r))); }
    }
    return g.map((v, i) => ['p', ISO31[i], +v.toFixed(2), Q]).filter(t => Math.abs(t[2]) >= 0.05);
  };
  LAB_DATA.forEach(r => { if (MATH[r[0]]) { try { r[3] = fitCurve(MATH[r[0]]); r[2] += ' · คำนวณจากสมการ 31 แบนด์'; } catch (e) { console.warn('[LAB math] ' + r[0], e); } } });
  /* ===== LAB AUTO-SYSTEMS แต่ละ Lab เปิด/ปิดระบบเสียงของแอปเองตามกลไกวิจัย + คุมเฮดรูมอัตโนมัติ ===== */
  /* AUTO[ชื่อ] = { fx: ระบบที่เปิด (ค่าที่ไม่ระบุ = ปิด), deq: Dynamic EQ ['above'|'below', fc, Q, range dB, threshold dB, attack ms, release ms], why: เหตุผล } */
  const AUTO = {
    'LAB-01 Phantom Octave': { fx: { vBassAmount: 45, vBassFreq: 85, vBassWarm: 40 }, why: 'Virtual Bass แทนซับจริง ไม่ใช้ Exciter ซ้อน' },
    'LAB-02 Cochlear Unmask': { fx: {}, deq: [null, ['above', 280, 2.2, -3.0, -20, 10, 100]], why: 'Dynamic EQ: การบดบังขาขึ้นรุนแรงตามระดับเสียง จึงตัดเพิ่มเฉพาะตอนดัง' },
    'LAB-03 Zenith Pinna': { fx: { airAmount: 14 }, why: 'Air เสริมแสงยอด 8kHz ให้ภาพเสียงสูงขึ้น (ไม่ใช้ห้อง)' },
    'LAB-04 Open Meatus': { fx: {}, deq: [null, null, ['above', 3430, 1.5, -2.5, -22, 5, 80]], why: 'Dynamic EQ คุมเรโซแนนซ์ท่อหู 3.4kHz เฉพาะตอนพีค' },
    'LAB-05 60-Phon Contour': { fx: { loudAutoOn: true, loudTarget: -14, limAdaptive: true }, why: 'Auto Loudness ปรับ contour ตามความดังจริง' },
    'LAB-06 Chamber C80': { fx: { glueAmount: 6, glueAttack: 30, glueRelease: 120, glueMix: 50 }, why: 'Glue อ่อนรวมหางห้องให้แน่นขึ้น' },
    'LAB-07 Rayleigh Shadow': { fx: { airAmount: 6 }, why: 'Air เบาๆ ช่วยเงาศีรษะย่านสูง' },
    'LAB-08 Pink Fractal': { fx: { glueAmount: 6, glueAttack: 40, glueRelease: 200, glueMix: 40 }, why: 'Glue คงความชัน 1/f ไม่ให้ไดนามิกกวาดสเปกตรัม' },
    'LAB-09 Harman SRF-2018': { fx: { limAdaptive: true }, deq: [['below', 100, 1.0, -2.0, -28, 12, 140]], why: 'Dynamic EQ กดเบสบวมตอนดัง (เชลฟ์ยก +4.5dB)' },
    'LAB-10 Bauer BS2B': { fx: { crossfeedOn: true, crossfeedLevelDb: 4.5, crossfeedFc: 700, crossfeedDelayUs: 260 }, why: 'Crossfeed ตามสมการ Bauer' },
    'LAB-11 Haas Precedence': { fx: {}, why: 'ปิด Crossfeed/Exciter กันบิดทิศคลื่นแรก' },
    'LAB-12 Transient Window': { fx: { glueAmount: 12, glueAttack: 30, glueRelease: 65, glueMix: 55 }, why: 'Glue โจมตีช้า 30ms ปล่อยหัวโน้ตผ่าน' },
    'LAB-13 Interaural Phase': { fx: { mbX1: 220 }, why: 'ครอสโอเวอร์ 220Hz แยกเบสกลางจากมิติ' },
    'LAB-14 Diffuse HRTF': { fx: { airAmount: 8 }, why: 'Air เสริมยอด diffuse 8kHz' },
    'LAB-15 Triode Harmonics': { fx: { exciterAmount: 35, exFreq: 110, exWarmth: 55 }, why: 'Exciter อุ่นฮาร์โมนิกคู่ (k2≫k3)' },
    'LAB-16 Stapedius Relief': { fx: { glueAmount: 0 }, deq: [null, null, ['above', 4800, 1.4, -3.0, -22, 5, 65], ['above', 6500, 1.0, -2.0, -23, 4, 50]], why: 'Dynamic De-Ess 4.8kHz กันล้าเมื่อฟังนาน' }
  };
  window.__hxLabAuto = AUTO;
  LAB_DATA.forEach(r => {
    const CEIL05 = ['LAB-01', 'LAB-03', 'LAB-05', 'LAB-09', 'LAB-15'];   /* PDF §7: บูสต์สูง → −0.5 dBFS, ที่เหลือ −0.3 dBFS */
    const core = Object.assign({ bass: 0, mid: 0, treble: 0, clarity: 0, mudCut: 0, transientKeep: 70, limiterCeiling: CEIL05.includes(r[0].slice(0, 6)) ? -0.5 : -0.3 }, r[4]);
    const a = AUTO[r[0]] || { fx: {} };
    let pk = 0; try { pk = peakDb(Object.assign({}, CORE0, core), r[3]); } catch (e) {}
    /* auto: True-Peak 4x + Lookahead เปิดทุก Lab; Adaptive Limiter เปิดเมื่อพีคคาดการณ์ >2dB (ตัว P จะลดพรีแอมป์ให้ต่อ) */
    const fx = Object.assign({ truePeak: true, advLookahead: true, limAdaptive: pk > 2.0 }, a.fx);
    P(r[0], 'lab', r[1], r[2] + ' · AUTO: ' + (a.why || 'ปิดระบบเสริมทั้งหมด'), core, r[3], fx, a.deq);
  });


  /* ================= REGISTER ================= */
  try {
    if (typeof SOUND_LAB_PRESETS === 'undefined') throw new Error('SOUND_LAB_PRESETS not found');
    const users = {};
    if (typeof userPresets === 'object' && userPresets) Object.keys(userPresets).forEach(n => { if (SOUND_LAB_PRESETS[n]) { users[n] = SOUND_LAB_PRESETS[n]; delete SOUND_LAB_PRESETS[n]; } });
    CAT.forEach(p => { SOUND_LAB_PRESETS[p.name] = Object.freeze(p.data); });
    Object.keys(users).forEach(n => { SOUND_LAB_PRESETS[n] = users[n]; });
    window.__hxR98Names = CAT.map(p => p.name);
    /* ตัวทดสอบกฎพรีเซ็ต — hxPresetSelfTest คืนรายการที่ไม่ผ่าน (ว่าง = ผ่านหมด) และรันอัตโนมัติตอนโหลด */
    window.hxPresetSelfTest = () => {
      const bad = [], tup = b => [Object.keys(TYPE).find(k => TYPE[k] === b.type), b.fc, b.gain, b.q];
      CAT.forEach(({ name, data: p }) => {
        const cat = p.cat, d = (p.fx && p.fx.dsp) || {}, bands = p.peqBands || [], deqOn = ((p.fx && p.fx.deq && p.fx.deq.bands) || []).filter(b => b.on).length;
        const act = bands.filter(b => b.enabled && (Math.abs(b.gain) >= 0.2 || b.type !== 'peaking')).length;
        const comp = p.loudnessMatch ? -Math.min(6, Math.max(0, p.bass) * 0.35 + Math.max(0, p.treble) * 0.25 + Math.max(0, p.clarity) * 0.25) : 0;
        const net = peakDb(p, bands.map(tup)) + comp + (p.monitorGain || 0);
        const chk = (ok, msg) => { if (!ok) bad.push(name + ': ' + msg); };
        chk(act >= (MIN_PEQ[cat] || 0), 'PEQ ' + act + ' < ' + MIN_PEQ[cat]);
        chk(p.loudnessMatch === (cat !== 'util'), 'Loudness Match ไม่ตรงหมวด');
        chk(p.limiterCeiling <= -0.3, 'เพดาน Limiter สูงเกิน');
        chk(net <= 6.7, 'พีคสุทธิ ' + net.toFixed(1) + ' dB เกิน 6.7');
        if (cat === 'spatial' || cat === 'util') chk(d.crossfeedOn !== true, 'Crossfeed ต้องปิด');
        if ((cat === 'vocal' || cat === 'genre') && p.width < 130) chk(d.crossfeedOn === true, 'Crossfeed ต้องเปิด');
        if (cat === 'ref' && name !== 'Harman Smooth') chk(deqOn === 0, 'ref ต้องไม่มี Dynamic EQ');
        if (cat === 'vocal' || cat === 'genre' || cat === 'spatial') chk(deqOn > 0, 'ต้องมี Dynamic EQ อย่างน้อย 1 แถบ');
        if (d.crossfeedLevelDb !== undefined) chk(d.crossfeedLevelDb >= 3 && d.crossfeedLevelDb <= 12, 'Crossfeed นอกช่วง 3–12 dB');
      });
      return bad;
    };
    try { const bad = window.hxPresetSelfTest(); if (bad.length) console.warn('preset self-test: ' + bad.length + ' ข้อไม่ผ่าน', bad); } catch (e) { console.warn('self-test error', e); }
    /* การ์ดรายละเอียดพรีเซ็ต — สร้างจากค่าจริงอัตโนมัติ (hxPresetCard(ชื่อ) คืน HTML; ว่างถ้าไม่ใช่พรีเซ็ตมาตรฐาน) */
    const CARD_REGIONS = [['ซับ', 35, 80], ['เบส', 80, 250], ['กลางล่าง', 250, 800], ['กลาง', 800, 2500], ['แหลม', 2500, 6000], ['ปลาย', 6000, 16000]];
    const CAT_FOR = { lab: 'ทดลองกลไกจิตวิทยาการได้ยินทีละมิติ แล้วสลับ Bypass เพื่อเทียบ A/B', ref: 'ฟังเทียบต้นฉบับ / มอนิเตอร์ที่ต้องการความเที่ยงตรง', vocal: 'เพลงเน้นเสียงร้อง พอดแคสต์ เสียงพูด', genre: 'ฟังเพลงแนวนี้ทั่วไปให้โทนเข้าแนว', spatial: 'ต้องการมิติ เวทีเสียง และภาพเสียงนอกศีรษะ', util: 'สถานการณ์เฉพาะ (เดินทาง ฟังเบา ลำโพงเล็ก ทดสอบ)' };
    const OFF_WHY = {
      ref: { ex: 'ไม่เติมฮาร์โมนิกสังเคราะห์ลงสัญญาณอ้างอิง', air: 'ไม่ยกปลายแหลมเกินจริง', glue: 'คงไดนามิกเรนจ์ต้นฉบับ', mb: 'ไม่เปลี่ยนสมดุลพลังงานแยกย่าน', deq: 'คงการตอบสนองคงที่', cf: 'คงการแยกช่อง L/R บริสุทธิ์', room: 'ไม่ใส่ห้อง' },
      vocal: { ex: 'กันเสียงร้องสาก/แตก', mb: 'ไม่จำเป็นกับเสียงร้อง', cf: 'มี Crossfeed อยู่แล้วหรือ Width กว้างเกิน' },
      genre: { cf: 'Width ≥130% — รักษาความกว้างเวที' },
      spatial: { cf: 'Crossfeed ผสม L/R จะทำลายเวทีและห้อง', mb: 'คอมเพรสแยกย่านทำให้ภาพเสียงแกว่ง', ex: 'ไม่เติมฮาร์โมนิกขณะสร้างมิติ' },
      util: { ex: 'ไม่เพิ่มความเพี้ยนฮาร์โมนิก', air: 'ลดความล้าหู', cf: 'ห้ามผสมช่องสัญญาณ', room: 'ไม่ใส่ห้อง' } };
    const offWhy = (cat, k) => (OFF_WHY[cat] && OFF_WHY[cat][k]) || 'ไม่จำเป็นกับโทนของพรีเซ็ตนี้';
    const hzTxt = v => v >= 1000 ? (v / 1000).toFixed(1).replace('.0', '') + ' kHz' : Math.round(v) + ' Hz';
    const deqWhy = f => f < 150 ? 'คุมเบสบวม' : f < 400 ? 'คุมกลางต่ำอู้/ก้อง' : f < 4000 ? 'คุมย่านกลางพุ่ง' : 'คุมเสียง ซ/ส และแหลมบาด';
    const sg = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1);
    window.hxPresetCard = name => {
      const p = SOUND_LAB_PRESETS[name]; if (!p || !p.fx || !p.fx.dsp || !p.cat) return '';
      const e = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const d = p.fx.dsp, cat = p.cat, bands = (p.fx.deq && p.fx.deq.bands) || [], deq = bands.filter(b => b.on);
      const bs = toneBands(p).concat((p.peqBands || []).filter(b => b.enabled));
      const reg = CARD_REGIONS.map(([n, lo, hi]) => { let a = 0, c = 0; for (let f = lo; f <= hi; f *= 1.0595) { a += bs.reduce((t, b) => t + respDb(b, f), 0); c++; } return [n, a / c]; });
      const bars = reg.map(([n, v]) => { const h = Math.min(100, Math.abs(v) / 8 * 100);
        return `<div style="flex:1;text-align:center"><div style="position:relative;height:36px"><i style="position:absolute;left:22%;right:22%;border-radius:2px;${v >= 0 ? 'bottom:50%' : 'top:50%'};height:${(h / 2).toFixed(0)}%;background:${v >= 0 ? 'var(--accent)' : 'color-mix(in srgb,currentColor 38%,transparent)'}"></i><i style="position:absolute;left:0;right:0;top:50%;height:1px;background:currentColor;opacity:.15"></i></div><div style="font-size:9px;opacity:.7">${n}</div><div style="font-size:9.5px;font-weight:600">${sg(v)}</div></div>`; }).join('');
      const on = [], off = [];
      const add = (cond, onTxt, k) => cond ? on.push(onTxt) : off.push([k, offWhy(cat, k)]);
      on.push(`PEQ ${(p.peqBands || []).filter(b => b.enabled && (Math.abs(b.gain) >= 0.2 || b.type !== 'peaking')).length} แบนด์ — ` + (cat === 'ref' ? 'ตัวกรองป้องกัน/ปรับตามเส้นเป้าหมาย' : 'ปั้นโทนหลักของพรีเซ็ต'));
      add(d.exciterAmount > 0, `Exciter เบส ${d.exciterAmount}% @ ${d.exFreq || 110} Hz — เติมเนื้อเบสให้หูฟังเล็ก`, 'ex');
      if (d.vBassAmount > 0) on.push(`Virtual Bass ${d.vBassAmount}% @ ${d.vBassFreq} Hz — ให้สมองได้ยินเบสต่ำจากฮาร์โมนิก (Missing Fundamental) คงที่ทุกความดัง`);
      add(d.airAmount > 0, `Air ${d.airAmount}% — เพิ่มประกายปลายแหลมแบบกันเพี้ยน`, 'air');
      add(d.glueAmount > 0, `Glue ${d.glueAmount}% — เชื่อมไดนามิกให้แน่นเป็นเนื้อเดียว`, 'glue');
      add(d.mbAmount > 0 || d.mbLow || d.mbMid || d.mbHigh, `3-Band — คุมเบส/กลาง/แหลมแยกย่านตามจังหวะ`, 'mb');
      add(deq.length > 0, `Dynamic EQ ${deq.length} แถบ — ` + deq.map(b => `${hzTxt(b.fc || b.freq || 0)} ${deqWhy(b.fc || b.freq || 0)}`).join(' · '), 'deq');
      add(d.crossfeedOn === true, `Crossfeed ${d.crossfeedLevelDb} dB @ ${d.crossfeedFc} Hz — ลดอาการเสียงติดในหัวบนหูฟัง`, 'cf');
      add(p.roomMix > 0, `ห้อง ${p.roomMix}% (Early ${p.earlyRef} / Late ${p.lateRef})` + (d.roomBleed ? ` + Cross Bleed ${d.roomBleed}%` : '') + ' — ให้บรรยากาศและระยะ', 'room');
      if (p.width !== 100) on.push(`Width ${p.width}%` + (p.stage > 0 ? ` · Stage ${p.stage}% · Depth ${p.depth}%` : '') + ' — ปรับความกว้าง/ลึกของเวที');
      if (p.deEsserOn) on.push(`De-Esser ${p.deEsserThresh} dB / ${p.deEsserDepth} dB — กันเสียง ซ/ส บาดหู`);
      on.push(`Limiter ${p.limiterCeiling} dBFS${d.truePeak ? ' (True-Peak)' : ''} — กันคลิปและพีคที่เกิดตอนผ่านโคเดก`);
      on.push(p.loudnessMatch ? 'Loudness Match — เทียบ A/B กับ Bypass โดยความดังเท่ากัน' : 'Raw gain — ไม่ชดเชยความดัง คงระดับเกนดิบ');
      if (d.loudAutoOn) on.push(`Auto Loudness (LUFS ${d.loudTarget}) — คุมความดังต่อเพลงให้สม่ำเสมอ`);
      let tags = [];
      if (p.bass >= 4) tags.push('เบสหนัก'); if (p.width >= 130) tags.push('เวทีกว้างมาก'); if (d.crossfeedOn) tags.push('เหมาะกับหูฟัง');
      if (d.loudAutoOn) tags.push('ความดังคงที่'); if (p.monitorGain <= -2) tags.push('ฟังเบา/กลางคืน');
      const comp = p.loudnessMatch ? -Math.min(6, Math.max(0, p.bass) * 0.35 + Math.max(0, p.treble) * 0.25 + Math.max(0, p.clarity) * 0.25) : 0;
      const net = peakDb(p, (p.peqBands || []).map(b => [Object.keys(TYPE).find(k => TYPE[k] === b.type), b.fc, b.gain, b.q])) + comp + (p.monitorGain || 0);
      const li = a => a.map(t => `<li style="margin:2px 0">${e(t)}</li>`).join('');
      const sec = (t, h) => `<div style="margin-top:8px"><div style="font-size:10px;font-weight:700;letter-spacing:.06em;opacity:.8">${t}</div>${h}</div>`;
      return `<div style="font-size:11px;line-height:1.5">`
        + sec('เหมาะกับ', `<div style="opacity:.85">${e(CAT_FOR[cat] || '')}${tags.length ? ' · ' + e(tags.join(' · ')) : ''}</div>`)
        + sec('โทนเสียงจริง (dB ต่อย่าน)', `<div style="display:flex;gap:2px;margin-top:3px">${bars}</div><div style="font-size:9px;opacity:.5;margin-top:2px">คำนวณจากเส้นโค้ง EQ รวม ไม่รวมเอฟเฟกต์ไดนามิกและห้อง</div>`)
        + sec('เปิดอยู่', `<ul style="margin:2px 0 0 14px;padding:0;opacity:.88">${li(on)}</ul>`)
        + (off.length ? sec('ปิดโดยตั้งใจ', `<ul style="margin:2px 0 0 14px;padding:0;opacity:.7">${li(off.map(([k, w]) => ({ ex: 'Exciter เบส', air: 'Air', glue: 'Glue', mb: '3-Band', deq: 'Dynamic EQ', cf: 'Crossfeed', room: 'ห้อง' }[k]) + ' — ' + w))}</ul>`) : '')
        + sec('Headroom', `<div style="opacity:.85">พีคสุทธิ ${sg(net)} dB · เพดาน ${p.limiterCeiling} dBFS${p.guard ? ' · ' + e(p.guard) : ''}</div>`)
        + `</div>`;
    };
    /* ตารางตรวจพรีเซ็ตครบทุกระบบ — เรียก hxPresetAudit ใน Console (คืนแถว + console.table) */
    window.hxPresetAudit = () => {
      const rows = Object.entries(SOUND_LAB_PRESETS).map(([n, p]) => {
        const d = (p.fx && p.fx.dsp) || {}, q = (p.fx && p.fx.deq) || { bands: [] }, pk = peakDb(p, (p.peqBands || []).map(b => [Object.keys(TYPE).find(k => TYPE[k] === b.type), b.fc, b.gain, b.q]));
        return { Preset: n, Cat: p.cat || '—', PEQ: (p.peqBands || []).filter(b => b.enabled && (Math.abs(b.gain) >= 0.2 || b.type !== 'peaking')).length,
          Exciter: d.exciterAmount ? d.exciterAmount + '%' : 'OFF', Air: d.airAmount ? d.airAmount + '%' : 'OFF', Glue: d.glueAmount ? d.glueAmount + '%' : 'OFF',
          '3-Band': d.mbAmount ? d.mbAmount + '%' : 'OFF', Limiter: (p.limiterOn !== false ? 'ON ' + p.limiterCeiling : 'OFF') + (d.limAdaptive ? ' +Adp' : ''),
          DynEQ: q.bands.filter(b => b.on).length + ' band', Crossfeed: d.crossfeedOn ? 'ON ' + (d.crossfeedLevelDb ?? '') + 'dB' : (d.crossfeedOn === false ? 'OFF' : '—'),
          LoudMatch: p.loudnessMatch ? 'ON' : 'OFF', LUFS: d.loudAutoOn ? 'ON ' + d.loudTarget : 'OFF', PeakDb: +pk.toFixed(1) };
      });
      console.table(rows); return rows;
    };
    if (typeof renderApp === 'function') renderApp();
  } catch (e) { console.warn('preset registration failed', e); }
})();
