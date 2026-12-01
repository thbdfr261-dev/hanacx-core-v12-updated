// HANAC-X core — producer-side crossfade between two consecutive tracks (same sample rate and channel count).
//
// Idea: the decoder thread is the ONLY producer of the ring, so the fade is done there, before the SRC / ring / DSP / limiter:
//   1. While the outgoing track A nears its end, its frames are not written to the ring but captured here (capture()).
//   2. When A ended, arm() keeps the LAST `fade` frames as the fade-out and hands back everything before it as "plain" audio
//      (the caller writes that part normally). Because the capture runs to the real end of A, the fade always ends exactly where A ends,
//      even when the container's duration was a bit wrong.
//   3. The incoming track B is then decoded as usual; peekMix()/consume() blend its first `fade` frames with the captured tail.
// Everything is in SOURCE frames (interleaved float, `channels` wide), so the position map / gapless timeline keep working unchanged.
// Not thread-safe and not real-time safe: producer thread only (it allocates while capturing).
#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace hanacx_v11 {

class Crossfader {
public:
    enum Curve { EqualPower = 0, Linear = 1 };
    // Upper bound for the captured audio (floats = frames * channels): 4 Mi floats = 16 MB (about 43 s of 48 kHz stereo, 10 s of 192 kHz stereo).
    static constexpr size_t kMaxFloats = (size_t)4 << 20;

    // Forget everything and set the channel count (1..8).
    void reset(int channels) {
        ch_ = channels < 1 ? 1 : (channels > 8 ? 8 : channels);
        clear();
    }
    void clear() {
        tail_.clear(); plainFrames_ = fadeFrames_ = fadeDone_ = plainDone_ = 0; armed_ = false; curve_ = EqualPower; ratio_ = 1.0f;
    }

    // ---- phase 1: outgoing track ------------------------------------------------------------------------------------
    // Appends up to `frames` frames. Returns the frames accepted (< frames only when the memory bound is reached).
    size_t capture(const float* in, size_t frames) {
        if (armed_ || !in || !frames) return 0;
        const size_t room = (kMaxFloats - std::min(kMaxFloats, tail_.size())) / (size_t)ch_;
        const size_t n = std::min(frames, room);
        if (!n) return 0;
        tail_.insert(tail_.end(), in, in + n * (size_t)ch_);
        return n;
    }
    size_t roomFrames() const { return (kMaxFloats - std::min(kMaxFloats, tail_.size())) / (size_t)ch_; }
    size_t capturedFrames() const { return tail_.size() / (size_t)ch_; }
    bool capturing() const { return !armed_ && !tail_.empty(); }

    // ---- phase 2: the outgoing track ended --------------------------------------------------------------------------
    // The last min(fadeFrames, captured) frames become the fade-out; the frames before them are "plain". Returns the fade length actually
    // used (0 = nothing to fade: everything is plain). Call once.
    // ratio = gain of the incoming track / gain of the outgoing one (ReplayGain etc.). The engine applies ONE global gain after the mix and moves it
    // from the outgoing to the incoming track's value along fade position x as G(x) = gOutgoing * ratio^x; the mix pre-compensates so each track
    // ends up at ITS OWN gain at every point: tail * ratio^-x, head * ratio^(1-x). ratio 1 = no compensation.
    size_t arm(size_t fadeFrames, Curve curve, float ratio = 1.0f) {
        if (armed_) return fadeFrames_;
        const size_t total = capturedFrames();
        fadeFrames_ = std::min(fadeFrames, total);
        plainFrames_ = total - fadeFrames_; plainDone_ = 0; fadeDone_ = 0; curve_ = curve; ratio_ = (ratio > 1e-6f && ratio < 1e6f) ? ratio : 1.0f; armed_ = true;
        return fadeFrames_;
    }
    bool armed() const { return armed_; }
    size_t plainLeft() const { return plainFrames_ - plainDone_; }
    const float* plainPtr() const { return tail_.data() + plainDone_ * (size_t)ch_; }
    void plainConsume(size_t n) { plainDone_ += std::min(n, plainLeft()); }

    // ---- phase 3: incoming track ------------------------------------------------------------------------------------
    // True while fade frames are left to mix (only after the plain part was consumed, so the order of the output stays right).
    bool fading() const { return armed_ && plainLeft() == 0 && remaining() > 0; }
    size_t remaining() const { return armed_ ? fadeFrames_ - fadeDone_ : 0; }
    size_t fadeFrames() const { return fadeFrames_; }

    // out = tail * gOut + in * gIn for the next n = min(frames, remaining()) frames of the fade; `in == nullptr` mixes against silence
    // (incoming track ended early). Does NOT advance: call consume(accepted) with what the ring really took, then repeat for the rest.
    // `out` may alias `in`. Returns n.
    size_t peekMix(const float* in, size_t frames, float* out) const {
        const size_t n = std::min(frames, remaining());
        const float* t = tail_.data() + (plainFrames_ + fadeDone_) * (size_t)ch_;
        for (size_t k = 0; k < n; ++k) {
            float gO, gI; gains(fadeDone_ + k, gO, gI);
            for (int c = 0; c < ch_; ++c) {
                const size_t i = k * (size_t)ch_ + (size_t)c;
                out[i] = t[i] * gO + (in ? in[i] * gI : 0.0f);
            }
        }
        return n;
    }
    void consume(size_t n) { fadeDone_ += std::min(n, remaining()); }

    // Gains of fade frame `k` of `fadeFrames()` (sampled at the frame's centre, so neither side is exactly 0 or 1 inside the fade and the
    // junctions with the plain audio before and after are continuous).
    void gains(size_t k, float& out, float& in) const {
        const double x = fadeFrames_ ? ((double)k + 0.5) / (double)fadeFrames_ : 1.0;
        if (curve_ == Linear) { out = (float)(1.0 - x); in = (float)x; }
        else { const double a = x * 1.57079632679489661923; out = (float)std::cos(a); in = (float)std::sin(a); }   // out^2 + in^2 = 1
        if (ratio_ != 1.0f) { out = (float)(out * std::pow((double)ratio_, -x)); in = (float)(in * std::pow((double)ratio_, 1.0 - x)); }
    }

private:
    std::vector<float> tail_;
    size_t plainFrames_ = 0, fadeFrames_ = 0, fadeDone_ = 0, plainDone_ = 0;
    int ch_ = 2; bool armed_ = false; Curve curve_ = EqualPower; float ratio_ = 1.0f;
};

}  // namespace hanacx_v11
