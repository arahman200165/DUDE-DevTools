import { afterEach, describe, expect, it } from 'vitest';
import { PROPERTIES_PER_TYPE_MAX } from '@dude-devtools/savesphere';
import { fail, openStructureFixture } from './structure-fixture.js';

let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: 'green' }] };

describe('properties service: definitions', () => {
  it('creates a definition: a feed row, an audit row with ids and a kind only, the next position, a default config', () => {
    fx = openStructureFixture();
    const project = fx.type('Project');
    const status = fx.property(project.id, 'Status', 'select', OPTIONS);
    const due = fx.property(project.id, 'Due', 'date');
    expect(status).toMatchObject({ typeId: project.id, name: 'Status', kind: 'select', builtin: false, revision: 1, position: 0, config: OPTIONS });
    expect(due).toMatchObject({ position: 1, config: { includeTime: false, timeZone: 'owner' } });
    expect(fx.feed().filter((f) => f.entity_kind === 'property-def')).toEqual([
      { entity_kind: 'property-def', entity_id: status.id, op: 'upsert', revision: 1 },
      { entity_kind: 'property-def', entity_id: due.id, op: 'upsert', revision: 1 },
    ]);
    const audits = fx.outbox().filter((row) => row.event === 'savesphere.property-defined').map((row) => JSON.parse(row.payload_json));
    expect(audits[0]).toEqual({ propertyId: status.id, typeId: project.id, kind: 'select' });
    expect(JSON.stringify(fx.outbox())).not.toContain('To do');
    expect(fx.structure.properties.list(project.id).map((p) => p.name)).toEqual(['Status', 'Due']);
    expect(fx.structure.types.get(project.id)!.properties).toHaveLength(2);
    expect(fx.structure.properties.create({ id: status.id, typeId: project.id, name: 'x', kind: 'text' }, fx.owner).id).toBe(status.id);
  });

  it('refuses a duplicate name (case-insensitive, per type), a bad config, an unknown type and the 65th definition; the same name on another type is fine', () => {
    fx = openStructureFixture();
    const project = fx.type('Project');
    const other = fx.type('Other');
    fx.property(project.id, 'Status', 'text');
    expect(fail(() => fx.property(project.id, 'status', 'number')).code).toBe('name-taken');
    expect(fx.property(other.id, 'Status', 'text').typeId).toBe(other.id);
    expect(fail(() => fx.property(project.id, 'S', 'select', { options: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }] })).code).toBe('invalid-config');
    expect(fail(() => fx.property(project.id, 'Rel', 'relation', { targetTypeId: 'builtin:nope' })).code).toBe('invalid-config');
    expect(fail(() => fx.property(project.id, 'Rel', 'relation', { targetTypeId: '0198f8a0-0000-7000-8000-000000000000' })).code).toBe('invalid-config');
    expect(fail(() => fx.property('0198f8a0-0000-7000-8000-000000000000', 'x', 'text')).code).toBe('not-found');
    for (let n = 1; n < PROPERTIES_PER_TYPE_MAX; n += 1) fx.property(project.id, `P${n}`, 'text');
    expect(fail(() => fx.property(project.id, 'one too many', 'text')).code).toBe('limit-exceeded');
  });

  it('renames and reconfigures; a changed kind is refused with kind-change-requires-preview; removing a select option clears the values that use it', () => {
    fx = openStructureFixture();
    const project = fx.type('Project');
    const status = fx.property(project.id, 'Status', 'select', OPTIONS);
    const tags = fx.property(project.id, 'Labels', 'multi-select', OPTIONS);
    const a = fx.typed(project.id, 'A');
    const b = fx.typed(project.id, 'B');
    fx.structure.itemProperties.write(a.id, [{ propertyId: status.id, value: 'done', basedOnRevision: 0 }, { propertyId: tags.id, value: ['todo', 'done'], basedOnRevision: 0 }], fx.owner);
    fx.structure.itemProperties.write(b.id, [{ propertyId: status.id, value: 'todo', basedOnRevision: 0 }], fx.owner);
    expect(fx.structure.properties.update(status.id, { name: 'Phase' }, fx.owner)).toMatchObject({ name: 'Phase', revision: 2 });
    expect(fx.structure.properties.update(status.id, { name: 'Phase' }, fx.owner).revision).toBe(2);
    expect(fail(() => fx.structure.properties.update(status.id, { kind: 'text' }, fx.owner)).code).toBe('kind-change-requires-preview');
    expect(fail(() => fx.structure.properties.update(status.id, { name: 'labels' }, fx.owner)).code).toBe('name-taken');
    expect(fail(() => fx.structure.properties.update(status.id, {}, fx.owner)).code).toBe('invalid');

    const itemRevision = fx.items.get(a.id)!.revision;
    fx.structure.properties.update(status.id, { config: { options: [{ id: 'todo', name: 'To do', color: null }] } }, fx.owner);
    fx.structure.properties.update(tags.id, { config: { options: [{ id: 'todo', name: 'To do', color: null }] } }, fx.owner);
    expect(fx.structure.itemProperties.get(a.id).values.map((v) => [v.propertyId, v.value])).toEqual([[tags.id, ['todo']]]);
    expect(fx.structure.itemProperties.get(b.id).values.map((v) => [v.propertyId, v.value])).toEqual([[status.id, 'todo']]);
    expect(fx.items.get(a.id)!.revision).toBeGreaterThan(itemRevision);
    expect(fx.feed().filter((f) => f.entity_kind === 'item-property' && f.entity_id === `${a.id}:${status.id}`).map((f) => f.op)).toEqual(['upsert', 'delete']);
  });

  it('deletes softly: values stay but are no longer returned or indexed; a built-in is refused', () => {
    fx = openStructureFixture();
    const project = fx.type('Project');
    const note = fx.property(project.id, 'Note', 'text');
    const item = fx.typed(project.id);
    fx.structure.itemProperties.write(item.id, [{ propertyId: note.id, value: 'findable zebra', basedOnRevision: 0 }], fx.owner);
    expect(fx.search.search({ q: 'zebra' }).results.map((r) => r.item.id)).toEqual([item.id]);
    const gone = fx.structure.properties.delete(note.id, fx.owner);
    expect(gone.property.deletedAt).not.toBeNull();
    expect(gone.brokenDependents).toEqual([]);
    expect(fx.structure.properties.list(project.id)).toEqual([]);
    expect(fx.structure.properties.list(project.id, { includeDeleted: true })).toHaveLength(1);
    expect(fx.structure.itemProperties.get(item.id).values).toEqual([]);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM item_properties').get()).toEqual({ n: 1 });
    expect(fx.search.search({ q: 'zebra' }).results).toEqual([]);
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: note.id, value: 'x', basedOnRevision: 0 }], fx.owner)).code).toBe('unknown-property');
    expect(fx.property(project.id, 'Note', 'text').name).toBe('Note');
    fx.db.prepare("UPDATE property_defs SET builtin = 1 WHERE name = 'Note' AND deleted_at IS NULL").run();
    const builtin = fx.structure.properties.list(project.id)[0]!;
    expect(fail(() => fx.structure.properties.delete(builtin.id, fx.owner)).code).toBe('builtin-protected');
  });

  it('reorders one type\'s definitions', () => {
    fx = openStructureFixture();
    const project = fx.type('Project');
    const a = fx.property(project.id, 'A', 'text');
    const b = fx.property(project.id, 'B', 'text');
    const c = fx.property(project.id, 'C', 'text');
    expect(fx.structure.properties.reorder(project.id, [c.id, a.id], fx.owner).map((p) => p.name)).toEqual(['C', 'A', 'B']);
    expect(fail(() => fx.structure.properties.reorder(project.id, [b.id, b.id], fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.properties.reorder(project.id, ['nope'], fx.owner)).code).toBe('invalid');
  });
});

describe('properties service: formulas and rollups are checked by the engine', () => {
  const prop = (id: string): string => `prop("${id}")`;

  it('type-checks a formula at save time, refuses a bad one and a cycle, and never stores a value for it', () => {
    fx = openStructureFixture();
    const project = fx.type('Project');
    const estimate = fx.property(project.id, 'Estimate', 'number');
    const twice = fx.property(project.id, 'Twice', 'formula', { source: `${prop(estimate.id)} * 2` });
    expect(twice.kind).toBe('formula');
    const bad = fail(() => fx.property(project.id, 'Bad', 'formula', { source: `${prop(estimate.id)} +` }));
    expect(bad.code).toBe('invalid-formula');
    expect(bad.message).toMatch(/character \d+/);
    expect(fail(() => fx.property(project.id, 'Empty', 'formula', { source: '' })).code).toBe('invalid-formula');
    expect(fail(() => fx.property(project.id, 'Missing', 'formula', { source: `${prop('nope')} + 1` })).code).toBe('invalid-formula');
    const next = fx.property(project.id, 'Next', 'formula', { source: `${prop(twice.id)} + 1` });
    expect(fail(() => fx.structure.properties.update(twice.id, { config: { source: `${prop(next.id)} + 1` } }, fx.owner)).code).toBe('cycle');
    expect(fx.structure.properties.get(twice.id)!.config).toEqual({ source: `${prop(estimate.id)} * 2` });
    const item = fx.typed(project.id);
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: twice.id, value: 4, basedOnRevision: 0 }], fx.owner)).code).toBe('computed-property');
  });

  it('checks a rollup against its relation and target, and marks dependents broken (never coerced) when a referenced property is deleted', () => {
    fx = openStructureFixture();
    const project = fx.type('Project');
    const task = fx.type('Work');
    const estimate = fx.property(task.id, 'Estimate', 'number');
    const tasks = fx.property(project.id, 'Tasks', 'relation', { targetTypeId: task.id });
    const total = fx.property(project.id, 'Total', 'rollup', { relationPropertyId: tasks.id, targetPropertyId: estimate.id, aggregate: 'sum' });
    expect(total.kind).toBe('rollup');
    expect(fail(() => fx.property(project.id, 'Bad', 'rollup', { relationPropertyId: estimate.id, targetPropertyId: estimate.id, aggregate: 'sum' })).code).toBe('invalid-formula');
    const doubled = fx.property(project.id, 'Doubled', 'formula', { source: `${prop(total.id)} * 2` });
    const result = fx.structure.properties.delete(estimate.id, fx.owner);
    expect(result.brokenDependents.map((d) => d.propertyId).sort()).toEqual([doubled.id, total.id].sort());
    expect(fx.structure.properties.get(total.id)!.needsReview).toBe(true);
    expect(fx.structure.properties.get(doubled.id)!.needsReview).toBe(true);
    // Fixing the definition clears the mark.
    const other = fx.property(task.id, 'Points', 'number');
    expect(fx.structure.properties.update(total.id, { config: { relationPropertyId: tasks.id, targetPropertyId: other.id, aggregate: 'sum' } }, fx.owner).needsReview).toBe(false);
  });
});
