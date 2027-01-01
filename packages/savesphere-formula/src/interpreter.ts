// The interpreter. It walks the checked tree only: a formula cannot reach any host object, prototype or function, and the only
// things it can read are the values the host hands back for a property ID.
import type { CompiledProperty, RNode } from './checker.js';
import { DAY_MS, MAX_DATE_MS, UNIT_MS, addMonths, formatDate, monthsBetween, parseIsoDate } from './dates.js';
import { Abort, LIMITS, fail } from './types.js';
import type { EvalResult, Value } from './types.js';

/**
 * What the evaluator needs from its host (the Hub's SQLite, the Agent replica, the Android host's cache, a test). The package knows
 * nothing about storage. Stored values are raw, as stored; the evaluator validates them and a bad one is a `bad-value` error.
 */
export interface FormulaHost {
  /** The stored value of a non-relation property: string (text, select, url, a date as ISO text), number (a date may be epoch milliseconds), 0/1 or boolean (checkbox), string[] (multi-select). undefined when the item does not exist, null when empty. */
  getValue(itemId: string, property: CompiledProperty): unknown;
  /** The target item IDs of a relation property (a reverse relation included); undefined when the item does not exist. */
  getRelated(itemId: string, property: CompiledProperty): readonly string[] | undefined;
  /**
   * The items that link to `itemId` through `relation` (a reverse rollup): live items of the relation's type (never trashed, a conflict copy or `itemId` itself), at most `limit`; undefined when `itemId` does not exist.
   * A host without it answers a reverse rollup with the typed `internal` error.
   */
  getReferrers?(itemId: string, relation: CompiledProperty, limit: number): readonly string[] | undefined;
  /**
   * Optional set-based read for a rollup over a stored target property: the raw stored value of `target` for every item `relation` points to
   * (undefined entries are deleted targets), at most `limit` of them; undefined when the item does not exist. The Hub implements it as one join.
   */
  getRelatedValues?(itemId: string, relation: CompiledProperty, target: CompiledProperty, limit: number): readonly unknown[] | undefined;
  /** Epoch milliseconds returned by now() and truncated by today(). Read once per evaluation. */
  now(): number;
  /** Time-zone offset in minutes east of UTC at an instant. Optional; absent means UTC (PD-245: UTC until the owner time-zone rule is built). Affects today() and formatDate only. */
  utcOffsetMinutes?(epochMs: number): number;
}

export interface MemoEntry { value: Value; cost: number; alloc: number }
/**
 * A computed-value memo, one per page or per scan. A hit charges the steps and the text allocation the original computation cost, so the
 * outcome of an item does not depend on the order items are evaluated in. The host owns its lifetime: it must not outlive the data it was built on.
 */
export type FormulaMemo = Map<string, MemoEntry>;
export const createMemo = (): FormulaMemo => new Map();

export interface EvalOptions { memo?: FormulaMemo }

interface Rt {
  steps: number;
  alloc: number;
  nest: number;
  now: number;
  host: FormulaHost;
  memo: FormulaMemo;
  active: Set<string>;
}

const STEPS_MSG = `The evaluation passed ${LIMITS.maxSteps} steps`;
function step(rt: Rt): void {
  if (++rt.steps > LIMITS.maxSteps) fail('steps', STEPS_MSG);
}
/** Work proportional to a list or text length is charged as steps, so steps track CPU. */
function stepN(rt: Rt, n: number): void {
  rt.steps += n;
  if (rt.steps > LIMITS.maxSteps) fail('steps', STEPS_MSG);
}
function charge(rt: Rt, chars: number): void {
  rt.alloc += chars;
  if (rt.alloc > LIMITS.maxAllocChars) fail('size', 'The formula built too much text');
}
function finite(n: number): number {
  if (!Number.isFinite(n)) fail('range', 'The number is out of range');
  return n === 0 ? 0 : n;
}
const txt = (v: Value): string => (typeof v === 'string' ? v : '');

function utf8Size(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; } else n += 3;
  }
  return n;
}
function valueSize(v: Value, budget: { left: number }): void {
  if (budget.left < 0) return;
  if (v === null) budget.left -= 4;
  else if (typeof v === 'string') budget.left -= utf8Size(v) + 2;
  else if (typeof v === 'number') budget.left -= String(v).length;
  else if (typeof v === 'boolean') budget.left -= v ? 4 : 5;
  else { budget.left -= 2; for (const x of v) { budget.left -= 1; valueSize(x, budget); if (budget.left < 0) return; } }
}

const MISSING = Symbol('missing');

/** Reads and validates a stored value. For an item that does not exist: empty, or MISSING when `orMissing` is set (a rollup skips tombstones). */
function readStored(rt: Rt, cp: CompiledProperty, itemId: string, orMissing = false): Value | typeof MISSING {
  step(rt);
  if (cp.kind === 'relation') {
    const r = rt.host.getRelated(itemId, cp);
    if (r === undefined) return orMissing ? MISSING : [];
    if (!Array.isArray(r)) return fail('bad-value', `"${cp.name}" does not hold a list`);
    for (const x of r) if (typeof x !== 'string') return fail('bad-value', `"${cp.name}" does not hold a list of item IDs`);
    return r as string[];
  }
  return coerce(cp, rt.host.getValue(itemId, cp), orMissing);
}

function coerce(cp: CompiledProperty, raw: unknown, orMissing: boolean): Value | typeof MISSING {
  if (raw === undefined && orMissing) return MISSING;
  switch (cp.kind) {
    case 'text': case 'select': case 'url':
      if (raw === null || raw === undefined) return '';
      if (typeof raw !== 'string') return fail('bad-value', `"${cp.name}" does not hold text`);
      return raw;
    case 'number':
      if (raw === null || raw === undefined) return null;
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return fail('bad-value', `"${cp.name}" does not hold a finite number`);
      return raw;
    case 'checkbox':
      if (raw === null || raw === undefined) return false;
      if (raw === 1 || raw === true) return true;
      if (raw === 0 || raw === false) return false;
      return fail('bad-value', `"${cp.name}" does not hold a checkbox value`);
    case 'date': {
      if (raw === null || raw === undefined) return null;
      const ms = typeof raw === 'string' ? parseIsoDate(raw) : raw;
      if (typeof ms !== 'number' || !Number.isFinite(ms) || Math.abs(ms) > MAX_DATE_MS) return fail('bad-value', `"${cp.name}" does not hold a date`);
      return ms;
    }
    case 'multi-select': {
      if (raw === null || raw === undefined) return [];
      if (!Array.isArray(raw)) return fail('bad-value', `"${cp.name}" does not hold a list`);
      for (const x of raw) if (typeof x !== 'string') return fail('bad-value', `"${cp.name}" does not hold a list of text`);
      return raw as string[];
    }
    default: return fail('internal', `Unexpected stored kind ${cp.kind}`);
  }
}

function evalProp(rt: Rt, cp: CompiledProperty, itemId: string): Value {
  if (cp.kind !== 'formula' && cp.kind !== 'rollup') return readStored(rt, cp, itemId) as Value;
  if (++rt.nest > LIMITS.maxEvalNesting) fail('depth', 'The evaluation is nested too deeply');
  try {
    if (cp.anonymous) return evalNode(rt, cp.root!, [], itemId);
    const key = `${itemId}\u0000${cp.key}`;
    const hit = rt.memo.get(key);
    if (hit !== undefined) {
      rt.alloc += hit.alloc;
      if (rt.alloc > LIMITS.maxAllocChars) fail('size', 'The formula built too much text');
      stepN(rt, hit.cost);
      return hit.value;
    }
    if (rt.active.has(key)) return fail('cycle', `"${cp.name}" depends on itself through item ${itemId}`);
    rt.active.add(key);
    const steps0 = rt.steps;
    const alloc0 = rt.alloc;
    let value: Value;
    try {
      value = cp.kind === 'formula' ? evalNode(rt, cp.root!, [], itemId) : evalRollup(rt, cp, itemId);
    } finally {
      rt.active.delete(key);
    }
    rt.memo.set(key, { value, cost: rt.steps - steps0, alloc: rt.alloc - alloc0 });
    return value;
  } finally {
    rt.nest--;
  }
}

function evalRollup(rt: Rt, cp: CompiledProperty, itemId: string): Value {
  const { relation, target, fn, reverse } = cp.rollup!;
  step(rt);
  if (reverse === true && rt.host.getReferrers === undefined) return fail('internal', 'This device cannot read the items that link here');
  const computed = target.kind === 'formula' || target.kind === 'rollup';
  const pushed = reverse !== true && !computed && fn !== 'count' && target.kind !== 'relation' && rt.host.getRelatedValues !== undefined
    ? rt.host.getRelatedValues(itemId, relation, target, LIMITS.maxFanout + 1) : null;
  const ids = pushed !== null ? pushed : reverse === true ? rt.host.getReferrers!(itemId, relation, LIMITS.maxFanout + 1) : rt.host.getRelated(itemId, relation);
  if (ids === undefined) return fn === 'count' || fn === 'sum' || fn === 'percent_checked' ? 0 : fn === 'unique' ? [] : null;
  if (!Array.isArray(ids)) return fail('bad-value', `"${relation.name}" does not hold a list`);
  if (ids.length > LIMITS.maxFanout) return fail('fanout', `A rollup aggregates at most ${LIMITS.maxFanout} related items (this one reads ${ids.length}${pushed !== null || reverse === true ? ' or more' : ''})`);
  if (fn === 'count') { stepN(rt, ids.length); return ids.length; }
  if (pushed !== null) stepN(rt, ids.length);
  let count = 0;
  let acc = 0;
  let best: number | null = null;
  let checked = 0;
  const seen = new Set<Value>();
  for (let i = 0; i < ids.length; i++) {
    let v: Value | typeof MISSING;
    if (pushed !== null) v = coerce(target, ids[i], true);
    else {
      const id = ids[i] as unknown;
      if (typeof id !== 'string') return fail('bad-value', `"${relation.name}" does not hold a list of item IDs`);
      // readStored charges the step for a stored target; a computed target charges its own steps, plus one for the visit.
      if (computed) { step(rt); v = evalProp(rt, target, id); } else v = readStored(rt, target, id, true);
    }
    if (v === MISSING) continue; // a deleted target (a tombstone) is skipped
    count++;
    switch (fn) {
      case 'sum': case 'average': if (typeof v === 'number') acc = finite(acc + v); break;
      case 'min': case 'earliest': if (typeof v === 'number' && (best === null || v < best)) best = v; break;
      case 'max': case 'latest': if (typeof v === 'number' && (best === null || v > best)) best = v; break;
      case 'percent_checked': if (v === true) checked++; break;
      case 'unique': seen.add(v as Value); break;
      default: break;
    }
  }
  switch (fn) {
    case 'sum': return acc;
    case 'average': return count === 0 ? null : finite(acc / count);
    case 'min': case 'max': case 'earliest': case 'latest': return best;
    case 'percent_checked': return count === 0 ? 0 : finite((checked / count) * 100);
    case 'unique': return [...seen];
    default: return count;
  }
}

function cmp(o: string, l: Value, r: Value): boolean {
  switch (o) {
    case '==': return l === r;
    case '!=': return l !== r;
    case '<': return (l as number) < (r as number);
    case '<=': return (l as number) <= (r as number);
    case '>': return (l as number) > (r as number);
    default: return (l as number) >= (r as number);
  }
}

function offsetAt(rt: Rt, ms: number): number {
  const f = rt.host.utcOffsetMinutes;
  if (f === undefined) return 0;
  const o = f.call(rt.host, ms);
  if (typeof o !== 'number' || !Number.isFinite(o) || Math.abs(o) > 1440) return fail('range', 'The time-zone offset is out of range');
  return o;
}

function evalNode(rt: Rt, n: RNode, env: Value[], itemId: string): Value {
  step(rt);
  if (++rt.nest > LIMITS.maxEvalNesting) fail('depth', 'The evaluation is nested too deeply');
  const v = evalNodeInner(rt, n, env, itemId);
  rt.nest--;
  return v;
}

function evalNodeInner(rt: Rt, n: RNode, env: Value[], itemId: string): Value {
  switch (n.op) {
    case 'const': return n.v;
    case 'var': return env[n.idx];
    case 'prop': return evalProp(rt, n.cp, itemId);
    case 'list': {
      const out: Value[] = [];
      for (const x of n.items) out.push(evalNode(rt, x, env, itemId));
      return out;
    }
    case 'neg': { const v = evalNode(rt, n.x, env, itemId); return v === null ? null : finite(-(v as number)); }
    // A null condition counts as false everywhere (PD-245 null semantics).
    case 'not': return evalNode(rt, n.x, env, itemId) !== true;
    case 'and': return evalNode(rt, n.l, env, itemId) === true && evalNode(rt, n.r, env, itemId) === true;
    case 'or': return evalNode(rt, n.l, env, itemId) === true || evalNode(rt, n.r, env, itemId) === true;
    case 'if': return evalNode(rt, n.c, env, itemId) === true ? evalNode(rt, n.a, env, itemId) : evalNode(rt, n.b, env, itemId);
    case 'bin': {
      const l = evalNode(rt, n.l, env, itemId);
      const r = evalNode(rt, n.r, env, itemId);
      if (l === null || r === null) return null;
      switch (n.o) {
        case '+': return finite((l as number) + (r as number));
        case '-': return finite((l as number) - (r as number));
        case '*': return finite((l as number) * (r as number));
        case '/': if (r === 0) return fail('div-zero', 'Division by zero'); return finite((l as number) / (r as number));
        case '%': if (r === 0) return fail('div-zero', 'Division by zero'); return finite((l as number) % (r as number));
        default: return cmp(n.o, l, r);
      }
    }
    case 'map': case 'filter': {
      const list = evalNode(rt, n.list, env, itemId) as Value[];
      const out: Value[] = [];
      const saved = env[n.slot];
      for (let i = 0; i < list.length; i++) {
        step(rt);
        env[n.slot] = list[i];
        const v = evalNode(rt, n.body, env, itemId);
        if (n.op === 'map') out.push(v); else if (v === true) out.push(list[i]);
      }
      env[n.slot] = saved;
      return out;
    }
    case 'call': return evalCall(rt, n, env, itemId);
  }
}

function evalCall(rt: Rt, n: Extract<RNode, { op: 'call' }>, env: Value[], itemId: string): Value {
  const a: Value[] = [];
  for (const x of n.args) a.push(evalNode(rt, x, env, itemId));
  switch (n.fn) {
    case 'concat': {
      let s = '';
      for (const v of a) {
        if (v !== null) s += typeof v === 'number' ? String(v) : txt(v);
        if (s.length > LIMITS.maxResultBytes) fail('size', 'The text is too large');
      }
      charge(rt, s.length);
      return s;
    }
    case 'contains': {
      const x = a[0];
      if (Array.isArray(x)) { stepN(rt, x.length); return x.includes(a[1]); }
      const hay = txt(x);
      stepN(rt, (hay.length >> 8) + 1);
      return hay.includes(txt(a[1]));
    }
    case 'length': return Array.isArray(a[0]) ? a[0].length : txt(a[0]).length;
    case 'round': {
      const x = a[0];
      if (x === null) return null;
      const d = a[1] === undefined ? 0 : a[1];
      if (d === null) return null;
      if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 15) return fail('range', 'round() digits must be a whole number from 0 to 15');
      const f = 10 ** d;
      return finite(Math.round((x as number) * f) / f);
    }
    case 'now': return rt.now;
    case 'today': {
      const off = offsetAt(rt, rt.now) * 60_000;
      return Math.floor((rt.now + off) / DAY_MS) * DAY_MS - off;
    }
    case 'dateAdd': {
      const d = a[0];
      const k = a[1];
      if (d === null || k === null) return null;
      if (!Number.isInteger(k) || Math.abs(k as number) > 1_000_000) return fail('range', 'dateAdd() needs a whole amount within one million');
      const unit = n.unit;
      const out = unit === 'months' ? addMonths(d as number, k as number) : unit === 'years' ? addMonths(d as number, (k as number) * 12) : (d as number) + (k as number) * UNIT_MS[unit!];
      if (!Number.isFinite(out) || Math.abs(out) > MAX_DATE_MS) return fail('range', 'The date is out of range');
      return out;
    }
    case 'dateBetween': {
      const x = a[0];
      const y = a[1];
      if (x === null || y === null) return null;
      const unit = n.unit;
      if (unit === 'months') return monthsBetween(x as number, y as number);
      if (unit === 'years') return Math.trunc(monthsBetween(x as number, y as number) / 12);
      return Math.trunc(((x as number) - (y as number)) / UNIT_MS[unit!]);
    }
    case 'formatDate': {
      if (a[0] === null) return null;
      const off = offsetAt(rt, a[0] as number);
      if (Math.abs((a[0] as number) + off * 60_000) > MAX_DATE_MS) return fail('range', 'The date is out of range');
      const s = formatDate(a[0] as number, txt(a[1]), off);
      charge(rt, s.length);
      return s;
    }
    case 'sum': {
      const xs = a[0] as Value[];
      stepN(rt, xs.length);
      let s = 0;
      for (const v of xs) if (typeof v === 'number') s = finite(s + v);
      return s;
    }
    case 'min': case 'max': {
      const xs: Value[] = n.args.length === 1 && Array.isArray(a[0]) ? (a[0] as Value[]) : a;
      stepN(rt, xs.length);
      let best: number | null = null;
      for (const v of xs) if (typeof v === 'number' && (best === null || (n.fn === 'min' ? v < best : v > best))) best = v;
      return best;
    }
    case 'count': return (a[0] as Value[]).length;
    case 'unique': {
      const xs = a[0] as Value[];
      stepN(rt, xs.length);
      return [...new Set<Value>(xs)];
    }
    case 'join': {
      const sep = txt(a[1]);
      const xs = a[0] as Value[];
      stepN(rt, xs.length);
      let s = '';
      for (let i = 0; i < xs.length; i++) {
        if (i > 0) s += sep;
        s += txt(xs[i]);
        if (s.length > LIMITS.maxResultBytes) fail('size', 'The text is too large');
      }
      charge(rt, s.length);
      return s;
    }
  }
}

/**
 * Evaluate one property of one item. Never throws: a limit breach, a bad stored value or a host failure is a typed error result.
 * The evaluation reads `host.now()` once, so every `now()` and `today()` in it agrees.
 */
export function evaluateProperty(host: FormulaHost, property: CompiledProperty, itemId: string, options?: EvalOptions): EvalResult {
  const rt: Rt = { steps: 0, alloc: 0, nest: 0, now: 0, host, memo: options?.memo ?? new Map(), active: new Set() };
  try {
    if (property.volatile) {
      const now = host.now();
      if (typeof now !== 'number' || !Number.isFinite(now) || Math.abs(now) > MAX_DATE_MS) fail('range', 'The host clock is out of range');
      rt.now = now;
    }
    const value = evalProp(rt, property, itemId);
    const budget = { left: LIMITS.maxResultBytes };
    valueSize(value, budget);
    if (budget.left < 0) fail('size', `The result is larger than ${LIMITS.maxResultBytes} bytes`);
    return { ok: true, value, type: property.ty, steps: rt.steps };
  } catch (e) {
    if (e instanceof Abort) return { ok: false, error: e.error, steps: rt.steps };
    if (e instanceof RangeError) return { ok: false, error: { code: 'depth', message: 'The evaluation exhausted the call stack' }, steps: rt.steps };
    return { ok: false, error: { code: 'internal', message: e instanceof Error ? e.message : 'unknown failure' }, steps: rt.steps };
  }
}
