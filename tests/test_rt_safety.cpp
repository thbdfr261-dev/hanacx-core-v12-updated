// Real-time safety test of the REAL native_engine.cpp: the audio callback (render + limiter + dither + int conversion) must never allocate,
// free, take a lock or sleep. Linux/glibc only; built WITHOUT sanitizers (tests/rt_guard.hpp interposes malloc and pthread).
//   What this proves: no such call is reached on the code paths below, with the fake Oboe device thread marked real-time per callback.
//   What it cannot: paths these scenarios do not execute, and anything inside the real Oboe/AAudio library or the device driver.
// rt_guard.hpp MUST be the first include.
#include "rt_guard.hpp"
#include <chrono>
#include <cmath>
#include <cstdio>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>
#include "../app/src/main/cpp/native_engine.cpp"
using namespace hanacx;
static int fails = 0;
#define CHECK(c, ...) do { const bool ok_ = (c); std::printf("%s  ", ok_ ? "PASS" : "FAIL"); std::printf(__VA_ARGS__); std::printf("\n"); if (!ok_) ++fails; } while (0)
#define J(n) Java_com_hanacx_player_audio_NativeEngine_##n
static const double kPi = 3.14159265358979323846;

// ---- faked JNIEnv (same minimal table as test_engine.cpp) ---------------------------------------------------------------------------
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
static void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }

// ---- signals / parameters -------------------------------------------------------------------------------------------------------------
// Loud, busy programme: low tone + mid tone + noise bursts, peaks above the limiter ceiling so compressor, limiter and de-esser all work.
static std::vector<float> programme(int frames, int ch, double fs) {
    std::vector<float> v((size_t)frames * ch); unsigned s = 7;
    for (int i = 0; i < frames; ++i) {
        s = s * 1664525u + 1013904223u; const double nz = ((s >> 9) * (1.0 / 8388608.0) - 1.0), t = i / fs;
        const double burst = ((i / 4800) % 3 == 0) ? 0.25 * nz : 0.02 * nz;
        const double a = 0.55 * std::sin(2 * kPi * 80 * t) + 0.35 * std::sin(2 * kPi * 440 * t) + burst, b = 0.55 * std::sin(2 * kPi * 80 * t) + 0.3 * std::sin(2 * kPi * 523 * t) + burst;
        for (int c = 0; c < ch; ++c) v[(size_t)i * ch + c] = (float)std::max(-1.0, std::min(1.0, c == 0 ? a : (c == 1 ? b : 0.3 * a)));
    }
    return v;
}
// Every DSP stage on. `v` shifts the values so consecutive publishes really change coefficients.
static std::vector<float> fullParams(int v) {
    using namespace dsp::layout; std::vector<float> a((size_t)kCount, 0.f); a[kVersion] = 5; a[kMaster] = 1; a[kInGain] = -1.0f + 0.2f * (v % 5); a[kOutGain] = 0.5f;
    a[kEqOn] = 1; a[kEqPreamp] = -2; a[kEqAuto] = (v % 2);
    for (int i = 0; i < dsp::kEqBands; ++i) { const int o = kEqBase + i * kEqStride; a[o] = (i < 24) ? 1.f : 0.f; a[o + 1] = (float)(1 + (i + v) % 3);
        a[o + 2] = 40.0f * std::pow(1.2f, (float)i) * (1.0f + 0.03f * (v % 4)); a[o + 3] = (float)(((i * 7 + v) % 13) - 6) * 0.8f; a[o + 4] = 0.7f + (i % 5) * 0.4f; }
    a[kMbcOn] = 1; a[kXover1] = 180 + 20 * (v % 3); a[kXover2] = 3200;
    for (int i = 0; i < 3; ++i) { const int o = kMbcBase + i * kMbcStride; a[o] = -30; a[o + 1] = 3; a[o + 2] = 10; a[o + 3] = 120; a[o + 4] = 6; a[o + 5] = 1; }
    a[kStereoOn] = 1; a[kWidth] = 1.2f + 0.1f * (v % 5); a[kBassMonoHz] = 110;
    a[kCfOn] = (v % 3 == 0); a[kCfLevelDb] = -6; a[kCfHz] = 700; a[kCfDelayUs] = 250;
    a[kLimOn] = 1; a[kLimCeilDb] = -3 - (v % 3);
    a[kDeEssOn] = 1; a[kDeEssThresh] = -30; a[kDeEssDepth] = 6; a[kDeEssHz] = 6500;
    a[kExOn] = 1; a[kExAmount] = 0.5f; a[kExHz] = 110; a[kExWarmth] = 0.4f;
    a[kGlueOn] = 1; a[kGlueAmount] = 50 + 5 * (v % 6); a[kGlueAttack] = 12; a[kGlueRelease] = 220; a[kGlueMix] = 0.9f; a[kGlueSc] = 60; a[kGlueMakeup] = 1;
    a[kVsOn] = 1; a[kVsDrive] = 0.5f; a[kVsWarmth] = 0.3f; a[kVsMix] = 0.8f; a[kVsLowHz] = 180; a[kVsHighHz] = 6000;
    a[kDbOn] = 1; a[kDbAmount] = 0.6f; a[kDbTimeMs] = 22 + (v % 8); a[kDbDepth] = 0.5f; a[kDbSpread] = 0.8f;
    return a;
}

// ---- harness ---------------------------------------------------------------------------------------------------------------------------
struct Outcome { unsigned long callbacks = 0, violations = 0, byKind[hanacx_rt::kKinds] = {}; };
// Plays `in` through the real engine while `churn(iter)` hammers the control API from this thread. Counts what the audio thread did.
static Outcome scenario(int rate, int srcCh, bool bp, int intBits, const std::vector<float>& in, const std::function<void(int)>& churn = nullptr, bool emptyRing = false) {
    auto& dev = oboe::fake::dev(); dev.clear(); dev.clearRates();
    hanacx_rt::reset(); const unsigned long cb0 = hanacx_rt::state().callbacks.load();
    Outcome o;
    if (!J(nOpen)(env, nullptr, rate, srcCh, 0, intBits, JNI_FALSE, bp ? JNI_TRUE : JNI_FALSE)) { std::printf("open failed\n"); return o; }
    FArr arr; arr.f = in; const int frames = (int)(in.size() / (size_t)srcCh); int off = 0, iter = 0; bool started = false;
    const auto t0 = std::chrono::steady_clock::now();
    if (emptyRing) { J(nSetPaused)(env, nullptr, JNI_FALSE); sleepMs(60); }              // starve the callback: underrun path, then feed
    while (off < frames) {
        const int n = J(nWrite)(env, nullptr, (jfloatArray)&arr, off, frames - off); off += n;
        if (!n) { if (!started) { J(nSetPaused)(env, nullptr, JNI_FALSE); started = true; } sleepMs(1); }
        if (started && churn) churn(iter++);
        if (std::chrono::steady_clock::now() - t0 > std::chrono::seconds(20)) break;
    }
    if (!started) J(nSetPaused)(env, nullptr, JNI_FALSE);
    int guard = 0; while (!J(nEndOfStream)(env, nullptr) && ++guard < 5000) sleepMs(1);
    for (int i = 0; i < 4000 && J(nPlayedFrames)(env, nullptr) < frames - 4; ++i) sleepMs(1);
    sleepMs(100);
    J(nSetPaused)(env, nullptr, JNI_TRUE); sleepMs(20);                                  // pause ramp-down runs on the audio thread too
    J(nClose)(env, nullptr);
    o.callbacks = hanacx_rt::state().callbacks.load() - cb0;
    for (int k = 0; k < hanacx_rt::kKinds; ++k) { o.byKind[k] = hanacx_rt::state().count[k].load(); o.violations += o.byKind[k]; }
    return o;
}
static void report(const char* name, const Outcome& o, unsigned long minCallbacks = 50) {
    char detail[256] = ""; size_t at = 0;
    for (int k = 0; k < hanacx_rt::kKinds; ++k) if (o.byKind[k]) at += (size_t)std::snprintf(detail + at, sizeof detail - at, " %s=%lu", hanacx_rt::kindName(k), o.byKind[k]);
    CHECK(o.callbacks >= minCallbacks && o.violations == 0, "%-44s %6lu audio callbacks, %lu real-time violations%s", name, o.callbacks, o.violations, detail);
}

int main() {
    tbl.GetArrayLength = fGetLen; tbl.GetPrimitiveArrayCritical = fCrit; tbl.ReleasePrimitiveArrayCritical = fRel; tbl.GetFloatArrayRegion = fGetF;
    tbl.NewIntArray = fNewI; tbl.SetIntArrayRegion = fSetI; tbl.NewFloatArray = fNewF; tbl.SetFloatArrayRegion = fSetF; envObj.functions = &tbl;

    // 0a) Oversized Oboe burst: the callback must not resize/allocate on the real-time thread.
    {
        OboeSink sink;
        OboeSink::Config cfg; cfg.rate = 48000; cfg.channels = 2;
        CHECK(sink.open(cfg, [](float* out, int frames, int ch) {
            std::fill(out, out + (size_t)frames * (size_t)ch, 0.25f);
        }), "oversized callback test: open fake Oboe stream");
        auto stream = oboe::fake::last().lock();
        std::vector<unsigned char> output((size_t)5000 * 2 * sizeof(float), 0x7f);
        hanacx_rt::reset();
        {
            hanacx_rt::Scope rt;
            if (stream) sink.onAudioReady(stream.get(), output.data(), 5000);
        }
        const bool silent = std::all_of(output.begin(), output.end(), [](unsigned char b) { return b == 0; });
        CHECK(stream && sink.oversizedCallbackCount() == 1 && silent && hanacx_rt::total() == 0,
              "oversized callback: no allocation, silence fallback, count=%llu violations=%lu",
              (unsigned long long)sink.oversizedCallbackCount(), hanacx_rt::total());
        sink.stop();
        hanacx_rt::reset();
    }

    // 0) The detector itself must work, or "0 violations" below means nothing. Each forbidden call, inside and outside a scope.
    {
        std::mutex m; static char* volatile sink = nullptr; static void* volatile gSink = nullptr;   // volatile: the compiler may otherwise elide paired allocations
        hanacx_rt::state().quiet = true; hanacx_rt::reset();
        { gSink = std::malloc(64); std::free(gSink); m.lock(); m.unlock(); usleep(10); sink = new char[16]; delete[] sink; }
        CHECK(hanacx_rt::total() == 0, "detector control: forbidden calls OUTSIDE a real-time scope are not counted (%lu)", hanacx_rt::total());
        { hanacx_rt::Scope rt; gSink = std::malloc(64); std::free(gSink); }
        CHECK(hanacx_rt::state().count[hanacx_rt::kMalloc] >= 1 && hanacx_rt::state().count[hanacx_rt::kFree] >= 1, "detector: malloc and free inside a scope are caught (%lu / %lu)", (unsigned long)hanacx_rt::state().count[hanacx_rt::kMalloc], (unsigned long)hanacx_rt::state().count[hanacx_rt::kFree]);
        hanacx_rt::reset(); { hanacx_rt::Scope rt; sink = new char[16]; delete[] sink; }
        CHECK(hanacx_rt::state().count[hanacx_rt::kMalloc] >= 1, "detector: operator new / delete (and so std::vector, std::function, make_shared) is caught");
        hanacx_rt::reset(); { hanacx_rt::Scope rt; std::vector<float> v; v.push_back(1.f); v.push_back(2.f); v.push_back(3.f); gSink = v.data(); }
        CHECK(hanacx_rt::total() >= 2, "detector: std::vector growth is caught (%lu)", hanacx_rt::total());
        hanacx_rt::reset(); { hanacx_rt::Scope rt; m.lock(); m.unlock(); }
        CHECK(hanacx_rt::state().count[hanacx_rt::kMutex] == 1, "detector: std::mutex::lock is caught (%lu)", (unsigned long)hanacx_rt::state().count[hanacx_rt::kMutex]);
        hanacx_rt::reset(); { hanacx_rt::Scope rt; if (m.try_lock()) m.unlock(); }
        CHECK(hanacx_rt::state().count[hanacx_rt::kMutex] == 0, "detector: try_lock is allowed (it never blocks)");
        hanacx_rt::reset(); { hanacx_rt::Scope rt; usleep(10); std::this_thread::sleep_for(std::chrono::microseconds(10)); }
        CHECK(hanacx_rt::state().count[hanacx_rt::kSleep] >= 2, "detector: usleep and std::this_thread::sleep_for are caught (%lu)", (unsigned long)hanacx_rt::state().count[hanacx_rt::kSleep]);
        // a violation hidden in a worker thread's callback is attributed to that thread only
        hanacx_rt::reset(); std::thread([] { hanacx_rt::Scope rt; gSink = std::malloc(8); std::free(gSink); }).join();
        CHECK(hanacx_rt::state().count[hanacx_rt::kMalloc] >= 1, "detector: works on a secondary thread");
        hanacx_rt::reset(); hanacx_rt::state().quiet = false;
    }

    const auto st44 = programme(44100 * 3, 2, 44100.0), st48 = programme(48000 * 3, 2, 48000.0), st96 = programme(96000 * 2, 2, 96000.0);
    auto& dev = oboe::fake::dev(); dev.nativeRate = 48000;

    // 1) bit-perfect paths: no DSP, no limiter; float and 24-bit integer stream
    report("bit-perfect float 44.1k", scenario(44100, 2, true, 0, st44));
    report("bit-perfect I32/24-bit 48k", scenario(48000, 2, true, 24, st48));
    report("bit-perfect I16 96k (hi-res file)", scenario(96000, 2, true, 16, st96));

    // 2) full chain: SRC 44.1k->48k + every DSP stage + limiter + dither (all three modes), integer output
    { FArr pa; pa.f = fullParams(0); J(nSetDsp)(env, nullptr, (jfloatArray)&pa);
      J(nSetDither)(env, nullptr, 2);
      report("full DSP chain + SRC 44.1k->48k, I16 deep-dither", scenario(44100, 2, false, 16, st44));
      J(nSetDither)(env, nullptr, 1);
      report("full DSP chain, native 48k, I32 light-dither", scenario(48000, 2, false, 24, st48));
      J(nSetDither)(env, nullptr, 0);
      report("full DSP chain, float output", scenario(48000, 2, false, 0, st48)); }

    // 3) other channel layouts
    { auto mono = programme(48000 * 2, 1, 48000.0); report("mono source", scenario(48000, 1, false, 0, mono));
      auto ch6 = programme(48000 * 2, 6, 48000.0); report("5.1 source (downmix)", scenario(48000, 6, false, 0, ch6)); }

    // 4) control-API churn from the UI thread WHILE the audio thread runs: parameter publishes, volume, ReplayGain, dither, pause, speed, seek, meters
    { auto churn = [&](int it) {
          FArr pa; pa.f = fullParams(it);
          switch (it % 11) {
              case 0: J(nSetDsp)(env, nullptr, (jfloatArray)&pa); break;
              case 1: J(nSetVolume)(env, nullptr, 0.5f + 0.05f * (it % 8)); break;
              case 2: J(nSetReplayGain)(env, nullptr, -6.0f + (it % 5)); break;
              case 3: J(nSetDither)(env, nullptr, it % 3); break;
              case 4: { jfloatArray m = J(nDspMeters)(env, nullptr); delete (FArr*)m; break; }
              case 5: { jfloatArray sp = J(nSpectrum)(env, nullptr); if (sp) delete (FArr*)sp; break; }
              case 6: J(nSetDsp)(env, nullptr, (jfloatArray)&pa); J(nResetLoudness)(env, nullptr); break;
              case 7: J(nSetSpeed)(env, nullptr, 0.9f + 0.05f * (it % 5)); break;
              case 8: J(nSetPaused)(env, nullptr, JNI_TRUE); sleepMs(2); J(nSetPaused)(env, nullptr, JNI_FALSE); break;
              case 9: if (it % 33 == 9) J(nFlush)(env, nullptr); break;                // seek: audio thread executes the flush
              default: (void)J(nBufferedFrames)(env, nullptr); (void)J(nPlayedFrames)(env, nullptr); { jintArray i = J(nInfo)(env, nullptr); delete (FArr*)i; } break;
          }
      };
      auto long48 = programme(48000 * 6, 2, 48000.0), long44 = programme(44100 * 6, 2, 44100.0);
      report("control churn, 48k native, float", scenario(48000, 2, false, 0, long48, churn), 200);
      report("control churn, 44.1k->48k SRC, I16", scenario(44100, 2, false, 16, long44, churn), 200);
      J(nSetSpeed)(env, nullptr, 1.0f); J(nSetVolume)(env, nullptr, 1.0f); J(nSetReplayGain)(env, nullptr, 0.0f); }

    // 5) underrun (empty ring) and end-of-stream silence
    report("underrun: callbacks start before any data", scenario(48000, 2, false, 0, st48, nullptr, /*emptyRing=*/true));

    std::printf(fails ? "\n%d FAILED\n" : "\nALL PASSED\n", fails);
    return fails ? 1 : 0;
}
