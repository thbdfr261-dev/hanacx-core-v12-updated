//! Power-of-two FFTs in `f64`: a split-radix-free, cache-friendly iterative radix-2 complex FFT with per-stage contiguous
//! twiddle tables (the inner loops are plain zipped slices, so LLVM auto-vectorises them), and a real-input FFT built on
//! an `N/2` complex transform. Plans own all scratch memory: no allocation happens per call.
#![forbid(unsafe_code)]

use crate::error::{Error, Result};
use std::f64::consts::PI;

/// Complex FFT plan of size `n` (power of two, `n >= 1`). Data is split into separate `re` / `im` slices.
#[derive(Debug, Clone)]
pub struct ComplexFft {
    n: usize,
    bitrev: Vec<u32>,
    // stage with half-size h (h = 1, 2, 4 ...) uses tw[h-1 .. 2h-1]: exp(-2*pi*i*k / (2h)), k = 0..h
    tw_re: Vec<f64>,
    tw_im: Vec<f64>,
}

impl ComplexFft {
    /// Build a plan. `n` must be a power of two between 1 and 2^26.
    pub fn new(n: usize) -> Result<Self> {
        if n == 0 || !n.is_power_of_two() || n > (1 << 26) {
            return Err(Error::BadArg("fft size must be a power of two in 1..=2^26"));
        }
        let bits = n.trailing_zeros();
        let bitrev = (0..n as u32).map(|i| if bits == 0 { 0 } else { i.reverse_bits() >> (32 - bits) }).collect();
        let mut tw_re = Vec::with_capacity(n.saturating_sub(1));
        let mut tw_im = Vec::with_capacity(n.saturating_sub(1));
        let mut h = 1usize;
        while h < n {
            for k in 0..h {
                let a = -PI * k as f64 / h as f64;
                let (s, c) = a.sin_cos();
                tw_re.push(c);
                tw_im.push(s);
            }
            h *= 2;
        }
        Ok(ComplexFft { n, bitrev, tw_re, tw_im })
    }

    /// Transform size.
    pub fn len(&self) -> usize {
        self.n
    }

    /// Always `false` (a plan has at least one point); provided for API symmetry with `len`.
    pub fn is_empty(&self) -> bool {
        false
    }

    /// In-place forward transform `X[k] = sum x[n] e^{-2 pi i n k / N}` (unnormalised).
    ///
    /// # Panics
    /// If `re.len() != n` or `im.len() != n`.
    pub fn forward(&self, re: &mut [f64], im: &mut [f64]) {
        let n = self.n;
        assert!(re.len() == n && im.len() == n, "ComplexFft::forward: slice length must equal the plan size");
        if n == 1 {
            return;
        }
        for (i, &rev) in self.bitrev.iter().enumerate() {
            let j = rev as usize;
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        // h = 1: twiddle 1
        for (r, m) in re.chunks_exact_mut(2).zip(im.chunks_exact_mut(2)) {
            let (a, b) = (r[0], r[1]);
            r[0] = a + b;
            r[1] = a - b;
            let (a, b) = (m[0], m[1]);
            m[0] = a + b;
            m[1] = a - b;
        }
        if n == 2 {
            return;
        }
        // h = 2: twiddles 1 and -i
        for (r, m) in re.chunks_exact_mut(4).zip(im.chunks_exact_mut(4)) {
            let (r0, r1, r2, r3) = (r[0], r[1], r[2], r[3]);
            let (m0, m1, m2, m3) = (m[0], m[1], m[2], m[3]);
            // x2 * 1, x3 * (-i) = (m3, -r3)
            r[0] = r0 + r2;
            m[0] = m0 + m2;
            r[2] = r0 - r2;
            m[2] = m0 - m2;
            r[1] = r1 + m3;
            m[1] = m1 - r3;
            r[3] = r1 - m3;
            m[3] = m1 + r3;
        }
        let mut h = 4usize;
        while h < n {
            let wr = &self.tw_re[h - 1..2 * h - 1];
            let wi = &self.tw_im[h - 1..2 * h - 1];
            for (cr, ci) in re.chunks_exact_mut(2 * h).zip(im.chunks_exact_mut(2 * h)) {
                let (ar, br) = cr.split_at_mut(h);
                let (ai, bi) = ci.split_at_mut(h);
                for k in 0..h {
                    let tr = br[k] * wr[k] - bi[k] * wi[k];
                    let ti = br[k] * wi[k] + bi[k] * wr[k];
                    br[k] = ar[k] - tr;
                    bi[k] = ai[k] - ti;
                    ar[k] += tr;
                    ai[k] += ti;
                }
            }
            h *= 2;
        }
    }

    /// In-place inverse transform, scaled by `1/N` so that `inverse(forward(x)) == x`.
    pub fn inverse(&self, re: &mut [f64], im: &mut [f64]) {
        // ifft(z) = swap(fft(swap(z))) / N
        self.forward(im, re);
        let s = 1.0 / self.n as f64;
        for v in re.iter_mut() {
            *v *= s;
        }
        for v in im.iter_mut() {
            *v *= s;
        }
    }
}

/// Real-input FFT plan of size `n` (power of two, `n >= 4`); produces/consumes `n/2 + 1` bins.
#[derive(Debug, Clone)]
pub struct RealFft {
    n: usize,
    fft: ComplexFft,
    w_re: Vec<f64>, // exp(-2 pi i k / n), k = 0..=n/2
    w_im: Vec<f64>,
    zr: Vec<f64>,
    zi: Vec<f64>,
}

impl RealFft {
    /// Build a plan for `n` real samples. `n` must be a power of two in `4..=2^26`.
    pub fn new(n: usize) -> Result<Self> {
        if n < 4 || !n.is_power_of_two() || n > (1 << 26) {
            return Err(Error::BadArg("real fft size must be a power of two in 4..=2^26"));
        }
        let m = n / 2;
        let fft = ComplexFft::new(m)?;
        let mut w_re = Vec::with_capacity(m + 1);
        let mut w_im = Vec::with_capacity(m + 1);
        for k in 0..=m {
            let (s, c) = (-2.0 * PI * k as f64 / n as f64).sin_cos();
            w_re.push(c);
            w_im.push(s);
        }
        Ok(RealFft { n, fft, w_re, w_im, zr: vec![0.0; m], zi: vec![0.0; m] })
    }

    /// Number of real samples per transform.
    pub fn len(&self) -> usize {
        self.n
    }

    /// Always `false`.
    pub fn is_empty(&self) -> bool {
        false
    }

    /// Number of complex output bins (`n/2 + 1`).
    pub fn bins(&self) -> usize {
        self.n / 2 + 1
    }

    /// Forward transform of `input` (`n` samples) into `out_re` / `out_im` (`n/2 + 1` bins each). Unnormalised.
    ///
    /// # Panics
    /// On a wrong slice length.
    pub fn forward(&mut self, input: &[f64], out_re: &mut [f64], out_im: &mut [f64]) {
        let n = self.n;
        let m = n / 2;
        assert!(input.len() == n && out_re.len() == m + 1 && out_im.len() == m + 1, "RealFft::forward: bad slice length");
        for k in 0..m {
            self.zr[k] = input[2 * k];
            self.zi[k] = input[2 * k + 1];
        }
        self.fft.forward(&mut self.zr, &mut self.zi);
        out_re[0] = self.zr[0] + self.zi[0];
        out_im[0] = 0.0;
        out_re[m] = self.zr[0] - self.zi[0];
        out_im[m] = 0.0;
        for k in 1..m {
            let (ar, ai) = (self.zr[k], self.zi[k]);
            let (br, bi) = (self.zr[m - k], -self.zi[m - k]); // conj(Z[M-k])
            let (er, ei) = (0.5 * (ar + br), 0.5 * (ai + bi));
            let (dr, di) = (ar - br, ai - bi);
            let (or_, oi) = (0.5 * di, -0.5 * dr); // (Z - conj)/(2i)
            out_re[k] = er + self.w_re[k] * or_ - self.w_im[k] * oi;
            out_im[k] = ei + self.w_re[k] * oi + self.w_im[k] * or_;
        }
    }

    /// Inverse of [`forward`](Self::forward): `in_re` / `in_im` hold `n/2 + 1` bins, `output` receives `n` samples
    /// (scaled so that `inverse(forward(x)) == x`). The imaginary parts of bin 0 and bin `n/2` are ignored.
    ///
    /// # Panics
    /// On a wrong slice length.
    pub fn inverse(&mut self, in_re: &[f64], in_im: &[f64], output: &mut [f64]) {
        let n = self.n;
        let m = n / 2;
        assert!(output.len() == n && in_re.len() == m + 1 && in_im.len() == m + 1, "RealFft::inverse: bad slice length");
        for k in 0..m {
            let (ar, ai) = (in_re[k], if k == 0 { 0.0 } else { in_im[k] });
            let (br, bi) = (in_re[m - k], if k == 0 { 0.0 } else { -in_im[m - k] }); // conj(X[M-k]), X[M] is real
            let (er, ei) = (0.5 * (ar + br), 0.5 * (ai + bi));
            let (dr, di) = (0.5 * (ar - br), 0.5 * (ai - bi));
            // O = conj(W^k) * d, W^k = w_re + i w_im  ->  conj = (w_re, -w_im)
            let (or_, oi) = (self.w_re[k] * dr + self.w_im[k] * di, self.w_re[k] * di - self.w_im[k] * dr);
            // Z = E + i O
            self.zr[k] = er - oi;
            self.zi[k] = ei + or_;
        }
        self.fft.inverse(&mut self.zr, &mut self.zi);
        for k in 0..m {
            output[2 * k] = self.zr[k];
            output[2 * k + 1] = self.zi[k];
        }
    }
}

/// Magnitudes `sqrt(re^2 + im^2)` of a spectrum into `out` (all slices must have the same length).
pub fn magnitudes(re: &[f64], im: &[f64], out: &mut [f64]) {
    for ((o, r), i) in out.iter_mut().zip(re).zip(im) {
        *o = r.hypot(*i);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Rng;

    fn naive_dft(x: &[f64]) -> (Vec<f64>, Vec<f64>) {
        let n = x.len();
        let mut re = vec![0.0; n];
        let mut im = vec![0.0; n];
        for k in 0..n {
            for (t, v) in x.iter().enumerate() {
                let a = -2.0 * PI * ((k * t) % n) as f64 / n as f64;
                re[k] += v * a.cos();
                im[k] += v * a.sin();
            }
        }
        (re, im)
    }

    #[test]
    fn real_fft_matches_naive_dft() {
        let mut rng = Rng::new(7);
        for &n in &[4usize, 8, 16, 32, 64, 256, 1024] {
            let x: Vec<f64> = (0..n).map(|_| rng.signed()).collect();
            let (nr, ni) = naive_dft(&x);
            let mut plan = RealFft::new(n).unwrap();
            let mut re = vec![0.0; n / 2 + 1];
            let mut im = vec![0.0; n / 2 + 1];
            plan.forward(&x, &mut re, &mut im);
            let mut err = 0.0f64;
            for k in 0..=n / 2 {
                err = err.max((re[k] - nr[k]).abs()).max((im[k] - ni[k]).abs());
            }
            assert!(err < 1e-10 * n as f64, "n={n} err={err}");
        }
    }

    #[test]
    fn complex_fft_matches_naive_dft() {
        let mut rng = Rng::new(11);
        for &n in &[1usize, 2, 4, 8, 16, 128] {
            let xr: Vec<f64> = (0..n).map(|_| rng.signed()).collect();
            let xi: Vec<f64> = (0..n).map(|_| rng.signed()).collect();
            // naive complex DFT
            let mut er = vec![0.0; n];
            let mut ei = vec![0.0; n];
            for k in 0..n {
                for t in 0..n {
                    let a = -2.0 * PI * ((k * t) % n) as f64 / n as f64;
                    er[k] += xr[t] * a.cos() - xi[t] * a.sin();
                    ei[k] += xr[t] * a.sin() + xi[t] * a.cos();
                }
            }
            let plan = ComplexFft::new(n).unwrap();
            let (mut re, mut im) = (xr.clone(), xi.clone());
            plan.forward(&mut re, &mut im);
            for k in 0..n {
                assert!((re[k] - er[k]).abs() < 1e-10 && (im[k] - ei[k]).abs() < 1e-10, "n={n} k={k}");
            }
            plan.inverse(&mut re, &mut im);
            for k in 0..n {
                assert!((re[k] - xr[k]).abs() < 1e-12 && (im[k] - xi[k]).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn inverse_round_trip() {
        let mut rng = Rng::new(3);
        for &n in &[4usize, 8, 512, 4096] {
            let x: Vec<f64> = (0..n).map(|_| rng.signed()).collect();
            let mut plan = RealFft::new(n).unwrap();
            let mut re = vec![0.0; n / 2 + 1];
            let mut im = vec![0.0; n / 2 + 1];
            plan.forward(&x, &mut re, &mut im);
            let mut y = vec![0.0; n];
            plan.inverse(&re, &im, &mut y);
            let err = x.iter().zip(&y).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
            assert!(err < 1e-12, "n={n} err={err}");
        }
    }

    #[test]
    fn parseval_holds() {
        let mut rng = Rng::new(5);
        let n = 2048;
        let x: Vec<f64> = (0..n).map(|_| rng.signed()).collect();
        let mut plan = RealFft::new(n).unwrap();
        let mut re = vec![0.0; n / 2 + 1];
        let mut im = vec![0.0; n / 2 + 1];
        plan.forward(&x, &mut re, &mut im);
        let time: f64 = x.iter().map(|v| v * v).sum();
        let mut freq = re[0] * re[0] + re[n / 2] * re[n / 2];
        for k in 1..n / 2 {
            freq += 2.0 * (re[k] * re[k] + im[k] * im[k]);
        }
        freq /= n as f64;
        assert!((time - freq).abs() / time < 1e-12, "time={time} freq={freq}");
    }

    #[test]
    fn linearity() {
        let mut rng = Rng::new(9);
        let n = 256;
        let a: Vec<f64> = (0..n).map(|_| rng.signed()).collect();
        let b: Vec<f64> = (0..n).map(|_| rng.signed()).collect();
        let c: Vec<f64> = a.iter().zip(&b).map(|(x, y)| 2.0 * x - 0.5 * y).collect();
        let mut plan = RealFft::new(n).unwrap();
        let bins = n / 2 + 1;
        let (mut ar, mut ai) = (vec![0.0; bins], vec![0.0; bins]);
        let (mut br, mut bi) = (vec![0.0; bins], vec![0.0; bins]);
        let (mut cr, mut ci) = (vec![0.0; bins], vec![0.0; bins]);
        plan.forward(&a, &mut ar, &mut ai);
        plan.forward(&b, &mut br, &mut bi);
        plan.forward(&c, &mut cr, &mut ci);
        for k in 0..bins {
            assert!((cr[k] - (2.0 * ar[k] - 0.5 * br[k])).abs() < 1e-11);
            assert!((ci[k] - (2.0 * ai[k] - 0.5 * bi[k])).abs() < 1e-11);
        }
    }

    #[test]
    fn rejects_bad_sizes() {
        assert!(ComplexFft::new(0).is_err());
        assert!(ComplexFft::new(12).is_err());
        assert!(RealFft::new(2).is_err());
        assert!(RealFft::new(100).is_err());
        assert!(RealFft::new(1 << 27).is_err());
    }

    #[test]
    fn pure_tone_lands_in_its_bin() {
        let n = 1024;
        let k0 = 37;
        let x: Vec<f64> = (0..n).map(|i| (2.0 * PI * k0 as f64 * i as f64 / n as f64).cos()).collect();
        let mut plan = RealFft::new(n).unwrap();
        let mut re = vec![0.0; n / 2 + 1];
        let mut im = vec![0.0; n / 2 + 1];
        plan.forward(&x, &mut re, &mut im);
        let mut mag = vec![0.0; n / 2 + 1];
        magnitudes(&re, &im, &mut mag);
        let peak = mag.iter().enumerate().max_by(|a, b| a.1.partial_cmp(b.1).unwrap()).unwrap().0;
        assert_eq!(peak, k0);
        assert!((mag[k0] - n as f64 / 2.0).abs() < 1e-9);
    }
}
