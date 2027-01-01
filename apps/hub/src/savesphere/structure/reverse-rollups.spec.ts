import { afterEach, describe, expect, it } from 'vitest';
import type { GuestAccess } from '../sharing/grant-resolver.js';
import { createGuestItemRelations } from '../sharing/guest-item-relations.js';
import type { ReachEngine } from '../sharing/target-reach.js';
import { fail, openStructureFixture } from './structure-fixture.js';

/** Reverse rollups on the Hub (32-SS6, Milestone 1097): the items that link here through another type's relation. */
let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

function world() {
  fx = openStructureFixture();
  const project = fx.type('Project');
  const task = fx.type('Task item');
  const rel = fx.property(task.id, 'Project', 'relation', { targetTypeId: project.id });
  const est = fx.property(task.id, 'Est', 'number');
  const total = fx.property(project.id, 'Total', 'rollup', { relationPropertyId: rel.id, targetPropertyId: est.id, aggregate: 'sum', reverse: true });
  const p1 = fx.typed(project.id, 'P1');
  const p2 = fx.typed(project.id, 'P2');
  const write = (itemId: string, propertyId: string, value: unknown, basedOnRevision = 0): unknown =>
    fx.structure.itemProperties.write(itemId, [{ propertyId, value: value as never, basedOnRevision }], fx.owner);
  const linked = (project_: string, points: number) => {
    const item = fx.typed(task.id);
    write(item.id, rel.id, [project_]);
    write(item.id, est.id, points);
    return item;
  };
  return { project, task, rel, est, total, p1, p2, write, linked };
}

describe('reverse rollups', () => {
  it('keeps the materialized column right through relation and value changes, trash, restore and delete', () => {
    const w = world();
    const t1 = w.linked(w.p1.id, 3);
    const t2 = w.linked(w.p1.id, 4);
    fx.structure.views.create({ name: 'By total', kind: 'table', source: { kind: 'all' }, query: { sorts: [{ by: 'property', propertyId: w.total.id, dir: 'asc' }] } } as never, fx.owner);
    const drain = (): void => { while (!fx.structure.computed.recomputeStep().done) { /* next batch */ } };
    const cells = (): unknown[] => [w.p1.id, w.p2.id].map((id) => (fx.db.prepare('SELECT value_number AS v FROM computed_values WHERE item_id = ? AND property_id = ?').get(id, w.total.id) as { v: number }).v);
    drain();
    expect(fx.structure.computed.columns()).toMatchObject([{ propertyId: w.total.id, state: 'ready' }]);
    expect(cells()).toEqual([7, 0]);
    w.write(t2.id, w.rel.id, [w.p2.id], 1);
    drain();
    expect(cells()).toEqual([3, 4]);
    w.write(t2.id, w.est.id, 9, 1);
    drain();
    expect(cells()).toEqual([3, 9]);
    fx.items.trash(t1.id, fx.owner);
    drain();
    expect(cells()).toEqual([0, 9]);
    fx.items.restore(t1.id, fx.owner);
    drain();
    expect(cells()).toEqual([3, 9]);
    fx.db.prepare('DELETE FROM items WHERE id = ?').run(t2.id);
    drain();
    expect(cells()).toEqual([3, 0]);
    fx.structure.properties.delete(w.rel.id, fx.owner);
    drain();
    expect(fx.structure.computed.columns()).toEqual([]);
  });

  it('refuses a cycle through the reverse direction', () => {
    const w = world();
    const back = fx.property(w.task.id, 'Back', 'rollup', { relationPropertyId: w.rel.id, targetPropertyId: w.total.id, aggregate: 'sum' });
    expect(fail(() => fx.structure.properties.update(w.total.id, { config: { relationPropertyId: w.rel.id, targetPropertyId: back.id, aggregate: 'sum', reverse: true } }, fx.owner)).code).toBe('cycle');
  });

  it('is private to a guest when any linking item is not shared', () => {
    const w = world();
    const t1 = w.linked(w.p1.id, 3);
    const t2 = w.linked(w.p1.id, 4);
    const relations = createGuestItemRelations({ db: fx.db, engine: () => ({ computed: fx.structure.computed }) as unknown as ReachEngine });
    const totalFor = (readable: string[]) => relations({ item: (id: string) => (readable.includes(id) ? {} : null) } as unknown as GuestAccess, w.p1.id).properties.find((p) => p.propertyId === w.total.id);
    expect(totalFor([w.p1.id, t1.id])).toMatchObject({ private: true, value: null });
    expect(totalFor([w.p1.id, t1.id, t2.id])).toMatchObject({ private: false, value: 7 });
  });
});
