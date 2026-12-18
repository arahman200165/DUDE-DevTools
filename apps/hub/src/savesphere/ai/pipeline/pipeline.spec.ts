import { afterEach, describe, expect, it } from 'vitest';
import { AI_JOB_KINDS, AI_KIND_CONCURRENCY, AI_KIND_TASK } from './job-kinds.js';
import { createSummarizeProcessor } from './processors.js';
import { AiJobFailure } from './failures.js';
import { aiJobKey, parseAiJobPayload } from './pipeline.js';
import type { AiProcessor } from './processor-registry.js';
import { contentHashOfItem } from './source.js';
import { openPipelineFixture, sha } from './pipeline-fixture.js';
import type { PipelineFixture } from './pipeline-fixture.js';

/**
 * Milestone 1027 (PD-254): the pipeline over a real savesphere.db, the durable queue and the broker with the deterministic fake provider: idempotent enqueue, the task and pause switches, fail-closed stubs, the input
 * caps, the lazy version bump and the end-to-end summary with its provenance and derived passage.
 */
const open: PipelineFixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });
const start = (...args: Parameters<typeof openPipelineFixture>): PipelineFixture => { const f = openPipelineFixture(...args); open.push(f); return f; };
const signal = new AbortController().signal;
const target = (f: PipelineFixture, itemId: string) => ({ itemId, contentHash: contentHashOfItem(f.db, itemId) });
const errorOf = async (work: Promise<unknown>): Promise<{ code?: string; message: string; retryable: boolean }> => {
  try { await work; } catch (e) { return { code: (e as { code?: string }).code, message: (e as Error).message, retryable: !(e instanceof AiJobFailure) }; }
  throw new Error('expected a failure');
};

describe('the closed kind list', () => {
  it('names the six kinds with their tasks and concurrency', () => {
    expect([...AI_JOB_KINDS]).toEqual(['ai.embed', 'ai.transcribe', 'ai.organize', 'ai.summarize', 'ai.recognize-cloud', 'ai.resurface-rank']);
    expect(AI_KIND_CONCURRENCY).toMatchObject({ 'ai.transcribe': 1, 'ai.embed': 1, 'ai.organize': 2, 'ai.summarize': 2 });
    expect(AI_KIND_TASK['ai.recognize-cloud']).toBe('cloud-recognition');
  });
  it('refuses a malformed payload permanently', () => {
    for (const bad of [null, [], {}, { itemId: 'a' }, { itemId: 'a', contentHash: 'x', processor: 'p@1' }, { itemId: 'a', contentHash: 'a'.repeat(64), processor: 'p@1' }]) {
      if (typeof bad === 'object' && bad !== null && !Array.isArray(bad) && (bad as { contentHash?: string }).contentHash?.length === 64) {
        expect(() => parseAiJobPayload('ai.transcribe', bad)).toThrow(AiJobFailure); // a recording job needs its attachment id
        expect(parseAiJobPayload('ai.embed', bad)).toMatchObject({ itemId: 'a' });
      } else expect(() => parseAiJobPayload('ai.embed', bad)).toThrow(AiJobFailure);
    }
  });
});

describe('enqueue', () => {
  it('is idempotent on (item, content hash, processor name and version) and a changed text is a new job', () => {
    const f = start();
    const id = f.note(['alpha beta']);
    const first = f.pipeline.enqueueTarget('ai.summarize', target(f, id));
    const again = f.pipeline.enqueueTarget('ai.summarize', target(f, id));
    expect(first).toMatchObject({ state: 'queued', created: true });
    expect(again).toMatchObject({ state: 'queued', created: false });
    expect(f.jobs('ai.summarize')).toHaveLength(1);
    expect(f.jobs('ai.summarize')[0]!.idempotency_key).toBe(aiJobKey('ai.summarize', { itemId: id, contentHash: contentHashOfItem(f.db, id), processor: 'summarize.chat@1' }));
    f.setText(id, ['alpha beta gamma']);
    expect(f.pipeline.enqueueTarget('ai.summarize', target(f, id))).toMatchObject({ created: true });
    expect(f.jobs('ai.summarize')).toHaveLength(2);
  });

  it('skips a disabled task, a missing, trashed or vault item and a kind whose engine is missing (unless explicit)', () => {
    const f = start();
    const id = f.note(['text']);
    expect(f.pipeline.enqueueTarget('ai.embed', target(f, id))).toEqual({ state: 'skipped', reason: 'task-disabled' });
    f.ai.settings.update({ tasks: { embeddings: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, f.OWNER);
    expect(f.pipeline.enqueueTarget('ai.embed', target(f, id))).toEqual({ state: 'skipped', reason: 'engine-missing' });
    expect(f.pipeline.enqueueTarget('ai.embed', target(f, id), { explicit: true })).toMatchObject({ state: 'queued' });
    expect(f.pipeline.enqueueTarget('ai.summarize', { itemId: 'nope', contentHash: 'a'.repeat(64) })).toEqual({ state: 'skipped', reason: 'not-eligible' });
    f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('v1', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    expect(f.pipeline.enqueueTarget('ai.summarize', { itemId: 'v1', contentHash: 'a'.repeat(64) })).toEqual({ state: 'skipped', reason: 'not-eligible' });
    f.items.trash(id, f.OWNER);
    expect(f.pipeline.enqueueTarget('ai.summarize', target(f, id))).toEqual({ state: 'skipped', reason: 'not-eligible' });
  });
});

describe('running a job', () => {
  it('cancels a queued job whose task was switched off since: `cancelled: task-disabled`', async () => {
    const f = start();
    const id = f.note(['text']);
    f.pipeline.enqueueTarget('ai.summarize', target(f, id));
    f.ai.settings.update({ tasks: { summaries: { enabled: false } } }, f.OWNER);
    const job = f.queue.claim('w', { kinds: ['ai.summarize'] })!;
    const result = await f.pipeline.runJob('ai.summarize', job.payload, 1, signal);
    expect(result.summary).toBe('cancelled: task-disabled');
    expect(f.rows('SELECT * FROM derived_artifacts')).toEqual([]);
    expect(f.provider.calls).toHaveLength(0);
  });

  it('holds AI kinds back while paused (the claim filter) and lets every other kind through; pause and resume are audited as a settings change', () => {
    const f = start();
    expect(f.pipeline.mayClaim('ai.summarize')).toBe(true);
    f.pipeline.pause(f.OWNER);
    expect(f.pipeline.mayClaim('ai.summarize')).toBe(false);
    expect(f.pipeline.mayClaim('ai.embed')).toBe(false);
    expect(f.pipeline.mayClaim('noop.echo')).toBe(true);
    expect(f.pipeline.status().kinds.find((k) => k.kind === 'ai.summarize')!.taskState).toBe('paused');
    f.pipeline.resume(f.OWNER);
    expect(f.pipeline.mayClaim('ai.summarize')).toBe(true);
    expect(f.audit.rows.filter((r) => r.event === 'savesphere.settings-changed').map((r) => r.detail.paused)).toEqual([true, false]);
  });

  it('every stub fails closed with `engine-missing`, non-retryable', async () => {
    const f = start();
    const id = f.note(['text']);
    for (const kind of ['ai.embed', 'ai.transcribe', 'ai.organize', 'ai.recognize-cloud'] as const) {
      f.ai.settings.update({ tasks: { [AI_KIND_TASK[kind]]: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, f.OWNER);
      const payload = { itemId: id, contentHash: contentHashOfItem(f.db, id), processor: f.pipeline.processors.identity(kind)!, attachmentId: 'a1', ...(kind === 'ai.recognize-cloud' ? { page: 0 } : {}) };
      const error = await errorOf(f.pipeline.runJob(kind, payload, 1, signal));
      expect(error, kind).toMatchObject({ code: 'engine-missing', retryable: false });
      expect(error.message.startsWith('engine-missing:')).toBe(true);
    }
    expect(f.provider.calls).toHaveLength(0);
  });

  it('the resurface-rank kind is a service identity (Milestone 1038): a real processor name, never a stub, and no per-item targets for the backfill or a trigger to queue', () => {
    const f = start();
    const status = f.pipeline.status().kinds.find((k) => k.kind === 'ai.resurface-rank')!;
    expect(status).toMatchObject({ processor: 'resurface.rank@1', engine: 'ready' });
    expect(f.pipeline.processors.get('ai.resurface-rank')!.targets!(f.db, 'x')).toEqual([]);
  });

  it('records a summary with its provenance and a derived passage end to end through the fake provider', async () => {
    const f = start();
    const id = f.note(['The meeting decided to ship on Friday.', 'Owner: Sam.']);
    f.pipeline.enqueueTarget('ai.summarize', target(f, id));
    const job = f.queue.claim('w', { kinds: ['ai.summarize'] })!;
    const result = await f.pipeline.runJob('ai.summarize', job.payload, 1, signal);
    expect(result.data).toMatchObject({ outcome: 'recorded', kind: 'ai.summarize' });
    const rows = f.rows<{ kind: string; state: string; processor: string; processor_version: string }>("SELECT kind, state, processor, processor_version FROM derived_artifacts WHERE item_id = ?", id);
    expect(rows).toEqual([{ kind: 'summary', state: 'ok', processor: 'summarize.chat', processor_version: '1' }]);
    const views = await f.pipeline.derivedOf(id);
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ kind: 'summary', processor: 'summarize.chat', version: '1', provider: 'fake', model: 'fake-model', error: null });
    expect(JSON.stringify(views)).not.toContain('A short summary.'); // provenance only, never content
    const passages = f.rows<{ kind: string; text: string; ordinal: number }>("SELECT kind, text, ordinal FROM doc_blocks WHERE item_id = ? AND kind = 'summary'", id);
    expect(passages).toHaveLength(1);
    expect(passages[0]).toMatchObject({ text: 'A short summary.' });
    expect(passages[0]!.ordinal).toBeGreaterThanOrEqual(1_000_000_000);
    expect(f.rows("SELECT entity_kind FROM change_feed WHERE entity_kind = 'passages' AND entity_id = ?", id)).toHaveLength(1);
    expect(f.provider.calls).toHaveLength(1);
    // The same job again changes nothing.
    expect((await f.pipeline.runJob('ai.summarize', job.payload, 1, signal)).data).toMatchObject({ outcome: 'unchanged' });
    expect(f.provider.calls).toHaveLength(1);
  });

  it('maps the closed broker codes: a transient one is retried, a refusal is recorded and not retried', async () => {
    const f = start();
    const id = f.note(['text to summarize']);
    f.pipeline.enqueueTarget('ai.summarize', target(f, id));
    const payload = { itemId: id, contentHash: contentHashOfItem(f.db, id), processor: 'summarize.chat@1' };
    // Never send to cloud does not block a local provider; a vault or disabled task never reaches the provider.
    const ok = await f.pipeline.runJob('ai.summarize', payload, 1, signal);
    expect(ok.data).toMatchObject({ outcome: 'recorded' });
    const f2 = start();
    const id2 = f2.note(['more text']);
    const refused = createSummarizeProcessor();
    f2.pipeline.registerAiProcessor({ ...refused, run: () => { throw new AiJobFailure('provider-refused'); } });
    const p2 = { itemId: id2, contentHash: contentHashOfItem(f2.db, id2), processor: 'summarize.chat@1' };
    expect(await errorOf(f2.pipeline.runJob('ai.summarize', p2, 1, signal))).toMatchObject({ code: 'provider-refused', retryable: false });
    expect(f2.rows("SELECT state, error FROM derived_artifacts WHERE item_id = ?", id2)).toEqual([{ state: 'failed', error: 'provider-refused' }]);
    // Recorded: not retried until the processor version changes.
    expect((await f2.pipeline.runJob('ai.summarize', p2, 1, signal)).data).toMatchObject({ outcome: 'unchanged' });
  });
});

describe('the input caps (PD-254)', () => {
  it('fails an over-long note with `input-too-large`, non-retryable, before any provider call, and records it', async () => {
    const f = start();
    const id = f.note(['word '.repeat(12_000 * 2)]); // far past 12,000 estimated tokens
    const payload = { itemId: id, contentHash: contentHashOfItem(f.db, id), processor: 'summarize.chat@1' };
    expect(await errorOf(f.pipeline.runJob('ai.summarize', payload, 1, signal))).toMatchObject({ code: 'input-too-large', retryable: false });
    expect(f.provider.calls).toHaveLength(0);
    expect(f.rows("SELECT state, error FROM derived_artifacts WHERE item_id = ?", id)).toEqual([{ state: 'failed', error: 'input-too-large' }]);
  });
  it('the source readers cap one block at 8,000 characters', () => {
    const f = start();
    const id = f.note(['x'.repeat(8_001), 'short']);
    const run = async (): Promise<unknown> => {
      const p: AiProcessor = { kind: 'ai.embed', name: 'embed.cap-test', version: '1', async run(job) { job.source.blockText(job.target.itemId, 'b0'); return { outcome: 'unchanged' }; } };
      f.pipeline.registerAiProcessor(p);
      f.ai.settings.update({ tasks: { embeddings: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, f.OWNER);
      return f.pipeline.runJob('ai.embed', { itemId: id, contentHash: sha('x'.repeat(8_001)), processor: 'embed.cap-test@1', blockId: 'b0' }, 1, signal);
    };
    return expect(run()).rejects.toMatchObject({ code: 'input-too-large' });
  });
});

describe('processor versions', () => {
  it('a version bump re-queues lazily through the backfill and never drops the old artifact until the replacement exists', async () => {
    const f = start();
    const id = f.note(['version test text']);
    f.pipeline.enqueueTarget('ai.summarize', target(f, id));
    const first = f.queue.claim('w', { kinds: ['ai.summarize'] })!;
    await f.pipeline.runJob('ai.summarize', first.payload, 1, signal);
    f.queue.complete(first.id, 'w');
    const [v1] = f.rows<{ id: string }>("SELECT id FROM derived_artifacts WHERE item_id = ? AND kind = 'summary'", id);
    // Registering v2 queues NOTHING by itself (no eager re-queue)...
    f.pipeline.registerAiProcessor({ ...createSummarizeProcessor(), version: '2' });
    expect(f.jobs('ai.summarize').filter((j) => j.state === 'queued')).toEqual([]);
    expect(f.rows("SELECT processor_version FROM derived_artifacts WHERE item_id = ?", id)).toEqual([{ processor_version: '1' }]);
    // ...the backfill does, and the old artifact is still there while the new job waits.
    await f.pipeline.backfillTick();
    const queued = f.jobs('ai.summarize').filter((j) => j.state === 'queued');
    expect(queued).toHaveLength(1);
    expect(JSON.parse(queued[0]!.payload_json).processor).toBe('summarize.chat@2');
    expect(f.rows("SELECT id FROM derived_artifacts WHERE item_id = ? AND kind = 'summary'", id)).toEqual([v1]);
    expect(f.rows("SELECT kind FROM doc_blocks WHERE item_id = ? AND kind = 'summary'", id)).toHaveLength(1);
    // The replacement is inserted first and only then the superseded row is dropped.
    const job = f.queue.claim('w', { kinds: ['ai.summarize'] })!;
    await f.pipeline.runJob('ai.summarize', job.payload, 1, signal);
    const after = f.rows<{ id: string; processor_version: string }>("SELECT id, processor_version FROM derived_artifacts WHERE item_id = ? AND kind = 'summary'", id);
    expect(after).toHaveLength(1);
    expect(after[0]!.processor_version).toBe('2');
    expect(after[0]!.id).not.toBe(v1!.id);
    // A job queued under v1 that is claimed after the bump is cancelled as superseded.
    expect((await f.pipeline.runJob('ai.summarize', { ...(first.payload as object) }, 1, signal)).summary).toBe('cancelled: superseded');
  });
});

describe('the status', () => {
  it('reports depth, task state, engine, last error code and provenance per kind', async () => {
    const f = start();
    const id = f.note(['status text']);
    f.pipeline.enqueueTarget('ai.summarize', target(f, id));
    const status = f.pipeline.status();
    expect(status.kinds.map((k) => k.kind)).toEqual([...AI_JOB_KINDS]);
    const summarize = status.kinds.find((k) => k.kind === 'ai.summarize')!;
    expect(summarize).toMatchObject({ taskState: 'enabled', engine: 'ready', processor: 'summarize.chat@1', queued: 1, running: 0, failed: 0, concurrency: 2, lastError: null });
    expect(status.kinds.find((k) => k.kind === 'ai.embed')).toMatchObject({ taskState: 'disabled', engine: 'missing' });
    expect(status.queued).toBe(1);
    const job = f.queue.claim('w', { kinds: ['ai.summarize'] })!;
    f.queue.fail(job.id, 'w', 'provider-refused: The provider declined the request.', { retryable: false });
    expect(f.pipeline.status().kinds.find((k) => k.kind === 'ai.summarize')).toMatchObject({ failed: 1, lastError: { code: 'provider-refused' } });
  });
});
