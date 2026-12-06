/* HANAC-X Full System Intelligence Audit — read-only runtime inspection. */
(function () {
  'use strict';
  var MAX_EVENTS = 80, runtimeEvents = [];
  function observe(type, detail) {
    runtimeEvents.push({ at: new Date().toISOString(), type: String(type).slice(0, 40), detail: String(detail || '').slice(0, 320) });
    if (runtimeEvents.length > MAX_EVENTS) runtimeEvents.shift();
  }
  try {
    window.addEventListener('error', function (e) { observe('error', (e && e.message || 'script error') + (e && e.filename ? ' @ ' + e.filename : '')); });
    window.addEventListener('unhandledrejection', function (e) { var r = e && e.reason; observe('unhandledrejection', r && r.message ? r.message : String(r || 'unknown')); });
  } catch (_) {}

  // User-experience metrics are passive and are collected only for this WebView session.
  var uiMetrics = {
    startedAt: safe(function () { return performance.now(); }, 0),
    longTaskSupported: false, longTaskCount: 0, longTaskMaxMs: 0, longTaskTotalMs: 0,
    layoutShiftSupported: false, layoutShiftCount: 0, cumulativeLayoutShift: 0, lastLayoutShiftMs: null
  };
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      var longTaskObserver = new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (entry) {
          var duration = Number(entry.duration || 0);
          uiMetrics.longTaskCount++;
          uiMetrics.longTaskTotalMs += duration;
          if (duration > uiMetrics.longTaskMaxMs) uiMetrics.longTaskMaxMs = duration;
        });
      });
      longTaskObserver.observe({ entryTypes: ['longtask'] });
      uiMetrics.longTaskSupported = true;
      var layoutObserver = new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (entry) {
          if (entry.hadRecentInput) return;
          var value = Number(entry.value || 0);
          uiMetrics.layoutShiftCount++;
          uiMetrics.cumulativeLayoutShift += value;
          uiMetrics.lastLayoutShiftMs = Number(entry.startTime || 0);
        });
      });
      layoutObserver.observe({ type: 'layout-shift', buffered: true });
      uiMetrics.layoutShiftSupported = true;
    }
  } catch (_) {}

  function safe(fn, fallback) { try { return fn(); } catch (_) { return fallback; } }
  function stateRef() { return safe(function () { return typeof state !== 'undefined' ? state : null; }, null); }
  function audioRef() { return safe(function () { return typeof hxAudio !== 'undefined' ? hxAudio : null; }, null); }
  function hasFn(name) { return safe(function () { return typeof window[name] === 'function'; }, false); }
  function el(id) { return safe(function () { return document.getElementById(id); }, null); }
  function all(selector) { return safe(function () { return Array.prototype.slice.call(document.querySelectorAll(selector)); }, []); }
  function parse(value) {
    if (value && typeof value === 'object') return value;
    if (typeof value === 'string') { try { return JSON.parse(value); } catch (_) {} }
    return null;
  }

  // Passive deep monitor. Reads state only; never changes transport, DSP, focus or permissions.
  var monitorEvents = [], monitorPrevious = null, monitorTicks = 0, monitorTimerAvailable = false;
  var monitorStallTicks = 0, monitorStallReported = false, monitorLatches = Object.create(null);
  var mediaProgress = { src: '', currentTime: null, lastAdvanceAt: 0, lastBufferAt: 0 };
  var radioStallSeen = 0;
  function monitorRecord(category, severity, code, detail, evidence) {
    monitorEvents.push({ time: new Date().toISOString(), category: category, severity: severity,
      code: code, event: code, detail: String(detail || '').slice(0, 420), evidence: evidence || {} });
    if (monitorEvents.length > 120) monitorEvents.shift();
  }
  function monitorOnce(key, active, category, severity, code, detail, evidence) {
    if (active && !monitorLatches[key]) {
      monitorLatches[key] = true;
      monitorRecord(category, severity, code, detail, evidence);
    } else if (!active) monitorLatches[key] = false;
  }
  function passiveMonitorTick() {
    if (safe(function () { return !!document.hidden; }, false)) return;
    monitorTicks++;
    var app = stateRef(), audio = audioRef();
    var native = safe(function () { return window.HanacNative || null; }, null);
    var status = native && typeof native.status === 'function'
      ? safe(function () { return parse(native.status()); }, null) : null;
    var media = audio && audio.audioEl ? audio.audioEl : null;
    var ctx = audio && audio.ctx ? audio.ctx : null;
    var now = Date.now();
    var radio = safe(function () { return window.AURA_RADIO && window.AURA_RADIO.S ? window.AURA_RADIO.S : null; }, null);

    if (status && status.mode === 'NATIVE') {
      var oboe = status.oboeDiagnostics || {};
      var current = {
        mode: status.mode, playing: !!status.playing, callbacks: Number(oboe.callbacks || 0),
        underruns: Number(status.underruns || 0), overruns: Number(oboe.callbackOverruns || 0),
        oversized: Number(oboe.oversizedCallbacks || 0), exceptions: Number(oboe.callbackExceptions || 0),
        invalid: Number(oboe.invalidCallbacks || 0), safetySilence: Number(oboe.safetySilenceFrames || 0),
        errorAfterClose: Number(oboe.errorAfterClose || 0),
        xrunCount: Number(oboe.xrunCount == null ? -1 : oboe.xrunCount),
        xrunSupported: oboe.xrunSupported === true, outputOpen: status.outputOpen === true,
        decoderAlive: status.decoderAlive === true
      };
      monitorOnce('native-output-missing', current.playing && !current.outputOpen,
        'OBOE_STREAM', 'ERROR', 'NATIVE_PLAYING_WITHOUT_OUTPUT',
        'Native transport says playing but the Oboe output stream is not open.',
        { outputOpen: current.outputOpen, sampleRate: Number(status.rate || 0) });
      monitorOnce('native-decoder-dead', current.playing && !current.decoderAlive,
        'DECODER', 'ERROR', 'NATIVE_DECODER_NOT_ALIVE',
        'Native transport says playing but the decoder thread is not alive.',
        { decoderAlive: current.decoderAlive });
      monitorOnce('oboe-close-error', current.errorAfterClose !== 0,
        'OBOE_STREAM', 'ERROR', 'OBOE_ERROR_AFTER_CLOSE',
        'Oboe reported an asynchronous stream error after close.',
        { result: current.errorAfterClose });

      if (monitorPrevious && monitorPrevious.mode === 'NATIVE') {
        var dUnderruns = current.underruns - monitorPrevious.underruns;
        var dXruns = current.xrunCount >= 0 && monitorPrevious.xrunCount >= 0
          ? current.xrunCount - monitorPrevious.xrunCount : 0;
        var dOverruns = current.overruns - monitorPrevious.overruns;
        var dOversized = current.oversized - monitorPrevious.oversized;
        var dExceptions = current.exceptions - monitorPrevious.exceptions;
        var dInvalid = current.invalid - monitorPrevious.invalid;
        var dSilence = current.safetySilence - monitorPrevious.safetySilence;
        if (dUnderruns > 0) monitorRecord('PCM_RING', 'WARNING', 'PCM_RING_UNDERRUN',
          'PCM ring underrun counter increased by ' + dUnderruns + '.',
          { delta: dUnderruns, total: current.underruns });
        if (dXruns > 0) monitorRecord('OBOE_HARDWARE', 'WARNING', 'OBOE_HARDWARE_XRUN',
          'Android audio device XRun counter increased by ' + dXruns + '. An XRun may be audible as a pop or glitch.',
          { delta: dXruns, total: current.xrunCount });
        if (dOverruns > 0) monitorRecord('OBOE_CALLBACK', 'WARNING', 'OBOE_CALLBACK_BUDGET_OVERRUN',
          'Audio callback exceeded its time budget ' + dOverruns + ' additional time(s).',
          { delta: dOverruns, total: current.overruns, maxCallbackUs: Number(oboe.maxCallbackUs || 0) });
        if (dOversized > 0) monitorRecord('OBOE_CALLBACK', 'ERROR', 'OBOE_CALLBACK_BUFFER_OVERFLOW',
          'Callback frame request exceeded the preallocated output buffer.',
          { delta: dOversized, total: current.oversized });
        if (dExceptions > 0) monitorRecord('OBOE_CALLBACK', 'ERROR', 'OBOE_CALLBACK_EXCEPTION',
          'An exception was caught at the Oboe render boundary; affected callback frames were replaced with silence.',
          { delta: dExceptions, total: current.exceptions });
        if (dInvalid > 0) monitorRecord('OBOE_CALLBACK', 'WARNING', 'OBOE_INVALID_CALLBACK',
          'Oboe supplied an invalid callback argument set.',
          { delta: dInvalid, total: current.invalid });
        if (dSilence > 0) monitorRecord('OBOE_CALLBACK', 'WARNING', 'OBOE_SAFETY_SILENCE',
          'Native output inserted safety silence to avoid writing invalid or unavailable audio data.',
          { deltaFrames: dSilence, totalFrames: current.safetySilence });
      }

      if (current.playing && monitorPrevious && monitorPrevious.mode === 'NATIVE' &&
          current.callbacks === monitorPrevious.callbacks) {
        monitorStallTicks++;
        if (monitorStallTicks >= 3 && !monitorStallReported) {
          monitorStallReported = true;
          monitorRecord('OBOE_CALLBACK', 'ERROR', 'OBOE_CALLBACK_STALLED',
            'Playback remained active but the Oboe callback counter did not advance across three consecutive monitor samples.',
            { callbacks: current.callbacks, samplesWithoutProgress: monitorStallTicks });
        }
      } else {
        monitorStallTicks = 0;
        monitorStallReported = false;
      }
      monitorPrevious = current;
    } else {
      var webMediaExpected = !!(app && (app.sourceType === 'file' || app.sourceType === 'stream'));
      monitorOnce('web-media-mismatch', !!(webMediaExpected && app.isPlaying && media &&
          (media.paused || media.ended || media.error)),
        'WEB_MEDIA', 'ERROR', 'WEB_PLAY_STATE_MISMATCH',
        'Application reports file/stream playback but the media element is paused, ended or errored.',
        { sourceType: app ? String(app.sourceType || 'unknown') : 'unknown',
          paused: !!(media && media.paused), ended: !!(media && media.ended),
          mediaError: media && media.error ? (media.error.code || true) : null });
      monitorOnce('web-audio-suspended', !!(app && app.isPlaying && ctx && ctx.state !== 'running'),
        'WEB_AUDIO', 'WARNING', 'WEB_AUDIO_CONTEXT_NOT_RUNNING',
        'Application reports playback but AudioContext is not running.',
        { state: ctx ? String(ctx.state) : 'missing', sampleRate: ctx ? Number(ctx.sampleRate || 0) : 0 });
      monitorPrevious = status ? { mode: status.mode, playing: !!status.playing, callbacks: 0,
        underruns: 0, overruns: 0, oversized: 0, exceptions: 0, invalid: 0, safetySilence: 0,
        errorAfterClose: 0, xrunCount: -1, xrunSupported: false,
        outputOpen: false, decoderAlive: false } : null;
      monitorStallTicks = 0;
      monitorStallReported = false;

      // Web playback watchdog: require sustained transport intent, a ready media pipeline,
      // and no seek/end transition before calling a stationary currentTime a stall.
      var webExpected = !!(app && (app.sourceType === 'file' || app.sourceType === 'stream'));
      var mediaSrc = media ? String(media.currentSrc || media.src || '') : '';
      var webPlaying = !!(app && app.isPlaying && webExpected && media && mediaSrc &&
        !media.paused && !media.ended && !media.seeking);
      if (mediaSrc !== mediaProgress.src) {
        // A new track/stream starts a fresh diagnostic epoch. Do not let a previous
        // source's latched stall/buffering event suppress evidence for the new source.
        monitorLatches['web-playback-stalled'] = false;
        monitorLatches['web-media-buffering'] = false;
        mediaProgress = { src: mediaSrc, currentTime: media ? Number(media.currentTime || 0) : null,
          lastAdvanceAt: now, lastBufferAt: 0 };
      } else if (webPlaying) {
        var currentTime = Number(media.currentTime || 0);
        if (mediaProgress.currentTime == null || currentTime > mediaProgress.currentTime + 0.15) {
          mediaProgress.currentTime = currentTime;
          mediaProgress.lastAdvanceAt = now;
          monitorOnce('web-playback-stalled', false, 'WEB_MEDIA', 'ERROR', 'WEB_PLAYBACK_STALLED', '', {});
        } else if (currentTime < mediaProgress.currentTime - 0.25) {
          // A deliberate seek/backward jump establishes a fresh progress baseline.
          mediaProgress.currentTime = currentTime;
          mediaProgress.lastAdvanceAt = now;
        }
        // HAVE_CURRENT_DATA (2) can be normal for live streams; only classify as
        // buffering when even the current frame/data is unavailable.
        var buffered = Number(media.readyState || 0) < 2;
        if (buffered) {
          if (!mediaProgress.lastBufferAt) mediaProgress.lastBufferAt = now;
          monitorOnce('web-media-buffering', now - mediaProgress.lastBufferAt >= 12000,
            'WEB_MEDIA', 'WARNING', 'WEB_MEDIA_BUFFERING_TIMEOUT',
            'Media remained below HAVE_FUTURE_DATA while playback intent stayed active.',
            { readyState: Number(media.readyState || 0), networkState: Number(media.networkState || 0),
              bufferingMs: now - mediaProgress.lastBufferAt });
        } else {
          mediaProgress.lastBufferAt = 0;
          monitorOnce('web-media-buffering', false, 'WEB_MEDIA', 'WARNING', 'WEB_MEDIA_BUFFERING_TIMEOUT', '', {});
          var stalledMs = now - Number(mediaProgress.lastAdvanceAt || now);
          var nearEnd = Number.isFinite(Number(media.duration)) && Number(media.duration) > 0 &&
            Number(media.duration) - currentTime < 0.75;
          monitorOnce('web-playback-stalled', stalledMs >= 8000 && !nearEnd,
            'WEB_MEDIA', 'ERROR', 'WEB_PLAYBACK_STALLED',
            'Playback intent remained active and media currentTime did not advance for at least 8 seconds.',
            { sourceType: String(app.sourceType || 'unknown'), currentTime: currentTime,
              stalledMs: stalledMs, readyState: Number(media.readyState || 0),
              networkState: Number(media.networkState || 0), seeking: !!media.seeking });
        }
      } else {
        mediaProgress.currentTime = media ? Number(media.currentTime || 0) : null;
        mediaProgress.lastAdvanceAt = now;
        mediaProgress.lastBufferAt = 0;
        monitorOnce('web-playback-stalled', false, 'WEB_MEDIA', 'ERROR', 'WEB_PLAYBACK_STALLED', '', {});
        monitorOnce('web-media-buffering', false, 'WEB_MEDIA', 'WARNING', 'WEB_MEDIA_BUFFERING_TIMEOUT', '', {});
      }

      // Radio recovery already owns reconnect policy; this monitor only records its evidence.
      if (app && app.sourceType === 'stream' && radio) {
        var stalls = Number(radio.stallCount || 0);
        if (stalls > radioStallSeen) {
          monitorRecord('RADIO', 'WARNING', 'RADIO_STREAM_STALL',
            'Radio recovery watchdog detected a stalled stream; recovery policy remains in control.',
            { stallCount: stalls, lastStallAt: Number(radio.lastStallAt || 0),
              recoveryReason: String(radio.lastRecoveryReason || ''), attempt: Number(radio.attempt || 0) });
          radioStallSeen = stalls;
        }
        monitorOnce('radio-offline', !!radio.offlineWait,
          'RADIO', 'WARNING', 'RADIO_NETWORK_OFFLINE',
          'Radio stream is waiting for network connectivity.',
          { offlineWait: !!radio.offlineWait, attempt: Number(radio.attempt || 0) });
        monitorOnce('radio-recovery-failed', !!radio.failed,
          'RADIO', 'ERROR', 'RADIO_RECOVERY_EXHAUSTED',
          'Radio stream recovery attempts were exhausted; user action is required.',
          { attempt: Number(radio.attempt || 0), lastRecoveryReason: String(radio.lastRecoveryReason || ''),
            mediaErrorCode: media && media.error ? Number(media.error.code || 0) : 0,
            mediaReadyState: media ? Number(media.readyState || 0) : 0,
            mediaNetworkState: media ? Number(media.networkState || 0) : 0 });
      } else {
        radioStallSeen = 0;
        monitorOnce('radio-offline', false, 'RADIO', 'WARNING', 'RADIO_NETWORK_OFFLINE', '', {});
        monitorOnce('radio-recovery-failed', false, 'RADIO', 'ERROR', 'RADIO_RECOVERY_EXHAUSTED', '', {});
      }
    }
  }
  safe(function () {
    if (typeof window.setInterval === 'function') {
      window.setInterval(passiveMonitorTick, 2500);
      monitorTimerAvailable = true;
    }
    if (document && typeof document.addEventListener === 'function')
      document.addEventListener('visibilitychange', function () {
        // WebView timers may be heavily throttled in the background. Reset time-based
        // baselines on both edges so elapsed wall time is never misreported as a stall.
        monitorPrevious = null;
        monitorStallTicks = 0;
        monitorStallReported = false;
        var now = Date.now(), audio = audioRef(), media = audio && audio.audioEl ? audio.audioEl : null;
        mediaProgress.src = media ? String(media.currentSrc || media.src || '') : '';
        mediaProgress.currentTime = media ? Number(media.currentTime || 0) : null;
        mediaProgress.lastAdvanceAt = now;
        mediaProgress.lastBufferAt = 0;
        if (!safe(function () { return !!document.hidden; }, false)) passiveMonitorTick();
      });
  });

  function runAudit() {
    // Take one final passive sample on manual audit/copy; no playback or setting command is issued.
    safe(passiveMonitorTick);
    var checks = [], app = stateRef(), audio = audioRef();
    var radio = safe(function () { return window.AURA_RADIO && window.AURA_RADIO.S ? window.AURA_RADIO.S : null; }, null);
    var native = safe(function () { return window.HanacNative || null; }, null);
    var ns = native && typeof native.status === 'function' ? safe(function () { return parse(native.status()); }, null) : null;
    var nativeTrace = native && typeof native.auditReport === 'function' ? safe(function () { return parse(native.auditReport()); }, null) : null;
    var android = native && typeof native.systemSnapshot === 'function' ? safe(function () { return parse(native.systemSnapshot()); }, null) : null;
    var nativeEvents = nativeTrace && Array.isArray(nativeTrace.events) ? nativeTrace.events : [];
    function diagnosticSeverity(event) {
      if (event && /^(ERROR|WARNING|INFO)$/.test(String(event.severity || ''))) return String(event.severity);
      var name = String(event && event.event || '').toLowerCase();
      if (/error|failed|timeout|lost|crash/.test(name)) return 'ERROR';
      if (/underrun|fallback|ignored|interrupted/.test(name)) return 'WARNING';
      return 'INFO';
    }
    var nativeDiagnostics = nativeEvents.filter(function (event) { return diagnosticSeverity(event) !== 'INFO'; })
      .slice(-50).map(function (event) {
        return { timeMs: Number(event.timeMs || 0), category: String(event.category || 'NATIVE'),
          severity: diagnosticSeverity(event), code: String(event.code || ''),
          event: String(event.event || 'unknown'), detail: String(event.detail || '').slice(0, 500),
          mode: String(event.mode || ''), playing: !!event.playing, thread: String(event.thread || '') };
      });
    var passiveDiagnostics = monitorEvents.slice(-50);
    var runtimeDiagnostics = runtimeEvents.slice(-20).map(function (event) {
      return { time: event.at, category: 'WEB_RUNTIME', severity: 'ERROR', code: event.type,
        event: event.type, detail: event.detail };
    });
    var diagnostics = nativeDiagnostics.concat(passiveDiagnostics, runtimeDiagnostics).slice(-100);
    // Keep the global summary aggregated, but never let Web/Radio events contaminate
    // the Native-only error inspector.
    var nativeDiagnosticErrors = nativeDiagnostics.filter(function (event) { return event.severity === 'ERROR'; }).length;
    var nativeDiagnosticWarnings = nativeDiagnostics.filter(function (event) { return event.severity === 'WARNING'; }).length;
    var diagnosticErrors = diagnostics.filter(function (event) { return event.severity === 'ERROR'; }).length;
    var diagnosticWarnings = diagnostics.filter(function (event) { return event.severity === 'WARNING'; }).length;
    var source = app && app.sourceType ? String(app.sourceType) : 'unknown';
    var playing = !!(app && app.isPlaying);
    var mode = ns && ns.mode ? String(ns.mode) : '';
    var add = function (id, category, name, status, detail, evidence) {
      checks.push({ id: id, category: category, name: name, status: status, detail: String(detail || ''), evidence: evidence || {}, source: 'runtime' });
    };

    // 1. Application & UI
    add('app.viewport', 'Application & UI', 'Main application viewport', el('app-viewport') ? 'PASS' : 'FAIL',
      el('app-viewport') ? 'Main viewport exists.' : 'Required #app-viewport is missing.');
    var nav = all('#main-nav button');
    add('ui.bottom_navigation', 'Application & UI', 'Bottom navigation structure', nav.length === 4 ? 'PASS' : 'FAIL',
      'Found ' + nav.length + ' bottom navigation buttons; expected four.', { count: nav.length, ids: nav.map(function (x) { return x.id || ''; }) });
    add('ui.radio_entry', 'Application & UI', 'Radio navigation entry', el('nav-radio') ? 'PASS' : 'WARNING',
      el('nav-radio') ? 'Dedicated Radio entry exists.' : 'No dedicated #nav-radio found; current design routes Radio through Explore.');
    add('ui.tab_handler', 'Application & UI', 'Tab navigation handler', hasFn('switchTab') ? 'PASS' : 'FAIL',
      hasFn('switchTab') ? 'switchTab() is exposed.' : 'switchTab() is unavailable.');
    add('ui.settings_renderer', 'Application & UI', 'Settings renderer', hasFn('renderSettingsTab') ? 'PASS' : 'FAIL',
      hasFn('renderSettingsTab') ? 'Settings renderer is exposed.' : 'Settings renderer is unavailable.');
    var ids = all('[id]').map(function (x) { return x.id; }).filter(Boolean), seen = Object.create(null), duplicates = [];
    ids.forEach(function (id) { if (seen[id]) duplicates.push(id); else seen[id] = true; });
    add('ui.duplicate_ids', 'Application & UI', 'Duplicate DOM IDs', duplicates.length ? 'FAIL' : 'PASS',
      duplicates.length ? 'Duplicate IDs can cause controls to target the wrong element.' : 'No duplicate IDs detected.',
      { count: duplicates.length, examples: duplicates.slice(0, 20) });
    var buttons = all('button'), unnamed = buttons.filter(function (b) {
      var label = String(b.innerText || b.textContent || '').trim();
      return !(label || safe(function () { return b.getAttribute('aria-label') || b.getAttribute('title') || ''; }, ''));
    });
    add('ui.button_names', 'Application & UI', 'Accessible button names', buttons.length ? (unnamed.length ? 'WARNING' : 'PASS') : 'NOT_TESTED',
      !buttons.length ? 'No buttons were available to inspect.' : (unnamed.length ? unnamed.length + ' inspected buttons have no text, aria-label, or title.' : 'All inspected buttons have a detectable name.'),
      { inspected: buttons.length, unnamed: unnamed.length,
        unnamedButtons: unnamed.slice(0, 20).map(function (b) {
          return { id: String(b.id || ''), title: String(safe(function () { return b.getAttribute('title') || ''; }, '')),
            ariaLabel: String(safe(function () { return b.getAttribute('aria-label') || ''; }, '')),
            className: String(b.className || '').slice(0, 100) };
        }) });
    var lang = safe(function () { return document.documentElement.lang || ''; }, '');
    add('ui.document_language', 'Application & UI', 'Document language', ['th', 'en', 'ja'].indexOf(lang) >= 0 ? 'PASS' : 'WARNING',
      'Current lang=' + (lang || 'unset') + '; supported app languages: th, en, ja.', { lang: lang });
    add('ui.library_renderer', 'Application & UI', 'Library renderer', hasFn('renderLibraryTab') ? 'PASS' : 'NOT_TESTED',
      hasFn('renderLibraryTab') ? 'Library renderer is exposed.' : 'Library renderer is not observable.');
    var incrementalSearch = hasFn('updateLibrarySearch') && hasFn('refreshLibraryTrackUi');
    add('ui.library_incremental_updates', 'Application & UI', 'Library incremental rendering',
      incrementalSearch ? 'PASS' : 'WARNING',
      incrementalSearch
        ? 'Search and artwork/tag warm-up can update the Library result region without rebuilding the whole page.'
        : 'Incremental Library update handlers are unavailable; full-page rendering may be used.',
      { searchHandler: hasFn('updateLibrarySearch'), trackRefreshHandler: hasFn('refreshLibraryTrackUi'),
        currentSearchMounted: !!el('library-search-input'), currentResultRegionMounted: !!el('library-content-list') });
    var radioIncremental = hasFn('onRadioSearchInput');
    add('ui.radio_incremental_search', 'Application & UI', 'Radio incremental search',
      radioIncremental ? 'PASS' : 'WARNING',
      radioIncremental
        ? 'Radio search updates the station-results region while the search field remains mounted.'
        : 'Radio incremental search handler is unavailable; whole-tab redraw may interrupt keyboard focus.',
      { searchHandler: radioIncremental, searchMounted: !!el('radio-search-input'),
        stationResultsMounted: !!el('radio-stations-list') });
    var soundLabScoped = hasFn('updateSoundLabMode');
    add('ui.soundlab_scoped_modes', 'Application & UI', 'Sound Lab scoped mode switching',
      soundLabScoped ? 'PASS' : 'WARNING',
      soundLabScoped
        ? 'Sound Lab mode changes are handled by a dedicated workspace updater rather than a full application redraw.'
        : 'Scoped Sound Lab mode handler is unavailable; switching modes may rebuild the full viewport.',
      { modeHandler: soundLabScoped, workspaceMounted: !!el('hx-soundlab-workspace') });
    var viewportWidth = Number(safe(function () { return window.innerWidth; }, 0));
    var documentWidth = Number(safe(function () { return document.documentElement.scrollWidth; }, 0));
    add('ui.horizontal_overflow', 'Application & UI', 'Horizontal viewport overflow',
      !viewportWidth || !documentWidth ? 'NOT_TESTED' : (documentWidth > viewportWidth + 2 ? 'WARNING' : 'PASS'),
      !viewportWidth || !documentWidth ? 'Viewport dimensions are unavailable.' :
        (documentWidth > viewportWidth + 2 ? 'Document width=' + documentWidth + ' px exceeds viewport width=' + viewportWidth + ' px.' :
          'No document-level horizontal overflow detected.'),
      { viewportWidth: viewportWidth || null, documentWidth: documentWidth || null,
        overflowPx: viewportWidth && documentWidth ? Math.max(0, documentWidth - viewportWidth) : null });

    var domNodeCount = Number(safe(function () { return document.getElementsByTagName('*').length; }, 0));
    add('ui.dom_weight', 'Application & UI', 'DOM node weight',
      !domNodeCount ? 'NOT_TESTED' : (domNodeCount > 9000 ? 'WARNING' : 'PASS'),
      !domNodeCount ? 'DOM node count is unavailable.' :
        ('Current document contains ' + domNodeCount + ' element nodes' +
          (domNodeCount > 9000 ? '; very large DOM trees can increase layout and selector cost.' : '.')),
      { elementNodes: domNodeCount || null, viewportNodes: el('app-viewport') ?
        Number(safe(function () { return el('app-viewport').getElementsByTagName('*').length; }, 0)) : null });

    var imageElements = all('img');
    var failedImages = imageElements.filter(function (img) {
      return !!safe(function () { return img.complete && img.getAttribute('src') && img.naturalWidth === 0; }, false);
    });
    var loadingImages = imageElements.filter(function (img) {
      return !!safe(function () { return !!img.getAttribute('src') && !img.complete; }, false);
    });
    add('ui.image_health', 'Application & UI', 'Image and artwork loading health',
      failedImages.length ? 'WARNING' : (imageElements.length ? 'PASS' : 'NOT_TESTED'),
      failedImages.length ? failedImages.length + ' image(s) have completed loading with no usable image data.' :
        (imageElements.length ? 'Inspected ' + imageElements.length + ' images; pending lazy images=' + loadingImages.length + '.' :
          'No image elements are present in the current document.'),
      { inspected: imageElements.length, failed: failedImages.length, pending: loadingImages.length,
        failedExamples: failedImages.slice(0, 12).map(function (img) {
          return { alt: String(img.alt || '').slice(0, 100), sourcePresent: !!img.getAttribute('src') };
        }) });

    // 2. Music Library
    var songs = app && Array.isArray(app.songs) ? app.songs : null;
    add('library.state', 'Music Library', 'Library state', songs ? 'PASS' : 'FAIL',
      songs ? 'Track state is available; count=' + songs.length + '.' : 'state.songs is missing or invalid.',
      { count: songs ? songs.length : null, scanned: !!(app && app.isScanned), scanning: !!(app && app.isScanning) });
    add('library.import_callback', 'Music Library', 'Native library import callback', hasFn('importNativeLibrary') ? 'PASS' : 'NOT_TESTED',
      hasFn('importNativeLibrary') ? 'Native import callback is exposed.' : 'Native import callback is not loaded.');
    var saf = !!(native && typeof native.library === 'function' && typeof native.folders === 'function' &&
      typeof native.rescan === 'function' && typeof native.pickFolder === 'function');
    add('library.saf_api', 'Music Library', 'SAF folder bridge', saf ? 'PASS' : 'NOT_TESTED',
      saf ? 'Folder picker/list/rescan bridge methods exist; current grants are checked separately.' : 'SAF bridge is incomplete or unavailable.');
    var db = safe(function () { return window.AURA_MEDIA_DB || null; }, null);
    var dbOk = !!(db && typeof db.get === 'function' && typeof db.put === 'function');
    add('library.database_adapter', 'Music Library', 'Media database adapter', dbOk ? 'PASS' : 'WARNING',
      dbOk ? 'IndexedDB get/put adapter is exposed; no data was modified.' : 'AURA_MEDIA_DB is unavailable.');

    // 3. Radio
    var radioState = app && app.radio && typeof app.radio === 'object';
    add('radio.state', 'Radio', 'Radio state model', radioState ? 'PASS' : 'FAIL',
      radioState ? 'Radio state model is present.' : 'state.radio is missing.');
    var radioFns = hasFn('renderRadioTab') && hasFn('fetchGlobalRadioStations') && hasFn('playRadioStation');
    add('radio.handlers', 'Radio', 'Radio directory and playback handlers', radioFns ? 'PASS' : 'FAIL',
      radioFns ? 'Render, discovery, and play entry points exist.' : 'One or more Radio handlers are missing.',
      { render: hasFn('renderRadioTab'), discover: hasFn('fetchGlobalRadioStations'), play: hasFn('playRadioStation') });
    var recovery = !!safe(function () { return window.AURA_RADIO && window.AURA_RADIO.S; }, null);
    add('radio.recovery', 'Radio', 'Stream recovery module', recovery ? 'PASS' : 'NOT_TESTED',
      recovery ? 'Radio recovery state is exposed.' : 'Radio recovery state is unavailable.');
    add('radio.endpoint', 'Radio', 'Radio network reachability', 'NOT_TESTED',
      'No station/API request is sent by this read-only audit.');

    // 4. Playback and routing
    var media = audio && audio.audioEl ? audio.audioEl : null, ctx = audio && audio.ctx ? audio.ctx : null;
    if (media && mode !== 'NATIVE' && ['file', 'stream'].indexOf(source) >= 0 && playing) {
      var mediaOk = !media.paused && !media.ended && !media.error;
      add('playback.web_media', 'Playback & Routing', 'Web media element state', mediaOk ? 'PASS' : 'FAIL',
        mediaOk ? 'App and media element both indicate active playback.' :
          'App state says playing but media element is paused, ended, or errored.',
        { paused: !!media.paused, ended: !!media.ended, readyState: media.readyState, networkState: media.networkState,
          errorCode: media.error ? media.error.code || true : null });
    } else {
      add('playback.web_media', 'Playback & Routing', 'Web media element state', 'NOT_TESTED',
        mode === 'NATIVE' ? 'Native path owns playback; Web media state is not used as proof.' :
          'No active local-file/radio playback to verify in this session.', { sourceType: source, playing: playing });
    }
    if (ctx) {
      var ctxOk = ctx.state === 'running' || !playing;
      add('playback.web_audio', 'Playback & Routing', 'Web Audio context', ctxOk ? 'PASS' : 'WARNING',
        'AudioContext state=' + ctx.state + ', sampleRate=' + (ctx.sampleRate || 'unknown') + '.',
        { state: ctx.state, sampleRate: ctx.sampleRate || null });
    } else add('playback.web_audio', 'Playback & Routing', 'Web Audio context', 'NOT_TESTED', 'hxAudio.ctx is not initialized.');
    if (ns && mode === 'NATIVE') {
      add('playback.native_state', 'Playback & Routing', 'Native playback state', ns.error ? 'FAIL' : (ns.playing ? 'PASS' : 'WARNING'),
        ns.error ? 'Native playback reports: ' + ns.error : 'Native mode active; playing=' + !!ns.playing + '.',
        { mode: mode, playing: !!ns.playing });
    } else add('playback.native_state', 'Playback & Routing', 'Native playback state', 'NOT_TESTED',
      'Native decoder/output is inactive; audit does not start a test track.');
    if (ns && mode === 'NATIVE') {
      var routeWarnings = [];
      var underruns = Number(ns.underruns || 0);
      if (ns.deviceLost === true) routeWarnings.push('Output device was lost.');
      if (underruns > 0) routeWarnings.push('Native output reports ' + underruns + ' underruns.');
      if (ns.bitPerfectRequested === true && ns.bitPerfect !== true)
        routeWarnings.push('Bit-perfect was requested but the active route is not bit-perfect.');
      var traceEvents = nativeTrace && Array.isArray(nativeTrace.events) ? nativeTrace.events : [];
      var routeFallback = null;
      for (var ri = traceEvents.length - 1; ri >= 0; ri--) {
        if (traceEvents[ri] && traceEvents[ri].event === 'bitperfect_route_fallback') {
          routeFallback = traceEvents[ri]; break;
        }
      }
      var routeKnown = ['rate', 'underruns', 'bitPerfect', 'bitPerfectRequested', 'deviceLost']
        .some(function (key) { return Object.prototype.hasOwnProperty.call(ns, key); });
      add('playback.native_route', 'Playback & Routing', 'Native output route integrity',
        !routeKnown ? 'NOT_TESTED' : (routeWarnings.length ? 'WARNING' : 'PASS'),
        !routeKnown ? 'Native route telemetry is unavailable.' :
          (routeWarnings.length ? routeWarnings.join(' ') +
            (ns.bitPerfectFallbackReason ? ' Reason: ' + String(ns.bitPerfectFallbackReason).slice(0, 240) : '') :
            'Native route telemetry is clean; sampleRate=' + Number(ns.rate || 0) + ' Hz, underruns=' + underruns + '.'),
        { dac: String(ns.dac || ''), sampleRate: Number(ns.rate || 0),
          resampled: ns.resampled === true, exclusive: ns.exclusive === true,
          bitPerfect: ns.bitPerfect === true, bitPerfectRequested: ns.bitPerfectRequested === true,
          bitPerfectFallbackReason: String(ns.bitPerfectFallbackReason || ''),
          srcBits: Number(ns.srcBits || 0), decodeBits: Number(ns.decodeBits || 0),
          depthTruncated: ns.depthTruncated === true, underruns: underruns,
          deviceLost: ns.deviceLost === true,
          fallbackDetail: routeFallback ? String(routeFallback.detail || '').slice(0, 320) : '' });
    } else add('playback.native_route', 'Playback & Routing', 'Native output route integrity', 'NOT_TESTED',
      'Native decoder/output is inactive; route integrity is not sampled.');
    add('native.error_inspector', 'Playback & Routing', 'Native error inspector',
      !nativeTrace || !Array.isArray(nativeTrace.events) ? 'NOT_TESTED' :
        (nativeDiagnosticErrors ? 'FAIL' : (nativeDiagnosticWarnings ? 'WARNING' : 'PASS')),
      !nativeTrace || !Array.isArray(nativeTrace.events) ? 'Native diagnostic trace is unavailable.' :
        ('Inspected ' + nativeEvents.length + ' native events; errors=' + nativeDiagnosticErrors +
          ', warnings=' + nativeDiagnosticWarnings + '. This is event evidence, not proof of audible output.'),
      { inspected: nativeEvents.length, errors: nativeDiagnosticErrors, warnings: nativeDiagnosticWarnings,
        decoderAlive: ns && typeof ns.decoderAlive === 'boolean' ? ns.decoderAlive : null,
        outputOpen: ns && typeof ns.outputOpen === 'boolean' ? ns.outputOpen : null,
        pendingSeek: ns && typeof ns.pendingSeek === 'boolean' ? ns.pendingSeek : null,
        lastError: ns && ns.error ? String(ns.error).slice(0, 240) : '',
        lastErrorCode: ns && ns.errorCode ? String(ns.errorCode) : '' });

    var oboe = ns && ns.oboeDiagnostics && typeof ns.oboeDiagnostics === 'object' ? ns.oboeDiagnostics : null;
    var nativeActive = mode === 'NATIVE' && !!(ns && ns.playing);
    var oboeFaults = oboe ? Number(oboe.oversizedCallbacks || 0) +
      Number(oboe.callbackExceptions || 0) + Number(oboe.errorAfterClose || 0) : 0;
    var oboeWarnings = oboe ? Number(oboe.callbackOverruns || 0) +
      Number(oboe.invalidCallbacks || 0) + Number(oboe.safetySilenceFrames || 0) +
      (Number(oboe.xrunCount || 0) > 0 ? 1 : 0) : 0;
    add('native.oboe_callback_integrity', 'Playback & Routing', 'Oboe callback integrity',
      !nativeActive || !oboe || oboe.telemetryAvailable !== true ? 'NOT_TESTED' :
        (oboeFaults > 0 ? 'FAIL' : (oboeWarnings > 0 || Number(ns.underruns || 0) > 0 ? 'WARNING' :
          (Number(oboe.callbacks || 0) > 0 ? 'PASS' : 'WARNING'))),
      !nativeActive ? 'Native playback is not active; callback behaviour was not sampled.' :
        (!oboe || oboe.telemetryAvailable !== true ? 'Extended Oboe callback telemetry is unavailable.' :
          'callbacks=' + Number(oboe.callbacks || 0) + ', maxCallbackUs=' + Number(oboe.maxCallbackUs || 0) +
          ', overruns=' + Number(oboe.callbackOverruns || 0) + ', oversized=' + Number(oboe.oversizedCallbacks || 0) +
          ', exceptions=' + Number(oboe.callbackExceptions || 0) + ', safetySilenceFrames=' + Number(oboe.safetySilenceFrames || 0) + '.'),
      oboe || { available: false });
    add('native.oboe_hardware_xruns', 'Playback & Routing', 'Oboe hardware XRun telemetry',
      !nativeActive || !oboe || oboe.telemetryAvailable !== true || oboe.xrunSupported !== true ||
        Number(oboe.xrunCount == null ? -1 : oboe.xrunCount) < 0 || Number(oboe.xrunResult || 0) !== 0 ? 'NOT_TESTED' :
        (Number(oboe.xrunCount || 0) > 0 ? 'WARNING' : 'PASS'),
      !nativeActive ? 'Native playback is not active; hardware XRun count was not sampled.' :
        (!oboe || oboe.telemetryAvailable !== true ? 'Extended Oboe telemetry is unavailable.' :
          (oboe.xrunSupported !== true ? 'This route/device does not expose Oboe XRun count.' :
            (Number(oboe.xrunCount == null ? -1 : oboe.xrunCount) < 0 || Number(oboe.xrunResult || 0) !== 0
              ? 'Oboe XRun query returned no usable count; result=' + Number(oboe.xrunResult || 0) + '.'
              : 'Hardware XRun count=' + Number(oboe.xrunCount || 0) +
                ' (query result=' + Number(oboe.xrunResult || 0) + ').'))),
      { supported: !!(oboe && oboe.xrunSupported), count: oboe ? Number(oboe.xrunCount == null ? -1 : oboe.xrunCount) : null,
        result: oboe ? Number(oboe.xrunResult || 0) : null,
        actualSampleRate: oboe ? Number(oboe.actualSampleRate || 0) : null,
        actualChannelCount: oboe ? Number(oboe.actualChannelCount || 0) : null,
        streamLifecycleStateCode: oboe ? Number(oboe.streamLifecycleStateCode || 0) : null,
        currentBufferFrames: oboe ? Number(oboe.currentBufferFrames || 0) : null });
    var oboeStartFailure = !!(oboe && (Number(oboe.openResult || 0) !== 0 ||
      Number(oboe.startResult || 0) !== 0 || Number(oboe.errorAfterClose || 0) !== 0));
    var oboeStreamLostDuringPlay = !!(ns && ns.playing && ns.outputOpen !== true && oboe &&
      Number(oboe.callbacks || 0) > 0);
    var oboeFallbacks = oboe ? Number(oboe.exclusiveFallbacks || 0) +
      Number(oboe.formatFallbacks || 0) : 0;
    add('native.stream_open_health', 'Playback & Routing', 'Oboe stream open/start health',
      mode !== 'NATIVE' || !oboe || oboe.telemetryAvailable !== true ? 'NOT_TESTED' :
        (oboeStartFailure || oboeStreamLostDuringPlay ? 'FAIL' :
          (oboeFallbacks > 0 ? 'WARNING' : (ns.outputOpen ? 'PASS' : 'NOT_TESTED'))),
      mode !== 'NATIVE' ? 'Native output is not selected.' :
        (!oboe || oboe.telemetryAvailable !== true ? 'Extended Oboe open/start diagnostics are unavailable.' :
          'openResult=' + Number(oboe.openResult || 0) + ', startResult=' + Number(oboe.startResult || 0) +
          ', outputOpen=' + !!ns.outputOpen + ', callbacks=' + Number(oboe.callbacks || 0) +
          ', exclusiveFallbacks=' + Number(oboe.exclusiveFallbacks || 0) +
          ', formatFallbacks=' + Number(oboe.formatFallbacks || 0) + '.'),
      { telemetry: oboe || { available: false }, startupPending: !!ns && ns.outputOpen !== true &&
        !oboeStartFailure && !oboeStreamLostDuringPlay });
    add('native.decoder_lifecycle', 'Playback & Routing', 'Native decoder lifecycle',
      !nativeActive ? 'NOT_TESTED' : (ns.decoderAlive === false ? 'FAIL' : 'PASS'),
      !nativeActive ? 'Native playback is not active; decoder liveness was not sampled.' :
        'playing=' + !!ns.playing + ', decoderAlive=' + String(ns.decoderAlive) +
          ', pendingSeek=' + String(!!ns.pendingSeek) + ', ended=' + String(!!ns.ended) + '.',
      { decoderAlive: ns && typeof ns.decoderAlive === 'boolean' ? ns.decoderAlive : null,
        pendingSeek: !!(ns && ns.pendingSeek), ended: !!(ns && ns.ended) });

    add('playback.audible_output', 'Playback & Routing', 'Physical audible output', 'NOT_TESTED',
      'Software state cannot prove sound reaches speaker, DAC, wired output, or Bluetooth.');

    // 5. DSP and Sound Lab
    var dsp = app && app.dsp && typeof app.dsp === 'object' ? app.dsp : null;
    add('dsp.state', 'DSP & Sound Lab', 'DSP parameter state', dsp ? 'PASS' : 'FAIL',
      dsp ? 'DSP state object is present.' : 'state.dsp is missing.');
    var dspSync = !!(audio && typeof audio.syncDsp === 'function');
    add('dsp.sync', 'DSP & Sound Lab', 'Web DSP synchronization', dspSync ? 'PASS' : 'FAIL',
      dspSync ? 'hxAudio.syncDsp() is exposed.' : 'hxAudio.syncDsp() is missing.');
    var eq = dsp && Array.isArray(dsp.eq10) ? dsp.eq10 : null;
    var eqOk = !!(eq && eq.length === 10 && eq.every(function (x) { return Number.isFinite(Number(x)); }));
    add('dsp.eq10', 'DSP & Sound Lab', '10-band EQ values', eqOk ? 'PASS' : 'WARNING',
      eqOk ? '10 finite EQ values are present.' : '10-band EQ values are absent, malformed, or non-numeric.',
      { bands: eq ? eq.length : 0 });
    var adapter = safe(function () { return window.HANACX_BRIDGE || null; }, null);
    var backendMode = adapter && adapter.mode ? String(adapter.mode).toLowerCase() : 'unknown';
    add('dsp.backend', 'DSP & Sound Lab', 'Unified DSP backend adapter',
      adapter && typeof adapter.dispatch === 'function' ? 'PASS' : 'NOT_TESTED',
      adapter ? 'Backend adapter exists; mode=' + backendMode + '.' : 'Backend adapter unavailable.');
    // Web adapter mode and Native PCM processing are separate paths. A "demo" Web adapter
    // must not label a concurrently active Native DSP route as demo; bridge presence is
    // control-path evidence only, never proof that audible PCM was processed.
    var nativeDspControlPath = mode === 'NATIVE' && !!(ns && ns.playing) &&
      !!native && typeof native.setDsp === 'function';
    var syntheticBackend = backendMode === 'demo' || backendMode === 'wasm';
    add('dsp.execution_path', 'DSP & Sound Lab', 'DSP execution path evidence',
      nativeDspControlPath ? 'NOT_TESTED' : (syntheticBackend ? 'WARNING' : 'NOT_TESTED'),
      nativeDspControlPath
        ? 'Native playback and setDsp bridge are active; Native DSP control is reachable, but this audit cannot prove song PCM passed through DSP or that an audible effect occurred. Web adapter mode=' + backendMode + '.'
        : (backendMode === 'demo' ? 'Web Demo backend is selected; its worker heartbeat is synthetic and does not process song PCM. Native DSP route is not currently evidenced.' :
          (backendMode === 'wasm' ? 'Web WASM/worker mode is selected; its heartbeat does not prove song PCM processing. Native DSP route is not currently evidenced.' :
            'No verifiable DSP PCM-processing path is active; Web backend mode=' + backendMode + '.')),
      { backendMode: backendMode, nativeMode: mode || 'unknown', nativePlaying: !!(ns && ns.playing),
        nativeDspControlPathAvailable: nativeDspControlPath,
        webBackendSynthetic: syntheticBackend,
        pcmProcessingVerified: false, audibleEffectVerified: false });
    if (mode === 'NATIVE' && native && typeof native.dspMeters === 'function') {
      var meters = safe(function () { return native.dspMeters(); }, null);
      var meterCount = Array.isArray(meters) ? meters.length : 0;
      var activeMeterCount = Array.isArray(meters) ? meters.filter(function (v) {
        return typeof v === 'number' && Number.isFinite(v) && v > -199;
      }).length : 0;
      var meterStatus = meterCount < 8 ? 'WARNING' : (activeMeterCount > 0 ? 'PASS' : 'NOT_TESTED');
      add('dsp.native_meters', 'DSP & Sound Lab', 'Native DSP meters', meterStatus,
        meterCount < 8 ? 'Native meter snapshot is incomplete; values=' + meterCount + '.' :
          (activeMeterCount > 0 ? 'Native meter telemetry is populated; values=' + meterCount + ', active=' + activeMeterCount + '.' :
            'Meter array exists but contains only the -200 unavailable/not-yet-populated sentinel; this is not proof of live DSP processing.'),
        { count: meterCount, activeValues: activeMeterCount, unavailableSentinel: -200 });
    } else add('dsp.native_meters', 'DSP & Sound Lab', 'Native DSP meters', 'NOT_TESTED',
      'Native DSP meters are sampled only while Native playback is already active.');

    // 6. Android integration and runtime platform snapshot
    if (android && android.available !== false) {
      var outputInventory = Array.isArray(android.audioOutputInventory) ? android.audioOutputInventory : null;
      add('android.audio_output_inventory', 'Android Integration', 'Android output device inventory',
        !outputInventory ? 'NOT_TESTED' : (outputInventory.length ? 'PASS' : 'WARNING'),
        !outputInventory ? 'Android audio output inventory is unavailable.' :
          ('Enumerated ' + outputInventory.length + ' output device(s). Inventory does not prove the currently active route.'),
        { count: outputInventory ? outputInventory.length : null, devices: outputInventory || [],
          audioMode: android.audioMode == null ? null : android.audioMode,
          musicActive: android.musicActive == null ? null : !!android.musicActive });
      var processExits = Array.isArray(android.processExitHistory) ? android.processExitHistory : null;
      var processFaults = processExits ? processExits.filter(function (x) {
        return ['ANR', 'JAVA_CRASH', 'NATIVE_CRASH', 'INITIALIZATION_FAILURE', 'EXCESSIVE_RESOURCE_USAGE'].indexOf(String(x.reasonName || '')) >= 0;
      }) : [];
      var hardProcessCrashes = processFaults.filter(function (x) {
        return ['ANR', 'JAVA_CRASH', 'NATIVE_CRASH'].indexOf(String(x.reasonName || '')) >= 0;
      });
      add('stability.process_exit_history', 'Performance & Stability', 'Android process exit / crash history',
        android.processExitHistoryAvailable !== true || !processExits ? 'NOT_TESTED' :
          (hardProcessCrashes.length ? 'FAIL' : (processFaults.length ? 'WARNING' : 'PASS')),
        android.processExitHistoryAvailable !== true || !processExits
          ? 'Android process-exit history is unavailable on this OS/API.'
          : ('Android returned ' + processExits.length + ' recent process exit record(s); crash/ANR/native-crash events=' +
             hardProcessCrashes.length + ', other app startup/resource faults=' + (processFaults.length - hardProcessCrashes.length) +
             '. Native tombstone content is not copied into this report; trace availability is recorded only.'),
        { available: android.processExitHistoryAvailable === true, entries: processExits || [],
          faults: processFaults, hardCrashCount: hardProcessCrashes.length });
      var previousCrash = android.lastJavaCrash && typeof android.lastJavaCrash === 'object' ? android.lastJavaCrash : null;
      add('stability.previous_java_crash', 'Performance & Stability', 'Previous JVM uncaught exception evidence',
        !previousCrash || previousCrash.available !== true ? 'NOT_TESTED' : 'WARNING',
        !previousCrash || previousCrash.available !== true
          ? 'No persisted uncaught Java/Kotlin exception from the installed crash handler is available; Android process-exit history is checked separately.'
          : ('A previous JVM uncaught exception was recorded: ' + String(previousCrash.exceptionClass || 'unknown') +
             ' on thread ' + String(previousCrash.thread || 'unknown') + '.'),
        previousCrash || { available: false, coverage: 'JVM_UNCAUGHT_ONLY' });
      add('android.snapshot', 'Android Integration', 'Android platform snapshot', 'PASS',
        'SDK=' + android.sdkInt + ', targetSdk=' + android.targetSdk + ', version=' + android.versionName + '.',
        { sdkInt: android.sdkInt, targetSdk: android.targetSdk, versionName: android.versionName, versionCode: android.versionCode,
          webViewPackage: android.webViewPackage || '', webViewVersionName: android.webViewVersionName || '',
          webViewVersionCode: android.webViewVersionCode || 0, webViewAvailable: android.webViewAvailable === true });
      var webViewKnown = android.webViewAvailable === true && !!android.webViewVersionName;
      add('android.webview_version', 'Android Integration', 'Android System WebView version',
        webViewKnown ? 'PASS' : 'NOT_TESTED',
        webViewKnown ? 'Package=' + android.webViewPackage + ', version=' + android.webViewVersionName +
          ' (' + Number(android.webViewVersionCode || 0) + ').' : 'Android did not report a WebView package/version.',
        { available: android.webViewAvailable === true, packageName: android.webViewPackage || '',
          versionName: android.webViewVersionName || '', versionCode: Number(android.webViewVersionCode || 0) });
      add('android.notifications', 'Android Integration', 'Notification permission',
        android.notificationPermissionGranted === true ? 'PASS' :
          (android.notificationPermissionGranted === false ? 'WARNING' : 'NOT_TESTED'),
        android.notificationPermissionGranted === true ? 'Notification permission granted.' :
          (android.notificationPermissionGranted === false ? 'Notification permission not granted; media playback may still work.' : 'Permission state unavailable.'));
      add('android.record_audio', 'Android Integration', 'Record-audio permission',
        android.recordAudioPermissionGranted === true ? 'PASS' : 'NOT_TESTED',
        android.recordAudioPermissionGranted === true ? 'Permission is granted.' :
          'Not granted or unavailable; no permission request was made by this audit.');
      add('android.saf_grants', 'Android Integration', 'Persisted SAF grants',
        Number(android.folderGrantCount) > 0 ? 'PASS' : 'NOT_TESTED',
        'Granted folders=' + Number(android.folderGrantCount || 0) + '; persisted read grants=' + Number(android.persistedReadGrantCount || 0) + '.',
        { folders: Number(android.folderGrantCount || 0), readGrants: Number(android.persistedReadGrantCount || 0) });
      add('security.backup', 'Security & Privacy', 'Android backup policy',
        android.allowBackupEnabled === false ? 'PASS' : (android.allowBackupEnabled === true ? 'WARNING' : 'NOT_TESTED'),
        android.allowBackupEnabled === false ? 'Application backup is disabled.' :
          (android.allowBackupEnabled === true ? 'Backup is enabled; confirm what app data may be copied.' : 'Backup policy unavailable.'));
      add('security.cleartext', 'Security & Privacy', 'Cleartext network policy',
        android.cleartextTrafficAllowed === false ? 'PASS' :
          (android.cleartextTrafficAllowed === true ? 'WARNING' : 'NOT_TESTED'),
        android.cleartextTrafficAllowed === true ? 'HTTP cleartext is allowed to support some radio streams; use only trusted stations and prefer HTTPS.' :
          (android.cleartextTrafficAllowed === false ? 'Cleartext traffic is disabled.' : 'Cleartext policy unavailable.'));
      add('build.debuggable', 'Build & Release', 'Debuggable build flag',
        android.debuggableBuild === false ? 'PASS' : (android.debuggableBuild === true ? 'WARNING' : 'NOT_TESTED'),
        android.debuggableBuild === true ? 'This install is debuggable; validate release using a release build.' :
          (android.debuggableBuild === false ? 'Build is not marked debuggable.' : 'Build flag unavailable.'));
    } else {
      add('android.snapshot', 'Android Integration', 'Android platform snapshot', 'NOT_TESTED', 'systemSnapshot API unavailable.');
      add('android.webview_version', 'Android Integration', 'Android System WebView version', 'NOT_TESTED', 'systemSnapshot API unavailable.');
      add('android.notifications', 'Android Integration', 'Notification permission', 'NOT_TESTED', 'Android permission state unavailable.');
      add('android.record_audio', 'Android Integration', 'Record-audio permission', 'NOT_TESTED', 'Android permission state unavailable.');
      add('android.saf_grants', 'Android Integration', 'Persisted SAF grants', 'NOT_TESTED', 'Android SAF state unavailable.');
      add('security.backup', 'Security & Privacy', 'Android backup policy', 'NOT_TESTED', 'Android app flags unavailable.');
      add('security.cleartext', 'Security & Privacy', 'Cleartext network policy', 'NOT_TESTED', 'Android app flags unavailable.');
      add('build.debuggable', 'Build & Release', 'Debuggable build flag', 'NOT_TESTED', 'Android app flags unavailable.');
    }
    add('android.bridge_version', 'Android Integration', 'Native bridge API version',
      native && Number(native.version) >= 9 && typeof native.systemSnapshot === 'function' &&
        typeof native.playById === 'function' && typeof native.canPlayById === 'function' ? 'PASS' :
        (native && Number(native.version) > 0 ? 'WARNING' : 'NOT_TESTED'),
      native ? 'Bridge version=' + Number(native.version || 0) + '; stable SAF identity API=' +
        (typeof native.playById === 'function' && typeof native.canPlayById === 'function' ? 'available' : 'missing') +
        '; platform snapshot API=' + (typeof native.systemSnapshot === 'function' ? 'available' : 'missing') + '.' :
        'HanacNative wrapper is unavailable.');
    var nativeEvents = nativeTrace && Array.isArray(nativeTrace.events) ? nativeTrace.events : [];
    add('android.trace', 'Android Integration', 'Native metadata event trace', nativeEvents.length ? 'PASS' : 'NOT_TESTED',
      nativeEvents.length ? nativeEvents.length + ' bounded metadata events are available.' :
        'No native events were recorded in this session; this is not a failure.', { count: nativeEvents.length });

    // 7. Settings and persistence
    var storageOk = safe(function () { return typeof localStorage !== 'undefined' && Number.isFinite(localStorage.length); }, false);
    add('settings.storage', 'Settings & Persistence', 'localStorage access', storageOk ? 'PASS' : 'WARNING',
      storageOk ? 'localStorage is readable; no values were written.' : 'localStorage is unavailable or blocked.');
    add('settings.theme', 'Settings & Persistence', 'Theme state',
      app && ['oled', 'rams', 'nothing', 'amber', 'eink'].indexOf(app.theme) >= 0 ? 'PASS' : 'WARNING',
      'Current theme=' + (app && app.theme || 'unset') + '.', { theme: app && app.theme || null });
    add('settings.media_db', 'Settings & Persistence', 'Media persistence adapter', dbOk ? 'PASS' : 'WARNING',
      dbOk ? 'Media database adapter exists; no read/write was performed.' : 'Media database adapter unavailable.');

    // 8. Performance and stability
    var navEntry = safe(function () { var x = performance.getEntriesByType('navigation'); return x && x.length ? x[0] : null; }, null);
    var loadMs = navEntry && Number.isFinite(navEntry.loadEventEnd) ? Math.round(navEntry.loadEventEnd - navEntry.startTime) : null;
    add('performance.navigation_timing', 'Performance & Stability', 'Navigation timing',
      loadMs !== null && loadMs >= 0 ? 'PASS' : 'NOT_TESTED',
      loadMs !== null ? 'Page load event completed in ' + loadMs + ' ms.' : 'Navigation timing unavailable.',
      { loadMs: loadMs, readyState: safe(function () { return document.readyState; }, 'unknown') });
    var radioWatchdogAvailable = !!safe(function () { return window.AURA_RADIO && window.AURA_RADIO.S && window.AURA_RADIO.S.watchdogEnabled; }, false);
    var mainThreadWatchdogInstalled = nativeEvents.some(function (x) { return x && x.event === 'main_thread_watchdog_started'; });
    var rendererMonitorInstalled = nativeEvents.some(function (x) { return x && x.event === 'webview_renderer_monitor_installed'; });
    var mainThreadStalls = nativeEvents.filter(function (x) { return x && x.event === 'webview_main_thread_stall'; });
    var rendererExits = nativeEvents.filter(function (x) { return x && x.event === 'webview_renderer_gone'; });
    add('hang.web_playback_stall_monitor', 'Hang & Responsiveness', 'Web playback progress watchdog',
      !monitorTimerAvailable || !media ? 'NOT_TESTED' : 'PASS',
      !monitorTimerAvailable || !media ? 'Web timer or media element is unavailable; playback progress cannot be watched in this runtime.' :
        'Monitors currentTime progress only while file/stream playback is intended, media is ready, and no seek/end transition is active; threshold=8 seconds.',
      { enabled: monitorTimerAvailable && !!media, thresholdMs: 8000, currentTime: media ? Number(media.currentTime || 0) : null });
    var radioRecoveryEvents = monitorEvents.filter(function (x) {
      return x && x.category === 'RADIO' && x.code === 'RADIO_RECOVERY_EXHAUSTED';
    });
    var radioCurrentlyFailed = !!(radio && radio.failed);
    var radioRecoveryHistory = radioRecoveryEvents.slice(-5);
    add('hang.radio_stream_stall_monitor', 'Hang & Responsiveness', 'Radio stream recovery watchdog telemetry',
      !radioWatchdogAvailable ? 'NOT_TESTED' : (radioCurrentlyFailed || radioRecoveryEvents.length ? 'WARNING' : 'PASS'),
      !radioWatchdogAvailable ? 'Radio recovery watchdog telemetry is not exposed.' :
        (radioCurrentlyFailed ? 'Radio recovery is currently exhausted and requires user action.' :
          (radioRecoveryEvents.length ? 'One or more Radio recovery attempts were exhausted earlier in this app session; current failure state may have recovered.' :
            'Uses the existing Radio stream watchdog; this audit observes stall count, offline state and exhausted recovery without triggering reconnect.')),
      { enabled: radioWatchdogAvailable, stallCount: Number(radio && radio.stallCount || 0),
        lastStallAt: Number(radio && radio.lastStallAt || 0), attempt: Number(radio && radio.attempt || 0),
        offlineWait: !!(radio && radio.offlineWait), failed: radioCurrentlyFailed,
        recoveryExhaustedEvents: radioRecoveryEvents.length, recentRecoveryFailures: radioRecoveryHistory });
    add('hang.android_main_thread_watchdog', 'Hang & Responsiveness', 'Android Main Looper watchdog',
      !mainThreadWatchdogInstalled ? 'NOT_TESTED' : (mainThreadStalls.length ? 'WARNING' : 'PASS'),
      !mainThreadWatchdogInstalled ? 'Native foreground Main Looper watchdog has not reported installation in this app session.' :
        (mainThreadStalls.length ? mainThreadStalls.length + ' Main Looper stall event(s) recorded.' :
          'Foreground Main Looper heartbeat watchdog is installed; no stall event is present in the retained native trace.'),
      { installed: mainThreadWatchdogInstalled, recentStalls: mainThreadStalls.slice(-5) });
    add('hang.webview_renderer_monitor', 'Hang & Responsiveness', 'WebView renderer exit monitor',
      !rendererMonitorInstalled ? 'NOT_TESTED' : (rendererExits.length ? 'WARNING' : 'PASS'),
      !rendererMonitorInstalled ? 'WebView renderer lifecycle callback is not confirmed in the native trace.' :
        (rendererExits.length ? rendererExits.length + ' renderer exit event(s) recorded.' :
          'Renderer lifecycle callback is installed; no renderer exit is present in the retained native trace.'),
      { installed: rendererMonitorInstalled, recentExits: rendererExits.slice(-5) });

    add('performance.long_tasks', 'Performance & Stability', 'Main-thread long tasks',
      !uiMetrics.longTaskSupported ? 'NOT_TESTED' : (uiMetrics.longTaskCount ? 'WARNING' : 'PASS'),
      !uiMetrics.longTaskSupported ? 'Long-task PerformanceObserver is unavailable in this WebView.' :
        (uiMetrics.longTaskCount ? uiMetrics.longTaskCount + ' long task(s) observed; maximum=' +
          Math.round(uiMetrics.longTaskMaxMs) + ' ms, total=' + Math.round(uiMetrics.longTaskTotalMs) + ' ms.' :
          'No main-thread long tasks observed since the audit module loaded.'),
      { supported: uiMetrics.longTaskSupported, count: uiMetrics.longTaskCount,
        maxMs: Math.round(uiMetrics.longTaskMaxMs), totalMs: Math.round(uiMetrics.longTaskTotalMs) });
    var syncPerf = safe(function () {
      return window.hxPerf && typeof window.hxPerf.report === 'function' ? window.hxPerf.report() : null;
    }, null);
    var syncSlow = !!(syncPerf && Number(syncPerf.syncMaxMs || 0) > 50);
    add('performance.dsp_ui_sync', 'Performance & Stability', 'UI-side DSP sync cost',
      !syncPerf ? 'NOT_TESTED' : (syncSlow ? 'WARNING' : 'PASS'),
      !syncPerf ? 'UI sync timing telemetry is unavailable.' :
        'syncRuns=' + Number(syncPerf.syncRuns || 0) + ', average=' + Number(syncPerf.syncAvgMs || 0) +
          ' ms, max=' + Number(syncPerf.syncMaxMs || 0) + ' ms, coalesced=' + Number(syncPerf.merged || 0) + '.',
      syncPerf || { available: false });
    add('performance.layout_stability', 'Performance & Stability', 'Cumulative layout shift',
      !uiMetrics.layoutShiftSupported ? 'NOT_TESTED' :
        (uiMetrics.cumulativeLayoutShift > 0.25 ? 'FAIL' :
          (uiMetrics.cumulativeLayoutShift > 0.1 ? 'WARNING' : 'PASS')),
      !uiMetrics.layoutShiftSupported ? 'Layout Shift PerformanceObserver is unavailable in this WebView.' :
        'Cumulative layout shift=' + uiMetrics.cumulativeLayoutShift.toFixed(3) +
          ' from ' + uiMetrics.layoutShiftCount + ' shift event(s) since the audit module loaded.',
      { supported: uiMetrics.layoutShiftSupported, value: Number(uiMetrics.cumulativeLayoutShift.toFixed(4)),
        events: uiMetrics.layoutShiftCount, lastShiftMs: uiMetrics.lastLayoutShiftMs });
    add('stability.runtime_errors', 'Performance & Stability', 'Observed runtime errors',
      runtimeEvents.length ? 'WARNING' : 'PASS',
      runtimeEvents.length ? runtimeEvents.length + ' uncaught error/rejection events observed since audit module loaded.' :
        'No uncaught errors/rejections observed since audit module loaded.',
      { count: runtimeEvents.length, events: runtimeEvents.slice(-20) });
    var heap = safe(function () {
      var m = performance.memory;
      return m ? { usedBytes: m.usedJSHeapSize, totalBytes: m.totalJSHeapSize, limitBytes: m.jsHeapSizeLimit } : null;
    }, null);
    add('performance.heap', 'Performance & Stability', 'JavaScript heap telemetry', heap ? 'PASS' : 'NOT_TESTED',
      heap ? 'Heap telemetry is available; no arbitrary threshold was applied.' : 'performance.memory is not exposed by this runtime.',
      heap || { available: false });

    // 9. Security and privacy
    var csp = safe(function () { return document.querySelector('meta[http-equiv="Content-Security-Policy"]'); }, null);
    var cspText = csp ? String(csp.content || safe(function () { return csp.getAttribute('content'); }, '') || '') : '';
    var objectBlocked = /object-src\s+['"]?none['"]?/i.test(cspText);
    var unsafeEval = /'unsafe-eval'/i.test(cspText), unsafeInline = /'unsafe-inline'/i.test(cspText);
    add('security.csp', 'Security & Privacy', 'Content Security Policy',
      !cspText ? 'WARNING' : (objectBlocked && !unsafeEval && !unsafeInline ? 'PASS' : 'WARNING'),
      !cspText ? 'No CSP meta policy detected.' :
        'CSP present; object-src none=' + objectBlocked + ', unsafe-eval=' + unsafeEval + ', unsafe-inline=' + unsafeInline + '.',
      { present: !!cspText, objectSrcNone: objectBlocked, unsafeEval: unsafeEval, unsafeInline: unsafeInline });
    var scripts = all('script[src]');
    var remoteScripts = scripts.filter(function (s) {
      return safe(function () { return new URL(s.src, location.href).origin !== location.origin; }, true);
    });
    add('security.script_origins', 'Security & Privacy', 'External script origins',
      remoteScripts.length ? 'WARNING' : 'PASS',
      remoteScripts.length ? remoteScripts.length + ' external script resources are referenced.' : 'All script[src] resources are same-origin.',
      { inspected: scripts.length, external: remoteScripts.length });
    add('privacy.minimization', 'Security & Privacy', 'Audit data minimization', 'PASS',
      'Bounded metadata only; no PCM, microphone samples, or audio buffers are collected.',
      { runtimeEventLimit: MAX_EVENTS, nativeEventLimit: 160 });

    // 10. Build / CI / release
    var provenance = safe(function () { return window.HX_BUILD_PROVENANCE || null; }, null);
    add('build.provenance', 'Build & Release', 'Build provenance and CI', provenance ? 'PASS' : 'NOT_TESTED',
      provenance ? 'Build provenance metadata is embedded.' : 'CI cannot be inferred from an installed APK; inspect the exact repository commit and Actions run.');
    add('build.source_review', 'Build & Release', 'Whole-repository source review', 'NOT_TESTED',
      'APK runtime cannot inspect all Kotlin, JNI, C++, Rust, dependencies, tests, or workflow files.');

    var counts = { PASS: 0, WARNING: 0, FAIL: 0, NOT_TESTED: 0 };
    checks.forEach(function (x) { counts[x.status] = (counts[x.status] || 0) + 1; });
    var overall = counts.FAIL ? 'FAIL' : (counts.WARNING ? 'WARNING' : (counts.NOT_TESTED ? 'PARTIAL' : 'PASS'));
    var report = {
      product: 'HANAC-X Deep Audio & Full System Diagnostics',
      schemaVersion: 5,
      generatedAt: new Date().toISOString(),
      overall: overall,
      summary: { total: checks.length, pass: counts.PASS, warning: counts.WARNING, fail: counts.FAIL, notTested: counts.NOT_TESTED },
      coverage: ['Application & UI', 'UI Rendering & Experience', 'Music Library', 'Radio', 'Playback & Routing',
        'Oboe & Native Callback', 'DSP & Sound Lab', 'Android Integration', 'Settings & Persistence',
        'Performance & Stability', 'Hang & Responsiveness', 'Security & Privacy', 'Build & Release'],
      environment: {
        protocol: safe(function () { return location.protocol; }, 'unknown'),
        secureContext: safe(function () { return !!window.isSecureContext; }, false),
        online: safe(function () { return !!navigator.onLine; }, null),
        visibility: safe(function () { return document.visibilityState; }, 'unknown'),
        userAgent: safe(function () { return navigator.userAgent; }, 'unknown')
      },
      appRuntime: {
        currentTab: app && app.currentTab || null, sourceType: source, appPlaying: playing,
        libraryTrackCount: songs ? songs.length : null,
        radioFavorites: app && app.radio && Array.isArray(app.radio.favorites) ? app.radio.favorites.length : null,
        audioContext: ctx ? { state: ctx.state, sampleRate: ctx.sampleRate || null } : null,
        mediaElement: media ? { paused: !!media.paused, ended: !!media.ended, seeking: !!media.seeking,
          currentTime: Number(media.currentTime || 0), readyState: media.readyState, networkState: media.networkState,
          buffered: safe(function () { var a = []; for (var i = 0; i < media.buffered.length && i < 8; i++) a.push({ start: media.buffered.start(i), end: media.buffered.end(i) }); return a; }, []),
          seekable: safe(function () { var a = []; for (var i = 0; i < media.seekable.length && i < 8; i++) a.push({ start: media.seekable.start(i), end: media.seekable.end(i) }); return a; }, []),
          hasError: !!media.error } : null,
        mediaDiagnostics: safe(function () { return window.HANAC_AUDIO_DIAGNOSTICS && window.HANAC_AUDIO_DIAGNOSTICS.snapshot ?
          window.HANAC_AUDIO_DIAGNOSTICS.snapshot().slice(-30) : []; }, [])
      },
      android: android, nativeStatus: ns, nativeTrace: nativeTrace,
      oboeDiagnostics: oboe || null,
      uiExperience: {
        metricsWindowMs: Math.max(0, Math.round(safe(function () { return performance.now() - uiMetrics.startedAt; }, 0))),
        domNodes: domNodeCount || null,
        imageCount: imageElements.length, failedImages: failedImages.length, pendingImages: loadingImages.length,
        longTasks: { supported: uiMetrics.longTaskSupported, count: uiMetrics.longTaskCount,
          maxMs: Math.round(uiMetrics.longTaskMaxMs), totalMs: Math.round(uiMetrics.longTaskTotalMs) },
        layoutShift: { supported: uiMetrics.layoutShiftSupported, value: Number(uiMetrics.cumulativeLayoutShift.toFixed(4)),
          events: uiMetrics.layoutShiftCount },
        dspUiSync: syncPerf
      },
      diagnostics: diagnostics,
      passiveMonitor: { enabled: monitorTimerAvailable, ticks: monitorTicks, retainedEvents: monitorEvents.length,
        recentEvents: monitorEvents.slice(-60) },
      hangMonitors: {
        webPlayback: { enabled: monitorTimerAvailable, thresholdMs: 8000,
          lastAdvanceAt: mediaProgress.lastAdvanceAt || null, currentTime: mediaProgress.currentTime },
        radio: { enabled: !!safe(function () { return window.AURA_RADIO && window.AURA_RADIO.S && window.AURA_RADIO.S.watchdogEnabled; }, false),
          stallCount: Number(safe(function () { return window.AURA_RADIO.S.stallCount || 0; }, 0)),
          lastStallAt: Number(safe(function () { return window.AURA_RADIO.S.lastStallAt || 0; }, 0)),
          recoveryReason: String(safe(function () { return window.AURA_RADIO.S.lastRecoveryReason || ''; }, '')) },
        androidMainThread: { installed: nativeEvents.some(function (x) { return x && x.event === 'main_thread_watchdog_started'; }),
          stalls: nativeEvents.filter(function (x) { return x && x.event === 'webview_main_thread_stall'; }).slice(-10) },
        webViewRenderer: { installed: nativeEvents.some(function (x) { return x && x.event === 'webview_renderer_monitor_installed'; }),
          exits: nativeEvents.filter(function (x) { return x && x.event === 'webview_renderer_gone'; }).slice(-10) }
      },
      diagnosticSummary: { errors: diagnosticErrors, warnings: diagnosticWarnings,
        nativeEventsInspected: nativeEvents.length, passiveEventsInspected: monitorEvents.length,
        runtimeEventsInspected: runtimeEvents.length },
      runtimeEvents: runtimeEvents.slice(-20), checks: checks,
      limitations: [
        'Read-only: no playback start/stop/seek, folder scan, permission request, network probe, setting change, or DSP change.',
        'PASS verifies only the stated observable check; it does not prove audible output or end-to-end quality.',
        'Radio endpoint reachability and physical speaker/DAC/Bluetooth output require manual testing.',
        'Build/CI and full source review must be checked against the exact repository commit outside the APK.',
        'The passive monitor samples every 2.5 seconds while WebView timers are allowed to run; background timer throttling can create gaps.',
        'Web media stall detection requires active playback intent, a ready non-seeking media element, and 8 seconds without currentTime progress; it cannot prove audible output.',
        'Android Main Looper watchdog runs only while the activity is foreground-resumed and reports delay evidence, not a thread dump or definitive ANR diagnosis.',
        'WebView renderer exit is observable only when Android invokes onRenderProcessGone; this monitor records the event and does not automatically rebuild the WebView.',
        'Radio recovery already performs its own stream watchdog/reconnect; the new audit layer only records its stall/offline/exhausted evidence and does not initiate reconnects.',
        'JVM crash evidence covers uncaught Java/Kotlin exceptions only; native tombstones/SIGSEGV details are not readable by this app-level audit.',
        'Output-device inventory is not proof of the active physical route; audible output still requires a device listening test.',
        'No PCM, raw audio, microphone samples, file names, or file contents are collected.'
      ]
    };
    window.__HX_FULL_SYSTEM_AUDIT_REPORT = report;
    window.__HX_AUDIO_AUDIT_REPORT = report;
    renderReport(report);
    return report;
  }
  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function renderReport(report) {
    var summary = el('hx-audit-summary'), list = el('hx-audit-checks'), events = el('hx-audit-events'), full = el('hx-audit-report');
    var live = el('hx-audit-live');
    var s = report.summary;
    if (live) {
      var monitor = report.passiveMonitor || {};
      live.textContent = monitor.enabled
        ? 'AUTO MONITOR ACTIVE · samples=' + Number(monitor.ticks || 0) +
          ' · retained events=' + Number(monitor.retainedEvents || 0) +
          ' · Web playback / Radio / Android Main Looper / WebView renderer monitors · foreground/background timer limits apply'
        : 'AUTO MONITOR TIMER UNAVAILABLE · manual Snapshot only';
    }
    if (summary) {
      var overallKey = String(report.overall || 'PARTIAL').toLowerCase();
      var statCards = [
        { key: 'pass', label: 'PASS', value: Number(s.pass || 0) },
        { key: 'warning', label: 'WARNING', value: Number(s.warning || 0) },
        { key: 'fail', label: 'FAIL', value: Number(s.fail || 0) },
        { key: 'not-tested', label: 'NOT TESTED', value: Number(s.notTested || 0) }
      ];
      summary.innerHTML = '<div class="hx-audit-overview-head"><div><span class="micro-label" style="color:var(--text-secondary)">OVERALL SYSTEM STATUS</span>' +
        '<p class="text-xs mt-1" style="color:var(--text-secondary)">ตรวจ ' + Number(s.total || 0) + ' รายการ · ' +
        escapeHtml(report.generatedAt || '') + '</p></div><span class="hx-audit-status hx-audit-status--' +
        escapeHtml(overallKey) + '">' + escapeHtml(report.overall) + '</span></div>' +
        '<div class="hx-audit-summary-grid">' + statCards.map(function (item) {
          return '<div class="hx-audit-stat hx-audit-stat--' + item.key + '"><strong class="tnum">' +
            item.value + '</strong><span class="micro-label">' + item.label + '</span></div>';
        }).join('') + '</div>';
    }
    if (list) {
      var groups = Object.create(null);
      report.checks.forEach(function (x) { (groups[x.category] || (groups[x.category] = [])).push(x); });
      list.innerHTML = Object.keys(groups).map(function (cat) {
        return '<section class="hx-audit-group flex flex-col gap-2"><h5 class="micro-label font-semibold">' + escapeHtml(cat) + '</h5>' +
          groups[cat].map(function (x) {
            var statusKey = String(x.status || 'NOT_TESTED').toLowerCase().replace(/_/g, '-');
            return '<div class="hx-audit-check aura-subsurface p-3 flex items-start justify-between gap-3"><div class="min-w-0 flex-1">' +
              '<strong class="text-xs">' + escapeHtml(x.name) + '</strong><p class="micro-label mt-1" style="color:var(--text-secondary)">' +
              escapeHtml(x.detail) + '</p></div><span class="hx-audit-status hx-audit-status--' + escapeHtml(statusKey) +
              ' tnum micro-label shrink-0">' + escapeHtml(x.status) + '</span></div>';
          }).join('') + '</section>';
      }).join('');
    }
    if (events) {
      var lines = (report.diagnostics || []).slice(-60).map(function (x) {
        var at = x.time ? x.time : new Date(Number(x.timeMs || 0)).toISOString();
        return at + ' [' + String(x.severity || 'INFO') + '] [' + String(x.category || 'NATIVE') + '] ' +
          String(x.code || x.event || '') + ' ' + String(x.detail || '').slice(0, 300) +
          ' mode=' + String(x.mode || '') + ' playing=' + String(!!x.playing);
      });
      events.textContent = lines.length ? lines.join('\n') : 'No runtime/native events observed in this session.';
    }
    if (full) full.textContent = JSON.stringify(report, null, 2);
  }
  window.hxRunFullSystemAudit = runAudit;
  window.hxCopyFullSystemAudit = function () {
    // A one-tap copy always refreshes the snapshot instead of copying a stale report.
    var report = runAudit(), value = JSON.stringify(report, null, 2);
    var fallback = function () {
      var box = document.createElement('textarea');
      box.value = value; box.style.position = 'fixed'; box.style.opacity = '0';
      document.body.appendChild(box); box.select();
      try { document.execCommand('copy'); } catch (_) {}
      box.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(value).catch(fallback);
    else fallback();
  };
  window.hxRunAudioSystemAudit = window.hxRunFullSystemAudit;
  window.hxCopyAudioSystemAudit = window.hxCopyFullSystemAudit;
})();