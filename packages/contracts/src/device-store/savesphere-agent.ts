import { Value } from 'typebox/value';
import type { SaveSphereBookmark } from '../hub/savesphere-capture.schema.js';
import type { SaveSphereAnnotationLayer } from '../hub/savesphere-annotation-layer.schema.js';
import type { SaveSphereAttachment } from '../hub/savesphere-attachments.schema.js';
import type { SaveSphereGraphResponse } from '../hub/savesphere-item-graph-routes.schema.js';
import { SAVESPHERE_COMMENT_LIMITS, SaveSphereCommentAnchorInput } from '../hub/savesphere-comments.schema.js';
import type { SaveSphereComment, SaveSphereCommentThread } from '../hub/savesphere-comments.schema.js';
import { SAVESPHERE_REPLICA_MARK_KINDS } from '../hub/savesphere-replica.schema.js';
import type { SaveSphereReplicaMark, SaveSphereReplicaMarkKind } from '../hub/savesphere-replica.schema.js';
import type { SaveSphereReplicaPreview } from '../hub/savesphere-replica.schema.js';
import type { SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSphereSavedSearch, SaveSpherePropertyDef, SaveSphereView } from '../hub/savesphere-structure.schema.js';
import type { SaveSphereReminder } from '../hub/savesphere-reminders-routes.schema.js';
import type { SaveSphereTaskCompletion } from '../hub/savesphere-tasks-routes.schema.js';
import type { SaveSphereNotifyStatus } from './savesphere-notify-agent.js';

/**
 * The SaveSphere replica as the Device Agent serves it to desktop main (32-SS2, Milestone 878, PD-169, PD-171). The Agent owns
 * `savesphere-replica.db`, stores Yjs updates as opaque bytes (it never imports Yjs) and syncs it with the Hub; the renderer builds the Y.Doc.
 *
 * ONE table, `SAVESPHERE_METHODS`, names every method, its IPC channel (`dude:savesphere:*`), its argument arity and its strict parser. Desktop main
 * parses with it before the Agent is called and the Agent parses again before it acts, so a hostile caller meets the same closed grammar twice:
 * a plain object with exactly the known keys, bounded strings and numbers, ids of the Hub's id shape, base64 payloads bounded by the document
 * ceilings (PD-161: at most 256 KiB per update). Bytes travel as base64 text because the Agent pipe and IPC carry JSON.
 */

export const SAVESPHERE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** One update frame: PD-161. Repeated here because this module must not import the document package. */
export const SAVESPHERE_UPDATE_MAX_BYTES = 256 * 1024;
export const SAVESPHERE_UPDATE_MAX_BASE64 = Math.ceil(SAVESPHERE_UPDATE_MAX_BYTES / 3) * 4;
/** The most bytes of one document `savesphere.doc.read` answers (a 4 MiB state plus its log); more is refused `too-large`, never truncated. */
export const SAVESPHERE_DOC_READ_MAX_BYTES = 24 * 1024 * 1024;
/** The largest slice `savesphere.attachments.read` returns in one call. */
export const SAVESPHERE_ATTACHMENT_SLICE_MAX_BYTES = 8 * 1024 * 1024;
export const SAVESPHERE_ATTACHMENT_SLICE_DEFAULT_BYTES = 4 * 1024 * 1024;
export const SAVESPHERE_DERIVED_MAX = { passages: 10_000, links: 10_000, passageChars: 64 * 1024, totalChars: 8 * 1024 * 1024 } as const;
export const SAVESPHERE_SAVE_STATES_MAX_IDS = 200;
/** Item ids one `savesphere.changed` event names before it says `itemsTruncated` and the renderer reloads what it shows. */
export const SAVESPHERE_CHANGE_ITEMS_MAX = 200;
/** The global graph filters on a replica (the Hub route's query as lists). */
export interface SaveSphereLocalGraphQuery {
  types?: string[];
  tags?: string[];
  collectionIds?: string[];
  from?: string;
  to?: string;
  q?: string;
  showOrphans?: boolean;
  expand?: string[];
}
/** The candidate set of a computed filter or sort on a replica, and the members a smart collection shows (PD-246; the Hub's `SAVESPHERE_QUERY_CANDIDATE_SCAN_MAX`, repeated here). */
export const SAVESPHERE_LOCAL_QUERY_CANDIDATE_MAX = 5000;
/** The most rows one replica view page holds (`SAVESPHERE_STRUCTURE_LIMITS.viewPageSizeMax`). */
export const SAVESPHERE_LOCAL_QUERY_PAGE_MAX = 200;
/** An ad hoc query's JSON, in characters, and the deepest nesting the parser lets through (the Agent's validator then checks every field). */
export const SAVESPHERE_LOCAL_QUERY_MAX_JSON = 64 * 1024;
export const SAVESPHERE_LOCAL_QUERY_MAX_DEPTH = 8;

// ---- Wire types ---------------------------------------------------------------------------------------------------------------------------

/** The closed save-state vocabulary of PD-164 (`SAVE_STATES` in `@dude-devtools/savesphere`; the Agent asserts they agree). */
export type SaveSphereLocalSaveState = 'locally-saved' | 'pending-upload' | 'saved-to-hub' | 'failed';

/** The base kinds a replica holds (PD-243: the four SS1-SS4 kinds plus the five SS5 built-ins; the vault types never reach a replica). */
export type SaveSphereLocalItemType = 'note' | 'file' | 'bookmark' | 'canvas' | 'task' | 'journal' | 'flashcard' | 'person' | 'event';

export interface SaveSphereLocalItem {
  id: string;
  /** `bookmark` from Milestone 898 (replica version 2). */
  type: SaveSphereLocalItemType;
  /** A bookmark's address, answered by `savesphere.items.get` only (Milestone 1096, for the Markdown mirror's front matter). */
  url?: string | null;
  /** The owner-defined type row (PD-243, replica version 5); null means the built-in type of the base kind. */
  typeId?: string | null;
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
  /** `pending`: a local edit the Hub has not confirmed; `failed`: the Hub refused it (see `savesphere.ops.list`). */
  syncState: 'synced' | 'pending' | 'failed';
  /** The inbox fields (PD-183, Milestone 898): untriaged while `inboxAt` is set. Optional so a renderer built before them still compiles. */
  inboxAt?: string | null;
  inboxReason?: 'capture' | 'duplicate' | 'needs-review' | 'import-report' | null;
  snoozedUntil?: string | null;
  /** The owner's pinned fields and resurfacing choice (32-SS6, Milestone 1080, replica version 7); absent means empty. */
  pins?: { title?: true; type?: true; tags?: true; destination?: true };
  resurface?: { dismissedAt?: string; snoozedUntil?: string; never?: true };
}

export interface SaveSphereLocalCollection {
  id: string; kind: string; name: string; parentId: string | null; sort: number; revision: number; createdAt: string; updatedAt: string; trashedAt: string | null;
  /**
   * A smart collection (PD-246, Milestone 1013): the collection some live saved search names in `smartCollectionOf`. Its membership is that search evaluated at read time (read-only, at most
   * 5,000 members), never `item_collections`. Optional so a renderer built before it still compiles.
   */
  smart?: boolean;
  /** The saved search that is the membership of a smart collection; null (or absent) for a plain collection. */
  smartSearchId?: string | null;
}
export interface SaveSphereLocalTag { name: string; id: string | null; itemCount: number }
export interface SaveSphereLocalLink {
  linkId: string; kind: string; source: string; label: string | null; fromItemId: string; fromBlockId: string | null; toItemId: string | null; toBlockId: string | null;
  targetText: string | null; toTitle: string | null; createdAt: string;
}
export interface SaveSphereLocalBacklink {
  linkId: string; kind: string; source: string; label: string | null; fromItemId: string; fromTitle: string; fromTrashed: boolean; fromBlockId: string | null; toBlockId: string | null; createdAt: string;
  /** The start of the source block's text (Milestone 1096). */
  passage?: string | null;
}
export interface SaveSphereLocalAttachment {
  id: string; itemId: string; sha256: string; name: string; mediaType: string; size: number; role: string; trashedAt: string | null; createdAt: string;
  /** `present`: the bytes are on this device (viewable offline); `partial`/`absent`: not yet, or evicted (a view fetches them from the Hub within the budget). */
  blob: 'absent' | 'partial' | 'present';
}
export interface SaveSphereLocalRange { start: number; end: number }
export interface SaveSphereLocalSearchHit {
  item: SaveSphereLocalItem; score: number; titleRanges: SaveSphereLocalRange[];
  /** `attachmentId` (Milestone 988, PD-232): for an `ocr` or `annotation` passage the Hub fed, the PDF or image the text was found in, when known. */
  snippet: { blockId: string; kind: string; text: string; ranges: SaveSphereLocalRange[]; attachmentId?: string } | null;
}
export interface SaveSphereLocalSearchPage { results: SaveSphereLocalSearchHit[]; nextOffset: number | null }

/** One record of the metadata outbox. `conflict` and `rejected` stay until `savesphere.ops.dismiss`. */
export interface SaveSphereLocalOp {
  opId: string; type: string; itemId: string | null; state: 'pending' | 'inflight' | 'acked' | 'conflict' | 'rejected'; status: string | null;
  conflictCopyId: string | null; deletedEdit: boolean; reason: string | null; message: string | null; createdAt: string; updatedAt: string;
}

/** A document as the renderer rebuilds it: apply `snapshot`, then every `updates` in order, then every `pending` (the local edits the Hub has not numbered). All bytes are base64 and opaque. */
export interface SaveSphereLocalDoc {
  itemId: string;
  snapshot: string | null;
  updates: Array<{ seq: number; update: string }>;
  pending: Array<{ opId: string; update: string }>;
  baseSeq: number;
  lastSeq: number;
}

export interface SaveSphereLocalItemSave {
  itemId: string;
  state: SaveSphereLocalSaveState;
  /** Metadata operations plus document updates not yet acknowledged. */
  outstanding: number;
  /** The Hub kept a conflict copy of, or deleted-edit-restored, this item: the owner has a record to look at. */
  conflict: boolean;
  error: string | null;
}

export interface SaveSphereLocalUsage { databaseBytes: number; blobBytes: number; usedBytes: number; budgetBytes: number; overBudget: boolean }
export interface SaveSphereLocalOutbox {
  ops: Record<'pending' | 'inflight' | 'acked' | 'conflict' | 'rejected', number>;
  docUpdates: { pending: number; inflight: number; failed: number };
}
export interface SaveSphereLocalRun {
  startedAt: string; finishedAt: string;
  outcome: 'ok' | 'partial' | 'blocked' | 'failed' | 'not-enabled';
  stoppedIn: 'feed' | 'ops' | 'docs-push' | 'docs-pull' | 'blobs' | null;
  error: null | { phase: string; kind: string; reason?: string; message: string };
  retryAfterMs: number | null;
  moreToDo: boolean;
  feedEntries: number; opsSent: number; docsPushed: number; docsPulled: number; blobsFetched: number;
}

/**
 * The phase says what the replica is doing and why it may not: `category-off` (the SaveSphere sync category is off on this device, so nothing opens or syncs),
 * `not-enabled`, `needs-confirm` (enabled, waiting for the budget confirmation: nothing is downloaded before it), `blocked` (sync cannot run: `blockedBy`
 * is the Device Agent's sync phase, for example `needs-first-sync`, `paused`, `revoked`), `offline` (the Hub is unreachable: reads and edits still work),
 * `syncing`, `idle`, `error` (the last run failed; `lastRun.error` and `message` say how) and `unavailable` (the replica file is corrupt or newer than
 * this build; it is never deleted by itself).
 */
export type SaveSphereLocalPhase = 'category-off' | 'not-enabled' | 'needs-confirm' | 'blocked' | 'offline' | 'syncing' | 'idle' | 'error' | 'unavailable';
export interface SaveSphereLocalStatus {
  phase: SaveSphereLocalPhase;
  categoryEnabled: boolean;
  enabled: boolean;
  confirmed: boolean;
  confirmedAt: string | null;
  budgetBytes: number | null;
  blockedBy: string | null;
  /** A short sentence for the owner (no paths, no credentials); null when there is nothing to say. */
  message: string | null;
  /** The replica files on disk, whether or not the category is on: this is what `savesphere.wipe` deletes. */
  localCopy: { exists: boolean; bytes: number };
  usage: SaveSphereLocalUsage | null;
  counts: { items: number; notes: number; files: number; trashed: number } | null;
  /** The whole replica's save state in the PD-164 vocabulary: `failed` beats `pending-upload` beats `locally-saved` beats `saved-to-hub`. */
  save: { state: SaveSphereLocalSaveState; outstanding: number; failed: number; conflicts: number };
  outbox: SaveSphereLocalOutbox | null;
  lastSyncedAt: string | null;
  feedSeq: number;
  headSeq: number;
  lastRun: SaveSphereLocalRun | null;
}

/** What changed, pushed as `savesphere.changed`. `source: 'local'` is a write made through this API (the caller already knows); `sync` came from the Hub, and a `docs` entry then means remote updates were stored. */
export interface SaveSphereLocalChange {
  source: 'local' | 'sync';
  items: string[];
  /** True when the item list was too long (or unknown, such as after a wipe): reload what is shown. */
  itemsTruncated: boolean;
  docs: string[];
  state: boolean;
  outbox: boolean;
  blobs: boolean;
}

export interface SaveSphereLocalItemFilter {
  collectionId?: string;
  includeDescendants?: boolean;
  tag?: string;
  type?: SaveSphereLocalItemType;
  pinned?: boolean;
  archived?: boolean | 'any';
  trashed?: boolean | 'any';
  needsReview?: boolean;
  sort?: 'updated' | 'created' | 'title' | 'trashed';
  direction?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}
export interface SaveSphereLocalSearchOptions {
  collectionId?: string;
  includeDescendants?: boolean;
  tag?: string;
  type?: SaveSphereLocalItemType;
  archived?: boolean | 'any';
  trashed?: boolean | 'any';
  from?: string;
  to?: string;
  dateField?: 'updated' | 'created';
  limit?: number;
  offset?: number;
}
export interface SaveSphereLocalItemPatch { title?: string; pinned?: boolean; archived?: boolean; tags?: string[]; collectionIds?: string[] }
export interface SaveSphereLocalDerived {
  passages: Array<{ blockId: string; kind: string; text: string }>;
  links: Array<{ blockId: string; targetItemId: string; targetBlockId?: string; label?: string }>;
}

export interface SaveSphereLocalAttachmentSlice {
  /** Base64 of the bytes `start` to `end` inclusive. */
  base64: string;
  start: number;
  end: number;
  size: number;
  name: string;
  mediaType: string;
  /** True when this call had to fetch the file from the Hub first (it was not on this device). */
  fetchedFromHub: boolean;
}

// ---- Views, saved searches and smart collections (32-SS5, Milestone 1013, PD-246) ---------------------------------------------------------------

/** A stored property value as the replica returns it (a multi-select or relation is a list of ids). */
export type SaveSphereLocalPropertyValue = string | number | boolean | string[];
export type SaveSphereLocalComputedScalar = null | number | string | boolean;
/** A formula or rollup of one row: its value, or the typed error the formula engine reported (never a stale value). */
export type SaveSphereLocalComputedCell =
  | { ok: true; value: SaveSphereLocalComputedScalar | SaveSphereLocalComputedScalar[] }
  | { ok: false; code: string; message?: string };

export interface SaveSphereLocalQueryRow {
  item: SaveSphereLocalItem;
  /** The stored values of the visible stored properties the item has, by property id. */
  values: Record<string, SaveSphereLocalPropertyValue>;
  /** The computed values of the visible formula and rollup properties of the item's type, by property id. */
  computed: Record<string, SaveSphereLocalComputedCell>;
}
export interface SaveSphereLocalQueryGroup { key: string | null; itemIds: string[] }

/** The Hub's query response, computed here (`SaveSphereQueryResult`): `plan` is `sql` (one statement) or `candidate-scan` (SQL candidates, then the formula engine over them, capped at 5,000: `truncated`). */
export interface SaveSphereLocalQueryResult {
  rows: SaveSphereLocalQueryRow[];
  groups: SaveSphereLocalQueryGroup[];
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
export interface SaveSphereLocalCollectionMembers extends SaveSphereLocalQueryResult { smart: boolean; savedSearchId: string | null }
export interface SaveSphereLocalCollectionCount { collectionId: string; count: number; smart: boolean; truncated: boolean }

/**
 * How a query's text is searched. A replica only has full-text (`fts`); `hybrid` and `semantic` search need the Hub's vector index (PD-255) and are refused with the closed `hub-only` code, never answered
 * with a different result.
 */
export type SaveSphereLocalSearchMode = 'fts' | 'hybrid' | 'semantic';
export const SAVESPHERE_LOCAL_SEARCH_MODES: readonly SaveSphereLocalSearchMode[] = ['fts', 'hybrid', 'semantic'];

export interface SaveSphereLocalEvaluateRequest { cursor?: string | null; pageSize?: number; searchMode?: SaveSphereLocalSearchMode }

// ---- The inbox on the replica (32-SS5, Milestone 1022, PD-261) ---------------------------------------------------------------------------------------

export type SaveSphereLocalInboxTab = 'all' | 'needs-review' | 'duplicates';
export type SaveSphereLocalInboxSnoozeFilter = 'hide' | 'show' | 'only';
/** The triage actions of the Hub's inbox plus `return` and `convert-to-task` (a NEW task linked back with a `source` link: an item's base kind never changes, PD-158). */
export type SaveSphereLocalInboxAction = 'file' | 'tag' | 'archive' | 'trash' | 'done' | 'snooze' | 'unsnooze' | 'return' | 'convert-to-task';
/** One inbox row. The replica holds no capture events, so `channel` is null and `seenAgainCount` 0 here (the duplicate reason still travels on the item). */
export interface SaveSphereLocalInboxEntry { item: SaveSphereLocalItem; channel: null; seenAgainCount: number; lastSeenAt: string | null; bookmark: SaveSphereBookmark | null }
export interface SaveSphereLocalInboxPage { entries: SaveSphereLocalInboxEntry[]; nextCursor: string | null; now: string }
/** The numbers of the tabs and the badge as of `now`; `nextWakeAt` is when the earliest snooze ends (nothing clears a snooze: the list applies it). */
export interface SaveSphereLocalInboxCount { total: number; needsReview: number; duplicates: number; snoozed: number; nextWakeAt: string | null; now: string }
/** Closed per-item failure reasons: the planners' (`not-found`, `invalid`, `limit-exceeded`, `hub-only`, `already-task`) and the replica's (`vault-type`, `limit`). */
export interface SaveSphereLocalInboxResult { itemId: string; status: 'applied' | 'unchanged' | 'failed'; reason?: string; message?: string; taskId?: string }
export interface SaveSphereLocalInboxOutcome { action: SaveSphereLocalInboxAction; results: SaveSphereLocalInboxResult[]; applied: number; unchanged: number; failed: number }
export const SAVESPHERE_LOCAL_INBOX_BULK_MAX = 200;
export const SAVESPHERE_LOCAL_INBOX_PAGE_MAX = 200;
export const SAVESPHERE_LOCAL_INBOX_ACTIONS: readonly SaveSphereLocalInboxAction[] = ['file', 'tag', 'archive', 'trash', 'done', 'snooze', 'unsnooze', 'return', 'convert-to-task'];

type None = Record<string, never>;


// ---- Structure on the replica (32-SS5, Milestone 1021) -----------------------------------------------------------------------------------------------

/** The scheduling state of a card as this device holds it (the replayed state). */
export interface SaveSphereLocalCardState {
  itemId: string; ordinal: number; kind: 'basic' | 'reversed' | 'cloze'; due: string; stability: number; difficulty: number; elapsedDays: number; scheduledDays: number; learningStep: number;
  reps: number; lapses: number; state: 'new' | 'learning' | 'review' | 'relearning'; lastReview: string | null;
}
/** The task fields the structure edits answer with. */
export interface SaveSphereLocalTaskState { itemId: string; status: 'todo' | 'doing' | 'done' | 'cancelled'; due: string | null; completedAt: string | null }
export interface SaveSphereLocalAgendaTask { itemId: string; title: string; status: SaveSphereLocalTaskState['status']; due: string | null; completedAt: string | null; priority: string | null; recurrence: string | null }
export type SaveSphereLocalAgendaBucket = 'overdue' | 'today' | 'upcoming' | 'no-date' | 'done';
export interface SaveSphereLocalAgenda { buckets: Record<SaveSphereLocalAgendaBucket, SaveSphereLocalAgendaTask[]>; counts: Record<SaveSphereLocalAgendaBucket, number>; now: string; tz: string }
export interface SaveSphereLocalDeck { id: string; name: string; parentId: string | null; total: number; new: number; learning: number; due: number; queue: number }
export interface SaveSphereLocalQueueCard {
  itemId: string; ordinal: number; title: string; kind: 'basic' | 'reversed' | 'cloze'; state: SaveSphereLocalCardState['state']; due: string;
  /** The two sides as Markdown, rendered from the item's derived passages (a cloze as the question and the answer); the item's title and an empty back when this device holds no passages for it yet. */
  front: string; back: string;
  intervals: Array<{ rating: 1 | 2 | 3 | 4; due: string; label: string }>;
}
export interface SaveSphereLocalQueue {
  deckId: string | null; now: string; queue: SaveSphereLocalQueueCard[]; counts: { learning: number; review: number; new: number; reviewDeferred: number; newDeferred: number };
  limits: { newPerDay: number; reviewsPerDay: number; doneNew: number; doneReview: number };
}
export interface SaveSphereLocalJournalEntry { id: string; date: string; period: 'day' | 'week' }
export interface SaveSphereLocalOnThisDay { id: string; date: string; yearsAgo: number }

export const SAVESPHERE_LOCAL_REMINDER_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const REMINDER_STATES = ['pending', 'fired', 'snoozed', 'dismissed'] as const;
const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TZ_RE = /^[A-Za-z0-9_+/-]{1,64}$/;

export interface SaveSphereAgentMethodMap {
  'savesphere.status': { params: None; result: SaveSphereLocalStatus };
  /** Needs the `savesphere` sync category on (`category-off`). Enables on the Hub (idempotent), opens the replica and answers the first-sync preview for `budgetBytes`; downloads nothing. */
  'savesphere.enable': { params: { budgetBytes?: number }; result: { status: SaveSphereLocalStatus; preview: SaveSphereReplicaPreview } };
  /** The owner confirmed the preview and budget: records them on the Hub and here, then the first sync starts. */
  'savesphere.confirm': { params: { budgetBytes?: number }; result: SaveSphereLocalStatus };
  /** Stops replicating (tells the Hub when it can, turns the sync category off) and KEEPS the local copy and unsent edits; `savesphere.wipe` deletes it. */
  'savesphere.disable': { params: None; result: SaveSphereLocalStatus };
  /** Deletes the local copy (database, documents, attachments). Refused with `pending-changes` while edits have not reached the Hub unless `discardPending`. Tells the Hub the replica is gone when it can. */
  'savesphere.wipe': { params: { discardPending?: boolean }; result: SaveSphereLocalStatus };
  'savesphere.budget.get': { params: None; result: { budgetBytes: number | null; usage: SaveSphereLocalUsage | null } };
  /** 256 MiB to 1 TiB; evicts least recently used unpinned attachments when the new budget is smaller than the usage. */
  'savesphere.budget.set': { params: { budgetBytes: number }; result: SaveSphereLocalStatus };
  'savesphere.syncNow': { params: None; result: SaveSphereLocalStatus };
  'savesphere.items.list': { params: { filter?: SaveSphereLocalItemFilter }; result: SaveSphereLocalItem[] };
  'savesphere.items.get': { params: { itemId: string }; result: SaveSphereLocalItem | null };
  'savesphere.items.search': { params: { q: string; options?: SaveSphereLocalSearchOptions }; result: SaveSphereLocalSearchPage };
  'savesphere.items.needsReview': { params: { limit?: number }; result: SaveSphereLocalItem[] };
  'savesphere.tags.list': { params: None; result: SaveSphereLocalTag[] };
  'savesphere.collections.list': { params: { includeTrashed?: boolean }; result: SaveSphereLocalCollection[] };
  /**
   * The members of a collection, paged by an opaque cursor. A plain collection is a query with that collection as its source. A smart collection (one a live saved search names in `smartCollectionOf`) lists
   * that saved search evaluated here: read-only, at most 5,000 members (`truncated` when it would be more), with the same page shape. `not-found` for an unknown collection.
   */
  'savesphere.collections.members': { params: { collectionId: string; cursor?: string | null; pageSize?: number }; result: SaveSphereLocalCollectionMembers };
  /** The live member count of every collection; a smart collection's is its saved search evaluated here, capped at 5,000 (`truncated`). */
  'savesphere.collections.counts': { params: None; result: SaveSphereLocalCollectionCount[] };
  /** The saved views in order (soft-deleted ones only with `includeDeleted`). */
  'savesphere.views.list': { params: { includeDeleted?: boolean }; result: SaveSphereView[] };
  'savesphere.savedSearches.list': { params: { includeDeleted?: boolean }; result: SaveSphereSavedSearch[] };
  /** Runs a view's stored query over this device's data (computed properties evaluated here). `invalid-query` (the closed issues in the message), `not-found`, `hub-only` (hybrid or semantic search). */
  'savesphere.views.evaluate': { params: { viewId: string } & SaveSphereLocalEvaluateRequest; result: SaveSphereLocalQueryResult };
  'savesphere.savedSearches.evaluate': { params: { savedSearchId: string } & SaveSphereLocalEvaluateRequest; result: SaveSphereLocalQueryResult };
  /** An ad hoc query (`validateQuery` on the Agent checks every field; a `saved-search` source expands here). */
  'savesphere.query.evaluate': { params: { query: Record<string, unknown>; searchMode?: SaveSphereLocalSearchMode }; result: SaveSphereLocalQueryResult };
  'savesphere.links.list': { params: { itemId: string }; result: SaveSphereLocalLink[] };
  /** The graph over this device's copy (32-SS6, Milestone 1103, PD-289): the Hub graph routes' answer, computed offline. `not-found` for an item that is not live here. */
  'savesphere.graph.local': { params: { itemId: string; depth?: number }; result: SaveSphereGraphResponse };
  'savesphere.graph.global': { params: SaveSphereLocalGraphQuery; result: SaveSphereGraphResponse };
  'savesphere.backlinks.list': { params: { itemId: string; includeTrashed?: boolean }; result: SaveSphereLocalBacklink[] };
  'savesphere.attachments.list': { params: { itemId: string }; result: SaveSphereLocalAttachment[] };
  /** Adopts a finished upload of this device as a note's attachment (32-SS6, Milestone 1100). Online only: the Hub holds the record; the replica syncs it back. */
  'savesphere.attachments.add': { params: { itemId: string; uploadId: string }; result: SaveSphereAttachment };
  /** The annotation layer of a PDF attachment (Milestone 1104): answered from this device when it holds the layer, else registered on the Hub with this device's token. */
  'savesphere.annotations.ensure': { params: { itemId: string; attachmentId: string }; result: SaveSphereAnnotationLayer };
  /** Authoring that queues for the Hub and works offline (the replica operations of Milestone 1080; 32-SS6, Milestone 1100). */
  'savesphere.items.resolveReview': { params: { itemId: string }; result: SaveSphereLocalItem };
  'savesphere.collections.create': { params: { name: string; parentId: string | null }; result: SaveSphereLocalCollection };
  'savesphere.collections.update': { params: { id: string; name?: string; parentId?: string | null }; result: SaveSphereLocalCollection };
  'savesphere.collections.setTrashed': { params: { id: string; trashed: boolean }; result: SaveSphereLocalCollection };
  'savesphere.links.create': { params: { fromItemId: string; toItemId: string; kind: 'related' | 'source'; label: string | null; toBlockId?: string }; result: SaveSphereLocalLink };
  'savesphere.links.update': { params: { linkId: string; label: string | null }; result: SaveSphereLocalLink };
  'savesphere.links.remove': { params: { linkId: string }; result: { removed: true } };
  /** A note only (a file needs an upload on the Hub). The row is written locally with its outbox operation in one transaction. */
  'savesphere.items.create': { params: { id?: string; type?: 'note' | 'task' | 'canvas'; title?: string; pinned?: boolean; archived?: boolean; tags?: string[]; collectionIds?: string[] }; result: SaveSphereLocalItem };
  'savesphere.items.edit': { params: { itemId: string; patch: SaveSphereLocalItemPatch }; result: SaveSphereLocalItem };
  'savesphere.items.trash': { params: { itemId: string }; result: SaveSphereLocalItem };
  'savesphere.items.restore': { params: { itemId: string }; result: SaveSphereLocalItem };
  /** Null when the replica holds no document for the item yet (a new note: the renderer seeds one and appends its first update). */
  /**
   * `docId` (Milestone 994, PD-218) addresses a canvas document: `canvas:<itemId>` with the same `itemId`. Absent, the call is the item's note-body alias as before. A `pdf-annotations`
   * doc id (Milestone 1104) is the layer of an attachment of that item.
   */
  'savesphere.doc.read': { params: { itemId: string; docId?: string }; result: SaveSphereLocalDoc | null };
  /** `update` is one opaque Yjs update (at most 256 KiB decoded); `derived` replaces the item's passages and links in the same transaction. Repeating an `opId` stores nothing. */
  'savesphere.doc.append': { params: { itemId: string; docId?: string; update: string; opId?: string; derived?: SaveSphereLocalDerived }; result: { opId: string; duplicate: boolean; save: SaveSphereLocalItemSave } };
  /** After applying remote updates (`savesphere.doc.stale` lists the notes that need it): replaces the item's passages and links. */
  'savesphere.doc.setDerived': { params: { itemId: string; docId?: string; derived: SaveSphereLocalDerived }; result: { ok: true } };
  /** The documents that need it: a note's item id (its note-body alias) or a canvas's `canvas:<itemId>` doc id (Milestone 994); pass either back as the `itemId`/`docId` of `setDerived`. */
  'savesphere.doc.stale': { params: None; result: { itemIds: string[] } };
  /** Save state per item (PD-164). With `itemIds` (at most 200) one row each; without, every item that is not settled. */
  'savesphere.saveStates': { params: { itemIds?: string[] }; result: SaveSphereLocalItemSave[] };
  'savesphere.ops.list': { params: { states?: Array<'pending' | 'inflight' | 'acked' | 'conflict' | 'rejected'> }; result: SaveSphereLocalOp[] };
  'savesphere.ops.dismiss': { params: { opId: string }; result: { dismissed: boolean } };
  // -- the inbox (32-SS5, Milestone 1022): the list, the counts and the triage of untriaged items over this device's rows. A triage applies per item (never all-or-nothing), writes the optimistic rows and queues the existing
  // outbox operations (`item.update` with the inbox fields, `item.trash`, `item.restore`, `item.create` and `link.create`), and answers per item. A request wrong as a whole (no collection for `file`, no tags, a snooze in the past) is a refusal.
  'savesphere.inbox.list': { params: { tab?: SaveSphereLocalInboxTab; type?: 'note' | 'file' | 'bookmark'; from?: string; to?: string; snoozed?: SaveSphereLocalInboxSnoozeFilter; limit?: number; cursor?: string }; result: SaveSphereLocalInboxPage };
  'savesphere.inbox.count': { params: None; result: SaveSphereLocalInboxCount };
  'savesphere.inbox.triage': { params: { itemIds: string[]; action: SaveSphereLocalInboxAction; collectionId?: string; tags?: string[]; until?: string }; result: SaveSphereLocalInboxOutcome };
  // -- structure (32-SS5, Milestone 1021): optimistic local writes with outbox operations, and local reads that mirror the Hub routes. A refusal is a closed code: `invalid-value`, `unknown-property`, `computed-property`,
  // `already-finished`, `not-recurring`, `series-over`, `invalid-time`, `unchanged`, `derived`, `invalid-date`, `nothing-to-undo`, `not-synced` (the journal owner key is not known yet), `not-found`.
  'savesphere.types.list': { params: { includeDeleted?: boolean }; result: SaveSphereItemTypeDef[] };
  'savesphere.properties.defs': { params: { typeId: string; includeDeleted?: boolean }; result: SaveSpherePropertyDef[] };
  /** With `referrersOf` (`itemIds` empty): the values of that relation property on the live items that link to the item (a reverse rollup, Milestone 1097). */
  'savesphere.properties.list': { params: { itemIds: string[]; referrersOf?: { itemId: string; propertyId: string } }; result: SaveSphereItemProperty[] };
  /** Writes a property value locally and queues `property.set` (an empty text is a clear). `opId` is null when nothing changed. */
  'savesphere.properties.set': { params: { itemId: string; propertyId: string; value: string | number | boolean | string[] }; result: { opId: string | null; itemId: string; propertyId: string } };
  'savesphere.properties.clear': { params: { itemId: string; propertyId: string }; result: { opId: string | null; itemId: string; propertyId: string } };
  'savesphere.tasks.complete': { params: { taskId: string; tz?: string }; result: { opId: string; completion: SaveSphereTaskCompletion; task: SaveSphereLocalTaskState; advanced: boolean } };
  'savesphere.tasks.undoComplete': { params: { taskId: string; completionId: string }; result: { opId: string; task: SaveSphereLocalTaskState } };
  'savesphere.tasks.skip': { params: { taskId: string; tz?: string }; result: { opId: string; task: SaveSphereLocalTaskState } };
  'savesphere.tasks.undoSkip': { params: { taskId: string }; result: { opId: string; task: SaveSphereLocalTaskState } };
  /** The tasks in the agenda buckets (overdue, today, upcoming, no date, done) as this device reads them. `tz` is the zone of "today" (default UTC). */
  'savesphere.tasks.agenda': { params: { tz?: string; limit?: number }; result: SaveSphereLocalAgenda };
  'savesphere.tasks.completions': { params: { taskId: string; limit?: number }; result: { completions: SaveSphereTaskCompletion[] } };
  'savesphere.reminders.create': { params: { itemId: string; at: string }; result: { opId: string; reminder: SaveSphereReminder } };
  'savesphere.reminders.update': { params: { id: string; state: 'pending' | 'fired' | 'snoozed' | 'dismissed'; snoozedUntil?: string | null }; result: { opId: string; reminder: SaveSphereReminder } };
  'savesphere.reminders.delete': { params: { id: string }; result: { opId: string } };
  'savesphere.reminders.list': { params: { itemId?: string; state?: 'pending' | 'fired' | 'snoozed' | 'dismissed' }; result: { reminders: SaveSphereReminder[] } };
  /** The reminders that are due now (quiet hours applied), oldest first. */
  'savesphere.reminders.due': { params: None; result: { reminders: SaveSphereReminder[]; now: string } };
  /** Opens (creates or restores) the entry of a day or week. `opId` is null when a live entry already exists here. `not-synced` until the Hub has told this device the owner key. */
  'savesphere.journal.open': { params: { period: 'day' | 'week'; localDate: string }; result: { opId: string | null; itemId: string; created: boolean; restored: boolean } };
  'savesphere.journal.entries': { params: { from: string; to: string }; result: { entries: SaveSphereLocalJournalEntry[] } };
  'savesphere.journal.onThisDay': { params: { today: string; maxYears?: number }; result: { entries: SaveSphereLocalOnThisDay[] } };
  /** Decks as this device knows them: the live collections that carry the Hub's deck flag (replicated since replica version 6), with their descendants' cards. */
  'savesphere.cards.decks': { params: { tz?: string }; result: { decks: SaveSphereLocalDeck[] } };
  /** The day's queue of a deck (or of every card without `deckId`), with each card's front and back (from the derived passages the replica holds). */
  'savesphere.cards.queue': { params: { deckId?: string; limit?: number; tz?: string }; result: SaveSphereLocalQueue };
  'savesphere.cards.review': { params: { itemId: string; ordinal: number; rating: 1 | 2 | 3 | 4; durationMs?: number }; result: { opId: string; reviewId: string; state: SaveSphereLocalCardState } };
  'savesphere.cards.undoReview': { params: { itemId: string; ordinal: number }; result: { opId: string; state: SaveSphereLocalCardState } };
  /** Dismisses, snoozes (needs `until`), hides for good or undoes the resurfacing of an item: written here and queued for the Hub (32-SS6, Milestone 1080). */
  'savesphere.resurface.set': { params: { itemId: string; action: 'dismiss' | 'snooze' | 'never' | 'undo'; until?: string }; result: { itemId: string; changed: boolean; resurface: NonNullable<SaveSphereLocalItem['resurface']> } };
  /** An item's comment threads as this device holds them (32-SS6, Milestone 1081): read and written here, offline too; each write queues one operation for the Hub. */
  'savesphere.comments.list': { params: { itemId: string }; result: { threads: SaveSphereLocalCommentThread[] } };
  'savesphere.comments.create': { params: { itemId: string; anchor: SaveSphereCommentAnchorInput; body: string }; result: SaveSphereLocalCommentWrite };
  'savesphere.comments.reply': { params: { itemId: string; threadId: string; body: string }; result: SaveSphereLocalCommentWrite };
  'savesphere.comments.setResolved': { params: { itemId: string; threadId: string; resolved: boolean }; result: SaveSphereLocalCommentWrite };
  'savesphere.comments.edit': { params: { itemId: string; commentId: string; body: string }; result: SaveSphereLocalCommentWrite };
  'savesphere.comments.delete': { params: { itemId: string; commentId: string }; result: SaveSphereLocalCommentWrite };
  /** What is shared or guest-written (the Hub's `mark` entities, replica version 7): of the given ids, or every one of the kind. */
  'savesphere.marks.list': { params: { kind: SaveSphereReplicaMarkKind; ids?: string[] }; result: { marks: SaveSphereReplicaMark[] } };
  /** A slice of an attachment (default 4 MiB, at most 8 MiB). Served from this device when it holds the file; otherwise fetched from the Hub when it fits the budget (`blob-unavailable` offline or over budget). */
  'savesphere.attachments.read': { params: { attachmentId: string; start?: number; length?: number }; result: SaveSphereLocalAttachmentSlice };
  /** Desktop toasts (32-SS5, Milestone 1040): whether the system lets this device show them, how many it refused, when the last went out. Counts and a time only; the toast sender is the Agent's reminder sweeper. */
  'savesphere.notify.status': { params: None; result: SaveSphereNotifyStatus };
}

export type SaveSphereAgentMethod = keyof SaveSphereAgentMethodMap;

/** A thread as the replica reads it: the Hub's owner shape, plus `pending` while the Hub has not acknowledged a local change. */
export type SaveSphereLocalCommentThread = Omit<SaveSphereCommentThread, 'comments'> & { pending: boolean; comments: Array<SaveSphereComment & { pending: boolean }> };
/** The written thread as it now is; null when its last comment went and the thread with it. */
export interface SaveSphereLocalCommentWrite {
  thread: SaveSphereLocalCommentThread | null;
}

// ---- Strict parsers --------------------------------------------------------------------------------------------------------------------------

export type SaveSphereParsed<P> = { readonly ok: true; readonly params: P } | { readonly ok: false; readonly message: string };
export type SaveSphereParser<P> = (value: unknown) => SaveSphereParsed<P>;

const bad = (message: string): { ok: false; message: string } => ({ ok: false, message });
const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
/** The object when it is plain and every key is allowed, else null. Own enumerable keys only; `__proto__` is never allowed. */
function closed(v: unknown, allowed: readonly string[]): Record<string, unknown> | null {
  if (!isPlain(v)) return null;
  for (const key of Object.keys(v)) if (!allowed.includes(key)) return null;
  return v;
}
const isId = (v: unknown): v is string => typeof v === 'string' && SAVESPHERE_ID_RE.test(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
/** A name or label typed by the owner: bounded here, judged by the replica's own rules. */
const isAuthoredText = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 1000;
const isNullableText = (v: unknown): v is string | null => v === null || isAuthoredText(v);
const isNullableId = (v: unknown): v is string | null => v === null || isId(v);
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decoded size of a well-formed base64 text, or -1. */
export function saveSphereBase64Size(text: unknown): number {
  if (typeof text !== 'string' || text.length === 0 || text.length % 4 !== 0 || !BASE64_RE.test(text)) return -1;
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return (text.length / 4) * 3 - padding;
}

const none: SaveSphereParser<None> = (v) => (closed(v, []) === null ? bad('Takes no parameters.') : { ok: true, params: {} });

function optBudget(v: unknown): number | undefined | null {
  if (v === undefined) return undefined;
  // The Hub's bounds are 256 MiB to 1 TiB; the Agent and the Hub re-check them, this only keeps the value a safe whole number.
  return isInt(v, 1, 2 ** 50) ? v : null;
}

const budgetOptional: SaveSphereParser<{ budgetBytes?: number }> = (v) => {
  const o = closed(v, ['budgetBytes']);
  if (o === null) return bad('Expected { budgetBytes? }.');
  const b = optBudget(o['budgetBytes']);
  if (b === null) return bad('budgetBytes must be a whole number of bytes.');
  return { ok: true, params: b === undefined ? {} : { budgetBytes: b } };
};

const itemIdOnly: SaveSphereParser<{ itemId: string }> = (v) => {
  const o = closed(v, ['itemId']);
  return o !== null && isId(o['itemId']) ? { ok: true, params: { itemId: o['itemId'] } } : bad('Expected { itemId }.');
};

/** The document ids the renderer RPC accepts beside an item id: `canvas:<itemId>` for that same item and nothing else (a note body is the item id alone). */
export const SAVESPHERE_CANVAS_DOC_PREFIX = 'canvas:';
export function isSaveSphereCanvasDocRef(itemId: string, docId: unknown): docId is string {
  return typeof docId === 'string' && docId.length === SAVESPHERE_CANVAS_DOC_PREFIX.length + itemId.length && docId.startsWith(SAVESPHERE_CANVAS_DOC_PREFIX)
    && docId.slice(SAVESPHERE_CANVAS_DOC_PREFIX.length) === itemId && SAVESPHERE_ID_RE.test(itemId);
}
/** A PDF attachment's annotation layer (Milestone 1104). The Agent also checks that the attachment belongs to the named item. */
export const SAVESPHERE_PDF_DOC_RE = /^pdf-annotations:[A-Za-z0-9_-]{1,64}:[0-9a-f]{64}$/;
export const isSaveSpherePdfDocRef = (docId: unknown): docId is string => typeof docId === 'string' && SAVESPHERE_PDF_DOC_RE.test(docId);
/** `undefined` when absent, the doc id when it is a valid canvas doc id of `itemId` (or, with `pdf`, an annotation layer id), `null` when it is present and not. */
function optDocRef(itemId: string, v: unknown, pdf = false): string | undefined | null {
  if (v === undefined) return undefined;
  return isSaveSphereCanvasDocRef(itemId, v) || (pdf && isSaveSpherePdfDocRef(v)) ? (v as string) : null;
}

const itemAndDoc: SaveSphereParser<{ itemId: string; docId?: string }> = (v) => {
  const o = closed(v, ['itemId', 'docId']);
  if (o === null || !isId(o['itemId'])) return bad('Expected { itemId, docId? }.');
  const docId = optDocRef(o['itemId'], o['docId'], true);
  if (docId === null) return bad('docId must be canvas:<itemId> of the same item or a PDF annotation layer.');
  return { ok: true, params: docId === undefined ? { itemId: o['itemId'] } : { itemId: o['itemId'], docId } };
};

const TAG_MAX = 200;
const TAGS_MAX = 50;
const TITLE_MAX = 300;
function stringList(v: unknown, itemMax: number, countMax: number, idShape: boolean): string[] | null {
  if (!Array.isArray(v) || v.length > countMax) return null;
  const out: string[] = [];
  for (const entry of v) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > itemMax) return null;
    if (idShape && !SAVESPHERE_ID_RE.test(entry)) return null;
    out.push(entry);
  }
  return out;
}

function parsePatch(v: unknown): SaveSphereLocalItemPatch | null {
  const o = closed(v, ['title', 'pinned', 'archived', 'tags', 'collectionIds']);
  if (o === null || Object.keys(o).length === 0) return null;
  const patch: SaveSphereLocalItemPatch = {};
  if (o['title'] !== undefined) { if (typeof o['title'] !== 'string' || o['title'].length > TITLE_MAX) return null; patch.title = o['title']; }
  if (o['pinned'] !== undefined) { if (!isBool(o['pinned'])) return null; patch.pinned = o['pinned']; }
  if (o['archived'] !== undefined) { if (!isBool(o['archived'])) return null; patch.archived = o['archived']; }
  if (o['tags'] !== undefined) { const tags = stringList(o['tags'], TAG_MAX, TAGS_MAX, false); if (tags === null) return null; patch.tags = tags; }
  if (o['collectionIds'] !== undefined) { const ids = stringList(o['collectionIds'], 64, TAGS_MAX, true); if (ids === null) return null; patch.collectionIds = ids; }
  return patch;
}

const TRI = (v: unknown): v is boolean | 'any' => v === 'any' || isBool(v);

const LOCAL_ITEM_TYPES: readonly SaveSphereLocalItemType[] = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event'];

function parseFilter(v: unknown, keys: readonly string[], search: boolean): Record<string, unknown> | null {
  const o = closed(v, keys);
  if (o === null) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(o)) {
    if (value === undefined) continue;
    switch (key) {
      case 'collectionId': if (!isId(value)) return null; break;
      case 'includeDescendants': case 'pinned': case 'needsReview': if (!isBool(value)) return null; break;
      case 'tag': if (typeof value !== 'string' || value.length === 0 || value.length > TAG_MAX) return null; break;
      case 'type': if (typeof value !== 'string' || !LOCAL_ITEM_TYPES.includes(value as SaveSphereLocalItemType)) return null; break;
      case 'archived': case 'trashed': if (!TRI(value)) return null; break;
      case 'sort': if (value !== 'updated' && value !== 'created' && value !== 'title' && value !== 'trashed') return null; break;
      case 'direction': if (value !== 'asc' && value !== 'desc') return null; break;
      case 'dateField': if (value !== 'updated' && value !== 'created') return null; break;
      case 'from': case 'to': if (typeof value !== 'string' || value.length === 0 || value.length > 40) return null; break;
      case 'limit': if (!isInt(value, 1, search ? 50 : 500)) return null; break;
      case 'offset': if (!isInt(value, 0, search ? 500 : 1_000_000)) return null; break;
      default: return null;
    }
    out[key] = value;
  }
  return out;
}

const LIST_KEYS = ['collectionId', 'includeDescendants', 'tag', 'type', 'pinned', 'archived', 'trashed', 'needsReview', 'sort', 'direction', 'limit', 'offset'] as const;
const SEARCH_KEYS = ['collectionId', 'includeDescendants', 'tag', 'type', 'archived', 'trashed', 'from', 'to', 'dateField', 'limit', 'offset'] as const;

function parseDerived(v: unknown): SaveSphereLocalDerived | null {
  const o = closed(v, ['passages', 'links']);
  if (o === null || !Array.isArray(o['passages']) || !Array.isArray(o['links'])) return null;
  if (o['passages'].length > SAVESPHERE_DERIVED_MAX.passages || o['links'].length > SAVESPHERE_DERIVED_MAX.links) return null;
  const passages: SaveSphereLocalDerived['passages'] = [];
  let total = 0;
  for (const p of o['passages']) {
    const e = closed(p, ['blockId', 'kind', 'text']);
    if (e === null || !isId(e['blockId']) || typeof e['kind'] !== 'string' || e['kind'].length === 0 || e['kind'].length > 32) return null;
    if (typeof e['text'] !== 'string' || e['text'].length > SAVESPHERE_DERIVED_MAX.passageChars) return null;
    total += e['text'].length;
    if (total > SAVESPHERE_DERIVED_MAX.totalChars) return null;
    passages.push({ blockId: e['blockId'], kind: e['kind'], text: e['text'] });
  }
  const links: SaveSphereLocalDerived['links'] = [];
  for (const l of o['links']) {
    const e = closed(l, ['blockId', 'targetItemId', 'targetBlockId', 'label']);
    if (e === null || !isId(e['blockId']) || !isId(e['targetItemId'])) return null;
    if (e['targetBlockId'] !== undefined && !isId(e['targetBlockId'])) return null;
    if (e['label'] !== undefined && (typeof e['label'] !== 'string' || e['label'].length === 0 || e['label'].length > 200)) return null;
    links.push({
      blockId: e['blockId'], targetItemId: e['targetItemId'],
      ...(e['targetBlockId'] === undefined ? {} : { targetBlockId: e['targetBlockId'] as string }), ...(e['label'] === undefined ? {} : { label: e['label'] as string }),
    });
  }
  return { passages, links };
}

const OP_STATES = ['pending', 'inflight', 'acked', 'conflict', 'rejected'] as const;

const CURSOR_MAX = 2048;
const QUERY_KEYS = ['source', 'text', 'filters', 'sorts', 'group', 'visibleProperties', 'pageSize', 'cursor'] as const;
const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

/** A cursor (an opaque string the Agent issued, or null for the first page): the Agent's decoder is the real check, this bounds it. */
function optCursor(v: unknown): string | null | undefined | false {
  if (v === undefined || v === null) return v;
  return typeof v === 'string' && v.length > 0 && v.length <= CURSOR_MAX ? v : false;
}

function optSearchMode(v: unknown): SaveSphereLocalSearchMode | undefined | false {
  if (v === undefined) return undefined;
  return typeof v === 'string' && (SAVESPHERE_LOCAL_SEARCH_MODES as readonly string[]).includes(v) ? (v as SaveSphereLocalSearchMode) : false;
}

/** The request fields every evaluate call shares, from an already key-checked record; null when one is not valid. */
function evaluateRequest(o: Record<string, unknown>): SaveSphereLocalEvaluateRequest | null {
  const cursor = optCursor(o['cursor']);
  if (cursor === false) return null;
  if (o['pageSize'] !== undefined && !isInt(o['pageSize'], 1, SAVESPHERE_LOCAL_QUERY_PAGE_MAX)) return null;
  const searchMode = optSearchMode(o['searchMode']);
  if (searchMode === false) return null;
  return {
    ...(cursor === undefined ? {} : { cursor }), ...(o['pageSize'] === undefined ? {} : { pageSize: o['pageSize'] as number }), ...(searchMode === undefined ? {} : { searchMode }),
  };
}

/**
 * Whether `v` is a bounded JSON value: plain objects and arrays only, finite numbers, no prototype-pollution keys, nesting at most `SAVESPHERE_LOCAL_QUERY_MAX_DEPTH` and a total size under
 * `SAVESPHERE_LOCAL_QUERY_MAX_JSON` characters. The shape of a query is the validator's to judge (it reports every problem); this only keeps a hostile value from reaching it.
 */
function boundedJson(v: unknown): boolean {
  let budget = SAVESPHERE_LOCAL_QUERY_MAX_JSON;
  let nodes = 0;
  const walk = (value: unknown, depth: number): boolean => {
    if (++nodes > 4000 || depth > SAVESPHERE_LOCAL_QUERY_MAX_DEPTH) return false;
    if (value === null || typeof value === 'boolean') { budget -= 5; return budget >= 0; }
    if (typeof value === 'number') { budget -= 8; return Number.isFinite(value) && budget >= 0; }
    if (typeof value === 'string') { budget -= value.length + 2; return budget >= 0; }
    if (Array.isArray(value)) return value.length <= 200 && value.every((entry) => walk(entry, depth + 1));
    if (!isPlain(value)) return false;
    const keys = Object.keys(value);
    if (keys.length > 40) return false;
    for (const key of keys) {
      if (FORBIDDEN_KEYS.includes(key) || key.length > 64) return false;
      budget -= key.length + 3;
      if (!walk(value[key], depth + 1)) return false;
    }
    return budget >= 0;
  };
  return walk(v, 0);
}

const evaluateByKey = <K extends 'viewId' | 'savedSearchId'>(idKey: K): SaveSphereParser<{ [P in K]: string } & SaveSphereLocalEvaluateRequest> => (v) => {
  const o = closed(v, [idKey, 'cursor', 'pageSize', 'searchMode']);
  if (o === null || !isId(o[idKey])) return bad(`Expected { ${idKey}, cursor?, pageSize?, searchMode? }.`);
  const request = evaluateRequest(o);
  return request === null ? bad('cursor, pageSize (1 to 200) or searchMode is not valid.') : { ok: true, params: { [idKey]: o[idKey] as string, ...request } as { [P in K]: string } & SaveSphereLocalEvaluateRequest };
};

/** The graph filters: closed, with the Hub route's bounds (200 entries a list). */
const graphQuery: SaveSphereParser<SaveSphereLocalGraphQuery> = (v) => {
  const o = closed(v, ['types', 'tags', 'collectionIds', 'from', 'to', 'q', 'showOrphans', 'expand']);
  if (o === null) return bad('Expected { types?, tags?, collectionIds?, from?, to?, q?, showOrphans?, expand? }.');
  const params: Record<string, unknown> = {};
  for (const [key, itemMax, idShape] of [['types', 32, true], ['tags', 128, false], ['collectionIds', 64, true], ['expand', 64, true]] as const) {
    if (o[key] === undefined) continue;
    const list = stringList(o[key], itemMax, 200, idShape);
    if (list === null) return bad(`${key} is not a valid list.`);
    params[key] = list;
  }
  for (const [key, max] of [['from', 40], ['to', 40], ['q', 256]] as const) {
    const value = o[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > max) return bad(`${key} is not valid.`);
    params[key] = value;
  }
  if (o['showOrphans'] !== undefined) {
    if (!isBool(o['showOrphans'])) return bad('showOrphans is not valid.');
    params['showOrphans'] = o['showOrphans'];
  }
  return { ok: true, params: params as SaveSphereLocalGraphQuery };
};
const includeDeletedOnly: SaveSphereParser<{ includeDeleted?: boolean }> = (v) => {
  const o = closed(v, ['includeDeleted']);
  if (o === null || (o['includeDeleted'] !== undefined && !isBool(o['includeDeleted']))) return bad('Expected { includeDeleted? }.');
  return { ok: true, params: o['includeDeleted'] === undefined ? {} : { includeDeleted: o['includeDeleted'] } };
};


// ---- Structure parsers (Milestone 1021) ----------------------------------------------------------------------------------------------------------------

const PROPERTY_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const isPropertyId = (v: unknown): v is string => typeof v === 'string' && PROPERTY_ID_RE.test(v);
const isReminderId = (v: unknown): v is string => typeof v === 'string' && SAVESPHERE_LOCAL_REMINDER_ID_RE.test(v);
const isInstantText = (v: unknown): v is string => typeof v === 'string' && v.length >= 10 && v.length <= 40 && !Number.isNaN(Date.parse(v));
const isTz = (v: unknown): v is string => typeof v === 'string' && TZ_RE.test(v);
const isLocalDateText = (v: unknown): v is string => typeof v === 'string' && LOCAL_DATE_RE.test(v);
const PROPERTY_VALUE_TEXT_MAX = 100_000;

function propertyValueOf(v: unknown): string | number | boolean | string[] | undefined {
  if (typeof v === 'string') return v.length <= PROPERTY_VALUE_TEXT_MAX ? v : undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'boolean') return v;
  if (Array.isArray(v) && v.length <= 200 && v.every((x) => typeof x === 'string' && x.length <= 256)) return [...(v as string[])];
  return undefined;
}

const itemIdsOnly: SaveSphereParser<{ itemIds: string[] }> = (v) => {
  const o = closed(v, ['itemIds']);
  const ids = o === null ? null : stringList(o['itemIds'], 64, 500, true);
  return ids === null || ids.length === 0 ? bad('Expected { itemIds } with 1 to 500 ids.') : { ok: true, params: { itemIds: ids } };
};

const propertyList: SaveSphereParser<{ itemIds: string[]; referrersOf?: { itemId: string; propertyId: string } }> = (v) => {
  const o = closed(v, ['itemIds', 'referrersOf']);
  if (o === null || o['referrersOf'] === undefined) return itemIdsOnly(v);
  const r = closed(o['referrersOf'], ['itemId', 'propertyId']);
  const none = Array.isArray(o['itemIds']) && o['itemIds'].length === 0;
  return r === null || !none || !isId(r['itemId']) || !isPropertyId(r['propertyId'])
    ? bad('Expected { itemIds: [], referrersOf: { itemId, propertyId } }.')
    : { ok: true, params: { itemIds: [], referrersOf: { itemId: r['itemId'], propertyId: r['propertyId'] } } };
};

const taskTz: SaveSphereParser<{ taskId: string; tz?: string }> = (v) => {
  const o = closed(v, ['taskId', 'tz']);
  if (o === null || !isId(o['taskId']) || (o['tz'] !== undefined && !isTz(o['tz']))) return bad('Expected { taskId, tz? }.');
  return { ok: true, params: { taskId: o['taskId'], ...(o['tz'] === undefined ? {} : { tz: o['tz'] }) } };
};

const cardRef = (o: Record<string, unknown>): boolean => isId(o['itemId']) && isInt(o['ordinal'], 0, 98);

const optTz: SaveSphereParser<{ tz?: string }> = (v) => {
  const o = closed(v, ['tz']);
  if (o === null || (o['tz'] !== undefined && !isTz(o['tz']))) return bad('Expected { tz? }.');
  return { ok: true, params: o['tz'] === undefined ? {} : { tz: o['tz'] } };
};

const isCommentBody = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '' && v.length <= SAVESPHERE_COMMENT_LIMITS.bodyMax;
const isAnchor = (v: unknown): boolean => Value.Check(SaveSphereCommentAnchorInput, v) && JSON.stringify(v).length <= 64 * 1024;
/** A closed object where every key is required and passes its check. */
const commentParams = <P>(checks: Readonly<Record<keyof P & string, (value: unknown) => boolean>>): SaveSphereParser<P> => (v) => {
  const keys = Object.keys(checks) as Array<keyof P & string>;
  const o = closed(v, keys);
  return o === null || !keys.every((key) => checks[key](o[key])) ? bad(`Expected { ${keys.join(', ')} }.`) : { ok: true, params: { ...o } as P };
};

interface MethodDefinition<M extends SaveSphereAgentMethod> {
  readonly channel: string;
  /** Exact number of arguments the renderer passes: 0, or 1 (one plain object). */
  readonly arity: 0 | 1;
  readonly parse: SaveSphereParser<SaveSphereAgentMethodMap[M]['params']>;
}

export const SAVESPHERE_METHODS = {
  'savesphere.status': { channel: 'dude:savesphere:status', arity: 0, parse: none },
  'savesphere.enable': { channel: 'dude:savesphere:enable', arity: 1, parse: budgetOptional },
  'savesphere.confirm': { channel: 'dude:savesphere:confirm', arity: 1, parse: budgetOptional },
  'savesphere.disable': { channel: 'dude:savesphere:disable', arity: 0, parse: none },
  'savesphere.wipe': {
    channel: 'dude:savesphere:wipe', arity: 1,
    parse: (v) => {
      const o = closed(v, ['discardPending']);
      if (o === null || (o['discardPending'] !== undefined && !isBool(o['discardPending']))) return bad('Expected { discardPending? }.');
      return { ok: true, params: o['discardPending'] === undefined ? {} : { discardPending: o['discardPending'] } };
    },
  },
  'savesphere.budget.get': { channel: 'dude:savesphere:budget:get', arity: 0, parse: none },
  'savesphere.budget.set': {
    channel: 'dude:savesphere:budget:set', arity: 1,
    parse: (v) => {
      const o = closed(v, ['budgetBytes']);
      return o !== null && isInt(o['budgetBytes'], 1, 2 ** 50) ? { ok: true, params: { budgetBytes: o['budgetBytes'] } } : bad('Expected { budgetBytes } as a whole number of bytes.');
    },
  },
  'savesphere.syncNow': { channel: 'dude:savesphere:syncNow', arity: 0, parse: none },
  'savesphere.items.list': {
    channel: 'dude:savesphere:items:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['filter']);
      if (o === null) return bad('Expected { filter? }.');
      if (o['filter'] === undefined) return { ok: true, params: {} };
      const filter = parseFilter(o['filter'], LIST_KEYS, false);
      return filter === null ? bad('The filter is not valid.') : { ok: true, params: { filter: filter as SaveSphereLocalItemFilter } };
    },
  },
  'savesphere.items.get': { channel: 'dude:savesphere:items:get', arity: 1, parse: itemIdOnly },
  'savesphere.items.search': {
    channel: 'dude:savesphere:items:search', arity: 1,
    parse: (v) => {
      const o = closed(v, ['q', 'options']);
      if (o === null || typeof o['q'] !== 'string' || o['q'].length > 256) return bad('Expected { q, options? } with q of at most 256 characters.');
      if (o['options'] === undefined) return { ok: true, params: { q: o['q'] } };
      const options = parseFilter(o['options'], SEARCH_KEYS, true);
      return options === null ? bad('The search options are not valid.') : { ok: true, params: { q: o['q'], options: options as SaveSphereLocalSearchOptions } };
    },
  },
  'savesphere.items.needsReview': {
    channel: 'dude:savesphere:items:needsReview', arity: 1,
    parse: (v) => {
      const o = closed(v, ['limit']);
      if (o === null || (o['limit'] !== undefined && !isInt(o['limit'], 1, 500))) return bad('Expected { limit? } from 1 to 500.');
      return { ok: true, params: o['limit'] === undefined ? {} : { limit: o['limit'] as number } };
    },
  },
  'savesphere.tags.list': { channel: 'dude:savesphere:tags:list', arity: 0, parse: none },
  'savesphere.collections.list': {
    channel: 'dude:savesphere:collections:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['includeTrashed']);
      if (o === null || (o['includeTrashed'] !== undefined && !isBool(o['includeTrashed']))) return bad('Expected { includeTrashed? }.');
      return { ok: true, params: o['includeTrashed'] === undefined ? {} : { includeTrashed: o['includeTrashed'] } };
    },
  },
  'savesphere.collections.members': {
    channel: 'dude:savesphere:collections:members', arity: 1,
    parse: (v) => {
      const o = closed(v, ['collectionId', 'cursor', 'pageSize']);
      if (o === null || !isId(o['collectionId'])) return bad('Expected { collectionId, cursor?, pageSize? }.');
      const request = evaluateRequest({ cursor: o['cursor'], pageSize: o['pageSize'] });
      return request === null ? bad('cursor or pageSize (1 to 200) is not valid.') : { ok: true, params: { collectionId: o['collectionId'], ...(request.cursor === undefined ? {} : { cursor: request.cursor }), ...(request.pageSize === undefined ? {} : { pageSize: request.pageSize }) } };
    },
  },
  'savesphere.collections.counts': { channel: 'dude:savesphere:collections:counts', arity: 0, parse: none },
  'savesphere.views.list': { channel: 'dude:savesphere:views:list', arity: 1, parse: includeDeletedOnly },
  'savesphere.savedSearches.list': { channel: 'dude:savesphere:savedSearches:list', arity: 1, parse: includeDeletedOnly },
  'savesphere.views.evaluate': { channel: 'dude:savesphere:views:evaluate', arity: 1, parse: evaluateByKey('viewId') },
  'savesphere.savedSearches.evaluate': {
    channel: 'dude:savesphere:savedSearches:evaluate', arity: 1, parse: evaluateByKey('savedSearchId'),
  },
  'savesphere.query.evaluate': {
    channel: 'dude:savesphere:query:evaluate', arity: 1,
    parse: (v) => {
      const o = closed(v, ['query', 'searchMode']);
      if (o === null || closed(o['query'], QUERY_KEYS) === null || !boundedJson(o['query'])) return bad('Expected { query, searchMode? } with a bounded query object.');
      const searchMode = optSearchMode(o['searchMode']);
      if (searchMode === false) return bad('searchMode is not valid.');
      return { ok: true, params: { query: o['query'] as Record<string, unknown>, ...(searchMode === undefined ? {} : { searchMode }) } };
    },
  },
  'savesphere.links.list': { channel: 'dude:savesphere:links:list', arity: 1, parse: itemIdOnly },
  'savesphere.graph.local': {
    channel: 'dude:savesphere:graph:local', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'depth']);
      if (o === null || !isId(o['itemId']) || (o['depth'] !== undefined && !isInt(o['depth'], 1, 3))) return bad('Expected { itemId, depth? } with a depth of 1 to 3.');
      return { ok: true, params: { itemId: o['itemId'], ...(o['depth'] === undefined ? {} : { depth: o['depth'] as number }) } };
    },
  },
  'savesphere.graph.global': { channel: 'dude:savesphere:graph:global', arity: 1, parse: graphQuery },
  'savesphere.backlinks.list': {
    channel: 'dude:savesphere:backlinks:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'includeTrashed']);
      if (o === null || !isId(o['itemId']) || (o['includeTrashed'] !== undefined && !isBool(o['includeTrashed']))) return bad('Expected { itemId, includeTrashed? }.');
      return { ok: true, params: { itemId: o['itemId'], ...(o['includeTrashed'] === undefined ? {} : { includeTrashed: o['includeTrashed'] }) } };
    },
  },
  'savesphere.attachments.list': { channel: 'dude:savesphere:attachments:list', arity: 1, parse: itemIdOnly },
  'savesphere.items.create': {
    channel: 'dude:savesphere:items:create', arity: 1,
    parse: (v) => {
      const o = closed(v, ['id', 'type', 'title', 'pinned', 'archived', 'tags', 'collectionIds']);
      if (o === null) return bad('Expected { id?, type?, title?, pinned?, archived?, tags?, collectionIds? }.');
      const params: SaveSphereAgentMethodMap['savesphere.items.create']['params'] = {};
      if (o['id'] !== undefined) { if (!isId(o['id'])) return bad('id is not a valid id.'); params.id = o['id']; }
      if (o['type'] !== undefined) { if (o['type'] !== 'note' && o['type'] !== 'task' && o['type'] !== 'canvas') return bad('type is note, task or canvas.'); params.type = o['type']; }
      if (o['title'] !== undefined) { if (typeof o['title'] !== 'string' || o['title'].length > TITLE_MAX) return bad('title is too long.'); params.title = o['title']; }
      if (o['pinned'] !== undefined) { if (!isBool(o['pinned'])) return bad('pinned must be a boolean.'); params.pinned = o['pinned']; }
      if (o['archived'] !== undefined) { if (!isBool(o['archived'])) return bad('archived must be a boolean.'); params.archived = o['archived']; }
      if (o['tags'] !== undefined) { const tags = stringList(o['tags'], TAG_MAX, TAGS_MAX, false); if (tags === null) return bad('tags are not valid.'); params.tags = tags; }
      if (o['collectionIds'] !== undefined) { const ids = stringList(o['collectionIds'], 64, TAGS_MAX, true); if (ids === null) return bad('collectionIds are not valid.'); params.collectionIds = ids; }
      return { ok: true, params };
    },
  },
  'savesphere.items.edit': {
    channel: 'dude:savesphere:items:edit', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'patch']);
      if (o === null || !isId(o['itemId'])) return bad('Expected { itemId, patch }.');
      const patch = parsePatch(o['patch']);
      return patch === null ? bad('The patch is not valid.') : { ok: true, params: { itemId: o['itemId'], patch } };
    },
  },
  'savesphere.items.trash': { channel: 'dude:savesphere:items:trash', arity: 1, parse: itemIdOnly },
  'savesphere.items.restore': { channel: 'dude:savesphere:items:restore', arity: 1, parse: itemIdOnly },
  'savesphere.doc.read': { channel: 'dude:savesphere:doc:read', arity: 1, parse: itemAndDoc },
  'savesphere.doc.append': {
    channel: 'dude:savesphere:doc:append', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'docId', 'update', 'opId', 'derived']);
      if (o === null || !isId(o['itemId'])) return bad('Expected { itemId, docId?, update, opId?, derived? }.');
      const docId = optDocRef(o['itemId'], o['docId'], true);
      if (docId === null) return bad('docId must be canvas:<itemId> of the same item or a PDF annotation layer.');
      // An annotation layer's text is derived by the Hub, never by this device.
      if (o['derived'] !== undefined && isSaveSpherePdfDocRef(docId)) return bad('An annotation layer takes no derived data.');
      const size = saveSphereBase64Size(o['update']);
      if (size < 1 || size > SAVESPHERE_UPDATE_MAX_BYTES) return bad('update must be base64 of 1 byte to 256 KiB.');
      if (o['opId'] !== undefined && !isId(o['opId'])) return bad('opId is not a valid id.');
      const params: SaveSphereAgentMethodMap['savesphere.doc.append']['params'] = { itemId: o['itemId'], update: o['update'] as string };
      if (docId !== undefined) params.docId = docId;
      if (o['opId'] !== undefined) params.opId = o['opId'] as string;
      if (o['derived'] !== undefined) {
        const derived = parseDerived(o['derived']);
        if (derived === null) return bad('derived is not valid.');
        params.derived = derived;
      }
      return { ok: true, params };
    },
  },
  'savesphere.doc.setDerived': {
    channel: 'dude:savesphere:doc:setDerived', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'docId', 'derived']);
      if (o === null || !isId(o['itemId'])) return bad('Expected { itemId, docId?, derived }.');
      const docId = optDocRef(o['itemId'], o['docId']);
      if (docId === null) return bad('docId must be canvas:<itemId> of the same item.');
      const derived = parseDerived(o['derived']);
      return derived === null ? bad('derived is not valid.') : { ok: true, params: { itemId: o['itemId'], ...(docId === undefined ? {} : { docId }), derived } };
    },
  },
  'savesphere.doc.stale': { channel: 'dude:savesphere:doc:stale', arity: 0, parse: none },
  'savesphere.saveStates': {
    channel: 'dude:savesphere:saveStates', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemIds']);
      if (o === null) return bad('Expected { itemIds? }.');
      if (o['itemIds'] === undefined) return { ok: true, params: {} };
      const ids = stringList(o['itemIds'], 64, SAVESPHERE_SAVE_STATES_MAX_IDS, true);
      return ids === null || ids.length === 0 ? bad('itemIds must be 1 to 200 ids.') : { ok: true, params: { itemIds: ids } };
    },
  },
  'savesphere.ops.list': {
    channel: 'dude:savesphere:ops:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['states']);
      if (o === null) return bad('Expected { states? }.');
      if (o['states'] === undefined) return { ok: true, params: {} };
      if (!Array.isArray(o['states']) || o['states'].length === 0 || o['states'].length > OP_STATES.length || !o['states'].every((s) => (OP_STATES as readonly unknown[]).includes(s))) return bad('states are not valid.');
      return { ok: true, params: { states: [...new Set(o['states'] as typeof OP_STATES[number][])] } };
    },
  },
  'savesphere.ops.dismiss': {
    channel: 'dude:savesphere:ops:dismiss', arity: 1,
    parse: (v) => {
      const o = closed(v, ['opId']);
      return o !== null && typeof o['opId'] === 'string' && o['opId'].length > 0 && o['opId'].length <= 128 ? { ok: true, params: { opId: o['opId'] } } : bad('Expected { opId }.');
    },
  },
  'savesphere.inbox.list': {
    channel: 'dude:savesphere:inbox:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['tab', 'type', 'from', 'to', 'snoozed', 'limit', 'cursor']);
      if (o === null) return bad('Expected { tab?, type?, from?, to?, snoozed?, limit?, cursor? }.');
      if (o['tab'] !== undefined && o['tab'] !== 'all' && o['tab'] !== 'needs-review' && o['tab'] !== 'duplicates') return bad('tab is all, needs-review or duplicates.');
      if (o['type'] !== undefined && o['type'] !== 'note' && o['type'] !== 'file' && o['type'] !== 'bookmark') return bad('type is note, file or bookmark.');
      if (o['from'] !== undefined && !isInstantText(o['from'])) return bad('from must be a date and time.');
      if (o['to'] !== undefined && !isInstantText(o['to'])) return bad('to must be a date and time.');
      if (o['snoozed'] !== undefined && o['snoozed'] !== 'hide' && o['snoozed'] !== 'show' && o['snoozed'] !== 'only') return bad('snoozed is hide, show or only.');
      if (o['limit'] !== undefined && !isInt(o['limit'], 1, SAVESPHERE_LOCAL_INBOX_PAGE_MAX)) return bad('limit is 1 to 200.');
      if (o['cursor'] !== undefined && (typeof o['cursor'] !== 'string' || o['cursor'].length === 0 || o['cursor'].length > 256)) return bad('cursor is not valid.');
      const params: SaveSphereAgentMethodMap['savesphere.inbox.list']['params'] = {};
      if (o['tab'] !== undefined) params.tab = o['tab'] as SaveSphereLocalInboxTab;
      if (o['type'] !== undefined) params.type = o['type'] as 'note' | 'file' | 'bookmark';
      if (o['from'] !== undefined) params.from = o['from'] as string;
      if (o['to'] !== undefined) params.to = o['to'] as string;
      if (o['snoozed'] !== undefined) params.snoozed = o['snoozed'] as SaveSphereLocalInboxSnoozeFilter;
      if (o['limit'] !== undefined) params.limit = o['limit'] as number;
      if (o['cursor'] !== undefined) params.cursor = o['cursor'] as string;
      return { ok: true, params };
    },
  },
  'savesphere.inbox.count': { channel: 'dude:savesphere:inbox:count', arity: 0, parse: none },
  'savesphere.inbox.triage': {
    channel: 'dude:savesphere:inbox:triage', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemIds', 'action', 'collectionId', 'tags', 'until']);
      if (o === null) return bad('Expected { itemIds, action, collectionId?, tags?, until? }.');
      const ids = stringList(o['itemIds'], 64, SAVESPHERE_LOCAL_INBOX_BULK_MAX, true);
      if (ids === null || ids.length === 0) return bad('itemIds must be 1 to 200 ids.');
      if (typeof o['action'] !== 'string' || !(SAVESPHERE_LOCAL_INBOX_ACTIONS as readonly string[]).includes(o['action'])) return bad('action is not a triage action.');
      const params: SaveSphereAgentMethodMap['savesphere.inbox.triage']['params'] = { itemIds: [...new Set(ids)], action: o['action'] as SaveSphereLocalInboxAction };
      if (o['collectionId'] !== undefined) { if (!isId(o['collectionId'])) return bad('collectionId is not a valid id.'); params.collectionId = o['collectionId']; }
      if (o['tags'] !== undefined) { const tags = stringList(o['tags'], TAG_MAX, 20, false); if (tags === null || tags.length === 0) return bad('tags are 1 to 20 names.'); params.tags = tags; }
      if (o['until'] !== undefined) { if (!isInstantText(o['until'])) return bad('until must be a date and time.'); params.until = o['until']; }
      return { ok: true, params };
    },
  },
  'savesphere.types.list': { channel: 'dude:savesphere:types:list', arity: 1, parse: includeDeletedOnly },
  'savesphere.properties.defs': {
    channel: 'dude:savesphere:properties:defs', arity: 1,
    parse: (v) => {
      const o = closed(v, ['typeId', 'includeDeleted']);
      if (o === null || !isPropertyId(o['typeId']) || (o['includeDeleted'] !== undefined && !isBool(o['includeDeleted']))) return bad('Expected { typeId, includeDeleted? }.');
      return { ok: true, params: { typeId: o['typeId'], ...(o['includeDeleted'] === undefined ? {} : { includeDeleted: o['includeDeleted'] }) } };
    },
  },
  'savesphere.properties.list': { channel: 'dude:savesphere:properties:list', arity: 1, parse: propertyList },
  'savesphere.properties.set': {
    channel: 'dude:savesphere:properties:set', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'propertyId', 'value']);
      if (o === null || !isId(o['itemId']) || !isPropertyId(o['propertyId'])) return bad('Expected { itemId, propertyId, value }.');
      const value = propertyValueOf(o['value']);
      return value === undefined ? bad('value must be a text, a number, a boolean or a list of texts.') : { ok: true, params: { itemId: o['itemId'], propertyId: o['propertyId'], value } };
    },
  },
  'savesphere.properties.clear': {
    channel: 'dude:savesphere:properties:clear', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'propertyId']);
      return o !== null && isId(o['itemId']) && isPropertyId(o['propertyId']) ? { ok: true, params: { itemId: o['itemId'], propertyId: o['propertyId'] } } : bad('Expected { itemId, propertyId }.');
    },
  },
  'savesphere.tasks.complete': { channel: 'dude:savesphere:tasks:complete', arity: 1, parse: taskTz },
  'savesphere.tasks.undoComplete': {
    channel: 'dude:savesphere:tasks:undoComplete', arity: 1,
    parse: (v) => {
      const o = closed(v, ['taskId', 'completionId']);
      return o !== null && isId(o['taskId']) && isId(o['completionId']) ? { ok: true, params: { taskId: o['taskId'], completionId: o['completionId'] } } : bad('Expected { taskId, completionId }.');
    },
  },
  'savesphere.tasks.skip': { channel: 'dude:savesphere:tasks:skip', arity: 1, parse: taskTz },
  'savesphere.tasks.undoSkip': {
    channel: 'dude:savesphere:tasks:undoSkip', arity: 1,
    parse: (v) => {
      const o = closed(v, ['taskId']);
      return o !== null && isId(o['taskId']) ? { ok: true, params: { taskId: o['taskId'] } } : bad('Expected { taskId }.');
    },
  },
  'savesphere.tasks.agenda': {
    channel: 'dude:savesphere:tasks:agenda', arity: 1,
    parse: (v) => {
      const o = closed(v, ['tz', 'limit']);
      if (o === null || (o['tz'] !== undefined && !isTz(o['tz'])) || (o['limit'] !== undefined && !isInt(o['limit'], 1, 500))) return bad('Expected { tz?, limit? } with limit 1 to 500.');
      return { ok: true, params: { ...(o['tz'] === undefined ? {} : { tz: o['tz'] }), ...(o['limit'] === undefined ? {} : { limit: o['limit'] as number }) } };
    },
  },
  'savesphere.tasks.completions': {
    channel: 'dude:savesphere:tasks:completions', arity: 1,
    parse: (v) => {
      const o = closed(v, ['taskId', 'limit']);
      if (o === null || !isId(o['taskId']) || (o['limit'] !== undefined && !isInt(o['limit'], 1, 1000))) return bad('Expected { taskId, limit? } with limit 1 to 1000.');
      return { ok: true, params: { taskId: o['taskId'], ...(o['limit'] === undefined ? {} : { limit: o['limit'] as number }) } };
    },
  },
  'savesphere.reminders.create': {
    channel: 'dude:savesphere:reminders:create', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'at']);
      return o !== null && isId(o['itemId']) && isInstantText(o['at']) ? { ok: true, params: { itemId: o['itemId'], at: o['at'] } } : bad('Expected { itemId, at } with at a date and time.');
    },
  },
  'savesphere.reminders.update': {
    channel: 'dude:savesphere:reminders:update', arity: 1,
    parse: (v) => {
      const o = closed(v, ['id', 'state', 'snoozedUntil']);
      if (o === null || !isReminderId(o['id']) || typeof o['state'] !== 'string' || !(REMINDER_STATES as readonly string[]).includes(o['state'])) return bad('Expected { id, state, snoozedUntil? }.');
      if (o['snoozedUntil'] !== undefined && o['snoozedUntil'] !== null && !isInstantText(o['snoozedUntil'])) return bad('snoozedUntil must be a date and time.');
      return { ok: true, params: { id: o['id'], state: o['state'] as 'pending' | 'fired' | 'snoozed' | 'dismissed', ...(o['snoozedUntil'] === undefined ? {} : { snoozedUntil: o['snoozedUntil'] as string | null }) } };
    },
  },
  'savesphere.reminders.delete': {
    channel: 'dude:savesphere:reminders:delete', arity: 1,
    parse: (v) => {
      const o = closed(v, ['id']);
      return o !== null && isReminderId(o['id']) ? { ok: true, params: { id: o['id'] } } : bad('Expected { id }.');
    },
  },
  'savesphere.reminders.list': {
    channel: 'dude:savesphere:reminders:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'state']);
      if (o === null || (o['itemId'] !== undefined && !isId(o['itemId'])) || (o['state'] !== undefined && !(REMINDER_STATES as readonly unknown[]).includes(o['state']))) return bad('Expected { itemId?, state? }.');
      return { ok: true, params: { ...(o['itemId'] === undefined ? {} : { itemId: o['itemId'] as string }), ...(o['state'] === undefined ? {} : { state: o['state'] as 'pending' | 'fired' | 'snoozed' | 'dismissed' }) } };
    },
  },
  'savesphere.reminders.due': { channel: 'dude:savesphere:reminders:due', arity: 0, parse: none },
  'savesphere.journal.open': {
    channel: 'dude:savesphere:journal:open', arity: 1,
    parse: (v) => {
      const o = closed(v, ['period', 'localDate']);
      return o !== null && (o['period'] === 'day' || o['period'] === 'week') && isLocalDateText(o['localDate']) ? { ok: true, params: { period: o['period'], localDate: o['localDate'] } } : bad('Expected { period: day | week, localDate: YYYY-MM-DD }.');
    },
  },
  'savesphere.journal.entries': {
    channel: 'dude:savesphere:journal:entries', arity: 1,
    parse: (v) => {
      const o = closed(v, ['from', 'to']);
      return o !== null && isLocalDateText(o['from']) && isLocalDateText(o['to']) ? { ok: true, params: { from: o['from'], to: o['to'] } } : bad('Expected { from, to } as YYYY-MM-DD.');
    },
  },
  'savesphere.journal.onThisDay': {
    channel: 'dude:savesphere:journal:onThisDay', arity: 1,
    parse: (v) => {
      const o = closed(v, ['today', 'maxYears']);
      if (o === null || !isLocalDateText(o['today']) || (o['maxYears'] !== undefined && !isInt(o['maxYears'], 0, 100))) return bad('Expected { today, maxYears? }.');
      return { ok: true, params: { today: o['today'], ...(o['maxYears'] === undefined ? {} : { maxYears: o['maxYears'] as number }) } };
    },
  },
  'savesphere.cards.decks': { channel: 'dude:savesphere:cards:decks', arity: 1, parse: optTz },
  'savesphere.cards.queue': {
    channel: 'dude:savesphere:cards:queue', arity: 1,
    parse: (v) => {
      const o = closed(v, ['deckId', 'limit', 'tz']);
      if (o === null || (o['deckId'] !== undefined && !isId(o['deckId'])) || (o['limit'] !== undefined && !isInt(o['limit'], 1, 500)) || (o['tz'] !== undefined && !isTz(o['tz']))) return bad('Expected { deckId?, limit?, tz? }.');
      return { ok: true, params: { ...(o['deckId'] === undefined ? {} : { deckId: o['deckId'] as string }), ...(o['limit'] === undefined ? {} : { limit: o['limit'] as number }), ...(o['tz'] === undefined ? {} : { tz: o['tz'] }) } };
    },
  },
  'savesphere.cards.review': {
    channel: 'dude:savesphere:cards:review', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'ordinal', 'rating', 'durationMs']);
      if (o === null || !cardRef(o) || !isInt(o['rating'], 1, 4) || (o['durationMs'] !== undefined && !isInt(o['durationMs'], 0, 3_600_000))) return bad('Expected { itemId, ordinal, rating: 1 to 4, durationMs? }.');
      return { ok: true, params: { itemId: o['itemId'] as string, ordinal: o['ordinal'] as number, rating: o['rating'] as 1 | 2 | 3 | 4, ...(o['durationMs'] === undefined ? {} : { durationMs: o['durationMs'] as number }) } };
    },
  },
  'savesphere.cards.undoReview': {
    channel: 'dude:savesphere:cards:undoReview', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'ordinal']);
      return o !== null && cardRef(o) ? { ok: true, params: { itemId: o['itemId'] as string, ordinal: o['ordinal'] as number } } : bad('Expected { itemId, ordinal }.');
    },
  },
  'savesphere.resurface.set': {
    channel: 'dude:savesphere:resurface:set', arity: 1,
    parse: (v) => {
      const o = closed(v, ['itemId', 'action', 'until']);
      const action = o?.['action'];
      const until = o?.['until'];
      if (o === null || !isId(o['itemId']) || (action !== 'dismiss' && action !== 'snooze' && action !== 'never' && action !== 'undo')
        || (until !== undefined && (typeof until !== 'string' || until.length === 0 || until.length > 40)) || (action === 'snooze') !== (until !== undefined)) {
        return bad('Expected { itemId, action, until (for a snooze) }.');
      }
      return { ok: true, params: { itemId: o['itemId'], action, ...(until === undefined ? {} : { until }) } };
    },
  },
  'savesphere.comments.list': { channel: 'dude:savesphere:comments:list', arity: 1, parse: commentParams<{ itemId: string }>({ itemId: isId }) },
  'savesphere.comments.create': { channel: 'dude:savesphere:comments:create', arity: 1, parse: commentParams<{ itemId: string; anchor: SaveSphereCommentAnchorInput; body: string }>({ itemId: isId, anchor: isAnchor, body: isCommentBody }) },
  'savesphere.comments.reply': { channel: 'dude:savesphere:comments:reply', arity: 1, parse: commentParams<{ itemId: string; threadId: string; body: string }>({ itemId: isId, threadId: isId, body: isCommentBody }) },
  'savesphere.comments.setResolved': { channel: 'dude:savesphere:comments:setResolved', arity: 1, parse: commentParams<{ itemId: string; threadId: string; resolved: boolean }>({ itemId: isId, threadId: isId, resolved: isBool }) },
  'savesphere.comments.edit': { channel: 'dude:savesphere:comments:edit', arity: 1, parse: commentParams<{ itemId: string; commentId: string; body: string }>({ itemId: isId, commentId: isId, body: isCommentBody }) },
  'savesphere.comments.delete': { channel: 'dude:savesphere:comments:delete', arity: 1, parse: commentParams<{ itemId: string; commentId: string }>({ itemId: isId, commentId: isId }) },
  'savesphere.attachments.add': { channel: 'dude:savesphere:attachments:add', arity: 1, parse: commentParams<{ itemId: string; uploadId: string }>({ itemId: isId, uploadId: isId }) },
  'savesphere.annotations.ensure': { channel: 'dude:savesphere:annotations:ensure', arity: 1, parse: commentParams<{ itemId: string; attachmentId: string }>({ itemId: isId, attachmentId: isId }) },
  'savesphere.items.resolveReview': { channel: 'dude:savesphere:items:resolveReview', arity: 1, parse: commentParams<{ itemId: string }>({ itemId: isId }) },
  'savesphere.collections.create': { channel: 'dude:savesphere:collections:create', arity: 1, parse: commentParams<{ name: string; parentId: string | null }>({ name: isAuthoredText, parentId: isNullableId }) },
  'savesphere.collections.update': {
    channel: 'dude:savesphere:collections:update', arity: 1,
    parse: (v) => {
      const o = closed(v, ['id', 'name', 'parentId']);
      if (o === null || !isId(o['id']) || (o['name'] === undefined && o['parentId'] === undefined) || (o['name'] !== undefined && !isAuthoredText(o['name'])) || (o['parentId'] !== undefined && !isNullableId(o['parentId']))) {
        return bad('Expected { id, name?, parentId? } with at least one change.');
      }
      return { ok: true, params: { id: o['id'], ...(o['name'] === undefined ? {} : { name: o['name'] as string }), ...(o['parentId'] === undefined ? {} : { parentId: o['parentId'] as string | null }) } };
    },
  },
  'savesphere.collections.setTrashed': { channel: 'dude:savesphere:collections:setTrashed', arity: 1, parse: commentParams<{ id: string; trashed: boolean }>({ id: isId, trashed: isBool }) },
  'savesphere.links.create': {
    channel: 'dude:savesphere:links:create', arity: 1,
    // `toBlockId` (Milestone 1102): the checklist line a converted task links back to.
    parse: commentParams<{ fromItemId: string; toItemId: string; kind: 'related' | 'source'; label: string | null; toBlockId?: string }>({ fromItemId: isId, toItemId: isId, kind: (k) => k === 'related' || k === 'source', label: isNullableText, toBlockId: (b) => b === undefined || isId(b) }),
  },
  'savesphere.links.update': { channel: 'dude:savesphere:links:update', arity: 1, parse: commentParams<{ linkId: string; label: string | null }>({ linkId: isId, label: isNullableText }) },
  'savesphere.links.remove': { channel: 'dude:savesphere:links:remove', arity: 1, parse: commentParams<{ linkId: string }>({ linkId: isId }) },
  'savesphere.marks.list': {
    channel: 'dude:savesphere:marks:list', arity: 1,
    parse: (v) => {
      const o = closed(v, ['kind', 'ids']);
      if (o === null || !(SAVESPHERE_REPLICA_MARK_KINDS as readonly unknown[]).includes(o['kind'])) return bad('Expected { kind, ids? }.');
      const kind = o['kind'] as SaveSphereReplicaMarkKind;
      if (o['ids'] === undefined) return { ok: true, params: { kind } };
      const ids = stringList(o['ids'], 64, 500, true);
      return ids === null || ids.length === 0 ? bad('ids is 1 to 500 ids.') : { ok: true, params: { kind, ids } };
    },
  },
  'savesphere.attachments.read': {
    channel: 'dude:savesphere:attachments:read', arity: 1,
    parse: (v) => {
      const o = closed(v, ['attachmentId', 'start', 'length']);
      if (o === null || !isId(o['attachmentId'])) return bad('Expected { attachmentId, start?, length? }.');
      if (o['start'] !== undefined && !isInt(o['start'], 0, 2 ** 50)) return bad('start must be a whole number of bytes.');
      if (o['length'] !== undefined && !isInt(o['length'], 1, SAVESPHERE_ATTACHMENT_SLICE_MAX_BYTES)) return bad('length must be 1 byte to 8 MiB.');
      return {
        ok: true,
        params: { attachmentId: o['attachmentId'], ...(o['start'] === undefined ? {} : { start: o['start'] as number }), ...(o['length'] === undefined ? {} : { length: o['length'] as number }) },
      };
    },
  },
  'savesphere.notify.status': { channel: 'dude:savesphere:notify:status', arity: 0, parse: none },
} satisfies { [M in SaveSphereAgentMethod]: MethodDefinition<M> };

export const SAVESPHERE_AGENT_METHODS = Object.keys(SAVESPHERE_METHODS) as SaveSphereAgentMethod[];
export const isSaveSphereAgentMethod = (value: unknown): value is SaveSphereAgentMethod => typeof value === 'string' && Object.hasOwn(SAVESPHERE_METHODS, value);
