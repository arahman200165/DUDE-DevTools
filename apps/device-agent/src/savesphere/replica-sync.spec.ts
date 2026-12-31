import { afterEach, describe, expect, it } from 'vitest';
import { HubApiError, HubProtocolError } from '@dude-devtools/api-client';
import { HubManagerError } from '../hub/errors.js';
import { FakeHub, T0, bytesOf, hubAttachment, hubItem, makeReplica, sha256Of } from './replica-fixtures.js';
import { createManagerHubPort } from './replica-hub-port.js';
import { createReplicaSyncDriver } from './replica-sync.js';
import type { ReplicaSyncDriver, SaveSphereHubPort, SyncLimits } from './replica-sync.js';
import type { SaveSphereReplica } from './replica.js';

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });

function setup(options: { limits?: Partial<SyncLimits>; hub?: FakeHub; enabled?: boolean } = {}): { replica: SaveSphereReplica; hub: FakeHub; driver: ReplicaSyncDriver; blobs: ReturnType<typeof makeReplica>['blobs'] } {
  const made = makeReplica();
  closers.push(made.close);
  const hub = options.hub ?? new FakeHub();
  if (options.enabled !== false) { made.replica.markEnabled(); made.replica.markConfirmed(); }
  const driver = createReplicaSyncDriver({ replica: made.replica, hub, now: () => new Date(T0), limits: options.limits });
  return { replica: made.replica, hub, driver, blobs: made.blobs };
}
const MIB = 1024 * 1024;

describe('syncOnce', () => {
  it('does nothing until the replica is enabled and confirmed', async () => {
    const { driver, hub } = setup({ enabled: false });
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'not-enabled' });
    expect(hub.calls).toEqual([]);
  });

  it('pulls two feed pages, hydrates, rebases documents, pulls updates and fetches blobs in pieces', async () => {
    const { driver, hub, replica } = setup({ limits: { feedPageSize: 3, blobPieceBytes: 4 } });
    for (let i = 1; i <= 5; i++) hub.addItem(hubItem(`n${i}`, { title: `Note ${i}` }));
    hub.acceptDocUpdates('n1', [bytesOf(1), bytesOf(2), bytesOf(3)]);
    hub.acceptDocUpdates('n2', [bytesOf(9)]);
    hub.compactDoc('n2');
    hub.snapshotOf = (id) => bytesOf(id.length, 42);
    const blob = Uint8Array.from({ length: 10 }, (_, i) => i + 1);
    hub.addAttachment(hubAttachment('att', 'n3', blob), blob);

    const status = await driver.syncOnce();
    expect(status).toMatchObject({ outcome: 'ok', stoppedIn: null, error: null, retryAfterMs: null, moreToDo: false });
    expect(status.feed).toMatchObject({ pages: 3, cursor: hub.headSeq(), headSeq: hub.headSeq() });
    expect(replica.counts().items).toBe(5);
    expect(replica.state()).toMatchObject({ feedSeq: hub.headSeq(), lastError: null, failureCount: 0 });
    // n1 pulled its log, n2 (compacted: no rows but a higher number) rebased, the rest fetched an initial state.
    expect(replica.materializeDoc('n1')?.updates.map((u) => u.seq)).toEqual([1, 2, 3]);
    expect(replica.materializeDoc('n2')).toMatchObject({ baseSeq: 1, lastSeq: 1 });
    expect(status.docs.snapshots).toBe(4);
    expect(status.docs.pulled).toBe(3);
    expect(replica.materializeDoc('n5')).not.toBeNull();
    expect(status.blobs).toMatchObject({ fetched: 1, bytes: 10, failed: 0 });
    expect(hub.calls.filter((c) => c === 'getBlob')).toHaveLength(3);
    expect(replica.readBlob(sha256Of(blob))).toEqual(blob);
    expect(hub.budgetReports.at(-1)).toBeGreaterThan(0);
    // A second run with nothing new asks the feed once and does no other work.
    hub.calls.length = 0;
    const idle = await driver.syncOnce();
    expect(idle).toMatchObject({ outcome: 'ok', feed: { pages: 1, entries: 0 }, ops: { sent: 0 }, blobs: { fetched: 0 } });
    expect(hub.calls).toEqual(['readFeed']);
  });

  it('pushes local operations and document updates, then shows the Hub\'s result in the same call', async () => {
    const { driver, hub, replica } = setup();
    hub.addItem(hubItem('a', { title: 'Old', revision: 1 }));
    await driver.syncOnce();
    replica.editItem('a', { title: 'Edited offline' });
    const made = replica.createItem({ type: 'note', title: 'Born offline' });
    replica.appendLocalUpdate(made.id, bytesOf(7, 7), { derived: { passages: [{ blockId: 'p', kind: 'paragraph', text: 'offline words' }], links: [] } });
    replica.appendLocalUpdate('a', bytesOf(5));

    const status = await driver.syncOnce();
    expect(status.ops).toMatchObject({ sent: 2, applied: 2, rejected: 0, conflicts: 0 });
    expect(status.docs.pushed).toBe(2);
    expect(hub.items.get('a')?.title).toBe('Edited offline');
    expect(hub.items.get(made.id)?.title).toBe('Born offline');
    expect(replica.getItem('a')).toMatchObject({ title: 'Edited offline', syncState: 'synced' });
    expect(replica.getItem(made.id)).toMatchObject({ syncState: 'synced' });
    expect(replica.outbox()).toMatchObject({ docUpdates: { pending: 0, failed: 0 }, ops: { pending: 0, inflight: 0 } });
    // The numbered copies came back through the pull, in the Hub's order.
    expect(hub.docs.get(made.id)?.entries.map((e) => Buffer.from(e.bytes).toString('hex'))).toEqual(['0707']);
    expect(replica.materializeDoc(made.id)).toMatchObject({ lastSeq: 1, pending: [] });
    expect(replica.search('offline').results.map((r) => r.item.id)).toContain(made.id);
  });

  it('records a conflict-copied outcome from the Hub and surfaces it as needs review through the feed', async () => {
    const { driver, hub, replica } = setup();
    hub.addItem(hubItem('a'));
    await driver.syncOnce();
    const edited = replica.editItem('a', { title: 'Contested' });
    const opId = replica.listOps()[0].opId;
    hub.addItem(hubItem('copy', { needsReview: true, conflictOf: 'a' }));
    hub.forced.set(opId, { opId, status: 'applied', appliedSeq: 9, outcome: { type: 'item.update', status: 'conflict-copied', conflictCopyId: 'copy' } });
    const status = await driver.syncOnce();
    expect(status.ops.conflicts).toBe(1);
    expect(replica.listOps(['conflict'])[0].conflictCopyId).toBe('copy');
    expect(replica.needsReview().map((i) => i.id)).toEqual(['copy']);
    expect(edited.syncState).toBe('pending');
  });

  it('applies a Hub purge: the item, its blobs and its documents disappear from the replica', async () => {
    const { driver, hub, replica, blobs } = setup();
    const blob = bytesOf(1, 2, 3);
    hub.addItem(hubItem('gone'));
    hub.addAttachment(hubAttachment('att', 'gone', blob), blob);
    hub.acceptDocUpdates('gone', [bytesOf(1)]);
    await driver.syncOnce();
    expect(blobs.keys()).toHaveLength(1);
    hub.purgeItem('gone');
    await driver.syncOnce();
    expect(replica.getItem('gone')).toBeNull();
    expect(blobs.keys()).toEqual([]);
    expect(replica.materializeDoc('gone')).toBeNull();
  });
});

describe('syncOnce: the desktop purge (32-SS5, Milestone 1044, PD-261)', () => {
  it('applies the tombstones of a purge of several trashed items and keeps every item that was not purged', async () => {
    const { driver, hub, replica, blobs } = setup();
    const blob = bytesOf(4, 5, 6);
    for (const id of ['t1', 't2', 'keep']) hub.addItem(hubItem(id, id === 'keep' ? {} : { trashedAt: T0, purgeEligible: true }));
    hub.addAttachment(hubAttachment('att1', 't1', blob), blob);
    await driver.syncOnce();
    expect(replica.getItem('t1')).not.toBeNull();
    expect(replica.getItem('t2')).not.toBeNull();
    hub.purgeItem('t1');
    hub.purgeItem('t2');
    await driver.syncOnce();
    expect(replica.getItem('t1')).toBeNull();
    expect(replica.getItem('t2')).toBeNull();
    expect(blobs.keys()).toEqual([]);
    expect(replica.getItem('keep')).not.toBeNull();
  });
});

describe('syncOnce: an expired cursor (32-SS6, Milestone 1089)', () => {
  async function behind(limits?: Partial<SyncLimits>) {
    const made = setup({ limits });
    const { driver, hub, replica } = made;
    const blob = bytesOf(4, 5, 6);
    for (const id of ['purged', 'vaulted', 'kept']) hub.addItem(hubItem(id));
    hub.addAttachment(hubAttachment('att1', 'kept', blob), blob);
    hub.addItem(hubItem('later'));
    await driver.syncOnce();
    // While this device is away: two items and a file go, and the Hub compacts their delete rows.
    hub.purgeItem('purged');
    hub.purgeItem('vaulted');
    hub.attachments.delete('att1');
    hub.compactFeed();
    replica.editItem('kept', { title: 'Edited offline' });
    const created = replica.createItem({ type: 'note', title: 'Made offline' });
    return { ...made, created: created.id };
  }

  it('removes what the Hub no longer has, keeps and sends unsent changes, and reads the feed again', async () => {
    const { driver, hub, replica, blobs, created } = await behind();
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'ok' });
    expect(replica.getItem('purged')).toBeNull();
    expect(replica.getItem('vaulted')).toBeNull();
    expect(replica.listAttachments('kept')).toEqual([]);
    expect(blobs.keys()).toEqual([]);
    expect(replica.getItem('kept')).toMatchObject({ title: 'Edited offline' });
    expect(hub.items.get('kept')).toMatchObject({ title: 'Edited offline' });
    expect(replica.getItem(created)).toMatchObject({ title: 'Made offline' });
    expect(hub.items.has(created)).toBe(true);
    expect(replica.feedCursor()).toBe(hub.headSeq());
    // Nothing is asked about twice: the next run reads on from the head.
    const asked = hub.calls.filter((c) => c === 'readEntities').length;
    await driver.syncOnce();
    expect(hub.calls.filter((c) => c === 'readEntities').length).toBe(asked);
  });

  it('removes nothing while its own operations have not all gone', async () => {
    const { driver, replica, created } = await behind({ opBatches: 0 });
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'partial' });
    expect(replica.getItem('purged')).not.toBeNull();
    expect(replica.getItem(created)).not.toBeNull();
  });
});

describe('syncOnce: stop on error, back-off hints and resumable cursors', () => {
  it('stops at the failing phase, releases claimed work, keeps the cursor and doubles the back-off', async () => {
    const { driver, hub, replica } = setup();
    hub.addItem(hubItem('a'));
    await driver.syncOnce();
    replica.editItem('a', { title: 'Pending' });
    hub.addItem(hubItem('b'));
    hub.failNext('pushOps', new HubApiError(503, 'unavailable', 'Hub busy'));
    const first = await driver.syncOnce();
    expect(first).toMatchObject({ outcome: 'failed', stoppedIn: 'ops', error: { phase: 'ops', kind: 'unavailable' }, retryAfterMs: 2_000 });
    // The feed page before the failure was applied and its cursor kept; the operation is pending again, not stuck in flight.
    expect(replica.getItem('b')).not.toBeNull();
    expect(replica.listOps()[0].state).toBe('pending');
    expect(replica.state()).toMatchObject({ failureCount: 1 });
    hub.failNext('readFeed', new Error('socket hang up'));
    const second = await driver.syncOnce();
    expect(second).toMatchObject({ outcome: 'failed', stoppedIn: 'feed', retryAfterMs: 4_000 });
    const third = await driver.syncOnce();
    expect(third).toMatchObject({ outcome: 'ok' });
    expect(replica.state()).toMatchObject({ failureCount: 0, lastError: null });
    expect(hub.items.get('a')?.title).toBe('Pending');
  });

  it('classifies consent, auth, rate limit, protocol and manager failures', async () => {
    const cases: Array<[unknown, string, string, number | null]> = [
      [new HubApiError(403, 'forbidden', 'no', 'category-disabled'), 'blocked', 'consent', null],
      [new HubApiError(403, 'forbidden', 'no', 'replica-not-confirmed'), 'blocked', 'consent', null],
      [new HubApiError(401, 'unauthorized', 'who'), 'failed', 'auth', 2_000],
      [new HubApiError(429, 'rate-limited', 'slow'), 'failed', 'rate-limited', 10_000],
      [new HubProtocolError('bad body'), 'failed', 'protocol', 2_000],
      [new HubManagerError('hub-unreachable', 'offline'), 'failed', 'unavailable', 2_000],
    ];
    for (const [error, outcome, kind, retry] of cases) {
      const { driver, hub } = setup();
      hub.failNext('readFeed', error);
      const status = await driver.syncOnce();
      expect(status, kind).toMatchObject({ outcome, error: { kind, phase: 'feed' }, retryAfterMs: retry });
    }
  });

  it('reports a missing Hub entity route honestly and never advances the cursor past rows it could not apply', async () => {
    const { driver, hub, replica } = setup();
    hub.entitiesEnabled = false;
    hub.addItem(hubItem('a'));
    const status = await driver.syncOnce();
    expect(status).toMatchObject({ outcome: 'blocked', error: { kind: 'entities-unavailable', phase: 'feed' }, retryAfterMs: null });
    expect(replica.feedCursor()).toBe(0);
    expect(replica.getItem('a')).toBeNull();
    hub.entitiesEnabled = true;
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'ok' });
    expect(replica.getItem('a')).not.toBeNull();
  });

  it('asks the Hub for entity bodies at most 100 references at a time (the route limit) and applies all of them', async () => {
    const { driver, hub, replica } = setup();
    for (let i = 0; i < 230; i += 1) hub.addItem(hubItem(`bulk-${i}`));
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'ok' });
    expect(hub.readEntitiesSizes.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...hub.readEntitiesSizes)).toBeLessThanOrEqual(100);
    expect(hub.readEntitiesSizes.reduce((a, b) => a + b, 0)).toBe(230);
    expect(replica.counts().items).toBe(230);
  });

  it('never loops forever: a feed that claims more without moving, and a Hub that answers no operation, are protocol stops', async () => {
    const { driver, hub, replica } = setup();
    hub.readFeed = async () => ({ entries: [], nextSeq: 0, hasMore: true, headSeq: 5 });
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'failed', error: { kind: 'protocol', phase: 'feed' } });

    const second = setup();
    second.replica.createItem({ type: 'note', title: 'x' });
    second.hub.pushOps = async () => ({ results: [], headSeq: 0 });
    expect(await second.driver.syncOnce()).toMatchObject({ outcome: 'failed', error: { kind: 'protocol', phase: 'ops' } });
    expect(second.replica.listOps()[0].state).toBe('pending');
    expect(replica.state().enabled).toBe(true);
  });

  it('bounds every phase and says so: the page limit leaves a resumable cursor and moreToDo', async () => {
    const { driver, hub, replica } = setup({ limits: { feedPageSize: 2, feedPages: 2 } });
    for (let i = 1; i <= 6; i++) hub.addItem(hubItem(`n${i}`));
    const first = await driver.syncOnce();
    expect(first).toMatchObject({ outcome: 'partial', moreToDo: true });
    expect(first.feed.pages).toBe(2);
    expect(replica.counts().items).toBe(4);
    const second = await driver.syncOnce();
    expect(second.feed.pages).toBe(1);
    expect(second.moreToDo).toBe(false);
    expect(replica.counts().items).toBe(6);
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'ok' });
  });

  it('stops on the duration limit between steps', async () => {
    let t = 0;
    const made = makeReplica();
    closers.push(made.close);
    made.replica.markEnabled(); made.replica.markConfirmed();
    const hub = new FakeHub();
    for (let i = 1; i <= 4; i++) hub.addItem(hubItem(`n${i}`));
    const driver = createReplicaSyncDriver({ replica: made.replica, hub, clock: () => (t += 100), limits: { feedPageSize: 1, maxDurationMs: 250 } });
    const status = await driver.syncOnce();
    expect(status.moreToDo).toBe(true);
    expect(made.replica.counts().items).toBeLessThan(4);
  });

  it('shares one run between concurrent callers', async () => {
    const { driver, hub } = setup();
    hub.addItem(hubItem('a'));
    const [a, b] = await Promise.all([driver.syncOnce(), driver.syncOnce()]);
    expect(a).toBe(b);
    expect(hub.calls.filter((c) => c === 'readFeed')).toHaveLength(1);
    expect(driver.lastStatus()).toBe(a);
    expect(driver.isRunning()).toBe(false);
  });
});

describe('syncOnce: documents', () => {
  it('rebases onto the Hub snapshot when the log no longer covers this device, keeping pending local updates', async () => {
    const { driver, hub, replica } = setup();
    hub.addItem(hubItem('n'));
    hub.acceptDocUpdates('n', [bytesOf(1), bytesOf(2)]);
    await driver.syncOnce();
    hub.acceptDocUpdates('n', [bytesOf(3), bytesOf(4)]);
    hub.compactDoc('n');
    hub.snapshotOf = () => bytesOf(99, 98);
    replica.appendLocalUpdate('n', bytesOf(55));
    hub.pushDocUpdates = async () => { throw new HubApiError(404, 'not-found', 'later', 'not-found'); };
    const status = await driver.syncOnce();
    expect(status.docs.snapshots).toBe(1);
    const doc = replica.materializeDoc('n');
    expect(Buffer.from(doc?.snapshot ?? []).toString('hex')).toBe('6362');
    expect(doc).toMatchObject({ baseSeq: 4, lastSeq: 4 });
    expect(doc?.pending.map((p) => Buffer.from(p.bytes).toString('hex'))).toEqual(['37']);
  });

  it('isolates a refused update: the batch is retried one by one and only the bad update is parked as failed', async () => {
    const { driver, hub, replica } = setup();
    hub.addItem(hubItem('n'));
    await driver.syncOnce();
    const ids = [bytesOf(1), bytesOf(2), bytesOf(3)].map((b) => replica.appendLocalUpdate('n', b).opId);
    const real = hub.pushDocUpdates.bind(hub);
    hub.pushDocUpdates = async (itemId, updates) => {
      if (updates.some((u) => Buffer.from(u, 'base64').toString('hex') === '02')) throw new HubApiError(400, 'invalid', 'bad update', 'invalid-update');
      return real(itemId, updates);
    };
    const status = await driver.syncOnce();
    expect(status.docs).toMatchObject({ pushed: 2, pushFailed: 1 });
    expect(replica.outbox().docUpdates).toEqual({ pending: 0, inflight: 0, failed: 1 });
    expect(replica.materializeDoc('n')?.pending.map((p) => p.opId)).toEqual([ids[1]]);
    expect(hub.docs.get('n')?.entries.map((e) => Buffer.from(e.bytes).toString('hex'))).toEqual(['01', '03']);
    // The parked update is not retried on the next run.
    hub.calls.length = 0;
    await driver.syncOnce();
    expect(hub.calls).not.toContain('pushDocUpdates');
  });

  it('skips a document the Hub does not know and carries on with the rest', async () => {
    const { driver, hub, replica } = setup();
    hub.addItem(hubItem('a'));
    hub.addItem(hubItem('b'));
    await driver.syncOnce();
    replica.appendLocalUpdate('a', bytesOf(1));
    replica.appendLocalUpdate('b', bytesOf(2));
    const real = hub.pushDocUpdates.bind(hub);
    hub.pushDocUpdates = async (itemId, updates) => {
      if (itemId === 'a') throw new HubApiError(404, 'not-found', 'gone', 'not-found');
      return real(itemId, updates);
    };
    const status = await driver.syncOnce();
    expect(status).toMatchObject({ outcome: 'ok', docs: { pushed: 1, skipped: 1 } });
    expect(replica.outbox().docUpdates.pending).toBe(1);
  });
});

describe('syncOnce: attachment blobs and the budget', () => {
  it('bounds the bytes of one run: it stops between blobs with moreToDo and the next run finishes the rest', async () => {
    const { driver, hub, replica } = setup({ limits: { blobBytesPerRun: 5, blobPieceBytes: 4 } });
    hub.addItem(hubItem('a'));
    const blobs = [bytesOf(1, 1, 1, 1), bytesOf(2, 2, 2, 2), bytesOf(3, 3, 3, 3)];
    blobs.forEach((b, i) => hub.addAttachment(hubAttachment(`att${i}`, 'a', b, { createdAt: `2026-12-0${i + 1}T00:00:00.000Z` }), b));
    const first = await driver.syncOnce();
    expect(first).toMatchObject({ outcome: 'partial', moreToDo: true, blobs: { fetched: 2, bytes: 8 } });
    const second = await driver.syncOnce();
    expect(second).toMatchObject({ outcome: 'ok', blobs: { fetched: 1 } });
    for (const b of blobs) expect(replica.readBlob(sha256Of(b))).toEqual(b);
  });

  it('fetches everything that fits, resumes a partial download from its size and verifies the SHA-256', async () => {
    const { driver, hub, replica, blobs } = setup({ limits: { blobPieceBytes: 4 } });
    const blob = Uint8Array.from({ length: 11 }, (_, i) => 200 - i);
    hub.addItem(hubItem('a'));
    hub.addAttachment(hubAttachment('att', 'a', blob), blob);
    const sha = sha256Of(blob);
    // An interrupted earlier run left 8 bytes on disk.
    blobs.append(sha, 0, blob.slice(0, 8));
    hub.calls.length = 0;
    const status = await driver.syncOnce();
    expect(status.blobs).toMatchObject({ fetched: 1, bytes: 3, failed: 0 });
    expect(hub.calls.filter((c) => c === 'getBlob')).toHaveLength(1);
    expect(replica.readBlob(sha)).toEqual(blob);
  });

  it('refuses a tampered blob (wrong SHA-256), discards it and keeps going', async () => {
    const { driver, hub, replica, blobs } = setup();
    const real = bytesOf(1, 2, 3);
    hub.addItem(hubItem('a'));
    hub.addAttachment(hubAttachment('att', 'a', real), real);
    hub.blobBytes.set(sha256Of(real), bytesOf(9, 9, 9));
    const status = await driver.syncOnce();
    expect(status).toMatchObject({ outcome: 'ok', blobs: { fetched: 0, failed: 1 } });
    expect(blobs.keys()).toEqual([]);
    expect(blobs.partialSize(sha256Of(real))).toBe(0);
    expect(replica.readBlob(sha256Of(real))).toBeNull();
  });

  it('evicts unpinned blobs first when the budget is lowered, then fetches nothing it cannot hold', async () => {
    const { driver, hub, replica } = setup();
    hub.addItem(hubItem('a'));
    hub.addItem(hubItem('b', { pinned: true }));
    const a = bytesOf(1), b = bytesOf(2);
    hub.addAttachment(hubAttachment('x', 'a', a), a);
    hub.addAttachment(hubAttachment('y', 'b', b), b);
    await driver.syncOnce();
    expect(replica.usage().blobBytes).toBe(2);
    replica.db.prepare("UPDATE blobs SET size = ? WHERE sha256 = ?").run(300 * MIB, sha256Of(a));
    replica.db.prepare("UPDATE blobs SET size = ? WHERE sha256 = ?").run(10 * MIB, sha256Of(b));
    replica.setBudget(256 * MIB);
    const status = await driver.syncOnce();
    expect(status.blobs.evicted).toBe(1);
    expect(replica.readBlob(sha256Of(a))).toBeNull();
    expect(replica.readBlob(sha256Of(b))).toEqual(b);
  });
});

describe('control and the managed port', () => {
  it('enable, confirm and disable go to the Hub and the local state; a disable with unsynced edits needs discardPending', async () => {
    const { driver, hub, replica } = setup({ enabled: false });
    await driver.enable();
    expect(replica.state().enabled).toBe(true);
    await driver.confirm(512 * MIB);
    expect(replica.state()).toMatchObject({ confirmed: true, budgetBytes: 512 * MIB });
    hub.addItem(hubItem('a'));
    await driver.syncOnce();
    replica.editItem('a', { title: 'Unsynced' });
    await expect(driver.disable()).rejects.toMatchObject({ code: 'pending-changes' });
    expect(hub.calls).not.toContain('disable');
    await driver.disable({ discardPending: true });
    expect(hub.calls).toContain('disable');
    expect(replica.state()).toMatchObject({ enabled: false, confirmed: false, feedSeq: 0 });
    expect(replica.counts().items).toBe(0);
  });

  it('the managed port calls the typed device methods with the device token and no 403 retry, including the entity route', async () => {
    const seen: Array<{ method: string; token: string; retry: boolean | undefined }> = [];
    const api = new Proxy({}, { get: (_t, method: string) => async (token: string) => { seen.push({ method, token, retry: undefined }); return { method }; } });
    const port: SaveSphereHubPort = createManagerHubPort({
      deviceCall: (async (fn: (a: unknown, t: string) => Promise<unknown>, opts?: { authRetryOn403?: boolean }) => {
        const result = await fn(api, 'ddt_secret');
        seen[seen.length - 1].retry = opts?.authRetryOn403;
        return result;
      }) as never,
    });
    await port.readFeed({ afterSeq: 1, limit: 5 });
    await port.readEntities?.([{ kind: 'item', id: 'a' }]);
    await port.pushOps([]);
    await port.getBlob('a'.repeat(64), { start: 0, end: 1 });
    await port.reportUsage?.(5);
    await port.disable();
    expect(seen.map((s) => s.method)).toEqual(['saveSphereReplicaReadFeed', 'saveSphereReplicaReadEntities', 'saveSphereReplicaPushOps', 'saveSphereReplicaGetBlob', 'saveSphereReplicaSetBudget', 'saveSphereReplicaDisable']);
    expect(seen.every((s) => s.token === 'ddt_secret' && s.retry === false)).toBe(true);
    expect(port.readEntities).toBeDefined();
  });
});

describe('vault types at the sync entry points', () => {
  it('a Hub that wrongly sends a vault item through the feed leaves nothing behind and is counted', async () => {
    const { driver, hub, replica } = setup();
    hub.items.set('v', { ...hubItem('v'), type: 'credential' } as never);
    hub.feed.push({ seq: 1, entityKind: 'item', entityId: 'v', op: 'upsert', revision: 1, at: T0, deviceId: null });
    hub.addItem(hubItem('ok'));
    const status = await driver.syncOnce();
    expect(status.feed.refusedVault).toBe(1);
    expect(replica.getItem('v')).toBeNull();
    expect(replica.counts().items).toBe(1);
    expect(replica.db.prepare("SELECT COUNT(*) AS n FROM items WHERE type NOT IN ('note','file')").get()).toEqual({ n: 0 });
  });
});
