import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import * as Y from 'yjs';
import { canvasDocId } from '@dude-devtools/savesphere';
import type { ExportCollectionRecord } from '@dude-devtools/savesphere';
import { ELEMENTS_MAP, ENTRY_KEYS } from '@dude-devtools/savesphere-canvas/constants';
import { WIKILINK_NODE_NAME, contentFragment, createNoteDoc, isElement } from '@dude-devtools/savesphere-doc';
import type { YContainer, YNodeChild } from '@dude-devtools/savesphere-doc';
import { SAVESPHERE_IMPORT_MAX_RETAINED } from '@dude-devtools/contracts/hub';
import type { SaveSphereImportJob, SaveSphereImportMode, SaveSphereImportRefusal, SaveSphereImportSummary } from '@dude-devtools/contracts/hub';
import { BlobHashMismatchError, BlobTooLargeError } from '../../blobs/blob-store.js';
import type { BlobStore } from '../../blobs/blob-store.js';
import { addBlobRef, getBlobRow, recordBlob } from '../../blobs/registry.js';
import { releaseCompletedUploads } from '../../uploads/release.js';
import { appendFeed, pairKey } from '../change-feed.js';
import { auditEvent, commit, iso } from '../context.js';
import type { SaveSphereContext } from '../context.js';
import { DocError } from '../docs/doc-store.js';
import type { DocStore } from '../docs/doc-store.js';
import { VaultPartError, deriveExportVaultKey } from '../export/vault-part.js';
import type { DeriveExportKey } from '../export/vault-part.js';
import { readPackage } from '../export/package-reader.js';
import { OWN_DEFINITIONS_SQL, createRecordsWriter } from './import-records.js';
import { VaultError } from '../vault/vault-types.js';
import type { VaultCaller } from '../vault/vault-types.js';
import type { VaultService } from '../vault/vault-service.js';
import { ImportRefusal, verifyPackage } from './import-package.js';
import type { PackageLimits, VerifiedPackage } from './import-package.js';
import { openVaultFile } from './vault-reader.js';
import type { VaultFileReader } from './vault-reader.js';

/**
 * The verified import of DUDE-DevTools's own export (32-SS2, Milestone 886, PD-178, PD-179). The owner uploads the package through the resumable upload routes and names the finished
 * upload here. Two steps, like every destructive action: `preview` VERIFIES the package (`import-package.ts`: manifest self-hash, every part's size and SHA-256, path safety,
 * structure and every note state, format version, the PD-161 ceilings, counts) and reports what it holds and what this library already holds, writing and auditing NOTHING
 * on success; `start` (with the single-use token the route spends and step-up, always) runs the import as one owner-started job.
 *
 * Modes. `into-empty` needs a library with no items, collections or tags and KEEPS every id and timestamp, so an export imports into a fresh Hub as an exact copy. `merge-as-copies`
 * gives every imported item, collection, link, attachment and tag (an existing tag with the same name is reused) a NEW UUIDv7, rewrites the links and the wikilinks inside notes
 * to the new ids and never overwrites, renames or changes anything that exists (an existing note whose unresolved `[[text]]` now matches an imported title is NOT relinked).
 *
 * Order of work. 1 verify and spool (the package is read once; states and the vault part land in a private work directory, nothing in the library); 2 the vault part, when it is
 * imported, is opened and EVERY frame authenticated and validated before anything is written, so a wrong passphrase or a changed frame refuses with no partial import; 3 the
 * originals are streamed from the package into the blob store with their SHA-256 re-verified on the way (`BlobStore.put` with `expectedSha256`) and recorded in the catalogue
 * UNREFERENCED, so a failure later leaves only orphans the ordinary blob garbage collector removes; 4 ONE synchronous savesphere.db transaction writes the collections tree,
 * tags, items, memberships, links, attachment rows (and their blob references), each note's exact Yjs state through `DocStore.importDoc` and the materializer (so passages and
 * the full-text index fill), the vault items through `VaultService.importItems`, the job row and the audit row; it commits or nothing changes. Markdown is never read to rebuild a note.
 *
 * Audit: `savesphere.import-completed` (counts only) and `savesphere.import-refused` (ONE closed reason code and the stage, never a name, path or message). Passphrases, vault
 * plaintext and package content never reach a row, a log or an error message. One import runs at a time.
 */
export type ImportErrorCode = 'not-found' | 'upload-not-complete' | 'in-progress' | 'library-not-empty' | 'passphrase-required' | 'passphrase-unexpected' | 'refused';

export class ImportError extends Error {
  constructor(readonly code: ImportErrorCode, message: string, readonly reason?: SaveSphereImportRefusal) {
    super(message);
    this.name = 'ImportError';
  }
}

export const IMPORT_REFUSAL_MESSAGES: Record<SaveSphereImportRefusal, string> = {
  'not-a-package': 'This is not a DUDE-DevTools SaveSphere export package.',
  'unsupported-version': 'This export uses a format this version of DUDE-DevTools does not read.',
  'manifest-invalid': 'The package manifest is not valid.',
  'manifest-tampered': 'The package manifest was changed after it was written.',
  'unsafe-path': 'The package holds a file with an unsafe path.',
  'duplicate-path': 'The package holds the same path twice.',
  'part-damaged': 'A part of the package is missing, changed or not listed.',
  'structure-invalid': 'The package structure is not valid.',
  'state-invalid': 'A note in the package could not be read.',
  'state-too-large': 'A note in the package is larger than a note may be.',
  'limit-exceeded': 'The package is over a SaveSphere limit.',
  'library-not-empty': 'This library already holds content. Import into an empty library or merge as copies.',
  'vault-passphrase-required': 'The package holds a vault: give its export passphrase, or skip the vault.',
  'vault-passphrase-wrong': 'The vault could not be opened: wrong passphrase, or it was changed.',
  'vault-part-invalid': 'The vault part of the package is not valid.',
  'vault-unavailable': 'The vault cannot take the import: create or unlock it first.',
  'vault-full': 'The vault has no room for the imported items.',
  'blob-corrupt': 'A file in the package did not match its checksum.',
  'write-failed': 'The import could not be written.',
  interrupted: 'The import was interrupted.',
  failed: 'The import failed.',
};

export interface ImportServiceDeps {
  /** `storage/imports`: the private work area (created on first use, mode 0700). */
  importsDir: string;
  blobs: Pick<BlobStore, 'open' | 'put'>;
  docs: Pick<DocStore, 'importDoc' | 'evict' | 'materializer' | 'canvasCards' | 'annotations'>;
  /** Absent: a package's vault part cannot be imported. */
  vault?: Pick<VaultService, 'status' | 'checkImportAllowed' | 'validateImportItem' | 'importItems' | 'lock'>;
  /** Runs after a committed import (the host recomputes what is derived from views). */
  afterImport?: () => void;
  /** Deletes the unreferenced blobs among these now: the uploaded package of a finished import is a plain copy of the library. */
  sweepBlobs?: (hashes: readonly string[]) => Promise<unknown>;
  /** Spec seams. */
  deriveKey?: DeriveExportKey;
  limits?: Partial<PackageLimits>;
  maxRetained?: number;
  hooks?: {
    /** Runs after the package verified and before anything is written (a spec holds the job here). */
    afterVerify?: () => void | Promise<void>;
    /** Runs inside the savesphere.db transaction after every write, before it commits (a spec throws here to prove nothing is committed). */
    inTransaction?: () => void;
  };
}

export interface ImportRequest {
  uploadId: string;
  mode?: SaveSphereImportMode;
  /** Never stored or logged. */
  exportPassphrase?: string;
  skipVault?: boolean;
}

export interface ImportPrincipal { kind: string; id: string }

export interface ImportPreviewResult {
  summary: Omit<SaveSphereImportSummary, 'action'>;
  /** What the route binds its confirmation token to: the SHA-256 of the package. */
  digest: string;
}

export interface ImportService {
  preview(uploadId: string, principal: ImportPrincipal): Promise<ImportPreviewResult>;
  /** The token digest of the package an upload holds (no verification). Throws `not-found` or `upload-not-complete`. */
  digestFor(uploadId: string, principal: ImportPrincipal): string;
  /** The request checks that need no package read (mode against the library, passphrase against what the preview learned, the vault's state). Throws `ImportError` or `VaultError`. */
  precheck(request: ImportRequest, caller: VaultCaller, principal: ImportPrincipal): void;
  /** Creates the job row and starts the run. `done` resolves with the finished job (complete or failed) and never rejects. */
  start(request: ImportRequest, caller: VaultCaller, principal: ImportPrincipal): { job: SaveSphereImportJob; done: Promise<SaveSphereImportJob> };
  list(): SaveSphereImportJob[];
  get(id: string): SaveSphereImportJob | undefined;
  /** Marks a leftover `running` row `failed` and removes work files; called once at start-up. */
  recover(): { failed: number };
  idle(): Promise<void>;
}

interface JobRow {
  id: string; created_at: string; finished_at: string | null; status: SaveSphereImportJob['status']; mode: SaveSphereImportMode; export_id: string | null; with_secrets: number;
  items: number; collections: number; tags: number; links: number; attachments: number; originals: number; secret_items: number; bytes: number; error: string | null;
}

const COLUMNS = 'id, created_at, finished_at, status, mode, export_id, with_secrets, items, collections, tags, links, attachments, originals, secret_items, bytes, error';
const count = (db: SaveSphereContext['db'], sql: string): number => Number((db.prepare(sql).get() as { n: number | bigint }).n);
const isNodeFsError = (error: unknown): boolean => typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string';
const refuse = (reason: SaveSphereImportRefusal): ImportRefusal => new ImportRefusal(reason);
const normalizedInstant = (value: string): string => new Date(Date.parse(value)).toISOString();

/** The closed reason of anything that stops an import. */
export function classifyImportFailure(error: unknown): SaveSphereImportRefusal {
  if (error instanceof ImportRefusal) return error.reason;
  if (error instanceof VaultPartError) return error.reason === 'malformed' ? 'vault-part-invalid' : 'vault-passphrase-wrong';
  if (error instanceof VaultError) return error.code === 'limit-exceeded' ? 'vault-full' : error.code === 'invalid' ? 'vault-part-invalid' : 'vault-unavailable';
  if (error instanceof BlobHashMismatchError || error instanceof BlobTooLargeError) return 'blob-corrupt';
  if (error instanceof DocError) return error.code === 'doc-too-large' ? 'state-too-large' : error.code === 'invalid-update' ? 'state-invalid' : 'failed';
  // A row the database's own constraints refuse (SQLITE_CONSTRAINT) is a malformed package, not a disk fault.
  if (typeof error === 'object' && error !== null && (Number((error as { errcode?: unknown }).errcode) & 0xff) === 19) return 'structure-invalid';
  if (isNodeFsError(error)) return 'write-failed';
  return 'failed';
}

/** A note state with every wikilink `targetItemId` that names an imported item pointed at the item's new id (merge-as-copies). Block ids and text are untouched. */
export function rewriteWikilinkTargets(state: Uint8Array, idMap: ReadonlyMap<string, string>): Uint8Array {
  const doc = createNoteDoc();
  try {
    Y.applyUpdate(doc, state);
    let changed = false;
    const visit = (container: YContainer): void => {
      container.forEach((child: YNodeChild) => {
        if (!isElement(child)) return;
        if (child.nodeName === WIKILINK_NODE_NAME) {
          const target = child.getAttribute('targetItemId');
          const next = typeof target === 'string' ? idMap.get(target) : undefined;
          if (next !== undefined) { child.setAttribute('targetItemId', next); changed = true; }
        }
        visit(child);
      });
    };
    doc.transact(() => visit(contentFragment(doc)));
    return changed ? Y.encodeStateAsUpdate(doc) : state;
  } finally {
    doc.destroy();
  }
}

/** A canvas state with every card's `item` that names an imported item pointed at the item's new id (merge-as-copies). Element IDs, bindings and everything else are untouched. */
export function rewriteCardTargets(state: Uint8Array, idMap: ReadonlyMap<string, string>): Uint8Array {
  const doc = new Y.Doc({ gc: true });
  try {
    Y.applyUpdate(doc, state);
    let changed = false;
    doc.transact(() => {
      doc.getMap(ELEMENTS_MAP).forEach((entry) => {
        if (!(entry instanceof Y.Map) || entry.get(ENTRY_KEYS.kind) !== 'card') return;
        const data = entry.get(ENTRY_KEYS.data) as Record<string, unknown> | undefined;
        const target = typeof data === 'object' && data !== null ? data.item : undefined;
        const next = typeof target === 'string' ? idMap.get(target) : undefined;
        if (next !== undefined) { entry.set(ENTRY_KEYS.data, { ...data, item: next }); changed = true; }
      });
    });
    return changed ? Y.encodeStateAsUpdate(doc) : state;
  } finally {
    doc.destroy();
  }
}

export function createImportService(ctx: SaveSphereContext, deps: ImportServiceDeps): ImportService {
  const { db } = ctx;
  const maxRetained = deps.maxRetained ?? SAVESPHERE_IMPORT_MAX_RETAINED;
  const derive = deps.deriveKey ?? deriveExportVaultKey;
  let active: Promise<unknown> | null = null;
  /** What the last previews learned about their packages, so the request checks can run before the token is spent. Small and in memory; the token's life is 60 seconds. */
  const previewed = new Map<string, { vaultPresent: boolean; vaultItems: number }>();

  const rowOf = (id: string): JobRow | undefined => db.prepare(`SELECT ${COLUMNS} FROM import_jobs WHERE id = ?`).get(id) as unknown as JobRow | undefined;
  const viewOf = (row: JobRow): SaveSphereImportJob => ({
    id: row.id, status: row.status, mode: row.mode, createdAt: row.created_at, finishedAt: row.finished_at, exportId: row.export_id, items: Number(row.items), collections: Number(row.collections),
    tags: Number(row.tags), links: Number(row.links), attachments: Number(row.attachments), originals: Number(row.originals), includesVault: row.with_secrets === 1, vaultItems: Number(row.secret_items),
    bytes: Number(row.bytes), error: row.error,
  });
  const runningRow = (): boolean => count(db, "SELECT COUNT(*) AS n FROM import_jobs WHERE status = 'running'") > 0;
  const libraryCounts = (): { items: number; collections: number; tags: number } => ({
    items: count(db, 'SELECT COUNT(*) AS n FROM items'), collections: count(db, 'SELECT COUNT(*) AS n FROM collections'), tags: count(db, 'SELECT COUNT(*) AS n FROM tags'),
  });
  const libraryEmpty = (): boolean => { const c = libraryCounts(); return c.items === 0 && c.collections === 0 && c.tags === 0 && count(db, OWN_DEFINITIONS_SQL) === 0; };

  function existingIds(table: 'items' | 'collections' | 'attachments' | 'links', ids: readonly string[]): number {
    let found = 0;
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      found += Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE id IN (${chunk.map(() => '?').join(', ')})`).get(...chunk) as { n: number | bigint }).n);
    }
    return found;
  }

  function audit(event: 'savesphere.import-completed' | 'savesphere.import-refused', actor: { kind: 'owner'; id?: string }, detail: Record<string, string | number | boolean>): void {
    auditEvent(ctx, { event, actor, at: ctx.now(), dedupeKey: `${event}:${ctx.newId()}`, detail });
  }

  /** The upload's finished package: its blob hash and size. */
  function locate(uploadId: string, principal: ImportPrincipal): { sha256: string; size: number } {
    const row = db.prepare('SELECT state, blob_sha256, declared_size, principal_kind, principal_id FROM uploads WHERE id = ?').get(uploadId) as
      { state: string; blob_sha256: string | null; declared_size: number; principal_kind: string; principal_id: string } | undefined;
    // Another principal's upload is indistinguishable from none.
    if (row === undefined || row.principal_kind !== principal.kind || row.principal_id !== principal.id) throw new ImportError('not-found', 'That upload does not exist.');
    if (row.state !== 'complete' || row.blob_sha256 === null) throw new ImportError('upload-not-complete', 'That upload has not finished.');
    const blob = getBlobRow(db, row.blob_sha256);
    if (blob === undefined || blob.state !== 'ok') throw new ImportError('not-found', 'That upload is no longer on this Hub.');
    return { sha256: row.blob_sha256, size: Number(row.declared_size) };
  }

  const digestOf = (sha256: string): string => `savesphere.import/v1|${sha256}`;

  function summaryOf(verified: VerifiedPackage, sha256: string, size: number): Omit<SaveSphereImportSummary, 'action'> {
    const { manifest, structure } = verified;
    const c = manifest.counts;
    const library = libraryCounts();
    const empty = libraryEmpty();
    return {
      exportId: manifest.exportId, createdAt: manifest.createdAt, formatVersion: manifest.version, packageBytes: size, packageSha256: sha256,
      items: c.items, notes: c.notes, files: c.files, trashedItems: c.trashedItems, collections: c.collections, tags: c.tags, links: c.links, attachments: c.attachments,
      originals: verified.originals.length, originalBytes: verified.originalBytes,
      vault: { present: manifest.vault.present, items: manifest.vault.present ? manifest.vault.items : 0, passphraseRequired: manifest.vault.present },
      library: { empty, ...library },
      conflicts: {
        items: existingIds('items', structure.items.map((item) => item.id)), collections: existingIds('collections', structure.collections.map((collection) => collection.id)),
        attachments: existingIds('attachments', structure.attachments.map((attachment) => attachment.id)), links: existingIds('links', structure.links.map((link) => link.id)),
      },
      modes: { intoEmpty: empty, mergeAsCopies: true },
      running: active !== null || runningRow(),
    };
  }

  function recordRefusal(reason: SaveSphereImportRefusal, stage: 'preview' | 'apply', principal: ImportPrincipal | undefined): void {
    commit(ctx, () => audit('savesphere.import-refused', { kind: 'owner', ...(principal === undefined ? {} : { id: principal.id }) }, { reason, stage }));
  }

  // ---- originals: package to blob store, verified, recorded unreferenced -------------------------------------------------------------------------------

  async function storeOriginals(open: () => Promise<Readable>, verified: VerifiedPackage): Promise<void> {
    if (verified.originals.length === 0) return;
    const wanted = new Map(verified.originals.map((original) => [original.path, original]));
    const stored = new Set<string>();
    const stream = await open();
    try {
      for await (const entry of readPackage(() => stream)) {
        const original = wanted.get(entry.path);
        if (original === undefined) continue;
        if (entry.size !== original.bytes) throw refuse('part-damaged');
        const put = await deps.blobs.put(original.bytes === 0 ? new Uint8Array(0) : entry.body, { expectedSha256: original.sha256, maxBytes: original.bytes });
        // Recorded now and unreferenced: until the transaction below adds the attachment's reference the blob is only an orphan the garbage collector would remove.
        recordBlob(db, { sha256: put.sha256, size: put.size, now: ctx.now(), created: put.created });
        stored.add(entry.path);
      }
    } finally {
      stream.destroy();
    }
    if (stored.size !== wanted.size) throw refuse('part-damaged');
  }

  // ---- the one transaction ---------------------------------------------------------------------------------------------------------------------------

  interface Written { items: number; collections: number; tags: number; links: number; attachments: number; originals: number; vaultItems: number }

  function writeLibrary(
    verified: VerifiedPackage, mode: SaveSphereImportMode, caller: VaultCaller, vaultReader: VaultFileReader | undefined, jobId: string, bytes: number,
  ): Written {
    const { structure } = verified;
    const remap = mode === 'merge-as-copies';
    const at = ctx.now();
    const actor = { kind: 'owner' as const, ...(caller.actor.id === undefined ? {} : { id: caller.actor.id }) };
    const newOr = (id: string): string => (remap ? ctx.newId() : id);
    const feed = (kind: Parameters<typeof appendFeed>[1]['kind'], id: string, revision: number): void => { appendFeed(db, { kind, id, op: 'upsert', revision, at, deviceId: null }); };
    let imported = 0;

    // Collections, parents first.
    const collectionMap = new Map<string, string>();
    const byId = new Map(structure.collections.map((collection) => [collection.id, collection]));
    const insertCollection = db.prepare('INSERT INTO collections(id, parent_id, name, sort, trashed_at, revision, created_at, updated_at) VALUES(?, ?, ?, ?, ?, 1, ?, ?)');
    const placeCollection = (collection: ExportCollectionRecord): void => {
      if (collectionMap.has(collection.id)) return;
      if (collection.parentId !== null) placeCollection(byId.get(collection.parentId) as ExportCollectionRecord);
      const id = newOr(collection.id);
      collectionMap.set(collection.id, id);
      insertCollection.run(id, collection.parentId === null ? null : collectionMap.get(collection.parentId)!, collection.name, collection.sort, collection.trashedAt === null ? null : normalizedInstant(collection.trashedAt),
        normalizedInstant(collection.createdAt), normalizedInstant(collection.updatedAt));
      feed('collection', id, 1);
      imported += 1;
    };
    for (const collection of structure.collections) placeCollection(collection);
    const collectionsImported = imported;

    // Tags: an existing tag with the name is reused (merge), never changed.
    const tagIds = new Map<string, string>();
    let tagsCreated = 0;
    const createdTags = new Set<string>();
    const tagIdOf = (name: string, preferred: string | undefined): string => {
      const known = tagIds.get(name);
      if (known !== undefined) return known;
      const found = db.prepare('SELECT id FROM tags WHERE name = ?').get(name) as { id: string } | undefined;
      if (found !== undefined) { tagIds.set(name, found.id); return found.id; }
      const id = preferred === undefined ? ctx.newId() : newOr(preferred);
      db.prepare('INSERT INTO tags(id, name, created_at) VALUES(?, ?, ?)').run(id, name, iso(at));
      feed('tag', id, 0);
      tagIds.set(name, id);
      tagsCreated += 1;
      createdTags.add(id);
      return id;
    };
    for (const tag of structure.tags) tagIdOf(tag.name, tag.id);

    // Items, with their tags and collections; `conflict_of` last (it points at another imported item).
    const itemMap = new Map<string, string>();
    const insertItem = db.prepare(
      `INSERT INTO items(id, type, title, pinned, archived, needs_review, purge_eligible, deleted_edit, trashed_at, revision, created_at, updated_at, created_by_device, conflict_of)
       VALUES(?, ?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?, NULL, NULL)`,
    );
    const insertTag = db.prepare('INSERT OR IGNORE INTO item_tags(item_id, tag_id, added_at) VALUES(?, ?, ?)');
    const insertMember = db.prepare('INSERT OR IGNORE INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)');
    for (const item of structure.items) {
      const id = newOr(item.id);
      itemMap.set(item.id, id);
      const created = normalizedInstant(item.createdAt);
      insertItem.run(id, item.type, item.title, item.pinned ? 1 : 0, item.archived ? 1 : 0, item.needsReview ? 1 : 0, item.deletedEdit ? 1 : 0, item.trashedAt === null ? null : normalizedInstant(item.trashedAt),
        created, normalizedInstant(item.updatedAt));
      feed('item', id, 1);
      for (const name of item.tags) {
        const tagId = tagIdOf(name, undefined);
        if (Number(insertTag.run(id, tagId, created).changes) > 0) feed('item-tag', pairKey(id, tagId), 1);
      }
      for (const collectionId of item.collectionIds) {
        const mapped = collectionMap.get(collectionId)!;
        if (Number(insertMember.run(id, mapped, created).changes) > 0) feed('member', pairKey(id, mapped), 1);
      }
    }
    for (const item of structure.items) {
      if (item.conflictOf !== null) db.prepare('UPDATE items SET conflict_of = ? WHERE id = ?').run(itemMap.get(item.conflictOf)!, itemMap.get(item.id)!);
    }

    // Types, properties, saved searches and views (format 2), with the ids of everything written so far.
    const idMap = new Map<string, string>([...collectionMap, ...itemMap]);
    for (const tag of structure.tags) idMap.set(tag.id, tagIds.get(tag.name)!);
    const attachmentMap = new Map(structure.attachments.map((attachment) => [attachment.id, newOr(attachment.id)]));
    for (const [from, to] of attachmentMap) idMap.set(from, to);
    const records = createRecordsWriter({ ctx, records: structure.records, remap, idMap, at });
    records.writeDefinitions();
    records.writeGuestTypedLinks();

    // Links (before the documents, so the materializer finds each wikilink's row and keeps it).
    const insertLink = db.prepare(
      'INSERT INTO links(id, from_item_id, from_block_id, to_item_id, to_block_id, target_text, kind, label, source, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const link of structure.links) {
      const id = newOr(link.id);
      // A relation link names its property in `target_text`.
      const targetText = link.kind === 'property' && link.targetText !== null ? idMap.get(link.targetText) ?? link.targetText : link.targetText;
      insertLink.run(id, itemMap.get(link.fromItemId)!, link.fromBlockId, link.toItemId === null ? null : itemMap.get(link.toItemId)!, link.toBlockId, targetText, link.kind, link.label, link.source,
        normalizedInstant(link.createdAt));
      feed('link', id, 0);
    }

    // Attachments and their blob references (the blobs are already stored and recorded).
    const insertAttachment = db.prepare(
      `INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, trashed_at, revision, created_at, created_by_device) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL)`,
    );
    for (const attachment of structure.attachments) {
      const id = attachmentMap.get(attachment.id)!;
      insertAttachment.run(id, itemMap.get(attachment.itemId)!, attachment.sha256, attachment.name, attachment.mediaType, attachment.size, attachment.role,
        attachment.trashedAt === null ? null : normalizedInstant(attachment.trashedAt), normalizedInstant(attachment.createdAt));
      addBlobRef(db, { sha256: attachment.sha256, ownerKind: 'attachment', ownerId: id, now: at });
      feed('attachment', id, 1);
    }

    // The notes' exact states, then the passages, links and full-text index they derive.
    const canvasIds: string[] = [];
    for (const item of structure.items) {
      if (item.statePath === null) continue;
      const id = itemMap.get(item.id)!;
      let state: Uint8Array = new Uint8Array(readFileSync(verified.stateFiles.get(item.id) as string));
      if (item.type === 'canvas') {
        // A canvas (Milestone 990): the exact `canvas` document, with each card's item ID pointed at the imported item when the IDs were remapped; nothing to materialize.
        if (remap) state = rewriteCardTargets(state, itemMap);
        deps.docs.importDoc({ itemId: id, docId: canvasDocId(id) }, state, at);
        canvasIds.push(id);
        continue;
      }
      if (remap) state = rewriteWikilinkTargets(state, itemMap);
      deps.docs.importDoc(id, state, at);
      deps.docs.materializer.run(id);
    }
    // The card links of the imported canvases (Milestone 993, PD-234), once every item exists: the exported card links are kept, and a card whose target did not come over makes none.
    for (const id of canvasIds) deps.docs.canvasCards.run(id);

    records.writeItemData();

    // PDF annotation layers: each row, then its exact state, then the passages rebuilt from it.
    const annotated = new Set<string>();
    records.writeLayers().forEach((layer, row) => {
      const file = verified.layerFiles.get(row);
      if (file === undefined) return;
      deps.docs.importDoc(layer, new Uint8Array(readFileSync(file)), at);
      annotated.add(layer.itemId);
    });
    for (const itemId of annotated) deps.docs.annotations.run(itemId);
    records.writeCommentsAndGuestMarks([...itemMap.values()], createdTags);

    let vaultItems = 0;
    if (vaultReader !== undefined && deps.vault !== undefined) {
      vaultItems = deps.vault.importItems(caller, vaultReader.items(), { keepIds: !remap }).ids.length;
    }

    const written: Written = {
      items: structure.items.length, collections: collectionsImported, tags: tagsCreated, links: structure.links.length, attachments: structure.attachments.length,
      originals: verified.originals.length, vaultItems,
    };
    deps.hooks?.inTransaction?.();
    db.prepare(
      "UPDATE import_jobs SET status = 'complete', finished_at = ?, items = ?, collections = ?, tags = ?, links = ?, attachments = ?, originals = ?, with_secrets = ?, secret_items = ?, error = NULL WHERE id = ?",
    ).run(iso(ctx.now()), written.items, written.collections, written.tags, written.links, written.attachments, written.originals, vaultItems > 0 ? 1 : 0, vaultItems, jobId);
    audit('savesphere.import-completed', actor, {
      importId: jobId, mode, items: written.items, collections: written.collections, tags: written.tags, links: written.links, attachments: written.attachments, originals: written.originals,
      vaultItems, bytes,
    });
    return written;
  }

  // ---- the run ---------------------------------------------------------------------------------------------------------------------------------------

  async function run(id: string, request: ImportRequest, mode: SaveSphereImportMode, caller: VaultCaller, principal: ImportPrincipal, pkg: { sha256: string; size: number }): Promise<SaveSphereImportJob> {
    const workDir = path.join(deps.importsDir, `.work-${id}`);
    let vaultReader: VaultFileReader | undefined;
    let verified: VerifiedPackage;
    try {
      mkdirSync(workDir, { recursive: true, mode: 0o700 });
      const open = (): Promise<Readable> => deps.blobs.open(pkg.sha256);

      verified = await verifyPackage(open, { workDir, limits: deps.limits ?? {} });
      db.prepare('UPDATE import_jobs SET export_id = ? WHERE id = ?').run(verified.manifest.exportId.slice(0, 64), id);
      await deps.hooks?.afterVerify?.();

      const { vault } = verified.manifest;
      if (vault.present && request.skipVault !== true) {
        if (request.exportPassphrase === undefined || request.exportPassphrase.length === 0) throw refuse('vault-passphrase-required');
        if (deps.vault === undefined) throw refuse('vault-unavailable');
        deps.vault.checkImportAllowed(caller, vault.items);
        vaultReader = await openVaultFile({ file: verified.vaultFile as string, exportId: verified.manifest.exportId, passphrase: request.exportPassphrase, kdf: vault.kdf, derive });
        if (vaultReader.count !== vault.items) throw refuse('vault-part-invalid');
        // Every frame is authenticated and every item validated here, before anything is written.
        vaultReader.verify((item) => deps.vault!.validateImportItem(item));
      }
      if (mode === 'into-empty' && !libraryEmpty()) throw refuse('library-not-empty');

      await storeOriginals(open, verified);

      let released: string[] = [];
      try {
        commit(ctx, () => {
          if (mode === 'into-empty' && !libraryEmpty()) throw refuse('library-not-empty');
          const written = writeLibrary(verified!, mode, caller, vaultReader, id, pkg.size);
          // The import succeeded: the uploaded package is released with it.
          released = releaseCompletedUploads(db, { sha256: pkg.sha256 }, ctx.now());
          return written;
        });
      } catch (error) {
        // The rows rolled back; the document cache and the vault's in-memory index may still hold what the transaction made.
        for (const item of verified.structure.items) deps.docs.evict(item.id);
        if (vaultReader !== undefined && deps.vault !== undefined) { try { deps.vault.lock({ kind: 'owner', ...(caller.actor.id === undefined ? {} : { id: caller.actor.id }) }, 'manual'); } catch { /* already locked */ } }
        throw error;
      }
      try { deps.afterImport?.(); } catch { /* the import is committed; the derived values are recomputed by their own job */ }
      try { await deps.sweepBlobs?.(released); } catch { /* the import is committed; the upload expiry job sweeps it again */ }
    } catch (error) {
      const reason = classifyImportFailure(error);
      db.prepare("UPDATE import_jobs SET status = 'failed', finished_at = ?, error = ? WHERE id = ? AND status = 'running'").run(iso(ctx.now()), reason, id);
      try { recordRefusal(reason, 'apply', principal); } catch { /* the job row already says it */ }
    } finally {
      vaultReader?.close();
      rmSync(workDir, { recursive: true, force: true });
      trimRetained();
    }
    return viewOf(rowOf(id) as JobRow);
  }

  function trimRetained(): void {
    const rows = db.prepare("SELECT id FROM import_jobs WHERE status != 'running' ORDER BY created_at DESC, id DESC").all() as unknown as Array<{ id: string }>;
    for (const row of rows.slice(maxRetained)) db.prepare('DELETE FROM import_jobs WHERE id = ?').run(row.id);
  }

  function modeOf(request: ImportRequest): SaveSphereImportMode { return request.mode ?? 'into-empty'; }

  function precheck(request: ImportRequest, caller: VaultCaller, principal: ImportPrincipal): void {
    if (request.skipVault === true && request.exportPassphrase !== undefined) throw new ImportError('passphrase-unexpected', 'Skipping the vault does not take an export passphrase.');
    const pkg = locate(request.uploadId, principal);
    if (modeOf(request) === 'into-empty' && !libraryEmpty()) throw new ImportError('library-not-empty', IMPORT_REFUSAL_MESSAGES['library-not-empty'], 'library-not-empty');
    const known = previewed.get(pkg.sha256);
    if (known === undefined) return;
    if (!known.vaultPresent) {
      if (request.exportPassphrase !== undefined) throw new ImportError('passphrase-unexpected', 'This package holds no vault, so there is no export passphrase to give.');
      return;
    }
    if (request.skipVault === true) return;
    if (request.exportPassphrase === undefined || request.exportPassphrase.length === 0) throw new ImportError('passphrase-required', IMPORT_REFUSAL_MESSAGES['vault-passphrase-required'], 'vault-passphrase-required');
    if (deps.vault === undefined) throw new VaultError('no-vault', 'There is no vault yet.');
    deps.vault.checkImportAllowed(caller, known.vaultItems);
  }

  return {
    async preview(uploadId, principal) {
      const pkg = locate(uploadId, principal);
      try {
        const verified = await verifyPackage(() => deps.blobs.open(pkg.sha256), { limits: deps.limits ?? {} });
        previewed.set(pkg.sha256, { vaultPresent: verified.manifest.vault.present, vaultItems: verified.manifest.vault.present ? verified.manifest.vault.items : 0 });
        while (previewed.size > 8) previewed.delete(previewed.keys().next().value as string);
        return { summary: summaryOf(verified, pkg.sha256, pkg.size), digest: digestOf(pkg.sha256) };
      } catch (error) {
        const reason = classifyImportFailure(error);
        if (reason === 'write-failed' || reason === 'failed') throw error;
        recordRefusal(reason, 'preview', principal);
        throw new ImportError('refused', IMPORT_REFUSAL_MESSAGES[reason], reason);
      }
    },

    digestFor: (uploadId, principal) => digestOf(locate(uploadId, principal).sha256),

    precheck,

    start(request, caller, principal) {
      if (active !== null || runningRow()) throw new ImportError('in-progress', 'An import is already running. Wait for it to finish.');
      precheck(request, caller, principal);
      const pkg = locate(request.uploadId, principal);
      const mode = modeOf(request);
      const id = ctx.newId();
      db.prepare("INSERT INTO import_jobs(id, created_at, status, mode, bytes) VALUES(?, ?, 'running', ?, ?)").run(id, iso(ctx.now()), mode, pkg.size);
      mkdirSync(deps.importsDir, { recursive: true, mode: 0o700 });
      const done = run(id, request, mode, caller, principal, pkg);
      active = done;
      void done.finally(() => { if (active === done) active = null; });
      return { job: viewOf(rowOf(id) as JobRow), done };
    },

    list: () => (db.prepare(`SELECT ${COLUMNS} FROM import_jobs ORDER BY created_at DESC, id DESC`).all() as unknown as JobRow[]).map(viewOf),

    get(id) {
      const row = rowOf(id);
      return row === undefined ? undefined : viewOf(row);
    },

    recover() {
      const result = db.prepare("UPDATE import_jobs SET status = 'failed', finished_at = ?, error = 'interrupted' WHERE status = 'running'").run(iso(ctx.now()));
      if (existsSync(deps.importsDir)) for (const name of readdirSync(deps.importsDir)) if (name.startsWith('.work-')) rmSync(path.join(deps.importsDir, name), { recursive: true, force: true });
      return { failed: Number(result.changes) };
    },

    async idle() {
      while (active !== null) await active.catch(() => undefined);
    },
  };
}
