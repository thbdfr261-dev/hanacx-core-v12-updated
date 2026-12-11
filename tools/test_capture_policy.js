'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const checks = [];

function check(name, fn) {
  fn();
  checks.push(name);
}

const manifest = read('app/src/main/AndroidManifest.xml');
const activity = read('app/src/main/java/com/hanacx/player/MainActivity.kt');
const captureUi = read('app/src/main/assets/js/ui/explore-nav-home-capture.js');
const settings = read('app/src/main/assets/js/core/tab-settings.js');

check('Android manifest does not declare RECORD_AUDIO', () => {
  assert.doesNotMatch(manifest, /android\.permission\.RECORD_AUDIO/);
});

check('WebView denies media permission requests', () => {
  assert.match(activity, /override fun onPermissionRequest\(request: PermissionRequest\)[\s\S]*?request\.deny\(\)/);
  assert.doesNotMatch(activity, /Manifest\.permission\.RECORD_AUDIO|pendingMicPermission|micPerm/);
});

check('Android capture UI detects the real native host', () => {
  assert.match(captureUi, /const isNative = \(\) => !!\(window\.HanacNative && window\.HanacNative\.available\)/);
});

check('Native app-audio capture stays disabled until its separate bridge exists', () => {
  assert.match(captureUi, /const nativeCaptureReady = !!\(window\.AURA_CAPTURE/);
  assert.match(captureUi, /const unavailable = nat && !nativeCaptureReady/);
  assert.match(captureUi, /unavailable \? 'disabled' : ''/);
  assert.match(captureUi, /Android App Audio Capture ยังไม่ได้ติดตั้ง/);
});

check('Settings separates Oboe file playback from app audio capture', () => {
  assert.match(settings, /Native Oboe File Playback/);
  assert.match(settings, /Android App Audio Capture/);
  assert.match(settings, /NOT IMPLEMENTED/);
  assert.doesNotMatch(settings, /MIC LIVE|Android Playback Capture \+ Oboe/);
});

console.log('Capture-policy regression checks: ' + checks.length + '/' + checks.length + ' passed');
for (const name of checks) console.log('PASS ' + name);
