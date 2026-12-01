# Third-party notices

HANAC-X Core itself is Apache-2.0 (see `LICENSE`). It uses or bundles the following components, each under its own license.

| Component | Where | License |
|---|---|---|
| Oboe 1.9.0 (Google) | Gradle dependency, native audio output | Apache-2.0 |
| Tailwind CSS 3.4.17 (Play build) | `app/src/main/assets/vendor/tailwind-3.4.17.js` | MIT, (c) Tailwind Labs, Inc. |
| Lucide 0.454.0 | `app/src/main/assets/vendor/lucide-0.454.0.min.js` | ISC, (c) Lucide Contributors (parts derived from Feather, MIT, (c) Cole Bemis) |
| IBM Plex Mono / IBM Plex Sans Thai | `app/src/main/assets/vendor/fonts/` (fetched by `tools/fetch_vendor.py`) | SIL Open Font License 1.1, (c) IBM Corp. |
| Inter | same | SIL Open Font License 1.1, (c) The Inter Project Authors |

The vendored JavaScript files keep their original license headers; do not strip them when updating. Before publishing a release that includes the font files, add the OFL text and copyright lines shipped with those fonts (from their upstream repositories) next to `vendor/fonts/`.
