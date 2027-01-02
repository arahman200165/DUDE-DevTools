import type { TlsCertificatesResponse, ConfirmPreview, DeviceInfo, DeviceListResponse, PairingCodeResponse, SessionListResponse, AuditListResponse, SecurityAlertsResponse, ReachabilityEchoResponse, RecoveryCodesResponse, SyncCategory, SyncSummary, HubDiagnosticsReport, BackupStatusResponse, PresenceActivity, PresenceResponse, HubJobsResponse, HubNotificationsResponse, NotificationEventData, CollabRoom, CollabRoomsResponse, KeepCollabRoomResponse, CollabDocumentsResponse, CollabHistoryResponse, CollabSnapshotResponse, CollabRestoreResponse, SaveSphereImportRun, SaveSphereTrashSummary, SaveSpherePurgePreview, SaveSpherePurgeResponse, HubProvisioningResponse } from '../hub/index.js';
import { COLLAB_MAX_CONTROL_BYTES, COLLAB_MAX_FRAME_BYTES } from '../hub/collab.schema.js';
import { isOwnerViewTopic } from '../hub/owner-view-topics.js';
import type { OwnerViewTopic } from '../hub/owner-view-topics.js';
import { SAVESPHERE_AGENT_METHODS, SAVESPHERE_CHANGE_ITEMS_MAX } from './savesphere-agent.js';
import type { SaveSphereAgentMethodMap, SaveSphereLocalChange, SaveSphereLocalStatus } from './savesphere-agent.js';
import { CAPTURE_AGENT_METHODS, parseCaptureChangedEvent } from './capture-agent.js';
import type { AgentCaptureChangedEvent, CaptureAgentMethodMap } from './capture-agent.js';
import { WATCH_CAPTURE_AGENT_METHODS } from './watch-capture-agent.js';
import type { WatchCaptureAgentMethodMap } from './watch-capture-agent.js';
import { MIRROR_AGENT_METHODS } from './mirror-agent.js';
import { NOTIFY_AGENT_METHODS, parseToastRequest } from './savesphere-notify-agent.js';
import type { NotifyAgentMethodMap, SaveSphereToastRequest } from './savesphere-notify-agent.js';
import { VAULT_AGENT_METHODS } from './savesphere-vault-agent.js';
import type { VaultAgentMethodMap } from './savesphere-vault-agent.js';
import { OWNER_AGENT_METHODS } from './owner-bridge.js';
import type { OwnerAgentMethodMap } from './owner-bridge.js';
import type { MirrorAgentMethodMap } from './mirror-agent.js';
import type { EntityCommit, EntityCommitResult, KvMutation, ResetKind, StoreHealth, DeviceStoreBoot } from './device-store.model.js';

/** Row shapes exchanged with the state service; payloads are opaque JSON. */
export interface AgentHistoryRecord { id: string; toolId: string; createdAt: number; sizeBytes: number; payload: unknown }
export interface AgentNetworkRun { id: string; createdAt: number; sizeBytes: number; payload: unknown }
export type JournalEngine = 'fs' | 'sys';
/** An fs/sys mutation journal entry. Only `planId` (the key) and `appliedAt` (ISO, the ordering key) are interpreted. */
export interface AgentJournalEntry { planId: string; appliedAt: string; [field: string]: unknown }
export type AgentSecretPurpose = string;
/** Presence and bookkeeping only: the agent never holds plaintext (main encrypts and decrypts with safeStorage). */
export interface AgentSecretStatus {
  purpose: AgentSecretPurpose; isSet: boolean; needsReentry: boolean; createdAt: string | null; lastUsedAt: string | null;
}
export interface AgentSnapshotHeader { kind: string; id: string; createdAt: number; header: unknown }
/** Reset step one as the agent reports it; main wraps `digest` into an expiring token before the renderer sees it. */
export interface AgentResetPreview {
  kind: ResetKind; counts: Record<string, number>; keepsIdentity: boolean; wipesSecrets: boolean; digest: string;
  enrolled: boolean; unsent: { pending: number; quarantined: number; stranded: number }; pendingOps: number;
  /** Only with `deleteFromHub`: what the Hub would clear plus its confirmation (kept by the agent; apply needs no id). */
  hub?: { recordCount: number; deviceCount: number; confirmationId: string; expiresAt: string };
}
/** Step one of "Continue standalone" after a revocation; nothing changes until `sync.standalone.apply`. */
export interface AgentStandalonePreview {
  /** Ops that were never delivered (pending, quarantined, stranded) and are dropped; the data itself stays. */
  strandedOps: number; records: number; /** The fresh environment id the records move to. */ environmentId: string;
  confirmToken: string; digest: string; /** ISO-8601. */ expiresAt: string;
}
/** Hub enrollment as the renderer may see it: never any key material. */
export interface AgentHubEnrollment {
  state: 'enrolled' | 'revoked'; hubInstanceId: string; environmentId: string; hubUrl: string; protocolVersion: number;
  spkiActive: string; spkiNext: string | null; enrolledAt: string; lastContactAt: string | null; revokedAt: string | null;
  /** The highest Hub authority epoch this device has seen (PD-071); 1 for an enrollment that never reported one. */
  authorityEpoch: number;
  /**
   * How this device verifies the Hub (Milestone 838): `pinned` (the leaf SPKI pin, the default) or `public-ca` (the public CA chain and host name for
   * `trustDomain`, used for the managed Cloudflare Tunnel). Absent from older agents, meaning `pinned`. `trustDomain` is set exactly when `public-ca`.
   */
  trustMode?: 'pinned' | 'public-ca';
  trustDomain?: string | null;
}
/** Hub connection state machine (PD-034). `standalone` means no enrollment. `authority-changed`: the Hub is no longer the one this device enrolled with (PD-073). */
export type AgentHubState = 'standalone' | 'connecting' | 'online' | 'offline' | 'revoked' | 'incompatible' | 'untrusted-tls' | 'authority-changed';
/** Why the device stopped trusting the Hub it answered: it was retired, it is another instance, or its epoch is older than one already seen. */
export type AgentHubAuthorityReason = 'transferred' | 'instance-changed' | 'epoch-lower';
export interface AgentHubStatus {
  state: AgentHubState; lastError: string | null; lastContactAt: string | null; ownerSignedIn: boolean; enrollment: AgentHubEnrollment | null;
  /** From the last public hello; null until one succeeded. */
  hubVersion: string | null;
  /** Whether the Hub trusts this device for owner recovery (GET /devices/self); null until known or when not connected. */
  recoveryTrusted: boolean | null;
  /** Undelivered ops (pending, quarantined, stranded): disclosed before unenrolling or continuing standalone. */
  pendingOps: number;
  /** Set only in the `authority-changed` state: what the Hub reported (null fields when it did not say). */
  authority: { reason: AgentHubAuthorityReason; hubInstanceId: string | null; epoch: number | null } | null;
  /**
   * What the Hub's last hello ADVERTISED when it differs from this device's trust (for example a pinned device whose Hub now offers `public-ca`
   * for a tunnel domain). Information only: the device never applies it; moving between modes is the explicit `hub.reconnect` with `trustChange`.
   */
  trustOffer?: { mode: 'pinned' | 'public-ca'; domain: string | null } | null;
}
/** Typed enrollment failures (the RPC error `code`). */
export type AgentHubEnrollError =
  | 'invalid-pairing-string' | 'already-enrolled' | 'tls-pin-mismatch' | 'hub-unreachable' | 'incompatible' | 'pairing-rejected' | 'dpapi-unavailable' | 'conflict'
  /** `hub.reconnect` only: no enrollment to reconnect, a healthy connection (nothing to repair), or the recovery snapshot taken first failed. */
  | 'not-enrolled' | 'not-reconnectable' | 'snapshot-failed'
  /** Milestone 838: the pairing string would change how the device verifies its Hub (pinned <-> public CA, or another public domain) and no matching `trustChange` came with the request. */
  | 'trust-change-unconfirmed'
  /** Milestone 838: a public-CA origin was refused before any connection (not https, not the enrolled domain, an IP literal or a name no public CA issues for). */
  | 'trust-origin-refused';
/** Typed failures of `hub.bootstrapLocal` (besides the enrollment ones and `hub-*` codes). */
export type AgentHubBootstrapError = 'handoff-missing' | 'handoff-expired' | 'already-bootstrapped';
export interface AgentHubBootstrapResult {
  recoveryCodes: string[]; status: AgentHubStatus;
  /** Set when the Hub was bootstrapped (the recovery codes are real) but a later step failed; this device is then not paired or not signed in. */
  followUpError?: { code: string; message: string };
}
export interface AgentHubProbe {
  found: boolean; bootstrapped: boolean | null; hubInstanceId: string | null; spkiSha256: string | null;
  compatibility: 'compatible' | 'client-too-old' | 'hub-too-old' | null;
  hubVersion: string | null;
}
/** Device-side view of the Hub connection for the Endpoint & Exposure section (no credential; pins are public keys). */
export type AgentDiagnosticsState = 'standalone' | 'enrolled' | 'unreachable' | 'untrusted-certificate' | 'incompatible' | 'revoked' | 'authority-changed';
export interface AgentDiagnostics {
  state: AgentDiagnosticsState;
  /** The enrolled Hub URL without query or fragment; null when standalone. */
  hubUrl: string | null;
  pins: { active: string | null; next: string | null; proxy: string[] };
  lastContactAt: string | null;
  /** Round trip of a public hello through the pinned transport; null when it did not complete. */
  latencyMs: number | null;
  protocol: { clientProtocol: number; hubProtocol: number | null; compatibility: 'compatible' | 'client-too-old' | 'hub-too-old' | null; hubVersion: string | null };
  /** Hub clock minus this device's clock, from the response `Date` header, rounded to seconds; null when unknown. */
  clockSkewSeconds: number | null;
  sync: { cursor: number; pending: number; conflicts: number; quarantined: number; paused: boolean } | null;
  /** Message of the failed probe, if any. */
  probeError: string | null;
  checkedAt: string;
}
export interface AgentHubOwnerStatus { signedIn: boolean; displayName: string | null; expiresAt: string | null }
/** Pushed to connected desktops (no `id`) whenever the Hub connection state changes. */
export interface AgentHubStatusEvent { type: 'event'; event: 'hub.status'; status: AgentHubStatus }

/** Device-facing sync phase (mirrors `SyncPhase` in `@dude-devtools/sync`; contracts cannot depend on it). */
export type AgentSyncPhase = 'standalone' | 'needs-first-sync' | 'idle' | 'syncing' | 'offline' | 'paused' | 'revoked' | 'hub-outdated' | 'needs-reconcile' | 'error';
export interface AgentSyncStatus {
  phase: AgentSyncPhase; lastSyncAt: string | null; cursor: number; headRevision: number | null;
  pending: number; held: number; quarantined: number; stranded: number; conflicts: number;
  categories: Record<SyncCategory, boolean>; lastError: string | null;
}
/** A local change the renderer must learn about; for `setting` entities `namespace`/`key`/`value` are also set. */
export interface AgentAppliedChange {
  entityType: string; entityId: string; deleted: boolean; payload: unknown | null; namespace?: string; key?: string; value?: unknown;
}
export type SyncConflictKind = 'edit-edit' | 'edit-delete' | 'delete-edit' | 'first-sync';
/** One unresolved sync conflict with both versions (payloads are the entities' JSON). */
export interface SyncConflictView {
  id: number; entityType: string; entityId: string; kind: SyncConflictKind; category: SyncCategory | null; name: string | null;
  localPayload: unknown | null; localDeleted: boolean; basePayload: unknown | null; remotePayload: unknown | null; remoteDeleted: boolean;
  remoteRevision: number | null; fields: string[]; detectedAt: string; canKeepBoth: boolean;
}
export type SyncConflictChoice = 'hub' | 'mine' | 'both';
/** An outbox op the Hub rejected (or that was too large); it never sends again until retried. */
export interface QuarantinedOpView {
  opId: string; entityType: string; entityId: string; category: SyncCategory | null; opKind: 'upsert' | 'delete'; reason: string | null;
  attempts: number; lastAttemptAt: string | null; createdAt: string; updatedAt: string;
}
export interface QuarantinedOpExport extends QuarantinedOpView { schemaVersion: number; basedOnRevision: number | null; payload: unknown | null }
export type SyncCategoryFlags = Partial<Record<SyncCategory, boolean>>;
/** What to do with one category on the first sync: combine both sides, take the Hub's copy, or leave the category off. */
export type FirstSyncChoice = 'merge' | 'use-hub' | 'keep-local';
export interface FirstSyncEntityRef { entityType: string; entityId: string; name: string | null }
/** Same-type items with the same name but different ids on this device and on the Hub. */
export interface FirstSyncNameCollision { entityType: string; name: string; localId: string; hubId: string }
export interface FirstSyncCategoryPreview {
  category: SyncCategory; label: string; sensitivity: 'non-sensitive' | 'sensitive'; defaultEnabled: boolean;
  localCount: number; hubCount: number; sameIdIdentical: number; sameIdDifferent: FirstSyncEntityRef[];
  sameNameDifferentId: FirstSyncNameCollision[];
  /** Items that exist only on this device (merge uploads them). */
  localOnly: number; hubOnly: number;
  /** What leaves this device if the category is synced. */
  disclosure: string;
  recommended: FirstSyncChoice;
}
/** Step one of the first sync. `confirmToken` is set when a choice could replace local data; it is single use and expires. */
export interface FirstSyncPreview {
  asOfRevision: number; digest: string; categories: FirstSyncCategoryPreview[];
  confirmToken: string | null; expiresAt: string | null;
}
/** Pushed to connected desktops (no `id`) whenever the sync status changes. */
export interface AgentSyncStatusEvent { type: 'event'; event: 'sync.status'; status: AgentSyncStatus }
/** Pushed after remote changes (or a conflict resolution) were written locally. */
export interface AgentSyncAppliedEvent { type: 'event'; event: 'sync.applied'; changes: AgentAppliedChange[] }
/** Pushed when the Hub says an owner admin view changed (PD-113). Carries the topic only, never content; the renderer refetches what it shows. */
export interface AgentHubViewChangedEvent { type: 'event'; event: 'hub.viewChanged'; topic: OwnerViewTopic }
/**
 * Pushed when the Hub created a notification this device may read (PD-109/PD-110: the owner is signed in here, or the Hub granted this device
 * notification access). Carries what an OS notification needs (id, kind, severity, title), never the body; the renderer refetches the list.
 */
export interface AgentHubNotificationEvent { type: 'event'; event: 'hub.notification'; notification: NotificationEventData }
/**
 * Hub collaboration relay (PD-106). The Agent holds the pinned collaboration socket and passes opaque frames between it and the renderer:
 * a JSON control frame as `text`, a binary `[channel][kind][payload]` frame as `base64` (the pipe carries JSON). It depends on neither Yjs nor
 * `@dude-devtools/collab-doc`; every hop enforces `COLLAB_MAX_CONTROL_BYTES` / `COLLAB_MAX_FRAME_BYTES`.
 */
export type CollabRelayFrame = { kind: 'control'; text: string } | { kind: 'binary'; base64: string };
/**
 * Why the Agent will not open (or keep) the collaboration socket. `hub-offline` and `first-sync-pending` clear by themselves; the rest need
 * the user to act (pair again, reconcile, finish the first sync decision elsewhere).
 */
export type CollabRefusalReason = 'not-enrolled' | 'revoked' | 'authority-changed' | 'untrusted-tls' | 'incompatible' | 'needs-reconcile' | 'hub-offline' | 'first-sync-pending';
export const COLLAB_TRANSIENT_REFUSALS: readonly CollabRefusalReason[] = ['hub-offline', 'first-sync-pending'];
export const isCollabRefusalTransient = (reason: unknown): boolean => (COLLAB_TRANSIENT_REFUSALS as readonly unknown[]).includes(reason);
const COLLAB_REFUSALS: readonly string[] = ['not-enrolled', 'revoked', 'authority-changed', 'untrusted-tls', 'incompatible', 'needs-reconcile', 'hub-offline', 'first-sync-pending'];
export const isCollabRefusalReason = (value: unknown): value is CollabRefusalReason => typeof value === 'string' && COLLAB_REFUSALS.includes(value);
/** The longest base64 text a binary relay frame may carry (the encoding of `COLLAB_MAX_FRAME_BYTES`). */
export const COLLAB_MAX_FRAME_BASE64_LENGTH = Math.ceil(COLLAB_MAX_FRAME_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** The frame when `value` is exactly a well-formed, size-capped relay frame, else null. Returns a fresh object holding only the known fields. */
export function parseCollabRelayFrame(value: unknown): CollabRelayFrame | null {
  if (!isRecord(value)) return null;
  if (value['kind'] === 'control') {
    const text = value['text'];
    // UTF-8 never takes fewer bytes than UTF-16 code units, so the length is a cheap first cut before measuring.
    if (typeof text !== 'string' || text.length === 0 || text.length > COLLAB_MAX_CONTROL_BYTES || utf8Length(text) > COLLAB_MAX_CONTROL_BYTES) return null;
    return { kind: 'control', text };
  }
  if (value['kind'] === 'binary') {
    const base64 = value['base64'];
    if (typeof base64 !== 'string' || base64.length === 0 || base64.length > COLLAB_MAX_FRAME_BASE64_LENGTH || base64.length % 4 !== 0 || !BASE64.test(base64)) return null;
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
    if ((base64.length / 4) * 3 - padding > COLLAB_MAX_FRAME_BYTES) return null;
    return { kind: 'binary', base64 };
  }
  return null;
}
function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i += 1; }
    else bytes += 3;
  }
  return bytes;
}
/**
 * `closed` with `willRetry` true means the Agent reconnects on its own while the renderer keeps the link; `willRetry` false means the Agent
 * dropped the hold (the renderer must open again, or stop for good when `reason` is not transient). `code` is the Hub's close code when there was one;
 * `reason` is a `CollabRefusalReason` when the gate stopped the socket, else a short transport label.
 */
export interface CollabRelayState { state: 'connecting' | 'open' | 'closed'; code?: number; reason?: string; willRetry?: boolean }
const COLLAB_STATES: readonly string[] = ['connecting', 'open', 'closed'];
/** A Hub frame for the renderer, pushed only to the desktop connection that holds the socket. */
export type AgentCollabFrameEvent = { type: 'event'; event: 'collab.frame' } & CollabRelayFrame;
export type AgentCollabStateEvent = { type: 'event'; event: 'collab.state' } & CollabRelayState;
/** The SaveSphere replica's status changed (a run started or ended, the category flipped, the budget moved). Carries the status itself; local content is never in it. */
export interface AgentSaveSphereStatusEvent { type: 'event'; event: 'savesphere.status'; status: SaveSphereLocalStatus }
/** Replica rows changed: ids only, never titles or bodies; the renderer refetches what it shows. `source: 'sync'` means the Hub changed them (a note's document may need reloading). */
export interface AgentSaveSphereChangedEvent { type: 'event'; event: 'savesphere.changed'; change: SaveSphereLocalChange }
/** The Agent's reminder sweeper decided a desktop toast may be shown now (32-SS5, Milestone 1040): a content-free request that only Electron main reads and raises. */
export interface AgentSaveSphereNotifyToastEvent { type: 'event'; event: 'savesphere.notify.toast'; toast: SaveSphereToastRequest }
export type AgentEvent = AgentSaveSphereNotifyToastEvent | AgentCaptureChangedEvent | AgentSaveSphereStatusEvent | AgentSaveSphereChangedEvent | AgentHubStatusEvent | AgentSyncStatusEvent | AgentSyncAppliedEvent | AgentHubViewChangedEvent | AgentHubNotificationEvent | AgentCollabFrameEvent | AgentCollabStateEvent;
export type AgentEventName = AgentEvent['event'];
function parseSaveSphereChange(frame: Record<string, unknown>): AgentEvent | null {
  const change = frame['change'];
  if (!isRecord(change)) return null;
  const { source, items, itemsTruncated, docs, state, outbox, blobs } = change;
  if (source !== 'local' && source !== 'sync') return null;
  const ids = (v: unknown): v is string[] => Array.isArray(v) && v.length <= SAVESPHERE_CHANGE_ITEMS_MAX && v.every((id) => typeof id === 'string' && id.length <= 64);
  if (!ids(items) || !ids(docs) || typeof itemsTruncated !== 'boolean' || typeof state !== 'boolean' || typeof outbox !== 'boolean' || typeof blobs !== 'boolean') return null;
  return { type: 'event', event: 'savesphere.changed', change: { source, items: [...items], itemsTruncated, docs: [...docs], state, outbox, blobs } };
}
function isRecord(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
/** Shape check for a push frame; unknown events return null so clients ignore frames they do not know. */
export function parseAgentEvent(frame: unknown): AgentEvent | null {
  if (!isRecord(frame) || frame['type'] !== 'event') return null;
  if ((frame['event'] === 'hub.status' || frame['event'] === 'sync.status') && isRecord(frame['status'])) return frame as unknown as AgentEvent;
  if (frame['event'] === 'savesphere.status' && isRecord(frame['status'])) return frame as unknown as AgentEvent;
  if (frame['event'] === 'savesphere.changed') return parseSaveSphereChange(frame);
  if (frame['event'] === 'savesphere.notify.toast') {
    const toast = parseToastRequest(frame['toast']);
    return toast === null ? null : { type: 'event', event: 'savesphere.notify.toast', toast };
  }
  if (frame['event'] === 'capture.changed') return parseCaptureChangedEvent(frame);
  if (frame['event'] === 'sync.applied' && Array.isArray(frame['changes'])) return frame as unknown as AgentEvent;
  if (frame['event'] === 'hub.viewChanged' && isOwnerViewTopic(frame['topic'])) return frame as unknown as AgentEvent;
  if (frame['event'] === 'hub.notification' && isRecord(frame['notification'])) {
    const { id, kind, severity, title } = frame['notification'];
    if (typeof id === 'string' && typeof kind === 'string' && typeof severity === 'string' && typeof title === 'string') return frame as unknown as AgentEvent;
  }
  if (frame['event'] === 'collab.frame') {
    const parsed = parseCollabRelayFrame(frame);
    return parsed === null ? null : { type: 'event', event: 'collab.frame', ...parsed };
  }
  if (frame['event'] === 'collab.state') {
    const { state, code, reason, willRetry } = frame;
    if (typeof state !== 'string' || !COLLAB_STATES.includes(state)) return null;
    if (code !== undefined && (typeof code !== 'number' || !Number.isInteger(code) || code < 0 || code > 65535)) return null;
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 64)) return null;
    if (willRetry !== undefined && typeof willRetry !== 'boolean') return null;
    return {
      type: 'event', event: 'collab.state', state: state as CollabRelayState['state'],
      ...(code === undefined ? {} : { code: code as number }), ...(reason === undefined ? {} : { reason: reason as string }), ...(willRetry === undefined ? {} : { willRetry: willRetry as boolean }),
    };
  }
  return null;
}
export interface LegacyImportResult { status: 'none' | 'done' | 'partial'; imported: Record<string, number>; warnings: string[] }

/**
 * Warm standby puller (32-SS1, Milestone 849, PD-151). The Device Agent mirrors the Hub's encrypted backup repositories into a folder the user
 * chose, by PULLING over its device token (the Hub never pushes). `not-configured`: no folder chosen; `not-enrolled`: no Hub; `waiting-for-hub`:
 * the Hub connection is not online (the connection manager's own reconnect back-off applies); `no-grant`: the Hub answered 403 (the owner has not
 * run `dude-devtools-hub standby grant <deviceId>`), retried only at the slow interval; `backing-off`: a failure, retried with exponential back-off.
 */
export type AgentStandbyPhase = 'not-configured' | 'not-enrolled' | 'waiting-for-hub' | 'idle' | 'pulling' | 'no-grant' | 'backing-off';
export interface AgentStandbyRepositoryStatus {
  /** The Hub's destination id; the mirror is `<folder>\<id>` (a backup v2 repository: `repo`, `packs\`, `manifests\`). */
  id: string; label: string; lastBackupId: string | null; manifests: number; packs: number; bytes: number;
}
export interface AgentStandbyStatus {
  phase: AgentStandbyPhase;
  /** The user-chosen standby folder (absolute), or null. */
  folder: string | null;
  /** This device's id, for the owner's `dude-devtools-hub standby grant <deviceId>`; null while the store has none. */
  deviceId: string | null;
  /** ISO-8601 times. */
  lastAttemptAt: string | null; lastSuccessAt: string | null; nextRunAt: string | null;
  /** When the Hub granted this device (from the last successful listing). */
  grantedAt: string | null;
  /** A short code (`no-grant`, `unauthorized`, `rate-limited`, `hub-unreachable`, `folder-unavailable`, `folder-error`, `hostile-listing`, `size-mismatch`, `hub-protocol`, `hub-<code>`) and a message without paths or credentials. */
  lastError: { code: string; message: string } | null;
  /** Bytes downloaded by the last completed run, and the total size of what the mirror holds after it. */
  lastRunBytes: number; mirrorBytes: number;
  repositories: AgentStandbyRepositoryStatus[];
  /** Set while `pulling`. */
  progress: { objectsDone: number; objectsTotal: number; bytesDone: number; bytesTotal: number } | null;
}

/**
 * Closed method table of the Device Agent RPC (main to agent). Main validates every request against
 * `AGENT_METHODS`; anything else is rejected before it reaches the agent.
 */
export interface AgentMethodMap extends SaveSphereAgentMethodMap, CaptureAgentMethodMap, WatchCaptureAgentMethodMap, MirrorAgentMethodMap, NotifyAgentMethodMap, VaultAgentMethodMap, OwnerAgentMethodMap {
  /** The store is opened from the startup config; this reports its health. */
  'store.open': { params: Record<string, never>; result: StoreHealth };
  'store.health': { params: Record<string, never>; result: StoreHealth };
  'store.hydrate': { params: Record<string, never>; result: DeviceStoreBoot };
  'kv.commit': { params: { mutations: KvMutation[] }; result: { count: number } };
  'entity.commit': { params: EntityCommit; result: EntityCommitResult };
  'entity.importMany': {
    params: { entityType: string; items: Array<{ entityId: string; payload: unknown }> };
    result: { ok: true; count: number; backpressure: boolean } | { ok: false; error: string };
  };
  'history.add': { params: { entry: AgentHistoryRecord }; result: { ok: true; evicted: number } | { ok: false; error: string } };
  'history.list': { params: { toolId?: string; limit?: number }; result: AgentHistoryRecord[] };
  'history.get': { params: { id: string }; result: AgentHistoryRecord | null };
  'history.remove': { params: { id: string }; result: { ok: true } };
  'history.clear': { params: Record<string, never>; result: { ok: true } };
  'history.clearTool': { params: { toolId: string }; result: { ok: true } };
  'network.add': { params: { run: AgentNetworkRun }; result: { ok: true; evicted: number } | { ok: false; error: string } };
  'network.list': { params: { limit?: number }; result: AgentNetworkRun[] };
  'network.get': { params: { id: string }; result: AgentNetworkRun | null };
  'network.remove': { params: { id: string }; result: { ok: true } };
  'network.clear': { params: Record<string, never>; result: { ok: true } };
  'journal.append': { params: { engine: JournalEngine; entry: AgentJournalEntry }; result: { ok: true } };
  /** Newest first. */
  'journal.list': { params: { engine: JournalEngine; limit?: number }; result: AgentJournalEntry[] };
  'journal.get': { params: { engine: JournalEngine; planId: string }; result: AgentJournalEntry | null };
  'journal.update': { params: { engine: JournalEngine; planId: string; entry: AgentJournalEntry }; result: { ok: boolean } };
  'journal.remove': { params: { engine: JournalEngine; planId: string }; result: { ok: true } };
  /** Drops the oldest entries beyond `keep` and returns them (so main can delete their backups). */
  'journal.trim': { params: { engine: JournalEngine; keep: number }; result: { removed: AgentJournalEntry[] } };
  'snapshots.upsert': { params: { kind: string; id: string; createdAt: number; header: unknown }; result: { ok: true } };
  'snapshots.list': { params: { kind: string }; result: AgentSnapshotHeader[] };
  'snapshots.get': { params: { kind: string; id: string }; result: AgentSnapshotHeader | null };
  'snapshots.remove': { params: { kind: string; id: string }; result: { ok: boolean } };
  'powershell.add': { params: { entry: { id: string; completedAt?: string; startedAt?: string; [field: string]: unknown } }; result: { ok: true } };
  'powershell.list': { params: Record<string, never>; result: unknown[] };
  'powershell.clear': { params: Record<string, never>; result: { ok: true } };
  'docs.get': { params: { name: string }; result: unknown | null };
  'docs.set': { params: { name: string; value: unknown }; result: { ok: true } };
  'docs.remove': { params: { name: string }; result: { ok: boolean } };
  'secrets.status': { params: { purpose: AgentSecretPurpose }; result: AgentSecretStatus };
  'secrets.list': { params: Record<string, never>; result: AgentSecretStatus[] };
  /** Main encrypts with safeStorage and passes the ciphertext; the agent stores it atomically with its reference. */
  'secrets.set': { params: { purpose: AgentSecretPurpose; ciphertext: Uint8Array }; result: AgentSecretStatus };
  'secrets.remove': { params: { purpose: AgentSecretPurpose }; result: AgentSecretStatus };
  /** Main-only: returns stored ciphertext for decryption in main; never exposed to the renderer. */
  'secrets.getCiphertext': { params: { purpose: AgentSecretPurpose }; result: { ciphertext: Uint8Array | null } };
  'device.rename': { params: { displayName: string }; result: { ok: true; displayName: string } | { ok: false; error: string } };
  /** `deleteFromHub` (clear-data, enrolled, owner session signed in on the agent) adds the Hub clear preview. Errors: `not-enrolled`, `owner-session-required`, `hub-*`. */
  'reset.preview': { params: { kind: ResetKind; deleteFromHub?: boolean }; result: AgentResetPreview };
  /** `digest` is the one from the preview; a mismatch fails with `stale-preview`. */
  'reset.apply': { params: { kind: ResetKind; digest: string; deleteFromHub?: boolean }; result: { ok: true; hubStillListsDevice?: boolean; hubDeleted?: number } | { ok: false; error: string } };
  /** Public Hub enrollment, or null when standalone. Deliberately carries no key material. */
  'hub.enrollment': { params: Record<string, never>; result: AgentHubEnrollment | null };
  'hub.status': { params: Record<string, never>; result: AgentHubStatus };
  /** Device-side connectivity report: one public hello over the pinned transport plus the tracked enrollment and sync state. Never throws for network failures (they map to `state`). */
  'hub.diagnostics': { params: Record<string, never>; result: AgentDiagnostics };
  'hub.probeLocal': { params: { port?: number }; result: AgentHubProbe };
  /** Public, credential-free Hub TLS info (pinned channel): the active pin, source and the public local-CA root. Errors: `not-enrolled`, `hub-*`. */
  'hub.tlsCertificates': { params: Record<string, never>; result: TlsCertificatesResponse };
  /**
   * "Test from this device": GET /reachability/echo against the supplied PUBLIC origin with a device token (fetched from the enrolled Hub URL).
   * TLS: the enrollment pins, else ordinary system-CA validation; neither passing fails with `untrusted-tls`. No redirects, 10 s, 16 KiB.
   * Errors: `invalid-url`, `not-enrolled`, `untrusted-tls`, `hub-unreachable`, `hub-*`.
   */
  'hub.reachabilityEcho': { params: { publicUrl: string }; result: ReachabilityEchoResponse & { rttMs: number } };
  'hub.enroll': { params: { pairingString: string }; result: AgentHubStatus };
  /**
   * Reconnects an ENROLLED device whose Hub changed (authority-changed), whose certificate no longer matches, whose enrollment was
   * revoked, that cannot reach its Hub (offline or still connecting: the Hub may have moved to a new address while the old one is
   * gone), or that is blocked by the reconcile flag (PD-073); never one that is online: same device id, new key, local data and outbox untouched, bookkeeping
   * reset so the first-sync preview runs again. `acknowledged` must be exactly `true` (no incidental triggering); a recovery
   * snapshot is taken first. Errors: enrollment codes plus `not-enrolled`, `not-reconnectable`, `snapshot-failed`, `invalid-params`.
   */
  'hub.reconnect': {
    params: {
      pairingString: string; acknowledged: true;
      /** Required when the pairing string's trust differs from the enrollment's (mode or public domain); must equal the string's trust exactly (`{ mode: 'public-ca', domain }` or `{ mode: 'pinned', domain: null }`). */
      trustChange?: { mode: 'pinned' | 'public-ca'; domain: string | null };
    };
    result: AgentHubStatus;
  };
  /**
   * First-run local Hub setup: reads and deletes `%LOCALAPPDATA%\DUDE-DevTools\hub-handoff-<nonce>.json` (written by the elevated
   * `dude-devtools-hub setup-token --deliver-to`), bootstraps the Hub, self-enrolls through the normal pairing path and signs the
   * owner in. Errors: `handoff-missing`, `handoff-expired`, `already-bootstrapped`, `tls-pin-mismatch`, enrollment codes, `hub-*`.
   */
  'hub.bootstrapLocal': { params: { nonce: string; environmentName: string; ownerDisplayName: string; password: string }; result: AgentHubBootstrapResult };
  /** Online: tells the Hub then clears. Offline: `hub-unreachable` unless `force`, which clears locally only. */
  'hub.unenroll': { params: { force?: boolean }; result: { ok: true; hubStillListsDevice: boolean; /** Undelivered ops dropped by the conversion to standalone (the data stays). */ droppedOps: number } };
  /** The password is only a parameter; the owner bearer lives in agent memory and is never returned. */
  'hub.owner.signIn': { params: { password: string }; result: AgentHubOwnerStatus };
  'hub.owner.signOut': { params: Record<string, never>; result: { ok: true } };
  'hub.owner.status': { params: Record<string, never>; result: AgentHubOwnerStatus };
  'hub.owner.listDevices': { params: Record<string, never>; result: DeviceListResponse };
  'hub.owner.syncSummary': { params: Record<string, never>; result: SyncSummary };
  /** Owner read of who is online and what each opted-in device is showing (PD-108). Held in Hub memory only. */
  'hub.owner.presence': { params: Record<string, never>; result: PresenceResponse };
  'hub.owner.diagnostics': { params: Record<string, never>; result: HubDiagnosticsReport };
  /** `reattachDeviceId` binds the code to a restored device row that needs re-pairing (PD-072); step-up and error mapping are the route's. */
  'hub.owner.createPairingCode': { params: { host?: string; reattachDeviceId?: string }; result: PairingCodeResponse };
  /** Owner read of the Hub's backup state; a transferred Hub answers the distinct `hub-transferred` error. */
  'hub.owner.backupStatus': { params: Record<string, never>; result: BackupStatusResponse };
  'hub.owner.provisioningStatus': { params: Record<string, never>; result: HubProvisioningResponse };
  'hub.owner.renameDevice': { params: { deviceId: string; displayName: string }; result: DeviceInfo };
  'hub.owner.revokeDevicePreview': { params: { deviceId: string }; result: ConfirmPreview };
  'hub.owner.revokeDevice': { params: { deviceId: string; confirmToken: string }; result: { ok: true } };
  'hub.owner.setRecoveryTrust': { params: { deviceId: string; password: string; trusted: boolean }; result: DeviceInfo };
  /** Owner bearer (always stepped up): grants or revokes a desktop's notification-reader grant (PD-110). Errors: `owner-not-signed-in`, `hub-*` (400 browser row, 409 ended device). */
  'hub.owner.setNotificationsAccess': { params: { deviceId: string; enabled: boolean }; result: DeviceInfo };
  'hub.owner.listSessions': { params: Record<string, never>; result: SessionListResponse };
  'hub.owner.revokeSession': { params: { sessionId: string }; result: { ok: true } };
  'hub.owner.revokeAllPreview': { params: Record<string, never>; result: ConfirmPreview };
  'hub.owner.revokeAll': { params: { confirmToken: string }; result: { ok: true } };
  'hub.owner.listAudit': { params: { beforeSeq?: number; limit?: number }; result: AuditListResponse };
  'hub.owner.listSecurityAlerts': { params: Record<string, never>; result: SecurityAlertsResponse };
  'hub.owner.markSecurityAlertsSeen': { params: { upToSeq: number }; result: { ok: true } };
  'hub.owner.recoveryCodesPreview': { params: Record<string, never>; result: ConfirmPreview };
  'hub.owner.regenerateRecoveryCodes': { params: { confirmToken: string }; result: RecoveryCodesResponse };
  'hub.owner.changePassword': { params: { currentPassword: string; newPassword: string }; result: { ok: true } };
  /**
   * The desktop purge (32-SS5, Milestone 1044, PD-261; Destructive-Action Contract). Owner BEARER only (a bearer session is always stepped up), so they fail
   * `owner-not-signed-in` unless the owner is signed in on this Agent. `saveSphereTrashSummary` reads; `saveSpherePurgePreview` changes nothing and returns the Hub's
   * single-use token and the counts and bytes; `saveSpherePurge` sends the SAME selection with that token and ALWAYS `client: 'desktop'` (the Hub then audits
   * `savesphere.purge-desktop`). The Agent keeps no token and no answer.
   */
  'hub.owner.saveSphereTrashSummary': { params: Record<string, never>; result: SaveSphereTrashSummary };
  'hub.owner.saveSpherePurgePreview': { params: { itemIds?: string[] }; result: SaveSpherePurgePreview };
  'hub.owner.saveSpherePurge': { params: { itemIds?: string[]; confirmToken: string }; result: SaveSpherePurgeResponse };
  /** Owner read of the Hub's background jobs (PD-112; view-only). Errors: `owner-not-signed-in`, `owner-session-expired`, `hub-*`. */
  'hub.owner.jobs': { params: Record<string, never>; result: HubJobsResponse };
  /**
   * Folder import (32-SS3, Milestone 913; PD-197), MAIN-ONLY (no renderer channel): uploads the finished archive file at `path` (an absolute `.zip` the main process just wrote) through the resumable upload with
   * the owner bearer, then stages an import run of `sourceKind` for it. The renderer never supplies the path. Errors: `owner-not-signed-in`, `owner-session-expired`, `invalid`, `file-unreadable`, `hub-*`.
   */
  'hub.owner.stageImportFile': { params: { path: string; fileName: string; sourceKind: string }; result: SaveSphereImportRun };
  /**
   * One piece of adding a file to a note from this desktop (32-SS6, Milestone 1100), MAIN-ONLY: the resumable upload of the file at `path` with this DEVICE's token, stopped after about 16 MiB; repeat with the
   * returned `uploadId` until `done`, then `savesphere.attachments.add` adopts it. The path comes from the preload's `getPathForFile`, never from the renderer.
   */
  'savesphere.attach.piece': { params: { path: string; mime: string; uploadId: string | null }; result: { uploadId: string; receivedBytes: number; totalBytes: number; done: boolean; sha256: string | null } };
  /**
   * Hub notifications (PD-109/PD-110). The agent uses the owner bearer when the owner is signed in on this desktop, otherwise this device's token,
   * which the Hub accepts only for a device holding the notification-reader grant. Errors: `notifications-unavailable` (no owner session here and
   * no grant), `not-enrolled`, `hub-*`.
   */
  'notifications.list': { params: Record<string, never>; result: HubNotificationsResponse };
  'notifications.markRead': { params: { ids: string[] } | { all: true }; result: { ok: true } };
  'notifications.dismiss': { params: { id: string }; result: { ok: true } };
  /**
   * Device-assisted owner recovery (PD-029). The caller (desktop main) must have passed the user-presence gate first;
   * the new password is a parameter only. Errors: `not-trusted`, `owner-recovery-failed`, `hub-*`.
   */
  'hub.recoverOwner': { params: { newPassword: string }; result: { ok: true } };
  /**
   * What this device is showing (a tool or shell destination), or null to clear it. The renderer sends it only while `__device__:presenceShareActivity` is on.
   * The agent remembers the latest value and sends it on its realtime socket after every welcome of a Hub speaking protocol 3 or later; an older Hub is never sent it.
   * Not enrolled: a no-op. Held in Hub memory only and never audited (PD-108).
   */
  'presence.setActivity': { params: { activity: PresenceActivity | null }; result: { ok: true } };
  /**
   * Hub collaboration relay (PD-106). `collab.open` takes the pinned collaboration socket for the calling desktop connection (a different
   * connection displaces it) and answers at once; progress comes as `collab.state` pushes and Hub frames as `collab.frame` pushes, only to
   * that connection. Refused with a reason unless the device is online, first-synced, free of reconcile/authority flags and the authority
   * check holds. `collab.send` relays one frame (a control frame must be a `subscribe` or `unsubscribe`; hello and heartbeat belong to the
   * Agent) and drops it while the socket is not yet welcomed; errors: `invalid-params`, `collab-not-open`. `collab.close` lets go (the
   * socket lingers briefly in case a renderer reload asks again).
   */
  'collab.open': { params: Record<string, never>; result: { ok: true } | { ok: false; reason: CollabRefusalReason; message: string } };
  'collab.send': { params: CollabRelayFrame; result: { ok: true } };
  'collab.close': { params: Record<string, never>; result: { ok: true } };
  /**
   * Markdown Workspace Hub rooms and kept documents (PD-104), always with this device's token (a device may host, join and keep rooms; it gains
   * no owner right). Keeping, listing and deleting kept documents need the `collab-documents` category on for this device: a Hub refusal is
   * `hub-forbidden`. Errors: `not-enrolled`, `invalid-params`, `hub-*`.
   */
  'collab.rooms.list': { params: Record<string, never>; result: CollabRoomsResponse };
  'collab.rooms.create': { params: { name: string }; result: CollabRoom };
  'collab.rooms.keep': { params: { roomId: string; title: string }; result: KeepCollabRoomResponse };
  'collab.documents.list': { params: Record<string, never>; result: CollabDocumentsResponse };
  'collab.documents.delete': { params: { id: string }; result: { ok: true } };
  /** Document history (PD-105), always with this device's token; each needs the document's sync category on for this device (`hub-forbidden`). Errors: `not-enrolled`, `invalid-params`, `hub-*`. */
  'collab.history.list': { params: { doc: string }; result: CollabHistoryResponse };
  'collab.history.get': { params: { snapshotId: string }; result: CollabSnapshotResponse };
  'collab.history.restore': { params: { snapshotId: string }; result: CollabRestoreResponse };
  'sync.status': { params: Record<string, never>; result: AgentSyncStatus };
  /** Enabling a category re-fetches it from the Hub (a snapshot rebase). */
  'sync.setCategories': { params: { categories: SyncCategoryFlags }; result: AgentSyncStatus };
  'sync.setPaused': { params: { paused: boolean }; result: AgentSyncStatus };
  /** Runs a sync cycle now and resolves with the status once it ended. */
  'sync.now': { params: Record<string, never>; result: AgentSyncStatus };
  'sync.conflicts.list': { params: Record<string, never>; result: SyncConflictView[] };
  'sync.conflicts.resolve': { params: { id: number; choice: SyncConflictChoice }; result: { ok: true; changes: AgentAppliedChange[] } | { ok: false; error: string } };
  'sync.quarantine.list': { params: Record<string, never>; result: QuarantinedOpView[] };
  /** Returns the ops (all, or the given ids) to pending; resolves with how many moved. */
  'sync.quarantine.retry': { params: { opIds?: string[] }; result: { retried: number } };
  /** Step one of discarding a quarantined op (the local record stays); the token is single use and expires. */
  'sync.quarantine.discardPreview': { params: { opId: string }; result: ConfirmPreview };
  'sync.quarantine.discard': { params: { opId: string; confirmToken: string }; result: { ok: true } };
  /** JSON-safe copy of every quarantined op, to save before discarding. */
  'sync.quarantine.export': { params: Record<string, never>; result: QuarantinedOpExport[] };
  /** Fetches the Hub snapshot and compares it with this device (nothing is written). Errors: `not-enrolled`, `first-sync-done`, `hub-*`. */
  'sync.firstSync.preview': { params: Record<string, never>; result: FirstSyncPreview };
  /**
   * Runs the first sync once, resumably. `use-hub` for any category takes a recovery snapshot first and requires the preview's
   * `confirmToken`. Errors: `first-sync-stale` (re-preview), `invalid-token`, `confirmation-required`.
   */
  'sync.firstSync.apply': { params: { choices: Partial<Record<SyncCategory, FirstSyncChoice>>; digest: string; confirmToken?: string }; result: AgentSyncStatus };
  /** Revoked devices only (`not-revoked` otherwise): what "Continue standalone" would do. Writes nothing. */
  'sync.standalone.preview': { params: Record<string, never>; result: AgentStandalonePreview };
  /** Recovery snapshot, fresh environment id, stranded ops dropped, enrollment cleared. Errors: `invalid-token`, `stale-preview`, `not-revoked`. */
  'sync.standalone.apply': { params: { confirmToken: string; digest: string }; result: AgentSyncStatus };
  /**
   * Warm standby (PD-151). `standby.status` reads; `standby.pullNow` starts a run now (answers at once with the status; the run continues in the
   * Agent) and fails `not-configured` without a folder or `not-enrolled` without a Hub; `standby.setFolder` takes an absolute path of an EXISTING
   * directory chosen by the user in desktop main's folder dialog (or null to stop pulling; files already pulled stay). Only ciphertext is ever written.
   * Errors: `invalid-params`, `not-configured`, `not-enrolled`, `folder-unavailable`.
   */
  'standby.status': { params: Record<string, never>; result: AgentStandbyStatus };
  'standby.pullNow': { params: Record<string, never>; result: AgentStandbyStatus };
  'standby.setFolder': { params: { folder: string | null }; result: AgentStandbyStatus };
  /** Implemented by the legacy import (M621). */
  'legacy.import': { params: { legacyDir: string; sources: unknown }; result: LegacyImportResult };
  /**
   * Clean-exit marker. `launch` reports how the previous run ended (`none` on a first launch) and marks this
   * run unclean; `quit` marks it clean. `check` only reads.
   */
  'store.cleanExit': { params: { action: 'launch' | 'quit' | 'check' }; result: { previous: 'none' | 'clean' | 'unclean' } };
  /** Folds the write-ahead log into the database file without closing anything; the desktop sends it before detaching on quit. */
  'store.checkpoint': { params: Record<string, never>; result: { ok: true } };
  /** Checkpoints, closes the store and exits the agent process. */
  'store.shutdown': { params: Record<string, never>; result: { ok: true } };
  /**
   * Recovery for an unusable store (corrupt/incompatible): moves the database files to `quarantine/<ts>/` from inside the
   * agent, which holds them open (Windows cannot rename open files), then the agent exits so main can start a fresh one.
   * Refused with `forbidden` while the store is open.
   */
  'store.quarantine': { params: Record<string, never>; result: { ok: true; path: string } };
}

export type AgentMethod = keyof AgentMethodMap;

export interface AgentRequest<M extends AgentMethod = AgentMethod> {
  id: number;
  method: M;
  params: AgentMethodMap[M]['params'];
}

export type AgentResponse<M extends AgentMethod = AgentMethod> =
  | { id: number; ok: true; result: AgentMethodMap[M]['result'] }
  | { id: number; ok: false; error: { code: string; message: string } };

/** Runtime allowlist; must list exactly the keys of `AgentMethodMap` (enforced by the type below). */
export const AGENT_METHODS = [
  'store.open', 'store.health', 'store.hydrate', 'kv.commit', 'entity.commit', 'entity.importMany',
  'history.add', 'history.list', 'history.get', 'history.remove', 'history.clear', 'history.clearTool',
  'network.add', 'network.list', 'network.get', 'network.remove', 'network.clear',
  'journal.append', 'journal.list', 'journal.get', 'journal.update', 'journal.remove', 'journal.trim',
  'snapshots.upsert', 'snapshots.list', 'snapshots.get', 'snapshots.remove',
  'powershell.add', 'powershell.list', 'powershell.clear',
  'docs.get', 'docs.set', 'docs.remove',
  'secrets.status', 'secrets.list', 'secrets.set', 'secrets.remove', 'secrets.getCiphertext',
  'device.rename', 'reset.preview', 'reset.apply', 'hub.enrollment',
  'hub.status', 'hub.diagnostics', 'hub.probeLocal', 'hub.tlsCertificates', 'hub.reachabilityEcho', 'hub.enroll', 'hub.reconnect', 'hub.bootstrapLocal', 'hub.unenroll', 'hub.owner.signIn', 'hub.owner.signOut', 'hub.owner.status',
  'hub.owner.listDevices', 'hub.owner.syncSummary', 'hub.owner.presence', 'presence.setActivity', 'collab.open', 'collab.send', 'collab.close',
  'collab.rooms.list', 'collab.rooms.create', 'collab.rooms.keep', 'collab.documents.list', 'collab.documents.delete',
  'collab.history.list', 'collab.history.get', 'collab.history.restore', 'hub.owner.diagnostics', 'hub.owner.createPairingCode', 'hub.owner.backupStatus', 'hub.owner.provisioningStatus', 'hub.owner.renameDevice', 'hub.owner.revokeDevicePreview', 'hub.owner.revokeDevice',
  'hub.owner.setRecoveryTrust', 'hub.owner.setNotificationsAccess', 'hub.owner.listSessions', 'hub.owner.revokeSession', 'hub.owner.revokeAllPreview', 'hub.owner.revokeAll',
  'hub.owner.listAudit', 'hub.owner.listSecurityAlerts', 'hub.owner.markSecurityAlertsSeen', 'hub.owner.recoveryCodesPreview', 'hub.owner.regenerateRecoveryCodes', 'hub.owner.changePassword', 'hub.owner.saveSphereTrashSummary', 'hub.owner.saveSpherePurgePreview', 'hub.owner.saveSpherePurge', 'hub.owner.jobs', 'hub.owner.stageImportFile', 'savesphere.attach.piece', 'notifications.list', 'notifications.markRead', 'notifications.dismiss', 'hub.recoverOwner',
  'sync.status', 'sync.setCategories', 'sync.setPaused', 'sync.now', 'sync.conflicts.list', 'sync.conflicts.resolve',
  'sync.quarantine.list', 'sync.quarantine.retry', 'sync.quarantine.discardPreview', 'sync.quarantine.discard', 'sync.quarantine.export',
  'sync.firstSync.preview', 'sync.firstSync.apply', 'sync.standalone.preview', 'sync.standalone.apply',
  'standby.status', 'standby.pullNow', 'standby.setFolder',
  ...SAVESPHERE_AGENT_METHODS,
  ...CAPTURE_AGENT_METHODS,
  ...WATCH_CAPTURE_AGENT_METHODS,
  ...MIRROR_AGENT_METHODS,
  ...NOTIFY_AGENT_METHODS,
  ...VAULT_AGENT_METHODS,
  ...OWNER_AGENT_METHODS,
  'legacy.import', 'store.cleanExit', 'store.checkpoint', 'store.shutdown', 'store.quarantine',
] as const satisfies readonly AgentMethod[];

// Compile-time exhaustiveness: fails if a method is added to the map but not to AGENT_METHODS.
type _MissingMethods = Exclude<AgentMethod, typeof AGENT_METHODS[number]>;
const _agentMethodsExhaustive: [_MissingMethods] extends [never] ? true : never = true;

export function isAgentMethod(value: unknown): value is AgentMethod {
  return typeof value === 'string' && (AGENT_METHODS as readonly string[]).includes(value);
}
void _agentMethodsExhaustive;
