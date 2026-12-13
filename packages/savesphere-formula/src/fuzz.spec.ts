// The no-code-execution fuzz suite (PD-245, Milestone 1008). A seeded generator of hostile and random inputs; every case must end in a value or a
// typed error (never a throw, never an 'internal' error, never a hang) and Object.prototype and the other built-in prototypes must be untouched.
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, LIMITS, compileFormula, compileSchema, evaluateProperty } from './index.js';
import type { PropertyDef } from './index.js';
import { MemoryHost } from './__fixtures__/memory-host.js';
import type { ItemRec } from './__fixtures__/memory-host.js';

// ---- the seeded generator (mulberry32) ----------------------------------------------------------------------------------------------------
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const int = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));

// ---- prototype snapshots ------------------------------------------------------------------------------------------------------------------
const PROTOS: Array<[string, object]> = [['Object', Object.prototype], ['Array', Array.prototype], ['Function', Function.prototype], ['String', String.prototype], ['Number', Number.prototype], ['Map', Map.prototype], ['Set', Set.prototype]];
const snapshot = (): string => PROTOS.map(([n, p]) => `${n}:${Reflect.ownKeys(p).map(String).sort().join(',')}:${Object.isExtensible(p)}`).join('|');
const BASELINE = snapshot();

// ---- the schema and the hostile stored data -----------------------------------------------------------------------------------------------
const BASE: PropertyDef[] = [
  { id: 's', name: 'S', kind: 'text' }, { id: 'n', name: 'N', kind: 'number' }, { id: 'd', name: 'D', kind: 'date' }, { id: 'c', name: 'C', kind: 'checkbox' },
  { id: 'tags', name: 'Tags', kind: 'multi-select' }, { id: 'rel', name: 'Rel', kind: 'relation', targetType: 't' },
  { id: '__proto__', name: 'p1', kind: 'text' }, { id: 'constructor', name: 'p2', kind: 'number' }, { id: 'prototype', name: 'p3', kind: 'text' },
  { id: 'toString', name: 'p4', kind: 'text' }, { id: 'hasOwnProperty', name: 'p5', kind: 'checkbox' },
  { id: 'cnt', name: 'Cnt', kind: 'rollup', relation: 'rel', target: 'n', fn: 'count' },
  { id: 'tot', name: 'Tot', kind: 'rollup', relation: 'rel', target: 'n', fn: 'sum' },
];
const compiled = compileSchema([{ id: 't', props: BASE }]);
if (!compiled.ok) throw new Error('fuzz schema');
const schema = compiled.schema;
const hostile = JSON.parse('{"__proto__":"pwn","constructor":7,"prototype":"x","toString":"y","hasOwnProperty":true,"s":"hello","n":3,"d":"2026-01-01T00:00:00Z","c":false,"tags":["a","b"]}') as Record<string, unknown>;
const ITEM: ItemRec = { id: 'i1', v: hostile, r: { rel: ['i1', 'ghost'] } };
const host = new MemoryHost([ITEM]);

const stats = { cases: 0, ok: 0, typed: 0, byCode: {} as Record<string, number>, slowest: 0 };
const CODES = new Set<string>(ERROR_CODES);

type Out = { ok: true } | { ok: false; code: string; message: string };

/** One fuzz case: compile and evaluate; asserts the invariants and returns the outcome. */
function fuzz(label: string, source: string, h: MemoryHost = host, maxMs = 1000): Out {
  const t0 = performance.now();
  let out: Out;
  try {
    const c = compileFormula(schema, 't', source);
    if (!c.ok) out = { ok: false, code: c.error.code, message: c.error.message };
    else {
      const r = evaluateProperty(h, c.property, 'i1');
      out = r.ok ? { ok: true } : { ok: false, code: r.error.code, message: r.error.message };
    }
  } catch (e) {
    throw new Error(`THROWN for ${label}: ${String(e)}`);
  }
  const ms = performance.now() - t0;
  stats.cases++;
  if (ms > stats.slowest) stats.slowest = ms;
  if (out.ok) stats.ok++;
  else {
    stats.typed++;
    stats.byCode[out.code] = (stats.byCode[out.code] ?? 0) + 1;
    if (!CODES.has(out.code) || out.code === 'internal') throw new Error(`UNTYPED/INTERNAL ${out.code} for ${label}: ${out.message}`);
  }
  if (ms > maxMs) throw new Error(`SLOW (${ms.toFixed(0)} ms) for ${label}`);
  return out;
}
const must = (label: string, source: string, want: string, h?: MemoryHost): void => {
  const o = fuzz(label, source, h);
  expect(o.ok ? 'ok' : o.code, `${label}: ${o.ok ? '' : o.message}`).toBe(want);
};

describe('hostile identifiers and syntax never execute anything', () => {
  const HOSTILE = [
    'constructor', 'constructor("x")', '__proto__', '__proto__.x', 'prototype', 'prototype()', 'globalThis', 'globalThis.process', 'process', 'process.env', 'require("fs")',
    'import("x")', 'import x', 'eval("1")', 'Function("return 1")()', 'new Function("return 1")', 'this', 'window', 'self', 'global', 'x.constructor', 'prop("s").length',
    'prop("s")[0]', 'prop(constructor)', 'prop("constructor")("x")', '"a".constructor', 'hasOwnProperty("a")', 'valueOf', 'toString()', '[].constructor', '(1)(2)', 'map', 'filter(1,2)',
    'prop', 'now', 'if', 'and', 'or(true,false)', '`x`', '`${1}`', '`${process.exit()}`', '${1}', '1 + `x`', '"\\u0041"', "'\\x41'", '() => 1', '(x) => x', 'x => x', 'async x => x',
    'await 1', 'new Date()', 'Date.now()', 'Math.max(1)', 'JSON.stringify(1)', 'Object.keys({})', '[].map.call', 'a.b.c.d', 'a?.b', 'a ?? b', 'a ** b', 'typeof 1', 'void 0', 'delete a',
    'x = 1', 'x += 1', 'x++', 'for(;;){}', 'while(true){}', 'function(){}', 'class A{}', '{}', '{a:1}', '[1,2,3].map(x=>x)', 'a ? b : c', '<script>alert(1)</script>', '"; DROP TABLE x; --',
    '\\u0061', '1;2', '1,2', 'a\nb', '/* c */ 1', '// c\n1', '#!/usr/bin/env node', 'prop("__proto__")', 'prop("constructor")', 'prop("prototype")', 'prop("toString")',
    'prop("hasOwnProperty")', 'prop("valueOf")', 'prop("isPrototypeOf")', 'prop("__defineGetter__")', 'map([1], constructor => constructor)', 'map([1], __proto__ => __proto__)',
    'map([1], x => x.constructor)', 'sum(map([1], x => constructor))', 'join(["a"], constructor)', 'concat(constructor)', 'formatDate(now(), "__proto__")', 'formatDate(now(), constructor)',
    'contains("a", __proto__)', 'if(constructor, 1, 2)', 'prop("s").prop("s")', 'prop("s")("s")', 'prop("s")`s`',
  ];
  it('every hostile source is a typed error or a harmless value, and nothing is polluted', () => {
    for (const src of HOSTILE) fuzz(src, src);
    expect(snapshot()).toBe(BASELINE);
    expect(({} as Record<string, unknown>).pwn).toBeUndefined();
    expect(({} as Record<string, unknown>).n).toBeUndefined();
    expect((globalThis as Record<string, unknown>).pwn).toBeUndefined();
  });
  it('names that are Object.prototype members are plain keys: they read the stored value or are unknown', () => {
    expect(fuzz('p', 'prop("__proto__")').ok).toBe(true);
    const read = (src: string): unknown => {
      const c = compileFormula(schema, 't', src);
      if (!c.ok) return c.error.code;
      const r = evaluateProperty(host, c.property, 'i1');
      return r.ok ? r.value : r.error.code;
    };
    expect(read('prop("__proto__")')).toBe('pwn');
    expect(read('prop("constructor") + 1')).toBe(8);
    expect(read('prop("hasOwnProperty")')).toBe(true);
    expect(read('concat(prop("toString"), prop("prototype"))')).toBe('yx');
    expect(read('prop("valueOf")')).toBe('unknown-prop');
    expect(read('prop("isPrototypeOf")')).toBe('unknown-prop');
    expect(read('prop("__lookupGetter__")')).toBe('unknown-prop');
  });
  it('a stored value under a name that is not in the schema is never read, and the prototype chain is not consulted', () => {
    const item: ItemRec = { id: 'i1', v: JSON.parse('{"__proto__":{"n":99},"s":"a"}') as Record<string, unknown>, r: {} };
    const h = new MemoryHost([item]);
    const c = compileFormula(schema, 't', 'prop("n")');
    if (!c.ok) throw new Error('compile');
    expect(evaluateProperty(h, c.property, 'i1')).toMatchObject({ ok: true, value: null });
  });
  it('lambda parameters named like built-ins are ordinary local names', () => {
    must('constructor param', 'sum(map([1], constructor => constructor + 1))', 'ok');
    must('__proto__ param', 'sum(map([1], __proto__ => __proto__ + 1))', 'ok');
    must('recursion is impossible', 'map([1], f => f(f))', 'unknown-fn');
    must('combinator', 'map([1], f => map([1], g => f(g)))', 'unknown-fn');
  });
});

describe('structural and size attacks', () => {
  const rep = (s: string, n: number): string => s.repeat(n);
  it('deep nesting ends in a depth error, never a stack overflow', () => {
    must('1000 open parens', rep('(', 1000), 'depth');
    must('499 parens', rep('(', 499) + '1' + rep(')', 499), 'depth');
    must('100000 parens', rep('(', 100_000), 'too-long');
    must('nested lists', rep('[', 200) + rep(']', 200), 'depth');
    must('unary minus x 500', rep('-', 500) + '1', 'depth');
    must('not x 200', rep('not ', 200) + 'true', 'depth');
    must('nested maps', rep('map([1], x => ', 40) + '1' + rep(')', 40), 'depth');
    must('nested ifs', rep('if(true,', 40) + '1' + rep(',1)', 40), 'depth');
    must('499-term chain', Array.from({ length: 499 }, () => '1').join('+'), 'ok');
  });
  it('10 MB inputs: as a formula, as a text literal, as a stored value, as a list', () => {
    const ten = 'x'.repeat(10_000_000);
    must('10 MB formula', ten, 'too-long');
    must('10 MB text literal', `"${ten}"`, 'too-long');
    must('10 MB of digits', '9'.repeat(10_000_000), 'too-long');
    const big = new MemoryHost([{ id: 'i1', v: { s: ten, tags: Array.from({ length: 300_000 }, (_, i) => String(i)), d: 'D'.repeat(1_000_000), n: 1 }, r: {} }]);
    must('length of a 10 MB value is cheap', 'length(prop("s"))', 'ok', big);
    must('a 10 MB result is refused', 'prop("s")', 'size', big);
    must('concat of a 10 MB value', 'concat(prop("s"), prop("s"))', 'size', big);
    must('contains over 10 MB is charged', 'contains(prop("s"), "y")', 'steps', big);
    must('a 300,000-element list is stepped out', 'count(map(prop("tags"), t => 1))', 'steps', big);
    must('join over 300,000', 'join(prop("tags"), ",")', 'steps', big);
    must('a stored date of 1 MB', 'prop("d")', 'bad-value', big);
    must('a huge list returned', 'prop("tags")', 'size', big);
    expect(snapshot()).toBe(BASELINE);
  });
  it('numeric edge cases are values or typed errors', () => {
    for (const src of ['0/0', '1/0', '1 % 0', '0.1 + 0.2', '9007199254740993', '0.0000001 * 0.0000001', '-0', '0 * -1', '99999999999999999999 * 99999999999999999999', '1e999', '1e5', '0x10', '1_000', '.5', '5.',
      '1 / 3', 'round(1/3, 15)', 'round(1, 16)', 'round(0 - 1, 2)', 'round(123456789.123456789, 15)', '2 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999 * 99999999999999999999',
      'dateAdd(now(), 1000000, "years")', 'dateAdd(now(), 0 - 1000000, "years")', 'dateAdd(now(), 1000000, "weeks")', 'formatDate(dateAdd(now(), 999999, "years"), "YYYY")', 'dateBetween(now(), now(), "months")',
      'min()', 'max([])', 'sum([])', 'count([])', 'length([])', 'join([], ",")', 'unique([])', '[] == []', 'prop("n") / 0', 'prop("n") % 0']) fuzz(src, src);
    must('div by zero', '1 / 0', 'div-zero');
    must('overflow', Array.from({ length: 16 }, () => '99999999999999999999').join(' * '), 'range');
    must('date overflow', 'dateAdd(now(), 1000000, "years")', 'range');
  });
  it('unicode, confusables, control characters', () => {
    must('raw NUL', '1 + \u0000 1', 'syntax');
    must('NUL in text', '"a\u0000b"', 'syntax');
    must('newline in text', '"a\nb"', 'syntax');
    must('escaped NUL is no escape', '"a\\0b"', 'syntax');
    must('emoji', '"\u{1F600}\u{1F468}‍\u{1F469}"', 'ok');
    must('lone surrogate', '"\ud800"', 'ok');
    must('RTL override', '"‮abc"', 'ok');
    must('U+2028 in text', '" "', 'ok');
    must('BOM first', '﻿1', 'syntax');
    must('unicode identifier', 'é(1)', 'syntax');
    must('fullwidth digits', '１２', 'syntax');
    must('non-breaking space', '1 + 1', 'syntax');
    must('Cyrillic confusable for sum', 'sуm([1])', 'syntax');
    must('Cyrillic confusable property id', 'prop("ѕ")', 'unknown-prop');
    must('Greek question mark', '1;', 'syntax');
    must('fullwidth parens', '（1）', 'syntax');
    must('math alphanumerics', '\u{1D5BC}\u{1D5C8}\u{1D5C7}\u{1D5BC}\u{1D5BA}\u{1D5CD}(1)', 'syntax');
    must('zero-width space', '1​+1', 'syntax');
    must('combining marks', '"é́́"', 'ok');
    must('emoji format', 'formatDate(prop("d"), "\u{1F600}YYYY\u{1F600}")', 'ok');
    must('1,000 emoji are 2,000 units', `"${'\u{1F600}'.repeat(500)}"`, 'too-long');
  });
  it('lambdas cannot be abused for work, and hostile lists end at the step budget quickly', () => {
    const tags1000 = new MemoryHost([{ id: 'i1', v: { ...hostile, tags: Array.from({ length: 1000 }, (_, i) => `t${i}`) }, r: {} }]);
    const t0 = performance.now();
    must('1000^3', 'count(map(prop("tags"), a => count(map(prop("tags"), b => count(map(prop("tags"), c => 1))))))', 'steps', tags1000);
    must('quadratic contains', 'count(filter(prop("tags"), a => contains(prop("tags"), a)))', 'steps', tags1000);
    must('quadratic text', 'join(map(prop("tags"), t => join(prop("tags"), "-")), ",")', 'steps', tags1000);
    expect(performance.now() - t0).toBeLessThan(2000);
    const rel = new MemoryHost([{ id: 'i1', v: hostile, r: { rel: Array.from({ length: 1_000_000 }, (_, i) => `x${i}`) } }]);
    const t1 = performance.now();
    must('rollup over 1,000,000 related items', 'prop("cnt") + prop("tot")', 'fanout', rel);
    expect(performance.now() - t1).toBeLessThan(100);
  });
});

describe('random inputs: no throw, no internal error, no pollution', () => {
  const ALPHABET = ['(', ')', '[', ']', ',', '+', '-', '*', '/', '%', '<', '>', '=', '==', '!=', '<=', '=>', ' ', '"', "'", '\\', '1', '0', '9.5', '.', 'x', 'if', 'and', 'or', 'not', 'true',
    'prop("s")', 'prop("n")', 'prop("tags")', 'prop("d")', 'prop("c")', 'prop("rel")', 'prop("cnt")', 'map', 'filter', 'concat', 'sum', 'length', 'dateAdd', '"days"', 'today()', 'now()', 'join', 'unique',
    'contains', 'round', 'min', 'max', 'count', 'formatDate', 'dateBetween', '__proto__', 'constructor', 'prototype', 'globalThis', 'process', 'require', 'import', 'eval', '\u0000', '\u{1F600}', '`', '{',
    '}', ';', '!', '&&', '||', '?', ':', '$', '#', '@', '^', '~', '|', '\n', '${', '/*', '*/'];
  it('token soup', () => {
    const r = rng(1008);
    for (let i = 0; i < 12_000; i++) {
      const toks: string[] = [];
      for (let k = int(r, 0, 60); k > 0; k--) toks.push(pick(r, ALPHABET));
      fuzz(`soup#${i}`, toks.join(toks.length % 3 === 0 ? ' ' : ''));
    }
  });
  it('arbitrary unicode strings', () => {
    const r = rng(1009);
    for (let i = 0; i < 4_000; i++) {
      const n = int(r, 0, i % 10 === 0 ? 1200 : 80);
      let s = '';
      for (let k = 0; k < n; k++) {
        const roll = r();
        s += roll < 0.5 ? String.fromCharCode(int(r, 32, 126)) : roll < 0.8 ? String.fromCharCode(int(r, 0, 0xffff)) : String.fromCodePoint(int(r, 0x10000, 0x10ffff));
      }
      fuzz(`unicode#${i}`, s);
    }
  });
  it('mutated valid formulas (delete, duplicate, insert or replace a piece)', () => {
    const seeds = [
      'if(prop("n") > 2 and not prop("c"), concat(prop("s"), "-", prop("n")), "x")',
      'sum(map(filter(prop("tags"), t => length(t) > 0), t => length(t) * 2))',
      'formatDate(dateAdd(prop("d"), 3, "days"), "YYYY-MM-DD")',
      'round(dateBetween(today(), prop("d"), "days") / 7, 1)',
      'join(map(unique(prop("tags")), t => concat("#", t)), ", ")',
      'prop("cnt") + prop("tot") * 2',
    ];
    const r = rng(1010);
    for (let i = 0; i < 8_000; i++) {
      const seed = pick(r, seeds);
      const at = int(r, 0, seed.length - 1);
      const ch = pick(r, ALPHABET);
      const kind = int(r, 0, 3);
      const src = kind === 0 ? seed.slice(0, at) + seed.slice(at + 1) : kind === 1 ? seed.slice(0, at) + seed[at] + seed.slice(at) : kind === 2 ? seed.slice(0, at) + ch + seed.slice(at) : seed.slice(0, at) + ch + seed.slice(at + 1);
      fuzz(`mutant#${i}`, src);
    }
  });
  it('well-typed generated formulas are deterministic and only fail with the expected codes', () => {
    const r = rng(1011);
    const num = (d: number): string => {
      if (d <= 0) return pick(r, ['1', '2.5', '(0 - 3)', 'prop("n")', 'length(prop("tags"))', 'prop("cnt")', 'dateBetween(now(), prop("d"), "days")']);
      switch (int(r, 0, 5)) {
        case 0: return `(${num(d - 1)} ${pick(r, ['+', '-', '*', '/', '%'])} ${num(d - 1)})`;
        case 1: return `round(${num(d - 1)}, ${int(r, 0, 4)})`;
        case 2: return `if(${bool(d - 1)}, ${num(d - 1)}, ${num(d - 1)})`;
        case 3: return `sum(map(prop("tags"), t => length(t) + ${num(d - 1)}))`;
        case 4: return `max(${num(d - 1)}, ${num(d - 1)}, ${num(d - 1)})`;
        default: return `-${num(d - 1)}`;
      }
    };
    const bool = (d: number): string => {
      if (d <= 0) return pick(r, ['true', 'false', 'prop("c")']);
      switch (int(r, 0, 3)) {
        case 0: return `(${num(d - 1)} ${pick(r, ['<', '<=', '>', '>=', '==', '!='])} ${num(d - 1)})`;
        case 1: return `(${bool(d - 1)} ${pick(r, ['and', 'or'])} ${bool(d - 1)})`;
        case 2: return `not ${bool(d - 1)}`;
        default: return `contains(prop("tags"), ${pick(r, ['"a"', '"zz"'])})`;
      }
    };
    for (let i = 0; i < 4_000; i++) {
      const src = num(int(r, 0, 4));
      const run = (): string => {
        const c = compileFormula(schema, 't', src);
        if (!c.ok) return JSON.stringify(c.error);
        const e = evaluateProperty(host, c.property, 'i1');
        return JSON.stringify(e.ok ? { v: e.value, s: e.steps } : { e: e.error, s: e.steps });
      };
      const a = run();
      expect(run(), src).toBe(a);
      fuzz(`typed#${i}`, src);
      const o = JSON.parse(a) as { e?: { code: string }; code?: string };
      const code = o.e?.code ?? o.code;
      if (code !== undefined) expect(['depth', 'div-zero', 'range', 'too-long', 'steps', 'type'], src).toContain(code);
    }
  });
});

describe('invariants after the whole run', () => {
  it('ran at least 20,000 cases, none thrown and none internal; no prototype was touched', () => {
    console.log('FUZZ', JSON.stringify(stats));
    expect(stats.cases).toBeGreaterThanOrEqual(25_000);
    expect(stats.byCode.internal ?? 0).toBe(0);
    expect(snapshot()).toBe(BASELINE);
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(LIMITS.maxSteps).toBe(10_000);
  });
});
