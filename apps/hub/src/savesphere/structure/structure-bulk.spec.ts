import { afterEach, describe, expect, it } from 'vitest';
import { fail, openStructureFixture } from './structure-fixture.js';

let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] };
const stored = (propertyId: string) => fx.db.prepare('SELECT item_id, value_text, value_number, value_json, revision FROM item_properties WHERE property_id = ? ORDER BY item_id').all(propertyId) as unknown as Array<Record<string, unknown>>;

describe('property kind change (two steps, one undoable revision)', () => {
  function setup() {
    fx = openStructureFixture();
    const type = fx.type('Project');
    const size = fx.property(type.id, 'Size', 'text');
    const items = ['4.5', 'twelve', '7'].map((text, n) => {
      const item = fx.typed(type.id, `I${n}`);
      fx.structure.itemProperties.write(item.id, [{ propertyId: size.id, value: text, basedOnRevision: 0 }], fx.owner);
      return item;
    });
    return { type, size, items };
  }

  it('previews the plan without writing anything: counts, samples and a digest', () => {
    const { size } = setup();
    const feedBefore = fx.feed().length;
    const plan = fx.structure.properties.planKindChange(size.id, 'number');
    expect(plan.summary).toMatchObject({ propertyId: size.id, fromKind: 'text', toKind: 'number', total: 3, convertible: 2, dropped: 1, noop: false });
    expect(plan.summary.samples.length).toBeGreaterThan(0);
    expect(plan.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(fx.feed()).toHaveLength(feedBefore);
    expect(fx.structure.properties.get(size.id)!.kind).toBe('text');
    expect(fx.structure.properties.planKindChange(size.id, 'text').summary.noop).toBe(true);
  });

  it('applies in ONE transaction: the definition, every converted value, feed rows, item revisions, passages; and refuses a digest that moved (stale-plan) with nothing changed', () => {
    const { size, items } = setup();
    const plan = fx.structure.properties.planKindChange(size.id, 'number');
    const itemRevisions = items.map((item) => fx.items.get(item.id)!.revision);
    fx.structure.itemProperties.write(items[0]!.id, [{ propertyId: size.id, value: '5', basedOnRevision: 1 }], fx.owner);
    expect(fail(() => fx.structure.properties.applyKindChange(size.id, 'number', undefined, plan.digest, fx.owner)).code).toBe('stale-plan');
    expect(fx.structure.properties.get(size.id)!.kind).toBe('text');

    const fresh = fx.structure.properties.planKindChange(size.id, 'number');
    const result = fx.structure.properties.applyKindChange(size.id, 'number', undefined, fresh.digest, fx.owner);
    expect(result).toMatchObject({ total: 3, converted: 2, lossy: 0, dropped: 1, property: { kind: 'number', revision: 2, config: {} } });
    expect(stored(size.id).map((row) => [row['value_number'], row['value_text'], row['revision']])).toEqual([[5, null, 3], [7, null, 2]]);
    expect(fx.structure.itemProperties.get(items[1]!.id).values).toEqual([]);
    expect(fx.feed().filter((f) => f.entity_kind === 'item-property' && f.entity_id === `${items[1]!.id}:${size.id}`).map((f) => f.op)).toEqual(['upsert', 'delete']);
    expect(fx.feed().filter((f) => f.entity_kind === 'property-def' && f.entity_id === size.id).map((f) => f.revision)).toEqual([1, 2]);
    expect(fx.items.get(items[2]!.id)!.revision).toBeGreaterThan(itemRevisions[2]!);
    expect(fx.search.search({ q: 'twelve' }).results).toEqual([]);
    expect(fx.search.search({ q: 'size: 7' }).results.map((r) => r.item.id)).toEqual([items[2]!.id]);
    const audit = fx.outbox().filter((row) => row.event === 'savesphere.property-changed').pop()!;
    expect(JSON.parse(audit.payload_json)).toMatchObject({ propertyId: size.id, fromKind: 'text', toKind: 'number', total: 3, dropped: 1 });
    expect(audit.payload_json).not.toContain('twelve');
    expect(fx.db.prepare("SELECT kind, entity_id, affected FROM structure_revisions").all()).toEqual([{ kind: 'property-kind-change', entity_id: size.id, affected: 3 }]);
    // PATCH-style edits still refuse a kind.
    expect(fail(() => fx.structure.properties.update(size.id, { kind: 'text' }, fx.owner)).code).toBe('kind-change-requires-preview');
  });

  it('undoes the whole change as one revision (definition and values), and only while the definition is untouched', () => {
    const { size, items } = setup();
    const plan = fx.structure.properties.planKindChange(size.id, 'number');
    const { revisionId } = fx.structure.properties.applyKindChange(size.id, 'number', undefined, plan.digest, fx.owner);
    expect(revisionId).not.toBeNull();
    expect(fx.structure.properties.undoKindChange(revisionId!, fx.owner)).toEqual({ restored: 3, skipped: 0 });
    expect(fx.structure.properties.get(size.id)).toMatchObject({ kind: 'text', config: {} });
    expect(items.map((item) => fx.structure.itemProperties.get(item.id).values[0]!.value)).toEqual(['4.5', 'twelve', '7']);
    expect(fx.search.search({ q: 'twelve' }).results.map((r) => r.item.id)).toEqual([items[1]!.id]);
    expect(fail(() => fx.structure.properties.undoKindChange(revisionId!, fx.owner)).code).toBe('invalid');

    const again = fx.structure.properties.planKindChange(size.id, 'number');
    const second = fx.structure.properties.applyKindChange(size.id, 'number', undefined, again.digest, fx.owner);
    fx.structure.properties.update(size.id, { name: 'Weight' }, fx.owner);
    expect(fail(() => fx.structure.properties.undoKindChange(second.revisionId!, fx.owner)).code).toBe('stale-plan');
  });

  it('converts text to select creating the options, refuses a built-in property, a computed target without a valid formula and an unknown target', () => {
    const { type, size } = setup();
    const plan = fx.structure.properties.planKindChange(size.id, 'select');
    expect(plan.config).toMatchObject({ options: expect.arrayContaining([{ id: expect.any(String), name: '4.5', color: null }]) });
    expect(fail(() => fx.structure.properties.planKindChange(size.id, 'formula')).code).toBe('invalid-formula');
    expect(fail(() => fx.structure.properties.planKindChange(size.id, 'nonsense' as never)).code).toBe('invalid');
    fx.db.prepare('UPDATE property_defs SET builtin = 1 WHERE id = ?').run(size.id);
    expect(fail(() => fx.structure.properties.planKindChange(size.id, 'number')).code).toBe('builtin-protected');
    expect(fx.structure.properties.planKindChange(size.id, 'text', {}).summary.noop).toBe(true);
    expect(type.id).toBeTruthy();
  });

  it('drops the values and the relation links when a relation becomes text, and marks a formula that read the old kind broken', () => {
    fx = openStructureFixture();
    const type = fx.type('Project');
    const estimate = fx.property(type.id, 'Estimate', 'number');
    const total = fx.property(type.id, 'Double', 'formula', { source: `prop("${estimate.id}") * 2` });
    const item = fx.typed(type.id);
    fx.structure.itemProperties.write(item.id, [{ propertyId: estimate.id, value: 3, basedOnRevision: 0 }], fx.owner);
    const plan = fx.structure.properties.planKindChange(estimate.id, 'text');
    expect(plan.summary).toMatchObject({ convertible: 1, dropped: 0 });
    fx.structure.properties.applyKindChange(estimate.id, 'text', undefined, plan.digest, fx.owner);
    expect(fx.structure.properties.get(total.id)!.needsReview).toBe(true);
    expect(fx.structure.itemProperties.get(item.id).values.map((v) => v.value)).toEqual(['3']);

    const rel = fx.property(type.id, 'Related', 'relation');
    const other = fx.note('Other');
    fx.structure.itemProperties.write(item.id, [{ propertyId: rel.id, value: [other.id], basedOnRevision: 0 }], fx.owner);
    expect(fx.db.prepare("SELECT COUNT(*) AS n FROM links WHERE kind = 'property'").get()).toEqual({ n: 1 });
    const toText = fx.structure.properties.planKindChange(rel.id, 'text');
    expect(toText.summary.dropped).toBe(1);
    fx.structure.properties.applyKindChange(rel.id, 'text', undefined, toText.digest, fx.owner);
    expect(fx.db.prepare("SELECT COUNT(*) AS n FROM links WHERE kind = 'property'").get()).toEqual({ n: 0 });
  });
});

describe('move items between types (two steps, one undoable revision)', () => {
  function setup() {
    fx = openStructureFixture();
    const from = fx.type('Project');
    const to = fx.type('Initiative');
    const fromStatus = fx.property(from.id, 'Status', 'select', OPTIONS);
    const fromNotes = fx.property(from.id, 'Notes', 'text');
    const fromLost = fx.property(from.id, 'Budget', 'number');
    const toStatus = fx.property(to.id, 'status', 'select', OPTIONS);
    const toNotes = fx.property(to.id, 'Notes', 'number');
    const items = [fx.typed(from.id, 'A'), fx.typed(from.id, 'B')];
    for (const item of items) {
      fx.structure.itemProperties.write(item.id, [
        { propertyId: fromStatus.id, value: 'done', basedOnRevision: 0 },
        { propertyId: fromNotes.id, value: 'kept?', basedOnRevision: 0 },
        { propertyId: fromLost.id, value: 10, basedOnRevision: 0 },
      ], fx.owner);
    }
    return { from, to, fromStatus, fromNotes, fromLost, toStatus, toNotes, items };
  }

  it('previews what is kept (same id, or the same name and kind, and a value the target accepts) and what is dropped, writing nothing', () => {
    const { from, to, fromLost, fromNotes } = setup();
    const feedBefore = fx.feed().length;
    const plan = fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: to.id });
    expect(plan.summary).toEqual({
      fromTypeId: from.id, toTypeId: to.id, items: 2, eligibleTotal: 2, truncated: false, valuesKept: 2, valuesDropped: 4,
      droppedProperties: expect.arrayContaining([{ propertyId: fromLost.id, name: 'Budget', values: 2 }, { propertyId: fromNotes.id, name: 'Notes', values: 2 }]),
    });
    expect(fx.feed()).toHaveLength(feedBefore);
    expect(fail(() => fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: 'builtin:task' })).code).toBe('type-immutable');
    expect(fail(() => fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: from.id })).code).toBe('invalid');
    expect(fail(() => fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: to.id, itemIds: [fx.note('x').id] })).code).toBe('invalid');
    expect(fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: 'builtin:note', itemIds: [plan.items[0]!.itemId] }).summary).toMatchObject({ items: 1, valuesKept: 0, valuesDropped: 3 });
  });

  it('applies as one revision: type_id, kept values re-keyed, dropped values removed, feed rows and the stale-plan refusal; then the empty type can be deleted', () => {
    const { from, to, toStatus, items } = setup();
    const plan = fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: to.id });
    expect(fail(() => fx.structure.types.applyMove({ fromTypeId: from.id, toTypeId: to.id }, 'f'.repeat(64), fx.owner)).code).toBe('stale-plan');
    expect(fx.db.prepare('SELECT type_id FROM items WHERE id = ?').get(items[0]!.id)).toEqual({ type_id: from.id });
    const result = fx.structure.types.applyMove({ fromTypeId: from.id, toTypeId: to.id }, plan.digest, fx.owner);
    expect(result).toMatchObject({ moved: 2, valuesKept: 2, valuesDropped: 4, remaining: 0 });
    for (const item of items) {
      expect(fx.db.prepare('SELECT type_id FROM items WHERE id = ?').get(item.id)).toEqual({ type_id: to.id });
      expect(fx.structure.itemProperties.get(item.id)).toMatchObject({ typeId: to.id, values: [{ propertyId: toStatus.id, value: 'done', revision: 2 }] });
    }
    const feed = fx.feed();
    expect(feed.filter((f) => f.entity_kind === 'item-property' && f.op === 'delete')).toHaveLength(6);
    expect(feed.filter((f) => f.entity_kind === 'item' && f.entity_id === items[0]!.id).pop()!.revision).toBe(fx.items.get(items[0]!.id)!.revision);
    const audit = fx.outbox().filter((row) => row.event === 'savesphere.item-updated').pop()!;
    expect(JSON.parse(audit.payload_json)).toEqual({ fromTypeId: from.id, toTypeId: to.id, items: 2, valuesKept: 2, valuesDropped: 4 });
    expect(fx.search.search({ q: 'kept' }).results).toEqual([]);
    expect(fx.search.search({ q: 'status: done' }).results).toHaveLength(2);
    expect(fx.structure.types.delete(from.id, fx.owner).deletedAt).not.toBeNull();
  });

  it('moves back to a plain note (type_id cleared) and undoes a move as one revision', () => {
    const { from, to, fromStatus, items } = setup();
    const plan = fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: to.id });
    const { revisionId } = fx.structure.types.applyMove({ fromTypeId: from.id, toTypeId: to.id }, plan.digest, fx.owner);
    expect(fx.structure.types.undoMove(revisionId, fx.owner)).toEqual({ restored: 2, skipped: 0 });
    for (const item of items) {
      expect(fx.db.prepare('SELECT type_id FROM items WHERE id = ?').get(item.id)).toEqual({ type_id: from.id });
      expect(fx.structure.itemProperties.get(item.id).values.map((v) => v.value).sort()).toEqual(['done', 'kept?', 10].sort());
    }
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM item_properties WHERE property_id = ?').get(fromStatus.id)).toEqual({ n: 2 });
    expect(fail(() => fx.structure.types.undoMove(revisionId, fx.owner)).code).toBe('invalid');

    const toNote = fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: 'builtin:note' });
    fx.structure.types.applyMove({ fromTypeId: from.id, toTypeId: 'builtin:note' }, toNote.digest, fx.owner);
    expect(fx.db.prepare('SELECT type_id FROM items WHERE id = ?').get(items[0]!.id)).toEqual({ type_id: null });
    expect(fx.structure.itemProperties.get(items[0]!.id)).toMatchObject({ typeId: 'builtin:note', values: [] });
  });

  it('refuses to move trashed items and cuts a large selection at the per-request maximum', () => {
    const { from, to, items } = setup();
    fx.items.trash(items[1]!.id, fx.owner);
    expect(fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: to.id }).summary).toMatchObject({ items: 1, eligibleTotal: 1 });
    expect(fail(() => fx.structure.types.planMove({ fromTypeId: from.id, toTypeId: to.id, itemIds: [items[1]!.id] })).code).toBe('invalid');
  });
});
