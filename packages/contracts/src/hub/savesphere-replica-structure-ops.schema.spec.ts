import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SAVESPHERE_METADATA_OP_TYPES } from './savesphere-notes.schema.js';
import {
  SAVESPHERE_REPLICA_OPS_MAX, SAVESPHERE_REPLICA_OP_TYPES, SaveSphereReplicaOp, SaveSphereReplicaOpOutcome, SaveSphereReplicaOpResult, SaveSphereReplicaOpsRequest, SaveSphereReplicaState,
} from './savesphere-replica.schema.js';
import { SAVESPHERE_OWNER_OP_TYPES } from './savesphere-replica-owner-ops.schema.js';
import { SAVESPHERE_STRUCTURE_OP_TYPES, SaveSphereStructureOp } from './savesphere-replica-structure-ops.schema.js';

/** The structure operations of Milestone 1021 (the wire shapes the Hub applier and both replicas code against). */
const ID = '0199abcd-ef01-7123-8abc-0123456789ab';
const T = '2026-12-14T10:00:00.000Z';
const SCHEDULING = { due: T, stability: 1, difficulty: 2, elapsedDays: 0, scheduledDays: 1, learningStep: 0, reps: 1, lapses: 0, state: 'review', lastReview: T } as const;
const SAMPLES: SaveSphereStructureOp[] = [
  { type: 'property.set', itemId: ID, propertyId: 'builtin:task:priority', value: 'high', baseRevision: 2, base: 'low' },
  { type: 'property.set', itemId: ID, propertyId: 'p1', value: [ID], baseRevision: 0 },
  { type: 'property.clear', itemId: ID, propertyId: 'builtin:task:due', baseRevision: 1, base: '2026-12-20' },
  { type: 'task.complete', taskId: ID, id: 'c-1', at: T, tz: 'Europe/Paris', satisfiedDue: '2026-12-14' },
  { type: 'task.complete', taskId: ID, id: 'c-2', at: T },
  { type: 'task.complete-undo', taskId: ID, completionId: 'c-1' },
  { type: 'task.skip', taskId: ID, at: T, tz: 'UTC', skippedDue: null },
  { type: 'task.skip-undo', taskId: ID },
  { type: 'reminder.create', id: 'rem-1', itemId: ID, at: T },
  { type: 'reminder.update', id: 'rem:abc:due:0', state: 'snoozed', snoozedUntil: T, updatedAt: T },
  { type: 'reminder.delete', id: 'rem-1' },
  { type: 'journal.open', period: 'day', localDate: '2026-12-14' },
  { type: 'card.review', itemId: ID, ordinal: 0, rating: 3, id: 'rev-1', at: T, durationMs: 1200, stateBefore: SCHEDULING },
  { type: 'card.review', itemId: ID, ordinal: 1, rating: 1, id: 'rev-2', at: T, durationMs: 0 },
  { type: 'card.review-undo', itemId: ID, ordinal: 0, id: 'und-1', targetId: 'rev-1', at: T },
];

describe('SaveSphereStructureOp', () => {
  it('covers exactly the named operation types, in order, and joins the metadata ones in the replica union', () => {
    const members = (SaveSphereStructureOp as unknown as { anyOf: Array<{ properties: { type: { const: string } } }> }).anyOf.map((m) => m.properties.type.const);
    expect(members).toEqual([...SAVESPHERE_STRUCTURE_OP_TYPES]);
    expect([...new Set(SAMPLES.map((op) => op.type))]).toEqual([...SAVESPHERE_STRUCTURE_OP_TYPES]);
    expect(SAVESPHERE_REPLICA_OP_TYPES).toEqual([...SAVESPHERE_METADATA_OP_TYPES, ...SAVESPHERE_STRUCTURE_OP_TYPES, ...SAVESPHERE_OWNER_OP_TYPES]);
    for (const type of SAVESPHERE_STRUCTURE_OP_TYPES) expect(SAVESPHERE_METADATA_OP_TYPES).not.toContain(type);
  });

  it('accepts a sample of each inside the replica envelope and refuses an extra field, a wrong type or a missing one', () => {
    for (const op of SAMPLES) {
      expect(Value.Check(SaveSphereReplicaOp, op), JSON.stringify(op)).toBe(true);
      expect(Value.Check(SaveSphereReplicaOpsRequest, { ops: [{ opId: 'op-1', at: T, op }] }), op.type).toBe(true);
      expect(Value.Check(SaveSphereReplicaOp, { ...op, extra: 1 }), `${op.type} extra`).toBe(false);
    }
    const bad: unknown[] = [
      { type: 'property.set', itemId: ID, propertyId: 'p1', value: null, baseRevision: 0 },
      { type: 'property.set', itemId: ID, propertyId: 'p1', value: [], baseRevision: 0 },
      { type: 'property.set', itemId: ID, propertyId: 'p1', value: 'x', baseRevision: -1 },
      { type: 'property.set', itemId: ID, propertyId: 'bad id', value: 'x', baseRevision: 0 },
      { type: 'task.complete', taskId: ID, id: 'has space', at: T },
      { type: 'task.complete', taskId: ID, id: 'c', at: T, tz: 'not a zone!' },
      { type: 'reminder.update', id: 'rem-1', state: 'ringing', snoozedUntil: null, updatedAt: T },
      { type: 'reminder.update', id: 'rem-1', state: 'fired', updatedAt: T },
      { type: 'journal.open', period: 'month', localDate: '2026-12-14' },
      { type: 'journal.open', period: 'day', localDate: '14/12/2026' },
      { type: 'card.review', itemId: ID, ordinal: 99, rating: 3, id: 'r', at: T, durationMs: 0 },
      { type: 'card.review', itemId: ID, ordinal: 0, rating: 5, id: 'r', at: T, durationMs: 0 },
      { type: 'card.review', itemId: ID, ordinal: 0, rating: 3, id: 'r', at: T, durationMs: 86_400_001 },
      { type: 'card.review-undo', itemId: ID, ordinal: 0, id: 'u', at: T },
      { type: 'item.purge', id: ID },
    ];
    for (const op of bad) expect(Value.Check(SaveSphereReplicaOp, op), JSON.stringify(op)).toBe(false);
  });

  it('keeps the batch limit of the metadata operations: a batch mixes both families up to 100', () => {
    const ops = Array.from({ length: SAVESPHERE_REPLICA_OPS_MAX }, (_, i) => ({ opId: `o${i}`, at: T, op: i % 2 === 0 ? SAMPLES[i % SAMPLES.length]! : { type: 'tag.add', itemId: ID, name: 'a' } }));
    expect(Value.Check(SaveSphereReplicaOpsRequest, { ops })).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpsRequest, { ops: [...ops, ops[0]] })).toBe(false);
  });
});

describe('the op outcome and result', () => {
  it('carries the structure members for the replica to adopt, all optional, and refuses an unknown one', () => {
    const outcomes = [
      { type: 'property.set', status: 'merged', property: { propertyId: 'p1', value: 'x', revision: 2, updatedAt: T, conflict: { reason: 'concurrent-edit', lost: 'y' } } },
      { type: 'property.clear', status: 'applied', property: { propertyId: 'p1', value: null, revision: 0, updatedAt: null, conflict: null } },
      { type: 'task.complete', status: 'merged', completionId: 'c-1', task: { itemId: ID, status: 'done', due: null, completedAt: T, itemRevision: 3 } },
      { type: 'reminder.update', status: 'unchanged', reminder: { id: 'rem-1', itemId: ID, kind: 'custom', at: T, state: 'pending', snoozedUntil: null, updatedAt: T } },
      { type: 'journal.open', status: 'applied', itemId: ID, created: true, restored: false },
      { type: 'card.review', status: 'applied', card: { itemId: ID, ordinal: 0, cardKey: null, kind: 'basic', ...SCHEDULING, updatedAt: T, revision: 2 } },
      { type: 'item.create' },
    ];
    for (const outcome of outcomes) expect(Value.Check(SaveSphereReplicaOpOutcome, outcome), JSON.stringify(outcome)).toBe(true);
    expect(Value.Check(SaveSphereReplicaOpOutcome, { type: 'task.complete', stray: 1 })).toBe(false);
    expect(Value.Check(SaveSphereReplicaOpOutcome, { type: 'property.set', property: { propertyId: 'p1', value: 'x', revision: 1, updatedAt: T, conflict: { reason: 'oops', lost: null } } })).toBe(false);
    for (const reason of ['invalid-value', 'unknown-property', 'computed-property', 'stale-plan', 'not-found']) {
      expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'o', status: 'rejected', reason, message: 'm' }), reason).toBe(true);
    }
    expect(Value.Check(SaveSphereReplicaOpResult, { opId: 'o', status: 'rejected', reason: 'nope', message: 'm' })).toBe(false);
  });

  it('hands the owner key of the journal ids out on the replica state, optional', () => {
    const state = { enabled: true, confirmed: true, confirmedAt: T, platform: 'desktop', budgetBytes: 268_435_456, usedBytes: 0, lastSeq: 0, lastSyncedAt: null, headSeq: 0 };
    expect(Value.Check(SaveSphereReplicaState, state)).toBe(true);
    expect(Value.Check(SaveSphereReplicaState, { ...state, ownerKey: 'owner-1' })).toBe(true);
    expect(Value.Check(SaveSphereReplicaState, { ...state, ownerKey: '' })).toBe(false);
  });
});
