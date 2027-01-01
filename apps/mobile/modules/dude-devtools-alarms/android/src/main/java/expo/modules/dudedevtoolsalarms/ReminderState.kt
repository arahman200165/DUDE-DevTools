package expo.modules.dudedevtoolsalarms

import org.json.JSONArray
import org.json.JSONObject

/** A tiny key-value port: SharedPreferences in the app ([PrefsStore]), a map in the unit tests. */
interface KeyValueStore {
  fun getString(key: String): String?
  fun putString(key: String, value: String)
  fun getInt(key: String, default: Int): Int
  fun putInt(key: String, value: Int)
  fun getBoolean(key: String, default: Boolean): Boolean
  fun putBoolean(key: String, value: Boolean)
}

/**
 * What the module keeps on the device, in ONE private SharedPreferences file that the backup rules exclude (`sharedpref` domain): the armed alarms (reminder id and instant), the task, card and review alarms (kind, instant, count, at most one item id), the owner's exact-timing choice, the
 * local counter of notifications the system refused, and the announced set (a reminder id and the instant it was announced for, so a second sweep, a second boot broadcast or a re-arm never announces it again).
 * **No title, no text, no property, no item id beyond the reminder ids**: those embed an item id and nothing else.
 */
class ReminderState(private val store: KeyValueStore) {
  var exactOptIn: Boolean
    get() = store.getBoolean(EXACT_OPT_IN, false)
    set(value) = store.putBoolean(EXACT_OPT_IN, value)

  val deniedCount: Int get() = store.getInt(DENIED, 0)
  fun incrementDenied() { store.putInt(DENIED, (deniedCount + 1).coerceAtMost(Int.MAX_VALUE - 1)) }
  fun resetDenied() { store.putInt(DENIED, 0) }

  fun armed(): List<ArmItem> = try {
    val array = JSONArray(store.getString(ARMED) ?: "[]")
    (0 until array.length()).map { val o = array.getJSONObject(it); ArmItem(o.getString("id"), o.getLong("at")) }
  } catch (_: Exception) { emptyList() }

  fun setArmed(items: List<ArmItem>) {
    store.putString(ARMED, JSONArray().also { array -> items.forEach { array.put(JSONObject().put("id", it.id).put("at", it.atMs)) } }.toString())
  }

  fun nudges(): List<NudgeItem> = try {
    val array = JSONArray(store.getString(NUDGES) ?: "[]")
    (0 until array.length()).map { val o = array.getJSONObject(it); NudgeItem(o.getString("id"), o.getLong("at"), o.getString("kind"), o.getInt("count"), if (o.isNull("itemId")) null else o.getString("itemId")) }
  } catch (_: Exception) { emptyList() }

  fun setNudges(items: List<NudgeItem>) {
    store.putString(NUDGES, JSONArray().also { array -> items.forEach { array.put(JSONObject().put("id", it.id).put("at", it.atMs).put("kind", it.kind).put("count", it.count).put("itemId", it.itemId ?: JSONObject.NULL)) } }.toString())
  }

  private fun announcedMap(): Map<String, Long> = try {
    val o = JSONObject(store.getString(ANNOUNCED) ?: "{}")
    o.keys().asSequence().associateWith { o.getLong(it) }
  } catch (_: Exception) { emptyMap() }

  fun isAnnounced(id: String, atMs: Long): Boolean = announcedMap()[id] == atMs

  /** Records that [entries] (id to the instant they were due) were announced; keeps the newest [ANNOUNCED_MAX]. */
  fun markAnnounced(entries: Map<String, Long>) {
    val merged = (announcedMap() + entries).entries.sortedByDescending { it.value }.take(ANNOUNCED_MAX)
    store.putString(ANNOUNCED, JSONObject().also { o -> merged.forEach { o.put(it.key, it.value) } }.toString())
  }

  companion object {
    const val ANNOUNCED_MAX = 256
    private const val EXACT_OPT_IN = "exact_opt_in"
    private const val DENIED = "denied_count"
    private const val ARMED = "armed"
    private const val ANNOUNCED = "announced"
    private const val NUDGES = "nudges"
  }
}
