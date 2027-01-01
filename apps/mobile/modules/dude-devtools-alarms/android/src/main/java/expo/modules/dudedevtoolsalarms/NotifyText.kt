package expo.modules.dudedevtoolsalarms

/**
 * The content-free payload of a reminder notification (32-SS5, Milestone 1040; PD-260, PD-264), reimplemented in Kotlin from the portable `buildNotificationPayload` (`packages/savesphere/src/notify/payload.ts`) for the
 * four kinds (reminders, tasks, cards, review) on the Android channel. The sentences, the title, the lock-screen text and the deep link are checked against `fixtures/notify-payload-golden.json`, which a node spec
 * generates from the portable builder, so a change on either side fails a test. **Nothing here takes a title, a text or a property**: the only inputs are a count and item ids.
 */
object NotifyText {
  const val TITLE = "DUDE-DevTools"
  /** What a lock screen shows in place of the text (`VISIBILITY_PRIVATE` with a public version): the app name only. */
  const val PUBLIC_TEXT = "DUDE-DevTools"
  const val COUNT_MAX = 9999

  /** A whole number from 0 to 9,999. */
  fun clamp(count: Long): Int = count.coerceIn(0L, COUNT_MAX.toLong()).toInt()

  /** "1 reminder is due", "2 reminders are due" (the portable `notifyTextFor('reminder', n)`). */
  fun reminderText(count: Long): String = kindText("reminder", count)

  /** The fixed sentence of one kind (the portable `notifyTextFor`). */
  fun kindText(kind: String, count: Long): String {
    val n = clamp(count)
    val one = n == 1
    return when (kind) {
      "task" -> if (one) "$n task is due today" else "$n tasks are due today"
      "cards" -> if (one) "$n card is due" else "$n cards are due"
      "review" -> if (one) "$n item to review" else "$n items to review"
      else -> if (one) "$n reminder is due" else "$n reminders are due"
    }
  }

  /** The one sentence for several kinds at once (the portable `notifyMixedText`). */
  fun mixedText(total: Int): String = "$total things need your attention"
}

/** What a notification shows and where it opens: no field can hold item content. */
data class ReminderNotification(val title: String, val text: String, val publicText: String, val deepLink: String, val count: Int)

object ReminderPayload {
  /** The reminders list (`NOTIFY_LIST_PATH.reminder`). */
  const val LIST_PATH = "/savesphere/reminders"
  private const val MIXED_PATH = "/app"
  private const val IDS_MAX = 50
  /** The portable kind order and `NOTIFY_LIST_PATH`. */
  private val LIST_PATHS = linkedMapOf("reminder" to LIST_PATH, "task" to "/savesphere/agenda", "cards" to "/savesphere/review", "review" to "/savesphere/resurfaced")

  /** The reminders-only payload. */
  fun build(count: Long, itemIds: List<String>): ReminderNotification? = buildAll(mapOf("reminder" to count), mapOf("reminder" to itemIds))

  /**
   * The payload for what is due, or null when nothing is (the portable builder returns null for all zeros). One kind: its sentence and its list, or ONE item when it is not cards, exactly one thing is due and exactly
   * one valid id was given (all or nothing). Several kinds: the combined sentence, opening the Home panels.
   */
  fun buildAll(counts: Map<String, Long>, ids: Map<String, List<String>>): ReminderNotification? {
    val present = LIST_PATHS.keys.map { it to NotifyText.clamp(counts[it] ?: 0L) }.filter { it.second > 0 }
    if (present.isEmpty()) return null
    val total = present.sumOf { it.second }
    if (present.size > 1) return ReminderNotification(NotifyText.TITLE, NotifyText.mixedText(total), NotifyText.PUBLIC_TEXT, MIXED_PATH, total)
    val kind = present[0].first
    val given = ids[kind] ?: emptyList()
    val single = total == 1 && kind != "cards" && given.size == 1 && given.size <= IDS_MAX && NotifyDeepLink.isId(given[0])
    val link = if (single) "/savesphere/${given[0].lowercase()}" else LIST_PATHS.getValue(kind)
    return ReminderNotification(NotifyText.TITLE, NotifyText.kindText(kind, total.toLong()), NotifyText.PUBLIC_TEXT, link, total)
  }
}
