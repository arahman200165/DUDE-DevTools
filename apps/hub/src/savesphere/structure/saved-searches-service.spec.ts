import { afterEach, describe, expect, it } from 'vitest';
import { InvalidQueryError } from '../context.js';
import { SAVED_SEARCHES_PER_OWNER_MAX } from './saved-searches-service.js';
import { fail, openStructureFixture } from './structure-fixture.js';

/**
 * Saved searches (32-SS5, Milestone 1013, PD-246) on the real Hub migrations: the canonical stored form, the feed and audit rows, the 100 limit, stale references pruned on save, field-by-field edits,
 * the soft delete (refused while a smart collection uses the search), evaluation, and a view over a saved search (one level, never a chain).
 */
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
const is = (propertyId: string, value: string) => ({ conditions: [{ field: 'property', propertyId, op: 'is', value }] });

describe('saved searches service', () => {
  it('stores a search in its canonical form with a feed row and an audit row that carries no name or text', () => {
    const { status, est } = setup();
    const search = fx.structure.savedSearches.create({
      name: '  Open work  ', query: { text: 'plan', filters: [is(status.id, 'todo')], sorts: [{ by: 'property', propertyId: est.id }], groupBy: status.id },
    }, fx.owner);
    expect(search).toMatchObject({ name: 'Open work', position: 0, revision: 1, deletedAt: null, smartCollectionOf: null, needsReview: false, conflictOf: null });
    expect(search.query).toEqual({
      text: 'plan', filters: [{ mode: 'and', conditions: [{ field: 'property', propertyId: status.id, op: 'is', value: 'todo' }] }], sorts: [{ by: 'property', propertyId: est.id, dir: 'asc' }], groupBy: status.id,
    });
    expect(fx.feed().filter((row) => row.entity_kind === 'saved-search')).toEqual([{ entity_kind: 'saved-search', entity_id: search.id, op: 'upsert', revision: 1 }]);
    const audit = fx.outbox().filter((row) => row.event === 'savesphere.saved-search-created');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload_json).not.toContain('Open work');
    expect(audit[0]!.payload_json).not.toContain('plan');
    expect(audit[0]!.payload_json).toContain(search.id);
    expect(fx.structure.savedSearches.get(search.id)).toEqual(search);
  });

  it('refuses an invalid query with the closed issues and writes nothing; checks the name and the id', () => {
    setup();
    const before = fx.feed().length;
    const error = invalid(() => fx.structure.savedSearches.create({ name: 'Bad', query: { filters: [{ conditions: [{ field: 'property', propertyId: '0198f8a0-0000-7000-8000-000000000000', op: 'empty' }] }] } }, fx.owner));
    expect(error.issues[0]).toMatchObject({ code: 'unknown-property', path: 'filters[0].conditions[0].propertyId' });
    expect(fx.structure.savedSearches.list()).toEqual([]);
    expect(fx.feed()).toHaveLength(before);
    expect(fail(() => fx.structure.savedSearches.create({ name: '   ' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.savedSearches.create({ name: 'x'.repeat(121) }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.savedSearches.create({ id: 'not-a-uuid', name: 'A' }, fx.owner)).code).toBe('invalid');
  });

  it('replays a create with the same id harmlessly and refuses the same id with another name', () => {
    setup();
    const id = '0198f8a0-0000-7000-8000-0000000000aa';
    const first = fx.structure.savedSearches.create({ id, name: 'Same' }, fx.owner);
    const feedRows = fx.feed().length;
    expect(fx.structure.savedSearches.create({ id, name: 'Same' }, fx.owner)).toEqual(first);
    expect(fx.feed()).toHaveLength(feedRows);
    expect(fail(() => fx.structure.savedSearches.create({ id, name: 'Other' }, fx.owner)).code).toBe('exists');
  });

  it('holds at most 100 live searches (a deleted one frees its place) and numbers positions in order', () => {
    setup();
    for (let i = 0; i < SAVED_SEARCHES_PER_OWNER_MAX; i++) fx.structure.savedSearches.create({ name: `S${i}` }, fx.owner);
    expect(SAVED_SEARCHES_PER_OWNER_MAX).toBe(100);
    const all = fx.structure.savedSearches.list();
    expect(all.map((s) => s.position)).toEqual(all.map((_s, i) => i));
    const refused = fail(() => fx.structure.savedSearches.create({ name: 'one too many' }, fx.owner));
    expect(refused.code).toBe('limit-exceeded');
    fx.structure.savedSearches.delete(all[3]!.id, fx.owner);
    expect(fx.structure.savedSearches.create({ name: 'fits now' }, fx.owner).name).toBe('fits now');
  });

  it('prunes a reference to a deleted property and a dropped option on save, but still refuses one that never existed', () => {
    const { status, est } = setup();
    const search = fx.structure.savedSearches.create({
      name: 'Stale', query: { filters: [{ conditions: [{ field: 'property', propertyId: status.id, op: 'is', value: 'todo' }, { field: 'property', propertyId: est.id, op: 'gt', value: 1 }] }], sorts: [{ by: 'property', propertyId: est.id }] },
    }, fx.owner);
    fx.structure.properties.delete(est.id, fx.owner);
    const saved = fx.structure.savedSearches.update(search.id, { name: 'Stale 2' }, fx.owner);
    expect(saved.query.filters).toEqual([{ mode: 'and', conditions: [{ field: 'property', propertyId: status.id, op: 'is', value: 'todo' }] }]);
    expect(saved.query.sorts).toEqual([]);
    // Evaluation prunes in memory too: the stored search of an older revision keeps working after a delete.
    const evaluated = fx.structure.queries.evaluateSavedSearch(search.id, {});
    expect(evaluated.rows).toEqual([]);
    expect(invalid(() => fx.structure.savedSearches.update(search.id, { query: { filters: [is('0198f8a0-0000-7000-8000-000000000000', 'x')] } }, fx.owner)).issues[0]!.code).toBe('unknown-property');
  });

  it('edits field by field, refuses an empty or too-new patch and an unknown search, and audits a change count only', () => {
    setup();
    const search = fx.structure.savedSearches.create({ name: 'A', query: { text: 'one' } }, fx.owner);
    fx.advance();
    const renamed = fx.structure.savedSearches.update(search.id, { name: 'B' }, fx.owner);
    expect(renamed).toMatchObject({ name: 'B', revision: 2 });
    expect(renamed.query.text).toBe('one');
    // A stale edit names only its own field: the rename above survives the query change.
    const requery = fx.structure.savedSearches.update(search.id, { query: { text: 'two' }, basedOnRevision: 1 }, fx.owner);
    expect(requery).toMatchObject({ name: 'B', revision: 3 });
    expect(requery.query.text).toBe('two');
    expect(fx.structure.savedSearches.update(search.id, { name: 'B' }, fx.owner).revision).toBe(3);
    expect(fail(() => fx.structure.savedSearches.update(search.id, {}, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.savedSearches.update(search.id, { name: 'C', basedOnRevision: 9 }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.savedSearches.update('0198f8a0-0000-7000-8000-000000000000', { name: 'C' }, fx.owner)).code).toBe('not-found');
    const updates = fx.outbox().filter((row) => row.event === 'savesphere.saved-search-updated');
    expect(updates).toHaveLength(2);
    for (const row of updates) { expect(row.payload_json).not.toContain('two'); expect(row.payload_json).not.toContain('"B"'); }
  });

  it('soft-deletes with a feed row carrying deletedAt, is idempotent and lists the trash only on request', () => {
    setup();
    const search = fx.structure.savedSearches.create({ name: 'Gone' }, fx.owner);
    const deleted = fx.structure.savedSearches.delete(search.id, fx.owner);
    expect(deleted.deletedAt).not.toBeNull();
    expect(deleted.revision).toBe(2);
    expect(fx.structure.savedSearches.delete(search.id, fx.owner)).toEqual(deleted);
    expect(fx.structure.savedSearches.list()).toEqual([]);
    expect(fx.structure.savedSearches.list({ includeDeleted: true })).toHaveLength(1);
    expect(fx.feed().filter((row) => row.entity_kind === 'saved-search').map((row) => `${row.op}:${row.revision}`)).toEqual(['upsert:1', 'upsert:2']);
    expect(fx.outbox().filter((row) => row.event === 'savesphere.saved-search-deleted')).toHaveLength(1);
    expect(fail(() => fx.structure.savedSearches.update(search.id, { name: 'x' }, fx.owner)).code).toBe('not-found');
    expect(fail(() => fx.structure.queries.evaluateSavedSearch(search.id, {})).code).toBe('not-found');
  });

  it('reorders (requested ids first), refusing a repeat or an unknown id', () => {
    setup();
    const [a, b, c] = ['a', 'b', 'c'].map((name) => fx.structure.savedSearches.create({ name }, fx.owner));
    expect(fx.structure.savedSearches.reorder([c!.id, a!.id], fx.owner).map((s) => s.name)).toEqual(['c', 'a', 'b']);
    expect(fail(() => fx.structure.savedSearches.reorder([a!.id, a!.id], fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.savedSearches.reorder(['0198f8a0-0000-7000-8000-000000000000'], fx.owner)).code).toBe('invalid');
    expect(b).toBeDefined();
  });
});

describe('evaluating a saved search', () => {
  it('re-runs the stored query one page at a time, with the values of the properties asked for', () => {
    const { type, est } = setup();
    const items = [3, 1, 2, 5, 4].map((value, i) => {
      const item = fx.typed(type.id, `P${i}`);
      fx.structure.itemProperties.write(item.id, [{ propertyId: est.id, value, basedOnRevision: 0 }], fx.owner);
      return { id: item.id, value };
    });
    const search = fx.structure.savedSearches.create({ name: 'Big', query: { filters: [{ conditions: [{ field: 'property', propertyId: est.id, op: 'gt', value: 1 }] }], sorts: [{ by: 'property', propertyId: est.id, dir: 'desc' }] } }, fx.owner);
    const first = fx.structure.queries.evaluateSavedSearch(search.id, { pageSize: 2, visibleProperties: [est.id] });
    expect(first.rows.map((row) => row.values[est.id])).toEqual([5, 4]);
    expect(first.plan).toBe('sql');
    const second = fx.structure.queries.evaluateSavedSearch(search.id, { pageSize: 2, cursor: first.nextCursor, visibleProperties: [est.id] });
    expect(second.rows.map((row) => row.values[est.id])).toEqual([3, 2]);
    expect(second.nextCursor).toBeNull();
    expect(items).toHaveLength(5);
    expect(fx.outbox().filter((row) => row.event.includes('saved-search')).length).toBe(1); // evaluation audits nothing
  });

  it('composes: a view whose source is the saved search expands it once, ANDs the outer filter and refuses once the search is gone', () => {
    const { type, est, status } = setup();
    const a = fx.typed(type.id, 'A'); const b = fx.typed(type.id, 'B'); const c = fx.typed(type.id, 'C');
    for (const [item, value, state] of [[a, 5, 'todo'], [b, 5, 'done'], [c, 1, 'todo']] as const) {
      fx.structure.itemProperties.write(item.id, [{ propertyId: est.id, value, basedOnRevision: 0 }, { propertyId: status.id, value: state, basedOnRevision: 0 }], fx.owner);
    }
    const search = fx.structure.savedSearches.create({ name: 'Big', query: { filters: [{ conditions: [{ field: 'property', propertyId: est.id, op: 'gt', value: 2 }] }] } }, fx.owner);
    const view = fx.structure.views.create({ name: 'Open big', kind: 'list', source: { kind: 'saved-search', id: search.id }, query: { filters: [is(status.id, 'todo')] } }, fx.owner);
    expect(fx.structure.queries.evaluateView(view.id, {}).rows.map((row) => row.item.id)).toEqual([a.id]);
    // The search is a plain definition with no source of its own, so there is no chain to loop or to deepen.
    expect(fx.structure.savedSearches.get(search.id)!.query).not.toHaveProperty('source');
    fx.structure.savedSearches.delete(search.id, fx.owner);
    expect(invalid(() => fx.structure.queries.evaluateView(view.id, {})).issues[0]).toMatchObject({ code: 'invalid-source', path: 'source.id' });
  });
});
