package expo.modules.dudedevtoolssecurescreen

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.PersistableBundle

/**
 * Puts a one-time invite or public link on the clipboard marked `EXTRA_IS_SENSITIVE` (32-SS6, Milestone 1085), so Android 13 and later hides it in the copy preview and keyboards do not show it in their
 * clipboard suggestions. Older Android ignores the extra: there is nothing to set there. Write only: nothing reads the clipboard here.
 */
object SensitiveClipboard {
  fun copy(context: Context, text: String): Boolean {
    val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
    val clip = ClipData.newPlainText(null, text)
    clip.description.extras = PersistableBundle().apply { putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true) }
    manager.setPrimaryClip(clip)
    return true
  }
}
