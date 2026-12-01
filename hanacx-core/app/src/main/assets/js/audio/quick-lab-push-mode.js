/* =====================================================================
 AURA OS — QUICK LAB · PUSH MODE (MAX LOUD / NIGHT)
 Macro over existing stages: Auto-Loudness (continuous, real-time) + Glue + 3-Band + Exciter
 + True-Peak Limiter + Dynamic EQ guard + Speaker Guard (sub-bass high-pass, LR4).
 Turning it OFF restores every value it touched (snapshot).
 ===================================================================== */
(() => {
  const LS = 'aura.push.v1';
  const MODES = { max: { name: 'MAX LOUD', push: 70, target: -11, guard: 40, ceil: -1.5, clip: 30 }, night: { name: 'NIGHT', push: 50, target: -21, guard: 0, ceil: -2.0, clip: 0 } };
  const P = state.push = { on: false, mode: 'max', push: 70, target: -11, guard: 40, ceil: -1.5, harsh: true, depth: 100, auto: true, dev: 'custom', clip: 30, snap: null };
  /* Auto-Safe: ตัวลดอัตโนมัติ (ไม่เซฟ — เริ่มใหม่ทุกครั้งที่เปิดหน้า) trim = ลด Target (dB), cut = ลด Push (%), gr = Limiter GR เฉลี่ยสั้น, avg = เฉลี่ยยาว (ต้นทุนไดนามิก) */
  const A = { trim: 0, cut: 0, gr: 0, avg: 0, hi: 0, lo: 0, sp: 0 };
  /* โปรไฟล์อุปกรณ์ -> ความถี่ Speaker Guard (ค่าประมาณ: ลำโพงมือถือตอบสนองต่ำกว่า ~130 Hz น้อยมาก, บลูทูธพกพา ~60 Hz, หูฟังไม่ต้องตัด) */
  const DEVS = { phone: { n: 'มือถือ', g: 130 }, bt: { n: 'บลูทูธ', g: 60 }, head: { n: 'หูฟัง', g: 0 } };
  const C = { run: false, res: '' };            // เทียบ A/B
  const T = { sec: 0, next: 3600, ls: -70 };   // เวลาฟังขณะ Push ON (วินาที) / เตือนทุก 1 ชม. / LUFS-S แบบเรียบ
  const resetAuto = () => { A.trim = 0; A.cut = 0; A.hi = 0; A.lo = 0; A.sp = 0; };
  try { const s = JSON.parse(localStorage.getItem(LS) || 'null');
    if (s && typeof s === 'object') { P.on = s.on === true; P.mode = s.mode === 'night' ? 'night' : 'max'; ['push', 'target', 'guard', 'ceil', 'depth', 'clip'].forEach(k => { if (Number.isFinite(s[k])) P[k] = s[k]; }); P.harsh = s.harsh !== false; P.auto = s.auto !== false; P.dev = ['phone', 'bt', 'head'].includes(s.dev) ? s.dev : 'custom'; if (!Number.isFinite(s.clip)) P.clip = MODES[P.mode].clip; P.snap = (s.snap && typeof s.snap === 'object' && s.snap.d && typeof s.snap.d === 'object' && s.snap.fx) ? s.snap : null; }
  } catch (_) {}
  const save = () => { try { localStorage.setItem(LS, JSON.stringify(P)); } catch (_) {} };
  const setD = (k, v) => { const s = sanitizeDsp({ [k]: v }); if (Object.prototype.hasOwnProperty.call(s, k)) state.dsp[k] = s[k]; };
  const LOUD = ['limiterOn', 'limiterCeiling', 'truePeak', 'loudAutoOn', 'loudTarget', 'loudMaxBoost', 'loudSafe', 'loudContinuous'];
  const b = (on, fc, q, rg, th, mode) => ({ on, fc, q, rg, th, mode });
  const HARSH = [b(false, 100, 1, 4, -32, 'below'), b(true, 250, 1.1, -3, -22, 'above'), b(true, 3400, 1.6, -4, -24, 'above'), b(true, 7500, 1.2, -5, -28, 'above')];
  const NIGHT = [b(true, 90, 0.9, 5, -34, 'below'), b(false, 300, 1.2, -3, -18, 'above'), b(false, 3500, 1.5, -4, -20, 'above'), b(true, 9500, 0.8, 3, -34, 'below')];

  /* ---------- Speaker Guard: 2 x biquad high-pass (24 dB/oct) between Dynamic EQ and Master Stage ---------- */
  const OFF_HZ = 10;
  function updateGuard() {
    const h = hxAudio; if (!h.pushGuard) return;
    const f = (P.on && P.guard > 0) ? P.guard : OFF_HZ;
    h.pushGuard.forEach(n => n.frequency.setTargetAtTime(f, h.ctx.currentTime, 0.05));
  }
  /* ยอดคลื่นเหนือหัวเข่า (knee) ถูกโค้งนุ่มด้วย tanh -> Limiter ต้องอัดน้อยลง; ใต้ knee ผ่านตรง ไม่เปลี่ยนระดับ */
  const clipCurve = amt => { const n = 2048, k = 0.9 - 0.45 * (amt / 100), c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1, a = Math.abs(x); c[i] = a <= k ? x : Math.sign(x) * (k + (1 - k) * Math.tanh((a - k) / (1 - k))); }
    return c; };
  function updateClip() {
    const h = hxAudio; if (!h.pushClip) return;
    const want = (P.on && P.clip > 0) ? Math.round(P.clip) : 0;
    if (h._clipAmt === want) return; h._clipAmt = want;
    try { h.pushClip.curve = want ? clipCurve(want) : null; } catch (e) { console.warn('[Push] clip curve', e); }
  }
  hxAudio.initPushGuard = function () {
    if (this.pushGuard || !this.deqNode || !this.advNode) return;
    const mk = () => { const n = this.ctx.createBiquadFilter(); n.type = 'highpass'; n.Q.value = -3.0103; n.frequency.value = OFF_HZ; /* Q ของ high-pass ใน Web Audio เป็น dB: Butterworth = -3.0103 */ return n; };
    const a = mk(), c = mk();
    try { this.deqNode.disconnect(this.advNode); } catch (_) {}
    const sc = this.ctx.createWaveShaper(); sc.oversample = '4x';          // Soft Clip: ผ่านตรงเมื่อ curve = null
    this.deqNode.connect(a); a.connect(c); c.connect(sc); sc.connect(this.advNode);
    this.pushGuard = [a, c]; this.pushClip = sc; this._clipAmt = 0; updateGuard(); updateClip();
  };
  const prevSync = hxAudio.syncDsp.bind(hxAudio);
  hxAudio.syncDsp = function () { prevSync(); if (this.deqNode && !this.pushGuard) this.initPushGuard(); };

  /* ---------- the macro ---------- */
  const scl = bs => bs.map(x => Object.assign({}, x, { rg: Math.round(x.rg * P.depth / 10) / 10 }));
  function applyPush() {
    const t = Math.max(0, P.push - A.cut) / 100, mx = P.mode === 'max';
    const set = { glueAmount: Math.round(20 + 60 * t), mbAmount: Math.round(15 + 55 * t), exciterAmount: Math.round(mx ? 10 + 35 * t : 15 + 15 * t),
      advRelease: mx ? Math.round(250 - 150 * t) : Math.round(400 - 100 * t), advLookahead: true, truePeak: true, limiterOn: true, limiterCeiling: P.ceil,
      loudSafe: false, loudMaxBoost: mx ? 14 : 12, loudTarget: P.target - A.trim };
    Object.keys(set).forEach(k => setD(k, set[k]));
    AURA_FX.apply({ deq: mx ? (P.harsh ? { on: true, bands: scl(HARSH) } : { on: false, bands: state.deq.bands }) : { on: true, bands: scl(NIGHT) } });
    if (window.luSet) { luSet('loudContinuous', true); luSet('loudAutoOn', true); } else { setD('loudContinuous', true); setD('loudAutoOn', true); }
    state.deq.rel = true;
    hxAudio.syncDsp(); updateGuard(); updateClip();
  }
  function setOn(v) {
    if (v === P.on) return;
    resetAuto(); T.sec = 0; T.next = 3600;
    if (v) { P.snap = { fx: AURA_FX.grab(), rel: state.deq.rel === true, d: LOUD.reduce((o, k) => (o[k] = state.dsp[k], o), {}) }; P.on = true; applyPush(); }
    else {
      const s = P.snap; P.on = false;
      if (s) { Object.keys(s.d).forEach(k => setD(k, s.d[k])); AURA_FX.apply(s.fx); state.deq.rel = s.rel === true;
        if (window.luSet) { luSet('loudContinuous', !!s.d.loudContinuous); luSet('loudAutoOn', !!s.d.loudAutoOn); } }
      P.snap = null; hxAudio.syncDsp(); updateGuard(); updateClip();
    }
    save(); renderApp();
  }
  function selectMode(m) { resetAuto(); P.dev = 'custom'; P.mode = m; Object.assign(P, { push: MODES[m].push, target: MODES[m].target, guard: MODES[m].guard, ceil: MODES[m].ceil, clip: MODES[m].clip }); if (P.on) applyPush(); save(); renderApp(); }
  const fmt = { push: v => Math.round(v) + '%', target: v => v.toFixed(1) + ' LUFS', guard: v => v > 0 ? Math.round(v) + ' Hz' : 'ปิด', ceil: v => v.toFixed(1) + ' dBTP', depth: v => Math.round(v) + '%', clip: v => v > 0 ? Math.round(v) + '%' : 'ปิด' };
  const syncDevChips = () => document.querySelectorAll('[data-pdev]').forEach(b => { const on = b.dataset.pdev === P.dev; b.classList.toggle('aura-accent-pill', on); b.classList.toggle('aura-subsurface', !on); });
  /* เทียบ A/B: ปิด Push ชั่วคราว 8 วินาที วัดความต่างของ LUFS-S แล้วเปิดกลับ — ไม่ชดเชยวอลลุ่มอัตโนมัติ (ไม่มีทางรู้ระดับที่หูจริง) แต่บอกว่าต้องลดวอลลุ่มเท่าไรถึงจะเทียบแบบเท่ากัน */
  function compareAB() {
    const LU = window.AURA_LUFS || {};
    if (C.run) return;
    const show = () => { const e = document.getElementById('push-cmp'); if (e) e.textContent = C.res; };
    if (!P.on) { C.res = 'เปิด Push ก่อนแล้วค่อยเทียบ'; show(); return; }
    if (!(Number.isFinite(LU.s) && LU.s > -45)) { C.res = 'ต้องกำลังเล่นเพลงอยู่ถึงจะเทียบได้'; show(); return; }
    const lon = LU.s, ts = T.sec; C.run = true; C.res = ''; setOn(false);
    setTimeout(() => {
      const L2 = window.AURA_LUFS || {}, loff = Number.isFinite(L2.s) && L2.s > -45 ? L2.s : null;
      C.run = false; setOn(true); T.sec = ts;   // ไม่ให้การเทียบรีเซ็ตตัวนับเวลาฟัง
      C.res = loff === null ? 'วัดไม่ได้ (เสียงเงียบ/หยุดเล่น)' : 'ON ' + lon.toFixed(1) + ' vs OFF ' + loff.toFixed(1) + ' LUFS → Push ' + (lon >= loff ? 'ดังกว่า ' : 'เบากว่า ') + Math.abs(lon - loff).toFixed(1) + ' dB · ลดวอลลุ่มเครื่องลงราวนี้เพื่อเทียบแบบเท่ากัน';
      const e = document.getElementById('push-cmp'); if (e) e.textContent = C.res;
    }, 8000);
  }
  window.pushSlider = (k, raw) => { P[k] = parseFloat(raw); if (k === 'push' || k === 'target' || k === 'ceil') resetAuto();
    if (k === 'guard' && P.dev !== 'custom') { P.dev = 'custom'; syncDevChips(); } const el = document.getElementById('push-v-' + k); if (el) el.textContent = fmt[k](P[k]); if (P.on) applyPush(); save(); };
  window.pushAct = (a, v) => { if (a === 'on') setOn(!P.on); else if (a === 'mode') selectMode(v); else if (a === 'cmp') compareAB();
    else if (a === 'dev' && DEVS[v]) { P.dev = v; P.guard = DEVS[v].g; if (P.on) updateGuard(); save(); renderApp(); }
    else if (a === 'auto') { P.auto = !P.auto; if (!P.auto) { const had = A.trim || A.cut; resetAuto(); if (P.on && had) applyPush(); } save(); renderApp(); }
    else if (a === 'harsh') { P.harsh = !P.harsh; if (P.on) applyPush(); save(); renderApp(); } };

  /* ---------- Push panel now lives inside the unified LUFS card) ---------- */
  const panel = () => {
    const sl = (k, label, min, max, step, sub) => `
      <div class="flex flex-col gap-1.5">
        <div class="flex justify-between items-center text-xs"><span class="font-medium">${label}</span><span id="push-v-${k}" class="tnum font-semibold">${fmt[k](P[k])}</span></div>
        <input type="range" min="${min}" max="${max}" step="${step}" value="${P[k]}" class="hx-slider w-full" oninput="pushSlider('${k}', this.value)">
        <span class="micro-label" style="color: var(--text-secondary);">${sub}</span>
      </div>`;
    const mx = P.mode === 'max';
    return `<div id="push-panel" class="flex flex-col gap-3 p-3 aura-subsurface" style="border-radius:14px">
      <span class="text-xs font-semibold">Push · ${MODES[P.mode].name}</span>
      ${sl('push', 'Push (อัด/ดันความดัง)', 0, 100, 5, 'สูง = ความดังแน่นและสม่ำเสมอขึ้น')}
      <div class="flex flex-col gap-1.5"><span class="micro-label" style="color: var(--text-secondary);">อุปกรณ์ปลายทาง (ตั้ง Speaker Guard ให้เอง)</span>
        <div class="grid grid-cols-3 gap-2">${Object.keys(DEVS).map(k => `<button data-pdev="${k}" onclick="pushAct('dev','${k}')" class="py-1.5 aura-ctrl micro-label font-semibold ${P.dev === k ? 'aura-accent-pill' : 'aura-subsurface'}">${DEVS[k].n}</button>`).join('')}</div></div>
      ${sl('guard', 'Speaker Guard (ตัดเบสต่ำเกิน)', 0, 80, 5, 'กันลำโพงเสียงแตก/โดนเบสต่ำเกินกำลัง · 0 = ปิด')}
      ${sl('ceil', 'Ceiling (เพดานสูงสุด)', -3, -0.3, 0.1, 'Limiter แบบ True-Peak ไม่ให้เสียงเกินเพดาน')}
      ${sl('clip', 'Soft Clip (ตัดยอดคลื่นนุ่มก่อน Limiter)', 0, 100, 5, 'ลดงานของ Limiter ให้ดังขึ้นโดยอัดน้อยลง · มากไป = เสียงหยาบ')}
      ${sl('depth', 'Dynamic EQ Depth (ความแรงของ Guard)', 0, 150, 10, 'ปรับความแรงของการลดแหลม/เติมเบสใน Push · 100% = ค่าเดิม')}
      ${mx ? `<button onclick="pushAct('harsh')" class="py-1.5 aura-ctrl tnum micro-label font-semibold ${P.harsh ? 'aura-accent-pill' : 'aura-subsurface'}">Harsh Guard (Dynamic EQ ลดแหลมบาดหู): ${P.harsh ? 'ON' : 'OFF'}</button>` : ''}
      <button onclick="pushAct('auto')" class="py-1.5 aura-ctrl tnum micro-label font-semibold ${P.auto ? 'aura-accent-pill' : 'aura-subsurface'}">Auto-Safe (ลดเองเมื่อ Limiter อัดหนัก · Night: กันเสียงดังพรวด): ${P.auto ? 'ON' : 'OFF'}</button>
      <button onclick="pushAct('cmp')" class="py-1.5 aura-ctrl micro-label font-semibold aura-subsurface">เทียบ A/B 8 วิ (ปิด Push ชั่วคราว แล้วบอกความต่างของความดัง)</button>
      <span id="push-cmp" class="micro-label" style="color: var(--text-secondary);">${C.run ? 'กำลังเทียบ… Push ปิดชั่วคราว' : C.res}</span>
      <div id="push-meter" class="flex flex-col gap-2.5" style="border: 1px solid var(--border-hairline); border-radius: 12px; padding: 10px;">
        ${[['gr', 'Limiter Gain Reduction'], ['lu', 'Output vs Target'], ['dc', 'ไดนามิกที่เสียไป'], ['ds', 'เวลาฟังปลอดภัย เทียบ −14 LUFS']].map(([k, n]) => `
        <div class="flex flex-col gap-1">
          <div class="flex justify-between items-baseline gap-2 micro-label"><span style="color: var(--text-secondary);">${n}</span><span id="pm-${k}-v" class="tnum font-semibold" style="white-space: nowrap;">—</span></div>
          <div style="position: relative; height: 6px; border-radius: 3px; background: var(--border-hairline); overflow: hidden;">
            <div id="pm-${k}" style="position: absolute; left: 0; top: 0; bottom: 0; width: 0%; border-radius: 3px; background: #22c55e; transition: width 0.12s linear, background-color 0.2s;"></div>
            ${k === 'lu' ? '<div id="pm-lu-t" style="position: absolute; top: 0; bottom: 0; width: 2px; background: var(--text-primary); opacity: 0.85;"></div>' : ''}
          </div>
        </div>`).join('')}
        <span id="push-live" class="micro-label" style="color: var(--text-secondary);">—</span>
      </div>
      <span class="micro-label" style="color: var(--text-muted);">ลดวอลลุ่มเครื่องก่อนเปิด · Auto-Preamp เดิมยังคุมการบูสต์ EQ อยู่ · ฟังดังต่อเนื่องนานเสี่ยงต่อหู</span>
    </div>`;
  };
  /* fix: export AFTER `const panel` is initialised (was above it -> ReferenceError/TDZ, which aborted this whole module) */
  window.AURA_PUSH = { P, A, MODES, applyPush, setOn, selectMode, panel, resetAuto };
  const baseQL = renderQuickLabView;
  renderQuickLabView = function () { return baseQL().replace('<div class="flex flex-col gap-4">', '<div class="flex flex-col gap-4 hx-ql">'); };
  /* ---------- Auto-Safe: วงปิด Limiter GR -> ลด Target/Push ทีละน้อย แล้วค่อยๆ คืนเมื่อมีที่ว่าง ---------- */
  const GR_HI = 4.5, GR_LO = 2.5, TRIM_MAX = 6, CUT_MAX = 30;   // dB, dB, dB, %
  function autoTick() {
    const gr = Number.isFinite(hxAudio.advGr) ? hxAudio.advGr : 0;
    A.gr = A.gr * 0.7 + gr * 0.3;            // เฉลี่ยสั้น (~1.5 s)
    A.avg = A.avg * 0.97 + gr * 0.03;        // เฉลี่ยยาว (~15 s) = "ต้นทุนไดนามิก"
    if (P.on && Number.isFinite(window.AURA_LUFS && AURA_LUFS.s) && AURA_LUFS.s > -45) {
      T.sec += 0.5;
      if (T.sec >= T.next) { T.next += 3600; try { showToast('ฟังเสียงดันมาแล้ว ' + Math.round(T.sec / 3600) + ' ชม. · พักหูสักครู่หรือลดวอลลุ่มลง'); } catch (_) {} }
    }
    if (!P.on || !P.auto) return;
    if (A.gr > GR_HI) { A.hi++; A.lo = 0; } else if (A.gr < GR_LO) { A.lo++; A.hi = 0; } else { A.hi = 0; A.lo = 0; }
    let ch = false;
    const ls = window.AURA_LUFS && AURA_LUFS.s;   // Night Guard: ถ้า LUFS-S พุ่งเกิน Target +3 dB ต่อเนื่อง ~1 s ให้ลดทันทีทีละ 1 dB
    if (P.mode === 'night' && Number.isFinite(ls) && ls > -45 && ls > P.target - A.trim + 3) A.sp++; else A.sp = 0;
    if (A.sp >= 2) { A.sp = 0; if (A.trim < TRIM_MAX) { A.trim = Math.min(TRIM_MAX, A.trim + 1); ch = true; } }
    if (A.hi >= 4) {                          // อัดหนักต่อเนื่อง ~2 s -> ลด
      A.hi = 0;
      if (A.trim < TRIM_MAX) { A.trim = Math.min(TRIM_MAX, A.trim + 0.5); ch = true; }
      if (A.cut < CUT_MAX) { A.cut = Math.min(CUT_MAX, A.cut + 5); ch = true; }
    } else if (A.lo >= 12) {                  // สบาย ~6 s -> คืนทีละนิด
      A.lo = 0;
      if (A.trim > 0) { A.trim = Math.max(0, A.trim - 0.25); ch = true; }
      if (A.cut > 0) { A.cut = Math.max(0, A.cut - 2.5); ch = true; }
    }
    if (ch) applyPush();
  }
  setInterval(autoTick, 500);

  /* ---------- Meter ---------- */
  const COL = { ok: '#22c55e', warn: '#f59e0b', bad: '#ef4444', low: '#60a5fa' };
  const bar = (k, pct, col, txt) => {
    const f = document.getElementById('pm-' + k), v = document.getElementById('pm-' + k + '-v');
    if (f) { f.style.width = Math.max(0, Math.min(100, pct)) + '%'; f.style.background = col; }
    if (v) v.textContent = txt;
  };
  function drawMeter() {
    if (!document.getElementById('push-meter')) return;
    const LU = window.AURA_LUFS || {}, okv = v => Number.isFinite(v) && v > -100;
    const gr = Number.isFinite(hxAudio.advGr) ? hxAudio.advGr : 0;
    bar('gr', gr / 12 * 100, gr > GR_HI ? COL.bad : gr > GR_LO ? COL.warn : COL.ok, '-' + gr.toFixed(1) + ' dB');
    const tgt = P.target - A.trim, pos = v => (v + 30) / 24 * 100;
    const tm = document.getElementById('pm-lu-t'); if (tm) tm.style.left = 'calc(' + Math.max(0, Math.min(100, pos(tgt))) + '% - 1px)';
    if (okv(LU.s)) {
      const d = LU.s - tgt;
      bar('lu', pos(LU.s), d > 1.5 ? COL.warn : d < -3 ? COL.low : COL.ok, LU.s.toFixed(1) + ' / ' + tgt.toFixed(1) + ' LUFS');
    } else bar('lu', 0, COL.low, '— / ' + tgt.toFixed(1) + ' LUFS');
    const a = A.avg, verdict = a < 2 ? 'เบา · ไดนามิกยังเต็ม' : a < 4 ? 'พอดี' : a < 6 ? 'หนัก' : 'เกินคุ้ม · ลด Push';
    bar('dc', a / 8 * 100, a < 4 ? COL.ok : a < 6 ? COL.warn : COL.bad, '≈' + a.toFixed(1) + ' dB · ' + verdict);
    /* เวลาฟังปลอดภัย: ทุก +3 dB เวลาลดครึ่ง (กฎ NIOSH/WHO) — เทียบกับ −14 LUFS ที่วอลลุ่มเครื่องเท่าเดิม */
    if (okv(LU.s)) T.ls = T.ls <= -69 ? LU.s : T.ls * 0.92 + LU.s * 0.08;
    if (okv(T.ls) && T.ls > -45) { const f = Math.pow(2, -(T.ls + 14) / 3); bar('ds', f * 100, f >= 0.8 ? COL.ok : f >= 0.4 ? COL.warn : COL.bad, f >= 1 ? 'ไม่ลดเวลา' : '×' + f.toFixed(2) + ' · เหลือ ' + Math.round(f * 100) + '%'); }
    else bar('ds', 0, COL.low, '—');
    const cm = document.getElementById('push-cmp'); if (cm && C.run) cm.textContent = 'กำลังเทียบ… Push ปิดชั่วคราว' + (Number.isFinite(LU.s) && LU.s > -45 ? ' (OFF ' + LU.s.toFixed(1) + ' LUFS)' : '');
    const st = document.getElementById('push-live'); if (!st) return;
    const g = okv(LU.s) || Number.isFinite(LU.gain);
    let msg;
    if (!P.on) msg = 'Push ปิดอยู่ · มิเตอร์แสดงสถานะเสียงปัจจุบัน';
    else if (!P.auto) msg = (gr > GR_HI ? '⚠ Limiter อัดหนัก ลอง Push/Target ลง · ' : '') + 'Auto-Safe ปิด';
    else if (A.trim > 0 || A.cut > 0) msg = 'Auto-Safe กำลังลด: Target -' + A.trim.toFixed(1) + ' dB · Push -' + Math.round(A.cut) + '%';
    else msg = 'Auto-Safe พร้อม · ยังไม่ต้องลด';
    if (P.on && T.sec >= 60) msg += ' · Push มาแล้ว ' + Math.floor(T.sec / 60) + ' นาที';
    st.textContent = msg + (Number.isFinite(LU.gain) ? ' · Auto-Gain ' + (LU.gain >= 0 ? '+' : '') + LU.gain.toFixed(1) + ' dB' : '');
    st.style.color = (A.trim > 0 || (P.on && !P.auto && gr > GR_HI)) ? COL.warn : 'var(--text-secondary)';
  }
  setInterval(drawMeter, 150);

  PR116_MATRIX_ITEMS.push({ group: 'Bass & Dynamics', name: 'Push Mode (Max Loud / Night) + Speaker Guard', status: 'connected', hook: 'Macro: Auto-Loudness live + Glue/3-Band/Exciter + True-Peak + DEQ + LR4 HPF' });
})();
