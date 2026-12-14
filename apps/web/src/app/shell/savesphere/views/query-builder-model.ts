import type { SaveSphereView, SaveSphereViewSource } from '@dude-devtools/contracts/hub';
import {
  DATE_OPERATORS, ITEM_BASE_KINDS, ITEM_FLAGS, INBOX_STATES, QUERY_CONDITIONS_PER_GROUP_MAX, TAG_OPERATORS, COLLECTION_OPERATORS, ITEM_TYPE_OPERATORS, LINK_OPERATORS, VIEW_FILTER_GROUPS_MAX,
  VIEW_PAGE_SIZE_DEFAULT, VIEW_PAGE_SIZE_MAX, VIEW_SORTS_MAX, VIEW_VISIBLE_PROPERTIES_MAX, groupFromKey, groupToKey, operatorsOfFamily,
  type DateBucket, type QueryCondition, type QueryFilterGroup, type QueryGroup, type QueryIssue, type QueryScalarFamily, type QuerySort, type QuerySource, type RelativeDate,
} from '@dude-devtools/savesphere';
import type { PropertyChoice } from './view-defs';

/**
 * The query builder's model (32-SS5, Milestone 1011; PD-246): the draft a view's query is edited as, the operators and the value editor each condition field and property kind gets, the limits (10 filter groups,
 * 20 conditions in a group, 5 sorts, 64 columns), the conversion to and from a stored view and to the raw input of the portable `validateQuery`, sort cycling, stale-reference pruning and the plain-words text of
 * every closed `QueryIssue` code. Pure: no signal, no Hub, no clock. Every sentence is fixed text; a name, a tag or a value is data and never inside a sentence.
 */

export interface QueryDraft {
  source: QuerySource;
  text: string;
  filters: QueryFilterGroup[];
  sorts: QuerySort[];
  group: QueryGroup | null;
  visibleProperties: string[];
  pageSize: number;
}

export const emptyDraft = (): QueryDraft => ({ source: { kind: 'all' }, text: '', filters: [], sorts: [], group: null, visibleProperties: [], pageSize: VIEW_PAGE_SIZE_DEFAULT });

export const LIMITS = {
  groups: VIEW_FILTER_GROUPS_MAX, conditions: QUERY_CONDITIONS_PER_GROUP_MAX, sorts: VIEW_SORTS_MAX, columns: VIEW_VISIBLE_PROPERTIES_MAX, pageMax: VIEW_PAGE_SIZE_MAX,
} as const;

export const LIMIT_TEXT = {
  groups: `A query has at most ${LIMITS.groups} filter groups.`,
  conditions: `A filter group has at most ${LIMITS.conditions} conditions.`,
  sorts: `A query has at most ${LIMITS.sorts} sorts.`,
  columns: `A view shows at most ${LIMITS.columns} properties.`,
} as const;

// ---- Stored views and the raw query -------------------------------------------------------------------------------------------------------------------

export function draftFromView(view: Pick<SaveSphereView, 'source' | 'query' | 'visibleProperties' | 'pageSize'>): QueryDraft {
  const source: QuerySource = view.source.id === undefined ? { kind: view.source.kind } : { kind: view.source.kind, id: view.source.id };
  return {
    source,
    text: view.query.text ?? '',
    filters: structuredClone((view.query.filters ?? []) as unknown as QueryFilterGroup[]),
    sorts: structuredClone((view.query.sorts ?? []) as unknown as QuerySort[]),
    group: groupFromKey(view.query.groupBy ?? null),
    visibleProperties: [...view.visibleProperties],
    pageSize: view.pageSize,
  };
}

export interface StoredDraft {
  readonly source: SaveSphereViewSource;
  readonly query: { readonly text: string; readonly filters: Record<string, unknown>[]; readonly sorts: Record<string, unknown>[]; readonly groupBy: string | null };
  readonly visibleProperties: string[];
  readonly pageSize: number;
}

/** The stored form (what a create or an update sends). */
export function storedFromDraft(draft: QueryDraft): StoredDraft {
  return {
    source: draft.source.id === undefined ? { kind: draft.source.kind } : { kind: draft.source.kind, id: draft.source.id },
    query: {
      text: draft.text,
      filters: draft.filters.map((group) => ({ ...group })) as unknown as Record<string, unknown>[],
      sorts: draft.sorts.map((sort) => ({ ...sort })) as unknown as Record<string, unknown>[],
      groupBy: groupToKey(draft.group),
    },
    visibleProperties: [...draft.visibleProperties],
    pageSize: draft.pageSize,
  };
}

/** The raw input of `validateQuery` and of an ad hoc evaluation. */
export function draftToRaw(draft: QueryDraft, cursor: string | null = null): Record<string, unknown> {
  const raw: Record<string, unknown> = {
    source: draft.source,
    text: draft.text,
    filters: draft.filters,
    sorts: draft.sorts,
    group: draft.group,
    visibleProperties: draft.visibleProperties,
    pageSize: draft.pageSize,
  };
  if (cursor !== null) raw['cursor'] = cursor;
  return raw;
}

/** Two drafts are the same query exactly when their stored forms are. */
export const draftSignature = (draft: QueryDraft): string => JSON.stringify(storedFromDraft(draft));
export const draftsEqual = (a: QueryDraft, b: QueryDraft): boolean => draftSignature(a) === draftSignature(b);

// ---- Source -----------------------------------------------------------------------------------------------------------------------------------------

export const SOURCE_LABELS: Readonly<Record<'all' | 'type' | 'notebook' | 'collection', string>> = { all: 'All items', type: 'One type', notebook: 'A notebook', collection: 'A collection' };
/** The kinds the source picker offers (a saved search source arrives with Milestone 1013). */
export const SOURCE_KINDS: readonly ('all' | 'type' | 'notebook' | 'collection')[] = ['all', 'type', 'notebook', 'collection'];

export function withSourceKind(draft: QueryDraft, kind: QuerySource['kind']): QueryDraft {
  return { ...draft, source: { kind } };
}

/** A source is complete when it needs no ID or has one. */
export const sourceComplete = (source: QuerySource): boolean => source.kind === 'all' || (source.id !== undefined && source.id !== '');

/** The properties a new view over `typeId` shows first (its own, in order). */
export function defaultColumns(choices: readonly PropertyChoice[], typeId: string | null, max = 6): string[] {
  return typeId === null ? [] : choices.filter((choice) => choice.typeId === typeId).slice(0, max).map((choice) => choice.id);
}

// ---- Conditions --------------------------------------------------------------------------------------------------------------------------------------

export type FieldKey = string;

export interface FieldOption { readonly key: FieldKey; readonly label: string }

export const ITEM_FIELD_OPTIONS: readonly FieldOption[] = [
  { key: 'tags', label: 'Tags' },
  { key: 'collections', label: 'Notebook or collection' },
  { key: 'date:created', label: 'Created' },
  { key: 'date:updated', label: 'Updated' },
  { key: 'date:trashed', label: 'Moved to the trash' },
  { key: 'type', label: 'Type' },
  { key: 'links', label: 'Links' },
  { key: 'inbox', label: 'Inbox state' },
  { key: 'flag:pinned', label: 'Pinned' },
  { key: 'flag:archived', label: 'Archived' },
  { key: 'flag:trashed', label: 'In the trash' },
  { key: 'flag:needs-review', label: 'Needs review' },
];

export function fieldKeyOf(condition: QueryCondition): FieldKey {
  switch (condition.field) {
    case 'property': return `property:${condition.propertyId}`;
    case 'date': return `date:${condition.dateField}`;
    case 'flag': return `flag:${condition.flag}`;
    default: return condition.field;
  }
}

export const propertyIdOfField = (key: FieldKey): string | null => (key.startsWith('property:') ? key.slice('property:'.length) : null);

export const BASE_KIND_LABELS: Readonly<Record<string, string>> = { note: 'Note', file: 'File', bookmark: 'Bookmark', canvas: 'Canvas', task: 'Task', journal: 'Journal', flashcard: 'Flashcard', person: 'Person', event: 'Event' };
export const INBOX_LABELS: Readonly<Record<(typeof INBOX_STATES)[number], string>> = { 'in-inbox': 'In the inbox', snoozed: 'Snoozed', 'not-in-inbox': 'Not in the inbox' };
export const FLAG_LABELS: Readonly<Record<(typeof ITEM_FLAGS)[number], string>> = { pinned: 'Pinned', archived: 'Archived', trashed: 'In the trash', 'needs-review': 'Needs review' };
export const RELATIVE_LABELS: Readonly<Record<RelativeDate, string>> = { today: 'today', 'this-week': 'this week', 'this-month': 'this month', 'next-days': 'in the next days', 'past-days': 'in the past days' };
export const BUCKET_LABELS: Readonly<Record<DateBucket, string>> = { day: 'Day', week: 'Week', month: 'Month', year: 'Year' };

export type OperandKind =
  | 'none' | 'text' | 'number' | 'number-range' | 'bool' | 'date' | 'date-range' | 'relative' | 'option' | 'options' | 'tag' | 'tags' | 'collections' | 'base-kinds' | 'types' | 'item' | 'items' | 'inbox' | 'flag';

export interface OperatorOption { readonly value: string; readonly label: string }

const OPERATOR_LABELS: Readonly<Record<string, string>> = {
  contains: 'contains', equals: 'equals', 'not-equals': 'does not equal', empty: 'is empty', 'not-empty': 'is not empty',
  eq: 'equals', neq: 'does not equal', gt: 'is greater than', gte: 'is at least', lt: 'is less than', lte: 'is at most', between: 'is between',
  is: 'is', 'is-not': 'is not', 'any-of': 'is any of', has: 'includes', 'has-any': 'includes any of', 'has-all': 'includes all of',
  before: 'is before', after: 'is after', on: 'is on', relative: 'is',
};
const TAG_LABELS: Readonly<Record<string, string>> = { has: 'has the tag', 'has-any': 'has any of the tags', 'has-all': 'has all of the tags', empty: 'has no tags' };
const COLLECTION_LABELS: Readonly<Record<string, string>> = { in: 'is in', 'in-descendants': 'is in or under', empty: 'is in no notebook or collection' };
const TYPE_LABELS: Readonly<Record<string, string>> = { 'kind-is': 'kind is any of', 'type-is': 'type is any of' };
const LINK_LABELS: Readonly<Record<string, string>> = { 'links-to': 'links to', 'linked-from': 'is linked from', 'has-backlink': 'has a backlink', 'no-backlink': 'has no backlink' };

const opts = (values: readonly string[], labels: Readonly<Record<string, string>>): OperatorOption[] => values.map((value) => ({ value, label: labels[value] ?? value }));

export function familyOf(condition: QueryCondition, choices: readonly PropertyChoice[]): QueryScalarFamily | null {
  if (condition.field === 'property') return choices.find((choice) => choice.id === condition.propertyId)?.family ?? null;
  return null;
}

/** The operators a condition's field offers, in plain words. */
export function operatorsFor(condition: QueryCondition, choices: readonly PropertyChoice[]): OperatorOption[] {
  switch (condition.field) {
    case 'property': {
      const family = familyOf(condition, choices);
      return family === null ? [] : opts(operatorsOfFamily(family), OPERATOR_LABELS);
    }
    case 'date': return opts(DATE_OPERATORS, OPERATOR_LABELS);
    case 'tags': return opts(TAG_OPERATORS, TAG_LABELS);
    case 'collections': return opts(COLLECTION_OPERATORS, COLLECTION_LABELS);
    case 'type': return opts(ITEM_TYPE_OPERATORS, TYPE_LABELS);
    case 'links': return opts(LINK_OPERATORS, LINK_LABELS);
    default: return [];
  }
}

const opOf = (condition: QueryCondition): string => ('op' in condition ? condition.op : '');

/** The value editor a condition needs, from its field, property kind and operator. */
export function operandKindOf(condition: QueryCondition, choices: readonly PropertyChoice[]): OperandKind {
  const op = opOf(condition);
  const dateOperand = (): OperandKind => (op === 'between' ? 'date-range' : op === 'relative' ? 'relative' : op === 'empty' || op === 'not-empty' ? 'none' : 'date');
  switch (condition.field) {
    case 'property': {
      if (op === 'empty' || op === 'not-empty') return 'none';
      switch (familyOf(condition, choices)) {
        case 'text': case 'url': return 'text';
        case 'number': return op === 'between' ? 'number-range' : 'number';
        case 'checkbox': return 'bool';
        case 'date': return dateOperand();
        case 'select': case 'multi-select': return op === 'any-of' || op === 'has-any' || op === 'has-all' ? 'options' : 'option';
        case 'relation': return op === 'has-any' ? 'items' : 'item';
        default: return 'none';
      }
    }
    case 'date': return dateOperand();
    case 'tags': return op === 'empty' ? 'none' : op === 'has' ? 'tag' : 'tags';
    case 'collections': return op === 'empty' ? 'none' : 'collections';
    case 'type': return op === 'kind-is' ? 'base-kinds' : 'types';
    case 'links': return op === 'links-to' || op === 'linked-from' ? 'item' : 'none';
    case 'inbox': return 'inbox';
    case 'flag': return 'flag';
  }
}

const cast = (value: Record<string, unknown>): QueryCondition => value as unknown as QueryCondition;

/** The operand a fresh condition of this kind starts with (so a new row is as valid as it can be before the owner types). */
function defaultOperand(kind: OperandKind): Record<string, unknown> {
  switch (kind) {
    case 'text': case 'tag': case 'option': case 'item': return { value: '' };
    case 'number': return { value: 0 };
    case 'number-range': return { from: 0, to: 0 };
    case 'bool': return { value: true };
    case 'date': return { value: '' };
    case 'date-range': return { from: '', to: '' };
    case 'relative': return { relative: 'today' };
    case 'options': case 'tags': case 'collections': case 'base-kinds': case 'types': case 'items': return { values: [] };
    default: return {};
  }
}

/** Switching the operator keeps the field and drops the old operand (a different operator takes a different one). */
export function withOperator(condition: QueryCondition, op: string, choices: readonly PropertyChoice[]): QueryCondition {
  const head: Record<string, unknown> = { field: condition.field };
  if (condition.field === 'property') head['propertyId'] = condition.propertyId;
  if (condition.field === 'date') head['dateField'] = condition.dateField;
  head['op'] = op;
  return cast({ ...head, ...defaultOperand(operandKindOf(cast(head), choices)) });
}

export function newCondition(key: FieldKey, choices: readonly PropertyChoice[]): QueryCondition {
  const propertyId = propertyIdOfField(key);
  if (propertyId !== null) {
    const base = cast({ field: 'property', propertyId, op: '' });
    const first = operatorsFor(base, choices)[0]?.value ?? 'empty';
    return withOperator(base, first, choices);
  }
  if (key.startsWith('date:')) return withOperator(cast({ field: 'date', dateField: key.slice(5), op: 'relative' }), 'relative', choices);
  if (key.startsWith('flag:')) {
    const flag = key.slice(5);
    return cast({ field: 'flag', flag: (ITEM_FLAGS as readonly string[]).includes(flag) ? flag : 'pinned', value: true });
  }
  switch (key) {
    case 'collections': return withOperator(cast({ field: 'collections', op: 'in' }), 'in', choices);
    case 'type': return withOperator(cast({ field: 'type', op: 'kind-is' }), 'kind-is', choices);
    case 'links': return withOperator(cast({ field: 'links', op: 'links-to' }), 'links-to', choices);
    case 'inbox': return cast({ field: 'inbox', state: 'in-inbox' });
    default: return withOperator(cast({ field: 'tags', op: 'has' }), 'has', choices);
  }
}

/** The condition with some operand fields set (an undefined key is removed, so a cleared box does not leave a stray operand). */
export function withOperand(condition: QueryCondition, patch: Readonly<Record<string, unknown>>): QueryCondition {
  const next: Record<string, unknown> = { ...(condition as unknown as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return cast(next);
}

/** Switching a relative date keeps `days` only for the two that take it. */
export function withRelative(condition: QueryCondition, relative: RelativeDate): QueryCondition {
  return withOperand(condition, { relative, days: relative === 'next-days' || relative === 'past-days' ? 7 : undefined });
}

/** A number box's text as a number, or null for text that is not a finite number (a comma is read as a decimal point). */
export function parseNumberInput(text: string): number | null {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A comma-separated list of names, trimmed, without blanks or repeats. */
export function parseList(text: string): string[] {
  return [...new Set(text.split(',').map((entry) => entry.trim()).filter((entry) => entry !== ''))];
}

// ---- Groups of conditions ---------------------------------------------------------------------------------------------------------------------------

export const canAddGroup = (draft: QueryDraft): boolean => draft.filters.length < LIMITS.groups;
export const canAddCondition = (group: QueryFilterGroup): boolean => group.conditions.length < LIMITS.conditions;

export function addGroup(draft: QueryDraft): QueryDraft {
  return canAddGroup(draft) ? { ...draft, filters: [...draft.filters, { mode: 'and', conditions: [] }] } : draft;
}

export function removeGroup(draft: QueryDraft, index: number): QueryDraft {
  return { ...draft, filters: draft.filters.filter((_, i) => i !== index) };
}

export function setGroupMode(draft: QueryDraft, index: number, mode: 'and' | 'or'): QueryDraft {
  return { ...draft, filters: draft.filters.map((group, i) => (i === index ? { ...group, mode } : group)) };
}

export function addCondition(draft: QueryDraft, groupIndex: number, condition: QueryCondition): QueryDraft {
  return {
    ...draft,
    filters: draft.filters.map((group, i) => (i === groupIndex && canAddCondition(group) ? { ...group, conditions: [...group.conditions, condition] } : group)),
  };
}

export function replaceCondition(draft: QueryDraft, groupIndex: number, conditionIndex: number, condition: QueryCondition): QueryDraft {
  return {
    ...draft,
    filters: draft.filters.map((group, i) => (i === groupIndex ? { ...group, conditions: group.conditions.map((existing, j) => (j === conditionIndex ? condition : existing)) } : group)),
  };
}

export function removeCondition(draft: QueryDraft, groupIndex: number, conditionIndex: number): QueryDraft {
  return {
    ...draft,
    filters: draft.filters.map((group, i) => (i === groupIndex ? { ...group, conditions: group.conditions.filter((_, j) => j !== conditionIndex) } : group)),
  };
}

// ---- Sorts --------------------------------------------------------------------------------------------------------------------------------------------

export type SortKey = string;

export const SORT_FIELD_OPTIONS: readonly FieldOption[] = [
  { key: 'title', label: 'Title' }, { key: 'updated', label: 'Updated' }, { key: 'created', label: 'Created' }, { key: 'relevance', label: 'Relevance (needs a text search)' },
];

export const sortKeyOf = (sort: QuerySort): SortKey => (sort.by === 'property' ? `property:${sort.propertyId}` : sort.by);

export function sortFromKey(key: SortKey, dir: 'asc' | 'desc'): QuerySort {
  const propertyId = propertyIdOfField(key);
  if (propertyId !== null) return { by: 'property', propertyId, dir };
  return { by: key as 'title' | 'created' | 'updated' | 'relevance', dir };
}

export const sortDirOf = (sorts: readonly QuerySort[], key: SortKey): 'asc' | 'desc' | null => sorts.find((sort) => sortKeyOf(sort) === key)?.dir ?? null;

/** The 1-based position of a key among several sorts (for the header badge), or null when it is the only one or not sorted. */
export const sortRankOf = (sorts: readonly QuerySort[], key: SortKey): number | null => {
  const index = sorts.findIndex((sort) => sortKeyOf(sort) === key);
  return index < 0 || sorts.length < 2 ? null : index + 1;
};

export interface SortChange { readonly sorts: QuerySort[]; readonly refused: string | null }

/**
 * A header click: ascending, then descending, then off. A plain click sorts by that column alone; Shift adds it to the sorts already there (up to five) or cycles it in place. A sixth sort is refused with a sentence.
 */
export function cycleSort(sorts: readonly QuerySort[], key: SortKey, additive: boolean): SortChange {
  const current = sortDirOf(sorts, key);
  const next: 'asc' | 'desc' | null = current === null ? 'asc' : current === 'asc' ? 'desc' : null;
  if (!additive) return { sorts: next === null ? [] : [sortFromKey(key, next)], refused: null };
  if (current === null) {
    return sorts.length >= LIMITS.sorts ? { sorts: [...sorts], refused: LIMIT_TEXT.sorts } : { sorts: [...sorts, sortFromKey(key, 'asc')], refused: null };
  }
  return { sorts: next === null ? sorts.filter((sort) => sortKeyOf(sort) !== key) : sorts.map((sort) => (sortKeyOf(sort) === key ? { ...sort, dir: next } : sort)), refused: null };
}

export function addSort(sorts: readonly QuerySort[], key: SortKey): SortChange {
  if (sorts.length >= LIMITS.sorts) return { sorts: [...sorts], refused: LIMIT_TEXT.sorts };
  if (sortDirOf(sorts, key) !== null) return { sorts: [...sorts], refused: null };
  return { sorts: [...sorts, sortFromKey(key, key === 'relevance' ? 'desc' : 'asc')], refused: null };
}

export const removeSort = (sorts: readonly QuerySort[], index: number): QuerySort[] => sorts.filter((_, i) => i !== index);

export function moveSort(sorts: readonly QuerySort[], index: number, delta: -1 | 1): QuerySort[] {
  const target = index + delta;
  if (target < 0 || target >= sorts.length) return [...sorts];
  const next = [...sorts];
  [next[index], next[target]] = [next[target] as QuerySort, next[index] as QuerySort];
  return next;
}

export const setSortDir = (sorts: readonly QuerySort[], index: number, dir: 'asc' | 'desc'): QuerySort[] => sorts.map((sort, i) => (i === index ? { ...sort, dir } : sort));

/** Replaces the sort at `index` by a different field (keeps the direction). */
export function setSortKey(sorts: readonly QuerySort[], index: number, key: SortKey): QuerySort[] {
  return sorts.map((sort, i) => (i === index ? sortFromKey(key, sort.dir) : sort));
}

// ---- Grouping and columns ---------------------------------------------------------------------------------------------------------------------------

export function withGroup(propertyId: string | null, choices: readonly PropertyChoice[], bucket: DateBucket = 'month'): QueryGroup | null {
  if (propertyId === null || propertyId === '') return null;
  const choice = choices.find((candidate) => candidate.id === propertyId);
  return choice?.family === 'date' ? { propertyId, bucket } : { propertyId };
}

export function toggleColumn(visible: readonly string[], id: string): { visible: string[]; refused: string | null } {
  if (visible.includes(id)) return { visible: visible.filter((existing) => existing !== id), refused: null };
  if (visible.length >= LIMITS.columns) return { visible: [...visible], refused: LIMIT_TEXT.columns };
  return { visible: [...visible, id], refused: null };
}

export function moveColumn(visible: readonly string[], id: string, delta: -1 | 1): string[] {
  const index = visible.indexOf(id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= visible.length) return [...visible];
  const next = [...visible];
  [next[index], next[target]] = [next[target] as string, next[index] as string];
  return next;
}

export const clampPageSize = (value: number): number => (Number.isFinite(value) ? Math.min(LIMITS.pageMax, Math.max(1, Math.trunc(value))) : VIEW_PAGE_SIZE_DEFAULT);

// ---- Issues and stale references --------------------------------------------------------------------------------------------------------------------

/** Plain words for the closed issue codes; the portable message is not shown (it can echo a hostile key). */
export const ISSUE_TEXT: Readonly<Record<string, string>> = {
  'invalid-shape': 'The query is not in a form the Hub understands.',
  'unknown-key': 'The query has a part this version does not know.',
  'invalid-source': 'Choose the notebook, collection or type to read from.',
  'invalid-text': 'The text search is not valid.',
  'text-too-long': 'The text search is too long (at most 256 characters).',
  'too-many-groups': LIMIT_TEXT.groups,
  'too-many-conditions': LIMIT_TEXT.conditions,
  'invalid-group': 'This filter group is not valid.',
  'invalid-condition': 'This condition is not valid.',
  'unknown-field': 'This condition filters on something that does not exist.',
  'invalid-property-id': 'This refers to a property that is not valid.',
  'unknown-property': 'This refers to a property that no longer exists.',
  'computed-unresolved': 'This formula or rollup does not compile, so it cannot be used here.',
  'invalid-operator': 'This operator does not fit the property any more. Choose another.',
  'invalid-value': 'Choose or enter a value.',
  'invalid-date': 'Enter a valid date, and make a range start before it ends.',
  'invalid-number': 'Enter a number (for a range, the first no larger than the second).',
  'too-many-values': 'That is more values than one condition takes (at most 50).',
  'invalid-id': 'Choose an item or option from the list.',
  'invalid-tag': 'Enter a valid tag name.',
  'too-many-sorts': LIMIT_TEXT.sorts,
  'invalid-sort': 'This sort is not valid.',
  'unsortable-property': 'This property cannot be sorted.',
  'relevance-without-text': 'Sorting by relevance needs a text search.',
  'invalid-group-by': 'This grouping is not valid. A date grouping needs a day, week, month or year.',
  'ungroupable-property': 'This property cannot be grouped by. Group by a select, checkbox, date or relation property.',
  'invalid-visible-properties': 'The properties to show are not valid.',
  'invalid-page-size': `The page size is a whole number from 1 to ${VIEW_PAGE_SIZE_MAX}.`,
  'invalid-cursor': 'The next page could not be found. Refresh the view.',
  'cursor-mismatch': 'The query changed since the first page, so the next page cannot be read. Refresh the view.',
  'unexpanded-source': 'A saved search source has not been expanded.',
};

export const issueText = (issue: { readonly code: string }): string => ISSUE_TEXT[issue.code] ?? 'This part of the query is not valid.';

const PART_NAMES: Readonly<Record<string, string>> = {
  op: 'operator', value: 'value', values: 'values', from: 'start', to: 'end', propertyId: 'property', field: 'field', dateField: 'date field', relative: 'relative date', days: 'days', mode: 'match mode', by: 'field', dir: 'direction', bucket: 'bucket', conditions: 'conditions',
};

/** A path such as `filters[1].conditions[2].op` as words: "Filter group 2, condition 3, operator". */
export function describePath(path: string): string {
  if (path === '') return 'The query';
  const filter = /^filters\[(\d+)\](?:\.conditions\[(\d+)\])?(?:\.(\w+))?/.exec(path);
  if (filter !== null) {
    const parts = [`Filter group ${Number(filter[1]) + 1}`];
    if (filter[2] !== undefined) parts.push(`condition ${Number(filter[2]) + 1}`);
    if (filter[3] !== undefined) parts.push(PART_NAMES[filter[3]] ?? 'part');
    return parts.join(', ');
  }
  const sort = /^sorts\[(\d+)\](?:\.(\w+))?/.exec(path);
  if (sort !== null) return [`Sort ${Number(sort[1]) + 1}`, ...(sort[2] === undefined ? [] : [PART_NAMES[sort[2]] ?? 'part'])].join(', ');
  const visible = /^visibleProperties(?:\[(\d+)\])?/.exec(path);
  if (visible !== null) return visible[1] === undefined ? 'Properties to show' : `Property ${Number(visible[1]) + 1} to show`;
  if (path.startsWith('group')) return 'Grouping';
  if (path.startsWith('source')) return 'Source';
  if (path.startsWith('pageSize')) return 'Page size';
  if (path.startsWith('text')) return 'Text search';
  if (path.startsWith('cursor')) return 'Paging';
  return 'The query';
}

export const describeIssue = (issue: QueryIssue): { readonly where: string; readonly text: string } => ({ where: describePath(issue.path), text: issueText(issue) });

export interface IssuesByArea {
  /** Keyed `"<group>:<condition>"`. */
  readonly conditions: ReadonlyMap<string, QueryIssue[]>;
  readonly sorts: ReadonlyMap<number, QueryIssue[]>;
  readonly other: QueryIssue[];
}

/** Issues grouped by the condition or sort they belong to, so the builder can show each beside its row; the rest are listed on their own. */
export function issuesByArea(issues: readonly QueryIssue[]): IssuesByArea {
  const conditions = new Map<string, QueryIssue[]>();
  const sorts = new Map<number, QueryIssue[]>();
  const other: QueryIssue[] = [];
  const push = <K>(map: Map<K, QueryIssue[]>, key: K, issue: QueryIssue): void => { map.set(key, [...(map.get(key) ?? []), issue]); };
  for (const issue of issues) {
    const condition = /^filters\[(\d+)\]\.conditions\[(\d+)\]/.exec(issue.path);
    const sort = /^sorts\[(\d+)\]/.exec(issue.path);
    if (condition !== null) push(conditions, `${condition[1]}:${condition[2]}`, issue);
    else if (sort !== null) push(sorts, Number(sort[1]), issue);
    else other.push(issue);
  }
  return { conditions, sorts, other };
}

/** The codes that mean a stored reference points at something that no longer exists or no longer fits: "Remove stale references" removes them. */
export const STALE_CODES: ReadonlySet<string> = new Set(['unknown-property', 'invalid-property-id', 'computed-unresolved', 'ungroupable-property', 'unsortable-property', 'invalid-operator']);

export const isStaleIssue = (issue: { readonly code: string }): boolean => STALE_CODES.has(issue.code);

/** Removes the conditions, sorts, grouping and columns that the stale issues point at. Returns how many parts were removed. */
export function pruneStale(draft: QueryDraft, issues: readonly QueryIssue[]): { readonly draft: QueryDraft; readonly removed: number } {
  const conditions = new Set<string>();
  const sorts = new Set<number>();
  const columns = new Set<number>();
  let group = false;
  for (const issue of issues.filter(isStaleIssue)) {
    const condition = /^filters\[(\d+)\]\.conditions\[(\d+)\]/.exec(issue.path);
    const sort = /^sorts\[(\d+)\]/.exec(issue.path);
    const column = /^visibleProperties\[(\d+)\]/.exec(issue.path);
    if (condition !== null) conditions.add(`${condition[1]}:${condition[2]}`);
    else if (sort !== null) sorts.add(Number(sort[1]));
    else if (column !== null) columns.add(Number(column[1]));
    else if (issue.path.startsWith('group')) group = true;
  }
  const next: QueryDraft = {
    ...draft,
    filters: draft.filters.map((g, gi) => ({ ...g, conditions: g.conditions.filter((_, ci) => !conditions.has(`${gi}:${ci}`)) })),
    sorts: draft.sorts.filter((_, i) => !sorts.has(i)),
    group: group ? null : draft.group,
    visibleProperties: draft.visibleProperties.filter((_, i) => !columns.has(i)),
  };
  return { draft: next, removed: conditions.size + sorts.size + columns.size + (group ? 1 : 0) };
}

export { ITEM_BASE_KINDS };
