package expo.modules.dudedevtoolsalarms

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant

/** The golden tables generated from the portable TypeScript (`apps/mobile/src/savesphere/notify/alarm-golden.ts`); the unit tests run with the Gradle project directory (`.../android`) as the working directory. */
object Fixtures {
  fun json(name: String): Any {
    val file = File("../fixtures/$name")
    require(file.exists()) { "missing fixture ${file.absolutePath}" }
    return org.json.JSONTokener(file.readText()).nextValue()
  }
  fun strings(array: JSONArray): List<String> = (0 until array.length()).map { array.getString(it) }
  fun rows(array: JSONArray): List<ReminderRow> = (0 until array.length()).map { rowOf(array.getJSONObject(it)) }
  fun rowOf(o: JSONObject) = ReminderRow(
    id = o.getString("id"), itemId = o.getString("itemId"), itemType = o.getString("itemType"), kind = o.getString("kind"), at = o.getString("at"), state = o.getString("state"),
    snoozedUntil = if (o.isNull("snoozedUntil")) null else o.getString("snoozedUntil"), trashedAt = if (o.isNull("trashedAt")) null else o.getString("trashedAt"),
    archived = o.getBoolean("archived"), conflictOf = if (o.isNull("conflictOf")) null else o.getString("conflictOf"),
  )
  fun ms(iso: String): Long = Instant.parse(iso).toEpochMilli()
}

class MemoryStore : KeyValueStore {
  private val map = HashMap<String, Any>()
  override fun getString(key: String) = map[key] as String?
  override fun putString(key: String, value: String) { map[key] = value }
  override fun getInt(key: String, default: Int) = map[key] as Int? ?: default
  override fun putInt(key: String, value: Int) { map[key] = value }
  override fun getBoolean(key: String, default: Boolean) = map[key] as Boolean? ?: default
  override fun putBoolean(key: String, value: Boolean) { map[key] = value }
}

class FakeAlarmPort(private val exactThrows: Boolean = false) : AlarmPort {
  val calls = ArrayList<String>()
  val armed = LinkedHashMap<String, Pair<String, Long>>()
  override fun setInexact(id: String, atMs: Long) { calls.add("inexact:$id"); armed[id] = "inexact" to atMs }
  override fun setExact(id: String, atMs: Long) { calls.add("exact:$id"); if (exactThrows) throw SecurityException("needs SCHEDULE_EXACT_ALARM"); armed[id] = "exact" to atMs }
  override fun cancel(id: String) { calls.add("cancel:$id"); armed.remove(id) }
}

class FakeSource(var rows: List<ReminderRow>?, var prefs: String? = null) : ReplicaSource {
  override fun reminderRows() = rows
  override fun notifyPreferencesJson() = prefs
}

class FakeNotifier(var allowed: Boolean = true) : NotificationPort {
  val posted = ArrayList<ReminderNotification>()
  override fun notificationsAllowed() = allowed
  override fun post(notification: ReminderNotification) { posted.add(notification) }
  override fun clear() {}
}
