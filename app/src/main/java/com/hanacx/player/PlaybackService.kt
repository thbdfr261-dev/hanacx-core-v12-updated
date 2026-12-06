package com.hanacx.player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.media.app.NotificationCompat.MediaStyle
import com.hanacx.player.audio.PlaybackEngine

/**
 * Foreground media service: keeps the process alive with the screen off / app in background / foldable folded,
 * holds a wake lock while playing, owns audio focus, the MediaSession and the notification.
 * Audio itself is produced elsewhere (page Web Audio, or NativeEngine) - see [PlaybackEngine].
 */
class PlaybackService : Service() {

    private lateinit var session: MediaSessionCompat
    private lateinit var nm: NotificationManager
    private lateinit var am: AudioManager
    private var wake: PowerManager.WakeLock? = null
    private var focus: AudioFocusRequest? = null
    @Volatile private var resumeOnGain = false
    private var foregroundStarted = false

    private val listener: () -> Unit = { refresh() }

    private val noisy = object : BroadcastReceiver() {            // headphones / DAC unplugged
        override fun onReceive(c: Context?, i: Intent?) {
            PlaybackEngine.recordAudit("audio_becoming_noisy", "mode=" + PlaybackEngine.mode)
            resumeOnGain = false
            if (PlaybackEngine.playing) PlaybackEngine.command("pause", "audio_becoming_noisy")
        }
    }

    private val focusCb = AudioManager.OnAudioFocusChangeListener { change ->
        PlaybackEngine.recordAudit("audio_focus_callback", "change=" + change + " mode=" + PlaybackEngine.mode)
        // The page owns focus for WEB playback. Ignore stale callbacks so they cannot pause WebView audio.
        if (PlaybackEngine.mode == PlaybackEngine.Mode.NATIVE) {
            when (change) {
                AudioManager.AUDIOFOCUS_LOSS -> {
                    resumeOnGain = false
                    PlaybackEngine.recordAudit("audio_focus_pause_requested", "change=LOSS source=audio_focus")
                    PlaybackEngine.command("pause", "audio_focus"); abandonFocus()
                }
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                    resumeOnGain = PlaybackEngine.playing
                    PlaybackEngine.recordAudit("audio_focus_pause_requested", "change=LOSS_TRANSIENT source=audio_focus resumeOnGain=" + resumeOnGain)
                    // Keep the focus request while transiently paused; abandoning here prevents AUDIOFOCUS_GAIN.
                    PlaybackEngine.command("pause", "audio_focus")
                }
                AudioManager.AUDIOFOCUS_GAIN -> if (resumeOnGain) { resumeOnGain = false; PlaybackEngine.command("play", "audio_focus_gain") }
            }
        } else {
            resumeOnGain = false
            PlaybackEngine.recordAudit("audio_focus_callback_ignored", "non-native mode")
        }
    }

    override fun onCreate() {
        super.onCreate()
        PlaybackEngine.init(this)
        PlaybackEngine.onExternalPause = { resumeOnGain = false }
        nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        am = getSystemService(AUDIO_SERVICE) as AudioManager
        if (Build.VERSION.SDK_INT >= 26)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.app_name), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
        session = MediaSessionCompat(this, "HANAC-X").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() {
                    PlaybackEngine.recordAudit("media_session_command", "command=play source=media_session")
                    PlaybackEngine.command("play", "media_session")
                }
                override fun onPause() {
                    PlaybackEngine.recordAudit("media_session_command", "command=pause source=media_session")
                    PlaybackEngine.command("pause", "media_session")
                }
                override fun onSkipToNext() {
                    PlaybackEngine.recordAudit("media_session_command", "command=next source=media_session")
                    PlaybackEngine.command("next")
                }
                override fun onSkipToPrevious() {
                    PlaybackEngine.recordAudit("media_session_command", "command=prev source=media_session")
                    PlaybackEngine.command("prev")
                }
                override fun onStop() {
                    PlaybackEngine.recordAudit("media_session_command", "command=stop source=media_session")
                    PlaybackEngine.command("stop", "media_session")
                }
                override fun onSeekTo(pos: Long) {
                    PlaybackEngine.recordAudit("media_session_command", "command=seek source=media_session targetMs=" + pos)
                    PlaybackEngine.seekNative(pos)
                }
            })
            isActive = true
        }
        PlaybackEngine.listeners.add(listener)
        registerReceiver(noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Must run within 5 s of startForegroundService().
        goForeground()
        intent?.takeIf { it.action == ACTION_CMD }?.getStringExtra(EXTRA_CMD)?.let {
            PlaybackEngine.recordAudit("service_command", "command=" + it + " source=notification_intent")
            PlaybackEngine.command(it, "notification_intent")
        }
        refresh()
        return START_NOT_STICKY
    }

    private fun goForeground() {
        val n = buildNotification()
        ServiceCompat.startForeground(this, NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        foregroundStarted = true
    }

    private fun refresh() {
        if (!foregroundStarted) return
        val e = PlaybackEngine
        if (e.mode == PlaybackEngine.Mode.IDLE) { shutdown(); return }

        session.setMetadata(MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, e.title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, e.artist)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, if (e.mode == PlaybackEngine.Mode.NATIVE) e.durationMs() else -1L)
            .apply { e.cover?.let { bitmap ->
                putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, bitmap)
                putBitmap(MediaMetadataCompat.METADATA_KEY_ART, bitmap)
            } }
            .build())
        val st = if (e.playing) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        session.setPlaybackState(PlaybackStateCompat.Builder()
            .setActions(PlaybackStateCompat.ACTION_PLAY or PlaybackStateCompat.ACTION_PAUSE or PlaybackStateCompat.ACTION_PLAY_PAUSE or
                PlaybackStateCompat.ACTION_SKIP_TO_NEXT or PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or PlaybackStateCompat.ACTION_STOP or
                (if (e.mode == PlaybackEngine.Mode.NATIVE) PlaybackStateCompat.ACTION_SEEK_TO else 0L))
            .setState(st, if (e.mode == PlaybackEngine.Mode.NATIVE) e.positionMs() else PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1f)
            .build())

        if (e.playing) acquireWake() else releaseWake()
        // A transient focus loss pauses playback but must retain the request so GAIN can resume it.
        if (e.mode == PlaybackEngine.Mode.NATIVE && (e.playing || resumeOnGain)) requestFocus() else abandonFocus()
        nm.notify(NOTIF_ID, buildNotification())
    }

    private fun buildNotification(): Notification {
        val e = PlaybackEngine
        fun act(icon: Int, label: String, cmd: String, code: Int) = NotificationCompat.Action(icon, label,
            PendingIntent.getService(this, code, Intent(this, PlaybackService::class.java).setAction(ACTION_CMD).putExtra(EXTRA_CMD, cmd),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        val open = PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_music)
            .setContentTitle(e.title).setContentText(e.artist.ifBlank { getString(R.string.app_name) }).setLargeIcon(e.cover)
            .setContentIntent(open).setOnlyAlertOnce(true).setOngoing(true).setShowWhen(false)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .addAction(act(android.R.drawable.ic_media_previous, "Previous", "prev", 1))
            .addAction(if (e.playing) act(android.R.drawable.ic_media_pause, "Pause", "pause", 2) else act(android.R.drawable.ic_media_play, "Play", "play", 2))
            .addAction(act(android.R.drawable.ic_media_next, "Next", "next", 3))
            .addAction(act(android.R.drawable.ic_menu_close_clear_cancel, "Stop", "stop", 4))
            .setStyle(MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2))
            .build()
    }

    private fun acquireWake() {
        if (wake?.isHeld == true) return
        wake = (getSystemService(POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hanacx:playback").apply { setReferenceCounted(false); acquire(6 * 60 * 60 * 1000L) }
    }
    private fun releaseWake() { wake?.let { if (it.isHeld) it.release() }; wake = null }

    private fun requestFocus() {
        if (focus != null) return
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setOnAudioFocusChangeListener(focusCb).build()
        val result = am.requestAudioFocus(req)
        PlaybackEngine.recordAudit("audio_focus_request", "result=" + result)
        if (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) focus = req
    }
    private fun abandonFocus() {
        if (focus != null) PlaybackEngine.recordAudit("audio_focus_abandon")
        focus?.let { am.abandonAudioFocusRequest(it) }; focus = null
    }

    private fun shutdown() {
        releaseWake(); abandonFocus()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        foregroundStarted = false
        stopSelf()
    }

    /** Swiped away from recents: the page (Web Audio) dies with the task, native playback may continue. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (PlaybackEngine.mode != PlaybackEngine.Mode.NATIVE || !PlaybackEngine.playing) PlaybackEngine.endSession()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        PlaybackEngine.listeners.remove(listener)
        try { unregisterReceiver(noisy) } catch (_: Exception) {}
        releaseWake(); abandonFocus()
        PlaybackEngine.onExternalPause = null
        session.isActive = false; session.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val CHANNEL = "playback"
        const val NOTIF_ID = 1
        const val ACTION_CMD = "com.hanacx.player.CMD"
        const val EXTRA_CMD = "cmd"
    }
}
