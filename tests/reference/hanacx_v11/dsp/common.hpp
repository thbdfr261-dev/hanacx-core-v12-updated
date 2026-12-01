// HANAC-X DSP — shared helpers: constants, dB maths, denormal guard, lock-free parameter mailbox, smoothers.
// Everything here is real-time safe (no allocation, no locks) unless stated otherwise.
#pragma once
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <type_traits>
#if defined(__SSE2__)
#include <xmmintrin.h>
#endif

namespace hanacx_v11 {
namespace dsp {

constexpr double kPi = 3.14159265358979323846;
constexpr int kMaxCh = 2;        // the DSP chain is mono/stereo; the limiter downstream still handles more channels
constexpr int kMaxBlock = 512;   // frames per internal block (the chain chunks any callback size into these)

inline double dbToLin(double db) { return std::pow(10.0, db / 20.0); }
inline double linToDb(double lin) { return 20.0 * std::log10(std::max(lin, 1e-12)); }
inline float clampf(float x, float lo, float hi) { return x < lo ? lo : (x > hi ? hi : x); }
inline double clampd(double x, double lo, double hi) { return x < lo ? lo : (x > hi ? hi : x); }
inline float finiteOr(float x, float dflt) { return std::isfinite(x) ? x : dflt; }

// Flush denormals to zero while in scope (IIR tails otherwise cost 10-100x on some ARM/x86 cores).
class DenormalGuard {
public:
    DenormalGuard() {
#if defined(__aarch64__)
        uint64_t v; asm volatile("mrs %0, fpcr" : "=r"(v)); saved_ = v;
        v |= (1ull << 24); asm volatile("msr fpcr, %0" : : "r"(v));
#elif defined(__SSE2__)
        saved_ = _mm_getcsr(); _mm_setcsr(saved_ | 0x8040u);   // FTZ | DAZ
#endif
    }
    ~DenormalGuard() {
#if defined(__aarch64__)
        uint64_t v = saved_; asm volatile("msr fpcr, %0" : : "r"(v));
#elif defined(__SSE2__)
        _mm_setcsr((unsigned)saved_);
#endif
    }
    DenormalGuard(const DenormalGuard&) = delete;
    DenormalGuard& operator=(const DenormalGuard&) = delete;
private:
    uint64_t saved_ = 0;
};

// Triple-buffer mailbox: ONE writer thread (control), ONE reader thread (audio). Wait-free on both sides.
// The reader always sees a complete, most-recent value; intermediate values may be skipped.
template <class T>
class Mailbox {
    static_assert(std::is_trivially_copyable<T>::value, "Mailbox<T>: T must be trivially copyable");
public:
    void write(const T& v) {                       // writer
        slot_[w_] = v;
        w_ = mid_.exchange(w_ | 4, std::memory_order_acq_rel) & 3;
    }
    bool poll(T& out) {                            // reader; true when a new value arrived
        if (!(mid_.load(std::memory_order_acquire) & 4)) return false;
        r_ = mid_.exchange(r_, std::memory_order_acq_rel) & 3;
        out = slot_[r_];
        return true;
    }
private:
    T slot_[3] = {};
    int w_ = 0, r_ = 1;
    std::atomic<int> mid_{2};
};

// One-pole smoothed value (for gains / amounts). Snaps exactly onto the target so "idle" is bit-exact.
class SmoothValue {
public:
    void prepare(double fs, double ms = 15.0) { coef_ = 1.0f - (float)std::exp(-1.0 / (fs * ms * 0.001)); }
    void snap(float v) { cur_ = tgt_ = v; }
    void set(float t) { tgt_ = t; }
    float target() const { return tgt_; }
    float value() const { return cur_; }
    bool settled() const { return cur_ == tgt_; }
    float next() {
        if (cur_ != tgt_) { cur_ += (tgt_ - cur_) * coef_; if (std::fabs(tgt_ - cur_) < 1e-7f) cur_ = tgt_; }
        return cur_;
    }
private:
    float cur_ = 1.0f, tgt_ = 1.0f, coef_ = 0.001f;
};

// Click-free module bypass: mix goes 0..1 over ~8 ms.
class FadeGate {
public:
    void prepare(double fs, double ms = 8.0) { step_ = (float)(1.0 / (fs * ms * 0.001)); }
    void snap(bool on) { mix_ = tgt_ = on ? 1.0f : 0.0f; }
    // Returns true when the module has just been switched on from fully off (caller should reset its state).
    bool set(bool on) { const bool turnOn = on && tgt_ == 0.0f && mix_ <= 0.0f; tgt_ = on ? 1.0f : 0.0f; return turnOn; }
    bool fullyOff() const { return tgt_ == 0.0f && mix_ <= 0.0f; }
    bool fullyOn() const { return tgt_ == 1.0f && mix_ >= 1.0f; }
    float next() {
        if (mix_ < tgt_) mix_ = std::min(tgt_, mix_ + step_);
        else if (mix_ > tgt_) mix_ = std::max(tgt_, mix_ - step_);
        return mix_;
    }
private:
    float mix_ = 0.0f, tgt_ = 0.0f, step_ = 0.01f;
};

}  // namespace dsp
}  // namespace hanacx_v11
