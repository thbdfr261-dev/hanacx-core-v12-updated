//! ITU-R BS.1770-4 / EBU R128 loudness analysis, streaming, with EBU TECH 3342 loudness range and ReplayGain 2.0.
//!
//! * K-weighting (shelf + RLB high-pass) designed for any sample rate, double precision.
//! * 400 ms gating blocks with 75 % overlap (100 ms hop), absolute gate -70 LUFS, relative gate -10 LU.
//! * Short-term (3 s) values every 100 ms feed the loudness range (-70 LUFS absolute, -20 LU relative, 10th..95th percentile).
//! * Sample peak and true peak (Kaiser-windowed-sinc oversampling, 4x below 96 kHz, 2x below 192 kHz).
//! * [`Loudness::merge`] combines the gating blocks of several tracks, so an album is gated as one programme (not averaged).
//!
//! The first complete block needs 400 ms of audio; a trailing partial 100 ms sub-block is ignored (as the standard measures whole blocks).
#![forbid(unsafe_code)]

use crate::error::{Error, Result};
use std::f64::consts::PI;

/// ReplayGain 2.0 reference loudness.
pub const REPLAYGAIN_REFERENCE_LUFS: f64 = -18.0;
/// Upper bound on stored blocks per analyser (about 11 days of audio) so a hostile stream cannot grow memory without limit.
const MAX_BLOCKS: usize = 10_000_000;
const TP_TAPS: usize = 32; // taps per oversampling phase
const ABS_GATE_LUFS: f64 = -70.0;
const OFFSET: f64 = -0.691;

#[derive(Clone, Copy, Debug, Default)]
struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

/// Transposed direct form II state.
#[derive(Clone, Copy, Debug, Default)]
struct BqState {
    z1: f64,
    z2: f64,
}

impl Biquad {
    #[inline]
    fn tick(&self, s: &mut BqState, x: f64) -> f64 {
        let y = self.b0 * x + s.z1;
        s.z1 = self.b1 * x - self.a1 * y + s.z2;
        s.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// K-weighting stage 1 (high shelf, +4 dB above ~1.7 kHz) and stage 2 (RLB high-pass at ~38 Hz) for `fs`.
fn k_weighting(fs: f64) -> (Biquad, Biquad) {
    let f0 = 1681.974450955533;
    let g = 3.999843853973347;
    let q = 0.7071752369554196;
    let k = (PI * f0 / fs).tan();
    let vh = 10f64.powf(g / 20.0);
    let vb = vh.powf(0.4996667741545416);
    let a0 = 1.0 + k / q + k * k;
    let shelf = Biquad {
        b0: (vh + vb * k / q + k * k) / a0,
        b1: 2.0 * (k * k - vh) / a0,
        b2: (vh - vb * k / q + k * k) / a0,
        a1: 2.0 * (k * k - 1.0) / a0,
        a2: (1.0 - k / q + k * k) / a0,
    };
    let f0 = 38.13547087602444;
    let q = 0.5003270373238773;
    let k = (PI * f0 / fs).tan();
    let a0 = 1.0 + k / q + k * k;
    let hp = Biquad { b0: 1.0, b1: -2.0, b2: 1.0, a1: 2.0 * (k * k - 1.0) / a0, a2: (1.0 - k / q + k * k) / a0 };
    (shelf, hp)
}

/// BS.1770 channel weights for the usual layouts; LFE is excluded. The interleaved channel ORDER is assumed to be the WAVE_FORMAT_EXTENSIBLE /
/// Android order, i.e. increasing speaker-mask bit:
///
/// | channels | assumed order                                  | weights                          |
/// |----------|------------------------------------------------|----------------------------------|
/// | 1        | M                                              | 1                                |
/// | 2        | L R                                            | 1 1                              |
/// | 3        | L R C                                          | 1 1 1                            |
/// | 4        | L R Ls Rs (quad)                               | 1 1 +1.5dB +1.5dB                |
/// | 5        | L R C Ls Rs                                    | 1 1 1 +1.5dB +1.5dB              |
/// | 6        | L R C LFE Ls Rs                                | 1 1 1 0 +1.5dB +1.5dB            |
/// | 7        | L R C LFE Ls Rs Cs                             | 1 1 1 0 +1.5dB +1.5dB 1          |
/// | 8        | L R C LFE Ls Rs Lss Rss                        | 1 1 1 0 +1.5dB +1.5dB +1.5dB +1.5dB |
///
/// 3, 4 and 7 channels are ambiguous in the wild (3 = L R C or L R LFE; 4 = quad or 3.1; 7 = a 6.1 layout whose order differs between containers).
/// The decoder must hand over WAVE order, otherwise the weights land on the wrong channels. `tests::channel_layouts` pins this table.
fn channel_weights(ch: usize) -> Vec<f64> {
    const S: f64 = 1.41253754462275; // +1.5 dB surround
    match ch {
        1 => vec![1.0],
        2 => vec![1.0, 1.0],
        3 => vec![1.0, 1.0, 1.0],
        4 => vec![1.0, 1.0, S, S],
        5 => vec![1.0, 1.0, 1.0, S, S],
        6 => vec![1.0, 1.0, 1.0, 0.0, S, S],
        7 => vec![1.0, 1.0, 1.0, 0.0, S, S, 1.0],
        _ => vec![1.0, 1.0, 1.0, 0.0, S, S, S, S],
    }
}

fn kaiser_i0(x: f64) -> f64 {
    let mut sum = 1.0;
    let mut term = 1.0;
    let y = x * x / 4.0;
    for k in 1..60 {
        term *= y / (k as f64 * k as f64);
        sum += term;
        if term < 1e-18 * sum {
            break;
        }
    }
    sum
}

/// Polyphase oversampling kernel for true-peak detection: `phases[p][k]` gives the value at fractional position `(p+1)/L` between the two
/// middle samples of a `TP_TAPS`-sample window.
#[derive(Clone, Debug)]
struct TruePeak {
    l: usize,
    kern: Vec<[f32; TP_TAPS]>, // L-1 phases
    /// Per channel: every sample is stored twice (at `i` and `i + TP_TAPS`), so the last `TP_TAPS` samples, oldest first, are always the
    /// contiguous slice `buf[pos..pos + TP_TAPS]` and a push is two stores instead of a 32-element memmove.
    hist: Vec<[f32; 2 * TP_TAPS]>,
    pos: Vec<usize>,
}

/// Dot product of two `TP_TAPS`-sample slices with 8 independent partial sums (vectorises; a single running sum would be latency-bound).
#[inline(always)]
fn dot(a: &[f32], b: &[f32; TP_TAPS]) -> f32 {
    let mut acc = [0f32; 8];
    for (x, k) in a[..TP_TAPS].chunks_exact(8).zip(b.chunks_exact(8)) {
        for i in 0..8 {
            acc[i] += x[i] * k[i];
        }
    }
    ((acc[0] + acc[4]) + (acc[1] + acc[5])) + ((acc[2] + acc[6]) + (acc[3] + acc[7]))
}

impl TruePeak {
    fn new(rate: u32, channels: usize) -> Self {
        let l = if rate < 96_000 {
            4
        } else if rate < 192_000 {
            2
        } else {
            1
        };
        let mut kern = Vec::new();
        let beta = 9.0;
        let half = TP_TAPS as f64 / 2.0;
        for p in 1..l {
            let frac = p as f64 / l as f64;
            let mut taps = [0f32; TP_TAPS];
            let mut sum = 0.0;
            let mut raw = [0f64; TP_TAPS];
            for (k, t) in raw.iter_mut().enumerate() {
                // window centre sits between index half-1 and half; the sample for tap k is at k - (half - 1) relative to the earlier middle sample
                let x = k as f64 - (half - 1.0) - frac;
                let s = if x.abs() < 1e-12 { 1.0 } else { (PI * x).sin() / (PI * x) };
                let u = x / half;
                let w = if u.abs() >= 1.0 { 0.0 } else { kaiser_i0(beta * (1.0 - u * u).sqrt()) / kaiser_i0(beta) };
                *t = s * w;
                sum += *t;
            }
            for (o, r) in taps.iter_mut().zip(raw.iter()) {
                *o = (r / sum) as f32; // unity DC gain
            }
            kern.push(taps);
        }
        TruePeak { l, kern, hist: vec![[0f32; 2 * TP_TAPS]; channels], pos: vec![0; channels] }
    }

    /// Feeds one sample of channel `c`; returns the largest absolute interpolated value for this step.
    #[inline]
    fn push(&mut self, c: usize, x: f32) -> f32 {
        let h = &mut self.hist[c];
        let p = self.pos[c];
        h[p] = x;
        h[p + TP_TAPS] = x;
        let p = if p + 1 == TP_TAPS { 0 } else { p + 1 };
        self.pos[c] = p;
        let win = &h[p..p + TP_TAPS]; // oldest .. newest
        let mut pk = 0f32;
        for k in &self.kern {
            pk = pk.max(dot(win, k).abs());
        }
        let _ = self.l;
        pk
    }
}

/// Results of an analysis. `f64::NEG_INFINITY` means "no measurable programme" (silence or shorter than one block).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LoudnessResult {
    /// Gated programme loudness (LUFS).
    pub integrated_lufs: f64,
    /// Loudness range (LU), `0.0` when there is not enough programme.
    pub loudness_range_lu: f64,
    /// Highest momentary (400 ms) loudness.
    pub momentary_max_lufs: f64,
    /// Highest short-term (3 s) loudness.
    pub short_term_max_lufs: f64,
    /// Highest absolute sample value (linear).
    pub sample_peak: f64,
    /// Highest oversampled peak (linear), always >= `sample_peak`.
    pub true_peak: f64,
    /// Number of gating blocks measured.
    pub blocks: u64,
}

impl LoudnessResult {
    /// ReplayGain 2.0 gain in dB to reach -18 LUFS (`None` for silence).
    pub fn replaygain_gain_db(&self) -> Option<f64> {
        if self.integrated_lufs.is_finite() {
            Some(REPLAYGAIN_REFERENCE_LUFS - self.integrated_lufs)
        } else {
            None
        }
    }
    /// Sample peak in dBFS (`-inf` for silence).
    pub fn sample_peak_dbfs(&self) -> f64 {
        20.0 * self.sample_peak.log10()
    }
    /// True peak in dBTP (`-inf` for silence).
    pub fn true_peak_dbtp(&self) -> f64 {
        20.0 * self.true_peak.log10()
    }
}

fn lufs(energy: f64) -> f64 {
    if energy > 0.0 {
        OFFSET + 10.0 * energy.log10()
    } else {
        f64::NEG_INFINITY
    }
}

fn energy_of(l: f64) -> f64 {
    10f64.powf((l - OFFSET) / 10.0)
}

/// Streaming loudness analyser.
#[derive(Clone, Debug)]
pub struct Loudness {
    rate: u32,
    ch: usize,
    weights: Vec<f64>,
    shelf: Biquad,
    hp: Biquad,
    st_shelf: Vec<BqState>,
    st_hp: Vec<BqState>,
    sub_len: usize,
    sub_fill: usize,
    sub_energy: f64,
    last: [f64; 4],
    n_sub: u64,
    window30: Vec<f64>, // last 30 sub-block energies (ring)
    w30_pos: usize,
    blocks: Vec<f64>, // 400 ms block energies (per programme)
    shorts: Vec<f64>, // 3 s block energies
    mom_max: f64,
    st_max: f64,
    sample_peak: f64,
    true_peak: f64,
    tp: TruePeak,
}

impl Loudness {
    /// New analyser for `channels` (1..=8) interleaved channels at `rate` Hz (8000..=768000).
    pub fn new(rate: u32, channels: usize) -> Result<Self> {
        if !(8000..=768_000).contains(&rate) {
            return Err(Error::BadArg("sample rate must be 8000..=768000"));
        }
        if !(1..=8).contains(&channels) {
            return Err(Error::BadArg("channels must be 1..=8"));
        }
        let (shelf, hp) = k_weighting(rate as f64);
        Ok(Loudness {
            rate,
            ch: channels,
            weights: channel_weights(channels),
            shelf,
            hp,
            st_shelf: vec![BqState::default(); channels],
            st_hp: vec![BqState::default(); channels],
            sub_len: ((rate as f64) * 0.1).round() as usize,
            sub_fill: 0,
            sub_energy: 0.0,
            last: [0.0; 4],
            n_sub: 0,
            window30: vec![0.0; 30],
            w30_pos: 0,
            blocks: Vec::new(),
            shorts: Vec::new(),
            mom_max: f64::NEG_INFINITY,
            st_max: f64::NEG_INFINITY,
            sample_peak: 0.0,
            true_peak: 0.0,
            tp: TruePeak::new(rate, channels),
        })
    }

    /// Sample rate this analyser was built for.
    pub fn rate(&self) -> u32 {
        self.rate
    }
    /// Channel count.
    pub fn channels(&self) -> usize {
        self.ch
    }

    /// Feeds interleaved samples (`len / channels` whole frames; a trailing partial frame is ignored). Non-finite samples count as 0.
    pub fn push(&mut self, interleaved: &[f32]) {
        let ch = self.ch;
        for frame in interleaved.chunks_exact(ch) {
            let mut e = 0.0;
            for (c, &raw) in frame.iter().enumerate() {
                let x = if raw.is_finite() { raw } else { 0.0 };
                let a = x.abs() as f64;
                if a > self.sample_peak {
                    self.sample_peak = a;
                }
                let tp = self.tp.push(c, x) as f64;
                let pk = tp.max(a);
                if pk > self.true_peak {
                    self.true_peak = pk;
                }
                let y1 = self.shelf.tick(&mut self.st_shelf[c], x as f64);
                let y = self.hp.tick(&mut self.st_hp[c], y1);
                e += self.weights[c] * y * y;
            }
            self.sub_energy += e;
            self.sub_fill += 1;
            if self.sub_fill == self.sub_len {
                self.close_sub_block();
            }
        }
    }

    fn close_sub_block(&mut self) {
        let e = self.sub_energy / self.sub_len as f64; // mean square, summed over weighted channels
        self.sub_energy = 0.0;
        self.sub_fill = 0;
        self.last.copy_within(1.., 0);
        self.last[3] = e;
        self.window30[self.w30_pos] = e;
        self.w30_pos = (self.w30_pos + 1) % 30;
        self.n_sub += 1;
        if self.n_sub >= 4 && self.blocks.len() < MAX_BLOCKS {
            let b = 0.25 * (self.last[0] + self.last[1] + self.last[2] + self.last[3]);
            self.blocks.push(b);
            self.mom_max = self.mom_max.max(lufs(b));
        }
        if self.n_sub >= 30 && self.shorts.len() < MAX_BLOCKS {
            let s = self.window30.iter().sum::<f64>() / 30.0;
            self.shorts.push(s);
            self.st_max = self.st_max.max(lufs(s));
        }
    }

    /// Combines another analyser's gating blocks and peaks into this one (album analysis). The stream position of `self` is untouched.
    pub fn merge(&mut self, other: &Loudness) -> Result<()> {
        if self.blocks.len() + other.blocks.len() > MAX_BLOCKS || self.shorts.len() + other.shorts.len() > MAX_BLOCKS {
            return Err(Error::BadArg("merge would exceed the block limit"));
        }
        self.blocks.extend_from_slice(&other.blocks);
        self.shorts.extend_from_slice(&other.shorts);
        self.mom_max = self.mom_max.max(other.mom_max);
        self.st_max = self.st_max.max(other.st_max);
        self.sample_peak = self.sample_peak.max(other.sample_peak);
        self.true_peak = self.true_peak.max(other.true_peak_with_tail());
        Ok(())
    }

    /// Highest true peak including the detector's own latency: the oversampler is flushed with zeros on a copy, so overs inside the
    /// last half-kernel (16 samples) of the material are still found.
    fn true_peak_with_tail(&self) -> f64 {
        let mut tp = self.tp.clone();
        let mut tail = 0f32;
        for c in 0..self.ch {
            for _ in 0..TP_TAPS / 2 {
                tail = tail.max(tp.push(c, 0.0));
            }
        }
        self.true_peak.max(tail as f64)
    }

    /// Current results (does not consume or reset the analyser).
    pub fn result(&self) -> LoudnessResult {
        LoudnessResult {
            integrated_lufs: integrated(&self.blocks),
            loudness_range_lu: loudness_range(&self.shorts),
            momentary_max_lufs: self.mom_max,
            short_term_max_lufs: self.st_max,
            sample_peak: self.sample_peak,
            true_peak: self.true_peak_with_tail(),
            blocks: self.blocks.len() as u64,
        }
    }
}

/// Mean of the energies above `threshold_energy`; `None` when nothing qualifies.
fn gated_mean(v: &[f64], threshold_energy: f64) -> Option<f64> {
    let (mut sum, mut n) = (0.0, 0usize);
    for &e in v {
        if e > threshold_energy {
            sum += e;
            n += 1;
        }
    }
    if n == 0 {
        None
    } else {
        Some(sum / n as f64)
    }
}

fn integrated(blocks: &[f64]) -> f64 {
    let abs_gate = energy_of(ABS_GATE_LUFS);
    let Some(m1) = gated_mean(blocks, abs_gate) else { return f64::NEG_INFINITY };
    let rel_gate = energy_of(lufs(m1) - 10.0);
    match gated_mean(blocks, rel_gate.max(abs_gate)) {
        Some(m2) => lufs(m2),
        None => f64::NEG_INFINITY,
    }
}

fn loudness_range(shorts: &[f64]) -> f64 {
    let abs_gate = energy_of(ABS_GATE_LUFS);
    let Some(m1) = gated_mean(shorts, abs_gate) else { return 0.0 };
    let rel_gate = energy_of(lufs(m1) - 20.0).max(abs_gate);
    let mut v: Vec<f64> = shorts.iter().copied().filter(|&e| e > rel_gate).map(lufs).collect();
    if v.len() < 2 {
        return 0.0;
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let at = |p: f64| v[(((v.len() - 1) as f64) * p).round() as usize];
    (at(0.95) - at(0.10)).max(0.0)
}

/// Convenience: analyse a whole interleaved buffer.
pub fn analyze(rate: u32, channels: usize, interleaved: &[f32]) -> Result<LoudnessResult> {
    let mut l = Loudness::new(rate, channels)?;
    l.push(interleaved);
    Ok(l.result())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{db, sine_interleaved};

    fn close(a: f64, b: f64, tol: f64) -> bool {
        (a - b).abs() <= tol
    }

    #[test]
    fn ebu_3341_stereo_sine_minus_23() {
        // EBU TECH 3341 case 1: a 997 Hz stereo sine at -23 dBFS (each channel) reads -23.0 LUFS.
        let x = sine_interleaved(997.0, db(-23.0), 48000.0, 20.0, 2);
        let r = analyze(48000, 2, &x).unwrap();
        assert!(close(r.integrated_lufs, -23.0, 0.05), "{}", r.integrated_lufs);
        assert!(close(r.momentary_max_lufs, -23.0, 0.05));
        assert!(close(r.short_term_max_lufs, -23.0, 0.05));
        assert!(r.loudness_range_lu < 0.1);
        assert!(close(r.sample_peak_dbfs(), -23.0, 0.01));
        assert!(close(r.replaygain_gain_db().unwrap(), 5.0, 0.05));
    }

    #[test]
    fn mono_full_scale_sine_is_minus_3_01() {
        // BS.1770: a full-scale 997 Hz mono sine measures -3.01 LUFS (the -0.691 offset calibrates the weighting).
        let x = sine_interleaved(997.0, 1.0, 48000.0, 10.0, 1);
        let r = analyze(48000, 1, &x).unwrap();
        assert!(close(r.integrated_lufs, -3.01, 0.05), "{}", r.integrated_lufs);
    }

    #[test]
    fn silence_and_short_input_have_no_loudness() {
        let r = analyze(44100, 2, &vec![0.0f32; 44100 * 2 * 5]).unwrap();
        assert_eq!(r.integrated_lufs, f64::NEG_INFINITY);
        assert_eq!(r.replaygain_gain_db(), None);
        assert_eq!(r.loudness_range_lu, 0.0);
        let r = analyze(44100, 2, &sine_interleaved(1000.0, 0.5, 44100.0, 0.3, 2)).unwrap();
        assert_eq!(r.integrated_lufs, f64::NEG_INFINITY);
        assert_eq!(r.blocks, 0);
        assert!(r.sample_peak > 0.49);
    }

    #[test]
    fn gating_drops_a_quiet_tail() {
        // Blocks that straddle the level change are legitimately part of the measurement, so allow ~0.1 LU; without gating the
        // mean energy would read -23.0 LUFS, three LU away.
        let mut x = sine_interleaved(997.0, db(-20.0), 48000.0, 20.0, 2);
        x.extend(sine_interleaved(997.0, db(-60.0), 48000.0, 20.0, 2)); // 40 LU below: the relative gate removes it
        let r = analyze(48000, 2, &x).unwrap();
        assert!(close(r.integrated_lufs, -20.0, 0.1), "{}", r.integrated_lufs);
        // a tail below the -70 LUFS absolute gate is dropped as well
        let mut y = sine_interleaved(997.0, db(-30.0), 48000.0, 20.0, 2);
        y.extend(sine_interleaved(997.0, db(-90.0), 48000.0, 20.0, 2));
        let r = analyze(48000, 2, &y).unwrap();
        assert!(close(r.integrated_lufs, -30.0, 0.1), "{}", r.integrated_lufs);
    }

    #[test]
    fn two_level_programme_has_ten_lu_range() {
        let mut x = sine_interleaved(997.0, db(-30.0), 48000.0, 20.0, 2);
        x.extend(sine_interleaved(997.0, db(-20.0), 48000.0, 20.0, 2));
        let r = analyze(48000, 2, &x).unwrap();
        assert!(close(r.loudness_range_lu, 10.0, 0.3), "LRA {}", r.loudness_range_lu);
    }

    #[test]
    fn chunked_equals_one_shot() {
        let mut x = sine_interleaved(440.0, 0.3, 44100.0, 8.0, 2);
        for (i, v) in x.iter_mut().enumerate() {
            *v += 0.1 * ((i as f32 * 0.37).sin());
        }
        let one = analyze(44100, 2, &x).unwrap();
        for chunk in [1usize, 2, 7, 441, 4410, 9999] {
            let mut l = Loudness::new(44100, 2).unwrap();
            for c in x.chunks(chunk * 2) {
                l.push(c);
            }
            assert_eq!(l.result(), one, "chunk {chunk}");
        }
    }

    #[test]
    fn sample_rate_independence() {
        let mut vals = Vec::new();
        for rate in [44100u32, 48000, 96000, 192000] {
            let x = sine_interleaved(1000.0, db(-18.0), rate as f64, 10.0, 2);
            vals.push(analyze(rate, 2, &x).unwrap().integrated_lufs);
        }
        for v in &vals {
            assert!(close(*v, vals[0], 0.1), "{vals:?}");
        }
    }

    #[test]
    fn true_peak_finds_intersample_overs() {
        // fs/4 sine at 45 degrees: samples are +-0.7071 but the waveform peaks at 1.0. Hann fades keep the abrupt start/end of a
        // test signal from adding their own overshoot to the reading.
        let n = 48000usize;
        let fade = 4800usize;
        let mut x = Vec::with_capacity(n * 2);
        for i in 0..n {
            let g = if i < fade {
                0.5 - 0.5 * (PI * i as f64 / fade as f64).cos()
            } else if i >= n - fade {
                0.5 - 0.5 * (PI * (n - 1 - i) as f64 / fade as f64).cos()
            } else {
                1.0
            };
            let s = (g * (std::f64::consts::FRAC_PI_2 * i as f64 + std::f64::consts::FRAC_PI_4).sin()) as f32;
            x.push(s);
            x.push(s);
        }
        let r = analyze(48000, 2, &x).unwrap();
        assert!(close(r.sample_peak, std::f64::consts::FRAC_1_SQRT_2, 0.001), "{}", r.sample_peak);
        assert!(close(r.true_peak_dbtp(), 0.0, 0.05), "{} dBTP", r.true_peak_dbtp());
        assert!(r.true_peak >= r.sample_peak);
    }

    #[test]
    fn true_peak_is_flushed_at_the_end() {
        // an over that only exists in the last few samples must still be reported
        let mut x = vec![0f32; 2 * 200];
        for i in 0..8 {
            let s = if i % 2 == 0 { 0.9 } else { -0.9 };
            x[2 * (192 + i)] = s;
            x[2 * (192 + i) + 1] = s;
        }
        let r = analyze(48000, 2, &x).unwrap();
        assert!(r.true_peak >= r.sample_peak);
        assert!(close(r.sample_peak, 0.9, 1e-6));
    }

    #[test]
    fn merge_matches_concatenation() {
        let a = sine_interleaved(997.0, db(-24.0), 48000.0, 10.0, 2);
        let b = sine_interleaved(997.0, db(-14.0), 48000.0, 10.0, 2);
        let mut cat = a.clone();
        cat.extend_from_slice(&b);
        let whole = analyze(48000, 2, &cat).unwrap();
        let mut la = Loudness::new(48000, 2).unwrap();
        la.push(&a);
        let mut lb = Loudness::new(48000, 2).unwrap();
        lb.push(&b);
        la.merge(&lb).unwrap();
        let merged = la.result();
        assert!(close(merged.integrated_lufs, whole.integrated_lufs, 0.1), "{} vs {}", merged.integrated_lufs, whole.integrated_lufs);
        assert!(close(merged.sample_peak, whole.sample_peak, 1e-9));
    }

    #[test]
    fn non_finite_samples_do_not_poison() {
        let mut x = sine_interleaved(997.0, 0.2, 48000.0, 3.0, 2);
        x[10] = f32::NAN;
        x[11] = f32::INFINITY;
        x[5000] = f32::NEG_INFINITY;
        let r = analyze(48000, 2, &x).unwrap();
        assert!(r.integrated_lufs.is_finite() && r.sample_peak.is_finite() && r.true_peak.is_finite());
    }

    #[test]
    fn bad_arguments_are_errors() {
        assert!(Loudness::new(100, 2).is_err());
        assert!(Loudness::new(48000, 0).is_err());
        assert!(Loudness::new(48000, 9).is_err());
    }

    #[test]
    fn five_one_ignores_lfe() {
        // the same tone on LFE only must not register
        let n = 48000 * 5;
        let mut x = vec![0f32; n * 6];
        for i in 0..n {
            x[i * 6 + 3] = (0.5 * (2.0 * PI * 60.0 * i as f64 / 48000.0).sin()) as f32;
        }
        let r = analyze(48000, 6, &x).unwrap();
        assert_eq!(r.integrated_lufs, f64::NEG_INFINITY);
    }

    // ---- channel layouts (see the table on `channel_weights`) ---------------------------------------------------------------------
    const SURR: f64 = 1.41253754462275; // +1.5 dB, BS.1770 surround weight

    /// The weights `channel_weights` is documented to return for `ch` channels.
    fn expected_weights(ch: usize) -> Vec<f64> {
        match ch {
            1 => vec![1.0],
            2 => vec![1.0, 1.0],
            3 => vec![1.0, 1.0, 1.0],
            4 => vec![1.0, 1.0, SURR, SURR],
            5 => vec![1.0, 1.0, 1.0, SURR, SURR],
            6 => vec![1.0, 1.0, 1.0, 0.0, SURR, SURR],
            7 => vec![1.0, 1.0, 1.0, 0.0, SURR, SURR, 1.0],
            _ => vec![1.0, 1.0, 1.0, 0.0, SURR, SURR, SURR, SURR],
        }
    }

    /// Integrated loudness of a 997 Hz tone (-20 dBFS) present only on channel `only` of a `channels`-channel stream (1 s at 48 kHz).
    fn tone_only_on(channels: usize, only: usize) -> f64 {
        let rate = 48000usize;
        let mut x = vec![0f32; rate * channels];
        for i in 0..rate {
            x[i * channels + only] = (0.1 * (2.0 * PI * 997.0 * i as f64 / rate as f64).sin()) as f32;
        }
        analyze(48000, channels, &x).unwrap().integrated_lufs
    }

    #[test]
    fn channel_layouts_weight_table_is_pinned() {
        // A change here moves the loudness of every multichannel file: make it deliberate.
        for ch in 1..=8usize {
            assert_eq!(channel_weights(ch), expected_weights(ch), "{ch} channels");
        }
    }

    #[test]
    fn channel_layouts_each_channel_reads_its_own_weight() {
        // Measured through the whole filter chain, not by looking at the table: a tone on channel c alone must read
        // 10*log10(weight_c) dB relative to the same tone on channel 0 (weight 1.0 in every layout); LFE must not register at all.
        for ch in 1..=8usize {
            let reference = tone_only_on(ch, 0);
            assert!(reference.is_finite(), "{ch} channels: reference tone must register");
            for (c, &wc) in expected_weights(ch).iter().enumerate() {
                let got = tone_only_on(ch, c);
                if wc == 0.0 {
                    assert_eq!(got, f64::NEG_INFINITY, "{ch} channels, channel {c} (LFE) must be ignored");
                } else {
                    let diff = got - reference;
                    let want = 10.0 * wc.log10();
                    assert!(close(diff, want, 0.01), "{ch} channels, channel {c}: {diff} dB, want {want}");
                }
            }
        }
    }

    #[test]
    fn channel_layouts_identical_programme_sums_the_weights() {
        // The same tone on every channel: power adds up as sum(weights), so the stream reads mono + 10*log10(sum(w)).
        // 2ch +3.01 dB, 3ch +4.77, 4ch +6.84, 5ch/6ch +7.65, 7ch +8.34, 8ch +9.37.
        let mono = analyze(48000, 1, &sine_interleaved(997.0, 0.1, 48000.0, 1.0, 1)).unwrap().integrated_lufs;
        for ch in 1..=8usize {
            let x = sine_interleaved(997.0, 0.1, 48000.0, 1.0, ch);
            let got = analyze(48000, ch, &x).unwrap().integrated_lufs;
            let want = mono + 10.0 * expected_weights(ch).iter().sum::<f64>().log10();
            assert!(close(got, want, 0.01), "{ch} channels: {got} LUFS, want {want}");
        }
    }

    fn assert_same_loudness(ch: usize, l: usize, r: usize) {
        let (a, b) = (tone_only_on(ch, l), tone_only_on(ch, r));
        assert!(close(a, b, 0.005), "{ch} channels: channel {l} = {a}, channel {r} = {b}");
    }

    #[test]
    fn channel_layouts_are_left_right_symmetric() {
        // Swapping left and right must never change the loudness. With the assumed order every layout pairs up as below; 7ch has a lone
        // centre-type channel last. If a real 7-channel source turns out to use another order, THIS is the test that stops being true.
        assert_same_loudness(2, 0, 1);
        assert_same_loudness(4, 0, 1);
        assert_same_loudness(4, 2, 3);
        assert_same_loudness(5, 0, 1);
        assert_same_loudness(5, 3, 4);
        assert_same_loudness(6, 0, 1);
        assert_same_loudness(6, 4, 5);
        assert_same_loudness(7, 0, 1);
        assert_same_loudness(7, 4, 5);
        assert_same_loudness(8, 0, 1);
        assert_same_loudness(8, 4, 5);
        assert_same_loudness(8, 6, 7);
        // 7 channels: the last channel is treated like a front/centre channel (weight 1.0), not like a surround
        assert_same_loudness(7, 6, 2);
    }

    #[test]
    fn channel_layouts_channels_add_in_power() {
        // The same tone on L (weight 1) and Ls (weight +1.5 dB) of a 6-channel stream reads reference + 10*log10(1 + SURR): the per-channel
        // filter states do not interact and nothing leaks between channels.
        let n = 48000usize;
        let mut x = vec![0f32; n * 6];
        for i in 0..n {
            let v = (0.1 * (2.0 * PI * 997.0 * i as f64 / 48000.0).sin()) as f32;
            x[i * 6] = v;
            x[i * 6 + 4] = v;
        }
        let got = analyze(48000, 6, &x).unwrap().integrated_lufs;
        let want = tone_only_on(6, 0) + 10.0 * (1.0 + SURR).log10();
        assert!(close(got, want, 0.01), "{got} LUFS, want {want}");
    }
}
