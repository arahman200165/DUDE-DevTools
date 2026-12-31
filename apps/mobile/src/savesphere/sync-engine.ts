import { HubApiError, HubProtocolError } from '@dude-devtools/api-client';
import type { SaveSphereReplicaPreview, SaveSphereReplicaState } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_FEED_PAGE_DEFAULT, SAVESPHERE_REPLICA_ENTITIES_MAX } from '@dude-devtools/contracts/hub';
import { sha256 } from '@noble/hashes/sha2.js';
import { MobileHubError } from '../hub/types';
import { DOC_PUSH_BATCH_BYTES, DOC_STATE_CEILING_BYTES, DOC_UPDATE_CEILING_BYTES } from './constants';
import type { ReplicaBlobFiles } from './context';
import type { ReplicaCategoryEngine, ReplicaSyncRun } from './engine';
import type { MobileReplicaHubPort } from './hub-port';
import type { MobileReplica } from './replica';
import { ReplicaError } from './types';
import type { DocRef, ReplicaEntities, ReplicaEntityRef, ReplicaUsage } from './types';
import type { AttachmentRow } from './query';

/**
 * The Android replica's sync engine (32-SS2, Milestone 880, PD-158, PD-171, PD-173, PD-174): PURE ORCHESTRATION over an injected Hub port and file port, the mobile twin of the
 * Agent's replica sync driver and with the same semantics. One `sync`: pull the feed and apply it (entities fetched by reference, a page and its cursor in one transaction),
 * push the metadata outbox (a second feed pull when the Hub changed something; a comment anchored in a document waits for that document's push and goes in a second operation pass), push document updates, pull document updates (a snapshot rebase when the Hub's log no longer
 * covers this device), then settle the budget and download the attachment blobs that fit it. It has no timers and no credential; `MobileSyncDriver` decides WHEN to call it
 * (foreground only) and hands in `assertActive`, which the engine calls between phases, pages, items and blob pieces so a backgrounded app stops promptly with every claim
 * released and every cursor consistent.
 *
 * Android-specific rules: native code never runs Yjs (PD-173), so a document the Hub changed is stored as opaque bytes and left `derived_stale`; the WebView editor (or the Hub)
 * re-derives passages and links later (`replica.staleDerivedDocs()` lists them, `replica.replaceDerived` stores the result). Attachments are view and download only. Memory is
 * bounded by page sizes, single updates of at most 256 KiB, push batches of at most 512 KiB, and blob pieces that go to the file port and the incremental hash, never in memory whole.
 */

/** The native file layer for attachment bytes (A3 backs it with expo-file-system). `delete` removes the final file AND any `.part`; the replica calls it for evictions and tombstones. */
export interface ReplicaEngineFiles extends ReplicaBlobFiles {
  /** Appends `bytes` to the `.part` file of a blob; `offset` equals `partialSize(sha256)` (an implementation may refuse anything else). */
  append(sha256: string, offset: number, bytes: Uint8Array): Promise<void>;
  /** Reads back `length` bytes of the `.part` file from `offset` (to hash an interrupted download's prefix). */
  readPartial(sha256: string, offset: number, length: number): Promise<Uint8Array>;
  /** Publishes the `.part` file as the blob's file (a rename); throws when its size is not `size`. */
  commit(sha256: string, size: number): Promise<void>;
  /** Removes the `.part` file only. */
  discardPartial(sha256: string): Promise<void>;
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
  /** Wall-clock allowance for one run (checked between steps, never mid-request). */
  maxDurationMs: number;
}

/** Smaller than the Agent's: pieces stay far below the native 4 MiB response ceiling and a run is short enough for a foreground session. */
export const DEFAULT_SYNC_LIMITS: SyncLimits = {
  feedPages: 20, feedPageSize: Math.min(200, SAVESPHERE_FEED_PAGE_DEFAULT), opBatches: 10, docPushItems: 50, docPullItems: 50, docPagesPerItem: 10,
  blobPieceBytes: 2 * 1024 * 1024, blobBytesPerRun: 64 * 1024 * 1024, blobsPerRun: 100, maxDurationMs: 90_000,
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
export type SyncErrorKind = 'consent' | 'auth' | 'rate-limited' | 'unavailable' | 'protocol' | 'hub' | 'local' | 'suspended' | 'outdated';

export interface ReplicaSyncStatus {
  startedAt: string;
  finishedAt: string;
  /**
   * `ok`: everything done. `partial`: a limit was hit or the app left the foreground, sync again. `blocked`: the owner must act (consent, authority) or retrying cannot help.
   * `failed`: retry after `retryAfterMs`. `not-enabled`: nothing to do.
   */
  outcome: 'ok' | 'partial' | 'blocked' | 'failed' | 'not-enabled';
  stoppedIn: SyncPhase | null;
  feed: { pages: number; entries: number; tombstones: number; refusedVault: number; cursor: number; headSeq: number };
  ops: { sent: number; applied: number; duplicates: number; conflicts: number; rejected: number; unanswered: number };
  docs: { pushed: number; pushFailed: number; pulled: number; snapshots: number; skipped: number; staleDerived: number };
  blobs: { fetched: number; bytes: number; failed: number; skippedForBudget: number; evicted: number };
  usage: ReplicaUsage;
  error: null | { phase: SyncPhase; kind: SyncErrorKind; reason?: string; message: string };
  /** Wait at least this long before the next attempt; null when retrying will not help until the owner acts. */
  retryAfterMs: number | null;
  moreToDo: boolean;
}

/** Why an attachment could not be made available on this device. */
export class BlobUnavailableError extends Error {
  constructor(readonly reason: 'over-budget' | 'not-on-hub' | 'mismatch' | 'not-synced' | 'busy', message: string) {
    super(message);
    this.name = 'BlobUnavailableError';
  }
}

export interface MobileReplicaEngine extends ReplicaCategoryEngine {
  /** Like `sync`, and returns what happened; shares the single run (a second caller gets the running one's status). */
  syncOnce(run: ReplicaSyncRun): Promise<ReplicaSyncStatus>;
  /** The result of the last finished run (also kept across a suspension). */
  lastStatus(): ReplicaSyncStatus | null;
  isRunning(): boolean;
  /** Hub `enable`, then local enable (idempotent). Nothing is downloaded until `confirm`. */
  enable(): Promise<SaveSphereReplicaState>;
  /** What a first sync would copy at this budget (omit for the Hub's default for Android, 2 GiB); writes nothing. */
  preview(budgetBytes?: number): Promise<SaveSphereReplicaPreview>;
  /** Records the budget and the owner's confirmation on the Hub, then locally; only after this does `sync` download anything. */
  confirm(budgetBytes?: number): Promise<SaveSphereReplicaState>;
  /** Tells the Hub, then wipes the replica and its files (`discardPending` drops unsynced local changes, otherwise they refuse with `pending-changes`). The next enable is a full rebase. */
  disable(options?: { discardPending?: boolean }): Promise<void>;
  /**
   * Makes an attachment's file available for a view the owner asked for (an evicted or not-yet-downloaded blob): the same resumable, hash-verified path as the sync, and it fits
   * the budget or it does not run (eviction never makes room for a view). Waits for a running sync first.
   */
  fetchAttachment(attachmentId: string, run?: ReplicaSyncRun): Promise<AttachmentRow>;
}

export interface MobileReplicaEngineOptions {
  replica: MobileReplica;
  hub: MobileReplicaHubPort;
  /** The `savesphere` sync category consent on this device (the owner's switch). Off: `isConsented` is false and `sync` makes no Hub call. */
  consent: () => boolean | Promise<boolean>;
  /** The same object the replica was given as `blobFiles`, so evictions and tombstones remove the files this engine wrote. */
  files: ReplicaEngineFiles;
  limits?: Partial<SyncLimits>;
  backoff?: Partial<SyncBackoff>;
  now?: () => Date;
  /** Monotonic milliseconds for the duration limit. */
  clock?: () => number;
}

class SyncStop extends Error {
  constructor(readonly kind: SyncErrorKind, message: string, readonly reason?: string, readonly retryable = true) {
    super(message);
  }
}

const CONSENT_REASONS = new Set(['category-disabled', 'replica-not-enabled', 'replica-not-confirmed']);
const isConsentRefusal = (error: HubApiError): boolean => error.reason !== undefined && CONSENT_REASONS.has(error.reason);
/** A refusal that concerns one document or blob (gone, unavailable), never the whole run. */
/** The `docId` the Hub calls take: absent for a note body (the item-keyed alias), the document's own id for a `canvas` or a `pdf-annotations` layer (PD-218). */
const hubDocId = (doc: DocRef): string | undefined => (doc.kind === 'note-body' ? undefined : doc.docId);
const isItemRefusal = (error: unknown): error is HubApiError => error instanceof HubApiError && (error.status === 404 || error.status === 409) && !isConsentRefusal(error);

/** Turns whatever a Hub call threw into a stop with a kind; the message never carries a credential. */
function classifySyncError(error: unknown): SyncStop {
  if (error instanceof SyncStop) return error;
  if (error instanceof ReplicaError) return new SyncStop('local', error.message, error.code, false);
  if (error instanceof HubApiError) {
    if (error.status === 409 && error.reason === 'replica-outdated') return new SyncStop('outdated', 'Update DUDE on this device to keep SaveSphere in sync.', error.reason, false);
    if (error.status === 403 && isConsentRefusal(error)) return new SyncStop('consent', error.message, error.reason, false);
    if (error.status === 401 || error.status === 403) return new SyncStop('auth', error.message, error.reason);
    if (error.status === 429) return new SyncStop('rate-limited', error.message, error.reason);
    if (error.status >= 500) return new SyncStop('unavailable', error.message, error.code);
    return new SyncStop('hub', error.message, error.reason ?? error.code);
  }
  if (error instanceof HubProtocolError) return new SyncStop('protocol', error.message);
  return new SyncStop('unavailable', error instanceof Error ? error.message : 'The Hub could not be reached.');
}

// ---- Base64 and hex without Buffer or atob (Hermes has neither guaranteed, and updates are bytes up to 256 KiB) ---------------------------------------------------

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) table[ALPHABET.charCodeAt(i)] = i;
  return table;
})();
/** The longest base64 text a single 256 KiB update can have. */
const UPDATE_BASE64_MAX = Math.ceil(DOC_UPDATE_CEILING_BYTES / 3) * 4;

export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const CHUNK = 3 * 4096;
  for (let at = 0; at < bytes.length; at += CHUNK) {
    const end = Math.min(bytes.length, at + CHUNK);
    let out = '';
    let i = at;
    for (; i + 2 < end; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += ALPHABET[n >> 18] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + ALPHABET[n & 63];
    }
    if (i < end) {
      const rest = end - i;
      const n = (bytes[i] << 16) | ((rest === 2 ? bytes[i + 1] : 0) << 8);
      out += ALPHABET[n >> 18] + ALPHABET[(n >> 12) & 63] + (rest === 2 ? ALPHABET[(n >> 6) & 63] : '=') + '=';
    }
    parts.push(out);
  }
  return parts.join('');
}

export function decodeBase64(text: string): Uint8Array {
  let length = text.length;
  while (length > 0 && text.charCodeAt(length - 1) === 61) length--;
  const out = new Uint8Array(Math.floor((length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let at = 0;
  for (let i = 0; i < length; i++) {
    const code = text.charCodeAt(i);
    const value = code < 128 ? LOOKUP[code] : -1;
    if (value < 0) throw new SyncStop('protocol', 'The Hub sent malformed base64.');
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[at++] = (acc >> bits) & 255; acc &= (1 << bits) - 1; }
  }
  return out;
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const HASH_READ_BYTES = 1024 * 1024;
const REF_CHUNK = SAVESPHERE_REPLICA_ENTITIES_MAX;

export function createMobileReplicaEngine(options: MobileReplicaEngineOptions): MobileReplicaEngine {
  const { replica, hub, files } = options;
  const limits: SyncLimits = { ...DEFAULT_SYNC_LIMITS, ...options.limits };
  const backoff: SyncBackoff = { ...DEFAULT_SYNC_BACKOFF, ...options.backoff };
  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? (() => Date.now());
  let running: Promise<ReplicaSyncStatus> | null = null;
  let last: ReplicaSyncStatus | null = null;

  const isConsented = async (): Promise<boolean> => {
    if (!(await options.consent())) return false;
    const state = await replica.state();
    return state.enabled && state.confirmed;
  };

  const isCategoryOn = async (): Promise<boolean> => (await options.consent()) === true;

  async function run(session: ReplicaSyncRun): Promise<ReplicaSyncStatus> {
    const startedAt = now().toISOString();
    const started = clock();
    const initial = await replica.state();
    const status: ReplicaSyncStatus = {
      startedAt, finishedAt: startedAt, outcome: 'ok', stoppedIn: null,
      feed: { pages: 0, entries: 0, tombstones: 0, refusedVault: 0, cursor: initial.feedSeq, headSeq: initial.headSeq },
      ops: { sent: 0, applied: 0, duplicates: 0, conflicts: 0, rejected: 0, unanswered: 0 },
      docs: { pushed: 0, pushFailed: 0, pulled: 0, snapshots: 0, skipped: 0, staleDerived: 0 },
      blobs: { fetched: 0, bytes: 0, failed: 0, skippedForBudget: 0, evicted: 0 },
      usage: await replica.usage(), error: null, retryAfterMs: null, moreToDo: false,
    };
    const finish = async (): Promise<ReplicaSyncStatus> => {
      const state = await replica.state();
      status.feed.cursor = state.feedSeq;
      status.feed.headSeq = state.headSeq;
      status.usage = await replica.usage();
      status.docs.staleDerived = (await replica.staleDerivedDocs()).length;
      status.finishedAt = now().toISOString();
      last = status;
      return status;
    };
    if (!(await isConsented())) {
      status.outcome = 'not-enabled';
      return finish();
    }
    const overTime = (): boolean => clock() - started >= limits.maxDurationMs;
    let aborted: unknown = null;
    const guard = (): void => {
      try { session.assertActive(); } catch (error) { aborted = error; throw error; }
    };
    const env: RunEnv = { status, guard, overTime };
    let phase: SyncPhase = 'feed';
    try {
      guard();
      await replica.recoverInflight();
      // A replica enabled before Milestone 1021 has no owner key yet: ask the Hub once (`enable` is idempotent and answers it), so a journal entry can be opened offline. Best effort, never a failure of the run.
      if (initial.ownerKey === null) {
        try { const key = (await hub.enable()).ownerKey; if (key !== undefined) await replica.setOwnerKey(key); } catch (error) { if (error instanceof MobileHubError) throw error; /* an older Hub, or offline: the next run asks again */ }
      }
      phase = 'feed';
      await pullFeed(env);
      guard(); phase = 'ops';
      const changed = await pushOps(env);
      if (changed && !overTime()) { guard(); phase = 'feed'; await pullFeed(env, 5); }
      // A comment held back behind its document's updates (Milestone 1080) goes once they are pushed.
      const held = await replica.hasHeldOps();
      guard(); phase = 'docs-push';
      await pushDocs(env);
      if (held) {
        if (overTime()) status.moreToDo = true;
        else {
          guard(); phase = 'ops';
          if (await pushOps(env)) { guard(); phase = 'feed'; await pullFeed(env, 5); }
          if (await replica.hasHeldOps()) status.moreToDo = true;
        }
      }
      guard(); phase = 'docs-pull';
      await pullDocs(env);
      guard(); phase = 'blobs';
      await fetchBlobs(env);
      status.usage = await replica.usage();
      try { await hub.reportUsage(status.usage.usedBytes); } catch (error) { if (error instanceof MobileHubError) throw error; /* the usage report is a courtesy, never a failure */ }
      await replica.recordSyncResult({ ok: true });
      status.outcome = status.moreToDo ? 'partial' : 'ok';
      return await finish();
    } catch (error) {
      status.stoppedIn = phase;
      if (aborted !== null && error === aborted) {
        // The app left the foreground: nothing failed, every claim was released by the phase that held it. The driver stops; the next foreground round resumes.
        status.outcome = 'partial';
        status.moreToDo = true;
        status.error = { phase, kind: 'suspended', message: 'Synchronization was suspended.' };
        await finish();
        throw error;
      }
      if (error instanceof MobileHubError) {
        status.outcome = 'blocked';
        status.moreToDo = false;
        status.error = { phase, kind: 'auth', reason: error.code, message: error.message.slice(0, 300) };
        await replica.recordSyncResult({ ok: false, error: `${phase}: ${error.message}` });
        await finish();
        throw error;
      }
      const stop = classifySyncError(error);
      status.error = { phase, kind: stop.kind, ...(stop.reason === undefined ? {} : { reason: stop.reason }), message: stop.message.slice(0, 300) };
      status.moreToDo = false;
      await replica.recordSyncResult({ ok: false, error: `${phase}: ${stop.message}` });
      const failures = (await replica.state()).failureCount;
      if (stop.kind === 'consent' || !stop.retryable) {
        status.outcome = 'blocked';
        status.retryAfterMs = null;
      } else {
        status.outcome = 'failed';
        const base = Math.min(backoff.maxMs, backoff.minMs * 2 ** Math.max(0, failures - 1));
        status.retryAfterMs = stop.kind === 'rate-limited' ? Math.max(backoff.rateLimitMinMs, base) : base;
      }
      return finish();
    }
  }

  interface RunEnv { status: ReplicaSyncStatus; guard: () => void; overTime: () => boolean }

  // ---- feed ----------------------------------------------------------------------------------------------------------------------------------

  async function fetchEntities(refs: readonly ReplicaEntityRef[]): Promise<ReplicaEntities> {
    if (refs.length === 0) return {};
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

  async function pullFeed({ status, guard, overTime }: RunEnv, maxPages = limits.feedPages): Promise<void> {
    for (let page = 0; page < maxPages; page++) {
      guard();
      if (page > 0 && overTime()) { status.moreToDo = true; return; }
      const cursor = await replica.feedCursor();
      let response: Awaited<ReturnType<MobileReplicaHubPort['readFeed']>>;
      try {
        response = await hub.readFeed({ afterSeq: cursor, limit: limits.feedPageSize });
      } catch (error) {
        if (!(error instanceof HubApiError) || error.reason !== 'cursor-expired') throw error;
        if (await resync({ status, guard, overTime })) continue;
        status.moreToDo = true;
        return;
      }
      if (response.hasMore && response.nextSeq <= cursor) throw new SyncStop('protocol', 'The Hub reported more feed rows without moving the cursor.');
      const refs = await replica.feedRefs(response.entries);
      const entities = await fetchEntities(refs);
      guard();
      const applied = await replica.applyFeedPage({ entries: response.entries, nextSeq: response.nextSeq, headSeq: response.headSeq }, entities);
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
  async function resync(env: RunEnv): Promise<boolean> {
    const { status, guard, overTime } = env;
    const before = status.moreToDo;
    status.moreToDo = false;
    await pushOps(env);
    const unsent = status.moreToDo;
    status.moreToDo ||= before;
    if (unsent || overTime()) return false;
    const refs = await replica.heldRefs();
    const gone: ReplicaEntityRef[] = [];
    for (let at = 0; at < refs.length; at += REF_CHUNK) {
      guard();
      gone.push(...((await hub.readEntities(refs.slice(at, at + REF_CHUNK))).missing ?? []));
    }
    guard();
    await replica.resync(gone);
    return true;
  }

  // ---- metadata operations -------------------------------------------------------------------------------------------------------------------

  /** Returns true when the Hub changed something (so the feed is worth pulling again). */
  async function pushOps({ status, guard, overTime }: RunEnv): Promise<boolean> {
    let changed = false;
    for (let batch = 0; batch < limits.opBatches; batch++) {
      guard();
      if (batch > 0 && overTime()) { status.moreToDo = true; return changed; }
      const ops = await replica.claimOps();
      if (ops.length === 0) return changed;
      let response: Awaited<ReturnType<MobileReplicaHubPort['pushOps']>>;
      try {
        response = await hub.pushOps(ops);
      } catch (error) {
        await replica.releaseOps(ops.map((o) => o.opId));
        throw error;
      }
      status.ops.sent += ops.length;
      const summary = await replica.applyOpResults(response.results);
      const answered = new Set(response.results.map((r) => r.opId));
      const unanswered = ops.filter((o) => !answered.has(o.opId)).map((o) => o.opId);
      if (unanswered.length > 0) { await replica.releaseOps(unanswered); status.ops.unanswered += unanswered.length; }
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

  async function pushDocs({ status, guard, overTime }: RunEnv): Promise<void> {
    // A document of an item whose create has not reached the Hub waits for it (the create is still queued behind a held comment or a batch limit).
    const awaiting = new Set(await replica.itemsAwaitingCreate());
    const refs = (await replica.docsWithPendingUpdates()).filter((d) => !awaiting.has(d.itemId));
    if (refs.length > limits.docPushItems) status.moreToDo = true;
    for (const doc of refs.slice(0, limits.docPushItems)) {
      guard();
      if (overTime()) { status.moreToDo = true; return; }
      let single = false;
      for (let attempts = 0; attempts < 200; attempts++) {
        guard();
        const batch = await replica.claimDocUpdates(doc, single ? 1 : DOC_PUSH_BATCH_BYTES);
        if (batch.length === 0) break;
        const opIds = batch.map((b) => b.opId);
        try {
          const result = await hub.pushDocUpdates(doc.itemId, batch.map((b) => encodeBase64(b.bytes)), hubDocId(doc));
          await replica.ackDocUpdates(doc, opIds, result.lastSeq);
          status.docs.pushed += batch.length;
        } catch (error) {
          await replica.releaseDocUpdates(opIds);
          if (error instanceof HubApiError && (error.status === 400 || error.status === 413)) {
            // The Hub refuses a batch whole. Retry one update at a time to find the one it refuses; a single refused update is failed for good.
            if (batch.length > 1) { single = true; continue; }
            await replica.failDocUpdates(doc, opIds, error.reason ?? error.code);
            status.docs.pushFailed++;
            continue;
          }
          if (isItemRefusal(error)) {
            await replica.setDocError(doc, error.reason ?? error.code);
            status.docs.skipped++;
            break;
          }
          throw error;
        }
      }
    }
  }

  /** Rebases onto the Hub's merged state. A state over the 4 MiB ceiling is never decoded. */
  async function snapshotDoc(doc: DocRef, status: ReplicaSyncStatus): Promise<void> {
    const state = await hub.getDoc(doc.itemId, hubDocId(doc));
    if (state.bytes > DOC_STATE_CEILING_BYTES) throw new ReplicaError('doc-too-large', 'The document is larger than this device keeps (4 MiB).');
    await replica.applyDocSnapshot(doc, decodeBase64(state.state), state.seq);
    status.docs.snapshots++;
  }

  async function pullDocs({ status, guard, overTime }: RunEnv): Promise<void> {
    const plan = await replica.planDocPulls(limits.docPullItems);
    let budget = limits.docPullItems;
    const skipItem = async (doc: DocRef, error: unknown): Promise<boolean> => {
      if (isItemRefusal(error)) {
        await replica.setDocError(doc, error.reason ?? error.code);
        status.docs.skipped++;
        return true;
      }
      if (error instanceof ReplicaError && (error.code === 'doc-too-large' || error.code === 'stale-snapshot' || error.code === 'unknown-item' || error.code === 'not-a-note' || error.code === 'not-a-canvas')) {
        await replica.setDocError(doc, error.code);
        status.docs.skipped++;
        return true;
      }
      return false;
    };
    for (const doc of plan.snapshot) {
      guard();
      if (budget-- <= 0 || overTime()) { status.moreToDo = true; return; }
      try { await snapshotDoc(doc, status); } catch (error) { if (!(await skipItem(doc, error))) throw error; }
    }
    for (const { afterSeq: planned, ...doc } of plan.pull) {
      guard();
      if (budget-- <= 0 || overTime()) { status.moreToDo = true; return; }
      try {
        let afterSeq = planned;
        let rebased = false;
        for (let page = 0; page < limits.docPagesPerItem && !rebased; page++) {
          guard();
          const response = await hub.pullDocUpdates(doc.itemId, hubDocId(doc) === undefined ? { afterSeq, limit: 100 } : { afterSeq, limit: 100, docId: doc.docId });
          let oversize = false;
          const updates = [];
          for (const u of response.updates) {
            if (u.update.length > UPDATE_BASE64_MAX) { oversize = true; break; }
            updates.push({ seq: u.seq, bytes: decodeBase64(u.update) });
          }
          const result = oversize ? null : await replica.applyPulledUpdates(doc, updates, response.lastSeq);
          if (result !== null) status.docs.pulled += result.appended;
          // The Hub's log no longer covers this device (a gap, an oversize update, or no rows although the document moved): rebase onto its snapshot.
          if (result === null || result.gap || result.tooLarge || (updates.length === 0 && response.lastSeq > afterSeq)) { await snapshotDoc(doc, status); rebased = true; continue; }
          afterSeq = result.lastSeq;
          if (!response.hasMore) break;
          if (page === limits.docPagesPerItem - 1) status.moreToDo = true;
        }
      } catch (error) {
        if (!(await skipItem(doc, error))) throw error;
      }
    }
  }

  // ---- blobs ---------------------------------------------------------------------------------------------------------------------------------

  /**
   * Downloads one blob into its `.part` file in `Range` pieces (resuming what is already there), hashes it incrementally, and publishes it only when its size and SHA-256 match
   * the attachment record. Throws `SyncStop` with reason `blob-mismatch` for a record the Hub's bytes contradict; the caller discards the part.
   */
  async function downloadBlob(sha: string, size: number, guard: () => void, onBytes: (n: number) => void): Promise<void> {
    let offset = await files.partialSize(sha);
    if (offset > size) { await files.discardPartial(sha); offset = 0; }
    const hasher = sha256.create();
    for (let at = 0; at < offset; at += HASH_READ_BYTES) hasher.update(await files.readPartial(sha, at, Math.min(HASH_READ_BYTES, offset - at)));
    while (offset < size) {
      guard();
      const end = Math.min(size - 1, offset + limits.blobPieceBytes - 1);
      const piece = await hub.getBlob(sha, { start: offset, end });
      if (piece.size !== size || piece.start !== offset || piece.bytes.byteLength === 0 || offset + piece.bytes.byteLength > size) {
        throw new SyncStop('hub', 'The blob does not match its attachment record.', 'blob-mismatch');
      }
      await files.append(sha, offset, piece.bytes);
      hasher.update(piece.bytes);
      offset += piece.bytes.byteLength;
      onBytes(piece.bytes.byteLength);
    }
    if (hex(hasher.digest()) !== sha.toLowerCase()) throw new SyncStop('hub', 'The downloaded file did not match its checksum and was discarded.', 'blob-mismatch');
    try { await files.commit(sha, size); } catch (cause) { throw new SyncStop('hub', (cause as Error).message, 'blob-mismatch'); }
  }

  async function fetchBlobs({ status, guard, overTime }: RunEnv): Promise<void> {
    // A budget that was lowered (or growth in documents) is settled first: unpinned attachments go, least recently used first.
    status.blobs.evicted += (await replica.enforceBudget()).evict.length;
    const plan = await replica.planBlobFetches();
    status.blobs.skippedForBudget = plan.skippedForBudget;
    let count = 0;
    for (const entry of plan.fetch) {
      guard();
      if (count >= limits.blobsPerRun || status.blobs.bytes >= limits.blobBytesPerRun || overTime()) { status.moreToDo = true; return; }
      count++;
      try {
        await downloadBlob(entry.sha256, entry.size, guard, (n) => { status.blobs.bytes += n; });
        await replica.markBlobPresent(entry.sha256);
        status.blobs.fetched++;
      } catch (error) {
        if (isItemRefusal(error)) {
          await files.discardPartial(entry.sha256);
          await replica.markBlobFailed(entry.sha256, error.reason ?? error.code);
          status.blobs.failed++;
          continue;
        }
        if (error instanceof SyncStop && error.reason === 'blob-mismatch') {
          await files.discardPartial(entry.sha256);
          await replica.markBlobFailed(entry.sha256, error.message);
          status.blobs.failed++;
          continue;
        }
        throw error;
      }
    }
  }

  const syncOnce = (session: ReplicaSyncRun): Promise<ReplicaSyncStatus> => {
    if (running !== null) return running;
    running = run(session).finally(() => { running = null; });
    return running;
  };

  return {
    replica,
    isConsented,
    isCategoryOn,
    async sync(session) { await syncOnce(session); },
    syncOnce,
    lastStatus: () => last,
    isRunning: () => running !== null,
    async enable() {
      const result = await hub.enable();
      await replica.markEnabled();
      if (result.ownerKey !== undefined) await replica.setOwnerKey(result.ownerKey);
      return result;
    },
    preview: (budgetBytes) => hub.preview(budgetBytes),
    async confirm(budgetBytes) {
      const result = await hub.confirm(budgetBytes);
      await replica.markConfirmed(budgetBytes ?? result.budgetBytes);
      if (result.ownerKey !== undefined) await replica.setOwnerKey(result.ownerKey);
      return result;
    },
    async disable(disableOptions = {}) {
      const discard = disableOptions.discardPending === true;
      if (!discard && await replica.hasPendingChanges()) throw new ReplicaError('pending-changes', 'Some local changes have not reached the Hub yet; sync first or discard them.');
      await hub.disable();
      await replica.reset({ discardPending: discard });
      last = null;
    },
    async fetchAttachment(attachmentId, session) {
      if (running !== null) await running.catch(() => undefined);
      const attachment = await replica.getAttachment(attachmentId);
      if (attachment === null) throw new BlobUnavailableError('not-synced', 'This attachment has not reached this device yet.');
      const { sha256: sha, size } = attachment;
      const usage = await replica.usage();
      const offset = Math.min(await files.partialSize(sha), size);
      if (usage.usedBytes + (size - offset) > usage.budgetBytes) {
        throw new BlobUnavailableError('over-budget', 'This file does not fit the storage budget. Raise the budget or free space, then open it again.');
      }
      try {
        await downloadBlob(sha, size, () => session?.assertActive(), () => undefined);
      } catch (error) {
        if (isItemRefusal(error)) {
          await files.discardPartial(sha);
          throw new BlobUnavailableError('not-on-hub', 'The Hub no longer has this file.');
        }
        if (error instanceof SyncStop && error.reason === 'blob-mismatch') {
          await files.discardPartial(sha);
          throw new BlobUnavailableError('mismatch', error.message);
        }
        throw error;
      }
      await replica.markBlobPresent(sha);
      return (await replica.getAttachment(attachmentId)) ?? attachment;
    },
  };
}
