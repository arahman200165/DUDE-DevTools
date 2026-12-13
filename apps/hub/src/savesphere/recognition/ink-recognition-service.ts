import * as Y from 'yjs';
import { getMeta, setMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { RECOGNITION_LANGUAGE, isBlockId, sanitizeRecognizedInk } from '@dude-devtools/savesphere';
import type { InkRecognitionRecord } from '@dude-devtools/savesphere';
import { createNoteDoc, currentStrokeHash, readRecord, recognitionInputOf, staleContainers, writeRecord } from '@dude-devtools/savesphere-doc';
import type { AuditInput } from '../../security/audit.js';
import { PermanentJobError } from '../../queue/job-error.js';
import type { JobResult } from '../../queue/job-kinds.js';
import type { EnqueueInput } from '../../queue/job-queue.js';
import { DocError } from '../docs/doc-store.js';
import type { CoverageSweepResult } from './ocr-coverage.js';
import type { DocStore } from '../docs/doc-store.js';
import { createInkEngineRegistry } from './engine.js';
import type { InkEngineRegistry } from './engine.js';
import { isVaultItem as vaultGuard } from './vault-guard.js';

/** The queue kind of the Hub's handwriting-recognition fallback (PD-224, PD-235). */
export const INK_RECOGNIZE_KIND = 'ink.recognize';
/** One attempt's wall-clock limit as the queue sees it (an inline handler is only signalled, so the engine's own limit below is shorter). */
export const INK_RECOGNIZE_TIMEOUT_MS = 3 * 60_000;
/** The wall-clock limit of one engine run. */
export const INK_RECOGNIZE_ENGINE_TIMEOUT_MS = 90_000;
/** A timed-out or failed run is tried again with the queue's back-off; the sweep queues it again later if it ends dead. */
export const INK_RECOGNIZE_MAX_ATTEMPTS = 3;

/** A container's record is the Hub's business only after the device has had this long to write it (PD-224: "older than 10 minutes"). */
export const RECOGNITION_STALE_AFTER_MS = 10 * 60_000;
/** The most `ink.recognize` jobs one sweep run queues, and the most documents it decodes. */
export const RECOGNITION_SWEEP_MAX_JOBS = 50;
export const RECOGNITION_SWEEP_MAX_DOCS = 200;
const SWEEP_PAGE = 25;
/** A finished pass over every document is repeated this often, so a container whose job ended dead is queued again (the queue dedupes while one is active). */
export const RECOGNITION_FULL_RESCAN_MS = 24 * 3600_000;
/** `savesphere.db` meta key of the sweep's cursor and the engine fingerprint it last saw (an operational cursor, kept in a backup like `queue_schedule:*`). */
export const RECOGNITION_SWEEP_META_KEY = 'recognition_sweep:state';

/** The transaction origin of the Hub's recognition writes (distinct from the device engines' `INK_RECOGNITION_ORIGIN`). */
export const HUB_RECOGNITION_ORIGIN: unknown = Object.freeze({ kind: 'savesphere:hub-ink-recognition' });

export interface InkRecognizePayload {
  itemId: string;
  /** The document that holds the container: the item's `note-body` today. */
  docId: string;
  blockId: string;
  /** `inkStrokeSetHash` of the strokes the sweep saw; the job recognizes exactly those strokes or reports `superseded`. */
  strokeHash: string;
}

/** What one `ink.recognize` run ended as. Everything except a thrown error is a finished job. */
export const INK_RECOGNIZE_OUTCOMES = [
  'written',
  /** The strokes changed (before the engine ran or while it ran), so the record would not cover them. Nothing was written; no retry. */
  'superseded',
  /** A record already covers exactly these strokes (the job was delivered again after the first run wrote it): the engine is not asked and no second update is written. Milestone 996. */
  'already-recognized',
  /** The container (or the whole document or item) is gone. */
  'container-gone',
  /** The container has no strokes now (the engine never receives an empty set). */
  'empty',
  /** No engine is available. Not an error and not retried; the sweep queues the container again when the set of engines changes. */
  'no-engine',
  /** A vault item is never recognized on the Hub (PD-138). */
  'vault-skipped',
  /** The document is not a note body (a canvas or an annotation layer keeps its ink elsewhere). */
  'unsupported',
  /** The record would break a PD-161 ceiling; the document is unchanged. */
  'too-large',
] as const;
export type InkRecognizeOutcome = (typeof INK_RECOGNIZE_OUTCOMES)[number];

export interface RecognitionSweepResult {
  /** `no-engine`: nothing is scanned while no engine is available. */
  state: 'scanned' | 'no-engine';
  documents: number;
  containers: number;
  /** New jobs queued (an already active job for the same strokes is not counted). */
  queued: number;
  /** The engine set differs from the last run: the scan started from the beginning (or, with no engine, the state was recorded once). */
  engineChanged: boolean;
  /** The scan reached the newest document (otherwise the next run continues from the cursor). */
  complete: boolean;
  /** The OCR coverage's part of the same run (Milestone 986): lost extraction and recognition jobs re-queued, orphaned text removed. Absent when the coverage did not run. */
  ocr?: CoverageSweepResult;
}

export interface InkRecognitionServiceDeps {
  /** The open `savesphere.db`. */
  db: Db;
  docs: Pick<DocStore, 'hubEdit'>;
  /** The Hub's engines; none is registered in Milestone 973 (984 and 985 register the Windows helper and Tesseract). */
  engines?: InkEngineRegistry;
  /** Called at the start of every sweep run (Milestone 983: the framework records an engine-set change once). It never fails a sweep. */
  observeEngines?: () => Promise<void>;
  /** Adds a job to the durable queue; without it the sweep has no way to queue work and reports nothing to do. */
  enqueue?: (input: EnqueueInput) => { id: string; created: boolean };
  /** Writes an audit row into `dude-devtools.db` (identifiers and counts only). */
  audit?: (input: AuditInput) => void;
  now?: () => number;
  engineTimeoutMs?: number;
  /** Spec seam: lowers the per-run bounds (`RECOGNITION_SWEEP_MAX_JOBS`, `RECOGNITION_SWEEP_MAX_DOCS`) so the cap is testable without a hundred documents. */
  sweepLimits?: { maxJobs?: number; maxDocuments?: number };
}

export interface InkRecognitionService {
  readonly engines: InkEngineRegistry;
  /** The `ink.recognize` job: `run(payload, attempt, signal)`, like the other services' queue entries. */
  run(payload: unknown, attempt: number, signal: AbortSignal): Promise<JobResult>;
  /** One bounded, resumable sweep run (the `savesphere-recognition-sweep` timer). */
  sweep(): Promise<RecognitionSweepResult>;
}

interface SweepState {
  v: 1;
  /** The engine fingerprint of the last run (`''` for none). */
  engines: string;
  cursorAt: string;
  cursorId: string;
  passStartedAt: number;
  passComplete: boolean;
}

const FRESH_STATE: SweepState = { v: 1, engines: '', cursorAt: '', cursorId: '', passStartedAt: 0, passComplete: false };

/** The dedupe key of one container's pending job: the same strokes are never queued twice while a job for them is waiting or running. */
export const inkRecognizeKey = (payload: InkRecognizePayload): string => `${INK_RECOGNIZE_KIND}:${payload.itemId}:${payload.blockId}:${payload.strokeHash}`;

export function parseInkRecognizePayload(payload: unknown): InkRecognizePayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The job payload must be an object.');
  const p = payload as Record<string, unknown>;
  const text = (name: string, max: number): string => {
    const value = p[name];
    if (typeof value !== 'string' || value.length === 0 || value.length > max) throw new PermanentJobError(`The job payload field "${name}" is missing or invalid.`);
    return value;
  };
  const itemId = text('itemId', 64);
  const docId = text('docId', 160);
  const blockId = text('blockId', 64);
  const strokeHash = text('strokeHash', 16);
  if (!isBlockId(blockId)) throw new PermanentJobError('The job payload field "blockId" is not a block ID.');
  if (!/^[0-9a-f]{16}$/.test(strokeHash)) throw new PermanentJobError('The job payload field "strokeHash" is not a stroke-set hash.');
  return { itemId, docId, blockId, strokeHash };
}

class EngineTimeoutError extends Error {
  override readonly name = 'EngineTimeoutError';
}

/** Rejects when `signal` fires, whether or not the engine honours it; the engine's own result after that is ignored. */
function raceAbort<T>(run: Promise<T>, signal: AbortSignal, onAbort: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) { reject(onAbort()); return; }
    const abort = (): void => reject(onAbort());
    signal.addEventListener('abort', abort, { once: true });
    run.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error instanceof Error ? error : new Error('The recognition engine failed.')); },
    );
  });
}

const outcomeResult = (outcome: InkRecognizeOutcome, summary: string, data: Record<string, unknown> = {}): JobResult => ({ summary, data: { outcome, ...data } });

export function createInkRecognitionService(deps: InkRecognitionServiceDeps): InkRecognitionService {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const engines = deps.engines ?? createInkEngineRegistry();
  const engineTimeoutMs = deps.engineTimeoutMs ?? INK_RECOGNIZE_ENGINE_TIMEOUT_MS;
  const maxJobs = deps.sweepLimits?.maxJobs ?? RECOGNITION_SWEEP_MAX_JOBS;
  const maxDocuments = deps.sweepLimits?.maxDocuments ?? RECOGNITION_SWEEP_MAX_DOCS;

  /** A vault item is excluded structurally (its documents are not in `items` or `doc_state`) and again here, by its id and its type, so a future change cannot open the door (PD-138). One test for the whole framework (`vault-guard.ts`). */
  const isVaultItem = (itemId: string): boolean => vaultGuard(db, itemId);

  /** The stored state of a note body decoded into a scratch document (read-only: nothing is repaired, cached or written). */
  function scratchOf(docId: string, itemId: string): { doc: Y.Doc; kind: string } | undefined {
    const row = db.prepare('SELECT state, kind FROM doc_state WHERE doc_id = ? AND item_id = ?').get(docId, itemId) as { state: Uint8Array; kind: string } | undefined;
    if (row === undefined) return undefined;
    const doc = createNoteDoc();
    try {
      Y.applyUpdate(doc, row.state);
    } catch {
      doc.destroy();
      throw new PermanentJobError('The stored document could not be read.');
    }
    return { doc, kind: row.kind };
  }

  async function run(payloadValue: unknown, _attempt: number, signal: AbortSignal): Promise<JobResult> {
    const payload = parseInkRecognizePayload(payloadValue);
    if (isVaultItem(payload.itemId)) return outcomeResult('vault-skipped', 'A vault item is never recognized on the Hub.');
    const scratch = scratchOf(payload.docId, payload.itemId);
    if (scratch === undefined) return outcomeResult('container-gone', 'The document is gone.');
    let input: ReturnType<typeof recognitionInputOf>;
    let covered = false;
    try {
      if (scratch.kind !== 'note-body') return outcomeResult('unsupported', 'Only a note body holds ink blocks.');
      input = recognitionInputOf(scratch.doc, payload.blockId);
      covered = input !== undefined && readRecord(scratch.doc, payload.blockId)?.strokeHash === input.strokeHash;
    } finally {
      scratch.doc.destroy();
    }
    if (input === undefined) return outcomeResult('container-gone', 'The ink container is gone.');
    if (input.strokeHash !== payload.strokeHash) return outcomeResult('superseded', 'The strokes changed since this job was queued.');
    if (covered) return outcomeResult('already-recognized', 'A record already covers these strokes.');
    if (input.strokes.strokes.length === 0) return outcomeResult('empty', 'The container has no strokes.');
    const selected = await engines.select();
    if (selected === undefined) return outcomeResult('no-engine', 'No recognition engine is available on this Hub.');

    // The wall-clock limit covers the engine only; the queue's own signal (shutdown, lost lease, timeout) cuts the run short as well.
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), engineTimeoutMs);
    const onQueueAbort = (): void => limit.abort();
    signal.addEventListener('abort', onQueueAbort, { once: true });
    // An abort that arrived while the engine was being selected fired before this listener existed: honour it now (the race below rejects at once with the cancellation error).
    if (signal.aborted) limit.abort();
    let recognized: Awaited<ReturnType<typeof selected.engine.recognize>>;
    try {
      recognized = await raceAbort(selected.engine.recognize(input.strokes, limit.signal), limit.signal, () => (signal.aborted ? new Error('The recognition run was cancelled.') : new EngineTimeoutError('The recognition engine timed out.')));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onQueueAbort);
    }

    const known = new Set(input.strokes.strokes.map((s) => s.id));
    const cleaned = sanitizeRecognizedInk(recognized, known);
    const record: InkRecognitionRecord = {
      lines: cleaned.lines,
      engine: selected.engine.id,
      engineVersion: selected.engine.version,
      language: selected.engine.language || RECOGNITION_LANGUAGE,
      strokeHash: input.strokeHash,
      recognizedAt: now(),
      source: 'hub',
    };
    if (cleaned.confidence !== undefined) record.confidence = cleaned.confidence;

    let written: ReturnType<typeof writeRecord>;
    try {
      // ONE Hub update (origin `hub-repair`, no device): `writeRecord` re-checks the hash against the document as it is NOW, so strokes drawn or erased while the engine ran are never covered by this text.
      written = deps.docs.hubEdit({ itemId: payload.itemId, docId: payload.docId }, (doc) => writeRecord(doc, payload.blockId, record, HUB_RECOGNITION_ORIGIN)).result;
    } catch (error) {
      if (error instanceof DocError && (error.code === 'doc-too-large' || error.code === 'update-too-large')) return outcomeResult('too-large', 'The recognized text would make the note larger than a note may be.');
      if (error instanceof DocError && error.code === 'not-found') return outcomeResult('container-gone', 'The document is gone.');
      throw error;
    }
    if (written === 'stale-input') return outcomeResult('superseded', 'The strokes changed while the engine ran.');
    if (written === 'no-container') return outcomeResult('container-gone', 'The ink container is gone.');
    if (written === 'invalid') throw new PermanentJobError('The engine produced a record that is not valid.');
    if (deps.audit !== undefined) {
      try {
        deps.audit({
          event: 'savesphere.ink-recognized', outcome: 'success', actorKind: 'system', now: now(),
          detail: { itemId: payload.itemId, blockId: payload.blockId, engine: record.engine, lines: record.lines.length, source: 'hub' },
        });
      } catch { /* auditing never changes what the job did */ }
    }
    return outcomeResult('written', `Recognized ${record.lines.length} line${record.lines.length === 1 ? '' : 's'} of handwriting.`, { lines: record.lines.length, engine: record.engine });
  }

  // ---- the sweep ----------------------------------------------------------------------------------------------------------------------------------------------------

  function readState(): SweepState | undefined {
    let raw: string | undefined;
    try { raw = getMeta(db, RECOGNITION_SWEEP_META_KEY); } catch { return undefined; }
    if (raw === undefined) return undefined;
    try {
      const v = JSON.parse(raw) as Partial<SweepState>;
      if (v.v === 1 && typeof v.engines === 'string' && typeof v.cursorAt === 'string' && typeof v.cursorId === 'string' && typeof v.passStartedAt === 'number' && typeof v.passComplete === 'boolean') {
        return { v: 1, engines: v.engines, cursorAt: v.cursorAt, cursorId: v.cursorId, passStartedAt: v.passStartedAt, passComplete: v.passComplete };
      }
    } catch { /* an unreadable cursor starts a new pass */ }
    return undefined;
  }
  const writeState = (state: SweepState): void => { setMeta(db, RECOGNITION_SWEEP_META_KEY, JSON.stringify(state)); };

  async function sweep(): Promise<RecognitionSweepResult> {
    try { await deps.observeEngines?.(); } catch { /* recording the engine set never stops the sweep */ }
    const fingerprint = await engines.fingerprint();
    const previous = readState();
    const at = now();
    if (fingerprint === '') {
      // No engine: nothing is scanned (a queued job would only report `no-engine`). The state is recorded once per change, never per run, and the cursor is reset so that the first engine to
      // appear scans everything from the start.
      const changed = previous === undefined || previous.engines !== '';
      if (changed) writeState({ ...FRESH_STATE, passStartedAt: at });
      return { state: 'no-engine', documents: 0, containers: 0, queued: 0, engineChanged: previous !== undefined && previous.engines !== '', complete: false };
    }
    if (deps.enqueue === undefined) return { state: 'scanned', documents: 0, containers: 0, queued: 0, engineChanged: false, complete: false };
    const enqueue = deps.enqueue;
    let state: SweepState = previous ?? { ...FRESH_STATE, passStartedAt: at };
    const engineChanged = previous === undefined || previous.engines !== fingerprint;
    if (engineChanged || (state.passComplete && at - state.passStartedAt >= RECOGNITION_FULL_RESCAN_MS)) {
      state = { v: 1, engines: fingerprint, cursorAt: '', cursorId: '', passStartedAt: at, passComplete: false };
    }
    const cutoff = new Date(at - RECOGNITION_STALE_AFTER_MS).toISOString();
    let documents = 0;
    let containers = 0;
    let queued = 0;
    let complete = false;
    while (documents < maxDocuments) {
      const rows = db.prepare(
        `SELECT d.doc_id AS docId, d.item_id AS itemId, d.updated_at AS updatedAt FROM doc_state d
          WHERE d.kind = 'note-body' AND d.updated_at <= ? AND (d.updated_at > ? OR (d.updated_at = ? AND d.doc_id > ?))
            AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = d.item_id)
          ORDER BY d.updated_at, d.doc_id LIMIT ?`,
      ).all(cutoff, state.cursorAt, state.cursorAt, state.cursorId, Math.min(SWEEP_PAGE, maxDocuments - documents)) as Array<{ docId: string; itemId: string; updatedAt: string }>;
      if (rows.length === 0) { complete = true; break; }
      let capped = false;
      for (const row of rows) {
        const found = staleInkOf(row.docId, row.itemId, at - RECOGNITION_STALE_AFTER_MS);
        // A document whose containers would pass the per-run cap is left for the next run (unless nothing is queued yet, so one big document still makes progress).
        if (queued > 0 && queued + found.length > maxJobs) { capped = true; break; }
        for (const payload of found) {
          const result = enqueue({ kind: INK_RECOGNIZE_KIND, payload, idempotencyKey: inkRecognizeKey(payload), maxAttempts: INK_RECOGNIZE_MAX_ATTEMPTS, priority: -1 });
          if (result.created) queued += 1;
        }
        containers += found.length;
        documents += 1;
        state = { ...state, cursorAt: row.updatedAt, cursorId: row.docId };
        if (queued >= maxJobs) { capped = true; break; }
      }
      if (capped) break;
    }
    state = { ...state, passComplete: complete };
    writeState(state);
    return { state: 'scanned', documents, containers, queued, engineChanged, complete };
  }

  /** The stale containers of one document that the Hub should recognize: strokes present, the record missing or stale, and no record written in the last ten minutes. A vault item yields none. */
  function staleInkOf(docId: string, itemId: string, recordedBefore: number): InkRecognizePayload[] {
    if (isVaultItem(itemId)) return [];
    const row = db.prepare('SELECT state FROM doc_state WHERE doc_id = ?').get(docId) as { state: Uint8Array } | undefined;
    // A document with no ink map cannot hold a stale container with strokes; skip decoding it (Yjs stores a root type's name as plain text in the update).
    if (row === undefined || !Buffer.from(row.state.buffer, row.state.byteOffset, row.state.byteLength).includes('ink:')) return [];
    const doc = createNoteDoc();
    try {
      try { Y.applyUpdate(doc, row.state); } catch { return []; }
      const out: InkRecognizePayload[] = [];
      for (const container of staleContainers(doc)) {
        if (container.strokes === 0) continue;
        if (container.record !== undefined && container.record.recognizedAt > recordedBefore) continue;
        out.push({ itemId, docId, blockId: container.blockId, strokeHash: currentStrokeHash(doc, container.blockId) });
      }
      return out;
    } finally {
      doc.destroy();
    }
  }

  return { engines, run, sweep };
}
