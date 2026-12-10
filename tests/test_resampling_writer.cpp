#include <atomic>
#include <cmath>
#include <cstdio>
#include <thread>
#include <vector>
#include "hanacx/resampling_writer.hpp"
using namespace hanacx;
static int fails = 0;
#define CHECK(c, msg) do { bool ok_=(c); std::printf("%s  %s\n", ok_?"PASS":"FAIL", msg); if(!ok_) ++fails; } while(0)
static const double kPi = 3.14159265358979323846;

int main() {
    // 1) two threads: producer feeds 44.1k stereo in odd chunks through a small ring, consumer drains at 48k. Output must be the
    //    ideal 48k sine (time-aligned) with no gaps, repeats or reordering.
    {
        SpscRing ring; ring.allocate(2048, 2); ResamplingWriter w; w.prepare(44100, 48000, 2, &ring);
        const size_t N = 44100 * 3; std::atomic<bool> done{false}, badPendingSnapshot{false};
        std::vector<float> got; got.reserve(48000 * 4 * 2);
        std::thread prod([&] {
            std::vector<float> in(1500 * 2); size_t pos = 0; unsigned s = 7;
            while (pos < N) { s = s * 1664525u + 1013904223u; const size_t want = std::min<size_t>(N - pos, 1 + (s >> 16) % 1500);
                for (size_t i = 0; i < want; ++i) { const float v = (float)(0.5 * std::sin(2 * kPi * 1000.0 * (double)(pos + i) / 44100.0)); in[2*i] = v; in[2*i+1] = -v; }
                size_t off = 0; while (off < want) { const size_t c = w.write(in.data() + 2 * off, want - off); off += c; if (!c) std::this_thread::yield(); }
                pos += want; }
            // let the pending tail drain, then stop
            std::vector<float> z(1024 * 2, 0.0f); for (int k = 0; k < 4; ++k) { size_t off = 0; while (off < 1024) { const size_t c = w.write(z.data() + 2 * off, 1024 - off); off += c; if (!c) std::this_thread::yield(); } }
            done = true; });
        std::thread cons([&] { std::vector<float> b(2 * 300);
            while (true) {
                const size_t pending = w.pendingDstFrames(); // concurrent status read must not race producer-owned SRC buffers
                if (pending > 8192) { badPendingSnapshot.store(true, std::memory_order_relaxed); break; }
                const size_t n = ring.read(b.data(), 300);
                got.insert(got.end(), b.begin(), b.begin() + 2 * n);
                if (!n) { if (done && ring.readAvailable() == 0) break; std::this_thread::yield(); }
            }
        });
        prod.join(); cons.join();
        CHECK(!badPendingSnapshot.load(std::memory_order_relaxed), "pending-frame telemetry remains within its bounded SRC buffer during concurrent reads");
        double err = 0, sig = 0, errR = 0; size_t n = 0;
        for (size_t k = 20000; k < 48000 * 3 - 2000; ++k) { const double ref = 0.5 * std::sin(2 * kPi * 1000.0 * (double)k / 48000.0);
            err += (got[2*k] - ref) * (got[2*k] - ref); errR += (got[2*k+1] + ref) * (got[2*k+1] + ref); sig += ref * ref; ++n; }
        std::printf("   threaded 44.1->48k: L err %.1f dB, R err %.1f dB, %zu frames checked\n", 10 * std::log10(err / sig), 10 * std::log10(errR / sig), n);
        CHECK(10 * std::log10(err / sig) < -110 && 10 * std::log10(errR / sig) < -110, "threaded writer: output equals ideal 48 kHz signal (< -110 dB), channels not mixed up");
    }
    // 2) flush (seek): stale pending output is dropped, writes resume with the new material
    {
        SpscRing ring; ring.allocate(1024, 1); ResamplingWriter w; w.prepare(48000, 96000, 1, &ring);
        std::vector<float> a(1024, 0.9f), b(1024, -0.4f), out(4096);
        size_t c = w.write(a.data(), 1024); (void)c;
        ring.requestFlush(); CHECK(w.write(b.data(), 1024) == 0, "flush pending: writer refuses");
        ring.serviceFlush();
        size_t total = 0; for (int i = 0; i < 6; ++i) { total += w.write(b.data(), 1024); size_t r; while ((r = ring.read(out.data(), 1024)) > 0) { (void)r; } }
        // after the filter settles the output is the new DC level, with no trace of +0.9
        for (int i = 0; i < 6; ++i) { w.write(b.data(), 1024); }
        const size_t n = ring.read(out.data(), 2048);
        CHECK(total > 0 && n > 500 && std::fabs(out[n - 1] + 0.4f) < 1e-3f, "after flush: only new data (DC -0.4 reached, no +0.9 left)");
    }
    // 3) Pending-frame status is a cross-thread snapshot and is reset when a ring flush invalidates pending output.
    {
        SpscRing ring; ring.allocate(1024, 1); ResamplingWriter w; CHECK(w.prepare(48000, 96000, 1, &ring), "prepare pending-status writer");
        std::vector<float> in(1024, 0.25f);
        CHECK(w.write(in.data(), in.size()) == in.size(), "producer accepts input while output ring fills");
        CHECK(w.pendingDstFrames() > 0 && w.pendingDstFrames() <= 4096, "pending SRC output is visible through the bounded status snapshot");
        ring.requestFlush();
        CHECK(w.write(in.data(), 1) == 0, "flush pending blocks additional SRC writes");
        ring.serviceFlush();
        CHECK(w.drainPending() && w.pendingDstFrames() == 0, "serviced flush clears the cross-thread pending-frame snapshot");
    }

    // 4) 1:1 and bad arguments
    { SpscRing ring; ring.allocate(1024, 2); ResamplingWriter w; CHECK(!w.prepare(0, 48000, 2, &ring) && !w.prepare(44100, 48000, 2, nullptr), "bad args rejected"); }
    std::printf(fails ? "\n%d FAILED\n" : "\nALL PASSED\n", fails);
    return fails ? 1 : 0;
}
