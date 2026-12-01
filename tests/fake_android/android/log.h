// Host-test stub for <android/log.h>
#pragma once
#include <cstdio>
#define ANDROID_LOG_INFO 4
#define ANDROID_LOG_WARN 5
#define __android_log_print(prio, tag, ...) (void)(prio), (void)(tag), (void)0
