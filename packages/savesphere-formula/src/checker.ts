// The static type-checker. Turns an AST into a resolved tree (RNode) or throws an Abort with a position and a message.
import { parse } from './parser.js';
import type { Ast } from './parser.js';
import { BOOLEAN, DATE, NEVER, NUMBER, TEXT, assignable, fail, listOf, tyStr } from './types.js';
import type { Ty, Value } from './types.js';

export type StoredKind = 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi-select' | 'url' | 'relation';
export type RollupFn = 'count' | 'sum' | 'min' | 'max' | 'average' | 'percent_checked' | 'earliest' | 'latest' | 'unique';
export type PropertyKind = StoredKind | 'formula' | 'rollup';

/** A reference to one property of one type, by stable ID. */
export interface PropertyRef { typeId: string; id: string }

/** A property after compilation. Property names never reach the evaluator: everything is by stable ID. */
export interface CompiledProperty {
  typeId: string;
  id: string;
  name: string;
  /** `typeId NUL id`: the memo key prefix. */
  key: string;
  kind: PropertyKind;
  ty: Ty;
  /** Rollups this property reads through (0 for stored and formula-only, 1 + the target's for a rollup). */
  depth: number;
  targetType?: string;
  root?: RNode;
  /** `reverse`: the relation belongs to another type and points at this one; the related items are the ones that link here through it. */
  rollup?: { relation: CompiledProperty; target: CompiledProperty; fn: RollupFn; reverse?: boolean };
  /** True when the expression, or anything it reads, calls now() or today(); such a value is never materialised. */
  volatile: boolean;
  /** The properties this one reads directly. */
  dependencies: PropertyRef[];
  /** True for an ad-hoc formula compiled by `compileFormula` (editor preview): it has no memo identity. */
  anonymous?: boolean;
}

export type FnId =
  | 'concat' | 'contains' | 'length' | 'round' | 'dateAdd' | 'dateBetween' | 'now' | 'today' | 'formatDate'
  | 'sum' | 'min' | 'max' | 'count' | 'join' | 'unique';

export type RNode = { ty: Ty } & (
  | { op: 'const'; v: Value }
  | { op: 'list'; items: RNode[] }
  | { op: 'var'; idx: number }
  | { op: 'prop'; cp: CompiledProperty }
  | { op: 'neg'; x: RNode }
  | { op: 'not'; x: RNode }
  | { op: 'bin'; o: string; l: RNode; r: RNode }
  | { op: 'and' | 'or'; l: RNode; r: RNode }
  | { op: 'if'; c: RNode; a: RNode; b: RNode }
  | { op: 'call'; fn: FnId; args: RNode[]; unit?: string }
  | { op: 'map' | 'filter'; list: RNode; body: RNode; slot: number }
);

/** The names of the fixed function table (plus `prop` and `if`, which the checker handles itself). */
export const FUNCTION_NAMES: readonly string[] = [
  'prop', 'if', 'map', 'filter', 'concat', 'contains', 'length', 'round', 'dateAdd', 'dateBetween', 'now', 'today', 'formatDate',
  'sum', 'min', 'max', 'count', 'join', 'unique',
];

const UNITS = new Set(['minutes', 'hours', 'days', 'weeks', 'months', 'years']);

interface Scope { name: string; ty: Ty }

export interface Resolver {
  /** Resolves a property of the host type by stable ID. Throws an Abort for an unknown or broken property. */
  prop(id: string, pos: number): CompiledProperty;
}

export interface Checked { root: RNode; ty: Ty; volatile: boolean; depth: number; dependencies: string[] }

/** Parse and type-check one formula. Throws an Abort with a position for a bad formula. */
export function checkFormula(src: string, res: Resolver): Checked {
  return checkAst(parse(src), res);
}

export function checkAst(ast: Ast, res: Resolver): Checked {
  let volatile = false;
  let depth = 0;
  const deps: string[] = [];
  const tyErr = (pos: number, msg: string): never => fail('type', msg, pos);
  const need = (n: RNode, ty: Ty, pos: number, what: string): void => {
    if (!assignable(n.ty, ty)) tyErr(pos, `${what} must be ${tyStr(ty)}, not ${tyStr(n.ty)}`);
  };
  const scalar = (t: Ty): boolean => t.t === 'number' || t.t === 'text' || t.t === 'date';

  const go = (a: Ast, scope: Scope[]): RNode => {
    switch (a.k) {
      case 'num': return { op: 'const', ty: NUMBER, v: a.v };
      case 'str': return { op: 'const', ty: TEXT, v: a.v };
      case 'bool': return { op: 'const', ty: BOOLEAN, v: a.v };
      case 'list': {
        const items = a.items.map((x) => go(x, scope));
        let el: Ty = NEVER;
        for (const it of items) {
          if (el.t === 'never') el = it.ty;
          else if (!assignable(it.ty, el) && !assignable(el, it.ty)) tyErr(a.pos, `A list holds one type; found ${tyStr(el)} and ${tyStr(it.ty)}`);
          else if (el.t === 'list' && !assignable(it.ty, el)) el = it.ty;
        }
        return { op: 'list', ty: listOf(el), items };
      }
      case 'var': {
        for (let i = scope.length - 1; i >= 0; i--) if (scope[i].name === a.name) return { op: 'var', ty: scope[i].ty, idx: i };
        return fail('unknown-var', `"${a.name}" is not a lambda parameter here; use prop("id") for a property`, a.pos);
      }
      case 'lambda': return tyErr(a.pos, 'A lambda is only allowed as the last argument of map or filter');
      case 'un': {
        const x = go(a.x, scope);
        if (a.op === '-') { need(x, NUMBER, a.pos, 'The operand of "-"'); return { op: 'neg', ty: NUMBER, x }; }
        need(x, BOOLEAN, a.pos, 'The operand of "not"');
        return { op: 'not', ty: BOOLEAN, x };
      }
      case 'bin': {
        const l = go(a.l, scope);
        const r = go(a.r, scope);
        if (a.op === 'and' || a.op === 'or') {
          need(l, BOOLEAN, a.pos, `The left side of "${a.op}"`);
          need(r, BOOLEAN, a.pos, `The right side of "${a.op}"`);
          return { op: a.op, ty: BOOLEAN, l, r };
        }
        if (a.op === '+' || a.op === '-' || a.op === '*' || a.op === '/' || a.op === '%') {
          need(l, NUMBER, a.pos, `The left side of "${a.op}"`);
          need(r, NUMBER, a.pos, `The right side of "${a.op}"`);
          return { op: 'bin', ty: NUMBER, o: a.op, l, r };
        }
        const eq = a.op === '==' || a.op === '!=';
        const ok = eq && l.ty.t === 'boolean' && r.ty.t === 'boolean' ? true : scalar(l.ty) && l.ty.t === r.ty.t;
        if (!ok) tyErr(a.pos, `"${a.op}" cannot compare ${tyStr(l.ty)} with ${tyStr(r.ty)}`);
        return { op: 'bin', ty: BOOLEAN, o: a.op, l, r };
      }
      case 'call': return call(a, scope);
    }
  };

  const arity = (a: Ast & { k: 'call' }, min: number, max: number): void => {
    if (a.args.length < min || a.args.length > max) {
      fail('type', `${a.name}() takes ${min === max ? min : `${min} to ${max === 99 ? 'any number of' : max}`} argument${max === 1 ? '' : 's'}, not ${a.args.length}`, a.pos);
    }
  };
  const unitArg = (a: Ast & { k: 'call' }, idx: number): string => {
    const u = a.args[idx];
    if (u === undefined || u.k !== 'str' || !UNITS.has(u.v)) tyErr(a.pos, `${a.name}() needs a text literal unit: minutes, hours, days, weeks, months or years`);
    return (u as { v: string }).v;
  };

  const call = (a: Ast & { k: 'call' }, scope: Scope[]): RNode => {
    const name = a.name;
    if (name === 'prop') {
      arity(a, 1, 1);
      const arg = a.args[0];
      if (arg.k !== 'str') return tyErr(a.pos, 'prop() takes a text literal property reference');
      const cp = res.prop(arg.v, arg.pos);
      if (cp.volatile) volatile = true;
      if (cp.depth > depth) depth = cp.depth;
      if (!deps.includes(arg.v)) deps.push(arg.v);
      return { op: 'prop', ty: cp.ty, cp };
    }
    if (name === 'if') {
      arity(a, 3, 3);
      const c = go(a.args[0], scope);
      need(c, BOOLEAN, a.pos, 'The condition of if()');
      const x = go(a.args[1], scope);
      const y = go(a.args[2], scope);
      let ty = x.ty;
      if (x.ty.t === 'never') ty = y.ty;
      else if (!assignable(y.ty, x.ty) && !assignable(x.ty, y.ty)) tyErr(a.pos, `if() branches must have the same type, not ${tyStr(x.ty)} and ${tyStr(y.ty)}`);
      return { op: 'if', ty, c, a: x, b: y };
    }
    if (name === 'map' || name === 'filter') {
      arity(a, 2, 2);
      const list = go(a.args[0], scope);
      if (list.ty.t !== 'list') return tyErr(a.pos, `${name}() needs a list as its first argument, not ${tyStr(list.ty)}`);
      const lam = a.args[1];
      if (lam.k !== 'lambda') return tyErr(a.pos, `${name}() needs a lambda such as x => x + 1 as its second argument`);
      const body = go(lam.body, [...scope, { name: lam.param, ty: list.ty.of }]);
      if (name === 'filter') {
        need(body, BOOLEAN, lam.pos, 'The filter lambda');
        return { op: 'filter', ty: list.ty, list, body, slot: scope.length };
      }
      if (body.ty.t === 'never') tyErr(lam.pos, 'The map lambda has no type');
      return { op: 'map', ty: listOf(body.ty), list, body, slot: scope.length };
    }
    const args = a.args.map((x) => {
      if (x.k === 'lambda') return tyErr(x.pos, 'A lambda is only allowed as the last argument of map or filter');
      return go(x, scope);
    });
    const fn = (id: FnId, ty: Ty, unit?: string): RNode => ({ op: 'call', ty, fn: id, args, ...(unit === undefined ? {} : { unit }) });
    switch (name) {
      case 'concat': {
        arity(a, 1, 99);
        args.forEach((x) => { if (x.ty.t !== 'text' && x.ty.t !== 'number') tyErr(a.pos, `concat() takes text or numbers, not ${tyStr(x.ty)}`); });
        return fn('concat', TEXT);
      }
      case 'contains': {
        arity(a, 2, 2);
        const [x, y] = args;
        if (x.ty.t === 'text') { need(y, TEXT, a.pos, 'The second argument of contains()'); return fn('contains', BOOLEAN); }
        if (x.ty.t === 'list') {
          if (!assignable(y.ty, x.ty.of) && !assignable(x.ty.of, y.ty)) tyErr(a.pos, `contains() looks for ${tyStr(y.ty)} in a ${tyStr(x.ty)}`);
          return fn('contains', BOOLEAN);
        }
        return tyErr(a.pos, `contains() needs text or a list, not ${tyStr(x.ty)}`);
      }
      case 'length': {
        arity(a, 1, 1);
        if (args[0].ty.t !== 'text' && args[0].ty.t !== 'list') tyErr(a.pos, `length() needs text or a list, not ${tyStr(args[0].ty)}`);
        return fn('length', NUMBER);
      }
      case 'round': {
        arity(a, 1, 2);
        need(args[0], NUMBER, a.pos, 'The first argument of round()');
        if (args[1]) need(args[1], NUMBER, a.pos, 'The digits of round()');
        return fn('round', NUMBER);
      }
      case 'dateAdd': {
        arity(a, 3, 3);
        need(args[0], DATE, a.pos, 'The first argument of dateAdd()');
        need(args[1], NUMBER, a.pos, 'The amount of dateAdd()');
        return fn('dateAdd', DATE, unitArg(a, 2));
      }
      case 'dateBetween': {
        arity(a, 3, 3);
        need(args[0], DATE, a.pos, 'The first argument of dateBetween()');
        need(args[1], DATE, a.pos, 'The second argument of dateBetween()');
        return fn('dateBetween', NUMBER, unitArg(a, 2));
      }
      case 'now': arity(a, 0, 0); volatile = true; return fn('now', DATE);
      case 'today': arity(a, 0, 0); volatile = true; return fn('today', DATE);
      case 'formatDate': {
        arity(a, 2, 2);
        need(args[0], DATE, a.pos, 'The first argument of formatDate()');
        need(args[1], TEXT, a.pos, 'The format of formatDate()');
        return fn('formatDate', TEXT);
      }
      case 'sum': {
        arity(a, 1, 1);
        need(args[0], listOf(NUMBER), a.pos, 'The argument of sum()');
        return fn('sum', NUMBER);
      }
      case 'min': case 'max': {
        arity(a, 1, 99);
        if (args.length === 1 && args[0].ty.t === 'list') need(args[0], listOf(NUMBER), a.pos, `The argument of ${name}()`);
        else args.forEach((x) => need(x, NUMBER, a.pos, `Every argument of ${name}()`));
        return fn(name, NUMBER);
      }
      case 'count': {
        arity(a, 1, 1);
        if (args[0].ty.t !== 'list') tyErr(a.pos, `count() needs a list, not ${tyStr(args[0].ty)}`);
        return fn('count', NUMBER);
      }
      case 'join': {
        arity(a, 2, 2);
        need(args[0], listOf(TEXT), a.pos, 'The first argument of join()');
        need(args[1], TEXT, a.pos, 'The separator of join()');
        return fn('join', TEXT);
      }
      case 'unique': {
        arity(a, 1, 1);
        const t = args[0].ty;
        if (t.t !== 'list' || t.of.t === 'list') tyErr(a.pos, `unique() needs a list of single values, not ${tyStr(t)}`);
        return fn('unique', t);
      }
      default: return fail('unknown-fn', `Unknown function "${name}"`, a.pos);
    }
  };

  const root = go(ast, []);
  return { root, ty: root.ty, volatile, depth, dependencies: deps };
}
