// Host tests for include/hanacx/crossfade.hpp (the producer-side crossfade mixer).
#include <cmath>
#include <cstdio>
#include <vector>
#include "hanacx/crossfade.hpp"
using hanacx::Crossfader;
static int fails = 0;
#define CHECK(c, ...) do { const bool ok_ = (c); std::printf("%s  ", ok_ ? "PASS" : "FAIL"); std::printf(__VA_ARGS__); std::printf("\n"); if (!ok_) ++fails; } while (0)

static std::vector<float> ramp(size_t frames, int ch, float base) {            // every sample unique: base + index * 1e-6
    std::vector<float> v(frames * (size_t)ch); for (size_t i = 0; i < v.size(); ++i) v[i] = base + (float)i * 1e-6f; return v;
}

int main() {
    // 1) gain curves
    for (int curve = 0; curve < 2; ++curve) {
        Crossfader x; x.reset(2); auto a = ramp(1000, 2, 0.1f); x.capture(a.data(), 1000); x.arm(1000, (Crossfader::Curve)curve);
        double worstSum = 0, worstPow = 0; bool mono = true; float po = 2, pi_ = -1;
        for (size_t k = 0; k < 1000; ++k) {
            float gO, gI; x.gains(k, gO, gI);
            worstSum = std::max(worstSum, (double)std::fabs(gO + gI - 1.0f)); worstPow = std::max(worstPow, (double)std::fabs(gO * gO + gI * gI - 1.0f));
            if (gO > po || gI < pi_) { mono = false; }
            po = gO; pi_ = gI;
        }
        float g0o, g0i, g1o, g1i; x.gains(0, g0o, g0i); x.gains(999, g1o, g1i);
        if (curve == 0) CHECK(worstPow < 1e-6, "equal-power: out^2 + in^2 = 1 on every frame (worst error %.2e)", worstPow);
        else CHECK(worstSum < 1e-6, "linear: out + in = 1 on every frame (worst error %.2e)", worstSum);
        CHECK(mono && g0o > 0.998f && g0i < 0.002f && g1o < 0.002f && g1i > 0.998f, "curve %d: out falls, in rises, ends are 1/0 and 0/1 (%.4f/%.4f ... %.4f/%.4f)", curve, g0o, g0i, g1o, g1i);
    }

    // 2) split into plain + fade-out; plain data are untouched, fade data are the last frames
    {
        Crossfader x; x.reset(2); auto a = ramp(5000, 2, 0.2f);
        size_t got = 0; while (got < 5000) got += x.capture(a.data() + got * 2, std::min<size_t>(777, 5000 - got));       // odd chunk sizes
        CHECK(x.capturedFrames() == 5000 && x.capturing(), "captured 5000 frames in 777-frame chunks");
        const size_t f = x.arm(1200, Crossfader::EqualPower);
        CHECK(f == 1200 && x.plainLeft() == 3800 && x.remaining() == 1200 && !x.fading(), "arm(1200): fade %zu, plain %zu (fading waits for the plain part)", f, x.plainLeft());
        bool same = true; for (size_t i = 0; i < 3800 * 2; ++i) if (x.plainPtr()[i] != a[i]) same = false;
        CHECK(same, "plain part is the first 3800 frames, bit-exact");
        x.plainConsume(3800); CHECK(x.plainLeft() == 0 && x.fading(), "after the plain part is written, the fade starts");
        // mix against a constant 'in' = 0.5 and compare with the closed form on every frame
        std::vector<float> in(1200 * 2, 0.5f), out(1200 * 2); const size_t n = x.peekMix(in.data(), 1200, out.data());
        double worst = 0;
        for (size_t k = 0; k < n; ++k) { float gO, gI; x.gains(k, gO, gI); for (int c = 0; c < 2; ++c) worst = std::max(worst, (double)std::fabs(out[k * 2 + c] - (a[(3800 + k) * 2 + c] * gO + 0.5f * gI))); }
        CHECK(n == 1200 && worst < 1e-6, "mix = tail*gOut + in*gIn on all 1200 frames (worst error %.2e)", worst);
    }

    // 3) partial consumption (ring took only part of a chunk) gives the same result as one shot; peekMix does not advance
    {
        Crossfader x, y; x.reset(2); y.reset(2); auto a = ramp(4000, 2, 0.1f); auto b = ramp(4000, 2, -0.3f);
        for (auto* c : {&x, &y}) { c->capture(a.data(), 4000); c->arm(3000, Crossfader::EqualPower); c->plainConsume(1000); }
        std::vector<float> ref(3000 * 2); x.peekMix(b.data(), 3000, ref.data()); x.consume(3000);
        std::vector<float> got; size_t pos = 0; unsigned s = 12345;
        while (y.remaining()) {
            s = s * 1664525u + 1013904223u; const size_t ask = 1 + (s >> 16) % 500;
            std::vector<float> tmp(ask * 2); const size_t n = y.peekMix(b.data() + pos * 2, ask, tmp.data());
            std::vector<float> tmp2(ask * 2); y.peekMix(b.data() + pos * 2, ask, tmp2.data());            // second peek: same data, nothing advanced
            if (tmp != tmp2) { CHECK(false, "peekMix is not idempotent"); break; }
            const size_t took = n ? 1 + (s >> 8) % n : 0;                                                  // the ring accepts only part of it
            got.insert(got.end(), tmp.begin(), tmp.begin() + (long)took * 2); y.consume(took); pos += took;
        }
        CHECK(got == ref, "chunked mix with partial acceptance == one-shot mix (%zu frames)", got.size() / 2);
        CHECK(!y.fading() && y.remaining() == 0, "fade is over after remaining() reached 0");
    }

    // 4) incoming track ended early: mix against silence leaves the pure fade-out
    {
        Crossfader x; x.reset(1); auto a = ramp(800, 1, 0.4f); x.capture(a.data(), 800); x.arm(800, Crossfader::EqualPower);
        std::vector<float> out(800); x.peekMix(nullptr, 800, out.data());
        double worst = 0; for (size_t k = 0; k < 800; ++k) { float gO, gI; x.gains(k, gO, gI); worst = std::max(worst, (double)std::fabs(out[k] - a[k] * gO)); }
        CHECK(worst < 1e-6, "mix with in == nullptr is tail * gOut (worst error %.2e)", worst);
    }

    // 5) fade longer than what was captured is clamped; zero fade = everything plain
    {
        Crossfader x; x.reset(2); auto a = ramp(300, 2, 0.1f); x.capture(a.data(), 300);
        CHECK(x.arm(5000, Crossfader::EqualPower) == 300 && x.plainLeft() == 0, "fade is clamped to the captured length");
        Crossfader z; z.reset(2); z.capture(a.data(), 300);
        CHECK(z.arm(0, Crossfader::EqualPower) == 0 && z.plainLeft() == 300 && !z.fading(), "fade 0: all 300 frames are plain, no fade");
    }

    // 6) memory bound, channel counts, clear()
    {
        Crossfader x; x.reset(2); std::vector<float> big(65536 * 2, 0.1f); size_t total = 0, n;
        while ((n = x.capture(big.data(), 65536)) > 0) total += n;
        CHECK(total * 2 == Crossfader::kMaxFloats, "capture stops at the memory bound (%zu frames, %zu floats)", total, total * 2);
        x.clear(); CHECK(x.capturedFrames() == 0 && !x.armed() && x.remaining() == 0, "clear() drops everything");
        Crossfader s; s.reset(6); auto a = ramp(100, 6, 0.1f); s.capture(a.data(), 100); s.arm(100, Crossfader::Linear);
        std::vector<float> in(600, 1.0f), out(600); s.peekMix(in.data(), 100, out.data());
        float gO, gI; s.gains(50, gO, gI); CHECK(std::fabs(out[50 * 6 + 5] - (a[50 * 6 + 5] * gO + gI)) < 1e-6f, "6 channels are mixed per sample");
    }
    // 7) loudness ratio: with the global gain G(x) = ratio^x applied after the mix, tail ends up at its own level and head at ratio * its own, at every x
    {
        const float ratio = 0.5f;                                        // incoming track 6 dB quieter than the outgoing one
        Crossfader x; x.reset(1); auto a = ramp(2000, 1, 0.3f); x.capture(a.data(), 2000); x.arm(2000, Crossfader::EqualPower, ratio);
        double worstT = 0, worstH = 0;
        for (size_t k = 0; k < 2000; ++k) {
            float gO, gI; x.gains(k, gO, gI); const double xx = ((double)k + 0.5) / 2000.0, G = std::pow((double)ratio, xx);
            float plainOut, plainIn; Crossfader r; r.reset(1); r.capture(a.data(), 1); r.arm(1, Crossfader::EqualPower); (void)plainOut; (void)plainIn;
            worstT = std::max(worstT, std::fabs(gO * G - std::cos(xx * 1.5707963267948966)));                           // tail: plain cos fade at its own level
            worstH = std::max(worstH, std::fabs(gI * G - std::sin(xx * 1.5707963267948966) * ratio));                   // head: sin fade, scaled by the ratio
        }
        CHECK(worstT < 1e-5 && worstH < 1e-5, "ratio 0.5: gain curves x global gain give each track its own level (errors %.1e / %.1e)", worstT, worstH);
        Crossfader y; y.reset(1); y.capture(a.data(), 10); y.arm(10, Crossfader::EqualPower, 0.0f); float g1, g2; y.gains(0, g1, g2);
        CHECK(g1 > 0.99f && g2 < 0.5f, "an invalid ratio (0) falls back to 1");
    }
    std::printf(fails ? "\n%d FAILED\n" : "\nall passed\n", fails);
    return fails ? 1 : 0;
}
