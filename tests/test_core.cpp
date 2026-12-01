#include <cstdio>
#include <cmath>
#include <vector>
#include <algorithm>
#include "hanacx/true_peak_limiter.hpp"
#include "hanacx/tpdf_dither.hpp"
#include "hanacx/rate_policy.hpp"
using namespace hanacx;
static int fails = 0;
#define CHECK(c, msg) do { bool ok_=(c); std::printf("%s  %s\n", ok_?"PASS":"FAIL", msg); if(!ok_) ++fails; } while(0)

// independent 8x true-peak meter (longer FIR than the limiter's detector)
static double truePeak(const std::vector<float>& x, size_t from) {
    const double pi = 3.14159265358979323846; const int H = 64; double pk = 0;
    for (size_t k = from; k + H + 1 < x.size(); ++k) for (int ph = 0; ph < 8; ++ph) {
        double acc = 0;
        for (int j = -H + 1; j <= H; ++j) {
            double t = j - ph / 8.0, u = t / H; double s = (t == 0) ? 1 : std::sin(pi * t) / (pi * t);
            double w = 0.35875 + 0.48829 * std::cos(pi * u) + 0.14128 * std::cos(2 * pi * u) + 0.01168 * std::cos(3 * pi * u);
            acc += x[k + j] * s * w;
        }
        pk = std::max(pk, std::fabs(acc));
    }
    return pk;
}
static std::vector<float> runLimiter(std::vector<float> in, float ceilDb, int& lat) {
    TruePeakLimiter lim; lim.prepare(48000, 1, ceilDb); lat = lim.latencySamples();
    lim.processInterleaved(in.data(), (int)in.size()); return in;
}
int main() {
    const double pi = 3.14159265358979323846; const int N = 48000; int lat;
    // 1) inter-sample peak: samples are only +-0.707 but true peak is 1.0 -> a sample-peak limiter would do nothing
    { std::vector<float> x(N); for (int n = 0; n < N; ++n) x[n] = (float)std::sin(2 * pi * n / 4.0 + pi / 4.0);
      double before = truePeak(x, 2000); auto y = runLimiter(x, -1.0f, lat); double after = truePeak(y, 4000);
      std::printf("   fs/4 sine: TP in %.3f dBFS -> out %.3f dBTP\n", 20 * std::log10(before), 20 * std::log10(after));
      CHECK(after <= std::pow(10.0, -0.85 / 20), "ISP sine: true peak <= -1.0 dBTP (+0.15 dB tolerance)");
      CHECK(after >= std::pow(10.0, -1.6 / 20), "ISP sine: not over-limited (> -1.6 dBTP)"); }
    // 2) hot multi-sine, sample peak 1.3
    { std::vector<float> x(N * 2); unsigned s = 12345; double ph[6], fr[6] = {173, 523, 1291, 3011, 7919, 15013};
      for (int i = 0; i < 6; ++i) { s = s * 1664525u + 1013904223u; ph[i] = (s >> 8) * (2 * pi / 16777216.0); }
      for (size_t n = 0; n < x.size(); ++n) { double v = 0; for (int i = 0; i < 6; ++i) v += std::sin(2 * pi * fr[i] * n / 48000.0 + ph[i]); x[n] = (float)v; }
      float mx = 0; for (float v : x) mx = std::max(mx, std::fabs(v)); for (float& v : x) v *= 1.3f / mx;
      auto y = runLimiter(x, -1.0f, lat); double after = truePeak(y, 4000);
      std::printf("   hot multi-sine: out %.3f dBTP\n", 20 * std::log10(after));
      CHECK(after <= std::pow(10.0, -0.85 / 20), "hot signal: true peak <= -1.0 dBTP (+0.15 dB tolerance)"); }
    // 3) transparency below ceiling: bit-identical apart from delay
    { std::vector<float> x(20000); for (size_t n = 0; n < x.size(); ++n) x[n] = 0.1f * (float)std::sin(2 * pi * 1000.0 * n / 48000.0);
      auto y = runLimiter(x, -1.0f, lat); double maxd = 0; for (size_t n = 0; n + lat < x.size(); ++n) maxd = std::max(maxd, (double)std::fabs(y[n + lat] - x[n]));
      CHECK(maxd == 0.0, "below ceiling: output == input delayed (bit-exact)"); }
    // 4) TPDF dither: unbiased for sub-LSB DC, error variance ~ 1/4 LSB^2
    { TpdfDither d; const int M = 400000; double sum = 0, err2 = 0; const float x = 0.3f / 32768.0f;
      for (int i = 0; i < M; ++i) { int q = d.quantize(x, 16); sum += q; err2 += (q - 0.3) * (q - 0.3); }
      double mean = sum / M, var = err2 / M; std::printf("   dither: mean %.4f LSB (want 0.3), err^2 %.4f (want ~0.25+..)\n", mean, var);
      CHECK(std::fabs(mean - 0.3) < 0.01, "TPDF dither keeps sub-LSB DC (mean ~0.3 LSB; plain rounding would give 0)");
      CHECK(d.quantize(2.0f, 16) == 32767 && d.quantize(-2.0f, 16) == -32768, "quantizer clamps full-scale correctly"); }
    // 5) rate policy
    { auto a = pickOutputRate(44100, {48000, 96000, 192000}); CHECK(a.rate == 48000 && !a.exact && a.needsResample, "44.1k file, 48k-family DAC -> resample to 48k (flagged)");
      auto b = pickOutputRate(44100, {44100, 48000, 88200}); CHECK(b.rate == 44100 && b.exact && !b.needsResample, "native rate supported -> exact, no resample");
      auto c = pickOutputRate(44100, {48000, 88200, 96000}); CHECK(c.rate == 88200 && c.integerMultiple, "44.1k file -> prefers integer 2x (88.2k)");
      auto d = pickOutputRate(192000, {44100, 48000}); CHECK(d.rate == 48000 && d.needsResample, "file above DAC max -> best available, flagged"); }
    // 6) chunk-size independence: 1 / 7 / 480-frame blocks must equal one-shot, bit for bit (stereo)
    { const int F = 30000; std::vector<float> a(F * 2); for (int n = 0; n < F; ++n) { a[2*n] = 1.2f * (float)std::sin(2*pi*220.0*n/48000.0) * (n % 9000 < 4500 ? 1.f : 0.3f); a[2*n+1] = 0.9f * (float)std::sin(2*pi*331.0*n/48000.0); }
      auto ref = a; { TruePeakLimiter l; l.prepare(48000, 2); l.processInterleaved(ref.data(), F); }
      bool same = true; for (int chunk : {1, 7, 480}) { auto b = a; TruePeakLimiter l; l.prepare(48000, 2);
        for (int p = 0; p < F; p += chunk) { l.processInterleaved(b.data() + 2 * p, std::min(chunk, F - p)); }
        same = same && (b == ref); }
      CHECK(same, "block size does not change output (1/7/480 frames == one-shot)"); }
    // 7) NaN / Inf input must not poison the output
    { std::vector<float> x(4000, 0.2f); x[1000] = NAN; x[2000] = INFINITY; auto y = runLimiter(x, -1.0f, lat); bool fin = true; for (float v : y) fin = fin && std::isfinite(v);
      CHECK(fin, "NaN/Inf input -> output stays finite");
      TpdfDither d; CHECK(d.quantize(NAN, 16) == 0, "dither: NaN -> 0"); }
    // 8) 6 channels, linked detection: ISP on one channel is limited
    { const int F = 24000, C = 6; std::vector<float> x(F * C, 0.0f); for (int n = 0; n < F; ++n) { x[n*C+0] = 0.1f * (float)std::sin(2*pi*500.0*n/48000.0); x[n*C+3] = (float)std::sin(2*pi*n/4.0 + pi/4.0); }
      TruePeakLimiter l; l.prepare(48000, C); l.processInterleaved(x.data(), F); std::vector<float> c3(F); for (int n = 0; n < F; ++n) c3[n] = x[n*C+3];
      double tp = truePeak(c3, 4000); CHECK(tp <= std::pow(10.0, -0.85 / 20), "6-ch: ISP on channel 4 limited to <= -1 dBTP"); }
    // 9) reset() makes the limiter reproducible
    { std::vector<float> a(9000); for (size_t n = 0; n < a.size(); ++n) a[n] = 1.4f * (float)std::sin(2*pi*300.0*n/48000.0); TruePeakLimiter l; l.prepare(48000, 1);
      auto r1 = a; l.processInterleaved(r1.data(), (int)r1.size()); l.reset(); auto r2 = a; l.processInterleaved(r2.data(), (int)r2.size()); CHECK(r1 == r2, "reset() restores initial state exactly"); }
    // 10) rate policy edge cases (used to divide by zero)
    { auto z = pickOutputRate(0, {44100, 48000}); CHECK(z.rate > 0, "fileRate=0 does not crash");
      auto u = pickOutputRate(44100, {}); CHECK(u.unknown && u.rate == 44100, "no device rates -> unknown flag, asks native");
      auto g = pickOutputRate(44100, {0, -5, 48000}); CHECK(g.rate == 48000, "garbage rates ignored"); }
    std::printf(fails ? "\n%d FAILED\n" : "\nALL PASSED\n", fails); return fails ? 1 : 0;
}
