package top.dudetools.spike.alarms

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** One reminder as the synced `reminders.json` would carry it. `title` is item CONTENT: it must never reach a notification. `mode` is a spike-only per-reminder override. */
data class Reminder(val id: String, val dueAt: Long, val title: String, val mode: String?)

/** Local data file (stand-in for the synced reminders rows) plus the local fired/acknowledged state. All in credential-encrypted `filesDir`. No network anywhere in this class. */
object Store {
    private fun data(ctx: Context) = File(ctx.filesDir, "reminders.json")
    private fun state(ctx: Context) = File(ctx.filesDir, "state.json")

    fun load(ctx: Context): List<Reminder> {
        val f = data(ctx)
        if (!f.exists()) return emptyList()
        val arr = JSONObject(f.readText()).getJSONArray("reminders")
        return (0 until arr.length()).map {
            val o = arr.getJSONObject(it)
            Reminder(o.getString("id"), o.getLong("dueAt"), o.optString("title"), if (o.has("mode")) o.getString("mode") else null)
        }
    }

    fun save(ctx: Context, list: List<Reminder>) {
        val arr = JSONArray()
        for (r in list) arr.put(JSONObject().put("id", r.id).put("dueAt", r.dueAt).put("title", r.title).apply { if (r.mode != null) put("mode", r.mode) })
        data(ctx).writeText(JSONObject().put("reminders", arr).toString())
        state(ctx).delete()
    }

    private fun loadState(ctx: Context): Pair<MutableMap<String, Long>, MutableSet<String>> {
        val f = state(ctx)
        val fired = mutableMapOf<String, Long>()
        val acked = mutableSetOf<String>()
        if (f.exists()) {
            val o = JSONObject(f.readText())
            o.getJSONObject("fired").let { j -> j.keys().forEach { k -> fired[k] = j.getLong(k) } }
            o.getJSONArray("acked").let { a -> for (i in 0 until a.length()) acked.add(a.getString(i)) }
        }
        return fired to acked
    }

    private fun saveState(ctx: Context, fired: Map<String, Long>, acked: Set<String>) {
        state(ctx).writeText(JSONObject().put("fired", JSONObject(fired)).put("acked", JSONArray(acked.toList())).toString())
    }

    fun firedAt(ctx: Context): Map<String, Long> = loadState(ctx).first
    fun markFired(ctx: Context, ids: Collection<String>, at: Long) {
        val (fired, acked) = loadState(ctx)
        for (id in ids) fired.putIfAbsent(id, at)
        saveState(ctx, fired, acked)
    }
    fun ackAll(ctx: Context) {
        val (fired, acked) = loadState(ctx)
        acked.addAll(fired.keys)
        saveState(ctx, fired, acked)
    }
    /** Fired but not yet acknowledged by opening the app. */
    fun unacked(ctx: Context): List<String> {
        val (fired, acked) = loadState(ctx)
        return fired.keys.filter { it !in acked }.sorted()
    }
}
