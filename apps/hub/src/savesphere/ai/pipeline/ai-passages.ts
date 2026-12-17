import { createHash } from 'node:crypto';
import type { Db } from '@dude-devtools/sqlite-store';
import { ANNOTATION_ORDINAL_BASE, DERIVED_ORDINAL_BASE, PASSAGE_TARGET_CHARS, plainTextToPassages } from '../../processing/derived-passages.js';
import { noteDerivedPassagesChanged } from '../../replica-passages.js';
import type { AiPassageArtifactKind } from './job-kinds.js';

/**
 * Derived passages of the AI artifacts that travel (32-SS5, Milestone 1027; PD-254): the TEXT of a `summary` and of a `transcript` is written into `doc_blocks` in the derived ordinal range, so full-text search finds it on
 * the Hub, and each change writes the item's `passages` feed row (`replica-passages.ts`) so a replica's own index finds it offline, exactly like the 32-SS4 recognition passages. Block IDs carry the artifact and the anchor:
 * `s.<artifactId>` for a summary (no page, no time) and `t<startSeconds>.<artifactId>` for a transcript passage (the start in whole seconds, so a result jumps to the moment in the player). The three artifact kinds that never
 * travel (`embedding`, `proposal`, `thread`) have NO function here: nothing writes a passage for them, so nothing of theirs can reach the index, a feed row, a replica, an export or a replica backup.
 */
const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface AiPassageInput {
  text: string;
  /** A transcript passage's start in whole seconds from the start of the recording (ignored for a summary). */
  startSeconds?: number;
}

/** The passage block ID of one passage of an artifact. */
export const aiPassageBlockId = (kind: AiPassageArtifactKind, artifactId: string, startSeconds = 0): string =>
  kind === 'summary' ? `s.${artifactId}` : `t${Math.max(0, Math.min(9_999_999, Math.trunc(startSeconds)))}.${artifactId}`;

/** Cuts the artifact's text into passages: a summary as one text, a transcript segment by segment (each keeps its own start). Text only, bounded per passage and per artifact. */
export function aiPassagesOf(kind: AiPassageArtifactKind, input: readonly AiPassageInput[]): AiPassageInput[] {
  if (kind === 'summary') return plainTextToPassages(input.map((p) => p.text).join('\n\n')).map((text) => ({ text }));
  const out: AiPassageInput[] = [];
  let total = 0;
  for (const segment of input) {
    for (const text of plainTextToPassages(segment.text, PASSAGE_TARGET_CHARS)) {
      if (total + text.length > 2 * 1024 * 1024) return out;
      out.push({ text, startSeconds: segment.startSeconds ?? 0 });
      total += text.length;
    }
  }
  return out;
}

/** Removes the passages of one artifact (and writes the feed row when it had any). Run inside the transaction that removes the artifact. */
export function deleteAiPassages(db: Db, itemId: string, artifactId: string, at: number): boolean {
  const removed = removeRows(db, itemId, artifactId);
  if (removed > 0) noteDerivedPassagesChanged(db, itemId, at);
  return removed > 0;
}

function removeRows(db: Db, itemId: string, artifactId: string): number {
  return Number(db.prepare(
    `DELETE FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ? AND kind IN ('summary', 'transcript') AND substr(block_id, instr(block_id, '.') + 1) = ?`,
  ).run(itemId, DERIVED_ORDINAL_BASE, ANNOTATION_ORDINAL_BASE, artifactId).changes);
}

/** Replaces the passages of one artifact with `passages`. Run inside the transaction that records the artifact. */
export function replaceAiPassages(db: Db, itemId: string, artifactId: string, kind: AiPassageArtifactKind, passages: readonly AiPassageInput[], at: number): number {
  const had = removeRows(db, itemId, artifactId) > 0;
  const cut = aiPassagesOf(kind, passages);
  const last = db.prepare('SELECT MAX(ordinal) AS m FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ?').get(itemId, DERIVED_ORDINAL_BASE, ANNOTATION_ORDINAL_BASE) as { m: number | null };
  const insert = db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)');
  let ordinal = last.m === null ? DERIVED_ORDINAL_BASE : Number(last.m) + 1;
  for (const passage of cut) insert.run(itemId, ordinal++, aiPassageBlockId(kind, artifactId, passage.startSeconds), kind, passage.text, sha256Hex(passage.text));
  // `deleteAiPassages` already wrote a feed row when it removed some; one more row for the new text keeps the feed's revision honest (a replica replaces what it holds for the item).
  if (cut.length > 0 || had) noteDerivedPassagesChanged(db, itemId, at);
  return cut.length;
}
