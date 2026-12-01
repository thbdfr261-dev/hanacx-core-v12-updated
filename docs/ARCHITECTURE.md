# HANAC-X architecture: which language for which layer

Rule of thumb used for every decision below: **the language is chosen by the constraint that dominates the layer**, not by preference.

| Layer | Language | Dominant constraint | Where |
|---|---|---|---|
| Audio callback: ring, resampler, DSP chain, true-peak limiter, dither, Oboe sink | **C++17** (header-only) | hard real time: no allocation, no locks, no unwinding, deterministic cost; Oboe is a C++ API | `include/hanacx/`, `app/src/main/cpp/native_engine.cpp` |
| JNI glue (both engines) | **C++** | must sit next to the code it calls, no extra FFI hop, no exceptions across JNI | `native_engine.cpp`, `native_analysis.cpp` |
| Parsers of untrusted bytes (ID3 / FLAC / Ogg / MP4 tags) | **Rust** | memory safety on hostile input (files from the internet) | `rust/src/tags/` |
| Offline analysis: EBU R128 loudness + ReplayGain, album pooling, waveform overview, FFT / STFT, soft masks for stem post-processing | **Rust** | correctness + throughput off the audio thread, easy multi-threading without data races | `rust/src/{loudness,fft,stft,mask,peaks,batch}.rs` |
| Rust <-> C++ boundary | **C ABI**, hand-written header | stable, reviewable, no code generator in the build | `include/hanacx/rust/hanacx_rs.h` (+ `.hpp` RAII wrapper) |
| Android platform: MediaCodec decoding, foreground service, SAF, audio focus, DAC routing, WebView bridge | **Kotlin** | it is the platform's native language; the APIs are Java/Kotlin only | `app/src/main/java/` |
| UI, Web Audio fallback path, Sound Lab | **JavaScript / HTML / CSS** | the product's UI; shared with the web build | `app/src/main/assets/` |
| Build and CI | **Gradle, CMake, Cargo, GitHub Actions** | each tool owns its own language's build; Gradle drives the other two | `app/build.gradle.kts`, `CMakeLists.txt`, `rust/Cargo.toml`, `.github/workflows/` |
| Model training / stem separation research (HANAC-X separation network) | **Python** (outside this repository) | ecosystem. `rust/src/{stft,mask}.rs` are written to post-process a model's magnitude estimates (soft masks that sum to 1); **no model is wired into the app yet** | not part of this repo |

## Data flow

```
                       +------------------------ Kotlin ------------------------+
 file / SAF stream --> | NativeTrackPlayer (MediaCodec decode, float PCM)         |
                       |    |                                   |                |
                       |    | PCM                               | head of file   |
                       |    v                                   v                |
                       | NativeEngine (JNI) -----------   NativeAnalysis (JNI) ---+--+
                       +----|--------------------------------------------------- +  |
                            v                                                        v
        C++ audio core:  SpscRing -> [SRC] -> DspChain -> limiter -> dither -> Oboe   Rust crate (libhanacx_rs.a, C ABI)
        (real-time, no Rust inside)                                                   loudness / ReplayGain, tags, waveform,
                                                                                      FFT/STFT/masks, batch (threads)
```

The two native halves share **no memory and no threads**. Rust is only ever called from worker threads (library scan, analysis, tag
reading); the audio callback never calls into it.

## Why not Rust in the audio callback

This is a judgement, not a measurement. Nothing was ported and benchmarked.

* The audio thread's guarantees (no allocation, no locks, no unwinding) are enforced today by code review and by the C++ parity / sanitizer
  tests. A Rust callback would need `no_std`-style discipline plus a second toolchain on the hot path, and `panic = unwind` across an
  Oboe callback is not acceptable (abort is the only safe alternative).
* The C++ chain is already pinned against a frozen v11 reference (`tests/reference/hanacx_v11`) by parity tests; a rewrite would have to
  re-earn that, for a gain that the measurements (`docs/PERFORMANCE.md`) say is better spent on vectorising the C++.
* The things Rust is best at here (parsing hostile input, long-running analysis with threads) are not on the audio thread at all.

## Why not C++ for the parsers

Tag parsers read attacker-controlled bytes (a downloaded file). Rust removes the out-of-bounds / use-after-free class by construction:
`#![forbid(unsafe_code)]` is set in every module except `ffi.rs`, and every FFI function is wrapped in `catch_unwind`. The parsers are also
tested with every truncation and every suffix of valid files plus deterministic mutation (`rust/src/tags/tests.rs`).

## Boundary rules (enforced by tests in `tests/test_rust_ffi.cpp` and `tests/test_native_analysis.cpp`)

1. Plain `#[repr(C)]` structs with a leading `struct_size`; opaque handles with `*_new` / `*_free`; no Rust types, no `String`, no callbacks.
2. Every call returns a status code; a panic becomes `HXR_ERR_PANIC`, never unwinding into C++ or the JVM.
3. Sizes are `size_t` / `usize` and all arithmetic is checked, so a 32-bit ABI (armeabi-v7a) behaves like a 64-bit one.
4. ABI version handshake (`hxr_abi_version()`): a mismatch makes `NativeAnalysis.available` false instead of calling a different layout.
5. Without the Rust library the app builds and runs unchanged (`-PskipRust=true`, or no `cargo` on the build machine): the JNI shim compiles to stubs.

## Code-generation policy (C++)

`-O3 -fno-math-errno -fno-trapping-math -ffunction-sections -fdata-sections -fvisibility=hidden`, thin LTO, `-Wl,--gc-sections
-Wl,--exclude-libs,ALL`, `-Wl,-z,max-page-size=16384` (Android 15 devices with 16 KB pages refuse 4 KB-aligned libraries), and
`ANDROID_ARM_NEON=TRUE` for armeabi-v7a. **Never `-ffast-math`**: the chain scrubs NaN/Inf with `isfinite()` and relies on exact IEEE
denormal behaviour; the vector code uses GCC/Clang vector extensions (16-byte `v4f` / `v2d`, no intrinsics), so one source builds for x86,
arm64 and armv7+NEON.
