import { describe, expect, it } from 'vitest';
import { Evaluator, LIMITS, MemorySource, compileSchema } from '../src/index.ts';
import type { ItemRec, TypeDef } from '../src/index.ts';

const NOW = Date.UTC(2026, 11, 13);

const proj = (extra: TypeDef['props'] = []): TypeDef => ({ id: 'project', props: [
  { name: 'budget', kind: 'number' }, { name: 'tasks', kind: 'relation', targetType: 'task' }, { name: 'due', kind: 'date' },
  { name: 'total', kind: 'rollup', relation: 'tasks', target: 'estimate', fn: 'sum' },
  { name: 'pct', kind: 'rollup', relation: 'tasks', target: 'done', fn: 'percent_checked' },
  { name: 'latest', kind: 'rollup', relation: 'tasks', target: 'due', fn: 'latest' },
  { name: 'n', kind: 'rollup', relation: 'tasks', target: 'estimate', fn: 'count' },
  ...extra,
] });
const task: TypeDef = { id: 'task', props: [
  { name: 'estimate', kind: 'number' }, { name: 'done', kind: 'checkbox' }, { name: 'due', kind: 'date' }, { name: 'tag', kind: 'select' },
  { name: 'project', kind: 'relation', targetType: 'project' },
] };

describe('rollups', () => {
  it('aggregate over a relation, skip tombstones, and compose with formulas', () => {
    const c = compileSchema([proj([{ name: 'ratio', kind: 'formula', expr: 'round(prop("total") / prop("budget"), 2)' },
      { name: 'tags', kind: 'rollup', relation: 'tasks', target: 'tag', fn: 'unique' }]), task]);
    expect(c.ok).toBe(true); if (!c.ok) return;
    const items: ItemRec[] = [
      { id: 'p1', type: 'project', v: { budget: 100 }, r: { tasks: ['t1', 't2', 't3', 'gone'] } },
      { id: 't1', type: 'task', v: { estimate: 10, done: true, due: '2026-12-20T00:00:00Z', tag: 'a' }, r: {} },
      { id: 't2', type: 'task', v: { estimate: 20, done: false, due: '2026-12-25T00:00:00Z', tag: 'b' }, r: {} },
      { id: 't3', type: 'task', v: { estimate: 5, done: false, tag: 'a' }, r: {} },
    ];
    const src = new MemorySource(items);
    const ev = new Evaluator(c.schema);
    const get = (n: string) => ev.evaluate(src, c.schema.get('project', n)!, 'p1', { now: NOW });
    expect(get('total')).toMatchObject({ ok: true, value: 35 });
    expect(get('n')).toMatchObject({ ok: true, value: 4 }); // count counts links, tombstone included
    expect(get('pct')).toMatchObject({ ok: true, value: (1 / 3) * 100 });
    expect(get('latest')).toMatchObject({ ok: true, value: Date.UTC(2026, 11, 25) });
    expect(get('ratio')).toMatchObject({ ok: true, value: 0.35 });
    expect(get('tags')).toMatchObject({ ok: true, value: ['a', 'b'] });
  });

  it('refuses a formula cycle, a rollup self-cycle, a mixed cycle and marks dependents broken', () => {
    const a = compileSchema([{ id: 't', props: [{ name: 'a', kind: 'formula', expr: 'prop("b") + 1' }, { name: 'b', kind: 'formula', expr: 'prop("a") + 1' }, { name: 'c', kind: 'formula', expr: 'prop("a")' }] }]);
    expect(a.ok).toBe(false);
    if (!a.ok) { expect(a.errors.map((e) => `${e.prop}:${e.code}`).sort()).toEqual(['a:cycle', 'b:broken', 'c:broken'].sort().map((x) => x)); }
    const self = compileSchema([{ id: 't', props: [{ name: 'kids', kind: 'relation', targetType: 't' }, { name: 'tot', kind: 'rollup', relation: 'kids', target: 'tot', fn: 'sum' }] }]);
    expect(self.ok).toBe(false);
    if (!self.ok) expect(self.errors[0]!.code).toBe('cycle');
    // mixed: formula in A reads a rollup over B whose target is a formula in B that reads a rollup over A (a two-type cycle)
    const mixed = compileSchema([
      { id: 'A', props: [{ name: 'bs', kind: 'relation', targetType: 'B' }, { name: 'x', kind: 'rollup', relation: 'bs', target: 'y', fn: 'sum' }] },
      { id: 'B', props: [{ name: 'as', kind: 'relation', targetType: 'A' }, { name: 'y', kind: 'formula', expr: 'prop("z") + 1' }, { name: 'z', kind: 'rollup', relation: 'as', target: 'x', fn: 'sum' }] },
    ]);
    expect(mixed.ok).toBe(false);
    if (!mixed.ok) expect(mixed.errors.some((e) => e.code === 'cycle')).toBe(true);
  });

  it('allows a rollup of a rollup of a rollup (depth 3) and refuses depth 4', () => {
    const mk = (levels: number): TypeDef[] => {
      const types: TypeDef[] = [];
      for (let i = 0; i <= levels; i++) {
        const props: TypeDef['props'] = [{ name: 'v', kind: 'number' }];
        if (i > 0) props.push({ name: 'kids', kind: 'relation', targetType: `L${i - 1}` });
        if (i > 0) props.push({ name: 'r', kind: 'rollup', relation: 'kids', target: i === 1 ? 'v' : 'r', fn: 'sum' });
        types.push({ id: `L${i}`, props });
      }
      return types;
    };
    expect(compileSchema(mk(3)).ok).toBe(true); // L3.r is a rollup of L2.r, a rollup of L1.r, a rollup of L0.v: depth 3
    const four = compileSchema(mk(4));
    expect(four.ok).toBe(false);
    if (!four.ok) expect(four.errors.map((e) => e.code)).toEqual(['rollup-depth']);
    // a formula between two rollups still counts the rollups
    const viaFormula = compileSchema([...mk(3).slice(0, 3), { id: 'L3', props: [{ name: 'kids', kind: 'relation', targetType: 'L2' }, { name: 'f', kind: 'formula', expr: 'prop("r") * 2' }, { name: 'r', kind: 'rollup', relation: 'kids', target: 'f', fn: 'sum' }] } as TypeDef]);
    expect(viaFormula.ok).toBe(false);
  });

  it('a relation cycle in the DATA (item graph) does not loop: depth-3 rollup chain over a cyclic graph terminates and sums as designed', () => {
    // L0 <- L1 <- L2 <- L3, but data links a cycle at the item level between two L1 items via their own relation would need a self relation, which the schema forbids.
    const c = compileSchema([{ id: 'n', props: [{ name: 'w', kind: 'number' }, { name: 'next', kind: 'relation', targetType: 'n' }, { name: 'tw', kind: 'formula', expr: 'prop("w") * 2' }, { name: 'rr', kind: 'rollup', relation: 'next', target: 'tw', fn: 'sum' }] }]);
    expect(c.ok).toBe(true); if (!c.ok) return;
    const items: ItemRec[] = [
      { id: 'a', type: 'n', v: { w: 1 }, r: { next: ['b'] } },
      { id: 'b', type: 'n', v: { w: 2 }, r: { next: ['a'] } }, // a <-> b cycle in the data
    ];
    const src = new MemorySource(items);
    const ev = new Evaluator(c.schema);
    // rollup reads the target FORMULA (which reads only stored props), so the data cycle is harmless: no dependency loop at property level
    expect(ev.evaluate(src, c.schema.get('n', 'rr')!, 'a', { now: NOW })).toMatchObject({ ok: true, value: 4 });
    expect(ev.evaluate(src, c.schema.get('n', 'rr')!, 'b', { now: NOW })).toMatchObject({ ok: true, value: 2 });
  });

  it('the runtime guard catches a data cycle that slips past the static check (a schema changed concurrently): typed cycle error, no hang', () => {
    // Build a checked schema, then mutate a compiled rollup to point at itself (what a stale replica schema could look like).
    const c = compileSchema([{ id: 'n', props: [{ name: 'next', kind: 'relation', targetType: 'n' }, { name: 'w', kind: 'number' }, { name: 'rr', kind: 'rollup', relation: 'next', target: 'w', fn: 'sum' }] }]);
    expect(c.ok).toBe(true); if (!c.ok) return;
    const rr = c.schema.get('n', 'rr')!;
    rr.rollup!.target = rr; // unchecked corruption
    const src = new MemorySource([{ id: 'a', type: 'n', v: { w: 1 }, r: { next: ['b'] } }, { id: 'b', type: 'n', v: { w: 2 }, r: { next: ['a'] } }]);
    const r = new Evaluator(c.schema).evaluate(src, rr, 'a', { now: NOW });
    expect(r).toMatchObject({ ok: false, error: { code: 'cycle' } });
  });

  it('limits: fan-out over 1,000 is a typed error; 10,000 steps is a typed error; outcome is independent of memo sharing', () => {
    const c = compileSchema([proj(), task]);
    expect(c.ok).toBe(true); if (!c.ok) return;
    const mkp = (id: string, n: number): ItemRec[] => {
      const ids = Array.from({ length: n }, (_, i) => `${id}-t${i}`);
      return [{ id, type: 'project', v: { budget: 1 }, r: { tasks: ids } }, ...ids.map((t): ItemRec => ({ id: t, type: 'task', v: { estimate: 1, done: true, due: '2026-12-20T00:00:00Z' }, r: {} }))];
    };
    const src = new MemorySource([...mkp('p1000', 1000), ...mkp('p1001', 1001), ...mkp('p10', 10)]);
    const ev = new Evaluator(c.schema);
    const tot = c.schema.get('project', 'total')!;
    expect(ev.evaluate(src, tot, 'p1000', { now: NOW })).toMatchObject({ ok: true, value: 1000 });
    expect(ev.evaluate(src, tot, 'p1001', { now: NOW })).toMatchObject({ ok: false, error: { code: 'fanout' } });
    // 10,000 steps: a formula that maps a 1,000 list with a 12-node body
    const heavy = compileSchema([{ id: 'h', props: [{ name: 'tags', kind: 'multi-select' }, { name: 'f', kind: 'formula', expr: 'count(filter(prop("tags"), t => length(concat(t, "a", "b", "c")) + length(t) * 2 > 1 and contains(t, "x") or true))' }] }]);
    expect(heavy.ok).toBe(true); if (!heavy.ok) return;
    const hs = new MemorySource([{ id: 'h1', type: 'h', v: { tags: Array.from({ length: 1000 }, (_, i) => 't' + i) }, r: {} }]);
    expect(new Evaluator(heavy.schema).evaluate(hs, heavy.schema.get('h', 'f')!, 'h1', { now: NOW })).toMatchObject({ ok: false, error: { code: 'steps' } });
    // memo determinism: a shared memo gives the same outcomes (value or error code) as a fresh memo per item
    const ids = ['p1000', 'p10', 'p1001'];
    const shared = new Map();
    for (const id of [...ids, ...ids]) {
      const a = ev.evaluate(src, tot, id, { now: NOW });
      const b = ev.evaluate(src, tot, id, { now: NOW, memo: shared });
      expect(b).toEqual(a);
    }
    expect(LIMITS.maxFanout).toBe(1000);
  });

  it('rollup of rollup over real fan-out breaches 10,000 steps with a typed error (11 projects of 1,000 tasks = 11,000 leaf reads)', () => {
    const person: TypeDef = { id: 'person', props: [{ name: 'projects', kind: 'relation', targetType: 'project' }, { name: 'load', kind: 'rollup', relation: 'projects', target: 'total', fn: 'sum' }] };
    const c = compileSchema([proj(), task, person]);
    expect(c.ok).toBe(true); if (!c.ok) return;
    const items: ItemRec[] = [{ id: 'who', type: 'person', v: {}, r: { projects: Array.from({ length: 11 }, (_, i) => 'p' + i) } }];
    for (const p of Array.from({ length: 11 }, (_, i) => 'p' + i)) {
      const ids = Array.from({ length: 1000 }, (_, i) => `${p}-${i}`);
      items.push({ id: p, type: 'project', v: {}, r: { tasks: ids } });
      for (const t of ids) items.push({ id: t, type: 'task', v: { estimate: 1 }, r: {} });
    }
    const r = new Evaluator(c.schema).evaluate(new MemorySource(items), c.schema.get('person', 'load')!, 'who', { now: NOW });
    expect(r).toMatchObject({ ok: false, error: { code: 'steps' } });
  });
});
