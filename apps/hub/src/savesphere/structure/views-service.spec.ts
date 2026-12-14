import { afterEach, describe, expect, it } from 'vitest';
import { InvalidQueryError } from '../context.js';
import { VIEWS_PER_OWNER_MAX } from './views-service.js';
import { fail, openStructureFixture } from './structure-fixture.js';

let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const invalid = (fn: () => unknown): InvalidQueryError => { try { fn(); } catch (error) { if (error instanceof InvalidQueryError) return error; throw error; } throw new Error('expected an InvalidQueryError'); };
const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] };

function setup() {
  fx = openStructureFixture();
  const type = fx.type('Project');
  const status = fx.property(type.id, 'Status', 'select', OPTIONS);
  const est = fx.property(type.id, 'Est', 'number');
  return { type, status, est };
}

describe('views service', () => {
  it('stores a view in its canonical form with a feed row and an audit row that carries no name or value', () => {
    const { status, est } = setup();
    const view = fx.structure.views.create({
      name: '  Open work  ', kind: 'table', source: { kind: 'type', id: 'builtin:task' },
      query: { text: 'plan', filters: [{ conditions: [{ field: 'property', propertyId: status.id, op: 'is', value: 'todo' }] }], sorts: [{ by: 'property', propertyId: est.id }], groupBy: status.id },
      visibleProperties: [status.id, est.id], pageSize: 25,
    }, fx.owner);
    expect(view).toMatchObject({ name: 'Open work', kind: 'table', source: { kind: 'type', id: 'builtin:task' }, pageSize: 25, position: 0, revision: 1, deletedAt: null, visibleProperties: [status.id, est.id] });
    expect(view.query).toEqual({
      text: 'plan', filters: [{ mode: 'and', conditions: [{ field: 'property', propertyId: status.id, op: 'is', value: 'todo' }] }], sorts: [{ by: 'property', propertyId: est.id, dir: 'asc' }], groupBy: status.id,
    });
    expect(fx.feed().filter((row) => row.entity_kind === 'view')).toEqual([{ entity_kind: 'view', entity_id: view.id, op: 'upsert', revision: 1 }]);
    const audit = fx.outbox().filter((row) => row.event === 'savesphere.view-created');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload_json).not.toContain('Open work');
    expect(audit[0]!.payload_json).not.toContain('plan');
    expect(audit[0]!.payload_json).toContain(view.id);
  });

  it('refuses an invalid query with the closed issues and writes nothing', () => {
    setup();
    const before = fx.feed().length;
    const error = invalid(() => fx.structure.views.create({ name: 'Bad', kind: 'list', query: { filters: [{ conditions: [{ field: 'property', propertyId: '0198f8a0-0000-7000-8000-000000000000', op: 'empty' }] }] } }, fx.owner));
    expect(error.issues[0]).toMatchObject({ code: 'unknown-property', path: 'filters[0].conditions[0].propertyId' });
    expect(invalid(() => fx.structure.views.create({ name: 'Bad', kind: 'list', pageSize: 5, query: { filters: [{ conditions: [{ field: 'tags', op: 'nope' }] }] } }, fx.owner)).issues.length).toBeGreaterThan(0);
    expect(fx.structure.views.list()).toEqual([]);
    expect(fx.feed()).toHaveLength(before);
  });

  it('checks the name, the kind, the page size and the id', () => {
    setup();
    expect(fail(() => fx.structure.views.create({ name: '   ', kind: 'list' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.views.create({ name: 'x'.repeat(121), kind: 'list' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.views.create({ name: 'V', kind: 'matrix' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.views.create({ name: 'V', kind: 'list', pageSize: 201 }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.views.create({ id: 'not-a-uuid', name: 'V', kind: 'list' }, fx.owner)).code).toBe('invalid');
    // Names are not unique: two views may share one.
    fx.structure.views.create({ name: 'Same', kind: 'list' }, fx.owner);
    expect(fx.structure.views.create({ name: 'same', kind: 'board' }, fx.owner).name).toBe('same');
  });

  it('replays a create by id harmlessly and refuses the same id with other content', () => {
    setup();
    const id = '0198f8a0-0000-7000-8000-0000000000e1';
    const first = fx.structure.views.create({ id, name: 'One', kind: 'list' }, fx.owner);
    expect(fx.structure.views.create({ id, name: 'One', kind: 'list' }, fx.owner)).toEqual(first);
    expect(fail(() => fx.structure.views.create({ id, name: 'Other', kind: 'list' }, fx.owner)).code).toBe('exists');
    expect(fx.structure.views.list()).toHaveLength(1);
  });

  it('allows at most 200 live views; a deleted one frees its place', () => {
    setup();
    for (let i = 0; i < VIEWS_PER_OWNER_MAX; i++) fx.structure.views.create({ name: `V${i}`, kind: 'list' }, fx.owner);
    expect(fail(() => fx.structure.views.create({ name: 'one too many', kind: 'list' }, fx.owner)).code).toBe('limit-exceeded');
    fx.structure.views.delete(fx.structure.views.list()[0]!.id, fx.owner);
    expect(fx.structure.views.create({ name: 'fits', kind: 'list' }, fx.owner).name).toBe('fits');
  }, 60_000);

  it('updates field by field: a stale edit applies its own field and keeps the other fields as they are now', () => {
    const { est } = setup();
    const view = fx.structure.views.create({ name: 'A', kind: 'list' }, fx.owner);
    const renamed = fx.structure.views.update(view.id, { name: 'B' }, fx.owner);
    expect(renamed.revision).toBe(2);
    const stale = fx.structure.views.update(view.id, { kind: 'gallery', pageSize: 10, visibleProperties: [est.id], basedOnRevision: 1 }, fx.owner);
    expect(stale).toMatchObject({ name: 'B', kind: 'gallery', pageSize: 10, visibleProperties: [est.id], revision: 3 });
    expect(fx.structure.views.update(view.id, { name: 'B' }, fx.owner).revision).toBe(3); // unchanged: no revision, no feed row
    expect(fail(() => fx.structure.views.update(view.id, {}, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.views.update(view.id, { name: 'C', basedOnRevision: 99 }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.views.update('0198f8a0-0000-7000-8000-000000000000', { name: 'C' }, fx.owner)).code).toBe('not-found');
    expect(fx.feed().filter((row) => row.entity_kind === 'view').map((row) => row.revision)).toEqual([1, 2, 3]);
  });

  it('soft-deletes with a feed row carrying deletedAt, hides it from the list, and answers a repeat as it is', () => {
    setup();
    const view = fx.structure.views.create({ name: 'Gone', kind: 'list' }, fx.owner);
    const deleted = fx.structure.views.delete(view.id, fx.owner);
    expect(deleted.deletedAt).not.toBeNull();
    expect(fx.structure.views.list()).toEqual([]);
    expect(fx.structure.views.list({ includeDeleted: true })).toHaveLength(1);
    expect(fx.structure.views.delete(view.id, fx.owner)).toEqual(deleted);
    expect(fail(() => fx.structure.views.update(view.id, { name: 'x' }, fx.owner)).code).toBe('not-found');
    expect(fx.feed().filter((row) => row.entity_kind === 'view').map((row) => row.revision)).toEqual([1, 2]);
    expect(fx.outbox().map((row) => row.event).filter((event) => event.startsWith('savesphere.view-'))).toEqual(['savesphere.view-created', 'savesphere.view-deleted']);
  });

  it('reorders: the requested ids first, a repeated or unknown id refuses the whole request', () => {
    setup();
    const [a, b, c] = ['A', 'B', 'C'].map((name) => fx.structure.views.create({ name, kind: 'list' }, fx.owner));
    expect(fx.structure.views.reorder([c!.id, a!.id], fx.owner).map((v) => v.name)).toEqual(['C', 'A', 'B']);
    expect(fail(() => fx.structure.views.reorder([a!.id, a!.id], fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.views.reorder(['0198f8a0-0000-7000-8000-000000000000'], fx.owner)).code).toBe('invalid');
    expect(fx.structure.views.list().map((v) => v.name)).toEqual(['C', 'A', 'B']);
    void b;
  });

  it('prunes what the owner deleted before saving: a deleted property and a removed select option; a never-existing property is still refused', () => {
    const { type, status, est } = setup();
    const gone = fx.property(type.id, 'Gone', 'number');
    const view = fx.structure.views.create({
      name: 'Stale', kind: 'table',
      query: { filters: [{ conditions: [{ field: 'property', propertyId: status.id, op: 'any-of', values: ['todo', 'done'] }, { field: 'property', propertyId: gone.id, op: 'gt', value: 1 }] }], sorts: [{ by: 'property', propertyId: gone.id }, { by: 'title' }] },
      visibleProperties: [est.id, gone.id],
    }, fx.owner);
    fx.structure.properties.delete(gone.id, fx.owner);
    fx.structure.properties.update(status.id, { config: { options: [{ id: 'todo', name: 'To do', color: null }] } }, fx.owner);
    // Reading the stored view for evaluation prunes in memory; the stored row is repaired by the next save.
    const raw = fx.structure.views.storedQueryInput(fx.structure.views.get(view.id)!) as { filters: Array<{ conditions: unknown[] }>; sorts: unknown[]; visibleProperties: string[] };
    expect(raw.filters[0]!.conditions).toEqual([{ field: 'property', propertyId: status.id, op: 'any-of', values: ['todo'] }]);
    expect(raw.sorts).toEqual([{ by: 'title', dir: 'asc' }]);
    expect(raw.visibleProperties).toEqual([est.id]);
    const saved = fx.structure.views.update(view.id, { name: 'Repaired' }, fx.owner);
    expect(JSON.stringify(saved.query)).not.toContain(gone.id);
    expect(saved.visibleProperties).toEqual([est.id]);
    expect(invalid(() => fx.structure.views.update(view.id, { visibleProperties: ['0198f8a0-0000-7000-8000-000000000000'] }, fx.owner)).issues[0]!.code).toBe('unknown-property');
  });

  it('refuses a saved-search source that does not exist', () => {
    setup();
    expect(invalid(() => fx.structure.views.create({ name: 'S', kind: 'list', source: { kind: 'saved-search', id: '01990000-0000-7000-8000-000000000009' } }, fx.owner)).issues[0]!.code).toBe('invalid-source');
  });
});
