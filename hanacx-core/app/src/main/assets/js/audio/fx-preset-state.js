/* =====================================================================
 AURA OS — FX state in saved presets + JSON export/import
 Master Stage / 3-Band / Exciter / Glue / Limiter-release already live in state.dsp;
 Dynamic EQ lives in state.deq, so it is added to the JSON and to user presets here.
 ===================================================================== */
(() => {
  const KEYS = ['mbX1', 'mbX2', 'mbThresh', 'exciterAmount', 'glueAmount', 'advRelease', 'advLookahead', 'truePeak', 'mbAmount', 'mbLow', 'mbMid', 'mbHigh', 'airAmount', 'exFreq', 'exWarmth', 'vocalDrive', 'vocalWarmth', 'vocalMix', 'vocalLow', 'vocalHigh', 'dblAmount', 'dblTime', 'dblDepth', 'dblSpread', 'glueAttack', 'glueRelease', 'glueMix', 'glueSc', 'glueMakeup', 'limAdaptive', 'limClip', 'vBassAmount', 'vBassFreq', 'vBassWarm'];
  const LS = 'aura.deq.v1';
  const num = (v, lo, hi, d) => (typeof v === 'number' && Number.isFinite(v)) ? Math.min(hi, Math.max(lo, v)) : d;
  const saveDeq = () => { try { localStorage.setItem(LS, JSON.stringify({ on: state.deq.on, bands: state.deq.bands })); } catch (_) {} };

  const normDeq = o => {
    if (!o || typeof o !== 'object' || !Array.isArray(o.bands) || o.bands.length !== 4) return null;
    return { on: o.on === true, bands: o.bands.map((b, i) => { b = (b && typeof b === 'object') ? b : {}; const c = state.deq.bands[i];
      return { on: b.on === true, mode: b.mode === 'below' ? 'below' : 'above', fc: num(b.fc, 20, 20000, c.fc), q: num(b.q, 0.3, 8, c.q), rg: num(b.rg, -12, 12, c.rg), th: num(b.th, -60, 0, c.th) }; }) };
  };
  const grab = () => ({
    dsp: KEYS.reduce((o, k) => (o[k] = state.dsp[k], o), {}),
    deq: { on: state.deq.on, bands: state.deq.bands.map(b => ({ ...b })) }
  });
  const apply = fx => {
    if (!fx || typeof fx !== 'object') return false;
    const src = {}; KEYS.forEach(k => { if (fx.dsp && fx.dsp[k] !== undefined) src[k] = fx.dsp[k]; });
    Object.assign(state.dsp, sanitizeDsp(src));
    const d = normDeq(fx.deq); if (d) { state.deq.on = d.on; state.deq.bands = d.bands; saveDeq(); }
    hxAudio.syncDsp(); return true;
  };
  window.AURA_FX = { grab, apply, normDeq };

  // Export: add Dynamic EQ to the JSON (state.dsp already carries the other keys)
  const baseOpen = openPresetJsonModal;
  openPresetJsonModal = function () {
    baseOpen();
    const ta = document.getElementById('preset-json-textarea');
    if (ta) ta.value = JSON.stringify({ preset: state.activePreset, graphLocked: !!state.graphLocked, dsp: state.dsp, deq: grab().deq }, null, 2);
  };

  // Import: restore Dynamic EQ first, then let the original importer handle dsp
  const baseImport = importPresetJsonFromModal;
  importPresetJsonFromModal = function () {
    let parsed = null;
    try { parsed = JSON.parse(document.getElementById('preset-json-textarea').value); } catch (_) {}
    const d = parsed && normDeq(parsed.deq);
    if (d) { state.deq.on = d.on; state.deq.bands = d.bands; saveDeq(); }
    if (d && !parsed.dsp) { hxAudio.syncDsp(); closePresetJsonModal(); showToast('นำเข้า Dynamic EQ สำเร็จ'); renderApp(); return; }
    baseImport();
  };
})();
