import type { SaveSphereItem } from '@dude-devtools/contracts/hub';
import { localToItem } from '../../../core/savesphere/savesphere-replica-map';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { PROP_DUE, PROP_RECURRENCE, PROP_STATUS } from './tasks-model';
import { TASKS_NEED_HUB, type SaveSphereTasksPort, type TaskState } from './tasks.port';
import { mapTasksError } from './tasks-errors';
import { mapQueryReplicaError, needsHub, runOnDesktop, toHubQueryResult, type DesktopStructureHost } from '../desktop-structure';

export const TASKS_DESKTOP_NEEDS_HUB = 'Turning a checklist line into a task needs the Hub: open DUDE-DevTools from your Hub in a browser.';

/**
 * Desktop tasks adapter (32-SS5, Milestone 1021): the tasks port answered from the Agent-owned replica over `window.dude.savesphere`, so the Agenda, completing, skipping and undoing, quick add and the task panel work with
 * no Hub; every change is written locally with its outbox operation and reaches the Hub when the device syncs (a refusal or a merge then shows in Settings > Sync > SaveSphere). The Agenda buckets are the same ordinary queries
 * the Hub evaluates, run over the local rows (`evaluateQuery`). What has no replica operation says so with a fixed sentence: the soft-limit summary (the banner simply does not show) and linking a converted checklist
 * line back to its note block (that needs the Hub's link authoring; the convert control is Hub web only). Holds nothing: no cache, no storage, no logging.
 */
export function createDesktopTasks(host: DesktopStructureHost): SaveSphereTasksPort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapTasksError(error);
    }
  };
  const taskOf = (t: { itemId: string; status: 'todo' | 'doing' | 'done' | 'cancelled'; due: string | null; completedAt: string | null }) => ({ itemId: t.itemId, status: t.status, due: t.due, completedAt: t.completedAt, itemRevision: 1 });
  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    evaluate: (body) => run(runOnDesktop(host, (b) => b.evaluateQuery?.({ query: body as Record<string, unknown> })).then(toHubQueryResult, (error: unknown) => Promise.reject(mapQueryReplicaError(error)))),
    complete: (taskId, tz) =>
      run(runOnDesktop(host, (b) => b.completeTask?.({ taskId, ...(tz === undefined ? {} : { tz }) })).then((r) => ({
        task: taskOf(r.task), completion: r.completion, advanced: r.advanced,
        // The Hub's revision id names the undoable revision; a device undoes by the completion id (the store falls back to it when this is null).
        revisionId: null, replayed: false,
      }))),
    undoComplete: (taskId, body) => {
      if (body.completionId === undefined) return Promise.reject(new SaveSphereError('rejected', 'That completion can no longer be undone.', 'invalid'));
      const completionId = body.completionId;
      return run(runOnDesktop(host, (b) => b.undoCompleteTask?.({ taskId, completionId })).then((r) => ({ task: taskOf(r.task), removedCompletionId: completionId })));
    },
    skip: (taskId, tz) =>
      run(runOnDesktop(host, (b) => b.skipTask?.({ taskId, ...(tz === undefined ? {} : { tz }) })).then((r) => ({ task: taskOf(r.task), revisionId: taskId.slice(0, 64), skippedDue: null }))),
    undoSkip: (taskId) => run(runOnDesktop(host, (b) => b.undoSkipTask?.({ taskId })).then((r) => ({ task: taskOf(r.task) }))),
    readTask: (taskId) =>
      run(
        runOnDesktop(host, (b) => b.listItemProperties?.({ itemIds: [taskId] })).then((values): TaskState => {
          const text = (id: string): string | null => {
            const value = values.find((entry) => entry.propertyId === id)?.value;
            return typeof value === 'string' && value !== '' ? value : null;
          };
          return { status: text(PROP_STATUS), due: text(PROP_DUE), recurrence: text(PROP_RECURRENCE) };
        }),
      ),
    summary: needsHub(TASKS_NEED_HUB),
    createTask: (title) =>
      run(runOnDesktop(host, (b) => b.createItem({ type: 'task', title })).then((item): SaveSphereItem => localToItem(item))),
    writeProperties: (itemId, writes) =>
      run(
        (async () => {
          for (const write of writes) {
            if (write.value === null) await runOnDesktop(host, (b) => b.clearProperty?.({ itemId, propertyId: write.propertyId }));
            else {
              const value = write.value;
              await runOnDesktop(host, (b) => b.setProperty?.({ itemId, propertyId: write.propertyId, value }));
            }
          }
        })(),
      ),
    linkToSource: needsHub(TASKS_DESKTOP_NEEDS_HUB),
    sourceLinks: (noteId) =>
      run(
        runOnDesktop(host, (b) => b.listBacklinks({ itemId: noteId })).then((links) =>
          links.filter((link) => link.kind === 'source' && link.toBlockId !== null && !link.fromTrashed).map((link) => ({ taskId: link.fromItemId, blockId: link.toBlockId as string })),
        ),
      ),
  };
}
