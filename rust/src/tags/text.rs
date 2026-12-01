//! Text helpers shared by the tag parsers: encodings, numbers, base64, genre table.
#![forbid(unsafe_code)]

use super::MAX_STRING;

/// Truncates to at most `max` bytes at a character boundary.
pub(super) fn cap(mut s: String, max: usize) -> String {
    if s.len() > max {
        let mut cut = max;
        while cut > 0 && !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
    }
    s
}

/// Removes trailing NULs / whitespace and surrounding whitespace, caps the length. Empty results become `None`.
pub(super) fn clean(s: String, max: usize) -> Option<String> {
    let t = s.trim_matches(|c: char| c == '\0' || c.is_whitespace());
    if t.is_empty() {
        None
    } else {
        Some(cap(t.to_string(), max))
    }
}

pub(super) fn clean_default(s: String) -> Option<String> {
    clean(s, MAX_STRING)
}

fn latin1(b: &[u8]) -> String {
    b.iter().map(|&c| c as char).collect()
}

fn utf16(b: &[u8], big_endian: bool) -> String {
    let units = b.chunks_exact(2).map(|p| if big_endian { u16::from_be_bytes([p[0], p[1]]) } else { u16::from_le_bytes([p[0], p[1]]) });
    char::decode_utf16(units).map(|r| r.unwrap_or(char::REPLACEMENT_CHARACTER)).collect()
}

/// ID3v2 text encodings: 0 ISO-8859-1, 1 UTF-16 with BOM, 2 UTF-16BE, 3 UTF-8. Unknown values are read as UTF-8.
pub(super) fn decode(enc: u8, b: &[u8]) -> String {
    match enc {
        0 => latin1(b),
        1 => match b {
            [0xFF, 0xFE, rest @ ..] => utf16(rest, false),
            [0xFE, 0xFF, rest @ ..] => utf16(rest, true),
            _ => utf16(b, false),
        },
        2 => utf16(b, true),
        _ => String::from_utf8_lossy(b).into_owned(),
    }
}

/// Splits at the first terminator of the encoding (one NUL byte, or an aligned NUL pair for UTF-16).
/// Returns `(before, after)`; without a terminator the whole input is `before`.
pub(super) fn split_terminated(enc: u8, b: &[u8]) -> (&[u8], &[u8]) {
    if enc == 1 || enc == 2 {
        let mut i = 0usize;
        while i + 1 < b.len() {
            if b[i] == 0 && b[i + 1] == 0 {
                return (&b[..i], &b[i + 2..]);
            }
            i += 2;
        }
        (b, &[])
    } else {
        match b.iter().position(|&c| c == 0) {
            Some(i) => (&b[..i], &b[i + 1..]),
            None => (b, &[]),
        }
    }
}

/// Decodes a possibly multi-valued text field (values separated by the encoding's terminator) and joins non-empty values with `"; "`.
pub(super) fn decode_multi(enc: u8, mut b: &[u8]) -> Option<String> {
    let mut out = String::new();
    let mut guard = 0usize;
    while !b.is_empty() && guard < 1024 {
        guard += 1;
        let (v, rest) = split_terminated(enc, b);
        let s = decode(enc, v);
        let s = s.trim_matches(|c: char| c == '\0' || c.is_whitespace());
        if !s.is_empty() {
            if !out.is_empty() {
                out.push_str("; ");
            }
            out.push_str(s);
        }
        if rest.len() == b.len() {
            break; // no progress (cannot happen, defensive)
        }
        b = rest;
    }
    clean_default(out)
}

/// `"3/12"` → `(Some(3), Some(12))`; `"3"` → `(Some(3), None)`; garbage → `(None, None)`.
pub(super) fn parse_pair(s: &str) -> (Option<u32>, Option<u32>) {
    let mut it = s.splitn(2, '/');
    let a = it.next().and_then(|x| x.trim().parse::<u32>().ok());
    let b = it.next().and_then(|x| x.trim().parse::<u32>().ok());
    (a, b)
}

/// Year from the first four ASCII digits.
pub(super) fn parse_year(s: &str) -> Option<u32> {
    let t = s.trim().as_bytes();
    if t.len() >= 4 && t[..4].iter().all(|c| c.is_ascii_digit()) {
        let y = t[..4].iter().fold(0u32, |a, &c| a * 10 + (c - b'0') as u32);
        if y > 0 {
            return Some(y);
        }
    }
    None
}

/// Decimal number with an optional `dB` suffix (`"-6.50 dB"`, `"+3.2"`, `"0,5"`). Non-finite values are rejected.
pub(super) fn parse_number(s: &str) -> Option<f64> {
    let lower = s.trim().to_ascii_lowercase();
    let t = lower.strip_suffix("db").unwrap_or(&lower).trim().replace(',', ".");
    t.parse::<f64>().ok().filter(|v| v.is_finite())
}

/// ReplayGain gain value in dB: accepted range ±100 dB.
pub(super) fn parse_gain(s: &str) -> Option<f64> {
    parse_number(s).filter(|g| g.abs() <= 100.0)
}

/// ReplayGain peak value (linear, 0..1000).
pub(super) fn parse_peak(s: &str) -> Option<f64> {
    parse_number(s).filter(|p| (0.0..=1000.0).contains(p))
}

fn b64_val(c: u8) -> Option<u8> {
    match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    }
}

/// Standard / URL-safe base64, whitespace ignored, padding optional. `None` on any other character.
pub(super) fn base64_decode(s: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3 + 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    for &c in s {
        if c.is_ascii_whitespace() {
            continue;
        }
        if c == b'=' {
            break;
        }
        acc = (acc << 6) | b64_val(c)? as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

const GENRES: [&str; 148] = [
    "Blues",
    "Classic Rock",
    "Country",
    "Dance",
    "Disco",
    "Funk",
    "Grunge",
    "Hip-Hop",
    "Jazz",
    "Metal",
    "New Age",
    "Oldies",
    "Other",
    "Pop",
    "R&B",
    "Rap",
    "Reggae",
    "Rock",
    "Techno",
    "Industrial",
    "Alternative",
    "Ska",
    "Death Metal",
    "Pranks",
    "Soundtrack",
    "Euro-Techno",
    "Ambient",
    "Trip-Hop",
    "Vocal",
    "Jazz+Funk",
    "Fusion",
    "Trance",
    "Classical",
    "Instrumental",
    "Acid",
    "House",
    "Game",
    "Sound Clip",
    "Gospel",
    "Noise",
    "Alternative Rock",
    "Bass",
    "Soul",
    "Punk",
    "Space",
    "Meditative",
    "Instrumental Pop",
    "Instrumental Rock",
    "Ethnic",
    "Gothic",
    "Darkwave",
    "Techno-Industrial",
    "Electronic",
    "Pop-Folk",
    "Eurodance",
    "Dream",
    "Southern Rock",
    "Comedy",
    "Cult",
    "Gangsta",
    "Top 40",
    "Christian Rap",
    "Pop/Funk",
    "Jungle",
    "Native American",
    "Cabaret",
    "New Wave",
    "Psychedelic",
    "Rave",
    "Showtunes",
    "Trailer",
    "Lo-Fi",
    "Tribal",
    "Acid Punk",
    "Acid Jazz",
    "Polka",
    "Retro",
    "Musical",
    "Rock & Roll",
    "Hard Rock",
    "Folk",
    "Folk-Rock",
    "National Folk",
    "Swing",
    "Fast Fusion",
    "Bebop",
    "Latin",
    "Revival",
    "Celtic",
    "Bluegrass",
    "Avantgarde",
    "Gothic Rock",
    "Progressive Rock",
    "Psychedelic Rock",
    "Symphonic Rock",
    "Slow Rock",
    "Big Band",
    "Chorus",
    "Easy Listening",
    "Acoustic",
    "Humour",
    "Speech",
    "Chanson",
    "Opera",
    "Chamber Music",
    "Sonata",
    "Symphony",
    "Booty Bass",
    "Primus",
    "Porn Groove",
    "Satire",
    "Slow Jam",
    "Club",
    "Tango",
    "Samba",
    "Folklore",
    "Ballad",
    "Power Ballad",
    "Rhythmic Soul",
    "Freestyle",
    "Duet",
    "Punk Rock",
    "Drum Solo",
    "A Cappella",
    "Euro-House",
    "Dance Hall",
    "Goa",
    "Drum & Bass",
    "Club-House",
    "Hardcore Techno",
    "Terror",
    "Indie",
    "BritPop",
    "", // 133: not reproduced
    "Polsk Punk",
    "Beat",
    "Christian Gangsta Rap",
    "Heavy Metal",
    "Black Metal",
    "Crossover",
    "Contemporary Christian",
    "Christian Rock",
    "Merengue",
    "Salsa",
    "Thrash Metal",
    "Anime",
    "JPop",
    "Synthpop",
];

/// ID3v1 / Winamp genre index → name.
pub(super) fn genre_name(i: usize) -> Option<&'static str> {
    GENRES.get(i).copied().filter(|s| !s.is_empty())
}

/// Resolves `"17"`, `"(17)"` and `"(17)Rock"` forms to a name; other text is returned unchanged.
pub(super) fn resolve_genre(s: &str) -> String {
    let t = s.trim();
    if let Ok(n) = t.parse::<usize>() {
        if let Some(g) = genre_name(n) {
            return g.to_string();
        }
    }
    if let Some(r) = t.strip_prefix('(') {
        if let Some(close) = r.find(')') {
            let rest = r[close + 1..].trim();
            if !rest.is_empty() && !rest.starts_with('(') {
                return rest.to_string();
            }
            if let Ok(n) = r[..close].parse::<usize>() {
                if let Some(g) = genre_name(n) {
                    return g.to_string();
                }
            }
        }
    }
    t.to_string()
}
