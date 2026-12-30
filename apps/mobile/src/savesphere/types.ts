import type {
  SaveSphereAttachment, SaveSphereBookmark, SaveSphereCardReview, SaveSphereCardState, SaveSphereCollection, SaveSphereComment, SaveSphereCommentThread, SaveSphereItem, SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSphereLink, SaveSpherePropertyDef,
  SaveSphereReminder, SaveSphereReplicaComment, SaveSphereReplicaCommentThread, SaveSphereReplicaItemPassages, SaveSphereReplicaMark, SaveSphereReplicaOpEnvelope, SaveSphereReplicaOpResult, SaveSphereSavedSearch, SaveSphereTag, SaveSphereTaskCompletion, SaveSphereView,
} from '@dude-devtools/contracts/hub';
import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import type { QueryIssue } from '@dude-devtools/savesphere/query-model';
import type { PassageFieldKind } from '@dude-devtools/savesphere/item';

/** The closed reasons a replica service refuses a call (a caller bug or a rule, never a Hub answer). */
export type ReplicaErrorCode =
  | 'vault-type' | 'unknown-item' | 'not-a-note' | 'not-a-canvas' | 'invalid' | 'update-too-large' | 'doc-too-large' | 'gap' | 'stale-snapshot' | 'not-enabled'
  | 'pending-changes' | 'duplicate-op' | 'unknown-op' | 'limit' | 'invalid-query' | 'hub-only' | 'not-found'
  // The structure edits (32-SS5, Milestone 1021): the replica does not know the owner key yet (`not-synced`), and the closed refusals of the portable planners, which are also the reasons the Hub rejects with.
  | 'not-synced' | 'invalid-value' | 'unknown-property' | 'computed-property' | 'stale-plan' | 'already-finished' | 'not-recurring' | 'series-over' | 'invalid-time' | 'unchanged' | 'derived' | 'invalid-date' | 'nothing-to-undo';

export class ReplicaError extends Error {
  constructor(readonly code: ReplicaErrorCode, message: string) {
    super(message);
    this.name = 'ReplicaError';
  }
}

/** A query the portable validator refused (32-SS5, Milestone 1013): `issues` are the closed codes and paths of `validateQuery`; the message lists them. */
export class ReplicaQueryError extends ReplicaError {
  constructor(readonly issues: readonly QueryIssue[]) {
    super('invalid-query', `The query is not valid: ${issues.slice(0, 5).map(issue => `${issue.code}${issue.path === '' ? '' : ` at ${issue.path}`}`).join(', ')}${issues.length > 5 ? `, and ${issues.length - 5} more` : ''}.`);
    this.name = 'ReplicaQueryError';
  }
}

/** Why a replica refuses a view or search: the closed `hub-only` reasons. Hybrid and semantic search need the Hub's vector index (PD-255, PD-246). */
export const REPLICA_HUB_ONLY_REASONS = ['vector-search'] as const;
export type ReplicaHubOnlyReason = (typeof REPLICA_HUB_ONLY_REASONS)[number];

export class ReplicaHubOnlyError extends ReplicaError {
  constructor(readonly reason: ReplicaHubOnlyReason, message: string) {
    super('hub-only', message);
    this.name = 'ReplicaHubOnlyError';
  }
}

/**
 * The item types a replica holds (PD-182, PD-218, PD-243): the vault types are never stored. `canvas` is held, synced and created by the replica service (Milestone 1080); `task`, `journal`, `flashcard`, `person` and `event`
 * (32-SS5, Milestone 1006) are note-like (`isNoteLikeItemType`) and are held and synced, never created here before the Milestone that builds their screens.
 */
export type ReplicaItemType = 'note' | 'file' | 'bookmark' | 'canvas' | 'task' | 'journal' | 'flashcard' | 'person' | 'event';
/** Why an item is in the inbox (PD-183), as the Hub spells it. */
export type ReplicaInboxReason = 'capture' | 'duplicate' | 'needs-review' | 'import-report';

/** A replica item row as the services return it. */
export interface ReplicaItem {
  id: string;
  type: ReplicaItemType;
  /** The owner-defined type row of the item (PD-243, always base kind `note`); null means the built-in type of its base kind (`builtin:<type>`). */
  typeId: string | null;
  title: string;
  pinned: boolean;
  archived: boolean;
  needsReview: boolean;
  trashedAt: string | null;
  purgeEligible: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
  collectionIds: string[];
  tags: string[];
  deletedEdit: boolean;
  conflictOf: string | null;
  createdByDevice: string | null;
  /** The inbox fields (PD-183): `inboxAt` set means untriaged, `inboxReason` is only set with it, `snoozedUntil` hides the item from the inbox list until that instant. */
  inboxAt: string | null;
  inboxReason: ReplicaInboxReason | null;
  snoozedUntil: string | null;
  /** `pending`: a local edit or create the Hub has not confirmed; `failed`: the Hub refused it (see the outbox). */
  syncState: 'synced' | 'pending' | 'failed';
  /** The owner's pinned fields and resurfacing choice (Milestone 1080); absent means empty. */
  pins?: SaveSphereItem['pins'];
  resurface?: SaveSphereItem['resurface'];
}

/** What the Hub returns for the feed's entity references (`POST /replica/entities`; refs it cannot return are `missing` and simply absent here). */
export type ReplicaEntityKind = 'item' | 'collection' | 'tag' | 'link' | 'attachment' | 'bookmark' | 'passages' | StructureEntityKind | LogEntityKind | 'comment-thread' | 'comment' | 'mark';
/**
 * The 32-SS5 structure entities (Milestone 1006). The Hub's `POST /replica/entities` answers them from Milestone 1007 (its contract does not list these kinds yet), so the Hub port does not send them until then; the feed
 * layer already names them and applies them when an answer carries them.
 */
export type StructureEntityKind = 'item-type' | 'property-def' | 'view' | 'saved-search' | 'item-property';
export const STRUCTURE_ENTITY_KINDS: readonly StructureEntityKind[] = ['item-type', 'property-def', 'view', 'saved-search', 'item-property'];
/** The log and flashcard kinds (Milestone 1021, schema 7): the completion log, reminders, the review log and a card's state; applied by `structure-store.ts`. */
export type LogEntityKind = 'task-completion' | 'reminder' | 'card-review' | 'card-state';
export const isStructureEntityKind = (kind: string): kind is StructureEntityKind => (STRUCTURE_ENTITY_KINDS as readonly string[]).includes(kind);
export interface ReplicaEntityRef {
  kind: ReplicaEntityKind;
  id: string;
}
export interface ReplicaEntities {
  items?: readonly SaveSphereItem[];
  collections?: readonly SaveSphereCollection[];
  tags?: readonly SaveSphereTag[];
  links?: readonly SaveSphereLink[];
  attachments?: readonly SaveSphereAttachment[];
  /** Bookmark rows keyed by `itemId`; the Hub sends the list only when a `bookmark` reference was asked for (Milestone 898). */
  bookmarks?: readonly SaveSphereBookmark[];
  /** The derived passages of the `passages` references asked for (Milestone 988, PD-232); an item with none left is absent (the Hub answers it `missing`); absent when none was asked. */
  passages?: readonly SaveSphereReplicaItemPassages[];
  /** The structure entities (32-SS5, Milestone 1006): item types, property definitions, one stored value per `item-property` reference, views and saved searches. */
  itemTypes?: readonly SaveSphereItemTypeDef[];
  propertyDefs?: readonly SaveSpherePropertyDef[];
  itemProperties?: readonly SaveSphereItemProperty[];
  views?: readonly SaveSphereView[];
  savedSearches?: readonly SaveSphereSavedSearch[];
  /** The log and flashcard rows (Milestone 1021, schema 7) of the `task-completion`, `reminder`, `card-review` and `card-state` references asked for. */
  taskCompletions?: readonly SaveSphereTaskCompletion[];
  reminders?: readonly SaveSphereReminder[];
  cardReviews?: readonly SaveSphereCardReview[];
  cardStates?: readonly SaveSphereCardState[];
  /** The comment threads, comments and marks (Milestone 1080) of the `comment-thread`, `comment` and `mark` references asked for. */
  commentThreads?: readonly SaveSphereReplicaCommentThread[];
  comments?: readonly SaveSphereReplicaComment[];
  marks?: readonly SaveSphereReplicaMark[];
}

/** A thread as the replica reads it: the Hub's owner shape, plus `pending` while the Hub has not acknowledged a local change. */
export interface ReplicaCommentThread extends Omit<SaveSphereCommentThread, 'comments'> {
  pending: boolean;
  comments: Array<SaveSphereComment & { pending: boolean }>;
}

/** The URL fields of a bookmark item as the Hub holds them (a replica mirror of the `bookmarks` row). */
export type ReplicaBookmark = SaveSphereBookmark;

export interface ReplicaFeedEntry {
  seq: number;
  // The 32-SS5 structure kinds (Milestone 1006, PD-243 to PD-246) are stored from schema 6 (`structure.ts`); `item-property` is field-level (its id is `<itemId>:<propertyId>`).
  // `task-completion`, `reminder`, `card-review` and `card-state` (32-SS5, Milestones 1015 to 1018) are applied by `structure-store.ts` (schema 7, Milestone 1021).
  entityKind: 'item' | 'collection' | 'member' | 'tag' | 'item-tag' | 'link' | 'doc' | 'attachment' | 'bookmark' | 'passages' | 'comment-thread' | 'comment' | 'item-type' | 'property-def' | 'view' | 'saved-search' | 'item-property' | 'task-completion' | 'reminder' | 'card-review' | 'card-state' | 'mark';
  entityId: string;
  op: 'upsert' | 'delete';
  revision: number;
}

export interface ApplyFeedResult {
  /** Entries that were new to this replica (everything at or below the stored cursor is skipped). */
  applied: number;
  tombstones: number;
  /** Vault-typed items the Hub (wrongly) sent: refused and never stored. */
  refusedVault: number;
  cursor: number;
  /** Items whose rows changed (for a renderer refresh). */
  itemIds: string[];
  /** Blob digests that lost their last reference (their files were removed). */
  removedBlobs: string[];
}

export type OpState = 'pending' | 'inflight' | 'acked' | 'conflict' | 'rejected';

export interface ReplicaOp {
  opId: string;
  order: number;
  type: string;
  itemId: string | null;
  envelope: SaveSphereReplicaOpEnvelope;
  state: OpState;
  /** The Hub's outcome status (`applied`, `merged`, `unchanged`, `conflict-copied`, `duplicate`) once answered. */
  status: string | null;
  conflictCopyId: string | null;
  deletedEdit: boolean;
  appliedSeq: number | null;
  reason: string | null;
  message: string | null;
  createdAt: string;
  updatedAt: string;
}

export type OpResultInput = SaveSphereReplicaOpResult;

export interface DerivedPassage {
  blockId: string;
  kind: PassageFieldKind | string;
  text: string;
}
/** A wikilink the writer found in a block (the portable `DerivedLink` shape). */
export interface DerivedLinkInput {
  blockId: string;
  targetItemId: string;
  targetBlockId?: string;
  label?: string;
}
export interface DerivedData {
  passages: readonly DerivedPassage[];
  links: readonly DerivedLinkInput[];
}

/** A document the replica addresses (PD-218): its `doc_id`, the item that owns it and its kind. */
export interface DocRef {
  itemId: string;
  docId: string;
  kind: DocKind;
}
/** What a document service takes: an item id string is that item's note body (the alias every pre-32-SS4 caller uses); `{ itemId, docId }` addresses any document. */
export type DocTarget = string | { itemId: string; docId: string };

/** Everything the editor WebView applies, in order, to reach the replica's current content. All bytes are opaque to native code. */
export interface MaterializedDoc {
  itemId: string;
  /** The document's identity (PD-218): `note-body:<itemId>` for a note body. */
  docId: string;
  kind: DocKind;
  snapshot: Uint8Array | null;
  /** Hub-numbered updates after the snapshot. */
  updates: Array<{ seq: number; bytes: Uint8Array }>;
  /** Local updates the Hub has not numbered, in the order they were made (failed ones included: they are still the user's edits). */
  pending: Array<{ opId: string; bytes: Uint8Array }>;
  baseSeq: number;
  lastSeq: number;
}

export interface ItemFilter {
  collectionId?: string;
  includeDescendants?: boolean;
  tag?: string;
  type?: ReplicaItemType;
  pinned?: boolean;
  archived?: boolean | 'any';
  /** Default false (the trash is hidden); `any` lists both. */
  trashed?: boolean | 'any';
  needsReview?: boolean;
  sort?: 'updated' | 'created' | 'title' | 'trashed';
  direction?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface SearchOptions extends Omit<ItemFilter, 'sort' | 'direction' | 'needsReview' | 'pinned'> {
  from?: string;
  to?: string;
  dateField?: 'updated' | 'created';
}

export interface SearchHit {
  item: ReplicaItem;
  score: number;
  titleRanges: Array<{ start: number; end: number }>;
  /** `attachmentId`: for a derived passage (`ocr`, `annotation`) the Hub fed, the PDF or image the text was found in, when known (PD-232). */
  snippet: { blockId: string; kind: string; text: string; ranges: Array<{ start: number; end: number }>; attachmentId?: string } | null;
}

export interface SearchPage {
  results: SearchHit[];
  nextOffset: number | null;
}

export interface ReplicaStateView {
  enabled: boolean;
  confirmed: boolean;
  confirmedAt: string | null;
  budgetBytes: number;
  feedSeq: number;
  headSeq: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  failureCount: number;
  /** The owner key of the deterministic journal entry ids (Milestone 1021); null until the Hub has said it (an older Hub never does). */
  ownerKey: string | null;
}

export interface OutboxSummary {
  ops: Record<OpState, number>;
  docUpdates: { pending: number; inflight: number; failed: number };
}

export interface ReplicaUsage {
  /** The SQLite file's pages (the workbench tables, replica metadata, documents, the update log and both FTS indexes: never evicted). */
  databaseBytes: number;
  blobBytes: number;
  usedBytes: number;
  budgetBytes: number;
  overBudget: boolean;
}

export type ReplicaChange =
  | { kind: 'state' }
  | { kind: 'items'; itemIds: string[] }
  /** A document changed. `docId` is absent only from a caller that means the note body (the alias), so treat absent as `note-body:<itemId>`. */
  | { kind: 'doc'; itemId: string; docId?: string }
  | { kind: 'outbox' }
  | { kind: 'blobs'; sha256s: string[] };

// ---- Views, saved searches and smart collections (32-SS5, Milestone 1013, PD-245, PD-246) -------------------------------------------------------------

/** A stored property value as the replica returns it (a multi-select or relation is a list of ids). */
export type ReplicaPropertyValue = string | number | boolean | string[];
export type ReplicaComputedScalar = null | number | string | boolean;
/** A formula or rollup of one row: its value, or the typed error the formula engine reported (never a stale value). */
export type ReplicaComputedCell =
  | { ok: true; value: ReplicaComputedScalar | ReplicaComputedScalar[] }
  | { ok: false; code: string; message?: string };

export interface ReplicaQueryRow {
  item: ReplicaItem;
  /** The stored values of the visible stored properties the item has, by property id. */
  values: Record<string, ReplicaPropertyValue>;
  /** The computed values of the visible formula and rollup properties of the item's type, by property id. */
  computed: Record<string, ReplicaComputedCell>;
}
export interface ReplicaQueryGroup { key: string | null; itemIds: string[] }

/** The Hub's query response, computed on this device: `plan` is `sql` (one statement) or `candidate-scan` (SQL candidates, then the formula engine over them, capped at 5,000: `truncated`). */
export interface ReplicaQueryResult {
  rows: ReplicaQueryRow[];
  groups: ReplicaQueryGroup[];
  nextCursor: string | null;
  plan: 'sql' | 'candidate-scan';
  /** The result depends on the clock or on a `now()`/`today()` property: do not cache it. */
  volatile: boolean;
  /** The answer covers only the first 5,000 candidates (a candidate scan), or a smart collection stopped at its 5,000 members. */
  truncated: boolean;
  queryHash: string;
  evaluatedAt: string;
}
/** The members of a collection: an ordinary query result for a plain one; for a smart collection the saved search evaluated here, read-only. */
export interface ReplicaCollectionMembers extends ReplicaQueryResult { smart: boolean; savedSearchId: string | null }
export interface ReplicaCollectionCount { collectionId: string; count: number; smart: boolean; truncated: boolean }

/** How a query's text is searched: a replica has full text only; `hybrid` and `semantic` need the Hub's vector index (PD-255) and are refused `hub-only`. */
export type ReplicaSearchMode = 'fts' | 'hybrid' | 'semantic';
export interface ReplicaEvaluateRequest { cursor?: string | null; pageSize?: number; searchMode?: ReplicaSearchMode }
