package expo.modules.dudedevtoolsink

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A scripted ML Kit stand-in: counts every call so a test can prove that nothing ran before consent. */
private class FakePort : InkRecognitionPort {
  var downloadedAnswer: Boolean? = false
  var statusError: String? = null
  var downloadOk = true
  /** When set, a started download waits until `finishDownload()`. */
  var holdDownload = false
  var held: ((Boolean, String?) -> Unit)? = null
  var checks = 0
  var downloads = 0
  val lines = ArrayList<List<InputStroke>>()
  val preContexts = ArrayList<String>()
  val areas = ArrayList<Pair<Float, Float>>()
  var answers: MutableList<List<RecognizedCandidate>> = ArrayList()
  var recognizeError: String? = null

  override fun isModelDownloaded(done: (Boolean?, String?) -> Unit) {
    checks++
    done(if (statusError == null) downloadedAnswer else null, statusError)
  }

  override fun downloadModel(done: (Boolean, String?) -> Unit) {
    downloads++
    if (holdDownload) { held = done; return }
    if (downloadOk) downloadedAnswer = true
    done(downloadOk, if (downloadOk) null else "failed")
  }

  fun finishDownload(ok: Boolean) {
    if (ok) downloadedAnswer = true
    held!!.invoke(ok, if (ok) null else "failed")
    held = null
  }

  override fun recognizeLine(strokes: List<InputStroke>, preContext: String, writingWidth: Float, writingHeight: Float, done: (List<RecognizedCandidate>?, String?) -> Unit) {
    lines.add(strokes)
    preContexts.add(preContext)
    areas.add(writingWidth to writingHeight)
    if (recognizeError != null) return done(null, recognizeError)
    done(if (answers.isEmpty()) emptyList() else answers.removeAt(0), null)
  }
}

private fun cand(text: String) = RecognizedCandidate(text, 0.5f)

class HandwritingServiceTest {
  private var now = 1_000_000L
  private val port = FakePort()
  private val service = HandwritingService(port, { now }, downloadRetryMs = 60_000L)

  private fun statusOf(): RecognizerStatus { var out: RecognizerStatus? = null; service.status { out = it }; return out!! }
  private fun downloadOf(): RecognizerStatus { var out: RecognizerStatus? = null; service.downloadModel { out = it }; return out!! }
  private fun recognizeOf(json: String): RecognitionOutcome { var out: RecognitionOutcome? = null; service.recognize(json) { out = it }; return out!! }

  private fun twoLineJson() = """{"width":600,"height":400,"strokes":[
    {"id":"a","startTime":0,"x":[0,30],"y":[10,40],"t":[0,10]},
    {"id":"b","startTime":100,"x":[0,30],"y":[210,240],"t":[0,10]}]}""".trimIndent()

  @Test fun beforeConsentNothingReachesTheEngineAndTheAnswerIsNeedsConsent() {
    assertEquals("needs-consent", statusOf().state)
    assertEquals("needs-consent", downloadOf().state)
    val outcome = recognizeOf(twoLineJson())
    assertEquals("needs-consent", (outcome as RecognitionOutcome.Failure).code)
    assertEquals(0, port.checks)
    assertEquals(0, port.downloads)
    assertEquals(0, port.lines.size)
  }

  @Test fun declinedIsUnavailableWithAReasonAndNeverTouchesTheEngine() {
    assertTrue(service.setConsent("declined"))
    val status = statusOf()
    assertEquals("unavailable", status.state)
    assertEquals("declined", status.reason)
    assertEquals("unavailable", downloadOf().state)
    assertEquals("declined", (recognizeOf(twoLineJson()) as RecognitionOutcome.Failure).code)
    assertEquals(0, port.checks + port.downloads + port.lines.size)
  }

  @Test fun anUnknownConsentWordIsRefusedAndChangesNothing() {
    assertFalse(service.setConsent("yes"))
    assertEquals(ModelConsent.UNSET, service.consent())
  }

  @Test fun acceptedWithTheModelOnTheDeviceIsReadyWithoutADownload() {
    service.setConsent("accepted")
    port.downloadedAnswer = true
    assertEquals("ready", statusOf().state)
    assertEquals("ready", statusOf().state)
    assertEquals(1, port.checks)
    assertEquals(0, port.downloads)
  }

  @Test fun acceptedWithoutTheModelStartsTheDownloadAndSharesOneInFlight() {
    service.setConsent("accepted")
    port.holdDownload = true
    val first = ArrayList<RecognizerStatus>()
    service.status { first.add(it) }
    service.status { first.add(it) }
    // The second call sees the download in flight and answers at once; the first answers when it finishes.
    assertEquals(listOf("downloading"), first.map { it.state })
    assertEquals(1, port.downloads)
    var accepted: RecognizerStatus? = null
    service.downloadModel { accepted = it }
    assertEquals(1, port.downloads)
    port.finishDownload(true)
    assertEquals("ready", accepted!!.state)
    assertEquals("ready", first.last().state)
    assertEquals("ready", statusOf().state)
  }

  @Test fun theAcceptTapDownloadsAndAnswersWithTheStatusAfterIt() {
    service.setConsent("accepted")
    assertEquals("ready", downloadOf().state)
    assertEquals(1, port.downloads)
    assertEquals("ready", downloadOf().state)
    assertEquals(1, port.downloads)
  }

  @Test fun aFailedDownloadIsUnavailableAndIsRetriedOnlyAfterTheDelay() {
    service.setConsent("accepted")
    port.downloadOk = false
    val first = downloadOf()
    assertEquals("unavailable", first.state)
    assertEquals("download-failed", first.reason)
    assertEquals("download-failed", statusOf().reason)
    assertEquals(1, port.downloads)
    now += 59_000
    assertEquals("download-failed", statusOf().reason)
    assertEquals(1, port.downloads)
    now += 2_000
    port.downloadOk = true
    // The retry runs (the fake finishes at once, so the status after it is ready).
    assertEquals("ready", statusOf().state)
    assertEquals(2, port.downloads)
  }

  @Test fun aFailingModelCheckIsUnavailable() {
    service.setConsent("accepted")
    port.statusError = "failed"
    val status = statusOf()
    assertEquals("unavailable", status.state)
    assertEquals("status-failed", status.reason)
    assertEquals(0, port.downloads)
  }

  @Test fun recognizeReadsEachLineInOrderWithThePreviousLineAsPreContext() {
    service.setConsent("accepted")
    port.downloadedAnswer = true
    port.answers = mutableListOf(listOf(cand("Hello world, this is a long first line")), listOf(cand("second")))
    val outcome = recognizeOf(twoLineJson()) as RecognitionOutcome.Lines
    assertEquals(listOf("Hello world, this is a long first line", "second"), outcome.lines)
    assertEquals(listOf(listOf("a"), listOf("b")), outcome.strokeIds)
    assertEquals(2, port.lines.size)
    assertEquals(listOf("a"), port.lines[0].map { it.id })
    assertEquals(listOf("b"), port.lines[1].map { it.id })
    assertEquals("", port.preContexts[0])
    assertEquals("this is a long first line".takeLast(HandwritingService.PRE_CONTEXT_CHARS), port.preContexts[1])
    assertEquals(600f, port.areas[0].first, 0f)
    assertTrue(port.areas[0].second in 8f..400f)
  }

  @Test fun readingNothingIsAnEmptyListAndBlankLinesAreDropped() {
    service.setConsent("accepted")
    port.downloadedAnswer = true
    port.answers = mutableListOf(listOf(cand("   ")), emptyList<RecognizedCandidate>())
    val outcome = recognizeOf(twoLineJson()) as RecognitionOutcome.Lines
    assertEquals(emptyList<String>(), outcome.lines)
  }

  @Test fun anInvalidRequestIsRefusedBeforeTheEngine() {
    service.setConsent("accepted")
    port.downloadedAnswer = true
    assertEquals("invalid", (recognizeOf("{") as RecognitionOutcome.Failure).code)
    assertEquals("empty", (recognizeOf("""{"strokes":[],"width":1,"height":1}""") as RecognitionOutcome.Failure).code)
    assertEquals(0, port.lines.size)
  }

  @Test fun withoutTheModelRecognizeIsNotReadyAndNeverDownloads() {
    service.setConsent("accepted")
    assertEquals("not-ready", (recognizeOf(twoLineJson()) as RecognitionOutcome.Failure).code)
    assertEquals(0, port.downloads)
    assertEquals(0, port.lines.size)
  }

  @Test fun anEngineFailureIsAClosedFailedCode() {
    service.setConsent("accepted")
    port.downloadedAnswer = true
    port.recognizeError = "failed"
    assertEquals("failed", (recognizeOf(twoLineJson()) as RecognitionOutcome.Failure).code)
  }

  @Test fun candidateSelectionTakesTheFirstNonBlankCleanedTextAndCapsItsLength() {
    assertEquals("a b", CandidateSelector.pick(listOf(cand(" \n "), cand("a\u0000 \t b "), cand("c"))))
    assertEquals("", CandidateSelector.pick(null))
    assertEquals("", CandidateSelector.pick(emptyList()))
    assertEquals(CandidateSelector.MAX_LINE_CHARS, CandidateSelector.clean("x".repeat(5_000)).length)
    assertNull(RecognizerStatus("ready").modelBytes)
    assertEquals(mapOf("state" to "ready", "modelBytes" to null, "reason" to null), RecognizerStatus("ready").toMap())
  }
}
