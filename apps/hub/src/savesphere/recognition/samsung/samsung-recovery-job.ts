import type { Db } from '@dude-devtools/sqlite-store';
import type { RecognizedInk } from '@dude-devtools/savesphere';
import type { SaveSphereRecognitionSettings } from '@dude-devtools/contracts/hub';
import type { BlobStore } from '../../../blobs/blob-store.js';
import type { JobResult } from '../../../queue/job-kinds.js';
import type { SaveSphereActor } from '../../context.js';
import { InkEngineInputError, InkEngineUnavailableError } from '../windows-ink-engine.js';
import type { InkEngineRegistry, InkRecognitionEngine } from '../engine.js';
import type { OcrEngine } from '../ocr-engine.js';
import type { OcrPageOutcome } from '../ocr-page-job.js';
import { RECOGNITION_PIPELINE_VERSION, clipVersion, processorId, recognitionParamsHash } from '../processors.js';
import type { RecognitionProvenance } from '../processors.js';
import type { RecognitionArtifacts, RecordPageOutcome } from '../recognition-artifacts.js';
import { expectedPdfPages, pendingPages } from '../recognition-pages.js';
import { isVaultItem } from '../vault-guard.js';
import type { InkLayerStore } from './ink-layer.js';
import type { InkPageRecoverer } from './ink-recoverer.js';
import { RECOVERED_POINTS_TO_PX, toStrokeSet } from './recovered-strokes.js';

/**
 * `samsung.recover-ink` (32-SS4, Milestone 987; PD-231): the handwritten pages of a Samsung Notes PDF. One job per PDF attachment; for every page that has no text layer and no result yet it
 *
 * 1. **recovers** the page's vector ink into strokes in the recovery worker child (`ink-recoverer.ts`; bounded, hostile files are closed codes);
 * 2. keeps the strokes as the **hidden ink layer** (`ink-layer.ts`, a derived artifact; best effort, never part of the page's outcome);
 * 3. hands them to the ink engine the M983 selector picks (the Windows recognizer, one API per process; when it answers "unavailable" the registry's next pick, Tesseract on the strokes rendered to PNG; an engine input refusal
 *    goes straight to the image), with a constant pressure of 0.5 and synthetic timestamps (`recovered-strokes.ts`);
 * 4. records the page through the M986 writer: text with a page anchor as an `ocr` passage (PD-232: the text comes from a derived artifact of a PDF page, which is what `ocr` is for; `ink` passages belong to a note's ink
 *    block or a canvas element, whose strokes live in the document), confidence, provenance (processor `ink.<engine>`, version, engine, parameter hash including the recovery pipeline and scale, source SHA-256, time), the badge;
 * 5. **falls back to the rendered page image** (the M986 `ocr.page` path, Tesseract) when recovery fails or finds no pen path (a raster or scanned page), or no ink engine can read the strokes.
 *
 * When every expected page is settled and none was read, the awaiting marker becomes the third badge outcome, "not recognizable" with a reason (`settleUnreadable`). A page is never read twice by the same or another engine (the M986
 * rule: a new engine never re-reads by itself), so the job is idempotent and the sweep and the backfill can queue it again without duplication. A crash of the recovery child, the ink engine or the renderer is not a property of the page:
 * nothing is recorded and the job fails (the sweep queues it again). The vault is refused first, by id. The original is only ever read.
 */
export const RECOVERY_PIPELINE = 'samsung-vector-1';
/** One run stops starting new pages after this long (the queue's own timeout for the kind is 5 minutes). */
export const SAMSUNG_RUN_BUDGET_MS = 4 * 60_000;
/** The wall-clock limit of one ink-engine run. */
export const SAMSUNG_ENGINE_TIMEOUT_MS = 90_000;

export interface SamsungRecoveryDeps {
  db: Db;
  blobs: Pick<BlobStore, 'open'>;
  artifacts: RecognitionArtifacts;
  layer: InkLayerStore;
  /** Without a recoverer every page goes to the image path. */
  recoverer?: InkPageRecoverer | undefined;
  ink: InkEngineRegistry;
  /** The M986 page job: reads the rendered page with the OCR engine and records it. */
  recognizePage(payload: { itemId: string; attachmentId: string; page: number }, engine: OcrEngine, signal: AbortSignal): Promise<OcrPageOutcome>;
  selectOcr(): Promise<{ engine: OcrEngine } | undefined>;
  settings: () => SaveSphereRecognitionSettings;
  now: () => number;
  budgetMs?: number;
  engineTimeoutMs?: number;
}

export type SamsungOutcome = { result: JobResult } | { crash: 'recoverer' | 'engine' | 'renderer' } | { noEngine: true };

/** The provenance of one recovered-ink run: the processor is the ink engine's, the parameter hash covers the recovery pipeline and the scale as well as the language and threshold. */
export function inkProvenance(engine: InkRecognitionEngine, settings: SaveSphereRecognitionSettings, sourceSha256: string, atMs: number): RecognitionProvenance {
  return {
    processor: processorId('ink', engine.kind), processorVersion: clipVersion(engine.version), engine: engine.id, sourceSha256, at: new Date(atMs).toISOString(),
    paramsHash: recognitionParamsHash({ language: settings.language, threshold: settings.confidenceThreshold, pipeline: RECOGNITION_PIPELINE_VERSION, recovery: RECOVERY_PIPELINE, scale: RECOVERED_POINTS_TO_PX, pressure: 0.5 }),
  };
}

class EngineAbort extends Error {}

function raceAbort<T>(run: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) { reject(new EngineAbort('aborted')); return; }
    const abort = (): void => reject(new EngineAbort('aborted'));
    signal.addEventListener('abort', abort, { once: true });
    run.then((value) => { signal.removeEventListener('abort', abort); resolve(value); }, (error: unknown) => { signal.removeEventListener('abort', abort); reject(error instanceof Error ? error : new Error('engine failed')); });
  });
}

export function createSamsungRecovery(deps: SamsungRecoveryDeps): { recoverAttachment(payload: { itemId: string; attachmentId: string }, signal: AbortSignal): Promise<SamsungOutcome> } {
  const { db } = deps;
  const actor: SaveSphereActor = { kind: 'system' };
  const budgetMs = deps.budgetMs ?? SAMSUNG_RUN_BUDGET_MS;
  const engineTimeoutMs = deps.engineTimeoutMs ?? SAMSUNG_ENGINE_TIMEOUT_MS;

  /** The strokes through the best available ink engine: the selector's pick, then once more after an "unavailable" answer (the registry's next pick is the fallback). `undefined` means "no engine could read them". */
  async function readStrokes(set: ReturnType<typeof toStrokeSet>, signal: AbortSignal): Promise<{ engine: InkRecognitionEngine; recognized: RecognizedInk } | undefined | 'crash'> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const selected = await deps.ink.select();
      if (selected === undefined) return undefined;
      const limit = new AbortController();
      const timer = setTimeout(() => limit.abort(), engineTimeoutMs);
      const onAbort = (): void => limit.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) limit.abort();
      try {
        return { engine: selected.engine, recognized: await raceAbort(selected.engine.recognize(set, limit.signal), limit.signal) };
      } catch (error) {
        if (error instanceof InkEngineInputError) return undefined; // the engine refuses this set: read the image instead
        if (error instanceof InkEngineUnavailableError) continue; // it left the available set: the next selection is the fallback
        return 'crash';
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      }
    }
    return undefined;
  }

  async function recoverAttachment(payload: { itemId: string; attachmentId: string }, signal: AbortSignal): Promise<SamsungOutcome> {
    const skipped = (summary: string, data: Record<string, unknown>): { result: JobResult } => ({ result: { summary, data } });
    if (isVaultItem(db, payload.itemId)) return skipped('A vault item is never recognized on the Hub.', { outcome: 'vault-skipped' });
    const row = db.prepare(
      `SELECT a.blob_sha256 AS sha, a.size AS size FROM attachments a JOIN items i ON i.id = a.item_id WHERE a.id = ? AND a.item_id = ? AND a.trashed_at IS NULL AND i.trashed_at IS NULL`,
    ).get(payload.attachmentId, payload.itemId) as { sha: string; size: number } | undefined;
    if (row === undefined) return skipped('The file is gone.', { outcome: 'gone' });
    const hasExtraction = db.prepare("SELECT 1 AS x FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = 'extracted-text' AND state = 'ok'").get(payload.itemId, row.sha) !== undefined;
    if (!hasExtraction) return skipped('The text layer has not been read yet; the sweep queues the pages once it has.', { outcome: 'not-extracted' });
    const settings = deps.settings();
    const expected = await expectedPdfPages(db, deps.blobs, payload.itemId, row.sha);
    const pending = pendingPages(db, payload.itemId, row.sha, expected);
    if (pending.length === 0) {
      deps.artifacts.settleUnreadable({ itemId: payload.itemId, sourceSha256: row.sha, expectedPages: expected });
      return skipped('Nothing is waiting on this file.', { outcome: 'nothing-pending' });
    }

    const tally = { recovered: 0, imageFallback: 0, recognized: 0, lowConfidence: 0, empty: 0, failed: 0, notReached: 0 };
    const startedAt = deps.now();
    let noEngine = false;
    const count = (recorded: RecordPageOutcome): void => {
      if (recorded.state !== 'recorded') return;
      if (recorded.pageState === 'recognized') tally.recognized += 1; else if (recorded.pageState === 'low-confidence') tally.lowConfidence += 1; else if (recorded.pageState === 'empty') tally.empty += 1; else if (recorded.pageState === 'failed') tally.failed += 1;
    };

    /** The M986 image path for one page. Returns a crash, or undefined when the page was handled. */
    async function viaImage(page: number): Promise<{ crash: 'renderer' | 'engine' } | undefined> {
      const ocr = await deps.selectOcr();
      if (ocr === undefined) { noEngine = true; return undefined; }
      const outcome = await deps.recognizePage({ itemId: payload.itemId, attachmentId: payload.attachmentId, page }, ocr.engine, signal);
      if ('crash' in outcome) return outcome;
      tally.imageFallback += 1;
      return undefined;
    }

    for (const page of pending) {
      if (signal.aborted) throw new Error('The recovery run was cancelled.');
      if (deps.now() - startedAt >= budgetMs) { tally.notReached += 1; continue; }
      const recovered = deps.recoverer === undefined ? undefined : await deps.recoverer.recover({ open: () => deps.blobs.open(row.sha), size: Number(row.size), page, signal });
      if (recovered !== undefined && !recovered.ok && recovered.retryable) return { crash: 'recoverer' };
      if (recovered === undefined || !recovered.ok || recovered.counts.penPaths === 0 || recovered.strokes.length === 0) {
        const crash = await viaImage(page);
        if (crash !== undefined) return crash;
        continue;
      }
      tally.recovered += 1;
      try { await deps.layer.put(payload.itemId, row.sha, page, { width: recovered.width, height: recovered.height, strokes: recovered.strokes }); } catch { /* the layer is a keepsake: recognition never depends on it */ }
      const read = await readStrokes(toStrokeSet(recovered.strokes, recovered), signal);
      if (read === 'crash') return { crash: 'engine' };
      if (read === undefined) {
        const crash = await viaImage(page);
        if (crash !== undefined) return crash;
        continue;
      }
      const text = read.recognized.lines.map((line) => line.text).join('\n');
      const confidence = typeof read.recognized.confidence === 'number' ? read.recognized.confidence : null;
      const provenance = inkProvenance(read.engine, settings, row.sha, deps.now());
      count(await deps.artifacts.recordPage({
        itemId: payload.itemId, provenance, page, expectedPages: expected, threshold: settings.confidenceThreshold, actor,
        result: { kind: 'recognized', recognition: { page, text, confidence, regions: [] } },
      }));
    }
    if (noEngine && tally.recognized + tally.lowConfidence + tally.empty + tally.failed === 0 && tally.recovered === 0) return { noEngine: true };
    const settled = deps.artifacts.settleUnreadable({ itemId: payload.itemId, sourceSha256: row.sha, expectedPages: expected });
    return skipped('The handwritten pages were processed.', { outcome: tally.notReached > 0 ? 'paused' : 'done', pages: pending.length, ...tally, badge: settled });
  }

  return { recoverAttachment };
}
