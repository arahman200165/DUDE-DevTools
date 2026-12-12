import { afterEach, describe, expect, it } from 'vitest';
import { HUB_AUDIT_EVENTS } from '@dude-devtools/contracts/hub';
import { createDefaultJobHandlers } from '../../queue/handlers.js';
import { PermanentJobError } from '../../queue/job-error.js';
import { JOB_KINDS } from '../../queue/job-kinds.js';
import { SaveSphereError } from '../context.js';
import { OWNER } from '../notes-fixture.js';
import { fakeEngine, fakeOcrEngine } from './recognition-fixture.js';
import { openFrameworkFixture } from './framework-fixture.js';
import type { FrameworkFixture } from './framework-fixture.js';
import { OCR_IMAGE_KIND, OCR_PAGE_KIND, RECOGNITION_BACKFILL_KIND, RECOGNITION_JOB_KINDS, RecognitionUnavailableError, SAMSUNG_RECOVER_INK_KIND, parseBackfillPayload, parseOcrImagePayload, parseOcrPagePayload } from './recognition-framework.js';
import { RECOGNITION_PIPELINE_VERSION, recognitionParamsHash } from './processors.js';

const open: FrameworkFixture[] = [];
const start = (options: Parameters<typeof openFrameworkFixture>[0] = {}): FrameworkFixture => { const h = openFrameworkFixture(options); open.push(h); return h; };
afterEach(() => { while (open.length > 0) open.pop()!.close(); });
const signal = (): AbortSignal => new AbortController().signal;
const tesseract = (version = '7.0.0') => fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', version });

describe('registration: queue kinds, audit events and handlers (Milestone 983)', () => {
  it('appends the four recognition kinds to the closed kinds after ink.recognize and pdf.export-annotated', () => {
    for (const kind of ['ocr.page', 'ocr.image', 'samsung.recover-ink', 'recognition.backfill']) expect(JOB_KINDS).toContain(kind);
    expect(JOB_KINDS.indexOf('ocr.page')).toBeGreaterThan(JOB_KINDS.indexOf('pdf.export-annotated'));
    expect([...RECOGNITION_JOB_KINDS]).toEqual(['ocr.page', 'ocr.image', 'samsung.recover-ink', 'recognition.backfill']);
  });

  it('appends the five recognition audit events', () => {
    for (const event of ['ocr-completed', 'ocr-failed', 'recognition-backfill-started', 'recognition-backfill-completed', 'recognition-engine-changed']) expect(HUB_AUDIT_EVENTS).toContain(`savesphere.${event}`);
  });

  it('the default handler map has an inline handler for each kind, and each says so when no framework is bound', async () => {
    const h = start();
    const handlers = createDefaultJobHandlers({ db: h.fx.db, blobs: h.fx.blobs });
    for (const kind of RECOGNITION_JOB_KINDS) {
      const handler = handlers[kind]!;
      expect(handler.isolation).toBe('inline');
      if (handler.isolation === 'inline') {
        const result = await handler.run({ job: { id: 'j', kind, payload: {}, attempt: 1 }, signal: signal(), progress: () => undefined });
        expect(result.summary).toBe('Text recognition is not set up on this Hub.');
      }
    }
  });

  it('with the framework bound, each kind fails permanently with a typed code instead of finishing', async () => {
    const h = start();
    const handlers = createDefaultJobHandlers({ db: h.fx.db, blobs: h.fx.blobs, recognition: () => h.framework });
    const { itemId, attachmentId } = await h.file(new Uint8Array([1, 2, 3]));
    const payloads: Record<string, unknown> = {
      'ocr.image': { itemId, attachmentId }, 'ocr.page': { itemId, attachmentId, page: 1 }, 'samsung.recover-ink': { itemId, attachmentId }, 'recognition.backfill': { mode: 'backfill' },
    };
    for (const kind of RECOGNITION_JOB_KINDS) {
      const handler = handlers[kind]!;
      if (handler.isolation !== 'inline') throw new Error('expected inline');
      await expect(handler.run({ job: { id: 'j', kind, payload: payloads[kind], attempt: 1 }, signal: signal(), progress: () => undefined })).rejects.toBeInstanceOf(PermanentJobError);
    }
  });
});

describe('the four job kinds are honest no-ops until the engines and the coverage exist', () => {
  it('ocr.image and ocr.page fail with engine-unavailable while no engine is registered, and audit ocr-failed with ids and a reason only', async () => {
    const h = start();
    const { itemId, attachmentId } = await h.file(new Uint8Array([1, 2, 3]));
    await expect(h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal())).rejects.toMatchObject({ code: 'engine-unavailable', message: expect.stringMatching(/^engine-unavailable:/) });
    await expect(h.framework.runJob(OCR_PAGE_KIND, { itemId, attachmentId, page: 2 }, 1, signal())).rejects.toBeInstanceOf(RecognitionUnavailableError);
    const failed = h.auditEvents().filter((e) => e.event === 'savesphere.ocr-failed');
    expect(failed).toHaveLength(2);
    expect(failed[0]!.detail).toEqual({ itemId, kind: 'ocr.image', reason: 'engine-unavailable' });
  });

  it('with an engine registered the owner re-run is still not wired (not-wired), never reported as done (ocr.image is real since Milestone 985, ocr.page and the backfill since 986, the Samsung recovery since 987)', async () => {
    const h = start({ ocr: [tesseract()] });
    const { itemId, attachmentId } = await h.file(new Uint8Array([1, 2, 3]));
    await expect(h.framework.runJob(RECOGNITION_BACKFILL_KIND, { mode: 'rerun' }, 1, signal())).rejects.toMatchObject({ code: 'not-wired' });
  });

  it('samsung.recover-ink (Milestone 987) reports engine-unavailable while neither an ink nor an OCR engine is registered, and a recovered source with an engine is a real run, not a no-op', async () => {
    const none = start();
    const a = await none.file(new Uint8Array([1, 2, 3]));
    await expect(none.framework.runJob(SAMSUNG_RECOVER_INK_KIND, { itemId: a.itemId, attachmentId: a.attachmentId }, 1, signal())).rejects.toMatchObject({ code: 'engine-unavailable' });
    const h = start({ ocr: [tesseract()] });
    const b = await h.file(new Uint8Array([1, 2, 3]));
    await expect(h.framework.runJob(SAMSUNG_RECOVER_INK_KIND, { itemId: b.itemId, attachmentId: b.attachmentId }, 1, signal())).resolves.toMatchObject({ data: { outcome: 'not-extracted' } });
  });

  it('recognition.backfill reports engine-unavailable without an engine', async () => {
    const h = start();
    await expect(h.framework.runJob(RECOGNITION_BACKFILL_KIND, { mode: 'backfill' }, 1, signal())).rejects.toMatchObject({ code: 'engine-unavailable' });
  });

  it('validates every payload strictly and stops at once for an aborted signal', async () => {
    const h = start();
    for (const bad of [null, [], 'x', {}, { itemId: 'a' }, { itemId: '', attachmentId: 'b' }, { itemId: 'a', attachmentId: 'b'.repeat(65) }]) expect(() => parseOcrImagePayload(bad), JSON.stringify(bad)).toThrow(PermanentJobError);
    for (const bad of [{ itemId: 'a', attachmentId: 'b' }, { itemId: 'a', attachmentId: 'b', page: 0 }, { itemId: 'a', attachmentId: 'b', page: 1.5 }, { itemId: 'a', attachmentId: 'b', page: 5001 }]) expect(() => parseOcrPagePayload(bad), JSON.stringify(bad)).toThrow(PermanentJobError);
    for (const bad of [{}, { mode: 'all' }, { mode: 'rerun', engine: '' }, { mode: 'rerun', engine: 5 }]) expect(() => parseBackfillPayload(bad), JSON.stringify(bad)).toThrow(PermanentJobError);
    expect(parseBackfillPayload({ mode: 'rerun', engine: 'ocr.tesseract@7.0.0' })).toEqual({ mode: 'rerun', engine: 'ocr.tesseract@7.0.0' });
    const controller = new AbortController();
    controller.abort();
    await expect(h.framework.runJob(OCR_IMAGE_KIND, { itemId: 'a', attachmentId: 'b' }, 1, controller.signal)).rejects.toThrow('cancelled');
  });
});

describe('vault exclusion at every entry point (PD-138, PD-236)', () => {
  it('refuses to queue OCR for a vault item, and an unknown, trashed or foreign attachment is not found', async () => {
    const h = start();
    h.vaultItem('vault-q');
    expect(() => h.framework.enqueueOcrImage('vault-q', 'anything')).toThrow(expect.objectContaining({ code: 'vault-type' }));
    expect(() => h.framework.enqueueOcrPage('vault-q', 'anything', 1)).toThrow(SaveSphereError);
    const a = await h.file(new Uint8Array([1, 1, 1]));
    const b = await h.file(new Uint8Array([2, 2, 2]));
    expect(() => h.framework.enqueueOcrImage(a.itemId, b.attachmentId)).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(() => h.framework.enqueueOcrImage('missing', a.attachmentId)).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(() => h.framework.enqueueOcrPage(a.itemId, a.attachmentId, 0)).toThrow(expect.objectContaining({ code: 'invalid' }));
    h.fx.db.prepare("UPDATE items SET trashed_at = 't' WHERE id = ?").run(a.itemId);
    expect(() => h.framework.enqueueOcrImage(a.itemId, a.attachmentId)).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(h.queued).toEqual([]);
  });

  it('skips a forged job for a vault id before any engine is asked, for every kind that names an item', async () => {
    let asked = 0;
    const h = start({ ocr: [fakeOcrEngine({ id: 'tesseract', available: async () => { asked += 1; return 'ready'; } })] });
    h.vaultItem('vault-j');
    for (const [kind, payload] of [[OCR_IMAGE_KIND, { itemId: 'vault-j', attachmentId: 'a' }], [OCR_PAGE_KIND, { itemId: 'vault-j', attachmentId: 'a', page: 1 }], [SAMSUNG_RECOVER_INK_KIND, { itemId: 'vault-j', attachmentId: 'a' }]] as const) {
      const result = await h.framework.runJob(kind, payload, 1, signal());
      expect(result.data).toEqual({ outcome: 'vault-skipped' });
    }
    expect(asked).toBe(0);
    expect(h.auditEvents()).toEqual([]);
  });

  it('never counts a vault item in the status or the re-run plan', async () => {
    const h = start({ ocr: [tesseract()] });
    h.vaultItem('vault-c');
    h.fx.db.prepare('PRAGMA foreign_keys = OFF').run();
    h.markAwaiting('vault-c', 'a'.repeat(64));
    h.fx.db.prepare('PRAGMA foreign_keys = ON').run();
    const plain = await h.file(new Uint8Array([5, 4, 3]));
    h.markAwaiting(plain.itemId, plain.sha);
    expect((await h.framework.status()).awaitingItems).toBe(1);
    expect((await h.framework.planRerun()).summary.awaitingItems).toBe(1);
  });
});

describe('the engine status report and the selector (PD-229)', () => {
  it('reports every known engine as not installed while none is registered, and no active engine', async () => {
    const h = start();
    const status = await h.framework.status();
    expect(status.engines.map((e) => [e.id, e.state, e.version, e.active])).toEqual([['ocr.tesseract', 'not-installed', null, false], ['ink.windows-ink', 'not-installed', null, false], ['ink.tesseract', 'not-installed', null, false]]);
    expect(status.engines[0]!.reason).toBe('Not installed yet.');
    expect(status.active).toEqual({ ocr: null, ink: null });
    expect(status.activeReason.ocr).toBe('No engine is installed on this Hub yet.');
    expect(status.settings).toEqual({ language: 'en', confidenceThreshold: 0.6, cloudProvider: 'none', cloudMonthlyPageCap: 0 });
    expect(status.awaitingItems).toBe(0);
  });

  it('Tesseract is the active OCR engine on every host, and says why; the ink recognizer is preferred for strokes with Tesseract as the fallback', async () => {
    const h = start({ ocr: [tesseract('7.0.0')], ink: [fakeEngine({ id: 'tesseract', kind: 'tesseract', version: '7.0.0' })] });
    let status = await h.framework.status();
    expect(status.active).toEqual({ ocr: 'ocr.tesseract', ink: 'ink.tesseract' });
    expect(status.activeReason.ocr).toContain('default text recognition engine on every Hub host');
    expect(status.activeReason.ink).toContain('fallback');
    expect(status.engines.find((e) => e.id === 'ocr.tesseract')).toMatchObject({ state: 'ready', version: '7.0.0', active: true, reason: 'In use.' });
    h.ink.register(fakeEngine({ id: 'windows-ink-recognizer', kind: 'windows-ink', version: '10.0' }));
    status = await h.framework.status();
    expect(status.active.ink).toBe('ink.windows-ink');
    expect(status.activeReason.ink).toContain('Windows ink recognizer');
    expect(status.engines.find((e) => e.id === 'ink.tesseract')).toMatchObject({ state: 'ready', active: false });
  });

  it('shows a registered engine that is not ready as installed but unusable, never as active', async () => {
    const h = start({ ocr: [fakeOcrEngine({ id: 'tesseract', availability: 'downloading' })] });
    const engine = (await h.framework.status()).engines.find((e) => e.id === 'ocr.tesseract')!;
    expect(engine).toMatchObject({ state: 'downloading', active: false });
    expect((await h.framework.status()).active.ocr).toBeNull();
  });

  it('records the engine set once per change (recognition-engine-changed), not on the first look at an empty set, and only engine ids and versions are in the row', async () => {
    const h = start();
    expect(await h.framework.observeEngines()).toMatchObject({ changed: true });
    expect(await h.framework.observeEngines()).toMatchObject({ changed: false });
    expect(h.auditEvents().filter((e) => e.event === 'savesphere.recognition-engine-changed')).toEqual([]);
    h.ocr.register(tesseract('7.0.0'));
    expect(await h.framework.observeEngines()).toMatchObject({ changed: true });
    expect(await h.framework.observeEngines()).toMatchObject({ changed: false });
    h.ocr.register(tesseract('7.1.0'));
    await h.framework.observeEngines();
    const rows = h.auditEvents().filter((e) => e.event === 'savesphere.recognition-engine-changed');
    expect(rows.map((r) => r.detail)).toEqual([{ ocr: 'tesseract@7.0.0', ink: '' }, { ocr: 'tesseract@7.1.0', ink: '' }]);
  });
});

describe('Re-run recognition: a new engine or version never re-runs by itself (PD-229, PD-236)', () => {
  const seedOld = async (h: FrameworkFixture): Promise<string> => {
    const { itemId, sha } = await h.file(new Uint8Array([8, 1, 8]));
    await h.framework.artifacts.record({
      itemId, family: 'ocr', actor: OWNER, threshold: 0.6, pages: [{ page: 1, text: 'old words', confidence: 0.9, regions: [] }, { page: 2, text: 'older words', confidence: 0.9, regions: [] }],
      provenance: { processor: 'ocr.tesseract', processorVersion: '6.0.0', engine: 'tesseract', paramsHash: recognitionParamsHash({ language: 'en', threshold: 0.6, pipeline: RECOGNITION_PIPELINE_VERSION }), sourceSha256: sha, at: '2026-12-01T00:00:00.000Z' },
    });
    return itemId;
  };

  it('has nothing to plan without an engine', async () => {
    const h = start();
    await expect(h.framework.planRerun()).rejects.toBeInstanceOf(RecognitionUnavailableError);
  });

  it('registering a newer engine queues nothing and changes no stored text; the plan only counts', async () => {
    const h = start();
    await seedOld(h);
    h.ocr.register(tesseract('7.0.0'));
    await h.framework.observeEngines();
    await h.framework.status();
    expect(h.queued).toEqual([]);
    expect(h.fx.rows('SELECT processor_version FROM derived_artifacts WHERE kind = ?', 'recognized-text')).toEqual([{ processor_version: '6.0.0' }]);
    const plan = await h.framework.planRerun();
    expect(plan.engine).toBe('ocr.tesseract@7.0.0');
    expect(plan.summary).toEqual({ engine: 'ocr.tesseract@7.0.0', items: 1, pages: 2, awaitingItems: 0 });
    expect(plan.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(h.queued).toEqual([]);
    expect(h.auditEvents().filter((e) => e.event === 'savesphere.recognition-backfill-started')).toEqual([]);
  });

  it('a plan for the engine already in use counts nothing as stale', async () => {
    const h = start({ ocr: [tesseract('6.0.0')] });
    await seedOld(h);
    expect((await h.framework.planRerun()).summary).toMatchObject({ items: 0, pages: 0 });
  });

  it('apply queues ONE recognition.backfill job in rerun mode, audits started with ids and counts, and is idempotent for the same engine', async () => {
    const h = start({ ocr: [tesseract('7.0.0')] });
    const itemId = await seedOld(h);
    const plan = await h.framework.planRerun();
    const first = await h.framework.applyRerun(plan, OWNER);
    const second = await h.framework.applyRerun(plan, OWNER);
    expect(first).toMatchObject({ created: true, engine: 'ocr.tesseract@7.0.0' });
    expect(second).toMatchObject({ created: false, jobId: first.jobId });
    expect(h.queued).toHaveLength(2);
    expect(h.queued[0]).toMatchObject({ kind: 'recognition.backfill', payload: { mode: 'rerun', engine: 'ocr.tesseract@7.0.0' }, idempotencyKey: 'recognition.backfill:rerun:ocr.tesseract@7.0.0' });
    const started = h.auditEvents().filter((e) => e.event === 'savesphere.recognition-backfill-started');
    expect(started).toHaveLength(1);
    expect(started[0]!.detail).toMatchObject({ mode: 'rerun', engine: 'ocr.tesseract@7.0.0', items: 1, pages: 2, jobId: first.jobId });
    expect(JSON.stringify(started)).not.toContain('words');
    // The stored text is untouched by the request itself: only the job (Milestone 986) replaces it.
    expect(h.fx.rows('SELECT processor_version FROM derived_artifacts WHERE item_id = ? AND kind = ?', itemId, 'recognized-text')).toEqual([{ processor_version: '6.0.0' }]);
  });

  it('apply refuses a plan whose state moved since the preview (stale-revision) and queues nothing', async () => {
    const h = start({ ocr: [tesseract('7.0.0')] });
    await seedOld(h);
    const plan = await h.framework.planRerun();
    await seedOldAgain(h);
    await expect(h.framework.applyRerun(plan, OWNER)).rejects.toMatchObject({ code: 'stale-revision' });
    expect(h.queued).toEqual([]);
  });

  it('writes recognition-backfill-completed for the backfill job of Milestone 986 through auditBackfill', () => {
    const h = start();
    h.framework.auditBackfill('completed', { mode: 'rerun', scanned: 4, queued: 4 }, { kind: 'system' });
    expect(h.auditEvents()).toEqual([{ event: 'savesphere.recognition-backfill-completed', detail: { mode: 'rerun', scanned: 4, queued: 4 } }]);
  });
});

async function seedOldAgain(h: FrameworkFixture): Promise<void> {
  const { itemId, sha } = await h.file(new Uint8Array([1, 9, 9]));
  await h.framework.artifacts.record({
    itemId, family: 'ocr', actor: OWNER, threshold: 0.6, pages: [{ page: 0, text: 'one more old result', confidence: 0.9, regions: [] }],
    provenance: { processor: 'ocr.tesseract', processorVersion: '6.0.0', engine: 'tesseract', paramsHash: 'abc', sourceSha256: sha, at: '2026-12-01T00:00:00.000Z' },
  });
}
