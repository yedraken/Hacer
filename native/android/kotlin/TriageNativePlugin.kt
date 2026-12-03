package app.hacer

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.net.wifi.WifiManager
import android.provider.Settings
import android.os.Build
import android.provider.CalendarContract
import androidx.core.content.FileProvider
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Scope
import java.io.File
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** The app's own native bridge: catchphrase service, quick-capture notification, capture queue, widget. */
@CapacitorPlugin(
    name = "TriageNative",
    permissions = [
        Permission(alias = "mic", strings = [Manifest.permission.RECORD_AUDIO]),
        Permission(alias = "notifications", strings = ["android.permission.POST_NOTIFICATIONS"]),
        Permission(alias = "calendar", strings = [Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR]),
        Permission(alias = "location", strings = [Manifest.permission.ACCESS_FINE_LOCATION]),
    ],
)
class TriageNativePlugin : Plugin() {
    companion object {
        private const val REQ_GOOGLE_AUTH = 4711
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    override fun load() {
        CaptureQueue.listener = { notifyListeners("capture", JSObject()) }
        CommandQueue.listener = { notifyListeners("command", JSObject()) }
        Alarms.channels(context)
    }

    override fun handleOnDestroy() {
        CaptureQueue.listener = null
        CommandQueue.listener = null
        super.handleOnDestroy()
    }

    // ---------- catchphrase ----------

    @PluginMethod
    fun startWake(call: PluginCall) {
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            requestPermissionForAliases(arrayOf("mic", "notifications"), call, "wakePerms")
            return
        }
        launchWake(call)
    }

    @PermissionCallback
    private fun wakePerms(call: PluginCall) {
        if (getPermissionState("mic") != PermissionState.GRANTED) return call.reject("Microphone permission is off")
        launchWake(call)
    }

    private fun launchWake(call: PluginCall) {
        val i = Intent(context, WakeWordService::class.java).putExtra(WakeWordService.EXTRA_PHRASE, call.getString("phrase", "hey notebook"))
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i) else context.startService(i)
        call.resolve()
    }

    @PluginMethod
    fun stopWake(call: PluginCall) {
        context.stopService(Intent(context, WakeWordService::class.java))
        call.resolve()
    }

    // ---------- quick-capture notification ----------

    @PluginMethod
    fun setQuickCapture(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) == true
        if (!enabled) {
            QuickCaptureService.stop(context)
            return call.resolve()
        }
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notifPerms")
            return
        }
        QuickCaptureService.start(context)
        call.resolve()
    }

    @PermissionCallback
    private fun notifPerms(call: PluginCall) {
        if (getPermissionState("notifications") != PermissionState.GRANTED) return call.reject("Notifications are off")
        QuickCaptureService.start(context)
        call.resolve()
    }

    // ---------- capture queue ----------

    @PluginMethod
    fun drain(call: PluginCall) {
        val q = CaptureQueue.drain(context)
        val items = JSArray()
        for (i in 0 until q.length()) items.put(q.getJSONObject(i))
        call.resolve(JSObject().put("items", items))
    }

    // ---------- calendar ----------

    /** Opens the phone's calendar app (Samsung Calendar, Google Calendar…) with the event filled in. No permission needed. */
    @PluginMethod
    fun addToCalendar(call: PluginCall) {
        val intent = Intent(Intent.ACTION_INSERT)
            .setData(CalendarContract.Events.CONTENT_URI)
            .putExtra(CalendarContract.Events.TITLE, call.getString("title", ""))
            .putExtra(CalendarContract.Events.DESCRIPTION, call.getString("description", ""))
            .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, call.getLong("begin") ?: System.currentTimeMillis())
            .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, call.getLong("end") ?: System.currentTimeMillis())
            .putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, call.getBoolean("allDay", false) == true)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(context.packageManager) == null) return call.reject("No calendar app found")
        context.startActivity(intent)
        call.resolve()
    }

    /** Shares a text file (the .ics export) through the share sheet, e.g. "Open with Samsung Calendar". */
    @PluginMethod
    fun shareFile(call: PluginCall) {
        val name = call.getString("name") ?: "export.ics"
        val file = File(context.cacheDir, name).apply { writeText(call.getString("content") ?: "") }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val send = Intent(Intent.ACTION_SEND)
            .setType(call.getString("mime") ?: "text/calendar")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(Intent.createChooser(send, "Export calendar").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        call.resolve()
    }

    // ---------- Google sign-in for Drive sync ----------

    private var pendingAuthCallId: String? = null

    @PluginMethod
    fun googleAuthorize(call: PluginCall) {
        val scope = call.getString("scope") ?: "https://www.googleapis.com/auth/drive.file"
        val request = AuthorizationRequest.builder().setRequestedScopes(listOf(Scope(scope))).build()
        Identity.getAuthorizationClient(activity).authorize(request)
            .addOnSuccessListener { result ->
                val pending = result.pendingIntent
                if (result.hasResolution() && pending != null) {
                    // First time: Google shows its consent sheet.
                    bridge.saveCall(call)
                    pendingAuthCallId = call.callbackId
                    activity.startIntentSenderForResult(pending.intentSender, REQ_GOOGLE_AUTH, null, 0, 0, 0, null)
                } else {
                    call.resolve(JSObject().put("accessToken", result.accessToken))
                }
            }
            .addOnFailureListener { e -> call.reject(e.message ?: "Google sign-in failed") }
    }

    @Deprecated("Capacitor forwards onActivityResult here")
    override fun handleOnActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.handleOnActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_GOOGLE_AUTH) return
        val call = pendingAuthCallId?.let { bridge.getSavedCall(it) } ?: return
        pendingAuthCallId = null
        try {
            val result = Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(data)
            call.resolve(JSObject().put("accessToken", result.accessToken))
        } catch (e: ApiException) {
            call.reject("Google sign-in was cancelled")
        } finally {
            bridge.releaseCall(call)
        }
    }

    // ---------- widget ----------

    @PluginMethod
    fun updateWidget(call: PluginCall) {
        val json = call.getString("json") ?: return call.reject("json missing")
        WidgetData.save(context, json)
        scope.launch {
            if (hasWidgets(context)) WidgetData.refresh(context)
        }
        call.resolve()
    }

    // ---------- calendar (§4.1): CalendarContract, any calendar on the phone ----------

    private fun needCalendar(call: PluginCall): Boolean {
        if (getPermissionState("calendar") == PermissionState.GRANTED) return false
        requestPermissionForAlias("calendar", call, "calendarPerms")
        return true
    }

    @PermissionCallback
    private fun calendarPerms(call: PluginCall) {
        if (getPermissionState("calendar") != PermissionState.GRANTED) return call.reject("Calendar permission is off")
        when (call.methodName) {
            "listCalendars" -> listCalendars(call)
            "calendarUpsert" -> calendarUpsert(call)
            "calendarDelete" -> calendarDelete(call)
            "calendarInstances" -> calendarInstances(call)
        }
    }

    @PluginMethod
    fun listCalendars(call: PluginCall) {
        if (needCalendar(call)) return
        val out = JSArray()
        val proj = arrayOf(CalendarContract.Calendars._ID, CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, CalendarContract.Calendars.ACCOUNT_NAME, CalendarContract.Calendars.CALENDAR_COLOR, CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL)
        context.contentResolver.query(CalendarContract.Calendars.CONTENT_URI, proj, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                if (c.getInt(4) < CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR) continue
                out.put(JSObject().put("id", c.getLong(0)).put("name", c.getString(1) ?: "Calendar").put("account", c.getString(2) ?: "").put("color", c.getInt(3)))
            }
        }
        call.resolve(JSObject().put("calendars", out))
    }

    @PluginMethod
    fun calendarUpsert(call: PluginCall) {
        if (needCalendar(call)) return
        val begin = call.getLong("begin") ?: return call.reject("begin missing")
        val end = call.getLong("end") ?: begin + 1_800_000
        val allDay = call.getBoolean("allDay", false) ?: false
        val rrule = call.getString("rrule")
        val v = ContentValues().apply {
            put(CalendarContract.Events.CALENDAR_ID, call.getLong("calendarId") ?: 1L)
            put(CalendarContract.Events.TITLE, call.getString("title", "Task"))
            put(CalendarContract.Events.DESCRIPTION, call.getString("description", ""))
            put(CalendarContract.Events.ALL_DAY, if (allDay) 1 else 0)
            put(CalendarContract.Events.EVENT_TIMEZONE, if (allDay) "UTC" else call.getString("timeZone", java.util.TimeZone.getDefault().id))
            val start = if (allDay) utcMidnight(begin) else begin
            put(CalendarContract.Events.DTSTART, start)
            if (rrule.isNullOrEmpty()) {
                put(CalendarContract.Events.DTEND, if (allDay) utcMidnight(end) else end)
                putNull(CalendarContract.Events.RRULE)
                putNull(CalendarContract.Events.DURATION)
            } else {
                // Repeating events take a duration, not an end (written once with RRULE, A12.2).
                put(CalendarContract.Events.RRULE, rrule)
                put(CalendarContract.Events.DURATION, if (allDay) "P1D" else "P${(end - begin) / 1000}S")
                putNull(CalendarContract.Events.DTEND)
            }
        }
        val cr = context.contentResolver
        var id = call.getLong("eventId")
        val updated = id != null && cr.update(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), v, null, null) > 0
        if (!updated) id = cr.insert(CalendarContract.Events.CONTENT_URI, v)?.lastPathSegment?.toLongOrNull()
        if (id == null) return call.reject("Couldn’t write to that calendar")
        cr.delete(CalendarContract.Reminders.CONTENT_URI, "${CalendarContract.Reminders.EVENT_ID}=?", arrayOf(id.toString()))
        val alert = call.getInt("alertMin")
        if (alert != null) {
            cr.insert(CalendarContract.Reminders.CONTENT_URI, ContentValues().apply {
                put(CalendarContract.Reminders.EVENT_ID, id)
                put(CalendarContract.Reminders.MINUTES, alert)
                put(CalendarContract.Reminders.METHOD, CalendarContract.Reminders.METHOD_ALERT)
            })
        }
        call.resolve(JSObject().put("eventId", id))
    }

    private fun utcMidnight(ms: Long): Long {
        val local = java.util.Calendar.getInstance().apply { timeInMillis = ms }
        return java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(local.get(java.util.Calendar.YEAR), local.get(java.util.Calendar.MONTH), local.get(java.util.Calendar.DAY_OF_MONTH))
        }.timeInMillis
    }

    @PluginMethod
    fun calendarDelete(call: PluginCall) {
        if (needCalendar(call)) return
        val id = call.getLong("eventId") ?: return call.reject("eventId missing")
        context.contentResolver.delete(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), null, null)
        call.resolve()
    }

    @PluginMethod
    fun calendarInstances(call: PluginCall) {
        if (getPermissionState("calendar") != PermissionState.GRANTED) return call.resolve(JSObject().put("events", JSArray())) // read-only extra: never prompt for it
        val out = JSArray()
        val proj = arrayOf(CalendarContract.Instances.EVENT_ID, CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN, CalendarContract.Instances.END, CalendarContract.Instances.ALL_DAY)
        CalendarContract.Instances.query(context.contentResolver, proj, call.getLong("begin") ?: 0L, call.getLong("end") ?: 0L)?.use { c ->
            while (c.moveToNext()) out.put(JSObject().put("id", c.getLong(0)).put("title", c.getString(1) ?: "").put("begin", c.getLong(2)).put("end", c.getLong(3)).put("allDay", c.getInt(4) == 1))
        }
        call.resolve(JSObject().put("events", out))
    }

    // ---------- reminders and digests (A20, A11) ----------

    @PluginMethod
    fun scheduleReminders(call: PluginCall) {
        val items = call.getArray("items") ?: JSArray()
        Alarms.saveReminders(context, org.json.JSONArray(items.toString()), call.getBoolean("insistent", false) ?: false, call.getBoolean("hideOnLockScreen", false) ?: false)
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED && items.length() > 0) requestPermissionForAlias("notifications", call, "notifPermsResolve")
        else call.resolve()
    }

    @PermissionCallback
    private fun notifPermsResolve(call: PluginCall) = call.resolve()

    @PluginMethod
    fun scheduleDigests(call: PluginCall) {
        Alarms.saveDigests(context, org.json.JSONArray((call.getArray("digests") ?: JSArray()).toString()))
        call.resolve()
    }

    @PluginMethod
    fun exactAlarmStatus(call: PluginCall) = call.resolve(JSObject().put("granted", Alarms.canExact(context)))

    @PluginMethod
    fun openExactAlarmSettings(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= 31) {
            runCatching { activity.startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + context.packageName))) }
        }
        call.resolve()
    }

    @PluginMethod
    fun drainCommands(call: PluginCall) {
        val q = CommandQueue.drain(context)
        call.resolve(JSObject().put("items", JSArray(q.toString())))
    }

    // ---------- email, share, Wi-Fi (A16, A22, A12.1) ----------

    @PluginMethod
    fun sendEmail(call: PluginCall) {
        val i = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:"))
            .putExtra(Intent.EXTRA_SUBJECT, call.getString("subject", ""))
            .putExtra(Intent.EXTRA_TEXT, call.getString("body", ""))
        runCatching { activity.startActivity(Intent.createChooser(i, "Send with")) }.onFailure { return call.reject("No email app found") }
        call.resolve()
    }

    @PluginMethod
    fun shareText(call: PluginCall) {
        val i = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, call.getString("text", "")).putExtra(Intent.EXTRA_SUBJECT, call.getString("title", ""))
        activity.startActivity(Intent.createChooser(i, "Share"))
        call.resolve()
    }

    @PluginMethod
    fun wifiName(call: PluginCall) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "wifiPerms")
            return
        }
        call.resolve(JSObject().put("ssid", currentSsid()))
    }

    @PermissionCallback
    private fun wifiPerms(call: PluginCall) = call.resolve(JSObject().put("ssid", if (getPermissionState("location") == PermissionState.GRANTED) currentSsid() else null))

    @Suppress("DEPRECATION")
    private fun currentSsid(): String? {
        val wm = context.applicationContext.getSystemService(android.content.Context.WIFI_SERVICE) as WifiManager
        val ssid = wm.connectionInfo?.ssid?.trim('"') ?: return null
        return if (ssid.isEmpty() || ssid == "<unknown ssid>") null else ssid
    }
}
