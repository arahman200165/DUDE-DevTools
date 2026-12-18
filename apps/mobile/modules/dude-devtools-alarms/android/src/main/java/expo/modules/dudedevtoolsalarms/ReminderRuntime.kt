package expo.modules.dudedevtoolsalarms

import android.content.Context
import java.time.ZoneId

/** Builds the production [ReminderSweep] and runs it; the one entry point of the alarm and boot receivers and of the module. Never throws: a receiver must not crash. */
object ReminderRuntime {
  private const val TAG = "DudeReminders"

  fun state(context: Context): ReminderState = ReminderState(PrefsStore(context))

  fun scheduler(context: Context): AlarmScheduler {
    val port = AndroidAlarmPort(context)
    return AlarmScheduler(port, android.os.Build.VERSION.SDK_INT, port::canScheduleExact)
  }

  fun sweep(context: Context): SweepResult? = try {
    val result = ReminderSweep(SqliteReplicaSource(context), state(context), scheduler(context), ReminderNotifier(context), System::currentTimeMillis, ZoneId::systemDefault).run()
    // Fixed strings only: a log line never carries a title, an id or a count of anything but this refusal.
    if (result.denied) android.util.Log.i(TAG, "NOTIFY skipped: POST_NOTIFICATIONS not granted")
    result
  } catch (_: Throwable) {
    android.util.Log.w(TAG, "sweep failed")
    null
  }
}
