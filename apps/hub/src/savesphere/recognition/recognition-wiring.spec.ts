import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureLayout } from '../../config/data-dir.js';
import { defaultHubConfig } from '../../config/hub-config.js';
import { openHubDb } from '../../db/open-hub-db.js';
import type { HubDb } from '../../db/open-hub-db.js';
import { createQueueRuntime } from '../../queue/queue-runtime.js';
import type { QueueRuntime } from '../../queue/queue-runtime.js';
import { openSaveSphereDb } from '../../savesphere-db/open.js';
import { audit } from '../../security/audit.js';
import { createHubServer } from '../../server/create-server.js';
import { ensureTlsIdentity } from '../../tls/index.js';
import { createHubSaveSphere } from '../docs/wire.js';
import type { HubSaveSphere } from '../docs/wire.js';
import { INK_RECOGNIZE_KIND, inkRecognizeKey } from './ink-recognition-service.js';
import { RECOGNITION_SWEEP_INTERVAL_MS } from './ink-recognition-job.js';

type App = ReturnType<typeof createHubServer>;

/**
 * Milestone 973: the CLI's `run` builds the queue runtime, then `createHubSaveSphere({ ..., recognition: { enqueue } })`, binds `saveSphere.recognition` into the runtime and hands
 * `saveSphereRecognition: { service }` to `createHubServer`. This builds a Hub exactly that way (without the unrelated mail, import and archive options) and proves both ends are live.
 */
let teardown: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const fn of teardown.splice(0).reverse()) await fn(); });

async function buildLikeTheCli(): Promise<{ app: App; runtime: QueueRuntime; saveSphere: HubSaveSphere; hub: HubDb }> {
  const paths = ensureLayout(mkdtempSync(path.join(os.tmpdir(), 'ss-recognition-wiring-')));
  const provisioned = openSaveSphereDb(paths);
  if (provisioned.status !== 'ready') throw new Error('expected ready');
  provisioned.store.close(); // `createQueueRuntime` exists only once `savesphere.db` does.
  const opened = openHubDb({ dbFile: paths.dbFile, preMigrationDir: paths.preMigrationDir });
  if (opened.status !== 'ready') throw new Error('database not ready');
  const hub = opened.hub;
  teardown.push(() => hub.close());
  const runtime = createQueueRuntime({ paths, hubDb: hub.db, auditWriter: (input) => audit(hub.db, input) });
  if (runtime === undefined) throw new Error('expected a queue runtime');
  const saveSphere = createHubSaveSphere({ db: runtime.db, hubDb: () => hub.db, auditWriter: (input) => audit(hub.db, input), blobs: runtime.blobs, recognition: { enqueue: (input) => runtime.enqueue(input), blobs: runtime.blobs } });
  if (saveSphere.recognition === undefined || saveSphere.recognitionFramework === undefined) throw new Error('expected the recognition services');
  runtime.bindInkRecognition(saveSphere.recognition);
  runtime.bindRecognition(saveSphere.recognitionFramework);
  const tls = ensureTlsIdentity(paths.tlsDir, { hubInstanceId: hub.hubInstanceId });
  const app = createHubServer({
    paths,
    config: defaultHubConfig(),
    tls,
    hub: { db: hub.db, hubInstanceId: hub.hubInstanceId },
    hubVersion: 'test',
    queue: { status: () => runtime.status() },
    saveSphereDocs: { store: saveSphere.docs },
    ...(saveSphere.recognition ? { saveSphereRecognition: { service: saveSphere.recognition } } : {}),
    saveSphereRecognitionFramework: { service: saveSphere.recognitionFramework },
  });
  teardown.push(async () => { await app.close(); await runtime.stop(); saveSphere.docs.dispose(); });
  return { app, runtime, saveSphere, hub };
}

describe('handwriting recognition wiring (Milestone 973)', () => {
  it('registers the five-minute savesphere-recognition-sweep job on a Hub built the way the CLI builds it', async () => {
    const { app } = await buildLikeTheCli();
    await app.ready();
    const job = app.hubJobs.list().find((j) => j.id === 'savesphere-recognition-sweep');
    expect(job).toBeDefined();
    expect(job?.intervalMs).toBe(RECOGNITION_SWEEP_INTERVAL_MS);
    expect(RECOGNITION_SWEEP_INTERVAL_MS).toBe(5 * 60_000);
  });

  it('has the ink.recognize handler bound to the real service: the queue runs the job instead of reporting that recognition is not set up', async () => {
    const { app, runtime } = await buildLikeTheCli();
    await app.ready();
    await runtime.start(app.hubJobs);
    const payload = { itemId: 'no-such-item', docId: 'note-body:no-such-item', blockId: 'ink1', strokeHash: 'a'.repeat(16) };
    const { id } = runtime.enqueue({ kind: INK_RECOGNIZE_KIND, payload, idempotencyKey: inkRecognizeKey(payload) });
    let row: { state: string; result_json: string | null } | undefined;
    for (let i = 0; i < 120; i += 1) {
      row = runtime.db.prepare('SELECT state, result_json FROM jobs WHERE id = ?').get(id) as typeof row;
      if (row !== undefined && (row.state === 'succeeded' || row.state === 'dead' || row.state === 'failed')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(row?.state).toBe('succeeded');
    const result = JSON.parse(row?.result_json ?? '{}') as { summary?: string; data?: { outcome?: string } };
    expect(result.summary).not.toMatch(/not set up/);
    expect(result.data?.outcome).toBe('container-gone');
  }, 20_000);

  it('has the four recognition kinds bound to the framework: a queued ocr.image job fails with the typed engine-unavailable code, never succeeds, and is not retried (Milestone 983)', async () => {
    const { app, runtime } = await buildLikeTheCli();
    await app.ready();
    await runtime.start(app.hubJobs);
    const { id } = runtime.enqueue({ kind: 'ocr.image', payload: { itemId: 'no-such-item', attachmentId: 'no-such-file' }, idempotencyKey: 'ocr.image:wiring', maxAttempts: 1 });
    let row: { state: string; last_error: string | null } | undefined;
    for (let i = 0; i < 120; i += 1) {
      row = runtime.db.prepare('SELECT state, last_error FROM jobs WHERE id = ?').get(id) as typeof row;
      if (row !== undefined && (row.state === 'succeeded' || row.state === 'dead' || row.state === 'failed')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(row?.state).toBe('failed');
    expect(row?.last_error).toContain('engine-unavailable');
  }, 20_000);

  it('is what the CLI source does: recognition option into createHubSaveSphere, bound into the runtime, and handed to createServer', () => {
    const source = readFileSync(path.join(__dirname, '..', '..', 'cli', 'run.ts'), 'utf8');
    expect(source).toMatch(/recognition:\s*\{\s*enqueue:\s*\(input\)\s*=>\s*queueRuntime\.enqueue\(input\),\s*blobs:\s*queueRuntime\.blobs,\s*engines:\s*inkEngines,\s*ocrEngines,\s*\.\.\.\(pdfRenderer === undefined/);
    expect(source).toContain('registerTesseractEngines({ ocr: ocrEngines, ink: inkEngines }'); // Milestone 985: Tesseract is the default OCR engine and the ink fallback on every host
    expect(source).toContain('registerWindowsInkEngine(inkEngines,'); // Milestone 984: the Windows ink recognizer joins the registry only when its helper is installed
    expect(source).toContain('queueRuntime?.bindInkRecognition(saveSphere.recognition)');
    expect(source).toContain('queueRuntime?.bindRecognition(saveSphere.recognitionFramework)');
    expect(source).toContain('saveSphereRecognition: { service: saveSphere.recognitionSweep }'); // Milestone 986: the sweep timer runs the ink sweep and the OCR coverage's sweep
    expect(source).toContain('saveSphereRecognitionBackfill: { service: saveSphere.recognitionFramework.coverage }');
    expect(source).toContain('createPdfPageRenderer(');
    expect(source).toContain('saveSphereRecognitionFramework: { service: saveSphere.recognitionFramework }');
  });
});
