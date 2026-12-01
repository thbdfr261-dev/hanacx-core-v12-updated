// HANAC-X DSP — high-quality streaming sample-rate converter: Kaiser-windowed sinc, 512-phase table with linear phase
// interpolation, any ratio (44.1k <-> 48k <-> 96k ...). Anti-alias cutoff scales automatically when down-sampling.
// prepare() allocates; process() does not. Output sample k is the input signal evaluated at time k*inRate/outRate
// (zero group delay relative to the input timeline; samples become available latencyFrames() input frames late).
#pragma once
#include <vector>
#include "hanacx_v11/dsp/common.hpp"

namespace hanacx_v11 {
namespace dsp {

class Resampler {
public:
    enum Quality { Fast = 0, Good = 1, High = 2 };

    bool prepare(double inRate, double outRate, int channels, Quality q = High, int maxInFrames = 4096) {
        if (!(inRate > 0) || !(outRate > 0) || channels < 1 || channels > kMaxCh || maxInFrames < 1) return false;
        ch_ = channels; step_ = inRate / outRate; maxIn_ = maxInFrames;
        const int halfBase = q == Fast ? 16 : q == Good ? 32 : 64;
        const double beta = q == Fast ? 7.0 : q == Good ? 8.8 : 10.5;
        const double scale = std::min(1.0, outRate / inRate);                   // < 1 when down-sampling
        const double passEdge = q == Fast ? 0.90 : q == Good ? 0.94 : 0.955;    // -6 dB point, fraction of the (smaller) Nyquist
        const double cf = scale * passEdge;
        half_ = (int)std::ceil(halfBase / scale);
        taps_ = 2 * half_;
        table_.assign((size_t)(kPhases + 1) * taps_, 0.0f);
        const double i0b = bessel0(beta);
        for (int p = 0; p <= kPhases; ++p) {
            const double frac = (double)p / kPhases;
            double sum = 0.0; std::vector<double> row(taps_);
            for (int k = 0; k < taps_; ++k) {
                const double t = (double)(k - half_ + 1) - frac;                // distance from the output instant, input samples
                const double u = t / half_;
                const double w = std::fabs(u) >= 1.0 ? 0.0 : bessel0(beta * std::sqrt(1.0 - u * u)) / i0b;
                const double x = kPi * cf * t;
                const double s = std::fabs(x) < 1e-12 ? 1.0 : std::sin(x) / x;
                row[k] = cf * s * w; sum += row[k];
            }
            for (int k = 0; k < taps_; ++k) table_[(size_t)p * taps_ + k] = (float)(row[k] / sum);   // unity gain at DC for every phase
        }
        buf_.assign((size_t)ch_ * (taps_ + maxIn_), 0.0f);
        reset();
        return true;
    }
    void reset() { std::fill(buf_.begin(), buf_.end(), 0.0f); pos_ = (double)taps_; }

    int latencyFrames() const { return half_; }                                   // input frames
    int maxOutFrames(int inFrames) const { return (int)std::ceil(inFrames / step_) + 2; }

    // Consumes all `inFrames` (<= maxInFrames) interleaved frames; writes at most maxOutFrames(inFrames); returns frames written.
    int process(const float* in, int inFrames, float* out) {
        if (inFrames <= 0 || inFrames > maxIn_) return 0;
        const int stride = taps_ + maxIn_, total = taps_ + inFrames;
        for (int c = 0; c < ch_; ++c) { float* b = &buf_[(size_t)c * stride]; for (int f = 0; f < inFrames; ++f) b[taps_ + f] = in[(size_t)f * ch_ + c]; }
        const int cap = maxOutFrames(inFrames);
        int n = 0;
        while (n < cap) {
            const int n0 = (int)pos_;
            if (n0 + half_ >= total) break;
            const double fp = (pos_ - n0) * kPhases;
            int p = (int)fp; float a = (float)(fp - p);
            if (p >= kPhases) { p = kPhases - 1; a = 1.0f; }
            const float* r0 = &table_[(size_t)p * taps_]; const float* r1 = r0 + taps_;
            const int first = n0 - half_ + 1;
            for (int c = 0; c < ch_; ++c) {
                const float* x = &buf_[(size_t)c * stride + first];
                float s0 = 0.0f, s1 = 0.0f;
                for (int k = 0; k < taps_; ++k) { s0 += x[k] * r0[k]; s1 += x[k] * r1[k]; }
                out[(size_t)n * ch_ + c] = s0 + (s1 - s0) * a;
            }
            ++n; pos_ += step_;
        }
        const int shift = total - taps_;                                           // keep the last `taps_` frames as history
        for (int c = 0; c < ch_; ++c) { float* b = &buf_[(size_t)c * stride]; std::memmove(b, b + shift, (size_t)taps_ * sizeof(float)); }
        pos_ -= shift;
        return n;
    }

private:
    static constexpr int kPhases = 512;
    static double bessel0(double x) { double s = 1.0, t = 1.0; const double q = 0.25 * x * x; for (int k = 1; k < 60; ++k) { t *= q / ((double)k * k); s += t; if (t < 1e-18 * s) break; } return s; }
    int ch_ = 2, half_ = 64, taps_ = 128, maxIn_ = 4096;
    double step_ = 1.0, pos_ = 0.0;
    std::vector<float> table_, buf_;
};

}  // namespace dsp
}  // namespace hanacx_v11
