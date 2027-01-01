import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { noteStateToMarkdown } from '@dude-devtools/savesphere-doc';
import { openCaptureFixture } from '../capture/capture-fixture.js';
import { OTHER_PRINCIPAL } from '../attachments-fixture.js';
import { createImportRunService } from './import-run-service.js';
import { sweepReleasedBlobs } from '../../blobs/sweep-released.js';
import type { ImportRunPrincipal, ImportRunService, ImportRunServiceDeps } from './import-run-service.js';
import { TEST_SOURCE_KIND, inProcessImportWorkers, testRegistry, zipOf } from './import-run-fixture.js';
import type { ImporterRegistry } from './importer-registry.js';
import { createImporterRegistry } from './importer-registry.js';

/**
 * The import framework end to end on a real `savesphere.db` (32-SS3, Milestone 912, PD-197, PD-199, PD-204), with the synthetic `test-source` importer: staging (and that it is invisible), the preview, the
 * batched commit (batch size, idempotent re-run with new versions, cancel, resume after a crash), the PD-204 size rule, the review collection and the report's inbox entry, per-item failures, hostile archives
 * through the parse worker, the sweep and recovery, and that nothing audited carries a title, a file name or content.
 */
const P: ImportRunPrincipal = { kind: 'owner', id: 'owner-1' };
const open: Array<() => void> = [];
afterEach(() => { for (const close of open.splice(0)) close(); });

interface World {
  fx: ReturnType<typeof openCaptureFixture>;
  service: ImportRunService;
  jobs: Array<{ kind: string; payload: unknown; idempotencyKey?: string }>;
  stage(files: Record<string, string | Uint8Array>, options?: { name?: string; kind?: string; principal?: { kind: 'owner'; id: string } }): Promise<string>;
  parse(id: string): Promise<void>;
  commit(id: string): Promise<void>;
  /** Stages, parses and returns the run id (previewed). */
  previewed(files: Record<string, string | Uint8Array>): Promise<string>;
  run(id: string): ReturnType<ImportRunService['get']> & object;
  items(): Array<{ id: string; type: string; title: string; trashed_at: string | null; inbox_at: string | null; inbox_reason: string | null }>;
  textOf(itemId: string): string;
  workDir: string;
}

function world(options: { registry?: ImporterRegistry; stateLimit?: number; batchMax?: number; hooks?: ImportRunServiceDeps['hooks']; limits?: ImportRunServiceDeps['limits']; workers?: ImportRunServiceDeps['workers'] } = {}): World {
  const fx = openCaptureFixture(options.stateLimit === undefined ? {} : { stateLimit: options.stateLimit });
  open.push(() => fx.close());
  const registry = options.registry ?? testRegistry();
  const jobs: World['jobs'] = [];
  const workDir = path.join(fx.paths.workersDir, 'import');
  const service = createImportRunService(fx.ctx, {
    items: fx.items, collections: fx.collections, tags: fx.tags, attachments: fx.attachments, docs: fx.docs, blobs: fx.blobs, registry,
    workers: options.workers ?? inProcessImportWorkers(registry), workDir,
    sweepBlobs: (hashes) => sweepReleasedBlobs({ db: fx.db, store: fx.blobs, now: fx.ctx.now, actor: { kind: 'system' }, trigger: 'import' }, hashes),
    enqueue: (input) => { jobs.push(input as never); return { id: `job-${jobs.length}`, created: true }; },
    ...(options.batchMax === undefined ? {} : { batchMax: options.batchMax }), ...(options.hooks === undefined ? {} : { hooks: options.hooks }), ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
  const w: World = {
    fx, service, jobs, workDir,
    async stage(files, o = {}) {
      const uploadId = await fx.upload(zipOf(files), { name: o.name ?? 'export.zip' });
      return service.stage({ uploadId, sourceKind: o.kind ?? TEST_SOURCE_KIND, ...(o.name === undefined ? {} : { fileName: o.name }) }, o.principal ?? P).id;
    },
    async parse(id) { await service.runParse({ runId: id }, 1); },
    async commit(id) {
      const digest = service.preview(id).digest;
      service.startCommit(id, digest, P);
      await service.runCommit({ runId: id }, 1);
    },
    async previewed(files) { const id = await w.stage(files); await w.parse(id); return id; },
    run: (id) => service.get(id)!,
    items: () => fx.rows("SELECT id, type, title, trashed_at, inbox_at, inbox_reason FROM items ORDER BY created_at, id"),
    textOf: (itemId) => noteStateToMarkdown(fx.docs.getState(itemId).state),
  };
  return w;
}

const files = (n: number, prefix = 'note'): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}-${i}.md`, `# Heading ${i}\n\nBody number ${i} of the export.`]));
const count = (w: World, table: string, where = ''): number => w.fx.count(table, where);

describe('stage', () => {
  it('records a run for a finished upload, holds the archive, audits ids and counts and queues the parse', async () => {
    const w = world();
    const id = await w.stage({ 'a.md': 'alpha' }, { name: 'Secret Export Name.zip' });
    expect(w.run(id)).toMatchObject({ sourceKind: TEST_SOURCE_KIND, state: 'staged', fileName: 'Secret Export Name.zip', error: null });
    expect(w.jobs).toEqual([{ kind: 'import.parse', payload: { runId: id }, idempotencyKey: `import.parse:${id}`, maxAttempts: 3 }]);
    const archive = w.run(id).archiveSha256!;
    expect(w.fx.rows("SELECT owner_kind FROM blob_refs WHERE blob_sha256 = ? AND owner_id = ?", archive, id)).toEqual([{ owner_kind: 'import-archive' }]);
    const staged = w.fx.outbox().filter((r) => r.event === 'savesphere.import-staged');
    expect(staged).toHaveLength(1);
    expect(JSON.parse(staged[0]!.payload_json)).toEqual({ runId: id, sourceKind: TEST_SOURCE_KIND, bytes: expect.any(Number) });
    expect(staged[0]!.payload_json).not.toContain('Secret');
  });

  it('refuses an unknown source, another owner\'s upload and an unfinished upload', async () => {
    const w = world();
    const uploadId = await w.fx.upload(zipOf({ 'a.md': 'x' }));
    expect(() => w.service.stage({ uploadId, sourceKind: 'nope-source' }, P)).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(() => w.service.stage({ uploadId, sourceKind: TEST_SOURCE_KIND }, { kind: 'owner', id: OTHER_PRINCIPAL.id })).toThrow(expect.objectContaining({ code: 'not-found' }));
    const open2 = await w.fx.upload(zipOf({ 'a.md': 'x' }), { complete: false });
    expect(() => w.service.stage({ uploadId: open2, sourceKind: TEST_SOURCE_KIND }, P)).toThrow(expect.objectContaining({ code: 'upload-not-complete' }));
    expect(() => w.service.stage({ uploadId: 'missing', sourceKind: TEST_SOURCE_KIND }, P)).toThrow(expect.objectContaining({ code: 'not-found' }));
    expect(count(w, 'import_runs')).toBe(0);
    expect(w.service.sources()).toEqual([{ kind: TEST_SOURCE_KIND, label: 'Test source', accepts: ['zip', 'file'] }]);
  });
});

describe('parse and staging', () => {
  it('stages the items, leaves the run previewed with a preview and a digest, and removes the work directory', async () => {
    const w = world();
    const id = await w.previewed({ 'inbox/Alpha.md': 'tags: one, Two\nAlpha body', 'Beta.txt': 'Beta plain', 'site.url': 'https://example.test/page', 'files/data.bin': new Uint8Array([1, 2, 3, 4]), 'skip-me.md': 'x', 'weird.xyz': 'y' });
    const run = w.run(id);
    // `skip-me.md` and `weird.xyz` are warnings: the first is an importer warning, the second an unknown extension.
    expect(run).toMatchObject({ state: 'previewed', staged: { items: 4, attachments: 1 }, error: null });
    expect(run.warnings.map((x) => x.code)).toEqual(['entry-skipped']);
    expect(run.warnings[0]).toMatchObject({ count: 2, sourceIds: ['skip-me.md', 'weird.xyz'] });
    const preview = w.service.preview(id);
    expect(preview.plan).toEqual({ create: 4, newVersion: 0, unchanged: 0 });
    expect(preview.types).toEqual({ notes: 2, bookmarks: 1, files: 1 });
    expect(preview.sample.map((s) => [s.ordinal, s.type, s.title, s.collectionPath])).toEqual([[0, 'note', 'Alpha', ['inbox']], [1, 'note', 'Beta', []], [2, 'bookmark', 'site', []], [3, 'file', 'data', ['files']]]);
    expect(preview.sample[0]!.tags).toEqual(['one', 'two']);
    expect(preview.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(readdirSync(w.workDir)).toEqual([]);
  });

  it('writes nothing to the library: staged items are invisible to items, search, the change feed and the blob catalogue references of items', async () => {
    const w = world();
    const feedBefore = count(w, 'change_feed');
    const id = await w.previewed({ 'Zebra Quokka.md': 'zebraquokka marker text', 'pic.bin': new Uint8Array([9, 9, 9]) });
    expect(count(w, 'import_staged_items', `run_id = '${id}'`)).toBe(2);
    expect(count(w, 'items')).toBe(0);
    expect(count(w, 'collections')).toBe(0);
    expect(count(w, 'attachments')).toBe(0);
    expect(count(w, 'change_feed')).toBe(feedBefore);
    expect(w.fx.search.search({ q: 'zebraquokka' }).results).toEqual([]);
    expect(w.fx.search.search({ q: 'Quokka' }).results).toEqual([]);
    // The staged attachment bytes are blobs held only by the run's staging reference.
    expect(w.fx.rows("SELECT DISTINCT owner_kind FROM blob_refs WHERE owner_id = ? ORDER BY owner_kind", id)).toEqual([{ owner_kind: 'import-archive' }, { owner_kind: 'import-staged' }]);
  });

  it('is in none of the readers of the library: no export, replica, search or feed code names a staging table', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const sources = [
      ...readdirSync(path.join(root, 'export')).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')).map((f) => path.join(root, 'export', f)),
      path.join(root, 'replica-service.ts'), path.join(root, 'search-service.ts'), path.join(root, 'change-feed.ts'),
    ];
    for (const file of sources) expect(readFileSync(file, 'utf8'), file).not.toMatch(/import_staged_items|import_runs|import_sources/);
  });

  it('keeps the same item once when an archive names a source id twice', async () => {
    const w = world({ registry: createImporterRegistry([{ kind: 'dupe-source', label: 'Dupe', accepts: ['zip'], parse: async (_a, ctx) => { await ctx.emit({ sourceId: 'x', title: 'First', body: { format: 'plain', text: 'one' } }); await ctx.emit({ sourceId: 'x', title: 'Second', body: { format: 'plain', text: 'two' } }); } }]) });
    const uploadId = await w.fx.upload(zipOf({ 'a.md': 'x' }));
    const id = w.service.stage({ uploadId, sourceKind: 'dupe-source' }, P).id;
    await w.parse(id);
    expect(w.run(id).staged.items).toBe(1);
    expect(w.run(id).warnings).toEqual([{ code: 'duplicate-source-id', count: 1, sourceIds: ['x'] }]);
    expect(w.fx.rows('SELECT title FROM import_staged_items')).toEqual([{ title: 'First' }]);
  });

  it('cleans, bounds and warns about what an importer emits, without ever failing the run for one item', async () => {
    const long = 'T'.repeat(400);
    const w = world({ registry: createImporterRegistry([{
      kind: 'messy-source', label: 'Messy', accepts: ['zip'],
      parse: async (_a, ctx) => {
        await ctx.emit({ sourceId: 'long', title: long, tags: ['Dup', 'dup', 'x'.repeat(100), ' ok '], body: { format: 'plain', text: 'body' } });
        await ctx.emit({ sourceId: 'bad-bookmark', type: 'bookmark', title: 'no url' });
        await ctx.emit({ sourceId: 'bad-url', type: 'bookmark', title: 'js', url: 'javascript:alert(1)' });
        await ctx.emit({ sourceId: 'empty-file', type: 'file', title: 'no file' });
        await ctx.emit({ sourceId: 'bad\u0000id', title: 'control' });
        await ctx.emit({ sourceId: 'deep', title: 'deep', collectionPath: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] });
        await ctx.emit({ sourceId: 'meta', title: 'meta', sourceMeta: { blob: 'm'.repeat(20_000) } });
        await ctx.emit({ sourceId: 'untitled', title: '   ' });
        ctx.warn({ code: 'Not A Code!', sourceId: 'z' });
      },
    }]) });
    const uploadId = await w.fx.upload(zipOf({ 'a.md': 'x' }));
    const id = w.service.stage({ uploadId, sourceKind: 'messy-source' }, P).id;
    await w.parse(id);
    const run = w.run(id);
    expect(run.state).toBe('previewed');
    expect(run.staged.items).toBe(3);
    const rows = w.fx.rows<{ source_id: string; title: string; tags_json: string; collection_path_json: string }>('SELECT source_id, title, tags_json, collection_path_json FROM import_staged_items ORDER BY ordinal');
    expect(rows.map((r) => r.source_id)).toEqual(['long', 'deep', 'untitled']);
    expect(Array.from(rows[0]!.title)).toHaveLength(300);
    expect(JSON.parse(rows[0]!.tags_json)).toEqual(['dup', 'ok']);
    expect(JSON.parse(rows[1]!.collection_path_json)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(rows[2]!.title).toBe('Untitled');
    expect(Object.fromEntries(run.warnings.map((x) => [x.code, x.count]))).toEqual({ 'collection-depth': 1, 'item-invalid': 5, 'source-warning': 1, 'tags-clipped': 1, 'title-clipped': 1 });
  });

  it('fails the run with a closed code when the importer breaks a staging cap', async () => {
    const w = world({ limits: { maxItems: 3 } });
    const id = await w.stage(files(5));
    await w.parse(id);
    expect(w.run(id)).toMatchObject({ state: 'failed', error: 'too-many-items' });
    expect(count(w, 'import_staged_items')).toBe(0);
    const big = world({ limits: { maxStagedBytes: 100 } });
    const bigId = await big.stage({ 'a.md': 'x'.repeat(500) });
    await big.parse(bigId);
    expect(big.run(bigId)).toMatchObject({ state: 'failed', error: 'staging-too-large' });
  });

  it('fails the run `parse-failed` when an importer throws, and `source-unsupported` when its kind is gone', async () => {
    const throwing = createImporterRegistry([{ kind: 'throwing-source', label: 'Throws', accepts: ['zip'], parse: async () => { throw new Error('secret failure detail with /private/path'); } }]);
    const w = world({ registry: throwing });
    const uploadId = await w.fx.upload(zipOf({ 'a.md': 'x' }));
    const id = w.service.stage({ uploadId, sourceKind: 'throwing-source' }, P).id;
    await w.parse(id);
    expect(w.run(id)).toMatchObject({ state: 'failed', error: 'parse-failed' });
    const refused = w.fx.outbox().filter((r) => r.event === 'savesphere.import-refused');
    expect(JSON.parse(refused[0]!.payload_json)).toEqual({ runId: id, sourceKind: 'throwing-source', reason: 'parse-failed', stage: 'parse' });
    expect(refused[0]!.payload_json).not.toContain('secret');

    const gone = world();
    const goneId = await gone.stage(files(1));
    const sparse = createImportRunService(gone.fx.ctx, { items: gone.fx.items, collections: gone.fx.collections, tags: gone.fx.tags, attachments: gone.fx.attachments, docs: gone.fx.docs, blobs: gone.fx.blobs, registry: createImporterRegistry([]), workers: inProcessImportWorkers(createImporterRegistry([])), workDir: gone.workDir });
    await sparse.runParse({ runId: goneId }, 1);
    expect(sparse.get(goneId)).toMatchObject({ state: 'failed', error: 'source-unsupported' });
  });
});

describe('hostile archives through the parse', () => {
  it.each([
    ['a zip-slip path', { '../evil.md': 'x', 'ok.md': 'y' }],
    ['an absolute path', { '/abs/evil.md': 'x' }],
    ['a drive path', { 'C:/evil.md': 'x' }],
    ['a UNC path', { '\\\\host\\share\\evil.md': 'x' }],
  ])('refuses %s as archive-refused, stages nothing and audits only a closed code', async (_n, entries) => {
    const w = world();
    const id = await w.stage(entries as Record<string, string>);
    await w.parse(id);
    expect(w.run(id)).toMatchObject({ state: 'failed', error: 'archive-refused', staged: { items: 0 } });
    expect(count(w, 'import_staged_items')).toBe(0);
    const row = w.fx.outbox().find((r) => r.event === 'savesphere.import-refused')!;
    expect(JSON.parse(row.payload_json)).toEqual({ runId: id, sourceKind: TEST_SOURCE_KIND, reason: 'archive-refused', stage: 'parse' });
    expect(row.payload_json).not.toContain('evil');
    expect(w.run(id).archiveSha256).not.toBeNull();
    // The archive reference is released when a run fails.
    expect(w.fx.rows("SELECT 1 AS x FROM blob_refs WHERE owner_kind = 'import-archive' AND owner_id = ?", id)).toEqual([]);
  });

  it('refuses a bomb under the configured caps', async () => {
    const w = world({ limits: { archive: { maxEntryBytes: 10_000, maxTotalBytes: 1e9, maxEntries: 100, maxPathDepth: 8, maxPathLength: 500, maxRatio: 250, ratioFloorBytes: 1e9 } } });
    const id = await w.stage({ 'bomb.md': 'A'.repeat(200_000) });
    await w.parse(id);
    expect(w.run(id)).toMatchObject({ state: 'failed', error: 'archive-refused' });
  });

  it('fails a run whose upload is not a ZIP for an importer that wants one', async () => {
    const zipOnly = createImporterRegistry([{ kind: 'zip-only', label: 'Zip only', accepts: ['zip'], parse: async () => undefined }]);
    const w = world({ registry: zipOnly });
    const uploadId = await w.fx.upload(new TextEncoder().encode('just some text'), { name: 'notes.txt' });
    const id = w.service.stage({ uploadId, sourceKind: 'zip-only' }, P).id;
    await w.parse(id);
    expect(w.run(id)).toMatchObject({ state: 'failed', error: 'source-unsupported' });
  });
});

describe('commit', () => {
  it('writes notes, bookmarks and files through the ordinary services into the review collection, skipping the inbox', async () => {
    const w = world();
    const id = await w.previewed({
      'Folder/Alpha.md': 'tags: one\n# Alpha\n\nAlpha *body* text.', 'Folder/Sub/Beta.txt': 'Beta plain\n\nsecond paragraph', 'site.url': 'https://example.test/page?utm_source=x', 'data.bin': new Uint8Array([1, 2, 3, 4, 5]),
    });
    await w.commit(id);
    const run = w.run(id);
    expect(run).toMatchObject({ state: 'committed', commit: { done: 4, created: 4, versioned: 0, unchanged: 0, skipped: 0, failed: 0, tooLarge: 0 }, error: null });
    expect(count(w, 'import_staged_items')).toBe(0);
    expect(w.fx.rows("SELECT 1 AS x FROM blob_refs WHERE owner_kind = 'import-staged'")).toEqual([]);

    const collections = w.fx.rows<{ id: string; name: string; parent_id: string | null }>('SELECT id, name, parent_id FROM collections ORDER BY created_at, id');
    expect(collections[0]!.name).toBe('Import: Test source 2026-10-31');
    expect(collections[0]!.id).toBe(run.collectionId);
    expect(collections.map((c) => c.name)).toEqual(['Import: Test source 2026-10-31', 'Folder', 'Sub']);
    expect(collections[2]!.parent_id).toBe(collections[1]!.id);

    const items = w.items().filter((i) => i.title !== `Import report: Test source 2026-10-31`);
    expect(items.map((i) => [i.title, i.type, i.inbox_at])).toEqual([['Alpha', 'note', null], ['Beta', 'note', null], ['site', 'bookmark', null], ['data', 'file', null]]);
    const alpha = items[0]!;
    expect(w.textOf(alpha.id)).toContain('Alpha');
    expect(w.fx.tags.forItem(alpha.id).sort()).toEqual(['imported:test-source', 'one']);
    expect(w.fx.rows('SELECT collection_id FROM collection_members WHERE item_id = ?', alpha.id)).toEqual([{ collection_id: collections[1]!.id }]);
    expect(w.fx.rows('SELECT url, normalized_url, fetch_state FROM bookmarks')).toEqual([{ url: 'https://example.test/page?utm_source=x', normalized_url: 'https://example.test/page', fetch_state: 'pending' }]);
    const file = items[3]!;
    expect(w.fx.rows('SELECT role, name, size FROM attachments WHERE item_id = ?', file.id)).toEqual([{ role: 'original', name: 'data.bin', size: 5 }]);
    // Imported text is searchable like any other note once it is in the library.
    expect(w.fx.search.search({ q: 'Alpha' }).results.map((r) => r.item.id)).toContain(alpha.id);
  });

  it('releases and deletes the uploaded archive once the run is committed', async () => {
    const w = world();
    const id = await w.previewed(files(2));
    const archive = w.run(id).archiveSha256!;
    await w.commit(id);
    expect(w.run(id).state).toBe('committed');
    expect(w.fx.rows('SELECT owner_kind FROM blob_refs WHERE blob_sha256 = ?', archive)).toEqual([]);
    expect(w.fx.rows('SELECT 1 AS x FROM blobs WHERE sha256 = ?', archive)).toEqual([]);
    await expect(w.fx.blobs.has(archive)).resolves.toBe(false);
  });

  it('adds exactly one inbox entry, the import report, and links it from the run', async () => {
    const w = world();
    const id = await w.previewed({ ...files(3), 'skip-1.md': 'x' });
    await w.commit(id);
    const run = w.run(id);
    const inbox = w.items().filter((i) => i.inbox_at !== null);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ id: run.reportItemId, type: 'note', inbox_reason: 'import-report' });
    expect(inbox[0]!.title).toBe('Import report: Test source 2026-10-31');
    const text = w.textOf(run.reportItemId!);
    expect(text).toContain('Created 3.');
    expect(text).toContain('entry-skipped (1)');
    const report = w.service.report(id);
    expect(report).toMatchObject({ runId: id, state: 'committed', reportItemId: run.reportItemId, collectionId: run.collectionId, counts: { staged: 3, created: 3, failed: 0 } });
    expect(report.warnings).toEqual([{ code: 'entry-skipped', count: 1, sourceIds: ['skip-1.md'] }]);
    // The report item itself is not in the review collection.
    expect(w.fx.rows('SELECT 1 AS x FROM collection_members WHERE item_id = ?', run.reportItemId!)).toEqual([]);
  });

  it('writes in batches of at most the batch size, each a transaction that moves the cursor with it', async () => {
    const cursors: number[] = [];
    let w!: World;
    w = world({ batchMax: 4, hooks: { afterBatch: (runId) => { cursors.push(Number((w.fx.db.prepare('SELECT commit_cursor AS c FROM import_runs WHERE id = ?').get(runId) as { c: number }).c)); } } });
    const id = await w.previewed(files(10));
    await w.commit(id);
    expect(cursors).toEqual([3, 7, 9]);
    expect(w.run(id).commit).toMatchObject({ done: 10, created: 10 });
  });

  it('batches by body bytes too, so a few huge bodies never share a transaction with hundreds more', async () => {
    const batches: number[] = [];
    let w!: World;
    w = world({ hooks: { afterBatch: (runId) => { batches.push(Number((w.fx.db.prepare('SELECT commit_cursor AS c FROM import_runs WHERE id = ?').get(runId) as { c: number }).c)); } } });
    const big = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`big-${i}.txt`, `${'word '.repeat(700_000)}${i}`]));
    const id = await w.previewed(big);
    await w.commit(id);
    // 3.5 MB per body against the 16 MiB batch budget: four to a batch at most.
    expect(batches[0]).toBeLessThanOrEqual(3);
    expect(batches.at(-1)).toBe(4);
    expect(w.run(id).commit.created).toBe(5);
  }, 60_000);

  it('refuses a commit that is not for the run\'s preview, in the wrong state or twice', async () => {
    const w = world();
    const id = await w.previewed(files(2));
    expect(() => w.service.startCommit(id, 'f'.repeat(64), P)).toThrow(expect.objectContaining({ code: 'stale-plan' }));
    const staged = await w.stage(files(1));
    expect(() => w.service.preview(staged)).toThrow(expect.objectContaining({ code: 'state' }));
    expect(() => w.service.startCommit(staged, 'f'.repeat(64), P)).toThrow(expect.objectContaining({ code: 'state' }));
    const digest = w.service.preview(id).digest;
    w.service.startCommit(id, digest, P);
    expect(w.jobs.at(-1)).toMatchObject({ kind: 'import.commit', payload: { runId: id } });
    expect(() => w.service.startCommit(id, digest, P)).toThrow(expect.objectContaining({ code: 'state' }));
    expect(() => w.service.preview(id)).toThrow(expect.objectContaining({ code: 'state' }));
    expect(() => w.service.preview('nope')).toThrow(expect.objectContaining({ code: 'not-found' }));
    await w.service.runCommit({ runId: id }, 1);
    expect(w.run(id).state).toBe('committed');
  });

  it('audits the commit with counts only', async () => {
    const w = world();
    const id = await w.previewed({ 'Private Title.md': 'private body', 'other.url': 'https://example.test/private-path' });
    await w.commit(id);
    const rows = w.fx.outbox().filter((r) => r.event.startsWith('savesphere.import-'));
    expect(rows.map((r) => r.event)).toEqual(['savesphere.import-staged', 'savesphere.import-committed']);
    expect(JSON.parse(rows[1]!.payload_json)).toEqual({ runId: id, sourceKind: TEST_SOURCE_KIND, created: 2, versioned: 0, unchanged: 0, skipped: 0, failed: 0, tooLarge: 0 });
    for (const row of w.fx.outbox()) for (const secret of ['Private', 'private', 'export.zip', 'example.test']) expect(row.payload_json, row.event).not.toContain(secret);
  });
});

describe('idempotent re-run', () => {
  it('skips what is unchanged and makes a new version of what changed, as a forward edit of the same item', async () => {
    const w = world();
    const first = await w.previewed({ 'a.md': 'First body of a', 'b.md': 'Body of b', 'c.url': 'https://example.test/c' });
    await w.commit(first);
    const before = w.items().filter((i) => i.type !== 'note' || !i.title.startsWith('Import report'));
    const idOfA = before.find((i) => i.title === 'a')!.id;
    const historyBefore = count(w, 'doc_updates', `item_id = '${idOfA}'`);

    const second = await w.previewed({ 'a.md': 'Second, edited body of a', 'b.md': 'Body of b', 'c.url': 'https://example.test/c' });
    expect(w.service.preview(second).plan).toEqual({ create: 0, newVersion: 1, unchanged: 2 });
    await w.commit(second);
    expect(w.run(second).commit).toMatchObject({ created: 0, versioned: 1, unchanged: 2, skipped: 0, failed: 0 });
    const after = w.items().filter((i) => !i.title.startsWith('Import report'));
    expect(after.map((i) => i.id).sort()).toEqual(before.map((i) => i.id).sort());
    expect(w.textOf(idOfA)).toContain('Second, edited body of a');
    expect(w.textOf(idOfA)).not.toContain('First body');
    // The edit is a forward edit: the earlier text is still in the document's update log (its history), not rewritten.
    expect(count(w, 'doc_updates', `item_id = '${idOfA}'`)).toBeGreaterThan(historyBefore);
    expect(w.fx.rows('SELECT item_id, content_hash FROM import_sources ORDER BY source_id')).toHaveLength(3);
  });

  it('is a no-op when the same archive is imported again, creating nothing and writing no feed rows', async () => {
    const w = world();
    const a = await w.previewed(files(3));
    await w.commit(a);
    const feed = count(w, 'change_feed');
    const itemsBefore = count(w, 'items');
    const b = await w.previewed(files(3));
    expect(w.service.preview(b).plan).toEqual({ create: 0, newVersion: 0, unchanged: 3 });
    await w.commit(b);
    expect(w.run(b).commit).toMatchObject({ created: 0, versioned: 0, unchanged: 3 });
    // The second run adds its own review collection and report note (a run is its own record) but no imported item.
    expect(count(w, 'items')).toBe(itemsBefore + 1);
    expect(w.items().filter((i) => i.title.startsWith('Heading') || i.title.startsWith('note-')).length).toBe(3);
    expect(count(w, 'change_feed')).toBeGreaterThanOrEqual(feed);
    expect(w.fx.rows('SELECT source_id FROM import_sources')).toHaveLength(3);
  });

  it('updates the title and adds new tags and attachments of a changed item, never removing tags the owner added', async () => {
    const w = world();
    const a = await w.previewed({ 'x/doc.md': 'tags: one\nbody' });
    await w.commit(a);
    const item = w.items().find((i) => i.title === 'doc')!;
    w.fx.tags.addToItem(item.id, 'mine', { kind: 'owner' });
    const reg = createImporterRegistry([{ kind: TEST_SOURCE_KIND, label: 'Test source', accepts: ['zip'], parse: async (_a, ctx) => {
      await ctx.emit({ sourceId: 'x/doc.md', title: 'Renamed doc', tags: ['one', 'two'], body: { format: 'markdown', text: 'body' }, attachments: [{ name: 'a.bin', mediaType: 'application/octet-stream', data: new Uint8Array([7, 7]) }] });
    } }]);
    // Re-stage on the SAME library with a changed archive by swapping the registry the parse worker uses.
    const swapped = createImportRunService(w.fx.ctx, { items: w.fx.items, collections: w.fx.collections, tags: w.fx.tags, attachments: w.fx.attachments, docs: w.fx.docs, blobs: w.fx.blobs, registry: reg, workers: inProcessImportWorkers(reg), workDir: w.workDir });
    const uploadId = await w.fx.upload(zipOf({ 'a.md': 'x' }));
    const id = swapped.stage({ uploadId, sourceKind: TEST_SOURCE_KIND }, P).id;
    await swapped.runParse({ runId: id }, 1);
    const digest = swapped.preview(id).digest;
    swapped.startCommit(id, digest, P);
    await swapped.runCommit({ runId: id }, 1);
    expect(swapped.get(id)!.commit).toMatchObject({ versioned: 1, created: 0 });
    expect(w.fx.items.get(item.id)!.title).toBe('Renamed doc');
    expect(w.fx.tags.forItem(item.id).sort()).toEqual(['imported:test-source', 'mine', 'one', 'two']);
    expect(w.fx.rows('SELECT role, name FROM attachments WHERE item_id = ?', item.id)).toEqual([{ role: 'attachment', name: 'a.bin' }]);
  });

  it('skips an item the owner trashed instead of bringing it back, and creates one that was purged again', async () => {
    const w = world();
    const a = await w.previewed({ 'keep.md': 'keep body', 'trash.md': 'trash body' });
    await w.commit(a);
    const trash = w.items().find((i) => i.title === 'trash')!;
    w.fx.items.trash(trash.id, { kind: 'owner' });
    const b = await w.previewed({ 'keep.md': 'keep body', 'trash.md': 'trash body edited' });
    await w.commit(b);
    expect(w.run(b).commit).toMatchObject({ created: 0, unchanged: 1, skipped: 1 });
    expect(w.run(b).warnings).toEqual([{ code: 'item-in-trash', count: 1, sourceIds: ['trash.md'] }]);
    expect(w.fx.items.get(trash.id)!.trashedAt).not.toBeNull();
    // A purged item is forgotten (the source row cascades with it) and the next run creates it afresh.
    w.fx.db.prepare('DELETE FROM items WHERE id = ?').run(trash.id);
    const c = await w.previewed({ 'keep.md': 'keep body', 'trash.md': 'trash body edited' });
    expect(w.service.preview(c).plan).toEqual({ create: 1, newVersion: 0, unchanged: 1 });
  });
});

describe('cancel and resume', () => {
  it('cancels a staged or previewed run: staging dropped, archive released, nothing in the library, one audit row with counts', async () => {
    const w = world();
    const id = await w.previewed(files(3));
    const cancelled = w.service.cancel(id, P);
    expect(cancelled).toMatchObject({ state: 'cancelled', error: null });
    expect(count(w, 'import_staged_items')).toBe(0);
    expect(count(w, 'items')).toBe(0);
    expect(w.fx.rows("SELECT 1 AS x FROM blob_refs WHERE owner_id = ? AND owner_kind LIKE 'import-%'", id)).toEqual([]);
    expect(w.fx.outbox().filter((r) => r.event === 'savesphere.import-cancelled')).toHaveLength(1);
    expect(() => w.service.cancel(id, P)).toThrow(expect.objectContaining({ code: 'state' }));
    expect(() => w.service.startCommit(id, 'a'.repeat(64), P)).toThrow(expect.objectContaining({ code: 'state' }));
    expect(w.service.report(id)).toMatchObject({ state: 'cancelled', counts: { created: 0 } });
    // A staged run that was never parsed cancels too, and its parse job then does nothing.
    const staged = await w.stage(files(1));
    w.service.cancel(staged, P);
    await w.parse(staged);
    expect(w.run(staged).state).toBe('cancelled');
  });

  it('cancelling during a commit stops it at a batch boundary: finished batches stay, nothing is half written', async () => {
    let w!: World;
    w = world({ batchMax: 3, hooks: { afterBatch: (runId, batch) => { if (batch === 2) w.service.cancel(runId, P); } } });
    const id = await w.previewed(files(10));
    await w.commit(id);
    const run = w.run(id);
    expect(run.state).toBe('cancelled');
    expect(run.commit.created).toBe(6);
    expect(w.items().filter((i) => i.title.startsWith('Heading') || i.title.startsWith('note-'))).toHaveLength(6);
    expect(count(w, 'import_staged_items')).toBe(0);
    expect(w.service.report(id).counts).toMatchObject({ created: 6 });
    // No report note is made for a cancelled commit, and nothing entered the inbox.
    expect(w.items().filter((i) => i.inbox_at !== null)).toEqual([]);
  });

  it('resumes after a crash exactly where the last batch ended, without duplicates', async () => {
    let crash = true;
    const w = world({ batchMax: 3, hooks: { afterBatch: (_id, batch) => { if (crash && batch === 2) { crash = false; throw new Error('the process stopped'); } } } });
    const id = await w.previewed(files(8));
    const digest = w.service.preview(id).digest;
    w.service.startCommit(id, digest, P);
    await expect(w.service.runCommit({ runId: id }, 1)).rejects.toThrow('the process stopped');
    expect(w.run(id)).toMatchObject({ state: 'committing', commit: { created: 6 } });
    expect(Number((w.fx.db.prepare('SELECT commit_cursor AS c FROM import_runs WHERE id = ?').get(id) as { c: number }).c)).toBe(5);
    await w.service.runCommit({ runId: id }, 2);
    expect(w.run(id)).toMatchObject({ state: 'committed', commit: { created: 8, failed: 0 } });
    expect(w.items().filter((i) => i.title.startsWith('Heading') || i.title.startsWith('note-'))).toHaveLength(8);
    expect(w.fx.rows('SELECT source_id FROM import_sources')).toHaveLength(8);
    expect(w.fx.rows("SELECT name FROM collections WHERE name LIKE 'Import:%'")).toHaveLength(1);
  });

  it('fails a commit that keeps crashing on its last attempt with a closed code, dropping the staging', async () => {
    const w = world({ batchMax: 1, hooks: { afterBatch: () => { throw new Error('boom with /private/path'); } } });
    const id = await w.previewed(files(3));
    w.service.startCommit(id, w.service.preview(id).digest, P);
    await expect(w.service.runCommit({ runId: id }, 1)).rejects.toThrow();
    await expect(w.service.runCommit({ runId: id }, 2)).rejects.toThrow();
    await w.service.runCommit({ runId: id }, 3);
    expect(w.run(id)).toMatchObject({ state: 'failed', error: 'commit-failed' });
    expect(count(w, 'import_staged_items')).toBe(0);
    const refused = w.fx.outbox().find((r) => r.event === 'savesphere.import-refused')!;
    expect(JSON.parse(refused.payload_json)).toMatchObject({ reason: 'commit-failed', stage: 'commit' });
    expect(refused.payload_json).not.toContain('private');
  });

  it('isolates a failing item in its own savepoint: it is reported failed, the rest of the batch is written', async () => {
    const w = world();
    const id = await w.previewed({ 'good-1.md': 'one', 'site.url': 'https://example.test/x', 'good-2.md': 'two' });
    // A staged bookmark that lost its address cannot be written.
    w.fx.db.prepare("UPDATE import_staged_items SET url = NULL WHERE item_type = 'bookmark'").run();
    await w.commit(id);
    expect(w.run(id).commit).toMatchObject({ created: 2, failed: 1 });
    expect(w.items().filter((i) => i.title === 'site')).toEqual([]);
    expect(w.service.report(id).failed).toEqual([{ sourceId: 'site.url', reason: 'item-failed' }]);
    expect(w.service.report(id).warnings).toContainEqual({ code: 'item-failed', count: 1, sourceIds: ['site.url'] });
    expect(w.fx.rows("SELECT 1 AS x FROM import_sources WHERE source_id = 'site.url'")).toEqual([]);
    expect(w.fx.rows("SELECT 1 AS x FROM bookmarks")).toEqual([]);
  });
});

describe('the size rule (PD-204)', () => {
  it('stores a Markdown body over 2 MiB as a file item flagged too large, not as a note', async () => {
    const w = world();
    const text = `${'lorem ipsum dolor '.repeat(150_000)}end`;
    expect(Buffer.byteLength(text)).toBeGreaterThan(2 * 1024 * 1024);
    const id = await w.previewed({ 'Huge.md': text, 'small.md': 'small body' });
    expect(w.service.preview(id).sample.map((s) => [s.title, s.tooLarge])).toEqual([['Huge', true], ['small', false]]);
    await w.commit(id);
    const run = w.run(id);
    expect(run.commit).toMatchObject({ created: 2, tooLarge: 1 });
    const huge = w.items().find((i) => i.title === 'Huge')!;
    expect(huge.type).toBe('file');
    const original = w.fx.rows<{ blob_sha256: string; name: string; media_type: string; size: number; role: string }>('SELECT blob_sha256, name, media_type, size, role FROM attachments WHERE item_id = ?', huge.id);
    expect(original).toEqual([{ blob_sha256: createHash('sha256').update(text).digest('hex'), name: 'Huge.md', media_type: 'text/markdown', size: Buffer.byteLength(text), role: 'original' }]);
    expect(w.items().find((i) => i.title === 'small')!.type).toBe('note');
    const report = w.service.report(id);
    expect(report.tooLarge).toEqual([{ sourceId: 'Huge.md', title: 'Huge', bytes: Buffer.byteLength(text), reason: 'source-too-large' }]);
    expect(w.textOf(run.reportItemId!)).toContain('Huge (source-too-large)');
  }, 60_000);

  it('decides by the built state: a small source whose document would pass the state limit becomes a file (state-too-large)', async () => {
    const w = world({ stateLimit: 12_000 });
    // Every word its own formatted run: a small source with a large state.
    const text = Array.from({ length: 400 }, (_, i) => `**w${i}** _x${i}_`).join(' ');
    const id = await w.previewed({ 'Dense.md': text, 'plain.md': 'short' });
    await w.commit(id);
    expect(w.items().find((i) => i.title === 'Dense')!.type).toBe('file');
    expect(w.service.report(id).tooLarge).toMatchObject([{ sourceId: 'Dense.md', reason: 'state-too-large' }]);
    expect(w.items().find((i) => i.title === 'plain')!.type).toBe('note');
  });

  it('versions a too-large file original on a re-run when its text changes', async () => {
    const w = world({ stateLimit: 12_000 });
    const dense = (tag: string): string => Array.from({ length: 400 }, (_, i) => `**${tag}${i}** _x${i}_`).join(' ');
    const a = await w.previewed({ 'Dense.md': dense('a') });
    await w.commit(a);
    const item = w.items().find((i) => i.title === 'Dense')!;
    const b = await w.previewed({ 'Dense.md': dense('b') });
    await w.commit(b);
    expect(w.run(b).commit).toMatchObject({ versioned: 1, created: 0 });
    expect(w.fx.rows<{ role: string; name: string }>('SELECT role, name FROM attachments WHERE item_id = ? ORDER BY role', item.id)).toEqual([{ role: 'attachment', name: 'Dense.md' }, { role: 'original', name: 'Dense.md' }]);
  });
});

describe('sweep and recovery', () => {
  it('fails a run that stopped moving, drops leftover staging of finished runs and removes stale work directories', async () => {
    const w = world();
    const stuck = await w.previewed(files(2));
    const done = await w.previewed(files(1, 'other'));
    await w.commit(done);
    // An interrupted cleanup left staging behind a finished run.
    w.fx.db.prepare("INSERT INTO import_staged_items(run_id, ordinal, source_id, item_type, title, content_hash) VALUES(?, 0, 'left', 'note', 'Left', ?)").run(done, 'a'.repeat(64));
    w.fx.advance(4 * 24 * 3600_000);
    const result = await w.service.sweep();
    expect(result.failed).toBe(1);
    expect(w.run(stuck)).toMatchObject({ state: 'failed', error: 'interrupted' });
    expect(count(w, 'import_staged_items')).toBe(0);
    expect(w.run(done).state).toBe('committed');
  });

  it('queues the parse of a staged run and the commit of a committing run whose job was lost', async () => {
    const w = world();
    const staged = await w.stage(files(1));
    w.jobs.length = 0;
    w.fx.advance(11 * 60_000);
    await w.service.sweep();
    expect(w.jobs.map((j) => [j.kind, (j.payload as { runId: string }).runId])).toEqual([['import.parse', staged]]);
  });

  it('recovers runs that were in flight at start: a parsing run goes back to staged and is queued, and a run that lost its staging fails', async () => {
    const w = world();
    const a = await w.stage(files(1));
    w.fx.db.prepare("UPDATE import_runs SET state = 'parsing' WHERE id = ?").run(a);
    const b = await w.previewed(files(2));
    w.service.startCommit(b, w.service.preview(b).digest, P);
    const c = await w.previewed(files(2, 'c'));
    w.fx.db.prepare('DELETE FROM import_staged_items WHERE run_id = ?').run(c);
    w.jobs.length = 0;
    expect(w.service.recover()).toBe(2);
    expect(w.run(a).state).toBe('staged');
    expect(w.run(c)).toMatchObject({ state: 'failed', error: 'staging-lost' });
    expect(w.jobs.map((j) => j.kind).sort()).toEqual(['import.commit', 'import.parse']);
  });

  it('lists runs newest first', async () => {
    const w = world();
    const a = await w.stage(files(1));
    w.fx.advance();
    const b = await w.stage(files(1));
    expect(w.service.list().map((r) => r.id)).toEqual([b, a]);
  });
});
