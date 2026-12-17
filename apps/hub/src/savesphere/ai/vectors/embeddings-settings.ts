import type { Db } from '@dude-devtools/sqlite-store';
import { iso } from '../../context.js';
import type { VectorQuantization } from './vector-constants.js';

/**
 * The embedding storage setting (32-SS5, Milestone 1028; PD-255, PD-263): ONE `settings` row `ai.embeddings` in `savesphere.db` (key `savesphere.ai.embeddings:quantization`, environment scope: the Hub stores it, a device
 * never sees it). `int8` is the default and the only BUILT quantization; `float32` is accepted and stored as the owner's choice, and the status reports it together with the quantization actually in use (`int8`), because the
 * vector store refuses float32 (`unsupported-quantization`) until a later milestone builds it. A read is total: anything but the two names reads as `int8`. There is no route that writes it in this milestone.
 */
export const EMBEDDINGS_SETTINGS_ROW = 'ai.embeddings';
export const EMBEDDINGS_QUANTIZATION_DEFAULT: VectorQuantization = 'int8';

export interface EmbeddingsSettings { quantization: VectorQuantization }

export function readEmbeddingsSettings(db: Db): EmbeddingsSettings {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(EMBEDDINGS_SETTINGS_ROW) as { value: string } | undefined;
  if (row === undefined) return { quantization: EMBEDDINGS_QUANTIZATION_DEFAULT };
  try {
    const value: unknown = JSON.parse(row.value);
    const quantization = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['quantization'] : undefined;
    return { quantization: quantization === 'float32' ? 'float32' : 'int8' };
  } catch {
    return { quantization: EMBEDDINGS_QUANTIZATION_DEFAULT };
  }
}

export function writeEmbeddingsSettings(db: Db, settings: EmbeddingsSettings, now: number): void {
  db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(EMBEDDINGS_SETTINGS_ROW, JSON.stringify({ quantization: settings.quantization }), iso(now));
}
