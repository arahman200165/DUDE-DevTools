package top.dudetools.spike.alarms

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.content.Intent
import android.os.Bundle
import android.widget.ScrollView
import android.widget.TextView

class MainActivity : Activity() {
    private lateinit var view: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        view = TextView(this).apply { textSize = 14f; setPadding(24, 48, 24, 24); contentDescription = "state" }
        setContentView(ScrollView(this).apply { addView(view) })
        handle(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handle(intent)
    }

    override fun onResume() {
        super.onResume()
        render()
    }

    private fun handle(i: Intent) {
        Events.log(this, "ACTIVITY start data=${i.dataString} extras=${i.extras?.keySet()}")
        i.getStringExtra("mode")?.let { Prefs.setMode(this, it) }
        // --es seed "id:secs[:mode],..." writes the local data file (a stand-in for synced reminders.json) with due times relative to now.
        i.getStringExtra("seed")?.let { spec ->
            val now = Events.now()
            val list = spec.split(",").filter { it.isNotBlank() }.map {
                val p = it.split(":")
                Reminder(p[0], now + p[1].toLong() * 1000, "SECRET-TITLE-" + p[0] + " buy medication", p.getOrNull(2))
            }
            Store.save(this, list)
            Events.log(this, "SEED wrote ${list.size} reminders")
        }
        if (i.getBooleanExtra("probe", false)) {
            Events.log(this, "PROBE activity-main-thread canScheduleExactAlarms=${getSystemService(AlarmManager::class.java).canScheduleExactAlarms()}")
            Thread { Events.log(null, "PROBE bg-thread canScheduleExactAlarms=${applicationContext.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()}") }.start()
            sendBroadcast(Intent("top.dudetools.spike.alarms.PROBE").setClassName(this, BootReceiver::class.java.name))
        }
        if (i.getBooleanExtra("requestNotif", false)) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7)
        val ids = i.data?.getQueryParameter("ids")
        if (ids != null) { Events.log(this, "DEEPLINK opened ids=$ids"); Store.ackAll(this); Notifier.cancel(this) }
        // Reschedule on every app start (PD-260: scheduled when the app syncs or starts).
        if (!i.getBooleanExtra("noResched", false)) {
            val (_, overdue) = Scheduler.rescheduleAll(this, "app-start")
            if (overdue.isNotEmpty()) { Store.markFired(this, overdue, Events.now()); Notifier.notifyDue(this, Store.unacked(this)) }
        }
        render()
    }

    private fun render() {
        val now = Events.now()
        val am = getSystemService(AlarmManager::class.java)
        val fired = Store.firedAt(this)
        val sb = StringBuilder()
        sb.append("SS5 alarms spike\n")
        sb.append("notifications enabled: ${Notifier.canPost(this)}\n")
        if (!Notifier.canPost(this)) sb.append("NOTIFICATIONS OFF - reminders are shown here only\n")
        // Spike finding probe: the activity's own AlarmManager instance vs a fresh one from the application context.
        val fresh = applicationContext.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
        sb.append("canScheduleExactAlarms: ${am.canScheduleExactAlarms()} (activity instance) / $fresh (application context)\n")
        sb.append("mode: ${Prefs.mode(this)}\n")
        val list = Store.load(this)
        val overdue = list.count { it.dueAt <= now }
        sb.append("OVERDUE COUNT: $overdue\n")
        for (r in list) {
            val st = when { r.id in fired -> "FIRED"; r.dueAt <= now -> "OVERDUE"; else -> "PENDING" }
            sb.append("[$st] ${r.id} due=${Events.stamp(r.dueAt)} ${r.title}\n")
        }
        view.text = sb.toString()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        Events.log(this, "POST_NOTIFICATIONS result=${grantResults.firstOrNull()} (0=granted)")
        render()
    }
}
