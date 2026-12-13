package top.dudetools.spike.alarms

import android.content.Context
import android.util.Log
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Evidence log: logcat tag SS5ALARM plus an append-only file in credential-encrypted app storage (pulled with run-as). Never contains notification content. */
object Events {
    const val TAG = "SS5ALARM"
    private val fmt = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)
    fun now(): Long = System.currentTimeMillis()
    fun stamp(t: Long = now()): String = fmt.format(Date(t))

    fun log(ctx: Context?, msg: String) {
        val line = "${stamp()} pid=${android.os.Process.myPid()} $msg"
        Log.i(TAG, line)
        if (ctx == null) return
        try {
            File(ctx.filesDir, "events.log").appendText(line + "\n")
        } catch (e: Exception) {
            Log.i(TAG, "events.log not writable: ${e.javaClass.simpleName}")
        }
    }
}
