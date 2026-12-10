// HANAC-X core — Oboe output sink: no silent resampling, float or int (dithered) output, live limiter, device-loss reporting.
// Needs the Android NDK + Oboe >= 1.8 (host tests build it against tests/fake_oboe).  Wire:  render -> limiter -> (noise-shaped dither) -> device.
//
// Rate policy: cfg.rate > 0 asks the device for exactly that rate (bit-perfect path: the mixer is already switched to it).
//              cfg.rate == 0 leaves the rate UNSPECIFIED, so the device opens at its native mixer rate and nothing converts behind
//              our back. In shared mode AAudio reports the *requested* rate even when AudioFlinger resamples, so asking for the
//              file's rate and comparing it to what the stream reports (the old approach) cannot detect framework resampling.
//              The engine reads actualRate() and converts in-app (dsp::Resampler) when it differs from the file's rate.
// Device loss: onErrorAfterClose() never reopens. It records the loss (atomic + optional handler) and the control side decides:
//              reopening on its own thread, with fresh routing, at the right rate. (The previous version re-opened inline, raced with
//              the JNI threads on stream_, and silently dropped bit-perfect routing.)
#pragma once
#include <oboe/Oboe.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <functional>
#include <memory>
#include <vector>
#include "hanacx/true_peak_limiter.hpp"
#include "hanacx/dsp/noise_shaper.hpp"

namespace hanacx {

class OboeSink : public oboe::AudioStreamDataCallback, public oboe::AudioStreamErrorCallback {
public:
    // render(): fill `frames` interleaved float frames (your decoder/DSP chain). Must be real-time safe.
    using Render = std::function<void(float* out, int frames, int channels)>;

    struct Config {
        int rate = 48000, channels = 2, deviceId = oboe::kUnspecified;
        int intBits = 0;           // 0 = float stream; 16 or 24 = integer stream with TPDF dither
        bool exclusive = false;    // MMAP exclusive needs LowLatency mode; for bit-perfect on Android 14+ use BitPerfectRouter instead
        float ceilingDb = -1.0f;
        bool limiter = true;       // false = bit-perfect path: samples pass through untouched
        bool dither = true;        // false = plain rounding (exact for integer sources); only matters when intBits != 0
        int ditherMode = 0;        // dsp::DitherMode: 0 = TPDF (flat), 1 = Light shaped, 2 = Deep shaped; also changeable live via setDitherMode()
        bool allowResample = false;// true = let Oboe resample when the device refuses `rate` (stream then reports `rate`)
    };

    bool open(const Config& cfg, Render r) {
        // Re-open is a control-thread operation. Always retire the previous stream before
        // replacing callback state or allocating the scratch buffer.
        stop();
        cfg_ = cfg; render_ = std::move(r);
        lost_.store(false, std::memory_order_relaxed);
        oboe::AudioStreamBuilder b;
        b.setDirection(oboe::Direction::Output)
         ->setUsage(oboe::Usage::Media)->setContentType(oboe::ContentType::Music)
         ->setPerformanceMode(cfg.exclusive ? oboe::PerformanceMode::LowLatency : oboe::PerformanceMode::None)
         ->setSharingMode(cfg.exclusive ? oboe::SharingMode::Exclusive : oboe::SharingMode::Shared)
         ->setSampleRateConversionQuality(cfg.allowResample ? oboe::SampleRateConversionQuality::Best
                                                            : oboe::SampleRateConversionQuality::None)  // never resample silently unless asked
         ->setChannelCount(cfg.channels)
         ->setFormat(cfg.intBits == 0 ? oboe::AudioFormat::Float
                     : cfg.intBits == 16 ? oboe::AudioFormat::I16 : oboe::AudioFormat::I32)
         ->setFormatConversionAllowed(false)
         ->setDataCallback(this)->setErrorCallback(this);
        if (cfg.rate > 0) b.setSampleRate(cfg.rate);            // rate <= 0: leave unspecified = the device's native mixer rate
        if (cfg.deviceId != oboe::kUnspecified) b.setDeviceId(cfg.deviceId);
        auto res = b.openStream(stream_);
        if (res != oboe::Result::OK && cfg.exclusive) { Config c2 = cfg_; c2.exclusive = false; return open(c2, render_); }
        if (res != oboe::Result::OK && cfg.intBits != 0) { Config c2 = cfg_; c2.intBits = 0; return open(c2, render_); }  // device refused int format -> float
        if (res != oboe::Result::OK) return false;
        limiter_.prepare(stream_->getSampleRate(), stream_->getChannelCount(), cfg.ceilingDb);
        limCeilReq_.store(cfg.ceilingDb, std::memory_order_relaxed); limCeilApplied_ = cfg.ceilingDb;
        dither_.prepare(stream_->getSampleRate(), stream_->getChannelCount(), (dsp::DitherMode)cfg.ditherMode);
        ditherMode_.store(cfg.ditherMode, std::memory_order_relaxed); appliedMode_ = cfg.ditherMode;
        const int32_t burstFrames = std::max<int32_t>(1, stream_->getFramesPerBurst());
        const int32_t capacityFrames = std::max<int32_t>(
            4096, std::max(stream_->getBufferCapacityInFrames(), burstFrames * 4));
        scratch_.assign((size_t)capacityFrames * (size_t)stream_->getChannelCount(), 0.f);
        return true;
    }
    bool start() { return stream_ && stream_->requestStart() == oboe::Result::OK; }
    void stop()  { if (stream_) { stream_->requestStop(); stream_->close(); stream_.reset(); } }
    // What the user actually gets (feed this to the "Bit-perfect / Resampled" badge). Control thread only.
    int actualRate() const { return stream_ ? stream_->getSampleRate() : 0; }
    bool actualExclusive() const { return stream_ && stream_->getSharingMode() == oboe::SharingMode::Exclusive; }
    // 0 = float, 16 = I16, 24 = I32 (24-bit left-justified), -1 = something else.
    int actualIntBits() const {
        if (!stream_) return -1;
        switch (stream_->getFormat()) { case oboe::AudioFormat::Float: return 0; case oboe::AudioFormat::I16: return 16;
                                        case oboe::AudioFormat::I32: return 24; default: return -1; }
    }
    // Thread-safe: takes effect at the start of the next callback.
    void setDitherMode(int m) { ditherMode_.store(m < 0 ? 0 : (m > 2 ? 2 : m), std::memory_order_relaxed); }
    // Thread-safe. on=false parks the ceiling at +12 dBFS (transparent) instead of bypassing, so the lookahead delay never changes mid-stream.
    void setLimiter(bool on, float ceilingDb) { limCeilReq_.store(on ? std::min(0.0f, std::max(-12.0f, ceilingDb)) : 12.0f, std::memory_order_relaxed); }
    // Only meaningful when cfg.rate > 0: true when the stream came out at another rate than requested.
    bool resampledByFramework() const { return stream_ && cfg_.rate > 0 && stream_->getSampleRate() != cfg_.rate; }

    // Thread-safe. True once the device went away (USB DAC unplugged, route change...). The stream is closed by then.
    bool deviceLost() const { return lost_.load(std::memory_order_acquire); }
    // Optional notification, runs on an Oboe thread: keep it to flipping an atomic. Set before open().
    void setLostHandler(std::function<void()> h) { lostHandler_ = std::move(h); }

    oboe::DataCallbackResult onAudioReady(oboe::AudioStream* s, void* data, int32_t frames) override {
        const int ch = s->getChannelCount();
        if (frames <= 0 || ch <= 0) return oboe::DataCallbackResult::Continue;

        // Audio callbacks must never grow vectors or allocate. If a device requests a
        // larger callback than the preallocated scratch buffer, render it in bounded chunks.
        const int32_t chunkCapacity = (int32_t)(scratch_.size() / (size_t)ch);
        if (chunkCapacity <= 0) {
            const size_t samples = (size_t)frames * (size_t)ch;
            const size_t sampleBytes = cfg_.intBits == 16 ? sizeof(int16_t)
                : (cfg_.intBits == 0 ? sizeof(float) : sizeof(int32_t));
            std::memset(data, 0, samples * sampleBytes);
            return oboe::DataCallbackResult::Continue;
        }

        int32_t offset = 0;
        while (offset < frames) {
            const int32_t count = std::min<int32_t>(chunkCapacity, frames - offset);
            const int n = count * ch;
            render_(scratch_.data(), count, ch);
            if (cfg_.limiter) {
                const float want = limCeilReq_.load(std::memory_order_relaxed);
                if (want != limCeilApplied_) { limiter_.setCeilingDb(want); limCeilApplied_ = want; }
                limiter_.processInterleaved(scratch_.data(), count);
            }
            {
                const int dm = ditherMode_.load(std::memory_order_relaxed);
                if (dm != appliedMode_) { dither_.setMode((dsp::DitherMode)dm); appliedMode_ = dm; }
            }

            const size_t dstOffset = (size_t)offset * (size_t)ch;
            if (cfg_.intBits == 0) {
                auto* out = (float*)data;
                std::copy_n(scratch_.data(), n, out + dstOffset);
            } else if (cfg_.intBits == 16) {
                auto* out = (int16_t*)data;
                for (int i = 0; i < n; ++i) out[dstOffset + (size_t)i] = (int16_t)quant(scratch_[(size_t)i], i % ch, 16);
            } else {
                auto* out = (int32_t*)data;
                for (int i = 0; i < n; ++i) out[dstOffset + (size_t)i] = quant(scratch_[(size_t)i], i % ch, 24) * 256;
            }
            offset += count;
        }
        return oboe::DataCallbackResult::Continue;
    }
    void onErrorAfterClose(oboe::AudioStream*, oboe::Result) override {
        lost_.store(true, std::memory_order_release);              // no stream_ access here: the control thread owns it
        if (lostHandler_) lostHandler_();
    }

private:
    int32_t quant(float x, int ch, int bits) {
        if (cfg_.dither) return dither_.quantize(x, ch, bits);
        if (!(x == x)) return 0;
        const double sc = (double)(1u << (bits - 1)); double q = std::floor((double)x * sc + 0.5);
        if (q > sc - 1.0) q = sc - 1.0;
        if (q < -sc) q = -sc;
        return (int32_t)q;
    }
    Config cfg_; Render render_;
    std::shared_ptr<oboe::AudioStream> stream_;
    TruePeakLimiter limiter_; dsp::NoiseShapedDither dither_; std::atomic<int> ditherMode_{0}; int appliedMode_ = 0; std::vector<float> scratch_;
    std::atomic<float> limCeilReq_{-1.0f}; float limCeilApplied_ = -1.0f;
    std::atomic<bool> lost_{false}; std::function<void()> lostHandler_;
};

} // namespace hanacx
