// HANAC-X DSP — high-quality streaming sample-rate converter: Kaiser-windowed sinc, 512-phase table with linear phase
// interpolation, any ratio (44.1k <-> 48k <-> 96k ...). Anti-alias cutoff scales automatically when down-sampling.
// prepare() allocates; process() does not. Output sample k is the input signal evaluated at time k*inRate/outRate
// (zero group delay relative to the input timeline; samples become available latencyFrames() input frames late).
// v12: the two-row interpolated FIR runs on 4-lane vectors (4 independent accumulators per row, both channels share the coefficient loads);
// table rows are zero-padded to a multiple of 4 taps. Same maths as v11, summation order differs (|diff| < -120 dBFS, see tests/test_core_parity.cpp).
#pragma once
#include <vector>
#include "hanacx/dsp/common.hpp"
#include "hanacx/simd.hpp"

namespace hanacx {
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
        tapsPad_ = (taps_ + 3) & ~3;                                              // rows padded with zeros to whole vectors
        table_.assign((size_t)(kPhases + 1) * tapsPad_, 0.0f);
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
            for (int k = 0; k < taps_; ++k) table_[(size_t)p * tapsPad_ + k] = (float)(row[k] / sum);   // unity gain at DC for every phase
        }
        buf_.assign((size_t)ch_ * (taps_ + maxIn_ + 4), 0.0f);                    // +4: zero slack so padded taps never read the next channel's data
        reset();
        return true;
    }
    void reset() { std::fill(buf_.begin(), buf_.end(), 0.0f); pos_ = (double)taps_; }

    int latencyFrames() const { return half_; }                                   // input frames
    int maxOutFrames(int inFrames) const { return (int)std::ceil(inFrames / step_) + 2; }

    // Consumes all `inFrames` (<= maxInFrames) interleaved frames; writes at most maxOutFrames(inFrames); returns frames written.
    int process(const float* in, int inFrames, float* out) {
        if (inFrames <= 0 || inFrames > maxIn_) return 0;
        const int stride = taps_ + maxIn_ + 4, total = taps_ + inFrames;
        for (int c = 0; c < ch_; ++c) {
            float* b = &buf_[(size_t)c * stride];
            for (int f = 0; f < inFrames; ++f) b[taps_ + f] = in[(size_t)f * ch_ + c];
            for (int k = 0; k < 4; ++k) b[total + k] = 0.0f;                   // padded taps multiply zero coefficients; keep what they read finite
        }
        const int cap = maxOutFrames(inFrames);
        int n = 0;
        while (n < cap) {
            const int n0 = (int)pos_;
            if (n0 + half_ >= total) break;
            const double fp = (pos_ - n0) * kPhases;
            int p = (int)fp; float a = (float)(fp - p);
            if (p >= kPhases) { p = kPhases - 1; a = 1.0f; }
            const float* r0 = &table_[(size_t)p * tapsPad_]; const float* r1 = r0 + tapsPad_;
            const int first = n0 - half_ + 1;
            if (ch_ == 2) {
                float l, r;
                dualRow2(&buf_[first], &buf_[(size_t)stride + first], r0, r1, tapsPad_, a, l, r);
                out[(size_t)n * 2] = l; out[(size_t)n * 2 + 1] = r;
            } else {
                for (int c = 0; c < ch_; ++c) {
                    const float* x = &buf_[(size_t)c * stride + first];
                    out[(size_t)n * ch_ + c] = dualRow1(x, r0, r1, tapsPad_, a);
                }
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
    // y = s0 + (s1 - s0) * a with s0 = x . r0, s1 = x . r1 (n multiple of 4). Two independent accumulator sets per row.
    static HX_INLINE float dualRow1(const float* HX_RESTRICT x, const float* HX_RESTRICT r0, const float* HX_RESTRICT r1, int n, float a) {
        using namespace simd;
        v4f a0 = zero4(), a1 = zero4(), b0 = zero4(), b1 = zero4();
        int k = 0;
        for (; k + 8 <= n; k += 8) {
            const v4f x0 = load4(x + k), x1 = load4(x + k + 4);
            a0 += x0 * load4(r0 + k); a1 += x1 * load4(r0 + k + 4);
            b0 += x0 * load4(r1 + k); b1 += x1 * load4(r1 + k + 4);
        }
        for (; k + 4 <= n; k += 4) { const v4f x0 = load4(x + k); a0 += x0 * load4(r0 + k); b0 += x0 * load4(r1 + k); }
        const float s0 = hsum(a0 + a1), s1 = hsum(b0 + b1);
        return s0 + (s1 - s0) * a;
    }
    // Same for two channels at once: the coefficient vectors are loaded once.
    static HX_INLINE void dualRow2(const float* HX_RESTRICT xl, const float* HX_RESTRICT xr, const float* HX_RESTRICT r0, const float* HX_RESTRICT r1,
                                   int n, float a, float& outL, float& outR) {
        using namespace simd;
        v4f al = zero4(), bl = zero4(), ar = zero4(), br = zero4(), al2 = zero4(), bl2 = zero4(), ar2 = zero4(), br2 = zero4();
        int k = 0;
        for (; k + 8 <= n; k += 8) {
            const v4f c00 = load4(r0 + k), c01 = load4(r0 + k + 4), c10 = load4(r1 + k), c11 = load4(r1 + k + 4);
            const v4f l0 = load4(xl + k), l1 = load4(xl + k + 4), q0 = load4(xr + k), q1 = load4(xr + k + 4);
            al += l0 * c00; al2 += l1 * c01; bl += l0 * c10; bl2 += l1 * c11;
            ar += q0 * c00; ar2 += q1 * c01; br += q0 * c10; br2 += q1 * c11;
        }
        for (; k + 4 <= n; k += 4) {
            const v4f c0 = load4(r0 + k), c1 = load4(r1 + k), l0 = load4(xl + k), q0 = load4(xr + k);
            al += l0 * c0; bl += l0 * c1; ar += q0 * c0; br += q0 * c1;
        }
        const float sl0 = hsum(al + al2), sl1 = hsum(bl + bl2), sr0 = hsum(ar + ar2), sr1 = hsum(br + br2);
        outL = sl0 + (sl1 - sl0) * a; outR = sr0 + (sr1 - sr0) * a;
    }
    static double bessel0(double x) { double s = 1.0, t = 1.0; const double q = 0.25 * x * x; for (int k = 1; k < 60; ++k) { t *= q / ((double)k * k); s += t; if (t < 1e-18 * s) break; } return s; }
    int ch_ = 2, half_ = 64, taps_ = 128, tapsPad_ = 128, maxIn_ = 4096;
    double step_ = 1.0, pos_ = 0.0;
    std::vector<float> table_, buf_;
};

}  // namespace dsp
}  // namespace hanacx
