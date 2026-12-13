package top.dudetools.spike.alarms

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri

object Scheduler {
    const val ACTION = "top.dudetools.spike.alarms.ALARM"

    private fun pi(ctx: Context, id: String, flags: Int): PendingIntent? {
        val intent = Intent(ACTION, Uri.parse("reminder://$id")).setClassName(ctx, AlarmReceiver::class.java.name).putExtra("id", id)
        return PendingIntent.getBroadcast(ctx, 0, intent, flags or PendingIntent.FLAG_IMMUTABLE)
    }

    fun alarmManager(ctx: Context): AlarmManager = ctx.getSystemService(AlarmManager::class.java)

    /** auto = exact when canScheduleExactAlarms() else inexact (the PD-260 default is inexact unless the owner granted exact). */
    fun schedule(ctx: Context, r: Reminder, defaultMode: String, reason: String): String {
        val am = alarmManager(ctx)
        val mode = r.mode ?: defaultMode
        val canExact = am.canScheduleExactAlarms()
        val p = pi(ctx, r.id, PendingIntent.FLAG_UPDATE_CURRENT)!!
        val used: String = try {
            when (mode) {
                "exact-force" -> { am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, r.dueAt, p); "setExactAndAllowWhileIdle(forced)" }
                "exact" -> if (canExact) { am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, r.dueAt, p); "setExactAndAllowWhileIdle" } else { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, r.dueAt, p); "setAndAllowWhileIdle(fallback: exact not allowed)" }
                "clock" -> { am.setAlarmClock(AlarmManager.AlarmClockInfo(r.dueAt, Notifier.deepLink(ctx, listOf(r.id))), p); "setAlarmClock" }
                "plain" -> { am.set(AlarmManager.RTC_WAKEUP, r.dueAt, p); "set (plain, not allow-while-idle)" }
                "inexact" -> { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, r.dueAt, p); "setAndAllowWhileIdle" }
                else -> if (canExact) { am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, r.dueAt, p); "setExactAndAllowWhileIdle(auto)" } else { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, r.dueAt, p); "setAndAllowWhileIdle(auto)" }
            }
        } catch (e: SecurityException) {
            "SecurityException: ${e.message?.take(120)}"
        }
        Events.log(ctx, "SCHEDULE($reason) id=${r.id} mode=$mode canScheduleExactAlarms=$canExact -> $used due=${Events.stamp(r.dueAt)} in=${(r.dueAt - Events.now()) / 1000}s")
        return used
    }

    /** Re-read the local data and (re)schedule every future, not-yet-fired reminder. Overdue-and-unfired reminders are surfaced immediately. No network. */
    fun rescheduleAll(ctx: Context, reason: String, defaultMode: String = Prefs.mode(ctx)): Pair<Int, List<String>> {
        val list = Store.load(ctx)
        val fired = Store.firedAt(ctx)
        val now = Events.now()
        var n = 0
        val overdue = mutableListOf<String>()
        for (r in list) {
            if (r.id in fired) continue
            if (r.dueAt <= now) { overdue.add(r.id); continue }
            schedule(ctx, r, defaultMode, reason); n++
        }
        Events.log(ctx, "RESCHEDULE($reason) reminders=${list.size} scheduled=$n overdueUnfired=${overdue.size}")
        return n to overdue
    }

    fun cancelAll(ctx: Context) {
        for (r in Store.load(ctx)) pi(ctx, r.id, PendingIntent.FLAG_NO_CREATE)?.let { alarmManager(ctx).cancel(it) }
    }
}

object Prefs {
    fun mode(ctx: Context): String = ctx.getSharedPreferences("p", Context.MODE_PRIVATE).getString("mode", "auto")!!
    fun setMode(ctx: Context, m: String) = ctx.getSharedPreferences("p", Context.MODE_PRIVATE).edit().putString("mode", m).apply()
}
