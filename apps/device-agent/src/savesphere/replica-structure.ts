import { itemPropertyCodec, itemTypeCodec, propertyDefCodec, savedSearchCodec, viewCodec } from '@dude-devtools/persistence';
import {
  BUILTIN_ITEM_TYPES, BUILTIN_ITEM_TYPE_SEEDED_AT, isBuiltinItemTypeId, isItemTypeId, isPropertyDefId, isPropertyKind, isSavedSearchId, isViewId, itemPropertyKey, parseItemPropertyKey, propertyValueColumns,
  propertyValueFromColumns, sanitizePropertyConfig, validatePropertyValueShape,
} from '@dude-devtools/savesphere';
import type { ItemPropertyValue, PropertyConfig } from '@dude-devtools/savesphere';
import { allRows, getRow } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import type { SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSpherePropertyDef, SaveSphereSavedSearch, SaveSphereView } from '@dude-devtools/contracts/hub';
import type { ReplicaContext } from './replica-context.js';
import { itemRow } from './replica-context.js';
import { readPending, writePending } from './replica-structure-store.js';
import type { ReplicaEntities, ReplicaEntityRef } from './replica-types.js';

/**
 * The structure entities on the replica (32-SS5, Milestone 1006, PD-243 to PD-246; replica version 5): item types, property definitions, one stored property value, views and saved searches. They arrive in the
 * change feed under the hyphenated kinds `item-type`, `property-def`, `view`, `saved-search` and `item-property`, are fetched by reference like every other entity, and are applied by the rules of the feed:
 *
 * - The four record kinds are upserts of the whole record at its `revision` (a soft delete is an upsert with `deletedAt` set; the row stays, the readers hide it) and `delete` (a purge tombstone) removes the row.
 * - `item-property` is FIELD-LEVEL: the feed id is `<itemId>:<propertyId>`, an upsert re-reads that one value and a delete (the value was cleared) removes the row.
 * - A row never regresses: an entity whose stored revision is higher than the one sent is left alone. Each body is decoded by its codec (`@dude-devtools/persistence`) and the portable rules of `@dude-devtools/savesphere`
 *   (`sanitizePropertyConfig`, `validatePropertyValueShape`); a body that fails them, an id that is not an id and a kind the replica does not know are ignored, never thrown, so one bad row cannot wedge the cursor.
 * - The nine `builtin:*` type rows are seeded by the migration and survive a reset; a tombstone for one is ignored, an upsert is accepted only for the seeded id and base kind (the owner may edit one).
 * - Vault items and types never reach the replica: a value is kept only for an item this replica holds (a vault item is refused before it is held), and a definition on a `builtin:` type that is not a seeded one is refused.
 * - A formula or rollup value is computed, never stored (the migration's trigger refuses it; the apply skips it first).
 * - Deleting a type or a definition removes the values under it; the replica has no foreign keys, so those cascades (and a collection tombstone's, in `replica-feed.ts`) are written here.
 */

export type StructureKind = 'item-type' | 'property-def' | 'view' | 'saved-search' | 'item-property';
export const STRUCTURE_KINDS: readonly StructureKind[] = ['item-type', 'property-def', 'view', 'saved-search', 'item-property'];

/** The collapsed structure entries of a feed page: the last row per entity wins. */
export interface StructureChanges {
  live: Record<StructureKind, Set<string>>;
  dead: Record<StructureKind, Set<string>>;
}

export function emptyStructureChanges(): StructureChanges {
  const sets = (): Record<StructureKind, Set<string>> => ({ 'item-type': new Set(), 'property-def': new Set(), view: new Set(), 'saved-search': new Set(), 'item-property': new Set() });
  return { live: sets(), dead: sets() };
}

const ID_CHECKS: Record<StructureKind, (id: string) => boolean> = {
  'item-type': isItemTypeId,
  'property-def': isPropertyDefId,
  view: isViewId,
  'saved-search': isSavedSearchId,
  'item-property': (id) => parseItemPropertyKey(id) !== null,
};

/** Records one feed row. An id that is not a well-formed id of its kind is ignored. */
export function noteStructureEntry(changes: StructureChanges, kind: StructureKind, id: string, op: 'upsert' | 'delete'): void {
  if (!ID_CHECKS[kind](id)) return;
  if (op === 'delete') { changes.live[kind].delete(id); changes.dead[kind].add(id); } else { changes.dead[kind].delete(id); changes.live[kind].add(id); }
}

/** The references a page needs read. A value whose item is purged on the same page is not asked for (its item's tombstone removes it). */
export function structureRefs(changes: StructureChanges, itemDeletes: ReadonlySet<string>): ReplicaEntityRef[] {
  const out: ReplicaEntityRef[] = [];
  for (const kind of STRUCTURE_KINDS) {
    for (const id of changes.live[kind]) {
      if (kind === 'item-property' && itemDeletes.has(parseItemPropertyKey(id)?.itemId ?? '')) continue;
      out.push({ kind, id });
    }
  }
  return out;
}

// ---- Seed -------------------------------------------------------------------------------------------------------------------------------------------

/** Writes the nine seeded `builtin:*` rows (the migration's seed, byte for byte: the fixed timestamps make it identical on every store). Used after a reset, which clears the table. */
export function seedBuiltinItemTypes(db: Db): void {
  const seededAt = BUILTIN_ITEM_TYPE_SEEDED_AT;
  const insert = db.prepare('INSERT OR REPLACE INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at) VALUES(?, ?, ?, ?, 1, ?, 1, ?, ?)');
  for (const t of BUILTIN_ITEM_TYPES) insert.run(t.id, t.name, t.icon, t.baseKind, t.position, seededAt, seededAt);
}

// ---- Apply ------------------------------------------------------------------------------------------------------------------------------------------

const revisionOf = (db: Db, table: 'item_types' | 'property_defs' | 'views' | 'saved_searches', id: string): number | undefined =>
  getRow<{ revision: number }>(db.prepare(`SELECT revision FROM ${table} WHERE id = ?`), id)?.revision;

function upsertItemType(db: Db, raw: unknown): void {
  const t = itemTypeCodec.decode(raw);
  if (t === null) return;
  const seed = BUILTIN_ITEM_TYPES.find((s) => s.id === t.id);
  if (t.builtin ? seed === undefined || seed.baseKind !== t.baseKind : seed !== undefined) return;
  const have = revisionOf(db, 'item_types', t.id);
  if (have !== undefined && have > t.revision) return;
  db.prepare(
    `INSERT OR REPLACE INTO item_types(id, name, icon, base_kind, body_template, default_notebook_id, builtin, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(t.id, t.name, t.icon, t.baseKind, t.bodyTemplate, t.defaultNotebookId, +t.builtin, t.position, t.revision, t.createdAt, t.updatedAt, t.deletedAt, +t.needsReview, t.conflictOf);
}

function upsertPropertyDef(db: Db, raw: unknown): void {
  const d = propertyDefCodec.decode(raw);
  if (d === null) return;
  if (d.typeId.startsWith('builtin:') && !isBuiltinItemTypeId(d.typeId)) return;
  if (d.builtin && (d.deletedAt !== null || d.conflictOf !== null)) return;
  const config: PropertyConfig | null = sanitizePropertyConfig(d.kind, d.config);
  if (config === null) return;
  const have = revisionOf(db, 'property_defs', d.id);
  if (have !== undefined && have > d.revision) return;
  db.prepare(
    `INSERT OR REPLACE INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(d.id, d.typeId, d.name, d.kind, JSON.stringify(config), +d.builtin, d.position, d.revision, d.createdAt, d.updatedAt, d.deletedAt, +d.needsReview, d.conflictOf);
}

function upsertView(db: Db, raw: unknown): void {
  const v = viewCodec.decode(raw);
  if (v === null) return;
  const have = revisionOf(db, 'views', v.id);
  if (have !== undefined && have > v.revision) return;
  db.prepare(
    `INSERT OR REPLACE INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(v.id, v.name, v.kind, JSON.stringify(v.source), JSON.stringify(v.query), JSON.stringify(v.visibleProperties), v.pageSize, v.position, v.revision, v.createdAt, v.updatedAt, v.deletedAt, +v.needsReview, v.conflictOf);
}

function upsertSavedSearch(db: Db, raw: unknown): void {
  const s = savedSearchCodec.decode(raw);
  if (s === null) return;
  const have = revisionOf(db, 'saved_searches', s.id);
  if (have !== undefined && have > s.revision) return;
  db.prepare(
    `INSERT OR REPLACE INTO saved_searches(id, name, query, smart_collection_of, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(s.id, s.name, JSON.stringify(s.query), s.smartCollectionOf, s.position, s.revision, s.createdAt, s.updatedAt, s.deletedAt, +s.needsReview, s.conflictOf);
}

/** Returns the item id when a value was written. */
function upsertItemProperty(ctx: ReplicaContext, raw: unknown): string | null {
  const { db } = ctx;
  const p = itemPropertyCodec.decode(raw);
  if (p === null) return null;
  // Only an item this replica holds can have a value: a vault item is never held, so no row of the structure ever names one.
  if (itemRow(db, p.itemId) === undefined) return null;
  const def = getRow<{ kind: string }>(db.prepare('SELECT kind FROM property_defs WHERE id = ?'), p.propertyId);
  if (def === undefined || !isPropertyKind(def.kind)) return null;
  const value: ItemPropertyValue = Array.isArray(p.value) ? [...(p.value as readonly string[])] : (p.value as string | number | boolean);
  if (validatePropertyValueShape(def.kind, value).length > 0) return null;
  const have = getRow<{ revision: number }>(db.prepare('SELECT revision FROM item_properties WHERE item_id = ? AND property_id = ?'), p.itemId, p.propertyId)?.revision;
  // An unacknowledged local edit (Milestone 1021) keeps its optimistic value: the Hub's becomes the base the edit will be merged onto, and what a refusal restores.
  const pending = readPending(db, p.itemId, p.propertyId);
  if (pending !== undefined) {
    if (p.revision >= pending.baseRevision) writePending(db, p.itemId, p.propertyId, { base: value, baseRevision: p.revision });
    return p.itemId;
  }
  if (have !== undefined && have > p.revision) return null;
  const c = propertyValueColumns(def.kind, value);
  // The base of a later local edit is the value the Hub confirmed, whatever merge base the Hub kept for its own merges.
  db.prepare(
    `INSERT OR REPLACE INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, base, revision, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(p.itemId, p.propertyId, c.valueText, c.valueNumber, c.valueBool, c.valueDate, c.valueJson, JSON.stringify(value), p.revision, p.updatedAt);
  return p.itemId;
}

export interface StructureApplied {
  tombstones: number;
  /** Items whose stored values changed (the caller emits them as changed items). */
  itemIds: string[];
}

/** Applies the structure part of a feed page inside the page's transaction. `entities` holds the bodies `structureRefs` asked for. */
export function applyStructure(ctx: ReplicaContext, changes: StructureChanges, entities: ReplicaEntities): StructureApplied {
  const { db } = ctx;
  const itemIds = new Set<string>();
  let tombstones = 0;

  for (const id of changes.dead['item-property']) {
    tombstones++;
    const key = parseItemPropertyKey(id);
    if (key === null) continue;
    const pending = readPending(db, key.itemId, key.propertyId);
    if (pending !== undefined) { writePending(db, key.itemId, key.propertyId, { base: null, baseRevision: pending.baseRevision }); itemIds.add(key.itemId); continue; }
    if (db.prepare('DELETE FROM item_properties WHERE item_id = ? AND property_id = ?').run(key.itemId, key.propertyId).changes > 0) itemIds.add(key.itemId);
  }
  for (const id of changes.dead['property-def']) {
    tombstones++;
    if (getRow<{ builtin: number }>(db.prepare('SELECT builtin FROM property_defs WHERE id = ?'), id)?.builtin === 1) continue;
    removePropertyValues(db, 'SELECT ?', id, itemIds);
    db.prepare('DELETE FROM property_defs WHERE id = ?').run(id);
  }
  for (const id of changes.dead['item-type']) {
    tombstones++;
    if (isBuiltinItemTypeId(id)) continue;
    removePropertyValues(db, 'SELECT id FROM property_defs WHERE type_id = ?', id, itemIds);
    db.prepare('DELETE FROM property_defs WHERE type_id = ?').run(id);
    db.prepare('DELETE FROM item_types WHERE id = ?').run(id);
  }
  for (const id of changes.dead.view) { tombstones++; db.prepare('DELETE FROM views WHERE id = ?').run(id); }
  for (const id of changes.dead['saved-search']) { tombstones++; db.prepare('DELETE FROM saved_searches WHERE id = ?').run(id); }

  // Types, then definitions, then values: a value needs its definition's kind. A row the codec or a portable rule refuses is skipped, and so is one the table's own CHECK refuses.
  const each = <T extends { id: string }>(rows: readonly T[] | undefined, kind: StructureKind, write: (row: T) => void): void => {
    for (const row of rows ?? []) {
      if (!changes.live[kind].has(row.id)) continue;
      try { write(row); } catch { /* a malformed row is ignored, never thrown */ }
    }
  };
  each(entities.itemTypes, 'item-type', (row) => upsertItemType(db, row));
  each(entities.propertyDefs, 'property-def', (row) => upsertPropertyDef(db, row));
  each(entities.views, 'view', (row) => upsertView(db, row));
  each(entities.savedSearches, 'saved-search', (row) => upsertSavedSearch(db, row));
  for (const row of entities.itemProperties ?? []) {
    if (typeof row.itemId !== 'string' || typeof row.propertyId !== 'string' || !changes.live['item-property'].has(itemPropertyKey(row.itemId, row.propertyId))) continue;
    try {
      const item = upsertItemProperty(ctx, row);
      if (item !== null) itemIds.add(item);
    } catch { /* a malformed row is ignored, never thrown */ }
  }
  return { tombstones, itemIds: [...itemIds] };
}

function removePropertyValues(db: Db, propertyIdsSql: string, param: string, itemIds: Set<string>): void {
  const where = `property_id IN (${propertyIdsSql})`;
  for (const r of allRows<{ item_id: string }>(db.prepare(`SELECT DISTINCT item_id FROM item_properties WHERE ${where}`), param)) itemIds.add(r.item_id);
  db.prepare(`DELETE FROM item_properties WHERE ${where}`).run(param);
}

/** What a collection tombstone cascades to on the Hub (`saved_searches.smart_collection_of` ON DELETE CASCADE, `item_types.default_notebook_id` ON DELETE SET NULL). */
export function onCollectionRemoved(db: Db, collectionId: string): void {
  db.prepare('DELETE FROM saved_searches WHERE smart_collection_of = ?').run(collectionId);
  db.prepare('UPDATE item_types SET default_notebook_id = NULL WHERE default_notebook_id = ?').run(collectionId);
}

/** An item purge removes its stored values. */
export function onItemRemoved(db: Db, itemId: string): void {
  db.prepare('DELETE FROM item_properties WHERE item_id = ?').run(itemId);
}

// ---- Reads ------------------------------------------------------------------------------------------------------------------------------------------

export interface StructureListOptions {
  /** Include soft-deleted rows (default false). A conflict copy is always listed: it needs the owner's eyes. */
  includeDeleted?: boolean;
}

const CHUNK = 400;
const parseJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return null; } };

interface TypeRow { id: string; name: string; icon: string; base_kind: SaveSphereItemTypeDef['baseKind']; body_template: string | null; default_notebook_id: string | null; builtin: number; position: number; revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null }

/** The item types in display order: the nine built-ins first, then the owner's. */
export function listItemTypes(db: Db, options: StructureListOptions = {}): SaveSphereItemTypeDef[] {
  const rows = allRows<TypeRow>(db.prepare(`SELECT * FROM item_types ${options.includeDeleted === true ? '' : 'WHERE deleted_at IS NULL'} ORDER BY builtin DESC, position, id`));
  return rows.map((r) => ({
    id: r.id, name: r.name, icon: r.icon, baseKind: r.base_kind, bodyTemplate: r.body_template, defaultNotebookId: r.default_notebook_id, builtin: r.builtin === 1, position: r.position,
    revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at, deletedAt: r.deleted_at, needsReview: r.needs_review === 1, conflictOf: r.conflict_of,
  }));
}

interface DefRow { id: string; type_id: string; name: string; kind: SaveSpherePropertyDef['kind']; config: string; builtin: number; position: number; revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null }

/** The property definitions of one type row (a `builtin:<kind>` id or an owner type), in display order. */
export function listPropertyDefs(db: Db, typeId: string, options: StructureListOptions = {}): SaveSpherePropertyDef[] {
  const rows = allRows<DefRow>(db.prepare(`SELECT * FROM property_defs WHERE type_id = ? ${options.includeDeleted === true ? '' : 'AND deleted_at IS NULL'} ORDER BY position, id`), typeId);
  return rows.map((r) => ({
    id: r.id, typeId: r.type_id, name: r.name, kind: r.kind, config: (parseJson(r.config) ?? {}) as SaveSpherePropertyDef['config'], builtin: r.builtin === 1, position: r.position,
    revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at, deletedAt: r.deleted_at, needsReview: r.needs_review === 1, conflictOf: r.conflict_of,
  }));
}

interface ValueRow { item_id: string; property_id: string; value_text: string | null; value_number: number | null; value_bool: 0 | 1 | null; value_date: string | null; value_json: string | null; base: string | null; revision: number; updated_at: string; kind: string }

/** The stored values of the given items, ordered by item then property. A computed kind has none; a row whose value cannot be read back is left out. */
export function referrerProperties(db: Db, of: { itemId: string; propertyId: string }): SaveSphereItemProperty[] {
  const ids = allRows<{ item_id: string }>(
    db.prepare(
      `SELECT DISTINCT i.item_id FROM item_properties p JOIN property_defs d ON d.id = p.property_id JOIN items i ON i.item_id = p.item_id JOIN json_each(p.value_json) j
       WHERE p.property_id = ? AND d.kind = 'relation' AND j.value = ? AND i.item_id <> ? AND COALESCE(i.type_id, 'builtin:' || i.type) = d.type_id AND i.trashed_at IS NULL AND i.conflict_of IS NULL
       ORDER BY i.item_id LIMIT 1001`,
    ),
    of.propertyId, of.itemId, of.itemId,
  ).map((row) => row.item_id);
  return itemProperties(db, ids).filter((entry) => entry.propertyId === of.propertyId);
}

export function itemProperties(db: Db, itemIds: readonly string[]): SaveSphereItemProperty[] {
  const out: SaveSphereItemProperty[] = [];
  for (let at = 0; at < itemIds.length; at += CHUNK) {
    const ids = itemIds.slice(at, at + CHUNK);
    const rows = allRows<ValueRow>(
      db.prepare(
        `SELECT p.item_id, p.property_id, p.value_text, p.value_number, p.value_bool, p.value_date, p.value_json, p.base, p.revision, p.updated_at, d.kind
         FROM item_properties p JOIN property_defs d ON d.id = p.property_id WHERE p.item_id IN (${ids.map(() => '?').join(', ')}) ORDER BY p.item_id, p.property_id`,
      ),
      ...ids,
    );
    for (const r of rows) {
      if (!isPropertyKind(r.kind)) continue;
      const value = propertyValueFromColumns(r.kind, { valueText: r.value_text, valueNumber: r.value_number, valueBool: r.value_bool, valueDate: r.value_date, valueJson: r.value_json });
      if (value === null) continue;
      const base = r.base === null ? null : (parseJson(r.base) as ItemPropertyValue | null);
      out.push({ itemId: r.item_id, propertyId: r.property_id, value, base, revision: r.revision, updatedAt: r.updated_at });
    }
  }
  return out;
}

interface ViewRow { id: string; name: string; kind: SaveSphereView['kind']; source: string; query: string; visible_properties: string; page_size: number; position: number; revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null }

export function listViews(db: Db, options: StructureListOptions = {}): SaveSphereView[] {
  const rows = allRows<ViewRow>(db.prepare(`SELECT * FROM views ${options.includeDeleted === true ? '' : 'WHERE deleted_at IS NULL'} ORDER BY position, id`));
  return rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, source: parseJson(r.source) as SaveSphereView['source'], query: (parseJson(r.query) ?? {}) as SaveSphereView['query'],
    visibleProperties: (parseJson(r.visible_properties) ?? []) as string[], pageSize: r.page_size, position: r.position,
    revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at, deletedAt: r.deleted_at, needsReview: r.needs_review === 1, conflictOf: r.conflict_of,
  }));
}

interface SearchRow { id: string; name: string; query: string; smart_collection_of: string | null; position: number; revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null }

export function listSavedSearches(db: Db, options: StructureListOptions = {}): SaveSphereSavedSearch[] {
  const rows = allRows<SearchRow>(db.prepare(`SELECT * FROM saved_searches ${options.includeDeleted === true ? '' : 'WHERE deleted_at IS NULL'} ORDER BY position, id`));
  return rows.map((r) => ({
    id: r.id, name: r.name, query: (parseJson(r.query) ?? {}) as SaveSphereSavedSearch['query'], smartCollectionOf: r.smart_collection_of, position: r.position,
    revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at, deletedAt: r.deleted_at, needsReview: r.needs_review === 1, conflictOf: r.conflict_of,
  }));
}
