/* =====================================================================
 AURA OS — IMPULSE RESPONSE LOADER (Web Audio ConvolverNode)
 Load a measured IR (room / headphone correction, or a reverb) and convolve it.
 Position : wasmReturnGain -> [IR dry/wet] -> [Crossfeed] -> sharedLimiter
 (true Bypass skips it; the convolver is disconnected while Off to save CPU)
 Levels : analysed on load (FFT, 1/6-oct smoothing) -> optional automatic headroom trim
 Saved : settings -> localStorage; IR library (up to 12 files + per-slot settings) -> IndexedDB, local to this browser;
 the last-used slot is restored when audio starts.
 ===================================================================== */
(() => {
  const IR_KEYS = ['irOn', 'irMixPct', 'irTrimDb', 'irMaxMs', 'irAutoHeadroom', 'irNormalize', 'irTrimLead', 'irRemember'];
  Object.assign(state.dsp, { irOn: false, irMixPct: 100, irTrimDb: 0, irMaxMs: 2000, irAutoHeadroom: true, irNormalize: false, irTrimLead: true, irRemember: true });
  Object.assign(NEW_DSP_RANGES, { irMixPct: [0, 100], irTrimDb: [-24, 12], irMaxMs: [100, 10000] });
  try {
    const s = JSON.parse(localStorage.getItem('hx.v3') || '{}');
    if (s && s.dsp) { const p = {}; IR_KEYS.forEach(k => { if (s.dsp[k] !== undefined) p[k] = s.dsp[k]; }); Object.assign(state.dsp, sanitizeDsp(p)); }
  } catch (_) {}

  const ir = { lead: 0, src: null, lib: [], activeId: null, pendingId: null, delArm: null, id: 0, name: '', raw: null, buf: null, ch: 0, ms: 0, sr: 0, peakDb: 0, curves: null, curveNote: '', busy: false, err: '', note: '', trunc: false };

  /*FFT-BEGIN*/
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < half; k++) {
          const a = i + k, b = a + half;
          const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
  }
  /* returns { curves: [[dB x P]...], peakDb } for a buffer-like { sampleRate, numberOfChannels, length, getChannelData(c) } */
  const IR_P = 96;
  function analyseIR(buf) {
    const sr = buf.sampleRate, ch = buf.numberOfChannels, len = buf.length, P = IR_P;
    let N = 16384; const want = Math.min(len, 262144); while (N < want) N <<= 1;
    const fMax = Math.min(20000, sr * 0.49), pw = [];
    for (let c = 0; c < ch; c++) {
      const re = new Float64Array(N), im = new Float64Array(N), d = buf.getChannelData(c), m = Math.min(len, N);
      for (let i = 0; i < m; i++) re[i] = d[i];
      fft(re, im);
      const mag2 = new Float64Array(N / 2 + 1);
      for (let k = 0; k <= N / 2; k++) mag2[k] = re[k] * re[k] + im[k] * im[k];
      const row = new Float64Array(P);
      for (let i = 0; i < P; i++) {
        const f = 20 * Math.pow(fMax / 20, i / (P - 1));
        const lo = Math.max(1, Math.floor(f * 0.9439 * N / sr)), hi = Math.max(lo, Math.ceil(f * 1.0595 * N / sr));
        let s = 0; for (let k = lo; k <= hi; k++) s += mag2[k];
        row[i] = s / (hi - lo + 1);
      }
      pw.push(row);
    }
    const db = p => 10 * Math.log10(Math.max(p, 1e-12));
    let curves;
    if (ch === 4) {   // worst case for a coherent source: the two strongest paths add
      const c = new Array(P);
      for (let i = 0; i < P; i++) { const a = pw.map(r => Math.sqrt(r[i])).sort((x, y) => y - x); c[i] = db((a[0] + a[1]) * (a[0] + a[1])); }
      curves = [c];
    } else curves = pw.map(r => Array.from(r, db));
    let peakDb = -120; curves.forEach(c => c.forEach(v => { if (v > peakDb) peakDb = v; }));
    return { curves, peakDb, fMax };
  }
  /*FFT-END*/

  /* ---------- audio graph ---------- */
  hxAudio.irIn = null; hxAudio.irConv = null; hxAudio.irBusy = false;
  hxAudio.buildIR = function () {
    if (this.irIn || !this.ready || !this.wasmReturnGain || !this.sharedLimiter) return;
    const c = this.ctx;
    const irIn = c.createGain();
    irIn.channelCount = 2; irIn.channelCountMode = 'explicit'; irIn.channelInterpretation = 'speakers';
    const irOut = c.createGain(), dry = c.createGain(), wet = c.createGain(), trim = c.createGain();
    dry.gain.value = 1; wet.gain.value = 0;
    const target = this.xfIn || this.sharedLimiter;     // sit in front of Crossfeed when it exists
    try { this.wasmReturnGain.disconnect(target); } catch (_) {}
    this.wasmReturnGain.connect(irIn);
    irIn.connect(dry); dry.connect(irOut);
    trim.connect(wet); wet.connect(irOut);
    irOut.connect(target);
    Object.assign(this, { irIn, irOut, irDry: dry, irWet: wet, irTrim: trim });
    this.syncDsp();
  };
  hxAudio.irMake = function () {
    const n = this.ctx.createConvolver();
    n.normalize = !!state.dsp.irNormalize;      // must be set before the buffer
    n.buffer = ir.buf;
    this.irIn.connect(n); n.connect(this.irTrim);
    this.irConv = n; this.irSig = ir.id + '|' + !!state.dsp.irNormalize;
  };
  hxAudio.irDrop = function () {
    const n = this.irConv; if (!n) return;
    this.irConv = null;
    setTimeout(() => { try { this.irIn.disconnect(n); } catch (_) {} try { n.disconnect(); } catch (_) {} }, 250);
  };

  const baseSync = hxAudio.syncDsp.bind(hxAudio);
  hxAudio.syncDsp = function () {
    baseSync();
    if (!this.irIn) return;
    const d = state.dsp, t = this.ctx.currentTime;
    const want = !!(d.irOn && ir.buf), sig = want ? ir.id + '|' + !!d.irNormalize : '';
    if (this.irConv && (!want || this.irSig !== sig)) {
      // swap or switch off: fade the wet path out first, then drop the old convolver (no clicks)
      this.irBusy = true;
      if (!this._irT) this._irT = setTimeout(() => { this._irT = 0; this.irDrop(); this.irBusy = false; this.syncDsp(); }, 80);
    } else if (!this.irConv && want && !this.irBusy) {
      this.irMake();
    }
    const live = want && !!this.irConv && !this.irBusy;
    const m = d.irMixPct / 100;
    const auto = d.irAutoHeadroom && ir.peakDb > 0 ? -ir.peakDb : 0;
    this.irDry.gain.setTargetAtTime(live ? 1 - m : 1, t, 0.02);
    this.irWet.gain.setTargetAtTime(live ? m : 0, t, 0.02);
    this.irTrim.gain.setTargetAtTime(Math.pow(10, (d.irTrimDb + auto) / 20), t, 0.02);
  };

  const baseInit = hxAudio.init.bind(hxAudio);
  hxAudio.init = function () {
    const was = this.ready; baseInit();
    if (!was && this.ready) { try { this.buildIR(); } catch (e) { console.warn('Impulse Response unavailable:', e); } irRestore(); }
  };
  if (hxAudio.ready) { try { hxAudio.buildIR(); } catch (e) { console.warn('Impulse Response unavailable:', e); } }

  /* ---------- load / process ---------- */
  function processIR() {
    const raw = ir.raw; if (!raw) return;
    const d0 = state.dsp, sr = raw.sampleRate, srcCh = raw.numberOfChannels;
    const ch = srcCh === 4 ? 4 : Math.min(2, srcCh);
    let start = 0;
    if (d0.irTrimLead && !d0.irNormalize) {            // drop the silent run-in (measurement latency) with one shared offset for all channels
      let pk = 0;
      for (let c = 0; c < ch; c++) { const x = raw.getChannelData(c); for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; } }
      const thr = pk * 0.001; let on = raw.length;
      for (let c = 0; c < ch; c++) { const x = raw.getChannelData(c), lim = Math.min(on, x.length); for (let i = 0; i < lim; i++) if (Math.abs(x[i]) >= thr) { on = i; break; } }
      start = Math.max(0, on - Math.round(sr * 0.001));
      if (raw.length - start < 16) start = 0;
    }
    ir.lead = start / sr * 1000;
    const avail = raw.length - start;
    const maxN = Math.max(16, Math.round(d0.irMaxMs / 1000 * sr));
    const n = Math.min(avail, maxN);
    ir.trunc = n < avail;
    const buf = hxAudio.ctx.createBuffer(ch, n, sr);
    const fadeN = ir.trunc ? Math.min(Math.round(n * 0.1), Math.round(sr * 0.05)) : 0;
    for (let c = 0; c < ch; c++) {
      const src = raw.getChannelData(c), dst = buf.getChannelData(c);
      for (let i = 0; i < n; i++) dst[i] = src[start + i];
      for (let i = 0; i < fadeN; i++) dst[n - 1 - i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / fadeN);   // cosine taper on a cut tail
    }
    const a = analyseIR(buf);
    ir.buf = buf; ir.ch = ch; ir.sr = sr; ir.ms = n / sr * 1000; ir.peakDb = a.peakDb; ir.curves = a.curves; ir.fMax = a.fMax;
    ir.curveNote = ch === 4 ? 'รวมทุกช่อง (กรณีเลวร้ายสุด)' : ch === 2 ? 'ซ้าย / ขวา' : 'โมโน';
    ir.note = srcCh === 3 || srcCh > 4 ? `ไฟล์มี ${srcCh} ช่อง — ใช้ 2 ช่องแรก` : '';
    ir.id++;
  }
  const decode = (ctx, ab) => new Promise((res, rej) => { const p = ctx.decodeAudioData(ab, res, rej); if (p && p.then) p.then(res, rej); });

  /* ---------- IR library (IndexedDB, this browser only): 'meta' = list + per-slot settings, 'files' = the audio bytes ---------- */
  const LIB_MAX = 12, ACTIVE_KEY = 'hx.ir.active';
  const idb = () => new Promise((res, rej) => {
    const r = indexedDB.open('hx.ir', 2);
    r.onupgradeneeded = () => { const db = r.result; ['files', 'meta'].forEach(n => { if (!db.objectStoreNames.contains(n)) db.createObjectStore(n, n === 'meta' ? { keyPath: 'id' } : undefined); }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const idbTx = (names, mode, fn) => idb().then(db => new Promise((res, rej) => {
    const t = db.transaction(names, mode); let out;
    try { out = fn(...names.map(n => t.objectStore(n))); } catch (e) { db.close(); return rej(e); }
    t.oncomplete = () => { db.close(); res(out && 'result' in out ? out.result : out); };
    t.onerror = t.onabort = () => { db.close(); rej(t.error); };
  }));
  const slotCfg = () => ({ irMixPct: state.dsp.irMixPct, irTrimDb: state.dsp.irTrimDb, irNormalize: state.dsp.irNormalize, irMaxMs: state.dsp.irMaxMs, irTrimLead: state.dsp.irTrimLead });
  const newId = () => 'ir' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const setActive = id => { ir.activeId = id; try { id ? localStorage.setItem(ACTIVE_KEY, id) : localStorage.removeItem(ACTIVE_KEY); } catch (_) {} };

  async function libRefresh() {
    try { ir.lib = (await idbTx(['meta'], 'readonly', m => m.getAll())).sort((x, y) => x.added - y.added); } catch (_) { ir.lib = []; }
  }
  async function libMigrate() {                       // v1 stored a single file under 'last'
    try {
      const old = await idbTx(['files'], 'readonly', f => f.get('last'));
      if (old && old.data) {
        const id = newId();
        await idbTx(['files', 'meta'], 'readwrite', (f, m) => { f.put(old.data, id); m.put({ id, name: old.name || 'IR', size: old.data.byteLength, added: Date.now(), cfg: slotCfg() }); f.delete('last'); });
      }
    } catch (_) {}
  }
  async function libAdd(name, ab) {                   // returns the slot id, or null when not stored
    try {
      await libRefresh();
      const dup = ir.lib.find(x => x.name === name && x.size === ab.byteLength);
      if (dup) { dup.cfg = slotCfg(); await idbTx(['meta'], 'readwrite', m => m.put(dup)); return dup.id; }
      if (ir.lib.length >= LIB_MAX) { showToast(`คลัง IR เต็ม (${LIB_MAX}) — ลบรายการเก่าก่อนจึงจะบันทึกไฟล์ใหม่ได้`); return null; }
      const id = newId(), meta = { id, name, size: ab.byteLength, added: Date.now(), cfg: slotCfg() };
      await idbTx(['files', 'meta'], 'readwrite', (f, m) => { f.put(ab.slice(0), id); m.put(meta); });
      ir.lib.push(meta); return id;
    } catch (_) { return null; }
  }
  let metaT = 0;
  const queueMeta = () => {                           // keep the active slot's settings in step with the sliders
    if (!ir.activeId) return;
    clearTimeout(metaT);
    metaT = setTimeout(() => { metaT = 0; const m = ir.lib.find(x => x.id === ir.activeId); if (!m) return; m.cfg = slotCfg(); idbTx(['meta'], 'readwrite', s2 => s2.put(m)).catch(() => {}); }, 400);
  };

  async function ingest(ab, name) {
    if (!hxAudio.ready) hxAudio.init();            // needs the AudioContext so the IR is resampled to its rate
    if (!hxAudio.ctx) throw new Error('เริ่มเครื่องเสียงไม่ได้ — ลองกดเล่นเพลงหนึ่งครั้งก่อน');
    const copy = ab.slice(0);
    const raw = await decode(hxAudio.ctx, ab);
    if (raw.length < 16) throw new Error('ไฟล์สั้นเกินไปสำหรับ IR');
    let any = false;
    for (let c = 0; c < raw.numberOfChannels && !any; c++) { const d = raw.getChannelData(c); for (let i = 0; i < d.length; i++) if (d[i] !== 0) { any = true; break; } }
    if (!any) throw new Error('ไฟล์เงียบสนิท — ไม่ใช่ IR ที่ใช้ได้');
    ir.raw = raw; ir.name = name; ir.src = copy; ir.err = '';
    processIR();
    if (!hxAudio.irIn) hxAudio.buildIR();
  }
  const errTxt = e => 'โหลดไม่สำเร็จ: ' + (e && e.message ? e.message : 'เบราว์เซอร์ถอดรหัสไฟล์นี้ไม่ได้ (ลอง WAV/FLAC)');

  window.irLoadFile = async f => {
    if (!f || ir.busy) return;
    ir.busy = true; ir.err = ''; irRender();
    try {
      if (f.size > 96 * 1024 * 1024) throw new Error('ไฟล์ใหญ่เกิน 96 MB');
      const ab = await f.arrayBuffer();
      await ingest(ab, f.name);
      setActive(state.dsp.irRemember ? await libAdd(f.name, ab) : null);
      ir.pendingId = null;
      Object.assign(state.dsp, sanitizeDsp({ irOn: true }));
      state.activePreset = 'Custom Tuning';
      hxAudio.syncDsp();
      HANACX_BRIDGE.dispatch('DSP_SYNC', { impulseResponse: f.name });
      showToast(`Impulse Response: ${f.name}`);
    } catch (e) { ir.err = errTxt(e); }
    ir.busy = false; renderApp();
  };
  window.irLoad = input => { const f = input.files && input.files[0]; input.value = ''; return window.irLoadFile(f); };
  window.irDrop = e => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; return /\.airlib$/i.test(f && f.name || '') ? window.irLibImportFile(f) : window.irLoadFile(f); };

  /* pick a slot: loads its audio and its own Mix / Trim / mode / length settings (explicit = true), or just the audio on auto-restore */
  async function irSelect(id, explicit) {
    const meta = ir.lib.find(x => x.id === id); if (!meta || ir.busy) return;
    ir.busy = true; ir.err = ''; ir.delArm = null; irRender();
    try {
      const ab = await idbTx(['files'], 'readonly', f => f.get(id));
      if (!ab) throw new Error('ไม่พบข้อมูลไฟล์ในคลัง');
      if (explicit && meta.cfg) Object.assign(state.dsp, sanitizeDsp(meta.cfg));
      await ingest(ab, meta.name);
      setActive(id); ir.pendingId = null;
      if (explicit) { Object.assign(state.dsp, sanitizeDsp({ irOn: true })); state.activePreset = 'Custom Tuning'; showToast(`Impulse Response: ${meta.name}`); }
      hxAudio.syncDsp();
    } catch (e) { ir.err = errTxt(e); }
    ir.busy = false; renderApp();
  }
  async function irRestore() {
    if (!ir.pendingId || ir.raw || ir.busy) return;
    await irSelect(ir.pendingId, false);
  }
  window.irSlot = id => irSelect(id, true);
  window.irRestoreNow = () => irRestore();
  window.irSlotDel = async id => {
    if (ir.delArm !== id) {                           // two taps: arm, then confirm
      ir.delArm = id; clearTimeout(ir._dt); ir._dt = setTimeout(() => { ir.delArm = null; irRender(); }, 3000); irRender(); return;
    }
    ir.delArm = null;
    try { await idbTx(['files', 'meta'], 'readwrite', (f, m) => { f.delete(id); m.delete(id); }); } catch (_) {}
    ir.lib = ir.lib.filter(x => x.id !== id);
    if (ir.pendingId === id) ir.pendingId = null;
    if (ir.activeId === id) setActive(null);          // the loaded copy keeps playing until unloaded
    renderApp();
  };
  window.irClear = () => {                            // unload only; the library keeps the file
    ir.raw = null; ir.buf = null; ir.src = null; ir.curves = null; ir.name = ''; ir.peakDb = 0; ir.err = ''; ir.note = ''; ir.lead = 0; ir.pendingId = null; ir.id++;
    setActive(null);
    hxAudio.syncDsp(); renderApp();
  };
  const reprocess = () => { if (ir.raw) { processIR(); hxAudio.syncDsp(); } };
  window.irSet = (k, v) => { updateDspParam(k, v); queueMeta(); irRedraw(); };
  window.irToggle = k => { updateDspParam(k, !state.dsp[k]); if (k === 'irTrimLead') { reprocess(); queueMeta(); } renderApp(); };
  window.irMode = norm => { updateDspParam('irNormalize', !!norm); reprocess(); queueMeta(); renderApp(); };
  window.irSetLen = ms => { updateDspParam('irMaxMs', ms); reprocess(); queueMeta(); renderApp(); };

  try {
    libMigrate().then(libRefresh).then(() => {
      let want = null; try { want = localStorage.getItem(ACTIVE_KEY); } catch (_) {}
      if (!ir.raw && want && ir.lib.some(x => x.id === want)) { ir.pendingId = want; if (hxAudio.ready) irRestore(); }
      irRender();
    }).catch(() => {});
  } catch (_) {}

  /* ---------- export / import the whole library as one file (.airlib) ----------
 layout: 'AIRL' | u32 LE header length | JSON header {v, items:[{name,added,cfg,offset,length}]} | audio bytes back to back */
  const SLOT_KEYS = ['irMixPct', 'irTrimDb', 'irNormalize', 'irMaxMs', 'irTrimLead'];
  const pickCfg = c => { if (!c || typeof c !== 'object') return null; const o = {}; SLOT_KEYS.forEach(k => { if (Object.prototype.hasOwnProperty.call(c, k)) o[k] = c[k]; }); return sanitizeDsp(o); };
  window.irLibBuild = async () => {
    await libRefresh();
    const items = [], parts = []; let off = 0;
    for (const m of ir.lib) {
      const ab = await idbTx(['files'], 'readonly', f => f.get(m.id)); if (!ab) continue;
      items.push({ name: m.name, added: m.added, cfg: m.cfg || null, offset: off, length: ab.byteLength });
      parts.push(ab); off += ab.byteLength;
    }
    const head = new TextEncoder().encode(JSON.stringify({ v: 1, app: 'AURA-IR', items }));
    const pre = new ArrayBuffer(8), dv = new DataView(pre);
    new Uint8Array(pre).set([0x41, 0x49, 0x52, 0x4C]); dv.setUint32(4, head.length, true);
    return new Blob([pre, head, ...parts], { type: 'application/octet-stream' });
  };
  window.irExport = async () => {
    if (!ir.lib.length || ir.busy) return;
    try {
      const blob = await window.irLibBuild(), url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = `aura-ir-library-${new Date().toISOString().slice(0, 10)}.airlib`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      showToast(`ส่งออกคลัง IR ${ir.lib.length} ไฟล์ (${mb(blob.size)})`);
    } catch (e) { ir.err = 'ส่งออกไม่สำเร็จ: ' + (e && e.message ? e.message : 'ไม่ทราบสาเหตุ'); renderApp(); }
  };
  window.irLibImportFile = async f => {
    if (!f || ir.busy) return;
    ir.busy = true; ir.err = ''; irRender();
    try {
      if (f.size < 8) throw new Error('ไฟล์ไม่ใช่คลัง IR');
      const pre = new DataView(await f.slice(0, 8).arrayBuffer());
      if (pre.getUint32(0, false) !== 0x4149524C) throw new Error('ไฟล์ไม่ใช่คลัง IR ของ AURA');
      const hl = pre.getUint32(4, true);
      if (hl < 2 || hl > 1048576 || 8 + hl > f.size) throw new Error('ส่วนหัวของไฟล์เสียหาย');
      const hdr = JSON.parse(new TextDecoder().decode(await f.slice(8, 8 + hl).arrayBuffer()));
      if (!hdr || hdr.v !== 1 || !Array.isArray(hdr.items) || hdr.items.length > 64) throw new Error('รูปแบบไฟล์ไม่รองรับ');
      const base = 8 + hl; await libRefresh();
      let added = 0, skipped = 0, full = 0;
      for (const it of hdr.items) {
        if (!it || typeof it.name !== 'string' || !Number.isInteger(it.offset) || !Number.isInteger(it.length)
          || it.offset < 0 || it.length < 16 || it.length > 96 * 1048576 || base + it.offset + it.length > f.size) { skipped++; continue; }
        const name = it.name.slice(0, 120);
        if (ir.lib.some(x => x.name === name && x.size === it.length)) { skipped++; continue; }
        if (ir.lib.length >= LIB_MAX) { full++; continue; }
        const ab = await f.slice(base + it.offset, base + it.offset + it.length).arrayBuffer();
        const id = newId(), meta = { id, name, size: ab.byteLength, added: Date.now() + added, cfg: pickCfg(it.cfg) };
        await idbTx(['files', 'meta'], 'readwrite', (fs, m) => { fs.put(ab, id); m.put(meta); });
        ir.lib.push(meta); added++;
      }
      showToast(`นำเข้าคลัง IR ${added} ไฟล์` + (skipped ? ` · ข้าม ${skipped} (ซ้ำหรือเสียหาย)` : '') + (full ? ` · เกินโควตา ${full}` : ''));
    } catch (e) { ir.err = 'นำเข้าไม่สำเร็จ: ' + (e && e.message ? e.message : 'ไม่ทราบสาเหตุ'); }
    ir.busy = false; renderApp();
  };
  window.irLibImport = input => { const f = input.files && input.files[0]; input.value = ''; return window.irLibImportFile(f); };

  /* hold-to-compare: while pressed the IR flips state, on release it returns */
  let abPrev = null;
  const abLabel = on => on ? 'กดค้างเพื่อฟังต้นฉบับ (ไม่มี IR)' : 'กดค้างเพื่อฟังแบบมี IR';
  window.irABDown = () => { if (abPrev !== null || !ir.buf) return; abPrev = !!state.dsp.irOn; updateDspParam('irOn', !abPrev); irRedraw(); };
  window.irABUp = () => { if (abPrev === null) return; updateDspParam('irOn', abPrev); abPrev = null; irRedraw(); };
  window.irABKey = (e, down) => { if (e.key !== ' ' && e.key !== 'Enter') return; e.preventDefault(); if (e.repeat) return; down ? irABDown() : irABUp(); };

  /* ---------- UI ---------- */
  (function () {
    if (document.getElementById('ir-style')) return;
    const st = document.createElement('style'); st.id = 'ir-style';
    st.textContent = `
    .ir-file{display:flex;flex-direction:column;gap:6px;padding:12px;border:1px solid var(--border-hairline);border-radius:12px;background:var(--bg-surface)}
    .ir-name{font-size:12px;font-weight:600;overflow-wrap:anywhere}
    .ir-pill{display:inline-block;padding:2px 9px;border:1px solid var(--border-hairline);border-radius:999px;font-size:11px;font-weight:600}
    .ir-err{color:var(--text-primary);border-color:var(--border-strong)}
    .ir-btn-main{background:var(--accent);color:var(--accent-fg);border-color:var(--accent);cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
    .ir-btn-main:focus-within{outline:2px solid var(--accent);outline-offset:2px}
    .ir-off .cf-stage svg{opacity:.5}
    .ir-slot-name{max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    `;
    document.head.appendChild(st);
  })();

  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pendingMeta = () => ir.lib.find(x => x.id === ir.pendingId);
  const f1 = v => (+v).toFixed(1);
  const fmtMix = v => `${Math.round(v)}% wet`;
  const fmtTrim = v => `${v > 0 ? '+' : ''}${f1(v)} dB`;
  const LENS = [250, 500, 1000, 2000, 4000, 8000];
  const lenTxt = ms => ms < 1000 ? `${ms} ms` : `${ms / 1000} s`;
  const costOf = () => { const u = ir.ms * (ir.ch === 4 ? 4 : 2); return u <= 600 ? ['เบา', 'ภาระ CPU ต่ำ'] : u <= 4000 ? ['ปานกลาง', 'ภาระ CPU พอควร'] : ['หนัก', 'หนักเครื่อง — ถ้าเสียงสะดุดให้ลดความยาวสูงสุด']; };
  const autoDb = d => (d.irAutoHeadroom && ir.peakDb > 0 ? -ir.peakDb : 0);

  /* response graph: log 20 Hz–fMax, +12 … −36 dB (absolute, 0 dB = unity) */
  const W = 340, H = 150, GX0 = 34, GX1 = 328, GY0 = 10, GY1 = 128, DB_TOP = 12, DB_BOT = -36;
  const xOf = i => GX0 + i / (IR_P - 1) * (GX1 - GX0);
  const xF = f => GX0 + (Math.log10(f) - Math.log10(20)) / (Math.log10(20000) - Math.log10(20)) * (GX1 - GX0);
  const yOf = db => GY0 + (DB_TOP - Math.min(DB_TOP, Math.max(DB_BOT, db))) / (DB_TOP - DB_BOT) * (GY1 - GY0);
  function graphInner() {
    let g = [[100, '100'], [1000, '1k'], [10000, '10k']].map(([f, t]) => `<line x1="${xF(f).toFixed(1)}" x2="${xF(f).toFixed(1)}" y1="${GY0}" y2="${GY1}" stroke="var(--border-hairline)"/><text x="${xF(f).toFixed(1)}" y="${H - 14}" text-anchor="middle" font-size="9.5" fill="var(--text-muted)" class="tnum">${t}</text>`).join('')
      + [12, 0, -12, -24, -36].map(db => `<line x1="${GX0}" x2="${GX1}" y1="${yOf(db).toFixed(1)}" y2="${yOf(db).toFixed(1)}" stroke="${db === 0 ? 'var(--border-strong)' : 'var(--border-hairline)'}"/><text x="${GX0 - 5}" y="${(yOf(db) + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="tnum">${db}</text>`).join('')
      + `<text x="${GX1}" y="${H - 3}" text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="tnum">Hz / dB</text>`;
    if (ir.curves) {
      ir.curves.forEach((c, k) => {
        const p = c.map((v, i) => (i ? 'L' : 'M') + xOf(i).toFixed(1) + ' ' + yOf(v).toFixed(1)).join('');
        g += `<path d="${p}" fill="none" stroke="${k === 0 ? 'var(--accent)' : 'var(--text-secondary)'}" stroke-width="${k === 0 ? 2.4 : 1.8}" stroke-linejoin="round"${k ? ' stroke-dasharray="5 4"' : ''}/>`;
      });
    }
    return g;
  }
  function statusText(d) {
    if (ir.busy) return 'กำลังถอดรหัสและวิเคราะห์ไฟล์…';
    const pend = ir.lib.find(x => x.id === ir.pendingId);
    if (!ir.buf && pend) return `มี IR ที่บันทึกไว้ “${pend.name}” — จะโหลดอัตโนมัติเมื่อเริ่มเครื่องเสียง`;
    if (!ir.buf) return d.irOn ? 'ตั้งเปิดไว้ แต่ยังไม่ได้โหลดไฟล์ IR — กด “โหลดไฟล์ IR”' : 'ปิดอยู่ — โหลดไฟล์ IR (WAV/FLAC) เพื่อแก้ห้องหรือหูฟังด้วย convolution';
    return d.irOn ? `เปิดอยู่ — กำลัง convolve ด้วย “${ir.name}”` : 'โหลดไฟล์แล้ว แต่ปิดอยู่ (ตัด convolver ออกจากกราฟเพื่อประหยัด CPU)';
  }
  const headroomText = d => ir.buf ? (autoDb(d) < 0 ? `ลดระดับอัตโนมัติ ${f1(autoDb(d))} dB (จุดสูงสุดของ IR ≈ +${f1(ir.peakDb)} dB)` : `ไม่ต้องลดระดับ (จุดสูงสุดของ IR ≈ ${ir.peakDb > 0 ? '+' : ''}${f1(ir.peakDb)} dB)`) : '';

  const mb = b => (b / 1048576).toFixed(b < 1048576 * 10 ? 1 : 0) + ' MB';
  function libHtml() {
    const chips = ir.lib.length ? `<div class="cf-seg" role="group" aria-label="คลัง IR">${ir.lib.map(m => {
        const act = ir.activeId === m.id, arm = ir.delArm === m.id;
        return `<span class="cf-fav ir-slot" style="${act ? 'border-color:var(--accent);background:var(--accent-soft)' : ''}">
          <button type="button" class="ir-slot-name" aria-pressed="${act}" title="${esc(m.name)} · ${mb(m.size)}" onclick="irSlot('${m.id}')">${esc(m.name)}</button>
          <button type="button" aria-label="${arm ? 'แตะอีกครั้งเพื่อยืนยันการลบ' : 'ลบ'} ${esc(m.name)}" onclick="irSlotDel('${m.id}')">${arm ? 'ลบ?' : '×'}</button>
        </span>`; }).join('')}</div>
      <span class="micro-label" style="color:var(--text-secondary)">แตะชื่อเพื่อสลับ — โหลดค่า Mix / Trim / โหมด / ความยาวของรายการนั้นกลับมาด้วย · ค่าที่ปรับขณะใช้งานจะบันทึกเข้ารายการที่เลือกอยู่</span>`
      : `<span class="micro-label" style="color:var(--text-secondary)">ยังว่างอยู่ — ไฟล์ที่โหลดจะถูกเก็บที่นี่ หรือนำเข้าคลังจากไฟล์ .airlib</span>`;
    return `<div class="cf-match">
      <span class="text-xs font-semibold">คลัง IR ในเบราว์เซอร์นี้ (${ir.lib.length}/${LIB_MAX})</span>
      ${chips}
      <div class="cf-row">
        ${ir.lib.length ? `<button type="button" class="cf-btn" onclick="irExport()">ส่งออกคลัง (.airlib)</button>` : ''}
        <label class="cf-btn" style="cursor:pointer;display:inline-flex;align-items:center"><input type="file" accept=".airlib" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none" onchange="irLibImport(this)">นำเข้าคลัง</label>
      </div>
    </div>`;
  }
  const sw = (k, label, sub) => `<button type="button" role="switch" aria-checked="${!!state.dsp[k]}" class="cf-chip" style="flex-direction:row;justify-content:space-between;align-items:center;gap:10px" onclick="irToggle('${k}')"><span style="display:flex;flex-direction:column;gap:2px;text-align:left"><b>${label}</b>${sub ? `<span class="micro-label" style="color:var(--text-secondary)">${sub}</span>` : ''}</span><span class="micro-label">${state.dsp[k] ? 'เปิด' : 'ปิด'}</span></button>`;
  const tile = (k, label, min, max, step, sub, ff) => `
    <div class="cf-tile">
      <div class="cf-tile-top"><label for="ir-s-${k}">${label}</label><b id="ir-v-${k}" class="tnum">${ff(state.dsp[k])}</b></div>
      <input id="ir-s-${k}" type="range" min="${min}" max="${max}" step="${step}" value="${state.dsp[k]}" class="hx-slider w-full" oninput="irSet('${k}', this.value)">
      <span class="micro-label" style="color:var(--text-secondary)">${sub}</span>
    </div>`;

  window.irRedraw = () => {
    const d = state.dsp;
    const sw = document.getElementById('ir-switch'); if (sw) sw.setAttribute('aria-checked', !!d.irOn);
    const cd = document.getElementById('ir-card'); if (cd) cd.classList.toggle('ir-off', !d.irOn);
    const stt = document.getElementById('ir-status'); if (stt) stt.textContent = statusText(d);
    const v1 = document.getElementById('ir-v-irMixPct'); if (v1) v1.textContent = fmtMix(d.irMixPct);
    const v2 = document.getElementById('ir-v-irTrimDb'); if (v2) v2.textContent = fmtTrim(d.irTrimDb);
    const hr = document.getElementById('ir-headroom'); if (hr) hr.textContent = headroomText(d);
    const ab = document.getElementById('ir-ab');
    if (ab) { const held = abPrev !== null; ab.setAttribute('aria-pressed', held); ab.textContent = held ? (d.irOn ? 'กำลังฟังแบบมี IR' : 'กำลังฟังต้นฉบับ') : abLabel(!!d.irOn); }
  };
  const irRender = () => { try { renderApp(); } catch (_) {} };

  function irCard(d) {
    const loaded = !!ir.buf, on = !!d.irOn, [cost, costHint] = loaded ? costOf() : ['', ''];
    const fileBlock = ir.busy ? `<span class="micro-label" style="color:var(--text-secondary)">กำลังโหลด…</span>`
      : ir.err ? `<span class="ir-pill ir-err" role="alert">${esc(ir.err)}</span>`
      : loaded ? `<span class="ir-name">${esc(ir.name)}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <span class="ir-pill tnum">${(ir.ms / 1000).toFixed(2)} s${ir.trunc ? ' (ตัดท้าย)' : ''}</span>
            <span class="ir-pill">${ir.ch === 4 ? 'True stereo 4 ช่อง' : ir.ch === 2 ? 'สเตอริโอ' : 'โมโน'}</span>
            <span class="ir-pill tnum">${(ir.sr / 1000).toFixed(1)} kHz</span>
            ${ir.lead > 0.05 ? `<span class="ir-pill tnum">ตัดหน้า ${ir.lead.toFixed(1)} ms</span>` : ''}
            <span class="ir-pill">CPU: ${cost}</span>
          </div>
          <span class="micro-label" style="color:var(--text-secondary)">${esc(costHint)}${ir.note ? ' · ' + esc(ir.note) : ''}</span>`
      : pendingMeta() ? `<span class="ir-name">${esc(pendingMeta().name)}</span><span class="micro-label" style="color:var(--text-secondary)">ใช้ล่าสุดในเบราว์เซอร์นี้ — จะโหลดอัตโนมัติเมื่อเริ่มเครื่องเสียง หรือกด “โหลดที่บันทึกไว้” เพื่อโหลดเดี๋ยวนี้</span>`
      : `<span class="micro-label" style="color:var(--text-secondary)">ยังไม่ได้โหลดไฟล์ — ลากไฟล์มาวางที่นี่ได้ รองรับ WAV / FLAC / AIFF / OGG ตามที่เบราว์เซอร์ถอดรหัสได้ (ระบบปรับ sample rate ให้เอง)</span>`;
    return `
      <div id="ir-card" data-hx-web-only class="aura-card p-5 cf-wrap mt-4 ${on ? '' : 'ir-off'}">
        <div class="cf-head">
          <div>
            <h3 class="text-sm font-semibold">Impulse Response (Convolution)</h3>
            <p id="ir-status" class="micro-label mt-1" style="color:var(--text-secondary)">${esc(statusText(d))}</p>
          </div>
          <button type="button" role="switch" aria-checked="${on}" id="ir-switch" aria-label="Impulse Response" class="cf-switch" onclick="irToggle('irOn')"></button>
        </div>

        <div class="ir-file" ondragover="event.preventDefault()" ondrop="irDrop(event)">
          ${fileBlock}
          <div class="cf-row">
            <label class="cf-btn ir-btn-main"><input type="file" accept="audio/*,.wav,.flac,.aif,.aiff,.ogg,.mp3,.m4a" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none" onchange="irLoad(this)">โหลดไฟล์ IR</label>
 ${!loaded && pendingMeta && !ir.busy ? `<button type="button" class="cf-btn" onclick="irRestoreNow()">โหลดที่บันทึกไว้</button>` : ''}
 ${loaded ? `<button type="button" class="cf-btn" onclick="irClear()">ถอด IR</button>` : ''}
 </div>
 </div>

 ${libHtml()}

 <div class="cf-stage">
 <svg class="cf-graph" style="cursor:default;touch-action:auto" viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟความถี่ตอบสนองของไฟล์ IR ที่โหลด (0 dB = ระดับเดิม)">
 <g id="ir-g">${graphInner()}</g>
 </svg>
 <div class="cf-legend micro-label" style="color:var(--text-secondary)">
 <span>${loaded ? `<i class="cf-sw"></i>${esc(ir.curveNote)} · ปรับเรียบ 1/6 อ็อกเทฟ` : 'กราฟจะแสดงเมื่อโหลดไฟล์'}</span>
 </div>
 </div>

 ${loaded ? `<button type="button" id="ir-ab" class="cf-ab" aria-pressed="false" onpointerdown="irABDown()" onpointerup="irABUp()" onpointerleave="irABUp()" onpointercancel="irABUp()" onblur="irABUp()" onkeydown="irABKey(event,true)" onkeyup="irABKey(event,false)">${abLabel(on)}</button>` : ''}

 <div class="cf-tiles">
 ${tile('irMixPct', 'Mix', 0, 100, 1, 'แก้ห้อง/หูฟังใช้ 100% — ต่ำกว่านั้นคือผสมกับเสียงเดิม (เหมาะกับรีเวิร์บ)', fmtMix)}
 ${tile('irTrimDb', 'Trim', -24, 12, 0.5, 'ปรับระดับหลัง convolution เพิ่มจากการลดอัตโนมัติ', fmtTrim)}
 </div>
 <span id="ir-headroom" class="micro-label" style="color:var(--text-secondary)">${esc(headroomText(d))}</span>

 <div class="cf-match">
 <span class="text-xs font-semibold">ประเภทไฟล์</span>
 <div class="cf-seg" role="group" aria-label="โหมด IR">
 <button type="button" class="cf-chip" aria-pressed="${!d.irNormalize}" onclick="irMode(false)"><b>แก้ห้อง / หูฟัง</b><span class="micro-label">คงระดับตามไฟล์</span></button>
 <button type="button" class="cf-chip" aria-pressed="${!!d.irNormalize}" onclick="irMode(true)"><b>รีเวิร์บ</b><span class="micro-label">ปรับระดับอัตโนมัติ</span></button>
 </div>
 <span class="text-xs font-semibold">ความยาวสูงสุดที่ใช้ (ยิ่งสั้นยิ่งเบาเครื่อง)</span>
 <div class="cf-seg" role="group" aria-label="ความยาวสูงสุดของ IR">
 ${LENS.map(ms => `<button type="button" class="cf-chip" aria-pressed="${d.irMaxMs === ms}" onclick="irSetLen(${ms})"><b>${lenTxt(ms)}</b></button>`).join('')}
 </div>
 ${sw('irAutoHeadroom', 'ลดระดับอัตโนมัติกันเสียงแตก')}
 ${sw('irTrimLead', 'ตัดช่วงเงียบหน้าไฟล์ (ลด latency)', 'ใช้เฉพาะโหมดแก้ห้อง / หูฟัง')}
 ${sw('irRemember', 'เก็บไฟล์ที่โหลดเข้าคลัง', 'เก็บในเครื่องคุณเท่านั้น ไม่ส่งออกไปไหน')}
 </div>

 <details class="cf-details">
 <summary>ข้อมูลเทคนิค</summary>
 <p class="micro-label mt-2" style="color:var(--text-muted)">Convolution ใช้ไฟล์วัดจริงของห้องหรือหูฟังแก้ทั้งขนาดและเฟส ตรงกว่า EQ ทั่วไปที่แก้ได้แค่ขนาด แต่หนักเครื่องกว่าฟีเจอร์อื่น (ยิ่งไฟล์ยาว/หลายช่อง ยิ่งหนัก) • ควรใช้ IR ที่วัดจากหูฟังหรือห้องของคุณเอง ไฟล์ของรุ่นอื่นอาจทำให้เสียงเพี้ยน • อย่าซ้อนกับ EQ/AutoEQ ที่แก้เรื่องเดียวกัน จะแก้ซ้ำสองรอบ • อยู่ก่อน Crossfeed และ Limiter และข้ามไปเมื่อกด Bypass จริง • ปิดอยู่ = ถอด convolver ออกจากกราฟ ไม่กิน CPU • ส่งออก/นำเข้าคลังเป็นไฟล์ .airlib ไฟล์เดียว (ลากมาวางในกรอบไฟล์ก็ได้) ใช้ย้ายเครื่องหรือสำรองข้อมูล ไฟล์ที่ซ้ำจะถูกข้าม • คลัง IR เก็บใน IndexedDB ของเบราว์เซอร์นี้ได้สูงสุด 12 ไฟล์ (ปิดได้ด้วยตัวเลือก “เก็บไฟล์”) และรายการที่ใช้ล่าสุดจะโหลดกลับเองเมื่อเริ่มเครื่องเสียง • ปุ่มกดค้างใช้เทียบเสียงมี/ไม่มี IR ทันที • ระดับสูงสุดคำนวณจากการวิเคราะห์ FFT แบบประมาณ ไม่ใช่การวัดเสียงจริง</p>
 </details>
 </div>`;
 }

 const baseSp = renderProSpatialSection;
 renderProSpatialSection = function (d) { return baseSp(d) + irCard(d); };

 /* ---------- Presets / JSON: carry the settings (never the audio file) ---------- */
  if (window.AURA_FX) {
    const g0 = AURA_FX.grab, a0 = AURA_FX.apply;
    AURA_FX.grab = () => { const r = g0(); r.impulseResponse = IR_KEYS.reduce((o, k) => (o[k] = state.dsp[k], o), {}); return r; };
    AURA_FX.apply = fx => {
      const ok = a0(fx);
      if (fx && fx.impulseResponse) { Object.assign(state.dsp, sanitizeDsp(fx.impulseResponse)); hxAudio.syncDsp(); }
      return ok;
    };
  }

  PR116_MATRIX_ITEMS.push({ group: 'Spatial & Room', name: 'Impulse Response Loader (ConvolverNode, room/headphone correction)', status: 'connected', hook: 'ConvolverNode + FFT level analysis · before Crossfeed / Shared Limiter' });
})();
