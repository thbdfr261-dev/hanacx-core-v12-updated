// CPU cost of the "core" modules, v11 reference vs current, one binary, same input.
//   g++ -std=c++17 -O3 -Iinclude -Itests/reference tests/bench_core_modules.cpp -o bench_core_modules -lpthread && ./bench_core_modules
// Host (x86) numbers show the RELATIVE gain only; absolute ARM cost needs a device.
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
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

namespace {
using Clock = std::chrono::steady_clock;
double secs(Clock::time_point t0) { return std::chrono::duration<double>(Clock::now() - t0).count(); }
volatile float sink;

std::vector<float> noise(size_t n, unsigned s = 1) { std::vector<float> x(n); for (auto& v : x) { s = s * 1664525u + 1013904223u; v = ((s >> 9) * (1.0f / 8388608.0f) - 1.0f) * 0.4f; } return x; }

template <class R> double benchResampler(int q, double in, double out, int ch, double seconds) {
    R r; const int chunk = 1024; r.prepare(in, out, ch, (typename R::Quality)q, chunk);
    auto x = noise((size_t)chunk * ch); std::vector<float> y((size_t)r.maxOutFrames(chunk) * ch);
    const int blocks = (int)(in * seconds / chunk);
    for (int i = 0; i < 20; ++i) r.process(x.data(), chunk, y.data());
    const auto t0 = Clock::now(); float acc = 0;
    for (int i = 0; i < blocks; ++i) { r.process(x.data(), chunk, y.data()); acc += y[0]; }
    sink = acc; return secs(t0) / seconds;                                          // fraction of real time (1.0 = one full core)
}
void row(const char* name, double oldv, double newv, const char* unit = "% of one core at real time") {
    std::printf("  %-34s v11 %8.3f   new %8.3f   x%.2f faster   (%s)\n", name, oldv, newv, oldv / newv, unit);
}

template <class L> double benchLimiter(double seconds) {
    L l; l.prepare(48000, 2, -1.0f); const int B = 480; auto ref = noise((size_t)B * 2); for (auto& v : ref) v *= 3.0f; auto x = ref;
    const int blocks = (int)(48000 * seconds / B); for (int i = 0; i < 50; ++i) { x = ref; l.processInterleaved(x.data(), B); }
    const auto t0 = Clock::now(); float acc = 0;
    for (int i = 0; i < blocks; ++i) { x = ref; l.processInterleaved(x.data(), B); acc += x[1]; }
    sink = acc; return secs(t0) / seconds;
}
template <class R> double benchRing(size_t frames) {
    R ring; ring.allocate(8192, 2); std::atomic<bool> go{false}; const auto t0 = Clock::now();
    std::thread prod([&] { std::vector<float> b(480 * 2, 0.1f); uint64_t n = 0; while (!go.load()) {} while (n < frames) { size_t w = ring.write(b.data(), 480); if (!w) std::this_thread::yield(); n += w; } });
    std::thread cons([&] { std::vector<float> b(480 * 2); uint64_t n = 0; go.store(true); while (n < frames) { size_t r = ring.read(b.data(), 480); if (!r) std::this_thread::yield(); n += r; } });
    prod.join(); cons.join(); return (double)frames / 1e6 / secs(t0);
}
template <class D> double benchDither(int mode, int bits, double seconds) {
    D d; d.prepare(48000, 2, (decltype(d.mode()))mode); auto x = noise(48000 * 2, 5); int64_t acc = 0; const int reps = (int)seconds;
    const auto t0 = Clock::now();
    for (int r = 0; r < reps; ++r) for (size_t i = 0; i < x.size(); ++i) acc += d.quantize(x[i], (int)(i & 1), bits);
    sink = (float)acc; return secs(t0) / seconds;
}
void spectrumV11(const float* local, int N, int fs, float* out) {
    std::vector<float> mono(N);
    for (int i = 0; i < N; ++i) mono[i] = 0.5f * (local[2 * i] + local[2 * i + 1]) * (0.5f * (1.0f - std::cos(2.0f * 3.14159265f * i / (N - 1))));
    const double fMin = 24.0, fMax = std::min(19500.0, 0.45 * fs), ratio = std::pow(fMax / fMin, 1.0 / 63);
    for (int b = 0; b < 64; ++b) { const double w = 2.0 * 3.14159265358979 * fMin * std::pow(ratio, b) / fs; const float k = (float)(2.0 * std::cos(w)); float q1 = 0, q2 = 0;
        for (int i = 0; i < N; ++i) { const float q0 = k * q1 - q2 + mono[i]; q2 = q1; q1 = q0; }
        out[b] = std::sqrt(std::max(0.0f, q1 * q1 + q2 * q2 - q1 * q2 * k)); }
}
}  // namespace

int main() {
    std::printf("== sample-rate converter (decoder thread), 2 ch ==\n");
    row("SRC 44.1->48 High", 100 * benchResampler<hanacx_v11::dsp::Resampler>(2, 44100, 48000, 2, 6), 100 * benchResampler<hanacx::dsp::Resampler>(2, 44100, 48000, 2, 6));
    row("SRC 44.1->48 Good", 100 * benchResampler<hanacx_v11::dsp::Resampler>(1, 44100, 48000, 2, 6), 100 * benchResampler<hanacx::dsp::Resampler>(1, 44100, 48000, 2, 6));
    row("SRC 96->48 High", 100 * benchResampler<hanacx_v11::dsp::Resampler>(2, 96000, 48000, 2, 6), 100 * benchResampler<hanacx::dsp::Resampler>(2, 96000, 48000, 2, 6));
    row("SRC 44.1->48 High mono", 100 * benchResampler<hanacx_v11::dsp::Resampler>(2, 44100, 48000, 1, 6), 100 * benchResampler<hanacx::dsp::Resampler>(2, 44100, 48000, 1, 6));
    std::printf("== true-peak limiter (audio thread), 2 ch, 480-frame callbacks ==\n");
    row("limiter", 100 * benchLimiter<hanacx_v11::TruePeakLimiter>(6), 100 * benchLimiter<hanacx::TruePeakLimiter>(6));
    std::printf("== SPSC ring, 1 producer + 1 consumer thread (higher is better) ==\n");
    { const double a = benchRing<hanacx_v11::SpscRing>(40000000), b = benchRing<hanacx::SpscRing>(40000000); std::printf("  %-34s v11 %8.1f   new %8.1f   x%.2f             (Mframes/s)\n", "ring 480-frame transfers", a, b, b / a); }
    std::printf("== noise-shaped dither quantiser (per channel-sample), 2 ch ==\n");
    for (int m = 0; m < 3; ++m) { char nm[48]; std::snprintf(nm, sizeof nm, "dither 24-bit mode %d", m); row(nm, 100 * benchDither<hanacx_v11::dsp::NoiseShapedDither>(m, 24, 6), 100 * benchDither<hanacx::dsp::NoiseShapedDither>(m, 24, 6)); }
    std::printf("== UI spectrum (nSpectrum, UI thread, one call = 64 bins x 512 samples) ==\n");
    { auto x = noise(1024, 9); float o[64]; hanacx::SpectrumAnalyzer<512> an; const int reps = 20000; auto t0 = Clock::now(); for (int i = 0; i < reps; ++i) { spectrumV11(x.data(), 512, 48000, o); sink = o[3]; } const double a = secs(t0) / reps * 1e6;
      t0 = Clock::now(); for (int i = 0; i < reps; ++i) { an.compute(x.data(), 48000, o); sink = o[3]; } const double c = secs(t0) / reps * 1e6;
      std::printf("  %-34s v11 %8.2f   new %8.2f   x%.2f faster   (microseconds per call)\n", "spectrum 64 bins", a, c, a / c); }
    return 0;
}
