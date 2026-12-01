# CI Verification Report

## Verified revision

- Repository: `ravisut3203-ctrl/hanacx-core-v12-updated`
- Branch: `main`
- Tested commit: `282bfba0279ad815782bfced40f28dafe5ca9423`
- Commit URL: https://github.com/ravisut3203-ctrl/hanacx-core-v12-updated/commit/282bfba0279ad815782bfced40f28dafe5ca9423
- Report recorded: 2026-12-01

This report records the GitHub Actions results observed for the exact commit above. It does not claim that later commits have been tested.

## CI workflow

- Workflow run ID: `46642066108`
- Result: **completed — success**
- Run URL: https://github.com/ravisut3203-ctrl/hanacx-core-v12-updated/actions/runs/46642066108

All 8 jobs completed successfully:

| Job | Result |
|---|---|
| web-patch | success |
| rust (1.77) | success |
| native (release-clang) | success |
| rust-android-targets | success |
| native (tsan) | success |
| native (release-gcc) | success |
| rust (stable) | success |
| native (asan-ubsan) | success |

## Android APK build

- Workflow run ID: `46642066212`
- Result: **completed — success**
- Job: `build`
- Run URL: https://github.com/ravisut3203-ctrl/hanacx-core-v12-updated/actions/runs/46642066212

Both workflow runs report the same tested commit SHA:
`282bfba0279ad815782bfced40f28dafe5ca9423`.

## Recorded fix associated with this verification

The tested commit fixes Kotlin runtime standard-library classpath resolution in `tools/test_native_analysis_jvm.sh`. It resolves the `kotlinc` executable through symlinks before locating the Kotlin standard library and fails explicitly if the expected JAR is missing.

## Scope and limitations

- These results confirm that the listed GitHub Actions jobs and the Android APK build succeeded for the recorded commit.
- They do **not** certify audio quality, playback-capture behavior, DSP output, device compatibility, or successful installation/runtime on every physical Android device.
- Physical-device testing must be recorded separately with the device model, Android version, test steps, and observed results.
- A ZIP downloaded from `main` after this report is committed will contain this report. A ZIP downloaded earlier will not be updated retroactively.
- GitHub Actions run pages remain the authoritative source for full logs and job details.
