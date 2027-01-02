import type { AuditListResponse, SecurityAlertsResponse, ReachabilityEchoResponse, ConfirmPreview, DeviceInfo, DeviceListResponse, OkResponse, PairingCodeResponse, RecoveryCodesResponse, SessionListResponse, SyncSummary, HubDiagnosticsReport, BackupStatusResponse, PresenceActivity, PresenceResponse, OwnerViewTopic, HubJobsResponse, HubNotificationsResponse, HubNotificationPreferences, MarkNotificationsReadRequest, NotificationEventData, CollabRoom, CollabRoomsResponse, KeepCollabRoomResponse, CollabDocumentsResponse, CollabHistoryResponse, CollabSnapshotResponse, CollabRestoreResponse, SaveSphereTrashSummary, SaveSpherePurgePreview, SaveSpherePurgeResponse } from "../../hub/index.js";
import type { LlmChatRequest, LlmChatResult } from "./llm-chat.model.js";
import type { DesktopSampleWorkbenchBridge } from "./sample-workbench-bridge.model.js";
import type { SnapshotDiff, SnapshotHeader } from "../../fs/snapshot-diff.js";
import type { CaptureExistingPreview, CaptureImportResult, ChangeEvent, FolderCaptureStatus, FolderWatchSettings, FolderWatchState, StartAtLoginSuggestion, TimelineQuery, WatchedFolder, WatchedFolderStatus } from "../../fs/watch-types.js";
import type { ApplyResult, FsJobEvent, FsJobRequest, FsResult, JournalEntry, MutationSettings, PickedFile, PickedSavePath, PlanPreview, RememberedFolder, SavePathRequest } from "../../fs/fs-types.js";
import type { PwshStatus, SysMethodMap, SysReadMethod, SysResult, SysStreamEvent } from "../../system/system-types.js";
import type { ScheduledTaskDetail, ScheduledTaskSummary } from "../../system/task-types.js";
import type { StartupProgramsResult } from "../../system/startup-types.js";
import type { InstalledSoftware } from "../../system/software-types.js";
import type { WindowsCapability, WindowsFeature } from "../../system/feature-types.js";
import type { SysApplyResult, SysJournalEntry, SysMutationSettings, SysMutResult, SysPlanPreview, SysPlanRequest, SysSnapshot, SysSnapshotHeader, SysSnapshotKind } from "../../system/sys-mutation-types.js";
import type { AgentAppliedChange, AgentDiagnostics, AgentStandbyStatus, CollabRefusalReason, CollabRelayFrame, CollabRelayState, AgentHistoryRecord, AgentNetworkRun, AgentStandalonePreview, AgentSyncStatus, FirstSyncChoice, FirstSyncPreview, QuarantinedOpExport, QuarantinedOpView, SyncCategoryFlags, SyncConflictChoice, SyncConflictView } from "../../device-store/agent-protocol.js";
import type { HubProvisioningResponse, HubTunnelDashboard, SyncCategory } from "../../hub/index.js";
import type { SaveSphereAgentMethodMap, SaveSphereLocalChange, SaveSphereLocalStatus } from "../../device-store/savesphere-agent.js";
import type { CaptureAgentMethodMap, CaptureDraftParams, CaptureStatus } from "../../device-store/capture-agent.js";
import type { OwnerOp, OwnerOpParams, OwnerOpResult } from "../../device-store/owner-bridge.js";
import type { DeviceStoreBoot, DeviceStoreDevice, EntityCommit, EntityCommitResult, KvMutation, QuarantinePreviewResult, ResetApplyResult, ResetKind, ResetPreviewOptions, ResetPreviewResult, StoreHealth } from "../../device-store/device-store.model.js";
import type { NetworkRequest, NetworkJobEvent, NetworkStartResult, NetworkPrepareResult, WatchEntry, WatchSettings, WatchState, WatchResult } from "../../core/platform/network-types.js";
export interface NativeStat {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly isSymbolicLink: boolean;
  readonly size: number;
  readonly mtimeMs: number;
}

export type NativeFsResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export interface DesktopPreferences {
  closeToTray: boolean;
  launchMinimized: boolean;
  startupDestination: 'deck' | 'workspace';
  preferredDisplayId: number | null;
  rememberWindowBounds: boolean;
  updateMode: 'auto-download' | 'notify' | 'manual';
  notifyUpdates: boolean;
  notifyCollaboration: boolean;
  /** Which Hub notification kinds raise an OS notification on this desktop (PD-110); device-local, every kind off by default. */
  hubNotifications: HubNotificationPreferences;
}

export type DesktopOpenItem =
  | { readonly kind: 'file'; readonly path: string; readonly name: string; readonly extension: string; readonly text: string }
  | { readonly kind: 'directory'; readonly path: string; readonly name: string }
  | { readonly kind: 'error'; readonly path: string; readonly message: string };

export type StoreRecordResult = { readonly ok: true } | { readonly ok: false; readonly error: string };
export type StoreRecordAddResult = { readonly ok: true; readonly evicted: number } | { readonly ok: false; readonly error: string };

/** Result envelope of every `window.dude.hub` call: the main process never throws across the bridge. */
export type DesktopHubResult<T> = { readonly ok: true; readonly result: T } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string; readonly retryAfterMs?: number } };

export interface DesktopHubStatus {
  readonly enrollmentState: 'standalone' | 'enrolled' | 'revoked';
  readonly hubUrl: string | null;
  readonly environmentId: string | null;
  readonly hubInstanceId: string | null;
  readonly hubVersion: string | null;
  /** Whether the Hub answered its last reachability check; null when never checked or not enrolled. */
  readonly reachable: boolean | null;
  /** The agent's connection state when enrolled (richer than `reachable`); absent from older hosts and Hub-served builds. */
  readonly connection?: 'connecting' | 'online' | 'offline' | 'incompatible' | 'untrusted-tls' | 'authority-changed';
  /** Set with `connection: 'authority-changed'`: why this device stopped trusting the Hub it answered (PD-073). */
  readonly authority?: { readonly reason: 'transferred' | 'instance-changed' | 'epoch-lower'; readonly hubInstanceId: string | null; readonly epoch: number | null } | null;
  /** The last connection error text, when there is one. */
  readonly lastError?: string | null;
  readonly lastContactAt?: string | null;
  /** Whether the Hub trusts this device for owner recovery; null/absent until known. */
  readonly recoveryTrusted?: boolean | null;
  /** How this device verifies the Hub: `pinned` (leaf key pin, the default; absent from older hosts) or `public-ca` (public CA chain for `trustDomain`; Cloudflare Tunnel, Milestone 838). */
  readonly trustMode?: 'pinned' | 'public-ca';
  readonly trustDomain?: string | null;
  /** What the Hub's last hello offered when it differs from this device's trust; information only, never applied without `reconnect` + `trustChange`. */
  readonly trustOffer?: { readonly mode: 'pinned' | 'public-ca'; readonly domain: string | null } | null;
}
/** Preview of installing the Hub's local-CA root into the current user's Trusted Root store (Windows only). Nothing changes until `installRootCertificate(confirmToken)`. */
export type DesktopRootCertificatePreview =
  | { readonly available: false; readonly reason: 'not-local-ca' | 'unsupported-platform' }
  | { readonly available: true; readonly fingerprint: string; readonly subject: string; readonly notAfter: string; readonly confirmToken: string };
export interface DesktopHubProbe {
  readonly found: boolean;
  readonly port: number | null;
  readonly hubInstanceId: string | null;
  readonly hubVersion: string | null;
  readonly bootstrapped: boolean | null;
}
export interface DesktopHubEnrollment {
  readonly deviceId: string;
  readonly environmentId: string;
  readonly hubInstanceId: string;
  readonly hubUrl: string;
}
export interface DesktopHubOwnerStatus {
  readonly signedIn: boolean;
  readonly ownerDisplayName: string | null;
  /** The hard expiry of the owner session; null when signed out. */
  readonly expiresAt: string | null;
}

/** What the desktop knows about the Hub on this machine (installed by the DUDE-DevTools installer or by `dude-devtools-hub service install`). */
export interface DesktopLocalHubInfo {
  /** `dude-devtools-hub.exe` found in the Hub install directory. */
  readonly installed: boolean;
  readonly installDir: string | null;
  /** The Hub answered on 127.0.0.1. */
  readonly found: boolean;
  readonly bootstrapped: boolean | null;
  /** The installed Hub's version: the running Hub's public hello, else the value its installer recorded. */
  readonly hubVersion: string | null;
  /** The Hub version bundled in this packaged desktop build; null in dev builds or when the build ships no Hub. */
  readonly bundledHubVersion: string | null;
  /** installed and a bundled Hub is newer than the installed one. */
  readonly updateAvailable: boolean;
}
export interface DesktopLocalHubSetupRequest {
  readonly environmentName: string;
  readonly ownerDisplayName: string;
  readonly password: string;
}
export interface DesktopLocalHubSetupResult {
  /** Shown to the user once; the Hub keeps only hashes. */
  readonly recoveryCodes: readonly string[];
  readonly status: DesktopHubStatus;
  /** Set when the Hub was set up but pairing this device or signing in failed afterwards. */
  readonly followUpError?: { readonly code: string; readonly message: string };
}
export interface DesktopLocalHubUpdateResult {
  readonly fromVersion: string | null;
  readonly toVersion: string | null;
}

/**
 * The Hub maintenance steps of the same elevated session (Milestone 1118). A destructive step is a `*-preview` then the step itself with the preview's
 * confirmation, which the app holds. The folder of `maint-add-folder` is the one picked in the native dialog, never part of a request.
 */
export type DesktopHubMaintenanceRequest =
  | EachStep<'maint-status' | 'maint-backup-now' | 'maint-drill' | 'maint-passphrase-preview' | 'maint-schedule-off' | 'maint-cleanup-preview' | 'maint-restart' | 'maint-stop-preview'>
  | EachStep<'maint-add-folder', { readonly passphrase: string }>
  | EachStep<'maint-verify' | 'maint-remove-preview' | 'maint-prune-preview', { readonly destination: string }>
  | EachStep<'maint-remove' | 'maint-prune', { readonly destination: string; readonly confirmToken: string }>
  | EachStep<'maint-passphrase', { readonly confirmToken: string; readonly passphrase: string }>
  | EachStep<'maint-cleanup' | 'maint-stop', { readonly confirmToken: string }>
  | EachStep<'maint-schedule', { readonly intervalHours: number }>
  | EachStep<'maint-unblock', { readonly ip: string }>;
/** One union member per step, so `Extract<DesktopProvisionRequest, { step: S }>` finds each. */
type EachStep<S extends string, P extends object = object> = S extends string ? { readonly step: S } & Readonly<P> : never;

/** The Windows service of the Hub installed on this computer, read without elevation. */
export type DesktopHubServiceState = 'running' | 'stopped' | 'starting' | 'stopping' | 'paused' | 'not-installed' | 'unknown';
export interface DesktopHubBackupDestination {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly location: string | null;
  readonly lastSuccessAt: string | null;
  readonly lastVerifiedAt: string | null;
  readonly lastDrillAt: string | null;
  readonly lastDrillOutcome: string | null;
  readonly lastError: string | null;
}
export interface DesktopHubMaintenanceStatus {
  readonly service: DesktopHubServiceState;
  /** Each part is null when it could not be read (a stopped Hub, or a refusal). */
  readonly destinations: readonly DesktopHubBackupDestination[] | null;
  readonly schedule: { readonly intervalHours: number | null; readonly lastAt: string | null; readonly lastOk: boolean | null } | null;
  readonly blocks: readonly { readonly ip: string; readonly blockedUntil: string; readonly reason: string }[] | null;
}
export interface DesktopHubOutcome { readonly destination: string; readonly outcome: 'ok' | 'failed' | 'skipped'; readonly reason: string | null }
export type DesktopHubMaintenancePreview<S> = DesktopProvisionConfirmation & { readonly summary: S };

/**
 * The desktop Hub provisioning wizard (32-SS1, Milestone 853, PD-153). Main UAC-elevates ONE `dude-devtools-hub provision` session (a named pipe the app
 * creates, so no secret is ever an argument, an environment variable or a file) and serves the wizard's closed steps through it. The renderer
 * never supplies a path, a command or an admin method: `provisionStep` takes one of the shapes below and main validates it. Exposure-widening
 * and machine-setting steps are two steps (`*-preview`, then `*-apply` with the preview's confirmation; the tunnel apply also needs the exact
 * typed phrase). A secret field (`connectorToken`, `clientSecret`, `passphrase`) is forwarded to the session and dropped; nothing returns it.
 * Error codes: `unsupported-platform`, `busy`, `not-installed`, `elevation-cancelled`, `elevation-failed`, `session-failed`, `no-session`,
 * `stale-preview`, `unknown-operation`, `refused`, `bad-request`, `forbidden`, `unavailable`, and the Hub's own codes (`hub-not-running`, ...).
 */
export type DesktopProvisionRequest =
  | { readonly step: 'status' }
  | { readonly step: 'provision' }
  | { readonly step: 'tunnel-preview'; readonly hostname: string; readonly acceptUnverifiedReachability: boolean }
  | { readonly step: 'tunnel-apply'; readonly hostname: string; readonly confirmToken: string; readonly acknowledgement: string; readonly acceptUnverifiedReachability: boolean; readonly connectorToken?: string }
  | { readonly step: 'oidc'; readonly clientId: string; readonly clientSecret: string; readonly redirectOrigin: string }
  | { readonly step: 'power-preview' }
  | { readonly step: 'tunnel-off-preview' }
  | { readonly step: 'tunnel-off'; readonly confirmToken: string; readonly forgetToken: boolean }
  | { readonly step: 'power-revert-preview' }
  | { readonly step: 'power-revert'; readonly confirmToken: string }
  | { readonly step: 'standby-revoke-preview' }
  | { readonly step: 'standby-revoke'; readonly confirmToken: string }
  | {
    readonly step: 's3-destination'; readonly endpoint: string; readonly region: string; readonly bucket: string; readonly prefix?: string;
    readonly accessKeyId: string; readonly secretAccessKey: string; readonly passphrase: string; readonly intervalHours: number;
  }
  | { readonly step: 'power-apply'; readonly confirmToken: string }
  /** The backup folder is the one the user picked in the native dialog (`provisionChooseBackupFolder`); it is never part of a request. */
  | { readonly step: 'backup'; readonly passphrase: string; readonly intervalHours: number }
  | { readonly step: 'standby-preview' }
  | { readonly step: 'standby-apply'; readonly confirmToken: string }
  | { readonly step: 'restart' }
  | DesktopHubMaintenanceRequest;
export type DesktopProvisionStepId = DesktopProvisionRequest['step'];

export interface DesktopProvisionConfirmation {
  /** The single-use, 60-second handle of the preview; the matching apply spends it. */
  readonly confirmToken: string;
  readonly expiresAt: string;
  readonly consequenceClass: readonly string[];
}
export interface DesktopProvisionStatus {
  readonly provisioning: HubProvisioningResponse;
  readonly tunnel: { readonly configured: boolean; readonly hostname: string | null; readonly state: string | null; readonly tokenPresent: boolean; readonly supported: boolean } | null;
  readonly power: { readonly verdict: string | null; readonly sleepAcMinutes: number | null; readonly hibernateAcMinutes: number | null; readonly applied: boolean } | null;
  readonly backup: { readonly configured: boolean; readonly intervalHours: number | null; readonly destinations: number; readonly keyPresent: boolean } | null;
  /** This desktop's own device id (from the Device Agent), for the standby grant; null when this desktop is not enrolled. */
  readonly deviceId: string | null;
}
export interface DesktopProvisionTunnelPreview extends DesktopProvisionConfirmation {
  readonly hostname: string;
  /** The exact phrase the user must type before the apply. */
  readonly requiredPhrase: string;
  readonly dashboard: HubTunnelDashboard;
  /** The Cloudflare dashboard values as owner-readable lines (the single source in `@dude-devtools/contracts/hub`). */
  readonly dashboardLines: readonly string[];
  readonly disclosure: readonly string[];
  readonly warnings: readonly { readonly id: string; readonly reason: string; readonly fix: string }[];
  readonly needsConnectorToken: boolean;
}
export interface DesktopProvisionPowerPreview extends DesktopProvisionConfirmation {
  readonly summary: {
    readonly scope: string;
    readonly before: { readonly sleepAcMinutes: number | null; readonly hibernateAcMinutes: number | null };
    readonly after: { readonly sleepAcMinutes: number | null; readonly hibernateAcMinutes: number | null };
    readonly commands: readonly string[];
    readonly why: string;
    readonly revertWith: string | null;
  };
}
export interface DesktopProvisionStandbyPreview extends DesktopProvisionConfirmation {
  readonly summary: { readonly deviceId: string; readonly displayName: string | null; readonly alreadyGranted: boolean; readonly repositories: number; readonly serves: string };
}
export interface DesktopProvisionResultMap {
  readonly status: DesktopProvisionStatus;
  readonly provision: { readonly report: HubProvisioningResponse; readonly created: readonly string[]; readonly restartRequired: boolean; readonly failed: readonly string[] };
  readonly 'tunnel-preview': DesktopProvisionTunnelPreview;
  readonly 'tunnel-apply': { readonly hostname: string; readonly warnings: readonly string[]; readonly restartRequired: boolean };
  readonly oidc: { readonly configured: boolean; readonly redirectOrigin: string | null; readonly restartRequired: boolean };
  readonly 'power-preview': DesktopProvisionPowerPreview;
  readonly 'power-apply': { readonly verdict: string | null; readonly commands: readonly string[] };
  readonly backup: { readonly configured: boolean; readonly intervalHours: number; readonly destinations: number; readonly destinationAdded: boolean };
  readonly 'standby-preview': DesktopProvisionStandbyPreview;
  readonly 'standby-apply': { readonly granted: boolean; readonly renewed: boolean };
  readonly restart: { readonly restarted: boolean };
  readonly 'tunnel-off-preview': DesktopProvisionConfirmation & { readonly hostname: string; readonly note: string; readonly returnsToPrivateMode: boolean };
  readonly 'tunnel-off': { readonly restartRequired: boolean };
  readonly 'power-revert-preview': DesktopProvisionPowerPreview;
  readonly 'power-revert': { readonly verdict: string | null; readonly commands: readonly string[] };
  readonly 'standby-revoke-preview': DesktopProvisionConfirmation & { readonly summary: { readonly deviceId: string; readonly displayName: string | null; readonly effect: string } };
  readonly 'standby-revoke': { readonly revoked: boolean };
  readonly 's3-destination': { readonly configured: boolean; readonly intervalHours: number; readonly destinations: number; readonly destinationAdded: boolean };
  readonly 'maint-status': DesktopHubMaintenanceStatus;
  readonly 'maint-add-folder': { readonly added: boolean; readonly adopted: boolean };
  readonly 'maint-verify': { readonly ok: boolean; readonly backupId: string | null };
  readonly 'maint-remove-preview': DesktopHubMaintenancePreview<{ readonly label: string; readonly last: boolean; readonly turnsOffSchedule: boolean; readonly note: string }>;
  readonly 'maint-remove': { readonly removed: boolean; readonly scheduleOff: boolean };
  readonly 'maint-backup-now': { readonly results: readonly DesktopHubOutcome[] };
  readonly 'maint-drill': { readonly results: readonly DesktopHubOutcome[] };
  readonly 'maint-prune-preview': DesktopHubMaintenancePreview<{ readonly keep: number; readonly remove: number; readonly bytes: number }>;
  readonly 'maint-prune': { readonly manifests: number; readonly bytes: number; readonly kept: number };
  readonly 'maint-passphrase-preview': DesktopHubMaintenancePreview<{ readonly destinations: readonly string[]; readonly note: string; readonly passphraseWarning: string }>;
  readonly 'maint-passphrase': { readonly results: readonly DesktopHubOutcome[] };
  readonly 'maint-schedule': { readonly intervalHours: number | null };
  readonly 'maint-schedule-off': { readonly intervalHours: number | null };
  readonly 'maint-cleanup-preview': DesktopHubMaintenancePreview<{ readonly files: number; readonly bytes: number; readonly unreferencedForDays: number; readonly moreRemain: boolean }>;
  readonly 'maint-cleanup': { readonly deleted: number; readonly bytes: number; readonly moreRemain: boolean };
  readonly 'maint-unblock': { readonly cleared: boolean };
  readonly 'maint-restart': { readonly restarted: boolean };
  readonly 'maint-stop-preview': DesktopHubMaintenancePreview<Record<string, never>>;
  readonly 'maint-stop': { readonly stopped: boolean };
}
/** Pushed by main so the wizard can show the wait for the Windows administrator prompt and a session that ended by itself. */
export type DesktopProvisionProgress =
  | { readonly kind: 'session'; readonly state: 'waiting-for-administrator' | 'open' | 'closed'; readonly reason?: 'ended' | 'idle' | 'cancelled' | 'failed' | 'window-closed' }
  | { readonly kind: 'step'; readonly step: DesktopProvisionStepId; readonly state: 'running' | 'done' | 'failed' };

/**
 * Hub administration from the desktop shell. The main process holds the pinned-TLS transport and the owner
 * bearer session; the renderer never sees a Hub credential. Absent outside the desktop app.
 */
/**
 * Hub-live owner calls from the closed table `OWNER_BRIDGE_OPS` (32-SS6, Milestone 1081, PD-279), made with the signed-in owner session held on the Device Agent (`hub.ownerSignIn`). Errors are the closed
 * `OwnerFailureCode`s with fixed sentences: `offline` and `signed-out` / `session-expired` are states to show, and `step-up-required` means ask for the password, call `stepUp` and try again.
 */
export interface DesktopOwnerBridge {
  call<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<DesktopHubResult<OwnerOpResult<O>>>;
  stepUp(password: string): Promise<DesktopHubResult<{ readonly ok: true; readonly until: string }>>;
  /** Saves a flashcard deck (every deck with `deckId` null) to a file the owner picks in main's save dialog (32-SS6, Milestone 1102); `saved` is false when cancelled. Absent on older builds. */
  saveDeck?(request: { readonly format: 'apkg' | 'markdown' | 'csv'; readonly deckId: string | null; readonly name: string }): Promise<DesktopHubResult<{ readonly saved: boolean }>>;
}

export interface DesktopHubBridge {
  status(): Promise<DesktopHubResult<DesktopHubStatus>>;
  probeLocal(port?: number): Promise<DesktopHubResult<DesktopHubProbe>>;
  enroll(pairingString: string): Promise<DesktopHubResult<DesktopHubEnrollment>>;
  /**
   * Reconnects this ENROLLED device to a changed Hub (restored, moved or replaced; PD-073) with a new pairing code: same device, new key,
   * local data and pending changes kept, a recovery snapshot taken first. `acknowledged` must be `true` (main and the agent both refuse otherwise).
   * Error codes: `bad-request`, `not-enrolled`, `not-reconnectable` (healthy connection), `snapshot-failed`, enrollment codes (`pairing-rejected`,
   * `tls-pin-mismatch`, `hub-unreachable`, `incompatible`, ...).
   */
  reconnect(request: {
    readonly pairingString: string; readonly acknowledged: true;
    /** Required when the pairing string moves the device between trust modes or public domains (Milestone 838): exactly the string's `{ mode, domain }`. Error code `trust-change-unconfirmed` otherwise. */
    readonly trustChange?: { readonly mode: 'pinned' | 'public-ca'; readonly domain: string | null };
  }): Promise<DesktopHubResult<DesktopHubEnrollment>>;
  unenroll(force?: boolean): Promise<DesktopHubResult<{ readonly unenrolled: boolean; readonly hubNotified: boolean }>>;
  ownerStatus(): Promise<DesktopHubResult<DesktopHubOwnerStatus>>;
  ownerSignIn(password: string): Promise<DesktopHubResult<DesktopHubOwnerStatus>>;
  ownerSignOut(): Promise<DesktopHubResult<OkResponse>>;
  listDevices(): Promise<DesktopHubResult<DeviceListResponse>>;
  syncSummary(): Promise<DesktopHubResult<SyncSummary>>;
  /** Owner session required: who is online and what each opted-in device is showing (PD-108; held in Hub memory only). */
  presence(): Promise<DesktopHubResult<PresenceResponse>>;
  /** Owner session required (`owner-session-required`): the Hub's endpoint diagnostics report. View-only. */
  diagnostics(): Promise<DesktopHubResult<HubDiagnosticsReport>>;
  /** This device's own connection report (no owner session needed): state, pins, latency, clock skew, sync counts. */
  agentDiagnostics(): Promise<DesktopHubResult<AgentDiagnostics>>;
  /**
   * Device-side reachability probe: this device calls the Hub's echo route through the supplied PUBLIC origin (`https://name[:port]`),
   * authenticated with its device token. Error codes: `bad-request` (malformed address), `not-enrolled`, `untrusted-tls`, `hub-unreachable`, `hub-*`.
   */
  reachabilityEcho(publicUrl: string): Promise<DesktopHubResult<ReachabilityEchoResponse & { readonly rttMs: number }>>;
  /**
   * Creates a one-time pairing code. `options.reattachDeviceId` (a device id) binds it to a device row a Hub restore marked `needsRePair` (PD-072);
   * the code then only re-pairs that device (see `reconnect`). A Hub failure comes back as `hub-<code>` (an unknown id or a row not awaiting re-pair included).
   */
  createPairingCode(host?: string, options?: { readonly reattachDeviceId?: string }): Promise<DesktopHubResult<PairingCodeResponse>>;
  /** Owner session required: the Hub's backup state (view-only). A transferred Hub answers the distinct error code `hub-transferred`. */
  backupStatus(): Promise<DesktopHubResult<BackupStatusResponse>>;
  /** Owner session required: what of the Hub's platform is already set up (read-only, no administrator prompt). */
  provisioningStatus(): Promise<DesktopHubResult<HubProvisioningResponse>>;
  renameDevice(deviceId: string, displayName: string): Promise<DesktopHubResult<DeviceInfo>>;
  revokeDevicePreview(deviceId: string): Promise<DesktopHubResult<ConfirmPreview>>;
  revokeDevice(deviceId: string, confirmToken: string): Promise<DesktopHubResult<OkResponse>>;
  setRecoveryTrust(deviceId: string, password: string, trusted: boolean): Promise<DesktopHubResult<DeviceInfo>>;
  /** Owner session required: grants or revokes a desktop's notification-reader grant (PD-110). The Hub's 400 (browser row) and 409 (ended device) come back as `hub-*` codes. */
  setNotificationsAccess(deviceId: string, enabled: boolean): Promise<DesktopHubResult<DeviceInfo>>;
  listSessions(): Promise<DesktopHubResult<SessionListResponse>>;
  revokeSession(sessionId: string): Promise<DesktopHubResult<OkResponse>>;
  revokeAllPreview(): Promise<DesktopHubResult<ConfirmPreview>>;
  revokeAll(confirmToken: string): Promise<DesktopHubResult<OkResponse>>;
  listAudit(beforeSeq?: number): Promise<DesktopHubResult<AuditListResponse>>;
  listSecurityAlerts(): Promise<DesktopHubResult<SecurityAlertsResponse>>;
  markSecurityAlertsSeen(upToSeq: number): Promise<DesktopHubResult<OkResponse>>;
  recoveryCodesPreview(): Promise<DesktopHubResult<ConfirmPreview>>;
  regenerateRecoveryCodes(confirmToken: string): Promise<DesktopHubResult<RecoveryCodesResponse>>;
  changePassword(currentPassword: string, newPassword: string): Promise<DesktopHubResult<OkResponse>>;
  /** Owner session required: the Hub's background jobs (PD-112; view-only, there is no way to run one). */
  listJobs(): Promise<DesktopHubResult<HubJobsResponse>>;
  /**
   * The desktop purge of trashed SaveSphere items (32-SS5, Milestone 1044, PD-261). Owner session required: `owner-not-signed-in` (the desktop shows "Sign in to the
   * Hub to purge") or `owner-session-expired`. `saveSphereTrashSummary` reads. `saveSpherePurgePreview` deletes nothing and returns the Hub's counts, bytes and a
   * single-use 60-second `confirmToken` bound to the exact selection (`itemIds` absent: every purge-eligible item); `saveSpherePurge` sends the SAME selection with
   * that token (the Hub answers 409 `stale-preview` when the selection moved). Main adds `client: 'desktop'` itself.
   */
  saveSphereTrashSummary(): Promise<DesktopHubResult<SaveSphereTrashSummary>>;
  saveSpherePurgePreview(itemIds?: readonly string[]): Promise<DesktopHubResult<SaveSpherePurgePreview>>;
  saveSpherePurge(confirmToken: string, itemIds?: readonly string[]): Promise<DesktopHubResult<SaveSpherePurgeResponse>>;
  /**
   * The Hub's notifications (PD-109), newest first. The agent reads them with the owner's session when the owner is signed in on this desktop and
   * otherwise with this device's token, which the Hub accepts only after the owner granted this device notification access (PD-110). Error codes:
   * `notifications-unavailable` (neither), `not-enrolled`, `unavailable`, `hub-*`.
   */
  listNotifications(): Promise<DesktopHubResult<HubNotificationsResponse>>;
  /** Marks the listed notifications (or all of them) read. Same credential and error codes as `listNotifications`. */
  markNotificationsRead(target: MarkNotificationsReadRequest): Promise<DesktopHubResult<OkResponse>>;
  /** Hides one notification. Same credential and error codes as `listNotifications`. */
  dismissNotification(id: string): Promise<DesktopHubResult<OkResponse>>;
  /**
   * Markdown Workspace Hub rooms and kept documents (PD-104), always with this device's token. Keeping, listing and deleting kept documents
   * need the Markdown documents sync category on for this device (`hub-forbidden` otherwise). Error codes: `not-enrolled`, `unavailable`, `hub-*`.
   */
  listCollabRooms(): Promise<DesktopHubResult<CollabRoomsResponse>>;
  createCollabRoom(name: string): Promise<DesktopHubResult<CollabRoom>>;
  keepCollabRoom(roomId: string, title: string): Promise<DesktopHubResult<KeepCollabRoomResponse>>;
  listCollabDocuments(): Promise<DesktopHubResult<CollabDocumentsResponse>>;
  deleteCollabDocument(id: string): Promise<DesktopHubResult<OkResponse>>;
  /**
   * Document history (PD-105) of a persisted collaborative document (`kind:id`, never a room), always with this device's token: the snapshots newest first,
   * one snapshot's record payload, and a restore (a forward edit; the Hub snapshots the current state first). Each needs the document's sync category on for
   * this device (`hub-forbidden` otherwise). Error codes: `not-enrolled`, `unavailable`, `hub-*`.
   */
  listCollabHistory(doc: string): Promise<DesktopHubResult<CollabHistoryResponse>>;
  getCollabSnapshot(snapshotId: string): Promise<DesktopHubResult<CollabSnapshotResponse>>;
  restoreCollabSnapshot(snapshotId: string): Promise<DesktopHubResult<CollabRestoreResponse>>;
  /**
   * Device-assisted owner recovery (PD-029), from a recovery-trusted device only. Main runs the Windows Hello (CredUI
   * fallback) presence check first; error codes: `not-verified`, `unavailable`, `busy`, `not-trusted`,
   * `owner-recovery-failed`, `hub-*`. The caller must have completed its own two-step confirm before calling.
   */
  recoverOwner(newPassword: string): Promise<DesktopHubResult<OkResponse>>;
  /** The Hub on this machine: installed, running, bootstrapped, version, and whether a bundled update is available. */
  localHubInfo(): Promise<DesktopHubResult<DesktopLocalHubInfo>>;
  /**
   * First-run setup of the installed Hub: main UAC-elevates `dude-devtools-hub setup-token --deliver-to`, the agent consumes the
   * hand-off, bootstraps, pairs this device and signs the owner in. The setup token never reaches the renderer. Error
   * codes: `unsupported-platform`, `busy`, `not-installed`, `elevation-cancelled`, `elevation-failed`, `setup-token-failed`,
   * `handoff-missing`, `handoff-expired`, `already-bootstrapped`, `tls-pin-mismatch`, `hub-*`.
   */
  setupLocalHub(request: DesktopLocalHubSetupRequest): Promise<DesktopHubResult<DesktopLocalHubSetupResult>>;
  /** Updates the installed Hub from the Hub bundled in this build (UAC-elevated). Codes also include `unsupported-in-dev`, `no-update`, `update-failed`. */
  updateLocalHub(): Promise<DesktopHubResult<DesktopLocalHubUpdateResult>>;
  /** The installed Hub's Windows service state, without elevation (Milestone 1118). */
  hubServiceState?(): Promise<DesktopHubResult<{ readonly state: DesktopHubServiceState }>>;
  /** Starts a stopped Hub service: its own UAC-elevated command. Codes also include `start-failed`. */
  startHubService?(): Promise<DesktopHubResult<{ readonly state: DesktopHubServiceState }>>;
  /** Opens the enrolled Hub's own web page in the default browser. Takes no URL: main resolves it and only opens `https:`. Codes: `not-enrolled`, `invalid-url`. */
  openWeb(): Promise<DesktopHubResult<{ readonly ok: true }>>;
  /** Step 1: fetches the Hub's public root over the pinned channel and returns its SHA-256 fingerprint plus a 60-second single-use token. Changes nothing. */
  rootCertificatePreview(): Promise<DesktopHubResult<DesktopRootCertificatePreview>>;
  /** Step 2: adds the previewed root to the CURRENT USER's Trusted Root store (`certutil -user`; Windows shows its own prompt). Codes: `stale-preview`, `expired`, `install-failed`, `unsupported-platform`. */
  installRootCertificate(confirmToken: string): Promise<DesktopHubResult<{ readonly installed: true }>>;
  /**
   * Provisioning wizard (Milestone 853): opens the ONE elevated `dude-devtools-hub provision` session (Windows asks for administrator permission) and
   * returns the status it read. Needs an installed, running Hub that has an owner.
   */
  provisionOpen(): Promise<DesktopHubResult<DesktopProvisionStatus>>;
  /** One wizard step through the open session (see `DesktopProvisionRequest`). */
  provisionStep<S extends DesktopProvisionStepId>(request: Extract<DesktopProvisionRequest, { readonly step: S }>): Promise<DesktopHubResult<DesktopProvisionResultMap[S]>>;
  /** Shows the native folder dialog for the backup destination; main keeps the path (the renderer only gets it to display). `canceled` keeps the previous choice. */
  provisionChooseBackupFolder(): Promise<DesktopHubResult<{ readonly canceled: boolean; readonly folder: string | null }>>;
  /** Ends the elevated session (secrets and pending confirmations are dropped). Safe to call when none is open. */
  provisionClose(): Promise<DesktopHubResult<{ readonly closed: boolean }>>;
  /** Progress and session-state pushes of the wizard. Returns the unsubscribe function. */
  onProvisionProgress(callback: (progress: DesktopProvisionProgress) => void): () => void;
  /** Pushed by main whenever the Device Agent's Hub connection state changes. Returns the unsubscribe function. */
  onStatusChanged(callback: (status: DesktopHubStatus) => void): () => void;
  /**
   * Pushed by main when the Hub says an owner admin view changed (PD-113): the topic only, never content; the page refetches what it
   * shows. Fires only while the Agent holds a protocol-3 Hub connection. Returns the unsubscribe function.
   */
  onViewChanged(callback: (topic: OwnerViewTopic) => void): () => void;
  /**
   * Pushed by main when the Hub created a notification this desktop may read (owner signed in here, or this device holds the notification grant):
   * id, kind, severity and title only. Returns the unsubscribe function.
   */
  onNotification(callback: (notification: NotificationEventData) => void): () => void;
  /** Pushed by main when the user clicks an OS notification it raised for a Hub notification (PD-110): the shell opens the bell panel. No payload. Returns the unsubscribe function. */
  onOpenNotifications(callback: () => void): () => void;
}

/** Sync state and actions served by the Device Agent (Phase 31D). Same `{ ok, result | error }` envelope as the Hub bridge; main validates every argument. */
export interface DesktopSyncBridge {
  status(): Promise<DesktopHubResult<AgentSyncStatus>>;
  setCategories(categories: SyncCategoryFlags): Promise<DesktopHubResult<AgentSyncStatus>>;
  setPaused(paused: boolean): Promise<DesktopHubResult<AgentSyncStatus>>;
  syncNow(): Promise<DesktopHubResult<AgentSyncStatus>>;
  listConflicts(): Promise<DesktopHubResult<readonly SyncConflictView[]>>;
  resolveConflict(id: number, choice: SyncConflictChoice): Promise<DesktopHubResult<{ readonly ok: true; readonly changes: readonly AgentAppliedChange[] } | { readonly ok: false; readonly error: string }>>;
  listQuarantined(): Promise<DesktopHubResult<readonly QuarantinedOpView[]>>;
  /** Omit `opIds` to retry every quarantined op. */
  retryQuarantined(opIds?: readonly string[]): Promise<DesktopHubResult<{ readonly retried: number }>>;
  discardQuarantinedPreview(opId: string): Promise<DesktopHubResult<ConfirmPreview>>;
  discardQuarantined(opId: string, confirmToken: string): Promise<DesktopHubResult<{ readonly ok: true }>>;
  exportQuarantined(): Promise<DesktopHubResult<readonly QuarantinedOpExport[]>>;
  firstSyncPreview(): Promise<DesktopHubResult<FirstSyncPreview>>;
  firstSyncApply(choices: Partial<Record<SyncCategory, FirstSyncChoice>>, digest: string, confirmToken?: string): Promise<DesktopHubResult<AgentSyncStatus>>;
  standalonePreview(): Promise<DesktopHubResult<AgentStandalonePreview>>;
  standaloneApply(confirmToken: string, digest: string): Promise<DesktopHubResult<AgentSyncStatus>>;
  /** Pushed by main whenever the sync status changes. Returns the unsubscribe function. */
  onStatusChanged(callback: (status: AgentSyncStatus) => void): () => void;
  /** Pushed after remote changes (or a conflict resolution) were written locally, so the renderer can refresh its copies. */
  onApplied(callback: (changes: readonly AgentAppliedChange[]) => void): () => void;
}

/**
 * Presence (PD-108): tells the Device Agent what this window is showing so it can share it with the Hub. Main accepts only a
 * valid `PresenceActivity` or null (clear), only from this window, and the renderer calls it only while
 * `__device__:presenceShareActivity` is on. Codes: `bad-request`, `forbidden`, `unavailable`.
 */
export interface DesktopPresenceBridge {
  setActivity(activity: PresenceActivity | null): Promise<DesktopHubResult<{ readonly ok: true }>>;
}

/**
 * Hub collaboration relay (PD-106): the renderer keeps the Y.Doc and the editor binding; the Device Agent holds the pinned collaboration socket
 * and main passes opaque frames between them (a control frame as JSON `text`, a binary frame as `base64`). Main accepts calls only from this window,
 * caps every frame (`COLLAB_MAX_CONTROL_BYTES` / `COLLAB_MAX_FRAME_BYTES`) and relays only `subscribe`/`unsubscribe` controls; hello and heartbeat
 * belong to the Agent. `open` answers `{ ok: false, reason }` (`CollabRefusalReason`) when the Agent will not hold a socket now; `send` while the
 * socket is not welcomed is dropped. Result codes: `bad-request`, `forbidden`, `unavailable`, `collab-not-open`.
 */
export interface DesktopCollabHubBridge {
  open(): Promise<DesktopHubResult<{ readonly ok: true } | { readonly ok: false; readonly reason: CollabRefusalReason; readonly message: string }>>;
  send(frame: CollabRelayFrame): Promise<DesktopHubResult<{ readonly ok: true }>>;
  close(): Promise<DesktopHubResult<{ readonly ok: true }>>;
  /** A Hub frame, in wire order. Returns the unsubscribe function. */
  onFrame(callback: (frame: CollabRelayFrame) => void): () => void;
  /** The relay's state: connecting, open, or closed (with `willRetry` telling whether the Agent reconnects by itself). Returns the unsubscribe function. */
  onState(callback: (state: CollabRelayState) => void): () => void;
}

/**
 * Warm standby (32-SS1, Milestone 849, PD-151): this desktop's Device Agent pulls the Hub's ENCRYPTED backup repositories into a folder the user
 * picks, once the Hub owner granted it (`dude-devtools-hub standby grant <deviceId>` on the Hub). The renderer only reads the status, asks for a run now,
 * and asks main to show the folder dialog (main, not the renderer, supplies the path to the Agent). Codes: `forbidden`, `unavailable`,
 * `not-configured`, `not-enrolled`, `folder-unavailable`, `invalid-params`.
 */
export interface DesktopStandbyBridge {
  status(): Promise<DesktopHubResult<AgentStandbyStatus>>;
  pullNow(): Promise<DesktopHubResult<AgentStandbyStatus>>;
  /** Shows the native folder dialog; `canceled` leaves the configuration as it was. */
  chooseFolder(): Promise<DesktopHubResult<{ readonly canceled: boolean; readonly status: AgentStandbyStatus }>>;
}

type SaveSphereCall<M extends keyof SaveSphereAgentMethodMap> = Promise<DesktopHubResult<SaveSphereAgentMethodMap[M]['result']>>;
type SaveSphereParams<M extends keyof SaveSphereAgentMethodMap> = SaveSphereAgentMethodMap[M]['params'];

/**
 * The desktop SaveSphere replica (32-SS2, Milestone 878, PD-169, PD-171): everything is served by the Device Agent's `savesphere-replica.db` and answers
 * with no Hub reachable. Same `{ ok, result | error }` envelope as the sync bridge; main parses every argument with `SAVESPHERE_METHODS` before the Agent
 * sees it (a method with parameters takes exactly ONE plain object; the argument may be left out when all its fields are optional). Update bytes are
 * opaque base64 (at most 256 KiB per update); the renderer builds the Y.Doc from `readDoc` and writes back with `appendDocUpdate`.
 * Codes: `bad-request`, `forbidden`, `unavailable` (no Agent), `category-off`, `not-enabled`, `consent-required`, `not-found`, `pending-changes`,
 * `update-too-large`, `too-large`, `blob-unavailable`, `invalid`, `vault-type`, `hub-unreachable`, `hub-*`.
 */
export interface DesktopSaveSphereBridge {
  status(): SaveSphereCall<'savesphere.status'>;
  /** The `savesphere` sync category must already be on (`sync.setCategories`). Answers the first-sync preview; nothing downloads before `confirm`. */
  enable(params?: SaveSphereParams<'savesphere.enable'>): SaveSphereCall<'savesphere.enable'>;
  confirm(params?: SaveSphereParams<'savesphere.confirm'>): SaveSphereCall<'savesphere.confirm'>;
  /** Stops replicating and turns the category off; keeps the local copy. */
  disable(): SaveSphereCall<'savesphere.disable'>;
  /** Deletes the local copy; `pending-changes` while edits have not reached the Hub unless `discardPending`. */
  wipe(params?: SaveSphereParams<'savesphere.wipe'>): SaveSphereCall<'savesphere.wipe'>;
  getBudget(): SaveSphereCall<'savesphere.budget.get'>;
  setBudget(params: SaveSphereParams<'savesphere.budget.set'>): SaveSphereCall<'savesphere.budget.set'>;
  syncNow(): SaveSphereCall<'savesphere.syncNow'>;
  listItems(params?: SaveSphereParams<'savesphere.items.list'>): SaveSphereCall<'savesphere.items.list'>;
  getItem(params: SaveSphereParams<'savesphere.items.get'>): SaveSphereCall<'savesphere.items.get'>;
  searchItems(params: SaveSphereParams<'savesphere.items.search'>): SaveSphereCall<'savesphere.items.search'>;
  listNeedsReview(params?: SaveSphereParams<'savesphere.items.needsReview'>): SaveSphereCall<'savesphere.items.needsReview'>;
  listTags(): SaveSphereCall<'savesphere.tags.list'>;
  listCollections(params?: SaveSphereParams<'savesphere.collections.list'>): SaveSphereCall<'savesphere.collections.list'>;
  /**
   * Views, saved searches, smart collections and ad hoc queries (32-SS5, Milestone 1013, PD-246), evaluated on this device with the same compiler and formula engine as the Hub: a collection's members (a smart
   * collection's saved search, read-only, at most 5,000), the views and saved searches themselves, and their evaluation (`hub-only` for hybrid or semantic search, `invalid-query`, `not-found`).
   * Optional ONLY so a renderer fake built before Milestone 1013 still compiles; the real preload always provides every one.
   */
  listCollectionMembers?(params: SaveSphereParams<'savesphere.collections.members'>): SaveSphereCall<'savesphere.collections.members'>;
  countCollectionMembers?(): SaveSphereCall<'savesphere.collections.counts'>;
  listViews?(params?: SaveSphereParams<'savesphere.views.list'>): SaveSphereCall<'savesphere.views.list'>;
  listSavedSearches?(params?: SaveSphereParams<'savesphere.savedSearches.list'>): SaveSphereCall<'savesphere.savedSearches.list'>;
  evaluateView?(params: SaveSphereParams<'savesphere.views.evaluate'>): SaveSphereCall<'savesphere.views.evaluate'>;
  evaluateSavedSearch?(params: SaveSphereParams<'savesphere.savedSearches.evaluate'>): SaveSphereCall<'savesphere.savedSearches.evaluate'>;
  evaluateQuery?(params: SaveSphereParams<'savesphere.query.evaluate'>): SaveSphereCall<'savesphere.query.evaluate'>;
  /**
   * Structure on this device (32-SS5, Milestone 1021, PD-247 to PD-250): property edits, task completion and skip, reminders, the journal and flashcard reviews are written locally with their outbox operation in one
   * transaction, and the reads mirror the Hub's routes over the local rows (decks and queue without card sides: the renderer reads the item's document). Refusals are closed codes (`invalid-value`, `unknown-property`,
   * `computed-property`, `already-finished`, `not-recurring`, `series-over`, `invalid-time`, `unchanged`, `derived`, `invalid-date`, `nothing-to-undo`, `not-synced`, `not-found`).
   * Optional ONLY so a renderer fake built before Milestone 1021 still compiles; the real preload always provides every one.
   */
  listItemTypes?(params?: SaveSphereParams<'savesphere.types.list'>): SaveSphereCall<'savesphere.types.list'>;
  listPropertyDefs?(params: SaveSphereParams<'savesphere.properties.defs'>): SaveSphereCall<'savesphere.properties.defs'>;
  listItemProperties?(params: SaveSphereParams<'savesphere.properties.list'>): SaveSphereCall<'savesphere.properties.list'>;
  setProperty?(params: SaveSphereParams<'savesphere.properties.set'>): SaveSphereCall<'savesphere.properties.set'>;
  clearProperty?(params: SaveSphereParams<'savesphere.properties.clear'>): SaveSphereCall<'savesphere.properties.clear'>;
  completeTask?(params: SaveSphereParams<'savesphere.tasks.complete'>): SaveSphereCall<'savesphere.tasks.complete'>;
  undoCompleteTask?(params: SaveSphereParams<'savesphere.tasks.undoComplete'>): SaveSphereCall<'savesphere.tasks.undoComplete'>;
  skipTask?(params: SaveSphereParams<'savesphere.tasks.skip'>): SaveSphereCall<'savesphere.tasks.skip'>;
  undoSkipTask?(params: SaveSphereParams<'savesphere.tasks.undoSkip'>): SaveSphereCall<'savesphere.tasks.undoSkip'>;
  taskAgenda?(params?: SaveSphereParams<'savesphere.tasks.agenda'>): SaveSphereCall<'savesphere.tasks.agenda'>;
  listTaskCompletions?(params: SaveSphereParams<'savesphere.tasks.completions'>): SaveSphereCall<'savesphere.tasks.completions'>;
  createReminder?(params: SaveSphereParams<'savesphere.reminders.create'>): SaveSphereCall<'savesphere.reminders.create'>;
  updateReminder?(params: SaveSphereParams<'savesphere.reminders.update'>): SaveSphereCall<'savesphere.reminders.update'>;
  deleteReminder?(params: SaveSphereParams<'savesphere.reminders.delete'>): SaveSphereCall<'savesphere.reminders.delete'>;
  listReminders?(params?: SaveSphereParams<'savesphere.reminders.list'>): SaveSphereCall<'savesphere.reminders.list'>;
  dueReminders?(): SaveSphereCall<'savesphere.reminders.due'>;
  openJournal?(params: SaveSphereParams<'savesphere.journal.open'>): SaveSphereCall<'savesphere.journal.open'>;
  listJournalEntries?(params: SaveSphereParams<'savesphere.journal.entries'>): SaveSphereCall<'savesphere.journal.entries'>;
  journalOnThisDay?(params: SaveSphereParams<'savesphere.journal.onThisDay'>): SaveSphereCall<'savesphere.journal.onThisDay'>;
  listDecks?(params?: SaveSphereParams<'savesphere.cards.decks'>): SaveSphereCall<'savesphere.cards.decks'>;
  cardQueue?(params?: SaveSphereParams<'savesphere.cards.queue'>): SaveSphereCall<'savesphere.cards.queue'>;
  reviewCard?(params: SaveSphereParams<'savesphere.cards.review'>): SaveSphereCall<'savesphere.cards.review'>;
  undoCardReview?(params: SaveSphereParams<'savesphere.cards.undoReview'>): SaveSphereCall<'savesphere.cards.undoReview'>;
  /** The owner's resurfacing choice for an item (32-SS6, Milestone 1080): written on this device and queued for the Hub. */
  setResurface?(params: SaveSphereParams<'savesphere.resurface.set'>): SaveSphereCall<'savesphere.resurface.set'>;
  /** Comments and share marks from this device's copy (32-SS6, Milestone 1081): writes work offline and are queued for the Hub. Optional only for renderer fakes built before it. */
  listComments?(params: SaveSphereParams<'savesphere.comments.list'>): SaveSphereCall<'savesphere.comments.list'>;
  createComment?(params: SaveSphereParams<'savesphere.comments.create'>): SaveSphereCall<'savesphere.comments.create'>;
  replyToComment?(params: SaveSphereParams<'savesphere.comments.reply'>): SaveSphereCall<'savesphere.comments.reply'>;
  resolveComment?(params: SaveSphereParams<'savesphere.comments.setResolved'>): SaveSphereCall<'savesphere.comments.setResolved'>;
  editComment?(params: SaveSphereParams<'savesphere.comments.edit'>): SaveSphereCall<'savesphere.comments.edit'>;
  deleteComment?(params: SaveSphereParams<'savesphere.comments.delete'>): SaveSphereCall<'savesphere.comments.delete'>;
  /**
   * Notebook, link, attachment authoring and "mark reviewed" (32-SS6, Milestone 1100). The replica ones work offline and queue for the Hub; adding a file needs the Hub. `uploadAttachmentPiece` takes the
   * dropped or chosen `File` (the preload resolves its path; the renderer never names one) and uploads about 16 MiB per call. Optional only for renderer fakes built before it.
   */
  uploadAttachmentPiece?(file: unknown, uploadId?: string): Promise<DesktopHubResult<{ readonly uploadId: string; readonly receivedBytes: number; readonly totalBytes: number; readonly done: boolean; readonly sha256: string | null }>>;
  addAttachment?(params: SaveSphereParams<'savesphere.attachments.add'>): SaveSphereCall<'savesphere.attachments.add'>;
  resolveReview?(params: SaveSphereParams<'savesphere.items.resolveReview'>): SaveSphereCall<'savesphere.items.resolveReview'>;
  createCollection?(params: SaveSphereParams<'savesphere.collections.create'>): SaveSphereCall<'savesphere.collections.create'>;
  updateCollection?(params: SaveSphereParams<'savesphere.collections.update'>): SaveSphereCall<'savesphere.collections.update'>;
  setCollectionTrashed?(params: SaveSphereParams<'savesphere.collections.setTrashed'>): SaveSphereCall<'savesphere.collections.setTrashed'>;
  createLink?(params: SaveSphereParams<'savesphere.links.create'>): SaveSphereCall<'savesphere.links.create'>;
  updateLink?(params: SaveSphereParams<'savesphere.links.update'>): SaveSphereCall<'savesphere.links.update'>;
  removeLink?(params: SaveSphereParams<'savesphere.links.remove'>): SaveSphereCall<'savesphere.links.remove'>;
  listShareMarks?(params: SaveSphereParams<'savesphere.marks.list'>): SaveSphereCall<'savesphere.marks.list'>;
  /**
   * The inbox on this device (32-SS5, Milestone 1022, PD-261): the list, the counts and the per-item triage (file, tag, archive, trash, done, snooze, unsnooze, return, convert to a new task) over the replica, with the
   * existing outbox operations queued for the Hub. Optional ONLY so a renderer fake built before Milestone 1022 still compiles; the real preload always provides every one.
   */
  listInbox?(params?: SaveSphereParams<'savesphere.inbox.list'>): SaveSphereCall<'savesphere.inbox.list'>;
  inboxCount?(): SaveSphereCall<'savesphere.inbox.count'>;
  triageInbox?(params: SaveSphereParams<'savesphere.inbox.triage'>): SaveSphereCall<'savesphere.inbox.triage'>;
  listLinks(params: SaveSphereParams<'savesphere.links.list'>): SaveSphereCall<'savesphere.links.list'>;
  /** The graph over this device's copy (32-SS6, Milestone 1103). Optional: a preload before it has no graph. */
  graphLocal?(params: SaveSphereParams<'savesphere.graph.local'>): SaveSphereCall<'savesphere.graph.local'>;
  graphGlobal?(params: SaveSphereParams<'savesphere.graph.global'>): SaveSphereCall<'savesphere.graph.global'>;
  listBacklinks(params: SaveSphereParams<'savesphere.backlinks.list'>): SaveSphereCall<'savesphere.backlinks.list'>;
  listAttachments(params: SaveSphereParams<'savesphere.attachments.list'>): SaveSphereCall<'savesphere.attachments.list'>;
  createItem(params?: SaveSphereParams<'savesphere.items.create'>): SaveSphereCall<'savesphere.items.create'>;
  ensureAnnotationLayer?(params: SaveSphereParams<'savesphere.annotations.ensure'>): SaveSphereCall<'savesphere.annotations.ensure'>;
  editItem(params: SaveSphereParams<'savesphere.items.edit'>): SaveSphereCall<'savesphere.items.edit'>;
  trashItem(params: SaveSphereParams<'savesphere.items.trash'>): SaveSphereCall<'savesphere.items.trash'>;
  restoreItem(params: SaveSphereParams<'savesphere.items.restore'>): SaveSphereCall<'savesphere.items.restore'>;
  readDoc(params: SaveSphereParams<'savesphere.doc.read'>): SaveSphereCall<'savesphere.doc.read'>;
  appendDocUpdate(params: SaveSphereParams<'savesphere.doc.append'>): SaveSphereCall<'savesphere.doc.append'>;
  setDerived(params: SaveSphereParams<'savesphere.doc.setDerived'>): SaveSphereCall<'savesphere.doc.setDerived'>;
  listStaleDerived(): SaveSphereCall<'savesphere.doc.stale'>;
  getSaveStates(params?: SaveSphereParams<'savesphere.saveStates'>): SaveSphereCall<'savesphere.saveStates'>;
  listOps(params?: SaveSphereParams<'savesphere.ops.list'>): SaveSphereCall<'savesphere.ops.list'>;
  dismissOp(params: SaveSphereParams<'savesphere.ops.dismiss'>): SaveSphereCall<'savesphere.ops.dismiss'>;
  readAttachment(params: SaveSphereParams<'savesphere.attachments.read'>): SaveSphereCall<'savesphere.attachments.read'>;
  /**
   * Desktop reminder toasts (32-SS5, Milestone 1040, PD-260): whether the system lets this device show them, how many it refused and when one last went out (`notifyStatus`), and the PATH a clicked toast asks the app
   * to open (`onNotifyOpen`, already validated by main; the renderer validates it again before it navigates). Optional ONLY so a renderer fake built before Milestone 1040 still compiles; the real preload provides both.
   */
  notifyStatus?(): SaveSphereCall<'savesphere.notify.status'>;
  onNotifyOpen?(callback: (path: string) => void): () => void;
  /** Pushed whenever the replica's status changes (a run starts or ends, the category flips, the budget moves). Returns the unsubscribe function. */
  onStatusChanged(callback: (status: SaveSphereLocalStatus) => void): () => void;
  /** Pushed when rows or documents changed (ids only); `source: 'sync'` means the Hub changed them. Returns the unsubscribe function. */
  onChanged(callback: (change: SaveSphereLocalChange) => void): () => void;
}

type CaptureCall<M extends keyof CaptureAgentMethodMap> = Promise<DesktopHubResult<CaptureAgentMethodMap[M]['result']>>;

/**
 * The desktop capture queue for the main window (32-SS3, Milestone 901, PD-184, PD-188): a capture is written to the Device Agent's durable queue and acknowledged locally
 * (`locally-saved`) before any network call; the Agent uploads files and posts the envelope with the device credential when it can. The renderer NEVER supplies a path:
 * `submit` takes the dropped `File` objects and the preload resolves each one with `webUtils.getPathForFile` (a `File` cannot be forged), then main re-validates every path. Same
 * `{ ok, result | error }` envelope and parse-before-Agent rule as `DesktopSaveSphereBridge`. Codes: `bad-request`, `forbidden`, `unavailable`, `empty`, `too-large`, `file-unreadable`,
 * `queue-full`, `confirmation-required`, `not-found`.
 */
export interface DesktopCaptureBridge {
  /** Channel `drop` for a drop on the DUDE-DevTools window, `quick` for a capture box. `files` are the dropped `File` objects; folders and non-files are refused by main. */
  submit(draft: Omit<CaptureDraftParams, 'paths'>, files?: readonly unknown[]): CaptureCall<'capture.submit'>;
  list(params?: CaptureAgentMethodMap['capture.list']['params']): CaptureCall<'capture.list'>;
  retry(params: CaptureAgentMethodMap['capture.retry']['params']): CaptureCall<'capture.retry'>;
  /** Needs `confirmed: true`; the caller shows the two-step first. */
  discard(params: CaptureAgentMethodMap['capture.discard']['params']): CaptureCall<'capture.discard'>;
  status(): CaptureCall<'capture.status'>;
  /** Pushed when counts, the blocked reason or the retry schedule changed. Returns the unsubscribe function. */
  onChanged(callback: (status: CaptureStatus) => void): () => void;
}

/** The global quick-capture hotkey as the main window's Settings sees it. `registered: false` with an `error` is a conflict (another app owns the shortcut) or an invalid accelerator. */
export interface DesktopQuickCaptureHotkey {
  readonly accelerator: string | null;
  readonly registered: boolean;
  readonly error: 'registration-failed' | 'invalid-accelerator' | null;
}

export interface DesktopQuickCaptureBridge {
  /** Summons the quick-capture window (the palette command and the tray do the same in main). */
  open(): Promise<VoidResult>;
  getHotkey(): Promise<DesktopQuickCaptureHotkey>;
  /** `null` turns the hotkey off. A conflict answers `registration-failed` and keeps the previous binding. */
  setHotkey(accelerator: string | null): Promise<VoidResult>;
}

/** What a folder review found (counts and a few relative paths as data; never file text). `token` is single use, valid for a minute, and bound to the asking window. */
export interface DesktopFolderImportPreview {
  readonly token: string;
  readonly expiresAt: string;
  readonly folderName: string;
  readonly files: number;
  readonly bytes: number;
  readonly noteFiles: number;
  readonly skippedTooLarge: number;
  readonly skippedOther: number;
  readonly truncated: boolean;
  readonly samples: readonly string[];
  readonly consequence: 'remote-write';
}

export interface DesktopFolderImportStarted {
  readonly runId: string;
  readonly sourceKind: string;
  readonly state: string;
  readonly files: number;
  readonly bytes: number;
  readonly skipped: number;
}

/**
 * Folder import for the main window (32-SS3, Milestone 913; PD-197): READ-ONLY on the folder. `previewFolder` takes the `rootPath` that `fs.pickDirectory` returned (the native picker is the only way a path is
 * granted) and counts files without sending anything; `startFolder` takes that review's token, zips the folder into a temporary archive, has the Device Agent upload it with the owner session and
 * stages a `folder-markdown` import run, which the owner then reviews and commits on the Hub's web screen. Codes: `bad-request`, `forbidden`, `folder-unreadable`, `empty`, `confirmation-required`, `busy`,
 * `owner-not-signed-in`, `owner-session-expired`, `not-enrolled`, `hub-refused`, `hub-unreachable`, `archive-failed`, `unavailable`.
 */
export interface DesktopSaveSphereImportBridge {
  previewFolder(rootPath: string): Promise<DesktopHubResult<DesktopFolderImportPreview>>;
  startFolder(token: string): Promise<DesktopHubResult<DesktopFolderImportStarted>>;
}

/**
 * The standing Markdown mirror grant for the main window (32-SS3, Milestone 919 part B, PD-195). Same `{ ok, result | error }` envelope as the other SaveSphere bridges; every channel is sender-checked in main and
 * validated strictly BEFORE anything runs. The renderer never supplies a path except the `rootPath` that `fs.pickDirectory` returned (the native picker is the only way a folder is granted); it never sees
 * a journal row, a file name main chose or a file's text. A grant is a previewed two-step action of class `filesystem-write`: `preview` counts and writes nothing and returns a single-use, 60 second token bound
 * to this window and to the counted result; only `confirm` with that token creates (or, for a folder that already has a grant, changes the notebooks of) the grant. `revoke` only reduces authority and is one
 * step. Codes: `bad-request`, `forbidden`, `unavailable`, `not-granted`, `folder-unusable`, `overlap`, `empty`, `confirmation-required`, `not-found`, `too-large`, `replica-unavailable`.
 */
export type DesktopMirrorScope = { readonly all: true } | { readonly all?: false; readonly notebookIds: readonly string[] };

export interface DesktopMirrorGrantPreview {
  readonly token: string;
  readonly expiresAt: string;
  readonly folderName: string;
  /** True when the folder already has a grant and this preview would change its notebooks (a new confirmation is needed). */
  readonly change: boolean;
  readonly scope: DesktopMirrorScope;
  readonly notebookCount: number;
  /** Up to twenty notebook names in scope, as data. */
  readonly notebookNames: readonly string[];
  /** Items that would be written: notes, bookmarks and canvases in scope (a canvas is two files, its SVG and its JSON sidecar). */
  readonly files: number;
  readonly notes: number;
  readonly bookmarks: number;
  /** Canvases in scope (Milestone 990); absent from a Hub-less or older preview. */
  readonly canvases?: number;
  /** File items are not mirrored yet. */
  readonly fileItems: number;
  /** Planned files whose path already exists in the folder (they are never overwritten: a conflict copy is written instead). */
  readonly collisions: number;
  /** How many planned paths were checked for a collision (all of them unless the library is very large). */
  readonly collisionsChecked: number;
  /** Items whose file name needed a longer ID suffix because two titles collided. */
  readonly lengthenedNames: number;
  /** Items whose notebook folders were left out because the path would be too long. */
  readonly flattened: number;
  /** Ten sample relative paths, as data. */
  readonly samples: readonly string[];
  readonly truncated: boolean;
  readonly consequence: 'filesystem-write';
}

export type DesktopMirrorPhase = 'catching-up' | 'idle' | 'unavailable';
export type DesktopMirrorErrorCode = 'folder-unavailable' | 'replica-unavailable' | 'agent-unavailable' | 'write-failed' | 'recycle-unavailable';

export interface DesktopMirrorIncomingStatus {
  readonly phase: 'off' | 'scanning' | 'watching' | 'unavailable';
  /** Changes seen and waiting to settle or to be applied. */
  readonly pending: number;
  readonly lastScanAt: string | null;
  readonly progress: { readonly done: number; readonly total: number | null } | null;
  readonly lastError: 'folder-unavailable' | 'agent-unavailable' | 'scan-failed' | null;
}

export interface DesktopMirrorGrantStatus {
  readonly grantId: string;
  readonly folderName: string;
  readonly scope: DesktopMirrorScope;
  readonly grantedAt: string;
  readonly phase: DesktopMirrorPhase;
  readonly folderAvailable: boolean;
  readonly written: number;
  readonly needsAttention: number;
  readonly recycled: number;
  readonly released: number;
  /** Milestone 920: items moved to the SaveSphere trash because their file was deleted on disk. */
  readonly gone: number;
  /** Milestone 920: items with an unresolved conflict (a `(conflict ...)` copy was written beside the file; the file and the item were not changed). */
  readonly conflicts: number;
  /** Milestone 920: files over the 2 MiB document rule that were seen and never applied (new files and changed ones). */
  readonly tooLarge: number;
  /** Milestone 920: the incoming side (the watcher and the catch-up scan). */
  readonly incoming: DesktopMirrorIncomingStatus;
  readonly lastWrittenAt: string | null;
  readonly initialSync: { readonly done: boolean; readonly processed: number; readonly total: number | null };
  /** The device is a Work device (PD-193): notes written to the folder are work data. */
  readonly workDevice: boolean;
  readonly lastError: DesktopMirrorErrorCode | null;
}

export interface DesktopMirrorStatus {
  readonly grants: readonly DesktopMirrorGrantStatus[];
}

export interface DesktopMirrorPushNotebook { readonly id: string; readonly name: string; readonly parentId: string | null }
export interface DesktopMirrorPushAttachment { readonly id: string; readonly sha256: string; readonly name: string; readonly size: number }
/** One SVG of an ink block or of an image's ink overlay (Milestone 969, PD-223), written READ-ONLY beside the note's file as `<file stem>.ink/<blockId>.svg`. */
export interface DesktopMirrorPushInkSidecar { readonly blockId: string; readonly svg: string }
/** The most sidecars one push may carry, and the largest SVG (in UTF-16 units) main writes. */
export const DESKTOP_MIRROR_INK_SIDECARS_MAX = 200;
export const DESKTOP_MIRROR_INK_SVG_MAX_CHARS = 4 * 1024 * 1024;

/**
 * The two read-only files of a canvas item (32-SS4, Milestone 990, PD-233): the deterministic SVG (`<title> [<id>].canvas.svg`) and the JSON sidecar (`<title> [<id>].canvas.json`), both built by the renderer from the replica's canvas document
 * (`canvasToSvg`, `canvasMirrorSidecarJson`). Main writes them and never reads an edit back: the next push puts the document's version back.
 */
export interface DesktopMirrorPushCanvas { readonly svg: string; readonly json: string }
/** The largest SVG and sidecar (in UTF-16 units) main writes for a canvas. */
export const DESKTOP_MIRROR_CANVAS_SVG_MAX_CHARS = 8 * 1024 * 1024;
export const DESKTOP_MIRROR_CANVAS_JSON_MAX_CHARS = 4 * 1024 * 1024;

/** One item as the renderer serializes it: `body` is `noteToMarkdown(doc)` WITHOUT front matter (main composes the file with the raw front matter it kept beside the document last time). */
export interface DesktopMirrorPushPayload {
  readonly itemId: string;
  readonly type: 'note' | 'bookmark' | 'canvas' | 'file';
  readonly title: string;
  readonly trashed: boolean;
  /** A note or bookmark: the Markdown. A canvas: empty (its files are in `canvas`). */
  readonly body: string;
  readonly tags: readonly string[];
  /** The chains of every notebook the item belongs to (each notebook with its ancestors), so main can plan the path and the scope. */
  readonly notebooks: readonly DesktopMirrorPushNotebook[];
  readonly collectionIds: readonly string[];
  readonly created: string;
  readonly updated: string;
  readonly url?: string | null;
  readonly attachments: readonly DesktopMirrorPushAttachment[];
  /** The SVG files of the note's ink blocks and image overlays; absent or empty for a note without ink. Read-only copies: main writes them, never reads an edit back. */
  readonly inkSidecars?: readonly DesktopMirrorPushInkSidecar[];
  /** A canvas item's two files (Milestone 990); required for a live canvas, absent for every other type and for a trashed canvas. */
  readonly canvas?: DesktopMirrorPushCanvas;
}

export type DesktopMirrorPushOutcome = 'written' | 'unchanged' | 'moved' | 'recycled' | 'released' | 'skipped' | 'needs-attention' | 'refused';
export interface DesktopMirrorPushResult {
  readonly grants: readonly { readonly grantId: string; readonly outcome: DesktopMirrorPushOutcome; readonly reason?: string }[];
}

export interface DesktopMirrorInitialBatch {
  /** The next item ids (in id order) that still need their first push for this grant; empty when `done`. */
  readonly itemIds: readonly string[];
  readonly processed: number;
  readonly total: number;
  readonly done: boolean;
}

/** The largest file text main sends to the renderer or applies (PD-204): a bigger file is recorded `too-large` and never applied. */
export const DESKTOP_MIRROR_INCOMING_TEXT_MAX_BYTES = 2 * 1024 * 1024;
export type DesktopMirrorIncomingKind = 'changed' | 'new' | 'renamed' | 'gone';
export type DesktopMirrorJournalStateName = 'written' | 'needs-attention' | 'recycled' | 'released' | 'gone';

/**
 * One change main saw in a mirrored folder (Milestone 920, PD-195 "Incoming"). Main watches, reads and journals; it has no Yjs, so the renderer decides what the change means and applies it, then answers
 * with the matching `DesktopMirrorIncomingResult`. `path` is relative to the granted folder (the NEW path of a rename). `fileText` is the whole file (never over 2 MiB) and is null for `gone`.
 * `baseBody` and `frontMatterRaw` are what the journal kept for the item (the merge base: the body the file and the item last agreed on).
 */
export interface DesktopMirrorIncomingEvent {
  readonly eventId: string;
  readonly grantId: string;
  readonly kind: DesktopMirrorIncomingKind;
  readonly path: string;
  readonly oldPath: string | null;
  readonly itemId: string | null;
  readonly journalState: DesktopMirrorJournalStateName | null;
  readonly fileText: string | null;
  readonly fileHash: string | null;
  readonly baseBody: string | null;
  readonly frontMatterRaw: string | null;
}

export type DesktopMirrorIncomingWarning = 'front-matter-refused';
export type DesktopMirrorIncomingRefusal = 'too-large' | 'not-note' | 'invalid' | 'unavailable';
/** What the renderer did with an event. `applied`/`created`: `base` is the file's body in the document's own form (blob links), `frontMatterRaw` the file's block when it parsed (null when it was refused or absent). */
export type DesktopMirrorIncomingResult =
  | { readonly eventId: string; readonly outcome: 'applied'; readonly itemId: string; readonly base: string; readonly frontMatterRaw: string | null; readonly warning?: DesktopMirrorIncomingWarning }
  | { readonly eventId: string; readonly outcome: 'created'; readonly itemId: string; readonly base: string; readonly frontMatterRaw: string | null; readonly warning?: DesktopMirrorIncomingWarning }
  | { readonly eventId: string; readonly outcome: 'trashed'; readonly itemId: string }
  | { readonly eventId: string; readonly outcome: 'conflict'; readonly itemId: string }
  | { readonly eventId: string; readonly outcome: 'ignored' }
  | { readonly eventId: string; readonly outcome: 'refused'; readonly reason: DesktopMirrorIncomingRefusal }
  | { readonly eventId: string; readonly outcome: 'retry' };

/** One item that needs attention, as data for the panel (never a sentence): the reason is a closed code and the paths are relative to the folder. */
export interface DesktopMirrorAttentionRow {
  readonly itemId: string;
  readonly path: string;
  readonly reason: string;
  readonly conflictPath: string | null;
  readonly at: string;
}

export interface DesktopMirrorBridge {
  status(): Promise<DesktopHubResult<DesktopMirrorStatus>>;
  /** Step one. `rootPath` is the folder `fs.pickDirectory` returned. Counts, writes nothing. */
  preview(params: { readonly rootPath: string; readonly scope: DesktopMirrorScope }): Promise<DesktopHubResult<DesktopMirrorGrantPreview>>;
  /** Step two: the single-use token of the preview. Creates the grant (or changes the notebooks of the folder's grant). */
  confirm(params: { readonly token: string }): Promise<DesktopHubResult<DesktopMirrorStatus>>;
  /** Stops mirroring this folder now. One step: it only removes authority; the files stay and nothing is deleted. */
  revoke(params: { readonly grantId: string }): Promise<DesktopHubResult<DesktopMirrorStatus>>;
  /** Hands one changed item to every active grant whose notebooks cover it. */
  pushItem(payload: DesktopMirrorPushPayload): Promise<DesktopHubResult<DesktopMirrorPushResult>>;
  /** The initial sync, driven by the renderer in bounded batches: `completedThrough` is the last id of the previous batch that was pushed (it moves the cursor kept in the journal), `restart` begins a new pass. */
  initialSync(params: { readonly grantId: string; readonly completedThrough?: string; readonly limit?: number; readonly restart?: boolean }): Promise<DesktopHubResult<DesktopMirrorInitialBatch>>;
  onStatusChanged(callback: (status: DesktopMirrorStatus) => void): () => void;
  /** Milestone 920: up to `limit` (default 20, at most 50) changes main saw in the folders, text included (at most 8 MiB in all). A taken event not answered within two minutes is offered again. */
  takeIncoming(params?: { readonly limit?: number }): Promise<DesktopHubResult<{ readonly events: readonly DesktopMirrorIncomingEvent[]; readonly remaining: number }>>;
  /** Milestone 920: what the renderer did with one taken event. */
  resolveIncoming(result: DesktopMirrorIncomingResult): Promise<DesktopHubResult<{ readonly ok: true }>>;
  /** Milestone 920: the items of a grant that need attention (conflicts first), as data. */
  listAttention(params: { readonly grantId: string; readonly limit?: number }): Promise<DesktopHubResult<{ readonly entries: readonly DesktopMirrorAttentionRow[]; readonly total: number }>>;
  /** Milestone 920: shows the conflict copy of an item in the file manager (main resolves the path itself; the renderer never supplies one). */
  showConflict(params: { readonly grantId: string; readonly itemId: string }): Promise<DesktopHubResult<{ readonly shown: boolean }>>;
  /** Milestone 920: pushed (no payload) when events are waiting for `takeIncoming`. */
  onIncomingReady(callback: () => void): () => void;
}

// ---- Milestone 1043: the desktop vault (PD-261, PD-264) ---------------------------------------------------------------------------------------------------

/** Why the desktop vault session locked (a closed list; the renderer owns the sentence). `hub-locked`: the Hub locked it (its own idle lock). `session-ended`: the Hub refused the token. `unavailable`: the Hub could not be reached. */
export const DESKTOP_VAULT_LOCK_REASONS = ['manual', 'idle', 'suspend', 'lock-screen', 'quit', 'token-expired', 'renderer-reset', 'unavailable', 'session-ended', 'hub-locked'] as const;
export type DesktopVaultLockReason = (typeof DESKTOP_VAULT_LOCK_REASONS)[number];
/** Why the vault cannot be used at all right now: no connection to the Hub (`offline`), no enrolled Hub (`not-enrolled`), a Hub this device must not use (`blocked`: revoked, incompatible, untrusted certificate, changed authority) or no running Device Agent (`agent`). */
export const DESKTOP_VAULT_UNAVAILABLE_REASONS = ['offline', 'not-enrolled', 'blocked', 'agent'] as const;
export type DesktopVaultUnavailableReason = (typeof DESKTOP_VAULT_UNAVAILABLE_REASONS)[number];
export type DesktopVaultState = 'unavailable' | 'locked' | 'unlocking' | 'unlocked';
/** What main knows about the session. Content-free: no title, count of items, token or password. The remaining times are measured on main's clock when the status was made. */
export interface DesktopVaultStatus {
  readonly state: DesktopVaultState;
  readonly unavailableReason: DesktopVaultUnavailableReason | null;
  readonly lastLock: DesktopVaultLockReason | null;
  readonly idleTimeoutMs: number;
  readonly idleRemainingMs: number | null;
  readonly tokenRemainingMs: number | null;
  /** While wrong passwords have locked unlocking for a while: how long (no call is made until then). */
  readonly retryAfterMs: number | null;
}
export type DesktopVaultErrorCode =
  | 'forbidden' | 'bad-request' | 'rate-limited' | 'too-large' | 'internal'
  | 'wrong-password' | 'locked-out' | 'vault-locked' | 'no-vault' | 'recovery-required' | 'step-up-required' | 'session-ended' | 'not-found' | 'invalid' | 'limit-exceeded' | 'conflict' | 'unavailable' | 'failed';
export type DesktopVaultItemType = 'secure-note' | 'credential' | 'id-record';
export interface DesktopVaultItemSummary { readonly id: string; readonly type: DesktopVaultItemType; readonly title: string; readonly revision: number; readonly createdAt: string; readonly updatedAt: string; readonly trashedAt: string | null }
export interface DesktopVaultItem extends DesktopVaultItemSummary { readonly fields: Readonly<Record<string, string>> }
export interface DesktopVaultFile { readonly id: string; readonly name: string; readonly type: string; readonly size: number; readonly chunkCount: number; readonly createdAt: string }
export interface DesktopVaultFileDeletePreview {
  readonly action: 'savesphere.vault-file-delete';
  readonly consequenceClass: 'database-write'[];
  readonly fileId: string;
  readonly name: string;
  readonly size: number;
  readonly confirmToken: string;
  readonly expiresAt: string;
}
/**
 * The desktop vault (32-SS5, Milestone 1043, PD-261, PD-264). Electron main holds the session (the password is given to `unlock` once and never kept; the vault token and every decrypted value stay in main's memory);
 * the vault is online-only through the Hub (offline or unenrolled answers `unavailable` and makes no call) and caches nothing on disk. Every method answers `{ ok, result | error: { code, message, retryAfterMs? } }` with a
 * fixed sentence per code. Channels `dude:savesphereVault:*`; `onStateChanged` is pushed (content-free) on every state change.
 */
export interface DesktopVaultBridge {
  status(): Promise<DesktopHubResult<DesktopVaultStatus>>;
  unlock(params: { readonly password: string }): Promise<DesktopHubResult<DesktopVaultStatus>>;
  lock(): Promise<DesktopHubResult<DesktopVaultStatus>>;
  /** The owner typed or clicked on the vault page: restarts the idle clocks while unlocked. Never unlocks. */
  activity(): Promise<DesktopHubResult<DesktopVaultStatus>>;
  list(params: { readonly trashed?: boolean }): Promise<DesktopHubResult<{ readonly items: readonly DesktopVaultItemSummary[] }>>;
  get(params: { readonly id: string }): Promise<DesktopHubResult<DesktopVaultItem>>;
  create(params: { readonly type: DesktopVaultItemType; readonly title: string; readonly fields?: Readonly<Record<string, string>> }): Promise<DesktopHubResult<DesktopVaultItem>>;
  update(params: { readonly id: string; readonly title?: string; readonly fields?: Readonly<Record<string, string>>; readonly basedOnRevision?: number }): Promise<DesktopHubResult<{ readonly item: DesktopVaultItem; readonly superseded: boolean }>>;
  trash(params: { readonly id: string }): Promise<DesktopHubResult<DesktopVaultItemSummary>>;
  restore(params: { readonly id: string }): Promise<DesktopHubResult<DesktopVaultItemSummary>>;
  copy(params: { readonly id: string; readonly field: string }): Promise<DesktopHubResult<{ readonly value: string }>>;
  onStateChanged(callback: (status: DesktopVaultStatus) => void): () => void;
  // Search (titles and non-secret fields) and an item's earlier revisions (32-SS6, Milestone 1105).
  search(params: { readonly q: string }): Promise<DesktopHubResult<{ readonly items: readonly DesktopVaultItemSummary[] }>>;
  listRevisions(params: { readonly id: string }): Promise<DesktopHubResult<{ readonly revisions: readonly { readonly revision: number; readonly createdAt: string }[] }>>;
  getRevision(params: { readonly id: string; readonly revision: number }): Promise<DesktopHubResult<DesktopVaultItem>>;
  // The files of an item (32-SS6, Milestone 1088). A chunk crosses as base64; main never gets a path from the renderer.
  listFiles(params: { readonly id: string }): Promise<DesktopHubResult<{ readonly files: readonly DesktopVaultFile[] }>>;
  beginFile(params: { readonly id: string; readonly name: string; readonly type: string; readonly size: number }): Promise<DesktopHubResult<{ readonly fileId: string; readonly chunkBytes: number; readonly chunkCount: number }>>;
  putFileChunk(params: { readonly id: string; readonly fileId: string; readonly index: number; readonly data: string }): Promise<DesktopHubResult<{ readonly index: number }>>;
  completeFile(params: { readonly id: string; readonly fileId: string }): Promise<DesktopHubResult<DesktopVaultFile>>;
  getFileChunk(params: { readonly id: string; readonly fileId: string; readonly index: number }): Promise<DesktopHubResult<{ readonly data: string }>>;
  previewFileDelete(params: { readonly id: string; readonly fileId: string }): Promise<DesktopHubResult<DesktopVaultFileDeletePreview>>;
  deleteFile(params: { readonly id: string; readonly fileId: string; readonly confirmToken: string }): Promise<DesktopHubResult<{ readonly deleted: boolean }>>;
  /** Main shows the save dialog and keeps the path; `null` when the owner cancelled. Only while unlocked. */
  openSaveFile(params: { readonly name: string }): Promise<DesktopHubResult<{ readonly handle: string } | null>>;
  writeSaveFile(params: { readonly handle: string; readonly data: string }): Promise<DesktopHubResult<null>>;
  closeSaveFile(params: { readonly handle: string }): Promise<DesktopHubResult<null>>;
  /** Removes the half-written file. */
  abortSaveFile(params: { readonly handle: string }): Promise<DesktopHubResult<null>>;
}

// ---- Milestone 921: the external-editor round-trip (PD-196) -----------------------------------------------------------------------------------------------

/** The most sessions at once, and the largest copy (in UTF-8 bytes) main writes or reads back (PD-204). */
export const DESKTOP_EDITOR_SESSIONS_MAX = 5;
export const DESKTOP_EDITOR_TEXT_MAX_BYTES = 2 * 1024 * 1024;
export type DesktopEditorState = 'editing' | 'needs-attention';
/** Why a session needs attention (a closed code; the renderer owns the sentence). `conflict`: a copy of the saved file was written beside it and neither side changed. */
export type DesktopEditorAttention = 'conflict' | 'too-large' | 'not-text' | 'file-missing' | 'not-applied';
export interface DesktopEditorSession {
  readonly itemId: string;
  readonly state: DesktopEditorState;
  readonly reason: DesktopEditorAttention | null;
  readonly startedAt: string;
  /** The last time a save of the copy reached the note (null until the first). */
  readonly lastSyncedAt: string | null;
  readonly saves: number;
  readonly conflicts: number;
}
export interface DesktopEditorStatus { readonly sessions: readonly DesktopEditorSession[] }
/** One save of the copy that main read and settled. The renderer maps it onto the mirror's incoming event and answers with a `DesktopMirrorIncomingResult`. */
export interface DesktopEditorSaveEvent {
  readonly eventId: string;
  readonly itemId: string;
  readonly fileText: string;
  readonly fileHash: string;
  /** The merge base: the body the copy and the note last agreed on. */
  readonly baseBody: string;
  readonly frontMatterRaw: string | null;
}
/** Codes: `bad-request`, `forbidden`, `unavailable`, `not-found`, `too-large`, `limit`, `open-failed`, `trashed`. Never a path or content. */
export interface DesktopEditorBridge {
  /** Writes a Markdown copy of the note to a DUDE-DevTools-owned temporary folder (main derives the path from the item id), opens it in the default app and watches it. One session per item. */
  open(payload: DesktopMirrorPushPayload): Promise<DesktopHubResult<{ readonly session: DesktopEditorSession; readonly reopened: boolean }>>;
  /** Ends the session of `itemId` and removes the copy. A save not yet back in the note keeps the session (`stopped: false`, `unsynced`) unless `discard` is true. */
  stop(params: { readonly itemId: string; readonly discard?: boolean }): Promise<DesktopHubResult<{ readonly stopped: boolean; readonly unsynced: boolean }>>;
  status(): Promise<DesktopHubResult<DesktopEditorStatus>>;
  takeSaves(): Promise<DesktopHubResult<{ readonly events: readonly DesktopEditorSaveEvent[]; readonly remaining: number }>>;
  resolveSave(result: DesktopMirrorIncomingResult): Promise<DesktopHubResult<{ readonly ok: true }>>;
  onStatusChanged(callback: (status: DesktopEditorStatus) => void): () => void;
  /** Pushed (no payload) when a save waits for `takeSaves`. */
  onSavesReady(callback: () => void): () => void;
}

export interface DesktopSampleDocumentTarget {
  readonly recordId: string;
  readonly itemId: string;
  readonly docId: string;
  readonly kind: 'ink-note' | 'annotated-pdf';
}

export interface DesktopSampleDocumentUpdate {
  readonly recordId: string;
  readonly update: string;
}

export interface DesktopSampleSessionBridge {
  ready(error?: string): Promise<void>;
  metadata(): Promise<{ readonly id: string; readonly role: 'desktop' | 'web'; readonly recipe: string; readonly report: string;
    readonly documentTargets: readonly DesktopSampleDocumentTarget[] } | null>;
  seedDocuments(updates: readonly DesktopSampleDocumentUpdate[]): Promise<string>;
  discard(): Promise<void>;
  restart(recipe: string): Promise<void>;
  openLinkedHub(): Promise<void>;
  readonly savesphere: DesktopSaveSphereBridge;
  readonly workbench: DesktopSampleWorkbenchBridge;
}

export interface PlatformBridge {
  readonly sampleData?: {
    availability(): Promise<{ readonly available: boolean; readonly reason?: string }>;
    launch(requestId: string, mode: 'simulation' | 'hub', recipe: string): Promise<void>;
    cancel(requestId: string): Promise<void>;
    onProgress(listener: (requestId: string, message: string) => void): () => void;
  };
  /** Absent on builds that predate the Markdown mirror (32-SS3, Milestone 919). */
  readonly savesphereMirror?: DesktopMirrorBridge;
  /** Absent on builds that predate the external-editor round-trip (32-SS3, Milestone 921). */
  readonly savesphereEditor?: DesktopEditorBridge;
  /** Absent on builds that predate the desktop vault (32-SS5, Milestone 1043). */
  readonly savesphereVault?: DesktopVaultBridge;
  /** Absent on builds that predate desktop folder import (32-SS3, Milestone 913). */
  readonly saveSphereImport?: DesktopSaveSphereImportBridge;
  /** Absent on builds that predate desktop capture (32-SS3, Milestone 901). */
  readonly capture?: DesktopCaptureBridge;
  /** Absent on builds that predate desktop capture (32-SS3, Milestone 901). */
  readonly quickCapture?: DesktopQuickCaptureBridge;
  /** Absent on builds that predate the warm standby puller. */
  readonly standby?: DesktopStandbyBridge;
  /** Absent on builds that predate the desktop SaveSphere replica. */
  readonly savesphere?: DesktopSaveSphereBridge;
  /** Absent on builds that predate the desktop owner bridge (32-SS6, Milestone 1081). */
  readonly owner?: DesktopOwnerBridge;
  /** Absent on builds that predate the desktop export and import screen (32-SS6, Milestone 1087). */
  readonly saveSpherePackage?: DesktopSaveSpherePackageBridge;
  /** Absent until the Electron main/preload implementation of Hub administration ships. */
  readonly hub?: DesktopHubBridge;
  /** Absent until the Electron main/preload implementation of sync ships. */
  readonly sync?: DesktopSyncBridge;
  /** Absent on builds that predate presence. */
  readonly presence?: DesktopPresenceBridge;
  /** Absent on builds that predate Hub collaboration. */
  readonly collabHub?: DesktopCollabHubBridge;
  readonly preferences: {
    get(): Promise<DesktopPreferences>;
    set(patch: Partial<DesktopPreferences>): Promise<{ readonly ok: true; readonly value: DesktopPreferences } | { readonly ok: false; readonly error: string }>;
    displays(): Promise<readonly { readonly id: number; readonly label: string; readonly primary: boolean }[]>;
    setupRequest(): Promise<string | null>;
  };
  readonly open: {
    ready(): void;
    pickFile(): Promise<{ readonly canceled: boolean }>;
    getPathForFile(file: unknown): string;
    enqueuePath(path: string): Promise<VoidResult>;
    reopen(path: string): Promise<VoidResult>;
    onItem(callback: (item: DesktopOpenItem) => void): () => void;
  };
  readonly deepLink: {
    ready(): void;
    onItem(callback: (url: string) => void): () => void;
  };
  readonly external: {
    /** Opens an http(s) link in the default browser; main re-validates and refuses anything else. */
    open(url: string): Promise<VoidResult>;
  };
  /** Read-only, non-identifying operating system facts for the Device Info tool (no hostname, user name, paths or addresses). */
  readonly deviceInfo: {
    /** Resolves `null` when main refuses the request. */
    osFacts(): Promise<DeviceOsFacts | null>;
  };
  /**
   * Device State Store broker (Phase 31B). Every call goes through main, which validates it; the
   * renderer never holds a store port. A degraded store hydrates empty and commits report `ok: false`.
   */
  readonly store: {
    hydrate(): Promise<DeviceStoreBoot>;
    commitKv(mutations: readonly KvMutation[]): Promise<{ readonly ok: true; readonly count: number } | { readonly ok: false; readonly error: string }>;
    /** One-way, fire and forget: for page-hide flushes where a reply cannot be awaited. */
    commitKvNoWait(mutations: readonly KvMutation[]): void;
    commitEntity(commit: EntityCommit): Promise<EntityCommitResult>;
    /** Upserts of a single entity type, committed in one transaction. */
    importEntities(commits: readonly EntityCommit[]): Promise<{ readonly ok: true; readonly count: number; readonly backpressure: boolean } | { readonly ok: false; readonly error: string }>;
    status(): Promise<StoreHealth>;
    /** Asks main to restart a stopped store service; resolves with the resulting health. */
    retry(): Promise<StoreHealth>;
    /** Two-step reset (Destructive-Action Contract): `preview` changes nothing; `apply` needs its single-use token. */
    readonly reset: {
      preview(kind: ResetKind, options?: ResetPreviewOptions): Promise<ResetPreviewResult>;
      apply(request: { readonly kind: ResetKind; readonly token: string; readonly deleteFromHub?: boolean }): Promise<ResetApplyResult>;
    };
    /** Recovery for an unusable store. Main picks every path; the renderer supplies none. */
    readonly recovery: {
      openFolder(): Promise<{ readonly ok: boolean }>;
      quarantinePreview(): Promise<QuarantinePreviewResult>;
      quarantineApply(token: string): Promise<ResetApplyResult>;
    };
    /** Main asks the renderer to flush pending writes before quit; the returned promise settles the handshake. */
    onFlushRequest(callback: () => void | Promise<void>): () => void;
    onHealth(callback: (health: StoreHealth) => void): () => void;
    /** Local History in the device store (Phase 31B). The store enforces the retention caps in each add. */
    readonly history: {
      add(entry: AgentHistoryRecord): Promise<StoreRecordAddResult>;
      /** Newest first; with a `toolId` only that tool's entries. */
      list(query?: { readonly toolId?: string; readonly limit?: number }): Promise<readonly AgentHistoryRecord[]>;
      get(id: string): Promise<AgentHistoryRecord | null>;
      remove(id: string): Promise<StoreRecordResult>;
      clear(): Promise<StoreRecordResult>;
      clearTool(toolId: string): Promise<StoreRecordResult>;
    };
    /** Saved network runs in the device store; the renderer scrubs secrets before `add`. */
    readonly network: {
      add(run: AgentNetworkRun): Promise<StoreRecordAddResult>;
      list(query?: { readonly limit?: number }): Promise<readonly AgentNetworkRun[]>;
      get(id: string): Promise<AgentNetworkRun | null>;
      remove(id: string): Promise<StoreRecordResult>;
      clear(): Promise<StoreRecordResult>;
    };
  };
  readonly device: {
    get(): Promise<DeviceStoreDevice | null>;
    rename(displayName: string): Promise<{ readonly ok: true; readonly displayName: string } | { readonly ok: false; readonly error: string }>;
    /** The resident background Device Agent (desktop only, Settings > This Device). */
    agentStatus(): Promise<BackgroundAgentStatus>;
    /** Turns "start at sign-in" on or off for the background agent and remembers the choice. */
    setAgentAutostart(enabled: boolean): Promise<BackgroundAgentResult>;
    /** Stops the background agent. The device store is unavailable until it is started again. */
    stopAgent(): Promise<BackgroundAgentResult>;
    /** Starts the background agent again after a stop. */
    startAgent(): Promise<BackgroundAgentResult>;
  };
  readonly appearance?: {
    /** Syncs Electron's native theme source and window background, and hands main the resolved appearance axes for the quick-capture window; main validates and may reject. */
    setNative(mode: 'dark' | 'light', background: string, attributes?: Readonly<Record<string, string>>): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }>;
  };
  readonly menu: {
    ready(): void;
    onAction(callback: (action: string) => void): () => void;
    setToolMenuData(tools: readonly NativeMenuToolInfo[]): Promise<VoidResult>;
  };
  readonly quickLauncher: {
    ready(): void;
    onOpen(callback: (event: { readonly compact: boolean }) => void): () => void;
    onDismissed(callback: () => void): () => void;
    dismiss(): Promise<VoidResult>;
    promote(): Promise<VoidResult>;
    getHotkey(): Promise<string | null>;
    setHotkey(accelerator: string | null): Promise<VoidResult>;
  };
  readonly platform: {
    readonly isDesktop: true;
    readonly wasRestoredAfterCrash: boolean;
  };
  readonly fs: {
    pickDirectory(defaultPath?: string): Promise<{ readonly canceled: true } | { readonly canceled: false; readonly rootPath: string; readonly rootName: string }>;
    pickFile(defaultPath?: string): Promise<{ readonly canceled: true } | ({ readonly canceled: false } & PickedFile)>;
    /** Native save dialog; the chosen path becomes a single-use write grant for that exact file. */
    pickSavePath(request?: SavePathRequest): Promise<PickedSavePath>;
    readRange(rootPath: string, relativePath: string, offset: number, length: number): Promise<NativeFsResult<{ data: ArrayBuffer; size: number }>>;
    listRemembered(): Promise<readonly RememberedFolder[]>;
    remember(rootPath: string): Promise<FsResult<{ folders: readonly RememberedFolder[] }>>;
    forget(rootPath: string): Promise<FsResult<{ folders: readonly RememberedFolder[] }>>;
    isGranted(rootPath: string): Promise<boolean>;
    walk(rootPath: string): Promise<NativeFsResult<{ entries: readonly { readonly path: string; readonly size: number }[] }>>;
    readFile(rootPath: string, relativePath: string): Promise<NativeFsResult<{ data: ArrayBuffer }>>;
    readdir(rootPath: string, relativePath: string): Promise<NativeFsResult<{ names: readonly string[] }>>;
    stat(rootPath: string, relativePath: string, followSymlink: boolean): Promise<NativeFsResult<{ stat: NativeStat }>>;
  };
  readonly fsJobs: {
    start(request: FsJobRequest): Promise<FsResult<{ jobId: string }>>;
    cancel(jobId: string): Promise<boolean>;
    onEvent(callback: (event: FsJobEvent) => void): () => void;
  };
  readonly fsWatch: {
    get(): Promise<FsResult<{ value: FolderWatchState }>>;
    add(path: string, folder: Partial<WatchedFolder>): Promise<FsResult<{ value: FolderWatchState }>>;
    update(id: string, patch: Partial<WatchedFolder>): Promise<FsResult<{ value: FolderWatchState }>>;
    remove(id: string): Promise<FsResult<{ value: FolderWatchState }>>;
    setSettings(patch: Partial<FolderWatchSettings>): Promise<FsResult<{ value: FolderWatchState }>>;
    timeline(query: TimelineQuery): Promise<FsResult<{ value: readonly ChangeEvent[] }>>;
    clearTimeline(id: string): Promise<FsResult<{ value: FolderWatchState }>>;
    clearContent(id: string): Promise<FsResult<{ value: FolderWatchState }>>;
    content(id: string, hash: string): Promise<FsResult<{ value: { size: number; text: string | null; binary: boolean } }>>;
    onChanged(callback: (state: FolderWatchState) => void): () => void;
    /** Capture to SaveSphere (Milestone 910, PD-194). `add`/`update` carry the folder's `capture` settings (validated in main); these read and act on them. */
    captureList(): Promise<FsResult<{ value: readonly WatchedFolderStatus[] }>>;
    /** What importing the files already in the folder would do (counts only). Sends nothing; returns a single-use confirmation token. */
    previewExisting(id: string): Promise<FsResult<{ value: CaptureExistingPreview }>>;
    /** Imports the existing files, only with the token a preview returned (60 seconds, single use). Writes to the Hub, never to the file system. */
    importExisting(id: string, token: string): Promise<FsResult<{ value: CaptureImportResult }>>;
    getCaptureStatus(id: string): Promise<FsResult<{ value: FolderCaptureStatus }>>;
    suggestStartAtLogin(): Promise<FsResult<{ value: StartAtLoginSuggestion }>>;
  };
  readonly fsSnapshots: {
    list(): Promise<FsResult<{ value: readonly SnapshotHeader[] }>>;
    export(id: string): Promise<FsResult<{ value: string }>>;
    import(json: string): Promise<FsResult<{ value: SnapshotHeader }>>;
    delete(id: string): Promise<FsResult<{ value: void }>>;
    compare(baseId: string, compareId: string): Promise<FsResult<{ value: SnapshotDiff }>>;
  };
  readonly fsMutation: {
    planTrash(root: string, paths: readonly string[], tool: string, title: string): Promise<FsResult<{ value: PlanPreview }>>;
    planWriteText(root: string, relativePath: string, text: string, tool: string): Promise<FsResult<{ value: PlanPreview }>>;
    planUndo(planId: string): Promise<FsResult<{ value: PlanPreview }>>;
    issueToken(planId: string): Promise<FsResult<{ token: string; expiresAt: string }>>;
    apply(planId: string, token: string, options?: { acceptNoUndo?: boolean }): Promise<FsResult<{ value: ApplyResult }>>;
    cancelApply(planId: string): Promise<boolean>;
    discard(planId: string): Promise<boolean>;
    journal(): Promise<FsResult<{ value: readonly JournalEntry[] }>>;
    getSettings(): Promise<FsResult<{ value: { settings: MutationSettings; backupBytes: number } }>>;
    setSettings(patch: Partial<MutationSettings>): Promise<FsResult<{ value: MutationSettings }>>;
    purgeBackups(planId?: string): Promise<FsResult<{ value: void }>>;
    onProgress(callback: (event: { readonly planId: string; readonly done: number; readonly total: number }) => void): () => void;
  };
  readonly secrets: {
    status(purpose: string): Promise<SecretStatusView>;
    set(purpose: string, value: string): Promise<SecretVoidResult>;
    remove(purpose: string): Promise<SecretVoidResult>;
  };
  readonly ai: {
    getConfig(): Promise<AiProviderConfigView | null>;
    setConfig(config: Partial<AiProviderConfig>): Promise<SecretVoidResult>;
  };
  readonly llm: {
    isConfigured(): Promise<boolean>;
    chat(request: LlmChatRequest): Promise<LlmChatResult>;
  };
  readonly shell: {
    getLaunchOnLogin(): Promise<boolean>;
    setLaunchOnLogin(enabled: boolean): Promise<{ readonly ok: true }>;
    openDefaultApps(): Promise<VoidResult>;
    getFileAssociations(): Promise<FileAssociations | null>;
  };
  readonly quickActions: {
    list(): Promise<readonly QuickActionInfo[]>;
    run(actionId: string): Promise<VoidResult>;
    setHotkey(actionId: string, accelerator: string | null): Promise<VoidResult>;
  };
  readonly smartPaste: {
    ready(): void;
    onTrigger(callback: (text: string) => void): () => void;
    getHotkey(): Promise<string | null>;
    setHotkey(accelerator: string | null): Promise<VoidResult>;
  };
  readonly notifications: {
    show(title: string, body: string): Promise<VoidResult>;
  };
  readonly fileWatch: {
    watch(rootPath: string, relativePath: string, recursive?: boolean): Promise<{ readonly ok: true; readonly watchId: string } | { readonly ok: false; readonly error: string }>;
    unwatch(watchId: string): Promise<{ readonly ok: true }>;
    onEvent(callback: (event: FileWatchEvent) => void): () => void;
  };
  readonly collab: {
    startSession(): Promise<{ readonly ok: true; readonly url: string; readonly sessionCode: string } | { readonly ok: false; readonly error: string }>;
    stopSession(): Promise<{ readonly ok: true }>;
    participantCount(): Promise<number>;
  };
  readonly network: {
    prepare(request: NetworkRequest): Promise<NetworkPrepareResult>;
    start(request: NetworkRequest, token?: string): Promise<NetworkStartResult>;
    cancel(jobId: string): Promise<boolean>;
    adminStatus(): Promise<boolean>;
    relaunchAsAdmin(): Promise<boolean>;
    onEvent(callback: (event: NetworkJobEvent) => void): () => void;
    readonly watch: {
      get(): Promise<WatchResult<{ state: WatchState }>>;
      upsert(entry: Partial<WatchEntry>): Promise<WatchResult<{ entry: WatchEntry }>>;
      remove(id: string): Promise<WatchResult>;
      clearPrepare(): Promise<WatchResult<{ token: string; count: number }>>;
      clearConfirm(token: string): Promise<WatchResult>;
      setSettings(settings: Partial<WatchSettings>): Promise<WatchResult<{ state: WatchState }>>;
      checkNow(id?: string): Promise<WatchResult<{ state: WatchState }>>;
      export(): Promise<WatchResult<{ json: string }>>;
      import(json: string): Promise<WatchResult<{ state: WatchState }>>;
      onChanged(callback: (state: WatchState) => void): () => void;
    };
  };
  /** Windows system reads through the `windows-sys.exe` helper (DUDE_PRD.md §21 Phase 31, Milestone 593). */
  /**
   * PowerShell Builder workbench (Milestone 612). `preview` returns the exact script, SHA-256, working directory and
   * elevation state; `confirm` issues a single-use ~60 s token bound to this window and that preview; only `run` starts
   * pwsh, and only with a fresh token. History is metadata only and can never rerun anything.
   */
  readonly powershell: {
    catalog(refresh?: boolean): Promise<{ readonly version: string; readonly commands: readonly import("../system/powershell-builder.js").PowerShellCmdletDefinition[] }>;
    /** A blank `cwd` means the user's home folder. */
    preview(script: string, cwd: string): Promise<import("../../system/powershell-types.js").PowerShellRunPreview>;
    discard(previewId: string): Promise<boolean>;
    confirm(previewId: string): Promise<{ readonly token: string; readonly expiresAt: string }>;
    run(previewId: string, token: string, timeoutMs?: number): Promise<{ readonly runId: string }>;
    cancel(runId: string): Promise<boolean>;
    history(): Promise<readonly import("../../system/powershell-types.js").PowerShellHistoryEntry[]>;
    clearHistory(): Promise<void>;
    onEvent(callback: (event: import("../../system/powershell-types.js").PowerShellRunEvent) => void): () => void;
  };
  readonly dependencyWalker: { walk(path: string): Promise<import("../../system/dependency-walker-types.js").DependencyNode> };
  readonly sys: {
    call<M extends SysReadMethod>(method: M, params: SysMethodMap[M]['params']): Promise<SysResult<SysMethodMap[M]['result']>>;
    pwshStatus(refresh?: boolean): Promise<PwshStatus>;
    taskList(): Promise<readonly ScheduledTaskSummary[]>;
    taskInfo(taskPath: string, taskName: string): Promise<ScheduledTaskDetail>;
    startupList(): Promise<StartupProgramsResult>;
    listInstalledSoftware(): Promise<InstalledSoftware[]>;
    featureList(): Promise<readonly WindowsFeature[]>;
    featureCapabilities(): Promise<readonly WindowsCapability[]>;
    onEvent(callback: (event: SysStreamEvent) => void): () => void;
  };
  /**
   * Windows system changes through the previewed, confirmed, journaled engine (DUDE_PRD.md §5.2.1,
   * Phase 31 Milestone 594). `apply` needs a single-use token from `issueToken`, which in turn needs
   * the exact typed names for any critical target.
   */
  readonly sysMutation: {
    plan(request: SysPlanRequest): Promise<SysMutResult<SysPlanPreview>>;
    planUndo(planId: string): Promise<SysMutResult<SysPlanPreview>>;
    issueToken(planId: string, typed: readonly string[]): Promise<SysMutResult<{ token: string; expiresAt: string }>>;
    apply(planId: string, token: string, options?: { acceptNoUndo?: boolean }): Promise<SysMutResult<SysApplyResult>>;
    cancelApply(planId: string): Promise<boolean>;
    discard(planId: string): Promise<boolean>;
    journal(): Promise<SysMutResult<readonly SysJournalEntry[]>>;
    getSettings(): Promise<SysMutResult<{ settings: SysMutationSettings; backupBytes: number }>>;
    setSettings(patch: Partial<SysMutationSettings>): Promise<SysMutResult<SysMutationSettings>>;
    purgeBackups(planId?: string): Promise<SysMutResult<void>>;
    onProgress(callback: (event: { readonly planId: string; readonly done: number; readonly total: number }) => void): () => void;
  };
  /**
   * Process Diagnostic Bundle (Phase 31 Milestone 613). Main re-collects everything itself; `write` needs a
   * `savePath` freshly returned by `fs.pickSavePath` (a single-use write grant).
   */
  readonly sysBundle: {
    estimate(request: import("../../system/bundle-types.js").BundleEstimateRequest): Promise<import("../../system/bundle-types.js").BundleResult<import("../../system/bundle-types.js").BundleEstimate>>;
    write(request: import("../../system/bundle-types.js").BundleWriteRequest): Promise<import("../../system/bundle-types.js").BundleResult<import("../../system/bundle-types.js").BundleWriteResult>>;
    cancel(exportId: string): Promise<boolean>;
    reveal(path: string): Promise<boolean>;
    onProgress(callback: (event: import("../../system/bundle-types.js").BundleProgress) => void): () => void;
  };
  /** The userData snapshot library behind Phase 31's env/PATH/registry/process-environment diffs. */
  readonly sysSnapshots: {
    list(kind?: SysSnapshotKind): Promise<SysMutResult<readonly SysSnapshotHeader[]>>;
    get(kind: SysSnapshotKind, id: string): Promise<SysMutResult<SysSnapshot>>;
    save(kind: SysSnapshotKind, name: string, source: string, data: unknown): Promise<SysMutResult<SysSnapshotHeader>>;
    remove(kind: SysSnapshotKind, id: string): Promise<SysMutResult<void>>;
    exportJson(kind: SysSnapshotKind, id: string): Promise<SysMutResult<string>>;
    importJson(json: string): Promise<SysMutResult<SysSnapshotHeader>>;
    usage(): Promise<SysMutResult<{ count: number; bytes: number }>>;
  };
  /**
   * Runs a bounded set of discovered developer runtimes to capture their version output
   * (DUDE_PRD.md §21 Phase 31 Milestone 600). Each command is an absolute executable path plus
   * version-flag arguments; main validates and execFiles them (no shell), with a timeout. This is an
   * explicit, user-initiated code-execution action, never triggered by inspection.
   */
  readonly runtime: {
    probe(commands: readonly { readonly id: string; readonly exe: string; readonly args: readonly string[] }[]):
      Promise<readonly { readonly id: string; readonly ok: boolean; readonly stdout: string; readonly stderr: string; readonly exitCode: number | null; readonly error?: string }[]>;
  };
  /** Session elevation state and the deliberate Relaunch as Administrator action (Phase 27, shared from Phase 31). */
  readonly elevation: {
    status(): Promise<boolean>;
    relaunch(): Promise<boolean>;
  };
  readonly update: {
    checkForUpdates(): Promise<VoidResult>;
    quitAndInstall(): Promise<VoidResult>;
    downloadUpdate(): Promise<VoidResult>;
    onUpdateAvailable(callback: (info: { readonly version: string }) => void): () => void;
    onUpdateDownloaded(callback: (info: { readonly version: string }) => void): () => void;
    onUpdateError(callback: (message: string) => void): () => void;
  };
}

/** Operating system facts main reports to Device Info. Deliberately excludes anything that identifies a person or machine. */
export interface DeviceOsFacts {
  /** Node `process.platform`, for example `win32`. */
  readonly platform: string;
  /** Node `os.version()`, for example `Windows 11 Pro`. */
  readonly osName: string;
  /** Node `os.release()`, for example `10.0.26200`. */
  readonly osRelease: string;
  readonly arch: string;
  readonly cpuModel: string;
  readonly cpuCount: number;
  readonly totalMemoryBytes: number;
}

export interface NativeMenuToolInfo {
  readonly id: string;
  readonly title: string;
  readonly route: string;
  readonly category: string;
}

export interface FileAssociations {
  readonly candidateExtensions: readonly string[];
}

export interface QuickActionInfo {
  readonly id: string;
  readonly label: string;
  readonly hotkey: string | null;
}

export type FileWatchEvent = { readonly id: string; readonly kind: 'changed'; readonly relativePath?: string | null } | { readonly id: string; readonly kind: 'error'; readonly error: string };

/** What the renderer may know about a secret: presence and a masked hint, never the value. Structurally matches `@dude-devtools/persistence`'s `SecretStatus`. */
export interface SecretStatusView {
  readonly purpose: string;
  readonly isSet: boolean;
  readonly hint: string | null;
  readonly needsReentry: boolean;
  /** `store-unavailable` when the device store is down. */
  readonly error?: string;
}
/** `unsupported-in-dev`: an unpackaged build never installs a sign-in entry. */
export type BackgroundAgentAutostart = 'enabled' | 'disabled' | 'unsupported-in-dev' | 'unsupported-platform';
export interface BackgroundAgentStatus {
  /** An authenticated connection to a running agent exists. */
  readonly running: boolean;
  /** The user stopped it from Settings and it has not been started again. */
  readonly stoppedByUser: boolean;
  readonly autostart: BackgroundAgentAutostart;
  /** What starts it at sign-in, when enabled. */
  readonly mechanism: 'task' | 'run-key' | null;
}
export type BackgroundAgentResult = { readonly ok: true; readonly status: BackgroundAgentStatus } | { readonly ok: false; readonly error: string };
export interface AiProviderConfig { readonly baseUrl: string; readonly model: string }
export interface AiProviderConfigView extends AiProviderConfig { readonly apiKey: SecretStatusView }
export type SecretVoidResult = { readonly ok: true } | { readonly ok: false; readonly error: string };
export type VoidResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

/**
 * The files of the desktop export and import screen (32-SS6, Milestone 1087, PD-286). Main shows the file dialog and keeps the path; the renderer holds an opaque handle and moves one piece per call.
 * `null` from a pick means the owner cancelled. Error codes are the owner bridge's, plus `file-error` and `bad-request`.
 */
export interface DesktopSaveSpherePackageBridge {
  pickImport(): Promise<DesktopHubResult<{ readonly handle: string; readonly name: string; readonly size: number } | null>>;
  /** `uploadId` is null until the upload is complete. */
  uploadImportPiece(handle: string): Promise<DesktopHubResult<{ readonly receivedBytes: number; readonly totalBytes: number; readonly uploadId: string | null }>>;
  pickExportDestination(jobId: string): Promise<DesktopHubResult<{ readonly handle: string; readonly name: string } | null>>;
  saveExportPiece(handle: string): Promise<DesktopHubResult<{ readonly receivedBytes: number; readonly totalBytes: number; readonly done: boolean }>>;
  release(handle: string): Promise<DesktopHubResult<null>>;
}
