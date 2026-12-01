//! Throughput of the analysis library: `cargo run --release --example bench`
//!
//! What this measures: wall-clock time of the library's public functions on SYNTHETIC input (deterministic pseudo-music: a few sines with slow
//! amplitude modulation plus noise; a hand-built ID3v2.4 tag). Best-of-N and median of N runs are printed; run it on a quiet machine.
//! What it does not measure: real decoded music, real files, an Android phone. Numbers from a different CPU are not comparable.
use hanacx_rs::{batch, fft, loudness, mask, peaks, stft, tags};
use std::hint::black_box;
use std::time::Instant;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn unit(&mut self) -> f32 {
        ((self.next() >> 40) as f32 / (1u64 << 24) as f32) * 2.0 - 1.0
    }
}

/// Interleaved pseudo-music: tones at different pitches per channel, 0.5 Hz amplitude modulation, noise at about -30 dB.
fn music(rate: u32, channels: usize, seconds: f64, seed: u64) -> Vec<f32> {
    let frames = (rate as f64 * seconds) as usize;
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15 ^ seed);
    let mut out = Vec::with_capacity(frames * channels);
    let tau = std::f64::consts::TAU;
    for n in 0..frames {
        let t = n as f64 / rate as f64;
        let env = 0.55 + 0.35 * (tau * 0.5 * t).sin();
        for c in 0..channels {
            let f = 110.0 * (1.0 + c as f64 * 0.01);
            let v = 0.30 * (tau * f * t).sin() + 0.20 * (tau * 3.0 * f * t).sin() + 0.12 * (tau * 7.1 * f * t).sin();
            out.push(((v * env) as f32 + 0.03 * rng.unit()).clamp(-1.0, 1.0));
        }
    }
    out
}

/// Runs `f` `reps` times; returns (best, median) in seconds.
fn time<F: FnMut()>(reps: usize, mut f: F) -> (f64, f64) {
    let mut t: Vec<f64> = (0..reps)
        .map(|_| {
            let s = Instant::now();
            f();
            s.elapsed().as_secs_f64()
        })
        .collect();
    t.sort_by(|a, b| a.partial_cmp(b).unwrap());
    (t[0], t[t.len() / 2])
}

fn row(name: &str, detail: &str, best: f64, med: f64) {
    println!("| {:<34} | {:<30} | {:>10.3} ms | {:>10.3} ms |", name, detail, best * 1e3, med * 1e3);
}

// ---- tiny ID3v2.4 builder (title / artist / album / ReplayGain TXXX / 500 KB JPEG-ish picture) ----
fn synchsafe(n: usize) -> [u8; 4] {
    [((n >> 21) & 0x7F) as u8, ((n >> 14) & 0x7F) as u8, ((n >> 7) & 0x7F) as u8, (n & 0x7F) as u8]
}
fn frame(id: &str, body: &[u8]) -> Vec<u8> {
    let mut v = id.as_bytes().to_vec();
    v.extend_from_slice(&synchsafe(body.len()));
    v.extend_from_slice(&[0, 0]);
    v.extend_from_slice(body);
    v
}
fn text(s: &str) -> Vec<u8> {
    let mut v = vec![3u8];
    v.extend_from_slice(s.as_bytes());
    v
}
fn id3_with_picture(picture_bytes: usize) -> Vec<u8> {
    let mut body = Vec::new();
    body.extend(frame("TIT2", &text("A title of ordinary length")));
    body.extend(frame("TPE1", &text("An Artist")));
    body.extend(frame("TALB", &text("An Album")));
    body.extend(frame("TRCK", &text("3/12")));
    let mut rg = vec![3u8];
    rg.extend_from_slice(b"REPLAYGAIN_TRACK_GAIN\0-6.50 dB");
    body.extend(frame("TXXX", &rg));
    let mut apic = vec![0u8];
    apic.extend_from_slice(b"image/jpeg\0");
    apic.push(3);
    apic.extend_from_slice(b"cover\0");
    let mut rng = Rng(7);
    apic.extend((0..picture_bytes).map(|_| (rng.next() >> 56) as u8));
    body.extend(frame("APIC", &apic));
    let mut v = b"ID3".to_vec();
    v.extend_from_slice(&[4, 0, 0]);
    v.extend_from_slice(&synchsafe(body.len()));
    v.extend(body);
    v
}

fn main() {
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    println!("hanacx-rs {} | {} logical CPUs | synthetic input, release build\n", env!("CARGO_PKG_VERSION"), cores);
    println!("| {:<34} | {:<30} | {:>13} | {:>13} |", "operation", "input", "best", "median");
    println!("|{:-<36}|{:-<32}|{:-<15}|{:-<15}|", "", "", "", "");

    // ---- loudness (BS.1770-4 K-weighting, gating, LRA, 4x true peak) ----
    for &(rate, ch, secs) in &[(48_000u32, 2usize, 60.0f64), (44_100, 2, 60.0), (96_000, 2, 60.0)] {
        let pcm = music(rate, ch, secs, 1);
        let (best, med) = time(5, || {
            black_box(loudness::analyze(rate, ch, black_box(&pcm)).unwrap());
        });
        row("loudness::analyze", &format!("{} s stereo {} Hz ({:.0}x RT)", secs, rate, secs / best), best, med);
    }
    {
        let pcm = music(48_000, 6, 60.0, 2);
        let (best, med) = time(5, || {
            black_box(loudness::analyze(48_000, 6, black_box(&pcm)).unwrap());
        });
        row("loudness::analyze", &format!("60 s 5.1 48 kHz ({:.0}x RT)", 60.0 / best), best, med);
    }

    // ---- FFT ----
    for &n in &[1024usize, 4096, 16384] {
        let mut rng = Rng(3);
        let input: Vec<f64> = (0..n).map(|_| rng.unit() as f64).collect();
        let mut plan = fft::RealFft::new(n).unwrap();
        let (mut re, mut im) = (vec![0.0; plan.bins()], vec![0.0; plan.bins()]);
        let reps = 2000;
        let (best, med) = time(7, || {
            for _ in 0..reps {
                plan.forward(black_box(&input), &mut re, &mut im);
            }
            black_box((&re, &im));
        });
        row("fft::RealFft::forward (f64)", &format!("n={} x {}", n, reps), best, med);
    }

    // ---- STFT forward + inverse ----
    {
        let sig = music(44_100, 1, 60.0, 4);
        let mut s = stft::Stft::new(2048, 512).unwrap();
        let (best, med) = time(5, || {
            let spec = s.forward(black_box(&sig));
            black_box(s.inverse(&spec, sig.len()).unwrap());
        });
        row("stft forward+inverse", &format!("60 s mono 44.1 kHz, 2048/512 ({:.0}x RT)", 60.0 / best), best, med);
    }

    // ---- soft-mask separation of a 4-stem estimate ----
    {
        let secs = 10.0;
        let sig = music(44_100, 1, secs, 5);
        let mut s = stft::Stft::new(2048, 512).unwrap();
        let n = s.frames_for(sig.len()) * s.bins();
        let mut rng = Rng(11);
        let est: Vec<f32> = (0..4 * n).map(|_| rng.unit().abs() + 0.01).collect();
        let (best, med) = time(5, || {
            black_box(mask::separate(&mut s, black_box(&sig), &est, 4, 2.0).unwrap());
        });
        row("mask::separate", &format!("{} s mono, 4 stems ({:.0}x RT)", secs, secs / best), best, med);
    }

    // ---- waveform overview ----
    {
        let pcm = music(44_100, 2, 300.0, 6);
        let (best, med) = time(7, || {
            black_box(peaks::waveform_overview(black_box(&pcm), 2, 2000).unwrap());
        });
        row("peaks::waveform_overview", "300 s stereo -> 2000 buckets", best, med);
    }

    // ---- tag parsing ----
    for &pic in &[0usize, 500_000] {
        let data = id3_with_picture(pic);
        let reps = 200;
        let (best, med) = time(7, || {
            for _ in 0..reps {
                black_box(tags::parse(black_box(&data)).unwrap());
            }
        });
        row("tags::parse (ID3v2.4)", &format!("{} KB tag, per parse: {:.1} us", data.len() / 1000, best / reps as f64 * 1e6), best, med);
    }

    // ---- parallel batch: 8 tracks x 30 s ----
    {
        let tracks: Vec<Vec<f32>> = (0..8).map(|i| music(44_100, 2, 30.0, 100 + i)).collect();
        let descs: Vec<batch::Track> = tracks.iter().map(|t| batch::Track { rate: 44_100, channels: 2, samples: t }).collect();
        let (b1, m1) = time(3, || {
            black_box(batch::analyze_tracks(black_box(&descs), 1));
        });
        row("batch::analyze_tracks, 1 thread", "8 tracks x 30 s stereo", b1, m1);
        let (bn, mn) = time(3, || {
            black_box(batch::analyze_tracks(black_box(&descs), 0));
        });
        row("batch::analyze_tracks, all CPUs", &format!("same ({:.2}x speed-up)", b1 / bn), bn, mn);
    }
    println!("\nSynthetic input: use these numbers to compare builds on one machine, not as a prediction for real files or a phone.");
}
