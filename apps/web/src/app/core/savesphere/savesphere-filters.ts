import type { SaveSphereItemListOptions } from '@dude-devtools/contracts/hub';

/** Which slice of the library the list shows: live items, archived ones, or the trash (restorable, expiring after 30 days, PD-167). */
export type SaveSphereView = 'active' | 'archived' | 'trash';

export const SAVESPHERE_VIEWS: readonly { readonly id: SaveSphereView; readonly label: string }[] = [
  { id: 'active', label: 'Library' },
  { id: 'archived', label: 'Archived' },
  { id: 'trash', label: 'Trash' },
];

export type SaveSphereTypeFilter = 'any' | 'note' | 'file' | 'canvas';

/** The list filters of PD-160 and the plan: type, tag, collection, pinned, archived (as the view), needs review. */
export interface SaveSphereFilters {
  readonly view: SaveSphereView;
  readonly type: SaveSphereTypeFilter;
  readonly tag: string | null;
  readonly collectionId: string | null;
  /** With a collection selected: also the items of the collections inside it (the default; a notebook then shows everything in it). */
  readonly includeDescendants: boolean;
  /** Only titles containing this text ('' for none). */
  readonly title: string;
  readonly pinnedOnly: boolean;
  readonly needsReviewOnly: boolean;
}

export const DEFAULT_SAVESPHERE_FILTERS: SaveSphereFilters = { view: 'active', type: 'any', tag: null, collectionId: null, includeDescendants: true, title: '', pinnedOnly: false, needsReviewOnly: false };

/** Page size of the keyset list; the Hub's own ceiling is far higher, this keeps a dense page cheap. */
export const SAVESPHERE_PAGE_SIZE = 50;

/** The api-client list options for a filter set and an optional keyset cursor. A collection filter includes its descendants unless the owner turned that off. */
export function toListOptions(filters: SaveSphereFilters, cursor?: string | null): SaveSphereItemListOptions {
  const options: SaveSphereItemListOptions = { limit: SAVESPHERE_PAGE_SIZE };
  if (filters.view === 'archived') options.archived = true;
  if (filters.view === 'trash') {
    options.trashed = true;
    options.archived = 'any';
    options.sort = 'trashed';
  } else {
    options.sort = 'updated';
  }
  options.direction = 'desc';
  if (filters.type !== 'any') options.type = filters.type;
  if (filters.tag !== null) options.tag = filters.tag;
  if (filters.collectionId !== null) {
    options.collectionId = filters.collectionId;
    options.includeDescendants = filters.includeDescendants;
  }
  if (filters.title.trim() !== '') options.title = filters.title.trim().slice(0, 200);
  if (filters.pinnedOnly) options.pinned = true;
  if (filters.needsReviewOnly) options.needsReview = true;
  if (cursor !== undefined && cursor !== null) options.cursor = cursor;
  return options;
}

/** How many filters (not counting the view, which is a tab) narrow the list: shown as a badge so a hidden filter is never invisible. */
export function activeFilterCount(filters: SaveSphereFilters): number {
  return (filters.type !== 'any' ? 1 : 0) + (filters.tag !== null ? 1 : 0) + (filters.title.trim() !== '' ? 1 : 0) + (filters.collectionId !== null ? 1 : 0) + (filters.pinnedOnly ? 1 : 0) + (filters.needsReviewOnly ? 1 : 0);
}

/** The same filters with the view kept (what "Clear filters" resets to). */
export const clearedFilters = (filters: SaveSphereFilters): SaveSphereFilters => ({ ...DEFAULT_SAVESPHERE_FILTERS, view: filters.view });

export const filtersEqual = (a: SaveSphereFilters, b: SaveSphereFilters): boolean =>
  a.view === b.view && a.type === b.type && a.tag === b.tag && a.title === b.title && a.collectionId === b.collectionId && a.includeDescendants === b.includeDescendants && a.pinnedOnly === b.pinnedOnly && a.needsReviewOnly === b.needsReviewOnly;
