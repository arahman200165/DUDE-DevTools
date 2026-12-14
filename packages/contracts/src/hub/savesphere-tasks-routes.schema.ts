import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The SaveSphere task routes (32-SS5, Milestone 1015, PD-247): completing a task and undoing that completion, the task's completion log, and the task count behind the 20,000-task soft-limit banner. A task is an
 * item of base kind `task`; its `status`, `due` and `completed_at` are ordinary stored properties, so a completion is written through the ordinary property write path (validation, `item-property` feed rows, the
 * item's revision) and, in the same transaction, appends one row to the append-only completion log (the `task-completion` feed kind, a union on merge) and writes ONE undoable structure revision.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop). A device token is 403, an ingest token or anything else 401. None of these routes is in the gating allowlist.
 * A replica completes tasks on its own store and syncs the log through the feed; it never calls them.
 *
 * - `POST /tasks/:id/complete`        completes the task now. A task that does not recur becomes `done` (`completed_at` set); a recurring task (Milestone 1016) advances `due` and stays `todo`. The optional `id` is the
 *                                     writer-minted completion id: a replay of the same id changes nothing and answers `replayed: true`. 404 for an unknown, trashed or vault id, 400 for an item that is not a task.  Audit `savesphere.task-completed`.
 * - `POST /tasks/:id/complete/undo`   restores the status, `completed_at` and `due` the completion replaced and withdraws its log row; the body names the `revisionId` the completion answered, or the `completionId`. Refused (409
 *                                     `stale-plan`) when the task changed since.  Audit `savesphere.task-completion-undone`.
 * - `POST /tasks/:id/skip`            (Milestone 1016, PD-248) skips the current occurrence of a RECURRING task: `due` advances to the first occurrence after now, nothing is appended to the completion log, the
 *                                     status stays. 400 for a task that does not recur, is done or cancelled, or whose series has no occurrence left.  Audit `savesphere.task-skipped`.
 * - `POST /tasks/:id/skip/undo`       restores the `due` the skip replaced; the body names the `revisionId` the skip answered. 409 `stale-plan` once the task's due changed since.  Audit `savesphere.task-skip-undone`.
 * - `GET  /tasks/:id/completions`     the completion log, newest first, one page (`limit`, `cursor`); at most 1,000 rows are kept per task.
 * - `GET  /tasks/summary`             `{ total, softLimit, overSoftLimit }`: live tasks against the 20,000-task soft limit. A soft limit never refuses a write.
 *
 * Audit events are the closed `savesphere.*` list of PD-263 and carry ids and counts only: never a title.
 */

export const HUB_SAVESPHERE_TASKS_PATH = `${HUB_SAVESPHERE_PATH}/tasks`;
export const HUB_SAVESPHERE_TASKS_SUMMARY_PATH = `${HUB_SAVESPHERE_TASKS_PATH}/summary`;
export const saveSphereTaskCompletePath = (id: string): string => `${HUB_SAVESPHERE_TASKS_PATH}/${encodeURIComponent(id)}/complete`;
export const saveSphereTaskCompleteUndoPath = (id: string): string => `${saveSphereTaskCompletePath(id)}/undo`;
export const saveSphereTaskSkipPath = (id: string): string => `${HUB_SAVESPHERE_TASKS_PATH}/${encodeURIComponent(id)}/skip`;
export const saveSphereTaskSkipUndoPath = (id: string): string => `${saveSphereTaskSkipPath(id)}/undo`;
export const saveSphereTaskCompletionsPath = (id: string): string => `${HUB_SAVESPHERE_TASKS_PATH}/${encodeURIComponent(id)}/completions`;

/** Tasks one Hub holds before the soft-limit banner (PD-247). */
export const SAVESPHERE_TASKS_SOFT_LIMIT = 20_000;
/** Completion log rows kept per task (PD-247). */
export const SAVESPHERE_TASK_COMPLETION_LOG_LIMIT = 1000;
/** The most completions one page returns. */
export const SAVESPHERE_TASK_COMPLETIONS_PAGE_MAX = 200;
export const SAVESPHERE_TASK_COMPLETIONS_PAGE_DEFAULT = 50;
/** A completion id: the replica entity reference alphabet (`SAVESPHERE_REPLICA_REF_ID_PATTERN` without the key separator rules), 1 to 128 characters. */
export const SAVESPHERE_TASK_COMPLETION_ID_PATTERN = '^[A-Za-z0-9_:-]{1,128}$';
export const SAVESPHERE_TASK_STATUSES = ['todo', 'doing', 'done', 'cancelled'] as const;

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const CompletionId = Type.String({ pattern: SAVESPHERE_TASK_COMPLETION_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);
const Count = Type.Integer({ minimum: 0 });

/** One completion log row, as it travels in the owner routes and the replica entity answer: the task, when it was completed, and the due value it satisfied. */
export const SaveSphereTaskCompletion = Type.Object(
  { id: CompletionId, taskId: Id, completedAt: Instant, satisfiedDue: NullableInstant },
  { additionalProperties: false },
);
export type SaveSphereTaskCompletion = Static<typeof SaveSphereTaskCompletion>;

export const SaveSphereTaskParams = Type.Object({ id: Id });

/** An IANA time zone name (`Europe/Paris`, `UTC`): the Hub checks it against the platform's zone database. The zone a recurring task's wall time is read in; absent, the owner's stored zone (default UTC). */
export const SaveSphereTimeZone = Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_+/-]{1,64}$' });

export const SaveSphereTaskCompleteRequest = Type.Object({ id: Type.Optional(CompletionId), tz: Type.Optional(SaveSphereTimeZone) }, { additionalProperties: false });
export type SaveSphereTaskCompleteRequest = Static<typeof SaveSphereTaskCompleteRequest>;

/** The task fields a completion or an undo moved. */
export const SaveSphereTaskState = Type.Object(
  {
    itemId: Id,
    status: Type.Unsafe<(typeof SAVESPHERE_TASK_STATUSES)[number]>({ type: 'string', enum: [...SAVESPHERE_TASK_STATUSES] }),
    due: NullableInstant,
    completedAt: NullableInstant,
    /** The item's metadata revision after the write. */
    itemRevision: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type SaveSphereTaskState = Static<typeof SaveSphereTaskState>;

export const SaveSphereTaskCompleteResponse = Type.Object(
  {
    task: SaveSphereTaskState,
    completion: SaveSphereTaskCompletion,
    /** True when a recurring task moved on to its next occurrence instead of becoming done (Milestone 1016). */
    advanced: Type.Boolean(),
    /** The revision to hand to the undo; null on a replay (the first completion's revision is the undoable one). */
    revisionId: Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()]),
    replayed: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type SaveSphereTaskCompleteResponse = Static<typeof SaveSphereTaskCompleteResponse>;

/** Names the completion to undo by the revision the completion answered, or by the completion's id. Exactly one of them. */
export const SaveSphereTaskCompleteUndoRequest = Type.Object(
  { revisionId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })), completionId: Type.Optional(CompletionId) },
  { additionalProperties: false },
);
export type SaveSphereTaskCompleteUndoRequest = Static<typeof SaveSphereTaskCompleteUndoRequest>;

export const SaveSphereTaskCompleteUndoResponse = Type.Object({ task: SaveSphereTaskState, removedCompletionId: CompletionId }, { additionalProperties: false });
export type SaveSphereTaskCompleteUndoResponse = Static<typeof SaveSphereTaskCompleteUndoResponse>;

export const SaveSphereTaskSkipRequest = Type.Object({ tz: Type.Optional(SaveSphereTimeZone) }, { additionalProperties: false });
export type SaveSphereTaskSkipRequest = Static<typeof SaveSphereTaskSkipRequest>;

export const SaveSphereTaskSkipResponse = Type.Object({ task: SaveSphereTaskState, revisionId: Type.String({ minLength: 1, maxLength: 64 }), skippedDue: NullableInstant }, { additionalProperties: false });
export type SaveSphereTaskSkipResponse = Static<typeof SaveSphereTaskSkipResponse>;

export const SaveSphereTaskSkipUndoRequest = Type.Object({ revisionId: Type.String({ minLength: 1, maxLength: 64 }) }, { additionalProperties: false });
export type SaveSphereTaskSkipUndoRequest = Static<typeof SaveSphereTaskSkipUndoRequest>;

export const SaveSphereTaskSkipUndoResponse = Type.Object({ task: SaveSphereTaskState }, { additionalProperties: false });
export type SaveSphereTaskSkipUndoResponse = Static<typeof SaveSphereTaskSkipUndoResponse>;

export const SaveSphereTaskCompletionsQuery = Type.Object(
  { limit: Type.Optional(Type.String({ pattern: '^[0-9]{1,3}$' })), cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })) },
  { additionalProperties: false },
);
export type SaveSphereTaskCompletionsQuery = Static<typeof SaveSphereTaskCompletionsQuery>;

export const SaveSphereTaskCompletionsResponse = Type.Object(
  { completions: Type.Array(SaveSphereTaskCompletion, { maxItems: SAVESPHERE_TASK_COMPLETIONS_PAGE_MAX }), nextCursor: Type.Union([Type.String(), Type.Null()]) },
  { additionalProperties: false },
);
export type SaveSphereTaskCompletionsResponse = Static<typeof SaveSphereTaskCompletionsResponse>;

export const SaveSphereTasksSummary = Type.Object({ total: Count, softLimit: Count, overSoftLimit: Type.Boolean() }, { additionalProperties: false });
export type SaveSphereTasksSummary = Static<typeof SaveSphereTasksSummary>;
