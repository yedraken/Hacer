package app.hacer

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Text captured by native code (catchphrase, quick-capture notification) waits here, in a private
 * SharedPreferences file, until the web app sweeps it into triage and writes the .md file (spec §9).
 */
object CaptureQueue {
    private const val PREFS = "smarttriage_captures"
    private const val KEY = "queue"

    /** Set by the plugin while the app is running, so new captures are swept at once. */
    @Volatile
    var listener: (() -> Unit)? = null

    @JvmStatic
    @Synchronized
    fun add(context: Context, text: String, source: String) {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val q = runCatching { JSONArray(p.getString(KEY, "[]")) }.getOrDefault(JSONArray())
        q.put(JSONObject().put("text", text).put("source", source))
        p.edit().putString(KEY, q.toString()).apply()
        val l = listener
        if (l != null) l.invoke() else SyncScheduler.triggerSoon(context)
    }

    @JvmStatic
    @Synchronized
    fun drain(context: Context): JSONArray {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val q = runCatching { JSONArray(p.getString(KEY, "[]")) }.getOrDefault(JSONArray())
        p.edit().putString(KEY, "[]").apply()
        return q
    }
}
