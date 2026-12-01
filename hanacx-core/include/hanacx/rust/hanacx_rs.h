/* HANAC-X Rust companion library — C ABI (hand written; the Rust side is rust/src/ffi.rs, keep both in sync).
 *
 * Contract
 *  - Every function returns an int32_t status (HXR_OK == 0) and never throws / unwinds / aborts on bad input.
 *  - Pointers are NULL-checked; a NULL pointer with length 0 is an empty buffer.
 *  - Structs start with `struct_size` (bytes, set by the caller). Single-struct outputs are filled up to min(caller, library) bytes,
 *    so a caller built against an older header keeps working. Arrays are always written with the full layout of HXR_ABI_VERSION.
 *  - Handles are opaque, created by *_new / hxr_tags_parse and released by *_free (NULL accepted). A handle is not thread-safe;
 *    different handles are independent. Input and output buffers must not overlap.
 *  - NOT for the audio callback: calls allocate, take locks inside the allocator and can run for milliseconds. Use from worker threads.
 *  - Call hxr_abi_version() at start-up and refuse to run when it differs from HXR_ABI_VERSION (see hanacx_rs.hpp: hanacx::rs::abiOk()).
 */
#ifndef HANACX_RS_H
#define HANACX_RS_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define HXR_ABI_VERSION 1u

/* ---- status codes ---- */
enum {
    HXR_OK = 0,
    HXR_ERR_NULL = 1,              /* required pointer is NULL */
    HXR_ERR_BAD_ARG = 2,           /* argument out of range / inconsistent / misaligned */
    HXR_ERR_TRUNCATED = 3,         /* input too short */
    HXR_ERR_UNSUPPORTED = 4,       /* unknown container / format */
    HXR_ERR_INVALID = 5,           /* structurally invalid input */
    HXR_ERR_BUFFER_TOO_SMALL = 6,  /* output buffer too small; the needed size is reported through the size out-parameter */
    HXR_ERR_PANIC = 7              /* internal error caught at the boundary (a bug): discard the handle */
};

uint32_t hxr_abi_version(void);
const char* hxr_version_string(void);          /* static, NUL-terminated */
const char* hxr_status_string(int32_t status); /* static, NUL-terminated */

/* ---- loudness: ITU-R BS.1770-4 / EBU R128 + EBU TECH 3342 loudness range + 4x true peak ---- */
typedef struct HxrLoudness HxrLoudness;

typedef struct HxrLoudnessResult {
    uint32_t struct_size;       /* set by the caller before hxr_loudness_result */
    uint32_t reserved;
    double integrated_lufs;     /* gated programme loudness; -inf = silence / shorter than 400 ms */
    double loudness_range_lu;   /* LRA, 0 when not enough programme */
    double momentary_max_lufs;
    double short_term_max_lufs;
    double sample_peak;         /* linear */
    double true_peak;           /* linear, >= sample_peak */
    uint64_t blocks;            /* gating blocks measured */
} HxrLoudnessResult;            /* 64 bytes */

int32_t hxr_loudness_new(uint32_t rate, uint32_t channels, HxrLoudness** out); /* rate 8000..768000, channels 1..8 */
int32_t hxr_loudness_push(HxrLoudness* h, const float* interleaved, size_t frames);
int32_t hxr_loudness_result(const HxrLoudness* h, HxrLoudnessResult* out);
int32_t hxr_loudness_merge(HxrLoudness* dst, const HxrLoudness* src); /* album: pools gating blocks, takes max peaks */
void hxr_loudness_free(HxrLoudness* h);

/* ReplayGain 2.0 gain for a result: -18.0 - integrated_lufs (only meaningful when integrated_lufs is finite). */

typedef struct HxrTrackDesc {
    uint32_t rate;
    uint32_t channels;
    size_t frames;
    const float* samples;
} HxrTrackDesc;

/* n tracks analysed on up to `threads` threads (0 = automatic); per_track[n] and *album are written with struct_size set. */
int32_t hxr_album_loudness(const HxrTrackDesc* tracks, size_t n, uint32_t threads, HxrLoudnessResult* per_track, HxrLoudnessResult* album);

/* ---- tags: ID3v1, ID3v2.2/2.3/2.4, FLAC, Ogg Vorbis/Opus, MP4/M4A; safe on any input ---- */
typedef struct HxrTags HxrTags;

enum { HXR_TAG_TITLE = 0, HXR_TAG_ARTIST = 1, HXR_TAG_ALBUM = 2, HXR_TAG_ALBUM_ARTIST = 3, HXR_TAG_COMPOSER = 4, HXR_TAG_GENRE = 5, HXR_TAG_DATE = 6, HXR_TAG_LYRICS = 7 };

enum {
    HXR_HAS_YEAR = 1u << 0, HXR_HAS_TRACK = 1u << 1, HXR_HAS_TRACK_TOTAL = 1u << 2, HXR_HAS_DISC = 1u << 3, HXR_HAS_DISC_TOTAL = 1u << 4,
    HXR_HAS_SAMPLE_RATE = 1u << 5, HXR_HAS_CHANNELS = 1u << 6, HXR_HAS_BITS = 1u << 7, HXR_HAS_DURATION = 1u << 8,
    HXR_HAS_RG_TRACK_GAIN = 1u << 9, HXR_HAS_RG_TRACK_PEAK = 1u << 10, HXR_HAS_RG_ALBUM_GAIN = 1u << 11, HXR_HAS_RG_ALBUM_PEAK = 1u << 12,
    HXR_HAS_PICTURE = 1u << 13
};

enum { HXR_CONTAINER_UNKNOWN = 0, HXR_CONTAINER_ID3V1 = 1, HXR_CONTAINER_ID3V2 = 2, HXR_CONTAINER_FLAC = 3, HXR_CONTAINER_OGG_VORBIS = 4, HXR_CONTAINER_OGG_OPUS = 5, HXR_CONTAINER_MP4 = 6 };

typedef struct HxrTagsInfo {
    uint32_t struct_size;       /* set by the caller before hxr_tags_info */
    uint32_t container;         /* HXR_CONTAINER_* */
    uint32_t present;           /* HXR_HAS_* bits: which of the fields below are valid */
    uint32_t truncated;         /* non-zero: data damaged / cut short, fields read before that are kept */
    uint32_t year, track, track_total, disc, disc_total, sample_rate, channels, bits_per_sample;
    uint64_t duration_ms;
    double rg_track_gain_db, rg_track_peak, rg_album_gain_db, rg_album_peak; /* ReplayGain 2.0 (-18 LUFS reference) */
    uint32_t picture_len;
    uint32_t picture_kind;      /* 3 = front cover */
} HxrTagsInfo;                  /* 96 bytes */

/* Parses a file image (the whole file, or its first part plus the last 128 bytes). *out is NULL on failure. */
int32_t hxr_tags_parse(const uint8_t* data, size_t len, HxrTags** out);
int32_t hxr_tags_info(const HxrTags* h, HxrTagsInfo* out);
/* UTF-8, NUL-terminated copy. *needed = size including the NUL (0 = field absent). BUFFER_TOO_SMALL when cap < *needed; buf may be
 * NULL with cap == 0 to query the size. */
int32_t hxr_tags_string(const HxrTags* h, uint32_t field, char* buf, size_t cap, size_t* needed);
/* *len always receives the picture size (0 = none). BUFFER_TOO_SMALL when cap < *len. mime / kind are optional. */
int32_t hxr_tags_picture(const HxrTags* h, uint8_t* buf, size_t cap, size_t* len, char* mime, size_t mime_cap, uint32_t* kind);
void hxr_tags_free(HxrTags* h);

/* ---- display helpers ---- */
/* buckets min/max over interleaved audio (channels 1..8, buckets 1..65536); out_min/out_max hold `buckets` floats each. */
int32_t hxr_waveform_overview(const float* interleaved, size_t frames, uint32_t channels, uint32_t buckets, float* out_min, float* out_max);
/* Folds n_mags linear FFT magnitudes (n/2+1 bins) into out_bins log-spaced bands in [f_lo, f_hi], 0 < f_lo < f_hi <= rate/2. */
int32_t hxr_spectrum_log_bins(const float* mags, size_t n_mags, uint32_t rate, double f_lo, double f_hi, float* out, size_t out_bins);

/* ---- FFT / STFT ---- */
typedef struct HxrRealFft HxrRealFft;
int32_t hxr_rfft_new(uint32_t n, HxrRealFft** out);  /* n power of two, 2..2^20 */
int32_t hxr_rfft_forward(HxrRealFft* h, const float* input, float* re, float* im);       /* n -> n/2+1 bins, unnormalised */
int32_t hxr_rfft_inverse(HxrRealFft* h, const float* re, const float* im, float* out);   /* inverse(forward(x)) == x */
void hxr_rfft_free(HxrRealFft* h);

typedef struct HxrStft HxrStft;
int32_t hxr_stft_new(uint32_t n_fft, uint32_t hop, HxrStft** out); /* n_fft power of two 8..65536, hop 1..n_fft/2 */
int32_t hxr_stft_shape(const HxrStft* h, size_t samples, size_t* frames, size_t* bins);
int32_t hxr_stft_forward(HxrStft* h, const float* signal, size_t samples, float* re, float* im, size_t cap); /* frame-major, cap >= frames*bins */
int32_t hxr_stft_inverse(HxrStft* h, const float* re, const float* im, size_t frames, float* out, size_t samples);
void hxr_stft_free(HxrStft* h);

/* ---- stem masks ---- */
/* Soft ratio masks |e_s|^p / sum_k |e_k|^p, estimates stem-major (stems * n values = n_total); out same size; masks sum to 1 per bin. */
int32_t hxr_soft_masks(const float* estimates, size_t n_total, uint32_t stems, float power, float* out);
/* Mono mixture -> stems * samples floats (stems back to back). estimates: stems * frames * bins magnitudes (see hxr_stft_shape).
 * The stems always sum back to the mixture. */
int32_t hxr_separate(HxrStft* h, const float* mixture, size_t samples, const float* estimates, size_t n_estimates, uint32_t stems, float power, float* out);

#ifdef __cplusplus
}  /* extern "C" */
#endif

/* Layout checks: keep in sync with the #[repr(C)] structs in rust/src/ffi.rs. */
#ifdef __cplusplus
static_assert(sizeof(HxrLoudnessResult) == 64, "HxrLoudnessResult layout");
static_assert(sizeof(HxrTagsInfo) == 96, "HxrTagsInfo layout");
static_assert(sizeof(HxrTrackDesc) == 8 + 2 * sizeof(size_t), "HxrTrackDesc layout");
#else
_Static_assert(sizeof(HxrLoudnessResult) == 64, "HxrLoudnessResult layout");
_Static_assert(sizeof(HxrTagsInfo) == 96, "HxrTagsInfo layout");
#endif

#endif /* HANACX_RS_H */
