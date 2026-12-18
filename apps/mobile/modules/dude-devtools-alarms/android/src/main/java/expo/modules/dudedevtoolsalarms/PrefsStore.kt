package expo.modules.dudedevtoolsalarms

import android.content.Context

/** [KeyValueStore] over one private SharedPreferences file; the backup rules exclude the `sharedpref` domain, so nothing here is copied off the device. */
class PrefsStore(context: Context) : KeyValueStore {
  private val prefs = context.applicationContext.getSharedPreferences("dude_devtools_reminders", Context.MODE_PRIVATE)
  override fun getString(key: String): String? = prefs.getString(key, null)
  override fun putString(key: String, value: String) { prefs.edit().putString(key, value).apply() }
  override fun getInt(key: String, default: Int): Int = prefs.getInt(key, default)
  override fun putInt(key: String, value: Int) { prefs.edit().putInt(key, value).apply() }
  override fun getBoolean(key: String, default: Boolean): Boolean = prefs.getBoolean(key, default)
  override fun putBoolean(key: String, value: Boolean) { prefs.edit().putBoolean(key, value).apply() }
}
