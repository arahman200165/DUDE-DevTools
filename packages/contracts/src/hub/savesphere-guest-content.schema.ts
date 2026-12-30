import Type, { type Static } from 'typebox';
import { SaveSphereGuestItem } from './savesphere-guest-view.schema.js';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SaveSphereHighlightRange, SAVESPHERE_SEARCH_DEFAULT_LIMIT, SAVESPHERE_SEARCH_MAX_LIMIT, SAVESPHERE_SEARCH_QUERY_MAX } from './savesphere-search.schema.js';

/**
 * Sharing, the GUEST side: content (32-SS6, Milestone 1058, PD-270, PD-272, PD-273). All GET with the guest cookie, all `no-store`, all closed shapes. A missing capability answers like a missing item (404).
 * - `/guest/search`                                  items the guest may SEARCH whose guest-visible text matches, newest change first. No score, no count, no total; the cursor is the last result's place.
 * - `/guest/items/:itemId/attachments`               (read) the item's live files; `annotationDocId` names a PDF's annotation layer for `/guest/items/:itemId/document?docId=`.
 * - `/guest/items/:itemId/attachments/:attachmentId` the bytes, one `Range`, never by hash. Read is enough to VIEW an image, PDF, audio or video inline; attachment disposition and every other type need `download`.
 * - `/guest/items/:itemId/export`                    (download) a `.tar.gz` of one item.
 * - `/guest/shares/:shareId/export`                  (download) the same for every downloadable item of a share.
 * - `/guest/items/:itemId/history`                   (history) the saved versions of a note body, content deleted before sharing included.
 * - `/guest/items/:itemId/history/:versionId`        (history) one version, prepared like the live document. Stored history is never changed.
 */
const closed = { additionalProperties: false } as const;
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const Cursor = Type.String({ minLength: 1, maxLength: 512 });
const PageSize = Type.String({ pattern: '^[1-9][0-9]{0,2}$' });

export const SAVESPHERE_GUEST_SEARCH_LIMITS = { default: SAVESPHERE_SEARCH_DEFAULT_LIMIT, max: SAVESPHERE_SEARCH_MAX_LIMIT, query: SAVESPHERE_SEARCH_QUERY_MAX } as const;
export const SAVESPHERE_GUEST_HISTORY_LIMITS = { default: 50, max: 100 } as const;
/** The most items one share export holds; a larger share is refused (export its notebooks or items instead). */
export const SAVESPHERE_GUEST_EXPORT_MAX_ITEMS = 5000;

export const SaveSphereGuestSearchQuery = Type.Object(
  { q: Type.String({ minLength: 1, maxLength: SAVESPHERE_SEARCH_QUERY_MAX }), shareId: Type.Optional(Id), cursor: Type.Optional(Cursor), limit: Type.Optional(PageSize) },
  closed,
);
export type SaveSphereGuestSearchQuery = Static<typeof SaveSphereGuestSearchQuery>;

export const SaveSphereGuestSearchSnippet = Type.Object({
  /** The block, element, property or derived passage the text is in. */
  blockId: Type.String({ maxLength: 160 }),
  kind: Type.String({ maxLength: 32 }),
  /** Plain text; `ranges` are `[start, end)` offsets into it. */
  text: Type.String(),
  ranges: Type.Array(SaveSphereHighlightRange),
  attachmentId: Type.Optional(Id),
}, closed);
export type SaveSphereGuestSearchSnippet = Static<typeof SaveSphereGuestSearchSnippet>;

export const SaveSphereGuestSearchHit = Type.Object({
  item: SaveSphereGuestItem,
  titleRanges: Type.Array(SaveSphereHighlightRange),
  snippet: Type.Union([SaveSphereGuestSearchSnippet, Type.Null()]),
}, closed);
export type SaveSphereGuestSearchHit = Static<typeof SaveSphereGuestSearchHit>;

export const SaveSphereGuestSearchResponse = Type.Object({
  results: Type.Array(SaveSphereGuestSearchHit, { maxItems: SAVESPHERE_SEARCH_MAX_LIMIT }),
  nextCursor: Type.Union([Cursor, Type.Null()]),
}, closed);
export type SaveSphereGuestSearchResponse = Static<typeof SaveSphereGuestSearchResponse>;

export const SaveSphereGuestAttachment = Type.Object({
  id: Id,
  name: Type.String({ minLength: 1, maxLength: 255 }),
  mediaType: Type.String({ minLength: 3, maxLength: 127 }),
  size: Type.Integer({ minimum: 0 }),
  role: Type.Unsafe<'original' | 'attachment'>(Type.String({ enum: ['original', 'attachment'] })),
  createdAt: Instant,
  /** Told for a viewable image only: a note or canvas names its images by nothing else. */
  sha256: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
  /** The PDF's annotation layer, or null when it has none. */
  annotationDocId: Type.Union([Type.String({ minLength: 1, maxLength: 160 }), Type.Null()]),
}, closed);
export type SaveSphereGuestAttachment = Static<typeof SaveSphereGuestAttachment>;

export const SaveSphereGuestAttachmentsResponse = Type.Object({ attachments: Type.Array(SaveSphereGuestAttachment) }, closed);
export type SaveSphereGuestAttachmentsResponse = Static<typeof SaveSphereGuestAttachmentsResponse>;

export const SaveSphereGuestAttachmentParams = Type.Object({ itemId: Id, attachmentId: Id }, closed);
export type SaveSphereGuestAttachmentParams = Static<typeof SaveSphereGuestAttachmentParams>;

export const SaveSphereGuestHistoryQuery = Type.Object({ cursor: Type.Optional(Cursor), limit: Type.Optional(PageSize) }, closed);
export type SaveSphereGuestHistoryQuery = Static<typeof SaveSphereGuestHistoryQuery>;

/** A saved version: its id and when. Names the owner gave versions, sizes and numbers of the stored state are not told. */
export const SaveSphereGuestVersion = Type.Object({ versionId: Id, createdAt: Instant }, closed);
export type SaveSphereGuestVersion = Static<typeof SaveSphereGuestVersion>;

export const SaveSphereGuestHistoryResponse = Type.Object({
  versions: Type.Array(SaveSphereGuestVersion, { maxItems: SAVESPHERE_GUEST_HISTORY_LIMITS.max }),
  nextCursor: Type.Union([Cursor, Type.Null()]),
}, closed);
export type SaveSphereGuestHistoryResponse = Static<typeof SaveSphereGuestHistoryResponse>;

export const SaveSphereGuestVersionParams = Type.Object({ itemId: Id, versionId: Id }, closed);
export type SaveSphereGuestVersionParams = Static<typeof SaveSphereGuestVersionParams>;

export const SaveSphereGuestVersionResponse = Type.Object({
  versionId: Id,
  createdAt: Instant,
  /** A Yjs update that rebuilds the version, base64. Read only: it is never to be applied to the live document. */
  stateBase64: Type.String(),
}, closed);
export type SaveSphereGuestVersionResponse = Static<typeof SaveSphereGuestVersionResponse>;

export const HUB_GUEST_CONTENT_PATHS = {
  search: '/api/v1/guest/search',
  attachments: '/api/v1/guest/items/:itemId/attachments',
  attachment: '/api/v1/guest/items/:itemId/attachments/:attachmentId',
  itemExport: '/api/v1/guest/items/:itemId/export',
  shareExport: '/api/v1/guest/shares/:shareId/export',
  history: '/api/v1/guest/items/:itemId/history',
  version: '/api/v1/guest/items/:itemId/history/:versionId',
} as const;
const item = (itemId: string): string => `/api/v1/guest/items/${encodeURIComponent(itemId)}`;
export const guestAttachmentsPath = (itemId: string): string => `${item(itemId)}/attachments`;
export const guestAttachmentPath = (itemId: string, attachmentId: string): string => `${item(itemId)}/attachments/${encodeURIComponent(attachmentId)}`;
export const guestItemExportPath = (itemId: string): string => `${item(itemId)}/export`;
export const guestShareExportPath = (shareId: string): string => `/api/v1/guest/shares/${encodeURIComponent(shareId)}/export`;
export const guestHistoryPath = (itemId: string): string => `${item(itemId)}/history`;
export const guestVersionPath = (itemId: string, versionId: string): string => `${item(itemId)}/history/${encodeURIComponent(versionId)}`;
