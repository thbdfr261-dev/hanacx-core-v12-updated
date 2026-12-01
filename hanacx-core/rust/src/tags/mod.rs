//! Metadata parsing for untrusted audio files: ID3v1, ID3v2.2/2.3/2.4, FLAC, Ogg Vorbis / Opus (Vorbis comments) and MP4/M4A (`ilst`).
//!
//! This is the main reason Rust is used here: tag data comes from arbitrary files and every length field is attacker-controlled.
//! Guarantees (enforced by the tests in `tests.rs`):
//!
//! * no `unsafe`, no panics on any input (truncation at every length, bit flips, random garbage — all deterministic fuzz);
//! * every length is checked (`checked_add`, slice `get`) so a 32-bit target (armv7) behaves like a 64-bit one;
//! * memory is bounded by the input size and by explicit caps ([`MAX_STRING`], [`MAX_LYRICS`], [`MAX_PICTURE`]);
//! * damaged files return what could be read and set [`Tags::truncated`] instead of failing.
#![forbid(unsafe_code)]

mod id3;
mod mp4;
mod text;
mod vorbis;

#[cfg(test)]
mod tests;

use crate::error::{Error, Result};

/// Longest text field kept (bytes, cut at a character boundary).
pub const MAX_STRING: usize = 64 * 1024;
/// Longest lyrics text kept (bytes).
pub const MAX_LYRICS: usize = 1 << 20;
/// Largest embedded picture kept (bytes); bigger pictures are skipped.
pub const MAX_PICTURE: usize = 16 << 20;

/// Container the metadata came from (the most specific one when several were found).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Container {
    /// Nothing recognised yet.
    #[default]
    Unknown,
    /// 128-byte ID3v1 block at the end of the file.
    Id3v1,
    /// ID3v2 tag at the start of the file (MP3, AAC, ...).
    Id3v2,
    /// FLAC native metadata blocks.
    Flac,
    /// Ogg Vorbis comment header.
    OggVorbis,
    /// Ogg Opus `OpusTags`.
    OggOpus,
    /// MP4 / M4A `moov/udta/meta/ilst`.
    Mp4,
}

/// Embedded cover art.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Picture {
    /// MIME type (`image/jpeg`, `image/png`, ...).
    pub mime: String,
    /// ID3v2 / FLAC picture type (3 = front cover).
    pub kind: u8,
    /// Encoded image bytes.
    pub data: Vec<u8>,
}

/// Everything the parser extracts. Absent fields are `None`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Tags {
    /// Container the data came from.
    pub container: Container,
    /// Track title.
    pub title: Option<String>,
    /// Track artist(s), several values joined by `"; "`.
    pub artist: Option<String>,
    /// Album title.
    pub album: Option<String>,
    /// Album artist.
    pub album_artist: Option<String>,
    /// Composer.
    pub composer: Option<String>,
    /// Genre, ID3v1 numeric references resolved to names.
    pub genre: Option<String>,
    /// Recording date as written (`2019`, `2019-05-03`, ...).
    pub date: Option<String>,
    /// First four digits of the date.
    pub year: Option<u32>,
    /// Track number.
    pub track: Option<u32>,
    /// Total tracks.
    pub track_total: Option<u32>,
    /// Disc number.
    pub disc: Option<u32>,
    /// Total discs.
    pub disc_total: Option<u32>,
    /// Unsynchronised lyrics.
    pub lyrics: Option<String>,
    /// ReplayGain track gain in dB (reference -18 LUFS; Opus `R128_*` converted).
    pub replaygain_track_gain_db: Option<f64>,
    /// ReplayGain track peak (linear).
    pub replaygain_track_peak: Option<f64>,
    /// ReplayGain album gain in dB.
    pub replaygain_album_gain_db: Option<f64>,
    /// ReplayGain album peak (linear).
    pub replaygain_album_peak: Option<f64>,
    /// Sample rate in Hz when the container states it.
    pub sample_rate: Option<u32>,
    /// Channel count when the container states it.
    pub channels: Option<u8>,
    /// Bits per sample (FLAC).
    pub bits_per_sample: Option<u8>,
    /// Duration in milliseconds when it can be derived without decoding (FLAC, MP4).
    pub duration_ms: Option<u64>,
    /// Front cover when present, otherwise the first picture.
    pub picture: Option<Picture>,
    /// True when a length field pointed past the end of the data or a structure was damaged; fields read before that are kept.
    pub truncated: bool,
}

impl Tags {
    /// Fills every field that is still empty from `other` (used to combine an ID3v2 prefix with FLAC blocks or an ID3v1 footer).
    pub(crate) fn fill_missing(&mut self, other: Tags) {
        macro_rules! fill {
            ($($f:ident),*) => { $( if self.$f.is_none() { self.$f = other.$f; } )* };
        }
        fill!(
            title,
            artist,
            album,
            album_artist,
            composer,
            genre,
            date,
            year,
            track,
            track_total,
            disc,
            disc_total,
            lyrics,
            replaygain_track_gain_db,
            replaygain_track_peak,
            replaygain_album_gain_db,
            replaygain_album_peak,
            sample_rate,
            channels,
            bits_per_sample,
            duration_ms,
            picture
        );
        if self.container == Container::Unknown {
            self.container = other.container;
        }
        self.truncated |= other.truncated;
    }

    /// Sets the year from `date` when the date starts with four digits.
    pub(crate) fn derive_year(&mut self) {
        if self.year.is_none() {
            if let Some(d) = &self.date {
                self.year = text::parse_year(d);
            }
        }
    }

    pub(crate) fn offer_picture(&mut self, p: Picture) {
        let better = match &self.picture {
            None => true,
            Some(cur) => p.kind == 3 && cur.kind != 3,
        };
        if better {
            self.picture = Some(p);
        }
    }
}

/// Parses metadata from the beginning (and, for ID3v1, the end) of a file image.
///
/// `data` should hold the whole file, or at least its first megabytes plus the last 128 bytes. Returns
/// [`Error::Truncated`] for fewer than 4 bytes and [`Error::Unsupported`] when no known container is recognised; otherwise `Ok`
/// with whatever could be read.
pub fn parse(data: &[u8]) -> Result<Tags> {
    if data.len() < 4 {
        return Err(Error::Truncated);
    }
    let mut tags = Tags::default();
    let mut found = false;
    let mut rest_start = 0usize;

    if data.starts_with(b"ID3") {
        if let Some((t, end)) = id3::parse_v2(data) {
            tags = t;
            tags.container = Container::Id3v2;
            rest_start = end.min(data.len());
            found = true;
        }
    }
    let rest = data.get(rest_start..).unwrap_or(&[]);

    if rest.starts_with(b"fLaC") {
        let mut t = Tags::default();
        vorbis::parse_flac(rest, &mut t);
        t.container = Container::Flac;
        // FLAC's own blocks win over a stray ID3v2 prefix
        t.fill_missing(std::mem::take(&mut tags));
        tags = t;
        found = true;
    } else if rest.starts_with(b"OggS") {
        let mut t = Tags::default();
        if vorbis::parse_ogg(rest, &mut t) {
            t.fill_missing(std::mem::take(&mut tags));
            tags = t;
            found = true;
        }
    } else if rest.len() >= 12 && rest.get(4..8) == Some(b"ftyp".as_slice()) {
        let mut t = Tags { container: Container::Mp4, ..Tags::default() };
        mp4::parse(rest, &mut t);
        t.fill_missing(std::mem::take(&mut tags));
        tags = t;
        found = true;
    }

    if data.len() >= 128 {
        if let Some(v1) = data.get(data.len() - 128..).and_then(id3::parse_v1) {
            tags.fill_missing(v1);
            found = true;
        }
    }

    if !found {
        return Err(Error::Unsupported);
    }
    tags.derive_year();
    Ok(tags)
}

/// Parses a bare Vorbis comment block (vendor string + comments, no framing), e.g. the payload of a FLAC `VORBIS_COMMENT` block.
pub fn parse_vorbis_comment_block(data: &[u8]) -> Tags {
    let mut t = Tags::default();
    if !vorbis::parse_comments(data, &mut t) {
        t.truncated = true;
    }
    t.derive_year();
    t
}

/// Forward-only bounds-checked reader used by all parsers.
pub(crate) struct Cursor<'a> {
    d: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    pub(crate) fn new(d: &'a [u8]) -> Self {
        Cursor { d, pos: 0 }
    }
    pub(crate) fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(n)?;
        let s = self.d.get(self.pos..end)?;
        self.pos = end;
        Some(s)
    }
    pub(crate) fn rest(&mut self) -> &'a [u8] {
        let s = &self.d[self.pos..];
        self.pos = self.d.len();
        s
    }
    pub(crate) fn u8(&mut self) -> Option<u8> {
        self.take(1).map(|s| s[0])
    }
    pub(crate) fn be24(&mut self) -> Option<usize> {
        self.take(3).map(|s| ((s[0] as usize) << 16) | ((s[1] as usize) << 8) | s[2] as usize)
    }
    pub(crate) fn be32(&mut self) -> Option<u32> {
        self.take(4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
    }
    pub(crate) fn le32(&mut self) -> Option<u32> {
        self.take(4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }
}
