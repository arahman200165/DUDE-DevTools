// Static type-check of formulas and validation of the whole schema (rollups, cycles, rollup depth).
import { parse } from './parse.ts';
import type { Ast } from './parse.ts';
import {
  Abort, BOOLEAN, DATE, LIMITS, NEVER, NUMBER, TEXT, assignable, fail, listOf, tyStr,
} from './types.ts';
import type { FormulaError, Ty, Value } from './types.ts';

export type StoredKind = 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi-select' | 'url' | 'relation';
export type RollupFn = 'count' | 'sum' | 'min' | 'max' | 'average' | 'percent_checked' | 'earliest' | 'latest' | 'unique';

export type PropDef =
  | { name: string; kind: StoredKind; targetType?: string }
  | { name: string; kind: 'formula'; expr: string }
  | { name: string; kind: 'rollup'; relation: string; target: string; fn: RollupFn };

export interface TypeDef { id: string; props: PropDef[] }

/** A compiled property. */
export interface CProp {
  typeId: string;
  name: string;
  /** `typeId NUL name`, the memo key prefix. */
  key: string;
  kind: StoredKind | 'formula' | 'rollup';
  ty: Ty;
  /** Rollup nesting this property needs (0 for stored and formula-only, 1 + target for a rollup). */
  depth: number;
  targetType?: string;
  root?: RNode;
  rollup?: { relation: CProp; target: CProp; fn: RollupFn };
  /** True when the expression (or anything it reads) calls now() or today(); such values cannot be materialised. */
  volatile: boolean;
}

export type FnId =
  | 'concat' | 'contains' | 'length' | 'round' | 'dateAdd' | 'dateBetween' | 'now' | 'today' | 'formatDate'
  | 'sum' | 'min' | 'max' | 'count' | 'join';

export type RNode = { ty: Ty } & (
  | { op: 'const'; v: Value }
  | { op: 'list'; items: RNode[] }
  | { op: 'var'; idx: number }
  | { op: 'prop'; cp: CProp }
  | { op: 'neg'; x: RNode }
  | { op: 'not'; x: RNode }
  | { op: 'bin'; o: string; l: RNode; r: RNode }
  | { op: 'and' | 'or'; l: RNode; r: RNode }
  | { op: 'if'; c: RNode; a: RNode; b: RNode }
  | { op: 'call'; fn: FnId; args: RNode[]; unit?: string }
  | { op: 'map' | 'filter'; list: RNode; body: RNode; slot: number }
);

const UNITS = new Set(['minutes', 'hours', 'days', 'weeks', 'months', 'years']);

interface Scope { name: string; ty: Ty }

export interface Resolver {
  /** Resolves a property of the host type by name; marks the dependency. Throws Abort for an unknown, cyclic or broken property. */
  prop(name: string, pos: number): CProp;
}

export interface Checked { root: RNode; ty: Ty; volatile: boolean; depth: number }

/** Parse and type-check one formula. Throws Abort with a position for a bad formula. */
export function checkFormula(src: string, res: Resolver): Checked {
  const ast = parse(src);
  let volatile = false;
  let depth = 0;
  const tyErr = (pos: number, msg: string): never => fail('type', msg, pos);

  const need = (n: RNode, ty: Ty, pos: number, what: string): void => {
    if (!assignable(n.ty, ty)) tyErr(pos, `${what} must be ${tyStr(ty)}, not ${tyStr(n.ty)}`);
  };
  const scalarCmp = (t: Ty): boolean => t.t === 'number' || t.t === 'text' || t.t === 'date';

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
        for (let i = scope.length - 1; i >= 0; i--) if (scope[i]!.name === a.name) return { op: 'var', ty: scope[i]!.ty, idx: i };
        return fail('unknown-var', `"${a.name}" is not a lambda parameter here; use prop("name") for a property`, a.pos);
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
        const ok = a.op === '==' || a.op === '!=' ? (l.ty.t === 'boolean' && r.ty.t === 'boolean') || (scalarCmp(l.ty) && l.ty.t === r.ty.t) : scalarCmp(l.ty) && l.ty.t === r.ty.t;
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
      const arg = a.args[0]!;
      if (arg.k !== 'str') return tyErr(a.pos, 'prop() takes a text literal property name');
      const cp = res.prop(arg.v, arg.pos);
      if (cp.volatile) volatile = true;
      if (cp.depth > depth) depth = cp.depth;
      return { op: 'prop', ty: cp.ty, cp };
    }
    if (name === 'if') {
      arity(a, 3, 3);
      const c = go(a.args[0]!, scope);
      need(c, BOOLEAN, a.pos, 'The condition of if()');
      const x = go(a.args[1]!, scope);
      const y = go(a.args[2]!, scope);
      let ty = x.ty;
      if (x.ty.t === 'never') ty = y.ty;
      else if (!assignable(y.ty, x.ty) && !assignable(x.ty, y.ty)) tyErr(a.pos, `if() branches must have the same type, not ${tyStr(x.ty)} and ${tyStr(y.ty)}`);
      return { op: 'if', ty, c, a: x, b: y };
    }
    if (name === 'map' || name === 'filter') {
      arity(a, 2, 2);
      const list = go(a.args[0]!, scope);
      if (list.ty.t !== 'list') return tyErr(a.pos, `${name}() needs a list as its first argument, not ${tyStr(list.ty)}`);
      const lam = a.args[1]!;
      if (lam.k !== 'lambda') return tyErr(a.pos, `${name}() needs a lambda such as x => x + 1 as its second argument`);
      const el = list.ty.of;
      const body = go(lam.body, [...scope, { name: lam.param, ty: el }]);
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
    const fn = (id: FnId, ty: Ty, extra?: { unit?: string }): RNode => ({ op: 'call', ty, fn: id, args, ...(extra?.unit === undefined ? {} : { unit: extra.unit }) });
    switch (name) {
      case 'concat': {
        arity(a, 1, 99);
        args.forEach((x) => { if (x.ty.t !== 'text' && x.ty.t !== 'number') tyErr(a.pos, `concat() takes text or numbers, not ${tyStr(x.ty)}`); });
        return fn('concat', TEXT);
      }
      case 'contains': {
        arity(a, 2, 2);
        const [x, y] = args as [RNode, RNode];
        if (x.ty.t === 'text') { need(y, TEXT, a.pos, 'The second argument of contains()'); return fn('contains', BOOLEAN); }
        if (x.ty.t === 'list') {
          if (!assignable(y.ty, x.ty.of) && !assignable(x.ty.of, y.ty)) tyErr(a.pos, `contains() looks for ${tyStr(y.ty)} in a ${tyStr(x.ty)}`);
          return fn('contains', BOOLEAN);
        }
        return tyErr(a.pos, `contains() needs text or a list, not ${tyStr(x.ty)}`);
      }
      case 'length': {
        arity(a, 1, 1);
        if (args[0]!.ty.t !== 'text' && args[0]!.ty.t !== 'list') tyErr(a.pos, `length() needs text or a list, not ${tyStr(args[0]!.ty)}`);
        return fn('length', NUMBER);
      }
      case 'round': {
        arity(a, 1, 2);
        need(args[0]!, NUMBER, a.pos, 'The first argument of round()');
        if (args[1]) need(args[1], NUMBER, a.pos, 'The digits of round()');
        return fn('round', NUMBER);
      }
      case 'dateAdd': {
        arity(a, 3, 3);
        need(args[0]!, DATE, a.pos, 'The first argument of dateAdd()');
        need(args[1]!, NUMBER, a.pos, 'The amount of dateAdd()');
        return fn('dateAdd', DATE, { unit: unitArg(a, 2) });
      }
      case 'dateBetween': {
        arity(a, 3, 3);
        need(args[0]!, DATE, a.pos, 'The first argument of dateBetween()');
        need(args[1]!, DATE, a.pos, 'The second argument of dateBetween()');
        return fn('dateBetween', NUMBER, { unit: unitArg(a, 2) });
      }
      case 'now': arity(a, 0, 0); volatile = true; return fn('now', DATE);
      case 'today': arity(a, 0, 0); volatile = true; return fn('today', DATE);
      case 'formatDate': {
        arity(a, 2, 2);
        need(args[0]!, DATE, a.pos, 'The first argument of formatDate()');
        need(args[1]!, TEXT, a.pos, 'The format of formatDate()');
        return fn('formatDate', TEXT);
      }
      case 'sum': {
        arity(a, 1, 1);
        need(args[0]!, listOf(NUMBER), a.pos, 'The argument of sum()');
        return fn('sum', NUMBER);
      }
      case 'min': case 'max': {
        arity(a, 1, 99);
        if (args.length === 1 && args[0]!.ty.t === 'list') need(args[0]!, listOf(NUMBER), a.pos, `The argument of ${name}()`);
        else args.forEach((x) => need(x, NUMBER, a.pos, `Every argument of ${name}()`));
        return fn(name, NUMBER);
      }
      case 'count': {
        arity(a, 1, 1);
        if (args[0]!.ty.t !== 'list') tyErr(a.pos, `count() needs a list, not ${tyStr(args[0]!.ty)}`);
        return fn('count', NUMBER);
      }
      case 'join': {
        arity(a, 2, 2);
        need(args[0]!, listOf(TEXT), a.pos, 'The first argument of join()');
        need(args[1]!, TEXT, a.pos, 'The separator of join()');
        return fn('join', TEXT);
      }
      default: return fail('unknown-fn', `Unknown function "${name}"`, a.pos);
    }
  };

  const root = go(ast, []);
  return { root, ty: root.ty, volatile, depth };
}

// ---------------------------------------------------------------------------------------------------------------------

export interface SchemaError extends FormulaError { typeId: string; prop: string }

export class Schema {
  /** typeId -> name -> compiled property. Map-based, so any property name is a plain key. */
  types = new Map<string, Map<string, CProp>>();
  get(typeId: string, name: string): CProp | undefined { return this.types.get(typeId)?.get(name); }
}

const STORED_TY: Record<StoredKind, Ty> = {
  text: TEXT, select: TEXT, url: TEXT, number: NUMBER, checkbox: BOOLEAN, date: DATE, 'multi-select': listOf(TEXT), relation: listOf(TEXT),
};

/**
 * Compile and validate a schema. Every property is checked; the errors are collected per property (a property that depends on a
 * broken one is itself broken, never coerced). A cycle is any dependency path that returns to a property (formula to formula,
 * rollup to its target), and a rollup chain longer than LIMITS.maxRollupDepth is refused.
 */
export function compileSchema(defs: TypeDef[]): { ok: true; schema: Schema } | { ok: false; errors: SchemaError[]; schema: Schema } {
  const schema = new Schema();
  const defMap = new Map<string, Map<string, PropDef>>();
  const errors: SchemaError[] = [];
  for (const t of defs) {
    const m = new Map<string, PropDef>();
    for (const p of t.props) {
      if (m.has(p.name)) errors.push({ code: 'schema', message: `Duplicate property "${p.name}"`, typeId: t.id, prop: p.name });
      else m.set(p.name, p);
    }
    defMap.set(t.id, m);
    schema.types.set(t.id, new Map());
  }

  type State = { s: 'visiting' } | { s: 'done'; cp: CProp } | { s: 'failed'; error: FormulaError };
  const state = new Map<string, State>();
  const stack: string[] = [];

  const resolve = (typeId: string, name: string, pos?: number): CProp => {
    const def = defMap.get(typeId)?.get(name);
    if (def === undefined) return fail('unknown-prop', `No property "${name}" on "${typeId}"`, pos);
    const key = `${typeId}\u0000${name}`;
    const st = state.get(key);
    if (st?.s === 'done') return st.cp;
    if (st?.s === 'failed') return fail('broken', `"${name}" is broken: ${st.error.message}`, pos);
    if (st?.s === 'visiting') {
      const from = stack.indexOf(key);
      const path = [...stack.slice(from), key].map((k) => k.split('\u0000')[1]).join(' -> ');
      return fail('cycle', `Dependency cycle: ${path}`, pos);
    }
    state.set(key, { s: 'visiting' });
    stack.push(key);
    try {
      let cp: CProp;
      if (def.kind === 'formula') {
        const res: Resolver = { prop: (n, p) => resolve(typeId, n, p) };
        const ck = checkFormula(def.expr, res);
        cp = { typeId, name, key, kind: 'formula', ty: ck.ty, depth: ck.depth, root: ck.root, volatile: ck.volatile };
        if (ck.ty.t === 'never' || (ck.ty.t === 'list' && ck.ty.of.t === 'never')) fail('type', 'The formula has no determinate type');
      } else if (def.kind === 'rollup') {
        const rel = resolve(typeId, def.relation);
        if (rel.kind !== 'relation') return fail('schema', `Rollup "${name}": "${def.relation}" is not a relation`);
        if (rel.targetType === undefined) return fail('schema', `Rollup "${name}": relation "${def.relation}" needs a target type`);
        const tgt = resolve(rel.targetType, def.target);
        if (tgt.kind === 'relation' && def.fn !== 'count') return fail('schema', `Rollup "${name}": cannot aggregate a relation with ${def.fn}`);
        let ty: Ty;
        switch (def.fn) {
          case 'count': ty = NUMBER; break;
          case 'sum': case 'average': case 'min': case 'max':
            if (tgt.ty.t !== 'number') return fail('type', `Rollup "${name}": ${def.fn} needs a number property, not ${tyStr(tgt.ty)}`);
            ty = NUMBER; break;
          case 'percent_checked':
            if (tgt.ty.t !== 'boolean') return fail('type', `Rollup "${name}": percent_checked needs a checkbox property, not ${tyStr(tgt.ty)}`);
            ty = NUMBER; break;
          case 'earliest': case 'latest':
            if (tgt.ty.t !== 'date') return fail('type', `Rollup "${name}": ${def.fn} needs a date property, not ${tyStr(tgt.ty)}`);
            ty = DATE; break;
          case 'unique':
            if (tgt.ty.t === 'list') return fail('type', `Rollup "${name}": unique needs a single-value property`);
            ty = listOf(tgt.ty); break;
          default: return fail('schema', `Unknown rollup function "${String(def.fn)}"`);
        }
        const depth = 1 + tgt.depth;
        if (depth > LIMITS.maxRollupDepth) return fail('rollup-depth', `Rollup "${name}" nests ${depth} rollups; at most ${LIMITS.maxRollupDepth}`);
        cp = { typeId, name, key, kind: 'rollup', ty, depth, volatile: tgt.volatile, rollup: { relation: rel, target: tgt, fn: def.fn } };
      } else {
        cp = { typeId, name, key, kind: def.kind, ty: STORED_TY[def.kind], depth: 0, volatile: false };
        if (def.kind === 'relation' && def.targetType !== undefined) {
          cp.targetType = def.targetType;
          if (!defMap.has(def.targetType)) fail('schema', `Relation "${name}" targets unknown type "${def.targetType}"`);
        }
      }
      state.set(key, { s: 'done', cp });
      schema.types.get(typeId)!.set(name, cp);
      return cp;
    } catch (e) {
      if (e instanceof Abort) state.set(key, { s: 'failed', error: e.error });
      throw e;
    } finally {
      stack.pop();
    }
  };

  for (const t of defs) {
    for (const p of t.props) {
      try { resolve(t.id, p.name); } catch (e) {
        if (!(e instanceof Abort)) throw e;
        if (!errors.some((x) => x.typeId === t.id && x.prop === p.name)) errors.push({ ...e.error, typeId: t.id, prop: p.name });
      }
    }
  }
  return errors.length === 0 ? { ok: true, schema } : { ok: false, errors, schema };
}
