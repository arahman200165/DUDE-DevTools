package expo.modules.dudedevtoolsalarms

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import java.io.File
import org.json.JSONTokener

/**
 * Reads the replica for the sweep: READ-ONLY, local, no network. Opens the database file with `OPEN_READONLY` for one query set and closes it. Any failure (no file yet, a locked or old-schema database, a storage that
 * is not readable) answers null, never an exception: the receiver must not crash. Called from the alarm and boot receivers, which run only once the user has unlocked the device (BOOT_COMPLETED, never
 * LOCKED_BOOT_COMPLETED), so the credential-encrypted storage the file lives in is readable.
 */
class SqliteReplicaSource(private val context: Context) : ReplicaSource {
  private fun open(): SQLiteDatabase? {
    val file = File(File(context.filesDir, ReplicaSql.DATABASE_DIRECTORY), ReplicaSql.DATABASE_NAME)
    if (!file.exists()) return null
    return try { SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READONLY) } catch (_: Exception) { null }
  }

  override fun reminderRows(): List<ReminderRow>? {
    val db = open() ?: return null
    return try {
      db.rawQuery(ReplicaSql.REMINDERS, null).use { cursor ->
        val out = ArrayList<ReminderRow>()
        while (cursor.moveToNext()) {
          out.add(ReminderRow(
            id = cursor.getString(0), itemId = cursor.getString(1), itemType = cursor.getString(2), kind = cursor.getString(3), at = cursor.getString(4), state = cursor.getString(5),
            snoozedUntil = if (cursor.isNull(6)) null else cursor.getString(6), trashedAt = if (cursor.isNull(7)) null else cursor.getString(7), archived = cursor.getInt(8) != 0,
            conflictOf = if (cursor.isNull(9)) null else cursor.getString(9),
          ))
        }
        out
      }
    } catch (_: Exception) { null } finally { db.close() }
  }

  override fun notifyPreferencesJson(): String? {
    val db = open() ?: return null
    return try {
      val contextId = db.rawQuery(ReplicaSql.ACTIVE_CONTEXT, null).use { if (it.moveToFirst()) JSONTokener(it.getString(0)).nextValue() as? String else null } ?: return null
      db.rawQuery(ReplicaSql.NOTIFY_PREFERENCES, arrayOf(contextId)).use { if (it.moveToFirst()) it.getString(0) else null }
    } catch (_: Exception) { null } finally { db.close() }
  }
}
