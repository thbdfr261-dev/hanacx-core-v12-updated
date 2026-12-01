//! HANAC-X Rust companion crate.
//!
//! Everything here runs OFF the audio thread: parsing of untrusted file metadata, offline loudness / ReplayGain analysis, FFT / STFT,
//! waveform overviews, stem-mask post-processing and parallel batch work. The real-time DSP stays in the C++ core (see docs/ARCHITECTURE.md).
//!
//! Safety policy: every module is `#![forbid(unsafe_code)]`; the only `unsafe` lives in [`ffi`], which wraps each entry point in
//! `catch_unwind`, validates pointers/lengths and never lets a panic cross the C boundary.
#![deny(missing_docs)]

pub mod batch;
pub mod error;
pub mod ffi;
pub mod fft;
pub mod loudness;
pub mod mask;
pub mod peaks;
pub mod stft;
pub mod tags;

#[cfg(test)]
pub(crate) mod testutil;

/// Version of the C ABI exposed by [`ffi`]. Bumped on any incompatible change; the C++ wrapper refuses to run on a mismatch.
pub const ABI_VERSION: u32 = 1;
