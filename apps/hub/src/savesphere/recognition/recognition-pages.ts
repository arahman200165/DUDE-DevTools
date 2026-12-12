import type { Db } from '@dude-devtools/sqlite-store';
import type { BlobStore } from '../../blobs/blob-store.js';
import { AWAITING_RECOGNITION_KIND, TEXT_EXTRACT_ARTIFACT_KIND } from '../processing/extract-text-service.js';

/**
 * Which pages of a source still need recognition (32-SS4, Milestone 986; PD-230). Pure database reads (and one bounded blob read for the page flags): the page job, the artifact writer, the sweep and the backfill all
 * ask the same questions through here, so they can never disagree about what is left.
 *
 * - **Expected pages.** A PDF's pages with no text layer are the `awaiting-text-recognition` flags the 32-SS3 extraction wrote into the front matter of its `extracted-text` artifact (`pageFlags`); a single image is page 0.
 * - **Settled pages.** A page is settled when ANY recognition result for the source holds a row for it that is not `skipped`: recognized, low confidence, empty or failed. Text from another engine or version settles a page too
 *   (a new engine never re-reads by itself; the owner's re-run does). A `skipped` row (the rendering component is missing) is not settled: the next run takes it again.
 * - **Pending pages** are the expected pages that are not settled.
 */
export const SETTLED_PAGE_STATES = ['recognized', 'low-confidence', 'empty', 'failed'] as const;
const FLAGS_HEAD_BYTES = 128 * 1024;

/** The page numbers (from 1) whose flag is `awaiting-text-recognition` in an `extracted-text` file's front matter, or undefined when the front matter has no `pageFlags` line. */
export function awaitingPagesOfFrontMatter(text: string): number[] | undefined {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (head === undefined) return undefined;
  const line = /^pageFlags: \[(.*)\]$/m.exec(head)?.[1];
  if (line === undefined) return undefined;
  const flags = line.length === 0 ? [] : line.split(', ').map((entry) => { try { return JSON.parse(entry) as unknown; } catch { return null; } });
  const pages: number[] = [];
  flags.forEach((flag, index) => { if (flag === 'awaiting-text-recognition') pages.push(index + 1); });
  return pages;
}

/** Reads at most the first `max` bytes of a blob as text (the front matter is at the start); undefined when the blob cannot be read. */
export async function readBlobHead(blobs: Pick<BlobStore, 'open'>, sha256: string, max = FLAGS_HEAD_BYTES): Promise<string | undefined> {
  return (await readBlobBytes(blobs, sha256, max))?.toString('utf8');
}

/** Reads at most the first `max` bytes of a blob; undefined when the blob cannot be read. */
export async function readBlobBytes(blobs: Pick<BlobStore, 'open'>, sha256: string, max: number): Promise<Buffer | undefined> {
  try {
    const stream = await blobs.open(sha256);
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      length += chunk.length;
      if (length >= max) break;
    }
    stream.destroy();
    return Buffer.concat(chunks).subarray(0, max);
  } catch {
    return undefined;
  }
}

/** The PDF pages of `source` that need recognition, from the extraction artifact; an empty list when there is no extraction artifact (nothing known) or no flagged page. */
export async function expectedPdfPages(db: Db, blobs: Pick<BlobStore, 'open'>, itemId: string, source: string): Promise<number[]> {
  const row = db.prepare("SELECT output_sha256 FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ? AND state = 'ok'").get(itemId, source, TEXT_EXTRACT_ARTIFACT_KIND) as { output_sha256: string | null } | undefined;
  if (row?.output_sha256 === null || row === undefined) return [];
  const head = await readBlobHead(blobs, row.output_sha256);
  return head === undefined ? [] : awaitingPagesOfFrontMatter(head) ?? [];
}

/** The pages of `source` that already have a settled result (any engine), and whether the source has an artifact-level failure (an image that could not be read). */
export function settledPages(db: Db, itemId: string, source: string): { pages: Set<number>; failedWhole: boolean } {
  const pages = new Set<number>();
  const rows = db.prepare(
    `SELECT p.page AS page FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id
      WHERE a.item_id = ? AND a.source_sha256 = ? AND a.kind = 'recognized-text' AND a.state = 'ok' AND p.state IN (${SETTLED_PAGE_STATES.map(() => '?').join(', ')})`,
  ).all(itemId, source, ...SETTLED_PAGE_STATES) as unknown as Array<{ page: number }>;
  for (const row of rows) pages.add(Number(row.page));
  const failed = db.prepare("SELECT 1 AS x FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = 'recognized-text' AND state = 'failed'").get(itemId, source) !== undefined;
  if (failed) pages.add(0);
  return { pages, failedWhole: failed };
}

/** `expected` minus the settled pages. */
export function pendingPages(db: Db, itemId: string, source: string, expected: readonly number[]): number[] {
  const { pages } = settledPages(db, itemId, source);
  return expected.filter((page) => !pages.has(page));
}

/** Removes the awaiting marker of `source` (the badge). */
export function removeAwaitingMarker(db: Db, itemId: string, source: string): void {
  db.prepare('DELETE FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ?').run(itemId, source, AWAITING_RECOGNITION_KIND);
}

/** The item has an awaiting marker for `source`. */
export function hasAwaitingMarker(db: Db, itemId: string, source: string): boolean {
  return db.prepare('SELECT 1 AS x FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ?').get(itemId, source, AWAITING_RECOGNITION_KIND) !== undefined;
}
