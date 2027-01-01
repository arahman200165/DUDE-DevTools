import { canvasDocId } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import type { AuditInput } from '../../security/audit.js';
import { drainAuditOutbox } from '../../savesphere-db/audit-outbox.js';
import { appendFeed } from '../change-feed.js';
import type { SaveSphereContext } from '../context.js';
import { createNotesServices } from '../index.js';
import type { NotesServices } from '../index.js';
import type { LinksService } from '../links-service.js';
import { createHistoryService } from '../history-service.js';
import path from 'node:path';
import { createPurgeService } from '../purge-service.js';
import { createVaultService } from '../vault/vault-service.js';
import { createVaultMoveService } from '../vault/move-service.js';
import type { VaultMoveService } from '../vault/move-service.js';
import type { VaultService } from '../vault/vault-service.js';
import type { VaultMachineKeyStore } from '../vault/machine-key.js';
import type { PurgeService } from '../purge-service.js';
import { createExportService } from '../export/export-service.js';
import type { ExportService, ExportServiceDeps } from '../export/export-service.js';
import { createCaptureService } from '../capture/capture-service.js';
import type { DkimVerifier } from '../mail/mail-auth.js';
import { createMailCaptureService } from '../mail/mail-capture-service.js';
import { createMailIngestService } from '../mail/mail-ingest-service.js';
import { createGmailConnector } from '../mail/gmail/gmail-connector.js';
import type { GmailConnector, GmailConnectorDeps } from '../mail/gmail/gmail-connector.js';
import { createGraphConnector } from '../mail/graph/graph-connector.js';
import type { GraphConnector, GraphConnectorDeps } from '../mail/graph/graph-connector.js';
import { createImapConnector } from '../mail/imap/imap-connector.js';
import type { ImapConnector, ImapConnectorDeps } from '../mail/imap/imap-connector.js';
import type { MailIngestService } from '../mail/mail-ingest-service.js';
import type { MailCaptureService, MailCaptureServiceDeps } from '../mail/mail-capture-service.js';
import { createLinkFetchService } from '../capture/link-fetch-service.js';
import type { LinkFetchDeps, LinkFetchService } from '../capture/link-fetch-service.js';
import { createArchiveService } from '../archive/archive-service.js';
import type { ArchiveDeps, ArchiveService } from '../archive/archive-service.js';
import { createReadableTextService } from '../processing/readable-text-service.js';
import type { ReadableTextDeps, ReadableTextService } from '../processing/readable-text-service.js';
import { createExtractTextService, extractTextJob } from '../processing/extract-text-service.js';
import type { ExtractRecognitionHooks } from '../processing/extract-text-service.js';
import { createPdfExportService } from '../pdf-export/export-service.js';
import type { PdfExportDeps, PdfExportService } from '../pdf-export/export-service.js';
import type { ExtractTextDeps, ExtractTextService } from '../processing/extract-text-service.js';
import type { EnqueueInput } from '../../queue/job-queue.js';
import type { CaptureService } from '../capture/capture-service.js';
import { createImportService } from '../import/import-service.js';
import type { ImportService, ImportServiceDeps } from '../import/import-service.js';
import { createImportRunService } from '../import/import-run-service.js';
import type { ImportRunService, ImportRunServiceDeps } from '../import/import-run-service.js';
import type { ShortLinkDeps } from '../import/import-short-links.js';
import { defaultImporterRegistry } from '../import/importers.js';
import { createAnkiImportEngine } from '../srs/anki/anki-import.js';
import { cardsServiceOf } from '../srs/index.js';
import type { BlobStore } from '../../blobs/blob-store.js';
import { createInkRecognitionService } from '../recognition/ink-recognition-service.js';
import type { InkRecognitionService, InkRecognitionServiceDeps, RecognitionSweepResult } from '../recognition/ink-recognition-service.js';
import type { PdfPageRenderer } from '../recognition/pdf-page-renderer.js';
import type { InkPageRecoverer } from '../recognition/samsung/ink-recoverer.js';
import { createInkEngineRegistry } from '../recognition/engine.js';
import { createOcrEngineRegistry } from '../recognition/ocr-engine.js';
import type { OcrEngineRegistry } from '../recognition/ocr-engine.js';
import { createRecognitionFramework } from '../recognition/recognition-framework.js';
import type { RecognitionFramework, RecognitionFrameworkDeps } from '../recognition/recognition-framework.js';
import type { HistoryService } from '../history-service.js';
import { markOwnerEdited } from '../item-pins.js';
import { createDocStore } from './doc-store.js';
import type { DocStore, DocStoreOptions } from './doc-store.js';
import type { DocHost } from './materializer.js';

/**
 * The doc store's host dependencies bound to the notes-core services (32-SS2, Milestones 866 and 867). `docs/` itself never imports a service:
 * the store and the materializer only know `DocHost`, so they are specced with fakes and the bindings live here.
 */
export function createDocHost(ctx: SaveSphereContext, links: Pick<LinksService, 'replaceDerivedLinks'>): DocHost {
  return {
    replaceDerivedLinks: (itemId, derived, at) => { links.replaceDerivedLinks(itemId, derived, at); },
    appendDocFeed: (entry) => {
      appendFeed(ctx.db, { kind: 'doc', id: entry.docId ?? entry.itemId, op: 'upsert', revision: entry.seq, at: entry.at, deviceId: entry.deviceId });
    },
  };
}

export interface DocServicesOptions extends Omit<DocStoreOptions, 'db' | 'host' | 'now'> {
  ctx: SaveSphereContext;
  links: Pick<LinksService, 'replaceDerivedLinks'>;
}

/** The document store over the shared context (one database, one clock) and the links service. */
export function createDocServices(options: DocServicesOptions): DocStore {
  const { ctx, links, ...rest } = options;
  return createDocStore({ ...rest, db: ctx.db, now: ctx.now, host: createDocHost(ctx, links), newId: rest.newId ?? ctx.newId });
}

export interface HubSaveSphereOptions extends Omit<DocServicesOptions, 'ctx' | 'links' | 'audit'> {
  /** The open `savesphere.db`. */
  db: Db;
  /** The Hub's `dude-devtools.db` (a getter, so a spec can build the services before the Hub starts): the notes services' audit outbox drains into it after each commit. */
  hubDb: () => Db;
  /** Writes an audit row into `dude-devtools.db` (document audit events are written directly: they describe no savesphere.db change that must commit with them). */
  auditWriter: (input: AuditInput) => void;
  now?: () => number;
  /** The blob store the purge deletes released files from (Milestone 874); without it a purge leaves the blobs to the ordinary garbage collector. */
  blobs?: Pick<BlobStore, 'delete'>;
  /**
   * Bookmark link fetching (Milestone 896, PD-190): `enqueue` is the durable queue's (a new bookmark's fetch job is queued through it) and `blobs` stores the icon and preview image;
   * `fetch` and `resolveAll` are spec seams (production uses the SSRF-safe fetcher and the system resolver). Without `enqueue` a new bookmark stays `pending` until a sweep queues it.
   */
  linkFetch?: Pick<LinkFetchDeps, 'enqueue' | 'blobs' | 'fetch' | 'resolveAll'>;
  /**
   * The readable-text snapshot of a bookmark's page (Milestone 896 part B, PD-190): `blobs` stores the Markdown, `extract` is the child-process extractor (`createReadableExtractor`); `fetch` and
   * `resolveAll` are spec seams. Without `blobs` there is no snapshot service (`readableText` is undefined) and the job reports that snapshots are not set up.
   */
  readableText?: Pick<ReadableTextDeps, 'blobs' | 'extract' | 'fetch' | 'resolveAll'>;
  /**
   * The text-extraction processors (Milestone 917, PD-198): `blobs` reads the original and stores the text, `extract` is the child-process extractor (`createDocumentExtractor`), `enqueue` is the durable queue's.
   * Every `original` stored on a file item queues one `capture.extract-text` job through the attachments service's hook; a failed enqueue never fails the storing. Without `blobs` there is no service
   * (`extractText` is undefined) and nothing is queued.
   */
  extractText?: Pick<ExtractTextDeps, 'blobs' | 'extract'> & { enqueue?: (input: EnqueueInput) => unknown };
  /**
   * "Archive original" (Milestone 897, PD-191): `blobs` stores the result, `stagingDir` is where each run gets its own directory (`storage/workers/archive`), `enqueue` is the durable queue's. The
   * rest are spec seams (a fake `yt-dlp` launcher, a resolver, the platform of the tree kill). Without it there is no archive service and its routes answer 409 `unavailable`.
   */
  archive?: Pick<ArchiveDeps, 'blobs' | 'stagingDir' | 'enqueue' | 'launch' | 'resolveAll' | 'platform' | 'killTree' | 'pollMs'>;
  /**
   * The vault's machine key store (Milestone 883, PD-175): `run` supplies the DPAPI / 0600 secret-store one (`defaultVaultMachineKeyStore`). Without it there is no
   * vault service and the vault routes answer 409 `unavailable`; the one place a machine key store is bound to the service.
   */
  machineKeys?: VaultMachineKeyStore;
  /** Idle time before an unlocked vault locks itself (default five minutes; specs shorten it). */
  vaultIdleMs?: number;
  /**
   * The complete export (Milestone 885): `dir` is `storage/exports` and `blobs` the store the originals are streamed from. Without it there is no export service and the export routes
   * answer 409 `unavailable`. The other fields are spec seams (a cheap key derivation, a small retention cap).
   */
  exports?: { dir: string; blobs: Pick<BlobStore, 'open'> } & Partial<Pick<ExportServiceDeps, 'deriveKey' | 'kdf' | 'maxRetained' | 'retentionMs' | 'hooks'>>;
  /**
   * The verified import (Milestone 886): `dir` is `storage/imports` (its private work area) and `blobs` the store the package is read from and the originals are written to. Without it
   * there is no import service and the import routes answer 409 `unavailable`. The other fields are spec seams (a cheap key derivation, small ceilings, hooks).
   */
  imports?: { dir: string; blobs: Pick<BlobStore, 'open' | 'put'> } & Partial<Pick<ImportServiceDeps, 'deriveKey' | 'limits' | 'maxRetained' | 'hooks'>>;
  /**
   * The mail pipeline (Milestone 905, PD-192): `blobs` stores each message's raw `.eml` and attachments and `parse` is the worker-pool parser (`createMailParser`; it is what `captureRaw` calls).
   * Without `blobs` there is no mail service (`mail` is undefined). `dkim` is the Hub's own DKIM verifier (Milestone 906; the default verifies nothing, so only the Email Worker's verdict
   * authenticates a sender). `POST /api/v1/ingest/mail` calls the ingest service built on it (`mailIngest`).
   */
  mail?: Pick<MailCaptureServiceDeps, 'blobs' | 'parse' | 'hooks'> & { dkim?: DkimVerifier };
  /**
   * The Gmail connector (Milestone 907, PD-192): the owner's Google client, the refresh-token store and, for specs, a fake `fetch` and caps. It feeds the mail service above, so a Hub without `mail` has a
   * connector whose polls report `internal`. Without this option there is no connector (`gmail` is undefined) and its routes answer 409 `unavailable`.
   */
  gmail?: Omit<GmailConnectorDeps, 'mail'>;
  /**
   * The Microsoft Graph connector (Milestone 908, PD-192): the Hub's public origin, the refresh-token store and, for specs, a fake `fetch` and caps. It feeds the mail pipeline above (and, for the Teams
   * self-chat, the capture service). Without this option there is no connector (`graph` is undefined) and its routes answer 409 `unavailable`.
   */
  graph?: Omit<GraphConnectorDeps, 'mail' | 'capture'>;
  /**
   * The IMAP connector (Milestone 909, PD-192): the app-password store and, for specs, seams for the timeouts, the resolver and a trusted CA. It feeds the mail pipeline above. Without this option there is
   * no connector (`imap` is undefined) and its routes answer 409 `unavailable`.
   */
  imap?: Omit<ImapConnectorDeps, 'mail'>;
  /**
   * The import framework (Milestone 912, PD-197): `blobs` stores staged attachments and the too-large notes' text, `workers` is the pool the memory-limited parse runs in, `workDir` is `storage/workers/import` and
   * `enqueue` the durable queue's. `registry` defaults to the production importers (`importers.ts`); the rest are spec seams. Without it there is no import run service and its routes answer 409 `unavailable`.
   */
  importRuns?: Pick<ImportRunServiceDeps, 'blobs' | 'workers' | 'workDir'> & Partial<Pick<ImportRunServiceDeps, 'registry' | 'enqueue' | 'limits' | 'parseTimeoutMs' | 'parseMemoryMb' | 'batchMax' | 'batchBytes' | 'workerKind' | 'hooks' | 'makeBlockId'>> & {
      /** Spec seams of the TikTok short-link resolution (Milestone 916): a fake fetcher, a clock and sleep, the throttle and the caps. The capture service, the link-fetch switch and the queue are wired here. */
      shortLinks?: Partial<ShortLinkDeps>;
    };
  /**
   * Handwriting recognition on the Hub (Milestone 973, PD-224): `enqueue` is the durable queue's (the sweep queues `ink.recognize` jobs through it), `engines` the engine registry (none is registered until Milestones 984 and 985)
   * and `engineTimeoutMs` a spec seam. Without it there is no recognition service (`recognition` is undefined), the job reports that recognition is not set up and the sweep job does not exist.
   */
  recognition?: Partial<Pick<InkRecognitionServiceDeps, 'enqueue' | 'engines' | 'engineTimeoutMs'>> & {
    /** The OCR engine registry of the recognition framework (Milestone 983); a fresh empty one when absent (Milestone 985 registers Tesseract into it). */
    ocrEngines?: OcrEngineRegistry;
    /** Where a recognition result's text blob is stored (Milestone 983); without it a result cannot be recorded (the writer refuses) but everything else works. */
    blobs?: Pick<BlobStore, 'put' | 'open'>;
    /** The PDF page renderer (Milestone 986); without it every page that is not a scan is recorded as "needs the rendering component". */
    renderer?: PdfPageRenderer;
    /** The Samsung ink recoverer (Milestone 987); without it a Samsung PDF's pages take the ordinary `ocr.page` path. */
    inkRecoverer?: InkPageRecoverer;
    /** Specs: the Samsung job's run budget and engine timeout. */
    samsung?: RecognitionFrameworkDeps['samsung'];
    /** Specs: the coverage's pacing and limits. */
    coverage?: RecognitionFrameworkDeps['coverage'];
  };
  /**
   * "Export annotated copy" (Milestone 980, PD-227): `blobs` reads the original and stores the copy, `export` is the child-process exporter (`createPdfExporter`) and `enqueue` the durable queue's. Without it there is no
   * export service (`pdfExport` is undefined) and the export routes answer 409 `unavailable`.
   */
  pdfExport?: Pick<PdfExportDeps, 'blobs'> & Partial<Pick<PdfExportDeps, 'enqueue' | 'export'>>;
}

export interface HubSaveSphere {
  notes: NotesServices;
  docs: DocStore;
  /** Version history, restore, the tier setting and the daily thinning (Milestone 873), built on the same context, items service and document store. */
  history: HistoryService;
  /** Trash expiry marking and the previewed permanent purge (Milestone 874, PD-167). */
  purge: PurgeService;
  /** Absent without a vault (Milestone 1088). */
  vaultMove: VaultMoveService | undefined;
  /** The one capture entry of every channel (Milestone 894, PD-184); the capture routes of Milestone 895 call it. */
  capture: CaptureService;
  /** Bookmark link metadata (Milestone 896): the fetch job's logic, the owner's refetch and the link-fetch setting. */
  linkFetch: LinkFetchService;
  /** The `capture.readable-text` job's logic (Milestone 896 part B); absent unless `readableText` was supplied. */
  readableText: ReadableTextService | undefined;
  /** The `capture.extract-text` job's logic (Milestone 917); absent unless `extractText` was supplied. */
  extractText: ExtractTextService | undefined;
  /** The `capture.archive-original` job's logic, the owner's request and the archive settings (Milestone 897); absent unless `archive` was supplied. */
  archive: ArchiveService | undefined;
  /** The personal vault (Milestone 882 service, 883 routes); absent unless a machine key store was supplied. Never in the feed, the replicas or the full-text index. */
  vault: VaultService | undefined;
  /** The complete export (Milestone 885, PD-178, PD-179); absent unless `exports` was supplied. */
  exports: ExportService | undefined;
  /** The verified import of an export package (Milestone 886, PD-178, PD-179); absent unless `imports` was supplied. */
  imports: ImportService | undefined;
  /** The one entry of every mail channel (Milestone 905, PD-192): threads as notes, the raw message and its attachments, the Message-ID as the dedupe key; absent unless `mail` was supplied. */
  mail: MailCaptureService | undefined;
  /** The mail ingest decision (Milestone 905 part B, PD-192): sender authentication and allowlist in front of `mail`, the allowlist and the counters; present whenever `mail` is. */
  mailIngest: MailIngestService | undefined;
  /** The Gmail connector (Milestone 907, PD-192): consent, connections and the poll; absent unless `gmail` was supplied. */
  gmail: GmailConnector | undefined;
  /** The Microsoft Graph connector (Milestone 908, PD-192): consent, connections, the poll and the Teams self-chat; absent unless `graph` was supplied. */
  graph: GraphConnector | undefined;
  /** The IMAP connector (Milestone 909, PD-192): connections, the folder poll; absent unless `imap` was supplied. */
  imap: ImapConnector | undefined;
  /** The import framework's run service (Milestone 912, PD-197): staging, preview, batched commit, report. Absent unless `importRuns` was supplied. */
  importRuns: ImportRunService | undefined;
  /** The `ink.recognize` job's logic and the recognition sweep (Milestone 973, PD-224); absent unless `recognition` was supplied. */
  recognition: InkRecognitionService | undefined;
  /** The recognition framework (Milestone 983, PD-229): engines, settings, the cloud slot, provenance, the queue entries for `ocr.*` and the owner's re-run; present whenever `recognition` is. */
  recognitionFramework: RecognitionFramework | undefined;
  /** The one run of the `savesphere-recognition-sweep` timer: the handwriting sweep plus the OCR coverage's sweep (Milestone 986); present whenever `recognition` is. */
  recognitionSweep: { sweep(): Promise<RecognitionSweepResult> } | undefined;
  /** The annotated-copy export's request, status and job logic (Milestone 980, PD-227); absent unless `pdfExport` was supplied. */
  pdfExport: PdfExportService | undefined;
}

/**
 * What `run` hands to the server: ONE `NotesServices` over the open `savesphere.db` (so the routes, the document store and the materializer share
 * one clock, one id source and one audit drain) and the document store built on its context and links service. The store is bound back into the
 * items service (a new note gets its body, a conflict copy a copy of it), and a body edit that reaches the store moves the item's `updated_at`
 * (`touchContent`: a live item gets no revision bump and no feed row of its own, because the materializer's `doc` feed row already tells replicas
 * the body moved and a keystroke save must not make every metadata edit stale; an item in the trash applies the edit-to-deleted rule).
 */
export function createHubSaveSphere(options: HubSaveSphereOptions): HubSaveSphere {
  const { db, hubDb, auditWriter, now, blobs, linkFetch: linkFetchOptions, readableText: readableTextOptions, extractText: extractTextOptions, archive: archiveOptions, machineKeys, vaultIdleMs, exports: exportOptions, imports: importOptions, mail: mailOptions, gmail: gmailOptions, graph: graphOptions, imap: imapOptions, importRuns: importRunOptions, recognition: recognitionOptions, pdfExport: pdfExportOptions, ...rest } = options;
  const drainAudit = (): void => {
    try { drainAuditOutbox(db, hubDb(), auditWriter); } catch { /* the rows stay pending; the next drain and the start-up drain hand them over */ }
  };
  const notes = createNotesServices({ db, drainAudit, ...(now ? { now } : {}), ...(rest.newId ? { newId: rest.newId } : {}) });
  const docs = createDocServices({
    ...rest, ctx: notes.ctx, links: notes.links,
    audit: (event) => auditWriter({
      event: event.event,
      outcome: event.outcome,
      actorKind: event.guestId !== undefined ? 'guest' : event.deviceId === null ? 'owner' : 'device',
      ...(event.guestId !== undefined ? { actorId: event.guestId } : event.deviceId === null ? {} : { actorId: event.deviceId }),
      detail: event.detail,
      now: event.at,
    }),
  });
  notes.bindDocs({
    ensureDoc: (itemId) => docs.ensureDoc(itemId),
    ensureCanvasDoc: (itemId) => docs.ensureDoc({ itemId, docId: canvasDocId(itemId) }),
    copyDoc: (from, to, kind) => { docs.copyDoc(from, to, kind); },
  });
  docs.onApplied((event) => {
    if (event.origin === 'hub-repair') return;
    // The owner typing into the document is an owner edit (Milestone 1032, PD-257): an automatic AI apply never touches it. A capture and a restore write with another origin.
    // A guest's write (Milestone 1068) is neither an owner edit nor attributed to one.
    if (event.origin === 'client' && event.guestId === null) markOwnerEdited(notes.ctx, event.itemId);
    notes.items.touchContent(event.itemId, event.guestId !== null ? { kind: 'system' } : event.deviceId === null ? { kind: 'owner' } : { kind: 'device', id: event.deviceId });
  });
  const history = createHistoryService(notes.ctx, { items: notes.items, docs });
  const purge = createPurgeService(notes.ctx, { items: notes.items, attachments: notes.attachments, docs, ...(blobs ? { blobs } : {}) });
  // The capture service queues a new bookmark's fetch; the link-fetch service needs the capture service (a resolved short link folds into an existing bookmark): bound after both exist.
  let linkFetch: LinkFetchService | undefined;
  const capture = createCaptureService(notes.ctx, { items: notes.items, attachments: notes.attachments, docs, onBookmarkCreated: (itemId) => linkFetch?.onBookmarkCreated(itemId) });
  linkFetch = createLinkFetchService(notes.ctx, { items: notes.items, capture, ...linkFetchOptions });
  const readableText = readableTextOptions === undefined ? undefined : createReadableTextService(notes.ctx, { ...readableTextOptions, settings: () => linkFetch.getSettings() });
  // The recognition framework is built after this service (it needs the engines); the extraction job asks for it when it runs.
  let recognitionHooks: ExtractRecognitionHooks | undefined;
  const extractText = extractTextOptions === undefined ? undefined : createExtractTextService(notes.ctx, { blobs: extractTextOptions.blobs, recognition: () => recognitionHooks, ...(extractTextOptions.extract === undefined ? {} : { extract: extractTextOptions.extract }) });
  if (extractText !== undefined && extractTextOptions?.enqueue !== undefined) {
    const enqueue = extractTextOptions.enqueue;
    notes.attachments.onOriginalStored((event) => { enqueue(extractTextJob(event.attachmentId)); });
    // Note attachments are extracted and recognized too (Milestone 986, PD-230 amending PD-198).
    notes.attachments.onNoteAttachmentStored((event) => { enqueue(extractTextJob(event.attachmentId)); });
  }
  const archive = archiveOptions === undefined ? undefined : createArchiveService(notes.ctx, { ...archiveOptions, attachments: notes.attachments, linkFetch });
  const vault = machineKeys === undefined ? undefined : createVaultService(notes.ctx, { machineKeys, ...(vaultIdleMs === undefined ? {} : { idleMs: vaultIdleMs }) });
  let exports: ExportService | undefined;
  if (exportOptions !== undefined) {
    const { dir, blobs: exportBlobs, ...seams } = exportOptions;
    exports = createExportService(notes.ctx, {
      exportsDir: dir, blobs: exportBlobs, docs, items: notes.items, collections: notes.collections, tags: notes.tags, links: notes.links, attachments: notes.attachments,
      ...(vault === undefined ? {} : { vault }), ...seams,
    });
    exports.recover();
  }
  const vaultMove = vault === undefined ? undefined : createVaultMoveService(notes.ctx, {
    vault, purge, docs, computed: notes.structure.computed, ...(exports === undefined ? {} : { exports }), ...(exportOptions === undefined ? {} : { blobs: exportOptions.blobs, scratchDirs: [path.join(exportOptions.dir, 'decks')] }),
  });
  let imports: ImportService | undefined;
  if (importOptions !== undefined) {
    const { dir, blobs: importBlobs, ...seams } = importOptions;
    imports = createImportService(notes.ctx, { importsDir: dir, blobs: importBlobs, docs, ...(vault === undefined ? {} : { vault }), sweepBlobs: (hashes) => purge.sweepBlobs(hashes, { kind: 'system' }), afterImport: () => { notes.structure.computed.reconcile(); notes.structure.computed.flush(); }, ...seams });
    imports.recover();
  }
  const mail = mailOptions === undefined ? undefined : createMailCaptureService(notes.ctx, {
    items: notes.items, attachments: notes.attachments, docs, blobs: mailOptions.blobs,
    ...(mailOptions.parse === undefined ? {} : { parse: mailOptions.parse }), ...(mailOptions.hooks === undefined ? {} : { hooks: mailOptions.hooks }),
  });
  const mailIngest = mail === undefined ? undefined : createMailIngestService(notes.ctx, { capture: mail, parse: mailOptions?.parse, dkim: mailOptions?.dkim });
  const gmail = gmailOptions === undefined ? undefined : createGmailConnector(notes.ctx, { ...gmailOptions, mail });
  const graph = graphOptions === undefined ? undefined : createGraphConnector(notes.ctx, { ...graphOptions, mail, capture });
  const imap = imapOptions === undefined ? undefined : createImapConnector(notes.ctx, { ...imapOptions, mail });
  const importRuns = importRunOptions === undefined ? undefined : createImportRunService(notes.ctx, {
    items: notes.items, collections: notes.collections, tags: notes.tags, attachments: notes.attachments, docs, registry: defaultImporterRegistry, sweepBlobs: (hashes) => purge.sweepBlobs(hashes, { kind: 'system' }), ...(graph === undefined ? {} : { graph: { access: graph.importAccess } }),
    // Milestone 1019: the Anki package importer's engine (decks, cards, media and the review log), over the same cards service the routes use.
    anki: createAnkiImportEngine({ ctx: notes.ctx, cards: cardsServiceOf(notes, docs), collections: notes.collections, tags: notes.tags, items: notes.items, attachments: notes.attachments, docs, blobs: importRunOptions.blobs, workers: importRunOptions.workers }),
    ...importRunOptions,
    // Milestone 916: the TikTok short links resolve through the capture service (PD-185), the link-fetch switch and the queue.
    shortLinks: { capture, enabled: () => linkFetch.getSettings().metadata, ...(importRunOptions.enqueue === undefined ? {} : { enqueue: importRunOptions.enqueue }), ...importRunOptions.shortLinks },
  });
  // One framework over the same ink registry the `ink.recognize` job selects from, so the settings screen reports exactly what the job will use.
  const inkEngines = recognitionOptions === undefined ? undefined : (recognitionOptions.engines ?? createInkEngineRegistry());
  const recognitionFramework = recognitionOptions === undefined || inkEngines === undefined ? undefined : createRecognitionFramework({
    ctx: notes.ctx, ink: inkEngines,
    ...(recognitionOptions.blobs === undefined ? {} : { blobs: recognitionOptions.blobs }),
    ocr: recognitionOptions.ocrEngines ?? createOcrEngineRegistry(),
    ...(recognitionOptions.enqueue === undefined ? {} : { enqueue: recognitionOptions.enqueue }),
    ...(recognitionOptions.renderer === undefined ? {} : { renderer: recognitionOptions.renderer }),
    ...(recognitionOptions.inkRecoverer === undefined ? {} : { inkRecoverer: recognitionOptions.inkRecoverer }),
    ...(recognitionOptions.samsung === undefined ? {} : { samsung: recognitionOptions.samsung }),
    ...(recognitionOptions.coverage === undefined ? {} : { coverage: recognitionOptions.coverage }),
  });
  // The extraction job queues recognition through the framework (Milestone 986): an engine must be ready, and the entries are idempotent.
  if (recognitionFramework !== undefined) {
    recognitionHooks = {
      ready: async () => (await recognitionFramework.ocr.select()) !== undefined,
      enqueueImage: (itemId, attachmentId) => { recognitionFramework.enqueueOcrImage(itemId, attachmentId); },
      enqueuePage: (itemId, attachmentId, page) => { recognitionFramework.enqueuePageRecognition(itemId, attachmentId, page); },
    };
  }
  const recognition = recognitionOptions === undefined ? undefined : createInkRecognitionService({
    db, docs, audit: auditWriter, ...(now ? { now } : {}),
    ...(recognitionOptions.enqueue === undefined ? {} : { enqueue: recognitionOptions.enqueue }),
    ...(inkEngines === undefined ? {} : { engines: inkEngines }),
    ...(recognitionFramework === undefined ? {} : { observeEngines: async () => { await recognitionFramework.observeEngines(); } }),
    ...(recognitionOptions.engineTimeoutMs === undefined ? {} : { engineTimeoutMs: recognitionOptions.engineTimeoutMs }),
  });
  // The `savesphere-recognition-sweep` timer runs the handwriting sweep and the OCR coverage's sweep (lost extraction and recognition jobs, orphaned text) in one run.
  const recognitionSweep = recognition === undefined || recognitionFramework === undefined ? undefined : {
    async sweep(): Promise<RecognitionSweepResult> {
      const ink = await recognition.sweep();
      try { return { ...ink, ocr: await recognitionFramework.coverage.sweep() }; } catch { return ink; }
    },
  };
  const pdfExport = pdfExportOptions === undefined ? undefined : createPdfExportService(notes.ctx, {
    docs, items: notes.items, attachments: notes.attachments, blobs: pdfExportOptions.blobs,
    ...(pdfExportOptions.enqueue === undefined ? {} : { enqueue: pdfExportOptions.enqueue }),
    ...(pdfExportOptions.export === undefined ? {} : { export: pdfExportOptions.export }),
  });
  return { notes, docs, history, purge, capture, linkFetch, readableText, extractText, archive, vault, vaultMove, exports, imports, mail, mailIngest, gmail, graph, imap, importRuns, recognition, recognitionFramework, recognitionSweep, pdfExport };
}
