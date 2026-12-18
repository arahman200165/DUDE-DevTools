package expo.modules.dudedevtoolsalarms

/**
 * The deep-link rule of the portable `isNotifyDeepLink` (`packages/savesphere/src/notify/payload.ts`) in Kotlin: a PATH, never a URL, that is one of the five constant list paths or `/savesphere/<uuid>`; no scheme, host,
 * query, fragment, dot segment or trailing slash, at most 82 characters. The notification's trampoline checks every link with this before it records or opens anything. `fixtures/deep-link-golden.json` (generated from
 * the portable rule by a node spec) holds the accept and reject strings both sides must agree on.
 */
object NotifyDeepLink {
  /** `NOTIFY_LIST_PATH` of the portable model, in the order reminder, task, cards, review, mixed. */
  private val LIST_PATHS = setOf("/savesphere/reminders", "/savesphere/agenda", "/savesphere/review", "/savesphere/resurfaced", "/app")
  private val ID = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)
  private const val ITEM_PREFIX = "/savesphere/"
  private const val MAX_LENGTH = 82

  fun isId(value: String): Boolean = ID.matches(value)

  fun isValid(value: String?): Boolean {
    if (value == null || value.length > MAX_LENGTH) return false
    if (value in LIST_PATHS) return true
    return value.startsWith(ITEM_PREFIX) && isId(value.substring(ITEM_PREFIX.length))
  }
}
