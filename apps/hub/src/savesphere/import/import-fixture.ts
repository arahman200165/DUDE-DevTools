import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import {
  EXPORT_MANIFEST_PATH, frameBytes, sealManifest, splitVaultFrames,
} from '@dude-devtools/savesphere';
import type { ExportManifest, ExportPart } from '@dude-devtools/savesphere';
import { contentFragment, createNoteDoc } from '@dude-devtools/savesphere-doc';
import { startUploadHub, MIB } from '../../server/uploads-test-helpers.js';
import type { StartUploadHubOptions, UploadHub } from '../../server/uploads-test-helpers.js';
import { addTextWikilink, replica } from '../docs/doc-test-helpers.js';
import { OWNER_ACTOR, binaryBytes } from '../export/export-fixture.js';
import { createPackageWriter } from '../export/package-writer.js';
import { readPackageToMap } from '../export/package-reader.js';
import type { VaultCaller } from '../vault/vault-types.js';

/**
 * Spec fixture for the verified import (Milestone 886, PD-179): a RICH source library, the export of it, the upload of a package into another Hub, structural snapshots to compare
 * two libraries, and builders that rewrite a package the way an attacker (or a buggy writer) would, with or without fixing the manifest's checksums and self-hash.
 */
export const RATE = { flood: { perMinute: 6_000_000, burst: 1_000_000 }, read: { perMinute: 6_000_000, burst: 1_000_000 } } as const;
export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const VAULT_MARKER = 'IMPORT-VAULT-SECRET-MARKER';
export const EXPORT_PASSPHRASE = 'correct horse battery staple';

export const startHub = (options: StartUploadHubOptions = {}): Promise<UploadHub> => startUploadHub({ saveSphere: true, rateLimit: RATE, ...options });

export const callerFor = (hub: UploadHub): VaultCaller => ({ actor: OWNER_ACTOR, stepUp: { kind: 'step-up', bindingId: 'session-1', verifiedAt: hub.clock.t } });
export const principalFor = (hub: UploadHub): { kind: string; id: string } => ({ kind: 'owner', id: hub.ownerId });

/** A completed upload of `bytes` as the owner (1 MiB chunks), the way a browser or the desktop does it. Returns the upload id. */
export async function uploadBytes(hub: UploadHub, bytes: Uint8Array, name = 'export.tar.gz', mime = 'application/gzip'): Promise<string> {
  const created = await hub.create({ size: bytes.length, chunkSize: MIB, name, mime });
  if (created.status !== 201 && created.status !== 200) throw new Error(`upload create refused: ${created.status}`);
  const uploadId = created.json.uploadId as string;
  const chunk = created.json.chunkSize as number;
  for (let index = 0; index * chunk < bytes.length; index += 1) {
    const put = await hub.put(uploadId, index, bytes.subarray(index * chunk, Math.min(bytes.length, (index + 1) * chunk)));
    if (put.status !== 200) throw new Error(`chunk refused: ${put.status} ${put.body}`);
  }
  const done = await hub.complete(uploadId);
  if (done.status !== 200) throw new Error(`complete refused: ${done.status}`);
  return uploadId;
}

export const uploadFile = (hub: UploadHub, file: string, name?: string): Promise<string> => uploadBytes(hub, new Uint8Array(readFileSync(file)), name);

// ---- the rich source library ---------------------------------------------------------------------------------------------------------------------

type Parent = Y.XmlFragment | Y.XmlElement;
const add = (parent: Parent, name: string): Y.XmlElement => {
  const element = new Y.XmlElement(name);
  parent.insert(parent.length, [element]);
  return element;
};
/** A text block with a block id inside `parent`. */
function block(parent: Parent, name: string, blockId: string, text: string, attrs: Record<string, string> = {}): Y.XmlElement {
  const element = add(parent, name);
  element.setAttribute('blockId', blockId);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  const run = new Y.XmlText();
  element.insert(0, [run]);
  run.insert(0, text);
  return element;
}
/** A wikilink that points at an item (and optionally one of its blocks). */
function link(paragraph: Y.XmlElement, targetItemId: string, label: string, targetBlockId?: string): void {
  const node = new Y.XmlElement('wikilink');
  paragraph.insert(paragraph.length, [node]);
  node.setAttribute('targetItemId', targetItemId);
  node.setAttribute('label', label);
  if (targetBlockId !== undefined) node.setAttribute('blockId', targetBlockId);
}

export const HOSTILE_TITLES = {
  unicode: 'Zażółć gęślą jaźń: 日本語 🚀 Ünïcödé',
  markup: '<script>alert("x")</script> & "quotes" *stars* [[not a link]]',
  path: '../../etc/passwd\\..\\evil',
  bidi: 'safe ‮txt.exe‬ title',
  device: 'CON',
  long: 'L'.repeat(300),
};

export interface RichLibrary {
  hub: UploadHub;
  ids: Record<string, string>;
  /** The bytes of each original by file name (the large one is over 1 MiB). */
  originals: Map<string, Uint8Array>;
  vault: { ids: string[] };
}

async function attachAs(hub: UploadHub, itemId: string, name: string, bytes: Uint8Array, mime: string): Promise<string> {
  const uploadId = await uploadBytes(hub, bytes, name, mime);
  const res = await hub.call('POST', `/savesphere/items/${itemId}/attachments`, { cookie: hub.owner.cookie, csrf: hub.owner.csrf, body: { uploadId } });
  if (res.status !== 201) throw new Error(`attach refused: ${res.status} ${res.raw.body}`);
  return res.json.id as string;
}

export interface RichOptions { vault?: boolean }

/**
 * Fills a started SaveSphere hub with the rich library of the round-trip test: notes with headings, lists, tasks, a table, code, math and wikilinks (with block ids, a block
 * target and an unresolved text link), nested collections, tags, a pinned, an archived and a trashed item, a conflict-of copy flagged `needs_review`, typed links, file items and
 * attachments (one original over 1 MiB, one shared by two items, one trashed), unicode and hostile titles, and (with `vault`) vault items of all three types. The clock moves a
 * minute between steps so timestamps differ.
 */
export async function populateRichLibrary(hub: UploadHub, options: RichOptions = {}): Promise<RichLibrary> {
  const ss = hub.ss!;
  const { items, collections, links, attachments } = ss.notes;
  const tick = (ms = 60_000): void => { hub.clock.t += ms; };
  const ids: Record<string, string> = {};

  const projects = collections.create({ name: 'Projects' }, OWNER_ACTOR); tick();
  const alpha = collections.create({ name: '../Alpha: plan?', parentId: projects.id }, OWNER_ACTOR); tick();
  const deep = collections.create({ name: 'Deep ünï 日本', parentId: alpha.id }, OWNER_ACTOR); tick();
  const reading = collections.create({ name: 'Reading' }, OWNER_ACTOR); tick();
  Object.assign(ids, { projects: projects.id, alpha: alpha.id, deep: deep.id, reading: reading.id });

  const mk = (key: string, input: Parameters<typeof items.create>[0]): string => { const view = items.create(input, OWNER_ACTOR); ids[key] = view.id; tick(); return view.id; };
  const roadmap = mk('roadmap', { type: 'note', title: 'Roadmap', tags: ['work', 'Ideas'], collectionIds: [alpha.id, deep.id], pinned: true });
  const ideas = mk('ideas', { type: 'note', title: 'Ideas', tags: ['ideas', 'unicode-日本'], collectionIds: [reading.id] });
  const unicode = mk('unicode', { type: 'note', title: HOSTILE_TITLES.unicode, tags: ['work'] });
  const markup = mk('markup', { type: 'note', title: HOSTILE_TITLES.markup });
  const pathy = mk('path', { type: 'note', title: HOSTILE_TITLES.path });
  const bidi = mk('bidi', { type: 'note', title: HOSTILE_TITLES.bidi });
  const device = mk('device', { type: 'note', title: HOSTILE_TITLES.device });
  const long = mk('long', { type: 'note', title: HOSTILE_TITLES.long });
  const archived = mk('archived', { type: 'note', title: 'Archived thoughts', archived: true, tags: ['old'] });
  const trashed = mk('trashed', { type: 'note', title: 'Old news', tags: ['work', 'old'] });
  const copy = mk('copy', { type: 'note', title: 'Roadmap (conflict copy)', tags: ['work'] });
  mk('empty', { type: 'note', title: 'Untitled empty note' });

  const body = (itemId: string, run: (fragment: Y.XmlFragment) => void): void => {
    const r = replica();
    for (const update of r.edit(run)) ss.docs.applyUpdate(itemId, update, null);
    tick();
  };
  body(roadmap, (f) => {
    block(f, 'heading', 'blk-h1', 'Release plan', { level: '1' });
    block(f, 'paragraph', 'blk-intro', 'Zażółć gęślą jaźń: 日本語 🚀 with "quotes" and <b>html</b>');
    const bullets = add(f, 'bulletList');
    block(add(bullets, 'listItem'), 'paragraph', 'blk-li1', 'first bullet');
    block(add(bullets, 'listItem'), 'paragraph', 'blk-li2', 'second bullet');
    const tasks = add(f, 'taskList');
    const done = add(tasks, 'taskItem'); done.setAttribute('checked', 'true'); block(done, 'paragraph', 'blk-task1', 'ship the importer');
    const todo = add(tasks, 'taskItem'); todo.setAttribute('checked', 'false'); block(todo, 'paragraph', 'blk-task2', 'write the round trip');
    const table = add(f, 'table');
    const head = add(table, 'tableRow');
    block(add(head, 'tableHeader'), 'paragraph', 'blk-th1', 'Column');
    block(add(head, 'tableHeader'), 'paragraph', 'blk-th2', 'Value');
    const row = add(table, 'tableRow');
    block(add(row, 'tableCell'), 'paragraph', 'blk-td1', 'alpha');
    block(add(row, 'tableCell'), 'paragraph', 'blk-td2', 'beta');
    block(f, 'codeBlock', 'blk-code', 'const answer = 42;\nconsole.log(`answer: ${answer}`);', { language: 'ts' });
    block(f, 'mathBlock', 'blk-math', 'E = mc^2');
    const quote = add(f, 'blockquote');
    block(quote, 'paragraph', 'blk-quote', 'a quoted thought');
    const see = block(f, 'paragraph', 'blk-see', 'See ');
    link(see, ideas, 'the ideas');
    link(see, unicode, 'the unicode note', 'blk-u1');
    addTextWikilink(see, 'Nothing here yet');
  });
  body(ideas, (f) => {
    block(f, 'paragraph', 'blk-idea', '# not a heading, 1. not a list, *not emphasis* and <b>html</b>');
    const p = block(f, 'paragraph', 'blk-back', 'Back to ');
    link(p, roadmap, 'the roadmap');
  });
  body(unicode, (f) => { block(f, 'paragraph', 'blk-u1', 'Unicode body: ñandú, ß, Ω, 🧪'); });
  body(markup, (f) => { block(f, 'paragraph', 'blk-m1', '<img src=x onerror=alert(1)> [x](javascript:alert(1))'); });
  body(pathy, (f) => { block(f, 'paragraph', 'blk-p1', 'path-like title note'); });
  body(bidi, (f) => { block(f, 'paragraph', 'blk-b1', 'bidi title note'); });
  body(device, (f) => { block(f, 'paragraph', 'blk-d1', 'device name note'); });
  body(long, (f) => { block(f, 'paragraph', 'blk-l1', 'very long title note'); });
  body(archived, (f) => { block(f, 'paragraph', 'blk-a1', 'archived body'); });
  body(trashed, (f) => { block(f, 'paragraph', 'blk-t1', 'gone but kept'); });
  // The conflict copy has the original's body (that is how a conflict copy is made).
  ss.docs.applyUpdate(copy, ss.docs.getState(roadmap).state, null);
  ss.docs.materializer.flush();
  hub.sdb.db.prepare('UPDATE items SET needs_review = 1, conflict_of = ? WHERE id = ?').run(roadmap, copy);
  hub.sdb.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'conflict-of', 'manual', ?)")
    .run(ss.notes.ctx.newId(), copy, roadmap, new Date(hub.clock.t).toISOString());

  links.create({ fromItemId: roadmap, toItemId: archived, kind: 'related', label: 'see also' });
  links.create({ fromItemId: ideas, toItemId: roadmap, kind: 'source', fromBlockId: 'blk-idea', toBlockId: 'blk-h1' });
  tick();

  const originals = new Map<string, Uint8Array>();
  const large = binaryBytes(MIB + 300_000, 3);
  originals.set('large.bin', large);
  await attachAs(hub, roadmap, 'large.bin', large, 'application/octet-stream'); tick();
  const diagram = binaryBytes(120_000, 11);
  originals.set('diagram.png', diagram);
  await attachAs(hub, roadmap, 'diagram.png', diagram, 'image/png');
  await attachAs(hub, ideas, 'diagram.png', diagram, 'image/png'); // the same bytes: one original in the package
  const notes = new TextEncoder().encode('plain attachment, then trashed ünï');
  originals.set('notes.txt', notes);
  const gone = await attachAs(hub, roadmap, 'notes.txt', notes, 'text/plain');
  attachments.trash(roadmap, gone, OWNER_ACTOR); tick();

  const fileItem = async (key: string, name: string, bytes: Uint8Array, mime: string, title: string, extra: Partial<Parameters<typeof items.create>[0]> = {}): Promise<void> => {
    originals.set(name, bytes);
    const uploadId = await uploadBytes(hub, bytes, name, mime);
    const made = attachments.createFileItem({ file: { uploadId }, title, ...extra }, OWNER_ACTOR, { kind: 'owner', id: hub.ownerId });
    ids[key] = made.item.id;
    tick();
  };
  await fileItem('file', 'report.pdf', binaryBytes(5000, 99), 'application/pdf', 'Report', { tags: ['work'], collectionIds: [alpha.id] });
  await fileItem('bigFile', 'big.dat', binaryBytes(2 * MIB + 17, 5), 'application/octet-stream', 'Big file', { pinned: true });

  items.trash(trashed, OWNER_ACTOR); tick();
  ss.docs.materializer.flush();

  const vaultIds: string[] = [];
  if (options.vault === true) {
    const vault = ss.vault!;
    vault.create(callerFor(hub));
    const types: Array<['secure-note' | 'credential' | 'id-record', Record<string, string>]> = [
      ['secure-note', { body: `${VAULT_MARKER}-NOTE multi\nline` }],
      ['credential', { username: 'alice', password: `${VAULT_MARKER}-PASSWORD`, url: 'https://example.test' }],
      ['id-record', { number: `${VAULT_MARKER}-ID-1234`, holder: 'Alice Ünï' }],
    ];
    for (const [type, fields] of types) {
      const created = vault.createItem(OWNER_ACTOR, { type, title: `Vault ${type} ${HOSTILE_TITLES.unicode}`, fields });
      vaultIds.push(created.id);
      tick();
    }
    // Files (Milestone 1088): one over a chunk long and one empty, holding the marker.
    for (const [name, size] of [[`${VAULT_MARKER}.bin`, 4 * MIB + 17], ['empty.txt', 0]] as const) {
      const data = new Uint8Array(size).map((_, i) => VAULT_MARKER.charCodeAt(i % VAULT_MARKER.length));
      const begun = vault.beginFile(OWNER_ACTOR, vaultIds[0]!, { name, type: 'application/octet-stream', size });
      for (let index = 0; index < begun.chunkCount; index += 1) vault.putFileChunk(OWNER_ACTOR, vaultIds[0]!, begun.fileId, index, data.subarray(index * begun.chunkBytes, (index + 1) * begun.chunkBytes));
      vault.completeFile(OWNER_ACTOR, vaultIds[0]!, begun.fileId);
      tick();
    }
    vault.trashItem(OWNER_ACTOR, vaultIds[2]!);
  }
  return { hub, ids, originals, vault: { ids: vaultIds } };
}

/** Runs an export on `hub` (plain, or with the vault and a passphrase) and returns the package file. */
export async function exportPackage(hub: UploadHub, options: { passphrase?: string; notebookId?: string } = {}): Promise<{ file: string; id: string; size: number }> {
  const exports = hub.ss!.exports!;
  const { job, done } = exports.start(
    options.passphrase === undefined ? { includeVault: false, ...(options.notebookId === undefined ? {} : { notebookId: options.notebookId }) } : { includeVault: true, exportPassphrase: options.passphrase }, callerFor(hub),
  );
  const finished = await done;
  if (finished.status !== 'complete') throw new Error(`export failed: ${finished.error}`);
  const download = exports.download(job.id);
  return { file: download.file, id: job.id, size: download.size };
}

// ---- comparing two libraries ----------------------------------------------------------------------------------------------------------------------

const all = <T>(hub: UploadHub, sql: string): T[] => hub.sdb.db.prepare(sql).all() as unknown as T[];

/** Everything about a library that an export carries, as plain data (ids included), in a stable order. */
export function structureOf(hub: UploadHub): Record<string, unknown> {
  return {
    items: all(hub, 'SELECT id, type, title, pinned, archived, needs_review, deleted_edit, purge_eligible, trashed_at, created_at, updated_at, conflict_of FROM items ORDER BY id'),
    collections: all(hub, 'SELECT id, parent_id, name, sort, trashed_at, created_at, updated_at FROM collections ORDER BY id'),
    members: all(hub, 'SELECT item_id, collection_id FROM collection_members ORDER BY item_id, collection_id'),
    tags: all(hub, 'SELECT id, name FROM tags ORDER BY id'),
    itemTags: all(hub, 'SELECT it.item_id, t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id ORDER BY it.item_id, t.name'),
    links: all(hub, 'SELECT id, from_item_id, from_block_id, to_item_id, to_block_id, target_text, kind, label, source, created_at FROM links ORDER BY id'),
    attachments: all(hub, 'SELECT id, item_id, blob_sha256, name, media_type, size, role, trashed_at, created_at FROM attachments ORDER BY id'),
  };
}

/** The same structure with every id replaced by its position-independent content key, so two libraries with different ids can be compared (merge-as-copies). */
export function shapeOf(hub: UploadHub): Record<string, unknown> {
  const titleOf = new Map(all<{ id: string; title: string }>(hub, 'SELECT id, title FROM items').map((row) => [row.id, row.title]));
  const collectionName = new Map(all<{ id: string; name: string }>(hub, 'SELECT id, name FROM collections').map((row) => [row.id, row.name]));
  const t = (id: string | null): string | null => (id === null ? null : titleOf.get(id) ?? `?${id}`);
  return {
    items: all<Record<string, unknown>>(hub, 'SELECT title, type, pinned, archived, needs_review, deleted_edit, trashed_at, created_at, updated_at, conflict_of FROM items ORDER BY title, created_at')
      .map((row) => ({ ...row, conflict_of: t(row['conflict_of'] as string | null) })),
    collections: all<Record<string, unknown>>(hub, 'SELECT name, parent_id, sort, trashed_at, created_at FROM collections ORDER BY name, created_at').map((row) => ({ ...row, parent_id: row['parent_id'] === null ? null : collectionName.get(row['parent_id'] as string) })),
    members: all<{ item_id: string; collection_id: string }>(hub, 'SELECT item_id, collection_id FROM collection_members').map((row) => `${t(row.item_id)}|${collectionName.get(row.collection_id)}`).sort(),
    itemTags: all<{ item_id: string; name: string }>(hub, 'SELECT it.item_id, t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id').map((row) => `${t(row.item_id)}|${row.name}`).sort(),
    links: all<Record<string, string | null>>(hub, 'SELECT from_item_id, from_block_id, to_item_id, to_block_id, target_text, kind, label, source FROM links')
      .map((row) => `${t(row['from_item_id'] as string)}|${row['from_block_id']}|${t(row['to_item_id'])}|${row['to_block_id']}|${row['target_text']}|${row['kind']}|${row['label']}|${row['source']}`).sort(),
    attachments: all<Record<string, string>>(hub, 'SELECT item_id, blob_sha256, name, media_type, size, role, trashed_at FROM attachments')
      .map((row) => `${t(row['item_id'] as string)}|${row['blob_sha256']}|${row['name']}|${row['media_type']}|${row['size']}|${row['role']}|${row['trashed_at']}`).sort(),
  };
}

export interface NoteForm { xml: string; stateVector: string; passages: Array<{ block_id: string; kind: string; text: string }>; markdown: string }

/** A note's body in every form that must survive: the XML (every block id and attribute), the state vector and the passages. */
export async function noteFormsOf(hub: UploadHub): Promise<Record<string, NoteForm>> {
  const { noteStateToMarkdown } = await import('@dude-devtools/savesphere-doc');
  const out: Record<string, NoteForm> = {};
  for (const row of all<{ id: string }>(hub, "SELECT id FROM items WHERE type = 'note' ORDER BY id")) {
    const state = hub.ss!.docs.getState(row.id).state;
    const doc = createNoteDoc();
    Y.applyUpdate(doc, state);
    out[row.id] = {
      xml: contentFragment(doc).toString(),
      stateVector: Buffer.from(Y.encodeStateVector(doc)).toString('base64'),
      passages: all(hub, `SELECT block_id, kind, text FROM doc_blocks WHERE item_id = '${row.id}' ORDER BY ordinal`),
      markdown: noteStateToMarkdown(state, {}),
    };
    doc.destroy();
  }
  return out;
}

/** The search hits for each query: (item, block) pairs in rank order (the trash included). */
export function hitsOf(hub: UploadHub, queries: readonly string[]): Record<string, Array<{ itemId: string; blockId: string | null; kind: string | null }>> {
  const out: Record<string, Array<{ itemId: string; blockId: string | null; kind: string | null }>> = {};
  for (const q of queries) {
    const page = hub.ss!.notes.search.search({ q, limit: 50, trashed: 'any' });
    out[q] = page.results.map((hit) => ({ itemId: hit.item.id, blockId: hit.snippet?.blockId ?? null, kind: hit.snippet?.kind ?? null }));
  }
  return out;
}

/** Row counts of every table an import writes plus the blob files: what "the library is unchanged" means. */
export function libraryState(hub: UploadHub): string {
  const counts = ['items', 'collections', 'tags', 'item_tags', 'collection_members', 'links', 'attachments', 'blobs', 'blob_refs', 'doc_state', 'doc_updates', 'doc_blocks', 'change_feed', 'tombstones', 'vault_items']
    .map((table) => [table, Number((hub.sdb.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n)]);
  return JSON.stringify({ counts, blobs: filesUnder(hub.hub.paths.blobsDir) });
}

export function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else out.push(path.relative(dir, full).replace(/\\/g, '/'));
    }
  };
  visit(dir);
  return out.sort();
}

/** Every file of the Hub's data root whose bytes contain `needle` (a plaintext marker must never be on disk). */
export function filesContaining(root: string, needle: string): string[] {
  const found: string[] = [];
  const bytes = Buffer.from(needle, 'utf8');
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (statSync(full).size > 0 && readFileSync(full).includes(bytes)) found.push(path.relative(root, full));
    }
  };
  visit(root);
  return found;
}

// ---- rewriting a package --------------------------------------------------------------------------------------------------------------------------

export interface PackageEntryBytes { path: string; bytes: Buffer }

/** Every entry of a package in order, whole in memory (these are small specs). */
export async function entriesOf(file: string): Promise<PackageEntryBytes[]> {
  return [...(await readPackageToMap(file, 256 * MIB)).entries()].map(([entryPath, bytes]) => ({ path: entryPath, bytes }));
}

export async function writeEntries(file: string, entries: readonly PackageEntryBytes[]): Promise<string> {
  mkdirSync(path.dirname(file), { recursive: true });
  rmSync(file, { force: true });
  const writer = createPackageWriter(file, 1_700_000_000);
  for (const entry of entries) await writer.addBuffer(entry.path, entry.bytes);
  await writer.finish();
  return file;
}

export const manifestOf = (entries: readonly PackageEntryBytes[]): ExportManifest => JSON.parse(entries.find((e) => e.path === EXPORT_MANIFEST_PATH)!.bytes.toString('utf8')) as ExportManifest;

/** Replaces the manifest entry with `manifest` serialised like the exporter does. */
function withManifest(entries: readonly PackageEntryBytes[], manifest: ExportManifest): PackageEntryBytes[] {
  return entries.map((entry) => (entry.path === EXPORT_MANIFEST_PATH ? { path: entry.path, bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) } : entry));
}

/** Changes one entry's bytes and, when `reseal`, fixes the manifest's size, SHA-256 and self-hash so the change is invisible to the checksums (a buggy or hostile writer). */
export function changePart(entries: readonly PackageEntryBytes[], entryPath: string, change: (bytes: Buffer) => Buffer, reseal: boolean): PackageEntryBytes[] {
  const next = entries.map((entry) => (entry.path === entryPath ? { path: entry.path, bytes: change(entry.bytes) } : entry));
  if (!reseal) return next;
  const manifest = manifestOf(next);
  const parts: ExportPart[] = manifest.parts.map((part) => {
    if (part.path !== entryPath) return part;
    const bytes = next.find((entry) => entry.path === entryPath)!.bytes;
    return { ...part, bytes: bytes.length, sha256: sha256(bytes) };
  });
  const { exportId, createdAt, counts, vault } = manifest;
  return withManifest(next, sealManifest({ exportId, createdAt, counts, parts, vault }, sha256));
}

/** Changes the manifest's own fields and re-seals the self-hash. */
export function changeManifest(entries: readonly PackageEntryBytes[], change: (manifest: ExportManifest) => ExportManifest): PackageEntryBytes[] {
  const changed = change(manifestOf(entries));
  const { exportId, createdAt, counts, parts, vault } = changed;
  return withManifest(entries, sealManifest({ exportId, createdAt, counts, parts, vault }, sha256));
}

/** The manifest edited WITHOUT re-sealing (its self-hash no longer matches). */
export function tamperManifest(entries: readonly PackageEntryBytes[], change: (manifest: ExportManifest) => ExportManifest): PackageEntryBytes[] {
  return withManifest(entries, change(manifestOf(entries)));
}

export const flipByte = (bytes: Buffer, at = Math.floor(bytes.length / 2)): Buffer => { const out = Buffer.from(bytes); out[at] = out[at]! ^ 0x01; return out; };

/** The vault part with its frames reordered, dropped or doubled (re-framed with valid length prefixes). */
export function reframe(bytes: Buffer, change: (frames: Uint8Array[]) => Uint8Array[]): Buffer {
  const frames = splitVaultFrames(bytes);
  if (frames === null) throw new Error('not a vault part');
  return Buffer.concat(change(frames).map((frame) => Buffer.from(frameBytes(frame))));
}

