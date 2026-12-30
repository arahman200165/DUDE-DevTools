/**
 * The public link's paths (32-SS6, Milestones 1061 and 1065), with no TypeBox import: the public page's bundle takes this module alone (and only TYPES from `public-link.schema.ts`, which re-exports it
 * and describes each route).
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

/** The public page (Milestone 1065): a link is `<origin>/s/#<token>`. */
export const HUB_PUBLIC_LINK_PAGE = '/s/';
