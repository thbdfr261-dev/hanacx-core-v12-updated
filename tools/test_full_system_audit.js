const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../app/src/main/assets/js/features/full-system-audit.js'), 'utf8');

function fixture(options) {
  options = options || {};
  const listeners = {};
  const system = {
    available: true, sdkInt: 35, targetSdk: 34, versionName: '1.0.0', versionCode: 1,
    notificationPermissionGranted: true, recordAudioPermissionGranted: false,
    folderGrantCount: 2, persistedReadGrantCount: 2, allowBackupEnabled: false,
    cleartextTrafficAllowed: true, debuggableBuild: true
  };
  const native = {
    available: true, version: 8,
    status: function () { return { mode: 'WEB', playing: true, error: '' }; },
    auditReport: function () { return { events: [] }; },
    systemSnapshot: function () { return system; },
    library: function () { return []; }, folders: function () { return []; },
    rescan: function () {}, pickFolder: function () {}, dspMeters: function () { return []; }
  };
  const elements = { 'app-viewport': {} };
  const doc = {
    readyState: 'complete', visibilityState: 'visible', documentElement: { lang: 'th' },
    getElementById: function (id) { return elements[id] || null; },
    querySelectorAll: function (selector) {
      if (selector === '#main-nav button') return [
        { id: 'nav-home' }, { id: 'nav-explore' }, { id: 'nav-dsp' }, { id: 'nav-settings' }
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
    AURA_RADIO: { S: {} }, HANACX_BRIDGE: { mode: 'demo', dispatch: function () {} },
    isSecureContext: true, addEventListener: function (name, fn) { listeners[name] = fn; },
    switchTab: function () {}, renderSettingsTab: function () {}, renderLibraryTab: function () {},
    renderRadioTab: function () {}, fetchGlobalRadioStations: function () {}, playRadioStation: function () {},
    importNativeLibrary: function () {}
  };
  const app = {
    currentTab: 'library', sourceType: 'file', isPlaying: true, isScanned: true,
    songs: [{ title: 'sample' }], radio: { favorites: [] }, theme: 'oled',
    dsp: { eq10: [0,0,0,0,0,0,0,0,0,0] }
  };
  const hxAudio = {
    ctx: { state: 'running', sampleRate: 48000 },
    audioEl: { paused: false, ended: false, currentTime: 12, readyState: 4, networkState: 1, error: null },
    syncDsp: function () {}
  };
  const storage = { length: 1, writes: 0, setItem: function () { this.writes++; } };
  const context = {
    window: window, document: doc, state: app, hxAudio: hxAudio,
    navigator: { onLine: true, userAgent: 'test-agent', clipboard: null },
    location: { href: 'https://appassets.androidplatform.net/assets/index.html', protocol: 'https:' },
    performance: { getEntriesByType: function () { return [{ loadEventEnd: 120, startTime: 0 }]; } },
    localStorage: storage, URL: URL, Date: Date, Number: Number, String: String,
    Array: Array, Object: Object, Math: Math, JSON: JSON, isFinite: isFinite
  };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'full-system-audit.js' });
  return { context: context, listeners: listeners, storage: storage };
}

const f = fixture();
const report = f.context.window.hxRunFullSystemAudit();
assert.equal(report.product, 'HANAC-X Full System Intelligence Audit');
assert.equal(report.schemaVersion, 2);
assert.ok(report.checks.length >= 30, 'must inspect many individual checks');
assert.equal(report.coverage.length, 10);
assert.equal(report.checks.find(x => x.id === 'playback.web_media').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'android.snapshot').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'security.backup').status, 'PASS');
assert.equal(report.checks.find(x => x.id === 'security.cleartext').status, 'WARNING');
assert.equal(report.checks.find(x => x.id === 'build.provenance').status, 'NOT_TESTED');
assert.equal(f.storage.writes, 0, 'audit must not write settings');
assert.equal(report.summary.total, report.checks.length);
assert.equal(report.summary.warning, report.checks.filter(x => x.status === 'WARNING').length);

const noBridge = fixture({ noBridge: true }).context.window.hxRunFullSystemAudit();
assert.equal(noBridge.checks.find(x => x.id === 'android.snapshot').status, 'NOT_TESTED');
assert.equal(noBridge.checks.find(x => x.id === 'build.source_review').status, 'NOT_TESTED');

f.listeners.error({ message: 'synthetic test failure', filename: 'test.js' });
const errorReport = f.context.window.hxRunFullSystemAudit();
assert.equal(errorReport.checks.find(x => x.id === 'stability.runtime_errors').status, 'WARNING');
assert.match(errorReport.checks.find(x => x.id === 'stability.runtime_errors').detail, /1 uncaught/);

console.log('PASS Full System Audit: 10 modules, >=30 checks, honest NOT_TESTED, Android metadata, read-only behavior, runtime error monitoring');