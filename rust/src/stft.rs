//! Windowed STFT / inverse STFT with exact overlap-add reconstruction, built on [`RealFft`](crate::fft::RealFft).
//!
//! Frames are centred (the signal is zero-padded by `n_fft / 2` on both sides), the analysis and synthesis window are the same
//! square-root-Hann window and the overlap-add is normalised by the sum of squared windows, so reconstruction is exact for any hop
//! that keeps that sum positive (`hop <= n_fft / 2`; `n_fft / 4` is the usual choice for separation models).
#![forbid(unsafe_code)]

use crate::error::{Error, Result};
use crate::fft::RealFft;
use std::f64::consts::PI;

/// STFT plan.
#[derive(Clone, Debug)]
pub struct Stft {
    n_fft: usize,
    hop: usize,
    window: Vec<f64>,
    fft: RealFft,
    buf: Vec<f64>,
    re: Vec<f64>,
    im: Vec<f64>,
}

/// A spectrogram: `frames * bins` complex values, frame-major (`[frame][bin]`).
#[derive(Clone, Debug, PartialEq)]
pub struct Spectrogram {
    /// Number of time frames.
    pub frames: usize,
    /// Bins per frame (`n_fft / 2 + 1`).
    pub bins: usize,
    /// Real parts.
    pub re: Vec<f32>,
    /// Imaginary parts.
    pub im: Vec<f32>,
}

impl Stft {
    /// `n_fft` a power of two in 8..=65536, `hop` in 1..=n_fft/2.
    pub fn new(n_fft: usize, hop: usize) -> Result<Self> {
        if !(8..=65536).contains(&n_fft) || !n_fft.is_power_of_two() {
            return Err(Error::BadArg("n_fft must be a power of two in 8..=65536"));
        }
        if hop == 0 || hop > n_fft / 2 {
            return Err(Error::BadArg("hop must be in 1..=n_fft/2"));
        }
        let window: Vec<f64> = (0..n_fft).map(|i| (0.5 - 0.5 * (2.0 * PI * i as f64 / n_fft as f64).cos()).sqrt()).collect();
        let bins = n_fft / 2 + 1;
        Ok(Stft { n_fft, hop, window, fft: RealFft::new(n_fft)?, buf: vec![0.0; n_fft], re: vec![0.0; bins], im: vec![0.0; bins] })
    }

    /// FFT size.
    pub fn n_fft(&self) -> usize {
        self.n_fft
    }
    /// Hop size.
    pub fn hop(&self) -> usize {
        self.hop
    }
    /// Bins per frame.
    pub fn bins(&self) -> usize {
        self.n_fft / 2 + 1
    }

    /// Number of frames [`forward`](Self::forward) produces for `samples` input samples.
    pub fn frames_for(&self, samples: usize) -> usize {
        if samples == 0 {
            0
        } else {
            // enough frames that every output sample is covered by all windows overlapping it (a few spare frames at the end are zero-padded)
            1 + samples.saturating_add(self.n_fft - 1) / self.hop
        }
    }

    /// Analyses a mono signal.
    pub fn forward(&mut self, signal: &[f32]) -> Spectrogram {
        let frames = self.frames_for(signal.len());
        let bins = self.bins();
        let mut out = Spectrogram { frames, bins, re: vec![0.0; frames * bins], im: vec![0.0; frames * bins] };
        // sizes are exact by construction, so this cannot fail
        let _ = self.forward_into(signal, &mut out.re, &mut out.im);
        out
    }

    /// Like [`forward`](Self::forward) but writes into caller buffers of at least `frames_for(signal.len()) * bins()` values each.
    /// Returns the number of frames written.
    pub fn forward_into(&mut self, signal: &[f32], out_re: &mut [f32], out_im: &mut [f32]) -> Result<usize> {
        let frames = self.frames_for(signal.len());
        let bins = self.bins();
        let need = frames.checked_mul(bins).ok_or(Error::BadArg("signal too long"))?;
        if out_re.len() < need || out_im.len() < need {
            return Err(Error::BufferTooSmall);
        }
        let pad = (self.n_fft / 2) as isize;
        for f in 0..frames {
            let start = (f * self.hop) as isize - pad;
            for i in 0..self.n_fft {
                let idx = start + i as isize;
                let x = if idx >= 0 && (idx as usize) < signal.len() { signal[idx as usize] as f64 } else { 0.0 };
                self.buf[i] = x * self.window[i];
            }
            self.fft.forward(&self.buf, &mut self.re, &mut self.im);
            for b in 0..bins {
                out_re[f * bins + b] = self.re[b] as f32;
                out_im[f * bins + b] = self.im[b] as f32;
            }
        }
        Ok(frames)
    }

    /// Inverse transform with overlap-add; returns exactly `samples` samples.
    pub fn inverse(&mut self, spec: &Spectrogram, samples: usize) -> Result<Vec<f32>> {
        let bins = self.bins();
        if spec.bins != bins || spec.re.len() != spec.frames * bins || spec.im.len() != spec.re.len() {
            return Err(Error::BadArg("spectrogram shape does not match the plan"));
        }
        let mut out = vec![0f32; samples];
        self.inverse_into(&spec.re, &spec.im, spec.frames, &mut out)?;
        Ok(out)
    }

    /// Inverse transform from raw `frames * bins` arrays into `out` (its length is the number of samples reconstructed).
    pub fn inverse_into(&mut self, re: &[f32], im: &[f32], frames: usize, out: &mut [f32]) -> Result<()> {
        let bins = self.bins();
        let need = frames.checked_mul(bins).ok_or(Error::BadArg("too many frames"))?;
        if re.len() < need || im.len() < need {
            return Err(Error::BadArg("spectrogram arrays shorter than frames * bins"));
        }
        let samples = out.len();
        let pad = self.n_fft / 2;
        let total = samples.checked_add(2 * pad + self.n_fft).ok_or(Error::BadArg("signal too long"))?;
        let mut acc = vec![0.0f64; total];
        let mut wsum = vec![0.0f64; total];
        for f in 0..frames {
            for b in 0..bins {
                self.re[b] = re[f * bins + b] as f64;
                self.im[b] = im[f * bins + b] as f64;
            }
            self.fft.inverse(&self.re, &self.im, &mut self.buf);
            let start = f * self.hop; // position in the padded timeline
            if start + self.n_fft > total {
                break;
            }
            for i in 0..self.n_fft {
                acc[start + i] += self.buf[i] * self.window[i];
                wsum[start + i] += self.window[i] * self.window[i];
            }
        }
        for (i, o) in out.iter_mut().enumerate() {
            let p = i + pad;
            *o = if wsum[p] > 1e-9 { (acc[p] / wsum[p]) as f32 } else { 0.0 };
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Rng;

    fn snr_db(a: &[f32], b: &[f32]) -> f64 {
        let (mut s, mut e) = (0.0f64, 0.0f64);
        for (x, y) in a.iter().zip(b) {
            s += (*x as f64).powi(2);
            e += ((*x - *y) as f64).powi(2);
        }
        if e == 0.0 {
            300.0
        } else {
            10.0 * (s / e).log10()
        }
    }

    #[test]
    fn exact_reconstruction_on_noise() {
        let mut rng = Rng::new(7);
        for (n_fft, hop) in [(512usize, 128usize), (1024, 256), (2048, 512), (1024, 512), (256, 64)] {
            for len in [1usize, 5, 255, 4096, 10_007] {
                let x: Vec<f32> = (0..len).map(|_| rng.signed() as f32).collect();
                let mut st = Stft::new(n_fft, hop).unwrap();
                let spec = st.forward(&x);
                let y = st.inverse(&spec, x.len()).unwrap();
                assert_eq!(y.len(), x.len());
                let snr = snr_db(&x, &y);
                assert!(snr > 120.0, "n_fft {n_fft} hop {hop} len {len}: SNR {snr}");
            }
        }
    }

    #[test]
    fn tone_lands_in_the_right_bin() {
        let rate = 48000.0;
        let x: Vec<f32> = (0..48000).map(|i| (2.0 * PI * 3000.0 * i as f64 / rate).sin() as f32).collect();
        let mut st = Stft::new(1024, 256).unwrap();
        let s = st.forward(&x);
        let f = s.frames / 2;
        let mags: Vec<f32> = (0..s.bins).map(|b| s.re[f * s.bins + b].hypot(s.im[f * s.bins + b])).collect();
        let peak = mags.iter().enumerate().max_by(|a, b| a.1.partial_cmp(b.1).unwrap()).unwrap().0;
        assert_eq!(peak, (3000.0 / rate * 1024.0).round() as usize);
    }

    #[test]
    fn rejects_bad_plans_and_shapes() {
        assert!(Stft::new(1000, 250).is_err());
        assert!(Stft::new(1024, 0).is_err());
        assert!(Stft::new(1024, 600).is_err());
        let mut st = Stft::new(512, 128).unwrap();
        let bad = Spectrogram { frames: 2, bins: 10, re: vec![0.0; 20], im: vec![0.0; 20] };
        assert!(st.inverse(&bad, 100).is_err());
        assert_eq!(st.frames_for(0), 0);
        assert!(st.forward(&[]).re.is_empty());
    }
}
