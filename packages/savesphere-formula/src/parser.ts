// The parser: precedence climbing over the lexer's tokens, producing an AST with positions.
import { lex } from './lexer.js';
import type { Tok } from './lexer.js';
import { LIMITS, fail } from './types.js';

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

const RESERVED = new Set(['and', 'or', 'not', 'true', 'false']);
const CMP = new Set(['==', '!=', '<', '<=', '>', '>=']);

class Parser {
  toks: Tok[];
  i = 0;
  depth = 0;
  constructor(toks: Tok[]) { this.toks = toks; }

  peek(o = 0): Tok { return this.toks[Math.min(this.i + o, this.toks.length - 1)]; }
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
    if (t.k === 'p' && CMP.has(t.v)) {
      this.next();
      const r = this.parseAdd();
      const again = this.peek();
      if (again.k === 'p' && CMP.has(again.v)) fail('syntax', 'Comparisons do not chain; use "and"', again.pos);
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
    return fail('syntax', `Unexpected "${t.v}"`, t.pos);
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

/** Parse a formula to an AST. Throws an Abort for a syntax, depth or length error. */
export function parse(src: string): Ast {
  return new Parser(lex(src)).parseTop();
}

/** Parse from tokens already produced by `lex`. */
export function parseTokens(toks: Tok[]): Ast {
  return new Parser(toks).parseTop();
}
