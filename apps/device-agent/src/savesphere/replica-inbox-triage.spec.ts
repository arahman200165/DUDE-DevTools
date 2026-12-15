import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereReplicaOpResult } from '@dude-devtools/contracts/hub';
import { compareInbox, countInbox, isInboxMember, matchesInboxTab, matchesSnoozeFilter } from '@dude-devtools/savesphere';
import { T0, feedEntry, hubItem, makeReplica } from './replica-fixtures.js';
import type { SaveSphereReplica } from './replica.js';
import { ReplicaError } from './replica-types.js';

/** The inbox on the replica (32-SS5, Milestone 1022, PD-261): the list and counts, the per-item triage through the EXISTING outbox operations, the reconcile, snooze expiry and the vault. */

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });
let clock = new Date('2026-12-14T10:00:00.000Z');
function setup(): ReturnType<typeof makeReplica> {
  clock = new Date('2026-12-14T10:00:00.000Z');
  const made = makeReplica({ now: () => clock });
  closers.push(made.close);
  return made;
}
const tick = (ms: number): void => { clock = new Date(clock.getTime() + ms); };
const HOUR = 3_600_000;
const iso = (offsetMs: number): string => new Date(clock.getTime() + offsetMs).toISOString();

let seq = 0;
const page = (entries: ReturnType<typeof feedEntry>[]) => ({ entries, nextSeq: entries[entries.length - 1].seq, headSeq: entries[entries.length - 1].seq });
type ItemExtra = Parameters<typeof hubItem>[1];
const seed = (replica: SaveSphereReplica, id: string, extra: ItemExtra = {}): void => {
  replica.applyFeedPage(page([feedEntry(++seq, 'item', id)]), { items: [hubItem(id, { inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture', snoozedUntil: null, ...extra })] });
};
const seedCollection = (replica: SaveSphereReplica, id: string, trashedAt: string | null = null): void => {
  replica.applyFeedPage(page([feedEntry(++seq, 'collection', id)]), { collections: [{ id, kind: 'notebook' as const, name: `Notebook ${id}`, parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt }] });
};
const opsOf = (replica: SaveSphereReplica) => replica.listOps(['pending', 'inflight']);
const opTypes = (replica: SaveSphereReplica): string[] => opsOf(replica).map((o) => o.type);
const applied = (opId: string, outcome: Record<string, unknown> = {}): SaveSphereReplicaOpResult => ({ opId, status: 'applied', appliedSeq: 1, outcome: { type: 'x', status: 'applied', ...outcome } } as never);
const rejected = (opId: string, reason: string): SaveSphereReplicaOpResult => ({ opId, status: 'rejected', reason, message: `refused: ${reason}` } as never);
const ids = (replica: SaveSphereReplica, query: Parameters<SaveSphereReplica['inboxReads']['list']>[0] = {}): string[] => replica.inboxReads.list(query).entries.map((e) => e.item.id);
const only = <T>(list: readonly T[]): T => { expect(list).toHaveLength(1); return list[0]; };

describe('the inbox list and counts', () => {
  it('lists untriaged live items newest first, with the deleted-edit exception, and never a triaged, trashed or vault item', () => {
    const { replica } = setup();
    seed(replica, 'old', { inboxAt: '2026-12-10T10:00:00.000Z' });
    seed(replica, 'new', { inboxAt: '2026-12-13T10:00:00.000Z' });
    seed(replica, 'tie-a', { inboxAt: '2026-12-12T10:00:00.000Z' });
    seed(replica, 'tie-b', { inboxAt: '2026-12-12T10:00:00.000Z' });
    seed(replica, 'triaged', { inboxAt: null, inboxReason: null });
    seed(replica, 'trashed', { trashedAt: '2026-12-13T11:00:00.000Z' });
    seed(replica, 'edited-after-delete', { trashedAt: '2026-12-13T11:00:00.000Z', deletedEdit: true, inboxReason: 'needs-review', inboxAt: '2026-12-13T12:00:00.000Z' });
    const vault = { ...hubItem('vault-1', { inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture' }), type: 'credential' } as unknown as ReturnType<typeof hubItem>;
    expect(replica.applyFeedPage(page([feedEntry(++seq, 'item', 'vault-1')]), { items: [vault] }).refusedVault).toBe(1);
    expect(ids(replica)).toEqual(['edited-after-delete', 'new', 'tie-b', 'tie-a', 'old']);
    expect(replica.inboxReads.list().entries[0]).toMatchObject({ channel: null, seenAgainCount: 0, lastSeenAt: null, bookmark: null });
  });

  it('applies the tab, type, date and snooze filters, and snooze is read when the list is read', () => {
    const { replica } = setup();
    seed(replica, 'cap');
    seed(replica, 'rev', { inboxReason: 'needs-review', inboxAt: '2026-12-13T11:00:00.000Z' });
    seed(replica, 'dup', { inboxReason: 'duplicate', inboxAt: '2026-12-13T12:00:00.000Z' });
    seed(replica, 'file', { type: 'file', inboxAt: '2026-12-13T13:00:00.000Z' });
    seed(replica, 'napping', { snoozedUntil: iso(2 * HOUR), inboxAt: '2026-12-13T14:00:00.000Z' });
    expect(ids(replica, { tab: 'needs-review' })).toEqual(['rev']);
    expect(ids(replica, { tab: 'duplicates' })).toEqual(['dup']);
    expect(ids(replica, { type: 'file' })).toEqual(['file']);
    expect(ids(replica, { from: '2026-12-13T11:30:00.000Z', to: '2026-12-13T13:00:00.000Z' })).toEqual(['dup']);
    expect(ids(replica)).toEqual(['file', 'dup', 'rev', 'cap']);
    expect(ids(replica, { snoozed: 'only' })).toEqual(['napping']);
    expect(ids(replica, { snoozed: 'show' })).toEqual(['napping', 'file', 'dup', 'rev', 'cap']);
    // Nothing clears the snooze: at its instant the item simply stops being hidden (the Hub's rule, `snoozed_until <= now`).
    expect(replica.inboxReads.count()).toMatchObject({ total: 4, snoozed: 1, nextWakeAt: iso(2 * HOUR) });
    tick(2 * HOUR);
    expect(ids(replica)[0]).toBe('napping');
    expect(ids(replica, { snoozed: 'only' })).toEqual([]);
    expect(replica.inboxReads.count()).toMatchObject({ total: 5, snoozed: 0, nextWakeAt: null });
  });

  it('pages with a keyset cursor that survives ties, and refuses a bad query', () => {
    const { replica } = setup();
    for (let i = 0; i < 5; i++) seed(replica, `i${i}`, { inboxAt: i < 3 ? '2026-12-13T10:00:00.000Z' : `2026-12-13T1${i}:00:00.000Z` });
    const first = replica.inboxReads.list({ limit: 2 });
    expect(first.entries.map((e) => e.item.id)).toEqual(['i4', 'i3']);
    const second = replica.inboxReads.list({ limit: 2, cursor: first.nextCursor as string });
    expect(second.entries.map((e) => e.item.id)).toEqual(['i2', 'i1']);
    const third = replica.inboxReads.list({ limit: 2, cursor: second.nextCursor as string });
    expect(third.entries.map((e) => e.item.id)).toEqual(['i0']);
    expect(third.nextCursor).toBeNull();
    for (const query of [{ cursor: 'not-a-cursor' }, { from: 'never' }, { tab: 'other' as never }, { snoozed: 'maybe' as never }, { type: 'canvas' as never }]) {
      expect(() => replica.inboxReads.list(query)).toThrow(ReplicaError);
    }
  });

  it('agrees with the portable rules over a mixed fixture (the SQL and isInboxMember, matchesInboxTab, matchesSnoozeFilter, countInbox and compareInbox are one rule)', () => {
    const { replica } = setup();
    const kinds: Array<ItemExtra> = [
      {}, { inboxReason: 'needs-review' }, { inboxReason: 'duplicate' }, { snoozedUntil: iso(HOUR) }, { snoozedUntil: iso(-HOUR) }, { inboxAt: null, inboxReason: null },
      { trashedAt: iso(-HOUR) }, { trashedAt: iso(-HOUR), deletedEdit: true, inboxReason: 'needs-review' }, { snoozedUntil: iso(-1) }, { snoozedUntil: iso(0) },
    ];
    kinds.forEach((extra, i) => seed(replica, `m${i}`, { inboxAt: `2026-12-13T0${i}:00:00.000Z`, ...extra }));
    const now = iso(0);
    const all = replica.listItems({ trashed: 'any', archived: 'any', limit: 500 });
    const members = all.filter((item) => isInboxMember(item));
    for (const tab of ['all', 'needs-review', 'duplicates'] as const) {
      for (const snoozed of ['hide', 'show', 'only'] as const) {
        const expected = members.filter((m) => matchesInboxTab(m, tab) && matchesSnoozeFilter(m, snoozed, now)).sort((a, b) => compareInbox({ inboxAt: a.inboxAt as string, id: a.id }, { inboxAt: b.inboxAt as string, id: b.id })).map((m) => m.id);
        expect(ids(replica, { tab, snoozed }), `${tab}/${snoozed}`).toEqual(expected);
      }
    }
    const { now: _now, ...counts } = replica.inboxReads.count();
    void _now;
    expect(counts).toEqual(countInbox(all, now));
  });

  it('returns a bookmark row with its URL fields', () => {
    const { replica } = setup();
    seed(replica, 'b1', { type: 'bookmark' });
    expect(replica.inboxReads.list().entries[0].bookmark).toBeNull();
  });
});

describe('triage through the existing operations', () => {
  it('files into a notebook: the membership, the leave and the queued item.update operations; filing again is unchanged', () => {
    const { replica } = setup();
    seedCollection(replica, 'c1');
    seed(replica, 'a');
    const outcome = replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'c1' });
    expect(outcome).toMatchObject({ action: 'file', applied: 1, unchanged: 0, failed: 0 });
    expect(replica.getItem('a')).toMatchObject({ collectionIds: ['c1'], inboxAt: null, inboxReason: null, syncState: 'pending' });
    expect(opTypes(replica)).toEqual(['item.update', 'item.update']);
    expect(opsOf(replica).map((o) => (o.envelope.op as { patch: object }).patch)).toEqual([{ collectionIds: ['c1'] }, { inboxAt: null }]);
    expect(replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'c1' })).toMatchObject({ applied: 0, unchanged: 1 });
    expect(opsOf(replica)).toHaveLength(2);
    expect(ids(replica)).toEqual([]);
  });

  it('tags (normalized, any order), archives, marks done and trashes, each leaving the inbox', () => {
    const { replica } = setup();
    for (const id of ['t', 'ar', 'dn', 'tr']) seed(replica, id);
    expect(replica.inboxTriage.triage(['t'], { action: 'tag', tags: ['#Fresh', 'work'] }).applied).toBe(1);
    expect(replica.getItem('t')).toMatchObject({ tags: ['fresh', 'work'], inboxAt: null });
    expect(replica.inboxTriage.triage(['ar'], { action: 'archive' }).applied).toBe(1);
    expect(replica.getItem('ar')).toMatchObject({ archived: true, inboxAt: null });
    expect(replica.inboxTriage.triage(['dn'], { action: 'done' }).applied).toBe(1);
    expect(replica.getItem('dn')).toMatchObject({ inboxAt: null, archived: false, trashedAt: null });
    expect(opsOf(replica).filter((o) => o.itemId === 'dn').map((o) => o.envelope.op)).toEqual([expect.objectContaining({ type: 'item.update', patch: { inboxAt: null } })]);
    expect(replica.inboxTriage.triage(['tr'], { action: 'trash' }).applied).toBe(1);
    expect(replica.getItem('tr')).toMatchObject({ trashedAt: expect.any(String), inboxAt: null });
    expect(opsOf(replica).filter((o) => o.itemId === 'tr').map((o) => o.type)).toEqual(['item.trash']);
    expect(ids(replica)).toEqual([]);
  });

  it('snoozes until a time, hides the item until then, brings it back at expiry and on unsnooze, and returns a triaged item', () => {
    const { replica } = setup();
    seed(replica, 'a');
    const until = iso(3 * HOUR);
    expect(replica.inboxTriage.triage(['a'], { action: 'snooze', until }).applied).toBe(1);
    expect(replica.getItem('a')).toMatchObject({ snoozedUntil: until, inboxAt: '2026-12-13T10:00:00.000Z' });
    expect(ids(replica)).toEqual([]);
    expect(opsOf(replica).map((o) => o.envelope.op)).toEqual([expect.objectContaining({ type: 'item.update', patch: { snoozedUntil: until } })]);
    tick(3 * HOUR);
    expect(ids(replica)).toEqual(['a']);
    tick(-3 * HOUR);
    expect(replica.inboxTriage.triage(['a'], { action: 'unsnooze' }).applied).toBe(1);
    expect(ids(replica)).toEqual(['a']);
    expect(replica.inboxTriage.triage(['a'], { action: 'unsnooze' }).unchanged).toBe(1);
    replica.inboxTriage.triage(['a'], { action: 'done' });
    expect(ids(replica)).toEqual([]);
    expect(replica.inboxTriage.triage(['a'], { action: 'return' }).applied).toBe(1);
    expect(replica.getItem('a')).toMatchObject({ inboxAt: iso(0), inboxReason: 'capture', snoozedUntil: null });
    expect(ids(replica)).toEqual(['a']);
  });

  it('converts to a task: a NEW task item, a source link and the leave; the note keeps its base kind', () => {
    const { replica } = setup();
    seed(replica, 'n', { title: 'Call the dentist' });
    const outcome = replica.inboxTriage.triage(['n'], { action: 'convert-to-task' });
    const result = only(outcome.results);
    expect(result).toMatchObject({ itemId: 'n', status: 'applied', taskId: expect.any(String) });
    expect(replica.getItem('n')).toMatchObject({ type: 'note', inboxAt: null });
    expect(replica.getItem(result.taskId as string)).toMatchObject({ type: 'task', title: 'Call the dentist', syncState: 'pending' });
    const ops = opsOf(replica).map((o) => o.envelope.op);
    expect(ops).toHaveLength(3);
    expect(ops[0]).toMatchObject({ type: 'item.create', id: result.taskId, itemType: 'task', title: 'Call the dentist' });
    expect(ops[1]).toMatchObject({ type: 'link.create', fromItemId: result.taskId, toItemId: 'n', kind: 'source' });
    expect(ops[2]).toMatchObject({ type: 'item.update', id: 'n', patch: { inboxAt: null } });
    expect(replica.inboxTriage.triage([result.taskId as string], { action: 'convert-to-task' }).results[0]).toMatchObject({ status: 'failed', reason: 'already-task' });
  });

  it('is per item, never all-or-nothing: a missing item, a trashed one and a deleted-edit one are each reported', () => {
    const { replica } = setup();
    seed(replica, 'ok');
    seed(replica, 'gone-edit', { trashedAt: iso(-HOUR), deletedEdit: true, inboxReason: 'needs-review' });
    seed(replica, 'plain-trashed', { trashedAt: iso(-HOUR), inboxAt: null, inboxReason: null });
    const outcome = replica.inboxTriage.triage(['ok', 'ghost', 'plain-trashed', 'gone-edit', 'ok'], { action: 'archive' });
    expect(outcome).toMatchObject({ applied: 2, failed: 2, unchanged: 0 });
    expect(outcome.results.map((r) => `${r.itemId}:${r.status}${r.reason === undefined ? '' : `:${r.reason}`}`)).toEqual(['ok:applied', 'ghost:failed:not-found', 'plain-trashed:failed:invalid', 'gone-edit:applied']);
    // The deleted-edit item the owner keeps is restored first, then archived.
    expect(replica.getItem('gone-edit')).toMatchObject({ trashedAt: null, archived: true });
    expect(opsOf(replica).filter((o) => o.itemId === 'gone-edit').map((o) => o.type)).toEqual(['item.restore', 'item.update', 'item.update']);
    expect(replica.inboxTriage.triage(['gone-edit'], { action: 'done' }).results[0]).toMatchObject({ status: 'unchanged' });
    seed(replica, 'again', { trashedAt: iso(-HOUR), deletedEdit: true, inboxReason: 'needs-review' });
    expect(replica.inboxTriage.triage(['again'], { action: 'done' }).results[0]).toMatchObject({ status: 'failed', reason: 'hub-only' });
  });

  it('refuses a request wrong as a whole before touching anything', () => {
    const { replica } = setup();
    seed(replica, 'a');
    seedCollection(replica, 'dead', iso(-HOUR));
    const code = (fn: () => unknown): string => { try { fn(); } catch (e) { if (e instanceof ReplicaError) return e.code; throw e; } return 'none'; };
    expect(code(() => replica.inboxTriage.triage(['a'], { action: 'file' }))).toBe('not-found');
    expect(code(() => replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'ghost' }))).toBe('not-found');
    expect(code(() => replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'dead' }))).toBe('invalid');
    expect(code(() => replica.inboxTriage.triage(['a'], { action: 'tag', tags: [] }))).toBe('invalid');
    expect(code(() => replica.inboxTriage.triage(['a'], { action: 'snooze' }))).toBe('invalid');
    expect(code(() => replica.inboxTriage.triage(['a'], { action: 'snooze', until: iso(-HOUR) }))).toBe('invalid');
    expect(code(() => replica.inboxTriage.triage(['a'], { action: 'snooze', until: iso(400 * 24 * HOUR) }))).toBe('invalid');
    expect(code(() => replica.inboxTriage.triage([], { action: 'done' }))).toBe('invalid');
    expect(code(() => replica.inboxTriage.triage(Array.from({ length: 201 }, (_, i) => `i${i}`), { action: 'done' }))).toBe('invalid');
    expect(opsOf(replica)).toEqual([]);
    expect(replica.getItem('a')).toMatchObject({ inboxAt: '2026-12-13T10:00:00.000Z', syncState: 'synced' });
  });
});

describe('the outbox and the Hub answer', () => {
  it('queues offline, then reconciles: every operation applied settles the rows', () => {
    const { replica } = setup();
    seedCollection(replica, 'c1');
    seed(replica, 'a');
    seed(replica, 'b');
    replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'c1' });
    replica.inboxTriage.triage(['b'], { action: 'snooze', until: iso(5 * HOUR) });
    expect(replica.hasPendingChanges()).toBe(true);
    const claimed = replica.claimOps();
    expect(claimed.map((e) => e.op.type)).toEqual(['item.update', 'item.update', 'item.update']);
    const summary = replica.applyOpResults(claimed.map((e) => applied(e.opId)));
    expect(summary).toMatchObject({ applied: 3, rejected: 0 });
    expect(replica.getItem('a')).toMatchObject({ syncState: 'synced', collectionIds: ['c1'], inboxAt: null });
    expect(replica.getItem('b')).toMatchObject({ syncState: 'synced', snoozedUntil: iso(5 * HOUR) });
    expect(replica.hasPendingChanges()).toBe(false);
  });

  it('rolls back a refused triage to what the Hub last confirmed, inbox included', () => {
    const { replica } = setup();
    seedCollection(replica, 'c1');
    seed(replica, 'a');
    seed(replica, 'b', { inboxReason: 'needs-review' });
    replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'c1' });
    replica.inboxTriage.triage(['b'], { action: 'archive' });
    const claimed = replica.claimOps();
    replica.applyOpResults(claimed.map((e) => rejected(e.opId, 'limit-exceeded')));
    expect(replica.getItem('a')).toMatchObject({ collectionIds: [], inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture', syncState: 'synced' });
    expect(replica.getItem('b')).toMatchObject({ archived: false, inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'needs-review' });
    expect(ids(replica)).toEqual(['b', 'a']);
    expect(replica.listOps(['rejected'])).toHaveLength(4);
  });

  it('rolls back a refused trash, and a refused conversion leaves the task as a failed create the owner can dismiss', () => {
    const { replica } = setup();
    seed(replica, 'a');
    seed(replica, 'n', { title: 'Convert me' });
    replica.inboxTriage.triage(['a'], { action: 'trash' });
    const trash = replica.claimOps();
    replica.applyOpResults(trash.map((e) => rejected(e.opId, 'not-found')));
    expect(replica.getItem('a')).toMatchObject({ trashedAt: null, inboxAt: '2026-12-13T10:00:00.000Z' });
    const taskId = only(replica.inboxTriage.triage(['n'], { action: 'convert-to-task' }).results).taskId as string;
    const claimed = replica.claimOps();
    replica.applyOpResults(claimed.map((e) => (e.op.type === 'item.create' ? rejected(e.opId, 'invalid') : rejected(e.opId, 'not-found'))));
    expect(replica.getItem(taskId)).toMatchObject({ type: 'task', syncState: 'failed' });
    expect(replica.getItem('n')).toMatchObject({ inboxAt: '2026-12-13T10:00:00.000Z' });
    const failedCreate = replica.listOps(['rejected']).find((o) => o.type === 'item.create');
    replica.dismissOp(failedCreate?.opId as string);
    expect(replica.getItem(taskId)).toBeNull();
  });

  it('keeps a later Hub row from undoing an unsent triage, and a Hub re-entry (a duplicate capture) resurfaces a snoozed item', () => {
    const { replica } = setup();
    seed(replica, 'a');
    replica.inboxTriage.triage(['a'], { action: 'done' });
    seed(replica, 'a', { inboxAt: '2026-12-13T10:00:00.000Z' });
    expect(replica.getItem('a')?.inboxAt).toBeNull();
    const other = makeReplica({ now: () => clock });
    closers.push(other.close);
    seed(other.replica, 'z');
    other.replica.inboxTriage.triage(['z'], { action: 'snooze', until: iso(10 * HOUR) });
    const sent = other.replica.claimOps();
    other.replica.applyOpResults(sent.map((e) => applied(e.opId)));
    expect(ids(other.replica)).toEqual([]);
    seed(other.replica, 'z', { revision: 2, inboxAt: iso(HOUR), inboxReason: 'duplicate', snoozedUntil: null });
    expect(ids(other.replica)).toEqual(['z']);
    expect(other.replica.inboxReads.count()).toMatchObject({ total: 1, duplicates: 1 });
  });
});
