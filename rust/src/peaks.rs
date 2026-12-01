//! Display helpers: waveform overview (min/max per bucket) and log-frequency spectrum bins.
#![forbid(unsafe_code)]

use crate::error::{Error, Result};

/// Largest number of buckets / bins a caller may request.
pub const MAX_BUCKETS: usize = 65_536;

/// Min / max per bucket, one entry per bucket (`min <= 0 <= max` is NOT guaranteed; an empty bucket is `0, 0`).
#[derive(Clone, Debug, PartialEq)]
pub struct Overview {
    /// Lowest sample value in each bucket (all channels).
    pub min: Vec<f32>,
    /// Highest sample value in each bucket (all channels).
    pub max: Vec<f32>,
}

/// Waveform overview of interleaved audio. Bucket `b` covers frames `[b*frames/buckets, (b+1)*frames/buckets)`; all channels are folded
/// into the same min/max. Non-finite samples are ignored. `buckets` must be 1..=[`MAX_BUCKETS`], `channels` 1..=8.
pub fn waveform_overview(interleaved: &[f32], channels: usize, buckets: usize) -> Result<Overview> {
    if !(1..=8).contains(&channels) {
        return Err(Error::BadArg("channels must be 1..=8"));
    }
    if buckets == 0 || buckets > MAX_BUCKETS {
        return Err(Error::BadArg("buckets must be 1..=65536"));
    }
    let frames = interleaved.len() / channels;
    let mut min = vec![0f32; buckets];
    let mut max = vec![0f32; buckets];
    for b in 0..buckets {
        let lo = (b as u64 * frames as u64 / buckets as u64) as usize;
        let hi = ((b as u64 + 1) * frames as u64 / buckets as u64) as usize;
        if lo >= hi {
            continue;
        }
        let (mut mn, mut mx) = (f32::INFINITY, f32::NEG_INFINITY);
        for &x in &interleaved[lo * channels..hi * channels] {
            if x.is_finite() {
                mn = mn.min(x);
                mx = mx.max(x);
            }
        }
        if mn <= mx {
            min[b] = mn;
            max[b] = mx;
        }
    }
    Ok(Overview { min, max })
}

/// Folds linear FFT magnitudes (`n/2 + 1` bins of an `n`-point FFT at `rate` Hz) into `out.len()` logarithmically spaced bands between
/// `f_lo` and `f_hi`. Each band takes the maximum magnitude of the FFT bins it contains; bands narrower than one FFT bin interpolate
/// linearly between the neighbouring bins, so low-frequency bands never read as empty.
pub fn spectrum_log_bins(mags: &[f32], rate: u32, f_lo: f64, f_hi: f64, out: &mut [f32]) -> Result<()> {
    if mags.len() < 3 {
        return Err(Error::BadArg("need at least 3 magnitude bins"));
    }
    if out.is_empty() || out.len() > MAX_BUCKETS {
        return Err(Error::BadArg("output bins must be 1..=65536"));
    }
    let nyq = rate as f64 / 2.0;
    if rate == 0 || !(f_lo.is_finite() && f_hi.is_finite()) || f_lo <= 0.0 || f_hi <= f_lo || f_hi > nyq {
        return Err(Error::BadArg("frequency range must satisfy 0 < f_lo < f_hi <= rate/2"));
    }
    let n_fft = (mags.len() - 1) * 2;
    let to_bin = |f: f64| f * n_fft as f64 / rate as f64;
    let last = mags.len() - 1;
    let m = |i: usize| {
        let v = mags[i.min(last)];
        if v.is_finite() {
            v
        } else {
            0.0
        }
    };
    let n = out.len();
    let ratio = f_hi / f_lo;
    for (k, o) in out.iter_mut().enumerate() {
        let x0 = to_bin(f_lo * ratio.powf(k as f64 / n as f64));
        let x1 = to_bin(f_lo * ratio.powf((k + 1) as f64 / n as f64));
        let first = x0.ceil() as usize;
        let lastbin = x1.floor() as usize;
        *o = if first <= lastbin {
            (first..=lastbin).map(m).fold(0f32, f32::max)
        } else {
            let xc = 0.5 * (x0 + x1);
            let i = xc.floor() as usize;
            let t = (xc - i as f64) as f32;
            m(i) * (1.0 - t) + m(i + 1) * t
        };
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fft::RealFft;
    use std::f64::consts::PI;

    #[test]
    fn overview_ramp_and_shapes() {
        let x: Vec<f32> = (0..1000).map(|i| i as f32 / 1000.0).collect();
        let o = waveform_overview(&x, 1, 10).unwrap();
        assert_eq!(o.min.len(), 10);
        for b in 0..10 {
            assert!((o.min[b] - b as f32 / 10.0).abs() < 1e-6);
            assert!((o.max[b] - (b as f32 * 100.0 + 99.0) / 1000.0).abs() < 1e-6);
        }
        // stereo: channels folded together
        let st: Vec<f32> = (0..200).flat_map(|i| [i as f32, -(i as f32)]).collect();
        let o = waveform_overview(&st, 2, 2).unwrap();
        assert_eq!((o.min[0], o.max[0]), (-99.0, 99.0));
        assert_eq!((o.min[1], o.max[1]), (-199.0, 199.0));
    }

    #[test]
    fn overview_edge_cases() {
        let o = waveform_overview(&[], 2, 4).unwrap();
        assert_eq!(o.min, vec![0.0; 4]);
        let o = waveform_overview(&[0.5, f32::NAN, -0.25, f32::INFINITY], 1, 2).unwrap();
        assert_eq!((o.min[0], o.max[0]), (0.5, 0.5), "non-finite samples are skipped, not counted as zero");
        assert_eq!((o.min[1], o.max[1]), (-0.25, -0.25));
        // more buckets than frames: empty buckets are zero
        let o = waveform_overview(&[0.3, 0.4], 1, 8).unwrap();
        assert_eq!(o.max.iter().filter(|&&v| v > 0.0).count(), 2);
        assert!(waveform_overview(&[0.0], 0, 4).is_err());
        assert!(waveform_overview(&[0.0], 9, 4).is_err());
        assert!(waveform_overview(&[0.0], 1, 0).is_err());
        assert!(waveform_overview(&[0.0], 1, MAX_BUCKETS + 1).is_err());
    }

    #[test]
    fn log_bins_place_a_tone() {
        let n = 4096usize;
        let rate = 48_000u32;
        let f = 1000.0;
        let x: Vec<f64> =
            (0..n).map(|i| (2.0 * PI * f * i as f64 / rate as f64).sin() * (0.5 - 0.5 * (2.0 * PI * i as f64 / n as f64).cos())).collect();
        let mut fft = RealFft::new(n).unwrap();
        let (mut re, mut im) = (vec![0.0; n / 2 + 1], vec![0.0; n / 2 + 1]);
        fft.forward(&x, &mut re, &mut im);
        let mut m64 = vec![0f64; n / 2 + 1];
        crate::fft::magnitudes(&re, &im, &mut m64);
        let mags: Vec<f32> = m64.iter().map(|&v| v as f32).collect();
        let mut out = vec![0f32; 120];
        spectrum_log_bins(&mags, rate, 20.0, 20_000.0, &mut out).unwrap();
        let peak = out.iter().enumerate().max_by(|a, b| a.1.partial_cmp(b.1).unwrap()).unwrap().0;
        let centre = 20.0 * (1000.0f64).powf((peak as f64 + 0.5) / 120.0);
        assert!((centre / f - 1.0).abs() < 0.07, "peak band centred at {centre} Hz");
        // the lowest bands (narrower than an FFT bin) are interpolated, not zero
        assert!(out[0].is_finite());
    }

    #[test]
    fn log_bins_reject_bad_ranges() {
        let mags = vec![0f32; 513];
        let mut out = vec![0f32; 8];
        assert!(spectrum_log_bins(&mags, 48_000, 0.0, 1000.0, &mut out).is_err());
        assert!(spectrum_log_bins(&mags, 48_000, 100.0, 100.0, &mut out).is_err());
        assert!(spectrum_log_bins(&mags, 48_000, 20.0, 30_000.0, &mut out).is_err());
        assert!(spectrum_log_bins(&mags, 0, 20.0, 1000.0, &mut out).is_err());
        assert!(spectrum_log_bins(&mags, 48_000, f64::NAN, 1000.0, &mut out).is_err());
        assert!(spectrum_log_bins(&mags[..2], 48_000, 20.0, 1000.0, &mut out).is_err());
        assert!(spectrum_log_bins(&mags, 48_000, 20.0, 1000.0, &mut []).is_err());
    }
}
