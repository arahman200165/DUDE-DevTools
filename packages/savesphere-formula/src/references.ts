// Property references. A stored formula names a property by its stable ID, `prop("<id>")`, so a rename never touches a formula;
// the editor shows names. These helpers extract the references and translate between the stored and the displayed form.
// They work on the lexer's tokens (never on patterns over the raw text), so a text literal that merely looks like a call is left alone.
import { lex } from './lexer.js';
import type { Tok } from './lexer.js';
import { parse } from './parser.js';
import type { Ast } from './parser.js';
import { Abort, fail } from './types.js';
import type { FormulaError } from './types.js';

export type DependenciesResult = { ok: true; ids: string[] } | { ok: false; error: FormulaError };

/** Collects the property IDs an AST reads through `prop("...")`, in order of first appearance. */
export function referencedIds(ast: Ast): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const stack: Ast[] = [ast];
  while (stack.length > 0) {
    const a = stack.pop()!;
    switch (a.k) {
      case 'call':
        if (a.name === 'prop' && a.args.length === 1 && a.args[0].k === 'str') {
          const id = a.args[0].v;
          if (!seen.has(id)) { seen.add(id); out.push(id); }
        }
        for (let i = a.args.length - 1; i >= 0; i--) stack.push(a.args[i]);
        break;
      case 'list': for (let i = a.items.length - 1; i >= 0; i--) stack.push(a.items[i]); break;
      case 'un': stack.push(a.x); break;
      case 'bin': stack.push(a.r); stack.push(a.l); break;
      case 'lambda': stack.push(a.body); break;
      default: break;
    }
  }
  return out;
}

/** The property IDs a formula source reads, or the syntax error that stops it being read. Does not type-check. */
export function dependenciesOf(formula: string): DependenciesResult {
  try {
    return { ok: true, ids: referencedIds(parse(formula)) };
  } catch (e) {
    if (e instanceof Abort) return { ok: false, error: e.error };
    return { ok: false, error: { code: 'internal', message: 'The formula could not be read' } };
  }
}

export type RewriteResult =
  | {
    ok: true;
    /** The rewritten source. */
    source: string;
    /** Whether any reference changed. */
    changed: boolean;
    /** Maps an offset in the rewritten source back to the matching offset in the input (for an error position). */
    mapBack: (pos: number) => number;
  }
  | { ok: false; error: FormulaError };

/** A text literal that decodes to `s`: double-quoted with the three escapes the lexer reads, or null when `s` holds a character that cannot be written. */
function quote(s: string): string | null {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34) out += '\\"';
    else if (c === 92) out += '\\\\';
    else if (c === 10) out += '\\n';
    else if (c === 9) out += '\\t';
    else if (c === 13) out += '\\r';
    else if (c < 32) return null;
    else out += s[i];
  }
  return out + '"';
}

function isRef(toks: Tok[], i: number): boolean {
  const t = toks[i];
  const open = toks[i + 1];
  const arg = toks[i + 2];
  return t.k === 'id' && t.v === 'prop' && open !== undefined && open.k === 'p' && open.v === '(' && arg !== undefined && arg.k === 'str';
}

/**
 * Rewrites every `prop("...")` reference through `fn`: it gets the current reference text and returns the new one, or undefined to leave it.
 * `fn` may throw an error built with `fail` (for an unknown name); it is returned as a failed result with the literal's position.
 */
export function renameReferences(source: string, fn: (reference: string) => string | undefined): RewriteResult {
  try {
    const toks = lex(source);
    let out = '';
    let at = 0;
    let changed = false;
    const segs: Array<{ outStart: number; outEnd: number; inStart: number; inEnd: number }> = [];
    for (let i = 0; i + 2 < toks.length; i++) {
      if (!isRef(toks, i)) continue;
      const lit = toks[i + 2];
      let next: string | undefined;
      try { next = fn(lit.v); } catch (e) {
        if (e instanceof Abort) return { ok: false, error: { ...e.error, pos: e.error.pos ?? lit.pos } };
        throw e;
      }
      if (next === undefined || next === lit.v) continue;
      const q = quote(next);
      if (q === null) return { ok: false, error: { code: 'syntax', message: 'A property name with control characters cannot be written in a formula', pos: lit.pos } };
      out += source.slice(at, lit.pos);
      const outStart = out.length;
      out += q;
      segs.push({ outStart, outEnd: out.length, inStart: lit.pos, inEnd: lit.end });
      at = lit.end;
      changed = true;
    }
    out += source.slice(at);
    const mapBack = (pos: number): number => {
      let shift = 0;
      for (const s of segs) {
        if (pos < s.outStart) break;
        if (pos < s.outEnd) return s.inStart;
        shift += (s.outEnd - s.outStart) - (s.inEnd - s.inStart);
      }
      return pos - shift;
    };
    return { ok: true, source: out, changed, mapBack };
  } catch (e) {
    if (e instanceof Abort) return { ok: false, error: e.error };
    return { ok: false, error: { code: 'internal', message: 'The formula could not be read' } };
  }
}

export interface NameIndex {
  /** The display name of a property ID, or undefined when the ID is unknown. */
  nameOf(id: string): string | undefined;
  /** The ID of the property with a name, or undefined when no property, or more than one, has it. */
  idOf(name: string): string | undefined;
}

/** Builds the two lookups for the properties of one type. Map-based, so a name such as `constructor` is an ordinary key. */
export function nameIndex(props: ReadonlyArray<{ id: string; name: string }>): NameIndex {
  const names = new Map<string, string>();
  const ids = new Map<string, string | null>();
  for (const p of props) {
    names.set(p.id, p.name);
    ids.set(p.name, ids.has(p.name) ? null : p.id);
  }
  return { nameOf: (id) => names.get(id), idOf: (name) => ids.get(name) ?? undefined };
}

/** The stored form (IDs) to the form the editor shows (names). An ID with no name is left as it is. */
export function toDisplay(source: string, index: Pick<NameIndex, 'nameOf'>): RewriteResult {
  return renameReferences(source, (id) => index.nameOf(id));
}

/** The editor's form (names) to the stored form (IDs). An unknown or ambiguous name is an `unknown-prop` error at the literal. */
export function fromDisplay(display: string, index: Pick<NameIndex, 'idOf'>): RewriteResult {
  return renameReferences(display, (name) => {
    const id = index.idOf(name);
    if (id === undefined) return fail('unknown-prop', `No property named "${name}", or more than one`);
    return id;
  });
}
