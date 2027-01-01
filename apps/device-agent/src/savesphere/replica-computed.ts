import { Schema, compileSchema, createMemo, evaluateProperty } from '@dude-devtools/savesphere-formula';
import type { CompiledProperty, FormulaHost, Ty, TypeDef, Value } from '@dude-devtools/savesphere-formula';
import { defaultPropertyConfig, isComputedPropertyKind, itemTypeRowId, sanitizePropertyConfig, toFormulaTypeDefs } from '@dude-devtools/savesphere';
import type { BridgeDefinition, ComputedResult, ComputedResultType, PropertyDefKind, QueryPropertyDef } from '@dude-devtools/savesphere';
import { allRows } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';

/**
 * Computed properties on the Agent replica (32-SS5, Milestone 1013, PD-245, PD-246). A formula or rollup is NEVER stored on a replica: it is evaluated at read time from the property values this device holds,
 * with the same portable engine as the Hub (`@dude-devtools/savesphere-formula`), over a `FormulaHost` that reads the replica's `item_properties`. One memo per request (a page or a scan) and a clock that is
 * fixed for the evaluator's life, exactly as the Hub's evaluator (`computed-columns.ts`), so the same data gives the same value on both.
 *
 * The schema (every live definition compiled once, with each computed property's result type and volatility for the query model) is cached under a cheap fingerprint of `property_defs`, so a page does not
 * recompile it. A definition that does not compile has no result type: a filter over it is refused as `computed-unresolved` and its cells are the typed `broken` error, never a guess.
 */

export interface ReplicaComputedSchema {
  fingerprint: string;
  compiled: Map<string, CompiledProperty>;
  /** The live definitions as the query model reads them (a computed one with its result type and volatility; absent result type: it did not compile). */
  queryDefs: QueryPropertyDef[];
}

export interface ReplicaComputedEvaluator {
  /** The computed value of one property of one item (the request's memo is shared by every call). */
  computedValue(itemId: string, propertyId: string): ComputedResult;
  /** Whether the property belongs to the type of the item (a computed property of another type has no value to show). */
  appliesTo(itemId: string, propertyId: string): boolean;
}

const RESULT_TYPE: Record<Ty['t'], ComputedResultType | undefined> = { number: 'number', text: 'text', boolean: 'checkbox', date: 'date', list: 'list', never: undefined };

const parseJson = (text: unknown): unknown => {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text) as unknown; } catch { return null; }
};

interface DefRow { id: string; type_id: string; name: string; kind: PropertyDefKind; config: string; position: number }

/** The live (not soft-deleted, not a conflict copy) definitions of every type. */
export function loadLiveDefinitions(db: Db): BridgeDefinition[] {
  return allRows<DefRow>(db.prepare('SELECT id, type_id, name, kind, config, position FROM property_defs WHERE deleted_at IS NULL AND conflict_of IS NULL ORDER BY position, id')).map((r) => ({
    id: r.id, typeId: r.type_id, name: r.name, kind: r.kind, config: sanitizePropertyConfig(r.kind, parseJson(r.config)) ?? defaultPropertyConfig(r.kind), position: r.position,
  }));
}

/** The engine's type definitions, with an empty type for every relation target that has no definition (a type with no property is still a type). */
function engineTypes(defs: readonly BridgeDefinition[]): TypeDef[] {
  const types = toFormulaTypeDefs(defs) as TypeDef[];
  const known = new Set(types.map((type) => type.id));
  for (const type of [...types]) {
    for (const prop of type.props) {
      if (prop.kind === 'relation' && typeof prop.targetType === 'string' && !known.has(prop.targetType)) { known.add(prop.targetType); types.push({ id: prop.targetType, props: [] }); }
    }
  }
  return types;
}

export function compileReplicaSchema(db: Db, fingerprint: string): ReplicaComputedSchema {
  const defs = loadLiveDefinitions(db);
  const compiledSchema = compileSchema(engineTypes(defs));
  const compiled = new Map<string, CompiledProperty>();
  for (const byId of (compiledSchema.schema as Schema).types.values()) for (const [id, cp] of byId) compiled.set(id, cp);
  const queryDefs: QueryPropertyDef[] = defs.map((def) => {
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
export function createComputedSchemaCache(db: Db): () => ReplicaComputedSchema {
  let state: ReplicaComputedSchema | undefined;
  const stmt = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(revision), 0) AS r, COALESCE(MAX(updated_at), '') AS u, COALESCE(SUM(deleted_at IS NOT NULL OR conflict_of IS NOT NULL), 0) AS d FROM property_defs");
  return () => {
    const fp = stmt.get() as { n: number; r: number; u: string; d: number };
    const fingerprint = `${fp.n}:${fp.r}:${fp.u}:${fp.d}`;
    if (state === undefined || state.fingerprint !== fingerprint) state = compileReplicaSchema(db, fingerprint);
    return state;
  };
}

interface RawValueRow { value_text: string | null; value_number: number | null; value_bool: number | null; value_date: string | null; value_json: string | null }

function rawOf(kind: string, row: RawValueRow): unknown {
  switch (kind) {
    case 'number': return row.value_number;
    case 'checkbox': return row.value_bool;
    case 'date': return row.value_date;
    case 'select': case 'multi-select': return parseJson(row.value_json);
    default: return row.value_text;
  }
}

/** The formula engine's host over the replica's tables: stored values by property id, relations from the relation's JSON, a set-based read for a rollup's target. The clock is fixed for the host's life. */
export function createReplicaFormulaHost(db: Db, nowMs: number): FormulaHost {
  const value = db.prepare('SELECT p.value_text, p.value_number, p.value_bool, p.value_date, p.value_json FROM items i LEFT JOIN item_properties p ON p.item_id = i.item_id AND p.property_id = ? WHERE i.item_id = ?');
  const related = db.prepare(
    `SELECT t.item_id AS tid, p.value_text, p.value_number, p.value_bool, p.value_date, p.value_json FROM json_each(?) j
     LEFT JOIN items t ON t.item_id = j.value LEFT JOIN item_properties p ON p.item_id = t.item_id AND p.property_id = ? ORDER BY j.key`,
  );
  const relation = (itemId: string, propertyId: string): string[] | undefined => {
    const row = value.get(propertyId, itemId) as RawValueRow | undefined;
    if (row === undefined) return undefined;
    const parsed = parseJson(row.value_json);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  };
  const exists = db.prepare('SELECT 1 AS x FROM items WHERE item_id = ?');
  const linking = db.prepare(
    `SELECT j.value AS target, i.item_id AS source FROM item_properties p JOIN items i ON i.item_id = p.item_id JOIN json_each(p.value_json) j
     WHERE p.property_id = ? AND COALESCE(i.type_id, 'builtin:' || i.type) = ? AND i.trashed_at IS NULL AND i.conflict_of IS NULL AND j.value <> i.item_id ORDER BY i.item_id`,
  );
  const referrers = new Map<string, Map<string, string[]>>();
  return {
    getReferrers(itemId, property, limit) {
      if (exists.get(itemId) === undefined) return undefined;
      let index = referrers.get(property.id);
      if (index === undefined) {
        index = new Map<string, string[]>();
        for (const row of linking.all(property.id, property.typeId) as unknown as Array<{ target: string; source: string }>) {
          const list = index.get(row.target);
          if (list === undefined) index.set(row.target, [row.source]); else list.push(row.source);
        }
        referrers.set(property.id, index);
      }
      return (index.get(itemId) ?? []).slice(0, limit);
    },
    getValue(itemId, property) {
      const row = value.get(property.id, itemId) as RawValueRow | undefined;
      return row === undefined ? undefined : rawOf(property.kind, row);
    },
    getRelated: (itemId, property) => relation(itemId, property.id),
    getRelatedValues(itemId, rel, target, limit) {
      const ids = relation(itemId, rel.id);
      if (ids === undefined) return undefined;
      const rows = related.all(JSON.stringify(ids.slice(0, limit)), target.id) as unknown as Array<RawValueRow & { tid: string | null }>;
      return rows.map((row) => (row.tid === null ? undefined : rawOf(target.kind, row)));
    },
    now: () => nowMs,
  };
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

/** An evaluator for one request: its own host, clock and memo. */
export function createReplicaEvaluator(db: Db, schema: ReplicaComputedSchema, nowMs: number): ReplicaComputedEvaluator {
  const host = createReplicaFormulaHost(db, nowMs);
  const memo = createMemo();
  const typeOf = db.prepare('SELECT type, type_id FROM items WHERE item_id = ?');
  const types = new Map<string, string | null>();
  const typeRowOf = (itemId: string): string | null => {
    if (types.has(itemId)) return types.get(itemId) ?? null;
    const row = typeOf.get(itemId) as { type: string; type_id: string | null } | undefined;
    const value = row === undefined ? null : itemTypeRowId({ type: row.type, typeId: row.type_id }) ?? `builtin:${row.type}`;
    types.set(itemId, value);
    return value;
  };
  const appliesTo = (itemId: string, propertyId: string): boolean => { const cp = schema.compiled.get(propertyId); return cp !== undefined && typeRowOf(itemId) === cp.typeId; };
  return {
    appliesTo,
    computedValue(itemId, propertyId) {
      const cp = schema.compiled.get(propertyId);
      if (cp === undefined) return { ok: false, code: 'broken', message: 'This property could not be evaluated: its definition does not compile.' };
      if (typeRowOf(itemId) !== cp.typeId) return { ok: true, value: null };
      return toComputedResult(cp.ty, evaluateProperty(host, cp, itemId, { memo }));
    },
  };
}
