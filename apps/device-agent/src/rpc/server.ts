import { CAPTURE_AGENT_METHODS, MIRROR_AGENT_METHODS, NOTIFY_METHODS, VAULT_FAILURE_MESSAGES, vaultRpcCode, SAVESPHERE_AGENT_METHODS, WATCH_CAPTURE_AGENT_METHODS, isAgentMethod } from '@dude-devtools/contracts';
import { COLLAB_DOCUMENT_TITLE_MAX, COLLAB_ROOM_NAME_MAX, HUB_NOTIFICATION_MARK_MAX, HubTrustChange, isCollabHistoryDocKey, MarkNotificationsReadRequest, PresenceActivity, SYNC_WIRE_CATEGORY_IDS } from '@dude-devtools/contracts/hub';
import { Value } from 'typebox/value';
import type { SyncCategory } from '@dude-devtools/contracts/hub';
import type {
  AgentJournalEntry, AgentMethod, CaptureAgentMethod, WatchCaptureAgentMethod, MirrorAgentMethod, SaveSphereAgentMethod, FirstSyncChoice, AgentMethodMap, AgentResponse, AgentSecretStatus, DeviceStoreBoot, StoreHealth,
} from '@dude-devtools/contracts';
import { isSecretPurpose, uuidv7 } from '@dude-devtools/persistence';
import type { SecretPurpose } from '@dude-devtools/persistence';
import type { DeviceStore } from '../store/open-store.js';
import type { Db } from '@dude-devtools/sqlite-store';
import { getMeta, setMeta } from '@dude-devtools/sqlite-store';
import { readDeviceRecord, renameDevice } from '../store/identity.js';
import { commitEntity, importMany, listRecords } from '../store/entity-commit.js';
import type { CommitContext } from '../store/entity-commit.js';
import { commitKvBatch, SqliteKeyValueRepository } from '../store/repos/kv.repo.js';
import { SqliteHistoryRepository } from '../store/repos/history.repo.js';
import { SqliteNetworkRunRepository } from '../store/repos/network-runs.repo.js';
import { appendJournal, getJournal, listJournal, removeJournal, trimJournal, updateJournal } from '../store/repos/journal.repo.js';
import { getSnapshotHeader, listSnapshotHeaders, removeSnapshotHeader, upsertSnapshotHeader } from '../store/repos/snapshots.repo.js';
import { addPowerShellHistory, clearPowerShellHistory, listPowerShellHistory } from '../store/repos/powershell-history.repo.js';
import { getDoc, removeDoc, setDoc } from '../store/repos/device-docs.repo.js';
import { getSecretCiphertext, listSecretStatus, removeSecret, secretStatus, setSecretCiphertext } from '../store/repos/secrets.repo.js';
import type { SecretStatusRow } from '../store/repos/secrets.repo.js';
import { getEnrollment, publicEnrollment } from '../store/repos/hub-enrollment.repo.js';
import { workingEnvironmentId } from '../store/environment.js';
import { applyReset, previewReset, resetDigestMatches } from '../store/reset.js';
import { DEFAULT_HISTORY_RETENTION } from '../store/repos/retention.js';
import { quarantineStore } from '../store/open-store.js';
import { VaultProxyError, createVaultProxy } from '../savesphere/vault/vault-proxy.js';
import { OwnerBridgeError, createOwnerBridge } from '../hub/owner-bridge.js';
import type { OwnerBridge } from '../hub/owner-bridge.js';
import { HUB_TRANSFERRED_CODE, HubApiError, HubProtocolError, isHubTransferredError } from '@dude-devtools/api-client';
import type { HubClient } from '@dude-devtools/api-client';
import { HubManagerError } from '../hub/errors.js';
import { CollabRelayError } from '../hub/collab-socket.js';
import type { CollabHolder, CollabRelay } from '../hub/collab-socket.js';
import type { HubRuntime } from '../hub/index.js';
import { withNotificationsCredential } from '../hub/notifications-access.js';
import { SyncRuntimeError } from '../sync/sync-runtime.js';
import { convertToStandalone } from '../sync/standalone.js';
import type { SyncRuntime } from '../sync/sync-runtime.js';
import { StandbyError } from '../standby/standby-mirror.js';
import type { StandbyPuller } from '../standby/standby-puller.js';
import { SaveSphereRuntimeError } from '../savesphere/replica-runtime.js';
import type { ReplicaRuntime } from '../savesphere/replica-runtime.js';
import { CaptureRuntimeError } from '../savesphere/capture/capture-runtime.js';
import { StageImportError, stageImportFile, uploadFilePiece } from '../savesphere/import/stage-import-file.js';
import type { CaptureRuntime } from '../savesphere/capture/capture-runtime.js';
import type { NotifySweeper } from '../savesphere/notify/notify-sweeper.js';
import { MirrorRuntimeError } from '../savesphere/mirror/mirror-runtime.js';
import type { MirrorRuntime } from '../savesphere/mirror/mirror-runtime.js';

export interface RpcDeps {
  now: () => Date;
  randomBytes: (n: number) => Uint8Array;
  /** Per-entity-type codec contexts handed to entity commits (e.g. the home-layout panel catalog). */
  codecCtx?: Readonly<Record<string, unknown>>;
  /** Set when the store could not be opened: only `store.health` (and `store.shutdown`) are served. */
  unavailable?: { status: 'incompatible' | 'corrupt'; message: string };
  /** The store directory; needed by `store.quarantine`, which only runs while the store is unavailable. */
  storeDir?: string;
  /** Hub connection runtime; absent in tests that do not exercise the Hub. */
  hub?: HubRuntime;
  /** Sync runtime; absent in tests that do not exercise sync. */
  sync?: SyncRuntime;
  /** Warm standby puller (PD-151); absent in tests that do not exercise it. */
  standby?: StandbyPuller;
  /** SaveSphere replica lifecycle (32-SS2, Milestone 878); absent in tests that do not exercise it. */
  replica?: ReplicaRuntime;
  /** The desktop capture queue (32-SS3, Milestone 901); absent in tests that do not exercise it. */
  capture?: CaptureRuntime;
  /** The Markdown mirror journal (32-SS3, Milestone 919); absent in tests that do not exercise it. */
  mirror?: MirrorRuntime;
  /** The desktop reminder sweeper (32-SS5, Milestone 1040): main reports toast outcomes to it and a settings write nudges it; absent in tests that do not exercise it. */
  notify?: NotifySweeper;
}

/** What a request knows about its caller: the desktop connection, for the methods that are bound to one (the collaboration relay, PD-106). */
export interface RpcCaller { holder?: CollabHolder }

export interface RpcServer {
  handle(message: unknown, caller?: RpcCaller): Promise<AgentResponse>;
  /** True once `store.shutdown` has completed. */
  readonly closed: boolean;
}

class RpcError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

type Handlers = { [M in keyof AgentMethodMap]: (params: AgentMethodMap[M]['params'], caller: RpcCaller) => AgentMethodMap[M]['result'] | Promise<AgentMethodMap[M]['result']> };

const invalid = (message: string): RpcError => new RpcError('invalid-params', message);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function parseTrustChange(v: unknown): HubTrustChange {
  if (!Value.Check(HubTrustChange, v)) throw invalid('trustChange must be { mode: "pinned" | "public-ca", domain: <public domain> | null } and nothing else.');
  return v;
}

function str(v: unknown, name: string): string {
  if (typeof v !== 'string' || v.length === 0) throw invalid(`${name} must be a non-empty string.`);
  return v;
}
function boundedStr(v: unknown, name: string, max: number): string {
  const s = str(v, name);
  if (s.length > max) throw invalid(`${name} must be at most ${max} characters.`);
  return s;
}
/** A room or document id as the Hub writes them. */
function idOf(v: unknown, name: string): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw invalid(`${name} must be 1 to 64 letters, digits, "_" or "-".`);
  return v;
}
/** The purge selection of the desktop's calls: absent (every purge-eligible item) or 1 to 500 distinct Hub ids. */
function purgeSelection(v: unknown): { itemIds?: string[] } {
  if (v === undefined) return {};
  if (!Array.isArray(v) || v.length === 0 || v.length > 500 || new Set(v).size !== v.length) throw invalid('itemIds must be 1 to 500 distinct ids.');
  return { itemIds: v.map((id) => idOf(id, 'itemIds')) };
}
/** A purge call whose 409 `stale-preview` (the selection moved since the preview) keeps its closed reason, with a fixed sentence, across the RPC. */
async function purgeStale<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof HubApiError && error.status === 409 && error.reason === 'stale-preview') throw new RpcError('stale-preview', 'The trash changed since the preview.');
    throw error;
  }
}
function engineOf(v: unknown): 'fs' | 'sys' {
  if (v !== 'fs' && v !== 'sys') throw invalid('engine must be "fs" or "sys".');
  return v;
}
function purposeOf(v: unknown): SecretPurpose {
  if (!isSecretPurpose(v)) throw invalid('Unknown secret purpose.');
  return v;
}
function optLimit(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw invalid('limit must be a number.');
  return v;
}
function entryOf(v: unknown): AgentJournalEntry {
  if (!isObject(v) || typeof v.planId !== 'string' || typeof v.appliedAt !== 'string') throw invalid('Journal entry needs planId and appliedAt.');
  return v as AgentJournalEntry;
}

/** Maps Hub-layer failures to RPC errors. Messages never carry credentials. */
async function hubGuard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof RpcError) throw error;
    if (error instanceof HubManagerError || error instanceof SyncRuntimeError) throw new RpcError(error.code, error.message);
    // A transferred Hub (PD-071) keeps its own distinct code rather than the `hub-` prefix, so it reads as itself, not `hub-hub-transferred`.
    if (isHubTransferredError(error)) throw new RpcError(HUB_TRANSFERRED_CODE, error.message);
    if (error instanceof HubApiError) throw new RpcError(`hub-${error.code}`, error.message);
    if (error instanceof HubProtocolError) throw new RpcError('hub-protocol', 'The Hub answered with an unexpected response.');
    throw error;
  }
}

function syncGuard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof SyncRuntimeError) throw new RpcError(error.code, error.message);
    throw error;
  }
}

const statusOf = (row: SecretStatusRow): AgentSecretStatus => ({ ...row });

function storeHealthUnavailable(deps: RpcDeps): StoreHealth {
  const u = deps.unavailable ?? { status: 'corrupt' as const, message: 'The device store is not available.' };
  return {
    status: u.status, schemaVersion: 0, minReaderVersion: 0, sizeBytes: 0,
    outbox: { pending: 0, maxRows: 0, backpressure: false }, legacyImport: 'none', message: u.message,
  };
}

export function createRpcServer(store: DeviceStore | null, deps: RpcDeps): RpcServer {
  let closed = false;

  const db = (): Db => (store as DeviceStore).db;
  const commitCtx = (): CommitContext => {
    const database = db();
    return {
      deviceId: getMeta(database, 'device_id') ?? '',
      environmentId: workingEnvironmentId(database),
      now: deps.now,
      newOpId: () => uuidv7(deps.randomBytes, () => deps.now().getTime()),
      codecCtx: deps.codecCtx,
    };
  };
  const nowMs = (): number => deps.now().getTime();
  // Repos hold the database handle; they are created lazily so an unavailable store never touches them.
  const repos = (): { kv: SqliteKeyValueRepository; history: SqliteHistoryRepository; network: SqliteNetworkRunRepository } => {
    const database = db();
    return {
      kv: new SqliteKeyValueRepository(database, deps.now),
      history: new SqliteHistoryRepository(database, DEFAULT_HISTORY_RETENTION, nowMs),
      network: new SqliteNetworkRunRepository(database, undefined, nowMs),
    };
  };

  const hubRuntime = (): HubRuntime => {
    if (!deps.hub) throw new RpcError('unavailable', 'Hub support is not available.');
    return deps.hub;
  };
  const syncRuntime = (): SyncRuntime => {
    if (!deps.sync) throw new RpcError('unavailable', 'Sync support is not available.');
    return deps.sync;
  };
  const standbyPuller = (): StandbyPuller => {
    if (!deps.standby) throw new RpcError('unavailable', 'Standby support is not available.');
    return deps.standby;
  };
  const standbyGuard = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof StandbyError) throw new RpcError(error.code, error.message);
      throw error;
    }
  };
  /** Serves one `savesphere.*` method through the replica runtime (which parses the params with the shared grammar); its refusals keep their codes. */
  const replicaCall = async (method: SaveSphereAgentMethod, params: unknown): Promise<unknown> => {
    if (!deps.replica) throw new RpcError('unavailable', 'SaveSphere support is not available.');
    try {
      return await deps.replica.call(method, params);
    } catch (error) {
      if (error instanceof SaveSphereRuntimeError) throw new RpcError(error.code, error.message);
      throw error;
    }
  };
  /** Serves one `capture.*` method through the capture runtime (which parses the params with the shared grammar); its refusals keep their codes. */
  const captureCall = async (method: CaptureAgentMethod, params: unknown): Promise<unknown> => {
    if (!deps.capture) throw new RpcError('unavailable', 'Capture is not available.');
    try {
      return await deps.capture.call(method, params);
    } catch (error) {
      if (error instanceof CaptureRuntimeError) throw new RpcError(error.code, error.message);
      throw error;
    }
  };
  /** Serves one `watch.*` method (watched-folder capture and its journal, Milestone 910) through the capture runtime; main-only, never forwarded from the renderer. */
  const watchCall = async (method: WatchCaptureAgentMethod, params: unknown): Promise<unknown> => {
    if (!deps.capture) throw new RpcError('unavailable', 'Capture is not available.');
    try {
      return await deps.capture.callWatch(method, params);
    } catch (error) {
      if (error instanceof CaptureRuntimeError) throw new RpcError(error.code, error.message);
      throw error;
    }
  };
  /** Serves one `mirror.*` method (the Markdown mirror journal, Milestone 919) through the mirror runtime; main-only, never forwarded from the renderer. */
  const mirrorCall = async (method: MirrorAgentMethod, params: unknown): Promise<unknown> => {
    if (!deps.mirror) throw new RpcError('unavailable', 'The Markdown mirror is not available.');
    try {
      return await deps.mirror.call(method, params);
    } catch (error) {
      if (error instanceof MirrorRuntimeError) throw new RpcError(error.code, error.message);
      throw error;
    }
  };
  /** The device lost its right to the Hub's library (unenrolled, reset, continued standalone): the local SaveSphere copy goes too. */
  const dropReplica = async (): Promise<void> => { await deps.replica?.wipeAfterAuthorityLoss(); };
  const collabRelay = (): CollabRelay => {
    if (!deps.hub) throw new RpcError('unavailable', 'Hub support is not available.');
    return deps.hub.collab;
  };
  /** The collaboration relay is bound to a desktop connection; a call with no connection (an in-process test) has nothing to bind to. */
  const collabHolder = (caller: RpcCaller): CollabHolder => {
    if (caller.holder === undefined) throw new RpcError('unavailable', 'Hub collaboration needs a desktop connection.');
    return caller.holder;
  };
  const collabGuard = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (error) {
      if (error instanceof CollabRelayError) throw new RpcError(error.code, error.message);
      throw error;
    }
  };
  const owner = <T>(fn: (api: HubClient, ownerToken: string) => Promise<T>): Promise<T> => hubGuard(() => hubRuntime().manager.owner.withOwner(fn));
  const device = <T>(fn: (api: HubClient, deviceToken: string) => Promise<T>): Promise<T> =>
    hubGuard(() => hubRuntime().manager.deviceCall(fn, { authRetryOn403: false }));

  /** The desktop owner bridge (Milestone 1081): built per call; a refusal is a closed `owner-bridge-*` code with its fixed sentence, and nothing else (no Hub runtime included). */
  const ownerBridge = async <T>(work: (bridge: OwnerBridge) => Promise<T>): Promise<T> => {
    try {
      return await work(createOwnerBridge(() => hubRuntime().manager.owner));
    } catch (error) {
      if (error instanceof OwnerBridgeError) throw new RpcError(error.code, error.message);
      throw error;
    }
  };

  /**
   * The desktop vault transport (Milestone 1043, PD-261): main-only, stateless. Built per call over the live manager so nothing outlives the call; a refusal is the closed `vault-*` code with its fixed sentence
   * (`VaultProxyError`), never a Hub message, a token or a value.
   */
  const vault = async <T>(work: (proxy: ReturnType<typeof createVaultProxy>) => Promise<T>): Promise<T> => {
    try {
      const manager = hubRuntime().manager;
      return await work(createVaultProxy({ deviceCall: (fn, o) => manager.deviceCall(fn, o), call: (fn, o) => manager.call(fn, o) }));
    } catch (error) {
      if (error instanceof VaultProxyError) throw new RpcError(vaultRpcCode(error.code), error.message);
      // Anything else (no Hub runtime, a connection refusal) is a fixed sentence too.
      if (error instanceof RpcError || error instanceof HubManagerError) throw new RpcError(vaultRpcCode('unavailable'), VAULT_FAILURE_MESSAGES.unavailable);
      throw new RpcError(vaultRpcCode('failed'), VAULT_FAILURE_MESSAGES.failed);
    }
  };

  /** The Hub clear a `deleteFromHub` preview prepared; kept here (not by the caller) so apply needs no confirmation id and cannot swap it. */
  let pendingHubClear: { digest: string; confirmationId: string } | null = null;

  const handlers: Handlers = {
    'store.open': () => (store as DeviceStore).health(),
    'store.health': () => (store as DeviceStore).health(),
    'store.hydrate': async (): Promise<DeviceStoreBoot> => {
      const s = store as DeviceStore;
      const device = readDeviceRecord(s.db, s.device.capabilities);
      return {
        status: 'ready',
        device: {
          deviceId: device.deviceId,
          environmentId: workingEnvironmentId(s.db),
          displayName: device.displayName,
          platform: device.platform,
          appVersion: device.appVersion,
          enrollmentState: device.enrollmentState,
          ...(device.enrollment === undefined ? {} : { enrollment: device.enrollment }),
          ...(device.clonedFrom === undefined ? {} : { clonedFrom: device.clonedFrom }),
        },
        kv: await repos().kv.snapshot(),
        records: listRecords(s.db).map((r) => ({ entityType: r.entityType, entityId: r.entityId, payload: r.payload })),
      };
    },
    'kv.commit': (p) => {
      if (!Array.isArray(p.mutations)) throw invalid('mutations must be an array.');
      commitKvBatch(db(), p.mutations, undefined, deps.now, commitCtx());
      deps.sync?.notifyLocalCommit();
      // The owner's notification preferences changed (or arrived by sync): the sweeper re-decides without waiting for its timer.
      if (p.mutations.some((m) => m.namespace === 'savesphere.notify')) deps.notify?.recompute();
      return { count: p.mutations.length };
    },
    'entity.commit': (p) => {
      const result = commitEntity(db(), commitCtx(), p);
      if (result.ok) deps.sync?.notifyLocalCommit();
      return result;
    },
    'entity.importMany': (p) => {
      if (!Array.isArray(p.items)) throw invalid('items must be an array.');
      const commits = p.items.map((item) => ({ entityType: p.entityType, entityId: item.entityId, op: 'upsert' as const, payload: item.payload }));
      const result = importMany(db(), commitCtx(), commits);
      if (result.ok) deps.sync?.notifyLocalCommit();
      return result;
    },
    'history.add': async (p) => {
      const result = await repos().history.add(p.entry);
      return result.ok ? result : { ok: false, error: result.error };
    },
    'history.list': async (p) => {
      const { history } = repos();
      const limit = optLimit(p.limit);
      if (p.toolId !== undefined) {
        const all = await history.listByTool(str(p.toolId, 'toolId'));
        return limit === undefined ? all : all.slice(0, Math.max(0, limit));
      }
      return history.listRecent(limit ?? DEFAULT_HISTORY_RETENTION.maxTotal);
    },
    'history.get': async (p) => (await repos().history.get(str(p.id, 'id'))) ?? null,
    'history.remove': async (p) => { await repos().history.remove(str(p.id, 'id')); return { ok: true }; },
    'history.clear': async () => { await repos().history.clear(); return { ok: true }; },
    'history.clearTool': async (p) => { await repos().history.clearTool(str(p.toolId, 'toolId')); return { ok: true }; },
    'network.add': async (p) => {
      const result = await repos().network.add(p.run);
      return result.ok ? result : { ok: false, error: result.error };
    },
    'network.list': async (p) => {
      const all = await repos().network.list();
      const limit = optLimit(p.limit);
      return limit === undefined ? all : all.slice(0, Math.max(0, limit));
    },
    'network.get': async (p) => (await repos().network.get(str(p.id, 'id'))) ?? null,
    'network.remove': async (p) => { await repos().network.remove(str(p.id, 'id')); return { ok: true }; },
    'network.clear': async () => { await repos().network.clear(); return { ok: true }; },
    'journal.append': (p) => { appendJournal(db(), engineOf(p.engine), entryOf(p.entry)); return { ok: true }; },
    'journal.list': (p) => listJournal<AgentJournalEntry>(db(), engineOf(p.engine), optLimit(p.limit)),
    'journal.get': (p) => getJournal<AgentJournalEntry>(db(), engineOf(p.engine), str(p.planId, 'planId')),
    'journal.update': (p) => ({ ok: updateJournal(db(), engineOf(p.engine), str(p.planId, 'planId'), entryOf(p.entry)) }),
    'journal.remove': (p) => { removeJournal(db(), engineOf(p.engine), str(p.planId, 'planId')); return { ok: true }; },
    'journal.trim': (p) => {
      if (typeof p.keep !== 'number' || !Number.isFinite(p.keep) || p.keep < 0) throw invalid('keep must be a non-negative number.');
      return { removed: trimJournal<AgentJournalEntry>(db(), engineOf(p.engine), p.keep) };
    },
    'snapshots.upsert': (p) => {
      if (typeof p.createdAt !== 'number' || !Number.isFinite(p.createdAt)) throw invalid('createdAt must be a number.');
      upsertSnapshotHeader(db(), str(p.kind, 'kind'), str(p.id, 'id'), p.createdAt, p.header);
      return { ok: true };
    },
    'snapshots.list': (p) => listSnapshotHeaders(db(), str(p.kind, 'kind')),
    'snapshots.get': (p) => getSnapshotHeader(db(), str(p.kind, 'kind'), str(p.id, 'id')),
    'snapshots.remove': (p) => ({ ok: removeSnapshotHeader(db(), str(p.kind, 'kind'), str(p.id, 'id')) }),
    'powershell.add': (p) => {
      if (!isObject(p.entry)) throw invalid('entry must be an object.');
      str(p.entry.id, 'entry.id');
      addPowerShellHistory(db(), p.entry, nowMs);
      return { ok: true };
    },
    'powershell.list': () => listPowerShellHistory(db()),
    'powershell.clear': () => { clearPowerShellHistory(db()); return { ok: true }; },
    'docs.get': (p) => getDoc(db(), p.name) ?? null,
    'docs.set': (p) => { setDoc(db(), p.name, p.value, deps.now); return { ok: true }; },
    'docs.remove': (p) => ({ ok: removeDoc(db(), p.name) }),
    'secrets.status': (p) => statusOf(secretStatus(db(), purposeOf(p.purpose))),
    'secrets.list': () => listSecretStatus(db()).map(statusOf),
    'secrets.set': (p) => {
      const purpose = purposeOf(p.purpose);
      setSecretCiphertext(db(), purpose, p.ciphertext, deps.now(), () => `secret:${uuidv7(deps.randomBytes, nowMs)}`);
      return statusOf(secretStatus(db(), purpose));
    },
    'secrets.remove': (p) => {
      const purpose = purposeOf(p.purpose);
      removeSecret(db(), purpose);
      return statusOf(secretStatus(db(), purpose));
    },
    'secrets.getCiphertext': (p) => ({ ciphertext: getSecretCiphertext(db(), purposeOf(p.purpose), deps.now()) }),
    'device.rename': (p) => {
      const result = renameDevice(db(), p.displayName);
      return result.ok ? { ok: true, displayName: result.value } : { ok: false, error: result.error };
    },
    'reset.preview': (p) => hubGuard(async () => {
      const deleteFromHub = p.deleteFromHub === true;
      if (deleteFromHub && p.kind !== 'clear-data') throw invalid('Only clear-data can also delete from the Hub.');
      pendingHubClear = null;
      if (deleteFromHub) {
        if (!getEnrollment(db())) throw new RpcError('not-enrolled', 'This device is not enrolled with a Hub.');
        if (!hubRuntime().manager.owner.status().signedIn) throw new RpcError('owner-session-required', 'Sign in as the Hub owner to also delete from the Hub.');
      }
      const preview = previewReset(db(), p.kind, { deleteFromHub });
      if (!deleteFromHub) return preview;
      const hub = await owner((api, t) => api.syncClearPreview(t));
      pendingHubClear = { digest: preview.digest, confirmationId: hub.confirmationId };
      return { ...preview, hub: { recordCount: hub.recordCount, deviceCount: hub.deviceCount, confirmationId: hub.confirmationId, expiresAt: hub.expiresAt } };
    }),
    'reset.apply': (p) => hubGuard(async () => {
      const deleteFromHub = p.deleteFromHub === true;
      if (deleteFromHub && p.kind !== 'clear-data') throw invalid('Only clear-data can also delete from the Hub.');
      const digest = str(p.digest, 'digest');
      const database = db();
      const options = { deleteFromHub };
      // Everything that cannot be undone on the Hub waits for the local digest to still match.
      if (!resetDigestMatches(database, p.kind, digest, options)) return { ok: false as const, error: 'stale-preview' };
      let hubDeleted: number | undefined;
      if (deleteFromHub) {
        const plan = pendingHubClear;
        pendingHubClear = null;
        if (!plan || plan.digest !== digest) return { ok: false as const, error: 'stale-preview' };
        // A failure here aborts the whole reset: nothing local has been wiped yet.
        hubDeleted = (await owner((api, t) => api.syncClear(t, plan.confirmationId))).deleted;
      }
      let hubStillListsDevice: boolean | undefined;
      if (p.kind === 'reset-device' && deps.hub) {
        if (getEnrollment(database)?.state === 'enrolled') {
          // Best effort: an unreachable Hub must not block resetting this device.
          try { hubStillListsDevice = (await deps.hub.manager.unenroll({ force: true })).hubStillListsDevice; } catch { hubStillListsDevice = true; }
        }
      }
      const result = applyReset(database, p.kind, digest, { now: deps.now, randomBytes: deps.randomBytes }, { ...options, verified: true });
      if (!result.ok) return { ok: false as const, error: result.error };
      if (p.kind === 'reset-device') { deps.hub?.manager.resetToStandalone(); await dropReplica(); }
      deps.sync?.afterReset();
      await deps.capture?.afterReset();
      return { ok: true as const, ...(hubStillListsDevice === undefined ? {} : { hubStillListsDevice }), ...(hubDeleted === undefined ? {} : { hubDeleted }) };
    }),
    'sync.status': () => syncRuntime().status(),
    'sync.setCategories': (p) => {
      if (!isObject(p.categories)) throw invalid('categories must be an object.');
      const flags: Partial<Record<SyncCategory, boolean>> = {};
      for (const [id, value] of Object.entries(p.categories)) {
        if (!(SYNC_WIRE_CATEGORY_IDS as readonly string[]).includes(id) || typeof value !== 'boolean') throw invalid('categories must map known category ids to booleans.');
        flags[id as SyncCategory] = value;
      }
      return syncRuntime().setCategories(flags);
    },
    'sync.setPaused': (p) => {
      if (typeof p.paused !== 'boolean') throw invalid('paused must be a boolean.');
      return syncRuntime().setPaused(p.paused);
    },
    'sync.now': () => syncRuntime().syncNow(),
    'sync.conflicts.list': () => syncRuntime().listConflicts(),
    'sync.conflicts.resolve': (p) => {
      if (typeof p.id !== 'number' || !Number.isInteger(p.id)) throw invalid('id must be an integer.');
      if (p.choice !== 'hub' && p.choice !== 'mine' && p.choice !== 'both') throw invalid('choice must be hub, mine or both.');
      return syncGuard(() => syncRuntime().resolveConflict(p.id, p.choice));
    },
    'sync.quarantine.list': () => syncRuntime().listQuarantined(),
    'sync.quarantine.retry': (p) => {
      if (p.opIds !== undefined && (!Array.isArray(p.opIds) || p.opIds.some((id) => typeof id !== 'string'))) throw invalid('opIds must be an array of strings.');
      return { retried: syncRuntime().retryQuarantined(p.opIds) };
    },
    'sync.quarantine.discardPreview': (p) => syncGuard(() => syncRuntime().discardPreview(str(p.opId, 'opId'))),
    'sync.quarantine.discard': (p) => syncGuard(() => { syncRuntime().discard(str(p.opId, 'opId'), str(p.confirmToken, 'confirmToken')); return { ok: true as const }; }),
    'sync.quarantine.export': () => syncRuntime().exportQuarantined(),
    'sync.firstSync.preview': () => hubGuard(() => syncRuntime().firstSyncPreview()),
    'sync.firstSync.apply': (p) => {
      if (!isObject(p.choices)) throw invalid('choices must be an object.');
      const choices: Partial<Record<SyncCategory, FirstSyncChoice>> = {};
      for (const [id, value] of Object.entries(p.choices)) {
        if (!(SYNC_WIRE_CATEGORY_IDS as readonly string[]).includes(id) || (value !== 'merge' && value !== 'use-hub' && value !== 'keep-local')) throw invalid('choices must map known category ids to merge, use-hub or keep-local.');
        choices[id as SyncCategory] = value;
      }
      if (p.confirmToken !== undefined && typeof p.confirmToken !== 'string') throw invalid('confirmToken must be a string.');
      return hubGuard(() => syncRuntime().firstSyncApply({ choices, digest: str(p.digest, 'digest'), confirmToken: p.confirmToken }));
    },
    'sync.standalone.preview': () => syncGuard(() => syncRuntime().standalonePreview()),
    'sync.standalone.apply': async (p) => {
      const result = syncGuard(() => syncRuntime().standaloneApply({ confirmToken: str(p.confirmToken, 'confirmToken'), digest: str(p.digest, 'digest') }));
      await dropReplica();
      return result;
    },
    'presence.setActivity': (p) => {
      if (p.activity !== null && !Value.Check(PresenceActivity, p.activity)) throw invalid('activity must be a tool or destination, or null.');
      // Not enrolled (or no Hub support): nothing to share with, and nothing to report to the renderer.
      deps.hub?.manager.setActivity(p.activity);
      return { ok: true as const };
    },
    'collab.open': (_p, caller) => {
      const holder = collabHolder(caller);
      return collabGuard(() => collabRelay().open(holder));
    },
    'collab.send': (p, caller) => {
      const holder = collabHolder(caller);
      return collabGuard(() => { collabRelay().send(holder, p); return { ok: true as const }; });
    },
    // Markdown Hub rooms and kept documents (PD-104): always this device's token. A 403 is the Hub's consent refusal, never a stale token.
    'collab.rooms.list': () => device((api, t) => api.listCollabRooms(t)),
    'collab.rooms.create': (p) => {
      const name = boundedStr(p.name, 'name', COLLAB_ROOM_NAME_MAX);
      return device((api, t) => api.createCollabRoom(t, name));
    },
    'collab.rooms.keep': (p) => {
      const roomId = idOf(p.roomId, 'roomId');
      const title = boundedStr(p.title, 'title', COLLAB_DOCUMENT_TITLE_MAX);
      return device((api, t) => api.keepCollabRoom(t, roomId, title));
    },
    'collab.documents.list': () => device((api, t) => api.listCollabDocuments(t)),
    'collab.documents.delete': (p) => {
      const id = idOf(p.id, 'id');
      return device((api, t) => api.deleteCollabDocument(t, id));
    },
    // Document history (PD-105): this device's token; a 403 is the document's category consent refusal. A room has no history.
    'collab.history.list': (p) => {
      if (!isCollabHistoryDocKey(p.doc)) throw invalid('doc must be a persisted document key (scratchpad, user-script or markdown-doc).');
      const doc = p.doc;
      return device((api, t) => api.listCollabHistory(t, doc));
    },
    'collab.history.get': (p) => {
      const snapshotId = idOf(p.snapshotId, 'snapshotId');
      return device((api, t) => api.getCollabSnapshot(t, snapshotId));
    },
    'collab.history.restore': (p) => {
      const snapshotId = idOf(p.snapshotId, 'snapshotId');
      return device((api, t) => api.restoreCollabSnapshot(t, snapshotId));
    },
    'collab.close': (_p, caller) => {
      if (caller.holder !== undefined) deps.hub?.collab.close(caller.holder);
      return { ok: true };
    },
    'hub.enrollment': () => publicEnrollment(db()),
    'hub.status': () => hubRuntime().manager.status(),
    'hub.diagnostics': () => hubRuntime().diagnostics(deps.sync ? deps.sync.status() : null),
    'hub.owner.diagnostics': () => owner((api, t) => api.diagnostics(t)),
    'hub.probeLocal': (p) => {
      if (p.port !== undefined && (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535)) throw invalid('port must be a TCP port.');
      return hubRuntime().probeLocal(p.port);
    },
    'hub.tlsCertificates': () => hubGuard(() => hubRuntime().manager.call((api) => api.tlsCertificates())),
    'hub.bootstrapLocal': (p) => hubGuard(() => hubRuntime().bootstrapLocal({
      nonce: str(p.nonce, 'nonce'), environmentName: str(p.environmentName, 'environmentName'),
      ownerDisplayName: str(p.ownerDisplayName, 'ownerDisplayName'), password: str(p.password, 'password'),
    })),
    'hub.reachabilityEcho': (p) => hubGuard(() => hubRuntime().manager.reachabilityEcho(str(p.publicUrl, 'publicUrl'))),
    'hub.enroll': (p) => hubGuard(() => hubRuntime().enroll(str(p.pairingString, 'pairingString'))),
    'hub.reconnect': (p) => {
      // The acknowledgement is part of the request, so nothing can trigger a re-pairing incidentally.
      if (p.acknowledged !== true) throw invalid('acknowledged must be true: reconnecting re-keys this device and needs the owner to confirm.');
      const pairingString = str(p.pairingString, 'pairingString');
      // The trust-change confirmation is optional but exact when present: `{ mode, domain }` only; the agent compares it with the pairing string's trust.
      const trustChange = p.trustChange === undefined ? undefined : parseTrustChange(p.trustChange);
      return hubGuard(async () => {
        const status = await hubRuntime().reconnect(pairingString, trustChange);
        // The previous Hub's in-memory sync state (head revision, cached first-sync preview, tokens) no longer applies.
        deps.sync?.afterReset();
        return status;
      });
    },
    'hub.unenroll': (p) => hubGuard(async () => {
      const { hubStillListsDevice } = await hubRuntime().manager.unenroll({ force: p.force === true });
      // Unenrolling is itself the confirmation: the records stay, as a standalone environment of their own.
      const converted = deps.sync ? deps.sync.convertToStandalone()
        : convertToStandalone(db(), uuidv7(deps.randomBytes, nowMs), { now: deps.now });
      await dropReplica();
      return { ok: true as const, hubStillListsDevice, droppedOps: converted.droppedOps };
    }),
    'hub.owner.signIn': (p) => hubGuard(() => hubRuntime().manager.owner.signIn(str(p.password, 'password'))),
    'hub.owner.signOut': async () => { await hubRuntime().manager.owner.signOut(); return { ok: true }; },
    'hub.owner.status': () => hubRuntime().manager.owner.status(),
    'hub.recoverOwner': (p) => hubGuard(async () => { await hubRuntime().manager.recoverOwner(str(p.newPassword, 'newPassword')); return { ok: true as const }; }),
    'hub.owner.listDevices': () => owner((api, t) => api.listDevices(t)),
    'hub.owner.syncSummary': () => owner((api, t) => api.syncSummary(t)),
    'hub.owner.presence': () => owner((api, t) => api.presence(t)),
    'hub.owner.createPairingCode': (p) => owner((api, t) => api.createPairingCode(t, {
      ...(p.host === undefined ? {} : { host: str(p.host, 'host') }),
      ...(p.reattachDeviceId === undefined ? {} : { reattachDeviceId: str(p.reattachDeviceId, 'reattachDeviceId') }),
    })),
    'hub.owner.backupStatus': () => owner((api, t) => api.backupStatus(t)),
    'hub.owner.provisioningStatus': () => owner((api, t) => api.provisioningStatus(t)),
    'hub.owner.renameDevice': (p) => owner((api, t) => api.renameDevice(t, str(p.deviceId, 'deviceId'), str(p.displayName, 'displayName'))),
    'hub.owner.revokeDevicePreview': (p) => owner((api, t) => api.revokeDevicePreview(t, str(p.deviceId, 'deviceId'))),
    'hub.owner.revokeDevice': (p) => owner((api, t) => api.revokeDevice(t, str(p.deviceId, 'deviceId'), str(p.confirmToken, 'confirmToken'))),
    'hub.owner.setRecoveryTrust': (p) => {
      if (typeof p.trusted !== 'boolean') throw invalid('trusted must be a boolean.');
      const trusted = p.trusted;
      return owner((api, t) => api.setRecoveryTrust(t, str(p.deviceId, 'deviceId'), str(p.password, 'password'), trusted));
    },
    'hub.owner.setNotificationsAccess': (p) => {
      if (typeof p.enabled !== 'boolean') throw invalid('enabled must be a boolean.');
      const enabled = p.enabled;
      return owner((api, t) => api.setNotificationsAccess(t, str(p.deviceId, 'deviceId'), enabled));
    },
    'hub.owner.listSessions': () => owner((api, t) => api.listSessions(t)),
    'hub.owner.revokeSession': (p) => owner((api, t) => api.revokeSession(t, str(p.sessionId, 'sessionId'))),
    'hub.owner.revokeAllPreview': () => owner((api, t) => api.revokeAllPreview(t)),
    'hub.owner.revokeAll': (p) => owner((api, t) => api.revokeAll(t, str(p.confirmToken, 'confirmToken'))),
    'hub.owner.listAudit': (p) => owner((api, t) => api.listAudit(t, { ...(p.beforeSeq === undefined ? {} : { beforeSeq: Number(p.beforeSeq) }), ...(p.limit === undefined ? {} : { limit: Number(p.limit) }) })),
    'hub.owner.listSecurityAlerts': () => owner((api, t) => api.listSecurityAlerts(t)),
    'hub.owner.markSecurityAlertsSeen': (p) => owner((api, t) => api.markSecurityAlertsSeen(t, Number(p.upToSeq))),
    'hub.owner.recoveryCodesPreview': () => owner((api, t) => api.recoveryCodesPreview(t)),
    'hub.owner.regenerateRecoveryCodes': (p) => owner((api, t) => api.regenerateRecoveryCodes(t, str(p.confirmToken, 'confirmToken'))),
    'hub.owner.changePassword': (p) => owner((api, t) => api.changePassword(t, str(p.currentPassword, 'currentPassword'), str(p.newPassword, 'newPassword'))),
    'hub.owner.jobs': () => owner((api, t) => api.listJobs(t)),
    // The desktop purge (32-SS5, Milestone 1044, PD-261): the owner bearer only (always stepped up), so nothing here without an owner signed in on this Agent. The Agent
    // keeps no token and no answer; `client: 'desktop'` is added HERE so the renderer cannot choose it, and a moved selection keeps its closed reason.
    'hub.owner.saveSphereTrashSummary': () => owner((api, t) => api.saveSphereTrashSummary(t)),
    'hub.owner.saveSpherePurgePreview': (p) => owner((api, t) => purgeStale(() => api.saveSpherePurgePreview(t, purgeSelection(p.itemIds)))),
    'hub.owner.saveSpherePurge': (p) => owner((api, t) => purgeStale(() => api.saveSpherePurge(t, { ...purgeSelection(p.itemIds), confirmToken: boundedStr(p.confirmToken, 'confirmToken', 256), client: 'desktop' }))),
    'hub.owner.stageImportFile': (p) => owner(async (api, t) => {
      try {
        return await stageImportFile(api, t, { path: str(p.path, 'path'), fileName: str(p.fileName, 'fileName'), sourceKind: str(p.sourceKind, 'sourceKind') });
      } catch (error) {
        if (error instanceof StageImportError) throw new RpcError(error.code, error.message);
        throw error;
      }
    }),
    // A file for a note (Milestone 1100): this device's token, one piece per call.
    'savesphere.attach.piece': (p) => device(async (api, t) => {
      if (p.uploadId !== null && typeof p.uploadId !== 'string') throw invalid('uploadId must be a string or null.');
      try {
        return await uploadFilePiece(api, t, str(p.path, 'path'), str(p.mime, 'mime'), p.uploadId);
      } catch (error) {
        if (error instanceof StageImportError) throw new RpcError(error.code, error.message);
        throw error;
      }
    }),
    // Notifications (PD-109/PD-110): the owner bearer when the owner is signed in here, otherwise this device's token (works only with the Hub's grant).
    'notifications.list': () => hubGuard(() => withNotificationsCredential(hubRuntime().manager, (api, t) => api.listNotifications(t))),
    'notifications.markRead': (p) => {
      if (!Value.Check(MarkNotificationsReadRequest, p)) throw invalid(`Give 1 to ${HUB_NOTIFICATION_MARK_MAX} notification ids, or all: true.`);
      const target: MarkNotificationsReadRequest = 'ids' in p ? { ids: [...p.ids] } : { all: true };
      return hubGuard(() => withNotificationsCredential(hubRuntime().manager, (api, t) => api.markNotificationsRead(t, target)));
    },
    'notifications.dismiss': (p) => {
      const id = str(p.id, 'id');
      if (id.length > 64) throw invalid('id must be at most 64 characters.');
      return hubGuard(() => withNotificationsCredential(hubRuntime().manager, (api, t) => api.dismissNotification(t, id)));
    },
    // Warm standby (PD-151): the folder comes from desktop main's folder dialog, never from the renderer.
    'standby.status': () => standbyPuller().status(),
    'standby.pullNow': () => standbyGuard(() => standbyPuller().pullNow()),
    'standby.setFolder': (p) => {
      if (p.folder !== null && typeof p.folder !== 'string') throw invalid('folder must be a string or null.');
      const folder = p.folder;
      return standbyGuard(() => standbyPuller().setFolder(folder));
    },
    // SaveSphere replica (32-SS2, Milestone 878): one runtime serves every method; it parses params with the grammar desktop main already applied.
    ...(Object.fromEntries(SAVESPHERE_AGENT_METHODS.map((method) => [method, (p: unknown) => replicaCall(method, p)])) as unknown as Pick<Handlers, SaveSphereAgentMethod>),
    // The desktop capture queue (32-SS3, Milestone 901): staged files, the durable queue and the drain to the Hub; it survives the replica being off.
    ...(Object.fromEntries(CAPTURE_AGENT_METHODS.map((method) => [method, (p: unknown) => captureCall(method, p)])) as unknown as Pick<Handlers, CaptureAgentMethod>),
    // Watched-folder capture (Milestone 910): main-only; the journal and the staged copy live here, the watching and the reading stay in desktop main.
    ...(Object.fromEntries(WATCH_CAPTURE_AGENT_METHODS.map((method) => [method, (p: unknown) => watchCall(method, p)])) as unknown as Pick<Handlers, WatchCaptureAgentMethod>),
    // Markdown mirror journal (Milestone 919): main-only; the folder, the engine and every file write stay in desktop main, only the durable journal lives here.
    // The desktop vault (32-SS5, Milestone 1043): the Agent only carries main's calls; the session, the token and every value stay in main.
    'vault.mint': (p) => vault((proxy) => proxy.mint(p)),
    'vault.call': (p) => vault((proxy) => proxy.call(p)),
    // The desktop owner bridge (32-SS6, Milestone 1081): the allowlisted owner calls, with the bearer this Agent holds. It re-parses every request and checks every answer.
    'hub.owner.call': async (p) => {
      const result = await ownerBridge((bridge) => bridge.call(p));
      // The Hub does not sync these settings to replicas, so the copy here keeps what the owner last read or saved on this device (Milestone 1102).
      const op = (p as { op?: unknown }).op;
      if (op === 'reminders.settings' || op === 'reminders.updateSettings') deps.replica?.rememberSettings('reminders', result);
      else if (op === 'cards.settings' || op === 'cards.updateSettings') deps.replica?.rememberSettings('cards', result);
      return result;
    },
    'hub.owner.deckExport': (p) => ownerBridge((bridge) => bridge.deckExport(p)),
    'hub.owner.stepUp': (p) => ownerBridge((bridge) => bridge.stepUp(p)),
    'hub.owner.exportPiece': (p) => ownerBridge((bridge) => bridge.exportPiece(p)),
    'hub.owner.importUploadPiece': (p) => ownerBridge((bridge) => bridge.importUploadPiece(p)),
    // Desktop toasts (32-SS5, Milestone 1040): main-only; what main did with a toast, or that the machine resumed. Re-parsed here with the same grammar main applied.
    'notify.report': (p) => {
      const parsed = NOTIFY_METHODS['notify.report'].parse(p);
      if (!parsed.ok) throw invalid(parsed.message);
      deps.notify?.report(parsed.params.event);
      return { ok: true };
    },
    ...(Object.fromEntries(MIRROR_AGENT_METHODS.map((method) => [method, (p: unknown) => mirrorCall(method, p)])) as unknown as Pick<Handlers, MirrorAgentMethod>),
    // The legacy userData import is implemented in M621; until then nothing is imported.
    'legacy.import': () => ({ status: 'none', imported: {}, warnings: [] }),
    'store.cleanExit': (p) => {
      const database = db();
      const stored = getMeta(database, 'last_clean_exit');
      const previous = stored === undefined ? 'none' : stored === 'pending' ? 'unclean' : 'clean';
      if (p.action === 'launch') setMeta(database, 'last_clean_exit', 'pending');
      else if (p.action === 'quit') setMeta(database, 'last_clean_exit', deps.now().toISOString());
      else if (p.action !== 'check') throw invalid('action must be launch, quit or check.');
      return { previous };
    },
    // Reached only with an open store, which must never be quarantined (the unavailable path is in `handle`).
    'store.quarantine': () => { throw new RpcError('forbidden', 'The device store is open and cannot be quarantined.'); },
    'store.checkpoint': () => {
      (store as DeviceStore).db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      return { ok: true };
    },
    'store.shutdown': () => {
      deps.capture?.stop();
      deps.replica?.stop();
      deps.standby?.stop();
      deps.hub?.collab.stop();
      deps.sync?.stop();
      deps.hub?.manager.stop();
      if (store) {
        try { store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* best effort; close still runs */ }
        store.close();
      }
      closed = true;
      return { ok: true };
    },
  };

  const fail = (id: number, code: string, message: string): AgentResponse => ({ id, ok: false, error: { code, message } });

  async function handle(message: unknown, caller: RpcCaller = {}): Promise<AgentResponse> {
    if (!isObject(message) || typeof message.id !== 'number' || !Number.isFinite(message.id) || typeof message.method !== 'string') {
      return fail(isObject(message) && typeof message.id === 'number' ? message.id : -1, 'bad-request', 'Malformed request envelope.');
    }
    const id = message.id;
    if (!isAgentMethod(message.method)) return fail(id, 'unknown-method', 'Unknown method.');
    const method: AgentMethod = message.method;
    const params = message.params === undefined ? {} : message.params;
    if (!isObject(params)) return fail(id, 'bad-request', 'params must be an object.');

    if (closed) return fail(id, 'closed', 'The device store is closed.');
    if (store === null) {
      if (method === 'store.health') return { id, ok: true, result: storeHealthUnavailable(deps) };
      if (method === 'store.shutdown') { closed = true; return { id, ok: true, result: { ok: true } }; }
      if (method === 'store.quarantine') {
        if (!deps.storeDir) return fail(id, 'unavailable', 'The store directory is not known.');
        try {
          const target = quarantineStore(deps.storeDir, deps.now());
          closed = true;
          return { id, ok: true, result: { ok: true, path: target } };
        } catch (error) {
          return fail(id, 'internal', error instanceof Error ? error.message : 'Quarantine failed.');
        }
      }
      return fail(id, 'unavailable', 'The device store is not available.');
    }

    try {
      const handler = handlers[method] as (p: unknown, caller: RpcCaller) => unknown;
      return { id, ok: true, result: await handler(params, caller) } as AgentResponse;
    } catch (error) {
      if (error instanceof RpcError) return fail(id, error.code, error.message);
      return fail(id, 'internal', error instanceof Error ? error.message : 'Internal error.');
    }
  }

  return { handle, get closed() { return closed; } };
}
