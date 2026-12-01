// Host test of the REAL JNI shim app/src/main/cpp/native_analysis.cpp (Rust bridge) against a faked JNIEnv, with the Rust library linked.
// Proves: argument validation, handle registry, chunked streaming, JSON / UTF-16 output (including 4-byte emoji and escapes), thread safety.
// Cannot prove: behaviour inside ART (CheckJNI), the Gradle/NDK cross-compilation of the Rust crate.
#define HANACX_WITH_RUST 1
#include <cmath>
#include <cstdio>
#include <memory>
#include <mutex>
#include <thread>
#include <unordered_map>
#include "../app/src/main/cpp/native_analysis.cpp"
#include "rust_samples.hpp"

static int g_fail = 0, g_checks = 0;
#define CHECK(cond)                                                                       \
    do {                                                                                  \
        ++g_checks;                                                                       \
        if (!(cond)) { ++g_fail; std::printf("  FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } \
    } while (0)
#define N(fn) Java_com_hanacx_player_audio_NativeAnalysis_##fn

// ---- minimal JNIEnv fake: every array / string is one heap object ----
struct Obj { std::vector<float> f; std::vector<jbyte> b; std::vector<double> d; std::u16string s; };
// The fake "Java heap": every object lives until the end of the process, then is freed (so LeakSanitizer only sees leaks of the shim itself).
static std::mutex gObjMutex;
static std::unordered_map<Obj*, std::unique_ptr<Obj>> gObjs;
static Obj* mk() { auto p = std::make_unique<Obj>(); Obj* r = p.get(); std::lock_guard<std::mutex> lk(gObjMutex); gObjs.emplace(r, std::move(p)); return r; }
static void drop(Obj* o) { std::lock_guard<std::mutex> lk(gObjMutex); gObjs.erase(o); }   // a Java object the test is done with (long loops)
static jsize fLen(JNIEnv*, jarray a) { auto* o = (Obj*)a; return (jsize)(o->f.size() + o->b.size() + o->d.size()); }
static void fGetF(JNIEnv*, jfloatArray a, jsize s, jsize l, jfloat* out) { std::memcpy(out, ((Obj*)a)->f.data() + s, (size_t)l * 4); }
static void fSetF(JNIEnv*, jfloatArray a, jsize s, jsize l, const jfloat* in) { std::memcpy(((Obj*)a)->f.data() + s, in, (size_t)l * 4); }
static jfloatArray fNewF(JNIEnv*, jsize n) { auto* o = mk(); o->f.assign((size_t)n, 0.f); return (jfloatArray)o; }
static void fGetB(JNIEnv*, jbyteArray a, jsize s, jsize l, jbyte* out) { std::memcpy(out, ((Obj*)a)->b.data() + s, (size_t)l); }
static void fSetB(JNIEnv*, jbyteArray a, jsize s, jsize l, const jbyte* in) { std::memcpy(((Obj*)a)->b.data() + s, in, (size_t)l); }
static jbyteArray fNewB(JNIEnv*, jsize n) { auto* o = mk(); o->b.assign((size_t)n, 0); return (jbyteArray)o; }
static void fSetD(JNIEnv*, jdoubleArray a, jsize s, jsize l, const jdouble* in) { std::memcpy(((Obj*)a)->d.data() + s, in, (size_t)l * 8); }
static jdoubleArray fNewD(JNIEnv*, jsize n) { auto* o = mk(); o->d.assign((size_t)n, 0.0); return (jdoubleArray)o; }
static jstring fNewStr(JNIEnv*, const jchar* p, jsize n) { auto* o = mk(); o->s.assign((const char16_t*)p, (size_t)n); return (jstring)o; }
static JNINativeInterface_ tbl; static JNIEnv_ envObj; static JNIEnv* env = &envObj;

static jbyteArray bytes(const std::vector<uint8_t>& v) { auto* o = mk(); o->b.assign((const jbyte*)v.data(), (const jbyte*)v.data() + v.size()); return (jbyteArray)o; }
static jfloatArray floats(const std::vector<float>& v) { auto* o = mk(); o->f = v; return (jfloatArray)o; }
template <class T> static Obj* O(T a) { return (Obj*)a; }

static std::vector<float> sine(double f, double amp, double fs, double secs, int ch) {
    const size_t n = (size_t)std::llround(fs * secs); std::vector<float> v(n * ch);
    for (size_t i = 0; i < n; ++i) { const float x = (float)(amp * std::sin(2.0 * 3.14159265358979323846 * f * (double)i / fs)); for (int c = 0; c < ch; ++c) v[i * ch + c] = x; }
    return v;
}

// Strict JSON validator (objects with string keys; string / number / true values) over UTF-16 text.
struct Json {
    const std::u16string& s; size_t i = 0;
    explicit Json(const std::u16string& t) : s(t) {}
    void ws() { while (i < s.size() && (s[i] == ' ' || s[i] == '\n' || s[i] == '\t' || s[i] == '\r')) ++i; }
    bool str() {
        if (i >= s.size() || s[i] != u'"') { return false; }
        ++i;
        while (i < s.size() && s[i] != u'"') {
            if (s[i] < 0x20) return false;
            if (s[i] == u'\\') { ++i; if (i >= s.size()) return false; if (std::u16string(u"\"\\/bfnrt").find(s[i]) == std::u16string::npos) { if (s[i] != u'u') return false; for (int k = 0; k < 4; ++k) if (++i >= s.size() || !std::isxdigit((int)s[i])) return false; } }
            ++i;
        }
        if (i >= s.size()) { return false; }
        ++i;
        return true;
    }
    bool num() { const size_t b = i; if (i < s.size() && s[i] == u'-') ++i; while (i < s.size() && (std::isdigit((int)s[i]) || s[i] == u'.' || s[i] == u'e' || s[i] == u'E' || s[i] == u'+' || s[i] == u'-')) ++i; return i > b; }
    bool value() { if (i < s.size() && s[i] == u'"') return str(); if (s.compare(i, 4, u"true") == 0) { i += 4; return true; } return num(); }
    bool object() {
        ws(); if (i >= s.size() || s[i] != u'{') return false; ++i; ws();
        if (i < s.size() && s[i] == u'}') { ++i; return true; }
        for (;;) { ws(); if (!str()) return false; ws(); if (i >= s.size() || s[i] != u':') return false; ++i; ws(); if (!value()) return false; ws();
            if (i < s.size() && s[i] == u',') { ++i; continue; } if (i < s.size() && s[i] == u'}') { ++i; return true; } return false; }
    }
    bool valid() { const bool ok = object(); ws(); return ok && i == s.size(); }
};
static bool has(const std::u16string& s, const char16_t* needle) { return s.find(needle) != std::u16string::npos; }

static void testLoudnessJobs() {
    std::printf("[loudness jobs]\n");
    CHECK(N(nAvailable)(env, nullptr) == JNI_TRUE);
    CHECK(N(nLoudnessNew)(env, nullptr, 1, 2) == 0 && N(nLoudnessNew)(env, nullptr, 48000, 0) == 0 && N(nLoudnessNew)(env, nullptr, 48000, 9) == 0 && N(nLoudnessNew)(env, nullptr, -5, 2) == 0);
    const std::vector<float> pcm = sine(997.0, std::pow(10.0, -23.0 / 20.0), 48000.0, 10.0, 2);
    // the array carries 100 extra frames in front: offsets must be honoured
    std::vector<float> padded(200, 0.9f); padded.insert(padded.end(), pcm.begin(), pcm.end());
    jfloatArray arr = floats(padded);
    const jlong h = N(nLoudnessNew)(env, nullptr, 48000, 2);
    CHECK(h != 0);
    const jint total = (jint)(pcm.size() / 2);
    for (jint done = 0; done < total;) { const jint n = std::min<jint>(total - done, 10007); CHECK(N(nLoudnessPush)(env, nullptr, h, arr, 100 + done, n) == 0); done += n; }
    jdoubleArray r = N(nLoudnessResult)(env, nullptr, h);
    CHECK(r != nullptr && O(r)->d.size() == 7);
    if (r) { CHECK(std::fabs(O(r)->d[0] + 23.0) < 0.05); CHECK(std::fabs(O(r)->d[4] - std::pow(10.0, -23.0 / 20.0)) < 1e-4); CHECK(O(r)->d[6] > 90); }
    // invalid ranges / handles
    CHECK(N(nLoudnessPush)(env, nullptr, h, arr, 100 + total - 5, 50) == -1);   // runs past the array
    CHECK(N(nLoudnessPush)(env, nullptr, h, arr, -1, 10) == -1 && N(nLoudnessPush)(env, nullptr, h, arr, 0, -1) == -1 && N(nLoudnessPush)(env, nullptr, h, nullptr, 0, 10) == -1);
    CHECK(N(nLoudnessPush)(env, nullptr, h, arr, 0, 0) == 0);
    CHECK(N(nLoudnessPush)(env, nullptr, 0, arr, 0, 10) == -1 && N(nLoudnessPush)(env, nullptr, 0x1234, arr, 0, 10) == -1);
    CHECK(N(nLoudnessResult)(env, nullptr, 0) == nullptr && N(nLoudnessResult)(env, nullptr, 0xdeadbeef) == nullptr);
    N(nLoudnessFree)(env, nullptr, h);
    N(nLoudnessFree)(env, nullptr, h);                                            // double free is ignored
    N(nLoudnessFree)(env, nullptr, 0); N(nLoudnessFree)(env, nullptr, 77);
    CHECK(N(nLoudnessPush)(env, nullptr, h, arr, 0, 10) == -1 && N(nLoudnessResult)(env, nullptr, h) == nullptr);   // stale handle
    // mono job
    const jlong hm = N(nLoudnessNew)(env, nullptr, 44100, 1);
    jfloatArray mono = floats(sine(997.0, std::pow(10.0, -20.0 / 20.0), 44100.0, 6.0, 1));
    CHECK(N(nLoudnessPush)(env, nullptr, hm, mono, 0, (jint)O(mono)->f.size()) == 0);
    jdoubleArray rm = N(nLoudnessResult)(env, nullptr, hm);
    CHECK(rm && std::fabs(O(rm)->d[0] + 20.0 + 3.01) < 0.06);                       // mono at -20 dBFS reads 3.01 LU lower than the same level on two channels
    N(nLoudnessFree)(env, nullptr, hm);
}

static void testTagsAndWaveform() {
    std::printf("[tags JSON / picture / waveform]\n");
    const std::vector<uint8_t> jpeg = {0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 'J', 'F', 'I', 'F', 0, 1, 2, 3};
    // title with a 4-byte emoji, quote and backslash; lyrics with newline and a control character
    const std::string title = "Say \"hi\" \\o/ \xF0\x9F\x8E\xB5 \xE2\x80\x94 caf\xC3\xA9";
    const std::string lyrics = "line1\nline2\x01tab";
    jbyteArray f = bytes(rsamples::makeFlac(jpeg, title, lyrics));
    jstring js = N(nTagsJson)(env, nullptr, f, (jint)O(f)->b.size());
    CHECK(js != nullptr);
    if (js) {
        const std::u16string& s = O(js)->s;
        CHECK(Json(s).valid());
        CHECK(has(s, u"\"container\":\"flac\"") && has(s, u"\"artist\":\"Hana\"") && has(s, u"\"year\":2024") && has(s, u"\"track\":3") && has(s, u"\"trackTotal\":12"));
        CHECK(has(s, u"\\\"hi\\\"") && has(s, u"\\\\o/") && has(s, u"\\n") && has(s, u"\\u0001"));
        CHECK(has(s, u"\xD83C\xDFB5"));                                              // U+1F3B5 as a UTF-16 surrogate pair
        CHECK(has(s, u"caf\u00e9") && has(s, u"\u2014"));
        CHECK(has(s, u"\"replayGainTrackDb\":-7.25") && has(s, u"\"pictureMime\":\"image/jpeg\"") && has(s, u"\"pictureBytes\":14") && has(s, u"\"durationMs\":10000"));
        CHECK(!has(s, u"composer") && !has(s, u"truncated"));
    }
    jbyteArray pic = N(nTagsPicture)(env, nullptr, f, (jint)O(f)->b.size());
    CHECK(pic && O(pic)->b.size() == jpeg.size() && std::memcmp(O(pic)->b.data(), jpeg.data(), jpeg.size()) == 0);
    // `len` shorter than the array: only the head is parsed (the tags are still complete); a cut inside the tags reports truncation
    jstring head = N(nTagsJson)(env, nullptr, f, (jint)(O(f)->b.size() - 20));
    CHECK(head != nullptr);
    jstring cut = N(nTagsJson)(env, nullptr, f, 120);
    CHECK(cut && Json(O(cut)->s).valid() && has(O(cut)->s, u"\"truncated\":true"));
    // not audio / bad arguments
    jbyteArray junk = bytes(std::vector<uint8_t>(500, 0x41));
    CHECK(N(nTagsJson)(env, nullptr, junk, 500) == nullptr && N(nTagsPicture)(env, nullptr, junk, 500) == nullptr);
    CHECK(N(nTagsJson)(env, nullptr, f, (jint)O(f)->b.size() + 1) == nullptr && N(nTagsJson)(env, nullptr, f, -1) == nullptr && N(nTagsJson)(env, nullptr, nullptr, 10) == nullptr);
    jbyteArray id3 = bytes(rsamples::makeId3v24());
    jstring j3 = N(nTagsJson)(env, nullptr, id3, (jint)O(id3)->b.size());
    CHECK(j3 && Json(O(j3)->s).valid() && has(O(j3)->s, u"\"container\":\"id3v2\"") && has(O(j3)->s, u"\"genre\":\"Rock\"") && has(O(j3)->s, u"\"pictureMime\":\"image/png\""));
    CHECK(N(nTagsPicture)(env, nullptr, id3, (jint)O(id3)->b.size()) != nullptr);
    // a file without a picture
    jbyteArray nopic = bytes(rsamples::makeFlac({}));
    CHECK(N(nTagsJson)(env, nullptr, nopic, (jint)O(nopic)->b.size()) != nullptr && N(nTagsPicture)(env, nullptr, nopic, (jint)O(nopic)->b.size()) == nullptr);

    // waveform: ramp, 10 buckets -> [min x10, max x10]
    std::vector<float> ramp(1000); for (int i = 0; i < 1000; ++i) ramp[i] = (float)i / 1000.0f;
    jfloatArray wf = N(nWaveform)(env, nullptr, floats(ramp), 1000, 1, 10);
    CHECK(wf && O(wf)->f.size() == 20 && std::fabs(O(wf)->f[3] - 0.3f) < 1e-6 && std::fabs(O(wf)->f[10 + 3] - 0.399f) < 1e-6);
    CHECK(N(nWaveform)(env, nullptr, floats(ramp), 500, 2, 10) != nullptr);   // 500 stereo frames = 1000 floats
    CHECK(N(nWaveform)(env, nullptr, floats(ramp), 2000, 1, 10) == nullptr && N(nWaveform)(env, nullptr, floats(ramp), 1000, 0, 10) == nullptr &&
          N(nWaveform)(env, nullptr, floats(ramp), 1000, 1, 0) == nullptr && N(nWaveform)(env, nullptr, nullptr, 10, 1, 4) == nullptr);
}

static void testThreads() {
    std::printf("[threads]\n");
    jbyteArray f = bytes(rsamples::makeFlac({0xFF, 0xD8, 0xFF, 1}));
    jfloatArray pcm = floats(sine(440.0, 0.3, 48000.0, 2.0, 2));
    std::vector<int> bad(4, 0); std::vector<std::thread> ts;
    for (int k = 0; k < 4; ++k) ts.emplace_back([&, k] {
        for (int it = 0; it < 60; ++it) {
            const jlong h = N(nLoudnessNew)(env, nullptr, 48000, 2);
            if (!h || N(nLoudnessPush)(env, nullptr, h, pcm, 0, 96000) != 0) ++bad[k];
            jdoubleArray r = N(nLoudnessResult)(env, nullptr, h); if (!r) ++bad[k]; else drop(O(r));
            N(nLoudnessFree)(env, nullptr, h);
            jstring s = N(nTagsJson)(env, nullptr, f, (jint)O(f)->b.size()); if (!s) ++bad[k]; else drop(O(s));
        }
    });
    for (auto& t : ts) t.join();
    for (int k = 0; k < 4; ++k) CHECK(bad[k] == 0);
}

int main() {
    tbl.GetArrayLength = fLen; tbl.GetFloatArrayRegion = fGetF; tbl.SetFloatArrayRegion = fSetF; tbl.NewFloatArray = fNewF;
    tbl.GetByteArrayRegion = fGetB; tbl.SetByteArrayRegion = fSetB; tbl.NewByteArray = fNewB;
    tbl.SetDoubleArrayRegion = fSetD; tbl.NewDoubleArray = fNewD; tbl.NewString = fNewStr; envObj.functions = &tbl;
    testLoudnessJobs(); testTagsAndWaveform(); testThreads();
    std::printf("\n%s: %d checks, %d failed\n", g_fail ? "FAILED" : "ALL PASSED", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
