import { describe, expect, it } from 'vitest';
import { ERROR_CODES, FUNCTION_NAMES, LIMITS, lex, parse, tyStr } from './index.js';
import { run } from './__fixtures__/memory-host.js';

const val = (expr: string, values: Record<string, unknown> = {}): unknown => {
  const r = run(expr, values);
  if (!r.ok) throw new Error(`${expr}: ${r.code} ${r.message}`);
  return r.value;
};
const code = (expr: string, values: Record<string, unknown> = {}): string => {
  const r = run(expr, values);
  return r.ok ? 'ok' : r.code;
};

describe('lexer', () => {
  it('tokenises numbers, text, identifiers and punctuators with positions', () => {
    const t = lex('a + 12.5 >= "x\\ny"');
    expect(t.map((x) => [x.k, x.v, x.pos, x.end])).toEqual([
      ['id', 'a', 0, 1], ['p', '+', 2, 3], ['num', '12.5', 4, 8], ['p', '>=', 9, 11], ['str', 'x\ny', 12, 18], ['eof', '', 18, 18],
    ]);
  });
  it('reads single-quoted text and every escape', () => {
    expect(lex(String.raw`'a\'b\\c\"d\t\r'`)[0].v).toBe('a\'b\\c"d\t\r');
  });
  it('rejects hostile characters with a position', () => {
    for (const [src, pos] of [['1 + `x`', 4], ['a;b', 1], ['a.b', 1], ['{}', 0], ['a & b', 2], ['"a\u0000"', 2], ['\u0000', 0]] as const) {
      expect(() => lex(src), src).toThrow();
      try { lex(src); } catch (e) { expect((e as { error: { code: string; pos: number } }).error).toMatchObject({ code: 'syntax', pos }); }
    }
  });
  it('limits numbers and formula length', () => {
    expect(code('9'.repeat(20))).toBe('ok');
    expect(code('9'.repeat(21))).toBe('syntax');
    expect(code('1.')).toBe('syntax');
    expect(code(' '.repeat(1000) + '1')).toBe('too-long');
    expect(code('1' + ' '.repeat(999))).toBe('ok');
  });
});

describe('parser', () => {
  it('builds a tree with precedence and left association', () => {
    expect(parse('1 + 2 * 3')).toMatchObject({ k: 'bin', op: '+', r: { k: 'bin', op: '*' } });
    expect(parse('1 - 2 - 3')).toMatchObject({ k: 'bin', op: '-', l: { k: 'bin', op: '-' } });
    expect(parse('a or b and c')).toMatchObject({ k: 'bin', op: 'or', r: { k: 'bin', op: 'and' } });
    expect(parse('not a and b')).toMatchObject({ k: 'bin', op: 'and', l: { k: 'un', op: 'not' } });
    expect(parse('-1 + 2')).toMatchObject({ k: 'bin', op: '+', l: { k: 'un', op: '-' } });
  });
  it('rejects chained comparisons, reserved words, stray lambdas and trailing tokens', () => {
    for (const bad of ['1 < 2 < 3', 'and', 'true(1)', '1 2', '(1', '[1,', 'f(', 'x => x', '1 + (x => x)', 'map([1], and => 1)', '']) {
      expect(code(bad), bad).toBe('syntax');
    }
  });
  it('depth counts syntactic nesting, not a left-associative chain', () => {
    const rep = (s: string, n: number): string => s.repeat(n);
    expect(code(rep('(', 32) + '1' + rep(')', 32))).toBe('ok');
    expect(code(rep('(', 33) + '1' + rep(')', 33))).toBe('depth');
    expect(code(rep('-', 33) + '1')).toBe('depth');
    expect(code(rep('not ', 33) + 'true')).toBe('depth');
    expect(code(rep('[', 33) + rep(']', 33))).toBe('depth');
    expect(code(rep('if(true,', 31) + '1' + rep(',1)', 31))).toBe('ok');
    expect(code(rep('if(true,', 33) + '1' + rep(',1)', 33))).toBe('depth');
    expect(code(Array.from({ length: 499 }, () => '1').join('+'))).toBe('ok');
    expect(LIMITS.maxDepth).toBe(32);
  });
});

describe('static type-check', () => {
  it('rejects with a position and a message', () => {
    const r = run('1 + "a"');
    expect(r).toMatchObject({ ok: false, code: 'type', pos: 2 });
    expect(run('foo(1)')).toMatchObject({ code: 'unknown-fn', pos: 0 });
    expect(run('prop("nope")')).toMatchObject({ code: 'unknown-prop', pos: 5 });
    expect(run('x')).toMatchObject({ code: 'unknown-var' });
    expect(run('round(1, 2, 3)')).toMatchObject({ code: 'type', pos: 0 });
  });
  it('checks operator and function argument types', () => {
    for (const bad of [
      'map([1], x => x) + 1', 'dateAdd(now(), 1, prop("s"))', 'dateAdd(now(), 1, "fortnights")', 'if(true, 1, "a")', 'if(1, 1, 2)', '[1, "a"]',
      '"a" < 1', 'true < false', '[1] == [1]', 'not 1', '-"a"', 'concat(true)', 'concat(now())', 'contains(1, 2)', 'contains(prop("tags"), 1)',
      'length(1)', 'round("a")', 'round(1, "a")', 'sum(prop("tags"))', 'min("a")', 'min(1, "a")', 'count(1)', 'join([1], ",")', 'join(prop("tags"), 1)',
      'formatDate(1, "YYYY")', 'formatDate(now(), 1)', 'dateBetween(1, now(), "days")', 'now(1)', 'unique(1)', 'unique([[1]])',
      'map(1, x => x)', 'map([1], 1)', 'filter([1], x => x)', 'map([], x => x)', '[]', 'concat(x => x)', 'prop(1)', 'prop(prop("s"))', 'prop("s", "n")',
    ]) {
      expect(code(bad), bad).toMatch(/^(type|unknown-fn|unknown-var|syntax)$/);
    }
  });
  it('lists the fixed function table', () => {
    for (const f of ['concat', 'contains', 'length', 'round', 'dateAdd', 'dateBetween', 'now', 'today', 'formatDate', 'sum', 'min', 'max', 'count', 'join', 'map', 'filter', 'unique', 'if', 'prop']) {
      expect(FUNCTION_NAMES).toContain(f);
    }
    expect(tyStr({ t: 'list', of: { t: 'date' } })).toBe('list<date>');
    expect(ERROR_CODES).toContain('fanout');
  });
});

describe('interpreter: operators and functions', () => {
  it('arithmetic, precedence, comparison, if, and/or/not, short-circuit', () => {
    expect(val('1 + 2 * 3 - 4 / 2')).toBe(5);
    expect(val('(1 + 2) * 3 % 5')).toBe(4);
    expect(val('-prop("n") + 1', { n: 3 })).toBe(-2);
    expect(val('if(prop("n") > 2 and not prop("c"), "big", "small")', { n: 3, c: false })).toBe('big');
    expect(val('1 < 2 or 1 / 0 > 1')).toBe(true);
    expect(val('1 > 2 and 1 / 0 > 1')).toBe(false);
    expect(val('"a" < "b"')).toBe(true);
    expect(val('"B" < "a"')).toBe(true); // UTF-16 code-unit order
    expect(val('true == true and "a" != "b" and 1 <= 1 and 2 >= 1')).toBe(true);
    expect(val('-0')).toBe(0);
    expect(Object.is(val('0 * -1'), 0)).toBe(true);
  });
  it('concat, contains, length', () => {
    expect(val('concat(prop("s"), "-", prop("n"))', { s: 'x', n: 2.5 })).toBe('x-2.5');
    expect(val('concat("a", prop("n"), "b")')).toBe('ab');
    expect(val('contains("hello", "ell")')).toBe(true);
    expect(val('contains("hello", "")')).toBe(true);
    expect(val('contains(prop("tags"), "b")', { tags: ['a', 'b'] })).toBe(true);
    expect(val('contains(prop("tags"), "z")', { tags: ['a', 'b'] })).toBe(false);
    expect(val('length("héllo")')).toBe(5);
    expect(val('length(prop("tags"))', { tags: ['a', 'b'] })).toBe(2);
    expect(val('length(formatDate(prop("d"), "YYYY"))')).toBe(0);
  });
  it('round, min, max, sum, count, unique, join, map, filter', () => {
    expect(val('round(2.345, 2)')).toBe(2.35);
    expect(val('round(-2.5)')).toBe(-2);
    expect(val('round(1234.5678, 0)')).toBe(1235);
    expect(code('round(1, 16)')).toBe('range');
    expect(code('round(1, 0 - 1)')).toBe('range');
    expect(code('round(1, 1.5)')).toBe('range');
    expect(val('sum(map([1, 2, 3], x => x * 2))')).toBe(12);
    expect(val('min(3, 1, 2) + max([4, 9, 2]) + count([1, 2])')).toBe(12);
    expect(val('min(prop("n"), 5)', { n: null })).toBe(5);
    expect(val('max([])'.replace('[]', '[1]'))).toBe(1);
    expect(val('unique(["a", "b", "a"])')).toEqual(['a', 'b']);
    expect(val('unique(map([1, 2, 1, 3, 2], x => x))')).toEqual([1, 2, 3]);
    expect(val('join(filter(prop("tags"), t => t != "a"), ", ")', { tags: ['a', 'b', 'c'] })).toBe('b, c');
    expect(val('count(filter([1, 2, 3, 4], x => x % 2 == 0))')).toBe(2);
    expect(val('sum(map([1,2,3], x => sum(map([10,20], x => x))))')).toBe(90); // shadowing
    expect(val('sum(map([1], constructor => constructor + 1))')).toBe(2);
  });
  it('dates: dateAdd, dateBetween, formatDate, now, today', () => {
    expect(val('formatDate(dateAdd(prop("d"), 1, "months"), "YYYY-MM-DD HH:mm")', { d: '2026-01-31T10:00:00Z' })).toBe('2026-02-28 10:00');
    expect(val('formatDate(dateAdd(prop("d"), 1, "years"), "YYYY-MM-DD")', { d: '2024-02-29' })).toBe('2025-02-28');
    expect(val('formatDate(dateAdd(prop("d"), 2, "weeks"), "YYYY-MM-DD")', { d: '2026-01-01' })).toBe('2026-01-15');
    expect(val('formatDate(dateAdd(prop("d"), 90, "minutes"), "HH:mm:ss")', { d: '2026-01-01T00:00:00Z' })).toBe('01:30:00');
    expect(val('dateBetween(today(), prop("d"), "days")', { d: '2026-12-01T00:00:00Z' })).toBe(12);
    expect(val('dateBetween(now(), prop("d"), "months")', { d: '2026-10-13T11:00:00Z' })).toBe(1);
    expect(val('dateBetween(now(), prop("d"), "years")', { d: '2024-12-13T00:00:00Z' })).toBe(2);
    expect(val('dateBetween(prop("d"), now(), "days")', { d: '2026-12-01' })).toBe(-12);
    expect(val('formatDate(now(), "YYYY/MM/DD")')).toBe('2026/12/13');
    expect(val('today() == dateAdd(today(), 0, "days")')).toBe(true);
    expect(code('dateAdd(now(), 1000001, "days")')).toBe('range');
    expect(code('dateAdd(now(), 1.5, "days")')).toBe('range');
    expect(code('dateAdd(now(), 1000000, "years")')).toBe('range');
  });
  it('reads stored dates only in strict ISO form', () => {
    expect(val('formatDate(prop("d"), "YYYY-MM-DD HH:mm:ss")', { d: '2026-03-04T05:06:07.123+01:00' })).toBe('2026-03-04 04:06:07');
    expect(val('formatDate(prop("d"), "YYYY-MM-DD")', { d: Date.UTC(2020, 0, 2) })).toBe('2020-01-02');
    for (const bad of ['March 4 2026', '2026-13-01', '2026-02-30', '2026-01-01T24:00', '2026-1-1', '2026-01-01T10:00:00+0100', '2026-01-01 10:00', '2026-01-01Z', '', '2026-01-01T10:00:00.Z']) {
      expect(code('prop("d")', { d: bad }), bad).toBe('bad-value');
    }
    expect(code('prop("d")', { d: 9e15 })).toBe('bad-value');
    expect(code('prop("d")', { d: Number.NaN })).toBe('bad-value');
  });
  it('time-zone hook shifts today() and formatDate only', async () => {
    const { MemoryHost } = await import('./__fixtures__/memory-host.js');
    const h = new MemoryHost();
    h.offset = 9 * 60;
    expect(run('formatDate(now(), "YYYY-MM-DD HH:mm")', {}, [], h)).toMatchObject({ ok: true, value: '2026-12-13 19:30' });
    const h2 = new MemoryHost();
    h2.offset = -11 * 60;
    expect(run('formatDate(today(), "YYYY-MM-DD HH:mm")', {}, [], h2)).toMatchObject({ ok: true, value: '2026-12-12 00:00' });
    const h3 = new MemoryHost();
    h3.offset = 99999;
    expect(run('formatDate(now(), "YYYY")', {}, [], h3)).toMatchObject({ ok: false, code: 'range' });
  });
});

describe('null semantics', () => {
  it('text, checkbox and list read as empty; number and date as null', () => {
    expect(val('concat("a", prop("s"), "b")')).toBe('ab');
    expect(val('prop("c")')).toBe(false);
    expect(val('length(prop("tags"))')).toBe(0);
    expect(val('prop("n")')).toBeNull();
    expect(val('prop("d")')).toBeNull();
    expect(val('prop("sel")')).toBe('');
  });
  it('null propagates through arithmetic, comparison and the date functions', () => {
    expect(val('prop("n") + 1')).toBeNull();
    expect(val('-prop("n")')).toBeNull();
    expect(val('prop("n") / 0')).toBeNull();
    expect(val('prop("n") > 1')).toBeNull();
    expect(val('prop("n") == prop("n")')).toBeNull();
    expect(val('round(prop("n"), 2)')).toBeNull();
    expect(val('dateAdd(prop("d"), 1, "days")')).toBeNull();
    expect(val('dateBetween(prop("d"), now(), "days")')).toBeNull();
    expect(val('formatDate(prop("d"), "YYYY")')).toBeNull();
    expect(val('sum([1, prop("n"), 2])')).toBe(3);
    expect(val('max([prop("n"), 2, prop("n")])')).toBe(2);
    expect(val('max([prop("n")])')).toBeNull();
  });
  it('a null condition counts as false in if, and, or, not and filter', () => {
    expect(val('if(prop("n") > 1, "a", "b")')).toBe('b');
    expect(val('prop("n") > 1 and true')).toBe(false);
    expect(val('prop("n") > 1 or true')).toBe(true);
    expect(val('prop("n") > 1 or false')).toBe(false);
    expect(val('not (prop("n") > 1)')).toBe(true);
    expect(val('count(filter([1, 2, 3], x => prop("n") > x))')).toBe(0);
  });
  it('a null text inside a function counts as empty text', () => {
    expect(val('join([formatDate(prop("d"), "YYYY"), "x"], "-")')).toBe('-x');
    expect(val('contains("abc", formatDate(prop("d"), "YYYY"))')).toBe(true);
    expect(val('concat(formatDate(prop("d"), "YYYY"), "z")')).toBe('z');
  });
});

describe('limits', () => {
  it('runtime errors are typed', () => {
    expect(code('1 / (prop("n") - prop("n"))', { n: 3 })).toBe('div-zero');
    expect(code('5 % (prop("n") - prop("n"))', { n: 3 })).toBe('div-zero');
    expect(code(Array.from({ length: 16 }, () => '99999999999999999999').join(' * '))).toBe('range');
    expect(code('prop("n")', { n: 'text' })).toBe('bad-value');
    expect(code('prop("n")', { n: Infinity })).toBe('bad-value');
    expect(code('prop("s")', { s: 5 })).toBe('bad-value');
    expect(code('prop("c")', { c: 'yes' })).toBe('bad-value');
    expect(code('prop("tags")', { tags: 'a' })).toBe('bad-value');
    expect(code('prop("tags")', { tags: [1] })).toBe('bad-value');
  });
  it('10,000 steps per evaluation, a typed error not a hang', () => {
    const tags = Array.from({ length: 1000 }, (_, i) => `t${i}`);
    expect(code('count(map(prop("tags"), a => count(map(prop("tags"), b => 1))))', { tags })).toBe('steps');
    expect(code('count(map(prop("tags"), a => 1))', { tags })).toBe('ok');
    expect(code('count(map(prop("tags"), a => count(map(prop("tags"), b => count(map(prop("tags"), c => 1))))))', { tags })).toBe('steps');
    const long = Array.from({ length: 200_000 }, (_, i) => String(i));
    expect(code('length(prop("tags"))', { tags: long })).toBe('ok');
    for (const f of ['contains(prop("tags"), "zz")', 'unique(prop("tags"))', 'join(prop("tags"), "")', 'count(map(prop("tags"), t => 1))']) expect(code(f, { tags: long }), f).toMatch(/steps/);
    expect(code('sum(map(prop("tags"), t => 1))', { tags: long })).toBe('steps');
    expect(code('max(map(prop("tags"), t => 1))', { tags: long })).toBe('steps');
  });
  it('64 KiB result, measured in UTF-8 bytes', () => {
    const big = 'x'.repeat(10_000);
    const six = Array.from({ length: 6 }, () => 'prop("s")').join(',');
    expect(code(`concat(${six})`, { s: big })).toBe('ok');
    expect(code(`concat(${six}, prop("s"))`, { s: big })).toBe('size');
    expect(code(`concat(${Array.from({ length: 4 }, () => 'prop("s")').join(',')})`, { s: '\u{1F600}'.repeat(9000) })).toBe('size');
    expect(code('prop("tags")', { tags: Array.from({ length: 700 }, () => 'y'.repeat(100)) })).toBe('size');
  });
  it('1 Mi characters of intermediate text', () => {
    const tags = Array.from({ length: 1000 }, () => 'y'.repeat(100));
    // 1,000 joins of 100 KB would be 100 MB of text: stopped long before.
    const r = run('count(map(prop("tags"), t => length(join(prop("tags"), ""))))', { tags });
    expect(r).toMatchObject({ ok: false });
    expect(['size', 'steps']).toContain((r as { code: string }).code);
    expect(code('length(concat(join(prop("tags"), "-"), "x"))', { tags: tags.slice(0, 500) })).toBe('ok');
    expect(code('join(map(prop("tags"), t => join(prop("tags"), "-")), ",")', { tags })).toBe('size');
  });
  it('nested evaluation is bounded deterministically (a typed error, never a stack overflow)', () => {
    const chain = Array.from({ length: 100 }, () => '1').join('+');
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, kind: 'formula' as const, expr: i === 0 ? chain : `prop("p${i - 1}")+${chain}` }));
    expect(run('prop("p7")', {}, mk(8))).toMatchObject({ ok: true, value: 800 });
    expect(run('prop("p39")', {}, mk(40))).toMatchObject({ ok: false, code: 'depth' });
  });
});
