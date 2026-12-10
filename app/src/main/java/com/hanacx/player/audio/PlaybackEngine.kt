package com.hanacx.player.audio

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Process-wide playback state shared by the WebView bridge and [com.hanacx.player.PlaybackService].
 *  - Mode.WEB    : audio is produced by the page (Web Audio). We only mirror play state so the service can keep us alive.
 *  - Mode.NATIVE : audio is decoded by [NativeTrackPlayer] and played by Oboe (optionally bit-perfect on a USB DAC).
 */
object PlaybackEngine {
    enum class Mode { IDLE, WEB, NATIVE }

    /** Implemented by MainActivity: runs a transport command inside the page ("play","pause","next","prev","ended"). */
    interface WebControl { fun cmd(name: String); fun seek(ms: Long) }

    @Volatile var web: WebControl? = null
    @Volatile var mode = Mode.IDLE; private set
    @Volatile var playing = false; private set
    @Volatile var title = "HANAC-X"; private set
    @Volatile var artist = ""; private set
    val listeners = CopyOnWriteArrayList<() -> Unit>()

    private lateinit var app: Context
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var player: NativeTrackPlayer? = null
    @Volatile private var durationMs = 0L
    private var wantBitPerfect = false
    @Volatile private var lastError = ""
    @Volatile private var dacName = ""
    @Volatile private var bitPerfectActive = false
    private var bpIntBits = 0
    private var routedDac: android.media.AudioDeviceInfo? = null
    private var openKey = ""          // "rate/ch/bp" of the stream that is currently open
    @Volatile private var endedSent = false
    @Volatile private var currentUri: Uri? = null
    @Volatile private var lostSeen = false      // output device vanished (USB DAC unplugged...): paused, waiting for the user to resume
    @Volatile private var lostPosMs = 0L
    @Volatile private var srcBits = 0
    @Volatile private var decodeBits = 0
    @Volatile private var lossless = false
    @Volatile private var srcChannels = 2
    @Volatile private var depthTruncated = false
    private data class QueuedTrack(val uri: Uri, val title: String, val artist: String)
    private data class TrackFormat(val uri: Uri, val srcBits: Int, val decodeBits: Int, val lossless: Boolean, val channels: Int)
    @Volatile private var queuedTrack: QueuedTrack? = null
    private var queuedFormat: TrackFormat? = null
    private var shutdownWaiter: Thread? = null
    @Volatile private var gaplessCount = 0
    @Volatile private var xfadeMs = 0       // native crossfade length (0 = off), set by the page via HanacBridge.setCrossfade
    // Decoder handed us fewer bits than the file has -> never call that bit-perfect.

    fun init(ctx: Context) { if (!::app.isInitialized) app = ctx.applicationContext }

    private fun changed() { main.post { listeners.forEach { it() } } }

    // ---- WEB path -------------------------------------------------------------------------------------------------
    @Synchronized fun webState(t: String?, a: String?, isPlaying: Boolean) {
        if (mode == Mode.NATIVE) return               // native owns the session while it is active
        mode = Mode.WEB; title = t?.takeIf { it.isNotBlank() } ?: "HANAC-X"; artist = a ?: ""; playing = isPlaying
        changed()
    }

    // ---- NATIVE path ----------------------------------------------------------------------------------------------
    @Synchronized fun playNative(uri: Uri, startMs: Long, t: String?, a: String?, bitPerfect: Boolean): Boolean {
        if (!stopPlayerLocked()) return false
        // native-ui.js silences the real media element synchronously after this bridge call returns.
        // Posting a second pause back into WebView can arrive after the native facade is active and pause Oboe itself.
        mode = Mode.NATIVE; playing = true; endedSent = false; lastError = ""; durationMs = 0
        currentUri = uri; gaplessCount = 0; queuedTrack = null; queuedFormat = null; lostSeen = false; srcBits = 0; decodeBits = 0; depthTruncated = false
        wantBitPerfect = bitPerfect
        title = t?.takeIf { it.isNotBlank() } ?: "HANAC-X"; artist = a ?: ""
        val p = NativeTrackPlayer(app, uri, startMs, object : NativeTrackPlayer.Host {
            override fun onFormat(srcBits: Int, decodeBits: Int, lossless: Boolean, channels: Int, queued: Boolean, uri: Uri) {
                val format = TrackFormat(uri, srcBits, decodeBits, lossless, channels)
                if (queued) {
                    queuedFormat = format // look-ahead metadata is not published until its audio becomes audible
                } else {
                    applyFormat(format)
                }
            }
            override fun openOutput(rate: Int, channels: Int) = this@PlaybackEngine.openOutput(rate, channels)
            override fun onDuration(ms: Long) { durationMs = ms }
            override fun onError(msg: String) { lastError = msg; playing = false; changed() }
            override fun crossfadeMs() = xfadeMs
            override fun onGaplessTrackStarted(uri: Uri, ms: Long) {          // called only when the queued track becomes audible
                currentUri = uri; durationMs = ms
                queuedFormat?.takeIf { it.uri == uri }?.let { applyFormat(it) }
                queuedFormat = null
                queuedTrack?.takeIf { it.uri == uri }?.let {
                    title = it.title.ifBlank { title }
                    artist = it.artist
                    queuedTrack = null
                }
                gaplessCount++; changed()
            }
        })
        player = p
        p.start()
        schedulePoll()
        changed()
        return true
    }

    /** Called on the decoder thread (the only producer), so replacing the engine here cannot race nWrite. */
    private fun openOutput(rate: Int, channels: Int): Boolean {
        val key = "$rate/$channels/$wantBitPerfect"
        if (key == openKey && NativeEngine.nInfo()[6] == 0) { NativeEngine.nFlush(); NativeEngine.nSetPaused(!playing); return true }   // same format, stream healthy

        releaseRouting()
        var deviceId = 0; var intBits = 0; var bp = false
        if (wantBitPerfect && channels <= 2 && Build.VERSION.SDK_INT >= 34) {
            val router = BitPerfectRouter(app)
            router.findUsbDac()?.let { d ->
                dacName = d.productName.toString()
                val attrs = router.pickBitPerfect(d, rate, channels)
                if (attrs != null && router.applyBitPerfect(d, attrs)) {
                    routedDac = d; deviceId = d.id; bp = true; intBits = router.intBitsFor(attrs.format.encoding)
                }
            }
        }
        var ok = NativeEngine.nOpen(rate, channels, deviceId, intBits, false, bp)
        if (!ok && bp) { releaseRouting(); bp = false; deviceId = 0; intBits = 0; ok = NativeEngine.nOpen(rate, channels, 0, 0, false, false) }
        if (!ok) { openKey = ""; return false }
        // Only claim bit-perfect if the stream really came out as requested: engine says samples are untouched (i[8]), no resampling (i[2]),
        // format and rate as routed, and the decoder did not drop bits of the source.
        val i = NativeEngine.nInfo()
        bitPerfectActive = bp && i[8] == 1 && i[2] == 0 && i[3] == intBits && i[0] == rate && !depthTruncated
        bpIntBits = intBits
        openKey = key
        NativeEngine.nSetPaused(!playing)
        changed()
        return true
    }

    private fun releaseRouting() {
        routedDac?.let { try { BitPerfectRouter(app).clear(it) } catch (_: Exception) {} }
        routedDac = null; bitPerfectActive = false
    }

    private fun applyFormat(format: TrackFormat) {
        srcBits = format.srcBits; decodeBits = format.decodeBits
        lossless = format.lossless; srcChannels = format.channels
        depthTruncated = format.srcBits > 0 && format.srcBits > format.decodeBits
    }

    /**
     * Never close or replace the JNI engine while the decoder thread may still be inside a producer call.
     * The bounded wait keeps MediaSession/UI callbacks responsive; a waiter owns final cleanup on timeout.
     */
    private fun stopPlayerLocked(): Boolean {
        val p = player ?: return true
        p.halt()
        NativeEngine.nSetPaused(true)
        var interrupted = false
        try { p.join(1500) } catch (_: InterruptedException) { interrupted = true }

        if (p.isAlive) {
            lastError = if (interrupted) {
                "decoder shutdown interrupted; waiting before releasing native engine"
            } else {
                "decoder shutdown timed out; waiting before releasing native engine"
            }
            playing = false
            changed()
            if (shutdownWaiter?.isAlive != true) {
                shutdownWaiter = Thread({
                    try { p.join() } catch (_: InterruptedException) {
                        // Keep the Engine pinned if cleanup itself is interrupted; a later stop can retry.
                        Thread.currentThread().interrupt()
                        return@Thread
                    }
                    synchronized(this@PlaybackEngine) {
                        if (player === p) {
                            player = null
                            NativeEngine.nClose()
                            openKey = ""
                            releaseRouting()
                            queuedTrack = null
                            queuedFormat = null
                            mode = Mode.IDLE
                            playing = false
                            changed()
                        }
                    }
                }, "hanacx-decoder-shutdown").apply { isDaemon = true; start() }
            }
            if (interrupted) Thread.currentThread().interrupt()
            return false
        }
        player = null
        if (interrupted) Thread.currentThread().interrupt()
        return true
    }

    @Synchronized fun pauseNative() { if (mode != Mode.NATIVE) return; playing = false; NativeEngine.nSetPaused(true); changed() }
    @Synchronized fun resumeNative() {
        if (mode != Mode.NATIVE || player == null) return
        val uri = currentUri
        if (lostSeen && uri != null) {                 // the old stream is dead: rebuild routing + stream from the position where it stopped
            playNative(uri, lostPosMs, title, artist, wantBitPerfect); return
        }
        playing = true; NativeEngine.nSetPaused(false); schedulePoll(); changed()
    }
    /** Queue [uri] to continue with no gap when the current file ends (same rate/channels only; otherwise the page advances as usual). null clears. */
    @Synchronized fun preloadNextNative(uri: Uri?, t: String?, a: String?) {
        val p = player
        if (mode != Mode.NATIVE || p == null || p.eos) return
        queuedTrack = uri?.let { QueuedTrack(it, t ?: "", a ?: "") }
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
    @Synchronized fun seekNative(ms: Long) { if (mode == Mode.NATIVE) { endedSent = false; player?.seek(ms); if (playing) schedulePoll() } }
    @Synchronized fun seekTo(ms: Long) { if (mode == Mode.NATIVE) seekNative(ms) else if (mode == Mode.WEB) web?.seek(ms.coerceAtLeast(0L)) }   // a seek after the end re-arms the end detection

    /** Ends a native session (decoder + stream + routing). Keeps WEB state untouched. */
    @Synchronized fun stopNative() {
        if (mode != Mode.NATIVE) return
        if (!stopPlayerLocked()) return
        NativeEngine.nClose(); openKey = ""; releaseRouting()
        queuedTrack = null; queuedFormat = null
        mode = Mode.IDLE; playing = false; changed()
    }

    @Synchronized fun endSession() {
        stopNative()
        if (mode == Mode.WEB) { web?.cmd("pause"); mode = Mode.IDLE; playing = false; changed() }
    }

    // ---- transport used by notification buttons / MediaSession / audio focus ----------------------------------------
    fun command(c: String) {
        when (c) {
            "play" -> if (mode == Mode.NATIVE) resumeNative() else web?.cmd("play")
            "pause" -> if (mode == Mode.NATIVE) pauseNative() else web?.cmd("pause")
            "toggle" -> command(if (playing) "pause" else "play")
            "next", "prev" -> web?.cmd(c)                // the queue lives in the page
            "stop" -> endSession()
        }
    }

    // ---- polling: detect natural end of a native track -------------------------------------------------------------
    private val poll = object : Runnable {
        override fun run() {
            val p = player
            if (mode == Mode.NATIVE && p != null) {
                if (!lostSeen && NativeEngine.nInfo()[6] == 1) {          // do NOT auto-reopen: after an unplug that would blast the phone speaker
                    lostSeen = true; lostPosMs = positionMs(); playing = false; lastError = "output device lost"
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
            o.put("positionMs", positionMs()).put("durationMs", durationMs).put("ended", endedSent)
                .put("rate", i[0]).put("exclusive", i[1] == 1).put("resampled", i[2] == 1)
                .put("intBits", i[3]).put("underruns", i[4]).put("limiter", i[5] == 1)
                .put("bitPerfect", bitPerfectActive).put("bitPerfectRequested", wantBitPerfect).put("dac", dacName).put("error", lastError)
                .put("deviceLost", lostSeen).put("srcBits", srcBits).put("decodeBits", decodeBits).put("lossless", lossless)
                .put("depthTruncated", depthTruncated).put("srcChannels", srcChannels).put("srcRate", player?.rate ?: 0).put("gaplessCount", gaplessCount).put("crossfadeMs", xfadeMs)
        }
        return o.toString()
    }
}
