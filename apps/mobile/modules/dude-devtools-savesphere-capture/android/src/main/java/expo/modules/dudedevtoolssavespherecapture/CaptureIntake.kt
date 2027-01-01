package expo.modules.dudedevtoolssavespherecapture

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.security.MessageDigest
import java.security.SecureRandom

/** One thing a share handed over: a content stream with whatever the sender said about it. The Android adapter builds these from the intent; the tests build them from memory. */
interface IntakeSource {
  val name: String?
  val mime: String?
  /** The size the provider declared, or -1 when it did not say. */
  val declaredSize: Long
  /** A new stream over the content, or null when it cannot be opened. The caller closes it. */
  fun open(): InputStream?
}

class IntakeRequest(val text: String?, val subject: String?, val sources: List<IntakeSource>, val fallbackMime: String? = null)

/** [key] is null when nothing could be kept (the directory is gone then). [failureReasons] are closed codes, never an error message or a name. */
class IntakeResult(val key: String?, val files: Int, val bytes: Long, val failureReasons: List<String>) {
  val failures: Int get() = failureReasons.size
}

/**
 * The share intake as a plain-JVM unit (32-SS3, Milestone 902, PD-186): copies a share into `<root>/<key>/` in the queue format and returns. The format and the order of writes are the
 * contract with `format.ts` and the upload worker:
 *
 *  1. the directory `<key>/` and an EMPTY `.partial` marker (a kill from here on leaves only an incomplete capture that is never counted and is swept after an hour);
 *  2. every file streamed through a 64 KiB buffer into `files/<NNN>-<safe name>`, its SHA-256 computed in the same loop, `fsync` per file (memory stays flat for any size);
 *  3. `envelope.json` written LAST to a temporary file, fsynced and moved into place atomically;
 *  4. the marker removed. With the envelope present and no marker the capture is COMPLETE.
 *
 * It copies the bytes on the calling thread, so the share activity stays alive until the copy ends (the read grant of a share dies with its activity). It has no size cap beyond free space,
 * no network, no logging, and keeps no content in an exception message. A file that cannot be copied is recorded as a closed `failures` code and the rest is kept.
 */
class CaptureIntake(
  private val root: File,
  private val clock: () -> Long = System::currentTimeMillis,
  private val random: SecureRandom = SecureRandom(),
  private val freeSpace: (File) -> Long = { it.usableSpace },
) {
  /** @throws IOException when the queue itself cannot be written (no space for the marker or the envelope); the directory is removed first. */
  fun ingest(request: IntakeRequest): IntakeResult {
    var text = request.text?.takeIf { it.isNotBlank() }
    val title = CaptureFormat.title(request.subject)
    val failures = ArrayList<Pair<String, String>>()
    if (text != null && text.length > CaptureFormat.TEXT_ENVELOPE_MAX_CHARS) {
      // The envelope parser could not read it; Android's intent size limit makes this unreachable for a real share.
      failures.add("text" to "text-too-large")
      text = null
    }
    // A share that is one link carries it as the URL (a bookmark on the Hub); the same characters are not stored twice as text.
    val url = text?.let(CaptureFormat::urlOf)
    if (url != null) text = null
    val sources = request.sources.take(CaptureFormat.FILES_MAX)
    // One entry however many were dropped (an exported activity must not resolve the name of every stream a sender lists).
    if (request.sources.size > CaptureFormat.FILES_MAX) failures.add("more files" to "too-many-files")
    if (text == null && url == null && sources.isEmpty()) return IntakeResult(null, 0, 0, failures.map { it.second })

    val startedAt = clock()
    val key = CaptureFormat.newKey(startedAt, random)
    val dir = File(root, key)
    try {
      val filesDir = File(dir, CaptureFormat.FILES)
      if (!filesDir.mkdirs()) throw IOException("queue")
      // Marker first: until the envelope is moved into place this directory is an incomplete copy.
      FileOutputStream(File(dir, CaptureFormat.PARTIAL)).use { it.fd.sync() }

      val entries = JSONArray()
      var total = 0L
      sources.forEachIndexed { index, source ->
        val shownName = CaptureFormat.displayName(source.name)
        val relPath = CaptureFormat.stagedRelPath(index, source.name ?: "")
        val target = File(dir, relPath)
        val reason = try {
          if (source.declaredSize > 0 && source.declaredSize > freeSpace(dir) - CaptureFormat.FREE_SPACE_RESERVE_BYTES) "not-enough-space"
          else {
            val input = source.open() ?: throw IOException("open")
            val copied = input.use { copyWithHash(it, target) }
            total += copied.size
            entries.put(
              JSONObject().put("name", shownName).put("mime", CaptureFormat.normalizeMime(source.mime ?: request.fallbackMime))
                .put("size", copied.size).put("sha256", copied.sha256).put("relPath", relPath),
            )
            null
          }
        } catch (error: SecurityException) { "unreadable" } catch (error: java.io.FileNotFoundException) { "unreadable" } catch (error: Exception) { "io-error" }
        if (reason != null) {
          target.delete()
          failures.add(shownName to reason)
        }
      }

      if (text == null && url == null && entries.length() == 0) {
        removeTree(dir)
        return IntakeResult(null, 0, 0, failures.map { it.second })
      }
      val envelope = JSONObject().put("version", CaptureFormat.VERSION).put("idempotencyKey", key).put("channel", CaptureFormat.CHANNEL_SHARE).put("clientAt", CaptureFormat.isoTime(startedAt))
      if (title != null) envelope.put("title", title)
      if (text != null) envelope.put("text", text)
      if (url != null) envelope.put("url", url)
      envelope.put("files", entries)
      // PD-193: a capture made on a Work device is labelled work.
      if (File(root, CaptureFormat.WORK_MARKER).exists()) envelope.put("account", "work")
      if (failures.isNotEmpty()) {
        val list = JSONArray()
        // The parser keeps at most CAPTURE_FILES_MAX failures; the names are the owner's own file names, the reasons closed codes.
        failures.take(CaptureFormat.FILES_MAX).forEach { (name, why) -> list.put(JSONObject().put("name", name).put("reason", why)) }
        envelope.put("failures", list)
      }
      writeAtomically(File(dir, CaptureFormat.ENVELOPE), envelope.toString())
      syncDirectory(dir)
      File(dir, CaptureFormat.PARTIAL).delete()
      syncDirectory(dir)
      return IntakeResult(key, entries.length(), total, failures.map { it.second })
    } catch (error: Throwable) {
      removeTree(dir)
      throw if (error is IOException) error else IOException("capture")
    }
  }

  class Copied(val size: Long, val sha256: String)

  companion object {
    /** Streams [input] into [target] (created or replaced) with a fixed buffer, hashing as it goes, and fsyncs the file before it answers. */
    fun copyWithHash(input: InputStream, target: File): Copied {
      target.parentFile?.mkdirs()
      val digest = MessageDigest.getInstance("SHA-256")
      var size = 0L
      FileOutputStream(target).use { out ->
        val buffer = ByteArray(CaptureFormat.BUFFER_BYTES)
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          out.write(buffer, 0, n)
          digest.update(buffer, 0, n)
          size += n
        }
        out.flush()
        out.fd.sync()
      }
      return Copied(size, digest.digest().joinToString("") { "%02x".format(it) })
    }

    /** temp file, fsync, atomic rename in the same directory: a reader sees no file or the whole one. */
    fun writeAtomically(target: File, content: String) {
      val temp = File(target.parentFile, target.name + ".tmp")
      FileOutputStream(temp).use { it.write(content.toByteArray(Charsets.UTF_8)); it.flush(); it.fd.sync() }
      Files.move(temp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }

    /** Makes a rename or a delete durable where the platform lets a directory be synced; best effort (a platform that refuses still has the file fsyncs above). */
    fun syncDirectory(dir: File) {
      try { FileChannel.open(dir.toPath(), StandardOpenOption.READ).use { it.force(true) } } catch (_: Exception) { /* not supported here */ }
    }

    /** Removes a directory this class created, never following a link out of it. */
    fun removeTree(dir: File) {
      if (!dir.exists()) return
      if (!Files.isSymbolicLink(dir.toPath())) dir.listFiles()?.forEach { removeTree(it) }
      dir.delete()
    }
  }
}
