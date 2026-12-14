import { afterEach, describe, expect, it } from 'vitest';
import type { QueryEvaluation } from './query-service.js';
import { InvalidQueryError } from '../context.js';
import { fail, openStructureFixture } from './structure-fixture.js';

/**
 * Query evaluation and the materialized computed columns on the real Hub migrations (32-SS5, Milestone 1011, PD-245, PD-246): a saved view over a computed property evaluates by candidate scan until its column
 * is backfilled, then by one statement, and both answer identically; the column is kept current by the dependency walk (formula on the item, rollup through its relation), rebuilt when a definition changes,
 * never made for a volatile property and dropped when no view uses it. The portable semantics are held by `query-parity.spec.ts`.
 */
let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const prop = (id: string): string => `prop("${id}")`;
const settle = (): number => { let steps = 0; while (!fx.structure.computed.recomputeStep().done) steps += 1; return steps; };

function setup(count = 30) {
  fx = openStructureFixture();
  const project = fx.type('Project');
  const work = fx.type('Work');
  const est = fx.property(project.id, 'Est', 'number');
  const notes = fx.property(project.id, 'Notes', 'text');
  const dbl = fx.property(project.id, 'Dbl', 'formula', { source: `${prop(est.id)} * 2` });
  const inv = fx.property(project.id, 'Inv', 'formula', { source: `1 / ${prop(est.id)}` });
  const vol = fx.property(project.id, 'Vol', 'formula', { source: 'today()' });
  const tasks = fx.property(project.id, 'Tasks', 'relation', { targetTypeId: work.id });
  const pts = fx.property(work.id, 'Pts', 'number');
  const total = fx.property(project.id, 'Total', 'rollup', { relationPropertyId: tasks.id, targetPropertyId: pts.id, aggregate: 'sum' });
  const items: Array<{ id: string; est: number | null }> = [];
  for (let i = 0; i < count; i++) {
    const item = fx.typed(project.id, `P${String(i).padStart(2, '0')}`);
    const value = i % 5 === 0 ? null : (i * 7) % 23;
    if (value !== null) fx.structure.itemProperties.write(item.id, [{ propertyId: est.id, value, basedOnRevision: 0 }], fx.owner);
    items.push({ id: item.id, est: value });
  }
  return { project, work, est, notes, dbl, inv, vol, tasks, pts, total, items };
}

const filterGt = (propertyId: string, value: number) => ({ filters: [{ conditions: [{ field: 'property', propertyId, op: 'gt', value }] }] });
const ids = (page: QueryEvaluation): string[] => page.rows.map((row) => row.item.id);
function pageAll(run: (cursor: string | null) => QueryEvaluation): { ids: string[]; plans: string[] } {
  const out: string[] = [];
  const plans: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 40; i++) {
    const page = run(cursor);
    out.push(...ids(page));
    plans.push(page.plan);
    if (page.nextCursor === null) break;
    cursor = page.nextCursor;
  }
  return { ids: out, plans };
}

describe('a saved view over a deterministic formula', () => {
  it('evaluates by candidate scan until the column is backfilled, then by one statement, with the same pages', () => {
    const s = setup();
    const view = fx.structure.views.create({ name: 'Big', kind: 'table', query: { ...filterGt(s.dbl.id, 20), sorts: [{ by: 'property', propertyId: s.dbl.id, dir: 'desc' }] }, visibleProperties: [s.est.id, s.dbl.id], pageSize: 4 }, fx.owner);
    const expected = s.items.filter((i) => i.est !== null && i.est * 2 > 20).sort((a, b) => (b.est as number) - (a.est as number) || (a.id < b.id ? -1 : 1)).map((i) => i.id);
    expect(expected.length).toBeGreaterThan(8);
    expect(fx.structure.computed.columns()).toMatchObject([{ propertyId: s.dbl.id, state: 'building' }]);

    const scan = pageAll((cursor) => fx.structure.queries.evaluateView(view.id, { cursor }));
    expect(scan.ids).toEqual(expected);
    expect(new Set(scan.plans)).toEqual(new Set(['candidate-scan']));

    settle();
    expect(fx.structure.computed.columns()).toMatchObject([{ propertyId: s.dbl.id, state: 'ready', current: true }]);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM computed_values WHERE property_id = ?').get(s.dbl.id)).toEqual({ n: 30 });
    const sql = pageAll((cursor) => fx.structure.queries.evaluateView(view.id, { cursor }));
    expect(sql.ids).toEqual(expected);
    expect(new Set(sql.plans)).toEqual(new Set(['sql']));

    // The page carries the stored value and the computed value of the visible properties; the computed one is the formula's.
    const first = fx.structure.queries.evaluateView(view.id, {});
    const row = first.rows[0]!;
    expect(row.values[s.est.id]).toBe(s.items.find((i) => i.id === row.item.id)!.est);
    expect(row.computed[s.dbl.id]).toEqual({ ok: true, value: (row.values[s.est.id] as number) * 2 });
    expect(first.volatile).toBe(false);
    expect(first.truncated).toBe(false);
    expect(first.queryHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('keeps the column current: a property write, a new item and a retyped item are all reflected, by the sql plan', () => {
    const s = setup();
    const view = fx.structure.views.create({ name: 'Big', kind: 'list', query: { ...filterGt(s.dbl.id, 20), sorts: [{ by: 'property', propertyId: s.dbl.id, dir: 'desc' }] }, pageSize: 200 }, fx.owner);
    settle();
    const run = () => fx.structure.queries.evaluateView(view.id, {});
    const before = ids(run());
    expect(run().plan).toBe('sql');
    // A write changes the value in place.
    const low = s.items.find((i) => i.est !== null && i.est <= 10)!;
    fx.structure.itemProperties.write(low.id, [{ propertyId: s.est.id, value: 50, basedOnRevision: 1 }], fx.owner);
    let page = run();
    expect(page.plan).toBe('sql');
    expect(ids(page)[0]).toBe(low.id);
    expect(page.rows).toHaveLength(before.length + 1);
    // A new item of the type is covered with no write path knowing about it.
    const added = fx.typed(s.project.id, 'Added');
    fx.structure.itemProperties.write(added.id, [{ propertyId: s.est.id, value: 99, basedOnRevision: 0 }], fx.owner);
    page = run();
    expect(ids(page)[0]).toBe(added.id);
    // An item moved out of the type leaves the view (its cell is removed).
    fx.db.prepare("UPDATE items SET type_id = NULL WHERE id = ?").run(added.id);
    page = run();
    expect(ids(page)).not.toContain(added.id);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM computed_values WHERE item_id = ? AND property_id = ?').get(added.id, s.dbl.id)).toEqual({ n: 0 });
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM computed_dirty').get()).toEqual({ n: 0 });
  });

  it('maintains a rollup through its relation: a change on a related item moves the owner, and the owner itself', () => {
    const s = setup(6);
    const w = [fx.typed(s.work.id, 'W1'), fx.typed(s.work.id, 'W2'), fx.typed(s.work.id, 'W3')];
    w.forEach((item, i) => fx.structure.itemProperties.write(item.id, [{ propertyId: s.pts.id, value: (i + 1) * 10, basedOnRevision: 0 }], fx.owner));
    const [a, b] = [s.items[0]!, s.items[1]!];
    fx.structure.itemProperties.write(a.id, [{ propertyId: s.tasks.id, value: [w[0]!.id, w[1]!.id], basedOnRevision: 0 }], fx.owner);
    fx.structure.itemProperties.write(b.id, [{ propertyId: s.tasks.id, value: [w[2]!.id], basedOnRevision: 0 }], fx.owner);
    const view = fx.structure.views.create({ name: 'By total', kind: 'table', query: { sorts: [{ by: 'property', propertyId: s.total.id, dir: 'desc' }], filters: [{ conditions: [{ field: 'property', propertyId: s.total.id, op: 'gt', value: 0 }] }] }, visibleProperties: [s.total.id] }, fx.owner);
    settle();
    const run = () => fx.structure.queries.evaluateView(view.id, {});
    let page = run();
    expect(page.plan).toBe('sql');
    expect(ids(page)).toEqual([a.id, b.id]);
    expect(page.rows.map((r) => r.computed[s.total.id])).toEqual([{ ok: true, value: 30 }, { ok: true, value: 30 }]);
    fx.structure.itemProperties.write(w[2]!.id, [{ propertyId: s.pts.id, value: 500, basedOnRevision: 1 }], fx.owner);
    page = run();
    expect(page.plan).toBe('sql');
    expect(ids(page)).toEqual([b.id, a.id]);
    expect(page.rows[0]!.computed[s.total.id]).toEqual({ ok: true, value: 500 });
    fx.structure.itemProperties.write(a.id, [{ propertyId: s.tasks.id, value: null, basedOnRevision: 1 }], fx.owner);
    page = run();
    expect(ids(page)).toEqual([b.id]);
  });

  it('never materializes a volatile property: the view evaluates by candidate scan and says it is volatile', () => {
    const s = setup(5);
    const view = fx.structure.views.create({ name: 'Today', kind: 'list', query: { filters: [{ conditions: [{ field: 'property', propertyId: s.vol.id, op: 'relative', relative: 'today' }] }] } }, fx.owner);
    settle();
    expect(fx.structure.computed.columns()).toEqual([]);
    const page = fx.structure.queries.evaluateView(view.id, {});
    expect(page.plan).toBe('candidate-scan');
    expect(page.volatile).toBe(true);
    expect(page.rows).toHaveLength(5); // today() is the fixture's today for every item of the type
  });

  it('drops the column when no view uses the property any more, and rebuilds it when a definition it reads changes', () => {
    const s = setup(8);
    const view = fx.structure.views.create({ name: 'Big', kind: 'list', query: filterGt(s.dbl.id, 20) }, fx.owner);
    settle();
    const signature = (): string => (fx.db.prepare('SELECT signature FROM computed_columns').get() as { signature: string }).signature;
    const first = signature();
    fx.structure.properties.update(s.dbl.id, { config: { source: `${prop(s.est.id)} * 3` } }, fx.owner);
    expect(fx.structure.computed.columns()).toMatchObject([{ state: 'building', current: true }]);
    expect(signature()).not.toBe(first);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM computed_values').get()).toEqual({ n: 0 });
    expect(fx.structure.queries.evaluateView(view.id, {}).plan).toBe('candidate-scan'); // stale values are never read
    settle();
    expect(fx.structure.queries.evaluateView(view.id, {}).plan).toBe('sql');
    fx.structure.views.delete(view.id, fx.owner);
    expect(fx.structure.computed.columns()).toEqual([]);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM computed_values').get()).toEqual({ n: 0 });
    // With no column the triggers stop noting writes.
    fx.structure.itemProperties.write(s.items[1]!.id, [{ propertyId: s.est.id, value: 1, basedOnRevision: 1 }], fx.owner);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM computed_dirty').get()).toEqual({ n: 0 });
  });

  it('rebuilds after a restore: the derived tables come back empty, reconcile at start finds the column missing and backfills it', () => {
    const s = setup(10);
    const view = fx.structure.views.create({ name: 'Big', kind: 'list', query: filterGt(s.dbl.id, 20) }, fx.owner);
    settle();
    const expected = ids(fx.structure.queries.evaluateView(view.id, {}));
    for (const table of ['computed_values', 'computed_columns', 'computed_dirty']) fx.db.exec(`DELETE FROM ${table}`); // what the snapshot scrub and a restore do
    expect(fx.structure.computed.columns()).toEqual([]);
    expect(fx.structure.computed.reconcile()).toMatchObject({ created: [s.dbl.id], pending: 1 });
    expect(fx.structure.queries.evaluateView(view.id, {}).plan).toBe('candidate-scan');
    settle();
    const page = fx.structure.queries.evaluateView(view.id, {});
    expect(page.plan).toBe('sql');
    expect(ids(page)).toEqual(expected);
  });

  it('shows a typed error cell, never a failed page, and an error filters and sorts as empty', () => {
    const s = setup(6);
    const zero = s.items.find((i) => i.est === null) as { id: string };
    fx.structure.itemProperties.write(zero.id, [{ propertyId: s.est.id, value: 0, basedOnRevision: 0 }], fx.owner);
    const page = fx.structure.queries.evaluate({ visibleProperties: [s.inv.id], sorts: [{ by: 'property', propertyId: s.inv.id, dir: 'asc' }], pageSize: 50 });
    const cell = page.rows.find((r) => r.item.id === zero.id)!.computed[s.inv.id];
    expect(cell).toMatchObject({ ok: false, code: 'div-zero' });
    expect(page.rows[0]!.computed[s.inv.id]).toMatchObject({ ok: true }); // a value sorts before the errors and the empty ones
    const hasValue = page.rows.map((r) => { const c = r.computed[s.inv.id]; return c !== undefined && c.ok && c.value !== null; });
    const lastValue = hasValue.lastIndexOf(true);
    expect(page.rows.slice(lastValue + 1).every((r) => { const c = r.computed[s.inv.id]!; return !c.ok || c.value === null; })).toBe(true);
  });
});

describe('query validation, cursors and the candidate scan cap', () => {
  it('answers a bad query with the closed issues, and a cursor of another query is cursor-mismatch', () => {
    const s = setup(12);
    const bad = (raw: unknown): InvalidQueryError => { try { fx.structure.queries.evaluate(raw); } catch (error) { if (error instanceof InvalidQueryError) return error; throw error; } throw new Error('expected an InvalidQueryError'); };
    expect(bad({ filters: [{ conditions: [{ field: 'property', propertyId: '0198f8a0-0000-7000-8000-000000000000', op: 'empty' }] }] }).issues[0]).toMatchObject({ code: 'unknown-property' });
    expect(bad({ source: { kind: 'type', id: 'builtin:secure-note' } }).issues[0]!.code).toBe('invalid-source'); // the vault is never a source
    expect(bad({ pageSize: 201 }).issues[0]!.code).toBe('invalid-page-size');
    expect(bad({ text: 'x'.repeat(300) }).issues[0]!.code).toBe('text-too-long');
    const a = fx.structure.queries.evaluate({ pageSize: 3, sorts: [{ by: 'title', dir: 'asc' }] });
    expect(a.nextCursor).not.toBeNull();
    expect(bad({ pageSize: 3, sorts: [{ by: 'title', dir: 'desc' }], cursor: a.nextCursor }).issues[0]!.code).toBe('cursor-mismatch');
    expect(bad({ cursor: 'not-a-cursor!' }).issues[0]!.code).toBe('invalid-cursor');
    const view = fx.structure.views.create({ name: 'V', kind: 'list', query: filterGt(s.dbl.id, 0), pageSize: 2 }, fx.owner);
    expect(fail(() => fx.structure.queries.evaluateView(view.id, { cursor: a.nextCursor })).code).toBe('invalid-query');
  });

  it('caps a candidate scan at 5,000 candidates and says so', () => {
    const s = setup(4);
    fx.db.exec('BEGIN');
    const insert = fx.db.prepare("INSERT INTO items(id, type, type_id, title, created_at, updated_at) VALUES(?, 'note', ?, 'bulk', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    for (let i = 0; i < 5100; i++) insert.run(`bulk-${String(i).padStart(5, '0')}`, s.project.id);
    fx.db.exec('COMMIT');
    const page = fx.structure.queries.evaluate({ filters: [{ conditions: [{ field: 'property', propertyId: s.dbl.id, op: 'empty' }] }], pageSize: 200 });
    expect(page.plan).toBe('candidate-scan');
    expect(page.truncated).toBe(true);
    expect(page.rows).toHaveLength(200);
  });

  it('expands a saved-search source and refuses a missing one', () => {
    const s = setup(10);
    const stamp = '2026-12-13T00:00:00.000Z';
    fx.db.prepare("INSERT INTO saved_searches(id, name, query, position, revision, created_at, updated_at) VALUES('01990000-0000-7000-8000-000000000001', 'Big', ?, 0, 1, ?, ?)")
      .run(JSON.stringify(filterGt(s.est.id, 10)), stamp, stamp);
    const page = fx.structure.queries.evaluate({ source: { kind: 'saved-search', id: '01990000-0000-7000-8000-000000000001' }, pageSize: 200 });
    expect(page.rows.map((r) => r.item.id).sort()).toEqual(s.items.filter((i) => i.est !== null && i.est > 10).map((i) => i.id).sort());
    expect(fail(() => fx.structure.queries.evaluate({ source: { kind: 'saved-search', id: '01990000-0000-7000-8000-000000000002' } })).code).toBe('invalid-query');
  });
});
