import Type, { type Static } from 'typebox';

/**
 * The SaveSphere notes-core routes (32-SS2, Milestone 867, PD-156, PD-158, PD-159, PD-160): items, collections, tags, links and backlinks, the needs-review
 * list and the metadata change feed. Documents (snapshot, update push and pull) are in `savesphere-doc-http.schema.ts`; the live socket is
 * `savesphere-doc.schema.ts`.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop). A device token is 403, an ingest token or anything
 * else 401. The device-credential variants of the document updates and the feed (used by the Agent and Android) arrive with the replica routes of Milestone 876;
 * until then a device syncs nothing here. Audit: every item and collection mutation writes the closed `savesphere.item-*` and `savesphere.collection-*` events
 * (ids and counts only); tag, membership and link changes write feed rows but no audit row, and no read audits.
 *
 * - `POST   /items`                         create a note or a file (a vault type is refused with reason `vault-type`).
 * - `GET    /items`                         list (keyset `cursor`; archived and trashed items are hidden unless asked for).
 * - `GET    /items/:id`                     one item.
 * - `PATCH  /items/:id`                     edit metadata at `basedOnRevision`: applied, merged, or (past the tag or collection limit) conflict-copied.
 * - `POST   /items/:id/trash` `/restore` `/resolve-review`
 * - `GET    /needs-review`                  conflict copies and items edited after they were deleted elsewhere (PD-160).
 * - `POST   /items/:id/tags`, `DELETE /items/:id/tags/:name`
 * - `GET    /collections`, `GET /collections/tree`, `POST /collections`, `PATCH /collections/:id`, `POST /collections/reorder`,
 *   `POST /collections/:id/trash` `/restore`, `GET /collections/:id/items`, `PUT` and `DELETE /collections/:id/items/:itemId`
 * - `GET    /tags`, `PATCH /tags/:id` (rename), `POST /tags/:id/merge`
 * - `POST   /links`, `PATCH /links/:id`, `DELETE /links/:id`, `GET /items/:id/links`, `GET /items/:id/backlinks`
 * - `GET    /feed?afterSeq`                 the metadata change feed in order.
 *
 * Attachments and blobs (Milestone 868) are in `savesphere-attachments.schema.ts`: `POST` and `GET /items/:id/attachments`, `POST
 * /items/:id/attachments/:attachmentId/trash` and `/restore`, and `GET /blobs/:sha` (the one route with `Range`). `POST /items` also takes a `file` source.
 */
export const HUB_SAVESPHERE_PATH = '/api/v1/savesphere';
export const HUB_SAVESPHERE_PATHS = {
  items: `${HUB_SAVESPHERE_PATH}/items`,
  /** `POST` creates a canvas item with its empty `canvas` document (32-SS4, Milestone 990, PD-218, PD-233). */
  canvases: `${HUB_SAVESPHERE_PATH}/canvases`,
  needsReview: `${HUB_SAVESPHERE_PATH}/needs-review`,
  collections: `${HUB_SAVESPHERE_PATH}/collections`,
  collectionsTree: `${HUB_SAVESPHERE_PATH}/collections/tree`,
  collectionsReorder: `${HUB_SAVESPHERE_PATH}/collections/reorder`,
  tags: `${HUB_SAVESPHERE_PATH}/tags`,
  links: `${HUB_SAVESPHERE_PATH}/links`,
  feed: `${HUB_SAVESPHERE_PATH}/feed`,
  blobs: `${HUB_SAVESPHERE_PATH}/blobs`,
} as const;

const seg = encodeURIComponent;
export const saveSphereItemPath = (id: string): string => `${HUB_SAVESPHERE_PATHS.items}/${seg(id)}`;
/** `POST` records that the owner opened the item (Milestone 1097; owner only, audited `savesphere.item-opened` at most once a day). */
export const saveSphereItemOpenedPath = (id: string): string => `${saveSphereItemPath(id)}/opened`;
export const SaveSphereItemOpenedResponse = Type.Object({ recorded: Type.Boolean() }, { additionalProperties: false });
export type SaveSphereItemOpenedResponse = Static<typeof SaveSphereItemOpenedResponse>;
export const saveSphereItemTrashPath = (id: string): string => `${saveSphereItemPath(id)}/trash`;
export const saveSphereItemRestorePath = (id: string): string => `${saveSphereItemPath(id)}/restore`;
export const saveSphereItemResolveReviewPath = (id: string): string => `${saveSphereItemPath(id)}/resolve-review`;
export const saveSphereItemTagsPath = (id: string): string => `${saveSphereItemPath(id)}/tags`;
export const saveSphereItemTagPath = (id: string, name: string): string => `${saveSphereItemTagsPath(id)}/${seg(name)}`;
export const saveSphereItemLinksPath = (id: string): string => `${saveSphereItemPath(id)}/links`;
export const saveSphereItemBacklinksPath = (id: string): string => `${saveSphereItemPath(id)}/backlinks`;
export const saveSphereItemAttachmentsPath = (id: string): string => `${saveSphereItemPath(id)}/attachments`;
export const saveSphereAttachmentPath = (itemId: string, attachmentId: string): string => `${saveSphereItemAttachmentsPath(itemId)}/${seg(attachmentId)}`;
export const saveSphereAttachmentTrashPath = (itemId: string, attachmentId: string): string => `${saveSphereAttachmentPath(itemId, attachmentId)}/trash`;
export const saveSphereAttachmentRestorePath = (itemId: string, attachmentId: string): string => `${saveSphereAttachmentPath(itemId, attachmentId)}/restore`;
export const saveSphereBlobPath = (sha256: string): string => `${HUB_SAVESPHERE_PATHS.blobs}/${seg(sha256)}`;
export const saveSphereCollectionPath = (id: string): string => `${HUB_SAVESPHERE_PATHS.collections}/${seg(id)}`;
export const saveSphereCollectionTrashPath = (id: string): string => `${saveSphereCollectionPath(id)}/trash`;
export const saveSphereCollectionRestorePath = (id: string): string => `${saveSphereCollectionPath(id)}/restore`;
export const saveSphereCollectionItemsPath = (id: string): string => `${saveSphereCollectionPath(id)}/items`;
export const saveSphereCollectionItemPath = (id: string, itemId: string): string => `${saveSphereCollectionItemsPath(id)}/${seg(itemId)}`;
export const saveSphereTagPath = (id: string): string => `${HUB_SAVESPHERE_PATHS.tags}/${seg(id)}`;
export const saveSphereTagMergePath = (id: string): string => `${saveSphereTagPath(id)}/merge`;
export const saveSphereLinkPath = (id: string): string => `${HUB_SAVESPHERE_PATHS.links}/${seg(id)}`;

/** Identifiers are writer-minted UUIDv7 text (`@dude-devtools/savesphere`), accepted here by shape only: the services decide whether one exists. */
export const SAVESPHERE_ID_PATTERN = '^[A-Za-z0-9_-]{1,64}$';
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);
const NullableId = Type.Union([Id, Type.Null()]);

/** The built-in item types of PD-156, amended by PD-182 (`bookmark`), PD-218 (`canvas`, hidden from the New menus until 32-SS4 Track D) and PD-243 (`task`, `journal`, `flashcard`, `person` and `event`, 32-SS5 Milestone 1006: no route creates one until Milestone 1007). The vault types are in the closed enum of the portable package but no route here creates or returns one. */
export const SAVESPHERE_ITEM_TYPES = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event', 'secure-note', 'credential', 'id-record'] as const;
export type SaveSphereItemType = (typeof SAVESPHERE_ITEM_TYPES)[number];
/** The types this route family handles (vault types are refused). `bookmark` joined at Milestone 895 (PD-182): a capture creates one and the list filters take it (a `canvas` item, PD-218, is in `SAVESPHERE_ITEM_TYPES` and so in every response, but no route creates one and no filter selects it until Track D). */
export const SAVESPHERE_NOTES_ITEM_TYPES = ['note', 'file', 'bookmark'] as const;
/** The types the item list and a collection's items can be filtered to (Milestone 994: a canvas is a listed item; the inbox stays notes, files and bookmarks). */
export const SAVESPHERE_LIST_ITEM_TYPES = ['note', 'file', 'bookmark', 'canvas'] as const;
/** `property` (32-SS5, PD-244) is written by the system from a `relation` property value, so it is not in `SAVESPHERE_MANUAL_LINK_KINDS`. */
export const SAVESPHERE_LINK_KINDS = ['wikilink', 'related', 'source', 'conflict-of', 'derived-from', 'property'] as const;
export type SaveSphereLinkKind = (typeof SAVESPHERE_LINK_KINDS)[number];
/** The kinds an owner may author (the others are written by the system). */
export const SAVESPHERE_MANUAL_LINK_KINDS = ['related', 'source'] as const;
export const SAVESPHERE_COLLECTION_KINDS = ['notebook', 'collection'] as const;
export const SAVESPHERE_ITEM_SORTS = ['updated', 'created', 'title', 'trashed'] as const;
export const SAVESPHERE_UPDATE_STATUSES = ['applied', 'merged', 'conflict-copied', 'unchanged'] as const;
export type SaveSphereUpdateStatus = (typeof SAVESPHERE_UPDATE_STATUSES)[number];
/**
 * Entity kinds of the metadata change feed. `doc` rows say a note's body moved (`revision` is the document's newest update number). An `attachment` row is
 * the attachment's own record (`revision` is its revision; it moves on trash and restore); the bytes are fetched from `/blobs/:sha`, never from the feed.
 * A `bookmark` row (32-SS3, Milestone 898, PD-182) is an upsert of a bookmark item's URL fields: its id is the ITEM's id and its `revision` the item's revision at that time (the
 * bookmark has none of its own, and a fetch or archive state change does not move the item). It is written when the bookmark is created and whenever a Hub job changes its
 * row; a replica reads the body through `POST /replica/entities` with kind `bookmark`. It carries no tombstone: the item's own tombstone (a purge) removes the bookmark row.
 * A `passages` row (32-SS4, Milestone 988, PD-232) says an item's DERIVED passages moved (the `ocr` text a recognition engine read, the `annotation` text of its PDF layers): its id is the ITEM's id and its
 * `revision` counts the item's passage changes. An `upsert` means "read them again" through `POST /replica/entities` with kind `passages`, which answers the whole current bounded set (a replica replaces
 * what it holds); a `delete` means the item has none left. Never written for the vault. A purge needs no row of its own: the item's tombstone removes the passages.
 * The structure kinds (32-SS5, Milestone 1006, PD-243 to PD-246; shapes in `savesphere-structure.schema.ts`): `item-type`, `property-def`, `view` and `saved-search` are upserts of the entity's own record at its `revision`
 * (a soft delete is an upsert with `deletedAt` set; a purge is a `delete` with a tombstone; a seeded built-in type row is never written until the owner edits it). `item-property` is FIELD-LEVEL: its ID is
 * `<itemId>:<propertyId>` (the first colon splits it), its `revision` is the value's own, an `upsert` means "read this one value again" and a `delete` (with a tombstone, add-wins) means the value was cleared.
 * A computed value (a formula or a rollup, PD-245) is never in the feed.
 * A `task-completion` row (32-SS5, Milestone 1015, PD-247) is an upsert of one append-only completion log row (id: the completion's, `revision` always 1; a row never changes), answered in `taskCompletions`; a `delete`
 * (with a tombstone, add-wins) means an undo withdrew it. The log merges as a union.
 * A `reminder` row (32-SS5, Milestone 1016, PD-248) is an upsert of one reminder (derived `due`/`before` or `custom`; `revision` bumped on every write, last writer wins by `updatedAt`); a `delete` (with a tombstone)
 * means a derived reminder no longer applies (the task completed, lost its due or an offset was removed) or a custom one was deleted.
 */
export const SAVESPHERE_FEED_ENTITY_KINDS = ['item', 'collection', 'member', 'tag', 'item-tag', 'link', 'doc', 'attachment', 'bookmark', 'passages', 'comment-thread', 'comment', 'item-type', 'property-def', 'view', 'saved-search', 'item-property', 'task-completion', 'reminder', 'card-review', 'card-state', 'mark'] as const;
export type SaveSphereFeedEntityKind = (typeof SAVESPHERE_FEED_ENTITY_KINDS)[number];

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });

// ---- Errors ---------------------------------------------------------------------------------------------------------------------------------------

/**
 * The SaveSphere reasons an error carries next to the standard envelope code: the services' `SaveSphereError` codes plus `revision-conflict` (409, a stale edit
 * that could only be settled by a conflict copy) and the document ceilings and faults of PD-161 (413 `update-too-large`, `doc-too-large` and `batch-too-large`,
 * 400 `invalid-update`, 409 `unsupported-type`), and, from Milestone 868, 409 `upload-not-complete` (an attachment names an upload that has not finished) and 409
 * `blob-unavailable` (the catalogue or the disk cannot supply the bytes: the blob is missing, corrupt or being collected). Milestone 876 adds 403 `category-disabled`
 * (the device has not consented to the SaveSphere sync category), 403 `replica-not-enabled` (consented, but `enable` was never called or the replica was disabled) and 403 `replica-not-confirmed` (enabled, but the first-sync preview
 * and budget prompt have not been confirmed) on the device replica routes.
 */
export const SAVESPHERE_ERROR_REASONS = [
  'invalid', 'not-found', 'exists', 'vault-type', 'type-immutable', 'cycle', 'depth-exceeded', 'limit-exceeded', 'stale-revision', 'tag-exists',
  'revision-conflict', 'stale-preview', 'update-too-large', 'doc-too-large', 'batch-too-large', 'invalid-update', 'unsupported-type', 'unavailable',
  'upload-not-complete', 'blob-unavailable', 'category-disabled', 'replica-not-enabled', 'replica-not-confirmed', 'replica-outdated', 'cursor-expired',
  // The vault routes (Milestone 883): where the vault is, and the refusals of its own steps.
  'no-vault', 'vault-exists', 'vault-locked', 'recovery-required', 'step-up-required', 'invalid-recovery-key', 'confirmation-required', 'stale-plan',
  // The complete export (Milestone 885): one export at a time, the retained-package cap, a passphrase that is missing, refused or too weak.
  'export-in-progress', 'export-limit', 'passphrase-required', 'weak-passphrase',
  // The verified import (Milestone 886): a package that failed verification, a library that is not empty, one import at a time.
  'import-refused', 'library-not-empty', 'import-in-progress',
  // The Microsoft mail connector (Milestone 908): an employer-tenant connection needs the owner's explicit acknowledgement, and Teams is for work or school accounts that granted `Chat.Read` only.
  'employer-policy-unacknowledged', 'teams-not-supported', 'teams-consent-needed',
  // The IMAP mail connector (Milestone 909): why a connection could not be created or its folder changed (the login and the folder are tested first); the server's text is never kept.
  'imap-auth-failed', 'imap-tls-failed', 'imap-host-unreachable', 'imap-folder-not-found', 'imap-rate-limited',
  // The import framework (Milestone 912): a run that is not in the state the request needs (a commit before the preview, a cancel after the end).
  'import-run-state',
  // The structure routes (32-SS5, Milestone 1007, PD-243 to PD-245; the same set is `SAVESPHERE_STRUCTURE_ERROR_REASONS`): a name in use, a built-in that cannot change, a type that still has items, a config or formula that does not fit,
  // a kind change that must be previewed, a property the item's type does not have, a write to a computed property, a value the validator refused.
  'name-taken', 'builtin-protected', 'type-has-items', 'invalid-config', 'invalid-formula', 'kind-change-requires-preview', 'unknown-property', 'computed-property', 'invalid-value',
  // The views routes (32-SS5, Milestone 1011, PD-246): a query that did not validate (the closed `issues` ride beside the envelope).
  'invalid-query',
  // The saved-search and smart-collection routes (32-SS5, Milestone 1013, PD-246): a smart collection takes no members, a plain collection has none to list or freeze, a saved search a smart collection still uses.
  'smart-collection-readonly', 'not-smart-collection', 'saved-search-in-use',
  // The transcription routes (32-SS5, Milestone 1030, PD-256): a model name that is not one of the three, a model this host may not run (the message names `container` or `low-memory`), a model that is not installed.
  'unknown-model', 'model-refused', 'model-not-installed',
  // The organization routes (Milestone 1032, PD-257): a proposal made from content that has changed since (re-queue it), and one the owner already accepted or rejected.
  'stale-proposal', 'proposal-decided',
  // The Copilot routes (Milestone 1035, PD-258; the same set is `SAVESPHERE_COPILOT_REFUSAL_REASONS`): why nothing was asked of the model, or its answer could not be used.
  'task-disabled', 'paused', 'no-provider', 'vault', 'never-cloud', 'spend-cap', 'circuit-open', 'timeout', 'provider-error', 'provider-refused', 'invalid-response', 'unsupported-slot', 'input-too-large', 'aborted',
  'no-sources', 'bad-answer', 'thread-full',
  // The email digest routes (Milestone 1041, PD-260): why it cannot be set up or sent. An IMAP connection cannot send, the Hub needs a public address for the one link, the account needs a send grant (the explicit re-consent).
  'imap-cannot-send', 'no-hub-url', 'no-send-account', 'send-scope-missing',
] as const;
export type SaveSphereErrorReason = (typeof SAVESPHERE_ERROR_REASONS)[number];

export const SAVESPHERE_PAYLOAD_TOO_LARGE_REASONS = ['update-too-large', 'doc-too-large', 'batch-too-large'] as const;

// ---- Items ----------------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereItem = Type.Object({
  id: Id,
  type: strEnum(SAVESPHERE_ITEM_TYPES),
  title: Type.String({ maxLength: 300 }),
  pinned: Type.Boolean(),
  archived: Type.Boolean(),
  needsReview: Type.Boolean(),
  trashedAt: NullableInstant,
  purgeEligible: Type.Boolean(),
  /** The metadata revision `basedOnRevision` of an edit refers to. */
  revision: Type.Integer({ minimum: 1 }),
  createdAt: Instant,
  updatedAt: Instant,
  collectionIds: Type.Array(Id),
  /** Normalized tag names. */
  tags: Type.Array(Type.String()),
  /** Edited after it was deleted elsewhere (PD-159): it stays in the trash with the edit applied. */
  deletedEdit: Type.Boolean(),
  /** The item this one is a conflict copy of; null once the original is purged. */
  conflictOf: NullableId,
  createdByDevice: Type.Union([Type.String(), Type.Null()]),
  /** The owner-defined type row (PD-243, Milestone 1006); null or absent means the built-in type of the base kind. Always base kind `note` when set. */
  typeId: Type.Optional(NullableId),
  /**
   * The owner's pinned fields (32-SS5, Milestone 1032, PD-257): manually setting or rejecting a suggestion for the title, type, tags or destination pins that field, and the AI never overwrites it. Present only when at least one
   * is pinned (omitted otherwise, so an older replica or client ignores it); every present value is `true`. Merged as a union.
   */
  pins: Type.Optional(Type.Object({ title: Type.Optional(Type.Literal(true)), type: Type.Optional(Type.Literal(true)), tags: Type.Optional(Type.Literal(true)), destination: Type.Optional(Type.Literal(true)) }, { additionalProperties: false })),
  /**
   * The owner's resurfacing choice (32-SS5, Milestone 1038, PD-259): dismissed (hidden for 30 days), snoozed until an instant, or never resurface. Present only when something is set (omitted otherwise, so an older replica or
   * client ignores it). Merged without a clock: the later dismissal, the later snooze, `never` if either side set it.
   */
  resurface: Type.Optional(Type.Object({ dismissedAt: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })), snoozedUntil: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })), never: Type.Optional(Type.Literal(true)) }, { additionalProperties: false })),
  /**
   * The inbox fields (PD-183, Milestone 895): `inboxAt` set means untriaged, `inboxReason` is only set with it and `snoozedUntil` hides the item from the inbox list until
   * that instant. The Hub always sends all three; they are optional on the type so a replica or a client that does not know the inbox yet still builds its own items.
   */
  inboxAt: Type.Optional(NullableInstant),
  inboxReason: Type.Optional(Type.Union([strEnum(['capture', 'duplicate', 'needs-review', 'import-report'] as const), Type.Null()])),
  snoozedUntil: Type.Optional(NullableInstant),
  /**
   * Present (true) only when the item has pages whose text layer is empty and no recognition has read them (Milestone 917, PD-198): the list shows the plain words "Awaiting text recognition". The Hub omits it
   * otherwise; recognition itself is 32-SS4.
   */
  awaitingTextRecognition: Type.Optional(Type.Boolean()),
  /**
   * Present with `awaitingTextRecognition` (Milestone 986, PD-230): why recognition has not produced text for the pages it tried: `nothing-recognized` (the engine read nothing), `page-not-rendered` (the rendering component is
   * not installed) or `not-readable` (a page that could not be read). Omitted while the pages are simply waiting for their turn.
   */
  awaitingReason: Type.Optional(strEnum(['nothing-recognized', 'page-not-rendered', 'not-readable'] as const)),
  /** Present (true) when at least one recognized page is below the owner's confidence threshold (Milestone 986, PD-230): the list shows "Low-confidence text recognition". Omitted otherwise. */
  lowConfidenceRecognition: Type.Optional(Type.Boolean()),
  /**
   * Present when a handwritten Samsung page set was recovered and could not be read (Milestone 987, PD-231): the third outcome of "awaiting text recognition" (the others are recognized and recognized with low confidence). It replaces
   * `awaitingTextRecognition` for that source: `nothing-recognized` (the engine read nothing) or `not-readable` (a page that could not be recovered or read). The list shows "Not recognizable: ..." in words.
   */
  notRecognizableReason: Type.Optional(strEnum(['nothing-recognized', 'not-readable'] as const)),
});
export type SaveSphereItem = Static<typeof SaveSphereItem>;

/**
 * The file a File item (or a note's attachment) is made from: a COMPLETED resumable upload of the same owner (`POST /api/v1/uploads` ...
 * `/complete`). The upload's blob is adopted by reference in the same transaction (nothing is copied), so the bytes are stored once. `name` and
 * `mediaType` default to what the upload recorded; they are display data, normalized by the Hub (a name is never a path), never a path or a URL.
 */
export const SaveSphereFileSource = Type.Object(
  {
    uploadId: Id,
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
    mediaType: Type.Optional(Type.String({ minLength: 3, maxLength: 200 })),
  },
  { additionalProperties: false },
);
export type SaveSphereFileSource = Static<typeof SaveSphereFileSource>;

export const SaveSphereItemCreateRequest = Type.Object(
  {
    /** A replica's own id for an item it created offline; minted by the Hub when absent. */
    id: Type.Optional(Id),
    /** `note`, `file` or (32-SS5, Milestone 1009, PD-243) `task`, `journal`, `flashcard`, `person` or `event`; any vault type is refused with reason `vault-type`. `bookmark` and `canvas` have their own routes. */
    type: Type.String({ minLength: 1, maxLength: 32 }),
    /**
     * The type row of the new item (Milestone 1009): a built-in row id (`builtin:task`, which must be the item's own base kind, so `type: 'task'`) or an owner type (the item is then `type: 'note'`). Refused with `not-found` for an unknown or deleted type and `type-immutable`
     * when the base kind does not match. The type's default notebook is added to `collectionIds`. The type's body template is NOT applied by the Hub: the new item has an empty body and the client writes the template through the document session (the types list returns the effective template).
     */
    typeId: Type.Optional(Type.String({ pattern: '^(builtin:[a-z0-9_:-]{1,56}|[A-Za-z0-9_-]{1,64})$' })),
    /** With `type: 'file'`: the upload that becomes the item's file, created atomically with the item (the title defaults to the file name). Refused on a note. */
    file: Type.Optional(SaveSphereFileSource),
    title: Type.Optional(Type.String({ maxLength: 300 })),
    pinned: Type.Optional(Type.Boolean()),
    archived: Type.Optional(Type.Boolean()),
    tags: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 50 })),
    collectionIds: Type.Optional(Type.Array(Id, { maxItems: 50 })),
  },
  { additionalProperties: false },
);
export type SaveSphereItemCreateRequest = Static<typeof SaveSphereItemCreateRequest>;

/**
 * The body of `POST /api/v1/savesphere/canvases` (32-SS4, Milestone 990, PD-218, PD-233): the metadata a canvas item starts with, as for a note. There is no `type` (the route makes a canvas) and no `file`. A canvas is never a vault item, so the
 * vault routes neither create nor return one, and this route has no vault form. The type stays out of the web "New" menus until Milestone 994.
 */
export const SaveSphereCanvasCreateRequest = Type.Object(
  {
    /** A replica's own id for a canvas it created offline; minted by the Hub when absent. */
    id: Type.Optional(Id),
    title: Type.Optional(Type.String({ maxLength: 300 })),
    pinned: Type.Optional(Type.Boolean()),
    archived: Type.Optional(Type.Boolean()),
    tags: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 50 })),
    collectionIds: Type.Optional(Type.Array(Id, { maxItems: 50 })),
  },
  { additionalProperties: false },
);
export type SaveSphereCanvasCreateRequest = Static<typeof SaveSphereCanvasCreateRequest>;

/** The fields a metadata edit may set; `tags` and `collectionIds` are the full wanted sets. The type never changes. */
export const SaveSphereItemPatch = Type.Object(
  {
    title: Type.Optional(Type.String({ maxLength: 300 })),
    pinned: Type.Optional(Type.Boolean()),
    archived: Type.Optional(Type.Boolean()),
    tags: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 50 })),
    collectionIds: Type.Optional(Type.Array(Id, { maxItems: 50 })),
    /**
     * The inbox fields (PD-183, Milestone 898), last-writer-wins metadata carried by `item.update` so a replica can triage offline. `inboxAt: null` leaves the inbox (the reason and the
     * snooze go with it); a string re-enters it at that instant and then REQUIRES `inboxReason`. `snoozedUntil` alone (a string, or null to end the snooze) changes the snooze of an item
     * that is in the inbox. An `inboxAt` string combined with `snoozedUntil` re-enters the item already snoozed. A change applies only if the item has not entered the inbox again after the
     * edit was made (`at`). Adding a tag or a collection, or archiving, ALSO leaves the inbox without naming it (PD-183), by the same rule. Ignored for an item in the trash.
     */
    inboxAt: Type.Optional(NullableInstant),
    inboxReason: Type.Optional(Type.Union([strEnum(['capture', 'duplicate', 'needs-review', 'import-report'] as const), Type.Null()])),
    snoozedUntil: Type.Optional(NullableInstant),
  },
  { additionalProperties: false },
);
export type SaveSphereItemPatch = Static<typeof SaveSphereItemPatch>;

/** The metadata the editor based an edit on; with it a removal of a tag or collection survives a merge. */
export const SaveSphereItemMeta = Type.Object(
  {
    type: strEnum(SAVESPHERE_ITEM_TYPES),
    title: Type.String({ maxLength: 300 }),
    pinned: Type.Boolean(),
    archived: Type.Boolean(),
    needsReview: Type.Boolean(),
    trashedAt: NullableInstant,
    collectionIds: Type.Array(Id, { maxItems: 50 }),
    tags: Type.Array(Type.String({ maxLength: 200 }), { maxItems: 50 }),
  },
  { additionalProperties: false },
);
export type SaveSphereItemMeta = Static<typeof SaveSphereItemMeta>;

export const SaveSphereItemUpdateRequest = Type.Object(
  {
    /** The revision the editor saw. At the current revision the patch applies as written; at an older one it is merged field by field (PD-159). */
    basedOnRevision: Type.Integer({ minimum: 1 }),
    patch: SaveSphereItemPatch,
    base: Type.Optional(SaveSphereItemMeta),
    /** When the edit was made on its device (ISO-8601 UTC); defaults to the Hub's clock. */
    at: Type.Optional(Instant),
  },
  { additionalProperties: false },
);
export type SaveSphereItemUpdateRequest = Static<typeof SaveSphereItemUpdateRequest>;

/**
 * `applied` (as written), `merged` (the item had moved on; title, pin and archive are last-writer-wins, tags and collections add-wins), `unchanged`, or
 * `conflict-copied` (the union would pass the tag or collection limit: the later side stays on the item and the other side became `conflictCopyId`, a new item
 * flagged `needs_review`, which is also what the 409 answer carries).
 */
export const SaveSphereItemUpdateResult = Type.Object({
  status: strEnum(SAVESPHERE_UPDATE_STATUSES),
  item: SaveSphereItem,
  conflictCopyId: Type.Optional(Id),
});
export type SaveSphereItemUpdateResult = Static<typeof SaveSphereItemUpdateResult>;

const Limit = Type.String({ pattern: '^[1-9][0-9]{0,3}$' });
const Cursor = Type.String({ minLength: 1, maxLength: 512 });
const Bool = Type.Union([Type.Literal('true'), Type.Literal('false')]);

export const SAVESPHERE_TITLE_FILTER_MAX = 200;

/** The query string of the item list (everything optional; every value is a string on the wire). */
export const SaveSphereItemListQuery = Type.Object(
  {
    collectionId: Type.Optional(Id),
    includeDescendants: Type.Optional(Bool),
    tag: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    /** Only items whose title contains this text (ASCII case-insensitive; `%` and `_` are plain characters). */
    title: Type.Optional(Type.String({ minLength: 1, maxLength: SAVESPHERE_TITLE_FILTER_MAX })),
    type: Type.Optional(strEnum(SAVESPHERE_LIST_ITEM_TYPES)),
    pinned: Type.Optional(Bool),
    archived: Type.Optional(Type.Union([Bool, Type.Literal('any')])),
    trashed: Type.Optional(Type.Union([Bool, Type.Literal('any')])),
    needsReview: Type.Optional(Bool),
    sort: Type.Optional(strEnum(SAVESPHERE_ITEM_SORTS)),
    direction: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')])),
    limit: Type.Optional(Limit),
    cursor: Type.Optional(Cursor),
  },
  { additionalProperties: false },
);
export type SaveSphereItemListQuery = Static<typeof SaveSphereItemListQuery>;

/** The typed form of the list query a client passes (the client turns it into the string form). */
export interface SaveSphereItemListOptions {
  collectionId?: string;
  includeDescendants?: boolean;
  tag?: string;
  title?: string;
  type?: 'note' | 'file' | 'canvas';
  pinned?: boolean;
  archived?: boolean | 'any';
  trashed?: boolean | 'any';
  needsReview?: boolean;
  sort?: (typeof SAVESPHERE_ITEM_SORTS)[number];
  direction?: 'asc' | 'desc';
  limit?: number;
  cursor?: string;
}

export const SaveSpherePageQuery = Type.Object({ limit: Type.Optional(Limit), cursor: Type.Optional(Cursor) }, { additionalProperties: false });
export type SaveSpherePageQuery = Static<typeof SaveSpherePageQuery>;

export const SaveSphereItemPage = Type.Object({ items: Type.Array(SaveSphereItem), nextCursor: Type.Union([Type.String(), Type.Null()]) });
export type SaveSphereItemPage = Static<typeof SaveSphereItemPage>;

export const SaveSphereTagNameRequest = Type.Object({ name: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false });
export type SaveSphereTagNameRequest = Static<typeof SaveSphereTagNameRequest>;
export const SaveSphereTagAddedResponse = Type.Object({ added: Type.Boolean() });
export type SaveSphereTagAddedResponse = Static<typeof SaveSphereTagAddedResponse>;
export const SaveSphereTagRemovedResponse = Type.Object({ removed: Type.Boolean() });
export type SaveSphereTagRemovedResponse = Static<typeof SaveSphereTagRemovedResponse>;

// ---- Collections ----------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereCollection = Type.Object({
  id: Id,
  /** Derived, never stored: a root is a notebook and a nested one a collection. */
  kind: strEnum(SAVESPHERE_COLLECTION_KINDS),
  name: Type.String({ minLength: 1, maxLength: 120 }),
  parentId: NullableId,
  sort: Type.Integer({ minimum: 0 }),
  revision: Type.Integer({ minimum: 1 }),
  createdAt: Instant,
  updatedAt: Instant,
  trashedAt: NullableInstant,
  /** PD-250 (Milestone 1018): present and true only for a flashcard deck, an ordinary collection that carries the deck flag (migration 0033); absent for every other collection. */
  deck: Type.Optional(Type.Boolean()),
  /** The collection list and tree routes only: the distinct items the list would show for this collection and everything inside it (not trashed, not archived, never vault items). */
  itemCount: Type.Optional(Type.Integer({ minimum: 0 })),
});
export type SaveSphereCollection = Static<typeof SaveSphereCollection>;

/** A collection and its children, recursively (an item is in a collection by reference, so a node holds no items). */
export const SaveSphereCollectionNode = Type.Cyclic({
  SaveSphereCollectionNode: Type.Object({
    id: Id,
    kind: strEnum(SAVESPHERE_COLLECTION_KINDS),
    name: Type.String({ minLength: 1, maxLength: 120 }),
    parentId: NullableId,
    sort: Type.Integer({ minimum: 0 }),
    revision: Type.Integer({ minimum: 1 }),
    createdAt: Instant,
    updatedAt: Instant,
    trashedAt: NullableInstant,
    deck: Type.Optional(Type.Boolean()),
    itemCount: Type.Optional(Type.Integer({ minimum: 0 })),
    children: Type.Array(Type.Ref('SaveSphereCollectionNode')),
  }),
}, 'SaveSphereCollectionNode');
export interface SaveSphereCollectionNode extends SaveSphereCollection {
  children: SaveSphereCollectionNode[];
}

export const SaveSphereCollectionCreateRequest = Type.Object(
  { id: Type.Optional(Id), name: Type.String({ minLength: 1, maxLength: 120 }), parentId: Type.Optional(NullableId) },
  { additionalProperties: false },
);
export type SaveSphereCollectionCreateRequest = Static<typeof SaveSphereCollectionCreateRequest>;

/** `name`, `parentId` or both (null moves to the root); the route refuses an empty request. Renames and moves are last-writer-wins, so there is no `basedOnRevision`. */
export const SaveSphereCollectionUpdateRequest = Type.Object(
  { name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })), parentId: Type.Optional(NullableId) },
  { additionalProperties: false },
);
export type SaveSphereCollectionUpdateRequest = Static<typeof SaveSphereCollectionUpdateRequest>;

export const SaveSphereCollectionReorderRequest = Type.Object(
  { parentId: NullableId, orderedIds: Type.Array(Id, { maxItems: 500 }) },
  { additionalProperties: false },
);
export type SaveSphereCollectionReorderRequest = Static<typeof SaveSphereCollectionReorderRequest>;

export const SaveSphereCollectionListQuery = Type.Object({ includeTrashed: Type.Optional(Bool) }, { additionalProperties: false });
export const SaveSphereCollectionsResponse = Type.Object({ collections: Type.Array(SaveSphereCollection) });
export type SaveSphereCollectionsResponse = Static<typeof SaveSphereCollectionsResponse>;
export const SaveSphereCollectionTreeResponse = Type.Object({ collections: Type.Array(SaveSphereCollectionNode) });
export type SaveSphereCollectionTreeResponse = Static<typeof SaveSphereCollectionTreeResponse>;

/** The query of the items of one collection: the item list's filters except the collection itself. */
export const SaveSphereCollectionItemsQuery = Type.Object(
  {
    includeDescendants: Type.Optional(Bool),
    tag: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    type: Type.Optional(strEnum(SAVESPHERE_LIST_ITEM_TYPES)),
    pinned: Type.Optional(Bool),
    archived: Type.Optional(Type.Union([Bool, Type.Literal('any')])),
    trashed: Type.Optional(Type.Union([Bool, Type.Literal('any')])),
    sort: Type.Optional(strEnum(SAVESPHERE_ITEM_SORTS)),
    direction: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')])),
    limit: Type.Optional(Limit),
    cursor: Type.Optional(Cursor),
  },
  { additionalProperties: false },
);
export const SaveSphereMembershipAddedResponse = Type.Object({ added: Type.Boolean() });
export type SaveSphereMembershipAddedResponse = Static<typeof SaveSphereMembershipAddedResponse>;
export const SaveSphereMembershipRemovedResponse = Type.Object({ removed: Type.Boolean() });
export type SaveSphereMembershipRemovedResponse = Static<typeof SaveSphereMembershipRemovedResponse>;

// ---- Tags -----------------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereTag = Type.Object({
  id: Id,
  /** Normalized: NFC, lowercase, collapsed whitespace, no leading `#`. */
  name: Type.String({ minLength: 1, maxLength: 64 }),
  createdAt: Instant,
  /** Items that carry it, not counting trashed ones. */
  itemCount: Type.Integer({ minimum: 0 }),
});
export type SaveSphereTag = Static<typeof SaveSphereTag>;
export const SaveSphereTagsResponse = Type.Object({ tags: Type.Array(SaveSphereTag) });
export type SaveSphereTagsResponse = Static<typeof SaveSphereTagsResponse>;
export const SaveSphereTagMergeRequest = Type.Object({ targetId: Id }, { additionalProperties: false });
export type SaveSphereTagMergeRequest = Static<typeof SaveSphereTagMergeRequest>;
export const SaveSphereTagMergeResponse = Type.Object({ moved: Type.Integer({ minimum: 0 }), tag: SaveSphereTag });
export type SaveSphereTagMergeResponse = Static<typeof SaveSphereTagMergeResponse>;

// ---- Links ----------------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereLink = Type.Object({
  id: Id,
  kind: strEnum(SAVESPHERE_LINK_KINDS),
  /** `wikilink` for a link derived from a body, `manual` for an owner-authored or system link. */
  source: Type.Union([Type.Literal('wikilink'), Type.Literal('manual')]),
  fromItemId: Id,
  fromBlockId: NullableId,
  /** Null for an unresolved wikilink (its `targetText` is kept until an item with that title appears). */
  toItemId: NullableId,
  toBlockId: NullableId,
  targetText: Type.Union([Type.String(), Type.Null()]),
  label: Type.Union([Type.String(), Type.Null()]),
  createdAt: Instant,
});
export type SaveSphereLink = Static<typeof SaveSphereLink>;

export const SaveSphereLinkCreateRequest = Type.Object(
  {
    fromItemId: Id,
    toItemId: Id,
    kind: strEnum(SAVESPHERE_MANUAL_LINK_KINDS),
    fromBlockId: Type.Optional(NullableId),
    toBlockId: Type.Optional(NullableId),
    label: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()])),
  },
  { additionalProperties: false },
);
export type SaveSphereLinkCreateRequest = Static<typeof SaveSphereLinkCreateRequest>;

export const SaveSphereLinkUpdateRequest = Type.Object(
  { label: Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()]) },
  { additionalProperties: false },
);
export type SaveSphereLinkUpdateRequest = Static<typeof SaveSphereLinkUpdateRequest>;

export const SaveSphereLinksResponse = Type.Object({ links: Type.Array(SaveSphereLink) });
export type SaveSphereLinksResponse = Static<typeof SaveSphereLinksResponse>;

export const SaveSphereBacklink = Type.Object({
  linkId: Id,
  kind: strEnum(SAVESPHERE_LINK_KINDS),
  source: Type.Union([Type.Literal('wikilink'), Type.Literal('manual')]),
  label: Type.Union([Type.String(), Type.Null()]),
  fromItemId: Id,
  fromTitle: Type.String(),
  fromTrashed: Type.Boolean(),
  /** The block in the source that holds the link: the anchor a backlink panel scrolls to. */
  fromBlockId: NullableId,
  /** The block in this item the link points at, when it names one. */
  toBlockId: NullableId,
  createdAt: Instant,
  /** The words of the source block that holds the link (32-SS6, Milestone 1096); null when there are none. Owner routes only: a guest's backlinks never carry it. */
  passage: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});
export type SaveSphereBacklink = Static<typeof SaveSphereBacklink>;

export const SaveSphereBacklinksQuery = Type.Object(
  { blockId: Type.Optional(Id), includeTrashed: Type.Optional(Bool), limit: Type.Optional(Limit), cursor: Type.Optional(Cursor) },
  { additionalProperties: false },
);
export const SaveSphereBacklinksResponse = Type.Object({ links: Type.Array(SaveSphereBacklink), nextCursor: Type.Union([Type.String(), Type.Null()]) });
export type SaveSphereBacklinksResponse = Static<typeof SaveSphereBacklinksResponse>;

// ---- Change feed ----------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereFeedEntry = Type.Object({
  seq: Type.Integer({ minimum: 1 }),
  entityKind: strEnum(SAVESPHERE_FEED_ENTITY_KINDS),
  /** The key; a set element is `<left>:<right>` (`member`: item then collection, `item-tag`: item then tag). */
  entityId: Type.String(),
  op: Type.Union([Type.Literal('upsert'), Type.Literal('delete')]),
  revision: Type.Integer({ minimum: 0 }),
  at: Instant,
  deviceId: Type.Union([Type.String(), Type.Null()]),
});
export type SaveSphereFeedEntry = Static<typeof SaveSphereFeedEntry>;

export const SaveSphereFeedQuery = Type.Object(
  { afterSeq: Type.Optional(Type.String({ pattern: '^(0|[1-9][0-9]{0,15})$' })), limit: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,3}$' })) },
  { additionalProperties: false },
);
export const SAVESPHERE_FEED_PAGE_DEFAULT = 500;
export const SAVESPHERE_FEED_PAGE_MAX = 1000;
export const SaveSphereFeedResponse = Type.Object({
  entries: Type.Array(SaveSphereFeedEntry),
  /** The cursor to ask for next: the last `seq` returned, or `afterSeq` when there was nothing new. */
  nextSeq: Type.Integer({ minimum: 0 }),
  hasMore: Type.Boolean(),
});
export type SaveSphereFeedResponse = Static<typeof SaveSphereFeedResponse>;

// ---- Errors on the wire ---------------------------------------------------------------------------------------------------------------------------

/**
 * The error body of every route above: the standard envelope (`code` is a `HUB_ERROR_CODES` value) plus `reason`, the SaveSphere reason (see
 * `SAVESPHERE_ERROR_REASONS`). The one body that carries more is the 409 of a conflict-copied edit: `outcome` is the merge result that was committed.
 */
export const SaveSphereErrorEnvelope = Type.Object({
  error: Type.Object({
    code: Type.String(),
    message: Type.String(),
    reason: Type.Optional(strEnum(SAVESPHERE_ERROR_REASONS)),
  }),
  outcome: Type.Optional(SaveSphereItemUpdateResult),
});
export type SaveSphereErrorEnvelope = Static<typeof SaveSphereErrorEnvelope>;

// ---- Metadata operations (replica outbox; routes arrive with Milestone 876) --------------------------------------------------------------------

const OpId = Type.String({ minLength: 1, maxLength: 128 });
const LinkEndpoint = { fromBlockId: Type.Optional(NullableId), toBlockId: Type.Optional(NullableId), label: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()])) };

/** The metadata operations a replica pushes, mirroring the Hub's `MetadataOp` (Milestone 865). Each carries ids the replica minted, so a replay is harmless. */
export const SaveSphereMetadataOp = Type.Union([
  Type.Object({
    type: Type.Literal('item.create'), id: Id, itemType: Type.String({ minLength: 1, maxLength: 32 }), title: Type.Optional(Type.String({ maxLength: 300 })),
    pinned: Type.Optional(Type.Boolean()), archived: Type.Optional(Type.Boolean()),
    tags: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 50 })), collectionIds: Type.Optional(Type.Array(Id, { maxItems: 50 })),
  }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('item.update'), id: Id, basedOnRevision: Type.Integer({ minimum: 1 }), patch: SaveSphereItemPatch, base: Type.Optional(SaveSphereItemMeta) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('item.trash'), id: Id }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('item.restore'), id: Id }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('collection.create'), id: Id, name: Type.String({ minLength: 1, maxLength: 120 }), parentId: Type.Optional(NullableId) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('collection.rename'), id: Id, name: Type.String({ minLength: 1, maxLength: 120 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('collection.move'), id: Id, parentId: NullableId }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('collection.trash'), id: Id }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('collection.restore'), id: Id }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('member.add'), itemId: Id, collectionId: Id }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('member.remove'), itemId: Id, collectionId: Id }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('tag.add'), itemId: Id, name: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('tag.remove'), itemId: Id, name: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('link.create'), id: Type.Optional(Id), fromItemId: Id, toItemId: Id, kind: strEnum(SAVESPHERE_MANUAL_LINK_KINDS), ...LinkEndpoint }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('link.remove'), id: Id }, { additionalProperties: false }),
]);
export type SaveSphereMetadataOp = Static<typeof SaveSphereMetadataOp>;
export const SAVESPHERE_METADATA_OP_TYPES = [
  'item.create', 'item.update', 'item.trash', 'item.restore', 'collection.create', 'collection.rename', 'collection.move', 'collection.trash', 'collection.restore',
  'member.add', 'member.remove', 'tag.add', 'tag.remove', 'link.create', 'link.remove',
] as const;

/** An operation with its idempotency key (`opId` is unique per device) and the time the edit was made. */
export const SaveSphereMetadataOpEnvelope = Type.Object(
  { opId: OpId, at: Instant, op: SaveSphereMetadataOp },
  { additionalProperties: false },
);
export type SaveSphereMetadataOpEnvelope = Static<typeof SaveSphereMetadataOpEnvelope>;
