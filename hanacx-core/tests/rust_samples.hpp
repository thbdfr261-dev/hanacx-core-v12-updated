// Shared builders for the Rust-boundary tests: small valid FLAC and ID3v2.4 files.
#pragma once
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace rsamples {

inline void put32be(std::vector<uint8_t>& v, uint32_t x) { v.push_back(x >> 24); v.push_back(x >> 16); v.push_back(x >> 8); v.push_back(x); }
inline void put32le(std::vector<uint8_t>& v, uint32_t x) { v.push_back(x); v.push_back(x >> 8); v.push_back(x >> 16); v.push_back(x >> 24); }
inline void putStr(std::vector<uint8_t>& v, const std::string& s) { v.insert(v.end(), s.begin(), s.end()); }

inline std::vector<uint8_t> makeFlac(const std::vector<uint8_t>& jpeg, const std::string& title = "Caf\xC3\xA9 \xE2\x99\xAA", const std::string& lyrics = "la\nla") {
    std::vector<uint8_t> si = {0x10, 0, 0x10, 0, 0, 0, 0, 0, 0, 0};
    const uint64_t packed = (44100ull << 44) | (1ull << 41) | (15ull << 36) | 441000ull;
    for (int i = 7; i >= 0; --i) si.push_back((uint8_t)(packed >> (8 * i)));
    si.insert(si.end(), 16, 0);
    std::vector<uint8_t> vc; put32le(vc, 4); putStr(vc, "test");
    const std::string titleItem = "TITLE=" + title, lyricsItem = "LYRICS=" + lyrics;
    const char* items[] = {titleItem.c_str(), "ARTIST=Hana", "ALBUM=Core", "TRACKNUMBER=3/12", "DATE=2024-05-06", "REPLAYGAIN_TRACK_GAIN=-7.25 dB", "REPLAYGAIN_TRACK_PEAK=0.97", lyricsItem.c_str()};
    put32le(vc, 8);
    for (const char* it : items) { put32le(vc, (uint32_t)std::strlen(it)); putStr(vc, it); }
    std::vector<uint8_t> pic; put32be(pic, 3); put32be(pic, 10); putStr(pic, "image/jpeg"); put32be(pic, 0);
    for (int i = 0; i < 4; ++i) put32be(pic, 0);
    put32be(pic, (uint32_t)jpeg.size()); pic.insert(pic.end(), jpeg.begin(), jpeg.end());
    std::vector<uint8_t> f; putStr(f, "fLaC");
    auto block = [&](uint8_t type, bool last, const std::vector<uint8_t>& body) { f.push_back(type | (last ? 0x80 : 0)); f.push_back(body.size() >> 16); f.push_back(body.size() >> 8); f.push_back(body.size()); f.insert(f.end(), body.begin(), body.end()); };
    block(0, false, si); block(4, false, vc); block(6, true, pic);
    for (int i = 0; i < 64; ++i) f.push_back((uint8_t)i);
    return f;
}

inline std::vector<uint8_t> makeId3v24() {
    auto frame = [](const char* id, const std::vector<uint8_t>& d) {
        std::vector<uint8_t> f; putStr(f, id);
        f.push_back((d.size() >> 21) & 0x7F); f.push_back((d.size() >> 14) & 0x7F); f.push_back((d.size() >> 7) & 0x7F); f.push_back(d.size() & 0x7F);
        f.push_back(0); f.push_back(0); f.insert(f.end(), d.begin(), d.end()); return f;
    };
    auto text = [](const std::string& s) { std::vector<uint8_t> d = {3}; d.insert(d.end(), s.begin(), s.end()); return d; };
    std::vector<uint8_t> body, apic = {0}; putStr(apic, "image/png"); apic.push_back(0); apic.push_back(3); putStr(apic, "c"); apic.push_back(0);
    for (int i = 0; i < 300; ++i) apic.push_back((uint8_t)(i * 7));
    for (auto& f : {frame("TIT2", text("ID3 Title")), frame("TPE1", text("A\xC2\xB7" "B")), frame("TCON", text("(17)")), frame("TRCK", text("2/9")), frame("APIC", apic)}) body.insert(body.end(), f.begin(), f.end());
    std::vector<uint8_t> t = {'I', 'D', '3', 4, 0, 0, (uint8_t)((body.size() >> 21) & 0x7F), (uint8_t)((body.size() >> 14) & 0x7F), (uint8_t)((body.size() >> 7) & 0x7F), (uint8_t)(body.size() & 0x7F)};
    t.insert(t.end(), body.begin(), body.end());
    return t;
}

}  // namespace rsamples
