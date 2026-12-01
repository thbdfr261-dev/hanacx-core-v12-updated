#include <atomic>
#include <cstdio>
#include <thread>
#include <vector>
#include "hanacx/spsc_ring.hpp"
using namespace hanacx;
static int fails = 0;
#define CHECK(c, msg) do { bool ok_=(c); std::printf("%s  %s\n", ok_?"PASS":"FAIL", msg); if(!ok_) ++fails; } while(0)

int main() {
    // 1) wrap-around, partial write when full, exact data
    { SpscRing r; r.allocate(1024, 2);
      std::vector<float> in(2000 * 2), out(2000 * 2);
      for (size_t i = 0; i < in.size(); ++i) in[i] = (float)i;
      size_t w = r.write(in.data(), 2000);
      CHECK(w == r.capacityFrames(), "write is clamped to capacity");
      size_t got = r.read(out.data(), 700);
      CHECK(got == 700 && out[0] == 0.f && out[2 * 699 + 1] == (float)(2 * 699 + 1), "read returns oldest frames in order");
      size_t w2 = r.write(in.data() + 2 * w, 700);   // forces wrap
      CHECK(w2 == 700, "refill after read (wraps)");
      std::vector<float> all(2 * (r.capacityFrames()));
      size_t g2 = r.read(all.data(), r.capacityFrames());
      CHECK(g2 == r.capacityFrames(), "drain whole buffer");
      bool ok = true; for (size_t f = 0; f < g2; ++f) if (all[2 * f] != (float)(2 * (700 + f))) { ok = false; break; }
      CHECK(ok, "data intact across wrap"); }
    // 2) flush protocol
    { SpscRing r; r.allocate(1024, 1); float a[100] = {1}; r.write(a, 100);
      r.requestFlush();
      CHECK(r.write(a, 10) == 0, "producer blocked while flush pending");
      CHECK(r.serviceFlush() && r.readAvailable() == 0, "consumer flush empties ring");
      CHECK(r.write(a, 10) == 10 && r.flushEpoch() == 1, "writes resume, epoch bumped"); }
    // 3) two threads, 3M frames, monotonic sequence must arrive complete and in order
    { SpscRing r; r.allocate(4096, 2); const int N = 3000000; std::atomic<bool> bad{false};
      std::thread prod([&] { std::vector<float> b(2 * 256); int n = 0;
          while (n < N) { int k = std::min(256, N - n); for (int i = 0; i < k; ++i) { b[2*i] = (float)(n + i); b[2*i+1] = -(float)(n + i); }
              size_t w = r.write(b.data(), k); n += (int)w; if (w < (size_t)k) { // shift unsent tail
                  size_t rest = k - w; for (size_t i = 0; i < rest; ++i) { b[2*i] = b[2*(w+i)]; b[2*i+1] = b[2*(w+i)+1]; } /* retry below */
                  while (rest) { size_t w2 = r.write(b.data(), rest); n += (int)w2; if (w2 < rest) { for (size_t i = 0; i < rest - w2; ++i) { b[2*i] = b[2*(w2+i)]; b[2*i+1] = b[2*(w2+i)+1]; } } rest -= w2; std::this_thread::yield(); } } } });
      std::thread cons([&] { std::vector<float> b(2 * 300); int expect = 0;
          while (expect < N) { size_t g = r.read(b.data(), 300);
              for (size_t i = 0; i < g; ++i) if (b[2*i] != (float)(expect + (int)i) || b[2*i+1] != -(float)(expect + (int)i)) bad = true;
              expect += (int)g; if (!g) std::this_thread::yield(); } });
      prod.join(); cons.join();
      CHECK(!bad.load(), "SPSC: 3M frames in order across threads"); }
    std::printf("%s\n", fails ? "FAILED" : "ALL PASS");
    return fails ? 1 : 0;
}
