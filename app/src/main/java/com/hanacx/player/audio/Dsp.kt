package com.hanacx.player.audio

import org.json.JSONArray
import org.json.JSONObject

/**
 * Kotlin side of the native DSP chain (include/hanacx/dsp/chain.hpp). [DspSettings.toFloatArray] produces the flat layout
 * decoded by `hanacx::dsp::decodeParams`; keep the index constants below in sync with `hanacx::dsp::layout` (docs/DSP.md).
 * The native side range-checks everything, so out-of-range values are clamped there, never crash.
 */
object DspLayout {
    const val VERSION = 0; const val MASTER = 1; const val IN_GAIN = 2; const val OUT_GAIN = 3
    const val EQ_ON = 4; const val EQ_PREAMP = 5; const val EQ_AUTO = 6; const val EQ_BASE = 7; const val EQ_STRIDE = 5; const val EQ_BANDS = 40
    const val MBC_ON = EQ_BASE + EQ_BANDS * EQ_STRIDE; const val XOVER1 = MBC_ON + 1; const val XOVER2 = MBC_ON + 2; const val MBC_BASE = MBC_ON + 3; const val MBC_STRIDE = 6
    const val STEREO_ON = MBC_BASE + 3 * MBC_STRIDE; const val WIDTH = STEREO_ON + 1; const val MID_DB = STEREO_ON + 2; const val SIDE_DB = STEREO_ON + 3
    const val BASS_MONO_HZ = STEREO_ON + 4
    const val CF_ON = STEREO_ON + 5; const val CF_LEVEL_DB = CF_ON + 1; const val CF_HZ = CF_ON + 2; const val CF_DELAY_US = CF_ON + 3
    const val LIM_ON = CF_ON + 4; const val LIM_CEIL_DB = LIM_ON + 1
    // v3 slots (239..246)
    const val DEESS_ON = LIM_CEIL_DB + 1; const val DEESS_THRESH = DEESS_ON + 1; const val DEESS_DEPTH = DEESS_ON + 2; const val DEESS_HZ = DEESS_ON + 3
    const val EX_ON = DEESS_ON + 4; const val EX_AMOUNT = EX_ON + 1; const val EX_HZ = EX_ON + 2; const val EX_WARMTH = EX_ON + 3
    // v4 slots (247..253): glue bus compressor
    const val GLUE_ON = EX_WARMTH + 1; const val GLUE_AMOUNT = GLUE_ON + 1; const val GLUE_ATTACK = GLUE_ON + 2; const val GLUE_RELEASE = GLUE_ON + 3
    const val GLUE_MIX = GLUE_ON + 4; const val GLUE_SC = GLUE_ON + 5; const val GLUE_MAKEUP = GLUE_ON + 6
    // v5 slots (254..264): vocal saturation ("Vocal Drive") + stereo doubler
    const val VS_ON = GLUE_MAKEUP + 1; const val VS_DRIVE = VS_ON + 1; const val VS_WARMTH = VS_ON + 2; const val VS_MIX = VS_ON + 3
    const val VS_LOW_HZ = VS_ON + 4; const val VS_HIGH_HZ = VS_ON + 5
    const val DB_ON = VS_HIGH_HZ + 1; const val DB_AMOUNT = DB_ON + 1; const val DB_TIME_MS = DB_ON + 2; const val DB_DEPTH = DB_ON + 3; const val DB_SPREAD = DB_ON + 4
    const val COUNT = DB_SPREAD + 1            // 265, must equal hanacx::dsp::layout::kCount
    const val LAYOUT_VERSION = 5f              // v4 = 254 floats (no vocal tools), v3 = 247, v2 = 239; older layouts are rejected by the native side
}

object FilterType { const val OFF = 0; const val PEAK = 1; const val LOW_SHELF = 2; const val HIGH_SHELF = 3; const val LOW_PASS = 4
    const val HIGH_PASS = 5; const val NOTCH = 6; const val BAND_PASS = 7; const val ALL_PASS = 8 }

data class EqBand(val on: Boolean = false, val type: Int = FilterType.PEAK, val freq: Float = 1000f, val gainDb: Float = 0f, val q: Float = 1f)
data class CompBand(val thresholdDb: Float = -24f, val ratio: Float = 2f, val attackMs: Float = 10f, val releaseMs: Float = 120f,
                    val kneeDb: Float = 6f, val makeupDb: Float = 0f)

data class DspSettings(
    val master: Boolean = false, val inputGainDb: Float = 0f, val outputGainDb: Float = 0f,
    val eqOn: Boolean = false, val eqPreampDb: Float = 0f, val eqAutoPreamp: Boolean = true, val eq: List<EqBand> = emptyList(),
    val mbcOn: Boolean = false, val xover1: Float = 200f, val xover2: Float = 3000f,
    val mbc: List<CompBand> = listOf(CompBand(thresholdDb = -26f), CompBand(), CompBand()),
    val stereoOn: Boolean = false, val width: Float = 1f, val midDb: Float = 0f, val sideDb: Float = 0f, val bassMonoHz: Float = 0f,
    val crossfeedOn: Boolean = false, val cfLevelDb: Float = -6f, val cfHz: Float = 700f, val cfDelayUs: Float = 250f,
    val limiterOn: Boolean = true, val limiterCeilingDb: Float = -1f,
    val deEsserOn: Boolean = false, val deEsserThresh: Float = -18f, val deEsserDepth: Float = 1.5f, val deEsserHz: Float = 6500f,
    val exciterOn: Boolean = false, val exciterAmount: Float = 0f, val exciterHz: Float = 110f, val exciterWarmth: Float = 0f,
    val glueOn: Boolean = false, val glueAmount: Float = 0f, val glueAttackMs: Float = 12f, val glueReleaseMs: Float = 220f,
    val glueMix: Float = 1f, val glueScHz: Float = 20f, val glueMakeupDb: Float = 0f,
    val vocalSatOn: Boolean = false, val vocalDrive: Float = 0f, val vocalWarmth: Float = 0f, val vocalMix: Float = 1f,
    val vocalLowHz: Float = 180f, val vocalHighHz: Float = 6000f,
    val doublerOn: Boolean = false, val doublerAmount: Float = 0f, val doublerTimeMs: Float = 22f, val doublerDepth: Float = 0.5f, val doublerSpread: Float = 0.8f,
) {
    fun toFloatArray(): FloatArray {
        val a = FloatArray(DspLayout.COUNT)
        fun b(v: Boolean) = if (v) 1f else 0f
        a[DspLayout.VERSION] = DspLayout.LAYOUT_VERSION; a[DspLayout.MASTER] = b(master); a[DspLayout.IN_GAIN] = inputGainDb; a[DspLayout.OUT_GAIN] = outputGainDb
        a[DspLayout.EQ_ON] = b(eqOn); a[DspLayout.EQ_PREAMP] = eqPreampDb; a[DspLayout.EQ_AUTO] = b(eqAutoPreamp)
        for (i in 0 until DspLayout.EQ_BANDS) {
            val o = DspLayout.EQ_BASE + i * DspLayout.EQ_STRIDE; val band = eq.getOrNull(i) ?: EqBand()
            a[o] = b(band.on); a[o + 1] = band.type.toFloat(); a[o + 2] = band.freq; a[o + 3] = band.gainDb; a[o + 4] = band.q
        }
        a[DspLayout.MBC_ON] = b(mbcOn); a[DspLayout.XOVER1] = xover1; a[DspLayout.XOVER2] = xover2
        for (i in 0 until 3) {
            val o = DspLayout.MBC_BASE + i * DspLayout.MBC_STRIDE; val c = mbc.getOrNull(i) ?: CompBand()
            a[o] = c.thresholdDb; a[o + 1] = c.ratio; a[o + 2] = c.attackMs; a[o + 3] = c.releaseMs; a[o + 4] = c.kneeDb; a[o + 5] = c.makeupDb
        }
        a[DspLayout.STEREO_ON] = b(stereoOn); a[DspLayout.WIDTH] = width; a[DspLayout.MID_DB] = midDb; a[DspLayout.SIDE_DB] = sideDb
        a[DspLayout.BASS_MONO_HZ] = bassMonoHz
        a[DspLayout.CF_ON] = b(crossfeedOn); a[DspLayout.CF_LEVEL_DB] = cfLevelDb; a[DspLayout.CF_HZ] = cfHz; a[DspLayout.CF_DELAY_US] = cfDelayUs
        a[DspLayout.LIM_ON] = b(limiterOn); a[DspLayout.LIM_CEIL_DB] = limiterCeilingDb
        a[DspLayout.DEESS_ON] = b(deEsserOn); a[DspLayout.DEESS_THRESH] = deEsserThresh; a[DspLayout.DEESS_DEPTH] = deEsserDepth; a[DspLayout.DEESS_HZ] = deEsserHz
        a[DspLayout.EX_ON] = b(exciterOn); a[DspLayout.EX_AMOUNT] = exciterAmount; a[DspLayout.EX_HZ] = exciterHz; a[DspLayout.EX_WARMTH] = exciterWarmth
        a[DspLayout.GLUE_ON] = b(glueOn); a[DspLayout.GLUE_AMOUNT] = glueAmount; a[DspLayout.GLUE_ATTACK] = glueAttackMs; a[DspLayout.GLUE_RELEASE] = glueReleaseMs
        a[DspLayout.GLUE_MIX] = glueMix; a[DspLayout.GLUE_SC] = glueScHz; a[DspLayout.GLUE_MAKEUP] = glueMakeupDb
        a[DspLayout.VS_ON] = b(vocalSatOn); a[DspLayout.VS_DRIVE] = vocalDrive; a[DspLayout.VS_WARMTH] = vocalWarmth; a[DspLayout.VS_MIX] = vocalMix
        a[DspLayout.VS_LOW_HZ] = vocalLowHz; a[DspLayout.VS_HIGH_HZ] = vocalHighHz
        a[DspLayout.DB_ON] = b(doublerOn); a[DspLayout.DB_AMOUNT] = doublerAmount; a[DspLayout.DB_TIME_MS] = doublerTimeMs
        a[DspLayout.DB_DEPTH] = doublerDepth; a[DspLayout.DB_SPREAD] = doublerSpread
        return a
    }

    companion object {
        /** JSON from the page (window.HanacNative.setDsp). Unknown/missing keys keep their defaults. */
        fun fromJson(j: JSONObject): DspSettings {
            val d = DspSettings()
            fun f(o: JSONObject, k: String, def: Float) = o.optDouble(k, def.toDouble()).toFloat()
            val eqArr: JSONArray = j.optJSONArray("eq") ?: JSONArray()
            val bands = (0 until minOf(eqArr.length(), DspLayout.EQ_BANDS)).map { i ->
                val o = eqArr.optJSONObject(i) ?: JSONObject().put("on", false)
                EqBand(o.optBoolean("on", true), o.optInt("type", FilterType.PEAK), f(o, "freq", 1000f), f(o, "gain", 0f), f(o, "q", 1f))
            }
            val mArr: JSONArray = j.optJSONArray("bands") ?: JSONArray()
            val mb = (0 until 3).map { i ->
                val o = mArr.optJSONObject(i) ?: return@map d.mbc[i]
                CompBand(f(o, "threshold", d.mbc[i].thresholdDb), f(o, "ratio", 2f), f(o, "attack", 10f), f(o, "release", 120f), f(o, "knee", 6f), f(o, "makeup", 0f))
            }
            return d.copy(
                master = j.optBoolean("on", false), inputGainDb = f(j, "inputGain", 0f), outputGainDb = f(j, "outputGain", 0f),
                eqOn = j.optBoolean("eqOn", bands.isNotEmpty()), eqPreampDb = f(j, "preamp", 0f), eqAutoPreamp = j.optBoolean("autoPreamp", true), eq = bands,
                mbcOn = j.optBoolean("mbcOn", false), xover1 = f(j, "xover1", 200f), xover2 = f(j, "xover2", 3000f), mbc = mb,
                stereoOn = j.optBoolean("stereoOn", false), width = f(j, "width", 1f), midDb = f(j, "midDb", 0f), sideDb = f(j, "sideDb", 0f),
                bassMonoHz = f(j, "bassMono", 0f),
                crossfeedOn = j.optBoolean("crossfeedOn", false), cfLevelDb = f(j, "crossfeedDb", -6f), cfHz = f(j, "crossfeedHz", 700f), cfDelayUs = f(j, "crossfeedUs", 250f),
                limiterOn = j.optBoolean("limiterOn", true), limiterCeilingDb = f(j, "limiterCeiling", -1f),
                deEsserOn = j.optBoolean("deEsserOn", false), deEsserThresh = f(j, "deEsserThresh", -18f), deEsserDepth = f(j, "deEsserDepth", 1.5f), deEsserHz = f(j, "deEsserHz", 6500f),
                exciterOn = j.optBoolean("exciterOn", false), exciterAmount = f(j, "exciterAmount", 0f), exciterHz = f(j, "exciterHz", 110f), exciterWarmth = f(j, "exciterWarmth", 0f),
                glueOn = j.optBoolean("glueOn", false), glueAmount = f(j, "glueAmount", 0f), glueAttackMs = f(j, "glueAttack", 12f), glueReleaseMs = f(j, "glueRelease", 220f),
                glueMix = f(j, "glueMix", 1f), glueScHz = f(j, "glueSc", 20f), glueMakeupDb = f(j, "glueMakeup", 0f),
                vocalSatOn = j.optBoolean("vocalSatOn", false), vocalDrive = f(j, "vocalDrive", 0f), vocalWarmth = f(j, "vocalWarmth", 0f), vocalMix = f(j, "vocalMix", 1f),
                vocalLowHz = f(j, "vocalLow", 180f), vocalHighHz = f(j, "vocalHigh", 6000f),
                doublerOn = j.optBoolean("doublerOn", false), doublerAmount = f(j, "doublerAmount", 0f), doublerTimeMs = f(j, "doublerTime", 22f),
                doublerDepth = f(j, "doublerDepth", 0.5f), doublerSpread = f(j, "doublerSpread", 0.8f),
            )
        }
    }
}

/** Ready-made starting points (all keep automatic headroom on, so they never push digital peaks past 0 dBFS). */
object DspPresets {
    fun byName(n: String): DspSettings? = when (n) {
        "flat" -> flat(); "warm" -> warm(); "bass-tight" -> bassTight(); "vocal" -> vocal(); "vocal-thick" -> vocalThick(); "headphone" -> headphone(); "loudness" -> loudness(); else -> null
    }
    fun flat() = DspSettings(master = false)
    fun warm() = DspSettings(master = true, eqOn = true, eq = listOf(
        EqBand(true, FilterType.LOW_SHELF, 120f, 2.5f, 0.7f), EqBand(true, FilterType.PEAK, 3500f, -1.5f, 1.0f), EqBand(true, FilterType.HIGH_SHELF, 9000f, -2.0f, 0.7f)))
    fun bassTight() = DspSettings(master = true, eqOn = true, eq = listOf(EqBand(true, FilterType.HIGH_PASS, 25f, 0f, 0.7f), EqBand(true, FilterType.LOW_SHELF, 90f, 3f, 0.8f)),
        mbcOn = true, mbc = listOf(CompBand(-28f, 3f, 12f, 150f, 8f, 1.5f), CompBand(ratio = 1f), CompBand(ratio = 1f)),
        stereoOn = true, bassMonoHz = 110f)
    fun vocal() = DspSettings(master = true, eqOn = true, eq = listOf(
        EqBand(true, FilterType.HIGH_PASS, 60f, 0f, 0.7f), EqBand(true, FilterType.PEAK, 250f, -2f, 1.2f), EqBand(true, FilterType.PEAK, 3200f, 2.5f, 1.1f), EqBand(true, FilterType.HIGH_SHELF, 10000f, 1.5f, 0.7f)),
        mbcOn = true, mbc = listOf(CompBand(ratio = 1f), CompBand(-26f, 2.5f, 8f, 120f, 8f, 1f), CompBand(-30f, 2f, 3f, 90f, 6f, 0f)))
    /** [vocal] plus Vocal Drive (thicker, warmer, same loudness) and a light double. */
    fun vocalThick() = vocal().copy(vocalSatOn = true, vocalDrive = 0.45f, vocalWarmth = 0.35f, vocalMix = 1f,
        doublerOn = true, doublerAmount = 0.25f, doublerTimeMs = 22f, doublerDepth = 0.5f, doublerSpread = 0.8f)
    fun headphone() = DspSettings(master = true, crossfeedOn = true, cfLevelDb = -6f, cfHz = 700f, cfDelayUs = 250f)
    fun loudness() = DspSettings(master = true, eqOn = true, eq = listOf(EqBand(true, FilterType.LOW_SHELF, 100f, 4f, 0.7f), EqBand(true, FilterType.HIGH_SHELF, 8000f, 3f, 0.7f)),
        mbcOn = true, mbc = listOf(CompBand(-30f, 2.5f, 10f, 140f, 8f, 2f), CompBand(-28f, 2f, 10f, 120f, 8f, 1.5f), CompBand(-30f, 2f, 4f, 90f, 6f, 1f)))
}
