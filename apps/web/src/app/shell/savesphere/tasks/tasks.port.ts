import type {
  SaveSphereItem, SaveSphereQueryRequest, SaveSphereQueryResult, SaveSphereTaskCompleteResponse, SaveSphereTaskCompleteUndoRequest, SaveSphereTaskCompleteUndoResponse, SaveSphereTaskSkipResponse, SaveSphereTaskSkipUndoRequest,
  SaveSphereTaskSkipUndoResponse, SaveSphereTasksSummary,
} from '@dude-devtools/contracts/hub';
import type { TaskWrite } from './tasks-model';

/** A link from a task back to the block of a note it was made from. */
export interface TaskSourceLink { readonly taskId: string; readonly blockId: string }

/** The few fields of one task the detail panel shows: status, due and the serialized recurrence rule (null for none). */
export interface TaskState { readonly status: string | null; readonly due: string | null; readonly recurrence: string | null }

/**
 * The tasks port (32-SS5, Milestone 1015; PD-247): the Agenda queries, completing a task and undoing it, the task count behind the soft-limit banner, creating a task item with its property writes, and the
 * link a converted checklist line keeps to its note block. Over the typed `saveSphere*` api-client methods with the credential taken out (the owner cookie plus CSRF on Hub web). A sibling of
 * `SAVESPHERE_SEARCHES_PORT`, kept under `/savesphere`'s lazy `tasks/` folder so nothing here reaches the eager bundle (PD-262). Only Hub web answers: every other host rejects with a `SaveSphereError` of
 * kind `unavailable` (a replica completes tasks on its own store). Every method rejects with a `SaveSphereError`; a refused query rejects with a `QueryRefusedError`.
 */
export interface SaveSphereTasksPort {
  readonly kind: 'hub-web' | 'desktop' | 'unavailable';
  readonly available: boolean;
  /** An ad hoc query, one page (the Agenda buckets are PD-246 queries). */
  evaluate(body: SaveSphereQueryRequest): Promise<SaveSphereQueryResult>;
  /** `tz` is the owner's browser zone (IANA): a recurring task reads its wall time in it (Milestone 1016). */
  complete(taskId: string, tz?: string): Promise<SaveSphereTaskCompleteResponse>;
  undoComplete(taskId: string, body: SaveSphereTaskCompleteUndoRequest): Promise<SaveSphereTaskCompleteUndoResponse>;
  /** Skips the current occurrence of a recurring task (no completion row); the answer carries the revision to undo it. */
  skip(taskId: string, tz?: string): Promise<SaveSphereTaskSkipResponse>;
  undoSkip(taskId: string, body: SaveSphereTaskSkipUndoRequest): Promise<SaveSphereTaskSkipUndoResponse>;
  /** The status, due and recurrence of one task (for the task panel). */
  readTask(taskId: string): Promise<TaskState>;
  summary(): Promise<SaveSphereTasksSummary>;
  /** A new task item (`type: 'task'`, the built-in task type row). */
  createTask(title: string): Promise<SaveSphereItem>;
  /** Property writes of one task. `fresh: true` says the task was just created (every value is new), so no read of the current revisions is needed. */
  writeProperties(itemId: string, writes: readonly TaskWrite[], options?: { readonly fresh?: boolean }): Promise<void>;
  /** The `source` link of a converted line: from the task to the block of the note. */
  linkToSource(taskId: string, noteId: string, blockId: string): Promise<void>;
  /** The converted lines of a note: its `source` backlinks that name a block. */
  sourceLinks(noteId: string): Promise<readonly TaskSourceLink[]>;
}

export const TASKS_NEED_HUB = 'Tasks need the Hub: open DUDE-DevTools from your Hub in a browser.';
