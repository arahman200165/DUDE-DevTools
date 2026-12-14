import { vi } from 'vitest';
import type { SaveSphereQueryResult, SaveSphereQueryRow, SaveSphereView } from '@dude-devtools/contracts/hub';
import { item } from '../../../../core/savesphere/testing/fake-savesphere-port';
import type { SaveSphereViewsPort } from '../views.port';

const AT = '2026-12-13T10:00:00.000Z';

/** A well-formed UUIDv7 (the query model refuses any other item, collection or view id). */
export const uuid7 = (n: number): string => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

export const STATUS = 'builtin:task:status';
export const DUE = 'builtin:task:due';
export const TASK_TYPE = 'builtin:task';

export const viewEntry = (id: string, overrides: Partial<SaveSphereView> = {}): SaveSphereView => ({
  id, name: `View ${id}`, kind: 'table', source: { kind: 'all' }, query: { text: '', filters: [], sorts: [], groupBy: null }, visibleProperties: [], pageSize: 50, position: 0, revision: 1,
  createdAt: AT, updatedAt: AT, deletedAt: null, needsReview: false, conflictOf: null, ...overrides,
});

export const queryRow = (id: string, overrides: Partial<SaveSphereQueryRow> = {}, itemOverrides: Parameters<typeof item>[1] = {}): SaveSphereQueryRow => ({
  item: item(id, { type: 'task', title: `Task ${id}`, ...itemOverrides }), values: {}, computed: {}, ...overrides,
});

export const queryResult = (rows: SaveSphereQueryRow[], overrides: Partial<SaveSphereQueryResult> = {}): SaveSphereQueryResult => ({
  rows, groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: '0123456789abcdef', evaluatedAt: AT, ...overrides,
});

/** A scriptable `SaveSphereViewsPort`: no views, an empty result and a created view that echoes what it was sent. */
export function createFakeViewsPort(overrides: Partial<Record<keyof SaveSphereViewsPort, unknown>> = {}) {
  const port = {
    kind: 'hub-web' as const,
    available: true,
    listViews: vi.fn(async () => ({ views: [] as SaveSphereView[] })),
    createView: vi.fn(async (body: { name: string; kind: SaveSphereView['kind'] } & Partial<SaveSphereView>) =>
      viewEntry(uuid7(900), { name: body.name, kind: body.kind, source: body.source ?? { kind: 'all' }, query: body.query ?? {}, visibleProperties: body.visibleProperties ?? [], pageSize: body.pageSize ?? 50 })),
    updateView: vi.fn(async (id: string, body: Partial<SaveSphereView>) => viewEntry(id, { ...body, revision: 2 } as Partial<SaveSphereView>)),
    deleteView: vi.fn(async (id: string) => viewEntry(id, { deletedAt: AT })),
    reorderViews: vi.fn(async (body: { orderedIds: string[] }) => ({ views: body.orderedIds.map((id, position) => viewEntry(id, { position })) })),
    evaluateView: vi.fn(async (_id: string, _body: unknown) => queryResult([])),
    evaluateQuery: vi.fn(async (_body: unknown) => queryResult([])),
    ...overrides,
  };
  return port as typeof port & SaveSphereViewsPort;
}
