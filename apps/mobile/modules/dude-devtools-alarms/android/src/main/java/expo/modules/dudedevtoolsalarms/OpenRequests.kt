package expo.modules.dudedevtoolsalarms

import java.util.concurrent.atomic.AtomicReference

/**
 * The newest notification deep link, held in PROCESS MEMORY only (the pattern of `LaunchRequests` in the capture module): the trampoline records it BEFORE MainActivity starts and JavaScript pulls it with
 * `takeOpenRequest()` once storage is open, so it survives an OS kill that keeps the task. Only a path that passes [NotifyDeepLink.isValid] is ever stored; a link carries a list path or an item id, never content.
 */
object OpenRequests {
  private val pending = AtomicReference<String?>(null)

  /** Called after a request is recorded while the app runs (the module turns it into an event). Set and cleared by the module. */
  @Volatile var onRequest: (() -> Unit)? = null

  fun post(path: String?): Boolean {
    if (!NotifyDeepLink.isValid(path)) return false
    pending.set(path)
    try { onRequest?.invoke() } catch (_: Exception) { /* the pull on the next foreground still finds it */ }
    return true
  }

  fun take(): String? = pending.getAndSet(null)

  internal fun reset() { pending.set(null); onRequest = null }
}
