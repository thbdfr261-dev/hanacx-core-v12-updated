// HANAC-X core — True-Peak lookahead limiter (header-only, C++17, no allocation in process()).
// Detector: 4x polyphase windowed-sinc (16 taps/phase) -> inter-sample peak estimate, channels linked.
// Gain:     sliding-min over the lookahead window -> box average (same length) -> one-pole release.
//           The chain guarantees gain(m) <= required(m) for every sample, so overs cannot pass.
// Latency:  latencySamples() = lookahead + 8 (detector).  Quality: float32, no clipping/saturation.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace hanacx_v11 {

class TruePeakLimiter {
public:
    static constexpr int kTaps = 16;
    static constexpr int kDet = 8;

    void prepare(double sampleRate, int channels, float ceilingDb = -1.0f,
                 float lookaheadMs = 1.5f, float releaseMs = 80.0f) {
        ch_ = std::max(1, channels);
        ceil_ = std::pow(10.0f, ceilingDb / 20.0f);
        L_ = std::max(8, (int)std::lround(sampleRate * lookaheadMs / 1000.0));
        rel_ = 1.0f - std::exp(-1.0f / (float)(sampleRate * releaseMs / 1000.0));
        buildKernel();
        hist_.assign((size_t)ch_ * kHist, 0.0f);
        dlyN_ = L_ + kDet + 1;
        dly_.assign((size_t)ch_ * dlyN_, 0.0f);
        qN_ = L_ + 2;
        qv_.assign(qN_, 1.0f);
        qp_.assign(qN_, 0);
        bx_.assign(L_ + 1, 1.0f);
        reset();
    }

    void reset() {
        std::fill(hist_.begin(), hist_.end(), 0.0f);
        std::fill(dly_.begin(), dly_.end(), 0.0f);
        std::fill(bx_.begin(), bx_.end(), 1.0f);
        bxSum_ = (double)(L_ + 1); bxIdx_ = 0;
        qHead_ = 0; qCount_ = 0; pos_ = 0; hw_ = 0; dw_ = 0;
        env_ = 1.0f; minGain_ = 1.0f;
    }

    // AUDIO THREAD (or before the stream starts): change the ceiling. Safe while running (the gain computer reads it per sample).
    void setCeilingDb(float db) { ceil_ = std::pow(10.0f, std::min(12.0f, std::max(-24.0f, db)) / 20.0f); }
    int latencySamples() const { return L_ + kDet; }
    float ceilingLinear() const { return ceil_; }
    // Lowest gain applied since the last call (for a GR meter), linear.
    float takeMinGain() { float g = minGain_; minGain_ = 1.0f; return g; }

    // Interleaved, in place.
    void processInterleaved(float* io, int frames) {
        const int mask = kHist - 1;
        for (int f = 0; f < frames; ++f) {
            float* fr = io + (size_t)f * ch_;
            hw_ = (hw_ + 1) & mask;
            float pk = 0.0f;
            for (int c = 0; c < ch_; ++c) {
                float* h = &hist_[(size_t)c * kHist];
                if (!std::isfinite(fr[c])) fr[c] = 0.0f;   // NaN/Inf would poison the FIR history for 16 samples
                h[hw_] = fr[c];
                float p = std::fabs(h[(hw_ - kDet) & mask]);
                for (int ph = 0; ph < 3; ++ph) {
                    const float* k = &kern_[ph * kTaps];
                    float acc = 0.0f;
                    for (int b = 0; b < kTaps; ++b) acc += h[(hw_ - b) & mask] * k[b];
                    p = std::max(p, std::fabs(acc));
                }
                pk = std::max(pk, p);
                dly_[(size_t)c * dlyN_ + dw_] = fr[c];
            }
            const float target = pk > ceil_ ? ceil_ / pk : 1.0f;

            // monotonic min-queue over the last L+1 targets
            while (qCount_ > 0 && qv_[(qHead_ + qCount_ - 1) % qN_] >= target) --qCount_;
            const int tail = (qHead_ + qCount_) % qN_;
            qv_[tail] = target; qp_[tail] = pos_; ++qCount_;
            while (qp_[qHead_] < pos_ - L_) { qHead_ = (qHead_ + 1) % qN_; --qCount_; }
            const float gmin = qv_[qHead_];
            ++pos_;

            // box average of gmin over L+1 samples
            bxSum_ += (double)gmin - (double)bx_[bxIdx_];
            bx_[bxIdx_] = gmin;
            bxIdx_ = (bxIdx_ + 1) % (L_ + 1);
            const float gbox = (float)(bxSum_ / (double)(L_ + 1));

            // release: instant attack (already smooth), slow recovery; env <= gbox always
            env_ = gbox < env_ ? gbox : env_ + (gbox - env_) * rel_;
            if (env_ < minGain_) minGain_ = env_;

            const int rd = (dw_ + 1) % dlyN_;   // sample written (L+kDet) frames ago
            for (int c = 0; c < ch_; ++c) fr[c] = dly_[(size_t)c * dlyN_ + rd] * env_;
            dw_ = (dw_ + 1) % dlyN_;
        }
    }

private:
    static constexpr int kHist = 32;
    void buildKernel() {
        const double pi = 3.14159265358979323846;
        for (int ph = 1; ph <= 3; ++ph)
            for (int b = 0; b < kTaps; ++b) {
                const int j = kDet - b;
                const double t = 4.0 * j - ph, x = t / 4.0, u = t / 32.0;
                const double s = (x == 0.0) ? 1.0 : std::sin(pi * x) / (pi * x);
                const double w = 0.35875 + 0.48829 * std::cos(pi * u) + 0.14128 * std::cos(2 * pi * u) +
                                 0.01168 * std::cos(3 * pi * u);
                kern_[(ph - 1) * kTaps + b] = (float)(s * w);
            }
    }
    int ch_ = 2, L_ = 72, dlyN_ = 81, qN_ = 74, qHead_ = 0, qCount_ = 0, bxIdx_ = 0, hw_ = 0, dw_ = 0;
    int64_t pos_ = 0;
    float ceil_ = 0.891f, rel_ = 0.001f, env_ = 1.0f, minGain_ = 1.0f;
    double bxSum_ = 0;
    float kern_[3 * kTaps] = {};
    std::vector<float> hist_, dly_, qv_, bx_;
    std::vector<int64_t> qp_;
};

} // namespace hanacx_v11
