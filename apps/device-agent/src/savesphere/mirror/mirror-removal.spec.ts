import { afterEach, describe, expect, it } from 'vitest';
import type { MirrorJournalRecord } from '@dude-devtools/contracts';
import { cleanupTemp, openReady, tempDir } from '../../testing/test-utils.js';
import { bytesOf, feedEntry, hubAttachment, hubItem, makeReplica } from '../replica-fixtures.js';
import { createMirrorRuntime } from './mirror-runtime.js';
import { removedItemsAmong } from './removed-items.js';

/**
 * What proves to the Markdown mirror that an item was moved to the vault or purged (32-SS6, Milestone 1116): a delete row of the Hub's feed, and nothing else. A replica that is partial, rebuilding,
 * resynchronizing or over its budget merely does not hold an item, which proves nothing.
 */
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); cleanupTemp(); });

const A = 'item-0000000a';
const B = 'item-0000000b';
const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);
const row = (itemId: string, over: Partial<MirrorJournalRecord> = {}): MirrorJournalRecord => ({
  itemId, path: `Notes/${itemId}.md`, textHash: SHA, frontMatterRaw: null, writtenAt: 1, state: 'written', reason: null, conflictPath: null, conflictHash: null, ...over,
});
const page = (entries: ReturnType<typeof feedEntry>[]) => ({ entries, nextSeq: entries[entries.length - 1]!.seq, headSeq: entries[entries.length - 1]!.seq });

function rig() {
  const { replica, close } = makeReplica();
  closers.push(close);
  const store = openReady(tempDir());
  const runtime = createMirrorRuntime({ db: store.db, deviceId: () => 'device-1', now: () => 5000, readReplica: (fn) => fn(replica.db) });
  const removed = (...ids: string[]): string[] => [...removedItemsAmong(replica.db, ids)];
  const hold = () => replica.applyFeedPage(page([feedEntry(1, 'item', A), feedEntry(2, 'item', B)]), { items: [hubItem(A), hubItem(B)] });
  return { replica, runtime, removed, hold };
}

describe('proof of a permanent removal', () => {
  it('is a delete row of the Hub feed, even for an item this copy never held', () => {
    const r = rig();
    r.hold();
    r.replica.applyFeedPage(page([feedEntry(3, 'item', A, 'delete', 0), feedEntry(4, 'item', 'item-never-held', 'delete', 0)]), {});
    expect(r.removed(A, B, 'item-never-held')).toEqual([A, 'item-never-held']);
  });

  it('is not an item that is missing: a fresh, partial or rebuilt copy', () => {
    const r = rig();
    expect(r.removed(A)).toEqual([]);
    r.hold();
    r.replica.reset({ discardPending: true });
    expect(r.replica.getItem(A)).toBeNull();
    expect(r.removed(A, B)).toEqual([]);
  });

  it('is not a resync after an expired cursor; the delete row read afterwards is', () => {
    const r = rig();
    r.hold();
    r.replica.resync([{ kind: 'item', id: A }, { kind: 'item', id: B }]);
    expect(r.replica.getItem(A)).toBeNull();
    expect(r.removed(A, B)).toEqual([]);
    r.replica.applyFeedPage(page([feedEntry(9, 'item', A, 'delete', 0)]), {});
    expect(r.removed(A, B)).toEqual([A]);
  });

  it('is not an attachment blob dropped for the size budget', () => {
    const r = rig();
    const bytes = bytesOf(1, 2, 3);
    r.replica.applyFeedPage(page([feedEntry(1, 'item', A), feedEntry(2, 'attachment', 'att-1')]), { items: [hubItem(A)], attachments: [hubAttachment('att-1', A, bytes)] });
    r.replica.setBudget(268435456);
    expect(r.removed(A)).toEqual([]);
  });

  it('survives a rebuild of the copy, and ends if the Hub sends the item again', () => {
    const r = rig();
    r.hold();
    r.replica.applyFeedPage(page([feedEntry(3, 'item', A, 'delete', 0)]), {});
    r.replica.reset({ discardPending: true });
    expect(r.removed(A)).toEqual([A]);
    r.replica.applyFeedPage(page([feedEntry(1, 'item', A)]), { items: [hubItem(A)] });
    expect(r.removed(A)).toEqual([]);
  });
});

describe('the journal rows of removed items', () => {
  it('lists only proven removals, with what another live item shares, and pages over them', async () => {
    const r = rig();
    const shared = { path: 'Notes/_attachments/shared.png', hash: SHA2 };
    const own = { path: 'Notes/_attachments/own.png', hash: SHA2 };
    await r.runtime.call('mirror.journal.record', { grantId: 'grant-1', entries: [row(A, { files: [shared, own] }), row(B, { files: [shared] })] });
    r.hold();
    expect(await r.runtime.call('mirror.journal.removed', { grantId: 'grant-1', after: null, limit: 200 })).toEqual({ entries: [], next: null });
    r.replica.applyFeedPage(page([feedEntry(3, 'item', A, 'delete', 0)]), {});
    const first = await r.runtime.call('mirror.journal.removed', { grantId: 'grant-1', after: null, limit: 1 });
    expect(first).toEqual({ entries: [{ ...row(A, { files: [shared, own] }), shared: [shared.path] }], next: A });
    expect(await r.runtime.call('mirror.journal.removed', { grantId: 'grant-1', after: first.next, limit: 1 })).toEqual({ entries: [], next: null });
    expect(await r.runtime.call('mirror.items.removed', { itemIds: [A, B] })).toEqual({ itemIds: [A] });
  });

  it('only ever adds to the files of a row, keeping a conflict copy it no longer names', async () => {
    const r = rig();
    await r.runtime.call('mirror.journal.record', { grantId: 'grant-1', entries: [row(A, { state: 'needs-attention', reason: 'edited-outside', conflictPath: 'Notes/c1.md', conflictHash: SHA2, files: [{ path: 'Notes/a.png', hash: SHA }] })] });
    await r.runtime.call('mirror.journal.record', { grantId: 'grant-1', entries: [row(A, { files: [{ path: 'Notes/a.png', hash: SHA2 }] })] });
    expect(await r.runtime.call('mirror.journal.lookup', { grantId: 'grant-1', itemIds: [A] })).toMatchObject([{ files: [{ path: 'Notes/a.png', hash: SHA2 }, { path: 'Notes/c1.md', hash: SHA2 }] }]);
    await expect(r.runtime.call('mirror.journal.record', { grantId: 'grant-1', entries: [row(A, { files: [{ path: '../x', hash: SHA }] })] })).rejects.toMatchObject({ code: 'invalid-params' });
  });

  it('without an open replica nothing is known to be removed', async () => {
    const store = openReady(tempDir());
    const runtime = createMirrorRuntime({ db: store.db, deviceId: () => 'device-1' });
    await runtime.call('mirror.journal.record', { grantId: 'grant-1', entries: [row(A)] });
    expect(await runtime.call('mirror.journal.removed', { grantId: 'grant-1', after: null, limit: 10 })).toEqual({ entries: [], next: null });
  });
});
