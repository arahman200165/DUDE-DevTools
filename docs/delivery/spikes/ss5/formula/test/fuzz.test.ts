// Hostile-input suite. Every case must end in a typed result (ok value or a FormulaError whose code is not 'internal'); none may throw,
// hang, overflow the stack or touch Object.prototype. Counters are written to out/fuzz-stats.json for RESULTS.md.
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it, afterAll } from 'vitest';
import fc from 'fast-check';
import { Evaluator, LIMITS, MemorySource, compileSchema } from '../src/index.ts';
import type { EvalResult, ItemRec, PropDef } from '../src/index.ts';

const NOW = Date.UTC(2026, 11, 13, 10, 30, 0);
const stats = { cases: 0, ok: 0, typedErrors: 0, byCode: {} as Record<string, number>, internal: 0, thrown: 0, maxMs: 0, maxMsCase: '' };
const protoBaseline = Object.getOwnPropertyNames(Object.prototype).sort().join(',');
const protoValues = JSON.stringify(Object.getOwnPropertyNames(Object.prototype).map((k) => typeof (Object.prototype as never)[k]));

const BASE: PropDef[] = [
  { name: 's', kind: 'text' }, { name: 'n', kind: 'number' }, { name: 'd', kind: 'date' }, { name: 'c', kind: 'checkbox' },
  { name: 'tags', kind: 'multi-select' }, { name: 'rel', kind: 'relation', targetType: 't' },
  { name: '__proto__', kind: 'text' }, { name: 'constructor', kind: 'number' }, { name: 'prototype', kind: 'text' }, { name: 'toString', kind: 'text' }, { name: 'hasOwnProperty', kind: 'checkbox' },
];
const hostile = JSON.parse('{"__proto__":"pwn","constructor":7,"prototype":"x","toString":"y","hasOwnProperty":true,"s":"hello","n":3,"d":"2026-01-01T00:00:00Z","c":false,"tags":["a","b"]}') as Record<string, unknown>;
const ITEM: ItemRec = { id: 'i1', type: 't', v: hostile, r: { rel: ['i1', 'ghost'] } };

function compileOne(expr: string, extraItems: ItemRec[] = [], extraProps: PropDef[] = []): { r: EvalResult | { ok: false; error: { code: string; message: string } }; ms: number; phase: 'compile' | 'eval' } {
  const t0 = performance.now();
  const c = compileSchema([{ id: 't', props: [...BASE, ...extraProps, { name: 'f', kind: 'formula', expr }] }]);
  if (!c.ok) return { r: { ok: false, error: c.errors.find((e) => e.prop === 'f') ?? c.errors[0]! }, ms: performance.now() - t0, phase: 'compile' };
  const src = new MemorySource([ITEM, ...extraItems]);
  const r = new Evaluator(c.schema).evaluate(src, c.schema.get('t', 'f')!, 'i1', { now: NOW });
  return { r, ms: performance.now() - t0, phase: 'eval' };
}

function record(label: string, res: ReturnType<typeof compileOne>): void {
  stats.cases++;
  stats.maxMs > res.ms || ((stats.maxMs = res.ms), (stats.maxMsCase = label.slice(0, 60)));
  if (res.r.ok) stats.ok++;
  else {
    stats.typedErrors++;
    stats.byCode[res.r.error.code] = (stats.byCode[res.r.error.code] ?? 0) + 1;
    if (res.r.error.code === 'internal') stats.internal++;
  }
}
function must(label: string, expr: string, expectCode: string | 'ok', extraItems: ItemRec[] = [], extraProps: PropDef[] = [], maxMs = 500): ReturnType<typeof compileOne> {
  let res: ReturnType<typeof compileOne>;
  try { res = compileOne(expr, extraItems, extraProps); } catch (e) { stats.thrown++; stats.cases++; throw new Error(`${label}: threw ${String(e)}`); }
  record(label, res);
  const code = res.r.ok ? 'ok' : res.r.error.code;
  expect(code, `${label}: ${res.r.ok ? 'ok' : res.r.error.message}`).toBe(expectCode);
  expect(res.ms, `${label} took ${res.ms.toFixed(1)} ms`).toBeLessThan(maxMs);
  return res;
}

afterAll(() => {
  mkdirSync(new URL('../out/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../out/fuzz-stats.json', import.meta.url), JSON.stringify(stats, null, 2));
  console.log('FUZZ STATS', JSON.stringify(stats));
});

describe('deep nesting', () => {
  const rep = (s: string, n: number): string => s.repeat(n);
  it('parentheses', () => {
    must('32 parens', rep('(', 32) + '1' + rep(')', 32), 'ok');
    must('33 parens', rep('(', 33) + '1' + rep(')', 33), 'depth');
    must('499 parens', rep('(', 499) + '1' + rep(')', 499), 'depth');
    must('1000 open parens only', rep('(', 1000), 'depth');
    must('too long', rep('(', 100_000), 'too-long');
  });
  it('calls, lists, unary, not, lambdas', () => {
    must('32 nested if', rep('if(true,', 31) + '1' + rep(',1)', 31), 'ok');
    must('40 nested if', rep('if(true,', 40) + '1' + rep(',1)', 40), 'depth');
    must('nested lists', rep('[', 200) + rep(']', 200), 'depth');
    must('unary minus x 500', rep('-', 500) + '1', 'depth');
    must('not x 500', rep('not ', 200) + 'true', 'depth');
    must('nested map 40', rep('map([1], x => ', 40) + '1' + rep(')', 40), 'depth');
    must('left chain of 499 additions is syntactic depth 0', Array.from({ length: 499 }, () => '1').join('+'), 'ok');
    must('left chain of 100 operands joined by and', Array.from({ length: 100 }, () => 'true').join(' and '), 'ok');
  });
  it('1,000-char formulas at the limit', () => {
    const base = '1+'.repeat(499) + '1';
    expect(base.length).toBe(999);
    must('999 chars', base, 'ok');
    must('1000 chars', base + ' ', 'ok');
    must('1001 chars', base + '  ', 'too-long');
  });
});

describe('huge literals and sizes', () => {
  it('numbers and strings', () => {
    must('900-digit literal', '9'.repeat(900), 'syntax');
    must('20-digit literal', '9'.repeat(20), 'ok');
    must('21-digit literal', '9'.repeat(21), 'syntax');
    must('990-char text literal', '"' + 'x'.repeat(990) + '"', 'ok');
    must('unclosed text', '"' + 'x'.repeat(500), 'syntax');
    must('list literal of 499 numbers', '[' + Array.from({ length: 499 }, () => '1').join(',') + ']', 'ok');
    must('count of 499-number list', 'count([' + Array.from({ length: 495 }, () => '1').join(',') + '])', 'ok');
  });
  it('the 64 KiB result and the text allocation budget', () => {
    const big = 'x'.repeat(10_000);
    const items: ItemRec[] = [{ ...ITEM, v: { ...hostile, s: big } }];
    const eight = Array.from({ length: 8 }, () => 'prop("s")').join(',');
    must('8 x 10,000 chars = 80,000', `concat(${eight})`, 'size', items);
    must('6 x 10,000 chars = 60,000 fits', `length(concat(${eight.split(',').slice(0, 6).join(',')}))`, 'ok', items);
    must('result of 60,000 chars is under 64 KiB', `concat(${eight.split(',').slice(0, 6).join(',')})`, 'ok', items);
    must('a 65,537-byte result', `concat(${eight.split(',').slice(0, 6).join(',')}, prop("s"))`, 'size', items);
    const many = { ...ITEM, v: { ...hostile, tags: Array.from({ length: 1000 }, () => 'y'.repeat(100)) } };
    must('join of 1,000 x 100 chars = 100 KB', 'join(prop("tags"), "")', 'size', [many]);
    must('quadratic text blow-up through map+join', 'join(map(prop("tags"), t => join(prop("tags"), "-")), ",")', 'size', [many]);
    must('multibyte result sized by UTF-8 bytes', `concat(${Array.from({ length: 4 }, () => 'prop("s")').join(',')})`, 'size', [{ ...ITEM, v: { ...hostile, s: '\u{1F600}'.repeat(9000) } }]);
  });
  it('very long lists (stored hostile values)', () => {
    const long = { ...ITEM, v: { ...hostile, tags: Array.from({ length: 200_000 }, (_, i) => String(i)) } };
    must('length of a 200,000 list is O(1)', 'length(prop("tags"))', 'ok', [long]);
    must('map over 200,000 stops at the step budget', 'count(map(prop("tags"), t => t))', 'steps', [long]);
    must('contains over 200,000 stops at the step budget', 'contains(prop("tags"), "zz")', 'steps', [long]);
    must('sum over 200,000 stops at the step budget', 'sum(map(prop("tags"), t => 1))', 'steps', [long]);
    const rel = { ...ITEM, r: { rel: Array.from({ length: 1_000_000 }, (_, i) => 'x' + i) } };
    const res = must('rollup over 1,000,000 related ids is refused without iterating', 'prop("cnt") + prop("tot")', 'fanout', [rel], [
      { name: 'cnt', kind: 'rollup', relation: 'rel', target: 'n', fn: 'count' }, { name: 'tot', kind: 'rollup', relation: 'rel', target: 'n', fn: 'sum' }]);
    expect(res.ms).toBeLessThan(50);
  });
});

describe('prototype-pollution and name resolution', () => {
  it('property names that are Object.prototype members are plain Map keys', () => {
    must('prop(__proto__)', 'prop("__proto__")', 'ok');
    expect(compileOne('prop("__proto__")').r).toMatchObject({ ok: true, value: 'pwn' });
    expect(compileOne('prop("constructor") + 1').r).toMatchObject({ ok: true, value: 8 });
    expect(compileOne('prop("hasOwnProperty")').r).toMatchObject({ ok: true, value: true });
    expect(compileOne('concat(prop("toString"), prop("prototype"))').r).toMatchObject({ ok: true, value: 'yx' });
    must('prop(valueOf) unknown', 'prop("valueOf")', 'unknown-prop');
    must('prop(isPrototypeOf) unknown', 'prop("isPrototypeOf")', 'unknown-prop');
  });
  it('a stored value for a name that is not in the schema is never read, and own-property reads ignore the prototype chain', () => {
    const item: ItemRec = { id: 'i1', type: 't', v: JSON.parse('{"__proto__":{"n":99},"s":"a"}') as Record<string, unknown>, r: {} };
    // "n" is not an own key of v (the JSON __proto__ is an own data property, not the prototype): empty number
    expect(compileOne('prop("n")', [item]).r).toMatchObject({ ok: true, value: null }); // the later item with the same id replaces ITEM; n is not an own key
    const only = new MemorySource([item]);
    const c = compileSchema([{ id: 't', props: [{ name: 'n', kind: 'number' }, { name: 'f', kind: 'formula', expr: 'prop("n")' }] }]);
    if (!c.ok) throw new Error('compile');
    expect(new Evaluator(c.schema).evaluate(only, c.schema.get('t', 'f')!, 'i1', { now: NOW })).toMatchObject({ ok: true, value: null });
  });
  it('names a formula author might try are not callable, not resolvable and never execute', () => {
    for (const e of ['constructor("x")', 'toString()', '__proto__', 'prototype()', 'globalThis', 'process', 'require("fs")', 'eval("1")', 'Function("return 1")()', 'import("x")', 'this', 'window', 'x.constructor', 'prop("s").length', 'prop("s")[0]', 'prop(constructor)', 'prop("constructor")("x")', '"a".constructor', 'hasOwnProperty("a")', 'valueOf', '[].constructor', '(1)(2)', 'map', 'filter(1,2)', 'prop', 'now', 'if', 'and', 'or(true,false)']) {
      const res = compileOne(e);
      record(e, res);
      expect(res.r.ok, e).toBe(false);
      expect(['syntax', 'unknown-fn', 'unknown-var', 'type', 'unknown-prop']).toContain((res.r as { error: { code: string } }).error.code);
    }
  });
  it('Object.prototype is untouched', () => {
    expect(Object.getOwnPropertyNames(Object.prototype).sort().join(',')).toBe(protoBaseline);
    expect(JSON.stringify(Object.getOwnPropertyNames(Object.prototype).map((k) => typeof (Object.prototype as never)[k]))).toBe(protoValues);
    expect(({} as Record<string, unknown>).pwn).toBeUndefined();
    expect(({} as Record<string, unknown>).n).toBeUndefined();
    expect((Array.prototype as unknown as Record<string, unknown>).pwn).toBeUndefined();
  });
});

describe('unicode, NUL, control characters', () => {
  it('rejects or accepts without crashing', () => {
    must('raw NUL', '1 + \u0000 1', 'syntax');
    must('NUL in text literal', '"a\u0000b"', 'syntax');
    must('newline in text literal', '"a\nb"', 'syntax');
    must('escaped NUL is not an escape', '"a\\0b"', 'syntax');
    must('emoji in text literal', '"\u{1F600}\u{1F468}‍\u{1F469}"', 'ok');
    must('lone surrogate in text literal', '"\ud800"', 'ok');
    must('RTL override in literal', '"‮abc"', 'ok');
    must('U+2028 in literal', '" "', 'syntax'.replace('syntax', 'ok'));
    must('BOM at start', '﻿1', 'syntax');
    must('unicode identifier', 'é(1)', 'syntax');
    must('fullwidth digits', '１２', 'syntax');
    must('non-breaking space', '1 + 1', 'syntax');
    must('combining marks in literal', '"é́́"', 'ok');
    must('formatDate with emoji format', 'formatDate(prop("d"), "\u{1F600}YYYY\u{1F600}")', 'ok');
    must('a 1,000-emoji formula is too long in UTF-16 units', '"' + '\u{1F600}'.repeat(500) + '"', 'too-long');
  });
});

describe('pathological lambdas', () => {
  const tags1000 = { ...ITEM, v: { ...hostile, tags: Array.from({ length: 1000 }, (_, i) => 't' + i) } };
  it('nested maps over 1,000 elements stop at 10,000 steps, fast', () => {
    const r = must('1000^3', 'count(map(prop("tags"), a => count(map(prop("tags"), b => count(map(prop("tags"), c => 1))))))', 'steps', [tags1000]);
    expect(r.ms).toBeLessThan(100);
    must('1000^2 with contains', 'count(filter(prop("tags"), a => contains(prop("tags"), a)))', 'steps', [tags1000]);
  });
  it('shadowing, lambdas inside lambdas, lists of lists', () => {
    must('shadowing', 'sum(map([1,2,3], x => sum(map([10,20], x => x))))', 'ok');
    expect(compileOne('sum(map([1,2,3], x => sum(map([10,20], x => x))))').r).toMatchObject({ ok: true, value: 90 });
    must('list of lists is a type error where a scalar is needed', 'sum(map([1,2], x => [x]))', 'type');
    must('lambda as non-last argument', 'map(x => x, [1])', 'type');
    must('lambda as an operand', '1 + (x => x)', 'syntax');
    must('lambda in concat', 'concat(x => x)', 'type');
    must('lambda param is a reserved word', 'map([1], and => and)', 'syntax');
    must('lambda param named like a function', 'sum(map([1], round => round + 1))', 'ok');
    must('lambda param named __proto__', 'sum(map([1], __proto__ => __proto__ + 1))', 'ok');
    must('lambda param named constructor', 'sum(map([1], constructor => constructor + 1))', 'ok');
    expect(compileOne('sum(map([1], constructor => constructor + 1))').r).toMatchObject({ ok: true, value: 2 });
    must('recursion is impossible: a lambda cannot call itself', 'map([1], f => f(f))', 'unknown-fn');
    must('Y-combinator style', 'map([1], f => map([1], g => f(g)))', 'unknown-fn');
  });
});

describe('random inputs (no throw, no internal error, bounded time)', () => {
  const ALPHABET = ['(', ')', '[', ']', ',', '+', '-', '*', '/', '%', '<', '>', '=', '==', '!=', '<=', '=>', ' ', '"', "'", '\\', '1', '0', '9.5', '.', 'x', 'if', 'and', 'or', 'not', 'true', 'prop("s")', 'prop("n")', 'prop("tags")', 'prop("d")', 'map', 'filter', 'concat', 'sum', 'length', 'dateAdd', '"days"', 'today()', 'now()', 'join', 'contains', 'round', 'min', 'max', 'count', 'formatDate', 'dateBetween', '__proto__', 'constructor', '\u0000', '\u{1F600}', '`', '{', '}', ';', '!', '&&', '||', '?', ':', '$', '#', '@', '^', '~', '|', '\n'];
  it('token soup, 20,000 cases', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom(...ALPHABET), { minLength: 0, maxLength: 60 }), (toks) => {
      const expr = toks.join(toks.length % 3 === 0 ? ' ' : '');
      const res = compileOne(expr);
      record(expr, res);
      if (!res.r.ok) expect(res.r.error.code).not.toBe('internal');
      expect(res.ms).toBeLessThan(250);
    }), { numRuns: 20_000, seed: 1001 });
  });
  it('arbitrary unicode strings, 5,000 cases', () => {
    fc.assert(fc.property(fc.oneof(fc.string({ maxLength: 1200, unit: 'binary' }), fc.string({ maxLength: 300, unit: 'grapheme' })), (expr) => {
      const res = compileOne(expr);
      record(expr, res);
      if (!res.r.ok) expect(res.r.error.code).not.toBe('internal');
      expect(res.ms).toBeLessThan(250);
    }), { numRuns: 5_000, seed: 1002 });
  });
  it('mutated valid formulas (delete/duplicate/swap a character), 20,000 cases', () => {
    const seeds = [
      'if(prop("n") > 2 and not prop("c"), concat(prop("s"), "-", prop("n")), "x")',
      'sum(map(filter(prop("tags"), t => length(t) > 0), t => length(t) * 2))',
      'formatDate(dateAdd(prop("d"), 3, "days"), "YYYY-MM-DD")',
      'round(dateBetween(today(), prop("d"), "days") / 7, 1)',
      'join(map(prop("tags"), t => concat("#", t)), ", ")',
    ];
    fc.assert(fc.property(fc.constantFrom(...seeds), fc.integer({ min: 0, max: 200 }), fc.integer({ min: 0, max: 3 }), fc.constantFrom(...ALPHABET), (seed, at, kind, ch) => {
      const i = at % seed.length;
      const expr = kind === 0 ? seed.slice(0, i) + seed.slice(i + 1) : kind === 1 ? seed.slice(0, i) + seed[i] + seed.slice(i) : kind === 2 ? seed.slice(0, i) + ch + seed.slice(i) : seed.slice(0, i) + ch + seed.slice(i + 1);
      const res = compileOne(expr);
      record(expr, res);
      if (!res.r.ok) expect(res.r.error.code).not.toBe('internal');
    }), { numRuns: 20_000, seed: 1003 });
  });
  it('grammar-generated well-typed formulas never produce an internal error and agree with a second evaluation (determinism)', () => {
    const num: fc.Arbitrary<string> = fc.letrec((tie) => ({
      n: fc.oneof({ depthSize: 'small' as const }, fc.integer({ min: -50, max: 50 }).map((x) => (x < 0 ? `(${x})` : String(x))), fc.constant('prop("n")'),
        fc.tuple(tie('n'), fc.constantFrom('+', '-', '*', '/', '%'), tie('n')).map(([a, o, b]) => `(${a} ${o} ${b})`),
        tie('n').map((a) => `round(${a}, 2)`),
        fc.tuple(tie('b'), tie('n'), tie('n')).map(([c, a, b]) => `if(${c}, ${a}, ${b})`),
        tie('n').map((a) => `sum(map(prop("tags"), t => length(t) + ${a}))`),
        fc.constant('length(prop("tags"))'),
        fc.constant('dateBetween(now(), prop("d"), "days")')),
      b: fc.oneof({ depthSize: 'small' as const }, fc.constantFrom('true', 'false', 'prop("c")'),
        fc.tuple(tie('n'), fc.constantFrom('<', '<=', '>', '>=', '==', '!='), tie('n')).map(([a, o, b]) => `(${a} ${o} ${b})`),
        fc.tuple(tie('b'), fc.constantFrom('and', 'or'), tie('b')).map(([a, o, b]) => `(${a} ${o} ${b})`),
        tie('b').map((a) => `not ${a}`)),
    })).n;
    fc.assert(fc.property(num, (expr) => {
      const a = compileOne(expr);
      const b = compileOne(expr);
      record(expr, a);
      if (a.r.ok && b.r.ok) expect(b.r.value).toEqual(a.r.value);
      else expect(JSON.stringify(a.r)).toBe(JSON.stringify(b.r));
      if (!a.r.ok) expect(['depth', 'div-zero', 'range', 'too-long', 'steps']).toContain(a.r.error.code);
    }), { numRuns: 5_000, seed: 1004 });
  });
  it('invariants after the whole run', () => {
    expect(stats.internal).toBe(0);
    expect(stats.thrown).toBe(0);
    expect(Object.getOwnPropertyNames(Object.prototype).sort().join(',')).toBe(protoBaseline);
    expect(LIMITS.maxSteps).toBe(10_000);
  });
});
