package app.smarttriage

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.IBinder

/**
 * Persistent quick-capture notification (spec §9). Its "Add task" action has an inline text field
 * (RemoteInput): type, press Enter, done. No app window opens. The text goes into CaptureQueue and
 * the web app turns it into a task file on its next sweep.
 */
class QuickCaptureService : Service() {

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val n = build(this, intent?.getStringExtra(EXTRA_LAST))
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(ID, n)
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ID = 42
        const val CHANNEL = "quick_capture"
        const val KEY_TEXT = "task_text"
        const val EXTRA_LAST = "last"
        const val ACTION_ADD = "app.smarttriage.QUICK_ADD"

        fun start(context: Context) {
            val i = Intent(context, QuickCaptureService::class.java)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i) else context.startService(i)
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, QuickCaptureService::class.java))
        }

        fun build(context: Context, last: String?): Notification {
            val nm = context.getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(NotificationChannel(CHANNEL, "Quick capture", NotificationManager.IMPORTANCE_LOW).apply {
                    setShowBadge(false)
                })
            }
            val remoteInput = RemoteInput.Builder(KEY_TEXT).setLabel("Create a budget due tomorrow #finance").build()
            // RemoteInput needs a mutable PendingIntent so the system can add the typed text.
            val addIntent = PendingIntent.getBroadcast(
                context, 0,
                Intent(context, QuickCaptureReceiver::class.java).setAction(ACTION_ADD),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
            )
            val add = Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_tile_mic), "Add task", addIntent)
                .addRemoteInput(remoteInput)
                .setAllowGeneratedReplies(false)
                .build()
            val voice = Notification.Action.Builder(
                Icon.createWithResource(context, R.drawable.ic_tile_mic), "Speak",
                PendingIntent.getActivity(
                    context, 2,
                    Intent(Intent.ACTION_VIEW, Uri.parse("smarttriage://capture?mode=voice")).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            ).build()
            return Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_tile_mic)
                .setContentTitle(if (last != null) "Added: $last" else "Quick capture")
                .setContentText("Tap “Add task” to type a task")
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .addAction(add)
                .addAction(voice)
                .build()
        }
    }
}

/** Receives the inline reply, queues it, and refreshes the notification (which also clears its spinner). */
class QuickCaptureReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(QuickCaptureService.KEY_TEXT)?.toString()?.trim()
        if (!text.isNullOrEmpty()) CaptureQueue.add(context, text, "typed")
        context.getSystemService(NotificationManager::class.java)
            .notify(QuickCaptureService.ID, QuickCaptureService.build(context, text?.takeIf { it.isNotEmpty() }))
    }
}
