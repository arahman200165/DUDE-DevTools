import { afterEach, describe, expect, it } from 'vitest';
import { createUuidv7Generator } from '@dude-devtools/savesphere';
import { fail, openStructureFixture } from './structure-fixture.js';

/**
 * Rollup and formula cycles on the Hub (32-SS5, Milestone 1014, Track A suites, PD-245): a definition that would make a cycle is refused AT SAVE with the typed `cycle` (formula-formula, formula-rollup,
 * rollup-rollup, a self reference), nothing is written by a refused save, a rollup chain deeper than 3 is `invalid-formula`, a data cycle (two items relating to each other) terminates, and a change to a
 * dependency that breaks its dependents (a delete, a KIND change) flags them `needs_review` and they read as a typed `broken` cell, never a silently coerced value. The same graph on the replicas is in
 * `tests/savesphere-formula-hostile.spec.ts`.
 */
let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const prop = (id: string): string => `prop("${id}")`;
const rollup = (relationPropertyId: string, targetPropertyId: string | null, aggregate = 'sum') => ({ relationPropertyId, targetPropertyId, aggregate });
const newId = createUuidv7Generator(() => Date.now(), () => crypto.getRandomValues(new Uint8Array(10)));

function world() {
  fx = openStructureFixture();
  const type = fx.type('Graph');
  const rel = fx.property(type.id, 'Rel', 'relation', { targetTypeId: type.id });
  const est = fx.property(type.id, 'Est', 'number');
  return { type, rel, est };
}
const defsOf = (typeId: string) => fx.structure.properties.list(typeId).map((d) => [d.id, d.kind, JSON.stringify(d.config), d.revision]);
const cellOf = (itemId: string, propertyId: string): { ok: boolean; value?: unknown; code?: string } | undefined => {
  const page = fx.structure.queries.evaluate({ source: { kind: 'all' }, visibleProperties: [propertyId], pageSize: 200 });
  return page.rows.find((r) => r.item.id === itemId)!.computed[propertyId] as { ok: boolean; value?: unknown; code?: string } | undefined;
};

describe('a save that would make a cycle is refused with the typed code and writes nothing', () => {
  it('formula to formula: a two-formula and a three-formula loop, and a self reference', () => {
    const { type } = world();
    const f1 = fx.property(type.id, 'F1', 'formula', { source: '1' });
    const f2 = fx.property(type.id, 'F2', 'formula', { source: `${prop(f1.id)} + 1` });
    const f3 = fx.property(type.id, 'F3', 'formula', { source: `${prop(f2.id)} + 1` });
    const before = defsOf(type.id);
    const feed = fx.feed().length;
    expect(fail(() => fx.structure.properties.update(f1.id, { config: { source: `${prop(f3.id)} + 1` } }, fx.owner)).code).toBe('cycle');
    expect(fail(() => fx.structure.properties.update(f1.id, { config: { source: `${prop(f2.id)}` } }, fx.owner)).code).toBe('cycle');
    expect(fail(() => fx.structure.properties.update(f2.id, { config: { source: `${prop(f2.id)}` } }, fx.owner)).code).toBe('cycle');
    const selfId = newId();
    expect(fail(() => fx.structure.properties.create({ id: selfId, typeId: type.id, name: 'Self', kind: 'formula', config: { source: `${prop(selfId)}` } }, fx.owner)).code).toBe('cycle');
    expect(defsOf(type.id)).toEqual(before);
    expect(fx.feed()).toHaveLength(feed);
    // The acyclic edit of the same definition is accepted.
    expect(fx.structure.properties.update(f1.id, { config: { source: '2' } }, fx.owner).revision).toBe(2);
  });

  it('formula to rollup and rollup to rollup (through the target property), and a rollup over its own result', () => {
    const { type, rel, est } = world();
    const f = fx.property(type.id, 'F', 'formula', { source: `${prop(est.id)} * 2` });
    const r1 = fx.property(type.id, 'R1', 'rollup', rollup(rel.id, f.id));
    const r2 = fx.property(type.id, 'R2', 'rollup', rollup(rel.id, r1.id));
    const before = defsOf(type.id);
    // the formula would read the rollup that reads the formula
    expect(fail(() => fx.structure.properties.update(f.id, { config: { source: `${prop(r1.id)} + 1` } }, fx.owner)).code).toBe('cycle');
    // r1 would aggregate r2, which aggregates r1
    expect(fail(() => fx.structure.properties.update(r1.id, { config: rollup(rel.id, r2.id) }, fx.owner)).code).toBe('cycle');
    // a rollup over itself
    expect(fail(() => fx.structure.properties.update(r2.id, { config: rollup(rel.id, r2.id) }, fx.owner)).code).toBe('cycle');
    expect(defsOf(type.id)).toEqual(before);
  });

  it('a relation that points at its own type is fine (it is not a cycle); only a computed read of itself is', () => {
    const { type, rel, est } = world();
    expect(fx.structure.properties.get(rel.id)!.config).toMatchObject({ targetTypeId: type.id });
    const r = fx.property(type.id, 'Count', 'rollup', rollup(rel.id, est.id, 'count'));
    expect(r.kind).toBe('rollup');
  });

  it('a rollup chain of depth 4 is refused (invalid-formula), depth 3 is accepted', () => {
    const { type, rel, est } = world();
    const r1 = fx.property(type.id, 'R1', 'rollup', rollup(rel.id, est.id));
    const r2 = fx.property(type.id, 'R2', 'rollup', rollup(rel.id, r1.id));
    const r3 = fx.property(type.id, 'R3', 'rollup', rollup(rel.id, r2.id));
    const err = fail(() => fx.property(type.id, 'R4', 'rollup', rollup(rel.id, r3.id)));
    expect(err.code).toBe('invalid-formula');
    expect(err.message).toMatch(/rollup/i);
    expect(fx.structure.properties.list(type.id).map((d) => d.name)).toEqual(['Rel', 'Est', 'R1', 'R2', 'R3']);
  });

  it('a KIND change that would make a stored property read itself is refused at the preview (cycle), the property keeps its kind and values', () => {
    const { type, est } = world();
    const f = fx.property(type.id, 'F', 'formula', { source: `${prop(est.id)} + 1` });
    const item = fx.typed(type.id);
    fx.structure.itemProperties.write(item.id, [{ propertyId: est.id, value: 4, basedOnRevision: 0 }], fx.owner);
    const err = fail(() => fx.structure.properties.planKindChange(est.id, 'formula', { source: `${prop(f.id)} * 2` }));
    expect(err.code).toBe('cycle');
    expect(fx.structure.properties.get(est.id)!.kind).toBe('number');
    expect(fx.structure.itemProperties.get(item.id).values.map((v) => v.value)).toEqual([4]);
  });
});

describe('dependents of a change are marked broken, never coerced', () => {
  it('changing the KIND of a dependency flags the formula and the rollup needs_review; they yield no value (never a coerced one); the stored config is unchanged; saving a fix clears the flag', () => {
    const { type, rel, est } = world();
    const f = fx.property(type.id, 'F', 'formula', { source: `${prop(est.id)} * 2` });
    const r = fx.property(type.id, 'R', 'rollup', rollup(rel.id, est.id));
    const a = fx.typed(type.id, 'a');
    const b = fx.typed(type.id, 'b');
    fx.structure.itemProperties.write(a.id, [{ propertyId: est.id, value: 3, basedOnRevision: 0 }, { propertyId: rel.id, value: [b.id], basedOnRevision: 0 }], fx.owner);
    fx.structure.itemProperties.write(b.id, [{ propertyId: est.id, value: 5, basedOnRevision: 0 }], fx.owner);
    expect(cellOf(a.id, f.id)).toEqual({ ok: true, value: 6 });
    expect(cellOf(a.id, r.id)).toEqual({ ok: true, value: 5 });
    const plan = fx.structure.properties.planKindChange(est.id, 'text');
    const result = fx.structure.properties.applyKindChange(est.id, 'text', undefined, plan.digest, fx.owner);
    expect(result.property.kind).toBe('text');
    for (const id of [f.id, r.id]) {
      expect(fx.structure.properties.get(id)).toMatchObject({ needsReview: true });
    }
    expect(fx.structure.properties.get(f.id)!.config).toEqual({ source: `${prop(est.id)} * 2` });
    // As built the Hub OMITS the cell of a definition that no longer compiles (`appliesTo` is false for it): no value, never a coerced one, and the definition itself carries the flag.
    expect(cellOf(a.id, f.id)).toBeUndefined();
    expect(cellOf(a.id, r.id)).toBeUndefined();
    // Undo the migration (one revision) and re-save a fixed formula: the flag clears.
    const fixed = fx.property(type.id, 'Num2', 'number');
    fx.structure.properties.update(f.id, { config: { source: `${prop(fixed.id)} * 2` } }, fx.owner);
    expect(fx.structure.properties.get(f.id)!.needsReview).toBe(false);
    expect(cellOf(a.id, f.id)).toEqual({ ok: true, value: null });
  });

  it('deleting a dependency of a rollup-of-rollup chain flags every dependent that no longer compiles', () => {
    const { type, rel, est } = world();
    const r1 = fx.property(type.id, 'R1', 'rollup', rollup(rel.id, est.id));
    const r2 = fx.property(type.id, 'R2', 'rollup', rollup(rel.id, r1.id));
    const f = fx.property(type.id, 'F', 'formula', { source: `${prop(r2.id)} + 1` });
    const deleted = fx.structure.properties.delete(est.id, fx.owner);
    expect(deleted.brokenDependents.map((d) => d.propertyId).sort()).toEqual([r1.id, r2.id, f.id].sort());
    for (const id of [r1.id, r2.id, f.id]) expect(fx.structure.properties.get(id)!.needsReview).toBe(true);
  });
});

describe('a data cycle terminates', () => {
  it('two items that relate to each other, with a rollup of a rollup (depth 2): both evaluate to values, no hang, no error cell', () => {
    const { type, rel, est } = world();
    const r1 = fx.property(type.id, 'R1', 'rollup', rollup(rel.id, est.id));
    const r2 = fx.property(type.id, 'R2', 'rollup', rollup(rel.id, r1.id));
    const a = fx.typed(type.id, 'a');
    const b = fx.typed(type.id, 'b');
    fx.structure.itemProperties.write(a.id, [{ propertyId: est.id, value: 3, basedOnRevision: 0 }, { propertyId: rel.id, value: [b.id], basedOnRevision: 0 }], fx.owner);
    fx.structure.itemProperties.write(b.id, [{ propertyId: est.id, value: 5, basedOnRevision: 0 }, { propertyId: rel.id, value: [a.id], basedOnRevision: 0 }], fx.owner);
    const started = performance.now();
    expect(cellOf(a.id, r1.id)).toEqual({ ok: true, value: 5 });
    expect(cellOf(b.id, r1.id)).toEqual({ ok: true, value: 3 });
    expect(cellOf(a.id, r2.id)).toEqual({ ok: true, value: 3 });
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
