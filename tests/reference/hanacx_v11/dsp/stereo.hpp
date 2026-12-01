// HANAC-X DSP — stereo tools: mid/side width with optional bass-mono, and a headphone crossfeed.
// Both are stereo-only (they are skipped for mono streams by the chain).
#pragma once
#include "hanacx_v11/dsp/biquad.hpp"

namespace hanacx_v11 {
namespace dsp {

struct StereoParams {
    float width = 1.0f;        // 0 = mono, 1 = unchanged, 2 = double side level
    float midDb = 0.0f, sideDb = 0.0f;
    float bassMonoHz = 0.0f;   // > 0: side signal below this frequency is removed (tight, mono-compatible low end)
};

class StereoWidth {
public:
    void prepare(double fs) {
        fs_ = fs; ramp_ = std::max(16, (int)(fs * 0.02));
        w_.prepare(fs, 20.0); m_.prepare(fs, 20.0);
        setParams(StereoParams{}, true);
    }
    void reset() { hp_.reset(); }
    void setParams(const StereoParams& p, bool immediate = false) {
        const float width = clampf(finiteOr(p.width, 1.0f), 0.0f, 3.0f);
        const float sideG = width * (float)dbToLin(clampf(finiteOr(p.sideDb, 0.0f), -24.0f, 12.0f));
        const float midG = (float)dbToLin(clampf(finiteOr(p.midDb, 0.0f), -24.0f, 12.0f));
        w_.set(sideG); m_.set(midG);
        if (immediate) { w_.snap(sideG); m_.snap(midG); }
        const float bm = finiteOr(p.bassMonoHz, 0.0f);
        bass_ = bm >= 20.0f;
        hp_.setTarget(bass_ ? designBiquad(FilterType::HighPass, fs_, clampf(bm, 20.0f, 500.0f), 0.0, 0.70710678118654752) : BiquadCoef{},
                      immediate ? 0 : ramp_);
    }
    bool active() const { return bass_ || !w_.settled() || !m_.settled() || w_.value() != 1.0f || m_.value() != 1.0f; }

    void process(float* io, int frames) {                    // interleaved stereo, frames <= kMaxBlock
        for (int f = 0; f < frames; ++f) {
            const float l = io[2 * f], r = io[2 * f + 1];
            mid_[f] = 0.5f * (l + r) * m_.next();
            side_[f] = 0.5f * (l - r) * w_.next();
        }
        if (bass_ || !hp_.idle()) hp_.process(side_, frames, 1);
        for (int f = 0; f < frames; ++f) { io[2 * f] = mid_[f] + side_[f]; io[2 * f + 1] = mid_[f] - side_[f]; }
    }
private:
    double fs_ = 48000; int ramp_ = 960; bool bass_ = false;
    SmoothValue w_, m_;
    RampedBiquad hp_;
    float mid_[kMaxBlock] = {}, side_[kMaxBlock] = {};
};

struct CrossfeedParams {
    float levelDb = -6.0f;     // level of the opposite-ear feed relative to the direct signal (-3 strong ... -12 subtle)
    float cutoffHz = 700.0f;   // feed is low-passed (head shadow)
    float delayUs = 250.0f;    // interaural time difference of the feed
};

// Out_L = L - g*LP(L) + g*delay(LP(R))  (and mirrored). Only the low band is shared between ears; highs keep full separation,
// and a centred (mono) signal keeps its level. g = 10^(level/20).
class Crossfeed {
public:
    void prepare(double fs) { fs_ = fs; ramp_ = std::max(16, (int)(fs * 0.02)); g_.prepare(fs, 20.0); setParams(CrossfeedParams{}, true); reset(); }
    void reset() { lp_.reset(); std::memset(dl_, 0, sizeof(dl_)); wi_ = 0; }
    void setParams(const CrossfeedParams& p, bool immediate = false) {
        const float g = (float)dbToLin(clampf(finiteOr(p.levelDb, -6.0f), -20.0f, -1.0f));
        g_.set(g); if (immediate) g_.snap(g);
        lp_.setTarget(designBiquad(FilterType::LowPass, fs_, clampf(finiteOr(p.cutoffHz, 700.0f), 200.0f, 2000.0f), 0.0, 0.5), immediate ? 0 : ramp_);
        delay_ = clampf(finiteOr(p.delayUs, 250.0f), 0.0f, 600.0f) * 1e-6f * (float)fs_;
        delay_ = std::min(delay_, (float)(kDelay - 3));
    }
    void process(float* io, int frames) {                    // interleaved stereo, frames <= kMaxBlock
        std::memcpy(lpbuf_, io, (size_t)frames * 2 * sizeof(float));
        lp_.process(lpbuf_, frames, 2);
        const int di = (int)delay_; const float fr = delay_ - (float)di;
        for (int f = 0; f < frames; ++f) {
            const float g = g_.next();
            const float lpl = lpbuf_[2 * f], lpr = lpbuf_[2 * f + 1];
            dl_[0][wi_] = lpl; dl_[1][wi_] = lpr;
            const int i0 = (wi_ - di) & (kDelay - 1), i1 = (wi_ - di - 1) & (kDelay - 1);
            const float dLpl = dl_[0][i0] + (dl_[0][i1] - dl_[0][i0]) * fr;
            const float dLpr = dl_[1][i0] + (dl_[1][i1] - dl_[1][i0]) * fr;
            wi_ = (wi_ + 1) & (kDelay - 1);
            io[2 * f]     += g * (dLpr - lpl);
            io[2 * f + 1] += g * (dLpl - lpr);
        }
    }
private:
    static constexpr int kDelay = 128;                       // power of two, > 600 us at 192 kHz
    double fs_ = 48000; int ramp_ = 960, wi_ = 0; float delay_ = 12.0f;
    SmoothValue g_;
    RampedBiquad lp_;
    float dl_[2][kDelay] = {};
    float lpbuf_[kMaxBlock * 2] = {};
};

}  // namespace dsp
}  // namespace hanacx_v11
