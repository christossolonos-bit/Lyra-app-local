package com.lyra.local

import android.app.Notification
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject

// Their messages, read out by Lyra (0.4.0, from mini Lyra). Android shows her every notification once access is
// given, but she keeps only those from the apps a helper ticked in Settings (WhatsApp, Messages…). Anything else is
// dropped on the spot and never stored. Kept: the last 60 from those apps, at most 2 days old, on the phone only.
class NotifyService : NotificationListenerService() {
    companion object {
        const val PREFS = "lyra_notify"
        private const val KEEP_MS = 2L * 24 * 3600 * 1000

        fun recent(c: Context): JSONArray =
            try { JSONArray(c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("recent", "[]")) } catch (_: Exception) { JSONArray() }

        fun save(c: Context, list: JSONArray) {
            c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("recent", list.toString()).apply()
        }

        fun allowed(c: Context): Set<String> = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getStringSet("allowed", emptySet()) ?: emptySet()

        fun setAllowed(c: Context, apps: Set<String>) {
            c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putStringSet("allowed", apps).apply()
            val list = recent(c); val keep = JSONArray() // an app that's unticked: what it sent goes too
            for (i in 0 until list.length()) if (list.getJSONObject(i).optString("package") in apps) keep.put(list.getJSONObject(i))
            save(c, keep)
        }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        try {
            if (sbn.packageName !in allowed(this)) return // not approved: not read, not kept
            val n = sbn.notification
            if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return // "3 new messages" only repeats the others
            val x = n.extras
            val title = x.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
            val text = (x.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: x.getCharSequence(Notification.EXTRA_TEXT))?.toString() ?: ""
            if (title.isBlank() && text.isBlank()) return
            val app = try { packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString() } catch (_: Exception) { sbn.packageName }
            val o = JSONObject().put("package", sbn.packageName).put("app", app).put("title", title).put("text", text).put("at", sbn.postTime)
            val list = recent(this); val keep = JSONArray(); val now = System.currentTimeMillis()
            for (i in 0 until list.length()) {
                val e = list.getJSONObject(i)
                if (now - e.optLong("at") > KEEP_MS) continue
                if (e.optString("package") == sbn.packageName && e.optString("title") == title && e.optString("text") == text) continue // the same one again
                keep.put(e)
            }
            keep.put(o)
            while (keep.length() > 60) keep.remove(0)
            save(this, keep)
        } catch (_: Exception) { }
    }
}
