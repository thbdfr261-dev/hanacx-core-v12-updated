package com.hanacx.player

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat
import com.hanacx.player.audio.BitPerfectRouter
import com.hanacx.player.audio.DspPresets
import com.hanacx.player.audio.DspSettings
import com.hanacx.player.audio.NativeEngine
import com.hanacx.player.audio.PlaybackEngine
import org.json.JSONArray
import org.json.JSONObject

/**
 * Exposed to the page as `HanacBridge` (see assets/native-bridge.js, which wraps it as `window.HanacNative`).
 * Methods run on a WebView binder thread. NOTE: addJavascriptInterface is visible to every script the page loads
 * (the page pulls Tailwind/Lucide from CDNs); the bridge can only control playback of files the user picked.
 */
class HanacBridge(private val ctx: Context, private val host: Host) {

    /** Things only the Activity can do. */
    interface Host {
        fun pickFolder()                       // launch ACTION_OPEN_DOCUMENT_TREE
        fun libraryChanged(count: Int)         // a scan finished (-1 = failed)
    }

    @JavascriptInterface fun version(): Int = 5   // v5 adds persistent SAF library folders; v4 adds native crossfade; v3 adds gapless queue, ReplayGain, speed, and spectrum

    /** Web-audio path: mirrors page playback so the foreground service keeps the app alive. */
    @JavascriptInterface fun nowPlaying(title: String?, artist: String?, playing: Boolean) {
        val wasIdle = PlaybackEngine.mode == PlaybackEngine.Mode.IDLE
        PlaybackEngine.webState(title, artist, playing)
        if (playing || !wasIdle) startService()
    }

    /** Native path: decode + Oboe. Returns false when the file was not picked through the chooser (unknown Uri). */
    @JavascriptInterface fun playPicked(fileName: String, size: Long, nativeUri: String?, startMs: Long, title: String?, artist: String?, bitPerfect: Boolean): Boolean {
        val uri = PickedFiles.find(fileName, size, nativeUri) ?: return false
        if (!PlaybackEngine.playNative(uri, startMs, title ?: fileName, artist, bitPerfect)) return false
        startService()
        return true
    }

    /** True when this file was picked through the chooser, i.e. native can play it (lets the page decide before it stops anything). */
    @JavascriptInterface fun canPlay(fileName: String, size: Long, nativeUri: String?): Boolean = PickedFiles.find(fileName, size, nativeUri) != null
    /** Software volume 0..1 for native playback. False = not applied (bit-perfect: use the system / DAC volume). */
    @JavascriptInterface fun setVolume(v: Double): Boolean = PlaybackEngine.setVolume(v.toFloat())
    /** System media volume 0..1: the way to change the level in bit-perfect mode without touching the samples. */
    @JavascriptInterface fun setSystemVolume(v: Double): Boolean = PlaybackEngine.setSystemVolume(v.toFloat())
    /** Current system media volume 0..1, or -1 if unavailable. */
    @JavascriptInterface fun getSystemVolume(): Double = PlaybackEngine.getSystemVolume().toDouble()

    @JavascriptInterface fun pause() = PlaybackEngine.command("pause")
    @JavascriptInterface fun resume() = PlaybackEngine.command("play")
    @JavascriptInterface fun seek(ms: Long) = PlaybackEngine.seekTo(ms)
    @JavascriptInterface fun stopNative() = PlaybackEngine.stopNative()
    @JavascriptInterface fun endSession() = PlaybackEngine.endSession()
    @JavascriptInterface fun status(): String = PlaybackEngine.statusJson()

    /** Native DSP chain. `json`: see DspSettings.fromJson (or `{"preset":"warm"}`). Returns false on bad input. Applies to native playback only. */
    @JavascriptInterface fun setDsp(json: String): Boolean = try {
        val j = JSONObject(json)
        val s = if (j.has("preset")) DspPresets.byName(j.getString("preset")) else DspSettings.fromJson(j)
        s != null && NativeEngine.setDsp(s)
    } catch (_: Exception) { false }
    /** [inPeakDb, outPeakDb, grLow, grMid, grHigh, momentaryLufs, shortTermLufs, integratedLufs] as JSON; -200 = n/a. */
    @JavascriptInterface fun dspMeters(): String = try { JSONArray(NativeEngine.nDspMeters().map { it.toDouble() }).toString() } catch (_: Throwable) { "[]" }
    @JavascriptInterface fun resetLoudness() { try { NativeEngine.nResetLoudness() } catch (_: Throwable) {} }
    @JavascriptInterface fun setDither(mode: Int) { try { NativeEngine.nSetDither(mode) } catch (_: Throwable) {} }

    /** Queue the next picked file for gapless playback (native only). False when the file is unknown to the chooser. */
    @JavascriptInterface fun preloadNext(fileName: String, size: Long, nativeUri: String?, title: String?, artist: String?): Boolean {
        val uri = PickedFiles.find(fileName, size, nativeUri) ?: return false
        PlaybackEngine.preloadNextNative(uri, title ?: fileName, artist)
        return true
    }
    @JavascriptInterface fun clearNext() = PlaybackEngine.preloadNextNative(null, null, null)
    /** Native crossfade (bridge v4): length in ms, 0 = off. Used for the hop to the file queued with preloadNext (same rate/channels, otherwise the page advances as usual). */
    @JavascriptInterface fun setCrossfade(ms: Int) = PlaybackEngine.setCrossfade(ms)
    /** ReplayGain (dB) of the file about to be queued with preloadNext; call it just before. NaN = none. */
    @JavascriptInterface fun setNextReplayGain(db: Double) = PlaybackEngine.setNextReplayGain(db.toFloat())
    @JavascriptInterface fun setReplayGain(db: Double) = PlaybackEngine.setReplayGain(db.toFloat())
    @JavascriptInterface fun setSpeed(speed: Double): Boolean = PlaybackEngine.setSpeed(speed.toFloat())
    /** 192 floats as JSON: 64 spectrum bins (0..1), 64 waveform L, 64 waveform R. */
    @JavascriptInterface fun spectrum(): String = PlaybackEngine.spectrumJson()

    /** USB DAC + its mixer formats (bit-perfect candidates on Android 14+). */
    @JavascriptInterface fun dacInfo(): String {
        val o = JSONObject()
        try {
            val r = BitPerfectRouter(ctx)
            val d = r.findUsbDac() ?: return o.put("found", false).toString()
            o.put("found", true).put("name", d.productName.toString()).put("rates", JSONArray(r.ratesOf(d)))
        } catch (e: Exception) { o.put("found", false).put("error", e.message ?: "") }
        return o.toString()
    }

    /** Persistent library (bridge v5). Folder grants and picked-file Uris survive app restarts. */
    @JavascriptInterface fun pickFolder() = host.pickFolder()
    @JavascriptInterface fun libraryFolders(): String = LibraryStore.foldersJson(ctx)
    @JavascriptInterface fun removeFolder(uri: String) { LibraryStore.removeTree(ctx, Uri.parse(uri)); host.libraryChanged(-2) }
    /** Async: calls HanacNative._onLibrary(count) when done. */
    @JavascriptInterface fun rescanLibrary() = LibraryStore.rescanAsync(ctx) { host.libraryChanged(it) }
    /** [{name,size,path,mtime}] from the last scan (audio + .lrc), path relative to the granted folder. */
    @JavascriptInterface fun libraryJson(): String = LibraryStore.json()
    /** Embedded artwork for one SAF track, requested lazily by the Library UI. */
    @JavascriptInterface fun trackArtwork(nativeUri: String): String =
        try { LibraryStore.artworkDataUri(ctx, Uri.parse(nativeUri)) ?: "" } catch (_: Throwable) { "" }

    private fun startService() =
        ContextCompat.startForegroundService(ctx, Intent(ctx, PlaybackService::class.java))
}
