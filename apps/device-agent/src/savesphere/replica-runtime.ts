import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type {
  AgentHubStatus, AgentSyncStatus, SaveSphereNotifyStatus, SaveSphereAgentMethod, SaveSphereAgentMethodMap, SaveSphereLocalChange, SaveSphereLocalPhase, SaveSphereLocalRun, SaveSphereLocalStatus,
} from '@dude-devtools/contracts';
import { SAVESPHERE_ATTACHMENT_SLICE_DEFAULT_BYTES, SAVESPHERE_ATTACHMENT_SLICE_MAX_BYTES, SAVESPHERE_CHANGE_ITEMS_MAX, SAVESPHERE_DOC_READ_MAX_BYTES, SAVESPHERE_METHODS } from '@dude-devtools/contracts';
import type { SaveState } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { HubApiError, HubProtocolError } from '@dude-devtools/api-client';
import { HubManagerError } from '../hub/errors.js';
import type { HubConnectionManager } from '../hub/hub-client.js';
import type { SyncRuntime } from '../sync/sync-runtime.js';
import { BlobUnavailableError, fetchAttachmentBlob } from './replica-blob-fetch.js';
import { createFsBlobStore } from './blob-store.js';
import { createSaveSphereReplica } from './replica.js';
import type { SaveSphereReplica } from './replica.js';
import { REPLICA_DB_FILE, openReplicaDatabase } from './replica-db.js';
import { createManagerHubPort } from './replica-hub-port.js';
import { SyncStop, classifySyncError, createReplicaSyncDriver } from './replica-sync.js';
import type { ReplicaSyncDriver, ReplicaSyncStatus, SaveSphereHubPort, SyncBackoff, SyncLimits } from './replica-sync.js';
import { ReplicaError } from './replica-types.js';
import { rememberSettings } from './replica-study-settings.js';
import type { RememberedSettings } from './replica-study-settings.js';
import type { ReplicaChange } from './replica-types.js';

/**
 * The Agent's SaveSphere replica lifecycle (32-SS2, Milestone 878, PD-169, PD-171, PD-174). It owns WHEN the replica exists and syncs; the replica service and the
 * sync driver (`replica.ts`, `replica-sync.ts`, Milestone 877) own WHAT happens. Rules:
 *
 * - **Consent first.** `savesphere-replica.db` is opened only while the `savesphere` sync category is on, and created only by `enable`. A category that is off
 *   keeps the files on disk untouched (and closed) and the owner decides about them: `savesphere.wipe` deletes the local copy (database, documents, attachments).
 * - **One cadence.** A sync run (`driver.syncOnce`, single flight) starts on the same triggers as 31D sync: the Hub coming online, the Hub's "changes available"
 *   nudge, the poll timer, a debounced local edit, `savesphere.syncNow` and the category flipping on. It never runs while offline or while device sync is blocked
 *   (not enrolled, standalone, revoked, paused, reconcile, first sync pending, an old Hub), and it honors the driver's retry hint instead of looping.
 * - **Honest status.** `status()` says which of those is the reason nothing is moving; save states come from rows (PD-164), never from a flag in memory.
 * - **Authority loss wipes.** Unenrolling, resetting the device and "continue standalone" wipe the replica (`wipeAfterAuthorityLoss`): a copy of a library this device
 *   is no longer entitled to is not kept. Turning the owner session off is NOT one of them: the replica uses the device credential, and wiping unsent edits on a
 *   sign-out would lose work.
 *
 * Update bytes are opaque (no Yjs here); change events carry ids only.
 */

export const REPLICA_BLOBS_DIR = 'savesphere-blobs';
export const REPLICA_BACKUPS_DIR = 'backups-replica';

export type ReplicaManagerPort = Pick<HubConnectionManager, 'status' | 'onChange' | 'deviceCall' | 'onChangesAvailable'>;
export type ReplicaSyncPort = Pick<SyncRuntime, 'status' | 'onStatus' | 'setCategories' | 'syncNow'>;

export interface ReplicaRuntimeIntervals {
  /** Wait after a local edit before pushing, so a burst is one push. */
  debounceMs: number;
  /** Safety-net poll when no nudge arrived. */
  pollMs: number;
  /** Coalescing window of the change and status events. */
  changeMs: number;
}
export const DEFAULT_REPLICA_INTERVALS: ReplicaRuntimeIntervals = { debounceMs: 1_000, pollMs: 5 * 60_000, changeMs: 100 };

export interface ReplicaRuntimeDeps {
  /** The device data directory (the store directory): the replica database, `backups-replica` and `savesphere-blobs` live directly in it. */
  dir: string;
  manager: ReplicaManagerPort;
  sync: ReplicaSyncPort;
  now?: () => Date;
  newId?: () => string;
  intervals?: Partial<ReplicaRuntimeIntervals>;
  /** Test seam: a Hub port other than the one built from the manager. */
  hub?: SaveSphereHubPort;
  limits?: Partial<SyncLimits>;
  backoff?: Partial<SyncBackoff>;
  /** `savesphere.notify.status` (32-SS5, Milestone 1040): the reminder sweeper's counters; answered here only because every `savesphere.*` method is served by this runtime. */
  notifyStatus?: () => SaveSphereNotifyStatus;
}

export class SaveSphereRuntimeError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export interface ReplicaRuntime {
  start(): void;
  stop(): void;
  status(): SaveSphereLocalStatus;
  onStatus(listener: (status: SaveSphereLocalStatus) => void): () => void;
  onChange(listener: (change: SaveSphereLocalChange) => void): () => void;
  /** Serves one `savesphere.*` RPC: parses with the shared strict grammar, then runs it. Errors are `SaveSphereRuntimeError`. */
  call<M extends SaveSphereAgentMethod>(method: M, params: unknown): Promise<SaveSphereAgentMethodMap[M]['result']>;
  /** Unenroll, device reset and "continue standalone": deletes the local copy at once, with no questions and no Hub call. Never throws; a failure shows in `status().message`. */
  wipeAfterAuthorityLoss(): Promise<void>;
  /** Emits the coalesced change and status events now (specs; production uses the `changeMs` window). */
  flush(): void;
  /** Runs a READ-ONLY function over the open replica's database (the reminder sweeper, Milestone 1040); null while SaveSphere is off, not enabled or not open on this device. Never opens or creates the file. */
  read<T>(fn: (db: Db) => T): T | null;
  /** Keeps the reminder settings or card limits the owner just read or saved over the owner bridge (Milestone 1102); nothing when no copy is open. Never throws. */
  rememberSettings(kind: RememberedSettings, value: unknown): void;
}

const SYNC_BLOCKS: ReadonlySet<string> = new Set(['standalone', 'revoked', 'needs-reconcile', 'hub-outdated', 'paused', 'needs-first-sync']);
const HUB_BLOCKS: ReadonlySet<string> = new Set(['incompatible', 'untrusted-tls', 'authority-changed']);
const BLOCK_MESSAGES: Record<string, string> = {
  standalone: 'This device is not connected to a Hub.',
  revoked: 'This device was removed from the Hub.',
  'needs-reconcile': 'The Hub changed. Reconnect this device to continue syncing.',
  'hub-outdated': 'The Hub is too old for SaveSphere. Update the Hub.',
  paused: 'Sync is paused on this device.',
  'needs-first-sync': 'Finish the first sync of this device before SaveSphere can sync.',
  incompatible: 'This build and the Hub cannot talk to each other.',
  'untrusted-tls': 'The Hub certificate is not trusted.',
  'authority-changed': 'The Hub changed. Reconnect this device to continue syncing.',
  consent: 'The Hub has not recorded this device\'s consent to SaveSphere yet.',
  'replica-outdated': 'Update DUDE on this device to keep SaveSphere in sync. Everything here still works, and unsent changes are kept.',
};

const CONSENT_KINDS = new Set(['consent']);
const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
const fromBase64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'));

const taskState = (t: { id: string; status: 'todo' | 'doing' | 'done' | 'cancelled'; due: string | null; completedAt: string | null }) => ({ itemId: t.id, status: t.status, due: t.due, completedAt: t.completedAt });
const cardState = (c: { item_id: string; ordinal: number; kind: 'basic' | 'reversed' | 'cloze'; due: string; stability: number; difficulty: number; elapsed_days: number; scheduled_days: number; learning_step: number; reps: number; lapses: number; state: 'new' | 'learning' | 'review' | 'relearning'; last_review: string | null }) => ({
  itemId: c.item_id, ordinal: c.ordinal, kind: c.kind, due: c.due, stability: c.stability, difficulty: c.difficulty, elapsedDays: c.elapsed_days, scheduledDays: c.scheduled_days, learningStep: c.learning_step,
  reps: c.reps, lapses: c.lapses, state: c.state, lastReview: c.last_review,
});

/** The sync driver's failure as an RPC error code the renderer can act on. */
function codeOf(error: unknown): { code: string; message: string } {
  if (error instanceof SaveSphereRuntimeError) return { code: error.code, message: error.message };
  if (error instanceof BlobUnavailableError) return { code: 'blob-unavailable', message: error.message };
  if (error instanceof ReplicaError) return { code: error.code === 'unknown-item' ? 'not-found' : error.code, message: error.message };
  if (!(error instanceof SyncStop || error instanceof HubApiError || error instanceof HubProtocolError || error instanceof HubManagerError)) {
    // A local failure (the database, the disk): the message of an arbitrary error is not shown.
    return { code: 'internal', message: 'The SaveSphere replica could not complete the request.' };
  }
  const stop = classifySyncError(error);
  switch (stop.kind) {
    case 'consent': return { code: 'consent-required', message: stop.reason === 'replica-not-enabled' ? 'Enable the replica first.' : stop.reason === 'replica-not-confirmed' ? 'Confirm the replica first.' : BLOCK_MESSAGES.consent };
    case 'auth': return { code: 'hub-unauthorized', message: 'The Hub did not accept this device.' };
    case 'rate-limited': return { code: 'hub-rate-limited', message: 'The Hub is busy. Try again in a moment.' };
    case 'unavailable': return { code: 'hub-unreachable', message: 'The Hub could not be reached.' };
    case 'protocol': return { code: 'hub-protocol', message: 'The Hub answered with an unexpected response.' };
    case 'outdated': return { code: 'replica-outdated', message: BLOCK_MESSAGES['replica-outdated']! };
    case 'hub': return { code: `hub-${stop.reason ?? 'error'}`.slice(0, 64), message: stop.message.slice(0, 200) };
    default: return { code: stop.reason ?? 'internal', message: stop.message.slice(0, 200) };
  }
}

const refuse = (code: string, message: string): SaveSphereRuntimeError => new SaveSphereRuntimeError(code, message);

export function createReplicaRuntime(deps: ReplicaRuntimeDeps): ReplicaRuntime {
  const { manager, sync } = deps;
  const intervals: ReplicaRuntimeIntervals = { ...DEFAULT_REPLICA_INTERVALS, ...deps.intervals };
  const now = deps.now ?? ((): Date => new Date());
  const hub: SaveSphereHubPort = deps.hub ?? createManagerHubPort(manager);
  const dbFile = path.join(deps.dir, REPLICA_DB_FILE);
  const blobsDir = path.join(deps.dir, REPLICA_BLOBS_DIR);
  const backupsDir = path.join(deps.dir, REPLICA_BACKUPS_DIR);

  let started = false;
  let replica: SaveSphereReplica | null = null;
  let driver: ReplicaSyncDriver | null = null;
  let unsubscribeReplica: (() => void) | null = null;
  let openProblem: { status: 'incompatible' | 'corrupt'; message: string } | null = null;
  let wipeProblem: string | null = null;
  let lastRun: ReplicaSyncStatus | null = null;
  let running: Promise<void> | null = null;
  let rerun = false;
  let backoffUntil = 0;
  let timer: NodeJS.Timeout | null = null;
  let pollTimer: NodeJS.Timeout | null = null;
  let changeTimer: NodeJS.Timeout | null = null;
  let unsubscribers: Array<() => void> = [];
  let lastHubState: AgentHubStatus['state'] | null = null;
  let lastCategory = false;
  let lastEmitted = '';
  /** Above zero while a local API write is executing, which is how a change event learns whether the renderer made it or the Hub did. */
  let localDepth = 0;
  const statusListeners = new Set<(status: SaveSphereLocalStatus) => void>();
  const changeListeners = new Set<(change: SaveSphereLocalChange) => void>();
  const blobFetches = new Map<string, Promise<void>>();
  type Bucket = { items: Set<string>; truncated: boolean; docs: Set<string>; state: boolean; outbox: boolean; blobs: boolean };
  const bucket = (): Bucket => ({ items: new Set(), truncated: false, docs: new Set(), state: false, outbox: false, blobs: false });
  const buckets: Record<'local' | 'sync', Bucket> = { local: bucket(), sync: bucket() };

  const local = <T>(fn: () => T): T => {
    localDepth += 1;
    try { return fn(); } finally { localDepth -= 1; }
  };

  /** The thread a comment write touched, as the owner now sees it (null once its last comment is gone). */
  const threadOf = (itemId: string, threadId: string | undefined) => need().listCommentThreads(itemId).find((t) => t.id === threadId) ?? null;
  const threadIdOfComment = (itemId: string, commentId: string): string | undefined => need().listCommentThreads(itemId).find((t) => t.comments.some((c) => c.id === commentId))?.id;

  const collectionOf = (id: string) => {
    const row = need().listCollections({ includeTrashed: true }).find((c) => c.id === id);
    if (row === undefined) throw refuse('not-found', 'That collection is not on this device.');
    return row;
  };
  const linkSource = (linkId: string): string => {
    const row = need().db.prepare('SELECT from_item_id AS f FROM links WHERE link_id = ?').get(linkId) as { f: string } | undefined;
    if (row === undefined) throw refuse('not-found', 'That link is not on this device.');
    return row.f;
  };
  const linkOf = (fromItemId: string, linkId: string) => {
    const row = need().listLinks(fromItemId).find((l) => l.linkId === linkId);
    if (row === undefined) throw refuse('not-found', 'That link is not on this device.');
    return row;
  };

  // --- Files ------------------------------------------------------------------------------------------------------------

  const fileExists = (): boolean => existsSync(dbFile);

  function directoryBytes(dir: string, budget = { entries: 200_000 }): number {
    let total = 0;
    let names: import('node:fs').Dirent[];
    try { names = readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
    for (const entry of names) {
      if (budget.entries-- <= 0) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += directoryBytes(full, budget);
      else { try { total += statSync(full).size; } catch { /* vanished */ } }
    }
    return total;
  }

  let copyBytes: { at: number; value: number } | null = null;
  /** Bytes of a closed local copy; walking a large attachment folder is not free, so the answer is kept for 30 s (a wipe or an open drops it). */
  function localCopyBytes(): number {
    if (copyBytes !== null && Date.now() - copyBytes.at < 30_000) return copyBytes.value;
    let total = directoryBytes(blobsDir);
    for (const suffix of ['', '-wal', '-shm']) { try { total += statSync(dbFile + suffix).size; } catch { /* absent */ } }
    copyBytes = { at: Date.now(), value: total };
    return total;
  }

  // --- Open and close -----------------------------------------------------------------------------------------------------

  const categoryOn = (): boolean => sync.status().categories.savesphere === true;

  function onReplicaChange(change: ReplicaChange): void {
    const b = buckets[localDepth > 0 ? 'local' : 'sync'];
    if (change.kind === 'items') {
      if (change.itemIds.length === 0) b.truncated = true;
      for (const id of change.itemIds) b.items.add(id);
    } else if (change.kind === 'doc') b.docs.add(change.itemId);
    else if (change.kind === 'state') b.state = true;
    else if (change.kind === 'outbox') b.outbox = true;
    else b.blobs = true;
    scheduleFlush();
    // A local edit goes up soon after it is made; Hub-made changes never trigger a push.
    if (localDepth > 0 && (change.kind === 'outbox' || change.kind === 'doc')) trigger(intervals.debounceMs);
  }

  /** Opens the replica when the category is on and (the file exists or `create`). Returns the open replica or null; a file that cannot be opened is remembered, never deleted. */
  function open(create: boolean): SaveSphereReplica | null {
    if (replica !== null) return replica;
    if (!categoryOn()) return null;
    if (!create && !fileExists()) return null;
    const result = openReplicaDatabase(deps.dir, { now });
    if (result.status !== 'ready') {
      openProblem = { status: result.status, message: result.message };
      return null;
    }
    openProblem = null;
    copyBytes = null;
    replica = createSaveSphereReplica({ db: result.db, blobs: createFsBlobStore(blobsDir), now, newId: deps.newId });
    driver = createReplicaSyncDriver({ replica, hub, now, limits: deps.limits, backoff: deps.backoff });
    unsubscribeReplica = replica.onChange(onReplicaChange);
    return replica;
  }

  function close(): void {
    unsubscribeReplica?.();
    unsubscribeReplica = null;
    replica?.close();
    replica = null;
    driver = null;
  }

  const unavailable = (): SaveSphereRuntimeError => (openProblem !== null
    ? refuse('replica-unavailable', openProblem.message)
    : refuse('not-enabled', 'SaveSphere is not enabled on this device.'));

  /** The open replica for a read or a local edit; refuses with the reason when there is none. */
  function need(): SaveSphereReplica {
    if (!categoryOn()) throw refuse('category-off', 'The SaveSphere sync category is off on this device.');
    const r = open(false);
    if (r === null) throw unavailable();
    if (!r.state().enabled) throw refuse('not-enabled', 'SaveSphere is not enabled on this device.');
    return r;
  }

  // --- Eligibility, status ----------------------------------------------------------------------------------------------------

  /** Why sync cannot run right now (a device-sync phase or a Hub state), or null. Offline is not a block: it is reported on its own. */
  function blockedBy(syncStatus: AgentSyncStatus, hubStatus: AgentHubStatus): string | null {
    if (SYNC_BLOCKS.has(syncStatus.phase)) return syncStatus.phase;
    if (HUB_BLOCKS.has(hubStatus.state)) return hubStatus.state;
    return null;
  }

  function eligible(): boolean {
    if (!started || replica === null || driver === null || !categoryOn()) return false;
    const st = replica.state();
    if (!st.enabled || !st.confirmed) return false;
    return blockedBy(sync.status(), manager.status()) === null && manager.status().state === 'online';
  }

  function summarize(run: ReplicaSyncStatus): SaveSphereLocalRun {
    return {
      startedAt: run.startedAt, finishedAt: run.finishedAt, outcome: run.outcome, stoppedIn: run.stoppedIn,
      error: run.error === null ? null : { phase: run.error.phase, kind: run.error.kind, ...(run.error.reason === undefined ? {} : { reason: run.error.reason }), message: run.error.message },
      retryAfterMs: run.retryAfterMs, moreToDo: run.moreToDo, feedEntries: run.feed.entries, opsSent: run.ops.sent, docsPushed: run.docs.pushed, docsPulled: run.docs.pulled, blobsFetched: run.blobs.fetched,
    };
  }

  function status(): SaveSphereLocalStatus {
    const syncStatus = sync.status();
    const hubStatus = manager.status();
    const categoryEnabled = syncStatus.categories.savesphere === true;
    const exists = fileExists();
    const base = {
      categoryEnabled, localCopy: { exists, bytes: replica === null ? (exists ? localCopyBytes() : 0) : replica.usage().usedBytes },
      lastRun: lastRun === null ? null : summarize(lastRun),
    };
    const closedSave = { state: 'saved-to-hub' as SaveState, outstanding: 0, failed: 0, conflicts: 0 };
    const closedStatus = (phase: SaveSphereLocalPhase, message: string | null): SaveSphereLocalStatus => ({
      phase, enabled: false, confirmed: false, confirmedAt: null, budgetBytes: null, blockedBy: null, message: wipeProblem ?? message, usage: null, counts: null, save: closedSave, outbox: null,
      lastSyncedAt: null, feedSeq: 0, headSeq: 0, ...base,
    });
    if (openProblem !== null) return closedStatus('unavailable', openProblem.message);
    if (!categoryEnabled) {
      return closedStatus('category-off', exists ? 'SaveSphere sync is off. The copy on this device is kept; delete it to free the space.' : null);
    }
    if (replica === null) return closedStatus('not-enabled', null);
    const st = replica.state();
    const usage = replica.usage();
    const common = {
      enabled: st.enabled, confirmed: st.confirmed, confirmedAt: st.confirmedAt, budgetBytes: st.budgetBytes, usage, counts: replica.counts(), save: replica.saveSummary(),
      outbox: replica.outbox(), lastSyncedAt: st.lastSyncedAt, feedSeq: st.feedSeq, headSeq: st.headSeq, ...base,
    };
    const result = (phase: SaveSphereLocalPhase, blocked: string | null, message: string | null): SaveSphereLocalStatus => ({ phase, blockedBy: blocked, message: wipeProblem ?? message, ...common });
    if (!st.enabled) return result('not-enabled', null, null);
    if (!st.confirmed) return result('needs-confirm', null, 'Confirm the storage budget to start downloading.');
    if (running !== null) return result('syncing', null, null);
    const blocked = blockedBy(syncStatus, hubStatus);
    if (blocked !== null) return result('blocked', blocked, BLOCK_MESSAGES[blocked] ?? null);
    if (hubStatus.state !== 'online') return result('offline', null, 'The Hub is not reachable. Everything on this device still works; changes upload when it is back.');
    const error = lastRun?.error ?? null;
    if (lastRun?.outcome === 'blocked' && error?.kind === 'outdated') return result('blocked', 'replica-outdated', BLOCK_MESSAGES['replica-outdated']!);
    if (lastRun?.outcome === 'blocked' && error !== null) {
      const kind = CONSENT_KINDS.has(error.kind) ? 'consent' : null;
      return result('blocked', kind, kind === null ? error.message : BLOCK_MESSAGES.consent);
    }
    if (lastRun?.outcome === 'failed' && error !== null) return result('error', null, error.message);
    return result('idle', null, null);
  }

  function emitStatus(): void {
    if (!started) return;
    const next = status();
    const key = JSON.stringify(next);
    if (key === lastEmitted) return;
    lastEmitted = key;
    for (const listener of [...statusListeners]) { try { listener(next); } catch { /* a listener must not break the replica */ } }
  }

  function flush(): void {
    if (changeTimer !== null) { clearTimeout(changeTimer); changeTimer = null; }
    for (const source of ['local', 'sync'] as const) {
      const b = buckets[source];
      buckets[source] = bucket();
      if (b.items.size === 0 && !b.truncated && b.docs.size === 0 && !b.state && !b.outbox && !b.blobs) continue;
      const items = [...b.items];
      const docs = [...b.docs];
      const change: SaveSphereLocalChange = {
        source, items: items.slice(0, SAVESPHERE_CHANGE_ITEMS_MAX), itemsTruncated: b.truncated || items.length > SAVESPHERE_CHANGE_ITEMS_MAX,
        docs: docs.slice(0, SAVESPHERE_CHANGE_ITEMS_MAX), state: b.state || docs.length > SAVESPHERE_CHANGE_ITEMS_MAX, outbox: b.outbox, blobs: b.blobs,
      };
      for (const listener of [...changeListeners]) { try { listener(change); } catch { /* a listener must not break the replica */ } }
    }
    emitStatus();
  }

  function scheduleFlush(): void {
    if (changeTimer !== null) return;
    changeTimer = setTimeout(flush, intervals.changeMs);
    changeTimer.unref();
  }

  // --- Running ---------------------------------------------------------------------------------------------------------------------

  function schedule(delayMs: number): void {
    if (!started) return;
    const due = Date.now() + delayMs;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void run(); }, Math.max(0, due - Date.now()));
    timer.unref();
  }

  /** Requests a run. Unless `force`, a pending retry back-off is respected. */
  function trigger(delayMs: number, force = false): void {
    if (!started || !eligible()) return;
    if (running !== null) { rerun = true; return; }
    if (!force && Date.now() < backoffUntil) return;
    if (force) backoffUntil = 0;
    schedule(delayMs);
  }

  const MAX_BACK_TO_BACK = 50;

  function run(): Promise<void> {
    if (running !== null) { rerun = true; return running; }
    running = (async (): Promise<void> => {
      let rounds = 0;
      do {
        rerun = false;
        const active = driver;
        if (active === null || !eligible()) break;
        emitStatus();
        let result: ReplicaSyncStatus;
        try { result = await active.syncOnce(); } catch (error) {
          const { code, message } = codeOf(error);
          const at = now().toISOString();
          result = {
            startedAt: at, finishedAt: at, outcome: 'failed', stoppedIn: null, feed: { pages: 0, entries: 0, tombstones: 0, refusedVault: 0, cursor: 0, headSeq: 0 },
            ops: { sent: 0, applied: 0, duplicates: 0, conflicts: 0, rejected: 0, unanswered: 0 }, docs: { pushed: 0, pushFailed: 0, pulled: 0, snapshots: 0, skipped: 0 },
            blobs: { fetched: 0, bytes: 0, failed: 0, skippedForBudget: 0, evicted: 0 }, usage: replica?.usage() ?? { databaseBytes: 0, blobBytes: 0, usedBytes: 0, budgetBytes: 0, overBudget: false },
            error: { phase: 'feed', kind: 'local', reason: code, message }, retryAfterMs: 30_000, moreToDo: false,
          };
        }
        lastRun = result;
        if (result.outcome === 'failed' && result.retryAfterMs !== null) {
          backoffUntil = Date.now() + result.retryAfterMs;
          rerun = false;
          schedule(result.retryAfterMs);
          break;
        }
        if (result.outcome !== 'partial' && !result.moreToDo) backoffUntil = 0;
        // A limit was hit (`moreToDo`): go again at once, but only while runs still make progress, so a run that cannot advance never spins.
        const progress = result.feed.entries + result.ops.sent + result.docs.pushed + result.docs.pulled + result.docs.snapshots + result.blobs.fetched + result.blobs.evicted;
        if (result.moreToDo && result.outcome !== 'blocked' && progress > 0) rerun = true;
        rounds += 1;
      } while (rerun && rounds < MAX_BACK_TO_BACK);
    })().finally(() => {
      running = null;
      flush();
    });
    return running;
  }

  // --- Reactions ---------------------------------------------------------------------------------------------------------------

  function onSyncStatus(): void {
    const on = categoryOn();
    if (on !== lastCategory) {
      lastCategory = on;
      if (!on) close();
      else if (fileExists()) { open(false); trigger(0, true); }
      emitStatus();
      return;
    }
    // A device-sync cycle just ended: a refusal for missing consent may be over (the report that tells the Hub went out with the cycle).
    if (lastRun?.outcome === 'blocked' && lastRun.error !== null && CONSENT_KINDS.has(lastRun.error.kind) && sync.status().phase === 'idle') trigger(0, true);
    else trigger(0);
    emitStatus();
  }

  function onHubChange(hubStatus: AgentHubStatus): void {
    const cameOnline = hubStatus.state === 'online' && lastHubState !== 'online';
    lastHubState = hubStatus.state;
    if (cameOnline) { backoffUntil = 0; trigger(0, true); }
    emitStatus();
  }

  // --- Wipe ----------------------------------------------------------------------------------------------------------------------

  function removeFiles(): void {
    const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(dbFile + suffix, options);
    rmSync(blobsDir, options);
    rmSync(backupsDir, options);
  }

  async function wipe(options: { discardPending: boolean; force: boolean }): Promise<void> {
    if (!options.force) {
      // Look at the unsent work first (opening a closed copy read-only is the only way to count it); never open anything that does not exist.
      const probe = replica ?? (fileExists() ? ((): SaveSphereReplica | null => {
        const r = openReplicaDatabase(deps.dir, { now });
        return r.status === 'ready' ? createSaveSphereReplica({ db: r.db, blobs: createFsBlobStore(blobsDir), now }) : null;
      })() : null);
      try {
        if (probe !== null && !options.discardPending && probe.hasPendingChanges()) throw refuse('pending-changes', 'Some changes have not reached the Hub yet. Sync first, or delete them as well.');
      } finally { if (probe !== null && probe !== replica) probe.close(); }
    }
    if (running !== null) await running.catch(() => undefined);
    // Tell the Hub the replica is gone while we still can (best effort: it re-reads consent per request, so an unreachable Hub is harmless).
    if (!options.force && manager.status().state === 'online') { try { await hub.disable(); } catch { /* the Hub is told on the next enable */ } }
    close();
    lastRun = null;
    backoffUntil = 0;
    openProblem = null;
    copyBytes = null;
    try {
      removeFiles();
      wipeProblem = null;
    } catch {
      wipeProblem = 'The local SaveSphere copy could not be fully deleted. Close other programs that use it and try again.';
      throw refuse('wipe-failed', wipeProblem);
    } finally {
      buckets.local.truncated = true;
      buckets.local.state = true;
      flush();
    }
  }

  // --- The RPC handlers --------------------------------------------------------------------------------------------------------

  type Handlers = { [M in SaveSphereAgentMethod]: (params: SaveSphereAgentMethodMap[M]['params']) => SaveSphereAgentMethodMap[M]['result'] | Promise<SaveSphereAgentMethodMap[M]['result']> };

  const slice = (bytes: Uint8Array): string => toBase64(bytes);

  async function readAttachment(params: SaveSphereAgentMethodMap['savesphere.attachments.read']['params']): Promise<SaveSphereAgentMethodMap['savesphere.attachments.read']['result']> {
    const r = need();
    const attachment = r.getAttachment(params.attachmentId);
    if (attachment === null) throw refuse('not-found', 'That attachment is not on this device.');
    const { size } = attachment;
    const start = params.start ?? 0;
    if (size === 0) return { base64: '', start: 0, end: -1, size: 0, name: attachment.name, mediaType: attachment.mediaType, fetchedFromHub: false };
    if (start >= size) throw refuse('invalid', 'start is beyond the end of the file.');
    const length = Math.min(params.length ?? SAVESPHERE_ATTACHMENT_SLICE_DEFAULT_BYTES, SAVESPHERE_ATTACHMENT_SLICE_MAX_BYTES, size - start);
    const end = start + length - 1;
    let bytes = r.readBlob(attachment.sha256, start, end);
    let fetchedFromHub = false;
    if (bytes === null) {
      if (!eligible()) throw refuse('blob-unavailable', 'This file is not stored on this device and the Hub cannot be reached for it right now.');
      // A running sync may be writing the same download; wait for it, then look again.
      if (running !== null) await running.catch(() => undefined);
      bytes = r.readBlob(attachment.sha256, start, end);
      if (bytes === null) {
        const pending = blobFetches.get(attachment.sha256) ?? (() => {
          const p = fetchAttachmentBlob(r, hub, attachment).finally(() => { blobFetches.delete(attachment.sha256); });
          blobFetches.set(attachment.sha256, p);
          return p;
        })();
        await pending;
        fetchedFromHub = true;
        bytes = r.readBlob(attachment.sha256, start, end);
      }
      if (bytes === null) throw refuse('blob-unavailable', 'The file could not be read after it was downloaded.');
    }
    return { base64: slice(bytes), start, end, size, name: attachment.name, mediaType: attachment.mediaType, fetchedFromHub };
  }

  const handlers: Handlers = {
    'savesphere.status': () => status(),
    'savesphere.enable': async (p) => {
      if (!categoryOn()) throw refuse('category-off', 'Turn on the SaveSphere sync category first.');
      const r = open(true);
      if (r === null || driver === null) throw unavailable();
      // The Hub learns this device's consent from its last sync state report; make sure the one that carries the new category has gone out.
      try { await sync.syncNow(); } catch { /* the Hub call below says whether consent arrived */ }
      try {
        await driver.enable();
        const preview = await driver.preview(p.budgetBytes);
        return { status: status(), preview };
      } catch (error) {
        const { code, message } = codeOf(error);
        throw refuse(code, code === 'consent-required' ? `${message} If the first sync of this device is not finished, finish it and try again.` : message);
      }
    },
    'savesphere.confirm': async (p) => {
      const r = need();
      if (driver === null) throw unavailable();
      if (!r.state().enabled) throw refuse('not-enabled', 'Enable SaveSphere first.');
      try { await driver.confirm(p.budgetBytes); } catch (error) { const { code, message } = codeOf(error); throw refuse(code, message); }
      trigger(0, true);
      emitStatus();
      return status();
    },
    'savesphere.disable': async () => {
      if (replica === null && categoryOn() && fileExists()) open(false);
      if (replica !== null && replica.state().enabled && manager.status().state === 'online') { try { await hub.disable(); } catch { /* consent is re-read by the Hub per request; the next enable tells it */ } }
      replica?.markDisabled();
      // Turning the category off closes the replica (see `onSyncStatus`) and stops every trigger; the files stay.
      sync.setCategories({ savesphere: false });
      lastRun = null;
      flush();
      return status();
    },
    'savesphere.wipe': async (p) => { await wipe({ discardPending: p.discardPending === true, force: false }); return status(); },
    'savesphere.budget.get': () => {
      const r = open(false);
      return r === null ? { budgetBytes: null, usage: null } : { budgetBytes: r.state().budgetBytes, usage: r.usage() };
    },
    'savesphere.budget.set': async (p) => {
      const r = need();
      try { r.setBudget(p.budgetBytes); } catch (error) { const { code, message } = codeOf(error); throw refuse(code, message); }
      if (hub.setBudget !== undefined && r.state().confirmed && manager.status().state === 'online') { try { await hub.setBudget(p.budgetBytes); } catch { /* the Hub's value is advisory */ } }
      // Shrinking the budget evicts unpinned attachments now rather than at the next run.
      if (running === null) r.enforceBudget();
      flush();
      return status();
    },
    'savesphere.syncNow': async () => {
      need();
      if (replica!.state().confirmed && eligible()) { backoffUntil = 0; await run(); }
      return status();
    },
    'savesphere.items.list': (p) => need().listItems(p.filter),
    'savesphere.items.get': (p) => {
      const item = need().getItem(p.itemId);
      return item?.type === 'bookmark' ? { ...item, url: need().getBookmark(item.id)?.url ?? null } : item;
    },
    'savesphere.items.search': (p) => need().search(p.q, p.options),
    'savesphere.items.needsReview': (p) => need().needsReview(p.limit),
    'savesphere.tags.list': () => need().listTags(),
    'savesphere.collections.list': (p) => need().listCollections({ includeTrashed: p.includeTrashed }),
    'savesphere.collections.members': (p) => need().collectionMembers(p.collectionId, { cursor: p.cursor, pageSize: p.pageSize }),
    'savesphere.collections.counts': () => need().collectionCounts(),
    'savesphere.views.list': (p) => need().listViews({ includeDeleted: p.includeDeleted }),
    'savesphere.savedSearches.list': (p) => need().listSavedSearches({ includeDeleted: p.includeDeleted }),
    'savesphere.views.evaluate': (p) => need().evaluateView(p.viewId, { cursor: p.cursor, pageSize: p.pageSize, searchMode: p.searchMode }),
    'savesphere.savedSearches.evaluate': (p) => need().evaluateSavedSearch(p.savedSearchId, { cursor: p.cursor, pageSize: p.pageSize, searchMode: p.searchMode }),
    'savesphere.query.evaluate': (p) => need().evaluateQuery(p.query, { searchMode: p.searchMode }),
    'savesphere.links.list': (p) => need().listLinks(p.itemId),
    'savesphere.graph.local': (p) => need().localGraph(p.itemId, p.depth),
    'savesphere.graph.global': (p) => need().globalGraph(p),
    'savesphere.backlinks.list': (p) => need().backlinks(p.itemId, { includeTrashed: p.includeTrashed }),
    'savesphere.attachments.list': (p) => need().listAttachments(p.itemId),
    'savesphere.items.create': (p) => local(() => need().createItem({ type: 'note', ...p })),
    'savesphere.items.edit': (p) => local(() => need().editItem(p.itemId, p.patch)),
    'savesphere.items.trash': (p) => local(() => need().trashItem(p.itemId)),
    'savesphere.items.restore': (p) => local(() => need().restoreItem(p.itemId)),
    'savesphere.annotations.ensure': async (p) => {
      const r = need();
      const attachment = r.listAttachments(p.itemId).find((a) => a.id === p.attachmentId && a.trashedAt === null && a.mediaType.toLowerCase().startsWith('application/pdf'));
      if (attachment === undefined) throw refuse('not-found', 'This item has no such PDF.');
      const docId = `pdf-annotations:${attachment.id}:${attachment.sha256}`;
      const answer = { itemId: p.itemId, attachmentId: attachment.id, docId, sourceSha256: attachment.sha256 };
      // A layer this device already holds works offline.
      if (r.materializeDoc(docId) !== null) return { ...answer, created: false };
      const offline = (): SaveSphereRuntimeError => refuse('unavailable', 'Connect to your Hub once to start annotating this PDF.');
      if (hub.ensureAnnotationLayer === undefined || !eligible()) throw offline();
      try {
        const layer = await hub.ensureAnnotationLayer(p.itemId, attachment.id);
        if (layer.docId !== docId) throw offline();
        const state = await hub.getDoc(p.itemId, docId);
        local(() => r.applyDocSnapshot(docId, fromBase64(state.state), state.seq));
        return { ...answer, created: layer.created };
      } catch {
        throw offline();
      }
    },
    'savesphere.doc.read': (p) => {
      const doc = need().materializeDoc(p.docId ?? p.itemId);
      if (doc === null) return null;
      // An annotation layer is named by its attachment, which must be one of the item asked about.
      if (doc.itemId !== p.itemId) throw refuse('not-found', 'That document does not belong to this item.');
      let total = doc.snapshot?.byteLength ?? 0;
      for (const u of doc.updates) total += u.bytes.byteLength;
      for (const u of doc.pending) total += u.bytes.byteLength;
      if (total > SAVESPHERE_DOC_READ_MAX_BYTES) throw refuse('too-large', 'This document is too large to open.');
      return {
        itemId: doc.itemId, snapshot: doc.snapshot === null ? null : toBase64(doc.snapshot), updates: doc.updates.map((u) => ({ seq: u.seq, update: toBase64(u.bytes) })),
        pending: doc.pending.map((u) => ({ opId: u.opId, update: toBase64(u.bytes) })), baseSeq: doc.baseSeq, lastSeq: doc.lastSeq,
      };
    },
    'savesphere.doc.append': (p) => {
      const r = need();
      if (p.docId?.startsWith('pdf-annotations:') === true && !r.listAttachments(p.itemId).some((a) => p.docId!.startsWith(`pdf-annotations:${a.id}:`))) {
        throw refuse('not-found', 'That document does not belong to this item.');
      }
      const stored = local(() => r.appendLocalUpdate(p.docId ?? p.itemId, fromBase64(p.update), { opId: p.opId, derived: p.derived }));
      return { opId: stored.opId, duplicate: stored.duplicate, save: r.itemSaveStates([p.itemId])[0] };
    },
    'savesphere.doc.setDerived': (p) => { local(() => need().replaceDerived(p.docId ?? p.itemId, p.derived)); return { ok: true as const }; },
    'savesphere.doc.stale': () => ({ itemIds: need().staleDerivedDocs() }),
    'savesphere.saveStates': (p) => need().itemSaveStates(p.itemIds),
    'savesphere.ops.list': (p) => need().listOps(p.states).map((o) => ({
      opId: o.opId, type: o.type, itemId: o.itemId, state: o.state, status: o.status, conflictCopyId: o.conflictCopyId, deletedEdit: o.deletedEdit, reason: o.reason,
      message: o.message, createdAt: o.createdAt, updatedAt: o.updatedAt,
    })),
    'savesphere.ops.dismiss': (p) => ({ dismissed: local(() => need().dismissOp(p.opId)) }),
    // -- the inbox (32-SS5, Milestone 1022): list and counts over the replica rows, per-item triage through the existing outbox operations
    'savesphere.inbox.list': (p) => need().inboxReads.list(p),
    'savesphere.inbox.count': () => need().inboxReads.count(),
    'savesphere.inbox.triage': (p) => local(() => need().inboxTriage.triage(p.itemIds, { action: p.action, ...(p.collectionId === undefined ? {} : { collectionId: p.collectionId }), ...(p.tags === undefined ? {} : { tags: p.tags }), ...(p.until === undefined ? {} : { until: p.until }) })),
    // -- structure (32-SS5, Milestone 1021): optimistic local writes (one outbox operation each) and local reads that mirror the Hub routes
    'savesphere.types.list': (p) => need().listItemTypes({ includeDeleted: p.includeDeleted }),
    'savesphere.properties.defs': (p) => need().listPropertyDefs(p.typeId, { includeDeleted: p.includeDeleted }),
    'savesphere.properties.list': (p) => need().itemProperties(p.itemIds, p.referrersOf),
    'savesphere.properties.set': (p) => local(() => need().structureEdits.setProperty(p.itemId, p.propertyId, p.value)),
    'savesphere.properties.clear': (p) => local(() => need().structureEdits.clearProperty(p.itemId, p.propertyId)),
    'savesphere.tasks.complete': (p) => {
      const out = local(() => need().structureEdits.completeTask(p.taskId, p.tz === undefined ? {} : { tz: p.tz }));
      return { opId: out.opId, completion: out.completion, task: taskState(out.task), advanced: out.advanced };
    },
    'savesphere.tasks.undoComplete': (p) => { const out = local(() => need().structureEdits.undoCompleteTask(p.taskId, p.completionId)); return { opId: out.opId, task: taskState(out.task) }; },
    'savesphere.tasks.skip': (p) => { const out = local(() => need().structureEdits.skipTask(p.taskId, p.tz === undefined ? {} : { tz: p.tz })); return { opId: out.opId, task: taskState(out.task) }; },
    'savesphere.tasks.undoSkip': (p) => { const out = local(() => need().structureEdits.undoSkipTask(p.taskId)); return { opId: out.opId, task: taskState(out.task) }; },
    'savesphere.tasks.agenda': (p) => need().structureReads.taskAgenda({ ...(p.tz === undefined ? {} : { tz: p.tz }), ...(p.limit === undefined ? {} : { limit: p.limit }) }),
    'savesphere.tasks.completions': (p) => ({ completions: need().structureReads.taskCompletions(p.taskId, p.limit) }),
    'savesphere.reminders.create': (p) => local(() => need().structureEdits.createReminder(p.itemId, p.at)),
    'savesphere.reminders.update': (p) => local(() => need().structureEdits.updateReminder(p.id, { state: p.state, ...(p.snoozedUntil === undefined ? {} : { snoozedUntil: p.snoozedUntil }) })),
    'savesphere.reminders.delete': (p) => local(() => need().structureEdits.deleteReminder(p.id)),
    'savesphere.reminders.list': (p) => ({ reminders: need().structureReads.listReminders({ ...(p.itemId === undefined ? {} : { itemId: p.itemId }), ...(p.state === undefined ? {} : { state: p.state }) }) }),
    'savesphere.reminders.due': () => need().structureReads.dueReminders(),
    'savesphere.journal.open': (p) => local(() => need().structureEdits.openJournal(p.period, p.localDate)),
    'savesphere.journal.entries': (p) => ({ entries: need().structureReads.journalEntries(p) }),
    'savesphere.journal.onThisDay': (p) => ({ entries: need().structureReads.journalOnThisDay(p) }),
    'savesphere.cards.decks': (p) => ({ decks: need().structureReads.listDecks(p.tz === undefined ? {} : { tz: p.tz }) }),
    'savesphere.cards.queue': (p) => need().structureReads.cardQueue({ ...(p.deckId === undefined ? {} : { deckId: p.deckId }), ...(p.limit === undefined ? {} : { limit: p.limit }), ...(p.tz === undefined ? {} : { tz: p.tz }) }),
    'savesphere.cards.review': (p) => { const out = local(() => need().structureEdits.reviewCard(p.itemId, p.ordinal, p.rating, p.durationMs)); return { opId: out.opId, reviewId: out.reviewId, state: cardState(out.card) }; },
    'savesphere.cards.undoReview': (p) => { const out = local(() => need().structureEdits.undoReviewCard(p.itemId, p.ordinal)); return { opId: out.opId, state: cardState(out.card) }; },
    'savesphere.resurface.set': (p) => {
      const out = local(() => need().ownerEdits.setResurface(p.itemId, p.action, p.until));
      return { itemId: p.itemId, changed: out.opId !== null, resurface: out.item.resurface ?? {} };
    },
    'savesphere.comments.list': (p) => ({ threads: need().listCommentThreads(p.itemId) }),
    'savesphere.comments.create': (p) => {
      const { threadId } = local(() => need().ownerEdits.createCommentThread(p));
      return { thread: threadOf(p.itemId, threadId) };
    },
    'savesphere.comments.reply': (p) => { local(() => need().ownerEdits.replyToThread(p)); return { thread: threadOf(p.itemId, p.threadId) }; },
    'savesphere.comments.setResolved': (p) => { local(() => need().ownerEdits.setThreadResolved(p)); return { thread: threadOf(p.itemId, p.threadId) }; },
    'savesphere.comments.edit': (p) => {
      const threadId = threadIdOfComment(p.itemId, p.commentId);
      local(() => need().ownerEdits.editComment(p));
      return { thread: threadOf(p.itemId, threadId) };
    },
    'savesphere.comments.delete': (p) => {
      const threadId = threadIdOfComment(p.itemId, p.commentId);
      local(() => need().ownerEdits.deleteComment(p));
      return { thread: threadOf(p.itemId, threadId) };
    },
    'savesphere.marks.list': (p) => ({ marks: need().listMarks(p.kind, p.ids) }),
    'savesphere.attachments.read': readAttachment,
    'savesphere.attachments.add': async (p) => {
      need();
      if (hub.attachUpload === undefined) throw refuse('unavailable', 'This Hub connection cannot add files.');
      // A note made here must reach the Hub before it can hold a file, and the file comes back to this copy through the feed.
      const syncNow = async (): Promise<void> => { if (replica!.state().confirmed && eligible()) { backoffUntil = 0; await run(); } };
      await syncNow();
      const attachment = await hub.attachUpload(p.itemId, p.uploadId);
      await syncNow();
      return attachment;
    },
    'savesphere.items.resolveReview': (p) => local(() => need().ownerEdits.resolveReview(p.itemId).item),
    'savesphere.collections.create': (p) => collectionOf(local(() => need().ownerEdits.createCollection(p)).id),
    'savesphere.collections.update': (p) => {
      local(() => {
        if (p.parentId !== undefined) need().ownerEdits.moveCollection(p.id, p.parentId);
        if (p.name !== undefined) need().ownerEdits.renameCollection(p.id, p.name);
      });
      return collectionOf(p.id);
    },
    'savesphere.collections.setTrashed': (p) => {
      local(() => (p.trashed ? need().ownerEdits.trashCollection(p.id) : need().ownerEdits.restoreCollection(p.id)));
      return collectionOf(p.id);
    },
    'savesphere.links.create': (p) => linkOf(p.fromItemId, local(() => need().ownerEdits.createLink(p)).linkId),
    'savesphere.links.update': (p) => {
      const from = linkSource(p.linkId);
      local(() => need().ownerEdits.updateLink(p.linkId, p.label));
      return linkOf(from, p.linkId);
    },
    'savesphere.links.remove': (p) => { local(() => need().ownerEdits.removeLink(p.linkId)); return { removed: true as const }; },
    'savesphere.notify.status': () => deps.notifyStatus?.() ?? { desktopToast: { supported: true, deniedCount: 0 } },
  };

  return {
    start() {
      if (started) return;
      started = true;
      lastCategory = categoryOn();
      lastHubState = manager.status().state;
      unsubscribers = [sync.onStatus(onSyncStatus), manager.onChange(onHubChange), manager.onChangesAvailable(() => trigger(0))];
      pollTimer = setInterval(() => trigger(0), intervals.pollMs);
      pollTimer.unref();
      if (lastCategory && fileExists()) open(false);
      trigger(0, true);
      emitStatus();
    },
    stop() {
      started = false;
      for (const t of [timer, pollTimer, changeTimer]) if (t !== null) clearTimeout(t);
      timer = pollTimer = changeTimer = null;
      for (const off of unsubscribers) off();
      unsubscribers = [];
      // A run in flight finishes against an open database; the handle closes after it.
      if (running !== null) void running.catch(() => undefined).finally(close);
      else close();
    },
    status,
    onStatus(listener) { statusListeners.add(listener); return () => { statusListeners.delete(listener); }; },
    onChange(listener) { changeListeners.add(listener); return () => { changeListeners.delete(listener); }; },
    async call(method, params) {
      const definition = SAVESPHERE_METHODS[method];
      if (definition === undefined) throw refuse('unknown-method', 'Unknown method.');
      const parsed = (definition.parse as (value: unknown) => { ok: true; params: unknown } | { ok: false; message: string })(params);
      if (!parsed.ok) throw refuse('invalid-params', parsed.message);
      try {
        return await (handlers[method] as (p: unknown) => unknown)(parsed.params) as never;
      } catch (error) {
        if (error instanceof SaveSphereRuntimeError) throw error;
        const { code, message } = codeOf(error);
        throw refuse(code, message);
      }
    },
    async wipeAfterAuthorityLoss() {
      try { await wipe({ discardPending: true, force: true }); } catch { /* recorded in status().message */ }
    },
    flush,
    read(fn) {
      if (!started || !categoryOn() || replica === null || !replica.state().enabled) return null;
      return fn(replica.db);
    },
    rememberSettings(kind, value) {
      if (!started || !categoryOn() || replica === null) return;
      try { rememberSettings(replica.db, kind, value); } catch { /* the defaults apply */ }
    },
  };
}
