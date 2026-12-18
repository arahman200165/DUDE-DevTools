package expo.modules.dudedevtoolsalarms

/**
 * The only SQL this module runs, all of it READ-ONLY against the app's own replica database (`dude-devtools-mobile.db`, the file `expo-sqlite` creates under `<filesDir>/SQLite/`): the reminders joined to their items,
 * the active storage context and its notification preferences. **The exclusions are in the query as well as in [ReminderPlanner]**: a reminder whose item is trashed, archived, conflicted or a vault type is not even
 * read, and a reminder with no item row (orphaned) is dropped by the inner join. Never `INSERT`, `UPDATE`, `DELETE` or a schema change, and no network: `tests/mobile-native-privacy.test.mjs` pins both.
 */
object ReplicaSql {
  const val DATABASE_NAME = "dude-devtools-mobile.db"
  const val DATABASE_DIRECTORY = "SQLite"

  const val REMINDERS = """SELECT r.id, r.item_id, i.type, r.kind, r.at, r.state, r.snoozed_until, i.trashed_at, i.archived, i.conflict_of
FROM reminders r JOIN items i ON i.item_id = r.item_id
WHERE r.withdrawn = 0 AND r.state IN ('pending', 'snoozed') AND i.trashed_at IS NULL AND i.archived = 0 AND i.conflict_of IS NULL AND i.type NOT LIKE 'vault%'
ORDER BY r.at, r.id LIMIT 5000"""

  /** The active context id is stored as a JSON string in `metadata`. */
  const val ACTIVE_CONTEXT = "SELECT value FROM metadata WHERE key = 'active_context'"
  const val NOTIFY_PREFERENCES = "SELECT value FROM kv WHERE context_id = ? AND namespace = 'savesphere.notify' AND key = 'preferences'"
}
