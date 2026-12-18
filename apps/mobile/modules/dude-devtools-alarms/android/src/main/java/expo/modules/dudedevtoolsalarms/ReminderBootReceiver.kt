package expo.modules.dudedevtoolsalarms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Restores the alarms (PD-260, spike 1004). Declared `exported="false"` (the system's own broadcasts still reach it) with BOOT_COMPLETED only, never LOCKED_BOOT_COMPLETED, plus MY_PACKAGE_REPLACED, TIME_SET,
 * TIMEZONE_CHANGED and the exact-alarm permission-state broadcast. It runs the same [ReminderSweep] as the alarm: local data only, no network, idempotent (the system also delivers the boot broadcasts on the first
 * launch after an install and after a force-stop), and one content-free notification for reminders that came due while the device was off.
 */
class ReminderBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (intent?.action !in ACTIONS) return
    ReminderRuntime.sweep(context)
  }

  companion object {
    val ACTIONS = setOf(
      Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED,
      "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED",
    )
  }
}
