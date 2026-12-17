import {
  RECOGNITION_CLOUD_PAGE_CAP_DEFAULT, RECOGNITION_CLOUD_PROVIDER_DEFAULT, RECOGNITION_CONFIDENCE_THRESHOLD_DEFAULT, RECOGNITION_LANGUAGE_DEFAULT,
  decodeRecognitionCloudPageCap, decodeRecognitionCloudProvider, decodeRecognitionConfidenceThreshold, decodeRecognitionLanguage,
} from '@dude-devtools/persistence';
import type { SaveSphereRecognitionSettings } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';

/**
 * The owner's recognition settings (32-SS4, Milestone 983; PD-229, PD-235), stored as ONE `settings` row named `recognition` in `savesphere.db`. The keys, defaults, bounds and decoders are the persistence
 * package's (`savesphere.recognition:*`, environment scope), so a stored value that is unknown or out of range reads as the default, never as something more permissive (the cloud provider is `none`).
 * Reads are total (a missing or unreadable row is the defaults); a write validates every field it names and audits `savesphere.settings-changed` with the setting names and the new values (numbers and words).
 */
export const RECOGNITION_SETTINGS_ROW = 'recognition';

export const DEFAULT_RECOGNITION_SETTINGS: SaveSphereRecognitionSettings = {
  language: RECOGNITION_LANGUAGE_DEFAULT,
  confidenceThreshold: RECOGNITION_CONFIDENCE_THRESHOLD_DEFAULT,
  cloudProvider: RECOGNITION_CLOUD_PROVIDER_DEFAULT,
  cloudMonthlyPageCap: RECOGNITION_CLOUD_PAGE_CAP_DEFAULT,
};

export function readRecognitionSettings(db: Db): SaveSphereRecognitionSettings {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(RECOGNITION_SETTINGS_ROW) as { value: string } | undefined;
  if (row === undefined) return { ...DEFAULT_RECOGNITION_SETTINGS };
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(row.value);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch { /* unreadable: the defaults */ }
  return {
    language: decodeRecognitionLanguage(parsed['language']),
    confidenceThreshold: decodeRecognitionConfidenceThreshold(parsed['confidenceThreshold']),
    cloudProvider: decodeRecognitionCloudProvider(parsed['cloudProvider']),
    cloudMonthlyPageCap: decodeRecognitionCloudPageCap(parsed['cloudMonthlyPageCap']),
  };
}

/** Applies a partial update. Every named field must decode to exactly what was sent (so `0.99` or `"fr"` is refused instead of quietly becoming a default) or the whole call is `invalid` and changes nothing. */
export function writeRecognitionSettings(ctx: SaveSphereContext, input: unknown, actor: SaveSphereActor): SaveSphereRecognitionSettings {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new SaveSphereError('invalid', 'The recognition settings need an object.');
  const body = input as Record<string, unknown>;
  const next = readRecognitionSettings(ctx.db);
  const changed: Record<string, string | number> = {};
  const unknown = Object.keys(body).filter((key) => !['language', 'confidenceThreshold', 'cloudProvider', 'cloudMonthlyPageCap'].includes(key));
  if (unknown.length > 0) throw new SaveSphereError('invalid', 'The recognition settings name a setting that does not exist.');
  if (Object.keys(body).length === 0) throw new SaveSphereError('invalid', 'The recognition settings need at least one setting.');
  if ('language' in body) {
    const value = decodeRecognitionLanguage(body['language']);
    if (value !== body['language']) throw new SaveSphereError('invalid', 'English is the only recognition language.');
    next.language = value;
    changed['language'] = value;
  }
  if ('confidenceThreshold' in body) {
    const value = decodeRecognitionConfidenceThreshold(body['confidenceThreshold']);
    if (typeof body['confidenceThreshold'] !== 'number' || Math.abs(value - body['confidenceThreshold']) > 0.005) throw new SaveSphereError('invalid', 'The confidence threshold is a number from 0.1 to 0.95.');
    next.confidenceThreshold = value;
    changed['confidenceThreshold'] = value;
  }
  if ('cloudProvider' in body) {
    const value = decodeRecognitionCloudProvider(body['cloudProvider']);
    if (value !== body['cloudProvider']) throw new SaveSphereError('invalid', 'The cloud provider is none or broker (the AI broker\'s cloud recognition task).');
    next.cloudProvider = value;
    changed['cloudProvider'] = value;
  }
  if ('cloudMonthlyPageCap' in body) {
    const value = decodeRecognitionCloudPageCap(body['cloudMonthlyPageCap']);
    if (value !== body['cloudMonthlyPageCap']) throw new SaveSphereError('invalid', 'The monthly cloud page cap is a whole number from 0 to 100000.');
    next.cloudMonthlyPageCap = value;
    changed['cloudMonthlyPageCap'] = value;
  }
  commit(ctx, () => {
    const at = ctx.now();
    ctx.db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(RECOGNITION_SETTINGS_ROW, JSON.stringify(next), iso(at));
    auditEvent(ctx, { event: 'savesphere.settings-changed', actor, at, dedupeKey: `settings.changed:${ctx.newId()}`, detail: { setting: 'recognition', ...changed } });
  });
  return next;
}
