import { OWNER_PRINCIPAL, openAttachmentsFixture, sha256Of } from '../attachments-fixture.js';
import { OWNER } from '../notes-fixture.js';
import { createJobQueue } from '../../queue/job-queue.js';
import type { EnqueueInput } from '../../queue/job-queue.js';
import { createInkEngineRegistry } from './engine.js';
import type { InkRecognitionEngine } from './engine.js';
import { createOcrEngineRegistry } from './ocr-engine.js';
import type { OcrEngine } from './ocr-engine.js';
import { createRecognitionFramework } from './recognition-framework.js';
import type { RecognitionFramework, RecognitionFrameworkDeps } from './recognition-framework.js';

/** Spec fixture of the recognition framework (Milestone 983): a real `savesphere.db`, the notes services, a real blob store and queue, and the framework over them. Never imported by production code. */
export function openFrameworkFixture(options: { ocr?: OcrEngine[]; ink?: InkRecognitionEngine[]; framework?: Partial<RecognitionFrameworkDeps> } = {}) {
  const fx = openAttachmentsFixture();
  const queue = createJobQueue({ db: fx.db, now: fx.now });
  const queued: EnqueueInput[] = [];
  const ocr = createOcrEngineRegistry(options.ocr ?? []);
  const ink = createInkEngineRegistry(options.ink ?? []);
  const framework: RecognitionFramework = createRecognitionFramework({
    ctx: fx.ctx, blobs: fx.blobs, ink, ocr, enqueue: (input) => { queued.push(input); return queue.enqueue(input); }, ...options.framework,
  });

  /** A file item whose original is `bytes` (any bytes: the framework does not decode; the engine adapter does). */
  async function file(bytes: Uint8Array, name = 'scan.png'): Promise<{ itemId: string; attachmentId: string; sha: string }> {
    const uploadId = await fx.upload(bytes, { name });
    const { item, attachment } = fx.attachments.createFileItem({ file: { uploadId } }, OWNER, OWNER_PRINCIPAL);
    return { itemId: item.id, attachmentId: attachment.id, sha: sha256Of(bytes) };
  }

  /** A vault row with the given id (the vault stores its items outside `items`). */
  function vaultItem(id: string): void {
    fx.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(id);
  }

  /** The awaiting-text-recognition marker the 32-SS3 text extraction writes for a PDF with pages that have no text layer. */
  function markAwaiting(itemId: string, sha: string): void {
    fx.db.prepare(
      `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
       VALUES(?, ?, 'awaiting-text-recognition', ?, 'text-extract-pending', '1', '', 'ok', NULL, NULL, NULL, 't')`,
    ).run(`marker-${itemId}`, itemId, sha);
  }

  const auditEvents = (): Array<{ event: string; detail: Record<string, unknown> }> =>
    fx.outbox().map((row) => ({ event: row.event, detail: JSON.parse(row.payload_json) as Record<string, unknown> }));

  return { fx, queue, queued, ocr, ink, framework, file, vaultItem, markAwaiting, auditEvents, close: () => fx.close() };
}
export type FrameworkFixture = ReturnType<typeof openFrameworkFixture>;
