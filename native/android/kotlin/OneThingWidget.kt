package app.hacer

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import org.json.JSONObject

/**
 * "The One Thing" (A12.3), a 2x2 widget: the task, up to 3 lines, its time, and one large Done.
 * Done queues the change for the app (CommandQueue) and flips to the next task straight away.
 */
private val OPaper = ColorProvider(day = Color(0xFFFBFAF6), night = Color(0xFF111923))
private val OInk = ColorProvider(day = Color(0xFF1B2A4A), night = Color(0xFFECE7DA))
private val OPencil = ColorProvider(day = Color(0xFF5F6673), night = Color(0xFF9EA6B2))

private val PATH = ActionParameters.Key<String>("path")

class OneThingWidget : GlanceAppWidget() {
    companion object {
        private const val PREFS = "hacer_onething"

        fun markHandled(c: Context, path: String) {
            val p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val day = Alarms.today()
            val set = if (p.getString("day", "") == day) (p.getStringSet("handled", emptySet()) ?: emptySet()).toMutableSet() else mutableSetOf()
            set.add(path)
            p.edit().putString("day", day).putStringSet("handled", set).apply()
        }

        fun handled(c: Context): Set<String> {
            val p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            return if (p.getString("day", "") == Alarms.today()) p.getStringSet("handled", emptySet()) ?: emptySet() else emptySet()
        }
    }

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snap = runCatching { JSONObject(WidgetData.raw(context) ?: "{}") }.getOrDefault(JSONObject())
        val list = snap.optJSONArray("oneThing")
        val skip = handled(context)
        var title = "Nothing for now"
        var detail = "Tap to add a task"
        var path: String? = null
        if (list != null) for (i in 0 until list.length()) {
            val o = list.getJSONObject(i)
            if (skip.contains(o.optString("path"))) continue
            title = o.optString("title"); detail = o.optString("detail"); path = o.optString("path")
            break
        }
        val openUri = if (path != null) "hacer://task?path=" + Uri.encode(path) else "hacer://capture?mode=text"
        provideContent {
            GlanceTheme {
                Column(GlanceModifier.fillMaxSize().background(OPaper).cornerRadius(20.dp).padding(12.dp)) {
                    Column(GlanceModifier.defaultWeight().fillMaxWidth().clickable(actionStartActivity(Intent(Intent.ACTION_VIEW, Uri.parse(openUri)).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)))) {
                        Text(title, maxLines = 3, style = TextStyle(color = OInk, fontSize = 16.sp, fontWeight = FontWeight.Bold))
                        Text(detail, maxLines = 1, style = TextStyle(color = OPencil, fontSize = 12.sp))
                    }
                    Spacer(GlanceModifier.height(6.dp))
                    if (path != null) {
                        Box(
                            GlanceModifier.fillMaxWidth().height(44.dp).cornerRadius(12.dp).background(OInk).clickable(actionRunCallback<OneThingDone>(actionParametersOf(PATH to path))),
                            contentAlignment = Alignment.Center,
                        ) { Text("Done", style = TextStyle(color = OPaper, fontSize = 16.sp, fontWeight = FontWeight.Bold)) }
                    }
                }
            }
        }
    }
}

class OneThingDone : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val path = parameters[PATH] ?: return
        CommandQueue.add(context, "done", path)
        OneThingWidget.markHandled(context, path)
        OneThingWidget().updateAll(context)
    }
}

class OneThingWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = OneThingWidget()
}
