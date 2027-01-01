package expo.modules.dudedevtoolsalarms

import java.time.ZoneId

/** Where the sweep reads the replica. Both reads answer null when the data cannot be read (a locked or missing database): the sweep then falls back to what it armed itself. */
interface ReplicaSource {
  fun reminderRows(): List<ReminderRow>?
  fun notifyPreferencesJson(): String?
}

/** The operating system's notification side: whether posting is allowed (the runtime permission and the channel), and posting or clearing the ONE notification. */
interface NotificationPort {
  fun notificationsAllowed(): Boolean
  fun post(notification: ReminderNotification)
  fun clear()
}

data class SweepResult(val armed: Int, val due: Int, val announced: Int, val posted: Boolean, val denied: Boolean, val tier: AlarmTier)

/**
 * What an alarm, a boot, an update, a clock or zone change and an exact-permission change all do (PD-260, spike 1004): re-read the LOCAL replica (reminders and the notify preferences; **no network, ever**), re-arm
 * every future reminder and every stored task, card and review alarm ([NudgeItem], planned while the app was on screen, PD-290), and post ONE content-free notification replaced by a count for what came due and was not announced yet. Idempotent: the announced set makes a repeated broadcast (the system also
 * delivers the boot broadcasts on the first launch after an install and after a force-stop) re-arm the same alarms and announce nothing twice. **When the notification permission is denied the sweep counts the refusal
 * locally and does nothing else** (0 crashes); the reminders stay pending, so the app shows them as overdue in the bell.
 */
class ReminderSweep(
  private val source: ReplicaSource,
  private val state: ReminderState,
  private val scheduler: AlarmScheduler,
  private val notifier: NotificationPort,
  private val clock: () -> Long,
  private val zone: () -> ZoneId,
) {
  fun run(): SweepResult {
    val now = clock()
    val zoneId = zone()
    val previous = state.armed()
    val rows = source.reminderRows()
    val plan = if (rows == null) fallback(previous, now) else ReminderPlanner.plan(rows, NotifyPrefs.parse(source.notifyPreferencesJson()), now, zoneId)
    val nudges = state.nudges()
    val upcoming = nudges.filter { it.atMs > now }
    // A nudge's count is everything of its kind due at its instant, so only the newest one that has passed speaks for the kind. It is kept, so a later notification still counts it.
    val reached = nudges.filter { it.atMs <= now }.groupBy { it.kind }.values.map { same -> same.maxByOrNull { it.atMs }!! }
    val summary = scheduler.arm(plan.arm + upcoming.map { ArmItem(it.id, it.atMs) }, state.exactOptIn, previous.map { it.id } + nudges.map { it.id })
    state.setArmed(plan.arm)
    state.setNudges(upcoming + reached)
    val dueAt = plan.dueIds.indices.map { Triple(plan.dueIds[it], plan.dueItemIds[it], dueMs(rows, plan.dueIds[it], previous)) }
    val fresh = dueAt.filter { !state.isAnnounced(it.first, it.third) }
    val freshNudges = reached.filter { !state.isAnnounced(it.id, it.atMs) }
    if (fresh.isEmpty() && freshNudges.isEmpty()) return SweepResult(summary.armed, dueAt.size, 0, posted = false, denied = false, tier = summary.tier)
    if (!notifier.notificationsAllowed()) {
      state.incrementDenied()
      return SweepResult(summary.armed, dueAt.size, 0, posted = false, denied = true, tier = summary.tier)
    }
    val counts = mapOf("reminder" to dueAt.size.toLong()) + reached.associate { it.kind to it.count.toLong() }
    val ids = mapOf("reminder" to if (dueAt.size == 1) listOf(dueAt[0].second) else emptyList()) + reached.associate { it.kind to listOfNotNull(it.itemId) }
    val notification = ReminderPayload.buildAll(counts, ids) ?: return SweepResult(summary.armed, dueAt.size, 0, false, false, summary.tier)
    notifier.post(notification)
    state.markAnnounced(dueAt.associate { it.first to it.third } + reached.associate { it.id to it.atMs })
    return SweepResult(summary.armed, dueAt.size, fresh.size + freshNudges.size, posted = true, denied = false, tier = summary.tier)
  }

  /** The replica could not be read: what this module armed itself is all it knows. Alarms that are due are announced by count only (the item is unknown, so the link opens the list). */
  private fun fallback(previous: List<ArmItem>, now: Long): PlanResult {
    val due = previous.filter { it.atMs <= now }
    return PlanResult(arm = previous.filter { it.atMs > now }, dueIds = due.map { it.id }, dueItemIds = due.map { "" }, blocked = 0)
  }

  private fun dueMs(rows: List<ReminderRow>?, id: String, previous: List<ArmItem>): Long =
    rows?.firstOrNull { it.id == id }?.let { ReminderPlanner.effectiveMs(it) } ?: previous.firstOrNull { it.id == id }?.atMs ?: 0L
}
