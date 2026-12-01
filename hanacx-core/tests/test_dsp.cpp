// HANAC-X DSP tests: measured behaviour, not just "it runs".
#include <cstdio>
#include <cmath>
#include <complex>
#include <vector>
#include <algorithm>
#include <thread>
#include <atomic>
#include "hanacx/dsp.hpp"
#include "hanacx/true_peak_limiter.hpp"
using namespace hanacx::dsp;
static int fails = 0;
#define CHECK(c, msg) do { bool ok_=(c); std::printf("%s  %s\n", ok_?"PASS":"FAIL", msg); if(!ok_) ++fails; } while(0)
static const double kFs = 48000.0;

// single-bin DFT amplitude of channel `ch` over [from, to)
static double toneAmp(const std::vector<float>& x, int ch, int nch, double f, double fs, size_t from, size_t to) {
    std::complex<double> acc = 0; const size_t N = to - from;
    for (size_t n = from; n < to; ++n) acc += (double)x[n * nch + ch] * std::polar(1.0, -2.0 * kPi * f * (double)n / fs);
    return 2.0 * std::abs(acc) / (double)N;
}
static std::vector<float> sine(double f, double amp, size_t frames, int ch, double fs = kFs) {
    std::vector<float> x(frames * ch);
    for (size_t n = 0; n < frames; ++n) for (int c = 0; c < ch; ++c) x[n * ch + c] = (float)(amp * std::sin(2 * kPi * f * (double)n / fs));
    return x;
}
static double db(double x) { return 20 * std::log10(std::max(x, 1e-12)); }
static void runChain(DspChain& ch, std::vector<float>& x, int nch, int block) {
    for (size_t p = 0; p < x.size() / nch; p += block) ch.process(&x[p * nch], (int)std::min<size_t>(block, x.size() / nch - p));
}
static DspParams eqOnly(std::initializer_list<EqBandParams> bands, float pre = 0, bool autoPre = false) {
    DspParams p; p.masterOn = true; p.eqOn = true; p.eq.preampDb = pre; p.eq.autoPreamp = autoPre; int i = 0;
    for (auto b : bands) p.eq.band[i++] = b;
    return p;
}

int main() {
    DenormalGuard dg;
    // 1) biquad design: measured gain at centre / shelves / filters match the request
    {
        auto pk = designBiquad(FilterType::Peak, kFs, 1000, 6.0, 1.0);
        CHECK(std::fabs(biquadMagnitudeDb(pk, kFs, 1000) - 6.0) < 0.01, "peak +6 dB @1k: gain exact at centre");
        CHECK(std::fabs(biquadMagnitudeDb(pk, kFs, 20)) < 0.1 && std::fabs(biquadMagnitudeDb(pk, kFs, 20000)) < 0.3, "peak: skirts return to 0 dB");
        auto ls = designBiquad(FilterType::LowShelf, kFs, 200, 8.0, 0.707), hs = designBiquad(FilterType::HighShelf, kFs, 6000, -5.0, 0.707);
        CHECK(std::fabs(biquadMagnitudeDb(ls, kFs, 20) - 8.0) < 0.1 && std::fabs(biquadMagnitudeDb(ls, kFs, 10000)) < 0.1, "low shelf +8 dB");
        CHECK(std::fabs(biquadMagnitudeDb(hs, kFs, 20000) + 5.0) < 0.3 && std::fabs(biquadMagnitudeDb(hs, kFs, 100)) < 0.1, "high shelf -5 dB");
        auto hp = designBiquad(FilterType::HighPass, kFs, 100, 0, 0.7071);
        CHECK(std::fabs(biquadMagnitudeDb(hp, kFs, 100) + 3.0) < 0.1, "high-pass -3 dB at cutoff");
    }
    // 2) EQ in the chain: time-domain measurement matches the analytic curve; all block sizes identical
    {
        EqBandParams b; b.on = true; b.type = (int)FilterType::Peak; b.freq = 2000; b.gainDb = 9; b.q = 2;
        DspChain ch; ch.prepare(kFs, 2); ch.publish(eqOnly({b})); auto x = sine(2000, 0.1, 48000, 2); runChain(ch, x, 2, 480);
        const double g = db(toneAmp(x, 0, 2, 2000, kFs, 24000, 48000) / 0.1);
        std::printf("   EQ +9 dB @2k measured %.3f dB\n", g);
        CHECK(std::fabs(g - 9.0) < 0.05, "EQ: +9 dB @2 kHz measured in the time domain within 0.05 dB");
        auto y = sine(500, 0.1, 48000, 2); DspChain c2; c2.prepare(kFs, 2); c2.publish(eqOnly({b})); runChain(c2, y, 2, 480);
        CHECK(std::fabs(db(toneAmp(y, 1, 2, 500, kFs, 24000, 48000) / 0.1)) < 0.4, "EQ: untouched region stays flat (500 Hz within 0.4 dB)");
        auto a = sine(300, 0.3, 20000, 2), a2 = a; for (int i = 0; i < 20000 * 2; i += 7) a[i] += 0.05f * (float)std::sin(i * 0.37), a2[i] = a[i];
        DspChain r1, r2; r1.prepare(kFs, 2); r2.prepare(kFs, 2); r1.publish(eqOnly({b})); r2.publish(eqOnly({b}));
        runChain(r1, a, 2, 1); runChain(r2, a2, 2, 997);
        CHECK(a == a2, "chain output independent of callback size (1 vs 997 frames, bit-exact)");
    }
    // 3) auto headroom keeps boosted peaks under 0 dBFS
    {
        EqBandParams b; b.on = true; b.type = (int)FilterType::LowShelf; b.freq = 150; b.gainDb = 10; b.q = 0.7f;
        DspParams p = eqOnly({b}, 0, true); const float hr = ParametricEq::computeHeadroomDb(p.eq, kFs);
        std::printf("   auto headroom for +10 dB low shelf: %.2f dB\n", hr);
        CHECK(hr < -9.5f && hr > -10.5f, "auto preamp compensates the boost (~ -10 dB)");
        DspChain ch; ch.prepare(kFs, 2); ch.publish(p); auto x = sine(60, 0.99, 48000, 2); runChain(ch, x, 2, 480);
        float mx = 0; for (size_t i = 24000 * 2; i < x.size(); ++i) mx = std::max(mx, std::fabs(x[i]));
        CHECK(mx < 1.0f, "full-scale 60 Hz through +10 dB shelf does not exceed 0 dBFS");
    }
    // 4) bypass is bit-exact, toggling is click-free
    {
        DspChain ch; ch.prepare(kFs, 2); auto x = sine(1000, 0.5, 9600, 2), y = x; runChain(ch, y, 2, 480);
        CHECK(x == y, "default (off) chain is bit-exact pass-through");
        EqBandParams b; b.on = true; b.type = (int)FilterType::Peak; b.freq = 1000; b.gainDb = 12; b.q = 1;
        ch.publish(eqOnly({b})); auto z = sine(1000, 0.2, 48000, 2); runChain(ch, z, 2, 256);
        double maxStep = 0; for (size_t n = 1; n < 48000; ++n) maxStep = std::max(maxStep, (double)std::fabs(z[2 * n] - z[2 * (n - 1)]));
        DspParams off; ch.publish(off); auto w = sine(1000, 0.2, 48000, 2); runChain(ch, w, 2, 256);
        double maxStep2 = 0; for (size_t n = 1; n < 48000; ++n) maxStep2 = std::max(maxStep2, (double)std::fabs(w[2 * n] - w[2 * (n - 1)]));
        const double ideal = 0.2 * 2 * kPi * 1000 / kFs * 4.0;     // +12 dB sine steepest slope
        std::printf("   max sample step on enable %.4f / disable %.4f (steady-state limit %.4f)\n", maxStep, maxStep2, ideal);
        CHECK(maxStep < ideal * 1.2 && maxStep2 < ideal * 1.2, "enable/disable crossfade: no click (step stays below steady-state slope)");
    }
    // 5) crossover: three bands sum flat, bands split where they should
    {
        Crossover3 xo; xo.prepare(kFs, 1, 200, 3000);
        double worst = 0;
        for (double f : {30.0, 80.0, 200.0, 500.0, 1200.0, 3000.0, 5000.0, 12000.0}) {
            xo.reset(); const int N = 48000; auto x = sine(f, 0.5, N, 1);
            std::vector<float> lo(N), mi(N), hi(N), sum(N);
            for (int p = 0; p < N; p += 480) xo.split(&x[p], 480, &lo[p], &mi[p], &hi[p]);
            for (int n = 0; n < N; ++n) sum[n] = lo[n] + mi[n] + hi[n];
            worst = std::max(worst, std::fabs(db(toneAmp(sum, 0, 1, f, kFs, 24000, 48000) / 0.5)));
            if (f == 80.0) CHECK(toneAmp(lo, 0, 1, f, kFs, 24000, 48000) > 0.45 && toneAmp(hi, 0, 1, f, kFs, 24000, 48000) < 0.001, "crossover: 80 Hz lives in the low band");
            if (f == 1200.0) CHECK(toneAmp(mi, 0, 1, f, kFs, 24000, 48000) > 0.45 && toneAmp(lo, 0, 1, f, kFs, 24000, 48000) < 0.01, "crossover: 1.2 kHz lives in the mid band");
        }
        std::printf("   crossover sum flatness worst |dev| = %.4f dB\n", worst);
        CHECK(worst < 0.05, "LR4 3-band sum is flat within 0.05 dB (30 Hz .. 12 kHz)");
    }
    // 6) compressor: static curve (ratio 4, threshold -20) and release
    {
        Compressor c; c.prepare(kFs); CompParams p; p.thresholdDb = -20; p.ratio = 4; p.attackMs = 1; p.releaseMs = 100; p.kneeDb = 0; c.setParams(p);
        auto x = sine(1000, dbToLin(-8.0), 48000, 1); c.process(x.data(), 48000, 1);
        const double out = db(toneAmp(x, 0, 1, 1000, kFs, 24000, 48000));
        std::printf("   comp: in -8 dBFS -> out %.2f dBFS (ideal -17.0)\n", out);
        CHECK(std::fabs(out - (-17.0)) < 0.35, "compressor static curve: -8 dB in, T=-20, 4:1 -> -17 dB out (+-0.35, peak-detector ripple)");
        auto lo = sine(1000, dbToLin(-30.0), 24000, 1); c.process(lo.data(), 24000, 1);       // 500 ms of quiet after the loud part
        const double rel = db(toneAmp(lo, 0, 1, 1000, kFs, 12000, 24000) / dbToLin(-30.0));
        CHECK(std::fabs(rel) < 1.0, "compressor: release recovers to < 1 dB residual within 500 ms (tau = 100 ms)");
        Compressor c2; c2.prepare(kFs); CompParams q; q.thresholdDb = -20; q.ratio = 4; q.kneeDb = 12; q.attackMs = 0.5; c2.setParams(q);
        auto k = sine(1000, dbToLin(-20.0), 48000, 1); c2.process(k.data(), 48000, 1);
        const double ko = db(toneAmp(k, 0, 1, 1000, kFs, 24000, 48000));
        CHECK(ko < -20.0 && ko > -23.0, "soft knee: at threshold already ~1 dB-ish reduction, continuous");
    }
    // 7) multiband compressor: loud bass is tamed, quiet highs untouched
    {
        DspParams p; p.masterOn = true; p.mbcOn = true;
        p.mbc.band[0].thresholdDb = -30; p.mbc.band[0].ratio = 6; p.mbc.band[0].attackMs = 2;
        p.mbc.band[1].ratio = 1; p.mbc.band[2].ratio = 1;
        DspChain ch; ch.prepare(kFs, 2); ch.publish(p);
        const size_t N = 96000; auto x = sine(80, 0.5, N, 2); auto h = sine(8000, 0.02, N, 2); for (size_t i = 0; i < x.size(); ++i) x[i] += h[i];
        runChain(ch, x, 2, 480);
        const double bass = db(toneAmp(x, 0, 2, 80, kFs, N / 2, N) / 0.5), hi = db(toneAmp(x, 0, 2, 8000, kFs, N / 2, N) / 0.02);
        std::printf("   mbc: 80 Hz %.2f dB, 8 kHz %.2f dB, GR low %.1f dB\n", bass, hi, ch.meter(kGrLow));
        CHECK(bass < -8.0, "multiband: 80 Hz at -6 dBFS (T=-30, 6:1) reduced by > 8 dB");
        CHECK(std::fabs(hi) < 0.3, "multiband: 8 kHz band untouched (< 0.3 dB) while bass is compressed");
        CHECK(ch.meter(kGrLow) > 8.0f && ch.meter(kGrHigh) < 0.01f, "multiband: GR meters report low band only");
    }
    // 8) stereo: width 0 = mono, width 2 doubles side, bass mono removes side below fc
    {
        DspParams p; p.masterOn = true; p.stereoOn = true; p.stereo.width = 0.0f;
        DspChain ch; ch.prepare(kFs, 2); ch.publish(p);
        std::vector<float> x(48000 * 2); for (int n = 0; n < 48000; ++n) { x[2*n] = 0.3f * (float)std::sin(2*kPi*440*n/kFs); x[2*n+1] = 0.3f * (float)std::sin(2*kPi*660*n/kFs); }
        runChain(ch, x, 2, 480); double d = 0; for (int n = 24000; n < 48000; ++n) d = std::max(d, (double)std::fabs(x[2*n] - x[2*n+1]));
        CHECK(d < 1e-6, "width 0: L == R (mono)");
        DspParams p2; p2.masterOn = true; p2.stereoOn = true; p2.stereo.width = 2.0f;
        DspChain c2; c2.prepare(kFs, 2); c2.publish(p2);
        std::vector<float> y(48000 * 2); for (int n = 0; n < 48000; ++n) { y[2*n] = 0.2f * (float)std::sin(2*kPi*1000*n/kFs); y[2*n+1] = -0.2f * (float)std::sin(2*kPi*1000*n/kFs); }
        runChain(c2, y, 2, 480); CHECK(std::fabs(toneAmp(y, 0, 2, 1000, kFs, 24000, 48000) - 0.4) < 0.002, "width 2: pure side signal doubles (+6 dB)");
        DspParams p3; p3.masterOn = true; p3.stereoOn = true; p3.stereo.bassMonoHz = 120.0f;
        DspChain c3; c3.prepare(kFs, 2); c3.publish(p3);
        std::vector<float> z(96000 * 2); for (int n = 0; n < 96000; ++n) { float s = (float)std::sin(2*kPi*40*n/kFs), t = (float)std::sin(2*kPi*2000*n/kFs); z[2*n] = 0.2f * (s + t); z[2*n+1] = -0.2f * (s + t); }
        runChain(c3, z, 2, 480);
        const double a40 = toneAmp(z, 0, 2, 40, kFs, 48000, 96000), a2k = toneAmp(z, 0, 2, 2000, kFs, 48000, 96000);
        std::printf("   bass-mono 120 Hz: side @40 Hz %.4f (was .2), @2k %.4f\n", a40, a2k);
        CHECK(a40 < 0.2 * 0.2 && std::fabs(a2k - 0.2) < 0.003, "bass mono: 40 Hz side cut by >14 dB, 2 kHz side intact");
    }
    // 9) crossfeed: centre keeps level, left-only leaks low band (~ -6 dB) and almost nothing at HF
    {
        DspParams p; p.masterOn = true; p.crossfeedOn = true; p.cf.levelDb = -6; p.cf.cutoffHz = 700; p.cf.delayUs = 0;
        auto lvl = [&](double f, bool leftOnly, int outCh) {
            DspChain ch; ch.prepare(kFs, 2); ch.publish(p); const int N = 48000; std::vector<float> x(N * 2);
            for (int n = 0; n < N; ++n) { float v = 0.2f * (float)std::sin(2*kPi*f*n/kFs); x[2*n] = v; x[2*n+1] = leftOnly ? 0.0f : v; }
            runChain(ch, x, 2, 480); return toneAmp(x, outCh, 2, f, kFs, 24000, 48000) / 0.2; };
        double worst = 0; for (double f : {100.0, 700.0, 3000.0, 12000.0}) worst = std::max(worst, std::fabs(db(lvl(f, false, 0))));
        CHECK(worst < 0.1, "crossfeed: centred signal level unchanged (delay 0)");
        const double leakLo = db(lvl(100, true, 1)), leakHi = db(lvl(8000, true, 1));
        std::printf("   crossfeed leak: 100 Hz %.2f dB, 8 kHz %.2f dB\n", leakLo, leakHi);
        CHECK(std::fabs(leakLo + 6.0) < 0.5, "crossfeed: left-only 100 Hz appears in right ear at ~ -6 dB");
        CHECK(leakHi < -35.0, "crossfeed: 8 kHz stays separated (< -35 dB leak)");
    }
    // 10) noise-shaped dither: flat-ish unbiased, in-band noise lower than TPDF
    {
        auto noiseBand = [&](DitherMode m, double flo, double fhi) {
            NoiseShapedDither d; d.prepare(kFs, 1, m); const int N = 1 << 17; std::vector<float> e(N);
            double mean = 0;
            for (int n = 0; n < N; ++n) { const float x = 0.3f / 32768.0f + 0.1f * (float)std::sin(2*kPi*997*n/kFs); const int q = d.quantize(x, 0, 16); e[n] = (float)((double)q - (double)x * 32768.0); mean += e[n]; }
            (void)mean; double acc = 0; int cnt = 0;
            for (double f = flo; f < fhi; f += 100.0) { const double a = toneAmp(e, 0, 1, f, kFs, 0, N); acc += a * a; ++cnt; }
            return 10 * std::log10(acc / cnt);
        };
        const double t = noiseBand(DitherMode::Tpdf, 2000, 6000), l = noiseBand(DitherMode::Light, 2000, 6000), dp = noiseBand(DitherMode::Deep, 2000, 6000);
        const double th = noiseBand(DitherMode::Tpdf, 18000, 23000), dh = noiseBand(DitherMode::Deep, 18000, 23000);
        std::printf("   noise 2-6 kHz: TPDF %.1f, Light %.1f, Deep %.1f dB;  18-23 kHz: TPDF %.1f, Deep %.1f dB\n", t, l, dp, th, dh);
        CHECK(l < t - 6.0 && dp < t - 12.0, "noise shaping: 2-6 kHz noise down >= 6 dB (Light) and >= 12 dB (Deep) vs TPDF");
        CHECK(dh > th, "noise shaping: the removed noise moved to HF (as designed)");
        NoiseShapedDither d; d.prepare(kFs, 2, DitherMode::Deep);
        CHECK(d.quantize(2.0f, 0, 16) == 32767 && d.quantize(-2.0f, 1, 16) == -32768 && d.quantize(NAN, 0, 16) == 0, "shaped quantiser: clamps, NaN -> 0");
        int64_t sum = 0; const int M = 200000; for (int i = 0; i < M; ++i) sum += d.quantize(0.3f / 32768.0f, 0, 16);
        CHECK(std::fabs((double)sum / M - 0.3) < 0.02, "shaped dither keeps sub-LSB DC (mean ~0.3 LSB)");
    }
    // 11) loudness: 997 Hz stereo at -20 dBFS reads ~ -20 LUFS; gating ignores silence
    {
        { const BiquadCoef k = LoudnessMeter::kWeightShelf(48000.0);   // coefficients printed in BS.1770-4 Table 1
          CHECK(std::fabs(k.b0 - 1.53512485958697) < 1e-9 && std::fabs(k.b1 + 2.69169618940638) < 1e-9 && std::fabs(k.b2 - 1.19839281085285) < 1e-9 &&
                std::fabs(k.a1 + 1.69065929318241) < 1e-9 && std::fabs(k.a2 - 0.73248077421585) < 1e-9, "K-weighting shelf @48k equals the BS.1770-4 table coefficients"); }
        LoudnessMeter m; m.prepare(kFs, 2); auto x = sine(997, 0.1, 48000 * 6, 2); m.process(x.data(), 48000 * 6);
        std::printf("   LUFS: M %.2f  S %.2f  I %.2f (want -20.0)\n", m.momentaryLufs(), m.shortTermLufs(), m.integratedLufs());
        CHECK(std::fabs(m.momentaryLufs() + 20.0) < 0.03 && std::fabs(m.shortTermLufs() + 20.0) < 0.03 && std::fabs(m.integratedLufs() + 20.0) < 0.03,
              "BS.1770: 997 Hz, -20 dBFS stereo = -20.0 LUFS (M/S/I within 0.03)");
        std::vector<float> sil(48000 * 10 * 2, 0.0f); m.process(sil.data(), 48000 * 10);
        CHECK(std::fabs(m.integratedLufs() + 20.0) < 0.3, "integrated loudness: silence is gated out");
        LoudnessMeter m2; m2.prepare(44100, 2); auto y = sine(997, 0.1, 44100 * 4, 2, 44100.0); m2.process(y.data(), 44100 * 4);
        CHECK(std::fabs(m2.momentaryLufs() + 20.0) < 0.03, "K-weighting derived correctly at 44.1 kHz too");
    }
    // 12) resampler
    {
        auto run = [&](double fin, double fout, double tone, Resampler::Quality q, double amp, std::vector<float>& out) {
            Resampler r; r.prepare(fin, fout, 1, q, 4096); const size_t N = (size_t)(fin * 2); auto x = sine(tone, amp, N, 1, fin);
            out.clear(); std::vector<float> o(r.maxOutFrames(1000));
            for (size_t p = 0; p < N; p += 1000) { const int n = (int)std::min<size_t>(1000, N - p); const int k = r.process(&x[p], n, o.data()); out.insert(out.end(), o.begin(), o.begin() + k); }
        };
        std::vector<float> y;
        run(44100, 48000, 1000, Resampler::High, 0.5, y);
        // compare with the ideal sine sampled at the output instants: error = residual (THD+N + alias + interpolation)
        double err = 0, sig = 0; size_t lo = 20000, hi = y.size() - 200;
        for (size_t n = lo; n < hi; ++n) { const double ref = 0.5 * std::sin(2 * kPi * 1000 * (double)n / 48000.0); err += (y[n] - ref) * (y[n] - ref); sig += ref * ref; }
        std::printf("   44.1->48k 1 kHz: error %.1f dB rel. signal\n", 10 * std::log10(err / sig));
        CHECK(10 * std::log10(err / sig) < -110.0, "resampler High 44.1->48k: residual < -110 dB (exact time alignment)");
        run(44100, 48000, 20000, Resampler::High, 0.5, y);
        CHECK(std::fabs(db(toneAmp(y, 0, 1, 20000, 48000.0, 20000, y.size() - 200) / 0.5)) < 0.2, "resampler: 20 kHz passband flat within 0.2 dB");
        run(96000, 48000, 30000, Resampler::High, 0.5, y);   // 30 kHz is above the 24 kHz target Nyquist: must be rejected, not aliased to 18 kHz
        const double alias = toneAmp(y, 0, 1, 18000, 48000.0, 20000, y.size() - 200);
        std::printf("   96->48k: 30 kHz tone aliased to 18 kHz at %.1f dB\n", db(alias / 0.5));
        CHECK(db(alias / 0.5) < -100.0, "resampler 96->48k: 30 kHz alias rejected by > 100 dB");
        run(48000, 96000, 5000, Resampler::Good, 0.5, y);
        double e2 = 0, s2 = 0; for (size_t n = 20000; n < y.size() - 400; ++n) { const double ref = 0.5 * std::sin(2 * kPi * 5000 * (double)n / 96000.0); e2 += (y[n] - ref) * (y[n] - ref); s2 += ref * ref; }
        CHECK(10 * std::log10(e2 / s2) < -90.0, "resampler Good 48->96k: residual < -90 dB");
        Resampler r; r.prepare(44100, 48000, 2, Resampler::High, 480); std::vector<float> in(480 * 2, 0.25f), o(r.maxOutFrames(480) * 2); size_t t1 = 0, t2 = 0;
        for (int i = 0; i < 400; ++i) t1 += (size_t)r.process(in.data(), 480, o.data());
        for (int i = 0; i < 400; ++i) t2 += (size_t)r.process(in.data(), 480, o.data());
        std::printf("   resampler: 2nd 192k-frame span produced %zu frames (exact %.2f)\n", t2, 400.0 * 480 * 48000.0 / 44100.0);
        CHECK(std::fabs((double)t2 - 400.0 * 480 * 48000.0 / 44100.0) < 2.5, "resampler: steady-state output count tracks the exact ratio (no drift)");
        CHECK(t1 > 0 && r.latencyFrames() == 64, "resampler: latency reported (64 input frames at High)");
    }
    // 13) mailbox: concurrent publish/poll never tears
    {
        struct Big { int a[64]; }; Mailbox<Big> mb; std::atomic<bool> stop{false}, bad{false};
        std::thread w([&] { for (int i = 1; i < 300000; ++i) { Big b; for (int k = 0; k < 64; ++k) b.a[k] = i; mb.write(b); } stop = true; });
        std::thread r([&] { Big b; int last = 0; while (!stop) if (mb.poll(b)) { for (int k = 1; k < 64; ++k) if (b.a[k] != b.a[0]) bad = true; if (b.a[0] < last) bad = true; last = b.a[0]; } });
        w.join(); r.join(); CHECK(!bad, "mailbox: 300k concurrent updates, no torn or out-of-order reads");
    }
    // 14) robustness: NaN/Inf input, extreme params, mono stream
    {
        DspParams p; p.masterOn = true; p.eqOn = p.mbcOn = p.stereoOn = p.crossfeedOn = true;
        for (int i = 0; i < kEqBands; ++i) { p.eq.band[i].on = true; p.eq.band[i].type = 1 + i % 8; p.eq.band[i].freq = 60.0f * (i + 1) * (i + 1); p.eq.band[i].gainDb = (i % 2) ? 12.0f : -12.0f; p.eq.band[i].q = 0.5f + i; }
        DspChain ch; ch.prepare(kFs, 2); ch.publish(p); std::vector<float> x(48000 * 2); for (size_t i = 0; i < x.size(); ++i) x[i] = 0.7f * (float)std::sin(i * 0.05);
        x[1000] = NAN; x[5000] = INFINITY; runChain(ch, x, 2, 333); bool fin = true; for (float v : x) fin = fin && std::isfinite(v);
        CHECK(fin, "full chain: NaN/Inf input never reaches the output");
        DspChain m; m.prepare(kFs, 1); m.publish(p); std::vector<float> y(48000); for (size_t i = 0; i < y.size(); ++i) y[i] = 0.5f * (float)std::sin(i * 0.1);
        runChain(m, y, 1, 480); bool f2 = true; for (float v : y) f2 = f2 && std::isfinite(v);
        CHECK(f2, "mono stream: chain runs (stereo modules skipped)");
        float arr[layout::kCount] = {}; DspParams d; CHECK(!decodeParams(arr, layout::kCount, d), "decode: wrong version rejected");
        arr[0] = 5.0f; arr[layout::kEqOn] = 1; arr[layout::kEqBase + 2] = NAN; arr[layout::kEqBase + 3] = 1e9f; arr[layout::kEqBase] = 1;
        CHECK(decodeParams(arr, layout::kCount, d) && d.eq.band[0].freq == 1000.0f && d.eq.band[0].gainDb == 24.0f, "decode: NaN -> default, out-of-range clamped");
        CHECK(!decodeParams(arr, 10, d), "decode: short array rejected");
    }
    // 15) whole output path as the engine runs it: chain -> true-peak limiter -> shaped 16-bit dither. Hot EQ without auto-headroom must still not exceed -1 dBTP.
    {
        EqBandParams b; b.on = true; b.type = (int)FilterType::Peak; b.freq = 100; b.gainDb = 12; b.q = 0.8f;
        DspParams p = eqOnly({b}, 0, false); DspChain ch; ch.prepare(kFs, 2); ch.publish(p);
        hanacx::TruePeakLimiter lim; lim.prepare(kFs, 2, -1.0f); NoiseShapedDither dz; dz.prepare(kFs, 2, DitherMode::Light);
        const size_t N = 96000; auto x = sine(100, 0.9, N, 2); double worst = 0; int clips = 0;
        for (size_t pos = 0; pos < N; pos += 480) {
            ch.process(&x[pos * 2], 480); lim.processInterleaved(&x[pos * 2], 480);
            if (pos > 24000) for (int i = 0; i < 960; ++i) { const int32_t q = dz.quantize(x[pos * 2 + i], i & 1, 16); worst = std::max(worst, (double)std::abs(q) / 32768.0); clips += (q == 32767 || q == -32768); }
        }
        std::printf("   end-to-end: +12 dB hot bass, peak after limiter+dither %.3f dBFS, clipped samples %d\n", db(worst), clips);
        CHECK(clips == 0 && worst < 0.92, "end-to-end: chain + limiter + shaped dither: no clipping, peak <= -0.7 dBFS");
    }
    // 9) v3: monitor gain survives bypass; de-esser cuts sibilance only; exciter adds harmonics, bypassed it is bit-exact
    {
        DspParams p; p.masterOn = false; p.outputGainDb = -6.0f;
        DspChain ch; ch.prepare(kFs, 2); ch.publish(p);
        auto x = sine(1000, 0.5, 48000, 2); runChain(ch, x, 2, 480);
        CHECK(std::fabs(db(toneAmp(x, 0, 2, 1000, kFs, 24000, 48000) / 0.5) + 6.0) < 0.1, "bypass: monitor gain -6 dB still applied");
        DspParams q; q.masterOn = true; q.deEsserOn = true; q.deEsser.on = true; q.deEsser.thresholdDb = -30.0f; q.deEsser.depthDb = 8.0f;
        DspChain d; d.prepare(kFs, 2); d.publish(q);
        auto hi = sine(7000, 0.3, 48000, 2), lo = sine(300, 0.3, 48000, 2); runChain(d, hi, 2, 480);
        DspChain d2; d2.prepare(kFs, 2); d2.publish(q); runChain(d2, lo, 2, 480);
        const double gh = db(toneAmp(hi, 0, 2, 7000, kFs, 36000, 48000) / 0.3), gl = db(toneAmp(lo, 0, 2, 300, kFs, 36000, 48000) / 0.3);
        std::printf("   de-esser: 7 kHz %.2f dB, 300 Hz %.2f dB\n", gh, gl);
        CHECK(gh < -3.0 && std::fabs(gl) < 0.5, "de-esser: sibilant tone reduced, low tone untouched");
        DspParams e; e.masterOn = true; e.exciterOn = true; e.exciter.on = true; e.exciter.amount = 1.0f; e.exciter.freqHz = 120.0f; e.exciter.warmth = 0.8f;
        DspChain ex; ex.prepare(kFs, 2); ex.publish(e);
        auto b = sine(60, 0.3, 96000, 2); runChain(ex, b, 2, 480);
        CHECK(toneAmp(b, 0, 2, 120, kFs, 48000, 96000) > 0.002 && toneAmp(b, 0, 2, 180, kFs, 48000, 96000) > 0.002, "exciter: 2nd/3rd harmonics of a 60 Hz tone appear");
        DspParams off; off.masterOn = true; DspChain o; o.prepare(kFs, 2); o.publish(off);
        auto c = sine(60, 0.3, 4800, 2); auto c0 = c; runChain(o, c, 2, 480);
        CHECK(c == c0, "v3 modules off: bit-exact pass-through");
    }
    {   // v4: glue stage must equal an independent scalar port of the web AudioWorklet formulas (aura-master)
        auto ref = [&](std::vector<float> x, double amount, double atMs, double rlMs, double mix, double scHz, double mkDb) {
            const double thG = -8 - amount * 0.16, rat = 1 + amount / 100 * 2.5, ea = 1 - std::exp(-1 / (kFs * atMs / 1000)), er = 1 - std::exp(-1 / (kFs * rlMs / 1000));
            const double sa = 1 - std::exp(-2 * kPi * scHz / kFs), mk = std::pow(10.0, mkDb / 20); double sc[2] = {0, 0}, env = 0;
            for (size_t i = 0; i + 1 < x.size(); i += 2) {
                for (int c = 0; c < 2; ++c) sc[c] += sa * (x[i + c] - sc[c]);
                const double lv = std::max(std::fabs(x[i] - sc[0]), std::fabs(x[i + 1] - sc[1]));
                env += (lv > env ? ea : er) * (lv - env);
                const double ov = 20 * std::log10(env + 1e-9) - thG, gr = (ov < -3 ? 0 : (ov > 3 ? ov : (ov + 3) * (ov + 3) / 12)) * (1 - 1 / rat);
                const double gd = (1 + (std::pow(10.0, -gr / 20) - 1) * mix) * mk;
                x[i] = (float)(x[i] * gd); x[i + 1] = (float)(x[i + 1] * gd);
            }
            return x;
        };
        auto mkx = [&] { std::vector<float> x(96000 * 2); unsigned r = 7; for (size_t i = 0; i < x.size(); i += 2) { r = r * 1664525u + 1013904223u;
            const double a = 0.55 * std::sin(2 * kPi * 90 * (i / 2) / kFs) + 0.25 * std::sin(2 * kPi * 2500 * (i / 2) / kFs) + ((int)(r >> 16) % 2000 - 1000) / 8000.0;
            x[i] = (float)(a * (0.4 + 0.6 * std::fabs(std::sin(2 * kPi * 2 * (i / 2) / kFs)))); x[i + 1] = (float)(a * 0.8); } return x; };
        auto runGlue = [&](float amount, float at, float rl, float mix, float sc, float mk) {
            DspParams p; p.masterOn = true; p.glueOn = true; p.glue.amount = amount; p.glue.attackMs = at; p.glue.releaseMs = rl; p.glue.mix = mix; p.glue.scHz = sc; p.glue.makeupDb = mk;
            DspChain ch; ch.prepare(kFs, 2); ch.publish(p); auto y = mkx(); runChain(ch, y, 2, 480); return y; };
        auto maxDiff = [](const std::vector<float>& a, const std::vector<float>& b, size_t from) { double m = 0; for (size_t i = from; i < a.size(); ++i) m = std::max(m, (double)std::fabs(a[i] - b[i])); return m; };
        const size_t skip = 2 * 2400;                                   // the 8 ms gate fade-in is not part of the comparison
        auto g1 = runGlue(70, 12, 220, 1.0f, 20, 0), r1 = ref(mkx(), 70, 12, 220, 1.0, 20, 0);
        CHECK(maxDiff(g1, r1, skip) < 2e-5, "glue: matches the web worklet formulas (amount 70, mix 100 %, sidechain 20 Hz)");
        auto g2 = runGlue(55, 4, 90, 0.4f, 180, 3), r2 = ref(mkx(), 55, 4, 90, 0.4, 180, 3);
        CHECK(maxDiff(g2, r2, skip) < 2e-5, "glue: matches with parallel mix 40 %, sidechain 180 Hz, +3 dB makeup");
        auto in = mkx(); auto g0 = runGlue(70, 12, 220, 0.0f, 20, 0);
        CHECK(maxDiff(g0, in, skip) < 1e-6, "glue: mix 0 % = untouched signal");
        auto gLo = runGlue(80, 10, 200, 1.0f, 20, 0), gHi = runGlue(80, 10, 200, 1.0f, 300, 0);
        auto rmsOf = [&](const std::vector<float>& v) { double e = 0; size_t n = 0; for (size_t i = skip; i < v.size(); i += 2) { e += (double)v[i] * v[i]; ++n; } return std::sqrt(e / n); };
        CHECK(rmsOf(gHi) > rmsOf(gLo) * 1.01, "glue: sidechain high-pass 300 Hz lets heavy bass pump the mix less than 20 Hz");
        auto gm = runGlue(70, 12, 220, 1.0f, 20, 6), g00 = runGlue(70, 12, 220, 1.0f, 20, 0);
        CHECK(std::fabs(rmsOf(gm) / rmsOf(g00) - 1.9953) < 0.01, "glue: makeup +6 dB scales the output by 1.995x");
        auto ga = runGlue(0, 12, 220, 1.0f, 20, 9); CHECK(maxDiff(ga, in, skip) < 1e-6, "glue: amount 0 = bypass (makeup is part of the stage)");
        DspParams pm; pm.masterOn = true; pm.glueOn = true; pm.glue.amount = 90; DspChain cm; cm.prepare(kFs, 2); cm.publish(pm); auto xm = mkx(); runChain(cm, xm, 2, 480);
        float mt[kMeterCount]; cm.readMeters(mt); CHECK(mt[kGlueGr] > 1.0f, "glue: gain-reduction meter reports activity");
        float arr[layout::kCount] = {}; arr[0] = 5.0f; arr[layout::kGlueOn] = 1; arr[layout::kGlueAmount] = 250; arr[layout::kGlueMix] = NAN; arr[layout::kGlueSc] = 9999; DspParams d;
        CHECK(decodeParams(arr, layout::kCount, d) && d.glueOn && d.glue.amount == 100 && d.glue.mix == 1.0f && d.glue.scHz == 1000, "glue: decode clamps amount / sidechain, NaN -> default");
    }
    // 12) vocal saturation ("Vocal Drive") + doubler (include/hanacx/dsp/vocal.hpp)
    {
        auto satParams = [](float drive, float warmth, float mix = 1.0f, float lo = 180.0f, float hi = 6000.0f) {
            DspParams p; p.masterOn = true; p.vocalSatOn = true; p.vocalSat.on = true; p.vocalSat.drive = drive; p.vocalSat.warmth = warmth;
            p.vocalSat.mix = mix; p.vocalSat.lowHz = lo; p.vocalSat.highHz = hi; return p; };
        auto dblParams = [](float amount, float timeMs, float depth, float spread) {
            DspParams p; p.masterOn = true; p.doublerOn = true; p.doubler.on = true; p.doubler.amount = amount; p.doubler.timeMs = timeMs;
            p.doubler.depth = depth; p.doubler.spread = spread; return p; };
        auto maxDiffV = [](const std::vector<float>& a, const std::vector<float>& b, size_t from = 0) { double m = 0; for (size_t i = from; i < a.size(); ++i) m = std::max(m, (double)std::fabs(a[i] - b[i])); return m; };
        auto noiseMix = [](size_t frames, unsigned seed) { std::vector<float> x(frames * 2); unsigned r = seed;
            for (size_t i = 0; i < x.size(); i += 2) { r = r * 1664525u + 1013904223u; const size_t n = i / 2;
                const double a = 0.3 * std::sin(2 * kPi * 440 * n / kFs) + 0.15 * std::sin(2 * kPi * 1320 * n / kFs) + ((int)(r >> 16) % 2000 - 1000) / 12000.0;
                x[i] = x[i + 1] = (float)a; }
            return x; };
        const size_t A = 48000, B = 96000;

        // saturation: drive 0 / module off = exact passthrough
        { auto x = noiseMix(48000, 3), in = x; DspChain c; c.prepare(kFs, 2); c.publish(satParams(0.0f, 0.5f)); runChain(c, x, 2, 480);
          CHECK(maxDiffV(x, in) < 1e-7, "vocal sat: drive 0 = untouched signal"); }
        // saturation: harmonic structure of a 1 kHz tone
        auto satTone = [&](double f, double amp, DspParams p, int nch = 2) { DspChain c; c.prepare(kFs, nch); c.publish(p); auto x = sine(f, amp, B, nch); runChain(c, x, nch, 480); return x; };
        { auto y = satTone(1000, 0.25, satParams(0.6f, 0.0f)); const double f1 = toneAmp(y, 0, 2, 1000, kFs, A, B) / 0.25, h2 = toneAmp(y, 0, 2, 2000, kFs, A, B) / 0.25, h3 = toneAmp(y, 0, 2, 3000, kFs, A, B) / 0.25;
          std::printf("   Vocal Drive 60%%, warmth 0: fundamental %+.2f dB, HD2 %.1f dB, HD3 %.1f dB\n", db(f1), db(h2 / f1), db(h3 / f1));
          CHECK(std::fabs(db(f1)) < 0.5, "vocal sat: loudness-matched, fundamental within 0.5 dB");
          CHECK(db(h3 / f1) > -26.0 && db(h3 / f1) < -10.0, "vocal sat: drive 60 % adds 3rd harmonic (-26..-10 dB)");
          CHECK(db(h2 / f1) < -100.0, "vocal sat: symmetric (warmth 0) = odd harmonics only"); }
        { auto y = satTone(1000, 0.25, satParams(0.6f, 0.8f)); const double f1 = toneAmp(y, 0, 2, 1000, kFs, A, B) / 0.25, h2 = toneAmp(y, 0, 2, 2000, kFs, A, B) / 0.25;
          std::printf("   Vocal Drive 60%%, warmth 80%%: HD2 %.1f dB\n", db(h2 / f1));
          CHECK(db(h2 / f1) > -30.0 && std::fabs(db(f1)) < 0.5, "vocal sat: warmth 80 % adds 2nd harmonic, level still matched"); }
        // saturation: bass stays clean, only the vocal band is processed
        { auto y = satTone(60, 0.3, satParams(1.0f, 0.0f)); const double f1 = toneAmp(y, 0, 2, 60, kFs, A, B) / 0.3, h3 = toneAmp(y, 0, 2, 180, kFs, A, B) / 0.3;
          CHECK(db(h3 / f1) < -45.0 && std::fabs(db(f1)) < 0.3, "vocal sat: 60 Hz bass stays clean (HD3 < -45 dB, level unchanged)"); }
        // saturation: anti-aliased (plain tanh of the same drive puts the 3rd harmonic of 9.7 kHz at -12.6 dB on 18.9 kHz)
        { auto y = satTone(9700, 0.3, satParams(1.0f, 0.0f, 1.0f, 180.0f, 10000.0f)); const double f1 = toneAmp(y, 0, 2, 9700, kFs, A, B), al = toneAmp(y, 0, 2, 48000 - 29100, kFs, A, B);
          std::printf("   9.7 kHz at full drive: alias on 18.9 kHz = %.1f dB (plain tanh: -12.6 dB)\n", db(al / f1));
          CHECK(db(al / f1) < -30.0, "vocal sat: ADAA keeps aliasing below -30 dB at full drive"); }
        // saturation: loudness stays matched on a complex signal; mix 0 = clean
        { auto in = noiseMix(48000 * 4, 7), y = in; DspChain c; c.prepare(kFs, 2); c.publish(satParams(1.0f, 0.5f)); runChain(c, y, 2, 480);
          double e0 = 0, e1 = 0; for (size_t i = 96000; i < in.size(); i += 2) { e0 += (double)in[i] * in[i]; e1 += (double)y[i] * y[i]; }
          const double dRms = 10 * std::log10(e1 / e0); std::printf("   Vocal Drive 100%%, warmth 50%% on a mixed signal: RMS %+.2f dB\n", dRms);
          CHECK(dRms > -0.3 && dRms < 1.5, "vocal sat: full drive changes the loudness of a mixed signal by < +1.5 dB");
          auto z = in; DspChain c0; c0.prepare(kFs, 2); c0.publish(satParams(1.0f, 0.5f, 0.0f)); runChain(c0, z, 2, 480);
          CHECK(maxDiffV(z, in, 2 * 48000) < 1e-6, "vocal sat: mix 0 % = untouched signal (after the 25 ms control smoothing)"); }
        // saturation: works from the centre only (a pure side signal is not touched), and on mono
        { std::vector<float> x(B * 2); for (size_t n = 0; n < B; ++n) { const float v = (float)(0.3 * std::sin(2 * kPi * 1000 * n / kFs)); x[n * 2] = v; x[n * 2 + 1] = -v; }
          auto in = x; DspChain c; c.prepare(kFs, 2); c.publish(satParams(1.0f, 0.5f)); runChain(c, x, 2, 480);
          CHECK(maxDiffV(x, in) < 2e-5 && maxDiffV(x, in, 2 * 24000) < 1e-9, "vocal sat: processes the centre only (L = -R passes untouched; < -90 dB while the warmth bias settles)"); }
        { auto y = satTone(1000, 0.25, satParams(0.8f, 0.0f), 1); std::vector<float> yy(y.size() * 2); for (size_t i = 0; i < y.size(); ++i) yy[i * 2] = y[i];
          const double f1 = toneAmp(yy, 0, 2, 1000, kFs, A, B), h3 = toneAmp(yy, 0, 2, 3000, kFs, A, B);
          CHECK(db(h3 / f1) > -30.0 && std::isfinite(f1), "vocal sat: mono stream is saturated too"); }
        // saturation + doubler: callback size does not change a single sample
        { DspParams p = satParams(0.7f, 0.4f); p.doublerOn = true; p.doubler = dblParams(0.8f, 24, 0.7f, 0.9f).doubler;
          auto x1 = noiseMix(48000, 5), x2 = x1; DspChain c1, c2; c1.prepare(kFs, 2); c2.prepare(kFs, 2); c1.publish(p); c2.publish(p); runChain(c1, x1, 2, 1); runChain(c2, x2, 2, 997);
          CHECK(maxDiffV(x1, x2) < 1e-6, "vocal sat + doubler: output independent of callback size (1 vs 997 frames)"); }
        // saturation: moving the Drive control does not click (the sweep never steps harder than the steady state at the target drive)
        { auto in = sine(1000, 0.25, B, 2), y = in, ref = in; DspChain c, cr; c.prepare(kFs, 2); cr.prepare(kFs, 2); c.publish(satParams(0.2f, 0.3f)); cr.publish(satParams(1.0f, 0.3f));
          for (size_t p0 = 0; p0 < B; p0 += 480) { if (p0 == 48000) c.publish(satParams(1.0f, 0.3f)); c.process(&y[p0 * 2], 480); cr.process(&ref[p0 * 2], 480); }
          double jRef = 0, jOut = 0; for (size_t n = 1; n < B; ++n) { jRef = std::max(jRef, (double)std::fabs(ref[n * 2] - ref[(n - 1) * 2])); jOut = std::max(jOut, (double)std::fabs(y[n * 2] - y[(n - 1) * 2])); }
          std::printf("   Drive 20%% -> 100%% sweep: max step %.4f (steady state at 100%%: %.4f)\n", jOut, jRef);
          CHECK(jOut < jRef * 1.1, "vocal sat: drive sweep 20 % -> 100 % is click-free"); }

        // doubler: amount 0 = untouched; delays of the two voices; stereo spread
        { auto x = noiseMix(48000, 9), in = x; DspChain c; c.prepare(kFs, 2); c.publish(dblParams(0.0f, 22, 0.5f, 0.8f)); runChain(c, x, 2, 480);
          CHECK(maxDiffV(x, in) < 1e-7, "doubler: amount 0 = untouched signal"); }
        { DspChain c; c.prepare(kFs, 2); c.publish(dblParams(1.0f, 22, 0.0f, 1.0f)); std::vector<float> pre(9600 * 2, 0.0f); runChain(c, pre, 2, 480);
          std::vector<float> x(48000 * 2, 0.0f); x[24000 * 2] = x[24000 * 2 + 1] = 0.5f; runChain(c, x, 2, 480);
          int pl = 0, pr = 0; double ml = 0, mr = 0; for (size_t n = 24001; n < 48000; ++n) { if (std::fabs(x[n * 2]) > ml) { ml = std::fabs(x[n * 2]); pl = (int)n - 24000; } if (std::fabs(x[n * 2 + 1]) > mr) { mr = std::fabs(x[n * 2 + 1]); pr = (int)n - 24000; } }
          std::printf("   doubler 22 ms: left voice %.2f ms, right voice %.2f ms\n", pl / 48.0, pr / 48.0);
          CHECK(std::fabs(pl / 48.0 - 18.92) < 0.5 && std::fabs(pr / 48.0 - 25.08) < 0.5, "doubler: voices sit at 0.86x / 1.14x of the set time (18.9 / 25.1 ms)"); }
        auto sideToMid = [&](double spread) { DspChain c; c.prepare(kFs, 2); c.publish(dblParams(1.0f, 22, 0.5f, (float)spread)); auto x = sine(1000, 0.3, B, 2); runChain(c, x, 2, 480);
            double em = 0, es = 0; for (size_t n = A; n < B; ++n) { const double m = 0.5 * (x[n * 2] + x[n * 2 + 1]), sd = 0.5 * (x[n * 2] - x[n * 2 + 1]); em += m * m; es += sd * sd; } return 10 * std::log10(es / em + 1e-20); };
        { const double s0 = sideToMid(0.0), s5 = sideToMid(0.5), s1 = sideToMid(1.0); std::printf("   doubler side/mid: spread 0 = %.1f dB, 50%% = %.1f dB, 100%% = %.1f dB\n", s0, s5, s1);
          CHECK(s0 < -100.0 && s5 > s0 && s1 > s5 && s1 > -14.0, "doubler: spread 0 = mono double, wider with every step, 100 % = clearly stereo"); }
        { auto in = noiseMix(48000 * 4, 11), y = in; for (size_t i = 0; i < in.size(); i += 2) { const float v = in[i] * 1.0f; y[i] = y[i + 1] = in[i + 1] = in[i] = v; }
          auto z = in; DspChain c; c.prepare(kFs, 2); c.publish(dblParams(1.0f, 22, 0.5f, 0.8f)); runChain(c, z, 2, 480);
          double e0 = 0, e1 = 0; for (size_t i = 96000; i < in.size(); i += 2) { e0 += (double)in[i] * in[i]; e1 += (double)z[i] * z[i]; }
          const double dRms = 10 * std::log10(e1 / e0); std::printf("   doubler 100%% on a mixed signal: RMS %+.2f dB\n", dRms);
          CHECK(dRms > 0.0 && dRms < 3.0, "doubler: full amount adds < 3 dB to a mixed signal"); }
        // doubler: mono compatibility is bounded by maths: |1 + g(e^-jw*tA + e^-jw*tB)| >= 1 - 2g, g = 0.2 * amount -> within -4.4 .. +2.9 dB at ANY spread
        { double worst = 0, best = 0;
          for (double spread : {0.0, 0.5, 1.0}) for (double f = 200; f <= 6000; f += 100) {
              DspChain c; c.prepare(kFs, 2); c.publish(dblParams(1.0f, 22, 0.0f, (float)spread)); auto x = sine(f, 0.2, 48000, 2); runChain(c, x, 2, 480);
              std::vector<float> mono(x.size()); for (size_t i = 0; i < x.size(); i += 2) mono[i] = 0.5f * (x[i] + x[i + 1]);
              const double g = db(toneAmp(mono, 0, 2, f, kFs, 24000, 48000) / 0.2); worst = std::min(worst, g); best = std::max(best, g); }
          std::printf("   doubler mono sum, amount 100%%, all spreads, 200 Hz..6 kHz: %.1f .. %+.1f dB\n", worst, best);
          CHECK(worst > -5.0 && best < 3.5, "doubler: mono sum stays within -5..+3.5 dB at every spread (old law: -13 dB at spread 0)"); }
        // saturation: drive law is exponential (each knob step = same dB): 3rd harmonic falls ~linearly in dB with the knob
        { auto h3At = [&](float d) { auto y = satTone(1000, 0.25, satParams(d, 0.0f)); return db(toneAmp(y, 0, 2, 3000, kFs, A, B) / toneAmp(y, 0, 2, 1000, kFs, A, B)); };
          const double a1 = h3At(0.1f), a5 = h3At(0.5f), a10 = h3At(1.0f); std::printf("   HD3 at drive 10/50/100 %%: %.1f / %.1f / %.1f dB\n", a1, a5, a10);
          CHECK(a1 < -38.0 && a10 > -16.0 && (a5 - a1) > 10.0 && (a10 - a5) > 8.0, "vocal sat: low drive is gentle (HD3 < -38 dB at 10 %), no step of the knob jumps"); }
        // doubler: switching on mid-stream starts silent (delay line cleared), no click
        { auto in = sine(1000, 0.2, B, 2), y = in; DspChain c; DspParams off = dblParams(1.0f, 22, 0.5f, 0.8f); off.doublerOn = false; c.prepare(kFs, 2); c.publish(off);
          for (size_t p0 = 0; p0 < B; p0 += 480) { if (p0 == 48000) c.publish(dblParams(1.0f, 22, 0.5f, 0.8f)); c.process(&y[p0 * 2], 480); }
          CHECK(maxDiffV(y, in, A * 2) < 0.3 && maxDiffV(std::vector<float>(y.begin() + A * 2, y.begin() + (A + 480) * 2), std::vector<float>(in.begin() + A * 2, in.begin() + (A + 480) * 2)) < 0.01, "doubler: switching on mid-stream fades in without a click"); }

        // decode: layout v5, clamps, NaN, old layout rejected
        { float arr[layout::kCount] = {}; arr[0] = 4.0f; DspParams d; CHECK(!decodeParams(arr, layout::kCount, d), "decode: layout v4 is rejected (v5 required)");
          arr[0] = 5.0f; arr[layout::kVsOn] = 1; arr[layout::kVsDrive] = 9; arr[layout::kVsWarmth] = NAN; arr[layout::kVsMix] = NAN; arr[layout::kVsLowHz] = 5; arr[layout::kVsHighHz] = 99999;
          arr[layout::kDbOn] = 1; arr[layout::kDbAmount] = -3; arr[layout::kDbTimeMs] = 999; arr[layout::kDbDepth] = NAN; arr[layout::kDbSpread] = 7;
          CHECK(decodeParams(arr, layout::kCount, d) && d.vocalSatOn && d.vocalSat.drive == 1.0f && d.vocalSat.warmth == 0.0f && d.vocalSat.mix == 1.0f && d.vocalSat.lowHz == 100.0f && d.vocalSat.highHz == 10000.0f,
                "decode: vocal sat clamps drive / band, NaN -> default");
          CHECK(d.doublerOn && d.doubler.amount == 0.0f && d.doubler.timeMs == 50.0f && d.doubler.depth == 0.5f && d.doubler.spread == 1.0f, "decode: doubler clamps amount / time / spread, NaN -> default"); }
        // stress: every sample rate, random parameter changes every block, never NaN/Inf, never runaway
        { bool finite = true; double peak = 0;
          for (double fs : {44100.0, 48000.0, 96000.0, 192000.0}) {
              DspChain c; c.prepare(fs, 2); unsigned r = 99; std::vector<float> x(2048 * 2);
              for (int blk = 0; blk < 300; ++blk) {
                  auto rnd = [&] { r = r * 1664525u + 1013904223u; return (float)((r >> 8) & 0xFFFF) / 65535.0f; };
                  DspParams p; p.masterOn = true; p.vocalSatOn = rnd() > 0.2f; p.vocalSat.on = true; p.vocalSat.drive = rnd(); p.vocalSat.warmth = rnd(); p.vocalSat.mix = rnd();
                  p.vocalSat.lowHz = 100 + 400 * rnd(); p.vocalSat.highHz = 2000 + 8000 * rnd();
                  p.doublerOn = rnd() > 0.2f; p.doubler.on = true; p.doubler.amount = rnd(); p.doubler.timeMs = 8 + 42 * rnd(); p.doubler.depth = rnd(); p.doubler.spread = rnd();
                  c.publish(p);
                  for (size_t n = 0; n < 2048; ++n) { const float v = 0.6f * std::sin(0.05f * (float)(n + blk * 2048)) + 0.3f * (rnd() - 0.5f); x[n * 2] = v; x[n * 2 + 1] = 0.8f * v; }
                  c.process(x.data(), 2048);
                  for (float v : x) { if (!std::isfinite(v)) finite = false; peak = std::max(peak, (double)std::fabs(v)); }
              } }
          std::printf("   stress (44.1 / 48 / 96 / 192 kHz, random params): peak %.2f\n", peak);
          CHECK(finite && peak < 4.0, "vocal tools: random parameters at every sample rate never produce NaN/Inf or runaway gain"); }
    }
    std::printf(fails ? "\n%d FAILED\n" : "\nALL PASSED\n", fails);
    return fails ? 1 : 0;
}
