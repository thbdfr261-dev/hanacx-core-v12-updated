//! MP4 / M4A metadata (`moov/udta/meta/ilst`, `mvhd` duration, iTunes `----` free-form ReplayGain tags).
#![forbid(unsafe_code)]

use super::text::{clean_default, genre_name, parse_gain, parse_peak};
use super::{Picture, Tags, MAX_LYRICS, MAX_PICTURE};

/// Maximum nesting we descend into (moov/udta/meta/ilst/item/data is 6 deep).
const MAX_DEPTH: usize = 8;

/// Reads the next atom at `*pos` inside `d`. A size that points past the end is clamped (damaged file) and reported via the flag.
fn next_atom<'a>(d: &'a [u8], pos: &mut usize) -> Option<([u8; 4], &'a [u8], bool)> {
    let h = d.get(*pos..pos.checked_add(8)?)?;
    let size32 = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64;
    let name = [h[4], h[5], h[6], h[7]];
    let (hdr, size) = match size32 {
        1 => {
            let ext = d.get(pos.checked_add(8)?..pos.checked_add(16)?)?;
            let s = u64::from_be_bytes([ext[0], ext[1], ext[2], ext[3], ext[4], ext[5], ext[6], ext[7]]);
            (16u64, s)
        }
        0 => (8u64, (d.len() - *pos) as u64),
        s => (8u64, s),
    };
    if size < hdr {
        return None;
    }
    let start = pos.checked_add(hdr as usize)?;
    let avail = (d.len() - *pos) as u64;
    let clamped = size > avail;
    let end = if clamped { d.len() } else { *pos + size as usize };
    let body = d.get(start..end)?;
    *pos = end;
    Some((name, body, clamped))
}

/// Visits the children of `d`, calling `f(name, body)`; returns false when an atom was damaged.
fn for_each<'a>(d: &'a [u8], mut f: impl FnMut([u8; 4], &'a [u8])) -> bool {
    let mut pos = 0usize;
    let mut ok = true;
    while pos < d.len() {
        match next_atom(d, &mut pos) {
            Some((n, b, clamped)) => {
                f(n, b);
                if clamped {
                    ok = false;
                }
            }
            None => return false,
        }
    }
    ok
}

fn find_child<'a>(d: &'a [u8], name: &[u8; 4]) -> Option<&'a [u8]> {
    let mut found = None;
    for_each(d, |n, b| {
        if &n == name && found.is_none() {
            found = Some(b);
        }
    });
    found
}

pub(super) fn parse(d: &[u8], tags: &mut Tags) {
    let mut moov = None;
    if !for_each(d, |n, b| {
        if &n == b"moov" && moov.is_none() {
            moov = Some(b);
        }
    }) {
        tags.truncated = true;
    }
    let Some(moov) = moov else {
        tags.truncated = true;
        return;
    };
    if let Some(mvhd) = find_child(moov, b"mvhd") {
        duration(mvhd, tags);
    }
    // ilst lives in udta/meta (iTunes) or directly in meta (some muxers)
    let meta = find_child(moov, b"udta").and_then(|u| find_child(u, b"meta")).or_else(|| find_child(moov, b"meta"));
    let Some(meta) = meta else { return };
    let Some(children) = meta.get(4..) else { return }; // version + flags
    let Some(ilst) = find_child(children, b"ilst") else { return };
    if !for_each(ilst, |name, item| item_atom(tags, name, item, 0)) {
        tags.truncated = true;
    }
}

fn duration(mvhd: &[u8], tags: &mut Tags) {
    let (ts, dur) = match mvhd.first() {
        Some(0) if mvhd.len() >= 20 => (
            u32::from_be_bytes([mvhd[12], mvhd[13], mvhd[14], mvhd[15]]) as u64,
            u32::from_be_bytes([mvhd[16], mvhd[17], mvhd[18], mvhd[19]]) as u64,
        ),
        Some(1) if mvhd.len() >= 32 => {
            let ts = u32::from_be_bytes([mvhd[20], mvhd[21], mvhd[22], mvhd[23]]) as u64;
            let dur = u64::from_be_bytes([mvhd[24], mvhd[25], mvhd[26], mvhd[27], mvhd[28], mvhd[29], mvhd[30], mvhd[31]]);
            (ts, dur)
        }
        _ => return,
    };
    if ts > 0 && dur != u64::MAX {
        tags.duration_ms = Some((dur as u128 * 1000 / ts as u128).min(u64::MAX as u128) as u64);
    }
}

/// One `data` atom: type indicator + locale + payload.
struct Data<'a> {
    kind: u32,
    payload: &'a [u8],
}

fn data_atoms<'a>(item: &'a [u8]) -> Vec<Data<'a>> {
    let mut v = Vec::new();
    for_each(item, |n, b| {
        if &n == b"data" && b.len() >= 8 && v.len() < 64 {
            v.push(Data { kind: u32::from_be_bytes([b[0], b[1], b[2], b[3]]) & 0x00FF_FFFF, payload: &b[8..] });
        }
    });
    v
}

fn text_of(d: &Data) -> Option<String> {
    let s = if d.kind == 2 {
        let units = d.payload.chunks_exact(2).map(|p| u16::from_be_bytes([p[0], p[1]]));
        char::decode_utf16(units).map(|r| r.unwrap_or(char::REPLACEMENT_CHARACTER)).collect::<String>()
    } else {
        String::from_utf8_lossy(d.payload).into_owned()
    };
    clean_default(s)
}

fn set(slot: &mut Option<String>, v: Option<String>) {
    if slot.is_none() {
        *slot = v;
    }
}

fn item_atom(tags: &mut Tags, name: [u8; 4], item: &[u8], depth: usize) {
    if depth > MAX_DEPTH {
        return;
    }
    let datas = data_atoms(item);
    let first = datas.first();
    match &name {
        b"\xa9nam" => set(&mut tags.title, first.and_then(text_of)),
        b"\xa9ART" => set(&mut tags.artist, first.and_then(text_of)),
        b"\xa9alb" => set(&mut tags.album, first.and_then(text_of)),
        b"aART" => set(&mut tags.album_artist, first.and_then(text_of)),
        b"\xa9wrt" => set(&mut tags.composer, first.and_then(text_of)),
        b"\xa9gen" => set(&mut tags.genre, first.and_then(text_of)),
        b"\xa9day" => set(&mut tags.date, first.and_then(text_of)),
        b"\xa9lyr" => {
            if tags.lyrics.is_none() {
                tags.lyrics = first.and_then(text_of).map(|s| super::text::cap(s, MAX_LYRICS));
            }
        }
        b"gnre" => {
            if let Some(d) = first {
                if d.payload.len() >= 2 && tags.genre.is_none() {
                    let idx = u16::from_be_bytes([d.payload[0], d.payload[1]]) as usize;
                    tags.genre = idx.checked_sub(1).and_then(genre_name).map(str::to_string);
                }
            }
        }
        b"trkn" | b"disk" => {
            if let Some(d) = first {
                if d.payload.len() >= 6 {
                    let n = u16::from_be_bytes([d.payload[2], d.payload[3]]) as u32;
                    let t = u16::from_be_bytes([d.payload[4], d.payload[5]]) as u32;
                    let (num, tot) = ((n > 0).then_some(n), (t > 0).then_some(t));
                    if &name == b"trkn" {
                        tags.track = tags.track.or(num);
                        tags.track_total = tags.track_total.or(tot);
                    } else {
                        tags.disc = tags.disc.or(num);
                        tags.disc_total = tags.disc_total.or(tot);
                    }
                }
            }
        }
        b"covr" => {
            for d in &datas {
                if d.payload.is_empty() || d.payload.len() > MAX_PICTURE {
                    continue;
                }
                let mime = match d.kind {
                    13 => "image/jpeg",
                    14 => "image/png",
                    27 => "image/bmp",
                    _ => sniff(d.payload),
                };
                tags.offer_picture(Picture { mime: mime.to_string(), kind: 3, data: d.payload.to_vec() });
                break;
            }
        }
        b"----" => freeform(tags, item),
        _ => {}
    }
}

fn sniff(b: &[u8]) -> &'static str {
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if b.starts_with(b"\x89PNG") {
        "image/png"
    } else {
        "application/octet-stream"
    }
}

/// iTunes free-form atom: `mean` (reverse-DNS namespace), `name`, `data`.
fn freeform(tags: &mut Tags, item: &[u8]) {
    let mut name = None;
    for_each(item, |n, b| {
        if &n == b"name" && b.len() > 4 && name.is_none() {
            name = Some(String::from_utf8_lossy(&b[4..]).to_ascii_lowercase());
        }
    });
    let Some(name) = name else { return };
    let datas = data_atoms(item);
    let Some(value) = datas.first().and_then(text_of) else { return };
    match name.as_str() {
        "replaygain_track_gain" => tags.replaygain_track_gain_db = tags.replaygain_track_gain_db.or_else(|| parse_gain(&value)),
        "replaygain_track_peak" => tags.replaygain_track_peak = tags.replaygain_track_peak.or_else(|| parse_peak(&value)),
        "replaygain_album_gain" => tags.replaygain_album_gain_db = tags.replaygain_album_gain_db.or_else(|| parse_gain(&value)),
        "replaygain_album_peak" => tags.replaygain_album_peak = tags.replaygain_album_peak.or_else(|| parse_peak(&value)),
        _ => {}
    }
}
