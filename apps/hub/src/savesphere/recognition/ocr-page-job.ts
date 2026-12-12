import type { Db } from '@dude-devtools/sqlite-store';
import type { SaveSphereRecognitionSettings } from '@dude-devtools/contracts/hub';
import type { BlobStore } from '../../blobs/blob-store.js';
import type { JobResult } from '../../queue/job-kinds.js';
import type { SaveSphereActor } from '../context.js';
import { OcrEngineError } from './ocr-engine.js';
import type { OcrEngine } from './ocr-engine.js';
import { ocrProvenance } from './ocr-provenance.js';
import type { PdfPageRenderer } from './pdf-page-renderer.js';
import type { RecognitionArtifacts, RecordPageOutcome } from './recognition-artifacts.js';
import { expectedPdfPages } from './recognition-pages.js';

/**
 * `ocr.page` (32-SS4, Milestone 986; PD-230): reads ONE page of a PDF that has no text layer. The steps, each its own process or transaction:
 *
 * 1. **Settled already?** A page that has a recorded result (this engine build, another engine or version, or a failure) is not read again: a new engine never re-reads by itself (PD-229), and a failed page is not retried until
 *    the version changes. A `skipped` page ("needs the rendering component") is taken again.
 * 2. **Render** the page to a PNG in the render worker (`pdf-page-renderer.ts`): a scanned page from its decoded pixels, any other page on the canvas, at 300 DPI capped (a page that needed more is flagged "reduced resolution").
 *    The canvas is released when that child exits, before OCR starts. Without the rendering component the page is recorded as `skipped` with the reason `needs-renderer` ("page not rendered: needs the rendering component") and the job
 *    SUCCEEDS: the page stays "awaiting text recognition" and the backfill takes it when the component appears. A hostile or damaged file is a recorded per-page failure with a closed code, never a crash.
 * 3. **Recognize** the PNG with the selected engine (which applies the PD-236 header check and the 25 MP cap again), then **record** the page: text, confidence, `ocr` passages with the page anchor, the badge.
 *
 * A crash of the render child or of the OCR worker is not a property of the page: it is reported as `crash` for the framework to fail the job (retried later by the sweep), and nothing is recorded.
 */
export const NEEDS_RENDERER_REASON = 'needs-renderer';

export interface OcrPageJobDeps {
  db: Db;
  blobs: Pick<BlobStore, 'open'>;
  artifacts: RecognitionArtifacts;
  /** Without a renderer every page is recorded as "needs the rendering component". */
  renderer?: PdfPageRenderer | undefined;
  settings: () => SaveSphereRecognitionSettings;
  now: () => number;
}

export type OcrPageOutcome = { result: JobResult } | { crash: 'renderer' | 'engine' };

const skipped = (summary: string, data: Record<string, unknown>): { result: JobResult } => ({ result: { summary, data } });

export function createOcrPageJob(deps: OcrPageJobDeps): { recognizePage(payload: { itemId: string; attachmentId: string; page: number }, engine: OcrEngine, signal: AbortSignal): Promise<OcrPageOutcome> } {
  const { db } = deps;
  const actor: SaveSphereActor = { kind: 'system' };

  async function recognizePage(payload: { itemId: string; attachmentId: string; page: number }, engine: OcrEngine, signal: AbortSignal): Promise<OcrPageOutcome> {
    const row = db.prepare(
      `SELECT a.blob_sha256 AS sha, a.size AS size FROM attachments a JOIN items i ON i.id = a.item_id WHERE a.id = ? AND a.item_id = ? AND a.trashed_at IS NULL AND i.trashed_at IS NULL`,
    ).get(payload.attachmentId, payload.itemId) as { sha: string; size: number } | undefined;
    if (row === undefined) return skipped('The page is gone.', { outcome: 'gone' });
    const settings = deps.settings();
    const provenance = (): ReturnType<typeof ocrProvenance> => ocrProvenance(engine, settings, row.sha, deps.now());

    const own = db.prepare(
      `SELECT p.state AS state FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id
        WHERE a.item_id = ? AND a.source_sha256 = ? AND a.kind = 'recognized-text' AND a.state = 'ok' AND a.processor = ? AND a.processor_version = ? AND p.page = ?`,
    ).get(payload.itemId, row.sha, provenance().processor, provenance().processorVersion, payload.page) as { state: string } | undefined;
    if (own !== undefined && own.state !== 'skipped') return skipped('This page was already recognized by this engine.', { outcome: 'unchanged', page: payload.page });
    const other = db.prepare(
      `SELECT 1 AS x FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id
        WHERE a.item_id = ? AND a.source_sha256 = ? AND a.kind = 'recognized-text' AND a.state = 'ok' AND NOT (a.processor = ? AND a.processor_version = ?) AND p.page = ? AND p.state <> 'skipped'`,
    ).get(payload.itemId, row.sha, provenance().processor, provenance().processorVersion, payload.page);
    if (other !== undefined) return skipped('This page already has text from another engine or version.', { outcome: 'other-engine', page: payload.page });

    const flagged = await expectedPdfPages(db, deps.blobs, payload.itemId, row.sha);
    const expectedPages = flagged.includes(payload.page) ? flagged : [...flagged, payload.page];
    const record = (result: Parameters<RecognitionArtifacts['recordPage']>[0]['result']): Promise<RecordPageOutcome> =>
      deps.artifacts.recordPage({ itemId: payload.itemId, provenance: provenance(), page: payload.page, result, expectedPages, threshold: settings.confidenceThreshold, actor });
    const done = (recorded: RecordPageOutcome, extra: Record<string, unknown> = {}): { result: JobResult } => {
      if (recorded.state === 'gone') return skipped('The page is gone.', { outcome: 'gone' });
      if (recorded.state === 'unchanged') return skipped('This page was already recognized by this engine.', { outcome: 'unchanged', page: payload.page });
      return { result: { summary: recorded.pageState === 'failed' ? 'The page could not be read.' : 'The page was recognized.', data: { outcome: 'recorded', page: payload.page, pageState: recorded.pageState, settled: recorded.settled, badgeRemoved: recorded.badgeRemoved, ...extra } } };
    };

    if (deps.renderer === undefined) return done(await record({ kind: 'skipped', reason: NEEDS_RENDERER_REASON }), { reason: NEEDS_RENDERER_REASON });
    const rendered = await deps.renderer.render({ open: () => deps.blobs.open(row.sha), size: Number(row.size), page: payload.page, signal });
    if (!rendered.ok) {
      if (rendered.code === 'needs-canvas') return done(await record({ kind: 'skipped', reason: NEEDS_RENDERER_REASON }), { reason: NEEDS_RENDERER_REASON });
      if (rendered.retryable) return { crash: 'renderer' };
      return done(await record({ kind: 'failed', reason: rendered.code }), { reason: rendered.code });
    }

    let recognition;
    try {
      recognition = await engine.recognize({ bytes: rendered.png, mediaType: 'image/png', page: payload.page, language: settings.language }, signal);
    } catch (error) {
      if (error instanceof OcrEngineError && !error.retryable) return done(await record({ kind: 'failed', reason: error.code }), { reason: error.code });
      return { crash: 'engine' };
    }
    return done(await record({ kind: 'recognized', recognition: { ...recognition, page: payload.page, ...(rendered.reducedResolution ? { reducedResolution: true } : {}) } }), { mode: rendered.mode, reducedResolution: rendered.reducedResolution });
  }

  return { recognizePage };
}
