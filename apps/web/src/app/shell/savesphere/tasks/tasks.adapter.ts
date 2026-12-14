import type { HubClient } from '@dude-devtools/api-client';
import { createFetchHubTransport } from '../../../core/hub/fetch-hub-transport';
import { hubCsrf } from '../../../core/hub/hub-csrf';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from './tasks-errors';
import { TASKS_NEED_HUB, type SaveSphereTasksPort } from './tasks.port';
import { PROP_DUE, PROP_RECURRENCE, PROP_STATUS, TASK_TYPE_ID } from './tasks-model';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebTasksOptions {
  /** Loads `@dude-devtools/api-client` lazily (the Hub web build swaps in the real loader). */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
}

/**
 * Hub-web tasks adapter: the shared Hub client over the same-origin fetch transport and the owner's cookie session (`auth` is always undefined; every write carries the in-memory CSRF token). Holds nothing: no
 * cache, no storage, no logging. Every failure leaves as a `SaveSphereError`; a failed client chunk load is not cached, so a retry loads it again.
 */
export function createHubWebTasks(options: HubWebTasksOptions): SaveSphereTasksPort {
  const transport = createFetchHubTransport({ fetch: options.fetch, csrfToken: () => hubCsrf.get() });
  let clientPromise: Promise<HubClient> | undefined;
  const load = (): Promise<HubClient> =>
    (clientPromise ??= options.loadApiClient().then(
      (module) => module.createHubClient(transport, { clientProtocol: 1, minHubProtocol: 1 }),
      (error: unknown) => {
        clientPromise = undefined;
        throw error;
      },
    ));
  async function run<T>(call: (client: HubClient) => Promise<T>): Promise<T> {
    try {
      return await call(await load());
    } catch (error) {
      throw mapTasksError(error);
    }
  }
  return {
    kind: 'hub-web',
    available: true,
    evaluate: (body) => run((c) => c.saveSphereEvaluateQuery(undefined, body)),
    complete: (taskId, tz) => run((c) => c.saveSphereCompleteTask(undefined, taskId, tz === undefined ? {} : { tz })),
    skip: (taskId, tz) => run((c) => c.saveSphereSkipTask(undefined, taskId, tz === undefined ? {} : { tz })),
    undoSkip: (taskId, body) => run((c) => c.saveSphereUndoTaskSkip(undefined, taskId, body)),
    readTask: (taskId) =>
      run(async (c) => {
        const values = (await c.saveSphereGetItemProperties(undefined, taskId)).values;
        const text = (id: string): string | null => {
          const value = values.find((entry) => entry.propertyId === id)?.value;
          return typeof value === 'string' && value !== '' ? value : null;
        };
        return { status: text(PROP_STATUS), due: text(PROP_DUE), recurrence: text(PROP_RECURRENCE) };
      }),
    undoComplete: (taskId, body) => run((c) => c.saveSphereUndoTaskCompletion(undefined, taskId, body)),
    summary: () => run((c) => c.saveSphereTasksSummary(undefined)),
    createTask: (title) => run((c) => c.saveSphereCreateItem(undefined, { type: 'task', typeId: TASK_TYPE_ID, title })),
    writeProperties: (itemId, writes, opts) =>
      run(async (c) => {
        if (writes.length === 0) return;
        const revisions = new Map<string, number>();
        if (opts?.fresh !== true) for (const entry of (await c.saveSphereGetItemProperties(undefined, itemId)).values) revisions.set(entry.propertyId, entry.revision);
        await c.saveSphereUpdateItemProperties(undefined, itemId, { changes: writes.map((write) => ({ propertyId: write.propertyId, value: write.value, basedOnRevision: revisions.get(write.propertyId) ?? 0 })) });
      }),
    linkToSource: (taskId, noteId, blockId) => run(async (c) => void (await c.saveSphereCreateLink(undefined, { fromItemId: taskId, toItemId: noteId, kind: 'source', toBlockId: blockId }))),
    sourceLinks: (noteId) =>
      run(async (c) => {
        const response = await c.saveSphereListBacklinks(undefined, noteId, {});
        return response.links.filter((link) => link.kind === 'source' && link.toBlockId !== null && !link.fromTrashed).map((link) => ({ taskId: link.fromItemId, blockId: link.toBlockId as string }));
      }),
  };
}

/** Pages, standalone web and a desktop (its renderer holds no Hub credential): every call says tasks need the Hub. Never reaches a network. */
export function createUnavailableTasks(): SaveSphereTasksPort {
  const reject = (): Promise<never> => Promise.reject(new SaveSphereError('unavailable', TASKS_NEED_HUB));
  return { kind: 'unavailable', available: false, evaluate: reject, complete: reject, undoComplete: reject, skip: reject, undoSkip: reject, readTask: reject, summary: reject, createTask: reject, writeProperties: reject, linkToSource: reject, sourceLinks: reject };
}
