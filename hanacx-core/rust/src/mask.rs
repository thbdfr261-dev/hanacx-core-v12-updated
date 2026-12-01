//! Stem-mask post-processing: turn per-stem magnitude estimates from a separation model into soft masks that sum to exactly one in every
//! time-frequency bin, apply them to the mixture STFT and reconstruct the stems.
//!
//! Because the masks sum to 1 and the STFT is linear, the stems always add back up to the mixture (to float precision) no matter how
//! wrong the estimates are. That property is checked by the tests and is what makes this safe to put behind a model whose output is
//! not trusted.
#![forbid(unsafe_code)]

use crate::error::{Error, Result};
use crate::stft::{Spectrogram, Stft};

/// Largest number of stems.
pub const MAX_STEMS: usize = 16;

#[inline]
fn weight(e: f32, power: f32) -> f32 {
    let a = if e.is_finite() { e.abs() } else { 0.0 };
    if power == 2.0 {
        a * a
    } else if power == 1.0 {
        a
    } else {
        a.powf(power)
    }
}

fn check(power: f32, stems: usize) -> Result<()> {
    if !(1..=MAX_STEMS).contains(&stems) {
        return Err(Error::BadArg("stems must be 1..=16"));
    }
    if !(power.is_finite() && (0.5..=4.0).contains(&power)) {
        return Err(Error::BadArg("power must be in 0.5..=4"));
    }
    Ok(())
}

/// Soft ratio masks `m_s = |e_s|^p / sum_k |e_k|^p` (`p = 2` is the Wiener-style mask). `estimates` holds the stems back to back
/// (`stems * n` values, stem-major); `out` has the same shape. Bins where every estimate is (numerically) zero get `1 / stems`, so the
/// masks always sum to one.
pub fn ratio_masks(estimates: &[f32], stems: usize, power: f32, out: &mut [f32]) -> Result<()> {
    check(power, stems)?;
    if estimates.len() != out.len() || estimates.len() % stems != 0 {
        return Err(Error::BadArg("estimates / out shape mismatch"));
    }
    let n = estimates.len() / stems;
    for i in 0..n {
        let mut sum = 0f32;
        for s in 0..stems {
            sum += weight(estimates[s * n + i], power);
        }
        for s in 0..stems {
            out[s * n + i] = if sum > 1e-20 && sum.is_finite() { weight(estimates[s * n + i], power) / sum } else { 1.0 / stems as f32 };
        }
    }
    Ok(())
}

/// Separates `mixture` (mono) into `stems` signals of the same length using magnitude estimates shaped like the mixture's spectrogram
/// (`stems * frames * bins`, see [`Stft::frames_for`]). Memory use is about `8 * frames * bins` bytes plus the estimates: process long
/// material in segments.
pub fn separate(stft: &mut Stft, mixture: &[f32], estimates: &[f32], stems: usize, power: f32) -> Result<Vec<Vec<f32>>> {
    check(power, stems)?;
    let spec = stft.forward(mixture);
    let n = spec.frames * spec.bins;
    if estimates.len() != stems * n {
        return Err(Error::BadArg("estimates must hold stems * frames * bins values"));
    }
    let mut sums = vec![0f32; n];
    for s in 0..stems {
        for (acc, &e) in sums.iter_mut().zip(&estimates[s * n..(s + 1) * n]) {
            *acc += weight(e, power);
        }
    }
    let uniform = 1.0 / stems as f32;
    let mut out = Vec::with_capacity(stems);
    for s in 0..stems {
        let est = &estimates[s * n..(s + 1) * n];
        let mut part = Spectrogram { frames: spec.frames, bins: spec.bins, re: vec![0.0; n], im: vec![0.0; n] };
        for i in 0..n {
            let m = if sums[i] > 1e-20 && sums[i].is_finite() { weight(est[i], power) / sums[i] } else { uniform };
            part.re[i] = spec.re[i] * m;
            part.im[i] = spec.im[i] * m;
        }
        out.push(stft.inverse(&part, mixture.len())?);
    }
    Ok(out)
}

/// Scale-invariant signal-to-distortion ratio in dB (`reference` is the true source). Returns `-inf` when the reference is silent and
/// 300 dB for a perfect match.
pub fn si_sdr(reference: &[f32], estimate: &[f32]) -> f64 {
    let n = reference.len().min(estimate.len());
    let (mut rr, mut er) = (0.0f64, 0.0f64);
    for i in 0..n {
        rr += reference[i] as f64 * reference[i] as f64;
        er += estimate[i] as f64 * reference[i] as f64;
    }
    if rr <= 0.0 {
        return f64::NEG_INFINITY;
    }
    let alpha = er / rr;
    let (mut tt, mut nn) = (0.0f64, 0.0f64);
    for i in 0..n {
        let t = alpha * reference[i] as f64;
        let d = estimate[i] as f64 - t;
        tt += t * t;
        nn += d * d;
    }
    if nn <= 0.0 {
        300.0
    } else {
        10.0 * (tt / nn).log10()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Rng;
    use std::f64::consts::PI;

    fn mags(st: &mut Stft, x: &[f32]) -> Vec<f32> {
        let s = st.forward(x);
        s.re.iter().zip(&s.im).map(|(a, b)| a.hypot(*b)).collect()
    }

    fn two_sources(n: usize) -> (Vec<f32>, Vec<f32>) {
        let rate = 44_100.0;
        let a: Vec<f32> = (0..n)
            .map(|i| {
                let t = i as f64 / rate;
                (0.4 * (2.0 * PI * 220.0 * t).sin() + 0.2 * (2.0 * PI * 440.0 * t).sin() + 0.1 * (2.0 * PI * 660.0 * t).sin()) as f32
            })
            .collect();
        let b: Vec<f32> = (0..n)
            .map(|i| {
                let t = i as f64 / rate;
                let am = 0.6 + 0.4 * (2.0 * PI * 3.0 * t).sin();
                (am * (0.3 * (2.0 * PI * 3000.0 * t).sin() + 0.2 * (2.0 * PI * 5200.0 * t).sin() + 0.1 * (2.0 * PI * 7100.0 * t).sin()))
                    as f32
            })
            .collect();
        (a, b)
    }

    #[test]
    fn masks_sum_to_one_even_for_garbage() {
        let mut rng = Rng::new(3);
        for stems in [1usize, 2, 4, 7] {
            let n = 257;
            let mut est: Vec<f32> = (0..stems * n).map(|_| rng.signed() as f32 * 5.0).collect();
            est[3] = f32::NAN;
            if stems > 1 {
                est[n + 4] = f32::INFINITY;
            }
            for i in 10..20 {
                for s in 0..stems {
                    est[s * n + i] = 0.0; // silent bins
                }
            }
            for power in [0.5f32, 1.0, 2.0, 3.0] {
                let mut m = vec![0f32; est.len()];
                ratio_masks(&est, stems, power, &mut m).unwrap();
                for i in 0..n {
                    let sum: f32 = (0..stems).map(|s| m[s * n + i]).sum();
                    assert!((sum - 1.0).abs() < 1e-5, "stems {stems} power {power} bin {i}: {sum}");
                    assert!((0..stems).all(|s| (0.0..=1.0).contains(&m[s * n + i])));
                }
            }
        }
    }

    #[test]
    fn oracle_wiener_masks_separate_disjoint_sources() {
        let (a, b) = two_sources(44_100 * 3);
        let mix: Vec<f32> = a.iter().zip(&b).map(|(x, y)| x + y).collect();
        let mut st = Stft::new(2048, 512).unwrap();
        let mut est = mags(&mut st, &a);
        est.extend(mags(&mut st, &b));
        let out = separate(&mut st, &mix, &est, 2, 2.0).unwrap();
        let (sa, sb) = (si_sdr(&a, &out[0]), si_sdr(&b, &out[1]));
        assert!(sa > 30.0 && sb > 30.0, "SI-SDR {sa:.1} / {sb:.1} dB");
        let sum: Vec<f32> = out[0].iter().zip(&out[1]).map(|(x, y)| x + y).collect();
        assert!(si_sdr(&mix, &sum) > 120.0, "stems must add back to the mixture");
    }

    #[test]
    fn wrong_estimates_still_conserve_the_mixture() {
        let mut rng = Rng::new(11);
        let (a, b) = two_sources(20_000);
        let mix: Vec<f32> = a.iter().zip(&b).map(|(x, y)| x + y).collect();
        let mut st = Stft::new(1024, 256).unwrap();
        let n = st.frames_for(mix.len()) * st.bins();
        let est: Vec<f32> = (0..3 * n).map(|_| rng.f64() as f32).collect();
        let out = separate(&mut st, &mix, &est, 3, 2.0).unwrap();
        let mut sum = vec![0f32; mix.len()];
        for o in &out {
            for (s, v) in sum.iter_mut().zip(o) {
                *s += v;
            }
        }
        assert!(si_sdr(&mix, &sum) > 120.0);
    }

    #[test]
    fn rejects_bad_arguments() {
        let mut st = Stft::new(512, 128).unwrap();
        let x = vec![0.1f32; 1000];
        assert!(separate(&mut st, &x, &[0.0; 10], 2, 2.0).is_err());
        assert!(separate(&mut st, &x, &[], 0, 2.0).is_err());
        assert!(separate(&mut st, &x, &[], 17, 2.0).is_err());
        assert!(separate(&mut st, &x, &[], 2, f32::NAN).is_err());
        assert!(separate(&mut st, &x, &[], 2, 9.0).is_err());
        let mut out = [0f32; 5];
        assert!(ratio_masks(&[0.0; 6], 2, 2.0, &mut out).is_err());
        assert!(ratio_masks(&[0.0; 5], 2, 2.0, &mut out).is_err());
    }

    #[test]
    fn si_sdr_basics() {
        let r: Vec<f32> = (0..1000).map(|i| (i as f32 * 0.1).sin()).collect();
        assert_eq!(si_sdr(&r, &r), 300.0);
        let scaled: Vec<f32> = r.iter().map(|x| x * 0.3).collect();
        assert!(si_sdr(&r, &scaled) > 100.0, "scale invariant");
        assert_eq!(si_sdr(&[0.0; 10], &[1.0; 10]), f64::NEG_INFINITY);
        let noisy: Vec<f32> = r.iter().enumerate().map(|(i, x)| x + 0.01 * ((i * 7919) % 13) as f32 / 13.0).collect();
        assert!(si_sdr(&r, &noisy) > 20.0 && si_sdr(&r, &noisy) < 60.0);
    }
}
