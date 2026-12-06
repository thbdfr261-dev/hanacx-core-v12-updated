/* HANAC-X native UI glue (Android shell only; loads after native-bridge.js, does nothing in a normal browser or with an old APK).
 *
 * When Settings > "Native Oboe Backend" is on, a library file that the system chooser handed to the app is decoded in Kotlin and played
 * through Oboe (optional bit-perfect on a USB DAC) instead of the page's <audio> + Web Audio chain. The page's own transport keeps
 * working because hxAudio.audioEl is given a facade: src / play / pause / currentTime / duration / paused / ended are answered by the
 * native engine while a native track is active, and the 'play' / 'pause' / 'ended' events are raised on the element as usual
 * (so next-track, progress bar, seek, lyrics sync and the media notification need no changes). Anything the native engine cannot do
 * (radio, synth, files it cannot open, a decoder error) falls back to the normal web path automatically.
 *
 * Sound Lab settings are translated to the native DSP chain by mapDsp() (pure function, unit-tested in tools/test_native_ui.js).
 * De-esser, bass exciter, glue (incl. parallel mix + sidechain high-pass), the multiband compressor, Vocal Drive (saturation) and the Doubler run natively. Still web-only: stage/depth/height/room
 * reverb, IR convolver and the air exciter; the page hides those controls while a native track plays (html.hx-native-on).
 */
(function (root) {
  'use strict';
  var NS = {};

  // ===== pure part: Sound Lab state.dsp -> native cfg (see HanacNative.setDsp / DspSettings.fromJson) ==============================
  var EQ10 = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  var TYPE = { peaking: 1, lowshelf: 2, highshelf: 3, lowpass: 4, highpass: 5 };
  var PEQ_SLOTS = 32, SHELF_Q = Math.SQRT1_2;               // Web Audio shelves ignore Q (S = 1) == RBJ Q of 1/sqrt(2)
  function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function mapDsp(d) {
    d = d || {};
    var bypass = !!(d.bypass || d.autoBypassTriggered), eq = [], i;
    var bands = Array.isArray(d.peqBands) ? d.peqBands : null;     // True PEQ replaces the legacy 10-band graphic EQ (the page disconnects eq10 then)
    for (i = 0; i < PEQ_SLOTS; i++) {                               // fixed slots, so a band keeps its filter (and its smoothing) when others change
      if (bands) {
        var b = bands[i];
        if (b && b.enabled !== false && TYPE[b.type]) {
          var shelf = b.type === 'lowshelf' || b.type === 'highshelf';
          eq.push({ on: true, type: TYPE[b.type], freq: clamp(num(b.fc, 1000), 20, 20000), gain: clamp(num(b.gain, 0), -18, 18),
                    q: shelf ? SHELF_Q : clamp(num(b.q, 1.41), 0.1, 18) });
        } else eq.push({ on: false });
      } else if (i < 10) eq.push({ on: true, type: 1, freq: EQ10[i], gain: clamp(num((d.eq10 || [])[i], 0), -18, 18), q: 1.4 });
      else eq.push({ on: false });
    }
    var bass = num(d.bass, 0), treble = num(d.treble, 0), clarity = num(d.clarity, 0);
    eq.push({ on: true, type: 1, freq: 280, gain: -Math.abs(num(d.mudCut, 0)), q: 1.65 });                              // mud cut
    eq.push({ on: true, type: 2, freq: clamp(num(d.bassFreq, 85), 20, 500), gain: bass + num(d.bassEnhance, 0) / 100 * 3.5, q: SHELF_Q });  // bass shelf
    eq.push({ on: true, type: 1, freq: 1000, gain: num(d.mid, 0), q: 1.1 });                                              // mid
    eq.push({ on: true, type: 3, freq: 10000, gain: treble, q: SHELF_Q });                                               // treble shelf
    eq.push({ on: true, type: 1, freq: 2800, gain: clarity, q: 1.25 });                                                   // vocal clarity
    var loud = 0;                                                    // same loudness-match trim as the web chain
    if (d.loudnessMatch && !bypass) loud = -Math.min(6, Math.max(0, bass) * 0.35 + Math.max(0, treble) * 0.25 + Math.max(0, clarity) * 0.25);

    // Width: the web chain's gain compensation (wn = 1/sqrt(w) when widening) goes into mid/side so that outputGain is the pure
    // monitor gain, which the native chain applies even while the master DSP is bypassed (like the web monitorGain node).
    var w = clamp(num(d.width, 100), 0, 200) / 100;
    var wnDb = w > 1 ? -10 * Math.log10(w) : 0;
    var bassMonoHz = clamp(num(d.bassMonoHz, 0), 0, 250);

    // Multiband: same constants as the web's aura-mb worklet (attack 25/10/3 ms, release 220/140/80 ms, base thresholds -15/-17/-21 dB - 0.1*amount + shift,
    // ratio 1 + 0.03*amount, 6 dB knee, per-band dB trims as makeup). The detector differs slightly (native smooths the gain reduction), so it is close, not identical.
    var mbAmt = clamp(num(d.mbAmount, 0), 0, 100), mbShift = num(d.mbThresh, 0);
    var trims = [clamp(num(d.mbLow, 0), -12, 12), clamp(num(d.mbMid, 0), -12, 12), clamp(num(d.mbHigh, 0), -12, 12)];
    var mbBase = [-15, -17, -21], mbAtt = [25, 10, 3], mbRel = [220, 140, 80];
    var mbBands = mbBase.map(function (b, i) {
      return { threshold: clamp(b - mbAmt * 0.1 + mbShift, -60, 0), ratio: 1 + mbAmt * 0.03, attack: mbAtt[i], release: mbRel[i], knee: 6, makeup: trims[i] };
    });
    // Glue: its own native stage (port of the web master-bus glue: threshold/ratio from the amount, sidechain high-pass, parallel mix, makeup).
    var glueAmt = clamp(num(d.glueAmount, 0), 0, 100);

    return {
      on: !bypass, inputGain: loud, outputGain: num(d.monitorGain, 0),
      eqOn: true, preamp: 0, autoPreamp: true, eq: eq,
      mbcOn: mbAmt > 0.01 || trims[0] !== 0 || trims[1] !== 0 || trims[2] !== 0,
      xover1: clamp(num(d.mbX1, 160), 60, 800), xover2: clamp(num(d.mbX2, 3200), 800, 10000), bands: mbBands,
      stereoOn: Math.abs(w - 1) > 1e-4 || bassMonoHz >= 20, width: w, midDb: wnDb, sideDb: wnDb, bassMono: bassMonoHz,
      crossfeedOn: !!d.crossfeedOn,                                  // the page's cross level is "dB down" (3..12) -> native level is negative dB
      crossfeedDb: -clamp(num(d.crossfeedLevelDb, 4.5), 1, 20), crossfeedHz: clamp(num(d.crossfeedFc, 700), 200, 2000), crossfeedUs: clamp(num(d.crossfeedDelayUs, 250), 0, 600),
      limiterOn: d.limiterOn !== false, limiterCeiling: num(d.limiterCeiling, -0.3),
      deEsserOn: d.deEsserOn !== false && num(d.deEsserDepth, 0) > 0.05,
      deEsserThresh: clamp(num(d.deEsserThresh, -18), -42, 0), deEsserDepth: clamp(num(d.deEsserDepth, 1.5), 0, 12), deEsserHz: 6500,
      exciterOn: num(d.exciterAmount, 0) > 0.5, exciterAmount: clamp(num(d.exciterAmount, 0), 0, 100) / 100,
      exciterHz: clamp(num(d.exFreq, 110), 50, 250), exciterWarmth: clamp(num(d.exWarmth, 0), 0, 100) / 100,
      glueOn: glueAmt > 0.01, glueAmount: glueAmt, glueAttack: clamp(num(d.glueAttack, 12), 1, 100), glueRelease: clamp(num(d.glueRelease, 220), 30, 1000),
      glueMix: clamp(num(d.glueMix, 100), 0, 100) / 100, glueSc: clamp(num(d.glueSc, 20), 20, 300), glueMakeup: clamp(num(d.glueMakeup, 0), 0, 12),
      // Vocal tools (layout v5). The page keeps percentages; "on" follows the amount, like the exciter. bypass already turns the whole chain off.
      vocalSatOn: num(d.vocalDrive, 0) > 0.5, vocalDrive: clamp(num(d.vocalDrive, 0), 0, 100) / 100, vocalWarmth: clamp(num(d.vocalWarmth, 0), 0, 100) / 100,
      vocalMix: clamp(num(d.vocalMix, 100), 0, 100) / 100, vocalLow: clamp(num(d.vocalLow, 180), 100, 500), vocalHigh: clamp(num(d.vocalHigh, 6000), 2000, 10000),
      doublerOn: num(d.dblAmount, 0) > 0.5, doublerAmount: clamp(num(d.dblAmount, 0), 0, 100) / 100, doublerTime: clamp(num(d.dblTime, 22), 8, 50),
      doublerDepth: clamp(num(d.dblDepth, 50), 0, 100) / 100, doublerSpread: clamp(num(d.dblSpread, 80), 0, 100) / 100
    };
  }
  NS.mapDsp = mapDsp;

  // Lines for the status card. st = HanacNative.status(), s = {bp, dither}. Plain facts only.
  function statusLines(st, s) {
    if (!st || st.mode !== 'NATIVE') return [wanted()
      ? 'Native พร้อมใช้กับไฟล์ในคลังที่ Android อนุญาต · วิทยุ/สตรีมยังใช้ Web Audio'
      : 'Native ปิดอยู่ · ใช้ Web Audio'];
    var L = [], devRate = st.rate | 0, src = st.srcRate | 0;
    var fmt = st.intBits ? ('PCM ' + st.intBits + '-bit int') : 'PCM float32';
    var badge = st.bitPerfect ? 'BIT-PERFECT' : (s && s.bp ? 'NATIVE (ขอ bit-perfect แต่ไม่ได้ผล)' : 'NATIVE');
    L.push(badge + ' · ' + fmt + ' · ' + devRate + ' Hz' + (st.exclusive ? ' · exclusive' : ''));
    if (src && devRate && src !== devRate) L.push('ไฟล์ ' + src + ' Hz → อุปกรณ์ ' + devRate + ' Hz: แปลงในแอป (Kaiser-sinc) ไม่ใช่โดยระบบ');
    else if (src) L.push('ไฟล์ ' + src + ' Hz = อุปกรณ์ → ไม่มีการแปลงอัตราสุ่ม');
    if (st.srcBits) L.push('ไฟล์ ' + st.srcBits + '-bit' + (st.lossless ? ' lossless' : ' lossy (ถอดรหัสแล้ว)') + (st.srcChannels > 2 ? ' · ' + st.srcChannels + ' ch → downmix สเตอริโอ' : ''));
    if (st.depthTruncated) L.push('⚠ codec ส่งมาน้อยกว่า ' + st.srcBits + '-bit → ไม่นับเป็น bit-perfect');
    if (st.bitPerfect) L.push('DSP / limiter / dither / volume ซอฟต์แวร์ปิดอยู่ · แถบ Volume ปรับเสียงของระบบ/DAC แทน (ไม่แตะ sample)');
    else if (st.intBits) L.push('DSP + limiter เปิด · dither ' + ['TPDF', 'Light', 'Deep'][(s && s.dither) | 0]);
    else L.push('DSP + limiter เปิด · PCM float32 (ไม่ใช้ Dither; จะใช้เมื่อเอาต์พุตเป็น integer 16/24-bit)');
    if (st.underruns > 0) L.push('underrun ' + st.underruns + ' ครั้ง');
    if (st.deviceLost) L.push('⚠ อุปกรณ์เสียงหลุด — กดเล่นเพื่อต่อจากตำแหน่งเดิม');
    return L;
  }
  NS.statusLines = statusLines;

  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
  if (!root || !root.HanacNative || !root.HanacNative.available || !(root.HanacNative.version >= 2)) { if (root) root.__hxNativeUiPure = NS; return; }

  // ===== browser part ==================================================================================================================
  var H = root.HanacNative, doc = root.document, proto = root.HTMLMediaElement.prototype;
  function safe(fn, d) { try { return fn(); } catch (e) { return d; } }
  function canPlayTrack(t) {
    if (!t) return false;
    if (t._nativeFileId && typeof H.canPlayById === 'function') return !!H.canPlayById(t._nativeFileId);
    return !!(t.fileName && H.canPlay(t.fileName, t.fileSize));
  }
  function playTrackByIdentity(t, opts) {
    if (!t) return false;
    if (t._nativeFileId && typeof H.playById === 'function') return !!H.playById(t._nativeFileId, opts);
    return !!(t.fileName && H.playByName(t.fileName, t.fileSize, opts));
  }
  function preloadTrackByIdentity(t) {
    if (!t) return false;
    if (t._nativeFileId && typeof H.preloadNextById === 'function')
      return !!H.preloadNextById(t._nativeFileId, { title: t.title, artist: t.artist });
    return !!(t.fileName && H.preloadNext(t.fileName, t.fileSize, { title: t.title, artist: t.artist }));
  }
  function now() { return root.performance && root.performance.now ? root.performance.now() : Date.now(); }
  // `state` and `hxAudio` are top-level const bindings of the page script: visible by name, but NOT properties of window.
  function getState() { try { return state; } catch (e) { return null; } }
  function getHx() { try { return hxAudio; } catch (e) { return null; } }
  function toast(m) { safe(function () { root.showToast(m); }); }
  function pd(n) { return Object.getOwnPropertyDescriptor(proto, n); }
  var P = { playbackRate: pd('playbackRate'), src: pd('src'), currentTime: pd('currentTime'), duration: pd('duration'), paused: pd('paused'), ended: pd('ended'), readyState: pd('readyState') };

  var LS = 'hx.native', cfg = { bp: false, dither: 1, vol: 1 };
  safe(function () { var o = JSON.parse(root.localStorage.getItem(LS) || '{}');
    if (typeof o.bp === 'boolean') cfg.bp = o.bp; if (o.dither >= 0 && o.dither <= 2) cfg.dither = o.dither | 0; if (o.vol >= 0 && o.vol <= 1) cfg.vol = +o.vol; });
  function save() { safe(function () { root.localStorage.setItem(LS, JSON.stringify(cfg)); }); }
  function wanted() { return !!(safe(function () { return getState().dsp.nativeOboeBackendRequested; }, false)); }   // one switch, persisted by the page itself

  var S = { active: false, paused: true, ended: false, endedFired: false, lost: false, track: null, url: '', posMs: 0, durMs: 0, t0: 0, seekAt: 0,
            swallow: 0, st: null, lastErr: '', speed: 1, speedReq: 1, gapCount: 0, preloadedUrl: '', adoptUrl: '', xfSent: -1,
            rgPending: '', rgGeneration: 0 };
  var el = null, timer = 0, visTimer = 0, pushT = 0, lastCfg = '';

  // Invalidate in-flight ReplayGain work before it can enqueue an obsolete next track.
  function invalidateGaplessQueue(clearNative) {
    var pending = !!S.rgPending, queued = !!S.preloadedUrl;
    if (pending || queued) S.rgGeneration++;
    S.rgPending = '';
    if (queued) {
      S.preloadedUrl = '';
      if (clearNative) safe(function () { H.clearNext(); });
    }
  }

  function currentNextTrack() {
    return safe(function () {
      var st = getState(), idx = typeof root.peekNextIndex === 'function' ? root.peekNextIndex() : -1;
      return st && idx >= 0 && idx !== st.activeTrackIndex ? st.songs[idx] : null;
    }, null);
  }

  function emit(n) { root.setTimeout(function () { if (!el) return; var e = new root.Event(n); e.__hxn = 1; el.dispatchEvent(e); }, 0); }   // FIFO, like the media task queue
  function curMs() {
    if (S.ended) return S.durMs || S.posMs;
    if (S.paused) return S.posMs;
    var v = S.posMs + (now() - S.t0) * S.speed; return S.durMs > 0 ? Math.min(v, S.durMs) : v;
  }
  function trackFor(url) { return safe(function () { var a = getState().songs; for (var i = 0; i < a.length; i++) if (a[i].fileUrl === url) return a[i]; return null; }, null); }

  // ---- visualisers: native FFT + waveform -> the page's hxAudio buffers (the page skips its analyser reads while native is active) ----
  function syncVis() {
    if (!S.active || S.paused || doc.hidden) return;
    var h = getHx(); if (!h || !h.postFft || !h.timeL) return;
    var a = safe(function () { return H.spectrum(); }, null); if (!a || a.length < 192) return;
    var n = h.postFft.length, i, k;
    for (i = 0; i < n; i++) { k = Math.min(63, (i / n * 64) | 0); h.postFft[i] = Math.round(clamp(num(a[k], 0), 0, 1) * 255); }
    if (h.preFft && h.preFft.length === n) h.preFft.set(h.postFft);
    n = h.timeL.length;
    for (i = 0; i < n; i++) {
      k = Math.min(63, (i / n * 64) | 0);
      h.timeL[i] = clamp(Math.round(128 + num(a[64 + k], 0) * 127), 0, 255);
      if (h.timeR) h.timeR[i] = clamp(Math.round(128 + num(a[128 + k], 0) * 127), 0, 255);
    }
  }

  // ---- gapless: queue the page's next file into the native decoder shortly before the end; Kotlin continues without closing the stream ----
  function gapMode() { return safe(function () { return root.hxPA && root.hxPA.gapMode ? root.hxPA.gapMode() : 'off'; }, 'off'); }
  function xfSec() { return safe(function () { return root.hxPA && root.hxPA.xfSec ? root.hxPA.xfSec() : 4; }, 4); }
  function checkGapless() {
    if (!S.active || S.paused || S.ended || !(H.version >= 3)) return;

    // A bit-perfect stream is negotiated for this source's exact rate/depth.
    if (cfg.bp || (S.st && S.st.bitPerfect)) {
      invalidateGaplessQueue(true);
      return;
    }

    var mode = gapMode();
    var xfMs = mode === 'xfade' && H.version >= 4 && typeof H.setCrossfade === 'function' ? Math.round(xfSec() * 1000) : 0;
    if (xfMs !== S.xfSent) { S.xfSent = xfMs; safe(function () { H.setCrossfade(xfMs); }); }
    if (mode !== 'gapless' && !xfMs) {
      invalidateGaplessQueue(true);
      return;
    }

    // Resolve and validate the current next item even when the playhead is far from
    // the end. A backward seek or queue reorder must not leave an obsolete decoder preload armed.
    var nt = currentNextTrack();
    if (!nt || !nt.isFile || !nt.fileUrl || !(nt._nativeFileId || nt.fileName) || !canPlayTrack(nt)) {
      invalidateGaplessQueue(true);
      return;
    }

    // Playlist/Next/Previous may change while the previous queue item is loaded or its tags are read.
    if (S.preloadedUrl && S.preloadedUrl !== nt.fileUrl) invalidateGaplessQueue(true);
    if (S.rgPending && S.rgPending !== nt.fileUrl) invalidateGaplessQueue(false);

    var rem = S.durMs > 0 ? S.durMs - curMs() : 1e9;
    var lead = xfMs ? xfMs + 6000 : 10000;
    if (rem > lead || rem < 300) return;
    if (S.preloadedUrl === nt.fileUrl || S.rgPending === nt.fileUrl) return;

    var requestGeneration = ++S.rgGeneration;
    var currentUrl = S.url;
    var nextUrl = nt.fileUrl;
    S.rgPending = nextUrl;
    var queue = function (db) {
      // An older Promise must not clear a newer pending marker or enqueue its captured track.
      if (requestGeneration !== S.rgGeneration || S.rgPending !== nextUrl) return;
      S.rgPending = '';

      var latest = currentNextTrack();
      var latestRemaining = S.durMs > 0 ? S.durMs - curMs() : 1e9;
      if (!S.active || S.paused || S.ended || S.url !== currentUrl ||
          gapMode() !== mode || !latest || latest.fileUrl !== nextUrl ||
          latestRemaining > lead || latestRemaining < 300) return;

      // Bit-perfect may have been enabled since the lookup started.
      if (cfg.bp || (S.st && S.st.bitPerfect)) {
        invalidateGaplessQueue(true);
        return;
      }
      safe(function () { if (H.setNextReplayGain) H.setNextReplayGain(db); });
      if (preloadTrackByIdentity(nt)) S.preloadedUrl = nextUrl;
    };

    if (xfMs && root.hxPA && root.hxPA.rgDb) {
      try {
        var pending = root.hxPA.rgDb(nt);
        if (pending && typeof pending.then === 'function') pending.then(queue, function () { queue(NaN); });
        else queue(Number.isFinite(pending) ? pending : NaN);
      } catch (_) {
        queue(NaN);
      }
    } else {
      queue(NaN);
    }
  }

  // ---- DSP push (Sound Lab -> native), debounced and de-duplicated ------------------------------------------------------------------
  function pushDsp(force) {
    if (!S.active) return;
    var c = JSON.stringify(mapDsp(safe(function () { return getState().dsp; }, {})));
    if (!force && c === lastCfg) return; lastCfg = c;
    safe(function () { H.setDsp(JSON.parse(c)); });
  }
  function schedulePush() { if (!S.active) return; root.clearTimeout(pushT); pushT = root.setTimeout(function () { pushDsp(false); }, 120); }

  // ---- start / stop -------------------------------------------------------------------------------------------------------------
  function quiesceReal() {                                           // silence the real <audio> without raising page-visible errors
    if (!P.paused.get.call(el)) { S.swallow++; proto.pause.call(el); }
    if (el.hasAttribute('src')) { el.removeAttribute('src'); safe(function () { el.load(); }); }
  }
  function startNative(t, url, startMs) {
    if (!playTrackByIdentity(t, { startMs: startMs || 0, title: t.title, artist: t.artist, bitPerfect: cfg.bp })) return false;
    invalidateGaplessQueue(false);  // a new native source invalidates every previous async RG lookup
    S.active = true; syncWebOnly(); S.track = t; S.url = url; S.paused = false; S.ended = false; S.endedFired = false; S.lost = false; S.lastErr = '';
    S.durMs = 0; S.posMs = startMs || 0; S.t0 = now(); S.seekAt = 0; S.preloadedUrl = ''; S.adoptUrl = ''; S.gapCount = 0; S.xfSent = -1; lastCfg = '';
    quiesceReal();
    safe(function () { H.setDither(cfg.dither); }); safe(function () { H.setVolume(cfg.vol); }); applySpeed(S.speedReq); pushDsp(true);
    if (!timer) timer = root.setInterval(poll, 250);
    if (!visTimer) visTimer = root.setInterval(syncVis, 50);
    emit('play'); emit('playing');
    return true;
  }
  // Native DSP has no stage/depth/height/room reverb or IR convolver: while a native track plays, the page hides those controls (CSS in index.html).
  function syncWebOnly() { safe(function () { root.document.documentElement.classList.toggle('hx-native-on', !!S.active); }); }
  function stopNative() { invalidateGaplessQueue(false); S.active = false; syncWebOnly(); S.preloadedUrl = ''; S.adoptUrl = ''; root.clearTimeout(pushT); safe(function () { H.stop(); }); }
  function handback(wasPlaying, why) {                              // continue the same track on the web path
    var t = S.track, url = S.url, pos = curMs();
    stopNative();
    if (why) toast(why);
    if (t && url) {
      P.src.set.call(el, url);
      safe(function () { P.currentTime.set.call(el, pos / 1000); });
      if (wasPlaying) { var p = proto.play.call(el); if (p && p.catch) p.catch(function () {}); }
    }
    renderStatus();
  }
  function applySpeed(r) {                                          // S.speed = the speed actually applied (1 when native refuses, e.g. bit-perfect)
    S.speedReq = r; S.posMs = curMs(); S.t0 = now();
    S.speed = (S.active && r !== 1) ? (safe(function () { return H.setSpeed(r); }, false) ? r : 1) : 1;
    if (S.active && r === 1) safe(function () { H.setSpeed(1); });
  }
  function fireEnded() {
    if (!S.active || S.endedFired) return;
    S.endedFired = true; S.ended = true; S.posMs = S.durMs || S.posMs; emit('ended');
  }

  // ---- volume: software gain normally; in bit-perfect the slider drives the SYSTEM volume (samples untouched) -------------------
  var sysVolAt = 0;
  function volSlider() { return doc.getElementById('hx-native-vol'); }
  function volLabel() { return doc.getElementById('hx-native-vol-lbl'); }
  function paintVol(v, bp) {
    var s = volSlider(), l = volLabel();
    if (s && doc.activeElement !== s && v >= 0) s.value = String(v);
    if (l) l.textContent = (bp ? 'Volume (ระบบ / DAC)' : 'Volume (ซอฟต์แวร์)') +
      (v >= 0 ? ' · ' + Math.round(v * 100) + '%' : ' · ระดับจากระบบ');
  }
  function syncVolTarget(st) {
    var bp = !!st.bitPerfect, t = now();
    if (bp !== !!S.bpVol) { S.bpVol = bp; sysVolAt = 0; if (!bp) safe(function () { H.setVolume(cfg.vol); }); paintVol(bp ? -1 : cfg.vol, bp); }
    if (bp && t - sysVolAt > 1000) { sysVolAt = t; paintVol(safe(function () { return H.getSystemVolume(); }, -1), true); }   // follows the hardware volume keys too
  }

  // ---- status poll (4 Hz): position, duration, outside pause/play (notification), device loss, errors, end -------------------------
  function poll() {
    if (!S.active) return;
    var st = safe(function () { return H.status(); }, null);
    if (!st || st.mode !== 'NATIVE') return;
    S.st = st;
    syncVolTarget(st);
    if ((st.gaplessCount | 0) > S.gapCount) {                        // the queued file became audible with no gap: let the page advance, then adopt (see src setter)
      S.gapCount = st.gaplessCount | 0;
      if (S.preloadedUrl) { S.adoptUrl = S.preloadedUrl; S.preloadedUrl = ''; S.posMs = st.positionMs; S.t0 = now(); S.endedFired = true; S.ended = true; emit('ended'); }
    }
    if (now() - S.seekAt > 500 && !S.ended) { S.posMs = st.positionMs; S.t0 = now(); }
    if (st.durationMs > 0 && st.durationMs !== S.durMs) { S.durMs = st.durationMs; emit('durationchange'); emit('loadedmetadata'); }
    if (st.deviceLost) {
      if (!S.lost) { S.lost = true; S.posMs = curMs(); S.paused = true; emit('pause'); toast('อุปกรณ์เสียงหลุด — กดเล่นเพื่อต่อ'); }
    } else {
      S.lost = false;
      if (st.error && st.error !== S.lastErr && !st.playing && !S.paused) {             // decoder / output failure: fall back to the web path
        S.lastErr = st.error; handback(true, 'native เล่นไม่ได้ (' + st.error + ') — ใช้ตัวเล่นเว็บแทน'); return;
      }
      if (st.playing && S.paused && !S.ended) { S.paused = false; S.t0 = now(); emit('play'); }
      else if (!st.playing && !S.paused && !st.ended) { S.posMs = curMs(); S.paused = true; emit('pause'); }   // paused from the notification / headset
    }
    checkGapless();
    if (st.ended && now() - S.seekAt > 600) fireEnded();
    renderStatus();
  }
  H.onEnded = fireEnded;                                             // Kotlin pushes this too (background-safe); fireEnded is idempotent per track

  // ---- the <audio> facade ---------------------------------------------------------------------------------------------------------
  function attach(e) {
    if (!e || e.__hxNativeUi) return false; e.__hxNativeUi = 1; el = e;
    e.addEventListener('pause', function (ev) { if (ev.__hxn) return; if (S.swallow > 0) { S.swallow--; ev.stopImmediatePropagation(); } }, true);
    function def(name, get, set) { Object.defineProperty(e, name, { configurable: true, get: get, set: set }); }
    def('src', function () { return S.active ? S.url : P.src.get.call(e); }, function (v) {
      if (S.active && S.adoptUrl && S.adoptUrl === String(v)) {         // the page moved to the track native is already playing: no restart
        var ta = trackFor(String(v)); var st0 = S.st || {};
        S.adoptUrl = ''; S.track = ta || S.track; S.url = String(v); S.ended = false; S.endedFired = false; S.paused = false;
        S.durMs = st0.durationMs || 0; S.posMs = st0.positionMs || 0; S.t0 = now(); S.seekAt = 0;
        emit('durationchange'); emit('loadedmetadata'); emit('play'); emit('playing'); return;
      }
      // WebView/MediaElement may assign the same src again during metadata, tab, or UI refreshes.
      // Do not translate that idempotent assignment into a Native decoder stop/reopen cycle.
      if (S.active && S.url === String(v) && !S.ended) {
        var sameTrack = trackFor(String(v));
        if (sameTrack) S.track = sameTrack;
        return;
      }
      var t = wanted() && v ? trackFor(String(v)) : null;
      if (t && t.isFile && (t._nativeFileId || t.fileName) && canPlayTrack(t) && startNative(t, String(v), 0)) return;
      if (S.active) { stopNative(); S.ended = false; }
      P.src.set.call(e, v);
      renderStatus();
    });
    def('currentTime', function () { return S.active ? curMs() / 1000 : P.currentTime.get.call(e); }, function (v) {
      if (!S.active) { P.currentTime.set.call(e, v); return; }
      var ms = Math.max(0, +v * 1000 || 0); if (S.durMs > 0) ms = Math.min(ms, S.durMs);
      S.posMs = ms; S.t0 = now(); S.seekAt = now(); S.ended = false; S.endedFired = false; safe(function () { H.seek(Math.round(ms)); });
    });
    def('duration', function () { return S.active ? (S.durMs > 0 ? S.durMs / 1000 : NaN) : P.duration.get.call(e); });
    def('paused', function () { return S.active ? S.paused : P.paused.get.call(e); });
    def('ended', function () { return S.active ? S.ended : P.ended.get.call(e); });
    def('playbackRate', function () { return S.active ? S.speedReq : P.playbackRate.get.call(e); }, function (v) {
      var r = Math.min(2, Math.max(0.5, +v || 1));
      if (S.active) applySpeed(r); else S.speedReq = r;
      P.playbackRate.set.call(e, +v || 1);
    });
    def('readyState', function () { return S.active ? 4 : P.readyState.get.call(e); });
    e.play = function () {
      if (!S.active) return proto.play.apply(e, arguments);
      if (S.paused || S.ended) {
        S.posMs = curMs(); S.t0 = now(); S.paused = false;
        if (S.ended) { S.ended = false; S.endedFired = false; S.posMs = 0; S.seekAt = now(); H.seek(0); }
        H.resume(); emit('play'); emit('playing');
      }
      return Promise.resolve();
    };
    e.pause = function () {
      if (!S.active) return proto.pause.apply(e, arguments);
      if (!S.paused) { S.posMs = curMs(); S.t0 = now(); S.paused = true; H.pause(); emit('pause'); }
    };
    return true;
  }
  function init() {
    var h = getHx();
    if (!h) return false;
    if (h.audioEl) attach(h.audioEl);
    if (!h.__hxNativeUi) {
      h.__hxNativeUi = 1;
      Object.defineProperty(h, 'nativeActive', { configurable: true, get: function () { return S.active; } });   // the page's gapless/crossfade checks this
      var o = h.syncDsp; h.syncDsp = function () { var r = o.apply(this, arguments); schedulePush(); return r; };
      var oi = h.init; h.init = function () { var r = oi.apply(this, arguments); attach(h.audioEl); return r; };
    }
    return !!el;
  }
  var tries = 0, iv = root.setInterval(function () { if (init() || ++tries > 120) root.clearInterval(iv); }, 500); init();

  // ---- settings ---------------------------------------------------------------------------------------------------------------------
  function switchToNative() {                                        // the user turned native on while a web file track is loaded
    var t = safe(function () { var st = getState(); return st.songs[st.activeTrackIndex]; }, null);
    if (!el || S.active || !t || !t.isFile || !t.fileUrl || P.src.get.call(el).indexOf(t.fileUrl) < 0 && el.getAttribute('src') !== t.fileUrl) return;
    if (!(t._nativeFileId || t.fileName) || !canPlayTrack(t)) return;
    var pos = P.currentTime.get.call(el) * 1000, was = !P.paused.get.call(el);
    if (startNative(t, t.fileUrl, pos) && !was) { S.paused = true; S.posMs = pos; H.pause(); }
  }
  var oUpd = root.updateDspParam;
  if (typeof oUpd === 'function') root.updateDspParam = function (k) {
    var r = oUpd.apply(this, arguments);
    if (k === 'nativeOboeBackendRequested') { if (wanted()) switchToNative(); else if (S.active) handback(!S.paused); }
    return r;
  };
  function set(k, v) {
    if (k === 'bp') { var nextBp = !!v; if (cfg.bp === nextBp) { renderStatus(); return; } cfg.bp = nextBp; save(); if (S.active) { var t = S.track, u = S.url, p = curMs(), was = !S.paused; stopNative(); if (startNative(t, u, p) && !was) { S.paused = true; S.posMs = p; H.pause(); } } }
    else if (k === 'dither') { cfg.dither = clampInt(v, 0, 2); save(); safe(function () { H.setDither(cfg.dither); }); }
    else if (k === 'vol') {
      var vv = Math.min(1, Math.max(0, +v || 0));
      if (S.active && S.bpVol) safe(function () { H.setSystemVolume(vv); sysVolAt = now() + 1500; });   // bit-perfect: system volume, software gain stays as configured
      else { cfg.vol = vv; save(); if (S.active) safe(function () { H.setVolume(cfg.vol); }); }
      paintVol(vv, !!S.bpVol);
    }
    renderStatus();
  }
  function clampInt(v, a, b) { v = v | 0; return v < a ? a : (v > b ? b : v); }

  // ---- panel (rendered by the Settings template through hxNativeUI.panelHtml()) --------------------------------------------------------
  var UNMAPPED = 'ไม่ถูกส่งไป native: stage / depth / height / room (Concert Hall IR), air · Bit-perfect ปิด DSP / Speed / ReplayGain อัตโนมัติ · Gapless / Crossfade ใช้ได้ทั้ง Web และ native ถ้าไฟล์ถัดไปมีจำนวนช่องเท่ากัน (sample rate ต่างกันได้: แปลงอัตโนมัติ ยกเว้นโหมด Bit-perfect · ช่องไม่เท่ากัน → ตัดต่อเพลงตามปกติ)';
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function statusHtml() {
    var st = S.active ? (S.st || { mode: 'NATIVE', intBits: 0, rate: 0, srcRate: 0 }) : null;
    return esc(statusLines(st, cfg).join('\n')).replace(/\n/g, '<br>');
  }
  function renderStatus() {
    var n = doc.getElementById('hx-native-status');
    if (n) n.innerHTML = statusHtml();
    var d = doc.getElementById('hx-native-dither');
    if (d) {
      var st = S.active && S.st && S.st.mode === 'NATIVE' ? S.st : null;
      d.disabled = !!(st && (!st.intBits || st.bitPerfect));
      d.title = d.disabled ? 'เอาต์พุตปัจจุบันไม่ใช้ Dither' : 'ใช้เมื่อ Native ส่งออกเป็น integer 16/24-bit';
    }
  }
  function panelHtml() {
    return '<div id="hx-native-panel" class="aura-card p-5 flex flex-col gap-3">' +
      '<span class="tnum micro-label font-semibold">NATIVE PLAYBACK (Oboe) · bridge v' + H.version + '</span>' +
      '<label class="hx-integration-control-label text-xs"><input type="checkbox" ' + (wanted() ? 'checked' : '') + ' onchange="updateDspParam(\'nativeOboeBackendRequested\', this.checked)" aria-label="Native Oboe">' +
      'เล่นไฟล์ในคลังด้วย Native (ถอดรหัสใน Kotlin → Oboe) แทน Web Audio</label>' +
      '<label class="hx-integration-control-label text-xs"><input type="checkbox" ' + (cfg.bp ? 'checked' : '') + ' onchange="hxNativeUI.set(\'bp\', this.checked)" aria-label="Bit-perfect">' +
      'Bit-perfect (Android 14+, USB DAC, ≤2 ch) — ปิด DSP / limiter / dither / volume ซอฟต์แวร์ (แถบ Volume ปรับเสียงระบบ/DAC)</label>' +
      '<label class="hx-integration-control-label text-xs">Dither (เมื่อเอาต์พุตเป็น 16/24-bit; PCM float32 ไม่ใช้ค่านี้) <select id="hx-native-dither" class="aura-ctrl" onchange="hxNativeUI.set(\'dither\', this.value)" aria-label="Dither">' +
      ['TPDF', 'Light shaped', 'Deep shaped'].map(function (n, i) { return '<option value="' + i + '"' + (cfg.dither === i ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select></label>' +
      '<div class=\"text-xs\"><span id=\"hx-native-vol-lbl\">Volume (ซอฟต์แวร์) · ' + Math.round(cfg.vol * 100) + '%</span></div>' +
      '<label class="hx-integration-control-label text-xs"><input id="hx-native-vol" type="range" min="0" max="1" step="0.01" value="' + cfg.vol + '" oninput="hxNativeUI.set(\'vol\', this.value)" aria-label="Native volume"></label>' +
      '<div id="hx-native-status" class="text-xs" style="color:var(--text-secondary)">' + statusHtml() + '</div>' +
      '<p class="micro-label" style="color:var(--text-secondary)">' + esc(UNMAPPED) + '</p></div>';
  }

  root.hxNativeUI = { set: set, panelHtml: panelHtml, active: function () { return S.active; }, cfg: cfg, mapDsp: mapDsp, _S: S };
})(typeof window !== 'undefined' ? window : null);
