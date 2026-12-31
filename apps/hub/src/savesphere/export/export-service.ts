import { createHash } from 'node:crypto';
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import {
  EXPORT_ANNOTATIONS_DIR, EXPORT_FORMAT_VERSION, EXPORT_INK_DIR_SUFFIX, EXPORT_ITEMS_DIR, EXPORT_MANIFEST_PATH, EXPORT_ORIGINALS_DIR, EXPORT_STATES_DIR, EXPORT_STATE_FORMAT_ID, EXPORT_STRUCTURE_FORMAT_ID, EXPORT_STRUCTURE_PATH,
  EXPORT_VAULT_PATH, canvasDocId, noteBodyDocId, createExportPathAllocator, isNoteLikeItemType, isSafeExportPath, markdownStemOf, originalNameParts, sealManifest,
} from '@dude-devtools/savesphere';
import type {
  ExportAttachmentRecord, ExportBlobRecord, ExportCollectionRecord, ItemBaseKind, ExportCounts, ExportItemRecord, ExportLinkRecord, ExportManifest, ExportNoteState, ExportPart, ExportStructure,
  ExportVaultRecord,
} from '@dude-devtools/savesphere';
import { inkSidecarsOfState, noteStateToMarkdown } from '@dude-devtools/savesphere-doc';
import type { InkSidecar } from '@dude-devtools/savesphere-doc';
import {
  SAVESPHERE_EXPORT_MAX_RETAINED, SAVESPHERE_EXPORT_PASSPHRASE_MAX, SAVESPHERE_EXPORT_PASSPHRASE_MIN, SAVESPHERE_EXPORT_RETENTION_DAYS,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereExportJob, SaveSphereExportSummary } from '@dude-devtools/contracts/hub';
import type { BlobStore } from '../../blobs/blob-store.js';
import { getBlobRow } from '../../blobs/registry.js';
import { auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import type { DocStore } from '../docs/doc-store.js';
import type { AttachmentsService } from '../attachments-service.js';
import type { CollectionsService } from '../collections-service.js';
import type { ItemView, ItemsService } from '../items-service.js';
import type { LinksService } from '../links-service.js';
import type { TagsService } from '../tags-service.js';
import type { VaultService } from '../vault/vault-service.js';
import { VaultError } from '../vault/vault-types.js';
import type { VaultCaller } from '../vault/vault-types.js';
import { collectionPathOf, renderItemMarkdown } from './export-render.js';
import { guestCopy } from '../sharing/guest-copy.js';
import { exportScopeOf, readRecords } from './export-records.js';
import type { ExportScope } from './export-records.js';
import { createPackageWriter } from './package-writer.js';
import type { PackageWriter } from './package-writer.js';
import { EXPORT_VAULT_KDF_DEFAULT, createVaultSealer, frameWriterFor } from './vault-part.js';
import type { ExportVaultSource } from './vault-part.js';
import type { DeriveExportKey } from './vault-part.js';

/**
 * The complete export (32-SS2, Milestone 885, PD-138, PD-178, PD-179). One owner-started job writes ONE package file, `storage/exports/<name>.tar.gz`, with bounded
 * memory: every note is rendered and written one at a time, every original is streamed from the blob store (size and SHA-256 verified on the way), and the
 * manifest, which lists every part's size and SHA-256, is the last entry. The format is `@dude-devtools/savesphere` `export/`; the Markdown dialect is `@dude-devtools/savesphere-doc`
 * `markdown.ts`. The package holds every item type, collections, tags, typed links, attachments (live and trashed), trashed items WITH their `trashedAt` flag and the row sections of format 2 (types, properties,
 * views, saved searches, values, tasks, reminders, cards, reviews, bookmarks, derived text), PDF annotation layers, comments and which content guests wrote; it does not hold history (versions), the search index, vectors, sharing, summaries, Copilot threads, settings or
 * any replica state.
 *
 * Consistency. The metadata (items, collections, tags, links, attachments) is read in one synchronous pass at the start, so it is a single point in time; each
 * note's body is read when it is written, so an edit made during a long export may be newer than the metadata beside it (the bodies are never torn: a note's
 * state is one `Y.encodeStateAsUpdate`). An original purged mid-export fails the job (`blob-missing`); the blob store is content-addressed, so a blob never changes.
 *
 * A notebook export (Milestone 1087, `notebookId`) holds that notebook's subtree, the items in it (trashed ones too) and only what hangs off them: tags they carry, links between them, the types they use, no views,
 * no saved searches and never the vault. A link or card to anything outside keeps only the target's ID, never its title or text (the documents are prepared as a guest's copy is).
 *
 * The vault (PD-138) is excluded unless `includeVault`: that needs the caller's step-up, an UNLOCKED vault and an export passphrase. The items are decrypted one at
 * a time inside `VaultService.readAllForExport` and sealed straight into `vault.enc` (`vault-part.ts`, Argon2id plus XChaCha20-Poly1305 frames bound to the export id);
 * ciphertext is spooled to a work file that is removed at the end, plaintext and the passphrase never reach the disk, a log or an audit row.
 *
 * One export runs at a time, at most `SAVESPHERE_EXPORT_MAX_RETAINED` finished packages are kept and each is removed `SAVESPHERE_EXPORT_RETENTION_DAYS` days after it was made.
 * `savesphere.export-created`, `savesphere.export-vault-included` and `savesphere.export-deleted` carry ids, counts and bytes only. A Hub that stops mid-export leaves a `running`
 * row and a `.part` file: the next start marks the row `failed` (`interrupted`) and removes the leftovers.
 */
export type ExportErrorCode = 'in-progress' | 'notebook-not-found' | 'scope-vault' | 'limit' | 'passphrase-required' | 'passphrase-unexpected' | 'weak-passphrase' | 'not-found' | 'not-ready';

export class ExportError extends Error {
  constructor(readonly code: ExportErrorCode, message: string) {
    super(message);
    this.name = 'ExportError';
  }
}

/** The closed failure codes stored in `export_jobs.error` (never a message: a message could carry a name). */
export type ExportFailure = 'interrupted' | 'blob-missing' | 'blob-corrupt' | 'write-failed' | 'vault-locked' | 'vault-unreadable' | 'failed';

class RunError extends Error {
  constructor(readonly failure: ExportFailure) {
    super(failure);
  }
}

export interface ExportServiceDeps {
  /** `storage/exports` (created on first use, mode 0700). */
  exportsDir: string;
  blobs: Pick<BlobStore, 'open'>;
  docs: Pick<DocStore, 'getState'>;
  items: Pick<ItemsService, 'list'>;
  collections: Pick<CollectionsService, 'list'>;
  tags: Pick<TagsService, 'list'>;
  links: Pick<LinksService, 'listFrom'>;
  attachments: Pick<AttachmentsService, 'list'>;
  /** Absent: the vault cannot be exported (`includeVault` answers `no-vault`). */
  vault?: Pick<VaultService, 'status' | 'checkExportAllowed' | 'readAllForExport'>;
  /** Spec seams. */
  deriveKey?: DeriveExportKey;
  kdf?: { m: number; t: number; p: number };
  maxRetained?: number;
  retentionMs?: number;
  hooks?: { beforeFinish?: () => void | Promise<void>; afterItem?: (index: number) => void | Promise<void> };
}

export interface ExportRequest {
  includeVault: boolean;
  /** Only this notebook (a collection and its subtree). Never with the vault. */
  notebookId?: string;
  /** Required with `includeVault`; never stored or logged. */
  exportPassphrase?: string;
}

export interface ExportPreviewResult {
  summary: Omit<SaveSphereExportSummary, 'action'>;
  /** What the route binds its confirmation token to: the choice and the vault item count it would include. */
  digest: string;
}

export interface ExportDownload { file: string; size: number; sha256: string; fileName: string }

export interface ExportService {
  preview(options: { includeVault: boolean; notebookId?: string }): ExportPreviewResult;
  digestFor(includeVault: boolean, notebookId?: string): string;
  /** Validates, creates the job row and starts the run. `done` resolves with the finished job (complete or failed) and never rejects. */
  start(request: ExportRequest, caller: VaultCaller): { job: SaveSphereExportJob; done: Promise<SaveSphereExportJob> };
  list(): SaveSphereExportJob[];
  get(id: string): SaveSphereExportJob | undefined;
  /** The file of a complete job, for the download route. */
  download(id: string): ExportDownload;
  delete(id: string, actor: SaveSphereActor): { deleted: boolean; bytesFreed: number };
  /** Marks a leftover `running` row `failed` and removes work files; called once at start-up. */
  recover(): { failed: number };
  /** Resolves when no export is running (specs and shutdown). */
  idle(): Promise<void>;
}

interface JobRow {
  id: string; created_at: string; finished_at: string | null; status: SaveSphereExportJob['status']; with_secrets: number; items: number; collections: number; tags: number;
  links: number; attachments: number; parts: number; secret_items: number; bytes: number; sha256: string | null; file: string | null; error: string | null;
}

const COLUMNS = 'id, created_at, finished_at, status, with_secrets, items, collections, tags, links, attachments, parts, secret_items, bytes, sha256, file, error';

/** Returns a message for an unusable export passphrase, or null: 12 to 256 characters after NFKC, not blank, at least six different characters. */
export function validateExportPassphrase(passphrase: string): string | null {
  const normalized = passphrase.normalize('NFKC');
  if (/^\s*$/u.test(normalized)) return 'The export passphrase cannot be blank.';
  const characters = [...normalized];
  if (characters.length < SAVESPHERE_EXPORT_PASSPHRASE_MIN) return `The export passphrase must be at least ${SAVESPHERE_EXPORT_PASSPHRASE_MIN} characters.`;
  if (characters.length > SAVESPHERE_EXPORT_PASSPHRASE_MAX) return `The export passphrase must be at most ${SAVESPHERE_EXPORT_PASSPHRASE_MAX} characters.`;
  if (new Set(characters).size < 6) return 'The export passphrase repeats too few different characters. Use a longer phrase.';
  return null;
}

async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk as Uint8Array);
  return hash.digest('hex');
}

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const encoder = new TextEncoder();
const count = (db: SaveSphereContext['db'], sql: string): number => Number((db.prepare(sql).get() as { n: number | bigint }).n);
const stamp = (ms: number): string => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
const isNodeFsError = (error: unknown): boolean => typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string';

export function createExportService(ctx: SaveSphereContext, deps: ExportServiceDeps): ExportService {
  const { db } = ctx;
  const maxRetained = deps.maxRetained ?? SAVESPHERE_EXPORT_MAX_RETAINED;
  const retentionMs = deps.retentionMs ?? SAVESPHERE_EXPORT_RETENTION_DAYS * 24 * 3600_000;
  let active: Promise<unknown> | null = null;

  const rowOf = (id: string): JobRow | undefined => db.prepare(`SELECT ${COLUMNS} FROM export_jobs WHERE id = ?`).get(id) as unknown as JobRow | undefined;
  const viewOf = (row: JobRow): SaveSphereExportJob => ({
    id: row.id, status: row.status, createdAt: row.created_at, finishedAt: row.finished_at, expiresAt: iso(Date.parse(row.created_at) + retentionMs), includesVault: row.with_secrets === 1,
    items: Number(row.items), collections: Number(row.collections), tags: Number(row.tags), links: Number(row.links), attachments: Number(row.attachments), parts: Number(row.parts),
    vaultItems: Number(row.secret_items), bytes: Number(row.bytes), sha256: row.sha256, fileName: row.file, error: row.error,
  });
  const fileOf = (name: string): string => path.join(deps.exportsDir, name);
  const unlinkQuiet = (file: string): void => { try { rmSync(file, { force: true }); } catch { /* removed by the next sweep */ } };

  function removeJob(row: JobRow, actor: SaveSphereActor, reason: 'owner' | 'expired'): { deleted: boolean; bytesFreed: number } {
    if (row.file !== null) unlinkQuiet(fileOf(row.file));
    commit(ctx, () => {
      db.prepare('DELETE FROM export_jobs WHERE id = ?').run(row.id);
      auditEvent(ctx, {
        event: 'savesphere.export-deleted', actor, at: ctx.now(), dedupeKey: `export.deleted:${row.id}`,
        detail: { exportId: row.id, bytes: Number(row.bytes), includesVault: row.with_secrets === 1, reason },
      });
    });
    return { deleted: true, bytesFreed: Number(row.bytes) };
  }

  function sweepExpired(): void {
    const cutoff = iso(ctx.now() - retentionMs);
    for (const row of db.prepare(`SELECT ${COLUMNS} FROM export_jobs WHERE status != 'running' AND created_at <= ?`).all(cutoff) as unknown as JobRow[]) removeJob(row, { kind: 'system' }, 'expired');
  }

  const runningRow = (): boolean => count(db, "SELECT COUNT(*) AS n FROM export_jobs WHERE status = 'running'") > 0;
  const retained = (): number => count(db, "SELECT COUNT(*) AS n FROM export_jobs WHERE status = 'complete'");

  function vaultCounts(): { state: string; items: number; trashed: number } {
    if (deps.vault === undefined) return { state: 'none', items: 0, trashed: 0 };
    const status = deps.vault.status();
    return { state: status.state, items: status.items, trashed: status.trashed };
  }

  const digestFor = (includeVault: boolean, notebookId?: string): string => {
    const vault = vaultCounts();
    return `savesphere.export/v1|vault:${includeVault ? 1 : 0}|${includeVault ? vault.items + vault.trashed : 0}|notebook:${notebookId ?? ''}`;
  };

  /** The scope of a notebook export, or null for a complete one. */
  function scopeFor(notebookId: string | undefined, includeVault: boolean): ExportScope | null {
    if (notebookId === undefined) return null;
    if (includeVault) throw new ExportError('scope-vault', 'A notebook export never holds the vault.');
    const scope = exportScopeOf(db, notebookId);
    if (scope === null) throw new ExportError('notebook-not-found', 'That notebook does not exist.');
    return scope;
  }

  function preview(options: { includeVault: boolean; notebookId?: string }): ExportPreviewResult {
    sweepExpired();
    const scope = scopeFor(options.notebookId, options.includeVault);
    // A scoped preview counts the same rows through the scope; `json_each` keeps one statement whatever the size.
    const within = (column: string, ids: ReadonlySet<string> | undefined): string => (ids === undefined ? '1' : `${column} IN (SELECT value FROM json_each('${JSON.stringify([...ids]).replaceAll("'", "''")}'))`);
    const item = (column: string): string => within(column, scope?.itemIds);
    const types = new Map((db.prepare(`SELECT type, COUNT(*) AS n FROM items WHERE ${item('id')} GROUP BY type`).all() as unknown as Array<{ type: string; n: number }>).map((row) => [row.type, Number(row.n)]));
    const originals = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(b.size), 0) AS bytes FROM (SELECT DISTINCT blob_sha256 FROM attachments WHERE ${item('item_id')}) a JOIN blobs b ON b.sha256 = a.blob_sha256`).get() as { n: number; bytes: number };
    const stateBytes = count(db, `SELECT COALESCE(SUM(state_bytes), 0) AS n FROM doc_state WHERE ${item('item_id')}`);
    const items = count(db, `SELECT COUNT(*) AS n FROM items WHERE ${item('id')}`);
    const vault = vaultCounts();
    return {
      digest: digestFor(options.includeVault, options.notebookId),
      summary: {
        includeVault: options.includeVault,
        items, notes: types.get('note') ?? 0, files: types.get('file') ?? 0,
        trashedItems: count(db, `SELECT COUNT(*) AS n FROM items WHERE trashed_at IS NOT NULL AND ${item('id')}`),
        collections: count(db, `SELECT COUNT(*) AS n FROM collections WHERE ${within('id', scope?.collectionIds)}`),
        tags: count(db, scope === null ? 'SELECT COUNT(*) AS n FROM tags' : `SELECT COUNT(DISTINCT tag_id) AS n FROM item_tags WHERE ${item('item_id')}`),
        links: count(db, `SELECT COUNT(*) AS n FROM links WHERE ${item('from_item_id')} AND (to_item_id IS NULL OR ${item('to_item_id')})`),
        attachments: count(db, `SELECT COUNT(*) AS n FROM attachments WHERE ${item('item_id')}`),
        originals: Number(originals.n), originalBytes: Number(originals.bytes),
        // A note costs about its state twice over: the Markdown is a little under the state, and the exact copy is the state in base64. Plus a kilobyte of metadata per item.
        estimatedBytes: Math.round(stateBytes * 2) + items * 1024 + (options.includeVault ? count(db, 'SELECT COALESCE(SUM(length(ciphertext)), 0) AS n FROM vault_file_chunks') : 0),
        vault: { state: vault.state, items: vault.items, trashed: vault.trashed, unlocked: vault.state === 'unlocked', included: options.includeVault ? vault.items + vault.trashed : 0 },
        running: active !== null || runningRow(), retained: retained(), retainLimit: maxRetained,
      },
    };
  }

  // ---- the run ---------------------------------------------------------------------------------------------------------------------------------------

  async function run(id: string, request: ExportRequest, caller: VaultCaller, createdAtMs: number): Promise<SaveSphereExportJob> {
    const fileName = `dude-savesphere-export-${stamp(createdAtMs)}-${id.slice(-8)}.tar.gz`;
    const workDir = path.join(deps.exportsDir, `.work-${id}`);
    const partFile = `${fileOf(fileName)}.part`;
    let writer: PackageWriter | undefined;
    let spoolFd: number | undefined;
    try {
      mkdirSync(workDir, { recursive: true, mode: 0o700 });
      const scope = scopeFor(request.notebookId, request.includeVault);

      // 1. Metadata: one synchronous pass, one point in time.
      const itemViews: ItemView[] = [];
      for (let cursor: string | undefined; ;) {
        const page = deps.items.list({ archived: 'any', trashed: 'any', limit: 200, ...(cursor === undefined ? {} : { cursor }) });
        itemViews.push(...page.items);
        if (page.nextCursor === null) break;
        cursor = page.nextCursor;
      }
      if (scope !== null) {
        for (let i = itemViews.length - 1; i >= 0; i -= 1) {
          const item = itemViews[i]!;
          if (!scope.itemIds.has(item.id)) itemViews.splice(i, 1);
          else itemViews[i] = { ...item, collectionIds: item.collectionIds.filter((c) => scope.collectionIds.has(c)), conflictOf: item.conflictOf !== null && scope.itemIds.has(item.conflictOf) ? item.conflictOf : null };
        }
      }
      itemViews.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
      const collectionViews = deps.collections.list({ includeTrashed: true })
        .filter((c) => scope === null || scope.collectionIds.has(c.id))
        .map((c) => (scope !== null && c.id === request.notebookId ? { ...c, parentId: null } : c));
      const usedTags = scope === null ? null : new Set(itemViews.flatMap((item) => item.tags));
      const tagViews = deps.tags.list().filter((t) => usedTags === null || usedTags.has(t.name));
      const titleById = new Map(itemViews.map((item) => [item.id, item.title]));
      const collectionById = new Map(collectionViews.map((c) => [c.id, c]));
      const links: ExportLinkRecord[] = [];
      const attachmentsOf = new Map<string, ExportAttachmentRecord[]>();
      const paths = createExportPathAllocator();
      const markdownPaths = new Map<string, string>();
      for (const item of itemViews) markdownPaths.set(item.id, paths.claim(EXPORT_ITEMS_DIR, markdownStemOf(item.title), '.md'));
      const originalPathBySha = new Map<string, string>();
      for (const item of itemViews) {
        for (const link of deps.links.listFrom(item.id)) {
          if (scope !== null && link.toItemId !== null && !scope.itemIds.has(link.toItemId)) continue;
          links.push({
            id: link.id, kind: link.kind, source: link.source, fromItemId: link.fromItemId, fromBlockId: link.fromBlockId, toItemId: link.toItemId, toBlockId: link.toBlockId,
            targetText: link.targetText, label: link.label, createdAt: link.createdAt,
          });
        }
        const records: ExportAttachmentRecord[] = [];
        for (const a of deps.attachments.list(item.id, { trashed: 'any' })) {
          let originalPath = originalPathBySha.get(a.sha256);
          if (originalPath === undefined) {
            const { stem, ext } = originalNameParts(a.name);
            originalPath = paths.claim(EXPORT_ORIGINALS_DIR, stem, ext);
            originalPathBySha.set(a.sha256, originalPath);
          }
          records.push({ id: a.id, itemId: a.itemId, name: a.name, mediaType: a.mediaType, size: a.size, role: a.role, sha256: a.sha256, trashedAt: a.trashedAt, createdAt: a.createdAt, path: originalPath });
        }
        attachmentsOf.set(item.id, records);
      }
      const rows = readRecords(db, scope, tagViews);
      const blobShas = new Set<string>();
      for (const row of rows.bookmarks) for (const sha of [row['icon_sha256'], row['image_sha256']]) if (typeof sha === 'string') blobShas.add(sha);
      for (const row of rows.derivedArtifacts) if (typeof row['output_sha256'] === 'string') blobShas.add(row['output_sha256']);
      const blobRecords: ExportBlobRecord[] = [];
      for (const sha of blobShas) {
        const blob = getBlobRow(db, sha);
        if (blob === undefined || blob.state !== 'ok') throw new RunError('blob-missing');
        let blobPath = originalPathBySha.get(sha);
        if (blobPath === undefined) {
          blobPath = paths.claim(EXPORT_ORIGINALS_DIR, sha.slice(0, 32), '.bin');
          originalPathBySha.set(sha, blobPath);
        }
        blobRecords.push({ sha256: sha, size: Number(blob.size), path: blobPath });
      }
      const withBody = new Set((db.prepare("SELECT item_id FROM doc_state WHERE kind = 'note-body'").all() as unknown as Array<{ item_id: string }>).map((row) => row.item_id));
      const statePathOf = new Map<string, string>();
      for (const item of itemViews) if (isNoteLikeItemType(item.type) || item.type === 'canvas' || withBody.has(item.id)) statePathOf.set(item.id, `${EXPORT_STATES_DIR}/${item.id}.json`);

      /** A document's state as this export carries it: the stored copy, or in a notebook export a prepared one that names nothing outside by title. */
      const carried = (itemId: string, kind: 'note-body' | 'canvas' | 'pdf-annotations', state: Uint8Array): Uint8Array => {
        if (scope === null) return state;
        const copy = guestCopy(state, kind, db, itemId);
        if (copy === null) throw new RunError('failed');
        try { return Y.encodeStateAsUpdate(copy); } finally { copy.destroy(); }
      };
      const statePart = (itemId: string, state: Uint8Array, docKind?: ExportNoteState['docKind']): Uint8Array =>
        encoder.encode(JSON.stringify({ format: EXPORT_STATE_FORMAT_ID, version: EXPORT_FORMAT_VERSION, itemId, yjsStateBase64: Buffer.from(state).toString('base64'), ...(docKind === undefined ? {} : { docKind }) } satisfies ExportNoteState));

      // 2. The vault part, first, so a locked or lapsed vault fails before any large write. Ciphertext frames are spooled; plaintext is not.
      let vaultRecord: ExportVaultRecord = { present: false };
      let vaultSpool: { file: string; size: number } | undefined;
      let vaultItemCount = 0;
      if (request.includeVault) {
        if (deps.vault === undefined) throw new VaultError('no-vault', 'There is no vault.');
        const spool = path.join(workDir, 'vault.spool');
        spoolFd = openSync(spool, 'wx', 0o600);
        const sealer = await createVaultSealer({
          exportId: id, passphrase: request.exportPassphrase as string, kdf: deps.kdf ?? EXPORT_VAULT_KDF_DEFAULT, ...(deps.deriveKey === undefined ? {} : { derive: deps.deriveKey }),
          writeFrame: frameWriterFor(spoolFd),
        });
        // From here to `end()` everything is synchronous: the vault cannot lock between the precondition, the count and the reads.
        const total = deps.vault.checkExportAllowed(caller).items;
        sealer.begin(total);
        const read = deps.vault.readAllForExport(caller, (item) => {
          const exported: ExportVaultSource = {
            id: item.id, type: item.type, title: item.title, fields: item.fields, createdAt: item.createdAt, updatedAt: item.updatedAt, trashedAt: item.trashedAt,
            ...(item.files === undefined ? {} : { files: item.files }),
          };
          sealer.add(exported);
        });
        sealer.end();
        vaultItemCount = read.items;
        closeSync(spoolFd);
        spoolFd = undefined;
        vaultSpool = { file: spool, size: statSync(spool).size };
        vaultRecord = { present: true, passphraseRequired: true, cipher: 'xchacha20poly1305', kdf: sealer.kdf, part: EXPORT_VAULT_PATH, items: vaultItemCount, nonce: 'per-frame' };
      }

      // 3. The package.
      writer = createPackageWriter(partFile, Math.floor(createdAtMs / 1000));
      const parts: ExportPart[] = [];
      const add = async (kind: ExportPart['kind'], entryPath: string, bytes: Uint8Array): Promise<void> => {
        const written = await writer!.addBuffer(entryPath, bytes);
        parts.push({ path: entryPath, bytes: written.bytes, sha256: written.sha256, kind });
      };

      let index = 0;
      for (const item of itemViews) {
        const records = attachmentsOf.get(item.id) ?? [];
        let body = '';
        let statePath: string | null = null;
        let stateJson: Uint8Array | null = null;
        let sidecars: InkSidecar[] = [];
        let inkDirPath = '';
        if (item.type !== 'canvas' && statePathOf.has(item.id)) {
          const state = carried(item.id, 'note-body', deps.docs.getState({ itemId: item.id, docId: noteBodyDocId(item.id) }).state);
          // Ink blocks and image overlays (Milestone 969, PD-223): one SVG per block in `items/<name>.ink/`, linked from the Markdown; an image links its original under `originals/`.
          sidecars = inkSidecarsOfState(state);
          if (sidecars.length > 0) inkDirPath = paths.claim(EXPORT_ITEMS_DIR, path.posix.basename(markdownPaths.get(item.id)!).replace(/\.md$/, ''), EXPORT_INK_DIR_SUFFIX);
          body = noteStateToMarkdown(state, {
            titleOf: (target) => titleById.get(target),
            ...(inkDirPath === '' ? {} : { inkSidecarDir: path.posix.basename(inkDirPath) }),
            imageHref: (sha) => { const original = originalPathBySha.get(sha); return original === undefined ? undefined : `../${original}`; },
          });
          statePath = `${EXPORT_STATES_DIR}/${item.id}.json`;
          stateJson = statePart(item.id, state);
        } else if (item.type === 'canvas') {
          // A canvas (Milestone 990, PD-218): the exact copy of its `canvas` document, in the same part and envelope as a note's, marked `docKind: 'canvas'`. Its Markdown copy is front matter only.
          const state = carried(item.id, 'canvas', deps.docs.getState({ itemId: item.id, docId: canvasDocId(item.id) }).state);
          statePath = `${EXPORT_STATES_DIR}/${item.id}.json`;
          stateJson = statePart(item.id, state, 'canvas');
        }
        const markdown = renderItemMarkdown({
          id: item.id, type: item.type as ItemBaseKind, title: item.title, createdAt: item.createdAt, updatedAt: item.updatedAt, pinned: item.pinned, archived: item.archived,
          trashedAt: item.trashedAt, needsReview: item.needsReview, conflictOf: item.conflictOf, tags: item.tags,
          collections: item.collectionIds.map((cid) => collectionPathOf(cid, collectionById)).filter((p) => p.length > 0), body,
          attachments: records.map((r) => ({ name: r.name, path: r.path, trashed: r.trashedAt !== null })),
        });
        await add('item-markdown', markdownPaths.get(item.id)!, encoder.encode(markdown));
        for (const sidecar of sidecars) {
          const sidecarPath = `${inkDirPath}/${sidecar.fileName}`;
          if (isSafeExportPath(sidecarPath)) await add('item-ink', sidecarPath, encoder.encode(sidecar.svg));
        }
        if (statePath !== null && stateJson !== null) await add('structure', statePath, stateJson);
        index += 1;
        await deps.hooks?.afterItem?.(index);
      }

      // Annotation layers: the state of each that was ever written, at the index of its row.
      for (const [i, row] of rows.annotationLayers.entries()) {
        const stored = db.prepare('SELECT state FROM doc_state WHERE doc_id = ?').get(row['doc_id']!) as { state: Uint8Array } | undefined;
        if (stored === undefined) continue;
        const itemId = row['item_id'] as string;
        await add('structure', `${EXPORT_ANNOTATIONS_DIR}/${i}.json`, statePart(itemId, carried(itemId, 'pdf-annotations', stored.state), 'pdf-annotations'));
      }

      for (const [sha, originalPath] of originalPathBySha) {
        const blob = getBlobRow(db, sha);
        if (blob === undefined || blob.state !== 'ok') throw new RunError('blob-missing');
        let stream;
        try { stream = blob.size === 0 ? undefined : await deps.blobs.open(sha); } catch { throw new RunError('blob-missing'); }
        let written;
        try {
          written = await writer.addStream(originalPath, blob.size, stream ?? (async function* (): AsyncGenerator<Uint8Array> { /* an empty file */ })());
        } catch (error) {
          if ((error as Error).message === 'export-entry-size-mismatch') throw new RunError('blob-corrupt');
          throw new RunError(isNodeFsError(error) ? 'blob-missing' : 'write-failed');
        }
        if (written.sha256 !== sha) throw new RunError('blob-corrupt');
        parts.push({ path: originalPath, bytes: written.bytes, sha256: written.sha256, kind: 'original' });
      }

      const itemRecords: ExportItemRecord[] = itemViews.map((item) => ({
        id: item.id, type: item.type as ItemBaseKind, title: item.title, createdAt: item.createdAt, updatedAt: item.updatedAt, pinned: item.pinned, archived: item.archived, trashedAt: item.trashedAt,
        needsReview: item.needsReview, deletedEdit: item.deletedEdit, conflictOf: item.conflictOf, tags: [...item.tags], collectionIds: [...item.collectionIds],
        markdownPath: markdownPaths.get(item.id)!, statePath: statePathOf.get(item.id) ?? null,
      }));
      const collectionRecords: ExportCollectionRecord[] = collectionViews.map((c) => ({
        id: c.id, name: c.name, parentId: c.parentId, sort: c.sort, trashedAt: c.trashedAt, createdAt: c.createdAt, updatedAt: c.updatedAt,
      }));
      const attachmentRecords = [...attachmentsOf.values()].flat();
      const structure: ExportStructure = {
        format: EXPORT_STRUCTURE_FORMAT_ID, version: EXPORT_FORMAT_VERSION, exportId: id, items: itemRecords, collections: collectionRecords,
        tags: tagViews.map((t) => ({ id: t.id, name: t.name })), links, attachments: attachmentRecords, records: rows, blobs: blobRecords,
      };
      await add('structure', EXPORT_STRUCTURE_PATH, encoder.encode(JSON.stringify(structure)));

      if (vaultSpool !== undefined) {
        const written = await writer.addStream(EXPORT_VAULT_PATH, vaultSpool.size, createReadStream(vaultSpool.file, { highWaterMark: 256 * 1024 }));
        parts.push({ path: EXPORT_VAULT_PATH, bytes: written.bytes, sha256: written.sha256, kind: 'vault' });
      }

      const counts: ExportCounts = {
        items: itemRecords.length, notes: itemRecords.filter((i) => i.type === 'note').length, files: itemRecords.filter((i) => i.type === 'file').length,
        ...(itemRecords.some((i) => i.type === 'canvas') ? { canvases: itemRecords.filter((i) => i.type === 'canvas').length } : {}),
        trashedItems: itemRecords.filter((i) => i.trashedAt !== null).length, collections: collectionRecords.length, tags: structure.tags.length, links: links.length,
        attachments: attachmentRecords.length, originals: originalPathBySha.size, vaultItems: vaultItemCount,
      };
      const manifest: ExportManifest = sealManifest({ exportId: id, createdAt: iso(createdAtMs), counts, parts, vault: vaultRecord }, sha256Hex);
      await writer.addBuffer(EXPORT_MANIFEST_PATH, encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`));
      await deps.hooks?.beforeFinish?.();
      await writer.finish();
      writer = undefined;

      const finalFile = fileOf(fileName);
      renameSync(partFile, finalFile);
      const size = statSync(finalFile).size;
      const sha = await sha256OfFile(finalFile);
      const at = ctx.now();
      commit(ctx, () => {
        db.prepare(
          "UPDATE export_jobs SET status = 'complete', finished_at = ?, items = ?, collections = ?, tags = ?, links = ?, attachments = ?, parts = ?, secret_items = ?, bytes = ?, sha256 = ?, file = ?, error = NULL WHERE id = ?",
        ).run(iso(at), counts.items, counts.collections, counts.tags, counts.links, counts.attachments, parts.length, vaultItemCount, size, sha, fileName, id);
        auditEvent(ctx, {
          event: 'savesphere.export-created', actor: caller.actor, at, dedupeKey: `export.created:${id}`,
          detail: { exportId: id, items: counts.items, collections: counts.collections, tags: counts.tags, links: counts.links, attachments: counts.attachments, parts: parts.length, bytes: size, includesVault: request.includeVault, ...(request.notebookId === undefined ? {} : { notebookId: request.notebookId }) },
        });
        if (request.includeVault) {
          auditEvent(ctx, {
            event: 'savesphere.export-vault-included', actor: caller.actor, at, dedupeKey: `export.vault-included:${id}`,
            detail: { exportId: id, vaultItems: vaultItemCount, vaultBytes: vaultSpool?.size ?? 0 },
          });
        }
      });
    } catch (error) {
      if (spoolFd !== undefined) { try { closeSync(spoolFd); } catch { /* closed */ } }
      if (writer !== undefined) { try { await writer.abort(); } catch { /* already failed */ } }
      unlinkQuiet(partFile);
      const failure: ExportFailure = error instanceof RunError
        ? error.failure
        : error instanceof VaultError ? (error.code === 'invalid' ? 'vault-unreadable' : 'vault-locked') : isNodeFsError(error) ? 'write-failed' : 'failed';
      db.prepare("UPDATE export_jobs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").run(iso(ctx.now()), failure, id);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
    return viewOf(rowOf(id) as JobRow);
  }

  return {
    preview,
    digestFor,

    start(request, caller) {
      sweepExpired();
      if (active !== null || runningRow()) throw new ExportError('in-progress', 'An export is already running. Wait for it to finish.');
      if (retained() >= maxRetained) throw new ExportError('limit', `Up to ${maxRetained} finished exports are kept. Download and delete one first.`);
      scopeFor(request.notebookId, request.includeVault);
      if (request.includeVault) {
        if (request.exportPassphrase === undefined || request.exportPassphrase.length === 0) throw new ExportError('passphrase-required', 'Including the vault needs an export passphrase.');
        const weak = validateExportPassphrase(request.exportPassphrase);
        if (weak !== null) throw new ExportError('weak-passphrase', weak);
        if (deps.vault === undefined) throw new VaultError('no-vault', 'There is no vault yet.');
        deps.vault.checkExportAllowed(caller);
      } else if (request.exportPassphrase !== undefined) {
        throw new ExportError('passphrase-unexpected', 'An export passphrase is only for an export that includes the vault.');
      }
      const id = ctx.newId();
      const createdAtMs = ctx.now();
      db.prepare("INSERT INTO export_jobs(id, created_at, status, with_secrets) VALUES(?, ?, 'running', ?)").run(id, iso(createdAtMs), request.includeVault ? 1 : 0);
      mkdirSync(deps.exportsDir, { recursive: true, mode: 0o700 });
      const done = run(id, request, caller, createdAtMs);
      active = done;
      void done.finally(() => { if (active === done) active = null; });
      return { job: viewOf(rowOf(id) as JobRow), done };
    },

    list() {
      sweepExpired();
      return (db.prepare(`SELECT ${COLUMNS} FROM export_jobs ORDER BY created_at DESC, id DESC`).all() as unknown as JobRow[]).map(viewOf);
    },

    get(id) {
      const row = rowOf(id);
      return row === undefined ? undefined : viewOf(row);
    },

    download(id) {
      const row = rowOf(id);
      if (row === undefined) throw new ExportError('not-found', 'No export has that id.');
      if (row.status !== 'complete' || row.file === null || row.sha256 === null) throw new ExportError('not-ready', 'That export is not available to download.');
      const file = fileOf(row.file);
      if (!existsSync(file)) throw new ExportError('not-ready', 'The export file is no longer on this Hub.');
      return { file, size: statSync(file).size, sha256: row.sha256, fileName: row.file };
    },

    delete(id, actor) {
      const row = rowOf(id);
      if (row === undefined) throw new ExportError('not-found', 'No export has that id.');
      if (row.status === 'running') throw new ExportError('in-progress', 'That export is still running.');
      return removeJob(row, actor, 'owner');
    },

    recover() {
      const result = db.prepare("UPDATE export_jobs SET status = 'failed', finished_at = ?, error = 'interrupted' WHERE status = 'running'").run(iso(ctx.now()));
      if (existsSync(deps.exportsDir)) {
        for (const name of readdirSync(deps.exportsDir)) if (name.startsWith('.work-') || name.endsWith('.part')) rmSync(path.join(deps.exportsDir, name), { recursive: true, force: true });
      }
      return { failed: Number(result.changes) };
    },

    async idle() {
      while (active !== null) await active.catch(() => undefined);
    },
  };
}
