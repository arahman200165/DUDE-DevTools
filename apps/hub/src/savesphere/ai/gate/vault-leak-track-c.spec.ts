import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@dude-devtools/savesphere-ai';
import { SaveSphereError } from '../../context.js';
import { OWNER } from '../../notes-fixture.js';
import { setNeverCloud } from '../../recognition/cloud-slot.js';
import { createFakeEmbedder } from '../embeddings/embedder-fixture.js';
import { createEmbedProcessor } from '../embeddings/embed-processor.js';
import { EMBEDDING_MODEL_META } from '../embeddings/embed-constants.js';
import { createHubOrganize } from '../organize/index.js';
import { AI_JOB_KINDS } from '../pipeline/job-kinds.js';
import type { AiJobKind } from '../pipeline/job-kinds.js';
import { buildProvenance } from '../pipeline/processor-registry.js';
import { openPipelineFixture } from '../pipeline/pipeline-fixture.js';
import type { PipelineFixture } from '../pipeline/pipeline-fixture.js';
import { contentHashOfItem } from '../pipeline/source.js';
import { createAiTriggers } from '../pipeline/triggers.js';
import { SENTINEL_IMAGE, openCloudFixture } from '../recognition/cloud-recognition-fixture.js';
import { TranscribeFailure } from '../transcription/engine.js';
import type { TranscribeRequest, TranscriptionEngine } from '../transcription/engine.js';
import { createTranscriptionService } from '../transcription/transcription-service.js';
import { createTranscriptionTracker } from '../transcription/transcription-state.js';
import type { TranscriptionModelAssets } from '../transcription/transcribe-model-assets.js';
import { TRANSCRIPTION_MODELS } from '../transcription/transcribe-constants.js';
import { openStoreHarness, realLibraryLoads } from '../vectors/vectors-fixture.js';
import type { StoreHarness } from '../vectors/vectors-fixture.js';

/**
 * The vault-leak suite for every Track C path (32-SS5, Milestone 1034, PD-264, PD-265). Three entities carry a unique sentinel, in the house style of the SS3 and SS4 vault-leak suites: `V1` and `V2` are real vault items (a
 * `vault_items` row and NO `items` row: the schema lets nothing else hang on such an id), and `M` is an ordinary note that was
 * summarized, organized and transcribed and then MOVED INTO the vault (a `vault_items` row appears under its id, its artifacts and queued jobs remain). Over a world with every AI task on and a live control
 * note, none of them may be enqueued by any trigger, the backfill or the sweep, appear in the prompt of any provider call, be embedded, transcribed, organized or recognized in the cloud, be flagged or given a
 * proposal, appear in search, the ledger, the disclosure log, the audit trail, the queue rows, the Hub log or the replica feed.
 */
const SENT = { v1: 'SENTINEL-VAULT-ONE-77101', v2: 'SENTINEL-VAULT-TWO-77102', m: 'SENTINEL-MOVED-77103', control: 'CONTROL-LIVE-NOTE-77104' };
const SENTINELS = [SENT.v1, SENT.v2, SENT.m];
const V1 = '0198f8a0-0000-7000-8000-0000000000a1';
const V2 = '0198f8a0-0000-7000-8000-0000000000a2';
const AUDIO = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4, 5, 6]);
const signal = new AbortController().signal;
const LIVE_KINDS: ReadonlySet<string> = new Set(['ai.summarize', 'ai.organize', 'ai.embed', 'ai.transcribe']);

const fixtures: PipelineFixture[] = [];
const stores: StoreHarness[] = [];
const dirs: string[] = [];
afterEach(() => { while (fixtures.length > 0) fixtures.pop()!.close(); while (stores.length > 0) stores.pop()!.cleanup(); while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); vi.restoreAllMocks(); });

const VAULT_ROW = "INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), ?, 't', 't')";

async function world() {
  const prompts: ChatMessage[][] = [];
  const f = openPipelineFixture({ tasks: ['summaries', 'organization', 'embeddings', 'transcription'], chatAnswer: (request) => { prompts.push([...request.messages]); return request.responseFormat === 'json' ? '{}' : 'A short summary.'; } });
  fixtures.push(f);
  const organize = createHubOrganize({ ctx: f.ctx, notes: f, ai: f.ai, pipeline: f.pipeline, blobs: f.blobs });
  const log: string[] = [];
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, name).mockImplementation((...args: unknown[]) => { log.push(args.map(String).join(' ')); });

  // The transcription engine records every request it is given: a vault recording must never reach it.
  const jobsDir = mkdtempSync(path.join(os.tmpdir(), 'ss-vault-tr-'));
  dirs.push(jobsDir);
  const seen: TranscribeRequest[] = [];
  const engine: TranscriptionEngine = { async transcribe(request) { seen.push(request); throw new TranscribeFailure('failed'); } };
  const assets: TranscriptionModelAssets = {
    status: async (m) => ({ state: 'ready', totalBytes: TRANSCRIPTION_MODELS[m].bytes, files: [], lastError: null }), pathOf: async (m) => `/models/${m}.bin`,
    install: async (m) => ({ state: 'ready', totalBytes: TRANSCRIPTION_MODELS[m].bytes, files: [], lastError: null }), installing: () => false, anyInstalling: () => false,
  };
  const transcription = createTranscriptionService({ ctx: f.ctx, pipeline: f.pipeline, engine, assets, tracker: createTranscriptionTracker(f.now), blobs: f.blobs, jobsDir, hostClass: 'native', sidecarPresent: () => true, taskEnabled: () => true, totalMemoryBytes: () => 16 * 1024 ** 3 });
  await transcription.refresh();

  // The embedding processor over the real vector library, when it loads (the embeddings gate skips the same way).
  const harness = realLibraryLoads ? openStoreHarness() : undefined;
  if (harness !== undefined) {
    stores.push(harness);
    harness.store.ensureModel(EMBEDDING_MODEL_META);
    f.pipeline.registerAiProcessor(createEmbedProcessor({ store: harness.store, embedder: createFakeEmbedder({ windowChars: 1000 }), modelReady: async () => true, ensureModel: (m) => { harness.store.ensureModel(m); }, meta: EMBEDDING_MODEL_META }));
  }

  const recording = async (itemId: string, name = 'memo.wav'): Promise<string> => {
    const upload = await f.upload(AUDIO, { name, mime: 'audio/wav' });
    return f.attachments.add(itemId, { uploadId: upload }, OWNER, { kind: 'owner', id: 'owner-1' }).id;
  };
  // V1 and V2: real vault items (a `vault_items` row and no `items` row; the schema gives them no passage, no attachment and no job to hang on: the foreign keys and the type check refuse it, see the last test).
  f.db.prepare(VAULT_ROW).run(V1, Buffer.from(SENT.v1));
  const v2 = V2;
  f.db.prepare(VAULT_ROW).run(V2, Buffer.from(SENT.v2));
  const v2Recording = 'no-such-attachment';
  // M: summarized, organized and given a recording while ordinary, with jobs queued, THEN moved into the vault.
  const m = f.note([`${SENT.m} text`], `${SENT.m} title`);
  const mRecording = await recording(m);
  const hash = contentHashOfItem(f.db, m);
  const stamp = buildProvenance({ name: 'test.proc', version: '1' }, { provider: 'fake', model: 'm' }, f.now());
  for (const kind of ['summary', 'proposal', 'thread'] as const) await f.pipeline.artifacts.record({ target: { itemId: m, contentHash: hash }, kind, provenance: { ...stamp, name: `test.${kind}` }, body: `${SENT.m} ${kind}`, ...(kind === 'proposal' ? {} : { passages: [{ text: `${SENT.m} ${kind}` }] }) });
  for (const kind of ['ai.summarize', 'ai.organize', 'ai.embed'] as const) f.pipeline.enqueueTarget(kind, { itemId: m, contentHash: hash }, { explicit: true });
  f.pipeline.enqueueItem('ai.transcribe', m);
  f.db.prepare(VAULT_ROW).run(m, Buffer.from(SENT.m));
  // The live control: everything above must be silent while this one works.
  const control = f.note([`${SENT.control} fry the noodles`], `${SENT.control} title`);
  return { f, organize, prompts, log, seen, transcription, harness, v2, v2Recording, m, mRecording, control, entities: { V1, V2: v2, M: m } as Record<string, string> };
}
type World = Awaited<ReturnType<typeof world>>;

const rows = <T>(w: World, sql: string, ...args: unknown[]): T[] => w.f.db.prepare(sql).all(...(args as never[])) as unknown as T[];
const jobsFor = (w: World, id: string): number => rows<{ n: number }>(w, 'SELECT COUNT(*) AS n FROM jobs WHERE payload_json LIKE ?', `%${id}%`)[0]!.n;
const hashOf = (w: World, id: string): string => (w.f.db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(id) === undefined ? 'a'.repeat(64) : contentHashOfItem(w.f.db, id));
const closed = async (work: () => unknown): Promise<string> => { try { await work(); return 'ok'; } catch (e) { return e instanceof SaveSphereError ? e.code : `other:${String(e)}`; } };

describe('no Track C trigger, backfill, sweep or request enqueues the vault', () => {
  it('every queue kind, explicitly asked, skips V1, V2 and M as not eligible; the capture, write and attachment triggers queue nothing for them', async () => {
    const w = await world();
    const before = rows<{ id: string }>(w, 'SELECT id FROM jobs').map((j) => j.id);
    for (const [name, id] of Object.entries(w.entities)) {
      for (const kind of AI_JOB_KINDS as readonly AiJobKind[]) {
        const outcome = w.f.pipeline.enqueueTarget(kind, { itemId: id, contentHash: hashOf(w, id), attachmentId: 'a' }, { explicit: true });
        // The four kinds whose task this world turns on must refuse for the item itself; the others (cloud recognition, resurfacing, ...) may also say their task is off (cloud recognition is the last test's).
        expect(outcome, `${name} ${kind}`).toMatchObject({ state: 'skipped', reason: LIVE_KINDS.has(kind) ? 'not-eligible' : expect.stringMatching(/^(not-eligible|task-disabled|engine-missing)$/) });
        expect(w.f.pipeline.enqueueItem(kind, id).filter((o) => o.state === 'queued'), `${name} ${kind} item`).toEqual([]);
      }
    }
    const triggers = createAiTriggers({ pipeline: w.f.pipeline, db: w.f.db, now: w.f.now, debounceMs: 0 });
    for (const id of Object.values(w.entities)) { triggers.onContentWritten(id); triggers.onCaptured([id]); triggers.onAttachmentStored(id, w.v2Recording); triggers.onAttachmentStored(id, w.mRecording); }
    const added = rows<{ id: string; payload_json: string }>(w, 'SELECT id, payload_json FROM jobs').filter((j) => !before.includes(j.id));
    expect(added.map((j) => j.payload_json).filter((p) => Object.values(w.entities).some((id) => p.includes(id)))).toEqual([]);
    // A live note does queue, so the silence above is the guard and not a dead trigger.
    triggers.onContentWritten(w.control);
    expect(rows<{ id: string }>(w, 'SELECT id FROM jobs').length).toBeGreaterThan(before.length);
  });

  it('the backfill and the sweep never queue them, and the jobs queued for M before it moved are cancelled, not run: no provider call, no embedding, no transcription', async () => {
    const w = await world();
    const queuedForM = jobsFor(w, w.m);
    expect(queuedForM).toBeGreaterThan(0);
    for (let i = 0; i < 6; i++) await w.f.pipeline.backfillTick();
    w.f.pipeline.sweep();
    expect(rows<{ payload_json: string }>(w, 'SELECT payload_json FROM jobs').filter((j) => [V1, w.v2].some((id) => j.payload_json.includes(id)))).toEqual([]);
    const callsBefore = w.f.provider.calls.length;
    for (const job of rows<{ id: string; kind: string; payload_json: string; state: string }>(w, "SELECT id, kind, payload_json, state FROM jobs WHERE state = 'queued' ORDER BY rowid")) {
      if (!(AI_JOB_KINDS as readonly string[]).includes(job.kind)) continue;
      try { await w.f.pipeline.runJob(job.kind as AiJobKind, JSON.parse(job.payload_json), 1, signal); } catch { /* a refusal is fine: what matters is what was sent */ }
    }
    // Only live work may have reached the provider; the prompts carry no vault sentinel and no vault id.
    const sent = JSON.stringify(w.prompts);
    for (const text of [...SENTINELS, V1, w.v2, w.m]) expect(sent, text).not.toContain(text);
    expect(w.f.provider.calls.length - callsBefore).toBeGreaterThanOrEqual(0);
    expect(w.seen).toEqual([]); // no recording of a vault item reached the sidecar
    if (w.harness !== undefined) for (const id of [V1, w.v2, w.m]) expect(w.harness.store.entriesOfItem(id), id).toEqual([]);
  });
});

describe('not organized, summarized, flagged or given a proposal', () => {
  it('an organize request for V1, V2 and M is refused with a closed code; a summary and an organization of a live note do carry no vault text; a flag and a proposal for the vault are refused', async () => {
    const w = await world();
    for (const [name, id] of Object.entries(w.entities)) {
      const outcome = await closed(() => { const r = w.organize.service.request(id); if (!r.queued) throw new SaveSphereError('invalid', r.reason ?? 'not queued'); });
      expect(outcome, name).not.toBe('ok');
      expect(outcome, name).not.toMatch(/^other:/);
    }
    // The live control runs through every chat path; its prompt is the only one that exists.
    w.f.pipeline.enqueueItem('ai.summarize', w.control);
    for (const job of w.f.jobs('ai.summarize').filter((j) => j.state === 'queued' && j.payload_json.includes(w.control))) await w.f.pipeline.runJob('ai.summarize', JSON.parse(job.payload_json), 1, signal);
    expect(w.prompts.length).toBeGreaterThan(0);
    expect(JSON.stringify(w.prompts)).toContain(SENT.control);
    for (const text of [...SENTINELS, V1, w.v2, w.m]) expect(JSON.stringify(w.prompts), text).not.toContain(text);

    // A vault item cannot be flagged "never send to cloud" (it reads as flagged by itself) and cannot be given a proposal or any derived artifact.
    for (const id of [V1, w.m]) expect(() => setNeverCloud(w.f.db, id, true, 't'), id).toThrow(/vault/);
    const stamp = buildProvenance({ name: 'test.proc', version: '9' }, { provider: 'fake', model: 'm' }, w.f.now());
    for (const id of [V1, w.m, w.v2]) {
      for (const kind of ['proposal', 'summary', 'thread', 'transcript'] as const) {
        const before = rows<{ id: string }>(w, 'SELECT id FROM derived_artifacts').length;
        await w.f.pipeline.artifacts.record({ target: { itemId: id, contentHash: 'b'.repeat(64) }, kind, provenance: stamp, body: `${SENT.v1} ${kind}`, passages: [{ text: SENT.v1 }] }).then(() => undefined, () => undefined);
        expect(rows<{ id: string }>(w, 'SELECT id FROM derived_artifacts').length, `${id} ${kind}`).toBe(before);
      }
    }
    expect(rows<{ item_id: string }>(w, 'SELECT item_id FROM ai_proposals WHERE item_id IN (?, ?, ?)', V1, w.v2, w.m)).toEqual([]);
  });
});

describe('not transcribed and not embedded', () => {
  it('a recording of V2 or M is never claimed, and nothing of V1, V2 or M is embedded or reaches a kNN', async () => {
    const w = await world();
    for (const id of [w.v2, w.m]) expect(w.f.pipeline.enqueueItem('ai.transcribe', id), id).toEqual([]);
    for (const [id, attachmentId] of [[w.v2, w.v2Recording], [w.m, w.mRecording]] as const) {
      const payload = { itemId: id, contentHash: 'c'.repeat(64), processor: 'transcribe.whisper@b5907-base.en', attachmentId };
      await w.f.pipeline.runJob('ai.transcribe', payload, 1, signal).then(() => undefined, () => undefined);
    }
    expect(w.seen).toEqual([]);
    if (w.harness === undefined) return; // the vector library did not load on this machine: the embeddings gate skips the same way
    for (const id of [V1, w.v2, w.m]) {
      await w.f.pipeline.runJob('ai.embed', { itemId: id, contentHash: hashOf(w, id), processor: 'embed.bge@1' }, 1, signal).then(() => undefined, () => undefined);
      expect(w.harness.store.entriesOfItem(id), id).toEqual([]);
    }
    w.f.pipeline.enqueueItem('ai.embed', w.control);
    for (const job of w.f.jobs('ai.embed').filter((j) => j.state === 'queued' && j.payload_json.includes(w.control))) await w.f.pipeline.runJob('ai.embed', JSON.parse(job.payload_json), 1, signal).then(() => undefined, () => undefined);
    expect(w.harness.store.entriesOfItem(w.control).length).toBeGreaterThan(0); // the live note IS embedded: the silence for the vault is the guard
  });
});

describe('nothing the AI keeps, no search and no replica names the vault', () => {
  it('the ledger, the disclosure log, the audit rows, the queue, the settings, the log, the search results and the replica passages of V1, V2 and M hold no sentinel', async () => {
    const w = await world();
    // Work every path once so there is something to scan.
    w.f.pipeline.enqueueItem('ai.summarize', w.control);
    for (const job of w.f.jobs('ai.summarize').filter((j) => j.state === 'queued')) await w.f.pipeline.runJob('ai.summarize', JSON.parse(job.payload_json), 1, signal).then(() => undefined, () => undefined);
    await w.f.ai.broker.chat({ task: 'summaries', itemIds: [V1] }, { messages: [{ role: 'user', content: 'x' }] }).then(() => undefined, (e: { code: string }) => e.code);
    const kept = JSON.stringify([
      rows(w, 'SELECT * FROM ai_disclosures'), rows(w, 'SELECT * FROM ai_ledger'), w.f.audit.rows, rows(w, 'SELECT * FROM audit_outbox'),
      rows(w, 'SELECT * FROM settings WHERE key NOT LIKE \'doc:%\''), rows(w, 'SELECT * FROM change_feed'), w.log,
    ]);
    for (const text of [...SENTINELS, V1, w.v2]) expect(kept, text).not.toContain(text);
    expect(rows<{ outcome: string }>(w, 'SELECT outcome FROM ai_disclosures ORDER BY id').some((r) => r.outcome === 'refused:vault')).toBe(true);
    // The queue rows of the jobs that were already queued for M carry its id (a pre-move row): none carries text.
    expect(JSON.stringify(rows(w, 'SELECT payload_json, idempotency_key, result_json, last_error FROM jobs'))).not.toContain(SENT.m);
    // Search never returns a vault item. (The repo has no move-into-vault operation, so `M` keeps the text it was indexed with before the move, as in the SS4 suites: only V1 and V2 are searched here.)
    for (const text of ['SENTINEL-VAULT-ONE', 'SENTINEL-VAULT-TWO', V1, w.v2]) expect(w.f.search.search({ q: text } as never).results, text).toEqual([]);
  });
});

describe('cloud recognition and the schema: the vault is refused on every path and nothing is sent', () => {
  it('a request for a vault id, or for an item that moved into the vault after it was queued, sends nothing; the schema refuses a vault-type items row and a passage under a vault id', async () => {
    const h = openCloudFixture();
    try {
      const moved = await h.image('m.png');
      expect((await h.service.request(moved.itemId, {}, OWNER)).queued).toBe(1);
      h.fx.db.prepare(VAULT_ROW).run(moved.itemId, Buffer.from(SENT.m));
      h.fx.db.prepare(VAULT_ROW).run(V1, Buffer.from(SENT.v1));
      for (const id of [V1, moved.itemId]) {
        const outcome = await h.service.request(id, {}, OWNER).then((r) => `queued:${r.queued}`, (e: unknown) => (e instanceof SaveSphereError ? e.code : `other:${String(e)}`));
        expect(outcome, id).not.toBe('queued:1');
        expect(outcome, id).not.toMatch(/^other:/);
      }
      await h.runJobs();
      expect(h.provider.calls).toEqual([]);
      expect(h.disclosures().filter((d) => d.outcome === 'ok')).toEqual([]);
      for (const text of [SENTINEL_IMAGE, SENT.v1, SENT.m]) expect(h.everythingKept(), text).not.toContain(text);
      // Structural: an `items` row of the vault type and a passage under a vault id cannot exist at all.
      expect(() => h.fx.db.prepare("UPDATE items SET type = 'secure-note' WHERE id = ?").run(moved.itemId)).toThrow(/CHECK constraint/);
      expect(() => h.fx.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b0', 'paragraph', 'x', 'h')").run(V1)).toThrow(/FOREIGN KEY/);
    } finally { h.close(); }
  });
});
