package app.smarttriage

import android.Manifest
import android.content.Intent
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
    ],
)
class TriageNativePlugin : Plugin() {
    companion object {
        private const val REQ_GOOGLE_AUTH = 4711
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    override fun load() {
        CaptureQueue.listener = { notifyListeners("capture", JSObject()) }
    }

    override fun handleOnDestroy() {
        CaptureQueue.listener = null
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
}
