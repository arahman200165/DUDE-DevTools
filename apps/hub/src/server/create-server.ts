import Fastify from 'fastify';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from '@dude-devtools/sqlite-store';
import { bindAddress } from '../config/hub-config.js';
import type { HubConfig } from '../config/hub-config.js';
import type { HubPaths } from '../config/data-dir.js';
import { cachedSerializerFactory } from './serializer-cache.js';
import { envelope, hubErrorHandler } from './errors.js';
import { registerHelloRoute } from './routes/hello.js';
import { registerBootstrapRoute } from './routes/bootstrap.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerPhoneOwnerRoutes } from './routes/phone-owner.js';
import { OIDC_SWEEP_INTERVAL_MS, registerOidcRoutes, startOidcFlowSweep } from './routes/oidc.js';
import { createGuestCallback, registerGuestRoutes } from './routes/guest.js';
import { registerGuestContentRoutes } from './routes/guest-content.js';
import { registerGuestViewRoutes } from './routes/guest-view.js';
import { registerGuestWriteRoutes } from './routes/guest-write.js';
import { registerSaveSphereSharingRoutes } from './routes/savesphere-sharing.js';
import { registerSaveSphereLinkRoutes } from './routes/savesphere-links.js';
import { registerPublicContentRoutes } from './routes/public-content.js';
import { registerPublicLinkRoutes } from './routes/public-links.js';
import { createPublicVisits } from '../savesphere/sharing/link-visits.js';
import { createGuestStore, verifyGuestCsrf } from '../auth/guest/guest-store.js';
import { sharingIsActive } from '../savesphere/sharing/sharing-settings.js';
import { createShareService } from '../savesphere/sharing/share-service.js';
import { SYSTEM_ACTOR } from '../savesphere/context.js';
import { registerDriveCallbackRoute } from './routes/drive-callback.js';
import { registerOneDriveCallbackRoute } from './routes/onedrive-callback.js';
import { createOneDriveAuthorizations } from '../hub/onedrive-authorization.js';
import type { OneDriveAuthorizations } from '../hub/onedrive-authorization.js';
import { createDriveAuthorizations } from '../hub/drive-authorization.js';
import type { DriveAuthorizations } from '../hub/drive-authorization.js';
import { createOidcClient } from '../auth/oidc/client.js';
import type { OidcClient, OidcClientOptions } from '../auth/oidc/client.js';
import type { FetchLike } from '../auth/oidc/egress.js';
import { registerSessionRoutes } from './routes/sessions.js';
import { registerDeviceRoutes } from './routes/devices.js';
import { registerTlsAuditRoutes } from './routes/tls-audit.js';
import { registerSecurityAlertRoutes } from './routes/security-alerts.js';
import { registerPresenceRoutes } from './routes/presence.js';
import { registerJobsRoute } from './routes/jobs.js';
import { registerQueueRoute } from './routes/queue.js';
import { registerProvisioningRoute } from './routes/provisioning.js';
import { registerIngestRoutes } from './routes/ingest.js';
import { registerSaveSphereMailRoutes } from './routes/savesphere-mail.js';
import { registerSaveSphereMailWorkerRoutes } from './routes/savesphere-mail-worker.js';
import { registerSaveSphereGmailRoutes } from './routes/savesphere-gmail.js';
import { registerSaveSphereGraphRoutes } from './routes/savesphere-graph.js';
import type { GraphConnector } from '../savesphere/mail/graph/graph-connector.js';
import { registerSaveSphereImapRoutes } from './routes/savesphere-imap.js';
import type { ImapConnector } from '../savesphere/mail/imap/imap-connector.js';
import { createOAuthAuthorizations } from '../hub/oauth-authorization.js';
import type { GmailConnector } from '../savesphere/mail/gmail/gmail-connector.js';
import { createCloudflareClient } from '../savesphere/mail/cloudflare-client.js';
import type { CloudflareClientFactory } from '../savesphere/mail/cloudflare-client.js';
import { createMailWorkerDeployer } from '../savesphere/mail/mail-worker-deploy.js';
import type { MailIngestService } from '../savesphere/mail/mail-ingest-service.js';
import { registerUploadRoutes } from './routes/uploads.js';
import { registerSaveSphereRoutes } from './routes/savesphere.js';
import { getDevice } from '../devices/registry.js';
import { registerSaveSphereStructureRoutes } from './routes/savesphere-structure.js';
import { registerSaveSphereViewsRoutes } from './routes/savesphere-views.js';
import { registerSaveSphereSearchesRoutes } from './routes/savesphere-searches.js';
import { registerSaveSphereTasksRoutes } from './routes/savesphere-tasks.js';
import { registerSaveSphereRemindersRoutes } from './routes/savesphere-reminders.js';
import { registerSaveSphereItemGraphRoutes } from './routes/savesphere-item-graph.js';
import { registerSaveSphereJournalRoutes } from './routes/savesphere-journal.js';
import type { HubAi } from '../savesphere/ai/index.js';
import { registerSaveSphereSrsRoutes } from './routes/savesphere-srs.js';
import { registerSaveSphereAiRoutes } from './routes/savesphere-ai.js';
import { registerSaveSphereAiProcessingRoutes } from './routes/savesphere-ai-processing.js';
import { registerSaveSphereAiEmbeddingsRoutes } from './routes/savesphere-ai-embeddings.js';
import { registerSaveSphereAiTranscriptionRoutes } from './routes/savesphere-ai-transcription.js';
import { registerSaveSphereAiCloudRecognitionRoutes } from './routes/savesphere-ai-cloud-recognition.js';
import type { CloudRecognitionService } from '../savesphere/ai/recognition/cloud-recognition-service.js';
import { registerSaveSphereAiOrganizeRoutes } from './routes/savesphere-ai-organize.js';
import { registerSaveSphereAiCopilotRoutes } from './routes/savesphere-ai-copilot.js';
import { registerSaveSphereAiSummariesRoutes } from './routes/savesphere-ai-summaries.js';
import { registerSaveSphereResurfaceRoutes } from './routes/savesphere-resurface.js';
import { registerSaveSphereNotifyRoutes } from './routes/savesphere-notify.js';
import { registerSaveSphereNotifyDigestRoutes } from './routes/savesphere-notify-digest.js';
import type { DigestService } from '../savesphere/notify/digest/digest-service.js';
import type { NotifyService } from '../savesphere/notify/notify-service.js';
import type { ResurfaceService } from '../savesphere/resurface/resurface-service.js';
import type { HubSummaries } from '../savesphere/summaries/index.js';
import type { CopilotService } from '../savesphere/copilot/copilot-service.js';
import type { OrganizeService } from '../savesphere/ai/organize/organize-service.js';
import type { TranscriptionService } from '../savesphere/ai/transcription/transcription-service.js';
import { eligibleItem } from '../savesphere/ai/pipeline/source.js';
import type { EmbeddingsService } from '../savesphere/ai/vectors/embeddings-service.js';
import type { EmbedEngine } from '../savesphere/ai/embeddings/embed-engine.js';
import type { HybridSearchService } from '../savesphere/ai/hybrid/hybrid-search.js';
import { startAiMaintenance } from '../savesphere/ai/pipeline/timers.js';
import type { AiPipeline } from '../savesphere/ai/pipeline/pipeline.js';
import { registerSaveSphereRecognitionRoutes } from './routes/savesphere-recognition.js';
import type { RecognitionFramework } from '../savesphere/recognition/recognition-framework.js';
import { registerSaveSphereReplicaRoutes } from './routes/savesphere-replica.js';
import { createReplicaService } from '../savesphere/replica-service.js';
import { readBookmarkView } from '../savesphere/capture/bookmark-view.js';
import type { ReplicaService } from '../savesphere/replica-service.js';
import type { UploadService } from '../uploads/upload-service.js';
import { createIngestTokenStore } from '../ingest/ingest-tokens.js';
import { createExtensionOriginStore } from '../ingest/extension-origins.js';
import type { ExtensionOriginStore } from '../ingest/extension-origins.js';
import { createRequireIngest } from '../auth/ingest-auth.js';
import { createRequireSaveSphereCaller } from './routes/savesphere-caller.js';
import { registerSaveSphereCaptureRoutes } from './routes/savesphere-capture.js';
import { registerSaveSphereBookmarkRoutes } from './routes/savesphere-bookmarks.js';
import { registerSaveSpherePdfExportRoutes } from './routes/savesphere-pdf-export.js';
import type { PdfExportService } from '../savesphere/pdf-export/export-service.js';
import { registerSaveSphereInboxRoutes } from './routes/savesphere-inbox.js';
import type { ArchiveService } from '../savesphere/archive/archive-service.js';
import type { LinkFetchService } from '../savesphere/capture/link-fetch-service.js';
import type { CaptureService } from '../savesphere/capture/capture-service.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerStandbyRoutes } from './routes/standby.js';
import { defaultOpenStandbyDestination } from '../standby/repositories.js';
import { startNotificationProducers } from '../notifications/producers.js';
import { recordGuestActivity } from '../savesphere/sharing/guest-records.js';
import { readNotifyPreferences } from '../savesphere/notify/notify-service.js';
import type { InviteMailer } from '../savesphere/sharing/invite-mail.js';
import { startNotificationRetention } from '../notifications/retention.js';
import { createJobRegistry } from '../jobs/job-status.js';
import { registerDiagnosticsRoute } from './routes/diagnostics.js';
import { registerReachabilityRoute } from './routes/reachability.js';
import { registerTunnelRoute } from './routes/tunnel.js';
import { registerBackupRoutes } from './routes/backup.js';
import { createHostFacts, currentConfig, gatherRunningHubDeps } from '../diagnostics/gather.js';
import { collectDiagnostics } from '../diagnostics/engine.js';
import { createCachedNameResolver } from '../diagnostics/addresses.js';
import type { InterfaceMap, NameResolution } from '../diagnostics/addresses.js';
import type { HubDiagnosticsReport, HubDiagnosticsTunnel, HubProvisioningResponse, HubQueueStatusResponse, HubTunnelStatusResponse } from '@dude-devtools/contracts/hub';
import { TUNNEL_TRUSTED_PEERS } from '../config/hub-config.js';
import type { DiagnosticsHostFacts, DiagnosticsOverride } from '../diagnostics/engine.js';
import { defaultExec } from '../service/common.js';
import type { ExecFn } from '../service/common.js';
import { registerDeviceAuthRoutes } from './routes/device-auth.js';
import { registerSyncRoutes } from './routes/sync.js';
import { registerWebRecordRoutes } from './routes/web-records.js';
import { registerCollabRoomRoutes } from './routes/collab-rooms.js';
import { registerCollabHistoryRoutes } from './routes/collab-history.js';
import { COLLAB_HISTORY_PRUNE_INTERVAL_MS, startCollabHistoryPruning } from '../collab/history.js';
import { startCollabMaintenance } from '../collab/maintenance.js';
import { collabKindForEntity } from '@dude-devtools/collab-doc';
import { createCollabRegistry } from '../collab/doc-registry.js';
import type { CollabRegistry, CollabRegistryOptions } from '../collab/doc-registry.js';
import { registerCollabSocket } from '../collab/collab-socket.js';
import type { CollabSocketTimings } from '../collab/collab-socket.js';
import { createCollabRooms } from '../collab/rooms.js';
import type { CollabRooms, CollabRoomsOptions } from '../collab/rooms.js';
import { observeCanonicalCommits } from '../db/canonical-repository.js';
import { SYNC_COMPACTION_INTERVAL_MS, registerSyncCompaction } from './sync-compaction.js';
import type { SyncCompactionOptions } from './sync-compaction.js';
import { registerDeviceRecoveryRoutes } from './routes/device-recovery.js';
import { createRequireDevice } from '../auth/device-auth.js';
import { HubEvents } from '../auth/hub-events.js';
import { createRequireOwner } from '../auth/owner-auth.js';
import { verifyCsrf } from '../auth/sessions.js';
import { ConfirmationStore } from '../security/confirmation-store.js';
import type { PasswordParams } from '../auth/password.js';
import { createStaticHandler } from './static.js';
import { ensureActiveTlsPin } from './tls-pins.js';
import { ItemPresence } from '../realtime/item-presence.js';
import { ItemComments } from '../realtime/item-comments.js';
import { createGuestWriteBudget } from '../savesphere/sharing/guest-actions.js';
import { registerCommentRoutes } from './routes/comments.js';
import { registerRealtime } from '../realtime/realtime.js';
import { registerWsHost } from '../realtime/ws-host.js';
import { registerDocSocket } from '../savesphere/docs/doc-socket.js';
import type { DocSocketTimings } from '../savesphere/docs/doc-socket.js';
import { registerGuestDocSocket } from '../savesphere/docs/guest-doc-socket.js';
import type { GuestDocSocketOverrides } from '../savesphere/docs/guest-doc-socket.js';
import type { DocStore } from '../savesphere/docs/doc-store.js';
import type { NotesServices } from '../savesphere/index.js';
import type { BlobStore } from '../blobs/blob-store.js';
import { startDocSweeps } from '../savesphere/docs/sweep.js';
import { HISTORY_THIN_INTERVAL_MS, startHistoryThinning } from '../savesphere/history-job.js';
import type { HistoryService } from '../savesphere/history-service.js';
import { TRASH_MARK_INTERVAL_MS, startTrashMarking } from '../savesphere/trash-job.js';
import type { PurgeService } from '../savesphere/purge-service.js';
import type { VaultService } from '../savesphere/vault/vault-service.js';
import { registerSaveSphereVaultRoutes } from './routes/savesphere-vault.js';
import type { VaultMoveService } from '../savesphere/vault/move-service.js';
import { registerSaveSphereExportRoutes } from './routes/savesphere-export.js';
import type { ExportService } from '../savesphere/export/export-service.js';
import { registerSaveSphereImportRoutes } from './routes/savesphere-import.js';
import type { ImportService } from '../savesphere/import/import-service.js';
import { registerSaveSphereImportsRoutes } from './routes/savesphere-imports.js';
import type { ImportRunService } from '../savesphere/import/import-run-service.js';
import { IMPORT_SWEEP_INTERVAL_MS, startImportSweep } from '../savesphere/import/import-sweep-job.js';
import type { InkRecognitionService } from '../savesphere/recognition/ink-recognition-service.js';
import { RECOGNITION_SWEEP_INTERVAL_MS, startRecognitionSweep } from '../savesphere/recognition/ink-recognition-job.js';
import { RECOGNITION_BACKFILL_INTERVAL_MS, startRecognitionBackfill } from '../savesphere/recognition/recognition-backfill-job.js';
import type { OcrCoverage } from '../savesphere/recognition/ocr-coverage.js';
import type { RealtimeTimings } from '../realtime/realtime.js';
import type { HubLoggerOptions } from './logger.js';
import { AUDIT_PRUNE_INTERVAL_MS, audit, startAuditPruning } from '../security/audit.js';
import { registerSecurityHeaders } from '../security/headers.js';
import { createHostGuard, registerHostGuard } from '../security/host-guard.js';
import { createRateLimiter, registerRateLimit, withPrincipalLimit } from '../security/rate-limit.js';
import { noteFloodHit, registerIpBlock } from '../security/ip-block.js';
import { createHstsPolicy } from '../security/hsts.js';
import { registerTransferFence } from '../security/transfer-fence.js';
import { trustProxyFor } from '../security/trusted-proxy.js';
import type { RateLimiterOptions } from '../security/rate-limit.js';
import { registerRequestGuard } from '../security/request-guard.js';
import { registerAuthBeforeValidation } from '../security/auth-order.js';
import type { CsrfVerifier } from '../security/request-guard.js';

export const HUB_BODY_LIMIT = 64 * 1024;

declare module 'fastify' {
  interface FastifyInstance {
    hubDiagnostics: (override?: DiagnosticsOverride) => Promise<HubDiagnosticsReport>;
    /** The collaborative document registry (PD-101); the `/api/v1/collab` socket opens documents through it. */
    collab: CollabRegistry;
    /** Markdown Workspace rooms (PD-104): ephemeral, in Hub memory only. */
    collabRooms: CollabRooms;
    /** The Google sign-in relying party (always present; `enabled` is false without an `oidc` block). */
    oidc: OidcClient;
  }
}

export interface CreateHubServerOptions {
  paths: HubPaths;
  config: Pick<HubConfig, 'webRoot'> & Partial<Pick<HubConfig, 'bind' | 'exposure' | 'oidc'>>;
  /** Injected clock for rate limiting and audit pruning (tests). */
  now?: () => number;
  /** Overrides how the CSRF header is verified against the session cookie (default: the session store). */
  csrfVerifier?: CsrfVerifier;
  /** Additional accepted Host names (tests); operators configure `exposure.names`. */
  extraHosts?: readonly string[];
  rateLimit?: RateLimiterOptions;
  /** Realtime timers and limits (tests inject short ones). */
  realtime?: Partial<RealtimeTimings>;
  /** Sync compaction timer and retention (tests inject short ones). */
  sync?: SyncCompactionOptions;
  /** Collaborative document timings (tests inject short ones): idle unload, tail compaction, update flush and materialization. */
  collab?: Pick<CollabRegistryOptions, 'idleUnloadMs' | 'compactAfterUpdates' | 'store' | 'materializer' | 'history'>;
  /** Collaboration socket timers and limits (tests inject short ones). */
  collabSocket?: Partial<CollabSocketTimings>;
  /** Markdown room limits and idle close (tests inject short ones). */
  collabRooms?: Pick<CollabRoomsOptions, 'idleCloseMs' | 'maxRooms' | 'maxParticipants'>;
  /** Registers routes before the server is ready (the security hooks are already installed). */
  configure?: (app: FastifyInstance) => void;
  tls: { keyPem: string; certPem: string; spkiSha256: string };
  hub: { db: Db; hubInstanceId: string };
  hubVersion: string;
  /** Endpoint diagnostics: injectable host facts (service state, firewall rule; cached 60 s) so tests never touch Windows. */
  diagnostics?: { exec?: ExecFn; platform?: NodeJS.Platform; host?: () => Promise<DiagnosticsHostFacts>; resolveDns?: (names: readonly string[]) => Promise<NameResolution[]>; interfaces?: () => InterfaceMap };
  /** Backup status read model: `run` supplies the unattended-key (backup v2 master key) presence check (request handlers never import the key modules). */
  backup?: { scheduleKeyPresent?: () => boolean };
  /** Durable queue read model (32-SS1): `run` supplies it once `savesphere.db` is open; without it `GET /api/v1/queue` reports the queue as unavailable. */
  queue?: { status: () => HubQueueStatusResponse };
  /**
   * The open `savesphere.db` (32-SS1, Milestone 843): `run` supplies it once SaveSphere storage exists. The token-only ingest scaffold keeps its
   * `ingest_tokens` there; without it the owner's token routes answer 409 and every ingest token is unknown (`/api/v1/ingest/*` stays 401).
   */
  ingest?: { db: Db };
  /**
   * The open `savesphere.db` holding the owner's sharing switch (32-SS6, Milestone 1055): `run` supplies it once SaveSphere storage exists. Without it, or while sharing is off or paused, every guest
   * sign-in and guest request is refused.
   */
  saveSphereSharing?: { db: Db };
  /**
   * The resumable upload service (32-SS1, Milestone 845): `run` supplies it from the queue runtime once `savesphere.db` is open; without it the
   * upload routes answer 409. The chunk route has its own raw-stream parser; `HUB_BODY_LIMIT` is untouched everywhere else.
   */
  uploads?: { service: UploadService };
  /**
   * The SaveSphere capture service (32-SS3, Milestone 895, PD-184): `run` supplies the one `HubSaveSphere.capture` built on the notes context. The capture routes (owner or device on
   * `/api/v1/savesphere/captures`, an ingest token on `/api/v1/ingest/captures`) are always registered; without it they answer 409 `unavailable`.
   */
  saveSphereCapture?: { service: CaptureService };
  /**
   * The mail ingest service (32-SS3, Milestone 905 part B, PD-192): `run` supplies `HubSaveSphere.mailIngest`. `POST /api/v1/ingest/mail` (an `ingest:mail` token) and the owner's allowlist and
   * counters routes are always registered; without it the owner routes answer 409 `unavailable` and the Worker's route answers 503 (so the sender retries).
   */
  saveSphereMail?: { service: MailIngestService };
  /**
   * The `save@` mail Worker deploy (Milestone 906, PD-192): `POST /api/v1/savesphere/mail/worker/deploy` is always registered (owner plus step-up); it needs the ingest token store, so without `ingest` it answers 409
   * `unavailable`. `cloudflare` builds the client for one request's API token (specs inject a fake; the default is the pinned `api.cloudflare.com` client).
   */
  saveSphereMailWorker?: { cloudflare?: CloudflareClientFactory };
  /**
   * The Gmail connector (32-SS3, Milestone 907, PD-192): `run` supplies `HubSaveSphere.gmail`. The owner routes under `/api/v1/savesphere/mail/connections` answer 409 `unavailable` without it, and its consent's
   * callback (`GET /api/v1/savesphere/mail/google/callback`, session-less, exempt from the cross-site refusal only while a consent waits) then never has anything waiting.
   */
  saveSphereGmail?: { service: GmailConnector };
  /**
   * The Microsoft Graph connector (32-SS3, Milestone 908, PD-192): `run` supplies `HubSaveSphere.graph`. The owner routes under `/api/v1/savesphere/mail/connections/microsoft` answer 409 `unavailable` without it,
   * and its consent's callback (`GET /api/v1/savesphere/mail/microsoft/callback`, session-less, exempt from the cross-site refusal only while a consent waits) then never has anything waiting.
   */
  saveSphereGraph?: { service: GraphConnector };
  /**
   * The IMAP connector (32-SS3, Milestone 909, PD-192): `run` supplies `HubSaveSphere.imap`. The owner routes under `/api/v1/savesphere/mail/connections/imap` answer 409 `unavailable` without it. There is no
   * callback and no session-less route: the one request that carries a password is the owner's, with step-up.
   */
  saveSphereImap?: { service: ImapConnector };
  /** The bookmark link-fetch service (Milestone 896): the owner's refetch and the link-fetch setting. Without it those routes answer 409 `unavailable`. */
  saveSphereLinkFetch?: { service: LinkFetchService };
  /** "Archive original" (Milestone 897): the owner's archive request and the archive settings. Without it those routes answer 409 `unavailable`. */
  saveSphereArchive?: { service: ArchiveService };
  /** The annotated-copy export (Milestone 980, PD-227): the request and status routes of `routes/savesphere-pdf-export.ts`; without it they answer 409 `unavailable`. */
  saveSpherePdfExport?: { service: PdfExportService };
  /**
   * The SaveSphere document store (32-SS2, Milestone 866): `run` supplies it once `savesphere.db` is open. The `/api/v1/savesphere/doc` socket is always
   * registered (an owner session opens it); without a store it answers every `open` with `unavailable`. `sweepMs` and `socket` are for specs.
   */
  saveSphereDocs?: { store: DocStore; sweepMs?: number; socket?: Partial<DocSocketTimings>; guestSocket?: GuestDocSocketOverrides };
  /**
   * The SaveSphere notes-core services (32-SS2, Milestone 867): `run` supplies the ONE instance the document store was built on once `savesphere.db` is
   * open. The `/api/v1/savesphere/*` owner routes (items, collections, tags, links, feed, documents over HTTP) are always registered; without it they answer 409.
   */
  saveSphereNotes?: { services: NotesServices; blobs?: BlobStore };
  /**
   * The SaveSphere version history service (32-SS2, Milestone 873): `run` supplies the one built on the same notes services and document store. The history routes
   * (`/items/:id/history`, `/settings/history`) answer 409 without it, and the `savesphere-history-thin` job exists only with it. `thinIntervalMs` and `thinInitialDelayMs` are for specs.
   */
  saveSphereHistory?: { service: HistoryService; thinIntervalMs?: number; thinInitialDelayMs?: number };
  /**
   * The SaveSphere trash expiry and purge service (32-SS2, Milestone 874, PD-167): `run` supplies the one built on the same notes services, document store and blob
   * store. The `trash` and `purge` routes answer 409 without it, and the `savesphere-trash-mark` job (it only marks; nothing is ever deleted by a timer) exists
   * only with it. `markIntervalMs` and `markInitialDelayMs` are for specs.
   */
  saveSpherePurge?: { service: PurgeService; markIntervalMs?: number; markInitialDelayMs?: number };
  /**
   * The SaveSphere vault service (32-SS2, Milestone 883, PD-175, PD-176, PD-177): `run` supplies the one built on the same notes context. The `/api/v1/savesphere/vault`
   * routes are always registered and answer 409 `unavailable` without it; with it the Hub starts the idle-lock watch and locks the vault when the server closes.
   * `idleWatchMs` is for specs (0 starts no timer).
   */
  saveSphereVault?: { service: VaultService; idleWatchMs?: number };
  /**
   * The SaveSphere complete export service (32-SS2, Milestone 885, PD-178, PD-179): `run` supplies the one built on the same notes services, document store, vault and blob
   * store. The `/api/v1/savesphere/export` owner routes are always registered; they answer 409 `unavailable` without it.
   */
  saveSphereExport?: { service: ExportService };
  /** The scratch directory of the flashcard deck export (`storage/exports/decks`, Milestone 1019); absent means `GET /savesphere/decks/export` answers 409 `unavailable`. */
  saveSphereDecksExport?: { dir: string };
  /**
   * The SaveSphere AI foundation (32-SS5, Milestone 1025): `run` supplies the one `createHubAi` instance (settings, ledger, broker, provider registry, keys) once `savesphere.db` is open. The `/api/v1/savesphere/ai/*` owner
   * routes are always registered; they answer 409 `unavailable` without it. No provider adapter is registered by default, so nothing leaves the Hub.
   */
  saveSphereAi?: { ai: HubAi };
  /**
   * The AI processing pipeline (32-SS5, Milestone 1027): its status, pause, resume, cancel and per-item derived-data routes, the Hub notification port of its queue-depth alarm and its maintenance timer (the lazy
   * backfill and the sweep). `maintenance: false` leaves the timer off (specs).
   */
  saveSphereAiPipeline?: { pipeline: AiPipeline; maintenance?: false };
  /**
   * The embeddings service (32-SS5, Milestone 1028): the status, drift-check and rebuild routes over the vector component (`data/vectors.db`). The routes are always registered; they answer 409 `unavailable` without it.
   */
  /** Moving a library item into the vault (32-SS6, Milestone 1088). */
  saveSphereVaultMove?: { service: VaultMoveService };
  saveSphereEmbeddings?: { service: EmbeddingsService; /** The local model's install and status (Milestone 1028). */ engine?: EmbedEngine };
  /** The transcription controller (32-SS5, Milestone 1030): the status, model install and choice, and the per-item transcribe request. The routes are always registered; they answer 409 `unavailable` without it. */
  saveSphereTranscription?: { service: TranscriptionService };
  /** The per-item cloud recognition request and never-cloud flag (32-SS5, Milestone 1031): the routes are always registered; they answer 409 `unavailable` without it. */
  saveSphereCloudRecognition?: { service: CloudRecognitionService };
  /** Confidence-gated organization (Milestone 1032): the proposals, pins, organize request and near-duplicates routes. */
  saveSphereOrganize?: { service: OrganizeService };
  /** The Copilot (Milestone 1035): ask, preview and the thread routes. */
  saveSphereCopilot?: { service: CopilotService };
  /** Summaries and related items (Milestone 1037): the summary routes and `GET /items/:id/related`; absent means they answer 409 `unavailable`. */
  saveSphereSummaries?: HubSummaries;
  /** Resurfacing (Milestone 1038): the list, its settings and dismiss, snooze or never on an item; absent means the routes answer 409 `unavailable`. */
  saveSphereResurface?: { service: ResurfaceService };
  /** Notification preferences, the content-free test preview and the permission-denied report (Milestone 1039); absent means the routes answer 409 `unavailable`. */
  saveSphereNotify?: { service: NotifyService };
  /** Emailing guest invites (Milestone 1079); absent means an invite link is only copied. */
  saveSphereInviteMail?: { service: InviteMailer };
  /** The email digest (Milestone 1041): the schedule, the account and the send consent; absent means its routes answer 409 `unavailable`. */
  saveSphereNotifyDigest?: { service: DigestService };
  /** The hybrid search (32-SS5, Milestone 1029): `GET /api/v1/savesphere/search` with `mode` and a result header; absent means the keyword search alone. */
  saveSphereHybrid?: { service: HybridSearchService };
  /**
   * The SaveSphere verified import service (32-SS2, Milestone 886, PD-178, PD-179): `run` supplies the one built on the same notes services, document store, vault and blob store.
   * The `/api/v1/savesphere/import` owner routes are always registered; they answer 409 `unavailable` without it.
   */
  saveSphereImport?: { service: ImportService };
  /**
   * The SaveSphere import framework (32-SS3, Milestone 912, PD-197): `run` supplies the run service built on the same notes services. Its `/api/v1/savesphere/imports` routes are always registered and
   * answer 409 `unavailable` without it; with it the `savesphere-import-staging-sweep` job exists. `sweepIntervalMs` and `sweepInitialDelayMs` are for specs.
   */
  saveSphereImportRuns?: { service: ImportRunService; sweepIntervalMs?: number; sweepInitialDelayMs?: number };
  /**
   * The SaveSphere handwriting recognition service (32-SS4, Milestone 973, PD-224): `run` supplies the one built on the same document store and queue. With it the `savesphere-recognition-sweep` job exists
   * (it only queues `ink.recognize` jobs; the queue runs them). `sweepIntervalMs` and `sweepInitialDelayMs` are for specs.
   */
  saveSphereRecognition?: { service: Pick<InkRecognitionService, 'sweep'>; sweepIntervalMs?: number; sweepInitialDelayMs?: number };
  /**
   * The one-time OCR backfill's timer (32-SS4, Milestone 986, PD-230): `run` supplies the coverage of the recognition framework. With it the `savesphere-recognition-backfill` job exists; each tick queues the throttled, resumable
   * `recognition.backfill` queue job while an engine is available and the walk is not finished. `intervalMs` and `initialDelayMs` are for specs.
   */
  saveSphereRecognitionBackfill?: { service: Pick<OcrCoverage, 'backfillTick'>; intervalMs?: number; initialDelayMs?: number };
  /** The recognition framework (32-SS4, Milestone 983, PD-229): `run` supplies the one built with the SaveSphere services. Its `/api/v1/savesphere/recognition` routes answer 409 `unavailable` without it. */
  saveSphereRecognitionFramework?: { service: RecognitionFramework };
  /** SaveSphere provisioning read model (32-SS1, Milestone 835): `run` supplies it; without it `GET /api/v1/provisioning` reports not provisioned. */
  provisioning?: { status: () => Promise<HubProvisioningResponse> };
  /**
   * Managed tunnel read model and diagnostics facts (32-SS1, Milestone 837): `run` supplies them from the tunnel runtime. `facts(candidate)`
   * reports the connector for the live configuration, or for the configuration the `network tunnel on` gate is evaluating.
   */
  tunnel?: { status: () => HubTunnelStatusResponse; facts: (candidate?: { enabled: boolean; hostname: string }) => HubDiagnosticsTunnel };
  /**
   * Google (OIDC) sign-in (32-SS1, Milestone 842). The Hub always registers the routes; `config.oidc` decides whether they can serve. `run`
   * supplies the client secret reader and the cheap presence check (request handlers never import the secret store); specs inject the
   * fake provider's `fetch`, a short flow lifetime and a secret.
   */
  /** The in-memory pending Google Drive authorization the admin pipe's connect methods share with the callback route (Milestone 856); default: a private one that never has anything waiting. */
  driveAuthorizations?: DriveAuthorizations;
  /** The in-memory pending OneDrive authorization (Milestone 857) shared with its callback route; default: a private one that never has anything waiting. */
  onedriveAuthorizations?: OneDriveAuthorizations;
  oidc?: { readClientSecret?: OidcClientOptions['readClientSecret']; clientSecretPresent?: () => boolean; fetch?: FetchLike; flowTtlMs?: number; timeoutMs?: number };
  logger?: boolean | HubLoggerOptions;
  /** Cheaper Argon2 settings for specs only. */
  passwordParams?: PasswordParams;
}

export function createHubServer(options: CreateHubServerOptions): FastifyInstance {
  ensureActiveTlsPin(options.hub.db, { spkiSha256: options.tls.spkiSha256, certPem: options.tls.certPem });

  const app = Fastify({
    https: { key: options.tls.keyPem, cert: options.tls.certPem, minVersion: 'TLSv1.2' },
    logger: options.logger ?? false,
    bodyLimit: HUB_BODY_LIMIT,
    trustProxy: trustProxyFor(options.config.exposure?.proxy?.trusted),
    schemaController: { compilersFactory: { buildSerializer: cachedSerializerFactory() } },
    ajv: { customOptions: { strict: true, removeAdditional: false, coerceTypes: false, allErrors: false } },
  });

  app.setErrorHandler(hubErrorHandler);
  // Every route guard runs before its body is read or its schema is checked (PD-291). Hooked before the first route registers.
  registerAuthBeforeValidation(app);
  app.decorate('hubEvents', new HubEvents());

  // Order: rate limit, host guard, request guard, routes. Headers are added to every response.
  const now = options.now ?? Date.now;
  const getPort = (): number => {
    const address = app.server.address();
    return typeof address === 'object' && address ? address.port : 0;
  };
  const proxy = options.config.exposure?.proxy;
  const hstsPolicy = createHstsPolicy({ db: options.hub.db, tlsDir: options.paths.tlsDir, proxy: proxy !== undefined });
  registerSecurityHeaders(app, { hsts: hstsPolicy });
  const limiter = createRateLimiter({ now, ...options.rateLimit });
  // A transferred Hub refuses every API request but `hello` before any other hook sees it (PD-071): no flood strike, no audit, no auth.
  registerTransferFence(app, options.hub.db);
  registerIpBlock(app, options.hub.db, now);
  registerRateLimit(app, limiter, undefined, { onFlood: (ip) => noteFloodHit(options.hub.db, ip, now()) });
  const tunnelConfig = options.config.exposure?.tunnel;
  const hostGuard = createHostGuard({
    bind: options.config.bind ?? 'loopback', names: options.config.exposure?.names ?? [], ...(proxy ? { proxy } : {}),
    ...(proxy && tunnelConfig?.enabled ? { tunnel: { hostname: tunnelConfig.hostname } } : {}), ...(options.extraHosts ? { extraHosts: options.extraHosts } : {}),
  }, getPort);
  app.decorate('hostGuard', hostGuard);
  registerHostGuard(app, hostGuard);
  const csrfVerifier: CsrfVerifier = options.csrfVerifier ?? ((cookie, header) => verifyCsrf(options.hub.db, cookie, header, now()));
  const driveAuthorizations = options.driveAuthorizations ?? createDriveAuthorizations();
  const onedriveAuthorizations = options.onedriveAuthorizations ?? createOneDriveAuthorizations();
  // The extension-origin allowlist lives in `savesphere.db` (Milestone 895): built once the ingest store is, read lazily by the request guard (no origin is allowed before that).
  let extensionOrigins: ExtensionOriginStore | undefined;
  const guestCsrfVerifier: CsrfVerifier = (cookie, header) => verifyGuestCsrf(options.hub.db, cookie, header, now());
  registerRequestGuard(app, { hostGuard, csrfVerifier, guestCsrfVerifier, ingestOriginAllowed: (origin) => extensionOrigins?.isAllowed(origin) === true, oidcEnabled: () => options.config.oidc !== undefined, driveCallbackWaiting: () => driveAuthorizations.waiting(), onedriveCallbackWaiting: () => onedriveAuthorizations.waiting(), gmailCallbackWaiting: () => options.saveSphereGmail?.service.authorizations.waiting() === true, graphCallbackWaiting: () => options.saveSphereGraph?.service.authorizations.waiting() === true });
  // Read-only job status (PD-112). `run` registers the timers it starts; the two below belong to this server. `onChange` is wired once realtime exists.
  const jobs = createJobRegistry({ db: options.hub.db, now });
  app.decorate('hubJobs', jobs);
  jobs.register('audit-prune', AUDIT_PRUNE_INTERVAL_MS);
  jobs.register('sync-compaction', options.sync?.compactionIntervalMs ?? SYNC_COMPACTION_INTERVAL_MS);
  const stopPruning = startAuditPruning(options.hub.db, now, AUDIT_PRUNE_INTERVAL_MS, jobs.handle('audit-prune'));
  app.addHook('onClose', async () => { stopPruning(); });
  options.configure?.(app);

  registerHelloRoute(app, {
    db: options.hub.db,
    hubInstanceId: options.hub.hubInstanceId,
    hubVersion: options.hubVersion,
    spkiSha256: options.tls.spkiSha256,
    ...(tunnelConfig?.enabled && proxy ? { tunnelHostname: tunnelConfig.hostname } : {}),
  });

  registerBootstrapRoute(app, {
    db: options.hub.db,
    configDir: options.paths.configDir,
    now,
    ...(options.passwordParams ? { passwordParams: options.passwordParams } : {}),
  });

  const activeSpki = (): string => {
    const row = options.hub.db.prepare("SELECT spki_sha256 FROM tls_pins WHERE state = 'active' LIMIT 1").get() as { spki_sha256: string } | undefined;
    return row?.spki_sha256 ?? options.tls.spkiSha256;
  };
  registerWsHost(app);
  // Who has each item open (32-SS6, PD-275), in memory: the document sockets write it, and it goes out on the realtime socket (owner) and guest presence sockets.
  const itemPresence = new ItemPresence();
  app.decorate('itemPresence', itemPresence);
  // Which items' comments changed (32-SS6, PD-276), for the same two sockets.
  const itemComments = new ItemComments();
  app.decorate('itemComments', itemComments);
  const realtime = registerRealtime(app, {
    db: options.hub.db, now, hostGuard, activeSpki, itemPresence, itemComments, ...(options.realtime ? { timings: options.realtime } : {}),
  });

  const confirmations = new ConfirmationStore();
  // Authenticated requests are metered per principal (session or device) once auth resolves it, not per address.
  const ownerKey = (r: FastifyRequest): string | undefined => (r.owner ? `owner:${r.owner.sessionHash}` : undefined);
  const requireDevice = withPrincipalLimit(limiter, createRequireDevice({ db: options.hub.db, now }), (r) => (r.device ? `device:${r.device.deviceId}` : undefined));
  const authOptions = {
    db: options.hub.db,
    configDir: options.paths.configDir,
    now,
    confirmations,
    requireOwner: withPrincipalLimit(limiter, createRequireOwner({ db: options.hub.db, now }), ownerKey),
    requireCookieOwner: withPrincipalLimit(limiter, createRequireOwner({ db: options.hub.db, now, kinds: ['cookie'] }), ownerKey),
    ...(options.passwordParams ? { passwordParams: options.passwordParams } : {}),
  };
  registerAuthRoutes(app, authOptions);
  registerPhoneOwnerRoutes(app, { db: options.hub.db, now, requireOwner: authOptions.requireOwner, requireDevice });
  // Google sign-in, link and unlink (Milestone 842). The client never throws into a request path; with no `oidc` block it answers `off`.
  const oidc = createOidcClient({
    config: options.config.oidc, db: options.hub.db, now,
    readClientSecret: options.oidc?.readClientSecret ?? (() => ({ status: 'missing' })),
    ...(options.oidc?.clientSecretPresent ? { clientSecretPresent: options.oidc.clientSecretPresent } : {}),
    ...(options.oidc?.fetch ? { fetch: options.oidc.fetch } : {}),
    ...(options.oidc?.flowTtlMs !== undefined ? { flowTtlMs: options.oidc.flowTtlMs } : {}),
    ...(options.oidc?.timeoutMs !== undefined ? { timeoutMs: options.oidc.timeoutMs } : {}),
  });
  app.decorate('oidc', oidc);
  const stopOidcSweep = startOidcFlowSweep(oidc, OIDC_SWEEP_INTERVAL_MS);
  app.addHook('onClose', async () => { stopOidcSweep(); });
  // Guests (32-SS6, Milestone 1055): their own store, resolver and `/api/v1/guest/*` routes; the shared Google callback hands them their flows.
  const guests = { db: options.hub.db, now, store: createGuestStore({ db: options.hub.db, now }), sharingActive: () => sharingIsActive(options.saveSphereSharing?.db) };
  const joinShares = (guestId: string, shareIds: readonly string[]): void => {
    const ctx = options.saveSphereNotes?.services.ctx;
    if (ctx === undefined) return;
    createShareService(ctx, { isLiveGuest: (id) => { const guest = guests.store.getGuest(id); return guest !== null && guest.state !== 'revoked'; } }).joinInvited(guestId, shareIds, SYSTEM_ACTOR);
    recordGuestActivity(ctx.db, guestId, {}, 'join', new Date(ctx.now()).toISOString());
  };
  registerOidcRoutes(app, { ...authOptions, oidc, guest: createGuestCallback({ ...guests, joinShares }) });
  registerGuestRoutes(app, { ...guests, oidc, limiter });
  // The guest read routes (Milestone 1056, PD-270): metadata of what is shared with the signed-in guest, decided by the one grant resolver.
  registerGuestViewRoutes(app, { store: guests.store, sharingActive: guests.sharingActive, limiter, db: () => options.saveSphereSharing?.db, engine: () => options.saveSphereNotes?.services.structure, docs: () => options.saveSphereDocs?.store, auditDb: options.hub.db, now });
  registerGuestContentRoutes(app, { store: guests.store, sharingActive: guests.sharingActive, limiter, db: () => options.saveSphereSharing?.db, engine: () => options.saveSphereNotes?.services.structure, blobs: () => options.saveSphereNotes?.blobs, auditDb: options.hub.db, now });
  // What a guest changes outside documents (Milestone 1069): create, rename, move, trash and restore, tags, properties, attachments and the guest's resumable uploads.
  const guestBudget = createGuestWriteBudget(now);
  registerGuestWriteRoutes(app, { store: guests.store, sharingActive: guests.sharingActive, limiter, services: () => options.saveSphereNotes?.services, uploads: () => options.uploads?.service, docs: () => options.saveSphereDocs?.store, budget: guestBudget, now });
  // Comments (Milestone 1073, PD-276): the owner's and a guest's routes over one service; no public route.
  registerCommentRoutes(app, { requireOwner: authOptions.requireOwner, store: guests.store, sharingActive: guests.sharingActive, limiter, services: () => options.saveSphereNotes?.services, docs: () => options.saveSphereDocs?.store, hubDb: options.hub.db, budget: guestBudget, changed: (itemId) => itemComments.emit(itemId), now });
  // The owner's sharing routes (Milestone 1059): switch and pause, shares, presets, guests, invites and guest sessions.
  registerSaveSphereSharingRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services, guests: guests.store, inviteOrigin: () => options.config.oidc?.redirectOrigin, viaTunnel: () => options.config.exposure?.tunnel?.enabled === true, inviteMail: () => options.saveSphereInviteMail?.service, purgeVectors: (itemIds) => { options.saveSphereEmbeddings?.service.purgeIneligible(itemIds); }, now });
  // Public links (Milestone 1061, PD-277): the owner's routes, and the anonymous open and visit routes under `/api/v1/public/`.
  registerSaveSphereLinkRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services, hubDb: options.hub.db, publicOrigin: () => options.config.exposure?.proxy?.publicOrigin ?? options.config.oidc?.redirectOrigin, now, ...(options.passwordParams ? { passwordParams: options.passwordParams } : {}) });
  const publicVisits = createPublicVisits({ hubDb: options.hub.db, db: () => options.saveSphereSharing?.db, engine: () => options.saveSphereNotes?.services.structure, sharingActive: guests.sharingActive, now });
  registerPublicLinkRoutes(app, { sharingActive: guests.sharingActive, visits: publicVisits });
  // What a visit reads (Milestone 1062): the link's items, documents and files, decided by the same grant resolver as a guest's.
  registerPublicContentRoutes(app, { visits: publicVisits, sharingActive: guests.sharingActive, db: () => options.saveSphereSharing?.db, engine: () => options.saveSphereNotes?.services.structure, docs: () => options.saveSphereDocs?.store, blobs: () => options.saveSphereNotes?.blobs, auditDb: options.hub.db, now });
  // The Google Drive backup consent's redirect target (Milestone 856): session-less, in-memory only, exempt from the cross-site refusal only while a connect waits.
  registerDriveCallbackRoute(app, { db: options.hub.db, now, drive: driveAuthorizations });
  // The OneDrive backup consent's redirect target (Milestone 857): the same rules for Microsoft's redirect.
  registerOneDriveCallbackRoute(app, { db: options.hub.db, now, onedrive: onedriveAuthorizations });
  registerSessionRoutes(app, authOptions);
  registerTlsAuditRoutes(app, { db: options.hub.db, tlsDir: options.paths.tlsDir, requireOwner: authOptions.requireOwner });
  registerSecurityAlertRoutes(app, { db: options.hub.db, now, requireOwner: authOptions.requireOwner });
  registerPresenceRoutes(app, { realtime, requireOwner: authOptions.requireOwner });
  jobs.onChange = () => realtime.notifyOwnerView('jobs');
  registerJobsRoute(app, { jobs, requireOwner: authOptions.requireOwner });
  registerQueueRoute(app, { requireOwner: authOptions.requireOwner, status: options.queue?.status });
  registerProvisioningRoute(app, { requireOwner: authOptions.requireOwner, status: options.provisioning?.status });
  // The token-only ingest scaffold (Milestone 843, PD-119, PD-149): `/api/v1/ingest/ping` takes an ingest token and nothing else; the owner manages tokens under `/api/v1/admin/ingest-tokens`.
  const ingestStore = options.ingest ? createIngestTokenStore({ db: options.ingest.db, hubDb: options.hub.db, auditWriter: (input) => audit(options.hub.db, input), now }) : undefined;
  extensionOrigins = options.ingest ? createExtensionOriginStore({ db: options.ingest.db, hubDb: options.hub.db, auditWriter: (input) => audit(options.hub.db, input), now }) : undefined;
  registerIngestRoutes(app, { store: () => ingestStore, hubDb: options.hub.db, limiter, now, confirmations, requireOwner: authOptions.requireOwner, origins: () => extensionOrigins });
  // Uploads and captures (Milestone 895, PD-184): the owner session or a device with the SaveSphere category on `/api/v1/...`, an ingest token (`ingest:upload`, `ingest:capture`) on `/api/v1/ingest/...`.
  const requireIngest = createRequireIngest({ store: () => ingestStore, hubDb: options.hub.db, limiter, now });
  const callerAuth = { db: options.hub.db, now, requireOwner: authOptions.requireOwner, requireDevice };
  registerUploadRoutes(app, { requireCaller: createRequireSaveSphereCaller(callerAuth, 'upload'), requireOwner: authOptions.requireOwner, requireIngest: requireIngest('ingest:upload'), service: () => options.uploads?.service });
  registerSaveSphereCaptureRoutes(app, { requireCaller: createRequireSaveSphereCaller(callerAuth, 'capture'), requireIngest: requireIngest('ingest:capture'), capture: () => options.saveSphereCapture?.service });
  registerSaveSphereMailRoutes(app, { requireOwner: authOptions.requireOwner, requireIngest: requireIngest('ingest:mail'), mail: () => options.saveSphereMail?.service, now });
  const mailWorkerDeployer = ingestStore === undefined ? undefined : createMailWorkerDeployer({ tokens: ingestStore, cloudflare: options.saveSphereMailWorker?.cloudflare ?? ((apiToken) => createCloudflareClient(apiToken)), audit: (input) => audit(options.hub.db, input), now });
  registerSaveSphereMailWorkerRoutes(app, { requireOwner: authOptions.requireOwner, deployer: () => mailWorkerDeployer, now });
  registerSaveSphereGmailRoutes(app, {
    requireOwner: authOptions.requireOwner, connector: () => options.saveSphereGmail?.service, db: options.hub.db, now,
    authorizations: options.saveSphereGmail?.service.authorizations ?? createOAuthAuthorizations({ callbackPath: '/', buildAuthorizationUrl: () => '', exchangeCode: () => Promise.resolve({ status: 'unreachable' as const }) }),
  });
  registerSaveSphereGraphRoutes(app, {
    requireOwner: authOptions.requireOwner, connector: () => options.saveSphereGraph?.service, db: options.hub.db, now,
    authorizations: options.saveSphereGraph?.service.authorizations ?? createOAuthAuthorizations({ callbackPath: '/', buildAuthorizationUrl: () => '', exchangeCode: () => Promise.resolve({ status: 'unreachable' as const }) }),
  });
  registerSaveSphereImapRoutes(app, { requireOwner: authOptions.requireOwner, connector: () => options.saveSphereImap?.service, now });
  registerSaveSpherePdfExportRoutes(app, { requireOwner: authOptions.requireOwner, service: () => options.saveSpherePdfExport?.service });
  registerSaveSphereRecognitionRoutes(app, { requireOwner: authOptions.requireOwner, service: () => options.saveSphereRecognitionFramework?.service, confirmations, now });
  registerSaveSphereBookmarkRoutes(app, { requireOwner: authOptions.requireOwner, linkFetch: () => options.saveSphereLinkFetch?.service, archive: () => options.saveSphereArchive?.service, now,
    view: () => {
      const notes = options.saveSphereNotes;
      const linkFetch = options.saveSphereLinkFetch?.service;
      if (notes?.blobs === undefined || linkFetch === undefined) return undefined;
      const blobs = notes.blobs;
      return (itemId) => readBookmarkView(notes.services.ctx, blobs, linkFetch.getBookmark(itemId));
    },
  });
  registerSaveSphereInboxRoutes(app, { requireOwner: authOptions.requireOwner, inbox: () => options.saveSphereNotes?.services.inbox });
  registerSaveSphereRoutes(app, { requireOwner: authOptions.requireOwner, hybrid: () => options.saveSphereHybrid?.service, notes: () => options.saveSphereNotes?.services, docs: () => options.saveSphereDocs?.store, blobs: () => options.saveSphereNotes?.blobs, history: () => options.saveSphereHistory?.service, purge: () => options.saveSpherePurge?.service, desktopDevice: (deviceId) => ['windows', 'macos', 'linux'].includes(getDevice(options.hub.db, deviceId)?.platform ?? ''), confirmations, now });
  // 32-SS5 (Milestone 1007, PD-243, PD-244): owner-defined types, property definitions (and their previewed kind change), the previewed move of items between types and one item's property values.
  registerSaveSphereStructureRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services, confirmations, now });
  // 32-SS5 (Milestone 1011, PD-246): saved views (CRUD and reorder), their paged evaluation and ad hoc query evaluation. Owner credential only; evaluation is a read and audits nothing.
  registerSaveSphereViewsRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services });
  // 32-SS5 (Milestone 1013, PD-246): saved searches, smart collections (members) and the previewed, confirmed, undoable freeze of a smart collection. Owner credential only.
  registerSaveSphereSearchesRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services, confirmations, now });
  // 32-SS5 (Milestone 1015, PD-247): task completion and its undo, the completion log and the task count. Owner credential only, no step-up.
  registerSaveSphereTasksRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services });
  // 32-SS5 (Milestone 1016, PD-248): reminders (list, custom create, snooze or dismiss, delete, reschedule) and the owner's reminder settings. Owner credential only, no step-up.
  registerSaveSphereRemindersRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services });
  // 32-SS5 (Milestone 1017, PD-249): the journal (open or create a day or week entry, the calendar's entry dates, On this day). Owner credential only, no step-up.
  registerSaveSphereJournalRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services });
  // 32-SS5 (Milestone 1020, PD-251): the link graph (the local neighborhood of an item and the filtered global graph). Owner credential only, no step-up, reads only.
  registerSaveSphereItemGraphRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services });
  // 32-SS5 (Milestone 1018, PD-250): flashcards (previewed and confirmed Make flashcards, decks, the daily queue, rating and its undo, previewed and confirmed Reset scheduling, the daily limits). Owner credential only, no step-up.
  registerSaveSphereSrsRoutes(app, { requireOwner: authOptions.requireOwner, notes: () => options.saveSphereNotes?.services, docs: () => options.saveSphereDocs?.store, confirmations, now, blobs: () => options.saveSphereNotes?.blobs, ...(options.saveSphereDecksExport === undefined ? {} : { decksExportDir: options.saveSphereDecksExport.dir }) });
  registerSaveSphereAiProcessingRoutes(app, { requireOwner: authOptions.requireOwner, pipeline: () => options.saveSphereAiPipeline?.pipeline });
  registerSaveSphereAiEmbeddingsRoutes(app, { requireOwner: authOptions.requireOwner, embeddings: () => options.saveSphereEmbeddings?.service, engine: () => options.saveSphereEmbeddings?.engine, now, confirmations });
  registerSaveSphereAiTranscriptionRoutes(app, {
    requireOwner: authOptions.requireOwner, transcription: () => options.saveSphereTranscription?.service, now,
    itemEligible: (id) => { const db = options.saveSphereNotes?.services.ctx.db; return db === undefined ? true : eligibleItem(db, id); },
  });
  registerSaveSphereAiCloudRecognitionRoutes(app, {
    requireOwner: authOptions.requireOwner, cloud: () => options.saveSphereCloudRecognition?.service,
    itemEligible: (id) => { const db = options.saveSphereNotes?.services.ctx.db; return db === undefined ? true : eligibleItem(db, id); },
  });
  registerSaveSphereAiOrganizeRoutes(app, {
    requireOwner: authOptions.requireOwner, organize: () => options.saveSphereOrganize?.service,
    itemEligible: (id) => { const db = options.saveSphereNotes?.services.ctx.db; return db === undefined ? true : eligibleItem(db, id); },
  });
  registerSaveSphereAiCopilotRoutes(app, { requireOwner: authOptions.requireOwner, copilot: () => options.saveSphereCopilot?.service });
  registerSaveSphereAiSummariesRoutes(app, { requireOwner: authOptions.requireOwner, summaries: () => options.saveSphereSummaries });
  registerSaveSphereResurfaceRoutes(app, { requireOwner: authOptions.requireOwner, resurface: () => options.saveSphereResurface?.service });
  registerSaveSphereNotifyRoutes(app, { requireOwner: authOptions.requireOwner, requireCaller: createRequireSaveSphereCaller(callerAuth, 'notify'), now, notify: () => options.saveSphereNotify?.service });
  registerSaveSphereNotifyDigestRoutes(app, { requireOwner: authOptions.requireOwner, digest: () => options.saveSphereNotifyDigest?.service, now });
  registerSaveSphereAiRoutes(app, { requireOwner: authOptions.requireOwner, ai: () => options.saveSphereAi?.ai, now, confirmations });
  // The device-credential replica routes (Milestone 876, PD-171): the same services, a device token plus the SaveSphere category gate instead of the owner session.
  let replicaService: ReplicaService | undefined;
  const replicas = (): ReplicaService | undefined => {
    const services = options.saveSphereNotes?.services;
    if (services === undefined) return undefined;
    replicaService ??= createReplicaService(services.ctx);
    return replicaService;
  };
  registerSaveSphereReplicaRoutes(app, { db: options.hub.db, now, requireDevice, notes: () => options.saveSphereNotes?.services, docs: () => options.saveSphereDocs?.store, blobs: () => options.saveSphereNotes?.blobs, replicas, commentsChanged: (itemId) => itemComments.emit(itemId) });
  // The vault routes (Milestone 883, PD-177): the owner session, or the Android vault token on the routes that accept it; a device token only mints that token.
  registerSaveSphereVaultRoutes(app, { db: options.hub.db, now, requireOwner: authOptions.requireOwner, requireDevice, limiter, vault: () => options.saveSphereVault?.service, move: () => options.saveSphereVaultMove?.service });
  registerSaveSphereExportRoutes(app, { requireOwner: authOptions.requireOwner, exports: () => options.saveSphereExport?.service, confirmations, now });
  registerSaveSphereImportRoutes(app, { requireOwner: authOptions.requireOwner, imports: () => options.saveSphereImport?.service, confirmations, now });
  registerSaveSphereImportsRoutes(app, { requireOwner: authOptions.requireOwner, imports: () => options.saveSphereImportRuns?.service, now });
  if (options.saveSphereVault) {
    const vault = options.saveSphereVault.service;
    const watchMs = options.saveSphereVault.idleWatchMs;
    const stopWatch = watchMs === 0 ? (): void => undefined : vault.startIdleWatch(watchMs);
    app.addHook('onClose', async () => { stopWatch(); vault.dispose(); });
  }
  registerTunnelRoute(app, { requireOwner: authOptions.requireOwner, status: options.tunnel?.status });
  // Notifications (PD-109, PD-110): the closed producer list feeds the table; a new row reaches owner sockets and reader-granted device sockets.
  const producers = startNotificationProducers({
    db: options.hub.db, now, jobs,
    guestActivity: () => {
      const db = options.saveSphereNotes?.services.ctx.db;
      if (db === undefined) return true;
      const prefs = readNotifyPreferences(db);
      return !prefs.pauseAll && prefs.channels['in-app'].enabled && prefs.guestActivity.bell;
    },
    destinationLabel: (id) => currentConfig(options.paths.configFile, { port: 0 }).backup?.destinations?.find((d) => d.id === id)?.label ?? null,
    emit: (n) => {
      app.hubEvents.emit('notification-created', { id: n.id, kind: n.kind, severity: n.severity, title: n.title });
      realtime.notifyOwnerView('notifications');
    },
  });
  app.decorate('hubNotifications', producers);
  const stopGuestWrites = options.saveSphereDocs?.store.onApplied((event) => { if (event.guestId !== null) producers.guestWrite(event.guestId, event.itemId); });
  if (stopGuestWrites) app.addHook('onClose', async () => { stopGuestWrites(); });
  if (options.saveSphereAiPipeline !== undefined) {
    const { pipeline } = options.saveSphereAiPipeline;
    pipeline.bindNotifier((input) => { producers.notify(input); });
    if (options.saveSphereAiPipeline.maintenance !== false) {
      const stopAi = startAiMaintenance(pipeline, { extra: () => { options.saveSphereEmbeddings?.service.sweepOrphans(); } });
      app.addHook('onClose', async () => { stopAi(); });
    }
  }
  const stopRetention = startNotificationRetention(options.hub.db, now, () => realtime.notifyOwnerView('notifications'));
  app.addHook('onClose', async () => { producers.stop(); stopRetention(); });
  registerNotificationRoutes(app, { db: options.hub.db, now, requireOwner: authOptions.requireOwner, requireDevice, changed: () => realtime.notifyOwnerView('notifications') });
  // Warm standby pull (32-SS1, Milestone 849, PD-151): device token plus the per-device standby grant; stored ciphertext only.
  registerStandbyRoutes(app, {
    db: options.hub.db, now, requireDevice,
    backupConfig: () => currentConfig(options.paths.configFile, { port: 0 }).backup,
    openDestination: defaultOpenStandbyDestination(options.paths),
  });
  const startedAt = now();
  const hostFacts = options.diagnostics?.host ?? createHostFacts({ exec: options.diagnostics?.exec ?? defaultExec, ...(options.diagnostics?.platform ? { platform: options.diagnostics.platform } : {}), now });
  const resolveDns = options.diagnostics?.resolveDns ?? createCachedNameResolver({ now });
  const collectHubDiagnostics = async (override?: DiagnosticsOverride): Promise<HubDiagnosticsReport> => {
    const deps = await gatherRunningHubDeps({
      db: options.hub.db, tlsDir: options.paths.tlsDir, configFile: options.paths.configFile, config: { port: 0, ...(options.config.bind ? { bind: options.config.bind } : {}), ...(options.config.exposure ? { exposure: options.config.exposure } : {}) },
      hubVersion: options.hubVersion, startedAt, now, getPort, hsts: hstsPolicy, realtime, host: hostFacts, resolveDns, ...(options.tunnel ? { tunnel: () => options.tunnel!.facts() } : {}), ...(options.diagnostics?.interfaces ? { interfaces: options.diagnostics.interfaces } : {}), ...(options.diagnostics?.platform ? { platform: options.diagnostics.platform } : {}),
    });
    if (override !== undefined) {
      // The readiness gate: the configured (not yet running) bind and the supplied host facts, evaluated as public mode.
      const wanted = currentConfig(options.paths.configFile, { port: 0, ...(options.config.bind ? { bind: options.config.bind } : {}), ...(options.config.exposure ? { exposure: options.config.exposure } : {}) });
      const baseHost = deps.host;
      deps.config = { ...deps.config, bind: wanted.bind, bindAddress: bindAddress({ bind: wanted.bind, exposure: wanted.exposure }), exposure: { ...deps.config.exposure, mode: override.mode } };
      if (override.tunnel !== undefined) {
        // The `network tunnel on` gate: as if the change were already written (loopback bind, the loopback connector as the only trusted hop).
        const hostname = override.tunnel.hostname;
        const bind = wanted.bind === 'container' ? 'container' : 'loopback';
        const exposure = {
          ...deps.config.exposure,
          names: deps.config.exposure.names.includes(hostname) ? deps.config.exposure.names : [...deps.config.exposure.names, hostname],
          proxy: { trusted: [...TUNNEL_TRUSTED_PEERS], publicOrigin: `https://${hostname}` },
          tunnel: { enabled: true, hostname },
        };
        deps.config = { ...deps.config, bind, bindAddress: bindAddress({ bind, exposure: { proxy: exposure.proxy } }), exposure };
        deps.tunnel = options.tunnel?.facts({ enabled: true, hostname }) ?? null;
      }
      deps.host = async () => ({ ...(await baseHost()), ...override.host });
    }
    return collectDiagnostics(deps);
  };
  app.decorate('hubDiagnostics', collectHubDiagnostics);
  registerDiagnosticsRoute(app, { db: options.hub.db, now, requireOwner: authOptions.requireOwner, collect: collectHubDiagnostics });
  registerBackupRoutes(app, {
    db: options.hub.db, requireOwner: authOptions.requireOwner, defaultFolder: options.paths.backupsDir,
    backupConfig: () => currentConfig(options.paths.configFile, { port: 0 }).backup,
    ...(options.backup?.scheduleKeyPresent ? { scheduleKeyPresent: options.backup.scheduleKeyPresent } : {}),
  });
  registerReachabilityRoute(app, {
    db: options.hub.db, now, requireOwner: authOptions.requireOwner, requireDevice, hostGuard,
    exposure: () => {
      const wanted = currentConfig(options.paths.configFile, { port: 0, ...(options.config.bind ? { bind: options.config.bind } : {}), ...(options.config.exposure ? { exposure: options.config.exposure } : {}) }).exposure;
      return { names: wanted.names, publicOrigin: wanted.proxy?.publicOrigin };
    },
  });
  registerDeviceAuthRoutes(app, { db: options.hub.db, now, hubInstanceId: options.hub.hubInstanceId });
  registerDeviceRecoveryRoutes(app, {
    db: options.hub.db, now, hubInstanceId: options.hub.hubInstanceId, requireDevice,
    ...(options.passwordParams ? { passwordParams: options.passwordParams } : {}),
  });
  registerDeviceRoutes(app, {
    db: options.hub.db, now, confirmations, requireOwner: authOptions.requireOwner, requireDevice,
    hostGuard, spkiSha256: activeSpki, isDeviceOnline: realtime.isDeviceOnline,
    ...(proxy && tunnelConfig?.enabled ? { tunnelHostname: tunnelConfig.hostname } : {}),
    ...(proxy ? { canonicalOrigin: proxy.publicOrigin } : options.config.exposure?.canonicalOrigin ? { canonicalOrigin: options.config.exposure.canonicalOrigin } : {}),
  });

  registerSyncRoutes(app, {
    db: options.hub.db, now, confirmations, requireOwner: authOptions.requireOwner, requireDevice,
  });
  registerWebRecordRoutes(app, {
    db: options.hub.db, now, requireCookieOwner: authOptions.requireCookieOwner, saveSphereReady: options.saveSphereNotes !== undefined,
  });
  registerSyncCompaction(app, options.hub.db, now, options.sync, jobs.handle('sync-compaction'), () => options.saveSphereNotes?.services.ctx.db);

  // Collaborative documents (PD-101): the registry owns the Y.Docs, their store and the materializer. A tombstoned record or a cleared
  // environment ends the document (the delete commit already removed the rows; this unloads it and ends its subscribers).
  const collab = createCollabRegistry({
    db: options.hub.db, now, log: app.log, ...options.collab,
    emitRecordsChanged: (event) => app.hubEvents.emit('records-changed', event),
  });
  app.decorate('collab', collab);
  const collabRooms = createCollabRooms({ now, ...options.collabRooms });
  app.decorate('collabRooms', collabRooms);
  registerCollabSocket(app, {
    db: options.hub.db, now, hostGuard, registry: collab, rooms: collabRooms, ...(options.collabSocket ? { timings: options.collabSocket } : {}),
  });
  registerDocSocket(app, { db: options.hub.db, now, hostGuard, presence: itemPresence, store: options.saveSphereDocs?.store, ...(options.saveSphereDocs?.socket ? { timings: options.saveSphereDocs.socket } : {}) });
  // The guest document socket (Milestone 1068, PD-274): its own path and credential; the same store, the guest store and the grant resolver.
  registerGuestDocSocket(app, {
    db: options.hub.db, now, hostGuard, store: options.saveSphereDocs?.store, contentDb: () => options.saveSphereSharing?.db, engine: () => options.saveSphereNotes?.services.structure,
    guests: guests.store, sharingActive: guests.sharingActive, limiter, presence: itemPresence, comments: itemComments, ...(options.saveSphereDocs?.guestSocket ? { timings: options.saveSphereDocs.guestSocket } : {}),
  });
  registerCollabRoomRoutes(app, { db: options.hub.db, now, rooms: collabRooms, hubEvents: app.hubEvents, requireOwner: authOptions.requireOwner, requireDevice });
  registerCollabHistoryRoutes(app, { db: options.hub.db, now, registry: collab, requireOwner: authOptions.requireOwner, requireDevice });
  // History retention (PD-105): snapshots past 30 days are removed once a day.
  jobs.register('collab-history-prune', COLLAB_HISTORY_PRUNE_INTERVAL_MS);
  const stopHistoryPruning = startCollabHistoryPruning(options.hub.db, now, COLLAB_HISTORY_PRUNE_INTERVAL_MS, jobs.handle('collab-history-prune'));
  // Base pruning below the sync floor and tail compaction of stored documents (PD-105): the sync compaction cadence, first run right after it.
  const collabMaintenanceMs = options.sync?.compactionIntervalMs ?? SYNC_COMPACTION_INTERVAL_MS;
  jobs.register('collab-maintenance', collabMaintenanceMs);
  let stopCollabMaintenance = (): void => undefined;
  let stopDocSweeps = (): void => undefined;
  let stopHistoryThinning = (): void => undefined;
  let stopTrashMarking = (): void => undefined;
  let stopImportSweep = (): void => undefined;
  let stopRecognitionSweep = (): void => undefined;
  let stopRecognitionBackfill = (): void => undefined;
  // Note history thinning (PD-165): registered only when SaveSphere storage exists; the first run waits for start-up to settle, then it runs daily.
  if (options.saveSphereHistory) jobs.register('savesphere-history-thin', options.saveSphereHistory.thinIntervalMs ?? HISTORY_THIN_INTERVAL_MS);
  // Trash expiry marking (PD-167): the same rule. The job only marks items purge-eligible; deletion is the owner's previewed, step-up purge.
  if (options.saveSpherePurge) jobs.register('savesphere-trash-mark', options.saveSpherePurge.markIntervalMs ?? TRASH_MARK_INTERVAL_MS);
  // Import staging cleanup (PD-199): the same rule. It removes staging and expires abandoned runs; it deletes no library content.
  if (options.saveSphereImportRuns) jobs.register('savesphere-import-staging-sweep', options.saveSphereImportRuns.sweepIntervalMs ?? IMPORT_SWEEP_INTERVAL_MS);
  // Handwriting recognition sweep (PD-224): the same rule. It queues bounded, deduplicated `ink.recognize` jobs and deletes nothing.
  if (options.saveSphereRecognition) jobs.register('savesphere-recognition-sweep', options.saveSphereRecognition.sweepIntervalMs ?? RECOGNITION_SWEEP_INTERVAL_MS);
  // The one-time OCR backfill (PD-230): the same rule. It queues one deduplicated job and deletes nothing.
  if (options.saveSphereRecognitionBackfill) jobs.register('savesphere-recognition-backfill', options.saveSphereRecognitionBackfill.intervalMs ?? RECOGNITION_BACKFILL_INTERVAL_MS);
  app.addHook('onReady', async () => {
    if (options.saveSphereDocs) {
      stopDocSweeps = startDocSweeps(options.saveSphereDocs.store, {
        ...(options.saveSphereDocs.sweepMs === undefined ? {} : { intervalMs: options.saveSphereDocs.sweepMs }),
        onError: () => app.log.warn('The SaveSphere document sweep failed; it runs again at the next interval.'),
      });
    }
    if (options.saveSphereHistory) {
      stopHistoryThinning = startHistoryThinning(options.saveSphereHistory.service, {
        ...(options.saveSphereHistory.thinIntervalMs === undefined ? {} : { intervalMs: options.saveSphereHistory.thinIntervalMs }),
        ...(options.saveSphereHistory.thinInitialDelayMs === undefined ? {} : { initialDelayMs: options.saveSphereHistory.thinInitialDelayMs }),
        job: jobs.handle('savesphere-history-thin'),
        onError: () => app.log.warn('The SaveSphere history thinning failed; it runs again at the next interval.'),
      });
    }
    if (options.saveSpherePurge) {
      stopTrashMarking = startTrashMarking(options.saveSpherePurge.service, {
        ...(options.saveSpherePurge.markIntervalMs === undefined ? {} : { intervalMs: options.saveSpherePurge.markIntervalMs }),
        ...(options.saveSpherePurge.markInitialDelayMs === undefined ? {} : { initialDelayMs: options.saveSpherePurge.markInitialDelayMs }),
        job: jobs.handle('savesphere-trash-mark'),
        onError: () => app.log.warn('The SaveSphere trash expiry marking failed; it runs again at the next interval.'),
      });
    }
    if (options.saveSphereImportRuns) {
      stopImportSweep = startImportSweep(options.saveSphereImportRuns.service, {
        ...(options.saveSphereImportRuns.sweepIntervalMs === undefined ? {} : { intervalMs: options.saveSphereImportRuns.sweepIntervalMs }),
        ...(options.saveSphereImportRuns.sweepInitialDelayMs === undefined ? {} : { initialDelayMs: options.saveSphereImportRuns.sweepInitialDelayMs }),
        job: jobs.handle('savesphere-import-staging-sweep'),
        onError: () => app.log.warn('The SaveSphere import staging sweep failed; it runs again at the next interval.'),
      });
    }
    if (options.saveSphereRecognition) {
      stopRecognitionSweep = startRecognitionSweep(options.saveSphereRecognition.service, {
        ...(options.saveSphereRecognition.sweepIntervalMs === undefined ? {} : { intervalMs: options.saveSphereRecognition.sweepIntervalMs }),
        ...(options.saveSphereRecognition.sweepInitialDelayMs === undefined ? {} : { initialDelayMs: options.saveSphereRecognition.sweepInitialDelayMs }),
        job: jobs.handle('savesphere-recognition-sweep'),
        onError: () => app.log.warn('The SaveSphere handwriting recognition sweep failed; it runs again at the next interval.'),
      });
    }
    if (options.saveSphereRecognitionBackfill) {
      stopRecognitionBackfill = startRecognitionBackfill(options.saveSphereRecognitionBackfill.service, {
        ...(options.saveSphereRecognitionBackfill.intervalMs === undefined ? {} : { intervalMs: options.saveSphereRecognitionBackfill.intervalMs }),
        ...(options.saveSphereRecognitionBackfill.initialDelayMs === undefined ? {} : { initialDelayMs: options.saveSphereRecognitionBackfill.initialDelayMs }),
        job: jobs.handle('savesphere-recognition-backfill'),
        onError: () => app.log.warn('The SaveSphere recognition backfill tick failed; it runs again at the next interval.'),
      });
    }
    stopCollabMaintenance = startCollabMaintenance({ db: options.hub.db, registry: collab, log: app.log, intervalMs: collabMaintenanceMs, job: jobs.handle('collab-maintenance') });
  });
  const stopObservingCommits = observeCanonicalCommits(options.hub.db, (event) => {
    const kind = event.op === 'delete' ? collabKindForEntity(event.entityType) : null;
    if (kind !== null) collab.evict(`${kind}:${event.entityId}`);
  });
  const onEnvironmentCleared = (): void => collab.evictAll();
  app.hubEvents.on('environment-cleared', onEnvironmentCleared);
  app.addHook('onClose', async () => {
    stopObservingCommits();
    stopHistoryPruning();
    stopCollabMaintenance();
    stopDocSweeps();
    stopHistoryThinning();
    stopTrashMarking();
    stopImportSweep();
    stopRecognitionSweep();
    stopRecognitionBackfill();
    try { options.saveSphereDocs?.store.materializer.flush(); } catch { /* the start-up catch-up finishes what a failed flush left */ }
    app.hubEvents.off('environment-cleared', onEnvironmentCleared);
    collab.dispose();
  });

  const serveStatic = createStaticHandler({ root: options.config.webRoot ?? options.paths.webRoot });
  app.setNotFoundHandler(async (request, reply) => {
    const pathname = request.url.split('?')[0] ?? '/';
    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    if (!isApi && (request.method === 'GET' || request.method === 'HEAD')) return serveStatic(request, reply);
    return reply.code(404).type('application/json').header('Cache-Control', 'no-store').send(envelope('not-found', 'Not found.'));
  });

  return app;
}
