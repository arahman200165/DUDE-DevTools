import type {
  SaveSphereCollection, SaveSphereCollectionNode, SaveSphereHighlightRange, SaveSphereItem, SaveSphereItemListOptions, SaveSphereItemPage, SaveSphereSearchHit,
  SaveSphereSearchOptions, SaveSphereSearchResponse,
} from '@dude-devtools/contracts/hub';

/**
 * The pure half of the offline read cache (Milestone 875, chunk B; PD-172): answering the list, Needs review, collection tree and search reads from a
 * handful of cached rows. Everything here is a function of arrays, so it needs no storage and no clock. Offline search is a TITLE AND TAG FILTER only
 * (the body passages are never cached), and a cached page never has a next page: the cache is a recent copy, not the library.
 */

/** Mirrors `SAVESPHERE_PAGE_SIZE` of `savesphere-filters.ts` and the search page size when a caller gives no limit. */
const DEFAULT_LIST_LIMIT = 50;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_TERMS = 8;

/** Ids of `collectionId` and, with `includeDescendants`, of every collection below it (cycle-safe). */
export function collectionScope(collections: readonly SaveSphereCollection[], collectionId: string, includeDescendants: boolean): ReadonlySet<string> {
  const scope = new Set<string>([collectionId]);
  if (!includeDescendants) return scope;
  let grew = true;
  while (grew) {
    grew = false;
    for (const collection of collections) {
      if (collection.parentId !== null && scope.has(collection.parentId) && !scope.has(collection.id)) {
        scope.add(collection.id);
        grew = true;
      }
    }
  }
  return scope;
}

interface ItemFilter {
  readonly type?: 'note' | 'file' | 'bookmark' | 'canvas' | undefined;
  readonly tag?: string | undefined;
  readonly collectionId?: string | undefined;
  readonly includeDescendants?: boolean | undefined;
  readonly archived?: boolean | 'any' | undefined;
  readonly pinned?: boolean | undefined;
  readonly needsReview?: boolean | undefined;
}

function matches(item: SaveSphereItem, filter: ItemFilter, scope: ReadonlySet<string> | null, archivedDefault: boolean | 'any'): boolean {
  if (item.trashedAt !== null) return false;
  if (filter.type !== undefined && item.type !== filter.type) return false;
  const archived = filter.archived ?? archivedDefault;
  if (archived !== 'any' && item.archived !== archived) return false;
  if (filter.tag !== undefined && !item.tags.some((name) => name.toLowerCase() === filter.tag!.toLowerCase())) return false;
  if (scope !== null && !item.collectionIds.some((id) => scope.has(id))) return false;
  if (filter.pinned === true && !item.pinned) return false;
  if (filter.needsReview === true && !item.needsReview) return false;
  return true;
}

const scopeOf = (filter: ItemFilter, collections: readonly SaveSphereCollection[]): ReadonlySet<string> | null =>
  filter.collectionId === undefined ? null : collectionScope(collections, filter.collectionId, filter.includeDescendants ?? false);

/** The cached rows a list request would show, ordered as asked (default: newest update first) and cut at the limit. Never a next page. */
export function queryCachedItems(
  items: readonly SaveSphereItem[],
  collections: readonly SaveSphereCollection[],
  options: SaveSphereItemListOptions = {},
): SaveSphereItemPage {
  const scope = scopeOf(options, collections);
  const sort = options.sort === 'created' || options.sort === 'title' ? options.sort : 'updated';
  const sign = options.direction === 'asc' ? 1 : -1;
  const rows = items.filter((item) => matches(item, options, scope, false));
  rows.sort((a, b) => {
    const order = sort === 'title' ? a.title.localeCompare(b.title) : sort === 'created' ? a.createdAt.localeCompare(b.createdAt) : a.updatedAt.localeCompare(b.updatedAt);
    return (order !== 0 ? order : a.id.localeCompare(b.id)) * sign;
  });
  return { items: rows.slice(0, options.limit ?? DEFAULT_LIST_LIMIT), nextCursor: null };
}

/** The cached rows flagged for review (the Needs review list). */
export function queryCachedNeedsReview(items: readonly SaveSphereItem[], limit: number = DEFAULT_LIST_LIMIT): SaveSphereItemPage {
  const rows = items.filter((item) => item.trashedAt === null && item.needsReview).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  return { items: rows.slice(0, limit), nextCursor: null };
}

/** The words typed, lowercased, at most `MAX_TERMS` (a bound, not a promise: the Hub's search is what understands phrases and prefixes). */
export const searchTerms = (query: string): readonly string[] => query.toLowerCase().split(/\s+/).filter((term) => term !== '').slice(0, MAX_TERMS);

/** The `[start, end)` UTF-16 runs of `title` the terms match (first occurrence of each); none when lowercasing would move the offsets. */
function titleRanges(title: string, terms: readonly string[]): SaveSphereHighlightRange[] {
  const lower = title.toLowerCase();
  if (lower.length !== title.length) return [];
  const ranges: SaveSphereHighlightRange[] = [];
  for (const term of terms) {
    const start = lower.indexOf(term);
    if (start >= 0) ranges.push({ start, end: start + term.length });
  }
  return ranges;
}

/**
 * Offline search: a row matches when EVERY word is a substring of its title or of one of its tags, so a title and tag filter and nothing more (no body text,
 * no dates, no ranking beyond newest first). Hits carry no snippet; the title runs that matched are marked. `from` and `to` are ignored (the page says so).
 */
export function searchCachedItems(
  items: readonly SaveSphereItem[],
  collections: readonly SaveSphereCollection[],
  query: string,
  options: SaveSphereSearchOptions = {},
): SaveSphereSearchResponse {
  const terms = searchTerms(query);
  if (terms.length === 0) return { results: [], nextOffset: null };
  const scope = scopeOf(options, collections);
  const found = items
    .filter((item) => matches(item, options, scope, 'any'))
    .filter((item) => {
      const title = item.title.toLowerCase();
      const tags = item.tags.map((name) => name.toLowerCase());
      return terms.every((term) => title.includes(term) || tags.some((name) => name.includes(term)));
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const offset = options.offset ?? 0;
  const limit = options.limit ?? DEFAULT_SEARCH_LIMIT;
  const page = found.slice(offset, offset + limit);
  const results: SaveSphereSearchHit[] = page.map((item, index) => ({ item, score: -(offset + index), titleRanges: titleRanges(item.title, terms), snippet: null }));
  return { results, nextOffset: offset + limit < found.length ? offset + limit : null };
}

/** The tree of the cached collections: roots by `sort` then name, a collection whose parent is not cached is shown as a root. Trashed collections are left out. */
export function buildCollectionTree(collections: readonly SaveSphereCollection[]): SaveSphereCollectionNode[] {
  const live = collections.filter((collection) => collection.trashedAt === null);
  const ids = new Set(live.map((collection) => collection.id));
  const nodes = new Map<string, SaveSphereCollectionNode>(live.map((collection) => [collection.id, { ...collection, children: [] }]));
  const roots: SaveSphereCollectionNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId !== null && ids.has(node.parentId) && node.parentId !== node.id ? nodes.get(node.parentId) : undefined;
    (parent ? parent.children : roots).push(node);
  }
  const order = (a: SaveSphereCollection, b: SaveSphereCollection): number => a.sort - b.sort || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const visit = (list: SaveSphereCollectionNode[], seen: Set<string>): void => {
    list.sort(order);
    for (const node of list) {
      if (seen.has(node.id)) {
        node.children = [];
        continue;
      }
      visit(node.children, new Set(seen).add(node.id));
    }
  };
  visit(roots, new Set());
  return roots;
}

/** The flat collections of a tree (children dropped), what the cache stores. */
export function flattenTree(tree: readonly SaveSphereCollectionNode[]): SaveSphereCollection[] {
  const out: SaveSphereCollection[] = [];
  const walk = (nodes: readonly SaveSphereCollectionNode[]): void => {
    for (const { children, ...collection } of nodes) {
      out.push(collection);
      walk(children);
    }
  };
  walk(tree);
  return out;
}
