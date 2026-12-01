// HANAC-X DSP — 16-band parametric EQ (peak / shelves / HP / LP / notch / band-pass / all-pass), zero latency,
// double-precision biquads, glitch-free parameter changes, optional automatic headroom (no digital clipping from boosts).
#pragma once
#include "hanacx_v11/dsp/biquad.hpp"

namespace hanacx_v11 {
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
}  // namespace hanacx_v11
