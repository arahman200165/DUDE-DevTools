import { SRS_NEW_PER_DAY_DEFAULT, SRS_REVIEWS_PER_DAY_DEFAULT, decodeNewPerDay, decodeReviewsPerDay, strictNewPerDay, strictReviewsPerDay } from '@dude-devtools/persistence';
import type { SaveSphereSrsSettings } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';

/**
 * The owner's flashcard settings (32-SS5, Milestone 1018; PD-250), stored as ONE `settings` row named `srs` in `savesphere.db` the way the reminder and recognition settings are. The keys, defaults, bounds and decoders are
 * the persistence package's (`savesphere.srs:newPerDay` and `savesphere.srs:reviewsPerDay`, environment scope), so a stored value that is unknown or out of range reads as the default, never as something more permissive.
 * Reads are total; a write validates every field it names and audits `savesphere.settings-changed` with the setting name, the changed names and the two numbers (no title or content exists here).
 */
export const SRS_SETTINGS_ROW = 'srs';

export const DEFAULT_SRS_SETTINGS: SaveSphereSrsSettings = { newPerDay: SRS_NEW_PER_DAY_DEFAULT, reviewsPerDay: SRS_REVIEWS_PER_DAY_DEFAULT };

export function readSrsSettings(db: Db): SaveSphereSrsSettings {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SRS_SETTINGS_ROW) as { value: string } | undefined;
  if (row === undefined) return { ...DEFAULT_SRS_SETTINGS };
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(row.value);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch { /* unreadable: the defaults */ }
  return { newPerDay: decodeNewPerDay(parsed['newPerDay']), reviewsPerDay: decodeReviewsPerDay(parsed['reviewsPerDay']) };
}

/** Applies a partial update. Every named field must be valid exactly as sent or the whole call is `invalid` and changes nothing. Returns the new settings. */
export function writeSrsSettings(ctx: SaveSphereContext, input: unknown, actor: SaveSphereActor): SaveSphereSrsSettings {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new SaveSphereError('invalid', 'The flashcard settings need an object.');
  const body = input as Record<string, unknown>;
  const names = Object.keys(body);
  if (names.length === 0) throw new SaveSphereError('invalid', 'The flashcard settings need at least one setting.');
  if (names.some((key) => key !== 'newPerDay' && key !== 'reviewsPerDay')) throw new SaveSphereError('invalid', 'The flashcard settings name a setting that does not exist.');
  const next = readSrsSettings(ctx.db);
  if ('newPerDay' in body) {
    const value = strictNewPerDay(body['newPerDay']);
    if (value === null) throw new SaveSphereError('invalid', 'The daily new-card limit is a whole number from 0 to 1,000.');
    next.newPerDay = value;
  }
  if ('reviewsPerDay' in body) {
    const value = strictReviewsPerDay(body['reviewsPerDay']);
    if (value === null) throw new SaveSphereError('invalid', 'The daily review limit is a whole number from 0 to 9,999.');
    next.reviewsPerDay = value;
  }
  commit(ctx, () => {
    const at = ctx.now();
    ctx.db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(SRS_SETTINGS_ROW, JSON.stringify(next), iso(at));
    auditEvent(ctx, {
      event: 'savesphere.settings-changed', actor, at, dedupeKey: `settings.changed:${ctx.newId()}`,
      detail: { setting: 'srs', changed: names.join(','), newPerDay: next.newPerDay, reviewsPerDay: next.reviewsPerDay },
    });
  });
  return next;
}
