import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { captureUpdates } from '@dude-devtools/savesphere-doc';
import { AnnotationLayer, annotationBlockId, parseAnnotationBlockId } from '@dude-devtools/savesphere-pdf/annotations';
import { pdfAnnotationsDocId } from '@dude-devtools/savesphere';
import { createNotesServices } from '../index.js';
import { readFeed } from '../change-feed.js';
import { loadReplicaPassages } from '../replica-passages.js';
import { ANNOTATION_ORDINAL_BASE, DERIVED_ORDINAL_BASE, replaceDerivedPassages } from '../processing/derived-passages.js';
import { MATERIALIZE_QUIET_MS } from './materializer.js';
import { T0, addParagraph, docFixture, replica } from './doc-test-helpers.js';
import type { DocFixture } from './doc-test-helpers.js';

const SHA = 'c'.repeat(64);
const stamp = new Date(T0).toISOString();
const fixtures: DocFixture[] = [];
const make = (): DocFixture => {
  const f = docFixture();
  fixtures.push(f);
  return f;
};
afterEach(() => { for (const f of fixtures.splice(0)) f.close(); });

const pdf = (f: DocFixture, itemId: string, attachmentId: string, sha = SHA): void => {
  f.db.prepare('INSERT OR IGNORE INTO blobs(sha256, size, created_at) VALUES(?, 3, ?)').run(sha, stamp);
  f.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, 'a.pdf', 'application/pdf', 3, 'attachment', ?)").run(attachmentId, itemId, sha, stamp);
};

/** A client: a layer over its own Y.Doc whose edits come back as updates. */
function client(): { layer: AnnotationLayer; edit(run: (layer: AnnotationLayer) => void): Uint8Array[] } {
  const doc = new Y.Doc();
  let n = 0;
  const layer = new AnnotationLayer(doc, { newId: () => `c${(n += 1)}` });
  return { layer, edit: (run) => captureUpdates(doc, () => run(layer)) };
}
const annotationRows = (f: DocFixture, itemId: string): Array<{ ordinal: number; block_id: string; kind: string; text: string }> =>
  f.db.prepare('SELECT ordinal, block_id, kind, text FROM doc_blocks WHERE item_id = ? AND ordinal >= ? ORDER BY ordinal').all(itemId, ANNOTATION_ORDINAL_BASE) as Array<{ ordinal: number; block_id: string; kind: string; text: string }>;

describe('annotation passages on the Hub (PD-226, PD-232)', () => {
  it('derives annotation passages with a page anchor from the Hub\'s own merged state, debounced, and follows edits and deletes', () => {
    const f = make();
    const services = createNotesServices({ db: f.db, now: () => f.clock.t });
    const item = f.note('f1', 'file');
    pdf(f, item, 'at1');
    const layerRef = f.store.ensurePdfAnnotationLayer(item, 'at1');
    const ref = { itemId: item, docId: layerRef.docId };
    const c = client();
    const updates = c.edit((l) => {
      l.addMarkup({ kind: 'highlight', anchor: { pageIndex: 3, quads: [[0, 12, 100, 12, 0, 0, 100, 0]], quote: { exact: 'covered text', prefix: '', suffix: '' } } });
      l.addComment({ pageIndex: 3, target: { point: [10, 10] }, text: 'ask about the warranty' });
      l.addTextBox({ pageIndex: 0, rect: { x: 5, y: 5, width: 100, height: 20 }, text: 'Jane Doe' });
    });
    for (const update of updates) f.store.applyUpdate(ref, update, 'dev-1');
    expect(annotationRows(f, item)).toEqual([]); // nothing is indexed inside the quiet window
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    const rows = annotationRows(f, item);
    expect(rows.map((r) => [r.block_id, r.kind, r.text])).toEqual([
      ['p0.c3', 'annotation', 'Jane Doe'],
      ['p3.c2', 'annotation', 'ask about the warranty'],
    ]);
    expect(rows.every((r) => r.ordinal >= ANNOTATION_ORDINAL_BASE)).toBe(true);
    expect(parseAnnotationBlockId(rows[1]!.block_id)).toEqual({ pageIndex: 3, annotationId: 'c2' });
    expect(f.db.prepare('SELECT materialized_seq, last_seq FROM doc_state WHERE doc_id = ?').get(layerRef.docId)).toEqual({ materialized_seq: 3, last_seq: 3 });

    // Found through the same index as every other passage, with the anchor in the hit.
    const hit = services.search.search({ q: 'warrant' }).results[0]!;
    expect(hit.item.id).toBe(item);
    expect(hit.snippet).toMatchObject({ blockId: 'p3.c2', kind: 'annotation' });

    // An edit changes the passage; deleting the annotation removes it.
    f.store.applyUpdate(ref, c.edit((l) => { l.setText(3, 'c2', 'ask about the receipt'); })[0]!, 'dev-1');
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(services.search.search({ q: 'warranty' }).results).toEqual([]);
    expect(services.search.search({ q: 'receipt' }).results[0]!.snippet).toMatchObject({ blockId: 'p3.c2' });
    for (const update of c.edit((l) => { l.delete(3, 'c2'); l.delete(0, 'c3'); })) f.store.applyUpdate(ref, update, 'dev-1');
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(annotationRows(f, item)).toEqual([]);
    services.search.checkIndex();
  });

  it('feeds the replicas (Milestone 988, PD-232): one passages row per changed pass, the answer anchors the page and the attachment, and a deleted comment ends in a tombstone', () => {
    const f = make();
    const item = f.note('f1', 'file');
    pdf(f, item, 'at1');
    const ref = { itemId: item, docId: f.store.ensurePdfAnnotationLayer(item, 'at1').docId };
    const c = client();
    const feed = () => readFeed(f.db, 0, 1000).entries.filter((e) => e.entityKind === 'passages').map((e) => [e.entityId, e.op, e.revision]);
    f.store.applyUpdate(ref, c.edit((l) => { l.addComment({ pageIndex: 3, target: { point: [10, 10] }, text: 'ask about the warranty' }); })[0]!, 'dev-1');
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(feed()).toEqual([[item, 'upsert', 1]]);
    expect(loadReplicaPassages(f.db, [item]).found).toEqual([{ itemId: item, truncated: false, passages: [{ kind: 'annotation', blockId: 'p3.c1', text: 'ask about the warranty', page: 4, attachmentId: 'at1' }] }]);
    // An unchanged pass writes nothing; a change does.
    f.store.applyUpdate(ref, c.edit((l) => { l.setText(3, 'c1', 'ask about the receipt'); })[0]!, 'dev-1');
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(feed()).toEqual([[item, 'upsert', 1], [item, 'upsert', 2]]);
    f.store.applyUpdate(ref, c.edit((l) => { l.delete(3, 'c1'); })[0]!, 'dev-1');
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(feed()).toEqual([[item, 'upsert', 1], [item, 'upsert', 2], [item, 'delete', 3]]);
    expect(loadReplicaPassages(f.db, [item])).toEqual({ found: [], missing: [item] });
  });

  it('never trusts what a writer says about the document: it indexes only what the merged Yjs state holds', () => {
    const f = make();
    const item = f.note('f1', 'file');
    pdf(f, item, 'at1');
    const ref = { itemId: item, docId: f.store.ensurePdfAnnotationLayer(item, 'at1').docId };
    const doc = new Y.Doc();
    // A hostile writer plants entries a layer would never write: wrong shapes, a bad id, a huge text. Only the valid comment survives.
    const update = captureUpdates(doc, () => doc.transact(() => {
      const map = doc.getMap<unknown>('annot:2');
      map.set('plain', 'string');
      map.set('bad id!', new Y.Map());
      const ok = new Y.Map<unknown>();
      ok.set('k', 'comment');
      ok.set('o', [1, 2]);
      ok.set('b', new Y.Text('legit note'));
      map.set('ok1', ok);
      const wrong = new Y.Map<unknown>();
      wrong.set('k', 'comment');
      wrong.set('o', ['x', 2]);
      wrong.set('b', new Y.Text('planted'));
      map.set('wrong', wrong);
    }));
    f.store.applyUpdate(ref, update[0]!, 'dev-1');
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(annotationRows(f, item).map((r) => [r.block_id, r.text])).toEqual([['p2.ok1', 'legit note']]);
  });

  it('keeps the three passage ranges apart: the note body, a processor\'s derived text and the annotations', () => {
    const f = make();
    const item = f.note('n1', 'note');
    pdf(f, item, 'at1');
    const noteReplica = replica();
    f.store.applyUpdate(item, noteReplica.edit((frag) => { addParagraph(frag, 'p1', 'the body text'); })[0]!, 'dev-1');
    const ref = { itemId: item, docId: f.store.ensurePdfAnnotationLayer(item, 'at1').docId };
    const c = client();
    f.store.applyUpdate(ref, c.edit((l) => { l.addComment({ pageIndex: 1, target: { point: [0, 0] }, text: 'margin note' }); })[0]!, 'dev-1');
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    replaceDerivedPassages(f.db, item, 'artifact-1', ['derived page text']);
    const all = f.db.prepare('SELECT ordinal, block_id, kind FROM doc_blocks WHERE item_id = ? ORDER BY ordinal').all(item) as Array<{ ordinal: number; block_id: string; kind: string }>;
    expect(all.map((r) => [r.block_id, r.kind])).toEqual([['p1', 'paragraph'], ['artifact-1', 'snapshot'], ['p1.' + 'c1', 'annotation']]);
    expect(all[1]!.ordinal).toBe(DERIVED_ORDINAL_BASE);
    expect(all[2]!.ordinal).toBe(ANNOTATION_ORDINAL_BASE);
    // The note's next materialization rewrites only the body rows; the derived range's next write and removal never touch the annotation rows.
    f.store.applyUpdate(item, noteReplica.edit((frag) => { addParagraph(frag, 'p2', 'more body'); })[0]!, 'dev-1');
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    replaceDerivedPassages(f.db, item, 'artifact-2', ['second derived']);
    replaceDerivedPassages(f.db, item, 'artifact-1', []);
    expect(annotationRows(f, item).map((r) => r.text)).toEqual(['margin note']);
    expect((f.db.prepare('SELECT block_id FROM doc_blocks WHERE item_id = ? AND ordinal < ? ORDER BY ordinal').all(item, DERIVED_ORDINAL_BASE) as Array<{ block_id: string }>).map((r) => r.block_id)).toEqual(['p1', 'p2']);
    expect(f.db.prepare('SELECT block_id FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ?').all(item, DERIVED_ORDINAL_BASE, ANNOTATION_ORDINAL_BASE)).toEqual([{ block_id: 'artifact-2' }]);
  });

  it('indexes every layer of an item (a second PDF), and a layer for other bytes starts empty', () => {
    const f = make();
    const item = f.note('f1', 'file');
    pdf(f, item, 'at1');
    pdf(f, item, 'at2', 'd'.repeat(64));
    const one = { itemId: item, docId: f.store.ensurePdfAnnotationLayer(item, 'at1').docId };
    const two = { itemId: item, docId: f.store.ensurePdfAnnotationLayer(item, 'at2').docId };
    const a = client();
    const b = client();
    f.store.applyUpdate(one, a.edit((l) => { l.addComment({ pageIndex: 0, target: { point: [0, 0] }, text: 'first pdf note' }); })[0]!, null);
    f.store.applyUpdate(two, b.edit((l) => { l.addComment({ pageIndex: 0, target: { point: [0, 0] }, text: 'second pdf note' }); })[0]!, null);
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(annotationRows(f, item).map((r) => r.text).sort()).toEqual(['first pdf note', 'second pdf note']);
    expect(annotationBlockId(0, 'c1')).toBe('p0.c1');
  });

  it('catches up a layer whose pass never ran (a crash between the update and the pass)', () => {
    const f = make();
    const item = f.note('f1', 'file');
    pdf(f, item, 'at1');
    const ref = { itemId: item, docId: f.store.ensurePdfAnnotationLayer(item, 'at1').docId };
    f.store.applyUpdate(ref, client().edit((l) => { l.addComment({ pageIndex: 4, target: { point: [0, 0] }, text: 'left behind' }); })[0]!, null);
    f.store.annotations.dispose(); // the timer is lost, as in a crash
    expect(annotationRows(f, item)).toEqual([]);
    expect(f.store.annotations.catchUp()).toBe(1);
    expect(annotationRows(f, item).map((r) => r.text)).toEqual(['left behind']);
    expect(f.store.annotations.catchUp()).toBe(0);
  });

  it('indexes nothing for a vault item and refuses to register a layer for one (PD-138)', () => {
    const f = make();
    const item = f.note('f1', 'file');
    pdf(f, item, 'at1');
    const ref = { itemId: item, docId: f.store.ensurePdfAnnotationLayer(item, 'at1').docId };
    f.store.applyUpdate(ref, client().edit((l) => { l.addComment({ pageIndex: 0, target: { point: [0, 0] }, text: 'secret words' }); })[0]!, null);
    f.scheduler.advance(MATERIALIZE_QUIET_MS);
    expect(annotationRows(f, item)).toHaveLength(1);
    // The item becomes a vault id (simulated: the repo has no move operation): the next pass removes the rows and indexes nothing.
    f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(item);
    expect(f.store.annotations.run(item)).toBe(0);
    expect(annotationRows(f, item)).toEqual([]);
    expect(() => f.store.ensurePdfAnnotationLayer(item, 'at1')).toThrow(expect.objectContaining({ code: 'not-found' }));
  });

  it('audits a new layer once (ids only, with the asking device) and not a repeat', () => {
    const f = make();
    const item = f.note('f1', 'file');
    pdf(f, item, 'at1');
    f.store.ensurePdfAnnotationLayer(item, 'at1', 'dev-9');
    f.store.ensurePdfAnnotationLayer(item, 'at1', 'dev-9');
    f.store.ensurePdfAnnotationLayer(item, 'at1');
    expect(f.audits).toEqual([{ event: 'savesphere.annotation-layer-created', outcome: 'success', deviceId: 'dev-9', detail: { itemId: item, attachmentId: 'at1', docId: pdfAnnotationsDocId('at1', SHA) }, at: T0 }]);
  });
});
