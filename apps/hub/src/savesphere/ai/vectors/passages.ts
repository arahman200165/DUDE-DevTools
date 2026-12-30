import type { Db } from '@dude-devtools/sqlite-store';
import { aiAllows } from '../../sharing/ai-eligibility.js';
import { VECTOR_EXCLUDED_PASSAGE_KINDS } from './vector-constants.js';

/**
 * The passages that are embedded (32-SS5, Milestone 1028; PD-255): every `doc_blocks` row of an item that is in the notes core (an `items` row: a vault item has none), is not in the trash and is not a vault id, whose text is
 * not blank, which a guest's policy does not exclude (PD-280, `ai-eligibility.ts`) and whose kind is not `summary` (a body block, a `property` passage, a `snapshot` (ink) passage, an `ocr`, `transcript` or `annotation` passage). This is the ONE definition the embedding processor, the
 * drift check and the status counts share.
 *
 * A passage is identified by (item id, block id, seq): block ids repeat (an OCR page has several passages with one block id), so `seq` is the rank of the row among the item's rows with the same block id, by ordinal.
 */
export interface EmbeddablePassage {
  itemId: string;
  blockId: string;
  seq: number;
  ordinal: number;
  kind: string;
  text: string;
  /** `doc_blocks.hash` (SHA-256 of the text). */
  hash: string;
  /** `doc_blocks.ai_class`: 1 is guest-written under `read`. */
  aiClass: number;
}

const EXCLUDED = VECTOR_EXCLUDED_PASSAGE_KINDS.map((k) => `'${k}'`).join(', ');

const BASE = `
  SELECT d.item_id AS item_id, d.block_id AS block_id, d.ordinal AS ordinal, d.kind AS kind, d.text AS text, d.hash AS hash, d.ai_class AS ai_class,
         ROW_NUMBER() OVER (PARTITION BY d.item_id, d.block_id ORDER BY d.ordinal) - 1 AS seq
    FROM doc_blocks d
    JOIN items i ON i.id = d.item_id
   WHERE i.trashed_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = d.item_id)
     AND d.kind NOT IN (${EXCLUDED})
     AND length(trim(d.text)) > 0`;

type Row = { item_id: string; block_id: string; ordinal: number | bigint; kind: string; text: string; hash: string; seq: number | bigint; ai_class: number | bigint };
const toPassage = (r: Row): EmbeddablePassage => ({ itemId: r.item_id, blockId: r.block_id, seq: Number(r.seq), ordinal: Number(r.ordinal), kind: r.kind, text: r.text, hash: r.hash, aiClass: Number(r.ai_class) });

/** The embeddable passages of one item in ordinal order (none for an ineligible item). */
export function embeddablePassagesOf(db: Db, itemId: string): EmbeddablePassage[] {
  return (db.prepare(`SELECT * FROM (${BASE} AND d.item_id = ?) WHERE ${aiAllows('cite')} ORDER BY ordinal`).all(itemId) as unknown as Row[]).map(toPassage);
}

/** The item ids that have at least one embeddable passage, in id order, after `after`. */
export function embeddableItemIdsAfter(db: Db, after: string | null, limit: number): string[] {
  return (db.prepare(
    `SELECT DISTINCT d.item_id AS item_id FROM doc_blocks d JOIN items i ON i.id = d.item_id
      WHERE i.trashed_at IS NULL AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = d.item_id) AND d.kind NOT IN (${EXCLUDED}) AND length(trim(d.text)) > 0 AND ${aiAllows('cite', 'd.ai_class')} AND (? IS NULL OR d.item_id > ?)
      ORDER BY d.item_id LIMIT ?`,
  ).all(after, after, Math.max(1, Math.trunc(limit))) as unknown as Array<{ item_id: string }>).map((r) => r.item_id);
}

/** How many embeddable passages the Hub has (status counts). */
export function countEmbeddablePassages(db: Db): number {
  return Number((db.prepare(
    `SELECT COUNT(*) AS n FROM doc_blocks d JOIN items i ON i.id = d.item_id
      WHERE i.trashed_at IS NULL AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = d.item_id) AND d.kind NOT IN (${EXCLUDED}) AND length(trim(d.text)) > 0 AND ${aiAllows('cite', 'd.ai_class')}`,
  ).get() as { n: number | bigint }).n);
}
