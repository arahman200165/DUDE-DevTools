import Type, { type Static } from 'typebox';
import { SAVESPHERE_GUEST_TASK_PRIORITIES, SaveSphereGuestItem, SaveSphereGuestItemRef, SaveSphereGuestNotebook, SaveSphereGuestTask } from './savesphere-guest-view.schema.js';
import { SaveSphereGuestAttachment } from './savesphere-guest-content.schema.js';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SAVESPHERE_PROPERTY_KINDS, SAVESPHERE_STRUCTURE_LIMITS } from './savesphere-structure.schema.js';

/**
 * Sharing, guest WRITES other than documents (32-SS6, Milestone 1069, PD-274): create, rename, move, trash and restore, tags, properties and attachments. Guest cookie plus CSRF and same Origin. Each
 * needs its capability; anything the guest cannot reach or may not do is the same 404 as something that does not exist, and no refusal names or counts anything. A guest never purges, never creates a
 * top-level notebook, never changes sharing and never files anything outside the share. Routes, under `/api/v1/guest`:
 * - POST  `/notebooks/:notebookId/items`      a new note or task filed there (`add`; a task list takes tasks, in its own notebook only).
 * - POST  `/notebooks/:notebookId/notebooks`  a nested notebook (`add`; not in a task list).
 * - PATCH `/notebooks/:notebookId`            rename a nested notebook, never the shared one (`edit`).
 * - PATCH `/items/:itemId`                    rename (`edit`).
 * - POST  `/items/:itemId/trash`              (`trash`) an item also filed outside what is shared is only taken out of the shared notebooks.
 * - POST  `/items/:itemId/restore`            (`trash`); `GET /shares/:shareId/trash` lists what that share can restore (a query share none).
 * - POST  `/items/:itemId/move`               between two notebooks of one share (`move`).
 * - POST  `/items/:itemId/tags` and `/tags/remove` (`organize`): the answer is this item's tags alone; there is no tag list or suggestion.
 * - GET and PATCH `/items/:itemId/properties` (`organize`): the stored properties of the item's type, without option lists (a select takes and tells option NAMES; `options` names only those seen on readable items) and without task fields.
 * - POST  `/items/:itemId/attachments`        adopt one of the guest's own completed uploads (`add`; `/api/v1/guest/uploads`, the five resumable routes).
 * - POST  `/items/:itemId/attachments/:attachmentId/annotation-layer`  a PDF's annotation layer, registered when it has none (`edit`; Milestone 1071).
 * - PATCH `/items/:itemId/task`               a task's status (not `done`), due and priority (`tasks`); leaving `done` reopens it (Milestone 1070).
 * - POST  `/items/:itemId/task/complete`      (`tasks`) as the owner completes it: a recurring task moves its due, in the owner's time zone, and creates nothing.
 */
export {
  guestItemTaskCompletePath, guestItemTaskPath, guestItemMovePath, guestItemPropertiesPath, guestItemRestorePath, guestItemTagRemovePath, guestItemTagsPath, guestItemTrashPath, guestNestedNotebooksPath, guestNotebookItemsPath, guestNotebookPath,
  guestAnnotationLayerPath, guestShareTrashPath, guestUploadChunkPath, guestUploadCompletePath, guestUploadPath, HUB_GUEST_UPLOADS_PATH, HUB_GUEST_WRITE_PATHS,
} from './guest-paths.js';

const closed = { additionalProperties: false } as const;
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 });

export const SAVESPHERE_GUEST_CREATE_TYPES = ['note', 'task'] as const;
export const SAVESPHERE_GUEST_TITLE_MAX = 300;

export const SaveSphereGuestNotebookParams = Type.Object({ notebookId: Id }, closed);
export type SaveSphereGuestNotebookParams = Static<typeof SaveSphereGuestNotebookParams>;

export const SaveSphereGuestItemCreateRequest = Type.Object({
  type: Type.Unsafe<(typeof SAVESPHERE_GUEST_CREATE_TYPES)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_CREATE_TYPES] })),
  title: Type.Optional(Type.String({ maxLength: SAVESPHERE_GUEST_TITLE_MAX })),
}, closed);
export type SaveSphereGuestItemCreateRequest = Static<typeof SaveSphereGuestItemCreateRequest>;

export const SaveSphereGuestItemRenameRequest = Type.Object({ title: Type.String({ maxLength: SAVESPHERE_GUEST_TITLE_MAX }) }, closed);
export type SaveSphereGuestItemRenameRequest = Static<typeof SaveSphereGuestItemRenameRequest>;

export const SaveSphereGuestItemWriteResponse = Type.Object({ item: SaveSphereGuestItem }, closed);
export type SaveSphereGuestItemWriteResponse = Static<typeof SaveSphereGuestItemWriteResponse>;

export const SaveSphereGuestNotebookNameRequest = Type.Object({ name: Type.String({ minLength: 1, maxLength: 120 }) }, closed);
export type SaveSphereGuestNotebookNameRequest = Static<typeof SaveSphereGuestNotebookNameRequest>;

export const SaveSphereGuestNotebookWriteResponse = Type.Object({ notebook: SaveSphereGuestNotebook }, closed);
export type SaveSphereGuestNotebookWriteResponse = Static<typeof SaveSphereGuestNotebookWriteResponse>;

export const SaveSphereGuestMoveRequest = Type.Object({ fromNotebookId: Id, toNotebookId: Id }, closed);
export type SaveSphereGuestMoveRequest = Static<typeof SaveSphereGuestMoveRequest>;

export const SaveSphereGuestTagRequest = Type.Object({ name: Type.String({ minLength: 1, maxLength: 64 }) }, closed);
export type SaveSphereGuestTagRequest = Static<typeof SaveSphereGuestTagRequest>;

export const SaveSphereGuestTagsResponse = Type.Object({ tags: Type.Array(Type.String({ maxLength: 64 })) }, closed);
export type SaveSphereGuestTagsResponse = Static<typeof SaveSphereGuestTagsResponse>;

const EditableScalar = Type.Union([
  Type.String({ maxLength: SAVESPHERE_STRUCTURE_LIMITS.propertyTextMaxLength }), Type.Number(), Type.Boolean(),
  Type.Array(Type.String({ maxLength: 120 }), { maxItems: SAVESPHERE_STRUCTURE_LIMITS.relationsPerPropertyMax }), Type.Null(),
]);

/** One stored property of an item as its editor sees it. `revision` 0: no value. A select is its option name, a multi-select the names; a relation is in `related`. */
export const SaveSphereGuestEditableProperty = Type.Object({
  propertyId: Type.String({ minLength: 1, maxLength: 64 }),
  name: Type.String({ maxLength: 120 }),
  kind: Type.Unsafe<(typeof SAVESPHERE_PROPERTY_KINDS)[number]>(Type.String({ enum: [...SAVESPHERE_PROPERTY_KINDS] })),
  value: EditableScalar,
  related: Type.Optional(Type.Array(SaveSphereGuestItemRef)),
  /** For a select or multi-select: the option names in use on items this guest can read (Milestone 1071), never the property's option list. */
  options: Type.Optional(Type.Array(Type.String({ maxLength: 120 }))),
  revision: Type.Integer({ minimum: 0 }),
}, closed);
export type SaveSphereGuestEditableProperty = Static<typeof SaveSphereGuestEditableProperty>;

export const SaveSphereGuestEditablePropertiesResponse = Type.Object({ properties: Type.Array(SaveSphereGuestEditableProperty) }, closed);
export type SaveSphereGuestEditablePropertiesResponse = Static<typeof SaveSphereGuestEditablePropertiesResponse>;

/** `value` null clears. A relation is item IDs the guest can read; targets they cannot read stay as they are. */
export const SaveSphereGuestPropertyUpdateRequest = Type.Object({
  propertyId: Type.String({ minLength: 1, maxLength: 64 }),
  value: EditableScalar,
  basedOnRevision: Type.Integer({ minimum: 0 }),
}, closed);
export type SaveSphereGuestPropertyUpdateRequest = Static<typeof SaveSphereGuestPropertyUpdateRequest>;

export const SaveSphereGuestPropertyResponse = Type.Object({ property: SaveSphereGuestEditableProperty }, closed);
export type SaveSphereGuestPropertyResponse = Static<typeof SaveSphereGuestPropertyResponse>;

export const SaveSphereGuestAttachRequest = Type.Object({ uploadId: Type.String({ minLength: 1, maxLength: 64 }) }, closed);
export type SaveSphereGuestAttachRequest = Static<typeof SaveSphereGuestAttachRequest>;

export const SaveSphereGuestAttachResponse = Type.Object({ attachment: SaveSphereGuestAttachment }, closed);
export type SaveSphereGuestAttachResponse = Static<typeof SaveSphereGuestAttachResponse>;

export const SaveSphereGuestTrashQuery = Type.Object(
  { cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })), limit: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,2}$' })) },
  closed,
);
export type SaveSphereGuestTrashQuery = Static<typeof SaveSphereGuestTrashQuery>;

/** The statuses a guest sets directly; `done` is only reached by completing, so the completion log and recurrence apply. */
export const SAVESPHERE_GUEST_TASK_SETTABLE_STATUSES = ['todo', 'doing', 'cancelled'] as const;

/** Only what is named changes; `due` and `priority` null clear. */
export const SaveSphereGuestTaskUpdateRequest = Type.Object({
  status: Type.Optional(Type.Unsafe<(typeof SAVESPHERE_GUEST_TASK_SETTABLE_STATUSES)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_TASK_SETTABLE_STATUSES] }))),
  due: Type.Optional(Type.Union([Type.String({ maxLength: 40 }), Type.Null()])),
  priority: Type.Optional(Type.Union([Type.Unsafe<(typeof SAVESPHERE_GUEST_TASK_PRIORITIES)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_TASK_PRIORITIES] })), Type.Null()])),
}, { ...closed, minProperties: 1 });
export type SaveSphereGuestTaskUpdateRequest = Static<typeof SaveSphereGuestTaskUpdateRequest>;

/** The task's fields after the change. The item itself may have left a query share with it. */
export const SaveSphereGuestTaskWriteResponse = Type.Object({ task: SaveSphereGuestTask }, closed);
export type SaveSphereGuestTaskWriteResponse = Static<typeof SaveSphereGuestTaskWriteResponse>;

/** `POST .../attachments/:attachmentId/annotation-layer` (Milestone 1071): the layer's `doc_id` for the guest document socket. */
export const SaveSphereGuestAnnotationLayerResponse = Type.Object({ docId: Type.String({ minLength: 1, maxLength: 160 }) }, closed);
export type SaveSphereGuestAnnotationLayerResponse = Static<typeof SaveSphereGuestAnnotationLayerResponse>;
