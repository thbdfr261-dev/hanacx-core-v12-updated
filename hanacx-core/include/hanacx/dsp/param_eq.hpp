// HANAC-X DSP — 16-band parametric EQ (peak / shelves / HP / LP / notch / band-pass / all-pass), zero latency,
// double-precision biquads, glitch-free parameter changes, optional automatic headroom (no digital clipping from boosts).
#pragma once
#include "hanacx/dsp/biquad.hpp"

namespace hanacx {
namespace dsp {

constexpr int kEqBands = 40;   // 32 True-PEQ bands + 5 tone filters (mud cut, bass, mid, treble, clarity) + 3 spare: the Sound Lab page maps onto all of them. Idle bands cost nothing.

struct EqBandParams {
    bool on = false;
    int type = (int)FilterType::Peak;     // FilterType
    float freq = 1000.0f, gainDb = 0.0f, q = 1.0f;
};
struct EqParams {
    float preampDb = 0.0f;
    bool autoPreamp = true;               // lower the preamp by the largest boost so the curve can never push past 0 dBFS
    EqBandParams band[kEqBands];
};

class ParametricEq {
public:
    void prepare(double fs, int ch) {
        fs_ = fs; ch_ = std::min(std::max(ch, 1), kMaxCh);
        rampFrames_ = std::max(16, (int)(fs * 0.02));
        pre_.prepare(fs, 20.0);
        reset();
        EqParams flat; setParams(flat, 0.0f, true);
    }
    void reset() { for (auto& b : bands_) b.reset(); }

    // `extraGainDb` is the automatic headroom computed by computeHeadroomDb() on the control thread (<= 0).
    void setParams(const EqParams& p, float extraGainDb, bool immediate = false) {
        for (int i = 0; i < kEqBands; ++i) bands_[i].setTarget(coefFor(p.band[i]), immediate ? 0 : rampFrames_);
        const float g = (float)dbToLin(p.preampDb + (p.autoPreamp ? extraGainDb : 0.0f));
        pre_.set(g);
        if (immediate) pre_.snap(g);
    }

    void process(float* io, int frames) {
        if (!pre_.settled() || pre_.value() != 1.0f) {
            for (int f = 0; f < frames; ++f) { const float g = pre_.next(); for (int c = 0; c < ch_; ++c) io[(size_t)f * ch_ + c] *= g; }
        }
        if (ch_ == 2 && processFused(io, frames)) return;
        for (auto& b : bands_) b.process(io, frames, ch_);
    }

    // Combined magnitude response (dB) of a parameter set at frequency f; preamp excluded.
    static double responseDb(const EqParams& p, double fs, double f) {
        double db = 0;
        for (int i = 0; i < kEqBands; ++i) { const BiquadCoef c = coefFor(p.band[i], fs); if (!c.isIdentity()) db += biquadMagnitudeDb(c, fs, f); }
        return db;
    }
    // Control-thread helper (not RT-safe cost: ~2k complex evals). Returns the extra gain (<= 0 dB) that keeps
    // preamp + the curve's largest boost at or below 0 dB: e.g. +6 dB boost, preamp 0 -> -6 dB; preamp already -10 -> 0.
    static float computeHeadroomDb(const EqParams& p, double fs) {
        double boost = 0.0;
        for (int i = 0; i < 192; ++i) {
            const double f = 20.0 * std::pow(1000.0, i / 191.0);          // 20 Hz .. 20 kHz, log grid
            if (f < 0.49 * fs) boost = std::max(boost, responseDb(p, fs, f));
        }
        return (float)-std::max(0.0, boost + p.preampDb);
    }

private:
    // v12: all ACTIVE bands in one pass over the block. Stereo = one 2-lane double vector per band; the state stays in double between bands
    // (no float round-trip, so equal or better accuracy than v11), and the many independent band recurrences overlap in the CPU pipeline
    // instead of one long latency-bound chain per band. Only when no band is ramping (a parameter edit takes the per-band path for ~20 ms).
    bool processFused(float* io, int frames) {
        using namespace simd;
        int n = 0;
        for (auto& b : bands_) {
            if (b.idle()) continue;
            if (b.ramping()) return false;
            const BiquadCoef& c = b.coef();
            b0_[n] = c.b0; b1_[n] = c.b1; b2_[n] = c.b2; a1_[n] = c.a1; a2_[n] = c.a2;
            z1_[n] = v2d{b.state(0).z1, b.state(1).z1}; z2_[n] = v2d{b.state(0).z2, b.state(1).z2};
            idx_[n++] = &b;
        }
        if (n == 0) return true;
        for (int f = 0; f < frames; ++f) {
            v2d x = v2d{(double)io[2 * f], (double)io[2 * f + 1]};
            for (int k = 0; k < n; ++k) {
                const v2d y = splat2d(b0_[k]) * x + z1_[k];
                z1_[k] = (splat2d(b1_[k]) * x + z2_[k]) - splat2d(a1_[k]) * y;   // y enters last: shorter recurrence than ((b1 x - a1 y) + z2)
                z2_[k] = splat2d(b2_[k]) * x - splat2d(a2_[k]) * y;
                x = y;
            }
            io[2 * f] = (float)x[0]; io[2 * f + 1] = (float)x[1];
        }
        for (int k = 0; k < n; ++k) { BiquadState& s0 = idx_[k]->state(0); BiquadState& s1 = idx_[k]->state(1); s0.z1 = z1_[k][0]; s1.z1 = z1_[k][1]; s0.z2 = z2_[k][0]; s1.z2 = z2_[k][1]; }
        return true;
    }
    double b0_[kEqBands], b1_[kEqBands], b2_[kEqBands], a1_[kEqBands], a2_[kEqBands];
    simd::v2d z1_[kEqBands], z2_[kEqBands];
    RampedBiquad* idx_[kEqBands];

    BiquadCoef coefFor(const EqBandParams& b) const { return coefFor(b, fs_); }
    static BiquadCoef coefFor(const EqBandParams& b, double fs) {
        if (!b.on || b.type <= 0 || b.type > 8) return BiquadCoef{};
        const FilterType t = (FilterType)b.type;
        if ((t == FilterType::Peak || t == FilterType::LowShelf || t == FilterType::HighShelf) && std::fabs(b.gainDb) < 0.005f) return BiquadCoef{};
        return designBiquad(t, fs, b.freq, b.gainDb, b.q);
    }
    double fs_ = 48000; int ch_ = 2, rampFrames_ = 960;
    SmoothValue pre_;
    RampedBiquad bands_[kEqBands];
};

}  // namespace dsp
}  // namespace hanacx
