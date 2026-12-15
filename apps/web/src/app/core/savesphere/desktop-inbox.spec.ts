import { describe, expect, it, vi } from 'vitest';
import { createDesktopInbox, localInboxEntryToHub, outcomeToBulk } from './desktop-inbox';
import { SaveSphereError } from './savesphere.port';

const AT = '2026-12-14T10:00:00.000Z';
const ok = <T>(result: T) => Promise.resolve({ ok: true as const, result });
const refused = (code: string) => Promise.resolve({ ok: false as const, error: { code, message: 'secret detail' } });
const local = (id: string, extra: Record<string, unknown> = {}) => ({
  id, type: 'note', title: id, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: AT, updatedAt: AT, collectionIds: [], tags: [],
  deletedEdit: false, conflictOf: null, createdByDevice: null, syncState: 'synced', inboxAt: AT, inboxReason: 'capture', snoozedUntil: null, ...extra,
});
const outcome = (action: string, results: Array<Record<string, unknown>>) => ({
  action, results, applied: results.filter((r) => r['status'] === 'applied').length, unchanged: results.filter((r) => r['status'] === 'unchanged').length, failed: results.filter((r) => r['status'] === 'failed').length,
});
const make = (methods: Record<string, unknown>) => createDesktopInbox(() => methods as never);

describe('desktop inbox adapter (Milestone 1022)', () => {
  it('maps a replica entry to the Hub shape: the inbox fields, no channel, no seen-again count', () => {
    const entry = localInboxEntryToHub({ item: local('a', { inboxReason: 'duplicate', snoozedUntil: '2026-12-20T09:00:00.000Z' }) as never, channel: null, seenAgainCount: 0, lastSeenAt: null, bookmark: null });
    expect(entry).toMatchObject({ channel: null, seenAgainCount: 0, lastSeenAt: null, bookmark: null, item: { id: 'a', inboxAt: AT, inboxReason: 'duplicate', snoozedUntil: '2026-12-20T09:00:00.000Z' } });
    // A row from an older Agent without the fields reads as "not in the inbox".
    expect(localInboxEntryToHub({ item: local('b', { inboxAt: undefined, inboxReason: undefined, snoozedUntil: undefined }) as never, channel: null, seenAgainCount: 0, lastSeenAt: null, bookmark: null }).item).toMatchObject({ inboxAt: null, inboxReason: null, snoozedUntil: null });
  });

  it('lists with the tab, type, snooze, date and paging filters and drops the source channel the replica does not have', async () => {
    const listInbox = vi.fn(() => ok({ entries: [{ item: local('a'), channel: null, seenAgainCount: 0, lastSeenAt: null, bookmark: null }], nextCursor: 'c1', now: AT }));
    const page = await make({ listInbox }).list({ tab: 'needs-review', type: 'note', channel: 'quick', snoozed: 'only', from: AT, to: AT, limit: 50, cursor: 'c0' });
    expect(listInbox).toHaveBeenCalledWith({ tab: 'needs-review', type: 'note', snoozed: 'only', from: AT, to: AT, limit: 50, cursor: 'c0' });
    expect(page.nextCursor).toBe('c1');
    expect(page.entries.map((e) => e.item.id)).toEqual(['a']);
    await make({ listInbox }).list();
    expect(listInbox).toHaveBeenLastCalledWith({});
    // A type the replica's inbox has no meaning for is not sent.
    await make({ listInbox }).list({ type: 'canvas' as never });
    expect(listInbox).toHaveBeenLastCalledWith({});
  });

  it('counts without the Agent\'s clock', async () => {
    expect(await make({ inboxCount: () => ok({ total: 3, needsReview: 1, duplicates: 1, snoozed: 2, nextWakeAt: AT, now: AT }) }).count()).toEqual({ total: 3, needsReview: 1, duplicates: 1, snoozed: 2, nextWakeAt: AT });
  });

  it('triages each action with its own fields, and says per item what happened with closed reasons', async () => {
    const triageInbox = vi.fn((p: { action: string }) => ok(outcome(p.action, [
      { itemId: 'a', status: 'applied' }, { itemId: 'b', status: 'unchanged' }, { itemId: 'c', status: 'failed', reason: 'hub-only', message: 'x' }, { itemId: 'd', status: 'failed', reason: 'already-task' },
      { itemId: 'e', status: 'failed', reason: 'not-found' }, { itemId: 'f', status: 'failed', reason: 'something-new' },
    ])));
    const inbox = make({ triageInbox });
    const done = await inbox.triage({ itemIds: ['a', 'b'], action: 'file', collectionId: 'col1' });
    expect(triageInbox).toHaveBeenCalledWith({ itemIds: ['a', 'b'], action: 'file', collectionId: 'col1' });
    expect(done).toMatchObject({ applied: 1, unchanged: 1, failed: 4 });
    expect(done.results.map((r) => [r.itemId, r.status, r.reason])).toEqual([
      ['a', 'applied', undefined], ['b', 'unchanged', undefined], ['c', 'failed', 'unavailable'], ['d', 'failed', 'type-immutable'], ['e', 'failed', 'not-found'], ['f', 'failed', 'invalid'],
    ]);
    await inbox.triage({ itemIds: ['a'], action: 'tag', tags: ['x', 'y'] });
    expect(triageInbox).toHaveBeenLastCalledWith({ itemIds: ['a'], action: 'tag', tags: ['x', 'y'] });
    await inbox.snooze({ itemIds: ['a'], until: '2026-12-20T09:00:00.000Z' });
    expect(triageInbox).toHaveBeenLastCalledWith({ itemIds: ['a'], action: 'snooze', until: '2026-12-20T09:00:00.000Z' });
    await inbox.snooze({ itemIds: ['a'], until: null });
    expect(triageInbox).toHaveBeenLastCalledWith({ itemIds: ['a'], action: 'unsnooze' });
    await inbox.convertToTask({ itemIds: ['a'] });
    expect(triageInbox).toHaveBeenLastCalledWith({ itemIds: ['a'], action: 'convert-to-task' });
  });

  it('never lets a message from the Agent through, and a missing method or a broken call is a fixed refusal', async () => {
    const error = await make({ triageInbox: () => refused('invalid') }).triage({ itemIds: ['a'], action: 'done' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaveSphereError);
    expect(error).toMatchObject({ kind: 'rejected', message: expect.not.stringContaining('secret') });
    await expect(make({ triageInbox: () => refused('not-enabled') }).triage({ itemIds: ['a'], action: 'done' })).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(make({}).count()).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringContaining('not available in this build') });
    await expect(createDesktopInbox(() => undefined).list()).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(make({ inboxCount: () => Promise.reject(new Error('ipc')) }).count()).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('names a convert-to-task outcome with a Hub action the store never reads', () => {
    expect(outcomeToBulk({ action: 'convert-to-task', results: [{ itemId: 'a', status: 'applied', taskId: 't' }], applied: 1, unchanged: 0, failed: 0 })).toEqual({
      action: 'done', results: [{ itemId: 'a', status: 'applied' }], applied: 1, unchanged: 0, failed: 0,
    });
  });
});
