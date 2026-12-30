import { createHash } from 'node:crypto';
import type { Db } from '@dude-devtools/sqlite-store';
import { noteDerivedPassagesChanged } from '../replica-passages.js';
import { classifyDerivedPassages } from '../sharing/provenance.js';

/**
 * Derived passages in the full-text index (32-SS3, Milestone 896 part B, PD-190, PD-198). The text a processor extracts from an item's original (here: the readable text of a bookmark's page)
 * becomes searchable by writing PASSAGES into `doc_blocks`, the table whose rows migration 0010's triggers keep in `doc_blocks_fts`. Nothing about the index or the search query changes, so a
 * hit on derived text ranks, filters, highlights and pages exactly like a hit on the owner's own text, and the item's own note passages stay searchable beside it.
 *
 * To live beside the materializer's passages (it deletes and rewrites an item's rows from the document, `savesphere/docs/materializer.ts`), derived passages use ordinals from
 * `DERIVED_ORDINAL_BASE` up, a range the note body never reaches (a note's passages count one per text block, bounded by the 4 MiB state ceiling), and the materializer touches only
 * ordinals below it. `kind` is `snapshot` and `block_id` is the derived artifact's id, so a hit says which artifact it came from. A purge cascades from the item; replacing or removing an artifact
 * deletes its passages here.
 *
 * `ocr` passages (32-SS4, Milestone 986, PD-230, PD-232) are the same mechanism with kind `ocr`: the text a recognition engine read from an image, a scan or a rendered PDF page. They live in the derived range too, and their
 * `block_id` is the page anchor, `p<page>.<artifactId>` for a PDF page (from 1) and `img.<artifactId>` for a single image, so a result says "in a scan, page 4" and a viewer can open the page; `deleteDerivedPassages` removes
 * them with their artifact. They are text only (a passage is cut at a word boundary near `PASSAGE_TARGET_CHARS`) and bounded by `PASSAGE_TOTAL_MAX_CHARS` per artifact.
 *
 * Annotation passages (32-SS4, Milestone 976, PD-232: the comments, text boxes and annotation ink of a PDF's `pdf-annotations` layers, kind `annotation`) have a range of their own from
 * `ANNOTATION_ORDINAL_BASE` up, above the derived range, written only by `savesphere/docs/annotation-passages.ts`; every query here stops below it, so neither range ever reads or removes the other's rows.
 */
export const DERIVED_ORDINAL_BASE = 1_000_000_000;
export const ANNOTATION_ORDINAL_BASE = 2_000_000_000;
/** The property passages (32-SS5, Milestone 1007, PD-244, kind `property`, `structure/property-index.ts`) have a range of their own above the annotation range; the annotation writer stops below it. */
export const PROPERTY_ORDINAL_BASE = 3_000_000_000;
export const SNAPSHOT_PASSAGE_KIND = 'snapshot';
export const OCR_PASSAGE_KIND = 'ocr';
/** A passage is cut at a word boundary near this length: long enough to rank on context, short enough for `snippet()`. */
export const PASSAGE_TARGET_CHARS = 1200;
/** At most this many characters of one artifact are indexed (the PD-204 source ceiling for text built from a capture). */
export const PASSAGE_TOTAL_MAX_CHARS = 2 * 1024 * 1024;

/** Markdown syntax removed for indexing: link and image targets, fences, markers and escapes, so a URL's parts and `**` never become tokens. */
function plainText(markdown: string): string {
  return markdown
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replace(/\[image: ([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:`{3,}|~{3,}).*$/gm, '')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/^\|?\s*(?:-{3,}\s*\|?\s*)+$/gm, '')
    .replace(/\\([\\`*_[\]<>&~|])/g, '$1')
    .replace(/[*~]{1,3}/g, '')
    .replace(/[|]/g, ' ');
}

/** Splits Markdown into passages: its blocks, merged up to the target length and cut at word boundaries, at most `PASSAGE_TOTAL_MAX_CHARS` characters in all. */
export function markdownToPassages(markdown: string, target = PASSAGE_TARGET_CHARS, totalMax = PASSAGE_TOTAL_MAX_CHARS): string[] {
  return blocksToPassages(plainText(markdown), target, totalMax);
}

/** Splits plain text (what an OCR engine returned: no Markdown syntax is removed) into passages the same way. */
export function plainTextToPassages(text: string, target = PASSAGE_TARGET_CHARS, totalMax = PASSAGE_TOTAL_MAX_CHARS): string[] {
  return blocksToPassages(text, target, totalMax);
}

function blocksToPassages(text: string, target: number, totalMax: number): string[] {
  const blocks = text.split(/\n{2,}/).map((block) => block.replace(/\s+/g, ' ').trim()).filter((block) => block.length > 0);
  const out: string[] = [];
  let current = '';
  let total = 0;
  const flush = (): void => { if (current.length > 0) { out.push(current); current = ''; } };
  for (const block of blocks) {
    let rest = block;
    while (rest.length > 0) {
      if (total >= totalMax) { flush(); return out; }
      if (current.length > 0 && current.length + 1 + rest.length > target) flush();
      if (rest.length <= target) {
        current = current.length === 0 ? rest : `${current} ${rest}`;
        total += rest.length;
        rest = '';
      } else {
        let cut = rest.lastIndexOf(' ', target);
        if (cut < target / 2) cut = target;
        out.push(rest.slice(0, cut).trim());
        total += cut;
        rest = rest.slice(cut).trim();
      }
    }
  }
  flush();
  return out;
}

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Replaces the derived passages of one artifact (and only those) with `passages`. Run inside the transaction that records the artifact. */
export function replaceDerivedPassages(db: Db, itemId: string, artifactId: string, passages: readonly string[]): void {
  deleteDerivedPassages(db, itemId, artifactId);
  const last = db.prepare('SELECT MAX(ordinal) AS m FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ?').get(itemId, DERIVED_ORDINAL_BASE, ANNOTATION_ORDINAL_BASE) as { m: number | null };
  const insert = db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)');
  let ordinal = last.m === null ? DERIVED_ORDINAL_BASE : Number(last.m) + 1;
  for (const text of passages) insert.run(itemId, ordinal++, artifactId, SNAPSHOT_PASSAGE_KIND, text, sha256Hex(text));
  classifyDerivedPassages(db, itemId);
}

/** Removes the derived passages of one artifact: its snapshot passages (`block_id` the artifact) and its `ocr` passages (`block_id` ends with `.<artifactId>`). */
export function deleteDerivedPassages(db: Db, itemId: string, artifactId: string): void {
  const hadOcr = db.prepare(`SELECT 1 AS x FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ? AND kind = ? AND substr(block_id, instr(block_id, '.') + 1) = ?`)
    .get(itemId, DERIVED_ORDINAL_BASE, ANNOTATION_ORDINAL_BASE, OCR_PASSAGE_KIND, artifactId) !== undefined;
  db.prepare(
    `DELETE FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ?
       AND (block_id = ? OR (kind = ? AND substr(block_id, instr(block_id, '.') + 1) = ?))`,
  ).run(itemId, DERIVED_ORDINAL_BASE, ANNOTATION_ORDINAL_BASE, artifactId, OCR_PASSAGE_KIND, artifactId);
  // A replica is fed `ocr` passages only (PD-232): removing a snapshot artifact's rows is not a feed event.
  if (hadOcr) noteDerivedPassagesChanged(db, itemId);
}

/** The page anchor of an `ocr` passage: `p<page>.<artifactId>` for a PDF page (numbered from 1), `img.<artifactId>` for a single image (page 0). */
export const ocrPassageBlockId = (artifactId: string, page: number): string => (page >= 1 ? `p${page}.${artifactId}` : `img.${artifactId}`);

/** Replaces the `ocr` passages of ONE page of an artifact with `passages` (text only). Run inside the transaction that records the page. */
export function replaceOcrPagePassages(db: Db, itemId: string, artifactId: string, page: number, passages: readonly string[]): void {
  const blockId = ocrPassageBlockId(artifactId, page);
  const removed = Number(db.prepare('DELETE FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ? AND kind = ? AND block_id = ?').run(itemId, DERIVED_ORDINAL_BASE, ANNOTATION_ORDINAL_BASE, OCR_PASSAGE_KIND, blockId).changes);
  const last = db.prepare('SELECT MAX(ordinal) AS m FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ?').get(itemId, DERIVED_ORDINAL_BASE, ANNOTATION_ORDINAL_BASE) as { m: number | null };
  const insert = db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)');
  let ordinal = last.m === null ? DERIVED_ORDINAL_BASE : Number(last.m) + 1;
  for (const text of passages) insert.run(itemId, ordinal++, blockId, OCR_PASSAGE_KIND, text, sha256Hex(text));
  classifyDerivedPassages(db, itemId);
  // One `passages` feed row per change (PD-232), none when the page had nothing before and has nothing now.
  if (removed > 0 || passages.length > 0) noteDerivedPassagesChanged(db, itemId);
}
