// Static proof: the prototype source contains no eval, Function constructor, dynamic import, RegExp, regex-literal method, or global access.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const FORBIDDEN: Array<[string, RegExp]> = [
  ['eval', /\beval\b/],
  ['Function (constructor or type)', /\bFunction\b/],
  ['.constructor access', /\.constructor\b|\bconstructor\s*\[/],
  ['dynamic import()', /\bimport\s*\(/],
  ['require()', /\brequire\s*\(/],
  ['RegExp', /\bRegExp\b/],
  ['regex methods (match, matchAll, replace, replaceAll, search, test, exec)', /\.(match|matchAll|replace|replaceAll|search|test|exec)\s*\(/],
  ['regex literal assigned or passed', /[=(,:]\s*\/[^/*\s][^/\n]*\/[gimsuyd]*\s*[;,).]/],
  ['globalThis / window / self / global / process', /\b(globalThis|window|self|global|process)\b/],
  ['__proto__ / prototype access', /__proto__|\.prototype\b|Object\.setPrototypeOf|Reflect\./],
  ['setTimeout / setInterval / Worker / fetch / XMLHttpRequest', /\b(setTimeout|setInterval|Worker|fetch|XMLHttpRequest|WebAssembly)\b/],
  ['bracket access with a variable on a plain object is allowed only via Map; eval-like new Function string', /new\s+Function/],
];

const dir = new URL('../src/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
// The raw file text is scanned: comments and strings are not exempt, so the same patterns also work as a plain `grep -nE`.

describe('static: no code execution primitives in the prototype source', () => {
  it('the detector itself works (self-test on known-bad snippets)', () => {
    const bad = ['eval("1")', 'new Function("return 1")', 'await import("x")', 'new RegExp(a)', 'x.replace(/a/g, "b")', 'globalThis.x', 'a.constructor("x")', 'o.__proto__ = 1', 'const r = /a+/g;'];
    for (const b of bad) expect(FORBIDDEN.some(([, re]) => re.test(b)), b).toBe(true);
  });
  for (const f of files) {
    it(`src/${f}`, () => {
      const text = readFileSync(new URL(f, dir), 'utf8');
      for (const [what, re] of FORBIDDEN) expect(re.test(text), `${f}: ${what}`).toBe(false);
    });
  }
  it('lists the scanned files', () => {
    expect(files).toEqual(expect.arrayContaining(['compile.ts', 'interp.ts', 'parse.ts', 'types.ts']));
    console.log('SCANNED', files.join(','));
  });
});
