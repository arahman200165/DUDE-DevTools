import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { canvasDocId, noteBodyDocId, pdfAnnotationsDocId } from '@dude-devtools/savesphere';
import { DocError, docRefOf } from './doc-store.js';
import type { DocAppliedEvent } from './doc-store.js';
import { T0, addParagraph, docFixture, replica } from './doc-test-helpers.js';
import type { DocFixture } from './doc-test-helpers.js';

const SHA = 'c'.repeat(64);
const SHA2 = 'd'.repeat(64);
const fixtures: DocFixture[] = [];
const make = (options: Parameters<typeof docFixture>[0] = {}): DocFixture => {
  const f = docFixture(options);
  fixtures.push(f);
  return f;
};
afterEach(() => { for (const f of fixtures.splice(0)) f.close(); });

const refusal = (run: () => unknown): DocError => {
  try { run(); } catch (error) { if (error instanceof DocError) return error; throw error; }
  throw new Error('expected a DocError');
};
/** A plain Yjs update (a canvas or annotation writer owns the shape; the Hub only merges it). */
const mapUpdate = (key: string, value: string): Uint8Array => {
  const doc = new Y.Doc();
  let update: Uint8Array = new Uint8Array();
  doc.on('update', (u: Uint8Array) => { update = u; });
  doc.getMap('elements').set(key, value);
  return update;
};
const stamp = new Date(T0).toISOString();
const pdf = (f: DocFixture, itemId: string, attachmentId: string, sha = SHA, mediaType = 'application/pdf'): void => {
  f.db.prepare('INSERT OR IGNORE INTO blobs(sha256, size, created_at) VALUES(?, 3, ?)').run(sha, stamp);
  f.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, 'a.pdf', ?, 3, 'attachment', ?)").run(attachmentId, itemId, sha, mediaType, stamp);
};

describe('document kinds in the doc store (PD-218)', () => {
  it('gives the five 32-SS5 kinds the same note body as a note, and a file or a canvas none (Milestone 1006, PD-243)', () => {
    const f = make();
    const [update] = replica().edit((frag) => { addParagraph(frag, 'b1', 'hello'); });
    for (const kind of ['task', 'journal', 'flashcard', 'person', 'event']) {
      const id = f.note(`k-${kind}`, kind);
      expect(f.store.applyUpdate(id, update!, null), kind).toEqual({ seq: 1, duplicate: false });
      expect(f.store.getState(id)).toMatchObject({ docId: noteBodyDocId(id), kind: 'note-body', seq: 1 });
    }
    expect(refusal(() => f.store.applyUpdate(f.note('plain-file', 'file'), update!, null)).code).toBe('unsupported-type');
  });

  it('keeps the item-keyed forms as aliases for the note body and names the document in the state', () => {
    const f = make();
    const id = f.note('n1');
    const [update] = replica().edit((frag) => { addParagraph(frag, 'b1', 'hello'); });
    expect(f.store.applyUpdate(id, update!, null)).toEqual({ seq: 1, duplicate: false });
    const alias = f.store.getState(id);
    const named = f.store.getState({ itemId: id, docId: noteBodyDocId(id) });
    expect(alias).toMatchObject({ docId: noteBodyDocId(id), kind: 'note-body', seq: 1 });
    expect(named).toEqual(alias);
    expect(f.store.pullUpdates(docRefOf(id, noteBodyDocId(id)), 0).updates.map((u) => u.seq)).toEqual([1]);
    expect(f.db.prepare('SELECT doc_id, kind FROM doc_state').all()).toEqual([{ doc_id: noteBodyDocId(id), kind: 'note-body' }]);
    // The body's feed row is still the materializer's and still keyed by the item.
    f.store.materializer.run(id);
    expect(f.host.feed).toEqual([{ itemId: id, seq: 1, deviceId: null }]);
  });

  it('refuses an address that is not the item\'s own document', () => {
    const f = make();
    const a = f.note('a');
    f.note('b');
    f.note('c', 'canvas');
    expect(refusal(() => f.store.getState({ itemId: a, docId: noteBodyDocId('b') })).code).toBe('not-found');
    expect(refusal(() => f.store.getState({ itemId: a, docId: 'garbage' })).code).toBe('not-found');
    expect(refusal(() => f.store.getState({ itemId: a, docId: canvasDocId(a) })).code).toBe('unsupported-type'); // a note is no canvas
    expect(refusal(() => f.store.getState({ itemId: 'c', docId: noteBodyDocId('c') })).code).toBe('unsupported-type'); // a canvas has no body
    expect(refusal(() => f.store.getState({ itemId: a, docId: pdfAnnotationsDocId('x', SHA) })).code).toBe('not-found'); // no such layer
    expect(refusal(() => f.store.getState({ itemId: 'missing', docId: canvasDocId('missing') })).code).toBe('not-found');
  });

  it('stores a canvas document of its own: numbered log, snapshot, feed row, no passages', () => {
    const f = make();
    const id = f.note('c1', 'canvas');
    const ref = { itemId: id, docId: canvasDocId(id) };
    const events: DocAppliedEvent[] = [];
    f.store.onApplied((event) => events.push(event));
    expect(f.store.ensureDoc(ref)).toBe(0);
    expect(f.store.applyUpdate(ref, mapUpdate('e1', 'rect'), 'dev-1')).toEqual({ seq: 1, duplicate: false });
    expect(f.store.applyUpdate(ref, mapUpdate('e2', 'ellipse'), 'dev-1')).toEqual({ seq: 2, duplicate: false });
    expect(f.store.batchPush(ref, [mapUpdate('e3', 'line')], 'dev-1')).toMatchObject({ lastSeq: 3 });
    expect(f.store.pullUpdates(ref, 1)).toMatchObject({ lastSeq: 3, hasMore: false, updates: [{ seq: 2, deviceId: 'dev-1', origin: 'client' }, { seq: 3 }] });
    const view = f.store.getState(ref);
    expect(view).toMatchObject({ docId: canvasDocId(id), kind: 'canvas', seq: 3 });
    const merged = new Y.Doc();
    Y.applyUpdate(merged, view.state);
    expect([...merged.getMap('elements').keys()].sort()).toEqual(['e1', 'e2', 'e3']);
    expect(events.map((e) => [e.docId, e.kind, e.seq])).toEqual([[canvasDocId(id), 'canvas', 1], [canvasDocId(id), 'canvas', 2], [canvasDocId(id), 'canvas', 3]]);
    // A canvas has no materializer pass (no passages): its feed row is written with the update, keyed by the doc_id. Its card links are a separate, debounced pass (Milestone 993), so it is behind until that runs.
    expect(f.host.feed).toEqual([1, 2, 3].map((seq) => ({ itemId: id, docId: canvasDocId(id), seq, deviceId: 'dev-1' })));
    expect(f.db.prepare('SELECT materialized_seq, last_seq, kind FROM doc_state').get()).toEqual({ materialized_seq: 0, last_seq: 3, kind: 'canvas' });
    expect(f.store.materializer.catchUp()).toBe(0);
    expect(f.store.canvasCards.catchUp()).toBe(1);
    expect(f.db.prepare('SELECT materialized_seq, last_seq, kind FROM doc_state').get()).toEqual({ materialized_seq: 3, last_seq: 3, kind: 'canvas' });
    expect(f.host.links).toEqual([{ itemId: id, links: [] }]);
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM doc_blocks').get()).toEqual({ n: 0 });
    const snapshotId = f.store.createSnapshot(ref, 'named', { label: 'v1' });
    expect(f.db.prepare('SELECT doc_id, item_id, seq FROM doc_snapshots WHERE id = ?').get(snapshotId)).toEqual({ doc_id: canvasDocId(id), item_id: id, seq: 3 });
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM doc_updates WHERE doc_id = ?').get(canvasDocId(id))).toEqual({ n: 3 });
  });

  it('applies the PD-161 ceilings to each document on its own', () => {
    const f = make({ limits: { stateBytes: 200 } });
    const a = f.note('c1', 'canvas');
    const b = f.note('c2', 'canvas');
    const big = (): Uint8Array => { const doc = new Y.Doc(); let u: Uint8Array = new Uint8Array(); doc.on('update', (x: Uint8Array) => { u = x; }); doc.getMap('m').set('k', 'x'.repeat(150)); return u; };
    expect(f.store.applyUpdate({ itemId: a, docId: canvasDocId(a) }, big(), null).duplicate).toBe(false);
    expect(f.store.applyUpdate({ itemId: b, docId: canvasDocId(b) }, big(), null).duplicate).toBe(false); // the other canvas has its own room
    expect(refusal(() => f.store.applyUpdate({ itemId: a, docId: canvasDocId(a) }, mapUpdate('e', 'y'.repeat(150)), null)).code).toBe('doc-too-large');
    expect(f.audits[0]?.detail).toMatchObject({ itemId: a, docId: canvasDocId(a), reason: 'doc-too-large' });
  });

  it('registers one annotation layer per attachment and exact PDF bytes and serves its document', () => {
    const f = make();
    const item = f.note('f1', 'file');
    pdf(f, item, 'at1');
    const layer = f.store.ensurePdfAnnotationLayer(item, 'at1');
    expect(layer).toEqual({ docId: pdfAnnotationsDocId('at1', SHA), created: true });
    expect(f.store.ensurePdfAnnotationLayer(item, 'at1')).toEqual({ docId: layer.docId, created: false });
    const ref = { itemId: item, docId: layer.docId };
    expect(f.store.applyUpdate(ref, mapUpdate('a1', 'ink'), null).seq).toBe(1);
    expect(f.store.getState(ref)).toMatchObject({ docId: layer.docId, kind: 'pdf-annotations', seq: 1 });
    // A second attachment is its own layer with its own numbering; so is the same attachment after its bytes changed.
    pdf(f, item, 'at2', SHA2);
    const second = f.store.ensurePdfAnnotationLayer(item, 'at2');
    expect(f.store.applyUpdate({ itemId: item, docId: second.docId }, mapUpdate('a1', 'text'), null).seq).toBe(1);
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM doc_state WHERE kind = 'pdf-annotations'").get()).toEqual({ n: 2 });
    f.db.prepare('UPDATE attachments SET blob_sha256 = ? WHERE id = ?').run(SHA2, 'at1');
    const replaced = f.store.ensurePdfAnnotationLayer(item, 'at1');
    expect(replaced.docId).toBe(pdfAnnotationsDocId('at1', SHA2));
    expect(replaced.created).toBe(true);
    expect(f.store.getState({ itemId: item, docId: replaced.docId }).seq).toBe(0); // the new bytes start a clean layer; the old one is untouched
    expect(f.store.getState(ref).seq).toBe(1);
  });

  it('refuses to register a layer for a missing, foreign, trashed or non-PDF attachment', () => {
    const f = make();
    const item = f.note('f1', 'file');
    const other = f.note('f2', 'file');
    pdf(f, item, 'at1');
    pdf(f, item, 'at-text', SHA, 'text/plain');
    pdf(f, item, 'at-trashed');
    f.db.prepare("UPDATE attachments SET trashed_at = ? WHERE id = 'at-trashed'").run(stamp);
    expect(refusal(() => f.store.ensurePdfAnnotationLayer(item, 'missing')).code).toBe('not-found');
    expect(refusal(() => f.store.ensurePdfAnnotationLayer(other, 'at1')).code).toBe('not-found');
    expect(refusal(() => f.store.ensurePdfAnnotationLayer(item, 'at-trashed')).code).toBe('not-found');
    expect(refusal(() => f.store.ensurePdfAnnotationLayer(item, 'at-text')).code).toBe('unsupported-type');
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM pdf_annotation_layers').get()).toEqual({ n: 0 });
  });

  it('removes every document of an item with the item and drops their decoded copies', () => {
    const f = make();
    const item = f.note('f1', 'file');
    pdf(f, item, 'at1');
    const layer = f.store.ensurePdfAnnotationLayer(item, 'at1');
    f.store.applyUpdate({ itemId: item, docId: layer.docId }, mapUpdate('a', 'b'), null);
    f.store.evict(item);
    expect(f.store.getState({ itemId: item, docId: layer.docId }).seq).toBe(1); // reloaded from the row
    f.db.prepare('DELETE FROM items WHERE id = ?').run(item);
    for (const table of ['doc_state', 'doc_updates', 'doc_snapshots', 'pdf_annotation_layers']) expect(f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
  });
});
