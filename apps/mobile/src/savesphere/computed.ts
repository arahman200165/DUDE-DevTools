import { LIMITS, compileSchema, createMemo, evaluateProperty } from '@dude-devtools/savesphere-formula';
import type { CompiledProperty, FormulaHost, Ty, TypeDef, Value } from '@dude-devtools/savesphere-formula';
import { toFormulaTypeDefs } from '@dude-devtools/savesphere/formula-bridge';
import type { BridgeDefinition } from '@dude-devtools/savesphere/formula-bridge';
import type { ComputedResult, ComputedResultType, QueryPropertyDef } from '@dude-devtools/savesphere/query-model';
import { defaultPropertyConfig, isComputedPropertyKind, itemTypeRowId, sanitizePropertyConfig } from '@dude-devtools/savesphere/structure';
import type { PropertyDefKind } from '@dude-devtools/savesphere/structure';
import type { SqlConnection } from '../storage/sql';

/**
 * Computed properties on the Android replica (32-SS5, Milestone 1013, PD-245, PD-246). A formula or rollup is NEVER stored: it is evaluated at read time from the property values this device holds, with the same
 * portable engine as the Hub and the Agent replica (`@dude-devtools/savesphere-formula`, pure TypeScript, no Node API, so it runs in the app's JavaScript runtime).
 *
 * The engine is synchronous and the Android SQLite port is asynchronous, so a request PRELOADS what the evaluation can read: the stored values of every property the computed properties depend on (their
 * transitive dependencies, relations and rollup targets included) for the root items, and, level by level to the rollup depth limit, for the items their relations point at. The host then answers from those
 * maps and never touches SQLite. A rollup reaches at most 1,000 related items per item (an engine limit) and three levels (a checker limit), so the preload is bounded by the candidate cap times a small
 * constant. One memo and one fixed clock per request, so the same data gives the same value as the Hub and the Agent.
 *
 * The schema (every live definition compiled once, with each computed property's result type and volatility for the query model) is cached under a cheap fingerprint of `property_defs`.
 */

export interface ComputedSchema {
  fingerprint: string;
  compiled: Map<string, CompiledProperty>;
  /** The live definitions as the query model reads them (a computed one with its result type and volatility; absent result type: it did not compile). */
  queryDefs: QueryPropertyDef[];
}

export interface ComputedEvaluator {
  /** The computed value of one property of one item (the request's memo is shared by every call). */
  computedValue(itemId: string, propertyId: string): ComputedResult;
  /** Whether the property belongs to the type of the item (a computed property of another type has no value to show). */
  appliesTo(itemId: string, propertyId: string): boolean;
}

const RESULT_TYPE: Record<Ty['t'], ComputedResultType | undefined> = { number: 'number', text: 'text', boolean: 'checkbox', date: 'date', list: 'list', never: undefined };
/** The rollup depth limit of the checker, plus one level for the root items themselves. */
const PRELOAD_LEVELS = 4;
/** SQLite's default bound-variable limit is 999 on older builds; a JSON array argument has none, but batches stay moderate for the bridge. */
const BATCH = 2000;

const parseJson = (text: unknown): unknown => {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text) as unknown; } catch { return null; }
};

interface DefRow { id: string; type_id: string; name: string; kind: PropertyDefKind; config: string; position: number }

/** The live (not soft-deleted, not a conflict copy) definitions of every type. */
export async function loadLiveDefinitions(db: SqlConnection): Promise<BridgeDefinition[]> {
  return (await db.all<DefRow>('SELECT id, type_id, name, kind, config, position FROM property_defs WHERE deleted_at IS NULL AND conflict_of IS NULL ORDER BY position, id')).map(r => ({
    id: r.id, typeId: r.type_id, name: r.name, kind: r.kind, config: sanitizePropertyConfig(r.kind, parseJson(r.config)) ?? defaultPropertyConfig(r.kind), position: r.position,
  }));
}

/** The engine's type definitions, with an empty type for every relation target that has no definition (a type with no property is still a type). */
function engineTypes(defs: readonly BridgeDefinition[]): TypeDef[] {
  const types = toFormulaTypeDefs(defs) as TypeDef[];
  const known = new Set(types.map(type => type.id));
  for (const type of [...types]) {
    for (const prop of type.props) {
      if (prop.kind === 'relation' && typeof prop.targetType === 'string' && !known.has(prop.targetType)) { known.add(prop.targetType); types.push({ id: prop.targetType, props: [] }); }
    }
  }
  return types;
}

export function compileComputedSchema(defs: readonly BridgeDefinition[], fingerprint: string): ComputedSchema {
  const compiledSchema = compileSchema(engineTypes(defs));
  const compiled = new Map<string, CompiledProperty>();
  for (const byId of compiledSchema.schema.types.values()) for (const [id, cp] of byId) compiled.set(id, cp);
  const queryDefs: QueryPropertyDef[] = defs.map(def => {
    const base: QueryPropertyDef = { id: def.id, kind: def.kind, config: def.config };
    if (!isComputedPropertyKind(def.kind)) return base;
    const cp = compiled.get(def.id);
    if (cp === undefined) return base;
    const resultType = RESULT_TYPE[cp.ty.t];
    return resultType === undefined ? base : { ...base, resultType, volatile: cp.volatile };
  });
  return { fingerprint, compiled, queryDefs };
}

/** A schema holder that recompiles only when `property_defs` changed (a count, the revision sum, the newest update and the soft-delete count). */
export function createComputedSchemaCache(db: SqlConnection): () => Promise<ComputedSchema> {
  let state: ComputedSchema | undefined;
  return async () => {
    const fp = await db.first<{ n: number; r: number; u: string; d: number }>(
      "SELECT COUNT(*) AS n, COALESCE(SUM(revision), 0) AS r, COALESCE(MAX(updated_at), '') AS u, COALESCE(SUM(deleted_at IS NOT NULL OR conflict_of IS NOT NULL), 0) AS d FROM property_defs",
    );
    const fingerprint = `${fp?.n ?? 0}:${fp?.r ?? 0}:${fp?.u ?? ''}:${fp?.d ?? 0}`;
    if (state === undefined || state.fingerprint !== fingerprint) state = compileComputedSchema(await loadLiveDefinitions(db), fingerprint);
    return state;
  };
}

/** The property ids (stored and computed) a set of computed properties can read, transitively: dependencies, rollup relations and rollup targets. */
export function dependencyClosure(schema: ComputedSchema, computedIds: Iterable<string>): { plain: Set<string>; relations: Set<string>; reverse: Map<string, string>; hasRollup: boolean } {
  const seen = new Set<string>();
  const plain = new Set<string>();
  const relations = new Set<string>();
  /** Relations read backwards by a reverse rollup: relation property id to the type that owns it. */
  const reverse = new Map<string, string>();
  let hasRollup = false;
  const stack = [...computedIds];
  const visit = (id: string): void => { if (!seen.has(id)) { seen.add(id); stack.push(id); } };
  for (const id of stack) seen.add(id);
  while (stack.length > 0) {
    const id = stack.pop() as string;
    const cp = schema.compiled.get(id);
    if (cp === undefined) continue;
    if (cp.kind === 'formula' || cp.kind === 'rollup') {
      for (const dep of cp.dependencies) visit(dep.id);
      if (cp.rollup !== undefined) {
        hasRollup = true;
        if (cp.rollup.reverse === true) reverse.set(cp.rollup.relation.id, cp.rollup.relation.typeId);
        else relations.add(cp.rollup.relation.id);
        visit(cp.rollup.relation.id);
        visit(cp.rollup.target.id);
      }
    } else {
      plain.add(cp.id);
      if (cp.kind === 'relation') relations.add(cp.id);
    }
  }
  return { plain, relations, reverse, hasRollup };
}

interface RawValueRow { item_id: string; property_id: string; value_text: string | null; value_number: number | null; value_bool: number | null; value_date: string | null; value_json: string | null }

function rawOf(kind: string, row: RawValueRow): unknown {
  switch (kind) {
    case 'number': return row.value_number;
    case 'checkbox': return row.value_bool;
    case 'date': return row.value_date;
    case 'select': case 'multi-select': case 'relation': return parseJson(row.value_json);
    default: return row.value_text;
  }
}

/** What the formula host reads: the type row of every item it may ask about (an item that is not here does not exist) and the raw stored values by item and property. */
export interface FormulaData {
  typeRows: Map<string, string | null>;
  values: Map<string, Map<string, unknown>>;
  /** For reverse rollups: relation property id, then target item id, to the live items that link to it. */
  referrers?: Map<string, Map<string, string[]>>;
}

/**
 * Reads the data an evaluation of `computedIds` over `rootIds` can reach: the type rows and the stored values of the dependency closure for the roots, then for the items the relations point at, to the rollup depth.
 * An item with no row stays absent from `typeRows` (the engine reports a missing item as such).
 */
export async function loadFormulaData(db: SqlConnection, schema: ComputedSchema, rootIds: readonly string[], computedIds: Iterable<string>): Promise<FormulaData> {
  const data: FormulaData = { typeRows: new Map(), values: new Map(), referrers: new Map() };
  const { plain, relations, reverse, hasRollup } = dependencyClosure(schema, computedIds);
  const propertyIds = JSON.stringify([...plain]);
  for (const [relationId, typeId] of reverse) {
    const index = new Map<string, string[]>();
    for (const row of await db.all<{ target: string; source: string }>(
      `SELECT j.value AS target, i.item_id AS source FROM item_properties p JOIN items i ON i.item_id = p.item_id JOIN json_each(p.value_json) j
       WHERE p.property_id = ? AND COALESCE(i.type_id, 'builtin:' || i.type) = ? AND i.trashed_at IS NULL AND i.conflict_of IS NULL AND j.value <> i.item_id ORDER BY i.item_id`,
      relationId, typeId,
    )) {
      const list = index.get(row.target);
      if (list === undefined) index.set(row.target, [row.source]); else list.push(row.source);
    }
    data.referrers!.set(relationId, index);
  }
  let frontier = [...new Set(rootIds)];
  for (let level = 0; level < PRELOAD_LEVELS && frontier.length > 0; level++) {
    const next = new Set<string>();
    for (let at = 0; at < frontier.length; at += BATCH) {
      const batch = frontier.slice(at, at + BATCH);
      const ids = JSON.stringify(batch);
      for (const row of await db.all<{ item_id: string; type: string; type_id: string | null }>('SELECT item_id, type, type_id FROM items WHERE item_id IN (SELECT value FROM json_each(?))', ids)) {
        data.typeRows.set(row.item_id, itemTypeRowId({ type: row.type, typeId: row.type_id }) ?? `builtin:${row.type}`);
      }
      for (const index of data.referrers!.values()) {
        for (const id of batch) for (const source of (index.get(id) ?? []).slice(0, LIMITS.maxFanout + 1)) if (!data.typeRows.has(source)) next.add(source);
      }
      if (plain.size === 0) continue;
      for (const row of await db.all<RawValueRow>(
        `SELECT item_id, property_id, value_text, value_number, value_bool, value_date, value_json FROM item_properties
         WHERE item_id IN (SELECT value FROM json_each(?)) AND property_id IN (SELECT value FROM json_each(?))`,
        ids, propertyIds,
      )) {
        const def = schema.compiled.get(row.property_id);
        if (def === undefined) continue;
        const byProperty = data.values.get(row.item_id) ?? new Map<string, unknown>();
        byProperty.set(row.property_id, rawOf(def.kind, row));
        data.values.set(row.item_id, byProperty);
        if (hasRollup && relations.has(row.property_id)) {
          const targets = byProperty.get(row.property_id);
          if (Array.isArray(targets)) for (const target of targets) if (typeof target === 'string' && !data.typeRows.has(target)) next.add(target);
        }
      }
    }
    frontier = [...next].filter(id => !data.typeRows.has(id));
  }
  return data;
}

/** The engine's value as the wire carries it: a date is an ISO instant, never epoch milliseconds. */
export function toComputedResult(ty: Ty, result: ReturnType<typeof evaluateProperty>): ComputedResult {
  if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message.slice(0, 500) };
  const dateOf = (v: Value): Value => {
    if (typeof v !== 'number') return v;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  };
  const v = result.value;
  if (ty.t === 'date') return { ok: true, value: dateOf(v) as string | null };
  if (ty.t === 'list') {
    const list = Array.isArray(v) ? v : [];
    return { ok: true, value: (ty.of.t === 'date' ? list.map(dateOf) : list) as Array<string | number | boolean | null> };
  }
  return { ok: true, value: v as string | number | boolean | null };
}

/** The formula engine's host over preloaded data: stored values by property id, relations from the relation's list, the clock fixed for the host's life. */
export function createFormulaHost(data: FormulaData, nowMs: number): FormulaHost {
  const relation = (itemId: string, propertyId: string): string[] | undefined => {
    if (!data.typeRows.has(itemId)) return undefined;
    const value = data.values.get(itemId)?.get(propertyId);
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
  };
  return {
    getReferrers(itemId, property, limit) {
      return data.typeRows.has(itemId) ? (data.referrers?.get(property.id)?.get(itemId) ?? []).slice(0, limit) : undefined;
    },
    getValue(itemId, property) {
      if (!data.typeRows.has(itemId)) return undefined;
      const byProperty = data.values.get(itemId);
      return byProperty !== undefined && byProperty.has(property.id) ? byProperty.get(property.id) : null;
    },
    getRelated: (itemId, property) => relation(itemId, property.id),
    getRelatedValues(itemId, rel, target, limit) {
      const ids = relation(itemId, rel.id);
      if (ids === undefined) return undefined;
      return ids.slice(0, limit).map(id => (data.typeRows.has(id) ? (data.values.get(id)?.get(target.id) ?? null) : undefined));
    },
    now: () => nowMs,
  };
}

/** An evaluator for one request over preloaded data: its own host, clock and memo. */
export function createEvaluator(schema: ComputedSchema, data: FormulaData, nowMs: number): ComputedEvaluator {
  const host = createFormulaHost(data, nowMs);
  const memo = createMemo();
  const appliesTo = (itemId: string, propertyId: string): boolean => { const cp = schema.compiled.get(propertyId); return cp !== undefined && data.typeRows.get(itemId) === cp.typeId; };
  return {
    appliesTo,
    computedValue(itemId, propertyId) {
      const cp = schema.compiled.get(propertyId);
      if (cp === undefined) return { ok: false, code: 'broken', message: 'This property could not be evaluated: its definition does not compile.' };
      if (data.typeRows.get(itemId) !== cp.typeId) return { ok: true, value: null };
      return toComputedResult(cp.ty, evaluateProperty(host, cp, itemId, { memo }));
    },
  };
}
