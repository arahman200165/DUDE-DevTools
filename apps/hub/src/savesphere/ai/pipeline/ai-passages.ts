import { createHash } from 'node:crypto';
import type { Db } from '@dude-devtools/sqlite-store';
import { ANNOTATION_ORDINAL_BASE, DERIVED_ORDINAL_BASE, PASSAGE_TARGET_CHARS, plainTextToPassages } from '../../processing/derived-passages.js';
import { classifyDerivedPassages } from '../../sharing/provenance.js';
import { noteDerivedPassagesChanged } from '../../replica-passages.js';
import type { AiPassageArtifactKind } from './job-kinds.js';

/**
 * Derived passages of the AI artifacts that travel (32-SS5, Milestone 1027; PD-254): the TEXT of a `summary` and of a `transcript` is written into `doc_blocks` in the derived ordinal range, so full-text search finds it on
 * the Hub, and each change writes the item's `passages` feed row (`replica-passages.ts`) so a replica's own index finds it offline, exactly like the 32-SS4 recognition passages. Block IDs carry the artifact and the anchor:
 * `s.<artifactId>` for a summary (no page, no time) and `t<startSeconds>-<endSeconds>.<artifactId>` for a transcript passage (the start rounded down and the end up, in whole seconds, so a result jumps to the moment in the player;
 * Milestone 1030 added the end, and the Milestone 1027 form `t<startSeconds>.<artifactId>` still reads). The three artifact kinds that never
 * travel (`embedding`, `proposal`, `thread`) have NO function here: nothing writes a passage for them, so nothing of theirs can reach the index, a feed row, a replica, an export or a replica backup.
 */
const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface AiPassageInput {
  text: string;
  /** A transcript passage's start in whole seconds from the start of the recording (ignored for a summary). */
  startSeconds?: number;
  /** A transcript passage's end in whole seconds (rounded up); written into the block ID. */
  endSeconds?: number;
}

/**
 * The grouping rule of a transcript (Milestone 1030; deterministic): consecutive segments are joined with one space into a passage. A passage is closed as soon as it holds at least `TRANSCRIPT_PASSAGE_MIN_CHARS`
 * characters, or when the next segment would take it past `TRANSCRIPT_PASSAGE_MAX_CHARS`; a segment is never split, so a long one is a passage of its own (the one exception: a segment over
 * `TRANSCRIPT_SEGMENT_SPLIT_CHARS`, which no speech engine writes, is cut at word boundaries so a replica's per-passage ceiling is never hit; every piece keeps the segment's start and end). A short last passage is merged
 * into the one before it when the two fit in the maximum. A passage starts where its first segment starts and ends where its last one ends. Whitespace is collapsed and a segment with no text is dropped.
 */
export const TRANSCRIPT_PASSAGE_MIN_CHARS = 400;
export const TRANSCRIPT_PASSAGE_MAX_CHARS = 800;
export const TRANSCRIPT_SEGMENT_SPLIT_CHARS = 3_000;
const AI_TOTAL_MAX_CHARS = 2 * 1024 * 1024;

export function groupTranscriptSegments(segments: readonly AiPassageInput[]): AiPassageInput[] {
  const units: Array<{ text: string; start: number; end: number }> = [];
  for (const segment of segments) {
    const text = segment.text.replace(/\s+/g, ' ').trim();
    if (text === '') continue;
    const start = Math.max(0, Math.trunc(segment.startSeconds ?? 0));
    const end = Math.max(start, Math.trunc(segment.endSeconds ?? start));
    for (const piece of text.length > TRANSCRIPT_SEGMENT_SPLIT_CHARS ? plainTextToPassages(text, PASSAGE_TARGET_CHARS) : [text]) units.push({ text: piece, start, end });
  }
  const groups: Array<{ text: string; start: number; end: number }> = [];
  let current: { text: string; start: number; end: number } | undefined;
  for (const unit of units) {
    if (current !== undefined && (current.text.length >= TRANSCRIPT_PASSAGE_MIN_CHARS || current.text.length + 1 + unit.text.length > TRANSCRIPT_PASSAGE_MAX_CHARS)) { groups.push(current); current = undefined; }
    current = current === undefined ? { ...unit } : { text: `${current.text} ${unit.text}`, start: current.start, end: Math.max(current.end, unit.end) };
  }
  if (current !== undefined) groups.push(current);
  const last = groups[groups.length - 1];
  const before = groups[groups.length - 2];
  if (last !== undefined && before !== undefined && last.text.length < TRANSCRIPT_PASSAGE_MIN_CHARS && before.text.length + 1 + last.text.length <= TRANSCRIPT_PASSAGE_MAX_CHARS) {
    groups.splice(groups.length - 2, 2, { text: `${before.text} ${last.text}`, start: before.start, end: Math.max(before.end, last.end) });
  }
  const out: AiPassageInput[] = [];
  let total = 0;
  for (const group of groups) {
    if (total + group.text.length > AI_TOTAL_MAX_CHARS) break;
    out.push({ text: group.text, startSeconds: group.start, endSeconds: group.end });
    total += group.text.length;
  }
  return out;
}

/** The passage block ID of one passage of an artifact. */
export const aiPassageBlockId = (kind: AiPassageArtifactKind, artifactId: string, startSeconds = 0, endSeconds?: number): string => {
  if (kind === 'summary') return `s.${artifactId}`;
  const start = Math.max(0, Math.min(9_999_999, Math.trunc(startSeconds)));
  return endSeconds === undefined ? `t${start}.${artifactId}` : `t${start}-${Math.max(start, Math.min(9_999_999, Math.trunc(endSeconds)))}.${artifactId}`;
};

/** Cuts the artifact's text into passages: a summary as one text, a transcript by the grouping rule of `groupTranscriptSegments` (each passage keeps its start and end). Text only, bounded per passage and per artifact. */
export function aiPassagesOf(kind: AiPassageArtifactKind, input: readonly AiPassageInput[]): AiPassageInput[] {
  if (kind === 'summary') return plainTextToPassages(input.map((p) => p.text).join('\n\n')).map((text) => ({ text }));
  return groupTranscriptSegments(input);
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
  for (const passage of cut) insert.run(itemId, ordinal++, aiPassageBlockId(kind, artifactId, passage.startSeconds, passage.endSeconds), kind, passage.text, sha256Hex(passage.text));
  classifyDerivedPassages(db, itemId);
  // `deleteAiPassages` already wrote a feed row when it removed some; one more row for the new text keeps the feed's revision honest (a replica replaces what it holds for the item).
  if (cut.length > 0 || had) noteDerivedPassagesChanged(db, itemId, at);
  return cut.length;
}
