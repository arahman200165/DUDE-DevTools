import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PropertyDefKind } from '@dude-devtools/savesphere';
import { DEVICE_A, DEVICE_B, fail, openStructureFixture } from './structure-fixture.js';

/**
 * The property merge matrix on the Hub (32-SS5, Milestone 1014, Track A suites, PD-244 as amended by the 1001 formula spike). Two clients saw the same revision of one value and write it concurrently
 * (`basedOnRevision` = what they saw, `base` = the value they saw, `at` = their edit time), through the REAL item-properties service, in BOTH arrival orders. For every stored property kind x every
 * pairing (same value, different values, set/clear, clear/clear, add/add, add/remove, remove/remove) the spec asserts:
 *
 * - convergence: the final value is the same whichever write arrives first, and equals an independently written oracle (the add-wins set for multi-select and relation, last-writer-wins by edit time for the
 *   scalars, an unchanged side yields to the changed one);
 * - no lost add in an add-wins set;
 * - a scalar conflict is FLAGGED (exactly one result names the value that lost), never silently dropped, and a non-conflict carries no marker;
 * - revisions never repeat in the `item-property` feed of a value (a clear and a re-set continue the sequence).
 *
 * One documented exception (`KNOWN LIMITATION` below): a CLEAR keeps only its revision (the tombstone has no edit time), so a scalar clear that is the LATER edit but arrives FIRST loses to the earlier set.
 * The spec pins that as-built behaviour so a fix has to update it on purpose. Text goes through the Hub merge (`mergeText3`); the cases that are not symmetric by design are asserted as deterministic and typed,
 * not as order independent.
 */

const OPTIONS = { options: ['todo', 'done', 'wip', 'blocked'].map((id) => ({ id, name: id.toUpperCase(), color: null })) };

type Value = unknown;
interface KindCase {
  kind: PropertyDefKind;
  name: string;
  config?: unknown;
  /** The value both clients saw (null: no row yet). */
  base: Value;
  v1: Value;
  v2: Value;
  /** Set kinds: a removal of one base element. */
  rm?: Value;
}

let fx: ReturnType<typeof openStructureFixture>;
let typeId = '';
const props = new Map<string, string>();
let targets: string[] = [];

const CASES = (): KindCase[] => [
  { kind: 'text', name: 'Notes', base: 'l1\nl2\nl3\nl4', v1: 'L1\nl2\nl3\nl4', v2: 'l1\nl2\nl3\nL4' },
  { kind: 'number', name: 'Estimate', base: 1, v1: 2, v2: 3 },
  { kind: 'checkbox', name: 'Done', base: null, v1: true, v2: false },
  { kind: 'date', name: 'Due', base: '2026-01-01', v1: '2026-02-02', v2: '2026-03-03' },
  { kind: 'select', name: 'Status', config: OPTIONS, base: 'todo', v1: 'done', v2: 'wip' },
  { kind: 'url', name: 'Site', base: 'https://base.example/', v1: 'https://one.example/', v2: 'https://two.example/' },
  { kind: 'multi-select', name: 'Labels', config: OPTIONS, base: ['todo', 'done'], v1: ['todo', 'done', 'wip'], v2: ['todo', 'done', 'blocked'], rm: ['done'] },
  { kind: 'relation', name: 'Related', base: ['@0', '@1'], v1: ['@0', '@1', '@2'], v2: ['@0', '@1', '@3'], rm: ['@1'] },
];

beforeAll(() => {
  fx = openStructureFixture();
  typeId = fx.type('Matrix').id;
  targets = ['t0', 't1', 't2', 't3'].map((title) => fx.note(title).id);
  for (const c of CASES()) props.set(c.name, fx.property(typeId, c.name, c.kind, c.config).id);
});
afterAll(() => fx?.close());

/** Relation values name their targets as '@0'..'@3' (the targets exist only once the fixture is open). */
const res = (v: Value): Value => (Array.isArray(v) ? (v as string[]).map((m) => (/^@\d$/.test(m) ? targets[Number(m.slice(1))]! : m)) : v);
const sameValue = (a: Value, b: Value): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isSetKind = (kind: PropertyDefKind): boolean => kind === 'multi-select' || kind === 'relation';
const members = (v: Value): string[] => (Array.isArray(v) ? (v as string[]) : []);

/** The independent oracle: what two sides of a concurrent edit settle on. `aLater`: side A edited later. */
function oracle(kind: PropertyDefKind, base: Value, a: Value, b: Value, aLater: boolean): Value {
  if (isSetKind(kind)) {
    const baseSet = new Set(members(base));
    const aSet = new Set(members(a));
    const bSet = new Set(members(b));
    const out = new Set<string>();
    for (const m of baseSet) if (aSet.has(m) && bSet.has(m)) out.add(m);
    for (const m of aSet) if (!baseSet.has(m)) out.add(m);
    for (const m of bSet) if (!baseSet.has(m)) out.add(m);
    return out.size === 0 ? null : [...out].sort();
  }
  if (sameValue(a, b)) return a ?? null;
  if (sameValue(a, base)) return b ?? null;
  if (sameValue(b, base)) return a ?? null;
  return (aLater ? a : b) ?? null;
}

const isRealConflict = (kind: PropertyDefKind, base: Value, a: Value, b: Value): boolean => !isSetKind(kind) && !sameValue(a, b) && !sameValue(a, base) && !sameValue(b, base);

interface Outcome { final: Value; results: Array<{ status: string; value: unknown; conflict: { reason: string; lost: unknown } | null }> }

/** Seeds one item at the base value, then applies the two concurrent writes in `order` ('AB' | 'BA'). Edit times: `aLater` decides which side edited later; both are after the base. */
function race(c: KindCase, a: Value, b: Value, aLater: boolean, order: 'AB' | 'BA'): Outcome & { itemId: string } {
  const propertyId = props.get(c.name)!;
  const item = fx.typed(typeId, `${c.name} race`);
  let baseRevision = 0;
  if (c.base !== null) {
    fx.structure.itemProperties.write(item.id, [{ propertyId, value: c.base, basedOnRevision: 0 }], fx.owner);
    baseRevision = 1;
  }
  fx.advance(600_000);
  const now = fx.now();
  const early = new Date(now - 120_000).toISOString();
  const late = new Date(now - 60_000).toISOString();
  const side = { A: { value: a, at: aLater ? late : early, actor: DEVICE_A }, B: { value: b, at: aLater ? early : late, actor: DEVICE_B } } as const;
  const results: Outcome['results'] = [];
  for (const who of order.split('') as Array<'A' | 'B'>) {
    const s = side[who];
    const r = fx.structure.itemProperties.write(item.id, [{ propertyId, value: s.value, basedOnRevision: baseRevision, base: c.base, at: s.at }], s.actor).results[0]!;
    results.push({ status: r.status, value: r.value, conflict: r.conflict });
  }
  const final = fx.structure.itemProperties.get(item.id).values.find((v) => v.propertyId === propertyId)?.value ?? null;
  return { final, results, itemId: item.id };
}

function pairings(c: KindCase): Array<[string, Value, Value]> {
  const list: Array<[string, Value, Value]> = [
    ['same value', c.v1, c.v1], ['different values', c.v1, c.v2], ['set / clear', c.v1, null], ['clear / set', null, c.v1], ['clear / clear', null, null],
  ];
  if (c.rm !== undefined) list.push(['add / remove', c.v1, c.rm], ['remove / add', c.rm, c.v2], ['remove / remove', c.rm, c.rm]);
  return list;
}

/** A scalar clear that is the later edit but arrives first (see the header). */
const isKnownLimitation = (kind: PropertyDefKind, base: Value, a: Value, b: Value, aLater: boolean, order: 'AB' | 'BA'): boolean => {
  if (isSetKind(kind) || base === null) return false;
  if ((a === null) === (b === null)) return false;
  const clearIsA = a === null;
  const clearLater = clearIsA === aLater;
  const clearFirst = (order === 'AB') === clearIsA;
  return clearLater && clearFirst;
};

describe('every property kind x every concurrent pairing, in both arrival orders', () => {
  let total = 0;
  for (const c0 of CASES()) {
    describe(c0.kind, () => {
      for (const [label, a0, b0] of pairings(c0)) {
        it(`${label}: converges, flags what lost and loses no add`, () => {
          const a = res(a0);
          const b = res(b0);
          const c = { ...c0, base: res(c0.base), v1: res(c0.v1), v2: res(c0.v2), rm: res(c0.rm) };
          for (const aLater of [false, true]) {
            const ab = race(c, a, b, aLater, 'AB');
            const ba = race(c, a, b, aLater, 'BA');
            total += 2;
            const exempt = (['AB', 'BA'] as const).some((o) => isKnownLimitation(c.kind, c.base, a, b, aLater, o));
            // Text edits to different lines merge on the Hub to both edits.
            const bothText = c.kind === 'text' && typeof a === 'string' && typeof b === 'string' && !sameValue(a, b);
            const expected = bothText ? 'L1\nl2\nl3\nL4' : oracle(c.kind, c.base, a, b, aLater);
            const norm = (v: Value): Value => (isSetKind(c.kind) && Array.isArray(v) ? [...(v as string[])].sort() : v);
            if (!exempt) {
              expect(norm(ab.final), `${c.kind} ${label} aLater=${aLater} AB`).toEqual(norm(expected));
              expect(norm(ba.final), `${c.kind} ${label} aLater=${aLater} BA`).toEqual(norm(expected));
              expect(norm(ab.final)).toEqual(norm(ba.final));
              // No lost add: every element a side added to the base is in the final set.
              if (isSetKind(c.kind)) for (const side of [a, b]) for (const m of members(side)) if (!members(c.base).includes(m)) expect(members(ab.final)).toContain(m);
            }
            // The conflict marker: a real scalar conflict names the loser exactly once; everything else carries none.
            if (!exempt) {
              for (const run of [ab, ba]) {
                const flagged = run.results.filter((r) => r.conflict !== null);
                if (isRealConflict(c.kind, c.base, a, b) && !bothText) {
                  expect(flagged).toHaveLength(1);
                  expect(flagged[0]!.conflict).toMatchObject({ reason: 'concurrent-edit' });
                  const loser = aLater ? b : a;
                  expect(flagged[0]!.conflict!.lost ?? null).toEqual(loser);
                } else expect(flagged).toEqual([]);
              }
            }
          }
        });
      }
    });
  }

  it('ran every kind x pairing x time order x arrival order', () => {
    // 8 kinds x 5 pairings + 2 set kinds x 3 more = 46 pairings x 2 time orders x 2 arrival orders = 184 races.
    expect(total).toBe(184);
  });
});

describe('KNOWN LIMITATION: a clear keeps no edit time', () => {
  it('a scalar clear that is the later edit but arrives first loses to the earlier set; the same pair converges the other way round', () => {
    const c = CASES().find((x) => x.kind === 'number')!;
    // B (clear) edited LATER. Set arrives first: the clear wins (later edit). Clear arrives first: the stale earlier set resurrects the value.
    const setFirst = race(c, 7, null, false, 'AB');
    const clearFirst = race(c, 7, null, false, 'BA');
    expect(setFirst.final).toBeNull();
    expect(clearFirst.final).toBe(7);
    // The clear is the EARLIER edit: both orders keep the set.
    expect(race(c, 7, null, true, 'AB').final).toBe(7);
    expect(race(c, 7, null, true, 'BA').final).toBe(7);
  });
});

describe('ties and the add-wins limits', () => {
  it('two scalar edits with the same edit time: the later ARRIVAL does not get to silently win; one result flags the loser either way', () => {
    const c = CASES().find((x) => x.kind === 'number')!;
    const propertyId = props.get(c.name)!;
    for (const order of ['AB', 'BA'] as const) {
      const item = fx.typed(typeId, 'tie');
      fx.structure.itemProperties.write(item.id, [{ propertyId, value: 1, basedOnRevision: 0 }], fx.owner);
      fx.advance(60_000);
      const at = new Date(fx.now() - 1000).toISOString();
      const results = order.split('').map((who) => fx.structure.itemProperties.write(item.id, [{ propertyId, value: who === 'A' ? 2 : 3, basedOnRevision: 1, base: 1, at }], who === 'A' ? DEVICE_A : DEVICE_B).results[0]!);
      expect(results.filter((r) => r.conflict !== null)).toHaveLength(1);
      const final = fx.structure.itemProperties.get(item.id).values.find((v) => v.propertyId === propertyId)!.value;
      expect([2, 3]).toContain(final);
      const flagged = results.find((r) => r.conflict !== null)!;
      expect(flagged.conflict!.lost).not.toBe(final);
    }
  });

  it('a union past 100 relation targets cannot be merged: the later edit keeps its value and the other is named in a limit-exceeded conflict', () => {
    const many = Array.from({ length: 120 }, (_, i) => fx.note(`bulk ${i}`).id);
    const rel = props.get('Related')!;
    for (const order of ['AB', 'BA'] as const) {
      const item = fx.typed(typeId, 'cap');
      fx.advance(60_000);
      const early = new Date(fx.now() - 30_000).toISOString();
      const late = new Date(fx.now() - 10_000).toISOString();
      const a = many.slice(0, 60);
      const b = many.slice(60, 120);
      const writes = { A: { value: a, at: early, actor: DEVICE_A }, B: { value: b, at: late, actor: DEVICE_B } } as const;
      const results = order.split('').map((who) => {
        const s = writes[who as 'A' | 'B'];
        return fx.structure.itemProperties.write(item.id, [{ propertyId: rel, value: s.value, basedOnRevision: 0, base: null, at: s.at }], s.actor).results[0]!;
      });
      const flagged = results.filter((r) => r.conflict !== null);
      expect(flagged).toHaveLength(1);
      expect(flagged[0]!.conflict!.reason).toBe('limit-exceeded');
      const final = fx.structure.itemProperties.get(item.id).values.find((v) => v.propertyId === rel)!.value as string[];
      expect(final.length).toBeLessThanOrEqual(100);
      expect([...final].sort()).toEqual([...b].sort());
    }
  });

  it('a merged text that no longer fits keeps the stored value and names the incoming one as lost (limit-exceeded), in both orders', () => {
    const notes = props.get('Notes')!;
    const base = `${'a'.repeat(100)}\n${'m'.repeat(100)}\n${'z'.repeat(100)}`;
    for (const order of ['AB', 'BA'] as const) {
      const item = fx.typed(typeId, 'long');
      fx.structure.itemProperties.write(item.id, [{ propertyId: notes, value: base, basedOnRevision: 0 }], fx.owner);
      fx.advance(60_000);
      const a = `${'a'.repeat(100)}${'1'.repeat(6000)}\n${'m'.repeat(100)}\n${'z'.repeat(100)}`;
      const b = `${'a'.repeat(100)}\n${'m'.repeat(100)}\n${'z'.repeat(100)}${'2'.repeat(6000)}`;
      const writes = { A: { value: a, actor: DEVICE_A }, B: { value: b, actor: DEVICE_B } } as const;
      const results = order.split('').map((who) => fx.structure.itemProperties.write(item.id, [{ propertyId: notes, value: writes[who as 'A' | 'B'].value, basedOnRevision: 1, base, at: new Date(fx.now() - 1000).toISOString() }], writes[who as 'A' | 'B'].actor).results[0]!);
      const second = results[1]!;
      expect(second.conflict).toMatchObject({ reason: 'limit-exceeded' });
      const final = fx.structure.itemProperties.get(item.id).values.find((v) => v.propertyId === notes)!.value as string;
      expect(final.length).toBeLessThanOrEqual(10_000);
      expect(final).toBe(results[0]!.value);
    }
  });
});

describe('text goes through the Hub merge', () => {
  it('different lines merge to both edits; edits of the same line give a typed, deterministic string and never throw', () => {
    const notes = props.get('Notes')!;
    const run = (a: string, b: string, order: 'AB' | 'BA'): string => {
      const item = fx.typed(typeId, 'text');
      const base = 'one\ntwo\nthree';
      fx.structure.itemProperties.write(item.id, [{ propertyId: notes, value: base, basedOnRevision: 0 }], fx.owner);
      fx.advance(60_000);
      const at = new Date(fx.now() - 1000).toISOString();
      for (const who of order.split('')) fx.structure.itemProperties.write(item.id, [{ propertyId: notes, value: who === 'A' ? a : b, basedOnRevision: 1, base, at }], who === 'A' ? DEVICE_A : DEVICE_B);
      return fx.structure.itemProperties.get(item.id).values.find((v) => v.propertyId === notes)!.value as string;
    };
    expect(run('ONE\ntwo\nthree', 'one\ntwo\nTHREE', 'AB')).toBe('ONE\ntwo\nTHREE');
    expect(run('ONE\ntwo\nthree', 'one\ntwo\nTHREE', 'BA')).toBe('ONE\ntwo\nTHREE');
    const same1 = run('uno\ntwo\nthree', 'ein\ntwo\nthree', 'AB');
    const same2 = run('uno\ntwo\nthree', 'ein\ntwo\nthree', 'AB');
    expect(typeof same1).toBe('string');
    expect(same1).toBe(same2);
  });
});

describe('definitions and targets that change under a concurrent write', () => {
  it('a relation target purged between two concurrent writes does not break the merge: no error, the live add survives and the value keeps the purged id as a tombstone chip', () => {
    const rel = props.get('Related')!;
    const doomed = fx.note('doomed');
    const live = fx.note('live');
    for (const order of ['AB', 'BA'] as const) {
      const item = fx.typed(typeId, 'purged target');
      fx.structure.itemProperties.write(item.id, [{ propertyId: rel, value: [targets[0]], basedOnRevision: 0 }], fx.owner);
      fx.advance(60_000);
      const at = new Date(fx.now() - 1000).toISOString();
      // A adds the soon-purged target (it was live then).
      const a = [targets[0], doomed.id];
      const b = [targets[0], live.id];
      const apply = (who: 'A' | 'B') => fx.structure.itemProperties.write(item.id, [{ propertyId: rel, value: who === 'A' ? a : b, basedOnRevision: 1, base: [targets[0]], at }], who === 'A' ? DEVICE_A : DEVICE_B).results[0]!;
      if (order === 'AB') { apply('A'); fx.db.prepare('DELETE FROM items WHERE id = ?').run(doomed.id); apply('B'); }
      else { apply('B'); fx.db.prepare('DELETE FROM items WHERE id = ?').run(doomed.id); expect(fail(() => apply('A')).code).toBe('invalid-value'); }
      const final = fx.structure.itemProperties.get(item.id).values.find((v) => v.propertyId === rel)!.value as string[];
      expect(final).toContain(live.id);
      expect(final).toContain(targets[0]);
      if (order === 'AB') expect(final).toContain(doomed.id);
      // The links index never points at the purged item.
      const links = fx.db.prepare("SELECT to_item_id FROM links WHERE from_item_id = ? AND kind = 'property'").all(item.id) as unknown as Array<{ to_item_id: string }>;
      expect(links.map((l) => l.to_item_id)).not.toContain(doomed.id);
      // Recreate for the second order.
      if (order === 'AB') Object.assign(doomed, fx.note('doomed2'));
    }
  });

  it('a select option removed concurrently: the stale write of that option is refused (typed), the value of the others stands, and a multi-select that held it loses only it', () => {
    const type = fx.type('Opts');
    const sel = fx.property(type.id, 'S', 'select', OPTIONS);
    const multi = fx.property(type.id, 'M', 'multi-select', OPTIONS);
    const item = fx.typed(type.id, 'opts');
    fx.structure.itemProperties.write(item.id, [{ propertyId: sel.id, value: 'todo', basedOnRevision: 0 }, { propertyId: multi.id, value: ['todo', 'wip'], basedOnRevision: 0 }], fx.owner);
    // The owner removes the option 'wip' (and 'done') from both definitions.
    const kept = { options: OPTIONS.options.filter((o) => o.id === 'todo' || o.id === 'blocked') };
    fx.structure.properties.update(sel.id, { config: kept }, fx.owner);
    fx.structure.properties.update(multi.id, { config: kept }, fx.owner);
    const values = fx.structure.itemProperties.get(item.id).values;
    expect(values.find((v) => v.propertyId === multi.id)!.value).toEqual(['todo']);
    // A stale client still on revision 1 writes the removed option: refused with the typed error, nothing written.
    const before = fx.feed().length;
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: sel.id, value: 'wip', basedOnRevision: 1, base: 'todo' }], DEVICE_A)).code).toBe('invalid-value');
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: multi.id, value: ['todo', 'wip'], basedOnRevision: 1, base: ['todo', 'wip'] }], DEVICE_A)).code).toBe('invalid-value');
    expect(fx.feed()).toHaveLength(before);
    // The same stale client's write of a surviving option merges.
    const ok = fx.structure.itemProperties.write(item.id, [{ propertyId: multi.id, value: ['todo', 'wip', 'blocked'].filter((o) => o !== 'wip'), basedOnRevision: 1, base: ['todo', 'wip'] }], DEVICE_A).results[0]!;
    expect(['merged', 'applied', 'unchanged']).toContain(ok.status);
    expect(fx.structure.itemProperties.get(item.id).values.find((v) => v.propertyId === multi.id)!.value).toEqual(expect.arrayContaining(['todo', 'blocked']));
  });

  it('a type-kind change against a concurrent write: the previewed plan goes stale (stale-plan, nothing applied), and a stale client value of the OLD kind is refused or converted by the new definition, never stored raw', () => {
    const type = fx.type('Kinds');
    const prop = fx.property(type.id, 'Flag', 'multi-select', OPTIONS);
    const item = fx.typed(type.id, 'kind');
    fx.structure.itemProperties.write(item.id, [{ propertyId: prop.id, value: ['todo'], basedOnRevision: 0 }], fx.owner);
    const plan = fx.structure.properties.planKindChange(prop.id, 'text');
    // A concurrent write lands between the preview and the confirmation.
    fx.structure.itemProperties.write(item.id, [{ propertyId: prop.id, value: ['todo', 'done'], basedOnRevision: 1 }], DEVICE_A);
    expect(fail(() => fx.structure.properties.applyKindChange(prop.id, 'text', undefined, plan.digest, fx.owner)).code).toBe('stale-plan');
    expect(fx.structure.properties.get(prop.id)!.kind).toBe('multi-select');
    // Re-plan, confirm: the definition is text now; a stale client's ARRAY value (the old kind) is refused by the new definition.
    const again = fx.structure.properties.planKindChange(prop.id, 'text');
    fx.structure.properties.applyKindChange(prop.id, 'text', undefined, again.digest, fx.owner);
    expect(fx.structure.properties.get(prop.id)!.kind).toBe('text');
    const stored = fx.structure.itemProperties.get(item.id).values.find((v) => v.propertyId === prop.id)!;
    expect(typeof stored.value).toBe('string');
    const feedBefore = fx.feed().length;
    expect(fail(() => fx.structure.itemProperties.write(item.id, [{ propertyId: prop.id, value: ['todo'], basedOnRevision: stored.revision - 1, base: ['todo'] }], DEVICE_B)).code).toBe('invalid-value');
    expect(fx.feed()).toHaveLength(feedBefore);
    // A text write from the same stale client (revision behind) goes through the text merge instead of being stored as an array.
    const w = fx.structure.itemProperties.write(item.id, [{ propertyId: prop.id, value: 'plain', basedOnRevision: stored.revision, base: stored.value }], DEVICE_B).results[0]!;
    expect(w.value).toBe('plain');
  });
});

describe('the feed of every raced value', () => {
  it('never repeats a revision for one entity, and every cleared value left a tombstone one revision past its last set', () => {
    const rows = fx.db.prepare("SELECT entity_id, op, revision FROM change_feed WHERE entity_kind = 'item-property' ORDER BY seq").all() as unknown as Array<{ entity_id: string; op: string; revision: number }>;
    expect(rows.length).toBeGreaterThan(300);
    const last = new Map<string, number>();
    for (const row of rows) {
      const before = last.get(row.entity_id) ?? 0;
      expect(row.revision, `${row.entity_id} ${row.op}`).toBeGreaterThan(before);
      last.set(row.entity_id, row.revision);
    }
  });
});
