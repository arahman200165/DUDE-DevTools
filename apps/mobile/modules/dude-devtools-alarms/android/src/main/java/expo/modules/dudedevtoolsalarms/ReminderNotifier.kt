package expo.modules.dudedevtoolsalarms

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build

/**
 * The ONE reminder notification (PD-260, spike 1004): content-free (the fixed title `DUDE-DevTools` and a sentence with a count, never a title, text or property), REPLACED by a count (one fixed notification id), visibility
 * `PRIVATE` with a generic public version (a lock screen shows only the app name), a channel of default importance, and a content intent that deep-links by ID or path only through the non-exported
 * [ReminderOpenActivity] after the link passes [NotifyDeepLink.isValid]. Reading the permission is not asking for it: the app asks in context from its settings screen.
 */
class ReminderNotifier(private val context: Context) : NotificationPort {
  private val manager get() = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  override fun notificationsAllowed(): Boolean {
    if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
    if (!manager.areNotificationsEnabled()) return false
    val channel = if (Build.VERSION.SDK_INT >= 26) manager.getNotificationChannel(CHANNEL_ID) else null
    return channel == null || channel.importance != NotificationManager.IMPORTANCE_NONE
  }

  override fun post(notification: ReminderNotification) {
    if (!NotifyDeepLink.isValid(notification.deepLink)) return
    ensureChannel()
    val open = Intent(context, ReminderOpenActivity::class.java).setData(Uri.parse("$OPEN_SCHEME://open${notification.deepLink}"))
    val content = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val publicVersion = Notification.Builder(context, CHANNEL_ID).setSmallIcon(R.drawable.ic_stat_reminder).setContentTitle(notification.publicText).build()
    val built = Notification.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_reminder)
      .setContentTitle(notification.title)
      .setContentText(notification.text)
      .setNumber(notification.count)
      .setCategory(Notification.CATEGORY_REMINDER)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setPublicVersion(publicVersion)
      .setContentIntent(content)
      .setAutoCancel(true)
      .build()
    manager.notify(NOTIFICATION_ID, built)
  }

  override fun clear() { manager.cancel(NOTIFICATION_ID) }

  private fun ensureChannel() {
    val channel = NotificationChannel(CHANNEL_ID, context.getString(R.string.reminder_channel_name), NotificationManager.IMPORTANCE_DEFAULT)
    channel.description = context.getString(R.string.reminder_channel_description)
    channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    manager.createNotificationChannel(channel)
  }

  companion object {
    const val CHANNEL_ID = "reminders"
    const val NOTIFICATION_ID = 1040
    const val OPEN_SCHEME = "dude-devtools-reminder"
  }
}
