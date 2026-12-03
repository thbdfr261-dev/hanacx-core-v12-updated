#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <limits>
#include <mutex>
#include <thread>
#include <vector>
#include "hanacx/oboe_sink.hpp"

using hanacx::OboeSink;

static bool guardedOutput(int bits, bool dither) {
    auto& dev = oboe::fake::dev();
    dev.clear();
    dev.refuseInt = false;
    dev.cbFrames = 192;
    dev.speedup = 12.0;
    dev.nativeRate = 48000;

    OboeSink sink;
    OboeSink::Config cfg;
    cfg.rate = 48000;
    cfg.channels = 2;
    cfg.intBits = bits;
    cfg.limiter = true;
    cfg.dither = dither;
    cfg.ditherMode = 0;
    const auto render = [](float* out, int frames, int channels) {
        const float samples[] = {
            std::numeric_limits<float>::quiet_NaN(),
            std::numeric_limits<float>::infinity(),
            -std::numeric_limits<float>::infinity(),
            2.0f, -2.0f, 0.5f, -0.5f
        };
        for (int i = 0; i < frames * channels; ++i) out[i] = samples[i % 7];
    };
    if (!sink.open(cfg, render) || !sink.start()) return false;
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    sink.stop();

    std::vector<float> output;
    {
        std::lock_guard<std::mutex> lock(dev.m);
        output = dev.out;
    }
    if (output.empty()) return false;
    return std::all_of(output.begin(), output.end(), [](float x) {
        return std::isfinite(x) && x >= -1.00001f && x <= 1.00001f;
    });
}

static bool bitPerfectFloatPassThrough() {
    auto& dev = oboe::fake::dev();
    dev.clear();
    dev.refuseInt = false;
    dev.cbFrames = 192;
    dev.speedup = 12.0;
    dev.nativeRate = 48000;

    OboeSink sink;
    OboeSink::Config cfg;
    cfg.rate = 48000;
    cfg.channels = 2;
    cfg.intBits = 0;
    cfg.limiter = false; // bit-perfect path intentionally bypasses sample modification
    cfg.dither = false;
    const auto render = [](float* out, int frames, int channels) {
        for (int i = 0; i < frames * channels; ++i)
            out[i] = (i & 1) ? -1.25f : 1.25f;
    };
    if (!sink.open(cfg, render) || !sink.start()) return false;
    std::this_thread::sleep_for(std::chrono::milliseconds(40));
    sink.stop();

    std::lock_guard<std::mutex> lock(dev.m);
    return std::find(dev.out.begin(), dev.out.end(), 1.25f) != dev.out.end() &&
           std::find(dev.out.begin(), dev.out.end(), -1.25f) != dev.out.end();
}

int main() {
    int failures = 0;
    for (int bits : {0, 16, 24}) {
        for (bool dither : {false, true}) {
            const bool ok = guardedOutput(bits, dither);
            std::printf("%s PCM guard bits=%d dither=%d\\n", ok ? "PASS" : "FAIL", bits, dither ? 1 : 0);
            if (!ok) ++failures;
        }
    }
    const bool bp = bitPerfectFloatPassThrough();
    std::printf("%s bit-perfect float bypass preserves samples\\n", bp ? "PASS" : "FAIL");
    if (!bp) ++failures;
    return failures ? 1 : 0;
}
