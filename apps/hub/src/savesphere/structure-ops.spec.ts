import { afterEach, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereReplicaOpOutcome, SaveSphereReplicaOpsRequest } from '@dude-devtools/contracts/hub';
import { journalItemId } from '@dude-devtools/savesphere';
import { createDocServices } from './docs/wire.js';
import type { MetadataOpEnvelope } from './metadata-ops.js';
import { createCardsService } from './srs/cards-service.js';
import type { CardsService } from './srs/cards-service.js';
import { fail, openStructureFixture } from './structure/structure-fixture.js';
import type { StructureOp } from './structure-ops.js';

/**
 * The structure operations of a replica (32-SS5, Milestone 1021): each is applied through the ordinary Hub service of its entity, exactly once per `(device, opId)`, and a merge is an applied operation whose outcome says
 * how it landed. Per operation: applied, replayed under the same op id (`duplicate`), merged or unchanged under a second op, refused with its closed code (and no `applied_ops` row), and the vault (no `items` row, so `not-found`).
 */
const OWNER_KEY = 'owner-1';
interface Rig { fx: ReturnType<typeof openStructureFixture>; cards: CardsService; docs: ReturnType<typeof createDocServices> }
const rigs: Rig[] = [];
afterEach(() => { for (const rig of rigs.splice(0)) { rig.docs.dispose(); rig.fx.close(); } });

function open(): Rig {
  const fx = openStructureFixture();
  const docs = createDocServices({ ctx: fx.ctx, links: fx.links, scheduler: { after: () => () => {} } });
  fx.bindDocs({ ensureDoc: (itemId) => docs.ensureDoc(itemId), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const cards = createCardsService(fx.ctx, { items: fx.items, collections: fx.collections, links: fx.links, itemProperties: fx.structure.itemProperties, docs });
  const rig = { fx, cards, docs };
  rigs.push(rig);
  return rig;
}

let n = 0;
const uid = (): string => `0199abcd-ef01-7123-8abc-${String(++n).padStart(12, '0')}`;
const iso = (rig: Rig): string => new Date(rig.fx.now()).toISOString();
const A = 'device-a';
const B = 'device-b';

function apply(rig: Rig, deviceId: string, opId: string, op: StructureOp, at = iso(rig), context: { ownerKey?: string } = { ownerKey: OWNER_KEY }) {
  const envelope = { opId, at, op } as MetadataOpEnvelope;
  // The wire schema accepts exactly what the applier is handed.
  expect(Value.Check(SaveSphereReplicaOpsRequest, { ops: [envelope] }), JSON.stringify(op)).toBe(true);
  const result = rig.fx.ops.apply(deviceId, envelope, { ...context, cards: rig.cards });
  if (!result.replayed) expect(Value.Check(SaveSphereReplicaOpOutcome, result.value), JSON.stringify(result.value)).toBe(true);
  return result;
}
const outcome = (result: ReturnType<typeof apply>) => (result.replayed ? undefined : result.value);
const appliedOps = (rig: Rig): number => (rig.fx.db.prepare('SELECT COUNT(*) AS n FROM applied_ops').get() as { n: number }).n;
const rows = (rig: Rig, sql: string, ...params: string[]): any[] => rig.fx.db.prepare(sql).all(...params) as any[];
const task = (rig: Rig, title = 'T'): string => rig.fx.items.create({ type: 'task', title }, rig.fx.owner).id;
const valueOf = (rig: Rig, itemId: string, propertyId: string): unknown => rig.fx.structure.itemProperties.get(itemId).values.find((v) => v.propertyId === propertyId)?.value ?? null;
const write = (rig: Rig, itemId: string, propertyId: string, value: unknown): void => {
  const current = rig.fx.structure.itemProperties.get(itemId).values.find((x) => x.propertyId === propertyId);
  rig.fx.structure.itemProperties.write(itemId, [{ propertyId, value, basedOnRevision: current?.revision ?? 0 }], rig.fx.owner);
};

const STATUS = 'builtin:task:status';
const DUE = 'builtin:task:due';
const PRIORITY = 'builtin:task:priority';
const PROJECT = 'builtin:task:project';
const RECURRENCE = 'builtin:task:recurrence';

describe('property.set and property.clear', () => {
  it('applies through the item-property write, answers what is stored, replays harmlessly and writes the ordinary feed rows', () => {
    const rig = open();
    const t = task(rig);
    const op: StructureOp = { type: 'property.set', itemId: t, propertyId: PRIORITY, value: 'high', baseRevision: 0, base: null };
    const first = apply(rig, A, 'p1', op);
    expect(first).toMatchObject({ replayed: false, value: { type: 'property.set', status: 'applied', property: { propertyId: PRIORITY, value: 'high', revision: 1, conflict: null } } });
    expect(first.appliedSeq).not.toBeNull();
    expect(valueOf(rig, t, PRIORITY)).toBe('high');
    expect(rows(rig, "SELECT entity_kind, op FROM change_feed WHERE entity_id = ? OR entity_id = ?", t, `${t}:${PRIORITY}`).map((r) => `${r.entity_kind}:${r.op}`)).toEqual(expect.arrayContaining(['item-property:upsert']));
    expect(apply(rig, A, 'p1', op)).toMatchObject({ replayed: true });
    const same = apply(rig, B, 'p1-b', { ...op, baseRevision: 1, base: 'high' });
    expect(outcome(same)).toMatchObject({ status: 'unchanged', property: { value: 'high', revision: 1 } });
    const cleared = apply(rig, A, 'p2', { type: 'property.clear', itemId: t, propertyId: PRIORITY, baseRevision: 1, base: 'high' });
    expect(outcome(cleared)).toMatchObject({ type: 'property.clear', status: 'applied', property: { value: null, revision: 0 } });
    expect(valueOf(rig, t, PRIORITY)).toBeNull();
    expect(rig.fx.outbox().some((row) => row.event === 'savesphere.item-updated' && row.actor_id === A)).toBe(true);
  });

  it('merges stale edits: a relation as an add-wins set (both additions kept), a scalar last-writer-wins with the lost value named', () => {
    const rig = open();
    const t = task(rig);
    const p1 = rig.fx.note('P1').id;
    const p2 = rig.fx.note('P2').id;
    apply(rig, A, 'a1', { type: 'property.set', itemId: t, propertyId: PROJECT, value: [p1], baseRevision: 0, base: null });
    rig.fx.advance();
    const merged = apply(rig, B, 'b1', { type: 'property.set', itemId: t, propertyId: PROJECT, value: [p2], baseRevision: 0, base: null });
    expect(outcome(merged)).toMatchObject({ status: 'merged', property: { conflict: null } });
    expect([...(valueOf(rig, t, PROJECT) as string[])].sort()).toEqual([p1, p2].sort());

    apply(rig, A, 'a2', { type: 'property.set', itemId: t, propertyId: PRIORITY, value: 'low', baseRevision: 0, base: null });
    rig.fx.advance();
    const lww = apply(rig, B, 'b2', { type: 'property.set', itemId: t, propertyId: PRIORITY, value: 'high', baseRevision: 0, base: null });
    expect(outcome(lww)).toMatchObject({ status: 'merged', property: { value: 'high', conflict: { reason: 'concurrent-edit', lost: 'low' } } });
    // An older edit loses and is reported, never dropped silently.
    const older = apply(rig, A, 'a3', { type: 'property.set', itemId: t, propertyId: PRIORITY, value: 'medium', baseRevision: 0, base: null }, new Date(rig.fx.now() - 3_600_000).toISOString());
    expect(outcome(older)).toMatchObject({ property: { value: 'high', conflict: { reason: 'concurrent-edit', lost: 'medium' } } });
  });

  it('refuses with the closed codes and leaves no applied_ops row: an invalid value, an unknown property, a revision from the future, and a vault or unknown item', () => {
    const rig = open();
    const t = task(rig);
    const before = appliedOps(rig);
    const codeOf = (op: StructureOp, opId = uid()): string => fail(() => apply(rig, A, opId, op)).code;
    expect(codeOf({ type: 'property.set', itemId: t, propertyId: PRIORITY, value: 'urgent', baseRevision: 0, base: null })).toBe('invalid-value');
    expect(codeOf({ type: 'property.set', itemId: t, propertyId: 'builtin:person:email', value: 'a@b.c', baseRevision: 0, base: null })).toBe('unknown-property');
    expect(codeOf({ type: 'property.set', itemId: t, propertyId: PRIORITY, value: 'low', baseRevision: 9, base: null })).toBe('invalid');
    // A vault item has no `items` row, so its id is indistinguishable from an unknown one.
    expect(codeOf({ type: 'property.set', itemId: uid(), propertyId: PRIORITY, value: 'low', baseRevision: 0, base: null })).toBe('not-found');
    expect(codeOf({ type: 'property.clear', itemId: uid(), propertyId: PRIORITY, baseRevision: 0, base: null })).toBe('not-found');
    expect(appliedOps(rig)).toBe(before);
    expect(valueOf(rig, t, PRIORITY)).toBeNull();
  });
});

describe('task operations', () => {
  it('task.complete: applied once, a replay is a duplicate, the same completion id under another op id is unchanged; the log row, the revision and the feed are the service\'s own', () => {
    const rig = open();
    const t = task(rig);
    write(rig, t, DUE, '2026-12-20');
    rig.fx.advance();
    const op: StructureOp = { type: 'task.complete', taskId: t, id: 'c-1', at: iso(rig), tz: 'UTC', satisfiedDue: '2026-12-20' };
    const done = apply(rig, A, 'k1', op);
    expect(outcome(done)).toMatchObject({ type: 'task.complete', status: 'applied', completionId: 'c-1', task: { itemId: t, status: 'done', due: '2026-12-20' } });
    expect(rows(rig, 'SELECT id, task_id, satisfied_due FROM task_completions')).toEqual([{ id: 'c-1', task_id: t, satisfied_due: '2026-12-20' }]);
    expect(rows(rig, "SELECT COUNT(*) AS n FROM structure_revisions WHERE kind = 'task-complete'")[0].n).toBe(1);
    expect(apply(rig, A, 'k1', op)).toMatchObject({ replayed: true });
    expect(outcome(apply(rig, A, 'k1-again', op))).toMatchObject({ status: 'unchanged' });
    expect(rows(rig, 'SELECT COUNT(*) AS n FROM task_completions')[0].n).toBe(1);
  });

  it('task.complete from a second replica joins the log without moving the task again (a union), for a done task and for a recurring one that already advanced', () => {
    const rig = open();
    const t = task(rig);
    apply(rig, A, 'k1', { type: 'task.complete', taskId: t, id: 'c-a', at: iso(rig), satisfiedDue: null });
    rig.fx.advance();
    const laterAt = iso(rig);
    const merged = apply(rig, B, 'k2', { type: 'task.complete', taskId: t, id: 'c-b', at: laterAt, satisfiedDue: null });
    // The log gains the row; status and due do not move again; `completed_at` reads the LATEST completion, so the order the two arrived in does not matter.
    expect(outcome(merged)).toMatchObject({ status: 'merged', completionId: 'c-b', task: { status: 'done', completedAt: laterAt } });
    expect(rows(rig, 'SELECT id FROM task_completions ORDER BY id').map((r) => r.id)).toEqual(['c-a', 'c-b']);
    expect(rows(rig, "SELECT COUNT(*) AS n FROM structure_revisions WHERE kind = 'task-complete'")[0].n).toBe(1);

    const r = task(rig, 'Weekly');
    write(rig, r, DUE, '2026-12-14');
    write(rig, r, RECURRENCE, 'FREQ=WEEKLY;BYDAY=MO');
    rig.fx.advance();
    const first = apply(rig, A, 'k3', { type: 'task.complete', taskId: r, id: 'w-a', at: iso(rig), tz: 'UTC', satisfiedDue: '2026-12-14' });
    expect(outcome(first)).toMatchObject({ status: 'applied', task: { status: 'todo', due: '2026-12-21' } });
    const second = apply(rig, B, 'k4', { type: 'task.complete', taskId: r, id: 'w-b', at: iso(rig), tz: 'UTC', satisfiedDue: '2026-12-14' });
    expect(outcome(second)).toMatchObject({ status: 'merged', task: { status: 'todo', due: '2026-12-21' } });
    expect(rows(rig, 'SELECT id, satisfied_due FROM task_completions WHERE task_id = ? ORDER BY id', r)).toHaveLength(2);
  });

  it('task.complete-undo: an applied completion is undone (properties restored); a log-only one is withdrawn; a repeat is unchanged', () => {
    const rig = open();
    const t = task(rig);
    write(rig, t, DUE, '2026-12-20');
    apply(rig, A, 'k1', { type: 'task.complete', taskId: t, id: 'c-a', at: iso(rig), satisfiedDue: '2026-12-20' });
    apply(rig, B, 'k2', { type: 'task.complete', taskId: t, id: 'c-b', at: iso(rig), satisfiedDue: '2026-12-20' });
    const logOnly = apply(rig, B, 'u2', { type: 'task.complete-undo', taskId: t, completionId: 'c-b' });
    expect(outcome(logOnly)).toMatchObject({ status: 'merged', task: { status: 'done' } });
    expect(rows(rig, 'SELECT id FROM task_completions').map((r) => r.id)).toEqual(['c-a']);
    expect(rows(rig, "SELECT op FROM change_feed WHERE entity_kind = 'task-completion' AND entity_id = 'c-b' ORDER BY seq").map((r) => r.op)).toEqual(['upsert', 'delete']);
    const full = apply(rig, A, 'u1', { type: 'task.complete-undo', taskId: t, completionId: 'c-a' });
    expect(outcome(full)).toMatchObject({ status: 'applied', task: { status: 'todo', due: '2026-12-20', completedAt: null } });
    expect(rows(rig, 'SELECT COUNT(*) AS n FROM task_completions')[0].n).toBe(0);
    expect(outcome(apply(rig, A, 'u3', { type: 'task.complete-undo', taskId: t, completionId: 'c-a' }))).toMatchObject({ status: 'unchanged' });
  });

  it('task.skip and task.skip-undo: a recurring task moves to its next occurrence; a stale skip is unchanged; the undo restores the due once', () => {
    const rig = open();
    const t = task(rig);
    write(rig, t, DUE, '2026-12-14');
    write(rig, t, RECURRENCE, 'FREQ=WEEKLY;BYDAY=MO');
    rig.fx.advance();
    const skip: StructureOp = { type: 'task.skip', taskId: t, at: iso(rig), tz: 'UTC', skippedDue: '2026-12-14' };
    expect(outcome(apply(rig, A, 's1', skip))).toMatchObject({ status: 'applied', task: { due: '2026-12-21' } });
    expect(outcome(apply(rig, B, 's2', skip))).toMatchObject({ status: 'unchanged', task: { due: '2026-12-21' } });
    expect(rows(rig, "SELECT COUNT(*) AS n FROM structure_revisions WHERE kind = 'task-skip'")[0].n).toBe(1);
    expect(outcome(apply(rig, A, 's3', { type: 'task.skip-undo', taskId: t }))).toMatchObject({ status: 'applied', task: { due: '2026-12-14' } });
    expect(outcome(apply(rig, A, 's4', { type: 'task.skip-undo', taskId: t }))).toMatchObject({ status: 'unchanged', task: { due: '2026-12-14' } });
  });

  it('refuses a task that does not exist or is a vault id (not-found), is not a task or does not recur (invalid), is cancelled (invalid) and an undo of a task that moved on (stale-plan)', () => {
    const rig = open();
    const before = appliedOps(rig);
    expect(fail(() => apply(rig, A, 'x1', { type: 'task.complete', taskId: uid(), id: 'c', at: iso(rig), satisfiedDue: null })).code).toBe('not-found');
    expect(fail(() => apply(rig, A, 'x2', { type: 'task.skip', taskId: uid(), at: iso(rig) })).code).toBe('not-found');
    expect(fail(() => apply(rig, A, 'x3', { type: 'task.complete-undo', taskId: uid(), completionId: 'c' })).code).toBe('not-found');
    const note = rig.fx.note().id;
    expect(fail(() => apply(rig, A, 'x4', { type: 'task.complete', taskId: note, id: 'c', at: iso(rig), satisfiedDue: null })).code).toBe('invalid');
    const t = task(rig);
    expect(fail(() => apply(rig, A, 'x5', { type: 'task.skip', taskId: t, at: iso(rig) })).code).toBe('invalid');
    write(rig, t, STATUS, 'cancelled');
    expect(fail(() => apply(rig, A, 'x6', { type: 'task.complete', taskId: t, id: 'c', at: iso(rig), satisfiedDue: null })).code).toBe('invalid');
    const u = task(rig);
    apply(rig, A, 'y1', { type: 'task.complete', taskId: u, id: 'c-u', at: iso(rig), satisfiedDue: null });
    rig.fx.advance();
    write(rig, u, STATUS, 'doing');
    expect(fail(() => apply(rig, A, 'y2', { type: 'task.complete-undo', taskId: u, completionId: 'c-u' })).code).toBe('stale-plan');
    expect(appliedOps(rig)).toBe(before + 1);
  });
});

describe('reminder operations', () => {
  it('reminder.create: a custom reminder with the replica\'s id, applied once and unchanged under another op; a vault or unknown item is not-found', () => {
    const rig = open();
    const note = rig.fx.note().id;
    const at = '2026-12-25T09:00:00.000Z';
    const first = apply(rig, A, 'r1', { type: 'reminder.create', id: 'rem-custom-1', itemId: note, at });
    expect(outcome(first)).toMatchObject({ status: 'applied', reminder: { id: 'rem-custom-1', itemId: note, kind: 'custom', at, state: 'pending' } });
    expect(outcome(apply(rig, A, 'r1-b', { type: 'reminder.create', id: 'rem-custom-1', itemId: note, at }))).toMatchObject({ status: 'unchanged' });
    expect(rig.fx.structure.reminders.list({ itemId: note }).reminders).toHaveLength(1);
    expect(fail(() => apply(rig, A, 'r2', { type: 'reminder.create', id: 'rem-x', itemId: uid(), at })).code).toBe('not-found');
  });

  it('reminder.update merges last-writer-wins by updatedAt: the newer state wins on any arrival order, an older update is unchanged and answers the winner', () => {
    const rig = open();
    const note = rig.fx.note().id;
    apply(rig, A, 'r0', { type: 'reminder.create', id: 'rem-1', itemId: note, at: '2026-12-25T09:00:00.000Z' });
    const t0 = rig.fx.now();
    const stamp = (ms: number) => new Date(t0 + ms).toISOString();
    rig.fx.advance(60_000);
    const dismissed = apply(rig, B, 'r1', { type: 'reminder.update', id: 'rem-1', state: 'dismissed', snoozedUntil: null, updatedAt: stamp(30_000) });
    expect(outcome(dismissed)).toMatchObject({ status: 'applied', reminder: { state: 'dismissed', updatedAt: stamp(30_000) } });
    const older = apply(rig, A, 'r2', { type: 'reminder.update', id: 'rem-1', state: 'snoozed', snoozedUntil: stamp(3_600_000), updatedAt: stamp(10_000) });
    expect(outcome(older)).toMatchObject({ status: 'unchanged', reminder: { state: 'dismissed' } });
    const newer = apply(rig, A, 'r3', { type: 'reminder.update', id: 'rem-1', state: 'snoozed', snoozedUntil: stamp(7_200_000), updatedAt: stamp(45_000) });
    // The replica operation is a version of the row: a snooze NEWER than the dismissal wins (last writer wins), whichever arrived first.
    expect(outcome(newer)).toMatchObject({ status: 'applied', reminder: { state: 'snoozed', updatedAt: stamp(45_000) } });
    expect(fail(() => apply(rig, A, 'r4', { type: 'reminder.update', id: 'missing', state: 'fired', snoozedUntil: null, updatedAt: stamp(1000) })).code).toBe('not-found');
    expect(fail(() => apply(rig, A, 'r5', { type: 'reminder.update', id: 'rem-1', state: 'snoozed', snoozedUntil: null, updatedAt: stamp(1000) })).code).toBe('invalid');
  });

  it('reminder.delete removes a custom reminder, repeats as unchanged, and refuses a derived one', () => {
    const rig = open();
    const note = rig.fx.note().id;
    apply(rig, A, 'r0', { type: 'reminder.create', id: 'rem-1', itemId: note, at: '2026-12-25T09:00:00.000Z' });
    expect(outcome(apply(rig, B, 'd1', { type: 'reminder.delete', id: 'rem-1' }))).toMatchObject({ status: 'applied' });
    expect(outcome(apply(rig, A, 'd2', { type: 'reminder.delete', id: 'rem-1' }))).toMatchObject({ status: 'unchanged' });
    expect(rows(rig, "SELECT op FROM change_feed WHERE entity_kind = 'reminder' AND entity_id = 'rem-1' ORDER BY seq").map((r) => r.op)).toEqual(['upsert', 'delete']);
    const t = task(rig);
    write(rig, t, DUE, '2026-12-20');
    const derived = rig.fx.structure.reminders.list({ itemId: t }).reminders[0]!;
    expect(fail(() => apply(rig, A, 'd3', { type: 'reminder.delete', id: derived.id })).code).toBe('invalid');
  });
});

describe('journal.open', () => {
  it('opens or creates the entry under the deterministic id; two devices converge on one item; a trashed entry is restored; the week is keyed by its Monday', () => {
    const rig = open();
    const id = journalItemId({ ownerKey: OWNER_KEY, period: 'day', localDate: '2026-12-14' });
    const first = apply(rig, A, 'j1', { type: 'journal.open', period: 'day', localDate: '2026-12-14' });
    expect(outcome(first)).toMatchObject({ status: 'applied', itemId: id, created: true, restored: false });
    expect(outcome(apply(rig, B, 'j2', { type: 'journal.open', period: 'day', localDate: '2026-12-14' }))).toMatchObject({ status: 'unchanged', itemId: id, created: false });
    expect(rows(rig, "SELECT COUNT(*) AS n FROM items WHERE type = 'journal'")[0].n).toBe(1);
    rig.fx.items.trash(id, rig.fx.owner);
    expect(outcome(apply(rig, B, 'j3', { type: 'journal.open', period: 'day', localDate: '2026-12-14' }))).toMatchObject({ itemId: id, restored: true });
    expect(outcome(apply(rig, A, 'j4', { type: 'journal.open', period: 'week', localDate: '2026-12-17' }))).toMatchObject({ itemId: journalItemId({ ownerKey: OWNER_KEY, period: 'week', localDate: '2026-12-14' }), created: true });
    expect(fail(() => apply(rig, A, 'j5', { type: 'journal.open', period: 'day', localDate: '2026-13-45' })).code).toBe('invalid');
    expect(fail(() => apply(rig, A, 'j6', { type: 'journal.open', period: 'day', localDate: '2026-12-15' }, iso(rig), {})).code).toBe('invalid');
  });
});

describe('card operations', () => {
  function card(rig: Rig): string {
    const id = uid();
    rig.fx.items.create({ id, type: 'flashcard', typeId: 'builtin:flashcard', title: 'F' }, rig.fx.owner);
    const created = (rig.fx.db.prepare('SELECT created_at FROM items WHERE id = ?').get(id) as { created_at: string }).created_at;
    rig.fx.db.prepare(
      `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision)
       VALUES(?, 0, ?, 'basic', ?, 0, 0, 0, 0, 0, 0, 0, 'new', NULL, ?, 1)`,
    ).run(id, `key-${id}`, created, created);
    return id;
  }
  const review = (itemId: string, id: string, rating: 1 | 2 | 3 | 4, at: string): StructureOp => ({ type: 'card.review', itemId, ordinal: 0, rating, id, at, durationMs: 1200 });

  it('card.review appends to the log and the Hub replays the card state; the same id is unchanged under another op, a different review under it is exists', () => {
    const rig = open();
    const c = card(rig);
    rig.fx.advance(60_000);
    const first = apply(rig, A, 'v1', review(c, 'rev-1', 3, iso(rig)));
    expect(outcome(first)).toMatchObject({ status: 'applied', card: { itemId: c, ordinal: 0, reps: 1 } });
    expect(apply(rig, A, 'v1', review(c, 'rev-1', 3, iso(rig)))).toMatchObject({ replayed: true });
    expect(outcome(apply(rig, B, 'v1-b', review(c, 'rev-1', 3, iso(rig))))).toMatchObject({ status: 'unchanged', card: { reps: 1 } });
    expect(fail(() => apply(rig, B, 'v1-c', review(c, 'rev-1', 4, iso(rig)))).code).toBe('exists');
    expect(rows(rig, 'SELECT id, kind, rating FROM card_reviews')).toEqual([{ id: 'rev-1', kind: 'review', rating: 3 }]);
    expect(rows(rig, "SELECT entity_kind FROM change_feed WHERE entity_kind IN ('card-review', 'card-state') ORDER BY seq").map((r) => r.entity_kind)).toEqual(['card-review', 'card-state']);
  });

  it('card.review-undo appends a compensating entry: the card is new again, the log keeps both rows, and a second undo of the same review changes nothing', () => {
    const rig = open();
    const c = card(rig);
    rig.fx.advance(60_000);
    apply(rig, A, 'v1', review(c, 'rev-1', 3, iso(rig)));
    rig.fx.advance(1000);
    const undone = apply(rig, A, 'v2', { type: 'card.review-undo', itemId: c, ordinal: 0, id: 'und-1', targetId: 'rev-1', at: iso(rig) });
    expect(outcome(undone)).toMatchObject({ status: 'applied', card: { reps: 0, state: 'new' } });
    expect(rows(rig, 'SELECT id, kind, target_id FROM card_reviews ORDER BY id')).toEqual([{ id: 'rev-1', kind: 'review', target_id: null }, { id: 'und-1', kind: 'undo', target_id: 'rev-1' }]);
    expect(outcome(apply(rig, B, 'v3', { type: 'card.review-undo', itemId: c, ordinal: 0, id: 'und-1', targetId: 'rev-1', at: iso(rig) }))).toMatchObject({ status: 'unchanged' });
  });

  it('refuses an unknown card or a vault id (not-found), a review dated far in the future and an invalid id (invalid), and writes nothing', () => {
    const rig = open();
    const c = card(rig);
    const before = appliedOps(rig);
    expect(fail(() => apply(rig, A, 'x1', review(uid(), 'rev-9', 3, iso(rig)))).code).toBe('not-found');
    expect(fail(() => apply(rig, A, 'x2', review(c, 'rev-9', 3, new Date(rig.fx.now() + 3 * 86_400_000).toISOString()))).code).toBe('invalid');
    expect(fail(() => rig.fx.ops.apply(A, { opId: 'x3', at: iso(rig), op: review(c, 'bad id!', 3, iso(rig)) }, { ownerKey: OWNER_KEY, cards: rig.cards })).code).toBe('invalid');
    expect(fail(() => rig.fx.ops.apply(A, { opId: 'x4', at: iso(rig), op: review(c, 'rev-9', 3, iso(rig)) }, { ownerKey: OWNER_KEY })).code).toBe('invalid');
    expect(appliedOps(rig)).toBe(before);
    expect(rows(rig, 'SELECT COUNT(*) AS n FROM card_reviews')[0].n).toBe(0);
  });
});
