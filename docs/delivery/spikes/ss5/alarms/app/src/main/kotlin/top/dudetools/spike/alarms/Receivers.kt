package top.dudetools.spike.alarms

import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.UserManager
import java.io.File

class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val id = intent.getStringExtra("id") ?: "?"
        val now = Events.now()
        val r = Store.load(ctx).firstOrNull { it.id == id }
        val lateMs = if (r != null) now - r.dueAt else Long.MIN_VALUE
        Events.log(ctx, "FIRE id=$id now=${Events.stamp(now)} due=${r?.let { Events.stamp(it.dueAt) }} lateMs=$lateMs")
        // Every reminder that is due now and not yet fired (so two reminders due together give one "2 reminders are due").
        val fired = Store.firedAt(ctx)
        val due = Store.load(ctx).filter { it.dueAt <= now && it.id !in fired }.map { it.id }
        Store.markFired(ctx, due, now)
        // The notification shows everything fired and not yet opened: count and IDs only, never titles.
        Notifier.notifyDue(ctx, Store.unacked(ctx))
    }
}

/** BOOT_COMPLETED / MY_PACKAGE_REPLACED / TIME_SET / TIMEZONE_CHANGED / exact-alarm permission change: re-read local data, reschedule, surface overdue. NO network I/O (the spike has no INTERNET permission). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val unlocked = ctx.getSystemService(UserManager::class.java).isUserUnlocked
        Events.log(ctx, "BOOT-RECEIVER action=${intent.action} isUserUnlocked=$unlocked canScheduleExactAlarms=${ctx.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()}")
        val (_, overdue) = Scheduler.rescheduleAll(ctx, intent.action?.substringAfterLast('.') ?: "boot")
        if (overdue.isNotEmpty()) {
            Store.markFired(ctx, overdue, Events.now())
            Notifier.notifyDue(ctx, Store.unacked(ctx))
        }
    }
}

/** Probe: runs at LOCKED_BOOT_COMPLETED, before the first unlock. Logs (logcat only: CE storage is not writable) whether the data file is readable. */
class LockedBootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val unlocked = ctx.getSystemService(UserManager::class.java).isUserUnlocked
        val cePath = File("/data/user/0/${ctx.packageName}/files/reminders.json")
        val read = try { cePath.readText().length.toString() + " bytes" } catch (e: Exception) { "FAILED ${e.javaClass.simpleName}" }
        val dpDir = try { ctx.createDeviceProtectedStorageContext().filesDir.absolutePath } catch (e: Exception) { "n/a" }
        android.util.Log.i(Events.TAG, "${Events.stamp()} pid=${android.os.Process.myPid()} LOCKED-BOOT action=${intent.action} isUserUnlocked=$unlocked ceRead=$read dpFilesDir=$dpDir")
    }
}
