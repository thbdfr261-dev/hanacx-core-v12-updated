// Host-test fake of the slice of Oboe that hanacx::OboeSink uses. A "device" thread pulls onAudioReady() faster than real time and records
// what would reach the DAC, so the whole engine (JNI layer -> ring -> DSP -> limiter -> dither) runs on a desktop. Not a model of AAudio quirks.
#pragma once
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>
// Optional hook: tests/rt_guard.hpp defines this to mark the device thread real-time for the duration of each callback. No-op otherwise.
#ifndef HANACX_RT_SCOPE
#define HANACX_RT_SCOPE()
#endif
namespace oboe {
constexpr int32_t kUnspecified = 0;
enum class Direction { Output }; enum class Usage { Media }; enum class ContentType { Music };
enum class PerformanceMode { None, LowLatency }; enum class SharingMode { Shared, Exclusive };
enum class SampleRateConversionQuality { None, Best }; enum class AudioFormat { Invalid, Float, I16, I32 };
enum class Result { OK, ErrorDisconnected, ErrorUnavailable };
enum class DataCallbackResult { Continue, Stop };
enum class StreamState { Unknown, Open, Started, Closed };
template <typename T> class ResultWithValue {
public:
    explicit ResultWithValue(T value) : result_(Result::OK), value_(value) {}
    ResultWithValue(Result result) : result_(result), value_{} {}
    explicit operator bool() const { return result_ == Result::OK; }
    Result error() const { return result_; }
    T value() const { return value_; }
private:
    Result result_;
    T value_{};
};
class AudioStream;
struct AudioStreamDataCallback { virtual ~AudioStreamDataCallback() = default; virtual DataCallbackResult onAudioReady(AudioStream*, void*, int32_t) = 0; };
struct AudioStreamErrorCallback {
    virtual ~AudioStreamErrorCallback() = default;
    virtual void onErrorBeforeClose(AudioStream*, Result) {}
    virtual void onErrorAfterClose(AudioStream*, Result) {}
};

namespace fake {   // test controls
struct Device {
    int nativeRate = 48000;          // mixer rate when the app does not ask for one
    bool refuseInt = false;          // pretend the device cannot do I16/I32 (OboeSink must fall back to float)
    bool failOpen = false;           // deterministic open failure for diagnostic tests
    bool failStart = false;          // deterministic requestStart failure for diagnostic tests
    bool xrunSupported = true;
    int xrunCount = 0;
    int cbFrames = 192;
    double speedup = 20.0;           // device clock vs real time
    std::mutex m; std::vector<float> out; std::vector<int> rates;   // recorded output (as float) and the rate each stream was opened at
    void clear() { std::lock_guard<std::mutex> l(m); out.clear(); }
    void clearRates() { std::lock_guard<std::mutex> l(m); rates.clear(); }
};
inline Device& dev() { static Device d; return d; }
}
class AudioStream {
public:
    int32_t getSampleRate() const { return rate_; } int32_t getChannelCount() const { return ch_; }
    AudioFormat getFormat() const { return fmt_; } SharingMode getSharingMode() const { return share_; }
    int32_t getBufferCapacityInFrames() const { return 1024; }
    int32_t getBufferSizeInFrames() { return bufFrames_ > 0 ? bufFrames_ : 1024; }
    int32_t getFramesPerBurst() const { return 192; }
    ResultWithValue<int32_t> setBufferSizeInFrames(int32_t n) { bufFrames_ = n; return ResultWithValue<int32_t>(n); }
    StreamState getState() { return closed_ ? StreamState::Closed : (run_ ? StreamState::Started : StreamState::Open); }
    bool isXRunCountSupported() const { return fake::dev().xrunSupported; }
    ResultWithValue<int32_t> getXRunCount() {
        return fake::dev().xrunSupported ? ResultWithValue<int32_t>(fake::dev().xrunCount)
            : ResultWithValue<int32_t>(Result::ErrorUnavailable);
    }
    int32_t bufFrames_ = 0;
    Result requestStart() {
        if (fake::dev().failStart) return Result::ErrorUnavailable;
        run_ = true;
        th_ = std::thread([this] {
            auto& d = fake::dev(); std::vector<char> buf((size_t)d.cbFrames * ch_ * 4);
            const auto per = std::chrono::duration<double>((double)d.cbFrames / rate_ / d.speedup);
            while (run_) {
                { HANACX_RT_SCOPE(); data_->onAudioReady(this, buf.data(), d.cbFrames); }
                { std::lock_guard<std::mutex> l(d.m); const int n = d.cbFrames * ch_;
                  for (int i = 0; i < n; ++i) d.out.push_back(fmt_ == AudioFormat::Float ? ((float*)buf.data())[i]
                      : fmt_ == AudioFormat::I16 ? ((int16_t*)buf.data())[i] / 32768.0f : (float)(((int32_t*)buf.data())[i] / 2147483648.0)); }
                std::this_thread::sleep_for(per);
            }
        });
        return Result::OK;
    }
    Result requestStop() { run_ = false; if (th_.joinable()) th_.join(); return Result::OK; }
    Result close() { requestStop(); closed_ = true; return Result::OK; }
    void simulateDisconnect() {
        if (err_) err_->onErrorBeforeClose(this, Result::ErrorDisconnected);
        requestStop();
        closed_ = true;
        if (err_) err_->onErrorAfterClose(this, Result::ErrorDisconnected);
    }   // device unplugged
    ~AudioStream() { requestStop(); }
    int32_t rate_ = 48000, ch_ = 2; AudioFormat fmt_ = AudioFormat::Float; SharingMode share_ = SharingMode::Shared;
    AudioStreamDataCallback* data_ = nullptr; AudioStreamErrorCallback* err_ = nullptr;
    std::thread th_; std::atomic<bool> run_{false}; std::atomic<bool> closed_{false};
};
namespace fake { inline std::weak_ptr<AudioStream>& last() { static std::weak_ptr<AudioStream> w; return w; } }
class AudioStreamBuilder {
public:
    AudioStreamBuilder* setDirection(Direction) { return this; } AudioStreamBuilder* setUsage(Usage) { return this; }
    AudioStreamBuilder* setContentType(ContentType) { return this; } AudioStreamBuilder* setPerformanceMode(PerformanceMode) { return this; }
    AudioStreamBuilder* setSharingMode(SharingMode m) { share_ = m; return this; }
    AudioStreamBuilder* setSampleRateConversionQuality(SampleRateConversionQuality) { return this; }
    AudioStreamBuilder* setSampleRate(int r) { rate_ = r; return this; } AudioStreamBuilder* setChannelCount(int c) { ch_ = c; return this; }
    AudioStreamBuilder* setFormat(AudioFormat f) { fmt_ = f; return this; } AudioStreamBuilder* setFormatConversionAllowed(bool) { return this; }
    AudioStreamBuilder* setDataCallback(AudioStreamDataCallback* c) { data_ = c; return this; }
    AudioStreamBuilder* setErrorCallback(AudioStreamErrorCallback* c) { err_ = c; return this; }
    AudioStreamBuilder* setDeviceId(int) { return this; }
    Result openStream(std::shared_ptr<AudioStream>& out) {
        auto& d = fake::dev();
        if (d.failOpen || (d.refuseInt && fmt_ != AudioFormat::Float)) return Result::ErrorUnavailable;
        auto s = std::make_shared<AudioStream>();
        s->rate_ = rate_ > 0 ? rate_ : d.nativeRate; s->ch_ = ch_; s->fmt_ = fmt_; s->share_ = share_; s->data_ = data_; s->err_ = err_;
        { std::lock_guard<std::mutex> l(d.m); d.rates.push_back(s->rate_); }
        fake::last() = s; out = s; return Result::OK;
    }
private:
    int rate_ = 0, ch_ = 2; AudioFormat fmt_ = AudioFormat::Float; SharingMode share_ = SharingMode::Shared;
    AudioStreamDataCallback* data_ = nullptr; AudioStreamErrorCallback* err_ = nullptr;
};
}  // namespace oboe
