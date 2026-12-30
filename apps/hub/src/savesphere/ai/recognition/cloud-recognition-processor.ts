import { ANTHROPIC_MAX_IMAGE_BYTES } from '@dude-devtools/savesphere-ai';
import type { SaveSphereRecognitionSettings } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import type { BlobStore } from '../../../blobs/blob-store.js';
import { CloudRefusedError, cloudEligible } from '../../recognition/cloud-slot.js';
import type { CloudPageRecognition, CloudRefusal, CloudSlot } from '../../recognition/cloud-slot.js';
import { checkImageHeader } from '../../recognition/image-limits.js';
import type { PdfPageRenderer } from '../../recognition/pdf-page-renderer.js';
import { RECOGNITION_PIPELINE_VERSION, clipVersion, recognitionParamsHash, sanitizePageRecognition } from '../../recognition/processors.js';
import type { RecognitionProvenance } from '../../recognition/processors.js';
import type { RecognitionArtifacts } from '../../recognition/recognition-artifacts.js';
import { expectedPdfPages, readBlobBytes } from '../../recognition/recognition-pages.js';
import { attachmentAllowsAi } from '../../sharing/ai-eligibility.js';
import { isVaultItem } from '../../recognition/vault-guard.js';
import { AiJobFailure } from '../pipeline/failures.js';
import type { AiProcessor, AiTarget } from '../pipeline/processor-registry.js';

/**
 * The real `ai.recognize-cloud` processor (32-SS5, Milestone 1031; PD-229, PD-252, PD-254). It reads ONE image or ONE PDF page through the cloud slot and the AI broker and records the text as the SAME `recognized-text`
 * artifact and `ocr` passages the local engines write (`recognition-artifacts.ts`), so full-text and hybrid search, the replicas and the item's page states find it. Nothing here makes a network call: the slot's `recognize`
 * does, through `ai.broker.vision` or `.handwriting`, and only after every gate below.
 *
 * - **Identity.** Processor name `cloud.anthropic` (also the recognition artifact's processor id), version `1`; the artifact's `processorVersion` is the MODEL id the broker resolved (clipped to 32 characters), so a different
 *   model is a different artifact identity, and provenance names provider and model. The job is item-scoped by the owner's explicit request only: `targets` is empty, so the backfill, the sweep and the triggers never queue one.
 * - **Gates, in order, each BEFORE a byte is read or rendered, and the eligibility again immediately before the broker call** (a flag set after the job was queued stops it at claim time):
 *   the vault and the item's "never send to cloud" flag end the job `skipped` with that code; then the slot's own checks (`slot.check`: no provider, kind, never-cloud, the monthly PAGE cap) and, inside the call, the broker's
 *   (task on, spend cap, disclosure, ledger). A cap or no-provider refusal ends the job `refused`: FINAL, not retried, reported in the kind's status so the owner can raise the cap and ask again.
 * - **Images.** At most the adapter's 5 MB; the format is read from the header (PNG, JPEG or GIF: others are `unsupported-slot`), the PD-236 pixel limits apply (`input-too-large`), and the media type sent is the one the
 *   header says, never the stored name. **PDF pages** are rendered by the existing renderer (a PNG, 300 DPI capped) and must also fit 5 MB.
 * - **Results.** An empty answer never replaces text another engine already read (`skipped: nothing-recognized`). A page read by the cloud supersedes the other engines' reading of that same page (`retirePageOf`), as a
 *   re-run would; handwriting is read from the page image (a `handwriting` mode job), not from ink strokes.
 * - **Failures** are closed codes and non-retryable where deterministic (`invalid-response`, `input-too-large`, `unsupported-slot`); a transient provider condition is retried by the queue. A failure is never recorded as a
 *   failed recognition artifact: that would settle the page and stop the local engine from reading it.
 */
export const CLOUD_RECOGNITION_PROCESSOR_NAME = 'cloud.anthropic';
export const CLOUD_RECOGNITION_PROCESSOR_VERSION = '1';

export interface CloudRecognitionProcessorDeps {
  db: Db;
  blobs: Pick<BlobStore, 'open'>;
  slot: CloudSlot;
  artifacts: RecognitionArtifacts;
  /** The PDF page renderer; without it a PDF page is `skipped: needs-renderer`. */
  renderer?: PdfPageRenderer | undefined;
  settings: () => SaveSphereRecognitionSettings;
}

const FORMAT_MEDIA_TYPES = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif' } as const;

/** The page rows of `source` that another processor read (text states only), at `page`. */
function otherReading(db: Db, itemId: string, source: string, page: number): boolean {
  return db.prepare(
    `SELECT 1 AS x FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id
      WHERE a.item_id = ? AND a.source_sha256 = ? AND a.kind = 'recognized-text' AND a.state = 'ok' AND a.processor NOT LIKE 'cloud.%' AND p.page = ? AND p.state IN ('recognized', 'low-confidence')`,
  ).get(itemId, source, page) !== undefined;
}

/** Whether the cloud already read this page (any model), so the same request is not paid for twice. */
export function cloudAlreadyRead(db: Db, target: AiTarget): boolean {
  return db.prepare(
    `SELECT 1 AS x FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id
      WHERE a.item_id = ? AND a.source_sha256 = ? AND a.kind = 'recognized-text' AND a.state = 'ok' AND a.processor = ? AND p.page = ? AND p.state <> 'skipped'`,
  ).get(target.itemId, target.contentHash, CLOUD_RECOGNITION_PROCESSOR_NAME, target.page ?? 0) !== undefined;
}

export function createCloudRecognitionProcessor(deps: CloudRecognitionProcessorDeps): AiProcessor {
  const { db } = deps;
  return {
    kind: 'ai.recognize-cloud', name: CLOUD_RECOGNITION_PROCESSOR_NAME, version: CLOUD_RECOGNITION_PROCESSOR_VERSION,
    targets: () => [],
    isCurrent: (_db, target) => cloudAlreadyRead(db, target),
    async run(job) {
      const { itemId, attachmentId } = job.target;
      const page = job.target.page ?? 0;
      const mode = job.target.mode ?? 'vision-ocr';
      if (attachmentId === undefined) throw new AiJobFailure('malformed-job');

      const skipped = (reason: string): { outcome: 'skipped'; reason: string; summary: string } => ({ outcome: 'skipped', reason, summary: `cloud recognition skipped: ${reason}` });
      const refused = (code: string): { outcome: 'refused'; code: string; summary: string } => ({ outcome: 'refused', code, summary: `cloud recognition refused: ${code}` });
      /** The two item-level refusals end the job `skipped`; the others are refusals of the call. */
      const outcomeOf = (code: CloudRefusal): ReturnType<typeof skipped> | ReturnType<typeof refused> => (code === 'vault' || code === 'never-cloud' ? skipped(code) : refused(code));
      /** The guard asked at claim time and again right before the broker call: the vault, a missing or trashed item, and the owner's flag. */
      const itemGate = (): 'vault' | 'never-cloud' | undefined => (isVaultItem(db, itemId) ? 'vault' : cloudEligible(db, itemId) ? undefined : 'never-cloud');

      const first = itemGate();
      if (first !== undefined) return skipped(first);
      const attachment = job.source.attachment(itemId, attachmentId);
      if (attachment === undefined) return skipped('attachment-gone');
      if (!attachmentAllowsAi(db, attachmentId, 'cite')) return skipped('guest-excluded');
      const settings = deps.settings();
      const providerId = settings.cloudProvider;
      const early = deps.slot.check(itemId, providerId, mode);
      if (early !== null) return outcomeOf(early);

      const isPdf = attachment.mediaType === 'application/pdf' || /\.pdf$/iu.test(attachment.name);
      if ((isPdf && page < 1) || (!isPdf && page !== 0)) throw new AiJobFailure('malformed-job');

      let bytes: Uint8Array;
      let mediaType: string;
      let reducedResolution = false;
      if (isPdf) {
        if (deps.renderer === undefined) return skipped('needs-renderer');
        const rendered = await deps.renderer.render({ open: () => deps.blobs.open(attachment.sha256), size: attachment.size, page, signal: job.signal });
        if (!rendered.ok) {
          if (rendered.retryable) throw new Error('The page renderer stopped unexpectedly.');
          return skipped(rendered.code === 'needs-canvas' ? 'needs-renderer' : rendered.code);
        }
        if (rendered.png.byteLength > ANTHROPIC_MAX_IMAGE_BYTES) throw new AiJobFailure('input-too-large');
        bytes = rendered.png;
        mediaType = 'image/png';
        reducedResolution = rendered.reducedResolution;
      } else {
        if (attachment.size > ANTHROPIC_MAX_IMAGE_BYTES) throw new AiJobFailure('input-too-large');
        const read = await readBlobBytes(deps.blobs, attachment.sha256, ANTHROPIC_MAX_IMAGE_BYTES + 1);
        if (read === undefined) return skipped('attachment-gone');
        if (read.byteLength > ANTHROPIC_MAX_IMAGE_BYTES) throw new AiJobFailure('input-too-large');
        const header = checkImageHeader(read, read.byteLength);
        if (!header.ok) throw new AiJobFailure(header.reason === 'unreadable' ? 'unsupported-slot' : 'input-too-large');
        if (header.format === 'bmp') throw new AiJobFailure('unsupported-slot');
        bytes = read;
        mediaType = FORMAT_MEDIA_TYPES[header.format];
      }

      // The last look before anything leaves: the owner may have flagged the item, or it may have gone to the trash or the vault, while the page was read or rendered.
      const last = itemGate();
      if (last !== undefined) return skipped(last);
      if (!attachmentAllowsAi(db, attachmentId, 'cite')) return skipped('guest-excluded');

      let result: CloudPageRecognition;
      try {
        result = await deps.slot.recognize(itemId, providerId, { kind: mode, bytes, mediaType, language: settings.language, page }, job.signal);
      } catch (error) {
        if (error instanceof CloudRefusedError) return outcomeOf(error.code);
        throw error;
      }

      const model = result.cloud?.model ?? 'unknown';
      const provider = result.cloud?.provider ?? providerId;
      const provenance: RecognitionProvenance = {
        processor: CLOUD_RECOGNITION_PROCESSOR_NAME, processorVersion: clipVersion(model), engine: CLOUD_RECOGNITION_PROCESSOR_NAME, sourceSha256: attachment.sha256, at: new Date(job.now()).toISOString(),
        paramsHash: recognitionParamsHash({ language: settings.language, threshold: settings.confidenceThreshold, pipeline: RECOGNITION_PIPELINE_VERSION, mode, provider, model }),
      };
      const recognition = { page, text: result.text, confidence: result.confidence, regions: result.regions, ...(reducedResolution ? { reducedResolution: true } : {}) };
      const actor = { kind: 'system' } as const;

      // A reading of nothing never replaces text another engine already read.
      if (sanitizePageRecognition(recognition).text.replace(/\s+/gu, '').length < 3 && otherReading(db, itemId, attachment.sha256, page)) return skipped('nothing-recognized');

      if (!isPdf) {
        const recorded = await deps.artifacts.record({ itemId, provenance, pages: [recognition], threshold: settings.confidenceThreshold, family: 'ocr', actor });
        if (recorded.state === 'recorded') return { outcome: 'recorded', artifactId: recorded.artifactId, summary: 'The image was recognized by the cloud provider.' };
        return recorded.state === 'unchanged' ? { outcome: 'unchanged', summary: 'This image was already recognized by the cloud provider.' } : skipped('item-unavailable');
      }
      const flagged = await expectedPdfPages(db, deps.blobs, itemId, attachment.sha256);
      const expectedPages = flagged.includes(page) ? flagged : [...flagged, page];
      const recorded = await deps.artifacts.recordPage({ itemId, provenance, page, result: { kind: 'recognized', recognition }, expectedPages, threshold: settings.confidenceThreshold, actor });
      if (recorded.state === 'gone') return skipped('item-unavailable');
      if (recorded.state === 'unchanged') return { outcome: 'unchanged', summary: 'This page was already recognized by the cloud provider.' };
      if (recorded.pageState === 'recognized' || recorded.pageState === 'low-confidence') deps.artifacts.retirePageOf({ itemId, sourceSha256: attachment.sha256, page, keepArtifactId: recorded.artifactId });
      return { outcome: 'recorded', artifactId: recorded.artifactId, summary: 'The page was recognized by the cloud provider.' };
    },
  };
}
