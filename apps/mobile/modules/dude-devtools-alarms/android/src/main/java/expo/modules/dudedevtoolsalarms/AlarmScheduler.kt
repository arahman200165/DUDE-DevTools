package expo.modules.dudedevtoolsalarms

/** Which AlarmManager call armed an alarm. */
enum class AlarmTier { INEXACT, EXACT }

/** The three AlarmManager operations the scheduler needs; the Android implementation is [AndroidAlarmPort], the unit tests use a fake. [setExact] may throw [SecurityException], as the platform does without the permission. */
interface AlarmPort {
  fun setInexact(id: String, atMs: Long)
  fun setExact(id: String, atMs: Long)
  fun cancel(id: String)
}

data class ArmSummary(val inexact: Int, val exact: Int, val fellBack: Int) {
  val armed: Int get() = inexact + exact
  /** What the owner is told is active: exact only when every alarm is exact. */
  val tier: AlarmTier get() = if (exact > 0 && inexact == 0) AlarmTier.EXACT else AlarmTier.INEXACT
}

/**
 * The two timing tiers of PD-260 (amended by spike 1004). **Inexact `setAndAllowWhileIdle` is the default** (it fires with the process dead and under Doze, but late: up to about three quarters of the lead time).
 * **Exact `setExactAndAllowWhileIdle` is used ONLY when the owner opted in AND exact scheduling is possible**: on SDK 31 and later `canScheduleExactAlarms()` must be true (checked before EVERY exact call, because exact
 * scheduling throws `SecurityException` without `SCHEDULE_EXACT_ALARM`, which is denied by default on a fresh install); below 31 exact alarms need no permission (the permission does not exist) but still only on opt-in.
 * A `SecurityException` anyway (the owner revoked it between the check and the call) falls back to inexact for that alarm. `USE_EXACT_ALARM` is never declared and `setAlarmClock` is never used.
 */
class AlarmScheduler(private val port: AlarmPort, private val sdkInt: Int, private val canScheduleExact: () -> Boolean) {
  /** Exact timing could be used right now (the owner may still not have opted in). */
  fun exactAvailable(): Boolean = if (sdkInt >= 31) canScheduleExact() else true

  fun tierFor(exactOptIn: Boolean): AlarmTier = if (exactOptIn && exactAvailable()) AlarmTier.EXACT else AlarmTier.INEXACT

  /** Arms [items] (replacing an alarm with the same id) and cancels every id of [previousIds] that is no longer wanted. */
  fun arm(items: List<ArmItem>, exactOptIn: Boolean, previousIds: Collection<String>): ArmSummary {
    val wanted = items.map { it.id }.toSet()
    previousIds.filter { it !in wanted }.forEach { try { port.cancel(it) } catch (_: Exception) { /* nothing is armed for it */ } }
    var inexact = 0
    var exact = 0
    var fellBack = 0
    for (item in items) {
      if (tierFor(exactOptIn) == AlarmTier.EXACT) {
        try { port.setExact(item.id, item.atMs); exact++; continue } catch (_: SecurityException) { fellBack++ }
      }
      port.setInexact(item.id, item.atMs)
      inexact++
    }
    return ArmSummary(inexact, exact, fellBack)
  }

  fun cancelAll(ids: Collection<String>) { ids.forEach { try { port.cancel(it) } catch (_: Exception) { /* nothing is armed for it */ } } }
}
