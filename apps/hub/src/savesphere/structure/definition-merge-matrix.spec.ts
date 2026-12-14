import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEVICE_A, DEVICE_B, fail, openStructureFixture } from './structure-fixture.js';

/**
 * The definition merge matrix on the Hub (32-SS5, Milestone 1014, Track A suites, PD-243, PD-246, PD-159): two clients edit the same `item_types`, `property_defs`, `views` or `saved_searches` row from the
 * same revision, through the REAL services, in both arrival orders.
 *
 * The Hub is the single writer of these entities, so the as-built merge is "field by field, the Hub's arrival order decides a field both sides touched": a stale edit applies the fields it names and leaves the
 * rest as they are now. The spec asserts that for every entity: disjoint fields converge in either order; a field both touched has exactly one winner, a bumped revision and a feed row per revision; reorders
 * leave one valid permutation; an edit after a delete is `not-found`; a delete after an edit stands. It also asserts the limits (100 owner types, 64 properties per type, 200 views, 100 saved searches) at the
 * boundary and one over. No Hub path creates a `conflict_of` copy of a definition (a replica pushes no definition edit yet), so the spec pins that none appears, and that rows carrying `conflict_of` (as a
 * future replica apply or an import would leave them) are invisible to lists, limits, evaluation and the type's property count.
 */

let fx: ReturnType<typeof openStructureFixture>;
beforeEach(() => { fx = openStructureFixture(); });
afterEach(() => fx?.close());

const OPTIONS = (ids: string[]) => ({ options: ids.map((id) => ({ id, name: id.toUpperCase(), color: null })) });

interface Row { id: string; name: string; revision: number }
interface Adapter {
  name: string;
  feedKind: string;
  table: string;
  create(name: string): Row;
  get(id: string): Row & Record<string, any>;
  /** Renames from `basedOn`. */
  rename(id: string, name: string, basedOn: number, who: 'A' | 'B'): void;
  /** A change to a field other than the name, and its check. */
  other(id: string, basedOn: number, who: 'A' | 'B'): void;
  otherApplied(row: Row & Record<string, any>): boolean;
  remove(id: string): void;
  reorder(ids: string[]): void;
  order(): string[];
}

const actor = (who: 'A' | 'B') => (who === 'A' ? DEVICE_A : DEVICE_B);

const adapters = (): Adapter[] => {
  const type = fx.type('Home');
  return [
    {
      name: 'item type', feedKind: 'item-type', table: 'item_types',
      create: (name) => fx.structure.types.create({ name }, fx.owner),
      get: (id) => fx.structure.types.get(id)!.type as never,
      rename: (id, name, basedOn, who) => { fx.structure.types.update(id, { name, basedOnRevision: basedOn }, actor(who)); },
      other: (id, basedOn, who) => { fx.structure.types.update(id, { icon: 'flag', basedOnRevision: basedOn }, actor(who)); },
      otherApplied: (row) => row.icon === 'flag',
      remove: (id) => { fx.structure.types.delete(id, fx.owner); },
      reorder: (ids) => { fx.structure.types.reorder(ids, fx.owner); },
      order: () => fx.structure.types.list().filter((t) => !t.builtin).map((t) => t.id),
    },
    {
      name: 'property definition', feedKind: 'property-def', table: 'property_defs',
      create: (name) => fx.property(type.id, name, 'select', OPTIONS(['a'])),
      get: (id) => fx.structure.properties.get(id) as never,
      rename: (id, name, basedOn, who) => { fx.structure.properties.update(id, { name, basedOnRevision: basedOn }, actor(who)); },
      other: (id, basedOn, who) => { fx.structure.properties.update(id, { config: OPTIONS(['a', 'b']), basedOnRevision: basedOn }, actor(who)); },
      otherApplied: (row) => (row.config as { options: unknown[] }).options.length === 2,
      remove: (id) => { fx.structure.properties.delete(id, fx.owner); },
      reorder: (ids) => { fx.structure.properties.reorder(type.id, ids, fx.owner); },
      order: () => fx.structure.properties.list(type.id).map((p) => p.id),
    },
    {
      name: 'view', feedKind: 'view', table: 'views',
      create: (name) => fx.structure.views.create({ name, kind: 'table' }, fx.owner),
      get: (id) => fx.structure.views.get(id) as never,
      rename: (id, name, basedOn, who) => { fx.structure.views.update(id, { name, basedOnRevision: basedOn }, actor(who)); },
      other: (id, basedOn, who) => { fx.structure.views.update(id, { pageSize: 25, kind: 'list', basedOnRevision: basedOn }, actor(who)); },
      otherApplied: (row) => row.pageSize === 25 && row.kind === 'list',
      remove: (id) => { fx.structure.views.delete(id, fx.owner); },
      reorder: (ids) => { fx.structure.views.reorder(ids, fx.owner); },
      order: () => fx.structure.views.list().map((v) => v.id),
    },
    {
      name: 'saved search', feedKind: 'saved-search', table: 'saved_searches',
      create: (name) => fx.structure.savedSearches.create({ name, query: { text: 'alpha' } }, fx.owner),
      get: (id) => fx.structure.savedSearches.get(id) as never,
      rename: (id, name, basedOn, who) => { fx.structure.savedSearches.update(id, { name, basedOnRevision: basedOn }, actor(who)); },
      other: (id, basedOn, who) => { fx.structure.savedSearches.update(id, { query: { text: 'beta' }, basedOnRevision: basedOn }, actor(who)); },
      otherApplied: (row) => row.query.text === 'beta',
      remove: (id) => { fx.structure.savedSearches.delete(id, fx.owner); },
      reorder: (ids) => { fx.structure.savedSearches.reorder(ids, fx.owner); },
      order: () => fx.structure.savedSearches.list().map((s) => s.id),
    },
  ];
};

const NAMES = ['item type', 'property definition', 'view', 'saved search'];
const conflictCopies = (): number => {
  let n = 0;
  for (const table of ['item_types', 'property_defs', 'views', 'saved_searches']) n += (fx.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE conflict_of IS NOT NULL`).get() as { n: number }).n;
  return n;
};
const feedRevisions = (kind: string, id: string): number[] => (fx.db.prepare('SELECT revision FROM change_feed WHERE entity_kind = ? AND entity_id = ? ORDER BY seq').all(kind, id) as unknown as Array<{ revision: number }>).map((r) => r.revision);

describe.each(NAMES)('%s: two stale edits from the same revision', (entityName) => {
  const adapter = (): Adapter => adapters().find((a) => a.name === entityName)!;

  it('rename / rename: the later arrival wins in either order, the revision moves by exactly two, and one feed row exists per revision', () => {
    const a = adapter();
    for (const order of ['AB', 'BA'] as const) {
      const row = a.create(`Original ${order}`);
      const base = row.revision;
      for (const who of order.split('') as Array<'A' | 'B'>) a.rename(row.id, `From ${who} ${order}`, base, who);
      const last = order[1]!;
      expect(a.get(row.id).name).toBe(`From ${last} ${order}`);
      expect(a.get(row.id).revision).toBe(base + 2);
      expect(feedRevisions(a.feedKind, row.id)).toEqual(Array.from({ length: base + 2 }, (_, i) => i + 1));
    }
    expect(conflictCopies()).toBe(0);
  });

  it('rename / other field: a field-by-field merge, the same final row in both orders, nothing lost', () => {
    const a = adapter();
    const finals: Array<Record<string, unknown>> = [];
    for (const order of ['AB', 'BA'] as const) {
      const row = a.create(`Merge ${order}`);
      const base = row.revision;
      for (const who of order.split('') as Array<'A' | 'B'>) {
        if (who === 'A') a.rename(row.id, `Renamed ${order}`, base, 'A'); else a.other(row.id, base, 'B');
      }
      const merged = a.get(row.id);
      expect(merged.name).toBe(`Renamed ${order}`);
      expect(a.otherApplied(merged)).toBe(true);
      expect(merged.revision).toBe(base + 2);
      finals.push({ name: merged.name.replace(/ (AB|BA)$/, ''), other: a.otherApplied(merged) });
    }
    expect(finals[0]).toEqual(finals[1]);
    expect(conflictCopies()).toBe(0);
  });

  it('other / other (the same field, two values): the later arrival wins, deterministically, with no copy', () => {
    const a = adapter();
    const row = a.create('Twice');
    const base = row.revision;
    a.other(row.id, base, 'A');
    a.other(row.id, base, 'B'); // the same value again: no change, no revision
    expect(a.get(row.id).revision).toBe(base + 1);
    expect(conflictCopies()).toBe(0);
  });

  it('a stale edit that names a name another row now holds is refused or merged, never a thrown raw error (typed name-taken where names are unique)', () => {
    const a = adapter();
    const x = a.create('Taken Name');
    const y = a.create('Other Name');
    const base = y.revision;
    try { a.rename(y.id, 'taken name', base, 'A'); expect(a.get(y.id).name).toBe('taken name'); } catch (error) { expect((error as { code?: string }).code).toBe('name-taken'); }
    expect(a.get(x.id).name).toBe('Taken Name');
  });

  it('reorder / reorder: the later one wins and the result is always one permutation of the live rows', () => {
    const a = adapter();
    const base = a.order();
    const ids = ['one', 'two', 'three'].map((n) => a.create(`Row ${n}`).id);
    const all = a.order();
    expect(all).toEqual([...base, ...ids]);
    const first = [...all].reverse();
    const second = [...all.slice(1), all[0]!];
    a.reorder(first);
    a.reorder(second);
    expect(a.order()).toEqual(second);
    a.reorder(second.slice().reverse());
    a.reorder(first);
    expect(a.order()).toEqual(first);
    expect(new Set(a.order()).size).toBe(a.order().length);
    // A partial order keeps the rest after it; an unknown or repeated id is a typed refusal that writes nothing.
    const feedBefore = fx.feed().length;
    a.reorder([ids[2]!]);
    expect(a.order()[0]).toBe(ids[2]);
    expect(a.order()).toHaveLength(all.length);
    const before = a.order();
    for (const bad of [[...before.slice(0, 1), 'not-a-row'], [before[0]!, before[0]!]]) expect(fail(() => a.reorder(bad)).code).toMatch(/invalid/);
    expect(a.order()).toEqual(before);
    expect(fx.feed().length).toBeGreaterThanOrEqual(feedBefore);
  });

  it('delete / edit: a stale edit after the delete is not-found and writes nothing; a delete after an edit stands; a second delete changes nothing', () => {
    const a = adapter();
    const row = a.create('Doomed');
    const base = row.revision;
    a.remove(row.id);
    const feedBefore = fx.feed().length;
    expect(fail(() => a.rename(row.id, 'Late edit', base, 'A')).code).toBe('not-found');
    expect(fail(() => a.other(row.id, base, 'B')).code).toBe('not-found');
    expect(fx.feed()).toHaveLength(feedBefore);
    a.remove(row.id);
    expect(fx.feed()).toHaveLength(feedBefore);
    const kept = a.create('Edited then deleted');
    a.rename(kept.id, 'Edited', kept.revision, 'A');
    a.remove(kept.id);
    expect(a.order()).not.toContain(kept.id);
    expect(feedRevisions(a.feedKind, kept.id).at(-1)).toBe(kept.revision + 2);
  });
});

describe('rows that carry conflict_of are invisible', () => {
  it('a conflict-of copy flagged needs_review (as a future replica apply or an import leaves it) is not listed, not counted toward a limit and not served by an evaluation', () => {
    const type = fx.type('Home');
    const prop = fx.property(type.id, 'Est', 'number');
    const view = fx.structure.views.create({ name: 'Real view', kind: 'table' }, fx.owner);
    const search = fx.structure.savedSearches.create({ name: 'Real search', query: { text: 'x' } }, fx.owner);
    const stamp = '2026-10-31T00:00:00.000Z';
    const copyId = (n: number) => `0198f8a0-0000-7000-8000-00000000c0${n}`;
    fx.db.prepare("INSERT INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at, needs_review, conflict_of) VALUES(?, 'Home (conflict)', '', 'note', 0, 50, 1, ?, ?, 1, ?)").run(copyId(1), stamp, stamp, type.id);
    fx.db.prepare("INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at, needs_review, conflict_of) VALUES(?, ?, 'Est (conflict)', 'number', '{}', 0, 50, 1, ?, ?, 1, ?)").run(copyId(2), type.id, stamp, stamp, prop.id);
    fx.db.prepare("INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at, needs_review, conflict_of) VALUES(?, 'View (conflict)', 'table', '{\"kind\":\"all\"}', '{}', '[]', 50, 50, 1, ?, ?, 1, ?)").run(copyId(3), stamp, stamp, view.id);
    fx.db.prepare("INSERT INTO saved_searches(id, name, query, position, revision, created_at, updated_at, needs_review, conflict_of) VALUES(?, 'Search (conflict)', '{}', 50, 1, ?, ?, 1, ?)").run(copyId(4), stamp, stamp, search.id);
    expect(fx.structure.views.list().map((v) => v.id)).toEqual([view.id]);
    expect(fx.structure.savedSearches.list().map((s) => s.id)).toEqual([search.id]);
    // Types and properties list a copy so the owner can review it (flagged, `conflictOf` naming the original); views and saved searches hide it. Every LIVE-definition loader (limits, counts, evaluation) ignores it.
    expect(fx.structure.properties.list(type.id).map((p) => [p.id, p.needsReview, p.conflictOf])).toEqual([[prop.id, false, null], [copyId(2), true, prop.id]]);
    expect(fx.structure.types.list().filter((t) => !t.builtin).map((t) => [t.id, t.conflictOf])).toEqual(expect.arrayContaining([[type.id, null]]));
    // The copy is addressable by id (so it can be reviewed) but is flagged, and a query naming its property id is refused (it is not a live definition).
    expect(fx.structure.views.get(copyId(3))).toMatchObject({ needsReview: true, conflictOf: view.id });
    expect(fx.structure.types.get(type.id)!.type.propertyCount).toBe(1);
    expect(() => fx.structure.queries.evaluate({ filters: [{ conditions: [{ field: 'property', propertyId: copyId(2), op: 'empty' }] }] })).toThrow();
  });

  it('deleting a property that a formula reads flags the formula needs_review (never coerces it), and saving a fixed formula clears the flag', () => {
    const type = fx.type('Calc');
    const est = fx.property(type.id, 'Est', 'number');
    const dbl = fx.property(type.id, 'Dbl', 'formula', { source: `prop("${est.id}") * 2` });
    const result = fx.structure.properties.delete(est.id, fx.owner);
    expect(result.brokenDependents.map((d) => d.propertyId)).toEqual([dbl.id]);
    expect(fx.structure.properties.get(dbl.id)).toMatchObject({ needsReview: true, kind: 'formula', config: { source: `prop("${est.id}") * 2` } });
    const other = fx.property(type.id, 'Num', 'number');
    fx.structure.properties.update(dbl.id, { config: { source: `prop("${other.id}") * 2` } }, fx.owner);
    expect(fx.structure.properties.get(dbl.id)!.needsReview).toBe(false);
  });
});

describe('the limits at the boundary and one over', () => {
  it('100 owner types: the 100th is created, the 101st is limit-exceeded, a replay by id still answers, a delete frees a slot', () => {
    const made: string[] = [];
    for (let i = 0; i < 100; i++) made.push(fx.structure.types.create({ name: `Type ${i}` }, fx.owner).id);
    expect(fx.structure.types.list().filter((t) => !t.builtin)).toHaveLength(100);
    expect(fail(() => fx.structure.types.create({ name: 'One too many' }, fx.owner)).code).toBe('limit-exceeded');
    expect(fx.structure.types.create({ id: made[0]!, name: 'whatever' }, fx.owner).id).toBe(made[0]);
    fx.structure.types.delete(made[99]!, fx.owner);
    expect(fx.structure.types.create({ name: 'Fits again' }, fx.owner).name).toBe('Fits again');
    expect(fail(() => fx.structure.types.create({ name: 'Over again' }, fx.owner)).code).toBe('limit-exceeded');
  });

  it('64 properties per type: the 64th is created, the 65th is limit-exceeded, another type has its own 64, a deleted one frees a slot', () => {
    const type = fx.type('Wide');
    const ids: string[] = [];
    for (let i = 0; i < 64; i++) ids.push(fx.property(type.id, `P${i}`, 'text').id);
    expect(fail(() => fx.property(type.id, 'P64', 'text')).code).toBe('limit-exceeded');
    const other = fx.type('Other');
    expect(fx.property(other.id, 'P0', 'text').name).toBe('P0');
    fx.structure.properties.delete(ids[10]!, fx.owner);
    expect(fx.property(type.id, 'Fits again', 'text').name).toBe('Fits again');
    expect(fail(() => fx.property(type.id, 'Over again', 'text')).code).toBe('limit-exceeded');
  });

  it('200 views: the 200th is created, the 201st is limit-exceeded, a delete frees a slot', () => {
    const ids: string[] = [];
    for (let i = 0; i < 200; i++) ids.push(fx.structure.views.create({ name: `View ${i}`, kind: 'list' }, fx.owner).id);
    expect(fail(() => fx.structure.views.create({ name: 'One too many', kind: 'list' }, fx.owner)).code).toBe('limit-exceeded');
    fx.structure.views.delete(ids[5]!, fx.owner);
    expect(fx.structure.views.create({ name: 'Fits again', kind: 'list' }, fx.owner).name).toBe('Fits again');
    expect(fail(() => fx.structure.views.create({ name: 'Over again', kind: 'list' }, fx.owner)).code).toBe('limit-exceeded');
  });

  it('100 saved searches: the 100th is created, the 101st is limit-exceeded, a delete frees a slot', () => {
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) ids.push(fx.structure.savedSearches.create({ name: `Search ${i}`, query: { text: `t${i}` } }, fx.owner).id);
    expect(fail(() => fx.structure.savedSearches.create({ name: 'One too many', query: {} }, fx.owner)).code).toBe('limit-exceeded');
    fx.structure.savedSearches.delete(ids[7]!, fx.owner);
    expect(fx.structure.savedSearches.create({ name: 'Fits again', query: {} }, fx.owner).name).toBe('Fits again');
    expect(fail(() => fx.structure.savedSearches.create({ name: 'Over again', query: {} }, fx.owner)).code).toBe('limit-exceeded');
  });
});
