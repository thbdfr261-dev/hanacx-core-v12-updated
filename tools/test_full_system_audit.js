const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../app/src/main/assets/js/features/full-system-audit.js'), 'utf8');

function fixture(options) {
  options = options || {};
  const listeners = {};
  let fakeNow = Number(options.now || 100000);
  const ClockDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [fakeNow])); }
    static now() { return fakeNow; }
  };
  const system = {
    available: true, sdkInt: 35, targetSdk: 34, versionName: '1.0.0', versionCode: 1,
    webViewAvailable: true, webViewPackage: 'com.google.android.webview', webViewVersionName: '149.0.7827.5', webViewVersionCode: 782705,
    notificationPermissionGranted: true, recordAudioPermissionGranted: false,
    folderGrantCount: 2, persistedReadGrantCount: 2, allowBackupEnabled: false,
    cleartextTrafficAllowed: true, debuggableBuild: true,
    processExitHistoryAvailable: options.processExitHistoryAvailable !== false,
    processExitHistory: options.processExitHistory || []
  };
  const native = {
    available: true, version: 9,
    status: function () { return { mode: options.nativeMode || 'WEB', playing: options.nativePlaying !== false, error: '',
      rate: 48000, underruns: options.underruns || 0, bitPerfect: options.bitPerfect === true,
      bitPerfectRequested: options.bitPerfectRequested === true,
      bitPerfectFallbackReason: options.bitPerfectFallbackReason || '', resampled: false,
      exclusive: false, dac: 'test DAC', srcBits: 24, decodeBits: 24, depthTruncated: false,
      deviceLost: options.deviceLost === true, decoderAlive: options.decoderAlive === true,
      outputOpen: options.outputOpen === true, pendingSeek: options.pendingSeek === true,
      errorCode: options.errorCode || '', oboeDiagnostics: options.oboeDiagnostics || null }; },
    auditReport: function () { return { events: options.nativeEvents || [] }; },
    systemSnapshot: function () { return system; },
    playById: options.noStableId ? undefined : function () { return false; },
    canPlayById: options.noStableId ? undefined : function () { return false; },
    setDsp: function () { return true; },
    library: function () { return []; }, folders: function () { return []; },
    rescan: function () {}, pickFolder: function () {}, dspMeters: function () { return options.meters || []; }
  };
  const elements = {
    'app-viewport': {},
    'hx-audit-summary': { innerHTML: '', textContent: '' },
    'hx-audit-checks': { innerHTML: '', textContent: '' },
    'hx-audit-events': { innerHTML: '', textContent: '' },
    'hx-audit-report': { innerHTML: '', textContent: '' },
    'hx-audit-live': { innerHTML: '', textContent: '' }
  };
  const doc = {
    readyState: 'complete', visibilityState: 'visible', documentElement: { lang: 'th' },
    addEventListener: function (name, fn) { listeners['document:' + name] = fn; },
    getElementById: function (id) { return elements[id] || null; },
    querySelectorAll: function (selector) {
      if (selector === '#main-nav button') return [
        { id: 'nav-library' }, { id: 'nav-radio' }, { id: 'nav-dsp' }, { id: 'nav-settings' }
      ];
      return [];
    },
    querySelector: function (selector) {
      return selector.indexOf('Content-Security-Policy') >= 0 ?
        { content: "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; object-src 'none'; base-uri 'self'" } : null;
    },
    createElement: function () { return { style: {}, select: function () {}, remove: function () {} }; },
    body: { appendChild: function () {} }, execCommand: function () { return true; }
  };
  const window = {
    HanacNative: options.noBridge ? null : native,
    AURA_MEDIA_DB: { get: function () {}, put: function () {} },
    AURA_RADIO: { S: options.radioState || { watchdogEnabled: true, stallCount: 0, lastStallAt: 0,
      lastRecoveryReason: '', attempt: 0, offlineWait: false, failed: false } },
    HANACX_BRIDGE: { mode: options.backendMode || 'demo', dispatch: function () {} },
    isSecureContext: true, addEventListener: function (name, fn) { listeners[name] = fn; },
    setInterval: function (fn) { listeners.monitor = fn; return 1; },
    switchTab: function () {}, renderSettingsTab: function () {}, renderLibraryTab: function () {},
    renderRadioTab: function () {}, fetchGlobalRadioStations: function () {}, playRadioStation: function () {},
    updateLibrarySearch: function () {}, refreshLibraryTrackUi: function () {},
    onRadioSearchInput: function () {}, updateSoundLabMode: function () {},
    importNativeLibrary: function () {}
  };
  const app = {
    currentTab: 'library', sourceType: options.sourceType || 'file', isPlaying: true, isScanned: true,
    songs: [{ title: 'sample' }], radio: { favorites: [] }, theme: 'oled',
    dsp: { eq10: [0,0,0,0,0,0,0,0,0,0] }
  };
  const hxAudio = {
    ctx: { state: 'running', sampleRate: 48000 },
    audioEl: { paused: options.paused === true, ended: false, currentTime: Number(options.currentTime || 12),
      src: options.mediaSrc === undefined ? 'file:///sample.mp3' : options.mediaSrc,
      currentSrc: options.mediaSrc === undefined ? 'file:///sample.mp3' : options.mediaSrc,
      readyState: options.readyState === undefined ? 4 : options.readyState,
      networkState: options.networkState === undefined ? 1 : options.networkState,
      seeking: options.seeking === true, duration: 240, error: options.mediaError || null },
    syncDsp: function () {}
  };
  const storage = { length: 1, writes: 0, setItem: function () { this.writes++; } };
  const context = {
    window: window, document: doc, state: app, hxAudio: hxAudio,
    navigator: { onLine: true, userAgent: 'test-agent', clipboard: null },
    location: { href: 'https://appassets.androidplatform.net/assets/index.html', protocol: 'https:' },
    performance: { getEntriesByType: function () { return [{ loadEventEnd: 120, startTime: 0 }]; } },
    localStorage: storage, URL: URL, Date: ClockDate, Number: Number, String: String,
    Array: Array, Object: Object, Math: Math, JSON: JSON, isFinite: isFinite
  };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'full-system-audit.js' });
  return { context: context, listeners: listeners, storage: storage, options: options, system: system,
    advance: function (ms) { fakeNow += ms; } };
}

const f = fixture();
const report = f.context.window.hxRunFullSystemAudit();
assert.equal(report.product, 'HANAC-X Deep Audio & Full System Diagnostics');
assert.equal(report.schemaVersion, 5);
assert.ok(report.checks.length >= 30, 'must inspect many individual checks');
assert.equal(report.coverage.length, 13);
assert.equal(report.checks.find(x => x.id === 'ui.library_incremental_updates').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'ui.radio_incremental_search').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'ui.soundlab_scoped_modes').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'ui.horizontal_overflow').status, 'NOT_TESTED',
  'missing viewport sizing APIs must not be converted into a false pass');
assert.ok(report.uiExperience && Object.prototype.hasOwnProperty.call(report.uiExperience, 'longTasks'),
  'deep report must include passive UI rendering and stability metrics');
assert.equal(report.passiveMonitor.enabled, true, 'passive monitor must be available for one-tap evidence collection');
assert.ok(f.context.document.getElementById('hx-audit-summary').innerHTML.includes('hx-audit-summary-grid') &&
  f.context.document.getElementById('hx-audit-summary').innerHTML.includes('PASS'),
  'audit results must render scannable summary counters');
assert.ok(f.context.document.getElementById('hx-audit-checks').innerHTML.includes('hx-audit-status--') &&
  f.context.document.getElementById('hx-audit-checks').innerHTML.includes('hx-audit-check'),
  'each diagnostic check must render a visible semantic status badge');
assert.equal(report.checks.find(x => x.id === 'native.oboe_callback_integrity').status, 'NOT_TESTED',
  'inactive Native playback must not be reported as callback-tested');
assert.equal(report.checks.find(x => x.id === 'playback.web_media').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'playback.native_route').status, 'NOT_TESTED',
  'inactive Native output must not be reported as a tested route');
assert.equal(report.checks.find(x => x.id === 'hang.web_playback_stall_monitor').status, 'PASS',
  'Web playback progress monitor should be enabled when a media element is observable');
assert.equal(report.checks.find(x => x.id === 'hang.radio_stream_stall_monitor').status, 'PASS',
  'Radio watchdog telemetry should be exposed in the runtime');
assert.equal(report.checks.find(x => x.id === 'hang.android_main_thread_watchdog').status, 'NOT_TESTED',
  'native Main Looper watchdog must not claim installation without native evidence');
assert.equal(report.checks.find(x => x.id === 'hang.webview_renderer_monitor').status, 'NOT_TESTED',
  'WebView renderer monitor must not claim installation without native evidence');

const webStall = fixture();
webStall.context.window.hxRunFullSystemAudit();
for (let i = 0; i < 5; i++) {
  webStall.advance(2500);
  webStall.listeners.monitor();
}
const webStallReport = webStall.context.window.hxRunFullSystemAudit();
assert.ok(webStallReport.passiveMonitor.recentEvents.some(x => x.code === 'WEB_PLAYBACK_STALLED'),
  'stationary currentTime during active ready playback must be reported as a Web playback stall');

// HAVE_CURRENT_DATA (readyState=2) is not automatically buffering: a stalled live
// stream with a current frame must still be eligible for the playback-stall detector.
const liveCurrentData = fixture({ sourceType: 'stream', readyState: 2 });
liveCurrentData.context.window.hxRunFullSystemAudit();
for (let i = 0; i < 5; i++) {
  liveCurrentData.advance(2500);
  liveCurrentData.listeners.monitor();
}
const liveCurrentDataReport = liveCurrentData.context.window.hxRunFullSystemAudit();
assert.ok(liveCurrentDataReport.passiveMonitor.recentEvents.some(x => x.code === 'WEB_PLAYBACK_STALLED'),
  'stalled live media at HAVE_CURRENT_DATA must not be hidden by a false buffering classification');
assert.ok(!liveCurrentDataReport.passiveMonitor.recentEvents.some(x => x.code === 'WEB_MEDIA_BUFFERING_TIMEOUT'),
  'HAVE_CURRENT_DATA alone must not produce a buffering timeout');

const missingSource = fixture({ mediaSrc: '' });
missingSource.context.window.hxRunFullSystemAudit();
for (let i = 0; i < 5; i++) {
  missingSource.advance(2500);
  missingSource.listeners.monitor();
}
const missingSourceReport = missingSource.context.window.hxRunFullSystemAudit();
assert.ok(!missingSourceReport.passiveMonitor.recentEvents.some(x => x.code === 'WEB_PLAYBACK_STALLED'),
  'an empty media source must not be reported as a playback stall');

// Paused and actively-seeking media are not stationary-playback stalls.
const pausedMedia = fixture({ paused: true });
pausedMedia.context.window.hxRunFullSystemAudit();
for (let i = 0; i < 5; i++) {
  pausedMedia.advance(2500);
  pausedMedia.listeners.monitor();
}
const pausedMediaReport = pausedMedia.context.window.hxRunFullSystemAudit();
assert.ok(!pausedMediaReport.passiveMonitor.recentEvents.some(x => x.code === 'WEB_PLAYBACK_STALLED'),
  'paused media must not be classified as a playback-progress stall');

const seekingMedia = fixture({ seeking: true });
seekingMedia.context.window.hxRunFullSystemAudit();
for (let i = 0; i < 5; i++) {
  seekingMedia.advance(2500);
  seekingMedia.listeners.monitor();
}
const seekingMediaReport = seekingMedia.context.window.hxRunFullSystemAudit();
assert.ok(!seekingMediaReport.passiveMonitor.recentEvents.some(x => x.code === 'WEB_PLAYBACK_STALLED'),
  'a media element in a seek transition must not be classified as stalled');

// If the previous source already stalled, the new source must get its own stall event.
const sourceSwitched = fixture();
sourceSwitched.context.window.hxRunFullSystemAudit();
for (let i = 0; i < 5; i++) {
  sourceSwitched.advance(2500);
  sourceSwitched.listeners.monitor();
}
sourceSwitched.context.hxAudio.audioEl.src = 'file:///next-track.mp3';
sourceSwitched.context.hxAudio.audioEl.currentSrc = 'file:///next-track.mp3';
sourceSwitched.context.hxAudio.audioEl.currentTime = 0;
sourceSwitched.advance(2500);
sourceSwitched.listeners.monitor();
for (let i = 0; i < 5; i++) {
  sourceSwitched.advance(2500);
  sourceSwitched.listeners.monitor();
}
const sourceSwitchedReport = sourceSwitched.context.window.hxRunFullSystemAudit();
assert.ok(sourceSwitchedReport.passiveMonitor.recentEvents.filter(x => x.code === 'WEB_PLAYBACK_STALLED').length >= 2,
  'a new source must not inherit the prior source stall latch');

// Not-yet-ready media should be reported as buffering, not as a stationary ready-media stall.
const bufferingMedia = fixture({ readyState: 1 });
bufferingMedia.context.window.hxRunFullSystemAudit();
for (let i = 0; i < 6; i++) {
  bufferingMedia.advance(2500);
  bufferingMedia.listeners.monitor();
}
const bufferingReport = bufferingMedia.context.window.hxRunFullSystemAudit();
assert.ok(bufferingReport.passiveMonitor.recentEvents.some(x => x.code === 'WEB_MEDIA_BUFFERING_TIMEOUT'),
  'media below HAVE_CURRENT_DATA for 12 seconds must report a buffering timeout');
assert.ok(!bufferingReport.passiveMonitor.recentEvents.some(x => x.code === 'WEB_PLAYBACK_STALLED'),
  'media below HAVE_CURRENT_DATA must not also be classified as a ready-media stall');

// Background timer throttling must not be counted as playback or Native callback stall time.
const backgrounded = fixture();
backgrounded.context.window.hxRunFullSystemAudit();
backgrounded.context.document.hidden = true;
backgrounded.listeners['document:visibilitychange']();
backgrounded.advance(30000);
backgrounded.listeners.monitor();
backgrounded.context.document.hidden = false;
backgrounded.listeners['document:visibilitychange']();
for (let i = 0; i < 3; i++) {
  backgrounded.advance(2500);
  backgrounded.listeners.monitor();
}
const foregroundReport = backgrounded.context.window.hxRunFullSystemAudit();
assert.ok(!foregroundReport.passiveMonitor.recentEvents.some(x => x.code === 'WEB_PLAYBACK_STALLED'),
  'background timer throttling must reset the Web playback stall baseline on foreground return');
assert.ok(!foregroundReport.passiveMonitor.recentEvents.some(x => x.code === 'OBOE_CALLBACK_STALLED'),
  'background timer throttling must reset Native callback comparison baselines');

// Exercise the Native branch explicitly: callbacks advance normally after foreground
// return, so the 30-second background gap must not trigger a false callback-stall event.
const nativeBackgrounded = fixture({ nativeMode: 'NATIVE', outputOpen: true, decoderAlive: true,
  oboeDiagnostics: { callbacks: 10, callbackFrames: 1920 } });
nativeBackgrounded.context.window.hxRunFullSystemAudit();
nativeBackgrounded.listeners.monitor();
nativeBackgrounded.context.document.hidden = true;
nativeBackgrounded.listeners['document:visibilitychange']();
nativeBackgrounded.advance(30000);
nativeBackgrounded.listeners.monitor();
nativeBackgrounded.context.document.hidden = false;
nativeBackgrounded.listeners['document:visibilitychange']();
for (let i = 0; i < 4; i++) {
  nativeBackgrounded.options.oboeDiagnostics.callbacks++;
  nativeBackgrounded.advance(2500);
  nativeBackgrounded.listeners.monitor();
}
const nativeForegroundReport = nativeBackgrounded.context.window.hxRunFullSystemAudit();
assert.ok(!nativeForegroundReport.passiveMonitor.recentEvents.some(x => x.code === 'OBOE_CALLBACK_STALLED'),
  'advancing Native callbacks after foreground return must not report the background interval as a stall');

const radioStall = fixture({ sourceType: 'stream', radioState: {
  watchdogEnabled: true, stallCount: 2, lastStallAt: 99900, lastRecoveryReason: 'stall',
  attempt: 1, offlineWait: false, failed: false
} });
const radioStallReport = radioStall.context.window.hxRunFullSystemAudit();
assert.ok(radioStallReport.passiveMonitor.recentEvents.some(x => x.code === 'RADIO_STREAM_STALL'),
  'Radio recovery stall evidence must be copied into passive audit events');

const nativeWatchdogs = fixture({ nativeEvents: [
  { event: 'main_thread_watchdog_started', severity: 'INFO' },
  { event: 'webview_renderer_monitor_installed', severity: 'INFO' }
] });
const nativeWatchdogReport = nativeWatchdogs.context.window.hxRunFullSystemAudit();
assert.equal(nativeWatchdogReport.checks.find(x => x.id === 'hang.android_main_thread_watchdog').status, 'PASS');
assert.equal(nativeWatchdogReport.checks.find(x => x.id === 'hang.webview_renderer_monitor').status, 'PASS');

const requestedBitPerfectFallback = fixture({ nativeMode: 'NATIVE', bitPerfectRequested: true, bitPerfect: false })
  .context.window.hxRunFullSystemAudit();
assert.equal(requestedBitPerfectFallback.checks.find(x => x.id === 'playback.native_route').status, 'WARNING',
  'a requested but inactive bit-perfect route must be visible instead of silently passing');
const diagnosedBitPerfectFallback = fixture({ nativeMode: 'NATIVE', bitPerfectRequested: true,
  bitPerfect: false, bitPerfectFallbackReason: 'DAC exposes no compatible bit-perfect mixer format' })
  .context.window.hxRunFullSystemAudit();
assert.equal(diagnosedBitPerfectFallback.checks.find(x => x.id === 'playback.native_route')
  .evidence.bitPerfectFallbackReason, 'DAC exposes no compatible bit-perfect mixer format',
  'native audit must preserve the actual bit-perfect fallback reason when available');
const cleanNativeRoute = fixture({ nativeMode: 'NATIVE' }).context.window.hxRunFullSystemAudit();
assert.equal(cleanNativeRoute.checks.find(x => x.id === 'playback.native_route').status, 'PASS');
const nativeUnderruns = fixture({ nativeMode: 'NATIVE', underruns: 3 }).context.window.hxRunFullSystemAudit();
assert.equal(nativeUnderruns.checks.find(x => x.id === 'playback.native_route').status, 'WARNING');
const cleanOboe = fixture({ nativeMode: 'NATIVE', outputOpen: true, decoderAlive: true,
  oboeDiagnostics: { telemetryAvailable: true, callbacks: 120, callbackFrames: 23040,
    callbackOverruns: 0, oversizedCallbacks: 0, invalidCallbacks: 0, callbackExceptions: 0,
    safetySilenceFrames: 0, lastCallbackUs: 180, maxCallbackUs: 420,
    openResult: 0, startResult: 0, openFailures: 0, exclusiveFallbacks: 0, formatFallbacks: 0,
    bufferFrames: 768, bufferCapacityFrames: 1024, framesPerBurst: 192 } })
  .context.window.hxRunFullSystemAudit();
assert.equal(cleanOboe.checks.find(x => x.id === 'native.oboe_callback_integrity').status, 'PASS');
assert.equal(cleanOboe.checks.find(x => x.id === 'native.stream_open_health').status, 'PASS');
assert.equal(cleanOboe.checks.find(x => x.id === 'native.decoder_lifecycle').status, 'PASS');
assert.equal(cleanOboe.checks.find(x => x.id === 'native.oboe_hardware_xruns').status, 'NOT_TESTED',
  'hardware XRun telemetry must remain NOT_TESTED when the device does not expose it');
const hardwareXruns = fixture({ nativeMode: 'NATIVE', outputOpen: true, decoderAlive: true,
  oboeDiagnostics: { telemetryAvailable: true, callbacks: 100, xrunSupported: true, xrunCount: 4,
    xrunResult: 0, actualSampleRate: 48000, actualChannelCount: 2,
    streamLifecycleStateCode: 2, currentBufferFrames: 768 } }).context.window.hxRunFullSystemAudit();
assert.equal(hardwareXruns.checks.find(x => x.id === 'native.oboe_hardware_xruns').status, 'WARNING',
  'hardware XRuns must be distinguished from PCM ring underruns');
const brokenOboe = fixture({ nativeMode: 'NATIVE', outputOpen: true, decoderAlive: true,
  oboeDiagnostics: { telemetryAvailable: true, callbacks: 120, callbackExceptions: 1,
    oversizedCallbacks: 0, callbackOverruns: 0, invalidCallbacks: 0, safetySilenceFrames: 96 } })
  .context.window.hxRunFullSystemAudit();
assert.equal(brokenOboe.checks.find(x => x.id === 'native.oboe_callback_integrity').status, 'FAIL',
  'caught callback exceptions must be surfaced as a Native callback failure');
const passive = fixture({ nativeMode: 'NATIVE', outputOpen: true, decoderAlive: true,
  oboeDiagnostics: { telemetryAvailable: true, callbacks: 50, callbackFrames: 9600,
    callbackOverruns: 0, oversizedCallbacks: 0, invalidCallbacks: 0, callbackExceptions: 0,
    safetySilenceFrames: 0, xrunSupported: true, xrunCount: 0 } });
passive.listeners.monitor();
passive.options.underruns = 1;
passive.listeners.monitor();
passive.options.oboeDiagnostics.xrunCount = 2;
passive.listeners.monitor();
const passiveReport = passive.context.window.hxRunFullSystemAudit();
assert.ok(passiveReport.passiveMonitor.recentEvents.some(x => x.code === 'PCM_RING_UNDERRUN'),
  'passive monitor must capture PCM ring counter increases without issuing transport commands');
assert.ok(passiveReport.passiveMonitor.recentEvents.some(x => x.code === 'OBOE_HARDWARE_XRUN'),
  'passive monitor must separately capture hardware XRun counter increases');

// Keep the transport-health monitor clean here so this case isolates the injected
// native diagnostic event instead of also generating synthetic missing-output/decoder errors.
const nativeErrorAudit = fixture({ nativeMode: 'NATIVE', nativePlaying: false, decoderAlive: false, outputOpen: false,
  errorCode: 'OBOE_OPEN_FAILED', nativeEvents: [
    { timeMs: 1000, event: 'decoder_error', category: 'DECODER', severity: 'ERROR',
      code: 'OBOE_OPEN_FAILED', detail: 'cannot open audio output', mode: 'NATIVE', playing: false },
    { timeMs: 1100, event: 'bitperfect_route_fallback', category: 'OBOE_ROUTE', severity: 'WARNING',
      detail: 'actual route differs from request', mode: 'NATIVE', playing: false }
  ] }).context.window.hxRunFullSystemAudit();
assert.equal(nativeErrorAudit.checks.find(x => x.id === 'native.error_inspector').status, 'FAIL',
  'native error inspector must surface classified native errors');
assert.equal(nativeErrorAudit.diagnosticSummary.errors, 1);
assert.equal(nativeErrorAudit.diagnosticSummary.warnings, 1);
assert.equal(nativeErrorAudit.diagnostics[0].code, 'OBOE_OPEN_FAILED');
assert.equal(nativeErrorAudit.checks.find(x => x.id === 'native.error_inspector').evidence.decoderAlive, false);

// Radio/passive diagnostics remain visible in the global summary but must not
// cause a false failure in the Native-only error inspector.
const radioOnlyFixture = fixture({ sourceType: 'stream', mediaError: { code: 2 },
  radioState: {
    watchdogEnabled: true, stallCount: 0, lastStallAt: 0, lastRecoveryReason: 'error',
    attempt: 2, offlineWait: false, failed: true
  } });
const radioOnlyErrorAudit = radioOnlyFixture.context.window.hxRunFullSystemAudit();
const radioOnlyNativeCheck = radioOnlyErrorAudit.checks.find(x => x.id === 'native.error_inspector');
assert.equal(radioOnlyNativeCheck.status, 'PASS',
  'Radio recovery errors must not be misclassified as Native trace errors');
assert.equal(radioOnlyNativeCheck.evidence.errors, 0);
assert.equal(radioOnlyNativeCheck.evidence.warnings, 0);
assert.ok(radioOnlyErrorAudit.diagnosticSummary.errors >= 1,
  'global diagnostic summary must continue to include the Radio recovery error and any related Web media error evidence');
assert.ok(radioOnlyErrorAudit.diagnostics.some(x =>
  x.category === 'RADIO' && x.code === 'RADIO_RECOVERY_EXHAUSTED' && x.severity === 'ERROR'),
  'Radio recovery error must remain visible in global diagnostics');
const radioMonitorCheck = radioOnlyErrorAudit.checks.find(x => x.id === 'hang.radio_stream_stall_monitor');
assert.equal(radioMonitorCheck.status, 'WARNING',
  'exhausted Radio recovery must be visible in the Radio monitor check');
assert.equal(radioMonitorCheck.evidence.recoveryExhaustedEvents, 1);
assert.equal(radioMonitorCheck.evidence.recentRecoveryFailures[0].evidence.mediaErrorCode, 2,
  'Radio recovery event must preserve the numeric HTMLMediaElement error code');
const recoveredRadio = fixture({ sourceType: 'stream', radioState: {
  watchdogEnabled: true, stallCount: 0, lastStallAt: 0, lastRecoveryReason: 'error',
  attempt: 2, offlineWait: false, failed: true
} });
recoveredRadio.context.window.hxRunFullSystemAudit(); // retain the exhausted-recovery event
recoveredRadio.context.window.AURA_RADIO.S.failed = false;
recoveredRadio.context.window.AURA_RADIO.S.attempt = 0;
const recoveredRadioReport = recoveredRadio.context.window.hxRunFullSystemAudit();
const recoveredRadioCheck = recoveredRadioReport.checks.find(x => x.id === 'hang.radio_stream_stall_monitor');
assert.equal(recoveredRadioCheck.status, 'WARNING',
  'a prior exhausted recovery event must remain visible after the current failed flag resets');
assert.equal(recoveredRadioCheck.evidence.failed, false);
assert.equal(recoveredRadioCheck.evidence.recoveryExhaustedEvents, 1);
const noNativeTrace = fixture({ noBridge: true }).context.window.hxRunFullSystemAudit();
assert.equal(noNativeTrace.checks.find(x => x.id === 'native.error_inspector').status, 'NOT_TESTED',
  'missing native trace must not be reported as a clean diagnostic pass');
assert.equal(report.checks.find(x => x.id === 'dsp.execution_path').status, 'WARNING',
  'demo backend must never be represented as real song-PCM DSP processing');
assert.equal(report.checks.find(x => x.id === 'dsp.execution_path').evidence.pcmProcessingVerified, false);
const emptyNativeMeters = fixture({ nativeMode: 'NATIVE', meters: Array(10).fill(-200) })
  .context.window.hxRunFullSystemAudit();
assert.equal(emptyNativeMeters.checks.find(x => x.id === 'dsp.native_meters').status, 'NOT_TESTED',
  'a correctly sized array of -200 sentinels must not be reported as live native DSP meter data');
const liveNativeMeters = fixture({ nativeMode: 'NATIVE', meters: [-18, -20, 0, 0, 0, -14, -13, -12] })
  .context.window.hxRunFullSystemAudit();
assert.equal(liveNativeMeters.checks.find(x => x.id === 'dsp.native_meters').status, 'PASS');
const wasmAudit = fixture({ backendMode: 'wasm' }).context.window.hxRunFullSystemAudit();
assert.equal(wasmAudit.checks.find(x => x.id === 'dsp.execution_path').status, 'WARNING',
  'synthetic WASM worker heartbeat must not be represented as processed song PCM');
const nativeSelectedAudit = fixture({ backendMode: 'native' }).context.window.hxRunFullSystemAudit();
assert.equal(nativeSelectedAudit.checks.find(x => x.id === 'dsp.execution_path').status, 'NOT_TESTED',
  'native backend selection without active native playback is not runtime proof');
const nativePlayingWithDemoWebAdapter = fixture({ backendMode: 'demo', nativeMode: 'NATIVE' }).context.window.hxRunFullSystemAudit();
const nativeDspEvidence = nativePlayingWithDemoWebAdapter.checks.find(x => x.id === 'dsp.execution_path');
assert.equal(nativeDspEvidence.status, 'NOT_TESTED',
  'active Native playback with a reachable Native DSP control bridge must not be mislabeled as Web Demo DSP');
assert.equal(nativeDspEvidence.evidence.nativeDspControlPathAvailable, true);
assert.equal(nativeDspEvidence.evidence.webBackendSynthetic, true);
assert.equal(nativeDspEvidence.evidence.pcmProcessingVerified, false,
  'bridge reachability must not be represented as proof of processed PCM');

const nativeCrashHistory = fixture({ processExitHistory: [
  { reason: 5, reasonName: 'NATIVE_CRASH', status: 11, timestampMs: 1760000000000,
    processName: 'com.hanacx.player', importance: 100, pssKb: 120000, rssKb: 150000, traceAvailable: true }
] }).context.window.hxRunFullSystemAudit();
assert.equal(nativeCrashHistory.checks.find(x => x.id === 'stability.process_exit_history').status, 'FAIL',
  'Android native crash exit records must be surfaced as a process failure');
assert.equal(nativeCrashHistory.checks.find(x => x.id === 'stability.process_exit_history').evidence.entries[0].traceAvailable, true);
const noExitHistoryApi = fixture({ processExitHistoryAvailable: false })
  .context.window.hxRunFullSystemAudit();
assert.equal(noExitHistoryApi.checks.find(x => x.id === 'stability.process_exit_history').status, 'NOT_TESTED',
  'process exit history must not pass when the OS API is unavailable');

assert.equal(report.checks.find(x => x.id === 'android.snapshot').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'android.webview_version').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'android.bridge_version').status, 'PASS');
assert.match(report.checks.find(x => x.id === 'android.bridge_version').detail, /stable SAF identity API=available/);
const noStableId = fixture({ noStableId: true }).context.window.hxRunFullSystemAudit();
assert.equal(noStableId.checks.find(x => x.id === 'android.bridge_version').status, 'WARNING',
  'bridge v9 without stable-ID methods must not be reported as fully ready');
assert.ok(report.checks.find(x => x.id === 'android.webview_version').detail.includes('149.0.7827.5'));
assert.equal(report.checks.find(x => x.id === 'security.backup').status, 'PASS');
assert.ok(Array.isArray(report.checks.find(x => x.id === 'ui.button_names').evidence.unnamedButtons),
  'accessibility warning must identify the unnamed controls for follow-up');
assert.ok(Array.isArray(report.appRuntime.mediaDiagnostics), 'audit must include bounded media seek diagnostics');
assert.equal(report.checks.find(x => x.id === 'security.cleartext').status, 'WARNING');
assert.equal(report.checks.find(x => x.id === 'build.provenance').status, 'NOT_TESTED');
assert.equal(f.storage.writes, 0, 'audit must not write settings');
assert.equal(report.summary.total, report.checks.length);
assert.equal(report.summary.warning, report.checks.filter(x => x.status === 'WARNING').length);

const noBridge = fixture({ noBridge: true }).context.window.hxRunFullSystemAudit();
assert.equal(noBridge.checks.find(x => x.id === 'android.snapshot').status, 'NOT_TESTED');
assert.equal(noBridge.checks.find(x => x.id === 'android.webview_version').status, 'NOT_TESTED');
assert.equal(noBridge.checks.find(x => x.id === 'android.bridge_version').status, 'NOT_TESTED');
assert.equal(noBridge.checks.find(x => x.id === 'build.source_review').status, 'NOT_TESTED');

f.listeners.error({ message: 'synthetic test failure', filename: 'test.js' });
const errorReport = f.context.window.hxRunFullSystemAudit();
assert.equal(errorReport.checks.find(x => x.id === 'stability.runtime_errors').status, 'WARNING');
assert.match(errorReport.checks.find(x => x.id === 'stability.runtime_errors').detail, /1 uncaught/);

// Static cross-layer wiring checks: these run in CI, not inside the installed APK.
const root = path.resolve(__dirname, '..');
function readRepoFile(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}
const indexHtml = readRepoFile('app/src/main/assets/index.html');
const settingsJs = readRepoFile('app/src/main/assets/js/core/tab-settings.js');
const libraryJs = readRepoFile('app/src/main/assets/js/core/tab-library.js');
const libraryWarmup = readRepoFile('app/src/main/assets/js/features/library-cover-warmup.js');
const uiCss = readRepoFile('app/src/main/assets/css/ui-ux-performance.css');
const navigationUi = readRepoFile('app/src/main/assets/js/core/navigation-radio-window.js');
const nowPlayingUi = readRepoFile('app/src/main/assets/js/ui/now-playing-premium.js');
const soundLabUi = readRepoFile('app/src/main/assets/js/core/tab-sound-lab-dsp-mutators.js');
const nativeBridgeJs = readRepoFile('app/src/main/assets/native-bridge.js');
const bridgeKt = readRepoFile('app/src/main/java/com/hanacx/player/HanacBridge.kt');
const playbackEngine = readRepoFile('app/src/main/java/com/hanacx/player/audio/PlaybackEngine.kt');
const manifest = readRepoFile('app/src/main/AndroidManifest.xml');
const ci = readRepoFile('.github/workflows/ci.yml');
const irLoader = readRepoFile('app/src/main/assets/js/audio/impulse-response-loader.js');
const mainActivity = readRepoFile('app/src/main/java/com/hanacx/player/MainActivity.kt');
const coverWarmup = readRepoFile('app/src/main/assets/js/features/library-cover-warmup.js');
const nativeTrackPlayer = readRepoFile('app/src/main/java/com/hanacx/player/audio/NativeTrackPlayer.kt');
const playbackService = readRepoFile('app/src/main/java/com/hanacx/player/PlaybackService.kt');
const nativeEngineCpp = readRepoFile('app/src/main/cpp/native_engine.cpp');
const oboeSink = readRepoFile('include/hanacx/oboe_sink.hpp');
const fakeOboe = readRepoFile('tests/fake_oboe/oboe/Oboe.h');
const nativeEngineKt = readRepoFile('app/src/main/java/com/hanacx/player/audio/NativeEngine.kt');
const crashDiagnostics = readRepoFile('app/src/main/java/com/hanacx/player/AudioCrashDiagnostics.kt');
const radioDirectory = readRepoFile('app/src/main/assets/js/features/radio-directory.js');
const radioRecovery = readRepoFile('app/src/main/assets/js/features/radio-stream-recovery.js');
const webAudio = readRepoFile('app/src/main/assets/js/core/hxaudio-engine.js');
const dspBridge = readRepoFile('app/src/main/assets/js/core/engine-sound-lab-bridge.js');
const playbackImport = readRepoFile('app/src/main/assets/js/core/playback-import.js');
const folder = readRepoFile('app/src/main/assets/js/features/folder-scan-lyrics-import.js');
const nativeUi = readRepoFile('app/src/main/assets/native-ui.js');
const safeAreaCss = readRepoFile('app/src/main/assets/css/layering-safe-area.css');

const nativeUiAt = indexHtml.indexOf('<script src="native-ui.js"></script>');
const auditAt = indexHtml.indexOf('<script src="js/features/full-system-audit.js"></script>');
assert.ok(nativeUiAt >= 0 && auditAt > nativeUiAt, 'audit module must load after native bridge/UI scripts');
assert.match(settingsJs, /hxRunFullSystemAudit\(\)/, 'Settings must call the full audit entry point');
assert.match(settingsJs, /hxCopyFullSystemAudit\(\)/, 'Settings must expose JSON copy');
assert.match(nativeBridgeJs, /systemSnapshot:\s*function\s*\(\)\s*\{\s*return JSON\.parse\(B\.systemSnapshot\(\)\);\s*\}/,
  'JavaScript wrapper must expose Android systemSnapshot');
assert.match(bridgeKt, /@JavascriptInterface\s+fun version\(\): Int = 9/, 'Kotlin bridge version must match v9');
assert.match(bridgeKt, /@JavascriptInterface\s+fun systemSnapshot\(\): String/, 'Kotlin must implement systemSnapshot');
assert.match(bridgeKt, /@JavascriptInterface\s+fun playPickedById\(/, 'Kotlin must expose stable-ID playback');
assert.match(bridgeKt, /@JavascriptInterface\s+fun canPlayById\(/, 'Kotlin must expose stable-ID capability');
assert.ok(bridgeKt.includes('WebView.getCurrentWebViewPackage()'), 'Android snapshot must include the active WebView package/version');
assert.match(nativeBridgeJs, /playById:\s*function/, 'JavaScript bridge must expose stable-ID playback');
assert.match(nativeBridgeJs, /canPlayById:\s*function/, 'JavaScript bridge must expose stable-ID capability');
assert.match(bridgeKt, /FLAG_USES_CLEARTEXT_TRAFFIC/, 'Android snapshot must report cleartext policy');
assert.match(manifest, /android:allowBackup="false"/, 'manifest backup policy must remain explicit');
assert.match(manifest, /android:usesCleartextTraffic="true"/, 'manifest cleartext exception must be visible to audit');
assert.match(manifest, /FOREGROUND_SERVICE_MEDIA_PLAYBACK/, 'media playback foreground permission must remain declared');
assert.match(radioDirectory, /window\.playRadioStation\s*=/, 'Radio playback handler must be present');
assert.match(radioRecovery, /window\.AURA_RADIO\s*=/, 'Radio stream recovery export must be present');
assert.match(webAudio, /syncDsp\s*\(/, 'Web Audio DSP sync entry point must be present');
assert.match(dspBridge, /window\.HANACX_BRIDGE\s*=/, 'unified DSP bridge must be present');
assert.match(ci, /node tools\/test_full_system_audit\.js/, 'full audit test must run in CI');

assert.ok(indexHtml.includes('id="nav-library"'), 'Home navigation must use the library tab ID');
assert.ok(indexHtml.includes('onclick="switchTab(\'radio\')" id="nav-radio"'), 'Radio navigation must target the radio tab');
assert.ok(!indexHtml.includes('id="nav-home"') && !indexHtml.includes('id="nav-explore"'), 'legacy mismatched navigation IDs must not return');
assert.ok(irLoader.includes('${libHtml()}'), 'IR library renderer must be invoked');
assert.ok(irLoader.includes('${graphInner()}'), 'IR graph renderer must be invoked');
assert.ok(irLoader.includes('onclick="irRestoreNow()"'), 'IR restore button must invoke its handler');
assert.ok(irLoader.includes('onclick="irClear()"'), 'IR unload button must invoke its handler');
assert.ok(irLoader.includes('onpointerdown="irABDown()"'), 'IR A/B pointer handler must be invoked');
assert.ok(mainActivity.includes('WindowCompat.setDecorFitsSystemWindows(window, false)'), 'Android host must enable edge-to-edge');
assert.ok(coverWarmup.includes('Warm the currently selected track and its successor'), 'cover warm-up must prioritize active and next tracks');
assert.ok(nativeTrackPlayer.includes('fun onSeekApplied(ms: Long)'), 'native decoder must expose seek completion evidence');
assert.ok(nativeTrackPlayer.includes('host.onSeekApplied(s)'), 'native decoder must report flushed seek targets');
assert.ok(playbackEngine.includes('native_seek_requested'), 'native seek requests must be traced');
assert.ok(playbackEngine.includes('native_decoder_stop_wait') && playbackEngine.includes('old.join(1500)'), 'Native decoder shutdown must report its wait without risking concurrent JNI producers');
assert.ok(playbackEngine.includes('native_seek_applied'), 'native seek completion must be traced');
assert.ok(playbackEngine.includes('if (!stopPlayerLocked())') &&
  playbackEngine.includes('if (old.isAlive)') &&
  playbackEngine.includes('decoder shutdown timeout'),
  'Native engine must not close/reopen while its decoder producer is still alive');
const stopNativeStart = playbackEngine.indexOf('@Synchronized fun stopNative()');
const stopNativeEnd = playbackEngine.indexOf('@Synchronized fun endSession()', stopNativeStart);
const stopNativeBody = stopNativeStart >= 0 && stopNativeEnd > stopNativeStart
  ? playbackEngine.slice(stopNativeStart, stopNativeEnd) : '';
const stopGuardAt = stopNativeBody.indexOf('if (!stopPlayerLocked())');
const stopGuardReturnAt = stopNativeBody.indexOf('return', stopGuardAt);
const stopCloseAt = stopNativeBody.indexOf('NativeEngine.nClose()', stopGuardAt);
assert.ok(stopGuardAt >= 0 && stopGuardReturnAt > stopGuardAt && stopGuardReturnAt < stopCloseAt,
  'Native stop must return from the failed decoder-stop branch before closing the engine');
const stopPlayerStart = playbackEngine.indexOf('private fun stopPlayerLocked(): Boolean {');
const stopPlayerEnd = playbackEngine.indexOf('@Synchronized fun pauseNative()', stopPlayerStart);
const stopPlayerBody = stopPlayerStart >= 0 && stopPlayerEnd > stopPlayerStart
  ? playbackEngine.slice(stopPlayerStart, stopPlayerEnd) : '';
const aliveGuardAt = stopPlayerBody.indexOf('if (old.isAlive)');
const timeoutReturnAt = stopPlayerBody.indexOf('return false', aliveGuardAt);
const clearProducerAt = stopPlayerBody.indexOf('if (player === old)', aliveGuardAt);
assert.ok(aliveGuardAt >= 0 && stopPlayerBody.includes('lastError = "decoder shutdown timeout"') &&
  timeoutReturnAt > aliveGuardAt && timeoutReturnAt < clearProducerAt,
  'Decoder timeout must retain the live producer reference and refuse engine teardown');
assert.ok(nativeTrackPlayer.includes('codec.flush()') && nativeTrackPlayer.includes('NativeEngine.nFlush()') &&
  nativeTrackPlayer.includes('while (off < frames && !stopReq && seekToMs < 0'),
  'seek flush and PCM writes remain serialized on the decoder producer thread');
assert.match(playbackEngine, /postDelayed\(nativeSeekCommit, 150L\)/, 'Native seek requests must be coalesced');
assert.ok(playbackImport.includes('if (!hxAudio.nativeActive) hxAudio.stopGenerators();'), 'track switch must not pause active Native facade');
assert.ok(playbackImport.includes('function startScrubProgress(e)') && playbackImport.includes('function moveScrubProgress(e)') && playbackImport.includes('function endScrubProgress(e)'), 'mini player must support pointer drag seek');
assert.ok(playbackImport.includes('progressScrub = null;') && playbackImport.includes('pending.media.currentTime = target'), 'drag seek must commit one final media position, not seek on every pointer move');
assert.ok(playbackImport.includes('if (progressScrub) return;') && playbackImport.includes('if (state.isPlaying) state.virtualTime += 0.25'), 'paused playback must show the actual seek position without advancing virtual time');
assert.ok(indexHtml.includes('onpointerdown="startScrubProgress(event)"') && indexHtml.includes('onpointermove="moveScrubProgress(event)"') && indexHtml.includes('onpointerup="endScrubProgress(event)"'), 'mini player progress bar must wire touch pointer lifecycle');
assert.ok(indexHtml.includes('touch-action: none;'), 'mini player seek track must reserve touch gestures for seeking');
assert.ok(libraryJs.includes("(state.sourceType === 'file' || state.sourceType === 'synth')"), 'library playing state must exclude radio streams');
assert.ok(webAudio.includes("'seeking', 'seeked'"), 'Web Audio diagnostics must trace seek lifecycle');
assert.ok(webAudio.includes('bufferedRanges, seekableRanges'), 'Web Audio diagnostics must expose bounded buffer ranges');
assert.ok(webAudio.includes('resumeAfterSeek') && webAudio.includes('seek_resume_rejected'), 'Web playback must attempt intent-preserving recovery after seek');
assert.ok(webAudio.includes('el.__hxSeekResumeWanted') && webAudio.includes('if ((resumeAfterSeek || el.__hxSeekResumeWanted) && state.isPlaying)'), 'Web seek must arm resume intent before asynchronous pause/seek events');
assert.ok(webAudio.includes('sourceSwitching') && webAudio.includes('pause_ignored_source_switch') && webAudio.includes('stale_pause_ignored'), 'queued pause events from a retired media source must not stop the new source');
assert.ok(playbackImport.includes('cancelPendingRadioPlayback') && playbackImport.includes('hxAudio.beginSourceSwitch()'), 'file selection must cancel pending Radio work and arm the bounded source-replacement guard');
assert.ok(playbackImport.includes('playTrackRequestId') && playbackImport.includes('requestId !== playTrackRequestId'), 'stale local media play promises must not overwrite a newer play request');
assert.ok(radioDirectory.includes('radioPlayRequestId') && radioDirectory.includes('cancelPendingRadioPlayback') && radioDirectory.includes('requestId !== radioPlayRequestId'), 'Radio async playlist resolution must reject stale play requests');
assert.ok(playbackImport.includes("durEl.textContent = '…'"), 'local file without duration must show loading, not LIVE');
assert.ok(folder.includes('basePlayTrack(idx);') && folder.indexOf('basePlayTrack(idx);') < folder.indexOf('hxHydrateNativeTrackMetadata(t)'), 'SAF tag warm-up must run after playback starts');
assert.ok(!folder.includes('bridge.fileMetadata(track.fileName, track.fileSize)'), 'play action must not synchronously read Android metadata');
assert.match(dspBridge, /get:\s*\(storeName, key\)\s*=>\s*idbGet\(storeName, key\)/, 'IndexedDB adapter must expose get');
assert.ok(coverWarmup.includes('window.hxWarmLibraryTrack = warmOne;'), 'one-track asynchronous cache warm-up must be exposed');
assert.ok(coverWarmup.includes('trackMeta_'), 'SAF metadata must persist by stable file identity');
assert.ok(mainActivity.includes('WindowInsetsCompat.Type.statusBars()'), 'Android status-bar inset must be captured');
assert.ok(mainActivity.includes("setProperty('--hx-status-bar-inset-top'"), 'WebView must receive status-bar CSS variable');
assert.ok(safeAreaCss.includes('var(--hx-status-bar-inset-top, 0px)'), 'header safe area must use Android inset');
assert.ok(nativeUi.includes('Math.round(cfg.vol * 100)') && nativeUi.includes('PCM float32'), 'Native controls must explain volume percentage and Dither applicability');
assert.ok(playbackEngine.includes('lossless && srcBits > 0 && !depthTruncated'), 'Bit-perfect must be restricted to a known lossless source that the decoder did not truncate');
assert.ok(playbackEngine.includes('sinkBits >= srcBits') && playbackEngine.includes('$srcBits'), 'Bit-perfect output must preserve source bit depth and not reuse a mismatched-depth stream');
assert.ok(playbackEngine.includes('val bitPerfectRouteOk = bp && info[8] == 1') && playbackEngine.includes('bitperfect_route_fallback') && playbackEngine.includes('NativeEngine.nClose()'), 'A format/rate mismatch after Oboe opens must re-open the normal DSP/limiter path');
assert.ok(playbackEngine.includes('val reusableBitPerfectValid') && playbackEngine.includes('bitPerfectActive = reusableBitPerfectValid'), 'reused native streams must revalidate the actual route for each track');
assert.ok(playbackEngine.includes('openKey = "$rate/$channels/$bp/$srcBits"'), 'Native stream reuse key must follow the effective route and source bit depth');
assert.ok(nativeUi.includes('if (cfg.bp || (S.st && S.st.bitPerfect)) {') && nativeUi.includes('invalidateGaplessQueue(true);') && nativeUi.includes('function startNative(') && nativeUi.includes('bitPerfect: cfg.bp'), 'Bit-perfect preference must disable queued gapless audio and pass the preference when each source is opened');
assert.ok(nativeUi.includes('// Bit-perfect may have been enabled since the lookup started.') && nativeUi.includes('if (cfg.bp || (S.st && S.st.bitPerfect)) {') && nativeUi.includes('invalidateGaplessQueue(true);') && nativeUi.includes('safe(function () { H.clearNext(); });'), 'late ReplayGain callbacks must invalidate native preload rather than enqueue audio after bit-perfect becomes active');
assert.ok(nativeUi.includes('if (S.active && S.url === String(v) && !S.ended)'), 'same active Native src assignment must not restart the decoder');
assert.ok(playbackEngine.includes('native_play_deduplicated') && playbackEngine.includes('player?.isAlive == true'), 'Kotlin must deduplicate a duplicate request for the same live Native URI');
assert.ok(playbackService.includes('media_session_command') && playbackService.includes('audio_focus_pause_requested') &&
  playbackService.includes('service_command') && playbackService.includes('source=notification_intent'),
  'pause trace must identify MediaSession, Audio Focus, and notification intent origins');
assert.ok(playbackService.includes('e.playing || resumeOnGain') &&
  playbackService.includes('Keep the focus request while transiently paused'),
  'transient audio-focus loss must retain the request until AUDIOFOCUS_GAIN');
assert.ok(playbackEngine.includes('bitPerfectFallbackReason') &&
  playbackEngine.includes('DAC exposes no compatible bit-perfect mixer format') &&
  playbackEngine.includes('Android rejected the preferred bit-perfect mixer attributes'),
  'Native route fallback must report why a requested bit-perfect path was not activated');
assert.ok(playbackService.includes('@Volatile private var resumeOnGain = false') &&
  playbackService.includes('audio_becoming_noisy') && playbackService.includes('resumeOnGain = false'),
  'resume intent must be visible across bridge/main threads and cancelled on noisy output removal');
assert.ok(playbackService.includes('PlaybackEngine.onExternalPause = { resumeOnGain = false }') &&
  playbackService.includes('PlaybackEngine.command("pause", "audio_focus")'),
  'explicit external pause must cancel auto-resume while system focus pause preserves it');
assert.ok(playbackEngine.includes('onExternalPause?.invoke()') &&
  playbackEngine.includes('source != "audio_focus"'),
  'transport trace must distinguish user pause from focus-managed pause');
assert.ok(playbackEngine.includes('private fun sampleNativeDiagnostics(info: IntArray)') &&
  playbackEngine.includes('nativeDiagPollTicks % 10 != 0') &&
  playbackEngine.includes('sampleNativeDiagnostics(info)') &&
  playbackEngine.includes('recordAudit("oboe_hardware_xrun"'),
  'Kotlin must independently sample Native Oboe counters from its existing playback poll');
assert.ok(playbackEngine.includes('fun reportDelta(index: Int, previous: Int, event: String, label: String): Int') &&
  playbackEngine.includes('recordAudit(event, label + " increased by "') &&
  playbackEngine.includes('reportDelta(4, diagLastRingUnderruns') &&
  playbackEngine.includes('"pcm_ring_underrun", "PCM ring underruns"') &&
  playbackEngine.includes('reportDelta(11, diagLastCallbackOverruns') &&
  playbackEngine.includes('"oboe_callback_budget_overrun", "Oboe callback budget overruns"') &&
  playbackEngine.includes('reportDelta(14, diagLastCallbackExceptions') &&
  playbackEngine.includes('"oboe_callback_exception", "Oboe callback exceptions"') &&
  playbackEngine.includes('recordAudit("oboe_callback_stalled"'),
  'Kotlin poll must retain distinct PCM ring, callback, and callback-stall diagnoses through the shared delta reporter');
assert.ok(playbackEngine.includes('OBOE_HARDWARE_XRUN') &&
  playbackEngine.includes('OBOE_CALLBACK_EXCEPTION') &&
  playbackEngine.includes('OBOE_ERROR_AFTER_CLOSE'),
  'Native trace must preserve event-specific diagnostic codes for copy/export');
assert.ok(!/\+\s*\+\s*'/.test(nativeUi), 'Native volume panel must not contain invalid unary-plus concatenation');
assert.ok(oboeSink.includes('callbackOverruns_') && oboeSink.includes('callbackExceptions_') &&
  oboeSink.includes('onErrorBeforeClose') && oboeSink.includes('onErrorAfterClose') &&
  oboeSink.includes('getXRunCount()') && oboeSink.includes('streamLifecycleState_.load') &&
  !oboeSink.includes('stream_->getState()'),
  'Oboe sink must expose callback timing/safety and stream error telemetry');
assert.ok(nativeEngineCpp.includes('constexpr int kN = 37') &&
  nativeEngineCpp.includes('gLastOboeDiagnostics') && nativeEngineCpp.includes('callbackFrames'),
  'JNI must preserve the original 9 status indexes and export extended Oboe diagnostics');
assert.ok(nativeEngineKt.includes('Stable indices 0..8'),
  'Kotlin wrapper must document stable native diagnostics indexes');
assert.ok(fakeOboe.includes('failOpen') && fakeOboe.includes('failStart') &&
  fakeOboe.includes('onErrorBeforeClose'), 'fake Oboe must simulate open/start/disconnect failures');
assert.ok(crashDiagnostics.includes('setDefaultUncaughtExceptionHandler') &&
  crashDiagnostics.includes('JVM_UNCAUGHT_ONLY'), 'crash recorder must persist bounded JVM crash metadata only');
assert.ok(bridgeKt.includes('getHistoricalProcessExitReasons') &&
  bridgeKt.includes('REASON_CRASH_NATIVE') && bridgeKt.includes('traceAvailable'),
  'Android snapshot must inspect historical Native Crash/ANR exit metadata and trace availability');
assert.ok(mainActivity.includes('AudioCrashDiagnostics.install') &&
  mainActivity.includes('webview_main_frame_error'), 'MainActivity must install crash recorder and observe main-frame WebView failures');
assert.ok(playbackEngine.includes('main_thread_watchdog_started') &&
  playbackEngine.includes('webview_renderer_monitor_installed') &&
  playbackEngine.includes('auditEvents.firstOrNull') && playbackEngine.includes('auditEvents.remove(removable)'),
  'bounded native audit retention must preserve the two monitor-installation capability markers');
assert.ok(mainActivity.includes('if (rendererGone) return') &&
  mainActivity.includes('if (!rendererGone && web === target)') &&
  mainActivity.includes('target.evaluateJavascript') &&
  mainActivity.includes('private var web: WebView? = null') &&
  mainActivity.includes('if (web === view) web = null'),
  'queued bridge commands must be dropped and Activity references cleared after WebView renderer termination');

assert.ok(mainActivity.includes('startMainThreadWatchdog') &&
  mainActivity.includes('scheduleAtFixedRate') && mainActivity.includes('6000L') &&
  mainActivity.includes('webview_main_thread_stall') &&
  mainActivity.includes('onRenderProcessGone') &&
  mainActivity.includes('webview_renderer_gone') &&
  mainActivity.includes('rendererGone = true') &&
  mainActivity.includes('view.destroy()') &&
  mainActivity.includes('PlaybackEngine.web = null') &&
  mainActivity.includes('rootContainer.addView(fallback') &&
  mainActivity.includes('PlaybackEngine.auditReportJson()') &&
  mainActivity.includes('คัดลอกหลักฐาน JSON') &&
  playbackEngine.includes('value.contains("main_thread_stall")') &&
  playbackEngine.includes('value.contains("renderer_gone")') &&
  playbackEngine.includes('value.contains("main_thread_stall") -> "ANDROID_MAIN_THREAD_STALL"') &&
  playbackEngine.includes('value.contains("renderer_gone") -> "WEBVIEW_RENDERER_GONE"'),
  'Android must dispose a dead WebView renderer, preserve the native playback engine, expose JSON evidence export, and classify hang events with precise error codes');
assert.ok(radioRecovery.includes('watchdogEnabled: true') &&
  radioRecovery.includes('stallCount: 0') && radioRecovery.includes('lastStallAt') &&
  radioRecovery.includes('lastWatchdogAt') && radioRecovery.includes('monitorSnapshot'),
  'Radio recovery watchdog must expose bounded read-only stall and reconnect telemetry');
assert.ok(source.includes('WEB_PLAYBACK_STALLED') &&
  source.includes('WEB_MEDIA_BUFFERING_TIMEOUT') &&
  source.includes('RADIO_STREAM_STALL') &&
  source.includes('hang.android_main_thread_watchdog') &&
  source.includes('hang.webview_renderer_monitor') &&
  source.includes('hangMonitors:'),
  'Full System Audit must report all four hang-monitor layers and their evidence');
assert.ok(source.includes('passiveMonitorTick') && source.includes('window.setInterval(passiveMonitorTick, 2500)') &&
  source.includes('native.oboe_callback_integrity') && source.includes('OBOE_HARDWARE_XRUN') &&
  source.includes('native.oboe_hardware_xruns'), 'full audit must continuously monitor passive Native callback evidence');
assert.ok(source.includes("stability.process_exit_history") &&
  source.includes("android.processExitHistoryAvailable") &&
  source.includes("NATIVE_CRASH"),
  'full audit must inspect Android historical native crash and ANR exit records');
assert.ok(libraryJs.includes('oninput="updateLibrarySearch(this.value)"') &&
  libraryJs.includes('id="library-content-list"') &&
  !libraryJs.includes('oninput="state.searchQuery = this.value; renderApp();"'),
  'Library search must update only the result region and keep the keyboard/input mounted');
assert.ok(libraryJs.includes('window.refreshLibraryTrackUi = refreshLibraryTrackUi') &&
  libraryWarmup.includes('window.refreshLibraryTrackUi(track'),
  'cover/tag warm-up must patch the specific visible track instead of rebuilding the whole page');
assert.ok(libraryJs.includes('new Map((Array.isArray(state.songs) ? state.songs : [])') &&
  !libraryJs.includes('state.songs.indexOf(tracks[0])'),
  'Library grouping must avoid repeated linear index scans for each card');
assert.ok(uiCss.includes('content-visibility: auto') &&
  uiCss.includes('backdrop-filter: none !important') &&
  uiCss.includes('#mini-progress-fill') && uiCss.includes('.hx-library-track-card.aura-card-active'),
  'UI performance layer must virtualize offscreen Library cards, retain active-track emphasis and reduce expensive list blur/transition work');
assert.ok(libraryJs.includes('librarySearchFrame = requestAnimationFrame') &&
  libraryJs.includes("host.querySelector('[data-lucide]')") &&
  libraryJs.includes('<svg aria-hidden="true" viewBox="0 0 24 24"'),
  'Library search must coalesce rapid input and avoid full-document icon hydration for song rows');
assert.ok(navigationUi.includes('alreadyOnTab') &&
  navigationUi.includes('Do not destroy/rebuild the current DOM'),
  'selecting the already-active navigation tab must not needlessly rebuild the viewport');
assert.ok(nowPlayingUi.includes('setInterval(refresh, 800)') &&
  nowPlayingUi.includes("if (d.dataset.playing !== playing)"),
  'Now Playing must avoid repeated identical DOM writes and unnecessary rapid polling');
assert.ok(indexHtml.includes('css/ui-ux-performance.css'),
  'the final UI/UX performance stylesheet must be loaded after legacy patch layers');
assert.ok(source.includes('ui.library_incremental_updates') &&
  source.includes('performance.long_tasks') && source.includes('performance.layout_stability') &&
  source.includes('ui.image_health'),
  'Full System Audit must report incremental rendering, long tasks, layout shift and image failures');
assert.ok(source.includes('hx-audit-summary-grid') && source.includes('hx-audit-status--'),
  'audit report should generate a visual status overview and per-check severity badges');
assert.ok(uiCss.includes('.hx-audit-summary-grid') &&
  uiCss.includes('.hx-audit-status--warning') && uiCss.includes('.hx-audit-status--fail'),
  'status badges and summary counters must have distinct readable visual states');
assert.ok(radioDirectory.includes('function renderRadioStationsPanel()') &&
  radioDirectory.includes('function refreshRadioStationsPanel()') &&
  radioDirectory.includes('id="radio-search-input"') &&
  radioDirectory.includes('id="radio-stations-list"'),
  'Radio search must keep the search input mounted and replace only the station results panel');
assert.ok(radioDirectory.includes("refreshRadioStationsPanel();") &&
  radioDirectory.includes("if (state.radio.country === 'FAV') refreshRadioStationsPanel();") &&
  radioDirectory.includes('loading="lazy" decoding="async"') &&
  radioDirectory.includes('data-radio-country=') &&
  radioDirectory.includes('data-radio-genre='),
  'Radio must refresh only result content while typing, lazy-load logos, and expose stateful filter buttons');
assert.equal(report.checks.find(x => x.id === 'ui.radio_incremental_search').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'ui.soundlab_scoped_modes').status, 'PASS');
const radioFetchStart = radioDirectory.indexOf('window.fetchGlobalRadioStations');
const radioFetchEnd = radioDirectory.indexOf('window.selectRadioCountry', radioFetchStart);
assert.ok(radioFetchStart >= 0 && radioFetchEnd > radioFetchStart &&
  !radioDirectory.slice(radioFetchStart, radioFetchEnd).includes('renderApp()'),
  'Radio network search/loading updates must not re-render the entire app while typing');
assert.ok(radioDirectory.includes('loading="lazy" decoding="async"') &&
  radioDirectory.includes('aria-label="\u0024{isFav ?'),
  'Radio station artwork should lazy-load and station controls should expose accessible labels');
assert.ok(soundLabUi.includes('function renderSoundLabActiveMode()') &&
  soundLabUi.includes('function updateSoundLabMode(mode)') &&
  soundLabUi.includes('id="hx-soundlab-workspace"') &&
  soundLabUi.includes('workspace.innerHTML = renderSoundLabActiveMode()'),
  'Sound Lab mode changes must update only the active workspace rather than rebuilding the app shell');
assert.ok(soundLabUi.includes('data-lab-mode=') &&
  soundLabUi.includes("button.setAttribute('aria-pressed', String(active))") &&
  soundLabUi.includes('if (window.lucide) lucide.createIcons()'),
  'Sound Lab mode switcher must preserve accessible selected state and hydrate icons in the new workspace');
assert.ok(uiCss.includes('#radio-stations-list .hx-radio-station-card') &&
  uiCss.includes('.hx-soundlab-mode-btn,'),
  'UI performance CSS must optimize Radio station cards and Sound Lab mode chips');




console.log('PASS Full System Audit: focus recovery, route fallback, seek coalescing, native lifecycle, SAF metadata and UI');