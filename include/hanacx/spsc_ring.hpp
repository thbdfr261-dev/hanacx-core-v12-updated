// HANAC-X core — lock-free single-producer / single-consumer ring of interleaved float frames.
// Producer = decoder thread (write), consumer = audio callback (read).  No locks, no allocation after allocate().
// Flush: the PRODUCER calls requestFlush() and must not write until flushPending() is false again; the CONSUMER
// performs it (serviceFlush) at the top of its next callback.  This keeps read-index ownership on one thread.
// v12: producer state and consumer state live on separate cache lines (explicit padding: no over-aligned members, so plain `new` is enough on every
// NDK), and each side caches the other side's index and re-reads the shared atomic only when the cached value says full / empty. A stale cache is
// always conservative (the producer sees less free space, the consumer less data), so correctness does not depend on it.
#pragma once
#include <algorithm>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>

namespace hanacx {

class SpscRing {
public:
    // Not real-time safe. Call only while no other thread touches the ring (stream closed).
    void allocate(size_t minFrames, int channels) {
        ch_ = channels < 1 ? 1 : channels;
        size_t cap = 1024; while (cap < minFrames) cap <<= 1;
        cap_ = cap; mask_ = cap - 1;
        buf_.assign(cap_ * (size_t)ch_, 0.0f);
        r_.store(0); w_.store(0); flush_.store(false); epoch_.store(0);
        rCache_ = 0; wCache_ = 0;
    }
    size_t capacityFrames() const { return cap_; }
    uint64_t readIndex() const { return r_.load(std::memory_order_acquire); }    // absolute frames consumed / produced since allocate()
    uint64_t writeIndex() const { return w_.load(std::memory_order_acquire); }
    int channels() const { return ch_; }

    size_t readAvailable() const { return (size_t)(w_.load(std::memory_order_acquire) - r_.load(std::memory_order_acquire)); }
    size_t writeAvailable() const { return cap_ - readAvailable(); }

    // Producer. Returns frames accepted (may be < frames when full, or 0 while a flush is pending).
    size_t write(const float* src, size_t frames) {
        if (flush_.load(std::memory_order_acquire)) return 0;
        const uint64_t w = w_.load(std::memory_order_relaxed);
        if (cap_ - (size_t)(w - rCache_) < frames) rCache_ = r_.load(std::memory_order_acquire);   // refresh only when it looks too full for this write
        const size_t n = std::min(frames, cap_ - (size_t)(w - rCache_));
        if (n == 0) return 0;
        const size_t pos = (size_t)(w & mask_), first = std::min(n, cap_ - pos);
        std::memcpy(&buf_[pos * ch_], src, first * ch_ * sizeof(float));
        if (n > first) std::memcpy(&buf_[0], src + first * ch_, (n - first) * ch_ * sizeof(float));
        w_.store(w + n, std::memory_order_release);
        return n;
    }

    // Consumer. Returns frames copied; the caller zero-fills the remainder.
    size_t read(float* dst, size_t frames) {
        const uint64_t r = r_.load(std::memory_order_relaxed);
        if ((size_t)(wCache_ - r) < frames) wCache_ = w_.load(std::memory_order_acquire);          // refresh only when the cached fill cannot serve the whole read
        const size_t n = std::min(frames, (size_t)(wCache_ - r));
        if (n == 0) return 0;
        const size_t pos = (size_t)(r & mask_), first = std::min(n, cap_ - pos);
        std::memcpy(dst, &buf_[pos * ch_], first * ch_ * sizeof(float));
        if (n > first) std::memcpy(dst + first * ch_, &buf_[0], (n - first) * ch_ * sizeof(float));
        r_.store(r + n, std::memory_order_release);
        return n;
    }

    void requestFlush() { flush_.store(true, std::memory_order_release); }   // producer
    bool flushPending() const { return flush_.load(std::memory_order_acquire); }
    // Consumer: call once per callback before read(). True if a flush was executed now.
    bool serviceFlush() {
        if (!flush_.load(std::memory_order_acquire)) return false;
        wCache_ = w_.load(std::memory_order_acquire);
        r_.store(wCache_, std::memory_order_release);
        epoch_.fetch_add(1, std::memory_order_release);
        flush_.store(false, std::memory_order_release);
        return true;
    }
    // Only valid while no thread is running (stream stopped): drop everything directly.
    void resetUnsafe() { r_.store(w_.load()); wCache_ = w_.load(); flush_.store(false); }
    uint32_t flushEpoch() const { return epoch_.load(std::memory_order_acquire); }

private:
    std::vector<float> buf_;
    size_t cap_ = 0, mask_ = 0; int ch_ = 2;
    [[maybe_unused]] char pad0_[64] = {};
    std::atomic<uint64_t> w_{0}; uint64_t rCache_ = 0;      // producer line: write index + its cached copy of the read index
    [[maybe_unused]] char pad1_[64] = {};
    std::atomic<uint64_t> r_{0}; uint64_t wCache_ = 0;      // consumer line: read index + its cached copy of the write index
    [[maybe_unused]] char pad2_[64] = {};
    std::atomic<bool> flush_{false};
    std::atomic<uint32_t> epoch_{0};
};

} // namespace hanacx
