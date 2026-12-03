// Regression: the source-switch pause guard must be bounded, and cleared by every path that ends a switch.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '../app/src/main/assets/js/');
const engine = fs.readFileSync(root + 'core/hxaudio-engine.js', 'utf8');
const playback = fs.readFileSync(root + 'core/playback-import.js', 'utf8');
const radio = fs.readFileSync(root + 'features/radio-directory.js', 'utf8');

// --- behaviour: extract the real helper methods and drive them with a fake clock
const grab = name => {
  const m = engine.match(new RegExp('(' + name + '\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n            \\}|' + name + '\\([^)]*\\)\\s*\\{[^\\n]*\\})'));
  assert.ok(m, 'missing ' + name);
  return m[1];
};
let now = 1000;
const obj = vm.runInNewContext(
  '({ sourceSwitching:false, sourceSwitchUntil:0,' + ['beginSourceSwitch', 'clearSourceSwitch', 'isSourceSwitching'].map(grab).join(',') + '})',
  { Date: { now: () => now } });
obj.beginSourceSwitch();
assert.equal(obj.isSourceSwitching(), true, 'old-source pause right after src change is ignored');
now += 1400; assert.equal(obj.isSourceSwitching(), true, 'still inside window');
now += 200;  assert.equal(obj.isSourceSwitching(), false, 'guard expires: a later real pause must be honoured');
assert.equal(obj.sourceSwitching, false, 'expired guard resets the flag');
obj.beginSourceSwitch(); obj.clearSourceSwitch();
assert.equal(obj.isSourceSwitching(), false, 'explicit clear (user pause / radio-synth takeover / play rejected)');

// --- wiring
assert.ok(engine.includes('this.isSourceSwitching()') && !/if \(this\.sourceSwitching\)/.test(engine), 'pause handler must use the bounded guard');
assert.ok(playback.includes('hxAudio.beginSourceSwitch()') && radio.includes('hxAudio.beginSourceSwitch()'), 'Library and Radio must arm the bounded guard');
assert.ok(!/sourceSwitching\s*=\s*(true|false)/.test(playback + radio), 'no raw flag writes outside the engine');
const toggle = playback.slice(playback.indexOf('function togglePlayPause'), playback.indexOf('Shuffle: random next'));
assert.ok(toggle.includes('hxAudio.clearSourceSwitch()') && toggle.includes('__hxSeekResumeWanted = false'), 'user pause clears the guard and any pending seek-resume intent');
const sw = playback.slice(playback.indexOf('function switchTestSourceType'), playback.indexOf('function toggleStem'));
assert.ok(sw.includes('hxAudio.clearSourceSwitch()'), 'synth/pink/sweep takeover clears the guard');
assert.ok(sw.includes('hxAudio.beginSourceSwitch()') && sw.includes('hxAudio.audioEl.__hxSeekResumeWanted = false'), 'switching back to a file must arm the guard and clear stale seek intent');
assert.ok(playback.includes('if (hxAudio.audioEl) hxAudio.audioEl.__hxSeekResumeWanted = false;'), 'every selected track must clear seek intent before file/synth branching');
assert.ok(engine.includes("if (name === 'loadstart' && live())") && engine.includes('resumeAfterSeek = false;'), 'loading a new resource must clear the previous resource seek-resume latch');
assert.ok(playback.includes('pending.media.src === pending.src') && playback.includes('pending.trackIndex === state.activeTrackIndex'), 'a scrub must not seek a different track than the one it started on');
console.log('source switch guard tests passed');
