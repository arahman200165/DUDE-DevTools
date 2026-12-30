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

/** Guest writes (Milestone 1069); their doc comments are in `savesphere-guest-write.schema.ts`. */
export const HUB_GUEST_WRITE_PATHS = {
  items: '/api/v1/guest/notebooks/:notebookId/items',
  notebooks: '/api/v1/guest/notebooks/:notebookId/notebooks',
  notebook: '/api/v1/guest/notebooks/:notebookId',
  item: '/api/v1/guest/items/:itemId',
  itemTrash: '/api/v1/guest/items/:itemId/trash',
  itemRestore: '/api/v1/guest/items/:itemId/restore',
  shareTrash: '/api/v1/guest/shares/:shareId/trash',
  move: '/api/v1/guest/items/:itemId/move',
  tags: '/api/v1/guest/items/:itemId/tags',
  tagRemove: '/api/v1/guest/items/:itemId/tags/remove',
  properties: '/api/v1/guest/items/:itemId/properties',
  attachments: '/api/v1/guest/items/:itemId/attachments',
  task: '/api/v1/guest/items/:itemId/task',
  taskComplete: '/api/v1/guest/items/:itemId/task/complete',
  annotationLayer: '/api/v1/guest/items/:itemId/attachments/:attachmentId/annotation-layer',
} as const;
export const guestItemTaskPath = (itemId: string): string => `${guestItemPath(itemId)}/task`;
export const guestItemTaskCompletePath = (itemId: string): string => `${guestItemTaskPath(itemId)}/complete`;
export const guestNotebookPath = (notebookId: string): string => `/api/v1/guest/notebooks/${encodeURIComponent(notebookId)}`;
export const guestNotebookItemsPath = (notebookId: string): string => `${guestNotebookPath(notebookId)}/items`;
export const guestNestedNotebooksPath = (notebookId: string): string => `${guestNotebookPath(notebookId)}/notebooks`;
export const guestItemTrashPath = (itemId: string): string => `${guestItemPath(itemId)}/trash`;
export const guestItemRestorePath = (itemId: string): string => `${guestItemPath(itemId)}/restore`;
export const guestShareTrashPath = (shareId: string): string => `${guestSharePath(shareId)}/trash`;
export const guestItemMovePath = (itemId: string): string => `${guestItemPath(itemId)}/move`;
export const guestItemTagsPath = (itemId: string): string => `${guestItemPath(itemId)}/tags`;
export const guestItemTagRemovePath = (itemId: string): string => `${guestItemPath(itemId)}/tags/remove`;
export const guestItemPropertiesPath = (itemId: string): string => `${guestItemPath(itemId)}/properties`;
/** Gets or registers the annotation layer of a PDF of an item the guest may edit (Milestone 1071); the guest document socket opens only layers that exist. */
export const guestAnnotationLayerPath = (itemId: string, attachmentId: string): string => `${guestItemPath(itemId)}/attachments/${encodeURIComponent(attachmentId)}/annotation-layer`;

/** The guest's resumable uploads (Milestone 1069): the five routes of `uploads.schema.ts` under the guest surface. */
export const HUB_GUEST_UPLOADS_PATH = '/api/v1/guest/uploads';
export const guestUploadPath = (uploadId: string): string => `${HUB_GUEST_UPLOADS_PATH}/${encodeURIComponent(uploadId)}`;
export const guestUploadChunkPath = (uploadId: string, index: number): string => `${guestUploadPath(uploadId)}/chunks/${index}`;
export const guestUploadCompletePath = (uploadId: string): string => `${guestUploadPath(uploadId)}/complete`;

/**
 * The guest document socket (Milestone 1068, PD-274): the second credential family's own path for the SaveSphere document protocol of `savesphere-doc.schema.ts` (same hello, open, close and heartbeat frames,
 * same `[channel][kind][y-protocols]` binary frames). The guest session cookie with a matching Origin is the only credential: an owner cookie or bearer, a device or ingest token open nothing here, and a guest
 * cookie opens nothing on the owner's socket.
 */
export const HUB_GUEST_DOC_PATH = '/api/v1/guest/doc';
/** A presence socket (Milestone 1072, PD-275): the same path, credential and limits, which opens no document and only says what is open and hears who else is there. Counted apart from document sockets. */
export const HUB_GUEST_PRESENCE_PATH = `${HUB_GUEST_DOC_PATH}?presence=1`;
/** The close code of a refused write; the close reason is one of `HUB_GUEST_DOC_REFUSALS`. */
export const HUB_GUEST_DOC_CLOSE_REFUSED = 4022;
/** Why a guest's write was refused. Nothing was changed; a client must drop its unacknowledged edits and open again from the Hub's state. */
export const HUB_GUEST_DOC_REFUSALS = ['read-only', 'client-id', 'clock-gap', 'invalid-update', 'schema', 'card-data', 'link-title', 'reference', 'too-large', 'quota'] as const;
export type HubGuestDocRefusal = (typeof HUB_GUEST_DOC_REFUSALS)[number];
/** Why access ended (close code 4003, `REALTIME_CLOSE_CODES.revoked`): the session ended, sharing was paused or switched off, the item is no longer reachable, or what the guest may do with it changed. */
export const HUB_GUEST_DOC_ENDINGS = ['session-ended', 'sharing-off', 'access-ended', 'access-changed'] as const;
export type HubGuestDocEnding = (typeof HUB_GUEST_DOC_ENDINGS)[number];
/** Per guest, over all their sockets: open sockets, then frames and inbound bytes per window (close code 4029). */
export const HUB_GUEST_DOC_MAX_CONNECTIONS = 4;
export const HUB_GUEST_DOC_RATE_LIMIT_FRAMES = 600;
export const HUB_GUEST_DOC_RATE_LIMIT_BYTES = 4 * 1024 * 1024;
export const HUB_GUEST_DOC_RATE_LIMIT_WINDOW_MS = 10_000;
/** Per guest and window too: text characters added (one full update always fits) and the Hub's own time spent reading documents for them (close code 4029). */
export const HUB_GUEST_DOC_RATE_LIMIT_CHARS = 256 * 1024;
export const HUB_GUEST_DOC_RATE_LIMIT_WORK_MS = 3_000;
/** What one guest may ever store in documents, per UTC day and in all (a refused write, `quota`): update bytes, and the text characters in them. */
export const HUB_GUEST_DOC_QUOTA = { dayBytes: 8 * 1024 * 1024, totalBytes: 64 * 1024 * 1024, dayChars: 1024 * 1024, totalChars: 4 * 1024 * 1024 } as const;

/** Guest comments (Milestone 1073); their doc comments are in `savesphere-comments.schema.ts`. */
export const HUB_GUEST_COMMENT_PATHS = {
  threads: '/api/v1/guest/items/:itemId/comment-threads',
  replies: '/api/v1/guest/items/:itemId/comment-threads/:threadId/replies',
  resolve: '/api/v1/guest/items/:itemId/comment-threads/:threadId/resolve',
  reopen: '/api/v1/guest/items/:itemId/comment-threads/:threadId/reopen',
  comment: '/api/v1/guest/items/:itemId/comments/:commentId',
} as const;
export const guestCommentThreadsPath = (itemId: string): string => `${guestItemPath(itemId)}/comment-threads`;
export const guestCommentRepliesPath = (itemId: string, threadId: string): string => `${guestCommentThreadsPath(itemId)}/${encodeURIComponent(threadId)}/replies`;
export const guestCommentResolvePath = (itemId: string, threadId: string): string => `${guestCommentThreadsPath(itemId)}/${encodeURIComponent(threadId)}/resolve`;
export const guestCommentReopenPath = (itemId: string, threadId: string): string => `${guestCommentThreadsPath(itemId)}/${encodeURIComponent(threadId)}/reopen`;
export const guestCommentPath = (itemId: string, commentId: string): string => `${guestItemPath(itemId)}/comments/${encodeURIComponent(commentId)}`;
