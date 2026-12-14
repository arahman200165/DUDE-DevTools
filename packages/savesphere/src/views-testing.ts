import { createUuidv7Generator } from './ids.js';
import { mulberry32 } from './query-testing.js';
import type { QueryPropertyDef } from './query-model.js';
import type { ItemPropertyValue } from './structure.js';

/**
 * Shared fixture of the replica view specs (32-SS5, Milestone 1013): a seeded, store-independent PLAN of items, REAL formulas and rollups (the engine compiles them), stored values, collections and passages, and the
 * statements that insert it into a REPLICA schema (the Device Agent's and Android's share the column names). The same plan drives both replicas' specs, the in-memory oracle and the 50,000-item budget
 * specs. Test support only: nothing in the product imports it.
 */

export const VIEWS_NOW = '2026-12-13T12:00:00.000Z';
export const VIEWS_STAMP = '2026-12-13T00:00:00.000Z';
const NOW_MS = Date.parse(VIEWS_NOW);
const DAY = 86_400_000;
const STATUSES = ['todo', 'doing', 'done', 'cancelled'] as const;
const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa'] as const;
const TAGS = ['red', 'green', 'blue', 'work', 'home'] as const;

export interface ViewsPlanItem {
  id: string;
  type: string;
  typeId: string | null;
  title: string;
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tags: string[];
  collectionIds: string[];
  block: string | null;
}
export interface ViewsPlanValue { itemId: string; propertyId: string; kind: string; value: ItemPropertyValue }

export interface ViewsPlan {
  ownerTypeId: string;
  /** Property ids by name: stored `estimate`, `notes`, `status`, `due`, `done`, `related`; computed `dbl`, `big`, `soon` (volatile), `total` (a rollup). */
  prop: Record<'estimate' | 'notes' | 'status' | 'due' | 'done' | 'related' | 'dbl' | 'big' | 'soon' | 'total', string>;
  /** The definitions as the query model reads them (the computed ones with the result type and volatility the engine finds). */
  defs: QueryPropertyDef[];
  rawDefs: Array<{ id: string; name: string; kind: string; config: string; position: number; typeId: string }>;
  collections: Array<{ id: string; parentId: string | null; name: string; sort: number }>;
  items: ViewsPlanItem[];
  values: ViewsPlanValue[];
  nextId(): string;
}

export interface ViewsPlanOptions {
  seed: number;
  items: number;
  /** Items typed as the owner type `Project` carry the properties; the rest are built-in `task` items. Default 0.8. */
  projectShare?: number;
}

export function createViewsPlan(options: ViewsPlanOptions): ViewsPlan {
  const rand = mulberry32(options.seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
  const int = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  const nextId = createUuidv7Generator(() => (clock += 1), (n) => Uint8Array.from({ length: n }, () => Math.floor(rand() * 256)));
  const iso = (ms: number): string => new Date(ms).toISOString();
  const day = (offset: number): string => iso(NOW_MS + offset * DAY).slice(0, 10);

  const ownerTypeId = nextId();
  const ids = Object.fromEntries(['estimate', 'notes', 'status', 'due', 'done', 'related', 'dbl', 'big', 'soon', 'total'].map((name) => [name, nextId()])) as ViewsPlan['prop'];
  const options3 = JSON.stringify({ options: STATUSES.map((id) => ({ id, name: id.toUpperCase(), color: null })) });
  const rawDefs: ViewsPlan['rawDefs'] = [
    { name: 'estimate', kind: 'number', config: '{}' },
    { name: 'notes', kind: 'text', config: '{}' },
    { name: 'status', kind: 'select', config: options3 },
    { name: 'due', kind: 'date', config: JSON.stringify({ includeTime: false, timeZone: 'utc' }) },
    { name: 'done', kind: 'checkbox', config: '{}' },
    { name: 'related', kind: 'relation', config: JSON.stringify({ targetTypeId: ownerTypeId }) },
    { name: 'dbl', kind: 'formula', config: JSON.stringify({ source: `prop("${ids.estimate}") * 2` }) },
    { name: 'big', kind: 'formula', config: JSON.stringify({ source: `prop("${ids.estimate}") > 50` }) },
    { name: 'soon', kind: 'formula', config: JSON.stringify({ source: `dateBetween(prop("${ids.due}"), today(), "days")` }) },
    { name: 'total', kind: 'rollup', config: JSON.stringify({ relationPropertyId: ids.related, targetPropertyId: ids.estimate, aggregate: 'sum' }) },
  ].map((def, position) => ({ id: ids[def.name as keyof ViewsPlan['prop']], name: def.name, kind: def.kind, config: def.config, position, typeId: ownerTypeId }));
  const resultTypes: Record<string, { resultType: NonNullable<QueryPropertyDef['resultType']>; volatile?: boolean }> = {
    dbl: { resultType: 'number' }, big: { resultType: 'checkbox' }, soon: { resultType: 'number', volatile: true }, total: { resultType: 'number' },
  };
  const defs: QueryPropertyDef[] = rawDefs.map((def) => ({ id: def.id, kind: def.kind as QueryPropertyDef['kind'], config: JSON.parse(def.config) as Record<string, unknown>, ...(resultTypes[def.name] ?? {}) }));

  const collections: ViewsPlan['collections'] = [];
  for (let i = 0; i < 6; i++) collections.push({ id: nextId(), parentId: i < 3 || rand() < 0.5 ? null : (collections[int(0, 2)] as { id: string }).id, name: `C${i}`, sort: i });

  const items: ViewsPlanItem[] = [];
  const values: ViewsPlanValue[] = [];
  const projectShare = options.projectShare ?? 0.8;
  const projectIds: string[] = [];
  for (let i = 0; i < options.items; i++) {
    const id = nextId();
    const project = rand() < projectShare;
    const created = NOW_MS - int(0, 330) * DAY - int(0, DAY - 1);
    items.push({
      id, type: project ? 'note' : 'task', typeId: project ? ownerTypeId : null, title: `${pick(WORDS)} ${pick(WORDS)} ${i}`, trashedAt: rand() < 0.05 ? iso(created + 1000) : null,
      createdAt: iso(created), updatedAt: iso(created + int(0, 40) * DAY), tags: rand() < 0.3 ? [pick(TAGS)] : [], collectionIds: rand() < 0.3 ? [(pick(collections) as { id: string }).id] : [],
      block: rand() < 0.2 ? `${pick(WORDS)} ${pick(WORDS)} ${pick(WORDS)}` : null,
    });
    if (!project) continue;
    projectIds.push(id);
    const set = (name: keyof ViewsPlan['prop'], kind: string, value: ItemPropertyValue): void => { values.push({ itemId: id, propertyId: ids[name], kind, value }); };
    if (rand() < 0.85) set('estimate', 'number', int(-5, 120));
    if (rand() < 0.5) set('notes', 'text', `${pick(WORDS)} ${pick(WORDS)}`);
    if (rand() < 0.7) set('status', 'select', pick(STATUSES));
    if (rand() < 0.7) set('due', 'date', day(int(-40, 40)));
    if (rand() < 0.5) set('done', 'checkbox', rand() < 0.5);
  }
  // Relations point at earlier Project items (a rollup needs targets that exist and hold an estimate).
  for (let i = 0; i < projectIds.length; i += 3) {
    const targets = [...new Set(Array.from({ length: int(1, 3) }, () => pick(projectIds)))].filter((t) => t !== projectIds[i]);
    if (targets.length > 0) values.push({ itemId: projectIds[i] as string, propertyId: ids.related, kind: 'relation', value: targets });
  }
  return { ownerTypeId, prop: ids, defs, rawDefs, collections, items, values, nextId };
}

export type SeedStatement = { sql: string; params: Array<string | number | null> };

/** The statements that seed the plan into a REPLICA schema (the owner type, the definitions, collections, items with tags, memberships and passages, and the stored values). */
export function viewsSeedStatements(plan: ViewsPlan): SeedStatement[] {
  const out: SeedStatement[] = [];
  const add = (sql: string, ...params: Array<string | number | null>): void => { out.push({ sql, params }); };
  const stamp = VIEWS_STAMP;
  add("INSERT INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at) VALUES (?, 'Project', '', 'note', 0, 9, 1, ?, ?)", plan.ownerTypeId, stamp, stamp);
  for (const def of plan.rawDefs) add('INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?, ?)', def.id, def.typeId, def.name, def.kind, def.config, def.position, stamp, stamp);
  for (const c of plan.collections) add("INSERT INTO collections(collection_id, kind, name, parent_id, sort, revision, created_at, updated_at, trashed_at) VALUES (?, 'collection', ?, ?, ?, 1, ?, ?, NULL)", c.id, c.name, c.parentId, c.sort, stamp, stamp);
  for (const item of plan.items) {
    add('INSERT INTO items(item_id, type, type_id, title, pinned, archived, needs_review, trashed_at, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, 0, ?, 1, ?, ?)', item.id, item.type, item.typeId, item.title, item.trashedAt, item.createdAt, item.updatedAt);
    for (const tag of item.tags) add('INSERT INTO item_tags(item_id, name) VALUES (?, ?)', item.id, tag);
    for (const coll of item.collectionIds) add('INSERT INTO item_collections(item_id, collection_id) VALUES (?, ?)', item.id, coll);
    if (item.block !== null) add("INSERT INTO passages(item_id, block_id, kind, text) VALUES (?, 'b0', 'paragraph', ?)", item.id, item.block);
  }
  for (const v of plan.values) {
    const k = v.kind;
    add('INSERT INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)',
      v.itemId, v.propertyId, k === 'text' ? (v.value as string) : null, k === 'number' ? (v.value as number) : null, k === 'checkbox' ? ((v.value as boolean) ? 1 : 0) : null,
      k === 'date' ? (v.value as string) : null, k === 'select' || k === 'relation' ? JSON.stringify(v.value) : null, stamp);
  }
  return out;
}
