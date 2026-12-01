// HANAC-X — find the USB DAC, list its real sample rates, and (Android 14+ / API 34) request bit-perfect mixing.
// UNTESTED here: verify on a real device with a USB DAC.  Call from your Activity/Service.
package com.hanacx.player.audio

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioMixerAttributes
import android.media.AudioFormat
import android.os.Build
import androidx.annotation.RequiresApi

data class DacInfo(val deviceId: Int, val name: String, val rates: List<Int>, val bitPerfect: Boolean)

class BitPerfectRouter(private val ctx: Context) {
    private val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()

    fun findUsbDac(): AudioDeviceInfo? =
        am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull {
            it.type == AudioDeviceInfo.TYPE_USB_DEVICE || it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }

    /** Supported rates reported by the device; empty list = unknown (then ask the engine for the native rate). */
    fun ratesOf(d: AudioDeviceInfo): List<Int> = d.sampleRates.toList().sorted()

    /** Asks the framework to bypass the mixer (bit-perfect) at [rate]. Returns true only if the system accepted it. */
    fun requestBitPerfect(d: AudioDeviceInfo, rate: Int): Boolean {
        if (Build.VERSION.SDK_INT < 34) return false
        val bp = am.getSupportedMixerAttributes(d).firstOrNull {
            it.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT && it.format.sampleRate == rate
        } ?: return false
        return am.setPreferredMixerAttributes(attrs, d, bp)
    }

    /**
     * Best bit-perfect mixer format of [d] for [rate]/[channels] that the native sink can open
     * (32-bit int > float > 16-bit; packed 24-bit is skipped because OboeSink has no I24 path).
     */
    @RequiresApi(34)
    fun pickBitPerfect(d: AudioDeviceInfo, rate: Int, channels: Int): AudioMixerAttributes? =
        am.getSupportedMixerAttributes(d)
            .filter { it.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT && it.format.sampleRate == rate &&
                      Integer.bitCount(it.format.channelMask) == channels && intBitsFor(it.format.encoding) >= 0 }
            .maxByOrNull { when (it.format.encoding) { AudioFormat.ENCODING_PCM_32BIT -> 3; AudioFormat.ENCODING_PCM_FLOAT -> 2; else -> 1 } }

    @RequiresApi(34)
    fun applyBitPerfect(d: AudioDeviceInfo, a: AudioMixerAttributes): Boolean = am.setPreferredMixerAttributes(attrs, d, a)

    /** Sink format for a mixer encoding: 0 = float, 16, 24 (= I32 left-justified), -1 = unsupported here. */
    fun intBitsFor(encoding: Int): Int = when (encoding) {
        AudioFormat.ENCODING_PCM_FLOAT -> 0
        AudioFormat.ENCODING_PCM_16BIT -> 16
        AudioFormat.ENCODING_PCM_32BIT -> 24
        else -> -1
    }

    fun clear(d: AudioDeviceInfo) { if (Build.VERSION.SDK_INT >= 34) am.clearPreferredMixerAttributes(attrs, d) }

    /** Side effect: actually requests bit-perfect. */
    fun activate(d: AudioDeviceInfo, rate: Int) = DacInfo(d.id, d.productName.toString(), ratesOf(d), requestBitPerfect(d, rate))
}
