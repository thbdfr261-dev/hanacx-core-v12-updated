package com.hanacx.player

import android.content.Context
import android.webkit.MimeTypeMap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.InputStream

/**
 * Serves a granted SAF item to Web Audio. The optional id query parameter is the exact
 * content URI from libraryJson(), avoiding name/size collisions across folders.
 */
object SafServer {
    private fun status(
        code: Int,
        msg: String,
        headers: Map<String, String> = emptyMap()
    ) = WebResourceResponse("text/plain", "utf-8", code, msg, headers, ByteArrayInputStream(ByteArray(0)))

    private fun rangeError(total: Long) = status(
        416,
        "range not satisfiable",
        if (total >= 0) mapOf("Content-Range" to "bytes */$total", "Content-Length" to "0") else emptyMap()
    )

    private class Bounded(private val source: InputStream, private var left: Long) : InputStream() {
        override fun read(): Int {
            if (left <= 0) return -1
            val value = source.read()
            if (value >= 0) left--
            return value
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            if (left <= 0) return -1
            val n = source.read(buffer, offset, minOf(length.toLong(), left).toInt())
            if (n > 0) left -= n.toLong()
            return n
        }

        override fun close() = source.close()
    }

    /** Skip exactly [count] bytes without requiring FileChannel.position(), which SAF cloud providers may not support. */
    private fun skipFully(input: InputStream, count: Long): Boolean {
        var remaining = count
        val discard = ByteArray(8192)
        while (remaining > 0) {
            val skipped = input.skip(remaining)
            if (skipped > 0) {
                remaining -= skipped
            } else {
                val n = input.read(discard, 0, minOf(discard.size.toLong(), remaining).toInt())
                if (n < 0) return false
                if (n == 0) continue
                remaining -= n.toLong()
            }
        }
        return true
    }

    fun serve(ctx: Context, req: WebResourceRequest): WebResourceResponse? {
        val path = req.url.path ?: return null
        if (!path.startsWith("/saf/")) return null
        val key = path.removePrefix("/saf/") // Android Uri.path is percent-decoded
        val cut = key.lastIndexOf('|')
        if (cut <= 0) return status(400, "bad key")
        val name = key.substring(0, cut)
        val size = key.substring(cut + 1).toLongOrNull() ?: return status(400, "bad key")
        val selector = req.url.getQueryParameter("id")
        val uri = PickedFiles.find(name, size, selector) ?: return status(404, "not found")

        var afd: android.content.res.AssetFileDescriptor? = null
        var input: InputStream? = null
        try {
            val descriptor = ctx.contentResolver.openAssetFileDescriptor(uri, "r")
                ?: return status(404, "not found")
            afd = descriptor
            val total = if (descriptor.length >= 0) descriptor.length else size
            val range = req.requestHeaders.entries.firstOrNull { it.key.equals("Range", ignoreCase = true) }?.value

            // Empty files are valid resources. A Range request against one is unsatisfiable.
            if (total == 0L) {
                descriptor.close(); afd = null
                return if (range == null) status(
                    200, "OK", mapOf("Content-Length" to "0", "Accept-Ranges" to "bytes")
                ) else rangeError(total)
            }

            var start = 0L
            var end = if (total >= 0) total - 1 else Long.MAX_VALUE
            var partial = false
            if (range != null) {
                if (total < 0) { descriptor.close(); afd = null; return rangeError(total) }
                val match = Regex("^bytes=(\\d*)-(\\d*)$").matchEntire(range.trim())
                    ?: run { descriptor.close(); afd = null; return rangeError(total) }
                val first = match.groupValues[1]
                val last = match.groupValues[2]
                if (first.isEmpty() && last.isEmpty()) { descriptor.close(); afd = null; return rangeError(total) }

                if (first.isEmpty()) {
                    val suffix = last.toLongOrNull()
                    if (suffix == null || suffix <= 0L) { descriptor.close(); afd = null; return rangeError(total) }
                    start = maxOf(0L, total - suffix)
                } else {
                    start = first.toLongOrNull() ?: run { descriptor.close(); afd = null; return rangeError(total) }
                    if (last.isNotEmpty()) {
                        val requestedEnd = last.toLongOrNull() ?: run { descriptor.close(); afd = null; return rangeError(total) }
                        if (requestedEnd < start) { descriptor.close(); afd = null; return rangeError(total) }
                        end = minOf(end, requestedEnd)
                    }
                }
                if (start >= total || start > end) { descriptor.close(); afd = null; return rangeError(total) }
                partial = true
            }

            input = descriptor.createInputStream()
            if (start > 0 && !skipFully(input, start)) {
                input.close(); input = null
                descriptor.close(); afd = null
                return rangeError(total)
            }

            val length = if (total >= 0) end - start + 1 else Long.MAX_VALUE
            val ext = name.substringAfterLast('.', "").lowercase()
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                ?: when (ext) {
                    "flac" -> "audio/flac"
                    "m4a" -> "audio/mp4"
                    "opus" -> "audio/ogg"
                    else -> "application/octet-stream"
                }
            val headers = HashMap<String, String>()
            headers["Accept-Ranges"] = "bytes"
            headers["Cache-Control"] = "no-store"
            if (total >= 0) headers["Content-Length"] = length.toString()
            if (partial) headers["Content-Range"] = "bytes $start-$end/$total"

            val body = Bounded(input, length)
            input = null // Bounded owns the stream now.
            afd = null   // createInputStream() closes the descriptor when the response body closes.
            return WebResourceResponse(
                mime,
                null,
                if (partial) 206 else 200,
                if (partial) "Partial Content" else "OK",
                headers,
                body
            )
        } catch (_: Exception) {
            try { input?.close() } catch (_: Exception) {}
            try { afd?.close() } catch (_: Exception) {}
            return status(404, "unreadable")
        }
    }
}
