import Type, { type Static } from 'typebox';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import {
  SAVESPHERE_GUEST_ITEM_TYPES, SAVESPHERE_GUEST_LINK_LIMITS, SAVESPHERE_GUEST_PAGE_LIMITS, SaveSphereGuestBacklink, SaveSphereGuestLink, SaveSphereGuestNotebook,
} from './savesphere-guest-view.schema.js';
import { SAVESPHERE_SHARE_TARGET_KINDS } from './savesphere-sharing.schema.js';

/**
 * Public links, the ANONYMOUS side (32-SS6, Milestone 1061; PD-270, PD-277, PD-281). A visitor has no account. Public routes are under `/api/v1/public/` and nowhere else.
 *
 * Credential types, route by route:
 * - `POST /public/open`                none (rate limited): exchanges a link's token, and its password when it has one, for a visit. The token travels in the BODY only, never in a path or query. A visit is
 *   the cookie `__Host-dude_visit_<linkId>` (one per link, 1 hour, not extended by use) and counts one view; opening again while it lives counts nothing.
 * - `GET  /public/links/:linkId/visit` that visit cookie: whether the visit still stands. Every later public read is under `/public/links/:linkId/` with the same cookie.
 *
 * The content a visit reads (Milestone 1062), all `GET`, read-only, `no-store`: `.../share`, `.../items`, `.../items/:itemId`, `.../items/:itemId/document` (the same prepared Yjs state a guest is given, without
 * any handwriting recognition), `.../items/:itemId/attachments` and `.../attachments/:attachmentId`. There is no search, export, history, comment, AI text, OCR, tag or property here. With the link's "remove
 * photo metadata" on, JPEG, PNG and WebP are served without it and other image types are not served; with "hide downloads" on, a file can only be viewed (image, audio, video, PDF).
 *
 * A link that is unknown, expired, revoked, out of views or whose target is gone answers one 404. While sharing is off or paused every route answers 403. Too many password attempts answer 423.
 */
export const HUB_PUBLIC_PATH_PREFIX = '/api/v1/public/';
export const HUB_PUBLIC_PATHS = {
  open: '/api/v1/public/open',
  visit: '/api/v1/public/links/:linkId/visit',
  share: '/api/v1/public/links/:linkId/share',
  items: '/api/v1/public/links/:linkId/items',
  item: '/api/v1/public/links/:linkId/items/:itemId',
  document: '/api/v1/public/links/:linkId/items/:itemId/document',
  attachments: '/api/v1/public/links/:linkId/items/:itemId/attachments',
  attachment: '/api/v1/public/links/:linkId/items/:itemId/attachments/:attachmentId',
} as const;
export const publicLinkVisitPath = (linkId: string): string => HUB_PUBLIC_PATHS.visit.replace(':linkId', encodeURIComponent(linkId));
const under = (linkId: string): string => `/api/v1/public/links/${encodeURIComponent(linkId)}`;
export const publicLinkSharePath = (linkId: string): string => `${under(linkId)}/share`;
export const publicLinkItemsPath = (linkId: string): string => `${under(linkId)}/items`;
export const publicLinkItemPath = (linkId: string, itemId: string): string => `${publicLinkItemsPath(linkId)}/${encodeURIComponent(itemId)}`;
export const publicLinkDocumentPath = (linkId: string, itemId: string): string => `${publicLinkItemPath(linkId, itemId)}/document`;
export const publicLinkAttachmentsPath = (linkId: string, itemId: string): string => `${publicLinkItemPath(linkId, itemId)}/attachments`;
export const publicLinkAttachmentPath = (linkId: string, itemId: string, attachmentId: string): string => `${publicLinkAttachmentsPath(linkId, itemId)}/${encodeURIComponent(attachmentId)}`;

/** The public page (it arrives with Milestone 1065): a link is `<origin>/s/#<token>`. */
export const HUB_PUBLIC_LINK_PAGE = '/s/';

const closed = { additionalProperties: false } as const;
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 });

export const PublicLinkOpenRequest = Type.Object({
  token: Type.String({ pattern: '^[A-Za-z0-9_-]{43}$' }),
  password: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
}, closed);
export type PublicLinkOpenRequest = Static<typeof PublicLinkOpenRequest>;

export const PublicLinkVisit = Type.Object({
  linkId: Id,
  /** When this visit ends. */
  expiresAt: Type.String({ minLength: 1, maxLength: 40 }),
  hideDownloads: Type.Boolean(),
}, closed);
export type PublicLinkVisit = Static<typeof PublicLinkVisit>;

export const PublicLinkOpenResponse = Type.Union([
  Type.Object({ status: Type.Literal('password-required') }, closed),
  Type.Object({ status: Type.Literal('open'), visit: PublicLinkVisit }, closed),
]);
export type PublicLinkOpenResponse = Static<typeof PublicLinkOpenResponse>;

export const PublicLinkVisitParams = Type.Object({ linkId: Id }, closed);

/** The link's target: its kind, its name and, for a notebook or task list, the notebooks it discloses. */
export const PublicLinkShareResponse = Type.Object({
  share: Type.Object({
    kind: Type.Unsafe<(typeof SAVESPHERE_SHARE_TARGET_KINDS)[number]>(Type.String({ enum: [...SAVESPHERE_SHARE_TARGET_KINDS] })),
    title: Type.String({ maxLength: 300 }),
  }, closed),
  notebooks: Type.Array(SaveSphereGuestNotebook),
}, closed);
export type PublicLinkShareResponse = Static<typeof PublicLinkShareResponse>;

const Instant = Type.String({ minLength: 1, maxLength: 40 });
const itemFields = {
  id: Id,
  type: Type.Unsafe<(typeof SAVESPHERE_GUEST_ITEM_TYPES)[number]>(Type.String({ enum: [...SAVESPHERE_GUEST_ITEM_TYPES] })),
  title: Type.String({ maxLength: 300 }),
  createdAt: Instant,
  updatedAt: Instant,
};
export const PublicLinkItem = Type.Object(itemFields, closed);
export type PublicLinkItem = Static<typeof PublicLinkItem>;

export const PublicLinkItemsResponse = Type.Object({
  items: Type.Array(PublicLinkItem, { maxItems: SAVESPHERE_GUEST_PAGE_LIMITS.max }),
  nextCursor: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
}, closed);
export type PublicLinkItemsResponse = Static<typeof PublicLinkItemsResponse>;

export const PublicLinkItemResponse = Type.Object({
  item: Type.Object({
    ...itemFields,
    notebooks: Type.Array(Type.Object({ id: Id, name: Type.String({ maxLength: 120 }) }, closed)),
    /** An item the link does not reach is `{ private: true }`. */
    links: Type.Array(SaveSphereGuestLink, { maxItems: SAVESPHERE_GUEST_LINK_LIMITS.links }),
    backlinks: Type.Array(SaveSphereGuestBacklink, { maxItems: SAVESPHERE_GUEST_LINK_LIMITS.backlinks }),
  }, closed),
}, closed);
export type PublicLinkItemResponse = Static<typeof PublicLinkItemResponse>;

export const PublicLinkAttachment = Type.Object({
  id: Id,
  name: Type.String({ minLength: 1, maxLength: 255 }),
  mediaType: Type.String({ minLength: 3, maxLength: 127 }),
  /** Not told for an image whose metadata is removed: what is served is shorter. */
  size: Type.Optional(Type.Integer({ minimum: 0 })),
  role: Type.Unsafe<'original' | 'attachment'>(Type.String({ enum: ['original', 'attachment'] })),
  createdAt: Instant,
  /** Told for a viewable image only: a note or canvas names its images by nothing else. It is the hash of the stored file, not of what is served. */
  sha256: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
  annotationDocId: Type.Union([Type.String({ minLength: 1, maxLength: 160 }), Type.Null()]),
  /** False for an image type this link does not serve. */
  available: Type.Boolean(),
}, closed);
export type PublicLinkAttachment = Static<typeof PublicLinkAttachment>;

export const PublicLinkAttachmentsResponse = Type.Object({ attachments: Type.Array(PublicLinkAttachment) }, closed);
export type PublicLinkAttachmentsResponse = Static<typeof PublicLinkAttachmentsResponse>;

export const PublicLinkItemParams = Type.Object({ linkId: Id, itemId: Id }, closed);
export const PublicLinkAttachmentParams = Type.Object({ linkId: Id, itemId: Id, attachmentId: Id }, closed);
