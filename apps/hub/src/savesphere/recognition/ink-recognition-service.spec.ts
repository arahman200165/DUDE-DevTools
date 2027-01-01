import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { HUB_AUDIT_EVENTS, HUB_JOB_IDS } from '@dude-devtools/contracts/hub';
import { currentStrokeHash, isRecordStale, readRecord, staleContainers, writeRecord } from '@dude-devtools/savesphere-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import { sanitizeDetail } from '../../security/audit.js';
import { PermanentJobError } from '../../queue/job-error.js';
import { JOB_KINDS } from '../../queue/job-kinds.js';
import type { DocAppliedEvent } from '../docs/doc-store.js';
import { blocksOf, replica } from '../docs/doc-test-helpers.js';
import { createInkEngineRegistry } from './engine.js';
import { fakeEngine, openRecognitionFixture, penStroke } from './recognition-fixture.js';
import type { RecognitionFixture } from './recognition-fixture.js';
import {
  HUB_RECOGNITION_ORIGIN, INK_RECOGNIZE_KIND, RECOGNITION_FULL_RESCAN_MS, RECOGNITION_STALE_AFTER_MS, RECOGNITION_SWEEP_MAX_DOCS, RECOGNITION_SWEEP_MAX_JOBS, RECOGNITION_SWEEP_META_KEY, inkRecognizeKey, parseInkRecognizePayload,
} from './ink-recognition-service.js';

const fixtures: RecognitionFixture[] = [];
const open = (options: Parameters<typeof openRecognitionFixture>[0] = {}): RecognitionFixture => {
  const fx = openRecognitionFixture(options);
  fixtures.push(fx);
  return fx;
};
afterEach(() => { vi.useRealTimers(); for (const fx of fixtures.splice(0)) fx.close(); });

const signal = (): AbortSignal => new AbortController().signal;
const docOf = (fx: RecognitionFixture, id: string): Y.Doc => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fx.f.store.getState(id).state);
  return doc;
};
const recordOf = (fx: RecognitionFixture, id: string, blockId = 'ink1'): ReturnType<typeof readRecord> => {
  const doc = docOf(fx, id);
  try { return readRecord(doc, blockId); } finally { doc.destroy(); }
};
const seqOf = (fx: RecognitionFixture, id: string): number => fx.f.store.getState(id).seq;
const outcomeOf = (result: { data?: Record<string, unknown> }): unknown => result.data?.['outcome'];

describe('registration: the queue kind, the job id and the audit event', () => {
  it('appends ink.recognize to the closed kinds, the sweep to the job list and ink-recognized to the audit events', () => {
    expect(JOB_KINDS).toContain('ink.recognize');
    expect(JOB_KINDS.indexOf('ink.recognize')).toBeGreaterThan(JOB_KINDS.indexOf('import.resolve-links'));
    expect(INK_RECOGNIZE_KIND).toBe('ink.recognize');
    expect(HUB_JOB_IDS.slice(-3)).toEqual(['savesphere-recognition-sweep', 'savesphere-recognition-backfill', 'tunnel']); // 32-SS6, Milestone 1093 appended `tunnel`
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.ink-recognized');
  });

  it('validates the payload strictly and builds the dedupe key from item, block and stroke hash', () => {
    const good = { itemId: 'item1', docId: 'note-body:item1', blockId: 'ink1', strokeHash: 'a'.repeat(16) };
    expect(parseInkRecognizePayload(good)).toEqual(good);
    expect(inkRecognizeKey(good)).toBe(`ink.recognize:item1:ink1:${'a'.repeat(16)}`);
    for (const bad of [null, [], 'x', {}, { ...good, strokeHash: 'xyz' }, { ...good, blockId: 'has space' }, { ...good, itemId: '' }, { ...good, docId: 'd'.repeat(161) }]) {
      expect(() => parseInkRecognizePayload(bad), JSON.stringify(bad)).toThrow(PermanentJobError);
    }
  });
});

describe('the recognition sweep', () => {
  it('queues a missing record only after its document has been quiet for ten minutes, and skips fresh records, plain notes and vault ids', async () => {
    const fx = open({ engines: [fakeEngine()] });
    const missing = fx.inkNote('missing');
    // A device that recognized in time: its record covers the strokes.
    const fresh = fx.inkNote('fresh');
    expect(writeRecord(fresh.client.doc, 'ink1', { lines: [{ text: 'device text', strokeIds: ['s1'] }], engine: 'mlkit-digital-ink', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(fresh.client.doc, 'ink1'), recognizedAt: fx.f.clock.t, source: 'device' })).toBe('written');
    fx.push('fresh', fresh.client);
    // No ink at all.
    fx.f.note('plain');
    fx.f.store.applyUpdate('plain', Y.encodeStateAsUpdate(replica().doc), 'device-a');
    // A note whose id is ALSO a vault id: never queued.
    fx.inkNote('vaulty');
    fx.f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('vaulty', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();

    // Nothing is old enough yet.
    expect(await fx.service.sweep()).toMatchObject({ state: 'scanned', documents: 0, queued: 0 });
    fx.minutes(11);
    // One more edit makes this note young again.
    const young = fx.inkNote('young');
    const result = await fx.service.sweep();
    expect(result).toMatchObject({ state: 'scanned', queued: 1, containers: 1 });
    expect(fx.jobs()).toEqual([{ kind: 'ink.recognize', state: 'queued', payload: fx.payloadOf('missing', 'ink1'), key: inkRecognizeKey(fx.payloadOf('missing', 'ink1')) }]);
    // Ten quiet minutes later the young note qualifies; the earlier ones are not scanned again (the cursor moved on).
    fx.minutes(11);
    expect(await fx.service.sweep()).toMatchObject({ queued: 1, documents: 1 });
    expect(fx.jobs().map((j) => j.payload.itemId)).toEqual(['missing', young.id]);
  });

  it('queues a stale record (strokes changed after it) and leaves a record younger than ten minutes alone', async () => {
    const fx = open({ engines: [fakeEngine()] });
    const note = fx.inkNote('n1');
    const hashBefore = currentStrokeHash(note.client.doc, 'ink1');
    writeRecord(note.client.doc, 'ink1', { lines: [{ text: 'old text', strokeIds: ['s1'] }], engine: 'mlkit-digital-ink', engineVersion: '1', language: 'en', strokeHash: hashBefore, recognizedAt: fx.f.clock.t, source: 'device' });
    new InkStore(note.client.doc, { container: 'ink:ink1' }).add(penStroke('s3', 9, 80));
    fx.push('n1', note.client);
    expect(staleContainers(note.client.doc)).toHaveLength(1);
    // The document is old enough, but the record was written a minute ago: the device is still working on it.
    fx.minutes(10);
    fx.f.clock.t += 0;
    const recent = fx.f.clock.t - 60_000;
    writeRecord(note.client.doc, 'ink1', { lines: [{ text: 'old text', strokeIds: ['s1'] }], engine: 'mlkit-digital-ink', engineVersion: '1', language: 'en', strokeHash: hashBefore, recognizedAt: recent, source: 'device' });
    fx.push('n1', note.client);
    fx.minutes(10);
    // Both edits are now older than ten minutes but the record's own time is what counts: it is 11 minutes old here, so it is queued.
    expect(await fx.service.sweep()).toMatchObject({ queued: 1 });
    expect(fx.jobs()[0]?.payload).toEqual(fx.payloadOf('n1', 'ink1'));
  });

  it('does not queue a stale record that is itself younger than ten minutes', async () => {
    const fx = open({ engines: [fakeEngine()] });
    const note = fx.inkNote('n1');
    fx.minutes(30);
    // The record's clock (a device running two minutes ahead of the Hub) says it was written two minutes after the push, so when the document has been quiet for ten minutes the record is only
    // eight minutes old: the record's age wins and nothing is queued.
    writeRecord(note.client.doc, 'ink1', { lines: [{ text: 'x', strokeIds: [] }], engine: 'e', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(note.client.doc, 'ink1'), recognizedAt: fx.f.clock.t + 2 * 60_000, source: 'device' });
    new InkStore(note.client.doc, { container: 'ink:ink1' }).add(penStroke('s3', 9, 80));
    fx.push('n1', note.client);
    fx.minutes(RECOGNITION_STALE_AFTER_MS / 60_000);
    expect(await fx.service.sweep()).toMatchObject({ queued: 0, documents: 1 });
  });

  it('ignores a container that has no strokes and a document with an image or ink block but no strokes map', async () => {
    const fx = open({ engines: [fakeEngine()] });
    fx.inkNote('empty', [{ blockId: 'ink1', strokeIds: [] }]);
    fx.minutes(11);
    expect(await fx.service.sweep()).toMatchObject({ queued: 0 });
  });

  it('is bounded per run and resumes from its cursor', async () => {
    const fx = open({ engines: [fakeEngine()], service: { sweepLimits: { maxJobs: 2, maxDocuments: 50 } } });
    for (const id of ['d1', 'd2', 'd3', 'd4', 'd5']) { fx.inkNote(id); fx.minutes(1); }
    fx.minutes(11);
    const first = await fx.service.sweep();
    expect(first).toMatchObject({ queued: 2, documents: 2, complete: false });
    const second = await fx.service.sweep();
    expect(second).toMatchObject({ queued: 2, complete: false });
    const third = await fx.service.sweep();
    expect(third).toMatchObject({ queued: 1, complete: true });
    expect(fx.jobs().map((j) => j.payload.itemId)).toEqual(['d1', 'd2', 'd3', 'd4', 'd5']);
    expect(await fx.service.sweep()).toMatchObject({ queued: 0, documents: 0, complete: true });
  });

  it('bounds the documents decoded per run as well', async () => {
    const fx = open({ engines: [fakeEngine()], service: { sweepLimits: { maxJobs: 50, maxDocuments: 3 } } });
    for (const id of ['d1', 'd2', 'd3', 'd4']) { fx.inkNote(id); fx.minutes(1); }
    fx.minutes(11);
    expect(await fx.service.sweep()).toMatchObject({ documents: 3, queued: 3, complete: false });
    expect(await fx.service.sweep()).toMatchObject({ documents: 1, queued: 1, complete: true });
    expect(RECOGNITION_SWEEP_MAX_JOBS).toBe(50);
    expect(RECOGNITION_SWEEP_MAX_DOCS).toBeGreaterThanOrEqual(RECOGNITION_SWEEP_MAX_JOBS);
  });

  it('never queues the same strokes twice while a job is active, and queues them again after a finished pass if the job ended without a record', async () => {
    const fx = open({ engines: [fakeEngine()] });
    fx.inkNote('n1');
    fx.minutes(11);
    expect(await fx.service.sweep()).toMatchObject({ queued: 1, complete: true });
    // Lose the cursor: a full rescan finds the same container, and the active job dedupes it.
    fx.f.db.prepare('DELETE FROM meta WHERE key = ?').run(RECOGNITION_SWEEP_META_KEY);
    expect(await fx.service.sweep()).toMatchObject({ documents: 1, containers: 1, queued: 0 });
    expect(fx.jobs()).toHaveLength(1);
    // The job ends (dead, lost, superseded: it wrote nothing); a day later the next full pass queues it again.
    const claimed = fx.queue.claim('worker');
    expect(claimed?.kind).toBe('ink.recognize');
    fx.queue.complete(claimed!.id, 'worker', { summary: 'gave up' });
    fx.minutes(60);
    expect(await fx.service.sweep()).toMatchObject({ queued: 0, documents: 0 });
    fx.f.clock.t += RECOGNITION_FULL_RESCAN_MS;
    expect(await fx.service.sweep()).toMatchObject({ queued: 1, documents: 1 });
  });

  it('with no engine scans nothing, records the state once and starts from the beginning when the first engine appears', async () => {
    const fx = open();
    fx.inkNote('n1');
    fx.minutes(11);
    expect(await fx.service.sweep()).toEqual({ state: 'no-engine', documents: 0, containers: 0, queued: 0, engineChanged: false, complete: false });
    const stateAfterFirst = fx.f.db.prepare('SELECT value FROM meta WHERE key = ?').get(RECOGNITION_SWEEP_META_KEY) as { value: string };
    expect(JSON.parse(stateAfterFirst.value)).toMatchObject({ v: 1, engines: '', cursorAt: '', cursorId: '' });
    fx.minutes(30);
    // Many more runs change nothing: no loop, no rewrite.
    for (let i = 0; i < 3; i += 1) expect(await fx.service.sweep()).toMatchObject({ state: 'no-engine', engineChanged: false });
    expect((fx.f.db.prepare('SELECT value FROM meta WHERE key = ?').get(RECOGNITION_SWEEP_META_KEY) as { value: string }).value).toBe(stateAfterFirst.value);
    expect(fx.jobs()).toEqual([]);

    fx.engines.register(fakeEngine({ id: 'tesseract', version: '7.0.0' }));
    expect(await fx.service.sweep()).toMatchObject({ state: 'scanned', engineChanged: true, documents: 1, queued: 1 });
    // A new engine version is a registry change too: the pass restarts (the job is still active, so nothing new is queued).
    fx.engines.register(fakeEngine({ id: 'tesseract', version: '7.1.0' }));
    expect(await fx.service.sweep()).toMatchObject({ engineChanged: true, documents: 1, queued: 0 });
    // The engine going away is recorded once as well.
    fx.engines.unregister('tesseract');
    expect(await fx.service.sweep()).toMatchObject({ state: 'no-engine', engineChanged: true });
    expect(await fx.service.sweep()).toMatchObject({ state: 'no-engine', engineChanged: false });
  });

  it('without a queue to add to it queues nothing', async () => {
    const fx = open({ engines: [fakeEngine()], service: { enqueue: undefined } });
    fx.inkNote('n1');
    fx.minutes(11);
    expect(await fx.service.sweep()).toMatchObject({ queued: 0, documents: 0 });
  });
});

describe('the ink.recognize job', () => {
  it('writes the record as one Hub update (origin hub-repair, no device) with the engine provenance, audits it and indexes the passage', async () => {
    const fx = open({ engines: [fakeEngine({ id: 'tesseract', version: '7.0.0' })] });
    const note = fx.inkNote('n1');
    const applied: DocAppliedEvent[] = [];
    fx.f.store.onApplied((event) => { applied.push(event); });
    const before = seqOf(fx, 'n1');
    fx.minutes(20);

    const result = await fx.service.run(fx.payloadOf('n1', 'ink1'), 1, signal());
    expect(outcomeOf(result)).toBe('written');
    expect(result.summary).toBe('Recognized 1 line of handwriting.');
    expect(seqOf(fx, 'n1')).toBe(before + 1);
    const row = fx.f.db.prepare('SELECT origin, device_id FROM doc_updates WHERE doc_id = ? AND seq = ?').get('note-body:n1', before + 1);
    expect(row).toEqual({ origin: 'hub-repair', device_id: null });
    expect(applied).toEqual([expect.objectContaining({ itemId: 'n1', origin: 'hub-repair', deviceId: null, seq: before + 1 })]);
    expect(fx.f.db.prepare("SELECT COUNT(*) AS n FROM doc_updates WHERE doc_id = 'note-body:n1' AND origin = 'hub-repair'").get()).toEqual({ n: 1 });

    const record = recordOf(fx, 'n1');
    expect(record).toMatchObject({ engine: 'tesseract', engineVersion: '7.0.0', language: 'en', source: 'hub', confidence: 0.8, recognizedAt: fx.f.clock.t, lines: [{ text: 'hello world', strokeIds: ['s1'] }] });
    expect(record?.strokeHash).toBe(currentStrokeHash(note.client.doc, 'ink1'));

    // Identifiers and counts only, and the audit sanitizer accepts exactly this detail.
    expect(fx.audits).toEqual([{ event: 'savesphere.ink-recognized', outcome: 'success', actorKind: 'system', now: fx.f.clock.t, detail: { itemId: 'n1', blockId: 'ink1', engine: 'tesseract', lines: 1, source: 'hub' } }]);
    expect(() => sanitizeDetail(fx.audits[0]!.detail)).not.toThrow();
    expect(JSON.stringify(fx.audits)).not.toContain('hello world');

    // The materializer indexes the recognized text as an ink passage (Part A).
    fx.f.scheduler.advance(60_000);
    expect(blocksOf(fx.f.db, 'n1').filter((b) => b.kind === 'ink').map((b) => b.text)).toEqual(['hello world']);

    // Re-running the same job is superseded by itself: the record already covers the strokes? No: the strokes are unchanged, so it simply writes an identical record again.
    expect(fx.audits).toHaveLength(1);
  });

  it('a second sweep after the record exists queues nothing: the container is fresh', async () => {
    const fx = open({ engines: [fakeEngine()] });
    fx.inkNote('n1');
    fx.minutes(11);
    await fx.service.sweep();
    await fx.service.run(fx.payloadOf('n1', 'ink1'), 1, signal());
    fx.f.db.prepare('DELETE FROM meta WHERE key = ?').run(RECOGNITION_SWEEP_META_KEY);
    fx.minutes(30);
    expect(await fx.service.sweep()).toMatchObject({ documents: 1, containers: 0, queued: 0 });
  });

  it('is superseded, writing nothing, when the strokes changed after the job was queued', async () => {
    const fx = open({ engines: [fakeEngine()] });
    const note = fx.inkNote('n1');
    const payload = fx.payloadOf('n1', 'ink1');
    new InkStore(note.client.doc, { container: 'ink:ink1' }).add(penStroke('s3', 9, 80));
    fx.push('n1', note.client);
    const seq = seqOf(fx, 'n1');
    const result = await fx.service.run(payload, 1, signal());
    expect(outcomeOf(result)).toBe('superseded');
    expect(seqOf(fx, 'n1')).toBe(seq);
    expect(recordOf(fx, 'n1')).toBeUndefined();
    expect(fx.audits).toEqual([]);
  });

  it('is superseded when strokes arrive while the engine runs: the text is never applied over newer strokes', async () => {
    const note = { client: undefined as unknown };
    let fx!: RecognitionFixture;
    let seenStrokes = 0;
    const engine = fakeEngine({
      recognize: async (set) => {
        seenStrokes = set.strokes.length;
        const client = (note.client as ReturnType<RecognitionFixture['inkNote']>['client']);
        new InkStore(client.doc, { container: 'ink:ink1' }).add(penStroke('s3', 9, 80));
        fx.push('n1', client);
        return { lines: [{ text: 'stale words', strokeIds: ['s1'] }] };
      },
    });
    fx = open({ engines: [engine] });
    note.client = fx.inkNote('n1').client;
    const result = await fx.service.run(fx.payloadOf('n1', 'ink1'), 1, signal());
    expect(seenStrokes).toBe(2);
    expect(outcomeOf(result)).toBe('superseded');
    expect(recordOf(fx, 'n1')).toBeUndefined();
    expect(fx.f.db.prepare("SELECT COUNT(*) AS n FROM doc_updates WHERE origin = 'hub-repair'").get()).toEqual({ n: 0 });
    expect(fx.audits).toEqual([]);
  });

  it('completes as no-engine when none is available: not an error, not retried, the record untouched', async () => {
    const fx = open();
    fx.inkNote('n1');
    const seq = seqOf(fx, 'n1');
    const { id } = fx.queue.enqueue({ kind: 'ink.recognize', payload: fx.payloadOf('n1', 'ink1'), maxAttempts: 3 });
    const claimed = fx.queue.claim('w');
    expect(claimed?.id).toBe(id);
    const result = await fx.service.run(claimed!.payload, claimed!.attempt, signal());
    expect(outcomeOf(result)).toBe('no-engine');
    expect(fx.queue.complete(id, 'w', result)).toBe(true);
    expect(fx.f.db.prepare('SELECT state, attempts FROM jobs WHERE id = ?').get(id)).toEqual({ state: 'succeeded', attempts: 1 });
    expect(seqOf(fx, 'n1')).toBe(seq);
    expect(recordOf(fx, 'n1')).toBeUndefined();
    expect(fx.audits).toEqual([]);
  });

  it('skips a vault item always, before it looks at a document or calls an engine', async () => {
    const recognize = vi.fn(async () => ({ lines: [{ text: 'secret' }] }));
    const fx = open({ engines: [fakeEngine({ recognize })] });
    fx.inkNote('vaulty');
    fx.f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('vaulty', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    const seq = seqOf(fx, 'vaulty');
    const result = await fx.service.run(fx.payloadOf('vaulty', 'ink1'), 1, signal());
    expect(outcomeOf(result)).toBe('vault-skipped');
    expect(recognize).not.toHaveBeenCalled();
    expect(seqOf(fx, 'vaulty')).toBe(seq);
    expect(fx.audits).toEqual([]);
    // A vault item id that has no document at all is skipped the same way.
    expect(outcomeOf(await fx.service.run({ itemId: 'vaulty', docId: 'note-body:vaulty', blockId: 'other', strokeHash: 'a'.repeat(16) }, 1, signal()))).toBe('vault-skipped');
  });

  it('reports container-gone for a deleted block, a missing document and a block that never existed', async () => {
    const fx = open({ engines: [fakeEngine()] });
    const note = fx.inkNote('n1');
    const payload = fx.payloadOf('n1', 'ink1');
    note.client.edit((frag) => { frag.delete(0, frag.length); });
    fx.push('n1', note.client);
    expect(outcomeOf(await fx.service.run(payload, 1, signal()))).toBe('container-gone');
    expect(outcomeOf(await fx.service.run({ ...payload, blockId: 'nope' }, 1, signal()))).toBe('container-gone');
    expect(outcomeOf(await fx.service.run({ ...payload, itemId: 'missing', docId: 'note-body:missing' }, 1, signal()))).toBe('container-gone');
    expect(recordOf(fx, 'n1')).toBeUndefined();
  });

  it('the block is deleted while the engine runs: container-gone, nothing written', async () => {
    let fx!: RecognitionFixture;
    let client!: ReturnType<RecognitionFixture['inkNote']>['client'];
    fx = open({
      engines: [fakeEngine({
        recognize: async () => { client.edit((frag) => { frag.delete(0, frag.length); }); fx.push('n1', client); return { lines: [{ text: 'late' }] }; },
      })],
    });
    client = fx.inkNote('n1').client;
    expect(outcomeOf(await fx.service.run(fx.payloadOf('n1', 'ink1'), 1, signal()))).toBe('container-gone');
    expect(fx.f.db.prepare("SELECT COUNT(*) AS n FROM doc_updates WHERE origin = 'hub-repair'").get()).toEqual({ n: 0 });
  });

  it('times out an engine that never answers (wall clock) with a retryable error and writes nothing', async () => {
    const fx = open({ engines: [fakeEngine({ recognize: () => new Promise(() => undefined) })], service: { engineTimeoutMs: 30 } });
    fx.inkNote('n1');
    const seq = seqOf(fx, 'n1');
    await expect(fx.service.run(fx.payloadOf('n1', 'ink1'), 1, signal())).rejects.toMatchObject({ name: 'EngineTimeoutError' });
    expect(seqOf(fx, 'n1')).toBe(seq);
    expect(fx.audits).toEqual([]);
  });

  it('stops when the queue aborts the attempt (shutdown or lost lease)', async () => {
    const fx = open({ engines: [fakeEngine({ recognize: (_set, sig) => new Promise((_resolve, reject) => { sig.addEventListener('abort', () => reject(new Error('aborted'))); }) })] });
    fx.inkNote('n1');
    const controller = new AbortController();
    const running = fx.service.run(fx.payloadOf('n1', 'ink1'), 1, controller.signal);
    controller.abort();
    await expect(running).rejects.toThrow(/cancelled|aborted/);
    expect(recordOf(fx, 'n1')).toBeUndefined();
  });

  it('a failing engine is a retryable failure and an invalid engine identity is permanent', async () => {
    const failing = open({ engines: [fakeEngine({ recognize: async () => { throw new Error('helper crashed'); } })] });
    failing.inkNote('n1');
    await expect(failing.service.run(failing.payloadOf('n1', 'ink1'), 1, signal())).rejects.toThrow('helper crashed');
    const bad = open({ engines: [fakeEngine({ id: 'x'.repeat(65) })] });
    bad.inkNote('n1');
    await expect(bad.service.run(bad.payloadOf('n1', 'ink1'), 1, signal())).rejects.toBeInstanceOf(PermanentJobError);
  });

  it('cleans what the engine returns: bounded text, unknown stroke ids dropped, an empty read is a valid empty record', async () => {
    const fx = open({ engines: [fakeEngine({ recognize: async () => ({ lines: [{ text: '  tidy\u0000  up  ', strokeIds: ['s1', 'ghost'] }, { text: '   ' }], confidence: 7 }) })] });
    fx.inkNote('n1');
    await fx.service.run(fx.payloadOf('n1', 'ink1'), 1, signal());
    expect(recordOf(fx, 'n1')).toMatchObject({ lines: [{ text: 'tidy up', strokeIds: ['s1'] }], confidence: 1 });
    const empty = open({ engines: [fakeEngine({ recognize: async () => ({ lines: [] }) })] });
    empty.inkNote('n1');
    expect(outcomeOf(await empty.service.run(empty.payloadOf('n1', 'ink1'), 1, signal()))).toBe('written');
    expect(recordOf(empty, 'n1')).toMatchObject({ lines: [], source: 'hub' });
  });

  it('refuses a record that would break a PD-161 ceiling and leaves the document as it was', async () => {
    // A Yjs state holds the writer's random client ID as a variable-length integer (1 to 5 bytes, a few times over), so two independently built copies of the same note differ by a handful of bytes (167 against 171 was the
    // flake). The ceiling is therefore the measured size plus a slack that covers every possible client ID and is far smaller than the record (about a hundred bytes), and the document is compared with ITSELF, never
    // with the other fixture's size.
    const SLACK = 24;
    const measure = open();
    const measured = (() => { measure.inkNote('n1'); return measure.f.store.getState('n1').bytes; })();
    const tight = open({ engines: [fakeEngine()], docLimits: { stateBytes: measured + SLACK } });
    tight.inkNote('n1');
    const noteBytes = tight.f.store.getState('n1').bytes;
    expect(Math.abs(noteBytes - measured), 'two builds of the note differ only by their client IDs').toBeLessThanOrEqual(SLACK);
    const seq = seqOf(tight, 'n1');
    expect(outcomeOf(await tight.service.run(tight.payloadOf('n1', 'ink1'), 1, signal()))).toBe('too-large');
    expect(seqOf(tight, 'n1')).toBe(seq);
    expect(recordOf(tight, 'n1')).toBeUndefined();
    expect(tight.audits).toEqual([]);
    expect(tight.f.audits.map((a) => a.event)).toContain('savesphere.doc-refused');
    // The cached document was dropped with the refusal: a later read is the stored state.
    expect(tight.f.store.getState('n1').bytes).toBe(noteBytes);
  });

  it('a container with no strokes now is reported empty and never reaches an engine', async () => {
    const recognize = vi.fn(async () => ({ lines: [{ text: 'x' }] }));
    const fx = open({ engines: [fakeEngine({ recognize })] });
    const note = fx.inkNote('n1');
    const payload = fx.payloadOf('n1', 'ink1');
    const strokes = note.client.doc.getMap<Y.Map<unknown>>('ink:ink1');
    note.client.doc.transact(() => { for (const key of [...strokes.keys()]) strokes.delete(key); });
    fx.push('n1', note.client);
    // The hash changed with the erase, so the job is superseded before the empty check: either way no engine runs.
    expect(['superseded', 'empty']).toContain(outcomeOf(await fx.service.run(payload, 1, signal())));
    expect(outcomeOf(await fx.service.run({ ...payload, strokeHash: currentStrokeHash(docOf(fx, 'n1'), 'ink1') }, 1, signal()))).toBe('empty');
    expect(recognize).not.toHaveBeenCalled();
  });
});

describe('the Hub update merges with a concurrent client edit', () => {
  it('two replicas converge: the record is kept, the newer stroke is kept, and the record is stale for the merged strokes', async () => {
    const fx = open({ engines: [fakeEngine()] });
    const note = fx.inkNote('n1');
    // A second device synced with the first state.
    const other = replica(Y.encodeStateAsUpdate(note.client.doc));
    // The Hub recognizes (strokes s1, s2) while the other device, offline, draws s3.
    expect(outcomeOf(await fx.service.run(fx.payloadOf('n1', 'ink1'), 1, signal()))).toBe('written');
    new InkStore(other.doc, { container: 'ink:ink1' }).add(penStroke('s3', 9, 80));

    // Offline device reconnects: pushes its update and pulls the Hub's.
    fx.f.store.applyUpdate('n1', Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(note.client.doc)), 'device-b');
    const pulled = fx.f.store.pullUpdates('n1', 0).updates;
    for (const update of pulled) Y.applyUpdate(other.doc, update.update);

    const merged = docOf(fx, 'n1');
    expect(Y.encodeStateVector(merged)).toEqual(Y.encodeStateVector(other.doc));
    expect(JSON.stringify(merged.getMap('inktext:ink1').toJSON())).toBe(JSON.stringify(other.doc.getMap('inktext:ink1').toJSON()));
    expect([...merged.getMap('ink:ink1').keys()].sort()).toEqual(['s1', 's2', 's3']);
    expect(readRecord(merged, 'ink1')?.source).toBe('hub');
    // The record covers the two old strokes only, so the merged container is stale and will be recognized again.
    expect(isRecordStale(merged, 'ink1')).toBe(true);
    expect(isRecordStale(other.doc, 'ink1')).toBe(true);
    // Applying the pulled Hub update on a replica that already has it is a no-op, as for any Yjs update.
    const hubUpdate = pulled.find((u) => u.origin === 'hub-repair')!;
    const before = Y.encodeStateAsUpdate(other.doc);
    Y.applyUpdate(other.doc, hubUpdate.update);
    expect(Y.encodeStateAsUpdate(other.doc)).toEqual(before);
  });

  it('the Hub origin is its own, never the device scheduler origin, so it is not an undo step', () => {
    expect(HUB_RECOGNITION_ORIGIN).not.toBe(undefined);
    const doc = new Y.Doc();
    const undo = new Y.UndoManager(doc.getMap('inktext:x'), { trackedOrigins: new Set([null]) });
    doc.transact(() => { doc.getMap('inktext:x').set('a', 1); }, HUB_RECOGNITION_ORIGIN);
    expect(undo.undoStack).toHaveLength(0);
  });
});

describe('DocStore.hubEdit', () => {
  it('stores nothing when the edit changes nothing, and throws away the edit when it throws', () => {
    const fx = open();
    fx.inkNote('n1');
    const seq = seqOf(fx, 'n1');
    expect(fx.f.store.hubEdit('n1', () => 'noop')).toEqual({ result: 'noop', seq: null });
    expect(seqOf(fx, 'n1')).toBe(seq);
    expect(() => fx.f.store.hubEdit('n1', (doc) => { doc.getMap('scratch').set('k', 'v'); throw new Error('boom'); })).toThrow('boom');
    expect(seqOf(fx, 'n1')).toBe(seq);
    expect(docOf(fx, 'n1').share.has('scratch')).toBe(false);
    expect(fx.f.store.hubEdit('n1', (doc) => { doc.getMap('scratch').set('k', 'v'); return 1; })).toEqual({ result: 1, seq: seq + 1 });
    expect(fx.f.db.prepare('SELECT origin, device_id FROM doc_updates WHERE doc_id = ? AND seq = ?').get('note-body:n1', seq + 1)).toEqual({ origin: 'hub-repair', device_id: null });
  });

  it('refuses a vault or unknown item like any document write', () => {
    const fx = open();
    expect(() => fx.f.store.hubEdit('nobody', () => 1)).toThrow();
  });
});

describe('engine registry wiring', () => {
  it('the default registry of a service is empty, so a fresh Hub recognizes nothing', async () => {
    const fx = open();
    expect(fx.service.engines.list()).toEqual([]);
    expect(await createInkEngineRegistry().select()).toBeUndefined();
  });
});
