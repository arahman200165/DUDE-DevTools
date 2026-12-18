import type {
  AuditListResponse, BackupStatusResponse, SecurityAlertsResponse, BootstrapRequest, BootstrapResponse, ConfirmPreview, CurrentSessionResponse, DeviceInfo, DeviceListResponse, OkResponse, SyncSummary, HubDiagnosticsReport, ReachabilityEchoResponse, TlsCertificatesResponse,
  OwnerResetResponse, PairingCodeResponse, PresenceEntry, PresenceResponse, RecoveryCodesResponse, SessionListResponse, SignInResponse,
  HubJobsResponse, HubNotificationsResponse, NotificationEventData, CollabRoom, CollabRoomsResponse, KeepCollabRoomResponse, CollabDocumentsResponse,
  CollabHistoryResponse, CollabSnapshotResponse, CollabRestoreResponse, OidcStatusResponse, OidcStartResponse, OidcLinkCompleteResponse, OidcAccountsResponse, OidcUnlinkPreview,
  HubProvisioningResponse, HubTunnelStatusResponse,
  IngestTokenListResponse, IngestTokenCreateResponse, IngestTokenRevokePreview, IngestOriginsResponse,
  SaveSphereRecognitionStatus, SaveSphereRecognitionSettings, SaveSphereRecognitionRerunPreview, SaveSphereRecognitionRerunResponse,
  SaveSphereAiProcessingStatus, SaveSphereAiPauseResponse, SaveSphereAiCancelResponse, SaveSphereItemDerivedResponse,
  SaveSphereTranscriptionStatus, SaveSphereTranscribeResponse, SaveSphereItemTranscripts,
  SaveSphereRecognizeCloudResponse, SaveSphereNeverCloudResponse, SaveSphereAiUsageResponse,
  SaveSphereAiSettings, SaveSphereAiProviderAddResponse, SaveSphereAiProviderRemoveResponse, SaveSphereAiProvider, SaveSphereAiKeyResponse, SaveSphereAiCapResponse, SaveSphereAiLedgerResponse, SaveSphereAiDisclosureResponse, SaveSphereEmbeddingModelStatus, SaveSphereEmbeddingsStatus, SaveSphereItemProposalResponse, SaveSphereAcceptProposalResponse, SaveSphereRejectProposalResponse, SaveSphereUndoProposalResponse, SaveSpherePinsResponse,
  SaveSphereOrganizeRequestResponse, SaveSphereNearDuplicatesResponse,
  SaveSphereCopilotAskResponse, SaveSphereCopilotPreviewResponse, SaveSphereCopilotThreadsResponse, SaveSphereCopilotThread, SaveSphereCopilotDeleteResponse,
  SaveSphereSummaryTarget, SaveSphereSummarizeResponse, SaveSphereSummaryPreviewResponse, SaveSphereSummaryGetResponse, SaveSphereSummaryDeleteResponse, SaveSphereRelatedResponse,
  MailAllowlistResponse, MailSettingsResponse, MailWorkerDeployResponse,
  MailConnection, MailConnectionsResponse, MailConnectionPollResponse, MailConnectionRemoveResponse, GmailConsentStart, GmailConsentStatus,
  GraphConnection, GraphConnectionsResponse, GraphConnectionPollResponse, GraphConnectionRemoveResponse, GraphConsentStart, GraphConsentStatus, GraphFoldersResponse,
  ImapConnection, ImapConnectionsResponse, ImapConnectionPollResponse, ImapConnectionRemoveResponse, ImapFoldersResponse,
  SaveSphereImportSourcesResponse, SaveSphereImportRun, SaveSphereImportRunsResponse, SaveSphereImportRunPreview, SaveSphereImportReport,
  SaveSphereExportPreview, SaveSphereExportJob, SaveSphereExportJobsResponse, SaveSphereExportDeleteResponse, SaveSphereImportPreview, SaveSphereImportJob, SaveSphereImportJobsResponse,
  SaveSphereDigestState, SaveSphereDigestTestResponse, SaveSphereDigestConsentStart, SaveSphereDigestRevokeResponse,
} from '@dude-devtools/contracts/hub';
import type { HubClient } from '@dude-devtools/api-client';
import { HUB_ADMIN_UNAVAILABLE, HubAdminError, HubAdminPort, HubEnrollment, HubOwnerStatus, HubProbe, HubStatus } from './hub-admin.port';
import { createFetchHubTransport } from './fetch-hub-transport';
import { hubCsrf } from './hub-csrf';

type ApiClientModule = typeof import('@dude-devtools/api-client');

export interface HubWebAdminOptions {
  /** Loads `@dude-devtools/api-client`; lazy so builds that never administer a Hub do not carry it. */
  readonly loadApiClient: () => Promise<ApiClientModule>;
  readonly fetch?: typeof fetch;
  readonly origin?: () => string | null;
  /** Asks the owner for the password when a guarded call needs step-up; resolves null when cancelled. */
  readonly requestStepUp?: (message?: string) => Promise<string | null>;
  /** The page's realtime link publishes the Hub's `presence-changed` events here; returns the unsubscribe function. */
  readonly onPresenceChanged?: (callback: (entry: PresenceEntry) => void) => () => void;
  /** The page's realtime link publishes the Hub's `notification` events here; returns the unsubscribe function. */
  readonly onNotification?: (callback: (notification: NotificationEventData) => void) => () => void;
}

/** The Hub's closed SaveSphere reasons the import and export screens word themselves (a refusal keeps one as its code instead of the broader HTTP code). */
const CLOSED_REASONS: ReadonlySet<string> = new Set([
  'stale-plan', 'import-run-state', 'import-in-progress', 'export-in-progress', 'export-limit', 'library-not-empty', 'passphrase-required', 'weak-passphrase', 'confirmation-required', 'vault-locked', 'upload-not-complete',
  'teams-not-supported', 'teams-consent-needed', 'stale-proposal', 'proposal-decided',
  // The email digest's refusals (Milestone 1041).
  'imap-cannot-send', 'no-hub-url', 'no-send-account', 'send-scope-missing',
]);

/**
 * The closed `reason` of a Copilot refusal (32-SS5, Milestone 1036; the contract's `SAVESPHERE_COPILOT_REFUSAL_REASONS`, a spec holds the two equal). Only the Copilot calls turn a 409 into one of these codes (several are common words
 * that other routes use for other things), so a refusal reaches the Ask panel as the reason it words itself.
 */
export const COPILOT_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'task-disabled', 'paused', 'no-provider', 'vault', 'never-cloud', 'spend-cap', 'circuit-open', 'timeout', 'provider-error', 'provider-refused', 'invalid-response', 'unsupported-slot', 'input-too-large', 'aborted',
  'no-sources', 'bad-answer', 'thread-full',
]);

/** The closed `reason` of a summary refusal (32-SS5, Milestone 1037; the contract's `SAVESPHERE_SUMMARY_REFUSAL_REASONS` = the Copilot's set without `thread-full`, a spec holds the two equal). Same rule as the Copilot's. */
export const SUMMARY_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'task-disabled', 'paused', 'no-provider', 'vault', 'never-cloud', 'spend-cap', 'circuit-open', 'timeout', 'provider-error', 'provider-refused', 'invalid-response', 'unsupported-slot', 'input-too-large', 'aborted',
  'no-sources', 'bad-answer',
]);
const unavailable = (what: string): Promise<never> => Promise.reject(new HubAdminError(HUB_ADMIN_UNAVAILABLE, `${what} is only available in the desktop app.`));

/**
 * Hub-web adapter: `createHubClient` over a same-origin fetch transport, cookie session, `X-DUDE-CSRF` taken from
 * sign-in / current-session and kept in memory only. All calls go through the shared client; this adapter is
 * the mapping plus CSRF bookkeeping.
 */
export function createHubWebAdmin(options: HubWebAdminOptions): HubAdminPort {
  const transport = createFetchHubTransport({ fetch: options.fetch, csrfToken: () => hubCsrf.get() });
  let clientPromise: Promise<{ readonly module: ApiClientModule; readonly client: HubClient }> | undefined;
  const origin = options.origin ?? (() => globalThis.location?.origin ?? null);

  const load = (): Promise<{ readonly module: ApiClientModule; readonly client: HubClient }> =>
    (clientPromise ??= options.loadApiClient().then((module) => ({ module, client: module.createHubClient(transport, { clientProtocol: 1, minHubProtocol: 1 }) })));

  async function normalize(error: unknown, module?: ApiClientModule): Promise<HubAdminError> {
    if (error instanceof HubAdminError) return error;
    const mod = module ?? (await load()).module;
    // The IMAP routes refuse a failed login/folder test with a closed `imap-*` reason; it is the code the panel words (the Hub's own text never is).
    if (error instanceof mod.HubApiError) return new HubAdminError(error.reason !== undefined && (error.reason.startsWith('imap-') || CLOSED_REASONS.has(error.reason)) ? error.reason : error.code, error.message, transport.lastRetryAfterMs() ?? undefined);
    if (error instanceof mod.HubProtocolError) return new HubAdminError('protocol', error.message);
    return new HubAdminError('network', error instanceof Error ? error.message : 'The Hub could not be reached.');
  }

  const isCode = (error: unknown, module: ApiClientModule, code: string): boolean => error instanceof module.HubApiError && error.code === code;
  const MAX_STEP_UP_ATTEMPTS = 3;

  /** Confirms the password (re-asking after a wrong one), adopting the rotated CSRF token. Throws when it cannot. */
  async function stepUp(module: ApiClientModule, client: HubClient, ask: (message?: string) => Promise<string | null>): Promise<void> {
    let message: string | undefined;
    for (let attempt = 0; attempt < MAX_STEP_UP_ATTEMPTS; attempt++) {
      const password = await ask(message);
      if (password === null) throw new HubAdminError('step-up-required', 'Password confirmation was cancelled.');
      try {
        const response = await client.stepUp(undefined, password);
        hubCsrf.set(response.csrfToken ?? undefined);
        return;
      } catch (error) {
        if (!isCode(error, module, 'forbidden')) throw await normalize(error, module);
        message = (error as Error).message;
      }
    }
    throw new HubAdminError('forbidden', message ?? 'The password is incorrect.');
  }

  async function viaClient<T>(call: (client: HubClient) => Promise<T>): Promise<T> {
    const { module, client } = await load();
    try {
      return await call(client);
    } catch (error) {
      if (options.requestStepUp && isCode(error, module, 'step-up-required')) {
        await stepUp(module, client, options.requestStepUp);
        try {
          return await call(client);
        } catch (retryError) {
          throw await normalize(retryError, module);
        }
      }
      throw await normalize(error, module);
    }
  }

  /** `viaClient` for the Copilot's ask and preview: a 409 whose `reason` is one of the closed Copilot reasons keeps it as the error code (the Ask panel words it). */
  async function copilotCall<T>(call: (client: HubClient) => Promise<T>): Promise<T> {
    const { module } = await load();
    return viaClient(async (client) => {
      try {
        return await call(client);
      } catch (error) {
        if (error instanceof module.HubApiError && error.reason !== undefined && COPILOT_REFUSAL_CODES.has(error.reason)) throw new HubAdminError(error.reason, error.message);
        throw error;
      }
    });
  }

  /** `viaClient` for summarize and its preview: a 409 whose `reason` is one of the closed summary reasons keeps it as the error code (the summary panel words it). */
  async function summaryCall<T>(call: (client: HubClient) => Promise<T>): Promise<T> {
    const { module } = await load();
    return viaClient(async (client) => {
      try {
        return await call(client);
      } catch (error) {
        if (error instanceof module.HubApiError && error.reason !== undefined && SUMMARY_REFUSAL_CODES.has(error.reason)) throw new HubAdminError(error.reason, error.message);
        throw error;
      }
    });
  }

  const remember = (session: SignInResponse): SignInResponse => {
    hubCsrf.set(session.csrfToken);
    return session;
  };
  const toOwner = (session: CurrentSessionResponse): HubOwnerStatus => ({ signedIn: true, ownerDisplayName: session.owner.displayName, expiresAt: session.session.absoluteExpiresAt });

  const signIn = async (password: string): Promise<SignInResponse> => remember(await viaClient((c) => c.signIn(password)));
  const currentSession = async (): Promise<CurrentSessionResponse> => remember(await viaClient((c) => c.currentSession()));
  const signOut = async (): Promise<OkResponse> => {
    try {
      return await viaClient((c) => c.signOut());
    } finally {
      hubCsrf.clear();
    }
  };

  return {
    status: () =>
      viaClient(async (client): Promise<HubStatus> => {
        const hello = await client.hello();
        return { enrollmentState: 'enrolled', hubUrl: origin(), environmentId: hello.environmentId, hubInstanceId: hello.hubInstanceId, hubVersion: hello.hubVersion, reachable: true };
      }),
    tlsFingerprint: () => viaClient(async (client) => (await client.hello()).tls),
    probeLocal: () =>
      viaClient(async (client): Promise<HubProbe> => {
        const hello = await client.hello();
        const port = Number(globalThis.location?.port);
        return { found: true, port: Number.isInteger(port) && port > 0 ? port : null, hubInstanceId: hello.hubInstanceId, hubVersion: hello.hubVersion, bootstrapped: hello.bootstrapped };
      }),
    enroll: (): Promise<HubEnrollment> => unavailable('Enrolling this device'),
    reconnect: (): Promise<HubEnrollment> => unavailable('Reconnecting this device'),
    unenroll: () => unavailable('Unenrolling this device'),
    ownerStatus: async (): Promise<HubOwnerStatus> => {
      try {
        return toOwner(await currentSession());
      } catch (error) {
        if (error instanceof HubAdminError && error.code === 'unauthorized') return { signedIn: false, ownerDisplayName: null, expiresAt: null };
        throw error;
      }
    },
    ownerSignIn: async (password) => toOwner(await signIn(password)),
    ownerSignOut: signOut,
    listDevices: (): Promise<DeviceListResponse> => viaClient((c) => c.listDevices(undefined)),
    syncSummary: (): Promise<SyncSummary> => viaClient((c) => c.syncSummary(undefined)),
    presence: (): Promise<PresenceResponse> => viaClient((c) => c.presence(undefined)),
    ...(options.onPresenceChanged ? { onPresenceChanged: options.onPresenceChanged } : {}),
    ...(options.onNotification ? { onNotification: options.onNotification } : {}),
    listJobs: (): Promise<HubJobsResponse> => viaClient((c) => c.listJobs(undefined)),
    listNotifications: (): Promise<HubNotificationsResponse> => viaClient((c) => c.listNotifications(undefined)),
    markNotificationsRead: (target): Promise<OkResponse> => viaClient((c) => c.markNotificationsRead(undefined, target)),
    dismissNotification: (id): Promise<OkResponse> => viaClient((c) => c.dismissNotification(undefined, id)),
    listCollabRooms: (): Promise<CollabRoomsResponse> => viaClient((c) => c.listCollabRooms(undefined)),
    createCollabRoom: (name): Promise<CollabRoom> => viaClient((c) => c.createCollabRoom(undefined, name)),
    keepCollabRoom: (roomId, title): Promise<KeepCollabRoomResponse> => viaClient((c) => c.keepCollabRoom(undefined, roomId, title)),
    listCollabDocuments: (): Promise<CollabDocumentsResponse> => viaClient((c) => c.listCollabDocuments(undefined)),
    deleteCollabDocument: (id): Promise<OkResponse> => viaClient((c) => c.deleteCollabDocument(undefined, id)),
    listCollabHistory: (doc): Promise<CollabHistoryResponse> => viaClient((c) => c.listCollabHistory(undefined, doc)),
    getCollabSnapshot: (snapshotId): Promise<CollabSnapshotResponse> => viaClient((c) => c.getCollabSnapshot(undefined, snapshotId)),
    restoreCollabSnapshot: (snapshotId): Promise<CollabRestoreResponse> => viaClient((c) => c.restoreCollabSnapshot(undefined, snapshotId)),
    diagnostics: (): Promise<HubDiagnosticsReport> => viaClient((c) => c.diagnostics(undefined)),
    provisioningStatus: (): Promise<HubProvisioningResponse> => viaClient((c) => c.provisioningStatus(undefined)),
    tunnelStatus: (): Promise<HubTunnelStatusResponse> => viaClient((c) => c.tunnelStatus(undefined)),
    reachabilityEcho: (): Promise<ReachabilityEchoResponse> => viaClient((c) => c.reachabilityEcho(undefined)),
    tlsCertificates: (): Promise<TlsCertificatesResponse> => viaClient((c) => c.tlsCertificates()),
    serverDate: async (): Promise<string | null> => {
      try {
        return (await transport.request({ method: 'GET', path: '/api/v1/hello' })).headers['date'] ?? null;
      } catch (error) {
        throw await normalize(error);
      }
    },
    createPairingCode: (host, options): Promise<PairingCodeResponse> =>
      viaClient((c) => c.createPairingCode(undefined, host === undefined && options?.reattachDeviceId === undefined ? undefined : {
        ...(host === undefined ? {} : { host }),
        ...(options?.reattachDeviceId === undefined ? {} : { reattachDeviceId: options.reattachDeviceId }),
      })),
    backupStatus: (): Promise<BackupStatusResponse> => viaClient((c) => c.backupStatus(undefined)),
    renameDevice: (id, name): Promise<DeviceInfo> => viaClient((c) => c.renameDevice(undefined, id, name)),
    revokeDevicePreview: (id): Promise<ConfirmPreview> => viaClient((c) => c.revokeDevicePreview(undefined, id)),
    revokeDevice: (id, token): Promise<OkResponse> => viaClient((c) => c.revokeDevice(undefined, id, token)),
    setRecoveryTrust: (id, password, trusted) => viaClient((c) => c.setRecoveryTrust(undefined, id, password, trusted)),
    setNotificationsAccess: (id, enabled): Promise<DeviceInfo> => viaClient((c) => c.setNotificationsAccess(undefined, id, enabled)),
    listSessions: (): Promise<SessionListResponse> => viaClient((c) => c.listSessions(undefined)),
    revokeSession: (id): Promise<OkResponse> => viaClient((c) => c.revokeSession(undefined, id)),
    revokeAllPreview: (): Promise<ConfirmPreview> => viaClient((c) => c.revokeAllPreview(undefined)),
    revokeAll: (token): Promise<OkResponse> => viaClient((c) => c.revokeAll(undefined, token)),
    listAudit: (beforeSeq): Promise<AuditListResponse> => viaClient((c) => c.listAudit(undefined, beforeSeq === undefined ? undefined : { beforeSeq })),
    listSecurityAlerts: (): Promise<SecurityAlertsResponse> => viaClient((c) => c.listSecurityAlerts(undefined)),
    markSecurityAlertsSeen: (upToSeq): Promise<OkResponse> => viaClient((c) => c.markSecurityAlertsSeen(undefined, upToSeq)),
    recoveryCodesPreview: (): Promise<ConfirmPreview> => viaClient((c) => c.recoveryCodesPreview(undefined)),
    regenerateRecoveryCodes: (token): Promise<RecoveryCodesResponse> => viaClient((c) => c.regenerateRecoveryCodes(undefined, token)),
    changePassword: async (current, next): Promise<OkResponse> => {
      const response = await viaClient((c) => c.changePassword(undefined, current, next));
      if (response.csrfToken !== null) hubCsrf.set(response.csrfToken);
      return response;
    },

    oidcStatus: (): Promise<OidcStatusResponse> => viaClient((c) => c.oidcStatus()),
    oidcSignInStart: (returnTo): Promise<OidcStartResponse> => viaClient((c) => c.oidcStart(returnTo)),
    listOidcAccounts: (): Promise<OidcAccountsResponse> => viaClient((c) => c.listOidcAccounts(undefined)),
    oidcLinkStart: (returnTo): Promise<OidcStartResponse> => viaClient((c) => c.oidcLinkStart(returnTo)),
    oidcLinkComplete: (linkToken): Promise<OidcLinkCompleteResponse> => viaClient((c) => c.oidcLinkComplete(linkToken)),
    unlinkOidcPreview: (accountId): Promise<OidcUnlinkPreview> => viaClient((c) => c.unlinkOidcPreview(undefined, accountId)),
    unlinkOidc: (accountId, token): Promise<OkResponse> => viaClient((c) => c.unlinkOidc(undefined, accountId, token)),
    listIngestTokens: (): Promise<IngestTokenListResponse> => viaClient((c) => c.listIngestTokens(undefined)),
    createIngestToken: (body): Promise<IngestTokenCreateResponse> => viaClient((c) => c.createIngestToken(undefined, body)),
    revokeIngestTokenPreview: (id): Promise<IngestTokenRevokePreview> => viaClient((c) => c.revokeIngestTokenPreview(undefined, id)),
    revokeIngestToken: (id, confirmToken): Promise<OkResponse> => viaClient((c) => c.revokeIngestToken(undefined, id, confirmToken)),
    getIngestOrigins: (): Promise<IngestOriginsResponse> => viaClient((c) => c.getIngestOrigins(undefined)),
    setIngestOrigins: (origins): Promise<IngestOriginsResponse> => viaClient((c) => c.setIngestOrigins(undefined, origins)),
    getRecognitionStatus: (): Promise<SaveSphereRecognitionStatus> => viaClient((c) => c.saveSphereRecognitionStatus(undefined)),
    setRecognitionSettings: (update): Promise<SaveSphereRecognitionSettings> => viaClient((c) => c.saveSphereUpdateRecognitionSettings(undefined, update)),
    previewRecognitionRerun: (): Promise<SaveSphereRecognitionRerunPreview> => viaClient((c) => c.saveSphereRecognitionRerunPreview(undefined)),
    confirmRecognitionRerun: (confirmToken): Promise<SaveSphereRecognitionRerunResponse> => viaClient((c) => c.saveSphereRecognitionRerun(undefined, { confirmToken })),
    getAiProcessing: (): Promise<SaveSphereAiProcessingStatus> => viaClient((c) => c.saveSphereAiProcessing(undefined)),
    pauseAiProcessing: (): Promise<SaveSphereAiPauseResponse> => viaClient((c) => c.saveSphereAiPause(undefined)),
    resumeAiProcessing: (): Promise<SaveSphereAiPauseResponse> => viaClient((c) => c.saveSphereAiResume(undefined)),
    cancelAiQueued: (kind): Promise<SaveSphereAiCancelResponse> => viaClient((c) => c.saveSphereAiCancelQueued(undefined, { kind })),
    getItemDerived: (itemId): Promise<SaveSphereItemDerivedResponse> => viaClient((c) => c.saveSphereItemDerived(undefined, itemId)),
    getTranscriptionStatus: (): Promise<SaveSphereTranscriptionStatus> => viaClient((c) => c.saveSphereAiTranscription(undefined)),
    installTranscriptionModel: (model): Promise<SaveSphereTranscriptionStatus> => viaClient((c) => c.saveSphereAiTranscriptionModelInstall(undefined, { model })),
    setTranscriptionModel: (model): Promise<SaveSphereTranscriptionStatus> => viaClient((c) => c.saveSphereAiTranscriptionSettings(undefined, { model })),
    getItemTranscripts: (itemId): Promise<SaveSphereItemTranscripts> => viaClient((c) => c.saveSphereItemTranscripts(undefined, itemId)),
    transcribeItem: (itemId, attachmentId): Promise<SaveSphereTranscribeResponse> => viaClient((c) => c.saveSphereTranscribeItem(undefined, itemId, attachmentId === undefined ? undefined : { attachmentId })),
    recognizeItemCloud: (itemId, body): Promise<SaveSphereRecognizeCloudResponse> => viaClient((c) => c.saveSphereRecognizeCloud(undefined, itemId, body)),
    setItemNeverCloud: (itemId, value): Promise<SaveSphereNeverCloudResponse> => viaClient((c) => c.saveSphereSetItemNeverCloud(undefined, itemId, value)),
    getAiUsage: (): Promise<SaveSphereAiUsageResponse> => viaClient((c) => c.saveSphereAiUsage(undefined)),
    getAiSettings: (): Promise<SaveSphereAiSettings> => viaClient((c) => c.saveSphereAiSettings(undefined)),
    updateAiSettings: (update): Promise<SaveSphereAiSettings> => viaClient((c) => c.saveSphereAiUpdateSettings(undefined, update)),
    addAiProvider: (body): Promise<SaveSphereAiProviderAddResponse> => viaClient((c) => c.saveSphereAiAddProvider(undefined, body)),
    removeAiProvider: (id): Promise<SaveSphereAiProviderRemoveResponse> => viaClient((c) => c.saveSphereAiRemoveProvider(undefined, id)),
    setAiProviderModels: (id, body): Promise<SaveSphereAiProvider> => viaClient((c) => c.saveSphereAiSetProviderModels(undefined, id, body)),
    setAiKey: (id, key): Promise<SaveSphereAiKeyResponse> => viaClient((c) => c.saveSphereAiSetKey(undefined, id, { key })),
    clearAiKey: (id): Promise<SaveSphereAiKeyResponse> => viaClient((c) => c.saveSphereAiClearKey(undefined, id)),
    setAiCap: (monthlyCapMicroUsd): Promise<SaveSphereAiCapResponse> => viaClient((c) => c.saveSphereAiSetCap(undefined, { monthlyCapMicroUsd })),
    getAiLedger: (query): Promise<SaveSphereAiLedgerResponse> => viaClient((c) => c.saveSphereAiLedger(undefined, query)),
    getAiDisclosure: (): Promise<SaveSphereAiDisclosureResponse> => viaClient((c) => c.saveSphereAiDisclosure(undefined)),
    getEmbeddingsStatus: (): Promise<SaveSphereEmbeddingsStatus> => viaClient((c) => c.saveSphereAiEmbeddings(undefined)),
    getEmbeddingModel: (): Promise<SaveSphereEmbeddingModelStatus> => viaClient((c) => c.saveSphereAiEmbeddingModel(undefined)),
    installEmbeddingModel: (): Promise<SaveSphereEmbeddingModelStatus> => viaClient((c) => c.saveSphereAiEmbeddingModelInstall(undefined)),
    getItemProposal: (itemId): Promise<SaveSphereItemProposalResponse> => viaClient((c) => c.saveSphereItemProposal(undefined, itemId)),
    acceptProposal: (proposalId, body): Promise<SaveSphereAcceptProposalResponse> => viaClient((c) => c.saveSphereAcceptProposal(undefined, proposalId, body)),
    rejectProposal: (proposalId, body): Promise<SaveSphereRejectProposalResponse> => viaClient((c) => c.saveSphereRejectProposal(undefined, proposalId, body)),
    undoProposal: (proposalId): Promise<SaveSphereUndoProposalResponse> => viaClient((c) => c.saveSphereUndoProposal(undefined, proposalId)),
    setItemPins: (itemId, body): Promise<SaveSpherePinsResponse> => viaClient((c) => c.saveSphereSetItemPins(undefined, itemId, body)),
    organizeItem: (itemId): Promise<SaveSphereOrganizeRequestResponse> => viaClient((c) => c.saveSphereOrganizeItem(undefined, itemId)),
    askCopilot: (body): Promise<SaveSphereCopilotAskResponse> => copilotCall((c) => c.saveSphereCopilotAsk(undefined, body)),
    previewCopilot: (body): Promise<SaveSphereCopilotPreviewResponse> => copilotCall((c) => c.saveSphereCopilotPreview(undefined, body)),
    listCopilotThreads: (): Promise<SaveSphereCopilotThreadsResponse> => viaClient((c) => c.saveSphereCopilotThreads(undefined)),
    getCopilotThread: (id): Promise<SaveSphereCopilotThread> => viaClient((c) => c.saveSphereCopilotThread(undefined, id)),
    deleteCopilotThread: (id): Promise<SaveSphereCopilotDeleteResponse> => viaClient((c) => c.saveSphereCopilotDeleteThread(undefined, id)),
    deleteAllCopilotThreads: (): Promise<SaveSphereCopilotDeleteResponse> => viaClient((c) => c.saveSphereCopilotDeleteAllThreads(undefined, true)),
    summarize: (target: SaveSphereSummaryTarget): Promise<SaveSphereSummarizeResponse> => summaryCall((c) => c.saveSphereSummarize(undefined, target)),
    previewSummary: (target: SaveSphereSummaryTarget): Promise<SaveSphereSummaryPreviewResponse> => summaryCall((c) => c.saveSphereSummaryPreview(undefined, target)),
    getSummary: (target: SaveSphereSummaryTarget): Promise<SaveSphereSummaryGetResponse> => viaClient((c) => c.saveSphereGetSummary(undefined, target)),
    deleteSummary: (id: string): Promise<SaveSphereSummaryDeleteResponse> => viaClient((c) => c.saveSphereDeleteSummary(undefined, id)),
    getRelatedItems: (itemId: string): Promise<SaveSphereRelatedResponse> => viaClient((c) => c.saveSphereItemRelated(undefined, itemId)),
    getItemNearDuplicates: (itemId): Promise<SaveSphereNearDuplicatesResponse> => viaClient((c) => c.saveSphereItemNearDuplicates(undefined, itemId)),
    getMailAllowlist: (): Promise<MailAllowlistResponse> => viaClient((c) => c.saveSphereGetMailAllowlist(undefined)),
    setMailAllowlist: (entries): Promise<MailAllowlistResponse> => viaClient((c) => c.saveSphereSetMailAllowlist(undefined, entries)),
    getMailSettings: (): Promise<MailSettingsResponse> => viaClient((c) => c.saveSphereGetMailSettings(undefined)),
    deployMailWorker: (body): Promise<MailWorkerDeployResponse> => viaClient((c) => c.saveSphereDeployMailWorker(undefined, body)),
    listMailConnections: (): Promise<MailConnectionsResponse> => viaClient((c) => c.saveSphereListMailConnections(undefined)),
    startGmailConsent: (body): Promise<GmailConsentStart> => viaClient((c) => c.saveSphereStartGmailConsent(undefined, body)),
    gmailConsentStatus: (pendingId): Promise<GmailConsentStatus> => viaClient((c) => c.saveSphereGmailConsentStatus(undefined, pendingId)),
    setMailConnectionLabel: (id, labelName): Promise<MailConnection> => viaClient((c) => c.saveSphereSetMailConnectionLabel(undefined, id, labelName)),
    setMailConnectionEnabled: (id, enabled): Promise<MailConnection> => viaClient((c) => c.saveSphereSetMailConnectionEnabled(undefined, id, enabled)),
    pollMailConnection: (id): Promise<MailConnectionPollResponse> => viaClient((c) => c.saveSpherePollMailConnection(undefined, id)),
    removeMailConnection: (id): Promise<MailConnectionRemoveResponse> => viaClient((c) => c.saveSphereRemoveMailConnection(undefined, id)),
    listGraphConnections: (): Promise<GraphConnectionsResponse> => viaClient((c) => c.saveSphereListGraphConnections(undefined)),
    startGraphConsent: (body): Promise<GraphConsentStart> => viaClient((c) => c.saveSphereStartGraphConsent(undefined, body)),
    graphConsentStatus: (pendingId): Promise<GraphConsentStatus> => viaClient((c) => c.saveSphereGraphConsentStatus(undefined, pendingId)),
    listGraphFolders: (id): Promise<GraphFoldersResponse> => viaClient((c) => c.saveSphereListGraphFolders(undefined, id)),
    setGraphWatch: (id, body): Promise<GraphConnection> => viaClient((c) => c.saveSphereSetGraphWatch(undefined, id, body)),
    setGraphTeams: (id, body): Promise<GraphConnection> => viaClient((c) => c.saveSphereSetGraphTeams(undefined, id, body)),
    setGraphEnabled: (id, enabled): Promise<GraphConnection> => viaClient((c) => c.saveSphereSetGraphEnabled(undefined, id, enabled)),
    pollGraphConnection: (id): Promise<GraphConnectionPollResponse> => viaClient((c) => c.saveSpherePollGraphConnection(undefined, id)),
    removeGraphConnection: (id): Promise<GraphConnectionRemoveResponse> => viaClient((c) => c.saveSphereRemoveGraphConnection(undefined, id)),
    saveSphereDigest: (): Promise<SaveSphereDigestState> => viaClient((c) => c.saveSphereNotifyDigest(undefined)),
    updateSaveSphereDigest: (body): Promise<SaveSphereDigestState> => viaClient((c) => c.saveSphereUpdateNotifyDigest(undefined, body)),
    sendSaveSphereDigestTest: (): Promise<SaveSphereDigestTestResponse> => viaClient((c) => c.saveSphereNotifyDigestTest(undefined)),
    startSaveSphereDigestConsent: (connectionId): Promise<SaveSphereDigestConsentStart> => viaClient((c) => c.saveSphereNotifyDigestConsent(undefined, { connectionId })),
    revokeSaveSphereDigest: (connectionId): Promise<SaveSphereDigestRevokeResponse> => viaClient((c) => c.saveSphereNotifyDigestRevoke(undefined, { connectionId })),
    listImapConnections: (): Promise<ImapConnectionsResponse> => viaClient((c) => c.saveSphereListImapConnections(undefined)),
    createImapConnection: (body): Promise<ImapConnection> => viaClient((c) => c.saveSphereCreateImapConnection(undefined, body)),
    listImapFolders: (id): Promise<ImapFoldersResponse> => viaClient((c) => c.saveSphereListImapFolders(undefined, id)),
    setImapFolder: (id, body): Promise<ImapConnection> => viaClient((c) => c.saveSphereSetImapFolder(undefined, id, body)),
    setImapEnabled: (id, enabled): Promise<ImapConnection> => viaClient((c) => c.saveSphereSetImapEnabled(undefined, id, enabled)),
    pollImapConnection: (id): Promise<ImapConnectionPollResponse> => viaClient((c) => c.saveSpherePollImapConnection(undefined, id)),
    removeImapConnection: (id): Promise<ImapConnectionRemoveResponse> => viaClient((c) => c.saveSphereRemoveImapConnection(undefined, id)),
    listImportSources: (): Promise<SaveSphereImportSourcesResponse> => viaClient((c) => c.saveSphereImportSources(undefined)),
    uploadImportArchive: async (file, uploadOptions): Promise<{ readonly uploadId: string }> => {
      const subtle = globalThis.crypto?.subtle;
      if (subtle === undefined) throw new HubAdminError('unavailable', 'Uploading needs a secure (https) connection to your Hub, so this file was not sent.');
      const { module, client } = await load();
      try {
        const uploaded = await module.uploadFileResumable(client, module.blobSource(file), {
          name: file.name === '' ? undefined : file.name,
          mime: file.type === '' ? undefined : file.type,
          sha256Hex: module.webCryptoSha256(subtle),
          ...(uploadOptions?.uploadId === undefined ? {} : { uploadId: uploadOptions.uploadId }),
          ...(uploadOptions?.signal === undefined ? {} : { signal: uploadOptions.signal }),
          onSession: (session) => uploadOptions?.onSession?.(session.uploadId),
          onProgress: (progress) => uploadOptions?.onProgress?.({ receivedBytes: progress.receivedBytes, totalBytes: progress.totalBytes }),
        });
        return { uploadId: uploaded.uploadId };
      } catch (error) {
        if (error instanceof module.UploadAbandonedError) throw new HubAdminError('upload-abandoned', 'The upload was abandoned by the Hub.');
        throw await normalize(error, module);
      }
    },
    stageImportRun: (body): Promise<SaveSphereImportRun> => viaClient((c) => c.saveSphereImportStage(undefined, body)),
    startGraphImportRun: (body): Promise<SaveSphereImportRun> => viaClient((c) => c.saveSphereImportGraphStart(undefined, body)),
    fetchImportRun: (id, body): Promise<SaveSphereImportRun> => viaClient((c) => c.saveSphereImportRunFetch(undefined, id, body)),
    listImportRuns: (): Promise<SaveSphereImportRunsResponse> => viaClient((c) => c.saveSphereImportRuns(undefined)),
    getImportRun: (id): Promise<SaveSphereImportRun> => viaClient((c) => c.saveSphereImportRun(undefined, id)),
    previewImportRun: (id): Promise<SaveSphereImportRunPreview> => viaClient((c) => c.saveSphereImportRunPreview(undefined, id)),
    commitImportRun: (id, digest): Promise<SaveSphereImportRun> => viaClient((c) => c.saveSphereImportRunCommit(undefined, id, digest)),
    cancelImportRun: (id): Promise<SaveSphereImportRun> => viaClient((c) => c.saveSphereImportRunCancel(undefined, id)),
    getImportReport: (id): Promise<SaveSphereImportReport> => viaClient((c) => c.saveSphereImportRunReport(undefined, id)),
    previewDudeExport: (body): Promise<SaveSphereExportPreview> => viaClient((c) => c.saveSphereExportPreview(undefined, body)),
    startDudeExport: (body): Promise<SaveSphereExportJob> => viaClient((c) => c.saveSphereExportStart(undefined, body)),
    listDudeExports: (): Promise<SaveSphereExportJobsResponse> => viaClient((c) => c.saveSphereExportJobs(undefined)),
    getDudeExport: (id): Promise<SaveSphereExportJob> => viaClient((c) => c.saveSphereExportJob(undefined, id)),
    deleteDudeExport: (id): Promise<SaveSphereExportDeleteResponse> => viaClient((c) => c.saveSphereExportDelete(undefined, id)),
    previewDudeImport: (uploadId): Promise<SaveSphereImportPreview> => viaClient((c) => c.saveSphereImportPreview(undefined, { uploadId })),
    startDudeImport: (body): Promise<SaveSphereImportJob> => viaClient((c) => c.saveSphereImportStart(undefined, body)),
    listDudeImports: (): Promise<SaveSphereImportJobsResponse> => viaClient((c) => c.saveSphereImportJobs(undefined)),
    getDudeImport: (id): Promise<SaveSphereImportJob> => viaClient((c) => c.saveSphereImportJob(undefined, id)),

    bootstrap: (request: BootstrapRequest): Promise<BootstrapResponse> => viaClient((c) => c.bootstrap(request)),
    signIn,
    currentSession,
    signOut,
    recover: async (recoveryCode, newPassword) => remember(await viaClient((c) => c.recover(recoveryCode, newPassword))),
    ownerReset: (resetToken, newPassword): Promise<OwnerResetResponse> => viaClient((c) => c.ownerReset(resetToken, newPassword)),
  };
}
