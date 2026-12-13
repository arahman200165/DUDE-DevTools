// merge3 convergence for property edits (PD-242, 1001, third proof). Reuses packages/sync/src/merge3.ts unmodified.
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it, afterAll } from 'vitest';
import { merge3, deepEqual } from '../../../../../packages/sync/src/merge3.ts';
import { Evaluator, MemorySource, compileSchema } from '../src/index.ts';
import type { PropDef, TypeDef } from '../src/index.ts';

const NOW = Date.UTC(2026, 11, 13, 10, 30, 0);
const PROPS: PropDef[] = [
  { name: 'title', kind: 'text' }, { name: 'estimate', kind: 'number' }, { name: 'done', kind: 'checkbox' }, { name: 'due', kind: 'date' },
  { name: 'status', kind: 'select' }, { name: 'tags', kind: 'multi-select' }, { name: 'link', kind: 'url' }, { name: 'related', kind: 'relation', targetType: 'task' },
  // computed over properties that different replicas edit
  { name: 'score', kind: 'formula', expr: 'if(prop("done"), 0, round(prop("estimate") * 2 + length(prop("tags")) * 3 + length(prop("related")), 1))' },
  { name: 'label', kind: 'formula', expr: 'concat(prop("status"), ": ", prop("title"), " [", join(prop("tags"), ","), "] ", formatDate(prop("due"), "YYYY-MM-DD"))' },
  { name: 'late', kind: 'formula', expr: 'dateBetween(today(), prop("due"), "days") > 0 and not prop("done")' },
];
const STORED = PROPS.filter((p) => !['formula', 'rollup'].includes(p.kind)).map((p) => p.name);
const TYPE: TypeDef = { id: 'task', props: PROPS };

// seeded PRNG
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
type Vals = Record<string, unknown>;
const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'write', 'ship', 'review'];
const STATUS = ['todo', 'doing', 'done', 'blocked'];
const TAGS = ['a', 'b', 'c', 'd', 'e', 'f'];
const IDS = Array.from({ length: 12 }, (_, i) => 'x' + i);

function randomBase(r: () => number): Vals {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const v: Vals = {};
  if (r() < 0.9) v.title = Array.from({ length: 1 + Math.floor(r() * 4) }, () => pick(WORDS)).join(' ');
  if (r() < 0.8) v.estimate = Math.floor(r() * 40) / 2;
  if (r() < 0.7) v.done = r() < 0.3;
  if (r() < 0.8) v.due = new Date(Date.UTC(2026, Math.floor(r() * 12), 1 + Math.floor(r() * 28))).toISOString();
  if (r() < 0.8) v.status = pick(STATUS);
  if (r() < 0.8) v.tags = TAGS.filter(() => r() < 0.4);
  if (r() < 0.5) v.link = 'https://example.test/' + pick(WORDS);
  if (r() < 0.8) v.related = IDS.filter(() => r() < 0.2);
  return v;
}
function edit(r: () => number, v: Vals): void {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const k = pick(STORED);
  if (r() < 0.08) { delete v[k]; return; } // clear
  switch (k) {
    case 'title': { const w = String(v.title ?? '').split(' ').filter(Boolean); w.splice(Math.floor(r() * (w.length + 1)), r() < 0.3 ? 1 : 0, pick(WORDS)); v.title = w.join(' '); break; }
    case 'estimate': v.estimate = Math.floor(r() * 40) / 2; break;
    case 'done': v.done = !(v.done ?? false); break;
    case 'due': v.due = new Date(Date.UTC(2026, Math.floor(r() * 12), 1 + Math.floor(r() * 28))).toISOString(); break;
    case 'status': v.status = pick(STATUS); break;
    case 'link': v.link = 'https://example.test/' + pick(WORDS) + Math.floor(r() * 5); break;
    case 'tags': case 'related': {
      const pool = k === 'tags' ? TAGS : IDS;
      const cur = new Set((v[k] as string[] | undefined) ?? []);
      const x = pick(pool);
      if (cur.has(x)) cur.delete(x); else cur.add(x);
      v[k] = [...cur].sort();
      break;
    }
  }
}
const clone = (v: Vals): Vals => JSON.parse(JSON.stringify(v)) as Vals;

function formulas(values: Vals, engineSchemaJson?: string): Record<string, unknown> {
  // A separate compile and a separate source per call stands for a separate replica.
  const c = compileSchema([engineSchemaJson ? (JSON.parse(engineSchemaJson) as TypeDef) : TYPE]);
  if (!c.ok) throw new Error('schema');
  const src = new MemorySource([{ id: 'i', type: 'task', v: Object.fromEntries(Object.entries(values).filter(([k]) => k !== 'related')), r: { related: (values.related as string[] | undefined) ?? [] } }]);
  const ev = new Evaluator(c.schema);
  const out: Record<string, unknown> = {};
  for (const n of ['score', 'label', 'late']) {
    const r = ev.evaluate(src, c.schema.get('task', n)!, 'i', { now: NOW });
    out[n] = r.ok ? r.value : 'ERR:' + r.error.code;
  }
  return out;
}

/** Independent per-field oracle: what a field-by-field three-way merge must produce when no field is edited differently on both sides. */
function oracle(base: Vals, a: Vals, b: Vals): { merged: Vals; conflicts: string[] } {
  const merged: Vals = {};
  const conflicts: string[] = [];
  for (const k of STORED) {
    const has = (o: Vals): boolean => Object.hasOwn(o, k);
    const same = (x: Vals, y: Vals): boolean => has(x) === has(y) && (!has(x) || deepEqual(x[k], y[k]));
    let take: Vals | null;
    if (same(a, b)) take = a; else if (same(a, base)) take = b; else if (same(b, base)) take = a; else { conflicts.push(k); continue; }
    if (take !== null && has(take)) merged[k] = take[k];
  }
  return { merged, conflicts };
}

/** Add-wins set merge for multi-select and relation values (the same rule `mergeItemMeta` uses for tags). Symmetric. */
function addWins(base: string[] | undefined, a: string[] | undefined, b: string[] | undefined): string[] {
  const B = new Set(base ?? []); const A = new Set(a ?? []); const C = new Set(b ?? []);
  const out = new Set<string>();
  for (const x of [...A, ...C]) if ((A.has(x) && C.has(x)) || !B.has(x)) out.add(x);
  return [...out].sort();
}

const N = 5000;
const stats = {
  scenarios: N, edgeCases: {} as Record<string, number>,
  noEdit: 0, oneSideOnly: 0, bothSides: 0,
  merged: 0, conflicted: 0,
  conflictFieldsExactlyOracle: 0, mergedFieldsExactlyOracle: 0, symmetricMerge3: 0, symmetricConflictFields: 0,
  crossDependency: 0, formulaConvergedOnBothReplicas: 0, formulaEqualsOracleFormula: 0,
  conflictsResolvedLww: 0, lwwConverged: 0,
  conflictsOnlyBecauseOfLists: 0, listConflictsLostAddsUnderLww: 0, addWinsKeepsEveryAdd: 0, addWinsSymmetric: 0,
  textRule: { bothEditedTitle: 0, merged: 0, symmetric: 0, asymmetric: 0 },
};

afterAll(() => {
  mkdirSync(new URL('../out/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../out/merge-stats.json', import.meta.url), JSON.stringify(stats, null, 2));
  console.log('MERGE STATS', JSON.stringify(stats));
});

describe('merge3 over a property bag: field by field, and a formula over the merged values converges', () => {
  it(`${N} random three-way offline edit scenarios`, () => {
    const r = rng(1001);
    for (let s = 0; s < N; s++) {
      const base = randomBase(r);
      const a = clone(base); const b = clone(base);
      const ea = Math.floor(r() * 4); const eb = Math.floor(r() * 4);
      for (let i = 0; i < ea; i++) edit(r, a);
      for (let i = 0; i < eb; i++) edit(r, b);
      const aChanged = !deepEqual(a, base); const bChanged = !deepEqual(b, base);
      if (!aChanged && !bChanged) stats.noEdit++; else if (aChanged !== bChanged) stats.oneSideOnly++; else stats.bothSides++;

      const { merged: expMerged, conflicts: expConf } = oracle(base, a, b);
      const m1 = merge3(base, a, b);
      const m2 = merge3(base, b, a);
      if (m1.kind === 'merged') {
        stats.merged++;
        expect(expConf, `scenario ${s}`).toEqual([]);
        if (deepEqual(m1.value, expMerged)) stats.mergedFieldsExactlyOracle++;
        expect(m1.value, `scenario ${s}`).toEqual(expMerged);
        expect(m2.kind).toBe('merged');
        if (m2.kind === 'merged' && deepEqual(m2.value, m1.value)) stats.symmetricMerge3++;
        // Formula convergence: replica A, replica B and the Hub each evaluate over the merged value with their own engine.
        const merged = m1.value as Vals;
        const fa = formulas(merged); const fb = formulas(JSON.parse(JSON.stringify(merged)) as Vals, JSON.stringify(TYPE)); const fo = formulas(expMerged);
        if (JSON.stringify(fa) === JSON.stringify(fb)) stats.formulaConvergedOnBothReplicas++;
        if (JSON.stringify(fa) === JSON.stringify(fo)) stats.formulaEqualsOracleFormula++;
        expect(fa).toEqual(fb);
        // A cross dependency: A changed a property the formulas read, B changed a different one, and the merged formula differs from both sides' own results.
        const fA = JSON.stringify(formulas(a)); const fB = JSON.stringify(formulas(b)); const fM = JSON.stringify(fa);
        if (aChanged && bChanged && fM !== fA && fM !== fB) stats.crossDependency++;
      } else {
        stats.conflicted++;
        const got = [...m1.fields].sort();
        if (JSON.stringify(got) === JSON.stringify([...expConf].sort())) stats.conflictFieldsExactlyOracle++;
        expect(got, `scenario ${s}`).toEqual([...expConf].sort());
        expect(m2.kind).toBe('conflict');
        if (m2.kind === 'conflict' && JSON.stringify([...m2.fields].sort()) === JSON.stringify(got)) stats.symmetricConflictFields++;

        // Resolution of a both-sides-different field: last writer wins by (updatedAt, deviceId), the same on both replicas; every other field merges.
        stats.conflictsResolvedLww++;
        const aWins = r() < 0.5; // A's edit is the later one in this scenario
        const resolved: Vals = { ...expMerged };
        for (const k of expConf) { const w = aWins ? a : b; if (Object.hasOwn(w, k)) resolved[k] = w[k]; }
        const resolvedFromBSide: Vals = { ...expMerged };
        for (const k of expConf) { const w = aWins ? a : b; if (Object.hasOwn(w, k)) resolvedFromBSide[k] = w[k]; }
        if (JSON.stringify(formulas(resolved)) === JSON.stringify(formulas(resolvedFromBSide, JSON.stringify(TYPE)))) stats.lwwConverged++;

        // How much of this conflict is only multi-select and relation edits, which merge3 treats as opaque values?
        if (expConf.every((k) => k === 'tags' || k === 'related')) {
          stats.conflictsOnlyBecauseOfLists++;
          // LWW on the list loses the loser's adds; add-wins keeps every add and is symmetric.
          const lost = expConf.some((k) => { const w = aWins ? a : b; const l = aWins ? b : a; const bs = new Set((base[k] as string[] | undefined) ?? []); return ((l[k] as string[] | undefined) ?? []).some((x) => !bs.has(x) && !((w[k] as string[] | undefined) ?? []).includes(x)); });
          if (lost) stats.listConflictsLostAddsUnderLww++;
        }
      }

      // add-wins on lists, regardless of whether merge3 conflicted
      for (const k of ['tags', 'related']) {
        const bs = base[k] as string[] | undefined; const as = a[k] as string[] | undefined; const cs = b[k] as string[] | undefined;
        if (!deepEqual(as, bs) && !deepEqual(cs, bs) && !deepEqual(as, cs)) {
          const u1 = addWins(bs, as, cs); const u2 = addWins(bs, cs, as);
          if (JSON.stringify(u1) === JSON.stringify(u2)) stats.addWinsSymmetric++;
          const adds = [...(as ?? []), ...(cs ?? [])].filter((x) => !(bs ?? []).includes(x));
          if (adds.every((x) => u1.includes(x))) stats.addWinsKeepsEveryAdd++;
          expect(u1).toEqual(u2);
          for (const x of adds) expect(u1).toContain(x);
        }
      }
    }
    // invariants over the whole run
    expect(stats.merged + stats.conflicted).toBe(N);
    expect(stats.symmetricMerge3).toBe(stats.merged);
    expect(stats.symmetricConflictFields).toBe(stats.conflicted);
    expect(stats.formulaConvergedOnBothReplicas).toBe(stats.merged);
    expect(stats.formulaEqualsOracleFormula).toBe(stats.merged);
    expect(stats.lwwConverged).toBe(stats.conflicted);
    expect(stats.crossDependency).toBeGreaterThan(50);
  });

  it('the text field rule of merge3 merges concurrent title edits; is it symmetric?', () => {
    const r = rng(77);
    const t = stats.textRule;
    for (let s = 0; s < 2000; s++) {
      const base: Vals = { title: Array.from({ length: 2 + Math.floor(r() * 4) }, () => WORDS[Math.floor(r() * WORDS.length)]).join(' ') };
      const a = clone(base); const b = clone(base);
      edit2(r, a); edit2(r, b);
      if (a.title === base.title || b.title === base.title || a.title === b.title) continue;
      t.bothEditedTitle++;
      const m1 = merge3(base, a, b, { title: 'text' });
      const m2 = merge3(base, b, a, { title: 'text' });
      if (m1.kind === 'merged') {
        t.merged++;
        if (m2.kind === 'merged' && deepEqual(m1.value, m2.value)) t.symmetric++; else t.asymmetric++;
      }
    }
    expect(t.bothEditedTitle).toBeGreaterThan(500);
    function edit2(rr: () => number, v: Vals): void { const w = String(v.title).split(' '); w.splice(Math.floor(rr() * (w.length + 1)), rr() < 0.3 ? 1 : 0, WORDS[Math.floor(rr() * WORDS.length)]!); v.title = w.join(' '); }
  });

  it('edge cases: base unknown, cleared properties, __proto__ as a property key', () => {
    // base unknown (null): both sides changed to different values conflict, equal values merge
    expect(merge3(null, { a: 1 }, { b: 2 })).toEqual({ kind: 'merged', value: { a: 1, b: 2 } });
    expect(merge3(null, { a: 1 }, { a: 2 })).toMatchObject({ kind: 'conflict', fields: ['a'] });
    // cleared on one side, edited on the other: a conflict (not a silent delete)
    expect(merge3({ a: 1 }, {}, { a: 2 })).toMatchObject({ kind: 'conflict', fields: ['a'] });
    // cleared on one side, untouched on the other: cleared
    expect(merge3({ a: 1, b: 2 }, { b: 2 }, { a: 1, b: 3 })).toEqual({ kind: 'merged', value: { b: 3 } });
    // Hostile keys. JSON.parse makes "__proto__" an own data property; merge3 copies with `out[k] = v`, which on a plain object invokes the __proto__ setter.
    const base = JSON.parse('{"x":1}') as Vals; const a = JSON.parse('{"x":1,"__proto__":{"pwn":1}}') as Vals; const b = JSON.parse('{"x":2}') as Vals;
    const m = merge3(base, a, b);
    stats.edgeCases.protoKeyMergeKind = m.kind === 'merged' ? 1 : 0;
    const value = (m as { value: Vals }).value;
    stats.edgeCases.protoKeyHasOwnAfterMerge = Object.hasOwn(value, '__proto__') ? 1 : 0;
    stats.edgeCases.protoKeyPrototypeReplacedOnResult = Object.getPrototypeOf(value) !== Object.prototype ? 1 : 0;
    stats.edgeCases.globalPrototypePolluted = ({} as Vals).pwn === undefined ? 0 : 1;
    expect(stats.edgeCases.globalPrototypePolluted).toBe(0);
  });
});
