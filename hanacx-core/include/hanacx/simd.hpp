// HANAC-X core — portable SIMD building blocks.
//
// Built on the GCC/Clang vector extensions, so ONE source gives NEON on arm64/armv7(+neon), SSE2/AVX on x86 and plain scalar code
// anywhere else (the compiler lowers what the target lacks). No intrinsics, no <immintrin.h>/<arm_neon.h>, no runtime dispatch.
// Loads/stores go through memcpy (alignment-agnostic, no strict-aliasing problems); the compiler turns them into single instructions.
//
// Rule for audio code: lane order and the order of horizontal reductions are fixed in these helpers, so results are deterministic
// for a given build. They are NOT bit-identical to a plain sequential sum (that is the point: independent accumulators).
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>

#if defined(__GNUC__) || defined(__clang__)
#define HX_INLINE inline __attribute__((always_inline))
#define HX_NOINLINE __attribute__((noinline))
#define HX_RESTRICT __restrict__
#define HX_LIKELY(x) __builtin_expect(!!(x), 1)
#define HX_UNLIKELY(x) __builtin_expect(!!(x), 0)
#define HX_PREFETCH(p) __builtin_prefetch((p))
#else
#define HX_INLINE inline
#define HX_NOINLINE
#define HX_RESTRICT
#define HX_LIKELY(x) (x)
#define HX_UNLIKELY(x) (x)
#define HX_PREFETCH(p) ((void)0)
#endif

namespace hanacx {
namespace simd {

#if defined(__GNUC__) || defined(__clang__)
typedef float v4f __attribute__((vector_size(16)));     // 4 x float  (NEON q-register / SSE xmm)
typedef double v2d __attribute__((vector_size(16)));    // 2 x double (stereo IIR state; scalar-lowered on armv7)

HX_INLINE v4f load4(const float* p) { v4f v; std::memcpy(&v, p, sizeof(v)); return v; }
HX_INLINE void store4(float* p, v4f v) { std::memcpy(p, &v, sizeof(v)); }
HX_INLINE v4f splat4(float x) { return v4f{x, x, x, x}; }
HX_INLINE v4f zero4() { return v4f{0.0f, 0.0f, 0.0f, 0.0f}; }
HX_INLINE v2d load2d(const double* p) { v2d v; std::memcpy(&v, p, sizeof(v)); return v; }
HX_INLINE void store2d(double* p, v2d v) { std::memcpy(p, &v, sizeof(v)); }
HX_INLINE v2d splat2d(double x) { return v2d{x, x}; }

// Fixed-order horizontal sums: ((a0+a1)+(a2+a3)) ...
HX_INLINE float hsum(v4f v) { return (v[0] + v[1]) + (v[2] + v[3]); }

// Dot product of n floats (n multiple of 4, any alignment) with 4 independent v4f accumulators (hides FMA/add latency).
// Only 16-byte vectors are used on purpose: 32-byte vector types change the x86 calling convention without AVX (-Wpsabi).
HX_INLINE float dot(const float* HX_RESTRICT a, const float* HX_RESTRICT b, int n) {
    v4f s0 = zero4(), s1 = zero4(), s2 = zero4(), s3 = zero4();
    int i = 0;
    for (; i + 16 <= n; i += 16) {
        s0 += load4(a + i) * load4(b + i);          s1 += load4(a + i + 4) * load4(b + i + 4);
        s2 += load4(a + i + 8) * load4(b + i + 8);  s3 += load4(a + i + 12) * load4(b + i + 12);
    }
    for (; i + 4 <= n; i += 4) s0 += load4(a + i) * load4(b + i);
    return hsum((s0 + s1) + (s2 + s3));
}
#endif

}  // namespace simd
}  // namespace hanacx
