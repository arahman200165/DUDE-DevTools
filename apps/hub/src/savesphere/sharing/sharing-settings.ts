import type { Db } from '@dude-devtools/sqlite-store';
import { DEFAULT_SHARING_SETTINGS, isSharingActive, parseSharingSettings } from '@dude-devtools/savesphere';
import type { SharingSettings } from '@dude-devtools/savesphere';

/**
 * The Hub's copy of the owner's sharing switch (32-SS6, Milestone 1055, PD-268, PD-285): the `savesphere.db` `settings` row `sharing`, holding `savesphere.sharing:*`. A missing or unreadable row reads as
 * sharing OFF. This row is the ONE stored value of the three setting definitions (their names are its JSON fields). They are unjournaled, so no device syncs a copy; only the owner routes of Milestone 1059
 * (and a restore or reactivation, which pause) write it.
 */
export const SHARING_SETTINGS_ROW = 'sharing';

export function readSharingSettings(db: Db): SharingSettings {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SHARING_SETTINGS_ROW) as { value: string } | undefined;
  if (row === undefined) return DEFAULT_SHARING_SETTINGS;
  try { return parseSharingSettings(JSON.parse(row.value)); } catch { return DEFAULT_SHARING_SETTINGS; }
}

export function writeSharingSettings(db: Db, settings: SharingSettings, now: number): void {
  db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(SHARING_SETTINGS_ROW, JSON.stringify(settings), new Date(now).toISOString());
}

/** Enabled and not paused. Any failure to read it (no store, a closed database) is "not active". */
export function sharingIsActive(db: Db | undefined): boolean {
  if (db === undefined) return false;
  try { return isSharingActive(readSharingSettings(db)); } catch { return false; }
}

/** "Pause all sharing" without the routes (PD-282: a restored or reactivated Hub starts paused). Returns true when a stored switch was not already paused. */
export function pauseSharing(db: Db, now: number): boolean {
  const stored = db.prepare('SELECT 1 AS x FROM settings WHERE key = ?').get(SHARING_SETTINGS_ROW) !== undefined;
  const current = readSharingSettings(db);
  writeSharingSettings(db, { ...current, paused: true }, now);
  return stored && !current.paused;
}
