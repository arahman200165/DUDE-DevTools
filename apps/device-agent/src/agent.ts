import { randomBytes } from 'node:crypto';
import { isConcurrentOwnerCall } from '@dude-devtools/contracts';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createAgentPipeServer } from '@dude-devtools/agent-pipe';
import type { AgentClientConfig, AgentPipeConnection } from '@dude-devtools/agent-pipe';
import type { StoreHealth } from '@dude-devtools/contracts';
import { openDeviceStore } from './store/open-store.js';
import type { DeviceStore } from './store/open-store.js';
import { createRpcServer } from './rpc/server.js';
import type { RpcServer } from './rpc/server.js';
import { parseAgentConfig, readAgentConfig, saveAgentConfig } from './agent-config.js';
import type { StoredAgentConfig } from './agent-config.js';
import { readMachineGuid } from './machine-fingerprint.js';
import { windowsDpapi } from './native/windows-sys-client.js';
import type { DpapiPort } from './native/windows-sys-client.js';
import { readDeviceRecord } from './store/identity.js';
import { uuidv7 } from '@dude-devtools/persistence';
import { readWorkDevice } from './store/repos/kv.repo.js';
import { createHubRuntime } from './hub/index.js';
import { createSyncRuntime } from './sync/sync-runtime.js';
import type { SyncIntervals, SyncRuntime } from './sync/sync-runtime.js';
import type { HubRuntime, HubRuntimeDeps } from './hub/index.js';
import type { CollabHolder } from './hub/collab-socket.js';
import { createStandbyPuller } from './standby/standby-puller.js';
import type { StandbyPuller, StandbyTimings } from './standby/standby-puller.js';
import { createReplicaRuntime } from './savesphere/replica-runtime.js';
import type { ReplicaRuntime, ReplicaRuntimeIntervals } from './savesphere/replica-runtime.js';
import { createCaptureRuntime } from './savesphere/capture/capture-runtime.js';
import type { CaptureRuntime } from './savesphere/capture/capture-runtime.js';
import { createMirrorRuntime } from './savesphere/mirror/mirror-runtime.js';
import { createNotifySweeper } from './savesphere/notify/notify-sweeper.js';
import { announcedMemory } from './savesphere/notify/notify-memory.js';
import type { NotifySweeper } from './savesphere/notify/notify-sweeper.js';
import { readNotifyPreferences } from './savesphere/notify/notify-preferences.js';
import { readNotifySnapshot } from './savesphere/notify/notify-snapshot.js';

/** Sent as `ready.boot` on every authenticated connection before any request is served. */
export type AgentReadyEvent =
  | { type: 'ready'; status: 'ready'; health: StoreHealth }
  | { type: 'ready'; status: 'incompatible' | 'corrupt'; message: string };

export const PID_FILE = 'agent.pid';

export interface RunAgentOptions {
  storeDir: string;
  agentVersion: string;
  /** Called when the agent should end the process (shutdown request). The entry point passes `process.exit`. */
  onExit: (code: number) => void;
  now?: () => Date;
  /** Test seam; defaults to reading the Windows MachineGuid. The agent reads it itself so clone detection never depends on the desktop. */
  machineGuid?: () => Promise<string | null>;
  randomBytes?: (n: number) => Uint8Array;
  /** Test seams for the Hub connection; production uses the Windows DPAPI port, the pinned node:https transport and the real timings. */
  dpapi?: DpapiPort;
  hubTimings?: HubRuntimeDeps['timings'];
  hubCreateTransport?: HubRuntimeDeps['createTransport'];
  syncIntervals?: Partial<SyncIntervals>;
  standbyTimings?: Partial<StandbyTimings>;
  replicaIntervals?: Partial<ReplicaRuntimeIntervals>;
  captureIntervals?: Partial<{ pollMs: number; purgeMs: number }>;
}

export type RunningAgent =
  | {
    status: 'listening';
    endpoint: string;
    close(): Promise<void>;
    shutdown(): Promise<void>;
    /** Settles once the standalone start is over (the store was opened from `agent-config.json`, if there was one). */
    startup: Promise<void>;
  }
  | { status: 'already-running' };

interface Opened { server: RpcServer; store: DeviceStore | null; event: AgentReadyEvent; hub?: HubRuntime; sync?: SyncRuntime; standby?: StandbyPuller; replica?: ReplicaRuntime; capture?: CaptureRuntime; notify?: NotifySweeper }

const NO_CONFIG_MESSAGE = 'The agent has not received its configuration from the desktop yet.';

/**
 * The resident Device Agent: serves the closed RPC table over the per-user pipe to any number of
 * authenticated connections. The store opens from the last desktop-supplied config persisted in
 * `agent-config.json` as soon as the agent is listening (so it runs with no desktop), or from the
 * first connection's config when there is none. The agent reads the machine guid itself. A
 * connection whose config differs updates the file; the open store is not reopened.
 */
export async function runAgent(options: RunAgentOptions): Promise<RunningAgent> {
  const now = options.now ?? ((): Date => new Date());
  const bytes = options.randomBytes ?? ((n: number): Uint8Array => new Uint8Array(randomBytes(n)));
  const readGuid = options.machineGuid ?? ((): Promise<string | null> => readMachineGuid());
  let openPromise: Promise<Opened> | null = null;
  let stored: StoredAgentConfig | null = null;
  let exiting = false;
  const connections = new Set<AgentPipeConnection>();

  const open = async (config: StoredAgentConfig): Promise<Opened> => {
    const machineGuid = await readGuid().catch(() => null);
    const result = openDeviceStore({
      dir: options.storeDir,
      machineGuid,
      appInfo: config.appInfo,
      capabilities: config.capabilities,
      now,
      randomBytes: bytes,
    });
    if (result.status === 'ready') {
      const store = result.store;
      const hub = createHubRuntime({
        db: store.db, dpapi: options.dpapi ?? windowsDpapi, now, timings: options.hubTimings, createTransport: options.hubCreateTransport,
        device: () => readDeviceRecord(store.db, config.capabilities), backupDir: path.join(options.storeDir, 'backups'),
      });
      // Push every Hub state change to all connected desktops (frames without an id; clients ignore frames they do not know).
      hub.manager.onChange((status) => {
        for (const connection of [...connections]) void connection.send({ type: 'event', event: 'hub.status', status }).catch(() => undefined);
      });
      const sync = createSyncRuntime({
        db: store.db, manager: hub.manager, now, intervals: options.syncIntervals, backupDir: path.join(options.storeDir, 'backups'),
        newOpId: () => uuidv7(bytes, () => now().getTime()),
      });
      // The Hub says an owner admin view changed (PD-113): relay only the topic; the renderer refetches what it shows.
      hub.manager.onOwnerViewChanged((topic) => {
        for (const connection of [...connections]) void connection.send({ type: 'event', event: 'hub.viewChanged', topic }).catch(() => undefined);
      });
      // The Hub created a notification this connection may read (owner session here, or the device grant; PD-110): relay id/kind/severity/title only.
      hub.manager.onNotification((notification) => {
        for (const connection of [...connections]) void connection.send({ type: 'event', event: 'hub.notification', notification }).catch(() => undefined);
      });
      sync.onStatus((status) => {
        // The collaboration gate also reads the first-sync and reconcile state sync owns (PD-106).
        hub.collab.recheck();
        for (const connection of [...connections]) void connection.send({ type: 'event', event: 'sync.status', status }).catch(() => undefined);
      });
      sync.onApplied((changes) => {
        for (const connection of [...connections]) void connection.send({ type: 'event', event: 'sync.applied', changes }).catch(() => undefined);
      });
      // The Hub connection lives as long as the store is open, with or without a desktop attached; sync rides on it.
      try { hub.manager.start(); } catch { /* the store stays usable; the connection reports its own state */ }
      try { sync.start(); } catch { /* the store stays usable; sync reports its own state */ }
      // Warm standby (PD-151): pulls the Hub's encrypted backups over this device's token into the user's folder, with or without a desktop.
      const standby = createStandbyPuller({ db: store.db, now, hub: hub.manager, timings: options.standbyTimings });
      try { standby.start(); } catch { /* the store stays usable; the puller reports its own state */ }
      // SaveSphere replica (32-SS2, PD-169/PD-171): opens `savesphere-replica.db` only while the `savesphere` sync category is on, syncs on the 31D cadence and
      // triggers, and pushes ids-only change events and its status to every desktop. It needs no desktop either.
      // `notify` is assigned just below: the replica answers `savesphere.notify.status` from it (32-SS5, Milestone 1040).
      let notify: NotifySweeper | undefined;
      const replica = createReplicaRuntime({
        dir: options.storeDir, manager: hub.manager, sync, now, newId: () => uuidv7(bytes, () => now().getTime()), intervals: options.replicaIntervals,
        notifyStatus: () => notify?.status() ?? { desktopToast: { supported: true, deniedCount: 0 } },
      });
      replica.onStatus((status) => {
        for (const connection of [...connections]) void connection.send({ type: 'event', event: 'savesphere.status', status }).catch(() => undefined);
      });
      replica.onChange((change) => {
        for (const connection of [...connections]) void connection.send({ type: 'event', event: 'savesphere.changed', change }).catch(() => undefined);
      });
      try { replica.start(); } catch { /* the store stays usable; the replica reports its own state */ }
      // Desktop reminder toasts (32-SS5, Milestone 1040, PD-260): while this Agent runs it computes what is due from the replica and asks the connected desktop's main process to raise ONE content-free toast. It needs
      // no window, only a connection to hand the request to; with the Agent not running nothing fires and the bell shows what is due on the next start.
      notify = createNotifySweeper({
        read: (nowIso) => replica.read((db) => readNotifySnapshot(db, nowIso)),
        preferences: () => readNotifyPreferences(store.db),
        memory: announcedMemory(store.db),
        now,
        emit: (toast) => {
          const targets = [...connections];
          for (const connection of targets) void connection.send({ type: 'event', event: 'savesphere.notify.toast', toast }).catch(() => undefined);
          return targets.length > 0;
        },
        // The Hub audits what only this machine saw (PD-291); the device credential is enough, so no owner session is needed.
        report: async (event, count) => {
          try {
            await hub.manager.deviceCall((api, token) => api.saveSphereNotifyClientEvent(token, { event, channel: 'desktop-toast', count }));
            return true;
          } catch { return false; }
        },
      });
      const sweeper = notify;
      replica.onChange(() => sweeper.recompute());
      replica.onStatus(() => sweeper.recompute());
      sync.onApplied(() => sweeper.recompute());
      try { sweeper.start(); } catch { /* the store stays usable; reminders just do not toast */ }
      // Desktop capture queue (32-SS3, Milestone 901, PD-184/PD-188): staged files and captures are acknowledged locally and drained to the Hub under the device credential,
      // with or without a desktop attached. It does not use the replica, so a capture survives the replica being off.
      const capture = createCaptureRuntime({
        db: store.db, dir: options.storeDir, manager: hub.manager, sync, now, newKey: () => uuidv7(bytes, () => now().getTime()), intervals: options.captureIntervals,
        deviceId: () => readDeviceRecord(store.db, config.capabilities).deviceId,
        workDevice: () => readWorkDevice(store.db),
      });
      capture.onChange((status) => {
        for (const connection of [...connections]) void connection.send({ type: 'event', event: 'capture.changed', status }).catch(() => undefined);
      });
      try { capture.start(); } catch { /* the store stays usable; the queue reports its own state */ }
      // Markdown mirror journal (32-SS3, Milestone 919, PD-195): durable paths, hashes and front matter only; desktop main owns the folder and every file write.
      const mirror = createMirrorRuntime({ db: store.db, deviceId: () => readDeviceRecord(store.db, config.capabilities).deviceId, now: () => now().getTime(), readReplica: (fn) => replica.read(fn) });
      return {
        server: createRpcServer(store, { now, randomBytes: bytes, storeDir: options.storeDir, hub, sync, standby, replica, capture, mirror, notify: sweeper }),
        store,
        event: { type: 'ready', status: 'ready', health: result.health },
        hub,
        sync,
        standby,
        replica,
        capture,
        notify: sweeper,
      };
    }
    return {
      server: createRpcServer(null, { now, randomBytes: bytes, storeDir: options.storeDir, unavailable: { status: result.status, message: result.message } }),
      store: null,
      event: { type: 'ready', status: result.status, message: result.message },
    };
  };

  const placeholder = (): Opened => ({
    server: createRpcServer(null, { now, randomBytes: bytes, storeDir: options.storeDir, unavailable: { status: 'incompatible', message: NO_CONFIG_MESSAGE } }),
    store: null,
    event: { type: 'ready', status: 'incompatible', message: NO_CONFIG_MESSAGE },
  });

  const bootFor = (current: Opened): AgentReadyEvent =>
    current.store && !current.server.closed ? { type: 'ready', status: 'ready', health: current.store.health() } : current.event;

  const started = await createAgentPipeServer({
    storeDir: options.storeDir,
    agentVersion: options.agentVersion,
    onConnection: async (connection: AgentPipeConnection, config: AgentClientConfig) => {
      const supplied = parseAgentConfig(config);
      if (supplied) {
        if (saveAgentConfig(options.storeDir, supplied, stored ?? readAgentConfig(options.storeDir))) stored = supplied;
        openPromise ??= open(supplied);
      }
      // With neither a stored config nor a usable one from this client the store cannot open: serve a placeholder
      // (health, shutdown) that is not cached, so the first real desktop connection still opens the store.
      const current = openPromise ? await openPromise : placeholder();
      connections.add(connection);
      // A desktop is attached now: whatever could not be toasted while nobody could raise it is decided again.
      current.notify?.recompute();
      // The collaboration relay pushes Hub frames and state only to the connection that holds the socket (PD-106); it is let go with the connection.
      const holder: CollabHolder = {
        id: connection,
        frame: (frame) => { void connection.send({ type: 'event', event: 'collab.frame', ...frame }).catch(() => undefined); },
        state: (state) => { void connection.send({ type: 'event', event: 'collab.state', ...state }).catch(() => undefined); },
      };
      connection.onClose(() => {
        connections.delete(connection);
        current.hub?.collab.close(holder);
      });
      // Requests on one connection are answered in order; node:sqlite serialises the work itself.
      let chain: Promise<void> = Promise.resolve();
      const answer = async (message: unknown): Promise<void> => {
        const response = await current.server.handle(message, { holder });
        await connection.send(response).catch(() => undefined);
        if (current.server.closed) void finish();
      };
      connection.onMessage((message) => {
        // A call that waits on a model answers when it can (the desktop correlates by id): autosave and sync must not queue behind it.
        if (isConcurrentOwnerCall(message)) void answer(message).catch(() => undefined);
        else chain = chain.then(() => answer(message));
      });
      return bootFor(current);
    },
  });
  if (started.status === 'already-running') return started;

  try { writeFileSync(path.join(options.storeDir, PID_FILE), String(process.pid)); } catch { /* the pid file is a convenience for cleanup */ }

  // Standalone start: with a config persisted by an earlier desktop connection, open the store now.
  const startup = (async (): Promise<void> => {
    stored = readAgentConfig(options.storeDir);
    if (stored && !openPromise) openPromise = open(stored);
    await openPromise?.catch(() => undefined);
  })();

  const close = async (): Promise<void> => {
    // Close the store cleanly (checkpoint) unless a shutdown request already did.
    const current = await openPromise?.catch(() => null);
    current?.notify?.stop();
    current?.capture?.stop();
    current?.replica?.stop();
    current?.standby?.stop();
    current?.hub?.collab.stop();
    current?.sync?.stop();
    current?.hub?.manager.stop();
    if (current && !current.server.closed) await current.server.handle({ id: 0, method: 'store.shutdown', params: {} }).catch(() => undefined);
    try { rmSync(path.join(options.storeDir, PID_FILE), { force: true }); } catch { /* ignore */ }
    await started.close();
  };

  async function finish(): Promise<void> {
    if (exiting) return;
    exiting = true;
    await close();
    options.onExit(0);
  }

  return { status: 'listening', endpoint: started.endpoint, close, shutdown: finish, startup };
}
