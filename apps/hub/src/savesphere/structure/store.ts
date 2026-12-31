import { createHash } from 'node:crypto';
import {
  defaultPropertyConfig, itemPropertyKey, itemTypeRowId, propertyValueColumns, propertyValueFromColumns, sanitizePropertyConfig,
} from '@dude-devtools/savesphere';
import type { ItemBaseKind, ItemPropertyValue, ItemTypeRecord, PropertyDefKind, PropertyDefRecord, PropertyKind, PropertyValueColumns } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { appendFeed } from '../change-feed.js';
import { iso } from '../context.js';

/**
 * The low-level reads and writes of the structure tables (32-SS5, Milestone 1007, PD-243, PD-244), shared by the types, properties and item-properties services: row mapping, the typed value rows of
 * `item_properties`, the feed rows (`item-property` is field level: its id is `<itemId>:<propertyId>`, a clear is a `delete` with a tombstone). None of it opens a transaction; callers run it inside `commit`.
 */

interface TypeRow {
  id: string; name: string; icon: string; base_kind: string; body_template: string | null; default_notebook_id: string | null; builtin: number; position: number;
  revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null;
}

export const TYPE_COLUMNS = 'id, name, icon, base_kind, body_template, default_notebook_id, builtin, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of';

export const toTypeRecord = (row: TypeRow): ItemTypeRecord => ({
  id: row.id,
  name: row.name,
  icon: row.icon,
  baseKind: row.base_kind as ItemBaseKind,
  bodyTemplate: row.body_template,
  defaultNotebookId: row.default_notebook_id,
  builtin: row.builtin === 1,
  position: row.position,
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  deletedAt: row.deleted_at,
  needsReview: row.needs_review === 1,
  conflictOf: row.conflict_of,
});

interface DefRow {
  id: string; type_id: string; name: string; kind: string; config: string; builtin: number; position: number;
  revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null;
}

export const DEF_COLUMNS = 'id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of';

export function toDefRecord(row: DefRow): PropertyDefRecord {
  const kind = row.kind as PropertyDefKind;
  let parsed: unknown = {};
  try { parsed = JSON.parse(row.config); } catch { /* an unreadable config falls back to the kind's default below */ }
  return {
    id: row.id,
    typeId: row.type_id,
    name: row.name,
    kind,
    config: sanitizePropertyConfig(kind, parsed) ?? defaultPropertyConfig(kind),
    builtin: row.builtin === 1,
    position: row.position,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    needsReview: row.needs_review === 1,
    conflictOf: row.conflict_of,
  };
}

export const loadType = (db: Db, id: string): ItemTypeRecord | undefined => {
  const row = db.prepare(`SELECT ${TYPE_COLUMNS} FROM item_types WHERE id = ?`).get(id) as TypeRow | undefined;
  return row === undefined ? undefined : toTypeRecord(row);
};

/** A live type row: it exists, is not soft-deleted and is not a conflict copy. */
export const isLiveRow = (row: { deletedAt: string | null; conflictOf: string | null }): boolean => row.deletedAt === null && row.conflictOf === null;

export const loadDef = (db: Db, id: string): PropertyDefRecord | undefined => {
  const row = db.prepare(`SELECT ${DEF_COLUMNS} FROM property_defs WHERE id = ?`).get(id) as DefRow | undefined;
  return row === undefined ? undefined : toDefRecord(row);
};

/** The LIVE definitions of one type row (not deleted, not a conflict copy), in definition order. */
export const loadLiveDefs = (db: Db, typeId: string): PropertyDefRecord[] =>
  (db.prepare(`SELECT ${DEF_COLUMNS} FROM property_defs WHERE type_id = ? AND deleted_at IS NULL AND conflict_of IS NULL ORDER BY position, id`).all(typeId) as unknown as DefRow[]).map(toDefRecord);

/** Every LIVE definition of every type, for the formula engine (it resolves rollups across types). */
export const loadAllLiveDefs = (db: Db): PropertyDefRecord[] =>
  (db.prepare(`SELECT ${DEF_COLUMNS} FROM property_defs WHERE deleted_at IS NULL AND conflict_of IS NULL ORDER BY type_id, position, id`).all() as unknown as DefRow[]).map(toDefRecord);

/** The type row of an item (`undefined`: no such item, which includes every vault item, because the vault is not in `items`). */
export function itemRow(db: Db, itemId: string): { id: string; type: string; typeRowId: string; revision: number; trashed: boolean; sourceMeta: string | null } | undefined {
  const row = db.prepare('SELECT id, type, type_id, revision, trashed_at, source_meta FROM items WHERE id = ?').get(itemId) as
    { id: string; type: string; type_id: string | null; revision: number; trashed_at: string | null; source_meta: string | null } | undefined;
  if (row === undefined) return undefined;
  return { id: row.id, type: row.type, typeRowId: itemTypeRowId({ type: row.type, typeId: row.type_id }) ?? `builtin:${row.type}`, revision: row.revision, trashed: row.trashed_at !== null, sourceMeta: row.source_meta };
}

/** The `typeRowOfItem` of the value validator: the type row id of an item, `undefined` for an unknown one. */
export const typeRowOfItem = (db: Db) => {
  const stmt = db.prepare('SELECT type, type_id FROM items WHERE id = ?');
  return (itemId: string): string | null | undefined => {
    const row = stmt.get(itemId) as { type: string; type_id: string | null } | undefined;
    return row === undefined ? undefined : itemTypeRowId({ type: row.type, typeId: row.type_id });
  };
};

// ---- Stored values ---------------------------------------------------------------------------------------------------------------------------------

export interface StoredValue {
  itemId: string;
  propertyId: string;
  value: ItemPropertyValue;
  base: ItemPropertyValue | null;
  revision: number;
  updatedAt: string;
  deviceId: string | null;
}

interface ValueRow extends PropertyValueColumns {
  item_id?: string;
  property_id?: string;
  base: string | null;
  revision: number;
  updated_at: string;
  updated_by_device: string | null;
  value_text: string | null;
  value_number: number | null;
  value_bool: 0 | 1 | null;
  value_date: string | null;
  value_json: string | null;
}

const VALUE_COLUMNS = 'item_id, property_id, value_text, value_number, value_bool, value_date, value_json, base, revision, updated_at, updated_by_device';

function parseBase(text: string | null): ItemPropertyValue | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'string' || typeof parsed === 'number' || typeof parsed === 'boolean') return parsed;
    if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string')) return parsed as string[];
  } catch { /* an unreadable base is none */ }
  return null;
}

function toStored(row: ValueRow & { item_id: string; property_id: string }, kind: PropertyKind): StoredValue | undefined {
  const value = propertyValueFromColumns(kind, { valueText: row.value_text, valueNumber: row.value_number, valueBool: row.value_bool, valueDate: row.value_date, valueJson: row.value_json });
  if (value === null) return undefined;
  return { itemId: row.item_id, propertyId: row.property_id, value, base: parseBase(row.base), revision: row.revision, updatedAt: row.updated_at, deviceId: row.updated_by_device };
}

/** The stored value of one item and property, read as `kind` (a row that does not decode is treated as absent). */
export function readStoredValue(db: Db, itemId: string, propertyId: string, kind: PropertyKind): StoredValue | undefined {
  const row = db.prepare(`SELECT ${VALUE_COLUMNS} FROM item_properties WHERE item_id = ? AND property_id = ?`).get(itemId, propertyId) as (ValueRow & { item_id: string; property_id: string }) | undefined;
  return row === undefined ? undefined : toStored(row, kind);
}

/** Every stored value of one property, in item id order, read as `kind`. */
export function readPropertyValues(db: Db, propertyId: string, kind: PropertyKind): StoredValue[] {
  const rows = db.prepare(`SELECT ${VALUE_COLUMNS} FROM item_properties WHERE property_id = ? ORDER BY item_id`).all(propertyId) as unknown as Array<ValueRow & { item_id: string; property_id: string }>;
  return rows.flatMap((row) => { const stored = toStored(row, kind); return stored === undefined ? [] : [stored]; });
}

/** The revision of the cleared value's tombstone (0 when there is none): a value set again continues from it, so a revision never repeats. */
export function clearedRevision(db: Db, itemId: string, propertyId: string): number {
  const row = db.prepare("SELECT revision FROM tombstones WHERE entity_kind = 'item-property' AND entity_id = ?").get(itemPropertyKey(itemId, propertyId)) as { revision: number } | undefined;
  return row?.revision ?? 0;
}

/** When the value was cleared, as the owner did it (`''` when there is no tombstone). */
export function clearedAt(db: Db, itemId: string, propertyId: string): string {
  const row = db.prepare("SELECT deleted_at FROM tombstones WHERE entity_kind = 'item-property' AND entity_id = ?").get(itemPropertyKey(itemId, propertyId)) as { deleted_at: string } | undefined;
  return row?.deleted_at ?? '';
}

/** A clear carries its own edit time on the tombstone (the feed stamps the Hub's receipt time). Call after the `delete` feed row. */
export function stampCleared(db: Db, itemId: string, propertyId: string, editedAt: string): void {
  db.prepare("UPDATE tombstones SET deleted_at = ? WHERE entity_kind = 'item-property' AND entity_id = ?").run(editedAt, itemPropertyKey(itemId, propertyId));
}

export const canonicalValueJson = (value: ItemPropertyValue): string => JSON.stringify(value);

export interface ValueWrite {
  itemId: string;
  propertyId: string;
  kind: PropertyKind;
  value: ItemPropertyValue;
  revision: number;
  /** The merge3 base to record (the value as of the last common state). */
  base: ItemPropertyValue | null;
  updatedAt: string;
  deviceId: string | null;
}

/** Inserts or replaces one stored value row. */
export function putValueRow(db: Db, write: ValueWrite): void {
  const columns = propertyValueColumns(write.kind, write.value);
  db.prepare(
    `INSERT INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, base, revision, updated_at, updated_by_device)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id, property_id) DO UPDATE SET value_text = excluded.value_text, value_number = excluded.value_number, value_bool = excluded.value_bool, value_date = excluded.value_date,
       value_json = excluded.value_json, base = excluded.base, revision = excluded.revision, updated_at = excluded.updated_at, updated_by_device = excluded.updated_by_device`,
  ).run(
    write.itemId, write.propertyId, columns.valueText, columns.valueNumber, columns.valueBool, columns.valueDate, columns.valueJson,
    write.base === null ? null : canonicalValueJson(write.base), write.revision, write.updatedAt, write.deviceId,
  );
}

export function deleteValueRow(db: Db, itemId: string, propertyId: string): boolean {
  return Number(db.prepare('DELETE FROM item_properties WHERE item_id = ? AND property_id = ?').run(itemId, propertyId).changes) > 0;
}

/** The feed row of one value: an `upsert` at the value's own revision, or a `delete` (with its tombstone) for a clear. */
export function feedItemProperty(db: Db, itemId: string, propertyId: string, op: 'upsert' | 'delete', revision: number, at: number, deviceId: string | null): void {
  appendFeed(db, { kind: 'item-property', id: itemPropertyKey(itemId, propertyId), op, revision, at, deviceId });
}

/** A digest of text parts (a confirmation plan, a rebuilt passage): the lower-case hex SHA-256. */
export const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** `iso` re-exported for the services (one import site for the structure folder). */
export { iso };
