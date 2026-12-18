package expo.modules.dudedevtoolsalarms

import org.json.JSONObject

/**
 * The slice of the owner's notification preferences (`savesphere.notify:preferences`, one JSON document, PD-260) that decides a reminder on the Android channel: the global pause, the Android channel switch, the reminder
 * kind and the quiet window. Read like the portable `parseNotifyPreferences`: TOTAL and closed (a missing, damaged or hostile document, or a field of the wrong type, is the default of that field), never an exception.
 * Defaults: pause off, Android channel on, reminders on, quiet hours off (22:00 to 07:00 once on). Quiet hours apply to this channel and are read in the device's zone.
 */
data class NotifyPrefs(
  val pauseAll: Boolean = false,
  val androidEnabled: Boolean = true,
  val reminderEnabled: Boolean = true,
  val quiet: QuietWindow? = null,
) {
  /** The portable `decideDelivery` for the Android channel and the reminder kind: delivered, deferred to an instant, or blocked. */
  fun decide(ms: Long, zone: java.time.ZoneId): Decision = when {
    pauseAll || !androidEnabled || !reminderEnabled -> Decision.Blocked
    QuietHours.isInside(ms, quiet, zone) -> Decision.Defer(QuietHours.endMs(ms, quiet, zone))
    else -> Decision.Deliver
  }

  sealed class Decision {
    object Deliver : Decision()
    object Blocked : Decision()
    data class Defer(val untilMs: Long) : Decision()
  }

  companion object {
    private fun bool(value: Any?, fallback: Boolean): Boolean = value as? Boolean ?: fallback
    private fun record(value: Any?): JSONObject? = value as? JSONObject

    /** [json] is the stored text (null when nothing is stored). */
    fun parse(json: String?): NotifyPrefs {
      if (json == null) return NotifyPrefs()
      return try {
        val root = record(org.json.JSONTokener(json).nextValue()) ?: return NotifyPrefs()
        val channel = record(record(root.opt("channels"))?.opt("android-notification"))
        val kinds = record(channel?.opt("kinds"))
        val quietDoc = record(root.opt("quietHours"))
        val quiet = if (quietDoc != null && bool(quietDoc.opt("enabled"), false)) {
          val start = (quietDoc.opt("start") as? String)?.takeIf { QuietHours.minutesOf(it) != null } ?: "22:00"
          val end = (quietDoc.opt("end") as? String)?.takeIf { QuietHours.minutesOf(it) != null } ?: "07:00"
          QuietHours.windowOf(start, end)
        } else null
        NotifyPrefs(bool(root.opt("pauseAll"), false), bool(channel?.opt("enabled"), true), bool(kinds?.opt("reminder"), true), quiet)
      } catch (_: Exception) {
        NotifyPrefs()
      }
    }
  }
}
