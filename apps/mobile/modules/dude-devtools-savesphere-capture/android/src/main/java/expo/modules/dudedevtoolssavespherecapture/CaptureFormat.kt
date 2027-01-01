package expo.modules.dudedevtoolssavespherecapture

import java.security.SecureRandom
import java.time.Instant

/**
 * The names, limits and pure helpers of the SaveSphere capture queue format (32-SS3, Milestone 902, PD-184, PD-186). The specification is `apps/mobile/src/savesphere/capture/format.ts`:
 * this Kotlin, that JavaScript and the Milestone 903 upload worker share the files and never a lock, so every limit below must stay equal to the one `parseEnvelope` enforces (an envelope the
 * parser refuses shows up as an unreadable capture). No Android class: plain-JVM unit tests run all of it.
 */
object CaptureFormat {
  const val DIRECTORY = "savesphere-capture"
  const val PARTIAL = ".partial"
  const val ENVELOPE = "envelope.json"
  const val FILES = "files"
  /** The Work device switch (`CAPTURE_WORK_MARKER` in `format.ts`): an empty file at the queue root while it is on. */
  const val WORK_MARKER = "work-device"
  const val VERSION = 1
  const val CHANNEL_SHARE = "share-android"

  /** `CAPTURE_FILES_MAX`: a capture holds at most this many files; the parser refuses more. */
  const val FILES_MAX = 50
  /** `CAPTURE_FILE_NAME_MAX`: the sanitised name inside `files/<NNN>-<name>`. */
  const val FILE_NAME_MAX = 120
  /** The display name recorded in the envelope (`parseFile` refuses more than 512). */
  const val DISPLAY_NAME_MAX = 512
  const val MIME_MAX = 255
  /** `parseEnvelope` refuses a title over 300 characters. */
  const val TITLE_MAX = 300
  /** `CAPTURE_URL_MAX_LENGTH`. */
  const val URL_MAX = 8192
  /**
   * `CAPTURE_TEXT_MAX_BYTES * 4`: the longest `text` the parser reads. The Hub's own limit is 256 KiB of UTF-8 and is NOT enforced here (Milestone 902 part A): a text between the two is
   * stored whole and the app's reconcile pass fails it as too large, with a fixed sentence, instead of the intake silently cutting the owner's text. Beyond this bound nothing can read it.
   */
  const val TEXT_ENVELOPE_MAX_CHARS = 256 * 1024 * 4
  /** Streaming copy buffer: a file of any size is copied with constant memory. */
  const val BUFFER_BYTES = 64 * 1024
  /** An intake leaves at least this much free space: a copy that would take the phone to zero is refused (PD-186 has no size cap beyond free space). */
  const val FREE_SPACE_RESERVE_BYTES = 16L * 1024 * 1024

  private val KEY = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
  private val FILE_CONTROL = Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]")
  private val MIME = Regex("^[\\w.+-]+/[\\w.+*-]+$")
  private val URL_TEXT = Regex("^https?://\\S+$", RegexOption.IGNORE_CASE)

  /** UUIDv7: 48-bit Unix milliseconds, version 7, variant 10, 74 random bits. The capture's idempotency key. */
  fun newKey(now: Long, random: SecureRandom): String {
    val bytes = ByteArray(16).also { random.nextBytes(it) }
    for (i in 0..5) bytes[i] = ((now shr (8 * (5 - i))) and 0xff).toByte()
    bytes[6] = ((bytes[6].toInt() and 0x0f) or 0x70).toByte()
    bytes[8] = ((bytes[8].toInt() and 0x3f) or 0x80).toByte()
    val hex = bytes.joinToString("") { "%02x".format(it) }
    return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}"
  }

  fun isKey(value: String?): Boolean = value != null && KEY.matches(value)

  /** When the key was assigned (epoch milliseconds), or null for a value that is not a capture key. */
  fun keyTime(key: String): Long? = if (isKey(key)) (key.substring(0, 8) + key.substring(9, 13)).toLong(16) else null

  private fun cut(text: String, max: Int): String {
    if (text.length <= max) return text
    val head = text.substring(0, max)
    // Never leave half of a surrogate pair at the cut: it would be written as another character than the one on disk.
    return if (head.last().isHighSurrogate()) head.dropLast(1) else head
  }

  /** A display name is untrusted input: no separators or control characters, no leading dots or spaces, a length cap. The same rules as `safeFileName` in `format.ts`. */
  fun safeName(raw: String): String {
    val cleaned = raw.replace(FILE_CONTROL, "_").trimStart('.', ' ').trim()
    return cut(if (cleaned.isEmpty()) "shared-file" else cleaned, FILE_NAME_MAX)
  }

  /** `files/<NNN>-<safe name>` for the file at [index] (zero-based). */
  fun stagedRelPath(index: Int, name: String): String = "$FILES/${index.toString().padStart(3, '0')}-${safeName(name)}"

  /** The name recorded for the owner to read: control characters replaced, at most [DISPLAY_NAME_MAX] characters, never empty. */
  fun displayName(raw: String?): String {
    val cleaned = (raw ?: "").replace(Regex("[\\u0000-\\u001f]"), "_").trim()
    return cut(if (cleaned.isEmpty()) "shared-file" else cleaned, DISPLAY_NAME_MAX)
  }

  /** A MIME type the parser accepts (`type/subtype`, no wildcard type), else `application/octet-stream`. Parameters are dropped. */
  fun normalizeMime(raw: String?): String {
    val base = raw?.substringBefore(';')?.trim() ?: return "application/octet-stream"
    return if (base.length <= MIME_MAX && MIME.matches(base)) base else "application/octet-stream"
  }

  /** The cleaned title: blank is none, at most [TITLE_MAX] characters. */
  fun title(raw: String?): String? = raw?.trim()?.takeIf { it.isNotEmpty() }?.let { cut(it, TITLE_MAX) }

  /** The text when the WHOLE text is one http(s) URL (a link share), else null. */
  fun urlOf(text: String): String? = text.trim().takeIf { it.length <= URL_MAX && URL_TEXT.matches(it) }

  fun isoTime(epochMillis: Long): String = Instant.ofEpochMilli(epochMillis).toString()
}
