package com.hanacx.player

import android.Manifest
import android.annotation.SuppressLint
import android.os.Build
import android.content.pm.PackageManager
import android.graphics.Color
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import com.hanacx.player.audio.PlaybackEngine

/** Hosts the AURA OS web app (assets/index.html) in a WebView, served over https so AudioWorklet works. */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private lateinit var cover: ImageView
    private var fileCb: ValueCallback<Array<Uri>>? = null
    private val shownAt = System.currentTimeMillis()

    private val chooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val picked = WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data)
        PickedFiles.remember(this, picked)                       // lets native playback find the file the page later asks for
        fileCb?.onReceiveValue(picked)
        fileCb = null
    }
    private val folderPicker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val tree = r.data?.data
        if (r.resultCode == RESULT_OK && tree != null) {
            LibraryStore.addTree(this, tree)
            LibraryStore.rescanAsync(applicationContext) { notifyLibrary(it) }
        }
    }
    private fun notifyLibrary(n: Int) { web.post { web.evaluateJavascript("window.HanacNative&&HanacNative._onLibrary&&HanacNative._onLibrary($n)", null) } }

    /** ACTION_OPEN_DOCUMENT instead of the default GET_CONTENT: only it can hand out grants that outlive the process. */
    private fun openDocumentIntent(p: WebChromeClient.FileChooserParams): Intent {
        val acc = p.acceptTypes.map { it.trim() }.filter { it.isNotEmpty() }
        val mimes = acc.filter { it.contains('/') }.toMutableList()
        if (acc.any { it.startsWith(".") }) mimes += "application/octet-stream"   // .flac/.m4a etc. are sometimes typed generically
        return Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
            type = if (mimes.isEmpty()) "*/*" else mimes.first()
            if (mimes.size > 1) { type = "*/*"; putExtra(Intent.EXTRA_MIME_TYPES, mimes.toTypedArray()) }
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
        }
    }

    private var pendingMicPermission: PermissionRequest? = null
    private val micPerm = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val pending = pendingMicPermission
        pendingMicPermission = null
        if (pending != null) {
            if (granted && !isFinishing && !isDestroyed) {
                val audioOnly = pending.resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }.toTypedArray()
                if (audioOnly.isNotEmpty()) pending.grant(audioOnly) else pending.deny()
            } else {
                pending.deny()
            }
        }
    }
    private val notifPerm = registerForActivityResult(ActivityResultContracts.RequestPermission()) { /* service works without it; only the notification is hidden */ }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PickedFiles.init(applicationContext)                      // restore the picked-file map saved by the previous run
        PlaybackEngine.init(this)
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            notifPerm.launch(Manifest.permission.POST_NOTIFICATIONS)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        web = WebView(this).apply { setBackgroundColor(Color.TRANSPARENT) }
        cover = ImageView(this).apply {
            setBackgroundColor(Color.BLACK)
            setImageResource(R.drawable.cover)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
        }
        val lp = { FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT) }
        setContentView(FrameLayout(this).apply {
            addView(web, lp())
            addView(cover, lp())
        })

        web.addJavascriptInterface(HanacBridge(applicationContext, object : HanacBridge.Host {
            override fun pickFolder() = runOnUiThread {
                folderPicker.launch(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION))
            }
            override fun libraryChanged(count: Int) = notifyLibrary(count)
        }), "HanacBridge")
        LibraryStore.rescanAsync(applicationContext) { notifyLibrary(it) }   // warm the map from granted folders at startup
        PlaybackEngine.web = object : PlaybackEngine.WebControl {
            override fun cmd(name: String) {
                web.post { web.evaluateJavascript("window.HanacNative&&HanacNative._cmd('$name')", null) }
            }
            override fun seek(ms: Long) {
                val safeMs = ms.coerceAtLeast(0L)
                web.post { web.evaluateJavascript("window.HanacNative&&HanacNative._cmd('seek',$safeMs)", null) }
            }
        }

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW   // https page, http radio streams
        }

        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                SafServer.serve(applicationContext, request) ?: loader.shouldInterceptRequest(request.url)

            override fun onPageFinished(view: WebView, url: String) {
                val wait = maxOf(0L, 1200L - (System.currentTimeMillis() - shownAt))
                cover.postDelayed({
                    cover.animate().alpha(0f).setDuration(400).withEndAction { cover.visibility = View.GONE }.start()
                }, wait)
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams
            ): Boolean {
                fileCb?.onReceiveValue(null)
                fileCb = callback
                return try { chooser.launch(openDocumentIntent(params)); true } catch (e: Exception) { fileCb = null; false }
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED) {
                        val audioOnly = request.resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }.toTypedArray()
                        if (audioOnly.isNotEmpty()) request.grant(audioOnly) else request.deny()
                    } else {
                        pendingMicPermission?.deny()
                        pendingMicPermission = request
                        micPerm.launch(Manifest.permission.RECORD_AUDIO)
                    }
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else { isEnabled = false; onBackPressedDispatcher.onBackPressed() }
            }
        })

        if (savedInstanceState == null) web.loadUrl("https://appassets.androidplatform.net/assets/index.html")
        else web.restoreState(savedInstanceState)
    }

    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); web.saveState(outState) }
    override fun onDestroy() {
        pendingMicPermission?.deny()
        pendingMicPermission = null
        PlaybackEngine.web = null                                // the page is going away: nothing to command any more
        if (isFinishing && PlaybackEngine.mode == PlaybackEngine.Mode.WEB) PlaybackEngine.endSession()
        (web.parent as? ViewGroup)?.removeView(web); web.destroy(); super.onDestroy()
    }
}
