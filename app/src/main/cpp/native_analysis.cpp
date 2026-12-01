// HANAC-X — JNI bridge to the Rust companion library (offline analysis): loudness / ReplayGain, tag parsing, waveform overview.
//
// Kotlin side: com.hanacx.player.audio.NativeAnalysis. Never called from the audio thread. When the library is built without Rust
// (HANACX_WITH_RUST undefined) every entry point is a harmless stub (nAvailable() == false, everything else fails / returns null), so the
// Kotlin code can ship in both configurations.
//
// Design rules:
//  * Java arrays are copied in bounded chunks (GetXArrayRegion), never pinned across long calls.
//  * Native handles are validated against a registry, so a stale / forged Long from Kotlin cannot crash the process.
//  * No C++ exception crosses the JNI boundary; Rust panics are already turned into status codes by the C ABI.
//  * Strings go to Java as UTF-16 (NewString): NewStringUTF only accepts *modified* UTF-8 and CheckJNI aborts on 4-byte sequences (emoji).
// Host-tested with a faked JNIEnv in tests/test_native_analysis.cpp; still UNTESTED on a device.
#include <jni.h>
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_set>
#include <vector>

#ifdef HANACX_WITH_RUST
#include "hanacx/rust/hanacx_rs.hpp"
#endif

namespace {

#ifdef HANACX_WITH_RUST

struct LoudnessJob {
    hanacx::rs::Loudness l;
    jint channels = 0;
};

std::mutex gJobsMutex;
std::unordered_set<LoudnessJob*>& jobs() { static std::unordered_set<LoudnessJob*> s; return s; }

LoudnessJob* lookup(jlong h) {   // caller must hold no lock; returns nullptr for unknown handles
    LoudnessJob* p = reinterpret_cast<LoudnessJob*>(static_cast<intptr_t>(h));
    std::lock_guard<std::mutex> lk(gJobsMutex);
    return jobs().count(p) ? p : nullptr;
}

constexpr jint kChunkFrames = 4096;
constexpr jint kMaxBytes = 1 << 30;   // largest Java byte[] we copy (file head); tags never need more

bool copyBytes(JNIEnv* env, jbyteArray a, jint len, std::vector<uint8_t>& out) {
    if (!a) return false;
    const jsize have = env->GetArrayLength(a);
    if (len < 0 || len > have || len > kMaxBytes) return false;
    out.resize((size_t)len);
    if (len > 0) env->GetByteArrayRegion(a, 0, len, reinterpret_cast<jbyte*>(out.data()));
    return true;
}

void jsonEscape(std::string& out, const std::string& s) {
    out.push_back('"');
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) { char b[8]; std::snprintf(b, sizeof(b), "\\u%04x", c); out += b; }
                else out.push_back((char)c);
        }
    }
    out.push_back('"');
}

// Valid UTF-8 (it comes from a Rust String) -> UTF-16 code units. Invalid sequences become U+FFFD instead of being trusted.
std::vector<jchar> utf8ToUtf16(const std::string& s) {
    std::vector<jchar> out; out.reserve(s.size());
    size_t i = 0;
    while (i < s.size()) {
        const unsigned char c = (unsigned char)s[i];
        uint32_t cp = 0xFFFD; size_t n = 1;
        if (c < 0x80) { cp = c; }
        else if (c >= 0xC2 && c < 0xE0 && i + 1 < s.size() && ((unsigned char)s[i + 1] & 0xC0) == 0x80) { cp = ((c & 0x1Fu) << 6) | ((unsigned char)s[i + 1] & 0x3Fu); n = 2; }
        else if (c >= 0xE0 && c < 0xF0 && i + 2 < s.size() && ((unsigned char)s[i + 1] & 0xC0) == 0x80 && ((unsigned char)s[i + 2] & 0xC0) == 0x80) {
            cp = ((c & 0x0Fu) << 12) | (((unsigned char)s[i + 1] & 0x3Fu) << 6) | ((unsigned char)s[i + 2] & 0x3Fu); n = 3;
            if (cp < 0x800 || (cp >= 0xD800 && cp < 0xE000)) { cp = 0xFFFD; }
        } else if (c >= 0xF0 && c < 0xF5 && i + 3 < s.size() && ((unsigned char)s[i + 1] & 0xC0) == 0x80 && ((unsigned char)s[i + 2] & 0xC0) == 0x80 && ((unsigned char)s[i + 3] & 0xC0) == 0x80) {
            cp = ((c & 0x07u) << 18) | (((unsigned char)s[i + 1] & 0x3Fu) << 12) | (((unsigned char)s[i + 2] & 0x3Fu) << 6) | ((unsigned char)s[i + 3] & 0x3Fu); n = 4;
            if (cp < 0x10000 || cp > 0x10FFFF) { cp = 0xFFFD; }
        }
        i += n;
        if (cp >= 0x10000) { cp -= 0x10000; out.push_back((jchar)(0xD800 + (cp >> 10))); out.push_back((jchar)(0xDC00 + (cp & 0x3FF))); }
        else out.push_back((jchar)cp);
    }
    return out;
}

std::string tagsToJson(const hanacx::rs::Tags& t) {
    hanacx::rs::TagsInfo ti;
    if (t.info(ti) != HXR_OK) return std::string();
    std::string j = "{";
    auto sep = [&] { if (j.size() > 1) j.push_back(','); };
    auto num = [&](const char* k, double v) { sep(); char b[64]; std::snprintf(b, sizeof(b), "\"%s\":%.9g", k, v); j += b; };
    auto str = [&](const char* k, uint32_t field) { bool p = false; std::string v = t.string(field, &p); if (!p) return; sep(); j += "\""; j += k; j += "\":"; jsonEscape(j, v); };
    static const char* const kContainers[] = {"unknown", "id3v1", "id3v2", "flac", "ogg-vorbis", "ogg-opus", "mp4"};
    sep(); j += "\"container\":"; jsonEscape(j, kContainers[ti.container < 7 ? ti.container : 0]);
    str("title", HXR_TAG_TITLE); str("artist", HXR_TAG_ARTIST); str("album", HXR_TAG_ALBUM); str("albumArtist", HXR_TAG_ALBUM_ARTIST);
    str("composer", HXR_TAG_COMPOSER); str("genre", HXR_TAG_GENRE); str("date", HXR_TAG_DATE); str("lyrics", HXR_TAG_LYRICS);
    if (ti.present & HXR_HAS_YEAR) num("year", ti.year);
    if (ti.present & HXR_HAS_TRACK) num("track", ti.track);
    if (ti.present & HXR_HAS_TRACK_TOTAL) num("trackTotal", ti.track_total);
    if (ti.present & HXR_HAS_DISC) num("disc", ti.disc);
    if (ti.present & HXR_HAS_DISC_TOTAL) num("discTotal", ti.disc_total);
    if (ti.present & HXR_HAS_SAMPLE_RATE) num("sampleRate", ti.sample_rate);
    if (ti.present & HXR_HAS_CHANNELS) num("channels", ti.channels);
    if (ti.present & HXR_HAS_BITS) num("bitsPerSample", ti.bits_per_sample);
    if (ti.present & HXR_HAS_DURATION) num("durationMs", (double)ti.duration_ms);
    if (ti.present & HXR_HAS_RG_TRACK_GAIN) num("replayGainTrackDb", ti.rg_track_gain_db);
    if (ti.present & HXR_HAS_RG_TRACK_PEAK) num("replayGainTrackPeak", ti.rg_track_peak);
    if (ti.present & HXR_HAS_RG_ALBUM_GAIN) num("replayGainAlbumDb", ti.rg_album_gain_db);
    if (ti.present & HXR_HAS_RG_ALBUM_PEAK) num("replayGainAlbumPeak", ti.rg_album_peak);
    if (ti.present & HXR_HAS_PICTURE) {
        num("pictureBytes", ti.picture_len); num("pictureKind", ti.picture_kind);
        hanacx::rs::Picture p;
        if (t.picture(p) == HXR_OK) { sep(); j += "\"pictureMime\":"; jsonEscape(j, p.mime); }
    }
    if (ti.truncated) { sep(); j += "\"truncated\":true"; }
    j.push_back('}');
    return j;
}

#endif  // HANACX_WITH_RUST

}  // namespace

extern "C" {

// True when this build contains the Rust library and its ABI matches the header.
JNIEXPORT jboolean JNICALL Java_com_hanacx_player_audio_NativeAnalysis_nAvailable(JNIEnv*, jobject) {
#ifdef HANACX_WITH_RUST
    return hanacx::rs::abiOk() ? JNI_TRUE : JNI_FALSE;
#else
    return JNI_FALSE;
#endif
}

// ---- loudness / ReplayGain (stream the decoded PCM through; any chunking) ----
// -> handle, 0 on failure (bad rate / channels, out of memory, no Rust).
JNIEXPORT jlong JNICALL Java_com_hanacx_player_audio_NativeAnalysis_nLoudnessNew(JNIEnv*, jobject, jint rate, jint channels) {
#ifdef HANACX_WITH_RUST
    try {
        if (rate < 0 || channels < 1) return 0;
        LoudnessJob* job = new LoudnessJob();
        if (job->l.open((uint32_t)rate, (uint32_t)channels) != HXR_OK) { delete job; return 0; }
        job->channels = channels;
        std::lock_guard<std::mutex> lk(gJobsMutex);
        jobs().insert(job);
        return (jlong)reinterpret_cast<intptr_t>(job);
    } catch (...) { return 0; }
#else
    (void)rate; (void)channels; return 0;
#endif
}

// Feeds `frames` interleaved frames starting at frame `offsetFrames` of `data`. Returns the library status (0 = ok); -1 = bad handle / range.
JNIEXPORT jint JNICALL Java_com_hanacx_player_audio_NativeAnalysis_nLoudnessPush(JNIEnv* env, jobject, jlong h, jfloatArray data, jint offsetFrames, jint frames) {
#ifdef HANACX_WITH_RUST
    try {
        LoudnessJob* job = lookup(h);
        if (!job || !data || offsetFrames < 0 || frames < 0) return -1;
        const int64_t ch = job->channels, len = env->GetArrayLength(data);
        if (((int64_t)offsetFrames + frames) * ch > len) return -1;
        std::vector<float> buf((size_t)std::min<int64_t>(frames, kChunkFrames) * (size_t)ch);
        for (int64_t done = 0; done < frames;) {
            const jint n = (jint)std::min<int64_t>(frames - done, kChunkFrames);
            env->GetFloatArrayRegion(data, (jsize)((offsetFrames + done) * ch), (jsize)(n * ch), buf.data());
            const int st = job->l.push(buf.data(), (size_t)n);
            if (st != HXR_OK) return st;
            done += n;
        }
        return 0;
    } catch (...) { return -1; }
#else
    (void)env; (void)h; (void)data; (void)offsetFrames; (void)frames; return -1;
#endif
}

// -> [integratedLufs, loudnessRangeLu, momentaryMaxLufs, shortTermMaxLufs, samplePeak, truePeak, blocks]; -Infinity = no measurable programme. null on failure.
JNIEXPORT jdoubleArray JNICALL Java_com_hanacx_player_audio_NativeAnalysis_nLoudnessResult(JNIEnv* env, jobject, jlong h) {
#ifdef HANACX_WITH_RUST
    try {
        LoudnessJob* job = lookup(h);
        if (!job) return nullptr;
        hanacx::rs::LoudnessResult r;
        if (job->l.result(r) != HXR_OK) return nullptr;
        const double v[7] = {r.integrated_lufs, r.loudness_range_lu, r.momentary_max_lufs, r.short_term_max_lufs, r.sample_peak, r.true_peak, (double)r.blocks};
        jdoubleArray out = env->NewDoubleArray(7);
        if (!out) return nullptr;
        env->SetDoubleArrayRegion(out, 0, 7, v);
        return out;
    } catch (...) { return nullptr; }
#else
    (void)env; (void)h; return nullptr;
#endif
}

JNIEXPORT void JNICALL Java_com_hanacx_player_audio_NativeAnalysis_nLoudnessFree(JNIEnv*, jobject, jlong h) {
#ifdef HANACX_WITH_RUST
    LoudnessJob* p = reinterpret_cast<LoudnessJob*>(static_cast<intptr_t>(h));
    {
        std::lock_guard<std::mutex> lk(gJobsMutex);
        if (!jobs().erase(p)) return;          // unknown or already freed: ignore
    }
    delete p;
#else
    (void)h;
#endif
}

// ---- tags: ID3v1/v2, FLAC, Ogg Vorbis/Opus, MP4. `len` bytes of `data` = file head (plus the last 128 bytes for ID3v1 when available). ----
// -> JSON object (absent fields omitted), or null when the format is not recognised / the call failed.
JNIEXPORT jstring JNICALL Java_com_hanacx_player_audio_NativeAnalysis_nTagsJson(JNIEnv* env, jobject, jbyteArray data, jint len) {
#ifdef HANACX_WITH_RUST
    try {
        std::vector<uint8_t> bytes;
        if (!copyBytes(env, data, len, bytes)) return nullptr;
        hanacx::rs::Tags t;
        if (t.parse(bytes.data(), bytes.size()) != HXR_OK) return nullptr;
        const std::string json = tagsToJson(t);
        if (json.empty()) return nullptr;
        const std::vector<jchar> u = utf8ToUtf16(json);
        return env->NewString(u.data(), (jsize)u.size());
    } catch (...) { return nullptr; }
#else
    (void)env; (void)data; (void)len; return nullptr;
#endif
}

// -> embedded cover (encoded image bytes) or null when there is none.
JNIEXPORT jbyteArray JNICALL Java_com_hanacx_player_audio_NativeAnalysis_nTagsPicture(JNIEnv* env, jobject, jbyteArray data, jint len) {
#ifdef HANACX_WITH_RUST
    try {
        std::vector<uint8_t> bytes;
        if (!copyBytes(env, data, len, bytes)) return nullptr;
        hanacx::rs::Tags t;
        if (t.parse(bytes.data(), bytes.size()) != HXR_OK) return nullptr;
        hanacx::rs::Picture p;
        if (t.picture(p) != HXR_OK || p.data.empty() || p.data.size() > (size_t)INT32_MAX) return nullptr;
        jbyteArray out = env->NewByteArray((jsize)p.data.size());
        if (!out) return nullptr;
        env->SetByteArrayRegion(out, 0, (jsize)p.data.size(), reinterpret_cast<const jbyte*>(p.data.data()));
        return out;
    } catch (...) { return nullptr; }
#else
    (void)env; (void)data; (void)len; return nullptr;
#endif
}

// ---- waveform overview: `frames` interleaved frames of `pcm` -> [min0..min(n-1), max0..max(n-1)] (2 * buckets floats); null on failure ----
JNIEXPORT jfloatArray JNICALL Java_com_hanacx_player_audio_NativeAnalysis_nWaveform(JNIEnv* env, jobject, jfloatArray pcm, jint frames, jint channels, jint buckets) {
#ifdef HANACX_WITH_RUST
    try {
        if (!pcm || frames < 0 || channels < 1 || channels > 8 || buckets < 1 || buckets > 65536) return nullptr;
        if ((int64_t)frames * channels > env->GetArrayLength(pcm)) return nullptr;
        std::vector<float> in((size_t)frames * (size_t)channels);
        if (!in.empty()) env->GetFloatArrayRegion(pcm, 0, (jsize)in.size(), in.data());
        hanacx::rs::Overview ov;
        if (hanacx::rs::waveformOverview(in.data(), (size_t)frames, (uint32_t)channels, (uint32_t)buckets, ov) != HXR_OK) return nullptr;
        std::vector<float> both(ov.min); both.insert(both.end(), ov.max.begin(), ov.max.end());
        jfloatArray out = env->NewFloatArray((jsize)both.size());
        if (!out) return nullptr;
        env->SetFloatArrayRegion(out, 0, (jsize)both.size(), both.data());
        return out;
    } catch (...) { return nullptr; }
#else
    (void)env; (void)pcm; (void)frames; (void)channels; (void)buckets; return nullptr;
#endif
}

}  // extern "C"
