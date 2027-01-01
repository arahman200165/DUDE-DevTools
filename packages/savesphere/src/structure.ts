import {
  ITEM_TYPE_NAME_MAX_LENGTH, ITEM_TYPE_TEMPLATE_MAX_LENGTH, FORMULA_SOURCE_MAX_LENGTH, PROPERTY_NAME_MAX_LENGTH, PROPERTY_TEXT_MAX_LENGTH, RELATIONS_PER_PROPERTY_MAX, SAVED_SEARCH_NAME_MAX_LENGTH,
  SELECT_OPTIONS_MAX, SELECT_OPTION_NAME_MAX_LENGTH, VIEW_NAME_MAX_LENGTH, VIEW_PAGE_SIZE_MAX,
} from './limits.js';
import { isItemId } from './ids.js';
import { isItemBaseKind } from './item.js';
import type { ItemBaseKind } from './item.js';

/**
 * Structure (32-SS5, Milestone 1006, PD-243 to PD-246): owner-defined types, properties, views and saved searches, and the shapes they share across the Hub (`savesphere.db` migration 0028), both replicas and the
 * contracts. Nothing here touches a host global; every function is pure.
 *
 * - `item_types` (PD-243): a type is a row. The nine built-in kinds are SEEDED rows with a stable `builtin:<kind>` ID (identical on every store, never emitted to the change feed unless the owner edits one); an owner
 *   type has a UUIDv7 ID and base kind `note`. An item's type row is `items.type_id`, or, when that is NULL, the built-in row of its base kind (`builtinItemTypeId(item.type)`).
 * - `property_defs` (PD-244): a definition belongs to one type row and is keyed by a stable generated ID. A value is NEVER keyed by the property's name, so a rename touches no value and no formula.
 * - `item_properties` (PD-244): one row per (item, property) with a typed value column set. Formulas and rollups (PD-245) are computed kinds: they have definitions but no stored value, ever.
 * - `views` and `saved_searches` (PD-246): saved definitions that sync and are owner-owned.
 */

// ---- Closed sets ----------------------------------------------------------------------------------------------------------------------------------

/** The eight stored property kinds of PD-244. */
export const PROPERTY_KINDS = ['text', 'number', 'checkbox', 'date', 'select', 'multi-select', 'url', 'relation'] as const;
export type PropertyKind = (typeof PROPERTY_KINDS)[number];
/** The computed kinds of PD-245: defined, never stored, never synced as values. */
export const COMPUTED_PROPERTY_KINDS = ['formula', 'rollup'] as const;
export type ComputedPropertyKind = (typeof COMPUTED_PROPERTY_KINDS)[number];
export const PROPERTY_DEF_KINDS = [...PROPERTY_KINDS, ...COMPUTED_PROPERTY_KINDS] as const;
export type PropertyDefKind = (typeof PROPERTY_DEF_KINDS)[number];

/** PD-246: the five view kinds. */
export const VIEW_KINDS = ['list', 'table', 'board', 'calendar', 'gallery'] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];
/** PD-246: where a view reads from. `all` carries no `id`; the others name a type row, a notebook or collection, or a saved search. The vault is never a source (PD-264). */
export const VIEW_SOURCE_KINDS = ['all', 'type', 'notebook', 'collection', 'saved-search'] as const;
export type ViewSourceKind = (typeof VIEW_SOURCE_KINDS)[number];

/** PD-245: the rollup aggregates. */
export const ROLLUP_AGGREGATES = ['count', 'sum', 'min', 'max', 'average', 'percent-checked', 'earliest', 'latest', 'unique'] as const;
export type RollupAggregate = (typeof ROLLUP_AGGREGATES)[number];

/** PD-244: how a `date` property reads a date-time against the owner's time-zone rule. `floating` keeps the wall-clock text; `utc` pins it to UTC; `owner` follows the owner's setting. */
export const DATE_TIME_ZONE_RULES = ['owner', 'utc', 'floating'] as const;
export type DateTimeZoneRule = (typeof DATE_TIME_ZONE_RULES)[number];

/**
 * Change-feed kinds of the structure entities (the hyphenated spelling the other kinds use, `item-tag`). A definition, view or saved search is an upsert of the entity's own record at its `revision` (a
 * soft delete is an upsert with `deletedAt` set; a purge is a `delete` with a tombstone). An `item-property` row is FIELD-LEVEL: its ID is `<itemId>:<propertyId>` (`itemPropertyKey`), its `revision` the value's
 * own revision, an `upsert` means "read this one value again" and a `delete` (with a tombstone, add-wins) means the value was cleared.
 */
export const STRUCTURE_FEED_KINDS = ['item-type', 'property-def', 'view', 'saved-search', 'item-property'] as const;
export type StructureFeedKind = (typeof STRUCTURE_FEED_KINDS)[number];

// ---- Built-in types -------------------------------------------------------------------------------------------------------------------------------

/** The fixed `created_at` and `updated_at` of every seeded built-in row, so the seed is identical on every store. */
export const BUILTIN_ITEM_TYPE_SEEDED_AT = '2026-12-13T00:00:00.000Z';

export interface BuiltinItemTypeSeed {
  id: string;
  name: string;
  icon: string;
  baseKind: ItemBaseKind;
  position: number;
}

/** The nine seeded `item_types` rows of migration 0028 (and of the replicas' matching versions), in `position` order. Milestone 1009 seeds the built-in properties and templates. */
export const BUILTIN_ITEM_TYPES: readonly BuiltinItemTypeSeed[] = [
  { id: 'builtin:note', name: 'Note', icon: 'note', baseKind: 'note', position: 0 },
  { id: 'builtin:file', name: 'File', icon: 'file', baseKind: 'file', position: 1 },
  { id: 'builtin:bookmark', name: 'Bookmark', icon: 'bookmark', baseKind: 'bookmark', position: 2 },
  { id: 'builtin:canvas', name: 'Canvas', icon: 'canvas', baseKind: 'canvas', position: 3 },
  { id: 'builtin:task', name: 'Task', icon: 'task', baseKind: 'task', position: 4 },
  { id: 'builtin:journal', name: 'Journal', icon: 'journal', baseKind: 'journal', position: 5 },
  { id: 'builtin:flashcard', name: 'Flashcard', icon: 'flashcard', baseKind: 'flashcard', position: 6 },
  { id: 'builtin:person', name: 'Person', icon: 'person', baseKind: 'person', position: 7 },
  { id: 'builtin:event', name: 'Event', icon: 'event', baseKind: 'event', position: 8 },
];

export const BUILTIN_ITEM_TYPE_ID_PREFIX = 'builtin:';

/** The seeded type row of a base kind: `builtin:<kind>`. */
export function builtinItemTypeId(kind: ItemBaseKind): string {
  return `${BUILTIN_ITEM_TYPE_ID_PREFIX}${kind}`;
}

export function isBuiltinItemTypeId(value: unknown): value is string {
  return typeof value === 'string' && BUILTIN_ITEM_TYPES.some((type) => type.id === value);
}

/** The type row an item has: its `type_id`, or the built-in row of its base kind when that is null (a vault type has none: null). */
export function itemTypeRowId(item: { type: string; typeId?: string | null }): string | null {
  if (item.typeId !== undefined && item.typeId !== null) return item.typeId;
  return isItemBaseKind(item.type) ? builtinItemTypeId(item.type) : null;
}

/** A type ID the store accepts: a seeded `builtin:` ID or a UUIDv7. */
export function isItemTypeId(value: unknown): value is string {
  return isBuiltinItemTypeId(value) || isItemId(value);
}

/** A property definition ID: a UUIDv7, or `builtin:<kind>:<key>` for a built-in property (seeded by Milestone 1009). Never the property's name. */
export function isPropertyDefId(value: unknown): value is string {
  return isItemId(value) || (typeof value === 'string' && /^builtin:[a-z]+:[a-z0-9_]{1,40}$/.test(value));
}

export const isViewId = isItemId;
export const isSavedSearchId = isItemId;

/** The ID of one stored value, `<itemId>:<propertyId>`: the change-feed ID of an `item-property` row. An item ID has no colon, so the first one splits it. */
export function itemPropertyKey(itemId: string, propertyId: string): string {
  return `${itemId}:${propertyId}`;
}

export function parseItemPropertyKey(key: string): { itemId: string; propertyId: string } | null {
  const at = key.indexOf(':');
  if (at < 0) return null;
  const itemId = key.slice(0, at);
  const propertyId = key.slice(at + 1);
  return isItemId(itemId) && isPropertyDefId(propertyId) ? { itemId, propertyId } : null;
}

/**
 * The comparison key of a type or property name: NFC, trimmed, case-folded. SQLite's NOCASE folds only ASCII, so the Hub's unique index is the backstop and a service checks this key for every other letter (PD-243:
 * a type name is unique case-insensitively; a property name is unique within its type).
 */
export function structureNameKey(name: string): string {
  return name.normalize('NFC').trim().toLowerCase();
}

function boundedName(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}
export const isValidItemTypeName = (value: unknown): value is string => boundedName(value, ITEM_TYPE_NAME_MAX_LENGTH);
export const isValidPropertyName = (value: unknown): value is string => boundedName(value, PROPERTY_NAME_MAX_LENGTH);
export const isValidViewName = (value: unknown): value is string => boundedName(value, VIEW_NAME_MAX_LENGTH);
export const isValidSavedSearchName = (value: unknown): value is string => boundedName(value, SAVED_SEARCH_NAME_MAX_LENGTH);
export const isValidItemTypeTemplate = (value: unknown): value is string => typeof value === 'string' && value.length <= ITEM_TYPE_TEMPLATE_MAX_LENGTH;

// ---- Records --------------------------------------------------------------------------------------------------------------------------------------

/** The version fields every structure entity carries (the pattern of `collections`): a monotonic `revision`, ISO-8601 UTC timestamps and a soft-delete mark (`deletedAt`, the trash). */
export interface StructureVersion {
  revision: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  /** Set on a conflict copy and on a definition whose merge needs the owner's eyes (PD-159). */
  needsReview: boolean;
  /** The ID of the definition this one is a conflict copy of; null otherwise. */
  conflictOf: string | null;
}

export interface ItemTypeRecord extends StructureVersion {
  id: string;
  name: string;
  /** An opaque short icon name from the existing icon set. */
  icon: string;
  /** `note` for an owner type; the type's own kind for a built-in. */
  baseKind: ItemBaseKind;
  bodyTemplate: string | null;
  defaultNotebookId: string | null;
  builtin: boolean;
  position: number;
}

export interface SelectOption {
  /** Stable within the property: `[A-Za-z0-9_-]{1,32}`. A value stores option IDs, never names. */
  id: string;
  name: string;
  /** A closed theme-token name, or null for the default. */
  color: string | null;
}

export interface SelectPropertyConfig { options: SelectOption[] }
export interface DatePropertyConfig { includeTime: boolean; timeZone: DateTimeZoneRule }
export interface RelationPropertyConfig { targetTypeId: string | null }
export interface FormulaPropertyConfig { source: string }
/** `reverse` (32-SS6, Milestone 1097): the relation belongs to another type and targets this one; the rollup reads the items that link here through it. */
export interface RollupPropertyConfig { relationPropertyId: string; targetPropertyId: string | null; aggregate: RollupAggregate; reverse?: boolean }
export type EmptyPropertyConfig = Record<string, never>;
export type PropertyConfig = EmptyPropertyConfig | SelectPropertyConfig | DatePropertyConfig | RelationPropertyConfig | FormulaPropertyConfig | RollupPropertyConfig;

export interface PropertyDefRecord extends StructureVersion {
  id: string;
  typeId: string;
  name: string;
  kind: PropertyDefKind;
  config: PropertyConfig;
  /** A seeded built-in property (Milestone 1009): it cannot be deleted or change kind. */
  builtin: boolean;
  position: number;
}

/** The value of one property, by kind: `text` and `url` a string; `number` a finite number; `checkbox` a boolean; `date` an ISO date (`YYYY-MM-DD`) or UTC instant; `select` one option ID; `multi-select` option IDs; `relation` item IDs. */
export type ItemPropertyValue = string | number | boolean | string[];

export interface ItemPropertyRecord {
  itemId: string;
  propertyId: string;
  /** Null never appears on a stored row: clearing a value deletes the row (a `delete` feed row with a tombstone). */
  value: ItemPropertyValue;
  /** The `merge3` base: the value as of the last common state with the Hub (null before the first sync). */
  base: ItemPropertyValue | null;
  revision: number;
  updatedAt: string;
}

export interface ViewSource { kind: ViewSourceKind; id?: string }
/** Filters, sorts and grouping stay opaque JSON until the portable query model of Milestone 1011 narrows them; the bounds here are the PD-246 ones. */
export interface ViewQuery {
  text?: string;
  filters?: Array<Record<string, unknown>>;
  sorts?: Array<Record<string, unknown>>;
  groupBy?: string | null;
}

export interface ViewRecord extends StructureVersion {
  id: string;
  name: string;
  kind: ViewKind;
  source: ViewSource;
  query: ViewQuery;
  /** Property definition IDs, in display order. */
  visibleProperties: string[];
  pageSize: number;
  position: number;
}

export interface SavedSearchRecord extends StructureVersion {
  id: string;
  name: string;
  query: ViewQuery;
  /** The collection this search is the membership of (a smart collection, PD-246); null for a plain saved search. */
  smartCollectionOf: string | null;
  position: number;
}

// ---- Property values and the typed columns --------------------------------------------------------------------------------------------------------

/** The typed value columns of `item_properties`: at most one is set. `valueJson` holds a select (a JSON string), a multi-select and a relation (JSON arrays). */
export interface PropertyValueColumns {
  valueText: string | null;
  valueNumber: number | null;
  valueBool: 0 | 1 | null;
  valueDate: string | null;
  valueJson: string | null;
}

const OPTION_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export const isPropertyKind = (value: unknown): value is PropertyKind => typeof value === 'string' && (PROPERTY_KINDS as readonly string[]).includes(value);
export const isComputedPropertyKind = (value: unknown): value is ComputedPropertyKind => typeof value === 'string' && (COMPUTED_PROPERTY_KINDS as readonly string[]).includes(value);
export const isPropertyDefKind = (value: unknown): value is PropertyDefKind => typeof value === 'string' && (PROPERTY_DEF_KINDS as readonly string[]).includes(value);
export const isViewKind = (value: unknown): value is ViewKind => typeof value === 'string' && (VIEW_KINDS as readonly string[]).includes(value);
export const isViewSourceKind = (value: unknown): value is ViewSourceKind => typeof value === 'string' && (VIEW_SOURCE_KINDS as readonly string[]).includes(value);
export const isRollupAggregate = (value: unknown): value is RollupAggregate => typeof value === 'string' && (ROLLUP_AGGREGATES as readonly string[]).includes(value);
export const isOptionId = (value: unknown): value is string => typeof value === 'string' && OPTION_ID_RE.test(value);

/** A date (`YYYY-MM-DD`) or a UTC instant (`YYYY-MM-DDTHH:MM:SS[.sss]Z`) that names a real moment. */
export function isPropertyDate(value: unknown): value is string {
  if (typeof value !== 'string' || (!DATE_RE.test(value) && !INSTANT_RE.test(value))) return false;
  const ms = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(ms)) return false;
  // Date.parse rolls 2026-02-31 over to March: require the calendar day to survive a round trip.
  return new Date(ms).toISOString().slice(0, 10) === value.slice(0, 10);
}

/**
 * Structural validation of one value for a STORED kind: its JavaScript shape and the shared limits (text and url 10,000 characters, a multi-select at most 100 distinct option IDs, a relation at most 100 distinct item
 * IDs). It does not read the definition: that an option belongs to the property, or a relation points at the configured target type, is checked by the Hub against the definition (Milestone 1007). Returns problems as
 * field names, or an empty list.
 */
export function validatePropertyValueShape(kind: PropertyKind, value: unknown): string[] {
  switch (kind) {
    case 'text':
    case 'url':
      return typeof value === 'string' && value.length > 0 && value.length <= PROPERTY_TEXT_MAX_LENGTH ? [] : ['value'];
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? [] : ['value'];
    case 'checkbox':
      return typeof value === 'boolean' ? [] : ['value'];
    case 'date':
      return isPropertyDate(value) ? [] : ['value'];
    case 'select':
      return isOptionId(value) ? [] : ['value'];
    case 'multi-select':
      return Array.isArray(value) && value.length > 0 && value.length <= SELECT_OPTIONS_MAX && value.every(isOptionId) && new Set(value).size === value.length ? [] : ['value'];
    case 'relation':
      return Array.isArray(value) && value.length > 0 && value.length <= RELATIONS_PER_PROPERTY_MAX && value.every(isItemId) && new Set(value).size === value.length ? [] : ['value'];
  }
}

/** The typed columns a value is stored in. The value must already be valid for its kind. */
export function propertyValueColumns(kind: PropertyKind, value: ItemPropertyValue): PropertyValueColumns {
  const empty: PropertyValueColumns = { valueText: null, valueNumber: null, valueBool: null, valueDate: null, valueJson: null };
  switch (kind) {
    case 'text':
    case 'url':
      return { ...empty, valueText: value as string };
    case 'number':
      return { ...empty, valueNumber: value as number };
    case 'checkbox':
      return { ...empty, valueBool: value ? 1 : 0 };
    case 'date':
      return { ...empty, valueDate: value as string };
    case 'select':
    case 'multi-select':
    case 'relation':
      return { ...empty, valueJson: JSON.stringify(value) };
  }
}

/** The value a column set holds for a kind, or null when the matching column is empty or unreadable (a row whose JSON does not parse is treated as absent, never thrown). */
export function propertyValueFromColumns(kind: PropertyKind, columns: PropertyValueColumns): ItemPropertyValue | null {
  switch (kind) {
    case 'text':
    case 'url':
      return columns.valueText;
    case 'number':
      return columns.valueNumber;
    case 'checkbox':
      return columns.valueBool === null ? null : columns.valueBool === 1;
    case 'date':
      return columns.valueDate;
    case 'select':
    case 'multi-select':
    case 'relation': {
      if (columns.valueJson === null) return null;
      try {
        const parsed: unknown = JSON.parse(columns.valueJson);
        return kind === 'select' ? (typeof parsed === 'string' ? parsed : null) : Array.isArray(parsed) && parsed.every((x) => typeof x === 'string') ? (parsed as string[]) : null;
      } catch {
        return null;
      }
    }
  }
}

// ---- Definition config ----------------------------------------------------------------------------------------------------------------------------

export function defaultPropertyConfig(kind: PropertyDefKind): PropertyConfig {
  switch (kind) {
    case 'select':
    case 'multi-select':
      return { options: [] };
    case 'date':
      return { includeTime: false, timeZone: 'owner' };
    case 'relation':
      return { targetTypeId: null };
    case 'formula':
      return { source: '' };
    case 'rollup':
      return { relationPropertyId: '', targetPropertyId: null, aggregate: 'count' };
    default:
      return {};
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The closed, normalized config for a definition kind, or null when `raw` is not valid for it. Unknown keys are dropped (a definition is rebuilt from its closed fields, never spread), a select has at most 100
 * options with distinct IDs and distinct case-folded names, a formula source at most 1,000 characters. A rollup's relation and target must be property IDs; that they exist, are of the right kind and do not form a
 * cycle is checked at save time against the type (Milestones 1007 and 1008).
 */
export function sanitizePropertyConfig(kind: PropertyDefKind, raw: unknown): PropertyConfig | null {
  const source = raw === undefined || raw === null ? {} : raw;
  if (!isRecord(source)) return null;
  switch (kind) {
    case 'select':
    case 'multi-select': {
      const list = source['options'] === undefined ? [] : source['options'];
      if (!Array.isArray(list) || list.length > SELECT_OPTIONS_MAX) return null;
      const options: SelectOption[] = [];
      const ids = new Set<string>();
      const names = new Set<string>();
      for (const item of list) {
        if (!isRecord(item) || !isOptionId(item['id']) || !boundedName(item['name'], SELECT_OPTION_NAME_MAX_LENGTH)) return null;
        const color = item['color'];
        if (color !== undefined && color !== null && (typeof color !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(color))) return null;
        const key = structureNameKey(item['name']);
        if (ids.has(item['id']) || names.has(key)) return null;
        ids.add(item['id']);
        names.add(key);
        options.push({ id: item['id'], name: item['name'], color: typeof color === 'string' ? color : null });
      }
      return { options };
    }
    case 'date': {
      const includeTime = source['includeTime'] === undefined ? false : source['includeTime'];
      const timeZone = source['timeZone'] === undefined ? 'owner' : source['timeZone'];
      if (typeof includeTime !== 'boolean' || typeof timeZone !== 'string' || !(DATE_TIME_ZONE_RULES as readonly string[]).includes(timeZone)) return null;
      return { includeTime, timeZone: timeZone as DateTimeZoneRule };
    }
    case 'relation': {
      const target = source['targetTypeId'] === undefined ? null : source['targetTypeId'];
      if (target !== null && !isItemTypeId(target)) return null;
      return { targetTypeId: target };
    }
    case 'formula': {
      const text = source['source'];
      return typeof text === 'string' && text.length <= FORMULA_SOURCE_MAX_LENGTH ? { source: text } : null;
    }
    case 'rollup': {
      const relation = source['relationPropertyId'];
      const target = source['targetPropertyId'] === undefined ? null : source['targetPropertyId'];
      const aggregate = source['aggregate'];
      const reverse = source['reverse'] === undefined ? false : source['reverse'];
      if (typeof reverse !== 'boolean') return null;
      if (!isPropertyDefId(relation) || (target !== null && !isPropertyDefId(target)) || !isRollupAggregate(aggregate)) return null;
      return { relationPropertyId: relation, targetPropertyId: target, aggregate, ...(reverse ? { reverse } : {}) };
    }
    default:
      return Object.keys(source).length === 0 ? {} : null;
  }
}

/** The page size a view or saved search accepts: an integer from 1 to 200. */
export const isViewPageSize = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= VIEW_PAGE_SIZE_MAX;
