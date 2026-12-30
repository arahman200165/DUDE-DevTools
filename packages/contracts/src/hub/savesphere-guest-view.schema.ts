import Type, { type Static } from 'typebox';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SAVESPHERE_SHARE_TARGET_KINDS, SAVESPHERE_SHARING_LIMITS, SaveSphereShareCapabilities } from './savesphere-sharing.schema.js';

/**
 * Sharing, the GUEST side (32-SS6, Milestone 1054; PD-270): what a signed-in guest may be told about themselves and their shares. These shapes are a list of ALLOWED fields, closed to anything else, and are
 * never built by trimming an owner DTO. Deliberately absent: other guests, included or target IDs, the AI policy, revisions, owner data and every credential.
 *
 * The read model of items and notebooks (Milestone 1056) is metadata only: no document content, links, properties, attachments or derived text. Routes, all GET with the guest cookie:
 * - `/guest/shares`                  "Shared with me".
 * - `/guest/shares/:shareId`         one share and the notebooks under it. A notebook's `parentId` never points above the shared root (the root's is null).
 * - `/guest/shares/:shareId/items`   the items the share reaches, newest change first, paged; `notebookId` narrows to the items filed directly in one of the share's notebooks.
 * - `/guest/items/:itemId`           one item with its tags, the shared notebooks it is filed in and what this guest may do with it.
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

export const HUB_GUEST_VIEW_PATHS = {
  shares: '/api/v1/guest/shares',
  share: '/api/v1/guest/shares/:shareId',
  shareItems: '/api/v1/guest/shares/:shareId/items',
  item: '/api/v1/guest/items/:itemId',
} as const;
export const guestSharePath = (shareId: string): string => `/api/v1/guest/shares/${encodeURIComponent(shareId)}`;
export const guestShareItemsPath = (shareId: string): string => `${guestSharePath(shareId)}/items`;
export const guestItemPath = (itemId: string): string => `/api/v1/guest/items/${encodeURIComponent(itemId)}`;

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

const itemFields = {
  id: Id,
  type: Type.Unsafe<(typeof SAVESPHERE_GUEST_ITEM_TYPES)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_ITEM_TYPES] })),
  title: Type.String({ maxLength: 300 }),
  createdAt: Instant,
  updatedAt: Instant,
  /** What this guest may do with this item: the union over every share that reaches it (reading is implicit). */
  capabilities: SaveSphereShareCapabilities,
};

export const SaveSphereGuestItem = Type.Object(itemFields, closed);
export type SaveSphereGuestItem = Static<typeof SaveSphereGuestItem>;

export const SaveSphereGuestItemsResponse = Type.Object({
  items: Type.Array(SaveSphereGuestItem, { maxItems: SAVESPHERE_GUEST_PAGE_LIMITS.max }),
  nextCursor: Type.Union([Cursor, Type.Null()]),
}, closed);
export type SaveSphereGuestItemsResponse = Static<typeof SaveSphereGuestItemsResponse>;

export const SaveSphereGuestItemDetail = Type.Object({
  ...itemFields,
  tags: Type.Array(Type.String({ maxLength: 64 })),
  /** Only notebooks inside a shared notebook that reaches this item. */
  notebooks: Type.Array(Type.Object({ id: Id, name: Type.String({ maxLength: 120 }) }, closed)),
}, closed);
export type SaveSphereGuestItemDetail = Static<typeof SaveSphereGuestItemDetail>;

export const SaveSphereGuestItemResponse = Type.Object({ item: SaveSphereGuestItemDetail }, closed);
export type SaveSphereGuestItemResponse = Static<typeof SaveSphereGuestItemResponse>;
