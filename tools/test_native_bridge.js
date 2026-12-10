// Node test for assets/native-bridge.js with mocks (no WebView needed).
const fs = require('fs'), vm = require('vm'), path = require('path');
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };

function makeEl() { const l = {}; return { paused: true, ended: false,
  addEventListener(ev, f) { (l[ev] = l[ev] || []).push(f); },
  fire(ev) { (l[ev] || []).forEach(f => f()); },
  pause() { this.paused = true; this.fire('pause'); } }; }

const calls = [];
const main = makeEl();
const ctx = { console, setInterval: () => 1, clearInterval() {},
  HTMLMediaElement: { prototype: { play() { this.paused = false; this.fire('play'); return Promise.resolve(); } } },
  HanacBridge: { version: () => 5, libraryJson: () => '[]', nowPlaying: (t, a, p) => calls.push([t, a, p]), dacInfo: () => '{"found":false}', status: () => '{}',
                 playPicked: (n, s, uri, start, title, artist, bp) => { calls.push(['playPicked', n, s, uri, start, title, artist, bp]); return n === 'a.flac' && s === 5; },
                 canPlay: (n, s, uri) => { calls.push(['canPlay', n, s, uri]); return n === 'a.flac' && s === 5; },
                 preloadNext: (n, s, uri, title, artist) => { calls.push(['preloadNext', n, s, uri, title, artist]); return true; },
                 trackArtwork: uri => uri === 'content://track/1' ? 'data:image/jpeg;base64,AA==' : '',
                 setCrossfade: ms => calls.push(['xf', ms]), pause() {}, resume() {}, seek() {}, stopNative() {}, endSession() {} },
  hxAudio: { audioEl: main }, state: { songs: [{ title: 'T1', artist: 'A1' }, { title: 'T2', artist: 'A2' }], activeTrackIndex: 0 },
  nextTrack: () => calls.push('next'), importNativeLibrary: tracks => calls.push(['library-refresh', tracks]) };
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../app/src/main/assets/native-bridge.js'), 'utf8'), ctx);

const H = ctx.HanacNative;
ok(H && H.available && H.version === 5, 'HanacNative exposes the current Kotlin bridge version');
ctx.HTMLMediaElement.prototype.play.call(main);            // page starts playing
ok(calls.length === 1 && calls[0][0] === 'T1' && calls[0][2] === true, 'play -> nowPlaying(T1, playing)');
main.pause();
ok(calls.length === 2 && calls[1][2] === false, 'pause -> nowPlaying(paused)');
ctx.state.activeTrackIndex = 1; ctx.HTMLMediaElement.prototype.play.call(main);
ok(calls[2][0] === 'T2' && calls[2][2] === true, 'next track title follows state');
const n = calls.length; main.fire('loadedmetadata');
ok(calls.length === n, 'identical state is not re-sent');
// gapless deck 2 plays while deck 1 pauses: must still report "playing"
const deck2 = makeEl(); ctx.HTMLMediaElement.prototype.play.call(deck2); main.pause();
ok(calls[calls.length - 1][2] === true, 'second deck keeps the session playing');
deck2.paused = true; deck2.fire('pause');
ok(calls[calls.length - 1][2] === false, 'all decks paused -> paused');
H._cmd('next'); ok(calls[calls.length - 1] === 'next', '_cmd(next) calls page nextTrack');
let ended = 0; H.onEnded = () => ended++; H._cmd('ended'); ok(ended === 1, '_cmd(ended) -> onEnded');
ok(H.playFile({ name: 'a.flac', size: 5 }) === true && H.playFile({ name: 'b', size: 1 }) === false, 'playFile maps to playPicked');
ok(H.playByName('a.flac', 5, { nativeUri: 'content://track/1', startMs: 1250 }) === true &&
   calls.some(x => x[0] === 'playPicked' && x[3] === 'content://track/1' && x[4] === 1250), 'nativeUri selector and start position are forwarded to Kotlin');
ok(H.canPlay('a.flac', 5, 'content://track/1') && calls.some(x => x[0] === 'canPlay' && x[3] === 'content://track/1'), 'canPlay checks the exact SAF URI when supplied');
ok(H.preloadNext('a.flac', 5, { nativeUri: 'content://track/1', title: 'Title' }) &&
   calls.some(x => x[0] === 'preloadNext' && x[3] === 'content://track/1'), 'gapless preload forwards the same SAF URI selector');
ok(H.trackArtwork('content://track/1').startsWith('data:image/jpeg'), 'embedded artwork bridge returns the Android artwork data URI');
H._cmd('seek', 35000);
ok(main.currentTime === 35, '_cmd(seek, ms) routes notification seek to the active Web audio element');
ok(H.setCrossfade(99999) === true && calls[calls.length - 1][1] === 12000 && H.setCrossfade(-5) && calls[calls.length - 1][1] === 0, 'setCrossfade clamps to 0..12000 ms');
H.onLibrary(-2);
ok(calls[calls.length - 1][0] === 'library-refresh' && Array.isArray(calls[calls.length - 1][1]), 'folder removal (-2) refreshes the native library');
H.onLibrary(-1);
ok(calls[calls.length - 1][0] === 'library-refresh', 'scan failure (-1) also refreshes the current native library snapshot');
process.exit(fails ? 1 : 0);
