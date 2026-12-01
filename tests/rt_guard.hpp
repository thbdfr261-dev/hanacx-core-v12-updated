// Real-time safety guard for host tests (glibc / Linux).
// While a thread is inside an RtScope, every call that is not allowed on an audio thread is recorded:
//   - heap: malloc / calloc / realloc / free / posix_memalign / aligned_alloc / memalign (operator new/delete go through malloc)
//   - blocking: pthread_mutex_lock, pthread_rwlock_*lock, pthread_cond_wait / timedwait, sleep / usleep / nanosleep
// Calls made outside an RtScope pass straight through, so the control thread and the test harness are unaffected.
// pthread_mutex_trylock is NOT flagged (it never blocks).
//
// Include this header FIRST in exactly one translation unit (it defines the interposers), before anything that allocates.
// Do not combine with -fsanitize=address/thread: they interpose the same symbols. CMake only builds the rt test without sanitizers.
// The interposers are defined in the executable, so the dynamic linker resolves libc / libstdc++ callers to them.
#pragma once
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <dlfcn.h>
#include <execinfo.h>
#include <pthread.h>
#include <time.h>
#include <unistd.h>
#if defined(__x86_64__) || defined(__i386__)
#include <mm_malloc.h>   // declares posix_memalign (clang: without noexcept). Must come BEFORE our definition below or clang rejects the redeclaration
#endif
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>

extern "C" {
void* __libc_malloc(size_t);
void* __libc_calloc(size_t, size_t);
void* __libc_realloc(void*, size_t);
void* __libc_memalign(size_t, size_t);
void __libc_free(void*);
}

namespace hanacx_rt {

enum Kind { kMalloc, kFree, kMutex, kRwlock, kCond, kSleep, kKinds };
inline const char* kindName(int k) {
    static const char* n[kKinds] = {"malloc/calloc/realloc/memalign", "free", "pthread_mutex_lock", "pthread_rwlock_*lock", "pthread_cond_wait", "sleep/usleep/nanosleep"};
    return n[k];
}

struct State {
    std::atomic<unsigned long> count[kKinds];
    std::atomic<unsigned long> callbacks{0};         // RtScopes entered (so a test can prove the audio thread really ran)
    std::atomic<int> reported{0};                    // stack traces printed so far (capped)
    std::atomic<bool> quiet{false};                  // true: count only, print nothing (used while the detector tests itself)
    State() { for (auto& c : count) c.store(0); }
};
inline State& state() { static State s; return s; }
inline thread_local int tlDepth = 0;                 // > 0: this thread is "real-time"
inline thread_local bool tlInHook = false;           // guards against recursion while we print

inline unsigned long total() { unsigned long t = 0; for (auto& c : state().count) t += c.load(); return t; }
inline void reset() { for (auto& c : state().count) c.store(0); state().reported.store(0); }

inline void violation(Kind k) {
    if (tlDepth <= 0 || tlInHook) return;
    tlInHook = true;
    state().count[k].fetch_add(1, std::memory_order_relaxed);
    if (!state().quiet.load(std::memory_order_relaxed) && state().reported.fetch_add(1, std::memory_order_relaxed) < 6) {                 // first few offenders get a stack trace
        void* bt[24]; const int n = backtrace(bt, 24);
        std::fprintf(stderr, "[rt_guard] %s on the audio thread. Stack:\n", kindName(k));
        backtrace_symbols_fd(bt, n, 2);
    }
    tlInHook = false;
}

// RAII: mark the current thread real-time for the lifetime of the object.
struct Scope {
    Scope() { ++tlDepth; state().callbacks.fetch_add(1, std::memory_order_relaxed); }
    ~Scope() { --tlDepth; }
    Scope(const Scope&) = delete; Scope& operator=(const Scope&) = delete;
};
// Deliberately suspends checking (e.g. around a known, accepted call). Keep uses of this to a minimum and say why.
struct Allow {
    int saved; Allow() : saved(tlDepth) { tlDepth = 0; } ~Allow() { tlDepth = saved; }
    Allow(const Allow&) = delete; Allow& operator=(const Allow&) = delete;
};

// Resolve the real libc functions before main() so dlsym never runs on the audio thread.
struct Real {
    int (*mutexLock)(pthread_mutex_t*) = nullptr;
    int (*rwRd)(pthread_rwlock_t*) = nullptr; int (*rwWr)(pthread_rwlock_t*) = nullptr;
    int (*condWait)(pthread_cond_t*, pthread_mutex_t*) = nullptr;
    int (*condTimed)(pthread_cond_t*, pthread_mutex_t*, const struct timespec*) = nullptr;
    unsigned (*sleepFn)(unsigned) = nullptr; int (*usleepFn)(useconds_t) = nullptr;
    int (*nanosleepFn)(const struct timespec*, struct timespec*) = nullptr;
    Real() {
        mutexLock = (decltype(mutexLock))dlsym(RTLD_NEXT, "pthread_mutex_lock");
        rwRd = (decltype(rwRd))dlsym(RTLD_NEXT, "pthread_rwlock_rdlock"); rwWr = (decltype(rwWr))dlsym(RTLD_NEXT, "pthread_rwlock_wrlock");
        condWait = (decltype(condWait))dlsym(RTLD_NEXT, "pthread_cond_wait"); condTimed = (decltype(condTimed))dlsym(RTLD_NEXT, "pthread_cond_timedwait");
        sleepFn = (decltype(sleepFn))dlsym(RTLD_NEXT, "sleep"); usleepFn = (decltype(usleepFn))dlsym(RTLD_NEXT, "usleep");
        nanosleepFn = (decltype(nanosleepFn))dlsym(RTLD_NEXT, "nanosleep");
    }
};
inline Real& real() { static Real r; return r; }
inline const bool kInit = (real(), true);            // construct at load time

}  // namespace hanacx_rt

// ---- interposers -----------------------------------------------------------------------------------------------------------------
extern "C" {
void* malloc(size_t n) { hanacx_rt::violation(hanacx_rt::kMalloc); return __libc_malloc(n); }
void* calloc(size_t a, size_t b) { hanacx_rt::violation(hanacx_rt::kMalloc); return __libc_calloc(a, b); }
void* realloc(void* p, size_t n) { hanacx_rt::violation(hanacx_rt::kMalloc); return __libc_realloc(p, n); }
void* memalign(size_t al, size_t n) { hanacx_rt::violation(hanacx_rt::kMalloc); return __libc_memalign(al, n); }
void* aligned_alloc(size_t al, size_t n) { hanacx_rt::violation(hanacx_rt::kMalloc); return __libc_memalign(al, n); }
int posix_memalign(void** out, size_t al, size_t n) noexcept { hanacx_rt::violation(hanacx_rt::kMalloc); void* p = __libc_memalign(al, n); if (!p) return 12; *out = p; return 0; }
void free(void* p) { if (p) hanacx_rt::violation(hanacx_rt::kFree); __libc_free(p); }

int pthread_mutex_lock(pthread_mutex_t* m) { hanacx_rt::violation(hanacx_rt::kMutex); return hanacx_rt::real().mutexLock(m); }
int pthread_rwlock_rdlock(pthread_rwlock_t* l) { hanacx_rt::violation(hanacx_rt::kRwlock); return hanacx_rt::real().rwRd(l); }
int pthread_rwlock_wrlock(pthread_rwlock_t* l) { hanacx_rt::violation(hanacx_rt::kRwlock); return hanacx_rt::real().rwWr(l); }
int pthread_cond_wait(pthread_cond_t* c, pthread_mutex_t* m) { hanacx_rt::violation(hanacx_rt::kCond); return hanacx_rt::real().condWait(c, m); }
int pthread_cond_timedwait(pthread_cond_t* c, pthread_mutex_t* m, const struct timespec* t) { hanacx_rt::violation(hanacx_rt::kCond); return hanacx_rt::real().condTimed(c, m, t); }
unsigned sleep(unsigned s) { hanacx_rt::violation(hanacx_rt::kSleep); return hanacx_rt::real().sleepFn(s); }
int usleep(useconds_t u) { hanacx_rt::violation(hanacx_rt::kSleep); return hanacx_rt::real().usleepFn(u); }
int nanosleep(const struct timespec* a, struct timespec* b) { hanacx_rt::violation(hanacx_rt::kSleep); return hanacx_rt::real().nanosleepFn(a, b); }
}

// The fake Oboe device thread (tests/fake_oboe) wraps every onAudioReady() in this macro.
#define HANACX_RT_SCOPE() ::hanacx_rt::Scope hanacxRtScope_
