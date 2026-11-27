package com.lyra.local

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.BitmapFactory
import android.graphics.Outline
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.widget.ImageView
import kotlin.math.abs

/**
 * Her face as a small floating bubble while the app is in the background (0.1.3, the owner asked: "if I minimise it,
 * can she stay as a small icon I can press to come back"). Tap it to return to her; drag it anywhere.
 * Needs the "Display over other apps" permission. Runs as a foreground service with a quiet notification, which
 * also opens her when tapped.
 */
class BubbleService : Service() {
    companion object {
        const val ACTION_SHOW = "show"
        const val ACTION_HIDE = "hide"
        private const val CHANNEL = "lyra_bubble"
        // Android won't let an app start this kind of service from the background, so it's started (hidden)
        // while she's open, and after that the bubble is shown or hidden directly.
        @Volatile var running: BubbleService? = null
        private val main = android.os.Handler(android.os.Looper.getMainLooper())
        fun send(ctx: Context, action: String) {
            val s = running
            if (s != null) { main.post { if (action == ACTION_SHOW) s.show() else s.hide() }; return }
            val i = Intent(ctx, BubbleService::class.java).setAction(action)
            try { if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i) } catch (_: Exception) { }
        }
        fun stop(ctx: Context) { ctx.stopService(Intent(ctx, BubbleService::class.java)) }
    }

    override fun onCreate() { super.onCreate(); running = this }

    private var wm: WindowManager? = null
    private var bubble: View? = null
    private var params: WindowManager.LayoutParams? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground()
        when (intent?.action) {
            ACTION_SHOW -> show()
            ACTION_HIDE -> hide()
        }
        return START_STICKY
    }

    private fun openLyra(): PendingIntent {
        val open = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun goForeground() {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Lyra is nearby", NotificationManager.IMPORTANCE_MIN).apply { setShowBadge(false) })
        }
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this)
        val n = b.setContentTitle("Lyra is nearby").setContentText("Tap to talk to her")
            .setSmallIcon(applicationInfo.icon).setContentIntent(openLyra()).setOngoing(true).build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(7, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(7, n)
    }

    @SuppressLint("ClickableViewAccessibility")
    fun show() {
        if (bubble != null) { bubble!!.visibility = View.VISIBLE; return }
        if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(this)) return
        val w = getSystemService(WINDOW_SERVICE) as WindowManager
        val size = (72 * resources.displayMetrics.density).toInt()
        val img = ImageView(this)
        try { assets.open("public/lipsync/rest.jpg").use { img.setImageBitmap(BitmapFactory.decodeStream(it)) } } catch (_: Exception) { }
        img.scaleType = ImageView.ScaleType.CENTER_CROP
        img.outlineProvider = object : ViewOutlineProvider() { override fun getOutline(v: View, o: Outline) { o.setOval(0, 0, v.width, v.height) } }
        img.clipToOutline = true
        img.elevation = 12f
        img.contentDescription = "Lyra. Tap to talk to her."
        val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
        val p = WindowManager.LayoutParams(size, size, type, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT)
        p.gravity = Gravity.TOP or Gravity.START
        val sp = getSharedPreferences("lyra_native", MODE_PRIVATE)
        p.x = sp.getInt("bubbleX", resources.displayMetrics.widthPixels - size - 24)
        p.y = sp.getInt("bubbleY", resources.displayMetrics.heightPixels / 3)
        // drag to move it; a tap (barely moved) opens her
        var downX = 0f; var downY = 0f; var startX = 0; var startY = 0
        img.setOnTouchListener { _, e ->
            when (e.action) {
                MotionEvent.ACTION_DOWN -> { downX = e.rawX; downY = e.rawY; startX = p.x; startY = p.y; true }
                MotionEvent.ACTION_MOVE -> { p.x = startX + (e.rawX - downX).toInt(); p.y = startY + (e.rawY - downY).toInt(); w.updateViewLayout(img, p); true }
                MotionEvent.ACTION_UP -> {
                    if (abs(e.rawX - downX) < 20 && abs(e.rawY - downY) < 20) {
                        try { openLyra().send() } catch (_: Exception) { }
                    } else sp.edit().putInt("bubbleX", p.x).putInt("bubbleY", p.y).apply()
                    true
                }
                else -> false
            }
        }
        try { w.addView(img, p); wm = w; bubble = img; params = p } catch (_: Exception) { }
    }

    fun hide() { bubble?.visibility = View.GONE }

    override fun onDestroy() {
        running = null
        try { bubble?.let { wm?.removeView(it) } } catch (_: Exception) { }
        bubble = null
        super.onDestroy()
    }

    // swiped away from recent apps: no bubble left behind
    override fun onTaskRemoved(rootIntent: Intent?) { stopSelf(); super.onTaskRemoved(rootIntent) }
}
