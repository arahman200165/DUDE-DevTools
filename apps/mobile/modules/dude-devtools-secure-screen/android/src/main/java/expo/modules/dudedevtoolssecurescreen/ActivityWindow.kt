package expo.modules.dudedevtoolssecurescreen

import android.app.Activity
import android.view.WindowManager

/**
 * The Android side of `SecureWindow`: the current Activity's window. `FLAG_SECURE` keeps the window out of screenshots, screen recording, non-secure displays (casting) and the recents thumbnail. Must run
 * on the main thread (the module's functions are queued there). A dialog or other window of the app has its own flags: the vault screens open none.
 */
class ActivityWindow(private val activity: Activity) : SecureWindow {
  override fun setSecure(secure: Boolean) {
    if (secure) activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
  }
  override fun isSecure(): Boolean = (activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
}
