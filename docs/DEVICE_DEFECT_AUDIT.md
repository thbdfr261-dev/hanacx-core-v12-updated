# HANAC-X Device Defect Audit

Audit date: 2026-12-01
Repository: `ravisut3203-ctrl/hanacx-core-v12-updated`
Audited branch: `main`
Audited source revision: `0b69d6d5ab1398c173c35389c0640daeee1a550d`

This is a source-code audit based on the reported POCO screenshots and symptoms. It is **not** a claim that the listed defects have been fixed or that physical-device behavior has been verified.

## Findings

### Confirmed from source

| Priority | Area | Evidence in current source | Finding |
|---|---|---|---|
| P0 | Android app-audio capture | `MainActivity.kt` registers `HanacBridge`; `native-bridge.js` wraps it as `HanacNative`. Capture UI instead checks `window.AURA_CAPTURE` / Flutter bridge names. `navigation-radio-window.js` falls back to `navigator.mediaDevices.getDisplayMedia()`. There are no `AudioPlaybackCaptureConfiguration` or `MediaProjection` references in the Android source tree. | The advertised Android playback-capture path is not wired to a native capture implementation. A checkbox cannot make WebView's Tab/Window capture API appear. |
| P0 | Oboe status and integration | Oboe output code and JNI exist (`NativeEngine.kt`, `native_engine.cpp`, `oboe_sink.hpp`). The Settings capture card checks for `window.AURA_CAPTURE`, which is a different API from the existing Oboe playback bridge `HanacNative`. | Oboe file playback and Android app-audio capture are separate capabilities; the current Settings panel conflates their status. The source comment in `native_engine.cpp` also says physical-device operation remains untested. |
| P1 | Local library tags | `LibraryStore.Item` and `libraryJson()` expose only name, size, path and modified time. `importNativeLibrary()` labels the artist as `Local Audio File` and derives album from the containing folder. | Android SAF folder scanning does not extract embedded title/artist/album tags, so artist and album pages are low quality. |
| P1 | Folder view | `importNativeLibrary()` creates tracks but does not build the same folder count/size data that the browser import path builds. | Folder grouping/counts can be incomplete after Android SAF scanning. |
| P1 | Cover timing | Library rendering uses `getTrackArtwork()`; the normal play action calls `lookupTrackArtwork()`. The Android SAF import path does not initiate the same artwork lookup for every imported track. | Cover art may appear only after the user presses Play. |
| P1 | Lock-screen artwork | `media-session.js` creates `MediaMetadata` without an `artwork` property. `PlaybackService.refresh()` sets title, artist and duration only; the notification builder has no large icon. | Album art is not supplied to the web Media Session or Android MediaSessionCompat notification. |
| P1 | Splash / launch transition | `MainActivity.kt` overlays a full-screen `ImageView` using `R.drawable.cover`, scaled with `CENTER_CROP`, then fades it after the page loads. `splash_bg.xml` uses a white background and the same image. | This matches the reported expanding/boxed portrait image and white launch screen. |
| P2 | System navigation/status bars | `themes.xml` sets only the window background; it does not set dark status/navigation bar colors or disable light system-bar icon mode. | Android system bars can retain a light/white appearance independent of the web page theme. |

### Requires device/runtime evidence before changing playback code

| Priority | Area | What is known | What is not yet proven |
|---|---|---|---|
| P0 | Music/radio stops after about 0.5 seconds | Local files and radio both use the shared Web Audio media-element path by default. The current `error` listener only flips `state.isPlaying` and does not retain the media error code, network state, ready state, or buffered range. Radio uses external stream URLs while the shared media element has `crossOrigin='anonymous'`. | The exact stopping cause. Possible areas to distinguish include media-element errors, unsupported stream/container/codec, CORS-tainted Web Audio output, Android audio focus/route changes, and native Oboe start failures. None is confirmed by the screenshots alone. |
| P0 | Native Oboe playback on POCO | The C++ Oboe sink opens an output stream; CI/host tests have passed previously. | Whether the POCO device actually opens the stream, keeps the callback alive, receives PCM, and produces non-silent output. No physical-device Oboe trace was supplied. |
| P1 | JavaScript template-literal render error | The app uses many template-literal render functions across core and patch scripts. | The exact file/line/stack trace that throws at runtime. Capture a WebView console stack before editing templates. |
| P2 | Layout movement / animation | Page navigation rebuilds the app viewport and several layers add transitions/animations. | Which specific component causes the observed jump or icon-size change on the user's device; this needs a screen recording or layout trace. |

## Platform requirements for the missing capture implementation

Android playback capture is not the browser `getDisplayMedia()` API. The Android implementation requires user-approved MediaProjection, an AudioRecord configured with AudioPlaybackCaptureConfiguration, and the relevant foreground-service declaration when targeting Android 14+. Only playback that meets Android capture-policy and usage rules can be captured; some applications can disallow capture.

Official Android references:
- https://developer.android.com/media/platform/av-capture
- https://developer.android.com/media/grow/media-projection
- https://developer.android.com/reference/android/media/AudioPlaybackCaptureConfiguration

## Recommended repair order

1. Restore reliable audible playback first. Add diagnostic capture for HTMLMediaElement events/errors, AudioContext state, radio source URL class (without recording PCM), native Oboe status/error, and audio-route changes. Reproduce on POCO with one local MP3/FLAC and one known-good direct radio stream before selecting the actual fix.
2. Implement the Android Playback Capture feature as a separate MediaProjection + AudioRecord path, connect it to the existing Android bridge, and report explicit permission/active/error states. Do not show Browser Tab/Window capture as the Android route.
3. Fix and verify Oboe playback separately from capture. Preserve a reliable Web Audio fallback and show the real native open/decoder errors.
4. Improve SAF metadata extraction (title, artist, album, duration, embedded cover) and folder aggregation.
5. Load artwork before playback and pass it to both Web Media Session and Android MediaSessionCompat/notification.
6. Replace the full-screen portrait splash with a restrained dark branded transition; set Android status/navigation bars to a dark palette.
7. Stabilize page/tab transitions and icon dimensions after confirming the exact components that jump; run a JavaScript syntax/template render pass and resolve the actual runtime stack trace.

## Validation boundary

No application source was changed by this audit document. No new APK was built by this audit document. Do not treat the previous CI success as proof that the above device-reported problems are fixed. The next build must be tested on the POCO for local playback, radio playback, Oboe state/output, Playback Capture consent and PCM flow, lock-screen artwork, library tags/covers, splash, and system-bar colors.
