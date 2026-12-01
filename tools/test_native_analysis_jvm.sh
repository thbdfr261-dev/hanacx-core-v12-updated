#!/usr/bin/env bash
# Runs the real Kotlin wrapper + real JNI shim + Rust library on a real JVM with -Xcheck:jni (see tests/jvm/NativeAnalysisJvmTest.kt).
# Needs: JDK (javac + jni.h), cargo, g++, and a Kotlin compiler: `kotlinc` on PATH, or the kotlin-compiler-embeddable jar that ships inside a
# Gradle distribution (found next to `gradle`). Without a Kotlin compiler the script says SKIP and exits 0 (HANACX_REQUIRE_KOTLIN=1 makes it fail).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
JH="${JAVA_HOME:-$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")}"
CXX="${CXX:-g++}"

# The standalone kotlinc may be newer than the Android Gradle plugin. Do not pin
# -language-version here: Kotlin 2.4 removed language version 1.9; use the installed
# compiler's default while keeping the JVM bytecode target fixed at 17.

compile_kotlin() {   # compile_kotlin <outdir> <classpath> <files...>
  local out="$1" cp="$2"; shift 2
  if command -v kotlinc >/dev/null 2>&1; then
    kotlinc -no-reflect -jvm-target 17 -cp "$cp" -d "$out" "$@"
    return
  fi
  local g lib; g="$(command -v gradle || true)"
  [ -n "$g" ] && lib="$(dirname "$(dirname "$(readlink -f "$g")")")/lib" || lib=""
  if [ -n "$lib" ] && ls "$lib"/kotlin-compiler-embeddable-*.jar >/dev/null 2>&1; then
    local v j kcp; j="$(ls "$lib"/kotlin-compiler-embeddable-*.jar | head -1)"; v="${j##*kotlin-compiler-embeddable-}"; v="${v%.jar}"
    kcp="$j:$lib/kotlin-stdlib-$v.jar:$lib/kotlin-script-runtime-$v.jar:$lib/kotlin-reflect-$v.jar:$lib/kotlin-daemon-embeddable-$v.jar"
    kcp="$kcp:$(ls "$lib"/trove4j-*.jar | head -1):$(ls "$lib"/annotations-*.jar | head -1):$(ls "$lib"/kotlinx-coroutines-core-jvm-*.jar | head -1)"
    java -cp "$kcp" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -cp "$lib/kotlin-stdlib-$v.jar:$cp" -jvm-target 17 -d "$out" "$@"
    STDLIB="$lib/kotlin-stdlib-$v.jar"
    return
  fi
  if [ "${HANACX_REQUIRE_KOTLIN:-0}" = 1 ]; then echo "no Kotlin compiler found" >&2; exit 1; fi
  echo "SKIP: no Kotlin compiler (install kotlinc, or put gradle on PATH)"; exit 0
}

mkdir -p "$WORK/classes" "$WORK/lib"
echo "== Rust"; CARGO_TARGET_DIR="$WORK/cargo" cargo build --release --locked --offline --manifest-path "$ROOT/rust/Cargo.toml" 2>&1 | tail -1
echo "== libhanacx_jni.so (real shim + Rust)"
"$CXX" -std=c++17 -O2 -shared -fPIC -DHANACX_WITH_RUST=1 -I"$ROOT/include" -I"$JH/include" -I"$JH/include/linux" \
  "$ROOT/app/src/main/cpp/native_analysis.cpp" "$WORK/cargo/release/libhanacx_rs.a" -lpthread -ldl -lm -o "$WORK/lib/libhanacx_jni.so"
echo "== Kotlin + stubs"
javac -d "$WORK/classes" "$ROOT"/tests/jvm/stubs/org/json/*.java
STDLIB=""
compile_kotlin "$WORK/classes" "$WORK/classes" "$ROOT/app/src/main/java/com/hanacx/player/audio/NativeAnalysis.kt" "$ROOT/tests/jvm/NativeAnalysisJvmTest.kt"
if [ -z "$STDLIB" ]; then
  # Resolve symlinks first: on Linux runners /usr/bin/kotlinc may point into
  # /usr/share/kotlin/kotlinc, so deriving lib/ from the PATH entry is wrong.
  KOTLINC_BIN="$(readlink -f "$(command -v kotlinc)")"
  KOTLIN_HOME="$(cd "$(dirname "$KOTLINC_BIN")/.." && pwd)"
  STDLIB="$KOTLIN_HOME/lib/kotlin-stdlib.jar"
fi
if [ ! -f "$STDLIB" ]; then
  echo "Kotlin runtime stdlib not found: $STDLIB" >&2
  exit 1
fi
echo "== run (java -Xcheck:jni)"
java -Xcheck:jni -Djava.library.path="$WORK/lib" -cp "$WORK/classes:$STDLIB" NativeAnalysisJvmTestKt 2>&1 | tee "$WORK/out.txt" | grep -v "^Picked up"
grep -q "^ALL PASSED" "$WORK/out.txt" && ! grep -qi "WARNING in native method" "$WORK/out.txt"
