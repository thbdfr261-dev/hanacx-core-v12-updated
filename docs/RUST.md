# hanacx-rs: the Rust companion crate (`rust/`)

std-only (no third-party crates), `staticlib` + `rlib`, `panic = unwind` (so `catch_unwind` works at the FFI), fat LTO, `rust-version = 1.77`,
edition 2021. `#![forbid(unsafe_code)]` in every module except `ffi.rs`. 27 `hxr_*` C functions, declared by hand in
`include/hanacx/rust/hanacx_rs.h`; `hanacx_rs.hpp` is an exception-free RAII wrapper. JNI stays in C++ (`app/src/main/cpp/native_analysis.cpp`),
Kotlin sees `com.hanacx.player.audio.NativeAnalysis`.

## Modules

| Module | What | Notes |
|---|---|---|
| `loudness.rs` | ITU-R BS.1770-4 / EBU R128: K-weighting, 400 ms blocks at 75 % overlap, -70 LUFS absolute and -10 LU relative gates, loudness range (EBU TECH 3342), 4x oversampled true peak (32-tap Kaiser sinc), ReplayGain 2.0 (-18 LUFS), `merge` for album pooling | streaming: push any chunk size; non-finite samples count as 0; memory is bounded (block cap) |
| `tags/` | ID3v1, ID3v2.2 / 2.3 / 2.4 (unsynchronisation, extended header, all encodings, TXXX / USLT / APIC), FLAC, Ogg Vorbis / Opus (multi-page packets, `METADATA_BLOCK_PICTURE`, R128 gain), MP4 `ilst` / `mvhd` / `----` | returns what is readable and sets `truncated` instead of failing |
| `fft.rs` | complex and real FFT (f64) | |
| `stft.rs` | sqrt-Hann STFT / inverse (COLA, perfect reconstruction) | `forward_into` / `inverse_into` for allocation-free use |
| `mask.rs` | soft ratio / Wiener masks that sum to 1, `separate`, `si_sdr` | for post-processing a separation model's magnitude estimates |
| `peaks.rs` | waveform min/max overview, log-frequency spectrum bins | |
| `batch.rs` | `parallel_map` on `std::thread::scope` (deterministic order, panic-contained), `analyze_album`, `parse_tags_many` | |
| `ffi.rs` | the C ABI | the only `unsafe` in the crate |

## FFI conventions

* Leading `struct_size` in every `#[repr(C)]` struct. Single-struct outputs copy `min(caller, library)` bytes; array outputs use the full layout.
* Status codes `HXR_OK = 0 .. HXR_ERR_PANIC = 7`; `hxr_status_string()` for logs.
* `hxr_abi_version()` must equal `HXR_ABI_VERSION` (`hanacx::rs::abiOk()`); `NativeAnalysis.available` is false otherwise.
* Never call from the audio callback.

## Build

| How | Command |
|---|---|
| Crate alone | `cd rust && cargo test --release && cargo clippy --all-targets -- -D warnings && cargo fmt --check` |
| Host C++ + Rust together | `cmake -B build -DHANACX_WITH_RUST=ON && cmake --build build && ctest --test-dir build --output-on-failure` |
| Android | automatic: `app/build.gradle.kts` task `buildRust` runs `tools/build_rust_android.sh` for arm64-v8a, armeabi-v7a, x86_64 and passes `-DHANACX_RUST_ROOT=app/build/rust` to CMake |
| Android without Rust | `gradle assembleDebug -PskipRust=true` (also the automatic result when `cargo` is not on PATH) |
| CI: refuse to build without it | `-PrequireRust=true` (set in `android.yml` and `release.yml`) |

Needs `rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android` (the script does it when rustup is present).
The crate has no C dependencies and a staticlib needs no linker, so the NDK is optional for the Rust step.

## Using it from Kotlin

```kotlin
if (NativeAnalysis.available) {
    NativeAnalysis.startLoudness(rate, channels)?.use { job ->
        job.push(pcm, 0, frames)                       // any chunk size, any thread (calls are synchronized)
        val r = job.result()                           // integrated LUFS, LRA, true peak, ...
        val rgDb = r?.replayGainDb()                   // -18 LUFS target, clamped to the engine's -24..+12 dB
    }
    val tags = NativeAnalysis.parseTags(headBytes)     // title/artist/album/ReplayGain/...; null if unrecognised
    val cover = NativeAnalysis.tagPicture(headBytes)   // encoded JPEG/PNG bytes or null
    val wave = NativeAnalysis.waveform(pcm, frames, channels, buckets = 800)
}
```
Nothing in the app calls `NativeAnalysis` yet: the wrapper exists, the library scan / UI that would use it is not written.
Tag text is trimmed of leading / trailing whitespace and NULs by the parsers (a title ending in a tab comes back without it).

## What is verified, and what is not

Verified on the build host (x86-64 Linux, 2 vCPU):

* 62 Rust unit tests in debug (overflow checks on) and release; `cargo clippy --all-targets -D warnings` and `cargo fmt --check` clean; clippy's
  `incompatible_msrv` lint reports no API newer than 1.77.
* C++ <-> Rust boundary (`tests/test_rust_ffi.cpp`, 176,419 checks) and the real JNI shim against a faked `JNIEnv`
  (`tests/test_native_analysis.cpp`, 86 checks; `tests/test_native_analysis_stub.cpp` for the no-Rust build), under gcc, clang, ASan + UBSan and TSan.
* The Kotlin wrapper `NativeAnalysis.kt` compiles with Kotlin 2.0.21 (`-language-version 1.9`) and, together with the real JNI shim and the Rust library
  built as a host `libhanacx_jni.so`, passes 223 checks on a real HotSpot JVM 21 under `-Xcheck:jni` with no CheckJNI warnings
  (`tools/test_native_analysis_jvm.sh`, `tests/jvm/`): JNI descriptors match, UTF-16 strings incl. 4-byte emoji round-trip, bad ranges / closed handles are refused,
  4 threads x 30 jobs, and closing a job while another thread pushes. `org.json` is a small stand-in there, not Android's.
* The Rust and C++ loudness meters agree to 0.001 LU (momentary / short-term) on the test signals.
* Loudness behaviour (unit tests): gating of a quiet tail, a two-level programme's loudness range, chunked == one-shot, sample-rate independence, inter-sample true peaks, 5.1 with LFE ignored, channel layouts 1-8 (documented channel order and weights pinned; each channel measured through the filter chain reads 10*log10(weight); LFE ignored; identical programme on all channels sums the weights; left/right symmetry; per-channel power addition), `merge` == concatenation, non-finite samples.

NOT verified (no Android SDK / NDK / network in the build environment):

* Cross-compiling the crate for the three Android targets, and linking it into `libhanacx_jni.so` (`tools/build_rust_android.sh` was only dry-run with a fake NDK tree).
* The Gradle wiring inside the real Android project (no Android Gradle Plugin offline). Only its Rust part was exercised, copied into a stub Gradle 8.14.3 project: `-PskipRust` skips; no `cargo` -> warning and skip; `-PrequireRust=true` without cargo -> fails with a clear message; with cargo, `buildRust` runs the script (which stopped at `rustup target add` because this sandbox cannot download Android targets). The `android { ... cmake { arguments } }` edit was not run. Also not verified: `NativeAnalysis.kt` with the project's own Kotlin 1.9.24 / Android SDK (it was compiled with 2.0.21 in 1.9 language mode against `org.json` stubs), ART's CheckJNI (the JVM's `-Xcheck:jni` is a different implementation).
* The declared minimum Rust version 1.77 (only the API lint above; the `rust` CI job builds with 1.77 and will tell).
* 32-bit behaviour (armeabi-v7a, i686): arithmetic is written to be width-independent, but no 32-bit target was run (the `rust-android-targets` CI job at least compiles i686).
* Comparison against a third-party loudness reference (libebur128 / a certified test set). The EBU test signals were not available; the meter was checked against the standard's reference points (a -23 dBFS-class 997 Hz sine reads -23.0 LUFS, a full-scale mono sine -3.01 LUFS), the true-peak kernel's response was checked numerically in Python, and the C++ meter agrees with it.
* Any real-music behaviour or any phone: all inputs are synthetic or hand-built files.
