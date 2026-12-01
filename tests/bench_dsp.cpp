// Rough CPU cost of the DSP chain (host build; ARM numbers differ - run on the device for real figures).
#include <chrono>
#include <cstdio>
#include <cmath>
#include <vector>
#include "hanacx/dsp.hpp"
#include "hanacx/true_peak_limiter.hpp"
using namespace hanacx::dsp;
int main() {
    const double fs = 48000; const int B = 480, blocks = 4000;                         // 40 s of audio
    DspParams p; p.masterOn = p.eqOn = p.mbcOn = p.stereoOn = p.crossfeedOn = true; p.stereo.bassMonoHz = 100; p.stereo.width = 1.3f;
    for (int i = 0; i < kEqBands; ++i) { auto& b = p.eq.band[i]; b.on = true; b.type = 1; b.freq = 50.0f * std::pow(1.6f, (float)i); b.gainDb = (i & 1) ? 3.0f : -2.0f; b.q = 1.0f; }
    DspChain ch; ch.prepare(fs, 2); ch.publish(p);
    hanacx::TruePeakLimiter lim; lim.prepare(fs, 2, -1.0f);
    std::vector<float> x(B * 2), ref(B * 2); unsigned s = 1;
    for (int n = 0; n < B; ++n) { s = s * 1664525u + 1013904223u; ref[2*n] = 0.3f * (float)std::sin(n * 0.07) + ((s >> 9) * (1.0f / 8388608.0f) - 1.0f) * 0.05f; ref[2*n+1] = ref[2*n] * 0.8f; }
    DenormalGuard dg;
    auto run = [&](bool full) { const auto t0 = std::chrono::steady_clock::now();
        for (int i = 0; i < blocks; ++i) { x = ref; if (full) ch.process(x.data(), B); lim.processInterleaved(x.data(), B); }
        return std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(); };
    run(true);                                                                        // warm-up
    const double tLim = run(false), tAll = run(true), audio = (double)blocks * B / fs;
    std::printf("audio %.1f s | limiter only %.1f ms (%.2f%% of real time) | full chain + limiter %.1f ms (%.2f%% of one core)\n",
                audio, tLim * 1e3, 100 * tLim / audio, tAll * 1e3, 100 * tAll / audio);
    std::printf("DSP chain alone: ~%.2f%% of real time at 48 kHz stereo (10-band EQ + 3-band comp + width + crossfeed + K-meter)\n", 100 * (tAll - tLim) / audio);
    return 0;
}
