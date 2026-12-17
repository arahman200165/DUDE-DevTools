import { afterEach, describe, expect, it } from 'vitest';
import { createAiPipeline } from './pipeline.js';
import type { AiProcessor } from './processor-registry.js';
import { createAiTriggers } from './triggers.js';
import { startAiMaintenance } from './timers.js';
import { openPipelineFixture } from './pipeline-fixture.js';
import type { PipelineFixture } from './pipeline-fixture.js';

/**
 * Milestone 1027 (PD-229, PD-254): the lazy backfill (bounded, resumable, yielding), the sweep, the queue-depth alarm, the Hub-busy signal and the triggers (a 60-second debounce coalesced per item, capture and
 * recording triggers, nothing for a disabled task or the vault).
 */
const open: PipelineFixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });
const start = (...args: Parameters<typeof openPipelineFixture>): PipelineFixture => { const f = openPipelineFixture(...args); open.push(f); return f; };

/** A working processor for a kind (the real engines arrive with later milestones). */
const engine = (kind: AiProcessor['kind'], name: string): AiProcessor => ({ kind, name, version: '1', async run() { return { outcome: 'unchanged' }; } });
const queued = (f: PipelineFixture, kind: string) => f.jobs(kind).filter((j) => j.state === 'queued');

describe('the backfill', () => {
  it('walks in bounded steps, resumes from its cursor and finishes; a finished walk waits out its dwell', async () => {
    const f = start({ limits: { stepItems: 2, stepsPerTick: 1, dwellMs: 3_600_000 } });
    for (let i = 0; i < 5; i += 1) f.note([`note ${i}`]);
    const first = (await f.pipeline.backfillTick()).results.find((r) => r.kind === 'ai.summarize')!;
    expect(first).toMatchObject({ state: 'running', scanned: 2, queued: 2 });
    expect(f.pipeline.status().kinds.find((k) => k.kind === 'ai.summarize')!.backfill).toMatchObject({ state: 'running', scanned: 2, queued: 2 });
    const second = (await f.pipeline.backfillTick()).results.find((r) => r.kind === 'ai.summarize')!;
    expect(second).toMatchObject({ state: 'running', scanned: 2, queued: 2 });
    const third = (await f.pipeline.backfillTick()).results.find((r) => r.kind === 'ai.summarize')!;
    expect(third).toMatchObject({ state: 'done', scanned: 1, queued: 1 });
    expect(queued(f, 'ai.summarize')).toHaveLength(5);
    // Done: nothing is queued again, and a tick inside the dwell does not walk.
    const again = (await f.pipeline.backfillTick()).results.find((r) => r.kind === 'ai.summarize')!;
    expect(again).toMatchObject({ state: 'done', scanned: 5, queued: 5 });
    expect(queued(f, 'ai.summarize')).toHaveLength(5);
    expect(f.pipeline.status().kinds.find((k) => k.kind === 'ai.summarize')!.backfill).toMatchObject({ state: 'done', scanned: 5 });
  });

  it('skips a kind whose task is off or whose engine is missing, and queues nothing for it', async () => {
    const f = start();
    f.note(['text']);
    const { results } = await f.pipeline.backfillTick();
    expect(results.find((r) => r.kind === 'ai.embed')).toMatchObject({ state: 'skipped', reason: 'task-disabled' });
    expect(results.find((r) => r.kind === 'ai.organize')).toMatchObject({ state: 'skipped', reason: 'task-disabled' });
    f.ai.settings.update({ tasks: { organization: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, f.OWNER);
    expect((await f.pipeline.backfillTick()).results.find((r) => r.kind === 'ai.organize')).toMatchObject({ state: 'skipped', reason: 'engine-missing' });
    expect(f.jobs('ai.organize')).toEqual([]);
  });

  it('yields while the Hub is busy and while the AI queue is deep, then continues', async () => {
    let busy = true;
    const f = start({ hubBusy: () => busy, limits: { queueCeiling: 2 } });
    for (let i = 0; i < 3; i += 1) f.note([`n${i}`]);
    expect((await f.pipeline.backfillTick()).results.find((r) => r.kind === 'ai.summarize')).toMatchObject({ state: 'yielded', reason: 'hub-busy', scanned: 0 });
    expect(f.jobs('ai.summarize')).toEqual([]);
    busy = false;
    const tick = (await f.pipeline.backfillTick()).results.find((r) => r.kind === 'ai.summarize')!;
    expect(f.jobs('ai.summarize').length).toBeGreaterThan(0);
    expect(['yielded', 'done']).toContain(tick.state);
    expect(f.jobs('ai.summarize').length).toBeLessThanOrEqual(3);
  });

  it('the default busy signal reads other work in the queue: two running jobs, or a deep queue, and AI jobs never count', () => {
    const f = start();
    const plain = createAiPipeline({ ctx: f.ctx, ai: f.ai, audit: f.audit, enqueue: (i) => f.queue.enqueue(i), cancelQueued: (k, o) => f.queue.cancelQueued(k, o) });
    expect(plain.status().hubBusy).toBe(false);
    f.pipeline.enqueueItem('ai.summarize', f.note(['x']));
    f.queue.claim('w1', { kinds: ['ai.summarize'] });
    expect(plain.status().hubBusy).toBe(false); // AI work running does not make the Hub busy
    f.queue.enqueue({ kind: 'noop.echo' });
    f.queue.enqueue({ kind: 'noop.echo' });
    f.queue.claim('w2', { kinds: ['noop.echo'] });
    expect(plain.status().hubBusy).toBe(false);
    f.queue.claim('w3', { kinds: ['noop.echo'] });
    expect(plain.status().hubBusy).toBe(true);
  });
});

describe('the sweep', () => {
  it('removes artifacts, passages and blob references of a trashed item and cancels queued work of a disabled task', async () => {
    const f = start();
    const keep = f.note(['keep me']);
    const gone = f.note(['trash me']);
    for (const id of [keep, gone]) {
      f.pipeline.enqueueTarget('ai.summarize', { itemId: id, contentHash: (await import('./source.js')).contentHashOfItem(f.db, id) });
      const job = f.queue.claim('w', { kinds: ['ai.summarize'] })!;
      await f.pipeline.runJob('ai.summarize', job.payload, 1, new AbortController().signal);
      f.queue.complete(job.id, 'w');
    }
    expect(f.rows('SELECT id FROM derived_artifacts')).toHaveLength(2);
    f.items.trash(gone, f.OWNER);
    expect(f.pipeline.sweep()).toEqual({ removed: 1, cancelled: 0 });
    expect(f.rows('SELECT item_id FROM derived_artifacts')).toEqual([{ item_id: keep }]);
    expect(f.rows("SELECT item_id FROM doc_blocks WHERE kind = 'summary'")).toEqual([{ item_id: keep }]);
    expect(f.rows("SELECT owner_id FROM blob_refs WHERE owner_kind = 'derived-artifact'")).toHaveLength(1);
    // Queued work of a task that was switched off is cancelled.
    f.setText(keep, ['keep me, edited']);
    f.pipeline.enqueueTarget('ai.summarize', { itemId: keep, contentHash: (await import('./source.js')).contentHashOfItem(f.db, keep) });
    f.ai.settings.update({ tasks: { summaries: { enabled: false } } }, f.OWNER);
    expect(f.pipeline.sweep()).toEqual({ removed: 0, cancelled: 1 });
    expect(queued(f, 'ai.summarize')).toEqual([]);
  });
});

describe('the cancel and the alarm', () => {
  it('cancels the queued jobs of one kind only, with an audit row', () => {
    const f = start({ tasks: ['summaries', 'embeddings'] });
    f.pipeline.registerAiProcessor(engine('ai.embed', 'embed.test'));
    const a = f.note(['a']);
    const b = f.note(['b']);
    f.pipeline.enqueueItem('ai.summarize', a);
    f.pipeline.enqueueItem('ai.summarize', b);
    f.pipeline.enqueueItem('ai.embed', a);
    expect(f.pipeline.cancelKind('ai.summarize', f.OWNER)).toEqual({ cancelled: 2 });
    expect(queued(f, 'ai.summarize')).toEqual([]);
    expect(queued(f, 'ai.embed')).toHaveLength(1);
    expect(f.audit.rows.at(-1)).toMatchObject({ event: 'savesphere.settings-changed', detail: { setting: 'ai', changed: 'queue-cancel', kind: 'ai.summarize', cancelled: 2 } });
  });

  it('raises ONE Hub notification per day at the threshold, deduplicated by its source key, and shows it in the status', () => {
    const f = start({ limits: { alarmThreshold: 3 } });
    const sent: Array<{ sourceKey: string; kind: string }> = [];
    f.pipeline.bindNotifier((n) => { sent.push({ sourceKey: n.sourceKey, kind: n.kind }); });
    for (let i = 0; i < 4; i += 1) f.pipeline.enqueueItem('ai.summarize', f.note([`n${i}`]));
    expect(f.pipeline.checkAlarm()).toBe(true);
    expect(f.pipeline.status().alarm).toEqual({ threshold: 3, active: true });
    expect(sent.length).toBeGreaterThan(0);
    expect(new Set(sent.map((s) => s.sourceKey))).toEqual(new Set(['ai-backlog:2026-12-17']));
    expect(sent[0]!.kind).toBe('ai-backlog');
  });
});

describe('the triggers', () => {
  const setup = () => {
    const f = start({ tasks: ['summaries', 'embeddings', 'organization', 'transcription'] });
    f.pipeline.registerAiProcessor(engine('ai.embed', 'embed.test'));
    f.pipeline.registerAiProcessor(engine('ai.organize', 'organize.test'));
    f.pipeline.registerAiProcessor(engine('ai.transcribe', 'transcribe.test'));
    const triggers = createAiTriggers({ pipeline: f.pipeline, db: f.db, now: f.now });
    return { f, triggers };
  };

  it('debounces content writes for 60 s coalesced per item: a burst is one embed job, 60 s after the last write', () => {
    const { f, triggers } = setup();
    const a = f.note(['one']);
    const b = f.note(['other']);
    const t0 = f.now();
    triggers.onContentWritten(a);
    f.advance(20_000);
    triggers.onContentWritten(a);
    f.advance(20_000);
    f.setText(a, ['one two']);
    triggers.onContentWritten(a);
    triggers.onContentWritten(b);
    const jobs = queued(f, 'ai.embed');
    expect(jobs).toHaveLength(2); // one per item, not one per write
    const forA = jobs.find((j) => JSON.parse(j.payload_json).itemId === a)!;
    expect(forA.run_after).toBe(t0 + 40_000 + 60_000);
    expect(f.queue.claim('w', { kinds: ['ai.embed'] })).toBeUndefined(); // nothing is due yet
    f.advance(60_001);
    expect(f.queue.claim('w', { kinds: ['ai.embed'] })).toBeDefined();
  });

  it('a capture queues organization, and transcription for an audio or video attachment', async () => {
    const { f, triggers } = setup();
    const id = f.note(['captured text']);
    triggers.onCaptured([id]);
    expect(queued(f, 'ai.organize')).toHaveLength(1);
    expect(queued(f, 'ai.transcribe')).toEqual([]); // no recording on it
    const upload = await f.upload(new Uint8Array([1, 2, 3, 4]), { name: 'memo.m4a', mime: 'audio/mp4' });
    const attached = f.attachments.add(id, { uploadId: upload }, f.OWNER, { kind: 'owner', id: 'owner-1' });
    triggers.onAttachmentStored(id, attached.id);
    expect(queued(f, 'ai.transcribe')).toHaveLength(1);
    expect(JSON.parse(queued(f, 'ai.transcribe')[0]!.payload_json)).toMatchObject({ itemId: id, attachmentId: attached.id });
    triggers.onCaptured([id]);
    expect(queued(f, 'ai.transcribe')).toHaveLength(1); // idempotent
  });

  it('queues nothing for a disabled task, a vault id or a trashed item, and a stub engine queues nothing', () => {
    const { f, triggers } = setup();
    const id = f.note(['text']);
    f.ai.settings.update({ tasks: { embeddings: { enabled: false } } }, f.OWNER);
    triggers.onContentWritten(id);
    expect(f.jobs('ai.embed')).toEqual([]);
    f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('v1', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    f.ai.settings.update({ tasks: { embeddings: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, f.OWNER);
    triggers.onContentWritten('v1');
    triggers.onCaptured(['v1']);
    expect(f.jobs()).toEqual([]);
    f.items.trash(id, f.OWNER);
    triggers.onContentWritten(id);
    expect(f.jobs()).toEqual([]);
    const stubbed = start({ tasks: ['embeddings'] });
    createAiTriggers({ pipeline: stubbed.pipeline, db: stubbed.db, now: stubbed.now }).onContentWritten(stubbed.note(['t']));
    expect(stubbed.jobs()).toEqual([]);
  });

  it('a trigger never throws into the write that fired it', () => {
    const { f } = setup();
    const broken = createAiTriggers({ pipeline: { ...f.pipeline, supersedePending: () => { throw new Error('boom'); } }, db: f.db, now: f.now });
    expect(() => { broken.onContentWritten(f.note(['x'])); }).not.toThrow();
  });
});

describe('the maintenance timer', () => {
  it('runs the sweep and a backfill step on its interval and reports a failure without stopping', async () => {
    const calls: string[] = [];
    const errors: unknown[] = [];
    const stop = startAiMaintenance({ sweep: () => { calls.push('sweep'); return { removed: 0, cancelled: 0 }; }, backfillTick: () => { calls.push('backfill'); return Promise.reject(new Error('x')); } }, { initialDelayMs: 1, intervalMs: 5, onError: (e) => errors.push(e) });
    await new Promise((resolve) => setTimeout(resolve, 60));
    stop();
    expect(calls.slice(0, 2)).toEqual(['sweep', 'backfill']);
    expect(errors.length).toBeGreaterThan(0);
  });
});
