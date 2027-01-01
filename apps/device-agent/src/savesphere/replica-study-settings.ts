import { SRS_NEW_PER_DAY_DEFAULT, SRS_REVIEWS_PER_DAY_DEFAULT, decodeOwnerTimeZone, decodeQuietHours, decodeReminderOffsets } from '@dude-devtools/persistence';
import type { ReminderSettings } from '@dude-devtools/savesphere';
import { getMeta, setMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';

/**
 * The owner's reminder settings and daily card limits as this device last saw them (32-SS6, Milestone 1102, PD-289). The Hub does not sync them to replicas, so what the owner reads or saves here over the
 * owner bridge is kept in the replica's `meta` table and applied offline. A missing or damaged row reads as the defaults.
 */
export type RememberedSettings = 'reminders' | 'cards';
const KEYS: Record<RememberedSettings, string> = { reminders: 'reminder_settings', cards: 'srs_limits' };

function stored(db: Db, kind: RememberedSettings): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(getMeta(db, KEYS[kind]) ?? 'null');
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function rememberSettings(db: Db, kind: RememberedSettings, value: unknown): void {
  setMeta(db, KEYS[kind], JSON.stringify(value));
}

export function rememberedReminderSettings(db: Db): ReminderSettings | null {
  const row = stored(db, 'reminders');
  if (row === null) return null;
  const quietHours = decodeQuietHours(row['quietHours']);
  return { defaultOffsetsMinutes: decodeReminderOffsets(row['defaultOffsetsMinutes']), ownerTz: decodeOwnerTimeZone(row['ownerTimeZone']), ...(quietHours === null ? {} : { quietHours }) };
}

export function rememberedCardLimits(db: Db): { newPerDay: number; reviewsPerDay: number } {
  const row = stored(db, 'cards');
  const count = (value: unknown, otherwise: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 9999 ? value : otherwise);
  return { newPerDay: count(row?.['newPerDay'], SRS_NEW_PER_DAY_DEFAULT), reviewsPerDay: count(row?.['reviewsPerDay'], SRS_REVIEWS_PER_DAY_DEFAULT) };
}
