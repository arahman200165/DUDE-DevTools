import { applyResurfacePatch, decodeResurfaceSettings, encodeResurfaceSettings } from '@dude-devtools/savesphere';
import type { ResurfaceSettings } from '@dude-devtools/savesphere';
import type { SaveSphereResurfaceSettings } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';

/**
 * The owner's resurfacing settings (32-SS5, Milestone 1038, PD-259, PD-263), ONE `settings` row named `resurface` in `savesphere.db` like the reminder settings. The names are the `savesphere.resurface:*` keys of the persistence
 * package (a Hub spec holds the two lists equal) and every value is environment-scoped. Reads are total (an unknown or out-of-range stored value reads as the default); a write is strict and all-or-nothing and audits
 * `savesphere.settings-changed` with the setting names (no title or content exists here).
 */
export const RESURFACE_SETTINGS_ROW = 'resurface';

export function readResurfaceSettings(db: Db): ResurfaceSettings {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(RESURFACE_SETTINGS_ROW) as { value: string } | undefined;
  if (row === undefined) return decodeResurfaceSettings(undefined);
  try {
    return decodeResurfaceSettings(JSON.parse(row.value) as unknown);
  } catch {
    return decodeResurfaceSettings(undefined);
  }
}

export const resurfaceSettingsView = (settings: ResurfaceSettings): SaveSphereResurfaceSettings => encodeResurfaceSettings(settings) as unknown as SaveSphereResurfaceSettings;

const MESSAGES = {
  'not-object': 'The resurfacing settings need an object.',
  empty: 'The resurfacing settings need at least one setting.',
  'unknown-setting': 'The resurfacing settings name a setting that does not exist.',
  'invalid-value': 'A cap is a whole number from 0 to 50, the stale days a whole number from 7 to 3,650, and each toggle is true or false.',
} as const;

export function writeResurfaceSettings(ctx: SaveSphereContext, input: unknown, actor: SaveSphereActor): ResurfaceSettings {
  const result = applyResurfacePatch(readResurfaceSettings(ctx.db), input);
  if (!result.ok) throw new SaveSphereError('invalid', MESSAGES[result.error]);
  commit(ctx, () => {
    const at = ctx.now();
    ctx.db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(RESURFACE_SETTINGS_ROW, JSON.stringify(encodeResurfaceSettings(result.settings)), iso(at));
    auditEvent(ctx, { event: 'savesphere.settings-changed', actor, at, dedupeKey: `settings.changed:${ctx.newId()}`, detail: { setting: 'resurface', changed: result.changed.join(',') } });
  });
  return result.settings;
}
