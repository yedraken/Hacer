package app.hacer

import android.app.Activity
import android.appwidget.AppWidgetHost
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.os.Bundle
import android.util.Log
import android.widget.LinearLayout
import android.widget.ScrollView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * CI only (never in release builds): hosts both widgets inside an activity on an emulator, so the
 * build can check they really render. Logs under "HacerProbe"; failures show in logcat as
 * AppWidgetHostView / Glance errors, and on screen as "Can't load widget".
 */
class WidgetProbeActivity : Activity() {
    private lateinit var host: AppWidgetHost

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (timers(intent.getIntExtra("set", 1))) return finish()
        if (intent.getIntExtra("set", 1) == 5) {
            // Use the real notification's pending intent, including after a reply.
            val notification = QuickCaptureService.build(this, intent.getStringExtra("last"))
            check(notification.actions.any { action ->
                action.remoteInputs?.any { it.resultKey == QuickCaptureService.KEY_TEXT } == true
            })
            check(notification.actions.any { it.title.toString() == "Speak" })
            val tap = checkNotNull(notification.contentIntent)
            window.decorView.post {
                Log.i("HacerProbe", "quick-capture tap last=${intent.getStringExtra("last")}")
                tap.send()
                finish()
            }
            return
        }
        val today = Alarms.today()
        WidgetData.save(
            this,
            """{"today":"$today","focusLimit":3,"top":[],"actionable":[],
              "items":[{"path":"/Inbox/Call Ana.md","title":"Call Ana about the venue","minutes":15,"project":"Inbox","quick":true,"due":"$today","time":"10:00"},
                       {"path":"/Projects/Work/Report.md","title":"Write the quarterly report","minutes":60,"project":"Work","quick":false,"due":"$today","time":null},
                       {"path":"/Inbox/Milk.md","title":"Buy milk","minutes":5,"project":"Inbox","quick":true,"due":null,"time":null}],
              "projects":[{"name":"Work","open":4,"flow":"parallel"}],
              "stats":{"doneToday":2,"planned":5,"minutesDone":75,"minutesLeft":90,"streak":4,"inbox":3,"habits":[{"icon":"💧","name":"Water","done":true},{"icon":"🏃","name":"Run","done":false}]},
              "oneThing":[{"path":"/Inbox/Call Ana.md","title":"Call Ana about the venue","minutes":15,"time":"10:00"}]}""",
        )
        host = AppWidgetHost(this, 4711)
        host.startListening()
        val mgr = AppWidgetManager.getInstance(this)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        setContentView(ScrollView(this).apply { addView(root) })
        val mine = mgr.installedProviders.filter { it.provider.packageName == packageName }
        Log.i("HacerProbe", "providers: " + mine.joinToString { it.provider.className })
        val set = intent.getIntExtra("set", 1)
        val kinds: List<Pair<Class<*>, Int>> =
            if (set == 1) listOf(TriageWidgetReceiver::class.java to 300, OneThingWidgetReceiver::class.java to 300)
            else listOf(QuickAddWidgetReceiver::class.java to 80, TaskListWidgetReceiver::class.java to 300, ProgressWidgetReceiver::class.java to 170, RambleWidgetReceiver::class.java to 120)
        for ((cls, heightDp) in kinds) {
            val cn = ComponentName(this, cls)
            val info = mine.find { it.provider == cn }
            if (info == null) {
                Log.e("HacerProbe", "MISSING provider ${cls.simpleName}")
                continue
            }
            val id = host.allocateAppWidgetId()
            val bound = mgr.bindAppWidgetIdIfAllowed(id, cn)
            Log.i("HacerProbe", "bound ${cls.simpleName} id=$id ok=$bound")
            val view = host.createView(this, id, info)
            val opts = Bundle().apply {
                putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 320)
                putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, heightDp - 20)
                putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, 320)
                putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, heightDp - 20)
            }
            mgr.updateAppWidgetOptions(id, opts)
            root.addView(view, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (heightDp * resources.displayMetrics.density).toInt()))
        }
        if (set != 1) {
            CoroutineScope(Dispatchers.Default).launch { WidgetData.refresh(this@WidgetProbeActivity) }
            return
        }
        CoroutineScope(Dispatchers.Default).launch {
            runCatching { WidgetData.refresh(this@WidgetProbeActivity) }.onFailure { Log.e("HacerProbe", "refresh failed", it) }
            Log.i("HacerProbe", "refresh done")
            // Then change the data while the widget session is still running: it must redraw.
            kotlinx.coroutines.delay(8_000)
            val raw = WidgetData.raw(this@WidgetProbeActivity) ?: ""
            WidgetData.save(this@WidgetProbeActivity, raw.replace("Write the quarterly report", "Updated by probe"))
            WidgetData.refresh(this@WidgetProbeActivity)
            Log.i("HacerProbe", "second refresh done")
        }
    }

    /** Timers: 3 = one running (ends in 30 s) and one that starts itself in 20 s for 40 s; 4 = "+10 min" on the first. */
    private fun timers(set: Int): Boolean {
        val now = System.currentTimeMillis()
        if (set == 3) Timers.save(
            this,
            org.json.JSONArray(
                """[{"ref":"timer:roast@1","path":"/Inbox/Roast.md","title":"Probe roast","start":${now - 1000},"end":${now + 30_000}},
                   {"ref":"timer:rice@2","path":"/Inbox/Rice.md","title":"Probe rice","start":${now + 20_000},"end":${now + 60_000}}]""",
            ),
            false, false,
        )
        if (set == 4) Timers.handle(this, "more", "timer:roast@1")
        return set == 3 || set == 4
    }

    override fun onDestroy() {
        if (::host.isInitialized) host.stopListening()
        super.onDestroy()
    }
}
