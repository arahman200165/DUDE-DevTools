import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UploadHub } from '../../server/uploads-test-helpers.js';
import { OWNER_ACTOR } from '../export/export-fixture.js';
import { ImportError } from './import-service.js';
import type { ImportService } from './import-service.js';
import {
  EXPORT_PASSPHRASE, VAULT_MARKER, callerFor, exportPackage, filesContaining, hitsOf, libraryState, noteFormsOf, populateRichLibrary, principalFor, shapeOf, startHub, structureOf,
  uploadFile,
} from './import-fixture.js';
import type { RichLibrary } from './import-fixture.js';

/**
 * THE ROUND TRIP (Milestone 886, PD-179). A rich library is exported by DUDE-DevTools's own exporter (Milestone 885) and imported into a brand new, empty Hub: everything the export carries
 * must come back exactly, and what the export does not carry (history, the search index, passages) must be rebuilt from the exact note states. The vault variant carries items of
 * all three types under an export passphrase into a Hub with its own vault. The merge variant imports into a library that already holds content and must not touch it.
 */
const QUERIES = ['release', 'importer', 'Zażółć', 'roadmap', 'gone but kept', 'Column', 'answer', 'bullet', 'quoted', 'archived', 'Unicode', 'idea'];

let source: RichLibrary;
let plain: { file: string; id: string; size: number };
let withVault: { file: string; id: string; size: number };
const open: UploadHub[] = [];
const fresh = async (options: Parameters<typeof startHub>[0] = {}): Promise<UploadHub> => { const hub = await startHub(options); open.push(hub); return hub; };

beforeAll(async () => {
  source = await populateRichLibrary(await fresh(), { vault: true });
  plain = await exportPackage(source.hub);
  withVault = await exportPackage(source.hub, { passphrase: EXPORT_PASSPHRASE });
}, 300_000);
afterAll(async () => { for (const hub of open) await hub.close(); });

const importInto = async (hub: UploadHub, file: string, request: { mode?: 'into-empty' | 'merge-as-copies'; exportPassphrase?: string; skipVault?: boolean } = {}) => {
  const uploadId = await uploadFile(hub, file);
  const imports = hub.ss!.imports!;
  const { done } = imports.start({ uploadId, ...request }, callerFor(hub), principalFor(hub));
  return { uploadId, job: await done };
};

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const readAll = async (stream: AsyncIterable<Uint8Array>): Promise<Buffer> => { const parts: Buffer[] = []; for await (const chunk of stream) parts.push(Buffer.from(chunk)); return Buffer.concat(parts); };

describe('export then import into an empty Hub', () => {
  let dest: UploadHub;
  let result: Awaited<ReturnType<typeof importInto>>;
  let preview: Awaited<ReturnType<ImportService['preview']>>;

  beforeAll(async () => {
    dest = await fresh();
    const uploadId = await uploadFile(dest, plain.file);
    const before = libraryState(dest);
    preview = await dest.ss!.imports!.preview(uploadId, principalFor(dest));
    // A preview writes nothing at all: not a row, not a blob, not an audit event.
    expect(libraryState(dest)).toBe(before);
    expect(dest.hub.hub.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE event LIKE 'savesphere.import-%'").get()).toMatchObject({ n: 0 });
    expect(dest.rows('SELECT COUNT(*) AS n FROM import_jobs')[0]).toMatchObject({ n: 0 });
    const { done } = dest.ss!.imports!.start({ uploadId, mode: 'into-empty' }, callerFor(dest), principalFor(dest));
    result = { uploadId, job: await done };
  }, 300_000);

  it('previews what the package holds and that the library is empty', () => {
    expect(preview.summary).toMatchObject({
      formatVersion: 2, items: 14, notes: 12, files: 2, library: { empty: true, items: 0, collections: 0, tags: 0 },
      conflicts: { items: 0, collections: 0, attachments: 0, links: 0 }, modes: { intoEmpty: true, mergeAsCopies: true }, vault: { present: false, items: 0, passphraseRequired: false }, running: false,
    });
    expect(preview.summary.collections).toBe(4);
    expect(preview.summary.originals).toBe(5);
    expect(preview.digest).toBe(`savesphere.import/v1|${preview.summary.packageSha256}`);
  });

  it('completes in one job whose counts are the package counts', () => {
    expect(result.job).toMatchObject({ status: 'complete', mode: 'into-empty', error: null, includesVault: false, vaultItems: 0 });
    expect(result.job.items).toBe(preview.summary.items);
    expect(result.job.collections).toBe(preview.summary.collections);
    expect(result.job.attachments).toBe(preview.summary.attachments);
    expect(result.job.links).toBe(preview.summary.links);
    expect(result.job.originals).toBe(preview.summary.originals);
  });

  it('reproduces the structure exactly: items, collection tree, memberships, tags, links, flags, attachments and every timestamp', () => {
    const imported = structureOf(dest);
    const original = structureOf(source.hub);
    expect(imported).toEqual(original);
    // The rich parts are really there (a vacuous equality would pass on two empty libraries).
    const items = imported['items'] as Array<Record<string, unknown>>;
    expect(items.some((i) => i['pinned'] === 1)).toBe(true);
    expect(items.some((i) => i['archived'] === 1)).toBe(true);
    expect(items.some((i) => i['trashed_at'] !== null)).toBe(true);
    expect(items.some((i) => i['needs_review'] === 1 && i['conflict_of'] !== null)).toBe(true);
    expect(new Set(items.map((i) => i['created_at'])).size).toBeGreaterThan(10);
    expect((imported['links'] as unknown[]).length).toBeGreaterThanOrEqual(6);
    expect((imported['members'] as unknown[]).length).toBeGreaterThanOrEqual(4);
    expect(items.map((i) => i['title'])).toContain('safe ‮txt.exe‬ title');
  });

  it('keeps every note exactly: the same XML with every block id, the same state vector, passages and Markdown', async () => {
    const imported = await noteFormsOf(dest);
    const original = await noteFormsOf(source.hub);
    expect(Object.keys(imported)).toEqual(Object.keys(original));
    expect(imported).toEqual(original);
    const roadmap = imported[source.ids['roadmap']!]!;
    for (const blockId of ['blk-h1', 'blk-li1', 'blk-task1', 'blk-th1', 'blk-td2', 'blk-code', 'blk-math', 'blk-quote', 'blk-see']) expect(roadmap.xml).toContain(`blockId="${blockId}"`);
    expect(roadmap.passages.map((p) => p.kind)).toEqual(expect.arrayContaining(['heading', 'list-item', 'task', 'table-cell', 'code', 'math', 'quote']));
    // The conflict copy kept the original's body and its review flag.
    expect(imported[source.ids['copy']!]!.xml).toBe(roadmap.xml);
  });

  it('finds the same things when searching: the same hits in the same order, and a consistent full-text index', () => {
    const imported = hitsOf(dest, QUERIES);
    const original = hitsOf(source.hub, QUERIES);
    expect(imported).toEqual(original);
    expect(imported['release']!.length).toBeGreaterThan(0);
    expect(imported['gone but kept']!.length).toBeGreaterThan(0);
    dest.ss!.notes.search.checkIndex();
  });

  it('keeps links and backlinks: wikilinks resolved to the same ids, the typed links, the unresolved text link and the conflict-of link', () => {
    const { roadmap, ideas } = source.ids as Record<string, string>;
    const backlinks = (hub: UploadHub, id: string) => hub.ss!.notes.links.backlinks(id, { includeTrashed: true }).links.map((l) => [l.linkId, l.fromItemId, l.kind, l.source, l.toBlockId, l.label]);
    expect(backlinks(dest, roadmap!)).toEqual(backlinks(source.hub, roadmap!));
    expect(backlinks(dest, roadmap!).length).toBeGreaterThanOrEqual(3);
    expect(backlinks(dest, ideas!)).toEqual(backlinks(source.hub, ideas!));
    const unresolved = dest.rows<{ target_text: string }>("SELECT target_text FROM links WHERE to_item_id IS NULL AND source = 'wikilink'");
    expect(unresolved.map((r) => r.target_text)).toEqual(['Nothing here yet', 'Nothing here yet']); // the roadmap and its conflict copy
    expect(dest.rows<{ n: number }>("SELECT COUNT(*) AS n FROM links WHERE kind = 'conflict-of'")[0]!.n).toBe(1);
  });

  it('stores byte-identical originals under the same SHA-256, including the one over 1 MiB, and references each attachment', async () => {
    const rows = dest.rows<{ blob_sha256: string; name: string; size: number }>('SELECT blob_sha256, name, size FROM attachments ORDER BY id');
    expect(rows.length).toBe(preview.summary.attachments);
    for (const row of rows) {
      const expected = source.originals.get(row.name)!;
      expect(row.blob_sha256).toBe(sha(expected));
      expect(row.size).toBe(expected.length);
      const stored = await readAll(await dest.blobs.open(row.blob_sha256));
      expect(sha(stored)).toBe(row.blob_sha256);
      expect(Buffer.compare(stored, Buffer.from(expected))).toBe(0);
    }
    expect(rows.some((r) => r.size > 1024 * 1024)).toBe(true);
    expect(dest.rows<{ n: number }>("SELECT COUNT(*) AS n FROM blob_refs WHERE owner_kind = 'attachment'")[0]!.n).toBe(rows.length);
    // Nothing was left unreferenced by the import itself.
    expect(dest.rows<{ n: number }>("SELECT COUNT(*) AS n FROM blobs b WHERE NOT EXISTS (SELECT 1 FROM blob_refs r WHERE r.blob_sha256 = b.sha256)")[0]!.n).toBe(0);
  });

  it('lets replicas sync it (a change feed row per entity) and audits counts only', () => {
    expect(dest.rows<{ n: number }>("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'item'")[0]!.n).toBe(preview.summary.items);
    expect(dest.rows<{ n: number }>("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'doc'")[0]!.n).toBeGreaterThanOrEqual(12);
    const rows = dest.hub.hub.db.prepare("SELECT event, detail_json AS detail FROM audit_events WHERE event LIKE 'savesphere.import-%'").all() as unknown as Array<{ event: string; detail: string }>;
    expect(rows.map((r) => r.event)).toEqual(['savesphere.import-completed']);
    const detail = JSON.parse(rows[0]!.detail) as Record<string, unknown>;
    expect(Object.keys(detail).sort()).toEqual(['attachments', 'bytes', 'collections', 'importId', 'items', 'links', 'mode', 'originals', 'outboxRef', 'tags', 'vaultItems']);
    expect(Object.values(detail).every((v) => typeof v === 'number' || typeof v === 'string')).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('Roadmap');
  });

  it('refuses a second import into the now non-empty library by default and changes nothing', async () => {
    const uploadId = await uploadFile(dest, plain.file);
    const before = libraryState(dest);
    expect(() => dest.ss!.imports!.start({ uploadId }, callerFor(dest), principalFor(dest))).toThrowError(ImportError);
    try { dest.ss!.imports!.start({ uploadId }, callerFor(dest), principalFor(dest)); } catch (error) { expect(error).toMatchObject({ code: 'library-not-empty', reason: 'library-not-empty' }); }
    expect(libraryState(dest)).toBe(before);
    const preview2 = await dest.ss!.imports!.preview(uploadId, principalFor(dest));
    expect(preview2.summary).toMatchObject({ library: { empty: false }, modes: { intoEmpty: false, mergeAsCopies: true } });
    expect(preview2.summary.conflicts.items).toBe(preview2.summary.items);
  });
});

describe('export then import with the vault', () => {
  it('previews the vault part and refuses to guess: no passphrase is a refusal, a wrong one imports nothing', async () => {
    const dest = await fresh();
    dest.ss!.vault!.create(callerFor(dest));
    const uploadId = await uploadFile(dest, withVault.file);
    const preview = await dest.ss!.imports!.preview(uploadId, principalFor(dest));
    expect(preview.summary.vault).toEqual({ present: true, items: 3, passphraseRequired: true });
    const before = libraryState(dest);

    expect(() => dest.ss!.imports!.start({ uploadId }, callerFor(dest), principalFor(dest))).toThrowError(expect.objectContaining({ code: 'passphrase-required' }) as Error);
    const wrong = await dest.ss!.imports!.start({ uploadId, exportPassphrase: 'a completely wrong passphrase' }, callerFor(dest), principalFor(dest)).done;
    expect(wrong).toMatchObject({ status: 'failed', error: 'vault-passphrase-wrong', items: 0, vaultItems: 0 });
    expect(libraryState(dest)).toBe(before);
    expect(dest.ss!.vault!.status().items).toBe(0);
  }, 120_000);

  it('imports vault items of all three types by decrypted content, creates them only through the vault, and never writes a plaintext marker to disk', async () => {
    const dest = await fresh();
    dest.ss!.vault!.create(callerFor(dest));
    const { job } = await importInto(dest, withVault.file, { exportPassphrase: EXPORT_PASSPHRASE });
    expect(job).toMatchObject({ status: 'complete', includesVault: true, vaultItems: 3, error: null });

    const decrypt = (hub: UploadHub, id: string) => {
      const item = hub.ss!.vault!.getItem(OWNER_ACTOR, id);
      return { type: item.type, title: item.title, fields: item.fields, createdAt: item.createdAt, updatedAt: item.updatedAt, trashedAt: item.trashedAt };
    };
    const types = new Set<string>();
    for (const id of source.vault.ids) {
      expect(decrypt(dest, id)).toEqual(decrypt(source.hub, id));
      types.add(decrypt(dest, id).type);
    }
    expect([...types].sort()).toEqual(['credential', 'id-record', 'secure-note']);
    expect(decrypt(dest, source.vault.ids[2]!).trashedAt).not.toBeNull();
    expect(JSON.stringify(decrypt(dest, source.vault.ids[1]!))).toContain(VAULT_MARKER);
    const filesOf = (hub: UploadHub) => hub.ss!.vault!.listFiles(source.vault.ids[0]!).map((file) => ({
      name: file.name, type: file.type, size: file.size,
      data: Buffer.concat(Array.from({ length: file.chunkCount }, (_, i) => hub.ss!.vault!.getFileChunk(OWNER_ACTOR, source.vault.ids[0]!, file.id, i))).toString('base64'),
    })).sort((a, b) => a.name.localeCompare(b.name));
    expect(filesOf(dest).map((f) => f.size)).toEqual(filesOf(source.hub).map((f) => f.size));
    expect(filesOf(dest)).toEqual(filesOf(source.hub));
    expect(filesOf(dest)).toHaveLength(2);

    // Library content came along too, and the vault never entered the feed or the search index.
    expect(structureOf(dest)).toEqual(structureOf(source.hub));
    expect(dest.rows<{ n: number }>("SELECT COUNT(*) AS n FROM change_feed WHERE entity_id IN (SELECT id FROM vault_items)")[0]!.n).toBe(0);
    // No plaintext marker in any file of the destination Hub (database, blobs, work directories) or in the package it read.
    expect(filesContaining(dest.hub.paths.root, VAULT_MARKER)).toEqual([]);
    expect(filesContaining(source.hub.hub.paths.root, VAULT_MARKER)).toEqual([]);
    const audits = JSON.stringify(dest.hub.hub.db.prepare('SELECT detail_json FROM audit_events').all());
    expect(audits).not.toContain(VAULT_MARKER);
    expect(audits).not.toContain(EXPORT_PASSPHRASE);
    const completed = dest.hub.hub.db.prepare("SELECT detail_json AS detail FROM audit_events WHERE event = 'savesphere.import-completed'").get() as { detail: string };
    expect(JSON.parse(completed.detail)).toMatchObject({ vaultItems: 3 });
  }, 120_000);

  it('skips the vault only when told to, and imports the rest', async () => {
    const dest = await fresh();
    const { job } = await importInto(dest, withVault.file, { skipVault: true });
    expect(job).toMatchObject({ status: 'complete', includesVault: false, vaultItems: 0 });
    expect(structureOf(dest)).toEqual(structureOf(source.hub));
    expect(dest.ss!.vault!.status().state).toBe('none');
  }, 120_000);
});

describe('merge as copies', () => {
  it('into an empty library gives every item and collection a new id and links them to the new ids, with the same shape', async () => {
    const dest = await fresh();
    const { job } = await importInto(dest, plain.file, { mode: 'merge-as-copies' });
    expect(job).toMatchObject({ status: 'complete', mode: 'merge-as-copies' });
    const oldIds = new Set((structureOf(source.hub)['items'] as Array<{ id: string }>).map((i) => i.id));
    const newItems = (structureOf(dest)['items'] as Array<{ id: string }>).map((i) => i.id);
    expect(newItems.length).toBe(oldIds.size);
    expect(newItems.some((id) => oldIds.has(id))).toBe(false);
    expect(shapeOf(dest)).toEqual(shapeOf(source.hub));
    // Every link now points inside the new set, including the wikilinks in the notes' states.
    const known = new Set(newItems);
    for (const row of dest.rows<{ from_item_id: string; to_item_id: string | null }>('SELECT from_item_id, to_item_id FROM links')) {
      expect(known.has(row.from_item_id)).toBe(true);
      if (row.to_item_id !== null) expect(known.has(row.to_item_id)).toBe(true);
    }
    const forms = await noteFormsOf(dest);
    for (const old of oldIds) for (const form of Object.values(forms)) expect(form.xml).not.toContain(old);
    const backlinkSources = dest.ss!.notes.links.backlinks(dest.rows<{ id: string }>("SELECT id FROM items WHERE title = 'Roadmap'")[0]!.id).links;
    expect(backlinkSources.length).toBeGreaterThan(0);
    // Search finds the copies by their text.
    expect(hitsOf(dest, ['release'])['release']!.length).toBeGreaterThan(0);
    dest.ss!.notes.search.checkIndex();
  }, 120_000);

  it('into a library that already holds content leaves every existing row exactly as it was and reuses tags by name', async () => {
    const dest = await fresh();
    const { items, collections } = dest.ss!.notes;
    const book = collections.create({ name: 'Existing shelf' }, OWNER_ACTOR);
    const mine = items.create({ type: 'note', title: 'Roadmap', tags: ['work', 'mine-only'], collectionIds: [book.id], pinned: true }, OWNER_ACTOR);
    dest.clock.t += 60_000;
    const before = { structure: structureOf(dest), mine: dest.rows('SELECT * FROM items WHERE id = ?', mine.id), tagIds: dest.rows<{ id: string }>("SELECT id FROM tags WHERE name = 'work'") };

    const { job } = await importInto(dest, plain.file, { mode: 'merge-as-copies' });
    expect(job).toMatchObject({ status: 'complete', mode: 'merge-as-copies' });

    const after = structureOf(dest);
    const keep = <T extends { id: string }>(rows: unknown, ids: string[]): T[] => (rows as T[]).filter((row) => ids.includes(row.id));
    expect(keep(after['items'], [mine.id])).toEqual(keep(before.structure['items'], [mine.id]));
    expect(dest.rows('SELECT * FROM items WHERE id = ?', mine.id)).toEqual(before.mine);
    expect(keep(after['collections'], [book.id])).toEqual(keep(before.structure['collections'], [book.id]));
    expect((after['items'] as unknown[]).length).toBe((before.structure['items'] as unknown[]).length + job.items);
    // The existing 'work' tag was reused, not duplicated or replaced; the imported items carry it.
    expect(dest.rows<{ id: string }>("SELECT id FROM tags WHERE name = 'work'")).toEqual(before.tagIds);
    expect(dest.rows<{ n: number }>("SELECT COUNT(*) AS n FROM item_tags WHERE tag_id = ?", before.tagIds[0]!.id)[0]!.n).toBeGreaterThan(1);
    // Two notes called Roadmap now exist, the existing one untouched.
    expect(dest.rows<{ n: number }>("SELECT COUNT(*) AS n FROM items WHERE title = 'Roadmap'")[0]!.n).toBe(2);
    expect(dest.rows<{ n: number }>('SELECT COUNT(*) AS n FROM collection_members WHERE collection_id = ?', book.id)[0]!.n).toBe(1);
  }, 120_000);

  it('into the Hub that made the export keeps both copies and reports every id as a conflict in the preview', async () => {
    const uploadId = await uploadFile(source.hub, plain.file);
    const preview = await source.hub.ss!.imports!.preview(uploadId, principalFor(source.hub));
    expect(preview.summary.conflicts.items).toBe(preview.summary.items);
    expect(preview.summary.library.empty).toBe(false);
    const itemsBefore = source.hub.rows<{ n: number }>('SELECT COUNT(*) AS n FROM items')[0]!.n;
    const { done } = source.hub.ss!.imports!.start({ uploadId, mode: 'merge-as-copies' }, callerFor(source.hub), principalFor(source.hub));
    const job = await done;
    expect(job.status).toBe('complete');
    expect(source.hub.rows<{ n: number }>('SELECT COUNT(*) AS n FROM items')[0]!.n).toBe(itemsBefore + job.items);
    source.hub.ss!.notes.search.checkIndex();
  }, 120_000);
});
