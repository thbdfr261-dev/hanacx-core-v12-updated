// HANAC-X core — pick the stream sample rate so the file is NOT resampled whenever the device allows.
#pragma once
#include <algorithm>
#include <vector>

namespace hanacx_v11 {

struct RatePick {
    int  rate = 48000;
    bool exact = false;           // device runs at the file's native rate (bit-perfect candidate)
    bool needsResample = true;    // anything other than exact
    bool integerMultiple = false; // cleaner upsample (2x/4x) when not exact
    bool unknown = false;         // device rates not reported: we ask for native, outcome must be read back from the stream
};

inline RatePick pickOutputRate(int fileRate, std::vector<int> supported) {
    RatePick r;
    supported.erase(std::remove_if(supported.begin(), supported.end(), [](int s) { return s <= 0; }), supported.end());
    if (fileRate <= 0) fileRate = 48000;
    if (supported.empty()) { r.rate = fileRate; r.unknown = true; r.needsResample = false; return r; }
    for (int s : supported) if (s == fileRate) { r.rate = s; r.exact = true; r.needsResample = false; return r; }
    int best = 0;
    for (int s : supported) if (s > fileRate && s % fileRate == 0 && (best == 0 || s < best)) best = s;
    if (best) { r.rate = best; r.integerMultiple = true; return r; }
    const int fam = (fileRate % 44100 == 0) ? 44100 : (fileRate % 48000 == 0) ? 48000 : 0;
    if (fam) for (int s : supported) if (s % fam == 0 && s > fileRate && (best == 0 || s < best)) best = s;
    if (best) { r.rate = best; return r; }
    for (int s : supported) if (s > fileRate && (best == 0 || s < best)) best = s;
    if (!best) for (int s : supported) if (s > best) best = s;
    r.rate = best;
    return r;
}

} // namespace hanacx_v11
