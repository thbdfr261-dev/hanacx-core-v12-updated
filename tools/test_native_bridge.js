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
                 playPicked: (n, s) => n === 'a.flac' && s === 5,
                 playPickedById: (id, start, title, artist, bp) => { calls.push(['playById', id, start, title, artist, bp]); return id === 'stable-id'; },
                 canPlayById: id => id === 'stable-id', fileMetadataById: id => JSON.stringify({ available: id === 'stable-id', fileId: id }),
                 preloadNextById: (id, title, artist) => { calls.push(['preloadById', id, title, artist]); return id === 'stable-id'; },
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
ok(H.canPlayById('stable-id') && !H.canPlayById('missing-id'), 'stable-ID capability lookup does not depend on file name or size');
ok(H.playById('stable-id', { startMs: 1200, title: 'Unique track', artist: 'Artist', bitPerfect: true }) && calls[calls.length - 1].join('|') === 'playById|stable-id|1200|Unique track|Artist|true', 'playById forwards identity and playback options to Kotlin');
ok(H.fileMetadataById('stable-id').fileId === 'stable-id', 'metadata can be retrieved by stable SAF identity');
ok(H.preloadNextById('stable-id', { title: 'Next unique', artist: 'Artist' }) && calls[calls.length - 1].join('|') === 'preloadById|stable-id|Next unique|Artist', 'gapless preloading also uses stable identity');
ok(H.setCrossfade(99999) === true && calls[calls.length - 1][1] === 12000 && H.setCrossfade(-5) && calls[calls.length - 1][1] === 0, 'setCrossfade clamps to 0..12000 ms');
H.onLibrary(-2);
ok(calls[calls.length - 1][0] === 'library-refresh' && Array.isArray(calls[calls.length - 1][1]), 'folder removal (-2) refreshes the native library');
H.onLibrary(-1);
ok(calls[calls.length - 1][0] === 'library-refresh', 'scan failure (-1) also refreshes the current native library snapshot');
process.exit(fails ? 1 : 0);
