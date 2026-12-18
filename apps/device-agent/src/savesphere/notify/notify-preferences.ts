import { defaultNotifyPreferences, parseNotifyPreferences } from '@dude-devtools/savesphere';
import type { NotifyPreferences } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';

/**
 * The owner's notification preferences as THIS device holds them (32-SS5, Milestone 1040, PD-260): the `kv` row `savesphere.notify` / `preferences` that the Settings screen writes on a desktop (and that settings sync, an
 * `environment`-scope key, carries from the Hub copy). Read through the closed, total `parseNotifyPreferences`, so a missing, damaged or hostile value is the defaults (pause off, toast on for reminders and tasks only),
 * never an error and never a surprise delivery. No migration: it is an existing setting key.
 */
export const NOTIFY_PREFS_NAMESPACE = 'savesphere.notify';
export const NOTIFY_PREFS_KEY = 'preferences';

export function readNotifyPreferences(db: Db): NotifyPreferences {
  try {
    const row = db.prepare('SELECT value_json FROM kv WHERE namespace = ? AND key = ?').get(NOTIFY_PREFS_NAMESPACE, NOTIFY_PREFS_KEY) as { value_json: string } | undefined;
    return row === undefined ? defaultNotifyPreferences() : parseNotifyPreferences(JSON.parse(row.value_json));
  } catch {
    return defaultNotifyPreferences();
  }
}
