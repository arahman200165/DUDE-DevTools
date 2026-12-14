import { vi } from 'vitest';
import type {
  SaveSphereQueryResult, SaveSphereQueryRow, SaveSphereSavedSearch, SaveSphereSmartCollectionFreezePreview, SaveSphereSmartCollectionFreezeResponse,
} from '@dude-devtools/contracts/hub';
import { DEFAULT_SAVESPHERE_FILTERS, type SaveSphereFilters } from '../../../../core/savesphere/savesphere-filters';
import { EMPTY_DATE_RANGE } from '../../../../core/savesphere/savesphere-search';
import { collection, createFakeSaveSpherePort, item, treeNode } from '../../../../core/savesphere/testing/fake-savesphere-port';
import type { SaveSphereSearchesPort } from '../searches.port';

export const AT = '2026-12-13T10:00:00.000Z';

/** A well-formed UUIDv7 (the query model refuses any other item or collection id). */
export const uuid7 = (n: number): string => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

export const savedSearch = (id: string, overrides: Partial<SaveSphereSavedSearch> = {}): SaveSphereSavedSearch => ({
  id, name: `Search ${id}`, query: { text: '', filters: [], sorts: [], groupBy: null }, smartCollectionOf: null, position: 0, revision: 1, createdAt: AT, updatedAt: AT, deletedAt: null, needsReview: false, conflictOf: null,
  ...overrides,
});

export const queryRow = (id: string, title = `Note ${id}`): SaveSphereQueryRow => ({ item: item(id, { title }), values: {}, computed: {} });

export const queryResult = (rows: SaveSphereQueryRow[], overrides: Partial<SaveSphereQueryResult> = {}): SaveSphereQueryResult => ({
  rows, groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: '0123456789abcdef', evaluatedAt: AT, ...overrides,
});

export const freezePreview = (summary: Partial<SaveSphereSmartCollectionFreezePreview['summary']> = {}, token = 'freeze-token'): SaveSphereSmartCollectionFreezePreview => ({
  confirmToken: token, expiresAt: AT, consequenceClass: ['database-write'],
  summary: { action: 'savesphere.smart-collection-freeze', collectionId: 'c1', savedSearchId: 's1', members: 12, skippedTrashed: 2, truncated: false, limit: 5000, ...summary },
});

export const freezeResponse = (overrides: Partial<SaveSphereSmartCollectionFreezeResponse> = {}): SaveSphereSmartCollectionFreezeResponse => ({
  collection: collection('c1'), frozen: 12, skippedTrashed: 2, truncated: false, revisionId: 'rev-1', ...overrides,
});

export const filters = (overrides: Partial<SaveSphereFilters> = {}): SaveSphereFilters => ({ ...DEFAULT_SAVESPHERE_FILTERS, ...overrides });
export const libraryState = (overrides: { text?: string; filters?: Partial<SaveSphereFilters>; range?: Partial<typeof EMPTY_DATE_RANGE> } = {}) => ({
  text: overrides.text ?? '', filters: filters(overrides.filters), range: { ...EMPTY_DATE_RANGE, ...overrides.range },
});

/** A scriptable `SaveSphereSearchesPort`: no saved searches, an empty result and a smart collection that is made from what it is sent. */
export function createFakeSearchesPort(overrides: Partial<Record<keyof SaveSphereSearchesPort, unknown>> = {}) {
  const port = {
    kind: 'hub-web' as const,
    available: true,
    listSearches: vi.fn(async () => ({ savedSearches: [] as SaveSphereSavedSearch[] })),
    createSearch: vi.fn(async (body: { name: string; query?: SaveSphereSavedSearch['query'] }) => savedSearch('new', { name: body.name, query: body.query ?? {} })),
    updateSearch: vi.fn(async (id: string, body: Partial<SaveSphereSavedSearch>) => savedSearch(id, { ...body, revision: 2 } as Partial<SaveSphereSavedSearch>)),
    deleteSearch: vi.fn(async (id: string) => savedSearch(id, { deletedAt: AT })),
    reorderSearches: vi.fn(async (body: { orderedIds: string[] }) => ({ savedSearches: body.orderedIds.map((id, position) => savedSearch(id, { position })) })),
    evaluateSearch: vi.fn(async (_id: string, _body: unknown) => queryResult([])),
    makeSmartCollection: vi.fn(async (id: string, body: { name?: string }) => ({ collection: collection('c-new', { name: body.name ?? 'Smart' }), savedSearch: savedSearch(id, { smartCollectionOf: 'c-new', revision: 2 }) })),
    smartMembers: vi.fn(async (_id: string, _options: unknown) => queryResult([])),
    previewFreeze: vi.fn(async (_id: string) => freezePreview()),
    freeze: vi.fn(async (_id: string, _body: unknown) => freezeResponse()),
    undoFreeze: vi.fn(async (id: string, _body: unknown) => ({ collection: collection(id), savedSearch: savedSearch('s1', { smartCollectionOf: id }), removed: 12 })),
    ...overrides,
  };
  return port as typeof port & SaveSphereSearchesPort;
}

/** The library port with a smart collection `c1` named "Smart one" in its tree (the Notebooks tree and the rail read the name from it). */
export const fakeLibraryPort = () => createFakeSaveSpherePort({ collectionTree: vi.fn(async () => ({ collections: [treeNode('c1', [], { name: 'Smart one' })] })) });
