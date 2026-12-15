package app.hacer

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.currentState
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
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import org.json.JSONObject

/*
 * More home-screen widgets (all read the same snapshot and redraw through WIDGET_REV):
 *  - Add task: one tap to type, talk or ramble.
 *  - Task list: everything open, scrollable: Today, Upcoming, Inbox. Tick, Tmrw, open.
 *  - Progress: done today vs planned, hours, streak, today's habits.
 *  - Ramble: talk freely (AI turns it into tasks) or write a private thought.
 */

@Composable
private fun Tile(label: String, sub: String?, action: Action, filled: Boolean, modifier: GlanceModifier) {
    Column(
        modifier.cornerRadius(16.dp).background(if (filled) Ink else Rule).padding(8.dp).clickable(action),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = TextStyle(color = if (filled) Paper else Ink, fontSize = 16.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center))
        if (sub != null) Text(sub, maxLines = 1, style = TextStyle(color = if (filled) Paper else Pencil, fontSize = 11.sp, textAlign = TextAlign.Center))
    }
}

// ---------- Add task (shortcut) ----------

// Responsive sizes (Exact-size widgets didn't recompose after a state change on the CI emulator).
private fun sizes(vararg wh: Pair<Int, Int>) = SizeMode.Responsive(wh.map { DpSize(it.first.dp, it.second.dp) }.toSet())

class QuickAddWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Single
    override val stateDefinition = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            @Suppress("UNUSED_VARIABLE") val rev = currentState(WIDGET_REV)
            GlanceTheme {
                val wide = LocalSize.current.width >= 180.dp
                Row(GlanceModifier.fillMaxSize().background(Paper).cornerRadius(20.dp).padding(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Tile("+ Task", if (wide) "Type it" else null, open(context, "hacer://capture?mode=text"), true, GlanceModifier.defaultWeight().fillMaxHeight())
                    if (wide) {
                        Spacer(GlanceModifier.width(6.dp))
                        Tile("🎤", "Say it", open(context, "hacer://capture?mode=voice"), false, GlanceModifier.defaultWeight().fillMaxHeight())
                    }
                }
            }
        }
    }
}

class QuickAddWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = QuickAddWidget()
}

// ---------- Task list (scrollable) ----------

class TaskListWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Single
    override val stateDefinition = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            @Suppress("UNUSED_VARIABLE") val rev = currentState(WIDGET_REV)
            val snap = WidgetData.read(context)
            val today = Alarms.today()
            val curW = snap.currentWeek
            val skip = WidgetData.handled(context)
            val open = snap.items.filter { it.path.isEmpty() || it.path !in skip }
            val now = open.filter { it.due != null && it.due <= today }.sortedWith(compareBy({ it.due ?: "" }, { it.time ?: "99" }))
            val thisWeek = open.filter { it.due == null && it.week != null && (curW.isEmpty() || it.week <= curW) }.sortedBy { it.week }
            val later = open.filter { (it.due != null && it.due > today) || (it.due == null && it.week != null && curW.isNotEmpty() && it.week > curW) }.sortedBy { it.due ?: it.week ?: "" }
            val inbox = open.filter { it.due == null && it.week == null }
            GlanceTheme {
                Column(GlanceModifier.fillMaxSize().background(Paper).cornerRadius(20.dp).padding(12.dp)) {
                    Row(GlanceModifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("Tasks", style = TextStyle(color = Ink, fontSize = 18.sp, fontWeight = FontWeight.Bold), modifier = GlanceModifier.defaultWeight().clickable(open(context, "hacer://open?view=inbox")))
                        RoundButton("+", open(context, "hacer://capture?mode=text"), filled = true)
                    }
                    UndoLine(context)
                    if (open.isEmpty()) Text("All clear. Tap + to add.", style = TextStyle(color = Pencil, fontSize = 14.sp))
                    LazyColumn {
                        if (now.isNotEmpty()) item { Section("Today · ${now.size}") }
                        items(now.take(40)) { TaskLine(context, it, curW) }
                        if (thisWeek.isNotEmpty()) item { Section("This week · ${thisWeek.size}") }
                        items(thisWeek.take(30)) { TaskLine(context, it, curW) }
                        if (later.isNotEmpty()) item { Section("Upcoming") }
                        items(later.take(30)) { TaskLine(context, it, curW) }
                        if (inbox.isNotEmpty()) item { Section("Inbox") }
                        items(inbox.take(30)) { TaskLine(context, it, curW) }
                    }
                }
            }
        }
    }
}

@Composable
private fun Section(label: String) {
    Text(label.uppercase(), style = TextStyle(color = Pencil, fontSize = 11.sp, fontWeight = FontWeight.Bold), modifier = GlanceModifier.padding(top = 8.dp, bottom = 2.dp))
}

class TaskListWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TaskListWidget()
}

// ---------- Progress ----------

class ProgressWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Single
    override val stateDefinition = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            @Suppress("UNUSED_VARIABLE") val rev = currentState(WIDGET_REV)
            val st = runCatching { JSONObject(WidgetData.raw(context) ?: "{}").optJSONObject("stats") }.getOrNull() ?: JSONObject()
            // Ticks made on a widget count straight away, before the app has applied them.
            val pendingDone = CommandQueue.pendingTypes(context).count { it == "done" }
            val done = st.optInt("doneToday") + pendingDone
            val planned = maxOf(st.optInt("planned"), done)
            val hours = (st.optInt("minutesDone") / 6) / 10.0
            val streak = st.optInt("streak")
            val habits = st.optJSONArray("habits")
            val size = LocalSize.current
            GlanceTheme {
                Column(GlanceModifier.fillMaxSize().background(Paper).cornerRadius(20.dp).padding(12.dp).clickable(open(context, "hacer://open?view=review"))) {
                    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(GlanceModifier.defaultWeight()) {
                            Text(if (planned > 0) "$done of $planned" else "$done done", style = TextStyle(color = Ink, fontSize = 26.sp, fontWeight = FontWeight.Bold))
                            Text(if (planned > 0 && done >= planned) "Today’s list is clear 🎉" else "done today", style = TextStyle(color = Pencil, fontSize = 12.sp))
                        }
                        if (streak > 0) Text("🔥 $streak", style = TextStyle(color = Ink, fontSize = 18.sp, fontWeight = FontWeight.Bold))
                    }
                    Spacer(GlanceModifier.height(8.dp))
                    // Progress bar: a filled box inside a track, sized by the share done.
                    val track = (size.width.value - 24).coerceAtLeast(40f)
                    val fill = if (planned > 0) track * done / planned else 0f
                    Box(GlanceModifier.fillMaxWidth().height(10.dp).cornerRadius(5.dp).background(Rule)) {
                        if (fill > 0) Box(GlanceModifier.width(fill.dp).height(10.dp).cornerRadius(5.dp).background(Highlight)) {}
                    }
                    Spacer(GlanceModifier.height(6.dp))
                    Text("${hours}h done · ${(st.optInt("minutesLeft") / 6) / 10.0}h left · ${st.optInt("inbox")} in Inbox", maxLines = 1, style = TextStyle(color = Pencil, fontSize = 12.sp))
                    if (habits != null && habits.length() > 0 && size.height >= 150.dp) {
                        Spacer(GlanceModifier.height(8.dp))
                        Row(GlanceModifier.fillMaxWidth()) {
                            for (i in 0 until minOf(habits.length(), 5)) { // Glance rows hold at most 10 children
                                val h = habits.getJSONObject(i)
                                Box(GlanceModifier.size(36.dp).cornerRadius(18.dp).background(if (h.optBoolean("done")) Highlight else Rule), contentAlignment = Alignment.Center) {
                                    Text(h.optString("icon"), style = TextStyle(fontSize = 16.sp))
                                }
                                Spacer(GlanceModifier.width(6.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

class ProgressWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = ProgressWidget()
}

// ---------- Ramble ----------

class RambleWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Single
    override val stateDefinition = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            @Suppress("UNUSED_VARIABLE") val rev = currentState(WIDGET_REV)
            val tall = LocalSize.current.height >= 110.dp
            GlanceTheme {
                Column(GlanceModifier.fillMaxSize().background(Paper).cornerRadius(20.dp).padding(8.dp)) {
                    if (tall) Text("Brain dump", style = TextStyle(color = Ink, fontSize = 15.sp, fontWeight = FontWeight.Bold), modifier = GlanceModifier.padding(start = 4.dp, bottom = 6.dp))
                    Row(GlanceModifier.fillMaxWidth().defaultWeight()) {
                        Tile("🎙 Ramble", "AI sorts it", open(context, "hacer://capture?mode=ramble"), true, GlanceModifier.defaultWeight().fillMaxHeight())
                        Spacer(GlanceModifier.width(6.dp))
                        Tile("✎ Thought", "Private note", open(context, "hacer://capture?mode=thought"), false, GlanceModifier.defaultWeight().fillMaxHeight())
                    }
                }
            }
        }
    }
}

class RambleWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = RambleWidget()
}
