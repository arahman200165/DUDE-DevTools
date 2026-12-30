import type { SaveSphereNeverCloudResponse, SaveSphereRecognizeCloudResponse } from '@dude-devtools/contracts/hub';
import { ANTHROPIC_MAX_IMAGE_BYTES } from '@dude-devtools/savesphere-ai';
import type { BlobStore } from '../../../blobs/blob-store.js';
import { SaveSphereError, auditEvent, commit, iso } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import { neverCloud, setNeverCloud } from '../../recognition/cloud-slot.js';
import type { CloudRefusal } from '../../recognition/cloud-slot.js';
import type { RecognitionFramework } from '../../recognition/recognition-framework.js';
import { expectedPdfPages } from '../../recognition/recognition-pages.js';
import { attachmentAllowsAi } from '../../sharing/ai-eligibility.js';
import { isVaultItem } from '../../recognition/vault-guard.js';
import type { AiPipeline } from '../pipeline/pipeline.js';
import type { AiTarget } from '../pipeline/processor-registry.js';
import { eligibleItem } from '../pipeline/source.js';
import { cloudAlreadyRead } from './cloud-recognition-processor.js';

/**
 * The owner's per-item cloud recognition request (32-SS5, Milestone 1031; PD-229, PD-252, PD-264): which pages of an item the cloud could read, how many are already read, how many would be queued and how many are refused up
 * front, and the queueing itself. **It never sends anything**: it only enqueues `ai.recognize-cloud` jobs (one per page or image), and each job passes the slot's and the broker's gates again when it runs (task on, vault,
 * never-cloud, the monthly page cap, the spend cap, the disclosure record). A dry run computes the same answer and queues nothing (the confirm dialog's page count).
 *
 * - **Pages.** Each live PNG, JPEG or GIF attachment of at most the adapter's 5 MB is one image (page 0); each live PDF contributes the pages the text extraction flagged as having no text layer (the pages a scan needs).
 *   Other attachments and oversized images are not candidates: they cannot be read.
 * - **Refusals up front**, by closed code and in the slot's order: no usable provider (`no-provider`), the vault or the item's flag (`never-cloud`), and the pages past what is left of the monthly page cap (`page-cap`). The spend cap
 *   is the broker's and is applied per page when the job runs, because only then is the page's size known.
 * - **Audit.** The existing `savesphere.recognition-backfill-started` with `mode: 'cloud'`, the item id and counts, only when something was queued; the broker audits each call (`savesphere.ai-call`) and writes the ledger.
 */
export interface CloudRecognitionServiceDeps {
  ctx: SaveSphereContext;
  framework: Pick<RecognitionFramework, 'cloud' | 'settings' | 'auditBackfill'>;
  pipeline: Pick<AiPipeline, 'enqueueTarget'>;
  blobs: Pick<BlobStore, 'open'>;
}

export interface CloudRecognitionService {
  /** The plan for an item and, unless `dryRun`, the queueing. Throws `not-found` for a missing, trashed or vault item. */
  request(itemId: string, input: { mode?: 'vision-ocr' | 'handwriting'; dryRun?: boolean }, actor: SaveSphereActor): Promise<SaveSphereRecognizeCloudResponse>;
  /** Sets or clears the item's "never send to cloud" flag. Throws `not-found` (vault items have no flag). */
  setNeverCloud(itemId: string, value: boolean, actor: SaveSphereActor): SaveSphereNeverCloudResponse;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif']);

interface Candidate { attachmentId: string; sha256: string; page: number }

export function createCloudRecognitionService(deps: CloudRecognitionServiceDeps): CloudRecognitionService {
  const { ctx, framework } = deps;
  const { db } = ctx;
  const slot = framework.cloud;

  async function candidates(itemId: string): Promise<Candidate[]> {
    const rows = db.prepare('SELECT id, blob_sha256, name, media_type, size FROM attachments WHERE item_id = ? AND trashed_at IS NULL ORDER BY created_at, id').all(itemId) as unknown as Array<{ id: string; blob_sha256: string; name: string; media_type: string; size: number }>;
    const out: Candidate[] = [];
    for (const row of rows) {
      if (!attachmentAllowsAi(db, row.id, 'cite')) continue; // a guest's file the policy excludes is never sent (PD-280)
      const extension = row.name.slice(row.name.lastIndexOf('.') + 1).toLowerCase();
      const media = row.media_type.toLowerCase();
      if (media === 'application/pdf' || (media === 'application/octet-stream' && extension === 'pdf') || extension === 'pdf') {
        for (const page of await expectedPdfPages(db, deps.blobs, itemId, row.blob_sha256)) out.push({ attachmentId: row.id, sha256: row.blob_sha256, page });
      } else if ((IMAGE_TYPES.has(media) || (media === 'application/octet-stream' && IMAGE_EXTENSIONS.has(extension))) && Number(row.size) <= ANTHROPIC_MAX_IMAGE_BYTES) {
        out.push({ attachmentId: row.id, sha256: row.blob_sha256, page: 0 });
      }
    }
    return out;
  }

  async function request(itemId: string, input: { mode?: 'vision-ocr' | 'handwriting'; dryRun?: boolean }, actor: SaveSphereActor): Promise<SaveSphereRecognizeCloudResponse> {
    if (!eligibleItem(db, itemId)) throw new SaveSphereError('not-found', 'There is no such item.');
    const mode = input.mode ?? 'vision-ocr';
    const dryRun = input.dryRun === true;
    const settings = framework.settings();
    const providerId = settings.cloudProvider;
    const all = await candidates(itemId);
    const target = (c: Candidate): AiTarget => ({ itemId, contentHash: c.sha256, attachmentId: c.attachmentId, page: c.page, ...(mode === 'handwriting' ? { mode } : {}) });
    const todo = all.filter((c) => !cloudAlreadyRead(db, target(c)));
    const alreadyDone = all.length - todo.length;
    const refused = new Map<CloudRefusal, number>();
    const refuse = (code: CloudRefusal, pages: number): void => { if (pages > 0) refused.set(code, (refused.get(code) ?? 0) + pages); };

    const gate = slot.check(itemId, providerId, mode);
    let queued = 0;
    if (gate !== null) {
      refuse(gate, todo.length);
    } else {
      const room = Math.max(0, slot.pageCap() - slot.pagesThisMonth());
      const allowed = todo.slice(0, room);
      refuse('page-cap', todo.length - allowed.length);
      for (const candidate of allowed) {
        if (dryRun) { queued += 1; continue; }
        const outcome = deps.pipeline.enqueueTarget('ai.recognize-cloud', target(candidate));
        if (outcome.state === 'queued') queued += 1;
        else refuse('no-provider', 1);
      }
    }
    if (!dryRun && queued > 0) {
      const refusedPages = [...refused.values()].reduce((sum, n) => sum + n, 0);
      framework.auditBackfill('started', { mode: 'cloud', itemId, pages: all.length, queued, refused: refusedPages, pageCap: slot.pageCap() }, actor);
    }
    return {
      dryRun, mode, providerLabel: slot.providerLabel(providerId), pages: all.length, queued, alreadyDone,
      refused: [...refused.entries()].map(([code, pages]) => ({ code, pages })),
      pagesThisMonth: slot.pagesThisMonth(), pageCap: slot.pageCap(), neverCloud: neverCloud(db, itemId), disclosure: slot.disclosure(),
    };
  }

  function setFlag(itemId: string, value: boolean, actor: SaveSphereActor): SaveSphereNeverCloudResponse {
    if (isVaultItem(db, itemId) || !eligibleItem(db, itemId)) throw new SaveSphereError('not-found', 'There is no such item.');
    commit(ctx, () => {
      const at = ctx.now();
      setNeverCloud(db, itemId, value, iso(at));
      auditEvent(ctx, { event: 'savesphere.settings-changed', actor, at, dedupeKey: `settings.changed:${ctx.newId()}`, detail: { setting: 'never-cloud', itemId, value } });
    });
    return { itemId, neverCloud: neverCloud(db, itemId) };
  }

  return { request, setNeverCloud: setFlag };
}
