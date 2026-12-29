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
import androidx.activity.result.ActivityResult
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
import com.getcapacitor.annotation.ActivityCallback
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
    // Without this, Capacitor never hands the Google sign-in result back to this plugin and the call
    // waits forever. (The sync-file picker uses @ActivityCallback instead.)
    requestCodes = [4711],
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
    @Volatile
    private var activeLoopbackServer: java.net.ServerSocket? = null

    override fun load() {
        CaptureQueue.listener = { notifyListeners("capture", JSObject()) }
        CommandQueue.listener = { notifyListeners("command", JSObject()) }
        SyncScheduler.listener = { notifyListeners("backgroundSync", JSObject()) }
        Alarms.channels(context)
    }

    override fun handleOnDestroy() {
        CaptureQueue.listener = null
        CommandQueue.listener = null
        SyncScheduler.listener = null
        runCatching { activeLoopbackServer?.close() }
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
        startQuickCapture(call)
    }

    @PermissionCallback
    private fun notifPerms(call: PluginCall) {
        if (getPermissionState("notifications") != PermissionState.GRANTED) return call.reject("Notifications are off")
        startQuickCapture(call)
    }

    private fun startQuickCapture(call: PluginCall) {
        try {
            val nm = context.getSystemService(android.app.NotificationManager::class.java)
            val blocked = Build.VERSION.SDK_INT >= 26 &&
                nm.getNotificationChannel(QuickCaptureService.CHANNEL)?.importance == android.app.NotificationManager.IMPORTANCE_NONE
            if (!nm.areNotificationsEnabled() || blocked) return call.reject("Notifications are off")
            QuickCaptureService.start(context)
            call.resolve()
        } catch (e: RuntimeException) {
            call.reject("Could not start Quick capture", e)
        }
    }

    // ---------- capture queue ----------

    @PluginMethod
    fun pendingCaptures(call: PluginCall) {
        try {
            call.resolve(JSObject().put("items", CaptureQueue.pending(context)))
        } catch (e: Exception) {
            call.reject("Could not read captures", e)
        }
    }

    @PluginMethod
    fun acknowledgeCapture(call: PluginCall) {
        val id = call.getString("id") ?: return call.reject("Missing capture ID")
        try {
            CaptureQueue.acknowledge(context, id)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not acknowledge capture", e)
        }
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
        val content = call.getString("content") ?: ""
        val file = File(context.cacheDir, name).apply {
            if (call.getString("encoding") == "base64") writeBytes(android.util.Base64.decode(content, android.util.Base64.DEFAULT)) else writeText(content)
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val send = Intent(Intent.ACTION_SEND)
            .setType(call.getString("mime") ?: "text/calendar")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(Intent.createChooser(send, "Share").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        call.resolve()
    }

    // ---------- Google sign-in & loopback OAuth ----------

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

    /** Loopback OAuth for Google Desktop OAuth clients on Android (no SHA-1 fingerprint needed). */
    @PluginMethod
    fun oauthLoopback(call: PluginCall) {
        val authUrl = call.getString("url") ?: return call.reject("url missing")
        val port = call.getInt("port") ?: 53683
        val settled = java.util.concurrent.atomic.AtomicBoolean(false)
        val rejectOnce: (String) -> Unit = { m -> if (settled.compareAndSet(false, true)) call.reject(m) }
        val resolveOnce: (JSObject) -> Unit = { o -> if (settled.compareAndSet(false, true)) call.resolve(o) }
        scope.launch(Dispatchers.IO) {
            runCatching { activeLoopbackServer?.close() }
            val server = try {
                java.net.ServerSocket(port, 1, java.net.InetAddress.getByName("127.0.0.1")).apply {
                    reuseAddress = true
                    soTimeout = 300_000
                }
            } catch (e: Exception) {
                rejectOnce("Could not bind loopback port $port: ${e.message}")
                return@launch
            }
            activeLoopbackServer = server
            activity.runOnUiThread {
                runCatching {
                    activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(authUrl)))
                }.onFailure {
                    rejectOnce("Could not open browser: ${it.message}")
                    runCatching { server.close() }
                }
            }
            try {
                while (!server.isClosed) {
                    val sock = server.accept()
                    sock.soTimeout = 10_000
                    val reader = java.io.BufferedReader(java.io.InputStreamReader(sock.getInputStream()))
                    val firstLine = reader.readLine() ?: ""
                    val path = firstLine.split(" ").getOrNull(1) ?: ""
                    if (!path.startsWith("/auth/")) {
                        sock.getOutputStream().write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".toByteArray())
                        sock.close()
                        continue
                    }
                    val parsed = Uri.parse("http://127.0.0.1$path")
                    val err = parsed.getQueryParameter("error_description") ?: parsed.getQueryParameter("error")
                    val html = if (err != null) {
                        val safeErr = err.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                        "<!doctype html><meta charset=utf-8><body style='font-family:system-ui;padding:2rem'><h2>Sign-in failed</h2><p>$safeErr</p></body>"
                    } else {
                        "<!doctype html><meta charset=utf-8><body style='font-family:system-ui;padding:2rem'><h2>Signed in</h2><p>Return to Hacer.</p></body>"
                    }
                    val bytes = html.toByteArray(Charsets.UTF_8)
                    val header = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
                    sock.getOutputStream().write(header.toByteArray(Charsets.UTF_8))
                    sock.getOutputStream().write(bytes)
                    sock.close()
                    if (err != null) {
                        rejectOnce(err)
                    } else {
                        val code = parsed.getQueryParameter("code")
                        val state = parsed.getQueryParameter("state")
                        if (code != null && state != null) {
                            resolveOnce(JSObject().put("code", code).put("state", state))
                        } else {
                            rejectOnce("Sign-in was cancelled")
                        }
                    }
                    break
                }
            } catch (e: java.net.SocketTimeoutException) {
                rejectOnce("Sign-in timed out")
            } catch (e: Exception) {
                rejectOnce(e.message ?: "Sign-in interrupted")
            } finally {
                runCatching { server.close() }
                if (activeLoopbackServer === server) activeLoopbackServer = null
            }
        }
    }

    // ---------- Active backup file sync via Android Storage Access Framework ----------

    @PluginMethod
    fun pickSyncFile(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        // Capacitor's own activity-result route: the picked file always comes back to onSyncFileResult.
        startActivityForResult(call, intent, "onSyncFileResult")
    }

    @PluginMethod
    fun createSyncFile(call: PluginCall) {
        val name = call.getString("name") ?: "hacer-sync.hacer.json"
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/json"
            putExtra(Intent.EXTRA_TITLE, name)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        startActivityForResult(call, intent, "onSyncFileResult")
    }

    @ActivityCallback
    private fun onSyncFileResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != android.app.Activity.RESULT_OK || uri == null) {
            call.reject("Cancelled")
            return
        }
        // Keep access after a restart. Some providers grant read only; ask for both, then read alone.
        val both = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        runCatching { context.contentResolver.takePersistableUriPermission(uri, both) }
            .onFailure { runCatching { context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) } }
        val name = runCatching { displayNameOf(uri) }.getOrDefault("hacer-sync.hacer.json")
        call.resolve(JSObject().put("uri", uri.toString()).put("name", name))
    }

    @PluginMethod
    fun readSyncFile(call: PluginCall) {
        val uriStr = call.getString("uri") ?: return call.reject("uri missing")
        scope.launch(Dispatchers.IO) {
            try {
                val uri = Uri.parse(uriStr)
                val text = context.contentResolver.openInputStream(uri)?.use { it.bufferedReader(Charsets.UTF_8).readText() } ?: ""
                call.resolve(JSObject().put("content", text))
            } catch (e: Exception) {
                call.reject("Could not read sync file: ${e.message}")
            }
        }
    }

    @PluginMethod
    fun writeSyncFile(call: PluginCall) {
        val uriStr = call.getString("uri") ?: return call.reject("uri missing")
        val content = call.getString("content") ?: ""
        scope.launch(Dispatchers.IO) {
            try {
                val uri = Uri.parse(uriStr)
                // Some providers (Google Drive) don't support "wt"; fall back to "w", which they truncate.
                val stream = runCatching { context.contentResolver.openOutputStream(uri, "wt") }.getOrNull()
                    ?: context.contentResolver.openOutputStream(uri, "w")
                    ?: throw IllegalStateException("File is read-only or unavailable")
                stream.use { it.write(content.toByteArray(Charsets.UTF_8)) }
                call.resolve()
            } catch (e: Exception) {
                call.reject("Could not write sync file: ${e.message}")
            }
        }
    }

    private fun displayNameOf(uri: Uri): String {
        context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) return c.getString(0) ?: uri.lastPathSegment ?: "hacer-sync.hacer.json"
        }
        return uri.lastPathSegment ?: "hacer-sync.hacer.json"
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
            call.reject("Google sign-in failed (code ${e.statusCode}): ${e.message ?: "cancelled"}")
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
            // Both widgets (the old check only looked for the main one, so The One Thing never refreshed).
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

    /** Two-way calendar sync: read one event by id without prompting for permission. */
    @PluginMethod
    fun calendarGet(call: PluginCall) {
        if (getPermissionState("calendar") != PermissionState.GRANTED) return call.resolve(JSObject().put("exists", false).put("permitted", false))
        val id = call.getLong("eventId") ?: return call.reject("eventId missing")
        val proj = arrayOf(
            CalendarContract.Events.TITLE,
            CalendarContract.Events.DTSTART,
            CalendarContract.Events.DTEND,
            CalendarContract.Events.ALL_DAY,
            CalendarContract.Events.DELETED,
        )
        val uri = ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id)
        var found: JSObject? = null
        runCatching {
            context.contentResolver.query(uri, proj, null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val deleted = c.getInt(4) == 1
                    found = JSObject()
                        .put("exists", !deleted)
                        .put("permitted", true)
                        .put("title", c.getString(0) ?: "")
                        .put("begin", c.getLong(1))
                        .put("end", c.getLong(2))
                        .put("allDay", c.getInt(3) == 1)
                }
            }
        }
        call.resolve(found ?: JSObject().put("exists", false).put("permitted", true))
    }

    @PluginMethod
    fun scheduleBackgroundSync(call: PluginCall) {
        val intervalMinutes = call.getInt("intervalMinutes", 30) ?: 30
        val wifiOnly = call.getBoolean("wifiOnly", false) ?: false
        SyncScheduler.schedule(context, intervalMinutes, wifiOnly)
        call.resolve()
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
    fun scheduleTimers(call: PluginCall) {
        val items = org.json.JSONArray((call.getArray("items") ?: JSArray()).toString())
        Timers.save(context, items, call.getBoolean("ring", false) == true, call.getBoolean("hideOnLockScreen", false) == true)
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED && items.length() > 0) requestPermissionForAlias("notifications", call, "notifPermsResolve")
        else call.resolve()
    }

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

    // ---------- reset, nag mode, location (round 3) ----------

    @PluginMethod
    fun resetNative(call: PluginCall) {
        Alarms.saveReminders(context, org.json.JSONArray(), false, false)
        Alarms.saveDigests(context, org.json.JSONArray())
        Timers.save(context, org.json.JSONArray(), false, false)
        (context.getSystemService(android.content.Context.NOTIFICATION_SERVICE) as android.app.NotificationManager).cancelAll()
        runCatching { com.google.android.gms.location.LocationServices.getGeofencingClient(context).removeGeofences(geofencePending()) }
        for (name in listOf("hacer_alarms", "hacer_commands", "hacer_onething", "smarttriage_widget", "smarttriage_captures", "smarttriage_wake")) {
            context.getSharedPreferences(name, android.content.Context.MODE_PRIVATE).edit().clear().apply()
        }
        context.stopService(Intent(context, WakeWordService::class.java))
        context.stopService(Intent(context, QuickCaptureService::class.java))
        call.resolve()
    }

    @PluginMethod
    fun fullScreenStatus(call: PluginCall) {
        val nm = context.getSystemService(android.app.NotificationManager::class.java)
        call.resolve(JSObject().put("granted", Build.VERSION.SDK_INT < 34 || nm.canUseFullScreenIntent()))
    }

    @PluginMethod
    fun openFullScreenSettings(call: PluginCall) {
        val i = if (Build.VERSION.SDK_INT >= 34) Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + context.packageName))
        else Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        runCatching { activity.startActivity(i) }
        call.resolve()
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        runCatching { activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.packageName))) }
        call.resolve()
    }

    @PluginMethod
    fun backgroundLocationStatus(call: PluginCall) {
        val ok = Build.VERSION.SDK_INT < 29 || androidx.core.content.ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED
        call.resolve(JSObject().put("granted", ok))
    }

    @PluginMethod
    fun currentLocation(call: PluginCall) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationPerms")
            return
        }
        fetchLocation(call)
    }

    @PermissionCallback
    private fun locationPerms(call: PluginCall) {
        if (getPermissionState("location") != PermissionState.GRANTED) return call.reject("Location permission is off")
        fetchLocation(call)
    }

    @Suppress("MissingPermission")
    private fun fetchLocation(call: PluginCall) {
        com.google.android.gms.location.LocationServices.getFusedLocationProviderClient(context)
            .getCurrentLocation(com.google.android.gms.location.Priority.PRIORITY_HIGH_ACCURACY, null)
            .addOnSuccessListener { loc -> if (loc == null) call.reject("No location") else call.resolve(JSObject().put("lat", loc.latitude).put("lng", loc.longitude)) }
            .addOnFailureListener { call.reject(it.message ?: "No location") }
    }

    private fun geofencePending(): android.app.PendingIntent =
        android.app.PendingIntent.getBroadcast(context, 4242, Intent(context, GeofenceReceiver::class.java), android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_MUTABLE)

    @Suppress("MissingPermission")
    @PluginMethod
    fun setGeofences(call: PluginCall) {
        val items = call.getArray("items") ?: JSArray()
        val client = com.google.android.gms.location.LocationServices.getGeofencingClient(context)
        client.removeGeofences(geofencePending())
        val info = org.json.JSONObject()
        val fences = (0 until items.length()).map { i ->
            val o = items.getJSONObject(i)
            info.put(o.getString("id"), org.json.JSONObject().put("path", o.getString("path")).put("title", o.getString("title")))
            com.google.android.gms.location.Geofence.Builder()
                .setRequestId(o.getString("id"))
                .setCircularRegion(o.getDouble("lat"), o.getDouble("lng"), o.optDouble("radius", 150.0).toFloat())
                .setExpirationDuration(com.google.android.gms.location.Geofence.NEVER_EXPIRE)
                .setTransitionTypes(com.google.android.gms.location.Geofence.GEOFENCE_TRANSITION_ENTER)
                .build()
        }
        Alarms.prefs(context).edit().putString("fences", info.toString()).apply()
        val fine = androidx.core.content.ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (fences.isEmpty() || !fine) return call.resolve()
        val req = com.google.android.gms.location.GeofencingRequest.Builder()
            .setInitialTrigger(com.google.android.gms.location.GeofencingRequest.INITIAL_TRIGGER_ENTER)
            .addGeofences(fences).build()
        client.addGeofences(req, geofencePending())
            .addOnSuccessListener { call.resolve() }
            .addOnFailureListener { call.reject(it.message ?: "Couldn’t set location reminders") }
    }

    // ---------- S32 private notes: fingerprint / face / device PIN ----------

    private fun authenticators(): Int =
        if (Build.VERSION.SDK_INT >= 30) androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG or androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
        else androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK or androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL

    @PluginMethod
    fun biometricStatus(call: PluginCall) {
        val ok = androidx.biometric.BiometricManager.from(context).canAuthenticate(authenticators()) == androidx.biometric.BiometricManager.BIOMETRIC_SUCCESS
        call.resolve(JSObject().put("available", ok))
    }

    @PluginMethod
    fun biometricVerify(call: PluginCall) {
        val reason = call.getString("reason") ?: "Unlock private notes"
        activity.runOnUiThread {
            val prompt = androidx.biometric.BiometricPrompt(activity, androidx.core.content.ContextCompat.getMainExecutor(context), object : androidx.biometric.BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: androidx.biometric.BiometricPrompt.AuthenticationResult) {
                    call.resolve(JSObject().put("ok", true))
                }
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    call.resolve(JSObject().put("ok", false).put("error", errString.toString()))
                }
            })
            val info = androidx.biometric.BiometricPrompt.PromptInfo.Builder()
                .setTitle(reason)
                .setAllowedAuthenticators(authenticators())
                .build()
            runCatching { prompt.authenticate(info) }.onFailure { call.resolve(JSObject().put("ok", false).put("error", it.message)) }
        }
    }
}
