// HANAC-X DSP — ITU-R BS.1770-4 / EBU R128 loudness meter: K-weighting, momentary (400 ms), short-term (3 s) and gated integrated LUFS.
// Fixed memory (histogram gating), real-time safe. K-weighting is derived for any sample rate from the analog prototype
// (high shelf 1681.97 Hz +4.0 dB, high-pass 38.14 Hz), same method as libebur128 / pyloudnorm.
#pragma once
#include "hanacx/dsp/biquad.hpp"

namespace hanacx {
namespace dsp {

class LoudnessMeter {
public:
    void prepare(double fs, int ch) {
        ch_ = std::min(std::max(ch, 1), kMaxCh);
        blockLen_ = std::max(1, (int)std::lround(fs * 0.1));
        shelf_ = kWeightShelf(fs);
        // RLB stage. designBiquad() returns the bilinear-transform high-pass with the numerator divided by a0; BS.1770-4 (Table 2) and
        // libebur128 use the numerator {1, -2, 1} un-normalised (poles identical), i.e. a flat gain of a0 (+0.043 dB at 48 kHz). v11 used the
        // normalised form and read 0.04 LU low on every signal; fixed here and cross-checked against the Rust analyser (EBU TECH 3341: -23.0).
        hpf_ = designBiquad(FilterType::HighPass, fs, 38.13547087602444, 0.0, 0.5003270373238773);
        hpf_.b0 = 1.0; hpf_.b1 = -2.0; hpf_.b2 = 1.0;
        reset();
    }
    void reset() {
        for (int c = 0; c < kMaxCh; ++c) { s1_[c] = BiquadState{}; s2_[c] = BiquadState{}; }
        acc_ = 0.0; count_ = 0; nBlocks_ = 0; head_ = 0;
        for (double& b : blocks_) b = 0.0;
        std::memset(binCount_, 0, sizeof(binCount_)); std::memset(binEnergy_, 0, sizeof(binEnergy_));
        mom_ = st_ = -200.0;
    }
    void process(const float* io, int frames) {
        for (int f = 0; f < frames; ++f) {
            double p = 0.0;
            for (int c = 0; c < ch_; ++c) { const float y = biquadTick(hpf_, s2_[c], biquadTick(shelf_, s1_[c], io[(size_t)f * ch_ + c])); p += (double)y * y; }
            acc_ += p;
            if (++count_ >= blockLen_) { endBlock(acc_ / blockLen_); acc_ = 0.0; count_ = 0; }
        }
    }
    // BS.1770 stage 1 (head-related high shelf), libebur128 formulation; reproduces the standard's 48 kHz coefficients exactly.
    static BiquadCoef kWeightShelf(double fs) {
        const double f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
        const double Vh = std::pow(10.0, G / 20.0), Vb = std::pow(Vh, 0.4996667741545416), K = std::tan(kPi * f0 / fs);
        const double a0 = 1.0 + K / Q + K * K; BiquadCoef c;
        c.b0 = (Vh + Vb * K / Q + K * K) / a0; c.b1 = 2.0 * (K * K - Vh) / a0; c.b2 = (Vh - Vb * K / Q + K * K) / a0;
        c.a1 = 2.0 * (K * K - 1.0) / a0; c.a2 = (1.0 - K / Q + K * K) / a0;
        return c;
    }
    double momentaryLufs() const { return mom_; }        // -200 until 400 ms have been seen
    double shortTermLufs() const { return st_; }         // -200 until 3 s have been seen
    double integratedLufs() const {                      // -200 when nothing above the gates yet
        double e = 0.0; uint64_t n = 0;
        for (int i = 0; i < kBins; ++i) { e += binEnergy_[i]; n += binCount_[i]; }
        if (!n) return -200.0;
        const double rel = toLufs(e / (double)n) - 10.0;
        double e2 = 0.0; uint64_t n2 = 0;
        for (int i = 0; i < kBins; ++i) if (binLow(i) >= rel - 0.1) { e2 += binEnergy_[i]; n2 += binCount_[i]; }
        return n2 ? toLufs(e2 / (double)n2) : -200.0;
    }
private:
    static constexpr int kBins = 800;                    // -70.0 .. +10.0 LUFS in 0.1 LU steps
    static constexpr int kHist = 30;                     // 3 s of 100 ms blocks
    static double toLufs(double ms) { return ms > 0.0 ? -0.691 + 10.0 * std::log10(ms) : -200.0; }
    static double binLow(int i) { return -70.0 + 0.1 * i; }
    void endBlock(double ms) {
        head_ = (head_ + 1) % kHist; blocks_[head_] = ms; if (nBlocks_ < kHist) ++nBlocks_;
        if (nBlocks_ >= 4) {
            double s = 0; for (int i = 0; i < 4; ++i) s += blocks_[(head_ - i + kHist) % kHist];
            const double m400 = s / 4.0; mom_ = toLufs(m400);
            if (mom_ > -70.0) { int idx = (int)std::floor((mom_ + 70.0) * 10.0); idx = std::min(std::max(idx, 0), kBins - 1); ++binCount_[idx]; binEnergy_[idx] += m400; }
        }
        if (nBlocks_ >= kHist) { double s = 0; for (int i = 0; i < kHist; ++i) s += blocks_[i]; st_ = toLufs(s / kHist); }
    }
    int ch_ = 2, blockLen_ = 4800, count_ = 0, nBlocks_ = 0, head_ = 0;
    double acc_ = 0.0, mom_ = -200.0, st_ = -200.0;
    BiquadCoef shelf_, hpf_;
    BiquadState s1_[kMaxCh], s2_[kMaxCh];
    double blocks_[kHist] = {};
    uint64_t binCount_[kBins] = {};
    double binEnergy_[kBins] = {};
};

}  // namespace dsp
}  // namespace hanacx
