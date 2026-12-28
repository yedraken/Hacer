package app.hacer

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale

/**
 * Reminders (A20) and digests (A11) with the app closed. The web app hands over the list of upcoming
 * reminders and the digest schedule; they're kept in private SharedPreferences and re-registered after a
 * reboot, a time change or an update. Notification buttons are queued as commands (CommandQueue) and
 * applied to the task files the next time the app runs; snoozes also re-ring natively.
 */
object Alarms {
    const val PREFS = "hacer_alarms"
    const val CH_REMIND = "reminders"
    const val CH_DIGEST = "digests"
    private val df = SimpleDateFormat("yyyy-MM-dd", Locale.US)

    fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun channels(c: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = c.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CH_REMIND) == null) {
            val ch = NotificationChannel(CH_REMIND, "Reminders", NotificationManager.IMPORTANCE_HIGH)
            ch.description = "Task reminders"
            ch.enableVibration(true)
            ch.vibrationPattern = longArrayOf(0, 600, 200, 250, 200, 600) // long-short-long
            nm.createNotificationChannel(ch)
        }
        if (nm.getNotificationChannel(CH_DIGEST) == null) nm.createNotificationChannel(NotificationChannel(CH_DIGEST, "Daily digests", NotificationManager.IMPORTANCE_DEFAULT))
    }

    private fun am(c: Context) = c.getSystemService(Context.ALARM_SERVICE) as AlarmManager

    fun canExact(c: Context): Boolean = Build.VERSION.SDK_INT < 31 || am(c).canScheduleExactAlarms()

    private fun set(c: Context, at: Long, pi: PendingIntent) {
        if (canExact(c)) am(c).setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        else am(c).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
    }

    private fun flags() = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

    // ---------- reminders ----------

    private fun reminderIntent(c: Context, o: JSONObject): PendingIntent {
        val i = Intent(c, ReminderReceiver::class.java).setAction("app.hacer.REMIND")
            .putExtra("id", o.optString("id")).putExtra("path", o.optString("path")).putExtra("nag", o.optBoolean("nag"))
            .putExtra("title", o.optString("title")).putExtra("body", o.optString("body"))
        return PendingIntent.getBroadcast(c, ("r" + o.optString("path")).hashCode(), i, flags())
    }

    fun saveReminders(c: Context, items: JSONArray, insistent: Boolean, hide: Boolean) {
        val p = prefs(c)
        // Cancel what we registered last time.
        runCatching { JSONArray(p.getString("reminders", "[]")) }.getOrNull()?.let { old ->
            for (i in 0 until old.length()) am(c).cancel(reminderIntent(c, old.getJSONObject(i)))
        }
        p.edit().putString("reminders", items.toString()).putBoolean("insistent", insistent).putBoolean("hide", hide).apply()
        armReminders(c)
    }

    fun armReminders(c: Context) {
        val now = System.currentTimeMillis()
        val items = runCatching { JSONArray(prefs(c).getString("reminders", "[]")) }.getOrDefault(JSONArray())
        val fired = prefs(c).getStringSet("fired", emptySet()) ?: emptySet()
        for (i in 0 until items.length()) {
            val o = items.getJSONObject(i)
            val at = o.optLong("at")
            if (at < now - 60_000 || fired.contains(o.optString("path") + "@" + at)) continue
            set(c, maxOf(at, now + 1000), reminderIntent(c, o))
        }
    }

    fun snooze(c: Context, path: String, title: String, minutes: Int) {
        val o = JSONObject().put("id", "snooze").put("path", path).put("title", title).put("body", "Snoozed").put("at", System.currentTimeMillis() + minutes * 60_000L)
        val items = runCatching { JSONArray(prefs(c).getString("reminders", "[]")) }.getOrDefault(JSONArray())
        val next = JSONArray()
        for (i in 0 until items.length()) if (items.getJSONObject(i).optString("path") != path) next.put(items.getJSONObject(i))
        next.put(o)
        prefs(c).edit().putString("reminders", next.toString()).apply()
        set(c, o.getLong("at"), reminderIntent(c, o))
    }

    fun markFired(c: Context, key: String) {
        val p = prefs(c)
        val s = (p.getStringSet("fired", emptySet()) ?: emptySet()).toMutableSet()
        s.add(key)
        p.edit().putStringSet("fired", s.toList().takeLast(300).toSet()).apply()
    }

    // ---------- digests ----------

    private fun digestIntent(c: Context, d: JSONObject): PendingIntent {
        val i = Intent(c, DigestReceiver::class.java).setAction("app.hacer.DIGEST").putExtra("id", d.optString("id")).putExtra("type", d.optString("type")).putExtra("name", d.optString("name"))
        return PendingIntent.getBroadcast(c, ("d" + d.optString("id")).hashCode(), i, flags())
    }

    fun saveDigests(c: Context, digests: JSONArray) {
        prefs(c).edit().putString("digests", digests.toString()).apply()
        armDigests(c)
    }

    fun armDigests(c: Context) {
        val list = runCatching { JSONArray(prefs(c).getString("digests", "[]")) }.getOrDefault(JSONArray())
        for (i in 0 until list.length()) {
            val d = list.getJSONObject(i)
            am(c).cancel(digestIntent(c, d))
            if (!d.optBoolean("enabled")) continue
            val next = nextTime(d) ?: continue
            set(c, next, digestIntent(c, d))
        }
    }

    private fun nextTime(d: JSONObject): Long? {
        val (h, m) = d.optString("time", "08:00").split(":").map { it.toIntOrNull() ?: 0 }
        val days = d.optJSONArray("days") ?: return null
        val allowed = (0 until days.length()).map { days.getInt(it) }.toSet()
        val cal = Calendar.getInstance()
        for (add in 0..7) {
            val x = Calendar.getInstance().apply {
                add(Calendar.DAY_OF_YEAR, add)
                set(Calendar.HOUR_OF_DAY, h); set(Calendar.MINUTE, m); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
            }
            if (x.timeInMillis > cal.timeInMillis + 1000 && allowed.contains(x.get(Calendar.DAY_OF_WEEK) - 1)) return x.timeInMillis
        }
        return null
    }

    fun today(): String = df.format(Calendar.getInstance().time)
    fun tomorrow(): String = df.format(Calendar.getInstance().apply { add(Calendar.DAY_OF_YEAR, 1) }.time)

    // ---------- shared ----------

    fun open(c: Context, uri: String, code: Int): PendingIntent =
        PendingIntent.getActivity(c, code, Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(c.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), flags())

    fun action(c: Context, type: String, path: String, notifId: Int, title: String = ""): PendingIntent {
        val i = Intent(c, ActionReceiver::class.java).setAction("app.hacer.ACTION.$type.${path.hashCode()}")
            .putExtra("type", type).putExtra("path", path).putExtra("notif", notifId).putExtra("title", title)
        return PendingIntent.getBroadcast(c, (type + path).hashCode(), i, flags())
    }
}

/** Commands from notification buttons and widgets, applied by the web app when it runs (see nativeBridge). */
object CommandQueue {
    private const val PREFS = "hacer_commands"
    @Volatile var listener: (() -> Unit)? = null

    @Synchronized
    fun add(c: Context, type: String, path: String, minutes: Int = 0) {
        val p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val q = runCatching { JSONArray(p.getString("q", "[]")) }.getOrDefault(JSONArray())
        q.put(JSONObject().put("type", type).put("path", path).put("minutes", minutes).put("at", System.currentTimeMillis()))
        p.edit().putString("q", q.toString()).apply()
        listener?.invoke()
    }

    /** Paths with a command still waiting for the app. */
    @Synchronized
    fun pendingPaths(c: Context): Set<String> {
        val q = runCatching { JSONArray(c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("q", "[]")) }.getOrDefault(JSONArray())
        return (0 until q.length()).map { q.getJSONObject(it).optString("path") }.toSet()
    }

    /** Command types still waiting (e.g. widget ticks, counted by the Progress widget). */
    @Synchronized
    fun pendingTypes(c: Context): List<String> {
        val q = runCatching { JSONArray(c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("q", "[]")) }.getOrDefault(JSONArray())
        return (0 until q.length()).map { q.getJSONObject(it).optString("type") }
    }

    /** Undo before the app ran: drop the queued command. True if one was removed. */
    @Synchronized
    fun removePending(c: Context, type: String, path: String): Boolean {
        val p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val q = runCatching { JSONArray(p.getString("q", "[]")) }.getOrDefault(JSONArray())
        val out = JSONArray()
        var removed = false
        for (i in 0 until q.length()) {
            val o = q.getJSONObject(i)
            if (!removed && o.optString("type") == type && o.optString("path") == path) removed = true else out.put(o)
        }
        if (removed) p.edit().putString("q", out.toString()).apply()
        return removed
    }

    @Synchronized
    fun drain(c: Context): JSONArray {
        val p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val q = runCatching { JSONArray(p.getString("q", "[]")) }.getOrDefault(JSONArray())
        p.edit().putString("q", "[]").apply()
        return q
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, intent: Intent) {
        Alarms.channels(c)
        val path = intent.getStringExtra("path") ?: return
        val title = intent.getStringExtra("title") ?: "Reminder"
        val id = ("n" + path).hashCode()
        val p = Alarms.prefs(c)
        Alarms.markFired(c, path + "@" + System.currentTimeMillis() / 60_000)
        val n = NotificationCompat.Builder(c, Alarms.CH_REMIND)
            .setSmallIcon(c.applicationInfo.icon)
            .setContentTitle(title)
            .setContentText(intent.getStringExtra("body") ?: "")
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVibrate(longArrayOf(0, 600, 200, 250, 200, 600))
            .setVisibility(if (p.getBoolean("hide", false)) NotificationCompat.VISIBILITY_PRIVATE else NotificationCompat.VISIBILITY_PUBLIC)
            .setPublicVersion(NotificationCompat.Builder(c, Alarms.CH_REMIND).setSmallIcon(c.applicationInfo.icon).setContentTitle("Hacer reminder").build())
            .setAutoCancel(true)
            .setContentIntent(Alarms.open(c, "hacer://task?path=" + Uri.encode(path), id))
            .addAction(0, "Done", Alarms.action(c, "done", path, id))
            .addAction(0, "Snooze 10 min", Alarms.action(c, "snooze", path, id, title))
            .addAction(0, "Tomorrow", Alarms.action(c, "tomorrow", path, id))
            .apply {
                // "Must not miss" (nag mode): a full-screen alarm over the lock screen, if allowed.
                if (intent.getBooleanExtra("nag", false)) {
                    val full = Intent(Intent.ACTION_VIEW, Uri.parse("hacer://task?path=" + Uri.encode(path))).setPackage(c.packageName)
                        .putExtra("nag", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    setCategory(NotificationCompat.CATEGORY_ALARM)
                    setFullScreenIntent(PendingIntent.getActivity(c, id + 7, full, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE), true)
                }
            }
            .build()
        if (p.getBoolean("insistent", false) || intent.getBooleanExtra("nag", false)) n.flags = n.flags or Notification.FLAG_INSISTENT
        runCatching { (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(id, n) }
    }
}

class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, intent: Intent) {
        val type = intent.getStringExtra("type") ?: return
        val path = intent.getStringExtra("path") ?: ""
        val notif = intent.getIntExtra("notif", 0)
        (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(notif)
        when (type) {
            "snooze" -> {
                CommandQueue.add(c, "snooze", path, 10)
                Alarms.snooze(c, path, intent.getStringExtra("title") ?: "Reminder", 10) // rings again even if the app stays closed
            }
            else -> CommandQueue.add(c, type, path)
        }
        if (type == "done" || type == "skip") OneThingWidget.markHandled(c, path)
    }
}

class DigestReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, intent: Intent) {
        Alarms.channels(c)
        val type = intent.getStringExtra("type") ?: "morning"
        val name = intent.getStringExtra("name") ?: "Hacer"
        val snap = runCatching { JSONObject(WidgetData.raw(c) ?: "{}") }.getOrDefault(JSONObject())
        val open = snap.optJSONArray("open") ?: JSONArray()
        val today = Alarms.today()
        var quick = 0; var deep = 0; var meetings = 0; var dueToday = 0
        var first: String? = null; var firstQuickPath: String? = null; var firstQuick: String? = null
        for (i in 0 until open.length()) {
            val t = open.getJSONObject(i)
            val due = t.optString("due", "")
            val onToday = due.isNotEmpty() && due != "null" && due <= today
            if (!onToday) continue
            dueToday++
            if (t.optBoolean("quick")) { quick++; if (firstQuick == null) { firstQuick = t.optString("title"); firstQuickPath = t.optString("path") } }
            if (t.optBoolean("deep")) deep++
            if (due == today && t.optString("time", "null") != "null") meetings++
            if (first == null) first = t.optString("title")
        }
        val id = ("digest" + type).hashCode()
        val b = NotificationCompat.Builder(c, Alarms.CH_DIGEST).setSmallIcon(c.applicationInfo.icon).setAutoCancel(true)
            .setContentIntent(Alarms.open(c, "hacer://focus", id))
        when (type) {
            "morning" -> b.setContentTitle("Good morning").setContentText("$quick Quick Wins, $deep deep, $meetings meetings." + (first?.let { " First up: $it." } ?: ""))
                .addAction(0, "Open", Alarms.open(c, "hacer://focus", id + 1))
            "midday" -> {
                b.setContentTitle(name).setContentText(firstQuick?.let { "Next Quick Win: $it" } ?: "$dueToday left for today.")
                if (firstQuickPath != null) b.addAction(0, "Done", Alarms.action(c, "done", firstQuickPath!!, id))
            }
            "evening" -> b.setContentTitle("Evening wrap-up").setContentText(if (dueToday == 0) "Nothing left for today." else "$dueToday still open today.")
                .addAction(0, "Push undone to tomorrow", Alarms.action(c, "pushUndone", "", id))
                .addAction(0, "Back to backlog", Alarms.action(c, "backlog", "", id))
            else -> b.setContentTitle("Weekly review").setContentText("About 5 minutes: empty the Inbox, check overdue tasks and projects.")
        }
        if (type != "evening" || dueToday > 0) runCatching { (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(id, b.build()) }
        Alarms.armDigests(c) // next one
    }
}

/** After a reboot, a time or time-zone change, or an app update, alarms are registered again. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, intent: Intent) {
        Alarms.armReminders(c)
        Alarms.armDigests(c)
        Timers.arm(c)
        SyncScheduler.rearmFromPrefs(c)
    }
}

/** "Remind me when I'm here" (D32): a geofence fired on arrival. */
class GeofenceReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, intent: Intent) {
        val event = com.google.android.gms.location.GeofencingEvent.fromIntent(intent) ?: return
        if (event.hasError() || event.geofenceTransition != com.google.android.gms.location.Geofence.GEOFENCE_TRANSITION_ENTER) return
        Alarms.channels(c)
        val titles = runCatching { JSONObject(Alarms.prefs(c).getString("fences", "{}")) }.getOrDefault(JSONObject())
        for (g in event.triggeringGeofences ?: emptyList()) {
            val info = titles.optJSONObject(g.requestId) ?: continue
            val path = info.optString("path")
            val id = ("geo" + path).hashCode()
            val n = NotificationCompat.Builder(c, Alarms.CH_REMIND)
                .setSmallIcon(c.applicationInfo.icon)
                .setContentTitle(info.optString("title"))
                .setContentText("You’re here")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(Alarms.open(c, "hacer://task?path=" + Uri.encode(path), id))
                .addAction(0, "Done", Alarms.action(c, "done", path, id))
                .build()
            runCatching { (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(id, n) }
        }
    }
}
