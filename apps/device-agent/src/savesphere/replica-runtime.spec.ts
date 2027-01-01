import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SaveSphereLocalChange, SaveSphereLocalStatus } from '@dude-devtools/contracts';
import { SAVE_STATES } from '@dude-devtools/savesphere';
import { HubApiError } from '@dude-devtools/api-client';
import { REPLICA_DB_FILE } from './replica-db.js';
import { bytesOf, hubAttachment, hubItem } from './replica-fixtures.js';
import { cleanupReplicaDirs, makeRuntimeRig } from './replica-runtime-fixtures.js';
import type { RuntimeRig } from './replica-runtime-fixtures.js';
import { REPLICA_BLOBS_DIR, SaveSphereRuntimeError } from './replica-runtime.js';

afterEach(cleanupReplicaDirs);

const dbPath = (rig: RuntimeRig): string => path.join(rig.dir, REPLICA_DB_FILE);
const blobsPath = (rig: RuntimeRig): string => path.join(rig.dir, REPLICA_BLOBS_DIR);
const b64 = (...values: number[]): string => Buffer.from(Uint8Array.from(values)).toString('base64');

/** A started runtime with the replica enabled and confirmed (the owner's whole flow), the first sync done. */
async function confirmed(rig: RuntimeRig): Promise<void> {
  rig.runtime.start();
  await rig.runtime.call('savesphere.enable', {});
  await rig.runtime.call('savesphere.confirm', {});
  await vi.waitFor(() => expect(rig.runtime.status().lastRun?.outcome).toMatch(/^(ok|partial)$/));
}

const refusal = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise; } catch (error) { if (error instanceof SaveSphereRuntimeError) return error.code; throw error; }
  return 'no-error';
};

describe('consent gating: the replica exists only for an enabled category', () => {
  it('creates no database while the category is off, and refuses reads and enable with the reason', async () => {
    const rig = makeRuntimeRig({}, ({ sync }) => { sync.categories.savesphere = false; });
    rig.runtime.start();
    expect(existsSync(dbPath(rig))).toBe(false);
    expect(rig.runtime.status()).toMatchObject({ phase: 'category-off', categoryEnabled: false, enabled: false, localCopy: { exists: false, bytes: 0 } });
    expect(await refusal(rig.runtime.call('savesphere.items.list', {}))).toBe('category-off');
    expect(await refusal(rig.runtime.call('savesphere.items.create', { title: 'x' }))).toBe('category-off');
    expect(await refusal(rig.runtime.call('savesphere.enable', {}))).toBe('category-off');
    expect(existsSync(dbPath(rig))).toBe(false);
    expect(rig.hub.calls).toEqual([]);
  });

  it('creates nothing for an enabled category either until the owner enables it', async () => {
    const rig = makeRuntimeRig();
    rig.runtime.start();
    expect(existsSync(dbPath(rig))).toBe(false);
    expect(rig.runtime.status()).toMatchObject({ phase: 'not-enabled', categoryEnabled: true });
    expect(await refusal(rig.runtime.call('savesphere.items.list', {}))).toBe('not-enabled');
    expect(await rig.runtime.call('savesphere.budget.get', {})).toEqual({ budgetBytes: null, usage: null });
    expect(existsSync(dbPath(rig))).toBe(false);
  });

  it('enable makes the database, asks the Hub for the preview, flushes the consent report first and downloads nothing before confirm', async () => {
    const rig = makeRuntimeRig();
    rig.hub.addItem(hubItem('n1'));
    rig.runtime.start();
    const result = await rig.runtime.call('savesphere.enable', { budgetBytes: 512 * 1024 * 1024 });
    expect(rig.sync.syncNowCalls).toBe(1);
    expect(existsSync(dbPath(rig))).toBe(true);
    expect(result.status).toMatchObject({ phase: 'needs-confirm', enabled: true, confirmed: false });
    expect(rig.hub.calls).toEqual(['enable', 'preview']);
    expect(rig.hub.calls).not.toContain('readFeed');
    await rig.runtime.call('savesphere.confirm', { budgetBytes: 512 * 1024 * 1024 });
    await vi.waitFor(() => expect(rig.runtime.status().counts?.items).toBe(1));
    expect(rig.runtime.status()).toMatchObject({ phase: 'idle', budgetBytes: 512 * 1024 * 1024, confirmed: true });
  });

  it('opens an existing replica at start only while the category is on, and closes it (keeping the files) when the category goes off', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    const created = await rig.runtime.call('savesphere.items.create', { title: 'Mine' });
    rig.runtime.stop();
    expect(existsSync(dbPath(rig))).toBe(true);

    // A new runtime over the same directory with the category off leaves the file closed and untouched.
    const off = makeRuntimeRig({ dir: rig.dir }, ({ sync }) => { sync.categories.savesphere = false; });
    off.runtime.start();
    expect(off.runtime.status()).toMatchObject({ phase: 'category-off', localCopy: { exists: true } });
    expect(off.runtime.status().localCopy.bytes).toBeGreaterThan(0);
    expect(await refusal(off.runtime.call('savesphere.items.get', { itemId: created.id }))).toBe('category-off');
    // Turning it on reopens the same copy, unsent edit included.
    off.sync.setCategories({ savesphere: true });
    expect(await off.runtime.call('savesphere.items.get', { itemId: created.id })).toMatchObject({ title: 'Mine', syncState: 'pending' });
    // And off again closes it without deleting anything.
    off.sync.setCategories({ savesphere: false });
    expect(await refusal(off.runtime.call('savesphere.items.get', { itemId: created.id }))).toBe('category-off');
    expect(existsSync(dbPath(off))).toBe(true);
    off.runtime.stop();
  });
});

describe('sync cadence, online and offline', () => {
  it('does not call the Hub while offline, keeps edits locally saved, and uploads them when the Hub comes back', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    rig.manager.set('offline');
    rig.hub.calls.length = 0;
    const item = await rig.runtime.call('savesphere.items.create', { title: 'Offline note' });
    await rig.runtime.call('savesphere.doc.append', { itemId: item.id, update: b64(1, 2, 3) });
    await rig.runtime.call('savesphere.syncNow', {});
    expect(rig.hub.calls).toEqual([]);
    expect(rig.runtime.status()).toMatchObject({ phase: 'offline', save: { state: 'locally-saved', outstanding: 2 } });
    expect(await rig.runtime.call('savesphere.saveStates', { itemIds: [item.id] })).toEqual([{ itemId: item.id, state: 'locally-saved', outstanding: 2, conflict: false, error: null }]);

    rig.manager.set('online');
    await vi.waitFor(() => expect(rig.runtime.status().save.state).toBe('saved-to-hub'));
    expect(rig.hub.items.get(item.id)?.title).toBe('Offline note');
    expect(rig.hub.docs.get(item.id)?.entries.map((e) => [...e.bytes])).toEqual([[1, 2, 3]]);
    expect(rig.runtime.status().phase).toBe('idle');
    expect(await rig.runtime.call('savesphere.items.get', { itemId: item.id })).toMatchObject({ syncState: 'synced' });
  });

  it('a local edit uploads by itself, and the Hub nudge pulls what changed there', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    const item = await rig.runtime.call('savesphere.items.create', { title: 'Typed' });
    await vi.waitFor(() => expect(rig.hub.items.has(item.id)).toBe(true));
    rig.hub.addItem(hubItem('from-hub', { title: 'Made elsewhere' }));
    rig.manager.nudge();
    await vi.waitFor(async () => expect(await rig.runtime.call('savesphere.items.get', { itemId: 'from-hub' })).toMatchObject({ title: 'Made elsewhere' }));
  });

  it.each(['needs-first-sync', 'paused', 'revoked', 'standalone', 'needs-reconcile', 'hub-outdated'] as const)('does not sync while device sync is %s, and says so', async (phase) => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    rig.sync.setPhase(phase);
    rig.hub.calls.length = 0;
    await rig.runtime.call('savesphere.syncNow', {});
    expect(rig.hub.calls).toEqual([]);
    expect(rig.runtime.status()).toMatchObject({ phase: 'blocked', blockedBy: phase });
    expect(rig.runtime.status().message).toBeTruthy();
    rig.sync.setPhase('idle');
    await rig.runtime.call('savesphere.syncNow', {});
    expect(rig.hub.calls).toContain('readFeed');
  });

  it.each(['authority-changed', 'untrusted-tls', 'incompatible'] as const)('does not sync while the Hub is %s', async (state) => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    rig.manager.set(state);
    rig.hub.calls.length = 0;
    await rig.runtime.call('savesphere.syncNow', {});
    expect(rig.hub.calls).toEqual([]);
    expect(rig.runtime.status()).toMatchObject({ phase: 'blocked', blockedBy: state });
  });

  it('reports a failed run honestly with its retry hint, then recovers; a consent refusal is blocked, not retried', async () => {
    const rig = makeRuntimeRig({ backoff: { minMs: 60_000, maxMs: 60_000 } });
    await confirmed(rig);
    rig.hub.failNext('readFeed', new HubApiError(503, 'unavailable', 'The Hub is down.'));
    await rig.runtime.call('savesphere.syncNow', {});
    expect(rig.runtime.status()).toMatchObject({ phase: 'error', lastRun: { outcome: 'failed', retryAfterMs: 60_000, stoppedIn: 'feed' } });
    await rig.runtime.call('savesphere.syncNow', {});
    expect(rig.runtime.status()).toMatchObject({ phase: 'idle', lastRun: { outcome: 'ok' } });

    rig.hub.failNext('readFeed', new HubApiError(403, 'forbidden', 'No consent.', 'category-disabled'));
    await rig.runtime.call('savesphere.syncNow', {});
    expect(rig.runtime.status()).toMatchObject({ phase: 'blocked', blockedBy: 'consent', lastRun: { outcome: 'blocked', retryAfterMs: null } });
    const calls = rig.hub.calls.filter((c) => c === 'readFeed').length;
    rig.manager.nudge();
    await new Promise((r) => setTimeout(r, 30));
    // The nudge may start one run (it is a fresh trigger), but a blocked run never loops by itself.
    expect(rig.hub.calls.filter((c) => c === 'readFeed').length).toBeLessThanOrEqual(calls + 1);
  });

  it('maps a Hub consent refusal on enable to consent-required', async () => {
    const rig = makeRuntimeRig();
    rig.hub.enable = async () => { throw new HubApiError(403, 'forbidden', 'No consent.', 'category-disabled'); };
    rig.runtime.start();
    expect(await refusal(rig.runtime.call('savesphere.enable', {}))).toBe('consent-required');
  });
});

describe('disable and wipe', () => {
  it('disable stops replication, turns the category off and keeps the local copy with its unsent edits', async () => {
    const rig = makeRuntimeRig();
    rig.hub.addItem(hubItem('n1'));
    await confirmed(rig);
    rig.manager.set('offline');
    const item = await rig.runtime.call('savesphere.items.create', { title: 'Unsent' });
    rig.manager.set('online');
    rig.hub.calls.length = 0;
    const status = await rig.runtime.call('savesphere.disable', {});
    expect(status).toMatchObject({ phase: 'category-off', categoryEnabled: false, localCopy: { exists: true } });
    expect(rig.sync.categories.savesphere).toBe(false);
    expect(rig.hub.calls).toContain('disable');
    expect(existsSync(dbPath(rig))).toBe(true);
    // No sync runs any more, even on a nudge.
    rig.manager.nudge();
    await new Promise((r) => setTimeout(r, 30));
    expect(rig.hub.calls.filter((c) => c === 'readFeed')).toEqual([]);
    // Re-enabling needs a fresh enable and confirm; the unsent edit is still there and goes up once confirmed.
    rig.sync.setCategories({ savesphere: true });
    expect(rig.runtime.status()).toMatchObject({ phase: 'not-enabled', enabled: false, confirmed: false });
    expect(rig.runtime.status().save).toMatchObject({ state: 'locally-saved' });
    expect(await refusal(rig.runtime.call('savesphere.items.get', { itemId: item.id }))).toBe('not-enabled');
    await rig.runtime.call('savesphere.enable', {});
    expect(await rig.runtime.call('savesphere.items.get', { itemId: item.id })).toMatchObject({ title: 'Unsent' });
    await rig.runtime.call('savesphere.confirm', {});
    await vi.waitFor(() => expect(rig.hub.items.get(item.id)?.title).toBe('Unsent'));
  });

  it('wipe refuses while edits are unsent, then deletes the database and the attachment files', async () => {
    const rig = makeRuntimeRig();
    const bytes = Uint8Array.from({ length: 64 }, (_, i) => i);
    rig.hub.addItem(hubItem('n1'));
    rig.hub.addAttachment(hubAttachment('att1', 'n1', bytes), bytes);
    await confirmed(rig);
    expect(existsSync(blobsPath(rig))).toBe(true);
    rig.manager.set('offline');
    await rig.runtime.call('savesphere.items.create', { title: 'Unsent' });
    expect(await refusal(rig.runtime.call('savesphere.wipe', {}))).toBe('pending-changes');
    expect(existsSync(dbPath(rig))).toBe(true);

    const status = await rig.runtime.call('savesphere.wipe', { discardPending: true });
    expect(status).toMatchObject({ phase: 'not-enabled', localCopy: { exists: false, bytes: 0 } });
    expect(existsSync(dbPath(rig))).toBe(false);
    expect(existsSync(blobsPath(rig))).toBe(false);
    expect(existsSync(path.join(rig.dir, `${REPLICA_DB_FILE}-wal`))).toBe(false);
    expect(await refusal(rig.runtime.call('savesphere.items.list', {}))).toBe('not-enabled');
  });

  it('wipe of a settled replica tells the Hub, and works while the category is off', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    rig.hub.calls.length = 0;
    await rig.runtime.call('savesphere.disable', {});
    rig.hub.calls.length = 0;
    await rig.runtime.call('savesphere.wipe', {});
    expect(rig.hub.calls).toEqual(['disable']);
    expect(existsSync(dbPath(rig))).toBe(false);
  });

  it('wipeAfterAuthorityLoss deletes everything at once, unsent edits and a closed copy included, without calling the Hub', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    rig.manager.set('offline');
    await rig.runtime.call('savesphere.items.create', { title: 'Unsent' });
    rig.hub.calls.length = 0;
    await rig.runtime.wipeAfterAuthorityLoss();
    expect(existsSync(dbPath(rig))).toBe(false);
    expect(rig.hub.calls).toEqual([]);
    expect(rig.runtime.status()).toMatchObject({ phase: 'not-enabled', localCopy: { exists: false } });

    // A copy that is closed (category off) goes the same way.
    const again = makeRuntimeRig({ dir: rig.dir });
    await confirmed(again);
    await again.runtime.call('savesphere.items.create', { title: 'Again' });
    again.runtime.stop();
    const closed = makeRuntimeRig({ dir: rig.dir }, ({ sync }) => { sync.categories.savesphere = false; });
    closed.runtime.start();
    expect(closed.runtime.status().localCopy.exists).toBe(true);
    await closed.runtime.wipeAfterAuthorityLoss();
    expect(existsSync(dbPath(closed))).toBe(false);
  });
});

describe('the local API', () => {
  it('writes metadata edits optimistically with their outbox operations and reports the PD-164 states', async () => {
    const rig = makeRuntimeRig();
    rig.hub.addItem(hubItem('n1', { title: 'Hub title', tags: ['a'] }));
    await confirmed(rig);
    rig.manager.set('offline');
    const edited = await rig.runtime.call('savesphere.items.edit', { itemId: 'n1', patch: { title: 'New title', pinned: true, tags: ['a', 'b'], collectionIds: [] } });
    expect(edited).toMatchObject({ title: 'New title', pinned: true, tags: ['a', 'b'], syncState: 'pending' });
    await rig.runtime.call('savesphere.items.trash', { itemId: 'n1' });
    expect(await rig.runtime.call('savesphere.items.list', {})).toEqual([]);
    expect((await rig.runtime.call('savesphere.items.list', { filter: { trashed: true } })).map((i) => i.id)).toEqual(['n1']);
    await rig.runtime.call('savesphere.items.restore', { itemId: 'n1' });
    // Operations fold: one update (and a trash/restore pair) are waiting.
    expect((await rig.runtime.call('savesphere.ops.list', { states: ['pending'] })).length).toBeGreaterThan(0);
    expect(SAVE_STATES).toContain(rig.runtime.status().save.state);
    expect(rig.runtime.status().save.state).toBe('locally-saved');
    rig.manager.set('online');
    await vi.waitFor(() => expect(rig.runtime.status().save.state).toBe('saved-to-hub'));
    expect(rig.hub.items.get('n1')).toMatchObject({ title: 'New title', pinned: true, tags: ['a', 'b'], trashedAt: null });
    expect(await rig.runtime.call('savesphere.saveStates', {})).toEqual([]);
  });

  it('a refused edit is failed until dismissed, and the replica keeps working', async () => {
    const rig = makeRuntimeRig();
    rig.hub.addItem(hubItem('n1', { title: 'Keep' }));
    await confirmed(rig);
    rig.manager.set('offline');
    await rig.runtime.call('savesphere.items.edit', { itemId: 'n1', patch: { title: 'Refused' } });
    const [op] = await rig.runtime.call('savesphere.ops.list', { states: ['pending'] });
    rig.hub.forced.set(op.opId, { opId: op.opId, status: 'rejected', reason: 'too-large', message: 'No.' } as never);
    rig.manager.set('online');
    await vi.waitFor(() => expect(rig.runtime.status().save.state).toBe('failed'));
    const [state] = await rig.runtime.call('savesphere.saveStates', { itemIds: ['n1'] });
    expect(state).toMatchObject({ state: 'failed', error: 'No.' });
    expect(await rig.runtime.call('savesphere.items.get', { itemId: 'n1' })).toMatchObject({ title: 'Keep' });
    expect(await rig.runtime.call('savesphere.ops.dismiss', { opId: op.opId })).toEqual({ dismissed: true });
    expect(rig.runtime.status().save.state).toBe('saved-to-hub');
  });

  it('stores opaque document updates with derived passages and links, finds them, and returns them for the renderer to apply', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    const note = await rig.runtime.call('savesphere.items.create', { title: 'Doc' });
    const other = await rig.runtime.call('savesphere.items.create', { title: 'Other' });
    rig.manager.set('offline');
    const appended = await rig.runtime.call('savesphere.doc.append', {
      itemId: note.id, update: b64(7, 7, 7), opId: 'u1',
      derived: { passages: [{ blockId: 'b1', kind: 'paragraph', text: 'zebra crossing ahead' }], links: [{ blockId: 'b1', targetItemId: other.id }] },
    });
    expect(appended).toMatchObject({ opId: 'u1', duplicate: false, save: { state: 'locally-saved' } });
    expect(await rig.runtime.call('savesphere.doc.append', { itemId: note.id, update: b64(7, 7, 7), opId: 'u1' })).toMatchObject({ duplicate: true });
    expect(await rig.runtime.call('savesphere.doc.read', { itemId: note.id })).toMatchObject({ pending: [{ opId: 'u1', update: b64(7, 7, 7) }], updates: [], snapshot: null });
    const found = await rig.runtime.call('savesphere.items.search', { q: 'zebra' });
    expect(found.results.map((r) => r.item.id)).toEqual([note.id]);
    expect(found.results[0].snippet?.text).toContain('zebra');
    expect((await rig.runtime.call('savesphere.backlinks.list', { itemId: other.id })).map((b) => b.fromItemId)).toEqual([note.id]);
    expect((await rig.runtime.call('savesphere.links.list', { itemId: note.id })).map((l) => l.toItemId)).toEqual([other.id]);
    expect(await rig.runtime.call('savesphere.doc.stale', {})).toEqual({ itemIds: [] });
    expect(await rig.runtime.call('savesphere.doc.setDerived', { itemId: note.id, derived: { passages: [], links: [] } })).toEqual({ ok: true });
  });

  it('reads and writes comments offline, answering the thread as it now is, and lists the share marks', async () => {
    const rig = makeRuntimeRig();
    rig.hub.addItem(hubItem('n1', { title: 'Commented' }));
    await confirmed(rig);
    rig.manager.set('offline');
    const made = await rig.runtime.call('savesphere.comments.create', { itemId: 'n1', anchor: { kind: 'item' }, body: 'First' });
    const threadId = made.thread!.id;
    expect(made.thread).toMatchObject({ itemId: 'n1', pending: true, comments: [{ body: 'First', mine: true }] });
    await rig.runtime.call('savesphere.comments.reply', { itemId: 'n1', threadId, body: 'Second' });
    expect((await rig.runtime.call('savesphere.comments.setResolved', { itemId: 'n1', threadId, resolved: true })).thread?.resolved).not.toBeNull();
    const [first, second] = (await rig.runtime.call('savesphere.comments.list', { itemId: 'n1' })).threads[0]!.comments;
    expect((await rig.runtime.call('savesphere.comments.edit', { itemId: 'n1', commentId: first!.id, body: 'Edited' })).thread?.comments[0]?.body).toBe('Edited');
    expect((await rig.runtime.call('savesphere.comments.delete', { itemId: 'n1', commentId: second!.id })).thread?.comments).toHaveLength(1);
    expect(await rig.runtime.call('savesphere.comments.delete', { itemId: 'n1', commentId: first!.id })).toEqual({ thread: null });
    expect(await rig.runtime.call('savesphere.marks.list', { kind: 'item', ids: ['n1'] })).toEqual({ marks: [] });
    expect(await refusal(rig.runtime.call('savesphere.comments.reply', { itemId: 'n1', threadId: 'gone', body: 'x' }))).toBe('not-found');
  });

  it('a file item cannot be created on a device, and nothing names a vault item', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    expect(await refusal(rig.runtime.call('savesphere.items.edit', { itemId: 'missing', patch: { title: 'x' } }))).toBe('not-found');
    expect(await refusal(rig.runtime.call('savesphere.items.list', { filter: { type: 'secure-note' } }))).toBe('invalid-params');
    expect(await refusal(rig.runtime.call('savesphere.items.create', { type: 'credential', title: 'x' }))).toBe('invalid-params');
  });

  it('rejects hostile parameters with invalid-params before touching the replica', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    const hostile: Array<[Parameters<typeof rig.runtime.call>[0], unknown]> = [
      ['savesphere.items.get', { itemId: '../x' }], ['savesphere.items.get', {}], ['savesphere.items.get', { itemId: 'a', extra: 1 }], ['savesphere.items.get', null],
      ['savesphere.doc.append', { itemId: 'a', update: 'not base64!' }], ['savesphere.doc.append', { itemId: 'a', update: '' }],
      ['savesphere.doc.append', { itemId: 'a', update: Buffer.alloc(256 * 1024 + 1).toString('base64') }],
      ['savesphere.items.edit', { itemId: 'a', patch: {} }], ['savesphere.items.edit', { itemId: 'a', patch: { title: 5 } }], ['savesphere.budget.set', { budgetBytes: -1 }],
      ['savesphere.items.list', { filter: { limit: 100_000 } }], ['savesphere.attachments.read', { attachmentId: 'a', length: 0 }],
    ];
    for (const [method, params] of hostile) expect(await refusal(rig.runtime.call(method, params)), `${method} ${JSON.stringify(params)}`).toBe('invalid-params');
    expect(await refusal(rig.runtime.call('savesphere.budget.set', { budgetBytes: 1024 }))).toBe('invalid');
  });
});

describe('attachments within the budget', () => {
  const bytes = Uint8Array.from({ length: 100 }, (_, i) => i + 1);

  it('serves a downloaded attachment from the device and fetches an absent one from the Hub on demand, within the budget', async () => {
    const rig = makeRuntimeRig({ limits: { blobsPerRun: 0, feedPageSize: 100 } });
    rig.hub.addItem(hubItem('n1'));
    rig.hub.addAttachment(hubAttachment('att1', 'n1', bytes), bytes);
    await confirmed(rig);
    expect(await rig.runtime.call('savesphere.attachments.list', { itemId: 'n1' })).toMatchObject([{ id: 'att1', size: 100, blob: 'absent' }]);

    const first = await rig.runtime.call('savesphere.attachments.read', { attachmentId: 'att1', start: 10, length: 20 });
    expect(first).toMatchObject({ start: 10, end: 29, size: 100, fetchedFromHub: true, name: 'att1.bin' });
    expect([...Buffer.from(first.base64, 'base64')]).toEqual([...bytes.slice(10, 30)]);
    expect(await rig.runtime.call('savesphere.attachments.list', { itemId: 'n1' })).toMatchObject([{ blob: 'present' }]);

    rig.manager.set('offline');
    const second = await rig.runtime.call('savesphere.attachments.read', { attachmentId: 'att1' });
    expect(second).toMatchObject({ fetchedFromHub: false, start: 0, end: 99 });
    expect([...Buffer.from(second.base64, 'base64')]).toEqual([...bytes]);
    expect(await refusal(rig.runtime.call('savesphere.attachments.read', { attachmentId: 'att1', start: 100 }))).toBe('invalid');
    expect(await refusal(rig.runtime.call('savesphere.attachments.read', { attachmentId: 'nope' }))).toBe('not-found');
  });

  it('says blob-unavailable offline for a file that is not on the device, and refuses a fetch that does not fit the budget', async () => {
    const rig = makeRuntimeRig({ limits: { blobsPerRun: 0, feedPageSize: 100 } });
    rig.hub.addItem(hubItem('n1'));
    rig.hub.addAttachment(hubAttachment('att1', 'n1', bytes), bytes);
    await confirmed(rig);
    rig.manager.set('offline');
    expect(await refusal(rig.runtime.call('savesphere.attachments.read', { attachmentId: 'att1' }))).toBe('blob-unavailable');
    rig.manager.set('online');
    // The smallest budget is 256 MiB: make the file bigger than what is left by faking a huge attachment size.
    rig.hub.addItem(hubItem('n2'));
    const huge = hubAttachment('att2', 'n2', bytesOf(1, 2, 3), { size: 300 * 1024 * 1024 });
    rig.hub.addAttachment(huge, bytesOf(1, 2, 3));
    await rig.runtime.call('savesphere.budget.set', { budgetBytes: 256 * 1024 * 1024 });
    await rig.runtime.call('savesphere.syncNow', {});
    expect(await refusal(rig.runtime.call('savesphere.attachments.read', { attachmentId: 'att2' }))).toBe('blob-unavailable');
  });
});

describe('events', () => {
  it('tells a local write from a Hub-made change, with ids only', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    const changes: SaveSphereLocalChange[] = [];
    const statuses: SaveSphereLocalStatus[] = [];
    rig.runtime.onChange((c) => changes.push(c));
    rig.runtime.onStatus((s) => statuses.push(s));
    const item = await rig.runtime.call('savesphere.items.create', { title: 'Mine' });
    rig.runtime.flush();
    expect(changes.find((c) => c.source === 'local')).toMatchObject({ items: [item.id], itemsTruncated: false, outbox: true });
    expect(JSON.stringify(changes)).not.toContain('Mine');

    changes.length = 0;
    rig.hub.addItem(hubItem('theirs', { title: 'Secret title' }));
    rig.hub.acceptDocUpdates('theirs', [bytesOf(1)]);
    rig.manager.nudge();
    await vi.waitFor(() => expect(changes.some((c) => c.source === 'sync' && c.items.includes('theirs'))).toBe(true));
    await vi.waitFor(() => expect(changes.some((c) => c.source === 'sync' && c.docs.includes('theirs'))).toBe(true));
    expect(changes.filter((c) => c.source === 'local' && c.items.includes('theirs'))).toEqual([]);
    expect(JSON.stringify(changes)).not.toContain('Secret title');
    expect(statuses.length).toBeGreaterThan(0);
  });

  it('emits no status event twice in a row for the same status', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    const keys: string[] = [];
    rig.runtime.onStatus((s) => keys.push(JSON.stringify(s)));
    rig.sync.emit();
    rig.sync.emit();
    for (let i = 1; i < keys.length; i++) expect(keys[i]).not.toBe(keys[i - 1]);
  });

  it('a wipe reports every list as changed', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    const changes: SaveSphereLocalChange[] = [];
    rig.runtime.onChange((c) => changes.push(c));
    await rig.runtime.call('savesphere.wipe', {});
    expect(changes.some((c) => c.itemsTruncated && c.state)).toBe(true);
  });
});

describe('the status vocabulary', () => {
  it('says unavailable, and never deletes, a replica file it cannot open', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    rig.runtime.stop();
    const { writeFileSync } = await import('node:fs');
    writeFileSync(dbPath(rig), 'not a database at all, but long enough to look like a file'.repeat(40));
    const broken = makeRuntimeRig({ dir: rig.dir });
    broken.runtime.start();
    expect(broken.runtime.status()).toMatchObject({ phase: 'unavailable', localCopy: { exists: true } });
    expect(await refusal(broken.runtime.call('savesphere.items.list', {}))).toBe('replica-unavailable');
    expect(existsSync(dbPath(broken))).toBe(true);
  });

  it('is serialisable and never carries a path or a credential', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    const text = JSON.stringify(rig.runtime.status());
    expect(text).not.toContain(rig.dir);
    expect(text).not.toMatch(/token|bearer|password/i);
  });
});

describe('authoring from the desktop (Milestone 1100)', () => {
  it('writes notebooks and links to the replica, and adopts an uploaded file between two syncs', async () => {
    const rig = makeRuntimeRig();
    await confirmed(rig);
    const a = await rig.runtime.call('savesphere.items.create', { title: 'A' });
    const b = await rig.runtime.call('savesphere.items.create', { title: 'B' });
    const book = await rig.runtime.call('savesphere.collections.create', { name: 'Book', parentId: null });
    const inner = await rig.runtime.call('savesphere.collections.create', { name: 'Inner', parentId: book.id });
    expect(await refusal(rig.runtime.call('savesphere.collections.update', { id: book.id, parentId: inner.id }))).toBe('invalid');
    expect(await rig.runtime.call('savesphere.collections.update', { id: inner.id, name: 'Other', parentId: null })).toMatchObject({ name: 'Other', parentId: null, kind: 'notebook' });
    expect((await rig.runtime.call('savesphere.collections.setTrashed', { id: inner.id, trashed: true })).trashedAt).not.toBeNull();

    const link = await rig.runtime.call('savesphere.links.create', { fromItemId: a.id, toItemId: b.id, kind: 'related', label: null });
    expect(link).toMatchObject({ fromItemId: a.id, toItemId: b.id, source: 'manual' });
    expect(await rig.runtime.call('savesphere.links.update', { linkId: link.linkId, label: 'see' })).toMatchObject({ label: 'see' });
    expect(await rig.runtime.call('savesphere.links.remove', { linkId: link.linkId })).toEqual({ removed: true });
    expect(await refusal(rig.runtime.call('savesphere.links.update', { linkId: link.linkId, label: null }))).toBe('not-found');

    const adopted = hubAttachment('att-1', a.id, new Uint8Array([1]));
    const add = vi.fn(async () => adopted);
    Object.assign(rig.hub, { attachUpload: add });
    rig.hub.calls.length = 0;
    expect(await rig.runtime.call('savesphere.attachments.add', { itemId: a.id, uploadId: 'up-1' })).toEqual(adopted);
    expect(add).toHaveBeenCalledWith(a.id, 'up-1');
    expect(rig.hub.calls).toContain('readFeed');
  });
});

describe('PDF annotation layers (Milestone 1104)', () => {
  it('registers a layer once over the Hub, then opens and edits it offline, only as a layer of its own item', async () => {
    const rig = makeRuntimeRig();
    const bytes = bytesOf(64);
    rig.hub.addItem(hubItem('n1'));
    rig.hub.addItem(hubItem('n2'));
    rig.hub.addAttachment(hubAttachment('att1', 'n1', bytes, { mediaType: 'application/pdf' }), bytes);
    await confirmed(rig);
    const docId = `pdf-annotations:att1:${hubAttachment('att1', 'n1', bytes).sha256}`;
    const register = vi.fn(async () => ({ itemId: 'n1', attachmentId: 'att1', docId, sourceSha256: docId.slice(-64), created: true }));
    Object.assign(rig.hub, { ensureAnnotationLayer: register });

    rig.manager.set('offline');
    expect(await refusal(rig.runtime.call('savesphere.annotations.ensure', { itemId: 'n1', attachmentId: 'att1' }))).toBe('unavailable');
    expect(await refusal(rig.runtime.call('savesphere.annotations.ensure', { itemId: 'n2', attachmentId: 'att1' }))).toBe('not-found');
    rig.manager.set('online');
    expect(await rig.runtime.call('savesphere.annotations.ensure', { itemId: 'n1', attachmentId: 'att1' })).toMatchObject({ docId, created: true });

    rig.manager.set('offline');
    expect(await rig.runtime.call('savesphere.annotations.ensure', { itemId: 'n1', attachmentId: 'att1' })).toMatchObject({ docId, created: false });
    expect(register).toHaveBeenCalledTimes(1);
    const update = Buffer.from([1, 2, 3]).toString('base64');
    expect(await rig.runtime.call('savesphere.doc.append', { itemId: 'n1', docId, update })).toMatchObject({ duplicate: false });
    expect((await rig.runtime.call('savesphere.doc.read', { itemId: 'n1', docId }))?.pending).toHaveLength(1);
    expect(await refusal(rig.runtime.call('savesphere.doc.read', { itemId: 'n2', docId }))).toBe('not-found');
    expect(await refusal(rig.runtime.call('savesphere.doc.append', { itemId: 'n2', docId, update }))).toBe('not-found');
  });
});
