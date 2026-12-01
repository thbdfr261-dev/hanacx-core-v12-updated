// HANAC-X — C++ <-> Rust boundary tests.
//
// Build (host):  cargo build --release --manifest-path rust/Cargo.toml
//                g++ -std=c++17 -O2 -Wall -Wextra -Iinclude tests/test_rust_ffi.cpp rust/target/release/libhanacx_rs.a -lpthread -ldl -lm
// Covers: ABI handshake and struct layout, Rust loudness vs the C++ LoudnessMeter, tag parsing through the C ABI (including size
// negotiation), NULL / garbage safety (run under ASan+UBSan), FFT vs Goertzel, STFT round trip and stem separation, album determinism,
// and independent handles used from several threads at once (run under TSan).
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <thread>
#include <vector>
#include "hanacx/dsp/loudness.hpp"
#include "hanacx/rust/hanacx_rs.hpp"
#include "rust_samples.hpp"

static int g_fail = 0, g_checks = 0;
#define CHECK(cond)                                                                      \
    do {                                                                                 \
        ++g_checks;                                                                      \
        if (!(cond)) { ++g_fail; std::printf("  FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } \
    } while (0)
#define CHECK_NEAR(a, b, tol)                                                                                       \
    do {                                                                                                            \
        ++g_checks;                                                                                                 \
        const double va_ = (a), vb_ = (b);                                                                          \
        if (!(std::fabs(va_ - vb_) <= (tol))) { ++g_fail; std::printf("  FAIL %s:%d  %s=%.6f vs %s=%.6f (tol %g)\n", __FILE__, __LINE__, #a, va_, #b, vb_, (double)(tol)); } \
    } while (0)

namespace rs = hanacx::rs;
using namespace rsamples;
static const double kPi = 3.14159265358979323846;

struct Rng {
    uint64_t s;
    explicit Rng(uint64_t seed) : s(seed ? seed : 1) {}
    uint64_t next() { s ^= s >> 12; s ^= s << 25; s ^= s >> 27; return s * 0x2545F4914F6CDD1DULL; }
    double uni() { return (double)(next() >> 11) / 9007199254740992.0; }      // [0,1)
    double sgn() { return uni() * 2.0 - 1.0; }
    size_t below(size_t n) { return n ? (size_t)(next() % n) : 0; }
};

static double dbToLin(double db) { return std::pow(10.0, db / 20.0); }

static std::vector<float> sine(double f, double amp, double fs, double secs, int ch) {
    const size_t n = (size_t)std::llround(fs * secs);
    std::vector<float> v(n * ch);
    for (size_t i = 0; i < n; ++i) { const float x = (float)(amp * std::sin(2.0 * kPi * f * (double)i / fs)); for (int c = 0; c < ch; ++c) v[i * ch + c] = x; }
    return v;
}
static std::vector<float> noiseish(double fs, double secs, double amp, uint64_t seed) {   // stereo, different L/R, slowly varying level
    Rng r(seed);
    const size_t n = (size_t)std::llround(fs * secs);
    std::vector<float> v(n * 2);
    double lp[2] = {0, 0};
    for (size_t i = 0; i < n; ++i) {
        const double t = (double)i / fs, env = 0.55 + 0.45 * std::sin(2.0 * kPi * 0.21 * t);
        for (int c = 0; c < 2; ++c) {
            lp[c] += 0.12 * (r.sgn() - lp[c]);                                    // low-passed noise: music-like tilt
            const double tone = 0.5 * std::sin(2.0 * kPi * (c ? 330.0 : 220.0) * t) + 0.25 * std::sin(2.0 * kPi * (c ? 1450.0 : 990.0) * t);
            v[i * 2 + c] = (float)(amp * env * (3.0 * lp[c] + tone));
        }
    }
    return v;
}

// ---------------------------------------------------------------------------------------------------------------------------
static void testAbi() {
    std::printf("[abi]\n");
    CHECK(rs::abiOk());
    CHECK(hxr_abi_version() == HXR_ABI_VERSION);
    CHECK(std::strlen(hxr_version_string()) >= 5);
    for (int s = 0; s <= 8; ++s) CHECK(std::strlen(rs::statusString(s)) > 0);
    CHECK(sizeof(HxrLoudnessResult) == 64 && sizeof(HxrTagsInfo) == 96);
}

// Rust analyser vs the C++ LoudnessMeter on the same audio. Both use 100 ms blocks; the C++ meter gates with a 0.1 LU histogram, so the
// integrated value may differ by that quantisation. Momentary / short-term maxima are compared at 100 ms hops.
static void compareLoudness(const char* name, const std::vector<float>& pcm, int fs, double tolInt) {
    const size_t frames = pcm.size() / 2, hop = (size_t)std::lround(fs * 0.1);
    hanacx::dsp::LoudnessMeter cpp; cpp.prepare(fs, 2);
    double momMax = -200, stMax = -200;
    for (size_t pos = 0; pos + hop <= frames; pos += hop) {
        cpp.process(&pcm[pos * 2], (int)hop);
        if (cpp.momentaryLufs() > -199) momMax = std::max(momMax, cpp.momentaryLufs());
        if (cpp.shortTermLufs() > -199) stMax = std::max(stMax, cpp.shortTermLufs());
    }
    rs::Loudness r; CHECK(r.open((uint32_t)fs, 2) == HXR_OK);
    Rng rng(99);
    for (size_t pos = 0; pos < frames;) {                     // odd chunk sizes: results must not depend on chunking
        const size_t n = std::min(frames - pos, 1 + rng.below(9000));
        CHECK(r.push(&pcm[pos * 2], n) == HXR_OK);
        pos += n;
    }
    rs::LoudnessResult res; CHECK(r.result(res) == HXR_OK);
    std::printf("  %-22s fs %5d  integrated rust %8.3f cpp %8.3f | momentary max %8.3f / %8.3f | short-term max %8.3f / %8.3f | LRA %.2f | TP %.2f dBTP\n", name, fs,
                res.integrated_lufs, cpp.integratedLufs(), res.momentary_max_lufs, momMax, res.short_term_max_lufs, stMax, res.loudness_range_lu, 20 * std::log10(res.true_peak));
    CHECK_NEAR(res.integrated_lufs, cpp.integratedLufs(), tolInt);
    CHECK_NEAR(res.momentary_max_lufs, momMax, 0.02);
    CHECK_NEAR(res.short_term_max_lufs, stMax, 0.02);
    float sp = 0; for (float x : pcm) sp = std::max(sp, std::fabs(x));
    CHECK_NEAR(res.sample_peak, sp, 1e-6);
    CHECK(res.true_peak >= res.sample_peak && res.true_peak <= res.sample_peak * 1.5);
    double gain = 0; CHECK(rs::replayGainDb(res, &gain)); CHECK_NEAR(gain, -18.0 - res.integrated_lufs, 1e-12);
}

static void testLoudness() {
    std::printf("[loudness: Rust vs C++ LoudnessMeter]\n");
    compareLoudness("997 Hz -23 dBFS", sine(997, dbToLin(-23), 48000, 20, 2), 48000, 0.05);
    compareLoudness("997 Hz -14 dBFS", sine(997, dbToLin(-14), 44100, 20, 2), 44100, 0.05);
    compareLoudness("music-like", noiseish(48000, 40, 0.18, 5), 48000, 0.1);
    compareLoudness("music-like 44.1k", noiseish(44100, 40, 0.3, 6), 44100, 0.1);
    {   // two-level programme: the gate must drop the quiet half in both implementations
        std::vector<float> a = noiseish(48000, 20, 0.02, 7), b = noiseish(48000, 20, 0.30, 8);
        a.insert(a.end(), b.begin(), b.end());
        compareLoudness("two-level (gating)", a, 48000, 0.1);
    }
    {   // silence and too-short input: -inf, no crash
        std::vector<float> z(48000 * 2 * 2, 0.0f);
        rs::Loudness r; CHECK(r.open(48000, 2) == HXR_OK); CHECK(r.push(z.data(), z.size() / 2) == HXR_OK);
        rs::LoudnessResult res; CHECK(r.result(res) == HXR_OK);
        CHECK(std::isinf(res.integrated_lufs) && res.integrated_lufs < 0);   // blocks are measured but all fall under the -70 LUFS gate
        double g; CHECK(!rs::replayGainDb(res, &g));
    }
    {   // album pooling through merge() equals pooling through hxr_album_loudness
        std::vector<float> a = sine(997, dbToLin(-24), 48000, 12, 2), b = sine(997, dbToLin(-14), 48000, 12, 2);
        rs::Loudness la, lb; la.open(48000, 2); lb.open(48000, 2);
        la.push(a.data(), a.size() / 2); lb.push(b.data(), b.size() / 2);
        CHECK(la.merge(lb) == HXR_OK); CHECK(la.merge(la) == HXR_ERR_BAD_ARG);
        rs::LoudnessResult merged; la.result(merged);
        std::vector<rs::AlbumTrack> t = {{48000, 2, a.size() / 2, a.data()}, {48000, 2, b.size() / 2, b.data()}};
        std::vector<rs::LoudnessResult> per1, per4; rs::LoudnessResult al1, al4;
        CHECK(rs::analyzeAlbum(t, 1, per1, al1) == HXR_OK); CHECK(rs::analyzeAlbum(t, 4, per4, al4) == HXR_OK);
        CHECK(std::memcmp(&al1, &al4, sizeof(al1)) == 0);                       // thread count must not change a single bit
        CHECK(std::memcmp(per1.data(), per4.data(), per1.size() * sizeof(per1[0])) == 0);
        CHECK_NEAR(al1.integrated_lufs, merged.integrated_lufs, 1e-9);
        CHECK(al1.struct_size == sizeof(al1));
    }
    {   // an "old" caller with a smaller struct only receives the leading fields
        std::vector<float> a = sine(997, dbToLin(-20), 48000, 3, 2);
        rs::Loudness l; l.open(48000, 2); l.push(a.data(), a.size() / 2);
        unsigned char buf[96]; std::memset(buf, 0xAB, sizeof(buf));
        const uint32_t small = 24; std::memcpy(buf, &small, 4);
        CHECK(hxr_loudness_result(l.get(), (HxrLoudnessResult*)buf) == HXR_OK);
        uint32_t written; std::memcpy(&written, buf, 4); CHECK(written == 24);
        for (int i = 24; i < 96; ++i) CHECK(buf[i] == 0xAB);
    }
}

// ---------------------------------------------------------------------------------------------------------------------------
static void testTags() {
    std::printf("[tags through the C ABI]\n");
    const std::vector<uint8_t> jpeg = {0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 'J', 'F', 'I', 'F', 0, 1, 2, 3, 4};
    const std::vector<uint8_t> flac = makeFlac(jpeg);
    rs::Tags t; CHECK(t.parse(flac.data(), flac.size()) == HXR_OK);
    rs::TagsInfo info; CHECK(t.info(info) == HXR_OK);
    CHECK(info.container == HXR_CONTAINER_FLAC && info.sample_rate == 44100 && info.channels == 2 && info.bits_per_sample == 16 && info.duration_ms == 10000);
    CHECK(info.track == 3 && info.track_total == 12 && info.year == 2024 && !info.truncated);
    CHECK((info.present & HXR_HAS_RG_TRACK_GAIN) && !(info.present & HXR_HAS_RG_ALBUM_GAIN));
    CHECK_NEAR(info.rg_track_gain_db, -7.25, 1e-12); CHECK_NEAR(info.rg_track_peak, 0.97, 1e-12);
    bool present = false;
    CHECK(t.string(HXR_TAG_TITLE, &present) == "Caf\xC3\xA9 \xE2\x99\xAA" && present);
    CHECK(t.string(HXR_TAG_ARTIST) == "Hana" && t.string(HXR_TAG_LYRICS) == "la\nla");
    CHECK(t.string(HXR_TAG_COMPOSER, &present).empty() && !present);
    rs::Picture pic; CHECK(t.picture(pic) == HXR_OK);
    CHECK(pic.mime == "image/jpeg" && pic.kind == 3 && pic.data == jpeg && info.picture_len == jpeg.size());
    // raw size negotiation
    char tiny[3]; size_t need = 0;
    CHECK(hxr_tags_string(t.get(), HXR_TAG_TITLE, tiny, sizeof(tiny), &need) == HXR_ERR_BUFFER_TOO_SMALL && need == std::strlen("Caf\xC3\xA9 \xE2\x99\xAA") + 1);
    uint8_t small[4]; size_t plen = 0;
    CHECK(hxr_tags_picture(t.get(), small, sizeof(small), &plen, nullptr, 0, nullptr) == HXR_ERR_BUFFER_TOO_SMALL && plen == jpeg.size());
    CHECK(hxr_tags_string(t.get(), 77, nullptr, 0, &need) == HXR_ERR_BAD_ARG);

    const std::vector<uint8_t> id3 = makeId3v24();
    rs::Tags t2; CHECK(t2.parse(id3.data(), id3.size()) == HXR_OK);
    CHECK(t2.string(HXR_TAG_TITLE) == "ID3 Title" && t2.string(HXR_TAG_GENRE) == "Rock" && t2.string(HXR_TAG_ARTIST) == "A\xC2\xB7" "B");
    rs::Picture p2; CHECK(t2.picture(p2) == HXR_OK && p2.mime == "image/png" && p2.data.size() == 300 && p2.data[1] == 7);

    // truncation: every prefix parses or fails cleanly; damaged files keep what was read before the damage
    int ok = 0;
    for (size_t len = 0; len <= flac.size(); ++len) { rs::Tags x; const int st = x.parse(flac.data(), len); CHECK(st == HXR_OK || st == HXR_ERR_TRUNCATED || st == HXR_ERR_UNSUPPORTED); if (st == HXR_OK) ++ok; }
    CHECK(ok > 100);
    rs::Tags cut; CHECK(cut.parse(flac.data(), flac.size() - 90) == HXR_OK);
    rs::TagsInfo ci; cut.info(ci); CHECK(ci.truncated == 1 && cut.string(HXR_TAG_TITLE) == "Caf\xC3\xA9 \xE2\x99\xAA");

    CHECK(t.parse(reinterpret_cast<const uint8_t*>("definitely not audio"), 20) == HXR_ERR_UNSUPPORTED && !t.valid());
}

static void testSafety() {
    std::printf("[NULL / garbage safety]\n");
    HxrLoudness* l = nullptr;
    CHECK(hxr_loudness_new(48000, 2, nullptr) == HXR_ERR_NULL);
    CHECK(hxr_loudness_new(7, 2, &l) == HXR_ERR_BAD_ARG && !l);
    CHECK(hxr_loudness_new(48000, 0, &l) == HXR_ERR_BAD_ARG && !l);
    CHECK(hxr_loudness_push(nullptr, nullptr, 0) == HXR_ERR_NULL);
    CHECK(hxr_loudness_result(nullptr, nullptr) == HXR_ERR_NULL);
    CHECK(hxr_loudness_new(48000, 2, &l) == HXR_OK);
    CHECK(hxr_loudness_push(l, nullptr, 10) == HXR_ERR_NULL);
    CHECK(hxr_loudness_push(l, nullptr, 0) == HXR_OK);
    CHECK(hxr_loudness_push(l, nullptr, (size_t)-1) == HXR_ERR_BAD_ARG);
    CHECK(hxr_loudness_result(l, nullptr) == HXR_ERR_NULL);
    HxrLoudnessResult tiny; std::memset(&tiny, 0, sizeof(tiny)); tiny.struct_size = 4;
    CHECK(hxr_loudness_result(l, &tiny) == HXR_ERR_BAD_ARG);
    hxr_loudness_free(l); hxr_loudness_free(nullptr);
    HxrTags* t = nullptr;
    CHECK(hxr_tags_parse(nullptr, 5, &t) == HXR_ERR_NULL && hxr_tags_parse(nullptr, 0, &t) == HXR_ERR_TRUNCATED && !t);
    CHECK(hxr_tags_info(nullptr, nullptr) == HXR_ERR_NULL);
    size_t n; CHECK(hxr_tags_string(nullptr, 0, nullptr, 0, &n) == HXR_ERR_NULL);
    hxr_tags_free(nullptr);
    HxrRealFft* f = nullptr; HxrStft* s = nullptr;
    CHECK(hxr_rfft_new(1000, &f) == HXR_ERR_BAD_ARG && hxr_rfft_new(0, &f) == HXR_ERR_BAD_ARG && hxr_rfft_new(1u << 30, &f) == HXR_ERR_BAD_ARG);
    CHECK(hxr_stft_new(1000, 100, &s) == HXR_ERR_BAD_ARG && hxr_stft_new(1024, 0, &s) == HXR_ERR_BAD_ARG && hxr_stft_new(1024, 513, &s) == HXR_ERR_BAD_ARG);
    CHECK(hxr_rfft_forward(nullptr, nullptr, nullptr, nullptr) == HXR_ERR_NULL);
    CHECK(hxr_stft_forward(nullptr, nullptr, 0, nullptr, nullptr, 0) == HXR_ERR_NULL);
    CHECK(hxr_soft_masks(nullptr, 10, 2, 2.0f, nullptr) == HXR_ERR_NULL);
    CHECK(hxr_waveform_overview(nullptr, 10, 2, 8, nullptr, nullptr) == HXR_ERR_NULL);
    CHECK(hxr_album_loudness(nullptr, 0, 0, nullptr, nullptr) == HXR_ERR_BAD_ARG);
    hxr_rfft_free(nullptr); hxr_stft_free(nullptr);

    // mutation fuzz of two valid files through the wrapper; the statuses must always be one of the documented codes
    const std::vector<uint8_t> a = makeFlac({0xFF, 0xD8, 0xFF, 1, 2, 3}), b = makeId3v24();
    Rng r(2024); size_t okCount = 0; const int N = 60000;
    for (int i = 0; i < N; ++i) {
        std::vector<uint8_t> v = (i & 1) ? a : b;
        for (int m = 1 + (int)r.below(4); m > 0; --m) {
            switch (r.below(4)) {
                case 0: v[r.below(v.size())] ^= (uint8_t)(1u << r.below(8)); break;
                case 1: v.resize(r.below(v.size() + 1)); if (v.empty()) v.push_back(0); break;
                case 2: { const size_t at = r.below(v.size()); for (size_t k = 0; k < 4 && at + k < v.size(); ++k) v[at + k] = (uint8_t)(r.below(3) == 0 ? 0xFF : r.next()); break; }
                default: v.insert(v.begin() + (long)r.below(v.size() + 1), (uint8_t)r.next()); break;
            }
        }
        rs::Tags x; const int st = x.parse(v.data(), v.size());
        CHECK(st >= HXR_OK && st <= HXR_ERR_PANIC && st != HXR_ERR_PANIC);       // a PANIC status means a bug caught at the boundary
        if (st == HXR_OK) { ++okCount; rs::TagsInfo ti; CHECK(x.info(ti) == HXR_OK); (void)x.string(HXR_TAG_TITLE); (void)x.string(HXR_TAG_LYRICS); rs::Picture p; CHECK(x.picture(p) == HXR_OK); }
    }
    std::printf("  %d mutated files, %zu parsed (the rest rejected cleanly)\n", N, okCount);
    CHECK(okCount > (size_t)N / 10);
}

// ---------------------------------------------------------------------------------------------------------------------------
static void testFft() {
    std::printf("[FFT vs Goertzel, STFT, separation]\n");
    const uint32_t N = 4096; const double fs = 48000.0;
    std::vector<float> x(N);
    for (uint32_t i = 0; i < N; ++i) {
        const double w = 0.5 - 0.5 * std::cos(2.0 * kPi * i / N);
        x[i] = (float)(w * (0.8 * std::sin(2.0 * kPi * 1000.3 * i / fs) + 0.3 * std::sin(2.0 * kPi * 7500.0 * i / fs + 0.4) + 0.01 * std::sin(2.0 * kPi * 123.4 * i)));
    }
    rs::RealFft fft; CHECK(fft.open(N) == HXR_OK);
    std::vector<float> re(fft.bins()), im(fft.bins());
    CHECK(fft.forward(x.data(), re.data(), im.data()) == HXR_OK);
    size_t peak = 0; double pm = 0;
    for (size_t k = 0; k < fft.bins(); ++k) { const double m = std::hypot(re[k], im[k]); if (m > pm) { pm = m; peak = k; } }
    CHECK(peak == (size_t)std::lround(1000.3 / fs * N));
    for (size_t k : {size_t(5), size_t(85), peak, size_t(640), size_t(1000), size_t(2047)}) {      // direct DFT (double) at selected bins
        double sr = 0, si = 0;
        for (uint32_t n = 0; n < N; ++n) { sr += (double)x[n] * std::cos(2.0 * kPi * k * n / N); si -= (double)x[n] * std::sin(2.0 * kPi * k * n / N); }
        CHECK_NEAR(std::hypot(re[k], im[k]), std::hypot(sr, si), 2e-3 + 1e-5 * pm);
    }
    std::vector<float> back(N);
    CHECK(fft.inverse(re.data(), im.data(), back.data()) == HXR_OK);
    double err = 0; for (uint32_t i = 0; i < N; ++i) err = std::max(err, (double)std::fabs(back[i] - x[i]));
    CHECK(err < 1e-5);

    // log-bin folding puts the 1 kHz tone in the right band
    std::vector<float> mags(fft.bins()); for (size_t k = 0; k < mags.size(); ++k) mags[k] = std::hypot(re[k], im[k]);
    std::vector<float> bands; CHECK(rs::spectrumLogBins(mags.data(), mags.size(), 48000, 20.0, 20000.0, bands, 120) == HXR_OK);
    const size_t bp = (size_t)(std::max_element(bands.begin(), bands.end()) - bands.begin());
    CHECK(std::fabs(20.0 * std::pow(1000.0, (bp + 0.5) / 120.0) / 1000.3 - 1.0) < 0.07);
    CHECK(rs::spectrumLogBins(mags.data(), mags.size(), 48000, 20.0, 30000.0, bands, 120) == HXR_ERR_BAD_ARG);

    // waveform overview of a ramp
    std::vector<float> ramp(1000); for (int i = 0; i < 1000; ++i) ramp[i] = (float)i / 1000.0f;
    rs::Overview ov; CHECK(rs::waveformOverview(ramp.data(), ramp.size(), 1, 10, ov) == HXR_OK);
    CHECK_NEAR(ov.min[3], 0.3, 1e-6); CHECK_NEAR(ov.max[3], 0.399, 1e-6);

    // STFT + oracle separation of two synthetic sources
    const size_t len = 44100 * 2; std::vector<float> a(len), b(len), mix(len);
    for (size_t i = 0; i < len; ++i) {
        const double t = (double)i / 44100.0;
        a[i] = (float)(0.4 * std::sin(2 * kPi * 220 * t) + 0.2 * std::sin(2 * kPi * 440 * t));
        b[i] = (float)((0.6 + 0.4 * std::sin(2 * kPi * 3 * t)) * (0.3 * std::sin(2 * kPi * 3000 * t) + 0.2 * std::sin(2 * kPi * 5200 * t)));
        mix[i] = a[i] + b[i];
    }
    rs::Stft st; CHECK(st.open(2048, 512) == HXR_OK);
    std::vector<float> ar, ai, br, bi, mr, mi; size_t frames = 0;
    CHECK(st.forward(a.data(), len, ar, ai, &frames) == HXR_OK); CHECK(st.forward(b.data(), len, br, bi) == HXR_OK); CHECK(st.forward(mix.data(), len, mr, mi) == HXR_OK);
    std::vector<float> est(ar.size() * 2);
    for (size_t i = 0; i < ar.size(); ++i) { est[i] = std::hypot(ar[i], ai[i]); est[ar.size() + i] = std::hypot(br[i], bi[i]); }
    std::vector<float> stems; CHECK(st.separate(mix.data(), len, est, 2, 2.0f, stems) == HXR_OK);
    auto sisdr = [](const float* ref, const float* e, size_t n) {
        double rr = 0, er = 0; for (size_t i = 0; i < n; ++i) { rr += (double)ref[i] * ref[i]; er += (double)e[i] * ref[i]; }
        const double al = er / rr; double tt = 0, nn = 0; for (size_t i = 0; i < n; ++i) { const double tg = al * ref[i], d = e[i] - tg; tt += tg * tg; nn += d * d; }
        return 10.0 * std::log10(tt / std::max(nn, 1e-30));
    };
    const double sa = sisdr(a.data(), &stems[0], len), sb = sisdr(b.data(), &stems[len], len);
    std::vector<float> sum(len); for (size_t i = 0; i < len; ++i) sum[i] = stems[i] + stems[len + i];
    const double sm = sisdr(mix.data(), sum.data(), len);
    std::printf("  oracle separation SI-SDR: stem A %.1f dB, stem B %.1f dB; stems-sum vs mixture %.1f dB\n", sa, sb, sm);
    CHECK(sa > 30 && sb > 30 && sm > 100);
    std::vector<float> rt; CHECK(st.inverse(mr, mi, frames, len, rt) == HXR_OK); CHECK(sisdr(mix.data(), rt.data(), len) > 100);
    std::vector<float> bad(est.begin(), est.end() - 1);
    CHECK(st.separate(mix.data(), len, bad, 2, 2.0f, stems) == HXR_ERR_BAD_ARG);

    std::vector<float> masks(est.size()); CHECK(hxr_soft_masks(est.data(), est.size(), 2, 2.0f, masks.data()) == HXR_OK);
    for (size_t i = 0; i < ar.size(); i += 97) CHECK_NEAR(masks[i] + masks[ar.size() + i], 1.0, 1e-5);
}

static void testThreads() {
    std::printf("[independent handles on several threads]\n");
    const std::vector<float> pcm = noiseish(48000, 6, 0.2, 77);
    const std::vector<uint8_t> flac = makeFlac({0xFF, 0xD8, 0xFF, 9, 9});
    std::vector<double> integrated(4, 0.0); std::vector<int> bad(4, 0);
    std::vector<std::thread> ts;
    for (int k = 0; k < 4; ++k) ts.emplace_back([&, k] {
        for (int it = 0; it < 40; ++it) {
            rs::Loudness l; if (l.open(48000, 2) != HXR_OK) { ++bad[k]; continue; }
            l.push(pcm.data(), pcm.size() / 2);
            rs::LoudnessResult r; l.result(r); integrated[k] = r.integrated_lufs;
            rs::Tags t; if (t.parse(flac.data(), flac.size()) != HXR_OK || t.string(HXR_TAG_ARTIST) != "Hana") ++bad[k];
            rs::Stft s; std::vector<float> re, im; size_t fr = 0; if (s.open(1024, 256) != HXR_OK || s.forward(pcm.data(), 8000, re, im, &fr) != HXR_OK) ++bad[k];
        }
    });
    for (auto& t : ts) t.join();
    for (int k = 0; k < 4; ++k) { CHECK(bad[k] == 0); CHECK(integrated[k] == integrated[0]); }
}

int main() {
    testAbi();
    testLoudness();
    testTags();
    testSafety();
    testFft();
    testThreads();
    std::printf("\n%s: %d checks, %d failed\n", g_fail ? "FAILED" : "ALL PASSED", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
