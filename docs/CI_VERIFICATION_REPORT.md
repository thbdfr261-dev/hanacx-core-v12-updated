# CI Verification Report

## Verified revision

- Repository: `ravisut3203-ctrl/hanacx-core-v12-updated`
- Branch: `main`
- Tested commit: `282bfba0279ad815782bfced40f28dafe5ca9423`
- Commit URL: https://github.com/ravisut3203-ctrl/hanacx-core-v12-updated/commit/282bfba0279ad815782bfced40f28dafe5ca9423
- Report recorded: 2026-12-01

This first record preserves the exact results for the commit above. Follow-up runs are recorded below with their own source baseline and run IDs.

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

## Follow-up verification for the current source baseline

The current `main` commit is `9710e6a3172cf7fccc7e8c68b34c20c7fc624f67`. The comparison against source baseline `e782bbea006d6ca24c3f07c3c7c743220c800346` shows only the addition of `docs/SYSTEM_AUDIT_PHASE1.md`; application and native source are unchanged.

For source baseline `e782bbea006d6ca24c3f07c3c7c743220c800346`:
- CI run [46653512511](https://github.com/ravisut3203-ctrl/hanacx-core-v12-updated/actions/runs/46653512511): all eight jobs completed successfully.
- Android APK run [46653512589](https://github.com/ravisut3203-ctrl/hanacx-core-v12-updated/actions/runs/46653512589): the `build` job completed successfully.

For current `main` commit `9710e6a3172cf7fccc7e8c68b34c20c7fc624f67`:
- CI run [46658463829](https://github.com/ravisut3203-ctrl/hanacx-core-v12-updated/actions/runs/46658463829): all eight jobs completed successfully.
- Android APK run [46658464069](https://github.com/ravisut3203-ctrl/hanacx-core-v12-updated/actions/runs/46658464069): the `build` job completed successfully.

These results verify CI, Android target compilation, Gradle APK build, and linking for the stated revisions. They do not certify physical-device playback or audio capture.

## Recorded fix associated with this verification

The tested commit fixes Kotlin runtime standard-library classpath resolution in `tools/test_native_analysis_jvm.sh`. It resolves the `kotlinc` executable through symlinks before locating the Kotlin standard library and fails explicitly if the expected JAR is missing.

## Scope and limitations

- These results confirm that the listed GitHub Actions jobs and the Android APK build succeeded for the recorded commit.
- They do **not** certify audio quality, playback-capture behavior, DSP output, device compatibility, or successful installation/runtime on every physical Android device.
- Physical-device testing must be recorded separately with the device model, Android version, test steps, and observed results.
- A ZIP downloaded from `main` after this report is committed will contain this report. A ZIP downloaded earlier will not be updated retroactively.
- GitHub Actions run pages remain the authoritative source for full logs and job details.
