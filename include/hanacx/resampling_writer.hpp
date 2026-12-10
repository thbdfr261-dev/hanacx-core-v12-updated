// HANAC-X core — producer-side sample-rate conversion in front of the SpscRing (decoder thread only).
// Used when the device cannot run the file's rate: the stream is opened at the device rate and this converts with the
// Kaiser-sinc resampler (dsp/resampler.hpp) instead of leaving it to Oboe/the framework.
// write() takes SOURCE-rate frames and returns how many it consumed (0 = ring full or flush pending: retry later), same contract as SpscRing::write.
// Seek/flush: when the consumer executes a ring flush the epoch changes; the next write() drops stale pending output and resets the filter.
#pragma once
#include <atomic>
#include <vector>
#include "hanacx/dsp/resampler.hpp"
#include "hanacx/spsc_ring.hpp"

namespace hanacx {

class ResamplingWriter {
public:
    static constexpr int kChunk = 1024;   // source frames converted per step

    // Not real-time safe (allocates). Call while no producer is running.
    bool prepare(double srcRate, double dstRate, int channels, SpscRing* ring, dsp::Resampler::Quality q = dsp::Resampler::High) {
        if (!ring || !rs_.prepare(srcRate, dstRate, channels, q, kChunk)) return false;
        ring_ = ring; ch_ = channels; src_ = srcRate; dst_ = dstRate;
        pend_.assign((size_t)rs_.maxOutFrames(kChunk) * ch_, 0.0f);
        pendOff_ = pendN_ = 0; pendingDstFrames_.store(0, std::memory_order_relaxed); epoch_ = ring_->flushEpoch(); tailLeft_ = -1;
        return true;
    }
    size_t write(const float* in, size_t frames) {
        if (!ring_ || frames == 0) return 0;
        const uint32_t e = ring_->flushEpoch();
        if (e != epoch_) { epoch_ = e; pendOff_ = pendN_ = 0; pendingDstFrames_.store(0, std::memory_order_relaxed); rs_.reset(); tailLeft_ = -1; }   // seek happened: nothing stale may reach the device
        if (tailLeft_ >= 0) tailLeft_ = -1;                                     // new material after finish(): the tail is no longer the end
        if (!drain()) return 0;
        const int n = (int)std::min<size_t>(frames, (size_t)kChunk);
        pendN_ = (size_t)rs_.process(in, n, pend_.data()); pendOff_ = 0;
        pendingDstFrames_.store(pendN_, std::memory_order_relaxed);
        drain();                                                                // leftovers (ring nearly full) go out on the next call
        return (size_t)n;
    }
    // End of stream (producer thread; call repeatedly until it returns true): feeds the filter its own latency in zeros so the last
    // ~half-kernel of real audio (1-2 ms) is emitted instead of staying inside the SRC. Idempotent; a seek (flush) re-arms it.
    bool finish() {
        if (!ring_) return true;
        const uint32_t e = ring_->flushEpoch();
        if (e != epoch_) { epoch_ = e; pendOff_ = pendN_ = 0; pendingDstFrames_.store(0, std::memory_order_relaxed); rs_.reset(); tailLeft_ = -1; }
        if (tailLeft_ == 0) return drain();
        if (tailLeft_ < 0) { tailLeft_ = rs_.latencyFrames() + 2; zeros_.assign((size_t)kChunk * ch_, 0.0f); }
        while (tailLeft_ > 0) {
            if (!drain()) return false;
            const int n = std::min(tailLeft_, kChunk);
            pendN_ = (size_t)rs_.process(zeros_.data(), n, pend_.data()); pendOff_ = 0;
            pendingDstFrames_.store(pendN_, std::memory_order_relaxed);
            tailLeft_ -= n;
        }
        return drain();
    }
    // Producer: pushes converted-but-unwritten output into the ring. True when nothing is pending (safe point to change the ratio without dropping audio).
    bool drainPending() {
        if (!ring_) return true;
        const uint32_t e = ring_->flushEpoch();
        if (e != epoch_) { epoch_ = e; pendOff_ = pendN_ = 0; pendingDstFrames_.store(0, std::memory_order_relaxed); rs_.reset(); tailLeft_ = -1; }
        return drain();
    }
    // Source-rate frames still held in the pending buffer (for buffered-time reporting).
    size_t pendingDstFrames() const { return pendingDstFrames_.load(std::memory_order_relaxed); }
    double srcRate() const { return src_; }
    double dstRate() const { return dst_; }
private:
    bool drain() {                                                              // true when nothing is left pending
        while (pendOff_ < pendN_) {
            const size_t w = ring_->write(&pend_[pendOff_ * ch_], pendN_ - pendOff_);
            if (!w) return false;
            pendOff_ += w;
            pendingDstFrames_.store(pendN_ - pendOff_, std::memory_order_relaxed);
        }
        pendingDstFrames_.store(0, std::memory_order_relaxed);
        return true;
    }
    dsp::Resampler rs_;
    SpscRing* ring_ = nullptr;
    std::vector<float> pend_, zeros_;
    size_t pendOff_ = 0, pendN_ = 0; int tailLeft_ = -1;   // -1 = not finished, >0 = zeros still to feed, 0 = finished
    std::atomic<size_t> pendingDstFrames_{0}; // status snapshot for readers; producer alone owns pendOff_ / pendN_
    int ch_ = 2; double src_ = 0, dst_ = 0; uint32_t epoch_ = 0;
};

}  // namespace hanacx
