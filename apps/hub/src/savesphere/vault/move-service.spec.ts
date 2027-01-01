import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';
import { captureUpdates } from '@dude-devtools/savesphere-doc';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { OWNER_PRINCIPAL, openAttachmentsFixture } from '../attachments-fixture.js';
import { createCommentService } from '../sharing/comment-service.js';
import { OWNER } from '../notes-fixture.js';
import { addParagraph, replica } from '../docs/doc-test-helpers.js';
import { createDocServices } from '../docs/wire.js';
import { createExportService } from '../export/export-service.js';
import { createPurgeService } from '../purge-service.js';
import { createVaultMoveService } from './move-service.js';
import { memoryMachineKeys } from './vault-fixture.js';
import { createVaultService } from './vault-service.js';
import type { VaultCaller } from './vault-types.js';

/** One string planted everywhere the item's text can reach: after the move it must be in no row, no stored blob, no file and no database page. */
const MARKER = 'zebramarkerqx';
const open: Array<() => void> = [];
afterEach(() => { for (const close of open.splice(0)) close(); });

function fixture() {
  const base = openAttachmentsFixture('2026-06-01T00:00:00.000Z');
  const docs = createDocServices({ ctx: base.ctx, links: base.links });
  base.bindDocs({ ensureDoc: (id) => docs.ensureDoc(id), copyDoc: (from, to) => { docs.copyDoc(from, to); } });
  const purge = createPurgeService(base.ctx, { items: base.items, attachments: base.attachments, docs, blobs: base.blobs });
  const vault = createVaultService(base.ctx, { machineKeys: memoryMachineKeys() });
  const exportsDir = path.join(base.paths.storageDir, 'exports');
  const exports = createExportService(base.ctx, {
    exportsDir, blobs: base.blobs, docs, items: base.items, collections: base.collections, tags: base.tags, links: base.links, attachments: base.attachments,
  });
  const scratch = path.join(exportsDir, 'decks');
  const vectorCalls: string[] = [];
  const move = createVaultMoveService(base.ctx, { vault, purge, docs, computed: base.structure.computed, exports, blobs: base.blobs, scratchDirs: [scratch] });
  move.bindVectors((ids) => { vectorCalls.push(...ids); });
  const caller = (): VaultCaller => ({ actor: OWNER, stepUp: { kind: 'step-up', bindingId: 'session-1', verifiedAt: base.now() } });
  vault.create(caller());
  open.push(() => { vault.dispose(); docs.dispose(); base.close(); });
  return { ...base, docs, purge, vault, exports, exportsDir, scratch, move, vectorCalls, caller };
}
type Fixture = ReturnType<typeof fixture>;

const count = (fx: Fixture, sql: string): number => (fx.db.prepare(sql).get() as { n: number }).n;

/** Every text or blob value of every table (the vault's own rows are ciphertext) that holds the marker. */
function rowsHolding(fx: Fixture): string[] {
  const found: string[] = [];
  const tables = fx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as unknown as Array<{ name: string }>;
  for (const { name } of tables) {
    for (const row of fx.db.prepare(`SELECT * FROM "${name}"`).all() as unknown as Array<Record<string, unknown>>) {
      for (const [column, value] of Object.entries(row)) {
        const text = typeof value === 'string' ? value : value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : '';
        if (text.toLowerCase().includes(MARKER)) found.push(`${name}.${column}`);
      }
    }
  }
  return found;
}

function filesHolding(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).toString('latin1').toLowerCase().includes(MARKER));
}

/** A note holding the marker in its title, body, annotations, comments, tag-free derived data, history, Copilot thread, jobs and an attached file. */
async function planted(fx: Fixture): Promise<{ itemId: string; otherId: string; attachmentSha: string; sharedSha: string }> {
  const note = fx.items.create({ type: 'note', title: `${MARKER} title` }, OWNER);
  const author = replica(fx.docs.getState(note.id).state);
  for (const update of author.edit((f) => addParagraph(f, 'b1', `body holds ${MARKER} and more words to make a long line`))) fx.docs.applyUpdate(note.id, update, null);
  fx.docs.materializer.run(note.id);

  const own = await fx.upload(new TextEncoder().encode(`file only here ${MARKER}`), { name: `${MARKER}.pdf`, mime: 'application/pdf' });
  const attachment = fx.attachments.add(note.id, { uploadId: own }, OWNER, OWNER_PRINCIPAL);
  const other = fx.items.create({ type: 'note', title: 'keeps the shared file' }, OWNER);
  const sharedBytes = new TextEncoder().encode('a file both notes hold');
  fx.attachments.add(other.id, { uploadId: await fx.upload(sharedBytes, { name: 'shared.txt', mime: 'text/plain' }) }, OWNER, OWNER_PRINCIPAL);
  const shared = fx.attachments.add(note.id, { uploadId: await fx.upload(sharedBytes, { name: 'shared.txt', mime: 'text/plain' }) }, OWNER, OWNER_PRINCIPAL);

  const layer = fx.docs.ensurePdfAnnotationLayer(note.id, attachment.id);
  const doc = new Y.Doc();
  let n = 0;
  const annotations = new AnnotationLayer(doc, { newId: () => `c${(n += 1)}` });
  for (const update of captureUpdates(doc, () => annotations.addComment({ pageIndex: 0, target: { point: [1, 1] }, text: `annotation ${MARKER}` }))) fx.docs.applyUpdate({ itemId: note.id, docId: layer.docId }, update, null);
  fx.docs.annotations.run(note.id);

  createCommentService({ ctx: fx.ctx, docs: () => fx.docs }).create(note.id, { kind: 'item' }, `comment ${MARKER}`, { kind: 'owner', id: 'owner-1', name: 'Owner' });
  fx.items.update(note.id, { basedOnRevision: fx.items.get(note.id)!.revision, patch: { title: `${MARKER} renamed` } }, OWNER);
  fx.docs.createSnapshot(note.id, 'named', { label: 'keep' });

  const at = new Date(fx.now()).toISOString();
  const summary = (id: string, itemId: string | null, collectionId: string | null): void => {
    fx.db.prepare(
      `INSERT INTO summaries(id, target_kind, item_id, collection_id, summary, points, source, has_unsupported, processor, processor_version, provider_id, model, source_hash, covered_items, covered_passages, candidate_items, dropped_passages, created_at)
       VALUES(?, ?, ?, ?, ?, '[]', 'notes', 0, 'p', '1', 'x', 'm', ?, 1, 1, 1, 0, ?)`,
    ).run(id, itemId === null ? 'notebook' : 'item', itemId, collectionId, `summary ${MARKER}`, 'a'.repeat(64), at);
  };
  const notebook = fx.collections.create({ name: 'Notebook' }, OWNER);
  summary('s1', note.id, null);
  summary('s2', null, notebook.id);
  const turn = (question: string, answer: string): string => JSON.stringify([{ id: 't1', question, answer, claims: [], source: 'notes' }]);
  fx.db.prepare("INSERT INTO copilot_threads(id, title, provider_id, model, turns, messages, created_at, updated_at) VALUES('th1', 'q', 'x', 'm', 1, ?, ?, ?)").run(turn(`what about ${MARKER} title`, 'yes'), at, at);
  fx.db.prepare("INSERT INTO copilot_threads(id, title, provider_id, model, turns, messages, created_at, updated_at) VALUES('th2', 'unrelated', 'x', 'm', 1, ?, ?, ?)").run(turn('unrelated', 'nothing'), at, at);
  fx.db.prepare("INSERT INTO jobs(id, kind, payload_json, state, result_json, run_after, created_at, updated_at) VALUES('j1', 'noop', ?, 'succeeded', ?, 0, 0, 0)").run(JSON.stringify({ itemId: note.id }), JSON.stringify({ summary: MARKER }));
  fx.db.prepare("INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at) VALUES('r1', 'ai-organize', ?, 1, ?, ?)").run(note.id, JSON.stringify({ title: MARKER }), at);
  mkdirSync(fx.scratch, { recursive: true });
  writeFileSync(path.join(fx.scratch, 'deck.tsv'), `front ${MARKER}`);
  writeFileSync(path.join(fx.exportsDir, 'old.zip'), `package ${MARKER}`);
  fx.db.prepare("INSERT INTO export_jobs(id, created_at, status, with_secrets, file) VALUES('e1', ?, 'complete', 0, 'old.zip')").run(at);
  return { itemId: note.id, otherId: other.id, attachmentSha: attachment.sha256, sharedSha: shared.sha256 };
}

const blobFile = (fx: Fixture, sha: string): string => path.join(fx.paths.blobsDir, sha.slice(0, 2), sha.slice(2, 4), sha);

describe('vault move (PD-287)', () => {
  it('moves the item and leaves the marker in no table, blob, file or database page', async () => {
    const fx = fixture();
    const { itemId, otherId, attachmentSha, sharedSha } = await planted(fx);
    expect(rowsHolding(fx).length).toBeGreaterThan(5);

    const preview = await fx.move.preview(fx.caller(), itemId);
    expect(preview).toMatchObject({ itemId, comments: 1, copilotThreads: 1, exportPackages: 1 });
    expect(preview.files.map((f) => f.name)).toEqual([`${MARKER}.pdf`, 'shared.txt']);
    expect(preview.warnings[0]).toMatch(/Older backups.*still hold the plain text/);
    expect(preview.warnings.join('\n')).toMatch(/Markdown mirror folders on your computers[\s\S]*Recycle Bin/);

    const moved = await fx.move.apply(fx.caller(), { itemId, confirmToken: preview.confirmToken, moveFiles: true });
    expect(moved.cleanupPending).toBe(false);

    expect(rowsHolding(fx)).toEqual([]);
    expect(filesHolding(fx.paths.blobsDir)).toEqual([]);
    expect(filesHolding(fx.exportsDir)).toEqual([]);
    expect(filesHolding(path.dirname(fx.paths.saveSphereDbPath))).toEqual([]);
    expect(existsSync(blobFile(fx, attachmentSha))).toBe(false);
    expect(existsSync(blobFile(fx, sharedSha))).toBe(true);
    expect(fx.items.get(otherId)).toBeDefined();
    expect(count(fx, "SELECT COUNT(*) AS n FROM copilot_threads")).toBe(1);
    expect(fx.vectorCalls).toContain(itemId);

    const stored = fx.vault.listFiles(moved.vaultItemId);
    expect(stored.map((f) => f.name)).toEqual([`${MARKER}.pdf`, 'shared.txt']);
    expect(Buffer.from(fx.vault.getFileChunk(OWNER, moved.vaultItemId, stored[0]!.id, 0)).toString()).toBe(`file only here ${MARKER}`);
    expect(preview.files.map((f) => f.shared)).toEqual([false, true]);
    const vaulted = fx.vault.getItem(OWNER, moved.vaultItemId);
    expect(vaulted.title).toBe(`${MARKER} renamed`);
    for (const part of ['body holds', `annotation ${MARKER}`, `comment ${MARKER}`]) expect(vaulted.fields['body']).toContain(part);
    expect(fx.outbox().filter((r) => r.event === 'savesphere.item-moved-to-vault').map((r) => r.payload_json).join()).not.toContain(MARKER);
  });

  it('discards uploads still waiting to be imported or attached, but not a guest\'s, and does not run during an import', async () => {
    const fx = fixture();
    const { itemId } = await planted(fx);
    const waiting = await fx.upload(new TextEncoder().encode(`an import package holding ${MARKER}`), { name: 'export.zip' });
    const guests = await fx.upload(new TextEncoder().encode('a guest is still sending this'), { principal: { kind: 'guest', id: 'guest-1' } });
    const sha = (id: string): string => (fx.db.prepare('SELECT blob_sha256 AS sha FROM uploads WHERE id = ?').get(id) as { sha: string }).sha;
    const waitingSha = sha(waiting);

    fx.db.prepare("INSERT INTO import_jobs(id, created_at, status, mode, bytes) VALUES('i1', '2026-06-01T00:00:00.000Z', 'running', 'into-empty', 1)").run();
    await expect(fx.move.preview(fx.caller(), itemId)).rejects.toThrow(/An import is running/);
    fx.db.prepare("DELETE FROM import_jobs").run();

    const preview = await fx.move.preview(fx.caller(), itemId);
    expect(preview.warnings.join('\n')).toMatch(/waiting to be imported or attached are discarded/);
    await fx.move.apply(fx.caller(), { itemId, confirmToken: preview.confirmToken, moveFiles: true });

    expect(existsSync(blobFile(fx, waitingSha))).toBe(false);
    expect(fx.db.prepare('SELECT state, name FROM uploads WHERE id = ?').get(waiting)).toEqual({ state: 'expired', name: null });
    expect(fx.db.prepare('SELECT state FROM uploads WHERE id = ?').get(guests)).toEqual({ state: 'complete' });
    expect(existsSync(blobFile(fx, sha(guests)))).toBe(true);
  });

  it('cannot move without both steps: no token, another state, files unconfirmed or a locked vault move nothing', async () => {
    const fx = fixture();
    const { itemId } = await planted(fx);
    const unchanged = (): void => { expect(fx.items.get(itemId)).toBeDefined(); expect(count(fx, 'SELECT COUNT(*) AS n FROM vault_items')).toBe(0); };
    const apply = (confirmToken: string, moveFiles = true) => fx.move.apply(fx.caller(), { itemId, confirmToken, moveFiles });

    await expect(apply('made-up')).rejects.toMatchObject({ code: 'confirmation-required' });
    unchanged();
    let preview = await fx.move.preview(fx.caller(), itemId);
    unchanged();
    await expect(apply(preview.confirmToken, false)).rejects.toMatchObject({ code: 'invalid' });
    await expect(apply(preview.confirmToken)).rejects.toMatchObject({ code: 'confirmation-required' });
    preview = await fx.move.preview(fx.caller(), itemId);
    fx.items.update(itemId, { basedOnRevision: fx.items.get(itemId)!.revision, patch: { title: 'changed' } }, OWNER);
    await expect(apply(preview.confirmToken)).rejects.toMatchObject({ code: 'stale-plan' });
    await expect(fx.move.preview({ actor: OWNER }, itemId)).rejects.toMatchObject({ code: 'step-up-required' });
    preview = await fx.move.preview(fx.caller(), itemId);
    fx.vault.lock(OWNER);
    await expect(apply(preview.confirmToken)).rejects.toMatchObject({ code: 'locked' });
    unchanged();
  });

  it('a file that cannot be read stops the move with nothing lost, and the move works once it is back', async () => {
    const fx = fixture();
    const { itemId, sharedSha } = await planted(fx);
    const file = blobFile(fx, sharedSha);
    const bytes = readFileSync(file);
    writeFileSync(file, 'damaged bytes of another length entirely, to be refused');
    let preview = await fx.move.preview(fx.caller(), itemId);
    await expect(fx.move.apply(fx.caller(), { itemId, confirmToken: preview.confirmToken, moveFiles: true })).rejects.toMatchObject({ code: 'invalid' });
    expect(fx.items.get(itemId)).toBeDefined();
    for (const table of ['vault_items', 'vault_files', 'vault_file_chunks']) expect(count(fx, `SELECT COUNT(*) AS n FROM ${table}`), table).toBe(0);
    expect(count(fx, 'SELECT COUNT(*) AS n FROM attachments')).toBe(3);
    writeFileSync(file, bytes);
    preview = await fx.move.preview(fx.caller(), itemId);
    const moved = await fx.move.apply(fx.caller(), { itemId, confirmToken: preview.confirmToken, moveFiles: true });
    expect(fx.vault.listFiles(moved.vaultItemId)).toHaveLength(2);
  });

  it('carries up to 1 MiB of text into the note and refuses more', async () => {
    const fx = fixture();
    const withBody = (size: number): string => {
      const note = fx.items.create({ type: 'note', title: 'long' }, OWNER);
      const author = replica(fx.docs.getState(note.id).state);
      // Paragraphs of one update each (an update is bounded), joined by a blank line in the text.
      for (let i = 0, left = size; left > 0; i += 1, left -= 200_002) {
        for (const update of author.edit((f) => addParagraph(f, `b${i}`, 'x'.repeat(Math.min(200_000, left))))) fx.docs.applyUpdate(note.id, update, null);
      }
      fx.docs.materializer.run(note.id);
      return note.id;
    };
    // What the Markdown adds between paragraphs is measured once, so the notes below land exactly on the limit and one byte past it.
    const overhead = (await fx.move.preview(fx.caller(), withBody(1_000_100))).textBytes - 1_000_100 + 0;
    const at = 1024 * 1024 - overhead;
    const fits = withBody(at);
    const preview = await fx.move.preview(fx.caller(), fits);
    expect(preview.textBytes).toBe(1024 * 1024);
    const moved = await fx.move.apply(fx.caller(), { itemId: fits, confirmToken: preview.confirmToken });
    expect(fx.vault.getItem(OWNER, moved.vaultItemId).fields['body']).toHaveLength(1024 * 1024);
    await expect(fx.move.preview(fx.caller(), withBody(at + 1))).rejects.toMatchObject({ code: 'limit-exceeded' });
  });

  it('a failure inside the move leaves the item unmoved; a failure after it finishes on retry', async () => {
    const fx = fixture();
    const { itemId } = await planted(fx);
    let preview = await fx.move.preview(fx.caller(), itemId);
    fx.db.exec("CREATE TRIGGER break_move BEFORE DELETE ON items BEGIN SELECT RAISE(ABORT, 'boom'); END");
    await expect(fx.move.apply(fx.caller(), { itemId, confirmToken: preview.confirmToken, moveFiles: true })).rejects.toThrow('boom');
    expect(fx.items.get(itemId)).toBeDefined();
    expect(count(fx, 'SELECT COUNT(*) AS n FROM vault_items')).toBe(0);
    expect(count(fx, 'SELECT COUNT(*) AS n FROM comment_threads')).toBe(1);
    fx.db.exec('DROP TRIGGER break_move');

    fx.vault.unlock(fx.caller());
    fx.move.bindVectors(() => { throw new Error('vectors down'); });
    preview = await fx.move.preview(fx.caller(), itemId);
    const moved = await fx.move.apply(fx.caller(), { itemId, confirmToken: preview.confirmToken, moveFiles: true });
    expect(moved.cleanupPending).toBe(true);
    expect(fx.items.get(itemId)).toBeUndefined();
    fx.move.bindVectors(() => undefined);
    expect(await fx.move.finishPending()).toBe(true);
    expect(count(fx, "SELECT COUNT(*) AS n FROM settings WHERE key = 'vault_move_pending'")).toBe(0);
  });
});
