// Lexer and parser. Hand-written, single pass, table-free.
import { LIMITS, fail } from './types.ts';

export type Ast =
  | { k: 'num'; v: number; pos: number }
  | { k: 'str'; v: string; pos: number }
  | { k: 'bool'; v: boolean; pos: number }
  | { k: 'list'; items: Ast[]; pos: number }
  | { k: 'var'; name: string; pos: number }
  | { k: 'call'; name: string; args: Ast[]; pos: number }
  | { k: 'un'; op: '-' | 'not'; x: Ast; pos: number }
  | { k: 'bin'; op: string; l: Ast; r: Ast; pos: number }
  | { k: 'lambda'; param: string; body: Ast; pos: number };

type TokKind = 'num' | 'str' | 'id' | 'p' | 'eof';
interface Tok { k: TokKind; v: string; n: number; pos: number }

const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isIdStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isIdPart = (c: number): boolean => isIdStart(c) || isDigit(c);
const RESERVED = new Set(['and', 'or', 'not', 'true', 'false']);

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src.charCodeAt(i);
    if (c === 0) fail('syntax', 'NUL is not allowed in a formula', i);
    if (c === 32 || c === 9 || c === 10 || c === 13) { i++; continue; }
    const start = i;
    if (isDigit(c)) {
      while (i < n && isDigit(src.charCodeAt(i))) i++;
      if (i < n && src.charCodeAt(i) === 46) {
        i++;
        if (!(i < n && isDigit(src.charCodeAt(i)))) fail('syntax', 'A digit must follow the decimal point', i);
        while (i < n && isDigit(src.charCodeAt(i))) i++;
      }
      if (i - start > 20) fail('syntax', 'A number literal has at most 20 characters', start);
      const text = src.slice(start, i);
      const num = Number(text);
      if (!Number.isFinite(num)) fail('range', 'The number literal is too large', start);
      out.push({ k: 'num', v: text, n: num, pos: start });
      continue;
    }
    if (isIdStart(c)) {
      while (i < n && isIdPart(src.charCodeAt(i))) i++;
      out.push({ k: 'id', v: src.slice(start, i), n: 0, pos: start });
      continue;
    }
    if (c === 34 || c === 39) {
      i++;
      let s = '';
      let closed = false;
      while (i < n) {
        const d = src.charCodeAt(i);
        if (d === c) { i++; closed = true; break; }
        if (d < 32) fail('syntax', 'Control characters are not allowed in a text literal; use an escape', i);
        if (d === 92) {
          const e = src.charCodeAt(i + 1);
          if (e === 92) s += '\\';
          else if (e === 34) s += '"';
          else if (e === 39) s += "'";
          else if (e === 110) s += '\n';
          else if (e === 116) s += '\t';
          else if (e === 114) s += '\r';
          else fail('syntax', 'Unknown escape in a text literal', i);
          i += 2;
          continue;
        }
        s += src[i];
        i++;
      }
      if (!closed) fail('syntax', 'The text literal is not closed', start);
      out.push({ k: 'str', v: s, n: 0, pos: start });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '=>') {
      out.push({ k: 'p', v: two, n: 0, pos: start });
      i += 2;
      continue;
    }
    if ('()[],+-*/%<>'.includes(src[i]!)) {
      out.push({ k: 'p', v: src[i]!, n: 0, pos: start });
      i++;
      continue;
    }
    fail('syntax', `Unexpected character ${JSON.stringify(src[i])}`, i);
  }
  out.push({ k: 'eof', v: '', n: 0, pos: n });
  return out;
}

class Parser {
  toks: Tok[];
  i = 0;
  depth = 0;
  constructor(toks: Tok[]) { this.toks = toks; }

  peek(o = 0): Tok { return this.toks[Math.min(this.i + o, this.toks.length - 1)]!; }
  next(): Tok { const t = this.peek(); if (this.i < this.toks.length - 1) this.i++; return t; }
  isP(v: string, o = 0): boolean { const t = this.peek(o); return t.k === 'p' && t.v === v; }
  isId(v: string): boolean { const t = this.peek(); return t.k === 'id' && t.v === v; }
  expectP(v: string): Tok {
    if (!this.isP(v)) fail('syntax', `Expected "${v}"`, this.peek().pos);
    return this.next();
  }
  enter(pos: number): void {
    if (++this.depth > LIMITS.maxDepth) fail('depth', `Nesting is deeper than ${LIMITS.maxDepth}`, pos);
  }
  leave(): void { this.depth--; }

  parseTop(): Ast {
    const e = this.parseOr();
    if (this.peek().k !== 'eof') fail('syntax', 'Unexpected token after the expression', this.peek().pos);
    return e;
  }

  parseOr(): Ast {
    let l = this.parseAnd();
    while (this.isId('or')) {
      const t = this.next();
      l = { k: 'bin', op: 'or', l, r: this.parseAnd(), pos: t.pos };
    }
    return l;
  }
  parseAnd(): Ast {
    let l = this.parseNot();
    while (this.isId('and')) {
      const t = this.next();
      l = { k: 'bin', op: 'and', l, r: this.parseNot(), pos: t.pos };
    }
    return l;
  }
  parseNot(): Ast {
    if (this.isId('not')) {
      const t = this.next();
      this.enter(t.pos);
      const x = this.parseNot();
      this.leave();
      return { k: 'un', op: 'not', x, pos: t.pos };
    }
    return this.parseCmp();
  }
  parseCmp(): Ast {
    const l = this.parseAdd();
    const t = this.peek();
    if (t.k === 'p' && (t.v === '==' || t.v === '!=' || t.v === '<' || t.v === '<=' || t.v === '>' || t.v === '>=')) {
      this.next();
      const r = this.parseAdd();
      const again = this.peek();
      if (again.k === 'p' && (again.v === '==' || again.v === '!=' || again.v === '<' || again.v === '<=' || again.v === '>' || again.v === '>=')) {
        fail('syntax', 'Comparisons do not chain; use "and"', again.pos);
      }
      return { k: 'bin', op: t.v, l, r, pos: t.pos };
    }
    return l;
  }
  parseAdd(): Ast {
    let l = this.parseMul();
    while (this.isP('+') || this.isP('-')) {
      const t = this.next();
      l = { k: 'bin', op: t.v, l, r: this.parseMul(), pos: t.pos };
    }
    return l;
  }
  parseMul(): Ast {
    let l = this.parseUnary();
    while (this.isP('*') || this.isP('/') || this.isP('%')) {
      const t = this.next();
      l = { k: 'bin', op: t.v, l, r: this.parseUnary(), pos: t.pos };
    }
    return l;
  }
  parseUnary(): Ast {
    if (this.isP('-')) {
      const t = this.next();
      this.enter(t.pos);
      const x = this.parseUnary();
      this.leave();
      return { k: 'un', op: '-', x, pos: t.pos };
    }
    return this.parsePrimary();
  }
  parsePrimary(): Ast {
    const t = this.next();
    if (t.k === 'num') return { k: 'num', v: t.n, pos: t.pos };
    if (t.k === 'str') return { k: 'str', v: t.v, pos: t.pos };
    if (t.k === 'p' && t.v === '(') {
      this.enter(t.pos);
      const e = this.parseOr();
      this.leave();
      this.expectP(')');
      return e;
    }
    if (t.k === 'p' && t.v === '[') {
      this.enter(t.pos);
      const items: Ast[] = [];
      if (!this.isP(']')) {
        for (;;) {
          items.push(this.parseOr());
          if (this.isP(',')) { this.next(); continue; }
          break;
        }
      }
      this.leave();
      this.expectP(']');
      return { k: 'list', items, pos: t.pos };
    }
    if (t.k === 'id') {
      if (t.v === 'true' || t.v === 'false') return { k: 'bool', v: t.v === 'true', pos: t.pos };
      if (RESERVED.has(t.v)) fail('syntax', `"${t.v}" is a reserved word`, t.pos);
      if (this.isP('(')) {
        this.next();
        this.enter(t.pos);
        const args: Ast[] = [];
        if (!this.isP(')')) {
          for (;;) {
            args.push(this.parseArg());
            if (this.isP(',')) { this.next(); continue; }
            break;
          }
        }
        this.leave();
        this.expectP(')');
        return { k: 'call', name: t.v, args, pos: t.pos };
      }
      return { k: 'var', name: t.v, pos: t.pos };
    }
    if (t.k === 'eof') fail('syntax', 'The formula ends unexpectedly', t.pos);
    fail('syntax', `Unexpected "${t.v}"`, t.pos);
  }
  /** A call argument: an expression, or a lambda `name => expression`. */
  parseArg(): Ast {
    const t = this.peek();
    if (t.k === 'id' && this.isP('=>', 1)) {
      if (RESERVED.has(t.v)) fail('syntax', `"${t.v}" is a reserved word`, t.pos);
      this.next();
      this.next();
      this.enter(t.pos);
      const body = this.parseOr();
      this.leave();
      return { k: 'lambda', param: t.v, body, pos: t.pos };
    }
    return this.parseOr();
  }
}

export function parse(src: string): Ast {
  if (typeof src !== 'string') fail('syntax', 'A formula is text');
  if (src.length > LIMITS.maxChars) fail('too-long', `A formula has at most ${LIMITS.maxChars} characters (this one has ${src.length})`, LIMITS.maxChars);
  return new Parser(lex(src)).parseTop();
}
