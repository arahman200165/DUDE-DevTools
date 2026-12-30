import Type, { type Static } from 'typebox';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SAVESPHERE_SHARE_TARGET_KINDS, SAVESPHERE_SHARING_LIMITS, SaveSphereShareCapabilities } from './savesphere-sharing.schema.js';
import { SAVESPHERE_PROPERTY_DEF_KINDS } from './savesphere-structure.schema.js';
import type { SaveSpherePropertyDefKind } from './savesphere-structure.schema.js';

/**
 * Sharing, the GUEST side (32-SS6, Milestone 1054; PD-270): what a signed-in guest may be told about themselves and their shares. These shapes are a list of ALLOWED fields, closed to anything else, and are
 * never built by trimming an owner DTO. Deliberately absent: other guests, included or target IDs, the AI policy, revisions, owner data and every credential.
 *
 * The read model of items and notebooks (Milestones 1056 and 1057) has no document content, attachments or derived text. One item carries its property values and its links; whatever they name that the
 * guest was not given is a `{ private: true }` placeholder (shown as "Private item") with no title and no id, and a computed value that reads such a thing is private. A shared saved search, view or
 * task list is told by its name alone: never its text, filters, sorts, groups, columns or count. Routes, all GET with the guest cookie:
 * - `/guest/shares`                  "Shared with me".
 * - `/guest/shares/:shareId`         one share and the notebooks under it. A notebook's `parentId` never points above the shared root (the root's is null).
 * - `/guest/shares/:shareId/items`   the items the share reaches, newest change first, paged; `notebookId` narrows to the items filed directly in one of the share's notebooks.
 * - `/guest/items/:itemId`           one item with its tags, the shared notebooks it is filed in, what this guest may do with it, its property values, its links and its backlinks.
 * - `/guest/items/:itemId/document`  the state of the item's document (Milestone 1058, PD-274): its note body or canvas, or with `docId` one PDF annotation layer. A link in it names an item ID and never a title;
 *                                    a guest host shows "Private item" for one it may not read. 409 while the document waits for an update that has not arrived.
 * Anything the guest cannot reach answers the same 404 as something that does not exist.
 */
const closed = { additionalProperties: false } as const;

export const SaveSphereGuestSelf = Type.Object({
  displayName: Type.String({ maxLength: SAVESPHERE_SHARING_LIMITS.guestDisplayNameMaxLength }),
  email: Type.String({ maxLength: SAVESPHERE_SHARING_LIMITS.guestEmailMaxLength }),
}, closed);
export type SaveSphereGuestSelf = Static<typeof SaveSphereGuestSelf>;

/** One row of "Shared with me". */
export const SaveSphereGuestShare = Type.Object({
  shareId: Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 }),
  kind: Type.Unsafe<(typeof SAVESPHERE_SHARE_TARGET_KINDS)[number]>(Type.String({ enum: [...SAVESPHERE_SHARE_TARGET_KINDS] })),
  /** The name of the shared thing. */
  title: Type.String({ maxLength: 300 }),
  capabilities: SaveSphereShareCapabilities,
  expiresAt: Type.Union([Type.String({ minLength: 1, maxLength: 40 }), Type.Null()]),
}, closed);
export type SaveSphereGuestShare = Static<typeof SaveSphereGuestShare>;

export const SaveSphereGuestSharesResponse = Type.Object({ shares: Type.Array(SaveSphereGuestShare, { maxItems: SAVESPHERE_SHARING_LIMITS.shares }) }, closed);
export type SaveSphereGuestSharesResponse = Static<typeof SaveSphereGuestSharesResponse>;

export { guestItemDocumentPath, guestItemPath, guestShareItemsPath, guestSharePath, HUB_GUEST_VIEW_PATHS } from './guest-paths.js';

/** The item types a share can reach: never journal entries, flashcards or the vault's types (PD-271). */
export const SAVESPHERE_GUEST_ITEM_TYPES = ['note', 'file', 'bookmark', 'canvas', 'task', 'person', 'event'] as const;
export const SAVESPHERE_GUEST_PAGE_LIMITS = { default: 50, max: 100 } as const;

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const Cursor = Type.String({ minLength: 1, maxLength: 512 });

export const SaveSphereGuestShareParams = Type.Object({ shareId: Id }, closed);
export type SaveSphereGuestShareParams = Static<typeof SaveSphereGuestShareParams>;
export const SaveSphereGuestItemParams = Type.Object({ itemId: Id }, closed);
export type SaveSphereGuestItemParams = Static<typeof SaveSphereGuestItemParams>;
export const SaveSphereGuestItemsQuery = Type.Object(
  { notebookId: Type.Optional(Id), cursor: Type.Optional(Cursor), limit: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,2}$' })) },
  closed,
);
export type SaveSphereGuestItemsQuery = Static<typeof SaveSphereGuestItemsQuery>;

export const SaveSphereGuestNotebook = Type.Object({
  id: Id,
  name: Type.String({ maxLength: 120 }),
  /** Null for the shared notebook itself. */
  parentId: Type.Union([Id, Type.Null()]),
}, closed);
export type SaveSphereGuestNotebook = Static<typeof SaveSphereGuestNotebook>;

export const SaveSphereGuestShareResponse = Type.Object({ share: SaveSphereGuestShare, notebooks: Type.Array(SaveSphereGuestNotebook) }, closed);
export type SaveSphereGuestShareResponse = Static<typeof SaveSphereGuestShareResponse>;

export const SAVESPHERE_GUEST_TASK_STATUSES = ['todo', 'doing', 'done', 'cancelled'] as const;
export const SAVESPHERE_GUEST_TASK_PRIORITIES = ['low', 'medium', 'high'] as const;

/** A task's work fields (Milestone 1070), the same values its properties tell. A task with no stored status reads as `todo`. */
export const SaveSphereGuestTask = Type.Object({
  status: Type.Unsafe<(typeof SAVESPHERE_GUEST_TASK_STATUSES)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_TASK_STATUSES] })),
  /** A date (`YYYY-MM-DD`) or a UTC instant. */
  due: Type.Union([Type.String({ maxLength: 40 }), Type.Null()]),
  priority: Type.Union([Type.Unsafe<(typeof SAVESPHERE_GUEST_TASK_PRIORITIES)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_TASK_PRIORITIES] })), Type.Null()]),
}, closed);
export type SaveSphereGuestTask = Static<typeof SaveSphereGuestTask>;

const itemFields = {
  id: Id,
  type: Type.Unsafe<(typeof SAVESPHERE_GUEST_ITEM_TYPES)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_ITEM_TYPES] })),
  title: Type.String({ maxLength: 300 }),
  createdAt: Instant,
  updatedAt: Instant,
  /** What this guest may do with this item: the union over every share that reaches it (reading is implicit). */
  capabilities: SaveSphereShareCapabilities,
  /** Present for a task only. */
  task: Type.Optional(SaveSphereGuestTask),
};

export const SaveSphereGuestItem = Type.Object(itemFields, closed);
export type SaveSphereGuestItem = Static<typeof SaveSphereGuestItem>;

export const SaveSphereGuestItemsResponse = Type.Object({
  items: Type.Array(SaveSphereGuestItem, { maxItems: SAVESPHERE_GUEST_PAGE_LIMITS.max }),
  nextCursor: Type.Union([Cursor, Type.Null()]),
}, closed);
export type SaveSphereGuestItemsResponse = Static<typeof SaveSphereGuestItemsResponse>;

export const SAVESPHERE_GUEST_LINK_LIMITS = { links: 500, backlinks: 100 } as const;
export const SAVESPHERE_GUEST_LINK_KINDS = ['wikilink', 'related', 'source'] as const;
export const SAVESPHERE_GUEST_BACKLINK_KINDS = ['wikilink', 'related', 'source', 'property'] as const;

/** An item a shared item points at: named only when the guest can read it. */
export const SaveSphereGuestItemRef = Type.Union([
  Type.Object({ itemId: Id, title: Type.String({ maxLength: 300 }) }, closed),
  Type.Object({ private: Type.Literal(true) }, closed),
]);
export type SaveSphereGuestItemRef = Static<typeof SaveSphereGuestItemRef>;

const Scalar = Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]);

/** One property of an item that has a value. Only the chosen options of a select are named, never the option list; no definition settings are told. */
export const SaveSphereGuestProperty = Type.Object({
  propertyId: Type.String({ minLength: 1, maxLength: 64 }),
  name: Type.String({ maxLength: 120 }),
  kind: Type.Unsafe<SaveSpherePropertyDefKind>(Type.String({ enum: [...SAVESPHERE_PROPERTY_DEF_KINDS] })),
  /** A computed value that reads something the guest was not given (or whose inputs cannot be determined): `value` is null. */
  private: Type.Boolean(),
  /** Null when private, and for a relation (see `related`). A select is its option's name. */
  value: Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Array(Scalar), Type.Null()]),
  /** A relation's targets, in the stored order. */
  related: Type.Optional(Type.Array(SaveSphereGuestItemRef)),
}, closed);
export type SaveSphereGuestProperty = Static<typeof SaveSphereGuestProperty>;

/** A link this item makes. */
export const SaveSphereGuestLink = Type.Object({
  kind: Type.Unsafe<(typeof SAVESPHERE_GUEST_LINK_KINDS)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_LINK_KINDS] })),
  target: SaveSphereGuestItemRef,
}, closed);
export type SaveSphereGuestLink = Static<typeof SaveSphereGuestLink>;

/** A link to this item from an item the guest can read. Others are not listed or counted. */
export const SaveSphereGuestBacklink = Type.Object({
  kind: Type.Unsafe<(typeof SAVESPHERE_GUEST_BACKLINK_KINDS)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_BACKLINK_KINDS] })),
  itemId: Id,
  title: Type.String({ maxLength: 300 }),
}, closed);
export type SaveSphereGuestBacklink = Static<typeof SaveSphereGuestBacklink>;

/** A bookmark's address and what its page said about itself. No captured snapshot, icon, image, final address or fetch state. */
export const SaveSphereGuestBookmark = Type.Object({
  url: Type.String({ maxLength: 8192 }),
  siteName: Type.Union([Type.String({ maxLength: 300 }), Type.Null()]),
  description: Type.Union([Type.String({ maxLength: 4000 }), Type.Null()]),
}, closed);
export type SaveSphereGuestBookmark = Static<typeof SaveSphereGuestBookmark>;

export const SaveSphereGuestItemDetail = Type.Object({
  ...itemFields,
  /** Present for a bookmark only. */
  bookmark: Type.Optional(SaveSphereGuestBookmark),
  tags: Type.Array(Type.String({ maxLength: 64 })),
  /** Only notebooks inside a shared notebook that reaches this item. */
  notebooks: Type.Array(Type.Object({ id: Id, name: Type.String({ maxLength: 120 }) }, closed)),
  properties: Type.Array(SaveSphereGuestProperty),
  links: Type.Array(SaveSphereGuestLink, { maxItems: SAVESPHERE_GUEST_LINK_LIMITS.links }),
  backlinks: Type.Array(SaveSphereGuestBacklink, { maxItems: SAVESPHERE_GUEST_LINK_LIMITS.backlinks }),
}, closed);
export type SaveSphereGuestItemDetail = Static<typeof SaveSphereGuestItemDetail>;

export const SaveSphereGuestItemResponse = Type.Object({ item: SaveSphereGuestItemDetail }, closed);
export type SaveSphereGuestItemResponse = Static<typeof SaveSphereGuestItemResponse>;

export const SaveSphereGuestDocumentQuery = Type.Object({ docId: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })) }, closed);
export type SaveSphereGuestDocumentQuery = Static<typeof SaveSphereGuestDocumentQuery>;

export const SaveSphereGuestDocumentResponse = Type.Object({
  docId: Type.String({ minLength: 1, maxLength: 160 }),
  kind: Type.Unsafe<'note-body' | 'canvas' | 'pdf-annotations'>(Type.String({ enum: ['note-body', 'canvas', 'pdf-annotations'] })),
  /** A Yjs update that rebuilds the document as it is now, base64. */
  stateBase64: Type.String(),
}, closed);
export type SaveSphereGuestDocumentResponse = Static<typeof SaveSphereGuestDocumentResponse>;
