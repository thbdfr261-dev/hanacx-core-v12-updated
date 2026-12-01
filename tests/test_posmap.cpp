// PositionMap: the reported source position must stay exact when the playback speed changes while audio is still buffered.
#include <cmath>
#include <cstdio>
#include "hanacx/position_map.hpp"
#include "hanacx/spsc_ring.hpp"
using namespace hanacx;
static int fails = 0;
#define CHECK(c, ...) do { const bool ok_ = (c); std::printf("%s  ", ok_ ? "PASS" : "FAIL"); std::printf(__VA_ARGS__); std::printf("\n"); if (!ok_) ++fails; } while (0)

int main() {
    // 44.1 kHz file at 48 kHz device: ratio 48000/44100. Write 1 s (48000 dev frames), then switch to 1.5x with that second still buffered.
    const double r1 = 48000.0 / 44100.0, r2 = 48000.0 / (44100.0 * 1.5);
    PositionMap m; m.reset(0, r1);
    m.changeRatio(48000, r2, 0);                       // 1 s buffered at the old speed; read index still 0
    // Play 0.5 s (24000 dev frames): all of it belongs to the OLD ratio -> 22050 source frames.
    CHECK(std::fabs(m.srcAt(24000) - 22050.0) < 0.01, "0.5 s into the old-speed backlog = %.2f src frames (want 22050)", m.srcAt(24000));
    // The naive single-ratio mapping (new ratio for everything) would be off by:
    const double naive = 24000.0 / r2;
    CHECK(std::fabs(naive - 22050.0) > 5000.0, "single-ratio mapping is wrong by %.0f frames (%.2f s) - the bug being fixed", naive - 22050.0, (naive - 22050.0) / 44100.0);
    // 1 s old (44100 src) + 0.5 s of new speed (24000 dev frames at r2 = 36000*1.5... = 24000/r2 src)
    CHECK(std::fabs(m.srcAt(72000) - (44100.0 + 24000.0 / r2)) < 0.01, "after the backlog: continues with the new ratio (%.2f)", m.srcAt(72000));
    // buffered time across both ratios
    const double buf = m.srcAt(96000) - m.srcAt(24000);
    CHECK(std::fabs(buf - (22050.0 + 48000.0 / r2)) < 0.01, "buffered source frames across a ratio change = %.2f", buf);
    // Several changes + trimming
    PositionMap t; t.reset(0, 1.0);
    for (int i = 1; i <= 50; ++i) t.changeRatio((uint64_t)i * 1000, (i % 2) ? 0.5 : 2.0, (uint64_t)i * 1000);
    CHECK(t.segments() <= 2, "played segments are trimmed (%zu kept)", t.segments());
    // Zero-length segment (two changes at the same write index) just replaces the ratio
    PositionMap z; z.reset(0, 1.0); z.changeRatio(100, 2.0, 0); z.changeRatio(100, 4.0, 0);
    CHECK(z.segments() == 2 && std::fabs(z.srcAt(200) - (100.0 + 100.0 / 4.0)) < 1e-9, "same-index change replaces the ratio");
    // Index before the first segment clamps; bad ratio is sanitised
    PositionMap c; c.reset(500, 0.0);
    CHECK(c.srcAt(0) == 0.0 && std::fabs(c.srcAt(600) - 100.0) < 1e-9, "clamp + sanitised ratio");
    // Ring absolute indices advance across a flush
    SpscRing ring; ring.allocate(1024, 2);
    float buf2[2 * 300] = {}; ring.write(buf2, 300); float out[2 * 100]; ring.read(out, 100);
    CHECK(ring.writeIndex() == 300 && ring.readIndex() == 100, "ring write/read index = %llu/%llu", (unsigned long long)ring.writeIndex(), (unsigned long long)ring.readIndex());
    ring.requestFlush(); ring.serviceFlush();
    CHECK(ring.readIndex() == 300 && ring.writeIndex() == 300, "flush: read == write (%llu)", (unsigned long long)ring.readIndex());
    std::printf(fails ? "FAILED\n" : "ALL PASS\n");
    return fails ? 1 : 0;
}
