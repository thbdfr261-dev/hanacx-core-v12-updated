// Host integration test of the REAL native_engine.cpp (JNI layer + ring + SRC + downmix + DSP + limiter + OboeSink) against tests/fake_oboe.
// JNI is faked with a minimal function table. What this proves: wiring and signal path logic. What it cannot: AAudio/USB behaviour on a phone.
#include <chrono>
#include <cmath>
#include <cstdio>
#include <limits>
#include <thread>
#include <vector>
#include "../app/src/main/cpp/native_engine.cpp"
#include "hanacx/dsp/downmix.hpp"
using namespace hanacx;
static int fails = 0;
#define CHECK(c, ...) do { const bool ok_ = (c); std::printf("%s  ", ok_ ? "PASS" : "FAIL"); std::printf(__VA_ARGS__); std::printf("\n"); if (!ok_) ++fails; } while (0)
#define J(n) Java_com_hanacx_player_audio_NativeEngine_##n
static const double kPi = 3.14159265358979323846;

struct FArr { std::vector<float> f; std::vector<jint> i; };
static jsize fGetLen(JNIEnv*, jarray a) { auto* x = (FArr*)a; return (jsize)(x->f.empty() ? x->i.size() : x->f.size()); }
static void* fCrit(JNIEnv*, jarray a, jboolean*) { return ((FArr*)a)->f.data(); }
static void fRel(JNIEnv*, jarray, void*, jint) {}
static void fGetF(JNIEnv*, jfloatArray a, jsize s, jsize l, jfloat* b) { std::memcpy(b, ((FArr*)a)->f.data() + s, (size_t)l * 4); }
static jintArray fNewI(JNIEnv*, jsize n) { auto* a = new FArr; a->i.assign((size_t)n, 0); return (jintArray)a; }
static void fSetI(JNIEnv*, jintArray a, jsize s, jsize l, const jint* b) { std::memcpy(((FArr*)a)->i.data() + s, b, (size_t)l * 4); }
static jfloatArray fNewF(JNIEnv*, jsize n) { auto* a = new FArr; a->f.assign((size_t)n, 0.f); return (jfloatArray)a; }
static void fSetF(JNIEnv*, jfloatArray a, jsize s, jsize l, const jfloat* b) { std::memcpy(((FArr*)a)->f.data() + s, b, (size_t)l * 4); }
static JNINativeInterface_ tbl; static JNIEnv_ envObj; static JNIEnv* env = &envObj;
static std::vector<jint> info() { jintArray a = J(nInfo)(env, nullptr); auto v = ((FArr*)a)->i; delete (FArr*)a; return v; }
static void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
static std::vector<float> snapshot() { auto& d = oboe::fake::dev(); std::lock_guard<std::mutex> l(d.m); return d.out; }

struct Run { std::vector<float> out; size_t off = 0; std::vector<jint> inf; };
// Plays `in` (interleaved srcCh) through the engine, returns what reached the "DAC". Ring is pre-filled before un-pausing, EOS is signalled.
static Run play(int rate, int srcCh, bool bp, int intBits, const std::vector<float>& in, bool volumeCall = false, float vol = 1.f, bool callEos = true) {
    oboe::fake::dev().clear(); oboe::fake::dev().clearRates();
    Run r;
    if (!J(nOpen)(env, nullptr, rate, srcCh, 0, intBits, JNI_FALSE, bp ? JNI_TRUE : JNI_FALSE)) { std::printf("open failed\n"); return r; }
    if (volumeCall) J(nSetVolume)(env, nullptr, vol);
    FArr arr; arr.f = in; const int frames = (int)(in.size() / (size_t)srcCh);
    int off = 0; bool started = false; auto t0 = std::chrono::steady_clock::now();
    while (off < frames) {
        const int n = J(nWrite)(env, nullptr, (jfloatArray)&arr, off, frames - off);
        off += n;
        if (!n) { if (!started) { oboe::fake::dev().clear(); J(nSetPaused)(env, nullptr, JNI_FALSE); started = true; } sleepMs(1); }
        if (std::chrono::steady_clock::now() - t0 > std::chrono::seconds(20)) break;
    }
    if (!started) { oboe::fake::dev().clear(); J(nSetPaused)(env, nullptr, JNI_FALSE); }
    if (callEos) while (!J(nEndOfStream)(env, nullptr)) sleepMs(1);
    for (int i = 0; i < 4000 && J(nPlayedFrames)(env, nullptr) < frames - 4; ++i) sleepMs(1);
    sleepMs(150);                                              // let the limiter's lookahead drain through the post-EOS silence
    r.inf = info(); r.out = snapshot(); J(nSetPaused)(env, nullptr, JNI_TRUE);
    const int ch = (srcCh == 1) ? 1 : 2;
    while (r.off < r.out.size() / (size_t)ch && r.out[r.off * ch] == 0.0f && r.out[r.off * ch + ch - 1] == 0.0f) ++r.off;
    J(nClose)(env, nullptr);
    return r;
}
static std::vector<float> noise16(int frames, int ch, unsigned seed) {
    std::vector<float> v((size_t)frames * ch); unsigned s = seed;
    for (auto& x : v) { s = s * 1664525u + 1013904223u; x = (float)((int)(s >> 16) % 24000 - 12000) / 32768.0f; if (x == 0.0f) x = 1.0f / 32768.0f; }
    return v;
}
static std::vector<float> sine(int frames, int ch, double f, double fs, double amp) {
    std::vector<float> v((size_t)frames * ch); for (int i = 0; i < frames; ++i) for (int c = 0; c < ch; ++c) v[(size_t)i * ch + c] = (float)(amp * std::sin(2 * kPi * f * i / fs));
    return v;
}
static std::vector<float> flatParams(float limOn, float limCeil) {
    std::vector<float> a((size_t)dsp::layout::kCount, 0.0f); a[dsp::layout::kVersion] = 5.0f; a[dsp::layout::kLimOn] = limOn; a[dsp::layout::kLimCeilDb] = limCeil;
    for (int i = 0; i < dsp::kEqBands; ++i) { a[dsp::layout::kEqBase + i * dsp::layout::kEqStride + 2] = 1000.0f; a[dsp::layout::kEqBase + i * dsp::layout::kEqStride + 4] = 1.0f; }
    a[dsp::layout::kInGain] = 0; a[dsp::layout::kOutGain] = 0; a[dsp::layout::kXover1] = 200; a[dsp::layout::kXover2] = 3000;
    return a;
}

int main() {
    tbl.GetArrayLength = fGetLen; tbl.GetPrimitiveArrayCritical = fCrit; tbl.ReleasePrimitiveArrayCritical = fRel; tbl.GetFloatArrayRegion = fGetF;
    tbl.NewIntArray = fNewI; tbl.SetIntArrayRegion = fSetI; tbl.NewFloatArray = fNewF; tbl.SetFloatArrayRegion = fSetF; envObj.functions = &tbl;
    auto& dev = oboe::fake::dev();

    // 1) bit-perfect float: device is asked for the file's rate, samples reach the DAC unchanged
    { dev.nativeRate = 48000; const int N = 44100 / 2; auto in = noise16(N, 2, 1);
      auto r = play(44100, 2, true, 0, in); bool same = r.out.size() > (r.off + (size_t)N) * 2; size_t bad = 0;
      for (int k = 1500; same && k < N - 1500; ++k) if (r.out[(r.off + k) * 2] != in[2 * k] || r.out[(r.off + k) * 2 + 1] != in[2 * k + 1]) ++bad;
      CHECK(same && bad == 0, "bit-perfect float @44.1k: output == input, %zu mismatches", bad);
      CHECK(r.inf[0] == 44100 && r.inf[2] == 0 && r.inf[8] == 1 && r.inf[5] == 0, "bit-perfect info: rate %d, resampled %d, bitPerfect %d, limiter %d", r.inf[0], r.inf[2], r.inf[8], r.inf[5]);
      CHECK(r.inf[4] == 0, "no underruns (incl. the silence after end-of-stream): %d", r.inf[4]);
      CHECK(r.inf.size() >= 30 && r.inf[9] > 0 && r.inf[10] > 0,
        "Oboe callback telemetry is live: callbacks=%d callbackFrames=%d", r.inf.size() > 9 ? r.inf[9] : -1, r.inf.size() > 10 ? r.inf[10] : -1);
      CHECK(r.inf[27] > 0 && r.inf[28] > 0,
        "Oboe buffer telemetry: buffer=%d capacity=%d burst=%d", r.inf[26], r.inf[27], r.inf[28]);
      CHECK(r.inf.size() >= 37 && r.inf[32] == 1 && r.inf[30] >= 0 &&
            r.inf[33] == 2 && r.inf[35] == 44100 && r.inf[36] == 2,
        "hardware route telemetry: xrunSupported=%d xruns=%d lifecycle=%d rate=%d channels=%d",
        r.inf.size() > 32 ? r.inf[32] : -1, r.inf.size() > 30 ? r.inf[30] : -1,
        r.inf.size() > 33 ? r.inf[33] : -1, r.inf.size() > 35 ? r.inf[35] : -1,
        r.inf.size() > 36 ? r.inf[36] : -1); }

    // 1b) hardware XRun count is a separate Oboe metric, not the PCM ring underrun counter.
    { dev.xrunCount = 7; auto r = play(48000, 2, false, 0, sine(12000, 2, 440.0, 48000.0, 0.2f));
      CHECK(r.inf.size() >= 37 && r.inf[30] == 7 && r.inf[32] == 1,
        "Oboe hardware XRun count is exported separately: count=%d supported=%d",
        r.inf.size() > 30 ? r.inf[30] : -1, r.inf.size() > 32 ? r.inf[32] : -1);
      dev.xrunCount = 0; }
 
    // 2) bit-perfect 24-bit (I32 left-justified): a 16-bit source comes out exactly
    { const int N = 20000; auto in = noise16(N, 2, 2); auto r = play(48000, 2, true, 24, in); size_t bad = 0;
      for (int k = 1500; k < N - 1500 && r.out.size() > (r.off + (size_t)N) * 2; ++k) if (r.out[(r.off + k) * 2] != in[2 * k]) ++bad;
      CHECK(bad == 0 && r.inf[3] == 24, "bit-perfect I32/24-bit: exact (%zu mismatches), intBits=%d", bad, r.inf[3]); }

    // 3) non-bit-perfect: the engine asks for NO rate, learns the mixer rate, converts in-app and flushes the SRC tail at end of stream
    { dev.nativeRate = 48000; const int N = 44100 / 2; auto in = sine(N, 2, 1000.0, 44100.0, 0.5); auto r = play(44100, 2, false, 0, in);
      CHECK(!dev.rates.empty() && dev.rates.front() == 48000, "stream opened at the device rate (%d), not the file rate", dev.rates.empty() ? -1 : dev.rates.front());
      CHECK(r.inf[0] == 48000 && r.inf[2] == 1 && r.inf[8] == 0, "info: rate %d, resampled %d, bitPerfect %d", r.inf[0], r.inf[2], r.inf[8]);
      const int M = (int)((double)N * 48000.0 / 44100.0); double best = 1e9; int bd = 0;
      for (int d = 0; d < 48; ++d) { double e = 0, s = 0; for (int k = 3000; k < M - 300; ++k) { const size_t i = (r.off + (size_t)k + d) * 2; if (i + 1 >= r.out.size()) { e = 1e9; break; }
          const double ref = 0.5 * std::sin(2 * kPi * 1000.0 * k / 48000.0); e += (r.out[i] - ref) * (r.out[i] - ref); s += ref * ref; } if (e / s < best) { best = e / s; bd = d; } }
      std::printf("      alignment shift %d samples (limiter lookahead), error %.1f dB\n", bd, 10 * std::log10(best));
      CHECK(10 * std::log10(best) < -100, "in-app SRC 44.1k->48k through the whole engine: error < -100 dB");
      auto lastAudible = [](const Run& x) { size_t last = 0; for (size_t i = 0; i < x.out.size(); i += 2) if (std::fabs(x.out[i]) > 0.01f) last = i / 2; return last; };
      const size_t last = lastAudible(r);
      CHECK(last + 8 >= r.off + (size_t)M, "SRC tail flushed: last audible frame %zu, track ends at %zu", last, r.off + (size_t)M);
      auto nf = play(44100, 2, false, 0, in, false, 1.f, /*callEos=*/false); const size_t lastNf = lastAudible(nf);
      CHECK(lastNf + 40 < nf.off + (size_t)M, "control: WITHOUT end-of-stream the tail stays inside the SRC (last audible %zu vs %zu)", lastNf, nf.off + (size_t)M);
      CHECK(r.inf[4] == 0, "no underruns: %d", r.inf[4]); }

    // 3b) final non-bit-perfect PCM guard: NaN/Inf and out-of-range floats must never reach the device.
    { const int N = 12000; auto in = sine(N, 2, 997.0, 48000.0, 0.35f);
      in[2 * 1200] = std::numeric_limits<float>::quiet_NaN();
      in[2 * 1201 + 1] = std::numeric_limits<float>::infinity();
      in[2 * 1202] = -std::numeric_limits<float>::infinity();
      in[2 * 1203 + 1] = 8.0f;
      in[2 * 1204] = -8.0f;
      auto r = play(48000, 2, false, 0, in); size_t invalid = 0, clipped = 0;
      for (float x : r.out) { if (!std::isfinite(x)) ++invalid; if (std::isfinite(x) && (x < -1.00001f || x > 1.00001f)) ++clipped; }
      CHECK(!r.out.empty() && invalid == 0 && clipped == 0,
        "non-bit-perfect float output guard: samples=%zu non-finite=%zu out-of-range=%zu", r.out.size(), invalid, clipped); }

    // 4) 5.1 -> stereo downmix (LFE dropped, centre/rears at -3 dB, 1/(1+c) scaling)
    { dev.nativeRate = 48000; const int N = 20000; std::vector<float> in((size_t)N * 6); const float fl = .5f, fr = .25f, fc = .4f, lfe = .9f, bl = .2f, br = .1f;
      for (int i = 0; i < N; ++i) { float* x = &in[(size_t)i * 6]; x[0] = fl; x[1] = fr; x[2] = fc; x[3] = lfe; x[4] = bl; x[5] = br; }
      auto r = play(48000, 6, false, 0, in); const double c = 0.70710678, n = 1.0 / (1.0 + c), eL = (fl + c * (fc + bl)) * n, eR = (fr + c * (fc + br)) * n;
      const size_t i = (r.off + 12000) * 2;
      CHECK(r.inf[7] == 6 && i + 1 < r.out.size() && std::fabs(r.out[i] - eL) < 2e-3 && std::fabs(r.out[i + 1] - eR) < 2e-3, "5.1 downmix: L %.4f (want %.4f) R %.4f (want %.4f)", r.out[i], eL, r.out[i + 1], eR); }

    // 5) software volume: halves the level when the chain runs; refused (and samples untouched) in bit-perfect mode
    { dev.nativeRate = 48000; const int N = 30000; std::vector<float> in((size_t)N * 2, 0.6f);
      auto r = play(48000, 2, false, 0, in, true, 0.5f); const size_t i = (r.off + 20000) * 2;
      CHECK(i < r.out.size() && std::fabs(r.out[i] - 0.3f) < 2e-3, "volume 0.5: 0.6 -> %.4f", r.out[i]);
      auto b = play(48000, 2, true, 0, in, true, 0.5f); const size_t j = (b.off + 20000) * 2;
      CHECK(j < b.out.size() && b.out[j] == 0.6f, "bit-perfect ignores software volume (%.4f)", b.out[j]); }
    J(nSetVolume)(env, nullptr, 1.0f);

    // 6) limiter control through the DSP array: ceiling -6 dBFS holds; "off" parks at +12 dBFS (loud passes)
    { dev.nativeRate = 48000; const int N = 30000; auto in = sine(N, 2, 440.0, 48000.0, 0.95);
      auto p = flatParams(1.0f, -6.0f); FArr pa; pa.f = p; CHECK(J(nSetDsp)(env, nullptr, (jfloatArray)&pa) == JNI_TRUE, "setDsp accepts layout v2 (%d floats)", (int)dsp::layout::kCount);
      auto r = play(48000, 2, false, 0, in); float pk = 0; for (size_t k = 8000; k < r.out.size() && k < 2 * 24000; ++k) pk = std::max(pk, std::fabs(r.out[k]));
      CHECK(pk <= 0.5013f && pk > 0.45f, "limiter ceiling -6 dBFS: peak %.4f (<= 0.5012)", pk);
      pa.f = flatParams(0.0f, -6.0f); J(nSetDsp)(env, nullptr, (jfloatArray)&pa);
      auto q = play(48000, 2, false, 0, in); pk = 0; for (size_t k = 8000; k < q.out.size() && k < 2 * 24000; ++k) pk = std::max(pk, std::fabs(q.out[k]));
      CHECK(pk > 0.9f, "limiter off: loud signal passes (peak %.3f)", pk);
      std::vector<float> bad((size_t)dsp::layout::kCount, 0.f); bad[0] = 1.0f; pa.f = bad; CHECK(J(nSetDsp)(env, nullptr, (jfloatArray)&pa) == JNI_FALSE, "old layout v1 array is rejected"); }

    // 7) device refuses an int format -> float fallback is reported honestly
    { dev.refuseInt = true; auto r = play(48000, 2, false, 16, noise16(8000, 2, 3)); dev.refuseInt = false;
      CHECK(r.inf[3] == 0, "int format refused -> reports float (intBits %d)", r.inf[3]); }

    // 8) device loss is reported (not silently re-opened); a fresh nOpen recovers
    { dev.nativeRate = 48000; J(nOpen)(env, nullptr, 48000, 2, 0, 0, JNI_FALSE, JNI_FALSE);
      auto s = oboe::fake::last().lock(); const bool had = (bool)s; if (s) s->simulateDisconnect(); sleepMs(20);
      auto disconnected = info();
      CHECK(had && disconnected[6] == 1, "disconnect -> info[6] deviceLost = %d", disconnected[6]);
      CHECK(disconnected[19] == (int)oboe::Result::ErrorDisconnected &&
            disconnected[20] == (int)oboe::Result::ErrorDisconnected,
            "Oboe error callbacks retained before/after close: before=%d after=%d", disconnected[19], disconnected[20]);
      CHECK(J(nOpen)(env, nullptr, 48000, 2, 0, 0, JNI_FALSE, JNI_FALSE) == JNI_TRUE && info()[6] == 0, "reopen after loss: lost flag cleared"); J(nClose)(env, nullptr); }
    // Open failure remains observable even though no Engine/stream object was installed.
    { dev.failOpen = true;
      const bool opened = J(nOpen)(env, nullptr, 48000, 2, 0, 0, JNI_FALSE, JNI_FALSE) == JNI_TRUE;
      dev.failOpen = false;
      const auto failed = info();
      CHECK(!opened && failed[21] == (int)oboe::Result::ErrorUnavailable && failed[23] > 0,
        "Oboe open failure preserved: ok=%d result=%d failures=%d", (int)opened, failed[21], failed[23]); }
    // Start failure must be retained after the temporary Engine is discarded.
    { dev.failStart = true;
      const bool opened = J(nOpen)(env, nullptr, 48000, 2, 0, 0, JNI_FALSE, JNI_FALSE) == JNI_TRUE;
      dev.failStart = false;
      const auto failed = info();
      CHECK(!opened && failed[22] == (int)oboe::Result::ErrorUnavailable,
        "Oboe start failure preserved: opened=%d startResult=%d", (int)opened, failed[22]); }
    // Integer-format fallback is distinguishable from a clean Float32 open.
    { dev.refuseInt = true;
      const bool opened = J(nOpen)(env, nullptr, 48000, 2, 0, 16, JNI_FALSE, JNI_FALSE) == JNI_TRUE;
      dev.refuseInt = false;
      const auto fallback = info();
      CHECK(opened && fallback[3] == 0 && fallback[25] > 0,
        "format fallback preserved: opened=%d actualBits=%d fallbacks=%d", (int)opened, fallback[3], fallback[25]);
      J(nClose)(env, nullptr); }


    // 8) speed change with audio still buffered: the reported position / buffered time must follow the ratio each frame was written with
    { dev.nativeRate = 48000; dev.clear(); dev.clearRates();
      J(nSetSpeed)(env, nullptr, 1.0f);
      CHECK(J(nOpen)(env, nullptr, 44100, 2, 0, 0, JNI_FALSE, JNI_FALSE) == JNI_TRUE, "speed test: open 44.1 kHz on a 48 kHz mixer");
      auto feed = [&](int frames, float amp) { std::vector<float> in = sine(frames, 2, 440.0, 44100.0, amp); FArr a; a.f = in; int off = 0, guard = 0;
          while (off < frames && guard++ < 100000) { const int n = J(nWrite)(env, nullptr, (jfloatArray)&a, off, frames - off); off += n; if (!n) sleepMs(1); } return off; };
      CHECK(feed(22050, 0.2f) == 22050, "0.5 s of source written at 1.0x (stream paused, nothing played)");
      J(nSetSpeed)(env, nullptr, 2.0f);
      CHECK(feed(22050, 0.2f) == 22050, "another 0.5 s written after switching to 2.0x");
      const double buffered = (double)J(nBufferedFrames)(env, nullptr);
      CHECK(std::fabs(buffered - 44100.0) < 300.0, "buffered source frames across the speed change: %.0f (want 44100; one ratio for everything would say %.0f)", buffered, 36000.0 / (48000.0 / 88200.0));
      J(nSetPaused)(env, nullptr, JNI_FALSE);
      while (!J(nEndOfStream)(env, nullptr)) sleepMs(1);
      for (int i = 0; i < 4000 && J(nBufferedFrames)(env, nullptr) > 0; ++i) sleepMs(1);
      sleepMs(60);
      const double played = (double)J(nPlayedFrames)(env, nullptr);
      CHECK(std::fabs(played - 44100.0) < 300.0, "position after playing it all: %.0f source frames (want 44100; the old single-ratio mapping gave ~66000)", played);
      J(nSetPaused)(env, nullptr, JNI_TRUE);
      J(nFlush)(env, nullptr);
      CHECK(J(nPlayedFrames)(env, nullptr) == 0 && J(nBufferedFrames)(env, nullptr) == 0, "flush resets position and buffered time");
      J(nClose)(env, nullptr); J(nSetSpeed)(env, nullptr, 1.0f); }

    // 9) native crossfade (producer-side mix of the captured tail of track A with the head of track B), through the real JNI layer
    {
        struct XRes { std::vector<float> out; size_t off = 0; std::vector<jint> inf; int fade = -1, remAfterFinish = -1, remEnd = -1; bool refusedEarly = false; double played = 0; bool ok = false; };
        // Writes A (all but the last `cap` frames), captures its last `cap` frames, arms the fade (F frames), writes the plain part, then B's first `bFrames`.
        auto runX = [&](int rate, int ch, bool bp, const std::vector<float>& A, const std::vector<float>& B, int cap, int F, int bFrames, bool completeEarly) {
            XRes r; dev.clear(); dev.clearRates();
            if (!J(nOpen)(env, nullptr, rate, ch, 0, 0, JNI_FALSE, bp ? JNI_TRUE : JNI_FALSE)) return r;
            const int LA = (int)(A.size() / (size_t)ch); bool started = false;
            auto unpauseOnce = [&] { if (!started) { J(nSetPaused)(env, nullptr, JNI_FALSE); started = true; } };
            auto feed = [&](const std::vector<float>& v, int from, int to) { FArr a; a.f = v; int off = from, guard = 0;
                while (off < to && guard++ < 200000) { const int n = J(nWrite)(env, nullptr, (jfloatArray)&a, off, to - off); off += n; if (!n) { unpauseOnce(); sleepMs(1); } } };
            feed(A, 0, LA - cap);
            { FArr a; a.f = A; int off = LA - cap; while (off < LA) { const int n = J(nXfadeCapture)(env, nullptr, (jfloatArray)&a, off, LA - off); if (!n) break; off += n; } }
            r.fade = J(nXfadeFinish)(env, nullptr, F, 0);
            { FArr b; b.f = B; r.refusedEarly = (cap - F > 0) ? J(nWrite)(env, nullptr, (jfloatArray)&b, 0, 100) == 0 : true; }   // B must not overtake A's plain part
            for (int g2 = 0; !J(nXfadeFlushPlain)(env, nullptr) && g2 < 200000; ++g2) { unpauseOnce(); sleepMs(1); }
            r.remAfterFinish = J(nXfadeRemaining)(env, nullptr);
            feed(B, 0, bFrames);
            if (completeEarly) for (int g2 = 0; !J(nXfadeComplete)(env, nullptr) && g2 < 200000; ++g2) { unpauseOnce(); sleepMs(1); }
            r.remEnd = J(nXfadeRemaining)(env, nullptr);
            unpauseOnce();
            while (!J(nEndOfStream)(env, nullptr)) sleepMs(1);
            const int total = completeEarly ? LA : LA + bFrames - F;
            for (int i = 0; i < 6000 && J(nPlayedFrames)(env, nullptr) < total - 4; ++i) sleepMs(1);
            sleepMs(150);
            r.inf = info(); r.out = snapshot(); r.played = (double)J(nPlayedFrames)(env, nullptr); J(nSetPaused)(env, nullptr, JNI_TRUE);
            while (r.off < r.out.size() / (size_t)ch && r.out[r.off * ch] == 0.0f && r.out[r.off * ch + ch - 1] == 0.0f) ++r.off;
            J(nClose)(env, nullptr); r.ok = true; return r;
        };
        // what the output must be: A | A_tail*gOut + B_head*gIn | B rest   (bFrames < F: the incoming track ended inside the fade)
        auto expectX = [&](const std::vector<float>& A, const std::vector<float>& B, int ch, int F, int bFrames) {
            const int LA = (int)(A.size() / (size_t)ch); std::vector<float> e(A.begin(), A.begin() + (long)(LA - F) * ch);
            Crossfader cf; cf.reset(ch); cf.capture(A.data() + (size_t)(LA - F) * ch, (size_t)F); cf.arm((size_t)F, Crossfader::EqualPower);
            for (int k = 0; k < F; ++k) { float gO, gI; cf.gains((size_t)k, gO, gI);
                for (int c = 0; c < ch; ++c) e.push_back(A[(size_t)(LA - F + k) * ch + c] * gO + (k < bFrames ? B[(size_t)k * ch + c] * gI : 0.0f)); }
            for (int k = F; k < bFrames; ++k) for (int c = 0; c < ch; ++c) e.push_back(B[(size_t)k * ch + c]);
            return e;
        };

        // 9a) bit-perfect, 44.1 kHz stereo, 70000-frame tracks, 20000-frame fade out of a 24000-frame capture: output must equal the closed-form mix bit for bit
        { dev.nativeRate = 48000; const int LA = 70000, LB = 70000, CAP = 24000, F = 20000;
          auto A = noise16(LA, 2, 11), B = noise16(LB, 2, 22);
          auto r = runX(44100, 2, true, A, B, CAP, F, LB, false); auto exp = expectX(A, B, 2, F, LB);
          const size_t N = exp.size() / 2; double worst = 0; size_t bad = 0;
          if (r.out.size() >= (r.off + N) * 2) { for (size_t i = 800; i < N * 2; ++i) { const double d = std::fabs((double)r.out[r.off * 2 + i] - (double)exp[i]); worst = std::max(worst, d); if (d > 1e-6) ++bad; } } else bad = N;
          CHECK(r.ok && r.fade == F && r.refusedEarly && r.remAfterFinish == F && r.remEnd == 0, "crossfade: fade %d (want %d), nWrite(B) refused before the plain part, remaining %d -> %d", r.fade, F, r.remAfterFinish, r.remEnd);
          CHECK(bad == 0, "crossfade bit-perfect: A | tail*gOut + head*gIn | B is exact from frame 400 on (the first 8 ms are the engine's resume ramp), %zu frames (worst error %.2e)", N, worst);
          CHECK(std::fabs(r.played - (double)(LA + LB - F)) < 8 && r.inf[8] == 1, "crossfade length: %.0f frames played (want %d = A + B - fade), bit-perfect stayed on (%d)", r.played, LA + LB - F, r.inf[8]);
          CHECK(r.inf[4] == 0, "crossfade: no underruns (%d)", r.inf[4]); }

        // 9b) through the in-app SRC (44.1 kHz file on a 48 kHz mixer) + default DSP/limiter: no discontinuity at either end of the fade, position counts source frames
        { dev.nativeRate = 48000; const int LA = 40000, LB = 40000, CAP = 16000, F = 12000;
          auto A = sine(LA, 2, 1000.0, 44100.0, 0.4), B = sine(LB, 2, 1500.0, 44100.0, 0.4);
          auto r = runX(44100, 2, false, A, B, CAP, F, LB, false);
          double maxStep = 0; size_t last = r.out.size() / 2; while (last > r.off + 10 && std::fabs(r.out[(last - 1) * 2]) < 1e-5f) --last;
          for (size_t i = r.off + 1; i < last; ++i) maxStep = std::max(maxStep, (double)std::fabs(r.out[i * 2] - r.out[(i - 1) * 2]));
          CHECK(r.ok && r.inf[2] == 1 && r.fade == F, "SRC crossfade: resampled %d, fade %d", r.inf[2], r.fade);
          CHECK(maxStep < 0.15, "SRC crossfade: largest sample-to-sample step %.4f (a 1.5 kHz sine of 0.4 alone has 0.079; a hard A->B cut jumps by up to 0.8)", maxStep);
          CHECK(std::fabs(r.played - (double)(LA + LB - F)) < 300.0, "SRC crossfade: position %.0f source frames (want %d)", r.played, LA + LB - F);
          CHECK(r.inf[4] == 0, "SRC crossfade: no underruns (%d)", r.inf[4]); }

        // 9c) incoming track ends INSIDE the fade: nXfadeComplete plays the rest of the fade-out against silence
        { dev.nativeRate = 48000; const int LA = 30000, CAP = 12000, F = 9000, BF = 3500;
          auto A = noise16(LA, 2, 33), B = noise16(BF, 2, 44);
          auto r = runX(44100, 2, true, A, B, CAP, F, BF, true); auto exp = expectX(A, B, 2, F, BF);
          const size_t N = exp.size() / 2; size_t bad = 0;
          if (r.out.size() >= (r.off + N) * 2) { for (size_t i = 800; i < N * 2; ++i) if (std::fabs(r.out[r.off * 2 + i] - exp[i]) > 1e-6f) ++bad; } else bad = N;
          CHECK(r.ok && r.remEnd == 0 && bad == 0, "B shorter than the fade: remaining %d, output exact over %zu frames (%zu mismatches)", r.remEnd, N, bad); }

        // 9d) 5.1 files: mixed in the source domain, position counts source frames, nothing crashes (ASan/UBSan)
        { dev.nativeRate = 48000; const int LA = 30000, LB = 30000, CAP = 12000, F = 9000;
          auto A = noise16(LA, 6, 55), B = noise16(LB, 6, 66); for (auto& v : A) v *= 0.3f; for (auto& v : B) v *= 0.3f;
          auto r = runX(44100, 6, false, A, B, CAP, F, LB, false);
          CHECK(r.ok && r.fade == F && r.inf[7] == 6 && std::fabs(r.played - (double)(LA + LB - F)) < 300.0, "6-channel crossfade: fade %d, srcChannels %d, position %.0f (want %d)", r.fade, r.inf[7], r.played, LA + LB - F); }

        // 9e) a seek (nFlush) during the fade drops the tail: nothing of the old track leaks into what plays next
        { dev.nativeRate = 48000; dev.clear(); dev.clearRates();
          CHECK(J(nOpen)(env, nullptr, 44100, 2, 0, 0, JNI_FALSE, JNI_TRUE) == JNI_TRUE, "flush test: open (paused)");
          auto A = noise16(20000, 2, 77), B = noise16(20000, 2, 88); FArr a, b; a.f = A; b.f = B;
          int off = 0; while (off < 10000) off += J(nWrite)(env, nullptr, (jfloatArray)&a, off, 10000 - off);
          off = 10000; while (off < 20000) { const int n = J(nXfadeCapture)(env, nullptr, (jfloatArray)&a, off, 20000 - off); if (!n) break; off += n; }
          const int f = J(nXfadeFinish)(env, nullptr, 8000, 0); while (!J(nXfadeFlushPlain)(env, nullptr)) sleepMs(1);
          int bo = 0; while (bo < 5000) bo += J(nWrite)(env, nullptr, (jfloatArray)&b, bo, 5000 - bo);          // 5000 of the 8000 fade frames are in
          CHECK(f == 8000 && J(nXfadeRemaining)(env, nullptr) == 3000, "fade running: %d of %d frames left", J(nXfadeRemaining)(env, nullptr), f);
          J(nFlush)(env, nullptr);
          CHECK(J(nXfadeRemaining)(env, nullptr) == 0 && J(nBufferedFrames)(env, nullptr) == 0, "nFlush ends the fade (remaining %d) and empties the ring", J(nXfadeRemaining)(env, nullptr));
          std::vector<float> C((size_t)3000 * 2, 0.25f); FArr cc; cc.f = C; int co = 0; while (co < 3000) co += J(nWrite)(env, nullptr, (jfloatArray)&cc, co, 3000 - co);
          J(nSetPaused)(env, nullptr, JNI_FALSE); while (!J(nEndOfStream)(env, nullptr)) sleepMs(1);
          for (int i = 0; i < 3000 && J(nPlayedFrames)(env, nullptr) < 2996; ++i) sleepMs(1);
          sleepMs(100); auto out = snapshot(); J(nSetPaused)(env, nullptr, JNI_TRUE);
          size_t o = 0; while (o < out.size() / 2 && out[o * 2] == 0.0f && out[o * 2 + 1] == 0.0f) ++o;
          size_t bad = 0; for (size_t i = 800; i < 3000 * 2; ++i) if (o * 2 + i >= out.size() || out[o * 2 + i] != 0.25f) ++bad;     // skip the 8 ms resume ramp
          CHECK(bad == 0, "after the flush only the new audio plays (%zu mismatches in frames 400..3000)", bad);
          J(nClose)(env, nullptr); }

        // 9f) per-track ReplayGain during a fade: the engine holds the global gain, follows the ticks and settles on the next file's value
        { dev.nativeRate = 48000; dev.clear(); dev.clearRates();
          CHECK(J(nOpen)(env, nullptr, 44100, 2, 0, 0, JNI_FALSE, JNI_FALSE) == JNI_TRUE, "RG test: open");
          J(nSetReplayGain)(env, nullptr, 0.0f);
          std::vector<float> A((size_t)20000 * 2, 0.2f); FArr a; a.f = A;
          int off = 0; while (off < 10000) off += J(nWrite)(env, nullptr, (jfloatArray)&a, off, 10000 - off);
          off = 10000; while (off < 20000) { const int n = J(nXfadeCapture)(env, nullptr, (jfloatArray)&a, off, 20000 - off); if (!n) break; off += n; }
          J(nXfadeSetNextRg)(env, nullptr, -6.0f);
          CHECK(J(nXfadeRgTick)(env, nullptr, 0.5f) == JNI_FALSE, "RG tick without a fade does nothing");
          const int f = J(nXfadeFinish)(env, nullptr, 8000, 0); while (!J(nXfadeFlushPlain)(env, nullptr)) sleepMs(1);
          CHECK(f == 8000 && J(nXfadeRgTick)(env, nullptr, 0.5f) == JNI_TRUE, "fade with a different RG holds the gain (tick accepted)");
          J(nSetReplayGain)(env, nullptr, -6.0f);                        // the page switches tracks mid-fade: must not jump the held gain
          J(nXfadeCancel)(env, nullptr); J(nFlush)(env, nullptr);
          J(nXfadeRgEnd)(env, nullptr, JNI_TRUE);
          CHECK(J(nXfadeRgTick)(env, nullptr, 0.5f) == JNI_FALSE, "RgEnd releases the hold");
          std::vector<float> C((size_t)20000 * 2, 0.2f); FArr cc; cc.f = C; int co = 0; while (co < 20000) { const int n = J(nWrite)(env, nullptr, (jfloatArray)&cc, co, 20000 - co); co += n; if (!n) { J(nSetPaused)(env, nullptr, JNI_FALSE); sleepMs(1); } }
          J(nSetPaused)(env, nullptr, JNI_FALSE); while (!J(nEndOfStream)(env, nullptr)) sleepMs(1);
          for (int i = 0; i < 6000 && J(nPlayedFrames)(env, nullptr) < 19996; ++i) sleepMs(1);
          sleepMs(100); auto out = snapshot(); J(nSetPaused)(env, nullptr, JNI_TRUE);
          float pk = 0; for (size_t i = out.size() / 2; i < out.size(); ++i) {} 
          size_t mid = 0; while (mid < out.size() / 2 && out[mid * 2] == 0.0f) ++mid; mid += 15000;   // the global gain is smoothed (20 ms time constant): wait ~300 ms of audio
          pk = mid * 2 < out.size() ? out[mid * 2] : 0.0f;
          CHECK(std::fabs(pk - 0.2f * 0.5012f) < 0.004f, "after the fade the next file plays at its own ReplayGain: 0.2 -> %.4f (want %.4f)", pk, 0.2f * 0.5012f);
          J(nClose)(env, nullptr); }

        // 9g) crossfade across sample rates: A 44.1 kHz, B 48 kHz converted to the stream's 44.1 kHz by the engine
        { dev.nativeRate = 44100; dev.clear(); dev.clearRates();
          CHECK(J(nOpen)(env, nullptr, 44100, 2, 0, 0, JNI_FALSE, JNI_FALSE) == JNI_TRUE, "rate-change crossfade: open at 44.1 kHz");
          const int LA = 40000, CAP = 16000, F = 12000, LB = 48000;
          auto A = sine(LA, 2, 1000.0, 44100.0, 0.4), B = sine(LB, 2, 1500.0, 48000.0, 0.4); FArr a, b; a.f = A; b.f = B; bool started = false;
          auto go = [&] { if (!started) { J(nSetPaused)(env, nullptr, JNI_FALSE); started = true; } sleepMs(1); };
          int off = 0; while (off < LA - CAP) { const int n = J(nWrite)(env, nullptr, (jfloatArray)&a, off, LA - CAP - off); off += n; if (!n) go(); }
          off = LA - CAP; while (off < LA) { const int n = J(nXfadeCapture)(env, nullptr, (jfloatArray)&a, off, LA - off); if (n < 0) { go(); continue; } if (!n) break; off += n; }
          const int f = J(nXfadeFinish)(env, nullptr, F, 0); while (!J(nXfadeFlushPlain)(env, nullptr)) go();
          CHECK(J(nSetInputRate)(env, nullptr, 48000) == JNI_TRUE, "input rate 48000 accepted (stream stays at 44100)");
          off = 0; while (off < LB) { const int n = J(nWrite)(env, nullptr, (jfloatArray)&b, off, LB - off); off += n; if (!n) go(); }
          if (!started) go();
          while (!J(nEndOfStream)(env, nullptr)) sleepMs(1);
          const double want = LA + LB * 44100.0 / 48000.0 - F;
          for (int i = 0; i < 6000 && J(nPlayedFrames)(env, nullptr) < want - 150; ++i) sleepMs(1);
          sleepMs(150); auto out = snapshot(); const double played = (double)J(nPlayedFrames)(env, nullptr); J(nSetPaused)(env, nullptr, JNI_TRUE);
          size_t o = 0; while (o < out.size() / 2 && out[o * 2] == 0.0f) ++o;
          double maxStep = 0; for (size_t i = o + 400; i + 1 < o + (size_t)want - 100 && (i + 1) * 2 < out.size(); ++i) maxStep = std::max(maxStep, (double)std::fabs(out[(i + 1) * 2] - out[i * 2]));
          int zc = 0; const size_t z0 = o + (size_t)want - 22000, z1 = z0 + 20000; for (size_t i = z0; i < z1 && (i + 1) * 2 < out.size(); ++i) if ((out[i * 2] < 0) != (out[(i + 1) * 2] < 0)) ++zc;
          CHECK(f == F && std::fabs(played - want) < 150, "rate-change crossfade: %.0f frames played (want %.0f)", played, want);
          CHECK(maxStep < 0.15, "rate-change crossfade: largest sample step %.4f (no click at either end of the fade)", maxStep);
          CHECK(std::abs(zc - 1360) < 40, "B keeps its pitch after conversion: %d zero crossings in 20000 frames (1.5 kHz -> ~1360)", zc);
          CHECK(J(nSetInputRate)(env, nullptr, 44100) == JNI_TRUE, "input rate back to the stream rate turns the conversion off");
          J(nClose)(env, nullptr); }

        // 9h) REGRESSION (v11 bug): end of stream with input-rate conversion while the ring is FULL. The converted-but-unwritten frames must not
        // be dropped. Deterministic: the device stays paused until the ring is full, so a leftover is guaranteed to be pending at the EOS call.
        { dev.nativeRate = 44100; dev.clear(); dev.clearRates();
          CHECK(J(nOpen)(env, nullptr, 44100, 2, 0, 0, JNI_FALSE, JNI_FALSE) == JNI_TRUE, "EOS drain: open at 44.1 kHz");
          CHECK(J(nSetInputRate)(env, nullptr, 48000) == JNI_TRUE, "EOS drain: input rate 48000 accepted");
          const int LB = 80000;                                          // 48 kHz frames offered (more than the ~1 s ring can take while paused)
          auto B = sine(LB, 2, 1500.0, 48000.0, 0.4); FArr b; b.f = B;
          long consumed = 0; for (int guard = 0; guard < 100000 && consumed < LB; ++guard) { const int n = J(nWrite)(env, nullptr, (jfloatArray)&b, (int)consumed, (int)(LB - consumed)); if (!n) break; consumed += n; }
          CHECK(consumed > 0 && consumed < LB, "EOS drain: ring filled while paused (%ld of %d frames accepted)", consumed, LB);
          dev.clear(); J(nSetPaused)(env, nullptr, JNI_FALSE);          // the device starts draining only now
          for (int i = 0; i < 20000 && !J(nEndOfStream)(env, nullptr); ++i) sleepMs(1);
          const double wantFrames = (double)consumed * 44100.0 / 48000.0;
          for (int i = 0; i < 6000 && J(nPlayedFrames)(env, nullptr) < wantFrames - 4; ++i) sleepMs(1);
          sleepMs(100); const double got = (double)J(nPlayedFrames)(env, nullptr); J(nSetPaused)(env, nullptr, JNI_TRUE);
          CHECK(std::fabs(got - wantFrames) <= 4.0, "EOS drain: %.0f frames played, converted length of the accepted input is %.1f (v11 lost up to ~1000)", got, wantFrames);
          J(nClose)(env, nullptr); }

        // 9h) priming: a barely-filled ring must NOT be drained in partial callbacks (heard as chopped sound). The device stays silent,
        // counts no underrun and does not advance the position until ~80 ms are queued; then it plays the audio from its first frame.
        { dev.nativeRate = 48000; dev.clear(); dev.clearRates();
          CHECK(J(nOpen)(env, nullptr, 48000, 2, 0, 0, JNI_FALSE, JNI_FALSE) == JNI_TRUE, "prime test: open");
          std::vector<float> A((size_t)20000 * 2, 0.3f); FArr a; a.f = A;
          int off = 0; while (off < 300) off += J(nWrite)(env, nullptr, (jfloatArray)&a, off, 300 - off);      // 300 frames << prime threshold
          dev.clear(); J(nSetPaused)(env, nullptr, JNI_FALSE); sleepMs(120);
          auto o1 = snapshot(); size_t nz = 0; for (float x : o1) if (x != 0.0f) ++nz;
          CHECK(nz == 0 && J(nPlayedFrames)(env, nullptr) == 0 && info()[4] == 0, "starved ring: silence (%zu non-zero), position %ld, underruns %d", nz, (long)J(nPlayedFrames)(env, nullptr), info()[4]);
          while (off < 8000) off += J(nWrite)(env, nullptr, (jfloatArray)&a, off, 8000 - off);                 // now well above the threshold
          for (int i = 0; i < 2000 && J(nPlayedFrames)(env, nullptr) < 7000; ++i) sleepMs(1);
          CHECK(J(nPlayedFrames)(env, nullptr) >= 7000 && info()[4] == 0, "primed: playback starts and runs (%ld frames, underruns %d)", (long)J(nPlayedFrames)(env, nullptr), info()[4]);
          // A real underrun re-primes instead of stuttering: drain, then feed a trickle below the threshold -> still silent.
          for (int i = 0; i < 2000 && J(nBufferedFrames)(env, nullptr) > 0; ++i) sleepMs(1);
          sleepMs(30); const jint u = info()[4]; CHECK(u >= 1, "drained ring is counted as an underrun (%d)", u);
          dev.clear(); int off2 = 8000; while (off2 < 8200) off2 += J(nWrite)(env, nullptr, (jfloatArray)&a, off2, 8200 - off2); sleepMs(60);
          auto o2 = snapshot(); size_t nz2 = 0; for (float x : o2) if (x != 0.0f) ++nz2;
          CHECK(nz2 == 0, "after an underrun a trickle stays silent until re-primed (%zu non-zero samples)", nz2);
          J(nSetPaused)(env, nullptr, JNI_TRUE); J(nClose)(env, nullptr); }

    }
    std::printf(fails ? "\n%d FAILED\n" : "\nALL PASSED\n", fails);
    return fails ? 1 : 0;
}
