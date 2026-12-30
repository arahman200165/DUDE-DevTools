import { createHash } from 'node:crypto';
import { estimateTokens } from '@dude-devtools/savesphere-ai';
import type { Db } from '@dude-devtools/sqlite-store';
import { DERIVED_ORDINAL_BASE } from '../../processing/derived-passages.js';
import { aiAllows, attachmentAllowsAi } from '../../sharing/ai-eligibility.js';
import { isVaultItem } from '../../recognition/vault-guard.js';
import { AiJobFailure } from './failures.js';
import { AI_INPUT_CAPS } from './job-kinds.js';
import type { AiTarget } from './processor-registry.js';

/**
 * What the pipeline reads (32-SS5, Milestone 1027; PD-254, PD-264). The OWNER's text of an item is its `doc_blocks` rows below `DERIVED_ORDINAL_BASE` (the note body, the materializer's passages): derived text (OCR,
 * summaries, transcripts) and property passages sit above it and are never an AI input, so a summary never feeds on a summary. Every read goes through `eligibleItem` first: an item that is gone, in the trash or
 * the vault is never read, and the caps of PD-254 are enforced HERE, once, with the closed `input-too-large` code, so a processor cannot forget one. What a guest wrote follows `ai-eligibility.ts` (PD-280):
 * these readers derive something, so they take owner and `full` content only, and the class moves the content hash.
 */
const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** True for an item that may be processed: it has an `items` row (a vault item has none), is not in the trash and is not a vault id. */
export function eligibleItem(db: Db, itemId: string): boolean {
  const row = db.prepare('SELECT trashed_at FROM items WHERE id = ?').get(itemId) as { trashed_at: string | null } | undefined;
  return row !== undefined && row.trashed_at === null && !isVaultItem(db, itemId);
}

/** The hash of an item's owner text: SHA-256 over its block hashes in order (so it moves exactly when a block does). An item with no text hashes the empty list. */
export function contentHashOfItem(db: Db, itemId: string): string {
  const rows = db.prepare('SELECT hash, ai_class FROM doc_blocks WHERE item_id = ? AND ordinal < ? ORDER BY ordinal').all(itemId, DERIVED_ORDINAL_BASE) as Array<{ hash: string; ai_class: number }>;
  return sha256Hex(rows.map((r) => (Number(r.ai_class) > 0 ? `${r.hash}:g${r.ai_class}` : r.hash)).join('\n'));
}

export const hasOwnerText = (db: Db, itemId: string): boolean =>
  db.prepare(`SELECT 1 AS x FROM doc_blocks WHERE item_id = ? AND ordinal < ? AND length(trim(text)) > 0 AND ${aiAllows('derive')} LIMIT 1`).get(itemId, DERIVED_ORDINAL_BASE) !== undefined;

const AV_EXTENSIONS = new Set(['mp3', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac', 'wma', 'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'mpeg', 'mpg']);

/** Whether a file is audio or video (the media type first, the extension as a fallback for `application/octet-stream`). */
export function isAudioVideo(mediaType: string, name: string): boolean {
  const media = mediaType.toLowerCase();
  if (media.startsWith('audio/') || media.startsWith('video/')) return true;
  const dot = name.lastIndexOf('.');
  return dot >= 0 && AV_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export interface AttachmentRef { id: string; sha256: string; name: string; mediaType: string; size: number }

/** The live audio and video attachments of an item. */
export function recordingsOf(db: Db, itemId: string): AttachmentRef[] {
  const rows = db.prepare('SELECT id, blob_sha256, name, media_type, size FROM attachments WHERE item_id = ? AND trashed_at IS NULL ORDER BY created_at, id').all(itemId) as unknown as Array<{ id: string; blob_sha256: string; name: string; media_type: string; size: number }>;
  return rows.filter((r) => isAudioVideo(r.media_type, r.name)).map((r) => ({ id: r.id, sha256: r.blob_sha256, name: r.name, mediaType: r.media_type, size: Number(r.size) }));
}

/** The default units of work of an item for a text kind: the whole item as one target, none when it has no text or is not eligible. */
export function defaultTextTargets(db: Db, itemId: string): AiTarget[] {
  if (!eligibleItem(db, itemId) || !hasOwnerText(db, itemId)) return [];
  return [{ itemId, contentHash: contentHashOfItem(db, itemId) }];
}

/** The default units of work for `ai.transcribe`: one per live audio or video attachment, hashed by its bytes. */
export function defaultRecordingTargets(db: Db, itemId: string): AiTarget[] {
  if (!eligibleItem(db, itemId)) return [];
  // A guest never causes a transcription by itself (PD-280); the owner can still ask for one.
  return recordingsOf(db, itemId).filter((a) => attachmentAllowsAi(db, a.id, 'derive')).map((a) => ({ itemId, contentHash: a.sha256, attachmentId: a.id }));
}

/** The `derived_artifacts.source_sha256` of a target: its content hash, or for a block the hash of (block id, content hash) so two blocks of one item with the same text each keep a row. */
export const artifactSourceHash = (target: AiTarget): string => (target.blockId === undefined ? target.contentHash : sha256Hex(`${target.blockId}\u0000${target.contentHash}`));

export interface AiSource {
  /** The owner's text of the item, blocks joined by a blank line; `input-too-large` past `maxTokens` (default 12,000). */
  itemText(itemId: string, maxTokens?: number): { text: string; tokens: number };
  /** One block's text; `input-too-large` past 8,000 characters. `undefined` when the block is gone. */
  blockText(itemId: string, blockId: string): string | undefined;
  /** An item's live attachment, or undefined. */
  attachment(itemId: string, attachmentId: string): AttachmentRef | undefined;
}

export function createAiSource(db: Db): AiSource {
  return {
    itemText(itemId, maxTokens = AI_INPUT_CAPS.organizeTokens) {
      if (!eligibleItem(db, itemId)) throw new AiJobFailure('not-found');
      const rows = db.prepare(`SELECT text FROM doc_blocks WHERE item_id = ? AND ordinal < ? AND ${aiAllows('derive')} ORDER BY ordinal`).all(itemId, DERIVED_ORDINAL_BASE) as Array<{ text: string }>;
      const text = rows.map((r) => r.text).join('\n\n').trim();
      const tokens = estimateTokens(text);
      if (tokens > maxTokens) throw new AiJobFailure('input-too-large');
      return { text, tokens };
    },
    blockText(itemId, blockId) {
      if (!eligibleItem(db, itemId)) throw new AiJobFailure('not-found');
      const row = db.prepare(`SELECT text FROM doc_blocks WHERE item_id = ? AND block_id = ? AND ordinal < ? AND ${aiAllows('derive')} ORDER BY ordinal LIMIT 1`).get(itemId, blockId, DERIVED_ORDINAL_BASE) as { text: string } | undefined;
      if (row === undefined) return undefined;
      if (row.text.length > AI_INPUT_CAPS.blockChars) throw new AiJobFailure('input-too-large');
      return row.text;
    },
    attachment(itemId, attachmentId) {
      if (!eligibleItem(db, itemId)) throw new AiJobFailure('not-found');
      return recordingsOfAny(db, itemId).find((a) => a.id === attachmentId);
    },
  };
}

function recordingsOfAny(db: Db, itemId: string): AttachmentRef[] {
  const rows = db.prepare('SELECT id, blob_sha256, name, media_type, size FROM attachments WHERE item_id = ? AND trashed_at IS NULL').all(itemId) as unknown as Array<{ id: string; blob_sha256: string; name: string; media_type: string; size: number }>;
  return rows.map((r) => ({ id: r.id, sha256: r.blob_sha256, name: r.name, mediaType: r.media_type, size: Number(r.size) }));
}
