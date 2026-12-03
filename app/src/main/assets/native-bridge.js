/* HANAC-X native bridge (Android shell only; does nothing in a normal browser).
 * 1) Keeps the foreground service in sync with the page's own <audio> playback (Web Audio path) -> background play.
 * 2) Exposes window.HanacNative for the native Oboe path (decode in Kotlin, bypasses the page's Web Audio/DSP chain).
 *    assets/native-ui.js drives it from the player UI (Settings > Native Oboe). */
(function () {
  'use strict';
  var B = window.HanacBridge;
  if (!B) return;
  function safe(fn, dflt) { try { return fn(); } catch (e) { return dflt; } }

  var H = window.HanacNative = {
    available: true,
    version: safe(function () { return B.version(); }, 0),
    systemSnapshot: function () { return JSON.parse(B.systemSnapshot()); },
    onEnded: null,                     // native-ui.js sets this: Kotlin calls it when a native track has played to the end
    dac: function () { return JSON.parse(B.dacInfo()); },
    status: function () { return JSON.parse(B.status()); },
    fileMetadata: function (name, size) {
      if (typeof B.fileMetadata !== "function") return null;
      try { return JSON.parse(B.fileMetadata(name, size)); } catch (e) { return null; }
    },
    fileMetadataById: function (fileId) {
      if (typeof B.fileMetadataById !== "function") return null;
      try { return JSON.parse(B.fileMetadataById(String(fileId || ""))); } catch (e) { return null; }
    },
    auditReport: function () { return typeof B.auditReport === "function" ? JSON.parse(B.auditReport()) : null; },
    /** file: a File the user picked through the system chooser. opts: {startMs, title, artist, bitPerfect}. -> boolean */
    playFile: function (file, opts) { return H.playByName(file.name, file.size, opts); },
    /** Legacy chooser lookup for File objects or older saved track records. */
    playByName: function (name, size, opts) {
      opts = opts || {};
      return !!B.playPicked(name, size, opts.startMs || 0, opts.title || name, opts.artist || '', !!opts.bitPerfect);
    },
    /** Stable SAF document identity used by the Android folder library. */
    playById: function (fileId, opts) {
      if (typeof B.playPickedById !== "function") return false;
      opts = opts || {};
      return !!B.playPickedById(String(fileId || ""), opts.startMs || 0, opts.title || 'HANAC-X', opts.artist || '', !!opts.bitPerfect);
    },
    /** True when the legacy chooser lookup is available. */
    canPlay: function (name, size) { return typeof B.canPlay === 'function' && !!B.canPlay(name, size); },
    canPlayById: function (fileId) { return typeof B.canPlayById === 'function' && !!B.canPlayById(String(fileId || "")); },
    /** Software volume 0..1. Returns false when not applied (bit-perfect: use the system / DAC volume). */
    setVolume: function (v) { return typeof B.setVolume === 'function' && !!B.setVolume(+v); },
    /** System media volume 0..1 (what bit-perfect obeys; the samples stay untouched). Returns false when unavailable. */
    setSystemVolume: function (v) { return typeof B.setSystemVolume === 'function' && !!B.setSystemVolume(+v); },
    /** Current system media volume 0..1, or -1 when unavailable. */
    getSystemVolume: function () { return typeof B.getSystemVolume === 'function' ? +B.getSystemVolume() : -1; },
    /** Native DSP chain (native playback only; off in bit-perfect). cfg: {preset:'warm'} or
     *  {on, inputGain, outputGain, eqOn, preamp, autoPreamp, eq:[{on,type,freq,gain,q}x40], mbcOn, xover1, xover2,
     *   bands:[{threshold,ratio,attack,release,knee,makeup}x3], stereoOn, width, midDb, sideDb, bassMono,
     *   crossfeedOn, crossfeedDb, crossfeedHz, crossfeedUs, limiterOn, limiterCeiling,
     *   deEsserOn, deEsserThresh, deEsserDepth, deEsserHz, exciterOn, exciterAmount, exciterHz, exciterWarmth}. Presets: flat, warm, bass-tight, vocal, headphone, loudness. */
    setDsp: function (cfg) { return typeof B.setDsp === 'function' && !!B.setDsp(JSON.stringify(cfg || {})); },
    /** -> [inPeakDb, outPeakDb, grLow, grMid, grHigh, momentaryLufs, shortTermLufs, integratedLufs] (-200 = n/a) */
    dspMeters: function () { return typeof B.dspMeters === 'function' ? JSON.parse(B.dspMeters()) : []; },
    resetLoudness: function () { if (typeof B.resetLoudness === 'function') B.resetLoudness(); },
    /** 0 TPDF, 1 light noise shaping, 2 deep noise shaping (16/24-bit output only). */
    setDither: function (m) { if (typeof B.setDither === 'function') B.setDither(m | 0); },
    /** Gapless (bridge v3): queue the next picked file so it continues with no gap (same rate/channels; otherwise the page advances as usual). */
    preloadNext: function (name, size, opts) { opts = opts || {}; return typeof B.preloadNext === 'function' && !!B.preloadNext(name, size, opts.title || name, opts.artist || ''); },
    preloadNextById: function (fileId, opts) {
      if (typeof B.preloadNextById !== 'function') return false;
      opts = opts || {};
      return !!B.preloadNextById(String(fileId || ""), opts.title || 'HANAC-X', opts.artist || '');
    },
    clearNext: function () { if (typeof B.clearNext === 'function') B.clearNext(); },
    /** Native crossfade (bridge v4): length in ms, 0 = off. Applies to the hop to the file queued with preloadNext (same rate/channels; otherwise the page advances as usual). -> true when the shell supports it. */
    setCrossfade: function (ms) { if (typeof B.setCrossfade !== 'function') return false; B.setCrossfade(Math.max(0, Math.min(12000, ms | 0))); return true; },
    /** ReplayGain (dB) of the file about to be queued with preloadNext (crossfade keeps both tracks at their own loudness). NaN = unknown. */
    setNextReplayGain: function (db) { if (typeof B.setNextReplayGain === 'function') B.setNextReplayGain(isFinite(db) ? +db : NaN); },
    /** ReplayGain in dB, applied before the native DSP (ignored in bit-perfect). */
    setReplayGain: function (db) { if (typeof B.setReplayGain === 'function') B.setReplayGain(+db || 0); },
    /** Playback speed 0.5..2.0 -> true when applied (false in bit-perfect). */
    setSpeed: function (r) { return typeof B.setSpeed === 'function' && !!B.setSpeed(+r || 1); },
    /** -> 192 numbers: 64 spectrum bins (0..1), 64 waveform L, 64 waveform R (-1..1). */
    spectrum: function () { try { return typeof B.spectrum === 'function' ? JSON.parse(B.spectrum()) : []; } catch (e) { return []; } },
    /** Persistent library (bridge v5): folder grants + picked files survive app restarts; scanning happens in Kotlin. */
    persistent: typeof B.pickFolder === 'function',
    onLibrary: function (n) { if (n >= -2 && typeof window.importNativeLibrary === 'function') window.importNativeLibrary(H.library()); },   // refresh for track counts, scan failure (-1), and folder removal (-2)
    pickFolder: function () { if (typeof B.pickFolder === 'function') B.pickFolder(); },     // system folder picker -> scan -> onLibrary
    rescan: function () { if (typeof B.rescanLibrary === 'function') B.rescanLibrary(); },
    folders: function () { try { return JSON.parse(B.libraryFolders()); } catch (e) { return []; } },
    removeFolder: function (uri) { if (typeof B.removeFolder === 'function') B.removeFolder(uri); },
    /** -> [{id,name,size,path,mtime}] (audio + .lrc); use stable-ID methods for Android folder-library tracks. */
    library: function () { try { return JSON.parse(B.libraryJson()); } catch (e) { return []; } },
    _onLibrary: function (n) { if (typeof H.onLibrary === 'function') { try { H.onLibrary(n); } catch (e) {} } },
    pause: function () { B.pause(); },
    resume: function () { B.resume(); },
    seek: function (ms) { B.seek(ms); },
    stop: function () { B.stopNative(); },
    endSession: function () { B.endSession(); },
    _cmd: function (c) {               // called by Kotlin (notification buttons, audio focus, headset unplug)
      var el = last || (typeof hxAudio !== 'undefined' && hxAudio.audioEl);   // hxAudio is a top-level const: not a window property
      if (c === 'pause') { if (el) el.pause(); }
      else if (c === 'play') { if (el) { var p = el.play(); if (p && p.catch) p.catch(function () {}); } }
      else if (c === 'next') { if (window.nextTrack) window.nextTrack(); }
      else if (c === 'prev') { if (window.prevTrack) window.prevTrack(); }
      else if (c === 'ended') { if (typeof H.onEnded === 'function') H.onEnded(); }
    }
  };

  // Kotlin rescans granted folders at startup, usually before this script exists: pick up what it has, rescan if it is still empty.
  if (H.persistent) setTimeout(function () {
    var have = H.library();
    if (have.length) { H.onLibrary(have.length); }
    else if (H.folders().length) H.rescan();
  }, 1000);

  // ---- foreground-service sync ------------------------------------------------------------------------------------
  var els = [], last = null, sent = '';
  function meta() {
    var t = 'HANAC-X', a = '';
    try { var s = state.songs[state.activeTrackIndex]; if (s) { t = s.title || t; a = s.artist || ''; } } catch (e) {}
    return { t: t, a: a };
  }
  function anyPlaying() { return els.some(function (e) { return !e.paused && !e.ended; }); }
  var coverKey = '', coverTrackId = '';
  function pushCover() {
    if (typeof B.setCover !== 'function') return;
    var track = safe(function () { return state.songs[state.activeTrackIndex]; }, null);
    var id = track ? String(track.id) : '';
    var url = track ? safe(function () { return getTrackArtwork(track) || ''; }, '') : '';
    var key = id + '\u0000' + url;
    if (key === coverKey) return;

    var trackChanged = id !== coverTrackId;
    coverKey = key;
    coverTrackId = id;
    if (trackChanged) safe(function () { B.setCover(''); });
    if (!url) {
      if (!trackChanged) safe(function () { B.setCover(''); });
      return;
    }

    function fallback() {
      if (coverKey === key && /^https:/i.test(url)) {
        safe(function () { B.setCover('url:' + url); });
      }
    }
    var img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = function () {
      if (coverKey !== key) return;
      try {
        var w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h) { fallback(); return; }
        var scale = Math.min(1, 320 / Math.max(w, h));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        var context = canvas.getContext('2d');
        if (!context) { fallback(); return; }
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        B.setCover(canvas.toDataURL('image/jpeg', 0.85));
      } catch (_) { fallback(); }
    };
    img.onerror = function () { if (coverKey === key) fallback(); };
    img.src = url;
  }

  function sync() {
    pushCover();
    var m = meta(), p = anyPlaying(), k = m.t + '|' + m.a + '|' + p;
    if (k === sent) return; sent = k;
    safe(function () { B.nowPlaying(m.t, m.a, p); });
  }
  setInterval(pushCover, 1500);
  function bind(el) {
    if (!el || el.__hxNative) return; el.__hxNative = 1; els.push(el);
    ['play', 'pause', 'ended', 'emptied', 'loadedmetadata'].forEach(function (ev) {
      el.addEventListener(ev, function () { if (ev === 'play') last = el; sync(); });
    });
  }
  // catch every <audio> the page creates (main element, gapless 2nd deck, ...) the first time it plays
  var origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { bind(this); return origPlay.apply(this, arguments); };
  var tries = 0, iv = setInterval(function () {            // main element may exist before its first play()
    if (typeof hxAudio !== 'undefined' && hxAudio.audioEl) { bind(hxAudio.audioEl); clearInterval(iv); }
    else if (++tries > 60) clearInterval(iv);
  }, 1000);
})();
