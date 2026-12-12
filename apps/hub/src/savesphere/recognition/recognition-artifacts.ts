import type { BlobStore } from '../../blobs/blob-store.js';
import { addBlobRef, recordBlob, removeBlobRef } from '../../blobs/registry.js';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { AWAITING_RECOGNITION_KIND } from '../processing/extract-text-service.js';
import { MAX_PAGE_TEXT_CHARS, meanConfidence, pageState, sanitizePageRecognition } from './processors.js';
import type { PageRecognition, PageState, RecognitionProvenance } from './processors.js';
import { isVaultItem } from './vault-guard.js';

/**
 * Recognition results as DERIVED ARTIFACTS (32-SS4, Milestone 983; PD-229, PD-230; the 32-SS3 identity of migration 0016). One run of one processor on one source (a file's original, an attachment, a rendered
 * page) is one `derived_artifacts` row of kind `recognized-text` whose identity is (item, source SHA-256, processor, processor version), so the same engine build never runs twice on the same bytes. Beside it,
 * one `recognition_pages` row per page (migration 0027) holds the page's state (`recognized`, `low-confidence`, `empty`, `failed`), the engine and its version, the confidence and the closed reason. The text is a
 * blob (owner kind `derived-artifact`) whose front matter carries the provenance: processor and version, engine, parameter hash, source SHA-256 and time, then one line per page.
 *
 * - **A new engine or version never replaces text by itself.** Recording a result for a source that already has one from ANOTHER processor or version is what the owner's "Re-run recognition" does, and only
 *   then are the old artifact, its pages, its blob reference and (for the same processor family) its passages replaced, in one transaction.
 * - **A failed run is recorded** (`state = 'failed'`, one closed code) so it is not retried until the version changes (the 32-SS3 rule), and audited as `savesphere.ocr-failed` (ids, the processor and the code).
 * - **The badge.** A recorded result removes the item's `awaiting-text-recognition` marker for that source ("recognized", "low confidence" and "nothing found, with a reason" all leave the badge: PD-230, PD-231).
 * - **Vault items are refused** (`vault-type`) before anything is read or written (PD-138). Passages (the searchable `ocr` rows) arrive with Milestone 986, which owns the coverage; this module does not touch the index.
 * - Audit rows carry ids, counts and codes only: never the text, a name or a title.
 */
export const RECOGNIZED_TEXT_KIND = 'recognized-text';
const BLOB_MAX_BYTES = MAX_PAGE_TEXT_CHARS * 4 + 256 * 1024;

export interface RecordRecognitionInput {
  itemId: string;
  provenance: RecognitionProvenance;
  /** The pages of the source in order. A PDF page is numbered from 1; a single image is page 0. */
  pages: readonly PageRecognition[];
  /** The owner's low-confidence threshold at the time of the run. */
  threshold: number;
  /** `ocr` writes `savesphere.ocr-completed`; `ink` (Hub-fallback strokes, recovered Samsung ink) writes nothing here, its own service audits. */
  family: 'ocr' | 'ink';
  actor: SaveSphereActor;
}

export type RecordRecognitionOutcome =
  | { state: 'recorded'; artifactId: string; pages: number; lowConfidence: number; empty: number; replaced: number }
  | { state: 'unchanged'; artifactId: string }
  | { state: 'gone' };

export interface RecordFailureInput {
  itemId: string;
  provenance: RecognitionProvenance;
  /** One closed code (`engine-failed`, `timeout`, `too-large`, `unsupported-image`, ...), at most 64 characters. */
  code: string;
  family: 'ocr' | 'ink';
  actor: SaveSphereActor;
}

export interface RecognitionArtifacts {
  record(input: RecordRecognitionInput): Promise<RecordRecognitionOutcome>;
  recordFailure(input: RecordFailureInput): { state: 'recorded' | 'unchanged' | 'gone' };
}

const quoted = (value: string): string => JSON.stringify(value).replace(/</g, '\\u003c');

/** The artifact's file: provenance as a front-matter block of JSON-quoted values (valid YAML, no raw `<`), one line per page, then the text of each page after a form feed. */
export function recognizedTextFile(provenance: RecognitionProvenance, pages: ReadonlyArray<{ page: number; text: string; state: PageState; confidence: number | null; reducedResolution?: boolean }>): string {
  const lines = [
    '---', `processor: ${quoted(provenance.processor)}`, `processorVersion: ${quoted(provenance.processorVersion)}`, `engine: ${quoted(provenance.engine)}`, `paramsHash: ${quoted(provenance.paramsHash)}`,
    `sourceSha256: ${quoted(provenance.sourceSha256)}`, `recognizedAt: ${quoted(provenance.at)}`, `pageCount: ${pages.length}`,
  ];
  for (const p of pages) {
    lines.push(`page: ${quoted(`${p.page}:${p.state}:${p.confidence === null ? '-' : p.confidence.toFixed(3)}${p.reducedResolution === true ? ':reduced' : ''}`)}`);
  }
  lines.push('---', '');
  return `${lines.join('\n')}${pages.map((p) => p.text).join('\f')}`;
}

export function createRecognitionArtifacts(ctx: SaveSphereContext, deps: { blobs?: Pick<BlobStore, 'put'> }): RecognitionArtifacts {
  const { db } = ctx;

  const identityRow = (itemId: string, source: string, processor: string, version: string): { id: string; state: string } | undefined =>
    db.prepare('SELECT id, state FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND processor = ? AND processor_version = ?').get(itemId, source, processor, version) as { id: string; state: string } | undefined;

  /** Removes the recognized-text artifacts of this item and source that another processor or version made (the re-run's replacement), with their blob references. Returns how many went. */
  function dropOthers(itemId: string, source: string, processor: string, version: string, at: number): number {
    const rows = db.prepare(
      `SELECT id, output_sha256 FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ? AND NOT (processor = ? AND processor_version = ?)`,
    ).all(itemId, source, RECOGNIZED_TEXT_KIND, processor, version) as unknown as Array<{ id: string; output_sha256: string | null }>;
    for (const row of rows) {
      if (row.output_sha256 !== null) removeBlobRef(db, { sha256: row.output_sha256, ownerKind: 'derived-artifact', ownerId: row.id, now: at });
      db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(row.id);
    }
    return rows.length;
  }

  const itemLive = (itemId: string): boolean => {
    const row = db.prepare('SELECT trashed_at FROM items WHERE id = ?').get(itemId) as { trashed_at: string | null } | undefined;
    return row !== undefined && row.trashed_at === null;
  };

  function refuseVault(itemId: string): void {
    if (isVaultItem(db, itemId)) throw new SaveSphereError('vault-type', 'A vault item is never recognized on the Hub.');
  }

  async function record(input: RecordRecognitionInput): Promise<RecordRecognitionOutcome> {
    refuseVault(input.itemId);
    const { provenance } = input;
    if (!itemLive(input.itemId)) return { state: 'gone' };
    const existing = identityRow(input.itemId, provenance.sourceSha256, provenance.processor, provenance.processorVersion);
    if (existing !== undefined && existing.state === 'ok') return { state: 'unchanged', artifactId: existing.id };

    const cleaned = input.pages.map((page) => sanitizePageRecognition(page));
    const states = cleaned.map((page) => pageState(page, input.threshold));
    const file = Buffer.from(recognizedTextFile(provenance, cleaned.map((page, i) => ({ page: page.page, text: page.text, state: states[i]!, confidence: page.confidence, ...(page.reducedResolution === true ? { reducedResolution: true } : {}) }))), 'utf8');
    if (deps.blobs === undefined) throw new SaveSphereError('invalid', 'Recognition results cannot be stored on this Hub.');
    const stored = await deps.blobs.put(file, { maxBytes: BLOB_MAX_BYTES });
    const artifactId = ctx.newId();
    const outcome = commit(ctx, (): RecordRecognitionOutcome => {
      if (!itemLive(input.itemId)) return { state: 'gone' };
      const at = ctx.now();
      // A failed row of this very identity is replaced by the new result (a retry after the owner fixed the cause).
      if (existing !== undefined) db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(existing.id);
      const replaced = dropOthers(input.itemId, provenance.sourceSha256, provenance.processor, provenance.processorVersion, at);
      recordBlob(db, { sha256: stored.sha256, size: stored.size, now: at, created: stored.created });
      db.prepare(
        `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, 'ok', NULL, ?, ?, ?)`,
      ).run(artifactId, input.itemId, RECOGNIZED_TEXT_KIND, provenance.sourceSha256, provenance.processor, provenance.processorVersion, provenance.paramsHash, stored.sha256, stored.size, provenance.at);
      addBlobRef(db, { sha256: stored.sha256, ownerKind: 'derived-artifact', ownerId: artifactId, now: at });
      const insertPage = db.prepare(
        `INSERT INTO recognition_pages(artifact_id, page, item_id, state, engine, engine_version, confidence, reduced_resolution, reason, recognized_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      cleaned.forEach((page, i) => {
        const state = states[i]!;
        insertPage.run(artifactId, page.page, input.itemId, state, provenance.engine, provenance.processorVersion, page.confidence, page.reducedResolution === true ? 1 : 0, state === 'empty' ? 'nothing-recognized' : null, provenance.at);
      });
      // The badge: a recorded result (readable, low confidence or "nothing found, with a reason") ends "awaiting text recognition" for this source.
      db.prepare('DELETE FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ?').run(input.itemId, provenance.sourceSha256, AWAITING_RECOGNITION_KIND);
      const lowConfidence = states.filter((s) => s === 'low-confidence').length;
      const empty = states.filter((s) => s === 'empty').length;
      if (input.family === 'ocr') {
        auditEvent(ctx, {
          event: 'savesphere.ocr-completed', actor: input.actor, at, dedupeKey: `ocr.completed:${artifactId}`,
          detail: { itemId: input.itemId, artifactId, processor: provenance.processor, version: provenance.processorVersion, pages: cleaned.length, lowConfidence, empty, confidence: Math.round((meanConfidence(cleaned.map((p) => p.confidence)) ?? 0) * 100) / 100 },
        });
      }
      return { state: 'recorded', artifactId, pages: cleaned.length, lowConfidence, empty, replaced };
    });
    return outcome;
  }

  function recordFailure(input: RecordFailureInput): { state: 'recorded' | 'unchanged' | 'gone' } {
    refuseVault(input.itemId);
    const { provenance } = input;
    const code = input.code.slice(0, 64);
    return commit(ctx, () => {
      if (!itemLive(input.itemId)) return { state: 'gone' as const };
      const existing = identityRow(input.itemId, provenance.sourceSha256, provenance.processor, provenance.processorVersion);
      if (existing !== undefined) return { state: 'unchanged' as const };
      const at = ctx.now();
      const id = ctx.newId();
      db.prepare(
        `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, 'failed', ?, NULL, NULL, ?)`,
      ).run(id, input.itemId, RECOGNIZED_TEXT_KIND, provenance.sourceSha256, provenance.processor, provenance.processorVersion, provenance.paramsHash, code, iso(at));
      if (input.family === 'ocr') {
        auditEvent(ctx, {
          event: 'savesphere.ocr-failed', outcome: 'failure', actor: input.actor, at, dedupeKey: `ocr.failed:${id}`,
          detail: { itemId: input.itemId, processor: provenance.processor, version: provenance.processorVersion, reason: code },
        });
      }
      return { state: 'recorded' as const };
    });
  }

  return { record, recordFailure };
}
