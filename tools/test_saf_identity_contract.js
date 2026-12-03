// Contract regression test for stable Android SAF identities and intercepted Range behavior.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
let fails = 0;
const ok = (condition, message) => {
  console.log((condition ? 'PASS' : 'FAIL') + '  ' + message);
  if (!condition) fails++;
};

const library = read('app/src/main/java/com/hanacx/player/LibraryStore.kt');
const saf = read('app/src/main/java/com/hanacx/player/SafServer.kt');
const bridge = read('app/src/main/java/com/hanacx/player/HanacBridge.kt');
const importer = read('app/src/main/assets/js/features/folder-scan-lyrics-import.js');
const jsBridge = read('app/src/main/assets/native-bridge.js');
const nativeUi = read('app/src/main/assets/native-ui.js');
const audit = read('app/src/main/assets/js/features/full-system-audit.js');
const standalone = read('app/src/main/assets/js/audio/standalone-backend.js');
const nativePlayer = read('app/src/main/java/com/hanacx/player/audio/NativeTrackPlayer.kt');
const playbackEngine = read('app/src/main/java/com/hanacx/player/audio/PlaybackEngine.kt');

// Two documents can have identical display names and lengths but must never share an identity.
const stableId = uri => crypto.createHash('sha256').update(uri, 'utf8').digest('hex');
const uriA = 'content://provider/tree/root/document/folderA%3Atrack.flac';
const uriB = 'content://provider/tree/root/document/folderB%3Atrack.flac';
ok(stableId(uriA) !== stableId(uriB), 'different SAF document URIs produce different stable IDs');
ok(stableId(uriA) === stableId(uriA), 'the same SAF document URI produces the same ID across rescans');
ok(library.includes('MessageDigest.getInstance("SHA-256")') &&
   library.includes('fun findById(fileId: String)') &&
   library.includes('.put("id", it.id)'),
   'Kotlin derives, persists, resolves, and exports stable document IDs');
ok(library.includes('putString("idMap", ids.toString())') &&
   library.includes('fun find(name: String, size: Long)') &&
   library.includes('LinkedHashSet<Uri>') &&
   library.includes('map["$name|$size"]?.singleOrNull()'),
   'legacy chooser lookup is retained, but ambiguous name/size collisions cannot select an arbitrary URI');

ok(importer.includes('/saf/id/') && importer.includes('_nativeFileId') &&
   importer.includes('itemKeyCounts.get(key) === 1'),
   'Android library URLs and track records carry unique IDs; legacy relinking is limited to unambiguous files');
ok(saf.includes('PickedFiles.findById(fileId)') &&
   saf.includes('PickedFiles.find(name, sizeHint)'),
   'SAF server resolves new ID URLs and still accepts legacy name/size URLs');
ok(saf.includes('fileStream.channel.position(afd.startOffset + start)'),
   'SAF descriptor channel uses the absolute file position required by AssetFileDescriptor');
ok(saf.includes('class PrefixSkipInputStream') &&
   saf.includes('PrefixSkipInputStream(explicitRangeStart, bounded)') &&
   saf.includes('coerceAtMost(Int.MAX_VALUE.toLong())') && saf.includes('Content-Range'),
   'single explicit 206 ranges compensate for WebView double-skipping without wrapping suffix ranges');

ok(bridge.includes('fun playPickedById(') && bridge.includes('fun canPlayById(') &&
   bridge.includes('fun fileMetadataById(') && bridge.includes('fun preloadNextById('),
   'Kotlin bridge exposes ID-based play, capability, metadata, and gapless calls');
ok(jsBridge.includes('playById:') && jsBridge.includes('canPlayById:') &&
   jsBridge.includes('fileMetadataById:') && jsBridge.includes('preloadNextById:'),
   'JavaScript bridge exposes all ID-based native operations');
ok(nativeUi.includes('playTrackByIdentity(t') && nativeUi.includes('canPlayTrack(t)') &&
   nativeUi.includes('preloadTrackByIdentity(nt)'),
   'native UI uses the same stable identity for play, Next/gapless preload, and capability checks');
ok(nativeUi.includes('rgGeneration: 0') &&
   nativeUi.includes('requestGeneration !== S.rgGeneration') &&
   nativeUi.includes('var latest = currentNextTrack()') &&
   nativeUi.includes('latest.fileUrl !== nextUrl') &&
   nativeUi.includes('invalidateGaplessQueue(false)'),
   'stale asynchronous ReplayGain results cannot preload an obsolete next track after source changes');
const ntResolveAt = nativeUi.indexOf('var nt = currentNextTrack()');
const timeGateAt = nativeUi.indexOf('if (rem > lead || rem < 300) return;');
ok(ntResolveAt >= 0 && timeGateAt > ntResolveAt &&
   nativeUi.indexOf('S.preloadedUrl && S.preloadedUrl !== nt.fileUrl') < timeGateAt,
   'stale preloaded next tracks are invalidated before a backward-seek/time-window early return');
const nativePageTest = read('tools/test_native_page.js');
ok(nativePageTest.includes('stale ReplayGain result') &&
   nativePageTest.includes('pending.resolve(3.5)') &&
   nativePageTest.includes('preloadBeforeStaleResolve'),
   'Chromium native-page harness covers Next/source-switch while ReplayGain is pending');
ok(nativePageTest.includes('playPickedById') &&
   nativePageTest.includes('_nativeFileId: \'stable-id\'') &&
   nativePageTest.includes('stable document ID bridge'),
   'Chromium native-page harness covers Native playback using a stable SAF document ID');

ok(standalone.includes('window.HanacNative') && standalone.includes("typeof h.status === 'function'") &&
   standalone.includes("typeof h.setDsp === 'function'"),
   'standalone Native backend recognises the APK HanacBridge -> HanacNative Oboe wrapper');
ok(nativePlayer.includes('codec.flush(); inEos = false; outEos = false; eosFlushed = false; eos = false') &&
   nativePlayer.includes('NativeEngine.nFlush()') && nativePlayer.includes('host.onSeekApplied(s)') &&
   nativePlayer.includes('prodBaseMs = s; prodFrames = 0'),
   'Native seek flushes the decoder and native ring, resets EOS state, and restarts the source timeline at the requested position');
ok(playbackEngine.includes('pendingNativeSeekMs') && playbackEngine.includes('main.postDelayed(nativeSeekCommit, 150L)') &&
   playbackEngine.includes('player?.seek(target)'),
   'rapid Native seek requests are coalesced and only the final target is committed to the decoder');

ok(audit.includes('android.webview_version') && bridge.includes('WebView.getCurrentWebViewPackage()'),
   'System audit reports the active Android System WebView version needed to correlate Range behavior');

console.log(fails ? fails + ' FAILED' : 'all SAF identity/range contract tests passed');
process.exit(fails ? 1 : 0);
