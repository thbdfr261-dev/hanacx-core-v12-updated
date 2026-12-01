// HANAC-X core — TPDF dither + quantizer (16/24-bit).  Triangular +-1 LSB, deterministic RNG (xorshift32).
// Use ONLY at the final stage, when the output stream is integer.  Float output needs no dither.
// Not included: noise shaping (add later if wanted; plain TPDF is the transparent reference).
#pragma once
#include <cmath>
#include <cstdint>

namespace hanacx_v11 {

class TpdfDither {
public:
    explicit TpdfDither(uint32_t seed = 0x9E3779B9u) : s_(seed ? seed : 1u) {}
    // Returns signed integer in [-2^(bits-1), 2^(bits-1)-1].  x is float in [-1, 1].
    int32_t quantize(float x, int bits) {
        if (bits < 8) bits = 8; else if (bits > 24) bits = 24;
        if (!std::isfinite(x)) return 0;                              // NaN -> silence (float->int of NaN is UB)
        const double scale = (double)(1u << (bits - 1));
        const double v = (double)x * scale + (u() + u());          // u() in [-0.5,0.5) -> sum is TPDF +-1 LSB
        double q = std::floor(v + 0.5);
        if (q > scale - 1.0) q = scale - 1.0;
        if (q < -scale) q = -scale;
        return (int32_t)q;
    }
private:
    float u() {
        s_ ^= s_ << 13; s_ ^= s_ >> 17; s_ ^= s_ << 5;
        return (float)(s_ >> 8) * (1.0f / 16777216.0f) - 0.5f;
    }
    uint32_t s_;
};

} // namespace hanacx_v11
