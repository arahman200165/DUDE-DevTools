import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * SaveSphere trash expiry and permanent purge (32-SS2, Milestone 874, PD-130, PD-167). Credential: the OWNER on every route (owner cookie with CSRF in the
 * browser, owner bearer on desktop; a device token is 403, an ingest token or anything else 401). Purge stays on desktop and web (PD-177): there is no device
 * variant. The preview and the apply both need step-up (a recent owner password confirmation).
 *
 * - `GET  /api/v1/savesphere/trash`           what the trash holds: how many items, how many the daily `savesphere-trash-mark` job marked `purgeEligible`. A read.
 * - `POST /api/v1/savesphere/purge/preview`   writes nothing; says exactly what a purge of the selection would remove and issues a single-use, 60-second token
 *                                             bound to the session and to the exact selection (the item ids and their revisions).
 * - `POST /api/v1/savesphere/purge`           the destructive apply: the same selection plus that token (a moved selection is 409 `conflict` with the reason
 *                                             `stale-preview`). Audit `savesphere.item-purged` (counts only), `savesphere.purge-desktop` for `client: 'desktop'` and, when
 *                                             blob files were removed, `blobs.gc-applied`.
 *
 * Nothing is ever deleted by a timer (PD-167): the daily job only marks. The SELECTION is either every `purge_eligible` item (`itemIds` absent; the oldest
 * `SAVESPHERE_PURGE_MAX_ITEMS` per request, `truncated` says there are more) or an explicit list of items that are in the trash (a live item is refused). The
 * apply re-reads the selection: an item restored, edited or purged since the preview changes the digest and the whole request is refused with 409, nothing deleted.
 *
 * A purge removes the items, their documents, history, passages and search entries, their attachments (trashed or not) and their blob references, and the links they
 * hold. Wikilinks in OTHER items that pointed at a purged item stay as unresolved links (`linksDemoted`); manual links are removed with it (`linksRemoved`). It
 * then deletes the blob files nothing else references, WITHOUT the 7-day grace of the ordinary garbage collector (`blobsDeleted`, `bytesFreed`); a blob still
 * referenced by anything surviving, including the `original` of another file item, is never removed. If the blob store was busy, `blobsDeferred` blobs are left for
 * the ordinary collector. BACKUPS keep purged data until their retention expires: a purge does not rewrite any backup.
 */
export const HUB_SAVESPHERE_TRASH_PATH = `${HUB_SAVESPHERE_PATH}/trash`;
export const HUB_SAVESPHERE_PURGE_PREVIEW_PATH = `${HUB_SAVESPHERE_PATH}/purge/preview`;
export const HUB_SAVESPHERE_PURGE_PATH = `${HUB_SAVESPHERE_PATH}/purge`;

/** The confirmation action of a purge and its consequence class tags (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`). */
export const SAVESPHERE_PURGE_ACTION = 'savesphere.purge';
export const SAVESPHERE_PURGE_CONSEQUENCE_CLASS = ['database-write', 'filesystem-write'] as const;
/** Most items one purge request removes; a larger trash is purged in several previewed passes. */
export const SAVESPHERE_PURGE_MAX_ITEMS = 500;
/** Most blobs a preview lists by hash and size (the totals always cover all of them). */
export const SAVESPHERE_PURGE_PREVIEW_BLOB_LIST_MAX = 100;
/** How long an item stays in the trash before the daily job marks it `purgeEligible` (PD-130). */
export const SAVESPHERE_TRASH_RETENTION_DAYS = 30;

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Count = Type.Integer({ minimum: 0 });
const ItemIds = Type.Array(Id, { minItems: 1, maxItems: SAVESPHERE_PURGE_MAX_ITEMS });

export const SaveSphereTrashSummary = Type.Object({
  /** Items in the trash (marked or not). */
  trashed: Count,
  /** Items the daily job marked past retention: what `purge` takes without a list. */
  purgeEligible: Count,
  oldestTrashedAt: Type.Union([Type.String({ minLength: 1, maxLength: 40 }), Type.Null()]),
  retentionDays: Type.Integer({ minimum: 1 }),
});
export type SaveSphereTrashSummary = Static<typeof SaveSphereTrashSummary>;

/** The selection of both steps: absent `itemIds` means every purge-eligible item (the oldest first, at most `SAVESPHERE_PURGE_MAX_ITEMS`). */
export const SaveSpherePurgePreviewRequest = Type.Object({ itemIds: Type.Optional(ItemIds) }, { additionalProperties: false });
export type SaveSpherePurgePreviewRequest = Static<typeof SaveSpherePurgePreviewRequest>;

/**
 * `client: 'desktop'` (32-SS5, Milestone 1044, PD-261) is the desktop app's claim, sent only with the owner BEARER session the Device Agent holds. The Hub accepts
 * it only from a bearer session bound to a desktop-platform device (else 400 `invalid`, nothing spent or deleted) and then ALSO writes the audit event
 * `savesphere.purge-desktop` (device id, counts and bytes; never a title or a name) next to `savesphere.item-purged`. It changes nothing else: the preview, the
 * single-use token, the digest and the deletion are the same.
 */
export const SAVESPHERE_PURGE_CLIENTS = ['desktop'] as const;

export const SaveSpherePurgeRequest = Type.Object(
  { itemIds: Type.Optional(ItemIds), confirmToken: Type.String({ minLength: 1, maxLength: 256 }), client: Type.Optional(strEnum(SAVESPHERE_PURGE_CLIENTS)) },
  { additionalProperties: false },
);
export type SaveSpherePurgeRequest = Static<typeof SaveSpherePurgeRequest>;

export const SAVESPHERE_PURGE_MODES = ['eligible', 'items'] as const;

export const SaveSpherePurgeSummary = Type.Object({
  action: Type.String(),
  mode: strEnum(SAVESPHERE_PURGE_MODES),
  /** Items that would be removed. */
  items: Count,
  /** Attachment rows that would be removed with them (trashed ones included). */
  attachments: Count,
  /** Stored bytes of the documents, their updates and their history snapshots. */
  docBytes: Count,
  /** Blob files that no surviving attachment references and that would be deleted, with their total size. */
  blobCount: Count,
  blobBytes: Count,
  /** The first `SAVESPHERE_PURGE_PREVIEW_BLOB_LIST_MAX` of them, by hash and size. */
  blobs: Type.Array(Type.Object({ sha256: Type.String({ pattern: '^[0-9a-f]{64}$' }), size: Count })),
  /** Wikilinks in surviving items that would be left unresolved. */
  linksDemoted: Count,
  /** Links that would be removed (everything the items hold, and manual links pointing at them). */
  linksRemoved: Count,
  /** Purge-eligible items in all, and whether the selection was cut at the per-request maximum. */
  eligibleTotal: Count,
  truncated: Type.Boolean(),
});
export type SaveSpherePurgeSummary = Static<typeof SaveSpherePurgeSummary>;

export const SaveSpherePurgePreview = Type.Object({
  confirmToken: Type.String(),
  expiresAt: Type.String(),
  consequenceClass: Type.Array(Type.String()),
  summary: SaveSpherePurgeSummary,
});
export type SaveSpherePurgePreview = Static<typeof SaveSpherePurgePreview>;

export const SaveSpherePurgeResponse = Type.Object({
  purged: Count,
  attachments: Count,
  linksDemoted: Count,
  linksRemoved: Count,
  blobsDeleted: Count,
  bytesFreed: Count,
  /** Blobs that lost their last reference but were left for the ordinary garbage collector (the blob store was busy, or removing a file failed). */
  blobsDeferred: Count,
});
export type SaveSpherePurgeResponse = Static<typeof SaveSpherePurgeResponse>;
