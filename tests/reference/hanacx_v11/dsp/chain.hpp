// HANAC-X DSP — the full signal chain, one object driven from the audio callback.
//
//   in -> input gain -> bass exciter -> parametric EQ -> de-esser -> vocal saturation -> 3-band compressor -> M/S width + bass-mono
//      -> vocal doubler -> crossfeed -> glue -> output gain
//      -> K-weighted loudness meter (post)  ... then the existing true-peak limiter + (noise-shaped) dither in OboeSink.
//
// Threading: publish() from ONE control thread (JNI, under the engine mutex); process()/meters from the audio thread
// (meters may also be read from any thread: they are relaxed atomics). Parameter changes are glitch-free (coefficient ramps,
// gain smoothing, per-module fade gates). Zero added latency. Never allocates after prepare().
#pragma once
#include "hanacx_v11/dsp/common.hpp"
#include "hanacx_v11/dsp/dynamics.hpp"
#include "hanacx_v11/dsp/loudness.hpp"
#include "hanacx_v11/dsp/param_eq.hpp"
#include "hanacx_v11/dsp/stereo.hpp"
#include "hanacx_v11/dsp/vocal.hpp"

namespace hanacx_v11 {
namespace dsp {

struct DspParams {
    bool masterOn = false;
    float inputGainDb = 0.0f, outputGainDb = 0.0f;
    bool eqOn = false;          EqParams eq;            float eqAutoGainDb = 0.0f;   // derived by DspChain::publish()
    bool mbcOn = false;         MbcParams mbc;
    bool stereoOn = false;      StereoParams stereo;
    bool crossfeedOn = false;   CrossfeedParams cf;
    bool deEsserOn = false;     DeEsserParams deEsser;
    bool exciterOn = false;     ExciterParams exciter;
    bool glueOn = false;        GlueParams glue;
    bool vocalSatOn = false;    VocalSatParams vocalSat;      // v5
    bool doublerOn = false;     VocalDoublerParams doubler;   // v5
    bool limiterOn = true;      float limiterCeilingDb = -1.0f;   // consumed by the output stage (OboeSink), carried here so one array sets everything
};
static_assert(std::is_trivially_copyable<DspParams>::value, "DspParams crosses threads through a Mailbox");

// Flat float[] layout used by JNI / Kotlin (documented in docs/DSP.md). All values are range-checked on decode.
namespace layout {
enum : int {
    kVersion = 0,                                   // must be 5 (v4 = 254 floats without the vocal tools, v3 = 247 without the glue stage, v2 = 239 without de-esser/exciter)
    kMaster = 1, kInGain = 2, kOutGain = 3,
    kEqOn = 4, kEqPreamp = 5, kEqAuto = 6,
    kEqBase = 7,                                    // kEqBands x {on, type, freq, gainDb, q}
    kEqStride = 5,
    kMbcOn = kEqBase + kEqBands * kEqStride, kXover1 = kMbcOn + 1, kXover2 = kMbcOn + 2,
    kMbcBase = kMbcOn + 3,                          // 3 x {threshold, ratio, attackMs, releaseMs, kneeDb, makeupDb}
    kMbcStride = 6,
    kStereoOn = kMbcBase + 3 * kMbcStride, kWidth = kStereoOn + 1, kMidDb = kStereoOn + 2, kSideDb = kStereoOn + 3, kBassMonoHz = kStereoOn + 4,
    kCfOn = kStereoOn + 5, kCfLevelDb = kCfOn + 1, kCfHz = kCfOn + 2, kCfDelayUs = kCfOn + 3,
    kLimOn = kCfOn + 4, kLimCeilDb = kLimOn + 1,
    // v3 slots (239..246)
    kDeEssOn = kLimCeilDb + 1, kDeEssThresh = kDeEssOn + 1, kDeEssDepth = kDeEssOn + 2, kDeEssHz = kDeEssOn + 3,
    kExOn = kDeEssOn + 4, kExAmount = kExOn + 1, kExHz = kExOn + 2, kExWarmth = kExOn + 3,
    // v4 slots (247..253): glue bus compressor
    kGlueOn = kExWarmth + 1, kGlueAmount = kGlueOn + 1, kGlueAttack = kGlueOn + 2, kGlueRelease = kGlueOn + 3, kGlueMix = kGlueOn + 4,
    kGlueSc = kGlueOn + 5, kGlueMakeup = kGlueOn + 6,
    // v5 slots (254..264): vocal saturation ("Vocal Drive") and the stereo doubler
    kVsOn = kGlueMakeup + 1, kVsDrive = kVsOn + 1, kVsWarmth = kVsOn + 2, kVsMix = kVsOn + 3, kVsLowHz = kVsOn + 4, kVsHighHz = kVsOn + 5,
    kDbOn = kVsHighHz + 1, kDbAmount = kDbOn + 1, kDbTimeMs = kDbOn + 2, kDbDepth = kDbOn + 3, kDbSpread = kDbOn + 4,
    kCount = kDbSpread + 1                          // 265
};
static_assert(kCount == 265, "layout drifted: update Dsp.kt (DspLayout) and docs/DSP.md together");
}  // namespace layout

inline bool decodeParams(const float* a, int n, DspParams& out) {
    using namespace layout;
    if (!a || n < kCount || a[kVersion] != 5.0f) return false;
    auto rd = [&](int i, float lo, float hi, float d) { return clampf(finiteOr(a[i], d), lo, hi); };
    DspParams p;
    p.masterOn = a[kMaster] > 0.5f;
    p.inputGainDb = rd(kInGain, -24, 24, 0); p.outputGainDb = rd(kOutGain, -24, 24, 0);
    p.eqOn = a[kEqOn] > 0.5f; p.eq.preampDb = rd(kEqPreamp, -24, 24, 0); p.eq.autoPreamp = a[kEqAuto] > 0.5f;
    for (int i = 0; i < kEqBands; ++i) {
        const int o = kEqBase + i * kEqStride; EqBandParams& b = p.eq.band[i];
        b.on = a[o] > 0.5f; b.type = (int)rd(o + 1, 0, 8, 1); b.freq = rd(o + 2, 10, 24000, 1000); b.gainDb = rd(o + 3, -24, 24, 0); b.q = rd(o + 4, 0.1f, 20, 1);
    }
    p.mbcOn = a[kMbcOn] > 0.5f; p.mbc.xover1 = rd(kXover1, 40, 1000, 200); p.mbc.xover2 = rd(kXover2, 500, 12000, 3000);
    for (int i = 0; i < 3; ++i) {
        const int o = kMbcBase + i * kMbcStride; CompParams& c = p.mbc.band[i];
        c.thresholdDb = rd(o, -60, 0, -24); c.ratio = rd(o + 1, 1, 20, 2); c.attackMs = rd(o + 2, 0.1f, 200, 10);
        c.releaseMs = rd(o + 3, 10, 2000, 120); c.kneeDb = rd(o + 4, 0, 24, 6); c.makeupDb = rd(o + 5, -12, 24, 0);
    }
    p.stereoOn = a[kStereoOn] > 0.5f; p.stereo.width = rd(kWidth, 0, 3, 1); p.stereo.midDb = rd(kMidDb, -24, 12, 0);
    p.stereo.sideDb = rd(kSideDb, -24, 12, 0); p.stereo.bassMonoHz = rd(kBassMonoHz, 0, 500, 0);
    p.crossfeedOn = a[kCfOn] > 0.5f; p.cf.levelDb = rd(kCfLevelDb, -20, -1, -6); p.cf.cutoffHz = rd(kCfHz, 200, 2000, 700);
    p.cf.delayUs = rd(kCfDelayUs, 0, 600, 250);
    p.limiterOn = a[kLimOn] > 0.5f; p.limiterCeilingDb = rd(kLimCeilDb, -12, 0, -1);
    p.deEsserOn = a[kDeEssOn] > 0.5f; p.deEsser.on = true;
    p.deEsser.thresholdDb = rd(kDeEssThresh, -42, 0, -18); p.deEsser.depthDb = rd(kDeEssDepth, 0, 12, 1.5f); p.deEsser.freqHz = rd(kDeEssHz, 3500, 12000, 6500);
    p.exciterOn = a[kExOn] > 0.5f; p.exciter.on = true;
    p.exciter.amount = rd(kExAmount, 0, 1, 0); p.exciter.freqHz = rd(kExHz, 50, 250, 110); p.exciter.warmth = rd(kExWarmth, 0, 1, 0);
    p.glueOn = a[kGlueOn] > 0.5f;
    p.glue.amount = rd(kGlueAmount, 0, 100, 0); p.glue.attackMs = rd(kGlueAttack, 0.1f, 500, 12); p.glue.releaseMs = rd(kGlueRelease, 5, 5000, 220);
    p.glue.mix = rd(kGlueMix, 0, 1, 1); p.glue.scHz = rd(kGlueSc, 5, 1000, 20); p.glue.makeupDb = rd(kGlueMakeup, -24, 36, 0);
    p.vocalSatOn = a[kVsOn] > 0.5f; p.vocalSat.on = true;
    p.vocalSat.drive = rd(kVsDrive, 0, 1, 0); p.vocalSat.warmth = rd(kVsWarmth, 0, 1, 0); p.vocalSat.mix = rd(kVsMix, 0, 1, 1);
    p.vocalSat.lowHz = rd(kVsLowHz, 100, 500, 180); p.vocalSat.highHz = rd(kVsHighHz, 2000, 10000, 6000);
    p.doublerOn = a[kDbOn] > 0.5f; p.doubler.on = true;
    p.doubler.amount = rd(kDbAmount, 0, 1, 0); p.doubler.timeMs = rd(kDbTimeMs, 8, 50, 22); p.doubler.depth = rd(kDbDepth, 0, 1, 0.5f);
    p.doubler.spread = rd(kDbSpread, 0, 1, 0.8f);
    out = p;
    return true;
}

// Meter slots written by the audio thread (dB, except LUFS).
enum Meter : int { kInPeak = 0, kOutPeak, kGrLow, kGrMid, kGrHigh, kMomentary, kShortTerm, kIntegrated, kDeEssGr, kGlueGr, kMeterCount };

class DspChain {
public:
    void prepare(double fs, int ch) {
        fs_ = fs; ch_ = std::min(std::max(ch, 1), kMaxCh);
        eq_.prepare(fs, ch_); deEss_.prepare(fs, ch_); vocalSat_.prepare(fs, ch_); doubler_.prepare(fs, ch_); exciter_.prepare(fs, ch_); mbc_.prepare(fs, ch_); glue_.prepare(fs, ch_); width_.prepare(fs); cf_.prepare(fs); lufs_.prepare(fs, ch_);
        inG_.prepare(fs, 15.0); outG_.prepare(fs, 15.0); inG_.snap(1.0f); outG_.snap(1.0f);
        vol_.prepare(fs, 15.0); vol_.snap(volTarget_.load(std::memory_order_relaxed)); volSnap_.store(false, std::memory_order_relaxed);
        for (FadeGate* g : {&master_, &eqG_, &deEssG_, &exG_, &mbcG_, &stG_, &cfG_, &glG_, &vsG_, &dbG_}) { g->prepare(fs, 8.0); g->snap(false); }
        peakDecay_ = (float)std::exp(-1.0 / (fs * 0.3));
        inPeak_ = outPeak_ = 0.0f;
        cur_ = DspParams{};
        for (auto& m : meters_) m.store(-200.0f, std::memory_order_relaxed);
    }

    // CONTROL THREAD: validates nothing (use decodeParams), derives EQ headroom, hands the set to the audio thread.
    void publish(DspParams p) {
        p.eqAutoGainDb = ParametricEq::computeHeadroomDb(p.eq, fs_);
        mail_.write(p);
    }

    // AUDIO THREAD. Any frame count; processed in blocks of <= kMaxBlock. Mono or stereo interleaved.
    void process(float* io, int frames) {
        DspParams np;
        if (mail_.poll(np)) apply(np);
        if (lufsReset_.exchange(false, std::memory_order_acq_rel)) lufs_.reset();
        for (int off = 0; off < frames; off += kMaxBlock) block(io + (size_t)off * ch_, std::min(kMaxBlock, frames - off));
        applyVolume(io, frames);
        publishMeters();
    }

    // ANY THREAD: software volume (linear 0..1), applied AFTER the loudness meter, smoothed over ~15 ms. `immediate` snaps (use right
    // after prepare() so a new track does not fade in from unity). Only runs while the chain runs, i.e. never in bit-perfect mode.
    void setVolume(float v, bool immediate = false) {
        volTarget_.store(clampf(finiteOr(v, 1.0f), 0.0f, 1.0f), std::memory_order_relaxed);
        if (immediate) volSnap_.store(true, std::memory_order_release);
    }
    float volume() const { return volTarget_.load(std::memory_order_relaxed); }

    // AUDIO THREAD: clear filter/detector state (e.g. after a seek). Loudness history is kept.
    void reset() { eq_.reset(); deEss_.reset(); vocalSat_.reset(); doubler_.reset(); exciter_.reset(); mbc_.reset(); glue_.reset(); width_.reset(); cf_.reset(); }
    // ANY THREAD: restart the integrated-loudness measurement (new track / new album); applied at the next process().
    void requestLoudnessReset() { lufsReset_.store(true, std::memory_order_release); }

    float meter(int i) const { return (i >= 0 && i < kMeterCount) ? meters_[i].load(std::memory_order_relaxed) : -200.0f; }
    void readMeters(float* out) const { for (int i = 0; i < kMeterCount; ++i) out[i] = meters_[i].load(std::memory_order_relaxed); }
    int channels() const { return ch_; }

private:
    void apply(const DspParams& p) {
        cur_ = p;
        inG_.set((float)dbToLin(p.inputGainDb)); outG_.set((float)dbToLin(p.outputGainDb));
        eq_.setParams(p.eq, p.eqAutoGainDb); deEss_.setParams(p.deEsser); vocalSat_.setParams(p.vocalSat); doubler_.setParams(p.doubler); exciter_.setParams(p.exciter); mbc_.setParams(p.mbc); glue_.setParams(p.glue); width_.setParams(p.stereo); cf_.setParams(p.cf);
    }

    // Runs `run(io)` and crossfades with the dry copy while the gate is moving; skipped entirely while fully off.
    template <class Reset, class Run>
    void gated(FadeGate& g, bool on, float* io, int frames, Reset&& reset, Run&& run) {
        if (g.set(on)) reset();
        if (g.fullyOff()) return;
        if (g.fullyOn()) { run(); return; }
        const size_t n = (size_t)frames * ch_;
        std::memcpy(dry_, io, n * sizeof(float));
        run();
        for (int f = 0; f < frames; ++f) {
            const float m = g.next();
            for (int c = 0; c < ch_; ++c) { const size_t i = (size_t)f * ch_ + c; io[i] = dry_[i] + (io[i] - dry_[i]) * m; }
        }
    }

    void stages(float* io, int frames) {
        if (!inG_.settled() || inG_.value() != 1.0f)
            for (int f = 0; f < frames; ++f) { const float g = inG_.next(); for (int c = 0; c < ch_; ++c) io[(size_t)f * ch_ + c] *= g; }
        gated(exG_, cur_.exciterOn, io, frames, [&] { exciter_.reset(); }, [&] { exciter_.process(io, frames); });
        gated(eqG_, cur_.eqOn, io, frames, [&] { eq_.reset(); }, [&] { eq_.process(io, frames); });
        gated(deEssG_, cur_.deEsserOn, io, frames, [&] { deEss_.reset(); }, [&] { deEss_.process(io, frames); });
        gated(vsG_, cur_.vocalSatOn, io, frames, [&] { vocalSat_.reset(); }, [&] { vocalSat_.process(io, frames); });
        gated(mbcG_, cur_.mbcOn, io, frames, [&] { mbc_.reset(); }, [&] { mbc_.process(io, frames); });
        if (ch_ == 2) {
            gated(stG_, cur_.stereoOn, io, frames, [&] { width_.reset(); }, [&] { width_.process(io, frames); });
            gated(dbG_, cur_.doublerOn, io, frames, [&] { doubler_.reset(); }, [&] { doubler_.process(io, frames); });
            gated(cfG_, cur_.crossfeedOn, io, frames, [&] { cf_.reset(); }, [&] { cf_.process(io, frames); });
        }
        gated(glG_, cur_.glueOn, io, frames, [&] { glue_.reset(); }, [&] { glue_.process(io, frames); });   // master-bus stage, like the web's aura-master
    }

    void block(float* io, int frames) {
        const size_t n = (size_t)frames * ch_;
        for (size_t i = 0; i < n; ++i) if (!std::isfinite(io[i])) io[i] = 0.0f;          // NaN/Inf must not poison IIR state
        float pk = 0.0f; for (size_t i = 0; i < n; ++i) pk = std::max(pk, std::fabs(io[i]));
        inPeak_ = std::max(pk, inPeak_ * std::pow(peakDecay_, (float)frames));
        gated(master_, cur_.masterOn, io, frames, [&] {}, [&] { stages(io, frames); });
        // Monitor / output gain is outside the master gate: it keeps working while DSP is bypassed.
        if (!outG_.settled() || outG_.value() != 1.0f)
            for (int f = 0; f < frames; ++f) { const float g = outG_.next(); for (int c = 0; c < ch_; ++c) io[(size_t)f * ch_ + c] *= g; }
        pk = 0.0f; for (size_t i = 0; i < n; ++i) pk = std::max(pk, std::fabs(io[i]));
        outPeak_ = std::max(pk, outPeak_ * std::pow(peakDecay_, (float)frames));
        lufs_.process(io, frames);
    }

    void applyVolume(float* io, int frames) {
        const float t = volTarget_.load(std::memory_order_relaxed);
        if (volSnap_.exchange(false, std::memory_order_acq_rel)) vol_.snap(t); else vol_.set(t);
        if (vol_.settled() && vol_.value() == 1.0f) return;
        for (int f = 0; f < frames; ++f) { const float g = vol_.next(); for (int c = 0; c < ch_; ++c) io[(size_t)f * ch_ + c] *= g; }
    }

    void publishMeters() {
        meters_[kInPeak].store((float)linToDb(inPeak_), std::memory_order_relaxed);
        meters_[kOutPeak].store((float)linToDb(outPeak_), std::memory_order_relaxed);
        meters_[kGrLow].store(mbc_.grDb(0), std::memory_order_relaxed);
        meters_[kGrMid].store(mbc_.grDb(1), std::memory_order_relaxed);
        meters_[kGrHigh].store(mbc_.grDb(2), std::memory_order_relaxed);
        meters_[kMomentary].store((float)lufs_.momentaryLufs(), std::memory_order_relaxed);
        meters_[kShortTerm].store((float)lufs_.shortTermLufs(), std::memory_order_relaxed);
        meters_[kIntegrated].store((float)lufs_.integratedLufs(), std::memory_order_relaxed);
        meters_[kDeEssGr].store(deEss_.lastGrDb(), std::memory_order_relaxed);
        meters_[kGlueGr].store(glue_.lastGrDb(), std::memory_order_relaxed);
    }

    double fs_ = 48000; int ch_ = 2;
    Mailbox<DspParams> mail_;
    DspParams cur_;                                  // audio thread only
    SmoothValue inG_, outG_, vol_;
    std::atomic<float> volTarget_{1.0f};
    std::atomic<bool> volSnap_{false};
    FadeGate master_, eqG_, deEssG_, exG_, mbcG_, stG_, cfG_, glG_, vsG_, dbG_;
    ParametricEq eq_; DeEsser deEss_; VocalSaturator vocalSat_; VocalDoubler doubler_; BassExciter exciter_; MultibandCompressor mbc_; GlueCompressor glue_; StereoWidth width_; Crossfeed cf_; LoudnessMeter lufs_;
    float inPeak_ = 0, outPeak_ = 0, peakDecay_ = 0.9999f;
    float dry_[kMaxBlock * kMaxCh] = {};
    std::atomic<float> meters_[kMeterCount];
    std::atomic<bool> lufsReset_{false};
};

}  // namespace dsp
}  // namespace hanacx_v11
