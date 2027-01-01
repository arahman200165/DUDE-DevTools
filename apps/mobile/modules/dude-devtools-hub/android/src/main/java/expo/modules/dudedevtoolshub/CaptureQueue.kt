package expo.modules.dudedevtoolshub

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException

/**
 * The SaveSphere capture queue as the Kotlin upload worker reads and writes it (32-SS3, Milestone 903, PD-184, PD-186). The specification is `apps/mobile/src/savesphere/capture/format.ts`:
 * the share intake (Kotlin), the capture screen and its foreground runner (JavaScript) and this worker share these files and never a lock, so every name, field and limit here is equal to
 * the one `parseEnvelope`, `parseQueueStatus`, `parseUploadState` and `parseFailedMarker` read. Plain JVM plus `org.json`: no Android class, so `CaptureQueueTest` runs all of it.
 *
 * The worker reads `envelope.json` (never writes it) and writes `state.json`, `upload-state.json` and `failed.json`, each atomically (temp file, fsync, rename), so the JavaScript side only
 * ever sees an old file or a whole new one. It never reads or writes anything else, and it never logs a name, a path or a text.
 */
internal object CaptureQueueFormat {
  const val PARTIAL = ".partial"
  const val ENVELOPE = "envelope.json"
  const val STATE = "state.json"
  const val UPLOAD_STATE = "upload-state.json"
  const val FAILED = "failed.json"
  const val VERSION = 1
  /** `CAPTURE_TEXT_MAX_BYTES`: the Hub refuses more than 256 KiB of text. */
  const val TEXT_MAX_BYTES = 256 * 1024
  const val FILES_MAX = 50

  /** A UUIDv7: the capture's directory name and idempotency key (`isUuidV7`). */
  val KEY = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
  private val STAGED_PATH = Regex("^files/[0-9]{3}-[^/\\\\\\u0000-\\u001f]{1,200}$")
  private val SHA256 = Regex("^[0-9a-f]{64}$")
  private val UPLOAD_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
  private val MIME = Regex("^[\\w.+-]+/[\\w.+*-]+(;.*)?$")
  val CHANNELS = setOf("share-android", "quick")
  val STATES = setOf("locally-saved", "pending-upload", "failed")
  val FAILURES = setOf("refused", "too-large", "gave-up")

  fun isStagedRelPath(value: String): Boolean = STAGED_PATH.matches(value)
  fun isUploadId(value: String): Boolean = UPLOAD_ID.matches(value)
  fun isSha256(value: String): Boolean = SHA256.matches(value)
  fun isMime(value: String): Boolean = value.length <= 255 && MIME.matches(value)
}

/** One staged file of a capture; [relPath] is `files/<NNN>-<safe name>` inside the capture directory. */
internal class QueuedFile(val name: String, val mime: String, val size: Long, val sha256: String?, val relPath: String)

/** `envelope.json`: what the Hub is told. The device id is not in it; the poster adds it from the enrollment. */
internal class QueuedEnvelope(
  val key: String, val channel: String, val clientAt: String, val title: String?, val text: String?, val url: String?, val remark: String?, val files: List<QueuedFile>,
  /** `work` when the capture was made on a Work device (PD-193). */
  val account: String? = null,
)

/** `state.json`: the PD-164 status (the same fields and states as `CaptureQueueStatus` in `@dude-devtools/savesphere/capture-queue`). */
internal data class QueueStatus(val state: String, val attempts: Int, val nextAttemptAt: Long?, val failure: String?) {
  companion object { val NEW = QueueStatus("locally-saved", 0, null, null) }
}

/** One entry of `upload-state.json`: the Hub's upload session for a staged file, and whether it completed. */
internal data class UploadRecord(val uploadId: String, val done: Boolean, val blobRef: String?)

/** A complete, readable capture. [failed] is true when `failed.json` exists (it wins over `state.json`, as in the JavaScript store). */
internal class QueuedCapture(val key: String, val dir: File, val envelope: QueuedEnvelope, val status: QueueStatus, val failed: Boolean, val uploads: Map<String, UploadRecord>)

/** A queued file that is gone or no longer the size that was captured: nothing can recover its bytes. */
internal class StagedFileMissingException : IOException("A staged file is missing")

internal class CaptureQueue(val root: File) {
  /** Complete captures (an envelope, no `.partial` marker) whose envelope can be read, oldest first. A damaged capture is skipped: the app shows it with Discard. */
  fun scan(): List<QueuedCapture> {
    val directories = root.listFiles { entry -> entry.isDirectory && CaptureQueueFormat.KEY.matches(entry.name) } ?: return emptyList()
    return directories.sortedBy { it.name }.mapNotNull { load(it.name) }
  }

  fun load(key: String): QueuedCapture? {
    if (!CaptureQueueFormat.KEY.matches(key)) return null
    val dir = File(root, key)
    if (!File(dir, CaptureQueueFormat.ENVELOPE).isFile || File(dir, CaptureQueueFormat.PARTIAL).exists()) return null
    val envelope = try { parseEnvelope(File(dir, CaptureQueueFormat.ENVELOPE).readText(), key) } catch (_: Exception) { return null }
    val base = readOrNull(File(dir, CaptureQueueFormat.STATE)) { parseStatus(it) } ?: QueueStatus.NEW
    val failed = File(dir, CaptureQueueFormat.FAILED).isFile
    val status = if (failed) QueueStatus("failed", base.attempts, null, readOrNull(File(dir, CaptureQueueFormat.FAILED)) { parseFailedFailure(it) } ?: "refused") else base
    val uploads = readOrNull(File(dir, CaptureQueueFormat.UPLOAD_STATE)) { parseUploadState(it) } ?: emptyMap()
    return QueuedCapture(key, dir, envelope, status, failed, uploads)
  }

  fun setStatus(key: String, status: QueueStatus) = writeIn(key, CaptureQueueFormat.STATE, serializeStatus(status))

  fun recordUpload(key: String, relPath: String, record: UploadRecord) {
    val current = readOrNull(File(File(root, key), CaptureQueueFormat.UPLOAD_STATE)) { parseUploadState(it) } ?: emptyMap()
    writeIn(key, CaptureQueueFormat.UPLOAD_STATE, serializeUploadState(current + (relPath to record)))
  }

  fun dropUpload(key: String, relPath: String) {
    val current = readOrNull(File(File(root, key), CaptureQueueFormat.UPLOAD_STATE)) { parseUploadState(it) } ?: return
    if (relPath !in current) return
    writeIn(key, CaptureQueueFormat.UPLOAD_STATE, serializeUploadState(current - relPath))
  }

  /** `failed.json` then `state.json`, the same two writes as the JavaScript `markFailed`: the capture waits for the owner's Retry or Discard. */
  fun markFailed(key: String, failure: String, code: String, httpStatus: Int?, at: Long, status: QueueStatus) {
    writeIn(key, CaptureQueueFormat.FAILED, serializeFailed(failure, code, httpStatus, at))
    writeIn(key, CaptureQueueFormat.STATE, serializeStatus(status))
  }

  /** The directory goes only after a 2xx receipt. */
  fun remove(key: String) { if (CaptureQueueFormat.KEY.matches(key)) File(root, key).deleteRecursively() }

  /** The staged file inside the capture directory: a regular file of exactly the captured size, or [StagedFileMissingException]. */
  fun stagedFile(capture: QueuedCapture, file: QueuedFile): File {
    val resolved = try { File(capture.dir, file.relPath).toPath().toRealPath().toFile() } catch (_: Exception) { throw StagedFileMissingException() }
    val base = try { capture.dir.toPath().toRealPath().toFile() } catch (_: Exception) { throw StagedFileMissingException() }
    if (!resolved.isFile || !resolved.path.startsWith(base.path + File.separator) || resolved.length() != file.size) throw StagedFileMissingException()
    return resolved
  }

  /** A write into a capture the owner discarded meanwhile must fail instead of re-creating the directory. */
  private fun writeIn(key: String, name: String, text: String) {
    val dir = File(root, key)
    if (!dir.isDirectory) throw IOException("Capture directory is gone")
    writeAtomically(File(dir, name), text)
  }

  private fun <T> readOrNull(file: File, parse: (String) -> T): T? = try { if (file.isFile) parse(file.readText()) else null } catch (_: Exception) { null }

  companion object {
    /** Strict like `parseEnvelope`: the three older spellings (`key`, `createdAt`, `subject`) are read, unknown fields are ignored, anything else invalid throws. */
    fun parseEnvelope(text: String, key: String): QueuedEnvelope {
      val json = JSONObject(text)
      require(json.optInt("version", -1) == CaptureQueueFormat.VERSION) { "version" }
      val stated = if (json.has("idempotencyKey")) json.optString("idempotencyKey") else if (json.has("key")) json.optString("key") else null
      require(stated == null || stated == key) { "key-mismatch" }
      require(CaptureQueueFormat.KEY.matches(key)) { "key" }
      val channel = json.optString("channel", "")
      require(channel in CaptureQueueFormat.CHANNELS) { "channel" }
      val clientAt = if (json.has("clientAt")) json.optString("clientAt") else json.optString("createdAt", "")
      require(clientAt.length in 1..40 && runCatching { java.time.Instant.parse(clientAt) }.isSuccess) { "client-at" }
      fun optional(field: String, max: Int): String? {
        if (!json.has(field) || json.isNull(field)) return null
        val value = json.get(field)
        require(value is String && value.length <= max) { field }
        return value.ifEmpty { null }
      }
      val title = if (json.has("title")) optional("title", 300) else optional("subject", 300)
      val text = optional("text", 256 * 1024 * 4)
      val url = optional("url", 8192)
      val remark = optional("remark", 4000)
      val filesJson = json.optJSONArray("files") ?: JSONArray()
      require(filesJson.length() <= CaptureQueueFormat.FILES_MAX) { "files" }
      val seen = HashSet<String>()
      val files = (0 until filesJson.length()).map { index ->
        val entry = filesJson.getJSONObject(index)
        val name = entry.getString("name")
        val mime = entry.getString("mime")
        val size = entry.getLong("size")
        val sha256 = if (!entry.has("sha256") || entry.isNull("sha256")) null else entry.getString("sha256")
        val relPath = entry.getString("relPath")
        require(name.isNotEmpty() && name.length <= 512 && CaptureQueueFormat.isMime(mime) && size >= 0 && (sha256 == null || CaptureQueueFormat.isSha256(sha256)) && CaptureQueueFormat.isStagedRelPath(relPath) && seen.add(relPath)) { "file" }
        QueuedFile(name, mime, size, sha256, relPath)
      }
      val account = if (json.optString("account", "") == "work") "work" else null
      return QueuedEnvelope(key, channel, clientAt, title, text, url, remark, files, account)
    }

    fun parseStatus(text: String): QueueStatus {
      val json = JSONObject(text)
      val state = json.getString("state")
      require(state in CaptureQueueFormat.STATES) { "state" }
      val attempts = json.getInt("attempts")
      require(attempts >= 0) { "attempts" }
      val next = if (!json.has("nextAttemptAt") || json.isNull("nextAttemptAt")) null else json.getDouble("nextAttemptAt").toLong()
      val failure = if (!json.has("failure") || json.isNull("failure")) null else json.getString("failure")
      require(failure == null || failure in CaptureQueueFormat.FAILURES) { "failure" }
      return QueueStatus(state, attempts, next, failure)
    }

    fun serializeStatus(status: QueueStatus): String = JSONObject()
      .put("version", CaptureQueueFormat.VERSION).put("state", status.state).put("attempts", status.attempts)
      .put("nextAttemptAt", status.nextAttemptAt ?: JSONObject.NULL).put("failure", status.failure ?: JSONObject.NULL).toString()

    fun parseUploadState(text: String): Map<String, UploadRecord> {
      val json = JSONObject(text)
      require(!json.has("version") || json.getInt("version") == CaptureQueueFormat.VERSION) { "shape" }
      val uploads = json.optJSONObject("uploads") ?: return emptyMap()
      val result = LinkedHashMap<String, UploadRecord>()
      for (relPath in uploads.keys()) {
        val entry = uploads.getJSONObject(relPath)
        val id = entry.getString("uploadId")
        require(CaptureQueueFormat.isStagedRelPath(relPath) && CaptureQueueFormat.isUploadId(id)) { "upload-record" }
        val blobRef = if (entry.has("blobRef") && !entry.isNull("blobRef")) entry.getString("blobRef").takeIf { it.length <= 256 } else null
        result[relPath] = UploadRecord(id, entry.optBoolean("done", false), blobRef)
      }
      return result
    }

    fun serializeUploadState(uploads: Map<String, UploadRecord>): String {
      val records = JSONObject()
      for ((relPath, record) in uploads) {
        val entry = JSONObject().put("uploadId", record.uploadId).put("done", record.done)
        if (record.blobRef != null) entry.put("blobRef", record.blobRef)
        records.put(relPath, entry)
      }
      return JSONObject().put("version", CaptureQueueFormat.VERSION).put("uploads", records).toString()
    }

    /** `failed.json` carries the closed `failure` class, the HTTP status the Hub refused with, a closed `code` of the cause and the time; never a message and never content. */
    fun serializeFailed(failure: String, code: String, httpStatus: Int?, at: Long): String {
      val json = JSONObject().put("version", CaptureQueueFormat.VERSION).put("failure", failure).put("code", code).put("at", at)
      if (httpStatus != null) json.put("status", httpStatus)
      return json.toString()
    }

    /** The failure class a `failed.json` states; a missing one is read from the status (413 is `too-large`, anything else `refused`), as `parseFailedMarker` does. */
    fun parseFailedFailure(text: String): String {
      val json = JSONObject(text)
      val failure = json.optString("failure", "")
      if (failure in CaptureQueueFormat.FAILURES) return failure
      return if (json.optInt("status", 0) == 413) "too-large" else "refused"
    }
  }
}
