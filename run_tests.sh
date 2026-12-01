#!/usr/bin/env bash
# One-shot test runner for HANAC-X core v12 (Linux / macOS host).
#   ./run_tests.sh          release build + ctest, Rust fmt / clippy / tests          (about 3-6 min)
#   ./run_tests.sh full     the above + AddressSanitizer/UBSan and ThreadSanitizer builds (about 15-25 min)
# Needs: cmake, a C++17 compiler, a JDK (jni.h). Rust steps need cargo (stable); they are skipped with a warning when it is missing.
# Every step logs to test-logs/<step>.log; the summary at the end says exactly which step failed. Exit code 0 only if nothing failed.
set -u
cd "$(dirname "$0")"
MODE="${1:-quick}"
mkdir -p test-logs
declare -a NAMES RESULTS
JOBS="$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)"

step() {   # step <name> <command...>
  local name="$1"; shift
  printf '>> %-34s ' "$name"
  if "$@" > "test-logs/$name.log" 2>&1; then echo "OK"; NAMES+=("$name"); RESULTS+=("PASS")
  else echo "FAILED  (see test-logs/$name.log)"; NAMES+=("$name"); RESULTS+=("FAIL"); fi
}
skip() { printf '>> %-34s SKIPPED (%s)\n' "$1" "$2"; NAMES+=("$1"); RESULTS+=("SKIP"); }

command -v cmake >/dev/null || { echo "cmake not found: install it first (apt install cmake build-essential default-jdk)"; exit 2; }
HAVE_CARGO=0; command -v cargo >/dev/null && HAVE_CARGO=1
RUST_OPT=OFF; [ "$HAVE_CARGO" = 1 ] && RUST_OPT=ON
JNI_OPT=ON   # REQUIRE_JNI=ON makes a missing JDK a hard error instead of silently skipping the engine tests

cfg_build_test() {   # <name> <build dir> <cmake args...>
  local name="$1" dir="$2"; shift 2
  step "$name-configure" cmake -B "$dir" -DHANACX_WITH_RUST=$RUST_OPT -DHANACX_REQUIRE_JNI=$JNI_OPT "$@"
  step "$name-build"     cmake --build "$dir" -j "$JOBS"
  step "$name-ctest"     ctest --test-dir "$dir" --output-on-failure --timeout 900
}

cfg_build_test release build-release -DCMAKE_BUILD_TYPE=Release

# The new tests must actually be registered (a silent skip would look like a pass)
step "tests-registered" bash -c "ctest --test-dir build-release -N | grep -q 'rt_safety' && ctest --test-dir build-release -N | grep -q 'dsp_parity'"

if [ "$HAVE_CARGO" = 1 ]; then
  step rust-fmt     bash -c "cd rust && cargo fmt --check"
  step rust-clippy  bash -c "cd rust && cargo clippy --locked --all-targets -- -D warnings"
  step rust-channel-layouts bash -c "cd rust && cargo test --locked channel_layouts"
  step rust-test-debug   bash -c "cd rust && cargo test --locked"
  step rust-test-release bash -c "cd rust && cargo test --locked --release"
else
  for s in rust-fmt rust-clippy rust-channel-layouts rust-test-debug rust-test-release; do skip "$s" "cargo not installed"; done
fi

if [ "$MODE" = "full" ]; then
  cfg_build_test asan build-asan -DCMAKE_BUILD_TYPE=Debug -DHANACX_SANITIZE=asan
  cfg_build_test tsan build-tsan -DCMAKE_BUILD_TYPE=Debug -DHANACX_SANITIZE=tsan   # on kernels with high ASLR entropy: sudo sysctl vm.mmap_rnd_bits=28
fi

echo; echo "================ SUMMARY ================"
fail=0
for i in "${!NAMES[@]}"; do printf '%-6s %s\n' "${RESULTS[$i]}" "${NAMES[$i]}"; [ "${RESULTS[$i]}" = FAIL ] && fail=1; done
if [ $fail = 0 ]; then echo "ALL PASSED (skips are listed above)"; else echo "FAILURES: send me the test-logs/<step>.log of each FAIL line"; fi
exit $fail
