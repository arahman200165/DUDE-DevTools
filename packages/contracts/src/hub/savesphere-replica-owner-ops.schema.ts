import Type, { type Static } from 'typebox';
import { SAVESPHERE_COMMENT_LIMITS, SaveSphereCommentAnchorInput } from './savesphere-comments.schema.js';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The owner-decision operations a replica pushes through `POST /replica/ops` (32-SS6, Milestone 1080, spike 1053): comments, resurfacing choices, pin removal, a manual link's label and "mark reviewed". They travel in the
 * same envelope as the metadata and structure operations (`opId` is the idempotency key per device) and are applied by the Hub through the services of the owner routes, with their validation, limits, feed rows and audit.
 * A vault item has no `items` row, so every operation that names one is `rejected` with `not-found`.
 *
 * - `comment.create`: with `anchor`, starts thread `threadId` with its first comment `commentId`; without, replies to that thread. Ids are the replica's own (UUIDv7). A comment id that exists answers `unchanged`. A text,
 *   ink or canvas anchor is checked against the Hub's document: push the document updates first.
 * - `comment.edit` changes the owner's own comment; `comment.delete` removes any comment (already gone is `unchanged`), and a thread goes with its last comment.
 * - `comment.thread-resolve` / `comment.thread-reopen`: `unchanged` when already so.
 * - `resurface.set`: `dismiss`, `snooze` (needs `until`), `never` or `undo`, applied as of the envelope `at`.
 * - `pins.unset`: removes the named pins (a set union cannot express a removal).
 * - `link.update`: sets or clears a manual link's label.
 * - `item.resolve-review`: clears the item's needs-review and edited-after-delete flags.
 */
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Body = Type.String({ minLength: 1, maxLength: SAVESPHERE_COMMENT_LIMITS.bodyMax });
const closed = { additionalProperties: false } as const;

export const SAVESPHERE_OWNER_OP_TYPES = [
  'comment.create', 'comment.edit', 'comment.delete', 'comment.thread-resolve', 'comment.thread-reopen', 'resurface.set', 'pins.unset', 'link.update', 'item.resolve-review',
] as const;
export type SaveSphereOwnerOpType = (typeof SAVESPHERE_OWNER_OP_TYPES)[number];

export const SaveSphereOwnerOp = Type.Union([
  Type.Object({ type: Type.Literal('comment.create'), itemId: Id, threadId: Id, commentId: Id, body: Body, anchor: Type.Optional(SaveSphereCommentAnchorInput) }, closed),
  Type.Object({ type: Type.Literal('comment.edit'), itemId: Id, commentId: Id, body: Body }, closed),
  Type.Object({ type: Type.Literal('comment.delete'), itemId: Id, commentId: Id }, closed),
  Type.Object({ type: Type.Literal('comment.thread-resolve'), itemId: Id, threadId: Id }, closed),
  Type.Object({ type: Type.Literal('comment.thread-reopen'), itemId: Id, threadId: Id }, closed),
  Type.Object({ type: Type.Literal('resurface.set'), itemId: Id, action: Type.Union([Type.Literal('dismiss'), Type.Literal('snooze'), Type.Literal('never'), Type.Literal('undo')]), until: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })) }, closed),
  Type.Object({ type: Type.Literal('pins.unset'), itemId: Id, fields: Type.Array(Type.Union([Type.Literal('title'), Type.Literal('type'), Type.Literal('tags'), Type.Literal('destination')]), { minItems: 1, maxItems: 4 }) }, closed),
  Type.Object({ type: Type.Literal('link.update'), id: Id, label: Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()]) }, closed),
  Type.Object({ type: Type.Literal('item.resolve-review'), id: Id }, closed),
]);
export type SaveSphereOwnerOp = Static<typeof SaveSphereOwnerOp>;
