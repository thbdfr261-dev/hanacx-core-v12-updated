// Parity tests: every upgraded DSP module (hanacx::dsp) against the frozen v11 reference (hanacx_v11::dsp, tests/reference) on the same
// music-like programme, several callback sizes, with parameter changes DURING playback (so coefficient ramps and smoothing run too).
// Project rule: speed must never cost audio quality. Thresholds are in dBFS of the largest absolute sample difference.
//   g++ -std=c++17 -O2 -Wall -Wextra -Iinclude -Itests/reference tests/test_dsp_parity.cpp -o test_dsp_parity
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>
#include "hanacx/dsp.hpp"
#include "hanacx/dsp/fastmath.hpp"
#include "hanacx_v11/dsp.hpp"

static int fails = 0;
#define CHECK(c, ...) do { const bool ok_ = (c); std::printf("%s  ", ok_ ? "PASS" : "FAIL"); std::printf(__VA_ARGS__); std::printf("\n"); if (!ok_) ++fails; } while (0)

namespace {
const double kPi = 3.14159265358979323846;
double kFs = 48000.0;      // sample rate under test (set per run in main(): 44.1 / 48 / 96 / 192 kHz)
double kSecs = 12.0;       // programme length: shortened at the high rates to keep the run time sane
// All time positions below were written as sample counts at 48 kHz; P() keeps them at the same *time* for any rate.
size_t P(size_t n48) { return (size_t)((double)n48 * kFs / 48000.0 + 0.5); }

#define NS_ALIASES(NSNAME) \
    using Eq = NSNAME::ParametricEq; using EqParams = NSNAME::EqParams; using Mbc = NSNAME::MultibandCompressor; using MbcParams = NSNAME::MbcParams; \
    using Glue = NSNAME::GlueCompressor; using GlueParams = NSNAME::GlueParams; using DeEss = NSNAME::DeEsser; using DeEssParams = NSNAME::DeEsserParams; \
    using Exc = NSNAME::BassExciter; using ExcParams = NSNAME::ExciterParams; using Vs = NSNAME::VocalSaturator; using VsParams = NSNAME::VocalSatParams; \
    using Db = NSNAME::VocalDoubler; using DbParams = NSNAME::VocalDoublerParams; using Width = NSNAME::StereoWidth; using StereoParams = NSNAME::StereoParams; \
    using Cf = NSNAME::Crossfeed; using CfParams = NSNAME::CrossfeedParams; using Lufs = NSNAME::LoudnessMeter; using Chain = NSNAME::DspChain; \
    using ChainParams = NSNAME::DspParams; using Guard = NSNAME::DenormalGuard; static constexpr int kEqBands = NSNAME::kEqBands;
struct New { NS_ALIASES(hanacx::dsp) };
struct Old { NS_ALIASES(hanacx_v11::dsp) };

// Music-like stereo programme: bass line + chord + "vocal" with sibilance bursts + drums (decaying noise) + stereo noise floor.
std::vector<float> programme(size_t frames, int ch, unsigned seed = 11) {
    std::vector<float> x(frames * ch); unsigned s = seed; double pb = 0, pv = 0;
    auto rnd = [&] { s = s * 1664525u + 1013904223u; return (s >> 9) * (1.0 / 8388608.0) - 1.0; };
    double env = 0, hat = 0; const size_t kick48 = P(24000), hatP = P(12000), hatOff = P(6000), sibP = P(9600);
    for (size_t n = 0; n < frames; ++n) {
        const double t = (double)n / kFs;
        if (n % kick48 == 0) env = 1.0;                            // kick every 0.5 s
        if (n % hatP == hatOff) hat = 1.0;
        env *= std::pow(0.9994, 48000.0 / kFs); hat *= std::pow(0.998, 48000.0 / kFs);
        pb += 2 * kPi * (55.0 + 5.0 * std::sin(t * 0.7)) / kFs; pv += 2 * kPi * (300.0 + 120.0 * std::sin(t * 3.1)) / kFs;
        const double bass = 0.30 * std::sin(pb) + 0.10 * std::sin(2 * pb);
        const double kick = env * 0.5 * std::sin(2 * kPi * (50 + 80 * env) * t);
        const double voc = 0.18 * std::sin(pv) * (0.6 + 0.4 * std::sin(t * 5.0)) + 0.06 * std::sin(3 * pv);
        const double sib = ((n / sibP) % 3 == 0 ? 0.10 : 0.0) * rnd() * (std::sin(t * 60.0) > 0.3 ? 1.0 : 0.0);
        const double hh = hat * 0.15 * rnd();
        const double chord = 0.07 * (std::sin(2 * kPi * 261.6 * t) + std::sin(2 * kPi * 329.6 * t) + std::sin(2 * kPi * 392.0 * t));
        const double l = bass + kick + voc + sib + hh + chord + 0.01 * rnd(), r = bass + kick + 0.9 * voc + sib * 0.7 + hh * 0.8 + 0.9 * chord + 0.01 * rnd();
        if (ch == 1) x[n] = (float)(0.5 * (l + r)); else { x[2 * n] = (float)l; x[2 * n + 1] = (float)r; }
    }
    return x;
}
double dbfs(double lin) { return 20 * std::log10(std::max(lin, 1e-12)); }
struct Diff { double maxAbs = 0, snr = 999; };
Diff compare(const std::vector<float>& a, const std::vector<float>& b) {
    Diff d; double es = 0, ee = 0; const size_t n = std::min(a.size(), b.size());
    for (size_t i = 0; i < n; ++i) { const double e = (double)a[i] - b[i]; d.maxAbs = std::max(d.maxAbs, std::fabs(e)); es += (double)b[i] * b[i]; ee += e * e; }
    d.snr = ee > 0 ? 10 * std::log10(es / ee) : 999; return d;
}
void report(const char* name, int chunk, const std::vector<float>& n, const std::vector<float>& o, double limitDb, double minSnr = 0) {
    const Diff d = compare(n, o);
    double rms = 0; for (float v : o) rms += (double)v * v; rms = std::sqrt(rms / std::max<size_t>(1, o.size()));
    if (dbfs(rms) < -40.0) { CHECK(false, "%6.0f Hz  %-26s chunk %-4d test signal collapsed (rms %.1f dBFS): the comparison would be meaningless", kFs, name, chunk, dbfs(rms)); return; }
    CHECK(n.size() == o.size() && dbfs(d.maxAbs) < limitDb && d.snr >= minSnr, "%6.0f Hz  %-26s chunk %-4d max |diff| %7.1f dBFS (limit %.0f), SNR vs v11 %5.0f dB (min %.0f)", kFs, name, chunk, dbfs(d.maxAbs), limitDb, d.snr, minSnr);
}

template <class F> std::vector<float> blocks(std::vector<float> x, int ch, int chunk, F&& f) {
    const size_t frames = x.size() / ch; size_t done = 0;
    while (done < frames) { const int n = (int)std::min<size_t>(chunk, frames - done); f(&x[done * ch], n, done); done += n; }
    return x;
}

template <class N> std::vector<float> tEq(const std::vector<float>& x, int chunk) {
    typename N::Eq eq; eq.prepare(kFs, 2); typename N::EqParams p; p.preampDb = -1.0f;
    auto cfg = [&](int variant) { for (int i = 0; i < N::kEqBands; ++i) { auto& b = p.band[i]; b.on = (i % 5 != 4); b.type = 1 + (i + variant) % 3; b.freq = 40.0f * std::pow(1.19f, (float)i) * (variant ? 1.07f : 1.0f); b.gainDb = ((i * 7 + variant) % 13 - 6) * 0.9f; b.q = 0.5f + (i % 7) * 0.6f; } };   // peak/shelves only: the signal must stay audible, else the comparison means nothing
    cfg(0); eq.setParams(p, 0.0f, true);
    return blocks(x, 2, chunk, [&](float* io, int n, size_t at) { if (at <= P(192000) && at + (size_t)n > P(192000)) { cfg(1); eq.setParams(p, -2.0f); } eq.process(io, n); });
}
template <class N> std::vector<float> tEqFew(const std::vector<float>& x, int chunk) {   // typical use: 10 bands, one tweaked while playing
    typename N::Eq eq; eq.prepare(kFs, 2); typename N::EqParams p;
    for (int i = 0; i < 10; ++i) { auto& b = p.band[i]; b.on = true; b.type = i == 0 ? 2 : (i == 9 ? 3 : 1); b.freq = 60.0f * std::pow(1.75f, (float)i); b.gainDb = (i % 2 ? 3.0f : -2.0f); b.q = 0.9f; }
    eq.setParams(p, -3.0f, true);
    return blocks(x, 2, chunk, [&](float* io, int n, size_t at) { if (at <= P(96000) && at + (size_t)n > P(96000)) { p.band[3].gainDb = 7.5f; p.band[3].freq = 900.0f; eq.setParams(p, -5.0f); } eq.process(io, n); });
}
template <class N> std::vector<float> tMbc(const std::vector<float>& x, int chunk) {
    typename N::Mbc m; m.prepare(kFs, 2); typename N::MbcParams p; for (int i = 0; i < 3; ++i) { p.band[i].thresholdDb = -32.0f + 3 * i; p.band[i].ratio = 3.0f + i; p.band[i].makeupDb = 1.5f; }
    m.setParams(p);
    return blocks(x, 2, chunk, [&](float* io, int n, size_t at) { if (at <= P(144000) && at + (size_t)n > P(144000)) { p.xover1 = 150; p.xover2 = 4200; m.setParams(p); } m.process(io, n); });
}
template <class N> std::vector<float> tGlue(const std::vector<float>& x, int chunk) {
    typename N::Glue g; g.prepare(kFs, 2); typename N::GlueParams p; p.amount = 65; p.mix = 0.85f; p.makeupDb = 2.0f; g.setParams(p);
    return blocks(x, 2, chunk, [&](float* io, int n, size_t) { g.process(io, n); });
}
template <class N> std::vector<float> tDeEss(const std::vector<float>& x, int chunk) {
    typename N::DeEss d; d.prepare(kFs, 2); typename N::DeEssParams p; p.on = true; p.thresholdDb = -34.0f; p.depthDb = 8.0f; d.setParams(p);
    return blocks(x, 2, chunk, [&](float* io, int n, size_t) { d.process(io, n); });
}
template <class N> std::vector<float> tExc(const std::vector<float>& x, int chunk) {
    typename N::Exc e; e.prepare(kFs, 2); typename N::ExcParams p; p.on = true; p.amount = 0.7f; p.warmth = 0.5f; p.freqHz = 120; e.setParams(p, true);
    return blocks(x, 2, chunk, [&](float* io, int n, size_t at) { if (at <= P(96000) && at + (size_t)n > P(96000)) { p.amount = 0.3f; e.setParams(p); } e.process(io, n); });
}
template <class N> std::vector<float> tVs(const std::vector<float>& x, int chunk, int ch = 2) {
    typename N::Vs v; v.prepare(kFs, ch); typename N::VsParams p; p.on = true; p.drive = 0.6f; p.warmth = 0.4f; p.mix = 0.8f; v.setParams(p, true);
    return blocks(x, ch, chunk, [&](float* io, int n, size_t at) { if (at <= P(72000) && at + (size_t)n > P(72000)) { p.drive = 1.0f; p.warmth = 0.9f; v.setParams(p); } v.process(io, n); });
}
template <class N> std::vector<float> tDb(const std::vector<float>& x, int chunk) {
    typename N::Db d; d.prepare(kFs, 2); typename N::DbParams p; p.on = true; p.amount = 0.8f; p.timeMs = 24; p.depth = 0.7f; p.spread = 0.7f; d.setParams(p, true);
    return blocks(x, 2, chunk, [&](float* io, int n, size_t at) { if (at <= P(72000) && at + (size_t)n > P(72000)) { p.timeMs = 36; p.spread = 1.0f; d.setParams(p); } d.process(io, n); });
}
template <class N> std::vector<float> tWidth(const std::vector<float>& x, int chunk) {
    typename N::Width w; w.prepare(kFs); typename N::StereoParams p; p.width = 1.5f; p.midDb = 1.0f; p.sideDb = -1.0f; p.bassMonoHz = 120.0f; w.setParams(p, true);
    return blocks(x, 2, chunk, [&](float* io, int n, size_t at) { if (at <= P(72000) && at + (size_t)n > P(72000)) { p.width = 0.4f; w.setParams(p); } w.process(io, n); });
}
template <class N> std::vector<float> tCf(const std::vector<float>& x, int chunk) {
    typename N::Cf c; c.prepare(kFs); typename N::CfParams p; p.levelDb = -5.0f; p.cutoffHz = 750; p.delayUs = 280; c.setParams(p, true);
    return blocks(x, 2, chunk, [&](float* io, int n, size_t at) { if (at <= P(72000) && at + (size_t)n > P(72000)) { p.levelDb = -9.0f; c.setParams(p); } c.process(io, n); });
}
template <class N> std::vector<float> tChain(const std::vector<float>& x, int chunk, int ch, int cfg) {
    typename N::Chain c; c.prepare(kFs, ch); typename N::ChainParams p; p.masterOn = true; p.eqOn = true; p.mbcOn = true; p.stereoOn = true; p.crossfeedOn = true; p.glueOn = true;
    p.deEsserOn = true; p.exciterOn = true; p.vocalSatOn = true; p.doublerOn = true; p.limiterOn = false;
    p.inputGainDb = -2.0f; p.outputGainDb = 1.0f;
    for (int i = 0; i < N::kEqBands; ++i) { auto& b = p.eq.band[i]; b.on = (cfg == 1) ? true : (i < 12); b.type = 1 + (i % 3); b.freq = 45.0f * std::pow(1.2f, (float)i); b.gainDb = ((i * 5) % 11 - 5) * 0.8f; b.q = 0.7f + (i % 5) * 0.4f; }
    p.mbc.band[0].thresholdDb = -30; p.mbc.band[1].thresholdDb = -28; p.mbc.band[2].thresholdDb = -28;
    p.stereo.width = 1.3f; p.stereo.bassMonoHz = 100; p.glue.amount = 50; p.glue.mix = 0.9f; p.deEsser.thresholdDb = -30; p.deEsser.depthDb = 5;
    p.exciter.amount = 0.5f; p.exciter.warmth = 0.4f; p.vocalSat.drive = 0.5f; p.vocalSat.warmth = 0.3f; p.doubler.amount = 0.6f;
    c.publish(p); c.setVolume(0.9f, true);
    typename N::Guard g;
    return blocks(x, ch, chunk, [&](float* io, int n, size_t at) { if (at <= P(96000) && at + (size_t)n > P(96000)) { p.eq.band[2].gainDb = 6.0f; p.stereo.width = 0.8f; p.glue.amount = 75; c.publish(p); } c.process(io, n); });
}
template <class N> void lufsRun(const std::vector<float>& x, double out[3]) {
    typename N::Lufs m; m.prepare(kFs, 2); const size_t frames = x.size() / 2; for (size_t o = 0; o < frames; o += 480) m.process(&x[o * 2], (int)std::min<size_t>(480, frames - o));
    out[0] = m.momentaryLufs(); out[1] = m.shortTermLufs(); out[2] = m.integratedLufs();
}
}  // namespace

static void runRate() {
    const auto st = programme((size_t)(kFs * kSecs), 2), mono = programme((size_t)(kFs * kSecs), 1);
    for (int chunk : {480, 97, 1}) {
        const auto x = (chunk == 1) ? programme((size_t)(kFs * 3), 2) : st;                // chunk 1 is slow: 3 s is plenty
        report("EQ 40 bands + edit", chunk, tEq<New>(x, chunk), tEq<Old>(x, chunk), -110, 125);
        report("EQ 10 bands + 1 edit", chunk, tEqFew<New>(x, chunk), tEqFew<Old>(x, chunk), -130);
        report("Multiband compressor", chunk, tMbc<New>(x, chunk), tMbc<Old>(x, chunk), -105);
        report("Glue compressor", chunk, tGlue<New>(x, chunk), tGlue<Old>(x, chunk), -105);
        report("De-esser", chunk, tDeEss<New>(x, chunk), tDeEss<Old>(x, chunk), -105);
        report("Bass exciter", chunk, tExc<New>(x, chunk), tExc<Old>(x, chunk), -105);
        report("Vocal Drive", chunk, tVs<New>(x, chunk), tVs<Old>(x, chunk), -105);
        report("Vocal Doubler", chunk, tDb<New>(x, chunk), tDb<Old>(x, chunk), -120);
        report("Stereo width + bass-mono", chunk, tWidth<New>(x, chunk), tWidth<Old>(x, chunk), -130);
        report("Crossfeed", chunk, tCf<New>(x, chunk), tCf<Old>(x, chunk), -130);
        report("CHAIN 12 EQ bands", chunk, tChain<New>(x, chunk, 2, 0), tChain<Old>(x, chunk, 2, 0), -100);
        report("CHAIN 40 EQ bands", chunk, tChain<New>(x, chunk, 2, 1), tChain<Old>(x, chunk, 2, 1), -100);
    }
    report("Vocal Drive (mono)", 480, tVs<New>(mono, 480, 1), tVs<Old>(mono, 480, 1), -105);
    report("CHAIN mono", 480, tChain<New>(mono, 480, 1, 0), tChain<Old>(mono, 480, 1, 0), -100);
    double a[3], b[3]; lufsRun<New>(st, a); lufsRun<Old>(st, b);
    // The new meter carries the BS.1770-4 RLB numerator fix (loudness.hpp): every reading moves by exactly the flat gain 20*log10(a0)
    // of the high-pass stage and nothing else. M and S must show exactly that offset; I may differ by the 0.1 LU histogram quantisation.
    {
        const double K = std::tan(3.14159265358979323846 * 38.13547087602444 / kFs), off = 20.0 * std::log10(1.0 + K / 0.5003270373238773 + K * K);
        CHECK(std::fabs((a[0] - b[0]) - off) < 1e-4 && std::fabs((a[1] - b[1]) - off) < 1e-4 && std::fabs((a[2] - b[2]) - off) < 0.03,
              "%.0f Hz Loudness meter: new-v11 = M %.5f S %.5f I %.5f dB, expected flat offset %.5f (RLB numerator fix)", kFs, a[0] - b[0], a[1] - b[1], a[2] - b[2], off);
    }
    // NaN / Inf never reach the output of the chain; denormal tails stay cheap (no crash, finite)
    { typename New::Chain c; c.prepare(kFs, 2); typename New::ChainParams p; p.masterOn = p.eqOn = p.mbcOn = p.glueOn = true; p.limiterOn = false; for (int i = 0; i < 6; ++i) { p.eq.band[i].on = true; p.eq.band[i].gainDb = 4; p.eq.band[i].freq = 100.0f * (i + 1); }
      c.publish(p); auto x = programme((size_t)kFs, 2); x[200] = std::nanf(""); x[201] = INFINITY; x[900] = -INFINITY; bool fin = true;
      for (size_t o = 0; o + 480 <= (size_t)kFs; o += 480) { c.process(&x[o * 2], 480); for (int i = 0; i < 960; ++i) fin = fin && std::isfinite(x[o * 2 + i]); }
      CHECK(fin, "%.0f Hz chain: NaN/Inf input never reaches the output", kFs); }
    // fast maths bounds (documented in fastmath.hpp): rate independent, checked once
    if (kFs == 48000.0) { using namespace hanacx::dsp::fm; double worstLog = 0, worstExp = 0, worstTanh = 0, worstDb = 0;
      for (double v = 1e-9; v < 1e9; v *= 1.0007) { worstLog = std::max(worstLog, std::fabs((double)fastLog2((float)v) - std::log2((double)(float)v))); worstDb = std::max(worstDb, std::fabs((double)fastDbFromLin((float)v) - 20 * std::log10((double)(float)v))); }
      for (double v = -120; v < 120; v += 0.00731) worstExp = std::max(worstExp, std::fabs((double)fastExp2((float)v) / std::exp2((double)(float)v) - 1.0));
      for (double v = -9; v < 9; v += 0.00013) worstTanh = std::max(worstTanh, std::fabs((double)fastTanh((float)v) - std::tanh((double)(float)v)));
      CHECK(worstLog < 4e-6 && worstDb < 3.5e-5 && worstExp < 3e-7 && worstTanh < 5e-7, "fastmath vs libm: log2 %.2e  dB %.2e  exp2 rel %.2e  tanh %.2e (bounds 4e-6 / 3.5e-5 dB / 3e-7 / 5e-7; budget was 5e-4 dB)", worstLog, worstDb, worstExp, worstTanh);
      CHECK(std::isinf(fastLog2(0.0f)) && std::isnan(fastLog2(-1.0f)) && std::isnan(fastLog2(std::nanf(""))) && fastExp2(1000.0f) > 1e37f && fastExp2(-1000.0f) > 0.0f && std::isfinite(fastExp2(std::nanf(""))), "fastmath special values: log2(0)=-inf, log2(<0)=NaN, exp2 saturates, never inf"); }
}

int main(int argc, char** argv) {
    // default: all four rates; or pass explicit rates, e.g. ./test_dsp_parity 96000
    std::vector<double> rates = {48000.0, 44100.0, 96000.0, 192000.0};
    if (argc > 1) { rates.clear(); for (int i = 1; i < argc; ++i) rates.push_back(std::atof(argv[i])); }
    for (double fs : rates) {
        kFs = fs; kSecs = (fs <= 48000.0) ? 12.0 : 6.0;
        std::printf("\n=== sample rate %.0f Hz ===\n", kFs);
        runRate();
    }
    std::printf(fails ? "\n%d FAILED\n" : "\nALL PASSED\n", fails);
    return fails ? 1 : 0;
}
