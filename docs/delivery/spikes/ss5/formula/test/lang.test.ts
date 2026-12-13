import { describe, expect, it } from 'vitest';
import { Evaluator, MemorySource, compileSchema } from '../src/index.ts';
import type { PropDef, Value } from '../src/index.ts';

const NOW = Date.UTC(2026, 11, 13, 10, 30, 0);

function run(expr: string, values: Record<string, unknown> = {}, extra: PropDef[] = []): { ok: boolean; value?: Value; code?: string; ty?: string } {
  const c = compileSchema([{ id: 't', props: [
    { name: 's', kind: 'text' }, { name: 'n', kind: 'number' }, { name: 'd', kind: 'date' }, { name: 'c', kind: 'checkbox' },
    { name: 'tags', kind: 'multi-select' }, { name: 'nums', kind: 'multi-select' }, ...extra,
    { name: 'f', kind: 'formula', expr },
  ] }]);
  if (!c.ok) return { ok: false, code: c.errors.find((e) => e.prop === 'f')?.code ?? c.errors[0]!.code };
  const src = new MemorySource([{ id: 'i1', type: 't', v: values, r: {} }]);
  const r = new Evaluator(c.schema).evaluate(src, c.schema.get('t', 'f')!, 'i1', { now: NOW });
  return r.ok ? { ok: true, value: r.value } : { ok: false, code: r.error.code };
}

describe('language', () => {
  it('arithmetic, precedence, comparison, if, and/or/not', () => {
    expect(run('1 + 2 * 3 - 4 / 2').value).toBe(5);
    expect(run('(1 + 2) * 3 % 5').value).toBe(4);
    expect(run('-prop("n") + 1', { n: 3 }).value).toBe(-2);
    expect(run('if(prop("n") > 2 and not prop("c"), "big", "small")', { n: 3, c: false }).value).toBe('big');
    expect(run('1 < 2 or 1 / 0 > 1').value).toBe(true); // short-circuit: no div-zero
    expect(run('"a" < "b"').value).toBe(true);
  });
  it('functions', () => {
    expect(run('concat(prop("s"), "-", prop("n"))', { s: 'x', n: 2.5 }).value).toBe('x-2.5');
    expect(run('round(2.345, 2)').value).toBe(2.35);
    expect(run('length(prop("tags"))', { tags: ['a', 'b'] }).value).toBe(2);
    expect(run('contains(prop("tags"), "b")', { tags: ['a', 'b'] }).value).toBe(true);
    expect(run('contains("hello", "ell")').value).toBe(true);
    expect(run('sum(map([1, 2, 3], x => x * 2))').value).toBe(12);
    expect(run('join(filter(prop("tags"), t => t != "a"), ", ")', { tags: ['a', 'b', 'c'] }).value).toBe('b, c');
    expect(run('min(3, 1, 2) + max([4, 9, 2]) + count([1, 2])').value).toBe(12);
    expect(run('formatDate(dateAdd(prop("d"), 1, "months"), "YYYY-MM-DD HH:mm")', { d: '2026-01-31T10:00:00Z' }).value).toBe('2026-02-28 10:00');
    expect(run('dateBetween(today(), prop("d"), "days")', { d: '2026-12-01T00:00:00Z' }).value).toBe(12);
    expect(run('dateBetween(now(), prop("d"), "months")', { d: '2026-10-13T11:00:00Z' }).value).toBe(1);
    expect(run('formatDate(now(), "YYYY/MM/DD")').value).toBe('2026/12/13');
  });
  it('empty values: text is "", number and date are null and propagate', () => {
    expect(run('concat("a", prop("s"), "b")').value).toBe('ab');
    expect(run('prop("n") + 1').value).toBeNull();
    expect(run('if(prop("n") > 1, 1, 2)').value).toBe(2) ;
  });
  it('static type errors carry a position and are rejected at compile time', () => {
    const c = compileSchema([{ id: 't', props: [{ name: 'n', kind: 'number' }, { name: 'f', kind: 'formula', expr: '1 + "a"' }] }]);
    expect(c.ok).toBe(false);
    if (!c.ok) { expect(c.errors[0]!.code).toBe('type'); expect(c.errors[0]!.pos).toBe(2); }
    expect(run('foo(1)').code).toBe('unknown-fn');
    expect(run('prop("nope")').code).toBe('unknown-prop');
    expect(run('x').code).toBe('unknown-var');
    expect(run('map([1], x => x) + 1').code).toBe('type');
    expect(run('1 < 2 < 3').code).toBe('syntax');
    expect(run('dateAdd(now(), 1, prop("s"))').code).toBe('type');
    expect(run('if(true, 1, "a")').code).toBe('type');
    expect(run('[1, "a"]').code).toBe('type');
    expect(run('x => x').code).toBe('syntax');
  });
  it('runtime: div-zero, range, bad stored value are typed errors', () => {
    expect(run('1 / (prop("n") - prop("n"))', { n: 3 }).code).toBe('div-zero');
    expect(run('99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999').code).toBe('range');
    expect(run('prop("n")', { n: 'text' }).code).toBe('bad-value');
    expect(run('prop("d")', { d: 'not a date' }).code).toBe('bad-value');
  });
});
