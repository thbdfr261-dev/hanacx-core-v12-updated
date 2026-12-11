# HANAC-X Full-System Remediation — 2026-12-10

## Branch and safety

All work is isolated on `fix/full-system-stability-2026-12-10`, based on main commit `cd504fc5c06793f3771ebe9b9f43565647eb7b1c`. No changes have been merged to `main`.

## Set 1 — Playback stability

- Removed the asynchronous WebView pause echo from Native start. The page's Native facade now owns synchronous muting; a later pause command could pause the newly started Oboe stream.
- Replaced the global raw Engine pointer with shared ownership. JNI producer calls pin an Engine snapshot for the duration of each call; close moves out the global reference and stops the stream before releasing ownership.
- The Oboe lost-device callback uses a weak Engine reference.
- Decoder shutdown checks whether the thread actually ended after its bounded wait. If it did not, the Engine is retained and a cleanup waiter closes it only after the decoder exits. A replacement Native start is refused while cleanup is pending.
- Gapless next-URI reads/consumption use AtomicReference snapshots and compare-and-set.
- Next-track format metadata is deferred until the queued track is reported audible.

Remaining: test slow MediaExtractor/MediaCodec shutdown, repeated start/stop, gapless, crossfade, queue replacement and seek-during-lookahead on Android hardware. The cleanup waiter favors memory safety; if a codec never returns, it retains the engine rather than risking use-after-free.

## Set 2 — WebView / Kotlin / JNI bridge

- Notification seek routes to Native decoder seek in Native mode and the active Web media element in Web mode.
- Native media facade can reattach to an already-wrapped element; gapless deck switches explicitly reattach it.
- Transport commands prefer the current `hxAudio.audioEl`, not a stale last-played deck.
- Settings distinguishes Native Oboe file playback from Android App Audio Capture.
- The Standalone backend recognizes HanacNative for Native file playback but does not mistake it for app-audio capture.
- The unused Android `RECORD_AUDIO` permission and runtime prompt were removed. WebView microphone/camera capture requests are denied; future app-audio capture must use a separate MediaProjection flow, never the microphone.
- Fake Sample Rate / Buffer controls were replaced with effective-rate and device-managed status.

**Android App Audio Capture is not implemented.** A real MediaProjection + AudioRecord + AudioPlaybackCaptureConfiguration foreground-service pipeline and dedicated AURA_CAPTURE API are still required. The UI now reports this capability as unavailable rather than conflating it with Native Oboe.

## Set 3 — Real-time audio and SAF

- Oboe open stops the previous stream before replacing callback state.
- Callback scratch memory is allocated before stream start; oversized callbacks are processed in bounded chunks. No vector resize occurs on the real-time callback.
- Zero-fill fallback respects float32, int16 or int32 output width.
- Fake Oboe exposes frames-per-burst for host builds.
- ResamplingWriter publishes pending output through an atomic frame-count snapshot. The decoder remains the sole owner of mutable resampler buffers; status readers do not inspect producer-owned `pendN_` / `pendOff_` directly. The snapshot is reset when a ring flush invalidates pending output.
- SAF Range parsing validates numbers/ranges, returns 416 for invalid ranges, handles empty files, and skips through streams rather than assuming FileChannel seeking works.
- Folder tracks are keyed by exact content URI; an explicit URI selector never falls back to a different file.

Remaining: test zero-byte, suffix, overflow, full-file and partial Range requests on local and cloud-backed SAF providers; verify callback chunking on device callbacks larger than the fake.

## Set 4 — Library, metadata, artwork and Radio

- Android folder scan extracts available title, artist, album, album artist, genre, date and duration on its worker thread.
- Embedded art can be requested lazily per SAF URI, size-limited and downscaled.
- Library artwork hydration is sequential and visible-first, not a burst of parallel Binder/storage calls.
- Native play, canPlay and gapless preload carry exact SAF URI identity.

Remaining: Radio still uses `crossOrigin = 'anonymous'`; stations without suitable CORS headers may fail through Web Audio. This branch clarifies the error but does not implement an audible fallback that preserves the current DSP chain. Removing CORS mode blindly may mute cross-origin media routed into Web Audio. Android lock-screen/notification album art is also not wired yet.

## Set 5 — UI, startup and build integrity

- Removed references to absent optional PWA icons, manifest and vendor font stylesheet.
- Removed the dynamic import of the absent browser-audio adapter and initialize the explicit JavaScript fallback without a guaranteed missing-module request.
- Vendor fetch now fetches only Tailwind and Lucide, which the Android shell references.
- Gradle verifies local src/href references from index.html and fails the APK build if an asset is missing.
- Splash/system bars use a dark background; splash art is centered rather than cropped.
- Misleading rate/buffer controls now show actual rates and device-managed buffering.

Residual Android WebView policy: `MainActivity` still uses `MIXED_CONTENT_ALWAYS_ALLOW` to preserve HTTP radio station compatibility. This was not tightened without a station compatibility matrix; it remains a security-hardening item. A future change should constrain mixed content to media requests or move HTTP radio streams into a separately validated native network path.

Remaining: Tailwind is still the locally vendored Play/runtime JIT build, not precompiled CSS. The ordered JS files have not been bundled with Vite/esbuild. IBM Plex/Inter local CSS is no longer referenced, so fallback typography is used. R8 remains disabled pending JNI/@JavascriptInterface keep rules.

## Verification

The supplied baseline report (user-provided) states: C++17 8/8 and ASan/UBSan 6/6; Node 5/6; Playwright CLI substitute 10/10 bridge contract checks but two 404s and one warning. These are baseline results supplied by the user, not new results from this branch.

GitHub Actions on this branch runs Android Gradle/Rust/NDK across arm64-v8a, armeabi-v7a and x86_64, plus GCC/Clang, ASan/UBSan, TSan, Rust stable/1.77, Android Rust targets and Node Web-patch tests. The workflows must finish green on the same final HEAD before this branch is considered verified.

Not covered by GitHub CI: POCO physical playback/Radio, actual Oboe output and callback scheduling, USB DAC bit-perfect/disconnect, MediaProjection capture (not implemented), or real SAF cloud-provider behavior.

No merge to main is performed by this remediation.
