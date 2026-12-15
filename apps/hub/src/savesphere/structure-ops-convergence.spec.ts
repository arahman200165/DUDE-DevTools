import { afterEach, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereReplicaOp } from '@dude-devtools/contracts/hub';
import {
  planCardReview, planCardReviewUndo, planJournalOpen, planPropertySet, planReminderUpdate, planTaskComplete, planTaskSkip, replayCardRows, RECURRENCE_PROPERTY_ID,
} from '@dude-devtools/savesphere';
import type { ReplicaReviewRow, ReplicaStructureOp } from '@dude-devtools/savesphere';
import { createScheduler } from '@dude-devtools/savesphere-srs';
import { createDocServices } from './docs/wire.js';
import type { MetadataOpEnvelope } from './metadata-ops.js';
import { createCardsService } from './srs/cards-service.js';
import type { CardsService } from './srs/cards-service.js';
import { openStructureFixture } from './structure/structure-fixture.js';

/**
 * Two simulated replicas edit offline from one synced baseline and push their operations to a Hub in BOTH orders (Milestone 1021, PD-244, PD-247 to PD-250). Each replica plans with the portable planners
 * (`replica-structure-ops.ts`), which is what the Device Agent and the Android app call, so the specs also hold the planners' payloads to the wire schema and the Hub's applier to what they plan. Convergence means the
 * two Hubs end in the same state whatever order the replicas arrived in: the task completion LOG is a union, a reminder is last-writer-wins, card reviews are an append-only union whose derived state is the same
 * deterministic replay the replica computes, a set property keeps both additions, and two replicas that open the same journal day share one item.
 */
const OWNER_KEY = 'owner-1';
const A = 'device-a';
const B = 'device-b';
const TASK_PLAIN = '0199abcd-ef01-7123-8abc-0000000000a1';
const TASK_WEEKLY = '0199abcd-ef01-7123-8abc-0000000000a2';
const TASK_PROPS = '0199abcd-ef01-7123-8abc-0000000000a3';
const NOTE_P1 = '0199abcd-ef01-7123-8abc-0000000000b1';
const NOTE_P2 = '0199abcd-ef01-7123-8abc-0000000000b2';
const NOTE_R = '0199abcd-ef01-7123-8abc-0000000000b3';
const CARD = '0199abcd-ef01-7123-8abc-0000000000c1';
const PRIORITY = 'builtin:task:priority';
const PROJECT = 'builtin:task:project';
const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const at = (offsetMs: number): string => new Date(NOW - 3_600_000 + offsetMs).toISOString();
const scheduler = createScheduler();

interface Hub { fx: ReturnType<typeof openStructureFixture>; cards: CardsService; docs: ReturnType<typeof createDocServices> }
const hubs: Hub[] = [];
afterEach(() => { for (const hub of hubs.splice(0)) { hub.docs.dispose(); hub.fx.close(); } });

/** One Hub holding the synced baseline both replicas start from: explicit ids, so two Hubs are identical. */
function seeded(): Hub {
  const fx = openStructureFixture();
  const docs = createDocServices({ ctx: fx.ctx, links: fx.links, scheduler: { after: () => () => {} } });
  fx.bindDocs({ ensureDoc: (itemId) => docs.ensureDoc(itemId), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const cards = createCardsService(fx.ctx, { items: fx.items, collections: fx.collections, links: fx.links, itemProperties: fx.structure.itemProperties, docs });
  const hub = { fx, cards, docs };
  hubs.push(hub);
  const write = (itemId: string, propertyId: string, value: string): void => {
    fx.structure.itemProperties.write(itemId, [{ propertyId, value, basedOnRevision: 0 }], fx.owner);
  };
  for (const id of [NOTE_P1, NOTE_P2, NOTE_R]) fx.items.create({ id, type: 'note', title: id.slice(-2) }, fx.owner);
  for (const id of [TASK_PLAIN, TASK_WEEKLY, TASK_PROPS]) fx.items.create({ id, type: 'task', title: id.slice(-2) }, fx.owner);
  write(TASK_PLAIN, 'builtin:task:due', '2026-12-20');
  write(TASK_WEEKLY, 'builtin:task:due', '2026-12-14');
  write(TASK_WEEKLY, RECURRENCE_PROPERTY_ID, 'FREQ=WEEKLY;BYDAY=MO');
  fx.structure.reminders.createCustom(NOTE_R, { id: 'rem-base', at: '2026-12-25T09:00:00.000Z' }, fx.owner);
  fx.items.create({ id: CARD, type: 'flashcard', typeId: 'builtin:flashcard', title: 'F' }, fx.owner);
  const created = (fx.db.prepare('SELECT created_at FROM items WHERE id = ?').get(CARD) as { created_at: string }).created_at;
  fx.db.prepare(
    `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision)
     VALUES(?, 0, 'key-card', 'basic', ?, 0, 0, 0, 0, 0, 0, 0, 'new', NULL, ?, 1)`,
  ).run(CARD, created, created);
  fx.advance(NOW - fx.now());
  return hub;
}

interface Replica { device: string; ops: Array<{ opId: string; at: string; op: ReplicaStructureOp }>; cardLog: ReplicaReviewRow[]; expected: { cardState?: ReturnType<typeof replayCardRows> } }
const replica = (device: string): Replica => ({ device, ops: [], cardLog: [], expected: {} });
function push(r: Replica, atIso: string, op: ReplicaStructureOp): void {
  // The planner's payload is exactly what the wire schema accepts.
  expect(Value.Check(SaveSphereReplicaOp, op), JSON.stringify(op)).toBe(true);
  r.ops.push({ opId: `${r.device}-${r.ops.length + 1}`, at: atIso, op });
}

const baseline = (hub: Hub) => {
  const created = (hub.fx.db.prepare('SELECT created_at FROM items WHERE id = ?').get(CARD) as { created_at: string }).created_at;
  const task = (id: string) => {
    const values = hub.fx.structure.itemProperties.get(id).values;
    const read = (propertyId: string) => (values.find((v) => v.propertyId === propertyId)?.value ?? null) as string | null;
    return { id, status: (read('builtin:task:status') ?? 'todo') as 'todo' | 'doing' | 'done' | 'cancelled', due: read('builtin:task:due'), completedAt: read('builtin:task:completed_at'), recurrence: read(RECURRENCE_PROPERTY_ID) };
  };
  return { cardCreatedAt: created, plain: task(TASK_PLAIN), weekly: task(TASK_WEEKLY), reminder: hub.fx.structure.reminders.get('rem-base')! };
};

/** What the replicas do offline, from the baseline both hold. */
function offline(hub: Hub): { a: Replica; b: Replica } {
  const base = baseline(hub);
  const a = replica(A);
  const b = replica(B);
  const fromReminder = { ...base.reminder, snoozedUntil: undefined as string | undefined };
  const stored = { id: fromReminder.id, itemId: fromReminder.itemId, kind: fromReminder.kind, at: fromReminder.at, state: fromReminder.state, updatedAt: fromReminder.updatedAt } as const;

  // Task completion: both complete the plain task and the same occurrence of the weekly one.
  for (const [r, offset] of [[a, 1000], [b, 5000]] as const) {
    const plain = planTaskComplete(base.plain, at(offset), { completionId: `c-${r.device}-plain`, tz: 'UTC' });
    const weekly = planTaskComplete(base.weekly, at(offset), { completionId: `c-${r.device}-weekly`, tz: 'UTC' });
    if (!plain.ok || !weekly.ok) throw new Error('expected plans');
    push(r, at(offset), plain.op);
    push(r, at(offset), weekly.op);
    expect(weekly.local.changes.due).toBe('2026-12-21');
  }
  // Reminder: A snoozes, B dismisses later (the later write wins).
  const snoozed = planReminderUpdate(stored, { state: 'snoozed', snoozedUntil: '2026-12-25T10:00:00.000Z' }, at(10_000));
  const dismissed = planReminderUpdate(stored, { state: 'dismissed' }, at(15_000));
  if (!snoozed.ok || !dismissed.ok) throw new Error('expected plans');
  push(a, at(10_000), snoozed.op);
  push(b, at(15_000), dismissed.op);
  // Cards: A rates twice; B rates once and undoes it.
  const rate = (r: Replica, n: number, rating: 1 | 2 | 3 | 4, offset: number): void => {
    const plan = planCardReview({ itemId: CARD, ordinal: 0, log: r.cardLog, rating, at: at(offset), id: `rev-${r.device}-${n}`, durationMs: 800, scheduler, createdAt: base.cardCreatedAt });
    r.cardLog.push(plan.local.row);
    push(r, at(offset), plan.op);
  };
  rate(a, 1, 3, 20_000);
  rate(a, 2, 4, 30_000);
  rate(b, 1, 1, 25_000);
  const undo = planCardReviewUndo({ itemId: CARD, ordinal: 0, log: b.cardLog, at: at(26_000), id: 'und-device-b-1', scheduler, createdAt: base.cardCreatedAt });
  if (!undo.ok) throw new Error('expected a plan');
  b.cardLog.push(undo.local.row);
  push(b, at(26_000), undo.op);
  // Properties: the single-valued one is last-writer-wins, the relation set keeps both additions.
  const select = { kind: 'select', config: { options: [{ id: 'low', name: 'Low', color: null }, { id: 'high', name: 'High', color: null }] } } as const;
  const relation = { kind: 'relation', config: { targetTypeId: null } } as const;
  const seen = { value: null, revision: 0 };
  for (const [r, value, p, offset] of [[a, 'low', NOTE_P1, 40_000], [b, 'high', NOTE_P2, 45_000]] as const) {
    const priority = planPropertySet({ itemId: TASK_PROPS, propertyId: PRIORITY, def: select, seen, value, now: at(offset) });
    const project = planPropertySet({ itemId: TASK_PROPS, propertyId: PROJECT, def: relation, seen, value: [p], now: at(offset) });
    if (!priority.ok || !project.ok) throw new Error('expected plans');
    push(r, at(offset), priority.op);
    push(r, at(offset), project.op);
  }
  // Journal: both open today's entry.
  for (const [r, offset] of [[a, 50_000], [b, 55_000]] as const) {
    const opened = planJournalOpen({ ownerKey: OWNER_KEY, period: 'day', localDate: '2026-12-14' });
    if (!opened.ok) throw new Error('expected a plan');
    push(r, at(offset), opened.op);
  }
  a.expected.cardState = replayCardRows([...a.cardLog, ...b.cardLog], CARD, 0, scheduler, base.cardCreatedAt);
  return { a, b };
}

const send = (hub: Hub, r: Replica) => r.ops.map((entry) => {
  const result = hub.fx.ops.apply(r.device, entry as unknown as MetadataOpEnvelope, { ownerKey: OWNER_KEY, cards: hub.cards });
  return { opId: entry.opId, result };
});

/** The content of the Hub's state the replicas must agree on, without the stamps that depend on arrival order. */
function snapshot(hub: Hub): unknown {
  const { db, structure } = hub.fx;
  const values = (id: string) => structure.itemProperties.get(id).values.map((v) => [v.propertyId, Array.isArray(v.value) ? [...v.value].sort() : v.value]).sort();
  return {
    completions: db.prepare('SELECT id, task_id, satisfied_due FROM task_completions ORDER BY task_id, id').all(),
    tasks: [TASK_PLAIN, TASK_WEEKLY, TASK_PROPS].map(values),
    reminders: db.prepare('SELECT id, state, snoozed_until, updated_at FROM reminders ORDER BY id').all(),
    reviews: db.prepare('SELECT id, kind, rating, reviewed_at, target_id FROM card_reviews ORDER BY reviewed_at, id').all(),
    card: db.prepare('SELECT due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review FROM card_state').all(),
    journal: db.prepare("SELECT id, trashed_at FROM items WHERE type = 'journal'").all(),
  };
}

describe('two replicas push their offline operations to a Hub in both orders', () => {
  it('converge: the completion log unions, the later reminder write wins, the review log unions to one replayed card state, a set keeps both additions, one journal item', () => {
    const forward = seeded();
    const backward = seeded();
    const { a, b } = offline(forward);
    const first = [...send(forward, a), ...send(forward, b)];
    const second = [...send(backward, b), ...send(backward, a)];
    // Every operation was applied, none rejected (a merge is an applied operation).
    for (const { opId, result } of [...first, ...second]) expect(result.replayed, opId).toBe(false);
    expect(snapshot(forward)).toEqual(snapshot(backward));

    const state = snapshot(forward) as ReturnType<typeof snapshot> & Record<string, any>;
    expect(state.completions.map((c: any) => c.id)).toEqual(['c-device-a-plain', 'c-device-b-plain', 'c-device-a-weekly', 'c-device-b-weekly']);
    // Plain task: done; weekly: advanced exactly once to the next Monday, although both replicas completed the occurrence.
    expect(state.tasks[0]).toEqual(expect.arrayContaining([['builtin:task:status', 'done']]));
    expect(state.tasks[1]).toEqual(expect.arrayContaining([['builtin:task:due', '2026-12-21'], ['builtin:task:status', 'todo']]));
    // `completed_at` is the latest completion in both orders.
    expect(state.tasks[0]).toEqual(expect.arrayContaining([['builtin:task:completed_at', at(5000)]]));
    expect(state.reminders.filter((r: any) => r.id === 'rem-base')).toEqual([{ id: 'rem-base', state: 'dismissed', snoozed_until: null, updated_at: at(15_000) }]);
    expect(state.tasks[2]).toEqual([[PRIORITY, 'high'], [PROJECT, [NOTE_P1, NOTE_P2].sort()]].sort());
    expect(state.journal).toHaveLength(1);
    const planned = planJournalOpen({ ownerKey: OWNER_KEY, period: 'day', localDate: '2026-12-14' });
    if (!planned.ok || planned.entry === null) throw new Error('expected an entry');
    expect(state.journal[0].id).toBe(planned.entry.id);
    // The four reviews and the undo are one union, and the derived card state is the replay the replicas run on the same union.
    expect(state.reviews.map((r: any) => r.id).sort()).toEqual(['rev-device-a-1', 'rev-device-a-2', 'rev-device-b-1', 'und-device-b-1'].sort());
    const hubCard = state.card[0];
    const replayed = a.expected.cardState!;
    expect({ due: hubCard.due, stability: hubCard.stability, difficulty: hubCard.difficulty, reps: hubCard.reps, lapses: hubCard.lapses, state: hubCard.state, last_review: hubCard.last_review })
      .toEqual({ due: replayed.due, stability: replayed.stability, difficulty: replayed.difficulty, reps: replayed.reps, lapses: replayed.lapses, state: replayed.state, last_review: replayed.lastReview });
    expect(hubCard.reps).toBe(2);
  });

  it('reports the property conflict on the operation that lost (its value is not stored, the Hub value is answered), and replays every operation as a duplicate', () => {
    const hub = seeded();
    const { a, b } = offline(hub);
    const results = [...send(hub, b), ...send(hub, a)];
    const priority = results.filter(({ result }) => !result.replayed && result.value.type === 'property.set' && result.value.property?.propertyId === PRIORITY);
    expect(priority).toHaveLength(2);
    const loser = priority[1]!.result;
    expect(loser.replayed ? null : loser.value).toMatchObject({ status: 'unchanged', property: { value: 'high', conflict: { reason: 'concurrent-edit', lost: 'low' } } });
    for (const { result } of [...send(hub, a), ...send(hub, b)]) expect(result).toMatchObject({ replayed: true });
  });

  it('keeps a recurring task\'s skip and the planner\'s local state in step with the Hub', () => {
    const hub = seeded();
    const base = baseline(hub);
    const skip = planTaskSkip(base.weekly, at(1000), { tz: 'UTC' });
    if (!skip.ok) throw new Error('expected a plan');
    const r = replica(A);
    push(r, at(1000), skip.op);
    send(hub, r);
    expect(hub.fx.structure.itemProperties.get(TASK_WEEKLY).values.find((v) => v.propertyId === 'builtin:task:due')?.value).toBe(skip.local.changes.due);
  });
});
