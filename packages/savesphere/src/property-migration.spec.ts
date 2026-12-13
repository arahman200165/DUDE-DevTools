import { describe, expect, it } from 'vitest';
import { PROPERTY_CHANGE_SAMPLES_MAX, planPropertyKindChange, splitOptionNames } from './property-migration.js';
import type { PropertyKindChangePlan, PropertyValueRow } from './property-migration.js';
import type { ItemPropertyValue, PropertyDefKind } from './structure.js';
import { defaultPropertyConfig } from './structure.js';

const rows = (...values: ItemPropertyValue[]): PropertyValueRow[] => values.map((value, i) => ({ itemId: `item-${i}`, value }));
const def = (kind: PropertyDefKind, config: Record<string, unknown> = {}, extra: { builtin?: boolean } = {}) => ({ kind, config: Object.keys(config).length === 0 ? defaultPropertyConfig(kind) : (config as never), ...extra });
const ok = (plan: PropertyKindChangePlan) => {
  if (!plan.ok) throw new Error(`plan refused: ${plan.code}`);
  return plan;
};
const values = (plan: PropertyKindChangePlan) => ok(plan).changes.map((c) => c.value);
const outcomes = (plan: PropertyKindChangePlan) => ok(plan).changes.map((c) => c.outcome);
const ID_A = '01890000-0000-7000-8000-00000000000a';
const ID_B = '01890000-0000-7000-8000-00000000000b';
const TYPES = { [ID_A]: 'builtin:task', [ID_B]: 'builtin:person' } as Record<string, string>;

describe('planPropertyKindChange (PD-244): the two-step migration plan', () => {
  it('refuses a built-in property, an unknown kind and a config that does not fit', () => {
    expect(planPropertyKindChange(def('text', {}, { builtin: true }), 'number', [])).toMatchObject({ ok: false, code: 'builtin-protected' });
    expect(planPropertyKindChange(def('text'), 'bogus' as never, [])).toMatchObject({ ok: false, code: 'invalid-kind' });
    expect(planPropertyKindChange(def('text'), 'select', [], { newConfig: { options: 'x' } })).toMatchObject({ ok: false, code: 'invalid-config' });
    // a built-in may still be planned for itself (a config change), because the kind does not change
    expect(planPropertyKindChange(def('text', {}, { builtin: true }), 'text', rows('a')).ok).toBe(true);
  });

  it('text to number: exact for numeric text, dropped otherwise, with counts and lossy-first samples', () => {
    const plan = ok(planPropertyKindChange(def('text'), 'number', rows('42', ' 3.5 ', 'abc', '', '1e3', '0x10'.replace('0x10', '-0'))));
    expect(plan.changes.map((c) => c.value)).toEqual([42, 3.5, null, null, 1000, 0]);
    expect(plan.preview).toMatchObject({ fromKind: 'text', toKind: 'number', total: 6, convertible: 4, lossy: 0, dropped: 2, config: {} });
    expect(plan.preview.samples[0]).toMatchObject({ itemId: 'item-2', to: null, outcome: 'dropped' });
    expect(plan.noop).toBe(false);
  });

  it('number and checkbox convert to text and to each other', () => {
    expect(values(planPropertyKindChange(def('number'), 'text', rows(1.5, 0)))).toEqual(['1.5', '0']);
    expect(values(planPropertyKindChange(def('checkbox'), 'text', rows(true, false)))).toEqual(['true', 'false']);
    expect(values(planPropertyKindChange(def('checkbox'), 'number', rows(true, false)))).toEqual([1, 0]);
    expect(values(planPropertyKindChange(def('number'), 'checkbox', rows(1, 0, 7)))).toEqual([true, false, null]);
    expect(values(planPropertyKindChange(def('text'), 'checkbox', rows('Yes', 'no', 'maybe', 'TRUE')))).toEqual([true, false, null, true]);
  });

  it('text to url and url to text', () => {
    expect(values(planPropertyKindChange(def('text'), 'url', rows('https://example.com', 'not a url', 'javascript:alert(1)')))).toEqual(['https://example.com', null, null]);
    expect(values(planPropertyKindChange(def('url'), 'text', rows('https://example.com')))).toEqual(['https://example.com']);
  });

  it('text to date keeps ISO dates only; a date-time to a date-only config is lossy', () => {
    expect(values(planPropertyKindChange(def('text'), 'date', rows('2026-12-13', '13 Dec', '2026-02-30')))).toEqual(['2026-12-13', null, null]);
    const toDate = planPropertyKindChange(def('date', { includeTime: true, timeZone: 'utc' }), 'date', rows('2026-12-13T10:00:00Z', '2026-12-14'), { newConfig: { includeTime: false, timeZone: 'utc' } });
    expect(values(toDate)).toEqual(['2026-12-13', '2026-12-14']);
    expect(outcomes(toDate)).toEqual(['lossy', 'converted']);
    expect(ok(toDate).preview).toMatchObject({ lossy: 1, convertible: 1 });
  });

  it('text to select creates the options from the distinct values; multi-select splits on commas', () => {
    const toSelect = ok(planPropertyKindChange(def('text'), 'select', rows('Done', 'done', 'Todo', ' ')));
    expect(toSelect.preview.config).toEqual({ options: [{ id: 'o1', name: 'Done', color: null }, { id: 'o2', name: 'Todo', color: null }] });
    expect(toSelect.changes.map((c) => c.value)).toEqual(['o1', 'o1', 'o2', null]);
    const toMulti = ok(planPropertyKindChange(def('text'), 'multi-select', rows('a, b', 'B,c', ',')));
    expect(toMulti.preview.config).toEqual({ options: [{ id: 'o1', name: 'a', color: null }, { id: 'o2', name: 'b', color: null }, { id: 'o3', name: 'c', color: null }] });
    expect(toMulti.changes.map((c) => c.value)).toEqual([['o1', 'o2'], ['o2', 'o3'], null]);
    expect(splitOptionNames(' a, ,A ,b,')).toEqual(['a', 'b']);
  });

  it('text to select onto the owner options: unmatched names are dropped, more than 100 distinct values are capped', () => {
    const owner = ok(planPropertyKindChange(def('text'), 'select', rows('To do', 'Nope'), { newConfig: { options: [{ id: 'todo', name: 'To do' }] } }));
    expect(owner.changes.map((c) => c.value)).toEqual(['todo', null]);
    const many = ok(planPropertyKindChange(def('text'), 'select', rows(...Array.from({ length: 130 }, (_, i) => `v${i}`))));
    expect((many.preview.config as { options: unknown[] }).options).toHaveLength(100);
    expect(many.preview.dropped).toBe(30);
    expect(many.preview.convertible).toBe(100);
  });

  it('select and multi-select to text use the option names; select to multi-select wraps; multi-select to select keeps the first (lossy)', () => {
    const options = { options: [{ id: 'a', name: 'Alpha', color: null }, { id: 'b', name: 'Beta', color: null }] };
    expect(values(planPropertyKindChange(def('select', options), 'text', rows('a', 'gone')))).toEqual(['Alpha', null]);
    expect(values(planPropertyKindChange(def('multi-select', options), 'text', rows(['a', 'b'], ['gone'])))).toEqual(['Alpha, Beta', null]);
    expect(values(planPropertyKindChange(def('select', options), 'multi-select', rows('a', 'gone')))).toEqual([['a'], null]);
    const down = planPropertyKindChange(def('multi-select', options), 'select', rows(['b'], ['a', 'b'], ['zzz']));
    expect(values(down)).toEqual(['b', 'a', null]);
    expect(outcomes(down)).toEqual(['converted', 'lossy', 'dropped']);
    expect(ok(down).preview.config).toEqual(options);
  });

  it('a same-kind config change: removed select options, relation target types, and unchanged config is a no-op', () => {
    const options = { options: [{ id: 'a', name: 'A', color: null }, { id: 'b', name: 'B', color: null }] };
    const shrink = planPropertyKindChange(def('multi-select', options), 'multi-select', rows(['a', 'b'], ['b'], ['a']), { newConfig: { options: [{ id: 'b', name: 'B' }] } });
    expect(values(shrink)).toEqual([['b'], ['b'], null]);
    expect(outcomes(shrink)).toEqual(['lossy', 'converted', 'dropped']);
    const retarget = planPropertyKindChange(def('relation'), 'relation', rows([ID_A, ID_B], [ID_B]), { newConfig: { targetTypeId: 'builtin:task' }, typeRowOfItem: (id) => TYPES[id] });
    expect(values(retarget)).toEqual([[ID_A], null]);
    const same = planPropertyKindChange(def('select', options), 'select', rows('a', 'b'));
    expect(ok(same).noop).toBe(true);
    expect(ok(planPropertyKindChange(def('number'), 'number', rows(1, 2))).noop).toBe(true);
    expect(ok(planPropertyKindChange(def('text'), 'number', rows('1'))).noop).toBe(false);
  });

  it('relation has no faithful form in another kind and nothing converts onto it', () => {
    expect(values(planPropertyKindChange(def('relation'), 'text', rows([ID_A])))).toEqual([null]);
    expect(values(planPropertyKindChange(def('text'), 'relation', rows('a')))).toEqual([null]);
    expect(values(planPropertyKindChange(def('multi-select', { options: [{ id: 'a', name: 'A' }] }), 'relation', rows(['a'])))).toEqual([null]);
  });

  it('a change to a computed kind drops every stored value; a change from one has nothing to convert', () => {
    const toFormula = ok(planPropertyKindChange(def('number'), 'formula', rows(1, 2, 3)));
    expect(toFormula.preview).toMatchObject({ total: 3, convertible: 0, lossy: 0, dropped: 3, config: { source: '' } });
    expect(toFormula.changes.every((c) => c.value === null && c.outcome === 'dropped')).toBe(true);
    const fromFormula = ok(planPropertyKindChange(def('formula'), 'number', rows(1)));
    expect(fromFormula.preview.total).toBe(0);
    expect(fromFormula.changes).toEqual([]);
  });

  it('samples are bounded and put the losses first', () => {
    const plan = ok(planPropertyKindChange(def('text'), 'number', rows(...Array.from({ length: 50 }, (_, i) => (i % 5 === 0 ? 'x' : String(i))))));
    expect(plan.preview.samples).toHaveLength(PROPERTY_CHANGE_SAMPLES_MAX);
    expect(plan.preview.samples.slice(0, 10).every((s) => s.outcome === 'dropped')).toBe(true);
    expect(plan.preview.dropped).toBe(10);
  });

  it('is pure: the input rows are not modified and the same input gives the same plan', () => {
    const input = rows('1', 'x');
    const copy = JSON.parse(JSON.stringify(input)) as PropertyValueRow[];
    const first = planPropertyKindChange(def('text'), 'number', input);
    expect(input).toEqual(copy);
    expect(planPropertyKindChange(def('text'), 'number', input)).toEqual(first);
  });
});
