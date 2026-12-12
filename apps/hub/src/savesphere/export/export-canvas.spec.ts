import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { EXPORT_STATE_FORMAT_ID, EXPORT_STRUCTURE_PATH, canvasDocId } from '@dude-devtools/savesphere';
import type { ExportManifest, ExportNoteState, ExportStructure } from '@dude-devtools/savesphere';
import { CanvasStore, ELEMENT_KINDS } from '@dude-devtools/savesphere-canvas';
import { captureUpdates } from '@dude-devtools/savesphere-doc';
import { ImportError } from '../import/import-service.js';
import {
  callerFor, changeManifest, changePart, entriesOf, exportPackage, libraryState, manifestOf, principalFor, startHub, uploadFile, writeEntries,
} from '../import/import-fixture.js';
import type { PackageEntryBytes } from '../import/import-fixture.js';
import type { UploadHub } from '../../server/uploads-test-helpers.js';
import { OWNER_ACTOR } from './export-fixture.js';

/**
 * The canvas in the DUDE-format export (32-SS4, Milestone 990, PD-218, PD-233): a canvas item is carried with the EXACT state of its `canvas` document (every element kind), imported into an empty Hub
 * as an exact copy and into a library that has content as a copy whose cards point at the imported items; a package that puts a canvas document where a note body belongs, or the other way round, is refused.
 */
const open: UploadHub[] = [];
const fresh = async (): Promise<UploadHub> => { const hub = await startHub(); open.push(hub); return hub; };
afterAll(async () => { for (const hub of open) await hub.close(); });

const decode = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);

/** Every element kind: a frame with a shape of each name, a text, an image, a card pointing at `noteId`, a connector bound to two shapes and two ink elements (one inside the frame). */
function canvasUpdates(noteId: string): { updates: Uint8Array[]; canonical: string; byKind: Record<string, number> } {
  const doc = new Y.Doc({ gc: true });
  const store = new CanvasStore(doc);
  const points = (n: number, seed: number) => Array.from({ length: n }, (_, i) => ({ x: seed * 5 + i * 3, y: seed * 4 + Math.sin(i / 3) * 8, t: i * 5, pressure: 0.5, tilt: 0.7, orientation: 3.9 }));
  const updates = captureUpdates(doc, () => {
    store.add({ id: 'frame-1', kind: 'frame', transform: [0, 0], w: 640, h: 420, style: { title: 'Plan', stroke: '#336699', sw: 2 } });
    for (const [i, shape] of (['rectangle', 'ellipse', 'diamond', 'triangle', 'line'] as const).entries()) {
      store.add({ id: `shape-${shape}`, kind: 'shape', parent: 'frame-1', transform: [20 + i * 110, 40], w: 90, h: 60, data: { shape }, style: { stroke: '#112233', fill: i % 2 === 0 ? '#aabbcc' : null, sw: 2 } });
    }
    store.add({ id: 'arrow', kind: 'connector', parent: 'frame-1', bindA: { id: 'shape-rectangle', a: 'r' }, bindB: 'shape-ellipse', pointA: [0, 0], pointB: [10, 10], style: { stroke: '#cc0000', sw: 3 } });
    store.add({ id: 'text-1', kind: 'text', parent: 'frame-1', transform: [20, 140], w: 260, h: 80, text: 'Q3 goals\nship the canvas' });
    store.add({ id: 'image-1', kind: 'image', parent: 'frame-1', transform: [300, 140], w: 160, h: 100, data: { sha: 'ab'.repeat(32) } });
    store.add({ id: 'card-1', kind: 'card', parent: 'frame-1', transform: [20, 260], w: 240, h: 110, data: { item: noteId, title: 'Roadmap note' } });
    store.addInk({ id: 'ink-in', tool: 'pen', brush: 'pressure-pen', size: 3, color: '#ff6600', startTime: 0, points: points(40, 3) }, { parent: 'frame-1' });
    store.addInk({ id: 'ink-out', tool: 'pen', brush: 'pressure-pen', size: 2, color: 'auto', startTime: 0, points: points(25, 9) }, { transform: [1, 0, 0, 1, 900, 40] });
  });
  const byKind = store.usage().byKind as Record<string, number>;
  return { updates, canonical: store.canonicalJson(), byKind };
}

interface Source { hub: UploadHub; noteId: string; canvasId: string; canonical: string; file: string; entries: PackageEntryBytes[] }
let source: Source;

beforeAll(async () => {
  const hub = await fresh();
  const ss = hub.ss!;
  const note = ss.notes.items.create({ type: 'note', title: 'Roadmap note', tags: ['plan'] }, OWNER_ACTOR);
  const canvas = ss.notes.items.createCanvas({ title: 'Quarter board', tags: ['plan', 'q3'], pinned: true }, OWNER_ACTOR);
  const built = canvasUpdates(note.id);
  // every element kind is in the scene the spec builds
  for (const kind of ELEMENT_KINDS) expect(built.byKind[kind], kind).toBeGreaterThan(0);
  for (const update of built.updates) ss.docs.applyUpdate({ itemId: canvas.id, docId: canvasDocId(canvas.id) }, update, null);
  const exported = await exportPackage(hub);
  source = { hub, noteId: note.id, canvasId: canvas.id, canonical: built.canonical, file: exported.file, entries: await entriesOf(exported.file) };
}, 120_000);

const structureOfPackage = (entries: readonly PackageEntryBytes[]): ExportStructure => JSON.parse(entries.find((e) => e.path === EXPORT_STRUCTURE_PATH)!.bytes.toString('utf8')) as ExportStructure;
const storeOf = (state: Uint8Array): CanvasStore => { const doc = new Y.Doc({ gc: true }); Y.applyUpdate(doc, state); return new CanvasStore(doc); };
const canvasStateOf = (hub: UploadHub, itemId: string): Uint8Array => hub.ss!.docs.getState({ itemId, docId: canvasDocId(itemId) }).state;

describe('what the export carries', () => {
  it('lists the canvas item with a state part, counts it, and writes its Markdown copy as front matter only', () => {
    const structure = structureOfPackage(source.entries);
    const record = structure.items.find((i) => i.id === source.canvasId)!;
    expect(record).toMatchObject({ type: 'canvas', title: 'Quarter board', pinned: true, tags: ['plan', 'q3'], statePath: `states/${source.canvasId}.json` });
    const manifest = manifestOf(source.entries);
    expect(manifest.counts).toMatchObject({ items: 2, notes: 1, files: 0, canvases: 1 });
    const markdown = decode(source.entries.find((e) => e.path === record.markdownPath)!.bytes);
    expect(markdown).toContain('type: canvas');
    expect(markdown).toContain('title: "Quarter board"');
    expect(markdown.split('---')[2]!.trim()).toBe('');
    // the note's own state part is unmarked
    const noteState = JSON.parse(decode(source.entries.find((e) => e.path === `states/${source.noteId}.json`)!.bytes)) as ExportNoteState;
    expect(noteState.docKind).toBeUndefined();
  });

  it('carries the exact state of the canvas document: every element kind, and the bytes the Hub holds', () => {
    const part = JSON.parse(decode(source.entries.find((e) => e.path === `states/${source.canvasId}.json`)!.bytes)) as ExportNoteState;
    expect(part).toMatchObject({ format: EXPORT_STATE_FORMAT_ID, version: 1, itemId: source.canvasId, docKind: 'canvas' });
    const state = new Uint8Array(Buffer.from(part.yjsStateBase64, 'base64'));
    expect(Buffer.from(state).equals(Buffer.from(canvasStateOf(source.hub, source.canvasId)))).toBe(true);
    const store = storeOf(state);
    expect(store.canonicalJson()).toBe(source.canonical);
    expect(store.usage().byKind).toEqual({ ink: 2, text: 1, shape: 5, connector: 1, image: 1, card: 1, frame: 1 });
    expect(store.text('text-1')).toBe('Q3 goals\nship the canvas');
    expect(store.get('arrow')!.bindA).toEqual({ id: 'shape-rectangle', a: 'r' });
    expect(store.get('card-1')!.data).toEqual({ item: source.noteId, title: 'Roadmap note' });
    expect(store.get('image-1')!.data).toEqual({ sha: 'ab'.repeat(32) });
    expect(store.stroke('ink-in')!.points).toHaveLength(40);
    expect(store.get('ink-in')!.parent).toBe('frame-1');
  });
});

describe('export then import into an empty Hub', () => {
  let dest: UploadHub;
  beforeAll(async () => {
    dest = await fresh();
    const uploadId = await uploadFile(dest, source.file);
    const preview = await dest.ss!.imports!.preview(uploadId, principalFor(dest));
    expect(preview).toBeDefined();
    const job = await dest.ss!.imports!.start({ uploadId, mode: 'into-empty' }, callerFor(dest), principalFor(dest)).done;
    expect(job).toMatchObject({ status: 'complete', items: 2 });
  }, 120_000);

  it('brings the canvas back as an exact copy: same id, type, metadata and document state', () => {
    const view = dest.ss!.notes.items.get(source.canvasId)!;
    expect(view).toMatchObject({ id: source.canvasId, type: 'canvas', title: 'Quarter board', pinned: true, tags: ['plan', 'q3'] });
    const state = canvasStateOf(dest, source.canvasId);
    expect(Buffer.from(state).equals(Buffer.from(canvasStateOf(source.hub, source.canvasId)))).toBe(true);
    expect(storeOf(state).canonicalJson()).toBe(source.canonical);
    expect(dest.sdb.db.prepare('SELECT kind, last_seq, materialized_seq FROM doc_state WHERE doc_id = ?').get(canvasDocId(source.canvasId))).toEqual({ kind: 'canvas', last_seq: 1, materialized_seq: 1 });
    // a replica that pulls from 0 receives the whole document, and a doc feed row says it moved
    const pulled = dest.ss!.docs.pullUpdates({ itemId: source.canvasId, docId: canvasDocId(source.canvasId) }, 0);
    expect(pulled.updates).toHaveLength(1);
    expect(dest.sdb.db.prepare("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'doc' AND entity_id = ?").get(canvasDocId(source.canvasId))).toMatchObject({ n: expect.any(Number) });
    // the note came with it, and the canvas is not a note: its item-keyed body does not exist
    expect(dest.ss!.notes.items.get(source.noteId)).toMatchObject({ type: 'note' });
    expect(() => dest.ss!.docs.getState(source.canvasId)).toThrowError();
  });

  it('exports again to the same canvas part, byte for byte', async () => {
    const again = await exportPackage(dest);
    const entries = await entriesOf(again.file);
    const a = source.entries.find((e) => e.path === `states/${source.canvasId}.json`)!.bytes;
    const b = entries.find((e) => e.path === `states/${source.canvasId}.json`)!.bytes;
    expect(b.equals(a)).toBe(true);
    expect(manifestOf(entries).counts).toMatchObject({ items: 2, notes: 1, canvases: 1 });
  });
});

describe('merge-as-copies into a library that has content', () => {
  it('gives the canvas a new id, points its cards at the imported items and leaves what exists alone', async () => {
    const dest = await fresh();
    const existing = dest.ss!.notes.items.create({ type: 'note', title: 'Already here' }, OWNER_ACTOR);
    const existingCanvas = dest.ss!.notes.items.createCanvas({ title: 'Already a board' }, OWNER_ACTOR);
    const before = Buffer.from(canvasStateOf(dest, existingCanvas.id));
    const uploadId = await uploadFile(dest, source.file);
    const job = await dest.ss!.imports!.start({ uploadId, mode: 'merge-as-copies' }, callerFor(dest), principalFor(dest)).done;
    expect(job).toMatchObject({ status: 'complete', items: 2 });

    const canvases = dest.ss!.notes.items.list({ type: 'canvas' }).items.filter((i) => i.id !== existingCanvas.id);
    expect(canvases).toHaveLength(1);
    const copy = canvases[0]!;
    expect(copy.id).not.toBe(source.canvasId);
    expect(copy).toMatchObject({ title: 'Quarter board', type: 'canvas' });
    const notes = dest.ss!.notes.items.list({ type: 'note' }).items.filter((i) => i.id !== existing.id);
    expect(notes).toHaveLength(1);
    const importedNote = notes[0]!;
    expect(importedNote.id).not.toBe(source.noteId);

    const store = storeOf(canvasStateOf(dest, copy.id));
    expect(store.get('card-1')!.data).toEqual({ item: importedNote.id, title: 'Roadmap note' });
    // nothing else changed: the element IDs, the bindings and the image are what they were
    expect(store.ids().sort()).toEqual(storeOf(canvasStateOf(source.hub, source.canvasId)).ids().sort());
    expect(store.get('arrow')!.bindB).toEqual({ id: 'shape-ellipse' });
    expect(store.get('image-1')!.data).toEqual({ sha: 'ab'.repeat(32) });
    expect(store.usage().byKind).toEqual({ ink: 2, text: 1, shape: 5, connector: 1, image: 1, card: 1, frame: 1 });
    // what was there is untouched
    expect(Buffer.from(canvasStateOf(dest, existingCanvas.id)).equals(before)).toBe(true);
    expect(dest.ss!.notes.items.get(existing.id)).toMatchObject({ title: 'Already here' });
  }, 120_000);
});

describe('a package that confuses a canvas with a note is refused, with the library unchanged', () => {
  let dest: UploadHub;
  let dir: string;
  let counter = 0;
  beforeAll(async () => { dest = await fresh(); dir = mkdtempSync(path.join(os.tmpdir(), 'export-canvas-')); }, 60_000);

  async function attempt(entries: PackageEntryBytes[]) {
    const file = await writeEntries(path.join(dir, `case-${counter += 1}.tar.gz`), entries);
    const uploadId = await uploadFile(dest, file);
    const stateBefore = libraryState(dest);
    const previewError = await dest.ss!.imports!.preview(uploadId, principalFor(dest)).then(() => null, (error: unknown) => error);
    const job = await dest.ss!.imports!.start({ uploadId, mode: 'into-empty' }, callerFor(dest), principalFor(dest)).done;
    return { previewError, job, unchanged: libraryState(dest) === stateBefore };
  }
  const markState = (entries: PackageEntryBytes[], itemId: string, change: (doc: Record<string, unknown>) => void): PackageEntryBytes[] =>
    changePart(entries, `states/${itemId}.json`, (bytes) => { const doc = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>; change(doc); return Buffer.from(JSON.stringify(doc)); }, true);

  const cases: Array<[string, () => PackageEntryBytes[]]> = [
    ['a canvas whose state part does not say it is one', () => markState(source.entries, source.canvasId, (doc) => { delete doc.docKind; })],
    ['a note whose state part says it is a canvas', () => markState(source.entries, source.noteId, (doc) => { doc.docKind = 'canvas'; })],
    ['an unknown document kind', () => markState(source.entries, source.canvasId, (doc) => { doc.docKind = 'pdf-annotations'; })],
    ['a canvas with no state part listed', () => changePart(source.entries, EXPORT_STRUCTURE_PATH, (bytes) => { const s = JSON.parse(bytes.toString('utf8')) as ExportStructure; s.items.find((i) => i.id === source.canvasId)!.statePath = null; return Buffer.from(JSON.stringify(s)); }, true)],
    ['a canvas count that is not what the structure holds', () => changeManifest(source.entries, (m: ExportManifest) => ({ ...m, counts: { ...m.counts, canvases: 2 } }))],
    ['a canvas that is counted as a file', () => changeManifest(source.entries, (m: ExportManifest) => ({ ...m, counts: { ...m.counts, files: 1, canvases: 0 } }))],
  ];

  it.each(cases)('%s', async (_name, entries) => {
    const result = await attempt(entries());
    expect(result.job).toMatchObject({ status: 'failed', items: 0 });
    expect(result.unchanged).toBe(true);
    expect(result.previewError).toBeInstanceOf(ImportError);
    expect(['state-invalid', 'structure-invalid']).toContain((result.previewError as ImportError).reason);
    expect(result.job.error).toBe((result.previewError as ImportError).reason);
  }, 120_000);

  it('still imports the untouched package', async () => {
    const result = await attempt(source.entries);
    expect(result.previewError).toBeNull();
    expect(result.job).toMatchObject({ status: 'complete', items: 2 });
  }, 120_000);
});
