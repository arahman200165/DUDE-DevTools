import { vi } from 'vitest';
import type { SaveSphereQueryResult, SaveSphereQueryRow, SaveSphereTaskCompleteResponse } from '@dude-devtools/contracts/hub';
import { item } from '../../../../core/savesphere/testing/fake-savesphere-port';
import { PROP_DUE, PROP_PRIORITY, PROP_STATUS } from '../tasks-model';
import type { SaveSphereTasksPort } from '../tasks.port';
import type { TasksEnvironment } from '../tasks.token';

export const AT = '2026-12-11T17:00:00.000Z';

/** A clock the specs hold still: Friday 2026-12-11 noon in New York. */
export const fixedEnvironment = (now: () => Date = () => new Date(AT)): TasksEnvironment => ({ now, timeZone: 'America/New_York' });

export const taskRow = (id: string, values: { status?: string; due?: string; priority?: string } = {}, title = `Task ${id}`): SaveSphereQueryRow => ({
  item: item(id, { type: 'task', title }),
  values: {
    ...(values.status === undefined ? {} : { [PROP_STATUS]: values.status }),
    ...(values.due === undefined ? {} : { [PROP_DUE]: values.due }),
    ...(values.priority === undefined ? {} : { [PROP_PRIORITY]: values.priority }),
  },
  computed: {},
});

export const queryResult = (rows: SaveSphereQueryRow[], overrides: Partial<SaveSphereQueryResult> = {}): SaveSphereQueryResult => ({
  rows, groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: '0123456789abcdef', evaluatedAt: AT, ...overrides,
});

export const completeResponse = (id: string, overrides: Partial<SaveSphereTaskCompleteResponse> = {}): SaveSphereTaskCompleteResponse => ({
  task: { itemId: id, status: 'done', due: null, completedAt: AT, itemRevision: 2 },
  completion: { id: `${id}@${AT}`, taskId: id, completedAt: AT, satisfiedDue: null },
  advanced: false, revisionId: 'rev-1', replayed: false, ...overrides,
});

/** A scriptable `SaveSphereTasksPort`: an empty Agenda, a completion that succeeds, an undo that succeeds and a Hub that is within the soft limit. */
export function createFakeTasksPort(overrides: Partial<Record<keyof SaveSphereTasksPort, unknown>> = {}) {
  const defaults = {
    kind: 'hub-web' as const,
    available: true,
    evaluate: vi.fn(async (_body: unknown) => queryResult([])),
    complete: vi.fn(async (id: string) => completeResponse(id)),
    undoComplete: vi.fn(async (id: string, _body: unknown) => ({ task: { itemId: id, status: 'todo' as const, due: null, completedAt: null, itemRevision: 3 }, removedCompletionId: `${id}@${AT}` })),
    summary: vi.fn(async () => ({ total: 3, softLimit: 20_000, overSoftLimit: false })),
    createTask: vi.fn(async (title: string) => item('new-task', { type: 'task', title })),
    writeProperties: vi.fn(async (_id: string, _writes: unknown, _options?: unknown) => undefined),
    linkToSource: vi.fn(async (_taskId: string, _noteId: string, _blockId: string) => undefined),
    sourceLinks: vi.fn(async (_noteId: string) => [] as Array<{ taskId: string; blockId: string }>),
  };
  const port = { ...defaults, ...overrides } as unknown as typeof defaults;
  return port satisfies SaveSphereTasksPort;
}
