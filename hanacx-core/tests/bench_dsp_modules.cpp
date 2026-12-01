// Per-module CPU cost of the DSP chain: v11 reference (hanacx_v11::dsp, frozen copy in tests/reference) against the current headers
// (hanacx::dsp), in ONE binary on the same signal, same callback size (480 frames), 48 kHz stereo.
//
//   g++ -std=c++17 -O3 -Iinclude -Itests/reference tests/bench_dsp_modules.cpp -o bench_dsp_modules && ./bench_dsp_modules
//
// Output: ns per frame and % of one core at real time (48 kHz). The time of copying the input block is measured and subtracted.
// Host numbers (x86) say nothing about absolute ARM cost; they show the RELATIVE gain. Run it on a device build for ARM figures.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include "hanacx/dsp.hpp"
#include "hanacx/dsp/loudness.hpp"
#include "hanacx_v11/dsp.hpp"
#include "hanacx_v11/dsp/loudness.hpp"

namespace {

constexpr int kB = 480;
constexpr double kFs = 48000.0;

struct New {
    using Eq = hanacx::dsp::ParametricEq; using EqParams = hanacx::dsp::EqParams;
    using Mbc = hanacx::dsp::MultibandCompressor; using MbcParams = hanacx::dsp::MbcParams;
    using Glue = hanacx::dsp::GlueCompressor; using GlueParams = hanacx::dsp::GlueParams;
    using DeEss = hanacx::dsp::DeEsser; using DeEssParams = hanacx::dsp::DeEsserParams;
    using Exc = hanacx::dsp::BassExciter; using ExcParams = hanacx::dsp::ExciterParams;
    using Vs = hanacx::dsp::VocalSaturator; using VsParams = hanacx::dsp::VocalSatParams;
    using Db = hanacx::dsp::VocalDoubler; using DbParams = hanacx::dsp::VocalDoublerParams;
    using Width = hanacx::dsp::StereoWidth; using StereoParams = hanacx::dsp::StereoParams;
    using Cf = hanacx::dsp::Crossfeed; using CfParams = hanacx::dsp::CrossfeedParams;
    using Lufs = hanacx::dsp::LoudnessMeter;
    using Chain = hanacx::dsp::DspChain; using ChainParams = hanacx::dsp::DspParams;
    using Guard = hanacx::dsp::DenormalGuard;
    static constexpr int kEqBands = hanacx::dsp::kEqBands;
};
struct Old {
    using Eq = hanacx_v11::dsp::ParametricEq; using EqParams = hanacx_v11::dsp::EqParams;
    using Mbc = hanacx_v11::dsp::MultibandCompressor; using MbcParams = hanacx_v11::dsp::MbcParams;
    using Glue = hanacx_v11::dsp::GlueCompressor; using GlueParams = hanacx_v11::dsp::GlueParams;
    using DeEss = hanacx_v11::dsp::DeEsser; using DeEssParams = hanacx_v11::dsp::DeEsserParams;
    using Exc = hanacx_v11::dsp::BassExciter; using ExcParams = hanacx_v11::dsp::ExciterParams;
    using Vs = hanacx_v11::dsp::VocalSaturator; using VsParams = hanacx_v11::dsp::VocalSatParams;
    using Db = hanacx_v11::dsp::VocalDoubler; using DbParams = hanacx_v11::dsp::VocalDoublerParams;
    using Width = hanacx_v11::dsp::StereoWidth; using StereoParams = hanacx_v11::dsp::StereoParams;
    using Cf = hanacx_v11::dsp::Crossfeed; using CfParams = hanacx_v11::dsp::CrossfeedParams;
    using Lufs = hanacx_v11::dsp::LoudnessMeter;
    using Chain = hanacx_v11::dsp::DspChain; using ChainParams = hanacx_v11::dsp::DspParams;
    using Guard = hanacx_v11::dsp::DenormalGuard;
    static constexpr int kEqBands = hanacx_v11::dsp::kEqBands;
};

std::vector<float> makeProgramme(int blocks, unsigned seed = 7) {
    std::vector<float> x((size_t)blocks * kB * 2);
    unsigned s = seed; double ph1 = 0, ph2 = 0, ph3 = 0;
    for (size_t n = 0; n < (size_t)blocks * kB; ++n) {
        s = s * 1664525u + 1013904223u; const double nz = ((s >> 9) * (1.0 / 8388608.0) - 1.0);
        ph1 += 2 * M_PI * 110.0 / kFs; ph2 += 2 * M_PI * 1250.0 / kFs; ph3 += 2 * M_PI * 6200.0 / kFs;
        const double env = 0.5 + 0.5 * std::sin(2 * M_PI * 1.7 * (double)n / kFs);
        const double kick = ((n / 24000) % 2 == 0) ? std::exp(-(double)(n % 24000) / 2500.0) * std::sin(2 * M_PI * 55.0 * (double)(n % 24000) / kFs) : 0.0;
        const double l = 0.22 * std::sin(ph1) + 0.16 * env * std::sin(ph2) + 0.04 * std::sin(ph3) * (0.5 + 0.5 * nz) + 0.25 * kick + 0.03 * nz;
        const double r = 0.20 * std::sin(ph1 + 0.3) + 0.15 * env * std::sin(ph2 * 1.003) + 0.04 * std::sin(ph3 + 1.0) * (0.5 + 0.5 * nz) + 0.25 * kick - 0.03 * nz;
        x[2 * n] = (float)l; x[2 * n + 1] = (float)r;
    }
    return x;
}

double nowS() { return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

// Best of `reps` runs over `blocks` callbacks; returns ns per frame (copy time subtracted).
template <class Fn>
double measure(const std::vector<float>& prog, int blocks, int reps, Fn&& fn) {
    std::vector<float> buf((size_t)kB * 2);
    double best = 1e30, bestCopy = 1e30;
    for (int rep = 0; rep < reps; ++rep) {
        double t0 = nowS();
        for (int b = 0; b < blocks; ++b) { std::memcpy(buf.data(), &prog[(size_t)(b % 200) * kB * 2], buf.size() * sizeof(float)); fn(buf.data(), kB, b); asm volatile("" : : "r"(buf.data()) : "memory"); }
        best = std::min(best, nowS() - t0);
        t0 = nowS();
        for (int b = 0; b < blocks; ++b) { std::memcpy(buf.data(), &prog[(size_t)(b % 200) * kB * 2], buf.size() * sizeof(float)); asm volatile("" : : "r"(buf.data()) : "memory"); }
        bestCopy = std::min(bestCopy, nowS() - t0);
    }
    return std::max(0.0, best - bestCopy) * 1e9 / ((double)blocks * kB);
}

struct Row { std::string name; double ns[2]; };

template <class T>
void runAll(int which, std::vector<Row>& rows, const std::vector<float>& prog, int blocks, int reps) {
    typename T::Guard dg;
    size_t idx = 0;
    auto put = [&](const char* name, double ns) {
        if (which == 0) rows.push_back({name, {ns, 0}}); else rows[idx].ns[1] = ns;
        ++idx;
    };
    { // EQ: all 40 bands on, steady
        typename T::Eq eq; eq.prepare(kFs, 2); typename T::EqParams p;
        for (int i = 0; i < T::kEqBands; ++i) { auto& b = p.band[i]; b.on = true; b.type = 1; b.freq = 40.0f * std::pow(1.19f, (float)i); b.gainDb = (i & 1) ? 3.0f : -2.0f; b.q = 1.0f; }
        eq.setParams(p, T::Eq::computeHeadroomDb(p, kFs), true);
        put("EQ 40 bands steady", measure(prog, blocks, reps, [&](float* x, int n, int) { eq.process(x, n); }));
    }
    { // EQ: 10 bands steady
        typename T::Eq eq; eq.prepare(kFs, 2); typename T::EqParams p;
        for (int i = 0; i < 10; ++i) { auto& b = p.band[i]; b.on = true; b.type = (i == 0 ? 2 : i == 9 ? 3 : 1); b.freq = 60.0f * std::pow(1.9f, (float)i); b.gainDb = (i & 1) ? 3.0f : -2.0f; b.q = 1.0f; }
        eq.setParams(p, T::Eq::computeHeadroomDb(p, kFs), true);
        put("EQ 10 bands steady", measure(prog, blocks, reps, [&](float* x, int n, int) { eq.process(x, n); }));
    }
    { // EQ: 10 bands, one band moved every block (permanent ramps)
        typename T::Eq eq; eq.prepare(kFs, 2); typename T::EqParams p;
        for (int i = 0; i < 10; ++i) { auto& b = p.band[i]; b.on = true; b.type = (i == 0 ? 2 : i == 9 ? 3 : 1); b.freq = 60.0f * std::pow(1.9f, (float)i); b.gainDb = (i & 1) ? 3.0f : -2.0f; b.q = 1.0f; }
        eq.setParams(p, 0.0f, true);
        put("EQ 10 bands, 1 moving", measure(prog, blocks, reps, [&](float* x, int n, int blk) {
            if ((blk & 7) == 0) { p.band[4].gainDb = 2.0f + 2.0f * std::sin(blk * 0.01f); eq.setParams(p, 0.0f, false); }
            eq.process(x, n); }));
    }
    { // 3-band compressor
        typename T::Mbc m; m.prepare(kFs, 2); typename T::MbcParams p; for (int i = 0; i < 3; ++i) { p.band[i].thresholdDb = -30; p.band[i].ratio = 3; } m.setParams(p);
        put("Multiband comp (3 bands)", measure(prog, blocks, reps, [&](float* x, int n, int) { m.process(x, n); }));
    }
    { // glue
        typename T::Glue g; g.prepare(kFs, 2); typename T::GlueParams p; p.amount = 60; p.mix = 0.7f; p.makeupDb = 2; g.setParams(p);
        put("Glue compressor", measure(prog, blocks, reps, [&](float* x, int n, int) { g.process(x, n); }));
    }
    { // de-esser
        typename T::DeEss d; d.prepare(kFs, 2); typename T::DeEssParams p; p.on = true; p.thresholdDb = -30; p.depthDb = 6; d.setParams(p);
        put("De-esser", measure(prog, blocks, reps, [&](float* x, int n, int) { d.process(x, n); }));
    }
    { // exciter
        typename T::Exc e; e.prepare(kFs, 2); typename T::ExcParams p; p.on = true; p.amount = 0.6f; p.warmth = 0.4f; e.setParams(p, true);
        put("Bass exciter", measure(prog, blocks, reps, [&](float* x, int n, int) { e.process(x, n); }));
    }
    { // vocal saturation
        typename T::Vs v; v.prepare(kFs, 2); typename T::VsParams p; p.on = true; p.drive = 0.6f; p.warmth = 0.5f; p.mix = 0.8f; v.setParams(p, true);
        put("Vocal Drive", measure(prog, blocks, reps, [&](float* x, int n, int) { v.process(x, n); }));
    }
    { // doubler
        typename T::Db d; d.prepare(kFs, 2); typename T::DbParams p; p.on = true; p.amount = 0.7f; d.setParams(p, true);
        put("Vocal Doubler", measure(prog, blocks, reps, [&](float* x, int n, int) { d.process(x, n); }));
    }
    { // width (+bass mono)
        typename T::Width w; w.prepare(kFs); typename T::StereoParams p; p.width = 1.3f; p.bassMonoHz = 100.0f; w.setParams(p, true);
        put("Stereo width + bass-mono", measure(prog, blocks, reps, [&](float* x, int n, int) { w.process(x, n); }));
    }
    { // crossfeed
        typename T::Cf c; c.prepare(kFs); typename T::CfParams p; c.setParams(p, true);
        put("Crossfeed", measure(prog, blocks, reps, [&](float* x, int n, int) { c.process(x, n); }));
    }
    { // loudness meter
        typename T::Lufs l; l.prepare(kFs, 2);
        put("Loudness meter (BS.1770)", measure(prog, blocks, reps, [&](float* x, int n, int) { l.process(x, n); }));
    }
    { // whole chain, "typical": 10-band EQ + glue + width + crossfeed + loudness meter (always on)
        typename T::Chain ch; ch.prepare(kFs, 2); typename T::ChainParams p; p.masterOn = p.eqOn = p.glueOn = p.stereoOn = p.crossfeedOn = true;
        for (int i = 0; i < 10; ++i) { auto& b = p.eq.band[i]; b.on = true; b.type = 1; b.freq = 60.0f * std::pow(1.9f, (float)i); b.gainDb = (i & 1) ? 3.0f : -2.0f; b.q = 1.0f; }
        p.glue.amount = 40; p.stereo.width = 1.2f; ch.publish(p);
        for (int i = 0; i < 40; ++i) { float w[480 * 2] = {}; ch.process(w, kB); }   // let the fade gates open
        put("CHAIN typical (10 EQ+glue+width+cf)", measure(prog, blocks, reps, [&](float* x, int n, int) { ch.process(x, n); }));
    }
    { // whole chain, everything on
        typename T::Chain ch; ch.prepare(kFs, 2); typename T::ChainParams p;
        p.masterOn = p.eqOn = p.mbcOn = p.stereoOn = p.crossfeedOn = p.deEsserOn = p.exciterOn = p.glueOn = p.vocalSatOn = p.doublerOn = true;
        p.stereo.bassMonoHz = 100; p.stereo.width = 1.3f;
        for (int i = 0; i < T::kEqBands; ++i) { auto& b = p.eq.band[i]; b.on = true; b.type = 1; b.freq = 40.0f * std::pow(1.19f, (float)i); b.gainDb = (i & 1) ? 3.0f : -2.0f; b.q = 1.0f; }
        p.deEsser.thresholdDb = -30; p.deEsser.depthDb = 6; p.exciter.amount = 0.6f; p.glue.amount = 50; p.vocalSat.drive = 0.6f; p.doubler.amount = 0.7f;
        ch.publish(p);
        for (int i = 0; i < 40; ++i) { float w[480 * 2] = {}; ch.process(w, kB); }
        put("CHAIN everything on (40 EQ)", measure(prog, blocks, reps, [&](float* x, int n, int) { ch.process(x, n); }));
    }
}

}  // namespace

int main(int argc, char** argv) {
    const int blocks = argc > 1 ? std::atoi(argv[1]) : 1500, reps = argc > 2 ? std::atoi(argv[2]) : 5;
    const auto prog = makeProgramme(200);
    std::vector<Row> rows;
    runAll<Old>(0, rows, prog, blocks, reps);
    runAll<New>(1, rows, prog, blocks, reps);
    std::printf("%-40s %10s %8s | %10s %8s | %7s\n", "module (48 kHz stereo, 480-frame callbacks)", "v11 ns/fr", "v11 %RT", "new ns/fr", "new %RT", "speed-up");
    for (const auto& r : rows) {
        const double rt0 = r.ns[0] * kFs / 1e9 * 100.0, rt1 = r.ns[1] * kFs / 1e9 * 100.0;
        std::printf("%-40s %10.1f %7.3f%% | %10.1f %7.3f%% | %6.2fx\n", r.name.c_str(), r.ns[0], rt0, r.ns[1], rt1, r.ns[1] > 0 ? r.ns[0] / r.ns[1] : 0.0);
    }
    return 0;
}
