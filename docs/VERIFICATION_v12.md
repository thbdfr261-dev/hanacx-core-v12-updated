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
