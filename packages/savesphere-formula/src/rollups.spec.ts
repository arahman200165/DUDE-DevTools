import { describe, expect, it } from 'vitest';
import {
  LIMITS, buildDependencyGraph, checkDefinition, compileFormula, compileSchema, createMemo, dependentsOf, detectCycles, evaluateProperty,
} from './index.js';
import type { PropertyDef, TypeDef, Value } from './index.js';
import { MemoryHost, NOW } from './__fixtures__/memory-host.js';
import type { ItemRec } from './__fixtures__/memory-host.js';

const project: PropertyDef[] = [
  { id: 'name', name: 'Name', kind: 'text' },
  { id: 'tasks', name: 'Tasks', kind: 'relation', targetType: 'task' },
  { id: 'n', name: 'Task count', kind: 'rollup', relation: 'tasks', target: 'est', fn: 'count' },
  { id: 'total', name: 'Total', kind: 'rollup', relation: 'tasks', target: 'est', fn: 'sum' },
  { id: 'avg', name: 'Average', kind: 'rollup', relation: 'tasks', target: 'est', fn: 'average' },
  { id: 'lo', name: 'Min', kind: 'rollup', relation: 'tasks', target: 'est', fn: 'min' },
  { id: 'hi', name: 'Max', kind: 'rollup', relation: 'tasks', target: 'est', fn: 'max' },
  { id: 'pct', name: 'Done %', kind: 'rollup', relation: 'tasks', target: 'done', fn: 'percent_checked' },
  { id: 'first', name: 'First due', kind: 'rollup', relation: 'tasks', target: 'due', fn: 'earliest' },
  { id: 'last', name: 'Last due', kind: 'rollup', relation: 'tasks', target: 'due', fn: 'latest' },
  { id: 'kinds', name: 'Kinds', kind: 'rollup', relation: 'tasks', target: 'kind', fn: 'unique' },
  { id: 'label', name: 'Label', kind: 'formula', expr: 'concat(prop("name"), ": ", prop("n"), " tasks, ", round(prop("pct"), 0), "% done")' },
  { id: 'dbl', name: 'Double', kind: 'rollup', relation: 'tasks', target: 'twice', fn: 'sum' },
];
const task: PropertyDef[] = [
  { id: 'title', name: 'Title', kind: 'text' },
  { id: 'done', name: 'Done', kind: 'checkbox' },
  { id: 'est', name: 'Estimate', kind: 'number' },
  { id: 'due', name: 'Due', kind: 'date' },
  { id: 'kind', name: 'Kind', kind: 'select' },
  { id: 'twice', name: 'Twice', kind: 'formula', expr: 'prop("est") * 2' },
];
const TYPES: TypeDef[] = [{ id: 'project', props: project }, { id: 'task', props: task }];

function setup() {
  const c = compileSchema(TYPES);
  if (!c.ok) throw new Error(JSON.stringify(c.errors));
  const host = new MemoryHost();
  const items: ItemRec[] = [
    { id: 't1', v: { est: 3, done: true, due: '2026-12-01', kind: 'bug' }, r: {} },
    { id: 't2', v: { est: 5, done: false, due: '2026-12-20', kind: 'bug' }, r: {} },
    { id: 't3', v: { est: null, done: true, due: null, kind: 'feature' }, r: {} },
    { id: 't4', v: { est: 4, done: false, due: '2026-11-15T10:00:00Z', kind: '' }, r: {} },
  ];
  for (const i of items) host.add(i);
  host.add({ id: 'p1', v: { name: 'Alpha' }, r: { tasks: ['t1', 't2', 't3', 't4', 'gone'] } });
  host.add({ id: 'p0', v: { name: 'Empty' }, r: {} });
  const get = (typeId: string, id: string, item: string, memo = createMemo()): { ok: boolean; value?: Value; code?: string; steps: number } => {
    const r = evaluateProperty(host, c.schema.get(typeId, id)!, item, { memo });
    return r.ok ? { ok: true, value: r.value, steps: r.steps } : { ok: false, code: r.error.code, steps: r.steps };
  };
  return { c, host, get };
}

describe('rollups', () => {
  it('aggregate the items a relation points to (a deleted target is skipped, null numbers are skipped)', () => {
    const { get } = setup();
    expect(get('project', 'n', 'p1').value).toBe(5); // count is the relation size
    expect(get('project', 'total', 'p1').value).toBe(12);
    expect(get('project', 'avg', 'p1').value).toBe(3); // 12 over the four existing targets
    expect(get('project', 'lo', 'p1').value).toBe(3);
    expect(get('project', 'hi', 'p1').value).toBe(5);
    expect(get('project', 'pct', 'p1').value).toBe(50);
    expect(get('project', 'first', 'p1').value).toBe(Date.UTC(2026, 10, 15, 10));
    expect(get('project', 'last', 'p1').value).toBe(Date.UTC(2026, 11, 20));
    expect(get('project', 'kinds', 'p1').value).toEqual(['bug', 'feature', '']);
    expect(get('project', 'dbl', 'p1').value).toBe(24);
    expect(get('project', 'label', 'p1').value).toBe('Alpha: 5 tasks, 50% done');
  });
  it('an empty or missing relation', () => {
    const { get } = setup();
    expect(get('project', 'n', 'p0').value).toBe(0);
    expect(get('project', 'total', 'p0').value).toBe(0);
    expect(get('project', 'avg', 'p0').value).toBeNull();
    expect(get('project', 'lo', 'p0').value).toBeNull();
    expect(get('project', 'pct', 'p0').value).toBe(0);
    expect(get('project', 'kinds', 'p0').value).toEqual([]);
    expect(get('project', 'n', 'nobody').value).toBe(0);
  });
  it('a set-based host read gives the same answers as the item-by-item read', () => {
    const { c, host } = setup();
    const pushed = new MemoryHost(host.items.values());
    (pushed as unknown as { getRelatedValues: unknown }).getRelatedValues = (itemId: string, relation: { id: string }, target: { id: string }, limit: number) => {
      const p = host.items.get(itemId);
      if (p === undefined) return undefined;
      return (p.r[relation.id] ?? []).slice(0, limit).map((id) => host.items.get(id)?.v[target.id] ?? (host.items.has(id) ? null : undefined));
    };
    for (const id of ['total', 'avg', 'lo', 'hi', 'pct', 'first', 'last', 'kinds']) {
      const a = evaluateProperty(host, c.schema.get('project', id)!, 'p1');
      const b = evaluateProperty(pushed, c.schema.get('project', id)!, 'p1');
      expect(b, id).toMatchObject({ ok: true, value: (a as { value: Value }).value });
    }
  });
  it('read at most 1,000 related items: 1,000 is accepted and 1,001 is a typed fanout error', () => {
    const { c } = setup();
    const host = new MemoryHost();
    const ids = Array.from({ length: 1001 }, (_, i) => `x${i}`);
    for (const id of ids) host.add({ id, v: { est: 1, done: true }, r: {} });
    host.add({ id: 'big', v: {}, r: { tasks: ids } });
    host.add({ id: 'ok', v: {}, r: { tasks: ids.slice(0, 1000) } });
    const at = (item: string, prop: string) => evaluateProperty(host, c.schema.get('project', prop)!, item);
    expect(at('ok', 'total')).toMatchObject({ ok: true, value: 1000 });
    expect(at('ok', 'n')).toMatchObject({ ok: true, value: 1000 });
    for (const p of ['total', 'n', 'pct', 'kinds']) expect(at('big', p), p).toMatchObject({ ok: false, error: { code: 'fanout' } });
    expect((at('ok', 'total') as { steps: number }).steps).toBeLessThan(LIMITS.maxSteps);
    // a million related IDs are refused without being read
    host.add({ id: 'huge', v: {}, r: { tasks: Array.from({ length: 1_000_000 }, (_, i) => `h${i}`) } });
    const t0 = performance.now();
    expect(at('huge', 'total')).toMatchObject({ ok: false, error: { code: 'fanout' } });
    expect(performance.now() - t0).toBeLessThan(100);
  });
  it('a rollup over a computed property reads each related item (and charges for it)', () => {
    const { get } = setup();
    const cold = get('project', 'dbl', 'p1');
    expect(cold.value).toBe(24);
    expect(cold.steps).toBeGreaterThan(5);
  });
});

describe('rollup depth', () => {
  const lvl = (n: number): TypeDef[] => {
    const types: TypeDef[] = [{ id: 'leaf', props: [{ id: 'v', name: 'V', kind: 'number' }] }];
    for (let i = 1; i <= n; i++) {
      const below = i === 1 ? 'leaf' : `l${i - 1}`;
      types.push({ id: `l${i}`, props: [
        { id: 'kids', name: 'Kids', kind: 'relation', targetType: below },
        { id: 'sum', name: 'Sum', kind: 'rollup', relation: 'kids', target: i === 1 ? 'v' : 'sum', fn: 'sum' },
      ] });
    }
    return types;
  };
  it('three chained rollups are accepted and four are refused', () => {
    expect(compileSchema(lvl(3)).ok).toBe(true);
    const four = compileSchema(lvl(4));
    expect(four.ok).toBe(false);
    expect(four.errors).toHaveLength(1);
    expect(four.errors[0]).toMatchObject({ typeId: 'l4', prop: 'sum', code: 'rollup-depth' });
  });
  it('a formula between two rollups does not reset the count', () => {
    const types = lvl(3);
    const l3 = types.find((t) => t.id === 'l3')!;
    l3.props.push({ id: 'f', name: 'F', kind: 'formula', expr: 'prop("sum") + 1' });
    types.push({ id: 'l4', props: [
      { id: 'kids', name: 'Kids', kind: 'relation', targetType: 'l3' },
      { id: 'sum', name: 'Sum', kind: 'rollup', relation: 'kids', target: 'f', fn: 'sum' },
    ] });
    const r = compileSchema(types);
    expect(r.errors.map((e) => `${e.typeId}.${e.prop}:${e.code}`)).toEqual(['l4.sum:rollup-depth']);
  });
  it('evaluates a depth-3 chain and a bounded steps error on a very wide one', () => {
    const c = compileSchema(lvl(3));
    if (!c.ok) throw new Error('compile');
    const host = new MemoryHost();
    let n = 0;
    const mkLevel = (level: number, fan: number): string[] => {
      const out: string[] = [];
      for (let i = 0; i < fan; i++) {
        const id = `n${level}_${n++}`;
        if (level === 0) host.add({ id, v: { v: 1 }, r: {} });
        else host.add({ id, v: {}, r: { kids: mkLevel(level - 1, fan) } });
        out.push(id);
      }
      return out;
    };
    const [top] = mkLevel(3, 3); // 3 x 3 x 3 leaves
    expect(evaluateProperty(host, c.schema.get('l3', 'sum')!, top)).toMatchObject({ ok: true, value: 27 });
    const wide = new MemoryHost();
    const mids: string[] = [];
    for (let m = 0; m < 100; m++) {
      const leaves = Array.from({ length: 200 }, (_, i) => `a${m}_${i}`);
      for (const l of leaves) wide.add({ id: l, v: { v: 1 }, r: {} });
      wide.add({ id: `m${m}`, v: {}, r: { kids: leaves } });
      mids.push(`m${m}`);
    }
    wide.add({ id: 'top', v: {}, r: { kids: mids } });
    const c2 = compileSchema(lvl(2));
    if (!c2.ok) throw new Error('compile');
    // 20,000 leaves under one level-2 rollup is over the 10,000-step budget
    expect(evaluateProperty(wide, c2.schema.get('l2', 'sum')!, 'top')).toMatchObject({ ok: false, error: { code: 'steps' } });
  });
});

describe('save-time checks and cycles', () => {
  const t = (props: PropertyDef[]): TypeDef[] => [{ id: 't', props: [{ id: 'n', name: 'N', kind: 'number' }, ...props] }];
  it('a formula that reads itself or a cycle is refused with a cycle error', () => {
    const self = compileSchema(t([{ id: 'a', name: 'A', kind: 'formula', expr: 'prop("a") + 1' }]));
    expect(self.errors).toMatchObject([{ typeId: 't', prop: 'a', code: 'cycle' }]);
    const two = compileSchema(t([
      { id: 'a', name: 'A', kind: 'formula', expr: 'prop("b") + 1' },
      { id: 'b', name: 'B', kind: 'formula', expr: 'prop("c") + 1' },
      { id: 'c', name: 'C', kind: 'formula', expr: 'prop("a") + 1' },
      { id: 'd', name: 'D', kind: 'formula', expr: 'prop("a") + prop("n")' },
      { id: 'e', name: 'E', kind: 'formula', expr: 'prop("n") + 1' },
    ]));
    const byProp = Object.fromEntries(two.errors.map((e) => [e.prop, e.code]));
    expect(byProp).toEqual({ a: 'cycle', b: 'cycle', c: 'cycle', d: 'broken' });
    expect(two.schema.get('t', 'e')).toBeDefined();
    expect(detectCycles(t([
      { id: 'a', name: 'A', kind: 'formula', expr: 'prop("b")' }, { id: 'b', name: 'B', kind: 'formula', expr: 'prop("a")' },
    ]))).toEqual([[{ typeId: 't', id: 'a' }, { typeId: 't', id: 'b' }]]);
    expect(detectCycles(TYPES)).toEqual([]);
  });
  it('a cycle across two types through rollups is found', () => {
    const types: TypeDef[] = [
      { id: 'a', props: [
        { id: 'bs', name: 'Bs', kind: 'relation', targetType: 'b' },
        { id: 'x', name: 'X', kind: 'rollup', relation: 'bs', target: 'y', fn: 'sum' },
      ] },
      { id: 'b', props: [
        { id: 'as', name: 'As', kind: 'relation', targetType: 'a' },
        { id: 'y', name: 'Y', kind: 'rollup', relation: 'as', target: 'x', fn: 'sum' },
      ] },
    ];
    const cycles = detectCycles(types);
    expect(cycles).toHaveLength(1);
    expect(cycles[0].map((r) => `${r.typeId}.${r.id}`).sort()).toEqual(['a.x', 'b.y']);
    expect(compileSchema(types).errors.map((e) => e.code)).toEqual(['cycle', 'cycle']);
  });
  it('checkDefinition refuses a definition that creates a cycle, and accepts a fine one', () => {
    const types: TypeDef[] = [{ id: 't', props: [
      { id: 'n', name: 'N', kind: 'number' },
      { id: 'a', name: 'A', kind: 'formula', expr: 'prop("n") + 1' },
      { id: 'b', name: 'B', kind: 'formula', expr: 'prop("a") + 1' },
    ] }];
    const bad = checkDefinition(types, 't', { id: 'a', name: 'A', kind: 'formula', expr: 'prop("b") + 1' });
    expect(bad).toMatchObject({ ok: false, error: { code: 'cycle', typeId: 't', prop: 'a' } });
    const good = checkDefinition(types, 't', { id: 'c', name: 'C', kind: 'formula', expr: 'prop("b") * 2' });
    expect(good.ok).toBe(true);
    if (good.ok) { expect(good.broken).toEqual([]); expect(good.property.ty).toEqual({ t: 'number' }); }
    expect(checkDefinition(types, 't', { id: 'c', name: 'C', kind: 'formula', expr: 'prop("b") *' })).toMatchObject({ ok: false, error: { code: 'syntax' } });
    expect(checkDefinition(types, 't', { id: 'c', name: 'C', kind: 'formula', expr: 'prop("zzz")' })).toMatchObject({ ok: false, error: { code: 'unknown-prop', pos: 5 } });
  });
  it('a property whose kind changes marks its dependents broken, never coerced', () => {
    const types: TypeDef[] = [{ id: 't', props: [
      { id: 'n', name: 'N', kind: 'number' },
      { id: 'a', name: 'A', kind: 'formula', expr: 'prop("n") + 1' },
      { id: 'b', name: 'B', kind: 'formula', expr: 'prop("a") + 1' },
    ] }];
    const r = checkDefinition(types, 't', { id: 'n', name: 'N', kind: 'text' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.broken.map((e) => `${e.prop}:${e.code}`)).toEqual(['a:type', 'b:broken']);
    const re = compileSchema([{ id: 't', props: [{ id: 'n', name: 'N', kind: 'text' }, ...types[0].props.slice(1)] }]);
    expect(re.schema.get('t', 'a')).toBeUndefined();
    expect(compileFormula(re.schema, 't', 'prop("b")')).toMatchObject({ ok: false, error: { code: 'broken' } });
  });
  it('validates the schema itself', () => {
    const e = (props: PropertyDef[]) => compileSchema([{ id: 't', props }]).errors.map((x) => x.code);
    expect(e([{ id: 'a', name: 'A', kind: 'text' }, { id: 'a', name: 'B', kind: 'text' }])).toEqual(['schema']);
    expect(e([{ id: '', name: 'A', kind: 'text' }])).toEqual(['schema']);
    expect(e([{ id: 'r', name: 'R', kind: 'relation', targetType: 'nowhere' }])).toEqual(['schema']);
    expect(e([{ id: 'a', name: 'A', kind: 'text' }, { id: 'r', name: 'R', kind: 'rollup', relation: 'a', target: 'a', fn: 'count' }])).toEqual(['schema']);
    const rel: PropertyDef[] = [{ id: 'r', name: 'R', kind: 'relation', targetType: 't' }, { id: 'x', name: 'X', kind: 'text' }];
    expect(e([...rel, { id: 'u', name: 'U', kind: 'rollup', relation: 'r', target: 'x', fn: 'sum' }])).toEqual(['type']);
    expect(e([...rel, { id: 'u', name: 'U', kind: 'rollup', relation: 'r', target: 'x', fn: 'median' as never }])).toEqual(['schema']);
    expect(e([{ id: 'x', name: 'X', kind: 'bogus' as never }])).toEqual(['schema']);
    expect(e([{ id: 'x', name: 'X', kind: 'formula', expr: '[]' }])).toEqual(['type']);
  });
  it('compiles a 5,000-property chain without recursion', () => {
    const props: PropertyDef[] = [{ id: 'p0', name: 'P0', kind: 'number' }];
    for (let i = 1; i < 5000; i++) props.push({ id: `p${i}`, name: `P${i}`, kind: 'formula', expr: `prop("p${i - 1}")` });
    const t0 = performance.now();
    expect(compileSchema([{ id: 't', props }]).ok).toBe(true);
    props[0] = { id: 'p0', name: 'P0', kind: 'formula', expr: 'prop("p4999")' };
    expect(detectCycles([{ id: 't', props }])).toHaveLength(1);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});

describe('dependencies', () => {
  it('compiled properties list what they read, and dependents are found transitively', () => {
    const c = compileSchema(TYPES);
    if (!c.ok) throw new Error('compile');
    expect(c.schema.get('project', 'label')!.dependencies.map((d) => d.id)).toEqual(['name', 'n', 'pct']);
    expect(c.schema.get('project', 'total')!.dependencies).toEqual([{ typeId: 'project', id: 'tasks' }, { typeId: 'task', id: 'est' }]);
    const g = buildDependencyGraph(TYPES);
    const names = (ref: { typeId: string; id: string }): string[] => dependentsOf(g, ref).map((r) => `${r.typeId}.${r.id}`).sort();
    expect(names({ typeId: 'task', id: 'est' })).toEqual(['project.avg', 'project.dbl', 'project.hi', 'project.label', 'project.lo', 'project.n', 'project.total', 'task.twice']);
    expect(names({ typeId: 'project', id: 'n' })).toEqual(['project.label']);
    expect(names({ typeId: 'project', id: 'label' })).toEqual([]);
  });
  it('volatility follows now() and today() through formulas and rollups', () => {
    const types: TypeDef[] = [{ id: 't', props: [
      { id: 'd', name: 'D', kind: 'date' },
      { id: 'late', name: 'Late', kind: 'formula', expr: 'dateBetween(today(), prop("d"), "days") > 7' },
      { id: 'late2', name: 'Late2', kind: 'formula', expr: 'prop("late")' },
      { id: 'plain', name: 'Plain', kind: 'formula', expr: 'formatDate(prop("d"), "YYYY")' },
      { id: 'r', name: 'R', kind: 'relation', targetType: 't' },
      { id: 'cnt', name: 'Cnt', kind: 'rollup', relation: 'r', target: 'late', fn: 'unique' },
    ] }];
    const c = compileSchema(types);
    if (!c.ok) throw new Error(JSON.stringify(c.errors));
    expect(['late', 'late2', 'cnt', 'plain', 'd'].map((k) => c.schema.get('t', k)!.volatile)).toEqual([true, true, true, false, false]);
  });
  it('compileFormula checks an ad-hoc formula against a type and previews it', () => {
    const c = compileSchema(TYPES);
    if (!c.ok) throw new Error('compile');
    const ok = compileFormula(c.schema, 'task', 'prop("est") + 1');
    expect(ok).toMatchObject({ ok: true, dependencies: ['est'], volatile: false });
    const host = new MemoryHost([{ id: 'a', v: { est: 4 }, r: {} }]);
    if (ok.ok) expect(evaluateProperty(host, ok.property, 'a')).toMatchObject({ ok: true, value: 5 });
    expect(compileFormula(c.schema, 'task', 'prop("est") + "a"')).toMatchObject({ ok: false, error: { code: 'type' } });
    expect(compileFormula(c.schema, 'nowhere', 'prop("est")')).toMatchObject({ ok: false, error: { code: 'unknown-prop' } });
    // two different ad-hoc formulas never share a memo entry
    const memo = createMemo();
    const b = compileFormula(c.schema, 'task', 'prop("est") + 100');
    if (ok.ok && b.ok) {
      expect(evaluateProperty(host, ok.property, 'a', { memo })).toMatchObject({ value: 5 });
      expect(evaluateProperty(host, b.property, 'a', { memo })).toMatchObject({ value: 104 });
    }
  });
});

describe('the page and scan memo', () => {
  it('a hit is charged its original cost: steps do not depend on evaluation order or on a warm memo', () => {
    const { c, host } = setup();
    for (let i = 0; i < 6; i++) host.add({ id: `q${i}`, v: { name: `Q${i}` }, r: { tasks: ['t1', 't2', 't3', 't4'] } });
    const targets = ['p1', 'q0', 'q1', 'q2', 'q3', 'q4', 'q5'];
    const props = ['dbl', 'total', 'label'];
    const cold = new Map<string, { value: Value; steps: number }>();
    for (const item of targets) for (const p of props) {
      const r = evaluateProperty(host, c.schema.get('project', p)!, item);
      if (!r.ok) throw new Error('eval');
      cold.set(`${item}.${p}`, { value: r.value, steps: r.steps });
    }
    for (const order of [targets, [...targets].reverse(), ['q3', 'p1', 'q5', 'q0', 'q4', 'q1', 'q2']]) {
      const memo = createMemo();
      for (const item of order) for (const p of [...props].reverse()) {
        const r = evaluateProperty(host, c.schema.get('project', p)!, item, { memo });
        expect(r.ok).toBe(true);
        const want = cold.get(`${item}.${p}`)!;
        if (r.ok) { expect(r.value).toEqual(want.value); expect(r.steps, `${item}.${p}`).toBe(want.steps); }
      }
      expect(memo.size).toBeGreaterThan(0);
    }
  });
  it('a warm memo saves host reads but never lets an over-budget evaluation through', () => {
    const types: TypeDef[] = [{ id: 't', props: [
      { id: 'tags', name: 'Tags', kind: 'multi-select' },
      { id: 'g', name: 'G', kind: 'formula', expr: 'count(map(prop("tags"), x => x))' }, // about 2 steps per tag
      { id: 'h', name: 'H', kind: 'formula', expr: 'prop("g") + prop("g")' },
    ] }];
    const c = compileSchema(types);
    if (!c.ok) throw new Error('compile');
    const host = new MemoryHost([{ id: 'a', v: { tags: Array.from({ length: 3000 }, (_, i) => String(i)) }, r: {} }]);
    const g = c.schema.get('t', 'g')!;
    const h = c.schema.get('t', 'h')!;
    expect(evaluateProperty(host, g, 'a')).toMatchObject({ ok: true, value: 3000 });
    expect(evaluateProperty(host, h, 'a')).toMatchObject({ ok: false, error: { code: 'steps' } }); // cold: the second read is charged
    const memo = createMemo();
    evaluateProperty(host, g, 'a', { memo });
    const reads = host.reads;
    expect(evaluateProperty(host, h, 'a', { memo })).toMatchObject({ ok: false, error: { code: 'steps' } }); // warm: the same
    expect(host.reads).toBe(reads);
  });
  it('a hit is also charged its text allocation', () => {
    const base: PropertyDef[] = [
      { id: 's', name: 'S', kind: 'text' },
      { id: 'g', name: 'G', kind: 'formula', expr: 'concat(prop("s"), prop("s"), prop("s"), prop("s"), prop("s"), prop("s"))' },
    ];
    const mk = (n: number) => compileSchema([{ id: 't', props: [...base, { id: 'h', name: 'H', kind: 'formula', expr: Array.from({ length: n }, () => 'length(prop("g"))').join(' + ') }] }]);
    const host = new MemoryHost([{ id: 'a', v: { s: 'x'.repeat(10_000) }, r: {} }]);
    // g allocates 60,000 characters once; six reads (one computed, five memo hits) are 360,000, under 1 Mi
    const six = mk(6);
    if (!six.ok) throw new Error('compile');
    expect(evaluateProperty(host, six.schema.get('t', 'h')!, 'a')).toMatchObject({ ok: true, value: 360_000 });
    // 18 x 60,000 = 1,080,000 is over 1 Mi, cold and warm alike
    const many = mk(18);
    if (!many.ok) throw new Error('compile');
    const h = many.schema.get('t', 'h')!;
    expect(evaluateProperty(host, h, 'a')).toMatchObject({ ok: false, error: { code: 'size' } });
    const memo = createMemo();
    evaluateProperty(host, many.schema.get('t', 'g')!, 'a', { memo });
    expect(evaluateProperty(host, h, 'a', { memo })).toMatchObject({ ok: false, error: { code: 'size' } });
  });
});

describe('host failures are typed errors', () => {
  it('a throwing host, a missing item and a bad clock never escape', () => {
    const c = compileSchema([{ id: 't', props: [{ id: 'n', name: 'N', kind: 'number' }, { id: 'f', name: 'F', kind: 'formula', expr: 'prop("n") + 1' }, { id: 'g', name: 'G', kind: 'formula', expr: 'now()' }] }]);
    if (!c.ok) throw new Error('compile');
    const boom = new MemoryHost();
    boom.getValue = () => { throw new Error('disk gone'); };
    expect(evaluateProperty(boom, c.schema.get('t', 'f')!, 'a')).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(evaluateProperty(new MemoryHost(), c.schema.get('t', 'f')!, 'nobody')).toMatchObject({ ok: true, value: null });
    const bad = new MemoryHost();
    bad.clock = Number.NaN;
    expect(evaluateProperty(bad, c.schema.get('t', 'g')!, 'a')).toMatchObject({ ok: false, error: { code: 'range' } });
    expect(evaluateProperty(new MemoryHost(), c.schema.get('t', 'g')!, 'a')).toMatchObject({ ok: true, value: NOW });
  });
});

describe('reverse rollups (the items that link here, Milestone 1097)', () => {
  const types = (extra: PropertyDef[] = []): TypeDef[] => [
    { id: 'project', props: [
      { id: 'n', name: 'Tasks', kind: 'rollup', relation: 'proj', target: 'est', fn: 'count', reverse: true },
      { id: 'total', name: 'Total', kind: 'rollup', relation: 'proj', target: 'est', fn: 'sum', reverse: true },
      ...extra,
    ] },
    { id: 'task', props: [{ id: 'proj', name: 'Project', kind: 'relation', targetType: 'project' }, { id: 'est', name: 'Estimate', kind: 'number' }] },
  ];
  class Linking extends MemoryHost {
    getReferrers(itemId: string, relation: { id: string }): readonly string[] | undefined {
      if (!this.items.has(itemId)) return undefined;
      return [...this.items.values()].filter((item) => item.r[relation.id]?.includes(itemId)).map((item) => item.id);
    }
  }
  const items: ItemRec[] = [{ id: 'p', v: {}, r: {} }, { id: 't1', v: { est: 3 }, r: { proj: ['p'] } }, { id: 't2', v: { est: 4 }, r: { proj: ['p'] } }];

  it('counts and sums the linking items, with dependencies on the other type', () => {
    const c = compileSchema(types());
    expect(c.errors).toEqual([]);
    const host = new Linking(items);
    expect(evaluateProperty(host, c.schema.get('project', 'n')!, 'p')).toMatchObject({ ok: true, value: 2 });
    expect(evaluateProperty(host, c.schema.get('project', 'total')!, 'p')).toMatchObject({ ok: true, value: 7 });
    expect(c.schema.get('project', 'total')!.dependencies).toEqual([{ typeId: 'task', id: 'proj' }, { typeId: 'task', id: 'est' }]);
    expect(evaluateProperty(new MemoryHost(items), c.schema.get('project', 'n')!, 'p')).toMatchObject({ ok: false, error: { code: 'internal' } });
  });

  it('refuses a cycle that closes through the reverse direction, and a relation that does not point here', () => {
    const loop = types([{ id: 'f', name: 'F', kind: 'rollup', relation: 'proj', target: 'back', fn: 'sum', reverse: true }]);
    loop[1]!.props.push({ id: 'back', name: 'Back', kind: 'rollup', relation: 'proj', target: 'f', fn: 'sum' });
    expect(detectCycles(loop).length).toBe(1);
    expect(compileSchema(loop).errors.map((e) => e.code)).toContain('cycle');
    const wrong: TypeDef[] = [...types(), { id: 'other', props: [{ id: 'x', name: 'X', kind: 'rollup', relation: 'proj', target: 'est', fn: 'sum', reverse: true }] }];
    expect(compileSchema(wrong).errors).toMatchObject([{ typeId: 'other', prop: 'x', code: 'schema' }]);
  });
});
