import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { HubApiError } from '@dude-devtools/api-client';
import type {
  SaveSphereAttachment, SaveSphereDocPullResponse, SaveSphereDocPushResponse, SaveSphereDocStateResponse, SaveSphereItem, SaveSphereMetadataOpEnvelope, SaveSphereReplicaBudget,
  SaveSphereReplicaEntitiesResponse, SaveSphereReplicaFeedResponse, SaveSphereReplicaOpResult, SaveSphereReplicaOpsResponse, SaveSphereReplicaPreview, SaveSphereReplicaState,
} from '@dude-devtools/contracts/hub';
import { MobileHubError } from '../hub/types';
import { migrateMobileDatabase } from '../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../storage/sql';
import type { MobileReplicaHubPort } from './hub-port';
import { createMobileReplica, type MobileReplica } from './replica';
import { BlobUnavailableError, createMobileReplicaEngine, decodeBase64, encodeBase64, type MobileReplicaEngine, type ReplicaEngineFiles, type SyncLimits } from './sync-engine';
import type { ReplicaEntities, ReplicaEntityRef, ReplicaFeedEntry } from './types';

class NodeSql implements SqlDatabase {
  readonly db: DatabaseSync;
  private queue = Promise.resolve();
  constructor(file = ':memory:') { this.db = new DatabaseSync(file); }
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async run(sql: string, ...values: SqlValue[]): Promise<void> { this.db.prepare(sql).run(...values); }
  async all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> { return this.db.prepare(sql).all(...values) as T[]; }
  async first<T>(sql: string, ...values: SqlValue[]): Promise<T | null> { return (this.db.prepare(sql).get(...values) as T | undefined) ?? null; }
  async exclusive<T>(work: (tx: SqlConnection) => Promise<T>): Promise<T> {
    const previous = this.queue; let release!: () => void; this.queue = new Promise(resolve => { release = resolve; }); await previous;
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = await work(this); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; } finally { release(); }
  }
  async close(): Promise<void> { this.db.close(); }
}

const T0 = '2026-12-06T10:00:00.000Z';
const GIB = 1024 ** 3;
const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const pattern = (length: number, seed = 1): Uint8Array => Uint8Array.from({ length }, (_, i) => (i * 31 + seed) & 255);
const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);
const hubItem = (id: string, overrides: Partial<SaveSphereItem> = {}): SaveSphereItem => ({
  id, type: 'note', title: `Item ${id}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1,
  createdAt: T0, updatedAt: T0, collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, ...overrides,
});

/** The native file layer in memory: a final file and a `.part` per digest. */
class MemoryFiles implements ReplicaEngineFiles {
  readonly finals = new Map<string, Uint8Array>();
  readonly parts = new Map<string, Uint8Array>();
  readonly deleted: string[] = [];
  async delete(sha: string): Promise<void> { this.deleted.push(sha); this.finals.delete(sha); this.parts.delete(sha); }
  async partialSize(sha: string): Promise<number> { return this.parts.get(sha)?.length ?? 0; }
  async append(sha: string, offset: number, chunk: Uint8Array): Promise<void> {
    const current = this.parts.get(sha) ?? new Uint8Array(0);
    if (current.length !== offset) throw new Error(`append at ${offset} but the part holds ${current.length}`);
    const next = new Uint8Array(current.length + chunk.length); next.set(current); next.set(chunk, current.length); this.parts.set(sha, next);
  }
  async readPartial(sha: string, offset: number, length: number): Promise<Uint8Array> { return this.parts.get(sha)!.slice(offset, offset + length); }
  async commit(sha: string, size: number): Promise<void> {
    const part = this.parts.get(sha);
    if (part === undefined || part.length !== size) throw new Error('The file size does not match.');
    this.finals.set(sha, part); this.parts.delete(sha);
  }
  async discardPartial(sha: string): Promise<void> { this.parts.delete(sha); }
}

interface OutcomeOverride { (env: SaveSphereMetadataOpEnvelope, hub: FakeHub): SaveSphereReplicaOpResult | undefined }

/** An in-memory Hub that serves the replica contract shapes (feed, entities, operations, documents, blobs). */
class FakeHub implements MobileReplicaHubPort {
  readonly items = new Map<string, SaveSphereItem>();
  readonly attachments = new Map<string, SaveSphereAttachment>();
  readonly blobs = new Map<string, Uint8Array>();
  readonly docs = new Map<string, Uint8Array[]>();
  readonly feed: ReplicaFeedEntry[] = [];
  readonly calls: string[] = [];
  readonly ops: SaveSphereMetadataOpEnvelope[] = [];
  readonly blobRanges: Array<{ sha: string; start: number; end: number }> = [];
  readonly pushedDocBatches: number[] = [];
  /** Every document call with the `docId` it carried (undefined: the item-keyed note-body alias). */
  readonly docCalls: Array<{ call: string; itemId: string; docId: string | undefined }> = [];
  enabled = false;
  confirmed = false;
  budgetBytes = 2 * GIB;
  opOverride: OutcomeOverride | undefined;
  /** A pushed doc update refuses (413) when this says so; a batch with more than one update is refused whole while `refuseBatches` is set. */
  refuseUpdate: (update: Uint8Array) => boolean = () => false;
  refuseBatches = false;
  trimmedBefore = 0;
  failWith: Error | undefined;
  blobTamper: ((sha: string, piece: Uint8Array) => Uint8Array) | undefined;
  private seq = 0;
  private floor = 0;
  private floorSeen = 0;

  /** Removes every delete row, as the Hub's compaction does, and raises the floor (Milestone 1089). */
  compactFeed(): void {
    for (let i = this.feed.length - 1; i >= 0; i--) if (this.feed[i]!.op === 'delete') { this.floor = Math.max(this.floor, this.feed[i]!.seq); this.feed.splice(i, 1); }
  }
  private touch(entityKind: ReplicaFeedEntry['entityKind'], entityId: string, op: 'upsert' | 'delete' = 'upsert', revision = 1): number {
    this.feed.push({ seq: ++this.seq, entityKind, entityId, op, revision });
    return this.seq;
  }
  putItem(item: SaveSphereItem): void { this.items.set(item.id, item); this.touch('item', item.id, 'upsert', item.revision); }
  removeItem(id: string): void { this.items.delete(id); this.touch('item', id, 'delete'); }
  putAttachment(attachment: SaveSphereAttachment, content?: Uint8Array): void {
    this.attachments.set(attachment.id, attachment);
    if (content !== undefined) this.blobs.set(attachment.sha256, content);
    this.touch('attachment', attachment.id);
  }
  removeAttachment(id: string): void { this.attachments.delete(id); this.touch('attachment', id, 'delete'); }
  /** The log is keyed like the Hub's feed row: the item id for a note body, the `doc_id` for any other kind (PD-218). */
  addDocUpdate(itemId: string, update: Uint8Array, docId?: string): number {
    const key = docId ?? itemId;
    const log = this.docs.get(key) ?? []; log.push(update); this.docs.set(key, log);
    this.touch('doc', key, 'upsert', log.length);
    return log.length;
  }

  private gate(call: string, needsConfirm = true): void {
    this.calls.push(call);
    if (this.failWith !== undefined) throw this.failWith;
    if (needsConfirm && !this.confirmed) throw new HubApiError(403, 'forbidden', 'Confirm the replica first.', 'replica-not-confirmed');
  }
  async readFeed(query: { afterSeq: number; limit: number }): Promise<SaveSphereReplicaFeedResponse> {
    this.gate('readFeed');
    if (query.afterSeq > 0 && query.afterSeq < this.floor && this.floorSeen < this.floor) throw new HubApiError(410, 'conflict', 'Resynchronize.', 'cursor-expired');
    this.floorSeen = this.floor;
    const after = this.feed.filter(e => e.seq > query.afterSeq);
    const entries = after.slice(0, query.limit);
    return { entries, nextSeq: entries.at(-1)?.seq ?? query.afterSeq, hasMore: after.length > entries.length, headSeq: this.seq };
  }
  async readEntities(refs: readonly ReplicaEntityRef[]): Promise<ReplicaEntities & Pick<SaveSphereReplicaEntitiesResponse, 'missing'>> {
    this.gate('readEntities');
    const out: SaveSphereReplicaEntitiesResponse = { items: [], collections: [], tags: [], links: [], attachments: [], missing: [] };
    for (const ref of refs) {
      if (ref.kind === 'item' && this.items.has(ref.id)) out.items.push(this.items.get(ref.id)!);
      else if (ref.kind === 'attachment' && this.attachments.has(ref.id)) out.attachments.push(this.attachments.get(ref.id)!);
      else out.missing.push(ref);
    }
    return out;
  }
  async pushOps(ops: readonly SaveSphereMetadataOpEnvelope[]): Promise<SaveSphereReplicaOpsResponse> {
    this.gate('pushOps');
    const results: SaveSphereReplicaOpResult[] = [];
    for (const env of ops) {
      this.ops.push(env);
      const forced = this.opOverride?.(env, this);
      if (forced !== undefined) { results.push(forced); continue; }
      const op = env.op;
      if (op.type === 'item.update') {
        const current = this.items.get(op.id)!;
        const next = { ...current, ...op.patch, revision: current.revision + 1 } as SaveSphereItem;
        this.putItem(next);
        results.push({ opId: env.opId, status: 'applied', appliedSeq: this.seq, outcome: { type: 'item.update', status: 'applied' } });
      } else {
        if (op.type === 'item.create') this.putItem(hubItem(op.id, { title: op.title ?? '' }));
        results.push({ opId: env.opId, status: 'applied', appliedSeq: null, outcome: { type: op.type } } as SaveSphereReplicaOpResult);
      }
    }
    return { results, headSeq: this.seq };
  }
  async getDoc(itemId: string, docId?: string): Promise<SaveSphereDocStateResponse> {
    this.gate('getDoc');
    this.docCalls.push({ call: 'getDoc', itemId, docId });
    const log = this.docs.get(docId ?? itemId) ?? [];
    const state = Uint8Array.from(log.flatMap(u => [...u]));
    return { itemId, state: encodeBase64(state), seq: log.length, bytes: state.length };
  }
  async pushDocUpdates(itemId: string, updates: readonly string[], docId?: string): Promise<SaveSphereDocPushResponse> {
    this.gate('pushDocUpdates');
    this.docCalls.push({ call: 'pushDocUpdates', itemId, docId });
    this.pushedDocBatches.push(updates.length);
    const decoded = updates.map(decodeBase64);
    if ((this.refuseBatches && decoded.length > 1) || decoded.some(this.refuseUpdate)) throw new HubApiError(413, 'payload-too-large', 'Too large.', 'update-too-large');
    const key = docId ?? itemId;
    const log = this.docs.get(key) ?? []; this.docs.set(key, log);
    const results = decoded.map(u => { log.push(u); this.touch('doc', key, 'upsert', log.length); return { seq: log.length, duplicate: false }; });
    return { results, lastSeq: log.length };
  }
  async pullDocUpdates(itemId: string, query: { afterSeq: number; limit: number; docId?: string }): Promise<SaveSphereDocPullResponse> {
    this.gate('pullDocUpdates');
    this.docCalls.push({ call: 'pullDocUpdates', itemId, docId: query.docId });
    const log = this.docs.get(query.docId ?? itemId) ?? [];
    const rows = log.map((u, i) => ({ seq: i + 1, update: encodeBase64(u), origin: 'client' as const, deviceId: null, at: T0 }))
      .filter(r => r.seq > query.afterSeq && r.seq > this.trimmedBefore);
    const updates = rows.slice(0, query.limit);
    return { updates, lastSeq: log.length, hasMore: rows.length > updates.length };
  }
  async getBlob(sha: string, range: { start: number; end: number }): Promise<{ status: 200 | 206; bytes: Uint8Array; start: number; end: number; size: number }> {
    this.gate('getBlob');
    this.blobRanges.push({ sha, ...range });
    const content = this.blobs.get(sha);
    if (content === undefined) throw new HubApiError(404, 'not-found', 'No such blob.', 'not-found');
    const end = Math.min(range.end, content.length - 1);
    let piece = content.slice(range.start, end + 1);
    if (this.blobTamper !== undefined) piece = this.blobTamper(sha, piece);
    return { status: 206, bytes: piece, start: range.start, end, size: content.length };
  }
  async reportUsage(): Promise<unknown> { this.calls.push('reportUsage'); return {}; }
  private state(): SaveSphereReplicaState {
    return { enabled: this.enabled, confirmed: this.confirmed, confirmedAt: this.confirmed ? T0 : null, platform: 'android', budgetBytes: this.budgetBytes, usedBytes: 0, lastSeq: 0, lastSyncedAt: null, headSeq: this.seq, ownerKey: 'owner-test-1' };
  }
  async enable(): Promise<SaveSphereReplicaState> { this.gate('enable', false); this.enabled = true; return this.state(); }
  async preview(budgetBytes?: number): Promise<SaveSphereReplicaPreview> {
    this.gate('preview', false);
    const budget = budgetBytes ?? this.budgetBytes;
    return {
      platform: 'android', budgetBytes: budget, defaultBudgetBytes: 2 * GIB, minBudgetBytes: 256 * 1024 ** 2, maxBudgetBytes: 1024 * GIB, vaultExcluded: true,
      counts: { items: this.items.size, notes: this.items.size, files: 0, trashedItems: 0, collections: 0, tags: 0, links: 0, attachments: this.attachments.size },
      documentBytes: 0, attachmentBytes: 0, metadataBytesEstimate: 0, requiredBytes: 0, totalBytes: 0, fits: true, allFits: true, overByBytes: 0, attachmentsFitCount: this.attachments.size, attachmentsFitBytes: 0, headSeq: this.seq,
    };
  }
  async confirm(budgetBytes?: number): Promise<SaveSphereReplicaState> { this.gate('confirm', false); this.confirmed = true; if (budgetBytes !== undefined) this.budgetBytes = budgetBytes; return this.state(); }
  async getBudget(): Promise<SaveSphereReplicaBudget> { this.gate('getBudget'); return { platform: 'android', budgetBytes: this.budgetBytes, defaultBudgetBytes: 2 * GIB, minBudgetBytes: 0, maxBudgetBytes: 0, usedBytes: 0 }; }
  async setBudget(budgetBytes: number): Promise<SaveSphereReplicaBudget> { this.gate('setBudget'); this.budgetBytes = budgetBytes; return this.getBudget(); }
  async disable(): Promise<SaveSphereReplicaState> { this.gate('disable', false); this.enabled = false; this.confirmed = false; return this.state(); }
}

const opened: NodeSql[] = [];
afterEach(async () => { for (const db of opened.splice(0)) { try { await db.close(); } catch { /* closed */ } } });

interface Fixture { db: NodeSql; replica: MobileReplica; hub: FakeHub; files: MemoryFiles; engine: MobileReplicaEngine; consent: { on: boolean }; run: { assertActive(): void } }
async function setup(limits: Partial<SyncLimits> = {}, options: { enabled?: boolean } = {}): Promise<Fixture> {
  const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
  let n = 0;
  const files = new MemoryFiles();
  const clock = { at: Date.parse(T0) };
  const replica = createMobileReplica({ db, now: () => new Date(clock.at += 1000), newId: () => `id-${String(++n).padStart(4, '0')}`, blobFiles: files });
  const hub = new FakeHub();
  const consent = { on: true };
  const engine = createMobileReplicaEngine({ replica, hub, files, consent: () => consent.on, limits, now: () => new Date(clock.at), backoff: { minMs: 1000, maxMs: 60_000, rateLimitMinMs: 5000 } });
  if (options.enabled !== false) { await engine.enable(); await engine.preview(); await engine.confirm(); }
  return { db, replica, hub, files, engine, consent, run: { assertActive() { /* active */ } } };
}
const attachment = (id: string, itemId: string, content: Uint8Array | { sha: string; size: number }, overrides: Partial<SaveSphereAttachment> = {}): SaveSphereAttachment => ({
  id, itemId, sha256: content instanceof Uint8Array ? sha256Hex(content) : content.sha, name: `${id}.bin`, mediaType: 'application/octet-stream',
  size: content instanceof Uint8Array ? content.length : content.size, role: 'attachment', trashedAt: null, revision: 1, createdAt: T0, ...overrides,
});

describe('base64 without Buffer', () => {
  it('round-trips every length and matches Node', () => {
    for (const length of [0, 1, 2, 3, 4, 5, 255, 4096, 12_289, 100_000]) {
      const source = pattern(length, length);
      const text = encodeBase64(source);
      expect(text).toBe(Buffer.from(source).toString('base64'));
      expect([...decodeBase64(text)]).toEqual([...source]);
    }
    expect(() => decodeBase64('@@@@')).toThrow();
  });
});

describe('enable, preview, confirm and the first sync', () => {
  it('stores the owner key the Hub announces at enable and asks for it again on a run when the replica has none (Milestone 1021)', async () => {
    const f = await setup();
    expect((await f.replica.state()).ownerKey).toBe('owner-test-1');
    await f.db.run('UPDATE replica_state SET owner_key = NULL WHERE id = 1');
    f.hub.calls.length = 0;
    await f.engine.sync(f.run);
    expect(f.hub.calls[0]).toBe('enable');
    expect((await f.replica.state()).ownerKey).toBe('owner-test-1');
  });

  it('copies the Hub on the first sync after the owner confirmed: metadata, documents (derived-stale) and an attachment file, hash verified', async () => {
    const f = await setup({ blobPieceBytes: 1000 });
    const content = pattern(2500, 7);
    f.hub.putItem(hubItem('a', { title: 'Alpha' })); f.hub.putItem(hubItem('b', { title: 'Beta' }));
    f.hub.putAttachment(attachment('att1', 'a', content), content);
    f.hub.addDocUpdate('a', bytes(1, 2)); f.hub.addDocUpdate('a', bytes(3));
    expect(await f.engine.isConsented()).toBe(true);
    expect(await f.replica.state()).toMatchObject({ enabled: true, confirmed: true });
    await f.engine.sync(f.run);
    const status = f.engine.lastStatus()!;
    expect(status).toMatchObject({ outcome: 'ok', stoppedIn: null, error: null, retryAfterMs: null, moreToDo: false });
    expect(status.feed.cursor).toBe(f.hub.feed.at(-1)!.seq);
    expect(status.blobs).toMatchObject({ fetched: 1, bytes: 2500, failed: 0 });
    expect((await f.replica.listItems()).map(i => i.title).sort()).toEqual(['Alpha', 'Beta']);
    expect(f.files.finals.get(sha256Hex(content))).toEqual(content);
    expect(f.hub.blobRanges.map(r => [r.start, r.end])).toEqual([[0, 999], [1000, 1999], [2000, 2499]]);
    const doc = (await f.replica.materializeDoc('a'))!;
    expect(doc.updates.map(u => [...u.bytes])).toEqual([[1, 2], [3]]);
    expect(await f.replica.staleDerivedDocs()).toContain('a');
    expect(status.docs.staleDerived).toBeGreaterThan(0);
    expect(await f.replica.state()).toMatchObject({ lastError: null, failureCount: 0 });
    expect(f.hub.calls).toContain('reportUsage');
    // A second pass with nothing new makes no changes.
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', blobs: { fetched: 0 }, feed: { entries: 0 } });
  });

  it('is not enabled until the owner confirmed: no Hub call, and a Hub-side refusal blocks with the consent reason', async () => {
    const f = await setup({}, { enabled: false });
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'not-enabled' });
    expect(f.hub.calls).toEqual([]);
    expect(await f.engine.isConsented()).toBe(false);
    await f.engine.enable();
    expect(await f.engine.isConsented()).toBe(false);
    await f.replica.markConfirmed();
    expect(await f.engine.isConsented()).toBe(true);
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'blocked', stoppedIn: 'feed', retryAfterMs: null, error: { kind: 'consent', reason: 'replica-not-confirmed' } });
    expect((await f.replica.state()).failureCount).toBe(1);
  });

  it('stops all Hub calls when the category consent is off', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a'));
    f.consent.on = false;
    expect(await f.engine.isConsented()).toBe(false);
    f.hub.calls.length = 0;
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'not-enabled' });
    expect(f.hub.calls).toEqual([]);
    expect(await f.replica.getItem('a')).toBeNull();
  });

  it('refuses to disable with unsynced changes unless they are discarded, then tells the Hub and wipes the replica and its files', async () => {
    const f = await setup();
    const content = pattern(100); f.hub.putItem(hubItem('a')); f.hub.putAttachment(attachment('att1', 'a', content), content);
    await f.engine.sync(f.run);
    await f.replica.editItem('a', { title: 'Mine' });
    await expect(f.engine.disable()).rejects.toMatchObject({ code: 'pending-changes' });
    expect(f.hub.enabled).toBe(true);
    await f.engine.disable({ discardPending: true });
    expect(f.hub.enabled).toBe(false);
    expect(await f.replica.listItems()).toEqual([]);
    expect(f.files.finals.size).toBe(0);
    expect(await f.replica.state()).toMatchObject({ enabled: false, confirmed: false, feedSeq: 0 });
  });
});

describe('metadata operations', () => {
  it('pushes an offline edit with basedOnRevision, acknowledges it and pulls the Hub row again', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a', { title: 'One', revision: 3 }));
    await f.engine.sync(f.run);
    await f.replica.editItem('a', { title: 'Two' });
    expect(await f.replica.getItem('a')).toMatchObject({ syncState: 'pending' });
    await f.engine.sync(f.run);
    expect(f.hub.ops).toHaveLength(1);
    expect(f.hub.ops[0].op).toMatchObject({ type: 'item.update', id: 'a', basedOnRevision: 3, patch: { title: 'Two' } });
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', ops: { sent: 1, applied: 1, conflicts: 0, rejected: 0 } });
    expect(await f.replica.listOps(['acked'])).toHaveLength(1);
    expect(await f.replica.getItem('a')).toMatchObject({ title: 'Two', revision: 4, syncState: 'synced' });
    expect(await f.replica.outbox()).toMatchObject({ ops: { pending: 0, inflight: 0 } });
  });

  it('keeps conflict-copied and deleted-edit outcomes as conflict records and brings the conflict copy in', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a', { title: 'A' })); f.hub.putItem(hubItem('b', { title: 'B' }));
    await f.engine.sync(f.run);
    await f.replica.editItem('a', { title: 'A mine' }); await f.replica.editItem('b', { title: 'B mine' });
    f.hub.opOverride = (env, hub) => {
      if (env.op.type !== 'item.update') return undefined;
      if (env.op.id === 'a') {
        hub.putItem(hubItem('copy1', { title: 'A mine', conflictOf: 'a', needsReview: true }));
        return { opId: env.opId, status: 'applied', appliedSeq: 9, outcome: { type: 'item.update', status: 'conflict-copied', conflictCopyId: 'copy1' } };
      }
      return { opId: env.opId, status: 'applied', appliedSeq: 10, outcome: { type: 'item.update', status: 'applied', deletedEdit: true } };
    };
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', ops: { sent: 2, conflicts: 2 } });
    const conflicts = await f.replica.listOps(['conflict']);
    expect(conflicts).toHaveLength(2);
    expect(conflicts.find(o => o.itemId === 'a')).toMatchObject({ status: 'conflict-copied', conflictCopyId: 'copy1' });
    expect(conflicts.find(o => o.itemId === 'b')).toMatchObject({ deletedEdit: true });
    expect(await f.replica.getItem('copy1')).toMatchObject({ conflictOf: 'a', needsReview: true });
  });

  it('reverts an edit the Hub rejected and keeps the rejection for the owner', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a', { title: 'Hub' }));
    await f.engine.sync(f.run);
    await f.replica.editItem('a', { title: 'Mine' });
    f.hub.opOverride = (env) => ({ opId: env.opId, status: 'rejected', reason: 'limit-exceeded', message: 'Too many.' });
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', ops: { rejected: 1 } });
    expect(await f.replica.getItem('a')).toMatchObject({ title: 'Hub', syncState: 'synced' });
    expect(await f.replica.listOps(['rejected'])).toHaveLength(1);
  });

  it('releases the batch when the Hub answers some operations and none', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a')); f.hub.putItem(hubItem('b'));
    await f.engine.sync(f.run);
    await f.replica.editItem('a', { title: 'A2' }); await f.replica.editItem('b', { title: 'B2' });
    const real = f.hub.pushOps.bind(f.hub);
    f.hub.pushOps = async (ops) => { const out = await real(ops); return { ...out, results: [] }; };
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'failed', error: { phase: 'ops', kind: 'protocol' } });
    expect(await f.replica.outbox()).toMatchObject({ ops: { pending: 2, inflight: 0 } });
  });
});

describe('tombstones', () => {
  it('removes the item, its attachment record and the file when the Hub purged it', async () => {
    const f = await setup();
    const content = pattern(300, 3);
    f.hub.putItem(hubItem('a')); f.hub.putAttachment(attachment('att1', 'a', content), content);
    await f.engine.sync(f.run);
    expect(f.files.finals.has(sha256Hex(content))).toBe(true);
    f.hub.removeAttachment('att1'); f.hub.removeItem('a');
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', feed: { tombstones: 2 } });
    expect(await f.replica.getItem('a')).toBeNull();
    expect(await f.replica.listAttachments('a')).toEqual([]);
    expect(f.files.finals.size).toBe(0);
    expect(f.files.deleted).toContain(sha256Hex(content));
  });
});

describe('an expired cursor (32-SS6, Milestone 1089)', () => {
  it('removes what the Hub no longer has and keeps unsent and refused local changes', async () => {
    const f = await setup();
    const content = pattern(300, 3);
    for (const id of ['purged', 'vaulted', 'kept']) f.hub.putItem(hubItem(id));
    f.hub.putAttachment(attachment('att1', 'kept', content), content);
    f.hub.putItem(hubItem('later'));
    await f.engine.sync(f.run);
    f.hub.removeItem('purged');
    f.hub.removeItem('vaulted');
    f.hub.removeAttachment('att1');
    f.hub.compactFeed();
    await f.replica.editItem('kept', { title: 'Edited offline' });
    const made = await f.replica.createItem({ type: 'note', title: 'Made offline' });
    const refused = await f.replica.createItem({ type: 'note', title: 'Refused' });
    f.hub.opOverride = (env) => (env.op.type === 'item.create' && env.op.id === refused.id ? { opId: env.opId, status: 'rejected', reason: 'invalid', message: 'No.' } : undefined);
    expect(await f.engine.syncOnce(f.run)).toMatchObject({ outcome: 'ok' });
    expect(await f.replica.getItem('purged')).toBeNull();
    expect(await f.replica.getItem('vaulted')).toBeNull();
    expect(await f.replica.listAttachments('kept')).toEqual([]);
    expect(f.files.finals.size).toBe(0);
    expect(f.hub.ops.some((o) => o.op.type === 'item.update')).toBe(true);
    expect(await f.replica.getItem(made.id)).not.toBeNull();
    expect(await f.replica.getItem(refused.id)).not.toBeNull();
    expect(await f.replica.feedCursor()).toBeGreaterThan(0);
  });
});

describe('documents', () => {
  it('pushes local updates (numbered by the Hub) and pulls what other devices wrote, leaving the note derived-stale', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a')); f.hub.addDocUpdate('a', bytes(1));
    await f.engine.sync(f.run);
    await f.replica.replaceDerived('a', { passages: [], links: [] });
    expect(await f.replica.staleDerivedDocs()).toEqual([]);
    await f.replica.appendLocalUpdate('a', bytes(7, 7), { opId: 'u1' });
    f.hub.addDocUpdate('a', bytes(2));
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', docs: { pushed: 1, pulled: 2, pushFailed: 0 } });
    expect([...f.hub.docs.get('a')!.map(u => [...u])]).toEqual([[1], [2], [7, 7]]);
    const doc = (await f.replica.materializeDoc('a'))!;
    expect(doc.updates.map(u => u.seq)).toEqual([1, 2, 3]);
    expect(doc.pending).toEqual([]);
    expect(await f.replica.staleDerivedDocs()).toEqual(['a']);
  });

  it('retries a batch the Hub refused whole one update at a time and parks the refused update as failed', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a'));
    await f.engine.sync(f.run);
    for (const [i, byte] of [1, 255, 3].entries()) await f.replica.appendLocalUpdate('a', bytes(byte), { opId: `u${i}` });
    f.hub.refuseBatches = true;
    f.hub.refuseUpdate = (u) => u[0] === 255;
    await f.engine.sync(f.run);
    expect(f.hub.pushedDocBatches).toEqual([3, 1, 1, 1]);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', docs: { pushed: 2, pushFailed: 1 } });
    expect([...f.hub.docs.get('a')!.map(u => u[0])]).toEqual([1, 3]);
    expect((await f.replica.outbox()).docUpdates).toMatchObject({ pending: 0, inflight: 0, failed: 1 });
    // The failed update is never resent.
    f.hub.pushedDocBatches.length = 0;
    await f.engine.sync(f.run);
    expect(f.hub.pushedDocBatches).toEqual([]);
  });

  it('rebases onto the Hub snapshot when its log no longer covers this device', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a'));
    f.hub.addDocUpdate('a', bytes(1)); f.hub.addDocUpdate('a', bytes(2)); f.hub.addDocUpdate('a', bytes(3));
    f.hub.trimmedBefore = 2;
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', docs: { snapshots: 1 } });
    const doc = (await f.replica.materializeDoc('a'))!;
    expect(doc.baseSeq).toBe(3);
    expect([...doc.snapshot!]).toEqual([1, 2, 3]);
    expect(await f.replica.staleDerivedDocs()).toEqual(['a']);
  });

  it('skips a document the Hub no longer has without failing the run', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a')); f.hub.putItem(hubItem('b'));
    f.hub.getDoc = async () => { f.hub.calls.push('getDoc'); throw new HubApiError(404, 'not-found', 'Gone.', 'not-found'); };
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', docs: { skipped: 2 } });
  });
});

describe('attachment blobs', () => {
  it('resumes an interrupted download from its part file and verifies the whole content', async () => {
    const f = await setup({ blobPieceBytes: 700 });
    const content = pattern(2000, 11); const sha = sha256Hex(content);
    f.hub.putItem(hubItem('a')); f.hub.putAttachment(attachment('att1', 'a', content), content);
    f.files.parts.set(sha, content.slice(0, 1200));
    await f.engine.sync(f.run);
    expect(f.hub.blobRanges.map(r => [r.start, r.end])).toEqual([[1200, 1899], [1900, 1999]]);
    expect(f.files.finals.get(sha)).toEqual(content);
    expect(f.files.parts.size).toBe(0);
    expect(f.engine.lastStatus()!.blobs).toMatchObject({ fetched: 1, bytes: 800 });
    expect((await f.replica.usage()).blobBytes).toBe(2000);
  });

  it('rejects a file whose bytes do not match its checksum, discards it and records the failure', async () => {
    const f = await setup();
    const content = pattern(500, 5); const sha = sha256Hex(content);
    f.hub.putItem(hubItem('a')); f.hub.putAttachment(attachment('att1', 'a', content), content);
    f.hub.blobTamper = (_sha, piece) => { const bad = piece.slice(); bad[0] ^= 1; return bad; };
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', blobs: { fetched: 0, failed: 1 } });
    expect(f.files.finals.size).toBe(0);
    expect(f.files.parts.size).toBe(0);
    expect((await f.replica.usage()).blobBytes).toBe(0);
    const row = await f.db.first<{ state: string; last_error: string | null }>('SELECT state, last_error FROM blobs WHERE sha256 = ?', sha);
    expect(row?.state).not.toBe('present');
    expect(row?.last_error).toMatch(/checksum/);
  });

  it('skips attachments that do not fit the budget and fetches pinned ones first', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a')); f.hub.putItem(hubItem('p', { pinned: true }));
    const small = pattern(64, 1); const pinned = pattern(64, 2);
    f.hub.putAttachment(attachment('big', 'a', { sha: 'f'.repeat(64), size: 3 * GIB }));
    f.hub.putAttachment(attachment('small', 'a', small), small);
    f.hub.putAttachment(attachment('pinned', 'p', pinned), pinned);
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()!.blobs).toMatchObject({ fetched: 2, skippedForBudget: 1 });
    expect(f.hub.blobRanges.map(r => r.sha)).toEqual([sha256Hex(pinned), sha256Hex(small)]);
    expect(f.hub.blobRanges.some(r => r.sha === 'f'.repeat(64))).toBe(false);
  });

  it('treats a blob the Hub no longer has as a per-file failure, and a run limit as partial', async () => {
    const f = await setup({ blobsPerRun: 1 });
    f.hub.putItem(hubItem('a'));
    const one = pattern(32, 1); const two = pattern(32, 2);
    f.hub.putAttachment(attachment('x', 'a', one), one); f.hub.putAttachment(attachment('y', 'a', two), two);
    f.hub.blobs.delete(sha256Hex(one)); f.hub.blobs.delete(sha256Hex(two));
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'partial', moreToDo: true, blobs: { failed: 1 } });
  });

  it('fetches an evicted attachment for a view only when it fits the budget', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a'));
    const content = pattern(400, 9);
    f.hub.putAttachment(attachment('att1', 'a', content), content);
    f.hub.putAttachment(attachment('huge', 'a', { sha: 'e'.repeat(64), size: 3 * GIB }));
    await f.engine.sync(f.run);
    await f.files.delete(sha256Hex(content));
    await f.db.run("UPDATE blobs SET state = 'absent'");
    await f.engine.fetchAttachment('att1');
    expect(f.files.finals.get(sha256Hex(content))).toEqual(content);
    expect(await f.replica.touchBlob(sha256Hex(content))).toBe(true);
    await expect(f.engine.fetchAttachment('huge')).rejects.toMatchObject({ reason: 'over-budget' });
    await expect(f.engine.fetchAttachment('ghost')).rejects.toBeInstanceOf(BlobUnavailableError);
  });
});

describe('foreground only and Hub authority', () => {
  it('stops between phases when the app leaves the foreground, with nothing claimed and the cursor kept', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a'));
    await f.engine.sync(f.run);
    await f.replica.editItem('a', { title: 'Mine' });
    const suspended = new Error('suspended');
    // The fourth check is the one between the feed and the operations phase: the feed page is applied, nothing is claimed yet.
    let checks = 0;
    const run = { assertActive() { if (++checks >= 4) throw suspended; } };
    f.hub.calls.length = 0;
    await expect(f.engine.sync(run)).rejects.toBe(suspended);
    expect(f.hub.calls).toEqual(['readFeed']);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'partial', moreToDo: true, error: { kind: 'suspended' } });
    expect(await f.replica.outbox()).toMatchObject({ ops: { pending: 1, inflight: 0 } });
    expect((await f.replica.state()).failureCount).toBe(0);
    await f.engine.sync(f.run);
    expect(await f.replica.listOps(['acked'])).toHaveLength(1);
  });

  it('aborts a blob download between pieces and resumes it on the next run', async () => {
    const f = await setup({ blobPieceBytes: 100 });
    const content = pattern(350, 4); const sha = sha256Hex(content);
    f.hub.putItem(hubItem('a')); f.hub.putAttachment(attachment('att1', 'a', content), content);
    const stop = new Error('suspended');
    const run = { assertActive() { if (f.hub.blobRanges.length >= 2) throw stop; } };
    await expect(f.engine.sync(run)).rejects.toBe(stop);
    expect(f.files.parts.get(sha)?.length).toBe(200);
    expect(f.files.finals.size).toBe(0);
    f.hub.blobRanges.length = 0;
    await f.engine.sync(f.run);
    expect(f.hub.blobRanges[0]).toMatchObject({ start: 200 });
    expect(f.files.finals.get(sha)).toEqual(content);
  });

  it('propagates a MobileHubError from the Hub call, recording it as blocked', async () => {
    const f = await setup();
    f.hub.failWith = new MobileHubError('revoked', 'This device was revoked.');
    await expect(f.engine.sync(f.run)).rejects.toBeInstanceOf(MobileHubError);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'blocked', error: { kind: 'auth', reason: 'revoked' } });
    expect((await f.replica.state()).lastError).toMatch(/revoked/);
  });

  it('resolves a transient Hub failure as failed with a growing back-off, and a 401 as an auth failure', async () => {
    const f = await setup();
    f.hub.failWith = new HubApiError(503, 'unavailable', 'Down.');
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'failed', error: { kind: 'unavailable' }, retryAfterMs: 1000 });
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ retryAfterMs: 2000 });
    f.hub.failWith = new HubApiError(429, 'rate-limited', 'Slow down.');
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()!.retryAfterMs).toBeGreaterThanOrEqual(5000);
    f.hub.failWith = new HubApiError(401, 'unauthorized', 'Expired.');
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'failed', error: { kind: 'auth' } });
    f.hub.failWith = undefined;
    await f.engine.sync(f.run);
    expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok' });
    expect(await f.replica.state()).toMatchObject({ failureCount: 0, lastError: null });
  });

  it('shares one run between concurrent callers', async () => {
    const f = await setup();
    f.hub.putItem(hubItem('a'));
    const [one, two] = await Promise.all([f.engine.syncOnce(f.run), f.engine.syncOnce(f.run)]);
    expect(one).toBe(two);
    expect(f.hub.calls.filter(c => c === 'readFeed')).toHaveLength(1);
    expect(f.engine.isRunning()).toBe(false);
  });

  describe('document kinds (Milestone 967, PD-218)', () => {
    const SHA = 'd'.repeat(64);
    const pdfDoc = `pdf-annotations:att1:${SHA}`;

    it('pulls a canvas and a PDF annotation layer by doc id, and a note body without one (the alias)', async () => {
      const f = await setup();
      const content = pattern(10, 3);
      f.hub.putItem(hubItem('a')); f.hub.putItem(hubItem('c1', { type: 'canvas' }));
      f.hub.putAttachment(attachment('att1', 'a', content), content);
      f.hub.addDocUpdate('a', bytes(1));
      f.hub.addDocUpdate('c1', bytes(5), 'canvas:c1'); f.hub.addDocUpdate('c1', bytes(6), 'canvas:c1');
      f.hub.addDocUpdate('a', bytes(8), pdfDoc);
      await f.engine.sync(f.run);
      expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', docs: { pulled: 4, skipped: 0 } });
      expect([...(await f.replica.materializeDoc('a'))!.updates.map(u => u.bytes[0])]).toEqual([1]);
      expect(await f.replica.materializeDoc({ itemId: 'c1', docId: 'canvas:c1' })).toMatchObject({ kind: 'canvas', lastSeq: 2 });
      expect(await f.replica.materializeDoc({ itemId: 'a', docId: pdfDoc })).toMatchObject({ kind: 'pdf-annotations', lastSeq: 1 });
      const pulls = f.hub.docCalls.filter(c => c.call === 'pullDocUpdates');
      expect(pulls).toContainEqual({ call: 'pullDocUpdates', itemId: 'a', docId: undefined });
      expect(pulls).toContainEqual({ call: 'pullDocUpdates', itemId: 'c1', docId: 'canvas:c1' });
      expect(pulls).toContainEqual({ call: 'pullDocUpdates', itemId: 'a', docId: pdfDoc });
      // Only the note body is left for the editor to re-derive.
      expect(await f.replica.staleDerivedDocs()).toEqual(['a']);
    });

    it('takes the first state of a canvas that has no feed row by doc id, and rebases a canvas log the Hub trimmed', async () => {
      const f = await setup();
      f.hub.putItem(hubItem('c1', { type: 'canvas' })); f.hub.putItem(hubItem('c2', { type: 'canvas' }));
      for (const n of [1, 2, 3]) f.hub.addDocUpdate('c2', bytes(n), 'canvas:c2');
      f.hub.trimmedBefore = 2;
      await f.engine.sync(f.run);
      expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', docs: { snapshots: 2 } });
      expect(f.hub.docCalls.filter(c => c.call === 'getDoc')).toEqual(expect.arrayContaining([
        { call: 'getDoc', itemId: 'c1', docId: 'canvas:c1' }, { call: 'getDoc', itemId: 'c2', docId: 'canvas:c2' },
      ]));
      const c2 = (await f.replica.materializeDoc({ itemId: 'c2', docId: 'canvas:c2' }))!;
      expect(c2.baseSeq).toBe(3);
      expect([...c2.snapshot!]).toEqual([1, 2, 3]);
    });

    it('pushes a local canvas update with its doc id and a note update without one', async () => {
      const f = await setup();
      f.hub.putItem(hubItem('a')); f.hub.putItem(hubItem('c1', { type: 'canvas' }));
      await f.engine.sync(f.run);
      await f.replica.appendLocalUpdate('a', bytes(1), { opId: 'n1' });
      await f.replica.appendLocalUpdate({ itemId: 'c1', docId: 'canvas:c1' }, bytes(2), { opId: 'k1' });
      f.hub.docCalls.length = 0;
      await f.engine.sync(f.run);
      expect(f.engine.lastStatus()).toMatchObject({ outcome: 'ok', docs: { pushed: 2, pushFailed: 0 } });
      const pushes = f.hub.docCalls.filter(c => c.call === 'pushDocUpdates');
      expect(pushes).toContainEqual({ call: 'pushDocUpdates', itemId: 'a', docId: undefined });
      expect(pushes).toContainEqual({ call: 'pushDocUpdates', itemId: 'c1', docId: 'canvas:c1' });
      expect([...f.hub.docs.get('canvas:c1')!.map(u => u[0])]).toEqual([2]);
      expect([...f.hub.docs.get('a')!.map(u => u[0])]).toEqual([1]);
      expect((await f.replica.outbox()).docUpdates).toEqual({ pending: 0, inflight: 0, failed: 0 });
    });
  });
});
