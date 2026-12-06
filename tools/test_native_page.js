// End-to-end test of assets/index.html + native-bridge.js + native-ui.js in real Chromium against a MOCK HanacBridge
// (no Android, no audio: it checks the page <-> bridge contract and the audio-element facade, not sound).
// Usage: node tools/test_native_page.js   (needs `playwright` with Chromium installed)
const { chromium } = require('playwright'); const path = require('path');
const root = path.resolve(__dirname, '..');
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };

const mockBridge = () => {
  const M = window.__mock = { calls: [], rgResolvers: [], playing: false, ended: false, lost: false, pos: 0, t0: 0, dur: 200000, err: '', canPlay: true, bp: false, sysVol: 0.4, dsp: null, vol: null, dither: null };
  const cur = () => M.playing ? Math.min(M.pos + (performance.now() - M.t0), M.dur) : M.pos;
  const log = (n, ...a) => M.calls.push([n, ...a]);
  window.HanacBridge = {
    version: () => 2, dacInfo: () => '{"found":false}', nowPlaying: (...a) => log('nowPlaying', ...a),
    canPlay: (n, s) => { log('canPlay', n, s); return M.canPlay && /^t\d\.flac$/.test(n); },
    canPlayById: id => { log('canPlayById', id); return id === 'stable-id'; },
    playPickedById: (id, start, t, a, bp) => { log('playPickedById', id, start, t, a, bp); M.pos = start; M.t0 = performance.now(); M.playing = true; M.ended = false; M.lost = false; M.err = ''; return id === 'stable-id'; },
    preloadNextById: (id, t, a) => { log('preloadNextById', id, t, a); return id === 'stable-id'; },
    playPicked: (n, s, start, t, a, bp) => { log('playPicked', n, s, start, bp); M.pos = start; M.t0 = performance.now(); M.playing = true; M.ended = false; M.lost = false; M.err = ''; return true; },
    pause: () => { M.pos = cur(); M.playing = false; log('pause'); }, resume: () => { M.t0 = performance.now(); M.playing = true; M.lost = false; log('resume'); },
    seek: ms => { M.pos = ms; M.t0 = performance.now(); M.ended = false; log('seek', ms); }, stopNative: () => { M.playing = false; log('stopNative'); }, endSession: () => log('endSession'),
    setDsp: j => { M.dsp = JSON.parse(j); log('setDsp'); return true; }, setDither: m => { M.dither = m; log('setDither', m); }, setVolume: v => { M.vol = v; log('setVolume', v); return true; }, setSystemVolume: v => { M.sysVol = v; log('setSystemVolume', v); return true; }, getSystemVolume: () => M.sysVol,
    dspMeters: () => '[]', resetLoudness() {},
    status: () => JSON.stringify({ mode: 'NATIVE', playing: M.playing && !M.lost, title: 't', positionMs: cur(), durationMs: M.dur, ended: M.ended, rate: 48000, srcRate: 44100, exclusive: false,
      resampled: true, intBits: 0, underruns: 0, limiter: true, bitPerfect: M.bp, deviceLost: M.lost, error: M.err, srcBits: 16, lossless: true, srcChannels: 2 })
  };
};

(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 420, height: 900 } }); const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => { if (!/^tailwind is not defined/.test(e.message)) errs.push(String(e.message).slice(0, 160)); });   // tailwind = CDN script, blocked offline (same without native)
  p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|ERR_FAILED|Access to script at 'file:/.test(m.text())) errs.push(m.text().slice(0, 160)); });
  await p.addInitScript(mockBridge);
  await p.route(/^https?:\/\//, r => r.abort());
  await p.goto('file://' + root + '/app/src/main/assets/index.html', { waitUntil: 'load' }); await p.waitForTimeout(1500);
  const ev = (f, a) => p.evaluate(f, a); const calls = n => ev(n => window.__mock.calls.filter(c => c[0] === n), n);

  ok(await ev(() => typeof window.hxNativeUI === 'object' && window.HanacNative.version === 2), 'native-ui active with bridge v2');
  await ev(() => { for (let i = 0; i < 3; i++) state.songs.push({ id: 900 + i, title: 'T' + i, artist: 'A', album: 'B', duration: 'FILE', durSec: 0, format: 'FLAC Direct', isFile: true,
    fileUrl: URL.createObjectURL(new Blob(['x' + i])), fileName: 't' + i + '.flac', fileSize: 100 + i, mimeType: 'audio/flac' }); });
  const idx0 = await ev(() => state.songs.length - 3);

  // 1) switch OFF: the page must behave exactly as before (no native call)
  await ev(i => playTrackByIndex(i), idx0); await p.waitForTimeout(200);
  ok((await calls('playPicked')).length === 0, 'native disabled -> web path, bridge untouched');
  await ev(() => { hxAudio.audioEl.pause(); });

  // 2) enable native, play a track
  await ev(() => updateDspParam('nativeOboeBackendRequested', true)); await p.waitForTimeout(200);
  const sw = await ev(() => window.__mock.calls.map(c => c[0] + (c[1] ? ':' + c[1] : '')));
  ok(sw.includes('playPicked:t0.flac') && sw.includes('pause') && await ev(() => hxAudio.nativeActive && hxAudio.audioEl.paused), 'native switched on with a paused web track loaded: continues natively, still paused');
  await ev(() => { window.__mock.calls.length = 0; });
  await ev(i => playTrackByIndex(i), idx0 + 1); await p.waitForTimeout(500);
  let pp = await calls('playPicked'); if (process.env.DBG) console.log(JSON.stringify(await ev(() => window.__mock.calls)));
  ok(pp.length === 1 && pp[0][1] === 't1.flac' && pp[0][2] === 101 && pp[0][3] === 0, 'playTrackByIndex -> playPicked(name, size, start 0)');
  ok(await ev(() => hxAudio.audioEl.paused === false && state.isPlaying === true && hxAudio.nativeActive === true), 'facade: playing, state.isPlaying, nativeActive');
  ok(await ev(() => Math.abs(hxAudio.audioEl.duration - 200) < 0.01), 'facade: duration comes from native (200 s)');
  const c1 = await ev(() => hxAudio.audioEl.currentTime); await p.waitForTimeout(600); const c2 = await ev(() => hxAudio.audioEl.currentTime);
  ok(c2 - c1 > 0.4 && c2 - c1 < 0.9, 'facade: currentTime advances in real time (' + (c2 - c1).toFixed(2) + ' s / 0.6 s)');
  ok(await ev(() => hxAudio.audioEl.getAttribute('src') === null && hxAudio.audioEl.src === state.songs[state.activeTrackIndex].fileUrl), 'real <audio> has no src (silent), facade reports the track url');
  ok(await ev(() => window.__mock.dither === 1 && window.__mock.vol === 1 && window.__mock.dsp && window.__mock.dsp.eq.length === 37), 'dither / volume / DSP pushed at start');

  // 3) transport through the page's own handlers
  await ev(() => togglePlayPause()); await p.waitForTimeout(150);
  ok((await calls('pause')).length === 1 && await ev(() => hxAudio.audioEl.paused && !state.isPlaying), 'togglePlayPause -> native pause, page state paused');
  const pa = await ev(() => hxAudio.audioEl.currentTime); await p.waitForTimeout(400);
  ok(Math.abs(await ev(() => hxAudio.audioEl.currentTime) - pa) < 0.02, 'paused: currentTime frozen');
  await ev(() => togglePlayPause()); await p.waitForTimeout(150);
  ok((await calls('resume')).length === 1 && await ev(() => !hxAudio.audioEl.paused && state.isPlaying), 'togglePlayPause again -> native resume');
  await ev(() => { hxAudio.audioEl.currentTime = 90; }); await p.waitForTimeout(100);
  const sk = await calls('seek');
  ok(sk.length === 1 && sk[0][1] === 90000 && Math.abs(await ev(() => hxAudio.audioEl.currentTime) - 90) < 1, 'seek via currentTime -> native seek(90000)');

  // 4) outside pause (notification button) is mirrored into the page
  await ev(() => { const M = window.__mock; M.pos = M.pos + (performance.now() - M.t0); M.playing = false; }); await p.waitForTimeout(600);
  ok(await ev(() => hxAudio.audioEl.paused && !state.isPlaying), 'pause from the notification -> page shows paused');
  await ev(() => { window.__mock.t0 = performance.now(); window.__mock.playing = true; }); await p.waitForTimeout(600);
  ok(await ev(() => !hxAudio.audioEl.paused && state.isPlaying), 'play from the notification -> page shows playing');

  // 5) DSP follows Sound Lab
  await ev(() => updateDspParam('bass', 4)); await p.waitForTimeout(400);
  ok(await ev(() => Math.abs(window.__mock.dsp.eq[33].gain - 4) < 1e-6 && window.__mock.dsp.eq[33].type === 2), 'Sound Lab bass +4 dB -> native bass shelf band');
  const nDsp = (await calls('setDsp')).length; await p.waitForTimeout(500);
  ok((await calls('setDsp')).length === nDsp, 'no repeated setDsp when nothing changed');

  // 6) track end: next track exactly once even though both Kotlin and the poll report it
  const before = await ev(() => state.activeTrackIndex);
  await ev(() => { const M = window.__mock; M.pos = M.dur; M.playing = false; M.ended = true; HanacNative.onEnded(); }); await p.waitForTimeout(800);
  ok(await ev(b => state.activeTrackIndex === (b + 1) % state.songs.length, before), 'ended -> page advances to the next track once (index ' + before + ' -> ' + await ev(() => state.activeTrackIndex) + ')');
  pp = await calls('playPicked'); ok(pp.length === 2 && pp[1][1] === 't2.flac', 'next track started natively (' + pp.length + ' playPicked calls)');

  // 7) device lost -> paused + resume restarts via bridge
  await ev(() => { window.__mock.lost = true; }); await p.waitForTimeout(600);
  ok(await ev(() => hxAudio.audioEl.paused && !state.isPlaying), 'device lost -> page paused (no auto-restart)');
  ok((await calls('playPicked')).length === 2, 'no automatic reopen after device loss');
  await ev(() => togglePlayPause()); await p.waitForTimeout(600);
  ok((await calls('resume')).length === 2 && await ev(() => !hxAudio.audioEl.paused), 'user resume after loss -> bridge.resume (Kotlin restarts at the saved position)');

  // 7b) native crossfade (bridge v4): page pushes the length, queues the next file early enough, clears when off
  await ev(() => { const B = window.HanacBridge, M = window.__mock; B.setCrossfade = ms => M.calls.push(['setCrossfade', ms]); B.preloadNext = (n, sz) => { M.calls.push(['preloadNext', n, sz]); return true; };
    B.clearNext = () => M.calls.push(['clearNext']); window.HanacNative.version = 4; M.dur = 200000; M.pos = 100000; M.t0 = performance.now(); M.playing = true; M.lost = false; hxPA.gap('xfade'); hxPA.xf(2); });
  await p.waitForTimeout(700);
  let xc = await calls('setCrossfade'); ok(xc.length === 1 && xc[0][1] === 6000, 'xfade mode, 6 s -> setCrossfade(6000) once (' + JSON.stringify(xc) + ')');
  ok((await calls('preloadNext')).length === 0, 'far from the end: next file not queued yet');
  await ev(() => { const M = window.__mock; M.pos = 190000; M.t0 = performance.now(); }); await p.waitForTimeout(700);
  ok((await calls('preloadNext')).length === 1, 'within fade + 6 s of the end: next file queued for the native crossfade');
  await ev(() => hxPA.gap('off')); await p.waitForTimeout(700);
  xc = await calls('setCrossfade'); ok(xc[xc.length - 1][1] === 0 && (await calls('clearNext')).length >= 1, 'mode off -> setCrossfade(0) + clearNext');

  // 7c) stale ReplayGain result must not preload a track after Next changes the active source.
  await ev(() => {
    const M = window.__mock;
    M.rgResolvers = [];
    hxPA.rgDb = track => new Promise(resolve => M.rgResolvers.push({ url: track.fileUrl, resolve }));
    window.HanacNative.version = 4;
    M.dur = 200000; M.pos = 190000; M.t0 = performance.now(); M.playing = true; M.lost = false;
    hxPA.gap('xfade');
  });
  await p.waitForTimeout(350);
  const pendingRg = await ev(() => window.__mock.rgResolvers.map(x => x.url));
  ok(pendingRg.length >= 1, 'crossfade starts an asynchronous ReplayGain lookup for the captured next track');
  const preloadBeforeStaleResolve = (await calls('preloadNext')).length;
  await ev(i => playTrackByIndex(i), idx0); await p.waitForTimeout(250);
  await ev(() => { const pending = window.__mock.rgResolvers[0]; if (pending) pending.resolve(3.5); });
  await p.waitForTimeout(500);
  ok((await calls('preloadNext')).length === preloadBeforeStaleResolve &&
     await ev(i => state.activeTrackIndex === i, idx0),
     'late ReplayGain result from the previous track is discarded after Next/source switch');
  await ev(() => hxPA.gap('off')); await p.waitForTimeout(300);
  await ev(() => { window.HanacNative.version = 2; });

  // 7d) a SAF library track must use its stable document ID for native play, not name+size.
  const stableIdIndex = await ev(() => {
    const i = state.songs.length;
    state.songs.push({ id: 9901, title: 'Stable SAF track', artist: 'A', album: 'B', duration: 'FILE',
      durSec: 0, format: 'FLAC Direct', isFile: true, fileUrl: URL.createObjectURL(new Blob(['stable'])),
      fileName: 'same-name.flac', fileSize: 1234, _nativeSaf: true, _nativeFileId: 'stable-id', mimeType: 'audio/flac' });
    return i;
  });
  await ev(i => playTrackByIndex(i), stableIdIndex); await p.waitForTimeout(250);
  ok((await calls('playPickedById')).some(call => call[1] === 'stable-id') &&
     await ev(i => state.activeTrackIndex === i && hxAudio.nativeActive, stableIdIndex),
     'Android SAF library playback routes through the stable document ID bridge');

  // Reassigning the active Native source URL is an idempotent WebView/media refresh,
  // not a request to stop and reopen the decoder.
  const sameSourceUrl = await ev(() => hxAudio.audioEl.src);
  const sameSourcePlayCount = (await calls('playPickedById')).length;
  await ev(url => { hxAudio.audioEl.src = url; }, sameSourceUrl);
  await p.waitForTimeout(200);
  ok((await calls('playPickedById')).length === sameSourcePlayCount &&
     await ev(() => hxAudio.nativeActive && !hxAudio.audioEl.paused),
     'same active Native src assignment does not restart playback');

  // 8) settings panel
  await ev(() => { state.currentTab = 'settings'; state.settingsSubPage = 'audio'; renderApp(); }); await p.waitForTimeout(400);
  const panel = await ev(() => { const n = document.getElementById('hx-native-panel'); return n ? n.textContent : ''; });
  ok(/NATIVE PLAYBACK/.test(panel) && /44100 Hz → อุปกรณ์ 48000 Hz/.test(panel), 'settings panel renders and shows the real source -> device rates');
  await ev(() => hxNativeUI.set('dither', '2')); ok(await ev(() => window.__mock.dither === 2), 'dither select -> bridge');
  await ev(() => hxNativeUI.set('vol', '0.5')); ok(await ev(() => window.__mock.vol === 0.5), 'volume slider -> bridge');
  // Repeated requests for the already-selected Bit-perfect state must not stop/reopen the decoder.
  const bpPlayCount = (await calls('playPicked')).length, bpStopCount = (await calls('stopNative')).length;
  await ev(() => hxNativeUI.set('bp', false)); await ev(() => hxNativeUI.set('bp', false));
  ok((await calls('playPicked')).length === bpPlayCount && (await calls('stopNative')).length === bpStopCount,
     'idempotent Bit-perfect setting: repeated same-value toggles do not restart Native playback');

  // Actual state changes must restart exactly once each, preserve the current track, and settle on the final preference.
  const bpAllPlay = () => window.__mock.calls.filter(c => c[0] === 'playPicked' || c[0] === 'playPickedById');
  const beforeRapidPlay = await ev(() => bpAllPlay().length);
  const beforeRapidStop = (await calls('stopNative')).length;
  const rapidBp = [true, false, true, false, true, false];
  for (const value of rapidBp) await ev(v => hxNativeUI.set('bp', v), value);
  const afterRapid = await ev(() => bpAllPlay());
  const rapidStops = (await calls('stopNative')).length - beforeRapidStop;
  ok(afterRapid.length === beforeRapidPlay + rapidBp.length && rapidStops === rapidBp.length,
     'rapid Bit-perfect changes: one stop/reopen per real state change (' + rapidBp.length + ')');
  const rapidLast = afterRapid[afterRapid.length - 1];
  ok(rapidLast && rapidLast[0] === 'playPickedById' && rapidLast[rapidLast.length - 1] === false &&
     await ev(() => hxAudio.nativeActive && state.songs[state.activeTrackIndex]._nativeFileId === 'stable-id'),
     'rapid Bit-perfect changes: final preference is OFF and the same SAF track remains active');

  // 8b) bit-perfect: the slider drives the SYSTEM volume (software gain untouched), label switches, slider follows the system value
  await ev(() => { window.__mock.bp = true; window.__mock.vol = null; }); await p.waitForTimeout(1500);
  ok(await ev(() => document.getElementById('hx-native-vol-lbl').textContent.indexOf('ระบบ') >= 0 && Math.abs(+document.getElementById('hx-native-vol').value - 0.4) < 0.01), 'bit-perfect: label says system volume, slider shows the system level');
  await ev(() => hxNativeUI.set('vol', '0.7')); ok(await ev(() => window.__mock.sysVol === 0.7 && window.__mock.vol === null), 'bit-perfect: slider -> setSystemVolume, no software volume call');
  await ev(() => { window.__mock.bp = false; }); await p.waitForTimeout(600);
  ok(await ev(() => window.__mock.vol === 0.5 && document.getElementById('hx-native-vol-lbl').textContent.indexOf('ซอฟต์แวร์') >= 0), 'leaving bit-perfect: software volume restored (0.5)');

  // 9) turn native off mid-track: hand back to the web element at the same position
  const posBefore = await ev(() => hxAudio.audioEl.currentTime);
  await ev(() => updateDspParam('nativeOboeBackendRequested', false)); await p.waitForTimeout(300);
  ok((await calls('stopNative')).length >= 1 && await ev(() => hxAudio.nativeActive === false && hxAudio.audioEl.getAttribute('src') === state.songs[state.activeTrackIndex].fileUrl), 'native off -> bridge stopped, web element holds the track again');
  void posBefore;

  // 10) a file native cannot open -> web path, bridge untouched
  await ev(() => { window.__mock.canPlay = false; updateDspParam('nativeOboeBackendRequested', true); });
  const n0 = (await calls('playPicked')).length; await ev(i => playTrackByIndex(i), idx0); await p.waitForTimeout(300);
  ok((await calls('playPicked')).length === n0 && await ev(() => hxAudio.nativeActive === false), 'canPlay=false -> falls back to the web path');

  // 11) media diagnostics: capture stalls/errors with bounded, privacy-conscious source metadata
  await ev(() => { hxAudio.audioEl.dispatchEvent(new Event('waiting')); hxAudio.audioEl.dispatchEvent(new Event('stalled')); });
  const diag = await ev(() => window.HANAC_AUDIO_DIAGNOSTICS && window.HANAC_AUDIO_DIAGNOSTICS.snapshot());
  ok(Array.isArray(diag) && diag.some(x => x.event === 'waiting') && diag.some(x => x.event === 'stalled'), 'media diagnostics records waiting/stalled events');
  ok(diag.every(x => !('sourceUrl' in x) && !('sourcePath' in x)), 'media diagnostics does not retain full source URLs or paths');
  await ev(() => window.HANAC_AUDIO_DIAGNOSTICS.clear());
  ok(await ev(() => window.HANAC_AUDIO_DIAGNOSTICS.snapshot().length === 0), 'media diagnostics can be cleared');

  ok(errs.length === 0, 'no page errors (' + errs.length + ')'); errs.slice(0, 5).forEach(e => console.log('   ' + e));
  await b.close(); console.log(fails ? fails + ' FAILED' : 'all native page tests passed'); process.exit(fails ? 1 : 0);
})();
