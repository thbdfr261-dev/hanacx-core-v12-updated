/* =====================================================================
 AURA OS — HEADPHONE CROSSFEED (Web Audio, bounded, no HRTF claim)
 Direct path : low-shelf cut (keeps mono low-end level = unity) 
 Cross path : 2nd-order low-pass (head shadow) -> 0–0.6 ms delay (ITD) -> level (3–10 dB down)
 Position : wasmReturnGain -> [Crossfeed] -> sharedLimiter (true Bypass skips it)
 ===================================================================== */
(() => {
  const CF_KEYS = ['crossfeedOn', 'crossfeedLevelDb', 'crossfeedFc', 'crossfeedDelayUs'];
  Object.assign(state.dsp, { crossfeedOn: false, crossfeedLevelDb: 4.5, crossfeedFc: 700, crossfeedDelayUs: 250 });
  Object.assign(NEW_DSP_RANGES, { crossfeedLevelDb: [3, 12], crossfeedFc: [300, 1200], crossfeedDelayUs: [0, 600] });

  // Saved settings were read before these keys existed; restore them now.
  try {
    const s = JSON.parse(localStorage.getItem('hx.v3') || '{}');
    if (s && s.dsp) {
      const p = {}; CF_KEYS.forEach(k => { if (s.dsp[k] !== undefined) p[k] = s.dsp[k]; });
      Object.assign(state.dsp, sanitizeDsp(p));
    }
  } catch (_) {}

  hxAudio.xfIn = null;
  hxAudio.buildCrossfeed = function () {
    if (this.xfIn || !this.ready || !this.wasmReturnGain || !this.sharedLimiter) return;
    const c = this.ctx;
    const xfIn = c.createGain();
    xfIn.channelCount = 2; xfIn.channelCountMode = 'explicit'; xfIn.channelInterpretation = 'speakers';
    const xfOut = c.createGain();
    const dry = c.createGain(), wet = c.createGain();
    dry.gain.value = 1; wet.gain.value = 0;
    const split = c.createChannelSplitter(2), merge = c.createChannelMerger(2);
    const shelf = () => { const f = c.createBiquadFilter(); f.type = 'lowshelf'; f.frequency.value = 700; f.gain.value = 0; return f; };
    const lp = () => { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 700; f.Q.value = -3.0103; return f; }; // Butterworth (Q in dB)
    const dL = shelf(), dR = shelf(), lpL = lp(), lpR = lp();
    const dlL = c.createDelay(0.002), dlR = c.createDelay(0.002);
    const cgL = c.createGain(), cgR = c.createGain();

    // L: direct -> L, cross -> R | R: direct -> R, cross -> L
    split.connect(dL, 0);  dL.connect(merge, 0, 0);
    split.connect(lpL, 0); lpL.connect(dlL); dlL.connect(cgL); cgL.connect(merge, 0, 1);
    split.connect(dR, 1);  dR.connect(merge, 0, 1);
    split.connect(lpR, 1); lpR.connect(dlR); dlR.connect(cgR); cgR.connect(merge, 0, 0);

    try { this.wasmReturnGain.disconnect(this.sharedLimiter); } catch (_) {}
    this.wasmReturnGain.connect(xfIn);
    xfIn.connect(dry); dry.connect(xfOut);
    xfIn.connect(split); merge.connect(wet); wet.connect(xfOut);
    xfOut.connect(this.sharedLimiter);

    Object.assign(this, { xfIn, xfDry: dry, xfWet: wet, xfShelf: [dL, dR], xfLp: [lpL, lpR], xfDelay: [dlL, dlR], xfCross: [cgL, cgR] });
    this.syncDsp();
  };

  const baseSync = hxAudio.syncDsp.bind(hxAudio);
  hxAudio.syncDsp = function () {
    baseSync();
    if (!this.xfIn) return;
    const d = state.dsp, t = this.ctx.currentTime, on = !!d.crossfeedOn;
    const cross = Math.pow(10, -d.crossfeedLevelDb / 20);          // linear cross level
    const directLf = Math.max(0.05, 1 - cross);                    // direct + cross = unity for mono low end
    this.xfDry.gain.setTargetAtTime(on ? 0 : 1, t, 0.02);
    this.xfWet.gain.setTargetAtTime(on ? 1 : 0, t, 0.02);
    this.xfShelf.forEach(f => { f.frequency.setTargetAtTime(d.crossfeedFc, t, 0.02); f.gain.setTargetAtTime(20 * Math.log10(directLf), t, 0.02); });
    this.xfLp.forEach(f => f.frequency.setTargetAtTime(d.crossfeedFc, t, 0.02));
    this.xfDelay.forEach(n => n.delayTime.setTargetAtTime(d.crossfeedDelayUs / 1e6, t, 0.02));
    this.xfCross.forEach(g => g.gain.setTargetAtTime(cross, t, 0.02));
  };

  const baseInit = hxAudio.init.bind(hxAudio);
  hxAudio.init = function () {
    const was = this.ready; baseInit();
    if (!was && this.ready) { try { this.buildCrossfeed(); } catch (e) { console.warn('Crossfeed unavailable:', e); } }
  };
  if (hxAudio.ready) hxAudio.buildCrossfeed();

  /* ---------- Presets ---------- */
  const PRESETS = {
    light:   { label: 'Light (Jan Meier)', crossfeedLevelDb: 9.5, crossfeedFc: 650, crossfeedDelayUs: 280 },
    natural: { label: 'Natural (bs2b default)', crossfeedLevelDb: 4.5, crossfeedFc: 700, crossfeedDelayUs: 250 },
    moy:     { label: 'Chu Moy', crossfeedLevelDb: 6, crossfeedFc: 700, crossfeedDelayUs: 250 },
    strong:  { label: 'Strong', crossfeedLevelDb: 3.5, crossfeedFc: 750, crossfeedDelayUs: 300 }
  };
  window.cfPreset = id => {
    const p = PRESETS[id]; if (!p) return;
    const { label, ...vals } = p;
    Object.assign(state.dsp, sanitizeDsp({ ...vals, crossfeedOn: true }));
    state.activePreset = 'Custom Tuning';
    hxAudio.syncDsp();
    HANACX_BRIDGE.dispatch('DSP_SYNC', { crossfeed: id });
    showToast(`Crossfeed: ${label}`);
    renderApp();
  };

  /* ---------- Headphone-model auto match (heuristic: model name -> type -> preset) ---------- */
  const HP_PROFILES = {
    speaker: { label: 'ลำโพง / จอ / HDMI (ปิด Crossfeed)', preset: null,
      re: /speaker|hdmi|displayport|monitor|built-?in|internal|soundbar|boombox|homepod|echo|realtek|ลำโพง/i },
    open: { label: 'ครอบหูแบบเปิด (เวทีกว้างอยู่แล้ว → Light)', preset: 'light',
      re: /hd\s?-?(5\d{2}|6\d{2}|8\d{2})\b|dt\s?-?(880|990|1990)|\bk\s?-?(5\d{2}|7\d{2})\b|arya|\bhe\s?-?\d{3}|sundara|ananda|edition\s?xs|hifiman|ath-?(ad|r70)|r70x|t5p|\bgrado\b|\bsr\s?\d{3}/i },
    iem: { label: 'อินเอียร์ / หูฟังบัดไร้สาย (Natural)', preset: 'natural',
      re: /in-?ear|\biem\b|ear-?buds?|\bbuds?\b|airpods|\bpods\b|\btws\b|\bwf-|\bie\s?-?\d{2,3}\b|\bse\s?-?\d{3}\b|\bkz\b|moondrop|etymotic|\ber\d|blessing|starfield|aria|\bcx\s?\d|galaxy buds|freebuds|\bnothing ear|\bsoundcore|liberty|\bqcy\b|\bhaylou|kunten|\bgk\s?(kun|iem)|\bkz\s?[a-z]{2,4}\d*|\bcca\b|\btrn\b|\btangzu|\b7hz|\btripowin|\bsimgot|\bsalnotes/i },
    closed: { label: 'ครอบหูแบบปิด / ตัดเสียงรบกวน (Natural)', preset: 'natural',
      re: /\bwh-|\bxm\s?-?\d|\bbose\b|quietcomfort|\bqc\s?-?\d|nc\s?-?700|ath-?m\d|\bm50|dt\s?-?(770|1770)|\bk371|momentum|\bpx\s?-?\d|\bjbl\b|headset|headphone|หูฟัง/i }
  };

  /* built-in model list (name -> type). Type decides the preset; values are starting points, not per-model measurements. */
  const HP_MODELS = {
    iem: ['GK Kunten','GK Kunten Pro','Moondrop Chu','Moondrop Chu 2','Moondrop Aria','Moondrop Aria 2','Moondrop Blessing 2','Moondrop Blessing 3','Moondrop Starfield','Moondrop Space Travel','Moondrop Quarks','Moondrop Kato','KZ ZSN Pro','KZ ZS10 Pro','KZ ZS10 Pro X','KZ EDX Pro','KZ ZEX Pro','KZ Castor','KZ ZSTX','KZ PR1','KZ ED9','KZ ZAR','CCA CRA','CCA C10','CCA Trio','Tangzu Wan\'er','Tripowin Mele','Tripowin Olina','Simgot EW200','Simgot EA500','Simgot EA1000','7Hz Salnotes Zero','7Hz Timeless','Truthear Hexa','Truthear Zero','Truthear Gate','Etymotic ER2XR','Etymotic ER4SR','Shure SE215','Shure SE425','Shure SE535','Sennheiser IE 100 Pro','Sennheiser IE 200','Sennheiser IE 300','Sennheiser IE 600','Sennheiser CX 80S','Sony MDR-EX15','Sony IER-M7','Apple EarPods','Apple AirPods','Apple AirPods 3','Apple AirPods Pro','Apple AirPods Pro 2','Samsung Galaxy Buds','Samsung Galaxy Buds2 Pro','Samsung Galaxy Buds FE','Samsung AKG Type-C','Nothing Ear','Nothing Ear (a)','Sony WF-1000XM4','Sony WF-1000XM5','Xiaomi Piston','Xiaomi Redmi Buds','Final E1000','Final E3000','Final A4000','FiiO FH1s','FiiO FD3','FiiO JD1','Letshuoer S12','Letshuoer Cadenza','Anker Soundcore Liberty','JBL Wave Buds','QCY T13','Haylou GT1'],
    closed: ['Sony WH-1000XM3','Sony WH-1000XM4','Sony WH-1000XM5','Sony WH-CH720N','Sony MDR-7506','Sony MDR-V6','Sony MDR-Z7M2','Bose QuietComfort 35 II','Bose QuietComfort 45','Bose QuietComfort Ultra','Bose 700','Audio-Technica ATH-M20x','Audio-Technica ATH-M30x','Audio-Technica ATH-M40x','Audio-Technica ATH-M50x','Beyerdynamic DT 770 Pro','Beyerdynamic DT 1770 Pro','Beyerdynamic DT 700 Pro X','Sennheiser HD 25','Sennheiser HD 280 Pro','Sennheiser HD 569','Sennheiser Momentum 4','Apple AirPods Max','Beats Studio Pro','Beats Solo 3','JBL Tune 510BT','JBL Live 660NC','Razer BlackShark V2','HyperX Cloud II','Logitech G Pro X','SteelSeries Arctis Nova','Edifier W820NB','Anker Soundcore Life Q30','Fostex T50RP','Koss Porta Pro','Shure SRH840','Shure SRH1540','Samson SR850'],
    open: ['Sennheiser HD 560S','Sennheiser HD 598','Sennheiser HD 600','Sennheiser HD 650','Sennheiser HD 660S2','Sennheiser HD 800 S','Beyerdynamic DT 880','Beyerdynamic DT 990 Pro','Beyerdynamic DT 1990 Pro','AKG K701','AKG K702','AKG K612 Pro','AKG K712 Pro','Philips SHP9500','Philips Fidelio X2HR','HiFiMAN HE400se','HiFiMAN HE-400i','HiFiMAN Sundara','HiFiMAN Ananda','HiFiMAN Edition XS','HiFiMAN Arya','Audio-Technica ATH-AD700X','Audio-Technica ATH-AD900X','Audio-Technica ATH-R70x','Grado SR80e','Grado SR325e','Superlux HD681','Moondrop Venus','Hifiman Deva Pro']
  };
  const hpNorm = x => String(x || '').toLowerCase().replace(/[^a-z0-9ก-๙]/g, '');
  const HP_INDEX = []; Object.entries(HP_MODELS).forEach(([t, arr]) => arr.forEach(n => HP_INDEX.push({ n, t, k: hpNorm(n) })));
  HP_INDEX.sort((a, b) => b.k.length - a.k.length);   /* longest key first: "gk kunten pro" beats "gk kunten" */

  /* per-model notes gathered from public reviews (iemranking.com, retailer spec tables) */
  const HP_NOTES = [
    { k: hpNorm('GK Kunten'), text: 'GK Kunten: ไดนามิก 10 มม. 1DD · 43 Ω / 109 dB (ขับง่าย) · จูนแบบ V เบา ๆ มิดเบสหนัก เสียงร้องค่อนข้างเด่น · เวทีระดับกลาง รีวิวบางเจ้าว่าแยกชิ้นเสียงเละเมื่อเพลงแน่น และย่านแหลมบนอาจแสบบนจุกเดิม → Natural เหมาะเป็นจุดเริ่ม ลองเปลี่ยนจุกยางถ้าแหลมเกิน' }
  ];
  const hpNote = name => { const k = hpNorm(name); const n = k && HP_NOTES.find(x => k.includes(x.k)); return n ? n.text : ''; };
  const HP_ORDER = ['speaker', 'open', 'iem', 'closed'];
  const hpMatch = name => { const n = String(name || ''); if (!n.trim()) return null;
    const k = hpNorm(n); const hit = k.length >= 3 && HP_INDEX.find(m => k.includes(m.k) || (k.length >= 4 && m.k.includes(k)));
    if (hit) return hit.t;
    return HP_ORDER.find(id => HP_PROFILES[id].re.test(n)) || null; };
  const HP_KEY = 'hx.cf.hp';
  const hp = { mode: 'auto', name: '', note: '', fav: [] };
  try { Object.assign(hp, JSON.parse(localStorage.getItem(HP_KEY) || '{}')); } catch (_) {}
  const hpSave = () => { try { localStorage.setItem(HP_KEY, JSON.stringify({ mode: hp.mode, name: hp.name, fav: hp.fav })); } catch (_) {} };

  function hpApply(id, why, silent) {
    const prof = HP_PROFILES[id]; if (!prof) return false;
    if (prof.preset === null) {
      Object.assign(state.dsp, sanitizeDsp({ crossfeedOn: false }));
    } else {
      const { label, ...vals } = PRESETS[prof.preset];
      Object.assign(state.dsp, sanitizeDsp({ ...vals, crossfeedOn: true }));
    }
    state.activePreset = 'Custom Tuning';
    hp.note = `${why ? why + ' → ' : ''}${prof.label}`;
    hxAudio.syncDsp();
    HANACX_BRIDGE.dispatch('DSP_SYNC', { crossfeedHeadphone: id });
    if (!silent) showToast(`Crossfeed: ${prof.label}`);
    return true;
  }
  /* typed model name or manual type */
  window.cfHpName = v => { hp.name = String(v || '').trim(); hp.mode = 'auto'; hpSave();
    const id = hpMatch(hp.name);
    if (id) { hp.fav = [hp.name, ...hp.fav.filter(x => x.toLowerCase() !== hp.name.toLowerCase())].slice(0, 6); hpSave(); hpApply(id, hp.name); } else hp.note = hp.name ? 'ไม่รู้จักรุ่นนี้ — เลือกประเภทเองจากรายการ' : '';
    renderApp(); };
  window.cfHpFavDel = i => { hp.fav.splice(i, 1); hpSave(); renderApp(); };
  window.cfHpType = id => { if (id === 'auto') { hp.mode = 'auto'; hpSave(); renderApp(); return; }
    hp.mode = id; hpSave(); hpApply(id, 'เลือกเอง'); renderApp(); };
  /* read the current audio-output name (labels are blank until the browser grants permission) */
  async function hpDetect(allowPrompt) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return '';
    const pick = list => { const outs = list.filter(d => d.kind === 'audiooutput' && d.label);
      const o = outs.find(d => d.deviceId !== 'default' && d.deviceId !== 'communications') || outs[0];
      return o ? o.label.replace(/^(default|communications)\s*-\s*/i, '') : ''; };
    let name = pick(await navigator.mediaDevices.enumerateDevices());
    if (!name && allowPrompt && navigator.mediaDevices.getUserMedia) {
      try { const st = await navigator.mediaDevices.getUserMedia({ audio: true }); st.getTracks().forEach(t => t.stop());
        name = pick(await navigator.mediaDevices.enumerateDevices()); } catch (_) {}
    }
    return name;
  }
  window.cfHpDetect = async () => {
    const name = await hpDetect(true);
    if (!name) { hp.note = 'อ่านชื่ออุปกรณ์ไม่ได้ (เบราว์เซอร์ไม่อนุญาต/ไม่รองรับ) — พิมพ์ชื่อรุ่นหรือเลือกประเภทเอง'; renderApp(); return; }
    const id = hpMatch(name); hp.mode = 'auto';
    if (id) { hp.name = name; hpSave(); hpApply(id, name); }
    else hp.note = `พบอุปกรณ์เสียง “${name}” (เช่น DAC/แจ็ค ซึ่งไม่บอกรุ่นหูฟัง) — พิมพ์ชื่อรุ่นหูฟังหรือเลือกประเภทเอง`;
    renderApp();
  };
  /* follow device changes silently (never prompts; only when labels are already readable) */
  try { if (navigator.mediaDevices && navigator.mediaDevices.addEventListener)
    navigator.mediaDevices.addEventListener('devicechange', async () => {
      if (hp.mode !== 'auto') return;
      const name = await hpDetect(false); if (!name || name === hp.name) return;
      const id = hpMatch(name);
      if (id) { hp.name = name; hpSave(); hpApply(id, name); renderApp(); } }); } catch (_) {}

  /* ---------- UI (Spatial & Room) — redesigned: drag the curve, watch the head ---------- */
  (function () {
    if (document.getElementById('cf-style')) return;
    const st = document.createElement('style'); st.id = 'cf-style';
    st.textContent = `
    .cf-wrap{display:flex;flex-direction:column;gap:16px}
    .cf-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
    .cf-switch{position:relative;width:54px;height:32px;border-radius:999px;border:1px solid var(--border-strong);background:var(--bg-surface);flex:0 0 auto;transition:background .2s,border-color .2s}
    .cf-switch::after{content:'';position:absolute;top:4px;left:4px;width:22px;height:22px;border-radius:50%;background:var(--text-muted);transition:transform .2s,background .2s}
    .cf-switch[aria-checked="true"]{background:var(--accent-soft);border-color:var(--accent)}
    .cf-switch[aria-checked="true"]::after{transform:translateX(22px);background:var(--accent)}
    .cf-switch:focus-visible,.cf-chip:focus-visible,.cf-graph:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .cf-stage{display:flex;flex-direction:column;gap:8px;padding:10px 10px 12px;border:1px solid var(--border-hairline);border-radius:12px;background:var(--bg-surface)}
    .cf-off .cf-stage svg{opacity:.5}
    .cf-graph{touch-action:none;cursor:crosshair;width:100%;height:auto;display:block;border-radius:8px}
    .cf-headsvg{width:100%;height:auto;display:block}
    .cf-legend{display:flex;gap:16px;flex-wrap:wrap;padding:0 4px}
    .cf-sw{display:inline-block;width:20px;height:0;border-top:2.5px solid var(--accent);vertical-align:middle;margin-right:6px}
    .cf-sw.d{border-top:2px dashed var(--text-secondary)}
    .cf-flow{stroke-dasharray:4 6;animation:cf-flow 1.1s linear infinite}
    @keyframes cf-flow{to{stroke-dashoffset:-20}}
    @media (prefers-reduced-motion:reduce){.cf-flow{animation:none}}
    .cf-chips{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
    @media (min-width:560px){.cf-chips{grid-template-columns:repeat(4,minmax(0,1fr))}}
    .cf-chip{padding:9px 11px;min-height:46px;border:1px solid var(--border-hairline);border-radius:8px;background:var(--bg-surface);text-align:left;display:flex;flex-direction:column;gap:2px;transition:border-color .15s,background .15s}
    .cf-chip[aria-pressed="true"]{border-color:var(--accent);background:var(--accent-soft)}
    .cf-chip b{font-size:12px;font-weight:600}
    .cf-tiles{display:grid;grid-template-columns:1fr;gap:16px}
    @media (min-width:640px){.cf-tiles{grid-template-columns:repeat(3,minmax(0,1fr))}}
    .cf-tile{display:flex;flex-direction:column;gap:6px}
    .cf-tile-top{display:flex;justify-content:space-between;align-items:baseline;font-size:12px;font-weight:500}
    .cf-tile-top b{font-weight:600}
    .cf-match{display:flex;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--border-hairline);border-radius:12px;background:var(--bg-surface)}
    .cf-row{display:flex;gap:8px;flex-wrap:wrap}
    .cf-input{flex:1 1 180px;min-width:0;padding:10px 12px;font-size:12px;background:transparent;color:inherit;border:1px solid var(--border-strong);border-radius:8px}
    .cf-input:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
    .cf-btn{padding:10px 12px;font-size:11px;font-weight:600;border:1px solid var(--border-hairline);border-radius:8px;background:var(--bg-elevated);white-space:nowrap;min-height:40px}
    .cf-seg{display:flex;gap:6px;overflow-x:auto;padding-bottom:2px}
    .cf-seg .cf-chip{flex:0 0 auto;min-height:38px;padding:7px 12px}
    .cf-fav{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border:1px solid var(--border-hairline);border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap}
    .cf-fav button{opacity:.65}
    .cf-ab{width:100%;min-height:48px;padding:10px 14px;border:1px solid var(--border-strong);border-radius:10px;background:var(--bg-elevated);font-size:12px;font-weight:600;touch-action:none;user-select:none;-webkit-user-select:none;transition:background .12s,border-color .12s}
    .cf-ab[aria-pressed="true"]{background:var(--accent);color:var(--accent-fg);border-color:var(--accent)}
    .cf-ab:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    .cf-sep{display:flex;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--border-hairline);border-radius:12px;background:var(--bg-surface)}
    .cf-sep-row{display:grid;grid-template-columns:62px minmax(0,1fr) 58px;gap:10px;align-items:center}
    .cf-track{position:relative;height:7px;border-radius:4px;background:var(--border-hairline);margin:3px 0;border-right:2px solid var(--border-strong)}
    .cf-bar{position:absolute;left:0;top:0;bottom:0;border-radius:4px;transition:width .12s}
    .cf-sep-row .tnum{font-size:11px;text-align:right}
    .sp-tiles{display:grid;grid-template-columns:1fr;gap:16px}
    @media (min-width:560px){.sp-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}
    .sp-group{display:flex;flex-direction:column;gap:12px}
    .sp-group>h4{font-size:12px;font-weight:600}
    .cf-details summary{cursor:pointer;font-size:11px;color:var(--text-secondary)}
    `;
    document.head.appendChild(st);
  })();

  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = { crossfeedLevelDb: v => `-${(+v).toFixed(1)} dB`, crossfeedFc: v => `${Math.round(v)} Hz`, crossfeedDelayUs: v => `${Math.round(v)} µs` };
  window.cfFmt = (k, v) => fmt[k](parseFloat(v));

  /* graph geometry: log frequency 20 Hz–20 kHz, level 0 to -30 dB */
  const FMIN = 20, FMAX = 20000, GX0 = 34, GX1 = 328, GY0 = 14, GY1 = 160, DBSPAN = 30, W = 340, H = 190;
  const LG = Math.log10(FMAX) - Math.log10(FMIN);
  const xOf = f => GX0 + (Math.log10(f) - Math.log10(FMIN)) / LG * (GX1 - GX0);
  const yOf = db => GY0 + Math.min(DBSPAN, Math.max(0, -db)) / DBSPAN * (GY1 - GY0);
  const fOf = x => Math.pow(10, Math.log10(FMIN) + (x - GX0) / (GX1 - GX0) * LG);
  const dOf = y => (y - GY0) / (GY1 - GY0) * DBSPAN;
  const cmOf = us => (us * 343 / 1e4).toFixed(1);               // µs × 343 m/s → cm of extra path
  const itdSub = d => `≈ ${cmOf(d.crossfeedDelayUs)} cm ทางอ้อมรอบศีรษะ`;

  function curves(d) {
    const fc = d.crossfeedFc, L = d.crossfeedLevelDb, c = Math.pow(10, -L / 20), g = 20 * Math.log10(Math.max(0.05, 1 - c));
    let dir = '', crs = '';
    for (let i = 0; i <= 72; i++) {
      const f = FMIN * Math.pow(FMAX / FMIN, i / 72), x = xOf(f).toFixed(1);
      dir += (i ? 'L' : 'M') + x + ' ' + yOf(g / (1 + Math.pow(f / fc, 2))).toFixed(1);                 // direct path: low-shelf cut
      crs += (i ? 'L' : 'M') + x + ' ' + yOf(-L - 10 * Math.log10(1 + Math.pow(f / fc, 4))).toFixed(1); // cross path: 2nd-order LP @ level
    }
    return { dir, crs };
  }
  function graphInner(d) {
    const { dir, crs } = curves(d), hx = xOf(d.crossfeedFc).toFixed(1), hy = yOf(d.crossfeedLevelDb + 3.0103).toFixed(1);
    return `
      <path d="${crs} L${GX1} ${GY1} L${GX0} ${GY1} Z" fill="var(--accent-soft)"/>
      <path d="${dir}" fill="none" stroke="var(--text-secondary)" stroke-width="1.6" stroke-dasharray="5 4"/>
      <path d="${crs}" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linejoin="round"/>
      <line x1="${hx}" x2="${hx}" y1="${GY0}" y2="${GY1}" stroke="var(--accent)" stroke-width="1" stroke-dasharray="2 3" opacity=".55"/>
      <circle cx="${hx}" cy="${hy}" r="15" fill="var(--accent-soft)"/>
      <circle cx="${hx}" cy="${hy}" r="6.5" fill="var(--accent)" stroke="var(--bg-chassis)" stroke-width="2"/>`;
  }
  function graphFrame() {
    const grid = [[100, '100'], [1000, '1k'], [10000, '10k']].map(([f, t]) => `<line x1="${xOf(f).toFixed(1)}" x2="${xOf(f).toFixed(1)}" y1="${GY0}" y2="${GY1}" stroke="var(--border-hairline)"/><text x="${xOf(f).toFixed(1)}" y="${GY1 + 15}" text-anchor="middle" font-size="9.5" fill="var(--text-muted)" class="tnum">${t}</text>`).join('')
      + [0, -10, -20, -30].map(db => `<line x1="${GX0}" x2="${GX1}" y1="${yOf(db)}" y2="${yOf(db)}" stroke="var(--border-hairline)"/><text x="${GX0 - 5}" y="${yOf(db) + 3.5}" text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="tnum">${db}</text>`).join('');
    return grid + `<text x="${GX1}" y="${H - 6}" text-anchor="end" font-size="9.5" fill="var(--text-muted)" class="tnum">Hz</text>`;
  }
  function headInner(d) {
    const c = Math.pow(10, -d.crossfeedLevelDb / 20), w = (1 + c * 5).toFixed(2), on = !!d.crossfeedOn;
    const cross = `fill="none" stroke="var(--accent)" stroke-width="${w}" stroke-linecap="round" stroke-opacity="${on ? 0.95 : 0.25}"${on ? ' class="cf-flow"' : ' stroke-dasharray="2 6"'}`;
    return `
      <rect x="44" y="40" width="18" height="44" rx="6" fill="var(--bg-elevated)" stroke="var(--border-strong)"/>
      <rect x="278" y="40" width="18" height="44" rx="6" fill="var(--bg-elevated)" stroke="var(--border-strong)"/>
      <text x="53" y="66" text-anchor="middle" font-size="10" font-weight="600" fill="var(--text-secondary)" class="tnum">L</text>
      <text x="287" y="66" text-anchor="middle" font-size="10" font-weight="600" fill="var(--text-secondary)" class="tnum">R</text>
      <line x1="64" y1="62" x2="124" y2="62" stroke="var(--text-secondary)" stroke-width="2" stroke-linecap="round"/>
      <line x1="276" y1="62" x2="216" y2="62" stroke="var(--text-secondary)" stroke-width="2" stroke-linecap="round"/>
      <path d="M62 48 C 100 -8, 244 -10, 212 55" ${cross}/>
      <path d="M278 76 C 240 130, 96 132, 128 69" ${cross}/>
      <circle cx="170" cy="62" r="36" fill="var(--bg-elevated)" stroke="var(--border-strong)"/>
      <path d="M170 17 l-6 10 h12z" fill="var(--bg-elevated)" stroke="var(--border-strong)" stroke-linejoin="round"/>
      <rect x="127" y="52" width="7" height="20" rx="3" fill="var(--bg-surface)" stroke="var(--border-strong)"/>
      <rect x="206" y="52" width="7" height="20" rx="3" fill="var(--bg-surface)" stroke="var(--border-strong)"/>
      <text x="170" y="60" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--text-primary)" class="tnum">${Math.round(d.crossfeedDelayUs)} µs</text>
      <text x="170" y="74" text-anchor="middle" font-size="9.5" fill="var(--text-secondary)" class="tnum">≈ ${cmOf(d.crossfeedDelayUs)} cm</text>`;
  }

  /* drag the handle: x = head-shadow cutoff, y = feed level */
  let cfDrag = false;
  const svgPt = (e, el) => { const r = el.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H }; };
  window.cfGDown = e => { cfDrag = true; if (!state.dsp.crossfeedOn) updateDspParam('crossfeedOn', true); try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {} cfGMove(e); };
  window.cfGMove = e => {
    if (!cfDrag) return;
    const p = svgPt(e, e.currentTarget);
    const fc = Math.round(Math.min(1200, Math.max(300, fOf(p.x))) / 10) * 10;
    const L = Math.min(12, Math.max(3, Math.round((dOf(p.y) - 3.0103) * 2) / 2));
    updateDspParam('crossfeedFc', fc); updateDspParam('crossfeedLevelDb', L); cfRedraw();
  };
  window.cfGUp = () => { cfDrag = false; };
  window.cfGKey = e => {
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
    if (!state.dsp.crossfeedOn) updateDspParam('crossfeedOn', true);
    const d = state.dsp, big = e.shiftKey ? 5 : 1; let fc = d.crossfeedFc, L = d.crossfeedLevelDb;
    if (e.key === 'ArrowLeft') fc -= 10 * big; else if (e.key === 'ArrowRight') fc += 10 * big;
    else if (e.key === 'ArrowUp') L -= 0.5; else if (e.key === 'ArrowDown') L += 0.5; else return;
    e.preventDefault(); updateDspParam('crossfeedFc', fc); updateDspParam('crossfeedLevelDb', L); cfRedraw();
  };

  const presetsInner = d => Object.entries(PRESETS).map(([id, p]) => {
    const act = p.crossfeedLevelDb === d.crossfeedLevelDb && p.crossfeedFc === d.crossfeedFc && p.crossfeedDelayUs === d.crossfeedDelayUs;
    const [nm, sub] = p.label.split(' (');
    return `<button type="button" class="cf-chip" aria-pressed="${act}" onclick="cfPreset('${id}')"><b>${nm}</b><span class="micro-label" style="color:var(--text-secondary)">${sub ? sub.replace(')', '') : ''}</span><span class="micro-label tnum" style="color:var(--text-muted)">-${p.crossfeedLevelDb} dB · ${p.crossfeedFc} Hz</span></button>`;
  }).join('');

  /* hold-to-compare: flips Crossfeed while pressed, restores on release */
  let abPrev = null;
  const abLabel = on => on ? 'กดค้างเพื่อฟังต้นฉบับ (ไม่มี Crossfeed)' : 'กดค้างเพื่อฟังแบบมี Crossfeed';
  window.cfABDown = () => { if (abPrev !== null) return; abPrev = !!state.dsp.crossfeedOn; updateDspParam('crossfeedOn', !abPrev); cfRedraw(); };
  window.cfABUp = () => { if (abPrev === null) return; updateDspParam('crossfeedOn', abPrev); abPrev = null; cfRedraw(); };
  window.cfABKey = (e, down) => { if (e.key !== ' ' && e.key !== 'Enter') return; e.preventDefault(); if (e.repeat) return; down ? cfABDown() : cfABUp(); };

  const STATUS = { on: 'เปิดอยู่ — ย่านต่ำจากแต่ละข้างไหลข้ามไปอีกหูแบบฟังจากลำโพง', off: 'ปิดอยู่ — แตะหรือลากกราฟเพื่อเปิดและปรับทันที' };
  /* If a sound sits hard-left: what each ear gets per band, from the current settings (calculated, not measured) */
  function sepInner(d) {
    const fc = d.crossfeedFc, L = d.crossfeedLevelDb, c = Math.pow(10, -L / 20), g = 20 * Math.log10(Math.max(0.05, 1 - c)), on = !!d.crossfeedOn;
    const pct = db => Math.max(0, Math.min(100, (1 + db / 30) * 100)).toFixed(1);
    const hz = f => f >= 1000 ? (f / 1000).toFixed(1).replace('.0', '') + ' kHz' : Math.round(f / 10) * 10 + ' Hz';
    return [fc / 4, fc, fc * 4].map(f => {
      const dir = on ? g / (1 + Math.pow(f / fc, 2)) : 0, crs = -L - 10 * Math.log10(1 + Math.pow(f / fc, 4));
      const sep = dir - crs;
      return `<div class="cf-sep-row">
        <span class="micro-label tnum" style="color:var(--text-secondary)">${hz(f)}</span>
        <div><div class="cf-track" title="หูซ้าย ${dir.toFixed(1)} dB"><i class="cf-bar" style="width:${pct(dir)}%;background:var(--text-secondary)"></i></div>
             <div class="cf-track" title="หูขวา"><i class="cf-bar" style="width:${on ? pct(crs) : 0}%;background:var(--accent)"></i></div></div>
        <span class="tnum" style="color:var(--text-primary)">${on ? (sep > 40 ? '> 40' : sep.toFixed(1)) + ' dB' : '—'}</span>
      </div>`;
    }).join('');
  }

  window.cfRedraw = () => {
    const d = state.dsp, g = document.getElementById('cf-g'); if (!g) return;
    const sw = document.getElementById('cf-switch'); if (sw) sw.setAttribute('aria-checked', !!d.crossfeedOn);
    const cd = document.getElementById('cf-card'); if (cd) cd.classList.toggle('cf-off', !d.crossfeedOn);
    const ab = document.getElementById('cf-ab');
    if (ab) { const held = abPrev !== null; ab.setAttribute('aria-pressed', held); ab.textContent = held ? (d.crossfeedOn ? 'กำลังฟังแบบมี Crossfeed' : 'กำลังฟังต้นฉบับ') : abLabel(!!d.crossfeedOn); }
    const stt = document.getElementById('cf-status'); if (stt) stt.textContent = d.crossfeedOn ? STATUS.on : STATUS.off;
    g.innerHTML = graphInner(d);
    const h = document.getElementById('cf-head'); if (h) h.innerHTML = headInner(d);
    const pr = document.getElementById('cf-presets'); if (pr) pr.innerHTML = presetsInner(d);
    ['crossfeedLevelDb', 'crossfeedFc', 'crossfeedDelayUs'].forEach(k => {
      const v = document.getElementById('cf-v-' + k); if (v) v.textContent = fmt[k](d[k]);
      const s = document.getElementById('cf-s-' + k); if (s && document.activeElement !== s) s.value = d[k];
    });
    const sp = document.getElementById('cf-sepbody'); if (sp) sp.innerHTML = sepInner(d);
    const sub = document.getElementById('cf-sub-crossfeedDelayUs'); if (sub) sub.textContent = itdSub(d);
  };

  const tile = (k, label, min, max, step, sub) => `
    <div class="cf-tile">
      <div class="cf-tile-top"><label for="cf-s-${k}">${label}</label><b id="cf-v-${k}" class="tnum">${fmt[k](state.dsp[k])}</b></div>
      <input id="cf-s-${k}" type="range" min="${min}" max="${max}" step="${step}" value="${state.dsp[k]}" class="hx-slider w-full" oninput="updateDspParam('${k}', this.value); cfRedraw()">
      <span id="cf-sub-${k}" class="micro-label" style="color:var(--text-secondary)">${sub}</span>
    </div>`;

  const TYPE_SHORT = { speaker: 'ลำโพง (ปิด)', open: 'ครอบหูเปิด', iem: 'อินเอียร์', closed: 'ครอบหูปิด' };


  /* ---------- Soundstage card, restyled to match (all ids/handlers of the original are kept) ---------- */
  const spTile = (k, label, sub, min, max, step) => `
    <div class="cf-tile">
      <div class="cf-tile-top"><label for="sp-s-${k}">${label}</label><span id="val-pro-${k}" class="tnum" style="font-weight:600">${state.dsp[k]}%</span></div>
      <input id="sp-s-${k}" type="range" min="${min}" max="${max}" step="${step}" value="${state.dsp[k]}" class="hx-slider w-full" oninput="updateDspParam('${k}', this.value); spRedraw()">
      <span class="micro-label" style="color:var(--text-secondary)">${sub}</span>
    </div>`;
  function stageInner(d) {
    const rx = 24 + d.width / 200 * 112, cy = 104 - d.depth / 100 * 44, ry = 10 + d.stage / 100 * 12;
    const ring = 1 + (d.roomSize - 65) / 85 * 0.35, ringOp = (0.12 + d.roomMix / 100 * 0.55).toFixed(2);
    const dots = [-0.85, -0.42, 0, 0.42, 0.85].map(k => `<circle cx="${(170 + k * rx).toFixed(1)}" cy="${(cy - d.height / 100 * 6).toFixed(1)}" r="3.4" fill="var(--accent)"/>`).join('');
    return `
      <ellipse cx="170" cy="${cy.toFixed(1)}" rx="${Math.min(160, rx * ring + 14).toFixed(1)}" ry="${(ry * ring + 14).toFixed(1)}" fill="none" stroke="var(--accent)" stroke-width="1.5" stroke-opacity="${ringOp}" stroke-dasharray="3 4"/>
      <ellipse cx="170" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="1.5"/>
      ${dots}
      <path d="M170 128 l-9 12 h18z" fill="var(--bg-elevated)" stroke="var(--border-strong)" stroke-linejoin="round"/>
      <circle cx="170" cy="120" r="7" fill="var(--bg-elevated)" stroke="var(--border-strong)"/>`;
  }
  window.spRedraw = () => { const g = document.getElementById('sp-stage'); if (g) g.innerHTML = stageInner(state.dsp); };

  /* ===================================================================== — Soundstage LIVE ANALYZER (real measurement, replaces the settings-based drawing)
 Taps: post-DSP monitorGain (what you hear) and pre-DSP sourceBus (original).
 Each tap -> L / R analysers; the post-DSP tap also gets Mid=(L+R)/2 and Side=(L-R)/2 analysers.
 Measured: goniometer (L/R phase scope), correlation, width = sqrt(S/(M+S)), L/R balance,
 per-band (26 log bands) pan + width + level, ORIGINAL vs PROCESSED deltas.
 ===================================================================== */
  const SS = { ok: false, view: 'stage', cen: 0, out: null, src: null, last: 0, accent: '#f97316', accT: 0, k: 4, ref: -60, uiT: 0,
    vo: null, vs: null, bands: null, dbg: 0 };
  const ssClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const SS_N = 2048, SS_NB = 26;
  const ssTd = { l: new Float32Array(SS_N), r: new Float32Array(SS_N), a: new Float32Array(SS_N), b: new Float32Array(SS_N) };
  const ssFd = { l: new Float32Array(SS_N / 2), r: new Float32Array(SS_N / 2), m: new Float32Array(SS_N / 2), s: new Float32Array(SS_N / 2) };

  (function ssCss() {
    const old = document.getElementById('ss-style'); if (old) old.remove();
    const st = document.createElement('style'); st.id = 'ss-style';
    st.textContent = `
    .ss-live{position:relative;display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:16px;overflow:hidden;
      border:1px solid var(--border-hairline);
      background:radial-gradient(120% 70% at 50% 0%,color-mix(in srgb,var(--accent) 14%,transparent),transparent 65%),var(--bg-surface)}
    .ss-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
    .ss-pill{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;border:1px solid var(--border-strong);
      font:700 10px/1 'IBM Plex Mono',monospace;letter-spacing:.12em;color:var(--text-muted);background:rgba(0,0,0,.2);flex:0 0 auto}
    .ss-pill i{width:7px;height:7px;border-radius:50%;background:var(--text-muted)}
    .ss-pill[data-on="1"]{border-color:var(--accent);color:var(--text-primary)}
    .ss-pill[data-on="1"] i{background:var(--accent);box-shadow:0 0 10px var(--accent);animation:ssPulse 1.1s ease-in-out infinite}
    @keyframes ssPulse{50%{opacity:.35;transform:scale(.8)}}
    .ss-tabs{display:flex;gap:2px;padding:3px;border-radius:11px;background:rgba(0,0,0,.28);border:1px solid var(--border-hairline)}
    .ss-tabs button{min-height:30px;padding:0 11px;border-radius:8px;border:1px solid transparent;background:transparent;cursor:pointer;
      font:700 10px/1 'IBM Plex Mono',monospace;letter-spacing:.08em;color:var(--text-muted);-webkit-tap-highlight-color:transparent}
    .ss-tabs button[aria-selected="true"]{background:var(--accent-soft);border-color:var(--accent);color:var(--text-primary);box-shadow:0 0 12px -5px var(--accent)}
    .ss-hero{position:relative;width:100%;aspect-ratio:16/10;border-radius:14px;overflow:hidden;border:1px solid var(--border-hairline);
      background:radial-gradient(90% 100% at 50% 100%,rgba(0,0,0,.05),rgba(0,0,0,.4)),
                 repeating-linear-gradient(0deg,rgba(255,255,255,.025) 0 1px,transparent 1px 3px),rgba(0,0,0,.22)}
    .ss-hero canvas,.ss-hero svg{position:absolute;left:0;top:0;width:100%;height:100%;display:block}
    .ss-sgrid{display:none;pointer-events:none}
    .ss-live[data-view="scope"] .ss-sgrid{display:block}
    .ss-sgrid *{vector-effect:non-scaling-stroke}
    .ss-legend{font:600 9px/1.4 'IBM Plex Mono',monospace;letter-spacing:.04em;color:var(--text-muted);text-align:center}
    .ss-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
    .ss-m{display:flex;flex-direction:column;gap:1px;padding:7px 9px;border-radius:11px;border:1px solid var(--border-hairline);background:rgba(0,0,0,.18);min-width:0}
    .ss-m .k{font:700 9px/1.2 'IBM Plex Mono',monospace;letter-spacing:.1em;color:var(--text-muted)}
    .ss-m .v{font:700 1.15rem/1.15 'IBM Plex Mono',monospace;font-variant-numeric:tabular-nums;color:var(--text-primary);white-space:nowrap}
    .ss-m .v small{font-size:.6rem;font-weight:600;opacity:.65;margin-left:2px}
    .ss-m .d{font:500 9px/1.3 'IBM Plex Mono',monospace;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ss-corr{display:flex;flex-direction:column;gap:4px}
    .ss-ctrack{position:relative;height:6px;border-radius:4px;background:linear-gradient(90deg,#ef4444 0%,#f59e0b 40%,#22c55e 62%,#22c55e 100%);opacity:.9}
    .ss-cmark{position:absolute;top:-4px;bottom:-4px;width:4px;margin-left:-2px;border-radius:2px;background:#fff;box-shadow:0 0 8px #fff;left:50%;transition:left .12s linear}
    .ss-cscale{display:flex;justify-content:space-between;font:600 8.5px/1 'IBM Plex Mono',monospace;color:var(--text-muted);letter-spacing:.06em}
    .ss-cstate{font:700 10px/1.3 'IBM Plex Mono',monospace;color:var(--text-secondary);text-align:center}
    .ss-note{font-size:9px;line-height:1.45;color:var(--text-muted)}
    .ssh{display:flex;flex-direction:column;gap:8px;margin-bottom:10px}
    .ssh-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
    .ssh-title{min-width:0;display:flex;flex-direction:column;gap:2px}
    .ssh-eye{font:700 9px/1 'IBM Plex Mono',monospace;letter-spacing:.16em;color:var(--accent)}
    .ssh-title h3{font-size:1.05rem;font-weight:700;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ssh-act{display:flex;align-items:center;gap:10px;flex:0 0 auto}
    .ssh-reset{width:38px;height:38px;display:grid;place-items:center;border-radius:12px;border:1px solid var(--border-hairline);background:var(--bg-surface);color:var(--text-secondary);cursor:pointer;-webkit-tap-highlight-color:transparent}
    .ssh-reset:active{transform:scale(.94)}
    .ssh-sw{position:relative;width:58px;height:34px;border-radius:999px;border:1px solid var(--border-strong);background:var(--bg-surface);cursor:pointer;flex:0 0 auto;transition:background .2s,border-color .2s,box-shadow .2s;-webkit-tap-highlight-color:transparent}
    .ssh-sw::after{content:'';position:absolute;top:4px;left:4px;width:24px;height:24px;border-radius:50%;background:var(--text-muted);transition:transform .2s,background .2s}
    .ssh-sw[aria-checked="true"]{background:var(--accent-soft);border-color:var(--accent);box-shadow:0 0 14px -4px var(--accent)}
    .ssh-sw[aria-checked="true"]::after{transform:translateX(24px);background:var(--accent)}
    .ssh-chips{display:flex;flex-wrap:wrap;gap:6px}
    .ssh-chips span{padding:4px 9px;border-radius:999px;border:1px solid var(--border-hairline);background:rgba(0,0,0,.14);font:600 9px/1.2 'IBM Plex Mono',monospace;letter-spacing:.08em;color:var(--text-secondary)}

    .ch-card{position:relative;overflow:hidden;isolation:isolate}
    .ch-card::before{content:'';position:absolute;inset:0;z-index:-1;pointer-events:none;
      background:radial-gradient(90% 38% at 85% 0%,color-mix(in srgb,var(--accent) 16%,transparent),transparent 70%),
                 radial-gradient(70% 30% at 0% 0%,color-mix(in srgb,var(--accent) 7%,transparent),transparent 70%)}
    .ch-head{display:flex;flex-direction:column;gap:14px}
    .ch-head-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
    .ch-title{min-width:0;display:flex;flex-direction:column;gap:3px}
    .ch-title h3{font-size:1.45rem;font-weight:700;letter-spacing:-.01em;line-height:1.1}
    .ch-sub{font-size:11px;line-height:1.4;color:var(--text-secondary)}
    .ch-state{display:inline-flex;align-items:center;gap:6px;margin-top:4px;font:700 9px/1 'IBM Plex Mono',monospace;letter-spacing:.14em;color:var(--text-muted)}
    .ch-state i{width:6px;height:6px;border-radius:50%;background:var(--text-muted)}
    .ch-card[data-on="1"] .ch-state{color:var(--accent)}
    .ch-card[data-on="1"] .ch-state i{background:var(--accent);box-shadow:0 0 9px var(--accent)}
    .ch-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
    .ch-stat{display:flex;flex-direction:column;gap:3px;padding:9px 10px;border-radius:12px;border:1px solid var(--border-hairline);
      background:linear-gradient(180deg,rgba(255,255,255,.04),rgba(0,0,0,.14));min-width:0}
    .ch-stat .k{font:700 8.5px/1 'IBM Plex Mono',monospace;letter-spacing:.14em;color:var(--text-muted)}
    .ch-stat .v{font:700 1.2rem/1.1 'IBM Plex Mono',monospace;font-variant-numeric:tabular-nums;color:var(--text-primary);white-space:nowrap}
    .ch-stat .v small{font-size:.6rem;font-weight:600;opacity:.65;margin-left:2px}
    .ch-curve{position:relative;border-radius:14px;border:1px solid var(--border-hairline);overflow:hidden;
      background:radial-gradient(100% 120% at 50% 100%,rgba(0,0,0,.05),rgba(0,0,0,.34)),rgba(0,0,0,.2)}
    .ch-curve svg{display:block;width:100%;height:auto}
    .ch-curve .cap{position:absolute;left:10px;top:7px;font:700 8.5px/1 'IBM Plex Mono',monospace;letter-spacing:.14em;color:var(--text-muted)}
    .ch-sect{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:2px 2px -4px}
    .ch-sect h4{font:700 10px/1 'IBM Plex Mono',monospace;letter-spacing:.16em;color:var(--text-secondary)}
    .ch-sect span{font-size:10px;color:var(--text-muted)}
    .ch-hall{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
    .ch-hall button{display:flex;flex-direction:column;align-items:center;gap:3px;padding:10px 4px;border-radius:12px;cursor:pointer;
      border:1px solid var(--border-hairline);background:rgba(0,0,0,.14);color:var(--text-secondary);-webkit-tap-highlight-color:transparent;transition:border-color .18s,background .18s,box-shadow .18s}
    .ch-hall button b{font:700 10px/1 'IBM Plex Mono',monospace;letter-spacing:.08em}
    .ch-hall button em{font-style:normal;font-size:9px;line-height:1;color:var(--text-muted)}
    .ch-hall button:active{transform:scale(.97)}
    .ch-hall button[aria-pressed="true"]{border-color:var(--accent);background:var(--accent-soft);color:var(--text-primary);box-shadow:0 0 14px -5px var(--accent)}
    .ch-panel{display:flex;flex-direction:column;gap:12px;padding:14px;border-radius:16px;border:1px solid var(--border-hairline);
      background:linear-gradient(180deg,rgba(255,255,255,.035),rgba(0,0,0,.12))}
    .ch-panel-h{display:flex;align-items:center;gap:10px}
    .ch-ico{width:30px;height:30px;display:grid;place-items:center;flex:0 0 auto;border-radius:10px;color:var(--accent);
      background:var(--accent-soft);border:1px solid color-mix(in srgb,var(--accent) 40%,transparent)}
    .ch-panel-h h4{font-size:13px;font-weight:700;line-height:1.2}
    .ch-panel-h p{font-size:10px;line-height:1.3;color:var(--text-muted)}
    .ch-grid{display:grid;grid-template-columns:1fr;gap:14px 18px}
    @media(min-width:560px){.ch-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
    .ch-tile{display:flex;flex-direction:column;gap:7px;min-width:0}
    .ch-tile-top{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
    .ch-tile-top label{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ch-val{font:700 12px/1 'IBM Plex Mono',monospace;font-variant-numeric:tabular-nums;padding:4px 8px;border-radius:8px;
      background:rgba(0,0,0,.26);border:1px solid var(--border-hairline);color:var(--text-primary)}
    .ch-tile-sub{font-size:10px;line-height:1.3;color:var(--text-muted)}
    .ch-fold{border-radius:14px;border:1px solid var(--border-hairline);background:rgba(0,0,0,.12);overflow:hidden}
    .ch-fold>summary{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px;
      font:700 10px/1 'IBM Plex Mono',monospace;letter-spacing:.14em;color:var(--text-secondary);-webkit-tap-highlight-color:transparent}
    .ch-fold>summary::-webkit-details-marker{display:none}
    .ch-fold>summary::after{content:'+';font-size:15px;line-height:1;color:var(--accent)}
    .ch-fold[open]>summary::after{content:'–'}
    .ch-fold>.ch-fold-b{display:flex;flex-direction:column;gap:12px;padding:0 12px 12px}
    @media(max-width:350px){.ch-stat .v{font-size:1.05rem}.ch-title h3{font-size:1.25rem}}
    @media(prefers-reduced-motion:reduce){.ss-pill[data-on="1"] i{animation:none}}
    @media(max-width:350px){.ss-tabs button{padding:0 8px}.ss-m .v{font-size:1rem}}
    `;
    document.head.appendChild(st);
  })();

  const SS_LEGEND = {
    stage: 'มองจากด้านบน · ผู้ฟังอยู่ล่างกลาง · มุม = ซ้าย/ขวา · วงนอก = ความถี่สูง · ความหนา = ความกว้าง',
    scope: 'Goniometer · เส้นตั้ง = โมโน · แนวนอน = เฟสตรงข้าม · กลุ่มจุดกว้าง = สเตอริโอกว้าง',
    bands: 'แต่ละแถว = 1 ย่านความถี่ (ล่าง = เบส) · ตำแหน่ง = ซ้าย/ขวา · ความยาว = ความกว้าง'
  };
  window.ssSetView = v => {
    if (!SS_LEGEND[v]) return; SS.view = v;
    const live = document.getElementById('ss-live'); if (live) live.dataset.view = v;
    document.querySelectorAll('[data-ss-view]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.ssView === v)));
    const lg = document.getElementById('ss-legend'); if (lg) lg.textContent = SS_LEGEND[v];
    const cv = document.getElementById('ss-main'); if (cv) { const c = cv.getContext('2d'); c.globalCompositeOperation = 'source-over'; c.clearRect(0, 0, cv.width, cv.height); }
  };

  const ssHtml = () => `
    <div class="ss-live" id="ss-live" data-view="${SS.view}">
      <div class="ss-top">
        <span class="ss-pill" id="ss-pill" data-on="0"><i></i><b id="ss-pill-t">STANDBY</b></span>
        <div class="ss-tabs" role="tablist" aria-label="มุมมองการวัด">${[['stage', 'STAGE'], ['scope', 'SCOPE'], ['bands', 'BANDS']].map(([v, n]) =>
          `<button type="button" role="tab" data-ss-view="${v}" aria-selected="${SS.view === v}" onclick="ssSetView('${v}')">${n}</button>`).join('')}</div>
      </div>
      <div class="ss-hero" role="img" aria-label="ภาพเวทีเสียงที่วัดจริงจากเอาต์พุต">
        <canvas id="ss-main"></canvas>
        <svg class="ss-sgrid" viewBox="0 0 160 100" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <g fill="none" stroke="currentColor" style="color:var(--text-muted)" stroke-opacity=".3" stroke-width="1">
            <circle cx="80" cy="50" r="46"/><circle cx="80" cy="50" r="30" stroke-dasharray="2 3"/><circle cx="80" cy="50" r="14" stroke-dasharray="2 3"/>
            <line x1="80" y1="4" x2="80" y2="96"/><line x1="34" y1="50" x2="126" y2="50"/>
            <line x1="47.5" y1="17.5" x2="112.5" y2="82.5" stroke-dasharray="2 3"/><line x1="112.5" y1="17.5" x2="47.5" y2="82.5" stroke-dasharray="2 3"/>
          </g>
          <g fill="currentColor" style="color:var(--text-muted)" font-family="IBM Plex Mono,monospace" font-size="5" font-weight="700">
            <text x="36" y="12">L</text><text x="120" y="12" text-anchor="end">R</text><text x="80" y="9" text-anchor="middle">MONO</text>
          </g>
        </svg>
      </div>
      <div class="ss-legend" id="ss-legend">${SS_LEGEND[SS.view]}</div>
      <div class="ss-metrics">
        <div class="ss-m"><span class="k">WIDTH</span><span class="v"><span id="ss-w">—</span><small>%</small></span><span class="d" id="ss-wd">ORIG —</span></div>
        <div class="ss-m"><span class="k">CORREL</span><span class="v" id="ss-c">—</span><span class="d" id="ss-cd">ORIG —</span></div>
        <div class="ss-m"><span class="k">BALANCE</span><span class="v"><span id="ss-b">—</span><small>dB</small></span><span class="d" id="ss-bd">—</span></div>
      </div>
      <div class="ss-corr">
        <div class="ss-ctrack" aria-hidden="true"><i class="ss-cmark" id="ss-cmark"></i></div>
        <div class="ss-cscale"><span>−1</span><span>0</span><span>+1 MONO</span></div>
        <div class="ss-cstate" id="ss-cstate">—</div>
      </div>
      <p class="ss-note">วัดจริงจากเสียงหลัง DSP (FFT 2048) · ORIG = ก่อนเข้า DSP · Width = √(S/(M+S)) · ระยะลึกและขนาดห้องวัดตรง ๆ จากสัญญาณไม่ได้ จึงไม่แสดง</p>
    </div>`;

  function ssBuild() {
    if (SS.ok || !hxAudio.ready || !hxAudio.ctx || !hxAudio.monitorGain || !hxAudio.sourceBus) return;
    try {
      const c = hxAudio.ctx;
      const z = c.createGain(); z.gain.value = 0; z.connect(c.destination);
      const mkA = () => { const a = c.createAnalyser(); a.fftSize = SS_N; a.smoothingTimeConstant = 0.5; a.minDecibels = -110; a.maxDecibels = 0; a.connect(z); return a; };
      const tap = node => { const sp = c.createChannelSplitter(2); node.connect(sp); const L = mkA(), R = mkA(); sp.connect(L, 0); sp.connect(R, 1); return { sp, L, R }; };
      const o = tap(hxAudio.monitorGain), s = tap(hxAudio.sourceBus);
      const M = mkA(), S = mkA();
      const g0 = c.createGain(), g1 = c.createGain(), h0 = c.createGain(), h1 = c.createGain();
      g0.gain.value = 0.5; g1.gain.value = 0.5; h0.gain.value = 0.5; h1.gain.value = -0.5;
      o.sp.connect(g0, 0); o.sp.connect(g1, 1); g0.connect(M); g1.connect(M);
      o.sp.connect(h0, 0); o.sp.connect(h1, 1); h0.connect(S); h1.connect(S);
      o.M = M; o.S = S; SS.out = o; SS.src = s; SS.ok = true;
    } catch (e) { SS.err = String((e && e.message) || e); console.warn('Soundstage analyzer:', e); }
  }
  const ssRetry = setInterval(() => { if (SS.ok) clearInterval(ssRetry); else ssBuild(); }, 600);

  function ssMeasure(t, A, B) {
    t.L.getFloatTimeDomainData(A); t.R.getFloatTimeDomainData(B);
    let ll = 0, rr = 0, lr = 0;
    for (let i = 0; i < SS_N; i++) { const l = A[i], r = B[i]; ll += l * l; rr += r * r; lr += l * r; }
    if ((ll + rr) / SS_N < 1e-9) return null;
    const M = (ll + rr + 2 * lr) / 4, S = Math.max(0, (ll + rr - 2 * lr) / 4);
    return { corr: lr / Math.sqrt(ll * rr + 1e-30), width: Math.sqrt(S / (M + S + 1e-30)) * 100,
      bal: ssClamp(10 * Math.log10((rr + 1e-20) / (ll + 1e-20)), -24, 24), sm: ssClamp(10 * Math.log10((S + 1e-20) / (M + 1e-20)), -40, 40) };
  }
  const ssLerp = (cur, n, a) => cur == null ? n : { corr: cur.corr + (n.corr - cur.corr) * a, width: cur.width + (n.width - cur.width) * a,
    bal: cur.bal + (n.bal - cur.bal) * a, sm: cur.sm + (n.sm - cur.sm) * a };

  function ssFit(cv) {
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    return { w, h, dpr };
  }

  function ssBands() {
    const o = SS.out, sr = hxAudio.ctx.sampleRate, nb = SS_N / 2, hz = sr / SS_N;
    o.L.getFloatFrequencyData(ssFd.l); o.R.getFloatFrequencyData(ssFd.r); o.M.getFloatFrequencyData(ssFd.m); o.S.getFloatFrequencyData(ssFd.s);
    const fmin = 40, fmax = Math.min(16000, sr / 2 - 100), out = SS.bands || (SS.bands = Array.from({ length: SS_NB }, () => ({ pan: 0, w: 0, lv: -120 })));
    let mx = -200;
    for (let b = 0; b < SS_NB; b++) {
      const f0 = fmin * Math.pow(fmax / fmin, b / SS_NB), f1 = fmin * Math.pow(fmax / fmin, (b + 1) / SS_NB);
      let i0 = Math.max(1, Math.floor(f0 / hz)), i1 = Math.min(nb - 1, Math.max(i0, Math.ceil(f1 / hz) - 1));
      let pl = 0, pr = 0, pm = 0, ps = 0, n = 0;
      for (let i = i0; i <= i1; i++) { pl += Math.pow(10, ssFd.l[i] / 10); pr += Math.pow(10, ssFd.r[i] / 10); pm += Math.pow(10, ssFd.m[i] / 10); ps += Math.pow(10, ssFd.s[i] / 10); n++; }
      pl /= n; pr /= n; pm /= n; ps /= n;
      const lv = 10 * Math.log10((pl + pr) / 2 + 1e-14);
      const pan = (Math.sqrt(pr) - Math.sqrt(pl)) / (Math.sqrt(pr) + Math.sqrt(pl) + 1e-12), w = Math.sqrt(ps / (pm + ps + 1e-30));
      const o2 = out[b], a = 0.35; o2.pan += (pan - o2.pan) * a; o2.w += (w - o2.w) * a; o2.lv += (lv - o2.lv) * a;
      if (o2.lv > mx) mx = o2.lv;
    }
    SS.ref += (Math.max(mx, -110) - SS.ref) * 0.05;
    return out;
  }

  const ssMuted = () => (getComputedStyle(document.documentElement).getPropertyValue('--text-muted') || '#888').trim() || '#888';

  function ssDrawGonio(cv, live) {
    const { w, h, dpr } = ssFit(cv), ctx = cv.getContext('2d');
    ctx.globalCompositeOperation = 'destination-out'; ctx.globalAlpha = 1; ctx.fillStyle = 'rgba(0,0,0,0.2)'; ctx.fillRect(0, 0, w, h);
    if (!live) return;
    const gl = ssTd.a, gr = ssTd.b;
    let pk = 0; for (let i = 0; i < SS_N; i++) { const a = Math.abs(gl[i]), b = Math.abs(gr[i]); if (a > pk) pk = a; if (b > pk) pk = b; }
    const target = ssClamp(0.92 / Math.max(pk, 0.04), 1, 14); SS.k += (target - SS.k) * 0.08;
    const cx = w / 2, cy = h / 2, R0 = h * 0.46, k = SS.k * 0.5;
    ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = SS.accent;
    ctx.globalAlpha = 0.14; const big = 5 * dpr;
    for (let i = 0; i < SS_N; i += 3) ctx.fillRect(cx + (gr[i] - gl[i]) * k * R0 - big / 2, cy - (gl[i] + gr[i]) * k * R0 - big / 2, big, big);
    ctx.globalAlpha = 0.9; const sm = 2 * dpr;
    for (let i = 0; i < SS_N; i += 2) ctx.fillRect(cx + (gr[i] - gl[i]) * k * R0 - sm / 2, cy - (gl[i] + gr[i]) * k * R0 - sm / 2, sm, sm);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }

  /* STAGE: top-down concert fan. angle = measured pan, arc length = measured width, ring = frequency, brightness = level */
  function ssDrawFan(cv, bands, live) {
    const { w, h, dpr } = ssFit(cv), ctx = cv.getContext('2d'); ctx.clearRect(0, 0, w, h);
    const muted = ssMuted(), acc = SS.accent, D = Math.PI / 180, SPAN = 68;
    const ox = w / 2, oy = h - 12 * dpr, R = Math.min(h - 22 * dpr, w * 0.5 - 8 * dpr), ang = t => -Math.PI / 2 + t * D;
    const fmin = 40, fmax = Math.min(16000, hxAudio.ctx.sampleRate / 2 - 100), rOf = f => R * (0.16 + 0.84 * Math.log(f / fmin) / Math.log(fmax / fmin));
    ctx.save(); ctx.globalAlpha = 0.09; ctx.fillStyle = acc; ctx.beginPath(); ctx.moveTo(ox, oy); ctx.arc(ox, oy, R, ang(-SPAN), ang(SPAN)); ctx.closePath(); ctx.fill(); ctx.restore();
    ctx.strokeStyle = muted; ctx.fillStyle = muted; ctx.lineWidth = dpr; ctx.font = `700 ${8.5 * dpr}px 'IBM Plex Mono',monospace`;
    ctx.globalAlpha = 0.14; [-60, -30, 0, 30, 60].forEach(t => { ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox + Math.cos(ang(t)) * R, oy + Math.sin(ang(t)) * R); ctx.stroke(); });
    [[100, '100'], [1000, '1k'], [10000, '10k']].forEach(([f, t]) => {
      if (f > fmax) return; const r = rOf(f);
      ctx.globalAlpha = 0.3; ctx.setLineDash([2 * dpr, 4 * dpr]); ctx.beginPath(); ctx.arc(ox, oy, r, ang(-SPAN), ang(SPAN)); ctx.stroke(); ctx.setLineDash([]);
      ctx.globalAlpha = 0.85; ctx.textBaseline = 'middle'; ctx.fillText(t, ox + Math.cos(ang(SPAN)) * r + 4 * dpr, oy + Math.sin(ang(SPAN)) * r - 3 * dpr);
    });
    ctx.globalAlpha = 0.55; ctx.beginPath(); ctx.arc(ox, oy, R, ang(-SPAN), ang(SPAN)); ctx.stroke();
    ctx.globalAlpha = 0.85; ctx.textBaseline = 'alphabetic'; ctx.fillText('L', 8 * dpr, h - 6 * dpr); ctx.textAlign = 'right'; ctx.fillText('R', w - 8 * dpr, h - 6 * dpr); ctx.textAlign = 'left';
    ctx.globalAlpha = 1; ctx.fillStyle = muted; ctx.beginPath(); ctx.arc(ox, oy, 4 * dpr, 0, 7); ctx.fill();
    if (!live || !bands) { ctx.globalAlpha = 0.55; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('PLAY AUDIO TO MEASURE', ox, oy - R * 0.5); ctx.textAlign = 'left'; ctx.globalAlpha = 1; return; }
    const thick = Math.max(2 * dpr, (R * 0.84 / SS_NB) * 0.78); let sw = 0, sp = 0;
    ctx.lineCap = 'round';
    for (let b = 0; b < SS_NB; b++) {
      const d = bands[b], t = ssClamp((d.lv - (SS.ref - 42)) / 42, 0, 1); if (t <= 0.03) continue;
      const th = ssClamp(d.pan, -1, 1) * SPAN * 0.92, half = 1.6 + ssClamp(d.w, 0, 1) * 24, r = R * (0.16 + 0.84 * (b + 0.5) / SS_NB);
      sw += t; sp += t * d.pan;
      ctx.globalAlpha = 0.14 + 0.82 * t; ctx.strokeStyle = acc; ctx.lineWidth = thick;
      if (t > 0.55) { ctx.shadowColor = acc; ctx.shadowBlur = 10 * dpr; } else ctx.shadowBlur = 0;
      ctx.beginPath(); ctx.arc(ox, oy, r, ang(th - half), ang(th + half)); ctx.stroke();
      ctx.shadowBlur = 0; ctx.globalAlpha = Math.min(1, 0.3 + t); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ox + Math.cos(ang(th)) * r, oy + Math.sin(ang(th)) * r, Math.max(1, thick * 0.28), 0, 7); ctx.fill();
    }
    ctx.shadowBlur = 0;
    if (sw > 0) {
      SS.cen += (sp / sw - SS.cen) * 0.12; const tc = ssClamp(SS.cen, -1, 1) * SPAN * 0.92, ex = ox + Math.cos(ang(tc)) * R, ey = oy + Math.sin(ang(tc)) * R;
      ctx.globalAlpha = 0.75; ctx.strokeStyle = '#fff'; ctx.lineWidth = dpr; ctx.setLineDash([3 * dpr, 4 * dpr]); ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ex, ey); ctx.stroke(); ctx.setLineDash([]);
      ctx.globalAlpha = 1; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(ex, ey - 5 * dpr); ctx.lineTo(ex + 4 * dpr, ey); ctx.lineTo(ex, ey + 5 * dpr); ctx.lineTo(ex - 4 * dpr, ey); ctx.closePath(); ctx.fill();
    }
    ctx.globalAlpha = 1; ctx.lineCap = 'butt';
  }

  /* BANDS: one row per frequency band */
  function ssDrawRows(cv, bands, live) {
    const { w, h, dpr } = ssFit(cv), ctx = cv.getContext('2d'); ctx.clearRect(0, 0, w, h);
    const padL = 30 * dpr, padR = 6 * dpr, W = w - padL - padR, rowH = h / SS_NB, muted = ssMuted();
    ctx.font = `600 ${8.5 * dpr}px 'IBM Plex Mono',monospace`; ctx.textBaseline = 'middle'; ctx.fillStyle = muted; ctx.strokeStyle = muted;
    const fmin = 40, fmax = Math.min(16000, hxAudio.ctx.sampleRate / 2 - 100);
    ctx.lineWidth = 1; ctx.globalAlpha = 0.25; ctx.beginPath(); ctx.moveTo(padL + W / 2, 0); ctx.lineTo(padL + W / 2, h); ctx.stroke();
    [[100, '100'], [1000, '1k'], [10000, '10k']].forEach(([f, t]) => {
      const y = h - (Math.log(f / fmin) / Math.log(fmax / fmin)) * h;
      ctx.globalAlpha = 0.18; ctx.setLineDash([2 * dpr, 4 * dpr]); ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.globalAlpha = 0.8; ctx.fillText(t, 4 * dpr, y);
    });
    ctx.globalAlpha = 0.7; ctx.textBaseline = 'alphabetic'; ctx.fillText('L', padL + 3 * dpr, h - 3 * dpr); ctx.textAlign = 'right'; ctx.fillText('R', w - padR - 3 * dpr, h - 3 * dpr); ctx.textAlign = 'left';
    if (!live || !bands) { ctx.globalAlpha = 0.5; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('PLAY AUDIO TO MEASURE', padL + W / 2, h / 2); ctx.textAlign = 'left'; ctx.globalAlpha = 1; return; }
    const acc = SS.accent, rr = Math.max(1, rowH * 0.2);
    for (let b = 0; b < SS_NB; b++) {
      const d = bands[b], t = ssClamp((d.lv - (SS.ref - 42)) / 42, 0, 1); if (t <= 0.02) continue;
      const hw = Math.max(2 * dpr, (0.012 + ssClamp(d.w, 0, 1) * 0.42) * W), cxb = padL + W / 2 + ssClamp(d.pan, -1, 1) * W * 0.4;
      const x0 = ssClamp(cxb - hw, padL, w - padR), x1 = ssClamp(cxb + hw, padL, w - padR), y = h - (b + 1) * rowH + rowH * 0.14, hh = rowH * 0.72;
      ctx.globalAlpha = 0.16 + 0.78 * t; ctx.fillStyle = acc;
      if (t > 0.55) { ctx.shadowColor = acc; ctx.shadowBlur = 9 * dpr; } else ctx.shadowBlur = 0;
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x0, y, Math.max(2, x1 - x0), hh, rr); else ctx.rect(x0, y, Math.max(2, x1 - x0), hh); ctx.fill();
      ctx.shadowBlur = 0; ctx.globalAlpha = Math.min(1, 0.35 + t); ctx.fillStyle = '#fff'; ctx.fillRect(cxb - dpr, y, 2 * dpr, hh);
    }
    ctx.globalAlpha = 1; ctx.shadowBlur = 0;
  }

  function ssText(id, t) { const e = document.getElementById(id); if (e && e.textContent !== t) e.textContent = t; }
  function ssUi(vo, vs) {
    const pill = document.getElementById('ss-pill'); if (!pill) return;
    const live = !!vo; pill.dataset.on = live ? '1' : '0'; ssText('ss-pill-t', live ? 'LIVE' : (SS.ok ? 'STANDBY' : 'ARMING'));
    if (!live) { ['ss-w', 'ss-c', 'ss-b'].forEach(i => ssText(i, '—')); ssText('ss-wd', 'ORIG —'); ssText('ss-cd', 'ORIG —'); ssText('ss-bd', '—'); ssText('ss-cstate', SS.err ? 'วัดไม่ได้: ' + SS.err : 'รอสัญญาณเสียง… กดเล่นเพลง'); return; }
    const sg = v => (v >= 0 ? '+' : '') + v.toFixed(1), c2 = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2), sd = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(0);
    ssText('ss-w', vo.width.toFixed(0)); ssText('ss-c', c2(vo.corr)); ssText('ss-b', sg(vo.bal));
    ssText('ss-wd', vs ? `ORIG ${vs.width.toFixed(0)} · Δ${sd(vo.width - vs.width)}` : 'ORIG —');
    ssText('ss-cd', vs ? `ORIG ${c2(vs.corr)}` : 'ORIG —');
    ssText('ss-bd', Math.abs(vo.bal) < 0.7 ? 'CENTERED' : vo.bal > 0 ? 'RIGHT HEAVY' : 'LEFT HEAVY');
    const mk = document.getElementById('ss-cmark'); if (mk) mk.style.left = ((ssClamp(vo.corr, -1, 1) + 1) / 2 * 100).toFixed(1) + '%';
    ssText('ss-cstate', vo.corr > 0.85 ? 'ใกล้โมโน · เวทีแคบ' : vo.corr > 0.3 ? 'MONO-SAFE · สเตอริโอสมดุล' : vo.corr > -0.05 ? 'กว้างมาก · ยังรวมโมโนได้' : '⚠ เฟสหักล้าง · เสี่ยงเสียงหายตอนรวมโมโน');
  }

  function ssTick(ts) {
    requestAnimationFrame(ssTick);
    const cv = document.getElementById('ss-main');
    if (!cv || document.hidden) return;
    if (!SS.ok) ssBuild();
    if (ts - SS.last < 33) return; SS.last = ts;
    if (ts - SS.accT > 1500) { SS.accT = ts; const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(); if (v) SS.accent = v; }
    let mo = null, ms = null, bands = null;
    if (SS.ok) {
      try {
        ms = ssMeasure(SS.src, ssTd.l, ssTd.r);
        mo = ssMeasure(SS.out, ssTd.a, ssTd.b);
        if (mo) bands = ssBands();
      } catch (e) { SS.err = String((e && e.message) || e); }
    }
    SS.vo = mo ? ssLerp(SS.vo, mo, 0.14) : null; SS.vs = ms ? ssLerp(SS.vs, ms, 0.14) : null;
    try {
      if (SS.view === 'scope') ssDrawGonio(cv, !!mo); else if (SS.view === 'bands') ssDrawRows(cv, bands, !!mo); else ssDrawFan(cv, bands, !!mo);
    } catch (e) { SS.err = 'draw: ' + String((e && e.message) || e); }
    if (ts - SS.uiT > 120) { SS.uiT = ts; ssUi(SS.vo, SS.vs); }
  }
  requestAnimationFrame(ssTick);


  /* — premium Concert Hall layout helpers */
  const CH_HALLS = {
    chamber:   { label: 'CHAMBER',   th: 'ห้องเล็ก',   v: { roomMix: 18, roomSize: 85,  roomDamping: 40, earlyRef: 55, lateRef: 30 } },
    concert:   { label: 'CONCERT',   th: 'คอนเสิร์ต',  v: { roomMix: 30, roomSize: 120, roomDamping: 32, earlyRef: 50, lateRef: 42 } },
    grand:     { label: 'GRAND',     th: 'ฮอลล์ใหญ่',  v: { roomMix: 38, roomSize: 138, roomDamping: 26, earlyRef: 45, lateRef: 55 } },
    cathedral: { label: 'CATHEDRAL', th: 'อาสนวิหาร',  v: { roomMix: 46, roomSize: 150, roomDamping: 20, earlyRef: 30, lateRef: 72 } }
  };
  const chRt60 = d => 1.0 + (Math.max(65, Math.min(150, d.roomSize)) / 100 - 0.65) / 0.85 * 1.6;
  const chPre = d => (4 + 16 * (d.stage / 100)) * Math.min(1.5, d.roomSize / 100);
  const chActiveHall = d => Object.keys(CH_HALLS).find(k => Object.keys(CH_HALLS[k].v).every(p => Math.round(d[p]) === CH_HALLS[k].v[p])) || '';
  function chCurve(d) {
    const W = 340, H = 92, pad = 14, rt = chRt60(d), tMax = 2.8, mix = d.roomMix / 100;
    const x = t => pad + (t / tMax) * (W - pad * 2), y = db => 14 + (-db / 60) * (H - 30);
    const lvl = -6 - (1 - Math.min(1, mix * 1.6)) * 18;                       // start level follows reverb mix (visual only)
    let pts = ''; for (let i = 0; i <= 60; i++) { const t = (i / 60) * Math.min(tMax, rt * 1.05); pts += (i ? 'L' : 'M') + x(t).toFixed(1) + ' ' + y(Math.max(-60, lvl - 60 * t / rt)).toFixed(1); }
    const endX = x(Math.min(tMax, rt * 1.05)), pre = chPre(d) / 1000;
    let ticks = ''; for (let k = 0; k < 9; k++) { const t = (0.004 + 0.0045 * k) * Math.min(1.5, d.roomSize / 100) + pre * 0.5, h = (d.earlyRef / 100) * 38 * Math.exp(-k / 4.5); ticks += `<line x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="${H - 16}" y2="${(H - 16 - h).toFixed(1)}" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" opacity="${(0.35 + 0.5 * Math.exp(-k / 5)).toFixed(2)}"/>`; }
    const grid = [0, 1, 2].map(s => `<line x1="${x(s).toFixed(1)}" x2="${x(s).toFixed(1)}" y1="10" y2="${H - 16}" stroke="var(--text-muted)" stroke-opacity=".18" stroke-dasharray="2 4"/><text x="${x(s).toFixed(1)}" y="${H - 4}" fill="var(--text-muted)" font-size="8" font-family="IBM Plex Mono,monospace" text-anchor="middle">${s}s</text>`).join('');
    const op = (0.25 + 0.75 * Math.min(1, mix * 2.2)).toFixed(2);
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="ch-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".34"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
      ${grid}<path d="${pts} L${endX.toFixed(1)} ${H - 16} L${x(0).toFixed(1)} ${H - 16}Z" fill="url(#ch-fill)" opacity="${op}"/>
      <path d="${pts}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" opacity="${op}"/>${ticks}</svg>`;
  }
  window.chRefresh = () => {
    const d = state.dsp, set = (id, v) => { const e = document.getElementById(id); if (e && e.textContent !== v) e.textContent = v; };
    set('ch-rt', chRt60(d).toFixed(1)); set('ch-pre', Math.round(chPre(d))); set('ch-wet', String(Math.round(d.roomMix)));
    const cv = document.getElementById('ch-curve-svg'); if (cv) cv.innerHTML = chCurve(d);
    const act = chActiveHall(d); document.querySelectorAll('[data-ch-hall]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.chHall === act)));
    const card = document.getElementById('ch-card'); if (card) card.dataset.on = window.concertHallOn && window.concertHallOn() ? '1' : '0';
  };
  window.chHall = name => {
    const h = CH_HALLS[name]; if (!h) return;
    Object.keys(h.v).forEach(k => {
      updateDspParam(k, h.v[k]);
      const inp = document.getElementById('sp-s-' + k); if (inp) inp.value = h.v[k];
      const lab = document.getElementById('val-pro-' + k); if (lab) lab.textContent = h.v[k] + '%';
    });
    spRedraw(); chRefresh();
    if (typeof showToast === 'function') showToast('Concert Hall · ' + h.label);
  };
  const chTile = (k, label, sub, min, max, step) => `
    <div class="ch-tile">
      <div class="ch-tile-top"><label for="sp-s-${k}">${label}</label><span id="val-pro-${k}" class="ch-val">${state.dsp[k]}%</span></div>
      <input id="sp-s-${k}" type="range" min="${min}" max="${max}" step="${step}" value="${state.dsp[k]}" class="hx-slider w-full" oninput="updateDspParam('${k}', this.value); spRedraw(); chRefresh()">
      <span class="ch-tile-sub">${sub}</span>
    </div>`;
  const chIco = p => `<span class="ch-ico"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg></span>`;

  const concertHtml = d => `
      <div class="aura-card p-5 cf-wrap ch-card" id="ch-card" data-on="${window.concertHallOn && window.concertHallOn() ? '1' : '0'}">
        <div class="ch-head">
          <div class="ch-head-top">
            <div class="ch-title">
              <span class="ssh-eye">SOUNDSTAGE</span>
              <h3>Concert Hall</h3>
              <p class="ch-sub">ห้องคอนเสิร์ตแบบ convolution สเตอริโอจริง · ปรับเวทีและห้องได้ละเอียด</p>
              <span class="ch-state"><i></i>${window.concertHallOn && window.concertHallOn() ? 'HALL ON' : 'HALL OFF'}</span>
            </div>
            <div class="ssh-act">
              <button type="button" onclick="resetSoundstage()" class="ssh-reset" aria-label="Reset Soundstage" title="Reset"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg></button>
              <button type="button" onclick="applyConcertHallPreset()" role="switch" aria-checked="${window.concertHallOn && window.concertHallOn() ? 'true' : 'false'}" aria-label="Concert Hall" class="ssh-sw"></button>
            </div>
          </div>
          <div class="ch-stats" aria-label="ค่าห้องที่คำนวณจากการตั้ง">
            <div class="ch-stat"><span class="k">RT60 EST.</span><span class="v"><span id="ch-rt">${chRt60(d).toFixed(1)}</span><small>s</small></span></div>
            <div class="ch-stat"><span class="k">PRE-DELAY</span><span class="v"><span id="ch-pre">${Math.round(chPre(d))}</span><small>ms</small></span></div>
            <div class="ch-stat"><span class="k">REVERB MIX</span><span class="v"><span id="ch-wet">${Math.round(d.roomMix)}</span><small>%</small></span></div>
          </div>
          <div class="ch-curve"><span class="cap">DECAY · EARLY / LATE</span><div id="ch-curve-svg">${chCurve(d)}</div></div>
        </div>

        <div class="ch-sect"><h4>HALL CHARACTER</h4><span>เลือกลักษณะห้อง</span></div>
        <div class="ch-hall" role="group" aria-label="ลักษณะห้อง">
          ${Object.entries(CH_HALLS).map(([k, h]) => `<button type="button" data-ch-hall="${k}" aria-pressed="${chActiveHall(d) === k}" onclick="chHall('${k}')"><b>${h.label}</b><em>${h.th}</em></button>`).join('')}
        </div>

        <div class="ch-sect"><h4>LIVE MEASUREMENT</h4><span>วัดจริงจากเอาต์พุต</span></div>
        ${ssHtml()}

        <div class="ch-panel">
          <div class="ch-panel-h">${chIco('<path d="M3 17c3-8 15-8 18 0"/><path d="M7 17c1.5-4 8.5-4 10 0"/><circle cx="12" cy="17" r="1.2"/>')}<div><h4>ตำแหน่งเสียง</h4><p>Stage position · ความกว้าง ระยะ และความสูงของเวที</p></div></div>
          <div class="ch-grid">
            ${chTile('width', 'Width · Stereo M/S', 'ความกว้างของเวที', 0, 200, 2)}
            ${chTile('stage', 'Stage · Distance', 'ระยะที่รู้สึกว่าเสียงอยู่ห่าง (+ pre-delay ห้อง)', 0, 100, 1)}
            ${chTile('depth', 'Depth · Front / back', 'หน้า-หลังของเวที', 0, 100, 1)}
            ${chTile('height', 'Height · Spectral cue', 'สูง-ต่ำ (ใช้โทนเสียงบอก)', 0, 100, 1)}
          </div>
        </div>

        <div class="ch-panel">
          <div class="ch-panel-h">${chIco('<path d="M4 20V9l8-5 8 5v11"/><path d="M9 20v-6h6v6"/>')}<div><h4>ห้องคอนเสิร์ต</h4><p>Hall · เสียงก้อง ขนาด และการดูดซับ</p></div></div>
          <div class="ch-grid">
            ${chTile('roomMix', 'Reverb mix', 'สัดส่วนเสียงสะท้อนห้อง', 0, 100, 1)}
            ${chTile('roomSize', 'Room size', 'ขนาดห้อง (กำหนดเวลาก้อง)', 65, 150, 1)}
            ${chTile('roomDamping', 'Damping', 'การดูดซับความถี่สูง', 5, 80, 1)}
            ${chTile('earlyRef', 'Early reflections', 'เสียงสะท้อนช่วงแรก', 0, 100, 1)}
            ${chTile('lateRef', 'Late reflections', 'เสียงสะท้อนช่วงท้าย', 0, 100, 1)}
          </div>
        </div>

        <details class="ch-fold"><summary>LEAD &amp; BACKING DECK</summary><div class="ch-fold-b">
                    <div class="aura-subsurface p-3 flex flex-col gap-3">
                        <div class="flex items-center justify-between gap-2">
                            <div><span class="tnum micro-label font-semibold">LEAD &amp; BACKING DECK</span><p class="micro-label" style="color:var(--text-secondary)">โหลดสเต็มสองไฟล์แยกกัน แล้วมิกซ์เข้าท่อ DSP เดิม</p></div>
                            <button id="lb-play-btn" onclick="toggleLeadBackingPlayback()" class="px-3 py-2 aura-ctrl aura-accent-pill tnum micro-label font-semibold">${(hxAudio.leadAudioEl && !hxAudio.leadAudioEl.paused) || (hxAudio.backingAudioEl && !hxAudio.backingAudioEl.paused) ? 'PAUSE LEAD + BACKING' : 'PLAY LEAD + BACKING'}</button>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div class="aura-card p-3 flex flex-col gap-2">
                                <strong class="text-xs">LEAD</strong>
                                <span id="lb-lead-name" class="micro-label truncate" style="color:var(--text-secondary)">${escHtml(leadBackingMixer.leadName)}</span>
                                <button onclick="document.getElementById('input-lead-track').click()" class="px-3 py-2 aura-ctrl aura-subsurface micro-label">เลือกไฟล์ Lead</button>
                                <label class="micro-label">Level <span id="lb-lead-gain-value" class="tnum">${Math.round(leadBackingMixer.leadGain * 100)}%</span></label>
                                <input type="range" min="0" max="150" value="${Math.round(leadBackingMixer.leadGain * 100)}" oninput="setLeadBackingGain('lead', this.value)" class="hx-slider w-full">
                            </div>
                            <div class="aura-card p-3 flex flex-col gap-2">
                                <strong class="text-xs">BACKING</strong>
                                <span id="lb-backing-name" class="micro-label truncate" style="color:var(--text-secondary)">${escHtml(leadBackingMixer.backingName)}</span>
                                <button onclick="document.getElementById('input-backing-track').click()" class="px-3 py-2 aura-ctrl aura-subsurface micro-label">เลือกไฟล์ Backing</button>
                                <label class="micro-label">Level <span id="lb-backing-gain-value" class="tnum">${Math.round(leadBackingMixer.backingGain * 100)}%</span></label>
                                <input type="range" min="0" max="150" value="${Math.round(leadBackingMixer.backingGain * 100)}" oninput="setLeadBackingGain('backing', this.value)" class="hx-slider w-full">
                            </div>
                        </div>
                        <p class="micro-label" style="color:var(--text-muted)">เป็น 2-track stem mixer สำหรับไฟล์ Lead/Backing ที่ผู้ใช้เตรียมมา ไม่ใช่ AI source separation; ทั้งสองแทร็กผ่าน DSP master chain เดิม</p>
                    </div>
        </div></details>
        <details class="ch-fold"><summary>SIGNAL NOTES</summary><div class="ch-fold-b">
                    <div class="aura-subsurface p-3 flex flex-col gap-1">
                        <p class="micro-label" style="color:var(--text-secondary)">แผงด้านบนวัดภาพสเตอริโอจริงจากสัญญาณ (ไม่ใช่การวาดตามค่าที่ตั้ง) · Stage ใช้ Haas delay สูงสุด 7 ms; Height เป็น high-shelf cue สูงสุด +2.5 dB ไม่ใช่ HRTF/binaural 3D. Concert Hall ใช้ห้องสังเคราะห์แบบ convolution สเตอริโอจริง (สร้าง IR ในเครื่อง) ไม่ใช่ IR ที่วัดจากห้องจริง หรือ RT60-certified reverb.</p>
                        <p class="micro-label" style="color:var(--text-secondary)">LEAD / BACKING และ 4-stem isolation จะเปิดเป็นการแยกจริงได้เมื่อเชื่อม model inference ที่ส่ง PCM stems แยกช่องแล้วเท่านั้น; UI meter ไม่ถือเป็นผลแยกเสียงจริง.</p>
                    </div>
        </div></details>
      </div>`;

  const baseSpatial = renderProSpatialSection;
  renderProSpatialSection = function (d) {
    const on = !!d.crossfeedOn;
    return concertHtml(d) + `
      <div id="cf-card" class="aura-card p-5 cf-wrap mt-4 ${on ? '' : 'cf-off'}">
        <div class="cf-head">
          <div>
            <h3 class="text-sm font-semibold">Headphone Crossfeed</h3>
            <p id="cf-status" class="micro-label mt-1" style="color:var(--text-secondary)">${on ? 'เปิดอยู่ — ย่านต่ำจากแต่ละข้างไหลข้ามไปอีกหูแบบฟังจากลำโพง' : 'ปิดอยู่ — แตะหรือลากกราฟเพื่อเปิดและปรับทันที'}</p>
          </div>
          <button type="button" role="switch" aria-checked="${on}" id="cf-switch" aria-label="Crossfeed" class="cf-switch" onclick="updateDspParam('crossfeedOn', !state.dsp.crossfeedOn); renderApp();"></button>
        </div>

        <div class="cf-stage">
          <svg id="cf-head" class="cf-headsvg" viewBox="0 0 340 124" role="img" aria-label="แผนภาพมองจากด้านบน: เสียงตรงเข้าหูข้างเดียวกัน เสียงข้ามหูอ้อมศีรษะไปอีกข้าง">${headInner(d)}</svg>
          <svg class="cf-graph" viewBox="0 0 ${W} ${H}" tabindex="0" role="group"
            aria-label="กราฟตอบสนองความถี่ ลากจุดเพื่อปรับ Cutoff (ซ้าย-ขวา) และ Feed Level (ขึ้น-ลง) หรือใช้ปุ่มลูกศร"
            onpointerdown="cfGDown(event)" onpointermove="cfGMove(event)" onpointerup="cfGUp()" onpointercancel="cfGUp()" onkeydown="cfGKey(event)">
            ${graphFrame()}<g id="cf-g">${graphInner(d)}</g>
          </svg>
          <div class="cf-legend micro-label" style="color:var(--text-secondary)">
            <span><i class="cf-sw d"></i>เสียงตรง (หูข้างเดียวกัน)</span>
            <span><i class="cf-sw"></i>เสียงข้ามหู · ลากจุดเพื่อปรับ</span>
          </div>
        </div>

        <button type="button" id="cf-ab" class="cf-ab" aria-pressed="false" onpointerdown="cfABDown()" onpointerup="cfABUp()" onpointerleave="cfABUp()" onpointercancel="cfABUp()" onblur="cfABUp()" onkeydown="cfABKey(event,true)" onkeyup="cfABKey(event,false)" oncontextmenu="return false">${abLabel(on)}</button>

        <div id="cf-presets" class="cf-chips">${presetsInner(d)}</div>

        <div class="cf-tiles">
          ${tile('crossfeedLevelDb', 'Feed level', 3, 12, 0.5, 'น้อย = ผสมแรง เวทีแคบลง · มาก = ผสมเบา')}
          ${tile('crossfeedFc', 'Head-shadow cutoff', 300, 1200, 10, 'ผสมเฉพาะย่านต่ำกว่านี้ (มาตรฐาน ≈ 700 Hz)')}
          ${tile('crossfeedDelayUs', 'Interaural delay', 0, 600, 10, itdSub(d))}
        </div>

        <div class="cf-sep">
          <div>
            <span class="text-xs font-semibold">ถ้ามีเสียงอยู่ซ้ายสุด หูแต่ละข้างได้ยินเท่าไร</span>
            <p class="micro-label" style="color:var(--text-secondary)">แถบเทา = หูซ้าย · แถบสี = หูขวา · ตัวเลข = ซ้ายดังกว่าขวากี่ dB (ติดลบ = ขวาดังกว่า) · ขีดขวาสุด = 0 dB</p>
          </div>
          <div id="cf-sepbody" style="display:flex;flex-direction:column;gap:8px">${sepInner(d)}</div>
          <span class="micro-label" style="color:var(--text-muted)">คำนวณจากค่าที่ตั้งไว้ ไม่ใช่การวัดเสียงจริง</span>
        </div>

        <div class="cf-match">
          <span class="text-xs font-semibold">จับคู่ตามรุ่นหูฟัง</span>
          <div class="cf-row">
            <input type="text" class="cf-input" value="${esc(hp.name)}" list="cf-hp-list" aria-label="รุ่นหูฟัง" placeholder="ค้นหารุ่น เช่น GK Kunten, HD 600, WH-1000XM5" onchange="cfHpName(this.value)">
            <button type="button" class="cf-btn" onclick="cfHpDetect()">ตรวจจับอัตโนมัติ</button>
          </div>
          <datalist id="cf-hp-list">${HP_INDEX.slice().sort((a, b) => a.n.localeCompare(b.n)).map(m => `<option value="${esc(m.n)}">${esc(HP_PROFILES[m.t].label.split(' (')[0])}</option>`).join('')}</datalist>
          ${hp.fav.length ? `<div class="cf-seg">${hp.fav.map((f, i) => `<span class="cf-fav"><button type="button" onclick="cfHpName(${esc(JSON.stringify(f))})">${esc(f)}</button><button type="button" aria-label="ลบ ${esc(f)}" onclick="cfHpFavDel(${i})">×</button></span>`).join('')}</div>` : ''}
          <div class="cf-seg" role="group" aria-label="ประเภทหูฟัง">
            <button type="button" class="cf-chip" aria-pressed="${hp.mode === 'auto'}" onclick="cfHpType('auto')"><b>อัตโนมัติ</b></button>
            ${HP_ORDER.map(id => `<button type="button" class="cf-chip" aria-pressed="${hp.mode === id}" onclick="cfHpType('${id}')"><b>${TYPE_SHORT[id]}</b></button>`).join('')}
          </div>
          ${hpNote(hp.name) ? `<span class="micro-label" style="color:var(--text-secondary)">${esc(hpNote(hp.name))}</span>` : ''}
          <span class="micro-label" style="color:var(--text-secondary)">${esc(hp.note) || `มีรายชื่อในตัว ${HP_INDEX.length} รุ่น · จับคู่ตามประเภทเป็นค่าเริ่มต้นโดยประมาณ ปรับต่อได้ตามหูคุณ`}</span>
        </div>

        <details class="cf-details">
          <summary>ข้อมูลเทคนิค</summary>
          <p class="micro-label mt-2" style="color:var(--text-muted)">ใช้กับหูฟังเท่านั้น (ถ้าใช้ลำโพงให้ปิด) • ย่านต่ำของเสียงที่อยู่กลางภาพถูกชดเชยให้ระดับคงเดิม • อยู่ก่อน Limiter และข้ามไปเมื่อกด Bypass จริง • เป็นโมเดลดีเลย์+ฟิลเตอร์ ไม่ใช่ HRTF/binaural • พรีเซ็ตอิงค่ามาตรฐาน bs2b (Natural 700 Hz/4.5 dB), Chu Moy (700 Hz/6 dB), Jan Meier (650 Hz/9.5 dB) • เห็นผลชัดสุดกับเพลงเก่าที่แยกเครื่องดนตรีสุดซ้าย/ขวา • เส้นเสียงตรงบนกราฟเป็นค่าประมาณเพื่อการมองภาพ</p>
        </details>
      </div>`;
  };

  /* ---------- Presets / JSON: carry Crossfeed too ---------- */
  if (window.AURA_FX) {
    const g0 = AURA_FX.grab, a0 = AURA_FX.apply;
    AURA_FX.grab = () => { const r = g0(); r.crossfeed = CF_KEYS.reduce((o, k) => (o[k] = state.dsp[k], o), {}); return r; };
    AURA_FX.apply = fx => {
      const ok = a0(fx);
      if (fx && fx.crossfeed) { Object.assign(state.dsp, sanitizeDsp(fx.crossfeed)); hxAudio.syncDsp(); }
      return ok;
    };
  }

  PR116_MATRIX_ITEMS.push({ group: 'Spatial & Room', name: 'Headphone Crossfeed (LP head-shadow + ITD delay)', status: 'connected', hook: 'BiquadFilter lowshelf/lowpass + DelayNode · before Shared Limiter' });
})();
