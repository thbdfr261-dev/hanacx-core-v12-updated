package com.hanacx.player

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.util.Base64
import java.io.ByteArrayOutputStream
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import org.json.JSONArray
import org.json.JSONObject

/**
 * Maps "name|size" -> content:// Uri so JS (which only sees a File) can ask native to play it.
 * The map is saved to SharedPreferences and every Uri is backed by a persistable SAF grant, so it survives an app restart.
 * Two sources: files picked with the chooser (ACTION_OPEN_DOCUMENT) and folders granted with ACTION_OPEN_DOCUMENT_TREE (scanned in Kotlin).
 */
object PickedFiles {
    private const val PREFS = "hx_library"
    private const val MAX = 30000
    private val map = object : LinkedHashMap<String, Uri>() { override fun removeEldestEntry(e: MutableMap.MutableEntry<String, Uri>?) = size > MAX }
    private var loaded = false

    private fun key(name: String, size: Long, selector: String) = "$name|$size|$selector"
    private fun legacyKey(name: String, size: Long) = "$name|$size"

    @Synchronized fun init(ctx: Context) {
        if (loaded) return
        loaded = true
        try {
            val o = JSONObject(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("map", "{}") ?: "{}")
            o.keys().forEach { k -> map[k] = Uri.parse(o.getString(k)) }
        } catch (_: Exception) {}
    }

    @Synchronized private fun save(ctx: Context) {
        val o = JSONObject(); map.forEach { (k, v) -> o.put(k, v.toString()) }
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("map", o.toString()).apply()
    }

    /** Chooser entries keep a legacy name/size key because the browser File object has no SAF URI identity. */
    @Synchronized fun remember(ctx: Context, uris: Array<Uri>?) {
        if (uris.isNullOrEmpty()) return
        uris.forEach { u ->
            try { ctx.contentResolver.takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) {}
            try {
                ctx.contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        val name = c.getString(0) ?: return@use
                        val size = c.getLong(1)
                        map[legacyKey(name, size)] = u
                    }
                }
            } catch (_: Exception) {}
        }
        save(ctx)
    }

    /** Folder entries are keyed by their full document URI so same-name/same-size files never alias. */
    @Synchronized fun putAll(ctx: Context, items: List<LibraryStore.Item>) {
        items.forEach {
            // Keep a chooser-owned legacy key: files picked directly in the WebView
            // do not expose their SAF URI to JavaScript. Folder entries use exact URI keys.
            map[key(it.name, it.size, it.uri.toString())] = it.uri
        }
        save(ctx)
    }

    @Synchronized fun dropTree(ctx: Context, tree: Uri) {
        val prefix = "$tree/document/"
        map.entries.removeAll { (_, uri) -> uri.toString().startsWith(prefix) }
        save(ctx)
    }

    /**
     * selector is the exact SAF document URI returned with libraryJson().
     * Without it, an explicitly picked file is preferred; otherwise only a unique folder match is allowed.
     */
    @Synchronized fun find(name: String, size: Long, selector: String? = null): Uri? {
        if (!selector.isNullOrBlank()) return map[key(name, size, selector)]
        map[legacyKey(name, size)]?.let { return it }
        val prefix = "$name|$size|"
        val matches = map.entries.asSequence().filter { it.key.startsWith(prefix) }.map { it.value }.distinct().take(2).toList()
        return matches.singleOrNull()
    }
}

object LibraryStore {
    data class Item(
        val name: String,
        val size: Long,
        val path: String,
        val uri: Uri,
        val mtime: Long,
        val title: String = "",
        val artist: String = "",
        val album: String = "",
        val albumArtist: String = "",
        val genre: String = "",
        val date: String = "",
        val durationMs: Long = 0L,
    )

    private const val PREFS = "hx_library"
    private val AUDIO = setOf("mp3", "flac", "wav", "m4a", "aac", "ogg", "opus", "wma", "aif", "aiff", "alac", "ape", "wv", "dsf", "dff")
    @Volatile private var items: List<Item> = emptyList()

    fun trees(ctx: Context): List<Uri> =
        (ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getStringSet("trees", emptySet()) ?: emptySet()).map { Uri.parse(it) }

    /** Call with the Uri returned by ACTION_OPEN_DOCUMENT_TREE. */
    fun addTree(ctx: Context, tree: Uri) {
        try { ctx.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) {}
        val sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        sp.edit().putStringSet("trees", (trees(ctx).map { it.toString() } + tree.toString()).toSet()).apply()
    }

    fun removeTree(ctx: Context, tree: Uri) {
        try { ctx.contentResolver.releasePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) {}
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putStringSet("trees", trees(ctx).filter { it != tree }.map { it.toString() }.toSet()).apply()
        PickedFiles.dropTree(ctx, tree)
        items = items.filter { !it.uri.toString().startsWith("$tree/document/") }
    }

    /** Folders whose persistable grant is still held (the user can revoke it in system settings). */
    private fun grantedTrees(ctx: Context): List<Uri> {
        val held = ctx.contentResolver.persistedUriPermissions.filter { it.isReadPermission }.map { it.uri }.toSet()
        return trees(ctx).filter { it in held }
    }

    /** Rescans every granted folder on the calling thread (call from a background thread). Returns the track count. */
    fun rescan(ctx: Context): Int {
        val scanned = ArrayList<Item>()
        for (t in grantedTrees(ctx)) try { scanned += scanTree(ctx.contentResolver, t) } catch (_: Exception) {}
        // Tag extraction runs on the folder-scan worker, never on the playback or UI thread.
        val all = scanned.map { readMetadata(ctx, it) }
        items = all
        PickedFiles.putAll(ctx, all)
        return all.size
    }

    fun rescanAsync(ctx: Context, done: (Int) -> Unit) {
        Thread({ done(try { rescan(ctx) } catch (_: Throwable) { -1 }) }, "hx-library-scan").start()
    }

    fun json(): String {
        val a = JSONArray()
        items.forEach { item ->
            val row = JSONObject()
                .put("name", item.name).put("size", item.size).put("path", item.path)
                .put("mtime", item.mtime).put("nativeUri", item.uri.toString())
            if (item.title.isNotBlank()) row.put("title", item.title)
            if (item.artist.isNotBlank()) row.put("artist", item.artist)
            if (item.album.isNotBlank()) row.put("album", item.album)
            if (item.albumArtist.isNotBlank()) row.put("albumArtist", item.albumArtist)
            if (item.genre.isNotBlank()) row.put("genre", item.genre)
            if (item.date.isNotBlank()) row.put("date", item.date)
            if (item.durationMs > 0) row.put("durationMs", item.durationMs)
            a.put(row)
        }
        return a.toString()
    }

    fun foldersJson(ctx: Context): String {
        val a = JSONArray(); grantedTrees(ctx).forEach { a.put(it.toString()) }; return a.toString()
    }

    private fun readMetadata(ctx: Context, item: Item): Item {
        if (item.name.substringAfterLast('.', "").equals("lrc", ignoreCase = true)) return item
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(ctx, item.uri)
            fun value(key: Int): String = retriever.extractMetadata(key)?.trim().orEmpty()
            item.copy(
                title = value(MediaMetadataRetriever.METADATA_KEY_TITLE),
                artist = value(MediaMetadataRetriever.METADATA_KEY_ARTIST),
                album = value(MediaMetadataRetriever.METADATA_KEY_ALBUM),
                albumArtist = value(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST),
                genre = value(MediaMetadataRetriever.METADATA_KEY_GENRE),
                date = value(MediaMetadataRetriever.METADATA_KEY_DATE),
                durationMs = value(MediaMetadataRetriever.METADATA_KEY_DURATION).toLongOrNull() ?: 0L
            )
        } catch (_: Exception) {
            item
        } finally {
            try { retriever.release() } catch (_: Exception) {}
        }
    }

    /** Embedded cover art is loaded only when requested for a visible track, not for the whole library JSON. */
    fun artworkDataUri(ctx: Context, itemUri: Uri): String? {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(ctx, itemUri)
            val bytes = retriever.embeddedPicture ?: return null
            if (bytes.isEmpty() || bytes.size > 8 * 1024 * 1024) return null
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            var sample = 1
            while (maxOf(bounds.outWidth / sample, bounds.outHeight / sample) > 512) sample *= 2
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
                ?: return null
            try {
                ByteArrayOutputStream().use { stream ->
                    if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 84, stream)) return null
                    "data:image/jpeg;base64," + Base64.encodeToString(stream.toByteArray(), Base64.NO_WRAP)
                }
            } finally {
                bitmap.recycle()
            }
        } catch (_: Exception) {
            null
        } finally {
            try { retriever.release() } catch (_: Exception) {}
        }
    }

    private fun scanTree(cr: ContentResolver, tree: Uri): List<Item> {
        val out = ArrayList<Item>()
        val rootId = DocumentsContract.getTreeDocumentId(tree)
        val stack = ArrayDeque<Pair<String, String>>().apply { addLast(rootId to "") }
        val cols = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED)
        while (stack.isNotEmpty()) {
            val (dirId, dirPath) = stack.removeLast()
            cr.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, dirId), cols, null, null, null)?.use { c ->
                while (c.moveToNext()) {
                    val id = c.getString(0); val name = c.getString(1) ?: continue
                    val mime = c.getString(3) ?: ""
                    if (mime == DocumentsContract.Document.MIME_TYPE_DIR) { stack.addLast(id to "$dirPath$name/"); continue }
                    val ext = name.substringAfterLast('.', "").lowercase()
                    if (mime.startsWith("audio/") || ext in AUDIO || ext == "lrc")
                        out += Item(name, c.getLong(2), "$dirPath$name", DocumentsContract.buildDocumentUriUsingTree(tree, id), c.getLong(4))
                }
            }
        }
        return out
    }
}
