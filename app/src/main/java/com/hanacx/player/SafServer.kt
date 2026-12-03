package com.hanacx.player

import android.content.Context
import android.webkit.MimeTypeMap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.InputStream

/**
 * Serves granted SAF files to the page through /saf/id/<stable-id>?name=<display-name>&size=<bytes>.
 * The legacy /saf/<name>|<size> form remains supported for already persisted page state.
 * Range responses are bounded to the requested byte interval.
 */
object SafServer {
    private fun status(code: Int, msg: String, headers: Map<String, String> = emptyMap()) =
        WebResourceResponse("text/plain", "utf-8", code, msg, headers, null)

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
            val count = source.read(buffer, offset, minOf(length.toLong(), left).toInt())
            if (count > 0) left -= count
            return count
        }

        override fun skip(count: Long): Long {
            if (count <= 0 || left <= 0) return 0
            val skipped = source.skip(minOf(count, left))
            if (skipped > 0) left -= skipped
            return skipped
        }

        override fun available(): Int = minOf(source.available().toLong(), left, Int.MAX_VALUE.toLong()).toInt()
        override fun close() = source.close()
    }

    /**
     * Some Android WebView versions apply the request Range start to an intercepted 206
     * response body a second time. This stream reports that prefix as skippable without
     * consuming the already-sliced body. Reads still begin at the first byte of the 206 body.
     *
     * For WebViews that do not perform the extra skip this is transparent: reads are unchanged.
     * Do not use for suffix ranges; Chromium computes those from available() instead.
     */
    private class PrefixSkipInputStream(prefixLength: Long, private val body: InputStream) : InputStream() {
        private var prefixRemaining = prefixLength.coerceAtLeast(0)

        override fun read(): Int = body.read()
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int = body.read(buffer, offset, length)

        override fun skip(count: Long): Long {
            if (count <= 0) return 0
            if (prefixRemaining > 0) {
                // Chromium narrows skip results to int internally.
                val fakeSkipped = minOf(count, prefixRemaining).coerceAtMost(Int.MAX_VALUE.toLong())
                prefixRemaining -= fakeSkipped
                return fakeSkipped
            }
            return body.skip(count)
        }

        override fun available(): Int {
            val total = prefixRemaining + body.available().toLong()
            // Chromium exposes InputStream.available() as a signed 32-bit quantity.
            return if (total > Int.MAX_VALUE) 0 else total.toInt()
        }

        override fun close() = body.close()
    }

    fun serve(ctx: Context, req: WebResourceRequest): WebResourceResponse? {
        val path = req.url.path ?: return null
        if (!path.startsWith("/saf/")) return null

        val idRoute = path.startsWith("/saf/id/")
        val name: String
        val sizeHint: Long
        val uri = if (idRoute) {
            val fileId = path.removePrefix("/saf/id/").substringBefore('/')
            if (!fileId.matches(Regex("[0-9a-f]{64}"))) return status(400, "bad file id")
            name = req.url.getQueryParameter("name")?.takeIf { it.isNotBlank() }
                ?: return status(400, "missing file name")
            sizeHint = req.url.getQueryParameter("size")?.toLongOrNull() ?: -1L
            PickedFiles.findById(fileId) ?: return status(404, "not found")
        } else {
            val key = path.removePrefix("/saf/")
            val cut = key.lastIndexOf('|')
            if (cut <= 0) return status(400, "bad key")
            name = key.substring(0, cut)
            sizeHint = key.substring(cut + 1).toLongOrNull() ?: return status(400, "bad key")
            PickedFiles.find(name, sizeHint) ?: return status(404, "not found")
        }

        var openedStream: InputStream? = null
        var openedDescriptor: android.content.res.AssetFileDescriptor? = null
        var handedOff = false
        return try {
            val afd = ctx.contentResolver.openAssetFileDescriptor(uri, "r") ?: return status(404, "not found")
            openedDescriptor = afd
            val total = if (afd.length >= 0) afd.length else sizeHint
            if (total < 0) {
                afd.close()
                return status(416, "unknown file length")
            }

            var start = 0L
            var end = total - 1
            var partial = false
            var explicitRangeStart: Long? = null
            val rangeHeader = req.requestHeaders.entries.firstOrNull { it.key.equals("Range", ignoreCase = true) }?.value
            if (rangeHeader != null) {
                val match = Regex("bytes=(\\d*)-(\\d*)").matchEntire(rangeHeader.trim())
                if (match != null) {
                    val first = match.groupValues[1]
                    val last = match.groupValues[2]
                    when {
                        first.isEmpty() && last.isNotEmpty() -> {
                            val suffixLength = last.toLongOrNull() ?: -1L
                            if (suffixLength < 0) {
                                afd.close()
                                return status(416, "invalid suffix range", mapOf("Content-Range" to "bytes */$total"))
                            }
                            start = maxOf(0L, total - suffixLength)
                        }
                        first.isNotEmpty() -> {
                            start = first.toLongOrNull() ?: -1L
                            if (start < 0) {
                                afd.close()
                                return status(416, "invalid range start", mapOf("Content-Range" to "bytes */$total"))
                            }
                            if (last.isNotEmpty()) {
                                val requestedEnd = last.toLongOrNull() ?: -1L
                                if (requestedEnd < 0) {
                                    afd.close()
                                    return status(416, "invalid range end", mapOf("Content-Range" to "bytes */$total"))
                                }
                                end = minOf(end, requestedEnd)
                            }
                            explicitRangeStart = start
                        }
                        else -> {
                            // Ignore an unsupported or empty Range header and serve the full object (200).
                        }
                    }
                    if (first.isNotEmpty() || last.isNotEmpty()) partial = true
                }
                // Multi-range and malformed headers are intentionally ignored rather than sliced incorrectly.
            }

            if (start > end || start >= total) {
                afd.close()
                return status(416, "range not satisfiable", mapOf("Content-Range" to "bytes */$total"))
            }

            val fileStream = afd.createInputStream()
            openedStream = fileStream
            // FileChannel.position is absolute. AssetFileDescriptor's offset-aware channel
            // maps that absolute position onto the correct byte in the underlying document.
            fileStream.channel.position(afd.startOffset + start)

            val length = end - start + 1
            val extension = name.substringAfterLast('.', "").lowercase()
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
                ?: when (extension) {
                    "flac" -> "audio/flac"
                    "m4a" -> "audio/mp4"
                    "opus" -> "audio/ogg"
                    else -> "application/octet-stream"
                }

            val headers = HashMap<String, String>()
            headers["Accept-Ranges"] = "bytes"
            headers["Content-Length"] = length.toString()
            headers["Cache-Control"] = "no-store"
            if (partial) headers["Content-Range"] = "bytes $start-$end/$total"

            val bounded = Bounded(fileStream, length)
            val responseBody = if (partial && explicitRangeStart != null && explicitRangeStart > 0L) {
                PrefixSkipInputStream(explicitRangeStart, bounded)
            } else {
                bounded
            }
            val response = WebResourceResponse(
                mime, null, if (partial) 206 else 200,
                if (partial) "Partial Content" else "OK",
                headers, responseBody
            )
            handedOff = true
            response
        } catch (_: Exception) {
            if (!handedOff) {
                try {
                    if (openedStream != null) openedStream?.close() else openedDescriptor?.close()
                } catch (_: Exception) {}
            }
            status(404, "unreadable")
        }
    }
}
