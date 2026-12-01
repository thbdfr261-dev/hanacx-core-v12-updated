// HANAC-X core — maps device-rate ring indices to SOURCE-rate frames across playback-speed changes.
// The ring holds audio that was converted with the ratio in force WHEN IT WAS WRITTEN. When the speed changes while ~1 s is still buffered,
// that backlog keeps its old ratio; dividing every played frame by the *current* ratio would shift the reported position by up to the
// buffered time. So the producer records where (absolute ring write index) each ratio starts, and the position is read from that map.
// Not thread-safe: the engine guards it with its control mutex (never touched on the audio thread).
#pragma once
#include <algorithm>
#include <cstdint>
#include <vector>

namespace hanacx_v11 {

class PositionMap {
public:
    // ratio = device frames per source frame (> 0). `idx` = absolute ring index where this ratio begins (after a flush: the read index).
    void reset(uint64_t idx, double ratio) { s_.clear(); s_.push_back({idx, 0.0, safe(ratio)}); }
    void changeRatio(uint64_t writeIdx, double ratio, uint64_t readIdx) {
        ratio = safe(ratio);
        if (s_.empty()) { reset(writeIdx, ratio); return; }
        Seg& l = s_.back();
        if (writeIdx <= l.start) { l.ratio = ratio; }
        else s_.push_back({writeIdx, l.srcBase + (double)(writeIdx - l.start) / l.ratio, ratio});
        while (s_.size() > 1 && s_[1].start <= readIdx) s_.erase(s_.begin());      // segments fully played are no longer needed
    }
    // Source-rate frames corresponding to ring index `idx` (beyond the last change: extrapolated with the newest ratio).
    double srcAt(uint64_t idx) const {
        if (s_.empty()) return 0.0;
        if (idx <= s_.front().start) return s_.front().srcBase;
        size_t i = s_.size() - 1;
        while (i > 0 && s_[i].start > idx) --i;
        return s_[i].srcBase + (double)(idx - s_[i].start) / s_[i].ratio;
    }
    size_t segments() const { return s_.size(); }
private:
    struct Seg { uint64_t start; double srcBase; double ratio; };
    static double safe(double r) { return (r > 1e-6 && r < 1e6) ? r : 1.0; }
    std::vector<Seg> s_;
};

}  // namespace hanacx_v11
