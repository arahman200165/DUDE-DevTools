import type { SaveSphereCollection, SaveSphereSavedSearch, SaveSphereSmartCollectionFreezePreview, SaveSphereSmartCollectionFreezeResponse } from '@dude-devtools/contracts/hub';
import { QUERY_TEXT_MAX_LENGTH, addDays, groupFromKey, type QueryCondition, type QueryFilterGroup, type QuerySort } from '@dude-devtools/savesphere';
import type { SaveSphereFilters } from '../../../core/savesphere/savesphere-filters';
import { hasDateRange, validateDateRange, type SearchDateRange } from '../../../core/savesphere/savesphere-search';
import { CONFIRM_TTL_MS, canConfirm, previewExpired, type TwoStepState } from '../types/confirm-flow';
import { emptyDraft, storedFromDraft, type QueryDraft } from '../views/query-builder-model';

/**
 * The pure half of saved searches and smart collections (32-SS5, Milestone 1013; PD-246): which saved searches are live and in what order, which collections are smart, the mapping between the SaveSphere
 * search box and filters and the portable query model (and back to an editable draft), the plain-words summary of a stored query, the move up and down, the member cap text and the freeze preview and
 * result as the screen shows them. No signal, no Hub, no clock: the callers pass `now`. Every sentence is fixed text; a name, a tag or a value is data and never inside a sentence.
 */

/** A smart collection lists at most this many members (PD-246; mirrors `SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX`, which the spec compares). */
export const SMART_MEMBERS_MAX = 5000;
/** The page size of every saved-search and smart-collection read (the Hub's own ceiling is 200). */
export const SEARCH_PAGE_SIZE = 50;
/** Mirrors `SAVESPHERE_STRUCTURE_LIMITS.savedSearchNameMaxLength` (the spec compares), so the contract's runtime schemas stay out of this chunk. */
export const SEARCH_NAME_MAX = 120;
export const SAVED_SEARCHES_MAX = 100;

export const SMART_READONLY_NOTE = 'A smart collection lists what its saved search finds. It is read-only: items are not added to it by hand. Edit the search to change what it lists, or freeze it into a normal collection.';
export const TRUNCATED_NOTE = `Showing the first ${SMART_MEMBERS_MAX.toLocaleString('en-US')}. This smart collection matches more than it can list; narrow its search to see the rest.`;
export const SEARCH_TRUNCATED_NOTE = 'This search stopped scanning at its candidate limit, so these are the first matches only. Narrow the search to see the rest.';

// ---- The list --------------------------------------------------------------------------------------------------------------------------------------

const isLive = (search: SaveSphereSavedSearch): boolean => search.deletedAt === null && search.conflictOf === null;

/** The live saved searches in the owner's order (position, then id), the order the Hub answers in. A smart collection's search is included. */
export function orderSearches(all: readonly SaveSphereSavedSearch[]): SaveSphereSavedSearch[] {
  return all.filter(isLive).sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The collection IDs that are smart collections right now: the live searches that point at one (a deleted one with `smartCollectionOf` set means a frozen, normal collection). */
export const smartCollectionIds = (all: readonly SaveSphereSavedSearch[]): ReadonlySet<string> =>
  new Set(all.filter(isLive).flatMap((search) => (search.smartCollectionOf === null ? [] : [search.smartCollectionOf])));

/** The live search behind a smart collection, or undefined for a normal one. */
export const searchOfCollection = (all: readonly SaveSphereSavedSearch[], collectionId: string): SaveSphereSavedSearch | undefined =>
  all.find((search) => isLive(search) && search.smartCollectionOf === collectionId);

export interface SearchEntry {
  readonly search: SaveSphereSavedSearch;
  readonly smart: boolean;
  /** What the rail and the palette show: a smart collection's own (collection) name, else the search's. */
  readonly label: string;
}

/** The rail's entries: every live saved search in order, a smart collection's labelled with the collection's name (the name the Notebooks tree shows). */
export function searchEntries(all: readonly SaveSphereSavedSearch[], collectionName: (id: string) => string | null): SearchEntry[] {
  return orderSearches(all).map((search) => {
    const smart = search.smartCollectionOf !== null;
    return { search, smart, label: (smart ? collectionName(search.smartCollectionOf as string) : null) ?? search.name };
  });
}

/** The IDs in the order they would have after moving one entry; null when it cannot move that way. */
export function movedIds(ids: readonly string[], id: string, direction: 'up' | 'down'): string[] | null {
  const index = ids.indexOf(id);
  const target = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= ids.length) return null;
  const next = [...ids];
  [next[index], next[target]] = [next[target] as string, next[index] as string];
  return next;
}

/** A trimmed name, or the sentence that refuses it. */
export function checkName(raw: string): { readonly ok: true; readonly name: string } | { readonly ok: false; readonly message: string } {
  const name = raw.trim();
  if (name === '') return { ok: false, message: 'Give it a name.' };
  if (name.length > SEARCH_NAME_MAX) return { ok: false, message: `A name has at most ${SEARCH_NAME_MAX} characters.` };
  return { ok: true, name };
}

// ---- The search box and filters as a query ----------------------------------------------------------------------------------------------------------

/** What the SaveSphere list is showing: the typed text, the filters and the search date range. */
export interface LibrarySearchState {
  readonly text: string;
  readonly filters: SaveSphereFilters;
  readonly range: SearchDateRange;
}

const day = (value: string): string => value.slice(0, 10);

/**
 * The query the list's search box and filters mean, in the portable query model: the text, then ONE filter group (all conditions must match) holding the type, tag, collection, pinned, needs review and the
 * view (the Library hides archived items, Archived shows only those, Trash only the trash) and the date range. Dates in a query compare on the UTC day (the search box uses the owner's local day), so a day
 * at the edge can differ by the owner's UTC offset; the saved query says exactly what was saved.
 */
export function draftFromLibrary(state: LibrarySearchState): QueryDraft {
  const conditions: QueryCondition[] = [];
  const { filters, range } = state;
  if (filters.type !== 'any') conditions.push({ field: 'type', op: 'kind-is', values: [filters.type] });
  if (filters.tag !== null) conditions.push({ field: 'tags', op: 'has', value: filters.tag });
  if (filters.collectionId !== null) conditions.push({ field: 'collections', op: filters.includeDescendants ? 'in-descendants' : 'in', values: [filters.collectionId] });
  if (filters.pinnedOnly) conditions.push({ field: 'flag', flag: 'pinned', value: true });
  if (filters.needsReviewOnly) conditions.push({ field: 'flag', flag: 'needs-review', value: true });
  if (filters.view === 'active') conditions.push({ field: 'flag', flag: 'archived', value: false });
  else if (filters.view === 'archived') conditions.push({ field: 'flag', flag: 'archived', value: true });
  else conditions.push({ field: 'flag', flag: 'trashed', value: true });
  if (hasDateRange(range) && validateDateRange(range) === null) {
    const dateField = range.field;
    if (range.from !== '' && range.to !== '') conditions.push({ field: 'date', dateField, op: 'between', from: range.from, to: range.to });
    else if (range.from !== '') conditions.push({ field: 'date', dateField, op: 'after', value: addDays(day(range.from), -1) });
    else conditions.push({ field: 'date', dateField, op: 'before', value: addDays(day(range.to), 1) });
  }
  const filterGroups: QueryFilterGroup[] = [{ mode: 'and', conditions }];
  return { ...emptyDraft(), text: state.text.trim().slice(0, QUERY_TEXT_MAX_LENGTH), filters: filterGroups };
}

/** Whether there is anything to save: a text, a date range or a filter other than the plain Library view. */
export function hasSearchToSave(state: LibrarySearchState): boolean {
  const { filters } = state;
  return state.text.trim() !== '' || (hasDateRange(state.range) && validateDateRange(state.range) === null) || filters.type !== 'any' || filters.tag !== null || filters.collectionId !== null
    || filters.pinnedOnly || filters.needsReviewOnly || filters.view !== 'active';
}

/** The editable draft of a stored saved search (it has no source: a saved search always searches everything). */
export function draftFromSearch(search: Pick<SaveSphereSavedSearch, 'query'>): QueryDraft {
  return {
    ...emptyDraft(),
    text: search.query.text ?? '',
    filters: structuredClone((search.query.filters ?? []) as unknown as QueryFilterGroup[]),
    sorts: structuredClone((search.query.sorts ?? []) as unknown as QuerySort[]),
    group: groupFromKey(search.query.groupBy ?? null),
  };
}

/** The stored form of a draft: what a create or an update sends (`text`, `filters`, `sorts`, `groupBy`; no source). */
export const storedQueryOf = (draft: QueryDraft) => storedFromDraft(draft).query;

// ---- A stored query in words -------------------------------------------------------------------------------------------------------------------------

export interface SummaryNames {
  readonly collection: (id: string) => string | null;
}

const KIND_WORDS: Readonly<Record<string, string>> = { note: 'notes', file: 'files', canvas: 'canvases', bookmark: 'bookmarks', task: 'tasks', journal: 'journal entries', flashcard: 'flashcards', person: 'people', event: 'events' };
const FLAG_WORDS: Readonly<Record<string, readonly [string, string]>> = {
  pinned: ['Pinned', 'Not pinned'], archived: ['Archived', 'Not archived'], trashed: ['In the trash', 'Not in the trash'], 'needs-review': ['Needs review', 'Does not need review'],
};

/** One line per part of the query, e.g. `Text: roadmap`, `Tag: work`, `Type: notes`, `Pinned`. A value (the text, a tag, a name) follows its label after a colon, never inside the label. */
export function describeQuery(query: { readonly text?: string; readonly filters?: readonly Record<string, unknown>[] }, names: SummaryNames): string[] {
  const lines: string[] = [];
  if ((query.text ?? '').trim() !== '') lines.push(`Text: ${query.text!.trim()}`);
  for (const group of query.filters ?? []) {
    const conditions = (Array.isArray(group['conditions']) ? group['conditions'] : []) as Record<string, unknown>[];
    for (const condition of conditions) lines.push(describeCondition(condition, names));
  }
  return lines;
}

function describeCondition(c: Record<string, unknown>, names: SummaryNames): string {
  const list = (key: string): string[] => (Array.isArray(c[key]) ? (c[key] as unknown[]).map(String) : []);
  switch (c['field']) {
    case 'type': return `Type: ${list('values').map((value) => KIND_WORDS[value] ?? value).join(', ')}`;
    case 'tags': return c['op'] === 'has' ? `Tag: ${String(c['value'] ?? '')}` : c['op'] === 'empty' ? 'Has no tags' : `Tags: ${list('values').join(', ')}`;
    case 'collections': return `${c['op'] === 'in' ? 'In' : 'In (with what is inside)'}: ${list('values').map((id) => names.collection(id) ?? 'a collection that no longer exists').join(', ')}`;
    case 'flag': {
      const words = FLAG_WORDS[String(c['flag'])];
      return words === undefined ? 'A flag' : c['value'] === false ? words[1] : words[0];
    }
    case 'date': return `${String(c['dateField'])[0]?.toUpperCase()}${String(c['dateField']).slice(1)} date: ${[c['value'], c['from'], c['to']].filter((part) => part !== undefined).map(String).join(' to ')}`;
    case 'property': return 'A property condition';
    default: return 'A condition';
  }
}

// ---- The freeze ---------------------------------------------------------------------------------------------------------------------------------------

export type FreezeFlow = TwoStepState<{ readonly collectionId: string }, SaveSphereSmartCollectionFreezePreview, SaveSphereSmartCollectionFreezeResponse>;

export interface FreezeRow { readonly label: string; readonly value: string }

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** What the preview says would happen, line by line. Nothing is changed by the preview. */
export function freezeRows(preview: SaveSphereSmartCollectionFreezePreview): FreezeRow[] {
  const s = preview.summary;
  const rows: FreezeRow[] = [{ label: 'Items that become members', value: s.members.toLocaleString('en-US') }];
  if (s.skippedTrashed > 0) rows.push({ label: 'Skipped (in the trash)', value: s.skippedTrashed.toLocaleString('en-US') });
  rows.push({ label: 'Cut at the member limit', value: s.truncated ? `Yes, only the first ${s.limit.toLocaleString('en-US')} are frozen` : 'No' });
  return rows;
}

export const FREEZE_EXPLAIN =
  'Freezing turns this smart collection into a normal collection that holds the items it lists right now, and the collection stops following its search. Preview changes nothing; the freeze happens only after you confirm the preview, and it can be undone as one change.';

export function freezeResultText(result: Pick<SaveSphereSmartCollectionFreezeResponse, 'frozen' | 'skippedTrashed' | 'truncated'>): string {
  const parts = [`Frozen: ${plural(result.frozen, 'item is', 'items are')} now in this collection, which is a normal collection.`];
  if (result.skippedTrashed > 0) parts.push(`${plural(result.skippedTrashed, 'item in the trash was', 'items in the trash were')} left out.`);
  if (result.truncated) parts.push(`Only the first ${SMART_MEMBERS_MAX.toLocaleString('en-US')} were frozen.`);
  return parts.join(' ');
}

export function undoResultText(removed: number): string {
  return `Undone: this is a smart collection again. ${plural(removed, 'frozen member was', 'frozen members were')} removed.`;
}

export interface FreezeView {
  readonly phase: TwoStepState<unknown, unknown, unknown>['phase'];
  /** The Confirm button is enabled only for a fresh preview of exactly this collection. */
  readonly confirmEnabled: boolean;
  readonly expired: boolean;
  /** Whole seconds the preview is still good for (0 once expired); null when there is no preview. */
  readonly secondsLeft: number | null;
  readonly expiryText: string | null;
}

/** The two-step freeze as the panel shows it at `now`: Confirm is enabled only in `ready`, with a token, a request and a preview younger than 60 seconds. */
export function freezeView(flow: FreezeFlow, now: number): FreezeView {
  const hasPreview = flow.phase === 'ready' || flow.phase === 'applying';
  const expired = flow.phase === 'ready' && previewExpired(flow, now);
  const secondsLeft = hasPreview && flow.arrivedAt !== null ? Math.max(0, Math.ceil((CONFIRM_TTL_MS - (now - flow.arrivedAt)) / 1000)) : null;
  let expiryText: string | null = null;
  if (flow.phase === 'ready') expiryText = expired ? 'This preview has expired, so nothing was changed. Preview again to continue.' : `This preview is valid for ${plural(secondsLeft ?? 0, 'more second', 'more seconds')}, then you preview again.`;
  return { phase: flow.phase, confirmEnabled: canConfirm(flow, now, false), expired, secondsLeft, expiryText };
}

/** The label of a smart collection in a sentence-free list: its name, or the id when the tree has not loaded. */
export const collectionLabelOf = (collections: readonly Pick<SaveSphereCollection, 'id' | 'name'>[], id: string): string | null => collections.find((collection) => collection.id === id)?.name ?? null;
