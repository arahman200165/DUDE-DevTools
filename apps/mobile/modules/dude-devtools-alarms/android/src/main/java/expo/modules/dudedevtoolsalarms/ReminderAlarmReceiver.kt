package expo.modules.dudedevtoolsalarms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * The alarm (PD-260). Declared `exported="false"`: AlarmManager delivers a PendingIntent this app made, and nothing else may send to it. It re-reads local data, re-arms and posts ONE content-free notification replaced by
 * a count ([ReminderSweep]); with POST_NOTIFICATIONS denied it logs one fixed line, counts the refusal locally and does nothing else. No network, no WorkManager, no foreground service, never a crash.
 */
class ReminderAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (intent?.action != AndroidAlarmPort.ACTION_FIRE) return
    ReminderRuntime.sweep(context)
  }
}
