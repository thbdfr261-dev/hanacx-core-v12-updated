# v12 verification record

What was actually executed, where, and what was not. Update this file when you run the real thing.

## Executed in the authoring sandbox (Linux, g++ 13, no cmake, no JDK headers, no Rust toolchain)
Built with plain `g++` (a local minimal `jni.h` stub stood in for the JDK headers; it is not part of the repo).

| Test | Result |
|---|---|
| test_core, test_ring, test_dsp, test_posmap, test_crossfade, test_resampling_writer | pass (18 / 9 / 84 / 9 / 19 / 4 checks) |
| test_core_parity (v11 vs v12) | pass, 39 checks |
| test_dsp_parity at 44.1 / 48 / 96 / 192 kHz | pass, 162 checks; 48 kHz results identical to the previous single-rate test |
| test_engine (real native_engine.cpp on the fake Oboe device) | pass, 55 checks |
| test_rt_safety (no malloc / free / lock / sleep on the audio thread) | pass, 19 checks, -O1 / -O2 / -O3, repeated 5x; detector mutation-checked |
| ASan + UBSan: all of the above except rt_safety | pass, 0 reports |
| TSan: test_ring, test_engine, test_resampling_writer | pass, 0 warnings |

## NOT executed (needs your machine / CI)
- The CMake wiring itself (`test_rt_safety` target) and `ctest`: no cmake in the sandbox.
- `test_native_analysis_stub`, `test_native_analysis`, `test_rust_ffi`, the JVM script: need a real JDK / Rust.
- All Rust: `cargo test`, `cargo fmt --check`, `cargo clippy -D warnings`, MSRV 1.77. The new `channel_layouts_*` tests in `rust/src/loudness.rs` have never been compiled.
- Anything on a phone: Oboe / AAudio / USB DAC behaviour, MediaCodec channel order.
- Real MP3 / FLAC / M4A files (all tag tests use generated files).

## Known assumptions (not bugs, not proven)
- Channel order for loudness weights is WAVE / Android mask order. 3, 4 and 7 channels are ambiguous; for a 7-channel source in ffmpeg's 6.1 order the right surround would get 0 dB instead of +1.5 dB.

## First CI run on GitHub (v12-updated) and the fixes that followed
Passed there: native asan-ubsan, native tsan, rust 1.77, rust-android-targets, web-patch, `cargo fmt --check` (including the new Rust tests), and in release-gcc every ctest
except `rt_safety` (core, ring, dsp, posmap, crossfade, resampling_writer, core_parity, dsp_parity, engine, native_analysis_stub, rust_ffi, native_analysis, rust_unit_release, rust_unit_debug).
Failed, and what was changed (fixes below are NOT yet confirmed by a second CI run):
1. rust (stable) clippy: `needless_range_loop` at `rust/src/fft.rs` (pre-existing code, newer clippy than 1.77). Loop now iterates `self.bitrev.iter().enumerate()`; same behaviour.
2. native (release-clang): `tests/rt_guard.hpp` defined `posix_memalign` before clang's `mm_malloc.h` declared it without `noexcept`. `<mm_malloc.h>` is now included first.
3. native (release-gcc): `rt_safety` check "operator new / delete is caught" failed, every other check incl. all 11 engine scenarios passed (0 violations). Most likely the compiler removed the probe's unobserved `new`/`delete` pair; the probes now store the pointer in a volatile variable. Hypothesis only: it did not reproduce with g++ 13 locally.
