import { HubApiError, HubProtocolError } from '@dude-devtools/api-client';
import type {
  SaveSphereDocPullResponse, SaveSphereDocPushResponse, SaveSphereDocStateResponse, SaveSphereReplicaOpEnvelope, SaveSphereReplicaBudget,
  SaveSphereAnnotationLayer, SaveSphereAttachment, SaveSphereReplicaFeedResponse, SaveSphereReplicaOpsResponse, SaveSphereReplicaPreview, SaveSphereReplicaState,
} from '@dude-devtools/contracts/hub';
import { SAVESPHERE_FEED_PAGE_DEFAULT, SAVESPHERE_REPLICA_ENTITIES_MAX } from '@dude-devtools/contracts/hub';
import { HubManagerError } from '../hub/errors.js';
import type { SaveSphereReplica } from './replica.js';
import type { DocPointer } from './replica-docs.js';
import { ReplicaError } from './replica-types.js';
import type { ReplicaEntities, ReplicaEntityRef, ReplicaUsage } from './replica-types.js';

/**
 * The replica's sync driver (32-SS2, Milestone 877, PD-158, PD-171, PD-174): PURE ORCHESTRATION over an injected Hub port that matches the typed
 * `@dude-devtools/api-client` replica methods. It has no network code, no timers and no credential; the Agent supplies a port built from
 * `HubConnectionManager.deviceCall` (`createManagerHubPort`) and decides WHEN to call `syncOnce` (it never loops by itself).
 *
 * One `syncOnce`: pull the feed and apply it (a page and its cursor in one transaction), push the metadata outbox, push document updates, pull
 * document updates (a snapshot rebase when the Hub's log no longer covers this device; a comment anchored in a document waits for that document's push and goes in a second operation pass), then download attachment blobs that fit the budget and evict
 * what no longer does. Every phase is bounded (`SyncLimits`), so a call always ends; `moreToDo` says a limit was hit and a prompt second call is useful.
 * Stop-on-error: a transport, auth, consent or Hub failure ends the run at once, keeps every cursor and claim consistent (claimed operations are
 * released, applied pages stay applied) and returns an honest status with a back-off hint. Only item-scoped refusals (a document or blob that is gone,
 * an update the Hub refuses for good) are recorded and skipped.
 */

export interface SaveSphereHubPort {
  readFeed(query: { afterSeq: number; limit: number }): Promise<SaveSphereReplicaFeedResponse>;
  /**
   * The current rows of the entities a feed page names (`POST /replica/entities`: the feed is pointers only and the owner read routes refuse a device token).
   * The managed port always has it; a port without one (a test double) makes the driver report `entities-unavailable` instead of guessing.
   */
  readEntities?(refs: readonly ReplicaEntityRef[]): Promise<ReplicaEntities & { missing?: ReplicaEntityRef[] }>;
  pushOps(ops: readonly SaveSphereReplicaOpEnvelope[]): Promise<SaveSphereReplicaOpsResponse>;
  /**
   * The three document calls address a document by its owning item (the route's `:id`) and, for every kind except `note-body`, its `docId` (PD-218; the item-keyed form with no `docId` is the
   * note body, so a note-body call is byte-for-byte what an older Hub expects).
   */
  getDoc(itemId: string, docId?: string): Promise<SaveSphereDocStateResponse>;
  /** `updates` are base64 Yjs updates; the Hub numbers them. */
  pushDocUpdates(itemId: string, updates: readonly string[], docId?: string): Promise<SaveSphereDocPushResponse>;
  pullDocUpdates(itemId: string, query: { afterSeq: number; limit: number; docId?: string }): Promise<SaveSphereDocPullResponse>;
  getBlob(sha256: string, range: { start: number; end: number }): Promise<{ status: 200 | 206; bytes: Uint8Array; start: number; end: number; size: number }>;
  reportUsage?(usedBytes: number): Promise<unknown>;
  enable(): Promise<SaveSphereReplicaState>;
  preview(budgetBytes?: number): Promise<SaveSphereReplicaPreview>;
  confirm(budgetBytes?: number): Promise<SaveSphereReplicaState>;
  getBudget?(): Promise<SaveSphereReplicaBudget>;
  /** Tells the Hub the owner's new budget (best effort; the Hub's value is advisory, the replica enforces its own). */
  setBudget?(budgetBytes: number): Promise<SaveSphereReplicaBudget>;
  disable(): Promise<SaveSphereReplicaState>;
  /** Adopts a finished upload of this device as a note's attachment (32-SS6, Milestone 1100). */
  attachUpload?(itemId: string, uploadId: string): Promise<SaveSphereAttachment>;
  /** Gets or registers the annotation layer of a PDF attachment (32-SS6, Milestone 1104). */
  ensureAnnotationLayer?(itemId: string, attachmentId: string): Promise<SaveSphereAnnotationLayer>;
}

export interface SyncLimits {
  feedPages: number;
  feedPageSize: number;
  opBatches: number;
  docPushItems: number;
  docPullItems: number;
  docPagesPerItem: number;
  blobPieceBytes: number;
  blobBytesPerRun: number;
  blobsPerRun: number;
  /** Wall-clock allowance for one run (between steps, never mid-request). */
  maxDurationMs: number;
}

export const DEFAULT_SYNC_LIMITS: SyncLimits = {
  feedPages: 20, feedPageSize: SAVESPHERE_FEED_PAGE_DEFAULT, opBatches: 10, docPushItems: 100, docPullItems: 100, docPagesPerItem: 20,
  blobPieceBytes: 8 * 1024 * 1024, blobBytesPerRun: 256 * 1024 * 1024, blobsPerRun: 200, maxDurationMs: 120_000,
};

export interface SyncBackoff {
  minMs: number;
  maxMs: number;
  /** Floor after a 429. */
  rateLimitMinMs: number;
}
export const DEFAULT_SYNC_BACKOFF: SyncBackoff = { minMs: 2_000, maxMs: 5 * 60_000, rateLimitMinMs: 10_000 };

export type SyncPhase = 'feed' | 'ops' | 'docs-push' | 'docs-pull' | 'blobs';
/** `outdated`: the Hub refuses this build's feed version; the owner has to update DUDE on this device (Milestone 1080). */
export type SyncErrorKind = 'consent' | 'auth' | 'rate-limited' | 'unavailable' | 'protocol' | 'hub' | 'local' | 'entities-unavailable' | 'outdated';

export interface ReplicaSyncStatus {
  startedAt: string;
  finishedAt: string;
  /** `ok`: everything done. `partial`: a limit was hit, call again. `blocked`: the owner must act (consent, a missing Hub capability). `failed`: retry after `retryAfterMs`. `not-enabled`: nothing to do. */
  outcome: 'ok' | 'partial' | 'blocked' | 'failed' | 'not-enabled';
  /** The phase that stopped the run (null when it completed). */
  stoppedIn: SyncPhase | null;
  feed: { pages: number; entries: number; tombstones: number; refusedVault: number; cursor: number; headSeq: number };
  ops: { sent: number; applied: number; duplicates: number; conflicts: number; rejected: number; unanswered: number };
  docs: { pushed: number; pushFailed: number; pulled: number; snapshots: number; skipped: number };
  blobs: { fetched: number; bytes: number; failed: number; skippedForBudget: number; evicted: number };
  usage: ReplicaUsage;
  error: null | { phase: SyncPhase; kind: SyncErrorKind; reason?: string; message: string };
  /** Wait at least this long before the next attempt; null when retrying will not help until the owner acts. */
  retryAfterMs: number | null;
  moreToDo: boolean;
}

export interface ReplicaSyncDriver {
  syncOnce(): Promise<ReplicaSyncStatus>;
  /** The result of the last finished run. */
  lastStatus(): ReplicaSyncStatus | null;
  isRunning(): boolean;
  /** Hub `enable` then local enable (idempotent). */
  enable(): Promise<SaveSphereReplicaState>;
  /** What a first sync would copy, before anything is downloaded; writes nothing. */
  preview(budgetBytes?: number): Promise<SaveSphereReplicaPreview>;
  /** Records the budget and the owner's confirmation on the Hub, then locally; only after this does `syncOnce` download anything. */
  confirm(budgetBytes?: number): Promise<SaveSphereReplicaState>;
  /** Tells the Hub, then wipes the replica (`discardPending` to drop unsynced local changes). The next enable is a full rebase. */
  disable(options?: { discardPending?: boolean }): Promise<void>;
}

export interface ReplicaSyncDriverOptions {
  replica: SaveSphereReplica;
  hub: SaveSphereHubPort;
  now?: () => Date;
  /** Monotonic milliseconds for the duration limit. */
  clock?: () => number;
  limits?: Partial<SyncLimits>;
  backoff?: Partial<SyncBackoff>;
}

export class SyncStop extends Error {
  constructor(readonly kind: SyncErrorKind, message: string, readonly reason?: string, readonly retryable = true) {
    super(message);
  }
}

const CONSENT_REASONS = new Set(['category-disabled', 'replica-not-enabled', 'replica-not-confirmed']);

/** Turns whatever a Hub call threw into a stop with a kind; the message never carries a credential. */
export function classifySyncError(error: unknown): SyncStop {
  if (error instanceof SyncStop) return error;
  if (error instanceof ReplicaError) return new SyncStop('local', error.message, error.code, false);
  if (error instanceof HubApiError) {
    if (error.status === 409 && error.reason === 'replica-outdated') return new SyncStop('outdated', 'Update DUDE on this device to keep SaveSphere in sync.', error.reason, false);
    if (error.status === 403 && error.reason !== undefined && CONSENT_REASONS.has(error.reason)) return new SyncStop('consent', error.message, error.reason, false);
    if (error.status === 401 || error.status === 403) return new SyncStop('auth', error.message, error.reason);
    if (error.status === 429) return new SyncStop('rate-limited', error.message, error.reason);
    if (error.status >= 500) return new SyncStop('unavailable', error.message, error.code);
    return new SyncStop('hub', error.message, error.reason ?? error.code);
  }
  if (error instanceof HubProtocolError) return new SyncStop('protocol', error.message);
  if (error instanceof HubManagerError) return new SyncStop('unavailable', error.message, error.code);
  return new SyncStop('unavailable', error instanceof Error ? error.message : 'The Hub could not be reached.');
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
const unb64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'));
/** The most references the Hub answers in one call. */
const REF_CHUNK = SAVESPHERE_REPLICA_ENTITIES_MAX;

export function createReplicaSyncDriver(options: ReplicaSyncDriverOptions): ReplicaSyncDriver {
  const { replica, hub } = options;
  const limits: SyncLimits = { ...DEFAULT_SYNC_LIMITS, ...options.limits };
  const backoff: SyncBackoff = { ...DEFAULT_SYNC_BACKOFF, ...options.backoff };
  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? (() => Date.now());
  let running: Promise<ReplicaSyncStatus> | null = null;
  let last: ReplicaSyncStatus | null = null;

  async function run(): Promise<ReplicaSyncStatus> {
    const startedAt = now().toISOString();
    const started = clock();
    const status: ReplicaSyncStatus = {
      startedAt, finishedAt: startedAt, outcome: 'ok', stoppedIn: null,
      feed: { pages: 0, entries: 0, tombstones: 0, refusedVault: 0, cursor: replica.feedCursor(), headSeq: replica.state().headSeq },
      ops: { sent: 0, applied: 0, duplicates: 0, conflicts: 0, rejected: 0, unanswered: 0 },
      docs: { pushed: 0, pushFailed: 0, pulled: 0, snapshots: 0, skipped: 0 },
      blobs: { fetched: 0, bytes: 0, failed: 0, skippedForBudget: 0, evicted: 0 },
      usage: replica.usage(), error: null, retryAfterMs: null, moreToDo: false,
    };
    const state = replica.state();
    if (!state.enabled || !state.confirmed) {
      status.outcome = 'not-enabled';
      status.finishedAt = now().toISOString();
      return status;
    }
    const overTime = (): boolean => clock() - started >= limits.maxDurationMs;
    let phase: SyncPhase = 'feed';
    try {
      replica.recoverInflight();

      // A replica enabled before Milestone 1021 has no owner key yet: ask the Hub once (`enable` is idempotent and answers it), so a journal entry can be opened offline. Best effort, never a failure of the run.
      if (state.ownerKey === null) {
        try { const key = (await hub.enable()).ownerKey; if (key !== undefined) replica.setOwnerKey(key); } catch { /* an older Hub, or offline: the next run asks again */ }
      }

      phase = 'feed';
      await pullFeed(status, overTime);
      phase = 'ops';
      const changed = await pushOps(status, overTime);
      if (changed && !overTime()) { phase = 'feed'; await pullFeed(status, overTime, 5); }
      // A comment held back behind its document's updates (Milestone 1080) goes once they are pushed.
      const held = replica.hasHeldOps();
      phase = 'docs-push';
      await pushDocs(status, overTime);
      if (held) {
        if (overTime()) status.moreToDo = true;
        else {
          phase = 'ops';
          if (await pushOps(status, overTime)) { phase = 'feed'; await pullFeed(status, overTime, 5); }
          if (replica.hasHeldOps()) status.moreToDo = true;
        }
      }
      phase = 'docs-pull';
      await pullDocs(status, overTime);
      phase = 'blobs';
      await fetchBlobs(status, overTime);
      status.usage = replica.usage();
      if (hub.reportUsage) { try { await hub.reportUsage(status.usage.usedBytes); } catch { /* the usage report is a courtesy, never a failure */ } }
      replica.recordSyncResult({ ok: true });
      status.outcome = status.moreToDo ? 'partial' : 'ok';
    } catch (error) {
      const stop = classifySyncError(error);
      status.stoppedIn = phase;
      status.error = { phase, kind: stop.kind, ...(stop.reason === undefined ? {} : { reason: stop.reason }), message: stop.message.slice(0, 300) };
      status.moreToDo = false;
      replica.recordSyncResult({ ok: false, error: `${phase}: ${stop.message}` });
      const failures = replica.state().failureCount;
      if (stop.kind === 'consent' || stop.kind === 'entities-unavailable' || !stop.retryable) {
        status.outcome = 'blocked';
        status.retryAfterMs = null;
      } else {
        status.outcome = 'failed';
        const base = Math.min(backoff.maxMs, backoff.minMs * 2 ** Math.max(0, failures - 1));
        status.retryAfterMs = stop.kind === 'rate-limited' ? Math.max(backoff.rateLimitMinMs, base) : base;
      }
      status.usage = replica.usage();
    }
    status.feed.cursor = replica.feedCursor();
    status.feed.headSeq = replica.state().headSeq;
    status.finishedAt = now().toISOString();
    return status;
  }

  // ---- feed ----------------------------------------------------------------------------------------------------------------------------------

  async function fetchEntities(refs: readonly ReplicaEntityRef[]): Promise<ReplicaEntities> {
    if (refs.length === 0) return {};
    if (hub.readEntities === undefined) {
      throw new SyncStop('entities-unavailable', 'This Hub connection cannot read the rows a feed page names, so this replica cannot apply it.', 'entities-unavailable', false);
    }
    const merged: Required<ReplicaEntities> = {
      items: [], collections: [], tags: [], links: [], attachments: [], bookmarks: [], passages: [], itemTypes: [], propertyDefs: [], itemProperties: [], views: [], savedSearches: [], taskCompletions: [], reminders: [], cardReviews: [], cardStates: [],
      commentThreads: [], comments: [], marks: [],
    };
    for (let at = 0; at < refs.length; at += REF_CHUNK) {
      const part = await hub.readEntities(refs.slice(at, at + REF_CHUNK));
      for (const key of Object.keys(merged) as Array<keyof Required<ReplicaEntities>>) (merged[key] as unknown[]).push(...(part[key] ?? []));
    }
    return merged;
  }

  async function pullFeed(status: ReplicaSyncStatus, overTime: () => boolean, maxPages = limits.feedPages): Promise<void> {
    for (let page = 0; page < maxPages; page++) {
      if (page > 0 && overTime()) { status.moreToDo = true; return; }
      const cursor = replica.feedCursor();
      let response: SaveSphereReplicaFeedResponse;
      try {
        response = await hub.readFeed({ afterSeq: cursor, limit: limits.feedPageSize });
      } catch (error) {
        if (!(error instanceof HubApiError) || error.reason !== 'cursor-expired') throw error;
        if (await resync(status, overTime)) continue;
        status.moreToDo = true;
        return;
      }
      if (response.hasMore && response.nextSeq <= cursor) throw new SyncStop('protocol', 'The Hub reported more feed rows without moving the cursor.');
      const refs = replica.feedRefs(response.entries);
      const entities = await fetchEntities(refs);
      const applied = replica.applyFeedPage({ entries: response.entries, nextSeq: response.nextSeq, headSeq: response.headSeq }, entities);
      status.feed.pages++;
      status.feed.entries += applied.applied;
      status.feed.tombstones += applied.tombstones;
      status.feed.refusedVault += applied.refusedVault;
      if (!response.hasMore) return;
    }
    status.moreToDo = true;
  }

  /**
   * The cursor expired (Milestone 1089). Unsent operations go first, so that what this device made is known to the Hub before it is asked about; then everything held is checked and what is gone is removed.
   * False when the operations did not all go in this run: nothing is removed yet, and the next run is answered `cursor-expired` again.
   */
  async function resync(status: ReplicaSyncStatus, overTime: () => boolean): Promise<boolean> {
    const before = status.moreToDo;
    status.moreToDo = false;
    await pushOps(status, overTime);
    const unsent = status.moreToDo;
    status.moreToDo ||= before;
    if (unsent || overTime()) return false;
    const refs = replica.heldRefs();
    if (refs.length > 0 && hub.readEntities === undefined) throw new SyncStop('entities-unavailable', 'This Hub connection cannot say what it still holds, so this replica cannot resynchronize.', 'entities-unavailable', false);
    const gone: ReplicaEntityRef[] = [];
    for (let at = 0; at < refs.length; at += REF_CHUNK) gone.push(...((await hub.readEntities!(refs.slice(at, at + REF_CHUNK))).missing ?? []));
    replica.resync(gone);
    return true;
  }

  // ---- metadata operations -------------------------------------------------------------------------------------------------------------------

  /** Returns true when the Hub changed something (so the feed is worth pulling again). */
  async function pushOps(status: ReplicaSyncStatus, overTime: () => boolean): Promise<boolean> {
    let changed = false;
    for (let batch = 0; batch < limits.opBatches; batch++) {
      if (batch > 0 && overTime()) { status.moreToDo = true; return changed; }
      const ops = replica.claimOps();
      if (ops.length === 0) return changed;
      let response: SaveSphereReplicaOpsResponse;
      try {
        response = await hub.pushOps(ops);
      } catch (error) {
        replica.releaseOps(ops.map((o) => o.opId));
        throw error;
      }
      status.ops.sent += ops.length;
      const summary = replica.applyOpResults(response.results);
      const answered = new Set(response.results.map((r) => r.opId));
      const unanswered = ops.filter((o) => !answered.has(o.opId)).map((o) => o.opId);
      if (unanswered.length > 0) { replica.releaseOps(unanswered); status.ops.unanswered += unanswered.length; }
      status.ops.applied += summary.applied;
      status.ops.duplicates += summary.duplicates;
      status.ops.conflicts += summary.conflicts;
      status.ops.rejected += summary.rejected;
      if (summary.applied + summary.conflicts > 0) changed = true;
      // A Hub that answers nothing for a batch would be claimed again at once: stop instead of looping.
      if (answered.size === 0) throw new SyncStop('protocol', 'The Hub answered none of the operations in a batch.');
    }
    status.moreToDo = true;
    return changed;
  }

  // ---- documents -----------------------------------------------------------------------------------------------------------------------------

  async function pushDocs(status: ReplicaSyncStatus, overTime: () => boolean): Promise<void> {
    // A document of an item whose create has not reached the Hub waits for it (the create is still queued behind a held comment or a batch limit).
    const awaiting = new Set(replica.itemsAwaitingCreate());
    const ids = replica.docsWithPending().filter((d) => !awaiting.has(d.itemId));
    if (ids.length > limits.docPushItems) status.moreToDo = true;
    for (const { itemId, docId, kind } of ids.slice(0, limits.docPushItems)) {
      const hubDocId = kind === 'note-body' ? undefined : docId;
      if (overTime()) { status.moreToDo = true; return; }
      let single = false;
      for (let guard = 0; guard < 200; guard++) {
        const batch = replica.claimDocUpdates(docId, single ? 1 : undefined);
        if (batch.length === 0) break;
        const opIds = batch.map((b) => b.opId);
        try {
          const result = await hub.pushDocUpdates(itemId, batch.map((b) => b64(b.bytes)), hubDocId);
          replica.ackDocUpdates(docId, opIds, result.lastSeq);
          status.docs.pushed += batch.length;
        } catch (error) {
          replica.releaseDocUpdates(opIds);
          if (error instanceof HubApiError && (error.status === 400 || error.status === 413)) {
            // The Hub refuses a batch whole. Retry one update at a time to find the one it refuses; a single refused update is failed for good.
            if (batch.length > 1) { single = true; continue; }
            replica.failDocUpdates(docId, opIds, error.reason ?? error.code);
            status.docs.pushFailed++;
            continue;
          }
          if (error instanceof HubApiError && (error.status === 404 || error.status === 409) && !(error.reason !== undefined && CONSENT_REASONS.has(error.reason))) {
            replica.setDocError(docId, error.reason ?? error.code);
            status.docs.skipped++;
            break;
          }
          throw error;
        }
      }
    }
  }

  async function snapshotDoc({ itemId, docId, kind }: DocPointer, status: ReplicaSyncStatus): Promise<void> {
    const state = await hub.getDoc(itemId, kind === 'note-body' ? undefined : docId);
    replica.applyDocSnapshot(docId, unb64(state.state), state.seq);
    status.docs.snapshots++;
  }

  async function pullDocs(status: ReplicaSyncStatus, overTime: () => boolean): Promise<void> {
    const plan = replica.planDocPulls(limits.docPullItems);
    let budget = limits.docPullItems;
    const skipItem = (docId: string, error: unknown): boolean => {
      if (error instanceof HubApiError && (error.status === 404 || error.status === 409) && !(error.reason !== undefined && CONSENT_REASONS.has(error.reason))) {
        replica.setDocError(docId, error.reason ?? error.code);
        status.docs.skipped++;
        return true;
      }
      // A document whose Hub state is over the 4 MiB ceiling is never stored: record it on that document and go on, so one oversize layer cannot stop every other document's sync.
      if (error instanceof ReplicaError && error.code === 'doc-too-large') {
        replica.setDocError(docId, error.code);
        status.docs.skipped++;
        return true;
      }
      return false;
    };
    for (const pointer of plan.snapshot) {
      if (budget-- <= 0 || overTime()) { status.moreToDo = true; return; }
      try { await snapshotDoc(pointer, status); } catch (error) { if (!skipItem(pointer.docId, error)) throw error; }
    }
    for (const pointer of plan.pull) {
      const { itemId, docId, kind } = pointer;
      const hubDocId = kind === 'note-body' ? undefined : docId;
      if (budget-- <= 0 || overTime()) { status.moreToDo = true; return; }
      try {
        let rebased = false;
        for (let page = 0; page < limits.docPagesPerItem && !rebased; page++) {
          const afterSeq = replica.materializeDoc(docId)?.lastSeq ?? 0;
          const response = await hub.pullDocUpdates(itemId, hubDocId === undefined ? { afterSeq, limit: 500 } : { afterSeq, limit: 500, docId: hubDocId });
          const updates = response.updates.map((u) => ({ seq: u.seq, bytes: unb64(u.update) }));
          const result = replica.applyPulledUpdates(docId, updates, response.lastSeq);
          status.docs.pulled += result.appended;
          // The Hub's log no longer covers this device (a gap, or no rows although the document moved): rebase onto its snapshot.
          if (result.gap || result.tooLarge || (updates.length === 0 && response.lastSeq > afterSeq)) { await snapshotDoc(pointer, status); rebased = true; continue; }
          if (!response.hasMore) break;
          if (page === limits.docPagesPerItem - 1) status.moreToDo = true;
        }
      } catch (error) {
        if (!skipItem(docId, error)) throw error;
      }
    }
  }

  // ---- blobs ---------------------------------------------------------------------------------------------------------------------------------

  async function fetchBlobs(status: ReplicaSyncStatus, overTime: () => boolean): Promise<void> {
    // A budget that was lowered (or growth in documents) is settled first: unpinned attachments go, least recently used first.
    status.blobs.evicted += replica.enforceBudget().evict.length;
    const plan = replica.planBlobFetches();
    status.blobs.skippedForBudget = plan.skippedForBudget;
    const store = replica.blobStore();
    let count = 0;
    for (const entry of plan.fetch) {
      if (count >= limits.blobsPerRun || status.blobs.bytes >= limits.blobBytesPerRun || overTime()) { status.moreToDo = true; return; }
      count++;
      try {
        let offset = store.partialSize(entry.sha256);
        if (offset > entry.size) { store.discardPartial(entry.sha256); offset = 0; }
        while (offset < entry.size) {
          const end = Math.min(entry.size - 1, offset + limits.blobPieceBytes - 1);
          const piece = await hub.getBlob(entry.sha256, { start: offset, end });
          if (piece.size !== entry.size || piece.start !== offset || piece.bytes.byteLength === 0) throw new SyncStop('hub', 'The blob does not match its attachment record.', 'blob-mismatch');
          store.append(entry.sha256, offset, piece.bytes);
          offset += piece.bytes.byteLength;
          status.blobs.bytes += piece.bytes.byteLength;
        }
        try { store.commit(entry.sha256, entry.size); } catch (cause) { throw new SyncStop('hub', (cause as Error).message, 'blob-mismatch'); }
        replica.markBlobPresent(entry.sha256);
        status.blobs.fetched++;
      } catch (error) {
        if (error instanceof HubApiError && (error.status === 404 || error.status === 409) && !(error.reason !== undefined && CONSENT_REASONS.has(error.reason))) {
          store.discardPartial(entry.sha256);
          replica.markBlobFailed(entry.sha256, error.reason ?? error.code);
          status.blobs.failed++;
          continue;
        }
        if (error instanceof SyncStop && error.reason === 'blob-mismatch') {
          store.discardPartial(entry.sha256);
          replica.markBlobFailed(entry.sha256, error.message);
          status.blobs.failed++;
          continue;
        }
        throw error;
      }
    }
  }

  return {
    syncOnce() {
      if (running !== null) return running;
      running = run().then((status) => { last = status; return status; }).finally(() => { running = null; });
      return running;
    },
    lastStatus: () => last,
    isRunning: () => running !== null,
    async enable() {
      const result = await hub.enable();
      replica.markEnabled();
      if (result.ownerKey !== undefined) replica.setOwnerKey(result.ownerKey);
      return result;
    },
    preview: (budgetBytes) => hub.preview(budgetBytes),
    async confirm(budgetBytes) {
      const result = await hub.confirm(budgetBytes);
      replica.markConfirmed(budgetBytes ?? result.budgetBytes);
      if (result.ownerKey !== undefined) replica.setOwnerKey(result.ownerKey);
      return result;
    },
    async disable(disableOptions = {}) {
      if (disableOptions.discardPending !== true && replica.outbox().ops.pending + replica.outbox().ops.inflight > 0) {
        throw new ReplicaError('pending-changes', 'Some local changes have not reached the Hub yet; sync first or discard them.');
      }
      await hub.disable();
      replica.reset({ discardPending: disableOptions.discardPending === true });
    },
  };
}
