/**
 * The guest surface's paths and page names (32-SS6, PD-269, PD-270, PD-278), with no TypeBox import: the guest app's bundle takes this module alone (and only TYPES from the schema files), so it carries
 * no schema library. `guest-auth.schema.ts` and `savesphere-guest-view.schema.ts` re-export them; their doc comments describe each route.
 */
export const HUB_GUEST_PATH_PREFIX = '/api/v1/guest/';
export const HUB_GUEST_PATHS = {
  inviteStart: '/api/v1/guest/invite/start',
  signInStart: '/api/v1/guest/sign-in/start',
  session: '/api/v1/guest/session',
  signOut: '/api/v1/guest/sign-out',
} as const;

/** The guest app's page: the only place the guest side of the callback ever redirects to. */
export const HUB_GUEST_APP_PAGE = '/shared';
/** An invite link is `<origin>/shared#invite=<token>` (Milestone 1059): in the fragment, so the token never reaches a request line. */
export const HUB_GUEST_INVITE_FRAGMENT = 'invite';
export const HUB_GUEST_SIGN_IN_QUERY = 'signIn';
export const HUB_GUEST_SIGN_IN_RESULTS = ['failed', 'unavailable', 'locked', 'retry'] as const;
export type HubGuestSignInResult = (typeof HUB_GUEST_SIGN_IN_RESULTS)[number];

export const HUB_GUEST_VIEW_PATHS = {
  shares: '/api/v1/guest/shares',
  share: '/api/v1/guest/shares/:shareId',
  shareItems: '/api/v1/guest/shares/:shareId/items',
  item: '/api/v1/guest/items/:itemId',
  document: '/api/v1/guest/items/:itemId/document',
} as const;
export const guestSharePath = (shareId: string): string => `/api/v1/guest/shares/${encodeURIComponent(shareId)}`;
export const guestShareItemsPath = (shareId: string): string => `${guestSharePath(shareId)}/items`;
export const guestItemPath = (itemId: string): string => `/api/v1/guest/items/${encodeURIComponent(itemId)}`;
export const guestItemDocumentPath = (itemId: string): string => `${guestItemPath(itemId)}/document`;

/** Content routes (Milestone 1058); their doc comments are in `savesphere-guest-content.schema.ts`. */
export const HUB_GUEST_CONTENT_PATHS = {
  search: '/api/v1/guest/search',
  attachments: '/api/v1/guest/items/:itemId/attachments',
  attachment: '/api/v1/guest/items/:itemId/attachments/:attachmentId',
  itemExport: '/api/v1/guest/items/:itemId/export',
  shareExport: '/api/v1/guest/shares/:shareId/export',
  history: '/api/v1/guest/items/:itemId/history',
  version: '/api/v1/guest/items/:itemId/history/:versionId',
} as const;
export const guestAttachmentsPath = (itemId: string): string => `${guestItemPath(itemId)}/attachments`;
export const guestAttachmentPath = (itemId: string, attachmentId: string): string => `${guestItemPath(itemId)}/attachments/${encodeURIComponent(attachmentId)}`;
export const guestItemExportPath = (itemId: string): string => `${guestItemPath(itemId)}/export`;
export const guestShareExportPath = (shareId: string): string => `/api/v1/guest/shares/${encodeURIComponent(shareId)}/export`;
export const guestHistoryPath = (itemId: string): string => `${guestItemPath(itemId)}/history`;
export const guestVersionPath = (itemId: string, versionId: string): string => `${guestItemPath(itemId)}/history/${encodeURIComponent(versionId)}`;
