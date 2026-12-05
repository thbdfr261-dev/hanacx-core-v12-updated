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
#include <chrono>
#include <cstdint>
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
    // A bounded, allocation-free snapshot of callback/stream diagnostics. Read from a control thread.
    struct DiagnosticsSnapshot {
        uint64_t callbacks = 0, callbackFrames = 0, callbackOverruns = 0;
        uint64_t oversizedCallbacks = 0, invalidCallbacks = 0, callbackExceptions = 0, safetySilenceFrames = 0;
        int64_t lastCallbackUs = 0, maxCallbackUs = 0;
        int32_t lastCallbackFrames = 0, errorBeforeClose = 0, errorAfterClose = 0;
        int32_t openResult = 0, startResult = 0, openFailures = 0;
        int32_t exclusiveFallbacks = 0, formatFallbacks = 0;
        int32_t bufferFrames = 0, bufferCapacityFrames = 0, framesPerBurst = 0;
        int32_t configuredDeviceId = oboe::kUnspecified, actualFormatBits = 0;
        int32_t xrunCount = -1, xrunResult = 0, xrunSupported = 0;
        int32_t streamLifecycleState = 0, currentBufferFrames = 0, actualSampleRate = 0, actualChannelCount = 0;
    };
    void resetDiagnostics() {
        callbacks_.store(0); callbackFrames_.store(0); callbackOverruns_.store(0);
        oversizedCallbacks_.store(0); invalidCallbacks_.store(0); callbackExceptions_.store(0);
        safetySilenceFrames_.store(0); lastCallbackUs_.store(0); maxCallbackUs_.store(0);
        lastCallbackFrames_.store(0); errorBeforeClose_.store(0); errorAfterClose_.store(0);
        openResult_.store(0); startResult_.store(0); openFailures_.store(0);
        exclusiveFallbacks_.store(0); formatFallbacks_.store(0);
        bufferFrames_.store(0); bufferCapacityFrames_.store(0); framesPerBurst_.store(0);
        configuredDeviceId_.store(oboe::kUnspecified); actualFormatBits_.store(0);
        streamLifecycleState_.store(0, std::memory_order_relaxed);
    }
    DiagnosticsSnapshot diagnostics() const {
        DiagnosticsSnapshot d;
        d.callbacks = callbacks_.load(std::memory_order_relaxed);
        d.callbackFrames = callbackFrames_.load(std::memory_order_relaxed);
        d.callbackOverruns = callbackOverruns_.load(std::memory_order_relaxed);
        d.oversizedCallbacks = oversizedCallbacks_.load(std::memory_order_relaxed);
        d.invalidCallbacks = invalidCallbacks_.load(std::memory_order_relaxed);
        d.callbackExceptions = callbackExceptions_.load(std::memory_order_relaxed);
        d.safetySilenceFrames = safetySilenceFrames_.load(std::memory_order_relaxed);
        d.lastCallbackUs = lastCallbackUs_.load(std::memory_order_relaxed);
        d.maxCallbackUs = maxCallbackUs_.load(std::memory_order_relaxed);
        d.lastCallbackFrames = lastCallbackFrames_.load(std::memory_order_relaxed);
        d.errorBeforeClose = errorBeforeClose_.load(std::memory_order_relaxed);
        d.errorAfterClose = errorAfterClose_.load(std::memory_order_relaxed);
        d.openResult = openResult_.load(std::memory_order_relaxed);
        d.startResult = startResult_.load(std::memory_order_relaxed);
        d.openFailures = openFailures_.load(std::memory_order_relaxed);
        d.exclusiveFallbacks = exclusiveFallbacks_.load(std::memory_order_relaxed);
        d.formatFallbacks = formatFallbacks_.load(std::memory_order_relaxed);
        d.bufferFrames = bufferFrames_.load(std::memory_order_relaxed);
        d.bufferCapacityFrames = bufferCapacityFrames_.load(std::memory_order_relaxed);
        d.framesPerBurst = framesPerBurst_.load(std::memory_order_relaxed);
        d.configuredDeviceId = configuredDeviceId_.load(std::memory_order_relaxed);
        d.actualFormatBits = actualFormatBits_.load(std::memory_order_relaxed);
        // Do not query AudioStream::getState() from this control thread: Oboe documents
        // that getState() is not generally thread-safe. Track our own lifecycle atomically.
        d.streamLifecycleState = streamLifecycleState_.load(std::memory_order_relaxed);
        if (stream_) {
            d.currentBufferFrames = stream_->getBufferSizeInFrames();
            d.actualSampleRate = stream_->getSampleRate();
            d.actualChannelCount = stream_->getChannelCount();
            d.xrunSupported = stream_->isXRunCountSupported() ? 1 : 0;
            if (d.xrunSupported) {
                const auto xrun = stream_->getXRunCount();
                d.xrunResult = static_cast<int32_t>(xrun.error());
                d.xrunCount = xrun ? xrun.value() : -1;
            }
        }
        return d;
    }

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
        configuredDeviceId_.store(cfg.deviceId, std::memory_order_relaxed);
        auto res = b.openStream(stream_);
        if (res != oboe::Result::OK) {
            openResult_.store(static_cast<int32_t>(res), std::memory_order_relaxed);
            openFailures_.fetch_add(1, std::memory_order_relaxed);
        }
        if (res != oboe::Result::OK && cfg.exclusive) {
            exclusiveFallbacks_.fetch_add(1, std::memory_order_relaxed);
            Config c2 = cfg_; c2.exclusive = false; return open(c2, render_);
        }
        if (res != oboe::Result::OK && cfg.intBits != 0) {
            formatFallbacks_.fetch_add(1, std::memory_order_relaxed);
            Config c2 = cfg_; c2.intBits = 0; return open(c2, render_);
        }  // device refused int format -> float
        if (res != oboe::Result::OK) return false;
        openResult_.store(static_cast<int32_t>(oboe::Result::OK), std::memory_order_relaxed);
        // Shared/mixer playback is music, not an instrument: four bursts give DSP and scheduler jitter more headroom.
        // Keep exclusive streams unchanged to preserve their low-latency route.
        if (stream_->getSharingMode() != oboe::SharingMode::Exclusive) {
            const int32_t burst = stream_->getFramesPerBurst();
            if (burst > 0) {
                const int32_t requested = std::min(stream_->getBufferCapacityInFrames(), burst * 4);
                const auto bufferResult = stream_->setBufferSizeInFrames(requested);
                bufferFrames_.store(bufferResult ? bufferResult.value() : 0, std::memory_order_relaxed);
            }
        }
        bufferCapacityFrames_.store(stream_->getBufferCapacityInFrames(), std::memory_order_relaxed);
        framesPerBurst_.store(stream_->getFramesPerBurst(), std::memory_order_relaxed);
        actualFormatBits_.store(actualIntBits(), std::memory_order_relaxed);
        streamLifecycleState_.store(1, std::memory_order_relaxed); // OPEN
        limiter_.prepare(stream_->getSampleRate(), stream_->getChannelCount(), cfg.ceilingDb);
        limCeilReq_.store(cfg.ceilingDb, std::memory_order_relaxed); limCeilApplied_ = cfg.ceilingDb;
        dither_.prepare(stream_->getSampleRate(), stream_->getChannelCount(), (dsp::DitherMode)cfg.ditherMode);
        ditherMode_.store(cfg.ditherMode, std::memory_order_relaxed); appliedMode_ = cfg.ditherMode;
        scratch_.assign((size_t)std::max(stream_->getBufferCapacityInFrames(), 4096) * stream_->getChannelCount(), 0.f);
        return true;
    }
    bool start() {
        if (!stream_) return false;
        const auto result = stream_->requestStart();
        startResult_.store(static_cast<int32_t>(result), std::memory_order_relaxed);
        if (result == oboe::Result::OK) streamLifecycleState_.store(2, std::memory_order_relaxed); // STARTED
        return result == oboe::Result::OK;
    }
    void stop() {
        if (stream_) {
            streamLifecycleState_.store(3, std::memory_order_relaxed); // STOPPING
            stream_->requestStop(); stream_->close(); stream_.reset();
            streamLifecycleState_.store(6, std::memory_order_relaxed); // CLOSED
        }
    }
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
        const auto started = std::chrono::steady_clock::now();
        callbacks_.fetch_add(1, std::memory_order_relaxed);
        if (frames > 0) callbackFrames_.fetch_add(static_cast<uint64_t>(frames), std::memory_order_relaxed);
        lastCallbackFrames_.store(frames, std::memory_order_relaxed);
        const int ch = s ? s->getChannelCount() : 0;
        if (frames <= 0 || ch <= 0 || data == nullptr) {
            invalidCallbacks_.fetch_add(1, std::memory_order_relaxed);
            finishCallbackTiming(started, frames, s ? s->getSampleRate() : 0);
            return oboe::DataCallbackResult::Continue;
        }
        const size_t n = (size_t)frames * (size_t)ch;
        if (n > scratch_.size()) {
            // Never grow a vector on Oboe's real-time thread. A callback larger than the
            // stream's advertised capacity is an exceptional device/driver condition: emit
            // format-correct silence and retain evidence for the next audit.
            const size_t bytesPerSample = cfg_.intBits == 0 ? sizeof(float)
                : (cfg_.intBits == 16 ? sizeof(int16_t) : sizeof(int32_t));
            std::memset(data, 0, n * bytesPerSample);
            oversizedCallbacks_.fetch_add(1, std::memory_order_relaxed);
            safetySilenceFrames_.fetch_add(static_cast<uint64_t>(frames), std::memory_order_relaxed);
            finishCallbackTiming(started, frames, s->getSampleRate());
            return oboe::DataCallbackResult::Continue;
        }
        try {
            render_(scratch_.data(), frames, ch);
        } catch (...) {
            // Do not let a C++ exception cross the Oboe callback boundary. Output silence for
            // this callback and surface the exceptional condition in the next diagnostics read.
            callbackExceptions_.fetch_add(1, std::memory_order_relaxed);
            safetySilenceFrames_.fetch_add(static_cast<uint64_t>(frames), std::memory_order_relaxed);
            std::fill_n(scratch_.data(), n, 0.0f);
        }
        if (cfg_.limiter) {
            const float want = limCeilReq_.load(std::memory_order_relaxed);
            if (want != limCeilApplied_) { limiter_.setCeilingDb(want); limCeilApplied_ = want; }
            limiter_.processInterleaved(scratch_.data(), frames);
            // Final PCM guard after DSP/limiting: keep NaN/Inf out of the device and
            // prevent an out-of-range float from becoming harsh integer wrap/clipping.
            for (size_t i = 0; i < n; ++i) {
                const float x = scratch_[i];
                scratch_[i] = std::isfinite(x) ? std::max(-1.0f, std::min(1.0f, x)) : 0.0f;
            }
        }
        { const int dm = ditherMode_.load(std::memory_order_relaxed); if (dm != appliedMode_) { dither_.setMode((dsp::DitherMode)dm); appliedMode_ = dm; } }
        if (cfg_.intBits == 0) { std::copy_n(scratch_.data(), n, (float*)data); }
        else if (cfg_.intBits == 16) { auto* o = (int16_t*)data; for (size_t i = 0; i < n; ++i) o[i] = (int16_t)quant(scratch_[i], (int)(i % (size_t)ch), 16); }
        else { auto* o = (int32_t*)data; for (size_t i = 0; i < n; ++i) o[i] = quant(scratch_[i], (int)(i % (size_t)ch), 24) * 256; }  // 24-bit left-justified in I32
        finishCallbackTiming(started, frames, s->getSampleRate());
        return oboe::DataCallbackResult::Continue;
    }
    void onErrorBeforeClose(oboe::AudioStream*, oboe::Result error) override {
        errorBeforeClose_.store(static_cast<int32_t>(error), std::memory_order_release);
        streamLifecycleState_.store(4, std::memory_order_release); // ERROR_BEFORE_CLOSE
    }
    void onErrorAfterClose(oboe::AudioStream*, oboe::Result error) override {
        errorAfterClose_.store(static_cast<int32_t>(error), std::memory_order_release);
        streamLifecycleState_.store(5, std::memory_order_release); // ERROR_AFTER_CLOSE
        lost_.store(true, std::memory_order_release);              // no stream_ access here: the control thread owns it
        if (lostHandler_) lostHandler_();
    }

private:
    void finishCallbackTiming(std::chrono::steady_clock::time_point started, int32_t frames, int32_t rate) {
        const auto elapsed = std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::steady_clock::now() - started).count();
        lastCallbackUs_.store(elapsed, std::memory_order_relaxed);
        int64_t seen = maxCallbackUs_.load(std::memory_order_relaxed);
        while (elapsed > seen && !maxCallbackUs_.compare_exchange_weak(seen, elapsed, std::memory_order_relaxed)) {}
        if (frames > 0 && rate > 0) {
            const int64_t budgetUs = (static_cast<int64_t>(frames) * 1000000LL) / rate;
            if (elapsed > budgetUs) callbackOverruns_.fetch_add(1, std::memory_order_relaxed);
        }
    }
    int32_t quant(float x, int ch, int bits) {
        if (cfg_.dither) return dither_.quantize(x, ch, bits);
        if (!std::isfinite(x)) return 0;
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
    std::atomic<uint64_t> callbacks_{0}, callbackFrames_{0}, callbackOverruns_{0};
    std::atomic<uint64_t> oversizedCallbacks_{0}, invalidCallbacks_{0}, callbackExceptions_{0}, safetySilenceFrames_{0};
    std::atomic<int64_t> lastCallbackUs_{0}, maxCallbackUs_{0};
    std::atomic<int32_t> lastCallbackFrames_{0}, errorBeforeClose_{0}, errorAfterClose_{0};
    std::atomic<int32_t> openResult_{0}, startResult_{0}, openFailures_{0};
    std::atomic<int32_t> exclusiveFallbacks_{0}, formatFallbacks_{0};
    std::atomic<int32_t> bufferFrames_{0}, bufferCapacityFrames_{0}, framesPerBurst_{0};
    std::atomic<int32_t> configuredDeviceId_{oboe::kUnspecified}, actualFormatBits_{0};
    // 0=unknown, 1=open, 2=started, 3=stopping, 4=error-before-close, 5=error-after-close, 6=closed.
    std::atomic<int32_t> streamLifecycleState_{0};
};

} // namespace hanacx
