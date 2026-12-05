// HANAC-X — JNI bridge: Kotlin decoder -> SpscRing -> OboeSink (-> optional limiter/dither) -> device.
// Chain: [downmix >2ch] -> [in-app SRC when the device mixer runs another rate] -> ring -> hanacx::dsp::DspChain (EQ / multiband comp /
//        stereo / crossfeed / software volume; OFF in bit-perfect) -> pause ramp -> limiter -> dither -> device.
// One engine per process. All JNI entry points are called from non-audio threads; the audio callback touches only
// atomics and the lock-free ring.  Host-tested against tests/fake_oboe (tests/test_engine.cpp); still UNTESTED on a device (needs NDK + Oboe).
#include <jni.h>
#include <android/log.h>
#include <algorithm>
#include <atomic>
#include <time.h>
#include <cmath>
#include <cstring>
#include <memory>
#include <limits>
#include <mutex>
#include <vector>
#include "hanacx/crossfade.hpp"
#include "hanacx/dsp/chain.hpp"
#include "hanacx/dsp/downmix.hpp"
#include "hanacx/oboe_sink.hpp"
#include "hanacx/spectrum.hpp"
#include "hanacx/position_map.hpp"
#include "hanacx/resampling_writer.hpp"
#include "hanacx/spsc_ring.hpp"

#define TAG "HanacNative"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)

namespace {

struct Engine {
    hanacx::OboeSink sink;
    hanacx::SpscRing ring;
    hanacx::dsp::DspChain dsp;           // audio thread owns process(); control thread only publish()/requestLoudnessReset()
    hanacx::ResamplingWriter rsw;        // producer-side Kaiser-sinc SRC, used when the device cannot run the file's rate
    bool useRs = false;
    double rsRatio = 1.0;                // device rate / source rate (frames reported to Kotlin are source-rate frames)
    bool dspAllowed = false;             // false in bit-perfect mode: samples must stay untouched
    std::atomic<bool> paused{true};
    std::atomic<int64_t> played{0};      // frames handed to the device since the last flush (incl. fade-out tail)
    std::atomic<uint32_t> underruns{0};
    std::atomic<int> intBits{0};
    std::atomic<bool> eos{false};        // producer says the stream is over: the silence that follows is not an underrun
    std::atomic<bool> lost{false};       // device went away (USB DAC unplugged / route change); control side must reopen
    static constexpr int kDmxChunk = 1024;
    std::vector<float> dmx;              // downmix scratch (producer thread only)
    static constexpr int kMixChunk = 1024;
    hanacx::Crossfader xf;               // crossfade: captured tail of the outgoing track + fade state (producer thread only)
    std::vector<float> xmix;             // crossfade scratch, kMixChunk * srcCh floats (producer thread only)
    // Input conversion: the stream runs at the FIRST file's rate (reqRate); a following file with another rate is converted to it here
    // (Kaiser-sinc, before crossfade / downmix / SRC / DSP), so gapless and crossfade work across sample rates. Producer thread only.
    static constexpr int kInChunk = 1024;
    hanacx::dsp::Resampler inRs; bool inConv = false; int inRate = 0;
    std::vector<float> inPend; size_t inOff = 0, inN = 0;     // converted frames the ring has not taken yet
    std::vector<float> inZeros;                               // kInChunk * srcCh zeros: feeds inRs its own latency at end of stream
    int inTailLeft = -1;                                      // -1 = not finished, >0 = zero frames still to feed inRs, 0 = tail flushed
    int reqRate = 0, channels = 2, srcCh = 2;
    bool resampled = false, limiter = false, bitPerfect = false;
    // Audio-thread only: avoid draining a nearly empty ring while the decoder is still producing PCM.
    // Re-prime after an underrun or a flush (seek) instead of emitting repeated partial callbacks.
    bool primed = false;
    size_t primeFrames = 4096;
    float gain = 0.0f;                   // audio-thread only: pause/resume ramp (~8 ms), exactly 1.0 when idle -> bit-exact
    float step = 0.01f;
    uint32_t epoch = 0;
    bool isOpen = false;
    bool oboeConverts = false;
    int devRate = 48000;                 // rate the callback runs at
    float speed = 1.0f;                  // 0.5 .. 2.0, applied by the producer thread (nWrite) so it never races the resampler
    std::atomic<float> pendingSpeed{0.0f};
    hanacx::PositionMap pos;             // ring index -> source frames, keeps the position exact across speed changes (guarded by gm)
    hanacx::dsp::SmoothValue rg;         // ReplayGain (pre-DSP), audio thread only
    std::atomic<float> rgTarget{1.0f};
    bool rgHold = false;                 // a crossfade moves the ReplayGain from rgA to rgB (dB) itself; nSetReplayGain only stores while held (guarded by gm)
    float rgA = 0.0f, rgB = 0.0f;
    static constexpr int kVisFrames = 512;
    float visBuf[kVisFrames * 2] = {};   // newest 512 stereo frames for the UI visualizer (seqlock)
    std::atomic<uint32_t> visSeq{0};

    void captureVis(const float* pcm, int frames, int ch) {
        if (frames <= 0) return;
        const int take = std::min(frames, kVisFrames);
        const float* src = pcm + (size_t)(frames - take) * ch;
        visSeq.fetch_add(1, std::memory_order_acq_rel);
        if (take < kVisFrames) std::memmove(visBuf, visBuf + (size_t)take * 2, (size_t)(kVisFrames - take) * 2 * sizeof(float));
        float* dst = visBuf + (size_t)(kVisFrames - take) * 2;
        for (int f = 0; f < take; ++f) { dst[2 * f] = src[(size_t)f * ch]; dst[2 * f + 1] = ch > 1 ? src[(size_t)f * ch + 1] : dst[2 * f]; }
        visSeq.fetch_add(1, std::memory_order_release);
    }

    void render(float* out, int frames, int ch) {
        if (ring.serviceFlush()) { played.store(0, std::memory_order_relaxed); if (dspAllowed) dsp.reset(); primed = false; }
        const float target = paused.load(std::memory_order_relaxed) ? 0.0f : 1.0f;
        if (target == 0.0f && gain == 0.0f) { std::memset(out, 0, sizeof(float) * (size_t)frames * ch); return; }
        if (!primed) {
            if (ring.readAvailable() < primeFrames && !eos.load(std::memory_order_relaxed)) {
                std::memset(out, 0, sizeof(float) * (size_t)frames * ch);
                return; // wait for a contiguous lead; do not advance the playback clock
            }
            primed = true;
        }
        const size_t n = ring.read(out, (size_t)frames);
        if (n < (size_t)frames) {
            std::memset(out + n * ch, 0, sizeof(float) * ((size_t)frames - n) * ch);
            if (!eos.load(std::memory_order_relaxed)) { underruns.fetch_add(1, std::memory_order_relaxed); primed = false; }
        }
        played.fetch_add((int64_t)n, std::memory_order_relaxed);
        if (dspAllowed) {
            hanacx::dsp::DenormalGuard dg;
            rg.set(rgTarget.load(std::memory_order_relaxed));
            if (!rg.settled() || rg.value() != 1.0f)
                for (int f = 0; f < frames; ++f) { const float g2 = rg.next(); for (int c = 0; c < ch; ++c) out[(size_t)f * ch + c] *= g2; }
            dsp.process(out, frames);
        }
        if (gain != 1.0f || target != 1.0f) {
            for (int f = 0; f < frames; ++f) {
                if (gain < target) gain = std::min(target, gain + step);
                else if (gain > target) gain = std::max(target, gain - step);
                for (int c = 0; c < ch; ++c) out[(size_t)f * ch + c] *= gain;
            }
        }
        captureVis(out, frames, ch);
    }
};

Engine* g = nullptr;
std::mutex gm;
hanacx::OboeSink::DiagnosticsSnapshot gLastOboeDiagnostics;
void saveOboeDiagnostics(const Engine* e) {
    if (e) gLastOboeDiagnostics = e->sink.diagnostics();
}
hanacx::dsp::DspParams gDspParams;   // last parameters from Kotlin; re-applied to every new engine (one engine per track/open) - guarded by gm
bool gHaveDsp = false;
int gDither = 0;
float gReplayGainDb = 0.0f;   // remembered across tracks
float gNextRgDb = std::nanf(""); // ReplayGain of the queued next file (NaN = unknown), consumed by nXfadeFinish - guarded by gm
float gSpeed = 1.0f;
float gVolume = 1.0f;   // software volume (non-bit-perfect only), remembered across tracks
// gm serialises open/close vs. the other JNI calls (never taken on the audio thread)

bool openStream(Engine& e, int rate, int channels, int deviceId, int intBits, bool exclusive, bool bitPerfect, bool allowResample) {
    hanacx::OboeSink::Config c;
    c.rate = rate; c.channels = channels; c.deviceId = deviceId == 0 ? oboe::kUnspecified : deviceId;
    c.intBits = intBits; c.exclusive = exclusive;
    c.limiter = !bitPerfect; c.dither = !bitPerfect; c.allowResample = allowResample; c.ditherMode = gDither;
    e.limiter = c.limiter;
    return e.sink.open(c, [&e](float* out, int frames, int ch) { e.render(out, frames, ch); });
}

// PRODUCER THREAD ONLY (called from nWrite): reconfigures the SRC for a new playback speed without closing the stream.
void applySpeed(Engine* e) {
    const float s = e->pendingSpeed.exchange(0.0f);
    if (s <= 0.0f || e->bitPerfect || e->oboeConverts || std::fabs(s - e->speed) < 1e-4f) return;
    if (e->useRs && !e->rsw.drainPending()) {                       // converted audio still waiting for ring space: retry on the next write, never drop it
        float z = 0.0f; e->pendingSpeed.compare_exchange_strong(z, s);
        return;
    }
    std::lock_guard<std::mutex> lk(gm);
    const double effSrc = (double)e->reqRate * (double)s;
    const double newRatio = std::fabs(effSrc - (double)e->devRate) < 1.0 ? 1.0 : (double)e->devRate / effSrc;
    if (newRatio == 1.0) { e->useRs = false; }
    else if (!e->rsw.prepare(effSrc, (double)e->devRate, e->channels, &e->ring)) return;
    else { e->useRs = true; e->resampled = true; }
    // Everything already in the ring keeps the old ratio; the new one starts at the current write index.
    e->pos.changeRatio(e->ring.writeIndex(), newRatio, e->ring.readIndex());
    e->rsRatio = newRatio; e->speed = s;
}

// PRODUCER THREAD ONLY: pushes up to `frames` SOURCE frames (srcCh interleaved) through [downmix] -> [SRC] -> ring. Returns frames accepted.
// A partial accept of a downmixed chunk is re-downmixed on the next call (idempotent).
size_t pushFrames(Engine* e, const float* src, size_t frames) {
    if (e->srcCh == e->channels) return e->useRs ? e->rsw.write(src, frames) : e->ring.write(src, frames);
    const size_t take = std::min<size_t>(frames, (size_t)Engine::kDmxChunk);
    hanacx::dsp::downmixToStereo(src, e->srcCh, take, e->dmx.data());
    return e->useRs ? e->rsw.write(e->dmx.data(), take) : e->ring.write(e->dmx.data(), take);
}

// PRODUCER THREAD ONLY: frames already in the engine's rate domain (reqRate): crossfade blend while a fade runs, else straight to downmix/SRC/ring.
size_t writeMixed(Engine* e, const float* src, size_t frames) {
    if (e->xf.fading()) {
        // The ring may take less than offered; the fade only advances by what it took, the rest is re-mixed on the next call.
        const size_t take = std::min<size_t>({frames, e->xf.remaining(), (size_t)Engine::kMixChunk});
        e->xf.peekMix(src, take, e->xmix.data());
        const size_t n = pushFrames(e, e->xmix.data(), take);
        e->xf.consume(n);
        return n;
    }
    return pushFrames(e, src, frames);
}
// Drains converted-but-unwritten frames. True when nothing is pending.
bool drainIn(Engine* e) {
    while (e->inOff < e->inN) {
        const size_t n = writeMixed(e, &e->inPend[e->inOff * (size_t)e->srcCh], e->inN - e->inOff);
        if (!n) return false;
        e->inOff += n;
    }
    return true;
}
// PRODUCER THREAD ONLY: frames at the CURRENT FILE's rate. Same contract as ring.write: returns input frames consumed (0 = busy, retry).
size_t writeIn(Engine* e, const float* src, size_t frames) {
    if (!e->inConv) return writeMixed(e, src, frames);
    if (!drainIn(e)) return 0;
    e->inTailLeft = -1;                                           // new material after an end of stream: the flushed tail is no longer the end
    const size_t take = std::min<size_t>(frames, (size_t)Engine::kInChunk);
    e->inN = (size_t)e->inRs.process(src, (int)take, e->inPend.data()); e->inOff = 0;
    drainIn(e);                                                   // leftovers (ring nearly full) go out on the next call
    return take;
}

// PRODUCER THREAD ONLY, end of the LAST track with input conversion on: pushes every converted frame that the ring has not taken yet, then feeds
// the input SRC its own latency in zeros so the last ~half-kernel of the file is emitted instead of staying inside the filter. True when done
// (call repeatedly, sleeping in between, while it returns false). Idempotent; nFlush / nSetInputRate / new writes re-arm it.
bool finishIn(Engine* e) {
    if (!e->inConv) return true;
    if (!drainIn(e)) return false;
    if (e->inTailLeft == 0) return true;
    if (e->inTailLeft < 0) e->inTailLeft = e->inRs.latencyFrames() + 2;
    while (e->inTailLeft > 0) {
        const int n = std::min(e->inTailLeft, Engine::kInChunk);
        e->inN = (size_t)e->inRs.process(e->inZeros.data(), n, e->inPend.data()); e->inOff = 0;
        e->inTailLeft -= n;
        if (!drainIn(e)) return false;                            // ring full: the remaining zeros are fed on the next call
    }
    return drainIn(e);
}

}  // namespace

extern "C" {

// -> true when a stream is open (it runs silent until nSetPaused(false)). nInfo() tells what the device really gave us.
// srcChannels 1..8 (2 = stereo, 1 = mono, >2 is downmixed to stereo). bitPerfect=true asks for the rate itself (the mixer was switched to it by
// BitPerfectRouter); bitPerfect=false opens at the device's own mixer rate and converts here, so nothing is resampled behind our back.
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeEngine_nOpen(
        JNIEnv*, jobject, jint rate, jint srcChannels, jint deviceId, jint intBits, jboolean exclusive, jboolean bitPerfect) {
    std::lock_guard<std::mutex> lk(gm);
    if (g) { saveOboeDiagnostics(g); g->sink.stop(); delete g; g = nullptr; }
    gLastOboeDiagnostics = {};
    if (rate <= 0 || !hanacx::dsp::downmixSupported(srcChannels)) {
        gLastOboeDiagnostics.openResult = -10001; // HANACX_INVALID_STREAM_CONFIG
        gLastOboeDiagnostics.openFailures = 1;
        return JNI_FALSE;
    }
    const int channels = hanacx::dsp::downmixOutChannels(srcChannels);
    bool bp = bitPerfect == JNI_TRUE && srcChannels <= 2;          // a downmix changes samples: never "bit-perfect"
    auto* e = new Engine();
    e->sink.resetDiagnostics();
    e->reqRate = rate; e->channels = channels; e->srcCh = srcChannels;
    e->dmx.assign((size_t)Engine::kDmxChunk * channels, 0.0f);
    e->xmix.assign((size_t)Engine::kMixChunk * (size_t)srcChannels, 0.0f); e->xf.reset(srcChannels);
    e->sink.setLostHandler([e] { e->lost.store(true, std::memory_order_release); });

    // 1) open. Bit-perfect: ask for the file's rate. Otherwise: rate 0 = the device's native mixer rate (no framework resampling).
    bool ok = openStream(*e, bp ? rate : 0, channels, deviceId, intBits, exclusive, bp, /*allowResample=*/false);
    int devRate = ok ? e->sink.actualRate() : 0;
    if (ok && devRate <= 0) ok = false;

    // 2) bit-perfect that did not stick -> normal path; then in-app SRC when the device rate differs from the (speed-scaled) file rate
    bool useRs = false, oboeConverts = false;
    if (ok && bp && devRate != rate) {
        e->sink.stop(); bp = false;
        ok = openStream(*e, 0, channels, deviceId, intBits, exclusive, bp, false);
        devRate = ok ? e->sink.actualRate() : 0;
        if (ok && devRate <= 0) ok = false;
    }
    const float spd = bp ? 1.0f : gSpeed;
    const double effSrc = (double)rate * (double)spd;
    if (ok && std::fabs(effSrc - (double)devRate) >= 1.0) {
        e->ring.allocate((size_t)std::max(devRate, 8000), channels);
        if (e->rsw.prepare(effSrc, (double)devRate, channels, &e->ring)) {
            useRs = true;
            LOGI("in-app SRC %.1f -> %d Hz (file %d Hz, speed %.2f)", effSrc, devRate, rate, (double)spd);
        } else if (devRate != rate) {
            LOGW("in-app SRC refused %d -> %d Hz: reopening with Oboe resampler", rate, devRate);
            e->sink.stop();
            ok = openStream(*e, rate, channels, deviceId, intBits, exclusive, bp, /*allowResample=*/true);
            oboeConverts = ok;
        }
    }
    if (!ok) { saveOboeDiagnostics(e); delete e; return JNI_FALSE; }
    if (!useRs) e->ring.allocate((size_t)(oboeConverts ? rate : std::max(devRate, 8000)), channels);
    const int dspRate = oboeConverts ? rate : devRate;
    e->devRate = devRate; e->oboeConverts = oboeConverts;
    e->speed = (useRs || std::fabs(effSrc - (double)devRate) < 1.0) ? spd : 1.0f;
    e->useRs = useRs; e->resampled = useRs || oboeConverts; e->rsRatio = useRs ? (double)devRate / effSrc : 1.0;
    e->pos.reset(0, e->rsRatio);
    e->step = 1.0f / (0.008f * (float)std::max(8000, e->sink.actualRate()));
    e->primeFrames = std::min<size_t>(e->ring.capacityFrames() / 2, (size_t)std::max(2048, (int)((int64_t)std::max(8000, e->sink.actualRate()) * 8 / 100))); // nominal ~80 ms
    e->bitPerfect = bp; e->dspAllowed = !bp;
    e->rg.prepare((double)dspRate, 20.0);
    e->rgTarget.store((float)hanacx::dsp::dbToLin(bp ? 0.0 : (double)gReplayGainDb));
    e->rg.snap(e->rgTarget.load());
    e->dsp.prepare((double)dspRate, channels);                     // callback rate: device rate with in-app SRC, else the file rate
    e->dsp.setVolume(gVolume, /*immediate=*/true);
    if (gHaveDsp) { e->dsp.publish(gDspParams); e->sink.setLimiter(gDspParams.limiterOn, gDspParams.limiterCeilingDb); }
    e->intBits.store(intBits);
    if (!e->sink.start()) { saveOboeDiagnostics(e); e->sink.stop(); delete e; return JNI_FALSE; }
    e->isOpen = true;
    g = e;
    LOGI("open file=%d Hz/%dch actual=%d excl=%d resampled=%d bitPerfect=%d limiter=%d dsp=%d", rate, srcChannels, e->sink.actualRate(),
         (int)e->sink.actualExclusive(), (int)e->resampled, (int)e->bitPerfect, (int)e->limiter, (int)e->dspAllowed);
    return JNI_TRUE;
}

JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeEngine_nClose(JNIEnv*, jobject) {
    std::lock_guard<std::mutex> lk(gm);
    if (g) { saveOboeDiagnostics(g); g->sink.stop(); delete g; g = nullptr; }
}

JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeEngine_nSetPaused(JNIEnv*, jobject, jboolean p) {
    std::lock_guard<std::mutex> lk(gm);
    if (g) g->paused.store(p == JNI_TRUE, std::memory_order_relaxed);
}

// Producer side (decoder thread only; it is also the only thread that calls nOpen/nClose while it runs).
// Writes up to `frames` SOURCE frames (srcChannels interleaved) starting at `offsetFrames` of arr; >2 channels are downmixed here.
// Returns source frames accepted (0 = ring full or flush pending: caller sleeps and retries).
JNIEXPORT jint JNICALL Java_com_hanacx_player_audio_NativeEngine_nWrite(JNIEnv* env, jobject, jfloatArray arr, jint offsetFrames, jint frames) {
    Engine* e = g;                                                 // Kotlin guarantees no nClose while its decoder thread runs
    if (!e || frames <= 0 || offsetFrames < 0) return 0;
    if (e->xf.armed() && e->xf.plainLeft() > 0) return 0;         // the outgoing track's plain part must reach the ring first (nXfadeFlushPlain)
    if (e->pendingSpeed.load(std::memory_order_relaxed) > 0.0f) applySpeed(e);
    jfloat* p = (jfloat*)env->GetPrimitiveArrayCritical(arr, nullptr);
    if (!p) return 0;
    const float* src = p + (size_t)offsetFrames * (size_t)e->srcCh;
    const size_t n = writeIn(e, src, (size_t)frames);
    env->ReleasePrimitiveArrayCritical(arr, p, JNI_ABORT);
    return (jint)n;
}

// End of the LAST track (producer thread; call until it returns true): flushes the SRC filter tail and tells the callback that the silence
// which follows is intended (no underrun counted). Not needed between gapless tracks. A seek (nFlush) re-arms the stream.
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeEngine_nEndOfStream(JNIEnv*, jobject) {
    Engine* e = g;
    if (!e) return JNI_TRUE;
    e->eos.store(true, std::memory_order_relaxed);
    if (!finishIn(e)) return JNI_FALSE;                            // converted frames still waiting for ring space + the input SRC's tail come first
    return (e->useRs ? e->rsw.finish() : true) ? JNI_TRUE : JNI_FALSE;
}

// ---- Crossfade (producer / decoder thread only; same format for both tracks, see include/hanacx/crossfade.hpp) -----------------------------
// Flow: A's last seconds go to nXfadeCapture instead of nWrite -> A ended: nXfadeFinish(fade) -> nXfadeFlushPlain until true -> keep calling
// nWrite with B's frames (its first `fade` frames are blended with A's tail inside nWrite) -> nXfadeRemaining() tells when the fade is over.
// A seek (nFlush) or nXfadeCancel drops the tail / the running fade.

// Holds back up to `frames` source frames of the outgoing track (instead of nWrite). Returns frames accepted (< frames = memory bound reached).
JNIEXPORT jint JNICALL Java_com_hanacx_player_audio_NativeEngine_nXfadeCapture(JNIEnv* env, jobject, jfloatArray arr, jint offsetFrames, jint frames) {
    Engine* e = g;
    if (!e || frames <= 0 || offsetFrames < 0) return 0;
    if (e->inConv && !drainIn(e)) return -1;                       // frames converted before the capture began must reach the ring first: -1 = busy, retry
    jfloat* p = (jfloat*)env->GetPrimitiveArrayCritical(arr, nullptr);
    if (!p) return 0;
    const float* src = p + (size_t)offsetFrames * (size_t)e->srcCh;
    size_t n;
    if (!e->inConv) n = e->xf.capture(src, (size_t)frames);
    else {                                                        // the tail is kept in the engine's rate domain
        const size_t take = std::min<size_t>((size_t)frames, (size_t)Engine::kInChunk);
        if (e->xf.roomFrames() < (size_t)e->inRs.maxOutFrames((int)take)) n = 0;
        else { e->inN = (size_t)e->inRs.process(src, (int)take, e->inPend.data()); e->inOff = 0; e->xf.capture(e->inPend.data(), e->inN); e->inN = 0; n = take; }
    }
    env->ReleasePrimitiveArrayCritical(arr, p, JNI_ABORT);
    return (jint)n;
}

// Sets the sample rate of the file the producer writes from now on. Stream stays at the first file's rate; other rates are converted (not in bit-perfect).
// False = still draining the previous file's converted frames (retry) or not possible (bit-perfect / unsupported rate).
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeEngine_nSetInputRate(JNIEnv*, jobject, jint rate) {
    Engine* e = g;
    if (!e) return JNI_TRUE;
    if (e->inConv && !drainIn(e)) return JNI_FALSE;
    e->inOff = e->inN = 0; e->inTailLeft = -1;
    if (rate <= 0 || rate == e->reqRate) { e->inConv = false; e->inRate = rate; return JNI_TRUE; }
    if (e->bitPerfect) return JNI_FALSE;
    if (!e->inRs.prepare((double)rate, (double)e->reqRate, e->srcCh, hanacx::dsp::Resampler::High, Engine::kInChunk)) { e->inConv = false; return JNI_FALSE; }
    e->inPend.assign((size_t)e->inRs.maxOutFrames(Engine::kInChunk) * (size_t)e->srcCh, 0.0f);
    e->inZeros.assign((size_t)Engine::kInChunk * (size_t)e->srcCh, 0.0f);
    e->inConv = true; e->inRate = rate;
    return JNI_TRUE;
}

// The outgoing track has ended: the last min(fadeFrames, captured) frames become the fade-out. curve 0 = equal power, 1 = linear.
// Returns the fade length in source frames (0 = nothing to fade, everything is plain). Then call nXfadeFlushPlain until it returns true.
JNIEXPORT jint JNICALL Java_com_hanacx_player_audio_NativeEngine_nXfadeFinish(JNIEnv*, jobject, jint fadeFrames, jint curve) {
    Engine* e = g;
    if (!e) return 0;
    float a = 0.0f, b = 0.0f; bool rg = false;
    {   // per-track loudness: only when the next file's ReplayGain is known and the DSP path (which owns ReplayGain) is active
        std::lock_guard<std::mutex> lk(gm);
        if (e->dspAllowed && std::isfinite(gNextRgDb)) { a = gReplayGainDb; b = std::max(-24.0f, std::min(12.0f, gNextRgDb)); rg = std::fabs(b - a) > 0.05f; }
        gNextRgDb = std::nanf("");
    }
    const float ratio = rg ? (float)hanacx::dsp::dbToLin((double)(b - a)) : 1.0f;
    const size_t f = e->xf.arm(fadeFrames > 0 ? (size_t)fadeFrames : 0, curve == 1 ? hanacx::Crossfader::Linear : hanacx::Crossfader::EqualPower, ratio);
    if (f > 0 && rg) { std::lock_guard<std::mutex> lk(gm); e->rgA = a; e->rgB = b; gReplayGainDb = b; e->rgHold = true; }
    return (jint)f;
}

// ReplayGain of the queued next file in dB (NaN clears). Send it when queueing the file; nXfadeFinish uses it to keep BOTH tracks at their own loudness during the fade.
JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeEngine_nXfadeSetNextRg(JNIEnv*, jobject, jfloat db) {
    std::lock_guard<std::mutex> lk(gm);
    gNextRgDb = std::isfinite(db) ? db : std::nanf("");
}

// While a crossfade holds the ReplayGain: sets the global gain to rgA + (rgB - rgA) * x (x 0..1 = fade progress as the DEVICE plays it). False = no hold (nothing to do).
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeEngine_nXfadeRgTick(JNIEnv*, jobject, jfloat x) {
    std::lock_guard<std::mutex> lk(gm);
    if (!g || !g->rgHold) return JNI_FALSE;
    const float t = x != x ? 0.0f : std::max(0.0f, std::min(1.0f, (float)x));
    g->rgTarget.store((float)hanacx::dsp::dbToLin((double)(g->rgA + (g->rgB - g->rgA) * t)), std::memory_order_relaxed);
    return JNI_TRUE;
}

// Fade over / cancelled: releases the hold and settles on the next file's gain (useNext) or the old one (hop cancelled before the page switched). No-op without a hold.
JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeEngine_nXfadeRgEnd(JNIEnv*, jobject, jboolean useNext) {
    std::lock_guard<std::mutex> lk(gm);
    if (!g || !g->rgHold) return;
    g->rgHold = false;
    gReplayGainDb = useNext == JNI_TRUE ? g->rgB : g->rgA;
    g->rgTarget.store((float)hanacx::dsp::dbToLin((double)gReplayGainDb), std::memory_order_relaxed);
}

// Pushes the part of the captured tail that comes BEFORE the fade into the ring. Call repeatedly (sleep when false) until it returns true.
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeEngine_nXfadeFlushPlain(JNIEnv*, jobject) {
    Engine* e = g;
    if (!e) return JNI_TRUE;
    if (e->pendingSpeed.load(std::memory_order_relaxed) > 0.0f) applySpeed(e);
    while (e->xf.plainLeft() > 0) {
        const size_t n = pushFrames(e, e->xf.plainPtr(), e->xf.plainLeft());
        if (!n) return JNI_FALSE;                                   // ring full / flush pending: retry
        e->xf.plainConsume(n);
    }
    return JNI_TRUE;
}

// Fade frames of the current crossfade that nWrite has not mixed yet (0 = no fade running).
JNIEXPORT jint JNICALL Java_com_hanacx_player_audio_NativeEngine_nXfadeRemaining(JNIEnv*, jobject) {
    Engine* e = g;
    return e ? (jint)std::min<size_t>(e->xf.remaining(), (size_t)0x7fffffff) : 0;
}

// The incoming track ended before the fade was over: plays the rest of the fade-out against silence. Call until it returns true.
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeEngine_nXfadeComplete(JNIEnv*, jobject) {
    Engine* e = g;
    if (!e) return JNI_TRUE;
    if (e->xf.armed() && e->xf.plainLeft() > 0) return JNI_FALSE;
    while (e->xf.remaining() > 0) {
        const size_t take = std::min<size_t>(e->xf.remaining(), (size_t)Engine::kMixChunk);
        e->xf.peekMix(nullptr, take, e->xmix.data());
        const size_t n = pushFrames(e, e->xmix.data(), take);
        if (!n) return JNI_FALSE;
        e->xf.consume(n);
    }
    return JNI_TRUE;
}

// Drops the captured tail / running fade without touching the ring (nFlush does this too).
JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeEngine_nXfadeCancel(JNIEnv*, jobject) {
    Engine* e = g;
    if (e) e->xf.clear();
}

// Seek: drop everything buffered. Blocks (<= ~120 ms) until the audio thread has executed it.
JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeEngine_nFlush(JNIEnv*, jobject) {
    std::lock_guard<std::mutex> lk(gm);
    if (!g) return;
    g->eos.store(false, std::memory_order_relaxed);
    g->inOff = g->inN = 0; g->inTailLeft = -1; if (g->inConv) g->inRs.reset();           // converted-but-unwritten frames and filter history belong to the dropped audio
    g->xf.clear();                                                  // a seek drops the captured tail / running fade with everything else
    g->ring.requestFlush();
    for (int i = 0; i < 60 && g->ring.flushPending(); ++i) {
        struct timespec ts = {0, 2 * 1000 * 1000}; nanosleep(&ts, nullptr);
    }
    if (g->ring.flushPending()) { g->ring.resetUnsafe(); g->played.store(0); LOGW("flush forced (audio thread idle)"); }
    g->pos.reset(g->ring.readIndex(), g->rsRatio);                  // after a flush read == write: the buffered backlog is gone
}

JNIEXPORT jint JNICALL Java_com_hanacx_player_audio_NativeEngine_nBufferedFrames(JNIEnv*, jobject) {
    std::lock_guard<std::mutex> lk(gm);
    if (!g) return 0;                                                                                       // source-rate frames, each part at the ratio it was written with
    const uint64_t r = g->ring.readIndex(), w = g->ring.writeIndex() + (uint64_t)g->rsw.pendingDstFrames();
    return (jint)std::max(0.0, g->pos.srcAt(w) - g->pos.srcAt(r));
}

JNIEXPORT jlong JNICALL Java_com_hanacx_player_audio_NativeEngine_nPlayedFrames(JNIEnv*, jobject) {
    std::lock_guard<std::mutex> lk(gm);
    return g ? (jlong)g->pos.srcAt(g->ring.readIndex()) : 0;                                                // source-rate frames
}

// Stable indices [0..8] retain the original route contract. Additional fields are Oboe telemetry:
// [9] callbacks, [10] callback frames, [11] callback budget overruns, [12] oversized callbacks,
// [13] invalid callbacks, [14] callback exceptions, [15] safety-silence frames,
// [16] last callback time (us), [17] max callback time (us), [18] last callback frames,
// [19] error-before-close, [20] error-after-close, [21] last open result, [22] start result,
// [23] open failures, [24] exclusive fallbacks, [25] format fallbacks,
// [26] buffer frames, [27] buffer capacity, [28] frames per burst, [29] actual format bits,
// [30] hardware XRun count (-1 unavailable), [31] XRun query result, [32] XRun supported,
// [33] wrapper's atomic Oboe lifecycle state, [34] current buffer size, [35] actual sample rate, [36] actual channel count.
JNIEXPORT jintArray JNICALL Java_com_hanacx_player_audio_NativeEngine_nInfo(JNIEnv* env, jobject) {
    constexpr int kN = 37;
    jint v[kN] = {};
    {
        std::lock_guard<std::mutex> lk(gm);
        hanacx::OboeSink::DiagnosticsSnapshot d = g ? g->sink.diagnostics() : gLastOboeDiagnostics;
        if (g) {
            v[0] = g->sink.actualRate(); v[1] = g->sink.actualExclusive() ? 1 : 0; v[2] = g->resampled ? 1 : 0;
            v[3] = g->sink.actualIntBits(); v[4] = (jint)g->underruns.load(); v[5] = g->limiter ? 1 : 0;
            v[6] = (g->lost.load(std::memory_order_acquire) || g->sink.deviceLost()) ? 1 : 0; v[7] = g->srcCh; v[8] = g->bitPerfect ? 1 : 0;
        }
        const auto jintSafe = [](uint64_t n) -> jint {
            return n > static_cast<uint64_t>(std::numeric_limits<jint>::max())
                ? std::numeric_limits<jint>::max() : static_cast<jint>(n);
        };
        v[9] = jintSafe(d.callbacks); v[10] = jintSafe(d.callbackFrames); v[11] = jintSafe(d.callbackOverruns);
        v[12] = jintSafe(d.oversizedCallbacks); v[13] = jintSafe(d.invalidCallbacks);
        v[14] = jintSafe(d.callbackExceptions); v[15] = jintSafe(d.safetySilenceFrames);
        v[16] = jintSafe(static_cast<uint64_t>(std::max<int64_t>(0, d.lastCallbackUs)));
        v[17] = jintSafe(static_cast<uint64_t>(std::max<int64_t>(0, d.maxCallbackUs)));
        v[18] = d.lastCallbackFrames; v[19] = d.errorBeforeClose; v[20] = d.errorAfterClose;
        v[21] = d.openResult; v[22] = d.startResult; v[23] = d.openFailures;
        v[24] = d.exclusiveFallbacks; v[25] = d.formatFallbacks;
        v[26] = d.bufferFrames; v[27] = d.bufferCapacityFrames;
        v[28] = d.framesPerBurst; v[29] = d.actualFormatBits;
        v[30] = d.xrunCount; v[31] = d.xrunResult; v[32] = d.xrunSupported;
        v[33] = d.streamLifecycleState; v[34] = d.currentBufferFrames;
        v[35] = d.actualSampleRate; v[36] = d.actualChannelCount;
    }
    jintArray out = env->NewIntArray(kN);
    env->SetIntArrayRegion(out, 0, kN, v);
    return out;
}

// ---- DSP control (any non-audio thread) ------------------------------------------------------------------------------------
// params: float[hanacx::dsp::layout::kCount] (see docs/DSP.md / Dsp.kt). Remembered across track changes. Ignored (but remembered) in bit-perfect mode.
// The limiter fields (layout::kLimOn / kLimCeilDb) go to the output stage; everything else to the DSP chain.
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeEngine_nSetDsp(JNIEnv* env, jobject, jfloatArray arr) {
    if (!arr || env->GetArrayLength(arr) < hanacx::dsp::layout::kCount) return JNI_FALSE;
    float buf[hanacx::dsp::layout::kCount];
    env->GetFloatArrayRegion(arr, 0, hanacx::dsp::layout::kCount, buf);
    hanacx::dsp::DspParams p;
    if (!hanacx::dsp::decodeParams(buf, hanacx::dsp::layout::kCount, p)) return JNI_FALSE;
    std::lock_guard<std::mutex> lk(gm);
    gDspParams = p; gHaveDsp = true;
    if (g) { g->dsp.publish(p); g->sink.setLimiter(p.limiterOn, p.limiterCeilingDb); }
    return JNI_TRUE;
}

// Software volume, linear 0..1 (smoothed). Applied only while the DSP chain runs, i.e. NOT in bit-perfect mode (use the system / DAC volume there).
// Remembered across tracks. Returns whether it is audible now (false = bit-perfect, ignored for the current stream).
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeEngine_nSetVolume(JNIEnv*, jobject, jfloat v) {
    std::lock_guard<std::mutex> lk(gm);
    gVolume = v != v ? 1.0f : (v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v));
    if (g) g->dsp.setVolume(gVolume);
    return (g && g->dspAllowed) ? JNI_TRUE : JNI_FALSE;
}

// [0]=in peak dB, [1]=out peak dB, [2..4]=compressor GR low/mid/high (dB), [5]=momentary LUFS, [6]=short-term LUFS, [7]=integrated LUFS (-200 = not available yet)
JNIEXPORT jfloatArray JNICALL Java_com_hanacx_player_audio_NativeEngine_nDspMeters(JNIEnv* env, jobject) {
    float v[hanacx::dsp::kMeterCount];
    for (float& x : v) x = -200.0f;
    { std::lock_guard<std::mutex> lk(gm); if (g && g->dspAllowed) g->dsp.readMeters(v); }
    jfloatArray out = env->NewFloatArray(hanacx::dsp::kMeterCount);
    env->SetFloatArrayRegion(out, 0, hanacx::dsp::kMeterCount, v);
    return out;
}

JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeEngine_nResetLoudness(JNIEnv*, jobject) {
    std::lock_guard<std::mutex> lk(gm);
    if (g) g->dsp.requestLoudnessReset();
}

// ReplayGain in dB (-24..+12), smoothed, applied before the DSP chain. Remembered across tracks; ignored in bit-perfect mode.
JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeEngine_nSetReplayGain(JNIEnv*, jobject, jfloat db) {
    std::lock_guard<std::mutex> lk(gm);
    gReplayGainDb = std::isfinite(db) ? std::max(-24.0f, std::min(12.0f, (float)db)) : 0.0f;
    if (g && g->dspAllowed && !g->rgHold) g->rgTarget.store((float)hanacx::dsp::dbToLin((double)gReplayGainDb), std::memory_order_relaxed);
}

// Playback speed 0.5..2.0 (resampling, pitch follows). Applied on the decoder thread at its next write. False in bit-perfect / Oboe-resampled mode.
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeEngine_nSetSpeed(JNIEnv*, jobject, jfloat speed) {
    std::lock_guard<std::mutex> lk(gm);
    gSpeed = std::isfinite(speed) ? std::max(0.5f, std::min(2.0f, (float)speed)) : 1.0f;
    if (!g || g->bitPerfect || g->oboeConverts) return JNI_FALSE;
    g->pendingSpeed.store(gSpeed, std::memory_order_relaxed);
    return JNI_TRUE;
}

// 192 floats: [0..63] log-spaced spectrum 24 Hz..19.5 kHz (0..1), [64..127] waveform L, [128..191] waveform R (-1..1). All zero when paused.
JNIEXPORT jfloatArray JNICALL Java_com_hanacx_player_audio_NativeEngine_nSpectrum(JNIEnv* env, jobject) {
    constexpr int kBins = 64, kWave = 64, kOut = kBins + kWave * 2, N = Engine::kVisFrames;
    float out[kOut] = {};
    float local[N * 2];
    int fs = 48000; bool have = false;
    {
        std::lock_guard<std::mutex> lk(gm);
        if (g && !g->paused.load(std::memory_order_relaxed)) {
            fs = std::max(8000, g->devRate);
            for (int t = 0; t < 4 && !have; ++t) {
                const uint32_t s1 = g->visSeq.load(std::memory_order_acquire);
                if (s1 & 1u) continue;
                std::memcpy(local, g->visBuf, sizeof(local));
                std::atomic_thread_fence(std::memory_order_acquire);
                have = s1 == g->visSeq.load(std::memory_order_acquire);
            }
        }
    }
    if (have) {
        thread_local hanacx::SpectrumAnalyzer<N> analyzer;                 // window + per-bin coefficients cached per sample rate
        analyzer.compute(local, fs, out);
        for (int i = 0; i < kWave; ++i) { out[kBins + i] = local[i * (N / kWave) * 2]; out[kBins + kWave + i] = local[i * (N / kWave) * 2 + 1]; }
    }
    jfloatArray res = env->NewFloatArray(kOut);
    env->SetFloatArrayRegion(res, 0, kOut, out);
    return res;
}

// 0 = TPDF (flat), 1 = light noise shaping, 2 = deep noise shaping. Only audible on integer (16/24-bit) streams with dither on (not bit-perfect).
JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeEngine_nSetDither(JNIEnv*, jobject, jint mode) {
    std::lock_guard<std::mutex> lk(gm);
    gDither = mode < 0 ? 0 : (mode > 2 ? 2 : mode);
    if (g) g->sink.setDitherMode(gDither);
}

}  // extern "C"
