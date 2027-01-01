package expo.modules.dudedevtoolsink

/** What the owner decided about the model download (the persisted setting `savesphere.ink:handwritingModelConsent`; JavaScript owns it and tells this module through `setConsent`). */
enum class ModelConsent(val word: String) {
  UNSET("unset"), ACCEPTED("accepted"), DECLINED("declined");

  companion object {
    fun parse(word: String?): ModelConsent? = values().firstOrNull { it.word == word }
  }
}

/**
 * What the recognizer can do right now (the four states of `InkRecognizerAvailability` in `@dude-devtools/savesphere`). `modelBytes` is the model's size when the engine reports it (ML Kit does
 * not, so it is null and JavaScript shows a documented approximate figure); `reason` is a closed word for `unavailable` (`declined`, `download-failed`, `status-failed`).
 */
class RecognizerStatus(val state: String, val modelBytes: Long? = null, val reason: String? = null) {
  fun toMap(): Map<String, Any?> = mapOf("state" to state, "modelBytes" to modelBytes, "reason" to reason)
}

class RecognizedCandidate(val text: String, val score: Float?)

/** The answer to a recognize call: lines of text, or a closed failure code (`needs-consent`, `declined`, `not-ready`, `invalid`, `too-large`, `empty`, `failed`). */
sealed class RecognitionOutcome {
  /** [strokeIds] names the strokes of each line, in the same order: "Convert to text" needs to know which text a selection stands for. */
  class Lines(val lines: List<String>, val strokeIds: List<List<String>> = emptyList()) : RecognitionOutcome()
  class Failure(val code: String) : RecognitionOutcome()
}

/**
 * The seam to ML Kit's Digital Ink Recognition (the adapter is `MlKitInkBackend`; a JVM test supplies a fake). Callbacks may arrive on any thread, exactly once. A null result or a non-null error
 * code is a failure (the code is a closed word, never an exception text, which could carry content).
 */
interface InkRecognitionPort {
  /** Local check only: is the English model on this device? Never touches the network. */
  fun isModelDownloaded(done: (downloaded: Boolean?, error: String?) -> Unit)
  /** Starts the model download from Google. Called only after the owner accepted. */
  fun downloadModel(done: (ok: Boolean, error: String?) -> Unit)
  /** Recognizes one line: the strokes in drawing order, the text before it (at most `PRE_CONTEXT_CHARS`) and the writing area. */
  fun recognizeLine(strokes: List<InputStroke>, preContext: String, writingWidth: Float, writingHeight: Float, done: (candidates: List<RecognizedCandidate>?, error: String?) -> Unit)
}

/** Picks and cleans the text of the best candidate (ML Kit lists the best first). Pure. */
object CandidateSelector {
  const val MAX_LINE_CHARS = 1_000

  fun clean(text: String): String {
    val sb = StringBuilder(text.length)
    var space = false
    for (c in text) {
      if (c.isWhitespace() || c < ' ' || c == '\u007f') space = true
      else {
        if (space && sb.isNotEmpty()) sb.append(' ')
        space = false
        sb.append(c)
      }
    }
    return if (sb.length > MAX_LINE_CHARS) sb.substring(0, MAX_LINE_CHARS).trimEnd() else sb.toString()
  }

  /** The first candidate that has text once cleaned, or "" when the engine read nothing. */
  fun pick(candidates: List<RecognizedCandidate>?): String {
    if (candidates == null) return ""
    for (candidate in candidates) {
      val text = clean(candidate.text)
      if (text.isNotEmpty()) return text
    }
    return ""
  }
}

/**
 * The handwriting recognition service of the ink module (32-SS4, Milestone 973, PD-224, PD-235). Pure Kotlin over [InkRecognitionPort]:
 *
 * - **Consent first.** Nothing reaches the port, in particular no download and no model check, until JavaScript called `setConsent("accepted")`. `unset` answers `needs-consent`; `declined`
 *   answers `unavailable` and the Hub recognizes the ink instead (PD-224). The consent word itself is persisted by JavaScript; this object only enforces it.
 * - **The download** starts on `downloadModel` (the Accept tap) and, when the owner has accepted but the model is missing (it was removed, or the first attempt failed), on the next `status`, at most
 *   once per `downloadRetryMs` after a failure. A download in flight is shared by every caller.
 * - **Recognition** parses and validates the request (`RecognitionInputParser`), cuts it into lines (`LineSegmenter`), recognizes them one after another (the previous line's end is the next line's
 *   pre-context) and returns the cleaned text of the best candidate of each non-empty line.
 *
 * Thread-safe: state changes are under one lock and callbacks run outside it.
 */
class HandwritingService(
  private val port: InkRecognitionPort,
  private val clock: () -> Long,
  private val downloadRetryMs: Long = 60_000L,
) {
  companion object {
    const val PRE_CONTEXT_CHARS = 20
    private const val MIN_WRITING_HEIGHT = 8f
  }

  private val lock = Any()
  private var consent = ModelConsent.UNSET
  private var downloaded = false
  private var downloading = false
  private var failedAt: Long? = null
  private val waiters = ArrayList<(RecognizerStatus) -> Unit>()

  fun setConsent(word: String): Boolean {
    val value = ModelConsent.parse(word) ?: return false
    synchronized(lock) { consent = value }
    return true
  }

  fun consent(): ModelConsent = synchronized(lock) { consent }

  private fun gateStatus(): RecognizerStatus? = when (consent) {
    ModelConsent.UNSET -> RecognizerStatus("needs-consent")
    ModelConsent.DECLINED -> RecognizerStatus("unavailable", reason = "declined")
    ModelConsent.ACCEPTED -> null
  }

  fun status(done: (RecognizerStatus) -> Unit) {
    val early = synchronized(lock) {
      gateStatus() ?: when {
        downloaded -> RecognizerStatus("ready")
        downloading -> RecognizerStatus("downloading")
        else -> null
      }
    }
    if (early != null) return done(early)
    port.isModelDownloaded { present, error ->
      if (present == null || error != null) return@isModelDownloaded done(RecognizerStatus("unavailable", reason = "status-failed"))
      if (present) {
        synchronized(lock) { downloaded = true }
        return@isModelDownloaded done(RecognizerStatus("ready"))
      }
      val blocked = synchronized(lock) { failedAt?.let { clock() - it < downloadRetryMs } == true }
      if (blocked) return@isModelDownloaded done(RecognizerStatus("unavailable", reason = "download-failed"))
      startDownload(done)
    }
  }

  /** The Accept tap: starts the download (or joins the one in flight) and answers when it has finished, with the status after it. Refused (the gate's status) without consent. */
  fun downloadModel(done: (RecognizerStatus) -> Unit) {
    val early = synchronized(lock) { gateStatus() ?: if (downloaded) RecognizerStatus("ready") else null }
    if (early != null) return done(early)
    startDownload(done)
  }

  private fun startDownload(done: (RecognizerStatus) -> Unit) {
    val start = synchronized(lock) {
      if (consent != ModelConsent.ACCEPTED) return@synchronized null
      waiters.add(done)
      val first = !downloading
      downloading = true
      first
    }
    if (start == null) return done(gateStatus() ?: RecognizerStatus("unavailable", reason = "declined"))
    if (!start) return
    port.downloadModel { ok, error ->
      val (status, pending) = synchronized(lock) {
        downloading = false
        if (ok && error == null) { downloaded = true; failedAt = null } else failedAt = clock()
        val result = if (downloaded) RecognizerStatus("ready") else RecognizerStatus("unavailable", reason = "download-failed")
        val list = ArrayList(waiters)
        waiters.clear()
        result to list
      }
      for (waiter in pending) waiter(status)
    }
  }

  fun recognize(json: String, done: (RecognitionOutcome) -> Unit) {
    val gate = synchronized(lock) { gateStatus() }
    if (gate != null) return done(RecognitionOutcome.Failure(if (gate.state == "needs-consent") "needs-consent" else "declined"))
    val input = try {
      RecognitionInputParser.parse(json)
    } catch (e: RecognitionInputException) {
      return done(RecognitionOutcome.Failure(e.code))
    }
    val ready = synchronized(lock) { downloaded }
    if (ready) return run(input, done)
    port.isModelDownloaded { present, error ->
      if (present == true && error == null) {
        synchronized(lock) { downloaded = true }
        run(input, done)
      } else done(RecognitionOutcome.Failure("not-ready"))
    }
  }

  private fun run(input: RecognitionInput, done: (RecognitionOutcome) -> Unit) {
    val lines = LineSegmenter.split(input.strokes)
    if (lines.isEmpty()) return done(RecognitionOutcome.Lines(emptyList()))
    val texts = ArrayList<String>()
    val ids = ArrayList<List<String>>()
    fun next(index: Int, previous: String) {
      // A consent revoked mid-run (declined later) stops the run.
      if (synchronized(lock) { consent } != ModelConsent.ACCEPTED) return done(RecognitionOutcome.Failure("declined"))
      if (index >= lines.size) return done(RecognitionOutcome.Lines(texts, ids))
      val line = lines[index]
      val height = Math.min(Math.max(line.height, MIN_WRITING_HEIGHT), Math.max(input.height, MIN_WRITING_HEIGHT))
      port.recognizeLine(line.strokes, previous.takeLast(PRE_CONTEXT_CHARS), input.width, height) { candidates, error ->
        if (candidates == null || error != null) return@recognizeLine done(RecognitionOutcome.Failure("failed"))
        val text = CandidateSelector.pick(candidates)
        if (text.isNotEmpty()) {
          texts.add(text)
          ids.add(line.strokes.map { it.id })
        }
        next(index + 1, if (text.isNotEmpty()) text else previous)
      }
    }
    next(0, "")
  }
}
