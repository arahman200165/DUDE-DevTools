import { decodeOwnerTimeZone, decodeQuietHours, decodeReminderOffsets, isValidTimeZone, strictQuietHours, strictReminderOffsets } from '@dude-devtools/persistence';
import type { ReminderSettings } from '@dude-devtools/savesphere';
import type { SaveSphereReminderSettings } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';

/**
 * The owner's reminder settings (32-SS5, Milestone 1016; PD-248), stored as ONE `settings` row named `reminders` in `savesphere.db` the way the recognition settings are. The keys, defaults, bounds and decoders are
 * the persistence package's (`savesphere.reminders:defaultOffsetsMinutes`, `savesphere.reminders:quietHours` and `savesphere:ownerTimeZone`, environment scope), so a stored value that is unknown or out of range reads as
 * the default, never as something more permissive. Reads are total; a write validates every field it names and audits `savesphere.settings-changed` with the setting names, counts and the zone name (no title or content exists here). The owner zone is also what a request without a `tz` reads a recurring task's wall time in.
 */
export const REMINDER_SETTINGS_ROW = 'reminders';

export const DEFAULT_REMINDER_SETTINGS: SaveSphereReminderSettings = { defaultOffsetsMinutes: [0], quietHours: null, ownerTimeZone: 'UTC' };

export function readReminderSettings(db: Db): SaveSphereReminderSettings {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(REMINDER_SETTINGS_ROW) as { value: string } | undefined;
  if (row === undefined) return { ...DEFAULT_REMINDER_SETTINGS, defaultOffsetsMinutes: [...DEFAULT_REMINDER_SETTINGS.defaultOffsetsMinutes] };
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(row.value);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch { /* unreadable: the defaults */ }
  return {
    defaultOffsetsMinutes: decodeReminderOffsets(parsed['defaultOffsetsMinutes']),
    quietHours: decodeQuietHours(parsed['quietHours']),
    ownerTimeZone: decodeOwnerTimeZone(parsed['ownerTimeZone']),
  };
}

/** The portable shape `computeTaskReminders` takes. */
export function toPortableSettings(settings: SaveSphereReminderSettings): ReminderSettings {
  return { defaultOffsetsMinutes: [...settings.defaultOffsetsMinutes], ownerTz: settings.ownerTimeZone, ...(settings.quietHours === null ? {} : { quietHours: settings.quietHours }) };
}

/** Applies a partial update. Every named field must be valid exactly as sent or the whole call is `invalid` and changes nothing. Returns the new settings. */
export function writeReminderSettings(ctx: SaveSphereContext, input: unknown, actor: SaveSphereActor): SaveSphereReminderSettings {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new SaveSphereError('invalid', 'The reminder settings need an object.');
  const body = input as Record<string, unknown>;
  const names = Object.keys(body);
  if (names.length === 0) throw new SaveSphereError('invalid', 'The reminder settings need at least one setting.');
  if (names.some((key) => !['defaultOffsetsMinutes', 'quietHours', 'ownerTimeZone'].includes(key))) throw new SaveSphereError('invalid', 'The reminder settings name a setting that does not exist.');
  const next = readReminderSettings(ctx.db);
  if ('defaultOffsetsMinutes' in body) {
    const offsets = strictReminderOffsets(body['defaultOffsetsMinutes']);
    if (offsets === null) throw new SaveSphereError('invalid', 'The default offsets are at most ten distinct whole numbers of minutes, each from 0 to 525,600.');
    next.defaultOffsetsMinutes = offsets;
  }
  if ('quietHours' in body) {
    if (body['quietHours'] === null) next.quietHours = null;
    else {
      const quiet = strictQuietHours(body['quietHours']);
      if (quiet === null) throw new SaveSphereError('invalid', 'Quiet hours need a start and an end as HH:mm and a time zone.');
      next.quietHours = quiet;
    }
  }
  if ('ownerTimeZone' in body) {
    if (!isValidTimeZone(body['ownerTimeZone'])) throw new SaveSphereError('invalid', 'That is not a time zone this Hub knows.');
    next.ownerTimeZone = body['ownerTimeZone'];
  }
  commit(ctx, () => {
    const at = ctx.now();
    ctx.db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(REMINDER_SETTINGS_ROW, JSON.stringify(next), iso(at));
    auditEvent(ctx, {
      event: 'savesphere.settings-changed', actor, at, dedupeKey: `settings.changed:${ctx.newId()}`,
      detail: { setting: 'reminders', changed: names.join(','), offsets: next.defaultOffsetsMinutes.length, quietHours: next.quietHours !== null, ownerTimeZone: next.ownerTimeZone },
    });
  });
  return next;
}
