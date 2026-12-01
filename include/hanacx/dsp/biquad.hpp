// HANAC-X DSP — biquad filters (RBJ cookbook), double-precision TDF-II, with click-free coefficient ramping.
#pragma once
#include <complex>
#include "hanacx/dsp/common.hpp"
#include "hanacx/simd.hpp"

namespace hanacx {
namespace dsp {

struct BiquadCoef {
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;   // a0 normalised to 1
    bool isIdentity() const { return b0 == 1.0 && b1 == 0.0 && b2 == 0.0 && a1 == 0.0 && a2 == 0.0; }
};

enum class FilterType : int { Off = 0, Peak = 1, LowShelf = 2, HighShelf = 3, LowPass = 4, HighPass = 5, Notch = 6, BandPass = 7, AllPass = 8 };

inline BiquadCoef designBiquad(FilterType t, double fs, double f, double gainDb, double q) {
    BiquadCoef c;
    if (t == FilterType::Off || !(fs > 0)) return c;
    f = clampd(f, 5.0, 0.49 * fs);
    q = clampd(q, 0.05, 30.0);
    const double w0 = 2.0 * kPi * f / fs, cw = std::cos(w0), sw = std::sin(w0);
    const double alpha = sw / (2.0 * q), A = std::pow(10.0, gainDb / 40.0);
    double b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
    switch (t) {
        case FilterType::Peak:
            b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
        case FilterType::LowShelf: {
            const double s = 2 * std::sqrt(A) * alpha;
            b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s);
            a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s; break; }
        case FilterType::HighShelf: {
            const double s = 2 * std::sqrt(A) * alpha;
            b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s);
            a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s; break; }
        case FilterType::LowPass:
            b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
        case FilterType::HighPass:
            b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
        case FilterType::Notch:
            b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
        case FilterType::BandPass:
            b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
        case FilterType::AllPass:
            b0 = 1 - alpha; b1 = -2 * cw; b2 = 1 + alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
        default: return c;
    }
    c.b0 = b0 / a0; c.b1 = b1 / a0; c.b2 = b2 / a0; c.a1 = a1 / a0; c.a2 = a2 / a0;
    return c;
}

inline std::complex<double> biquadResponse(const BiquadCoef& c, double fs, double f) {
    const double w = 2.0 * kPi * f / fs;
    const std::complex<double> z1 = std::polar(1.0, -w), z2 = std::polar(1.0, -2.0 * w);
    return (c.b0 + c.b1 * z1 + c.b2 * z2) / (1.0 + c.a1 * z1 + c.a2 * z2);
}
inline double biquadMagnitudeDb(const BiquadCoef& c, double fs, double f) { return linToDb(std::abs(biquadResponse(c, fs, f))); }

struct BiquadState { double z1 = 0, z2 = 0; };
inline float biquadTick(const BiquadCoef& c, BiquadState& s, float x) {
    const double y = c.b0 * x + s.z1;
    s.z1 = c.b1 * x - c.a1 * y + s.z2;
    s.z2 = c.b2 * x - c.a2 * y;
    return (float)y;
}

// Interleaved (1..kMaxCh channels) biquad whose coefficients glide linearly to a new target, so parameter edits never click.
class RampedBiquad {
public:
    void reset() { for (auto& s : st_) s = BiquadState{}; }
    void setImmediate(const BiquadCoef& c) { cur_ = tgt_ = c; left_ = 0; }
    void setTarget(const BiquadCoef& c, int rampFrames) {
        tgt_ = c;
        if (rampFrames <= 0) { cur_ = c; left_ = 0; return; }
        left_ = rampFrames;
        d_.b0 = (tgt_.b0 - cur_.b0) / rampFrames; d_.b1 = (tgt_.b1 - cur_.b1) / rampFrames; d_.b2 = (tgt_.b2 - cur_.b2) / rampFrames;
        d_.a1 = (tgt_.a1 - cur_.a1) / rampFrames; d_.a2 = (tgt_.a2 - cur_.a2) / rampFrames;
    }
    bool idle() const { return left_ == 0 && cur_.isIdentity(); }   // pass-through, state irrelevant
    const BiquadCoef& target() const { return tgt_; }

    // v12: the (usually long) steady part of a block runs without the per-sample ramp test, and stereo runs both channels in one 2-lane
    // double vector. Arithmetic order is exactly the v11 one, so results are bit-identical on targets without FMA contraction.
    void process(float* io, int frames, int ch) {
        if (idle()) return;
        int f = 0;
        for (; f < frames && left_ > 0; ++f) {                       // ramp part: coefficients move every sample
            if (--left_ == 0) cur_ = tgt_;
            else { cur_.b0 += d_.b0; cur_.b1 += d_.b1; cur_.b2 += d_.b2; cur_.a1 += d_.a1; cur_.a2 += d_.a2; }
            for (int c = 0; c < ch; ++c) { float& x = io[(size_t)f * ch + c]; x = biquadTick(cur_, st_[c], x); }
        }
        if (f < frames) steady(io + (size_t)f * ch, frames - f, ch);
    }

    // --- access for fused cascades (ParametricEq): only valid while !ramping() ---
    bool ramping() const { return left_ > 0; }
    const BiquadCoef& coef() const { return cur_; }
    BiquadState& state(int c) { return st_[c]; }

private:
    void steady(float* io, int frames, int ch) {
        const BiquadCoef& c = cur_;
        if (ch == 2) {
            using namespace simd;
            const v2d b0 = splat2d(c.b0), b1 = splat2d(c.b1), b2 = splat2d(c.b2), a1 = splat2d(c.a1), a2 = splat2d(c.a2);
            v2d z1 = v2d{st_[0].z1, st_[1].z1}, z2 = v2d{st_[0].z2, st_[1].z2};
            for (int f = 0; f < frames; ++f) {
                const v2d x = v2d{(double)io[2 * f], (double)io[2 * f + 1]};
                const v2d y = b0 * x + z1;
                z1 = b1 * x - a1 * y + z2;
                z2 = b2 * x - a2 * y;
                io[2 * f] = (float)y[0]; io[2 * f + 1] = (float)y[1];
            }
            st_[0].z1 = z1[0]; st_[1].z1 = z1[1]; st_[0].z2 = z2[0]; st_[1].z2 = z2[1];
            return;
        }
        for (int ch_i = 0; ch_i < ch; ++ch_i) {
            BiquadState s = st_[ch_i];
            for (int f = 0; f < frames; ++f) { float& x = io[(size_t)f * ch + ch_i]; x = biquadTick(c, s, x); }
            st_[ch_i] = s;
        }
    }
    BiquadCoef cur_, tgt_, d_;
    BiquadState st_[kMaxCh];
    int left_ = 0;
};

}  // namespace dsp
}  // namespace hanacx
