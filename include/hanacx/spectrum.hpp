// HANAC-X core — 64-bin log-spaced spectrum for the UI visualiser (24 Hz .. 19.5 kHz, 0..1).
//
// Goertzel per bin on a Hann-windowed mono mix of the newest N frames. v12: the 64 independent Goertzel recurrences run 4 per vector
// (one lane per bin), the window and the per-bin coefficients are cached per sample rate instead of recomputed (pow/cos) on every call.
// Lane arithmetic is the same operation order as the scalar v11 loop, so the result is bit-identical on targets without FMA contraction
// (tests/test_core_parity.cpp compares against a scalar copy of the v11 formula).
#pragma once
#include <algorithm>
#include <cmath>
#include "hanacx/simd.hpp"

namespace hanacx {

constexpr int kSpectrumBins = 64;

template <int N>
class SpectrumAnalyzer {
public:
    // `pcm` = interleaved stereo, N frames. Writes kSpectrumBins values in 0..1.
    void compute(const float* pcm, int fs, float* out) {
        using namespace simd;
        if (fs != fs_) plan(fs);
        float mono[N];
        for (int i = 0; i < N; ++i) mono[i] = 0.5f * (pcm[2 * i] + pcm[2 * i + 1]) * win_[i];
        for (int b = 0; b < kSpectrumBins; b += 4) {
            const v4f k = load4(&k_[b]);
            v4f q1 = zero4(), q2 = zero4();
            for (int i = 0; i < N; ++i) { const v4f q0 = k * q1 - q2 + splat4(mono[i]); q2 = q1; q1 = q0; }
            for (int l = 0; l < 4; ++l) {
                const float a = q1[l], c = q2[l], kk = k_[b + l];
                const float mag = std::sqrt(std::max(0.0f, a * a + c * c - a * c * kk)) / (N * 0.25f);
                out[b + l] = std::max(0.0f, std::min(1.0f, (20.0f * std::log10(std::max(mag, 1e-6f)) + 90.0f) / 90.0f));
            }
        }
    }
private:
    void plan(int fs) {
        fs_ = fs;
        for (int i = 0; i < N; ++i) win_[i] = 0.5f * (1.0f - std::cos(2.0f * 3.14159265f * i / (N - 1)));
        const double fMin = 24.0, fMax = std::min(19500.0, 0.45 * fs), ratio = std::pow(fMax / fMin, 1.0 / (kSpectrumBins - 1));
        for (int b = 0; b < kSpectrumBins; ++b) {
            const double w = 2.0 * 3.14159265358979 * fMin * std::pow(ratio, b) / fs;
            k_[b] = (float)(2.0 * std::cos(w));
        }
    }
    int fs_ = 0;
    float win_[N] = {};
    float k_[kSpectrumBins] = {};
};

}  // namespace hanacx
