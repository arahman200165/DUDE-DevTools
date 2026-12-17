import type { BlobStore } from '../../blobs/blob-store.js';
import { addBlobRef, recordBlob, removeBlobRef } from '../../blobs/registry.js';
import { PASSAGE_TOTAL_MAX_CHARS, deleteDerivedPassages, plainTextToPassages, replaceOcrPagePassages } from '../processing/derived-passages.js';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { AWAITING_RECOGNITION_KIND } from '../processing/extract-text-service.js';
import { MAX_PAGE_TEXT_CHARS, meanConfidence, pageState, sanitizePageRecognition } from './processors.js';
import type { PageRecognition, PageState, RecognitionProvenance } from './processors.js';
import { pendingPages, readBlobHead, removeAwaitingMarker } from './recognition-pages.js';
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
 * - **Vault items are refused** (`vault-type`) before anything is read or written (PD-138).
 * - **Passages (Milestone 986, PD-232).** A recorded page's text becomes `ocr` passages in `doc_blocks` through the derived-passages mechanism (page anchor `p<page>.<artifact>`, `img.<artifact>` for an image), text only and bounded;
 *   they are written, replaced and removed in the same transaction as the artifact and its page rows, so the index never holds text the artifact does not.
 * - **PDF pages (`recordPage`).** A scanned PDF is read one page at a time (`ocr.page`), so its artifact grows page by page: one artifact per (item, PDF, processor, version), rewritten as each page lands (one blob, the
 *   old one released in the same transaction), under a lock so two page jobs never lose each other's page. A page is `recognized`, `low-confidence`, `empty`, `failed` (a closed reason) or `skipped` (the rendering
 *   component is missing: not settled, the next run takes it again).
 * - **The badge (Milestone 986).** The awaiting marker leaves when every expected page of the source is settled and at least one page was read ("successful recognition", PD-230); a source that read nothing at all keeps it, and
 *   the page rows keep the reason.
 * - Audit rows carry ids, counts and codes only: never the text, a name or a title.
 */
export const RECOGNIZED_TEXT_KIND = 'recognized-text';
/** The states a page row can hold in the stored file (the engine results plus the two the job decides). */
export type StoredPageState = PageState | 'failed' | 'skipped';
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

/** What one page of a PDF came to: an engine result, a closed failure reason, or "not rendered" (skipped: the rendering component is missing). */
export type PageResult =
  | { kind: 'recognized'; recognition: PageRecognition }
  | { kind: 'failed'; reason: string }
  | { kind: 'skipped'; reason: string };

export interface RecordPageInput {
  itemId: string;
  provenance: RecognitionProvenance;
  /** The page number from 1. */
  page: number;
  result: PageResult;
  /** The pages of this source that need recognition (the extraction's flags), so the badge knows when the source is settled. */
  expectedPages: readonly number[];
  threshold: number;
  actor: SaveSphereActor;
}

export type RecordPageOutcome =
  | { state: 'recorded'; artifactId: string; page: number; pageState: StoredPageState; settled: boolean; badgeRemoved: boolean }
  | { state: 'unchanged'; artifactId: string }
  | { state: 'gone' };

/** One page as the stored file lists it. */
export interface StoredPage { page: number; state: StoredPageState; confidence: number | null; reducedResolution: boolean; reason: string | undefined; text: string }

/** Reads the pages of a stored `recognized-text` file (the inverse of `recognizedTextFile`). Lines that do not parse are ignored; text and page lines pair up in order. */
export function parseRecognizedTextFile(file: string): StoredPage[] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(file);
  if (match === null) return [];
  const head = match[1]!;
  const body = file.slice(match[0].length);
  const entries: Array<Omit<StoredPage, 'text'>> = [];
  for (const line of head.split(/\r?\n/)) {
    const raw = /^page: (".*")$/.exec(line)?.[1];
    if (raw === undefined) continue;
    let value: unknown;
    try { value = JSON.parse(raw); } catch { continue; }
    if (typeof value !== 'string') continue;
    const [pageText, state, confidence, ...rest] = value.split(':');
    const page = Number(pageText);
    if (!Number.isInteger(page) || page < 0 || state === undefined || !['recognized', 'low-confidence', 'empty', 'failed', 'skipped'].includes(state)) continue;
    entries.push({
      page, state: state as StoredPageState, confidence: confidence === undefined || confidence === '-' ? null : Number(confidence), reducedResolution: rest.includes('reduced'),
      reason: rest.find((part) => part.startsWith('reason='))?.slice(7),
    });
  }
  const texts = body.split('\f');
  return entries.map((entry, i) => ({ ...entry, text: texts[i] ?? '' }));
}

export interface RecognitionArtifacts {
  record(input: RecordRecognitionInput): Promise<RecordRecognitionOutcome>;
  /** Adds one PDF page's result to the source's artifact (created on the first page), with its passages, and resolves the badge. Serialised: concurrent calls queue. */
  recordPage(input: RecordPageInput): Promise<RecordPageOutcome>;
  recordFailure(input: RecordFailureInput): { state: 'recorded' | 'unchanged' | 'gone' };
  /**
   * The third badge outcome (Milestone 987, PD-231): a source whose every expected page is settled and none was read is "not recognizable" with a closed reason (`not-readable` when a page failed, else `nothing-recognized`).
   * The awaiting marker row is kept as a FAILED row carrying the reason (so nothing sweeps it as awaiting and the item view says "not recognizable"). Does nothing while a page is pending, when a page was read (the marker is
   * removed instead) or when there is no marker.
   */
  settleUnreadable(input: { itemId: string; sourceSha256: string; expectedPages: readonly number[] }): 'marked' | 'removed' | 'not-settled' | 'no-marker' | 'gone';
  /**
   * The owner's cloud recognition of one PDF page supersedes the text another processor read for that same page (Milestone 1031; the owner asked for it, as for the re-run): the OTHER artifacts' row for `page` of the source
   * and its `ocr` passages go, in one transaction, so a search never finds two readings of one page. The artifacts and their other pages stay. Returns how many page rows went.
   */
  retirePageOf(input: { itemId: string; sourceSha256: string; page: number; keepArtifactId: string }): number;
}

/** The whole of a stored result file (bounded by the blob ceiling). */
async function readWhole(blobs: Pick<BlobStore, 'open'>, sha256: string): Promise<string | undefined> {
  return readBlobHead(blobs, sha256, BLOB_MAX_BYTES);
}

const quoted = (value: string): string => JSON.stringify(value).replace(/</g, '\\u003c');

/** The artifact's file: provenance as a front-matter block of JSON-quoted values (valid YAML, no raw `<`), one line per page, then the text of each page after a form feed. */
export function recognizedTextFile(provenance: RecognitionProvenance, pages: ReadonlyArray<{ page: number; text: string; state: StoredPageState; confidence: number | null; reducedResolution?: boolean; reason?: string }>): string {
  const lines = [
    '---', `processor: ${quoted(provenance.processor)}`, `processorVersion: ${quoted(provenance.processorVersion)}`, `engine: ${quoted(provenance.engine)}`, `paramsHash: ${quoted(provenance.paramsHash)}`,
    `sourceSha256: ${quoted(provenance.sourceSha256)}`, `recognizedAt: ${quoted(provenance.at)}`, `pageCount: ${pages.length}`,
  ];
  for (const p of pages) {
    lines.push(`page: ${quoted(`${p.page}:${p.state}:${p.confidence === null ? '-' : p.confidence.toFixed(3)}${p.reducedResolution === true ? ':reduced' : ''}${p.reason === undefined ? '' : `:reason=${p.reason}`}`)}`);
  }
  lines.push('---', '');
  return `${lines.join('\n')}${pages.map((p) => p.text).join('\f')}`;
}

export function createRecognitionArtifacts(ctx: SaveSphereContext, deps: { blobs?: Pick<BlobStore, 'put' | 'open'> }): RecognitionArtifacts {
  const { db } = ctx;

  const identityRow = (itemId: string, source: string, processor: string, version: string): { id: string; state: string } | undefined =>
    db.prepare('SELECT id, state FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND processor = ? AND processor_version = ?').get(itemId, source, processor, version) as { id: string; state: string } | undefined;

  /** Removes the recognized-text artifacts of this item and source that another processor or version made (the re-run's replacement), with their blob references. Returns how many went. */
  function dropOthers(itemId: string, source: string, processor: string, version: string, at: number): number {
    const rows = db.prepare(
      `SELECT id, output_sha256 FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ? AND NOT (processor = ? AND processor_version = ?)`,
    ).all(itemId, source, RECOGNIZED_TEXT_KIND, processor, version) as unknown as Array<{ id: string; output_sha256: string | null }>;
    for (const row of rows) {
      deleteDerivedPassages(db, itemId, row.id);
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
      // The badge (PD-230): a result that read something ends "awaiting text recognition" for this source; a source that read nothing keeps it, and its page rows keep the reason.
      if (states.some((state) => state !== 'empty')) removeAwaitingMarker(db, input.itemId, provenance.sourceSha256);
      if (input.family === 'ocr') {
        cleaned.forEach((page, i) => replaceOcrPagePassages(db, input.itemId, artifactId, page.page, states[i] === 'empty' ? [] : plainTextToPassages(page.text)));
      }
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

  // ---- PDF pages -----------------------------------------------------------------------------------------------------------------------------------------------------

  let pageLock: Promise<unknown> = Promise.resolve();

  async function recordPageLocked(input: RecordPageInput): Promise<RecordPageOutcome> {
    refuseVault(input.itemId);
    const { provenance } = input;
    if (!itemLive(input.itemId)) return { state: 'gone' };
    if (deps.blobs === undefined) throw new SaveSphereError('invalid', 'Recognition results cannot be stored on this Hub.');
    const existing = identityRow(input.itemId, provenance.sourceSha256, provenance.processor, provenance.processorVersion);
    let kept: StoredPage[] = [];
    if (existing !== undefined && existing.state === 'ok') {
      const row = db.prepare('SELECT output_sha256 FROM derived_artifacts WHERE id = ?').get(existing.id) as { output_sha256: string | null };
      const head = row.output_sha256 === null ? undefined : await readWhole(deps.blobs, row.output_sha256);
      kept = head === undefined ? [] : parseRecognizedTextFile(head);
      const already = kept.find((p) => p.page === input.page);
      if (already !== undefined && already.state !== 'skipped') return { state: 'unchanged', artifactId: existing.id };
    }
    const sanitized = input.result.kind === 'recognized' ? sanitizePageRecognition({ ...input.result.recognition, page: input.page }) : undefined;
    const budget = Math.max(0, PASSAGE_TOTAL_MAX_CHARS - kept.filter((p) => p.page !== input.page).reduce((sum, p) => sum + p.text.length, 0));
    let state: StoredPageState;
    let reason: string | undefined;
    let text = '';
    let confidence: number | null = null;
    if (sanitized !== undefined) {
      text = sanitized.text.slice(0, budget);
      confidence = sanitized.confidence;
      // The artifact's text budget (2 MiB, the PD-204 ceiling) is spent: a page that read text but has no room for it is a recorded failure, not a retry.
      state = sanitized.text.replace(/\s+/g, '').length >= 3 && text.replace(/\s+/g, '').length < 3 ? 'failed' : pageState({ text, confidence }, input.threshold);
      if (state === 'failed') reason = 'text-limit';
      else if (state === 'empty') reason = 'nothing-recognized';
    } else {
      state = input.result.kind === 'failed' ? 'failed' : 'skipped';
      reason = (input.result as { reason: string }).reason.slice(0, 64);
    }
    const reduced = sanitized?.reducedResolution === true;
    const pages: StoredPage[] = [...kept.filter((p) => p.page !== input.page), { page: input.page, state, confidence, reducedResolution: reduced, reason, text }].sort((a, b) => a.page - b.page);
    const file = Buffer.from(recognizedTextFile(provenance, pages.map((p) => ({ page: p.page, text: p.text, state: p.state, confidence: p.confidence, ...(p.reducedResolution ? { reducedResolution: true } : {}), ...(p.reason === undefined ? {} : { reason: p.reason }) }))), 'utf8');
    const stored = await deps.blobs.put(file, { maxBytes: BLOB_MAX_BYTES });
    const passages = state === 'recognized' || state === 'low-confidence' ? plainTextToPassages(text) : [];
    return commit(ctx, (): RecordPageOutcome => {
      if (!itemLive(input.itemId)) return { state: 'gone' };
      const at = ctx.now();
      let artifactId: string;
      const current = identityRow(input.itemId, provenance.sourceSha256, provenance.processor, provenance.processorVersion);
      recordBlob(db, { sha256: stored.sha256, size: stored.size, now: at, created: stored.created });
      if (current !== undefined && current.state === 'ok') {
        artifactId = current.id;
        const old = db.prepare('SELECT output_sha256 FROM derived_artifacts WHERE id = ?').get(artifactId) as { output_sha256: string | null };
        if (old.output_sha256 !== null && old.output_sha256 !== stored.sha256) removeBlobRef(db, { sha256: old.output_sha256, ownerKind: 'derived-artifact', ownerId: artifactId, now: at });
        db.prepare('UPDATE derived_artifacts SET output_sha256 = ?, output_size = ?, params_hash = ? WHERE id = ?').run(stored.sha256, stored.size, provenance.paramsHash, artifactId);
        addBlobRef(db, { sha256: stored.sha256, ownerKind: 'derived-artifact', ownerId: artifactId, now: at });
      } else {
        if (current !== undefined) db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(current.id);
        artifactId = ctx.newId();
        db.prepare(
          `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, 'ok', NULL, ?, ?, ?)`,
        ).run(artifactId, input.itemId, RECOGNIZED_TEXT_KIND, provenance.sourceSha256, provenance.processor, provenance.processorVersion, provenance.paramsHash, stored.sha256, stored.size, provenance.at);
        addBlobRef(db, { sha256: stored.sha256, ownerKind: 'derived-artifact', ownerId: artifactId, now: at });
      }
      db.prepare(
        `INSERT OR REPLACE INTO recognition_pages(artifact_id, page, item_id, state, engine, engine_version, confidence, reduced_resolution, reason, recognized_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(artifactId, input.page, input.itemId, state, provenance.engine, provenance.processorVersion, confidence, reduced ? 1 : 0, reason ?? null, provenance.at);
      replaceOcrPagePassages(db, input.itemId, artifactId, input.page, passages);
      const pending = pendingPages(db, input.itemId, provenance.sourceSha256, input.expectedPages);
      const settled = pending.length === 0;
      // Every recognized-text artifact of the source counts (Milestone 987: a handwritten PDF can have pages read by an ink engine and others by OCR, each its own artifact).
      const read = Number((db.prepare(
        `SELECT COUNT(*) AS n FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id
          WHERE a.item_id = ? AND a.source_sha256 = ? AND a.kind = 'recognized-text' AND a.state = 'ok' AND p.state IN ('recognized', 'low-confidence')`,
      ).get(input.itemId, provenance.sourceSha256) as { n: number }).n);
      let badgeRemoved = false;
      if (settled && read > 0) {
        const marker = db.prepare('SELECT 1 AS x FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ?').get(input.itemId, provenance.sourceSha256, AWAITING_RECOGNITION_KIND);
        removeAwaitingMarker(db, input.itemId, provenance.sourceSha256);
        badgeRemoved = marker !== undefined;
      }
      if (state === 'failed') {
        auditEvent(ctx, {
          event: 'savesphere.ocr-failed', outcome: 'failure', actor: input.actor, at, dedupeKey: `ocr.failed:${artifactId}:${input.page}`,
          detail: { itemId: input.itemId, processor: provenance.processor, version: provenance.processorVersion, page: input.page, reason: reason ?? 'engine-failed' },
        });
      }
      if (settled) {
        const rows = db.prepare('SELECT state, confidence FROM recognition_pages WHERE artifact_id = ?').all(artifactId) as unknown as Array<{ state: string; confidence: number | null }>;
        auditEvent(ctx, {
          event: 'savesphere.ocr-completed', actor: input.actor, at, dedupeKey: `ocr.completed:${artifactId}`,
          detail: {
            itemId: input.itemId, artifactId, processor: provenance.processor, version: provenance.processorVersion, pages: rows.length, lowConfidence: rows.filter((r) => r.state === 'low-confidence').length,
            empty: rows.filter((r) => r.state === 'empty').length, failed: rows.filter((r) => r.state === 'failed').length, confidence: Math.round((meanConfidence(rows.map((r) => (r.confidence === null ? null : Number(r.confidence)))) ?? 0) * 100) / 100,
          },
        });
      }
      return { state: 'recorded', artifactId, page: input.page, pageState: state, settled, badgeRemoved };
    });
  }

  function recordPage(input: RecordPageInput): Promise<RecordPageOutcome> {
    const run = pageLock.then(() => recordPageLocked(input));
    pageLock = run.catch(() => undefined);
    return run;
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

  function settleUnreadable(input: { itemId: string; sourceSha256: string; expectedPages: readonly number[] }): 'marked' | 'removed' | 'not-settled' | 'no-marker' | 'gone' {
    refuseVault(input.itemId);
    return commit(ctx, () => {
      if (!itemLive(input.itemId)) return 'gone' as const;
      const marker = db.prepare("SELECT id FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ? AND state = 'ok'").get(input.itemId, input.sourceSha256, AWAITING_RECOGNITION_KIND) as { id: string } | undefined;
      if (marker === undefined) return 'no-marker' as const;
      if (pendingPages(db, input.itemId, input.sourceSha256, input.expectedPages).length > 0) return 'not-settled' as const;
      const rows = db.prepare(
        `SELECT p.state AS state FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id WHERE a.item_id = ? AND a.source_sha256 = ? AND a.kind = 'recognized-text' AND a.state = 'ok'`,
      ).all(input.itemId, input.sourceSha256) as unknown as Array<{ state: string }>;
      if (rows.some((r) => r.state === 'recognized' || r.state === 'low-confidence')) { removeAwaitingMarker(db, input.itemId, input.sourceSha256); return 'removed' as const; }
      const reason = rows.some((r) => r.state === 'failed') ? 'not-readable' : 'nothing-recognized';
      db.prepare("UPDATE derived_artifacts SET state = 'failed', error = ? WHERE id = ?").run(reason, marker.id);
      return 'marked' as const;
    });
  }

  function retirePageOf(input: { itemId: string; sourceSha256: string; page: number; keepArtifactId: string }): number {
    refuseVault(input.itemId);
    return commit(ctx, () => {
      if (!itemLive(input.itemId)) return 0;
      const others = db.prepare(
        `SELECT a.id AS id FROM derived_artifacts a JOIN recognition_pages p ON p.artifact_id = a.id AND p.page = ?
          WHERE a.item_id = ? AND a.source_sha256 = ? AND a.kind = 'recognized-text' AND a.state = 'ok' AND a.id <> ?`,
      ).all(input.page, input.itemId, input.sourceSha256, input.keepArtifactId) as unknown as Array<{ id: string }>;
      for (const other of others) {
        replaceOcrPagePassages(db, input.itemId, other.id, input.page, []);
        db.prepare('DELETE FROM recognition_pages WHERE artifact_id = ? AND page = ?').run(other.id, input.page);
      }
      return others.length;
    });
  }

  return { record, recordPage, recordFailure, settleUnreadable, retirePageOf };
}
