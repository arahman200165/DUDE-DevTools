import { createHash } from 'node:crypto';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { Schema, compileSchema, createMemo, evaluateProperty } from '@dude-devtools/savesphere-formula';
import type { CompiledProperty, FormulaHost, FormulaMemo, Ty, Value } from '@dude-devtools/savesphere-formula';
import { groupFromKey, isComputedPropertyKind, itemTypeRowId, toFormulaTypeDefs } from '@dude-devtools/savesphere';
import type { ComputedResult, ComputedResultType, PropertyDefRecord, QueryPropertyDef } from '@dude-devtools/savesphere';
import { iso } from '../context.js';
import type { SaveSphereContext } from '../context.js';
import { loadAllLiveDefs } from './store.js';

/**
 * The Hub's materialized computed columns (32-SS5, Milestone 1011, PD-245 amendment of Milestone 1001). A deterministic formula or rollup that a saved view (or a smart collection's saved search) filters, sorts or
 * groups on gets a DERIVED column in `computed_values` (migration 0029): created when such a view is saved, dropped when no view uses it, kept current by a dependency walk, backfilled in bounded batches by the
 * `structure.recompute-formulas` queue job, rebuilt when a definition it reads changes and after a restore. It is never synced, never in the change feed and never in a backup (all three tables are scrubbed).
 *
 * Correctness rules this file owns:
 * - A column is used by a query ONLY when its state is `ready`, its `signature` equals the signature of the definitions it reads now, the maintenance queue is empty and it is not volatile. Otherwise the query
 *   runs as a candidate scan (the evaluator with the formula engine), which gives the same answer, slower.
 * - A volatile property (it reads `now()` or `today()`, directly or through others) is never materialized.
 * - Maintenance is trigger-fed: the migration's triggers write `computed_dirty` in the same transaction as every item insert/retype and every `item_properties` write, so no write path can forget. `flush` walks the
 *   dependency graph from each dirty (item, property): a formula re-evaluates on the item itself, a rollup on the item whose relation changed and on every item whose relation points at the changed item.
 *   A reverse rollup (Milestone 1097) re-evaluates on the items the relation points at; migration 0053 queues `^<relation>` for the targets a link was removed from, or whose linking item was trashed, restored or retyped.
 *   When the walk would touch too much, the affected columns are rebuilt by the backfill instead.
 * - An error result is stored as its typed code with no value, so it filters and sorts as empty (the query model's rule).
 */

export const COMPUTED_BACKFILL_BATCH = 200;
const FLUSH_DIRTY_BATCH = 500;
const FLUSH_MAX_BATCHES = 4;
const FLUSH_EVAL_MAX = 3000;
const SAFE_ID = /^[A-Za-z0-9:_-]{1,64}$/;

interface ColumnRow { property_id: string; signature: string; result_type: string; state: string; built_through: string }

export interface ComputedSchemaState {
  fingerprint: string;
  defs: PropertyDefRecord[];
  defsById: Map<string, PropertyDefRecord>;
  schema: Schema;
  compiled: Map<string, CompiledProperty>;
  /** The definitions as the query model reads them: a computed one with its result type and volatility (absent result type: it did not compile). */
  queryDefs: QueryPropertyDef[];
  /** By property read: the computed properties that read it; `via` the relation a rollup goes through, `reverse` when it is read backwards (the owners are the items the relation points at). */
  readers: Map<string, Array<{ reader: CompiledProperty; via: string | null; reverse: boolean }>>;
}

export interface ReconcileResult { created: string[]; rebuilt: string[]; dropped: string[]; pending: number }
export interface FlushResult { clean: boolean; evaluated: number; rebuilt: string[] }
export interface RecomputeStep { done: boolean; flushed: number; backfilled: number }

export interface ComputedEvaluator {
  /** The computed value of one property of one item (the page memo is shared by every call of this evaluator). */
  computedValue(itemId: string, propertyId: string): ComputedResult;
  /** Whether the property belongs to the type of the item (a computed property of another type has no value to show). */
  appliesTo(itemId: string, propertyId: string): boolean;
}

export interface ComputedColumnsService {
  schemaState(): ComputedSchemaState;
  /** The materialized SQL expressions (property id to a scalar subselect over the items alias `i`) a query may use right now. */
  materialized(): Map<string, string>;
  /** Creates, rebuilds and drops columns to match the saved views; queues the backfill when there is work. */
  reconcile(): ReconcileResult;
  /** Drains the maintenance queue (bounded); `clean` is false when work remains or it failed. Never throws. */
  flush(): FlushResult;
  /** One bounded unit of the queue job: reconcile, a flush batch, then one backfill batch of the first building column. */
  recomputeStep(): RecomputeStep;
  evaluator(nowMs: number): ComputedEvaluator;
  /** What the job needs to run again (building columns or dirty rows). */
  hasWork(): boolean;
  columns(): Array<{ propertyId: string; state: string; resultType: string; builtThrough: string; current: boolean }>;
  /** Hands the service the queue enqueue of `structure.recompute-formulas` (absent: nothing is queued and `recomputeStep` is driven by hand). */
  bindQueue(enqueue: () => void): void;
}

const RESULT_TYPE: Record<Ty['t'], ComputedResultType | undefined> = { number: 'number', text: 'text', boolean: 'checkbox', date: 'date', list: 'list', never: undefined };
const VALUE_COLUMN: Record<ComputedResultType, string> = { number: 'value_number', text: 'value_text', checkbox: 'value_bool', date: 'value_date', list: 'value_text' };

const parseJson = (text: unknown): unknown => {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text) as unknown; } catch { return null; }
};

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

/** The formula engine's host over the Hub's tables: stored values by property id, relations from the relation's JSON (and read backwards for a reverse rollup), a set-based read for a rollup's target. The clock is fixed for the host's life. */
export function createHubFormulaHost(db: Db, nowMs: number): FormulaHost {
  const value = db.prepare('SELECT p.value_text, p.value_number, p.value_bool, p.value_date, p.value_json FROM items i LEFT JOIN item_properties p ON p.item_id = i.id AND p.property_id = ? WHERE i.id = ?');
  const related = db.prepare(
    `SELECT t.id AS tid, p.value_text, p.value_number, p.value_bool, p.value_date, p.value_json FROM json_each(?) j
     LEFT JOIN items t ON t.id = j.value LEFT JOIN item_properties p ON p.item_id = t.id AND p.property_id = ? ORDER BY j.key`,
  );
  const relation = (itemId: string, propertyId: string): string[] | undefined => {
    const row = value.get(propertyId, itemId) as RawValueRow | undefined;
    if (row === undefined) return undefined;
    const parsed = parseJson(row.value_json);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  };
  const exists = db.prepare('SELECT 1 AS x FROM items WHERE id = ?');
  const linking = db.prepare(
    `SELECT j.value AS target, i.id AS source FROM item_properties p JOIN items i ON i.id = p.item_id JOIN json_each(p.value_json) j
     WHERE p.property_id = ? AND COALESCE(i.type_id, 'builtin:' || i.type) = ? AND i.trashed_at IS NULL AND i.conflict_of IS NULL AND j.value <> i.id ORDER BY i.id`,
  );
  /** Per relation property: target item to the live items that link to it; built once for the host's life. */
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

function toComputedResult(ty: Ty, result: ReturnType<typeof evaluateProperty>): ComputedResult {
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

interface CellColumns { text: string | null; number: number | null; bool: number | null; date: string | null; error: string | null }

function cellOf(type: ComputedResultType, result: ComputedResult): CellColumns {
  const cell: CellColumns = { text: null, number: null, bool: null, date: null, error: null };
  if (!result.ok) { cell.error = result.code.slice(0, 64); return cell; }
  const v = result.value;
  switch (type) {
    case 'number': if (typeof v === 'number' && Number.isFinite(v)) cell.number = v; break;
    case 'text': if (typeof v === 'string') cell.text = v; break;
    case 'checkbox': cell.bool = v === true ? 1 : 0; break;
    case 'date': if (typeof v === 'string') cell.date = v; break;
    default: cell.text = JSON.stringify(Array.isArray(v) ? v : []);
  }
  return cell;
}

export function createComputedColumns(ctx: SaveSphereContext): ComputedColumnsService {
  const { db } = ctx;
  let state: ComputedSchemaState | undefined;
  let enqueue: (() => void) | undefined;

  // ---- The compiled schema (cached by a cheap fingerprint of the definitions) ---------------------------------------------------------------------------

  function schemaState(): ComputedSchemaState {
    const fp = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(revision), 0) AS r, COALESCE(MAX(updated_at), \'\') AS u, COALESCE(SUM(deleted_at IS NOT NULL), 0) AS d FROM property_defs').get() as { n: number; r: number; u: string; d: number };
    const fingerprint = `${fp.n}:${fp.r}:${fp.u}:${fp.d}`;
    if (state !== undefined && state.fingerprint === fingerprint) return state;
    const defs = loadAllLiveDefs(db);
    const compiledSchema = compileSchema(toFormulaTypeDefs(defs));
    const compiled = new Map<string, CompiledProperty>();
    for (const byId of compiledSchema.schema.types.values()) for (const [id, cp] of byId) compiled.set(id, cp);
    const readers: ComputedSchemaState['readers'] = new Map();
    const read = (id: string, reader: CompiledProperty, via: string | null, reverse = false): void => { const list = readers.get(id) ?? []; list.push({ reader, via, reverse }); readers.set(id, list); };
    for (const cp of compiled.values()) {
      if (cp.kind === 'formula') for (const dep of cp.dependencies) read(dep.id, cp, null);
      else if (cp.kind === 'rollup' && cp.rollup !== undefined) {
        const via = cp.rollup.relation.id;
        if (cp.rollup.reverse === true) { read(via, cp, via, true); read(cp.rollup.target.id, cp, via, true); }
        else { read(via, cp, null); read(cp.rollup.target.id, cp, via); }
      }
    }
    const queryDefs: QueryPropertyDef[] = defs.map((def) => {
      const base: QueryPropertyDef = { id: def.id, kind: def.kind, config: def.config, deletedAt: def.deletedAt, conflictOf: def.conflictOf };
      if (!isComputedPropertyKind(def.kind)) return base;
      const cp = compiled.get(def.id);
      if (cp === undefined) return base;
      const resultType = RESULT_TYPE[cp.ty.t];
      return resultType === undefined ? base : { ...base, resultType, volatile: cp.volatile };
    });
    state = { fingerprint, defs, defsById: new Map(defs.map((d) => [d.id, d])), schema: compiledSchema.schema, compiled, queryDefs, readers };
    return state;
  }

  /** The SHA-256 of the definitions `cp` transitively reads (itself included): a change of any of them changes it. */
  function signatureOf(s: ComputedSchemaState, cp: CompiledProperty): string {
    const seen = new Set<string>();
    const stack = [cp];
    while (stack.length > 0) {
      const next = stack.pop() as CompiledProperty;
      if (seen.has(next.id)) continue;
      seen.add(next.id);
      for (const dep of next.dependencies) { const c = s.compiled.get(dep.id); if (c !== undefined) stack.push(c); }
      if (next.rollup !== undefined) { stack.push(next.rollup.relation, next.rollup.target); }
    }
    const parts = [...seen].sort().map((id) => { const d = s.defsById.get(id); return d === undefined ? [id] : [d.id, d.typeId, d.kind, d.config]; });
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  }

  // ---- Which properties a saved view needs -------------------------------------------------------------------------------------------------------

  const asRecords = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)) : []);

  function propertiesOfQuery(raw: unknown, into: Set<string>): void {
    if (typeof raw !== 'object' || raw === null) return;
    const q = raw as Record<string, unknown>;
    for (const group of asRecords(q.filters)) for (const c of asRecords(group.conditions)) if (c.field === 'property' && typeof c.propertyId === 'string') into.add(c.propertyId);
    for (const sort of asRecords(q.sorts)) if (sort.by === 'property' && typeof sort.propertyId === 'string') into.add(sort.propertyId);
    const group = groupFromKey(typeof q.groupBy === 'string' ? q.groupBy : null);
    if (group !== null) into.add(group.propertyId);
  }

  function neededProperties(): Set<string> {
    const ids = new Set<string>();
    const searchIds = new Set<string>();
    for (const row of db.prepare('SELECT source, query FROM views WHERE deleted_at IS NULL AND conflict_of IS NULL').all() as unknown as Array<{ source: string; query: string }>) {
      propertiesOfQuery(parseJson(row.query), ids);
      const source = parseJson(row.source) as { kind?: unknown; id?: unknown } | null;
      if (source !== null && source.kind === 'saved-search' && typeof source.id === 'string') searchIds.add(source.id);
    }
    for (const row of db.prepare('SELECT id, query, smart_collection_of FROM saved_searches WHERE deleted_at IS NULL AND conflict_of IS NULL').all() as unknown as Array<{ id: string; query: string; smart_collection_of: string | null }>) {
      if (searchIds.has(row.id) || row.smart_collection_of !== null) propertiesOfQuery(parseJson(row.query), ids);
    }
    return ids;
  }

  const columnRows = (): ColumnRow[] => db.prepare('SELECT property_id, signature, result_type, state, built_through FROM computed_columns ORDER BY property_id').all() as unknown as ColumnRow[];

  function resetColumn(propertyId: string, signature: string, resultType: ComputedResultType, at: string, exists: boolean): void {
    db.prepare('DELETE FROM computed_values WHERE property_id = ?').run(propertyId);
    if (exists) db.prepare("UPDATE computed_columns SET signature = ?, result_type = ?, state = 'building', built_through = '', updated_at = ? WHERE property_id = ?").run(signature, resultType, at, propertyId);
    else db.prepare("INSERT INTO computed_columns(property_id, signature, result_type, state, built_through, created_at, updated_at) VALUES (?, ?, ?, 'building', '', ?, ?)").run(propertyId, signature, resultType, at, at);
  }

  const queue = (): void => { try { enqueue?.(); } catch { /* a queue that refuses never fails the change that was already saved */ } };

  function reconcile(): ReconcileResult {
    const result: ReconcileResult = { created: [], rebuilt: [], dropped: [], pending: 0 };
    const s = schemaState();
    const needed = neededProperties();
    const wanted = new Map<string, { cp: CompiledProperty; type: ComputedResultType }>();
    for (const id of needed) {
      const cp = s.compiled.get(id);
      const type = cp === undefined ? undefined : RESULT_TYPE[cp.ty.t];
      if (cp !== undefined && type !== undefined && (cp.kind === 'formula' || cp.kind === 'rollup') && !cp.volatile && SAFE_ID.test(id)) wanted.set(id, { cp, type });
    }
    const at = iso(ctx.now());
    transaction(db, () => {
      const existing = new Map(columnRows().map((row) => [row.property_id, row]));
      for (const [id, row] of existing) {
        if (!wanted.has(id)) { db.prepare('DELETE FROM computed_values WHERE property_id = ?').run(id); db.prepare('DELETE FROM computed_columns WHERE property_id = ?').run(id); result.dropped.push(id); }
        else void row;
      }
      for (const [id, want] of wanted) {
        const signature = signatureOf(s, want.cp);
        const row = existing.get(id);
        if (row === undefined) { resetColumn(id, signature, want.type, at, false); result.created.push(id); }
        else if (row.signature !== signature || row.result_type !== want.type) { resetColumn(id, signature, want.type, at, true); result.rebuilt.push(id); }
      }
      if (columnRows().length === 0) db.exec('DELETE FROM computed_dirty');
      result.pending = (db.prepare("SELECT COUNT(*) AS n FROM computed_columns WHERE state = 'building'").get() as { n: number }).n;
    });
    if (result.pending > 0) queue();
    return result;
  }

  // ---- Writing cells -----------------------------------------------------------------------------------------------------------------------------

  const scopeOf = (typeId: string): { sql: string; param: string } => (typeId.startsWith('builtin:') ? { sql: 'type = ? AND type_id IS NULL', param: typeId.slice('builtin:'.length) } : { sql: 'type_id = ?', param: typeId });

  function storeCell(s: ComputedSchemaState, columns: Map<string, ColumnRow>, host: FormulaHost, memo: FormulaMemo, propertyId: string, itemId: string, at: string): void {
    const cp = s.compiled.get(propertyId);
    const column = columns.get(propertyId);
    if (cp === undefined || column === undefined) return;
    const item = db.prepare('SELECT type, type_id FROM items WHERE id = ?').get(itemId) as { type: string; type_id: string | null } | undefined;
    if (item === undefined) return;
    if ((itemTypeRowId({ type: item.type, typeId: item.type_id }) ?? `builtin:${item.type}`) !== cp.typeId) { db.prepare('DELETE FROM computed_values WHERE item_id = ? AND property_id = ?').run(itemId, propertyId); return; }
    const resultType = column.result_type as ComputedResultType;
    const cell = cellOf(resultType, toComputedResult(cp.ty, evaluateProperty(host, cp, itemId, { memo })));
    db.prepare(
      `INSERT INTO computed_values(item_id, property_id, value_text, value_number, value_bool, value_date, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(item_id, property_id) DO UPDATE SET value_text = excluded.value_text, value_number = excluded.value_number, value_bool = excluded.value_bool, value_date = excluded.value_date, error = excluded.error, updated_at = excluded.updated_at`,
    ).run(itemId, propertyId, cell.text, cell.number, cell.bool, cell.date, cell.error, at);
  }

  // ---- Maintenance: the dependency walk ---------------------------------------------------------------------------------------------------------------

  function rebuildAll(columns: Map<string, ColumnRow>, only: ReadonlySet<string> | null, at: string): string[] {
    const s = schemaState();
    const rebuilt: string[] = [];
    for (const [id, row] of columns) {
      if (only !== null && !only.has(id)) continue;
      const cp = s.compiled.get(id);
      resetColumn(id, cp === undefined ? row.signature : signatureOf(s, cp), row.result_type as ComputedResultType, at, true);
      rebuilt.push(id);
    }
    return rebuilt;
  }

  function flushBatch(): { more: boolean; evaluated: number; rebuilt: string[] } {
    const dirty = db.prepare('SELECT item_id, property_id FROM computed_dirty ORDER BY item_id, property_id LIMIT ?').all(FLUSH_DIRTY_BATCH) as unknown as Array<{ item_id: string; property_id: string }>;
    if (dirty.length === 0) return { more: false, evaluated: 0, rebuilt: [] };
    const s = schemaState();
    const at = iso(ctx.now());
    return transaction(db, () => {
      const columns = new Map(columnRows().map((row) => [row.property_id, row]));
      const drop = db.prepare('DELETE FROM computed_dirty WHERE item_id = ? AND property_id = ?');
      const clear = (): void => { for (const d of dirty) drop.run(d.item_id, d.property_id); };
      if (columns.size === 0) { clear(); return { more: false, evaluated: 0, rebuilt: [] }; }
      const pairs = new Map<string, Set<string>>();
      let total = 0;
      let overflow = false;
      const backlinks = db.prepare("SELECT from_item_id FROM links WHERE to_item_id = ? AND kind = 'property' AND target_text = ?");
      const targetsOf = db.prepare('SELECT j.value AS id FROM item_properties p JOIN json_each(p.value_json) j WHERE p.item_id = ? AND p.property_id = ?');
      const add = (columnId: string, itemId: string): void => {
        if (!columns.has(columnId)) return;
        const set = pairs.get(columnId) ?? new Set<string>();
        if (!set.has(itemId)) { set.add(itemId); total += 1; }
        pairs.set(columnId, set);
        if (total > FLUSH_EVAL_MAX) overflow = true;
      };
      for (const row of dirty) {
        if (overflow) break;
        if (row.property_id === '') { for (const id of columns.keys()) add(id, row.item_id); continue; }
        const seen = new Set<string>();
        const stack: Array<[string, string]> = [];
        if (row.property_id.startsWith('^')) {
          // Migration 0053: the item gained, lost or may have lost an item that links to it through this relation.
          const via = row.property_id.slice(1);
          for (const edge of s.readers.get(via) ?? []) if (edge.reverse && edge.via === via) { add(edge.reader.id, row.item_id); stack.push([edge.reader.id, row.item_id]); }
        } else stack.push([row.property_id, row.item_id]);
        while (stack.length > 0 && !overflow) {
          const [propertyId, itemId] = stack.pop() as [string, string];
          const key = `${propertyId}\u0000${itemId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          for (const edge of s.readers.get(propertyId) ?? []) {
            if (edge.via === null) { add(edge.reader.id, itemId); stack.push([edge.reader.id, itemId]); continue; }
            const owners = edge.reverse
              ? (targetsOf.all(itemId, edge.via) as unknown as Array<{ id: string }>).map((owner) => owner.id)
              : (backlinks.all(itemId, edge.via) as unknown as Array<{ from_item_id: string }>).map((owner) => owner.from_item_id);
            for (const owner of owners) { add(edge.reader.id, owner); stack.push([edge.reader.id, owner]); }
          }
        }
      }
      let rebuilt: string[] = [];
      let evaluated = 0;
      if (overflow) {
        rebuilt = rebuildAll(columns, null, at);
        db.exec('DELETE FROM computed_dirty');
        return { more: false, evaluated, rebuilt };
      }
      const host = createHubFormulaHost(db, ctx.now());
      const memo = createMemo();
      for (const [columnId, items] of pairs) for (const itemId of items) { storeCell(s, columns, host, memo, columnId, itemId, at); evaluated += 1; }
      clear();
      return { more: dirty.length === FLUSH_DIRTY_BATCH, evaluated, rebuilt };
    });
  }

  function flush(): FlushResult {
    try {
      let evaluated = 0;
      const rebuilt: string[] = [];
      for (let i = 0; i < FLUSH_MAX_BATCHES; i++) {
        const batch = flushBatch();
        evaluated += batch.evaluated;
        rebuilt.push(...batch.rebuilt);
        if (!batch.more) break;
      }
      const clean = (db.prepare('SELECT 1 AS x FROM computed_dirty LIMIT 1').get() as unknown) === undefined;
      if (!clean || rebuilt.length > 0) queue();
      return { clean, evaluated, rebuilt };
    } catch {
      return { clean: false, evaluated: 0, rebuilt: [] };
    }
  }

  // ---- The backfill ------------------------------------------------------------------------------------------------------------------------------

  function backfillStep(propertyId: string, limit = COMPUTED_BACKFILL_BATCH): number {
    const s = schemaState();
    const column = columnRows().find((row) => row.property_id === propertyId);
    const cp = s.compiled.get(propertyId);
    if (column === undefined || column.state === 'ready' || cp === undefined) return 0;
    const scope = scopeOf(cp.typeId);
    const ids = (db.prepare(`SELECT id FROM items WHERE ${scope.sql} AND id > ? ORDER BY id LIMIT ?`).all(scope.param, column.built_through, limit) as unknown as Array<{ id: string }>).map((row) => row.id);
    const at = iso(ctx.now());
    transaction(db, () => {
      const columns = new Map([[propertyId, column]]);
      const host = createHubFormulaHost(db, ctx.now());
      const memo = createMemo();
      for (const id of ids) storeCell(s, columns, host, memo, propertyId, id, at);
      if (ids.length < limit) db.prepare("UPDATE computed_columns SET state = 'ready', built_through = ?, updated_at = ? WHERE property_id = ?").run(ids.length === 0 ? column.built_through : ids[ids.length - 1], at, propertyId);
      else db.prepare('UPDATE computed_columns SET built_through = ?, updated_at = ? WHERE property_id = ?').run(ids[ids.length - 1], at, propertyId);
    });
    return ids.length;
  }

  const hasWork = (): boolean =>
    (db.prepare("SELECT 1 AS x FROM computed_columns WHERE state = 'building' LIMIT 1").get() as unknown) !== undefined || (db.prepare('SELECT 1 AS x FROM computed_dirty LIMIT 1').get() as unknown) !== undefined;

  function recomputeStep(): RecomputeStep {
    reconcile();
    const flushed = flushBatch().evaluated;
    const building = columnRows().find((row) => row.state === 'building');
    const backfilled = building === undefined ? 0 : backfillStep(building.property_id);
    return { done: !hasWork(), flushed, backfilled };
  }

  // ---- Reading -----------------------------------------------------------------------------------------------------------------------------------

  function materialized(): Map<string, string> {
    const out = new Map<string, string>();
    if ((db.prepare('SELECT 1 AS x FROM computed_dirty LIMIT 1').get() as unknown) !== undefined) return out;
    const s = schemaState();
    for (const row of columnRows()) {
      if (row.state !== 'ready' || !SAFE_ID.test(row.property_id)) continue;
      const cp = s.compiled.get(row.property_id);
      const type = cp === undefined ? undefined : RESULT_TYPE[cp.ty.t];
      if (cp === undefined || type === undefined || cp.volatile || type !== row.result_type || signatureOf(s, cp) !== row.signature) continue;
      out.set(row.property_id, `SELECT cv.${VALUE_COLUMN[type]} FROM computed_values cv WHERE cv.item_id = i.id AND cv.property_id = '${row.property_id}'`);
    }
    return out;
  }

  function evaluator(nowMs: number): ComputedEvaluator {
    const s = schemaState();
    const host = createHubFormulaHost(db, nowMs);
    const memo = createMemo();
    const typeOf = db.prepare('SELECT type, type_id FROM items WHERE id = ?');
    const types = new Map<string, string | null>();
    const typeRowOf = (itemId: string): string | null => {
      if (types.has(itemId)) return types.get(itemId) ?? null;
      const row = typeOf.get(itemId) as { type: string; type_id: string | null } | undefined;
      const value = row === undefined ? null : itemTypeRowId({ type: row.type, typeId: row.type_id }) ?? `builtin:${row.type}`;
      types.set(itemId, value);
      return value;
    };
    const appliesTo = (itemId: string, propertyId: string): boolean => { const cp = s.compiled.get(propertyId); return cp !== undefined && typeRowOf(itemId) === cp.typeId; };
    return {
      appliesTo,
      computedValue(itemId, propertyId) {
        const cp = s.compiled.get(propertyId);
        if (cp === undefined) return { ok: false, code: 'broken', message: 'This property could not be evaluated: its definition does not compile.' };
        if (typeRowOf(itemId) !== cp.typeId) return { ok: true, value: null };
        return toComputedResult(cp.ty, evaluateProperty(host, cp, itemId, { memo }));
      },
    };
  }

  return {
    schemaState,
    materialized,
    reconcile,
    flush,
    recomputeStep,
    evaluator,
    hasWork,
    columns: () => {
      const s = schemaState();
      return columnRows().map((row) => {
        const cp = s.compiled.get(row.property_id);
        return { propertyId: row.property_id, state: row.state, resultType: row.result_type, builtThrough: row.built_through, current: cp !== undefined && signatureOf(s, cp) === row.signature };
      });
    },
    bindQueue: (fn) => { enqueue = fn; },
  };
}
