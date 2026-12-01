// HANAC-X DSP — Linkwitz-Riley (LR4) 3-band crossover, soft-knee compressor with a decoupled peak detector,
// and a stereo-linked 3-band compressor built from them. Zero lookahead (true-peak limiter follows in the chain).
//
// Crossover: low = LR4-LP(f1); mid = LR4-LP(f2) of LR4-HP(f1); high = LR4-HP(f1)->LR4-HP(f2). The low band is run through an
// all-pass equivalent of the f2 split (LP2 + HP2) so the three bands sum to a flat magnitude with a common phase.
#pragma once
#include "hanacx/dsp/biquad.hpp"
#include "hanacx/dsp/fastmath.hpp"

namespace hanacx {
namespace dsp {

class Lr4 {   // 4th-order Linkwitz-Riley = two cascaded Butterworth biquads
public:
    void reset() { a_.reset(); b_.reset(); }
    void set(bool highPass, double fs, double f, int rampFrames) {
        const BiquadCoef c = designBiquad(highPass ? FilterType::HighPass : FilterType::LowPass, fs, f, 0.0, 0.70710678118654752);
        a_.setTarget(c, rampFrames); b_.setTarget(c, rampFrames);
    }
    void setImmediate(bool highPass, double fs, double f) {
        const BiquadCoef c = designBiquad(highPass ? FilterType::HighPass : FilterType::LowPass, fs, f, 0.0, 0.70710678118654752);
        a_.setImmediate(c); b_.setImmediate(c);
    }
    void process(float* io, int frames, int ch) { a_.process(io, frames, ch); b_.process(io, frames, ch); }
    // for the fused stereo crossover (both sections always carry the same coefficients)
    bool ramping() const { return a_.ramping() || b_.ramping(); }
    const BiquadCoef& coef() const { return a_.coef(); }
    RampedBiquad& sectionA() { return a_; }
    RampedBiquad& sectionB() { return b_; }
private:
    RampedBiquad a_, b_;
};

class Crossover3 {
public:
    void prepare(double fs, int ch, double f1 = 200.0, double f2 = 3000.0) {
        fs_ = fs; ch_ = std::min(std::max(ch, 1), kMaxCh); ramp_ = std::max(16, (int)(fs * 0.02));
        apply(f1, f2, true);
    }
    void reset() { lp1_.reset(); hp1_.reset(); lp2_.reset(); hp2_.reset(); apLp_.reset(); apHp_.reset(); }
    void setFrequencies(double f1, double f2) { apply(f1, f2, false); }

    // in -> low/mid/high (all interleaved, `frames` <= kMaxBlock). `in` may alias none of the outputs.
    void split(const float* in, int frames, float* low, float* mid, float* high) {
        if (ch_ == 2 && splitFusedStereo(in, frames, low, mid, high)) return;
        const size_t n = (size_t)frames * ch_;
        std::memcpy(low, in, n * sizeof(float));
        std::memcpy(high, in, n * sizeof(float));
        lp1_.process(low, frames, ch_);                    // low   (f1)
        hp1_.process(high, frames, ch_);                   // rest
        std::memcpy(mid, high, n * sizeof(float));
        lp2_.process(mid, frames, ch_);                    // mid
        hp2_.process(high, frames, ch_);                   // high
        std::memcpy(tmp_, low, n * sizeof(float));         // phase-align the low band with the f2 split
        apLp_.process(low, frames, ch_);
        apHp_.process(tmp_, frames, ch_);
        for (size_t i = 0; i < n; ++i) low[i] += tmp_[i];
    }
    double f1() const { return f1_; }
    double f2() const { return f2_; }
private:
    // v12: all 12 biquad sections in ONE frame loop (stereo = 2-lane double). The 8 independent recurrences overlap in the pipeline instead of 12
    // latency-bound passes over the block; state stays in double between sections. Only while no filter is ramping (a frequency edit takes ~20 ms).
    struct Sec { simd::v2d b0, b1, b2, a1, a2, z1, z2; };
    static HX_INLINE simd::v2d run(Sec& s, simd::v2d x) {
        const simd::v2d y = s.b0 * x + s.z1;
        s.z1 = (s.b1 * x + s.z2) - s.a1 * y;
        s.z2 = s.b2 * x - s.a2 * y;
        return y;
    }
    static void load(Sec& s, RampedBiquad& r) {
        using namespace simd; const BiquadCoef& c = r.coef();
        s.b0 = splat2d(c.b0); s.b1 = splat2d(c.b1); s.b2 = splat2d(c.b2); s.a1 = splat2d(c.a1); s.a2 = splat2d(c.a2);
        s.z1 = v2d{r.state(0).z1, r.state(1).z1}; s.z2 = v2d{r.state(0).z2, r.state(1).z2};
    }
    static void store(const Sec& s, RampedBiquad& r) { r.state(0).z1 = s.z1[0]; r.state(1).z1 = s.z1[1]; r.state(0).z2 = s.z2[0]; r.state(1).z2 = s.z2[1]; }
    bool splitFusedStereo(const float* in, int frames, float* low, float* mid, float* high) {
        Lr4* lr[6] = {&lp1_, &hp1_, &lp2_, &hp2_, &apLp_, &apHp_};
        for (Lr4* l : lr) if (l->ramping()) return false;
        Sec s[12];
        for (int i = 0; i < 6; ++i) { load(s[2 * i], lr[i]->sectionA()); load(s[2 * i + 1], lr[i]->sectionB()); }
        for (int f = 0; f < frames; ++f) {
            const simd::v2d x = simd::v2d{(double)in[2 * f], (double)in[2 * f + 1]};
            const simd::v2d l = run(s[1], run(s[0], x));                       // lp1 (LR4 low at f1)
            const simd::v2d h = run(s[3], run(s[2], x));                       // hp1
            const simd::v2d m = run(s[5], run(s[4], h));                       // lp2 of hp1 -> mid
            const simd::v2d hi = run(s[7], run(s[6], h));                      // hp2 of hp1 -> high
            const simd::v2d lo = run(s[9], run(s[8], l)) + run(s[11], run(s[10], l));   // low through the f2 all-pass equivalent
            low[2 * f] = (float)lo[0]; low[2 * f + 1] = (float)lo[1];
            mid[2 * f] = (float)m[0]; mid[2 * f + 1] = (float)m[1];
            high[2 * f] = (float)hi[0]; high[2 * f + 1] = (float)hi[1];
        }
        for (int i = 0; i < 6; ++i) { store(s[2 * i], lr[i]->sectionA()); store(s[2 * i + 1], lr[i]->sectionB()); }
        return true;
    }
    void apply(double f1, double f2, bool immediate) {
        f1_ = clampd(f1, 40.0, 1000.0);
        f2_ = clampd(f2, std::max(f1_ * 1.5, 500.0), std::min(12000.0, 0.45 * fs_));
        const int r = immediate ? 0 : ramp_;
        if (immediate) { lp1_.setImmediate(false, fs_, f1_); hp1_.setImmediate(true, fs_, f1_); lp2_.setImmediate(false, fs_, f2_);
                         hp2_.setImmediate(true, fs_, f2_); apLp_.setImmediate(false, fs_, f2_); apHp_.setImmediate(true, fs_, f2_); }
        else { lp1_.set(false, fs_, f1_, r); hp1_.set(true, fs_, f1_, r); lp2_.set(false, fs_, f2_, r);
               hp2_.set(true, fs_, f2_, r); apLp_.set(false, fs_, f2_, r); apHp_.set(true, fs_, f2_, r); }
    }
    double fs_ = 48000, f1_ = 200, f2_ = 3000; int ch_ = 2, ramp_ = 960;
    Lr4 lp1_, hp1_, lp2_, hp2_, apLp_, apHp_;
    float tmp_[kMaxBlock * kMaxCh] = {};
};

struct CompParams {
    float thresholdDb = -24.0f, ratio = 2.0f, attackMs = 10.0f, releaseMs = 120.0f, kneeDb = 6.0f, makeupDb = 0.0f;
};

class Compressor {
public:
    void prepare(double fs) { fs_ = fs; setParams(CompParams{}); reset(); }
    void reset() { y1_ = 0.0f; y_ = 0.0f; grMax_ = 0.0f; }
    void setParams(const CompParams& p) {
        p_ = p;
        p_.ratio = clampf(finiteOr(p_.ratio, 2.0f), 1.0f, 100.0f);
        p_.kneeDb = clampf(finiteOr(p_.kneeDb, 6.0f), 0.0f, 24.0f);
        const float at = clampf(finiteOr(p_.attackMs, 10.0f), 0.05f, 500.0f), rl = clampf(finiteOr(p_.releaseMs, 120.0f), 5.0f, 5000.0f);
        att_ = (float)std::exp(-1.0 / (fs_ * at * 0.001)); rel_ = (float)std::exp(-1.0 / (fs_ * rl * 0.001));
        mk_ = (float)dbToLin(clampf(finiteOr(p_.makeupDb, 0.0f), -24.0f, 36.0f));
        slope_ = 1.0f - 1.0f / p_.ratio;
    }
    // Interleaved in place; the detector is linked across channels (max of |x|) so the stereo image does not shift.
    void process(float* io, int frames, int ch) {
        const float thr = p_.thresholdDb, knee = p_.kneeDb;
        const bool unity = slope_ <= 0.0f && mk_ == 1.0f && y_ == 0.0f && y1_ == 0.0f;
        if (unity) { grMax_ = 0.0f; return; }
        float grMax = 0.0f;
        for (int f = 0; f < frames; ++f) {
            float* fr = io + (size_t)f * ch;
            float lvl = 0.0f; for (int c = 0; c < ch; ++c) lvl = std::max(lvl, std::fabs(fr[c]));
            const float xdb = fm::fastDbFromLin(std::max(lvl, 1e-9f));            // v12: |err| < 1.4e-5 dB vs 20*log10
            const float over = xdb - thr;
            float r;                                                 // desired gain reduction, dB >= 0
            if (knee < 0.01f) r = over > 0.0f ? slope_ * over : 0.0f;
            else if (2.0f * over < -knee) r = 0.0f;
            else if (2.0f * std::fabs(over) <= knee) { const float t = over + 0.5f * knee; r = slope_ * t * t / (2.0f * knee); }
            else r = slope_ * over;
            y1_ = std::max(r, rel_ * y1_ + (1.0f - rel_) * r);       // decoupled peak detector (Giannoulis et al.)
            y_ = att_ * y_ + (1.0f - att_) * y1_;
            if (y_ < 1e-6f && y1_ < 1e-6f) { y_ = 0.0f; y1_ = 0.0f; }
            grMax = std::max(grMax, y_);
            const float g = fm::fastExp2(-0.16609640474f * y_) * mk_;   // 10^(-y/20), v12: rel err < 3e-7
            for (int c = 0; c < ch; ++c) fr[c] *= g;
        }
        grMax_ = grMax;
    }
    float lastGrDb() const { return grMax_; }     // max gain reduction in the last block (dB, >= 0)
private:
    CompParams p_;
    double fs_ = 48000; float att_ = 0, rel_ = 0, mk_ = 1, slope_ = 0.5f, y1_ = 0, y_ = 0, grMax_ = 0;
};

struct MbcParams {
    float xover1 = 200.0f, xover2 = 3000.0f;
    CompParams band[3];
    MbcParams() { band[0].thresholdDb = -26; band[1].thresholdDb = -24; band[2].thresholdDb = -24; }
};

class MultibandCompressor {
public:
    void prepare(double fs, int ch) {
        ch_ = std::min(std::max(ch, 1), kMaxCh);
        xo_.prepare(fs, ch_);
        for (auto& c : comp_) c.prepare(fs);
        setParams(MbcParams{});
    }
    void reset() { xo_.reset(); for (auto& c : comp_) c.reset(); }
    void setParams(const MbcParams& p) {
        xo_.setFrequencies(p.xover1, p.xover2);
        for (int i = 0; i < 3; ++i) comp_[i].setParams(p.band[i]);
    }
    void process(float* io, int frames) {                           // frames <= kMaxBlock
        xo_.split(io, frames, low_, mid_, high_);
        comp_[0].process(low_, frames, ch_); comp_[1].process(mid_, frames, ch_); comp_[2].process(high_, frames, ch_);
        const size_t n = (size_t)frames * ch_;
        for (size_t i = 0; i < n; ++i) io[i] = low_[i] + mid_[i] + high_[i];
    }
    float grDb(int band) const { return comp_[band].lastGrDb(); }
private:
    int ch_ = 2;
    Crossover3 xo_;
    Compressor comp_[3];
    float low_[kMaxBlock * kMaxCh] = {}, mid_[kMaxBlock * kMaxCh] = {}, high_[kMaxBlock * kMaxCh] = {};
};


// "Glue" bus compressor: a faithful port of the web page's AudioWorklet glue stage (aura-master), so native and web sound the same.
// Wide-band, stereo-linked; threshold -8 - 0.16*amount dB, ratio 1 + 2.5*amount/100, 6 dB soft knee (same formula), one-pole level envelope
// (attack/release), one-pole sidechain HIGH-PASS in front of the detector (keeps heavy bass from pumping the mix), parallel mix applied as a gain
// blend (1 + (g - 1) * mix, identical to a dry/wet blend of the two signals) and makeup. amount <= 0 = bypass (makeup is part of the glue stage).
struct GlueParams {
    float amount = 0.0f;        // 0 .. 100
    float attackMs = 12.0f;     // 0.1 .. 500
    float releaseMs = 220.0f;   // 5 .. 5000
    float mix = 1.0f;           // 0 .. 1 (1 = fully compressed, 0 = untouched)
    float scHz = 20.0f;         // 5 .. 1000 sidechain high-pass corner
    float makeupDb = 0.0f;      // -24 .. 36
};

class GlueCompressor {
public:
    void prepare(double fs, int ch) { fs_ = fs; ch_ = std::min(std::max(ch, 1), kMaxCh); setParams(GlueParams{}); reset(); }
    void reset() { for (float& v : sc_) v = 0.0f; env_ = 0.0f; gr_ = 0.0f; }
    void setParams(const GlueParams& p) {
        amount_ = clampf(finiteOr(p.amount, 0.0f), 0.0f, 100.0f);
        thr_ = -8.0f - amount_ * 0.16f;
        slope_ = 1.0f - 1.0f / (1.0f + amount_ / 100.0f * 2.5f);
        const double at = clampf(finiteOr(p.attackMs, 12.0f), 0.1f, 500.0f), rl = clampf(finiteOr(p.releaseMs, 220.0f), 5.0f, 5000.0f);
        ea_ = (float)(1.0 - std::exp(-1.0 / (fs_ * at / 1000.0))); er_ = (float)(1.0 - std::exp(-1.0 / (fs_ * rl / 1000.0)));
        sa_ = (float)(1.0 - std::exp(-2.0 * 3.14159265358979323846 * clampf(finiteOr(p.scHz, 20.0f), 5.0f, 1000.0f) / fs_));
        mix_ = clampf(finiteOr(p.mix, 1.0f), 0.0f, 1.0f);
        mk_ = (float)dbToLin(clampf(finiteOr(p.makeupDb, 0.0f), -24.0f, 36.0f));
    }
    void process(float* io, int frames) {
        if (amount_ <= 0.0f) { gr_ = 0.0f; env_ = 0.0f; return; }
        float grMax = 0.0f;
        for (int f = 0; f < frames; ++f) {
            float* fr = io + (size_t)f * ch_;
            float lv = 0.0f;
            for (int c = 0; c < ch_; ++c) { sc_[c] += sa_ * (fr[c] - sc_[c]); lv = std::max(lv, std::fabs(fr[c] - sc_[c])); }
            env_ += (lv > env_ ? ea_ : er_) * (lv - env_);
            if (env_ < 1e-20f) env_ = 0.0f;
            const float ov = fm::fastDbFromLin(env_ + 1e-9f) - thr_;
            const float gr = (ov < -3.0f ? 0.0f : (ov > 3.0f ? ov : (ov + 3.0f) * (ov + 3.0f) / 12.0f)) * slope_;
            const float g = (1.0f + (fm::fastExp2(-0.16609640474f * gr) - 1.0f) * mix_) * mk_;
            grMax = std::max(grMax, gr);
            for (int c = 0; c < ch_; ++c) fr[c] *= g;
        }
        gr_ = grMax;
    }
    float lastGrDb() const { return gr_; }    // unmixed gain reduction of the detector (dB >= 0), like the web meter
private:
    double fs_ = 48000.0; int ch_ = 2;
    float amount_ = 0, thr_ = -8, slope_ = 0, ea_ = 0, er_ = 0, sa_ = 0, mix_ = 1, mk_ = 1, env_ = 0, gr_ = 0;
    float sc_[kMaxCh] = {};
};

struct DeEsserParams {
    bool on = false;
    float thresholdDb = -18.0f;   // -42 .. 0 dB (sibilance-band level)
    float depthDb = 1.5f;         // 0 .. 12 dB max attenuation
    float freqHz = 6500.0f;       // sibilance centre frequency
};

// Dynamic high-shelf de-esser: band-pass side-chain (stereo-linked) -> shelf cut that follows the sibilance level. Real-time safe.
class DeEsser {
public:
    void prepare(double fs, int ch) {
        fs_ = fs; ch_ = std::min(std::max(ch, 1), kMaxCh);
        att_ = (float)std::exp(-1.0 / (fs_ * 0.003));
        rel_ = (float)std::exp(-1.0 / (fs_ * 0.055));
        reset();
        setParams(DeEsserParams{}, true);
    }
    void reset() { bp_.reset(); shelf_.reset(); env_ = 0.0f; grDb_ = 0.0f; }
    void setParams(const DeEsserParams& p, bool immediate = false) {
        p_ = p;
        p_.thresholdDb = clampf(finiteOr(p_.thresholdDb, -18.0f), -42.0f, 0.0f);
        p_.depthDb = clampf(finiteOr(p_.depthDb, 1.5f), 0.0f, 12.0f);
        p_.freqHz = clampf(finiteOr(p_.freqHz, 6500.0f), 3500.0f, 12000.0f);
        const BiquadCoef bp = designBiquad(FilterType::BandPass, fs_, p_.freqHz, 0.0, 2.2);
        if (immediate) bp_.setImmediate(bp); else bp_.setTarget(bp, 128);
    }
    void process(float* io, int frames) {
        if (!p_.on || p_.depthDb <= 0.01f) { grDb_ = 0.0f; return; }
        const size_t n = (size_t)frames * ch_;
        std::memcpy(sc_, io, n * sizeof(float));
        bp_.process(sc_, frames, ch_);
        float peak = 0.0f;
        for (int f = 0; f < frames; ++f) {
            float lvl = 0.0f;
            for (int c = 0; c < ch_; ++c) lvl = std::max(lvl, std::fabs(sc_[(size_t)f * ch_ + c]));
            const float k = lvl > env_ ? att_ : rel_;
            env_ = k * env_ + (1.0f - k) * lvl;
            peak = std::max(peak, env_);
        }
        const float over = 20.0f * std::log10(std::max(peak, 1e-9f)) - p_.thresholdDb;
        const float target = over > 0.0f ? std::min(p_.depthDb, over * 0.65f) : 0.0f;
        grDb_ += (target - grDb_) * 0.35f;
        if (grDb_ > 0.02f || !shelf_.idle()) {
            shelf_.setTarget(designBiquad(FilterType::HighShelf, fs_, p_.freqHz * 0.85, -grDb_, 0.7071), frames);
            shelf_.process(io, frames, ch_);
        }
    }
    float lastGrDb() const { return grDb_; }
private:
    DeEsserParams p_;
    double fs_ = 48000.0; int ch_ = 2;
    float att_ = 0.0f, rel_ = 0.0f, env_ = 0.0f, grDb_ = 0.0f;
    RampedBiquad bp_, shelf_;
    float sc_[kMaxBlock * kMaxCh] = {};
};

struct ExciterParams {
    bool on = false;
    float amount = 0.0f;     // 0 .. 1
    float freqHz = 110.0f;   // 50 .. 250 Hz crossover
    float warmth = 0.0f;     // 0 .. 1 even-harmonic bias
};

// Parallel bass harmonic exciter: LR4 LP -> biased tanh -> harmonics only -> DC-block HP -> blend.
class BassExciter {
public:
    void prepare(double fs, int ch) {
        fs_ = fs; ch_ = std::min(std::max(ch, 1), kMaxCh);
        amt_.prepare(fs, 20.0); amt_.snap(0.0f);
        reset();
        setParams(ExciterParams{}, true);
    }
    void reset() { lpA_.reset(); lpB_.reset(); hpA_.reset(); hpB_.reset(); }
    void setParams(const ExciterParams& p, bool immediate = false) {
        p_ = p;
        const float a = p_.on ? clampf(finiteOr(p_.amount, 0.0f), 0.0f, 1.0f) : 0.0f;
        amt_.set(a); if (immediate) amt_.snap(a);
        const double f = clampf(finiteOr(p_.freqHz, 110.0f), 50.0f, 250.0f);
        const BiquadCoef lp = designBiquad(FilterType::LowPass, fs_, f, 0.0, 0.70710678118654752);
        const BiquadCoef hp = designBiquad(FilterType::HighPass, fs_, 30.0, 0.0, 0.70710678118654752);
        if (immediate) { lpA_.setImmediate(lp); lpB_.setImmediate(lp); hpA_.setImmediate(hp); hpB_.setImmediate(hp); }
        else { const int r = std::max(16, (int)(fs_ * 0.02)); lpA_.setTarget(lp, r); lpB_.setTarget(lp, r); hpA_.setTarget(hp, r); hpB_.setTarget(hp, r); }
    }
    void process(float* io, int frames) {
        if (amt_.settled() && amt_.value() <= 1e-5f) return;
        const size_t n = (size_t)frames * ch_;
        std::memcpy(sub_, io, n * sizeof(float));
        lpA_.process(sub_, frames, ch_); lpB_.process(sub_, frames, ch_);
        const float w = clampf(finiteOr(p_.warmth, 0.0f), 0.0f, 1.0f);
        const float drive = 1.6f + 2.4f * amt_.target();
        const float bias = 0.18f * w, bOff = std::tanh(bias);
        for (size_t i = 0; i < n; ++i) { const float x = sub_[i]; sub_[i] = (fm::fastTanh(x * drive + bias) - bOff) - x * 0.75f; }
        hpA_.process(sub_, frames, ch_); hpB_.process(sub_, frames, ch_);
        for (int f = 0; f < frames; ++f) {
            const float g = amt_.next() * 0.42f;
            for (int c = 0; c < ch_; ++c) io[(size_t)f * ch_ + c] += sub_[(size_t)f * ch_ + c] * g;
        }
    }
private:
    ExciterParams p_;
    double fs_ = 48000.0; int ch_ = 2;
    SmoothValue amt_;
    RampedBiquad lpA_, lpB_, hpA_, hpB_;
    float sub_[kMaxBlock * kMaxCh] = {};
};

}  // namespace dsp
}  // namespace hanacx
