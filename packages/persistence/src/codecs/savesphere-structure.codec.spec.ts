import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ENTITY_CODECS, SAVESPHERE_STRUCTURE_CODECS, isKnownEntityType, itemPropertyCodec, itemTypeCodec, propertyDefCodec, savedSearchCodec, taskCompletionCodec, reminderCodec, cardReviewCodec, cardStateCodec, itemPinsCodec, itemResurfaceCodec, viewCodec } from './index.js';

const T = '2026-12-13T00:00:00.000Z';
const ITEM = '01890000-0000-7000-8000-000000000001';
const PROP = '01890000-0000-7000-8000-000000000002';
const version = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };
const trip = <V>(codec: { decode(raw: unknown, ctx: void): V | null; encode(value: V): unknown }, value: V): V | null => codec.decode(JSON.parse(JSON.stringify(codec.encode(value))), undefined);

describe('SaveSphere structure codecs (Milestone 1006)', () => {
  it('are environment scoped, unjournaled, versioned, and not workbench entities', () => {
    for (const codec of Object.values(SAVESPHERE_STRUCTURE_CODECS)) {
      expect(codec).toMatchObject({ scope: 'environment', sensitivity: 'sensitive', journaled: false, schemaVersion: 1 });
      expect(isKnownEntityType(codec.entityType)).toBe(false);
      expect(Object.values(ENTITY_CODECS)).not.toContain(codec);
    }
    expect(Object.keys(SAVESPHERE_STRUCTURE_CODECS).sort()).toEqual(['savesphere-card-review', 'savesphere-card-state', 'savesphere-item-pins', 'savesphere-item-property', 'savesphere-item-resurface', 'savesphere-item-type', 'savesphere-property-def', 'savesphere-reminder', 'savesphere-saved-search', 'savesphere-task-completion', 'savesphere-view']);
  });

  it('round-trips an owner type and a built-in type, and refuses a built-in that breaks its rules', () => {
    const owner = { id: PROP, name: 'Meeting', icon: 'event', baseKind: 'note' as const, bodyTemplate: '# Agenda', defaultNotebookId: ITEM, builtin: false, position: 3, ...version };
    expect(trip(itemTypeCodec, owner)).toEqual(owner);
    expect(itemTypeCodec.idOf(owner)).toBe(PROP);
    const builtin = { ...owner, id: 'builtin:task', name: 'Task', baseKind: 'task' as const, bodyTemplate: null, defaultNotebookId: null, builtin: true };
    expect(trip(itemTypeCodec, builtin)).toEqual(builtin);
    expect(itemTypeCodec.decode({ ...owner, baseKind: 'task' }, undefined)).toBeNull(); // an owner type is base kind note
    expect(itemTypeCodec.decode({ ...owner, id: 'builtin:x' }, undefined)).toBeNull();
    expect(itemTypeCodec.decode({ ...builtin, deletedAt: T }, undefined)).toBeNull(); // a built-in is never deleted
    expect(itemTypeCodec.decode({ ...owner, name: '   ' }, undefined)).toBeNull();
    expect(itemTypeCodec.decode({ ...owner, conflictOf: PROP }, undefined)).toBeNull();
  });

  it('round-trips a definition with its config and refuses an unknown kind or a prototype key', () => {
    const def = { id: PROP, typeId: 'builtin:task', name: 'Status', kind: 'select' as const, config: { options: [{ id: 'todo', name: 'To do', color: null }] }, builtin: false, position: 0, ...version };
    expect(trip(propertyDefCodec, def)).toEqual(def);
    expect(propertyDefCodec.decode({ ...def, kind: 'matrix' }, undefined)).toBeNull();
    expect(propertyDefCodec.decode({ ...def, config: JSON.parse('{"__proto__": {"x": 1}}') }, undefined)).toBeNull();
    expect(propertyDefCodec.decode({ ...def, config: 'x' }, undefined)).toBeNull();
  });

  it('keys a value by item and property ID and holds one typed value with its merge base', () => {
    const value = { itemId: ITEM, propertyId: 'builtin:task:status', value: 'doing', base: 'todo', revision: 2, updatedAt: T };
    expect(trip(itemPropertyCodec, value)).toEqual(value);
    expect(itemPropertyCodec.idOf(value)).toBe(`${ITEM}:builtin:task:status`);
    for (const ok of [5, true, false, ['a', 'b'], 'x']) expect(itemPropertyCodec.decode({ ...value, value: ok, base: null }, undefined)).not.toBeNull();
    for (const bad of [null, undefined, '', Number.NaN, [], [1], {}]) expect(itemPropertyCodec.decode({ ...value, value: bad }, undefined)).toBeNull();
    expect(itemPropertyCodec.decode({ ...value, base: {} }, undefined)).toBeNull();
    expect(itemPropertyCodec.decode({ ...value, itemId: 'a:b' }, undefined)).toBeNull();
    expect(itemPropertyCodec.decode({ ...value, value: 'x'.repeat(10_001) }, undefined)).toBeNull();
  });

  it('round-trips views and saved searches and enforces the PD-246 bounds', () => {
    const view = { id: PROP, name: 'Open tasks', kind: 'board' as const, source: { kind: 'type' as const, id: 'builtin:task' }, query: { filters: [{ property: 'x', op: 'is' }], groupBy: PROP }, visibleProperties: [PROP], pageSize: 100, position: 1, ...version };
    expect(trip(viewCodec, view)).toEqual(view);
    expect(trip(viewCodec, { ...view, source: { kind: 'all' as const } })).toMatchObject({ source: { kind: 'all' } });
    expect(viewCodec.decode({ ...view, source: { kind: 'all', id: 'x' } }, undefined)).toBeNull();
    expect(viewCodec.decode({ ...view, source: { kind: 'type' } }, undefined)).toBeNull();
    expect(viewCodec.decode({ ...view, kind: 'timeline' }, undefined)).toBeNull();
    expect(viewCodec.decode({ ...view, pageSize: 201 }, undefined)).toBeNull();
    expect(viewCodec.decode({ ...view, query: { filters: Array.from({ length: 11 }, () => ({})) } }, undefined)).toBeNull();
    expect(viewCodec.decode({ ...view, query: { sorts: Array.from({ length: 6 }, () => ({})) } }, undefined)).toBeNull();
    const search = { id: PROP, name: 'Due soon', query: { text: 'due' }, smartCollectionOf: ITEM, position: 0, ...version };
    expect(trip(savedSearchCodec, search)).toEqual(search);
    expect(trip(savedSearchCodec, { ...search, smartCollectionOf: null })).toMatchObject({ smartCollectionOf: null });
    expect(savedSearchCodec.decode({ ...search, name: '' }, undefined)).toBeNull();
  });

  it('never throws on garbage and yields null or a re-decodable value', () => {
    fc.assert(fc.property(fc.anything(), (raw) => {
      for (const codec of Object.values(SAVESPHERE_STRUCTURE_CODECS)) {
        expect(() => codec.decode(raw, undefined)).not.toThrow();
        const out = codec.decode(raw, undefined);
        if (out !== null) expect(codec.decode(JSON.parse(JSON.stringify(codec.encode(out))), undefined)).toEqual(JSON.parse(JSON.stringify(out)));
      }
    }), { numRuns: 200 });
  });
  it('round-trips a task completion (Milestone 1015) and refuses a malformed one', () => {
    const completion = { id: `${ITEM}-c1`, taskId: ITEM, completedAt: T, satisfiedDue: '2026-12-14' };
    expect(trip(taskCompletionCodec, completion)).toEqual(completion);
    expect(taskCompletionCodec.idOf(completion)).toBe(completion.id);
    expect(taskCompletionCodec.decode({ ...completion, satisfiedDue: undefined }, undefined)).toEqual({ ...completion, satisfiedDue: null });
    expect(taskCompletionCodec.decode({ ...completion, completedAt: 'tomorrow' }, undefined)).toBeNull();
    expect(taskCompletionCodec.decode({ ...completion, taskId: '' }, undefined)).toBeNull();
    expect(taskCompletionCodec.decode({ ...completion, id: 'x'.repeat(129) }, undefined)).toBeNull();
    expect(taskCompletionCodec.decode({ ...completion, satisfiedDue: 5 }, undefined)).toBeNull();
    expect(taskCompletionCodec.decode(null, undefined)).toBeNull();
  });
  it('round-trips a reminder (Milestone 1016) and refuses a malformed one', () => {
    const reminder = { id: `rem:${ITEM}:due:0`, itemId: ITEM, kind: 'due' as const, at: T, state: 'snoozed' as const, snoozedUntil: '2026-12-14T01:00:00.000Z', updatedAt: T };
    expect(trip(reminderCodec, reminder)).toEqual(reminder);
    expect(reminderCodec.idOf(reminder)).toBe(reminder.id);
    expect(reminderCodec.decode({ ...reminder, snoozedUntil: undefined }, undefined)).toEqual({ ...reminder, snoozedUntil: null });
    expect(reminderCodec.decode({ ...reminder, kind: 'weekly' }, undefined)).toBeNull();
    expect(reminderCodec.decode({ ...reminder, state: 'ringing' }, undefined)).toBeNull();
    expect(reminderCodec.decode({ ...reminder, at: 'soon' }, undefined)).toBeNull();
    expect(reminderCodec.decode({ ...reminder, itemId: '' }, undefined)).toBeNull();
    expect(reminderCodec.decode({ ...reminder, snoozedUntil: 5 }, undefined)).toBeNull();
    expect(reminderCodec.decode(null, undefined)).toBeNull();
  });
  it('round-trips a card state and a card review (Milestone 1018) and refuses malformed ones', () => {
    const scheduling = { due: T, stability: 2.5, difficulty: 5.1, elapsedDays: 1, scheduledDays: 3, learningStep: 0, reps: 2, lapses: 0, state: 'review' as const, lastReview: T };
    const card = { ...scheduling, itemId: ITEM, ordinal: 2, cardKey: 'fc_abc', kind: 'cloze' as const, updatedAt: T, revision: 3 };
    expect(trip(cardStateCodec, card)).toEqual(card);
    expect(cardStateCodec.idOf(card)).toBe(`${ITEM}:2`);
    expect(cardStateCodec.decode({ ...card, cardKey: undefined, lastReview: undefined }, undefined)).toEqual({ ...card, cardKey: null, lastReview: null });
    for (const bad of [{ ordinal: 99 }, { ordinal: -1 }, { state: 'lost' }, { kind: 'x' }, { revision: 0 }, { due: 'soon' }, { stability: -1 }, { reps: 1.5 }, { itemId: '' }, { cardKey: '' }]) {
      expect(cardStateCodec.decode({ ...card, ...bad }, undefined), JSON.stringify(bad)).toBeNull();
    }
    const review = { id: '0198f8a0-0000-7000-8000-000000000009', itemId: ITEM, ordinal: 0, kind: 'review' as const, rating: 3, reviewedAt: T, durationMs: 1200, stateBefore: { ...scheduling, state: 'new' as const, lastReview: null }, targetId: null };
    expect(trip(cardReviewCodec, review)).toEqual(review);
    const undo = { id: 'u-1', itemId: ITEM, ordinal: 0, kind: 'undo' as const, rating: null, reviewedAt: T, durationMs: 0, stateBefore: null, targetId: review.id };
    expect(trip(cardReviewCodec, undo)).toEqual(undo);
    for (const bad of [{ id: 'has:colon' }, { id: '' }, { rating: 5 }, { rating: 0 }, { rating: null }, { targetId: 'x' }, { durationMs: -1 }, { reviewedAt: 'x' }, { ordinal: 99 }, { stateBefore: { due: 'x' } }, { kind: 'redo' }]) {
      expect(cardReviewCodec.decode({ ...review, ...bad }, undefined), JSON.stringify(bad)).toBeNull();
    }
    for (const bad of [{ rating: 3 }, { targetId: 'has:colon' }, { targetId: null }, { stateBefore: review.stateBefore }]) {
      expect(cardReviewCodec.decode({ ...undo, ...bad }, undefined), JSON.stringify(bad)).toBeNull();
    }
    expect(cardReviewCodec.decode(null, undefined)).toBeNull();
    expect(cardStateCodec.decode('x', undefined)).toBeNull();
  });
});

describe('item pins codec (Milestone 1032, PD-257)', () => {
  it('round-trips the wire shape and idOf is the item id', () => {
    const entity = { itemId: ITEM, pins: ['title', 'destination'] as const };
    expect(itemPinsCodec.encode(entity)).toEqual({ itemId: ITEM, pins: { title: true, destination: true } });
    expect(trip(itemPinsCodec, entity)).toEqual(entity);
    expect(itemPinsCodec.idOf(entity)).toBe(ITEM);
  });

  it('follows the evolution rule: an absent pins key is no pins, unknown names and non-true flags are dropped, canonical order', () => {
    expect(itemPinsCodec.decode({ itemId: ITEM }, undefined)).toEqual({ itemId: ITEM, pins: [] });
    expect(itemPinsCodec.decode({ itemId: ITEM, pins: { destination: true, title: true, tags: false, admin: true, type: 'yes' } }, undefined)).toEqual({ itemId: ITEM, pins: ['title', 'destination'] });
    expect(itemPinsCodec.decode({ itemId: ITEM, pins: ['tags', 'tags', 'nope', 7, 'type'] }, undefined)).toEqual({ itemId: ITEM, pins: ['type', 'tags'] });
    expect(itemPinsCodec.decode(JSON.parse('{"itemId":"' + ITEM + '","pins":{"__proto__":{"title":true}}}'), undefined)).toEqual({ itemId: ITEM, pins: [] });
  });

  it('refuses garbage without throwing', () => {
    for (const raw of [null, undefined, 3, 'x', [], {}, { itemId: '' }, { itemId: 7 }]) expect(itemPinsCodec.decode(raw, undefined)).toBeNull();
  });
  it('item resurface: round-trips, drops unknown keys and malformed instants, never throws', () => {
    const entity = { itemId: ITEM, dismissedAt: '2026-12-01T10:00:00.000Z', snoozedUntil: '2026-12-20T10:00:00.000Z', never: true as const };
    expect(trip(itemResurfaceCodec, entity)).toEqual(entity);
    expect(itemResurfaceCodec.idOf(entity)).toBe(ITEM);
    expect(itemResurfaceCodec.decode({ itemId: ITEM }, undefined)).toEqual({ itemId: ITEM });
    expect(itemResurfaceCodec.decode({ itemId: ITEM, dismissedAt: 'yesterday', snoozedUntil: 5, never: 'true', admin: true }, undefined)).toEqual({ itemId: ITEM });
    expect(itemResurfaceCodec.decode({ itemId: ITEM, resurface: { never: true, snoozedUntil: '2026-12-20T10:00:00Z' } }, undefined)).toEqual({ itemId: ITEM, snoozedUntil: '2026-12-20T10:00:00.000Z', never: true });
    expect(itemResurfaceCodec.decode(JSON.parse('{"itemId":"' + ITEM + '","resurface":{"__proto__":{"never":true}}}'), undefined)).toEqual({ itemId: ITEM });
    for (const raw of [null, undefined, 3, 'x', [], {}, { itemId: '' }, { itemId: 7 }]) expect(itemResurfaceCodec.decode(raw, undefined)).toBeNull();
  });
});
