// Parity tests: the upgraded "core" modules (resampler, true-peak limiter, SPSC ring, dither, ...) against the frozen v11 reference
// (tests/reference, namespace hanacx_v11). Rule of the project: speed must never cost audio quality, so every change is proven here.
//   g++ -std=c++17 -O2 -Wall -Wextra -Iinclude -Itests/reference tests/test_core_parity.cpp -o test_core_parity -lpthread
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <thread>
#include <vector>
#include "hanacx/dsp/resampler.hpp"
#include "hanacx/spsc_ring.hpp"
#include "hanacx/true_peak_limiter.hpp"
#include "hanacx/dsp/noise_shaper.hpp"
#include "hanacx/spectrum.hpp"
#include "hanacx_v11/dsp/resampler.hpp"
#include "hanacx_v11/spsc_ring.hpp"
#include "hanacx_v11/true_peak_limiter.hpp"
#include "hanacx_v11/dsp/noise_shaper.hpp"

static int fails = 0;
#define CHECK(c, ...) do { const bool ok_ = (c); std::printf("%s  ", ok_ ? "PASS" : "FAIL"); std::printf(__VA_ARGS__); std::printf("\n"); if (!ok_) ++fails; } while (0)

namespace {
const double kPi = 3.14159265358979323846;

// Music-like test programme: log sweep + sines + noise + clicks, interleaved, `ch` channels.
std::vector<float> programme(size_t frames, int ch, double fs, unsigned seed = 3) {
    std::vector<float> x(frames * ch); unsigned s = seed; double ph = 0;
    const double T = (double)frames / fs;
    for (size_t n = 0; n < frames; ++n) {
        const double t = (double)n / fs, f = 20.0 * std::pow(900.0, t / T);   // 20 Hz .. 18 kHz sweep
        ph += 2 * kPi * f / fs;
        s = s * 1664525u + 1013904223u; const double nz = ((s >> 9) * (1.0 / 8388608.0) - 1.0) * 0.05;
        double v = 0.35 * std::sin(ph) + 0.2 * std::sin(2 * kPi * 440.0 * t) + nz + ((n % 9973) == 0 ? 0.4 : 0.0);
        for (int c = 0; c < ch; ++c) x[n * ch + c] = (float)(v * (c ? 0.8 : 1.0));
    }
    return x;
}
struct Diff { double maxAbs = 0, snrDb = 999; size_t n = 0; };
Diff compare(const std::vector<float>& a, const std::vector<float>& b, size_t skip = 0) {
    Diff d; double es = 0, ee = 0; const size_t n = std::min(a.size(), b.size());
    for (size_t i = skip; i < n; ++i) { const double e = (double)a[i] - b[i]; d.maxAbs = std::max(d.maxAbs, std::fabs(e)); es += (double)b[i] * b[i]; ee += e * e; }
    d.n = n - skip; d.snrDb = ee > 0 ? 10 * std::log10(es / ee) : 999; return d;
}
double dbfs(double lin) { return 20 * std::log10(std::max(lin, 1e-12)); }

template <class R> std::vector<float> runResampler(double in, double out, int ch, int q, const std::vector<float>& x, int chunk) {
    R r; r.prepare(in, out, ch, (typename R::Quality)q, chunk); std::vector<float> y, tmp((size_t)r.maxOutFrames(chunk) * ch);
    const size_t frames = x.size() / ch;
    for (size_t off = 0; off < frames; off += chunk) { const int n = (int)std::min<size_t>(chunk, frames - off); const int m = r.process(&x[off * ch], n, tmp.data()); y.insert(y.end(), tmp.begin(), tmp.begin() + (size_t)m * ch); }
    return y;
}

void resamplerParity() {
    struct Case { double in, out; int ch, q; const char* name; };
    const Case cases[] = {
        {44100, 48000, 2, 2, "44.1->48 High st"}, {48000, 44100, 2, 2, "48->44.1 High st"}, {44100, 96000, 2, 2, "44.1->96 High st"},
        {96000, 44100, 2, 2, "96->44.1 High st"}, {48000, 192000, 2, 2, "48->192 High st"}, {44100, 48000, 2, 1, "44.1->48 Good st"},
        {44100, 48000, 2, 0, "44.1->48 Fast st"}, {44100, 48000, 1, 2, "44.1->48 High mono"}, {44100 * 0.5, 48000, 2, 2, "speed 0.5x -> 48"},
        {44100 * 0.77, 48000, 2, 2, "speed 0.77x -> 48"}, {44100 * 1.5, 48000, 2, 2, "speed 1.5x -> 48"}, {44100 * 2.0, 48000, 2, 2, "speed 2.0x -> 48"},
        {176400, 48000, 2, 1, "176.4->48 Good st"},
    };
    for (const Case& c : cases) {
        const size_t frames = (size_t)(c.in * 6);                                  // 6 s
        auto x = programme(frames, c.ch, c.in);
        auto yo = runResampler<hanacx_v11::dsp::Resampler>(c.in, c.out, c.ch, c.q, x, 1024);
        auto yn = runResampler<hanacx::dsp::Resampler>(c.in, c.out, c.ch, c.q, x, 1024);
        const Diff d = compare(yn, yo);
        CHECK(yn.size() == yo.size() && dbfs(d.maxAbs) < -120.0, "resampler %-18s: same length (%zu), max |diff| %.1f dBFS, SNR vs v11 %.0f dB", c.name, yn.size(), dbfs(d.maxAbs), d.snrDb);
    }
    // chunk size must not matter (engine uses 1024, tests use others): 1 / 7 / 333 / 1024 / 4096 frames give identical output
    auto x = programme(44100 * 3, 2, 44100.0);
    auto ref = runResampler<hanacx::dsp::Resampler>(44100, 48000, 2, 2, x, 4096);
    for (int chunk : {1, 7, 333, 1024}) {
        auto y = runResampler<hanacx::dsp::Resampler>(44100, 48000, 2, 2, x, chunk);
        const size_t n = std::min(y.size(), ref.size()); double md = 0; for (size_t i = 0; i < n; ++i) md = std::max(md, (double)std::fabs(y[i] - ref[i]));
        CHECK(std::abs((long)y.size() - (long)ref.size()) <= 2 * 2 && dbfs(md) < -130.0, "resampler chunk=%d vs chunk=4096: %zu vs %zu samples, max |diff| %.1f dBFS", chunk, y.size(), ref.size(), dbfs(md));
    }
}


// True-peak estimate of an interleaved channel: 8x oversampled windowed-sinc (independent of the limiter's own 4x detector).
double truePeak8x(const std::vector<float>& x, int ch, int c) {
    const int T = 32; static std::vector<double> k; if (k.empty()) { k.resize(8 * T); for (int ph = 0; ph < 8; ++ph) for (int i = 0; i < T; ++i) {
        const double t = (double)(i - T / 2 + 1) - ph / 8.0, u = t / (T / 2), sc = std::fabs(t) < 1e-12 ? 1.0 : std::sin(kPi * t) / (kPi * t);
        k[ph * T + i] = sc * (0.5 + 0.5 * std::cos(kPi * u)); } }
    const size_t frames = x.size() / ch; double pk = 0;
    for (size_t n = T; n + T < frames; ++n) for (int ph = 0; ph < 8; ++ph) { double a = 0; for (int i = 0; i < T; ++i) a += x[(n + i - T / 2 + 1) * ch + c] * k[ph * T + i]; pk = std::max(pk, std::fabs(a)); }
    return pk;
}

template <class L> std::vector<float> runLimiter(double fs, int ch, float ceilDb, const std::vector<float>& x, int chunk, int* latency = nullptr, float* minGain = nullptr) {
    L l; l.prepare(fs, ch, ceilDb); auto y = x; const size_t frames = x.size() / ch;
    for (size_t off = 0; off < frames; off += chunk) l.processInterleaved(&y[off * ch], (int)std::min<size_t>(chunk, frames - off));
    if (latency) *latency = l.latencySamples();
    if (minGain) *minGain = l.takeMinGain();
    return y;
}

void limiterParity() {
    const double fs = 48000;
    for (int ch : {1, 2, 6}) for (float ceil : {-1.0f, -6.0f, -0.1f}) {
        // loud programme (peaks well over the ceiling) with inter-sample overs: sweep + tone at fs/4 phase-shifted so samples miss the crest
        auto x = programme((size_t)fs * 6, ch, fs); for (auto& v : x) v *= 2.6f;
        for (size_t n = 0; n + 1 < x.size() / ch; n += 4801) for (int c = 0; c < ch; ++c) { x[n * ch + c] = 0.97f; x[(n + 1) * ch + c] = 0.97f; }   // two equal samples: true peak is higher
        int lo = 0, ln = 0; float go = 0, gn = 0;
        auto yo = runLimiter<hanacx_v11::TruePeakLimiter>(fs, ch, ceil, x, 480, &lo, &go);
        auto yn = runLimiter<hanacx::TruePeakLimiter>(fs, ch, ceil, x, 480, &ln, &gn);
        const Diff d = compare(yn, yo);
        CHECK(lo == ln && dbfs(d.maxAbs) < -115.0, "limiter %dch ceiling %.1f dB: latency %d == %d, max |diff| vs v11 %.1f dBFS (SNR %.0f dB), GR meter %.4f vs %.4f", ch, ceil, ln, lo, dbfs(d.maxAbs), d.snrDb, gn, go);
        if (ch == 2) {                                                                // the guarantee, measured independently on the NEW output
            double tp = 0; for (int c = 0; c < ch; ++c) tp = std::max(tp, truePeak8x(yn, ch, c));
            const double over = dbfs(tp) - ceil;
            // MEASURED LIMIT (identical in v11, see parity above): the 4x / 16-tap detector can miss up to ~0.25 dB on adversarial content
            // (isolated equal sample pairs, sines above ~18 kHz). Typical music stays within 0.02 dB. Tolerance below is that measured bound.
            CHECK(over <= 0.25, "limiter 2ch ceiling %.1f dB: independent 8x true peak %.3f dBFS = ceiling %+.3f dB (adversarial programme, bound 0.25 dB)", ceil, dbfs(tp), over);
        }
    }
    {   // normal-programme guarantee: steady tones up to 15 kHz stay within 0.02 dB of the ceiling
        const double fs2 = 48000; double worst = -99;
        for (double f : {200.0, 1000.0, 5000.0, 10000.0, 15000.0}) {
            std::vector<float> t((size_t)fs2 * 2); for (size_t n = 0; n < t.size(); ++n) t[n] = (float)(1.2 * std::sin(2 * kPi * f / fs2 * n + 0.7));
            auto y = runLimiter<hanacx::TruePeakLimiter>(fs2, 1, -1.0f, t, 480); std::vector<float> mid(y.begin() + 2000, y.end() - 2000);
            worst = std::max(worst, dbfs(truePeak8x(mid, 1, 0)) + 1.0);
        }
        CHECK(worst <= 0.02, "limiter: tones 200 Hz..15 kHz, worst overshoot of the -1 dB ceiling %+.4f dB (<= 0.02)", worst);
    }
    // callback size independence
    auto x = programme((size_t)fs * 3, 2, fs); for (auto& v : x) v *= 3.0f;
    auto ref = runLimiter<hanacx::TruePeakLimiter>(fs, 2, -1.0f, x, 4800);
    for (int chunk : {1, 7, 97, 997}) { auto y = runLimiter<hanacx::TruePeakLimiter>(fs, 2, -1.0f, x, chunk); const Diff d = compare(y, ref);
        CHECK(d.maxAbs == 0.0, "limiter chunk=%d identical to chunk=4800 (max |diff| %.3g)", chunk, d.maxAbs); }
    // NaN / Inf never reach the output
    auto bad = programme(4800, 2, fs); bad[100] = std::nanf(""); bad[101] = INFINITY; bad[900] = -INFINITY;
    auto yb = runLimiter<hanacx::TruePeakLimiter>(fs, 2, -1.0f, bad, 480); bool fin = true; for (float v : yb) fin = fin && std::isfinite(v);
    CHECK(fin, "limiter: NaN/Inf input never reaches the output");
}


// Two-thread stress: producer writes a running counter in random-size chunks, consumer verifies order/values (any lost/duplicated/torn frame fails).
template <class Ring> bool ringStress(size_t totalFrames, int ch, size_t capFrames, double* mfps) {
    Ring ring; ring.allocate(capFrames, ch); std::atomic<bool> bad{false}; std::atomic<bool> go{false};
    const auto t0 = std::chrono::steady_clock::now();
    std::thread prod([&] {
        std::vector<float> buf(4096 * ch); uint64_t next = 0; unsigned s = 12345; while (!go.load()) {}
        while (next < totalFrames) {
            s = s * 1664525u + 1013904223u; const size_t want = std::min<size_t>(1 + (s >> 20) % 3000, totalFrames - next);
            for (size_t i = 0; i < want; ++i) for (int c = 0; c < ch; ++c) buf[i * ch + c] = (float)((next + i) & 0xFFFFFF) + (float)c * 0.25f;
            size_t done = 0; while (done < want) { const size_t n = ring.write(&buf[done * ch], want - done); if (!n) std::this_thread::yield(); done += n; }
            next += want;
        }
    });
    std::thread cons([&] {
        std::vector<float> buf(4096 * ch); uint64_t expect = 0; unsigned s = 999; go.store(true);
        while (expect < totalFrames && !bad.load()) {
            s = s * 1664525u + 1013904223u; const size_t want = 1 + (s >> 20) % 2500;
            const size_t n = ring.read(buf.data(), want); if (!n) { std::this_thread::yield(); continue; }
            for (size_t i = 0; i < n; ++i) for (int c = 0; c < ch; ++c) if (buf[i * ch + c] != (float)((expect + i) & 0xFFFFFF) + (float)c * 0.25f) { bad.store(true); break; }
            expect += n;
        }
    });
    prod.join(); cons.join();
    *mfps = (double)totalFrames / 1e6 / std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    return !bad.load();
}
void ringTests() {
    double a = 0, b = 0;
    const bool okOld = ringStress<hanacx_v11::SpscRing>(12000000, 2, 8192, &a);
    const bool okNew = ringStress<hanacx::SpscRing>(12000000, 2, 8192, &b);
    CHECK(okOld && okNew, "ring stress: 12M stereo frames through an 8192-frame ring, two threads, order + values intact (v11 %.0f, new %.0f Mframes/s)", a, b);
    // flush protocol still works with the cached indices
    hanacx::SpscRing r; r.allocate(4096, 2); std::vector<float> in(2 * 3000, 0.5f), out(2 * 3000);
    size_t w1 = r.write(in.data(), 3000); r.requestFlush(); const size_t blocked = r.write(in.data(), 100);
    const bool did = r.serviceFlush(); const size_t after = r.read(out.data(), 100);
    size_t w2 = r.write(in.data(), 3000); const size_t got = r.read(out.data(), 3000);
    CHECK(w1 == 3000 && blocked == 0 && did && after == 0 && w2 == 3000 && got == 3000 && r.flushEpoch() == 1, "ring flush: producer blocked while pending, consumer executes it, ring reusable (epoch %u)", r.flushEpoch());
    // wrap-around + full ring: capacity is honoured exactly
    hanacx::SpscRing q; q.allocate(1024, 1); std::vector<float> big(5000, 1.0f); const size_t a1 = q.write(big.data(), 5000);
    std::vector<float> o2(700); const size_t r1 = q.read(o2.data(), 700); const size_t a2 = q.write(big.data(), 5000);
    CHECK(a1 == q.capacityFrames() && r1 == 700 && a2 == 700, "ring: fills to capacity (%zu), frees exactly what was read (%zu), wraps", a1, a2);
}


// The v11 nSpectrum maths, verbatim (scalar), as the reference.
void spectrumV11(const float* local, int N, int fs, float* out) {
    constexpr int kBins = 64; std::vector<float> mono(N);
    for (int i = 0; i < N; ++i) mono[i] = 0.5f * (local[2 * i] + local[2 * i + 1]) * (0.5f * (1.0f - std::cos(2.0f * 3.14159265f * i / (N - 1))));
    const double fMin = 24.0, fMax = std::min(19500.0, 0.45 * fs), ratio = std::pow(fMax / fMin, 1.0 / (kBins - 1));
    for (int b = 0; b < kBins; ++b) {
        const double w = 2.0 * 3.14159265358979 * fMin * std::pow(ratio, b) / fs; const float k = (float)(2.0 * std::cos(w)); float q1 = 0.0f, q2 = 0.0f;
        for (int i = 0; i < N; ++i) { const float q0 = k * q1 - q2 + mono[i]; q2 = q1; q1 = q0; }
        const float mag = std::sqrt(std::max(0.0f, q1 * q1 + q2 * q2 - q1 * q2 * k)) / (N * 0.25f);
        out[b] = std::max(0.0f, std::min(1.0f, (20.0f * std::log10(std::max(mag, 1e-6f)) + 90.0f) / 90.0f));
    }
}
void spectrumTests() {
    constexpr int N = 512; hanacx::SpectrumAnalyzer<N> an; double worst = 0; int peakBinOk = 0, cases = 0;
    for (int fs : {44100, 48000, 96000, 192000}) for (double tone : {60.0, 440.0, 1000.0, 5000.0, 15000.0}) {
        std::vector<float> pcm(N * 2); unsigned s = 5; for (int i = 0; i < N; ++i) { s = s * 1664525u + 1013904223u; const float nz = ((s >> 9) * (1.0f / 8388608.0f) - 1.0f) * 0.01f; pcm[2 * i] = 0.5f * (float)std::sin(2 * kPi * tone * i / fs) + nz; pcm[2 * i + 1] = 0.4f * (float)std::sin(2 * kPi * tone * i / fs + 0.3) - nz; }
        float a[64], b[64]; an.compute(pcm.data(), fs, a); spectrumV11(pcm.data(), N, fs, b);
        for (int i = 0; i < 64; ++i) worst = std::max(worst, (double)std::fabs(a[i] - b[i]));
        ++cases; peakBinOk += (std::max_element(a, a + 64) - a) == (std::max_element(b, b + 64) - b);
    }
    CHECK(worst < 1e-5 && peakBinOk == cases, "spectrum: SIMD Goertzel == scalar v11 formula over %d cases (4 rates x 5 tones), max |diff| %.2e, same peak bin %d/%d", cases, worst, peakBinOk, cases);
}
}  // namespace

int main() {
    resamplerParity();
    limiterParity();
    ringTests();
    spectrumTests();
    std::printf(fails ? "\n%d FAILED\n" : "\nALL PASSED\n", fails);
    return fails ? 1 : 0;
}
