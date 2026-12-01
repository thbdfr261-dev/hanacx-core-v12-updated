// Host test of the REAL Kotlin wrapper (app/.../audio/NativeAnalysis.kt) + the REAL JNI shim (native_analysis.cpp) + the Rust library, on a real JVM
// started with -Xcheck:jni (tools/test_native_analysis_jvm.sh). org.json is replaced by a small flat-object stand-in (tests/jvm/stubs).
// Proves: JNI signatures match the Kotlin declarations, CheckJNI is quiet, UTF-16 strings incl. 4-byte emoji round-trip, ranges / closed handles
// are refused, concurrent use and close-while-pushing are safe. Cannot prove: behaviour inside Android's ART (its own CheckJNI), the NDK build.
import com.hanacx.player.audio.NativeAnalysis
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.pow
import kotlin.math.sin

var checks = 0; var fails = 0
fun check(c: Boolean, what: String) { checks++; if (!c) { fails++; println("  FAIL: $what") } }

fun sine(rate: Int, ch: Int, secs: Double, ampDb: Double): FloatArray {
    val n = (rate * secs).toInt(); val a = 10.0.pow(ampDb / 20.0)
    val v = FloatArray(n * ch)
    for (i in 0 until n) { val x = (a * sin(2 * PI * 997.0 * i / rate)).toFloat(); for (c in 0 until ch) v[i * ch + c] = x }
    return v
}
fun synchsafe(n: Int) = byteArrayOf(((n shr 21) and 0x7F).toByte(), ((n shr 14) and 0x7F).toByte(), ((n shr 7) and 0x7F).toByte(), (n and 0x7F).toByte())
fun frame(id: String, body: ByteArray) = id.toByteArray() + synchsafe(body.size) + byteArrayOf(0, 0) + body
fun text(s: String) = byteArrayOf(3) + s.toByteArray(Charsets.UTF_8)

fun main() {
    check(NativeAnalysis.available, "available")

    // ---- loudness ----
    val pcm = sine(48000, 2, 10.0, -23.0)
    NativeAnalysis.startLoudness(48000, 2)!!.use { job ->
        check(job.push(pcm), "push whole")
        val r = job.result()!!
        println("one-shot: I=%.3f LUFS TP=%.3f dBTP blocks=%d RG=%s".format(r.integratedLufs, r.truePeakDbtp, r.blocks, r.replayGainDb()))
        check(abs(r.integratedLufs + 23.0) < 0.05, "997 Hz -23 dBFS stereo reads -23 LUFS")
        check(r.measurable && r.blocks > 50, "blocks")
        check(abs(r.replayGainDb()!! - 5.0) < 0.05, "ReplayGain = -18 - (-23) = +5")
    }
    NativeAnalysis.startLoudness(48000, 2)!!.use { job ->
        val padded = FloatArray(200) { 0.9f } + pcm        // 100 junk frames in front: offset honoured
        var f = 100; val total = pcm.size / 2
        var step = 1
        while (f < 100 + total) { val n = minOf(step, 100 + total - f); check(job.push(padded, f, n), "chunk push"); f += n; step = (step * 3 + 7) % 5000 + 1 }
        val r = job.result()!!
        check(abs(r.integratedLufs + 23.0) < 0.05, "chunked with offset reads -23 LUFS (${r.integratedLufs})")
        check(!job.push(padded, 0, padded.size), "range beyond the array is refused")
        check(!job.push(padded, -1, 1) && !job.push(padded, 0, -1), "negative range refused")
    }
    val j = NativeAnalysis.startLoudness(44100, 1)!!
    j.close(); j.close()
    check(!j.push(FloatArray(10)) && j.result() == null, "closed job refuses work")
    check(NativeAnalysis.startLoudness(0, 2) == null && NativeAnalysis.startLoudness(48000, 0) == null && NativeAnalysis.startLoudness(48000, 9) == null, "bad format -> null")
    NativeAnalysis.startLoudness(48000, 2)!!.use { check(it.result()?.measurable == false, "empty programme is not measurable") }

    // ---- tags ----
    val title = "Hello — 世界 😀 \"quote\" \\ \n tab"      // BMP, CJK, 4-byte emoji (surrogate pair), escapes, control chars
    var body = frame("TIT2", text(title)) + frame("TPE1", text("Artist")) + frame("TALB", text("Album")) + frame("TRCK", text("3/12"))
    val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0, 0x10, 'J'.code.toByte(), 'F'.code.toByte(), 'I'.code.toByte(), 'F'.code.toByte(), 0, 1)
    body += frame("APIC", byteArrayOf(0) + "image/jpeg".toByteArray() + byteArrayOf(0, 3) + "cover".toByteArray() + byteArrayOf(0) + jpeg)
    val tag = "ID3".toByteArray() + byteArrayOf(4, 0, 0) + synchsafe(body.size) + body
    val t = NativeAnalysis.parseTags(tag)
    check(t != null, "parseTags(id3v2.4)")
    if (t != null) {
        println("tags: container=${t.container} title=${t.title} artist=${t.artist} track=${t.track}/${t.trackTotal} picture=${t.pictureBytes} ${t.pictureMime}")
        check(t.container == "id3v2", "container")
        check(t.title == title, "title round-trips incl. emoji / escapes / control chars")
        check(t.artist == "Artist" && t.album == "Album" && t.track == 3 && t.trackTotal == 12, "other fields")
        check(t.pictureBytes == jpeg.size && t.pictureMime == "image/jpeg", "picture info")
    }
    check(NativeAnalysis.tagPicture(tag)?.contentEquals(jpeg) == true, "tagPicture returns the cover bytes")
    check(NativeAnalysis.parseTags(ByteArray(64) { 7 }) == null, "garbage -> null")
    check(NativeAnalysis.parseTags(ByteArray(0)) == null, "empty -> null")
    check(NativeAnalysis.parseTags(tag, tag.size + 1) == null, "len > size -> null")
    var bad = 0
    for (cut in 0..tag.size) { try { NativeAnalysis.parseTags(tag.copyOf(cut)); NativeAnalysis.tagPicture(tag.copyOf(cut)) } catch (e: Throwable) { bad++ } }
    check(bad == 0, "every truncation of the tag is handled without throwing")

    // ---- waveform ----
    val ramp = FloatArray(800 * 2) { i -> ((i / 2) / 800.0f) * 2f - 1f }     // -1 .. +1 over 800 stereo frames
    val w = NativeAnalysis.waveform(ramp, 800, 2, 4)
    check(w != null && w.buckets == 4, "waveform buckets")
    if (w != null) {
        println("waveform min=${w.min.toList()} max=${w.max.toList()}")
        check(abs(w.min[0] + 1f) < 1e-3 && abs(w.max[3] - 1f) < 1e-2 && w.min[1] > w.max[0] - 1e-3, "min/max ordering over the ramp")
    }
    check(NativeAnalysis.waveform(ramp, 800, 2, 0) == null && NativeAnalysis.waveform(ramp, 900, 2, 4) == null && NativeAnalysis.waveform(ramp, 800, 0, 4) == null, "bad waveform args -> null")

    // ---- threads: concurrent jobs + closing while pushing ----
    val ts = (0 until 4).map { _ -> Thread {
        repeat(30) {
            NativeAnalysis.startLoudness(48000, 2)?.use { job -> job.push(pcm, 0, 4800); job.result() }
            NativeAnalysis.parseTags(tag)
        }
    } }
    ts.forEach { it.start() }; ts.forEach { it.join() }
    val shared = NativeAnalysis.startLoudness(48000, 2)!!
    val pusher = Thread { repeat(2000) { shared.push(pcm, 0, 480) } }
    pusher.start(); Thread.sleep(5); shared.close(); pusher.join()
    check(true, "close during push did not crash")

    println(if (fails == 0) "ALL PASSED: $checks checks" else "FAILED: $fails of $checks")
    if (fails != 0) System.exit(1)
}
