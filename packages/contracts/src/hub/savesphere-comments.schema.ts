import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * Comments (32-SS6, Milestone 1073, PD-276): threads and replies on an item, held as rows of their own and never part of a document. One shape for the owner and for a guest: it holds names the Hub set, never
 * an author ID or an email. A public link has no comment route.
 *
 * Routes, under `/api/v1/savesphere` (OWNER: cookie plus CSRF or bearer; a device or vault token is 403) and, the same five, under `/api/v1/guest` (the guest session cookie, plus CSRF and same Origin on a
 * write; reading needs the item to be readable, writing needs `comment`, and anything else is the same 404 as something that does not exist):
 * - GET and POST `/items/:itemId/comment-threads`                     the item's threads, oldest first; start one with its first comment.
 * - POST  `/items/:itemId/comment-threads/:threadId/replies`
 * - POST  `/items/:itemId/comment-threads/:threadId/resolve` and `/reopen`
 * - PATCH and DELETE `/items/:itemId/comments/:commentId`             an author changes or deletes their own; the owner deletes any. Deleting a thread's last comment deletes the thread.
 *
 * A text anchor is two Yjs relative positions; the Hub derives the quote. A thread whose target is gone is `orphaned` and keeps its quote. Sizes and coordinates are a structural copy of
 * `packages/savesphere/src/sharing/anchors.ts`, pinned by `savesphere/sharing/sharing-contract-parity.spec.ts`.
 */
export const SAVESPHERE_COMMENT_LIMITS = {
  bodyMax: 10_000,
  commentsPerItem: 1000,
  quoteMax: 2_000,
  positionMax: 256,
  maxQuads: 64,
  maxPageIndex: 9_999,
  maxCoordinate: 10_000_000,
} as const;

export const HUB_SAVESPHERE_COMMENT_PATHS = {
  threads: `${HUB_SAVESPHERE_PATH}/items/:itemId/comment-threads`,
  replies: `${HUB_SAVESPHERE_PATH}/items/:itemId/comment-threads/:threadId/replies`,
  resolve: `${HUB_SAVESPHERE_PATH}/items/:itemId/comment-threads/:threadId/resolve`,
  reopen: `${HUB_SAVESPHERE_PATH}/items/:itemId/comment-threads/:threadId/reopen`,
  comment: `${HUB_SAVESPHERE_PATH}/items/:itemId/comments/:commentId`,
} as const;
const itemBase = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}`;
export const saveSphereCommentThreadsPath = (itemId: string): string => `${itemBase(itemId)}/comment-threads`;
export const saveSphereCommentRepliesPath = (itemId: string, threadId: string): string => `${saveSphereCommentThreadsPath(itemId)}/${encodeURIComponent(threadId)}/replies`;
export const saveSphereCommentResolvePath = (itemId: string, threadId: string): string => `${saveSphereCommentThreadsPath(itemId)}/${encodeURIComponent(threadId)}/resolve`;
export const saveSphereCommentReopenPath = (itemId: string, threadId: string): string => `${saveSphereCommentThreadsPath(itemId)}/${encodeURIComponent(threadId)}/reopen`;
export const saveSphereCommentPath = (itemId: string, commentId: string): string => `${itemBase(itemId)}/comments/${encodeURIComponent(commentId)}`;
export {
  guestCommentPath, guestCommentRepliesPath, guestCommentReopenPath, guestCommentResolvePath, guestCommentThreadsPath, HUB_GUEST_COMMENT_PATHS,
} from './guest-paths.js';

const closed = { additionalProperties: false } as const;
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const AnchorId = Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' });
const Coordinate = Type.Number({ minimum: -SAVESPHERE_COMMENT_LIMITS.maxCoordinate, maximum: SAVESPHERE_COMMENT_LIMITS.maxCoordinate });
const Extent = Type.Number({ minimum: 0, maximum: SAVESPHERE_COMMENT_LIMITS.maxCoordinate });
const Position = Type.String({ pattern: '^[A-Za-z0-9+/]+={0,2}$', maxLength: SAVESPHERE_COMMENT_LIMITS.positionMax });
const Quad = Type.Array(Coordinate, { minItems: 8, maxItems: 8 });

const pdfFields = {
  kind: Type.Literal('pdf'),
  attachmentId: AnchorId,
  page: Type.Integer({ minimum: 0, maximum: SAVESPHERE_COMMENT_LIMITS.maxPageIndex }),
  quads: Type.Array(Quad, { minItems: 1, maxItems: SAVESPHERE_COMMENT_LIMITS.maxQuads }),
};
const sharedAnchors = [
  Type.Object({ kind: Type.Literal('item') }, closed),
  Type.Object({ kind: Type.Literal('text'), from: Position, to: Position }, closed),
  Type.Object({ kind: Type.Literal('ink'), blockId: AnchorId, rect: Type.Object({ x: Coordinate, y: Coordinate, width: Extent, height: Extent }, closed) }, closed),
  Type.Object({ kind: Type.Literal('canvas'), elementId: AnchorId }, closed),
  Type.Object({ kind: Type.Literal('canvas'), point: Type.Object({ x: Coordinate, y: Coordinate }, closed) }, closed),
] as const;

export const SaveSphereCommentAnchor = Type.Union([...sharedAnchors, Type.Object(pdfFields, closed)]);
export type SaveSphereCommentAnchor = Static<typeof SaveSphereCommentAnchor>;
export const SaveSphereCommentAnchorInput = Type.Union([...sharedAnchors, Type.Object({ ...pdfFields, quote: Type.Optional(Type.String({ maxLength: SAVESPHERE_COMMENT_LIMITS.quoteMax })) }, closed)]);
export type SaveSphereCommentAnchorInput = Static<typeof SaveSphereCommentAnchorInput>;

export const SaveSphereCommentAuthor = Type.Object(
  { kind: Type.Union([Type.Literal('owner'), Type.Literal('guest')]), name: Type.String({ minLength: 1, maxLength: 100 }) },
  closed,
);
export type SaveSphereCommentAuthor = Static<typeof SaveSphereCommentAuthor>;

export const SaveSphereComment = Type.Object({
  id: Id,
  author: SaveSphereCommentAuthor,
  /** Written by the caller: it may be edited (and deleted) by them. */
  mine: Type.Boolean(),
  body: Type.String(),
  createdAt: Instant,
  editedAt: Type.Union([Instant, Type.Null()]),
}, closed);
export type SaveSphereComment = Static<typeof SaveSphereComment>;

export const SaveSphereCommentThread = Type.Object({
  id: Id,
  itemId: Id,
  anchor: SaveSphereCommentAnchor,
  quote: Type.String(),
  orphaned: Type.Boolean(),
  resolved: Type.Union([Type.Object({ at: Instant, by: SaveSphereCommentAuthor }, closed), Type.Null()]),
  createdAt: Instant,
  updatedAt: Instant,
  comments: Type.Array(SaveSphereComment),
}, closed);
export type SaveSphereCommentThread = Static<typeof SaveSphereCommentThread>;

export const SaveSphereCommentItemParams = Type.Object({ itemId: Id }, closed);
export const SaveSphereCommentThreadParams = Type.Object({ itemId: Id, threadId: Id }, closed);
export const SaveSphereCommentParams = Type.Object({ itemId: Id, commentId: Id }, closed);

const Body = Type.String({ minLength: 1, maxLength: SAVESPHERE_COMMENT_LIMITS.bodyMax });
export const SaveSphereCommentCreateRequest = Type.Object({ anchor: SaveSphereCommentAnchorInput, body: Body }, closed);
export type SaveSphereCommentCreateRequest = Static<typeof SaveSphereCommentCreateRequest>;
export const SaveSphereCommentBodyRequest = Type.Object({ body: Body }, closed);
export type SaveSphereCommentBodyRequest = Static<typeof SaveSphereCommentBodyRequest>;

export const SaveSphereCommentThreadsResponse = Type.Object({ threads: Type.Array(SaveSphereCommentThread) }, closed);
export type SaveSphereCommentThreadsResponse = Static<typeof SaveSphereCommentThreadsResponse>;
export const SaveSphereCommentThreadResponse = Type.Object({ thread: SaveSphereCommentThread }, closed);
export type SaveSphereCommentThreadResponse = Static<typeof SaveSphereCommentThreadResponse>;
/** After a delete: the thread as it now is, or null when its last comment went and the thread with it. */
export const SaveSphereCommentDeleteResponse = Type.Object({ thread: Type.Union([SaveSphereCommentThread, Type.Null()]) }, closed);
export type SaveSphereCommentDeleteResponse = Static<typeof SaveSphereCommentDeleteResponse>;
