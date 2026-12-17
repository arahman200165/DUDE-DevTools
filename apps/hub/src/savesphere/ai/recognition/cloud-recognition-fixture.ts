import { FAKE_PRICES, createFakeProvider } from '@dude-devtools/savesphere-ai';
import type { FakeBehavior, FakeCallLog, Provider } from '@dude-devtools/savesphere-ai';
import { JOB_KINDS } from '../../../queue/job-kinds.js';
import { createJobQueue } from '../../../queue/job-queue.js';
import { OWNER } from '../../notes-fixture.js';
import { openFrameworkFixture } from '../../recognition/framework-fixture.js';
import type { PdfPageRenderer } from '../../recognition/pdf-page-renderer.js';
import { TEXT_EXTRACT_ARTIFACT_KIND } from '../../processing/extract-text-service.js';
import type { AiAudit } from '../ai-audit.js';
import { createHubAi } from '../index.js';
import { createAiPipeline } from '../pipeline/pipeline.js';
import { AiJobFailure } from '../pipeline/failures.js';
import { createBrokerCloudProvider } from './broker-cloud-recognition.js';
import { createCloudRecognitionProcessor } from './cloud-recognition-processor.js';
import { createCloudRecognitionService } from './cloud-recognition-service.js';

/** A string that must never reach a ledger row, a disclosure row, an audit row, a job result or an error: it is inside every image the specs send and inside the text the fake model answers with. */
export const SENTINEL_IMAGE = 'SENTINEL-IMAGE-BYTES-31415';
export const SENTINEL_TEXT = 'SENTINEL-OCR-TEXT-27182';

/** The smallest bytes the header check reads as a PNG of `width` x `height` pixels, with the sentinel after the header (the Hub reads only the header; the fake provider never decodes). */
export function pngBytes(width = 64, height = 64, tail: string = SENTINEL_IMAGE): Uint8Array {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  header[24] = 8; header[25] = 2;
  return new Uint8Array(Buffer.concat([header, Buffer.from(tail, 'utf8')]));
}

export interface CloudFixtureOptions {
  /** Monthly spend cap in micro-USD (the broker's; default 1,000,000 = 1 USD). */
  spendCap?: number;
  /** The SS4 monthly page cap (default 10). */
  pageCap?: number;
  taskEnabled?: boolean;
  /** Choose `broker` as the recognition cloud provider (default true). */
  chooseBroker?: boolean;
  key?: boolean;
  script?: FakeBehavior[];
  /** What the fake model answers with (default: the sentinel text). */
  answer?: (kind: 'vision' | 'handwriting', bytes: number) => string;
  /** A fake renderer for PDF pages (default: a PNG per page). */
  renderer?: PdfPageRenderer | null;
  /** Do not register the broker adapter in the slot. */
  noAdapter?: boolean;
}

/**
 * Spec fixture of cloud recognition (Milestone 1031): the real recognition framework over a real `savesphere.db` and blob store, the AI foundation with a FAKE cloud provider (vision and handwriting) as the broker's
 * provider, the broker adapter in the cloud slot, the AI pipeline with the real `ai.recognize-cloud` processor and the per-item service. `runJobs()` plays the queue runner: it runs each queued job through
 * `pipeline.runJob` and ends it `succeeded` (with its result, as the real runner stores it) or `failed`. Never imported by production code.
 */
export function openCloudFixture(options: CloudFixtureOptions = {}) {
  const h = openFrameworkFixture();
  const { fx } = h;
  const keyStore = new Map<string, string>();
  const audit: AiAudit & { rows: Array<{ event: string; detail: Record<string, unknown> }> } = { rows: [], emit(event, detail) { this.rows.push({ event, detail }); }, atomic: (work) => work() };
  const ai = createHubAi({ db: fx.db, secrets: { has: (id) => keyStore.has(id), get: (id) => keyStore.get(id) ?? null, put: (id, k) => { keyStore.set(id, k); }, delete: (id) => keyStore.delete(id) }, audit, now: fx.now });

  const inner = createFakeProvider({ id: 'cloudfake', egress: 'cloud', slots: ['vision', 'handwriting'], models: [{ id: 'fake-chat', slots: ['vision', 'handwriting'], contextLimit: 16_000 }], prices: FAKE_PRICES, ...(options.script === undefined ? {} : { script: options.script }) });
  const answerFor = options.answer ?? (() => `${SENTINEL_TEXT} printed words`);
  const provider: Provider & { readonly calls: readonly FakeCallLog[] } = {
    id: inner.id, egress: inner.egress, slots: inner.slots, models: inner.models, prices: inner.prices,
    get calls() { return inner.calls; },
    async vision(request, signal) { const out = await inner.vision!(request, signal); return typeof out.text === 'string' ? { ...out, text: answerFor('vision', request.image.byteLength) } : out; },
    async handwriting(request, signal) { const out = await inner.handwriting!(request, signal); return typeof out.text === 'string' ? { ...out, text: answerFor('handwriting', request.image.byteLength) } : out; },
  };
  ai.settings.addProvider({ id: 'cloudfake', kind: 'anthropic', label: 'Fake cloud', models: ['fake-chat'] }, OWNER);
  ai.providers.register(provider);
  if (options.key !== false) keyStore.set('cloudfake', 'sk-ant-api03-not-a-real-key');
  ai.settings.update({ tasks: { 'cloud-recognition': { enabled: options.taskEnabled !== false, providerId: 'cloudfake', model: 'fake-chat' } } }, OWNER);
  ai.settings.setCap(options.spendCap ?? 1_000_000, OWNER);
  h.framework.updateSettings({ cloudMonthlyPageCap: options.pageCap ?? 10, ...(options.chooseBroker === false ? {} : { cloudProvider: 'broker' }) }, OWNER);
  if (options.noAdapter !== true) h.framework.cloud.register(createBrokerCloudProvider({ ai }));

  const queue = createJobQueue({ db: fx.db, now: fx.now, kinds: [...JOB_KINDS] });
  const pipeline = createAiPipeline({ ctx: fx.ctx, ai, audit, enqueue: (input) => queue.enqueue(input), cancelQueued: (kinds, o) => queue.cancelQueued(kinds, o), blobs: fx.blobs, hubBusy: () => false });
  const fakeRenderer: PdfPageRenderer = { render: async ({ page }) => ({ ok: true, png: Buffer.from(pngBytes(64, 64, `${SENTINEL_IMAGE}-page-${page}`)), mode: 'rendered', width: 64, height: 64, reducedResolution: false }) };
  const renderer = options.renderer === null ? undefined : options.renderer ?? fakeRenderer;
  pipeline.registerAiProcessor(createCloudRecognitionProcessor({ db: fx.db, blobs: fx.blobs, slot: h.framework.cloud, artifacts: h.framework.artifacts, renderer, settings: () => h.framework.settings() }));
  const service = createCloudRecognitionService({ ctx: fx.ctx, framework: h.framework, pipeline, blobs: fx.blobs });

  const jobs = (): Array<{ id: string; state: string; payload: Record<string, unknown>; key: string | null; result: { summary: string; data?: Record<string, unknown> } | null; lastError: string | null }> =>
    (fx.db.prepare("SELECT id, state, payload_json, idempotency_key, result_json, last_error FROM jobs WHERE kind = 'ai.recognize-cloud' ORDER BY rowid").all() as unknown as Array<{ id: string; state: string; payload_json: string; idempotency_key: string | null; result_json: string | null; last_error: string | null }>)
      .map((r) => ({ id: r.id, state: r.state, payload: JSON.parse(r.payload_json) as Record<string, unknown>, key: r.idempotency_key, result: r.result_json === null ? null : JSON.parse(r.result_json) as { summary: string }, lastError: r.last_error }));

  /** Runs every queued cloud job once, in order, the way the queue runner does, and returns what each ended as. */
  async function runJobs(): Promise<Array<{ id: string; ended: 'succeeded' | 'failed'; summary: string }>> {
    const out: Array<{ id: string; ended: 'succeeded' | 'failed'; summary: string }> = [];
    for (const job of jobs().filter((j) => j.state === 'queued')) {
      fx.db.prepare("UPDATE jobs SET state = 'running' WHERE id = ?").run(job.id);
      try {
        const result = await pipeline.runJob('ai.recognize-cloud', job.payload, 1, new AbortController().signal);
        fx.db.prepare("UPDATE jobs SET state = 'succeeded', finished_at = ?, result_json = ?, last_error = NULL WHERE id = ?").run(fx.now(), JSON.stringify({ summary: result.summary, ...(result.data === undefined ? {} : { data: result.data }) }), job.id);
        out.push({ id: job.id, ended: 'succeeded', summary: result.summary });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'failed';
        fx.db.prepare("UPDATE jobs SET state = 'failed', finished_at = ?, last_error = ? WHERE id = ?").run(fx.now(), message, job.id);
        out.push({ id: job.id, ended: 'failed', summary: `${error instanceof AiJobFailure ? error.code : 'error'}: ${message}` });
      }
    }
    return out;
  }

  /** An image file item (page 0). */
  const image = (name = 'scan.png', bytes: Uint8Array = pngBytes()): ReturnType<typeof h.file> => h.file(bytes, name);

  /** A PDF item whose extraction flagged `pages` as having no text layer (the pages cloud recognition reads). */
  async function pdf(pages: number, name = 'scan.pdf'): Promise<{ itemId: string; attachmentId: string; sha: string }> {
    const made = await h.file(new Uint8Array(Buffer.from(`%PDF-1.4 ${SENTINEL_IMAGE}`)), name);
    const flags = Array.from({ length: pages }, () => JSON.stringify('awaiting-text-recognition')).join(', ');
    const stored = await fx.blobs.put(Buffer.from(`---\npageFlags: [${flags}]\n---\nbody`, 'utf8'), { maxBytes: 1_000_000 });
    fx.db.prepare("INSERT OR IGNORE INTO blobs(sha256, size, created_at, state) VALUES(?, ?, 't', 'ok')").run(stored.sha256, stored.size);
    fx.db.prepare(
      `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
       VALUES(?, ?, ?, ?, 'text-extract', '1', '', 'ok', NULL, ?, ?, 't')`,
    ).run(`extract-${made.itemId}`, made.itemId, TEXT_EXTRACT_ARTIFACT_KIND, made.sha, stored.sha256, stored.size);
    h.markAwaiting(made.itemId, made.sha);
    return made;
  }

  const db = fx.db;
  const rows = <T>(sql: string, ...args: unknown[]): T[] => db.prepare(sql).all(...(args as never[])) as unknown as T[];
  /** Everything the AI and the audit trail keep, as one string, to prove a sentinel is in none of it. */
  const everythingKept = (): string => JSON.stringify([
    rows('SELECT * FROM ai_disclosures'), rows('SELECT * FROM ai_ledger'), h.auditEvents(), audit.rows,
    rows('SELECT payload_json, idempotency_key, result_json, last_error FROM jobs'), rows("SELECT * FROM settings WHERE key NOT LIKE 'doc:%'"),
  ]);
  return {
    ...h, ai, audit, provider, queue, pipeline, service, jobs, runJobs, image, pdf, rows, everythingKept, OWNER,
    disclosures: () => rows<{ task: string; outcome: string; bytes: number; egress: string; item_count: number }>('SELECT task, outcome, bytes, egress, item_count FROM ai_disclosures ORDER BY id'),
    ledger: () => rows<{ task: string; cost_micro_usd: number }>('SELECT task, cost_micro_usd FROM ai_ledger ORDER BY id'),
    cloudPages: () => rows<{ item_id: string; page: number; state: string; engine: string; engine_version: string }>(
      "SELECT p.item_id, p.page, p.state, p.engine, p.engine_version FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id WHERE a.processor = 'cloud.anthropic' ORDER BY p.item_id, p.page"),
    ocrPassages: (itemId: string) => rows<{ text: string; block_id: string }>("SELECT text, block_id FROM doc_blocks WHERE item_id = ? AND kind = 'ocr' ORDER BY ordinal", itemId),
    pages: () => h.framework.cloud.pagesThisMonth(),
  };
}
export type CloudFixture = ReturnType<typeof openCloudFixture>;
