import type {
  SaveSphereAttachment, SaveSphereBookmark, SaveSphereCardReview, SaveSphereCardState, SaveSphereCollection, SaveSphereComment, SaveSphereCommentThread, SaveSphereItem, SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSphereLink, SaveSpherePropertyDef,
  SaveSphereReminder, SaveSphereReplicaComment, SaveSphereReplicaCommentThread, SaveSphereReplicaItemPassages, SaveSphereReplicaMark, SaveSphereReplicaOpEnvelope, SaveSphereReplicaOpResult, SaveSphereSavedSearch, SaveSphereTag,
  SaveSphereTaskCompletion, SaveSphereView,
} from '@dude-devtools/contracts/hub';
import type { DocKind, PassageFieldKind, QueryIssue } from '@dude-devtools/savesphere';

/** The closed reasons a replica service refuses a call (a caller bug or a rule, never a Hub answer). */
export type ReplicaErrorCode =
  | 'vault-type' | 'unknown-item' | 'not-a-note' | 'invalid' | 'update-too-large' | 'doc-too-large' | 'gap' | 'stale-snapshot' | 'not-enabled'
  | 'pending-changes' | 'duplicate-op' | 'unknown-op' | 'limit' | 'invalid-query' | 'hub-only' | 'not-found'
  // The structure edits (32-SS5, Milestone 1021): the replica does not know the owner key yet (`not-synced`), and the closed refusals of the portable planners, which are also the reasons the Hub rejects with.
  | 'not-synced' | 'invalid-value' | 'unknown-property' | 'computed-property' | 'stale-plan' | 'already-finished' | 'not-recurring' | 'series-over' | 'invalid-time' | 'unchanged' | 'derived' | 'invalid-date' | 'nothing-to-undo';

/** The closed inbox reasons (PD-183; `INBOX_REASONS` in `@dude-devtools/savesphere`). */
export type ReplicaInboxReason = 'capture' | 'duplicate' | 'needs-review' | 'import-report';

export class ReplicaError extends Error {
  constructor(readonly code: ReplicaErrorCode, message: string) {
    super(message);
    this.name = 'ReplicaError';
  }
}

/** A query the portable validator refused (32-SS5, Milestone 1013): `issues` are the closed codes and paths of `validateQuery`; the message lists them, so it survives an RPC that carries only a message. */
export class ReplicaQueryError extends ReplicaError {
  constructor(readonly issues: readonly QueryIssue[]) {
    super('invalid-query', `The query is not valid: ${issues.slice(0, 5).map((issue) => `${issue.code}${issue.path === '' ? '' : ` at ${issue.path}`}`).join(', ')}${issues.length > 5 ? `, and ${issues.length - 5} more` : ''}.`);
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

/** Every item type a replica holds: the base kinds (the vault types never reach a replica, PD-176). */
export type ReplicaItemType = 'note' | 'file' | 'bookmark' | 'canvas' | 'task' | 'journal' | 'flashcard' | 'person' | 'event';

/** A replica item row as the services return it. */
export interface ReplicaItem {
  id: string;
  type: ReplicaItemType;
  /** The owner-defined type row (PD-243); null is the built-in type of the base kind. Only a `note` carries one. */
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
  /** `pending`: a local edit or create the Hub has not confirmed; `failed`: the Hub refused it (see the outbox). */
  syncState: 'synced' | 'pending' | 'failed';
  /** The inbox fields (PD-183): untriaged while `inboxAt` is set; `inboxReason` only with it; `snoozedUntil` hides the item from the inbox list until then. */
  inboxAt: string | null;
  inboxReason: ReplicaInboxReason | null;
  snoozedUntil: string | null;
  /** The owner's pinned fields and resurfacing choice (Milestone 1080); absent means empty. */
  pins?: SaveSphereItem['pins'];
  resurface?: SaveSphereItem['resurface'];
}

/** What the Hub returns for the feed's entity references (`POST /replica/entities`; refs it cannot return are `missing` and simply absent here). */
/**
 * The 32-SS5 structure kinds (Milestone 1006) are read like the others; an `item-property` ref's id is the feed's `<itemId>:<propertyId>`. The Hub's `POST /replica/entities` answers them from Milestone 1007;
 * until then the Hub writes none of these kinds to the feed, so no such ref is ever sent.
 */
export type ReplicaEntityKind = 'item' | 'collection' | 'tag' | 'link' | 'attachment' | 'bookmark' | 'passages' | 'item-type' | 'property-def' | 'view' | 'saved-search' | 'item-property'
  | 'task-completion' | 'reminder' | 'card-review' | 'card-state' | 'comment-thread' | 'comment' | 'mark';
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
  /** The rows of the `bookmark` references asked for (Milestone 898); absent when none was asked. */
  bookmarks?: readonly SaveSphereBookmark[];
  /** The derived passages of the `passages` references asked for (Milestone 988, PD-232); an item with none left is simply absent (the Hub answers it `missing`); absent when none was asked. */
  passages?: readonly SaveSphereReplicaItemPassages[];
  /** The structure rows (Milestone 1006) of the `item-type`, `property-def`, `view`, `saved-search` and `item-property` references asked for. */
  itemTypes?: readonly SaveSphereItemTypeDef[];
  propertyDefs?: readonly SaveSpherePropertyDef[];
  itemProperties?: readonly SaveSphereItemProperty[];
  views?: readonly SaveSphereView[];
  savedSearches?: readonly SaveSphereSavedSearch[];
  /** The log and flashcard rows (Milestone 1021, replica version 6) of the `task-completion`, `reminder`, `card-review` and `card-state` references asked for. */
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

export interface ReplicaFeedEntry {
  seq: number;
  // The 32-SS5 structure kinds (Milestone 1006) are applied by `replica-structure.ts` (replica version 5).
  // `task-completion`, `reminder`, `card-review` and `card-state` (32-SS5, Milestones 1015 to 1018) are applied by `replica-structure-store.ts` (replica version 6, Milestone 1021).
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

/** Everything a renderer applies, in order, to reach the replica's current content. All bytes are opaque to the Agent. */
export interface MaterializedDoc {
  /** The owning item. */
  itemId: string;
  /** The document (PD-218): `note-body:<itemId>` for a note body, `canvas:<itemId>`, or `pdf-annotations:<attachmentId>:<sha256>`. */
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
  /** `attachmentId` is set for a derived passage (`ocr`, `annotation`) the Hub fed, when it said which PDF or image the text is in (PD-232). */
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
  /** The SQLite file's pages (metadata, documents, the update log and both FTS indexes: never evicted). */
  databaseBytes: number;
  blobBytes: number;
  usedBytes: number;
  budgetBytes: number;
  overBudget: boolean;
}

export type ReplicaChange =
  | { kind: 'state' }
  | { kind: 'items'; itemIds: string[] }
  | { kind: 'doc'; itemId: string; docId?: string }
  | { kind: 'outbox' }
  | { kind: 'blobs'; sha256s: string[] };
