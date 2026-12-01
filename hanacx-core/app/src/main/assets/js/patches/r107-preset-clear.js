/* · Preset switch: "ล้างเอฟเฟกต์อื่นก่อนใช้ Preset" (default ON)
 ON -> before a preset is applied, turn off the optional systems (Exciter, Air, Glue, 3-Band, Adaptive/Clip limiter,
 Crossfeed, Impulse Response, Dynamic EQ, Auto Loudness). The preset then switches on only what it defines itself.
 OFF -> old behaviour: systems the preset does not define keep their current state. */
(function () {
  var KEY = 'hx.presetClearFx';
  function on() { try { return localStorage.getItem(KEY) !== '0'; } catch (e) { return true; } }
  window.hxPresetClearOn = on;
  window.hxPresetClearToggle = function () {
    var v = !on();
    try { localStorage.setItem(KEY, v ? '1' : '0'); } catch (e) {}
    document.querySelectorAll('.hxp-sw').forEach(function (b) { b.setAttribute('aria-pressed', v ? 'true' : 'false'); });
    if (typeof showToast === 'function') showToast(v ? 'Preset จะล้างเอฟเฟกต์อื่นก่อนใช้' : 'Preset จะคงเอฟเฟกต์อื่นไว้ตามเดิม');
  };
  function neutralize() {
    var d = state.dsp;
    Object.assign(d, { exciterAmount: 0, airAmount: 0, vocalDrive: 0, dblAmount: 0, glueAmount: 0, mbAmount: 0, mbLow: 0, mbMid: 0, mbHigh: 0,
      limAdaptive: false, limClip: 0, crossfeedOn: false, irOn: false });
    try { if (d.loudAutoOn || d.loudContinuous) { if (window.luSet) { luSet('loudContinuous', false); luSet('loudAutoOn', false); } else { d.loudContinuous = false; d.loudAutoOn = false; } } } catch (e) {}
    if (state.deq) {
      state.deq.on = false;
      try { localStorage.setItem('aura.deq.v1', JSON.stringify({ on: false, rel: state.deq.rel === true, bands: state.deq.bands })); } catch (e) {}
    }
  }
  var prev = applySoundLabPreset;
  applySoundLabPreset = function (name) {
    try { if (on() && SOUND_LAB_PRESETS[name]) neutralize(); } catch (e) {}
    return prev.apply(this, arguments);
  };
  var pp = window.hxPresetPanel;
  window.hxPresetPanel = function () {
    var h = pp.apply(this, arguments), a = on() ? 'true' : 'false';
    var row = '<div class="hxp-clr"><span class="hxp-clr-t"><b>ล้างเอฟเฟกต์อื่นก่อนใช้ Preset</b>' +
      '<small>เปิด: ปิด Exciter, Glue, 3-Band, Crossfeed, IR, Dynamic EQ, Auto Loudness ก่อน แล้วเปิดเฉพาะที่ Preset กำหนด · ปิด: ระบบที่ Preset ไม่ได้ตั้งจะคงเดิม</small></span>' +
      '<button type="button" class="hxp-sw" aria-pressed="' + a + '" aria-label="ล้างเอฟเฟกต์อื่นก่อนใช้ Preset" onclick="hxPresetClearToggle()"></button></div>';
    return h.replace('<input type="search"', row + '<input type="search"');
  };
})();
