package com.hanacx.player

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat
import com.hanacx.player.audio.BitPerfectRouter
import com.hanacx.player.audio.DspPresets
import com.hanacx.player.audio.DspSettings
import com.hanacx.player.audio.NativeEngine
import com.hanacx.player.audio.NativeAnalysis
import com.hanacx.player.audio.PlaybackEngine
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicInteger

/**
 * Exposed to the page as `HanacBridge` (see assets/native-bridge.js, which wraps it as `window.HanacNative`).
 * Methods run on a WebView binder thread. NOTE: addJavascriptInterface is visible to every script the page loads
 * (the page pulls Tailwind/Lucide from CDNs); the bridge can only control playback of files the user picked.
 */
class HanacBridge(private val ctx: Context, private val host: Host) {

    private val coverGeneration = AtomicInteger()

    /** Things only the Activity can do. */
    interface Host {
        fun pickFolder()                       // launch ACTION_OPEN_DOCUMENT_TREE
        fun libraryChanged(count: Int)         // a scan finished (-1 = failed)
    }

    @JavascriptInterface fun version(): Int = 9   // v9 adds stable SAF document-ID playback

    /** Read-only app/platform diagnostics. No device identifiers, file names, or file contents are returned. */
    @JavascriptInterface fun systemSnapshot(): String = try {
        val packageInfo = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
        val flags = ctx.applicationInfo.flags
        val folderCount = JSONArray(LibraryStore.foldersJson(ctx)).length()
        val readGrantCount = ctx.contentResolver.persistedUriPermissions.count { it.isReadPermission }
        val audioManager = ctx.getSystemService(Context.AUDIO_SERVICE) as android.media.AudioManager
        val outputDevices = JSONArray()
        val processExitHistory = JSONArray()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                val activityManager = ctx.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
                activityManager.getHistoricalProcessExitReasons(ctx.packageName, 0, 8).forEach { exit ->
                    val reasonName = when (exit.reason) {
                        android.app.ApplicationExitInfo.REASON_ANR -> "ANR"
                        android.app.ApplicationExitInfo.REASON_CRASH -> "JAVA_CRASH"
                        android.app.ApplicationExitInfo.REASON_CRASH_NATIVE -> "NATIVE_CRASH"
                        android.app.ApplicationExitInfo.REASON_LOW_MEMORY -> "LOW_MEMORY_KILL"
                        android.app.ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "EXCESSIVE_RESOURCE_USAGE"
                        android.app.ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "INITIALIZATION_FAILURE"
                        android.app.ApplicationExitInfo.REASON_SIGNALED -> "OS_SIGNAL"
                        android.app.ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "DEPENDENCY_DIED"
                        android.app.ApplicationExitInfo.REASON_USER_REQUESTED -> "USER_REQUESTED"
                        android.app.ApplicationExitInfo.REASON_USER_STOPPED -> "USER_STOPPED"
                        android.app.ApplicationExitInfo.REASON_FREEZER -> "APP_FREEZER"
                        android.app.ApplicationExitInfo.REASON_EXIT_SELF -> "EXIT_SELF"
                        else -> "OTHER"
                    }
                    val traceAvailable = if (exit.reason == android.app.ApplicationExitInfo.REASON_ANR ||
                        (exit.reason == android.app.ApplicationExitInfo.REASON_CRASH_NATIVE &&
                            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)) {
                        try { exit.traceInputStream?.use { true } ?: false } catch (_: Throwable) { false }
                    } else false
                    processExitHistory.put(JSONObject()
                        .put("reason", exit.reason).put("reasonName", reasonName)
                        .put("status", exit.status).put("timestampMs", exit.timestamp)
                        .put("description", (exit.description ?: "").take(300))
                        .put("processName", exit.processName.take(120))
                        .put("importance", exit.importance)
                        .put("pssKb", exit.pss).put("rssKb", exit.rss)
                        .put("traceAvailable", traceAvailable))
                }
            } catch (_: Throwable) {
                // Historical process-exit information is optional on vendor Android builds.
            }
        }
        if (Build.VERSION.SDK_INT >= 23) {
            audioManager.getDevices(android.media.AudioManager.GET_DEVICES_OUTPUTS).take(16).forEach { device ->
                val rates = JSONArray()
                device.sampleRates.take(16).forEach { rates.put(it) }
                val channels = JSONArray()
                device.channelCounts.take(16).forEach { channels.put(it) }
                val encodings = JSONArray()
                device.encodings.take(16).forEach { encodings.put(it) }
                val typeName = when (device.type) {
                    android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "built_in_speaker"
                    android.media.AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "earpiece"
                    android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> "wired_headphones"
                    android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired_headset"
                    android.media.AudioDeviceInfo.TYPE_USB_DEVICE -> "usb_device"
                    android.media.AudioDeviceInfo.TYPE_USB_HEADSET -> "usb_headset"
                    android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "bluetooth_a2dp"
                    android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "bluetooth_sco"
                    android.media.AudioDeviceInfo.TYPE_HDMI -> "hdmi"
                    else -> "other"
                }
                outputDevices.put(JSONObject().put("type", device.type).put("typeName", typeName)
                    .put("productName", device.productName.toString().take(80))
                    .put("sampleRates", rates).put("channelCounts", channels).put("encodings", encodings))
            }
        }
        val notificationGranted = Build.VERSION.SDK_INT < 33 ||
            ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED
        val recordAudioGranted = ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val versionCode = if (Build.VERSION.SDK_INT >= 28) packageInfo.longVersionCode else packageInfo.versionCode.toLong()
        val webViewPackage = if (Build.VERSION.SDK_INT >= 26) WebView.getCurrentWebViewPackage() else null
        val webViewVersionCode = if (webViewPackage != null && Build.VERSION.SDK_INT >= 28) webViewPackage.longVersionCode
            else webViewPackage?.versionCode?.toLong() ?: 0L
        JSONObject()
            .put("available", true)
            .put("sdkInt", Build.VERSION.SDK_INT)
            .put("targetSdk", ctx.applicationInfo.targetSdkVersion)
            .put("versionName", packageInfo.versionName ?: "")
            .put("versionCode", versionCode)
            .put("webViewPackage", webViewPackage?.packageName ?: "")
            .put("webViewVersionName", webViewPackage?.versionName ?: "")
            .put("webViewVersionCode", webViewVersionCode)
            .put("webViewAvailable", webViewPackage != null)
            .put("audioMode", audioManager.mode)
            .put("musicActive", audioManager.isMusicActive)
            .put("musicVolume", audioManager.getStreamVolume(android.media.AudioManager.STREAM_MUSIC))
            .put("musicVolumeMax", audioManager.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC))
            .put("audioOutputInventory", outputDevices)
            .put("processExitHistory", processExitHistory)
            .put("processExitHistoryAvailable", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
            .put("lastJavaCrash", AudioCrashDiagnostics.snapshot(ctx))
            .put("notificationPermissionGranted", notificationGranted)
            .put("recordAudioPermissionGranted", recordAudioGranted)
            .put("folderGrantCount", folderCount)
            .put("persistedReadGrantCount", readGrantCount)
            .put("allowBackupEnabled", (flags and ApplicationInfo.FLAG_ALLOW_BACKUP) != 0)
            .put("cleartextTrafficAllowed", (flags and ApplicationInfo.FLAG_USES_CLEARTEXT_TRAFFIC) != 0)
            .put("debuggableBuild", (flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0)
            .toString()
    } catch (e: Throwable) {
        JSONObject().put("available", false).put("error", e.javaClass.simpleName).toString()
    }

    /** Web-audio path: mirrors page playback so the foreground service keeps the app alive. */
    @JavascriptInterface fun nowPlaying(title: String?, artist: String?, playing: Boolean) {
        val wasIdle = PlaybackEngine.mode == PlaybackEngine.Mode.IDLE
        PlaybackEngine.webState(title, artist, playing)
        if (playing || !wasIdle) startService()
    }

    /** Accepts a resized data URI or an HTTPS image URL from the WebView. Image work never runs on the bridge thread. */
    @JavascriptInterface fun setCover(data: String?) {
        val generation = coverGeneration.incrementAndGet()
        if (data.isNullOrBlank()) {
            PlaybackEngine.setCover(null)
            return
        }
        if (data.length > MAX_COVER_BASE64_CHARS) return

        Thread({
            val bitmap = try {
                val bytes = if (data.startsWith("url:")) {
                    downloadHttpsImage(data.removePrefix("url:"))
                } else {
                    val encoded = data.substringAfter("base64,", "")
                    if (encoded.isBlank() || encoded.length > MAX_COVER_BASE64_CHARS) null
                    else Base64.decode(encoded, Base64.DEFAULT)
                }
                if (bytes != null && bytes.isNotEmpty() && bytes.size <= MAX_COVER_BYTES) decodeScaled(bytes, 512)
                else null
            } catch (_: Throwable) { null }

            if (generation == coverGeneration.get() && bitmap != null) PlaybackEngine.setCover(bitmap)
        }, "hx-cover-load").apply {
            isDaemon = true
            start()
        }
    }

    private fun downloadHttpsImage(rawUrl: String): ByteArray? {
        var current = try { URL(rawUrl) } catch (_: Exception) { return null }
        for (hop in 0..3) {
            if (!current.protocol.equals("https", ignoreCase = true)) return null
            val connection = try { current.openConnection() as? HttpURLConnection ?: return null }
                catch (_: Exception) { return null }
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 5000
                connection.readTimeout = 5000
                connection.useCaches = false
                connection.requestMethod = "GET"
                connection.setRequestProperty("Accept", "image/*")
                val code = connection.responseCode
                if (code in 300..399) {
                    val location = connection.getHeaderField("Location") ?: return null
                    current = try { URL(current, location) } catch (_: Exception) { return null }
                    continue
                }
                if (code !in 200..299) return null
                val type = connection.contentType?.substringBefore(';')?.trim()?.lowercase()
                if (!type.isNullOrEmpty() && !type.startsWith("image/")) return null
                if (connection.contentLengthLong > MAX_COVER_BYTES) return null

                val output = ByteArrayOutputStream()
                connection.inputStream.use { input ->
                    val buffer = ByteArray(8192)
                    var total = 0
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > MAX_COVER_BYTES) return null
                        output.write(buffer, 0, count)
                    }
                }
                return output.toByteArray().takeIf { it.isNotEmpty() }
            } catch (_: Throwable) {
                return null
            } finally {
                connection.disconnect()
            }
        }
        return null
    }

    private fun decodeScaled(bytes: ByteArray, maxEdge: Int): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth / sample, bounds.outHeight / sample) > maxEdge && sample < 128) sample *= 2
        val options = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    }

    /** Native path: decode + Oboe. Returns false when the file was not picked through the chooser (unknown Uri). */
    @JavascriptInterface fun playPicked(fileName: String, size: Long, startMs: Long, title: String?, artist: String?, bitPerfect: Boolean): Boolean {
        val uri = PickedFiles.find(fileName, size) ?: return false
        PlaybackEngine.playNative(uri, startMs, title ?: fileName, artist, bitPerfect)
        startService()
        return true
    }

    /** Stable identity path for files supplied by the Android folder scanner. */
    @JavascriptInterface fun playPickedById(fileId: String, startMs: Long, title: String?, artist: String?, bitPerfect: Boolean): Boolean {
        val uri = PickedFiles.findById(fileId) ?: return false
        PlaybackEngine.playNative(uri, startMs, title ?: "HANAC-X", artist, bitPerfect)
        startService()
        return true
    }

    /** Legacy name/size lookup remains for files selected through the system chooser. */
    @JavascriptInterface fun canPlay(fileName: String, size: Long): Boolean = PickedFiles.find(fileName, size) != null
    @JavascriptInterface fun canPlayById(fileId: String): Boolean = PickedFiles.findById(fileId) != null
    /** Software volume 0..1 for native playback. False = not applied (bit-perfect: use the system / DAC volume). */
    @JavascriptInterface fun setVolume(v: Double): Boolean = PlaybackEngine.setVolume(v.toFloat())
    /** System media volume 0..1: the way to change the level in bit-perfect mode without touching the samples. */
    @JavascriptInterface fun setSystemVolume(v: Double): Boolean = PlaybackEngine.setSystemVolume(v.toFloat())
    /** Current system media volume 0..1, or -1 if unavailable. */
    @JavascriptInterface fun getSystemVolume(): Double = PlaybackEngine.getSystemVolume().toDouble()

    @JavascriptInterface fun pause() = PlaybackEngine.command("pause")
    @JavascriptInterface fun resume() = PlaybackEngine.command("play")
    @JavascriptInterface fun seek(ms: Long) = PlaybackEngine.seekNative(ms)
    @JavascriptInterface fun stopNative() = PlaybackEngine.stopNative()
    @JavascriptInterface fun endSession() = PlaybackEngine.endSession()
    @JavascriptInterface fun status(): String = PlaybackEngine.statusJson()

    /**
     * Reads tags for one SAF library item on demand (not during folder scans).
     * MediaMetadataRetriever supplies common fields/artwork; the Rust parser supplies
     * ReplayGain and embedded lyrics for supported containers. Only a bounded 512 KiB
     * prefix is read, and no PCM/audio payload is retained.
     */
    @JavascriptInterface fun fileMetadata(fileName: String, size: Long): String =
        fileMetadataFor(PickedFiles.find(fileName, size))

    @JavascriptInterface fun fileMetadataById(fileId: String): String =
        fileMetadataFor(PickedFiles.findById(fileId))

    private fun fileMetadataFor(uri: Uri?): String {
        val out = JSONObject().put("available", false)
        if (uri == null) return out.put("error", "file_not_found").toString()
        var retriever: MediaMetadataRetriever? = null
        try {
            val mr = MediaMetadataRetriever()
            retriever = mr
            mr.setDataSource(ctx, uri)
            fun putText(key: String, metadataKey: Int) {
                val value = mr.extractMetadata(metadataKey)?.trim()
                if (!value.isNullOrEmpty()) out.put(key, value)
            }
            putText("title", MediaMetadataRetriever.METADATA_KEY_TITLE)
            putText("artist", MediaMetadataRetriever.METADATA_KEY_ARTIST)
            putText("album", MediaMetadataRetriever.METADATA_KEY_ALBUM)
            putText("albumArtist", MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST)
            putText("genre", MediaMetadataRetriever.METADATA_KEY_GENRE)
            val duration = mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
            if (duration != null && duration >= 0L) out.put("durationMs", duration)
            val picture = mr.embeddedPicture
            if (picture != null && picture.isNotEmpty() && picture.size <= MAX_METADATA_ART_BYTES) {
                val mime = when {
                    picture.size >= 8 && picture[0] == 0x89.toByte() && picture[1] == 0x50.toByte() &&
                        picture[2] == 0x4e.toByte() && picture[3] == 0x47.toByte() -> "image/png"
                    picture.size >= 3 && picture[0] == 0xff.toByte() && picture[1] == 0xd8.toByte() &&
                        picture[2] == 0xff.toByte() -> "image/jpeg"
                    else -> "image/jpeg"
                }
                out.put("pictureBase64", Base64.encodeToString(picture, Base64.NO_WRAP))
                out.put("pictureMime", mime)
            }
        } catch (e: Exception) {
            out.put("retrieverError", e.javaClass.simpleName)
        } finally {
            try { retriever?.release() } catch (_: Exception) {}
        }

        var tagParserAvailable = false
        try {
            tagParserAvailable = NativeAnalysis.available
            if (tagParserAvailable) {
                val tags = ctx.contentResolver.openInputStream(uri)?.use { stream ->
                    val head = ByteArray(MAX_METADATA_HEAD_BYTES)
                    var length = 0
                    while (length < head.size) {
                        val n = stream.read(head, length, head.size - length)
                        if (n <= 0) break
                        length += n
                    }
                    if (length > 0) NativeAnalysis.parseTags(head, length) else null
                }
                if (tags != null) {
                    fun putTagText(key: String, value: String?) {
                        if (out.optString(key).isBlank() && !value.isNullOrBlank()) out.put(key, value)
                    }
                    fun putTagNumber(key: String, value: Double?) {
                        if (!out.has(key) && value != null && value.isFinite()) out.put(key, value)
                    }
                    putTagText("title", tags.title)
                    putTagText("artist", tags.artist)
                    putTagText("album", tags.album)
                    putTagText("albumArtist", tags.albumArtist)
                    putTagText("genre", tags.genre)
                    putTagText("lyrics", tags.lyrics)
                    if (!out.has("durationMs") && tags.durationMs != null) out.put("durationMs", tags.durationMs)
                    putTagNumber("replayGainTrackDb", tags.replayGainTrackDb)
                    putTagNumber("replayGainTrackPeak", tags.replayGainTrackPeak)
                    putTagNumber("replayGainAlbumDb", tags.replayGainAlbumDb)
                    putTagNumber("replayGainAlbumPeak", tags.replayGainAlbumPeak)
                    out.put("tagsTruncated", tags.truncated)
                }
            }
        } catch (e: Exception) {
            out.put("tagReadError", e.javaClass.simpleName)
        }
        out.put("tagParserAvailable", tagParserAvailable)
        out.put("available", out.has("title") || out.has("artist") || out.has("album") ||
            out.has("durationMs") || out.has("pictureBase64") || out.has("replayGainTrackDb") ||
            out.has("replayGainAlbumDb") || out.has("lyrics"))
        return out.toString()
    }

    @JavascriptInterface fun auditReport(): String = PlaybackEngine.auditReportJson()

    companion object {
        private const val MAX_METADATA_HEAD_BYTES = 512 * 1024
        private const val MAX_METADATA_ART_BYTES = 512 * 1024
        private const val MAX_COVER_BYTES = 4 * 1024 * 1024
        private const val MAX_COVER_BASE64_CHARS = MAX_COVER_BYTES * 4 / 3 + 256
    }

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
    @JavascriptInterface fun preloadNext(fileName: String, size: Long, title: String?, artist: String?): Boolean {
        val uri = PickedFiles.find(fileName, size) ?: return false
        PlaybackEngine.preloadNextNative(uri, title ?: fileName, artist)
        return true
    }
    @JavascriptInterface fun preloadNextById(fileId: String, title: String?, artist: String?): Boolean {
        val uri = PickedFiles.findById(fileId) ?: return false
        PlaybackEngine.preloadNextNative(uri, title ?: "HANAC-X", artist)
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
    /** [{id,name,size,path,mtime}] from the last scan (audio + .lrc), path relative to the granted folder. */
    @JavascriptInterface fun libraryJson(): String = LibraryStore.json()

    private fun startService() =
        ContextCompat.startForegroundService(ctx, Intent(ctx, PlaybackService::class.java))
}
