package app.hacer

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import org.json.JSONObject

/**
 * Home-screen widget (spec §9), Jetpack Compose Glance.
 *  - Phone (about 4x2): the top tasks (max 3, and never more than Today's focus limit) plus a "+" button.
 *  - Tablet (about 4x4 and larger): projects on the left, actionable tasks on the right.
 * It reads a snapshot the web app writes on every change (WidgetData), so it opens instantly and
 * never polls the cloud drive. (Native code can't read the WebView's IndexedDB directly.)
 */

// Notebook palette, day / night.
private val Paper = ColorProvider(day = Color(0xFFFBFAF6), night = Color(0xFF111923))
private val Ink = ColorProvider(day = Color(0xFF1B2A4A), night = Color(0xFFECE7DA))
private val Pencil = ColorProvider(day = Color(0xFF5F6673), night = Color(0xFF9EA6B2))
private val Highlight = ColorProvider(day = Color(0xFFB9F27C), night = Color(0xFF7EE05A))
private val HighlightInk = ColorProvider(day = Color(0xFF17330A), night = Color(0xFF0B2104))
private val Rule = ColorProvider(day = Color(0xFFDBE5F2), night = Color(0xFF1D2A39))

data class WItem(val title: String, val minutes: Int, val project: String, val quick: Boolean)
data class WProject(val name: String, val open: Int, val sequential: Boolean)
data class WSnap(val top: List<WItem>, val actionable: List<WItem>, val projects: List<WProject>, val focusLimit: Int)

object WidgetData {
    private const val PREFS = "smarttriage_widget"
    private const val KEY = "snapshot"

    fun raw(context: Context): String? = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)

    fun save(context: Context, json: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, json).apply()
    }

    fun read(context: Context): WSnap {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return WSnap(emptyList(), emptyList(), emptyList(), 3)
        return runCatching {
            val o = JSONObject(raw)
            fun items(key: String) = o.optJSONArray(key)?.let { a ->
                (0 until a.length()).map { i ->
                    val t = a.getJSONObject(i)
                    WItem(t.optString("title"), t.optInt("minutes"), t.optString("project"), t.optBoolean("quick"))
                }
            } ?: emptyList()
            val projects = o.optJSONArray("projects")?.let { a ->
                (0 until a.length()).map { i ->
                    val p = a.getJSONObject(i)
                    WProject(p.optString("name"), p.optInt("open"), p.optString("flow") == "sequential")
                }
            } ?: emptyList()
            WSnap(items("top"), items("actionable"), projects, o.optInt("focusLimit", 3))
        }.getOrDefault(WSnap(emptyList(), emptyList(), emptyList(), 3))
    }

    suspend fun refresh(context: Context) {
        TriageWidget().updateAll(context)
        OneThingWidget().updateAll(context)
    }
}

class TriageWidget : GlanceAppWidget() {
    companion object {
        private val PHONE = DpSize(250.dp, 110.dp)
        private val TABLET = DpSize(400.dp, 250.dp)
    }

    override val sizeMode = SizeMode.Responsive(setOf(PHONE, TABLET))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snap = WidgetData.read(context)
        provideContent {
            GlanceTheme {
                if (LocalSize.current.width >= TABLET.width && LocalSize.current.height >= TABLET.height) TabletLayout(context, snap)
                else PhoneLayout(context, snap)
            }
        }
    }
}

private fun open(context: Context, uri: String) =
    actionStartActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

@Composable
private fun Header(context: Context, title: String) {
    Row(GlanceModifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = TextStyle(color = Ink, fontSize = 18.sp, fontWeight = FontWeight.Bold), modifier = GlanceModifier.defaultWeight())
        // "+" opens the app's quick-add modal.
        Box(
            GlanceModifier.size(40.dp).cornerRadius(20.dp).background(Ink).clickable(open(context, "hacer://capture?mode=text")),
            contentAlignment = Alignment.Center,
        ) { Text("+", style = TextStyle(color = Paper, fontSize = 22.sp, fontWeight = FontWeight.Bold)) }
    }
}

@Composable
private fun TaskLine(context: Context, item: WItem) {
    Row(
        GlanceModifier.fillMaxWidth().height(40.dp).clickable(open(context, "hacer://open")),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(GlanceModifier.size(14.dp).cornerRadius(3.dp).background(if (item.quick) Highlight else Rule)) {}
        Spacer(GlanceModifier.width(8.dp))
        Text(item.title, maxLines = 1, style = TextStyle(color = Ink, fontSize = 14.sp), modifier = GlanceModifier.defaultWeight())
        Text(
            "${item.minutes}m",
            style = TextStyle(color = if (item.quick) HighlightInk else Pencil, fontSize = 13.sp, fontWeight = FontWeight.Bold),
            modifier = if (item.quick) GlanceModifier.background(Highlight).cornerRadius(6.dp).padding(horizontal = 6.dp) else GlanceModifier,
        )
    }
}

@Composable
private fun PhoneLayout(context: Context, snap: WSnap) {
    Column(GlanceModifier.fillMaxSize().background(Paper).cornerRadius(20.dp).padding(12.dp)) {
        Header(context, "Up next")
        if (snap.top.isEmpty()) Text("Nothing waiting. Tap + to add.", style = TextStyle(color = Pencil, fontSize = 14.sp))
        snap.top.forEach { TaskLine(context, it) }
    }
}

@Composable
private fun TabletLayout(context: Context, snap: WSnap) {
    Row(GlanceModifier.fillMaxSize().background(Paper).cornerRadius(24.dp).padding(14.dp)) {
        Column(GlanceModifier.width(150.dp).fillMaxHeight()) {
            Text("Projects", style = TextStyle(color = Ink, fontSize = 18.sp, fontWeight = FontWeight.Bold))
            Spacer(GlanceModifier.height(6.dp))
            LazyColumn {
                items(snap.projects) { p ->
                    Row(GlanceModifier.fillMaxWidth().height(40.dp).clickable(open(context, "hacer://open")), verticalAlignment = Alignment.CenterVertically) {
                        Text((if (p.sequential) "→ " else "") + p.name, maxLines = 1, style = TextStyle(color = Ink, fontSize = 14.sp), modifier = GlanceModifier.defaultWeight())
                        Text("${p.open}", style = TextStyle(color = Pencil, fontSize = 13.sp))
                    }
                }
            }
        }
        Spacer(GlanceModifier.width(12.dp))
        Box(GlanceModifier.width(1.dp).fillMaxHeight().background(Rule)) {}
        Spacer(GlanceModifier.width(12.dp))
        Column(GlanceModifier.defaultWeight().fillMaxHeight()) {
            Header(context, "Next actions")
            LazyColumn {
                items(snap.actionable) { TaskLine(context, it) }
            }
        }
    }
}

class TriageWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TriageWidget()
}

/** Used by the plugin: is any widget placed? (Skip work when not.) */
suspend fun hasWidgets(context: Context): Boolean =
    GlanceAppWidgetManager(context).getGlanceIds(TriageWidget::class.java).isNotEmpty()
