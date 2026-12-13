// An in-memory FormulaHost for tests: the stand-in for the Agent replica, the web read cache and the Android host's property cache.
import { compileSchema, evaluateProperty } from '../index.js';
import type { CompiledProperty, EvalResult, FormulaHost, PropertyDef, Value } from '../index.js';

export interface ItemRec {
  id: string;
  /** Stored non-relation values by property ID (raw, as the Hub stores them). */
  v: Record<string, unknown>;
  /** Relation targets by property ID. */
  r: Record<string, string[]>;
}

export const NOW = Date.UTC(2026, 11, 13, 10, 30, 0);

export class MemoryHost implements FormulaHost {
  items = new Map<string, ItemRec>();
  clock = NOW;
  offset: number | undefined;
  reads = 0;
  constructor(items: Iterable<ItemRec> = []) { for (const i of items) this.items.set(i.id, i); }
  add(i: ItemRec): this { this.items.set(i.id, i); return this; }
  getValue(itemId: string, prop: CompiledProperty): unknown {
    this.reads++;
    const it = this.items.get(itemId);
    if (it === undefined) return undefined;
    return Object.hasOwn(it.v, prop.id) ? it.v[prop.id] : null;
  }
  getRelated(itemId: string, prop: CompiledProperty): readonly string[] | undefined {
    this.reads++;
    const it = this.items.get(itemId);
    if (it === undefined) return undefined;
    return Object.hasOwn(it.r, prop.id) ? it.r[prop.id] : [];
  }
  now(): number { return this.clock; }
  utcOffsetMinutes(): number { return this.offset ?? 0; }
}

export const BASE_PROPS: PropertyDef[] = [
  { id: 's', name: 'S', kind: 'text' }, { id: 'n', name: 'N', kind: 'number' }, { id: 'd', name: 'D', kind: 'date' },
  { id: 'c', name: 'C', kind: 'checkbox' }, { id: 'tags', name: 'Tags', kind: 'multi-select' }, { id: 'sel', name: 'Sel', kind: 'select' },
  { id: 'rel', name: 'Rel', kind: 'relation', targetType: 't' },
];

export type Outcome = { ok: true; value: Value } | { ok: false; code: string; pos?: number; message: string };

/** Compile one formula on a type `t` with BASE_PROPS (plus `extra`) and evaluate it on item `i1` holding `values`. */
export function run(expr: string, values: Record<string, unknown> = {}, extra: PropertyDef[] = [], host?: MemoryHost): Outcome {
  const c = compileSchema([{ id: 't', props: [...BASE_PROPS, ...extra, { id: 'f', name: 'F', kind: 'formula', expr }] }]);
  if (!c.ok) {
    const e = c.errors.find((x) => x.prop === 'f') ?? c.errors[0];
    return { ok: false, code: e.code, message: e.message, ...(e.pos === undefined ? {} : { pos: e.pos }) };
  }
  const h = host ?? new MemoryHost();
  if (!h.items.has('i1')) h.add({ id: 'i1', v: values, r: {} });
  const r: EvalResult = evaluateProperty(h, c.schema.get('t', 'f')!, 'i1');
  return r.ok ? { ok: true, value: r.value } : { ok: false, code: r.error.code, message: r.error.message, ...(r.error.pos === undefined ? {} : { pos: r.error.pos }) };
}
