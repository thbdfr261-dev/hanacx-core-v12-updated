# Changelog

## v12

### Added
- **Rust crate `rust/` (`hanacx-rs`)** behind a hand-written C ABI (`include/hanacx/rust/`): EBU R128 / BS.1770-4 loudness with LRA, 4x true peak and ReplayGain 2.0; album pooling; ID3v1/v2, FLAC, Ogg Vorbis/Opus and MP4 tag + cover parsers; FFT, STFT, soft masks; waveform overview; deterministic multi-threaded batch. See `docs/RUST.md`.
- JNI shim `native_analysis.cpp` and Kotlin `NativeAnalysis` (not called by the app yet).
- `docs/ARCHITECTURE.md` (language per layer), `docs/RUST.md`, `docs/PERFORMANCE.md`.
- `test_rt_safety` + `tests/rt_guard.hpp`: the real engine's audio callback is run on the fake Oboe device thread under a glibc interposer that counts malloc/free, mutex locks, condvar waits and sleeps; 0 allowed. Scenarios: bit-perfect, full DSP chain + SRC, mono / 5.1, control-API churn while playing, underrun. The detector is self-tested (and mutation-checked by injecting violations into `render()`). Linux/glibc, no sanitizer.
- Loudness channel-layout tests (`channel_layouts_*` in `rust/src/loudness.rs`, 1-8 channels): weight table pinned, each channel measured end-to-end reads its BS.1770 weight, LFE ignored, identical programme sums the weights, left/right symmetry, per-channel power addition. `channel_weights` now documents the assumed channel ORDER (WAVE / Android mask order); 3, 4 and 7 channels are ambiguous and remain assumptions. Not yet run: no Rust toolchain in the authoring sandbox, so these need the first CI pass (`cargo test`, `cargo fmt --check`, `cargo clippy -D warnings`).
- `test_dsp_parity` now runs at 44.1 / 48 / 96 / 192 kHz (`./test_dsp_parity [rate...]`).
- Parity tests against a frozen v11 copy (`tests/reference/hanacx_v11`): `test_core_parity`, `test_dsp_parity`; benchmarks `bench_core_modules`, `bench_dsp_modules`.
- CMake options `HANACX_WITH_RUST`, `HANACX_SANITIZE=asan|tsan`, `HANACX_REQUIRE_JNI`.
- Gradle: `buildRust` task, `-PskipRust`, `-PrequireRust`.

### Changed (C++)
- Vectorised DSP (portable 16-byte vector extensions): EQ x2.7-2.8, 3-band compressor x2.1, exciter x2.3, Vocal Drive x2.0, doubler x1.6, resampler x2.2-4.0, spectrum x3.8, SPSC ring x1.3; whole chain x1.6 (typical) / x2.1 (everything on) on the x86 test VM. ARM not measured. Table and the differences to v11: `docs/PERFORMANCE.md`.
- Android CMake: `-O3`, thin LTO, `-fno-math-errno -fno-trapping-math`, hidden visibility, `--gc-sections`, 16 KB page alignment, NEON on armeabi-v7a. Never `-ffast-math`.
- CI: gcc / clang / ASan+UBSan / TSan with Rust, separate Rust job (fmt, clippy, tests, MSRV 1.77), Android target compile check, Android builds with `-PrequireRust=true`.

### Fixed
- **Loudness meter read 0.043 dB low at 48 kHz** (RLB numerator was normalised by a0; the standard uses `{1, -2, 1}`). The UI LUFS readout changes by that amount.
- **End of stream with an input-rate converter** (gapless / crossfade across different sample rates) could drop the converted frames still pending while the ring was full, and the converter's filter tail. Regression test 9h.

### Not changed on purpose
- True-peak limiter: a rewrite measured x1.01, so v11's code was kept.
- No Rust in the audio callback (see `docs/ARCHITECTURE.md`).

### Known gaps
- Nothing was built with the Android SDK/NDK, run on a device, or measured on ARM. `NativeAnalysis.kt` was compiled with Kotlin 2.0.21 and run on a desktop JVM only; the Gradle edits were never executed.
