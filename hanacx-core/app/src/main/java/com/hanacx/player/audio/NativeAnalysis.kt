package com.hanacx.player.audio

import org.json.JSONObject
import kotlin.math.log10

/**
 * Offline analysis done by the Rust companion library (rust/, linked into libhanacx_jni.so): EBU R128 / BS.1770-4 loudness and ReplayGain,
 * tag parsing (ID3v1/v2, FLAC, Ogg Vorbis/Opus, MP4) and waveform overviews. JNI shim: app/src/main/cpp/native_analysis.cpp.
 *
 * Nothing here runs on the audio thread. Every call is safe to make from any other thread; none of them blocks on the audio engine.
 *
 * [available] is false when the APK was built without Rust (`-PskipRust=true` or no cargo on the build machine) or when the library's ABI
 * does not match the header it was compiled against. Callers must handle that: every function returns null / false then, and the rest of
 * the app is unaffected.
 */
object NativeAnalysis {
    private val linked: Boolean = try { System.loadLibrary("hanacx_jni"); true } catch (e: UnsatisfiedLinkError) { false }

    /** True when the Rust library is part of this build and its ABI version matches. */
    val available: Boolean by lazy { linked && try { nAvailable() } catch (e: UnsatisfiedLinkError) { false } }

    private external fun nAvailable(): Boolean
    private external fun nLoudnessNew(rate: Int, channels: Int): Long
    private external fun nLoudnessPush(handle: Long, data: FloatArray, offsetFrames: Int, frames: Int): Int
    private external fun nLoudnessResult(handle: Long): DoubleArray?
    private external fun nLoudnessFree(handle: Long)
    private external fun nTagsJson(data: ByteArray, len: Int): String?
    private external fun nTagsPicture(data: ByteArray, len: Int): ByteArray?
    private external fun nWaveform(pcm: FloatArray, frames: Int, channels: Int, buckets: Int): FloatArray?

    // ---- loudness / ReplayGain -------------------------------------------------------------------------------------------------

    /**
     * Result of one measurement. LUFS / LU values are -Infinity when the programme had nothing measurable (silence, or shorter than 400 ms).
     * [samplePeak] and [truePeak] are linear (1.0 = full scale); [truePeak] is the 4x-oversampled inter-sample peak (BS.1770-4 Annex 2).
     */
    data class LoudnessResult(
        val integratedLufs: Double,
        val loudnessRangeLu: Double,
        val momentaryMaxLufs: Double,
        val shortTermMaxLufs: Double,
        val samplePeak: Double,
        val truePeak: Double,
        val blocks: Long,
    ) {
        /** False for silence / too-short programmes (nothing to base a gain on). */
        val measurable: Boolean get() = integratedLufs.isFinite()
        val truePeakDbtp: Double get() = if (truePeak > 0.0) 20.0 * log10(truePeak) else Double.NEGATIVE_INFINITY

        /**
         * ReplayGain 2.0 style track gain: `target - integrated`, with the reference level -18 LUFS by default. Clamped to the range
         * [NativeEngine.nSetReplayGain] accepts (-24..+12 dB). Null when the programme is not measurable.
         * This is only a gain: the native true-peak limiter after the DSP chain still guards the output, nothing is "peak-protected" here.
         */
        fun replayGainDb(targetLufs: Double = -18.0): Double? =
            if (measurable) (targetLufs - integratedLufs).coerceIn(-24.0, 12.0) else null
    }

    /**
     * One streaming loudness measurement. Feed decoded PCM in any chunk size, then call [result]; [close] releases the native state (idempotent).
     * Methods are synchronized, so closing from another thread while a push is in flight is safe.
     * To pool an album, measure each track in its own job and keep the per-track results; album-level pooling lives in the Rust crate
     * (`hxr_loudness_merge` / `hxr_album_loudness`) and is not exposed to Kotlin yet.
     */
    class LoudnessJob internal constructor(private var handle: Long, val channels: Int) : AutoCloseable {
        /** Pushes [frames] interleaved frames of [interleaved], starting at frame [offsetFrames]. False on a bad range or a closed job. */
        @Synchronized
        fun push(interleaved: FloatArray, offsetFrames: Int = 0, frames: Int = interleaved.size / channels - offsetFrames): Boolean {
            if (handle == 0L || offsetFrames < 0 || frames < 0) return false
            return NativeAnalysis.nLoudnessPush(handle, interleaved, offsetFrames, frames) == 0
        }

        /** Finishes the measurement (does not consume the job: you may keep pushing and ask again). Null on failure / closed job. */
        @Synchronized
        fun result(): LoudnessResult? {
            if (handle == 0L) return null
            val v = NativeAnalysis.nLoudnessResult(handle) ?: return null
            if (v.size < 7) return null
            return LoudnessResult(v[0], v[1], v[2], v[3], v[4], v[5], v[6].toLong())
        }

        @Synchronized
        override fun close() {
            if (handle != 0L) { NativeAnalysis.nLoudnessFree(handle); handle = 0L }
        }
    }

    /** Starts a measurement for PCM at [rate] Hz with [channels] interleaved channels (1..8). Null when unavailable or the format is invalid. */
    fun startLoudness(rate: Int, channels: Int): LoudnessJob? {
        if (!available) return null
        val h = nLoudnessNew(rate, channels)
        return if (h == 0L) null else LoudnessJob(h, channels)
    }

    // ---- tags --------------------------------------------------------------------------------------------------------------------

    /** Fields are null when the file does not carry them. [durationMs], [sampleRate], ... come from the container header when it has one. */
    data class TagInfo(
        val container: String,
        val title: String?, val artist: String?, val album: String?, val albumArtist: String?,
        val composer: String?, val genre: String?, val date: String?, val lyrics: String?,
        val year: Int?, val track: Int?, val trackTotal: Int?, val disc: Int?, val discTotal: Int?,
        val sampleRate: Int?, val channels: Int?, val bitsPerSample: Int?, val durationMs: Long?,
        val replayGainTrackDb: Double?, val replayGainTrackPeak: Double?,
        val replayGainAlbumDb: Double?, val replayGainAlbumPeak: Double?,
        val pictureBytes: Int?, val pictureKind: Int?, val pictureMime: String?,
        /** True when the buffer ended inside a tag / picture: the values are what was readable, pass a longer head to get the rest. */
        val truncated: Boolean,
    )

    /**
     * Parses the tags in [head] (the first [len] bytes of the file; 256 KiB covers most files, a cover-art-heavy one may need ~1-2 MiB; MP4 with
     * `moov` at the end needs the whole file). For ID3v1 the last 128 bytes of the file must be the last 128 bytes of the buffer, so pass
     * the whole file when the buffer is not a prefix of a bigger one. Null when the format is not recognised.
     * The parsers treat the bytes as untrusted: malformed input yields null / `truncated`, never a crash.
     */
    fun parseTags(head: ByteArray, len: Int = head.size): TagInfo? {
        if (!available || len < 0 || len > head.size) return null
        val json = nTagsJson(head, len) ?: return null
        return try { tagInfoFromJson(JSONObject(json)) } catch (e: org.json.JSONException) { null }
    }

    /** The embedded cover art as its original encoded bytes (JPEG / PNG / ...), or null when the file has none. Same [head] rules as [parseTags]. */
    fun tagPicture(head: ByteArray, len: Int = head.size): ByteArray? {
        if (!available || len < 0 || len > head.size) return null
        return nTagsPicture(head, len)
    }

    private fun JSONObject.str(k: String): String? = if (has(k) && !isNull(k)) getString(k) else null
    private fun JSONObject.int(k: String): Int? = if (has(k) && !isNull(k)) getDouble(k).toInt() else null
    private fun JSONObject.dbl(k: String): Double? = if (has(k) && !isNull(k)) getDouble(k) else null

    internal fun tagInfoFromJson(o: JSONObject) = TagInfo(
        container = o.str("container") ?: "unknown",
        title = o.str("title"), artist = o.str("artist"), album = o.str("album"), albumArtist = o.str("albumArtist"),
        composer = o.str("composer"), genre = o.str("genre"), date = o.str("date"), lyrics = o.str("lyrics"),
        year = o.int("year"), track = o.int("track"), trackTotal = o.int("trackTotal"), disc = o.int("disc"), discTotal = o.int("discTotal"),
        sampleRate = o.int("sampleRate"), channels = o.int("channels"), bitsPerSample = o.int("bitsPerSample"),
        durationMs = o.dbl("durationMs")?.toLong(),
        replayGainTrackDb = o.dbl("replayGainTrackDb"), replayGainTrackPeak = o.dbl("replayGainTrackPeak"),
        replayGainAlbumDb = o.dbl("replayGainAlbumDb"), replayGainAlbumPeak = o.dbl("replayGainAlbumPeak"),
        pictureBytes = o.int("pictureBytes"), pictureKind = o.int("pictureKind"), pictureMime = o.str("pictureMime"),
        truncated = o.optBoolean("truncated", false),
    )

    // ---- waveform overview -------------------------------------------------------------------------------------------------------

    /** Per-bucket minimum and maximum over all channels (both arrays have `buckets` entries, values in -1..1). */
    class Waveform(val min: FloatArray, val max: FloatArray) {
        val buckets: Int get() = min.size
    }

    /** Reduces [frames] interleaved frames of [pcm] (1..8 channels) to [buckets] (1..65536) min/max pairs for drawing a seek bar. Null on bad arguments. */
    fun waveform(pcm: FloatArray, frames: Int, channels: Int, buckets: Int): Waveform? {
        if (!available) return null
        val both = nWaveform(pcm, frames, channels, buckets) ?: return null
        val n = both.size / 2
        if (n != buckets) return null
        return Waveform(both.copyOfRange(0, n), both.copyOfRange(n, 2 * n))
    }
}
