import Type, { type Static } from 'typebox';
import { SaveSphereAttachment } from './savesphere-attachments.schema.js';
import { SaveSphereBookmark } from './savesphere-capture.schema.js';
import { SaveSphereCommentAnchor, SaveSphereCommentAuthor } from './savesphere-comments.schema.js';
import { SAVESPHERE_OWNER_OP_TYPES, SaveSphereOwnerOp } from './savesphere-replica-owner-ops.schema.js';
import {
  HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN, SAVESPHERE_METADATA_OP_TYPES, SAVESPHERE_UPDATE_STATUSES, SaveSphereCollection, SaveSphereFeedEntry, SaveSphereItem, SaveSphereLink,
  SaveSphereMetadataOp, SaveSphereTag,
} from './savesphere-notes.schema.js';
import { SaveSphereReminder } from './savesphere-reminders-routes.schema.js';
import { SAVESPHERE_STRUCTURE_OP_TYPES, SaveSphereReplicaStructureOutcome, SaveSphereStructureOp } from './savesphere-replica-structure-ops.schema.js';
import { SaveSphereCardReview, SaveSphereCardState } from './savesphere-srs-routes.schema.js';
import { SaveSphereTaskCompletion } from './savesphere-tasks-routes.schema.js';
import { SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSphereSavedSearch, SaveSpherePropertyDef, SaveSphereView } from './savesphere-structure.schema.js';

/**
 * The SaveSphere replica routes (32-SS2, Milestone 876, PD-158, PD-159, PD-169, PD-171, PD-174): how a device (the Device Agent on desktop, the Android app)
 * enables, previews, confirms and then synchronizes a full replica of its owner's notes and files. They sit under `/api/v1/savesphere/replica/` and are the
 * DEVICE-credential counterpart of the owner routes of Milestone 867.
 *
 * Credential, on every route: a DEVICE TOKEN (`Authorization: Bearer ddt_...`) of an active desktop-kind device (Android enrolls as one). An owner cookie or an owner
 * bearer is 403 (an owner credential never acts as a device), an ingest token or nothing is 401, a revoked or expired device token is 401 (identical to an unknown
 * one). Past the token, the device must have CONSENTED to the `savesphere` sync category: its own last `PUT /sync/state` report carries `categories.savesphere: true`.
 * Without it the answer is 403 `category-disabled`. The control steps then form a state machine kept in the Hub's `replicas` row:
 *
 * - `POST /replica/enable`     records the intent (category consent required). Idempotent; a replica that is already confirmed stays confirmed.
 * - `GET  /replica/preview`    the first-sync preview (needs `enable`; `?budgetBytes` evaluates another budget). Writes nothing, audits nothing.
 * - `POST /replica/confirm`    records the budget and the owner's confirmation (needs `enable`). Only after it may anything be downloaded.
 * - `GET  /replica/budgets`, `PUT /replica/budgets`   read and change this device's budget (and report the bytes it holds).
 * - `POST /replica/disable`    stops the replica and forgets its cursor and confirmation, so the next `enable` needs a fresh preview and confirmation (a rebase).
 *                              The one route that needs no category consent, so a device can always leave.
 * - `GET  /replica/feed`       the metadata change feed after a cursor, tombstones (`op: delete`) included (needs `confirm`).
 * - `POST /replica/entities`   the current full bodies of the entities a feed page names (at most 100 refs; needs `confirm`; see below).
 * - `POST /replica/ops`        a batch of metadata operations and, from 32-SS5 Milestone 1021, structure operations (property values, task completion, reminders, the journal, card reviews: see
 *                              `savesphere-replica-structure-ops.schema.ts`), at most 100 and 512 KiB, each applied once per `(device, opId)` (needs `confirm`).
 * - `GET  /replica/items/:id/doc`, `POST` and `GET /replica/items/:id/doc/updates`   the document rebase snapshot, update push and numbered pull (needs `confirm`).
 * - `GET  /replica/blobs/:sha` an attachment's bytes with `Range` (needs `confirm`).
 * - `POST /replica/items/:id/attachments`   adopts a COMPLETED upload of THIS device (the 32-SS3 streaming transport) as the item's attachment: the device-credential counterpart of the
 *                              owner's `POST /items/:id/attachments` (32-SS4, Milestone 972, PD-223; body and response are the owner route's, the same service and the same
 *                              `savesphere.attachment-added` audit row with this device as the actor). Needs `confirm`; the item must be a note, file or bookmark the replica can see
 *                              (anything else, a vault id included, is 404); a trashed item, a second original and another principal's upload answer as on the owner route.
 *
 * The VAULT is never reachable here: vault items have no row in `items`, never write the feed and have no body, so the feed, the operations and the document and
 * blob routes can neither return nor create one (an operation that names a vault type is `rejected` with reason `vault-type`).
 *
 * Audit: `savesphere.replica-enabled`, `-confirmed` and `-disabled` (device id and counts only) and `savesphere.replica-refused` (a device refused for missing
 * consent, at most once an hour per device and reason; closed reason, no body). Sync traffic itself (feed, operations, documents, blobs) is not audited, except through
 * the notes services' own closed `savesphere.*` events for a committed change.
 */
export const HUB_SAVESPHERE_REPLICA_PATH = `${HUB_SAVESPHERE_PATH}/replica`;
export const HUB_SAVESPHERE_REPLICA_PATHS = {
  enable: `${HUB_SAVESPHERE_REPLICA_PATH}/enable`,
  preview: `${HUB_SAVESPHERE_REPLICA_PATH}/preview`,
  confirm: `${HUB_SAVESPHERE_REPLICA_PATH}/confirm`,
  budgets: `${HUB_SAVESPHERE_REPLICA_PATH}/budgets`,
  disable: `${HUB_SAVESPHERE_REPLICA_PATH}/disable`,
  feed: `${HUB_SAVESPHERE_REPLICA_PATH}/feed`,
  entities: `${HUB_SAVESPHERE_REPLICA_PATH}/entities`,
  ops: `${HUB_SAVESPHERE_REPLICA_PATH}/ops`,
  blobs: `${HUB_SAVESPHERE_REPLICA_PATH}/blobs`,
} as const;
const seg = encodeURIComponent;
export const saveSphereReplicaBlobPath = (sha256: string): string => `${HUB_SAVESPHERE_REPLICA_PATHS.blobs}/${seg(sha256)}`;
export const saveSphereReplicaItemDocPath = (id: string): string => `${HUB_SAVESPHERE_REPLICA_PATH}/items/${seg(id)}/doc`;
export const saveSphereReplicaItemAttachmentsPath = (id: string): string => `${HUB_SAVESPHERE_REPLICA_PATH}/items/${seg(id)}/attachments`;
export const saveSphereReplicaItemDocUpdatesPath =(id: string): string => `${saveSphereReplicaItemDocPath(id)}/updates`;

/** The sync category a device must have consented to (the id of `SYNC_WIRE_CATEGORY_IDS`; contracts cannot import `@dude-devtools/sync`). */
export const SAVESPHERE_REPLICA_CATEGORY = 'savesphere';

/**
 * The version of the replica feed (32-SS6, Milestone 1080). A replica states it on every feed pull (`feedVersion`); an older one is refused (409 `replica-outdated`), because the feed now names kinds it would skip past
 * and lose. 2 adds the comment and mark kinds. A replica that moves to it resets its feed cursor to 0 and reads everything again (pins, resurfacing choices and comment rows were already passed).
 */
export const SAVESPHERE_REPLICA_FEED_VERSION = 2;

/** Limits of one operation batch: the Sync Protocol Minimum Acceptance Contract numbers (PD-158), 100 operations and 512 KiB. */
export const SAVESPHERE_REPLICA_OPS_MAX = 100;
export const SAVESPHERE_REPLICA_OPS_BODY_LIMIT = 512 * 1024;

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
/** Mirrors `@dude-devtools/savesphere` `budget.ts` (a Hub spec asserts the two agree): defaults per platform and the owner-adjustable bounds. Android enrolls as a desktop-kind device, so the platform comes from its registration. */
export const SAVESPHERE_REPLICA_PLATFORMS = ['desktop', 'android'] as const;
export type SaveSphereReplicaPlatform = (typeof SAVESPHERE_REPLICA_PLATFORMS)[number];
export const SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES: Readonly<Record<SaveSphereReplicaPlatform, number>> = { desktop: 10 * GIB, android: 2 * GIB };
export const SAVESPHERE_REPLICA_BUDGET_LIMITS = { minBytes: 256 * MIB, maxBytes: 1024 * GIB } as const;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);
const Count = Type.Integer({ minimum: 0 });
const Bytes = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const BudgetBytes = Type.Integer({ minimum: SAVESPHERE_REPLICA_BUDGET_LIMITS.minBytes, maximum: SAVESPHERE_REPLICA_BUDGET_LIMITS.maxBytes });
const Platform = strEnum(SAVESPHERE_REPLICA_PLATFORMS);

// ---- Control: state, enable, preview, confirm, budgets, disable ----------------------------------------------------------------------------------

/** The Hub's record of one device's replica. */
export const SaveSphereReplicaState = Type.Object({
  /** `enable` was called and `disable` has not been since. */
  enabled: Type.Boolean(),
  /** The first-sync preview and budget were confirmed: feed, operations, documents and blobs are open. */
  confirmed: Type.Boolean(),
  confirmedAt: NullableInstant,
  platform: Platform,
  budgetBytes: Bytes,
  /** The bytes the replica last reported holding (`PUT /replica/budgets`). */
  usedBytes: Bytes,
  /** The feed cursor the device last acknowledged (the `afterSeq` of its newest feed pull). */
  lastSeq: Count,
  lastSyncedAt: NullableInstant,
  /** The Hub's newest feed number now. */
  headSeq: Count,
  /**
   * The owner key of the deterministic journal entry ids (`journalItemId`, 32-SS5 Milestone 1021, PD-249): the owner id, which is not a secret. A replica needs it to open today's entry OFFLINE under the id every other
   * replica and the Hub derive. Absent from an older Hub and while the owner is not bootstrapped.
   */
  ownerKey: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
}, { additionalProperties: false });
export type SaveSphereReplicaState = Static<typeof SaveSphereReplicaState>;

/** `enable` and `disable` take an empty object (the credential and the registered platform say everything else). */
export const SaveSphereReplicaEmptyRequest = Type.Object({}, { additionalProperties: false });

export const SaveSphereReplicaPreviewQuery = Type.Object(
  { budgetBytes: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,15}$' })) },
  { additionalProperties: false },
);
export type SaveSphereReplicaPreviewQuery = Static<typeof SaveSphereReplicaPreviewQuery>;

/**
 * What a first sync would copy to this device, before anything is downloaded (PD-171). The vault is never counted (`vaultExcluded` is always `true`).
 * `requiredBytes` is the part that is never evicted (metadata, estimated, plus every document's merged state); attachments are optional and fill what is left of
 * the budget, newest first, pinned items first (`attachmentsFit*`). `fits` is about the required part, `allFits` about everything.
 */
export const SaveSphereReplicaPreview = Type.Object({
  platform: Platform,
  budgetBytes: Bytes,
  defaultBudgetBytes: Bytes,
  minBudgetBytes: Bytes,
  maxBudgetBytes: Bytes,
  vaultExcluded: Type.Literal(true),
  counts: Type.Object({
    /** Live and trashed items together (notes, files and, from Milestone 898, bookmarks). */
    items: Count, notes: Count, files: Count, trashedItems: Count, collections: Count, tags: Count, links: Count,
    /** Bookmarks among `items` (PD-182, Milestone 898); absent from an older Hub, which counted no bookmark. */
    bookmarks: Type.Optional(Count),
    /** Attachments of items that are not trashed, trashed attachments excluded. */
    attachments: Count,
  }, { additionalProperties: false }),
  documentBytes: Bytes,
  attachmentBytes: Bytes,
  metadataBytesEstimate: Bytes,
  requiredBytes: Bytes,
  totalBytes: Bytes,
  fits: Type.Boolean(),
  allFits: Type.Boolean(),
  /** Bytes the required part is over the budget, zero when it fits. */
  overByBytes: Bytes,
  attachmentsFitCount: Count,
  attachmentsFitBytes: Bytes,
  headSeq: Count,
}, { additionalProperties: false });
export type SaveSphereReplicaPreview = Static<typeof SaveSphereReplicaPreview>;

export const SaveSphereReplicaConfirmRequest = Type.Object({ budgetBytes: Type.Optional(BudgetBytes) }, { additionalProperties: false });
export type SaveSphereReplicaConfirmRequest = Static<typeof SaveSphereReplicaConfirmRequest>;

export const SaveSphereReplicaBudget = Type.Object({
  platform: Platform,
  budgetBytes: Bytes,
  defaultBudgetBytes: Bytes,
  minBudgetBytes: Bytes,
  maxBudgetBytes: Bytes,
  usedBytes: Bytes,
}, { additionalProperties: false });
export type SaveSphereReplicaBudget = Static<typeof SaveSphereReplicaBudget>;

/** At least one of the two. `budgetBytes` is checked against the bounds above (a value outside them is 400); `usedBytes` is the replica's own report. */
export const SaveSphereReplicaBudgetRequest = Type.Object(
  { budgetBytes: Type.Optional(BudgetBytes), usedBytes: Type.Optional(Bytes) },
  { additionalProperties: false, minProperties: 1 },
);
export type SaveSphereReplicaBudgetRequest = Static<typeof SaveSphereReplicaBudgetRequest>;

// ---- Feed -----------------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereReplicaFeedQuery = Type.Object(
  { afterSeq: Type.Optional(Type.String({ pattern: '^(0|[1-9][0-9]{0,15})$' })), limit: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,3}$' })), feedVersion: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,3}$' })) },
  { additionalProperties: false },
);
export type SaveSphereReplicaFeedQuery = Static<typeof SaveSphereReplicaFeedQuery>;

/** The owner feed page plus the head, so a replica knows how far behind it is. Tombstones are the `op: delete` rows. */
export const SaveSphereReplicaFeedResponse = Type.Object({
  entries: Type.Array(SaveSphereFeedEntry),
  nextSeq: Type.Integer({ minimum: 0 }),
  hasMore: Type.Boolean(),
  headSeq: Count,
}, { additionalProperties: false });
export type SaveSphereReplicaFeedResponse = Static<typeof SaveSphereReplicaFeedResponse>;

// ---- Entities -------------------------------------------------------------------------------------------------------------------------------------

/** The most entity references one `POST /replica/entities` call may name. */
export const SAVESPHERE_REPLICA_ENTITIES_MAX = 100;
/**
 * The kinds a feed row can ask for bodies of. A `member` or `item-tag` row is read through its item (the item row carries both sets); a `doc` row through the document routes.
 * A `bookmark` row (Milestone 898) names the bookmark item's id and is answered in `bookmarks`. A `passages` row (Milestone 988) names an item's id and is answered in `passages`.
 * The five structure kinds (32-SS5, Milestone 1007) name the entity's own id and are answered in `itemTypes`, `propertyDefs`, `itemProperties`, `views` and `savedSearches`; an `item-property` row's id is
 * `<itemId>:<propertyId>` (split at the first colon) and, because a seeded built-in type or property id has colons too, a reference id may hold colons (`SAVESPHERE_REPLICA_REF_ID_PATTERN`).
 * A `task-completion` row (32-SS5, Milestone 1015, PD-247) names one completion log row by its id and is answered in `taskCompletions`. A `reminder` row (Milestone 1016, PD-248) names one reminder by its id and is answered in `reminders`.
 * A `card-review` row (Milestone 1018, PD-250) names one row of the append-only review log by its id and is answered in `cardReviews`; a `card-state` row names one card's derived state by `<itemId>:<ordinal>` and is answered in `cardStates`.
 */
export const SAVESPHERE_REPLICA_ENTITY_KINDS = ['item', 'collection', 'tag', 'link', 'attachment', 'bookmark', 'passages', 'item-type', 'property-def', 'item-property', 'view', 'saved-search', 'task-completion', 'reminder', 'card-review', 'card-state', 'comment-thread', 'comment', 'mark'] as const;
export type SaveSphereReplicaEntityKind = (typeof SAVESPHERE_REPLICA_ENTITY_KINDS)[number];

/** The derived passage kinds a replica is fed (PD-232, PD-254): recognized text of scans and images, annotation text, transcripts and stored summaries. `ink` is derived on the replica, never fed; proposals, threads and embeddings are never passages. */
export const SAVESPHERE_REPLICA_PASSAGE_KINDS = ['ocr', 'annotation', 'transcript', 'summary'] as const;

/**
 * One fed passage: text only, with its anchor. `page` is 1-based (0 for a single image); `attachmentId` names the PDF or image the text was found in, or null when the Hub could not tell
 * (an annotation of an item with several PDF layers: the viewer opens the item's PDF). No region: the engines report none yet.
 */
export const SaveSphereReplicaPassage = Type.Object({
  kind: strEnum(SAVESPHERE_REPLICA_PASSAGE_KINDS),
  blockId: Type.String({ minLength: 1, maxLength: 64 }),
  text: Type.String({ minLength: 1, maxLength: 4000 }),
  page: Type.Integer({ minimum: 0, maximum: 100_000 }),
  attachmentId: Type.Union([Id, Type.Null()]),
}, { additionalProperties: false });
export type SaveSphereReplicaPassage = Static<typeof SaveSphereReplicaPassage>;

/**
 * The CURRENT derived passages of one item, bounded (at most 400 passages and 262,144 characters; `truncated` says something was left out). A replica replaces what it holds for the item with this
 * list. Annotation passages come first, then scan passages by page.
 */
export const SaveSphereReplicaItemPassages = Type.Object({
  itemId: Id,
  passages: Type.Array(SaveSphereReplicaPassage, { maxItems: 400 }),
  truncated: Type.Boolean(),
}, { additionalProperties: false });
export type SaveSphereReplicaItemPassages = Static<typeof SaveSphereReplicaItemPassages>;

/** One comment thread as a replica holds it (32-SS6, Milestone 1080). The replica is the owner's, so the quote is always sent. Its comments are `comment` entities. */
export const SaveSphereReplicaCommentThread = Type.Object({
  id: Type.String({ pattern: SAVESPHERE_ID_PATTERN }),
  itemId: Type.String({ pattern: SAVESPHERE_ID_PATTERN }),
  anchor: SaveSphereCommentAnchor,
  quote: Type.String(),
  orphaned: Type.Boolean(),
  resolved: Type.Union([Type.Object({ at: Type.String({ minLength: 1, maxLength: 40 }), by: SaveSphereCommentAuthor }, { additionalProperties: false }), Type.Null()]),
  revision: Type.Integer({ minimum: 1 }),
  createdAt: Type.String({ minLength: 1, maxLength: 40 }),
  updatedAt: Type.String({ minLength: 1, maxLength: 40 }),
}, { additionalProperties: false });
export type SaveSphereReplicaCommentThread = Static<typeof SaveSphereReplicaCommentThread>;

export const SaveSphereReplicaComment = Type.Object({
  id: Type.String({ pattern: SAVESPHERE_ID_PATTERN }),
  threadId: Type.String({ pattern: SAVESPHERE_ID_PATTERN }),
  itemId: Type.String({ pattern: SAVESPHERE_ID_PATTERN }),
  author: SaveSphereCommentAuthor,
  /** Written by the owner: it may be edited (any comment may be deleted). */
  mine: Type.Boolean(),
  body: Type.String(),
  revision: Type.Integer({ minimum: 1 }),
  createdAt: Type.String({ minLength: 1, maxLength: 40 }),
  editedAt: Type.Union([Type.String({ minLength: 1, maxLength: 40 }), Type.Null()]),
}, { additionalProperties: false });
export type SaveSphereReplicaComment = Static<typeof SaveSphereReplicaComment>;

export const SAVESPHERE_REPLICA_MARK_KINDS = ['item', 'collection', 'view', 'saved-search', 'attachment', 'task-completion'] as const;
export type SaveSphereReplicaMarkKind = (typeof SAVESPHERE_REPLICA_MARK_KINDS)[number];

/**
 * What the owner's screens mark on one thing (32-SS6, Milestone 1080): shared with people or by a public link, made or written by a guest, and the open suggestions of an item. The feed kind `mark` and this entity are
 * keyed by `<kind>:<id>`; a `delete` row means nothing is marked any more. A mark may arrive before or after the thing it marks.
 */
export const SaveSphereReplicaMark = Type.Object({
  kind: strEnum(SAVESPHERE_REPLICA_MARK_KINDS),
  id: Type.String({ pattern: '^[A-Za-z0-9_:-]{1,64}$' }),
  people: Type.Boolean(),
  link: Type.Boolean(),
  /** How it is reached (items; `notebook` for a shared notebook). */
  via: Type.Array(strEnum(['item', 'notebook', 'query', 'included'] as const), { maxItems: 4 }),
  /** A notebook reached only as a task list. */
  tasksOnly: Type.Boolean(),
  guestCreated: Type.Boolean(),
  guestWritten: Type.Boolean(),
  /** The guest who last changed it, when a guest made or wrote it. */
  guestName: Type.Union([Type.String({ minLength: 1, maxLength: 100 }), Type.Null()]),
  lastGuestEditAt: Type.Union([Type.String({ minLength: 1, maxLength: 40 }), Type.Null()]),
  /** Open suggested fields of an item (inbox). */
  suggestionCount: Type.Integer({ minimum: 0, maximum: 100 }),
}, { additionalProperties: false });
export type SaveSphereReplicaMark = Static<typeof SaveSphereReplicaMark>;

/** An entity reference id: a writer-minted id, a seeded `builtin:` id, or an `item-property` key (`<itemId>:<propertyId>`, at most 64 + 1 + 64 characters). */
export const SAVESPHERE_REPLICA_REF_ID_PATTERN = '^[A-Za-z0-9_:-]{1,129}$';
const RefId = Type.String({ pattern: SAVESPHERE_REPLICA_REF_ID_PATTERN });
export const SaveSphereReplicaEntityRef = Type.Object({ kind: strEnum(SAVESPHERE_REPLICA_ENTITY_KINDS), id: RefId }, { additionalProperties: false });
export type SaveSphereReplicaEntityRef = Static<typeof SaveSphereReplicaEntityRef>;

/** Duplicate references are answered once. */
export const SaveSphereReplicaEntitiesRequest = Type.Object(
  { refs: Type.Array(SaveSphereReplicaEntityRef, { minItems: 1, maxItems: SAVESPHERE_REPLICA_ENTITIES_MAX }) },
  { additionalProperties: false },
);
export type SaveSphereReplicaEntitiesRequest = Static<typeof SaveSphereReplicaEntitiesRequest>;

/**
 * What the Hub holds NOW for each reference, in the row shapes of the owner routes, each list in request order. A reference that names nothing the replica may see is
 * in `missing` and has no body: an entity that is gone (a purge wrote its feed tombstone), an id that never existed, and any id that belongs to the vault, which is
 * never distinguishable from the others and never returned. A trashed item, collection or attachment is NOT missing: its row carries `trashedAt`. A link or an
 * attachment whose item is not a note or a file is `missing` too.
 */
export const SaveSphereReplicaEntitiesResponse = Type.Object({
  items: Type.Array(SaveSphereItem),
  collections: Type.Array(SaveSphereCollection),
  tags: Type.Array(SaveSphereTag),
  links: Type.Array(SaveSphereLink),
  attachments: Type.Array(SaveSphereAttachment),
  /**
   * The bookmark rows asked for with kind `bookmark` (Milestone 898), keyed by `itemId`. Present ONLY when at least one `bookmark` reference was sent, so an older client that never asks
   * for one still parses the answer. A bookmark whose item is gone, or that is not a bookmark, is in `missing`; a bookmark of a trashed item is returned (its item row carries `trashedAt`).
   */
  bookmarks: Type.Optional(Type.Array(SaveSphereBookmark)),
  /**
   * The derived passages asked for with kind `passages` (Milestone 988, PD-232), one entry per item that has some. Present ONLY when at least one `passages` reference was sent. An item with no
   * derived passages left, an id that is gone and any vault id are in `missing` (a replica then removes what it holds).
   */
  passages: Type.Optional(Type.Array(SaveSphereReplicaItemPassages)),
  /**
   * The structure entities asked for with kinds `item-type`, `property-def`, `item-property`, `view` and `saved-search` (32-SS5, Milestone 1007, PD-243 to PD-246), each list present ONLY when at least one reference of
   * its kind was sent (an older client that never asks still parses the answer). A soft-deleted type, definition, view or saved search is returned with `deletedAt` set; a stored value is returned for a live, stored
   * (non-computed) definition of an item a replica may hold. Anything else, a vault id included, is in `missing`.
   */
  itemTypes: Type.Optional(Type.Array(SaveSphereItemTypeDef)),
  propertyDefs: Type.Optional(Type.Array(SaveSpherePropertyDef)),
  itemProperties: Type.Optional(Type.Array(SaveSphereItemProperty)),
  views: Type.Optional(Type.Array(SaveSphereView)),
  savedSearches: Type.Optional(Type.Array(SaveSphereSavedSearch)),
  /**
   * The completion log rows asked for with kind `task-completion` (32-SS5, Milestone 1015, PD-247), present ONLY when at least one such reference was sent. A row that was withdrawn by an undo, pruned, or whose task is
   * gone or is not a task a replica may hold (a vault id included) is in `missing`.
   */
  taskCompletions: Type.Optional(Type.Array(SaveSphereTaskCompletion)),
  /** The reminders asked for with kind `reminder` (Milestone 1016, PD-248), present ONLY when at least one such reference was sent. A deleted reminder, or one whose item is gone, trashed or not replicable, is in `missing`. */
  reminders: Type.Optional(Type.Array(SaveSphereReminder)),
  /** The review log rows asked for with kind `card-review` (Milestone 1018, PD-250), present ONLY when at least one such reference was sent. A row whose item is gone, trashed or not replicable is in `missing`. */
  cardReviews: Type.Optional(Type.Array(SaveSphereCardReview)),
  /** The card states asked for with kind `card-state` (Milestone 1018), present ONLY when at least one such reference was sent. A state whose item is gone, trashed or not replicable is in `missing`. */
  cardStates: Type.Optional(Type.Array(SaveSphereCardState)),
  /** The comment threads and comments asked for (32-SS6, Milestone 1080), each key present only when one was asked for. A deleted row, or one of an item a replica may not hold, is in `missing`. */
  commentThreads: Type.Optional(Type.Array(SaveSphereReplicaCommentThread)),
  comments: Type.Optional(Type.Array(SaveSphereReplicaComment)),
  /** The marks asked for with kind `mark` (reference id `<kind>:<id>`); one that no longer marks anything is in `missing`. */
  marks: Type.Optional(Type.Array(SaveSphereReplicaMark)),
  missing: Type.Array(SaveSphereReplicaEntityRef),
}, { additionalProperties: false });
export type SaveSphereReplicaEntitiesResponse = Static<typeof SaveSphereReplicaEntitiesResponse>;

// ---- Metadata operations --------------------------------------------------------------------------------------------------------------------------

/** The operations a replica may push: the metadata operations (Milestone 865) and the structure operations (32-SS5, Milestone 1021). */
export const SaveSphereReplicaOp = Type.Union([SaveSphereMetadataOp, SaveSphereStructureOp, SaveSphereOwnerOp]);
export type SaveSphereReplicaOp = Static<typeof SaveSphereReplicaOp>;
export const SAVESPHERE_REPLICA_OP_TYPES = [...SAVESPHERE_METADATA_OP_TYPES, ...SAVESPHERE_STRUCTURE_OP_TYPES, ...SAVESPHERE_OWNER_OP_TYPES] as const;

/** An operation with its idempotency key (`opId` is unique per device) and the time the edit was made. */
export const SaveSphereReplicaOpEnvelope = Type.Object(
  { opId: Type.String({ minLength: 1, maxLength: 128 }), at: Instant, op: SaveSphereReplicaOp },
  { additionalProperties: false },
);
export type SaveSphereReplicaOpEnvelope = Static<typeof SaveSphereReplicaOpEnvelope>;

export const SaveSphereReplicaOpsRequest = Type.Object(
  { ops: Type.Array(SaveSphereReplicaOpEnvelope, { minItems: 1, maxItems: SAVESPHERE_REPLICA_OPS_MAX }) },
  { additionalProperties: false },
);
export type SaveSphereReplicaOpsRequest = Static<typeof SaveSphereReplicaOpsRequest>;

/**
 * How an applied operation landed. For `item.update`, `status` is `applied`, `merged` (a stale edit merged field by field), `unchanged` or `conflict-copied` (it could
 * only be settled by a new `conflict-of` copy, `conflictCopyId`, flagged for review, PD-159). `deletedEdit` is true when the edit reached an item that is in the trash
 * elsewhere: it was applied, the item stays in the trash with its clock reset and is flagged for review, never dropped.
 */
export const SaveSphereReplicaOpOutcome = Type.Object({
  type: strEnum(SAVESPHERE_REPLICA_OP_TYPES),
  status: Type.Optional(strEnum(SAVESPHERE_UPDATE_STATUSES)),
  conflictCopyId: Type.Optional(Id),
  deletedEdit: Type.Optional(Type.Literal(true)),
  /** `link.create`: the link's id (an identical link that already existed keeps its own, not the one sent). */
  linkId: Type.Optional(Id),
  ...SaveSphereReplicaStructureOutcome,
}, { additionalProperties: false });
export type SaveSphereReplicaOpOutcome = Static<typeof SaveSphereReplicaOpOutcome>;

/** The service rule an operation broke (the `SaveSphereError` codes, plus `invalid` for anything else the services refuse). */
export const SAVESPHERE_REPLICA_REJECT_REASONS = [
  'invalid', 'not-found', 'exists', 'vault-type', 'type-immutable', 'cycle', 'depth-exceeded', 'limit-exceeded', 'stale-revision', 'tag-exists', 'upload-not-complete',
  // The structure operations (32-SS5, Milestone 1021): a value the validator refused, a property the item's type lacks or that is computed, a task undo whose task moved on.
  'invalid-value', 'unknown-property', 'computed-property', 'stale-plan',
] as const;

/**
 * One result per operation, in order. `applied`: it ran now (`appliedSeq` is the newest feed row it wrote, or null when it changed nothing). `duplicate`: the
 * `(device, opId)` pair was applied before and nothing ran (`appliedSeq` is the first application's, so a retry is safe). `rejected`: a service rule refused it and
 * nothing of it was written (no `applied_ops` row, so the replica may fix and resend under a new id); the rest of the batch is unaffected.
 */
export const SaveSphereReplicaOpResult = Type.Union([
  Type.Object({ opId: Type.String(), status: Type.Literal('applied'), appliedSeq: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]), outcome: SaveSphereReplicaOpOutcome }, { additionalProperties: false }),
  Type.Object({ opId: Type.String(), status: Type.Literal('duplicate'), appliedSeq: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]) }, { additionalProperties: false }),
  Type.Object({ opId: Type.String(), status: Type.Literal('rejected'), reason: strEnum(SAVESPHERE_REPLICA_REJECT_REASONS), message: Type.String() }, { additionalProperties: false }),
]);
export type SaveSphereReplicaOpResult = Static<typeof SaveSphereReplicaOpResult>;

export const SaveSphereReplicaOpsResponse = Type.Object({
  results: Type.Array(SaveSphereReplicaOpResult),
  headSeq: Count,
}, { additionalProperties: false });
export type SaveSphereReplicaOpsResponse = Static<typeof SaveSphereReplicaOpsResponse>;
