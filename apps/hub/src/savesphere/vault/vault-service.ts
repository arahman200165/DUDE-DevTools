import { createHash } from 'node:crypto';
import { setImmediate as yieldToHub } from 'node:timers/promises';
import { SAVESPHERE_VAULT_FILES_PER_ITEM, SAVESPHERE_VAULT_FILE_CHUNK_BYTES, SAVESPHERE_VAULT_FILE_DELETE_ACTION, saveSphereVaultFileChunkCount } from '@dude-devtools/contracts/hub';
import { STEP_UP_WINDOW_MS } from '../../auth/sessions.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import { auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import {
  VaultCryptoError, VAULT_FORMAT_VERSION, aadFor, deriveRecoveryWrapKey, generateDataKey, generateMachineKey, generateRecoveryKey, generateSalt, makeKeyCheck, open,
  parseRecoveryKey, seal, unwrapKey, verifyKeyCheck, wrapKey, zero,
} from './crypto.js';
import { checkFileMeta, insertFile, openFile, readChunk, readChunks, rewrapFileKeys, sha256Of, writeChunk } from './vault-files.js';
import type { VaultFileRow } from './vault-files.js';
import type { VaultMachineKeyStore } from './machine-key.js';
import {
  VAULT_DEFAULT_IDLE_MS, VAULT_DESTROY_ACTION, VAULT_DESTROY_CONSEQUENCE_CLASS, VAULT_FIELDS, VAULT_FIELD_MAX_BYTES, VAULT_ITEM_MAX_BYTES, VAULT_ITEM_TYPES, VAULT_MAX_ITEMS, VAULT_NOTE_BODY_MAX_BYTES,
  VAULT_REVISION_LIMIT, VAULT_SEARCHABLE_FIELDS, VAULT_SEARCH_LIMIT, VAULT_TITLE_MAX_CHARS, VaultError,
} from './vault-types.js';
import type {
  VaultCaller, VaultCreated, VaultDestroyPreview, VaultDestroyed, VaultExportedItem, VaultFileMeta, VaultFileSource, VaultFileSummary, VaultImportItem, VaultItem, VaultItemInput, VaultItemSummary, VaultItemType, VaultItemUpdate, VaultRevisionSummary,
  VaultRotated, VaultState, VaultStatus, VaultStepUpProof, VaultUpdateResult,
} from './vault-types.js';

/**
 * The vault service (32-SS2, Milestone 882, PD-156, PD-175, PD-176): the Hub-side core of the personal vault. It has no HTTP surface (the routes are Milestone 883)
 * and no logger; nothing in it ever writes a title, a field value or a key anywhere but the encrypted rows below.
 *
 * Keys. One random 256-bit data key encrypts every item, title and revision (`crypto.ts`). It exists in two wraps: the PRIMARY wrap (`vault_primary_wrap`, sealed by
 * the machine key in the Hub secret store; scrubbed from backups) and the RECOVERY wrap (`vault_header`, sealed by a key derived from the one-time printable
 * recovery key; kept in backups). While the vault is unlocked the data key lives in this process in one `Uint8Array`, which `lock` (manual, idle or shutdown)
 * zeroes together with the in-memory search index. JavaScript strings cannot be zeroed, so the decrypted titles and search text of the index become garbage
 * collectable at lock but are not scrubbed: code running as the Hub service account can read an unlocked vault (PD-175 threat note).
 *
 * Opening. `unlock` and `unlockWithRecovery` need a step-up proof from the caller (the route builds it from the owner session). A missing or unreadable primary wrap
 * (a restore on another machine, a replaced DPAPI profile) is `recovery-required`; the recovery key opens the header's wrap, then the data key is re-wrapped under
 * this machine's new key. Every successful operation refreshes the idle clock; once `idleMs` (default five minutes) pass, the next call (or `expireIfIdle`, which the
 * Hub's timer calls) locks the vault and an operation then fails with `locked`.
 *
 * Content. An item is two encrypted records (title and body, the body being the JSON of its fields) with the item id and revision as associated data, edited
 * last-writer-wins: each update stores the previous state in `vault_revisions` (the most recent ten are kept) and bumps `revision`. Trash and restore only flip
 * `trashed_at`. Nothing here touches `change_feed`, the full-text index or the document store: the vault tables have no triggers and no feed row (specs assert it).
 *
 * Audit rows carry identifiers, counts and field NAMES only (`savesphere.vault-*`); `copySecret` records the item id and the field name, never the value.
 *
 * Destroy is the Destructive-Action Contract (consequence class `database-write` and `filesystem-write`): `previewDestroy` changes nothing and issues a single-use
 * 60-second token bound to the session and to the exact contents; `applyDestroy` needs step-up and that token, then deletes every vault row and the machine key.
 */
export interface VaultServiceDeps {
  machineKeys: VaultMachineKeyStore;
  /** Idle time before an unlocked vault locks itself (default five minutes). */
  idleMs?: number;
  /** The destroy token store (default: a private one). */
  confirmations?: ConfirmationStore;
}

export interface VaultService {
  /** Where the vault is and how big it is. Counts only; never decrypts. Applies the idle lock first. */
  status(): VaultStatus;
  /** Makes the vault: needs step-up. Returns the recovery key ONCE and leaves the vault unlocked. */
  create(caller: VaultCaller): VaultCreated;
  /** Opens with the machine-bound wrap: needs step-up. A missing or unreadable wrap throws `recovery-required`. */
  unlock(caller: VaultCaller): VaultStatus;
  /** Opens with the recovery key and re-wraps the data key under this machine: needs step-up. A mistyped key is `invalid-recovery-key`. */
  unlockWithRecovery(caller: VaultCaller, recoveryKey: string): VaultStatus;
  /** Zeroes the key and the index. Returns false when it was already locked. */
  lock(actor: SaveSphereActor, reason?: 'manual' | 'idle' | 'shutdown'): boolean;
  /** Locks an unlocked vault whose idle time has run out; returns true when it did. The Hub's timer calls this. */
  expireIfIdle(): boolean;
  isUnlocked(): boolean;
  createItem(actor: SaveSphereActor, input: VaultItemInput): VaultItem;
  getItem(actor: SaveSphereActor, id: string): VaultItem;
  /** Titles and metadata from the in-memory index; never fields. Trashed items only with `trashed`. */
  listItems(options?: { trashed?: boolean }): VaultItemSummary[];
  /**
   * Hands every item, live and trashed, decrypted, to `visit` one at a time and synchronously (Milestone 885, PD-178): the complete export seals each one under the export
   * passphrase before it returns, so a plaintext item is never held beyond one call and never written anywhere. Needs step-up AND an unlocked vault, checked before the
   * first item is read, and refuses (`invalid`) an item that cannot be decrypted rather than skipping it. Audits nothing itself: the export service records the export.
   */
  readAllForExport(caller: VaultCaller, visit: (item: VaultExportedItem) => void): { items: number };
  /** The precondition of `readAllForExport` without reading anything: step-up, then an unlocked vault (`locked`, `no-vault`). Returns how many items (live and trashed) it would hand over. */
  checkExportAllowed(caller: VaultCaller): { items: number };
  /** The precondition of `importItems`: step-up, an unlocked vault and room for `count` more items (`limit-exceeded`). Reads and writes nothing. Returns how many items the vault holds now. */
  checkImportAllowed(caller: VaultCaller, count: number): { items: number };
  /** Throws `VaultError` (`invalid`, `limit-exceeded`) when `item` could not be stored: the same title, field and size rules as `createItem`. Pure; touches no state. */
  validateImportItem(item: VaultImportItem): void;
  /**
   * Adds items from an export package (Milestone 886, PD-178, PD-179), one at a time from `source` (the package's frames are decrypted lazily, so plaintext is never held
   * beyond one item), each sealed under THIS vault's data key at revision 1 with its own timestamps and trash flag. Needs step-up and an unlocked vault and refuses past
   * `VAULT_MAX_ITEMS`. An item keeps its id when `keepIds` is true and no item here has it, else gets a new one. Every row is written in the caller's transaction (the import
   * wraps the library part and this in ONE), so a throw writes nothing; the in-memory index is updated per item, and the import locks the vault again if its own transaction
   * fails afterwards. Audits nothing: the import service records the import. Returns the ids it stored, in order.
   */
  importItems(caller: VaultCaller, source: Iterable<VaultImportItem>, options: { keepIds: boolean }): { ids: string[] };
  updateItem(actor: SaveSphereActor, id: string, update: VaultItemUpdate): VaultUpdateResult;
  trashItem(actor: SaveSphereActor, id: string): VaultItemSummary;
  restoreItem(actor: SaveSphereActor, id: string): VaultItemSummary;
  listRevisions(id: string): VaultRevisionSummary[];
  /** One earlier state of an item, decrypted. */
  getRevision(actor: SaveSphereActor, id: string, revision: number): VaultItem;
  /**
   * Encrypted files of an item (Milestone 1088). All need an unlocked vault. A file is begun, sent chunk by chunk and completed; only a completed file is listed or read.
   * Deleting is permanent: a preview issues a single-use token and both steps need step-up.
   */
  beginFile(actor: SaveSphereActor, itemId: string, meta: VaultFileMeta): { fileId: string; chunkBytes: number; chunkCount: number };
  putFileChunk(actor: SaveSphereActor, itemId: string, fileId: string, index: number, bytes: Uint8Array): void;
  completeFile(actor: SaveSphereActor, itemId: string, fileId: string): VaultFileSummary;
  listFiles(itemId: string): VaultFileSummary[];
  getFileChunk(actor: SaveSphereActor, itemId: string, fileId: string, index: number): Uint8Array;
  previewFileDelete(caller: VaultCaller, itemId: string, fileId: string): { fileId: string; name: string; size: number; confirmToken: string; expiresAt: string };
  applyFileDelete(caller: VaultCaller, itemId: string, fileId: string, confirmToken: string): void;
  /**
   * The move into the vault: encrypts a file for an item that does not exist yet, reads it all back and returns the SHA-256 of what was read. It is not the item's until
   * `attachStaged`, which runs inside the move's transaction; `discardStaged` removes it, `sweepStaged` removes what an interrupted move left.
   */
  stageFile(caller: VaultCaller, itemId: string, meta: VaultFileMeta, source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<{ id: string; sha256: string }>;
  attachStaged(itemId: string, fileIds: readonly string[]): void;
  discardStaged(fileIds: readonly string[]): void;
  sweepStaged(): void;
  /** Substring search over titles and non-secret fields, in memory, live items only unless `trashed`. */
  search(query: string, options?: { trashed?: boolean; limit?: number }): VaultItemSummary[];
  /** The value of one named field, for the owner's clipboard. Audits the item id and the field NAME. */
  copySecret(actor: SaveSphereActor, id: string, field: string): { value: string };
  /** New data key, every item and revision re-encrypted in one transaction, new recovery key (returned once). Needs step-up and an unlocked vault. */
  rotate(caller: VaultCaller): VaultRotated;
  /** Read-only preview of destroying the vault: needs step-up; does not need it to be unlocked. */
  previewDestroy(caller: VaultCaller): VaultDestroyPreview;
  /** Deletes the vault: needs step-up and the preview's token. */
  applyDestroy(caller: VaultCaller, confirmToken: string): VaultDestroyed;
  /** Locks silently (Hub shutdown). */
  dispose(): void;
  /** Starts the interval that calls `expireIfIdle`; returns the stop function. Not started by default so a spec's fake clock is the only clock. */
  startIdleWatch(intervalMs?: number): () => void;
}

interface HeaderRow {
  version: number;
  kdf: string;
  recovery_salt: Uint8Array;
  recovery_wrap: Uint8Array;
  key_check: Uint8Array;
  created_at: string;
  rotated_at: string | null;
}

interface ItemRow {
  id: string;
  type: VaultItemType;
  revision: number;
  title_nonce: Uint8Array;
  title_ciphertext: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  created_at: string;
  updated_at: string;
  trashed_at: string | null;
}

interface RevisionRow {
  item_id: string;
  revision: number;
  title_nonce: Uint8Array;
  title_ciphertext: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  created_at: string;
}

interface IndexEntry extends VaultItemSummary {
  /** Lower-cased title and searchable fields; in memory only, dropped at lock. */
  haystack: string;
  unreadable: boolean;
}

interface Session {
  key: Uint8Array;
  index: Map<string, IndexEntry>;
  lastActivity: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const fold = (text: string): string => text.normalize('NFKC').toLowerCase();
const DESTROY_DIGEST_VERSION = 'savesphere.vault-destroy/v1';

export function createVaultService(ctx: SaveSphereContext, deps: VaultServiceDeps): VaultService {
  const { db } = ctx;
  const idleMs = deps.idleMs ?? VAULT_DEFAULT_IDLE_MS;
  const confirmations = deps.confirmations ?? new ConfirmationStore();
  let session: Session | null = null;

  // ---- reads -------------------------------------------------------------------------------------------------------------------------------------------

  const headerRow = (): HeaderRow | undefined => db.prepare('SELECT version, kdf, recovery_salt, recovery_wrap, key_check, created_at, rotated_at FROM vault_header WHERE id = 1').get() as unknown as HeaderRow | undefined;
  const primaryWrap = (): Uint8Array | undefined => (db.prepare('SELECT wrap FROM vault_primary_wrap WHERE id = 1').get() as { wrap: Uint8Array } | undefined)?.wrap;
  const countOf = (sql: string): number => Number((db.prepare(sql).get() as { n: number | bigint }).n);
  const itemRow = (id: string): ItemRow | undefined => db.prepare('SELECT * FROM vault_items WHERE id = ?').get(id) as unknown as ItemRow | undefined;
  const fileRows = (itemId: string): VaultFileRow[] => db.prepare("SELECT * FROM vault_files WHERE item_id = ? AND state = 'ready' ORDER BY created_at, id").all(itemId) as unknown as VaultFileRow[];
  /** Files being encrypted for a move now: the sweep leaves them alone. */
  const staging = new Set<string>();

  /** An item's file row in the given state, or `not-found`. */
  function fileRow(itemId: string, fileId: string, state: VaultFileRow['state']): VaultFileRow {
    const row = db.prepare('SELECT * FROM vault_files WHERE id = ? AND item_id = ? AND state = ?').get(fileId, itemId, state) as unknown as VaultFileRow | undefined;
    if (row === undefined) throw new VaultError('not-found', 'That vault file does not exist.');
    return row;
  }

  const fileSummary = (row: VaultFileRow, meta: VaultFileMeta): VaultFileSummary => ({ id: row.id, ...meta, chunkCount: saveSphereVaultFileChunkCount(meta.size), createdAt: row.created_at });

  /** The item's files as lazy plaintext, for the export. */
  function fileSources(key: Uint8Array, itemId: string): VaultFileSource[] {
    return fileRows(itemId).map((row) => {
      const { fileKey, meta } = openFile(key, row, itemId);
      return { ...meta, chunks: { [Symbol.iterator]: () => readChunks(db, fileKey, row.id, meta.size) } };
    });
  }

  /** Stores an imported item's files, inside the caller's transaction. */
  function importFiles(key: Uint8Array, itemId: string, files: readonly VaultFileSource[]): void {
    if (files.length > SAVESPHERE_VAULT_FILES_PER_ITEM) throw new VaultError('limit-exceeded', `A vault item holds at most ${SAVESPHERE_VAULT_FILES_PER_ITEM} files.`);
    for (const file of files) {
      const id = ctx.newId();
      const fileKey = insertFile(db, key, { id, aadItemId: itemId, rowItemId: itemId, state: 'ready', meta: file, at: iso(ctx.now()) });
      let index = 0;
      for (const chunk of file.chunks) writeChunk(db, fileKey, id, file.size, index++, chunk);
      zero(fileKey);
      if (index !== saveSphereVaultFileChunkCount(file.size)) throw new VaultError('invalid', 'A file of the item is incomplete.');
    }
  }

  const stateOf = (): VaultState => {
    if (headerRow() === undefined) return 'none';
    if (session !== null) return 'unlocked';
    return primaryWrap() === undefined || !deps.machineKeys.exists() ? 'recovery-required' : 'locked';
  };

  // ---- guards ------------------------------------------------------------------------------------------------------------------------------------------

  function requireStepUp(caller: VaultCaller): VaultStepUpProof {
    const proof = caller.stepUp;
    const now = ctx.now();
    if (
      proof === undefined || proof.kind !== 'step-up' || typeof proof.bindingId !== 'string' || proof.bindingId.length === 0
      || !Number.isFinite(proof.verifiedAt) || proof.verifiedAt > now + 1000 || now - proof.verifiedAt >= STEP_UP_WINDOW_MS
    ) {
      throw new VaultError('step-up-required', 'Confirm your password again to use the vault.');
    }
    return proof;
  }

  function expireIfIdle(): boolean {
    if (session === null || ctx.now() - session.lastActivity < idleMs) return false;
    wipe();
    commit(ctx, () => auditEvent(ctx, {
      event: 'savesphere.vault-locked', actor: { kind: 'system' }, at: ctx.now(), dedupeKey: `vault.locked:${ctx.newId()}`, detail: { reason: 'idle' },
    }));
    return true;
  }

  /** The unlocked session after the idle check, or `locked`. */
  function unlocked(): Session {
    expireIfIdle();
    if (session === null) {
      if (headerRow() === undefined) throw new VaultError('no-vault', 'There is no vault yet.');
      throw new VaultError('locked', 'The vault is locked.');
    }
    return session;
  }

  const touch = (): void => { if (session !== null) session.lastActivity = ctx.now(); };

  function wipe(): void {
    if (session === null) return;
    zero(session.key);
    session.index.clear();
    session = null;
  }

  // ---- item encoding -----------------------------------------------------------------------------------------------------------------------------------

  function checkTitle(title: unknown): string {
    if (typeof title !== 'string') throw new VaultError('invalid', 'An item needs a title.');
    const trimmed = title.trim();
    if (trimmed.length === 0 || [...trimmed].length > VAULT_TITLE_MAX_CHARS) throw new VaultError('invalid', `A title is 1 to ${VAULT_TITLE_MAX_CHARS} characters.`);
    return trimmed;
  }

  function checkFields(type: VaultItemType, fields: unknown): Record<string, string> {
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) throw new VaultError('invalid', 'The item fields must be an object.');
    const allowed = VAULT_FIELDS[type];
    const out: Record<string, string> = {};
    let total = 0;
    for (const [name, value] of Object.entries(fields as Record<string, unknown>)) {
      if (!allowed.includes(name)) throw new VaultError('invalid', `This item type has no field named "${name.slice(0, 40)}".`);
      if (typeof value !== 'string') throw new VaultError('invalid', `The field "${name}" must be text.`);
      const bytes = encoder.encode(value).length;
      const max = type === 'secure-note' && name === 'body' ? VAULT_NOTE_BODY_MAX_BYTES : VAULT_FIELD_MAX_BYTES;
      if (bytes > max) throw new VaultError('limit-exceeded', `The field "${name}" is longer than ${max} bytes.`);
      total += bytes;
      out[name] = value;
    }
    if (total > VAULT_ITEM_MAX_BYTES) throw new VaultError('limit-exceeded', `An item is at most ${VAULT_ITEM_MAX_BYTES} bytes.`);
    for (const name of allowed) out[name] ??= '';
    return out;
  }

  function encryptRecord(key: Uint8Array, id: string, revision: number, title: string, fields: Record<string, string>) {
    const titleBytes = encoder.encode(title);
    const bodyBytes = encoder.encode(JSON.stringify(fields));
    try {
      const sealedTitle = seal(key, titleBytes, aadFor('title', id, revision));
      const sealedBody = seal(key, bodyBytes, aadFor('body', id, revision));
      return { titleNonce: sealedTitle.nonce, titleCiphertext: sealedTitle.ciphertext, nonce: sealedBody.nonce, ciphertext: sealedBody.ciphertext };
    } finally {
      zero(titleBytes, bodyBytes);
    }
  }

  function decryptRecord(key: Uint8Array, row: Pick<ItemRow, 'title_nonce' | 'title_ciphertext' | 'nonce' | 'ciphertext'>, id: string, revision: number): { title: string; fields: Record<string, string> } {
    const titleBytes = open(key, row.title_nonce, row.title_ciphertext, aadFor('title', id, revision));
    const bodyBytes = open(key, row.nonce, row.ciphertext, aadFor('body', id, revision));
    try {
      const fields: unknown = JSON.parse(decoder.decode(bodyBytes));
      if (typeof fields !== 'object' || fields === null || Array.isArray(fields) || Object.values(fields).some((v) => typeof v !== 'string')) throw new VaultCryptoError('malformed');
      return { title: decoder.decode(titleBytes), fields: fields as Record<string, string> };
    } catch (error) {
      throw error instanceof VaultCryptoError ? error : new VaultCryptoError('malformed');
    } finally {
      zero(titleBytes, bodyBytes);
    }
  }

  const summaryOf = (row: ItemRow, title: string): VaultItemSummary => ({
    id: row.id, type: row.type, title, revision: Number(row.revision), createdAt: row.created_at, updatedAt: row.updated_at, trashedAt: row.trashed_at,
  });

  const summaryOfEntry = (e: IndexEntry): VaultItemSummary => ({ id: e.id, type: e.type, title: e.title, revision: e.revision, createdAt: e.createdAt, updatedAt: e.updatedAt, trashedAt: e.trashedAt });

  function indexEntry(row: ItemRow, title: string, fields: Record<string, string>): IndexEntry {
    const searchable = VAULT_SEARCHABLE_FIELDS[row.type].map((name) => fields[name] ?? '');
    return { ...summaryOf(row, title), haystack: fold([title, ...searchable].join('\n')), unreadable: false };
  }

  function buildIndex(key: Uint8Array): { index: Map<string, IndexEntry>; unreadable: number } {
    const index = new Map<string, IndexEntry>();
    let unreadable = 0;
    for (const row of db.prepare('SELECT * FROM vault_items ORDER BY updated_at DESC, id').all() as unknown as ItemRow[]) {
      try {
        const { title, fields } = decryptRecord(key, row, row.id, Number(row.revision));
        index.set(row.id, indexEntry(row, title, fields));
      } catch {
        unreadable += 1;
        index.set(row.id, { ...summaryOf(row, '(unreadable item)'), haystack: '', unreadable: true });
      }
    }
    return { index, unreadable };
  }

  const viewOf = (row: ItemRow, key: Uint8Array): VaultItem => {
    let decrypted: { title: string; fields: Record<string, string> };
    try {
      decrypted = decryptRecord(key, row, row.id, Number(row.revision));
    } catch {
      throw new VaultError('invalid', 'This item could not be decrypted.');
    }
    return { ...summaryOf(row, decrypted.title), fields: decrypted.fields };
  };

  // ---- opening -----------------------------------------------------------------------------------------------------------------------------------------

  function statusNow(): VaultStatus {
    const header = headerRow();
    const items = header === undefined ? 0 : countOf('SELECT COUNT(*) AS n FROM vault_items WHERE trashed_at IS NULL');
    return {
      state: stateOf(),
      version: header === undefined ? null : Number(header.version),
      createdAt: header?.created_at ?? null,
      rotatedAt: header?.rotated_at ?? null,
      items,
      trashed: header === undefined ? 0 : countOf('SELECT COUNT(*) AS n FROM vault_items WHERE trashed_at IS NOT NULL'),
      revisions: header === undefined ? 0 : countOf('SELECT COUNT(*) AS n FROM vault_revisions'),
      idleTimeoutMs: idleMs,
      autoLockAt: session === null ? null : iso(session.lastActivity + idleMs),
    };
  }

  function auditFailure(caller: VaultCaller, reason: string): void {
    commit(ctx, () => auditEvent(ctx, {
      event: 'savesphere.vault-unlock-failed', actor: caller.actor, at: ctx.now(), dedupeKey: `vault.unlock-failed:${ctx.newId()}`, detail: { reason },
    }));
  }

  /** Verifies the key against the header's key check, builds the index and starts the session. The key is zeroed on failure. */
  function startSession(key: Uint8Array, header: HeaderRow): { unreadable: number } {
    if (!verifyKeyCheck(key, header.key_check)) {
      zero(key);
      throw new VaultCryptoError('authentication-failed');
    }
    const { index, unreadable } = buildIndex(key);
    session = { key, index, lastActivity: ctx.now() };
    return { unreadable };
  }

  function writePrimaryWrap(dataKey: Uint8Array, machineKey: Uint8Array): void {
    const wrap = wrapKey(machineKey, dataKey, 'wrap-primary');
    db.prepare('INSERT INTO vault_primary_wrap(id, wrap, created_at) VALUES(1, ?, ?) ON CONFLICT(id) DO UPDATE SET wrap = excluded.wrap, created_at = excluded.created_at').run(wrap, iso(ctx.now()));
  }

  const failedUnlock = (caller: VaultCaller, reason: string, code: 'recovery-required' | 'invalid-recovery-key', message: string): never => {
    auditFailure(caller, reason);
    throw new VaultError(code, message);
  };

  // ---- the service -------------------------------------------------------------------------------------------------------------------------------------

  const service: VaultService = {
    status() {
      expireIfIdle();
      return statusNow();
    },

    create(caller) {
      requireStepUp(caller);
      if (headerRow() !== undefined) throw new VaultError('exists', 'The vault already exists.');
      const dataKey = generateDataKey();
      const machineKey = generateMachineKey();
      const recovery = generateRecoveryKey();
      const salt = generateSalt();
      let recoveryWrapKey: Uint8Array | undefined;
      let machineKeySaved = false;
      try {
        recoveryWrapKey = deriveRecoveryWrapKey(recovery.secret, salt);
        const recoveryWrap = wrapKey(recoveryWrapKey, dataKey, 'wrap-recovery');
        const keyCheck = makeKeyCheck(dataKey);
        deps.machineKeys.save(machineKey);
        machineKeySaved = true;
        const at = ctx.now();
        commit(ctx, () => {
          db.prepare('INSERT INTO vault_header(id, version, kdf, recovery_salt, recovery_wrap, key_check, created_at, rotated_at) VALUES(1, ?, ?, ?, ?, ?, ?, NULL)')
            .run(VAULT_FORMAT_VERSION, 'hkdf-sha256', salt, recoveryWrap, keyCheck, iso(at));
          writePrimaryWrap(dataKey, machineKey);
          auditEvent(ctx, { event: 'savesphere.vault-created', actor: caller.actor, at, dedupeKey: `vault.created:${ctx.newId()}`, detail: { version: VAULT_FORMAT_VERSION } });
        });
      } catch (error) {
        if (machineKeySaved) { try { deps.machineKeys.clear(); } catch { /* best effort */ } }
        zero(dataKey, recovery.secret);
        throw error;
      } finally {
        zero(machineKey, recoveryWrapKey, recovery.secret);
      }
      session = { key: dataKey, index: new Map(), lastActivity: ctx.now() };
      return { recoveryKey: recovery.display, status: statusNow() } satisfies VaultCreated;
    },

    unlock(caller) {
      requireStepUp(caller);
      expireIfIdle();
      const header = headerRow();
      if (header === undefined) throw new VaultError('no-vault', 'There is no vault yet.');
      if (session !== null) { touch(); return statusNow(); }
      const wrap = primaryWrap();
      if (wrap === undefined) return failedUnlock(caller, 'primary-wrap-missing', 'recovery-required', 'This machine cannot open the vault. Use the recovery key.');
      let machineKey: Uint8Array | null;
      try {
        machineKey = deps.machineKeys.load();
      } catch {
        return failedUnlock(caller, 'machine-key-unreadable', 'recovery-required', 'This machine cannot open the vault. Use the recovery key.');
      }
      if (machineKey === null) return failedUnlock(caller, 'machine-key-missing', 'recovery-required', 'This machine cannot open the vault. Use the recovery key.');
      let dataKey: Uint8Array;
      try {
        dataKey = unwrapKey(machineKey, wrap, 'wrap-primary');
      } catch {
        return failedUnlock(caller, 'primary-wrap-unreadable', 'recovery-required', 'This machine cannot open the vault. Use the recovery key.');
      } finally {
        zero(machineKey);
      }
      let unreadable: number;
      try {
        ({ unreadable } = startSession(dataKey, header));
      } catch {
        return failedUnlock(caller, 'key-check-failed', 'recovery-required', 'This machine cannot open the vault. Use the recovery key.');
      }
      commit(ctx, () => auditEvent(ctx, {
        event: 'savesphere.vault-unlocked', actor: caller.actor, at: ctx.now(), dedupeKey: `vault.unlocked:${ctx.newId()}`,
        detail: { items: session?.index.size ?? 0, unreadable },
      }));
      return statusNow();
    },

    unlockWithRecovery(caller, recoveryKey) {
      requireStepUp(caller);
      expireIfIdle();
      const header = headerRow();
      if (header === undefined) throw new VaultError('no-vault', 'There is no vault yet.');
      if (session !== null) { touch(); return statusNow(); }
      const secret = parseRecoveryKey(recoveryKey);
      if (secret === null) return failedUnlock(caller, 'recovery-key-malformed', 'invalid-recovery-key', 'That recovery key is not valid. Check it for typing mistakes.');
      let wrapKeyBytes: Uint8Array | undefined;
      let dataKey: Uint8Array;
      try {
        wrapKeyBytes = deriveRecoveryWrapKey(secret, header.recovery_salt);
        dataKey = unwrapKey(wrapKeyBytes, header.recovery_wrap, 'wrap-recovery');
      } catch {
        return failedUnlock(caller, 'recovery-key-wrong', 'invalid-recovery-key', 'That recovery key does not open this vault.');
      } finally {
        zero(secret, wrapKeyBytes);
      }
      if (!verifyKeyCheck(dataKey, header.key_check)) {
        zero(dataKey);
        return failedUnlock(caller, 'key-check-failed', 'invalid-recovery-key', 'That recovery key does not open this vault.');
      }
      // Re-wrap under THIS machine: a new machine key replaces whatever was here, then the new primary wrap is written.
      const machineKey = generateMachineKey();
      let saved = false;
      try {
        deps.machineKeys.save(machineKey);
        saved = true;
        commit(ctx, () => {
          writePrimaryWrap(dataKey, machineKey);
          auditEvent(ctx, { event: 'savesphere.vault-recovery-used', actor: caller.actor, at: ctx.now(), dedupeKey: `vault.recovery-used:${ctx.newId()}`, detail: {} });
        });
      } catch (error) {
        if (saved) { try { deps.machineKeys.clear(); } catch { /* best effort */ } }
        zero(dataKey);
        throw error;
      } finally {
        zero(machineKey);
      }
      const { unreadable } = startSession(dataKey, header);
      commit(ctx, () => auditEvent(ctx, {
        event: 'savesphere.vault-unlocked', actor: caller.actor, at: ctx.now(), dedupeKey: `vault.unlocked:${ctx.newId()}`,
        detail: { items: session?.index.size ?? 0, unreadable, via: 'recovery' },
      }));
      return statusNow();
    },

    lock(actor, reason = 'manual') {
      if (session === null) return false;
      wipe();
      commit(ctx, () => auditEvent(ctx, { event: 'savesphere.vault-locked', actor, at: ctx.now(), dedupeKey: `vault.locked:${ctx.newId()}`, detail: { reason } }));
      return true;
    },

    expireIfIdle,
    isUnlocked: () => session !== null && ctx.now() - session.lastActivity < idleMs,

    createItem(_actor, input) {
      const s = unlocked();
      if (!VAULT_ITEM_TYPES.includes(input.type)) throw new VaultError('invalid', 'The item type is not a vault type.');
      const title = checkTitle(input.title);
      const fields = checkFields(input.type, input.fields);
      if (countOf('SELECT COUNT(*) AS n FROM vault_items') >= VAULT_MAX_ITEMS) throw new VaultError('limit-exceeded', `A vault holds at most ${VAULT_MAX_ITEMS} items.`);
      const id = ctx.newId();
      const at = iso(ctx.now());
      const sealed = encryptRecord(s.key, id, 1, title, fields);
      commit(ctx, () => {
        db.prepare('INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at, trashed_at) VALUES(?, ?, 1, ?, ?, ?, ?, ?, ?, NULL)')
          .run(id, input.type, sealed.titleNonce, sealed.titleCiphertext, sealed.nonce, sealed.ciphertext, at, at);
      });
      const row = itemRow(id)!;
      s.index.set(id, indexEntry(row, title, fields));
      touch();
      return { ...summaryOf(row, title), fields };
    },

    getItem(_actor, id) {
      const s = unlocked();
      const row = itemRow(id);
      if (row === undefined) throw new VaultError('not-found', 'That vault item does not exist.');
      const view = viewOf(row, s.key);
      touch();
      return view;
    },

    listItems(options = {}) {
      const s = unlocked();
      const wanted = options.trashed === true;
      const out = [...s.index.values()].filter((entry) => (entry.trashedAt !== null) === wanted).map(summaryOfEntry);
      touch();
      return out;
    },

    checkExportAllowed(caller) {
      requireStepUp(caller);
      unlocked();
      return { items: countOf('SELECT COUNT(*) AS n FROM vault_items') };
    },

    checkImportAllowed(caller, count) {
      requireStepUp(caller);
      unlocked();
      const items = countOf('SELECT COUNT(*) AS n FROM vault_items');
      if (items + count > VAULT_MAX_ITEMS) throw new VaultError('limit-exceeded', `A vault holds at most ${VAULT_MAX_ITEMS} items.`);
      return { items };
    },

    validateImportItem(item) {
      if (!VAULT_ITEM_TYPES.includes(item.type)) throw new VaultError('invalid', 'The item type is not a vault type.');
      checkTitle(item.title);
      checkFields(item.type, item.fields);
      if ((item.files?.length ?? 0) > SAVESPHERE_VAULT_FILES_PER_ITEM) throw new VaultError('limit-exceeded', `A vault item holds at most ${SAVESPHERE_VAULT_FILES_PER_ITEM} files.`);
      for (const file of item.files ?? []) checkFileMeta(file);
      for (const stamp of [item.createdAt, item.updatedAt, item.trashedAt]) {
        if (stamp !== null && (typeof stamp !== 'string' || Number.isNaN(Date.parse(stamp)))) throw new VaultError('invalid', 'An item date is not valid.');
      }
    },

    importItems(caller, source, options) {
      requireStepUp(caller);
      const s = unlocked();
      const ids: string[] = [];
      commit(ctx, () => {
        const insert = db.prepare('INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at, trashed_at) VALUES(?, ?, 1, ?, ?, ?, ?, ?, ?, ?)');
        let total = countOf('SELECT COUNT(*) AS n FROM vault_items');
        for (const item of source) {
          if (!VAULT_ITEM_TYPES.includes(item.type)) throw new VaultError('invalid', 'The item type is not a vault type.');
          const title = checkTitle(item.title);
          const fields = checkFields(item.type, item.fields);
          total += 1;
          if (total > VAULT_MAX_ITEMS) throw new VaultError('limit-exceeded', `A vault holds at most ${VAULT_MAX_ITEMS} items.`);
          const id = options.keepIds && /^[A-Za-z0-9_-]{1,64}$/.test(item.id) && itemRow(item.id) === undefined ? item.id : ctx.newId();
          const created = iso(Date.parse(item.createdAt));
          const updated = iso(Date.parse(item.updatedAt));
          const trashed = item.trashedAt === null ? null : iso(Date.parse(item.trashedAt));
          const sealed = encryptRecord(s.key, id, 1, title, fields);
          insert.run(id, item.type, sealed.titleNonce, sealed.titleCiphertext, sealed.nonce, sealed.ciphertext, created, updated, trashed);
          importFiles(s.key, id, item.files ?? []);
          s.index.set(id, indexEntry(itemRow(id)!, title, fields));
          ids.push(id);
        }
      });
      touch();
      return { ids };
    },

    readAllForExport(caller, visit) {
      requireStepUp(caller);
      const s = unlocked();
      let items = 0;
      for (const row of db.prepare('SELECT * FROM vault_items ORDER BY created_at, id').all() as unknown as ItemRow[]) {
        const files = fileSources(s.key, row.id);
        visit({ ...viewOf(row, s.key), ...(files.length === 0 ? {} : { files }) });
        items += 1;
      }
      touch();
      return { items };
    },

    updateItem(_actor, id, update) {
      const s = unlocked();
      const row = itemRow(id);
      if (row === undefined) throw new VaultError('not-found', 'That vault item does not exist.');
      if (row.trashed_at !== null) throw new VaultError('invalid', 'Restore the item from the trash before editing it.');
      const current = viewOf(row, s.key);
      const title = update.title === undefined ? current.title : checkTitle(update.title);
      const fields = update.fields === undefined ? current.fields : checkFields(row.type, { ...current.fields, ...update.fields });
      const previous = Number(row.revision);
      const next = previous + 1;
      const at = iso(ctx.now());
      const sealed = encryptRecord(s.key, id, next, title, fields);
      commit(ctx, () => {
        db.prepare('INSERT OR REPLACE INTO vault_revisions(item_id, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
          .run(id, previous, row.title_nonce, row.title_ciphertext, row.nonce, row.ciphertext, row.updated_at);
        db.prepare('DELETE FROM vault_revisions WHERE item_id = ? AND revision NOT IN (SELECT revision FROM vault_revisions WHERE item_id = ? ORDER BY revision DESC LIMIT ?)')
          .run(id, id, VAULT_REVISION_LIMIT);
        db.prepare('UPDATE vault_items SET revision = ?, title_nonce = ?, title_ciphertext = ?, nonce = ?, ciphertext = ?, updated_at = ? WHERE id = ?')
          .run(next, sealed.titleNonce, sealed.titleCiphertext, sealed.nonce, sealed.ciphertext, at, id);
      });
      const fresh = itemRow(id)!;
      s.index.set(id, indexEntry(fresh, title, fields));
      touch();
      return { item: { ...summaryOf(fresh, title), fields }, superseded: update.basedOnRevision !== undefined && update.basedOnRevision !== previous };
    },

    trashItem(_actor, id) {
      return setTrashed(id, true);
    },

    restoreItem(_actor, id) {
      return setTrashed(id, false);
    },

    listRevisions(id) {
      unlocked();
      if (itemRow(id) === undefined) throw new VaultError('not-found', 'That vault item does not exist.');
      const rows = db.prepare('SELECT revision, created_at FROM vault_revisions WHERE item_id = ? ORDER BY revision DESC').all(id) as unknown as Array<{ revision: number; created_at: string }>;
      touch();
      return rows.map((r) => ({ revision: Number(r.revision), createdAt: r.created_at }));
    },

    getRevision(_actor, id, revision) {
      const s = unlocked();
      const item = itemRow(id);
      const row = db.prepare('SELECT * FROM vault_revisions WHERE item_id = ? AND revision = ?').get(id, revision) as unknown as RevisionRow | undefined;
      if (item === undefined || row === undefined) throw new VaultError('not-found', 'That revision does not exist.');
      let decrypted: { title: string; fields: Record<string, string> };
      try {
        decrypted = decryptRecord(s.key, row, id, Number(row.revision));
      } catch {
        throw new VaultError('invalid', 'This revision could not be decrypted.');
      }
      touch();
      return { id, type: item.type, title: decrypted.title, revision: Number(row.revision), createdAt: item.created_at, updatedAt: row.created_at, trashedAt: null, fields: decrypted.fields };
    },

    beginFile(_actor, itemId, meta) {
      const s = unlocked();
      const item = itemRow(itemId);
      if (item === undefined) throw new VaultError('not-found', 'That vault item does not exist.');
      if (item.trashed_at !== null) throw new VaultError('invalid', 'Restore the item from the trash before adding files.');
      const id = ctx.newId();
      const size = checkFileMeta(meta).size;
      commit(ctx, () => {
        // Uploads nobody finished do not stay.
        db.prepare("DELETE FROM vault_files WHERE state = 'uploading' AND item_id IS NOT NULL AND created_at < ?").run(iso(ctx.now() - 24 * 60 * 60_000));
        if (Number((db.prepare('SELECT COUNT(*) AS n FROM vault_files WHERE item_id = ?').get(itemId) as { n: number }).n) >= SAVESPHERE_VAULT_FILES_PER_ITEM) {
          throw new VaultError('limit-exceeded', `A vault item holds at most ${SAVESPHERE_VAULT_FILES_PER_ITEM} files.`);
        }
        zero(insertFile(db, s.key, { id, aadItemId: itemId, rowItemId: itemId, state: 'uploading', meta, at: iso(ctx.now()) }));
      });
      touch();
      return { fileId: id, chunkBytes: SAVESPHERE_VAULT_FILE_CHUNK_BYTES, chunkCount: saveSphereVaultFileChunkCount(size) };
    },

    putFileChunk(_actor, itemId, fileId, index, bytes) {
      const s = unlocked();
      const { fileKey, meta } = openFile(s.key, fileRow(itemId, fileId, 'uploading'), itemId);
      try {
        commit(ctx, () => { writeChunk(db, fileKey, fileId, meta.size, index, bytes); });
      } finally {
        zero(fileKey);
      }
      touch();
    },

    completeFile(actor, itemId, fileId) {
      const s = unlocked();
      const row = fileRow(itemId, fileId, 'uploading');
      const { fileKey, meta } = openFile(s.key, row, itemId);
      try {
        for (const chunk of readChunks(db, fileKey, fileId, meta.size)) zero(chunk);
      } finally {
        zero(fileKey);
      }
      commit(ctx, () => {
        db.prepare("UPDATE vault_files SET state = 'ready' WHERE id = ?").run(fileId);
        auditEvent(ctx, { event: 'savesphere.vault-file-added', actor, at: ctx.now(), dedupeKey: `vault.file-added:${fileId}`, detail: { itemId, fileId, bytes: meta.size } });
      });
      touch();
      return fileSummary(row, meta);
    },

    listFiles(itemId) {
      const s = unlocked();
      if (itemRow(itemId) === undefined) throw new VaultError('not-found', 'That vault item does not exist.');
      const files = fileRows(itemId).map((row) => {
        const { fileKey, meta } = openFile(s.key, row, itemId);
        zero(fileKey);
        return fileSummary(row, meta);
      });
      touch();
      return files;
    },

    getFileChunk(actor, itemId, fileId, index) {
      const s = unlocked();
      const { fileKey, meta } = openFile(s.key, fileRow(itemId, fileId, 'ready'), itemId);
      let plain: Uint8Array;
      try {
        plain = readChunk(db, fileKey, fileId, meta.size, index);
      } finally {
        zero(fileKey);
      }
      // One audit row per download: the first chunk.
      if (index === 0) {
        commit(ctx, () => auditEvent(ctx, { event: 'savesphere.vault-file-read', actor, at: ctx.now(), dedupeKey: `vault.file-read:${ctx.newId()}`, detail: { itemId, fileId } }));
      }
      touch();
      return plain;
    },

    previewFileDelete(caller, itemId, fileId) {
      const proof = requireStepUp(caller);
      const s = unlocked();
      const { fileKey, meta } = openFile(s.key, fileRow(itemId, fileId, 'ready'), itemId);
      zero(fileKey);
      const now = ctx.now();
      const confirmToken = confirmations.issue({ action: SAVESPHERE_VAULT_FILE_DELETE_ACTION, digest: `${itemId}:${fileId}`, bindingId: proof.bindingId, now });
      touch();
      return { fileId, name: meta.name, size: meta.size, confirmToken, expiresAt: ConfirmationStore.expiresAt(now) };
    },

    applyFileDelete(caller, itemId, fileId, confirmToken) {
      const proof = requireStepUp(caller);
      unlocked();
      fileRow(itemId, fileId, 'ready');
      const outcome = confirmations.consumeDetailed({ token: confirmToken, action: SAVESPHERE_VAULT_FILE_DELETE_ACTION, digest: `${itemId}:${fileId}`, bindingId: proof.bindingId, now: ctx.now() });
      if (outcome === 'invalid') throw new VaultError('confirmation-required', 'Preview the deletion first and confirm with its token.');
      if (outcome === 'digest-mismatch') throw new VaultError('stale-plan', 'That token was made for another file. Preview the deletion again.');
      commit(ctx, () => {
        db.prepare('DELETE FROM vault_files WHERE id = ?').run(fileId);
        auditEvent(ctx, { event: 'savesphere.vault-file-deleted', actor: caller.actor, at: ctx.now(), dedupeKey: `vault.file-deleted:${fileId}`, detail: { itemId, fileId } });
      });
      touch();
    },

    async stageFile(caller, itemId, meta, source) {
      requireStepUp(caller);
      const s = unlocked();
      const id = ctx.newId();
      const { size } = checkFileMeta(meta);
      staging.add(id);
      let fileKey: Uint8Array | undefined;
      try {
        fileKey = insertFile(db, s.key, { id, aadItemId: itemId, rowItemId: null, state: 'uploading', meta, at: iso(ctx.now()) });
        const buffer = new Uint8Array(Math.min(size, SAVESPHERE_VAULT_FILE_CHUNK_BYTES));
        const hash = createHash('sha256');
        let filled = 0;
        let index = 0;
        let total = 0;
        const flush = async (): Promise<void> => {
          unlocked();
          const chunk = buffer.subarray(0, filled);
          hash.update(chunk);
          writeChunk(db, fileKey!, id, size, index, chunk);
          index += 1;
          filled = 0;
          touch();
          await yieldToHub();
        };
        for await (const piece of source) {
          total += piece.length;
          if (total > size) throw new VaultError('invalid', 'A file is longer than its recorded size.');
          let at = 0;
          while (at < piece.length) {
            const take = Math.min(buffer.length - filled, piece.length - at);
            buffer.set(piece.subarray(at, at + take), filled);
            filled += take;
            at += take;
            if (filled === buffer.length) await flush();
          }
        }
        if (total !== size) throw new VaultError('invalid', 'A file is shorter than its recorded size.');
        if (filled > 0) await flush();
        zero(buffer);
        // Read it all back before anyone relies on it.
        unlocked();
        const sha256 = hash.digest('hex');
        if (sha256Of(readChunks(db, fileKey, id, size)) !== sha256) throw new VaultError('invalid', 'A file could not be encrypted correctly.');
        return { id, sha256 };
      } catch (error) {
        db.prepare('DELETE FROM vault_files WHERE id = ?').run(id);
        staging.delete(id);
        throw error;
      } finally {
        zero(fileKey);
      }
    },

    attachStaged(itemId, fileIds) {
      const attach = db.prepare("UPDATE vault_files SET item_id = ?, state = 'ready' WHERE id = ? AND item_id IS NULL");
      for (const id of fileIds) {
        if (Number(attach.run(itemId, id).changes) !== 1) throw new VaultError('stale-plan', 'An encrypted file is gone. Preview the move again.');
        staging.delete(id);
      }
    },

    discardStaged(fileIds) {
      for (const id of fileIds) {
        db.prepare('DELETE FROM vault_files WHERE id = ? AND item_id IS NULL').run(id);
        staging.delete(id);
      }
    },

    sweepStaged() {
      for (const row of db.prepare('SELECT id FROM vault_files WHERE item_id IS NULL').all() as unknown as Array<{ id: string }>) {
        if (!staging.has(row.id)) db.prepare('DELETE FROM vault_files WHERE id = ?').run(row.id);
      }
    },

    search(query, options = {}) {
      const s = unlocked();
      const terms = fold(String(query)).split(/\s+/u).filter((t) => t.length > 0);
      const limit = Math.min(Math.max(Math.trunc(options.limit ?? VAULT_SEARCH_LIMIT), 1), VAULT_SEARCH_LIMIT);
      const wanted = options.trashed === true;
      const found: VaultItemSummary[] = [];
      if (terms.length > 0) {
        for (const entry of s.index.values()) {
          if ((entry.trashedAt !== null) !== wanted || entry.unreadable) continue;
          if (!terms.every((term) => entry.haystack.includes(term))) continue;
          found.push(summaryOfEntry(entry));
          if (found.length >= limit) break;
        }
      }
      touch();
      return found;
    },

    copySecret(actor, id, field) {
      const s = unlocked();
      const row = itemRow(id);
      if (row === undefined) throw new VaultError('not-found', 'That vault item does not exist.');
      if (!VAULT_FIELDS[row.type].includes(field)) throw new VaultError('invalid', 'This item has no such field.');
      const value = viewOf(row, s.key).fields[field] ?? '';
      commit(ctx, () => auditEvent(ctx, {
        event: 'savesphere.vault-secret-copied', actor, at: ctx.now(), dedupeKey: `vault.secret-copied:${ctx.newId()}`, detail: { itemId: id, field },
      }));
      touch();
      return { value };
    },

    rotate(caller) {
      requireStepUp(caller);
      const s = unlocked();
      const newKey = generateDataKey();
      const recovery = generateRecoveryKey();
      const salt = generateSalt();
      let recoveryWrapKey: Uint8Array | undefined;
      let machineKey: Uint8Array | null = null;
      try {
        recoveryWrapKey = deriveRecoveryWrapKey(recovery.secret, salt);
        machineKey = deps.machineKeys.load();
        if (machineKey === null) {
          machineKey = generateMachineKey();
          deps.machineKeys.save(machineKey);
        }
        const recoveryWrap = wrapKey(recoveryWrapKey, newKey, 'wrap-recovery');
        const keyCheck = makeKeyCheck(newKey);
        const at = ctx.now();
        const counts = commit(ctx, () => {
          const reseal = (row: { title_nonce: Uint8Array; title_ciphertext: Uint8Array; nonce: Uint8Array; ciphertext: Uint8Array }, id: string, revision: number) => {
            const { title, fields } = decryptRecord(s.key, row, id, revision);
            return encryptRecord(newKey, id, revision, title, fields);
          };
          const items = db.prepare('SELECT * FROM vault_items').all() as unknown as ItemRow[];
          for (const row of items) {
            const sealed = reseal(row, row.id, Number(row.revision));
            db.prepare('UPDATE vault_items SET title_nonce = ?, title_ciphertext = ?, nonce = ?, ciphertext = ? WHERE id = ?').run(sealed.titleNonce, sealed.titleCiphertext, sealed.nonce, sealed.ciphertext, row.id);
          }
          const revisions = db.prepare('SELECT * FROM vault_revisions').all() as unknown as RevisionRow[];
          for (const row of revisions) {
            const sealed = reseal(row, row.item_id, Number(row.revision));
            db.prepare('UPDATE vault_revisions SET title_nonce = ?, title_ciphertext = ?, nonce = ?, ciphertext = ? WHERE item_id = ? AND revision = ?').run(sealed.titleNonce, sealed.titleCiphertext, sealed.nonce, sealed.ciphertext, row.item_id, row.revision);
          }
          rewrapFileKeys(db, s.key, newKey);
          db.prepare('UPDATE vault_header SET recovery_salt = ?, recovery_wrap = ?, key_check = ?, rotated_at = ? WHERE id = 1').run(salt, recoveryWrap, keyCheck, iso(at));
          writePrimaryWrap(newKey, machineKey!);
          auditEvent(ctx, { event: 'savesphere.vault-rotated', actor: caller.actor, at, dedupeKey: `vault.rotated:${ctx.newId()}`, detail: { items: items.length, revisions: revisions.length } });
          return { items: items.length, revisions: revisions.length };
        });
        zero(s.key);
        s.key = newKey;
        touch();
        return { recoveryKey: recovery.display, ...counts };
      } catch (error) {
        zero(newKey);
        throw error;
      } finally {
        zero(recovery.secret, recoveryWrapKey, machineKey);
      }
    },

    previewDestroy(caller) {
      const proof = requireStepUp(caller);
      expireIfIdle();
      if (headerRow() === undefined) throw new VaultError('no-vault', 'There is no vault to destroy.');
      const measured = measureDestroy();
      const now = ctx.now();
      const confirmToken = confirmations.issue({ action: VAULT_DESTROY_ACTION, digest: measured.digest, bindingId: proof.bindingId, now });
      return {
        action: VAULT_DESTROY_ACTION, consequenceClass: VAULT_DESTROY_CONSEQUENCE_CLASS, items: measured.items, trashed: measured.trashed, revisions: measured.revisions, files: measured.files,
        state: stateOf(), confirmToken, expiresAt: ConfirmationStore.expiresAt(now),
      };
    },

    applyDestroy(caller, confirmToken) {
      const proof = requireStepUp(caller);
      expireIfIdle();
      if (headerRow() === undefined) throw new VaultError('no-vault', 'There is no vault to destroy.');
      const now = ctx.now();
      const measured = measureDestroy();
      // The token is spent by this attempt whatever the outcome (single use).
      const outcome = confirmations.consumeDetailed({ token: confirmToken, action: VAULT_DESTROY_ACTION, digest: measured.digest, bindingId: proof.bindingId, now });
      if (outcome === 'invalid') throw new VaultError('confirmation-required', 'Preview the destruction first and confirm with its token.');
      if (outcome === 'digest-mismatch') throw new VaultError('stale-plan', 'The vault changed since the preview. Preview the destruction again.');
      commit(ctx, () => {
        db.exec('PRAGMA secure_delete = ON');
        db.prepare('DELETE FROM vault_file_chunks').run();
        db.prepare('DELETE FROM vault_files').run();
        db.prepare('DELETE FROM vault_items').run(); // revisions cascade
        db.prepare('DELETE FROM vault_revisions').run();
        db.prepare('DELETE FROM vault_primary_wrap').run();
        db.prepare('DELETE FROM vault_header').run();
        auditEvent(ctx, { event: 'savesphere.vault-destroyed', actor: caller.actor, at: now, dedupeKey: `vault.destroyed:${ctx.newId()}`, detail: { items: measured.items + measured.trashed, revisions: measured.revisions } });
      });
      wipe();
      try { deps.machineKeys.clear(); } catch { /* the rows are gone; a leftover key file opens nothing */ }
      return { items: measured.items + measured.trashed, revisions: measured.revisions };
    },

    dispose() {
      wipe();
    },

    startIdleWatch(intervalMs = 15_000) {
      const timer = setInterval(() => {
        try { expireIfIdle(); } catch { /* the next tick retries; the key is already wiped */ }
      }, intervalMs);
      timer.unref();
      return () => { clearInterval(timer); };
    },
  };

  function setTrashed(id: string, trashed: boolean): VaultItemSummary {
    const s = unlocked();
    const row = itemRow(id);
    if (row === undefined) throw new VaultError('not-found', 'That vault item does not exist.');
    const at = trashed ? iso(ctx.now()) : null;
    commit(ctx, () => { db.prepare('UPDATE vault_items SET trashed_at = ? WHERE id = ?').run(at, id); });
    const entry = s.index.get(id);
    if (entry !== undefined) entry.trashedAt = at;
    touch();
    return { ...(entry === undefined ? summaryOf(row, '(unreadable item)') : summaryOfEntry(entry)), trashedAt: at };
  }

  /** Counts and a digest over the exact contents (every id, revision and trash state), so any change since a preview is a different digest. */
  function measureDestroy(): { items: number; trashed: number; revisions: number; files: number; digest: string } {
    const header = headerRow()!;
    const rows = db.prepare('SELECT id, revision, trashed_at FROM vault_items ORDER BY id').all() as unknown as Array<{ id: string; revision: number; trashed_at: string | null }>;
    const hash = createHash('sha256').update(`${DESTROY_DIGEST_VERSION}\n${header.created_at}\n${header.rotated_at ?? ''}\n`);
    for (const row of rows) hash.update(`${row.id}:${String(row.revision)}:${row.trashed_at === null ? 0 : 1}\n`);
    const files = db.prepare("SELECT id FROM vault_files WHERE state = 'ready' AND item_id IS NOT NULL ORDER BY id").all() as unknown as Array<{ id: string }>;
    for (const file of files) hash.update(`f:${file.id}\n`);
    return {
      items: rows.filter((r) => r.trashed_at === null).length,
      trashed: rows.filter((r) => r.trashed_at !== null).length,
      revisions: countOf('SELECT COUNT(*) AS n FROM vault_revisions'),
      files: files.length,
      digest: hash.digest('hex'),
    };
  }

  return service;
}
