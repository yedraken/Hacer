package app.hacer

import android.content.Context
import androidx.glance.appwidget.updateAll
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import kotlinx.coroutines.runBlocking
import java.util.concurrent.TimeUnit

/**
 * Periodic & expedited background work via Android WorkManager.
 * Keeps home-screen Glance widgets fresh across midnight/week rollovers, re-arms alarms/digests,
 * and signals the web runtime to flush queued widget/notification actions and sync with the cloud
 * whenever the process is active on the allowed network (Wi-Fi only if configured).
 */
class BackgroundSyncWorker(appContext: Context, params: WorkerParameters) : Worker(appContext, params) {
    override fun doWork(): Result {
        val ctx = applicationContext
        runCatching {
            Alarms.armReminders(ctx)
            Alarms.armDigests(ctx)
        }
        runCatching {
            runBlocking {
                TriageWidget().updateAll(ctx)
                OneThingWidget().updateAll(ctx)
                TaskListWidget().updateAll(ctx)
                ProgressWidget().updateAll(ctx)
                RambleWidget().updateAll(ctx)
            }
        }
        runCatching { SyncScheduler.listener?.invoke() }
        return Result.success()
    }
}

object SyncScheduler {
    private const val PREFS = "hacer_bg_sync"
    private const val WORK_PERIODIC = "hacer_periodic_sync"
    private const val WORK_ONCE = "hacer_expedited_sync"

    @Volatile
    var listener: (() -> Unit)? = null

    fun schedule(context: Context, intervalMinutes: Int, wifiOnly: Boolean) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs.edit()
            .putInt("intervalMinutes", intervalMinutes)
            .putBoolean("wifiOnly", wifiOnly)
            .apply()

        val wm = WorkManager.getInstance(context)
        if (intervalMinutes <= 0) {
            wm.cancelUniqueWork(WORK_PERIODIC)
            return
        }
        val clamped = intervalMinutes.coerceAtLeast(15).toLong()
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(if (wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
            .build()
        val req = PeriodicWorkRequestBuilder<BackgroundSyncWorker>(clamped, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        wm.enqueueUniquePeriodicWork(WORK_PERIODIC, ExistingPeriodicWorkPolicy.UPDATE, req)
    }

    fun triggerSoon(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val wifiOnly = prefs.getBoolean("wifiOnly", false)
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(if (wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
            .build()
        val req = OneTimeWorkRequestBuilder<BackgroundSyncWorker>()
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(WORK_ONCE, ExistingWorkPolicy.KEEP, req)
    }

    fun rearmFromPrefs(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val mins = prefs.getInt("intervalMinutes", 30)
        val wifiOnly = prefs.getBoolean("wifiOnly", false)
        if (mins > 0) schedule(context, mins, wifiOnly)
    }
}
