// HANAC-X — C++ RAII wrapper over the Rust companion library (hanacx_rs.h).
//
// Exception-free (works with -fno-exceptions): every call returns the library's int32_t status, 0 == HXR_OK. Move-only handle classes
// release their Rust object in the destructor. Use from worker threads, never from the audio callback.
//
//   hanacx::rs::Loudness l;
//   if (l.open(48000, 2) == HXR_OK) { l.push(pcm, frames); hanacx::rs::LoudnessResult r; l.result(r); }
//   hanacx::rs::Tags t;
//   if (t.parse(fileBytes, fileSize) == HXR_OK) { std::string title = t.string(HXR_TAG_TITLE); }
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <utility>
#include <vector>
#include "hanacx/rust/hanacx_rs.h"

namespace hanacx {
namespace rs {

// True when the linked library speaks the ABI this header was written for. Check once at start-up.
inline bool abiOk() { return hxr_abi_version() == HXR_ABI_VERSION; }
inline const char* statusString(int status) { return hxr_status_string(status); }

using LoudnessResult = HxrLoudnessResult;
using TagsInfo = HxrTagsInfo;

// ReplayGain 2.0 gain in dB to reach -18 LUFS; false when the result has no loudness (silence / too short).
inline bool replayGainDb(const LoudnessResult& r, double* gainDb) {
    if (!(r.integrated_lufs > -1.0e300)) return false;   // also false for -inf and NaN
    *gainDb = -18.0 - r.integrated_lufs;
    return true;
}

template <class H, void (*Free)(H*)>
class Handle {
public:
    Handle() = default;
    ~Handle() { reset(); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    Handle(Handle&& o) noexcept : h_(o.h_) { o.h_ = nullptr; }
    Handle& operator=(Handle&& o) noexcept { if (this != &o) { reset(); h_ = o.h_; o.h_ = nullptr; } return *this; }
    bool valid() const { return h_ != nullptr; }
    H* get() const { return h_; }
    void reset() { if (h_) { Free(h_); h_ = nullptr; } }
protected:
    H* h_ = nullptr;
};

class Loudness : public Handle<HxrLoudness, hxr_loudness_free> {
public:
    int open(uint32_t rate, uint32_t channels) { reset(); return hxr_loudness_new(rate, channels, &h_); }
    int push(const float* interleaved, size_t frames) { return hxr_loudness_push(h_, interleaved, frames); }
    int result(LoudnessResult& out) const { out = LoudnessResult{}; out.struct_size = (uint32_t)sizeof(out); return hxr_loudness_result(h_, &out); }
    int merge(const Loudness& other) { return hxr_loudness_merge(h_, other.h_); }
};

// Album analysis: per-track results plus the pooled album result, computed on `threads` threads (0 = automatic).
struct AlbumTrack { uint32_t rate; uint32_t channels; size_t frames; const float* samples; };
inline int analyzeAlbum(const std::vector<AlbumTrack>& tracks, uint32_t threads, std::vector<LoudnessResult>& perTrack, LoudnessResult& album) {
    std::vector<HxrTrackDesc> d(tracks.size());
    for (size_t i = 0; i < tracks.size(); ++i) d[i] = HxrTrackDesc{tracks[i].rate, tracks[i].channels, tracks[i].frames, tracks[i].samples};
    perTrack.assign(tracks.size(), LoudnessResult{});
    album = LoudnessResult{};
    return hxr_album_loudness(d.data(), d.size(), threads, perTrack.data(), &album);
}

struct Picture { std::string mime; uint32_t kind = 0; std::vector<uint8_t> data; };

class Tags : public Handle<HxrTags, hxr_tags_free> {
public:
    int parse(const uint8_t* data, size_t len) { reset(); return hxr_tags_parse(data, len, &h_); }
    int info(TagsInfo& out) const { out = TagsInfo{}; out.struct_size = (uint32_t)sizeof(out); return hxr_tags_info(h_, &out); }
    // Empty string when the field is absent; `present` (optional) tells absent from empty.
    std::string string(uint32_t field, bool* present = nullptr) const {
        size_t need = 0;
        int st = hxr_tags_string(h_, field, nullptr, 0, &need);
        if (present) *present = false;
        if (need == 0 || (st != HXR_OK && st != HXR_ERR_BUFFER_TOO_SMALL)) return std::string();
        std::string s(need, '\0');
        if (hxr_tags_string(h_, field, &s[0], s.size(), &need) != HXR_OK) return std::string();
        s.resize(need - 1);
        if (present) *present = true;
        return s;
    }
    int picture(Picture& out) const {
        out = Picture{};
        size_t len = 0;
        int st = hxr_tags_picture(h_, nullptr, 0, &len, nullptr, 0, nullptr);
        if (st != HXR_OK && st != HXR_ERR_BUFFER_TOO_SMALL) return st;
        if (len == 0) return HXR_OK;
        out.data.resize(len);
        char mime[256] = {};
        st = hxr_tags_picture(h_, out.data.data(), out.data.size(), &len, mime, sizeof(mime), &out.kind);
        if (st != HXR_OK) { out = Picture{}; return st; }
        out.mime = mime;
        return HXR_OK;
    }
};

struct Overview { std::vector<float> min, max; };
inline int waveformOverview(const float* interleaved, size_t frames, uint32_t channels, uint32_t buckets, Overview& out) {
    out.min.assign(buckets, 0.0f); out.max.assign(buckets, 0.0f);
    return hxr_waveform_overview(interleaved, frames, channels, buckets, out.min.data(), out.max.data());
}
inline int spectrumLogBins(const float* mags, size_t nMags, uint32_t rate, double fLo, double fHi, std::vector<float>& out, size_t bins) {
    out.assign(bins, 0.0f);
    return hxr_spectrum_log_bins(mags, nMags, rate, fLo, fHi, out.data(), bins);
}

class RealFft : public Handle<HxrRealFft, hxr_rfft_free> {
public:
    int open(uint32_t n) { reset(); n_ = n; return hxr_rfft_new(n, &h_); }
    uint32_t size() const { return n_; }
    size_t bins() const { return n_ / 2 + 1; }
    int forward(const float* in, float* re, float* im) { return hxr_rfft_forward(h_, in, re, im); }
    int inverse(const float* re, const float* im, float* out) { return hxr_rfft_inverse(h_, re, im, out); }
private:
    uint32_t n_ = 0;
};

class Stft : public Handle<HxrStft, hxr_stft_free> {
public:
    int open(uint32_t nFft, uint32_t hop) { reset(); return hxr_stft_new(nFft, hop, &h_); }
    int shape(size_t samples, size_t& frames, size_t& bins) const { return hxr_stft_shape(h_, samples, &frames, &bins); }
    // Frame-major spectrogram of a mono signal; re/im are resized to frames * bins.
    int forward(const float* signal, size_t samples, std::vector<float>& re, std::vector<float>& im, size_t* framesOut = nullptr) {
        size_t frames = 0, bins = 0;
        int st = shape(samples, frames, bins);
        if (st != HXR_OK) return st;
        re.assign(frames * bins, 0.0f); im.assign(frames * bins, 0.0f);
        if (framesOut) *framesOut = frames;
        return hxr_stft_forward(h_, signal, samples, re.data(), im.data(), re.size());
    }
    int inverse(const std::vector<float>& re, const std::vector<float>& im, size_t frames, size_t samples, std::vector<float>& out) {
        out.assign(samples, 0.0f);
        return hxr_stft_inverse(h_, re.data(), im.data(), frames, out.data(), samples);
    }
    // Mono mixture -> `stems` signals (stems * samples floats, back to back); estimates are stems * frames * bins magnitudes.
    int separate(const float* mixture, size_t samples, const std::vector<float>& estimates, uint32_t stems, float power, std::vector<float>& out) {
        out.assign((size_t)stems * samples, 0.0f);
        return hxr_separate(h_, mixture, samples, estimates.data(), estimates.size(), stems, power, out.data());
    }
};

}  // namespace rs
}  // namespace hanacx
