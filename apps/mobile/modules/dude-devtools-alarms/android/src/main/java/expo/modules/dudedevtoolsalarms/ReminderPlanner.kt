package expo.modules.dudedevtoolsalarms

import java.time.Instant
import java.time.ZoneId

/** A reminder joined with its item, as the local replica holds it. Nothing here is item content: ids, a kind word, instants and four flags. */
data class ReminderRow(
  val id: String,
  val itemId: String,
  val itemType: String,
  val kind: String,
  val at: String,
  val state: String,
  val snoozedUntil: String?,
  val trashedAt: String?,
  val archived: Boolean,
  val conflictOf: String?,
)

data class ArmItem(val id: String, val atMs: Long)

/** A task, card or review alarm (PD-290), planned by `planNudges` in JavaScript: at [atMs] there are [count] things of [kind] due; [itemId] only when the notification may open that one item. */
data class NudgeItem(val id: String, val atMs: Long, val kind: String, val count: Int, val itemId: String?) {
  companion object {
    val KINDS = setOf("task", "cards", "review")
    /** Three kinds of at most eight instants each. */
    const val CAP = 24
  }
}

data class PlanResult(val arm: List<ArmItem>, val dueIds: List<String>, val dueItemIds: List<String>, val blocked: Int)

/**
 * The Kotlin twin of `planAlarms` (`apps/mobile/src/savesphere/notify/alarm-plan.ts`, PD-260): which reminders are armed and at what instant, and which are due now, with the same rules (the reminder's own instant
 * or snooze end, the Android channel's pause, channel and kind switches, quiet hours that DEFER in the device zone). `fixtures/planner-golden.json` is generated from the TypeScript and every case must come out
 * identical here. The reminder settings' own quiet window is not applied (Android holds no owner reminder settings, the default has none).
 *
 * **Never planned** (PD-264): a trashed, archived or conflicted item, a vault type, and a fired or dismissed reminder. The SQL filters the same rows ([ReplicaSql]); this is the second line.
 */
object ReminderPlanner {
  const val ARM_CAP = 64
  private const val MAX_DEFERRALS = 4

  fun isArmable(row: ReminderRow): Boolean =
    row.trashedAt == null && !row.archived && row.conflictOf == null && !row.itemType.startsWith("vault") && (row.state == "pending" || row.state == "snoozed")

  private fun parse(text: String?): Long? = try { if (text == null) null else Instant.parse(text).toEpochMilli() } catch (_: Exception) { null }

  /** The reminder's own instant: `at` while pending, the snooze end (or `at`) while snoozed. */
  fun effectiveMs(row: ReminderRow): Long? = if (row.state == "snoozed") parse(row.snoozedUntil ?: row.at) else if (row.state == "pending") parse(row.at) else null

  /** The instant the reminder is delivered on the Android channel, or null when a preference blocks it. */
  fun deliveryMs(row: ReminderRow, prefs: NotifyPrefs, zone: ZoneId): Long? {
    var ms = effectiveMs(row) ?: return null
    repeat(MAX_DEFERRALS) {
      when (val decision = prefs.decide(ms, zone)) {
        NotifyPrefs.Decision.Deliver -> return ms
        NotifyPrefs.Decision.Blocked -> return null
        is NotifyPrefs.Decision.Defer -> { if (decision.untilMs <= ms) return null; ms = decision.untilMs }
      }
    }
    return null
  }

  fun plan(rows: List<ReminderRow>, prefs: NotifyPrefs, nowMs: Long, zone: ZoneId, cap: Int = ARM_CAP): PlanResult {
    var blocked = 0
    val planned = ArrayList<Pair<ReminderRow, Long>>()
    for (row in rows) {
      if (!isArmable(row)) continue
      var ms = deliveryMs(row, prefs, zone)
      if (ms == null) { blocked++; continue }
      if (ms <= nowMs) {
        // Already past: shown now unless `now` is itself inside the quiet window, then it waits for the window's end.
        when (val now = prefs.decide(nowMs, zone)) {
          NotifyPrefs.Decision.Deliver -> Unit
          NotifyPrefs.Decision.Blocked -> { blocked++; continue }
          is NotifyPrefs.Decision.Defer -> ms = now.untilMs
        }
      }
      planned.add(row to ms)
    }
    val ordered = planned.sortedWith(compareBy<Pair<ReminderRow, Long>>({ it.second }, { it.first.id }))
    val due = ordered.filter { it.second <= nowMs }
    val future = ordered.filter { it.second > nowMs }
    return PlanResult(
      arm = future.take(cap.coerceIn(0, ARM_CAP)).map { ArmItem(it.first.id, it.second) },
      dueIds = due.map { it.first.id },
      dueItemIds = due.map { it.first.itemId },
      blocked = blocked,
    )
  }
}
