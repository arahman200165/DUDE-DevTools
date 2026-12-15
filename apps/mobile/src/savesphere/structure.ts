import type { SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSpherePropertyDef, SaveSphereSavedSearch, SaveSphereView } from '@dude-devtools/contracts/hub';
import { isItemBaseKind } from '@dude-devtools/savesphere/item';
import type {
  ItemPropertyRecord, ItemPropertyValue, ItemTypeRecord, PropertyConfig, PropertyDefKind, PropertyDefRecord, PropertyKind, PropertyValueColumns, SavedSearchRecord, ViewQuery, ViewRecord, ViewSource,
} from '@dude-devtools/savesphere/structure';
import {
  defaultPropertyConfig, isBuiltinItemTypeId, isItemTypeId, isPropertyDefId, isPropertyDefKind, isPropertyKind, isSavedSearchId, isValidItemTypeName, isValidItemTypeTemplate, isValidPropertyName,
  isValidSavedSearchName, isValidViewName, isViewId, isViewKind, isViewPageSize, isViewSourceKind, propertyValueColumns, propertyValueFromColumns, sanitizePropertyConfig, validatePropertyValueShape,
} from '@dude-devtools/savesphere/structure';
import type { SqlConnection } from '../storage/sql';
import { readPending, writePending } from './structure-store';

/**
 * The structure entities of the Android replica (32-SS5, Milestone 1006, PD-243 to PD-246): item types, property definitions, stored property values, views and saved searches, the replica half of the Hub's
 * migration 0028. Hub-canonical and read-only here: nothing in this file writes an outbox operation (the write path is Milestone 1007's and later).
 *
 * Apply rules (the feed layer calls these inside the page's one transaction):
 * - A definition, view or saved search is an upsert of the whole record. It NEVER regresses: a held row with a higher `revision` is kept. A record that does not validate (a closed set, a bound, an ID shape the portable package
 *   states) is ignored, never stored and never an error: one bad entry must not fail a whole page. A soft delete arrives as an upsert with `deletedAt` set and is stored as such.
 * - A purge (`delete` row) removes the record; a seeded `builtin:*` type is never removed, and a built-in definition is never removed (the Hub never purges either). Purging a type removes its definitions and their values,
 *   purging a definition removes its values, and a purge of an item removes its values (`removeItem`): the replica declares no foreign key, so it cascades itself.
 * - A value is stored only for a STORED kind whose definition this replica holds (the definition names the kind that maps the JavaScript value to its typed column; a computed value is never stored), only for an item
 *   it holds, and only when it validates. A value never regresses either.
 */

// ---- Validation ---------------------------------------------------------------------------------------------------------------------------------

const isRevision = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1;
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const isOptionalId = (value: unknown): boolean => value === null || value === undefined || (typeof value === 'string' && value.length >= 1 && value.length <= 64);

/** The version fields every structure record carries. */
function versionOk(r: { revision: unknown; createdAt: unknown; updatedAt: unknown; deletedAt: unknown; needsReview: unknown; conflictOf: unknown }): boolean {
  return isRevision(r.revision) && typeof r.createdAt === 'string' && r.createdAt !== '' && typeof r.updatedAt === 'string' && r.updatedAt !== ''
    && (r.deletedAt === null || (typeof r.deletedAt === 'string' && r.deletedAt !== '')) && typeof r.needsReview === 'boolean' && isOptionalId(r.conflictOf);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function validItemType(t: SaveSphereItemTypeDef): boolean {
  if (!isItemTypeId(t.id) || !isValidItemTypeName(t.name) || !isText(t.icon, 64) || !isItemBaseKind(t.baseKind) || typeof t.builtin !== 'boolean' || !Number.isInteger(t.position) || !versionOk(t)) return false;
  if (t.bodyTemplate !== null && !isValidItemTypeTemplate(t.bodyTemplate)) return false;
  if (!isOptionalId(t.defaultNotebookId)) return false;
  // The Hub's CHECKs: a built-in is a seeded `builtin:` row with no soft delete; an owner type is never `builtin:` and always base kind `note`.
  return t.builtin ? isBuiltinItemTypeId(t.id) && t.deletedAt === null && t.conflictOf === null : !t.id.startsWith('builtin:') && t.baseKind === 'note';
}

function validPropertyDef(d: SaveSpherePropertyDef): { kind: PropertyDefKind; config: PropertyConfig } | null {
  if (!isPropertyDefId(d.id) || !isItemTypeId(d.typeId) || !isValidPropertyName(d.name) || !isPropertyDefKind(d.kind) || typeof d.builtin !== 'boolean' || !Number.isInteger(d.position) || !versionOk(d)) return null;
  if (d.builtin && (d.deletedAt !== null || d.conflictOf !== null)) return null;
  const config = sanitizePropertyConfig(d.kind, d.config);
  return config === null ? null : { kind: d.kind, config };
}

function validQuery(query: unknown): query is ViewQuery {
  if (!isRecord(query)) return false;
  const { text, filters, sorts, groupBy } = query;
  return (text === undefined || isText(text, 1000)) && (filters === undefined || (Array.isArray(filters) && filters.length <= 10 && filters.every(isRecord)))
    && (sorts === undefined || (Array.isArray(sorts) && sorts.length <= 5 && sorts.every(isRecord))) && (groupBy === undefined || groupBy === null || typeof groupBy === 'string');
}

function validView(v: SaveSphereView): boolean {
  return isViewId(v.id) && isValidViewName(v.name) && isViewKind(v.kind) && isRecord(v.source) && isViewSourceKind(v.source.kind) && (v.source.id === undefined || isOptionalId(v.source.id)) && validQuery(v.query)
    && Array.isArray(v.visibleProperties) && v.visibleProperties.length <= 64 && v.visibleProperties.every(isPropertyDefId) && isViewPageSize(v.pageSize) && Number.isInteger(v.position) && versionOk(v);
}

function validSavedSearch(s: SaveSphereSavedSearch): boolean {
  return isSavedSearchId(s.id) && isValidSavedSearchName(s.name) && validQuery(s.query) && isOptionalId(s.smartCollectionOf) && Number.isInteger(s.position) && versionOk(s);
}

// ---- Writes (inside the feed page's transaction) -------------------------------------------------------------------------------------------------

const flag = (value: boolean): number => (value ? 1 : 0);

async function heldRevision(c: SqlConnection, table: 'item_types' | 'property_defs' | 'views' | 'saved_searches', id: string): Promise<number | null> {
  return (await c.first<{ revision: number }>(`SELECT revision FROM ${table} WHERE id = ?`, id))?.revision ?? null;
}

/** Returns true when the record was stored (or was already as new as the Hub's). */
export async function upsertItemType(c: SqlConnection, t: SaveSphereItemTypeDef): Promise<boolean> {
  if (!validItemType(t)) return false;
  const held = await heldRevision(c, 'item_types', t.id);
  if (held !== null && held > t.revision) return true;
  await c.run(
    `INSERT INTO item_types(id, name, icon, base_kind, body_template, default_notebook_id, builtin, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, base_kind = excluded.base_kind, body_template = excluded.body_template, default_notebook_id = excluded.default_notebook_id,
       builtin = excluded.builtin, position = excluded.position, revision = excluded.revision, created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
       needs_review = excluded.needs_review, conflict_of = excluded.conflict_of`,
    t.id, t.name, t.icon, t.baseKind, t.bodyTemplate, t.defaultNotebookId, flag(t.builtin), t.position, t.revision, t.createdAt, t.updatedAt, t.deletedAt, flag(t.needsReview), t.conflictOf,
  );
  return true;
}

export async function upsertPropertyDef(c: SqlConnection, d: SaveSpherePropertyDef): Promise<boolean> {
  const checked = validPropertyDef(d);
  if (checked === null) return false;
  const held = await c.first<{ revision: number; kind: string }>('SELECT revision, kind FROM property_defs WHERE id = ?', d.id);
  if (held !== null && held.revision > d.revision) return true;
  await c.run(
    `INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET type_id = excluded.type_id, name = excluded.name, kind = excluded.kind, config = excluded.config, builtin = excluded.builtin, position = excluded.position,
       revision = excluded.revision, created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, needs_review = excluded.needs_review, conflict_of = excluded.conflict_of`,
    d.id, d.typeId, d.name, checked.kind, JSON.stringify(checked.config), flag(d.builtin), d.position, d.revision, d.createdAt, d.updatedAt, d.deletedAt, flag(d.needsReview), d.conflictOf,
  );
  // A kind change (the Hub allows it for an owner definition) leaves values stored under the old kind's column unreadable: drop them (the Hub does the same on its side).
  if (held !== null && held.kind !== checked.kind) await c.run('DELETE FROM item_properties WHERE property_id = ?', d.id);
  return true;
}

export async function upsertView(c: SqlConnection, v: SaveSphereView): Promise<boolean> {
  if (!validView(v)) return false;
  const held = await heldRevision(c, 'views', v.id);
  if (held !== null && held > v.revision) return true;
  await c.run(
    `INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, source = excluded.source, query = excluded.query, visible_properties = excluded.visible_properties,
       page_size = excluded.page_size, position = excluded.position, revision = excluded.revision, created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
       needs_review = excluded.needs_review, conflict_of = excluded.conflict_of`,
    v.id, v.name, v.kind, JSON.stringify(v.source), JSON.stringify(v.query), JSON.stringify(v.visibleProperties), v.pageSize, v.position, v.revision, v.createdAt, v.updatedAt, v.deletedAt, flag(v.needsReview), v.conflictOf,
  );
  return true;
}

export async function upsertSavedSearch(c: SqlConnection, s: SaveSphereSavedSearch): Promise<boolean> {
  if (!validSavedSearch(s)) return false;
  const held = await heldRevision(c, 'saved_searches', s.id);
  if (held !== null && held > s.revision) return true;
  await c.run(
    `INSERT INTO saved_searches(id, name, query, smart_collection_of, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, query = excluded.query, smart_collection_of = excluded.smart_collection_of, position = excluded.position, revision = excluded.revision,
       created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, needs_review = excluded.needs_review, conflict_of = excluded.conflict_of`,
    s.id, s.name, JSON.stringify(s.query), s.smartCollectionOf, s.position, s.revision, s.createdAt, s.updatedAt, s.deletedAt, flag(s.needsReview), s.conflictOf,
  );
  return true;
}

/**
 * Stores one value. `false` when it was refused: no definition for it here, a computed kind, no such item here, or a shape that does not validate (the value is then simply not stored; the next page that
 * carries a newer one replaces it).
 */
export async function upsertItemProperty(c: SqlConnection, p: SaveSphereItemProperty): Promise<boolean> {
  if (!isRevision(p.revision) || typeof p.updatedAt !== 'string' || p.updatedAt === '' || !isPropertyDefId(p.propertyId)) return false;
  const def = await c.first<{ kind: string }>('SELECT kind FROM property_defs WHERE id = ?', p.propertyId);
  if (def === null || !isPropertyKind(def.kind)) return false;
  const kind: PropertyKind = def.kind;
  if ((await c.first('SELECT 1 AS x FROM items WHERE item_id = ?', p.itemId)) === null) return false;
  if (validatePropertyValueShape(kind, p.value).length > 0) return false;
  const held = await c.first<{ revision: number }>('SELECT revision FROM item_properties WHERE item_id = ? AND property_id = ?', p.itemId, p.propertyId);
  // An unacknowledged local edit (Milestone 1021) keeps its optimistic value: the Hub's becomes the base the edit will be merged onto, and what a refusal restores.
  const pending = await readPending(c, p.itemId, p.propertyId);
  if (pending !== undefined) {
    if (p.revision >= pending.baseRevision) await writePending(c, p.itemId, p.propertyId, { base: p.value as ItemPropertyValue, baseRevision: p.revision });
    return true;
  }
  if (held !== null && held.revision > p.revision) return true;
  const col: PropertyValueColumns = propertyValueColumns(kind, p.value as ItemPropertyValue);
  const base = p.base !== null && validatePropertyValueShape(kind, p.base).length === 0 ? JSON.stringify(p.base) : null;
  await c.run(
    `INSERT INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, base, revision, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id, property_id) DO UPDATE SET value_text = excluded.value_text, value_number = excluded.value_number, value_bool = excluded.value_bool, value_date = excluded.value_date,
       value_json = excluded.value_json, base = excluded.base, revision = excluded.revision, updated_at = excluded.updated_at`,
    p.itemId, p.propertyId, col.valueText, col.valueNumber, col.valueBool, col.valueDate, col.valueJson, base, p.revision, p.updatedAt,
  );
  return true;
}

/** A purge of a type: its definitions and their values go with it. A seeded `builtin:*` row is never removed. */
export async function deleteItemType(c: SqlConnection, id: string): Promise<boolean> {
  if (isBuiltinItemTypeId(id)) return false;
  await c.run('DELETE FROM item_properties WHERE property_id IN (SELECT id FROM property_defs WHERE type_id = ?)', id);
  await c.run('DELETE FROM property_defs WHERE type_id = ?', id);
  await c.run('DELETE FROM item_types WHERE id = ? AND builtin = 0', id);
  return true;
}

export async function deletePropertyDef(c: SqlConnection, id: string): Promise<boolean> {
  if ((await c.first('SELECT 1 AS x FROM property_defs WHERE id = ? AND builtin = 1', id)) !== null) return false;
  await c.run('DELETE FROM item_properties WHERE property_id = ?', id);
  await c.run('DELETE FROM property_defs WHERE id = ?', id);
  return true;
}

export async function deleteView(c: SqlConnection, id: string): Promise<void> {
  await c.run('DELETE FROM views WHERE id = ?', id);
}

export async function deleteSavedSearch(c: SqlConnection, id: string): Promise<void> {
  await c.run('DELETE FROM saved_searches WHERE id = ?', id);
}

/** The value was cleared on the Hub (a `delete` row for `<itemId>:<propertyId>`). */
export async function deleteItemProperty(c: SqlConnection, itemId: string, propertyId: string): Promise<void> {
  // An unacknowledged local edit keeps its value; the Hub holding none becomes its base (Milestone 1021).
  const pending = await readPending(c, itemId, propertyId);
  if (pending !== undefined) { await writePending(c, itemId, propertyId, { base: null, baseRevision: pending.baseRevision }); return; }
  await c.run('DELETE FROM item_properties WHERE item_id = ? AND property_id = ?', itemId, propertyId);
}

/** A purge of an item removes the values it held (`removeItem` calls this). */
export async function deleteItemProperties(c: SqlConnection, itemId: string): Promise<void> {
  await c.run('DELETE FROM item_properties WHERE item_id = ?', itemId);
}

// ---- Reads --------------------------------------------------------------------------------------------------------------------------------------

interface VersionRow { revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null }
const versionOf = (r: VersionRow): Pick<ItemTypeRecord, 'revision' | 'createdAt' | 'updatedAt' | 'deletedAt' | 'needsReview' | 'conflictOf'> =>
  ({ revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at, deletedAt: r.deleted_at, needsReview: r.needs_review === 1, conflictOf: r.conflict_of });

export interface StructureListOptions {
  /** Soft-deleted records too (default false: the trash is hidden). */
  includeDeleted?: boolean;
}
const liveClause = (o: StructureListOptions): string => (o.includeDeleted === true ? '' : ' AND deleted_at IS NULL');

interface ItemTypeRow extends VersionRow { id: string; name: string; icon: string; base_kind: ItemTypeRecord['baseKind']; body_template: string | null; default_notebook_id: string | null; builtin: number; position: number }

/** Every item type in `position` order: the nine seeded built-ins and the owner types. */
export async function listItemTypes(c: SqlConnection, options: StructureListOptions = {}): Promise<ItemTypeRecord[]> {
  const rows = await c.all<ItemTypeRow>(`SELECT * FROM item_types WHERE 1 = 1${liveClause(options)} ORDER BY position, id`);
  return rows.map((r) => ({
    id: r.id, name: r.name, icon: r.icon, baseKind: r.base_kind, bodyTemplate: r.body_template, defaultNotebookId: r.default_notebook_id, builtin: r.builtin === 1, position: r.position, ...versionOf(r),
  }));
}

interface PropertyDefRow extends VersionRow { id: string; type_id: string; name: string; kind: PropertyDefKind; config: string; builtin: number; position: number }

function parseJson(text: string): unknown {
  try { return JSON.parse(text) as unknown; } catch { return null; }
}

const defOf = (r: PropertyDefRow): PropertyDefRecord => ({
  id: r.id, typeId: r.type_id, name: r.name, kind: r.kind, config: sanitizePropertyConfig(r.kind, parseJson(r.config)) ?? defaultPropertyConfig(r.kind), builtin: r.builtin === 1, position: r.position, ...versionOf(r),
});

/** The definitions of one type row (a `builtin:*` id or an owner type) in `position` order. */
export async function listPropertyDefs(c: SqlConnection, typeId: string, options: StructureListOptions = {}): Promise<PropertyDefRecord[]> {
  return (await c.all<PropertyDefRow>(`SELECT * FROM property_defs WHERE type_id = ?${liveClause(options)} ORDER BY position, id`, typeId)).map(defOf);
}

export async function getPropertyDef(c: SqlConnection, id: string): Promise<PropertyDefRecord | null> {
  const r = await c.first<PropertyDefRow>('SELECT * FROM property_defs WHERE id = ?', id);
  return r === null ? null : defOf(r);
}

interface ItemPropertyRow {
  item_id: string; property_id: string; kind: string; value_text: string | null; value_number: number | null; value_bool: number | null; value_date: string | null; value_json: string | null;
  base: string | null; revision: number; updated_at: string;
}

/** SQLite's default bound-variable limit is 999 on older builds, so batches stay well under it. */
const CHUNK = 400;

function decodeBase(kind: PropertyKind, text: string | null): ItemPropertyValue | null {
  if (text === null) return null;
  const parsed = parseJson(text);
  return validatePropertyValueShape(kind, parsed).length === 0 ? (parsed as ItemPropertyValue) : null;
}

/**
 * The stored values of the given items, ordered by item then property position. A row whose definition is gone, or whose columns no longer decode, is left out (never thrown).
 */
export async function listItemProperties(c: SqlConnection, itemIds: readonly string[]): Promise<ItemPropertyRecord[]> {
  const out: ItemPropertyRecord[] = [];
  for (let at = 0; at < itemIds.length; at += CHUNK) {
    const ids = itemIds.slice(at, at + CHUNK);
    const marks = ids.map(() => '?').join(', ');
    const rows = await c.all<ItemPropertyRow>(
      `SELECT p.item_id, p.property_id, d.kind, p.value_text, p.value_number, p.value_bool, p.value_date, p.value_json, p.base, p.revision, p.updated_at
         FROM item_properties p JOIN property_defs d ON d.id = p.property_id WHERE p.item_id IN (${marks}) ORDER BY p.item_id, d.position, p.property_id`,
      ...ids,
    );
    for (const r of rows) {
      if (!isPropertyKind(r.kind)) continue;
      const value = propertyValueFromColumns(r.kind, { valueText: r.value_text, valueNumber: r.value_number, valueBool: r.value_bool === null ? null : (r.value_bool === 1 ? 1 : 0), valueDate: r.value_date, valueJson: r.value_json });
      if (value === null) continue;
      out.push({ itemId: r.item_id, propertyId: r.property_id, value, base: decodeBase(r.kind, r.base), revision: r.revision, updatedAt: r.updated_at });
    }
  }
  return out;
}

interface ViewRow extends VersionRow { id: string; name: string; kind: ViewRecord['kind']; source: string; query: string; visible_properties: string; page_size: number; position: number }

const asQuery = (text: string): ViewQuery => { const q = parseJson(text); return validQuery(q) ? q : {}; };

/** The saved views in `position` order. */
export async function listViews(c: SqlConnection, options: StructureListOptions = {}): Promise<ViewRecord[]> {
  return (await c.all<ViewRow>(`SELECT * FROM views WHERE 1 = 1${liveClause(options)} ORDER BY position, id`)).map((r): ViewRecord => {
    const source = parseJson(r.source);
    const visible = parseJson(r.visible_properties);
    return {
      id: r.id, name: r.name, kind: r.kind, source: (isRecord(source) ? source : { kind: 'all' }) as unknown as ViewSource, query: asQuery(r.query),
      visibleProperties: Array.isArray(visible) ? visible.filter((v): v is string => typeof v === 'string') : [], pageSize: r.page_size, position: r.position, ...versionOf(r),
    };
  });
}

interface SavedSearchRow extends VersionRow { id: string; name: string; query: string; smart_collection_of: string | null; position: number }

/** The saved searches (smart-collection queries included) in `position` order. */
export async function listSavedSearches(c: SqlConnection, options: StructureListOptions = {}): Promise<SavedSearchRecord[]> {
  return (await c.all<SavedSearchRow>(`SELECT * FROM saved_searches WHERE 1 = 1${liveClause(options)} ORDER BY position, id`)).map((r): SavedSearchRecord => (
    { id: r.id, name: r.name, query: asQuery(r.query), smartCollectionOf: r.smart_collection_of, position: r.position, ...versionOf(r) }
  ));
}
