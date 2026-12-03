package com.hanacx.player

import android.content.Context
import android.webkit.MimeTypeMap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.InputStream

/**
 * Serves granted SAF files to the page at https://appassets.androidplatform.net/saf/<name>|<size> (name URL-encoded), with Range support,
 * so library tracks found by the Kotlin folder scan can use the normal <audio> / Web Audio path when native playback is not possible.
 * Only files already in PickedFiles are reachable; anything else is a 404.
 */
object SafServer {
    private fun status(code: Int, msg: String) = WebResourceResponse("text/plain", "utf-8", code, msg, emptyMap(), null)

    private class Bounded(private val s: InputStream, private var left: Long) : InputStream() {
        override fun read(): Int { if (left <= 0) return -1; val b = s.read(); if (b >= 0) left--; return b }
        override fun read(b: ByteArray, o: Int, l: Int): Int {
            if (left <= 0) return -1
            val n = s.read(b, o, minOf(l.toLong(), left).toInt()); if (n > 0) left -= n; return n
        }
        override fun close() = s.close()
    }

    fun serve(ctx: Context, req: WebResourceRequest): WebResourceResponse? {
        val path = req.url.path ?: return null
        if (!path.startsWith("/saf/")) return null
        val key = path.removePrefix("/saf/")                         // Uri.path is already percent-decoded
        val cut = key.lastIndexOf('|')
        val name = if (cut > 0) key.substring(0, cut) else return status(400, "bad key")
        val size = key.substring(cut + 1).toLongOrNull() ?: return status(400, "bad key")
        val uri = PickedFiles.find(name, size) ?: return status(404, "not found")
        return try {
            val afd = ctx.contentResolver.openAssetFileDescriptor(uri, "r") ?: return status(404, "not found")
            val total = if (afd.length >= 0) afd.length else size
            var start = 0L; var end = total - 1; var partial = false
            req.requestHeaders["Range"]?.let { h ->
                Regex("bytes=(\\d*)-(\\d*)").matchEntire(h.trim())?.let { m ->
                    val a = m.groupValues[1]; val b = m.groupValues[2]
                    if (a.isEmpty() && b.isNotEmpty()) { start = maxOf(0L, total - b.toLong()) }         // suffix range
                    else if (a.isNotEmpty()) { start = a.toLong(); if (b.isNotEmpty()) end = minOf(end, b.toLong()) }
                    partial = true
                }
            }
            if (start > end || start >= total) { afd.close(); return status(416, "range not satisfiable") }
            val fis = afd.createInputStream()                          // closing it also closes the descriptor
            // AssetFileDescriptor.AutoCloseInputStream already advances to startOffset in its constructor.
            // Apply only the HTTP Range offset here; adding startOffset again double-skips subsection-backed SAF files.
            fis.channel.position(start)
            val len = end - start + 1
            val ext = name.substringAfterLast('.', "").lowercase()
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                ?: when (ext) { "flac" -> "audio/flac"; "m4a" -> "audio/mp4"; "opus" -> "audio/ogg"; else -> "application/octet-stream" }
            val h = HashMap<String, String>()
            h["Accept-Ranges"] = "bytes"; h["Content-Length"] = len.toString(); h["Cache-Control"] = "no-store"
            if (partial) h["Content-Range"] = "bytes $start-$end/$total"
            WebResourceResponse(mime, null, if (partial) 206 else 200, if (partial) "Partial Content" else "OK", h, Bounded(fis, len))
        } catch (e: Exception) { status(404, "unreadable") }
    }
}
