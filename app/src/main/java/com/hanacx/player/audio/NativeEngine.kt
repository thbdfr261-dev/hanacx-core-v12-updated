package com.hanacx.player.audio

/** Thin JNI wrapper over app/src/main/cpp/native_engine.cpp (decoder -> [downmix] -> [in-app SRC] -> ring -> Oboe). One engine per process. */
object NativeEngine {
    init { System.loadLibrary("hanacx_jni") }

    /**
     * Opens an output stream (silent until [nSetPaused]`(false)`). [srcChannels] 1..8 (>2 is downmixed to stereo natively).
     * intBits: 0 = float, 16, or 24 (I32 left-justified). bitPerfect = true asks the device for [rate] itself (mixer already switched by
     * BitPerfectRouter); false opens at the device's own mixer rate and converts in-app, so nothing is resampled behind our back.
     */
    external fun nOpen(rate: Int, srcChannels: Int, deviceId: Int, intBits: Int, exclusive: Boolean, bitPerfect: Boolean): Boolean
    external fun nClose()
    external fun nSetPaused(paused: Boolean)
    /** Decoder thread only. Takes up to [frames] SOURCE frames (srcChannels interleaved) from [offsetFrames]; returns frames accepted (0 = ring full: sleep and retry). */
    external fun nWrite(data: FloatArray, offsetFrames: Int, frames: Int): Int
    /** Decoder thread only, end of the LAST track: call until it returns true (flushes the SRC filter tail; silence afterwards is not an underrun). */
    external fun nEndOfStream(): Boolean
    external fun nFlush()
    external fun nBufferedFrames(): Int
    external fun nPlayedFrames(): Long
    /**
     * Stable indices 0..8 are the original route contract. Indices 9..29 expose bounded Oboe
     * telemetry: callback counts/timing, callback safety events, stream errors, open/start
     * results, fallback counts, buffer sizing, actual format and wrapper-tracked stream lifecycle state, plus hardware XRun count.
     * No PCM is returned.
     */
    external fun nInfo(): IntArray
    /** Software volume 0..1 (smoothed, remembered across tracks). Not applied in bit-perfect mode (returns false then): use the system / DAC volume. */
    external fun nSetVolume(volume: Float): Boolean

    // ---- DSP chain (EQ, multiband compressor, stereo, crossfeed, limiter, loudness meter). Inactive in bit-perfect mode. ----
    /** Sends settings to the native chain; remembered across track changes. False if the array was rejected. */
    fun setDsp(s: DspSettings): Boolean = nSetDsp(s.toFloatArray())
    external fun nSetDsp(params: FloatArray): Boolean
    /** [inPeakDb, outPeakDb, grLowDb, grMidDb, grHighDb, momentaryLufs, shortTermLufs, integratedLufs]; -200 = not available. */
    external fun nDspMeters(): FloatArray
    /** Restart the integrated-loudness measurement (call on a new track or album). */
    external fun nResetLoudness()
    /** Dither for 16/24-bit output: 0 = TPDF (flat), 1 = light noise shaping, 2 = deep noise shaping. */
    external fun nSetDither(mode: Int)
    /** ReplayGain in dB (-24..+12), smoothed and applied before the DSP chain; ignored in bit-perfect mode. */
    external fun nSetReplayGain(db: Float)
    /** Playback speed 0.5..2.0 (resampling). False when not applicable (bit-perfect / Oboe-resampled stream). */
    external fun nSetSpeed(speed: Float): Boolean
    /** 192 floats: 64 spectrum bins (0..1), 64 waveform L, 64 waveform R. */
    external fun nSpectrum(): FloatArray

    // ---- Crossfade (decoder thread only; both files must have the same rate and channel count) ----
    // Flow: the last seconds of file A go to [nXfadeCapture] instead of [nWrite] -> A ended: [nXfadeFinish] -> [nXfadeFlushPlain] until true ->
    // keep calling [nWrite] with file B (its first frames are blended with A's tail inside nWrite) -> [nXfadeRemaining] = 0 when the fade is over.
    // A seek ([nFlush]) or [nXfadeCancel] drops the tail / the running fade.
    /** Holds back source frames of the outgoing file. Returns frames accepted; 0 = memory bound reached (give up the fade); -1 = ring busy with earlier converted frames (sleep, retry). */
    external fun nXfadeCapture(data: FloatArray, offsetFrames: Int, frames: Int): Int
    /** Outgoing file ended: the last min([fadeFrames], captured) frames become the fade-out. [curve] 0 = equal power, 1 = linear. Returns the fade length in source frames (0 = no fade). */
    external fun nXfadeFinish(fadeFrames: Int, curve: Int): Int
    /** Writes the captured frames that come BEFORE the fade into the ring. Call until it returns true (sleep when false). */
    external fun nXfadeFlushPlain(): Boolean
    /** Fade frames not yet mixed (0 = no fade running). */
    external fun nXfadeRemaining(): Int
    /** The incoming file ended inside the fade: plays the rest of the fade-out against silence. Call until it returns true. */
    external fun nXfadeComplete(): Boolean
    external fun nXfadeCancel()
    /**
     * Sample rate of the file the decoder writes from now on. The stream keeps the FIRST file's rate; a file with another rate is converted to it
     * natively (Kaiser-sinc, before crossfade/downmix/SRC), so gapless and crossfade work across rates. Call until true (false = still draining the
     * previous file's converted frames, or impossible: bit-perfect). Equal to the stream rate = conversion off.
     */
    external fun nSetInputRate(rate: Int): Boolean
    /** ReplayGain (dB) of the queued next file, NaN = unknown. Send it when queueing; [nXfadeFinish] uses it so both tracks keep their own loudness during the fade. */
    external fun nXfadeSetNextRg(db: Float)
    /** While a fade holds the ReplayGain: sets the global gain for fade progress [x] 0..1 as the DEVICE plays it. False = no hold. */
    external fun nXfadeRgTick(x: Float): Boolean
    /** Fade over / cancelled: settles on the next file's gain ([useNext]) or the old one. No-op without a hold. */
    external fun nXfadeRgEnd(useNext: Boolean)
}
