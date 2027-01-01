import https from 'node:https';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createHubClient } from '@dude-devtools/api-client';
import type { HubClient, HubRequest, HubResponse, HubTransport } from '@dude-devtools/api-client';
import { HUB_API_PREFIX } from '@dude-devtools/contracts/hub';
import { createLocalBlobStore } from '../blobs/local-blob-store.js';
import type { LocalBlobStore } from '../blobs/local-blob-store.js';
import { ensureLayout } from '../config/data-dir.js';
import { drainAuditOutbox } from '../savesphere-db/audit-outbox.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import type { SaveSphereDb } from '../savesphere-db/open.js';
import { createHubSaveSphere } from '../savesphere/docs/wire.js';
import { memoryMachineKeys } from '../savesphere/vault/vault-fixture.js';
import type { HubSaveSphere } from '../savesphere/docs/wire.js';
import { audit } from '../security/audit.js';
import { createDiskGuard } from '../uploads/disk-guard.js';
import type { VolumeProbe } from '../uploads/disk-guard.js';
import { createUploadService } from '../uploads/upload-service.js';
import type { UploadLimits, UploadService, UploadServiceOptions } from '../uploads/upload-service.js';
import type { CreateHubServerOptions } from './create-server.js';
import { inProcessImportWorkers, testRegistry } from '../savesphere/import/import-run-fixture.js';
import { inProcessPdfExporter } from '../savesphere/pdf-export/export-fixture.js';
import { createJobQueue } from '../queue/job-queue.js';
import { startAuthHub } from './auth-test-helpers.js';
import type { ApiResult, AuthHub, Signed } from './auth-test-helpers.js';
import { enrolled } from './device-test-helpers.js';
import { tempDir } from './test-helpers.js';
import type { RawResponse } from './test-helpers.js';

export const MIB = 1024 * 1024;
export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export interface UploadHub extends AuthHub {
  sdb: SaveSphereDb;
  /** The notes-core services and document store over the same `savesphere.db` and blob store, when started with `saveSphere: true` (Milestone 868). */
  ss: HubSaveSphere | undefined;
  /** The durable job queue over the same `savesphere.db` (Milestone 980): a spec claims a queued job, runs the service by hand and completes it. */
  queue: ReturnType<typeof createJobQueue>;
  /** The in-memory vault machine key store behind `ss.vault` (a spec clears it to simulate a restore on another machine). */
  machineKeys: ReturnType<typeof memoryMachineKeys>;
  owner: Signed;
  service: UploadService;
  blobs: LocalBlobStore;
  /** The volume probe the guard reads; replace `current` to simulate a full disk. */
  volume: { current: ReturnType<VolumeProbe> };
  uploadsDir: string;
  /** Rebuilds the upload service over the same store (a Hub restart) and routes the live Hub to it. */
  restartService(extra?: Partial<UploadServiceOptions>): UploadService;
  create(body: Record<string, unknown>, who?: Signed): Promise<ApiResult>;
  status(id: string, who?: Signed): Promise<ApiResult>;
  complete(id: string, who?: Signed): Promise<ApiResult>;
  abort(id: string, who?: Signed): Promise<ApiResult>;
  put(id: string, index: number, bytes: Uint8Array, extra?: PutOptions): Promise<RawResponse>;
  /** A `HubTransport` onto this Hub (cookie plus CSRF, raw bodies supported) and a client over it. */
  transport(who?: Signed): HubTransport;
  client(who?: Signed): HubClient;
  chunkFiles(id: string): string[];
  auditEvents(prefix?: string): string[];
  rows<T = Record<string, unknown>>(sql: string, ...params: Array<string | number>): T[];
}

export interface PutOptions {
  /** The route family under `/api/v1`: `uploads` (default) or `ingest/uploads` (Milestone 895). */
  base?: string;
  who?: Signed | { bearer: string } | null;
  headers?: Record<string, string>;
  /** Do not send `Content-Length` (chunked transfer). */
  chunked?: boolean;
  /** Declare this length but send only `sendBytes` and then (if `destroyAfter`) drop the connection, or keep it open. */
  contentLength?: number;
  sendBytes?: number;
  destroyAfter?: boolean;
  /** Resolve as soon as a response head arrives, even while the request body is still unfinished. */
  noHash?: boolean;
}

export interface StartUploadHubOptions {
  limits?: Partial<UploadLimits>;
  hooks?: UploadServiceOptions['hooks'];
  /** Free and total bytes the guard sees (default: 1 TiB free of 2 TiB, so nothing refuses unless a spec says so). */
  volume?: { freeBytes: number; totalBytes: number } | null;
  minFreeBytes?: number;
  /** Also serve the SaveSphere notes routes (items, attachments, the blob download) over the same database, upload service and blob store. */
  saveSphere?: boolean;
  /** Override the rate buckets (the clock is frozen, so a spec that makes hundreds of calls from one address lifts the per-address flood guard). */
  rateLimit?: NonNullable<Parameters<typeof startAuthHub>[0]>['rateLimit'];
  /** The Hub's structured logger (a spec passes `hubLoggerOptions(stream)` to capture its output); off by default. */
  logger?: NonNullable<Parameters<typeof startAuthHub>[0]>['logger'];
  /** Overrides of the export service seams (a small retention cap, hooks, the key cost); the export is always wired with `saveSphere: true`. */
  exports?: Partial<NonNullable<Parameters<typeof createHubSaveSphere>[0]['exports']>>;
  /** The link-fetch seams (Milestone 896): the queue's `enqueue`, a fake `fetch`, a `resolveAll`. Without `enqueue` a new bookmark stays pending. */
  linkFetch?: Parameters<typeof createHubSaveSphere>[0]['linkFetch'];
  /** The readable-text snapshot job (Milestone 896 part B): present = `ss.readableText` exists (`blobs` defaults to the Hub's own; pass `extract` for a stand-in extractor, `fetch` and `resolveAll` for the seams). */
  readableText?: Partial<NonNullable<Parameters<typeof createHubSaveSphere>[0]['readableText']>>;
  /** Archive original (Milestone 897): present = the archive service is wired (`blobs` and `stagingDir` default to the Hub's own; pass `launch` for a fake `yt-dlp` and `resolveAll`). */
  archive?: Partial<NonNullable<Parameters<typeof createHubSaveSphere>[0]['archive']>>;
  /** "Export annotated copy" (Milestone 980): present = the export service is wired over the Hub's real `jobs` table and the in-process export worker (`hub.queue`; a spec claims and runs the job itself). */
  pdfExport?: Partial<NonNullable<Parameters<typeof createHubSaveSphere>[0]['pdfExport']>>;
  /** The recognition framework (Milestone 983): present = `ss.recognitionFramework` exists over the Hub's real `jobs` table (`hub.queue`; the OCR and ink engines are the empty registries unless `engines` or `ocrEngines` are passed) and its routes are served. */
  recognition?: NonNullable<Parameters<typeof createHubSaveSphere>[0]['recognition']>;
  /** The mail pipeline (Milestone 905): present = `ss.mail` and `ss.mailIngest` exist (`blobs` defaults to the Hub's own; pass `parse` for a parser and `dkim` for a verifier). */
  mail?: Partial<NonNullable<Parameters<typeof createHubSaveSphere>[0]['mail']>>;
  /** The Gmail connector (Milestone 907): present = `ss.gmail` exists and its routes are served (the Google client, the token store and a fake `fetch`; `mail` above supplies the pipeline). */
  gmail?: NonNullable<Parameters<typeof createHubSaveSphere>[0]['gmail']>;
  /** The Microsoft Graph connector (Milestone 908): present = `ss.graph` exists and its routes are served (the origin, the token store and a fake `fetch`; `mail` above supplies the pipeline). */
  graph?: NonNullable<Parameters<typeof createHubSaveSphere>[0]['graph']>;
  /** The IMAP connector (Milestone 909): present = `ss.imap` exists and its routes are served (the password store and the spec seams; `mail` above supplies the pipeline). */
  imap?: NonNullable<Parameters<typeof createHubSaveSphere>[0]['imap']>;
  /** The `save@` mail Worker deploy (Milestone 906): a fake Cloudflare client factory (the default is the real client, which a spec never wants). */
  mailWorker?: CreateHubServerOptions['saveSphereMailWorker'];
  /** Overrides of the import service seams (a cheap key derivation, small ceilings, hooks); the import is always wired with `saveSphere: true`. */
  imports?: Partial<NonNullable<Parameters<typeof createHubSaveSphere>[0]['imports']>>;
  /** The import framework (Milestone 912): present = `ss.importRuns` exists and its routes are served. The parse runs in process with the registry given (default: the synthetic `test-source` importer). */
  importRuns?: Partial<NonNullable<Parameters<typeof createHubSaveSphere>[0]['importRuns']>>;
}

const origin = (port: number): Record<string, string> => ({ origin: `https://localhost:${port}`, host: `localhost:${port}` });

export async function startUploadHub(options: StartUploadHubOptions = {}): Promise<UploadHub> {
  const root = tempDir('hub-uploads-');
  const paths = ensureLayout(root);
  const opened = openSaveSphereDb(paths);
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  const clock = { t: Date.parse('2026-03-01T00:00:00.000Z') };
  const blobs = createLocalBlobStore(paths);
  const queue = createJobQueue({ db: sdb.db });
  const volume = { current: options.volume === undefined ? { freeBytes: 2 ** 40, totalBytes: 2 ** 41 } : options.volume };
  let service!: UploadService;
  let hubDbRef: AuthHub | undefined;
  const build = (extra: Partial<UploadServiceOptions> = {}): UploadService => createUploadService({
    db: sdb.db, paths, blobs, now: () => clock.t,
    guard: createDiskGuard({ probe: () => volume.current, ...(options.minFreeBytes === undefined ? {} : { minFreeBytes: options.minFreeBytes }) }),
    drainAudit: () => { if (hubDbRef !== undefined) drainAuditOutbox(sdb.db, hubDbRef.hub.hub.db, (input) => audit(hubDbRef!.hub.hub.db, input)); },
    ...(options.limits ? { limits: options.limits } : {}), ...(options.hooks ? { hooks: options.hooks } : {}), ...extra,
  });
  // The Hub holds one stable object whose `service` can be swapped, so a restart is observable through the live routes.
  const holder: { service: UploadService } = { service: undefined as never };
  const proxy: UploadService = {
    create: (...a) => holder.service.create(...a), listOpen: (...a) => holder.service.listOpen(...a), status: (...a) => holder.service.status(...a), putChunk: (...a) => holder.service.putChunk(...a),
    complete: (...a) => holder.service.complete(...a), abort: (...a) => holder.service.abort(...a), expire: () => holder.service.expire(),
  };
  const machineKeys = memoryMachineKeys();
  const ss = options.saveSphere === true
    ? createHubSaveSphere({ db: sdb.db, hubDb: () => hubDbRef!.hub.hub.db, auditWriter: (input) => audit(hubDbRef!.hub.hub.db, input), now: () => clock.t, blobs, machineKeys, exports: { dir: path.join(paths.storageDir, 'exports'), blobs, kdf: { m: 8, t: 1, p: 1 }, ...options.exports }, imports: { dir: path.join(paths.storageDir, 'imports'), blobs, ...options.imports }, ...(options.importRuns === undefined ? {} : { importRuns: { blobs, registry: testRegistry(), workers: inProcessImportWorkers(options.importRuns.registry ?? testRegistry()), workDir: path.join(paths.workersDir, 'import'), ...options.importRuns } }), linkFetch: { blobs, ...options.linkFetch }, ...(options.readableText === undefined ? {} : { readableText: { blobs, ...options.readableText } }), ...(options.archive === undefined ? {} : { archive: { blobs, stagingDir: path.join(paths.workersDir, 'archive'), ...options.archive } }), ...(options.mail === undefined ? {} : { mail: { blobs, ...options.mail } }), ...(options.gmail === undefined ? {} : { gmail: options.gmail }), ...(options.graph === undefined ? {} : { graph: options.graph }), ...(options.imap === undefined ? {} : { imap: options.imap }), ...(options.recognition === undefined ? {} : { recognition: { blobs, enqueue: (input) => queue.enqueue(input), ...options.recognition } }), ...(options.pdfExport === undefined ? {} : { pdfExport: { blobs, enqueue: (input) => queue.enqueue(input), export: inProcessPdfExporter(path.join(paths.workersDir, 'pdf-export')), ...options.pdfExport } }) })
    : undefined;
  const h = await startAuthHub({
    dataRoot: root, clock, uploads: { service: proxy }, ingest: { db: sdb.db }, ...(options.mailWorker === undefined ? {} : { saveSphereMailWorker: options.mailWorker }), ...(options.rateLimit === undefined ? {} : { rateLimit: options.rateLimit }), ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(ss === undefined ? {} : { saveSphereNotes: { services: ss.notes, blobs }, saveSphereDocs: { store: ss.docs }, saveSphereHistory: { service: ss.history }, saveSpherePurge: { service: ss.purge }, ...(ss.vault ? { saveSphereVault: { service: ss.vault, idleWatchMs: 0 } } : {}), ...(ss.exports ? { saveSphereExport: { service: ss.exports } } : {}), ...(ss.imports ? { saveSphereImport: { service: ss.imports } } : {}), ...(ss.importRuns ? { saveSphereImportRuns: { service: ss.importRuns } } : {}), saveSphereCapture: { service: ss.capture }, ...(ss.mailIngest ? { saveSphereMail: { service: ss.mailIngest } } : {}), ...(ss.gmail ? { saveSphereGmail: { service: ss.gmail } } : {}), ...(ss.graph ? { saveSphereGraph: { service: ss.graph } } : {}), ...(ss.imap ? { saveSphereImap: { service: ss.imap } } : {}), saveSphereLinkFetch: { service: ss.linkFetch }, ...(ss.archive ? { saveSphereArchive: { service: ss.archive } } : {}), ...(ss.pdfExport ? { saveSpherePdfExport: { service: ss.pdfExport } } : {}), ...(ss.recognitionFramework ? { saveSphereRecognitionFramework: { service: ss.recognitionFramework } } : {}) }),
  } as Parameters<typeof startAuthHub>[0]);
  hubDbRef = h;
  service = build();
  holder.service = service;
  const owner = await h.signIn();

  const call = (method: string, p: string, who: Signed, body?: unknown): Promise<ApiResult> => h.call(method, p, { cookie: who.cookie, csrf: who.csrf, ...(body === undefined ? {} : { body }) });

  const rawPut = (id: string, index: number, bytes: Uint8Array, o: PutOptions = {}): Promise<RawResponse> => new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream', ...o.headers };
    const who = o.who === undefined ? owner : o.who;
    if (who === null) { /* anonymous */ } else if ('bearer' in who) headers.authorization = `Bearer ${who.bearer}`;
    else { Object.assign(headers, origin(h.hub.port)); headers.cookie = `__Host-dude_session=${who.cookie}`; headers['x-dude-csrf'] = who.csrf; }
    if (o.noHash !== true && headers['x-chunk-sha256'] === undefined) headers['x-chunk-sha256'] = sha256Hex(bytes);
    if (o.chunked !== true) headers['content-length'] = String(o.contentLength ?? bytes.byteLength);
    const req = https.request({ host: '127.0.0.1', port: h.hub.port, path: `${HUB_API_PREFIX}/${o.base ?? 'uploads'}/${id}/chunks/${index}`, method: 'PUT', ca: h.hub.tls.certPem, headers, servername: 'localhost' }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts).toString('utf8') }));
      res.on('error', reject);
      // A refusal before the body is read: resolve on the head (and stop sending).
      res.once('close', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts).toString('utf8') }));
    });
    req.on('error', (error) => { if (o.sendBytes === undefined || o.destroyAfter !== true) reject(error); });
    const send = o.sendBytes === undefined ? bytes : bytes.subarray(0, o.sendBytes);
    if (o.destroyAfter === true) {
      req.write(send, () => { setTimeout(() => { req.destroy(); resolve({ status: 0, headers: {}, body: '' }); }, 50); });
    } else if (o.chunked === true) {
      req.write(send);
      req.end();
    } else if (o.sendBytes !== undefined) {
      req.write(send);
    } else {
      req.end(send);
    }
  });

  const transportFor = (who: Signed): HubTransport => ({
    request: (req: HubRequest): Promise<HubResponse> => new Promise((resolve, reject) => {
      const headers: Record<string, string> = { ...origin(h.hub.port), cookie: `__Host-dude_session=${who.cookie}`, ...req.headers };
      if (req.method !== 'GET') headers['x-dude-csrf'] = who.csrf;
      const payload = req.rawBody !== undefined ? Buffer.from(req.rawBody) : req.body === undefined ? undefined : Buffer.from(JSON.stringify(req.body));
      if (payload !== undefined) { if (req.rawBody === undefined) headers['content-type'] = 'application/json'; headers['content-length'] = String(payload.length); }
      const r = https.request({ host: '127.0.0.1', port: h.hub.port, path: req.path, method: req.method, ca: h.hub.tls.certPem, headers, servername: 'localhost' }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => {
          const text = Buffer.concat(parts).toString('utf8');
          resolve({ status: res.statusCode ?? 0, headers: {}, body: text === '' ? undefined : (JSON.parse(text) as unknown) });
        });
      });
      r.on('error', reject);
      r.end(payload);
    }),
  });

  return {
    ...h, sdb, ss, queue, machineKeys, owner, blobs, volume, uploadsDir: paths.uploadsDir,
    get service() { return holder.service; },
    restartService(extra) { holder.service = build(extra); return holder.service; },
    create: (body, who = owner) => call('POST', '/uploads', who, body),
    status: (id, who = owner) => call('GET', `/uploads/${id}`, who),
    complete: (id, who = owner) => call('POST', `/uploads/${id}/complete`, who),
    abort: (id, who = owner) => call('DELETE', `/uploads/${id}`, who),
    put: rawPut,
    transport: (who = owner) => transportFor(who),
    client: (who = owner) => createHubClient(transportFor(who), { clientProtocol: 1, minHubProtocol: 1 }),
    chunkFiles: (id) => (existsSync(path.join(paths.uploadsDir, id)) ? readdirSync(path.join(paths.uploadsDir, id)).sort() : []),
    auditEvents: (prefix = 'upload.') => (h.hub.hub.db.prepare('SELECT event FROM audit_events WHERE event LIKE ? ORDER BY seq').all(`${prefix}%`) as Array<{ event: string }>).map((r) => r.event),
    rows: <T>(sql: string, ...params: Array<string | number>) => sdb.db.prepare(sql).all(...params) as T[],
    close: async () => { await h.close(); ss?.docs.dispose(); sdb.close(); },
  } as UploadHub;
}

export async function deviceBearerFor(h: UploadHub): Promise<string> {
  return (await enrolled(h, h.owner)).token;
}
