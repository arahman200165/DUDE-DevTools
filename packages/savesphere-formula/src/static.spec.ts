// Static proof that the package source holds no code-execution primitive: no eval, Function constructor, dynamic import, RegExp, regex
// literal method, host-global access or prototype access. The raw text of every non-test source file is scanned (comments and strings
// are not exempt), so the same patterns also work as a plain `grep -nE`. Uses node:fs in this test only.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const FORBIDDEN: Array<[string, RegExp]> = [
  ['eval', /\beval\b/],
  ['Function constructor or type', /\bFunction\b/],
  ['.constructor access', /\.constructor\b|\bconstructor\s*\[/],
  ['dynamic import()', /\bimport\s*\(/],
  ['require()', /\brequire\s*\(/],
  ['RegExp', /\bRegExp\b/],
  ['regex methods', /\.(match|matchAll|replace|replaceAll|search|test|exec)\s*\(/],
  ['regex literal assigned or passed', /[=(,:]\s*\/[^/*\s][^/\n]*\/[gimsuyd]*\s*[;,).]/],
  ['globalThis / window / self / global / process', /\b(globalThis|window|self|global|process)\b/],
  ['__proto__ / prototype access', /__proto__|\.prototype\b|Object\.setPrototypeOf|Reflect\./],
  ['timers, workers, network, wasm', /\b(setTimeout|setInterval|queueMicrotask|Worker|fetch|XMLHttpRequest|WebAssembly)\b/],
  ['Node built-ins', /from\s+['"]node:|require\(['"]node:|\bBuffer\b|__dirname|__filename/],
  ['Math.random and wall-clock reads', /Math\.random|Date\.now|new Date\(\)|performance\./],
];

const dir = new URL('./', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));

describe('static: no code-execution primitives in the package source', () => {
  it('the detector itself works (self-test on known-bad snippets)', () => {
    const bad = ['eval("1")', 'new Function("return 1")', 'Function("x")', 'await import("x")', 'new RegExp(a)', 'x.replace(/a/g, "b")', 'globalThis.x', 'a.constructor("x")', 'o.__proto__ = 1', 'const r = /a+/g;',
      'process.exit()', 'Date.now()', 'Math.random()'];
    for (const b of bad) expect(FORBIDDEN.some(([, re]) => re.test(b)), b).toBe(true);
  });
  for (const f of files) {
    it(`src/${f}`, () => {
      const text = readFileSync(new URL(f, dir), 'utf8');
      for (const [what, re] of FORBIDDEN) expect(re.test(text), `${f}: ${what}`).toBe(false);
    });
  }
  it('scans every source file, and the package has no dependencies', () => {
    expect(files).toEqual(expect.arrayContaining(['checker.ts', 'dates.ts', 'interpreter.ts', 'lexer.ts', 'parser.ts', 'references.ts', 'schema.ts', 'types.ts', 'index.ts']));
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies?: object; private?: boolean; type?: string };
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.private).toBe(true);
    expect(pkg.type).toBe('module');
  });
});
