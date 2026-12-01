//! Deterministic helpers for unit tests (no external RNG crate).
#![forbid(unsafe_code)]
#![allow(dead_code)]

/// xorshift64* generator.
pub struct Rng(pub u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(seed.max(1))
    }
    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    /// Uniform in [0, 1).
    pub fn f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
    /// Uniform in [-1, 1).
    pub fn signed(&mut self) -> f64 {
        self.f64() * 2.0 - 1.0
    }
    pub fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next_u64() % n as u64) as usize
        }
    }
}

/// Interleaved stereo sine: `amp` linear, same signal on every channel.
pub fn sine_interleaved(freq: f64, amp: f64, rate: f64, secs: f64, channels: usize) -> Vec<f32> {
    let n = (rate * secs).round() as usize;
    let mut v = Vec::with_capacity(n * channels);
    for i in 0..n {
        let s = (amp * (2.0 * std::f64::consts::PI * freq * i as f64 / rate).sin()) as f32;
        for _ in 0..channels {
            v.push(s);
        }
    }
    v
}

pub fn db(x: f64) -> f64 {
    10f64.powf(x / 20.0)
}
