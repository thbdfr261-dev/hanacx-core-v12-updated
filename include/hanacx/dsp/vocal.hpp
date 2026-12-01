// HANAC-X DSP — vocal tools.
//
//   VocalSaturator : "Vocal Drive". Takes the centre (Mid) signal, keeps only the vocal band (lowHz..highHz), pushes it into an
//                    anti-aliased tanh stage (1st-order ADAA) and adds the difference back in parallel. The saturated band is
//                    RMS-matched to the dry band, so the result is thicker / warmer / more present WITHOUT getting louder.
//                    warmth adds a bias (even harmonics, tube-like) and darkens the harmonic tail.
//   VocalDoubler   : stereo double-tracking (ADT). The Mid band feeds two modulated, differently delayed voices that are panned
//                    left / right. Dry path is untouched, so the module adds no latency.
//
// Both are real-time safe (no allocation after prepare(), no locks), click-free on parameter changes and have zero latency.
// Stereo is where they matter: the doubler is stereo-only, the saturator also runs on mono.
#pragma once
#include <vector>
#include "hanacx/dsp/biquad.hpp"
#include "hanacx/dsp/common.hpp"

namespace hanacx {
namespace dsp {

struct VocalSatParams {
    bool on = false;
    float drive = 0.0f;      // 0 .. 1   (input gain 0 .. +20 dB into the saturator, exponential law)
    float warmth = 0.0f;     // 0 .. 1   even-harmonic bias + softer harmonic tail
    float mix = 1.0f;        // 0 .. 1   dry band <-> saturated band
    float lowHz = 180.0f;    // 100 .. 500   lower edge of the vocal band
    float highHz = 6000.0f;  // 2000 .. 10000 upper edge of the vocal band
};

class VocalSaturator {
public:
    void prepare(double fs, int ch) {
        fs_ = fs; ch_ = std::min(std::max(ch, 1), kMaxCh);
        drv_.prepare(fs, 25.0); wrm_.prepare(fs, 25.0); mix_.prepare(fs, 25.0);
        drv_.snap(0.0f); wrm_.snap(0.0f); mix_.snap(1.0f);
        eCoef_ = 1.0 - std::exp(-1.0 / (fs * 0.12));          // 120 ms energy tracker (input and output share it, so the ratio is steady)
        dcR_ = 1.0 - 2.0 * kPi * 15.0 / fs;                   // DC blocker (~15 Hz) for the bias asymmetry
        reset();
        setParams(VocalSatParams{}, true);
    }
    void reset() {
        hp_.reset(); lp_.reset(); tilt_.reset();
        uPrev_ = 0.0; fPrev_ = 0.0; bPrev_ = 0.0; dcX_ = dcY_ = 0.0; eIn_ = eOut_ = 0.0; first_ = true; gCache_ = -1.0;
    }
    void setParams(const VocalSatParams& p, bool immediate = false) {
        p_ = p;
        const float d = p_.on ? clampf(finiteOr(p_.drive, 0.0f), 0.0f, 1.0f) : 0.0f;
        const float w = clampf(finiteOr(p_.warmth, 0.0f), 0.0f, 1.0f);
        const float m = clampf(finiteOr(p_.mix, 1.0f), 0.0f, 1.0f);
        drv_.set(d); wrm_.set(w); mix_.set(m);
        if (immediate) { drv_.snap(d); wrm_.snap(w); mix_.snap(m); }
        const double lo = clampf(finiteOr(p_.lowHz, 180.0f), 100.0f, 500.0f);
        const double hi = clampf(finiteOr(p_.highHz, 6000.0f), 2000.0f, 10000.0f);
        const double tiltHz = clampd(16000.0 - 9000.0 * w, 6500.0, 0.45 * fs_);
        const BiquadCoef hp = designBiquad(FilterType::HighPass, fs_, lo, 0.0, 0.70710678118654752);
        const BiquadCoef lp = designBiquad(FilterType::LowPass, fs_, hi, 0.0, 0.70710678118654752);
        const BiquadCoef tl = designBiquad(FilterType::LowPass, fs_, tiltHz, 0.0, 0.70710678118654752);
        if (immediate) { hp_.setImmediate(hp); lp_.setImmediate(lp); tilt_.setImmediate(tl); }
        else { const int r = std::max(16, (int)(fs_ * 0.02)); hp_.setTarget(hp, r); lp_.setTarget(lp, r); tilt_.setTarget(tl, r); }
    }

    void process(float* io, int frames) {
        if (drv_.settled() && drv_.value() <= 1e-5f) { idle_ = true; return; }
        if (idle_) { reset(); idle_ = false; }                 // restart from a clean state after a silent stretch
        for (int f = 0; f < frames; ++f)                       // centre signal
            mid_[f] = ch_ == 2 ? 0.5f * (io[(size_t)f * 2] + io[(size_t)f * 2 + 1]) : io[f];
        hp_.process(mid_, frames, 1); lp_.process(mid_, frames, 1);            // vocal band
        double g = 1.0, bias = 0.0, tb = 0.0, sech2 = 1.0;
        for (int f = 0; f < frames; ++f) {
            // v12: pow / tanh only when drive / warmth are still moving (they are constants for almost every block)
            const bool dMove = !drv_.settled(), wMove = !wrm_.settled();
            const float dv = drv_.next(), wv = wrm_.next();
            if (dMove || gCache_ < 0.0) { g = std::pow(10.0, (double)dv); gCache_ = g; } else g = gCache_;          // drive law: 0..+20 dB, so every knob step is the same number of dB
            if (wMove || f == 0) { bias = 0.35 * (double)wv; tb = std::tanh(bias); sech2 = 1.0 - tb * tb; }
            const double b = mid_[f];
            const double u = g * b + bias;
            if (first_) { uPrev_ = u; fPrev_ = lnCosh(u); bPrev_ = b; first_ = false; }   // no start-up transient from the bias step
            // 1st-order ADAA tanh: (F(u) - F(uPrev)) / (u - uPrev), F = ln cosh. Behaves like tanh evaluated half a sample back.
            const double du = u - uPrev_, fu = lnCosh(u);
            const double y = std::fabs(du) < 1e-6 ? std::tanh(0.5 * (u + uPrev_)) : (fu - fPrev_) / du;
            uPrev_ = u; fPrev_ = fu;                           // v12: F(uPrev) is the previous sample's F(u) - one lnCosh per sample instead of two
            const double ref = 0.5 * (b + bPrev_);             // linear reference at the same half-sample point
            bPrev_ = b;
            const double yn = (y - tb) / (g * sech2);          // unit small-signal gain, so (yn - ref) holds only the non-linear part
            const double yd = yn - dcX_ + dcR_ * dcY_;         // DC blocker
            dcX_ = yn; dcY_ = yd;
            eIn_ += eCoef_ * (ref * ref - eIn_); eOut_ += eCoef_ * (yd * yd - eOut_);
            const double mk = clampd(std::sqrt((eIn_ + 1e-10) / (eOut_ + 1e-10)), 1.0, 4.0);   // loudness match: thicker, not louder
            res_[f] = (float)((double)mix_.next() * (yd * mk - ref));
        }
        tilt_.process(res_, frames, 1);                        // warmth darkens the harmonic tail
        if (ch_ == 2) for (int f = 0; f < frames; ++f) { io[(size_t)f * 2] += res_[f]; io[(size_t)f * 2 + 1] += res_[f]; }
        else for (int f = 0; f < frames; ++f) io[f] += res_[f];
    }

private:
    // ln cosh(x), overflow-safe: |x| + ln(1 + e^(-2|x|)) - ln 2
    static double lnCosh(double x) { const double a = std::fabs(x); return a + std::log1p(std::exp(-2.0 * a)) - 0.69314718055994531; }

    VocalSatParams p_;
    double fs_ = 48000.0; int ch_ = 2;
    SmoothValue drv_, wrm_, mix_;
    RampedBiquad hp_, lp_, tilt_;
    double eCoef_ = 0.0002, dcR_ = 0.998;
    double uPrev_ = 0.0, fPrev_ = 0.0, gCache_ = -1.0, bPrev_ = 0.0, dcX_ = 0.0, dcY_ = 0.0, eIn_ = 0.0, eOut_ = 0.0;
    bool idle_ = true, first_ = true;
    float mid_[kMaxBlock] = {};
    float res_[kMaxBlock] = {};
};

struct VocalDoublerParams {
    bool on = false;
    float amount = 0.0f;     // 0 .. 1   level of the doubled voices (up to about -8 dB below the dry vocal)
    float timeMs = 22.0f;    // 8 .. 50  centre delay of the two voices
    float depth = 0.5f;      // 0 .. 1   delay modulation (0 .. 2.5 ms, about +-0 .. 13 cents of drift)
    float spread = 0.8f;     // 0 .. 1   0 = both voices centred (mono double), 1 = hard left / hard right
};

class VocalDoubler {
public:
    void prepare(double fs, int ch) {
        fs_ = fs; ch_ = std::min(std::max(ch, 1), kMaxCh);
        size_t n = 1; while ((double)n < fs * 0.064 + 8.0) n <<= 1;                  // >= 64 ms of delay line, power of two
        line_.assign(n, 0.0f); mask_ = n - 1;
        amt_.prepare(fs, 25.0); tim_.prepare(fs, 80.0); dep_.prepare(fs, 40.0); spr_.prepare(fs, 40.0);
        amt_.snap(0.0f); tim_.snap(22.0f); dep_.snap(0.5f); spr_.snap(0.8f);
        incA_ = 2.0 * kPi * 0.31 / fs; incB_ = 2.0 * kPi * 0.43 / fs;
        rsA_ = std::sin(incA_); rcA_ = std::cos(incA_); rsB_ = std::sin(incB_); rcB_ = std::cos(incB_);
        reset();
        setParams(VocalDoublerParams{}, true);
    }
    void reset() {
        hp_.reset(); lp_.reset();
        std::fill(line_.begin(), line_.end(), 0.0f);
        w_ = 0; phA_ = 0.0; phB_ = 1.5707963267948966;
        sA_ = 0.0; cA_ = 1.0; sB_ = 1.0; cB_ = 0.0;                 // sin/cos of the two LFO phases (rotated, not recomputed)
    }
    void setParams(const VocalDoublerParams& p, bool immediate = false) {
        p_ = p;
        const float a = p_.on ? clampf(finiteOr(p_.amount, 0.0f), 0.0f, 1.0f) : 0.0f;
        const float t = clampf(finiteOr(p_.timeMs, 22.0f), 8.0f, 50.0f);
        const float d = clampf(finiteOr(p_.depth, 0.5f), 0.0f, 1.0f);
        const float s = clampf(finiteOr(p_.spread, 0.8f), 0.0f, 1.0f);
        amt_.set(a); tim_.set(t); dep_.set(d); spr_.set(s);
        if (immediate) { amt_.snap(a); tim_.snap(t); dep_.snap(d); spr_.snap(s); }
        const BiquadCoef hp = designBiquad(FilterType::HighPass, fs_, 180.0, 0.0, 0.70710678118654752);
        const BiquadCoef lp = designBiquad(FilterType::LowPass, fs_, 7000.0, 0.0, 0.70710678118654752);
        hp_.setImmediate(hp); lp_.setImmediate(lp);
    }

    void process(float* io, int frames) {
        if (ch_ != 2 || line_.empty()) return;
        if (amt_.settled() && amt_.value() <= 1e-5f) { idle_ = true; return; }
        if (idle_) { reset(); idle_ = false; }
        for (int f = 0; f < frames; ++f) mid_[f] = 0.5f * (io[(size_t)f * 2] + io[(size_t)f * 2 + 1]);
        hp_.process(mid_, frames, 1); lp_.process(mid_, frames, 1);
        const double msToSmp = fs_ * 0.001;
        for (int f = 0; f < frames; ++f) {
            line_[w_ & mask_] = mid_[f];
            const double t = (double)tim_.next(), dep = (double)dep_.next(), s = (double)spr_.next(), a = (double)amt_.next();
            const double modMs = 2.5 * dep;
            const double dA = (t * 0.86 + modMs * sA_) * msToSmp;                  // voice A: shorter, goes left
            const double dB = (t * 1.14 + modMs * sB_) * msToSmp;                  // voice B: longer, goes right
            { const double s2 = sA_ * rcA_ + cA_ * rsA_; cA_ = cA_ * rcA_ - sA_ * rsA_; sA_ = s2; }   // v12: rotate the LFO phasors (no std::sin per sample)
            { const double s2 = sB_ * rcB_ + cB_ * rsB_; cB_ = cB_ * rcB_ - sB_ * rsB_; sB_ = s2; }
            const double va = tap(dA), vb = tap(dB);
            const double cross = 1.0 - s, norm = 0.4 * a / (1.0 + cross);   // mono-sum gain g = norm*(1+cross)/2 is 0.2*a for every spread -> |1 + g(e^-jwtA + e^-jwtB)| >= 1 - 2g (worst comb dip -4.4 dB at amount 1)
            io[(size_t)f * 2] += (float)(norm * (va + cross * vb));
            io[(size_t)f * 2 + 1] += (float)(norm * (vb + cross * va));
            ++w_;
        }
        { const double nA = 1.0 / std::sqrt(sA_ * sA_ + cA_ * cA_), nB = 1.0 / std::sqrt(sB_ * sB_ + cB_ * cB_); sA_ *= nA; cA_ *= nA; sB_ *= nB; cB_ *= nB; }   // keep |phasor| = 1 (drift ~1e-16 per sample)
    }

private:
    // 4-point Hermite interpolation, `d` samples behind the newest written sample (d >= 2).
    double tap(double d) const {
        const double pos = (double)(w_) - d;
        const double fl = std::floor(pos); const double fr = pos - fl; const long long i = (long long)fl;
        const double y0 = line_[(size_t)(i - 1) & mask_], y1 = line_[(size_t)i & mask_], y2 = line_[(size_t)(i + 1) & mask_], y3 = line_[(size_t)(i + 2) & mask_];
        const double c0 = y1, c1 = 0.5 * (y2 - y0), c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3, c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
        return ((c3 * fr + c2) * fr + c1) * fr + c0;
    }

    VocalDoublerParams p_;
    double fs_ = 48000.0; int ch_ = 2;
    SmoothValue amt_, tim_, dep_, spr_;
    RampedBiquad hp_, lp_;
    std::vector<float> line_; size_t mask_ = 0, w_ = 0;
    double incA_ = 0.00004, incB_ = 0.00006, phA_ = 0.0, phB_ = 1.5707963267948966;
    double sA_ = 0.0, cA_ = 1.0, sB_ = 1.0, cB_ = 0.0, rsA_ = 0.0, rcA_ = 1.0, rsB_ = 0.0, rcB_ = 1.0;
    bool idle_ = true;
    float mid_[kMaxBlock] = {};
};

}  // namespace dsp
}  // namespace hanacx
