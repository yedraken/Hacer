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
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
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
import kotlinx.coroutines.launch
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.currentState
import androidx.glance.state.PreferencesGlanceStateDefinition

/** Bumped on every data change; reading it in composition makes a running widget session recompose. */
val WIDGET_REV = longPreferencesKey("hacer_rev")

/**
 * Home-screen widget (spec §9), Jetpack Compose Glance.
 *  - Today's tasks (overdue first); "Up next" when nothing is due.
 *  - Tick a box to complete, "Tmrw" to push it to tomorrow, tap a title to open it, + to type, mic to talk.
 *  - Undo for the last tap.
 * It reads a snapshot the web app writes on every change, so it never polls the cloud drive. Taps are
 * queued (CommandQueue) and applied by the app; the widget hides the task straight away so it feels instant.
 * The snapshot carries dates, so after midnight the widget re-sorts by itself (updatePeriodMillis).
 */

// Notebook palette, day / night.
internal val Paper = ColorProvider(day = Color(0xFFFBFAF6), night = Color(0xFF111923))
internal val Card = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFF16202C))
internal val Ink = ColorProvider(day = Color(0xFF1B2A4A), night = Color(0xFFECE7DA))
internal val Pencil = ColorProvider(day = Color(0xFF5F6673), night = Color(0xFF9EA6B2))
internal val Red = ColorProvider(day = Color(0xFFB3261E), night = Color(0xFFFF8A80))
internal val Highlight = ColorProvider(day = Color(0xFFB9F27C), night = Color(0xFF7EE05A))
internal val HighlightInk = ColorProvider(day = Color(0xFF17330A), night = Color(0xFF0B2104))
internal val Rule = ColorProvider(day = Color(0xFFDBE5F2), night = Color(0xFF1D2A39))

data class WItem(val path: String, val title: String, val minutes: Int, val project: String, val quick: Boolean, val due: String?, val time: String?, val week: String? = null)
data class WProject(val name: String, val open: Int, val sequential: Boolean)
data class WSnap(val items: List<WItem>, val projects: List<WProject>, val currentWeek: String = "")

object WidgetData {
    private const val PREFS = "smarttriage_widget"
    private const val KEY = "snapshot"
    private const val STATE = "hacer_widget_state"

    fun raw(context: Context): String? = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)

    fun save(context: Context, json: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, json).apply()
        // Taps the app has applied are in the new snapshot already; keep hiding only those still queued.
        val pending = CommandQueue.pendingPaths(context)
        val s = context.getSharedPreferences(STATE, Context.MODE_PRIVATE)
        val kept = (s.getStringSet("handled", emptySet()) ?: emptySet()).filter { it in pending }.toSet()
        s.edit().putStringSet("handled", kept).apply()
    }

    fun read(context: Context): WSnap {
        val raw = raw(context) ?: return WSnap(emptyList(), emptyList())
        return runCatching {
            val o = JSONObject(raw)
            // "items" (paths, dates) since round 4; older snapshots only had "actionable".
            val a = o.optJSONArray("items") ?: o.optJSONArray("actionable")
            val items = a?.let { arr ->
                (0 until arr.length()).map { i ->
                    val t = arr.getJSONObject(i)
                    WItem(
                        t.optString("path"),
                        t.optString("title"),
                        t.optInt("minutes"),
                        t.optString("project"),
                        t.optBoolean("quick"),
                        t.optString("due").ifEmpty { null }?.takeIf { it != "null" },
                        t.optString("time").ifEmpty { null }?.takeIf { it != "null" },
                        t.optString("week").ifEmpty { null }?.takeIf { it != "null" },
                    )
                }
            } ?: emptyList()
            val projects = o.optJSONArray("projects")?.let { p ->
                (0 until p.length()).map { i ->
                    val x = p.getJSONObject(i)
                    WProject(x.optString("name"), x.optInt("open"), x.optString("flow") == "sequential")
                }
            } ?: emptyList()
            WSnap(items, projects, o.optString("currentWeek"))
        }.getOrDefault(WSnap(emptyList(), emptyList()))
    }

    fun handled(c: Context): Set<String> = c.getSharedPreferences(STATE, Context.MODE_PRIVATE).getStringSet("handled", emptySet()) ?: emptySet()

    fun markHandled(c: Context, path: String) {
        val s = c.getSharedPreferences(STATE, Context.MODE_PRIVATE)
        s.edit().putStringSet("handled", handled(c) + path).apply()
    }

    fun unmark(c: Context, path: String) {
        val s = c.getSharedPreferences(STATE, Context.MODE_PRIVATE)
        s.edit().putStringSet("handled", handled(c) - path).apply()
    }

    /** The last tap, for Undo: type, path, title. */
    fun setLast(c: Context, type: String?, path: String = "", title: String = "") {
        c.getSharedPreferences(STATE, Context.MODE_PRIVATE).edit().putString("lastType", type).putString("lastPath", path).putString("lastTitle", title).putLong("lastAt", System.currentTimeMillis()).apply()
    }

    fun last(c: Context): Triple<String, String, String>? {
        val s = c.getSharedPreferences(STATE, Context.MODE_PRIVATE)
        val type = s.getString("lastType", null) ?: return null
        if (System.currentTimeMillis() - s.getLong("lastAt", 0) > 60 * 60_000) return null
        return Triple(type, s.getString("lastPath", "") ?: "", s.getString("lastTitle", "") ?: "")
    }

    /** What to show now: due today or overdue (minus anything just ticked), else this week / up next. */
    fun visible(c: Context, snap: WSnap): Pair<String, List<WItem>> {
        val today = Alarms.today()
        val skip = handled(c)
        val open = snap.items.filter { it.path.isEmpty() || it.path !in skip }
        val due = open.filter { it.due != null && it.due <= today }.sortedWith(compareBy({ it.due ?: "" }, { it.time ?: "99" }))
        if (due.isNotEmpty()) return "Today" to due
        val curW = snap.currentWeek
        val rest = open.filter { it.due == null || it.due > today }.sortedBy { item ->
            when {
                item.due == null && item.week != null && (curW.isEmpty() || item.week <= curW) -> 0
                else -> 1
            }
        }
        return "Up next" to rest
    }

    /**
     * Redraw both widgets. updateAll alone doesn't recompose a session that is still running (the
     * widget looked frozen); writing a new revision into Glance state does, and update() starts one
     * if none is running.
     */
    /**
     * From a widget tap: redraw after the tap's own handling has finished. Redrawing the tapped
     * widget from inside its ActionCallback recomposed it, but the result never reached the screen.
     */
    fun refreshSoon(context: Context) {
        context.sendBroadcast(android.content.Intent(context, WidgetRefreshReceiver::class.java))
    }

    suspend fun refresh(context: Context) {
        val mgr = GlanceAppWidgetManager(context)
        val rev = System.currentTimeMillis()
        for ((widget, cls) in ALL_WIDGETS()) {
            for (id in runCatching { mgr.getGlanceIds(cls) }.getOrDefault(emptyList())) {
                android.util.Log.d("HacerWidget", "refresh ${cls.simpleName} $id rev=$rev")
                runCatching {
                    updateAppWidgetState(context, id) { it[WIDGET_REV] = rev }
                    widget.update(context, id)
                }.onFailure { android.util.Log.e("HacerWidget", "refresh failed", it) }
            }
        }
    }
}

private val PATH = ActionParameters.Key<String>("path")

/**
 * Widget taps go to our own receiver as plain broadcasts, not Glance callbacks: on the emulator a
 * widget whose Glance callback ran never showed its own redraw. The data URI keeps every row's
 * PendingIntent distinct (extras don't).
 */
internal fun tap(context: Context, what: String, path: String = "", title: String = ""): Action =
    androidx.glance.appwidget.action.actionSendBroadcast(
        Intent(context, WidgetTapReceiver::class.java)
            .setData(Uri.parse("hacer-widget://$what/" + Uri.encode(path)))
            .putExtra("what", what).putExtra("path", path).putExtra("title", title),
    )

class WidgetTapReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val what = intent.getStringExtra("what") ?: return
        val path = intent.getStringExtra("path") ?: ""
        val title = intent.getStringExtra("title") ?: ""
        android.util.Log.d("HacerWidget", "tap $what $path")
        when (what) {
            "done", "moveTomorrow" -> if (path.isNotEmpty()) {
                CommandQueue.add(context, what, path)
                WidgetData.markHandled(context, path)
                WidgetData.setLast(context, what, path, title)
            }
            "undo" -> {
                val (type, p, _) = WidgetData.last(context) ?: return
                if (!CommandQueue.removePending(context, type, p)) CommandQueue.add(context, if (type == "done") "reopen" else "today", p)
                WidgetData.unmark(context, p)
                WidgetData.setLast(context, null)
            }
        }
        val pending = goAsync()
        kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Default).launch {
            try { WidgetData.refresh(context) } finally { pending.finish() }
        }
    }
}
private val TITLE = ActionParameters.Key<String>("title")

class TriageWidget : GlanceAppWidget() {
    // Single size (like The One Thing): on the emulator, multi-size widgets stopped redrawing after a tap.
    override val sizeMode = SizeMode.Single
    override val stateDefinition = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            val rev = currentState(WIDGET_REV) // recompose on refresh
            val snap = WidgetData.read(context)
            android.util.Log.d("HacerWidget", "compose TriageWidget rev=$rev handled=${WidgetData.handled(context).size}")
            GlanceTheme {
                val size = LocalSize.current
                if (size.width >= 400.dp && size.height >= 250.dp) TabletLayout(context, snap)
                else PhoneLayout(context, snap, size.height.value)
            }
        }
    }
}

// Explicit (MainActivity) rather than an implicit hacer:// VIEW intent: Android 14+ refuses implicit
// intents in a widget's mutable PendingIntents, which made taps do nothing.
internal fun open(context: Context, uri: String): Action =
    actionStartActivity(Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW).setData(Uri.parse(uri)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))

@Composable
internal fun RoundButton(label: String, action: Action, filled: Boolean) {
    Box(
        GlanceModifier.size(40.dp).cornerRadius(20.dp).background(if (filled) Ink else Rule).clickable(action),
        contentAlignment = Alignment.Center,
    ) { Text(label, style = TextStyle(color = if (filled) Paper else Ink, fontSize = if (label == "+") 22.sp else 16.sp, fontWeight = FontWeight.Bold)) }
}

@Composable
private fun Header(context: Context, title: String, count: Int) {
    Row(GlanceModifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(GlanceModifier.defaultWeight().clickable(open(context, "hacer://open"))) {
            Text(title, style = TextStyle(color = Ink, fontSize = 18.sp, fontWeight = FontWeight.Bold))
            if (count > 0) Text("$count left", style = TextStyle(color = Pencil, fontSize = 12.sp))
        }
        // Mic: quick voice capture. +: type a task.
        RoundButton("🎤", open(context, "hacer://capture?mode=voice"), filled = false)
        Spacer(GlanceModifier.width(8.dp))
        RoundButton("+", open(context, "hacer://capture?mode=text"), filled = true)
    }
}

@Composable
internal fun UndoLine(context: Context) {
    val last = WidgetData.last(context) ?: return
    val (type, _, title) = last
    Row(GlanceModifier.fillMaxWidth().height(30.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text((if (type == "done") "✓ Done: " else "→ Tomorrow: ") + title, maxLines = 1, style = TextStyle(color = Pencil, fontSize = 12.sp), modifier = GlanceModifier.defaultWeight())
        Text("Undo", style = TextStyle(color = Ink, fontSize = 13.sp, fontWeight = FontWeight.Bold), modifier = GlanceModifier.padding(horizontal = 8.dp, vertical = 4.dp).clickable(tap(context, "undo")))
    }
}

@Composable
internal fun TaskLine(context: Context, item: WItem, currentWeek: String = "") {
    val today = Alarms.today()
    val overdueDate = item.due != null && item.due < today
    val overdueWeek = item.due == null && item.week != null && currentWeek.isNotEmpty() && item.week < currentWeek
    val overdue = overdueDate || overdueWeek
    val weekTag = when {
        item.due != null || item.week == null -> null
        overdueWeek -> "last week"
        currentWeek.isEmpty() || item.week == currentWeek -> "this week"
        else -> item.week
    }
    val meta = listOfNotNull(
        if (overdueDate) "overdue" else null,
        weekTag,
        item.time,
        "${item.minutes}m",
        item.project.takeIf { it.isNotEmpty() && it != "Inbox" },
    ).joinToString(" · ")
    Row(GlanceModifier.fillMaxWidth().height(48.dp), verticalAlignment = Alignment.CenterVertically) {
        // Tick: complete.
        Box(
            GlanceModifier.size(40.dp).clickable(tap(context, "done", item.path, item.title)),
            contentAlignment = Alignment.Center,
        ) {
            Box(GlanceModifier.size(20.dp).cornerRadius(5.dp).background(if (item.quick) Highlight else Ink), contentAlignment = Alignment.Center) {
                Box(GlanceModifier.size(16.dp).cornerRadius(4.dp).background(if (item.quick) Highlight else Card)) {}
            }
        }
        // Title: open the task.
        Column(GlanceModifier.defaultWeight().clickable(open(context, if (item.path.isNotEmpty()) "hacer://task?path=" + Uri.encode(item.path) else "hacer://open"))) {
            Text(item.title, maxLines = 1, style = TextStyle(color = Ink, fontSize = 14.sp, fontWeight = FontWeight.Medium))
            Text(meta, maxLines = 1, style = TextStyle(color = if (overdue) Red else if (item.quick) HighlightInk else Pencil, fontSize = 11.sp))
        }
        // Push to tomorrow.
        if (item.path.isNotEmpty())
            Text(
                "Tmrw",
                style = TextStyle(color = Pencil, fontSize = 12.sp, fontWeight = FontWeight.Medium),
                modifier = GlanceModifier.padding(horizontal = 8.dp, vertical = 12.dp).clickable(tap(context, "moveTomorrow", item.path, item.title)),
            )
    }
}

@Composable
private fun PhoneLayout(context: Context, snap: WSnap, height: Float) {
    val (title, list) = WidgetData.visible(context, snap)
    // Header ≈ 52dp, padding 24dp, undo line 30dp, rows 48dp each. Glance containers hold at most
    // 10 children, so rows live in their own column (max 6) and the outer column stays small.
    Column(GlanceModifier.fillMaxSize().background(Paper).cornerRadius(20.dp).padding(12.dp)) {
        Header(context, title, if (title == "Today") list.size else 0)
        UndoLine(context)
        if (list.isEmpty()) {
            Text("Nothing waiting. Tap + to add.", style = TextStyle(color = Pencil, fontSize = 14.sp), modifier = GlanceModifier.padding(top = 8.dp))
        } else {
            // Scrolls when the widget is smaller than the list.
            LazyColumn(GlanceModifier.fillMaxWidth()) {
                items(list.take(30)) { TaskLine(context, it, snap.currentWeek) }
            }
        }
    }
}

@Composable
private fun TabletLayout(context: Context, snap: WSnap) {
    val (title, list) = WidgetData.visible(context, snap)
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
            Header(context, title, if (title == "Today") list.size else 0)
            UndoLine(context)
            LazyColumn {
                items(list.take(30)) { TaskLine(context, it, snap.currentWeek) }
            }
        }
    }
}

class WidgetDone : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val path = parameters[PATH] ?: return
        if (path.isEmpty()) return
        CommandQueue.add(context, "done", path)
        WidgetData.markHandled(context, path)
        WidgetData.setLast(context, "done", path, parameters[TITLE] ?: "")
        WidgetData.refreshSoon(context)
    }
}

class WidgetTomorrow : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val path = parameters[PATH] ?: return
        android.util.Log.d("HacerWidget", "action moveTomorrow $path from $glanceId")
        CommandQueue.add(context, "moveTomorrow", path)
        WidgetData.markHandled(context, path)
        WidgetData.setLast(context, "moveTomorrow", path, parameters[TITLE] ?: "")
        WidgetData.refreshSoon(context)
    }
}

class WidgetUndo : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val (type, path, _) = WidgetData.last(context) ?: return
        // Still queued: just drop it. Already applied by the app: queue the opposite.
        if (!CommandQueue.removePending(context, type, path)) CommandQueue.add(context, if (type == "done") "reopen" else "today", path)
        WidgetData.unmark(context, path)
        WidgetData.setLast(context, null)
        WidgetData.refreshSoon(context)
    }
}

class TriageWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TriageWidget()
}

/** Every widget kind, for refresh and hasWidgets. */
fun ALL_WIDGETS(): List<Pair<GlanceAppWidget, Class<out GlanceAppWidget>>> = listOf(
    TriageWidget() to TriageWidget::class.java,
    OneThingWidget() to OneThingWidget::class.java,
    TaskListWidget() to TaskListWidget::class.java,
    ProgressWidget() to ProgressWidget::class.java,
    QuickAddWidget() to QuickAddWidget::class.java,
    RambleWidget() to RambleWidget::class.java,
)

/** Used by the plugin: is any widget placed? (Skip work when not.) */
suspend fun hasWidgets(context: Context): Boolean {
    val m = GlanceAppWidgetManager(context)
    return ALL_WIDGETS().any { (_, cls) -> runCatching { m.getGlanceIds(cls).isNotEmpty() }.getOrDefault(false) }
}

/** Redraws every widget, outside any widget's own tap handling (see WidgetData.refreshSoon). */
class WidgetRefreshReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: android.content.Intent) {
        val pending = goAsync()
        kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Default).launch {
            try {
                kotlinx.coroutines.delay(150)
                WidgetData.refresh(context)
            } finally {
                pending.finish()
            }
        }
    }
}
