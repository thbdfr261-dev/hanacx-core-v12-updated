package com.hanacx.player.audio

import android.graphics.Bitmap

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import org.json.JSONArray
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Process-wide playback state shared by the WebView bridge and [com.hanacx.player.PlaybackService].
 *  - Mode.WEB    : audio is produced by the page (Web Audio). We only mirror play state so the service can keep us alive.
 *  - Mode.NATIVE : audio is decoded by [NativeTrackPlayer] and played by Oboe (optionally bit-perfect on a USB DAC).
 */
object PlaybackEngine {
    enum class Mode { IDLE, WEB, NATIVE }

    /** Implemented by MainActivity: runs a transport command inside the page ("play","pause","next","prev","ended"). */
    interface WebControl { fun cmd(name: String) }

    @Volatile var web: WebControl? = null
    @Volatile var onExternalPause: (() -> Unit)? = null
    @Volatile var mode = Mode.IDLE; private set
    @Volatile var playing = false; private set
    @Volatile var title = "HANAC-X"; private set
    @Volatile var artist = ""; private set
    @Volatile var cover: Bitmap? = null; private set
    val listeners = CopyOnWriteArrayList<() -> Unit>()

    // Bounded metadata-only diagnostic trace. Never stores PCM or user file contents.
    private val auditEvents = java.util.ArrayDeque<JSONObject>()
    private fun auditCategory(event: String): String = when {
        event.startsWith("audio_focus") || event.contains("noisy") -> "AUDIO_FOCUS"
        event.contains("decoder") || event.contains("codec") || event.contains("format") -> "DECODER"
        event.contains("oboe") || event.contains("output") || event.contains("route") || event.contains("bitperfect") -> "OBOE_ROUTE"
        event.contains("jni") || event.contains("native_engine") -> "JNI_NATIVE"
        event.contains("dsp") || event.contains("meter") -> "DSP_PCM"
        event.contains("seek") || event.contains("transport") || event.contains("play") || event.contains("pause") -> "PLAYBACK_CONTROL"
        else -> "LIFECYCLE"
    }
    private fun auditSeverity(event: String, detail: String = ""): String {
        val value = (event + " " + detail).lowercase()
        return when {
            value.contains("error") || value.contains("failed") || value.contains("timeout") ||
                value.contains("lost") || value.contains("crash") || value.contains("exception") ||
                value.contains("buffer overflow") || value.contains("buffer_overflow") ||
                value.contains("callback stalled") || value.contains("callback_stalled") ||
                value.contains("main_thread_stall") || value.contains("renderer_gone") -> "ERROR"
            value.contains("underrun") || value.contains("xrun") || value.contains("overrun") ||
                value.contains("safety silence") || value.contains("fallback") ||
                value.contains("ignored") || value.contains("interrupted") -> "WARNING"
            else -> "INFO"
        }
    }
    private fun auditCode(event: String, detail: String): String {
        val value = (event + " " + detail).lowercase()
        return when {
            value.contains("decoder_stop_timeout") || value.contains("decoder shutdown timeout") -> "DECODER_STOP_TIMEOUT"
            value.contains("decoder_stop_interrupted") || value.contains("decoder shutdown interrupted") -> "DECODER_STOP_INTERRUPTED"
            value.contains("hardware_xrun") -> "OBOE_HARDWARE_XRUN"
            value.contains("pcm_ring_underrun") -> "PCM_RING_UNDERRUN"
            value.contains("callback_budget_overrun") -> "OBOE_CALLBACK_BUDGET_OVERRUN"
            value.contains("callback_exception") -> "OBOE_CALLBACK_EXCEPTION"
            value.contains("callback_buffer_overflow") -> "OBOE_CALLBACK_BUFFER_OVERFLOW"
            value.contains("callback_stalled") -> "OBOE_CALLBACK_STALLED"
            value.contains("safety_silence") -> "OBOE_SAFETY_SILENCE"
            value.contains("invalid_callback") -> "OBOE_INVALID_CALLBACK"
            value.contains("stream_error_after_close") -> "OBOE_ERROR_AFTER_CLOSE"
            value.contains("stream_open_failed") || value.contains("oboe open failed") -> "OBOE_OPEN_FAILED"
            value.contains("open_fallback") -> "OBOE_OPEN_FALLBACK"
            value.contains("bitperfect_route_fallback") -> "BITPERFECT_ROUTE_FALLBACK"
            value.contains("main_thread_stall") -> "ANDROID_MAIN_THREAD_STALL"
            value.contains("renderer_gone") -> "WEBVIEW_RENDERER_GONE"
            else -> if (auditSeverity(event, detail) == "ERROR") errorCode(detail) else ""
        }
    }
    private fun errorCode(message: String): String {
        val value = message.lowercase()
        return when {
            value.contains("decoder shutdown timeout") || value.contains("timeout") -> "DECODER_STOP_TIMEOUT"
            value.contains("decoder shutdown interrupted") -> "DECODER_STOP_INTERRUPTED"
            value.contains("output device lost") || value.contains("device disconnected") -> "OUTPUT_DEVICE_LOST"
            value.contains("cannot open audio output") -> "OBOE_OPEN_FAILED"
            value.contains("unsupported pcm") || value.contains("unsupported channel") -> "PCM_FORMAT_UNSUPPORTED"
            value.contains("no audio track") -> "DECODER_NO_AUDIO_TRACK"
            value.contains("cannot set input rate") -> "PCM_RATE_SWITCH_FAILED"
            value.isBlank() -> ""
            else -> "NATIVE_PLAYBACK_ERROR"
        }
    }
    @Synchronized fun recordAudit(event: String, detail: String = "") {
        val severity = auditSeverity(event, detail)
        val item = JSONObject().put("timeMs", System.currentTimeMillis()).put("event", event)
            .put("category", auditCategory(event)).put("severity", severity)
            .put("code", auditCode(event, detail))
            .put("detail", detail.take(500)).put("mode", mode.name).put("playing", playing)
            .put("thread", Thread.currentThread().name)
        if (auditEvents.size >= 160) {
            // Keep lifecycle capability markers available for Full System Audit even
            // after ordinary diagnostic events have filled the bounded ring buffer.
            val removable = auditEvents.firstOrNull {
                val name = it.optString("event")
                name != "main_thread_watchdog_started" &&
                    name != "webview_renderer_monitor_installed"
            }
            if (removable != null) auditEvents.remove(removable) else auditEvents.removeFirst()
        }
        auditEvents.addLast(item)
    }
    @Synchronized fun auditReportJson(): String {
        val events = JSONArray()
        val diagnostics = JSONArray()
        var errors = 0; var warnings = 0
        auditEvents.forEach {
            events.put(it)
            val severity = it.optString("severity", "INFO")
            if (severity == "ERROR" || severity == "WARNING") {
                diagnostics.put(it)
                if (severity == "ERROR") errors++ else warnings++
            }
        }
        val snapshot = try { JSONObject(statusJson()) } catch (t: Throwable) {
            JSONObject().put("error", t.javaClass.simpleName + ": " + (t.message ?: ""))
        }
        return JSONObject().put("generatedAtMs", System.currentTimeMillis())
            .put("mode", mode.name).put("playing", playing).put("snapshot", snapshot)
            .put("diagnosticSummary", JSONObject().put("errors", errors).put("warnings", warnings)
                .put("eventsInspected", auditEvents.size))
            .put("diagnostics", diagnostics).put("events", events).toString()
    }

    private lateinit var app: Context
    private val main = Handler(Looper.getMainLooper())
    private var player: NativeTrackPlayer? = null
    private var durationMs = 0L
    // Native monitoring runs from the existing Kotlin playback poll, not a WebView timer.
    private var nativeDiagPollTicks = 0
    private var diagLastCallbacks = -1
    private var diagLastRingUnderruns = -1
    private var diagLastHardwareXruns = -1
    private var diagLastCallbackOverruns = -1
    private var diagLastOversizedCallbacks = -1
    private var diagLastCallbackExceptions = -1
    private var diagLastInvalidCallbacks = -1
    private var diagLastSafetySilenceFrames = -1
    private var diagCallbackStallSamples = 0
    private var diagCallbackStallReported = false
    private var diagLastErrorAfterClose = 0
    private var wantBitPerfect = false
    private var lastError = ""
    private var dacName = ""
    private var bitPerfectActive = false
    @Volatile private var bitPerfectFallbackReason = ""
    private var bpIntBits = 0
    private var routedDac: android.media.AudioDeviceInfo? = null
    private var openKey = ""          // "rate/ch/bp" of the stream that is currently open
    private var endedSent = false
    private var currentUri: Uri? = null
    private var lostSeen = false      // output device vanished (USB DAC unplugged...): paused, waiting for the user to resume
    private var lostPosMs = 0L
    private var srcBits = 0; private var decodeBits = 0; private var lossless = false; private var srcChannels = 2
    private var nextTitle = ""; private var nextArtist = ""
    @Volatile private var gaplessCount = 0
    @Volatile private var xfadeMs = 0       // native crossfade length (0 = off), set by the page via HanacBridge.setCrossfade
    private var depthTruncated = false// decoder handed us fewer bits than the file has -> never call that bit-perfect
    // Coalesce rapid pointer/media-session seek requests before flushing MediaCodec and the native ring.
    private var pendingNativeSeekMs: Long? = null
    private val nativeSeekCommit = Runnable {
        synchronized(this@PlaybackEngine) {
            val target = pendingNativeSeekMs
            pendingNativeSeekMs = null
            if (target != null && mode == Mode.NATIVE && player != null) {
                endedSent = false
                recordAudit("native_seek_requested", "targetMs=" + target)
                player?.seek(target)
                schedulePoll()
            }
        }
    }
    private fun cancelPendingNativeSeekLocked() {
        main.removeCallbacks(nativeSeekCommit)
        pendingNativeSeekMs = null
    }
    @Synchronized
    private fun resetNativeDiagnosticsSampler() {
        nativeDiagPollTicks = 0
        diagLastCallbacks = -1
        diagLastRingUnderruns = -1
        diagLastHardwareXruns = -1
        diagLastCallbackOverruns = -1
        diagLastOversizedCallbacks = -1
        diagLastCallbackExceptions = -1
        diagLastInvalidCallbacks = -1
        diagLastSafetySilenceFrames = -1
        diagCallbackStallSamples = 0
        diagCallbackStallReported = false
        diagLastErrorAfterClose = 0
    }

    /** Sample cumulative Oboe counters from the existing Kotlin poll; metadata only, no PCM. */
    @Synchronized
    private fun sampleNativeDiagnostics(info: IntArray) {
        if (info.size < 37) return
        nativeDiagPollTicks++
        if (nativeDiagPollTicks % 10 != 0) return // existing poll is 250 ms: sample roughly every 2.5 s

        fun reportDelta(index: Int, previous: Int, event: String, label: String): Int {
            val current = info[index]
            if (previous >= 0 && current > previous) {
                recordAudit(event, label + " increased by " + (current - previous) + " (total=" + current + ")")
            }
            return current
        }

        diagLastRingUnderruns = reportDelta(4, diagLastRingUnderruns,
            "pcm_ring_underrun", "PCM ring underruns")
        diagLastCallbackOverruns = reportDelta(11, diagLastCallbackOverruns,
            "oboe_callback_budget_overrun", "Oboe callback budget overruns")
        diagLastOversizedCallbacks = reportDelta(12, diagLastOversizedCallbacks,
            "oboe_callback_buffer_overflow", "Oboe oversized callbacks")
        diagLastCallbackExceptions = reportDelta(14, diagLastCallbackExceptions,
            "oboe_callback_exception", "Oboe callback exceptions")
        diagLastInvalidCallbacks = reportDelta(13, diagLastInvalidCallbacks,
            "oboe_invalid_callback", "Invalid Oboe callback arguments")
        diagLastSafetySilenceFrames = reportDelta(15, diagLastSafetySilenceFrames,
            "oboe_safety_silence", "Oboe safety-silence frames")

        val xrunSupported = info[32] == 1
        val xrunCount = info[30]
        if (xrunSupported && info[31] == 0 && xrunCount >= 0 &&
            diagLastHardwareXruns >= 0 && xrunCount > diagLastHardwareXruns) {
            recordAudit("oboe_hardware_xrun",
                "Hardware XRun count increased by " + (xrunCount - diagLastHardwareXruns) + " (total=" + xrunCount + ")")
        }
        if (xrunSupported && info[31] == 0 && xrunCount >= 0) diagLastHardwareXruns = xrunCount
        else diagLastHardwareXruns = -1

        val callbacks = info[9]
        if (playing && diagLastCallbacks >= 0 && callbacks == diagLastCallbacks) {
            diagCallbackStallSamples++
            if (diagCallbackStallSamples >= 3 && !diagCallbackStallReported) {
                diagCallbackStallReported = true
                recordAudit("oboe_callback_stalled",
                    "Native playback is active but the Oboe callback counter did not advance for three diagnostic samples")
            }
        } else {
            diagCallbackStallSamples = 0
            diagCallbackStallReported = false
        }
        diagLastCallbacks = callbacks

        if (info[20] != 0 && info[20] != diagLastErrorAfterClose) {
            recordAudit("oboe_stream_error_after_close", "Oboe error result=" + info[20])
        }
        diagLastErrorAfterClose = info[20]
    }

    fun init(ctx: Context) { if (!::app.isInitialized) app = ctx.applicationContext }

    private fun changed() { main.post { listeners.forEach { it() } } }

    @Synchronized fun setCover(bitmap: Bitmap?) {
        if (cover === bitmap) return
        cover = bitmap
        changed()
    }

    // ---- WEB path -------------------------------------------------------------------------------------------------
    @Synchronized fun webState(t: String?, a: String?, isPlaying: Boolean) {
        if (mode == Mode.NATIVE) return               // native owns the session while it is active
        val nextTitle = t?.takeIf { it.isNotBlank() } ?: "HANAC-X"
        val nextArtist = a ?: ""
        val stateChanged = mode != Mode.WEB || title != nextTitle || artist != nextArtist || playing != isPlaying
        mode = Mode.WEB; title = nextTitle; artist = nextArtist; playing = isPlaying
        if (stateChanged) recordAudit("web_state", "playing=" + isPlaying + " title=" + nextTitle)
        changed()
    }

    // ---- NATIVE path ----------------------------------------------------------------------------------------------
    @Synchronized fun playNative(uri: Uri, startMs: Long, t: String?, a: String?, bitPerfect: Boolean) {
        // Guard the bridge boundary too: duplicate play requests for the same live source must not
        // halt/join/recreate its decoder or renegotiate Oboe. A paused/lost/ended source is not deduplicated.
        if (startMs == 0L && mode == Mode.NATIVE && currentUri == uri &&
            player?.isAlive == true && playing && !lostSeen) {
            recordAudit("native_play_deduplicated", "title=" + (t ?: "") + " uri=" + uri)
            return
        }
        cancelPendingNativeSeekLocked()
        recordAudit("native_play_requested", "title=" + (t ?: ""))
        if (!stopPlayerLocked()) {
            // Never open/delete the process-wide JNI engine while its previous producer may still call nWrite().
            playing = false
            NativeEngine.nSetPaused(true)
            lastError = "previous decoder did not stop; retry playback"
            changed()
            return
        }
        // Do not pause the page facade here: native-ui.js maps its pause() back to this same native player.
        mode = Mode.NATIVE;
        resetNativeDiagnosticsSampler()
        recordAudit("native_mode_entered"); playing = true; endedSent = false; lastError = ""; durationMs = 0
        currentUri = uri; gaplessCount = 0; nextTitle = ""; nextArtist = ""; lostSeen = false
        srcBits = 0; decodeBits = 0; lossless = false; depthTruncated = false
        bitPerfectActive = false; bitPerfectFallbackReason = ""; bpIntBits = 0
        wantBitPerfect = bitPerfect
        title = t?.takeIf { it.isNotBlank() } ?: "HANAC-X"; artist = a ?: ""
        val p = NativeTrackPlayer(app, uri, startMs, object : NativeTrackPlayer.Host {
            override fun onFormat(srcBits: Int, decodeBits: Int, lossless: Boolean, channels: Int) {
                this@PlaybackEngine.srcBits = srcBits; this@PlaybackEngine.decodeBits = decodeBits
                this@PlaybackEngine.lossless = lossless; srcChannels = channels
                depthTruncated = srcBits > 0 && srcBits > decodeBits      // e.g. 24-bit FLAC that the codec returned as 16-bit PCM
            }
            override fun openOutput(rate: Int, channels: Int) = this@PlaybackEngine.openOutput(rate, channels)
            override fun onDuration(ms: Long) { durationMs = ms }
            override fun onError(msg: String) { lastError = msg; playing = false; recordAudit("decoder_error", msg); changed() }
            override fun onSeekApplied(ms: Long) { recordAudit("native_seek_applied", "targetMs=" + ms) }
            override fun crossfadeMs() = xfadeMs
            override fun onGaplessTrackStarted(uri: Uri, ms: Long) {          // decoder thread: no lock taken here (playNative joins this thread)
                currentUri = uri; durationMs = ms
                if (nextTitle.isNotBlank()) title = nextTitle
                artist = nextArtist
                gaplessCount++; changed()
            }
        })
        player = p
        p.start()
        schedulePoll()
        changed()
    }

    /** Called on the decoder thread (the only producer), so replacing the engine here cannot race nWrite. */
    private fun openOutput(rate: Int, channels: Int): Boolean {
        // Bit-perfect is only meaningful when the decoder preserved a known lossless source depth.
        // In particular, do not reuse a previous bit-perfect stream for a lossy/unknown-depth track.
        bitPerfectFallbackReason = when {
            !wantBitPerfect -> ""
            !lossless -> "source is not verified lossless"
            srcBits <= 0 -> "source bit depth is unavailable"
            depthTruncated -> "decoder output bit depth is lower than source"
            channels > 2 -> "multichannel source requires downmix"
            Build.VERSION.SDK_INT < 34 -> "Android 14+ mixer attributes are required"
            else -> ""
        }
        val requestBitPerfect = wantBitPerfect && lossless && srcBits > 0 && !depthTruncated &&
            channels <= 2 && Build.VERSION.SDK_INT >= 34
        val requestedKey = "$rate/$channels/$requestBitPerfect/$srcBits"
        val reusableInfo = NativeEngine.nInfo()
        val reusableSinkBits = if (reusableInfo[3] == 0) 32 else reusableInfo[3]
        val reusableBitPerfectValid = requestBitPerfect && reusableInfo[8] == 1 &&
            reusableInfo[2] == 0 && reusableInfo[0] == rate && reusableSinkBits >= srcBits
        if (requestedKey == openKey && reusableInfo[6] == 0 &&
            (!requestBitPerfect || reusableBitPerfectValid)) {
            bitPerfectActive = reusableBitPerfectValid
            bpIntBits = if (bitPerfectActive) reusableInfo[3] else 0
            NativeEngine.nFlush()
            NativeEngine.nSetPaused(!playing)
            return true
        }

        // The producer has stopped before openOutput() is reached. Close the current sink
        // before clearing Android's preferred mixer attributes for its old DAC route.
        NativeEngine.nClose()
        openKey = ""
        releaseRouting()
        var deviceId = 0
        var intBits = 0
        var bp = false
        if (requestBitPerfect) {
            val router = BitPerfectRouter(app)
            val dac = router.findUsbDac()
            if (dac == null) {
                bitPerfectFallbackReason = "no USB DAC output device was detected"
            } else {
                dacName = dac.productName.toString()
                val attrs = router.pickBitPerfect(dac, rate, channels)
                when {
                    attrs == null -> bitPerfectFallbackReason =
                        "DAC exposes no compatible bit-perfect mixer format for " + rate + " Hz/" + channels + " ch"
                    !router.applyBitPerfect(dac, attrs) -> bitPerfectFallbackReason =
                        "Android rejected the preferred bit-perfect mixer attributes"
                    else -> {
                        routedDac = dac
                        deviceId = dac.id
                        bp = true
                        intBits = router.intBitsFor(attrs.format.encoding)
                    }
                }
            }
        }

        var ok = NativeEngine.nOpen(rate, channels, deviceId, intBits, false, bp)
        if (!ok && bp) {
            val failedOpen = NativeEngine.nInfo()
            bitPerfectFallbackReason = "Oboe could not open the requested bit-perfect stream (result=" +
                failedOpen.getOrElse(21) { 0 } + ")"
            recordAudit("oboe_open_fallback", bitPerfectFallbackReason + "; switching to standard shared Float/PCM route")
            NativeEngine.nClose()
            releaseRouting()
            bp = false
            deviceId = 0
            intBits = 0
            ok = NativeEngine.nOpen(rate, channels, 0, 0, false, false)
        }
        if (!ok) {
            val failedOpen = NativeEngine.nInfo()
            openKey = ""
            recordAudit("oboe_stream_open_failed", "result=" + failedOpen.getOrElse(21) { 0 } +
                " startResult=" + failedOpen.getOrElse(22) { 0 } +
                " failures=" + failedOpen.getOrElse(23) { 0 } +
                " formatFallbacks=" + failedOpen.getOrElse(25) { 0 })
            return false
        }

        var info = NativeEngine.nInfo()
        // OboeSink can internally fall back from an integer stream to float. Its caller's
        // bit-perfect flag would otherwise leave DSP/limiter/software volume disabled even
        // though the actual stream is not the requested format. Re-open the normal path so
        // all processing is restored, then report the real route rather than the request.
        val sinkBits = if (info[3] == 0) 32 else info[3]
        val bitPerfectRouteOk = bp && info[8] == 1 && info[2] == 0 &&
            info[3] == intBits && info[0] == rate && sinkBits >= srcBits
        if (bp && !bitPerfectRouteOk) {
            bitPerfectFallbackReason = "actual Oboe route did not match requested " + intBits + "-bit/" + rate +
                " Hz; actual=" + info[3] + "-bit/" + info[0] + " Hz resampled=" + info[2]
            recordAudit("bitperfect_route_fallback", bitPerfectFallbackReason)
            NativeEngine.nClose()
            releaseRouting()
            bp = false
            deviceId = 0
            intBits = 0
            ok = NativeEngine.nOpen(rate, channels, 0, 0, false, false)
            if (!ok) { openKey = ""; return false }
            info = NativeEngine.nInfo()
        }

        bitPerfectActive = bp && bitPerfectRouteOk && !depthTruncated
        if (bitPerfectActive) bitPerfectFallbackReason = ""
        bpIntBits = if (bitPerfectActive) info[3] else 0
        // Cache the effective route, not the user's requested preference. If BP fell back,
        // a later eligible file will get another chance to negotiate the DAC format.
        openKey = "$rate/$channels/$bp/$srcBits"
        NativeEngine.nSetPaused(!playing)
        val liveInfo = NativeEngine.nInfo()
        recordAudit("oboe_stream_opened", "rate=" + liveInfo.getOrElse(0) { 0 } +
            " formatBits=" + liveInfo.getOrElse(29) { 0 } +
            " bufferFrames=" + liveInfo.getOrElse(26) { 0 } +
            " capacityFrames=" + liveInfo.getOrElse(27) { 0 } +
            " burstFrames=" + liveInfo.getOrElse(28) { 0 } +
            " resampled=" + (liveInfo.getOrElse(2) { 0 } == 1))
        changed()
        return true
    }
    private fun releaseRouting() {
        routedDac?.let { try { BitPerfectRouter(app).clear(it) } catch (_: Exception) {} }
        routedDac = null; bitPerfectActive = false; bpIntBits = 0; dacName = ""
    }

    /**
     * Stop the decoder before the JNI engine is closed or reused.
     * nWrite() uses the global native engine pointer without taking the Kotlin lock,
     * so a timed-out producer must remain referenced and must not race nClose()/nOpen().
     */
    private fun stopPlayerLocked(): Boolean {
        val old = player ?: return true
        val waitStartedNs = System.nanoTime()
        old.halt()
        try {
            old.join(1500)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            recordAudit("native_decoder_stop_wait", "waitMs=" + ((System.nanoTime() - waitStartedNs) / 1_000_000L) + " interrupted=true")
            lastError = "decoder shutdown interrupted"
            recordAudit("native_decoder_stop_interrupted", lastError + " waitMs=" +
                ((System.nanoTime() - waitStartedNs) / 1_000_000L))
            return false
        }
        val waitMs = (System.nanoTime() - waitStartedNs) / 1_000_000L
        recordAudit("native_decoder_stop_wait", "waitMs=" + waitMs + " alive=" + old.isAlive)
        if (old.isAlive) {
            lastError = "decoder shutdown timeout"
            recordAudit("native_decoder_stop_timeout", lastError + " waitMs=" + waitMs +
                " threadState=" + old.state.name)
            playing = false
            NativeEngine.nSetPaused(true)
            changed()
            return false
        }
        if (player === old) player = null
        return true
    }

    @Synchronized fun pauseNative() { if (mode != Mode.NATIVE) return; recordAudit("native_pause"); playing = false; NativeEngine.nSetPaused(true); changed() }
    @Synchronized fun resumeNative() {
        if (mode != Mode.NATIVE || player == null) return
        val uri = currentUri
        if (lostSeen && uri != null) {                 // the old stream is dead: rebuild routing + stream from the position where it stopped
            playNative(uri, lostPosMs, title, artist, wantBitPerfect); return
        }
        recordAudit("native_resume"); playing = true; NativeEngine.nSetPaused(false); schedulePoll(); changed()
    }
    /** Queue [uri] to continue with no gap when the current file ends (same rate/channels only; otherwise the page advances as usual). null clears. */
    @Synchronized fun preloadNextNative(uri: Uri?, t: String?, a: String?) {
        val p = player
        if (mode != Mode.NATIVE || p == null || p.eos) return
        nextTitle = t ?: ""; nextArtist = a ?: ""
        p.queueNext(uri)
    }
    /** Crossfade length in ms for the hop to the queued next file (same rate/channels as the current one; 0 = off). Takes effect at the next capture. */
    fun setCrossfade(ms: Int) { xfadeMs = ms.coerceIn(0, 12_000) }
    /** ReplayGain (dB) of the file queued with preloadNext, so a crossfade can keep both tracks at their own loudness. NaN = unknown. */
    fun setNextReplayGain(db: Float) { try { NativeEngine.nXfadeSetNextRg(db) } catch (_: Throwable) {} }
    fun setReplayGain(db: Float) { try { NativeEngine.nSetReplayGain(db) } catch (_: Throwable) {} }
    fun setSpeed(speed: Float): Boolean = try { NativeEngine.nSetSpeed(speed) } catch (_: Throwable) { false }
    fun spectrumJson(): String = try { org.json.JSONArray(NativeEngine.nSpectrum().map { it.toDouble() }).toString() } catch (_: Throwable) { "[]" }

    /** Software volume 0..1; false when it cannot be applied (bit-perfect: use the system / DAC volume). */
    fun setVolume(v: Float): Boolean = try { NativeEngine.nSetVolume(v) } catch (_: Throwable) { false }
    /** System media-stream volume 0..1 (the volume that bit-perfect output obeys; also drives a USB DAC with hardware volume). Steps are the system's (~15). */
    private fun audioManager() = app.getSystemService(Context.AUDIO_SERVICE) as android.media.AudioManager
    fun setSystemVolume(v: Float): Boolean = try {
        val am = audioManager(); val max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC)
        am.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, Math.round(v.coerceIn(0f, 1f) * max), 0); true
    } catch (_: Throwable) { false }
    fun getSystemVolume(): Float = try {
        val am = audioManager(); val max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC)
        if (max > 0) am.getStreamVolume(android.media.AudioManager.STREAM_MUSIC).toFloat() / max else -1f
    } catch (_: Throwable) { -1f }
    @Synchronized fun seekNative(ms: Long) {
        if (mode != Mode.NATIVE || player == null) return
        pendingNativeSeekMs = ms.coerceAtLeast(0)
        main.removeCallbacks(nativeSeekCommit)
        main.postDelayed(nativeSeekCommit, 150L)
    } // Commit only the latest target once the drag settles.

    /** Ends a native session (decoder + stream + routing). Keeps WEB state untouched. */
    @Synchronized fun stopNative() {
        if (mode != Mode.NATIVE) return
        cancelPendingNativeSeekLocked()
        if (!stopPlayerLocked()) {
            // Keep the native stream and routing alive until the producer has really exited.
            playing = false
            NativeEngine.nSetPaused(true)
            changed()
            return
        }
        NativeEngine.nClose(); openKey = ""; releaseRouting()
        mode = Mode.IDLE; playing = false; changed()
    }

    @Synchronized fun endSession() {
        stopNative()
        if (mode == Mode.WEB) { web?.cmd("pause"); mode = Mode.IDLE; playing = false; changed() }
    }

    // ---- transport used by notification buttons / MediaSession / audio focus ----------------------------------------
    fun command(c: String, source: String = "external") {
        recordAudit("transport_command", "command=" + c + " source=" + source)
        when (c) {
            "play" -> if (mode == Mode.NATIVE) resumeNative() else web?.cmd("play")
            "pause" -> {
                if (source != "audio_focus") onExternalPause?.invoke()
                if (mode == Mode.NATIVE) pauseNative() else web?.cmd("pause")
            }
            "toggle" -> command(if (playing) "pause" else "play", source)
            "next", "prev" -> web?.cmd(c)                // the queue lives in the page
            "stop" -> endSession()
        }
    }

    // ---- polling: detect natural end of a native track -------------------------------------------------------------
    private val poll = object : Runnable {
        override fun run() {
            val p = player
            if (mode == Mode.NATIVE && p != null) {
                val info = NativeEngine.nInfo()
                sampleNativeDiagnostics(info)
                if (!lostSeen && info.getOrElse(6) { 0 } == 1) { // do NOT auto-reopen: after an unplug that would blast the phone speaker
                    lostSeen = true; lostPosMs = positionMs(); playing = false; lastError = "output device lost"
                    recordAudit("native_output_device_lost", "positionMs=" + lostPosMs)
                    NativeEngine.nSetPaused(true); changed()
                }
                if (p.eos && NativeEngine.nBufferedFrames() == 0 && !endedSent) {
                    endedSent = true; playing = false; changed(); web?.cmd("ended")
                }
                if (playing || !p.eos || lostSeen) main.postDelayed(this, 250)
            }
        }
    }
    private fun schedulePoll() { main.removeCallbacks(poll); main.postDelayed(poll, 250) }

    // ---- status for the page / session ------------------------------------------------------------------------------
    fun positionMs(): Long {
        val p = player ?: return 0
        val r = p.rate; if (r <= 0) return p.baseMs
        val pos = p.baseMs + NativeEngine.nPlayedFrames() * 1000L / r
        return if (durationMs > 0) pos.coerceAtMost(durationMs) else pos
    }
    fun durationMs() = durationMs

    fun statusJson(): String {
        val o = JSONObject().put("mode", mode.name).put("playing", playing).put("title", title).put("artist", artist)
        if (mode == Mode.NATIVE) {
            val i = NativeEngine.nInfo()
            val oboe = JSONObject()
                .put("callbacks", i.getOrElse(9) { 0 }).put("callbackFrames", i.getOrElse(10) { 0 })
                .put("callbackOverruns", i.getOrElse(11) { 0 }).put("oversizedCallbacks", i.getOrElse(12) { 0 })
                .put("invalidCallbacks", i.getOrElse(13) { 0 }).put("callbackExceptions", i.getOrElse(14) { 0 })
                .put("safetySilenceFrames", i.getOrElse(15) { 0 })
                .put("lastCallbackUs", i.getOrElse(16) { 0 }).put("maxCallbackUs", i.getOrElse(17) { 0 })
                .put("lastCallbackFrames", i.getOrElse(18) { 0 })
                .put("errorBeforeClose", i.getOrElse(19) { 0 }).put("errorAfterClose", i.getOrElse(20) { 0 })
                .put("openResult", i.getOrElse(21) { 0 }).put("startResult", i.getOrElse(22) { 0 })
                .put("openFailures", i.getOrElse(23) { 0 }).put("exclusiveFallbacks", i.getOrElse(24) { 0 })
                .put("formatFallbacks", i.getOrElse(25) { 0 })
                .put("bufferFrames", i.getOrElse(26) { 0 }).put("bufferCapacityFrames", i.getOrElse(27) { 0 })
                .put("framesPerBurst", i.getOrElse(28) { 0 }).put("actualFormatBits", i.getOrElse(29) { 0 })
                .put("xrunCount", i.getOrElse(30) { -1 }).put("xrunResult", i.getOrElse(31) { 0 })
                .put("xrunSupported", i.getOrElse(32) { 0 } == 1)
                .put("streamLifecycleStateCode", i.getOrElse(33) { 0 })
                .put("currentBufferFrames", i.getOrElse(34) { 0 })
                .put("actualSampleRate", i.getOrElse(35) { 0 })
                .put("actualChannelCount", i.getOrElse(36) { 0 })
                .put("telemetryAvailable", i.size >= 37)
            o.put("positionMs", positionMs()).put("durationMs", durationMs).put("ended", endedSent)
                .put("decoderAlive", player?.isAlive == true).put("outputOpen", i[0] > 0)
                .put("pendingSeek", pendingNativeSeekMs != null).put("errorCode", errorCode(lastError))
                .put("rate", i[0]).put("exclusive", i[1] == 1).put("resampled", i[2] == 1)
                .put("intBits", i[3]).put("underruns", i[4]).put("limiter", i[5] == 1)
                .put("bitPerfect", bitPerfectActive).put("bitPerfectRequested", wantBitPerfect)
                .put("bitPerfectFallbackReason", bitPerfectFallbackReason)
                .put("dac", dacName).put("error", lastError).put("oboeDiagnostics", oboe)
                .put("deviceLost", lostSeen || i.getOrElse(20) { 0 } != 0)
                .put("srcBits", srcBits).put("decodeBits", decodeBits).put("lossless", lossless)
                .put("depthTruncated", depthTruncated).put("srcChannels", srcChannels)
                .put("srcRate", player?.rate ?: 0).put("gaplessCount", gaplessCount).put("crossfadeMs", xfadeMs)
        }
        return o.toString()
    }
}
