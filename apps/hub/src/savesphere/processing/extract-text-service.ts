import { createHash } from 'node:crypto';
import { isNoteLikeItemType } from '@dude-devtools/savesphere';
import type { Readable } from 'node:stream';
import type { BlobStore } from '../../blobs/blob-store.js';
import { addBlobRef, recordBlob, removeBlobRef } from '../../blobs/registry.js';
import { PermanentJobError } from '../../queue/job-error.js';
import type { JobResult } from '../../queue/job-kinds.js';
import type { EnqueueInput } from '../../queue/job-queue.js';
import { commit, iso } from '../context.js';
import type { SaveSphereContext } from '../context.js';
import { deleteDerivedPassages, markdownToPassages, replaceDerivedPassages } from './derived-passages.js';
import { DETECT_SNIFF_BYTES, detectContentType } from './detect-type.js';
import type { DocumentExtractor, DocumentFailureReason, ExtractableType } from './document-extractor.js';
import type { DocumentExtraction } from './document-extract.js';

/**
 * The text-extraction processors' job (32-SS3, Milestone 917, PD-198, PD-199): `capture.extract-text`. It is queued when a FILE item's `original` attachment is stored (the attachments service's
 * `onOriginalStored` hook, so the capture path, an upload, a watched file, an import commit and a new version of a file all take it; a failed enqueue never fails the capture, and a lost one is repaired by the next
 * change to the original: there is no sweep). The job reads the first bytes of the blob, detects the
 * type from them (`detect-type.ts`: never from the declared media type), and for a type that has text hands the original to the child-process extractor (`document-extractor.ts`).
 *
 * The result is a DERIVED ARTIFACT with provenance, exactly like the readable-text snapshot of a bookmark (`readable-text-service.ts`):
 *
 * - a `derived_artifacts` row, kind `extracted-text`, processor `text-extract` and version `1`, `source_sha256` the SHA-256 of the ORIGINAL, `params_hash` the hash of the limits that shaped the output;
 * - the text as a blob (owner kind `derived-artifact`): a front-matter block of JSON-quoted strings that carries the provenance (processor and version, the source attachment id and hash, the type, the page
 *   count and one flag per page for a PDF, `truncated`), then the text; and
 * - its passages in the full-text index (`derived-passages.ts`), so the file is found by what it says.
 *
 * Idempotent on (item, source hash, processor, version): the same original with the same processor version does nothing, whether the first run succeeded or failed (a failed row names a closed reason and is
 * not retried until the version changes). An item holds at most one ok artifact (a new original replaces the old text, its passages and its blob reference in one transaction); a failed run on a NEW
 * original keeps the earlier text.
 *
 * **Note attachments (32-SS4, Milestone 986, PD-230 amending PD-198).** The job also runs for a note's attachments (`onNoteAttachmentStored`): each source has its own artifacts (a note holds many files, so storing one never
 * drops another's text), and an attachment whose item is a note is read exactly like a file item's original. After the text layer is read the job queues recognition (`ExtractRecognitionHooks`, idempotent, only when an engine is
 * ready: the backfill and the sweep take the rest): a PDF's pages without a text layer go to `ocr.page`, an image (PNG, JPEG, BMP or GIF by its bytes) gets the awaiting marker and `ocr.image`. A failed enqueue never fails the job.
 *
 * Pages of a PDF with no text layer are flagged `awaiting-text-recognition` (recognition itself is 32-SS4: `savesphere/recognition/`). When at least one page is, a second row (kind `awaiting-text-recognition`, processor
 * `text-extract-pending`, no output) is the item-level flag the list shows as "awaiting text recognition"; recognition will resolve and remove it. It has the same lifetime as the text artifact.
 *
 * Outcomes are neutral and closed (the job result and `derived_artifacts.error` carry a code, never a message, a name or text).
 */
export const EXTRACT_TEXT_KIND = 'capture.extract-text';
export const EXTRACT_TEXT_MAX_ATTEMPTS = 3;
/** One attempt: the copy, the extraction (60 s wall clock) and the database work, with room for waiting behind another extraction. */
export const EXTRACT_TEXT_TIMEOUT_MS = 5 * 60_000;
export const TEXT_EXTRACT_PROCESSOR = 'text-extract';
export const TEXT_EXTRACT_PROCESSOR_VERSION = '1';
export const TEXT_EXTRACT_ARTIFACT_KIND = 'extracted-text';
export const AWAITING_RECOGNITION_PROCESSOR = 'text-extract-pending';
export const AWAITING_RECOGNITION_KIND = 'awaiting-text-recognition';
/** The plain words the list shows for an item with such pages. */
export const AWAITING_RECOGNITION_WORDS = 'awaiting text recognition';
/** The text of one artifact is cut at this many bytes (PD-204's ceiling for text built from a capture). */
export const EXTRACTED_TEXT_MAX_BYTES = 2 * 1024 * 1024;
export const EXTRACTED_TEXT_TRUNCATION_MARKER = '[The text was cut here: the document holds more than 2 MiB of text.]';
const BLOB_MAX_BYTES = EXTRACTED_TEXT_MAX_BYTES + 64 * 1024;

/** The queue entry for an original: one queued or running job per attachment. */
export function extractTextJob(attachmentId: string): EnqueueInput {
  return { kind: EXTRACT_TEXT_KIND, payload: { attachmentId }, idempotencyKey: `${EXTRACT_TEXT_KIND}:${attachmentId}`, priority: 0, maxAttempts: EXTRACT_TEXT_MAX_ATTEMPTS };
}

/** What the extraction job needs of the recognition framework (Milestone 986): whether an engine is ready, and the idempotent queue entries. Every method may throw; the job never fails because of it. */
export interface ExtractRecognitionHooks {
  ready(): Promise<boolean>;
  enqueueImage(itemId: string, attachmentId: string): void;
  enqueuePage(itemId: string, attachmentId: string, page: number): void;
}

export interface ExtractTextDeps {
  blobs: Pick<BlobStore, 'put' | 'open'>;
  /** The recognition framework's queue entries, a function because the framework is built after this service. Without it nothing is queued here (the sweep and the backfill still find the work). */
  recognition?: () => ExtractRecognitionHooks | undefined;
  /** The child-process extractor (`createDocumentExtractor`). Without it the job reports that extraction is not set up. */
  extract?: DocumentExtractor;
}

export interface ExtractTextService {
  /** One run of the `capture.extract-text` job. `attempt` is 1-based. */
  run(payload: unknown, attempt: number, signal?: AbortSignal): Promise<JobResult>;
}

interface AttachmentRow {
  id: string;
  item_id: string;
  blob_sha256: string;
  name: string;
  size: number;
  trashed_at: string | null;
  item_trashed_at: string | null;
  item_type: string;
}

interface ArtifactRow {
  id: string;
  state: 'ok' | 'failed';
  output_sha256: string | null;
}

/** PNG, JPEG, BMP or GIF by the first bytes: the formats the OCR engine's header check reads. */
function isReadableImage(b: Buffer): boolean {
  return (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    || (b.length >= 15 && b[0] === 0x42 && b[1] === 0x4d && b[6] === 0 && b[7] === 0 && b[8] === 0 && b[9] === 0) || /^GIF8[79]a/.test(b.toString('latin1', 0, 6));
}

const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');
const PROCESSORS = [TEXT_EXTRACT_PROCESSOR, AWAITING_RECOGNITION_PROCESSOR] as const;

async function readHead(stream: Readable, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    length += chunk.length;
    if (length >= max) break;
  }
  stream.destroy();
  return Buffer.concat(chunks).subarray(0, max);
}

const quoted = (value: string): string => JSON.stringify(value).replace(/</g, '\\u003c');

/** The artifact's file: provenance as a front-matter block of JSON-quoted values (valid YAML, no raw `<`), then the text. */
function artifactFile(document: DocumentExtraction, source: { attachmentId: string; sha256: string; at: string }, text: string, truncated: boolean): string {
  const lines = [
    '---', `processor: ${quoted(TEXT_EXTRACT_PROCESSOR)}`, `processorVersion: ${quoted(TEXT_EXTRACT_PROCESSOR_VERSION)}`, `sourceAttachment: ${quoted(source.attachmentId)}`, `sourceSha256: ${quoted(source.sha256)}`,
    `type: ${quoted(document.kind)}`, `extractedAt: ${quoted(source.at)}`,
  ];
  if (document.language !== null) lines.push(`language: ${quoted(document.language)}`);
  if (document.title !== null) lines.push(`title: ${quoted(document.title)}`);
  if (document.created !== null) lines.push(`created: ${quoted(document.created)}`);
  if (document.modified !== null) lines.push(`modified: ${quoted(document.modified)}`);
  if (document.pageCount !== null) lines.push(`pageCount: ${document.pageCount}`);
  if (document.pageFlags !== null) lines.push(`pageFlags: [${document.pageFlags.map(quoted).join(', ')}]`);
  if (truncated) lines.push('truncated: true');
  lines.push('---', '');
  return `${lines.join('\n')}${text}`;
}

/** Cuts the text to the ceiling at a block boundary and appends the marker; the second value says whether it was cut. */
export function clipExtractedText(text: string, maxBytes = EXTRACTED_TEXT_MAX_BYTES): [string, boolean] {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return [text, false];
  let cut = text.slice(0, maxBytes);
  while (Buffer.byteLength(cut, 'utf8') > maxBytes) cut = cut.slice(0, Math.floor(cut.length * 0.9));
  const boundary = cut.lastIndexOf('\n\n');
  if (boundary > cut.length / 2) cut = cut.slice(0, boundary);
  return [`${cut.trimEnd()}\n\n${EXTRACTED_TEXT_TRUNCATION_MARKER}\n`, true];
}

export function createExtractTextService(ctx: SaveSphereContext, deps: ExtractTextDeps): ExtractTextService {
  const { db } = ctx;
  const paramsHash = sha256Hex(JSON.stringify({ textMaxBytes: EXTRACTED_TEXT_MAX_BYTES, sniffBytes: DETECT_SNIFF_BYTES, converter: 1 })).slice(0, 16);

  const artifactOf = (itemId: string, source: string): ArtifactRow | undefined =>
    db.prepare('SELECT id, state, output_sha256 FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND processor = ? AND processor_version = ?')
      .get(itemId, source, TEXT_EXTRACT_PROCESSOR, TEXT_EXTRACT_PROCESSOR_VERSION) as ArtifactRow | undefined;

  /** Removes the rows of both processors from an item (the passages and blob references of the text artifact with them). `keepOk` leaves the successful text artifact and its flag. */
  function dropArtifacts(itemId: string, at: number, keepOk: boolean): void {
    const rows = db.prepare(`SELECT id, state, output_sha256, processor FROM derived_artifacts WHERE item_id = ? AND processor IN (${PROCESSORS.map(() => '?').join(', ')})`).all(itemId, ...PROCESSORS) as unknown as Array<ArtifactRow & { processor: string }>;
    for (const row of rows) {
      if (keepOk && row.state === 'ok') continue;
      deleteDerivedPassages(db, itemId, row.id);
      if (row.output_sha256 !== null) removeBlobRef(db, { sha256: row.output_sha256, ownerKind: 'derived-artifact', ownerId: row.id, now: at });
      db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(row.id);
    }
  }

  function recordFailure(itemId: string, source: string, code: DocumentFailureReason, itemType: string): void {
    commit(ctx, () => {
      if (db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(itemId) === undefined) return;
      // A failed row of an older original goes; the earlier ok text (and its flag) stays until a new original succeeds. A note keeps the failed rows of its other files.
      if (!isNoteLikeItemType(itemType)) {
        for (const row of db.prepare('SELECT id FROM derived_artifacts WHERE item_id = ? AND processor = ? AND state = ?').all(itemId, TEXT_EXTRACT_PROCESSOR, 'failed') as unknown as Array<{ id: string }>) {
          db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(row.id);
        }
      }
      db.prepare(
        `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, 'failed', ?, NULL, NULL, ?)`,
      ).run(ctx.newId(), itemId, TEXT_EXTRACT_ARTIFACT_KIND, source, TEXT_EXTRACT_PROCESSOR, TEXT_EXTRACT_PROCESSOR_VERSION, paramsHash, code, iso(ctx.now()));
    });
  }

  const hooks = (): ExtractRecognitionHooks | undefined => { try { return deps.recognition?.(); } catch { return undefined; } };
  /** A guest's upload never queues recognition by itself, which may reach a cloud provider (Milestone 1069). */
  const fromGuest = (attachmentId: string): boolean => db.prepare('SELECT 1 AS x FROM guest_attachments WHERE attachment_id = ?').get(attachmentId) !== undefined;

  /** The marker and the OCR job for an image attachment. Never throws. */
  async function markImage(row: AttachmentRow): Promise<void> {
    try {
      const source = row.blob_sha256;
      if (db.prepare("SELECT 1 AS x FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = 'recognized-text'").get(row.item_id, source) !== undefined) return; // read already (or failed): nothing is awaiting
      if (db.prepare('SELECT 1 AS x FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ?').get(row.item_id, source, AWAITING_RECOGNITION_KIND) === undefined) {
        commit(ctx, () => {
          if (db.prepare('SELECT 1 AS x FROM attachments WHERE id = ? AND blob_sha256 = ? AND trashed_at IS NULL').get(row.id, source) === undefined) return;
          db.prepare(
            `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
             VALUES(?, ?, ?, ?, ?, ?, ?, 'ok', NULL, NULL, NULL, ?)`,
          ).run(ctx.newId(), row.item_id, AWAITING_RECOGNITION_KIND, source, AWAITING_RECOGNITION_PROCESSOR, TEXT_EXTRACT_PROCESSOR_VERSION, paramsHash, iso(ctx.now()));
        });
      }
      const recognition = hooks();
      if (recognition !== undefined && !fromGuest(row.id) && await recognition.ready()) recognition.enqueueImage(row.item_id, row.id);
    } catch { /* the backfill and the sweep find it */ }
  }

  /** Queues `ocr.page` for each flagged page of a PDF. Never throws. */
  async function queuePages(row: AttachmentRow, flags: readonly string[] | null): Promise<void> {
    try {
      const recognition = hooks();
      if (recognition === undefined || flags === null || fromGuest(row.id) || !(await recognition.ready())) return;
      flags.forEach((flag, index) => { if (flag === 'awaiting-text-recognition') { try { recognition.enqueuePage(row.item_id, row.id, index + 1); } catch { /* the sweep tries again */ } } });
    } catch { /* the backfill and the sweep find it */ }
  }

  const result = (state: 'done' | 'unchanged' | 'failed' | 'skipped' | 'gone', summary: string, data: Record<string, unknown> = {}): JobResult => ({ summary, data: { state, ...data } });

  async function run(payload: unknown, attempt: number, signal?: AbortSignal): Promise<JobResult> {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The job payload must be an object.');
    const { attachmentId } = payload as { attachmentId?: unknown };
    if (typeof attachmentId !== 'string' || attachmentId.length === 0 || attachmentId.length > 64) throw new PermanentJobError('The job payload "attachmentId" must be an attachment id.');
    if (deps.extract === undefined) return result('skipped', 'Text extraction is not set up on this Hub.', { code: 'unavailable' });
    const row = db.prepare(
      `SELECT a.id AS id, a.item_id AS item_id, a.blob_sha256 AS blob_sha256, a.name AS name, a.size AS size, a.trashed_at AS trashed_at, i.trashed_at AS item_trashed_at, i.type AS item_type
       FROM attachments a JOIN items i ON i.id = a.item_id WHERE a.id = ?`,
    ).get(attachmentId) as AttachmentRow | undefined;
    if (row === undefined || row.trashed_at !== null || row.item_trashed_at !== null) return result('gone', 'The file is gone; nothing to read.');
    const source = row.blob_sha256;
    if (artifactOf(row.item_id, source) !== undefined) return result('unchanged', 'The text is already extracted from this file.');

    if (!(Number(row.size) > 0)) return result('skipped', 'The file is empty.', { code: 'empty' });
    let head: Buffer;
    try {
      head = await readHead(await deps.blobs.open(source, { start: 0, end: Math.min(DETECT_SNIFF_BYTES, Number(row.size)) - 1 }), DETECT_SNIFF_BYTES);
    } catch {
      return result('failed', 'The file could not be read from storage.', { code: 'blob-missing' });
    }
    const detected = detectContentType(head, row.name, Number(row.size) > head.length);
    if (detected.kind === 'no-text') {
      // An image of a type the OCR engine reads (by its bytes) is "awaiting text recognition" from now on, and is queued when an engine is ready (Milestone 986).
      if (detected.media === 'image' && isReadableImage(head)) await markImage(row);
      return result('skipped', 'The file has no text to extract.', { code: detected.media });
    }
    if (detected.kind === 'unsupported') return result('skipped', 'The file type is not supported.', { code: detected.reason });
    if (signal?.aborted === true) throw new Error('The job was interrupted; it will be retried.');

    const type: ExtractableType = detected;
    const extraction = await deps.extract({ open: (range) => deps.blobs.open(source, range), size: Number(row.size), type, ...(signal === undefined ? {} : { signal }) });
    if (!extraction.ok) {
      if (extraction.retryable && attempt < EXTRACT_TEXT_MAX_ATTEMPTS) throw new Error(`The file could not be processed (${extraction.reason}); it will be retried.`);
      recordFailure(row.item_id, source, extraction.reason, row.item_type);
      return result('failed', `The text was not extracted (${extraction.reason}).`, { code: extraction.reason });
    }

    const { document } = extraction;
    const [body, cut] = clipExtractedText(document.text);
    const truncated = document.truncated || cut;
    const at = ctx.now();
    const file = Buffer.from(artifactFile({ ...document, truncated }, { attachmentId: row.id, sha256: source, at: iso(at) }, body, truncated), 'utf8');
    const stored = await deps.blobs.put(file, { maxBytes: BLOB_MAX_BYTES });
    const passages = markdownToPassages(body);
    const awaiting = document.pageFlags?.filter((flag) => flag === 'awaiting-text-recognition').length ?? 0;
    const artifactId = ctx.newId();
    const written = commit(ctx, (): boolean => {
      const item = db.prepare('SELECT trashed_at FROM items WHERE id = ?').get(row.item_id) as { trashed_at: string | null } | undefined;
      if (item === undefined) return false; // purged while the file was read: the stored blob is collected by the ordinary garbage collector
      const still = db.prepare('SELECT 1 AS x FROM attachments WHERE id = ? AND blob_sha256 = ?').get(row.id, source);
      if (still === undefined) return false;
      const now = ctx.now();
      // A file item holds one text at a time (a new original replaces the old); a note holds many files, each with its own text (Milestone 986).
      if (!isNoteLikeItemType(row.item_type)) dropArtifacts(row.item_id, now, false);
      recordBlob(db, { sha256: stored.sha256, size: stored.size, now, created: stored.created });
      db.prepare(
        `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, 'ok', NULL, ?, ?, ?)`,
      ).run(artifactId, row.item_id, TEXT_EXTRACT_ARTIFACT_KIND, source, TEXT_EXTRACT_PROCESSOR, TEXT_EXTRACT_PROCESSOR_VERSION, paramsHash, stored.sha256, stored.size, iso(now));
      addBlobRef(db, { sha256: stored.sha256, ownerKind: 'derived-artifact', ownerId: artifactId, now });
      replaceDerivedPassages(db, row.item_id, artifactId, passages);
      if (awaiting > 0) {
        db.prepare(
          `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, 'ok', NULL, NULL, NULL, ?)`,
        ).run(ctx.newId(), row.item_id, AWAITING_RECOGNITION_KIND, source, AWAITING_RECOGNITION_PROCESSOR, TEXT_EXTRACT_PROCESSOR_VERSION, paramsHash, iso(now));
      }
      return true;
    });
    if (!written) return result('gone', 'The file was removed while its text was read.');
    if (awaiting > 0) await queuePages(row, document.pageFlags);
    return result('done', 'Saved the text of the file.', { artifact: artifactId, type: document.kind, passages: passages.length, truncated, size: stored.size, pages: document.pageCount, awaitingPages: awaiting });
  }

  return { run };
}
