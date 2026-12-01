//! Tests for the tag parsers: valid files of every container, damaged files, and deterministic fuzzing.
use super::*;
use crate::testutil::Rng;

// ---------------------------------------------------------------- builders

fn be32(n: u32) -> [u8; 4] {
    n.to_be_bytes()
}
fn le32(n: u32) -> [u8; 4] {
    n.to_le_bytes()
}
fn synchsafe(n: usize) -> [u8; 4] {
    [((n >> 21) & 0x7F) as u8, ((n >> 14) & 0x7F) as u8, ((n >> 7) & 0x7F) as u8, (n & 0x7F) as u8]
}
fn utf16le_bom(s: &str) -> Vec<u8> {
    let mut v = vec![0xFF, 0xFE];
    for u in s.encode_utf16() {
        v.extend_from_slice(&u.to_le_bytes());
    }
    v
}
fn text_body(enc: u8, s: &str) -> Vec<u8> {
    let mut v = vec![enc];
    match enc {
        0 => v.extend(s.chars().map(|c| c as u32 as u8)),
        1 => v.extend(utf16le_bom(s)),
        _ => v.extend_from_slice(s.as_bytes()),
    }
    v
}

fn id3_frame(major: u8, id: &str, flags: [u8; 2], data: &[u8]) -> Vec<u8> {
    let mut v = id.as_bytes().to_vec();
    match major {
        2 => v.extend_from_slice(&be32(data.len() as u32)[1..]),
        3 => {
            v.extend_from_slice(&be32(data.len() as u32));
            v.extend_from_slice(&flags);
        }
        _ => {
            v.extend_from_slice(&synchsafe(data.len()));
            v.extend_from_slice(&flags);
        }
    }
    v.extend_from_slice(data);
    v
}
fn id3_tag(major: u8, flags: u8, body: &[u8]) -> Vec<u8> {
    let mut v = b"ID3".to_vec();
    v.extend_from_slice(&[major, 0, flags]);
    v.extend_from_slice(&synchsafe(body.len()));
    v.extend_from_slice(body);
    v
}
fn unsync_encode(b: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    for &x in b {
        v.push(x);
        if x == 0xFF {
            v.push(0);
        }
    }
    v
}

const JPEG: [u8; 12] = [0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, b'J', b'F', b'I', b'F', 0, 1];

fn apic(enc: u8, mime: &str, kind: u8, data: &[u8]) -> Vec<u8> {
    let mut v = vec![enc];
    v.extend_from_slice(mime.as_bytes());
    v.push(0);
    v.push(kind);
    v.extend_from_slice(b"cover\0");
    v.extend_from_slice(data);
    v
}

fn id3v24_sample() -> Vec<u8> {
    let mut body = Vec::new();
    body.extend(id3_frame(4, "TIT2", [0, 0], &text_body(3, "Hello \u{2014} \u{4e16}\u{754c}")));
    body.extend(id3_frame(4, "TPE1", [0, 0], &text_body(3, "A\0B")));
    body.extend(id3_frame(4, "TALB", [0, 0], &text_body(3, "Album")));
    body.extend(id3_frame(4, "TCON", [0, 0], &text_body(3, "(17)")));
    body.extend(id3_frame(4, "TRCK", [0, 0], &text_body(3, "3/12")));
    body.extend(id3_frame(4, "TPOS", [0, 0], &text_body(3, "1/2")));
    body.extend(id3_frame(4, "TDRC", [0, 0], &text_body(3, "2019-05-03")));
    let mut txxx = vec![3u8];
    txxx.extend_from_slice(b"REPLAYGAIN_TRACK_GAIN\0-6.50 dB");
    body.extend(id3_frame(4, "TXXX", [0, 0], &txxx));
    let mut peak = vec![3u8];
    peak.extend_from_slice(b"replaygain_track_peak\x000.987654");
    body.extend(id3_frame(4, "TXXX", [0, 0], &peak));
    let mut uslt = vec![3u8];
    uslt.extend_from_slice(b"eng");
    uslt.extend_from_slice(b"d\0line1\nline2");
    body.extend(id3_frame(4, "USLT", [0, 0], &uslt));
    body.extend(id3_frame(4, "APIC", [0, 0], &apic(0, "image/jpeg", 3, &JPEG)));
    body.extend(vec![0u8; 40]); // padding
    id3_tag(4, 0, &body)
}

fn id3v23_sample() -> Vec<u8> {
    let mut body = Vec::new();
    body.extend([0, 0, 0, 6, 0, 0, 0, 0, 0, 0]); // extended header: size 6, flags, padding size
    body.extend(id3_frame(3, "TIT2", [0, 0], &text_body(1, "T\u{ee}tle \u{1f3b5}")));
    body.extend(id3_frame(3, "TPE1", [0, 0], &text_body(0, "Caf\u{e9}")));
    body.extend(id3_frame(3, "TYER", [0, 0], &text_body(0, "1999")));
    body.extend(id3_frame(3, "TCON", [0, 0], &text_body(0, "(13)Pop")));
    body.extend(id3_frame(3, "APIC", [0, 0], &apic(0, "image/jpeg", 0, &JPEG)));
    body.extend(id3_frame(3, "APIC", [0, 0], &apic(0, "image/png", 3, b"\x89PNG-front")));
    id3_tag(3, 0x80 | 0x40, &unsync_encode(&body))
}

fn id3v22_sample() -> Vec<u8> {
    let mut body = Vec::new();
    body.extend(id3_frame(2, "TT2", [0, 0], &text_body(0, "Old Title")));
    body.extend(id3_frame(2, "TP1", [0, 0], &text_body(0, "Old Artist")));
    body.extend(id3_frame(2, "TRK", [0, 0], &text_body(0, "7/9")));
    let mut pic = vec![0u8];
    pic.extend_from_slice(b"JPG");
    pic.push(3);
    pic.extend_from_slice(b"\0");
    pic.extend_from_slice(&JPEG);
    body.extend(id3_frame(2, "PIC", [0, 0], &pic));
    id3_tag(2, 0, &body)
}

fn id3v1_block() -> Vec<u8> {
    let mut b = vec![0u8; 128];
    b[..3].copy_from_slice(b"TAG");
    b[3..8].copy_from_slice(b"Title");
    b[33..39].copy_from_slice(b"Artist");
    b[63..68].copy_from_slice(b"Album");
    b[93..97].copy_from_slice(b"2001");
    b[125] = 0;
    b[126] = 5;
    b[127] = 17;
    b
}

fn comment_block(items: &[&str]) -> Vec<u8> {
    let vendor = b"hanacx-test";
    let mut v = le32(vendor.len() as u32).to_vec();
    v.extend_from_slice(vendor);
    v.extend_from_slice(&le32(items.len() as u32));
    for it in items {
        v.extend_from_slice(&le32(it.len() as u32));
        v.extend_from_slice(it.as_bytes());
    }
    v
}

fn flac_picture_body(kind: u32, mime: &str, data: &[u8]) -> Vec<u8> {
    let mut v = be32(kind).to_vec();
    v.extend_from_slice(&be32(mime.len() as u32));
    v.extend_from_slice(mime.as_bytes());
    v.extend_from_slice(&be32(0)); // description
    v.extend_from_slice(&[0u8; 16]);
    v.extend_from_slice(&be32(data.len() as u32));
    v.extend_from_slice(data);
    v
}

fn flac_block(ty: u8, last: bool, body: &[u8]) -> Vec<u8> {
    let mut v = vec![ty | if last { 0x80 } else { 0 }];
    v.extend_from_slice(&be32(body.len() as u32)[1..]);
    v.extend_from_slice(body);
    v
}

fn flac_sample() -> Vec<u8> {
    let mut si = vec![0x10, 0, 0x10, 0, 0, 0, 0, 0, 0, 0];
    let packed: u64 = (44_100u64 << 44) | (1u64 << 41) | (15u64 << 36) | 441_000u64;
    si.extend_from_slice(&packed.to_be_bytes());
    si.extend_from_slice(&[0u8; 16]);
    assert_eq!(si.len(), 34);
    let mut f = b"fLaC".to_vec();
    f.extend(flac_block(0, false, &si));
    f.extend(flac_block(
        4,
        false,
        &comment_block(&[
            "TITLE=Flac Title",
            "ARTIST=One",
            "artist=Two",
            "TRACKNUMBER=4/10",
            "DISCNUMBER=1",
            "DATE=2020-02-02",
            "REPLAYGAIN_ALBUM_GAIN=+2.5 dB",
            "REPLAYGAIN_ALBUM_PEAK=0.5",
            "LYRICS=la la",
        ]),
    ));
    f.extend(flac_block(6, true, &flac_picture_body(3, "image/jpeg", &JPEG)));
    f.extend_from_slice(&[0xFF, 0xF8, 0x00, 0x00]); // start of audio
    f
}

fn lacing(len: usize) -> Vec<u8> {
    let mut v = vec![255u8; len / 255];
    v.push((len % 255) as u8);
    v
}

fn ogg_page(serial: u32, seq: u32, htype: u8, lace: &[u8], payload: &[u8]) -> Vec<u8> {
    let mut v = b"OggS".to_vec();
    v.push(0);
    v.push(htype);
    v.extend_from_slice(&[0u8; 8]);
    v.extend_from_slice(&le32(serial));
    v.extend_from_slice(&le32(seq));
    v.extend_from_slice(&[0u8; 4]);
    v.push(lace.len() as u8);
    v.extend_from_slice(lace);
    v.extend_from_slice(payload);
    v
}

fn picture_comment_b64() -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let raw = flac_picture_body(3, "image/png", b"\x89PNG-ogg-cover");
    let mut out = String::new();
    for ch in raw.chunks(3) {
        let n = (ch[0] as u32) << 16 | (*ch.get(1).unwrap_or(&0) as u32) << 8 | *ch.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= ch.len() {
                out.push(A[((n >> (18 - 6 * i)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn ogg_vorbis_sample() -> Vec<u8> {
    let mut id = b"\x01vorbis".to_vec();
    id.extend_from_slice(&le32(0));
    id.push(2);
    id.extend_from_slice(&le32(44_100));
    id.extend_from_slice(&[0u8; 12]);
    id.extend_from_slice(&[0xB8, 1]);
    let long = "x".repeat(700);
    let long_title = format!("TITLE=Ogg {long}");
    let mut p1 = b"\x03vorbis".to_vec();
    p1.extend(comment_block(&[&long_title, "ARTIST=Ogg Artist", "REPLAYGAIN_TRACK_GAIN=-3.20 dB"]));
    p1.push(1); // framing bit
    let mut f = ogg_page(7, 0, 2, &lacing(id.len()), &id);
    // comment packet split over two pages: first 510 bytes (lacing 255,255 = unfinished), rest on a continuation page
    f.extend(ogg_page(7, 1, 0, &[255, 255], &p1[..510]));
    f.extend(ogg_page(7, 2, 1, &lacing(p1.len() - 510), &p1[510..]));
    f.extend(ogg_page(7, 3, 0, &lacing(10), &[0u8; 10]));
    f
}

fn ogg_opus_sample() -> Vec<u8> {
    let mut head = b"OpusHead".to_vec();
    head.extend_from_slice(&[1, 2, 0x38, 0x01]);
    head.extend_from_slice(&le32(44_100));
    head.extend_from_slice(&[0, 0, 0]);
    let pic = format!("METADATA_BLOCK_PICTURE={}", picture_comment_b64());
    let mut tags = b"OpusTags".to_vec();
    tags.extend(comment_block(&["TITLE=Opus Title", "R128_TRACK_GAIN=-1280", &pic]));
    let mut f = ogg_page(9, 0, 2, &lacing(head.len()), &head);
    f.extend(ogg_page(9, 1, 0, &lacing(tags.len()), &tags));
    f
}

fn atom(name: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut v = be32(8 + body.len() as u32).to_vec();
    v.extend_from_slice(name);
    v.extend_from_slice(body);
    v
}
fn data_atom(kind: u32, payload: &[u8]) -> Vec<u8> {
    let mut b = be32(kind).to_vec();
    b.extend_from_slice(&[0u8; 4]);
    b.extend_from_slice(payload);
    atom(b"data", &b)
}

fn mp4_sample() -> Vec<u8> {
    let mut mvhd = vec![0u8; 100];
    mvhd[12..16].copy_from_slice(&be32(1000));
    mvhd[16..20].copy_from_slice(&be32(215_500));
    let mut ilst = Vec::new();
    ilst.extend(atom(b"\xa9nam", &data_atom(1, "M4A Title".as_bytes())));
    ilst.extend(atom(b"\xa9ART", &data_atom(1, b"M4A Artist")));
    ilst.extend(atom(b"aART", &data_atom(1, b"Album Artist")));
    ilst.extend(atom(b"\xa9day", &data_atom(1, b"2015-01-01")));
    ilst.extend(atom(b"gnre", &data_atom(0, &[0, 18]))); // 18 -> index 17 -> Rock
    ilst.extend(atom(b"trkn", &data_atom(0, &[0, 0, 0, 2, 0, 11, 0, 0])));
    ilst.extend(atom(b"disk", &data_atom(0, &[0, 0, 0, 1, 0, 2])));
    ilst.extend(atom(b"covr", &data_atom(13, &JPEG)));
    let mut ff = atom(b"mean", &[&[0u8; 4][..], b"com.apple.iTunes"].concat());
    ff.extend(atom(b"name", &[&[0u8; 4][..], b"REPLAYGAIN_TRACK_GAIN"].concat()));
    ff.extend(data_atom(1, b"-7.25 dB"));
    ilst.extend(atom(b"----", &ff));
    let meta = atom(b"meta", &[&[0u8; 4][..], &atom(b"ilst", &ilst)].concat());
    let udta = atom(b"udta", &meta);
    let moov = atom(b"moov", &[atom(b"mvhd", &mvhd), udta].concat());
    let mut f = atom(b"ftyp", b"M4A \0\0\0\0M4A mp42isom");
    f.extend(atom(b"mdat", &[0u8; 64]));
    f.extend(moov); // moov after mdat, as written by many encoders
    f
}

fn samples() -> Vec<(&'static str, Vec<u8>)> {
    let mut with_v1 = id3v24_sample();
    with_v1.extend_from_slice(&[0xFF, 0xFB, 0x90, 0x00]);
    with_v1.extend(vec![0u8; 300]);
    with_v1.extend(id3v1_block());
    let mut id3_then_flac = id3v24_sample();
    id3_then_flac.extend(flac_sample());
    vec![
        ("id3v24", id3v24_sample()),
        ("id3v23", id3v23_sample()),
        ("id3v22", id3v22_sample()),
        ("id3v24+v1", with_v1),
        ("id3+flac", id3_then_flac),
        ("flac", flac_sample()),
        ("ogg-vorbis", ogg_vorbis_sample()),
        ("ogg-opus", ogg_opus_sample()),
        ("mp4", mp4_sample()),
    ]
}

// ---------------------------------------------------------------- valid files

#[test]
fn id3v24_full() {
    let t = parse(&id3v24_sample()).unwrap();
    assert_eq!(t.container, Container::Id3v2);
    assert_eq!(t.title.as_deref(), Some("Hello \u{2014} \u{4e16}\u{754c}"));
    assert_eq!(t.artist.as_deref(), Some("A; B"));
    assert_eq!(t.album.as_deref(), Some("Album"));
    assert_eq!(t.genre.as_deref(), Some("Rock"));
    assert_eq!((t.track, t.track_total, t.disc, t.disc_total), (Some(3), Some(12), Some(1), Some(2)));
    assert_eq!(t.date.as_deref(), Some("2019-05-03"));
    assert_eq!(t.year, Some(2019));
    assert_eq!(t.replaygain_track_gain_db, Some(-6.5));
    assert_eq!(t.replaygain_track_peak, Some(0.987654));
    assert_eq!(t.lyrics.as_deref(), Some("line1\nline2"));
    let p = t.picture.unwrap();
    assert_eq!((p.mime.as_str(), p.kind, p.data.as_slice()), ("image/jpeg", 3, &JPEG[..]));
    assert!(!t.truncated);
}

#[test]
fn id3v23_unsync_extended_header_utf16_and_cover_choice() {
    let t = parse(&id3v23_sample()).unwrap();
    assert_eq!(t.title.as_deref(), Some("T\u{ee}tle \u{1f3b5}"));
    assert_eq!(t.artist.as_deref(), Some("Caf\u{e9}"));
    assert_eq!(t.year, Some(1999));
    assert_eq!(t.genre.as_deref(), Some("Pop"));
    let p = t.picture.unwrap();
    assert_eq!(p.kind, 3, "the front cover wins over an earlier 'other' picture");
    assert_eq!(p.mime, "image/png");
    assert_eq!(p.data, b"\x89PNG-front");
}

#[test]
fn id3v22_frames() {
    let t = parse(&id3v22_sample()).unwrap();
    assert_eq!(t.title.as_deref(), Some("Old Title"));
    assert_eq!(t.artist.as_deref(), Some("Old Artist"));
    assert_eq!((t.track, t.track_total), (Some(7), Some(9)));
    let p = t.picture.unwrap();
    assert_eq!((p.mime.as_str(), p.data.as_slice()), ("image/jpeg", &JPEG[..]));
}

#[test]
fn id3v1_footer_fills_gaps_but_v2_wins() {
    let all = samples();
    let t = parse(&all.iter().find(|(n, _)| *n == "id3v24+v1").unwrap().1).unwrap();
    assert_eq!(t.title.as_deref(), Some("Hello \u{2014} \u{4e16}\u{754c}"));
    // the v1 block alone
    let mut only = vec![0u8; 200];
    only.extend(id3v1_block());
    let t = parse(&only).unwrap();
    assert_eq!(t.container, Container::Id3v1);
    assert_eq!((t.title.as_deref(), t.artist.as_deref(), t.album.as_deref()), (Some("Title"), Some("Artist"), Some("Album")));
    assert_eq!((t.year, t.track, t.genre.as_deref()), (Some(2001), Some(5), Some("Rock")));
}

#[test]
fn flac_blocks() {
    let t = parse(&flac_sample()).unwrap();
    assert_eq!(t.container, Container::Flac);
    assert_eq!((t.sample_rate, t.channels, t.bits_per_sample, t.duration_ms), (Some(44_100), Some(2), Some(16), Some(10_000)));
    assert_eq!(t.title.as_deref(), Some("Flac Title"));
    assert_eq!(t.artist.as_deref(), Some("One; Two"));
    assert_eq!((t.track, t.track_total, t.disc), (Some(4), Some(10), Some(1)));
    assert_eq!(t.year, Some(2020));
    assert_eq!(t.replaygain_album_gain_db, Some(2.5));
    assert_eq!(t.replaygain_album_peak, Some(0.5));
    assert_eq!(t.lyrics.as_deref(), Some("la la"));
    assert_eq!(t.picture.unwrap().data, JPEG);
}

#[test]
fn flac_with_id3_prefix_prefers_flac_fields() {
    let all = samples();
    let t = parse(&all.iter().find(|(n, _)| *n == "id3+flac").unwrap().1).unwrap();
    assert_eq!(t.container, Container::Flac);
    assert_eq!(t.title.as_deref(), Some("Flac Title"));
    assert_eq!(t.album.as_deref(), Some("Album"), "gap filled from the ID3v2 prefix");
    assert_eq!(t.sample_rate, Some(44_100));
}

#[test]
fn ogg_vorbis_with_comment_packet_split_over_pages() {
    let t = parse(&ogg_vorbis_sample()).unwrap();
    assert_eq!(t.container, Container::OggVorbis);
    assert_eq!((t.sample_rate, t.channels), (Some(44_100), Some(2)));
    let title = t.title.unwrap();
    assert!(title.starts_with("Ogg xxx") && title.len() == 4 + 700);
    assert_eq!(t.artist.as_deref(), Some("Ogg Artist"));
    assert_eq!(t.replaygain_track_gain_db, Some(-3.2));
    assert!(!t.truncated);
}

#[test]
fn ogg_opus_with_picture_and_r128_gain() {
    let t = parse(&ogg_opus_sample()).unwrap();
    assert_eq!(t.container, Container::OggOpus);
    assert_eq!(t.sample_rate, Some(48_000));
    assert_eq!(t.title.as_deref(), Some("Opus Title"));
    assert_eq!(t.replaygain_track_gain_db, Some(-1280.0 / 256.0 + 5.0));
    let p = t.picture.unwrap();
    assert_eq!((p.mime.as_str(), p.kind, p.data.as_slice()), ("image/png", 3, &b"\x89PNG-ogg-cover"[..]));
}

#[test]
fn mp4_ilst_and_duration() {
    let t = parse(&mp4_sample()).unwrap();
    assert_eq!(t.container, Container::Mp4);
    assert_eq!(t.title.as_deref(), Some("M4A Title"));
    assert_eq!(t.artist.as_deref(), Some("M4A Artist"));
    assert_eq!(t.album_artist.as_deref(), Some("Album Artist"));
    assert_eq!(t.year, Some(2015));
    assert_eq!(t.genre.as_deref(), Some("Rock"));
    assert_eq!((t.track, t.track_total, t.disc, t.disc_total), (Some(2), Some(11), Some(1), Some(2)));
    assert_eq!(t.duration_ms, Some(215_500));
    assert_eq!(t.replaygain_track_gain_db, Some(-7.25));
    assert_eq!(t.picture.unwrap().mime, "image/jpeg");
    assert!(!t.truncated);
}

#[test]
fn bare_vorbis_comment_block() {
    let t = parse_vorbis_comment_block(&comment_block(&["TITLE=x", "GENRE=Jazz", "TRACKTOTAL=9"]));
    assert_eq!((t.title.as_deref(), t.genre.as_deref(), t.track_total), (Some("x"), Some("Jazz"), Some(9)));
    assert!(!t.truncated);
    assert!(parse_vorbis_comment_block(&[1, 2, 3]).truncated);
}

#[test]
fn unrecognised_and_tiny_inputs() {
    assert_eq!(parse(b"").unwrap_err(), Error::Truncated);
    assert_eq!(parse(b"ID3").unwrap_err(), Error::Truncated);
    assert_eq!(parse(&[0u8; 5000]).unwrap_err(), Error::Unsupported);
    assert_eq!(parse(b"RIFF....WAVEfmt ").unwrap_err(), Error::Unsupported);
    // ID3 magic with an unsupported major version and an invalid synchsafe size
    assert_eq!(parse(b"ID3\x09\x00\x00\x00\x00\x00\x10 more bytes").unwrap_err(), Error::Unsupported);
    assert_eq!(parse(b"ID3\x04\x00\x00\x80\x00\x00\x10 more bytes").unwrap_err(), Error::Unsupported);
}

#[test]
fn text_helpers() {
    use super::text::*;
    assert_eq!(parse_gain("  -6.50 dB "), Some(-6.5));
    assert_eq!(parse_gain("+3,2dB"), Some(3.2));
    assert_eq!(parse_gain("nan"), None);
    assert_eq!(parse_gain("1e999"), None);
    assert_eq!(parse_gain("500"), None);
    assert_eq!(parse_peak("-0.5"), None);
    assert_eq!(parse_year("2019-05"), Some(2019));
    assert_eq!(parse_year("19"), None);
    assert_eq!(resolve_genre("(17)"), "Rock");
    assert_eq!(resolve_genre("17"), "Rock");
    assert_eq!(resolve_genre("(17)Heavy"), "Heavy");
    assert_eq!(resolve_genre("Trip Hop"), "Trip Hop");
    assert_eq!(resolve_genre("(999)"), "(999)");
    assert_eq!(base64_decode(b"aGVsbG8="), Some(b"hello".to_vec()));
    assert_eq!(base64_decode(b"aGVs\nbG8"), Some(b"hello".to_vec()));
    assert_eq!(base64_decode(b"a$b"), None);
    assert_eq!(decode(1, &[0xFE, 0xFF, 0x00, 0x41]), "A");
    assert_eq!(decode(2, &[0x00, 0x42, 0xD8, 0x00]), "B\u{fffd}", "unpaired surrogate");
    assert_eq!(cap("h\u{e9}llo".to_string(), 2), "h");
}

// ---------------------------------------------------------------- hostile input

fn check_invariants(t: &Tags) {
    for s in [&t.title, &t.artist, &t.album, &t.album_artist, &t.composer, &t.genre, &t.date].into_iter().flatten() {
        assert!(s.len() <= MAX_STRING);
    }
    if let Some(l) = &t.lyrics {
        assert!(l.len() <= MAX_LYRICS);
    }
    if let Some(p) = &t.picture {
        assert!(p.data.len() <= MAX_PICTURE && !p.data.is_empty());
    }
    for g in [t.replaygain_track_gain_db, t.replaygain_album_gain_db] {
        assert!(g.map_or(true, |g| g.is_finite() && g.abs() <= 200.0));
    }
    for p in [t.replaygain_track_peak, t.replaygain_album_peak] {
        assert!(p.map_or(true, |p| p.is_finite() && (0.0..=1000.0).contains(&p)));
    }
}

#[test]
fn every_truncation_and_every_suffix_is_safe() {
    for (name, s) in samples() {
        for len in 0..=s.len() {
            if let Ok(t) = parse(&s[..len]) {
                check_invariants(&t);
            }
            if let Ok(t) = parse(&s[len..]) {
                check_invariants(&t);
            }
        }
        // the full file must still be recognised
        assert!(parse(&s).is_ok(), "{name}");
    }
}

#[test]
fn hostile_length_fields() {
    let big = [0xFFu8, 0xFF, 0xFF, 0xFF];
    // ID3v2.4 frame claiming 2^28 bytes
    let mut f = b"TIT2".to_vec();
    f.extend_from_slice(&[0x7F, 0x7F, 0x7F, 0x7F, 0, 0]);
    f.extend_from_slice(b"\x03abc");
    let t = parse(&id3_tag(4, 0, &f)).unwrap();
    assert!(t.truncated && t.title.is_none());
    // ID3v2.3 frame size 0xFFFFFFFF
    let mut f = b"TIT2".to_vec();
    f.extend_from_slice(&big);
    f.extend_from_slice(&[0, 0, 3, b'a']);
    assert!(parse(&id3_tag(3, 0, &f)).unwrap().truncated);
    // tag size larger than the file
    let mut d = id3v24_sample();
    d[6..10].copy_from_slice(&[0x7F, 0x7F, 0x7F, 0x7F]);
    let t = parse(&d).unwrap();
    assert!(t.truncated);
    assert_eq!(t.title.as_deref(), Some("Hello \u{2014} \u{4e16}\u{754c}"), "frames before the damage survive");
    // extended header claiming more than the tag
    let mut d = id3v23_sample();
    let _ = &mut d;
    assert!(parse(&id3_tag(3, 0x40, &[0xFF, 0xFF, 0xFF, 0xFF, 1, 2, 3])).is_ok());
    // FLAC: block length 0xFFFFFF with nothing behind it
    assert!(parse(b"fLaC\x04\xFF\xFF\xFF").unwrap().truncated);
    // Vorbis comment: absurd vendor length / count
    let mut vc = be32(0).to_vec();
    vc.extend_from_slice(&[0, 0, 0, 0]);
    let mut blk = b"fLaC".to_vec();
    blk.extend(flac_block(4, true, &[0xFF, 0xFF, 0xFF, 0xFF]));
    assert!(parse(&blk).unwrap().truncated);
    let mut cmt = le32(0).to_vec();
    cmt.extend_from_slice(&le32(u32::MAX));
    cmt.extend_from_slice(&le32(3));
    cmt.extend_from_slice(b"A=b");
    let t = parse_vorbis_comment_block(&cmt);
    assert!(t.truncated);
    // MP4: 64-bit atom size of 2^63 and a zero-size atom
    let mut m = atom(b"ftyp", b"M4A \0\0\0\0M4A ");
    m.extend_from_slice(&be32(1));
    m.extend_from_slice(b"moov");
    m.extend_from_slice(&(1u64 << 63).to_be_bytes());
    m.extend_from_slice(&[0u8; 32]);
    assert!(parse(&m).is_ok());
    let mut m = atom(b"ftyp", b"M4A \0\0\0\0M4A ");
    m.extend_from_slice(&be32(0));
    m.extend_from_slice(b"free");
    assert!(parse(&m).unwrap().truncated);
    // an atom whose size is smaller than its own header must stop, not loop
    let mut m = atom(b"ftyp", b"M4A \0\0\0\0M4A ");
    m.extend_from_slice(&be32(3));
    m.extend_from_slice(b"moov");
    assert!(parse(&m).is_ok());
    // Ogg: page claiming 255 segments of 255 bytes with no data
    let mut o = b"OggS\0\x02".to_vec();
    o.extend_from_slice(&[0u8; 20]);
    o.push(255);
    o.extend_from_slice(&[255u8; 255]);
    assert!(parse(&o).is_err());
}

#[test]
fn oversized_pictures_are_skipped_not_allocated() {
    // a FLAC picture block that declares MAX_PICTURE+1 bytes but only carries a few
    let mut body = flac_picture_body(3, "image/png", b"x");
    let n = body.len();
    body[n - 5..n - 1].copy_from_slice(&be32((MAX_PICTURE + 1) as u32));
    let mut f = b"fLaC".to_vec();
    f.extend(flac_block(6, true, &body));
    let t = parse(&f).unwrap();
    assert!(t.picture.is_none());
}

fn mutate(rng: &mut Rng, base: &[u8]) -> Vec<u8> {
    let mut v = base.to_vec();
    for _ in 0..1 + rng.below(4) {
        if v.is_empty() {
            v.push(rng.next_u64() as u8);
        }
        match rng.below(7) {
            0 => {
                for _ in 0..1 + rng.below(8) {
                    let i = rng.below(v.len());
                    v[i] ^= 1 << rng.below(8);
                }
            }
            1 => {
                let n = rng.below(v.len() + 1);
                v.truncate(n);
            }
            2 => {
                let at = rng.below(v.len() + 1);
                let n = 1 + rng.below(16);
                let ins: Vec<u8> = (0..n).map(|_| rng.next_u64() as u8).collect();
                v.splice(at..at, ins);
            }
            3 => {
                let a = rng.below(v.len());
                let b = (a + rng.below(32)).min(v.len());
                v.drain(a..b);
            }
            4 => {
                let i = rng.below(v.len());
                let vals: [u8; 6] = [0x00, 0xFF, 0x7F, 0x80, 0x01, 0xFE];
                for k in 0..4 {
                    if let Some(x) = v.get_mut(i + k) {
                        *x = vals[rng.below(vals.len())];
                    }
                }
            }
            5 => {
                let a = rng.below(v.len());
                let b = (a + 1 + rng.below(64)).min(v.len());
                let chunk = v[a..b].to_vec();
                let at = rng.below(v.len() + 1);
                v.splice(at..at, chunk);
            }
            _ => {
                let i = rng.below(v.len());
                v[i] = rng.next_u64() as u8;
            }
        }
    }
    v
}

#[test]
fn fuzz_mutated_valid_files() {
    let n: usize = if cfg!(debug_assertions) { 30_000 } else { 300_000 };
    let all = samples();
    let mut rng = Rng::new(0x1234_5678_9ABC_DEF1);
    let mut ok = 0usize;
    for i in 0..n {
        let base = &all[i % all.len()].1;
        let m = mutate(&mut rng, base);
        if let Ok(t) = parse(&m) {
            check_invariants(&t);
            ok += 1;
        }
    }
    assert!(ok > n / 10, "fuzz inputs should still mostly parse, got {ok}/{n}");
}

#[test]
fn fuzz_random_bytes_behind_valid_magic() {
    let n: usize = if cfg!(debug_assertions) { 15_000 } else { 120_000 };
    let magics: [&[u8]; 8] = [
        b"ID3\x04\x00\x00\x00\x00\x10\x00",
        b"ID3\x03\x00\x80\x00\x00\x10\x00",
        b"ID3\x02\x00\x00\x00\x00\x10\x00",
        b"ID3\x04\x00\x40\x00\x00\x10\x00",
        b"fLaC",
        b"OggS\0\x02",
        b"\0\0\0\x18ftypM4A \0\0\0\0M4A mp42",
        b"\0\0\0\x20ftypM4A \0\0\0\0",
    ];
    let mut rng = Rng::new(42);
    for i in 0..n {
        let mut v = magics[i % magics.len()].to_vec();
        let len = rng.below(1500);
        for _ in 0..len {
            // bias towards "interesting" bytes so structure parsers go deeper than pure noise would
            let b = match rng.below(4) {
                0 => 0u8,
                1 => 0xFF,
                _ => rng.next_u64() as u8,
            };
            v.push(b);
        }
        if let Ok(t) = parse(&v) {
            check_invariants(&t);
        }
    }
}
