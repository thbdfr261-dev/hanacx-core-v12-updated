cmake_minimum_required(VERSION 3.16)
project(hanacx_core CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# ---- host build options ---------------------------------------------------------------------------------------------------
#   -DHANACX_SANITIZE=asan   AddressSanitizer + UndefinedBehaviorSanitizer (all tests)
#   -DHANACX_SANITIZE=tsan   ThreadSanitizer (ring / engine / writer / Rust-boundary threads)
#   -DHANACX_WITH_RUST=ON    also build the Rust crate (needs cargo) and run its unit tests + the C++/Rust boundary test
#   -DHANACX_REQUIRE_JNI=ON  fail instead of skipping the engine / JNI-shim tests when a JDK is missing (CI sets it)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()
set(HANACX_SANITIZE "" CACHE STRING "none | asan | tsan")
option(HANACX_WITH_RUST "Build the Rust companion crate and the C++/Rust boundary test" OFF)
option(HANACX_REQUIRE_JNI "Fail at configure time when the JNI headers are missing (otherwise the engine and JNI-shim tests are silently skipped)" OFF)

add_library(hanacx_core INTERFACE)
target_include_directories(hanacx_core INTERFACE include)   # oboe_sink.hpp needs the Android NDK + Oboe; not part of the host build
# Same code-generation policy as the Android build (app/src/main/cpp/CMakeLists.txt). Never -ffast-math: the DSP relies on isfinite() to
# scrub NaN/Inf and on strict IEEE denormal handling.
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(hanacx_core INTERFACE -fno-math-errno -fno-trapping-math -ffunction-sections -fdata-sections)
endif()
if(HANACX_SANITIZE STREQUAL "asan")
  add_compile_options(-fsanitize=address,undefined -fno-sanitize-recover=undefined -fno-omit-frame-pointer -O1 -g)
  add_link_options(-fsanitize=address,undefined)
elseif(HANACX_SANITIZE STREQUAL "tsan")
  add_compile_options(-fsanitize=thread -fno-omit-frame-pointer -O1 -g)
  add_link_options(-fsanitize=thread)
elseif(NOT HANACX_SANITIZE STREQUAL "" AND NOT HANACX_SANITIZE STREQUAL "none")
  message(FATAL_ERROR "HANACX_SANITIZE must be asan, tsan or none")
endif()

enable_testing()
find_package(Threads REQUIRED)

# helper: hanacx_test(<name> <source> [REFERENCE])  -- REFERENCE adds the frozen v11 copy (tests/reference) used by the parity tests
function(hanacx_test name src)
  cmake_parse_arguments(T "REFERENCE" "" "" ${ARGN})
  add_executable(${name} ${src})
  target_link_libraries(${name} hanacx_core Threads::Threads)
  target_compile_options(${name} PRIVATE -Wall -Wextra)
  if(T_REFERENCE)
    target_include_directories(${name} PRIVATE tests/reference)
  endif()
  string(REPLACE "test_" "" _label ${name})
  add_test(NAME ${_label} COMMAND ${name})
endfunction()

hanacx_test(test_core tests/test_core.cpp)
hanacx_test(test_ring tests/test_ring.cpp)
hanacx_test(test_dsp tests/test_dsp.cpp)
hanacx_test(test_posmap tests/test_posmap.cpp)
hanacx_test(test_crossfade tests/test_crossfade.cpp)
hanacx_test(test_resampling_writer tests/test_resampling_writer.cpp)

# Oboe output contract: non-bit-perfect PCM must be finite and bounded in float/I16/24-in-I32,
# with and without dither; the explicit bit-perfect float bypass must preserve samples unchanged.
add_executable(test_oboe_pcm_guard tests/test_oboe_pcm_guard.cpp)
target_include_directories(test_oboe_pcm_guard PRIVATE tests/fake_oboe)
target_link_libraries(test_oboe_pcm_guard hanacx_core Threads::Threads)
target_compile_options(test_oboe_pcm_guard PRIVATE -Wall -Wextra)
add_test(NAME oboe_pcm_guard COMMAND test_oboe_pcm_guard)
# Parity against the frozen v11 implementation: resampler, limiter, ring, spectrum / every DSP module and the whole chain.
hanacx_test(test_core_parity tests/test_core_parity.cpp REFERENCE)
hanacx_test(test_dsp_parity tests/test_dsp_parity.cpp REFERENCE)

# Benchmarks (not tests): run by hand, build with the default Release type. Print v11-vs-new tables.
add_executable(bench_dsp tests/bench_dsp.cpp)
target_link_libraries(bench_dsp hanacx_core)
add_executable(bench_core_modules tests/bench_core_modules.cpp)
target_link_libraries(bench_core_modules hanacx_core Threads::Threads)
target_include_directories(bench_core_modules PRIVATE tests/reference)
add_executable(bench_dsp_modules tests/bench_dsp_modules.cpp)
target_link_libraries(bench_dsp_modules hanacx_core Threads::Threads)
target_include_directories(bench_dsp_modules PRIVATE tests/reference)

# Engine integration test: compiles the real JNI engine (app/src/main/cpp/native_engine.cpp) against a fake Oboe device and a faked JNIEnv.
if(HANACX_REQUIRE_JNI)
  find_package(JNI REQUIRED)
else()
  find_package(JNI QUIET)
endif()
if(JNI_FOUND)
  add_executable(test_engine tests/test_engine.cpp)
  target_include_directories(test_engine PRIVATE tests/fake_oboe tests/fake_android ${JNI_INCLUDE_DIRS})
  target_link_libraries(test_engine hanacx_core Threads::Threads)
  target_compile_options(test_engine PRIVATE -Wall -Wextra)
  add_test(NAME engine COMMAND test_engine)
  # Real-time safety: the audio callback of the real engine must not malloc / free / lock / sleep (tests/rt_guard.hpp interposes glibc,
  # so Linux only, and never together with a sanitizer that interposes the same symbols). Skipped silently under asan/tsan and on non-Linux hosts.
  if(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND (HANACX_SANITIZE STREQUAL "" OR HANACX_SANITIZE STREQUAL "none"))
    add_executable(test_rt_safety tests/test_rt_safety.cpp)
    target_include_directories(test_rt_safety PRIVATE tests/fake_oboe tests/fake_android ${JNI_INCLUDE_DIRS})
    target_link_libraries(test_rt_safety hanacx_core Threads::Threads ${CMAKE_DL_LIBS})
    target_compile_options(test_rt_safety PRIVATE -Wall -Wextra)
    add_test(NAME rt_safety COMMAND test_rt_safety)
  endif()
  # JNI shim of the Rust bridge, built without Rust: every entry point must be a stub (the Kotlin side ships in both configurations)
  add_executable(test_native_analysis_stub tests/test_native_analysis_stub.cpp)
  target_include_directories(test_native_analysis_stub PRIVATE ${JNI_INCLUDE_DIRS})
  target_link_libraries(test_native_analysis_stub hanacx_core)
  target_compile_options(test_native_analysis_stub PRIVATE -Wall -Wextra)
  add_test(NAME native_analysis_stub COMMAND test_native_analysis_stub)
endif()

# ---- Rust companion crate (optional) ----------------------------------------------------------------------------------------
if(HANACX_WITH_RUST)
  find_program(HANACX_CARGO cargo REQUIRED)
  set(HANACX_RUST_DIR ${CMAKE_CURRENT_SOURCE_DIR}/rust)
  set(HANACX_RUST_TARGET_DIR ${CMAKE_BINARY_DIR}/rust-target)
  set(HANACX_RUST_LIB ${HANACX_RUST_TARGET_DIR}/release/libhanacx_rs.a)
  file(GLOB_RECURSE HANACX_RUST_SOURCES CONFIGURE_DEPENDS ${HANACX_RUST_DIR}/src/*.rs ${HANACX_RUST_DIR}/Cargo.toml ${HANACX_RUST_DIR}/Cargo.lock)
  add_custom_command(
    OUTPUT ${HANACX_RUST_LIB}
    COMMAND ${CMAKE_COMMAND} -E env CARGO_TARGET_DIR=${HANACX_RUST_TARGET_DIR} ${HANACX_CARGO} build --release --locked --offline --manifest-path ${HANACX_RUST_DIR}/Cargo.toml
    DEPENDS ${HANACX_RUST_SOURCES}
    COMMENT "cargo build --release (hanacx-rs)"
    VERBATIM)
  add_custom_target(hanacx_rs_build DEPENDS ${HANACX_RUST_LIB})
  add_library(hanacx_rs STATIC IMPORTED GLOBAL)
  set_target_properties(hanacx_rs PROPERTIES IMPORTED_LOCATION ${HANACX_RUST_LIB})
  add_dependencies(hanacx_rs hanacx_rs_build)
  target_link_libraries(hanacx_rs INTERFACE Threads::Threads ${CMAKE_DL_LIBS} m)

  add_executable(test_rust_ffi tests/test_rust_ffi.cpp)
  target_link_libraries(test_rust_ffi hanacx_core hanacx_rs Threads::Threads)
  target_compile_options(test_rust_ffi PRIVATE -Wall -Wextra)
  add_test(NAME rust_ffi COMMAND test_rust_ffi)
  if(JNI_FOUND)   # the real JNI shim (app/src/main/cpp/native_analysis.cpp) against a faked JNIEnv, Rust linked
    add_executable(test_native_analysis tests/test_native_analysis.cpp)
    target_include_directories(test_native_analysis PRIVATE ${JNI_INCLUDE_DIRS})
    target_link_libraries(test_native_analysis hanacx_core hanacx_rs Threads::Threads)
    target_compile_options(test_native_analysis PRIVATE -Wall -Wextra)
    add_test(NAME native_analysis COMMAND test_native_analysis)
  endif()
  # the crate's own unit tests (release and debug: debug has overflow checks on), formatting and lints
  add_test(NAME rust_unit_release COMMAND ${CMAKE_COMMAND} -E env CARGO_TARGET_DIR=${HANACX_RUST_TARGET_DIR}/test ${HANACX_CARGO} test --release --locked --offline --manifest-path ${HANACX_RUST_DIR}/Cargo.toml)
  add_test(NAME rust_unit_debug COMMAND ${CMAKE_COMMAND} -E env CARGO_TARGET_DIR=${HANACX_RUST_TARGET_DIR}/test ${HANACX_CARGO} test --locked --offline --manifest-path ${HANACX_RUST_DIR}/Cargo.toml)
endif()
