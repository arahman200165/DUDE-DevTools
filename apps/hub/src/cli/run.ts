import { availableParallelism } from 'node:os';
import path from 'node:path';
import type { Server as TlsServer } from 'node:tls';
import type { FastifyInstance } from 'fastify';
import { ensureLayout, resolveDataDir } from '../config/data-dir.js';
import { DEFAULT_OIDC_ISSUER, bindAddress, exposureRefusal, loadOrCreateHubConfig } from '../config/hub-config.js';
import { openHubDb } from '../db/open-hub-db.js';
import { drainAuditOutboxAtStart } from '../savesphere-db/audit-outbox.js';
import { createContextAudit, createHubAi } from '../savesphere/ai/index.js';
import { createAiPipeline, createAiTriggers } from '../savesphere/ai/pipeline/index.js';
import { createEmbeddingsService, createVectorStore } from '../savesphere/ai/vectors/index.js';
import { EMBEDDING_MODEL_META } from '../savesphere/ai/embeddings/embed-constants.js';
import { createEmbedEngine } from '../savesphere/ai/embeddings/embed-engine.js';
import { createEmbedRunner } from '../savesphere/ai/embeddings/embed-runner.js';
import { createHybridSearch } from '../savesphere/ai/hybrid/hybrid-search.js';
import { createModelAssets } from '../savesphere/ai/embeddings/model-assets.js';
import { createTranscriptionEngine } from '../savesphere/ai/transcription/engine.js';
import { createSidecarRunner, locateTranscriber } from '../savesphere/ai/transcription/sidecar-runner.js';
import { createTranscriptionModelAssets } from '../savesphere/ai/transcription/transcribe-model-assets.js';
import { sweepTranscribeStaging } from '../savesphere/ai/transcription/transcribe-processor.js';
import { createTranscriptionTracker } from '../savesphere/ai/transcription/transcription-state.js';
import { createTranscriptionService } from '../savesphere/ai/transcription/transcription-service.js';
import { locateOrtRoot } from '../savesphere/ai/embeddings/ort-session.js';
import { createHubSaveSphere } from '../savesphere/docs/wire.js';
import { createBrokerCloudProvider } from '../savesphere/ai/recognition/broker-cloud-recognition.js';
import { createCloudRecognitionProcessor } from '../savesphere/ai/recognition/cloud-recognition-processor.js';
import { createCloudRecognitionService } from '../savesphere/ai/recognition/cloud-recognition-service.js';
import { createHubOrganize } from '../savesphere/ai/organize/index.js';
import { createHubCopilot } from '../savesphere/copilot/index.js';
import { createHubSummaries } from '../savesphere/summaries/index.js';
import { createResurfaceService } from '../savesphere/resurface/index.js';
import { createNotifyService } from '../savesphere/notify/index.js';
import { createDigestService } from '../savesphere/notify/digest/digest-service.js';
import { createInviteMailer } from '../savesphere/sharing/invite-mail.js';
import { createInkEngineRegistry } from '../savesphere/recognition/engine.js';
import { createOcrEngineRegistry } from '../savesphere/recognition/ocr-engine.js';
import { createOcrRunner } from '../savesphere/recognition/ocr-runner.js';
import { createPdfPageRenderer, locatePdfCanvasRoot } from '../savesphere/recognition/pdf-page-renderer.js';
import { promoteSourceMetaJob } from '../savesphere/structure/promotion-job.js';
import { recomputeFormulasJob } from '../savesphere/structure/recompute-job.js';
import { createInkRecoverer } from '../savesphere/recognition/samsung/ink-recoverer.js';
import { registerTesseractEngines } from '../savesphere/recognition/tesseract-engine.js';
import { registerWindowsInkEngine } from '../savesphere/recognition/windows-ink-engine.js';
import { createDkimVerifier } from '../savesphere/mail/dkim-verifier.js';
import { createMailParser } from '../savesphere/mail/mail-parser.js';
import { createMailSlots } from '../savesphere/mail/mail-slots.js';
import { defaultGoogleMailSecrets } from '../secrets/mail-google-store.js';
import { defaultMicrosoftMailSecrets } from '../secrets/mail-microsoft-store.js';
import { defaultAiProviderKeys } from '../secrets/ai-provider-keys.js';
import { defaultImapMailSecrets } from '../secrets/mail-imap-store.js';
import type { GoogleClientConfig } from '../savesphere/mail/gmail/gmail-connector.js';
import { setSecretExpected } from '../provisioning/index.js';
import { createDocumentExtractor } from '../savesphere/processing/document-extractor.js';
import { createPdfExporter } from '../savesphere/pdf-export/export-runner.js';
import { createReadableExtractor } from '../savesphere/processing/extraction-runner.js';
import { defaultVaultMachineKeyStore } from '../savesphere/vault/machine-key.js';
import { createQueueRuntime } from '../queue/queue-runtime.js';
import { createForwardingFetch } from '../auth/oidc/test-idp-forward.js';
import { presentTestKnobs, readHubTestOverrides } from './test-overrides.js';
import { createHubServer } from '../server/create-server.js';
import { createLogStream, hubLoggerOptions } from '../server/logger.js';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ensureTlsIdentity } from '../tls/index.js';
import { defaultAcmeKeyProtector, defaultCaKeyProtector } from '../tls/ca-key-protector.js';
import { localCaExists, rootSha256, readCaCertPem } from '../tls/ca-public.js';
import { RENEWAL_INTERVAL_MS, createLeafRenewal } from '../tls/renewal.js';
import { runTlsCa } from '../service/tls-ca.js';
import { canonicalSanName, computeSubjectAltNames, configuredDnsNames, missingSubjectAltNames, operatorCertificateNames } from '../tls/names.js';
import { runSecurityBlocks } from '../service/security-blocks.js';
import { runStandby } from '../service/standby.js';
import { runBlobsCleanup } from '../service/blobs.js';
import { runPower } from '../service/power.js';
import { POWER_CHECK_MS, createPowerPolicy } from '../power/power-policy.js';
import type { PowerPolicy } from '../power/power-policy.js';
import { createPowercfgRunner } from '../power/powercfg.js';
import { runSecurityAuditIps } from '../service/security-audit-ips.js';
import { runTlsNames } from '../service/tls-names.js';
import { runTlsImport, runTlsProxyPin } from '../service/tls-external.js';
import { runTlsAcme } from '../service/tls-acme.js';
import { nodeBackupDeps } from '../backup/kdf.js';
import { RESTORE_DRILL_CHECK_MS, createRestoreDrillScheduler, createRestoreDrillService, sweepRestoreDrillScratch } from '../backup/restore-drill.js';
import { BACKUP_SCHEDULER_CHECK_MS, createBackupScheduler } from '../backup/scheduler.js';
import { defaultScheduleKeyProtector } from '../backup/schedule-key.js';
import { defaultMasterKeyStore } from '../backup/master-key.js';
import { ACME_RENEWAL_INTERVAL_MS, createAcmeRenewal } from '../tls/acme/acme-renewal.js';
import { ADDRESS_WATCH_INTERVAL_MS, addressChangeNotice, createAddressWatch } from '../diagnostics/address-watch.js';
import { AdminCallError, callAdmin } from '../admin/admin-client.js';
import { startAdminEndpoint } from '../admin/admin-endpoint.js';
import { buildAdminMethods } from '../admin/methods.js';
import { REALTIME_CLOSE_CODES } from '@dude-devtools/contracts/hub';
import type { SaveSphereUnavailable } from '../queue/queue-runtime.js';
import { ensureSetupToken } from '../auth/setup-token.js';
import { audit } from '../security/audit.js';
import { emitRevoked } from '../auth/hub-events.js';
import { runOwnerReset } from './owner-reset.js';
import { runSetupToken } from './setup-token.js';
import { runTls } from './tls.js';
import { createTlsRotation } from '../tls/rotation.js';
import { createProxyPins } from '../tls/proxy-pins.js';
import { runServiceInstall } from '../service/install.js';
import { runServiceControl, runServiceStatus, runServiceUninstall, runServiceUpdate } from '../service/lifecycle.js';
import { runNetwork } from '../service/network.js';
import { runTunnel } from '../service/tunnel.js';
import { runFirewall } from '../service/firewall.js';
import { createHstsPolicy } from '../security/hsts.js';
import { runDoctor } from '../service/doctor.js';
import { runPurge } from '../service/purge.js';
import { runBackup } from '../service/backup.js';
import { runProvision } from '../service/provision.js';
import { runProvisionSession } from '../service/provision-session.js';
import { createProvisioningService } from '../provisioning/service.js';
import { createTunnelRuntime } from '../tunnel/tunnel-runtime.js';
import type { HubTunnelState } from '@dude-devtools/contracts/hub';
import { createOidcSecretSource } from '../secrets/oidc-source.js';
import { createClientSecretReader } from '../auth/oidc/client-secret.js';
import { createDriveAuthorizations } from '../hub/drive-authorization.js';
import { createOneDriveAuthorizations } from '../hub/onedrive-authorization.js';
import type { OidcStatus } from '../auth/oidc/client.js';
import { runRestore } from '../service/restore.js';
import { HELP_TEXT, UsageError, parseArgs } from './args.js';

export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;
export const EXIT_DATABASE = 3;

export function hubVersion(): string {
  return typeof __DUDE_VERSION__ === 'string' && __DUDE_VERSION__ ? __DUDE_VERSION__ : 'dev';
}

/** Asks the running service over the admin channel; never opens the database. Exit 2 when it is not running. */
async function runStatus(dataDir: string | undefined): Promise<number> {
  try {
    const result = await callAdmin(resolveDataDir({ dataDir }), 'status', {}, 3000);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return EXIT_OK;
  } catch (error) {
    process.stderr.write(`${error instanceof AdminCallError || error instanceof Error ? error.message : 'status failed'}\n`);
    return EXIT_USAGE;
  }
}

/** Runs the CLI. Resolves with an exit code for one-shot commands; `run` resolves only after shutdown. */
export async function runCli(argv: readonly string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n`);
      return EXIT_USAGE;
    }
    throw error;
  }
  if (parsed.command === 'help') {
    process.stdout.write(HELP_TEXT);
    return EXIT_OK;
  }
  if (parsed.command === 'version') {
    process.stdout.write(`${hubVersion()}\n`);
    return EXIT_OK;
  }

  if (parsed.command === 'status') return runStatus(parsed.dataDir);
  if (parsed.command === 'owner-reset') {
    return runOwnerReset({ ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}) });
  }
  if (parsed.command === 'tls-ca') {
    return runTlsCa({ action: parsed.action, ...(parsed.suffixes ? { suffixes: parsed.suffixes } : {}), ...(parsed.out !== undefined ? { out: parsed.out } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'tls-import') {
    return runTlsImport({ cert: parsed.cert, key: parsed.key, ...(parsed.chain !== undefined ? { chain: parsed.chain } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'tls-acme') {
    return runTlsAcme({
      action: parsed.action, ...(parsed.names ? { names: parsed.names } : {}), ...(parsed.email !== undefined ? { email: parsed.email } : {}),
      ...(parsed.agreeTos ? { agreeTos: true } : {}), ...(parsed.staging ? { staging: true } : {}), ...(parsed.directory !== undefined ? { directory: parsed.directory } : {}),
      ...(parsed.httpPort !== undefined ? { httpPort: parsed.httpPort } : {}), ...(parsed.openFirewall ? { openFirewall: true } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}),
    });
  }
  if (parsed.command === 'tls-proxy-pin') {
    return runTlsProxyPin({
      action: parsed.action, ...(parsed.value !== undefined ? { value: parsed.value } : {}), ...(parsed.force ? { force: true } : {}), ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}),
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}),
    });
  }
  if (parsed.command === 'security-audit-ips') {
    return runSecurityAuditIps({ ...(parsed.mode !== undefined ? { mode: parsed.mode } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'blobs-cleanup') {
    return runBlobsCleanup({ ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'standby') {
    return runStandby({
      action: parsed.action, ...(parsed.deviceId !== undefined ? { deviceId: parsed.deviceId } : {}), ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}),
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}),
    });
  }
  if (parsed.command === 'power') {
    return runPower({ action: parsed.action, ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'security-blocks') {
    return runSecurityBlocks({ action: parsed.action, ...(parsed.ip !== undefined ? { ip: parsed.ip } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'tls-names') {
    return runTlsNames({ action: parsed.action, ...(parsed.name !== undefined ? { name: parsed.name } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'tls') {
    return runTls({
      action: parsed.action,
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}),
      ...(parsed.restage ? { restage: true } : {}),
      ...(parsed.force ? { force: true } : {}),
      ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}),
    });
  }
  if (parsed.command === 'service') {
    const base = { ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) };
    switch (parsed.action) {
      case 'install': return runServiceInstall({ ...base, ...(parsed.port !== undefined ? { port: parsed.port } : {}), ...(parsed.lan ? { lan: true } : {}) });
      case 'uninstall': return runServiceUninstall({ ...base, ...(parsed.keepData ? { keepData: true } : {}) });
      case 'update': return runServiceUpdate({ ...base, ...(parsed.source !== undefined ? { source: parsed.source } : {}) });
      case 'status': return runServiceStatus(base);
      default: return runServiceControl(parsed.action, base);
    }
  }
  if (parsed.command === 'network-firewall') {
    return runFirewall({ target: parsed.target, action: parsed.action, ...(parsed.force ? { force: true } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'network') {
    return runNetwork({ action: parsed.action, ...(parsed.trusted !== undefined ? { trusted: parsed.trusted } : {}), ...(parsed.publicOrigin !== undefined ? { publicOrigin: parsed.publicOrigin } : {}), ...(parsed.acceptUnverifiedReachability ? { acceptUnverifiedReachability: true } : {}), ...(parsed.type !== undefined ? { type: parsed.type } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'network-tunnel') {
    return runTunnel({
      action: parsed.action,
      ...(parsed.hostname !== undefined ? { hostname: parsed.hostname } : {}), ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}), ...(parsed.type !== undefined ? { type: parsed.type } : {}),
      ...(parsed.tokenStdin ? { tokenStdin: true } : {}), ...(parsed.acceptUnverifiedReachability ? { acceptUnverifiedReachability: true } : {}), ...(parsed.forgetToken ? { forgetToken: true } : {}),
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}),
    });
  }
  if (parsed.command === 'doctor') {
    return runDoctor({ hubVersion: hubVersion(), ...(parsed.json ? { json: true } : {}), ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}) });
  }
  if (parsed.command === 'purge') {
    return runPurge({
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}),
      ...(parsed.includeBackups ? { includeBackups: true } : {}),
      ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}),
      ...(parsed.type !== undefined ? { type: parsed.type } : {}),
    });
  }
  if (parsed.command === 'backup') {
    return runBackup({
      action: parsed.action,
      ...(parsed.folder !== undefined ? { folder: parsed.folder } : {}), ...(parsed.file !== undefined ? { file: parsed.file } : {}), ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}),
      ...(parsed.forTransfer ? { forTransfer: true } : {}),
      ...(parsed.everyHours !== undefined ? { everyHours: parsed.everyHours } : {}), ...(parsed.keep !== undefined ? { keep: parsed.keep } : {}),
      ...(parsed.destination !== undefined ? { destination: parsed.destination } : {}), ...(parsed.label !== undefined ? { label: parsed.label } : {}),
      ...(parsed.backupId !== undefined ? { backupId: parsed.backupId } : {}),
      ...(parsed.clientId !== undefined ? { clientId: parsed.clientId } : {}), ...(parsed.redirectOrigin !== undefined ? { redirectOrigin: parsed.redirectOrigin } : {}), ...(parsed.reconnect !== undefined ? { reconnect: parsed.reconnect } : {}),
      ...(parsed.kind !== undefined ? { kind: parsed.kind } : {}), ...(parsed.endpoint !== undefined ? { endpoint: parsed.endpoint } : {}), ...(parsed.region !== undefined ? { region: parsed.region } : {}),
      ...(parsed.bucket !== undefined ? { bucket: parsed.bucket } : {}), ...(parsed.prefix !== undefined ? { prefix: parsed.prefix } : {}),
      ...(parsed.forcePathStyle !== undefined ? { forcePathStyle: parsed.forcePathStyle } : {}), ...(parsed.allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(parsed.credentialsStdin ? { credentialsStdin: true } : {}),
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}),
    });
  }
  if (parsed.command === 'provision') {
    if (parsed.sessionPipe !== undefined) {
      return runProvisionSession({
        pipeName: parsed.sessionPipe,
        ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}),
      });
    }
    return runProvision({
      action: parsed.action,
      ...(parsed.json ? { json: true } : {}),
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}),
    });
  }
  if (parsed.command === 'backup-restore') {
    return runRestore({
      ...(parsed.file !== undefined ? { file: parsed.file } : {}), ...(parsed.folder !== undefined ? { folder: parsed.folder } : {}),
      ...(parsed.s3 !== undefined ? { s3: parsed.s3 } : {}), ...(parsed.backupId !== undefined ? { backupId: parsed.backupId } : {}),
      ...(parsed.confirm !== undefined ? { confirm: parsed.confirm } : {}), ...(parsed.replace !== undefined ? { replace: parsed.replace } : {}), ...(parsed.oldHubGone !== undefined ? { oldHubGone: parsed.oldHubGone } : {}),
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}), ...(parsed.installDir !== undefined ? { installDir: parsed.installDir } : {}),
    });
  }
  if (parsed.command === 'setup-token') {
    return runSetupToken({
      ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}),
      ...(parsed.deliverTo !== undefined ? { deliverTo: parsed.deliverTo } : {}),
      ...(parsed.nonce !== undefined ? { nonce: parsed.nonce } : {}),
    });
  }

  let sampleParentClosed = false;
  let closeSampleHub: (() => void) | undefined;
  if (parsed.sampleParentStdin) {
    if (!parsed.dataDir || parsed.bind !== 'loopback' || parsed.port !== 0) {
      process.stderr.write('The sample parent pipe requires an explicit data directory, loopback bind, and ephemeral port.\n');
      return EXIT_USAGE;
    }
    const parentClosed = (): void => {
      if (sampleParentClosed) return;
      sampleParentClosed = true;
      setTimeout(() => process.exit(EXIT_FAILURE), 4_000).unref();
      closeSampleHub?.();
    };
    // In this mode stdin is reserved for the desktop's lifetime pipe.
    process.stdin.once('end', parentClosed).once('error', parentClosed).once('close', parentClosed).resume();
  }

  const root = resolveDataDir({ dataDir: parsed.dataDir });
  const paths = ensureLayout(root);
  const config = loadOrCreateHubConfig(paths.configFile);
  if (parsed.port !== undefined) config.port = parsed.port;
  if (parsed.bind !== undefined) config.bind = parsed.bind;
  if (parsed.webRoot !== undefined) config.webRoot = path.resolve(parsed.webRoot);

  const refusal = exposureRefusal(config);
  if (refusal !== null) {
    process.stderr.write(`${refusal}\n`);
    return EXIT_USAGE;
  }

  const knobs = presentTestKnobs();
  if (config.exposure.mode === 'public' && knobs.length > 0) {
    process.stderr.write(`Refusing to start in public mode with test knobs set (${knobs.join(', ')}). Unset them.
`);
    return EXIT_USAGE;
  }

  const opened = openHubDb({ dbFile: paths.dbFile, preMigrationDir: paths.preMigrationDir });
  if (opened.status !== 'ready') {
    process.stderr.write(
      `${opened.message}\nDatabase: ${opened.path}\nThe Hub did not modify it. ` +
        (opened.status === 'incompatible'
          ? 'Install a DUDE-DevTools Hub version that supports this database.'
          : 'Restore it from a backup or move it aside, then start the Hub again.') +
        '\n',
    );
    return EXIT_DATABASE;
  }
  const hub = opened.hub;
  // 32-SS1: hand over audit events a crash left in savesphere.db's outbox (only when that store exists; never fatal).
  try { drainAuditOutboxAtStart(paths, hub.db, (input) => audit(hub.db, input)); } catch { /* retried by the next drain */ }
  // 32-SS1: the durable queue exists only once SaveSphere storage does (a store that cannot open never blocks start).
  // The Hub runs without SaveSphere when its store will not open; `status` reports it, so an update does not look like a success.
  let saveSphereUnavailable: SaveSphereUnavailable | undefined;
  const queueRuntime = createQueueRuntime({
    paths, hubDb: hub.db, auditWriter: (input) => audit(hub.db, input),
    onUnavailable: (reason) => {
      saveSphereUnavailable = reason;
      process.stderr.write(`SaveSphere is unavailable (${reason}). Run "dude-devtools-hub provision status".\n`);
    },
  });
  // 32-SS1 managed tunnel (Milestone 837): the supervised cloudflared and its connector token. Created always (cheap, nothing runs), started
  // below only when `exposure.tunnel.enabled`; the elevated `network tunnel on` also drives it through the admin pipe.
  let listeningPort = config.port;
  // TEST-ONLY (PD-068): empty in a release bundle. The backup check period goes to the scheduler, the stub connector to the tunnel runtime, the fake
  // identity provider to the OIDC client, and the rest to the server.
  const { backupCheckMs: testBackupCheckMs, oidcIdpUrl: testOidcIdpUrl, cloudflaredStub: testCloudflaredStub, ...testServerOverrides } = readHubTestOverrides();
  // The job registry belongs to the server built below.
  let reportTunnelJob: ((state: HubTunnelState, error: string | null) => void) | undefined;
  const tunnelRuntime = createTunnelRuntime({
    paths, getPort: () => listeningPort,
    // The 32-SS1 platform exit e2e (Milestone 854): the stub connector, hash-checked like the real binary, with its forwarding edge aimed at this Hub.
    ...(testCloudflaredStub !== undefined ? {
      cloudflared: {
        exePath: testCloudflaredStub.path,
        expectedSha256: createHash('sha256').update(readFileSync(testCloudflaredStub.path)).digest('hex'),
        launch: (exe: string, args: string[]) => ({ command: process.execPath, args: [exe, ...args] }),
        expectedImagePath: process.execPath,
        extraEnv: { STUB_FORWARD_LISTEN: String(testCloudflaredStub.edgePort), get STUB_FORWARD_TO() { return String(listeningPort); } },
        supervisor: { readiness: { intervalMs: 100, startTimeoutMs: 20_000, unhealthyAfter: 3 } },
      },
    } : {}),
    readConfig: () => { try { return loadOrCreateHubConfig(paths.configFile).exposure.tunnel; } catch { return undefined; } },
    auditDegraded: (detail) => audit(hub.db, { event: 'tunnel.degraded', outcome: 'failure', actorKind: 'system', detail: { ...detail }, now: Date.now() }),
    onState: (state, error) => reportTunnelJob?.(state, error),
  });
  // 32-SS1 provisioning read model: checks only, never creates anything; the elevated `dude-devtools-hub provision` is the one writer.
  // 32-SS1 Google sign-in (Milestone 842): the client secret lives only in the machine-bound store; the client is built inside the server, and the
  // provisioning component reads its last known reachability through this late-bound getter.
  const oidcSecret = createOidcSecretSource(paths);
  // 32-SS1 Google Drive backup consent (Milestone 856): the one in-memory pending authorization the admin pipe's connect methods and the callback route share.
  const driveAuthorizations = createDriveAuthorizations();
  // 32-SS1 OneDrive backup consent (Milestone 857): the same, for Microsoft's redirect.
  const onedriveAuthorizations = createOneDriveAuthorizations();
  let oidcStatus: (() => OidcStatus) | undefined;
  // 32-SS1 power policy (Milestone 851): built after the server (it needs the job registry); the provisioning `power` component reads its last check through this late-bound getter.
  let powerPolicy: PowerPolicy | undefined;
  const provisioning = createProvisioningService(paths, {
    hubInstanceId: hub.hubInstanceId, queueRunning: queueRuntime !== undefined, tunnel: () => tunnelRuntime.status(),
    oidc: () => oidcStatus?.() ?? { state: 'off', detail: 'Google sign-in is not configured.' },
    power: () => powerPolicy?.lastStatus(),
  });
  ensureSetupToken(hub.db, paths.configDir, Date.now());
  const wantedNames = computeSubjectAltNames(config);
  const hadIdentity = existsSync(path.join(paths.tlsDir, 'cert.pem')) && existsSync(path.join(paths.tlsDir, 'key.pem'));
  // A NEW identity carries every configured name; an existing one is never replaced silently (devices pin it).
  const caProtector = defaultCaKeyProtector();
  const acmeProtector = defaultAcmeKeyProtector();
  const scheduleKeyProtector = defaultScheduleKeyProtector();
  // Backup v2 (Milestone 847): the master key unattended runs use; only the backup admin methods and the scheduler read it.
  const masterKeyStore = defaultMasterKeyStore(paths);
  const hadCa = localCaExists(paths.tlsDir);
  // New Hubs default to the built-in local CA (PD-058); an existing self-signed Hub opts in with "tls ca init".
  const tls = ensureTlsIdentity(paths.tlsDir, { hubInstanceId: hub.hubInstanceId, extraNames: wantedNames, localCa: { protector: caProtector, configuredNames: configuredDnsNames(config) } });
  if (!hadCa && localCaExists(paths.tlsDir)) {
    audit(hub.db, { event: 'tls.ca-created', outcome: 'success', actorKind: 'system', detail: { rootSha256: rootSha256(readCaCertPem(paths.tlsDir)!) }, now: Date.now() });
  }
  // An imported or ACME certificate only has to cover the operator's names (loopback and host-name built-ins are not required of it).
  const activeSource = (hub.db.prepare("SELECT source FROM tls_pins WHERE state = 'active' LIMIT 1").get() as { source: string } | undefined)?.source;
  const operatorNames = operatorCertificateNames(config.exposure);
  const requiredNames = activeSource === 'imported' || activeSource === 'acme' ? wantedNames.filter((name) => operatorNames.includes(canonicalSanName(name))) : wantedNames;
  const staleNames = hadIdentity ? missingSubjectAltNames(tls.certPem, requiredNames) : [];
  if (staleNames.length > 0) {
    process.stdout.write(`${JSON.stringify({ event: 'tls-names-stale', missing: staleNames, hint: 'Run "dude-devtools-hub tls rotate" to stage a certificate that covers them, then "dude-devtools-hub tls activate".' })}\n`);
  }
  // 32-SS3 (Milestones 905 and 906): the mail parser and the DKIM verifier share ONE set of worker slots, so the mail concurrency cap holds for both.
  const mailSlots = createMailSlots();
  // 32-SS3 (Milestone 907): the Gmail connector links accounts through the owner's OWN Google OAuth client (the sign-in client: its id and redirect origin in `hub.json`, its secret in the secret store), re-read per call.
  const googleMailSecrets = defaultGoogleMailSecrets(paths);
  const googleClient = (): GoogleClientConfig => {
    let oidc: ReturnType<typeof loadOrCreateHubConfig>['oidc'];
    try { oidc = loadOrCreateHubConfig(paths.configFile).oidc; } catch { return { state: 'not-configured' }; }
    if (oidc === undefined) return { state: 'not-configured' };
    if (oidc.issuer !== DEFAULT_OIDC_ISSUER) return { state: 'not-google' };
    let secret: string | null = null;
    try { secret = googleMailSecrets.readClientSecret(); } catch { secret = null; }
    return secret === null ? { state: 'secret-missing', redirectOrigin: oidc.redirectOrigin } : { state: 'ready', clientId: oidc.clientId, clientSecret: secret, redirectOrigin: oidc.redirectOrigin };
  };
  // 32-SS3 (Milestone 908): the Microsoft Graph connector links accounts through the owner's OWN Azure app registration per connection (a public client: no secret here, only the rotating refresh
  // tokens in the secret store). Its redirect URI is on the Hub's public origin: the sign-in client's redirect origin when there is one, else the proxy or tunnel origin; re-read per call.
  const microsoftMailSecrets = defaultMicrosoftMailSecrets(paths);
  // 32-SS3 (Milestone 909): the IMAP connector keeps each app password in ONE secret purpose, `savesphere.mail.imap`; the connection records (host, user name, folder, position) are in savesphere.db.
  const imapMailSecrets = defaultImapMailSecrets(paths);
  const graphOrigin = (): string | undefined => {
    try {
      const config = loadOrCreateHubConfig(paths.configFile);
      return config.oidc?.redirectOrigin ?? config.exposure.proxy?.publicOrigin;
    } catch { return undefined; }
  };
  // 32-SS2 (Milestones 866 and 867): the notes-core services and the document store on ONE context over the same savesphere.db as the queue; the
  // routes, the `/api/v1/savesphere/doc` socket and the materializer all use these two instances.
  // 32-SS4 (Milestones 984 and 985): the ink and OCR engine registries. The Windows ink recognizer (`dude-recognizer.exe`, beside the Hub executable) is registered only when the helper file is there. Tesseract (`tesseract.js-core`
  // `simd-lstm` with `tessdata_fast` English, both inside this bundle, run by the worker pool in the 512 MB `ocr.recognize-images` class) is the default OCR engine on every host and the handwriting fallback on rendered strokes.
  const inkEngines = createInkEngineRegistry();
  const ocrEngines = createOcrEngineRegistry();
  registerWindowsInkEngine(inkEngines, { scratchRoot: path.join(paths.workersDir, 'ink-recognizer') });
  if (queueRuntime) registerTesseractEngines({ ocr: ocrEngines, ink: inkEngines }, { runner: createOcrRunner({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'ocr') }) });
  // 32-SS4 (Milestone 986): PDF pages are rendered for OCR in their own worker child (pdf.js; a scanned page from its decoded pixels, any other page on `@napi-rs/canvas`, the native addon that ships as the `pdf-canvas/` side folder
  // beside the executable). Without the folder a scanned page still works and every other page stays "awaiting text recognition" with the reason "page not rendered: needs the rendering component".
  const pdfRenderer = queueRuntime ? createPdfPageRenderer({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'pdf-render'), canvasRoot: locatePdfCanvasRoot() }) : undefined;
  // 32-SS4 (Milestone 987): the Samsung Notes ink recovery: the vector ink of a handwritten page recovered into strokes in its own bounded worker child (no canvas), then read by the ink engines above.
  const inkRecoverer = queueRuntime ? createInkRecoverer({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'samsung-ink') }) : undefined;
  const saveSphere = queueRuntime ? createHubSaveSphere({ db: queueRuntime.db, hubDb: () => hub.db, auditWriter: (input) => audit(hub.db, input), blobs: queueRuntime.blobs, linkFetch: { enqueue: (input) => queueRuntime.enqueue(input), blobs: queueRuntime.blobs }, readableText: { blobs: queueRuntime.blobs, extract: createReadableExtractor({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'readable') }) }, extractText: { blobs: queueRuntime.blobs, enqueue: (input) => queueRuntime.enqueue(input), extract: createDocumentExtractor({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'document') }) }, archive: { blobs: queueRuntime.blobs, stagingDir: path.join(paths.workersDir, 'archive'), enqueue: (input) => queueRuntime.enqueue(input) }, machineKeys: defaultVaultMachineKeyStore(paths), exports: { dir: path.join(paths.storageDir, 'exports'), blobs: queueRuntime.blobs }, imports: { dir: path.join(paths.storageDir, 'imports'), blobs: queueRuntime.blobs }, mail: { blobs: queueRuntime.blobs, parse: createMailParser({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'mail'), slots: mailSlots }), dkim: createDkimVerifier({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'mail'), slots: mailSlots }) }, gmail: { google: googleClient, secrets: googleMailSecrets, markSecretExpected: (expected) => setSecretExpected(queueRuntime.db, 'savesphere.mail.google', expected) }, graph: { origin: graphOrigin, secrets: microsoftMailSecrets, markSecretExpected: (expected) => setSecretExpected(queueRuntime.db, 'savesphere.mail.microsoft', expected) }, imap: { secrets: imapMailSecrets, markSecretExpected: (expected) => setSecretExpected(queueRuntime.db, 'savesphere.mail.imap', expected) }, importRuns: { blobs: queueRuntime.blobs, workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'import'), enqueue: (input) => queueRuntime.enqueue(input) }, recognition: { enqueue: (input) => queueRuntime.enqueue(input), blobs: queueRuntime.blobs, engines: inkEngines, ocrEngines, ...(pdfRenderer === undefined ? {} : { renderer: pdfRenderer }), ...(inkRecoverer === undefined ? {} : { inkRecoverer }) }, pdfExport: { blobs: queueRuntime.blobs, enqueue: (input) => queueRuntime.enqueue(input), export: createPdfExporter({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'pdf-export') }) } }) : undefined;
  // 32-SS5 (Milestone 1025): the AI foundation (settings, ledger, broker, provider registry, keys). Every task is off and the cap is 0; `createHubAi` re-registers the adapters of the saved providers (Milestone 1026: Anthropic over the egress allowlist, a local OpenAI-compatible endpoint over the address-pinned fetch), so with none configured nothing leaves the Hub. The provider keys live in the machine-bound secret store only.
  const saveSphereAi = saveSphere ? createHubAi({ db: saveSphere.notes.ctx.db, secrets: defaultAiProviderKeys(paths), audit: createContextAudit(saveSphere.notes.ctx), now: saveSphere.notes.ctx.now }) : undefined;
  // 32-SS5 (Milestone 1027): the AI pipeline (the six `ai.*` queue kinds, processors and versions, derived artifacts, the lazy backfill and sweep, the status behind the Processing panel) and the ONE triggers service the
  // write and capture sites call. The queue never claims an `ai.*` job before `bindAi`, and the global pause holds them back after it.
  const aiPipeline = saveSphere && saveSphereAi && queueRuntime
    ? createAiPipeline({ ctx: saveSphere.notes.ctx, ai: saveSphereAi, audit: createContextAudit(saveSphere.notes.ctx), enqueue: (input) => queueRuntime.enqueue(input), cancelQueued: (kinds, options) => queueRuntime.cancelQueued(kinds, options), blobs: queueRuntime.blobs })
    : undefined;
  // 32-SS5 (Milestone 1028): the vector component. `data/vectors.db` is its own derived file, opened only by the store and created only when the pinned sqlite-vec library loads AND an embedding model is set (the
  // embedding worker sets it); a Hub without the library never creates one. The store is closed with the queue at shutdown.
  const vectorStore = saveSphere ? createVectorStore({ file: paths.vectorsDbPath, now: saveSphere.notes.ctx.now }) : undefined;
  const embeddings = saveSphere && aiPipeline && vectorStore ? createEmbeddingsService({ ctx: saveSphere.notes.ctx, store: vectorStore, pipeline: aiPipeline, expectedModel: () => EMBEDDING_MODEL_META }) : undefined;
  // What an interrupted vault move left outside the database (Milestone 1088) is removed once the vectors can be reached.
  if (embeddings) saveSphere?.vaultMove?.bindVectors((itemIds) => { embeddings.purgeIneligible(itemIds); });
  void saveSphere?.vaultMove?.finishPending();
  // The local embedding engine (Milestone 1028): the opt-in, hash-pinned model in `data/models/embeddings`, the ONNX runtime from the `ort-native/` side folder (or `node_modules`), embedding in the pool's 384 MB `embed.passages`
  // child. The real `ai.embed` processor is registered only when the model, the runtime and the vector library are all there; until then `ai.embed` stays the fail-closed stub (`engine: missing`).
  const ortRoot = locateOrtRoot();
  const embedAssets = createModelAssets({ dir: paths.embeddingModelsDir });
  const embedEngine = saveSphere && aiPipeline && vectorStore && embeddings && queueRuntime
    ? createEmbedEngine({
      ctx: saveSphere.notes.ctx, pipeline: aiPipeline, store: vectorStore, service: embeddings, assets: embedAssets, runtimePresent: ortRoot !== undefined,
      embedder: createEmbedRunner({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'embed'), modelPaths: () => embedAssets.paths(), ortRoot }),
    })
    : undefined;
  await embedEngine?.refresh().catch(() => false);
  // 32-SS5 (Milestone 1029): hybrid search over the keyword search and the vector index. The query is embedded by its OWN embed runner (its own one-at-a-time queue over the same worker pool), so a search never waits behind a
  // backfill batch; vectors, passages and the backfill state come from the embeddings status (cached by the service). Without the model, the runtime or the library the answer is the keyword search with the reason in the header.
  const queryEmbedder = saveSphere && aiPipeline && vectorStore && embeddings && queueRuntime
    ? createEmbedRunner({ workers: queueRuntime.workers, workDir: path.join(paths.workersDir, 'embed-query'), modelPaths: () => embedAssets.paths(), ortRoot })
    : undefined;
  const embeddingEngineReady = (): boolean => { const processor = aiPipeline?.processors.get('ai.embed'); return processor !== undefined && processor.stub !== true; };
  const hybridSearch = saveSphere && aiPipeline && vectorStore && embeddings && queueRuntime && queryEmbedder
    ? createHybridSearch({
      db: saveSphere.notes.ctx.db, search: saveSphere.notes.search, items: saveSphere.notes.items, store: vectorStore,
      embedder: queryEmbedder,
      engine: () => { const processor = aiPipeline.processors.get('ai.embed'); return processor !== undefined && processor.stub !== true ? 'ready' : 'missing'; },
      status: () => { const s = embeddings.status(); return { vectors: s.vectors, passages: s.passages, backfillRunning: s.backfill?.state === 'running' || s.queuedJobs > 0 }; },
    })
    : undefined;
  // 32-SS5 (Milestone 1030): local transcription. The whisper.cpp sidecar (`dude-transcriber/` beside the executable, the bundle or `build/vendor`) is spawned per 5-minute chunk by the engine (killed as a whole tree on timeout or cancel);
  // the opt-in, hash-pinned models are in `data/models/transcription`; job staging (the copied recording and the committed chunks of a resumable job) is in `storage/transcription-jobs`. The real `ai.transcribe` processor is registered
  // only when the sidecar and the chosen model are there; until then the 1027 stub stays (`engine: missing`). One transcription runs at a time (the queue's per-kind limit and the engine's own guard).
  const transcriptionJobsDir = path.join(paths.storageDir, 'transcription-jobs');
  const transcription = saveSphere && saveSphereAi && aiPipeline && queueRuntime
    ? createTranscriptionService({
      ctx: saveSphere.notes.ctx, pipeline: aiPipeline, blobs: queueRuntime.blobs, jobsDir: transcriptionJobsDir, hostClass: config.bind === 'container' ? 'container' : 'native',
      engine: createTranscriptionEngine({ runner: createSidecarRunner({ executable: () => locateTranscriber() }), hostClass: config.bind === 'container' ? 'container' : 'native', threads: Math.min(8, Math.max(2, Math.floor(availableParallelism() / 2))) }),
      assets: createTranscriptionModelAssets({ dir: paths.transcriptionModelsDir }), tracker: createTranscriptionTracker(saveSphere.notes.ctx.now),
      sidecarPresent: () => locateTranscriber() !== undefined, taskEnabled: () => saveSphereAi.settings.get().tasks.transcription.enabled,
    })
    : undefined;
  if (transcription) { void sweepTranscribeStaging(transcriptionJobsDir, 7 * 24 * 3_600_000).catch(() => 0); await transcription.refresh().catch(() => false); }
  // 32-SS5 (Milestone 1032): confidence-gated organization. The real `ai.organize` processor replaces the stub (registered BEFORE the triggers bind); it only ever produces a stored proposal, and the apply service is the one door to a change.
  const organize = saveSphere && saveSphereAi && aiPipeline
    ? createHubOrganize({ ctx: saveSphere.notes.ctx, notes: saveSphere.notes, ai: saveSphereAi, pipeline: aiPipeline, ...(queueRuntime ? { blobs: queueRuntime.blobs } : {}), ...(vectorStore ? { vectors: vectorStore } : {}) })
    : undefined;
  // 32-SS5 (Milestone 1035): the Copilot. Retrieval is the hybrid search above (a Hub without the vector index answers from the keyword search); the model is reached ONLY through the broker (task `copilot`), and the
  // citation check uses the same local query embedder when the embedding engine is ready. It has no tools and never reads the vault.
  const copilot = saveSphere && saveSphereAi && hybridSearch
    ? createHubCopilot({ ctx: saveSphere.notes.ctx, ai: saveSphereAi, hybrid: hybridSearch, search: saveSphere.notes.search, ...(queryEmbedder ? { embedder: queryEmbedder, embeddingsReady: embeddingEngineReady } : {}) })
    : undefined;
  // 32-SS5 (Milestone 1037): summaries (stored, cited, with a stale marker) and related items. A summary reaches a model ONLY through the broker (task `summaries`); related items are links plus the vector neighbours and never call a model.
  const summaries = saveSphere && saveSphereAi ? createHubSummaries({ ctx: saveSphere.notes.ctx, ai: saveSphereAi, vectors: vectorStore, ...(queryEmbedder ? { embedder: queryEmbedder, embeddingsReady: embeddingEngineReady } : {}) }) : undefined;
  // 32-SS5 (Milestone 1038): resurfacing. The rule engine is deterministic and provider-free; the optional re-rank only reorders it from vectors already stored (task `resurface-rank`, owner opt-in).
  const resurface = saveSphere ? createResurfaceService({ ctx: saveSphere.notes.ctx, items: saveSphere.notes.items, ...(saveSphereAi ? { ai: saveSphereAi } : {}), ...(vectorStore ? { vectors: vectorStore } : {}) }) : undefined;
  // 32-SS5 (Milestone 1039): the notification preferences and the content-free test preview. It sends nothing and reaches no provider.
  const notify = saveSphere ? createNotifyService({ ctx: saveSphere.notes.ctx }) : undefined;
  // 32-SS5 (Milestone 1041): the email digest. It sends ONE fixed-template message (counts and one link, no content) through the owner's own connected Gmail or Microsoft 365 account, to that account's own address, with the send
  // grant of an explicit re-consent. Its link is the Hub's public address (the sign-in client's redirect origin, else the proxy or tunnel origin); without one the digest cannot be turned on. Its tick is the `notify.email-digest` kind.
  const digest = saveSphere && notify && resurface ? createDigestService({ ctx: saveSphere.notes.ctx, resurface, notify, gmail: saveSphere.gmail, graph: saveSphere.graph, imap: saveSphere.imap, hubUrl: graphOrigin }) : undefined;
  if (digest) queueRuntime?.bindDigest(digest);
  // 32-SS6 (Milestone 1079): guest invites by email, from the Gmail or Microsoft 365 account the owner allowed for it. Sent inside the invite request; the link is never stored or queued.
  const inviteMail = saveSphere ? createInviteMailer({ ctx: saveSphere.notes.ctx, gmail: saveSphere.gmail, graph: saveSphere.graph }) : undefined;
  if (saveSphere && aiPipeline && queueRuntime) {
    queueRuntime.bindAi(aiPipeline);
    const aiTriggers = createAiTriggers({ pipeline: aiPipeline, db: saveSphere.notes.ctx.db, now: saveSphere.notes.ctx.now });
    saveSphere.docs.onApplied((event) => { if (event.origin !== 'hub-repair' && event.guestId === null && event.kind === 'note-body') aiTriggers.onContentWritten(event.itemId); });
    saveSphere.capture.onCaptured((itemIds) => { aiTriggers.onCaptured(itemIds); });
    saveSphere.notes.attachments.onOriginalStored((event) => { aiTriggers.onAttachmentStored(event.itemId, event.attachmentId); });
    saveSphere.notes.attachments.onNoteAttachmentStored((event) => { aiTriggers.onAttachmentStored(event.itemId, event.attachmentId); });
  }
  // 32-SS5 (Milestone 1031): cloud recognition through the broker. The cloud slot of the recognition framework (built empty in 32-SS4) gets its one adapter, the AI broker (`vision` and `handwriting` slots, task `cloud-recognition`); the
  // real `ai.recognize-cloud` processor replaces the fail-closed stub; the per-item request only QUEUES jobs. Nothing is sent unless the owner turned the task on, chose a cloud provider with a key, set a spend cap above zero AND a
  // monthly page cap above zero, chose `broker` as the recognition cloud provider, and asked for that item (the vault and "never send to cloud" are checked again at every step).
  const cloudRecognition = saveSphere?.recognitionFramework && saveSphereAi && aiPipeline && queueRuntime
    ? (() => {
      const framework = saveSphere.recognitionFramework;
      framework.cloud.register(createBrokerCloudProvider({ ai: saveSphereAi }));
      aiPipeline.registerAiProcessor(createCloudRecognitionProcessor({ db: saveSphere.notes.ctx.db, blobs: queueRuntime.blobs, slot: framework.cloud, artifacts: framework.artifacts, renderer: pdfRenderer, settings: () => framework.settings() }));
      return createCloudRecognitionService({ ctx: saveSphere.notes.ctx, framework, pipeline: aiPipeline, blobs: queueRuntime.blobs });
    })()
    : undefined;
  // 32-SS4 (Milestone 973): the `ink.recognize` fallback job, run by the engines registered above (the Windows helper when installed, else Tesseract on the rendered strokes).
  if (saveSphere?.recognition) queueRuntime?.bindInkRecognition(saveSphere.recognition);
  // 32-SS4 (Milestone 983): the recognition framework behind `ocr.page`, `ocr.image`, `samsung.recover-ink` and `recognition.backfill`; `ocr.image` reads one image through Tesseract (Milestone 985), the others fail with a typed code until their coverage exists.
  if (saveSphere?.recognitionFramework) queueRuntime?.bindRecognition(saveSphere.recognitionFramework);
  // 32-SS5 (Milestone 1007): the `structure.promote-source-meta` job copies the `source_meta` keys that match a property into properties; creating or renaming a property queues it for its type.
  if (saveSphere && queueRuntime) {
    queueRuntime.bindStructure(saveSphere.notes.structure.itemProperties);
    saveSphere.notes.structure.bindPromotion((typeId) => { queueRuntime.enqueue(promoteSourceMetaJob(typeId)); });
    // 32-SS5 (Milestone 1011, PD-245): the Hub's materialized computed columns. A saved view over a deterministic formula or rollup gets a derived column backfilled by `structure.recompute-formulas`; reconcile at start
    // creates what the saved views need, drops what none uses and rebuilds after a restore (the tables are scrubbed from backups).
    queueRuntime.bindComputed(saveSphere.notes.structure.computed);
    saveSphere.notes.structure.computed.bindQueue(() => { queueRuntime.enqueue(recomputeFormulasJob()); });
    try { saveSphere.notes.structure.computed.reconcile(); } catch { /* the next view save or property change reconciles */ }
  }
  // 32-SS4 (Milestone 980): the `pdf.export-annotated` job ("Export annotated copy"); the PDF work runs in a child process of the same worker pool.
  if (saveSphere?.pdfExport) queueRuntime?.bindPdfExport(saveSphere.pdfExport);
  // 32-SS3 (Milestone 896): the `capture.fetch-metadata` job runs the link-fetch service, which exists only after the queue runtime; the handler reads it through this binding.
  if (saveSphere) queueRuntime?.bindLinkFetch(saveSphere.linkFetch);
  // 32-SS3 (Milestone 907): the `mail.poll` sweep (every five minutes) polls the Gmail connections that are due.
  if (saveSphere?.gmail) queueRuntime?.bindGmail(saveSphere.gmail);
  // 32-SS3 (Milestone 908): the same sweep then polls the Microsoft Graph connections that are due.
  if (saveSphere?.graph) queueRuntime?.bindGraph(saveSphere.graph);
  // 32-SS3 (Milestone 909): and then the IMAP connections that are due.
  if (saveSphere?.imap) queueRuntime?.bindImap(saveSphere.imap);
  if (saveSphere?.importRuns) { queueRuntime?.bindImportRuns(saveSphere.importRuns); saveSphere.importRuns.recover(); }
  // 32-SS3 (Milestone 896 part B): the `capture.readable-text` job; its DOM work runs in a child process of the queue's worker pool.
  if (saveSphere?.readableText) queueRuntime?.bindReadableText(saveSphere.readableText);
  // 32-SS3 (Milestone 917): the `capture.extract-text` job (PDF text layers, HTML, mail, Markdown, text and code); the parsers run in a child process of the same pool.
  if (saveSphere?.extractText) queueRuntime?.bindExtractText(saveSphere.extractText);
  // 32-SS3 (Milestone 897): the `capture.archive-original` job runs the owner's `yt-dlp` under the archive sandbox; leftovers of a crashed run are removed first.
  if (saveSphere?.archive) { queueRuntime?.bindArchive(saveSphere.archive); void saveSphere.archive.recover().catch(() => undefined); }
  const logStream = createLogStream(path.join(paths.logsDir, 'hub.log'), { stdout: true });
  const server: FastifyInstance = createHubServer({
    paths,
    config,
    tls,
    hub: { db: hub.db, hubInstanceId: hub.hubInstanceId },
    hubVersion: hubVersion(),
    backup: { scheduleKeyPresent: () => masterKeyStore.exists() },
    ...(queueRuntime ? { queue: { status: () => queueRuntime.status() } } : {}),
    ...(queueRuntime ? { ingest: { db: queueRuntime.db } } : {}),
    ...(queueRuntime ? { saveSphereSharing: { db: queueRuntime.db } } : {}),
    ...(queueRuntime ? { uploads: { service: queueRuntime.uploads } } : {}),
    ...(saveSphereAi ? { saveSphereAi: { ai: saveSphereAi } } : {}),
    ...(aiPipeline ? { saveSphereAiPipeline: { pipeline: aiPipeline } } : {}),
    ...(hybridSearch ? { saveSphereHybrid: { service: hybridSearch } } : {}),
    ...(transcription ? { saveSphereTranscription: { service: transcription } } : {}),
    ...(cloudRecognition ? { saveSphereCloudRecognition: { service: cloudRecognition } } : {}),
    ...(organize ? { saveSphereOrganize: { service: organize.service } } : {}),
    ...(copilot ? { saveSphereCopilot: { service: copilot.service } } : {}),
    ...(summaries ? { saveSphereSummaries: summaries } : {}),
    ...(resurface ? { saveSphereResurface: { service: resurface } } : {}),
    ...(notify ? { saveSphereNotify: { service: notify } } : {}),
    ...(digest ? { saveSphereNotifyDigest: { service: digest } } : {}),
    ...(inviteMail ? { saveSphereInviteMail: { service: inviteMail } } : {}),
    ...(embeddings ? { saveSphereEmbeddings: { service: embeddings, ...(embedEngine ? { engine: embedEngine } : {}) } } : {}),
    ...(saveSphere ? { saveSphereDecksExport: { dir: path.join(paths.storageDir, 'exports', 'decks') }, saveSphereDocs: { store: saveSphere.docs }, saveSphereHistory: { service: saveSphere.history }, saveSpherePurge: { service: saveSphere.purge }, ...(saveSphere.vault ? { saveSphereVault: { service: saveSphere.vault } } : {}), ...(saveSphere.vaultMove ? { saveSphereVaultMove: { service: saveSphere.vaultMove } } : {}), ...(saveSphere.exports ? { saveSphereExport: { service: saveSphere.exports } } : {}), ...(saveSphere.imports ? { saveSphereImport: { service: saveSphere.imports } } : {}), ...(saveSphere.importRuns ? { saveSphereImportRuns: { service: saveSphere.importRuns } } : {}), ...(saveSphere.recognitionSweep ? { saveSphereRecognition: { service: saveSphere.recognitionSweep } } : {}), ...(saveSphere.recognitionFramework ? { saveSphereRecognitionBackfill: { service: saveSphere.recognitionFramework.coverage } } : {}), ...(saveSphere.recognitionFramework ? { saveSphereRecognitionFramework: { service: saveSphere.recognitionFramework } } : {}), saveSphereCapture: { service: saveSphere.capture }, ...(saveSphere.mailIngest ? { saveSphereMail: { service: saveSphere.mailIngest } } : {}), ...(saveSphere.gmail ? { saveSphereGmail: { service: saveSphere.gmail } } : {}), ...(saveSphere.graph ? { saveSphereGraph: { service: saveSphere.graph } } : {}), ...(saveSphere.imap ? { saveSphereImap: { service: saveSphere.imap } } : {}), saveSphereLinkFetch: { service: saveSphere.linkFetch }, ...(saveSphere.archive ? { saveSphereArchive: { service: saveSphere.archive } } : {}), ...(saveSphere.pdfExport ? { saveSpherePdfExport: { service: saveSphere.pdfExport } } : {}), saveSphereNotes: { services: saveSphere.notes, ...(queueRuntime ? { blobs: queueRuntime.blobs } : {}) } } : {}),
    provisioning: { status: () => provisioning.status() },
    tunnel: { status: () => tunnelRuntime.status(), facts: (candidate) => tunnelRuntime.facts(candidate) },
    driveAuthorizations,
    onedriveAuthorizations,
    oidc: { readClientSecret: createClientSecretReader(oidcSecret), clientSecretPresent: () => oidcSecret.present(), ...(testOidcIdpUrl !== undefined ? { fetch: createForwardingFetch(testOidcIdpUrl) } : {}) },
    logger: hubLoggerOptions(logStream),
    ...testServerOverrides,
  });

  oidcStatus = () => server.oidc.status();
  // A tunnel or a backup schedule makes the machine staying awake matter: a policy that is not in place is then reported, not just a regression of one that was.
  const powerNeeded = (): boolean => {
    try {
      const wanted = loadOrCreateHubConfig(paths.configFile);
      return wanted.exposure.tunnel !== undefined || wanted.backup?.schedule !== undefined;
    } catch { return false; }
  };
  const power = createPowerPolicy({ db: hub.db, now: Date.now, platform: process.platform, runner: createPowercfgRunner(), needed: powerNeeded, job: server.hubJobs.handle('power-policy') });
  powerPolicy = power;
  server.hubJobs.register('power-policy', POWER_CHECK_MS);
  reportTunnelJob = (state, error) => {
    if (state === 'ready') server.hubJobs.report('tunnel', 'success', 'The tunnel is connected.');
    else if (state === 'degraded' || state === 'failed') server.hubJobs.report('tunnel', 'failed', `The tunnel connector is ${state}${error === null ? '' : ` (${error})`}.`);
  };
  try {
    await server.listen({ port: config.port, host: bindAddress(config) });
  } catch (error) {
    process.stderr.write(`The Hub could not listen on ${bindAddress(config)}:${config.port}: ${(error as Error).message}\n`);
    await queueRuntime?.stop();
    vectorStore?.close();
    hub.close();
    logStream.close();
    return EXIT_FAILURE;
  }
  const address = server.server.address();
  const port = typeof address === 'object' && address ? address.port : config.port;
  listeningPort = port;
  const startedAt = Date.now();
  let admin: Awaited<ReturnType<typeof startAdminEndpoint>>;
  try {
    admin = await startAdminEndpoint({
      dataDir: paths.root,
      hubInstanceId: hub.hubInstanceId,
      methods: buildAdminMethods({
        db: hub.db, hubVersion: hubVersion(), hubInstanceId: hub.hubInstanceId, bind: config.bind, getPort: () => port, startedAt, configDir: paths.configDir, configFile: paths.configFile, tlsDir: paths.tlsDir, spkiSha256: tls.spkiSha256,
        onNamesChanged: (names) => server.hostGuard.setNames(names),
        hsts: createHstsPolicy({ db: hub.db, tlsDir: paths.tlsDir, proxy: config.exposure.proxy !== undefined }),
        caProtector, acmeProtector, paths, scheduleKeyProtector, masterKeyStore,
        saveSphereDb: () => queueRuntime?.db,
        ...(saveSphereUnavailable === undefined ? {} : { saveSphereUnavailable }),
        queueRunning: () => queueRuntime !== undefined,
        tunnel: tunnelRuntime,
        power,
        oidc: { putClientSecret: (secret) => oidcSecret.put('oidc.clientSecret', secret) },
        driveAuth: driveAuthorizations,
        onedriveAuth: onedriveAuthorizations,
        onProvisioned: () => provisioning.invalidate(),
        tls: createTlsRotation({
          db: hub.db, tlsDir: paths.tlsDir, hubInstanceId: hub.hubInstanceId, caProtector,
          applySecureContext: (context) => (server.server as unknown as TlsServer).setSecureContext(context),
          announceNext: (spkiSha256) => server.hubEvents.emit('tls-next-pin', { spkiSha256 }),
        }),
        diagnostics: (override) => server.hubDiagnostics(override),
        proxyPins: createProxyPins({ db: hub.db, announceNext: (spkiSha256) => server.hubEvents.emit('tls-next-pin', { spkiSha256, kind: 'proxy' }) }),
        onSessionsRevoked: (sessions) => emitRevoked(server, sessions, 'owner-reset'),
        // 31G transfer: after the Hub retired itself, every realtime and collaboration socket closes with 4004 (the HTTP fence already refuses new work).
        onTransferred: () => {
          server.realtime.closeAll(REALTIME_CLOSE_CODES.transferred, 'hub transferred');
          server.collabSockets.closeAll(REALTIME_CLOSE_CODES.transferred, 'hub transferred');
          server.collabRooms.closeAll();
        },
        // A backup snapshot must include buffered Yjs updates and pending materializations (PD-105); rooms are never part of a backup.
        flushCollab: () => server.collab.flushAll(),
      }),
    });
  } catch (error) {
    process.stderr.write(`The admin endpoint could not start: ${(error as Error).message}\n`);
    await server.close();
    await queueRuntime?.stop();
    vectorStore?.close();
    hub.close();
    logStream.close();
    return EXIT_FAILURE;
  }
  // Renews a CA-issued active leaf (same key, so the pin never changes) within 30 days of expiry; self-signed certificates are never touched.
  const renewal = createLeafRenewal({
    tlsDir: paths.tlsDir, hubInstanceId: hub.hubInstanceId, protector: caProtector,
    applySecureContext: (context) => (server.server as unknown as TlsServer).setSecureContext(context),
    audit: (event, detail) => audit(hub.db, { event, outcome: 'success', actorKind: 'system', detail, now: Date.now() }),
    recordCertificate: (certPem, spki) => void hub.db.prepare("UPDATE tls_pins SET cert_pem = ? WHERE state = 'active' AND spki_sha256 = ?").run(certPem, spki),
    job: server.hubJobs.handle('leaf-renewal'),
  });
  server.hubJobs.register('leaf-renewal', RENEWAL_INTERVAL_MS);
  renewal.start();
  // Re-orders an ACME-issued active certificate (same key) within 30 days of expiry; the http-01 listener binds only during an order.
  const acmeRenewal = createAcmeRenewal({
    db: hub.db, tlsDir: paths.tlsDir, configFile: paths.configFile, protector: acmeProtector,
    applySecureContext: (context) => (server.server as unknown as TlsServer).setSecureContext(context),
    audit: (event, outcome, detail) => audit(hub.db, { event, outcome, actorKind: 'system', detail, now: Date.now() }),
    recordCertificate: (certPem, spki) => void hub.db.prepare("UPDATE tls_pins SET cert_pem = ? WHERE state = 'active' AND spki_sha256 = ?").run(certPem, spki),
    job: server.hubJobs.handle('acme-renewal'),
  });
  server.hubJobs.register('acme-renewal', ACME_RENEWAL_INTERVAL_MS);
  acmeRenewal.start();
  // Unattended backups (31G, backup v2 from Milestone 847): checks every 10 minutes and does nothing unless `backup schedule set`
  // configured an interval in hub.json; each due destination gets a v2 run with the master key from the secret store.
  // Backup overdue notifications (PD-109, Milestone 850): after each scheduler check and each restore drill verdict.
  const checkBackupHealth = (): void => {
    const backup = loadOrCreateHubConfig(paths.configFile).backup;
    server.hubNotifications.checkBackupHealth({ schedule: backup?.schedule, destinations: (backup?.destinations ?? []).map((d) => ({ id: d.id, label: d.label })) });
  };
  const restoreDrillService = createRestoreDrillService({
    db: hub.db, paths, readConfig: () => loadOrCreateHubConfig(paths.configFile), masterKeys: masterKeyStore, deps: nodeBackupDeps(),
    onRecorded: () => checkBackupHealth(),
  });
  const backupScheduler = createBackupScheduler({
    db: hub.db, paths, hubVersion: hubVersion(), hubInstanceId: hub.hubInstanceId,
    readConfig: () => loadOrCreateHubConfig(paths.configFile), masterKeys: masterKeyStore, deps: nodeBackupDeps(),
    saveSphereDb: () => queueRuntime?.db,
    job: server.hubJobs.handle('backup-schedule'),
    onCheck: () => checkBackupHealth(),
    beforeSnapshot: () => server.collab.flushAll(),
    ...(testBackupCheckMs !== undefined ? { checkMs: testBackupCheckMs } : {}),
  });
  server.hubJobs.register('backup-schedule', testBackupCheckMs ?? BACKUP_SCHEDULER_CHECK_MS);
  backupScheduler.start();
  // The monthly restore drill (Milestone 850, PD-150): restores each destination's newest verified backup into a scratch directory and
  // checks it, every check period; a scratch directory a killed drill left is removed first. Never touches the live data.
  try { sweepRestoreDrillScratch(paths); } catch { /* best effort */ }
  const restoreDrill = createRestoreDrillScheduler({
    service: restoreDrillService, job: server.hubJobs.handle('restore-drill'), ...(testBackupCheckMs !== undefined ? { checkMs: testBackupCheckMs } : {}),
  });
  server.hubJobs.register('restore-drill', testBackupCheckMs ?? RESTORE_DRILL_CHECK_MS);
  restoreDrill.start();
  // The machine power policy (Milestone 851, PD-142): checked now and hourly; a regression raises one owner notification per episode. Never changes anything.
  power.start();
  void power.runOnce();
  // Detection only (PD-064): records this machine's addresses and audits a change; DNS is never updated and no DNS credential is stored.
  const addressWatch = createAddressWatch({
    db: hub.db,
    audit: (event, detail) => audit(hub.db, { event, outcome: 'success', actorKind: 'system', detail, now: Date.now() }),
    job: server.hubJobs.handle('address-watch'),
  });
  server.hubJobs.register('address-watch', ADDRESS_WATCH_INTERVAL_MS);
  try {
    const change = addressWatch.runOnce();
    const notice = addressChangeNotice(change);
    if (notice !== null) process.stdout.write(`${notice}
`);
  } catch { /* detection is best effort */ }
  addressWatch.start();
  // Recovers jobs a crash left leased, then runs queued work and the scheduled blob verify and staging sweep.
  try { await queueRuntime?.start(server.hubJobs); } catch { /* the queue is optional; the Hub keeps serving */ }
  // A cheap, read-only provisioning check once SaveSphere storage exists; it logs the overall state and counts, never a detail.
  if (existsSync(paths.saveSphereDbPath)) void provisioning.checkAtStart((event, detail) => void process.stdout.write(`${JSON.stringify({ event, ...detail })}
`));
  // Tunnel mode (Milestone 837): the connector is supervised for the life of the Hub. A refused start (no token, a binary that is not the
  // pinned one, not Windows) is already audited as `tunnel.degraded` by the runtime and never stops the Hub from serving locally.
  process.on('exit', () => tunnelRuntime.killNow());
  if (config.exposure.tunnel?.enabled !== true) {
    // The tunnel is off now, but a Hub killed while it was on may have left its connector running.
    void tunnelRuntime.sweepOrphans().catch(() => false);
  } else {
    tunnelRuntime.start().catch((error: unknown) => {
      process.stdout.write(`${JSON.stringify({ event: 'tunnel-start-refused', code: (error as { code?: unknown }).code ?? 'start-failed' })}\n`);
    });
  }
  audit(hub.db, { event: 'hub.started', outcome: 'success', actorKind: 'system', detail: { version: hubVersion(), port, bind: config.bind }, now: Date.now() });
  process.stdout.write(`${JSON.stringify({ event: 'listening', url: `https://127.0.0.1:${port}`, spkiSha256: tls.spkiSha256 })}\n`);

  return new Promise<number>((resolve) => {
    let stopping = false;
    const shutdown = (): void => {
      if (stopping) return;
      stopping = true;
      void (async () => {
        let code = EXIT_OK;
        try { await tunnelRuntime.stop(); } catch { /* best effort: the next start sweeps an orphan */ }
        tunnelRuntime.dispose();
        renewal.stop();
        acmeRenewal.stop();
        backupScheduler.stop();
        restoreDrill.stop();
        power.stop();
        addressWatch.stop();
        try { await queueRuntime?.stop(); } catch { /* best effort */ }
        vectorStore?.close();
        try { await admin.close(); } catch { /* best effort */ }
        try { await server.close(); } catch { code = EXIT_FAILURE; }
        try { hub.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* best effort */ }
        hub.close();
        logStream.close();
        resolve(code);
      })();
    };
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(signal, shutdown);
    closeSampleHub = shutdown;
    if (sampleParentClosed) shutdown();
  });
}
