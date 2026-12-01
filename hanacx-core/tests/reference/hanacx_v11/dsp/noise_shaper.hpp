// HANAC-X DSP — noise-shaped TPDF dither / quantiser (16..24 bit), per channel error feedback.
//   y = round(x*S + sum_k c_k*e[n-k] + tpdf),  e[n] = y - (x*S + sum_k c_k*e[n-k])   ->  output error is shaped by NTF(z) = 1 + sum c_k z^-k
// The NTF is a minimum-phase product of zero pairs (radius r, angle theta) placed where the ear is most sensitive (~2-6 kHz),
// so the in-band noise floor drops and the noise moves above ~10 kHz. FIR error feedback: unconditionally stable.
// Modes: Tpdf (flat, reference), Light (one zero pair), Deep (two zero pairs).
#pragma once
#include "hanacx_v11/dsp/common.hpp"

namespace hanacx_v11 {
namespace dsp {

enum class DitherMode : int { Tpdf = 0, Light = 1, Deep = 2 };

class NoiseShapedDither {
public:
    static constexpr int kMaxTaps = 4;
    explicit NoiseShapedDither(uint32_t seed = 0x9E3779B9u) : s_(seed ? seed : 1u) {}

    void prepare(double fs, int channels, DitherMode m = DitherMode::Tpdf) { fs_ = fs; ch_ = std::min(std::max(channels, 1), 8); setMode(m); }
    void reset() { std::memset(e_, 0, sizeof(e_)); }
    void setMode(DitherMode m) {
        mode_ = m; taps_ = 0; for (double& c : c_) c = 0.0;
        if (m == DitherMode::Light) addPair(4500.0, 0.85);
        else if (m == DitherMode::Deep) { addPair(3200.0, 0.88); addPair(7000.0, 0.80); }
    }
    DitherMode mode() const { return mode_; }
    const double* ntf() const { return c_; }
    int ntfTaps() const { return taps_; }

    // x in [-1,1] float, returns signed integer in [-2^(bits-1), 2^(bits-1)-1]. `ch` selects the error history.
    int32_t quantize(float x, int ch, int bits) {
        if (bits < 8) bits = 8; else if (bits > 24) bits = 24;
        if (!std::isfinite(x)) return 0;
        if (ch < 0 || ch >= ch_) ch = 0;
        const double scale = (double)(1u << (bits - 1));
        double* e = e_[ch];
        double u = (double)x * scale;
        for (int k = 0; k < taps_; ++k) u += c_[k] * e[k];
        const double v = u + (double)(rnd() + rnd());           // TPDF, +-1 LSB
        double q = std::floor(v + 0.5);
        if (q > scale - 1.0) q = scale - 1.0;
        if (q < -scale) q = -scale;
        double err = q - u;
        if (err > 4.0) err = 4.0; else if (err < -4.0) err = -4.0;   // clipping must not wind the feedback up
        for (int k = kMaxTaps - 1; k > 0; --k) e[k] = e[k - 1];
        e[0] = err;
        return (int32_t)q;
    }

private:
    void addPair(double hz, double r) {                          // multiply NTF by (1 - 2 r cos(th) z^-1 + r^2 z^-2)
        const double th = 2.0 * kPi * hz / fs_, a = -2.0 * r * std::cos(th), b = r * r;
        double p[kMaxTaps + 1] = {1.0, c_[0], c_[1], c_[2], c_[3]}, o[kMaxTaps + 1] = {};
        for (int i = 0; i <= kMaxTaps; ++i) { o[i] += p[i]; if (i + 1 <= kMaxTaps) o[i + 1] += a * p[i]; if (i + 2 <= kMaxTaps) o[i + 2] += b * p[i]; }
        for (int k = 0; k < kMaxTaps; ++k) c_[k] = o[k + 1];
        taps_ = std::min(kMaxTaps, taps_ + 2);
    }
    float rnd() { s_ ^= s_ << 13; s_ ^= s_ >> 17; s_ ^= s_ << 5; return (float)(s_ >> 8) * (1.0f / 16777216.0f) - 0.5f; }
    uint32_t s_;
    double fs_ = 48000; int ch_ = 2, taps_ = 0; DitherMode mode_ = DitherMode::Tpdf;
    double c_[kMaxTaps] = {};
    double e_[8][kMaxTaps] = {};
};

}  // namespace dsp
}  // namespace hanacx_v11
