import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contentFragment, createNoteDoc } from '@dude-devtools/savesphere-doc';
import { SAVESPHERE_IMPORT_REFUSALS } from '@dude-devtools/contracts/hub';
import { planBlobGc } from '../../blobs/blob-gc.js';
import type { UploadHub } from '../../server/uploads-test-helpers.js';
import { openExportLibrary } from '../export/export-fixture.js';
import type { ExportLibrary } from '../export/export-fixture.js';
import { addParagraph, addWikilink, replica } from '../docs/doc-test-helpers.js';
import { IMPORT_REFUSAL_MESSAGES, ImportError, classifyImportFailure, rewriteWikilinkTargets } from './import-service.js';
import { ImportRefusal } from './import-package.js';
import { EXPORT_PASSPHRASE, callerFor, exportPackage, filesUnder, principalFor, startHub, structureOf, uploadFile } from './import-fixture.js';

/**
 * The import service on its own (Milestone 886): the order of work, what a failure leaves behind, one import at a time, the ceilings and the small pure pieces.
 */
let lib: ExportLibrary;
let plain: string;
let vaulted: string;
const open: UploadHub[] = [];
let failNext = false;
let gate: Promise<void> | undefined;
let reached: (() => void) | undefined;
const hooks = {
  inTransaction: () => { if (failNext) throw new Error('boom: a content-free fault'); },
  afterVerify: async () => { reached?.(); if (gate !== undefined) await gate; },
};
const fresh = async (extra: Parameters<typeof startHub>[0] = {}): Promise<UploadHub> => { const hub = await startHub({ imports: { hooks }, ...extra }); open.push(hub); return hub; };

beforeAll(async () => {
  lib = await openExportLibrary({ vaultItems: 2 });
  plain = (await exportPackage(lib.hub)).file;
  vaulted = (await exportPackage(lib.hub, { passphrase: EXPORT_PASSPHRASE })).file;
}, 120_000);
afterAll(async () => { for (const hub of open) await hub.close(); await lib.exports.idle(); await lib.hub.close(); });

/**
 * `structureOf` with the id of every DERIVED (`source = 'wikilink'`) link replaced by a content key. A derived link is minted by the materializer from the note body, on whichever Hub
 * runs it and whenever it runs, so its id is never part of what an import preserves (the package of this fixture was written before the source Hub had materialized it); a failed
 * attempt also consumes ids, so the retry mints a later one. Manual links, items, collections, tags and attachments keep their exact ids and are compared exactly.
 */
const stableStructureOf = (hub: UploadHub): Record<string, unknown> => {
  const structure = structureOf(hub);
  const links = (structure['links'] as Array<Record<string, unknown>>)
    .map((link) => (link['source'] === 'wikilink' ? { ...link, id: `derived|${String(link['from_item_id'])}|${String(link['from_block_id'])}|${String(link['to_item_id'])}|${String(link['label'])}` } : link))
    .sort((a, b) => String(a['id']).localeCompare(String(b['id'])));
  return { ...structure, links };
};

const run = async (hub: UploadHub, file: string, request: { exportPassphrase?: string; skipVault?: boolean; mode?: 'into-empty' | 'merge-as-copies' } = {}) => {
  const uploadId = await uploadFile(hub, file);
  return hub.ss!.imports!.start({ uploadId, ...request }, callerFor(hub), principalFor(hub)).done;
};

describe('a failure after the originals are stored', () => {
  it('commits nothing, leaves only orphan blobs the garbage collector would remove, and a retry then succeeds exactly', async () => {
    const hub = await fresh();
    const uploadId = await uploadFile(hub, plain);
    const stored = filesUnder(hub.hub.paths.blobsDir);
    const packageRefs = hub.rows<{ n: number }>('SELECT COUNT(*) AS n FROM blob_refs')[0]!.n;

    failNext = true;
    const failed = await hub.ss!.imports!.start({ uploadId }, callerFor(hub), principalFor(hub)).done;
    failNext = false;
    expect(failed).toMatchObject({ status: 'failed', error: 'failed', items: 0 });

    // Not one content row, feed row, document, link, tag or reference was committed.
    for (const table of ['items', 'collections', 'tags', 'item_tags', 'collection_members', 'links', 'attachments', 'doc_state', 'doc_updates', 'doc_blocks', 'change_feed', 'tombstones']) {
      expect(hub.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n, table).toBe(0);
    }
    expect(hub.rows<{ n: number }>("SELECT COUNT(*) AS n FROM blob_refs WHERE owner_kind = 'attachment'")[0]!.n).toBe(0);
    expect(hub.rows<{ n: number }>('SELECT COUNT(*) AS n FROM blob_refs')[0]!.n).toBe(packageRefs);

    // The originals ARE in the blob store, recorded and unreferenced: exactly what the garbage collector removes after its grace period; the uploaded package is not among them.
    const orphans = filesUnder(hub.hub.paths.blobsDir).filter((file) => !stored.includes(file));
    expect(orphans.length).toBe(3);
    const plan = planBlobGc(hub.sdb.db, { graceMs: 0, now: hub.clock.t + 1000 });
    expect(plan.blobs.map((b) => b.sha256).sort()).toEqual(orphans.map((file) => path.basename(file)).sort());
    expect(plan.blobs.every((b) => b.state === 'ok')).toBe(true);
    // The refusal is audited with the closed code only.
    const refused = hub.hub.hub.db.prepare("SELECT detail_json FROM audit_events WHERE event = 'savesphere.import-refused'").all() as unknown as Array<{ detail_json: string }>;
    expect(refused.map((r) => JSON.parse(r.detail_json))).toEqual([expect.objectContaining({ reason: 'failed', stage: 'apply' })]);
    expect(JSON.stringify(refused)).not.toContain('boom');
    expect(hub.rows('SELECT status, error FROM import_jobs')).toEqual([{ status: 'failed', error: 'failed' }]);

    // Nothing of the failed attempt is in the way of the next one: same ids, same package, complete and equal.
    const retry = await hub.ss!.imports!.start({ uploadId }, callerFor(hub), principalFor(hub)).done;
    expect(retry).toMatchObject({ status: 'complete', items: 7, attachments: 4 });
    // The materializer derives the wikilinks on a 750 ms real timer, and this fixture never flushes it: on a fast runner the whole file finishes before the source Hub's timer fires, so
    // its derived link would be missing from the comparison. Run both Hubs' pending passes now, so the comparison never depends on the wall clock.
    lib.hub.ss!.docs.materializer.flush();
    hub.ss!.docs.materializer.flush();
    expect(stableStructureOf(hub)).toEqual(stableStructureOf(lib.hub));
    expect((stableStructureOf(hub)['links'] as Array<{ source: string }>).some((link) => link.source === 'wikilink')).toBe(true);
    hub.ss!.notes.search.checkIndex();
    expect(filesUnder(hub.hub.paths.blobsDir).filter((file) => !stored.includes(file))).toEqual(orphans);
  }, 120_000);

  it('after the vault was written inside the same transaction, locks the vault again and leaves no vault row', async () => {
    const hub = await fresh();
    hub.ss!.vault!.create(callerFor(hub));
    failNext = true;
    const failed = await run(hub, vaulted, { exportPassphrase: EXPORT_PASSPHRASE });
    failNext = false;
    expect(failed).toMatchObject({ status: 'failed', error: 'failed', vaultItems: 0, includesVault: false });
    expect(hub.rows<{ n: number }>('SELECT COUNT(*) AS n FROM vault_items')[0]!.n).toBe(0);
    expect(hub.rows<{ n: number }>('SELECT COUNT(*) AS n FROM items')[0]!.n).toBe(0);
    expect(hub.ss!.vault!.isUnlocked()).toBe(false);
    hub.ss!.vault!.unlock(callerFor(hub));
    const retry = await run(hub, vaulted, { exportPassphrase: EXPORT_PASSPHRASE });
    expect(retry).toMatchObject({ status: 'complete', vaultItems: 2, includesVault: true });
  }, 120_000);
});

describe('the uploaded package (a plain copy of the library)', () => {
  it('is released and deleted when the import succeeds, unless something else references the same bytes', async () => {
    const hub = await fresh();
    const refsOf = (sha: string): string[] => hub.rows<{ owner_kind: string }>('SELECT owner_kind FROM blob_refs WHERE blob_sha256 = ?', sha).map((r) => r.owner_kind);
    const shaOf = (id: string): string => hub.rows<{ sha: string }>('SELECT blob_sha256 AS sha FROM uploads WHERE id = ?', id)[0]!.sha;
    const onDisk = (sha: string): boolean => filesUnder(hub.hub.paths.blobsDir).some((file) => path.basename(file) === sha);

    const uploadId = await uploadFile(hub, plain);
    const sha = shaOf(uploadId);
    expect(await hub.ss!.imports!.start({ uploadId, mode: 'merge-as-copies' }, callerFor(hub), principalFor(hub)).done).toMatchObject({ status: 'complete' });
    expect(refsOf(sha)).toEqual([]);
    expect(onDisk(sha)).toBe(false);
    expect(hub.rows('SELECT state, name FROM uploads WHERE id = ?', uploadId)).toEqual([{ state: 'expired', name: null }]);

    const again = await uploadFile(hub, plain);
    hub.sdb.db.prepare("INSERT INTO blob_refs(blob_sha256, owner_kind, owner_id, created_at) VALUES(?, 'attachment', 'keep', '2026-03-01T00:00:00.000Z')").run(sha);
    expect(await hub.ss!.imports!.start({ uploadId: again, mode: 'merge-as-copies' }, callerFor(hub), principalFor(hub)).done).toMatchObject({ status: 'complete' });
    expect(refsOf(sha)).toEqual(['attachment']);
    expect(onDisk(sha)).toBe(true);
  }, 120_000);
});

describe('one import at a time, and the package must be the owner\'s finished upload', () => {
  it('refuses a second start while one runs, then accepts it', async () => {
    const hub = await fresh();
    const uploadId = await uploadFile(hub, plain);
    let release!: () => void;
    gate = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { reached = resolve; });
    const first = hub.ss!.imports!.start({ uploadId, mode: 'merge-as-copies' }, callerFor(hub), principalFor(hub));
    await entered;
    expect(first.job.status).toBe('running');
    expect(hub.ss!.imports!.get(first.job.id)).toMatchObject({ status: 'running' });
    expect((await hub.ss!.imports!.preview(uploadId, principalFor(hub))).summary.running).toBe(true);
    expect(() => hub.ss!.imports!.start({ uploadId, mode: 'merge-as-copies' }, callerFor(hub), principalFor(hub))).toThrowError(expect.objectContaining({ code: 'in-progress' }) as Error);
    release();
    gate = undefined; reached = undefined;
    expect((await first.done).status).toBe('complete');
    expect(hub.ss!.imports!.list().map((j) => j.id)).toEqual([first.job.id]);
    await hub.ss!.imports!.idle();
  }, 120_000);

  it('answers an unknown upload, another principal\'s upload and an unfinished upload without confirming which', async () => {
    const hub = await fresh();
    const imports = hub.ss!.imports!;
    const uploadId = await uploadFile(hub, plain);
    await expect(imports.preview('does-not-exist', principalFor(hub))).rejects.toMatchObject({ code: 'not-found' });
    await expect(imports.preview(uploadId, { kind: 'owner', id: 'someone-else' })).rejects.toMatchObject({ code: 'not-found' });
    expect(() => imports.digestFor(uploadId, { kind: 'device', id: hub.ownerId })).toThrowError(expect.objectContaining({ code: 'not-found' }) as Error);
    const open1 = await hub.create({ size: 1000, chunkSize: 1024 * 1024, name: 'half.tar.gz', mime: 'application/gzip' });
    await expect(imports.preview(open1.json.uploadId as string, principalFor(hub))).rejects.toBeInstanceOf(ImportError);
    await expect(imports.preview(open1.json.uploadId as string, principalFor(hub))).rejects.toMatchObject({ code: 'upload-not-complete' });
    expect(hub.rows<{ n: number }>('SELECT COUNT(*) AS n FROM import_jobs')[0]!.n).toBe(0);
  }, 60_000);
});

describe('the ceilings are enforced again on import', () => {
  it('refuses a package whose notes exceed the state ceiling this Hub is configured with', async () => {
    const hub = await fresh({ imports: { hooks, limits: { stateBytes: 40 } } });
    const job = await run(hub, plain);
    expect(job).toMatchObject({ status: 'failed', error: 'state-too-large' });
    expect(hub.rows<{ n: number }>('SELECT COUNT(*) AS n FROM items')[0]!.n).toBe(0);
  }, 60_000);

  it('refuses a package with more entries than the Hub allows', async () => {
    const hub = await fresh({ imports: { hooks, limits: { maxEntries: 3 } } });
    expect(await run(hub, plain)).toMatchObject({ status: 'failed', error: 'limit-exceeded' });
  }, 60_000);

  it('refuses a manifest or structure over the document ceiling', async () => {
    const hub = await fresh({ imports: { hooks, limits: { jsonBytes: 100 } } });
    expect(await run(hub, plain)).toMatchObject({ status: 'failed', error: 'limit-exceeded' });
  }, 60_000);
});

describe('start-up and bookkeeping', () => {
  it('marks a leftover running job failed as interrupted and removes work directories', async () => {
    const hub = await fresh();
    const dir = path.join(hub.hub.paths.storageDir, 'imports');
    mkdirSync(path.join(dir, '.work-left-over'), { recursive: true });
    hub.sdb.db.prepare("INSERT INTO import_jobs(id, created_at, status, mode) VALUES('left-over', ?, 'running', 'into-empty')").run(new Date(hub.clock.t).toISOString());
    expect(hub.ss!.imports!.recover()).toEqual({ failed: 1 });
    expect(hub.ss!.imports!.get('left-over')).toMatchObject({ status: 'failed', error: 'interrupted' });
    expect(readdirSync(dir).filter((n) => n.startsWith('.work-'))).toEqual([]);
    expect(existsSync(dir)).toBe(true);
  });

  it('keeps the newest 25 finished jobs', async () => {
    const hub = await fresh({ imports: { hooks, maxRetained: 2 } });
    for (let i = 0; i < 4; i += 1) { hub.clock.t += 1000; await run(hub, plain, { mode: 'merge-as-copies' }); }
    expect(hub.ss!.imports!.list()).toHaveLength(2);
  }, 120_000);

  it('has a message for every closed reason code and classifies unknown errors as a generic failure that carries nothing', () => {
    for (const reason of SAVESPHERE_IMPORT_REFUSALS) expect(IMPORT_REFUSAL_MESSAGES[reason].length).toBeGreaterThan(5);
    expect(classifyImportFailure(new ImportRefusal('part-damaged'))).toBe('part-damaged');
    expect(classifyImportFailure(new Error('secret title in a message'))).toBe('failed');
    expect(classifyImportFailure(Object.assign(new Error('x'), { code: 'ENOSPC' }))).toBe('write-failed');
  });
});

describe('rewriting wikilink targets for merge-as-copies', () => {
  it('points every wikilink at the new id, keeps block ids and text, and leaves unknown targets alone', () => {
    const r = replica();
    const updates = r.edit((f) => {
      const p = addParagraph(f, 'blk-1', 'See ');
      addWikilink(p, 'old-a', 'A');
      addWikilink(p, 'old-b', 'B');
      addWikilink(p, 'unmapped', 'C');
    });
    const state = Y.encodeStateAsUpdate((() => { const d = createNoteDoc(); for (const u of updates) Y.applyUpdate(d, u); return d; })());
    const rewritten = rewriteWikilinkTargets(state, new Map([['old-a', 'new-a'], ['old-b', 'new-b']]));
    const doc = createNoteDoc();
    Y.applyUpdate(doc, rewritten);
    const xml = contentFragment(doc).toString();
    expect(xml).toContain('targetItemId="new-a"');
    expect(xml).toContain('targetItemId="new-b"');
    expect(xml).toContain('targetItemId="unmapped"');
    expect(xml).not.toContain('old-a');
    expect(xml).toContain('blockId="blk-1"');
    expect(xml).toContain('See ');
    // Nothing to rewrite: the very same bytes come back.
    expect(rewriteWikilinkTargets(state, new Map([['elsewhere', 'x']]))).toBe(state);
  });
});
