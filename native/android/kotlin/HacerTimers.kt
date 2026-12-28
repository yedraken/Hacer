package app.hacer

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

/**
 * Task timers with the app closed. The web app hands over every timer that's running or due to start; each
 * gets one alarm for its start and one for its end. While it runs, a notification counts down by itself
 * (Android draws the seconds), also on the lock screen, and several can run side by side. Buttons act here at
 * once and are queued for the app, which applies them to the task when it next runs.
 */
object Timers {
    private const val CH_RUN = "timers"
    private const val CH_RING = "timer_ring"
    private const val LATE = 10 * 60_000L

    private fun nm(c: Context) = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    private fun id(ref: String) = ("timer$ref").hashCode()

    private fun channels(c: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        if (nm(c).getNotificationChannel(CH_RUN) == null) {
            val ch = NotificationChannel(CH_RUN, "Timers counting down", NotificationManager.IMPORTANCE_DEFAULT)
            ch.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            nm(c).createNotificationChannel(ch)
        }
        if (nm(c).getNotificationChannel(CH_RING) == null) {
            val ch = NotificationChannel(CH_RING, "Timers going off", NotificationManager.IMPORTANCE_HIGH)
            // The alarm sound and volume, so it's heard when the phone is on silent.
            val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            ch.setSound(sound, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            ch.enableVibration(true)
            ch.vibrationPattern = longArrayOf(0, 600, 200, 250, 200, 600)
            ch.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            nm(c).createNotificationChannel(ch)
        }
    }

    @Synchronized
    private fun items(c: Context): List<JSONObject> {
        val a = runCatching { JSONArray(Alarms.prefs(c).getString("timers", "[]")) }.getOrDefault(JSONArray())
        return (0 until a.length()).map { a.getJSONObject(it) }
    }

    @Synchronized
    private fun store(c: Context, list: List<JSONObject>) {
        val a = JSONArray()
        list.forEach { a.put(it) }
        Alarms.prefs(c).edit().putString("timers", a.toString()).apply()
    }

    private fun alarm(c: Context, what: String, ref: String): PendingIntent {
        val i = Intent(c, TimerReceiver::class.java).setAction("app.hacer.TIMER.$what").setData(Uri.fromParts("hacer-timer", ref, null)).putExtra("what", what).putExtra("ref", ref)
        return PendingIntent.getBroadcast(c, (what + ref).hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun set(c: Context, at: Long, pi: PendingIntent) {
        val am = c.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        // Alarm-clock alarms: the only kind a sleeping phone never holds back, even with several minutes apart.
        if (Alarms.canExact(c)) am.setAlarmClock(AlarmManager.AlarmClockInfo(at, Alarms.open(c, "hacer://open?view=calendar", 4712)), pi)
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
    }

    private fun disarm(c: Context, ref: String) {
        val am = c.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        am.cancel(alarm(c, "start", ref))
        am.cancel(alarm(c, "end", ref))
    }

    /** The app's list replaces ours: anything missing from it was finished, stopped, paused or moved. */
    fun save(c: Context, list: JSONArray, ring: Boolean, hide: Boolean) {
        val next = (0 until list.length()).map { list.getJSONObject(it) }
        val keep = next.map { it.optString("ref") }.toSet()
        for (o in items(c)) {
            val ref = o.optString("ref")
            disarm(c, ref)
            if (ref !in keep) nm(c).cancel(id(ref))
        }
        Alarms.prefs(c).edit().putBoolean("timerRing", ring).putBoolean("timerHide", hide).apply()
        store(c, next)
        arm(c)
    }

    /** Set the alarms, and show what's already running. Also after a reboot or an update. */
    fun arm(c: Context) {
        val now = System.currentTimeMillis()
        for (o in items(c)) {
            val ref = o.optString("ref")
            val end = o.optLong("end")
            if (o.optLong("start") > now) set(c, o.optLong("start"), alarm(c, "start", ref))
            else if (end > now) running(c, o, quiet = true)
            if (end > now) set(c, end, alarm(c, "end", ref))
            else if (now - end < LATE) over(c, o)
        }
    }

    private fun button(c: Context, what: String, ref: String) = alarm(c, what, ref)

    private fun base(c: Context, channel: String, o: JSONObject): NotificationCompat.Builder {
        val hide = Alarms.prefs(c).getBoolean("timerHide", false)
        return NotificationCompat.Builder(c, channel)
            .setSmallIcon(c.applicationInfo.icon)
            .setContentTitle(o.optString("title"))
            .setVisibility(if (hide) NotificationCompat.VISIBILITY_PRIVATE else NotificationCompat.VISIBILITY_PUBLIC)
            .setPublicVersion(NotificationCompat.Builder(c, channel).setSmallIcon(c.applicationInfo.icon).setContentTitle("Hacer timer").build())
            .setContentIntent(Alarms.open(c, "hacer://task?path=" + Uri.encode(o.optString("path")), id(o.optString("ref"))))
            .addAction(0, "Done", button(c, "done", o.optString("ref")))
            .addAction(0, "+10 min", button(c, "more", o.optString("ref")))
            .addAction(0, "Stop", button(c, "stop", o.optString("ref")))
    }

    fun running(c: Context, o: JSONObject, quiet: Boolean) {
        channels(c)
        val end = o.optLong("end")
        val n = base(c, CH_RUN, o)
            .setContentText("Until " + DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(end)))
            .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
            .setWhen(end).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true)
            .setOngoing(true).setOnlyAlertOnce(true).setSilent(quiet)
            .setTimeoutAfter(maxOf(1000L, end - System.currentTimeMillis() + LATE))
            .build()
        runCatching { nm(c).notify(id(o.optString("ref")), n) }
    }

    /** Time's up: rings once for each end time, or until you answer if that's what you chose. */
    fun over(c: Context, o: JSONObject) {
        val ref = o.optString("ref")
        val key = ref + "#" + o.optLong("end")
        val p = Alarms.prefs(c)
        val rung = (p.getString("timerRung", "") ?: "").split("\n")
        if (key in rung) return
        p.edit().putString("timerRung", (rung + key).takeLast(60).joinToString("\n")).apply()
        channels(c)
        val n = base(c, CH_RING, o)
            .setContentText("Time’s up")
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVibrate(longArrayOf(0, 600, 200, 250, 200, 600))
            .build()
        if (p.getBoolean("timerRing", false)) n.flags = n.flags or Notification.FLAG_INSISTENT
        // A new notification, so it rings even though the countdown was already showing.
        nm(c).cancel(id(ref))
        runCatching { nm(c).notify(id(ref), n) }
    }

    fun handle(c: Context, what: String, ref: String) {
        val o = items(c).find { it.optString("ref") == ref }
        when (what) {
            "start" -> if (o != null) running(c, o, quiet = false)
            "end" -> if (o != null) over(c, o)
            "more" -> {
                CommandQueue.add(c, "timerMore", ref, 10)
                if (o == null) return nm(c).cancel(id(ref))
                o.put("end", maxOf(o.optLong("end"), System.currentTimeMillis()) + 10 * 60_000L)
                store(c, items(c).map { if (it.optString("ref") == ref) o else it })
                nm(c).cancel(id(ref)) // stops the ringing
                running(c, o, quiet = true)
                set(c, o.optLong("end"), alarm(c, "end", ref))
            }
            "done", "stop" -> {
                CommandQueue.add(c, if (what == "done") "done" else "timerStop", ref)
                disarm(c, ref)
                store(c, items(c).filter { it.optString("ref") != ref })
                nm(c).cancel(id(ref))
                if (what == "done" && o != null) OneThingWidget.markHandled(c, o.optString("path"))
            }
        }
    }
}

class TimerReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, intent: Intent) {
        val what = intent.getStringExtra("what") ?: return
        val ref = intent.getStringExtra("ref") ?: return
        Timers.handle(c, what, ref)
    }
}
