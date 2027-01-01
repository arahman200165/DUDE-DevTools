package expo.modules.dudedevtoolshub

import org.json.JSONArray
import org.json.JSONObject

/** What one pass over the queue did. Nothing in it is content: counts, a closed block reason and a time. */
internal class RunSummary(val uploaded: Int, val failed: Int, val retrying: Int, val blocked: BlockReason?, val stopped: Boolean, val nextWakeAt: Long?)

/**
 * The upload loop of the capture worker (32-SS3, Milestone 903, PD-184, PD-186), pure over its injected [hub], [queue] and clock, so a JVM test drives every branch with a fake Hub.
 *
 * It takes the complete, due captures of the queue oldest first, one at a time. Each staged file goes through the resumable upload routes (the session id is written to
 * `upload-state.json` the moment it exists, so a kill resumes the SAME session and only the missing chunks are sent; each chunk carries its SHA-256), then the capture is posted with the
 * SAME idempotency key on every attempt: any 2xx is done (`duplicate: true` included, which is how a lost receipt is replayed), and only then is the directory removed. It re-scans the queue
 * until nothing due is left, so a capture that arrives during the run is picked up by it.
 *
 * Failures follow PD-186 through [CaptureVerdicts]: a device-level refusal (401, 403, a refused key, a moved authority, a stale pin) ends the run with the queue kept and nothing counted; a
 * 4xx for ONE capture marks that capture failed and the run goes on; a network failure or a 5xx backs off through `state.json` and ends the run. [isStopped] is checked between every call, and
 * the worker cancels the blocking call itself when it is stopped.
 */
internal class CaptureUploadEngine(
  private val queue: CaptureQueue,
  private val hub: CaptureHubPort,
  private val deviceId: String,
  private val now: () -> Long = System::currentTimeMillis,
  private val random: () -> Double = Math::random,
  private val isStopped: () -> Boolean = { false },
  private val sleep: (Long) -> Unit = Thread::sleep,
  /** A capture left the queue (a receipt arrived) or changed state: the widget count may have changed. */
  private val onQueueChanged: () -> Unit = {},
) {
  companion object {
    /** Tries per Hub call inside one run before the attempt counts as failed (a dropped connection, overload). */
    const val CALL_ATTEMPTS = 3
    private const val CALL_BASE_DELAY_MS = 500L
    private const val CALL_MAX_DELAY_MS = 15_000L
    /** Rounds of "send what is missing, complete again" after a 409 on complete (`uploadFileResumable` allows 3). */
    private const val REPAIRS = 3
  }

  private sealed class Outcome {
    object Sent : Outcome()
    object Failed : Outcome()
    object Gone : Outcome()
    class Retry(val stop: Boolean) : Outcome()
    class Blocked(val reason: BlockReason) : Outcome()
    object Stopped : Outcome()
  }

  fun run(): RunSummary {
    var uploaded = 0
    var failed = 0
    var retrying = 0
    val tried = HashSet<String>()
    var blocked: BlockReason? = null
    var stopped = false
    loop@ while (true) {
      if (isStopped()) { stopped = true; break }
      val due = queue.scan().filter { it.key !in tried && !it.failed && CaptureQueueMachine.isDue(it.status, now()) }
      if (due.isEmpty()) break
      for (capture in due) {
        if (isStopped()) { stopped = true; break@loop }
        tried += capture.key
        when (val outcome = send(capture)) {
          is Outcome.Sent -> uploaded += 1
          is Outcome.Failed -> failed += 1
          is Outcome.Gone -> Unit
          is Outcome.Retry -> { retrying += 1; if (outcome.stop) break@loop }
          is Outcome.Blocked -> { blocked = outcome.reason; break@loop }
          is Outcome.Stopped -> { stopped = true; break@loop }
        }
      }
    }
    return RunSummary(uploaded, failed, retrying, blocked, stopped, nextWake())
  }

  /** The earliest `nextAttemptAt` of a capture that waits for its backoff, or null. */
  private fun nextWake(): Long? = queue.scan().filter { !it.failed && it.status.state != "failed" }.mapNotNull { it.status.nextAttemptAt }.minOrNull()

  private fun <T> retrying(what: () -> T): T {
    var attempt = 1
    while (true) {
      if (isStopped()) throw RunStoppedException()
      try { return what() } catch (error: Throwable) {
        // A call cancelled because the worker was stopped fails like a network error: it is the stop that is reported.
        if (isStopped()) throw RunStoppedException()
        if (attempt >= CALL_ATTEMPTS || !CaptureVerdicts.isTransient(error)) throw error
        sleep(minOf(CALL_MAX_DELAY_MS, CALL_BASE_DELAY_MS * (1L shl (attempt - 1))))
        attempt += 1
      }
    }
  }

  private fun send(capture: QueuedCapture): Outcome {
    val key = capture.key
    var step = Step.UPLOAD
    var resumed = false
    var currentFile: String? = null
    try {
      val text = capture.envelope.text
      if (text != null && text.toByteArray(Charsets.UTF_8).size > CaptureQueueFormat.TEXT_MAX_BYTES) throw CaptureRefusalException("too-large", "text-too-large")
      queue.setStatus(key, CaptureQueueMachine.attemptStarted(capture.status))
      val uploadIds = ArrayList<String>()
      for (file in capture.envelope.files) {
        val record = capture.uploads[file.relPath]
        if (record != null && record.done) { uploadIds += record.uploadId; continue }
        // The staged copy must still be what was captured; if it is gone nothing can recover the bytes, so the capture fails for the owner to see.
        val staged = try { queue.stagedFile(capture, file) } catch (_: StagedFileMissingException) { throw CaptureRefusalException("refused", "staged-file-missing") }
        currentFile = file.relPath
        resumed = record != null
        val done = uploadFile(key, file, staged, record)
        uploadIds += done.uploadId
      }
      currentFile = null
      step = Step.POST
      // The SAME key on every attempt: a retry, or a replay after a lost answer, returns the first receipt (200, `duplicate: true`) and creates nothing new.
      retrying { hub.postCapture(wireEnvelope(capture.envelope, uploadIds)) }
      // Any 2xx is done; the directory goes only now. If removing it fails the next run posts the same key again and gets the replay.
      runCatching { queue.remove(key) }
      onQueueChanged()
      return Outcome.Sent
    } catch (error: Throwable) {
      return failure(key, error, step, resumed, currentFile)
    }
  }

  private class Uploaded(val uploadId: String, val blobRef: String)

  /** One staged file: resume the session the queue kept (only the missing chunks go out), or open a new one, then complete. */
  private fun uploadFile(key: String, file: QueuedFile, staged: java.io.File, record: UploadRecord?): Uploaded {
    var session: UploadSessionInfo? = null
    if (record != null) {
      // A session the Hub lost (404, 410) or that can no longer take chunks is replaced inline; it does not count as a failed attempt.
      session = try { retrying { hub.uploadStatus(record.uploadId) } } catch (error: HubStatusException) {
        if (error.status == 404 || error.status == 410) null else throw error
      }
      if (session != null && (session.size != file.size || session.state !in setOf("open", "completing", "complete"))) session = null
    }
    if (session == null) {
      if (record != null) queue.dropUpload(key, file.relPath)
      session = retrying { hub.createUpload(file.size, file.sha256, file.mime, file.name) }
      // The session id is kept the moment it exists: a kill from here on resumes THIS session.
      queue.recordUpload(key, file.relPath, UploadRecord(session.uploadId, false, null))
    }
    val id = session.uploadId
    if (session.state == "complete" && session.blobRef != null) return finished(key, file, id, session.blobRef!!)
    if (session.state == "open") sendMissing(session, staged)
    var repairs = 0
    var current = session
    while (true) {
      try {
        val blobRef = retrying { hub.completeUpload(id) }
        return finished(key, file, id, blobRef)
      } catch (error: HubStatusException) {
        // A 409 while the session is still open means the Hub lost or rejected a stored chunk: ask what is missing now, send it, and complete again.
        if (error.status != 409 || repairs >= REPAIRS) throw error
        repairs += 1
        current = retrying { hub.uploadStatus(id) }
        if (current.state != "open") throw UploadAbandonedException("The upload is ${current.state}")
        sendMissing(current, staged)
      }
    }
  }

  private fun finished(key: String, file: QueuedFile, uploadId: String, blobRef: String): Uploaded {
    queue.recordUpload(key, file.relPath, UploadRecord(uploadId, true, blobRef))
    return Uploaded(uploadId, blobRef)
  }

  private fun sendMissing(session: UploadSessionInfo, staged: java.io.File) {
    for (index in 0 until session.chunkCount) {
      if (session.has(index)) continue
      if (isStopped()) throw RunStoppedException()
      val offset = index.toLong() * session.chunkSize
      val length = minOf(session.chunkSize, session.size - offset)
      retrying { hub.putChunk(session.uploadId, index, staged, offset, length) }
    }
  }

  private fun failure(key: String, error: Throwable, step: Step, resumed: Boolean, currentFile: String?): Outcome {
    // The owner discarded the capture (or it was sent) while the attempt ran.
    val capture = queue.load(key) ?: return Outcome.Gone
    val verdict = CaptureVerdicts.classify(if (isStopped() && error !is RunStoppedException && error is java.io.IOException) RunStoppedException() else error, step, resumed)
    try {
      when (verdict) {
        is Verdict.Stopped -> { queue.setStatus(key, CaptureQueueMachine.paused(capture.status)); return Outcome.Stopped }
        is Verdict.Blocked -> { queue.setStatus(key, CaptureQueueMachine.paused(capture.status)); return Outcome.Blocked(verdict.reason) }
        is Verdict.Permanent -> {
          queue.markFailed(key, verdict.failure, verdict.code, verdict.status, now(), CaptureQueueMachine.refused(capture.status, verdict.failure))
          onQueueChanged()
          return Outcome.Failed
        }
        is Verdict.Retry -> {
          if (verdict.dropUploads) {
            if (currentFile != null) queue.dropUpload(key, currentFile) else capture.uploads.keys.forEach { queue.dropUpload(key, it) }
          }
          queue.setStatus(key, CaptureQueueMachine.attemptFailed(capture.status, now(), random()))
          return Outcome.Retry(verdict.stop)
        }
      }
    } catch (_: java.io.IOException) {
      // The directory vanished under the write (a Discard): nothing is left to record.
      return Outcome.Gone
    }
  }

  /** The body of the capture route (`toWireEnvelope` in `format.ts`): the same key on every attempt, this device as the source, the completed upload ids in file order. */
  private fun wireEnvelope(envelope: QueuedEnvelope, uploadIds: List<String>): JSONObject {
    val source = JSONObject().put("deviceId", deviceId)
    envelope.account?.let { source.put("account", it) }
    val body = JSONObject().put("idempotencyKey", envelope.key).put("channel", envelope.channel).put("source", source).put("clientAt", envelope.clientAt)
    envelope.title?.let { body.put("title", it) }
    envelope.text?.let { body.put("text", it) }
    envelope.url?.let { body.put("url", it) }
    envelope.remark?.let { body.put("remark", it) }
    if (uploadIds.isNotEmpty()) body.put("files", JSONArray(uploadIds))
    return body
  }
}
