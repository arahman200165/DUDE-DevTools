package expo.modules.dudedevtoolssecurescreen

import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * `FLAG_SECURE` for the vault screens (32-SS5, Milestone 1042, PD-261). JavaScript names a screen by an owner id and asks `acquire` when the screen is focused and `release` when it leaves; the controller counts owners
 * so nested secure screens do not clear each other. Both functions answer whether the window is now in the state asked for (read back from the window), and `acquire` answering false means the screen must not show
 * its content. `copySensitive` writes a one-time link to the clipboard marked sensitive (32-SS6, Milestone 1085). Nothing crosses the bridge but an owner id, that link and a boolean. The module has no
 * permission, component, network or log.
 */
class DudeDevToolsSecureScreenModule : Module() {
  private val controller = SecureScreenController { appContext.currentActivity?.let { ActivityWindow(it) } }

  override fun definition() = ModuleDefinition {
    Name("DudeDevToolsSecureScreen")

    // The activity is recreated by a configuration change or after the process is restored: its new window has no flag, so it is applied again when the activity comes back to the foreground.
    OnActivityEntersForeground { controller.reapply() }
    OnDestroy { appContext.currentActivity?.runOnUiThread { controller.releaseAll() } }

    AsyncFunction("acquire") { owner: String -> controller.acquire(owner) }.runOnQueue(Queues.MAIN)
    AsyncFunction("release") { owner: String -> controller.release(owner) }.runOnQueue(Queues.MAIN)
    /** A fresh read of the window, for the screen's own check after a resume. */
    AsyncFunction("reapply") { controller.reapply() }.runOnQueue(Queues.MAIN)
    AsyncFunction("copySensitive") { text: String -> appContext.reactContext?.let { SensitiveClipboard.copy(it, text) } ?: false }.runOnQueue(Queues.MAIN)
  }
}
