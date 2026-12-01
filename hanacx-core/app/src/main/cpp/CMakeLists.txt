cmake_minimum_required(VERSION 3.22)
project(hanacx_jni CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Oboe comes from the Gradle dependency com.google.oboe:oboe (prefab) -> needs buildFeatures.prefab = true
find_package(oboe REQUIRED CONFIG)

# the header-only core lives at the repo root: <repo>/include
get_filename_component(HANACX_INCLUDE "${CMAKE_CURRENT_LIST_DIR}/../../../../include" ABSOLUTE)

add_library(hanacx_jni SHARED native_engine.cpp native_analysis.cpp)
target_include_directories(hanacx_jni PRIVATE ${HANACX_INCLUDE})

# Code generation (measured on the host with the same flags, see docs/PERFORMANCE.md):
#  -O3, thin LTO         the DSP loops are header-only; LTO lets the JNI layer inline them
#  -fno-math-errno, -fno-trapping-math   libm calls become plain instructions; no FP trap bookkeeping
#  NEVER -ffast-math     the chain scrubs NaN/Inf with isfinite() and relies on exact IEEE denormal handling
#  -fvisibility=hidden   only the JNI entry points (JNIEXPORT) are exported
target_compile_options(hanacx_jni PRIVATE -Wall -Wextra -O3 -flto=thin -fno-math-errno -fno-trapping-math
                                          -ffunction-sections -fdata-sections -fvisibility=hidden)
# max-page-size=16384: Android 15+ devices with 16 KB pages refuse to load libraries aligned to 4 KB (Google Play requires it from Nov 2025)
target_link_options(hanacx_jni PRIVATE -flto=thin -Wl,--gc-sections -Wl,--exclude-libs,ALL -Wl,-z,max-page-size=16384)
target_link_libraries(hanacx_jni oboe::oboe log android m dl)

# ---- optional Rust companion library (offline analysis: loudness / ReplayGain, tag parsing, waveform) -------------------------------
# app/build.gradle.kts builds <HANACX_RUST_ROOT>/<abi>/libhanacx_rs.a with tools/build_rust_android.sh and passes the root here.
# Without it the JNI shim compiles to stubs and NativeAnalysis.available is false (the app behaves exactly as before).
set(HANACX_RUST_ROOT "" CACHE PATH "Directory holding <abi>/libhanacx_rs.a (empty = build without Rust)")
if(HANACX_RUST_ROOT)
  set(HANACX_RUST_LIB "${HANACX_RUST_ROOT}/${ANDROID_ABI}/libhanacx_rs.a")
  if(NOT EXISTS "${HANACX_RUST_LIB}")
    message(FATAL_ERROR "HANACX_RUST_ROOT is set but ${HANACX_RUST_LIB} does not exist (run tools/build_rust_android.sh or pass -PskipRust=true to Gradle)")
  endif()
  add_library(hanacx_rs STATIC IMPORTED)
  set_target_properties(hanacx_rs PROPERTIES IMPORTED_LOCATION "${HANACX_RUST_LIB}")
  target_compile_definitions(hanacx_jni PRIVATE HANACX_WITH_RUST=1)
  target_link_libraries(hanacx_jni hanacx_rs)
  message(STATUS "hanacx_jni: Rust companion library linked (${HANACX_RUST_LIB})")
else()
  message(STATUS "hanacx_jni: built WITHOUT the Rust companion library")
endif()
