# Performance (v12 vs v11)

**What these numbers are.** Wall-clock micro-benchmarks on ONE x86-64 Linux VM (2 vCPU, shared, GCC `-O3` Release), single run each, run-to-run
noise on this machine is roughly +-10-15 %. Inputs are synthetic (noise, sines, pseudo-music). They show how much faster the new code is
than the frozen v11 copy (`tests/reference/hanacx_v11`) **on this CPU with this compiler**. They are not a prediction for a phone, for
real music, or for battery use. **No ARM figure was measured.** The speed-ups come from vector code written with GCC/Clang vector
extensions (16-byte vectors), so ARM NEON is expected to benefit too, but that is theory until it is run on a device.

Rule held throughout: **no change was accepted unless it keeps the output equal to v11** (parity tests, below) and every change that did not
pay was reverted (the limiter rewrite: x1.01, reverted to v11).

## C++ audio core (`build/bench_core_modules`, `build/bench_dsp_modules`)

Cost as % of one core at real time, 48 kHz stereo, 480-frame callbacks. Lower is better.

| Module | v11 | v12 | Speed-up |
|---|---:|---:|---:|
| EQ, 40 bands steady | 1.128 % | 0.398 % | x2.84 |
| EQ, 10 bands steady | 0.272 % | 0.101 % | x2.69 |
| EQ, 10 bands, 1 moving | 0.491 % | 0.334 % | x1.47 |
| 3-band compressor | 0.597 % | 0.288 % | x2.07 |
| Glue compressor | 0.102 % | 0.081 % | x1.27 |
| De-esser | 0.048 % | 0.035 % | x1.37 |
| Bass exciter | 0.199 % | 0.086 % | x2.30 |
| Vocal Drive | 0.343 % | 0.173 % | x1.98 |
| Vocal Doubler | 0.199 % | 0.128 % | x1.55 |
| Stereo width + bass-mono | 0.020 % | 0.021 % | x0.97 (no change) |
| Crossfeed | 0.025 % | 0.024 % | x1.02 (no change) |
| Loudness meter (BS.1770) | 0.041 % | 0.042 % | x0.97 (no change) |
| **Whole chain, typical** (10 EQ + glue + width + crossfeed) | 0.516 % | 0.331 % | **x1.56** |
| **Whole chain, everything on** (40 EQ) | 1.989 % | 0.948 % | **x2.10** |
| SRC 44.1 -> 48 kHz, High | 1.023 % | 0.407 % | x2.51 |
| SRC 44.1 -> 48 kHz, Good | 0.467 % | 0.211 % | x2.21 |
| SRC 96 -> 48 kHz, High | 1.734 % | 0.431 % | x4.02 |
| True-peak limiter | 0.234 % | 0.232 % | x1.01 (v11 kept) |
| Noise-shaped dither (3 modes) | 0.076-0.097 % | same | x1.00 |
| SPSC ring, 1 producer + 1 consumer | 901.7 Mframes/s | 1156.5 Mframes/s | x1.28 |
| UI spectrum (`nSpectrum`, 64 bins x 512) | 112.5 us | 29.4 us | x3.83 |

Reading the table: the chain was already cheap (v11: 2 % of one core in the worst case on this CPU), so the practical gain on a phone is
battery and thermal headroom, not new capability. Modules that did not speed up are listed on purpose.

How the speed-ups were obtained (all in `include/hanacx/`):
* fused stereo biquad cascades and 4-lane processing of EQ / crossover / exciter / saturator sections (`simd.hpp`, `dsp/biquad.hpp`, `dsp/param_eq.hpp`, `dsp/dynamics.hpp`, `dsp/vocal.hpp`);
* polyphase-sinc resampler restructured for contiguous, vectorisable taps (`dsp/resampler.hpp`);
* fast log2 / exp2 / tanh approximations in the gain computers (`dsp/fastmath.hpp`), first-order ADAA tanh in the vocal saturator;
* Goertzel spectrum vectorised across bins (`spectrum.hpp`); SPSC ring index/cache-line layout (`spsc_ring.hpp`).
Skipped because no profile showed them to matter: `chain.hpp` scrub/peak fusion, `oboe_sink` loops, `captureVis`, `noise_shaper`.

### Equality with v11 (what "no quality loss" means here)
`tests/test_core_parity.cpp` and `tests/test_dsp_parity.cpp` run every module and the whole chain against the frozen v11 implementation
(chunk sizes 480 / 97 / 1 frames, so block-boundary bugs show up). Measured difference to v11, as the maximum sample difference:

| Module | Difference to v11 | Limit enforced by the test |
|---|---:|---:|
| De-esser, Vocal Drive, stereo width, crossfeed (as measured: no difference) | **bit-identical** | -105 .. -130 dBFS |
| True-peak limiter (the v11 code, unchanged: the rewrite was reverted; latency and GR meter equal) | identical | -115 dBFS |
| EQ 40 bands | -116.9 dBFS (SNR 134 dB) | -110 dBFS (SNR >= 125 dB) |
| EQ 10 bands + live edit | -132.5 dBFS | -130 dBFS |
| 3-band compressor / glue | -128.9 / -125.4 dBFS | -105 dBFS |
| Bass exciter / doubler | -138.5 / -144.5 dBFS | -105 / -120 dBFS |
| Whole chain (12 or 40 EQ bands) | -135.0 / -131.4 dBFS | -100 dBFS |
| Resampler (all ratios, speeds 0.5x-2x, High / Good / Fast) | -122 .. -130 dBFS (SNR 132-140 dB), same output length | -120 dBFS |
| Resampler, any chunk size vs one shot | -144.5 dBFS | -130 dBFS |

So: **not bit-exact everywhere.** The EQ, compressors, exciter, doubler and resampler differ from v11 at rounding level, 20 dB or more
below one 16-bit LSB (-96 dBFS) but above one 24-bit LSB (-144 dBFS). Those modules stay in double precision where v11 was; the differences
come from the order of floating-point operations in the vector code and from the approximated log2 / exp2 / tanh in the gain computers
(`fastmath` vs libm: log2 error 3.1e-6, 2.8e-5 dB; exp2 2.1e-7 relative; tanh 3.7e-7; the budget was 5e-4 dB). Whether this is "inaudible" was
not tested with listeners; the numbers above are what was measured. If bit-exactness to v11 matters more than the speed-up for a module,
the v11 reference copy in `tests/reference` is the drop-in.
Exception, intended: the loudness meter (next section).

## Rust crate (`cargo run --release --example bench`)

Same VM, synthetic input, best of 5-7 runs. There is no v11 Rust to compare with: these are new capabilities. "x RT" = how many times faster
than playing the audio.

| Operation | Input | Best | Note |
|---|---|---:|---|
| `loudness::analyze` | 60 s stereo 48 kHz | 205 ms | 292x RT |
| | 60 s stereo 44.1 kHz | 182 ms | 329x RT |
| | 60 s stereo 96 kHz (2x true peak) | 313 ms | 192x RT |
| | 60 s 5.1 48 kHz | 606 ms | 99x RT |
| `RealFft::forward` f64 | n = 1024 / 4096 / 16384 | 3.5 / 17 / 121 us each | 2000 transforms per timing |
| STFT forward + inverse | 60 s mono 44.1 kHz, 2048/512 | 136 ms | 441x RT |
| `mask::separate` | 10 s mono, 4 stems | 66 ms | 152x RT |
| `waveform_overview` | 300 s stereo -> 2000 buckets | 108 ms | |
| `tags::parse` ID3v2.4 | small tag / 500 KB cover | 0.5 us / 11.4 us | synthetic hand-built tag |
| `analyze_tracks` | 8 x 30 s stereo, 1 thread -> 2 CPUs | 765 -> 386 ms | x1.98 |

One optimisation was made after the first measurement: the true-peak detector used a 32-element memmove per sample and a single running
sum per dot product; it now uses a doubled ring buffer and 8 independent partial sums. Same session, back to back: 60 s stereo 48 kHz
387 -> 236 ms (x1.6; a later quieter run showed 205 ms). Results are identical except the true peak, which moves by about 1e-7 relative
(float summation order) = about 1e-6 dB; every other field is bit-identical on the five test signals checked.

## Standards fix found on the way (not a speed change)
v11's `LoudnessMeter` normalised the K-weighting high-pass (RLB) numerator by a0, which makes it read **0.043 dB low at 48 kHz** versus the
un-normalised `{1, -2, 1}` of BS.1770-4 Table 2 (and libebur128). v12 uses the standard numerator; a 997 Hz -20 dBFS tone now reads -20.00 LUFS
(v11: -20.04), the C++ and Rust meters agree to 0.001 LU, and `test_dsp_parity` expects the exact flat offset
`20*log10(1 + K/Q + K^2)` instead of identity. This changes the UI loudness readout by that amount; it does not touch the audio path.

## Engine bug found on the way
When a file is converted to the stream rate by the input-rate converter (gapless / crossfade between different sample rates), end of stream
did not drain the converted frames still waiting while the ring was full, nor flush the converter's filter tail, so the end of the last file
could be cut. Fixed in `native_engine.cpp`; deterministic regression test 9h in `tests/test_engine.cpp` (device paused until the ring is full).

## Not measured
ARM (any device), power / battery, real music files, cache behaviour on phones, Oboe callback jitter, link-time effects of the Android
toolchain (thin LTO, NEON on armeabi-v7a), anything about the Android build of the Rust crate.
