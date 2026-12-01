// The JNI shim built WITHOUT the Rust library (HANACX_WITH_RUST undefined): every entry point must be a harmless stub, so the Kotlin
// side can ship in both configurations (NativeAnalysis.available == false).
#include <cstdio>
#include "../app/src/main/cpp/native_analysis.cpp"
#define N(fn) Java_com_hanacx_player_audio_NativeAnalysis_##fn

int main() {
    JNIEnv* env = nullptr; int fail = 0;
    auto check = [&](bool c, const char* what) { if (!c) { ++fail; std::printf("FAIL %s\n", what); } };
    check(N(nAvailable)(env, nullptr) == JNI_FALSE, "nAvailable");
    check(N(nLoudnessNew)(env, nullptr, 48000, 2) == 0, "nLoudnessNew");
    check(N(nLoudnessPush)(env, nullptr, 1, nullptr, 0, 0) == -1, "nLoudnessPush");
    check(N(nLoudnessResult)(env, nullptr, 1) == nullptr, "nLoudnessResult");
    N(nLoudnessFree)(env, nullptr, 1);
    check(N(nTagsJson)(env, nullptr, nullptr, 0) == nullptr, "nTagsJson");
    check(N(nTagsPicture)(env, nullptr, nullptr, 0) == nullptr, "nTagsPicture");
    check(N(nWaveform)(env, nullptr, nullptr, 0, 1, 1) == nullptr, "nWaveform");
    std::printf("%s\n", fail ? "FAILED" : "ALL PASSED");
    return fail ? 1 : 0;
}
