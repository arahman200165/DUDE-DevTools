package expo.modules.dudedevtoolsalarms

/**
 * The content-free payload of a reminder notification (32-SS5, Milestone 1040; PD-260, PD-264), reimplemented in Kotlin from the portable `buildNotificationPayload` (`packages/savesphere/src/notify/payload.ts`) for the
 * ONE kind this module notifies (reminders) on the Android channel. The sentences, the title, the lock-screen text and the deep link are checked against `fixtures/notify-payload-golden.json`, which a node spec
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
  fun reminderText(count: Long): String {
    val n = clamp(count)
    return if (n == 1) "$n reminder is due" else "$n reminders are due"
  }
}

/** What a notification shows and where it opens: no field can hold item content. */
data class ReminderNotification(val title: String, val text: String, val publicText: String, val deepLink: String, val count: Int)

object ReminderPayload {
  /** The reminders list (`NOTIFY_LIST_PATH.reminder`). */
  const val LIST_PATH = "/savesphere/reminders"
  private const val IDS_MAX = 50

  /**
   * The payload for [count] reminders due, or null when none is (the portable builder returns null for a zero). The link opens ONE item when exactly one reminder is due and exactly one valid id was given (all or
   * nothing: any invalid id, or more than 50, makes it the list), otherwise the reminders list.
   */
  fun build(count: Long, itemIds: List<String>): ReminderNotification? {
    val n = NotifyText.clamp(count)
    if (n == 0) return null
    val link = if (n == 1 && itemIds.size <= IDS_MAX && itemIds.all { NotifyDeepLink.isId(it) } && itemIds.size == 1) "/savesphere/${itemIds[0].lowercase()}" else LIST_PATH
    return ReminderNotification(NotifyText.TITLE, NotifyText.reminderText(n.toLong()), NotifyText.PUBLIC_TEXT, link, n)
  }
}
