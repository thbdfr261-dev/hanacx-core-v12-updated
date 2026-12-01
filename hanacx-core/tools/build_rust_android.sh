#!/usr/bin/env bash
# Builds the Rust companion crate (rust/) as a static library for each Android ABI:
#   <out>/<abi>/libhanacx_rs.a      (arm64-v8a, armeabi-v7a, x86_64 by default)
# Called by app/build.gradle.kts (task buildRust); can be run by hand.
#
#   tools/build_rust_android.sh [--out DIR] [--abis "arm64-v8a armeabi-v7a x86_64"] [--api 26] [--ndk DIR] [--dry-run]
#
# The crate has no C dependencies and a staticlib needs no linker, so the NDK is optional here: when it is found its clang is exported as the
# target linker (only used if someone later adds a cdylib / build script), otherwise the build simply proceeds. Rust targets are installed
# through rustup when missing. The output file is only replaced when its content changed, so CMake does not relink for nothing.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/app/build/rust"
ABIS="arm64-v8a armeabi-v7a x86_64"
API=26
NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
DRY=0

while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="$2"; shift 2 ;;
    --abis) ABIS="$2"; shift 2 ;;
    --api) API="$2"; shift 2 ;;
    --ndk) NDK="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

run() { if [ "$DRY" = 1 ]; then printf '+'; printf ' %q' "$@"; printf '\n'; else "$@"; fi; }

# ---- locate the NDK (optional) ----
sdk_from_local_properties() { [ -f "$ROOT/local.properties" ] && sed -n 's/^sdk\.dir=//p' "$ROOT/local.properties" | head -1 | sed 's/\\\\/\//g; s/\\:/:/g'; }
if [ -z "$NDK" ]; then
  for sdk in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$(sdk_from_local_properties)"; do
    if [ -n "$sdk" ] && [ -d "$sdk/ndk" ]; then
      cand="$(ls -1d "$sdk"/ndk/*/ 2>/dev/null | sort -V | tail -1 || true)"
      if [ -n "$cand" ]; then NDK="${cand%/}"; break; fi
    fi
  done
fi
case "$(uname -s)" in
  Linux) HOST_TAG=linux-x86_64; EXT="" ;;
  Darwin) HOST_TAG=darwin-x86_64; EXT="" ;;
  MINGW*|MSYS*|CYGWIN*) HOST_TAG=windows-x86_64; EXT=".cmd" ;;
  *) HOST_TAG=""; EXT="" ;;
esac
TOOLBIN=""
if [ -n "$NDK" ] && [ -n "$HOST_TAG" ] && [ -d "$NDK/toolchains/llvm/prebuilt/$HOST_TAG/bin" ]; then
  TOOLBIN="$NDK/toolchains/llvm/prebuilt/$HOST_TAG/bin"
  echo "NDK: $NDK"
else
  echo "NDK not found: continuing without it (not needed for a staticlib)"
fi

command -v cargo >/dev/null 2>&1 || { echo "cargo not found: install Rust (https://rustup.rs) or build with -PskipRust=true" >&2; exit 1; }

CARGO_OUT="$OUT/cargo-target"
for abi in $ABIS; do
  case "$abi" in
    arm64-v8a)   triple=aarch64-linux-android;   clang="aarch64-linux-android$API-clang" ;;
    armeabi-v7a) triple=armv7-linux-androideabi; clang="armv7a-linux-androideabi$API-clang" ;;
    x86_64)      triple=x86_64-linux-android;    clang="x86_64-linux-android$API-clang" ;;
    x86)         triple=i686-linux-android;      clang="i686-linux-android$API-clang" ;;
    *) echo "unsupported ABI: $abi" >&2; exit 2 ;;
  esac
  if ! rustup target list --installed 2>/dev/null | grep -qx "$triple"; then
    command -v rustup >/dev/null 2>&1 || { echo "Rust target $triple is not installed and rustup is not available" >&2; exit 1; }
    run rustup target add "$triple"
  fi
  upper="$(echo "$triple" | tr 'a-z-' 'A-Z_')"
  lower="$(echo "$triple" | tr '-' '_')"
  envs=("CARGO_TARGET_DIR=$CARGO_OUT")
  if [ -n "$TOOLBIN" ]; then
    envs+=("CARGO_TARGET_${upper}_LINKER=$TOOLBIN/$clang$EXT" "CC_${lower}=$TOOLBIN/$clang$EXT" "AR_${lower}=$TOOLBIN/llvm-ar$EXT")
  fi
  echo "== $abi ($triple)"
  run env "${envs[@]}" cargo build --release --locked --offline --target "$triple" --manifest-path "$ROOT/rust/Cargo.toml"
  src="$CARGO_OUT/$triple/release/libhanacx_rs.a"
  dst="$OUT/$abi/libhanacx_rs.a"
  if [ "$DRY" = 1 ]; then echo "+ install $src -> $dst"; continue; fi
  [ -f "$src" ] || { echo "build did not produce $src" >&2; exit 1; }
  mkdir -p "$OUT/$abi"
  if ! cmp -s "$src" "$dst" 2>/dev/null; then cp "$src" "$dst"; echo "updated $dst"; else echo "unchanged $dst"; fi
done
