import type {
  SaveSphereAnnotationLayer,
  SaveSpherePdfExportStatus,
  SaveSphereAttachment,
  SaveSphereAttachmentCreateRequest,
  SaveSphereAttachmentsResponse,
  SaveSphereBacklinksResponse,
  SaveSphereBookmark,
  SaveSphereBookmarkView,
  SaveSphereCanvasCreateRequest,
  SaveSphereCaptureEnvelope,
  SaveSphereCaptureResponse,
  SaveSphereCollection,
  SaveSphereCollectionCreateRequest,
  SaveSphereCollectionReorderRequest,
  SaveSphereCollectionTreeResponse,
  SaveSphereCollectionUpdateRequest,
  SaveSphereCollectionsResponse,
  SaveSphereHistoryCompareResponse,
  SaveSphereHistoryResponse, SaveSphereHistoryVersion,
  SaveSphereHistoryRestoreResponse,
  SaveSphereHistorySettings,
  SaveSphereHistorySettingsRequest,
  SaveSphereInboxBulkResponse,
  SaveSphereInboxBulkTriageRequest,
  SaveSphereInboxCount,
  SaveSphereInboxListOptions,
  SaveSphereInboxListResponse,
  SaveSphereInboxSnoozeRequest,
  SaveSphereItem,
  SaveSphereItemCreateRequest,
  SaveSphereItemListOptions,
  SaveSphereItemPage,
  SaveSphereItemUpdateRequest,
  SaveSphereItemUpdateResult,
  SaveSphereLink,
  SaveSphereLinkCreateRequest,
  SaveSphereLinksResponse,
  SaveSphereSearchOptions,
  SaveSphereSearchResponse,
  SaveSpherePurgePreview,
  SaveSphereReplicaPreview,
  SaveSpherePurgeResponse,
  SaveSphereTag,
  SaveSphereTagMergeResponse,
  SaveSphereTagsResponse,
  SaveSphereTrashSummary,
  UploadOpenSession,
} from '@dude-devtools/contracts/hub';
import type { Signal } from '@angular/core';
import type { SaveSphereLocalChange, SaveSphereLocalStatus } from '@dude-devtools/contracts';
import type { SaveStatus } from '@dude-devtools/savesphere/save-state';

/** Which adapter answers: the Hub-served web build, a desktop (its replica over IPC, Milestone 878), or nothing (Pages, standalone web). */
export type SaveSphereHostKind = 'hub-web' | 'desktop' | 'unavailable';

/**
 * What went wrong, in terms a screen can act on (not HTTP): `unavailable` this host has no SaveSphere, `unreachable` the Hub did not answer
 * (network, 5xx, 429, a chunk that would not load), `unauthorized` the owner session is gone, `transferred` the Hub was moved away and is read-only
 * for good, `not-found` the item or collection no longer exists, `conflict` a 409 (a stale or conflicting change), `too-large` a 413, `incompatible`
 * this page and the Hub are out of date with each other, `rejected` any other refusal (400, 403).
 */
export type SaveSphereErrorKind = 'unavailable' | 'unreachable' | 'unauthorized' | 'transferred' | 'not-found' | 'conflict' | 'too-large' | 'incompatible' | 'rejected';

export class SaveSphereError extends Error {
  /** `reason` is the Hub's closed SaveSphere reason (`stale-revision`, `tag-exists`, `update-too-large`, ...) when it sent one. */
  constructor(readonly kind: SaveSphereErrorKind, message: string, readonly reason?: string, readonly status?: number) {
    super(message);
    this.name = 'SaveSphereError';
  }
}

/**
 * What a port can do beyond reading and editing notes. Each flag gates a whole panel, so a host that cannot do it shows an honest "needs the Hub" line
 * instead of a control that always fails. Hub web has both; the desktop replica has neither (PD-170: history is online-only on every platform; PD-177: a purge
 * is a Hub step-up action), and `unavailable` has none.
 */
export interface SaveSphereCapabilities {
  /** Version history, compare and restore (Milestone 873). */
  readonly history: boolean;
  /** The trash summary and the previewed, confirmed permanent purge (Milestone 874). */
  readonly purge: boolean;
  /** Mark reviewed (clears `needs_review`): a Hub route with no replica operation, so a desktop copy says "needs the Hub" instead of a button (Milestone 878 chunk B2). */
  readonly markReviewed: boolean;
  /** Files can be added to a note although the port has a replica (a desktop, Milestone 1100). Hub web needs no flag. */
  readonly attachments?: boolean;
  /** The personal vault (Milestone 883, chunk B2; PD-156, PD-175): online-only, Hub web only. Whether the "Vault" entry is offered at all; the vault itself is `SAVESPHERE_VAULT`. */
  readonly vault: boolean;
  /** The inbox and the bookmark view (32-SS3, Milestone 899): Hub-live only, like history (the replicas hold the inbox fields but have no inbox list query yet), so a host without it shows a "needs the Hub" line. */
  readonly inbox: boolean;
  /**
   * The structure screens (32-SS5, Milestone 1021): the Agenda, Reminders, Journal and Review routes and the entries that open them. True on Hub web (live) and on a desktop whose replica answers the structure methods
   * (it works offline, and edits sync later). Optional so a port literal written before Milestone 1021 still compiles; absent means false.
   */
  readonly structure?: boolean;
  /**
   * The inbox answered from the desktop replica (32-SS5, Milestone 1022, PD-261): the inbox screen, its sidebar link and its count work offline with no Hub, and the inbox gains "Convert to task". True on a desktop whose preload
   * carries the inbox methods. It is NOT `inbox`: capture, the bookmark panel, the graph and the home panels stay Hub web only. Optional so a port literal written before Milestone 1022 still compiles; absent means false.
   */
  readonly inboxLocal?: boolean;
  /** The graph answered from the desktop replica (32-SS6, Milestone 1103, PD-289). Hub web has the graph through `inbox`. */
  readonly graphLocal?: boolean;
  /**
   * How the permanent purge is confirmed (32-SS5, Milestone 1044, PD-261). Absent: the Hub web flow (the owner ticks "I understand"). `typed`: the desktop flow, which is
   * stricter (Destructive-Action Contract): more than one item needs the owner to type `PURGE <count>`, exactly one needs only the explicit delete button.
   */
  readonly purgeConfirmation?: 'typed';
}

/** What a replica pushes: rows or documents changed (`SaveSphereLocalChange`, ids only), or the status moved (a run started or ended, the category flipped, the budget changed). */
export type SaveSphereReplicaEvent =
  | { readonly kind: 'changed'; readonly change: SaveSphereLocalChange }
  | { readonly kind: 'status'; readonly status: SaveSphereLocalStatus };

/** A change the Hub refused (an outbox record in the `rejected` state): kept until the owner dismisses it, and the replica has already put the item back to the Hub's version. */
export interface SaveSphereFailedOp {
  readonly opId: string;
  readonly itemId: string | null;
  /** The outbox operation type (`item.update`, `item.trash`, ...). */
  readonly type: string;
  /** The Hub's closed refusal reason, when it sent one (never the Hub's free text). */
  readonly reason: string | null;
  readonly createdAt: string;
}

/** An attachment read whole from the replica: the bytes as a Blob (the page makes an object URL for a preview, or saves it with the file-save facility). */
export interface SaveSphereAttachmentFile {
  readonly blob: Blob;
  readonly name: string;
  readonly mediaType: string;
  /** True when this read had to fetch the file from the Hub first (it was not on this device). */
  readonly fetchedFromHub: boolean;
}

/** An attachment row of a replica adds whether its bytes are on this device (`present`) or not (`absent`, `partial`): nothing on a Hub-backed row. */
export type SaveSphereAttachmentCopy = 'absent' | 'partial' | 'present';
export type SaveSphereAttachmentWithCopy = SaveSphereAttachment & { readonly localCopy?: SaveSphereAttachmentCopy };

/**
 * The local replica seen by the screens (desktop only; Milestone 878). Settings > Sync drives enable, preview, confirm, budget, disable and wipe through it; the
 * store listens to `subscribe` to refresh what is shown, and reads the failed operations, the per-item save state and attachment bytes. Every method rejects with
 * a `SaveSphereError` (fixed sentences). Nothing here downloads before `confirm`.
 */
export interface SaveSphereReplicaFacet {
  /** The last known status (null until the first answer); updated by the Agent's pushed events. */
  readonly status: Signal<SaveSphereLocalStatus | null>;
  refreshStatus(): Promise<void>;
  /** Registers a listener for pushed changes and status changes; returns the unsubscribe function. */
  subscribe(listener: (event: SaveSphereReplicaEvent) => void): () => void;
  /** The SaveSphere sync category must already be on. Enables on the Hub, opens the copy and answers the first-sync preview; downloads nothing. */
  enable(budgetBytes?: number): Promise<{ readonly status: SaveSphereLocalStatus; readonly preview: SaveSphereReplicaPreview }>;
  /** The owner confirmed the preview and the budget: the first sync starts. */
  confirm(budgetBytes?: number): Promise<SaveSphereLocalStatus>;
  /** Stops syncing, turns the category off, keeps the local copy and unsent edits. */
  disable(): Promise<SaveSphereLocalStatus>;
  /** Deletes the local copy. `kept` when edits have not reached the Hub yet and `discardPending` was not given (nothing was deleted). */
  wipe(options?: { readonly discardPending?: boolean }): Promise<'wiped' | 'kept'>;
  setBudget(budgetBytes: number): Promise<SaveSphereLocalStatus>;
  syncNow(): Promise<SaveSphereLocalStatus>;
  listFailedOps(): Promise<readonly SaveSphereFailedOp[]>;
  dismissOp(opId: string): Promise<void>;
  /** One item's PD-164 chip input from the replica. */
  saveStatus(itemId: string): Promise<SaveStatus>;
  readAttachment(attachmentId: string): Promise<SaveSphereAttachmentFile>;
}

/** An edit's outcome as the contract states it, plus, from a replica, whether that edit has reached the Hub yet (the PD-164 chip reads it). */
export interface SaveSphereUpdateOutcome extends SaveSphereItemUpdateResult {
  /** Set by the desktop replica only: `pending` is a local edit the Hub has not confirmed, `failed` one it refused, `synced` one it holds. */
  readonly replicaState?: 'synced' | 'pending' | 'failed';
}

/** What an upload reports while it runs and what it asks of the port (a pure transport concern: the store owns the state machine). */
export interface SaveSphereUploadOptions {
  /** Resume this session (the id a failed attempt reported through `onSession`) instead of starting a new one. */
  readonly uploadId?: string;
  readonly signal?: AbortSignal;
  /** Called once the Hub's session id is known, so a failed upload can be resumed. */
  readonly onSession?: (uploadId: string) => void;
  readonly onProgress?: (progress: { readonly receivedBytes: number; readonly totalBytes: number }) => void;
}

/** A completed upload: `uploadId` is what `addAttachment` and a File item's `file` adopt. */
export interface SaveSphereUploaded {
  readonly uploadId: string;
  readonly sha256: string;
  readonly size: number;
}

/**
 * The SaveSphere data port (32-SS2, Milestone 870): everything the destination reads and writes, typed over the `@dude-devtools/api-client` `saveSphere*` methods with
 * the credential taken out (the adapter owns it: the owner cookie plus CSRF on Hub web). `available` is synchronous so a route `canMatch`, the sidebar and the
 * palette can decide without a round trip: when it is false the destination does not exist (no link, no route, no palette entry) and every method rejects with
 * a `SaveSphereError` of kind `unavailable`. Every method rejects with a `SaveSphereError`, never a raw client error.
 */
export interface SaveSpherePort {
  readonly kind: SaveSphereHostKind;
  /**
   * Synchronous so a route `canMatch`, the sidebar and the palette decide without a round trip. Hub web: always true. Desktop: true once this device is
   * enrolled, the SaveSphere sync category is on and the replica's first-sync budget was confirmed (read it inside a template or a computed and it follows).
   */
  readonly available: boolean;
  readonly capabilities: SaveSphereCapabilities;
  /** Only the desktop adapter: the local replica (see `SaveSphereReplicaFacet`). */
  readonly replica?: SaveSphereReplicaFacet;
  /** Resolves once `available` reflects the host (the desktop reads its replica status asynchronously); absent when it never changes. A route guard awaits it. */
  readonly ready?: Promise<void>;
  /** Resolves attachment bytes on a local adapter without issuing a Hub request. */
  readonly blobUrl?: (sha256: string) => string | null;
  /** Tells the Hub's audit how many linked images a note now shows inline (a count, no content). Absent where there is no Hub to tell. */
  readonly reportLinkedImagesShown?: (count: number) => Promise<void>;
  /** Writes are complete in this local environment and have no Hub acknowledgement. */
  readonly localWrites?: true;
  listItems(options?: SaveSphereItemListOptions): Promise<SaveSphereItemPage>;
  getItem(id: string): Promise<SaveSphereItem>;
  /**
   * The merged Yjs state of a note's body (a base64-free update), for a canvas card's first lines (Milestone 993, PD-234). Only the Hub web adapter has it (the desktop reads its replica's document
   * itself); an adapter without it leaves a card with a title and tags only. Rejects with a `SaveSphereError`.
   */
  readNoteState?(id: string): Promise<Uint8Array>;
  createItem(body: SaveSphereItemCreateRequest): Promise<SaveSphereItem>;
  /**
   * Creates a canvas item and its empty document (32-SS4, Milestone 994, PD-218, PD-233; the Hub's `POST /canvases`; on a desktop a replica write that syncs later, Milestone 1104). An adapter without it
   * (Pages) leaves the New canvas entries out and says so.
   */
  createCanvas?(body?: SaveSphereCanvasCreateRequest): Promise<SaveSphereItem>;
  /** Always answers with the merge outcome (`applied`, `merged`, `unchanged`, or `conflict-copied` for a past-the-limit union). */
  updateItem(id: string, body: SaveSphereItemUpdateRequest): Promise<SaveSphereUpdateOutcome>;
  trashItem(id: string): Promise<SaveSphereItem>;
  restoreItem(id: string): Promise<SaveSphereItem>;
  /** Clears `needs_review` (a conflict copy or an item edited after it was deleted elsewhere). */
  resolveReview(id: string): Promise<SaveSphereItem>;
  listNeedsReview(page?: { limit?: number; cursor?: string }): Promise<SaveSphereItemPage>;
  collectionTree(): Promise<SaveSphereCollectionTreeResponse>;
  /** Every collection, flat; with `includeTrashed` the trashed ones too (the Hub has no trashed-only route, so a screen filters on `trashedAt`). */
  listCollections(options?: { includeTrashed?: boolean }): Promise<SaveSphereCollectionsResponse>;
  createCollection(body: SaveSphereCollectionCreateRequest): Promise<SaveSphereCollection>;
  /** Rename and or move (`parentId: null` moves to the root). A cycle or a move past the depth limit is refused with reason `cycle` or `depth-exceeded`. */
  updateCollection(id: string, body: SaveSphereCollectionUpdateRequest): Promise<SaveSphereCollection>;
  reorderCollections(body: SaveSphereCollectionReorderRequest): Promise<SaveSphereCollectionsResponse>;
  /** Trashes the collection and its whole subtree (items stay members and are only hidden with it). */
  trashCollection(id: string): Promise<SaveSphereCollection>;
  restoreCollection(id: string): Promise<SaveSphereCollection>;
  listTags(): Promise<SaveSphereTagsResponse>;
  renameTag(id: string, name: string): Promise<SaveSphereTag>;
  /** Moves every item of `sourceId` to `targetId` and removes the source tag. */
  mergeTags(sourceId: string, targetId: string): Promise<SaveSphereTagMergeResponse>;
  /** Title and passage search (Milestone 869); also what the item pickers use for a title typeahead. */
  search(q: string, options?: SaveSphereSearchOptions): Promise<SaveSphereSearchResponse>;
  createLink(body: SaveSphereLinkCreateRequest): Promise<SaveSphereLink>;
  updateLinkLabel(id: string, label: string | null): Promise<SaveSphereLink>;
  deleteLink(id: string): Promise<void>;
  listLinks(id: string): Promise<SaveSphereLinksResponse>;
  listBacklinks(id: string, query?: { blockId?: string; includeTrashed?: boolean; limit?: number; cursor?: string }): Promise<SaveSphereBacklinksResponse>;
  listAttachments(id: string, options?: { trashed?: boolean | 'any' }): Promise<SaveSphereAttachmentsResponse>;
  /** The SS1 resumable chunked upload of one file (every chunk hashed, missing chunks only, retried with backoff); resolves once the Hub holds the whole blob. */
  uploadFile(file: File, options?: SaveSphereUploadOptions): Promise<SaveSphereUploaded>;
  /** Abandons an unfinished upload session (the Hub removes its staged bytes). Best effort for a cancel. */
  abortUpload(uploadId: string): Promise<void>;
  /** The owner's unfinished upload sessions (Hub web only; absent elsewhere). */
  listOpenUploads?(): Promise<readonly UploadOpenSession[]>;
  /** Whether `file` is the file that session was started from (size and every received chunk's SHA-256). */
  matchesOpenUpload?(file: File, session: UploadOpenSession): Promise<boolean>;
  /** Adopts a completed upload as a note's `attachment`. */
  addAttachment(itemId: string, body: SaveSphereAttachmentCreateRequest): Promise<SaveSphereAttachment>;
  /** Soft remove; an `original` cannot be trashed alone (reason `invalid`). */
  trashAttachment(itemId: string, attachmentId: string): Promise<SaveSphereAttachment>;
  restoreAttachment(itemId: string, attachmentId: string): Promise<SaveSphereAttachment>;
  /**
   * Gets or creates (registers) the annotation layer of a PDF attachment (32-SS4, Milestone 978, PD-226): the answer carries the layer's `docId` and the SHA-256 of the exact bytes it annotates. On a desktop the replica holds the layer and
   * registers it over the Hub when it does not have it yet (Milestone 1104); absent on hosts without a Hub, where the viewer stays read-only.
   */
  ensureAnnotationLayer?(itemId: string, attachmentId: string): Promise<SaveSphereAnnotationLayer>;
  /**
   * "Export annotated copy" of a PDF attachment (32-SS4, Milestone 980, PD-227): asks the Hub to write the annotation layer into a NEW file item "(annotated)", as real PDF annotations or (`flatten`) burned into the pages. Answers
   * `pending` with the job to poll with `getPdfExport`, or `done` with the item when that exact copy already exists. Hub web and a desktop signed in as the owner (the worker job runs on the Hub); absent elsewhere, where the viewer does not offer the button.
   */
  exportAnnotatedPdf?(itemId: string, attachmentId: string, options?: { flatten?: boolean }): Promise<SaveSpherePdfExportStatus>;
  /** The state of one export request (`pending`, `done` with the new item, or `failed` with a closed code and a calm message). */
  getPdfExport?(itemId: string, attachmentId: string, jobId: string): Promise<SaveSpherePdfExportStatus>;
  /**
   * Version history (Milestone 873; PD-165, PD-166, PD-170). Online only on every platform: a replica carries no history tier, so only the Hub-web adapter
   * answers and the others reject with `unavailable`. `history` pages the item's versions newest first; `compareVersions` takes version ids or `current`
   * (both ends the same source); `restoreVersion` restores a version as a forward edit behind a `pre-restore` snapshot.
   */
  history(itemId: string, page?: { limit?: number; cursor?: string }): Promise<SaveSphereHistoryResponse>;
  compareVersions(itemId: string, from: string, to: string): Promise<SaveSphereHistoryCompareResponse>;
  restoreVersion(itemId: string, versionId: string): Promise<SaveSphereHistoryRestoreResponse>;
  /** Saves the note body as it is now as a named version, which thinning keeps (Milestone 1090). */
  nameVersion(itemId: string, label: string): Promise<SaveSphereHistoryVersion>;
  getHistorySettings(): Promise<SaveSphereHistorySettings>;
  /** A value under a floor is refused (kind `rejected`, the Hub's sentence as the message). */
  setHistorySettings(body: SaveSphereHistorySettingsRequest): Promise<SaveSphereHistorySettings>;
  /**
   * Trash and permanent purge (Milestone 874; PD-130, PD-167). Desktop and Hub web only (PD-177): the desktop adapter answers `unavailable` until Milestone 878 and
   * the unavailable one always does. `trashSummary` reads the trashed and purge-eligible counts; `previewPurge` (needs step-up) changes nothing and returns what a purge
   * of the selection would remove with a single-use 60-second `confirmToken` (no `itemIds`: every purge-eligible item); `purge` (needs step-up) sends the SAME selection
   * and that token and deletes for good. The Hub-web adapter asks the owner for the password when a call needs it and retries once.
   */
  trashSummary(): Promise<SaveSphereTrashSummary>;
  previewPurge(itemIds?: readonly string[]): Promise<SaveSpherePurgePreview>;
  purge(request: { readonly itemIds?: readonly string[]; readonly confirmToken: string }): Promise<SaveSpherePurgeResponse>;
  /**
   * The inbox (32-SS3, Milestone 899; PD-183). Hub-live only (`capabilities.inbox`): `inboxList` pages the untriaged items newest first with the tab, type, channel and snooze filters; `inboxCount` answers the
   * badge and tab numbers and when the next snooze ends; `inboxTriage` applies one action to up to 200 items and answers per item (never all-or-nothing); `inboxSnooze` hides items until a time or, with
   * `until: null`, brings them back.
   */
  inboxList(options?: SaveSphereInboxListOptions): Promise<SaveSphereInboxListResponse>;
  inboxCount(): Promise<SaveSphereInboxCount>;
  inboxTriage(body: SaveSphereInboxBulkTriageRequest): Promise<SaveSphereInboxBulkResponse>;
  inboxSnooze(body: SaveSphereInboxSnoozeRequest): Promise<SaveSphereInboxBulkResponse>;
  /**
   * "Convert to task" (Milestone 1022): for each note a NEW task item, a `source` link from the task to the note, and the note leaves the inbox (an item's base kind never changes, PD-158). Per item, never all-or-nothing, like
   * `inboxTriage`. Only a host with `capabilities.inboxLocal` has it; absent elsewhere (the Hub's inbox has no such action).
   */
  readonly inboxConvertToTask?: (body: { readonly itemIds: readonly string[] }) => Promise<SaveSphereInboxBulkResponse>;
  /**
   * Bookmarks (32-SS3, Milestone 899; PD-182, PD-190, PD-191). `getBookmark` reads the URL fields and the readable-text snapshot (Markdown text); `refetchBookmark` queues the page fetch again;
   * `archiveBookmark` asks for the original to be saved (it either queues the job or answers `refused` with a closed code). The bookmark's icon and image are served by the blob route.
   */
  getBookmark(itemId: string): Promise<SaveSphereBookmarkView>;
  refetchBookmark(itemId: string): Promise<SaveSphereBookmark>;
  archiveBookmark(itemId: string): Promise<SaveSphereBookmark>;
  /**
   * One capture (32-SS3, Milestone 899, part B; PD-184): `POST /api/v1/savesphere/captures` with the owner session. The first post of an idempotency key answers `duplicate: false`, a replay of
   * it the first receipt with `duplicate: true` (both are a success). Files go in as COMPLETED `uploadFile` ids. Hub-live only (`capabilities.inbox`); the `CaptureSubmitter` owns key and upload sequencing.
   */
  capture(envelope: SaveSphereCaptureEnvelope): Promise<SaveSphereCaptureResponse>;
}
