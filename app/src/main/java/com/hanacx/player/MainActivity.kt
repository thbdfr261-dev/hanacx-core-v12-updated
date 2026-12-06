package com.hanacx.player

import android.Manifest
import android.annotation.SuppressLint
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.content.pm.PackageManager
import android.graphics.Color
import android.content.Intent
import android.content.ClipboardManager
import android.content.ClipData
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.Gravity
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
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ImageView
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import android.webkit.RenderProcessGoneDetail
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import com.hanacx.player.audio.PlaybackEngine

/** Hosts the AURA OS web app (assets/index.html) in a WebView, served over https so AudioWorklet works. */
class MainActivity : AppCompatActivity() {

    private var web: WebView? = null
    private lateinit var cover: ImageView
    private lateinit var rootContainer: FrameLayout
    @Volatile private var rendererGone = false
    private var fileCb: ValueCallback<Array<Uri>>? = null
    private var webStatusInsetPx = 0f
    private var webNavigationInsetPx = 0f
    private val shownAt = System.currentTimeMillis()

    // Foreground-only watchdog: a background thread checks whether the Main Looper
    // continues to acknowledge lightweight heartbeat posts. It never touches audio.
    private val mainHandler = Handler(Looper.getMainLooper())
    private val mainThreadHeartbeat = AtomicLong(0L)
    private val mainThreadStallReported = AtomicBoolean(false)
    @Volatile private var watchdogForeground = false
    private var mainThreadWatchdog: ScheduledExecutorService? = null
    private val mainThreadHeartbeatRunnable = object : Runnable {
        override fun run() {
            if (!watchdogForeground || isFinishing) return
            mainThreadHeartbeat.set(SystemClock.uptimeMillis())
            mainHandler.postDelayed(this, 1000L)
        }
    }

    private fun startMainThreadWatchdog() {
        if (mainThreadWatchdog != null) return
        mainThreadWatchdog = Executors.newSingleThreadScheduledExecutor { task ->
            Thread(task, "HANAC-X-Main-Watchdog").apply { isDaemon = true }
        }
        mainThreadWatchdog?.scheduleAtFixedRate({
            if (!watchdogForeground) return@scheduleAtFixedRate
            val now = SystemClock.uptimeMillis()
            val last = mainThreadHeartbeat.get()
            val delayedMs = if (last > 0L) now - last else 0L
            if (last > 0L && delayedMs >= 6000L) {
                if (mainThreadStallReported.compareAndSet(false, true)) {
                    PlaybackEngine.recordAudit("webview_main_thread_stall",
                        "Main Looper heartbeat delayed by " + delayedMs + " ms while activity was foreground-resumed")
                }
            } else if (last > 0L) {
                mainThreadStallReported.set(false)
            }
        }, 2L, 2L, TimeUnit.SECONDS)
        PlaybackEngine.recordAudit("main_thread_watchdog_started",
            "Foreground Main Looper heartbeat watchdog installed; threshold=6000ms")
    }

    private fun applyWebInsets() {
        val currentWebView = web ?: return
        if (rendererGone) return
        val script = "document.documentElement.style.setProperty('--hx-status-bar-inset-top', '${webStatusInsetPx}px');" +
            "document.documentElement.style.setProperty('--hx-nav-bar-inset-bottom', '${webNavigationInsetPx}px');"
        currentWebView.evaluateJavascript(script, null)
    }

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
    private fun notifyLibrary(n: Int) {
        if (rendererGone) return
        val currentWebView = web ?: return
        currentWebView.post {
            if (!rendererGone && web === currentWebView) {
                try {
                    currentWebView.evaluateJavascript("window.HanacNative&&HanacNative._onLibrary&&HanacNative._onLibrary($n)", null)
                } catch (_: Exception) { /* renderer may have exited while this callback was queued */ }
            }
        }
    }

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

    private val micPerm = registerForActivityResult(ActivityResultContracts.RequestPermission()) { /* page retries */ }
    private val notifPerm = registerForActivityResult(ActivityResultContracts.RequestPermission()) { /* service works without it; only the notification is hidden */ }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AudioCrashDiagnostics.install(applicationContext)
        // Draw edge-to-edge; the web UI applies its own CSS safe-area insets.
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        PickedFiles.init(applicationContext)                      // restore the picked-file map saved by the previous run
        PlaybackEngine.init(this)
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            notifPerm.launch(Manifest.permission.POST_NOTIFICATIONS)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val webView = WebView(this).apply { setBackgroundColor(Color.TRANSPARENT) }
        web = webView
        ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            webStatusInsetPx = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top / density
            webNavigationInsetPx = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom / density
            applyWebInsets()
            insets
        }
        cover = ImageView(this).apply {
            setImageResource(R.drawable.cover)
            scaleType = ImageView.ScaleType.CENTER_CROP
        }
        val lp = { FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT) }
        rootContainer = FrameLayout(this).apply {
            addView(webView, lp())
            addView(cover, lp())
        }
        setContentView(rootContainer)
        startMainThreadWatchdog()
        ViewCompat.requestApplyInsets(webView)

        webView.addJavascriptInterface(HanacBridge(applicationContext, object : HanacBridge.Host {
            override fun pickFolder() = runOnUiThread {
                folderPicker.launch(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION))
            }
            override fun libraryChanged(count: Int) = notifyLibrary(count)
        }), "HanacBridge")
        LibraryStore.rescanAsync(applicationContext) { notifyLibrary(it) }   // warm the map from granted folders at startup
        PlaybackEngine.web = object : PlaybackEngine.WebControl {
            override fun cmd(name: String) {
                // A command may already be queued when onRenderProcessGone clears the bridge.
                if (rendererGone) return
                val target = web ?: return
                target.post {
                    if (!rendererGone && web === target) {
                        try { target.evaluateJavascript("window.HanacNative&&HanacNative._cmd('$name')", null) }
                        catch (_: Exception) { /* renderer may have exited between the guard and dispatch */ }
                    }
                }
            }
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW   // https page, http radio streams
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                SafServer.serve(applicationContext, request) ?: loader.shouldInterceptRequest(request.url)

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                if (request.isForMainFrame) {
                    PlaybackEngine.recordAudit("webview_main_frame_error",
                        "code=" + error.errorCode + " description=" + (error.description?.toString() ?: "").take(160))
                }
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame) {
                    PlaybackEngine.recordAudit("webview_main_frame_http_error",
                        "status=" + response.statusCode + " reason=" + (response.reasonPhrase ?: "").take(120))
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                PlaybackEngine.recordAudit("webview_renderer_gone",
                    "didCrash=" + detail.didCrash() + " priorityAtExit=" + detail.rendererPriorityAtExit())
                // A renderer that has exited must be detached and destroyed. Do not reuse it,
                // issue playback commands to it, or silently leave a dead WebView on screen.
                rendererGone = true
                fileCb?.onReceiveValue(null)
                fileCb = null
                PlaybackEngine.web = null
                (view.parent as? ViewGroup)?.removeView(view)
                try { view.destroy() } catch (_: Exception) {}
                if (web === view) web = null
                if (::cover.isInitialized) cover.visibility = View.GONE
                if (::rootContainer.isInitialized) {
                    val fallback = LinearLayout(this@MainActivity).apply {
                        orientation = LinearLayout.VERTICAL
                        gravity = Gravity.CENTER
                        setPadding(32, 32, 32, 32)
                        setBackgroundColor(Color.BLACK)
                    }
                    val message = TextView(this@MainActivity).apply {
                        text = "HANAC-X หน้าจอ WebView หยุดทำงาน\nระบบบันทึกเหตุการณ์ไว้แล้ว\nคัดลอกหลักฐานก่อนปิดและเปิดแอปใหม่"
                        setTextColor(Color.WHITE)
                        textSize = 15f
                        gravity = Gravity.CENTER
                    }
                    val copyEvidence = Button(this@MainActivity).apply {
                        text = "คัดลอกหลักฐาน JSON"
                        setOnClickListener {
                            val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
                            clipboard.setPrimaryClip(ClipData.newPlainText(
                                "HANAC-X diagnostics", PlaybackEngine.auditReportJson()))
                            text = "คัดลอกหลักฐานแล้ว"
                        }
                    }
                    fallback.addView(message, LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
                    fallback.addView(copyEvidence, LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        topMargin = (20 * resources.displayMetrics.density).toInt()
                    })
                    rootContainer.addView(fallback, FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                PlaybackEngine.recordAudit("webview_page_finished", "main page load completed")
                applyWebInsets()
                val wait = maxOf(0L, 1200L - (System.currentTimeMillis() - shownAt))
                cover.postDelayed({
                    cover.animate().alpha(0f).setDuration(400).withEndAction { cover.visibility = View.GONE }.start()
                }, wait)
            }
        }

        PlaybackEngine.recordAudit("webview_renderer_monitor_installed",
            "WebView onRenderProcessGone callback installed")

        webView.webChromeClient = object : WebChromeClient() {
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
                        == PackageManager.PERMISSION_GRANTED) request.grant(request.resources)
                    else { micPerm.launch(Manifest.permission.RECORD_AUDIO); request.deny() }
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val currentWebView = web
                if (!rendererGone && currentWebView?.canGoBack() == true) currentWebView.goBack()
                else { isEnabled = false; onBackPressedDispatcher.onBackPressed() }
            }
        })

        if (savedInstanceState == null) webView.loadUrl("https://appassets.androidplatform.net/assets/index.html")
        else webView.restoreState(savedInstanceState)
    }

    override fun onResume() {
        super.onResume()
        watchdogForeground = true
        mainThreadHeartbeat.set(SystemClock.uptimeMillis())
        mainHandler.removeCallbacks(mainThreadHeartbeatRunnable)
        mainHandler.post(mainThreadHeartbeatRunnable)
    }

    override fun onPause() {
        watchdogForeground = false
        mainHandler.removeCallbacks(mainThreadHeartbeatRunnable)
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!rendererGone) web?.saveState(outState)
    }
    override fun onDestroy() {
        watchdogForeground = false
        mainHandler.removeCallbacks(mainThreadHeartbeatRunnable)
        mainThreadWatchdog?.shutdownNow()
        mainThreadWatchdog = null
        PlaybackEngine.web = null                                // the page is going away: nothing to command any more
        if (isFinishing && PlaybackEngine.mode == PlaybackEngine.Mode.WEB) PlaybackEngine.endSession()
        val currentWebView = web
        web = null
        if (!rendererGone && currentWebView != null) {
            (currentWebView.parent as? ViewGroup)?.removeView(currentWebView)
            currentWebView.destroy()
        }
        super.onDestroy()
    }
}
