# HANAC-X Full System Intelligence Audit

## Purpose

The in-app audit is a read-only runtime diagnostic. It does not replace source review, CI, or physical-device testing. It reports only evidence available to the running app and labels unavailable checks as NOT_TESTED.

## Coverage

| Module | Runtime evidence | Important limitation |
|---|---|---|
| Application & UI | Main viewport, four navigation controls, tab/settings entry points, duplicate IDs, accessible button names, document language | Does not validate every screen size or visual state |
| Music Library | Track state, import callback, SAF methods, IndexedDB adapter | Does not rescan or read user files |
| Radio | State, directory/play handlers, stream recovery module | Does not ping stations or start a stream |
| Playback & Routing | Web media state when applicable, AudioContext, Native state when already active | Does not prove physical audible output |
| DSP & Sound Lab | DSP state, sync entry point, EQ vector, backend adapter, Native meters when Native playback is active | Does not change parameters or inject test tones |
| Android Integration | SDK/app version, notification and record-audio permission state, persisted SAF grants, bridge version, native event trace | Does not request permissions or enumerate file contents |
| Settings & Persistence | Theme state, localStorage availability, media database adapter | Does not write or delete settings |
| Performance & Stability | Navigation timing, bounded uncaught error/rejection observations, heap telemetry when exposed | Does not benchmark real-time audio deadlines |
| Security & Privacy | CSP directives, script origins, backup and cleartext policy, metadata-only scope | Not a complete MASVS/MASTG penetration test |
| Build & Release | Debuggable flag and app version metadata | CI and full repository review remain external |

## Status semantics

- PASS: the specific observable check returned expected evidence.
- WARNING: a risk, mismatch, or incomplete hardening was observed.
- FAIL: a required runtime structure is missing or a concrete runtime contradiction was detected.
- NOT_TESTED: evidence is unavailable in this session or the check requires an external/manual test.

Overall precedence: FAIL, then WARNING, then PARTIAL when any checks remain untested, otherwise PASS.

## Safety boundaries

- No playback start/stop/seek, folder scan, permission request, network probe, setting change, DSP change, or test tone.
- Diagnostic events are bounded metadata only. No PCM, microphone samples, or audio buffers are collected.
- Runtime errors are observed only after this module has loaded.
- CI must be checked against the exact source commit and GitHub Actions run; an APK cannot prove its own CI result.
- Player state cannot prove sound reaches a speaker, USB DAC, wired output, or Bluetooth device.

## Reference standards

- Android Core App Quality: https://developer.android.com/docs/quality-guidelines/core-app-quality
- Android app testing fundamentals: https://developer.android.com/training/testing/fundamentals
- OWASP MASVS: https://mas.owasp.org/MASVS/
- OWASP MASTG: https://mas.owasp.org/MASTG/
