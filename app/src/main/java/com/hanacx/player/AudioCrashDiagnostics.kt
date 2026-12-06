package com.hanacx.player

import android.content.Context
import android.os.Process
import org.json.JSONObject
import kotlin.system.exitProcess

/**
 * Persists metadata for the last uncaught JVM exception so the next app launch can include it
 * in the copyable system audit. This does not intercept native SIGSEGV/tombstones or collect
 * exception messages, file paths, PCM, or user content.
 */
object AudioCrashDiagnostics {
    private const val PREFS = "hanacx_crash_diagnostics"
    @Volatile private var installed = false

    @Synchronized
    fun install(context: Context) {
        if (installed) return
        installed = true
        val appContext = context.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            try {
                val frames = throwable.stackTrace.take(32).joinToString("\n") { frame ->
                    frame.className + "." + frame.methodName + "(" +
                        (frame.fileName ?: "unknown") + ":" + frame.lineNumber + ")"
                }
                appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                    .putLong("timeMs", System.currentTimeMillis())
                    .putString("exceptionClass", throwable.javaClass.name.take(180))
                    .putString("thread", thread.name.take(100))
                    .putString("frames", frames.take(6000))
                    .commit()
            } catch (_: Throwable) {
                // Crash persistence is best-effort and must never replace the original failure.
            }
            if (previous != null) previous.uncaughtException(thread, throwable)
            else {
                Process.killProcess(Process.myPid())
                exitProcess(10)
            }
        }
    }

    fun snapshot(context: Context): JSONObject {
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!p.contains("timeMs")) {
            return JSONObject().put("available", false).put("coverage", "JVM_UNCAUGHT_ONLY")
        }
        return JSONObject()
            .put("available", true)
            .put("timeMs", p.getLong("timeMs", 0L))
            .put("exceptionClass", p.getString("exceptionClass", "") ?: "")
            .put("thread", p.getString("thread", "") ?: "")
            .put("frames", p.getString("frames", "") ?: "")
            .put("coverage", "JVM_UNCAUGHT_ONLY")
            .put("nativeCrashLogsAvailable", false)
    }
}
