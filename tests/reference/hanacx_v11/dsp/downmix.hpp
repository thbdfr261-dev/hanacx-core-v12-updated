// HANAC-X DSP — multichannel -> stereo downmix (ITU-R BS.775 style) for sources with more than two channels.
// Channel order is the Android / FLAC / SMPTE order that MediaCodec hands out:
//   3: FL FR FC            4: FL FR BL BR           5: FL FR FC BL BR        6: FL FR FC LFE BL BR
//   7: FL FR FC LFE BC SL SR                        8: FL FR FC LFE BL BR SL SR
//   L = FL + c*FC + c*(surrounds)   R = FR + c*FC + c*(surrounds)      c = 1/sqrt(2)  (-3 dB)
// The LFE channel is dropped (BS.775). The sum is scaled by 1/(1+c) so the usual case (centre + one surround active) cannot clip;
// the true-peak limiter downstream catches the theoretical worst case (all three at full scale, same polarity).
// 1 channel -> mono is returned as-is (the chain handles mono); 2 channels are copied bit-exact.
#pragma once
#include <cstddef>
#include <cstring>

namespace hanacx_v11 {
namespace dsp {

constexpr int kMaxSourceChannels = 8;

// Number of output channels the engine uses for `inCh` source channels (1 -> 1, everything else -> 2).
inline int downmixOutChannels(int inCh) { return inCh <= 1 ? 1 : 2; }
inline bool downmixSupported(int inCh) { return inCh >= 1 && inCh <= kMaxSourceChannels; }

// Interleaved `inCh` -> interleaved downmixOutChannels(inCh). `out` must hold frames * outCh floats; in/out must not overlap.
inline void downmixToStereo(const float* in, int inCh, size_t frames, float* out) {
    if (inCh <= 2) { std::memcpy(out, in, frames * (size_t)inCh * sizeof(float)); return; }
    constexpr float c = 0.70710678118654752f, norm = 1.0f / (1.0f + c);
    for (size_t f = 0; f < frames; ++f) {
        const float* x = in + f * (size_t)inCh;
        float l = x[0], r = x[1];
        switch (inCh) {
            case 3: l += c * x[2]; r += c * x[2]; break;
            case 4: l += c * x[2]; r += c * x[3]; break;
            case 5: l += c * (x[2] + x[3]); r += c * (x[2] + x[4]); break;
            case 6: l += c * (x[2] + x[4]); r += c * (x[2] + x[5]); break;
            case 7: l += c * (x[2] + x[5]) + 0.5f * x[4]; r += c * (x[2] + x[6]) + 0.5f * x[4]; break;
            default: l += c * x[2] + 0.5f * c * (x[4] + x[6]); r += c * x[2] + 0.5f * c * (x[5] + x[7]); break;   // 7.1: sides + backs share the weight
        }
        out[2 * f] = l * norm; out[2 * f + 1] = r * norm;
    }
}

}  // namespace dsp
}  // namespace hanacx_v11
