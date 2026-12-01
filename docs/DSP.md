# HANAC-X DSP (C++17, header-only, `include/hanacx/dsp/`)

Signal path in the native engine (native playback only; **bypassed in bit-perfect mode**):

```
decoder -> SpscRing -> DspChain -> pause ramp -> TruePeakLimiter -> noise-shaped dither -> Oboe
                        in gain -> 40-band EQ -> 3-band compressor -> M/S width + bass-mono -> crossfeed -> out gain -> LUFS meter
```
Zero added latency (IIR only, no lookahead; the limiter keeps its own 1.5 ms). No allocation or locks in the audio thread.
Parameter changes are click-free (coefficient ramps 20 ms, gain smoothing 15 ms, module fade gates 8 ms).

| Header | What |
|---|---|
| `biquad.hpp` | RBJ biquads (peak, low/high shelf, LP, HP, notch, BP, AP), double-precision TDF-II, ramped coefficients, analytic response |
| `param_eq.hpp` | 40 bands (32 True-PEQ + 5 tone + 3 spare; idle bands cost nothing), preamp, **auto headroom** (preamp lowered by the curve's largest boost so EQ never clips) |
| `dynamics.hpp` | LR4 3-band crossover (flat sum, phase-aligned), soft-knee compressor with decoupled peak detector, 3-band stereo-linked compressor |
| `stereo.hpp` | mid/side width + mid/side gain + bass-mono; headphone crossfeed (only the low band is shared, highs stay separated, centre keeps level) |
| `noise_shaper.hpp` | TPDF dither + error-feedback noise shaping (Light / Deep) for 16/24-bit output |
| `loudness.hpp` | ITU-R BS.1770-4 K-weighted meter: momentary, short-term, gated integrated LUFS (fixed memory). v12: RLB numerator is the standard's un-normalised `{1,-2,1}` (v11 read 0.043 dB low at 48 kHz). The offline, whole-file counterpart with LRA and true peak is `rust/src/loudness.rs` |
| `resampler.hpp` | Kaiser-windowed sinc SRC, 512-phase table, any ratio, 3 quality levels |
| `../resampling_writer.hpp` | **Wired into the engine**: when the device cannot run the file's rate, the stream opens at the device rate and the decoder thread converts with this SRC (flush-safe on seek). If that open fails, it falls back to Oboe's resampler. `nPlayedFrames`/`nBufferedFrames` still report source-rate frames. DSP then runs at the device rate |
| `chain.hpp` | `DspChain` + `DspParams` + flat `float[265]` layout (version 5) + lock-free triple-buffer mailbox for parameters; software volume (applied after the meters, so LUFS stays pre-volume) |

## Current parameter array (`float[265]`, layout version 5, Kotlin `DspSettings.toFloatArray()`)

The active JNI contract is **version 5** and exactly **265 floats**. Index `[0]` contains version value `5`; `DspLayout.COUNT` in `Dsp.kt` and `layout::kCount` in `chain.hpp` are both 265. The native decoder rejects a null/short array or a version other than 5.

| Indices | Fields |
|---|---|
| `[0]` | Layout version = 5 |
| `[1..6]` | Master on, input gain dB, output gain dB, EQ on, EQ preamp dB, EQ auto-headroom on |
| `[7..206]` | 40 EQ bands × {on, filter type, frequency Hz, gain dB, Q} |
| `[207..209]` | 3-band compressor on, crossover 1 Hz, crossover 2 Hz |
| `[210..227]` | 3 compressor bands × {threshold dB, ratio, attack ms, release ms, knee dB, makeup dB} |
| `[228..232]` | Stereo on, width, mid gain dB, side gain dB, bass-mono cutoff Hz |
| `[233..236]` | Crossfeed on, level dB, cutoff Hz, interaural delay µs |
| `[237..238]` | Limiter on, limiter ceiling dB |
| `[239..242]` | De-esser on, threshold dB, depth dB, centre Hz |
| `[243..246]` | Bass exciter on, amount, crossover Hz, warmth |
| `[247..253]` | Glue compressor on, amount, attack ms, release ms, mix, sidechain HPF Hz, makeup dB |
| `[254..259]` | Vocal saturation on, drive, warmth, mix, low Hz, high Hz |
| `[260..264]` | Doubler on, amount, time ms, depth, spread |

The offsets are defined in `include/hanacx/dsp/chain.hpp` and mirrored by `DspLayout` in `Dsp.kt`. Both sides contain checks for the 265-float layout.

## From JavaScript (Android shell)
```js
HanacNative.setDsp({preset: 'warm'});                       // flat | warm | bass-tight | vocal | headphone | loudness
HanacNative.setDsp({on: true, eq: [{type: 2, freq: 100, gain: 4, q: 0.7}], stereoOn: true, bassMono: 110});
HanacNative.dspMeters();   // [inPeak, outPeak, grLow, grMid, grHigh, momentaryLUFS, shortTermLUFS, integratedLUFS]
HanacNative.setDither(2);  // 0 TPDF, 1 light, 2 deep shaping (16/24-bit output only)
HanacNative.setVolume(0.8); // software volume; returns false in bit-perfect mode (not applied)
HanacNative.setDsp({limiterOn: true, limiterCeiling: -1}); // live; limiter off parks the ceiling at +12 dB so its lookahead delay never changes
```
Settings survive track changes (the engine is re-created per `nOpen`; the last parameters are re-applied).

## Measured (host tests, `tests/test_dsp.cpp`, all in CI incl. ASan/UBSan)
EQ +9 dB @2 kHz measures 9.000 dB in the time domain · 3-band crossover sum flat to <0.0001 dB · compressor static curve within 0.01 dB of theory ·
crossfeed leak -6.2 dB @100 Hz / -50 dB @8 kHz · noise 2–6 kHz: -14 dB (Light) / -20 dB (Deep) vs TPDF · K-weighting shelf equals the BS.1770-4 table,
997 Hz @-20 dBFS reads -20.00 LUFS (v11: -20.04, see `docs/PERFORMANCE.md`) · resampler 44.1→48 kHz residual -116 dB, 30 kHz alias rejected by >140 dB ·
chain output identical for 1-frame and 997-frame callbacks · NaN/Inf never reaches the output.
CPU on the build host (x86 VM, v12): whole chain ≈ 0.33 % (typical: 10 EQ bands + glue + width + crossfeed) to 0.95 % (everything on, 40 EQ bands) of one core at 48 kHz stereo; v11 was 0.52 % / 1.99 % (`bench_dsp_modules`, `docs/PERFORMANCE.md`). **ARM figures not measured**.

End of stream: the SRC tail is flushed (`ResamplingWriter::finish`, covered by `tests/test_engine.cpp`).
`tests/test_engine.cpp` (real `native_engine.cpp` + fake Oboe device + fake JNIEnv): stream opened at the device rate, in-app SRC when it differs, bit-perfect downgrade on rate mismatch, >2 ch downmix, volume, limiter live-change, device-loss flag, EOS tail, with a negative control.

## Verification boundary
The native unit / parity / safety tests and JNI engine test use host builds; `tests/test_engine.cpp` uses a *fake* Oboe device, so it does not model a real Android audio HAL. GitHub Actions completed the Android Gradle APK build for the current documentation-only revision (run `46658464069`). This verifies compilation and linking, not audible output, routing, or callback behaviour on a phone. The ARM64 inline-assembly denormal guard (`FPCR.FZ`), real Oboe callbacks, USB DAC routing, and physical-device DSP behaviour remain unverified on hardware.

## v4 additions (layout 254): native glue stage

Version field must now be `4` (v3 arrays are rejected). Indices 0..246 are unchanged.

| Index | Field | Range |
|---|---|---|
| 247..253 | Glue: on, amount, attack ms, release ms, mix, sidechain high-pass Hz, makeup dB | on, 0..100, 0.1..500, 5..5000, 0..1, 5..1000, -24..36 |

`GlueCompressor` (`dynamics.hpp`) is a port of the web page's master-bus glue (AudioWorklet `aura-master`) instead of an approximation through the 3-band compressor:
threshold `-8 - 0.16*amount` dB, ratio `1 + 2.5*amount/100`, 6 dB soft knee, one-pole level envelope, **one-pole sidechain high-pass in front of the detector**,
**parallel mix** (`1 + (g-1)*mix`, equal to a dry/wet blend) and makeup. `amount <= 0` bypasses the whole stage (makeup included, as on the web). Meter slot 9 = glue GR (dB).
`tests/test_dsp.cpp` compares it against an independent scalar port of the worklet formulas (max difference < 2e-5) and checks mix 0 %, sidechain, makeup, bypass and decode clamping.
The multiband stage uses the web `aura-mb` constants (attack 25/10/3 ms, release 220/140/80 ms, thresholds -15/-17/-21 dB - 0.1*amount + shift, ratio 1 + 0.03*amount, trims as makeup);
its detector smooths the gain reduction (native) instead of the level (web), so it is close but not sample-identical.

## v3 additions (layout 247)

Indices 0..238 are unchanged from v2; the version field must now be `3` (v2 arrays are rejected).

| Index | Field | Range |
|---|---|---|
| 239..242 | De-esser: on, threshold dB, depth dB, centre Hz | on, -42..0, 0..12, 3500..12000 |
| 243..246 | Bass exciter: on, amount, crossover Hz, warmth | on, 0..1, 50..250, 0..1 |

Chain order: input gain -> bass exciter -> parametric EQ -> de-esser -> 3-band compressor -> M/S width + bass-mono -> crossfeed -> **glue (v4)** (all behind the
master gate) -> **monitor/output gain (outside the gate: still applied in bypass)** -> loudness meter -> limiter/dither. Meter slot 8 = de-esser GR (dB).

Other native controls (not part of the float array): `nSetReplayGain(dB)` (pre-DSP, smoothed, ignored in bit-perfect), `nSetSpeed(0.5..2)` (applied by the
decoder thread through the in-app SRC; pitch follows speed; refused in bit-perfect / Oboe-resampled streams; **the position stays exact across a speed change**:
`PositionMap` remembers which ring indices were converted with which ratio, so the ~1 s still buffered at the old speed is not re-scaled), `nSpectrum()` (64 log bins + 2x64 waveform
samples for the page visualisers), and gapless: `NativeTrackPlayer.queueNext(uri)` keeps feeding the same ring when the queued file has the same rate and
channel count, otherwise the page advances as before. A seek that arrives while the hop is pending (up to ~1 s before the audible switch) is honoured: the hop is
cancelled, the old file restarts at the target and the next file is queued again.

## v5 additions (layout 265): Vocal Drive + Doubler

`[0]` = **5** (v4 arrays are rejected). Slots `254..264`: `254` vocal-sat on · `255` drive 0..1 · `256` warmth 0..1 · `257` mix 0..1 · `258` band low Hz (100..500) · `259` band high Hz (2000..10000) ·
`260` doubler on · `261` amount 0..1 · `262` time ms (8..50) · `263` depth 0..1 · `264` spread 0..1. All values are range-checked, NaN -> default (`include/hanacx/dsp/vocal.hpp`).

Chain order: ... de-esser -> **vocal saturation** -> 3-band comp -> M/S width -> **doubler** (stereo only) -> crossfeed -> glue.

* **Vocal Drive**: Mid signal -> band (HP/LP 12 dB/oct) -> biased tanh with 1st-order ADAA (alias on 9.7 kHz at full drive: -37 dB vs -12.6 dB for plain tanh) -> 120 ms RMS match to the dry band (max +12 dB make-up)
  -> only the difference is added to both channels. Measured: fundamental within 0.2 dB, 60 Hz bass HD3 < -58 dB, mixed signal +0.8 dB at 100 % drive. Warmth adds a bias (2nd harmonic ~ -20 dB at 80 %) and darkens the harmonic tail.
* **Doubler**: Mid band (180 Hz..7 kHz) -> one delay line, two Hermite-interpolated taps at 0.86x / 1.14x of *time*, +-2.5 ms * depth modulation (0.31 / 0.43 Hz), panned by *spread*. Dry path untouched, zero latency. Mixed signal +0.6 dB at 100 %.
* CPU (x86, -O2): ~0.3 % + ~0.25 % of real time at 48 kHz stereo. Web: same maths inside the `aura-master` worklet (`tools/test_vocal_worklet.js` checks it matches).
* Web keys (Sound Lab, `state.dsp`): `vocalDrive vocalWarmth vocalMix vocalLow vocalHigh dblAmount dblTime dblDepth dblSpread`; native-ui `mapDsp` turns percentages into the 0..1 layout values.

### v5 maths notes
* **Drive law** `g = 10^drive` (0..+20 dB): each knob step is the same number of dB. HD3 on a 0.25-amplitude tone: 10 % -42 dB, 50 % -27 dB, 100 % -13.8 dB (the old linear law `1 + 9*drive` was -35 dB already at 10 %).
* **Doubler mono bound**: the mono sum is `H(w) = 1 + g(e^{-jw tA} + e^{-jw tB})` with `g = norm*(1+cross)/2`. With `norm = 0.4*amount/(1+cross)`, `g = 0.2*amount` at every spread, so `|H| >= 1 - 2g` = -4.4 dB worst dip (+2.9 dB peak). The old law had `g` up to 0.389 (-13 dB dip at spread 0). Measured through the chain: -3.6 .. +2.7 dB over 200 Hz..6 kHz at all spreads.

## v12: vectorised implementation
The module maths is unchanged; the inner loops were rewritten for speed (`include/hanacx/simd.hpp`: GCC/Clang 16-byte vector extensions, no intrinsics, so one source builds for x86, arm64 and armv7+NEON) and are pinned against the frozen v11 copy in `tests/reference/hanacx_v11` by `tests/test_dsp_parity.cpp`
(bit-identical for de-esser / Vocal Drive / width / crossfeed, <= -117 dBFS difference for the rest; table in `docs/PERFORMANCE.md`). The gain computers use `fastmath.hpp` (log2 / exp2 / tanh polynomial approximations, error far below the 5e-4 dB budget; `tests/test_dsp_parity.cpp` measures it against libm). Never compile with `-ffast-math`.
