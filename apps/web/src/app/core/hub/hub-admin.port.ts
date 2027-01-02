import type {
  AuditListResponse, BackupStatusResponse, SecurityAlertsResponse, BootstrapRequest, BootstrapResponse, ConfirmPreview, CurrentSessionResponse, DeviceInfo, DeviceListResponse, OkResponse, SyncSummary, HubDiagnosticsReport, ReachabilityEchoResponse, TlsCertificatesResponse,
  OwnerResetResponse, PairingCodeResponse, PresenceEntry, PresenceResponse, PhoneSignInListResponse, RecoveryCodesResponse, SessionListResponse, SignInResponse,
  HubJobsResponse, HubNotificationsResponse, MarkNotificationsReadRequest, NotificationEventData,
  CollabRoom, CollabRoomsResponse, KeepCollabRoomResponse, CollabDocumentsResponse, CollabHistoryResponse, CollabSnapshotResponse, CollabRestoreResponse,
  OidcStatusResponse, OidcStartResponse, OidcLinkCompleteResponse, OidcAccountsResponse, OidcUnlinkPreview,
  HubProvisioningResponse, HubTunnelStatusResponse,
  IngestTokenListResponse, IngestTokenCreateRequest, IngestTokenCreateResponse, IngestTokenRevokePreview, IngestOriginsResponse,
  SaveSphereRecognitionStatus, SaveSphereRecognitionSettings, SaveSphereRecognitionSettingsUpdate, SaveSphereRecognitionRerunPreview, SaveSphereRecognitionRerunResponse,
  SaveSphereAiProcessingStatus, SaveSphereAiPauseResponse, SaveSphereAiCancelResponse, SaveSphereAiJobKind, SaveSphereItemDerivedResponse,
  SaveSphereTranscriptionStatus, SaveSphereTranscriptionModelName, SaveSphereTranscribeResponse, SaveSphereItemTranscripts,
  SaveSphereRecognizeCloudRequest, SaveSphereRecognizeCloudResponse, SaveSphereNeverCloudResponse, SaveSphereAiUsageResponse,
  SaveSphereAiSettings, SaveSphereAiSettingsUpdate, SaveSphereAiProviderCreate, SaveSphereAiProviderAddResponse, SaveSphereAiProviderRemoveResponse, SaveSphereAiProvider, SaveSphereAiProviderModelsUpdate,
  SaveSphereAiKeyResponse, SaveSphereAiCapResponse, SaveSphereAiLedgerResponse, SaveSphereAiDisclosureResponse, SaveSphereEmbeddingModelStatus, SaveSphereEmbeddingsStatus, SaveSphereItemProposalResponse, SaveSphereAcceptProposalRequest, SaveSphereAcceptProposalResponse, SaveSphereRejectProposalRequest, SaveSphereRejectProposalResponse,
  SaveSphereUndoProposalResponse, SaveSpherePinField, SaveSpherePinsRequest, SaveSpherePinsResponse, SaveSphereOrganizeRequestResponse, SaveSphereNearDuplicatesResponse,
  SaveSphereCopilotAskRequest, SaveSphereCopilotAskResponse, SaveSphereCopilotPreviewRequest, SaveSphereCopilotPreviewResponse, SaveSphereCopilotThreadsResponse, SaveSphereCopilotThread, SaveSphereCopilotDeleteResponse,
  SaveSphereSummaryTarget, SaveSphereSummarizeResponse, SaveSphereSummaryPreviewResponse, SaveSphereSummaryGetResponse, SaveSphereSummaryDeleteResponse, SaveSphereRelatedResponse,
  MailAllowlistResponse, MailSettingsResponse, MailWorkerDeployRequest, MailWorkerDeployResponse,
  MailConnection, MailConnectionsResponse, MailConnectionPollResponse, MailConnectionRemoveResponse, GmailConsentRequest, GmailConsentStart, GmailConsentStatus,
  GraphConnection, GraphConnectionsResponse, GraphConnectionPollResponse, GraphConnectionRemoveResponse, GraphConsentRequest, GraphConsentStart, GraphConsentStatus,
  GraphFoldersResponse, GraphWatchRequest, GraphTeamsRequest,
  ImapConnection, ImapConnectionsResponse, ImapConnectionPollResponse, ImapConnectionRemoveResponse, ImapCreateRequest, ImapFoldersResponse, ImapSetFolderRequest,
  SaveSphereImportSourcesResponse, SaveSphereImportStageRequest, SaveSphereImportGraphStartRequest, SaveSphereImportGraphFetchRequest, SaveSphereImportRun, SaveSphereImportRunsResponse, SaveSphereImportRunPreview, SaveSphereImportReport,
  SaveSphereExportPreviewRequest, SaveSphereExportPreview, SaveSphereExportRequest, SaveSphereExportJob, SaveSphereExportJobsResponse, SaveSphereExportDeleteResponse,
  SaveSphereImportPreview, SaveSphereImportRequest, SaveSphereImportJob, SaveSphereImportJobsResponse,
  SaveSphereDigestState, SaveSphereDigestUpdate, SaveSphereDigestTestResponse, SaveSphereDigestConsentStart, SaveSphereDigestRevokeResponse,
} from '@dude-devtools/contracts/hub';
import type { AgentDiagnostics } from '@dude-devtools/contracts';
import type {
  DesktopHubEnrollment, DesktopHubOwnerStatus, DesktopHubProbe, DesktopHubStatus, DesktopLocalHubInfo, DesktopRootCertificatePreview, DesktopLocalHubSetupRequest, DesktopLocalHubSetupResult,
  DesktopHubServiceState, DesktopLocalHubUpdateResult, DesktopProvisionProgress, DesktopProvisionRequest, DesktopProvisionResultMap, DesktopProvisionStatus, DesktopProvisionStepId,
} from '@dude-devtools/contracts/shared/models/platform-bridge.model';

export type {
  DesktopLocalHubInfo as LocalHubInfo, DesktopLocalHubSetupRequest as LocalHubSetupRequest, DesktopLocalHubSetupResult as LocalHubSetupResult,
  DesktopLocalHubUpdateResult as LocalHubUpdateResult,
};
export type { DesktopRootCertificatePreview as RootCertificatePreview };
export type {
  DesktopProvisionProgress as ProvisionProgress, DesktopProvisionRequest as ProvisionRequest, DesktopProvisionResultMap as ProvisionResultMap,
  DesktopProvisionStatus as ProvisionStatus, DesktopProvisionStepId as ProvisionStepId,
};
export type { DesktopHubEnrollment as HubEnrollment, DesktopHubOwnerStatus as HubOwnerStatus, DesktopHubProbe as HubProbe, DesktopHubStatus as HubStatus };

/** Every Hub administration failure, whichever host produced it. `unavailable` means this host cannot administer a Hub at all. */
export class HubAdminError extends Error {
  constructor(readonly code: string, message: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'HubAdminError';
  }
}

export const HUB_ADMIN_UNAVAILABLE = 'unavailable';

/** True for the Hub's refusal of a kept-document call because the Markdown documents category is off for the caller (PD-103). */
export function isCollabConsentRefusal(error: unknown): boolean {
  return error instanceof HubAdminError && (error.code === 'forbidden' || error.code === 'hub-forbidden');
}

/** What `uploadImportArchive` reports while a file goes up (resumable: pass the `uploadId` of an earlier attempt to send only what is missing). */
export interface HubImportUploadOptions {
  readonly uploadId?: string;
  readonly signal?: AbortSignal;
  readonly onSession?: (uploadId: string) => void;
  readonly onProgress?: (progress: { readonly receivedBytes: number; readonly totalBytes: number }) => void;
}

/**
 * Hub administration as the settings UI and the Hub web pages see it. The desktop host reaches the Hub through
 * the main process (`window.dude.hub`); the Hub-served web build calls the Hub's own origin with a cookie session.
 * The first group works on both hosts, the second only in the Hub-served build. Methods reject with `HubAdminError`.
 */
export interface HubAdminPort {
  status(): Promise<DesktopHubStatus>;
  probeLocal(port?: number): Promise<DesktopHubProbe>;
  enroll(pairingString: string): Promise<DesktopHubEnrollment>;
  /**
   * Desktop only: reconnects this ENROLLED device to a changed Hub (restored, moved or replaced) with a new pairing code, keeping its local
   * data and pending changes (a recovery snapshot is taken first). `acknowledged` must be `true`. Hub-served web: rejects `unavailable`.
   * Codes: `not-enrolled`, `not-reconnectable`, `snapshot-failed`, `pairing-rejected`, `tls-pin-mismatch`, `hub-unreachable`, `incompatible`, ...
   */
  reconnect(request: { readonly pairingString: string; readonly acknowledged: true; readonly trustChange?: { readonly mode: 'pinned' | 'public-ca'; readonly domain: string | null } }): Promise<DesktopHubEnrollment>;
  unenroll(force?: boolean): Promise<{ readonly unenrolled: boolean; readonly hubNotified: boolean }>;
  ownerStatus(): Promise<DesktopHubOwnerStatus>;
  ownerSignIn(password: string): Promise<DesktopHubOwnerStatus>;
  ownerSignOut(): Promise<OkResponse>;
  listDevices(): Promise<DeviceListResponse>;
  syncSummary(): Promise<SyncSummary>;
  /** Owner only: who is online and what each device that opted in is showing (PD-108). Held in Hub memory only, so a device that shares nothing has `activity: null`. */
  presence(): Promise<PresenceResponse>;
  /** Owner only: the Hub's endpoint diagnostics report (exposure, certificate, readiness checks). View-only. */
  diagnostics(): Promise<HubDiagnosticsReport>;
  /**
   * Creates a one-time pairing code (step-up applies as before). `options.reattachDeviceId` binds it to a device a Hub restore marked
   * `needsRePair`: only that device can use it (Settings > Environment & Hub > Reconnect) and its local data is kept. Without options: unchanged.
   */
  createPairingCode(host?: string, options?: { readonly reattachDeviceId?: string }): Promise<PairingCodeResponse>;
  /**
   * Owner only: the Hub's backup state (authority, last backup, schedule, default folder, devices needing re-pair). View-only.
   * A transferred Hub rejects with the distinct code `hub-transferred`.
   */
  backupStatus(): Promise<BackupStatusResponse>;
  renameDevice(deviceId: string, displayName: string): Promise<DeviceInfo>;
  revokeDevicePreview(deviceId: string): Promise<ConfirmPreview>;
  revokeDevice(deviceId: string, confirmToken: string): Promise<OkResponse>;
  /** Android phones signed in as the owner (PD-283). Hub web only. */
  listPhoneSignIns?(): Promise<PhoneSignInListResponse>;
  revokePhoneSignIn?(credentialId: string): Promise<OkResponse>;
  setRecoveryTrust(deviceId: string, password: string, trusted: boolean): Promise<DeviceInfo>;
  /**
   * Owner only: grants or revokes a desktop's notification-reader grant (PD-110): that computer may then list, read and dismiss Hub notifications
   * and receive them live without an owner session. Hub web: the cookie session; a `step-up-required` answer prompts for the owner password once and retries.
   * Desktop: the Agent's owner bearer (always stepped up). The Hub answers 400 for a browser row and 409 for an ended device.
   */
  setNotificationsAccess(deviceId: string, enabled: boolean): Promise<DeviceInfo>;
  listSessions(): Promise<SessionListResponse>;
  revokeSession(sessionId: string): Promise<OkResponse>;
  revokeAllPreview(): Promise<ConfirmPreview>;
  revokeAll(confirmToken: string): Promise<OkResponse>;
  listAudit(beforeSeq?: number): Promise<AuditListResponse>;
  /** Owner only: recent security-relevant audit events, with how many the owner has not yet seen. */
  listSecurityAlerts(): Promise<SecurityAlertsResponse>;
  markSecurityAlertsSeen(upToSeq: number): Promise<OkResponse>;
  recoveryCodesPreview(): Promise<ConfirmPreview>;
  regenerateRecoveryCodes(confirmToken: string): Promise<RecoveryCodesResponse>;
  changePassword(currentPassword: string, newPassword: string): Promise<OkResponse>;
  /** Owner only: the Hub's background jobs and their last outcome (PD-112). Read-only: there is no call that runs or changes a job. */
  listJobs(): Promise<HubJobsResponse>;
  /**
   * The Hub's notifications, newest first (PD-109). Hub web: the owner's cookie session. Desktop: the Agent reads them with the owner session when the
   * owner is signed in on this desktop, otherwise with this device's token, which the Hub accepts only after the owner granted this device notification
   * access (PD-110); neither gives the code `notifications-unavailable`.
   */
  listNotifications(): Promise<HubNotificationsResponse>;
  markNotificationsRead(target: MarkNotificationsReadRequest): Promise<OkResponse>;
  dismissNotification(id: string): Promise<OkResponse>;
  /**
   * Markdown Workspace Hub rooms (PD-104): the rooms open in Hub memory, a new one, and "Keep on Hub", which persists a room as a kept
   * `markdown-doc` record. Hub web: the owner's cookie session. Desktop: this device's token through the Agent (a device may host, join and
   * keep rooms). Keeping, listing and deleting kept documents need the Markdown documents sync category on for the caller: the refusal is
   * `forbidden` on Hub web and `hub-forbidden` on desktop (see `isCollabConsentRefusal`).
   */
  listCollabRooms(): Promise<CollabRoomsResponse>;
  createCollabRoom(name: string): Promise<CollabRoom>;
  keepCollabRoom(roomId: string, title: string): Promise<KeepCollabRoomResponse>;
  listCollabDocuments(): Promise<CollabDocumentsResponse>;
  deleteCollabDocument(id: string): Promise<OkResponse>;
  /**
   * Document history (PD-105) of a persisted collaborative document (`scratchpad:…`, `user-script:…`, `markdown-doc:…`; never a room):
   * the snapshots newest first, one snapshot's record payload (the preview), and a restore, which the Hub applies as a forward edit after
   * snapshotting the current state (live sessions receive it through the collaboration socket). Hub web: the owner's cookie session (CSRF on
   * the restore). Desktop: this device's token through the Agent. Each needs the document's sync category on for the caller (`isCollabConsentRefusal`).
   */
  listCollabHistory(doc: string): Promise<CollabHistoryResponse>;
  getCollabSnapshot(snapshotId: string): Promise<CollabSnapshotResponse>;
  restoreCollabSnapshot(snapshotId: string): Promise<CollabRestoreResponse>;

  /** Desktop only: pushed whenever the Device Agent's Hub connection state changes. Returns the unsubscribe function. */
  onStatusChanged?(callback: (status: DesktopHubStatus) => void): () => void;
  /** Hub-served web build only: the Hub's live `presence-changed` events, pushed over this page's realtime link. Returns the unsubscribe function. */
  onPresenceChanged?(callback: (entry: PresenceEntry) => void): () => void;
  /** A notification arrived (the Hub's `notification` event: id, kind, severity, title). Hub-served web: this page's realtime link; desktop: the Agent's push. Returns the unsubscribe function. */
  onNotification?(callback: (notification: NotificationEventData) => void): () => void;
  /** Desktop only: the user clicked an OS notification raised by the main process; the shell opens the bell panel. Returns the unsubscribe function. */
  onOpenNotifications?(callback: () => void): () => void;
  /** Desktop only: device-assisted owner recovery from a recovery-trusted desktop, after Windows confirms the user. */
  recoverOwner?(newPassword: string): Promise<{ readonly ok: true }>;
  /** Desktop only: the Hub on this PC (installed, running, set up, version, bundled update available). */
  localHubInfo?(): Promise<DesktopLocalHubInfo>;
  /** Desktop only: first-run setup of the installed Hub (UAC prompt, bootstrap, pairs this PC, signs the owner in). The result carries the one-time recovery codes. */
  setupLocalHub?(request: DesktopLocalHubSetupRequest): Promise<DesktopLocalHubSetupResult>;
  /** Desktop only: updates the installed Hub from the Hub bundled with the app (UAC prompt; the Hub is briefly down). */
  updateLocalHub?(): Promise<DesktopLocalHubUpdateResult>;
  /**
   * Desktop only, Milestone 853: the Hub provisioning wizard. `provisionOpen` opens the ONE elevated session (Windows asks for administrator permission once)
   * and returns the status; `provisionStep` runs one closed step through it (exposure-widening and machine-setting steps are `*-preview` then `*-apply` with
   * the preview's confirmToken, the tunnel apply also with the exact typed phrase); `provisionChooseBackupFolder` shows the native folder dialog (main
   * supplies the path, the renderer never does); `provisionClose` ends the session. A secret in a request is forwarded and never returned.
   * Codes: `elevation-cancelled`, `elevation-failed`, `session-failed`, `no-session`, `stale-preview`, `refused`, `busy`, `not-installed`, `unsupported-platform`, `not-enrolled`, `timeout`, `bad-request`, and the Hub's own.
   */
  provisionOpen?(): Promise<DesktopProvisionStatus>;
  /** Desktop only, Milestone 1118: the installed Hub's service state (unelevated), and the elevated command that starts a stopped one. */
  hubServiceState?(): Promise<{ readonly state: DesktopHubServiceState }>;
  startHubService?(): Promise<{ readonly state: DesktopHubServiceState }>;
  provisionStep?<S extends DesktopProvisionStepId>(request: Extract<DesktopProvisionRequest, { readonly step: S }>): Promise<DesktopProvisionResultMap[S]>;
  provisionChooseBackupFolder?(): Promise<{ readonly canceled: boolean; readonly folder: string | null }>;
  provisionClose?(): Promise<{ readonly closed: boolean }>;
  /** Desktop only: the wizard's progress pushes (waiting for the administrator prompt, a session that ended by itself). Returns the unsubscribe function. */
  onProvisionProgress?(callback: (progress: DesktopProvisionProgress) => void): () => void;
  /** Desktop only: opens the enrolled Hub's web page in the default browser. No URL is passed; main resolves it and only opens `https:`. */
  openWeb?(): Promise<{ readonly ok: true }>;
  /** Desktop only, step 1: the Hub's local-CA root fingerprint and a single-use token. `available: false` when the Hub has no local CA or this is not Windows. Changes nothing. */
  rootCertificatePreview?(): Promise<DesktopRootCertificatePreview>;
  /** Desktop only, step 2: adds the previewed root to the CURRENT USER's Trusted Root store. */
  installRootCertificate?(confirmToken: string): Promise<{ readonly installed: true }>;
  /** Desktop only: this device's own connection report (state, pins, latency, clock skew, sync counts). No owner session needed. */
  agentDiagnostics?(): Promise<AgentDiagnostics>;
  /**
   * The Hub reports what it observed of the request's source and records a verification when it came from a public address through a
   * configured name. Hub web: this browser's own origin (any argument is ignored). Desktop: this device's agent calls the supplied PUBLIC
   * origin (`https://name[:port]`; required) with its device token and reports its round trip. Absent elsewhere.
   */
  reachabilityEcho?(publicUrl?: string): Promise<ReachabilityEchoResponse & { readonly rttMs?: number }>;
  /** Hub-served web build only: the Hub's public TLS certificates route (active pin, source, public local-CA root). */
  tlsCertificates?(): Promise<TlsCertificatesResponse>;
  /** Hub-served web build only: the `Date` header of a public Hub response, for the browser's clock-skew check; null when absent. */
  serverDate?(): Promise<string | null>;
  /** Hub-served web build only: the Hub's TLS public-key pin (and the pending next pin during rotation). */
  tlsFingerprint?(): Promise<{ readonly spkiSha256: string; readonly nextSpkiSha256: string | null }>;

  /**
   * Google sign-in (32-SS1, Milestone 842, PD-121, PD-145), Hub-served web build only (absent on desktop and the standalone web build, where the
   * Security panel and the sign-in button simply do not render). `oidcStatus` and `oidcSignInStart` need no session. `oidcSignInStart` returns the
   * Google authorization URL to navigate to and rejects `oidc-unavailable` when Google, the client secret or the configuration cannot serve a
   * sign-in (the password still works). The link calls need the owner session and step-up (the adapter prompts for the password and retries,
   * like every guarded call): `oidcLinkStart` returns the URL for linking ANOTHER Google account, and `oidcLinkComplete` is the second leg
   * with the one-time token Google's redirect put in the page address (`conflict` when that account is already linked, `forbidden` when the
   * request expired or belongs to another session). Unlinking is two-step: the preview changes nothing; `conflict` means the last account.
   */
  oidcStatus?(): Promise<OidcStatusResponse>;
  oidcSignInStart?(returnTo?: string): Promise<OidcStartResponse>;
  listOidcAccounts?(): Promise<OidcAccountsResponse>;
  oidcLinkStart?(returnTo?: string): Promise<OidcStartResponse>;
  oidcLinkComplete?(linkToken: string): Promise<OidcLinkCompleteResponse>;
  unlinkOidcPreview?(accountId: string): Promise<OidcUnlinkPreview>;
  unlinkOidc?(accountId: string, confirmToken: string): Promise<OkResponse>;

  /**
   * SaveSphere capture tokens and extension origins (32-SS3, Milestone 900 part B; PD-189), Hub-served web build only (absent on desktop and the standalone web build, where Settings > SaveSphere does not
   * render). All are owner-session calls (the cookie; no credential argument). `createIngestToken` and `setIngestOrigins` need step-up (the adapter prompts for the password and retries) and the create
   * answer carries the `dit_` secret exactly once. Revoking is two-step like every destructive Hub action: the preview changes nothing, only the confirm (with the preview's single-use token) revokes.
   * `setIngestOrigins` REPLACES the allowlist (the Hub validates every origin and refuses more than 25).
   */
  listIngestTokens?(): Promise<IngestTokenListResponse>;
  createIngestToken?(body: IngestTokenCreateRequest): Promise<IngestTokenCreateResponse>;
  revokeIngestTokenPreview?(id: string): Promise<IngestTokenRevokePreview>;
  revokeIngestToken?(id: string, confirmToken: string): Promise<OkResponse>;
  getIngestOrigins?(): Promise<IngestOriginsResponse>;
  setIngestOrigins?(origins: readonly string[]): Promise<IngestOriginsResponse>;

  /**
   * SaveSphere text recognition (32-SS4, Milestone 983; PD-229), Hub-served web build only, owner-session calls. `getRecognitionStatus` reads the engines, the settings, the cloud slot (always none) and the count
   * awaiting text; `setRecognitionSettings` changes a few settings (a partial body). "Re-run recognition" is two-step like every destructive Hub action: `previewRecognitionRerun` (step-up; the adapter prompts and
   * retries) changes nothing and returns the counts and a single-use token, and only `confirmRecognitionRerun` (with that token) queues the run.
   */
  getRecognitionStatus?(): Promise<SaveSphereRecognitionStatus>;
  setRecognitionSettings?(update: SaveSphereRecognitionSettingsUpdate): Promise<SaveSphereRecognitionSettings>;
  previewRecognitionRerun?(): Promise<SaveSphereRecognitionRerunPreview>;
  confirmRecognitionRerun?(confirmToken: string): Promise<SaveSphereRecognitionRerunResponse>;
  /**
   * SaveSphere AI processing (32-SS5, Milestone 1027), Hub-served web build only, owner-session calls, no step-up. `getAiProcessing` is the queue and provenance status, `pauseAiProcessing` and `resumeAiProcessing` the global
   * pause, `cancelAiQueued` removes the queued jobs of one kind, and `getItemDerived` lists an item's AI artifacts with provenance (never their content).
   */
  getAiProcessing?(): Promise<SaveSphereAiProcessingStatus>;
  pauseAiProcessing?(): Promise<SaveSphereAiPauseResponse>;
  resumeAiProcessing?(): Promise<SaveSphereAiPauseResponse>;
  cancelAiQueued?(kind: SaveSphereAiJobKind): Promise<SaveSphereAiCancelResponse>;
  getItemDerived?(itemId: string): Promise<SaveSphereItemDerivedResponse>;
  /**
   * SaveSphere transcription (32-SS5, Milestone 1030), Hub-served web build only, owner-session calls. `getTranscriptionStatus` is the engine, the models, the queue and the real-time factor; `installTranscriptionModel`
   * (step-up: the adapter prompts and retries) starts the opt-in model download and `setTranscriptionModel` chooses the model; `getItemTranscripts` reads an item's recordings with their transcript state and segments;
   * `transcribeItem` queues them (`attachmentId` for one). A running transcription is stopped with `cancelAiQueued('ai.transcribe')`.
   */
  getTranscriptionStatus?(): Promise<SaveSphereTranscriptionStatus>;
  installTranscriptionModel?(model: SaveSphereTranscriptionModelName): Promise<SaveSphereTranscriptionStatus>;
  setTranscriptionModel?(model: SaveSphereTranscriptionModelName): Promise<SaveSphereTranscriptionStatus>;
  getItemTranscripts?(itemId: string): Promise<SaveSphereItemTranscripts>;
  transcribeItem?(itemId: string, attachmentId?: string, audioUploadId?: string): Promise<SaveSphereTranscribeResponse>;
  /**
   * Cloud text recognition (32-SS5, Milestone 1031), Hub-served web build only, owner-session calls, no step-up. `recognizeItemCloud` with `dryRun` counts the pages that would leave and queues nothing; without it queues them
   * (it never sends from the request: the jobs run later, each through the AI broker); `setItemNeverCloud` sets the per-item "never send to cloud" flag; `getAiUsage` is this month's spend per task.
   */
  recognizeItemCloud?(itemId: string, body?: SaveSphereRecognizeCloudRequest): Promise<SaveSphereRecognizeCloudResponse>;
  setItemNeverCloud?(itemId: string, value: boolean): Promise<SaveSphereNeverCloudResponse>;
  getAiUsage?(): Promise<SaveSphereAiUsageResponse>;
  /**
   * AI settings (32-SS5, Milestone 1032 quick settings; the full page is Milestone 1033), Hub-served web build only, owner-session calls. `getAiSettings` reads the tasks, providers, threshold and automatic field kinds;
   * `updateAiSettings` sends a partial update (for example `{ autoApplyThreshold }` or `{ organizeAutoFields }`) and answers the settings after it.
   */
  getAiSettings?(): Promise<SaveSphereAiSettings>;
  updateAiSettings?(update: SaveSphereAiSettingsUpdate): Promise<SaveSphereAiSettings>;
  /**
   * The AI settings area (32-SS5, Milestone 1033), Hub-served web build only, owner-session calls. `addAiProvider` answers the provider or, for a local base URL outside the private range, the
   * `confirmation-required` preview (the same request again with `confirmToken` adds it); `removeAiProvider`, `setAiProviderModels` (model list and the owner's price estimates), `setAiKey`, `clearAiKey` and `setAiCap`
   * need step-up (the adapter asks for the password and retries). A KEY is write-only: `setAiKey` answers presence only and nothing returns a key. `getAiLedger` is counts, ids and micro-USD only (no content columns exist);
   * `getAiDisclosure` is the one-source disclosure text per task. `getEmbeddingsStatus`, `getEmbeddingModel` and `installEmbeddingModel` (step-up) are the local embedding model's state and opt-in install.
   */
  addAiProvider?(body: SaveSphereAiProviderCreate): Promise<SaveSphereAiProviderAddResponse>;
  removeAiProvider?(providerId: string): Promise<SaveSphereAiProviderRemoveResponse>;
  setAiProviderModels?(providerId: string, body: SaveSphereAiProviderModelsUpdate): Promise<SaveSphereAiProvider>;
  setAiKey?(providerId: string, key: string): Promise<SaveSphereAiKeyResponse>;
  clearAiKey?(providerId: string): Promise<SaveSphereAiKeyResponse>;
  setAiCap?(monthlyCapMicroUsd: number): Promise<SaveSphereAiCapResponse>;
  getAiLedger?(query?: { month?: string; limit?: number }): Promise<SaveSphereAiLedgerResponse>;
  getAiDisclosure?(): Promise<SaveSphereAiDisclosureResponse>;
  getEmbeddingsStatus?(): Promise<SaveSphereEmbeddingsStatus>;
  getEmbeddingModel?(): Promise<SaveSphereEmbeddingModelStatus>;
  installEmbeddingModel?(): Promise<SaveSphereEmbeddingModelStatus>;
  /**
   * Confidence-gated organization (32-SS5, Milestone 1032, PD-257), Hub-served web build only, owner-session calls, no step-up. `getItemProposal` reads the item's open suggestions (`proposal: null` when none);
   * `acceptProposal`, `rejectProposal` and `undoProposal` decide them (nothing is ever applied without one of these calls); `setItemPins` pins fields so the AI never changes them; `organizeItem` only queues a fresh
   * proposal (the answer says why nothing was queued); `getItemNearDuplicates` reads "looks like" items (the AI never merges). A refused accept has the code `stale-proposal` or `proposal-decided`.
   */
  getItemProposal?(itemId: string): Promise<SaveSphereItemProposalResponse>;
  acceptProposal?(proposalId: string, body?: SaveSphereAcceptProposalRequest): Promise<SaveSphereAcceptProposalResponse>;
  rejectProposal?(proposalId: string, body?: SaveSphereRejectProposalRequest): Promise<SaveSphereRejectProposalResponse>;
  undoProposal?(proposalId: string): Promise<SaveSphereUndoProposalResponse>;
  setItemPins?(itemId: string, body: SaveSpherePinsRequest): Promise<SaveSpherePinsResponse>;
  removeItemPin?(itemId: string, field: SaveSpherePinField): Promise<SaveSpherePinsResponse>;
  organizeItem?(itemId: string): Promise<SaveSphereOrganizeRequestResponse>;
  /**
   * The Copilot (32-SS5, Milestone 1036, PD-258), Hub-served web build only, owner-session calls, no step-up. `previewCopilot` runs the retrieval and prompt WITHOUT a provider call (which items and how many passages would
   * be sent, the estimated cost, the cap check, and `refusal` when an ask would be refused now); `askCopilot` asks (a refusal is the error code = the Hub's closed 409 `reason`: `task-disabled`, `paused`, `no-provider`,
   * `spend-cap`, `no-sources`, `thread-full`, `bad-answer`, ...). Threads are Hub-only: `deleteAllCopilotThreads` sends `confirm: true`. The desktop adapter answers them over the owner bridge (Milestone 1099).
   */
  askCopilot?(body: SaveSphereCopilotAskRequest): Promise<SaveSphereCopilotAskResponse>;
  previewCopilot?(body: SaveSphereCopilotPreviewRequest): Promise<SaveSphereCopilotPreviewResponse>;
  listCopilotThreads?(): Promise<SaveSphereCopilotThreadsResponse>;
  getCopilotThread?(threadId: string): Promise<SaveSphereCopilotThread>;
  deleteCopilotThread?(threadId: string): Promise<SaveSphereCopilotDeleteResponse>;
  deleteAllCopilotThreads?(): Promise<SaveSphereCopilotDeleteResponse>;
  /**
   * Summaries and related items (32-SS5, Milestone 1037, PD-258), Hub-served web build only, owner-session calls. `previewSummary` runs the retrieval and prompt WITHOUT a provider call (the disclosure a cloud provider shows
   * first); `summarize` summarizes one item, notebook or collection (a refusal is the error code = the Hub's closed 409 `reason`, as for the Copilot); `getSummary` reads the target's latest summary (`summary: null` when there is
   * none, `stale` computed now); `deleteSummary` removes one; `getRelatedItems` lists links, backlinks and similar items (no model call). The desktop adapter answers them over the owner bridge (Milestone 1099).
   */
  summarize?(target: SaveSphereSummaryTarget): Promise<SaveSphereSummarizeResponse>;
  previewSummary?(target: SaveSphereSummaryTarget): Promise<SaveSphereSummaryPreviewResponse>;
  getSummary?(target: SaveSphereSummaryTarget): Promise<SaveSphereSummaryGetResponse>;
  deleteSummary?(id: string): Promise<SaveSphereSummaryDeleteResponse>;
  getRelatedItems?(itemId: string): Promise<SaveSphereRelatedResponse>;
  /** Records that the owner opened the item, for resurfacing (Milestone 1097). Hub web only. */
  markItemOpened?(itemId: string): Promise<unknown>;
  getItemNearDuplicates?(itemId: string): Promise<SaveSphereNearDuplicatesResponse>;

  /**
   * SaveSphere mail (32-SS3, Milestone 907 part B; PD-192), Hub-served web build only, owner-session calls. `setMailAllowlist` REPLACES the sender allowlist and needs step-up; `getMailSettings` is the counters
   * (counts only). `deployMailWorker` needs step-up too: it sets up `save@` in the owner's Cloudflare account. Its `apiToken` is WRITE-ONLY: the caller passes it once, the adapter forwards it and keeps
   * nothing, and nothing in the answer carries it (the answer is closed words per step).
   */
  getMailAllowlist?(): Promise<MailAllowlistResponse>;
  setMailAllowlist?(entries: readonly string[]): Promise<MailAllowlistResponse>;
  getMailSettings?(): Promise<MailSettingsResponse>;
  deployMailWorker?(body: MailWorkerDeployRequest): Promise<MailWorkerDeployResponse>;

  /**
   * SaveSphere mailbox connections (32-SS3, Milestone 908 part B; PD-192), Hub-served web build only, owner-session calls over the Gmail (907) and Microsoft Graph (908) routes. Starting a consent, changing
   * the watched label, folder, category or Teams switch, and removing a connection need step-up (the adapter prompts and retries); pause/resume and poll do not. A consent start answers the provider's
   * sign-in URL; the owner approves in a new tab, the Hub's callback finishes the link and the `...ConsentStatus` calls say where it stands. Nothing here ever carries a token or mailbox content.
   */
  listMailConnections?(): Promise<MailConnectionsResponse>;
  startGmailConsent?(body?: GmailConsentRequest): Promise<GmailConsentStart>;
  gmailConsentStatus?(pendingId: string): Promise<GmailConsentStatus>;
  setMailConnectionLabel?(id: string, labelName: string): Promise<MailConnection>;
  setMailConnectionEnabled?(id: string, enabled: boolean): Promise<MailConnection>;
  pollMailConnection?(id: string): Promise<MailConnectionPollResponse>;
  removeMailConnection?(id: string): Promise<MailConnectionRemoveResponse>;
  listGraphConnections?(): Promise<GraphConnectionsResponse>;
  startGraphConsent?(body: GraphConsentRequest): Promise<GraphConsentStart>;
  graphConsentStatus?(pendingId: string): Promise<GraphConsentStatus>;
  listGraphFolders?(id: string): Promise<GraphFoldersResponse>;
  setGraphWatch?(id: string, body: GraphWatchRequest): Promise<GraphConnection>;
  setGraphTeams?(id: string, body: GraphTeamsRequest): Promise<GraphConnection>;
  setGraphEnabled?(id: string, enabled: boolean): Promise<GraphConnection>;
  pollGraphConnection?(id: string): Promise<GraphConnectionPollResponse>;
  removeGraphConnection?(id: string): Promise<GraphConnectionRemoveResponse>;
  /**
   * The IMAP connector (Milestone 909): the app password travels only in `createImapConnection` (needs step-up; the Hub tests the login and folder first and stores the password in its secret store
   * only), changing the folder and removing need step-up too, pause/resume and poll do not. A refusal carries the Hub's closed `imap-*` reason as the error code (`imap-auth-failed`, ...).
   */
  listImapConnections?(): Promise<ImapConnectionsResponse>;
  createImapConnection?(body: ImapCreateRequest): Promise<ImapConnection>;
  listImapFolders?(id: string): Promise<ImapFoldersResponse>;
  setImapFolder?(id: string, body: ImapSetFolderRequest): Promise<ImapConnection>;
  setImapEnabled?(id: string, enabled: boolean): Promise<ImapConnection>;
  pollImapConnection?(id: string): Promise<ImapConnectionPollResponse>;
  removeImapConnection?(id: string): Promise<ImapConnectionRemoveResponse>;

  /**
   * The SaveSphere email digest (32-SS5, Milestone 1041; PD-260), Hub-served web build only, owner-session calls. `saveSphereDigest` reads the state (accounts, schedule, last and next send, last outcome as a closed
   * code, the exact fixed text); `updateSaveSphereDigest` saves the schedule and the account. `sendSaveSphereDigestTest` (a real email), `startSaveSphereDigestConsent` (the explicit SEND re-consent for one
   * connection; poll that provider's `...ConsentStatus` call with the `pendingId`) and `revokeSaveSphereDigest` need step-up (the adapter prompts and retries). A 409 refusal carries one of the closed reasons
   * `imap-cannot-send`, `no-hub-url`, `no-send-account`, `send-scope-missing` as the error code. Nothing here carries an address or any item text.
   */
  saveSphereDigest?(): Promise<SaveSphereDigestState>;
  updateSaveSphereDigest?(body: SaveSphereDigestUpdate): Promise<SaveSphereDigestState>;
  sendSaveSphereDigestTest?(): Promise<SaveSphereDigestTestResponse>;
  startSaveSphereDigestConsent?(connectionId: string): Promise<SaveSphereDigestConsentStart>;
  revokeSaveSphereDigest?(connectionId: string): Promise<SaveSphereDigestRevokeResponse>;

  /**
   * SaveSphere import and export (32-SS3, Milestone 913; PD-197, PD-203), Hub-served web build only, owner-session calls over the import framework (912) and the DUDE-DevTools-format export and import (885, 886) routes.
   * `uploadImportArchive` is the SS1 resumable upload of a file the owner picked (`uploadId` resumes a session; the bytes never go through the port). `commitImportRun` needs step-up and the `digest` of the
   * preview the owner saw; `startDudeExport` (with the vault) and `startDudeImport` need step-up too. The adapter prompts and retries. A refusal carries the Hub's closed code. A finished export package is
   * downloaded by the browser from `saveSphereExportDownloadPath(id)` (the cookie rides along), so no package passes through the port.
   */
  listImportSources?(): Promise<SaveSphereImportSourcesResponse>;
  uploadImportArchive?(file: File, options?: HubImportUploadOptions): Promise<{ readonly uploadId: string }>;
  stageImportRun?(body: SaveSphereImportStageRequest): Promise<SaveSphereImportRun>;
  /** Milestone 918: a OneNote or Teams run from a linked Microsoft connection (no upload), and its fetch (start or resume, or `finishNow`). */
  startGraphImportRun?(body: SaveSphereImportGraphStartRequest): Promise<SaveSphereImportRun>;
  fetchImportRun?(id: string, body: SaveSphereImportGraphFetchRequest): Promise<SaveSphereImportRun>;
  listImportRuns?(): Promise<SaveSphereImportRunsResponse>;
  getImportRun?(id: string): Promise<SaveSphereImportRun>;
  previewImportRun?(id: string): Promise<SaveSphereImportRunPreview>;
  commitImportRun?(id: string, digest: string): Promise<SaveSphereImportRun>;
  cancelImportRun?(id: string): Promise<SaveSphereImportRun>;
  getImportReport?(id: string): Promise<SaveSphereImportReport>;
  previewDudeExport?(body?: SaveSphereExportPreviewRequest): Promise<SaveSphereExportPreview>;
  startDudeExport?(body: SaveSphereExportRequest): Promise<SaveSphereExportJob>;
  listDudeExports?(): Promise<SaveSphereExportJobsResponse>;
  getDudeExport?(id: string): Promise<SaveSphereExportJob>;
  deleteDudeExport?(id: string): Promise<SaveSphereExportDeleteResponse>;
  previewDudeImport?(uploadId: string): Promise<SaveSphereImportPreview>;
  startDudeImport?(body: SaveSphereImportRequest): Promise<SaveSphereImportJob>;
  listDudeImports?(): Promise<SaveSphereImportJobsResponse>;
  getDudeImport?(id: string): Promise<SaveSphereImportJob>;
  /**
   * Desktop only (32-SS6, Milestone 1087): the package files. `pickImportPackage` shows the file dialog (null when cancelled) and `uploadPickedImportPackage` sends the picked file (repeating it resumes);
   * `saveDudeExport` shows the save dialog and writes a finished package to it (null when cancelled). The renderer never sees a path.
   */
  pickImportPackage?(): Promise<{ readonly handle: string; readonly name: string; readonly size: number } | null>;
  uploadPickedImportPackage?(handle: string, options?: HubImportUploadOptions): Promise<{ readonly uploadId: string }>;
  saveDudeExport?(id: string, options?: HubImportUploadOptions): Promise<{ readonly fileName: string } | null>;

  /**
   * Platform status (32-SS1, Milestone 852), Hub-served web build only (absent on desktop and the standalone web build, where Settings does not
   * render the Platform panel). Owner session reads of the Hub's own read-only routes: `provisioningStatus` is `GET /api/v1/provisioning` (per-component
   * state, secrets to re-enter, the copyable commands) and `tunnelStatus` is `GET /api/v1/tunnel` (connector state and the Cloudflare dashboard values).
   * There is no write counterpart: turning the tunnel on, the power policy, standby grants and backups are elevated CLI commands, never a port method,
   * so nothing reachable from a browser session can widen exposure.
   */
  provisioningStatus?(): Promise<HubProvisioningResponse>;
  /** Desktop only: the same read over the Agent's owner session, so the setup wizard can say what is already set up. A separate name keeps the Hub-web Platform panel off the desktop. */
  localProvisioningStatus?(): Promise<HubProvisioningResponse>;
  tunnelStatus?(): Promise<HubTunnelStatusResponse>;

  // Hub-served web build only (rejects `unavailable` elsewhere).
  bootstrap(request: BootstrapRequest): Promise<BootstrapResponse>;
  signIn(password: string): Promise<SignInResponse>;
  currentSession(): Promise<CurrentSessionResponse>;
  signOut(): Promise<OkResponse>;
  recover(recoveryCode: string, newPassword: string): Promise<SignInResponse>;
  ownerReset(resetToken: string, newPassword: string): Promise<OwnerResetResponse>;
}
