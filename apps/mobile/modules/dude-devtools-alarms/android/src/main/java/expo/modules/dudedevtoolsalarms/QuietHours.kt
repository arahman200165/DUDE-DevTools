package expo.modules.dudedevtoolsalarms

import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId

/**
 * The quiet window of the portable `inQuietHours` and `quietHoursEndMs` (`packages/savesphere/src/reminder.ts`) over `java.time`: wall-clock minutes in the zone, a window that may span midnight, equal start and end
 * meaning none, so a DST change never moves the window. Quiet hours DEFER a notification to the window's end and never drop it.
 */
class QuietWindow(val startMinutes: Int, val endMinutes: Int) {
  fun contains(minutes: Int): Boolean = if (startMinutes < endMinutes) minutes >= startMinutes && minutes < endMinutes else minutes >= startMinutes || minutes < endMinutes
}

object QuietHours {
  private val HHMM = Regex("^([01]\\d|2[0-3]):([0-5]\\d)$")
  private const val MINUTE = 60_000L

  /** `HH:MM` as minutes after midnight, or null when it is not a valid time. */
  fun minutesOf(text: String?): Int? {
    val match = text?.let { HHMM.matchEntire(it) } ?: return null
    return match.groupValues[1].toInt() * 60 + match.groupValues[2].toInt()
  }

  fun windowOf(start: String?, end: String?): QuietWindow? {
    val s = minutesOf(start) ?: return null
    val e = minutesOf(end) ?: return null
    return if (s == e) null else QuietWindow(s, e)
  }

  private fun wallMinutes(ms: Long, zone: ZoneId): Int {
    val time = Instant.ofEpochMilli(ms).atZone(zone).toLocalTime()
    return time.hour * 60 + time.minute
  }

  fun isInside(ms: Long, window: QuietWindow?, zone: ZoneId): Boolean = window != null && window.contains(wallMinutes(ms, zone))

  /** The first instant at or after [ms] outside the window ([ms] itself when it is not inside). */
  fun endMs(ms: Long, window: QuietWindow?, zone: ZoneId): Long {
    if (window == null || !isInside(ms, window, zone)) return ms
    val wall = Instant.ofEpochMilli(ms).atZone(zone)
    val m = wall.hour * 60 + wall.minute
    var date: LocalDate = wall.toLocalDate()
    if (window.startMinutes > window.endMinutes && m >= window.startMinutes) date = date.plusDays(1)
    val c = LocalDateTime.of(date, LocalTime.of(window.endMinutes / 60, window.endMinutes % 60)).atZone(zone).toInstant().toEpochMilli()
    // An overlap offers the end wall time twice: take the first occurrence that is after [ms].
    val options = listOf(c, c + 30 * MINUTE, c + 60 * MINUTE).filter { it > ms && wallMinutes(it, zone) == window.endMinutes && !isInside(it, window, zone) }
    if (options.isNotEmpty()) return options.min()
    // A gap swallowed the end wall time: the window ends at the first minute after the jump.
    var result = c
    var i = 0
    while (i < 180 && result - MINUTE > ms && !isInside(result - MINUTE, window, zone)) { result -= MINUTE; i++ }
    return if (result > ms) result else ms
  }
}
