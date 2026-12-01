/* · reset all 4 stems in place (no renderApp => no scroll jump); toast in TH / EN / JA */
(function () {
  'use strict';
  var T = function (a, b, c) { return typeof bsT === 'function' ? bsT(a, b, c) : a; };
  window.resetStemMixer = function () {
    try {
      Object.keys(state.stemMixer).forEach(function (id) { var st = state.stemMixer[id]; if (st) { st.gainDb = 0; st.mute = false; st.solo = false; } });
      commitStemMixer('all', 'reset');
      if (window.hxStemSync) window.hxStemSync();
      var b = document.getElementById('hx-stem-reset');
      if (b) { b.classList.remove('is-spin'); void b.offsetWidth; b.classList.add('is-spin'); setTimeout(function () { b.classList.remove('is-spin'); }, 520); }
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) {}
      showToast(T('รีเซ็ตทั้ง 4 สเต็มกลับค่าเริ่มต้นแล้ว', 'All 4 stems reset to default', '4ステムをすべて初期値に戻しました'));
    } catch (e) { console.warn('[stem reset]', e); }
  };
})();
