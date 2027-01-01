import type { SaveSphereReplicaPreview } from '@dude-devtools/contracts/hub';
import { MobileHubError } from '../hub/types';
import type { SqlDatabase } from '../storage/sql';
import type { BlobFileStore } from './file-store';
import type { PdfLayerHub } from './pdf-host/controller';
import { createMobileReplicaHubPort, type MobileDeviceCaller, type MobileReplicaHubPort } from './hub-port';
import { reportNotifyEvents } from './notify-report';
import { createMobileReplica, type MobileReplica } from './replica';
import { expoVaultClipboard, globalVaultTimers } from './vault/clipboard';
import { createVaultController, type VaultClipboard, type VaultController, type VaultTimers } from './vault/controller';
import { createVaultHubPort } from './vault/hub-port';
import { expoVaultFiles } from './vault/device-files';
import type { VaultDeviceFiles } from './vault/files';
import { createPhoneOwnerController, type PhoneOwnerController, type PhoneOwnerPort } from './owner/phone-owner';
import type { SaveSummary } from './save-state';
import { createMobileReplicaEngine, type MobileReplicaEngine, type ReplicaSyncStatus } from './sync-engine';
import { ReplicaError } from './types';
import type { ReplicaStateView, ReplicaUsage } from './types';

/**
 * The Android SaveSphere runtime (32-SS2, Milestone 880, PD-171, PD-174): the one object a screen reaches the replica, the sync engine and the owner's choices through, and the
 * one place that decides what the copy belongs to. It is built once per opened workbench over the shared `dude-devtools-mobile.db` and the blob file store; `DurableWorkbench` calls
 * `attach` whenever its enrollment or session changes and hands the engine to the sync driver. Nothing here runs in the background and nothing here holds a credential: the
 * Hub port reaches the device session through `attach`.
 *
 * Rules kept here:
 * - **The category is the owner's switch** (`categoryOn`, persisted in the workbench `metadata` table as `savesphere_category`). The Hub gates every replica route, `enable`
 *   included, on the device's own last state report of it, so turning it on flushes a report before the Hub is asked anything.
 * - **The copy belongs to one Hub.** `attach` stores the enrollment's environment, device and Hub instance as `savesphere_binding`; a different one, or no enrollment at all
 *   (disconnected, standalone), wipes the replica rows and every blob file, as the desktop Agent does on authority loss (unsent local edits go with it: the owner left that Hub).
 * - **Turning off keeps the copy** (`turnOff`); deleting it is `deleteLocalCopy`, which refuses while unsent edits exist unless the owner discards them.
 */

const CATEGORY_KEY = 'savesphere_category';
const BINDING_KEY = 'savesphere_binding';

export interface SaveSphereBinding {
  readonly environmentId: string;
  readonly deviceId: string;
  readonly hubInstanceId: string;
}

/** The key/value store the runtime persists its two keys in (the workbench `metadata` table in production). */
export interface RuntimeMeta {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export function sqlMetadata(db: SqlDatabase): RuntimeMeta {
  return {
    async read(key) { return (await db.first<{ value: string }>('SELECT value FROM metadata WHERE key = ?', key))?.value ?? null; },
    async write(key, value) { await db.run('INSERT INTO metadata(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value); },
    async remove(key) { await db.run('DELETE FROM metadata WHERE key = ?', key); },
  };
}

/** What the driver lends the runtime while it exists. */
export interface DriverHooks {
  /** Sends the category state to the Hub now (`MobileSyncDriver.flushReplicaConsent`). */
  flushConsent(): Promise<void>;
  /** Asks for a foreground round (a no-op while the app is in the background). */
  syncNow(): Promise<void>;
}

export interface SaveSphereSnapshot {
  /** A device session for the enrolled Hub exists. */
  readonly connected: boolean;
  readonly categoryOn: boolean;
  readonly state: ReplicaStateView;
  readonly usage: ReplicaUsage;
  readonly save: SaveSummary;
  readonly last: ReplicaSyncStatus | null;
  readonly running: boolean;
  readonly hasLocalCopy: boolean;
}

export interface SaveSphereRuntime {
  /** Sends the alarm module's refusals and exact-alarm choice, and the handwriting model answer, to the Hub's audit (Milestones 1090 and 1113); quiet when it cannot, and retried next time. */
  reportNotifications(status: { readonly deniedCount: number; readonly exactOptIn: boolean; readonly handwritingConsent?: unknown }): Promise<void>;
  /** The online-only vault session (Milestone 884, PD-177). It holds a short-lived token in memory and nothing on disk; the replica never sees it. */
  readonly vault: VaultController;
  /** The owner sign-in (Milestone 1082, PD-283): 15-minute owner tokens in memory, for sharing, comments and the Copilot. */
  readonly owner: PhoneOwnerController;
  readonly replica: MobileReplica;
  readonly files: BlobFileStore;
  /** The sync engine while a device session exists, else null. The same instance across `attach` calls, so its last run survives a session change. */
  engine(): MobileReplicaEngine | null;
  categoryOn(): Promise<boolean>;
  snapshot(): Promise<SaveSphereSnapshot>;
  /**
   * The device session the capture drain uploads through (32-SS3, Milestone 902 part C) with this device's id, or null while no enrollment exists. Captures use the device token and
   * the device's `savesphere` category report, like the replica; this adds no credential of its own and the caller never keeps the session.
   */
  captureHub(): { readonly caller: MobileDeviceCaller; readonly deviceId: string } | null;
  /** The two Hub calls the annotation layer of a PDF needs the first time it is opened on this device (32-SS4, Milestone 979): register it and pull its state. Null while no device session exists. */
  annotationHub(): PdfLayerHub | null;
  /** Called by the workbench after every enrollment or session change. `null`: no enrollment (disconnected or standalone). Returns the engine for the driver, or null. */
  attach(target: { session: MobileDeviceCaller; binding: SaveSphereBinding } | null): Promise<MobileReplicaEngine | null>;
  bindDriver(hooks: DriverHooks | null): void;
  /** Category on, the Hub told, the replica enabled, then what a first sync would copy (writes nothing and downloads nothing). */
  beginEnable(): Promise<SaveSphereReplicaPreview>;
  refreshPreview(budgetBytes: number): Promise<SaveSphereReplicaPreview>;
  /** The owner's confirmation: budget and consent are recorded on the Hub, then here; the download starts with the next foreground round. */
  confirm(budgetBytes: number): Promise<void>;
  setBudget(budgetBytes: number): Promise<void>;
  /** "Turn off, keep local copy": stops syncing, tells the Hub, keeps every row and file. */
  turnOff(): Promise<void>;
  /** "Delete local copy": refuses with `pending-changes` while unsent edits exist unless `discardPending`. Also turns the category off. */
  deleteLocalCopy(options?: { discardPending?: boolean }): Promise<void>;
  /** Fires on any change to the category, the replica rows, the engine or the binding. */
  subscribe(listener: () => void): () => void;
}

export interface SaveSphereRuntimeOptions {
  readonly db: SqlDatabase;
  readonly files: BlobFileStore;
  readonly meta?: RuntimeMeta;
  readonly now?: () => Date;
  readonly newId?: () => string;
  /** Test seams of the vault controller; production uses expo-clipboard and the global timers. */
  readonly vaultClipboard?: VaultClipboard;
  readonly vaultTimers?: VaultTimers;
  readonly vaultFiles?: VaultDeviceFiles;
  /** The native owner sign-in; absent off a phone. */
  readonly phoneOwner?: PhoneOwnerPort;
}

const bindingOf = (value: SaveSphereBinding): string => JSON.stringify([value.environmentId, value.deviceId, value.hubInstanceId]);

export function createSaveSphereRuntime(options: SaveSphereRuntimeOptions): SaveSphereRuntime {
  const meta = options.meta ?? sqlMetadata(options.db);
  const replica = createMobileReplica({ db: options.db, now: options.now, newId: options.newId, blobFiles: options.files });
  const listeners = new Set<() => void>();
  const emit = (): void => { for (const listener of listeners) { try { listener(); } catch { /* a listener never breaks the runtime */ } } };
  replica.onChange(emit);

  let session: MobileDeviceCaller | null = null;
  let boundDeviceId: string | null = null;
  let driver: DriverHooks | null = null;
  let on: boolean | null = null;
  // The Hub port reaches whichever session is attached now; the engine therefore outlives a session change.
  const hub: MobileReplicaHubPort = createMobileReplicaHubPort({
    withToken: (fn, callOptions) => {
      if (session === null) return Promise.reject(new MobileHubError('not-enrolled', 'This device is not connected to a Hub.'));
      return session.withToken(fn, callOptions);
    },
  });
  const vault = createVaultController({
    hub: createVaultHubPort(() => session), now: () => (options.now?.() ?? new Date()).getTime(), clipboard: options.vaultClipboard ?? expoVaultClipboard, timers: options.vaultTimers ?? globalVaultTimers, files: options.vaultFiles ?? expoVaultFiles,
  });
  const owner = createPhoneOwnerController({ port: options.phoneOwner, session: () => session, now: () => (options.now?.() ?? new Date()).getTime() });
  /** The binding the vault token belongs to: another Hub or device, or none, drops the token at once. */
  let vaultBinding: string | null | undefined;
  const categoryOn = async (): Promise<boolean> => (on ??= (await meta.read(CATEGORY_KEY)) === 'on');
  const engine = createMobileReplicaEngine({ replica, hub, files: options.files, consent: categoryOn, now: options.now });

  const setCategory = async (value: boolean): Promise<void> => {
    on = value;
    if (!value) vault.setAvailability({ enrolled: false });
    if (value) await meta.write(CATEGORY_KEY, 'on'); else await meta.remove(CATEGORY_KEY);
    emit();
  };
  const requireEngine = (): MobileReplicaEngine => {
    if (session === null) throw new MobileHubError('not-enrolled', 'Connect this device to your Hub first.');
    return engine;
  };
  const wipe = async (): Promise<void> => {
    await replica.reset({ discardPending: true });
    await options.files.deleteAll();
    await meta.remove(BINDING_KEY);
    await setCategory(false);
  };

  return {
    vault,
    owner,
    replica,
    files: options.files,
    engine: () => (session === null ? null : engine),
    annotationHub: () => session === null ? null : {
      ensureAnnotationLayer: (itemId, attachmentId) => session!.withToken((api, token) => api.saveSphereReplicaEnsureAnnotationLayer(token, itemId, attachmentId), { authRetryOn403: false }),
      getDoc: (itemId, docId) => hub.getDoc(itemId, docId),
    },
    captureHub: () => (session === null || boundDeviceId === null ? null : { caller: session, deviceId: boundDeviceId }),
    categoryOn,
    async reportNotifications(status) {
      const current = session;
      if (current === null || !(await categoryOn())) return;
      try {
        await reportNotifyEvents(status, meta, (event) => current.withToken((api, token) => api.saveSphereNotifyClientEvent(token, event), { authRetryOn403: false }));
      } catch { /* offline or refused: nothing is marked reported, so the next foreground sends it again */ }
    },
    async snapshot() {
      const [state, usage, save, counts] = await Promise.all([replica.state(), replica.usage(), replica.saveSummary(), replica.counts()]);
      return {
        connected: session !== null, categoryOn: await categoryOn(), state, usage, save, last: engine.lastStatus(), running: engine.isRunning(),
        hasLocalCopy: counts.items > 0 || state.enabled || state.feedSeq > 0,
      };
    },
    async attach(target) {
      session = target === null ? null : target.session;
      boundDeviceId = target === null ? null : target.binding.deviceId;
      const bindingKey = target === null ? null : bindingOf(target.binding);
      if (vaultBinding !== undefined && vaultBinding !== bindingKey) { await vault.lock(); owner.drop(); }
      vaultBinding = bindingKey;
      vault.setAvailability({ connected: target !== null });
      const stored = await meta.read(BINDING_KEY);
      if (target === null) {
        // No enrollment: the copy of a Hub this device left is not kept (a first boot with nothing stored does nothing).
        if (stored !== null) await wipe();
        emit();
        return null;
      }
      const wanted = bindingOf(target.binding);
      if (stored !== null && stored !== wanted) await wipe();
      if (stored !== wanted) await meta.write(BINDING_KEY, wanted);
      emit();
      return engine;
    },
    bindDriver(hooks) { driver = hooks; },
    async beginEnable() {
      const ready = requireEngine();
      await setCategory(true);
      // The Hub learns the device's consent from its last state report: it must have gone out before `enable`.
      await driver?.flushConsent();
      await ready.enable();
      return ready.preview();
    },
    refreshPreview: (budgetBytes) => requireEngine().preview(budgetBytes),
    async confirm(budgetBytes) {
      await requireEngine().confirm(budgetBytes);
      void driver?.syncNow().catch(() => undefined);
    },
    async setBudget(budgetBytes) {
      requireEngine();
      await hub.setBudget(budgetBytes);
      await replica.setBudget(budgetBytes);
      void driver?.syncNow().catch(() => undefined);
    },
    async turnOff() {
      if (session !== null) { try { await hub.disable(); } catch { /* the Hub reads consent per request; the next enable tells it */ } }
      await replica.markDisabled();
      await setCategory(false);
      try { await driver?.flushConsent(); } catch { /* reported with the next round */ }
    },
    async deleteLocalCopy(deleteOptions = {}) {
      const discard = deleteOptions.discardPending === true;
      if (!discard && await replica.hasPendingChanges()) throw new ReplicaError('pending-changes', 'Some local changes have not reached the Hub yet; sync first or discard them.');
      if (session !== null) { try { await hub.disable(); } catch { /* best effort: the Hub is told on the next enable */ } }
      await replica.reset({ discardPending: discard });
      await options.files.deleteAll();
      await setCategory(false);
      try { await driver?.flushConsent(); } catch { /* reported with the next round */ }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
