//! C ABI of the HANAC-X Rust crate (header: `include/hanacx/rust/hanacx_rs.h`).
//!
//! Rules every function here follows:
//!
//! * returns an `i32` status (`HXR_OK` = 0) and never unwinds: the whole body runs inside `catch_unwind` (`HXR_ERR_PANIC`);
//! * pointers are checked for NULL (and slices for alignment / size overflow) before use; a NULL pointer with length 0 is an empty slice;
//! * structs start with `struct_size`; single-struct outputs are filled up to `min(caller, library)` bytes so old callers keep working;
//! * handles are opaque, created by `*_new`, released by `*_free` (NULL is accepted); they are not thread-safe, a handle must not be
//!   used from two threads at once, but different handles are independent;
//! * input and output buffers must not overlap.
//!
//! This is the only module of the crate that contains `unsafe` code.
#![allow(unsafe_code)]
#![deny(unsafe_op_in_unsafe_fn)]
#![allow(clippy::missing_safety_doc)]
#![allow(improper_ctypes_definitions)]

use crate::batch::{self, Track};
use crate::error::Error;
use crate::fft::RealFft;
use crate::loudness::{Loudness, LoudnessResult};
use crate::stft::Stft;
use crate::tags::{self, Container, Tags};
use crate::{mask, peaks};
use std::ffi::{c_char, c_double, c_float};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;

/// Success.
pub const HXR_OK: i32 = 0;
/// A required pointer was NULL.
pub const HXR_ERR_NULL: i32 = 1;
/// An argument is out of range or inconsistent.
pub const HXR_ERR_BAD_ARG: i32 = 2;
/// The input ended before a mandatory structure was complete.
pub const HXR_ERR_TRUNCATED: i32 = 3;
/// The input format is not supported.
pub const HXR_ERR_UNSUPPORTED: i32 = 4;
/// The input is structurally invalid.
pub const HXR_ERR_INVALID: i32 = 5;
/// An output buffer is too small (the required size is reported through the size out-parameter).
pub const HXR_ERR_BUFFER_TOO_SMALL: i32 = 6;
/// An internal panic was caught at the boundary (a bug; the handle should be discarded).
pub const HXR_ERR_PANIC: i32 = 7;

/// Largest number of samples / values accepted by one call (keeps allocations bounded).
const MAX_LEN: usize = 1 << 31;

fn code(e: Error) -> i32 {
    match e {
        Error::BadArg(_) => HXR_ERR_BAD_ARG,
        Error::Truncated => HXR_ERR_TRUNCATED,
        Error::Unsupported => HXR_ERR_UNSUPPORTED,
        Error::Invalid(_) => HXR_ERR_INVALID,
        Error::BufferTooSmall => HXR_ERR_BUFFER_TOO_SMALL,
    }
}

type Res<T> = std::result::Result<T, i32>;

/// Runs `f`, converting its result and any panic into a status code.
fn guard<F: FnOnce() -> Res<()>>(f: F) -> i32 {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(())) => HXR_OK,
        Ok(Err(c)) => c,
        Err(_) => HXR_ERR_PANIC,
    }
}

/// Validates `(p, n)` as a readable slice.
unsafe fn slice_in<'a, T>(p: *const T, n: usize) -> Res<&'a [T]> {
    if n == 0 {
        return Ok(&[]);
    }
    if p.is_null() {
        return Err(HXR_ERR_NULL);
    }
    if (p as usize) % std::mem::align_of::<T>() != 0
        || n > MAX_LEN
        || n.checked_mul(std::mem::size_of::<T>()).map_or(true, |b| b > isize::MAX as usize)
    {
        return Err(HXR_ERR_BAD_ARG);
    }
    Ok(unsafe { std::slice::from_raw_parts(p, n) })
}

/// Validates `(p, n)` as a writable slice.
unsafe fn slice_out<'a, T>(p: *mut T, n: usize) -> Res<&'a mut [T]> {
    if n == 0 {
        return Ok(&mut []);
    }
    if p.is_null() {
        return Err(HXR_ERR_NULL);
    }
    if (p as usize) % std::mem::align_of::<T>() != 0
        || n > MAX_LEN
        || n.checked_mul(std::mem::size_of::<T>()).map_or(true, |b| b > isize::MAX as usize)
    {
        return Err(HXR_ERR_BAD_ARG);
    }
    Ok(unsafe { std::slice::from_raw_parts_mut(p, n) })
}

/// Writes through an out-parameter without assuming alignment (the caller already checked for NULL).
unsafe fn put<T>(p: *mut T, v: T) {
    unsafe { ptr::write_unaligned(p, v) }
}

fn mul(a: usize, b: usize) -> Res<usize> {
    a.checked_mul(b).filter(|&v| v <= MAX_LEN).ok_or(HXR_ERR_BAD_ARG)
}

/// Copies `local` into the caller's struct honouring its `struct_size` (first `u32`); patches `struct_size` to the bytes written.
unsafe fn copy_out<T>(out: *mut T, local: &T) -> Res<()> {
    if out.is_null() {
        return Err(HXR_ERR_NULL);
    }
    let caller = unsafe { ptr::read_unaligned(out as *const u32) } as usize;
    let n = caller.min(std::mem::size_of::<T>());
    if n < 8 {
        return Err(HXR_ERR_BAD_ARG);
    }
    unsafe {
        ptr::copy_nonoverlapping(local as *const T as *const u8, out as *mut u8, n);
        ptr::write_unaligned(out as *mut u32, n as u32);
    }
    Ok(())
}

unsafe fn handle_mut<'a, T>(p: *mut T) -> Res<&'a mut T> {
    unsafe { p.as_mut() }.ok_or(HXR_ERR_NULL)
}
unsafe fn handle_ref<'a, T>(p: *const T) -> Res<&'a T> {
    unsafe { p.as_ref() }.ok_or(HXR_ERR_NULL)
}

fn free_handle<T>(p: *mut T) {
    if !p.is_null() {
        let _ = catch_unwind(AssertUnwindSafe(|| drop(unsafe { Box::from_raw(p) })));
    }
}

// ------------------------------------------------------------------ version

/// ABI version of this library; the C++ wrapper refuses to run when it differs from the header it was compiled against.
#[no_mangle]
pub extern "C" fn hxr_abi_version() -> u32 {
    crate::ABI_VERSION
}

/// Library version, NUL-terminated static string (`"0.1.0"`).
#[no_mangle]
pub extern "C" fn hxr_version_string() -> *const c_char {
    concat!(env!("CARGO_PKG_VERSION"), "\0").as_ptr() as *const c_char
}

/// Static NUL-terminated description of a status code.
#[no_mangle]
pub extern "C" fn hxr_status_string(status: i32) -> *const c_char {
    let s: &'static str = match status {
        HXR_OK => "ok\0",
        HXR_ERR_NULL => "null pointer\0",
        HXR_ERR_BAD_ARG => "bad argument\0",
        HXR_ERR_TRUNCATED => "input truncated\0",
        HXR_ERR_UNSUPPORTED => "unsupported format\0",
        HXR_ERR_INVALID => "invalid data\0",
        HXR_ERR_BUFFER_TOO_SMALL => "buffer too small\0",
        HXR_ERR_PANIC => "internal error\0",
        _ => "unknown status\0",
    };
    s.as_ptr() as *const c_char
}

// ------------------------------------------------------------------ loudness

/// Opaque loudness analyser.
pub struct HxrLoudness {
    inner: Loudness,
}

/// Loudness results (see `LoudnessResult`). Silence / "not enough programme" is `-inf`.
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct HxrLoudnessResult {
    /// Size of this struct in bytes, set by the caller before the call.
    pub struct_size: u32,
    /// Reserved, zero.
    pub reserved: u32,
    /// Gated programme loudness (LUFS).
    pub integrated_lufs: c_double,
    /// Loudness range (LU).
    pub loudness_range_lu: c_double,
    /// Highest momentary loudness (LUFS).
    pub momentary_max_lufs: c_double,
    /// Highest short-term loudness (LUFS).
    pub short_term_max_lufs: c_double,
    /// Sample peak (linear).
    pub sample_peak: c_double,
    /// True peak (linear).
    pub true_peak: c_double,
    /// Gating blocks measured.
    pub blocks: u64,
}

fn result_to_c(r: &LoudnessResult) -> HxrLoudnessResult {
    HxrLoudnessResult {
        struct_size: std::mem::size_of::<HxrLoudnessResult>() as u32,
        reserved: 0,
        integrated_lufs: r.integrated_lufs,
        loudness_range_lu: r.loudness_range_lu,
        momentary_max_lufs: r.momentary_max_lufs,
        short_term_max_lufs: r.short_term_max_lufs,
        sample_peak: r.sample_peak,
        true_peak: r.true_peak,
        blocks: r.blocks,
    }
}

/// Creates an analyser for `channels` (1..=8) interleaved channels at `rate` Hz (8000..=768000). `*out` is set to NULL on failure.
///
/// # Safety
/// `out` must be valid for one pointer write.
#[no_mangle]
pub unsafe extern "C" fn hxr_loudness_new(rate: u32, channels: u32, out: *mut *mut HxrLoudness) -> i32 {
    guard(|| {
        if out.is_null() {
            return Err(HXR_ERR_NULL);
        }
        unsafe { put(out, ptr::null_mut()) };
        let inner = Loudness::new(rate, channels as usize).map_err(code)?;
        unsafe { put(out, Box::into_raw(Box::new(HxrLoudness { inner }))) };
        Ok(())
    })
}

/// Feeds `frames` interleaved frames (`frames * channels` floats).
///
/// # Safety
/// `h` must come from `hxr_loudness_new`; `samples` must be readable for `frames * channels` floats.
#[no_mangle]
pub unsafe extern "C" fn hxr_loudness_push(h: *mut HxrLoudness, samples: *const c_float, frames: usize) -> i32 {
    guard(|| {
        let h = unsafe { handle_mut(h) }?;
        let n = mul(frames, h.inner.channels())?;
        let s = unsafe { slice_in(samples, n) }?;
        h.inner.push(s);
        Ok(())
    })
}

/// Reads the current results; `out->struct_size` must be set by the caller.
///
/// # Safety
/// `h` must be a valid handle and `out` valid for `out->struct_size` bytes.
#[no_mangle]
pub unsafe extern "C" fn hxr_loudness_result(h: *const HxrLoudness, out: *mut HxrLoudnessResult) -> i32 {
    guard(|| {
        let h = unsafe { handle_ref(h) }?;
        let local = result_to_c(&h.inner.result());
        unsafe { copy_out(out, &local) }
    })
}

/// Pools the gating blocks and peaks of `src` into `dst` (album analysis). `dst` and `src` must be different handles.
///
/// # Safety
/// Both must be valid handles.
#[no_mangle]
pub unsafe extern "C" fn hxr_loudness_merge(dst: *mut HxrLoudness, src: *const HxrLoudness) -> i32 {
    guard(|| {
        if ptr::eq(dst as *const HxrLoudness, src) {
            return Err(HXR_ERR_BAD_ARG);
        }
        let d = unsafe { handle_mut(dst) }?;
        let s = unsafe { handle_ref(src) }?;
        d.inner.merge(&s.inner).map_err(code)
    })
}

/// Releases an analyser (NULL is accepted).
///
/// # Safety
/// `h` must be NULL or a handle not yet freed.
#[no_mangle]
pub unsafe extern "C" fn hxr_loudness_free(h: *mut HxrLoudness) {
    free_handle(h);
}

/// One track of an album batch.
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct HxrTrackDesc {
    /// Sample rate in Hz.
    pub rate: u32,
    /// Interleaved channels (1..=8).
    pub channels: u32,
    /// Frames available at `samples`.
    pub frames: usize,
    /// Interleaved float samples.
    pub samples: *const c_float,
}

/// Analyses `n` tracks on up to `threads` threads (0 = automatic). Writes `n` entries to `per_track` and the pooled album result to
/// `album`; these arrays/structs are always written with the full layout of this ABI version (`struct_size` set by the library).
///
/// # Safety
/// `tracks` readable for `n` descriptors, each pointing at `frames * channels` floats; `per_track` writable for `n` results; `album`
/// writable for one result.
#[no_mangle]
pub unsafe extern "C" fn hxr_album_loudness(
    tracks: *const HxrTrackDesc,
    n: usize,
    threads: u32,
    per_track: *mut HxrLoudnessResult,
    album: *mut HxrLoudnessResult,
) -> i32 {
    guard(|| {
        if n == 0 {
            return Err(HXR_ERR_BAD_ARG);
        }
        let descs = unsafe { slice_in(tracks, n) }?;
        let out_tracks = unsafe { slice_out(per_track, n) }?;
        if album.is_null() {
            return Err(HXR_ERR_NULL);
        }
        let mut list = Vec::with_capacity(n);
        for d in descs {
            let len = mul(d.frames, d.channels as usize)?;
            let samples = unsafe { slice_in(d.samples, len) }?;
            list.push(Track { rate: d.rate, channels: d.channels as usize, samples });
        }
        let r = batch::analyze_album(&list, threads as usize).map_err(code)?;
        for (o, t) in out_tracks.iter_mut().zip(&r.tracks) {
            *o = result_to_c(t);
        }
        unsafe { put(album, result_to_c(&r.album)) };
        Ok(())
    })
}

// ------------------------------------------------------------------ tags

/// Opaque parsed metadata.
pub struct HxrTags {
    tags: Tags,
}

/// Tag string fields for [`hxr_tags_string`].
pub const HXR_TAG_TITLE: u32 = 0;
/// Artist.
pub const HXR_TAG_ARTIST: u32 = 1;
/// Album.
pub const HXR_TAG_ALBUM: u32 = 2;
/// Album artist.
pub const HXR_TAG_ALBUM_ARTIST: u32 = 3;
/// Composer.
pub const HXR_TAG_COMPOSER: u32 = 4;
/// Genre.
pub const HXR_TAG_GENRE: u32 = 5;
/// Date as written.
pub const HXR_TAG_DATE: u32 = 6;
/// Lyrics.
pub const HXR_TAG_LYRICS: u32 = 7;

/// Bits of `HxrTagsInfo::present`.
pub mod present {
    /// `year` is valid.
    pub const YEAR: u32 = 1 << 0;
    /// `track` is valid.
    pub const TRACK: u32 = 1 << 1;
    /// `track_total` is valid.
    pub const TRACK_TOTAL: u32 = 1 << 2;
    /// `disc` is valid.
    pub const DISC: u32 = 1 << 3;
    /// `disc_total` is valid.
    pub const DISC_TOTAL: u32 = 1 << 4;
    /// `sample_rate` is valid.
    pub const SAMPLE_RATE: u32 = 1 << 5;
    /// `channels` is valid.
    pub const CHANNELS: u32 = 1 << 6;
    /// `bits_per_sample` is valid.
    pub const BITS: u32 = 1 << 7;
    /// `duration_ms` is valid.
    pub const DURATION: u32 = 1 << 8;
    /// `rg_track_gain_db` is valid.
    pub const RG_TRACK_GAIN: u32 = 1 << 9;
    /// `rg_track_peak` is valid.
    pub const RG_TRACK_PEAK: u32 = 1 << 10;
    /// `rg_album_gain_db` is valid.
    pub const RG_ALBUM_GAIN: u32 = 1 << 11;
    /// `rg_album_peak` is valid.
    pub const RG_ALBUM_PEAK: u32 = 1 << 12;
    /// A picture is present.
    pub const PICTURE: u32 = 1 << 13;
}

/// Numeric tag data.
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct HxrTagsInfo {
    /// Size of this struct in bytes, set by the caller.
    pub struct_size: u32,
    /// 0 unknown, 1 ID3v1, 2 ID3v2, 3 FLAC, 4 Ogg Vorbis, 5 Ogg Opus, 6 MP4.
    pub container: u32,
    /// Bitmask of `present::*`.
    pub present: u32,
    /// Non-zero when the data was damaged / cut short.
    pub truncated: u32,
    /// Year.
    pub year: u32,
    /// Track number.
    pub track: u32,
    /// Track total.
    pub track_total: u32,
    /// Disc number.
    pub disc: u32,
    /// Disc total.
    pub disc_total: u32,
    /// Sample rate.
    pub sample_rate: u32,
    /// Channels.
    pub channels: u32,
    /// Bits per sample.
    pub bits_per_sample: u32,
    /// Duration in ms.
    pub duration_ms: u64,
    /// ReplayGain track gain (dB).
    pub rg_track_gain_db: c_double,
    /// ReplayGain track peak (linear).
    pub rg_track_peak: c_double,
    /// ReplayGain album gain (dB).
    pub rg_album_gain_db: c_double,
    /// ReplayGain album peak (linear).
    pub rg_album_peak: c_double,
    /// Picture size in bytes (0 when none).
    pub picture_len: u32,
    /// Picture type (3 = front cover).
    pub picture_kind: u32,
}

/// Parses metadata from a file image (whole file, or its first part plus the last 128 bytes). `*out` is NULL on failure.
///
/// # Safety
/// `data` readable for `len` bytes; `out` valid for one pointer write.
#[no_mangle]
pub unsafe extern "C" fn hxr_tags_parse(data: *const u8, len: usize, out: *mut *mut HxrTags) -> i32 {
    guard(|| {
        if out.is_null() {
            return Err(HXR_ERR_NULL);
        }
        unsafe { put(out, ptr::null_mut()) };
        let d = unsafe { slice_in(data, len) }?;
        let t = tags::parse(d).map_err(code)?;
        unsafe { put(out, Box::into_raw(Box::new(HxrTags { tags: t }))) };
        Ok(())
    })
}

/// Fills the numeric fields; `out->struct_size` must be set by the caller.
///
/// # Safety
/// `h` valid handle; `out` valid for `out->struct_size` bytes.
#[no_mangle]
pub unsafe extern "C" fn hxr_tags_info(h: *const HxrTags, out: *mut HxrTagsInfo) -> i32 {
    guard(|| {
        let t = &unsafe { handle_ref(h) }?.tags;
        let mut present = 0u32;
        let mut bit = |cond: bool, b: u32| {
            if cond {
                present |= b;
            }
        };
        bit(t.year.is_some(), present::YEAR);
        bit(t.track.is_some(), present::TRACK);
        bit(t.track_total.is_some(), present::TRACK_TOTAL);
        bit(t.disc.is_some(), present::DISC);
        bit(t.disc_total.is_some(), present::DISC_TOTAL);
        bit(t.sample_rate.is_some(), present::SAMPLE_RATE);
        bit(t.channels.is_some(), present::CHANNELS);
        bit(t.bits_per_sample.is_some(), present::BITS);
        bit(t.duration_ms.is_some(), present::DURATION);
        bit(t.replaygain_track_gain_db.is_some(), present::RG_TRACK_GAIN);
        bit(t.replaygain_track_peak.is_some(), present::RG_TRACK_PEAK);
        bit(t.replaygain_album_gain_db.is_some(), present::RG_ALBUM_GAIN);
        bit(t.replaygain_album_peak.is_some(), present::RG_ALBUM_PEAK);
        bit(t.picture.is_some(), present::PICTURE);
        let local = HxrTagsInfo {
            struct_size: std::mem::size_of::<HxrTagsInfo>() as u32,
            container: match t.container {
                Container::Unknown => 0,
                Container::Id3v1 => 1,
                Container::Id3v2 => 2,
                Container::Flac => 3,
                Container::OggVorbis => 4,
                Container::OggOpus => 5,
                Container::Mp4 => 6,
            },
            present,
            truncated: t.truncated as u32,
            year: t.year.unwrap_or(0),
            track: t.track.unwrap_or(0),
            track_total: t.track_total.unwrap_or(0),
            disc: t.disc.unwrap_or(0),
            disc_total: t.disc_total.unwrap_or(0),
            sample_rate: t.sample_rate.unwrap_or(0),
            channels: t.channels.unwrap_or(0) as u32,
            bits_per_sample: t.bits_per_sample.unwrap_or(0) as u32,
            duration_ms: t.duration_ms.unwrap_or(0),
            rg_track_gain_db: t.replaygain_track_gain_db.unwrap_or(0.0),
            rg_track_peak: t.replaygain_track_peak.unwrap_or(0.0),
            rg_album_gain_db: t.replaygain_album_gain_db.unwrap_or(0.0),
            rg_album_peak: t.replaygain_album_peak.unwrap_or(0.0),
            picture_len: t.picture.as_ref().map_or(0, |p| p.data.len().min(u32::MAX as usize) as u32),
            picture_kind: t.picture.as_ref().map_or(0, |p| p.kind as u32),
        };
        unsafe { copy_out(out, &local) }
    })
}

/// Copies a tag string (`HXR_TAG_*`) as NUL-terminated UTF-8 into `buf`. `*needed` receives the size including the NUL (0 when the
/// field is absent, in which case `buf[0]` is set to 0 when `cap > 0`). Returns `HXR_ERR_BUFFER_TOO_SMALL` when `cap < *needed`;
/// call again with a bigger buffer. `buf` may be NULL with `cap == 0` to query the size. Interior NULs are replaced by spaces.
///
/// # Safety
/// `h` valid; `buf` writable for `cap` bytes; `needed` valid for one write.
#[no_mangle]
pub unsafe extern "C" fn hxr_tags_string(h: *const HxrTags, field: u32, buf: *mut c_char, cap: usize, needed: *mut usize) -> i32 {
    guard(|| {
        let t = &unsafe { handle_ref(h) }?.tags;
        if needed.is_null() {
            return Err(HXR_ERR_NULL);
        }
        let s = match field {
            HXR_TAG_TITLE => &t.title,
            HXR_TAG_ARTIST => &t.artist,
            HXR_TAG_ALBUM => &t.album,
            HXR_TAG_ALBUM_ARTIST => &t.album_artist,
            HXR_TAG_COMPOSER => &t.composer,
            HXR_TAG_GENRE => &t.genre,
            HXR_TAG_DATE => &t.date,
            HXR_TAG_LYRICS => &t.lyrics,
            _ => return Err(HXR_ERR_BAD_ARG),
        };
        let out = unsafe { slice_out(buf as *mut u8, cap) }?;
        let Some(s) = s else {
            unsafe { put(needed, 0) };
            if let Some(b) = out.first_mut() {
                *b = 0;
            }
            return Ok(());
        };
        let bytes = s.as_bytes();
        unsafe { put(needed, bytes.len() + 1) };
        if cap < bytes.len() + 1 {
            return Err(HXR_ERR_BUFFER_TOO_SMALL);
        }
        for (o, &b) in out.iter_mut().zip(bytes) {
            *o = if b == 0 { b' ' } else { b };
        }
        out[bytes.len()] = 0;
        Ok(())
    })
}

/// Copies the embedded picture. `*len` always receives the picture size (0 = none); returns `HXR_ERR_BUFFER_TOO_SMALL` when `cap` is
/// smaller (query with `buf == NULL, cap == 0`). `mime` (optional, NUL-terminated) and `kind` (optional) are filled when given.
///
/// # Safety
/// `h` valid; `buf` writable for `cap` bytes; `mime` writable for `mime_cap` bytes; `len` valid for one write; `kind` NULL or valid.
#[no_mangle]
pub unsafe extern "C" fn hxr_tags_picture(
    h: *const HxrTags,
    buf: *mut u8,
    cap: usize,
    len: *mut usize,
    mime: *mut c_char,
    mime_cap: usize,
    kind: *mut u32,
) -> i32 {
    guard(|| {
        let t = &unsafe { handle_ref(h) }?.tags;
        if len.is_null() {
            return Err(HXR_ERR_NULL);
        }
        let Some(p) = &t.picture else {
            unsafe { put(len, 0) };
            return Ok(());
        };
        unsafe { put(len, p.data.len()) };
        let mime_out = unsafe { slice_out(mime as *mut u8, mime_cap) }?;
        let out = unsafe { slice_out(buf, cap) }?;
        if !kind.is_null() {
            unsafe { put(kind, p.kind as u32) };
        }
        if !mime_out.is_empty() {
            if mime_out.len() < p.mime.len() + 1 {
                return Err(HXR_ERR_BUFFER_TOO_SMALL);
            }
            mime_out[..p.mime.len()].copy_from_slice(p.mime.as_bytes());
            mime_out[p.mime.len()] = 0;
        }
        if cap < p.data.len() {
            return Err(HXR_ERR_BUFFER_TOO_SMALL);
        }
        out[..p.data.len()].copy_from_slice(&p.data);
        Ok(())
    })
}

/// Releases parsed metadata (NULL accepted).
///
/// # Safety
/// `h` must be NULL or a handle not yet freed.
#[no_mangle]
pub unsafe extern "C" fn hxr_tags_free(h: *mut HxrTags) {
    free_handle(h);
}

// ------------------------------------------------------------------ display helpers

/// Waveform overview: `buckets` min and max values (see `peaks::waveform_overview`).
///
/// # Safety
/// `samples` readable for `frames * channels` floats; `out_min` / `out_max` writable for `buckets` floats each.
#[no_mangle]
pub unsafe extern "C" fn hxr_waveform_overview(
    samples: *const c_float,
    frames: usize,
    channels: u32,
    buckets: u32,
    out_min: *mut c_float,
    out_max: *mut c_float,
) -> i32 {
    guard(|| {
        let n = mul(frames, channels as usize)?;
        let s = unsafe { slice_in(samples, n) }?;
        let mn = unsafe { slice_out(out_min, buckets as usize) }?;
        let mx = unsafe { slice_out(out_max, buckets as usize) }?;
        let o = peaks::waveform_overview(s, channels as usize, buckets as usize).map_err(code)?;
        mn.copy_from_slice(&o.min);
        mx.copy_from_slice(&o.max);
        Ok(())
    })
}

/// Folds `n_mags` linear FFT magnitudes into `out_bins` log-spaced bands between `f_lo` and `f_hi` (see `peaks::spectrum_log_bins`).
///
/// # Safety
/// `mags` readable for `n_mags` floats; `out` writable for `out_bins` floats.
#[no_mangle]
pub unsafe extern "C" fn hxr_spectrum_log_bins(
    mags: *const c_float,
    n_mags: usize,
    rate: u32,
    f_lo: c_double,
    f_hi: c_double,
    out: *mut c_float,
    out_bins: usize,
) -> i32 {
    guard(|| {
        let m = unsafe { slice_in(mags, n_mags) }?;
        let o = unsafe { slice_out(out, out_bins) }?;
        peaks::spectrum_log_bins(m, rate, f_lo, f_hi, o).map_err(code)
    })
}

// ------------------------------------------------------------------ FFT / STFT

/// Opaque real FFT plan (single precision interface, double precision inside).
pub struct HxrRealFft {
    fft: RealFft,
    n: usize,
    inp: Vec<f64>,
    re: Vec<f64>,
    im: Vec<f64>,
}

/// Creates a real FFT of size `n` (power of two, 2..=2^20). `*out` is NULL on failure.
///
/// # Safety
/// `out` valid for one pointer write.
#[no_mangle]
pub unsafe extern "C" fn hxr_rfft_new(n: u32, out: *mut *mut HxrRealFft) -> i32 {
    guard(|| {
        if out.is_null() {
            return Err(HXR_ERR_NULL);
        }
        unsafe { put(out, ptr::null_mut()) };
        let n = n as usize;
        if n > (1 << 20) {
            return Err(HXR_ERR_BAD_ARG);
        }
        let fft = RealFft::new(n).map_err(code)?;
        let bins = n / 2 + 1;
        unsafe { put(out, Box::into_raw(Box::new(HxrRealFft { fft, n, inp: vec![0.0; n], re: vec![0.0; bins], im: vec![0.0; bins] }))) };
        Ok(())
    })
}

/// Forward transform of `n` samples into `n/2 + 1` bins (unnormalised).
///
/// # Safety
/// `input` readable for `n` floats; `re` / `im` writable for `n/2 + 1` floats each.
#[no_mangle]
pub unsafe extern "C" fn hxr_rfft_forward(h: *mut HxrRealFft, input: *const c_float, re: *mut c_float, im: *mut c_float) -> i32 {
    guard(|| {
        let h = unsafe { handle_mut(h) }?;
        let bins = h.n / 2 + 1;
        let i = unsafe { slice_in(input, h.n) }?;
        let r = unsafe { slice_out(re, bins) }?;
        let m = unsafe { slice_out(im, bins) }?;
        for (d, &s) in h.inp.iter_mut().zip(i) {
            *d = if s.is_finite() { s as f64 } else { 0.0 };
        }
        h.fft.forward(&h.inp, &mut h.re, &mut h.im);
        for k in 0..bins {
            r[k] = h.re[k] as f32;
            m[k] = h.im[k] as f32;
        }
        Ok(())
    })
}

/// Inverse transform; `inverse(forward(x)) == x`.
///
/// # Safety
/// `re` / `im` readable for `n/2 + 1` floats each; `out` writable for `n` floats.
#[no_mangle]
pub unsafe extern "C" fn hxr_rfft_inverse(h: *mut HxrRealFft, re: *const c_float, im: *const c_float, out: *mut c_float) -> i32 {
    guard(|| {
        let h = unsafe { handle_mut(h) }?;
        let bins = h.n / 2 + 1;
        let r = unsafe { slice_in(re, bins) }?;
        let m = unsafe { slice_in(im, bins) }?;
        let o = unsafe { slice_out(out, h.n) }?;
        for k in 0..bins {
            h.re[k] = if r[k].is_finite() { r[k] as f64 } else { 0.0 };
            h.im[k] = if m[k].is_finite() { m[k] as f64 } else { 0.0 };
        }
        h.fft.inverse(&h.re, &h.im, &mut h.inp);
        for (d, &s) in o.iter_mut().zip(&h.inp) {
            *d = s as f32;
        }
        Ok(())
    })
}

/// Releases an FFT plan (NULL accepted).
///
/// # Safety
/// `h` must be NULL or a handle not yet freed.
#[no_mangle]
pub unsafe extern "C" fn hxr_rfft_free(h: *mut HxrRealFft) {
    free_handle(h);
}

/// Opaque STFT plan.
pub struct HxrStft {
    stft: Stft,
}

/// Creates an STFT plan (`n_fft` power of two 8..=65536, `hop` 1..=n_fft/2). `*out` is NULL on failure.
///
/// # Safety
/// `out` valid for one pointer write.
#[no_mangle]
pub unsafe extern "C" fn hxr_stft_new(n_fft: u32, hop: u32, out: *mut *mut HxrStft) -> i32 {
    guard(|| {
        if out.is_null() {
            return Err(HXR_ERR_NULL);
        }
        unsafe { put(out, ptr::null_mut()) };
        let stft = Stft::new(n_fft as usize, hop as usize).map_err(code)?;
        unsafe { put(out, Box::into_raw(Box::new(HxrStft { stft }))) };
        Ok(())
    })
}

/// Reports the frame count for `samples` input samples and the bins per frame (`n_fft / 2 + 1`).
///
/// # Safety
/// `h` valid; `frames` and `bins` valid for one write each.
#[no_mangle]
pub unsafe extern "C" fn hxr_stft_shape(h: *const HxrStft, samples: usize, frames: *mut usize, bins: *mut usize) -> i32 {
    guard(|| {
        let h = unsafe { handle_ref(h) }?;
        if frames.is_null() || bins.is_null() {
            return Err(HXR_ERR_NULL);
        }
        unsafe {
            put(frames, h.stft.frames_for(samples));
            put(bins, h.stft.bins());
        }
        Ok(())
    })
}

/// Forward STFT of a mono signal into frame-major `re` / `im` arrays of `cap` floats each (`HXR_ERR_BUFFER_TOO_SMALL` when
/// `cap < frames * bins`; use `hxr_stft_shape`).
///
/// # Safety
/// `signal` readable for `samples` floats; `re` / `im` writable for `cap` floats each.
#[no_mangle]
pub unsafe extern "C" fn hxr_stft_forward(
    h: *mut HxrStft,
    signal: *const c_float,
    samples: usize,
    re: *mut c_float,
    im: *mut c_float,
    cap: usize,
) -> i32 {
    guard(|| {
        let h = unsafe { handle_mut(h) }?;
        let s = unsafe { slice_in(signal, samples) }?;
        let r = unsafe { slice_out(re, cap) }?;
        let m = unsafe { slice_out(im, cap) }?;
        h.stft.forward_into(s, r, m).map(|_| ()).map_err(code)
    })
}

/// Inverse STFT of `frames` frames into `out` (`samples` floats).
///
/// # Safety
/// `re` / `im` readable for `frames * bins` floats; `out` writable for `samples` floats.
#[no_mangle]
pub unsafe extern "C" fn hxr_stft_inverse(
    h: *mut HxrStft,
    re: *const c_float,
    im: *const c_float,
    frames: usize,
    out: *mut c_float,
    samples: usize,
) -> i32 {
    guard(|| {
        let h = unsafe { handle_mut(h) }?;
        let n = mul(frames, h.stft.bins())?;
        let r = unsafe { slice_in(re, n) }?;
        let m = unsafe { slice_in(im, n) }?;
        let o = unsafe { slice_out(out, samples) }?;
        h.stft.inverse_into(r, m, frames, o).map_err(code)
    })
}

/// Releases an STFT plan (NULL accepted).
///
/// # Safety
/// `h` must be NULL or a handle not yet freed.
#[no_mangle]
pub unsafe extern "C" fn hxr_stft_free(h: *mut HxrStft) {
    free_handle(h);
}

// ------------------------------------------------------------------ stem masks

/// Soft ratio masks from `n_total = stems * n` magnitude estimates (stem-major); `out` has the same size. Masks sum to 1 per bin.
///
/// # Safety
/// `estimates` readable and `out` writable for `n_total` floats.
#[no_mangle]
pub unsafe extern "C" fn hxr_soft_masks(estimates: *const c_float, n_total: usize, stems: u32, power: c_float, out: *mut c_float) -> i32 {
    guard(|| {
        let e = unsafe { slice_in(estimates, n_total) }?;
        let o = unsafe { slice_out(out, n_total) }?;
        mask::ratio_masks(e, stems as usize, power, o).map_err(code)
    })
}

/// Separates a mono mixture into `stems` signals using magnitude estimates shaped `stems * frames * bins` (`n_estimates` values).
/// `out` receives the stems back to back (`stems * samples` floats). They always sum back to the mixture.
///
/// # Safety
/// `mixture` readable for `samples` floats; `estimates` readable for `n_estimates` floats; `out` writable for `stems * samples` floats.
#[no_mangle]
pub unsafe extern "C" fn hxr_separate(
    h: *mut HxrStft,
    mixture: *const c_float,
    samples: usize,
    estimates: *const c_float,
    n_estimates: usize,
    stems: u32,
    power: c_float,
    out: *mut c_float,
) -> i32 {
    guard(|| {
        let h = unsafe { handle_mut(h) }?;
        let mix = unsafe { slice_in(mixture, samples) }?;
        let est = unsafe { slice_in(estimates, n_estimates) }?;
        let total = mul(samples, stems as usize)?;
        let o = unsafe { slice_out(out, total) }?;
        let parts = mask::separate(&mut h.stft, mix, est, stems as usize, power).map_err(code)?;
        for (s, p) in parts.iter().enumerate() {
            o[s * samples..(s + 1) * samples].copy_from_slice(p);
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{db, sine_interleaved};

    #[test]
    fn guard_contains_panics_and_maps_errors() {
        assert_eq!(guard(|| panic!("expected by the test")), HXR_ERR_PANIC);
        assert_eq!(guard(|| Err(HXR_ERR_NULL)), HXR_ERR_NULL);
        assert_eq!(guard(|| Ok(())), HXR_OK);
    }

    #[test]
    fn abi_and_strings() {
        assert_eq!(hxr_abi_version(), crate::ABI_VERSION);
        let v = unsafe { std::ffi::CStr::from_ptr(hxr_version_string()) };
        assert_eq!(v.to_str().unwrap(), env!("CARGO_PKG_VERSION"));
        for c in [
            HXR_OK,
            HXR_ERR_NULL,
            HXR_ERR_BAD_ARG,
            HXR_ERR_TRUNCATED,
            HXR_ERR_UNSUPPORTED,
            HXR_ERR_INVALID,
            HXR_ERR_BUFFER_TOO_SMALL,
            HXR_ERR_PANIC,
            99,
        ] {
            let s = unsafe { std::ffi::CStr::from_ptr(hxr_status_string(c)) };
            assert!(!s.to_bytes().is_empty());
        }
    }

    #[test]
    fn loudness_through_the_c_abi_matches_the_safe_api() {
        let x = sine_interleaved(997.0, db(-23.0), 48000.0, 8.0, 2);
        let direct = crate::loudness::analyze(48000, 2, &x).unwrap();
        unsafe {
            let mut h = ptr::null_mut();
            assert_eq!(hxr_loudness_new(48000, 2, &mut h), HXR_OK);
            // feed in odd-sized chunks
            let frames = x.len() / 2;
            let mut done = 0;
            while done < frames {
                let n = (frames - done).min(1234);
                assert_eq!(hxr_loudness_push(h, x[done * 2..].as_ptr(), n), HXR_OK);
                done += n;
            }
            let mut r: HxrLoudnessResult = std::mem::zeroed();
            r.struct_size = std::mem::size_of::<HxrLoudnessResult>() as u32;
            assert_eq!(hxr_loudness_result(h, &mut r), HXR_OK);
            assert_eq!(r.integrated_lufs, direct.integrated_lufs);
            assert_eq!(r.true_peak, direct.true_peak);
            assert_eq!(r.blocks, direct.blocks);
            // an old caller with a smaller struct only gets the leading fields and nothing is written past its size
            let mut buf = [0xAAu8; 80];
            buf[..4].copy_from_slice(&24u32.to_ne_bytes());
            assert_eq!(hxr_loudness_result(h, buf.as_mut_ptr() as *mut HxrLoudnessResult), HXR_OK);
            assert_eq!(f64::from_ne_bytes(buf[8..16].try_into().unwrap()), direct.integrated_lufs);
            assert_eq!(u32::from_ne_bytes(buf[..4].try_into().unwrap()), 24, "struct_size reports the bytes written");
            assert!(buf[24..].iter().all(|&b| b == 0xAA), "nothing written past the caller's struct");
            // too-small struct_size is rejected
            let mut tiny = [0u8; 16];
            tiny[..4].copy_from_slice(&4u32.to_ne_bytes());
            assert_eq!(hxr_loudness_result(h, tiny.as_mut_ptr() as *mut HxrLoudnessResult), HXR_ERR_BAD_ARG);
            // merge with itself is refused, with another handle works
            assert_eq!(hxr_loudness_merge(h, h), HXR_ERR_BAD_ARG);
            let mut h2 = ptr::null_mut();
            assert_eq!(hxr_loudness_new(48000, 2, &mut h2), HXR_OK);
            assert_eq!(hxr_loudness_push(h2, x.as_ptr(), frames), HXR_OK);
            assert_eq!(hxr_loudness_merge(h, h2), HXR_OK);
            hxr_loudness_free(h2);
            hxr_loudness_free(h);
            hxr_loudness_free(ptr::null_mut());
        }
    }

    #[test]
    fn null_and_bad_arguments_never_crash() {
        unsafe {
            let mut h = ptr::null_mut::<HxrLoudness>();
            assert_eq!(hxr_loudness_new(48000, 2, ptr::null_mut()), HXR_ERR_NULL);
            assert_eq!(hxr_loudness_new(1, 2, &mut h), HXR_ERR_BAD_ARG);
            assert!(h.is_null());
            assert_eq!(hxr_loudness_new(48000, 99, &mut h), HXR_ERR_BAD_ARG);
            assert_eq!(hxr_loudness_push(ptr::null_mut(), ptr::null(), 0), HXR_ERR_NULL);
            assert_eq!(hxr_loudness_result(ptr::null(), ptr::null_mut()), HXR_ERR_NULL);
            assert_eq!(hxr_loudness_new(48000, 2, &mut h), HXR_OK);
            assert_eq!(hxr_loudness_push(h, ptr::null(), 100), HXR_ERR_NULL);
            assert_eq!(hxr_loudness_push(h, ptr::null(), 0), HXR_OK);
            assert_eq!(hxr_loudness_push(h, 1usize as *const f32, 100), HXR_ERR_BAD_ARG, "misaligned pointer");
            assert_eq!(hxr_loudness_push(h, ptr::null(), usize::MAX), HXR_ERR_BAD_ARG, "length overflow");
            assert_eq!(hxr_loudness_result(h, ptr::null_mut()), HXR_ERR_NULL);
            hxr_loudness_free(h);

            let mut t = ptr::null_mut::<HxrTags>();
            assert_eq!(hxr_tags_parse(ptr::null(), 10, &mut t), HXR_ERR_NULL);
            assert_eq!(hxr_tags_parse(b"hi".as_ptr(), 2, &mut t), HXR_ERR_TRUNCATED);
            assert_eq!(hxr_tags_parse(b"hello world".as_ptr(), 11, &mut t), HXR_ERR_UNSUPPORTED);
            assert!(t.is_null());
            assert_eq!(hxr_tags_info(ptr::null(), ptr::null_mut()), HXR_ERR_NULL);
            let mut n = 0usize;
            assert_eq!(hxr_tags_string(ptr::null(), 0, ptr::null_mut(), 0, &mut n), HXR_ERR_NULL);
            hxr_tags_free(ptr::null_mut());

            assert_eq!(hxr_waveform_overview(ptr::null(), 10, 2, 4, ptr::null_mut(), ptr::null_mut()), HXR_ERR_NULL);
            assert_eq!(hxr_spectrum_log_bins(ptr::null(), 0, 48000, 20.0, 2000.0, ptr::null_mut(), 0), HXR_ERR_BAD_ARG);
            let mut f = ptr::null_mut::<HxrRealFft>();
            assert_eq!(hxr_rfft_new(1000, &mut f), HXR_ERR_BAD_ARG);
            assert_eq!(hxr_rfft_new(1 << 30, &mut f), HXR_ERR_BAD_ARG);
            let mut s = ptr::null_mut::<HxrStft>();
            assert_eq!(hxr_stft_new(1024, 0, &mut s), HXR_ERR_BAD_ARG);
            assert_eq!(hxr_soft_masks(ptr::null(), 4, 2, 2.0, ptr::null_mut()), HXR_ERR_NULL);
            assert_eq!(hxr_album_loudness(ptr::null(), 0, 0, ptr::null_mut(), ptr::null_mut()), HXR_ERR_BAD_ARG);
            assert_eq!(hxr_album_loudness(ptr::null(), 2, 0, ptr::null_mut(), ptr::null_mut()), HXR_ERR_NULL);
        }
    }

    #[test]
    fn tags_through_the_c_abi_with_size_negotiation() {
        // minimal FLAC: STREAMINFO + VORBIS_COMMENT(TITLE, ARTIST)
        let mut si = vec![0x10, 0, 0x10, 0, 0, 0, 0, 0, 0, 0];
        let packed: u64 = (48_000u64 << 44) | (1u64 << 41) | (23u64 << 36) | 96_000u64;
        si.extend_from_slice(&packed.to_be_bytes());
        si.extend_from_slice(&[0u8; 16]);
        let mut vc = Vec::new();
        vc.extend_from_slice(&0u32.to_le_bytes());
        vc.extend_from_slice(&2u32.to_le_bytes());
        for it in ["TITLE=Caf\u{e9} \u{1f3b5}", "ARTIST=X"] {
            vc.extend_from_slice(&(it.len() as u32).to_le_bytes());
            vc.extend_from_slice(it.as_bytes());
        }
        let mut f = b"fLaC".to_vec();
        f.push(0);
        f.extend_from_slice(&[0, 0, 34]);
        f.extend_from_slice(&si);
        f.push(0x84);
        f.extend_from_slice(&(vc.len() as u32).to_be_bytes()[1..]);
        f.extend_from_slice(&vc);
        unsafe {
            let mut h = ptr::null_mut();
            assert_eq!(hxr_tags_parse(f.as_ptr(), f.len(), &mut h), HXR_OK);
            let mut info: HxrTagsInfo = std::mem::zeroed();
            info.struct_size = std::mem::size_of::<HxrTagsInfo>() as u32;
            assert_eq!(hxr_tags_info(h, &mut info), HXR_OK);
            assert_eq!((info.container, info.sample_rate, info.channels, info.bits_per_sample, info.duration_ms), (3, 48_000, 2, 24, 2000));
            assert_eq!(info.present & present::PICTURE, 0);
            // size negotiation
            let mut need = 0usize;
            assert_eq!(hxr_tags_string(h, HXR_TAG_TITLE, ptr::null_mut(), 0, &mut need), HXR_ERR_BUFFER_TOO_SMALL);
            assert_eq!(need, "Caf\u{e9} \u{1f3b5}".len() + 1);
            let mut buf = vec![0 as c_char; need];
            assert_eq!(hxr_tags_string(h, HXR_TAG_TITLE, buf.as_mut_ptr(), buf.len(), &mut need), HXR_OK);
            let s = std::ffi::CStr::from_ptr(buf.as_ptr()).to_str().unwrap();
            assert_eq!(s, "Caf\u{e9} \u{1f3b5}");
            // absent field
            assert_eq!(hxr_tags_string(h, HXR_TAG_LYRICS, buf.as_mut_ptr(), buf.len(), &mut need), HXR_OK);
            assert_eq!(need, 0);
            assert_eq!(hxr_tags_string(h, 99, buf.as_mut_ptr(), buf.len(), &mut need), HXR_ERR_BAD_ARG);
            // no picture
            let mut plen = 7usize;
            assert_eq!(hxr_tags_picture(h, ptr::null_mut(), 0, &mut plen, ptr::null_mut(), 0, ptr::null_mut()), HXR_OK);
            assert_eq!(plen, 0);
            hxr_tags_free(h);
        }
    }

    #[test]
    fn fft_stft_and_masks_through_the_c_abi() {
        unsafe {
            // FFT round trip
            let mut f = ptr::null_mut();
            assert_eq!(hxr_rfft_new(256, &mut f), HXR_OK);
            let x: Vec<f32> = (0..256).map(|i| ((i * 37 % 101) as f32 / 50.0) - 1.0).collect();
            let (mut re, mut im, mut y) = (vec![0f32; 129], vec![0f32; 129], vec![0f32; 256]);
            assert_eq!(hxr_rfft_forward(f, x.as_ptr(), re.as_mut_ptr(), im.as_mut_ptr()), HXR_OK);
            assert_eq!(hxr_rfft_inverse(f, re.as_ptr(), im.as_ptr(), y.as_mut_ptr()), HXR_OK);
            assert!(x.iter().zip(&y).all(|(a, b)| (a - b).abs() < 1e-5));
            hxr_rfft_free(f);

            // STFT round trip + separation conserves the mixture
            let mut st = ptr::null_mut();
            assert_eq!(hxr_stft_new(512, 128, &mut st), HXR_OK);
            let sig: Vec<f32> = (0..5000).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
            let (mut frames, mut bins) = (0usize, 0usize);
            assert_eq!(hxr_stft_shape(st, sig.len(), &mut frames, &mut bins), HXR_OK);
            let n = frames * bins;
            let (mut sre, mut sim) = (vec![0f32; n], vec![0f32; n]);
            assert_eq!(hxr_stft_forward(st, sig.as_ptr(), sig.len(), sre.as_mut_ptr(), sim.as_mut_ptr(), n - 1), HXR_ERR_BUFFER_TOO_SMALL);
            assert_eq!(hxr_stft_forward(st, sig.as_ptr(), sig.len(), sre.as_mut_ptr(), sim.as_mut_ptr(), n), HXR_OK);
            let mut back = vec![0f32; sig.len()];
            assert_eq!(hxr_stft_inverse(st, sre.as_ptr(), sim.as_ptr(), frames, back.as_mut_ptr(), back.len()), HXR_OK);
            assert!(mask::si_sdr(&sig, &back) > 120.0);
            let est: Vec<f32> = (0..2 * n).map(|i| ((i * 31 % 17) as f32) + 0.1).collect();
            let mut stems = vec![0f32; 2 * sig.len()];
            assert_eq!(hxr_separate(st, sig.as_ptr(), sig.len(), est.as_ptr(), est.len(), 2, 2.0, stems.as_mut_ptr()), HXR_OK);
            let sum: Vec<f32> = (0..sig.len()).map(|i| stems[i] + stems[sig.len() + i]).collect();
            assert!(mask::si_sdr(&sig, &sum) > 120.0);
            assert_eq!(hxr_separate(st, sig.as_ptr(), sig.len(), est.as_ptr(), est.len() - 1, 2, 2.0, stems.as_mut_ptr()), HXR_ERR_BAD_ARG);
            hxr_stft_free(st);

            let mut m = vec![0f32; est.len()];
            assert_eq!(hxr_soft_masks(est.as_ptr(), est.len(), 2, 2.0, m.as_mut_ptr()), HXR_OK);
            assert!((m[0] + m[n] - 1.0).abs() < 1e-6);
        }
    }

    #[test]
    fn album_through_the_c_abi() {
        let a = sine_interleaved(997.0, db(-24.0), 48000.0, 10.0, 2);
        let b = sine_interleaved(997.0, db(-14.0), 48000.0, 10.0, 2);
        let descs = [
            HxrTrackDesc { rate: 48000, channels: 2, frames: a.len() / 2, samples: a.as_ptr() },
            HxrTrackDesc { rate: 48000, channels: 2, frames: b.len() / 2, samples: b.as_ptr() },
        ];
        unsafe {
            let mut per: [HxrLoudnessResult; 2] = std::mem::zeroed();
            let mut album: HxrLoudnessResult = std::mem::zeroed();
            assert_eq!(hxr_album_loudness(descs.as_ptr(), 2, 2, per.as_mut_ptr(), &mut album), HXR_OK);
            assert!((per[0].integrated_lufs + 24.0).abs() < 0.1 && (per[1].integrated_lufs + 14.0).abs() < 0.1);
            assert!(album.integrated_lufs > -20.0 && album.integrated_lufs < -14.0);
            assert_eq!(album.struct_size as usize, std::mem::size_of::<HxrLoudnessResult>());
        }
    }

    #[test]
    fn struct_layouts_are_stable() {
        // the C header repeats these sizes in static_asserts; change both together (and bump ABI_VERSION)
        assert_eq!(std::mem::size_of::<HxrLoudnessResult>(), 64);
        assert_eq!(std::mem::size_of::<HxrTagsInfo>(), 96);
        assert_eq!(std::mem::size_of::<HxrTrackDesc>(), 2 * 4 + 2 * std::mem::size_of::<usize>());
        assert_eq!(std::mem::offset_of!(HxrTagsInfo, duration_ms), 48);
        assert_eq!(std::mem::offset_of!(HxrTagsInfo, picture_len), 88);
    }
}
