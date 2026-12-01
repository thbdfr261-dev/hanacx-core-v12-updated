// HANAC-X DSP — fast, accurate log2 / exp2 / dB / tanh for per-sample use in the audio thread.
//
// These replace std::log10 / std::pow / std::exp / std::tanh in the compressor, glue, de-esser and exciter inner loops (a libm call
// costs 30-100 cycles, these cost 10-20 and inline). They are NOT "approximations for effect": the error budget is far below what a
// float32 signal path can resolve, and `tests/test_dsp_parity.cpp` checks every bound below against libm over the whole range.
//
//   fastLog2        |abs err| <= 3.1e-6   (measured worst case over 1e-9..1e9; log2 of a positive normal float)
//   fastDbFromLin   |abs err| <= 2.8e-5 dB (measured; 20*log10(x); the design budget was 5e-4 dB)
//   fastExp2        |rel err| <= 2.2e-7   (measured, |x| <= 126; = 2e-6 dB)
//   fastLinFromDb   |rel err| <= 3e-7 + float rounding of the argument
//   fastTanh        |abs err| <= 3.8e-7   (measured; rational minimax, odd, saturates exactly at +-1.0)
//
// Special values (documented and tested):
//   fastLog2(x): zero, denormal, negative, inf, NaN take a slow path through std::log2 (so log2(0) = -inf, log2(-1) = NaN ...).
//                Callers in the DSP code clamp their argument to >= 1e-9 first, exactly as before.
//   fastExp2(x): x is clamped to [-126, 126] (result 1.2e-38 .. 8.5e37, always a normal float, never inf); NaN -> 2^-126. Never UB.
//   fastTanh(x): |x| >= 7.905 -> +-(1 - 1e-7ish, exactly the rational's limit); NaN propagates.
// Coefficients: numpy minimax-style fits (Chebyshev nodes + iterative reweighting), constrained so f(1) = 0 / f(0) = 1 exactly.
// No <cmath> intrinsics, no -ffast-math dependence: only IEEE float multiply/add and integer bit tricks, same results on x86 and ARM
// (up to FMA contraction, which only changes the last bit).
#pragma once
#include <cmath>
#include <cstdint>
#include <cstring>
#include "hanacx/simd.hpp"

namespace hanacx {
namespace dsp {
namespace fm {

HX_INLINE uint32_t f2u(float x) { uint32_t u; std::memcpy(&u, &x, 4); return u; }
HX_INLINE float u2f(uint32_t u) { float x; std::memcpy(&x, &u, 4); return x; }

HX_NOINLINE inline float log2Slow(float x) { return std::log2(x); }

// log2(x) for any float. Fast path: positive normal.
HX_INLINE float fastLog2(float x) {
    const uint32_t ix = f2u(x);
    if (HX_UNLIKELY(ix - 0x00800000u >= 0x7f000000u)) return log2Slow(x);       // 0, denormal, negative, inf, NaN
    const uint32_t tmp = ix - 0x3f3504f3u;                                       // bits of sqrt(1/2): centre the mantissa on 1
    const int32_t k = (int32_t)tmp >> 23;                                        // exponent of the normalised value
    const float z = u2f(ix - (tmp & 0xff800000u));                               // z in [sqrt(1/2), sqrt(2))
    const float u = z - 1.0f;
    const float p = ((((-0.20659341f * u + 0.32215539f) * u - 0.36748973f) * u + 0.47934794f) * u - 0.72113186f) * u + 1.44271350f;
    return (float)k + u * p;
}
HX_INLINE float fastDbFromLin(float x) { return 6.02059991f * fastLog2(x); }     // 20*log10(x)

// 2^x, |x| clamped to 126.
HX_INLINE float fastExp2(float x) {
    x = !(x > -126.0f) ? -126.0f : (x > 126.0f ? 126.0f : x);                    // NaN lands on -126
    const float magic = 12582912.0f;                                             // 1.5 * 2^23: (x + magic) - magic == round-to-nearest(x)
    const float r = (x + magic) - magic;
    const float f = x - r;                                                       // |f| <= 0.5
    const float p = 1.0f + f * ((((0.0013407257f * f + 0.0096718753f) * f + 0.0555030852f) * f + 0.2402223498f) * f + 0.6931472421f);
    return p * u2f((uint32_t)((int32_t)r + 127) << 23);
}
HX_INLINE float fastLinFromDb(float db) { return fastExp2(db * 0.16609640474f); }  // 10^(db/20)

// tanh(x): odd rational minimax (7th/6th order in x^2), clamped at +-7.9053 where it is 1.0 to within float.
HX_INLINE float fastTanh(float x) {
    const float c = 7.90531110763549805f;
    x = x < -c ? -c : (x > c ? c : x);                                           // NaN passes through
    const float x2 = x * x;
    float p = -2.76076847742355e-16f;
    p = p * x2 + 2.00018790482477e-13f;
    p = p * x2 - 8.60467152213735e-11f;
    p = p * x2 + 5.12229709037114e-08f;
    p = p * x2 + 1.48572235717979e-05f;
    p = p * x2 + 6.37261928875436e-04f;
    p = p * x2 + 4.89352455891786e-03f;
    p *= x;
    float q = 1.19825839466702e-06f;
    q = q * x2 + 1.18534705686654e-04f;
    q = q * x2 + 2.26843463243900e-03f;
    q = q * x2 + 4.89352518554385e-03f;
    return p / q;
}

// ---- 4-lane versions (same maths, same coefficients; for loops that run over a block) ------------------------------------------
#if defined(__GNUC__) || defined(__clang__)
using simd::v4f;
typedef int32_t v4i __attribute__((vector_size(16)));
typedef uint32_t v4u __attribute__((vector_size(16)));

HX_INLINE v4f vsel(v4i mask, v4f a, v4f b) {        // mask ? a : b, lane-wise (mask = all ones / all zeros)
    return (v4f)(((v4i)a & mask) | ((v4i)b & ~mask));
}
// Positive normal floats only (callers clamp, e.g. max(x, 1e-9f)): no special-value path in the vector version.
HX_INLINE v4f fastLog2(v4f x) {
    const v4u ix = (v4u)x;
    const v4u tmp = ix - v4u{0x3f3504f3u, 0x3f3504f3u, 0x3f3504f3u, 0x3f3504f3u};
    const v4i k = (v4i)tmp >> 23;
    const v4f z = (v4f)(ix - (tmp & v4u{0xff800000u, 0xff800000u, 0xff800000u, 0xff800000u}));
    const v4f u = z - simd::splat4(1.0f);
    v4f p = simd::splat4(-0.20659341f);
    p = p * u + simd::splat4(0.32215539f);
    p = p * u - simd::splat4(0.36748973f);
    p = p * u + simd::splat4(0.47934794f);
    p = p * u - simd::splat4(0.72113186f);
    p = p * u + simd::splat4(1.44271350f);
    return __builtin_convertvector(k, v4f) + u * p;
}
HX_INLINE v4f fastExp2(v4f x) {
    const v4f lo = simd::splat4(-126.0f), hi = simd::splat4(126.0f);
    x = vsel(x > lo, x, lo);                          // NaN -> -126
    x = vsel(x > hi, hi, x);
    const v4f magic = simd::splat4(12582912.0f);
    const v4f r = (x + magic) - magic;
    const v4f f = x - r;
    v4f p = simd::splat4(0.0013407257f);
    p = p * f + simd::splat4(0.0096718753f);
    p = p * f + simd::splat4(0.0555030852f);
    p = p * f + simd::splat4(0.2402223498f);
    p = p * f + simd::splat4(0.6931472421f);
    p = simd::splat4(1.0f) + f * p;
    const v4i n = __builtin_convertvector(r, v4i) + v4i{127, 127, 127, 127};
    return p * (v4f)(n << 23);
}
#endif

}  // namespace fm
}  // namespace dsp
}  // namespace hanacx
