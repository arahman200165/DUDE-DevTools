/**
 * The SaveSphere reminder settings (32-SS5, Milestone 1016; PD-248): stable key names, defaults and decoders shared by the Hub (which stores them and derives the reminders from them) and the Settings >
 * SaveSphere reminders panel. Pure and dependency free (`Intl` only).
 *
 * Reminders are derived from a task's `due` and the owner's default offsets on every client, so the owner's choices are environment preferences: the Hub keeps them as one `settings` row named `reminders` in
 * `savesphere.db` (the way the recognition settings are kept) and serves them to the owner routes; the keys are declared in the core setting definitions so their names, defaults and scope are stable and inventoried.
 * Every decoder is total: an unknown or out-of-range stored value reads as the default, never as something more permissive (an unknown zone is `UTC`, a bad window is none, a bad offset list is `[0]`).
 */
export const REMINDER_SETTINGS_NAMESPACE = 'savesphere.reminders';
export const REMINDER_DEFAULT_OFFSETS_KEY = 'defaultOffsetsMinutes';
export const REMINDER_QUIET_HOURS_KEY = 'quietHours';
/** The owner's IANA zone (namespace `savesphere`, name `ownerTimeZone`): where an all-day task's local time is read. */
export const OWNER_TIME_ZONE_NAMESPACE = 'savesphere';
export const OWNER_TIME_ZONE_KEY = 'ownerTimeZone';

/** At most this many default offsets (the per-item reminder limit), each 0 (at the due time) to a year in minutes. */
export const REMINDER_DEFAULT_OFFSETS_MAX_COUNT = 10;
export const REMINDER_OFFSET_MAX_MINUTES_SETTING = 525_600;
/** A reminder at the due time itself. */
export const REMINDER_DEFAULT_OFFSETS: readonly number[] = [0];
export const OWNER_TIME_ZONE_DEFAULT = 'UTC';

export interface ReminderQuietHoursSetting {
  /** `HH:mm`, local to `tz`. */
  start: string;
  end: string;
  tz: string;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const isValidTimeZone = (tz: unknown): tz is string => {
  if (typeof tz !== 'string' || tz === '' || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** A strictly valid offset list (distinct integers in range, at most ten), or null. */
export function strictReminderOffsets(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length > REMINDER_DEFAULT_OFFSETS_MAX_COUNT) return null;
  if (!raw.every((o) => Number.isInteger(o) && o >= 0 && o <= REMINDER_OFFSET_MAX_MINUTES_SETTING) || new Set(raw).size !== raw.length) return null;
  return [...raw].sort((a, b) => a - b) as number[];
}

export const decodeReminderOffsets = (raw: unknown): number[] => strictReminderOffsets(raw) ?? [...REMINDER_DEFAULT_OFFSETS];

/** A strictly valid window, or null for "none or invalid". */
export function strictQuietHours(raw: unknown): ReminderQuietHoursSetting | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o['start'] !== 'string' || typeof o['end'] !== 'string' || !HHMM.test(o['start']) || !HHMM.test(o['end']) || !isValidTimeZone(o['tz'])) return null;
  return { start: o['start'], end: o['end'], tz: o['tz'] };
}

export const decodeQuietHours = (raw: unknown): ReminderQuietHoursSetting | null => strictQuietHours(raw);

export const decodeOwnerTimeZone = (raw: unknown): string => (isValidTimeZone(raw) ? raw : OWNER_TIME_ZONE_DEFAULT);
