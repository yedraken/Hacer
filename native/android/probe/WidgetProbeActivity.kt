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
        val today = Alarms.today()
        WidgetData.save(
            this,
            """{"today":"$today","focusLimit":3,"top":[],"actionable":[],
              "items":[{"path":"/Inbox/Call Ana.md","title":"Call Ana about the venue","minutes":15,"project":"Inbox","quick":true,"due":"$today","time":"10:00"},
                       {"path":"/Projects/Work/Report.md","title":"Write the quarterly report","minutes":60,"project":"Work","quick":false,"due":"$today","time":null},
                       {"path":"/Inbox/Milk.md","title":"Buy milk","minutes":5,"project":"Inbox","quick":true,"due":null,"time":null}],
              "projects":[{"name":"Work","open":4,"flow":"parallel"}],
              "oneThing":[{"path":"/Inbox/Call Ana.md","title":"Call Ana about the venue","minutes":15,"time":"10:00"}]}""",
        )
        host = AppWidgetHost(this, 4711)
        host.startListening()
        val mgr = AppWidgetManager.getInstance(this)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        setContentView(ScrollView(this).apply { addView(root) })
        val mine = mgr.installedProviders.filter { it.provider.packageName == packageName }
        Log.i("HacerProbe", "providers: " + mine.joinToString { it.provider.className })
        for (cls in listOf(TriageWidgetReceiver::class.java, OneThingWidgetReceiver::class.java)) {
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
                putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 260)
                putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, 320)
                putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 260)
            }
            mgr.updateAppWidgetOptions(id, opts)
            root.addView(view, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (300 * resources.displayMetrics.density).toInt()))
        }
        CoroutineScope(Dispatchers.Default).launch {
            runCatching { WidgetData.refresh(this@WidgetProbeActivity) }.onFailure { Log.e("HacerProbe", "refresh failed", it) }
            Log.i("HacerProbe", "refresh done")
            // Then change the data while the widget session is still running: it must redraw.
            kotlinx.coroutines.delay(8_000)
            val raw = WidgetData.raw(this@WidgetProbeActivity) ?: ""
            WidgetData.save(this@WidgetProbeActivity, raw.replace("Buy milk", "Updated by probe"))
            WidgetData.refresh(this@WidgetProbeActivity)
            Log.i("HacerProbe", "second refresh done")
        }
    }

    override fun onDestroy() {
        host.stopListening()
        super.onDestroy()
    }
}
