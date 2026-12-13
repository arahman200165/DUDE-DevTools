package top.dudetools.spike.alarms

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri

/** Content-free notification: a count and a deep link by ID. The reminder title is never read here. */
object Notifier {
    const val CHANNEL = "reminders"
    const val NOTIF_ID = 4242

    fun canPost(ctx: Context): Boolean =
        ctx.getSystemService(NotificationManager::class.java).areNotificationsEnabled()

    fun ensureChannel(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val ch = NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_DEFAULT)
        ch.description = "Content-free reminder alerts"
        ch.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        nm.createNotificationChannel(ch)
    }

    fun deepLink(ctx: Context, ids: List<String>): PendingIntent {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("dudetools-reminder://open?ids=" + ids.joinToString(",")))
            .setClassName(ctx, MainActivity::class.java.name)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(ctx, 1, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** @return true when posted, false when notifications are off (the in-app overdue state is then the only signal). */
    fun notifyDue(ctx: Context, ids: List<String>): Boolean {
        if (ids.isEmpty()) return false
        ensureChannel(ctx)
        val granted = ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (!granted || !canPost(ctx)) {
            Events.log(ctx, "NOTIFY skipped: POST_NOTIFICATIONS granted=$granted areNotificationsEnabled=${canPost(ctx)} count=${ids.size} (in-app overdue state only)")
            return false
        }
        val text = if (ids.size == 1) "1 reminder is due" else "${ids.size} reminders are due"
        val publicVersion = Notification.Builder(ctx, CHANNEL).setSmallIcon(android.R.drawable.ic_popup_reminder).setContentTitle("Reminders").build()
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle("DUDE-DevTools")
            .setContentText(text)
            .setNumber(ids.size)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(deepLink(ctx, ids))
            .build()
        ctx.getSystemService(NotificationManager::class.java).notify(NOTIF_ID, n)
        Events.log(ctx, "NOTIFY posted: \"$text\" ids=${ids.joinToString(",")}")
        return true
    }

    fun cancel(ctx: Context) = ctx.getSystemService(NotificationManager::class.java).cancel(NOTIF_ID)
}
