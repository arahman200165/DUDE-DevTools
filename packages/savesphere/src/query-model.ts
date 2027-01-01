import { isItemBaseKind } from './item.js';
import type { ItemBaseKind } from './item.js';
import type { ItemPropertyValue, PropertyConfig, PropertyDefKind } from './structure.js';

/**
 * The portable query model (32-SS5, Milestone 1011, PD-246). ONE model, three evaluators: `compileQuerySql` (query-sql.ts: the Hub, the Device Agent replica and the Android replica), `evaluateQuery` (query-eval.ts:
 * the web read cache, the candidate-scan residual and the parity oracle) and `validateQuery` (query-validate.ts: the strict gate every route and every replica applies).
 *
 * Semantics every implementation shares (the SQL-versus-evaluator parity spec in `apps/hub` is what holds them to it):
 *
 * - **Scope.** The vault is never a source and is never returned: only the nine base kinds are candidates. A trashed item is hidden unless the query mentions trash anywhere (a `trashed` flag or a `trashed` date
 *   condition): `queryMentionsTrash`.
 * - **Groups.** Filter groups are ANDed; the conditions of a group are combined by its `mode` (`and` or `or`). A group with no condition matches everything.
 * - **Text.** `text` goes through `toFtsQuery` (every term quoted) and matches an item whose title or any passage matches; text that holds no searchable term matches nothing. Relevance sorts best match first.
 * - **Case.** Text comparisons fold ASCII only (SQLite's `NOCASE` and `LIKE`), never Unicode, so every store agrees.
 * - **Dates** compare on the UTC day (the first ten characters) unless the query names a `timeZone`, which reads instants on that zone's day. Relative dates resolve against the caller's `now` (the clock is injected, never read here); the week starts on Monday.
 * - **Empty.** A value is empty when it is missing, or an empty string, or an empty list. A missing checkbox is false. `is-not` and `not-contains` style operators match an empty value.
 * - **Order.** The sort is the explicit sorts, then the item ID ascending. An empty sort key sorts LAST in both directions. Text keys compare in `NOCASE` order (ASCII folded, then by code point), everything else
 *   in its natural order. With a group, the group's order keys lead (so a page holds contiguous groups).
 * - **Cursor.** A keyset cursor holds the last row's order keys and ID, bound to the query's `queryHash`; it is opaque and cheap to verify.
 */

// ---- Closed sets ---------------------------------------------------------------------------------------------------------------------------------

export const QUERY_SOURCE_KINDS = ['all', 'type', 'notebook', 'collection', 'saved-search'] as const;
export type QuerySourceKind = (typeof QUERY_SOURCE_KINDS)[number];

export const QUERY_GROUP_MODES = ['and', 'or'] as const;
export type QueryGroupMode = (typeof QUERY_GROUP_MODES)[number];

export const QUERY_CONDITION_FIELDS = ['property', 'tags', 'collections', 'date', 'type', 'links', 'inbox', 'flag'] as const;
export type QueryConditionField = (typeof QUERY_CONDITION_FIELDS)[number];

/** Operators by operand family. A property condition's family follows the property kind (a computed property: its result type). */
export const TEXT_OPERATORS = ['contains', 'equals', 'not-equals', 'empty', 'not-empty'] as const;
export const URL_OPERATORS = ['contains', 'empty', 'not-empty'] as const;
export const NUMBER_OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not-empty'] as const;
export const CHECKBOX_OPERATORS = ['is'] as const;
export const DATE_OPERATORS = ['before', 'after', 'on', 'between', 'relative', 'empty', 'not-empty'] as const;
export const SELECT_OPERATORS = ['is', 'is-not', 'any-of', 'empty', 'not-empty'] as const;
export const MULTI_SELECT_OPERATORS = ['has', 'has-any', 'has-all', 'empty', 'not-empty'] as const;
export const RELATION_OPERATORS = ['has', 'has-any', 'empty', 'not-empty'] as const;
export const LIST_OPERATORS = ['empty', 'not-empty'] as const;
/** Every operator a property condition accepts. */
export const PROPERTY_OPERATORS = [
  'contains', 'equals', 'not-equals', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is', 'is-not', 'any-of', 'has', 'has-any', 'has-all', 'before', 'after', 'on', 'relative', 'empty', 'not-empty',
] as const;
export type PropertyOperator = (typeof PROPERTY_OPERATORS)[number];

export const TAG_OPERATORS = ['has', 'has-any', 'has-all', 'empty'] as const;
export const COLLECTION_OPERATORS = ['in', 'in-descendants', 'empty'] as const;
export const ITEM_DATE_FIELDS = ['created', 'updated', 'trashed'] as const;
export type ItemDateField = (typeof ITEM_DATE_FIELDS)[number];
export const ITEM_TYPE_OPERATORS = ['kind-is', 'type-is'] as const;
/** `links-to X`: the item has a link to X (it is one of X's backlinks). `linked-from X`: X has a link to the item. `has-backlink`: any live item links to it. */
export const LINK_OPERATORS = ['links-to', 'linked-from', 'has-backlink', 'no-backlink'] as const;
/** `in-inbox`: untriaged and not snoozed at `now`. `snoozed`: untriaged and snoozed past `now`. `not-in-inbox`: triaged. */
export const INBOX_STATES = ['in-inbox', 'snoozed', 'not-in-inbox'] as const;
export const ITEM_FLAGS = ['pinned', 'archived', 'trashed', 'needs-review'] as const;
export type ItemFlag = (typeof ITEM_FLAGS)[number];

export const RELATIVE_DATES = ['today', 'this-week', 'this-month', 'next-days', 'past-days'] as const;
export type RelativeDate = (typeof RELATIVE_DATES)[number];

export const QUERY_SORT_FIELDS = ['property', 'title', 'created', 'updated', 'relevance'] as const;
export type QuerySortField = (typeof QUERY_SORT_FIELDS)[number];
export const QUERY_SORT_DIRECTIONS = ['asc', 'desc'] as const;
export type QuerySortDirection = (typeof QUERY_SORT_DIRECTIONS)[number];
export const DATE_BUCKETS = ['day', 'week', 'month', 'year'] as const;
export type DateBucket = (typeof DATE_BUCKETS)[number];

/** The result type of a computed property (PD-245), which decides the operators a filter over it accepts. The caller reads it from the formula type-checker. */
export const COMPUTED_RESULT_TYPES = ['number', 'text', 'checkbox', 'date', 'list'] as const;
export type ComputedResultType = (typeof COMPUTED_RESULT_TYPES)[number];

/** The closed error codes of `validateQuery` and the two evaluators. */
export const QUERY_ERROR_CODES = [
  'invalid-shape', 'unknown-key', 'invalid-source', 'invalid-text', 'text-too-long', 'too-many-groups', 'too-many-conditions', 'invalid-group', 'invalid-condition', 'unknown-field',
  'invalid-property-id', 'unknown-property', 'computed-unresolved', 'invalid-operator', 'invalid-value', 'invalid-date', 'invalid-number', 'too-many-values', 'invalid-id', 'invalid-tag', 'too-many-sorts', 'invalid-sort',
  'unsortable-property', 'relevance-without-text', 'invalid-group-by', 'ungroupable-property', 'invalid-visible-properties', 'invalid-page-size', 'invalid-cursor', 'cursor-mismatch', 'unexpanded-source',
] as const;
export type QueryErrorCode = (typeof QUERY_ERROR_CODES)[number];

/** `path` is where the problem is, as a property path into the query (`filters[0].conditions[2].op`, `sorts[1].propertyId`); `''` is the query itself. */
export interface QueryIssue {
  code: QueryErrorCode;
  path: string;
  message: string;
}

// ---- The query -----------------------------------------------------------------------------------------------------------------------------------

export interface QuerySource {
  kind: QuerySourceKind;
  /** A type row ID, a collection or notebook ID or a saved search ID; absent for `all`. */
  id?: string;
}

/** One condition. Which operand fields are present follows the operator; `validateQuery` rejects any other key and returns the condition with only the operand fields its operator uses. */
export interface QueryPropertyCondition {
  field: 'property';
  propertyId: string;
  op: PropertyOperator;
  value?: string | number | boolean;
  values?: string[];
  from?: string | number;
  to?: string | number;
  relative?: RelativeDate;
  days?: number;
}
export interface QueryTagCondition { field: 'tags'; op: (typeof TAG_OPERATORS)[number]; value?: string; values?: string[] }
export interface QueryCollectionCondition { field: 'collections'; op: (typeof COLLECTION_OPERATORS)[number]; values?: string[] }
export interface QueryDateCondition {
  field: 'date';
  dateField: ItemDateField;
  op: (typeof DATE_OPERATORS)[number];
  value?: string;
  from?: string;
  to?: string;
  relative?: RelativeDate;
  days?: number;
}
export interface QueryTypeCondition { field: 'type'; op: (typeof ITEM_TYPE_OPERATORS)[number]; values: string[] }
export interface QueryLinkCondition { field: 'links'; op: (typeof LINK_OPERATORS)[number]; value?: string }
export interface QueryInboxCondition { field: 'inbox'; state: (typeof INBOX_STATES)[number] }
export interface QueryFlagCondition { field: 'flag'; flag: ItemFlag; value: boolean }
export type QueryCondition =
  | QueryPropertyCondition
  | QueryTagCondition
  | QueryCollectionCondition
  | QueryDateCondition
  | QueryTypeCondition
  | QueryLinkCondition
  | QueryInboxCondition
  | QueryFlagCondition;

export interface QueryFilterGroup {
  mode: QueryGroupMode;
  conditions: QueryCondition[];
}

export type QuerySort =
  | { by: 'property'; propertyId: string; dir: QuerySortDirection }
  | { by: 'title' | 'created' | 'updated' | 'relevance'; dir: QuerySortDirection };

export interface QueryGroup {
  propertyId: string;
  /** Required for a date property, refused otherwise. */
  bucket?: DateBucket;
}

/** A validated, canonical query: every field present, defaults filled, keys in a fixed order (so its JSON is canonical). */
export interface SavesphereQuery {
  source: QuerySource;
  /** The full-text query as typed; `''` for none. */
  text: string;
  filters: QueryFilterGroup[];
  sorts: QuerySort[];
  group: QueryGroup | null;
  visibleProperties: string[];
  pageSize: number;
  cursor: string | null;
  /** The IANA zone instants are read in for day comparisons (32-SS6, Milestone 1095). Absent: the UTC day. */
  timeZone?: string;
}

/** A property definition as the query model needs it (a `PropertyDefRecord` is assignable). A computed definition carries the result type the formula checker found and whether it is volatile (reads `now()` or `today()`, directly or through others). */
export interface QueryPropertyDef {
  id: string;
  kind: PropertyDefKind;
  config: PropertyConfig | Record<string, unknown>;
  deletedAt?: string | null;
  conflictOf?: string | null;
  resultType?: ComputedResultType;
  volatile?: boolean;
}

export type QueryScalarFamily = 'text' | 'url' | 'number' | 'checkbox' | 'date' | 'select' | 'multi-select' | 'relation' | 'list';

/** The operand family of a property definition, or null when it has none (a computed definition whose result type is unknown). */
export function propertyFamily(def: Pick<QueryPropertyDef, 'kind' | 'resultType'>): QueryScalarFamily | null {
  if (def.kind === 'formula' || def.kind === 'rollup') return def.resultType === undefined ? null : def.resultType;
  return def.kind;
}

export const isComputedDef = (def: Pick<QueryPropertyDef, 'kind'>): boolean => def.kind === 'formula' || def.kind === 'rollup';

export function operatorsOfFamily(family: QueryScalarFamily): readonly string[] {
  switch (family) {
    case 'text': return TEXT_OPERATORS;
    case 'url': return URL_OPERATORS;
    case 'number': return NUMBER_OPERATORS;
    case 'checkbox': return CHECKBOX_OPERATORS;
    case 'date': return DATE_OPERATORS;
    case 'select': return SELECT_OPERATORS;
    case 'multi-select': return MULTI_SELECT_OPERATORS;
    case 'relation': return RELATION_OPERATORS;
    case 'list': return LIST_OPERATORS;
  }
}

// ---- Computed values (the evaluator's host) ------------------------------------------------------------------------------------------------------

export type ComputedScalar = null | number | string | boolean;
export type ComputedValue = ComputedScalar | readonly ComputedScalar[];
/** What a host returns for a computed property of one item: the value, or the typed error the formula engine reported. An error filters and sorts like an empty value. */
export type ComputedResult = { ok: true; value: ComputedValue } | { ok: false; code: string; message?: string };

// ---- Text and dates ------------------------------------------------------------------------------------------------------------------------------

/** ASCII-only lowercase (SQLite `NOCASE`, `LIKE` and `lower()` fold ASCII only, so every store agrees). */
export function foldAscii(text: string): string {
  return text.replace(/[A-Z]+/g, (run) => run.toLowerCase());
}

/** SQLite `NOCASE` order: ASCII folded, then by code point (the order of the UTF-8 bytes). Negative, zero or positive. */
export function compareNoCase(a: string, b: string): number {
  return compareBinary(foldAscii(a), foldAscii(b));
}

/** Code point order (the order SQLite's BINARY collation gives UTF-8 text). */
export function compareBinary(a: string, b: string): number {
  if (a === b) return 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    // UTF-16 code units order differs from code point order only for a surrogate against a high BMP unit; resolve it by code point.
    const cx = a.codePointAt(i) ?? x;
    const cy = b.codePointAt(i) ?? y;
    return cx < cy ? -1 : 1;
  }
  return a.length < b.length ? -1 : 1;
}

export const dayOf = (value: string): string => value.slice(0, 10);

const DAY_MS = 86_400_000;
const parseDay = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const formatDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** `day` plus `n` days (n may be negative), as `YYYY-MM-DD`. */
export const addDays = (day: string, n: number): string => formatDay(parseDay(day) + n * DAY_MS);

/** The Monday on or before `day`. */
export function weekStart(day: string): string {
  const weekday = new Date(parseDay(day)).getUTCDay(); // 0 = Sunday
  return addDays(day, -((weekday + 6) % 7));
}

/** An inclusive range of UTC days; a missing end is open. */
export interface DayRange { from: string | null; to: string | null }

export interface DateOperand {
  op: (typeof DATE_OPERATORS)[number];
  value?: string | number | boolean;
  from?: string | number;
  to?: string | number;
  relative?: RelativeDate;
  days?: number;
}

/** The inclusive day range a date operator selects at `now` (an ISO instant), or null for `empty` and `not-empty`. */
export function resolveDayRange(operand: DateOperand, now: string): DayRange | null {
  const today = dayOf(now);
  switch (operand.op) {
    case 'before': return { from: null, to: addDays(dayOf(String(operand.value)), -1) };
    case 'after': return { from: addDays(dayOf(String(operand.value)), 1), to: null };
    case 'on': return { from: dayOf(String(operand.value)), to: dayOf(String(operand.value)) };
    case 'between': return { from: dayOf(String(operand.from)), to: dayOf(String(operand.to)) };
    case 'relative': {
      switch (operand.relative) {
        case 'today': return { from: today, to: today };
        case 'this-week': { const start = weekStart(today); return { from: start, to: addDays(start, 6) }; }
        case 'this-month': return { from: `${today.slice(0, 7)}-01`, to: addDays(`${addMonth(today)}-01`, -1) };
        case 'next-days': return { from: today, to: addDays(today, operand.days ?? 0) };
        case 'past-days': return { from: addDays(today, -(operand.days ?? 0)), to: today };
        default: return null;
      }
    }
    default: return null;
  }
}

function addMonth(day: string): string {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  return month === 12 ? `${String(year + 1).padStart(4, '0')}-01` : `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}`;
}

/** The group bucket of a date value (`YYYY-MM-DD`, `YYYY-MM-DD` of the Monday, `YYYY-MM` or `YYYY`). */
export function dateBucketOf(value: string, bucket: DateBucket): string {
  switch (bucket) {
    case 'day': return dayOf(value);
    case 'week': return weekStart(dayOf(value));
    case 'month': return value.slice(0, 7);
    case 'year': return value.slice(0, 4);
  }
}

// ---- Introspection -------------------------------------------------------------------------------------------------------------------------------

/** Whether the query mentions the trash anywhere: then the implicit "not trashed" scope is not added. */
export function queryMentionsTrash(query: Pick<SavesphereQuery, 'filters'>): boolean {
  return query.filters.some((group) => group.conditions.some((c) => (c.field === 'flag' && c.flag === 'trashed') || (c.field === 'date' && c.dateField === 'trashed')));
}

/**
 * Whether the result depends on the clock (or on a volatile computed property): a relative date, an inbox state that compares with `now`, or a filter, sort or group over a property whose definition is
 * `volatile`. A volatile result is never cached across reads and its computed properties are never materialized (PD-245).
 */
export function isQueryVolatile(query: Pick<SavesphereQuery, 'filters' | 'sorts' | 'group'>, defs: ReadonlyMap<string, QueryPropertyDef> | readonly QueryPropertyDef[]): boolean {
  const byId = Array.isArray(defs) ? new Map((defs as readonly QueryPropertyDef[]).map((def) => [def.id, def])) : (defs as ReadonlyMap<string, QueryPropertyDef>);
  const volatileProperty = (id: string): boolean => byId.get(id)?.volatile === true;
  for (const group of query.filters) {
    for (const c of group.conditions) {
      if (c.field === 'property' && (c.op === 'relative' || volatileProperty(c.propertyId))) return true;
      if (c.field === 'date' && c.op === 'relative') return true;
      if (c.field === 'inbox' && c.state !== 'not-in-inbox') return true;
    }
  }
  if (query.sorts.some((s) => s.by === 'property' && volatileProperty(s.propertyId))) return true;
  return query.group !== null && volatileProperty(query.group.propertyId);
}

/**
 * The stored view/saved-search `groupBy` string of a group (the persisted `ViewQuery.groupBy` is a structure ID, so no punctuation can carry the bucket): the property ID, then `_<bucket>` (`_day`, `_week`,
 * `_month`, `_year`) for a date property. A UUIDv7 property ID never ends in one of those words and a built-in property key must not (Milestone 1009 seeds none that do).
 */
export const groupToKey = (group: QueryGroup | null): string | null => (group === null ? null : group.bucket === undefined ? group.propertyId : `${group.propertyId}_${group.bucket}`);

export function groupFromKey(key: string | null | undefined): QueryGroup | null {
  if (key === null || key === undefined || key === '') return null;
  const match = /^(.+)_(day|week|month|year)$/.exec(key);
  return match === null ? { propertyId: key } : { propertyId: match[1] as string, bucket: match[2] as DateBucket };
}

/** An item as the in-memory evaluator reads it. `type` is checked against the nine base kinds: anything else (a vault type) is never a candidate. */
export function isQueryCandidateType(type: string): type is ItemBaseKind {
  return isItemBaseKind(type);
}

// ---- Canonical form, hash, cursor ----------------------------------------------------------------------------------------------------------------

/** The canonical JSON of a validated query (fixed key order, defaults filled). Two equal queries have equal JSON. */
export const canonicalQueryJson = (query: SavesphereQuery): string => JSON.stringify(query);

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

/** FNV-1a 64 over the UTF-8 of `text`, as 16 hex characters: a stable, dependency-free fingerprint (not a security hash). */
export function fingerprint(text: string): string {
  let hash = FNV_OFFSET;
  for (const byte of utf8Bytes(text)) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK_64;
  }
  return hash.toString(16).padStart(16, '0');
}

/** The identity of what a query returns and in which order: the canonical JSON without its cursor and page size, hashed. A cursor is bound to it; a saved query's cache key is it. */
export function queryHash(query: SavesphereQuery): string {
  return fingerprint(JSON.stringify({ ...query, pageSize: 0, cursor: null }));
}

export type QueryCursorKey = string | number | null;
export interface QueryCursor { h: string; k: QueryCursorKey[]; id: string }

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function utf8Bytes(text: string): number[] {
  const out: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  return out;
}

function utf8Text(bytes: number[]): string | null {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i]!;
    let code: number;
    let extra: number;
    if (b < 0x80) { code = b; extra = 0; } else if (b >= 0xc2 && b < 0xe0) { code = b & 0x1f; extra = 1; } else if (b >= 0xe0 && b < 0xf0) { code = b & 0x0f; extra = 2; } else if (b >= 0xf0 && b < 0xf5) { code = b & 0x07; extra = 3; } else return null;
    for (let j = 1; j <= extra; j++) {
      const c = bytes[i + j];
      if (c === undefined || (c & 0xc0) !== 0x80) return null;
      code = (code << 6) | (c & 0x3f);
    }
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
    out += String.fromCodePoint(code);
    i += extra + 1;
  }
  return out;
}

function base64UrlEncode(text: string): string {
  const bytes = utf8Bytes(text);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += B64[n & 63]!;
  }
  return out;
}

function base64UrlDecode(text: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 4) {
    const chunk = text.slice(i, i + 4);
    let n = 0;
    for (let j = 0; j < 4; j++) n = (n << 6) | (j < chunk.length ? B64.indexOf(chunk[j]!) : 0);
    bytes.push((n >> 16) & 255);
    if (chunk.length > 2) bytes.push((n >> 8) & 255);
    if (chunk.length > 3) bytes.push(n & 255);
  }
  return utf8Text(bytes);
}

/** The opaque cursor of a page: base64url of the JSON `{ h, k, id }`. */
export const encodeQueryCursor = (cursor: QueryCursor): string => base64UrlEncode(JSON.stringify({ h: cursor.h, k: cursor.k, id: cursor.id }));

const QUERY_CURSOR_MAX_LENGTH = 2048;

/** Decodes a cursor, or null when it is not one this module made (any malformed input, never a throw). */
export function decodeQueryCursor(cursor: string): QueryCursor | null {
  if (cursor.length === 0 || cursor.length > QUERY_CURSOR_MAX_LENGTH) return null;
  const json = base64UrlDecode(cursor);
  if (json === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { h, k, id, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof h !== 'string' || !/^[0-9a-f]{16}$/.test(h) || typeof id !== 'string' || id.length === 0 || id.length > 64 || !Array.isArray(k) || k.length > 8) return null;
  for (const key of k) if (key !== null && typeof key !== 'string' && !(typeof key === 'number' && Number.isFinite(key))) return null;
  return { h, k: k as QueryCursorKey[], id };
}

// ---- Result shapes -------------------------------------------------------------------------------------------------------------------------------

/** One run of the page that shares a group key; `key` is null for the items with no value. Buckets are contiguous and in group order. */
export interface QueryGroupBucket { key: string | null; itemIds: string[] }

export interface QueryRow {
  id: string;
  /** The computed values of the visible computed properties, by property ID (evaluator only: on the SQL path the caller evaluates them over the page). */
  computed?: Record<string, ComputedResult>;
}

export type { ItemPropertyValue };
