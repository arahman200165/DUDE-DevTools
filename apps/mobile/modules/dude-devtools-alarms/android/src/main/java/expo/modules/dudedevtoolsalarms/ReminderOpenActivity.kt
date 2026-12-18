package expo.modules.dudedevtoolsalarms

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * The trampoline of the reminder notification's content intent. Not exported, no UI, `noHistory`. The data is `dude-devtools-reminder://open<path>`; the path (and ONLY the path: a query or a fragment refuses the
 * link) must pass [NotifyDeepLink.isValid], the same rule as the portable `isNotifyDeepLink`, before it is recorded in [OpenRequests]; anything else just finishes. It then opens the app's launcher activity, and
 * JavaScript pulls the path after the app is unlocked and its storage is open. The notification said nothing about the item, and neither does the link.
 */
class ReminderOpenActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val data = intent?.data
    if (data != null && data.scheme == ReminderNotifier.OPEN_SCHEME && data.host == "open" && data.query == null && data.fragment == null && OpenRequests.post(data.path)) {
      packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)) }
    }
    finish()
  }
}
