package app.hacer

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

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
        q.put(JSONObject().put("id", UUID.randomUUID().toString()).put("text", text).put("source", source))
        p.edit().putString(KEY, q.toString()).apply()
        val l = listener
        if (l != null) l.invoke() else SyncScheduler.triggerSoon(context)
    }

    // A reply stays here until IndexedDB has committed it. Upgrade older entries in place.
    @Synchronized
    fun pending(context: Context): JSONArray {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val q = JSONArray(p.getString(KEY, "[]"))
        var changed = false
        for (i in 0 until q.length()) {
            val item = q.getJSONObject(i)
            if (item.optString("id").isEmpty()) {
                item.put("id", UUID.randomUUID().toString())
                changed = true
            }
        }
        if (changed) check(p.edit().putString(KEY, q.toString()).commit())
        return q
    }

    @Synchronized
    fun acknowledge(context: Context, id: String) {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        // Re-read under the same lock as add, preserving replies received during the save.
        val q = JSONArray(p.getString(KEY, "[]"))
        check(q.optJSONObject(0)?.optString("id") == id)
        q.remove(0)
        check(p.edit().putString(KEY, q.toString()).commit())
    }
}
