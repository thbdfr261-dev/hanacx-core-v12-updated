//! Vorbis comments, FLAC metadata blocks and the Ogg (Vorbis / Opus) comment header.
#![forbid(unsafe_code)]

use super::text::{base64_decode, clean, clean_default, parse_gain, parse_pair, parse_peak};
use super::{Container, Cursor, Picture, Tags, MAX_LYRICS, MAX_PICTURE, MAX_STRING};

/// Largest Ogg comment packet assembled (covers a base64 picture of `MAX_PICTURE`).
const MAX_PACKET: usize = MAX_PICTURE * 4 / 3 + (1 << 16);
/// Pages scanned before giving up on finding the second packet.
const MAX_PAGES: usize = 4096;

fn join(slot: &mut Option<String>, v: Option<String>) {
    if let Some(v) = v {
        match slot {
            None => *slot = Some(v),
            Some(cur) if cur.len() + v.len() + 2 <= MAX_STRING => {
                cur.push_str("; ");
                cur.push_str(&v);
            }
            _ => {}
        }
    }
}

fn first(slot: &mut Option<String>, v: Option<String>) {
    if slot.is_none() {
        *slot = v;
    }
}

fn apply_field(tags: &mut Tags, key: &str, value: &str) {
    let text = || clean_default(value.to_string());
    match key {
        "TITLE" => first(&mut tags.title, text()),
        "ARTIST" => join(&mut tags.artist, text()),
        "ALBUM" => first(&mut tags.album, text()),
        "ALBUMARTIST" | "ALBUM ARTIST" => first(&mut tags.album_artist, text()),
        "COMPOSER" => first(&mut tags.composer, text()),
        "GENRE" => join(&mut tags.genre, text()),
        "DATE" | "YEAR" => first(&mut tags.date, text()),
        "TRACKNUMBER" => {
            let (a, b) = parse_pair(value);
            tags.track = tags.track.or(a);
            tags.track_total = tags.track_total.or(b);
        }
        "TRACKTOTAL" | "TOTALTRACKS" => tags.track_total = tags.track_total.or_else(|| value.trim().parse().ok()),
        "DISCNUMBER" => {
            let (a, b) = parse_pair(value);
            tags.disc = tags.disc.or(a);
            tags.disc_total = tags.disc_total.or(b);
        }
        "DISCTOTAL" | "TOTALDISCS" => tags.disc_total = tags.disc_total.or_else(|| value.trim().parse().ok()),
        "LYRICS" | "UNSYNCEDLYRICS" => first(&mut tags.lyrics, clean(value.to_string(), MAX_LYRICS)),
        "REPLAYGAIN_TRACK_GAIN" => tags.replaygain_track_gain_db = tags.replaygain_track_gain_db.or_else(|| parse_gain(value)),
        "REPLAYGAIN_TRACK_PEAK" => tags.replaygain_track_peak = tags.replaygain_track_peak.or_else(|| parse_peak(value)),
        "REPLAYGAIN_ALBUM_GAIN" => tags.replaygain_album_gain_db = tags.replaygain_album_gain_db.or_else(|| parse_gain(value)),
        "REPLAYGAIN_ALBUM_PEAK" => tags.replaygain_album_peak = tags.replaygain_album_peak.or_else(|| parse_peak(value)),
        // Opus: signed Q7.8 dB relative to -23 LUFS; +5 dB converts to the ReplayGain 2.0 reference (-18 LUFS)
        "R128_TRACK_GAIN" => {
            if tags.replaygain_track_gain_db.is_none() {
                tags.replaygain_track_gain_db =
                    value.trim().parse::<i32>().ok().filter(|q| q.abs() <= 32768).map(|q| q as f64 / 256.0 + 5.0);
            }
        }
        "R128_ALBUM_GAIN" => {
            if tags.replaygain_album_gain_db.is_none() {
                tags.replaygain_album_gain_db =
                    value.trim().parse::<i32>().ok().filter(|q| q.abs() <= 32768).map(|q| q as f64 / 256.0 + 5.0);
            }
        }
        "METADATA_BLOCK_PICTURE" if value.len() <= MAX_PICTURE * 4 / 3 + 1024 => {
            if let Some(p) = base64_decode(value.as_bytes()).and_then(|b| parse_flac_picture(&b)) {
                tags.offer_picture(p);
            }
        }
        _ => {}
    }
}

/// Vorbis comment block: `le32 vendor_len, vendor, le32 count, count x (le32 len, "KEY=value")`.
/// Returns `false` when the data ended early (fields read before that are kept).
pub(super) fn parse_comments(d: &[u8], tags: &mut Tags) -> bool {
    let mut c = Cursor::new(d);
    let Some(vlen) = c.le32() else { return false };
    if c.take(vlen as usize).is_none() {
        return false;
    }
    let Some(count) = c.le32() else { return false };
    for _ in 0..count {
        let Some(len) = c.le32() else { return false };
        let Some(item) = c.take(len as usize) else { return false };
        let Some(eq) = item.iter().position(|&b| b == b'=') else { continue };
        let key = String::from_utf8_lossy(&item[..eq]).to_ascii_uppercase();
        if key.len() > 64 {
            continue;
        }
        let value = String::from_utf8_lossy(&item[eq + 1..]);
        apply_field(tags, &key, &value);
    }
    true
}

/// FLAC `PICTURE` block body (also the payload of Ogg `METADATA_BLOCK_PICTURE`).
pub(super) fn parse_flac_picture(d: &[u8]) -> Option<Picture> {
    let mut c = Cursor::new(d);
    let kind = c.be32()?;
    let mlen = c.be32()? as usize;
    let mime = String::from_utf8_lossy(c.take(mlen)?).trim().to_ascii_lowercase();
    let dlen = c.be32()? as usize;
    c.take(dlen)?; // description
    c.take(16)?; // width, height, depth, colours
    let n = c.be32()? as usize;
    let data = c.take(n)?;
    if data.is_empty() || data.len() > MAX_PICTURE {
        return None;
    }
    Some(Picture { mime: super::text::cap(mime, 256), kind: kind.min(255) as u8, data: data.to_vec() })
}

/// `d` starts with `fLaC`.
pub(super) fn parse_flac(d: &[u8], tags: &mut Tags) {
    let mut c = Cursor::new(d);
    c.take(4);
    loop {
        let Some(h) = c.u8() else {
            tags.truncated = true;
            return;
        };
        let last = h & 0x80 != 0;
        let Some(len) = c.be24() else {
            tags.truncated = true;
            return;
        };
        let Some(body) = c.take(len) else {
            tags.truncated = true;
            return;
        };
        match h & 0x7F {
            0 => streaminfo(body, tags),
            4 => {
                if !parse_comments(body, tags) {
                    tags.truncated = true;
                }
            }
            6 => {
                if let Some(p) = parse_flac_picture(body) {
                    tags.offer_picture(p);
                }
            }
            _ => {}
        }
        if last {
            return;
        }
    }
}

fn streaminfo(b: &[u8], tags: &mut Tags) {
    if b.len() < 18 {
        return;
    }
    let rate = ((b[10] as u32) << 12) | ((b[11] as u32) << 4) | (b[12] as u32 >> 4);
    let channels = ((b[12] >> 1) & 7) + 1;
    let bits = (((b[12] & 1) << 4) | (b[13] >> 4)) + 1;
    let total = (((b[13] & 0x0F) as u64) << 32) | u32::from_be_bytes([b[14], b[15], b[16], b[17]]) as u64;
    if rate > 0 {
        tags.sample_rate = Some(rate);
        if total > 0 {
            tags.duration_ms = Some(total.saturating_mul(1000) / rate as u64);
        }
    }
    tags.channels = Some(channels);
    tags.bits_per_sample = Some(bits);
}

/// Reads the first two packets of the first logical Ogg stream (identification + comment header).
/// Returns `false` when this is not Ogg Vorbis / Opus.
pub(super) fn parse_ogg(d: &[u8], tags: &mut Tags) -> bool {
    let mut c = Cursor::new(d);
    let mut serial: Option<u32> = None;
    let mut packets: Vec<Vec<u8>> = Vec::new();
    let mut cur: Vec<u8> = Vec::new();

    'pages: for _ in 0..MAX_PAGES {
        let Some(hdr) = c.take(27) else {
            break;
        };
        if &hdr[..4] != b"OggS" {
            break;
        }
        let page_serial = u32::from_le_bytes([hdr[14], hdr[15], hdr[16], hdr[17]]);
        let nseg = hdr[26] as usize;
        let Some(lacing) = c.take(nseg) else {
            break;
        };
        let payload_len: usize = lacing.iter().map(|&l| l as usize).sum();
        let Some(payload) = c.take(payload_len) else {
            break;
        };
        match serial {
            None => serial = Some(page_serial),
            Some(s) if s != page_serial => continue,
            _ => {}
        }
        let mut off = 0usize;
        for &l in lacing {
            let l = l as usize;
            if cur.len() + l > MAX_PACKET {
                break 'pages;
            }
            cur.extend_from_slice(&payload[off..off + l]);
            off += l;
            if l < 255 {
                packets.push(std::mem::take(&mut cur));
                if packets.len() >= 2 {
                    break 'pages;
                }
            }
        }
    }
    if packets.is_empty() {
        return false;
    }
    let id = &packets[0];
    if id.len() >= 16 && id.starts_with(b"\x01vorbis") {
        tags.container = Container::OggVorbis;
        tags.channels = Some(id[11]);
        let rate = u32::from_le_bytes([id[12], id[13], id[14], id[15]]);
        if rate > 0 {
            tags.sample_rate = Some(rate);
        }
        match packets.get(1) {
            Some(p) if p.starts_with(b"\x03vorbis") => {
                if !parse_comments(&p[7..], tags) {
                    tags.truncated = true;
                }
            }
            _ => tags.truncated = true,
        }
        true
    } else if id.len() >= 19 && id.starts_with(b"OpusHead") {
        tags.container = Container::OggOpus;
        tags.channels = Some(id[9]);
        tags.sample_rate = Some(48_000); // Opus always decodes at 48 kHz; the header field is only the original rate
        match packets.get(1) {
            Some(p) if p.starts_with(b"OpusTags") => {
                if !parse_comments(&p[8..], tags) {
                    tags.truncated = true;
                }
            }
            _ => tags.truncated = true,
        }
        true
    } else {
        false
    }
}
