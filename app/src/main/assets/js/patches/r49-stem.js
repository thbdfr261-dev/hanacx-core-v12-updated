/* · 4-STEM: M / S / + / − update in place. No renderApp => no scroll jump, no panel collapse. */
(function () {
  'use strict';
  var cardOf = function (id) { return document.querySelector('.hx-sx-card[data-stem="' + id + '"]'); };
  var pct = function (db) { return ((Math.max(-12, Math.min(6, Number(db) || 0)) + 12) / 18 * 100).toFixed(1) + '%'; };
  var buzz = function () { try { if (navigator.vibrate) navigator.vibrate(8); } catch (e) {} };

  function sync() {
    try {
      var m = state.stemMixer; if (!m) return;
      STEM_DEFS.forEach(function (s) {
        var st = m[s.id], c = cardOf(s.id); if (!st || !c) return;
        c.classList.toggle('is-silent', !isStemAudible(s.id));
        c.style.setProperty('--p', pct(st.gainDb));
        ['mute', 'solo'].forEach(function (k) {
          var b = c.querySelector('[data-act="' + k + '"]'); if (!b) return;
          b.classList.toggle('is-active', !!st[k]); b.setAttribute('aria-pressed', String(!!st[k]));
        });
        var r = c.querySelector('input[type=range]'); if (r) r.value = st.gainDb;
        var g = document.getElementById('hx-stem-gain-' + s.id);
        if (g) g.textContent = (st.gainDb >= 0 ? '+' : '') + Number(st.gainDb).toFixed(1) + ' dB';
        var q = document.getElementById('hx-stem-ratio-' + s.id);
        if (q) q.textContent = getStemAmplitudeRatio(s.id).toFixed(3) + '×';
      });
      if (typeof renderNowPlayingStems === 'function') renderNowPlayingStems();
    } catch (e) { console.warn('[stem sync]', e); }
  }
  window.hxStemSync = sync;

  var prevPreview = window.previewStemGain;
  window.previewStemGain = function (id, v) {
    prevPreview(id, v);
    var st = state.stemMixer && state.stemMixer[id], c = cardOf(id);
    if (st && c) c.style.setProperty('--p', pct(st.gainDb));
  };
  window.adjustStemGain = function (id, d) {
    var st = state.stemMixer && state.stemMixer[id]; if (!st) return;
    st.gainDb = Math.max(-12, Math.min(6, Math.round((st.gainDb + d) * 2) / 2));
    commitStemMixer(id, 'gain'); sync();
  };
  window.toggleStemMute = function (id) {
    var st = state.stemMixer && state.stemMixer[id]; if (!st) return;
    st.mute = !st.mute; commitStemMixer(id, 'mute'); sync(); buzz();
  };
  window.toggleStemSolo = function (id) {
    var st = state.stemMixer && state.stemMixer[id]; if (!st) return;
    st.solo = !st.solo; commitStemMixer(id, 'solo'); sync(); buzz();
  };
  document.addEventListener('dblclick', function (e) {
    var r = e.target.closest && e.target.closest('.hx-sx-range'); if (!r) return;
    var c = r.closest('.hx-sx-card'); if (c) { setStemGain(c.dataset.stem, 0); sync(); }
  });
})();
