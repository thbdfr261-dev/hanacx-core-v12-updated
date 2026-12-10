<p align="center"><img src="docs/cover.png" width="320" alt="HANAC-X"></p>

# HANAC-X

Android app (WebView shell around the AURA OS web player) + native audio core (C++17, Oboe) + offline analysis crate (Rust, C ABI).
Which language is used for which layer, and why: `docs/ARCHITECTURE.md`. Rust crate: `docs/RUST.md`. Measurements: `docs/PERFORMANCE.md`.
Full-system remediation and verification limits (2026-12-10): `docs/REMEDIATION_2026-12-10.md`.

## Layout
| Path | What | Status |
|---|---|---|
| `app/` | Android project, applicationId `com.hanacx.player`; `assets/index.html` is the AURA OS app shell (markup only; styles in `assets/css/`, scripts in `assets/js/`); cover image used as adaptive icon + loading screen | Debug APK build verified in GitHub Actions; physical-device runtime not verified |
| `app/.../audio/BitPerfectRouter.kt` | USB DAC lookup + bit-perfect request (API 34+) | not run (needs device + DAC) |
| `include/hanacx/dsp/` | **advanced DSP chain**: 40-band EQ (32 True-PEQ + 5 tone + 3 spare), 3-band compressor, **glue bus compressor (parallel mix, sidechain HPF)**, M/S width, crossfeed, noise-shaped dither, BS.1770 loudness meter, SRC. See `docs/DSP.md` | host-tested (incl. ASan/UBSan); not run on a device |
| `include/hanacx/` | `crossfade.hpp` (native crossfade mixer), true-peak limiter, TPDF dither, rate policy, lock-free `spsc_ring.hpp` (tested incl. TSan); `oboe_sink.hpp` | core tested; included in Android APK build, physical Oboe runtime not verified |
| `app/src/main/cpp/` | JNI engine: ring -> in-app SRC -> DSP -> `OboeSink` (limiter/dither off in bit-perfect mode, pause ramp, flush on seek, EOS flush, device-loss flag, software volume, >2 ch downmix) | host-tested against a fake Oboe device + fake JNIEnv (`tests/test_engine.cpp`, incl. ASan/UBSan); **not run on a device** |
| `app/.../audio/` | `NativeEngine` (JNI), `NativeTrackPlayer` (MediaCodec decoder thread, PCM 8/16/24/32/float, 1-8 ch), `PlaybackEngine` (state, DAC routing, device-loss handling), `Dsp.kt` | compiled by the successful Android Gradle APK build; physical-device runtime not verified |
| `app/.../PlaybackService.kt` | foreground media service: wake lock, audio focus, MediaSession, notification, unplug -> pause | not run |
| `app/.../HanacBridge.kt`, `assets/native-bridge.js` | WebView <-> native bridge (`window.HanacNative`, bridge version 5) | JS tested with mocks (`tools/test_native_bridge.js`); Kotlin compiled in the Android APK build; device bridge behaviour not verified |
| `assets/native-ui.js` | Settings > Audio > **Native Playback** panel; makes `hxAudio.audioEl` a facade over the native engine; Sound Lab -> native DSP mapping | `tools/test_native_ui.js` (mapping) + `tools/test_native_page.js` (real page in Chromium with a mock bridge) |
| `rust/` | **Rust crate `hanacx-rs`** (std-only, C ABI): EBU R128 loudness / ReplayGain / true peak, tag parsers (ID3, FLAC, Ogg, MP4), FFT / STFT / soft masks, waveform overview, multi-threaded batch. `docs/RUST.md` | 62 unit tests + C++/Rust boundary test; Android target builds and APK link verified in CI; device runtime not verified |
| `include/hanacx/rust/` | `hanacx_rs.h` (C ABI, ABI-version handshake) + `hanacx_rs.hpp` (exception-free RAII wrapper) | host-tested (gcc, clang, ASan/UBSan, TSan) |
| `app/src/main/cpp/native_analysis.cpp`, `app/.../audio/NativeAnalysis.kt` | JNI shim + Kotlin wrapper for the Rust library (stubs when built without Rust, `NativeAnalysis.available == false`). The Library workflow does not call these analysis APIs yet | shim host-tested against a fake `JNIEnv`; wrapper + shim + Rust pass the JVM smoke test; Kotlin sources compile in the Android APK build; ART / device runtime not verified |
| `tools/build_rust_android.sh` | builds `libhanacx_rs.a` for arm64-v8a / armeabi-v7a / x86_64 (called by Gradle `buildRust`) | executed by the successful Android APK workflow for configured ABIs |
| `tools/test_smooth.js` | Node test for `assets/js/patches/smooth-patch.js` | tested with mocks |

## Build the APK
- GitHub: Actions -> **android-apk** -> Run workflow -> download artifact `HANAC-X-debug-apk`.
- Local: open the folder in Android Studio (JDK 17), then Build > Build APK(s). Run `gradle wrapper` once to create `gradlew`.
- The Rust library is built automatically when `cargo` is on PATH (`rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android`). `-PskipRust=true` builds without it; `-PrequireRust=true` fails instead of silently skipping it (CI uses this).

## Test the core
```
cmake -B build && cmake --build build && ctest --test-dir build --output-on-failure
# with the Rust crate (needs cargo): cmake -B build -DHANACX_WITH_RUST=ON ...   (sanitizers: -DHANACX_SANITIZE=asan | tsan)
# benchmarks (Release): build/bench_core_modules  build/bench_dsp_modules   and   cd rust && cargo run --release --example bench
node tools/test_smooth.js
node tools/test_native_bridge.js
node tools/test_native_ui.js
node tools/test_native_page.js      # needs playwright + Chromium; runs the real index.html against a mock HanacBridge
```
`tests/test_engine.cpp` builds the real `native_engine.cpp` against `tests/fake_oboe` + a fake `JNIEnv` (needs a JDK's `jni.h`; skipped by CMake when none is found).

## Background playback (foreground service)
The page's `<audio>` events are mirrored to `PlaybackService` (`native-bridge.js`), so the app keeps playing with the screen off, in the
background or with the foldable closed. Notification buttons (prev/play-pause/next/stop), headset buttons, audio focus and
"unplug -> pause" are handled by the service. Some OEM battery savers still kill apps: ask the user to exempt HANAC-X.

## Native output (Oboe) - how it is wired
Settings > Audio > **Native Playback** (switch `nativeOboeBackendRequested`): library files that the system chooser handed to the app are decoded
in Kotlin and played through Oboe instead of the page's `<audio>` + Web Audio chain. `native-ui.js` gives `hxAudio.audioEl` a facade
(`src/play/pause/currentTime/duration/paused/ended` + events), so the page's own play/pause, seek bar, next-track and the notification keep working.
Radio/synth, files the app did not get from the chooser, and decoder errors fall back to the web path automatically.
Path: `NativeTrackPlayer` (decode, float) -> [downmix >2 ch] -> [in-app Kaiser-sinc SRC] -> `SpscRing` -> `DspChain` (+ software volume) -> pause ramp -> `TruePeakLimiter` -> noise-shaped dither -> `OboeSink`.
- **Rate policy.** Shared-mode AAudio reports the *requested* rate even when AudioFlinger resamples, so the engine does not ask for the file's rate: it opens
  at the device's native mixer rate (rate unspecified) and converts in-app only when that differs from the file. `status().resampled` / `srcRate` / `rate` tell you which.
- **Bit-perfect** (Android 14+, USB DAC, <=2 ch): picks a BIT_PERFECT mixer format at the file's rate, limiter/dither/DSP/volume OFF. `status().bitPerfect` is true only when
  the engine confirms untouched samples, no resampling, the routed format/rate, **and** the decoder kept all bits of the source (`depthTruncated` is reported otherwise). If the device rate differs the engine drops to the normal path.
- **Device loss** (USB DAC unplugged): the stream is not reopened automatically (that would send the music to the phone speaker). Playback pauses, `status().deviceLost` is set, and resume restarts at the saved position with fresh routing.
- **End of stream**: the SRC tail is flushed (`nEndOfStream`), so the last ~1-2 ms is no longer lost; silence after EOS is not counted as an underrun.
- **Sound Lab -> native** (`mapDsp`, unit-tested): the five tone filters (mud cut 280 Hz, bass shelf, mid 1 kHz, treble shelf 10 kHz, clarity 2.8 kHz), the True PEQ (up to 32 bands; legacy `eq10` only when there is no PEQ), loudness-match trim, stereo width (+ the web's `1/sqrt(w)` normalisation), monitor gain, limiter on/ceiling, bypass.
  De-esser, bass exciter, **glue (own native stage with parallel mix + sidechain high-pass, ported from the web worklet)**, 3-band multiband (web constants), ReplayGain, playback speed and the spectrum/waveform feed run natively too (see `docs/DSP.md`).
  **Not applied to native playback:** stage/depth/height/room reverb, the IR convolver and the air exciter. While a native track plays, `native-ui.js` sets `html.hx-native-on` and the page hides those controls (rows marked `data-hx-web-only`, plus a note); they come back when playback returns to the web path. Crossfeed is mapped natively. Monitor gain is not applied while Sound Lab is bypassed.
- Web gapless/crossfade is switched off while a native track plays (it would cut the track's end). Native gapless works between files with the same channel count (other rates are converted, see Native crossfade; `queueNext`); a seek in the last ~1 s before the hop is honoured (hop cancelled, old file restarts at the target, next file re-queued).
- **Native crossfade** (Settings > Gapless / Crossfade > Crossfade, length 1-12 s; bridge v4 `setCrossfade`). Done on the producer side with ONE decoder at a time: from `duration - fade - 1.5 s` the decoder holds the tail of the current file in the engine (`include/hanacx/crossfade.hpp`, <= 16 MB) instead of writing it; when the file really ends, the part before the fade goes to the ring and the next file's first frames are blended with the held tail (equal-power, like the web deck) inside `nWrite`, before downmix/SRC/DSP/limiter. The tail runs to the real end of the file, so a wrong container duration cannot cut the fade. The page queues the next file `fade + 6 s` before the end; the page/notification switch to the new track in the middle of the fade. Fade is capped at 1/3 of either track (like the web), seek during a fade drops it, a next file shorter than the fade finishes the fade-out against silence.
  **Different sample rates:** the stream keeps the FIRST file's rate; the next file is converted to it in the engine (Kaiser-sinc `Resampler::High`, producer side, `nSetInputRate`) before the crossfade/downmix/SRC, so gapless and crossfade also work between e.g. 44.1 and 48 kHz files (not in bit-perfect mode, where the stream rate is the file's rate; the last ~1 ms of a converted file is not flushed at a hop). Limits: both files need the same channel count (else plain cut / web advance); not in bit-perfect-critical use (the mix changes samples, bit-perfect badge stays on only outside the fade); ReplayGain is per track: the page sends the next file's RG when queueing it (`setNextReplayGain`), the engine moves its one global gain from the old to the new value along the fade (Kotlin follows the device's played position) and the mix pre-compensates (`Crossfader::arm` ratio), so each track keeps its own loudness; unknown RG or bit-perfect = no compensation; fade length is in source time (playback speed shortens/lengthens it); needs decode much faster than real time during the ~fade+1.5 s capture burst (ring only holds ~1 s).
  Tested on host only (`tests/test_crossfade.cpp`, `tests/test_engine.cpp` case 9, page test 7b); **not run on a device**, the Kotlin side is not compiled against the SDK.
- AutoEq import: Sound Lab, True PEQ, button "นำเข้า AutoEq" loads an AutoEq / Equalizer APO `ParametricEQ.txt` (PK, LS/LSC, HS/HSC, LP/HP; BW-Oct converted to Q; max 32 filters, gain +-18 dB). Notch / band-pass / all-pass and `GraphicEQ.txt` are skipped with a warning. The file's Preamp line is not applied: the engine auto-preamp already lowers the level by the largest boost. Shelf Q from the file is ignored (the engine uses Q 1/sqrt2 for shelves). Parser tested on host (`tools/test_autoeq.js`); the picker button is **not run on a device**.
- Volume in bit-perfect mode: the Volume slider (Settings, native panel) switches to the SYSTEM media volume (`AudioManager` STREAM_MUSIC, via `setSystemVolume` / `getSystemVolume`) while the stream is really bit-perfect, so the samples stay untouched; the label changes to "Volume (ระบบ / DAC)", the slider follows the hardware volume keys (polled 1 Hz), and the software volume (separate value) comes back when bit-perfect ends. Steps are the system's (~15), and a software gain is deliberately NOT added in bit-perfect (it would change the samples). Page logic tested on host (`tools/test_native_page.js` 8b); the Kotlin side is **not compiled / run on a device**.
- Not done: 24-bit packed mixer formats.
- Position stays exact across speed changes (`PositionMap`, `tests/test_posmap.cpp` + `tests/test_engine.cpp` case 8).

## Verify on device (nothing below has run on hardware)
1. Build (`android-apk` workflow or Android Studio; NDK + CMake 3.22.1 from the SDK manager). The Kotlin has only been type-checked against stubs, so expect to fix API-level lint/compile findings first.
2. Settings > Audio > Native Playback on, play a FLAC. Check the status card: rate/format lines, `underruns` stays 0, pause/seek do not click, `adb shell dumpsys media.audio_flinger` shows the expected mixer rate.
3. With a USB DAC: tick Bit-perfect; the card must say BIT-PERFECT and the DAC's display should match the file's rate. Unplug mid-track -> playback pauses; replug, press play -> continues.
4. From the WebView console: `HanacNative.status()`, `HanacNative.dac()`.

## Known limits of the WebView build
- Files that were not picked through the chooser (or any radio/synth source) still play through Web Audio: no bit-perfect there.
- `showDirectoryPicker` is not available in WebView; library folders use the native SAF picker (`HanacNative.pickFolder()` + `library()`), and picked files use ACTION_OPEN_DOCUMENT and are remembered across restarts (limit: Android keeps ~512 persistable grants per app, so prefer folders for big libraries).

## Signed release APK
1. `keytool -genkeypair -v -keystore hanacx.jks -alias hanacx -keyalg RSA -keysize 2048 -validity 10000` (keep the file and passwords safe; losing them blocks updates).
2. GitHub -> Settings -> Secrets: `HANACX_KEYSTORE_B64` (`base64 -w0 hanacx.jks`), `HANACX_KEYSTORE_PASSWORD`, `HANACX_KEY_ALIAS`, `HANACX_KEY_PASSWORD`.
3. Actions -> **android-release** -> Run workflow (or push a `v*` tag) -> artifact `HANAC-X-release-apk`.
Local: set the same four values as env vars / gradle properties (`HANACX_KEYSTORE` = path) and run `gradle assembleRelease`.

## Offline web dependencies

`assets/index.html` loads Tailwind 3.4.17 (Play build), Lucide 0.454.0 and the font CSS only from `assets/vendor/`. There is **no CDN fallback**: a remote script would run in the same page as `window.HanacNative` / `HanacBridge`. A `Content-Security-Policy` meta tag also limits scripts to the app's own files (+ inline/blob, needed by Tailwind and the AudioWorklets).
`python3 tools/fetch_vendor.py` downloads the files (needs network once; fonts are rewritten to local woff2). Gradle runs it before every build (`fetchVendor`, skipped when the files exist or with `-PskipVendor=true`) and the build fails if it cannot. Commit `assets/vendor/` (including `fonts.css` + `fonts/`) so builds work without network and the app works offline from the first launch.

## Web app layout (`app/src/main/assets/`)

`index.html` holds only the markup and the `<link>`/`<script>` tags. **Load order is the order of the tags in `index.html`** - all scripts are classic (non-module) scripts sharing one global scope, and later files patch functions defined by earlier ones, so keep the order when moving or adding a file.

| Path | Contents |
|---|---|
| `css/*.css` | base stylesheet split by section (themes, surface/typography, layering, mobile-fit, adaptive layout, Now Playing) |
| `css/patches/rNN-*.css` | later additive style layers, one per revision (`rNN` = the revision that introduced it) |
| `js/core/` | app state, `hxAudio` engine, tabs (Library / Sound Lab / Settings), the big engine + Sound Lab bridge IIFE |
| `js/audio/` | worklets and DSP features (master stage, 3-band dynamics, dynamic EQ, crossfeed, IR loader, LUFS, quick lab) |
| `js/features/` | i18n, radio, folder scan + lyrics import, media session, Player Pack A |
| `js/ui/` | layout, Now Playing and Sound Lab UI helpers |
| `js/patches/rNN-*.js` | later additive script layers (same naming as the CSS patches); `smooth-patch.js` is covered by `tools/test_smooth.js` |

Still inline in `index.html` on purpose: the theme flash guard (must run before first paint) and the `type="module"` backend loader (a module script cannot be loaded from `file://`, which `tools/test_native_page.js` uses).
Files that stay large because they are single closures with shared private state: `js/core/engine-sound-lab-bridge.js` and `js/features/i18n.js` (data table).

## License

Apache License 2.0 - see `LICENSE` and `NOTICE`. Third-party components: `THIRD_PARTY_NOTICES.md`.

**Vocal tools (r-next):** Sound Lab > Vocal & Clarity now has *Vocal Drive* (loudness-matched harmonic saturation of the centre vocal band) and a *Doubler* (stereo ADT), on both the web path and the native chain (layout v5, 265 floats). Tests: `tests/test_dsp.cpp` (section 12), `tools/test_vocal_worklet.js`, `tools/test_native_ui.js`.
