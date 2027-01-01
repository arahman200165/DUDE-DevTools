import { createHash } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { canvasDocId, noteBodyDocId } from '@dude-devtools/savesphere';
import { noteStateToMarkdown } from '@dude-devtools/savesphere-doc';
import {
  SAVESPHERE_VAULT_FILES_PER_ITEM, SAVESPHERE_VAULT_FILE_MAX_BYTES, SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS, SAVESPHERE_VAULT_FILE_TYPE_MAX_CHARS, SAVESPHERE_VAULT_MOVE_ACTION, UPLOAD_BLOB_OWNER_KIND,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereVaultMovePreview, SaveSphereVaultMoveResponse } from '@dude-devtools/contracts/hub';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import type { BlobStore } from '../../blobs/blob-store.js';
import { removeBlobRef } from '../../blobs/registry.js';
import { releaseCompletedUploads } from '../../uploads/release.js';
import { createAiArtifacts } from '../ai/pipeline/artifacts.js';
import { SaveSphereError, auditEvent, commit } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { createThreadStore } from '../copilot/thread-store.js';
import type { DocStore } from '../docs/doc-store.js';
import type { ExportService } from '../export/export-service.js';
import { ANNOTATION_ORDINAL_BASE, DERIVED_ORDINAL_BASE, PROPERTY_ORDINAL_BASE } from '../processing/derived-passages.js';
import type { PurgeService } from '../purge-service.js';
import { VAULT_NOTE_BODY_MAX_BYTES, VAULT_TITLE_MAX_CHARS, VaultError } from './vault-types.js';
import type { VaultCaller, VaultImportItem } from './vault-types.js';
import type { VaultService } from './vault-service.js';

/**
 * Moving a library item into the vault (32-SS6, Milestone 1088, PD-287), under the Destructive-Action Contract (`database-write`, `filesystem-write`).
 *
 * Files first: each attached file is encrypted into the vault and read back (`VaultService.stageFile`, checked against the blob's SHA-256) before anything is removed, so
 * a failure there leaves the item as it was and the move can be tried again. Then the vault and the library share `savesphere.db`, so ONE transaction writes the
 * encrypted secure note, gives it the staged files and deletes every plain row: the move either did not happen or
 * did. What lives outside that transaction (decoded documents, vectors, blob files, export and deck packages, other items' stored proposals, the free pages and
 * full-text segments of the database) is recorded in a pending marker inside it and removed afterwards by `finishPending`, which is idempotent and runs again at the
 * next preview or move and at Hub start until it has succeeded.
 */
const PENDING_KEY = 'vault_move_pending';
const PREVIEW_DIGEST_VERSION = 'savesphere.vault-move/v1';

export const MIRROR_WARNING = 'Markdown mirror folders on your computers: DUDE permanently deletes the unchanged files it wrote for this item the next time it runs there and syncs. Files you edited, moved, renamed or copied stay and hold the plain text, as do the folders of a mirror you already stopped.';
export const OTHER_COPIES_WARNING = 'Other copies cannot be scrubbed: the Windows Recycle Bin, cloud-synced or backed-up versions of a mirror folder, copies made for an external editor, and anything you exported, printed or sent.';
export const BACKUPS_WARNING = 'Older backups, and the copy made before a Hub upgrade, still hold the plain text until they expire or you delete them.';

export interface VaultMoveDeps {
  vault: VaultService;
  purge: Pick<PurgeService, 'removeForMove' | 'sweepBlobs'>;
  docs: Pick<DocStore, 'getState' | 'evict' | 'annotations' | 'canvasCards'>;
  computed?: { flush(): unknown };
  exports?: Pick<ExportService, 'delete'>;
  blobs?: Pick<BlobStore, 'open'>;
  /** Directories of short-lived plain files (flashcard deck exports): emptied after a move. */
  scratchDirs?: readonly string[];
  confirmations?: ConfirmationStore;
}

export interface VaultMoveService {
  preview(caller: VaultCaller, itemId: string): Promise<SaveSphereVaultMovePreview>;
  apply(caller: VaultCaller, input: { itemId: string; confirmToken: string; moveFiles?: boolean | undefined }): Promise<SaveSphereVaultMoveResponse>;
  /** Removes what an earlier move left outside its transaction. False when something is still pending. Never throws. */
  finishPending(): Promise<boolean>;
  /** The embeddings service is built after this one. */
  bindVectors(purge: (itemIds: readonly string[]) => void): void;
}

interface PendingMove { itemId: string; hashes: string[] }

interface ItemRow { id: string; type: string; title: string; revision: number; created_at: string; updated_at: string; trashed_at: string | null; source_meta: string | null }

interface Plan {
  row: ItemRow;
  entry: VaultImportItem;
  textBytes: number;
  files: Array<{ name: string; type: string; size: number; sha256: string; shared: boolean }>;
  counts: { versions: number; comments: number; shares: number; publicLinks: number; copilotThreads: number; exportPackages: number; relatedCopies: number };
  threadIds: string[];
  warnings: string[];
  digest: string;
}

export function createVaultMoveService(ctx: SaveSphereContext, deps: VaultMoveDeps): VaultMoveService {
  const { db } = ctx;
  const confirmations = deps.confirmations ?? new ConfirmationStore();
  let vectors: ((itemIds: readonly string[]) => void) | undefined;

  const all = <T>(sql: string, ...params: Array<string | number>): T[] => db.prepare(sql).all(...params) as unknown as T[];
  const count = (sql: string, ...params: Array<string | number>): number => Number((db.prepare(sql).get(...params) as { n: number | bigint }).n);

  // ---- the pending marker -----------------------------------------------------------------------------------------------------------------------------

  function readPending(): PendingMove[] {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(PENDING_KEY) as { value: string } | undefined;
    return row === undefined ? [] : (JSON.parse(row.value) as PendingMove[]);
  }

  function writePending(list: readonly PendingMove[]): void {
    if (list.length === 0) db.prepare('DELETE FROM settings WHERE key = ?').run(PENDING_KEY);
    else db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(PENDING_KEY, JSON.stringify(list), new Date(ctx.now()).toISOString());
  }

  // ---- reading the item -------------------------------------------------------------------------------------------------------------------------------

  /** Every readable thing the item holds, as one Markdown text. */
  function textOf(row: ItemRow): string {
    const parts: string[] = [];
    if (row.title.length > VAULT_TITLE_MAX_CHARS) parts.push(row.title);
    const titleOf = (id: string): string | undefined => (db.prepare('SELECT title FROM items WHERE id = ?').get(id) as { title: string } | undefined)?.title;
    const hasDoc = (docId: string): boolean => db.prepare('SELECT 1 AS x FROM doc_state WHERE doc_id = ?').get(docId) !== undefined;
    if (row.type !== 'canvas' && hasDoc(noteBodyDocId(row.id))) {
      parts.push(noteStateToMarkdown(deps.docs.getState({ itemId: row.id, docId: noteBodyDocId(row.id) }).state, { titleOf }).trim());
    }
    const bookmark = db.prepare('SELECT url, description FROM bookmarks WHERE item_id = ?').get(row.id) as { url: string; description: string | null } | undefined;
    if (bookmark !== undefined) parts.push([bookmark.url, bookmark.description ?? ''].join('\n').trim());
    const passages = (from: number, to: number): string => all<{ text: string }>('SELECT text FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ? ORDER BY ordinal', row.id, from, to).map((r) => r.text).join('\n');
    if (row.type === 'canvas' || hasDoc(canvasDocId(row.id))) {
      deps.docs.canvasCards.run(row.id);
      const text = passages(0, DERIVED_ORDINAL_BASE);
      if (text !== '') parts.push(`## Canvas text\n\n${text}`);
    }
    deps.docs.annotations.run(row.id);
    const annotations = passages(ANNOTATION_ORDINAL_BASE, PROPERTY_ORDINAL_BASE);
    if (annotations !== '') parts.push(`## Annotations\n\n${annotations}`);
    const details: string[] = [];
    const tags = all<{ name: string }>('SELECT t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = ? ORDER BY t.name', row.id);
    if (tags.length > 0) details.push(`Tags: ${tags.map((t) => t.name).join(', ')}`);
    for (const value of all<{ name: string; v: string | number }>(
      'SELECT d.name, COALESCE(p.value_text, p.value_number, p.value_bool, p.value_date, p.value_json) AS v FROM item_properties p JOIN property_defs d ON d.id = p.property_id WHERE p.item_id = ? ORDER BY d.position, d.name', row.id,
    )) details.push(`${value.name}: ${String(value.v)}`);
    if (details.length > 0) parts.push(`## Details\n\n${details.join('\n')}`);
    const comments = all<{ quote: string; author_name: string; body: string }>('SELECT t.quote, c.author_name, c.body FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.item_id = ? ORDER BY t.created_at, t.id, c.created_at, c.id', row.id);
    if (comments.length > 0) parts.push(`## Comments\n\n${comments.map((c) => `${c.quote === '' ? '' : `> ${c.quote.replace(/\n/g, '\n> ')}\n`}${c.author_name}: ${c.body}`).join('\n\n')}`);
    return parts.filter((p) => p !== '').join('\n\n');
  }

  /** The threads that cite the item, or repeat a title it has had or a line of its text. A paraphrase in an uncited answer cannot be found. */
  function threadsUsing(itemId: string, title: string, text: string): string[] {
    const titles = [title, ...all<{ title: string }>('SELECT title FROM item_former_titles WHERE item_id = ?', itemId).map((r) => r.title)];
    const needles = [...titles.filter((t) => t.trim().length >= 4), ...text.split('\n').filter((line) => line.trim().length >= 24)].map((line) => line.trim().toLowerCase());
    const store = createThreadStore(db);
    return all<{ id: string }>('SELECT id FROM copilot_threads').map((r) => r.id).filter((id) => {
      const thread = store.get(id);
      if (thread === undefined) return false;
      if (thread.messages.some((turn) => turn.claims.some((claim) => claim.citations.some((c) => c.itemId === itemId)))) return true;
      const said = [thread.title, ...thread.messages.flatMap((turn) => [turn.question, turn.answer])].join('\n').toLowerCase();
      return needles.some((needle) => said.includes(needle));
    });
  }

  function plan(itemId: string): Plan {
    const row = db.prepare('SELECT id, type, title, revision, created_at, updated_at, trashed_at, source_meta FROM items WHERE id = ?').get(itemId) as ItemRow | undefined;
    if (row === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
    if (count("SELECT COUNT(*) AS n FROM export_jobs WHERE status = 'running'") > 0) throw new SaveSphereError('invalid', 'An export is running. Move the item when it has finished.');
    if (count("SELECT COUNT(*) AS n FROM import_jobs WHERE status = 'running'") > 0) throw new SaveSphereError('invalid', 'An import is running. Move the item when it has finished.');
    const body = textOf(row);
    const textBytes = Buffer.byteLength(body, 'utf8');
    if (textBytes > VAULT_NOTE_BODY_MAX_BYTES) throw new VaultError('limit-exceeded', `This item holds ${textBytes} bytes of text; a vault note holds at most ${VAULT_NOTE_BODY_MAX_BYTES}. Split it first.`);
    const title = [...(row.title.trim() || 'Untitled')].slice(0, VAULT_TITLE_MAX_CHARS).join('');
    const files = all<{ name: string; media_type: string; size: number; blob_sha256: string; shared: number }>(
      `SELECT a.name, a.media_type, a.size, a.blob_sha256,
        EXISTS (SELECT 1 FROM attachments o WHERE o.blob_sha256 = a.blob_sha256 AND o.item_id <> a.item_id)
        OR EXISTS (SELECT 1 FROM blob_refs r WHERE r.blob_sha256 = a.blob_sha256 AND r.owner_kind = 'bookmark' AND r.owner_id <> a.item_id) AS shared
       FROM attachments a WHERE a.item_id = ? ORDER BY a.created_at, a.id`, itemId,
    ).map((f) => ({
      name: [...f.name.replace(/[\u0000-\u001f\u007f\\/]/g, '_')].join('').slice(0, SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS) || 'file',
      type: f.media_type.slice(0, SAVESPHERE_VAULT_FILE_TYPE_MAX_CHARS), size: Number(f.size), sha256: f.blob_sha256, shared: Number(f.shared) === 1,
    }));
    if (files.length > SAVESPHERE_VAULT_FILES_PER_ITEM) throw new VaultError('limit-exceeded', `This item has ${files.length} files; a vault item holds at most ${SAVESPHERE_VAULT_FILES_PER_ITEM}.`);
    if (files.some((f) => f.size > SAVESPHERE_VAULT_FILE_MAX_BYTES)) throw new VaultError('limit-exceeded', `A file of this item is larger than a vault file can be (${SAVESPHERE_VAULT_FILE_MAX_BYTES} bytes).`);
    const threadIds = threadsUsing(itemId, row.title, body);
    const counts = {
      versions: count('SELECT COUNT(*) AS n FROM item_revisions WHERE item_id = ?', itemId) + count('SELECT COUNT(*) AS n FROM doc_snapshots WHERE item_id = ?', itemId),
      comments: count('SELECT COUNT(*) AS n FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.item_id = ?', itemId),
      shares: count('SELECT COUNT(*) AS n FROM shares WHERE item_id = ?1 AND revoked_at IS NULL OR id IN (SELECT share_id FROM share_included_items WHERE item_id = ?1)', itemId),
      publicLinks: count('SELECT COUNT(*) AS n FROM public_links WHERE item_id = ?1 AND revoked_at IS NULL OR id IN (SELECT link_id FROM public_link_included_items WHERE item_id = ?1)', itemId),
      copilotThreads: threadIds.length,
      exportPackages: count("SELECT COUNT(*) AS n FROM export_jobs WHERE status != 'running'"),
      relatedCopies: count("SELECT COUNT(*) AS n FROM items WHERE conflict_of = ?1 OR json_extract(source_meta, '$.annotatedCopy.sourceItemId') = ?1", itemId),
    };
    const warnings = [
      BACKUPS_WARNING,
      MIRROR_WARNING,
      OTHER_COPIES_WARNING,
      'Files that were uploaded and are still waiting to be imported or attached are discarded. An import you have not finished or cancelled keeps its file.',
      'Devices that keep an offline copy remove it at their next sync; until then they still hold it.',
      'Formatting, handwriting strokes, canvas layout, history, sharing and reminders are not kept. The vault note holds the text and the files.',
      'Other notes that link to this one keep the title they typed. Saved Copilot answers that reword it without citing it cannot be found.',
    ];
    if (files.length > 0) warnings.push('The files listed here are encrypted into the vault, then their plain copies are deleted.');
    if (files.some((f) => f.shared)) warnings.push('Files marked as shared stay, unencrypted, on the other items that use them.');
    if (counts.exportPackages > 0) warnings.push('Every export package kept on the Hub is deleted. Copies you downloaded are not.');
    if (counts.relatedCopies > 0) warnings.push('Conflict copies and annotated copies of this item are separate items and stay in plain text.');
    const hash = createHash('sha256').update(`${PREVIEW_DIGEST_VERSION}\n${row.id}:${row.revision}\n`);
    for (const line of all<{ k: string }>(
      `SELECT 'd:' || doc_id || ':' || last_seq AS k FROM doc_state WHERE item_id = ?1
       UNION ALL SELECT 'a:' || id || ':' || revision FROM attachments WHERE item_id = ?1
       UNION ALL SELECT 'c:' || c.id || ':' || c.revision FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.item_id = ?1 ORDER BY k`, itemId,
    )) hash.update(`${line.k}\n`);
    hash.update(body);
    return {
      row, textBytes, files, counts, threadIds, warnings, digest: hash.digest('hex'),
      entry: { id: row.id, type: 'secure-note', title, fields: { body }, createdAt: row.created_at, updatedAt: row.updated_at, trashedAt: row.trashed_at },
    };
  }

  // ---- the move ---------------------------------------------------------------------------------------------------------------------------------------

  /** Removes what the item's cascade does not reach. Before `removeForMove`: it reads the item's rows. */
  function scrubRows(itemId: string, threadIds: readonly string[]): void {
    const run = (sql: string, ...params: string[]): void => { db.prepare(sql).run(...params); };
    for (const id of threadIds) run('DELETE FROM copilot_threads WHERE id = ?', id);
    // Notebook and collection summaries are cheap to make again, and nothing records every item one read.
    run("DELETE FROM summaries WHERE target_kind <> 'item'");
    run('DELETE FROM structure_revisions WHERE entity_id = ?1 OR instr(payload, ?1) > 0', itemId);
    run("DELETE FROM jobs WHERE state <> 'running' AND (instr(payload_json, ?1) > 0 OR instr(COALESCE(result_json, ''), ?1) > 0)", itemId);
    run('DELETE FROM capture_receipts WHERE item_id = ?', itemId);
    run('DELETE FROM guest_prints WHERE item_id = ?', itemId);
    run(`DELETE FROM replica_marks WHERE target_id = ?1 OR target_id IN (SELECT id FROM attachments WHERE item_id = ?1) OR target_id IN (SELECT id FROM task_completions WHERE task_id = ?1)`, itemId);
    // Finished imports keep the source text of what they brought.
    run("DELETE FROM import_staged_items WHERE run_id IN (SELECT id FROM import_runs WHERE state IN ('committed', 'cancelled', 'failed'))");
    run("UPDATE import_graph_items SET title = '', path_json = '[]', payload = NULL WHERE run_id IN (SELECT id FROM import_runs WHERE state IN ('committed', 'cancelled', 'failed'))");
    // Computed values of items that relate to this one are worked out again.
    run(`INSERT OR IGNORE INTO computed_dirty(item_id, property_id) SELECT item_id, '' FROM item_properties WHERE item_id <> ?1 AND instr(COALESCE(value_json, value_text, ''), ?1) > 0`, itemId);
  }

  /** Upload rows (they keep the file name) and their blob references for files nothing else holds. */
  function dropUploads(hashes: readonly string[], at: number): void {
    for (const sha256 of hashes) {
      if (count('SELECT COUNT(*) AS n FROM blob_refs WHERE blob_sha256 = ? AND owner_kind <> ?', sha256, UPLOAD_BLOB_OWNER_KIND) > 0) continue;
      for (const upload of all<{ id: string }>('SELECT id FROM uploads WHERE blob_sha256 = ?', sha256)) {
        removeBlobRef(db, { sha256, ownerKind: UPLOAD_BLOB_OWNER_KIND, ownerId: upload.id, now: at });
        db.prepare('DELETE FROM uploads WHERE id = ?').run(upload.id);
      }
    }
  }

  /** Other items' stored organization proposals name their near duplicates by title. */
  async function dropProposalsNaming(itemId: string): Promise<void> {
    if (deps.blobs === undefined) return;
    const artifacts = createAiArtifacts(ctx, {});
    for (const row of all<{ id: string; output_sha256: string }>("SELECT id, output_sha256 FROM derived_artifacts WHERE kind = 'proposal' AND output_sha256 IS NOT NULL")) {
      const chunks: Buffer[] = [];
      for await (const chunk of await deps.blobs.open(row.output_sha256)) chunks.push(Buffer.from(chunk as Uint8Array));
      if (Buffer.concat(chunks).includes(itemId)) artifacts.remove(row.id);
    }
  }

  /** Rewrites the database so no deleted page or full-text segment keeps the text. `VACUUM` may renumber rowids, so the indexes are rebuilt after it. */
  function compact(): void {
    const rebuild = (): void => { for (const table of ['items_fts', 'doc_blocks_fts', 'doc_link_text_fts']) db.exec(`INSERT INTO ${table}(${table}) VALUES('rebuild')`); };
    db.exec('PRAGMA secure_delete = ON');
    db.exec('VACUUM');
    commit(ctx, rebuild);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  let finishing: Promise<boolean> | undefined;

  async function finish(): Promise<boolean> {
    const pending = readPending();
    if (pending.length === 0) return true;
    let clean = true;
    const attempt = async (work: () => unknown): Promise<void> => { try { await work(); } catch { clean = false; } };
    const system: SaveSphereActor = { kind: 'system' };
    for (const move of pending) {
      await attempt(() => deps.docs.evict(move.itemId));
      await attempt(() => vectors?.([move.itemId]));
      await attempt(() => dropProposalsNaming(move.itemId));
      await attempt(async () => {
        const swept = await deps.purge.sweepBlobs(move.hashes, system);
        if (swept.deferred > 0) clean = false;
      });
    }
    for (const job of all<{ id: string }>("SELECT id FROM export_jobs WHERE status <> 'running'")) await attempt(() => deps.exports?.delete(job.id, system));
    for (const dir of deps.scratchDirs ?? []) {
      await attempt(() => {
        let names: string[];
        try { names = readdirSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        for (const name of names) rmSync(path.join(dir, name), { recursive: true, force: true });
      });
    }
    await attempt(() => deps.computed?.flush());
    await attempt(compact);
    if (clean) {
      // A move made while this ran keeps its own marker.
      commit(ctx, () => writePending(readPending().filter((p) => !pending.some((done) => done.itemId === p.itemId))));
    }
    return clean;
  }

  const service: VaultMoveService = {
    bindVectors(purge) { vectors = purge; },

    finishPending() {
      finishing ??= finish().catch(() => false).finally(() => { finishing = undefined; });
      return finishing;
    },

    async preview(caller, itemId) {
      deps.vault.checkImportAllowed(caller, 1);
      await service.finishPending();
      deps.vault.sweepStaged();
      const built = plan(itemId);
      const now = ctx.now();
      const confirmToken = confirmations.issue({ action: SAVESPHERE_VAULT_MOVE_ACTION, digest: built.digest, bindingId: (caller.stepUp as { bindingId: string }).bindingId, now });
      return {
        action: SAVESPHERE_VAULT_MOVE_ACTION, consequenceClass: ['database-write', 'filesystem-write'], itemId, title: built.entry.title, textBytes: built.textBytes,
        files: built.files.map(({ name, size, shared }) => ({ name, size, shared })), ...built.counts, warnings: built.warnings, confirmToken, expiresAt: ConfirmationStore.expiresAt(now),
      };
    },

    async apply(caller, input) {
      deps.vault.checkImportAllowed(caller, 1);
      await service.finishPending();
      deps.vault.checkImportAllowed(caller, 1);
      deps.vault.sweepStaged();
      const built = plan(input.itemId);
      // The token is spent by this attempt whatever the outcome.
      const outcome = confirmations.consumeDetailed({ token: input.confirmToken, action: SAVESPHERE_VAULT_MOVE_ACTION, digest: built.digest, bindingId: (caller.stepUp as { bindingId: string }).bindingId, now: ctx.now() });
      if (outcome === 'invalid') throw new VaultError('confirmation-required', 'Preview the move first and confirm with its token.');
      if (outcome === 'digest-mismatch') throw new VaultError('stale-plan', 'The item changed since the preview. Preview the move again.');
      if (built.files.length > 0 && input.moveFiles !== true) throw new VaultError('invalid', 'Confirm that the files are to be moved into the vault.');

      const vaultItemId = ctx.newId();
      const staged: string[] = [];
      try {
        for (const file of built.files) {
          if (deps.blobs === undefined) throw new VaultError('invalid', 'The files of this item cannot be read.');
          let source: AsyncIterable<Uint8Array> | Uint8Array[] = [];
          try {
            if (file.size > 0) source = await deps.blobs.open(file.sha256);
          } catch {
            throw new VaultError('invalid', `The file "${file.name}" is missing on the Hub. Nothing was changed.`);
          }
          const written = await deps.vault.stageFile(caller, vaultItemId, file, source);
          staged.push(written.id);
          if (written.sha256 !== file.sha256) throw new VaultError('invalid', `The file "${file.name}" is damaged on the Hub. Nothing was changed.`);
        }
        // Encrypting took time: the item must still be what was previewed. From here on everything is synchronous.
        if (plan(input.itemId).digest !== built.digest) throw new VaultError('stale-plan', 'The item changed during the move. Preview the move again.');
        deps.vault.checkImportAllowed(caller, 1);
      } catch (error) {
        deps.vault.discardStaged(staged);
        throw error;
      }

      db.exec('PRAGMA secure_delete = ON');
      try {
        commit(ctx, () => {
          const stored = deps.vault.importItems(caller, [{ ...built.entry, id: vaultItemId }], { keepIds: true }).ids[0]!;
          if (stored !== vaultItemId) throw new VaultError('invalid', 'The item could not be moved. Try again.');
          deps.vault.attachStaged(vaultItemId, staged);
          scrubRows(input.itemId, built.threadIds);
          const hashes = deps.purge.removeForMove(input.itemId, caller.actor);
          const at = ctx.now();
          dropUploads(hashes, at);
          // A finished upload still waiting (an import package above all) is a plain copy that may hold this item's text.
          const waiting = releaseCompletedUploads(db, 'all', at);
          writePending([...readPending(), { itemId: input.itemId, hashes: [...new Set([...hashes, ...waiting])] }]);
          auditEvent(ctx, {
            event: 'savesphere.item-moved-to-vault', actor: caller.actor, at, dedupeKey: `item.vault-moved:${input.itemId}`,
            detail: { itemId: input.itemId, vaultItemId, files: built.files.length, versions: built.counts.versions, comments: built.counts.comments, shares: built.counts.shares, publicLinks: built.counts.publicLinks },
          });
        });
      } catch (error) {
        // The vault's in-memory index may hold the rolled-back entry: lock rather than list an item that is not there.
        deps.vault.lock(caller.actor);
        deps.vault.discardStaged(staged);
        throw error;
      }
      const clean = await service.finishPending();
      return { vaultItemId, cleanupPending: !clean };
    },
  };
  return service;
}
