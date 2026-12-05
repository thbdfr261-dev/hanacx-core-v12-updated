/* AURA OS — Now Playing premium layer
 3-dot menu actions, glass lyrics box settings, drag-to-seek, playing state for the artwork.
 Only calls functions that already exist; adds no audio nodes. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const toast = m => { if (typeof showToast === 'function') showToast(m); };

  /* ---- saved settings: lyrics visibility + glass box opacity ---- */
  const KEY = { lyrics: 'hx.np.lyrics', glass: 'hx.np.glass' };
  const np = { lyrics: true, glass: 22 };
  try {
    if (localStorage.getItem(KEY.lyrics) === '0') np.lyrics = false;
    const g = parseInt(localStorage.getItem(KEY.glass), 10);
    if (Number.isFinite(g)) np.glass = clamp(g, 6, 70);
  } catch (_) {}
  const save = () => {
    try { localStorage.setItem(KEY.lyrics, np.lyrics ? '1' : '0'); localStorage.setItem(KEY.glass, String(np.glass)); } catch (_) {}
  };

  function syncGlassUi() {
    document.documentElement.style.setProperty('--np-glass-pct', np.glass + '%');
    const range = $('np-glass-range'); if (range && range.value !== String(np.glass)) range.value = String(np.glass);
    const val = $('np-glass-val'); if (val) val.textContent = np.glass + '%';
    document.querySelectorAll('[data-np-glass]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.npGlass) === np.glass)));
  }
  function syncLyricsUi() {
    const card = $('np-lyrics-card'); if (card) card.dataset.off = np.lyrics ? '0' : '1';
    const sw = $('np-sw-lyrics'); if (sw) sw.setAttribute('aria-checked', String(np.lyrics));
  }
  window.npSetGlass = v => { np.glass = clamp(Math.round(Number(v)), 6, 70); syncGlassUi(); save(); };
  window.npToggleLyrics = () => { np.lyrics = !np.lyrics; syncLyricsUi(); save(); };

  /* ---- 3-dot menu actions ---- */
  window.npMenuAction = a => {
    if (a === 'sleep') { if (typeof window.cycleSleepTimer === 'function') window.cycleSleepTimer(); return; } // keep menu open to cycle
    window.closeNowPlayingToolsMenu();
    switch (a) {
      case 'songs': if (window.pickSongs) window.pickSongs(); break;
      case 'folder': if (window.scanMusicFolder) window.scanMusicFolder(); break;
      case 'lyrics-file': if (window.pickLyricsFile) window.pickLyricsFile(); break;
      case 'lyrics-online': if (window.refetchLyricsOnline) window.refetchLyricsOnline(); break;
      case 'cover':
        if (state.sourceType === 'stream') { toast('สตรีมวิทยุใช้โลโก้ของสถานี จึงเปลี่ยนรูปปกไม่ได้'); break; }
        triggerUploadCoverArt();
        break;
      case 'audio':
      case 'visuals': window.runNowPlayingTool(a); break;
    }
  };

  /* ---- drag / keyboard seek on the progress rail ---- */
  let pending = null, raf = 0;
  const flushScrub = () => { raf = 0; if (pending) { window.scrubNowPlayingProgress(pending); pending = null; } };
  window.npScrubStart = e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const track = $('np-progress-track'); if (!track) return;
    try { track.setPointerCapture(e.pointerId); } catch (_) {}
    track.dataset.drag = '1';
    window.scrubNowPlayingProgress(e);
    const move = ev => { pending = ev; if (!raf) raf = requestAnimationFrame(flushScrub); };
    const up = () => {
      track.dataset.drag = '0';
      track.removeEventListener('pointermove', move);
      track.removeEventListener('pointerup', up);
      track.removeEventListener('pointercancel', up);
    };
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', up);
    track.addEventListener('pointercancel', up);
  };
  window.npScrubKey = e => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 5 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -5 : 0;
    if (!step) return;
    e.preventDefault();
    if ((state.sourceType === 'file' || state.sourceType === 'stream') && hxAudio.audioEl && isFinite(hxAudio.audioEl.duration)) {
      hxAudio.audioEl.currentTime = clamp(hxAudio.audioEl.currentTime + step, 0, hxAudio.audioEl.duration);
    } else if (state.sourceType === 'synth') {
      state.virtualTime = clamp(state.virtualTime + step, 0, state.virtualDuration);
    }
    if (typeof tickPlaybackProgress === 'function') tickPlaybackProgress();
  };

  /* ---- keep the artwork "lifted" while playing, and the source label current ---- */
  const SRC = { file: 'จากไฟล์เพลง', stream: 'สตรีมวิทยุ', synth: 'เสียงทดสอบ' };
  function refresh() {
    const d = $('now-playing-drawer'); if (!d) return;
    const playing = String(!!state.isPlaying);
    if (d.dataset.playing !== playing) d.dataset.playing = playing;
    const label = $('np-source-label');
    const key = SRC[state.sourceType] ? state.sourceType : 'synth';
    if (label && label.dataset.k !== key) { label.dataset.k = key; label.textContent = SRC[key]; }
    const tr = $('np-progress-track'), fill = $('np-progress-fill');
    if (tr && fill) {
      const value = String(Math.round(parseFloat(fill.style.width) || 0));
      if (tr.getAttribute('aria-valuenow') !== value) tr.setAttribute('aria-valuenow', value);
    }
  }
  let watch = 0;
  const baseOpen = window.openNowPlayingDrawer, baseClose = window.closeNowPlayingDrawer;
  window.openNowPlayingDrawer = function () {
    baseOpen.apply(this, arguments);
    syncGlassUi(); syncLyricsUi(); refresh();
    clearInterval(watch); watch = setInterval(refresh, 800);
  };
  window.closeNowPlayingDrawer = function () {
    baseClose.apply(this, arguments);
    clearInterval(watch); watch = 0;
  };

  syncGlassUi(); syncLyricsUi();
})();
