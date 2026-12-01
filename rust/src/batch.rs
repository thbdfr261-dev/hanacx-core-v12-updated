//! Parallel batch helpers (album analysis, bulk tag scanning) on `std::thread::scope`, no dependencies.
//!
//! Results come back in input order and are identical for any thread count (each item is computed independently by one thread).
//! A panic while processing one item is contained: that item yields `None`, the rest finish normally.
#![forbid(unsafe_code)]

use crate::error::{Error, Result};
use crate::loudness::{Loudness, LoudnessResult};
use crate::tags::{self, Tags};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};

/// Upper bound on worker threads.
pub const MAX_THREADS: usize = 64;

/// Number of threads that will really be used for `items` items when `requested` threads are asked for (0 = automatic).
pub fn effective_threads(requested: usize, items: usize) -> usize {
    let t = if requested == 0 { std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) } else { requested };
    t.clamp(1, MAX_THREADS).min(items.max(1))
}

/// Applies `f` to every item on up to `threads` threads (0 = automatic) and returns the results in input order.
/// An item whose closure panicked yields `None`.
pub fn parallel_map<T, R, F>(items: &[T], threads: usize, f: F) -> Vec<Option<R>>
where
    T: Sync,
    R: Send,
    F: Fn(&T) -> R + Sync,
{
    let n = items.len();
    let mut out: Vec<Option<R>> = (0..n).map(|_| None).collect();
    if n == 0 {
        return out;
    }
    let workers = effective_threads(threads, n);
    let next = AtomicUsize::new(0);
    let run = || {
        let mut local: Vec<(usize, Option<R>)> = Vec::new();
        loop {
            let i = next.fetch_add(1, Ordering::Relaxed);
            if i >= n {
                break;
            }
            local.push((i, catch_unwind(AssertUnwindSafe(|| f(&items[i]))).ok()));
        }
        local
    };
    std::thread::scope(|s| {
        // The calling thread works too, so the job completes even if the OS refuses to start more threads.
        let handles: Vec<_> = (1..workers).filter_map(|_| std::thread::Builder::new().spawn_scoped(s, run).ok()).collect();
        for (i, r) in run() {
            out[i] = r;
        }
        for h in handles {
            for (i, r) in h.join().unwrap_or_default() {
                out[i] = r;
            }
        }
    });
    out
}

/// One decoded track: interleaved f32 samples.
#[derive(Clone, Copy, Debug)]
pub struct Track<'a> {
    /// Sample rate in Hz.
    pub rate: u32,
    /// Interleaved channel count (1..=8).
    pub channels: usize,
    /// Interleaved samples.
    pub samples: &'a [f32],
}

/// Loudness of every track, computed in parallel. `None` marks a track whose analysis panicked.
pub fn analyze_tracks(tracks: &[Track], threads: usize) -> Vec<Option<Result<LoudnessResult>>> {
    parallel_map(tracks, threads, |t| crate::loudness::analyze(t.rate, t.channels, t.samples))
}

/// Per-track and album results.
#[derive(Clone, Debug, PartialEq)]
pub struct Album {
    /// Result for each track, in input order.
    pub tracks: Vec<LoudnessResult>,
    /// Programme loudness of the whole album: the gating blocks of all tracks are pooled (not averaged), peaks are the maximum.
    pub album: LoudnessResult,
}

/// Analyses an album: per-track results plus the pooled album result (ReplayGain album gain = -18 - `album.integrated_lufs`).
pub fn analyze_album(tracks: &[Track], threads: usize) -> Result<Album> {
    let first = tracks.first().ok_or(Error::BadArg("album has no tracks"))?;
    let analysers = parallel_map(tracks, threads, |t| -> Result<Loudness> {
        let mut l = Loudness::new(t.rate, t.channels)?;
        l.push(t.samples);
        Ok(l)
    });
    let mut pooled = Loudness::new(first.rate, first.channels)?;
    let mut per_track = Vec::with_capacity(tracks.len());
    for a in analysers {
        let a = a.ok_or(Error::Invalid("analysis of a track failed"))??;
        pooled.merge(&a)?;
        per_track.push(a.result());
    }
    Ok(Album { tracks: per_track, album: pooled.result() })
}

/// Parses the tags of many files in parallel. `None` marks an input whose parser panicked (it should never happen; see the fuzz tests).
pub fn parse_tags_many(inputs: &[&[u8]], threads: usize) -> Vec<Option<Result<Tags>>> {
    parallel_map(inputs, threads, |d| tags::parse(d))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{db, sine_interleaved};

    #[test]
    fn results_keep_input_order_for_any_thread_count() {
        let items: Vec<u64> = (0..1000).collect();
        for threads in [0usize, 1, 2, 3, 8, 200] {
            let out = parallel_map(&items, threads, |&x| x * x + 1);
            assert!(out.iter().enumerate().all(|(i, v)| *v == Some((i as u64) * (i as u64) + 1)), "threads {threads}");
        }
        assert!(parallel_map::<u8, u8, _>(&[], 4, |&x| x).is_empty());
    }

    #[test]
    fn a_panicking_item_is_contained() {
        let items: Vec<u32> = (0..50).collect();
        let out = parallel_map(&items, 4, |&x| {
            if x == 17 {
                panic!("boom (expected by the test)");
            }
            x
        });
        assert_eq!(out[17], None);
        assert_eq!(out.iter().filter(|v| v.is_some()).count(), 49);
        assert_eq!(out[18], Some(18));
    }

    #[test]
    fn thread_count_is_bounded() {
        assert_eq!(effective_threads(1000, 10_000), MAX_THREADS);
        assert_eq!(effective_threads(8, 3), 3);
        assert_eq!(effective_threads(8, 0), 1);
        assert!(effective_threads(0, 100) >= 1);
    }

    #[test]
    fn album_is_pooled_and_deterministic() {
        let t1 = sine_interleaved(997.0, db(-24.0), 48000.0, 12.0, 2);
        let t2 = sine_interleaved(997.0, db(-14.0), 48000.0, 12.0, 2);
        let t3 = sine_interleaved(440.0, db(-20.0), 44100.0, 12.0, 2);
        let tracks = [
            Track { rate: 48000, channels: 2, samples: &t1 },
            Track { rate: 48000, channels: 2, samples: &t2 },
            Track { rate: 44100, channels: 2, samples: &t3 },
        ];
        let base = analyze_album(&tracks, 1).unwrap();
        for threads in [2usize, 3, 8] {
            assert_eq!(analyze_album(&tracks, threads).unwrap(), base, "threads {threads}");
        }
        assert_eq!(base.tracks.len(), 3);
        assert!((base.tracks[0].integrated_lufs + 24.0).abs() < 0.1);
        assert!((base.tracks[1].integrated_lufs + 14.0).abs() < 0.1);
        // pooled loudness lies between the quietest and loudest tracks and is closer to the loud one (energy mean)
        assert!(base.album.integrated_lufs > -20.0 && base.album.integrated_lufs < -14.0, "{}", base.album.integrated_lufs);
        assert!(base.album.true_peak >= base.tracks[1].true_peak);
        assert!(analyze_album(&[], 2).is_err());
        let bad = [Track { rate: 10, channels: 2, samples: &t1 }];
        assert!(analyze_album(&bad, 2).is_err());
    }

    #[test]
    fn bulk_analysis_and_tags() {
        let a = sine_interleaved(997.0, db(-23.0), 48000.0, 6.0, 2);
        let tracks = [Track { rate: 48000, channels: 2, samples: &a }, Track { rate: 7, channels: 2, samples: &a }];
        let r = analyze_tracks(&tracks, 2);
        assert!((r[0].as_ref().unwrap().as_ref().unwrap().integrated_lufs + 23.0).abs() < 0.05);
        assert!(r[1].as_ref().unwrap().is_err());
        let inputs: [&[u8]; 3] = [b"nonsense bytes here", b"fLaC\x80\x00\x00\x00", b"ab"];
        let t = parse_tags_many(&inputs, 3);
        assert!(t[0].as_ref().unwrap().is_err());
        assert!(t[1].as_ref().unwrap().is_ok());
        assert!(t[2].as_ref().unwrap().is_err());
    }
}
