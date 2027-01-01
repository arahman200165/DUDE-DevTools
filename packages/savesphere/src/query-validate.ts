import {
  QUERY_CONDITIONS_PER_GROUP_MAX, QUERY_OPERAND_TEXT_MAX_LENGTH, QUERY_RELATIVE_DAYS_MAX, QUERY_TEXT_MAX_LENGTH, QUERY_VALUES_PER_CONDITION_MAX, VIEW_FILTER_GROUPS_MAX, VIEW_PAGE_SIZE_DEFAULT,
  VIEW_PAGE_SIZE_MAX, VIEW_SORTS_MAX, VIEW_VISIBLE_PROPERTIES_MAX,
} from './limits.js';
import { isCollectionId, isItemId } from './ids.js';
import { ITEM_BASE_KINDS, normalizeTagName } from './item.js';
import {
  COLLECTION_OPERATORS, DATE_BUCKETS, DATE_OPERATORS, INBOX_STATES, ITEM_DATE_FIELDS, ITEM_FLAGS, ITEM_TYPE_OPERATORS, LINK_OPERATORS, PROPERTY_OPERATORS, QUERY_CONDITION_FIELDS, QUERY_GROUP_MODES,
  QUERY_SORT_DIRECTIONS, QUERY_SORT_FIELDS, QUERY_SOURCE_KINDS, RELATIVE_DATES, TAG_OPERATORS, decodeQueryCursor, groupFromKey, isComputedDef, operatorsOfFamily, propertyFamily,
} from './query-model.js';
import type {
  QueryCondition, QueryFilterGroup, QueryGroup, QueryIssue, QueryPropertyCondition, QueryPropertyDef, QueryScalarFamily, QuerySort, QuerySource, SavesphereQuery,
} from './query-model.js';
import { isItemTypeId, isOptionId, isPropertyDate, isPropertyDefId, isSavedSearchId } from './structure.js';
import type { ViewSource } from './structure.js';

/**
 * `validateQuery` (32-SS5, Milestone 1011): the strict gate in front of every compiler and evaluator. It never throws and never trusts its input: it rejects any unknown key, any operator the property's kind does
 * not accept, any ID that is not a well-formed ID (so an ID can never carry SQL: the compiler also binds every value), and every limit overflow, reporting EVERY problem with its path. On success it returns the
 * CANONICAL query: every field present, defaults filled, set operands deduplicated and sorted, dates cut to their day, keys in a fixed order (`canonicalQueryJson`, `queryHash`).
 */

export type QueryValidation = { ok: true; query: SavesphereQuery } | { ok: false; issues: QueryIssue[] };

const MAX_ISSUES = 50;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

class Collector {
  readonly issues: QueryIssue[] = [];
  add(code: QueryIssue['code'], path: string, message: string): void {
    if (this.issues.length < MAX_ISSUES) this.issues.push({ code, path, message });
  }
  /** Rejects every key of `value` outside `allowed`; returns whether there was none. */
  onlyKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): boolean {
    let ok = true;
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        this.add('unknown-key', path === '' ? key : `${path}.${key}`, `Unknown key "${key.length > 40 ? `${key.slice(0, 40)}...` : key}".`);
        ok = false;
      }
    }
    return ok;
  }
}

const OPERAND_KEYS: Record<string, readonly string[]> = {
  contains: ['value'], equals: ['value'], 'not-equals': ['value'], eq: ['value'], neq: ['value'], gt: ['value'], gte: ['value'], lt: ['value'], lte: ['value'], is: ['value'], 'is-not': ['value'],
  has: ['value'], before: ['value'], after: ['value'], on: ['value'], 'any-of': ['values'], 'has-any': ['values'], 'has-all': ['values'], between: ['from', 'to'], relative: ['relative', 'days'],
  empty: [], 'not-empty': [],
};

const sortedUnique = (values: string[]): string[] => [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

function checkTimeZone(value: unknown, c: Collector): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && value.length <= 64) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value });
      return value;
    } catch {
      // reported below
    }
  }
  c.add('invalid-value', 'timeZone', 'The time zone is not one this device knows.');
  return undefined;
}

export function validateQuery(raw: unknown, defs: readonly QueryPropertyDef[]): QueryValidation {
  const c = new Collector();
  if (!isRecord(raw)) return { ok: false, issues: [{ code: 'invalid-shape', path: '', message: 'A query is an object.' }] };
  c.onlyKeys(raw, ['source', 'text', 'filters', 'sorts', 'group', 'visibleProperties', 'pageSize', 'cursor', 'timeZone'], '');
  const byId = new Map<string, QueryPropertyDef>();
  for (const def of defs) if ((def.deletedAt ?? null) === null && (def.conflictOf ?? null) === null) byId.set(def.id, def);

  const source = checkSource(raw.source, c);
  const text = checkText(raw.text, c);
  const filters = checkFilters(raw.filters, byId, c);
  const sorts = checkSorts(raw.sorts, byId, text !== null && text.trim() !== '', c);
  const group = checkGroup(raw.group, byId, c);
  const visibleProperties = checkVisible(raw.visibleProperties, byId, c);
  const pageSize = checkPageSize(raw.pageSize, c);
  const cursor = checkCursor(raw.cursor, c);
  const timeZone = checkTimeZone(raw.timeZone, c);
  if (c.issues.length > 0 || source === null || text === null || filters === null || sorts === null || group === undefined || visibleProperties === null || pageSize === null || cursor === undefined) {
    return { ok: false, issues: c.issues };
  }
  return { ok: true, query: { source, text, filters, sorts, group, visibleProperties, pageSize, cursor, ...(timeZone === undefined ? {} : { timeZone }) } };
}

function checkSource(value: unknown, c: Collector): QuerySource | null {
  if (value === undefined) return { kind: 'all' };
  if (!isRecord(value)) { c.add('invalid-source', 'source', 'The source is an object.'); return null; }
  if (!c.onlyKeys(value, ['kind', 'id'], 'source')) return null;
  const kind = value.kind;
  if (typeof kind !== 'string' || !(QUERY_SOURCE_KINDS as readonly string[]).includes(kind)) { c.add('invalid-source', 'source.kind', 'The source kind is one of all, type, notebook, collection or saved-search.'); return null; }
  if (kind === 'all') {
    if (value.id !== undefined) { c.add('invalid-source', 'source.id', 'The source "all" takes no id.'); return null; }
    return { kind: 'all' };
  }
  const id = value.id;
  const ok = kind === 'type' ? isItemTypeId(id) : kind === 'saved-search' ? isSavedSearchId(id) : isCollectionId(id);
  if (!ok || typeof id !== 'string') {
    c.add('invalid-source', 'source.id', kind === 'type' ? 'The type is a built-in or owner type ID (the vault is never a source).' : 'The source id is not a valid ID.');
    return null;
  }
  return { kind: kind as QuerySource['kind'], id };
}

function checkText(value: unknown, c: Collector): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') { c.add('invalid-text', 'text', 'The text is a string.'); return null; }
  if (value.length > QUERY_TEXT_MAX_LENGTH) { c.add('text-too-long', 'text', `The text is at most ${QUERY_TEXT_MAX_LENGTH} characters.`); return null; }
  return value.trim() === '' ? '' : value;
}

function checkFilters(value: unknown, defs: ReadonlyMap<string, QueryPropertyDef>, c: Collector): QueryFilterGroup[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) { c.add('invalid-group', 'filters', 'The filters are a list of groups.'); return null; }
  if (value.length > VIEW_FILTER_GROUPS_MAX) { c.add('too-many-groups', 'filters', `At most ${VIEW_FILTER_GROUPS_MAX} filter groups.`); return null; }
  const groups: QueryFilterGroup[] = [];
  let ok = true;
  value.forEach((raw, gi) => {
    const path = `filters[${gi}]`;
    if (!isRecord(raw)) { c.add('invalid-group', path, 'A filter group is an object.'); ok = false; return; }
    if (!c.onlyKeys(raw, ['mode', 'conditions'], path)) ok = false;
    const mode = raw.mode === undefined ? 'and' : raw.mode;
    if (typeof mode !== 'string' || !(QUERY_GROUP_MODES as readonly string[]).includes(mode)) { c.add('invalid-group', `${path}.mode`, 'A group mode is and or or.'); ok = false; return; }
    const list = raw.conditions === undefined ? [] : raw.conditions;
    if (!Array.isArray(list)) { c.add('invalid-group', `${path}.conditions`, 'The conditions are a list.'); ok = false; return; }
    if (list.length > QUERY_CONDITIONS_PER_GROUP_MAX) { c.add('too-many-conditions', `${path}.conditions`, `At most ${QUERY_CONDITIONS_PER_GROUP_MAX} conditions in a group.`); ok = false; return; }
    const conditions: QueryCondition[] = [];
    list.forEach((item, ci) => {
      const condition = checkCondition(item, `${path}.conditions[${ci}]`, defs, c);
      if (condition === null) ok = false;
      else conditions.push(condition);
    });
    groups.push({ mode: mode as QueryFilterGroup['mode'], conditions });
  });
  return ok ? groups : null;
}

function checkCondition(raw: unknown, path: string, defs: ReadonlyMap<string, QueryPropertyDef>, c: Collector): QueryCondition | null {
  if (!isRecord(raw)) { c.add('invalid-condition', path, 'A condition is an object.'); return null; }
  const field = raw.field;
  if (typeof field !== 'string' || !(QUERY_CONDITION_FIELDS as readonly string[]).includes(field)) { c.add('unknown-field', `${path}.field`, 'Unknown condition field.'); return null; }
  switch (field) {
    case 'property': return checkPropertyCondition(raw, path, defs, c);
    case 'tags': return checkTagCondition(raw, path, c);
    case 'collections': return checkCollectionCondition(raw, path, c);
    case 'date': return checkDateCondition(raw, path, c);
    case 'type': return checkTypeCondition(raw, path, c);
    case 'links': return checkLinkCondition(raw, path, c);
    case 'inbox': {
      if (!c.onlyKeys(raw, ['field', 'state'], path)) return null;
      if (typeof raw.state !== 'string' || !(INBOX_STATES as readonly string[]).includes(raw.state)) { c.add('invalid-value', `${path}.state`, 'The inbox state is in-inbox, snoozed or not-in-inbox.'); return null; }
      return { field: 'inbox', state: raw.state as (typeof INBOX_STATES)[number] };
    }
    default: {
      if (!c.onlyKeys(raw, ['field', 'flag', 'value'], path)) return null;
      if (typeof raw.flag !== 'string' || !(ITEM_FLAGS as readonly string[]).includes(raw.flag)) { c.add('invalid-value', `${path}.flag`, 'Unknown flag.'); return null; }
      if (typeof raw.value !== 'boolean') { c.add('invalid-value', `${path}.value`, 'A flag condition takes true or false.'); return null; }
      return { field: 'flag', flag: raw.flag as (typeof ITEM_FLAGS)[number], value: raw.value };
    }
  }
}

function checkOp<T extends string>(raw: Record<string, unknown>, allowed: readonly string[], path: string, c: Collector): T | null {
  if (typeof raw.op !== 'string' || !allowed.includes(raw.op)) {
    c.add('invalid-operator', `${path}.op`, `The operator is one of ${allowed.join(', ')}.`);
    return null;
  }
  return raw.op as T;
}

function checkIdList(value: unknown, path: string, test: (v: unknown) => boolean, code: QueryIssue['code'], c: Collector): string[] | null {
  if (!Array.isArray(value) || value.length === 0) { c.add('invalid-value', path, 'A non-empty list is required.'); return null; }
  if (value.length > QUERY_VALUES_PER_CONDITION_MAX) { c.add('too-many-values', path, `At most ${QUERY_VALUES_PER_CONDITION_MAX} values.`); return null; }
  for (let i = 0; i < value.length; i++) {
    if (!test(value[i])) { c.add(code, `${path}[${i}]`, 'Not a valid value.'); return null; }
  }
  return sortedUnique(value as string[]);
}

function checkTextOperand(value: unknown, path: string, c: Collector): string | null {
  if (typeof value !== 'string' || value.length === 0) { c.add('invalid-value', path, 'A non-empty text operand is required (use empty for no value).'); return null; }
  if (value.length > QUERY_OPERAND_TEXT_MAX_LENGTH) { c.add('invalid-value', path, `At most ${QUERY_OPERAND_TEXT_MAX_LENGTH} characters.`); return null; }
  return value;
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function checkDay(value: unknown, path: string, c: Collector): string | null {
  if (!isPropertyDate(value)) { c.add('invalid-date', path, 'A date is YYYY-MM-DD or a UTC instant.'); return null; }
  return value.slice(0, 10);
}

interface DateParts { op: (typeof DATE_OPERATORS)[number]; value?: string; from?: string; to?: string; relative?: (typeof RELATIVE_DATES)[number]; days?: number }

/** The date operands shared by a property condition and an item date condition: returns them normalized, or null after reporting. */
function checkDateOperands(raw: Record<string, unknown>, op: (typeof DATE_OPERATORS)[number], path: string, c: Collector): DateParts | null {
  switch (op) {
    case 'before': case 'after': case 'on': {
      const day = checkDay(raw.value, `${path}.value`, c);
      return day === null ? null : { op, value: day };
    }
    case 'between': {
      const from = checkDay(raw.from, `${path}.from`, c);
      const to = checkDay(raw.to, `${path}.to`, c);
      if (from === null || to === null) return null;
      if (from > to) { c.add('invalid-date', `${path}.from`, 'The range starts after it ends.'); return null; }
      return { op, from, to };
    }
    case 'relative': {
      if (typeof raw.relative !== 'string' || !(RELATIVE_DATES as readonly string[]).includes(raw.relative)) { c.add('invalid-value', `${path}.relative`, `The relative date is one of ${RELATIVE_DATES.join(', ')}.`); return null; }
      const relative = raw.relative as (typeof RELATIVE_DATES)[number];
      if (relative === 'next-days' || relative === 'past-days') {
        if (typeof raw.days !== 'number' || !Number.isInteger(raw.days) || raw.days < 1 || raw.days > QUERY_RELATIVE_DAYS_MAX) { c.add('invalid-number', `${path}.days`, `Days is a whole number from 1 to ${QUERY_RELATIVE_DAYS_MAX}.`); return null; }
        return { op, relative, days: raw.days };
      }
      if (raw.days !== undefined) { c.add('unknown-key', `${path}.days`, 'This relative date takes no days.'); return null; }
      return { op, relative };
    }
    default: return { op };
  }
}

function checkPropertyCondition(raw: Record<string, unknown>, path: string, defs: ReadonlyMap<string, QueryPropertyDef>, c: Collector): QueryPropertyCondition | null {
  if (!c.onlyKeys(raw, ['field', 'propertyId', 'op', 'value', 'values', 'from', 'to', 'relative', 'days'], path)) return null;
  if (!isPropertyDefId(raw.propertyId)) { c.add('invalid-property-id', `${path}.propertyId`, 'Not a property ID.'); return null; }
  const propertyId = raw.propertyId;
  const def = defs.get(propertyId);
  if (def === undefined) { c.add('unknown-property', `${path}.propertyId`, 'No such property.'); return null; }
  const family = propertyFamily(def);
  if (family === null) { c.add('computed-unresolved', `${path}.propertyId`, 'The computed property has no result type (its formula does not compile).'); return null; }
  const op = checkOp<QueryPropertyCondition['op']>(raw, operatorsOfFamily(family), path, c);
  if (op === null) return null;
  if (!(PROPERTY_OPERATORS as readonly string[]).includes(op)) { c.add('invalid-operator', `${path}.op`, 'Unknown operator.'); return null; }
  // Operand keys other than the operator's own are refused (a stray `values` beside `contains` is a bug in the caller, not something to ignore).
  const allowedOperands = OPERAND_KEYS[op] ?? [];
  for (const key of ['value', 'values', 'from', 'to', 'relative', 'days']) {
    if (raw[key] !== undefined && !allowedOperands.includes(key)) { c.add('unknown-key', `${path}.${key}`, `The operator ${op} takes no ${key}.`); return null; }
  }
  const out: QueryPropertyCondition = { field: 'property', propertyId, op };
  return fillPropertyOperand(out, family, raw, path, c) ? out : null;
}

function fillPropertyOperand(out: QueryPropertyCondition, family: QueryScalarFamily, raw: Record<string, unknown>, path: string, c: Collector): boolean {
  const op = out.op;
  if (op === 'empty' || op === 'not-empty') return true;
  switch (family) {
    case 'text': case 'url': {
      const value = checkTextOperand(raw.value, `${path}.value`, c);
      if (value === null) return false;
      out.value = value;
      return true;
    }
    case 'number': {
      if (op === 'between') {
        if (!isFiniteNumber(raw.from) || !isFiniteNumber(raw.to)) { c.add('invalid-number', `${path}.from`, 'A range takes two finite numbers.'); return false; }
        if (raw.from > raw.to) { c.add('invalid-number', `${path}.from`, 'The range starts after it ends.'); return false; }
        out.from = raw.from;
        out.to = raw.to;
        return true;
      }
      if (!isFiniteNumber(raw.value)) { c.add('invalid-number', `${path}.value`, 'A finite number is required.'); return false; }
      out.value = raw.value;
      return true;
    }
    case 'checkbox': {
      if (typeof raw.value !== 'boolean') { c.add('invalid-value', `${path}.value`, 'A checkbox condition takes true or false.'); return false; }
      out.value = raw.value;
      return true;
    }
    case 'date': {
      const parts = checkDateOperands(raw, op as (typeof DATE_OPERATORS)[number], path, c);
      if (parts === null) return false;
      Object.assign(out, parts);
      return true;
    }
    case 'select': case 'multi-select': {
      if (op === 'any-of' || op === 'has-any' || op === 'has-all') {
        const values = checkIdList(raw.values, `${path}.values`, isOptionId, 'invalid-id', c);
        if (values === null) return false;
        out.values = values;
        return true;
      }
      if (!isOptionId(raw.value)) { c.add('invalid-id', `${path}.value`, 'Not an option ID.'); return false; }
      out.value = raw.value;
      return true;
    }
    case 'relation': {
      if (op === 'has-any') {
        const values = checkIdList(raw.values, `${path}.values`, isItemId, 'invalid-id', c);
        if (values === null) return false;
        out.values = values;
        return true;
      }
      if (!isItemId(raw.value)) { c.add('invalid-id', `${path}.value`, 'Not an item ID.'); return false; }
      out.value = raw.value;
      return true;
    }
    default: return true;
  }
}

function checkTagCondition(raw: Record<string, unknown>, path: string, c: Collector): QueryCondition | null {
  if (!c.onlyKeys(raw, ['field', 'op', 'value', 'values'], path)) return null;
  const op = checkOp<(typeof TAG_OPERATORS)[number]>(raw, TAG_OPERATORS, path, c);
  if (op === null) return null;
  if (op === 'empty') {
    if (raw.value !== undefined || raw.values !== undefined) { c.add('unknown-key', `${path}.value`, 'The operator empty takes no operand.'); return null; }
    return { field: 'tags', op };
  }
  if (op === 'has') {
    if (raw.values !== undefined) { c.add('unknown-key', `${path}.values`, 'The operator has takes a value.'); return null; }
    const name = typeof raw.value === 'string' ? normalizeTagName(raw.value) : null;
    if (name === null) { c.add('invalid-tag', `${path}.value`, 'Not a tag name.'); return null; }
    return { field: 'tags', op, value: name };
  }
  if (raw.value !== undefined) { c.add('unknown-key', `${path}.value`, `The operator ${op} takes values.`); return null; }
  if (!Array.isArray(raw.values) || raw.values.length === 0 || raw.values.length > QUERY_VALUES_PER_CONDITION_MAX) {
    c.add(Array.isArray(raw.values) && raw.values.length > 0 ? 'too-many-values' : 'invalid-value', `${path}.values`, 'A list of tag names is required.');
    return null;
  }
  const names: string[] = [];
  for (let i = 0; i < raw.values.length; i++) {
    const name = typeof raw.values[i] === 'string' ? normalizeTagName(raw.values[i] as string) : null;
    if (name === null) { c.add('invalid-tag', `${path}.values[${i}]`, 'Not a tag name.'); return null; }
    names.push(name);
  }
  return { field: 'tags', op, values: sortedUnique(names) };
}

function checkCollectionCondition(raw: Record<string, unknown>, path: string, c: Collector): QueryCondition | null {
  if (!c.onlyKeys(raw, ['field', 'op', 'values'], path)) return null;
  const op = checkOp<(typeof COLLECTION_OPERATORS)[number]>(raw, COLLECTION_OPERATORS, path, c);
  if (op === null) return null;
  if (op === 'empty') {
    if (raw.values !== undefined) { c.add('unknown-key', `${path}.values`, 'The operator empty takes no operand.'); return null; }
    return { field: 'collections', op };
  }
  const values = checkIdList(raw.values, `${path}.values`, isCollectionId, 'invalid-id', c);
  return values === null ? null : { field: 'collections', op, values };
}

function checkDateCondition(raw: Record<string, unknown>, path: string, c: Collector): QueryCondition | null {
  if (!c.onlyKeys(raw, ['field', 'dateField', 'op', 'value', 'from', 'to', 'relative', 'days'], path)) return null;
  if (typeof raw.dateField !== 'string' || !(ITEM_DATE_FIELDS as readonly string[]).includes(raw.dateField)) { c.add('invalid-value', `${path}.dateField`, 'The date field is created, updated or trashed.'); return null; }
  const op = checkOp<(typeof DATE_OPERATORS)[number]>(raw, DATE_OPERATORS, path, c);
  if (op === null) return null;
  const allowedOperands = OPERAND_KEYS[op] ?? [];
  for (const key of ['value', 'from', 'to', 'relative', 'days']) {
    if (raw[key] !== undefined && !allowedOperands.includes(key)) { c.add('unknown-key', `${path}.${key}`, `The operator ${op} takes no ${key}.`); return null; }
  }
  const parts = checkDateOperands(raw, op, path, c);
  return parts === null ? null : { field: 'date', dateField: raw.dateField as (typeof ITEM_DATE_FIELDS)[number], ...parts };
}

function checkTypeCondition(raw: Record<string, unknown>, path: string, c: Collector): QueryCondition | null {
  if (!c.onlyKeys(raw, ['field', 'op', 'values'], path)) return null;
  const op = checkOp<(typeof ITEM_TYPE_OPERATORS)[number]>(raw, ITEM_TYPE_OPERATORS, path, c);
  if (op === null) return null;
  const values = checkIdList(raw.values, `${path}.values`, op === 'kind-is' ? (v) => typeof v === 'string' && (ITEM_BASE_KINDS as readonly string[]).includes(v) : isItemTypeId, 'invalid-id', c);
  return values === null ? null : { field: 'type', op, values };
}

function checkLinkCondition(raw: Record<string, unknown>, path: string, c: Collector): QueryCondition | null {
  if (!c.onlyKeys(raw, ['field', 'op', 'value'], path)) return null;
  const op = checkOp<(typeof LINK_OPERATORS)[number]>(raw, LINK_OPERATORS, path, c);
  if (op === null) return null;
  if (op === 'has-backlink' || op === 'no-backlink') {
    if (raw.value !== undefined) { c.add('unknown-key', `${path}.value`, `The operator ${op} takes no operand.`); return null; }
    return { field: 'links', op };
  }
  if (!isItemId(raw.value)) { c.add('invalid-id', `${path}.value`, 'Not an item ID.'); return null; }
  return { field: 'links', op, value: raw.value };
}

const SORTABLE: readonly QueryScalarFamily[] = ['text', 'url', 'number', 'checkbox', 'date', 'select'];
const GROUPABLE: readonly QueryScalarFamily[] = ['select', 'checkbox', 'date', 'relation'];

function checkSorts(value: unknown, defs: ReadonlyMap<string, QueryPropertyDef>, hasText: boolean, c: Collector): QuerySort[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) { c.add('invalid-sort', 'sorts', 'The sorts are a list.'); return null; }
  if (value.length > VIEW_SORTS_MAX) { c.add('too-many-sorts', 'sorts', `At most ${VIEW_SORTS_MAX} sorts.`); return null; }
  const sorts: QuerySort[] = [];
  let ok = true;
  value.forEach((raw, i) => {
    const path = `sorts[${i}]`;
    if (!isRecord(raw)) { c.add('invalid-sort', path, 'A sort is an object.'); ok = false; return; }
    if (!c.onlyKeys(raw, ['by', 'propertyId', 'dir'], path)) { ok = false; return; }
    if (typeof raw.by !== 'string' || !(QUERY_SORT_FIELDS as readonly string[]).includes(raw.by)) { c.add('invalid-sort', `${path}.by`, `A sort is by ${QUERY_SORT_FIELDS.join(', ')}.`); ok = false; return; }
    const dir = raw.dir === undefined ? (raw.by === 'relevance' ? 'desc' : 'asc') : raw.dir;
    if (typeof dir !== 'string' || !(QUERY_SORT_DIRECTIONS as readonly string[]).includes(dir)) { c.add('invalid-sort', `${path}.dir`, 'The direction is asc or desc.'); ok = false; return; }
    const direction = dir as QuerySort['dir'];
    if (raw.by === 'property') {
      if (!isPropertyDefId(raw.propertyId)) { c.add('invalid-property-id', `${path}.propertyId`, 'Not a property ID.'); ok = false; return; }
      const def = defs.get(raw.propertyId);
      if (def === undefined) { c.add('unknown-property', `${path}.propertyId`, 'No such property.'); ok = false; return; }
      const family = propertyFamily(def);
      if (family === null) { c.add('computed-unresolved', `${path}.propertyId`, 'The computed property has no result type.'); ok = false; return; }
      if (!SORTABLE.includes(family)) { c.add('unsortable-property', `${path}.propertyId`, `A ${family} property cannot be sorted.`); ok = false; return; }
      sorts.push({ by: 'property', propertyId: raw.propertyId, dir: direction });
      return;
    }
    if (raw.propertyId !== undefined) { c.add('unknown-key', `${path}.propertyId`, `A sort by ${raw.by} takes no property.`); ok = false; return; }
    if (raw.by === 'relevance' && !hasText) { c.add('relevance-without-text', `${path}.by`, 'Relevance needs a text query.'); ok = false; return; }
    sorts.push({ by: raw.by as 'title' | 'created' | 'updated' | 'relevance', dir: direction });
  });
  return ok ? sorts : null;
}

/** Returns the group, null for none, or undefined after reporting a problem. */
function checkGroup(value: unknown, defs: ReadonlyMap<string, QueryPropertyDef>, c: Collector): QueryGroup | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) { c.add('invalid-group-by', 'group', 'The group is an object.'); return undefined; }
  if (!c.onlyKeys(value, ['propertyId', 'bucket'], 'group')) return undefined;
  if (!isPropertyDefId(value.propertyId)) { c.add('invalid-property-id', 'group.propertyId', 'Not a property ID.'); return undefined; }
  const def = defs.get(value.propertyId);
  if (def === undefined) { c.add('unknown-property', 'group.propertyId', 'No such property.'); return undefined; }
  const family = propertyFamily(def);
  if (family === null || isComputedDef(def) || !GROUPABLE.includes(family)) { c.add('ungroupable-property', 'group.propertyId', 'A query groups by a stored select, status, checkbox, date or relation property.'); return undefined; }
  if (family === 'date') {
    if (typeof value.bucket !== 'string' || !(DATE_BUCKETS as readonly string[]).includes(value.bucket)) { c.add('invalid-group-by', 'group.bucket', `A date group needs a bucket: ${DATE_BUCKETS.join(', ')}.`); return undefined; }
    return { propertyId: value.propertyId, bucket: value.bucket as QueryGroup['bucket'] };
  }
  if (value.bucket !== undefined) { c.add('invalid-group-by', 'group.bucket', 'Only a date group has a bucket.'); return undefined; }
  return { propertyId: value.propertyId };
}

function checkVisible(value: unknown, defs: ReadonlyMap<string, QueryPropertyDef>, c: Collector): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) { c.add('invalid-visible-properties', 'visibleProperties', 'The visible properties are a list of property IDs.'); return null; }
  if (value.length > VIEW_VISIBLE_PROPERTIES_MAX) { c.add('invalid-visible-properties', 'visibleProperties', `At most ${VIEW_VISIBLE_PROPERTIES_MAX} visible properties.`); return null; }
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const id = value[i];
    if (!isPropertyDefId(id)) { c.add('invalid-property-id', `visibleProperties[${i}]`, 'Not a property ID.'); return null; }
    if (!defs.has(id)) { c.add('unknown-property', `visibleProperties[${i}]`, 'No such property.'); return null; }
    if (!seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

function checkPageSize(value: unknown, c: Collector): number | null {
  if (value === undefined) return VIEW_PAGE_SIZE_DEFAULT;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > VIEW_PAGE_SIZE_MAX) { c.add('invalid-page-size', 'pageSize', `The page size is a whole number from 1 to ${VIEW_PAGE_SIZE_MAX}.`); return null; }
  return value;
}

/** Returns the cursor string, null for none, or undefined after reporting a problem. */
function checkCursor(value: unknown, c: Collector): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || decodeQueryCursor(value) === null) { c.add('invalid-cursor', 'cursor', 'The cursor is not one this server issued.'); return undefined; }
  return value;
}

// ---- Stored views and saved searches -------------------------------------------------------------------------------------------------------------

/** The stored query of a view or a saved search (`ViewQuery`, opaque until this milestone): text, filters, sorts and a `groupBy` string (`<propertyId>` or `<propertyId>_<bucket>`). */
export interface StoredQueryParts {
  source?: ViewSource | QuerySource;
  query?: { text?: string; filters?: unknown[]; sorts?: unknown[]; groupBy?: string | null };
  visibleProperties?: readonly string[];
  pageSize?: number;
}

/** The raw query (for `validateQuery`) a stored view or saved search stands for. `pageSize` and `cursor` come from the request when it has them. */
export function queryInputFromStored(parts: StoredQueryParts, request: { pageSize?: number; cursor?: string | null } = {}): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (parts.source !== undefined) input.source = parts.source;
  const q = parts.query ?? {};
  if (q.text !== undefined) input.text = q.text;
  if (q.filters !== undefined) input.filters = q.filters;
  if (q.sorts !== undefined) input.sorts = q.sorts;
  const group = groupFromKey(q.groupBy);
  if (group !== null) input.group = group;
  if (parts.visibleProperties !== undefined) input.visibleProperties = Array.isArray(parts.visibleProperties) ? [...parts.visibleProperties] : [];
  const pageSize = request.pageSize ?? parts.pageSize;
  if (pageSize !== undefined) input.pageSize = pageSize;
  if (request.cursor !== undefined && request.cursor !== null) input.cursor = request.cursor;
  return input;
}

/**
 * Expands a `saved-search` source: the saved search's own query (a validated query whose source is `all`) is ANDed with `query`. Its filter groups come first, its text is ANDed with the outer text (space
 * joined, so `toFtsQuery` ANDs the terms), the outer sorts and group win when set. Returns a problem when the groups would exceed the limit. A saved search never nests.
 */
export function expandSavedSearch(query: SavesphereQuery, saved: SavesphereQuery): { ok: true; query: SavesphereQuery } | { ok: false; issues: QueryIssue[] } {
  if (query.source.kind !== 'saved-search') return { ok: true, query };
  const filters = [...saved.filters, ...query.filters];
  if (filters.length > VIEW_FILTER_GROUPS_MAX) {
    return { ok: false, issues: [{ code: 'too-many-groups', path: 'filters', message: `The saved search and the query together exceed ${VIEW_FILTER_GROUPS_MAX} filter groups.` }] };
  }
  const text = saved.text === '' ? query.text : query.text === '' ? saved.text : `${saved.text} ${query.text}`;
  if (text.length > QUERY_TEXT_MAX_LENGTH) return { ok: false, issues: [{ code: 'text-too-long', path: 'text', message: 'The saved search text and the query text are too long together.' }] };
  return {
    ok: true,
    query: {
      source: { kind: 'all' },
      text,
      filters,
      sorts: query.sorts.length > 0 ? query.sorts : saved.sorts,
      group: query.group ?? saved.group,
      visibleProperties: query.visibleProperties,
      pageSize: query.pageSize,
      cursor: query.cursor,
    },
  };
}
