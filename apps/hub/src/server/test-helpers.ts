import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { ensureLayout } from '../config/data-dir.js';
import type { HubPaths } from '../config/data-dir.js';
import { defaultHubConfig } from '../config/hub-config.js';
import type { HubConfig } from '../config/hub-config.js';
import { openHubDb } from '../db/open-hub-db.js';
import type { HubDb } from '../db/open-hub-db.js';
import { ensureTlsIdentity } from '../tls/index.js';
import type { TlsIdentity } from '../tls/index.js';
import type { RateLimiterOptions } from '../security/rate-limit.js';
import type { CsrfVerifier } from '../security/request-guard.js';
import type { PasswordParams } from '../auth/password.js';
import { createHubServer } from './create-server.js';
import type { CreateHubServerOptions } from './create-server.js';
import type { RealtimeTimings } from '../realtime/realtime.js';
import type { SyncCompactionOptions } from './sync-compaction.js';

export interface TestHub {
  app: FastifyInstance;
  paths: HubPaths;
  hub: HubDb;
  tls: TlsIdentity;
  port: number;
  close(): Promise<void>;
}

export function tempDir(prefix = 'hub-'): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A fixture web root with an index and one hashed asset. */
export function makeWebRoot(): string {
  const root = tempDir('hub-web-');
  writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>DUDE-DevTools</title>');
  writeFileSync(path.join(root, 'main-ABC12345.js'), 'console.log(1);');
  writeFileSync(path.join(root, 'favicon.ico'), 'ico');
  writeFileSync(path.join(root, 'chunk-CzvplghU.js'), 'console.log(2);');
  writeFileSync(path.join(root, 'manifest.webmanifest'), '{}');
  mkdirSync(path.join(root, 'assets'));
  return root;
}

export interface TestHubOptions {
  now?: () => number;
  csrfVerifier?: CsrfVerifier;
  extraHosts?: readonly string[];
  rateLimit?: RateLimiterOptions;
  configure?: (app: FastifyInstance) => void;
  passwordParams?: PasswordParams;
  /** Turn the Hub's structured logger on (a spec passes `hubLoggerOptions(stream)` to capture exactly what the Hub would write). Off by default. */
  logger?: CreateHubServerOptions['logger'];
  realtime?: Partial<RealtimeTimings>;
  sync?: SyncCompactionOptions;
  /** Collaboration document timings, socket timers and room limits (short ones for specs). */
  collab?: CreateHubServerOptions['collab'];
  collabSocket?: CreateHubServerOptions['collabSocket'];
  collabRooms?: CreateHubServerOptions['collabRooms'];
  backup?: { scheduleKeyPresent?: () => boolean };
  /** Durable queue read model (`GET /api/v1/queue`); absent means the queue is unavailable. */
  queue?: CreateHubServerOptions['queue'];
  /** The open savesphere.db for the token-only ingest scaffold; absent means SaveSphere storage is not set up. */
  ingest?: CreateHubServerOptions['ingest'];
  /** The savesphere.db holding the sharing switch (Milestone 1055); absent means guests are always refused. */
  saveSphereSharing?: CreateHubServerOptions['saveSphereSharing'];
  /** The resumable upload service (Milestone 845); absent means the upload routes answer 409. */
  uploads?: CreateHubServerOptions['uploads'];
  /** The SaveSphere document store (Milestone 866) behind `/api/v1/savesphere/doc`; absent means the socket answers `unavailable`. */
  saveSphereDocs?: CreateHubServerOptions['saveSphereDocs'];
  /** The SaveSphere notes-core services (Milestone 867) behind `/api/v1/savesphere/*`; absent means those routes answer 409. */
  saveSphereNotes?: CreateHubServerOptions['saveSphereNotes'];
  /** The SaveSphere version history service (Milestone 873); absent means the history routes answer 409 and the thinning job is not registered. */
  saveSphereHistory?: CreateHubServerOptions['saveSphereHistory'];
  /** The SaveSphere trash expiry and purge service (Milestone 874); absent means the trash and purge routes answer 409 and the marking job is not registered. */
  saveSpherePurge?: CreateHubServerOptions['saveSpherePurge'];
  /** The SaveSphere vault service (Milestone 883); absent means the vault routes answer 409. */
  saveSphereVault?: CreateHubServerOptions['saveSphereVault'];
  /** The SaveSphere complete export service (Milestone 885); absent means the export routes answer 409. */
  saveSphereExport?: CreateHubServerOptions['saveSphereExport'];
  /** The scratch directory of the deck export (Milestone 1019); absent means `GET /savesphere/decks/export` answers 409. */
  saveSphereDecksExport?: CreateHubServerOptions['saveSphereDecksExport'];
  /** The SaveSphere AI foundation (Milestone 1025); absent means the `/savesphere/ai/*` routes answer 409. */
  saveSphereAi?: CreateHubServerOptions['saveSphereAi'];
  saveSphereAiPipeline?: CreateHubServerOptions['saveSphereAiPipeline'];
  saveSphereEmbeddings?: CreateHubServerOptions['saveSphereEmbeddings'];
  saveSphereTranscription?: CreateHubServerOptions['saveSphereTranscription'];
  saveSphereCloudRecognition?: CreateHubServerOptions['saveSphereCloudRecognition'];
  saveSphereOrganize?: CreateHubServerOptions['saveSphereOrganize'];
  saveSphereCopilot?: CreateHubServerOptions['saveSphereCopilot'];
  saveSphereSummaries?: CreateHubServerOptions['saveSphereSummaries'];
  saveSphereResurface?: CreateHubServerOptions['saveSphereResurface'];
  saveSphereNotify?: CreateHubServerOptions['saveSphereNotify'];
  saveSphereNotifyDigest?: CreateHubServerOptions['saveSphereNotifyDigest'];
  saveSphereInviteMail?: CreateHubServerOptions['saveSphereInviteMail'];
  saveSphereHybrid?: CreateHubServerOptions['saveSphereHybrid'];
  /** The SaveSphere verified import service (Milestone 886); absent means the import routes answer 409. */
  saveSphereImport?: CreateHubServerOptions['saveSphereImport'];
  saveSphereCapture?: CreateHubServerOptions['saveSphereCapture'];
  saveSphereMail?: CreateHubServerOptions['saveSphereMail'];
  saveSphereMailWorker?: CreateHubServerOptions['saveSphereMailWorker'];
  saveSphereLinkFetch?: CreateHubServerOptions['saveSphereLinkFetch'];
  saveSphereArchive?: CreateHubServerOptions['saveSphereArchive'];
  saveSpherePdfExport?: CreateHubServerOptions['saveSpherePdfExport'];
  saveSphereImportRuns?: CreateHubServerOptions['saveSphereImportRuns'];
  saveSphereRecognition?: CreateHubServerOptions['saveSphereRecognition'];
  /** SaveSphere provisioning read model (`GET /api/v1/provisioning`); absent means not provisioned. */
  provisioning?: CreateHubServerOptions['provisioning'];
  /** Managed tunnel read model and diagnostics facts (`GET /api/v1/tunnel`); absent means not configured. */
  tunnel?: CreateHubServerOptions['tunnel'];
  /** Google (OIDC) sign-in wiring (the client secret reader and the fake provider's `fetch`); pair with `config.oidc`. */
  oidc?: CreateHubServerOptions['oidc'];
  /** The in-memory pending Google Drive authorization (Milestone 856) shared with the callback route. */
  driveAuthorizations?: CreateHubServerOptions['driveAuthorizations'];
  /** The in-memory pending OneDrive authorization (Milestone 857) shared with its callback route. */
  onedriveAuthorizations?: CreateHubServerOptions['onedriveAuthorizations'];
  /** Serve an existing data root (for example a restored Hub) instead of a fresh temporary one. */
  dataRoot?: string;
}

export async function startTestHub(config: Partial<HubConfig> = {}, { dataRoot, ...extra }: TestHubOptions = {}): Promise<TestHub> {
  const paths = ensureLayout(dataRoot ?? tempDir('hub-data-'));
  const opened = openHubDb({ dbFile: paths.dbFile, preMigrationDir: paths.preMigrationDir });
  if (opened.status !== 'ready') throw new Error('database not ready');
  const hub = opened.hub;
  const tls = ensureTlsIdentity(paths.tlsDir, { hubInstanceId: hub.hubInstanceId });
  const app = createHubServer({
    paths,
    config: { ...defaultHubConfig(), ...config },
    tls,
    hub: { db: hub.db, hubInstanceId: hub.hubInstanceId },
    hubVersion: 'test',
    ...extra,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  return {
    app,
    paths,
    hub,
    tls,
    port,
    close: async () => {
      await app.close();
      hub.close();
    },
  };
}

export interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  /** The body as sent, for an answer that is not text. */
  bytes?: Buffer;
}

/** HTTPS request that sends `requestPath` verbatim (no URL normalization) and trusts only `ca`. */
/** Trust anchors for a spawned Hub: its leaf plus the local-CA root when the Hub created one (PD-058). */
export function trustedPem(tlsDir: string): string {
  const root = path.join(tlsDir, 'ca', 'ca-cert.pem');
  return `${readFileSync(path.join(tlsDir, 'cert.pem'), 'utf8')}${existsSync(root) ? readFileSync(root, 'utf8') : ''}`;
}

export function request(
  port: number,
  ca: string,
  requestPath: string,
  options: { method?: string; body?: string; headers?: Record<string, string> } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: '127.0.0.1', port, path: requestPath, method: options.method ?? 'GET', ca, headers: options.headers, servername: 'localhost' },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), bytes: Buffer.concat(chunks) }));
        // An answer the server cut off ends with neither: fail instead of waiting.
        res.on('close', () => { if (!res.complete) reject(new Error('response-cut-off')); });
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}
