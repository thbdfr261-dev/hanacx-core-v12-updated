//! ID3v1 and ID3v2.2 / 2.3 / 2.4.
#![forbid(unsafe_code)]

use super::text::{clean, clean_default, decode, decode_multi, parse_gain, parse_pair, parse_peak, resolve_genre, split_terminated};
use super::{Container, Cursor, Picture, Tags, MAX_LYRICS, MAX_PICTURE, MAX_STRING};
use std::borrow::Cow;

/// Synchsafe integer (4 bytes x 7 bits). `None` when a byte has its high bit set.
fn synchsafe(b: &[u8]) -> Option<usize> {
    let mut v = 0usize;
    for &x in b.iter().take(4) {
        if x & 0x80 != 0 {
            return None;
        }
        v = (v << 7) | x as usize;
    }
    Some(v)
}

/// Removes the 0x00 inserted after every 0xFF by unsynchronisation.
fn unsync(b: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        out.push(b[i]);
        if b[i] == 0xFF && b.get(i + 1) == Some(&0) {
            i += 1;
        }
        i += 1;
    }
    out
}

/// Parses the ID3v2 tag at the start of `data`. Returns the tags and the offset of the first byte after the tag.
/// `None` when the header is not a valid ID3v2.2–2.4 header.
pub(super) fn parse_v2(data: &[u8]) -> Option<(Tags, usize)> {
    let hdr = data.get(..10)?;
    let major = hdr[3];
    if !(2..=4).contains(&major) {
        return None;
    }
    let flags = hdr[5];
    let size = synchsafe(&hdr[6..10])?;
    let footer = if major == 4 && flags & 0x10 != 0 { 10 } else { 0 };
    let declared_end = 10usize.checked_add(size)?.checked_add(footer)?;
    let mut tags = Tags { container: Container::Id3v2, ..Tags::default() };
    let body_end = if 10 + size > data.len() {
        tags.truncated = true;
        data.len()
    } else {
        10 + size
    };
    let raw = &data[10..body_end];
    let body: Cow<[u8]> = if flags & 0x80 != 0 && major <= 3 { Cow::Owned(unsync(raw)) } else { Cow::Borrowed(raw) };

    let mut pos = 0usize;
    if flags & 0x40 != 0 {
        // extended header: v2.3 size excludes the size field, v2.4 (synchsafe) includes it
        let skip = match (major, body.get(..4)) {
            (3, Some(b)) => u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize + 4,
            (4, Some(b)) => synchsafe(b).unwrap_or(body.len()),
            _ => body.len(),
        };
        pos = skip.min(body.len());
    }

    parse_frames(&body, pos, major, flags & 0x80 != 0, &mut tags);
    tags.derive_year();
    Some((tags, declared_end))
}

fn parse_frames(body: &[u8], mut pos: usize, major: u8, header_unsync: bool, tags: &mut Tags) {
    let (id_len, hdr_len) = if major == 2 { (3usize, 6usize) } else { (4usize, 10usize) };
    while let Some(h) = pos.checked_add(hdr_len).and_then(|end| body.get(pos..end)) {
        let id = &h[..id_len];
        if id[0] == 0 || !id.iter().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()) {
            break; // padding or garbage
        }
        let (size, flags) = match major {
            2 => (((h[3] as usize) << 16) | ((h[4] as usize) << 8) | h[5] as usize, [0u8, 0u8]),
            3 => (u32::from_be_bytes([h[4], h[5], h[6], h[7]]) as usize, [h[8], h[9]]),
            _ => match synchsafe(&h[4..8]) {
                Some(s) => (s, [h[8], h[9]]),
                None => {
                    tags.truncated = true;
                    break;
                }
            },
        };
        let start = pos + hdr_len;
        let Some(end) = start.checked_add(size).filter(|&e| e <= body.len()) else {
            tags.truncated = true;
            break;
        };
        pos = end;
        let mut data = &body[start..end];

        // frame-level flags
        let mut skip_frame = false;
        let mut frame_unsync = false;
        match major {
            3 => {
                if flags[1] & 0xC0 != 0 {
                    skip_frame = true; // compressed / encrypted
                } else if flags[1] & 0x20 != 0 {
                    data = data.get(1..).unwrap_or(&[]); // grouping identity
                }
            }
            4 => {
                if flags[1] & 0x0C != 0 {
                    skip_frame = true;
                } else {
                    if flags[1] & 0x40 != 0 {
                        data = data.get(1..).unwrap_or(&[]);
                    }
                    if flags[1] & 0x01 != 0 {
                        data = data.get(4..).unwrap_or(&[]); // data length indicator
                    }
                    frame_unsync = flags[1] & 0x02 != 0 || header_unsync;
                }
            }
            _ => {}
        }
        if skip_frame {
            continue;
        }
        if frame_unsync {
            handle_frame(tags, id, &unsync(data), major);
        } else {
            handle_frame(tags, id, data, major);
        }
    }
}

/// v2.2 three-letter IDs mapped to their v2.3 equivalents.
fn normalise_id(id: &[u8], major: u8) -> [u8; 4] {
    if major != 2 {
        return [id[0], id[1], id[2], id[3]];
    }
    match id {
        b"TT2" => *b"TIT2",
        b"TP1" => *b"TPE1",
        b"TAL" => *b"TALB",
        b"TP2" => *b"TPE2",
        b"TCO" => *b"TCON",
        b"TRK" => *b"TRCK",
        b"TPA" => *b"TPOS",
        b"TYE" => *b"TYER",
        b"TCM" => *b"TCOM",
        b"TXX" => *b"TXXX",
        b"ULT" => *b"USLT",
        b"PIC" => *b"PIC\0",
        _ => *b"\0\0\0\0",
    }
}

fn set(slot: &mut Option<String>, v: Option<String>) {
    if slot.is_none() {
        *slot = v;
    }
}

fn handle_frame(tags: &mut Tags, raw_id: &[u8], d: &[u8], major: u8) {
    let id = normalise_id(raw_id, major);
    let Some((&enc, body)) = d.split_first() else { return };
    match &id {
        b"TXXX" => {
            let (desc, value) = split_terminated(enc, body);
            let key = decode(enc, desc).trim().to_ascii_lowercase();
            let (v, _) = split_terminated(enc, value);
            let v = decode(enc, v);
            match key.as_str() {
                "replaygain_track_gain" => tags.replaygain_track_gain_db = tags.replaygain_track_gain_db.or_else(|| parse_gain(&v)),
                "replaygain_track_peak" => tags.replaygain_track_peak = tags.replaygain_track_peak.or_else(|| parse_peak(&v)),
                "replaygain_album_gain" => tags.replaygain_album_gain_db = tags.replaygain_album_gain_db.or_else(|| parse_gain(&v)),
                "replaygain_album_peak" => tags.replaygain_album_peak = tags.replaygain_album_peak.or_else(|| parse_peak(&v)),
                _ => {}
            }
        }
        b"USLT" => {
            if body.len() >= 3 {
                let (_desc, text) = split_terminated(enc, &body[3..]);
                set(&mut tags.lyrics, clean(decode(enc, text), MAX_LYRICS));
            }
        }
        b"APIC" | b"PIC\0" => {
            if let Some(p) = parse_picture(enc, body, major == 2) {
                tags.offer_picture(p);
            }
        }
        [b'T', ..] => {
            let Some(text) = decode_multi(enc, body) else { return };
            match &id {
                b"TIT2" => set(&mut tags.title, Some(text)),
                b"TPE1" => set(&mut tags.artist, Some(text)),
                b"TALB" => set(&mut tags.album, Some(text)),
                b"TPE2" => set(&mut tags.album_artist, Some(text)),
                b"TCOM" => set(&mut tags.composer, Some(text)),
                b"TCON" => {
                    let names: Vec<String> = text.split("; ").map(resolve_genre).collect();
                    set(&mut tags.genre, clean(names.join("; "), MAX_STRING));
                }
                b"TRCK" => {
                    let (a, b) = parse_pair(&text);
                    tags.track = tags.track.or(a);
                    tags.track_total = tags.track_total.or(b);
                }
                b"TPOS" => {
                    let (a, b) = parse_pair(&text);
                    tags.disc = tags.disc.or(a);
                    tags.disc_total = tags.disc_total.or(b);
                }
                b"TDRC" | b"TYER" => set(&mut tags.date, Some(text)),
                _ => {}
            }
        }
        _ => {}
    }
}

fn parse_picture(enc: u8, body: &[u8], v22: bool) -> Option<Picture> {
    let mut c = Cursor::new(body);
    let mime = if v22 {
        let f = c.take(3)?;
        match f {
            b"JPG" | b"jpg" => "image/jpeg".to_string(),
            b"PNG" | b"png" => "image/png".to_string(),
            other => format!("image/{}", String::from_utf8_lossy(other).to_ascii_lowercase()),
        }
    } else {
        let (m, after) = split_terminated(0, c.rest());
        c = Cursor::new(after);
        let m = String::from_utf8_lossy(m).trim().to_ascii_lowercase();
        if m == "-->" {
            return None; // link to an external image
        }
        if m.is_empty() {
            "image/".to_string()
        } else {
            m
        }
    };
    let kind = c.u8()?;
    let (_desc, data) = split_terminated(enc, c.rest());
    if data.is_empty() || data.len() > MAX_PICTURE {
        return None;
    }
    Some(Picture { mime: super::text::cap(mime, 256), kind, data: data.to_vec() })
}

/// Parses a 128-byte ID3v1 block. `None` when it does not start with `TAG`.
pub(super) fn parse_v1(b: &[u8]) -> Option<Tags> {
    if b.len() != 128 || &b[..3] != b"TAG" {
        return None;
    }
    let field = |r: std::ops::Range<usize>| clean_default(b[r].iter().map(|&c| c as char).collect::<String>());
    let mut t = Tags { container: Container::Id3v1, ..Tags::default() };
    t.title = field(3..33);
    t.artist = field(33..63);
    t.album = field(63..93);
    t.date = field(93..97);
    if b[125] == 0 && b[126] != 0 {
        t.track = Some(b[126] as u32); // ID3v1.1
    }
    t.genre = super::text::genre_name(b[127] as usize).map(str::to_string);
    t.derive_year();
    Some(t)
}
