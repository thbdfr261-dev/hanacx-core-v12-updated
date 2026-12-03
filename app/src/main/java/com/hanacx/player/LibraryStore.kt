package com.hanacx.player

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * Maintains a legacy "name|size" -> set of content:// Uris for chooser compatibility, plus stable document-ID lookup for SAF library tracks.
 * Legacy lookup succeeds only when its key resolves to one Uri; ambiguous keys are left to the Web playback path.
 * Both indexes are saved to SharedPreferences and each Uri is backed by a persistable SAF grant.
 * Two sources: files picked with the chooser (ACTION_OPEN_DOCUMENT) and folders granted with ACTION_OPEN_DOCUMENT_TREE (scanned in Kotlin).
 */
object PickedFiles {
    private const val PREFS = "hx_library"
    private const val MAX = 30000
    // Legacy name|size lookup remains for files returned by the system chooser.
    // Folder-library playback uses an ID derived from the SAF document URI.
    // Keep every Uri for a legacy key; lookup is allowed only when exactly one document matches.
    private val map = object : LinkedHashMap<String, LinkedHashSet<Uri>>() { override fun removeEldestEntry(e: MutableMap.MutableEntry<String, LinkedHashSet<Uri>>?) = size > MAX }
    private val idMap = object : LinkedHashMap<String, Uri>() { override fun removeEldestEntry(e: MutableMap.MutableEntry<String, Uri>?) = size > MAX }
    private var loaded = false

    @Synchronized fun init(ctx: Context) {
        if (loaded) return
        loaded = true
        try {
            val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val o = JSONObject(prefs.getString("map", "{}") ?: "{}")
            o.keys().forEach { k ->
                when (val stored = o.opt(k)) {
                    is JSONArray -> {
                        val uris = LinkedHashSet<Uri>()
                        for (i in 0 until stored.length()) {
                            val raw = stored.optString(i)
                            if (raw.isNotBlank()) uris.add(Uri.parse(raw))
                        }
                        if (uris.isNotEmpty()) map[k] = uris
                    }
                    is String -> if (stored.isNotBlank()) map[k] = linkedSetOf(Uri.parse(stored)) // old preference format
                }
            }
            val ids = JSONObject(prefs.getString("idMap", "{}") ?: "{}")
            ids.keys().forEach { k -> idMap[k] = Uri.parse(ids.getString(k)) }
        } catch (_: Exception) {}
    }

    @Synchronized private fun save(ctx: Context) {
        val o = JSONObject()
        map.forEach { (k, uris) -> o.put(k, JSONArray().apply { uris.forEach { put(it.toString()) } }) }
        val ids = JSONObject(); idMap.forEach { (k, v) -> ids.put(k, v.toString()) }
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("map", o.toString()).putString("idMap", ids.toString()).apply()
    }

    /** Files from the chooser. Takes a persistable read grant for each (needs ACTION_OPEN_DOCUMENT; GET_CONTENT grants die with the process). */
    @Synchronized fun remember(ctx: Context, uris: Array<Uri>?) {
        if (uris.isNullOrEmpty()) return
        uris.forEach { u ->
            try { ctx.contentResolver.takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) {}
            try {
                ctx.contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        map.getOrPut("${c.getString(0)}|${c.getLong(1)}") { LinkedHashSet() }.add(u)
                        idMap[id(u)] = u
                    }
                }
            } catch (_: Exception) {}
        }
        save(ctx)
    }

    @Synchronized fun putAll(ctx: Context, items: List<LibraryStore.Item>) {
        items.forEach {
            map.getOrPut("${it.name}|${it.size}") { LinkedHashSet() }.add(it.uri)
            idMap[id(it.uri)] = it.uri
        }
        save(ctx)
    }

    @Synchronized fun dropTree(ctx: Context, tree: Uri) {
        val p = "$tree/document/"
        map.values.forEach { uris -> uris.removeAll { it.toString().startsWith(p) } }
        map.entries.removeAll { it.value.isEmpty() }
        idMap.values.removeAll { it.toString().startsWith(p) }
        save(ctx)
    }

    @Synchronized fun find(name: String, size: Long): Uri? = map["$name|$size"]?.singleOrNull()
    @Synchronized fun findById(fileId: String): Uri? = idMap[fileId]

    /** Stable across rescans and app restarts for the same SAF document URI. */
    fun id(uri: Uri): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(uri.toString().toByteArray(Charsets.UTF_8))
        val hex = "0123456789abcdef"
        return buildString(digest.size * 2) {
            digest.forEach { b ->
                val v = b.toInt() and 0xff
                append(hex[v ushr 4])
                append(hex[v and 0x0f])
            }
        }
    }
}

object LibraryStore {
    data class Item(val name: String, val size: Long, val path: String, val uri: Uri, val mtime: Long) {
        val id: String get() = PickedFiles.id(uri)
    }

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
        val all = ArrayList<Item>()
        for (t in grantedTrees(ctx)) try { all += scanTree(ctx.contentResolver, t) } catch (_: Exception) {}
        items = all
        PickedFiles.putAll(ctx, all)
        return all.size
    }

    fun rescanAsync(ctx: Context, done: (Int) -> Unit) {
        Thread({ done(try { rescan(ctx) } catch (_: Throwable) { -1 }) }, "hx-library-scan").start()
    }

    fun json(): String {
        val a = JSONArray()
        items.forEach { a.put(JSONObject().put("id", it.id).put("name", it.name).put("size", it.size).put("path", it.path).put("mtime", it.mtime)) }
        return a.toString()
    }

    fun foldersJson(ctx: Context): String {
        val a = JSONArray(); grantedTrees(ctx).forEach { a.put(it.toString()) }; return a.toString()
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
