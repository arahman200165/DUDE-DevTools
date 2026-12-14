import { compileSchema, createMemo, evaluateProperty } from '@dude-devtools/savesphere-formula';
import type { CompiledProperty, FormulaHost } from '@dude-devtools/savesphere-formula';
import { itemTypeRowId, toFormulaTypeDefs } from '@dude-devtools/savesphere';
import type { ComputedResult, QueryDataset, QueryHost } from '@dude-devtools/savesphere';
import { viewsSeedStatements } from '@dude-devtools/savesphere/views-testing';
import type { ViewsPlan } from '@dude-devtools/savesphere/views-testing';
import type { Db } from '@dude-devtools/sqlite-store';
import { toComputedResult } from './replica-computed.js';

/** Fixtures of the replica view specs (Milestone 1013). Only specs import this. */

/** Inserts the plan into a replica database in one transaction (prepared statements are reused). */
export function seedViewsPlan(db: Db, plan: ViewsPlan): void {
  const cache = new Map<string, ReturnType<Db['prepare']>>();
  db.exec('BEGIN');
  for (const statement of viewsSeedStatements(plan)) {
    let stmt = cache.get(statement.sql);
    if (stmt === undefined) { stmt = db.prepare(statement.sql); cache.set(statement.sql, stmt); }
    stmt.run(...statement.params);
  }
  db.exec('COMMIT');
}

/**
 * The in-memory oracle over the plan: a `QueryDataset` and a `QueryHost` whose computed values come from the portable engine over a plain-JavaScript `FormulaHost`, so a replica answer is compared with an
 * evaluation that touches no SQLite. `scores` feeds the relevance of a query's text.
 */
export function viewsOracle(plan: ViewsPlan, nowIso: string, scores: ReadonlyMap<string, number> | null = null): { dataset: QueryDataset; host: QueryHost } {
  const values = new Map<string, Map<string, unknown>>();
  for (const v of plan.values) {
    const byProp = values.get(v.itemId) ?? new Map<string, unknown>();
    byProp.set(v.propertyId, v.kind === 'checkbox' ? ((v.value as boolean) ? 1 : 0) : v.value);
    values.set(v.itemId, byProp);
  }
  const itemById = new Map(plan.items.map((item) => [item.id, item]));
  const kindOf = new Map(plan.rawDefs.map((def) => [def.id, def.kind]));
  const compiled = compileSchema(toFormulaTypeDefs(plan.rawDefs.map((def) => ({ id: def.id, typeId: def.typeId, name: def.name, kind: def.kind as never, config: JSON.parse(def.config) as Record<string, unknown>, position: def.position }))));
  const cps = new Map<string, CompiledProperty>();
  for (const byId of compiled.schema.types.values()) for (const [id, cp] of byId) cps.set(id, cp);
  const nowMs = Date.parse(nowIso);
  const formulaHost: FormulaHost = {
    getValue: (itemId, property) => (itemById.has(itemId) ? (values.get(itemId)?.get(property.id) ?? null) : undefined),
    getRelated: (itemId, property) => (itemById.has(itemId) ? ((values.get(itemId)?.get(property.id) as string[] | undefined) ?? []) : undefined),
    now: () => nowMs,
  };
  const memo = createMemo();
  const host: QueryHost = {
    now: nowIso,
    computedValue(itemId, propertyId): ComputedResult {
      const cp = cps.get(propertyId);
      const item = itemById.get(itemId);
      if (cp === undefined || item === undefined) return { ok: false, code: 'broken' };
      if ((itemTypeRowId(item) ?? `builtin:${item.type}`) !== cp.typeId) return { ok: true, value: null };
      return toComputedResult(cp.ty, evaluateProperty(formulaHost, cp, itemId, { memo }));
    },
  };
  const dataset: QueryDataset = {
    items: plan.items.map((item) => ({
      id: item.id, type: item.type, typeId: item.typeId, title: item.title, pinned: false, archived: false, needsReview: false, trashedAt: item.trashedAt, createdAt: item.createdAt, updatedAt: item.updatedAt,
      inboxAt: null, snoozedUntil: null, tags: item.tags, collectionIds: item.collectionIds,
    })),
    collections: plan.collections.map((c) => ({ id: c.id, parentId: c.parentId })),
    links: [],
    defs: plan.defs,
    valueOf: (itemId, propertyId) => {
      const raw = values.get(itemId)?.get(propertyId);
      return kindOf.get(propertyId) === 'checkbox' ? raw === 1 : (raw as never);
    },
    textScores: () => scores,
  };
  return { dataset, host };
}
