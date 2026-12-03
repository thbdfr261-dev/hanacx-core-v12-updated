package com.hanacx.player.audio

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Decodes one file with MediaExtractor + MediaCodec (float PCM when the codec allows) and feeds [NativeEngine].
 * It is the ONLY producer: it opens the engine itself once the real output format is known, so nWrite/nOpen never race.
 * Stopping: [halt] then [join] BEFORE anyone calls NativeEngine.nClose. After the end of the file the thread stays alive (idle) so a
 * later [seek] (user scrubs back) still works; [halt] ends it.
 */
class NativeTrackPlayer(
    private val ctx: Context,
    private val uri: Uri,
    private val startMs: Long,
    private val host: Host,
) : Thread("hanacx-decoder") {

    interface Host {
        /** What the decoder really hands us. srcBits = bit depth of the file (0 = unknown); decodeBits = exact bits our float pipeline keeps (8/16/24). Called before [openOutput]. */
        fun onFormat(srcBits: Int, decodeBits: Int, lossless: Boolean, channels: Int)
        /** Open/reopen the engine for this PCM format (channels = SOURCE channels, 1..8). Called on the decoder thread. */
        fun openOutput(rate: Int, channels: Int): Boolean
        fun onDuration(ms: Long)
        fun onError(msg: String)
        /** Decoder accepted a seek and flushed the old queued audio. */
        fun onSeekApplied(ms: Long) {}
        /** The queued next file started to play (audibly) with no gap; [ms] = its duration. Decoder thread. */
        fun onGaplessTrackStarted(uri: Uri, ms: Long) {}
        /** Crossfade length in ms (0 = off). Read on the decoder thread. */
        fun crossfadeMs(): Int = 0
    }

    @Volatile private var stopReq = false
    @Volatile private var seekToMs = -1L
    @Volatile var eos = false; private set          // everything (incl. the SRC tail) has been handed to the engine
    @Volatile var baseMs = startMs; private set
    @Volatile var rate = 0; private set

    fun halt() { stopReq = true }
    fun seek(ms: Long) { seekToMs = ms.coerceAtLeast(0) }
    /** Queue the next file for gapless playback (null clears). Only used when its rate/channels equal the current stream. */
    fun queueNext(next: Uri?) { nextUri = next }

    @Volatile private var nextUri: Uri? = null
    private var activeCh = 0
    private var gapUri: Uri? = null; private var gapDur = 0L; private var gapAtFrames = 0L     // decoder thread only
    private var gapPrevUri: Uri? = null                                                          // the file the page still believes is playing while a gapless hop is pending
    private var redoUri: Uri? = null; private var redoMs = 0L                                    // a seek that arrived during the hop: restart the old file here
    private var gapFireAt = 0L                                                                   // played-frames mark at which the page switches to the next file (gapless: = gapAtFrames; crossfade: middle of the fade)

    // ---- crossfade (decoder thread only) ----
    private var xfNext: Uri? = null            // the queued file whose head the captured tail will be blended with
    private var xfFadeFrames = 0               // requested fade length in source frames (already clamped)
    private var xfFade = 0                     // fade length the engine really armed
    private var xfChecked = false              // the next file was probed for this file (once)
    private var xfCapturing = false            // the tail of the current file is being held back in the engine
    private var xfFinished = false             // nXfadeFinish was called for this file
    private var fileRate = 0                  // sample rate of the file being decoded (the stream may run at another one: see NativeEngine.nSetInputRate)
    private var probeRate = 0                  // rate found by the last probeNext
    private var xfNextRate = 0
    private var hopRate = 0                    // set at a hop: the engine already converts the next file from this rate (its readFormat must not reopen the stream)
    private var xfRamp = false                 // the engine holds the ReplayGain: move it from the old to the new track's value along the fade (survives the file switch)
    private var xfRampFade = 0

    private enum class Kind { FIRST, NEXT, REDO }

    override fun run() {
        // This is the PCM producer, not Oboe's callback thread; keep it responsive under WebView/UI load.
        try { android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO) } catch (_: Throwable) {}
        var cur = uri; var start = startMs; var kind = Kind.FIRST
        while (!stopReq) {
            val next = decodeOne(cur, start, kind)
            if (next != null) { cur = next; start = 0; kind = Kind.NEXT; continue }
            val back = redoUri
            if (back != null && !stopReq) { redoUri = null; cur = back; start = redoMs; kind = Kind.REDO; continue }
            break
        }
    }

    /** Audible start of the gapless track reached: switch the position timeline and tell the host. */
    private fun fireGapless() {
        val u = gapUri ?: return; gapUri = null; gapPrevUri = null
        if (rate > 0) baseMs = -(gapAtFrames * 1000L / rate)
        host.onGaplessTrackStarted(u, gapDur)
    }
    private fun checkGap() {
        if (gapUri != null && NativeEngine.nPlayedFrames() >= gapFireAt) fireGapless()
        if (xfRamp) rgRamp()
    }
    /** Follows the fade as the DEVICE plays it, so the global ReplayGain and the mix's compensation stay in step (see Crossfader::arm). */
    private fun rgRamp() {
        val x = (NativeEngine.nPlayedFrames() - gapAtFrames).toFloat() / xfRampFade.coerceAtLeast(1)
        if (!NativeEngine.nXfadeRgTick(x)) { xfRamp = false; return }          // no hold (seek / cancel released it)
        if (x >= 1f) { NativeEngine.nXfadeRgEnd(true); xfRamp = false }
    }

    /** Duration in ms (0 = unknown) of [u] when it has the stream's channel count and a rate the engine can use (any, except in bit-perfect: the stream's own), else -1. Sets [probeRate]. */
    private fun probeNext(u: Uri): Long {
        val e = MediaExtractor()
        val convOk = NativeEngine.nInfo()[8] != 1                                     // another rate is converted natively, except in bit-perfect mode (samples must stay untouched)
        return try {
            e.setDataSource(ctx, u, null)
            var res = -1L
            for (i in 0 until e.trackCount) {
                val f = e.getTrackFormat(i)
                if (f.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
                    val r = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    if (f.getInteger(MediaFormat.KEY_CHANNEL_COUNT) == activeCh && (r == rate || convOk)) {
                        probeRate = r
                        res = if (f.containsKey(MediaFormat.KEY_DURATION)) f.getLong(MediaFormat.KEY_DURATION) / 1000 else 0L
                    }
                    break
                }
            }
            res
        } catch (_: Exception) { -1L } finally { e.release() }
    }
    private fun compatible(u: Uri): Boolean = probeNext(u) >= 0

    /**
     * Crossfade planning, called for every decoded chunk of the current file. True = start holding back the tail of this file now.
     * The tail is captured from (duration - fade - margin) on and runs to the real end of the file, so the fade always ends exactly where the
     * file ends even if the container's duration was a little off. Needs the next file queued by then (the page does that [fade + 6 s] ahead);
     * a late queue only shortens the fade, a missing one leaves the plain gapless hop.
     */
    private fun xfWantsCapture(durMs: Long, posMs: Long): Boolean {
        val ms = host.crossfadeMs()
        val q = nextUri
        if (xfChecked || ms <= 0 || q == null || durMs <= 0 || rate <= 0 || activeCh <= 0) return false
        if (NativeEngine.nXfadeRemaining() > 0) return false                          // this file is itself still fading in: very short track, keep it simple
        val fadeMs = minOf(ms.toLong(), durMs / 3)                                    // like the web crossfade: at most a third of the track
        if (fadeMs < XF_MIN_MS) return false
        val perMs = rate.toLong()
        if (posMs < durMs - fadeMs - XF_MARGIN_MS) return false                       // not in the capture zone yet
        xfChecked = true                                                              // from here on: probe the next file once per file
        if (durMs - posMs < XF_MIN_MS) return false                                   // queued too late: less than XF_MIN_MS left
        val durB = probeNext(q)                                                       // -1: other rate / channels -> no crossfade
        if (durB < 0) return false
        var frames = minOf(fadeMs, if (durB > 0) durB / 3 else fadeMs) * perMs / 1000 // the incoming file must hold the whole fade
        frames = minOf(frames, XF_MAX_FLOATS / activeCh - XF_MARGIN_MS * perMs / 1000 - 16384)   // engine keeps at most XF_MAX_FLOATS of tail
        if (frames < XF_MIN_MS * perMs / 1000) return false
        xfNext = q; xfNextRate = probeRate; xfFadeFrames = frames.toInt()        // fade length in the ENGINE's rate domain (the captured tail is converted there)
        return true
    }

    /** Tells the engine the rate of the file written next (drains the previous file's converted frames first). False = halted / seeked / not possible. */
    private fun switchInput(r: Int): Boolean {
        var tries = 0
        while (!NativeEngine.nSetInputRate(r)) { if (stopReq || seekToMs >= 0 || ++tries > 500) return false; checkGap(); sleep(4) }
        return true
    }

    /** Gives up the fade (memory bound hit, queue changed): everything captured goes out as plain audio. False when halted / seeked meanwhile. */
    private fun xfAbortToPlain(): Boolean {
        NativeEngine.nXfadeFinish(0, 0)
        while (!NativeEngine.nXfadeFlushPlain()) { if (stopReq || seekToMs >= 0) return false; checkGap(); sleep(4) }
        xfCapturing = false; xfFinished = true
        return true
    }

    /** Decodes one file. Returns the next file when it continues seamlessly into the queued track, else null (finished / error / halted). */
    private fun decodeOne(curUri: Uri, curStartMs: Long, kind: Kind): Uri? {
        var result: Uri? = null
        val ex = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            ex.setDataSource(ctx, curUri, null)
            var fmt: MediaFormat? = null
            for (i in 0 until ex.trackCount) {
                val f = ex.getTrackFormat(i)
                if (f.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) { ex.selectTrack(i); fmt = f; break }
            }
            if (fmt == null) { host.onError("no audio track"); return null }
            val mime = fmt.getString(MediaFormat.KEY_MIME)!!
            val durMs = if (fmt.containsKey(MediaFormat.KEY_DURATION)) fmt.getLong(MediaFormat.KEY_DURATION) / 1000 else 0L
            when (kind) {                                    // REDO: the page still shows the old file, its duration is already right
                Kind.FIRST -> { if (durMs > 0) host.onDuration(durMs) }
                Kind.NEXT -> gapDur = durMs
                Kind.REDO -> {}
            }
            val srcBits = when {
                fmt.containsKey("bits-per-sample") -> fmt.getInteger("bits-per-sample")      // KEY_BITS_PER_SAMPLE (string literal: not available on every API level)
                fmt.containsKey(MediaFormat.KEY_PCM_ENCODING) -> bitsOf(fmt.getInteger(MediaFormat.KEY_PCM_ENCODING))
                else -> 0
            }
            val lossless = mime == "audio/flac" || mime == "audio/raw" || mime == "audio/alac" || mime == "audio/x-ape"
            fmt.setInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_FLOAT)   // codecs that can't do float ignore it
            codec = MediaCodec.createDecoderByType(mime)
            codec.configure(fmt, null, null, 0)
            codec.start()

            xfNext = null; xfFadeFrames = 0; xfFade = 0; xfChecked = false; xfCapturing = false; xfFinished = false   // crossfade state is per file
            var prodBaseMs = curStartMs; var prodFrames = 0L          // position in this file = prodBaseMs + prodFrames * 1000 / fileRate (ms)
            var dropUntilUs = 0L
            if (curStartMs > 0) { ex.seekTo(curStartMs * 1000, MediaExtractor.SEEK_TO_PREVIOUS_SYNC); dropUntilUs = curStartMs * 1000 }

            val info = MediaCodec.BufferInfo()
            var inEos = false; var outEos = false; var eosFlushed = false
            var inCh = 2; var enc = AudioFormat.ENCODING_PCM_16BIT
            var fl = FloatArray(0)
            var formatKnown = false

            fun readFormat(f: MediaFormat): Boolean {
                val r = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                val c = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                enc = if (f.containsKey(MediaFormat.KEY_PCM_ENCODING)) f.getInteger(MediaFormat.KEY_PCM_ENCODING) else AudioFormat.ENCODING_PCM_16BIT
                if (bytesPer(enc) == 0) { host.onError("unsupported PCM encoding $enc"); return false }
                if (c !in 1..8) { host.onError("unsupported channel count $c"); return false }
                inCh = c
                host.onFormat(srcBits, minOf(bitsOf(enc), 24), lossless, c)
                if (hopRate != 0 && r == hopRate && c == activeCh) {
                    fileRate = r; hopRate = 0                                  // the engine already converts this file to the stream's rate
                } else if (rate == 0 || r != rate || c != activeCh) {
                    if (!host.openOutput(r, c)) { host.onError("cannot open audio output"); return false }
                    rate = r; activeCh = c; fileRate = r
                    if (gapUri != null) { gapAtFrames = 0; fireGapless() }      // format changed after all: the engine was reopened, nothing is buffered
                } else {
                    fileRate = r
                    if (!switchInput(r)) { host.onError("cannot set input rate"); return false }   // same rate as the stream: make sure no conversion is left over
                }
                formatKnown = true
                return true
            }

            while (!stopReq) {
                checkGap()
                val s = seekToMs
                if (s >= 0) {
                    seekToMs = -1
                    val prev = gapPrevUri
                    if (gapUri != null && prev != null) {
                        // The queued file is already in the ring (up to ~1 s ahead) but the page still shows the OLD file, so this seek is aimed at it.
                        // Cancel the hop: drop the buffered audio, restart the old file at the target and queue the next file again.
                        gapUri = null; gapPrevUri = null
                        if (nextUri == null) nextUri = curUri
                        NativeEngine.nXfadeRgEnd(false); xfRamp = false; hopRate = 0
                        NativeEngine.nFlush(); eos = false
                        host.onSeekApplied(s)
                        baseMs = s
                        redoUri = prev; redoMs = s
                        return null
                    }
                    ex.seekTo(s * 1000, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
                    codec.flush()
                    // MediaCodec enters the Flushed state here; restart it before the next dequeue/queue cycle.
                    codec.start()
                    inEos = false; outEos = false; eosFlushed = false; eos = false
                    dropUntilUs = s * 1000
                    NativeEngine.nXfadeRgEnd(true); xfRamp = false         // a seek inside the new track: settle on its ReplayGain
                    NativeEngine.nFlush()                                  // also drops a captured tail / running fade inside the engine
                    host.onSeekApplied(s)
                    xfCapturing = false; xfFinished = false; xfChecked = false; xfNext = null; prodBaseMs = s; prodFrames = 0
                    baseMs = s
                    continue
                }
                if (outEos) {
                    // (1) crossfade into the queued file: its tail was held back; write the plain part, then hand over (the fade itself runs inside nWrite)
                    if (xfCapturing) {
                        if (!xfFinished) {
                            if (nextUri != xfNext) xfFadeFrames = 0         // the page changed / cleared the queue meanwhile: no fade, plain hop
                            xfFade = NativeEngine.nXfadeFinish(xfFadeFrames, 0); xfFinished = true
                        }
                        if (!NativeEngine.nXfadeFlushPlain()) { checkGap(); sleep(4); continue }   // ring full: retry (halt / seek are handled at the top of the loop)
                        xfCapturing = false
                        val xq = nextUri
                        if (xq != null && xfFade > 0 && xq == xfNext && switchInput(xfNextRate)) {
                            nextUri = null
                            hopRate = xfNextRate
                            gapAtFrames = NativeEngine.nPlayedFrames() + NativeEngine.nBufferedFrames()   // the next file's first frame becomes audible here
                            gapFireAt = gapAtFrames + xfFade / 2                                         // the page switches to it in the middle of the fade
                            gapUri = xq; gapPrevUri = curUri; result = xq
                            xfRampFade = xfFade; xfRamp = NativeEngine.nXfadeRgTick(0f)      // true only when the engine holds the ReplayGain for this fade
                            break
                        }
                        // no fade (tail too short / queue changed): everything went out as plain audio, continue with the ordinary gapless hop below
                    }
                    // (2) this file is the INCOMING side of a crossfade and ended inside the fade: play the rest of the fade-out against silence
                    //     (checked after (1): once armed, the engine reports fade frames left even though the outgoing side still has its plain part to flush)
                    if (NativeEngine.nXfadeRemaining() > 0) {
                        if (!NativeEngine.nXfadeComplete()) { checkGap(); sleep(4) }
                        continue
                    }
                    val q = nextUri
                    if (q != null && !eosFlushed) {              // gapless: keep feeding the ring with the next file, no EOS, no reopen
                        nextUri = null
                        if (compatible(q) && switchInput(probeRate)) {
                            hopRate = probeRate
                            gapAtFrames = NativeEngine.nPlayedFrames() + NativeEngine.nBufferedFrames()   // where the next file becomes audible
                            gapFireAt = gapAtFrames
                            gapUri = q; gapPrevUri = curUri; result = q
                            break
                        }
                    }
                    checkGap()
                    // finished: flush the SRC tail, then idle (a seek can still restart us)
                    if (!eosFlushed && NativeEngine.nEndOfStream()) { eosFlushed = true; eos = true }
                    sleep(if (eosFlushed) 30 else 2)
                    continue
                }
                if (!inEos) {
                    val i = codec.dequeueInputBuffer(5_000)
                    if (i >= 0) {
                        val b = codec.getInputBuffer(i)!!
                        val n = ex.readSampleData(b, 0)
                        if (n < 0) { codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inEos = true }
                        else { codec.queueInputBuffer(i, 0, n, ex.sampleTime, 0); ex.advance() }
                    }
                }
                val o = codec.dequeueOutputBuffer(info, 5_000)
                if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { if (!readFormat(codec.outputFormat)) return null; continue }
                if (o < 0) continue
                if (!formatKnown && !readFormat(codec.outputFormat)) { codec.releaseOutputBuffer(o, false); return null }

                if (info.size > 0) {
                    val b = codec.getOutputBuffer(o)!!
                    b.position(info.offset); b.limit(info.offset + info.size); b.order(ByteOrder.nativeOrder())
                    val frames = info.size / (bytesPer(enc) * inCh)
                    var skip = 0
                    if (info.presentationTimeUs < dropUntilUs)                       // codec restarted at the previous sync point
                        skip = (((dropUntilUs - info.presentationTimeUs) * fileRate) / 1_000_000L).toInt().coerceIn(0, frames)
                    if (fl.size < frames * inCh) fl = FloatArray(frames * inCh)
                    toFloat(b, enc, frames * inCh, fl)
                    if (skip < frames) dropUntilUs = 0
                    var off = skip
                    prodFrames += (frames - skip)
                    if (!xfCapturing && !xfFinished && fileRate > 0 && xfWantsCapture(durMs, prodBaseMs + prodFrames * 1000 / fileRate)) xfCapturing = true
                    if (xfCapturing) {                                     // crossfade: hold the tail back instead of sending it to the ring
                        while (off < frames && !stopReq && seekToMs < 0) {
                            val n = NativeEngine.nXfadeCapture(fl, off, frames - off)
                            if (n < 0) { checkGap(); sleep(4); continue }   // ring still busy with frames converted before the capture began
                            if (n == 0) { xfAbortToPlain(); break }        // memory bound: no fade after all, the rest of this chunk goes out plain below
                            off += n
                        }
                    }
                    while (off < frames && !stopReq && seekToMs < 0 && !xfCapturing) {
                        val n = NativeEngine.nWrite(fl, off, frames - off)
                        if (n == 0) { checkGap(); sleep(4) } else off += n
                    }
                }
                codec.releaseOutputBuffer(o, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outEos = true
            }
        } catch (e: Exception) {
            Log.e("HanacDecoder", "decode failed", e)
            host.onError(e.message ?: e.javaClass.simpleName)
        } finally {
            try { codec?.stop() } catch (_: Exception) {}
            try { codec?.release() } catch (_: Exception) {}
            ex.release()
        }
        return result
    }

    companion object {
        private const val XF_MIN_MS = 250L                      // shorter fades are not worth the machinery
        private const val XF_MARGIN_MS = 1500L                  // tail captured before the nominal fade start: absorbs a wrong container duration
        private const val XF_MAX_FLOATS = 4L * 1024 * 1024      // = hanacx::Crossfader::kMaxFloats (include/hanacx/crossfade.hpp)
        /** Bytes per sample of a PCM encoding, 0 = unsupported. */
        fun bytesPer(enc: Int): Int = when (enc) {
            AudioFormat.ENCODING_PCM_8BIT -> 1; AudioFormat.ENCODING_PCM_16BIT -> 2; AudioFormat.ENCODING_PCM_24BIT_PACKED -> 3
            AudioFormat.ENCODING_PCM_32BIT, AudioFormat.ENCODING_PCM_FLOAT -> 4; else -> 0
        }
        /** Nominal bit depth of a PCM encoding (float counts as 32). */
        fun bitsOf(enc: Int): Int = when (enc) {
            AudioFormat.ENCODING_PCM_8BIT -> 8; AudioFormat.ENCODING_PCM_16BIT -> 16; AudioFormat.ENCODING_PCM_24BIT_PACKED -> 24
            AudioFormat.ENCODING_PCM_32BIT, AudioFormat.ENCODING_PCM_FLOAT -> 32; else -> 0
        }
        /** Converts [n] interleaved samples of [enc] starting at b.position() to float [-1, 1). */
        fun toFloat(b: ByteBuffer, enc: Int, n: Int, dst: FloatArray) {
            when (enc) {
                AudioFormat.ENCODING_PCM_FLOAT -> { val s = b.asFloatBuffer(); for (i in 0 until n) dst[i] = s.get(i) }
                AudioFormat.ENCODING_PCM_16BIT -> { val s = b.asShortBuffer(); for (i in 0 until n) dst[i] = s.get(i) * (1f / 32768f) }
                AudioFormat.ENCODING_PCM_8BIT -> { val p = b.position(); for (i in 0 until n) dst[i] = ((b.get(p + i).toInt() and 0xFF) - 128) * (1f / 128f) }
                AudioFormat.ENCODING_PCM_24BIT_PACKED -> {          // little-endian, sign comes from the top byte
                    val p = b.position()
                    for (i in 0 until n) { val o = p + i * 3
                        val v = (b.get(o).toInt() and 0xFF) or ((b.get(o + 1).toInt() and 0xFF) shl 8) or (b.get(o + 2).toInt() shl 16)
                        dst[i] = v * (1f / 8388608f) }
                }
                AudioFormat.ENCODING_PCM_32BIT -> { val s = b.asIntBuffer(); for (i in 0 until n) dst[i] = (s.get(i).toDouble() / 2147483648.0).toFloat() }
            }
        }
    }
}
