// The interpreter. Walks the checked tree only; a formula cannot reach any host object, prototype or function.
import type { CProp, RNode, Schema } from './compile.ts';
import { Abort, LIMITS, fail } from './types.ts';
import type { EvalResult, Ty, Value } from './types.ts';

/** Where stored values come from: the Hub's SQLite, the Agent replica or the Android host. Raw values as stored. */
export interface DataSource {
  /** The stored value of a non-relation property: string (text, select, url, date as ISO text), number, 0/1 or boolean (checkbox), string[] (multi-select); undefined when the item does not exist; null when empty. */
  getValue(itemId: string, prop: CProp): unknown;
  /** Target item IDs of a relation property; undefined when the item does not exist. */
  getRelated(itemId: string, prop: CProp): readonly string[] | undefined;
  /**
   * Optional set-based read for a rollup over a stored target property: the raw stored value of `target` for every item `relation` points to
   * (undefined entries are deleted targets), at most `limit` of them; undefined when the item does not exist. The Hub implements it as one SQL join.
   */
  getRelatedValues?(itemId: string, relation: CProp, target: CProp, limit: number): readonly unknown[] | undefined;
}

export interface MemoEntry { value: Value; cost: number }
/** A computed-value memo. A hit charges the steps the original computation cost, so the outcome of an item does not depend on evaluation order. */
export type Memo = Map<string, MemoEntry>;

export interface EvalOptions {
  /** Epoch milliseconds returned by now() and truncated by today(). Fixed for the whole evaluation. */
  now: number;
  memo?: Memo;
}

interface Rt {
  steps: number;
  alloc: number;
  now: number;
  src: DataSource;
  memo: Memo;
  active: Set<string>;
}

const DAY = 86_400_000;
const UNIT_MS: Record<string, number> = { minutes: 60_000, hours: 3_600_000, days: DAY, weeks: 7 * DAY };

function step(rt: Rt): void {
  if (++rt.steps > LIMITS.maxSteps) fail('steps', `The evaluation passed ${LIMITS.maxSteps} steps`);
}
/** Work that is proportional to a list or text length is charged as steps, so steps track CPU. */
function stepN(rt: Rt, n: number): void {
  rt.steps += n;
  if (rt.steps > LIMITS.maxSteps) fail('steps', `The evaluation passed ${LIMITS.maxSteps} steps`);
}
function charge(rt: Rt, chars: number): void {
  rt.alloc += chars;
  if (rt.alloc > LIMITS.maxAllocChars) fail('size', 'The formula built too much text');
}
function finite(n: number): number {
  if (!Number.isFinite(n)) fail('range', 'The number is out of range');
  return n === 0 ? 0 : n;
}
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

/** Reads and validates a stored value. For an item that does not exist: `[]`/empty, or MISSING when `orMissing` is set (a rollup skips tombstones). */
function readStored(rt: Rt, cp: CProp, itemId: string, orMissing = false): Value | typeof MISSING {
  step(rt);
  if (cp.kind === 'relation') {
    const r = rt.src.getRelated(itemId, cp);
    return r === undefined ? (orMissing ? MISSING : []) : (r as string[]);
  }
  const raw = rt.src.getValue(itemId, cp);
  return coerce(cp, raw, orMissing);
}

function coerce(cp: CProp, raw: unknown, orMissing: boolean): Value | typeof MISSING {
  if (raw === undefined && orMissing) return MISSING;
  switch (cp.kind) {
    case 'text': case 'select': case 'url':
      if (raw === null || raw === undefined) return '';
      if (typeof raw !== 'string') return fail('bad-value', `"${cp.name}" holds a ${typeof raw}, not text`);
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
      const ms = typeof raw === 'string' ? Date.parse(raw) : raw;
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return fail('bad-value', `"${cp.name}" does not hold a date`);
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

function evalProp(rt: Rt, cp: CProp, itemId: string): Value {
  if (cp.kind !== 'formula' && cp.kind !== 'rollup') return readStored(rt, cp, itemId) as Value;
  const key = `${itemId}\u0000${cp.key}`;
  const hit = rt.memo.get(key);
  if (hit !== undefined) {
    rt.steps += hit.cost;
    if (rt.steps > LIMITS.maxSteps) fail('steps', `The evaluation passed ${LIMITS.maxSteps} steps`);
    return hit.value;
  }
  if (rt.active.has(key)) return fail('cycle', `"${cp.name}" depends on itself through item ${itemId}`);
  rt.active.add(key);
  const before = rt.steps;
  let value: Value;
  try {
    value = cp.kind === 'formula' ? evalNode(rt, cp.root!, [], itemId) : evalRollup(rt, cp, itemId);
  } finally {
    rt.active.delete(key);
  }
  rt.memo.set(key, { value, cost: rt.steps - before });
  return value;
}

function evalRollup(rt: Rt, cp: CProp, itemId: string): Value {
  const { relation, target, fn } = cp.rollup!;
  step(rt);
  const computed = target.kind === 'formula' || target.kind === 'rollup';
  const pushed = !computed && fn !== 'count' && target.kind !== 'relation' && rt.src.getRelatedValues !== undefined ? rt.src.getRelatedValues(itemId, relation, target, LIMITS.maxFanout + 1) : null;
  const ids = pushed !== null ? (pushed as readonly unknown[] as readonly string[]) : rt.src.getRelated(itemId, relation);
  if (ids === undefined) return fn === 'count' || fn === 'sum' || fn === 'percent_checked' ? 0 : fn === 'unique' ? [] : null;
  if (ids.length > LIMITS.maxFanout) return fail('fanout', `A rollup aggregates at most ${LIMITS.maxFanout} related items (this one has ${ids.length}${pushed !== null ? ' or more' : ''})`);
  if (fn === 'count') { stepN(rt, ids.length); return ids.length; }
  if (pushed !== null) stepN(rt, ids.length);
  let count = 0;
  let acc = 0;
  let best: number | null = null;
  let checked = 0;
  const seen = new Set<Value>();
  for (let i = 0; i < ids.length; i++) {
    // readStored charges the step for a stored target; a computed target charges its own steps (plus one for the visit).
    const v = pushed !== null ? coerce(target, (pushed as readonly unknown[])[i], true) : computed ? (step(rt), evalProp(rt, target, ids[i]!)) : readStored(rt, target, ids[i]!, true);
    if (v === MISSING) continue; // a deleted target (tombstone) is skipped
    count++;
    switch (fn) {
      case 'sum': case 'average': if (typeof v === 'number') acc = finite(acc + v); break;
      case 'min': case 'earliest': if (typeof v === 'number' && (best === null || v < best)) best = v; break;
      case 'max': case 'latest': if (typeof v === 'number' && (best === null || v > best)) best = v; break;
      case 'percent_checked': if (v === true) checked++; break;
      case 'unique': seen.add(v as Value); break;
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

function addMonths(ms: number, months: number): number {
  const d = new Date(ms);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}
function monthsBetween(a: number, b: number): number {
  const x = new Date(a);
  const y = new Date(b);
  let m = (x.getUTCFullYear() - y.getUTCFullYear()) * 12 + (x.getUTCMonth() - y.getUTCMonth());
  const rest = (d: Date): number => (((d.getUTCDate() * 24 + d.getUTCHours()) * 60 + d.getUTCMinutes()) * 60 + d.getUTCSeconds()) * 1000 + d.getUTCMilliseconds();
  if (m > 0 && rest(x) < rest(y)) m--;
  else if (m < 0 && rest(x) > rest(y)) m++;
  return m;
}
const pad = (n: number, w: number): string => { let s = String(n); while (s.length < w) s = '0' + s; return s; };
function formatDate(ms: number, fmt: string): string {
  const d = new Date(ms);
  let out = '';
  for (let i = 0; i < fmt.length;) {
    if (fmt.startsWith('YYYY', i)) { out += pad(d.getUTCFullYear(), 4); i += 4; } else if (fmt.startsWith('MM', i)) { out += pad(d.getUTCMonth() + 1, 2); i += 2; } else if (fmt.startsWith('DD', i)) { out += pad(d.getUTCDate(), 2); i += 2; } else if (fmt.startsWith('HH', i)) { out += pad(d.getUTCHours(), 2); i += 2; } else if (fmt.startsWith('mm', i)) { out += pad(d.getUTCMinutes(), 2); i += 2; } else if (fmt.startsWith('ss', i)) { out += pad(d.getUTCSeconds(), 2); i += 2; } else { out += fmt[i]; i++; }
  }
  return out;
}

function evalNode(rt: Rt, n: RNode, env: Value[], itemId: string): Value {
  step(rt);
  switch (n.op) {
    case 'const': return n.v;
    case 'var': return env[n.idx] as Value;
    case 'prop': return evalProp(rt, n.cp, itemId);
    case 'list': {
      const out: Value[] = [];
      for (const x of n.items) out.push(evalNode(rt, x, env, itemId));
      return out;
    }
    case 'neg': { const v = evalNode(rt, n.x, env, itemId); return v === null ? null : finite(-(v as number)); }
    case 'not': return !(evalNode(rt, n.x, env, itemId) as boolean);
    case 'and': return (evalNode(rt, n.l, env, itemId) as boolean) && (evalNode(rt, n.r, env, itemId) as boolean);
    case 'or': return (evalNode(rt, n.l, env, itemId) as boolean) || (evalNode(rt, n.r, env, itemId) as boolean);
    case 'if': return (evalNode(rt, n.c, env, itemId) as boolean) ? evalNode(rt, n.a, env, itemId) : evalNode(rt, n.b, env, itemId);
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
        env[n.slot] = list[i]!;
        const v = evalNode(rt, n.body, env, itemId);
        if (n.op === 'map') out.push(v); else if (v === true) out.push(list[i]!);
      }
      env[n.slot] = saved as Value;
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
      for (const v of a) { if (v !== null) s += typeof v === 'number' ? String(v) : (v as string); if (s.length > LIMITS.maxResultBytes) fail('size', 'The text is too large'); }
      charge(rt, s.length);
      return s;
    }
    case 'contains': {
      const x = a[0]!;
      if (typeof x === 'string') { stepN(rt, (x.length >> 8) + 1); return x.includes(a[1] as string); }
      stepN(rt, (x as Value[]).length);
      return (x as Value[]).includes(a[1] as Value);
    }
    case 'length': return typeof a[0] === 'string' ? a[0].length : (a[0] as Value[]).length;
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
    case 'today': return Math.floor(rt.now / DAY) * DAY;
    case 'dateAdd': {
      const d = a[0];
      const k = a[1];
      if (d === null || k === null) return null;
      if (!Number.isInteger(k) || Math.abs(k as number) > 1_000_000) return fail('range', 'dateAdd() needs a whole amount within one million');
      const unit = n.unit!;
      const out = unit === 'months' ? addMonths(d as number, k as number) : unit === 'years' ? addMonths(d as number, (k as number) * 12) : (d as number) + (k as number) * UNIT_MS[unit]!;
      if (!Number.isFinite(out) || Math.abs(out) > 8.64e15) return fail('range', 'The date is out of range');
      return out;
    }
    case 'dateBetween': {
      const x = a[0];
      const y = a[1];
      if (x === null || y === null) return null;
      const unit = n.unit!;
      if (unit === 'months') return monthsBetween(x as number, y as number);
      if (unit === 'years') return Math.trunc(monthsBetween(x as number, y as number) / 12);
      return Math.trunc(((x as number) - (y as number)) / UNIT_MS[unit]!);
    }
    case 'formatDate': {
      if (a[0] === null) return null;
      const f = a[1] as string;
      const s = formatDate(a[0] as number, f);
      charge(rt, s.length);
      return s;
    }
    case 'sum': { stepN(rt, (a[0] as Value[]).length); let s = 0; for (const v of a[0] as Value[]) if (typeof v === 'number') s = finite(s + v); return s; }
    case 'min': case 'max': {
      const xs: Value[] = n.args.length === 1 && Array.isArray(a[0]) ? (a[0] as Value[]) : a;
      stepN(rt, xs.length);
      let best: number | null = null;
      for (const v of xs) if (typeof v === 'number' && (best === null || (n.fn === 'min' ? v < best : v > best))) best = v;
      return best;
    }
    case 'count': return (a[0] as Value[]).length;
    case 'join': {
      const sep = a[1] as string;
      const xs = a[0] as string[];
      stepN(rt, xs.length);
      let s = '';
      for (let i = 0; i < xs.length; i++) { if (i > 0) s += sep; s += xs[i]!; if (s.length > LIMITS.maxResultBytes) fail('size', 'The text is too large'); }
      charge(rt, s.length);
      return s;
    }
  }
}

export class Evaluator {
  schema: Schema;
  constructor(schema: Schema) { this.schema = schema; }

  /** Evaluate one property of one item. Never throws: a limit breach or a bad value is a typed error result. */
  evaluate(src: DataSource, cp: CProp, itemId: string, opts: EvalOptions): EvalResult {
    const rt: Rt = { steps: 0, alloc: 0, now: opts.now, src, memo: opts.memo ?? new Map(), active: new Set() };
    try {
      const value = evalProp(rt, cp, itemId);
      const budget = { left: LIMITS.maxResultBytes };
      valueSize(value, budget);
      if (budget.left < 0) fail('size', `The result is larger than ${LIMITS.maxResultBytes} bytes`);
      return { ok: true, value, type: cp.ty as Ty };
    } catch (e) {
      if (e instanceof Abort) return { ok: false, error: e.error };
      if (e instanceof RangeError) return { ok: false, error: { code: 'internal', message: 'Stack exhausted: ' + e.message } };
      return { ok: false, error: { code: 'internal', message: e instanceof Error ? e.message : 'unknown failure' } };
    }
  }

  /** Steps the last evaluate would take; used by tests and the benchmark. */
  stepsOf(src: DataSource, cp: CProp, itemId: string, opts: EvalOptions): number {
    const rt: Rt = { steps: 0, alloc: 0, now: opts.now, src, memo: opts.memo ?? new Map(), active: new Set() };
    try { evalProp(rt, cp, itemId); } catch { /* counted so far */ }
    return rt.steps;
  }
}
