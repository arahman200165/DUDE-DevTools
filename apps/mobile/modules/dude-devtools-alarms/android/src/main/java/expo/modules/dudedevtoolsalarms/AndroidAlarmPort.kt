package expo.modules.dudedevtoolsalarms

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri

/**
 * AlarmManager for the scheduler. One alarm per reminder id: the PendingIntent is told apart by its DATA (`dude-devtools-reminder://alarm/<encoded id>`, never extras, which a PendingIntent ignores when comparing),
 * explicit to the non-exported [ReminderAlarmReceiver] and immutable. The id is a reminder id (`rem:<item>:<kind>:<offset>`), never a title. `setExactAndAllowWhileIdle` may throw `SecurityException`; the scheduler
 * catches it and falls back. `setAlarmClock` and `USE_EXACT_ALARM` are not used.
 */
class AndroidAlarmPort(private val context: Context) : AlarmPort {
  private val alarms get() = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

  private fun intent(id: String): Intent = Intent(context, ReminderAlarmReceiver::class.java).setAction(ACTION_FIRE).setData(Uri.parse("dude-devtools-reminder://alarm/${Uri.encode(id)}"))

  private fun pending(id: String, flags: Int): PendingIntent? = PendingIntent.getBroadcast(context, 0, intent(id), flags or PendingIntent.FLAG_IMMUTABLE)

  override fun setInexact(id: String, atMs: Long) { alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs, pending(id, PendingIntent.FLAG_UPDATE_CURRENT)!!) }

  override fun setExact(id: String, atMs: Long) { alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs, pending(id, PendingIntent.FLAG_UPDATE_CURRENT)!!) }

  override fun cancel(id: String) { pending(id, PendingIntent.FLAG_NO_CREATE)?.let { alarms.cancel(it); it.cancel() } }

  /** `canScheduleExactAlarms()` is SDK 31 and later; the caller guards the call (minSdk is 29). */
  fun canScheduleExact(): Boolean = android.os.Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()

  companion object { const val ACTION_FIRE = "expo.modules.dudedevtoolsalarms.action.REMINDER_FIRE" }
}
