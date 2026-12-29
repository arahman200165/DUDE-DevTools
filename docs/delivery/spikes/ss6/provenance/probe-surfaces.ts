/** Canvas, ink recognition, PDF annotations, extracted text of guest files, and the relational surfaces (title, tags, notebook names). */
import * as Y from 'yjs';
import { canvasDocId } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { InkStore, type PlacedStroke } from '@dude-devtools/savesphere-ink';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { currentStrokeHash, inkMapName, writeRecord } from '@dude-devtools/savesphere-doc';
import { buildOrganizePrompt } from '@dude-devtools/savesphere-ai';
import { createNotesServices } from '../../../../../apps/hub/src/savesphere/index.js';
import { createOrganizeReader } from '../../../../../apps/hub/src/savesphere/ai/organize/organize-reader.js';
import { replaceOcrPagePassages } from '../../../../../apps/hub/src/savesphere/processing/derived-passages.js';
import { writeRecognition } from '../../../../../packages/savesphere-canvas/src/canvas-ink-recognition.js';
import { apply, done, expect, fixture, judge, materialize, snapshotDoc, withPolicyExcluded, type Actor, type DocFixture, type DocRef } from './prov.js';

const SECRET = 'GUESTSECRET crimson otter 7731';

/** Runs `edit` on a fresh client copy and pushes each transaction as `actor`. */
function edit(f: DocFixture, ref: DocRef, actor: Actor, run: (doc: Y.Doc) => void): void {
  const doc = snapshotDoc(f, ref);
  const updates: Uint8Array[] = [];
  doc.on('update', (u: Uint8Array) => updates.push(u));
  run(doc);
  for (const u of updates) apply(f, ref, u, actor);
}
const stroke = (id: string, seed: number): PlacedStroke => ({
  id, tool: 'pen', brush: 'pressure-pen', size: 2, color: 'auto', startTime: 1,
  points: [0, 1, 2, 3].map((i) => ({ x: seed + i * 7, y: seed + i * 3, t: i, pressure: 0.5, tilt: 0, orientation: 0 })),
});

{
  console.log('-- canvas: guest text element; owner moves it, then duplicates it');
  const f = fixture();
  f.note('cv', 'canvas');
  const ref = { itemId: 'cv', docId: canvasDocId('cv') };
  edit(f, ref, 'guest', (d) => { new CanvasStore(d).add({ id: 'g1', kind: 'text', w: 100, h: 40, text: SECRET }); });
  edit(f, ref, 'owner', (d) => { new CanvasStore(d).transform(['g1'], [1, 0, 0, 1, 50, 50]); });
  materialize(f, ref);
  judge(f, 'cv', 'canvas text element by a guest', SECRET);
  edit(f, ref, 'owner', (d) => { const s = new CanvasStore(d); s.add({ id: 'copy', kind: 'text', w: 100, h: 40, text: SECRET }); s.map.delete('g1'); });
  materialize(f, ref);
  judge(f, 'cv', 'duplicate by the owner (ledger)', SECRET);

  console.log('-- canvas ink: guest strokes, the OWNER device writes the recognition record; then the owner copies the strokes');
  edit(f, ref, 'guest', (d) => { new CanvasStore(d).addInk(stroke('s1', 5)); });
  edit(f, ref, 'owner', (d) => { writeRecognition(d, 'k1', { engine: 'e', version: '1', language: 'en', source: 'device', at: 1, lines: [{ text: 'ink secret heron 5520', strokeIds: ['s1'] }] } as never); });
  materialize(f, ref);
  judge(f, 'cv', 'recognition record written by the owner over guest strokes', 'ink secret heron 5520');
  edit(f, ref, 'owner', (d) => {
    const s = new CanvasStore(d);
    s.addInk(stroke('s2', 5));
    s.map.delete('s1');
    writeRecognition(d, 'k2', { engine: 'e', version: '1', language: 'en', source: 'device', at: 2, lines: [{ text: 'ink secret heron 5520', strokeIds: ['s2'] }] } as never);
  });
  materialize(f, ref);
  judge(f, 'cv', 'copied strokes (same stroke bytes), recognised again', 'ink secret heron 5520');
}

{
  console.log('-- note ink block: guest strokes, owner-written recognition record');
  const f = fixture();
  f.note('ink');
  edit(f, 'ink', 'owner', (d) => { const block = new Y.XmlElement('inkBlock'); block.setAttribute('blockId', 'i1'); d.getXmlFragment('content').insert(0, [block]); });
  edit(f, 'ink', 'guest', (d) => { new InkStore(d, { container: d.getMap(inkMapName('i1')) }).add(stroke('s1', 9)); });
  edit(f, 'ink', 'owner', (d) => {
    const result = writeRecord(d, 'i1', { lines: [{ text: 'ink secret heron 5520' }], engine: 'e', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(d, 'i1'), recognizedAt: 1, source: 'device' });
    console.log(`     writeRecord: ${result}`);
  });
  materialize(f, 'ink');
  judge(f, 'ink', 'ink passage from guest strokes', 'ink secret heron 5520');
}

{
  console.log('-- PDF annotation layer: guest comment, owner edits around it');
  const f = fixture();
  f.note('pdf', 'file');
  const docId = `pdf-annotations:att1:${'a'.repeat(64)}`;
  f.db.exec(`PRAGMA foreign_keys = OFF;
    INSERT INTO pdf_annotation_layers(doc_id, item_id, attachment_id, source_sha256, created_at) VALUES('${docId}', 'pdf', 'att1', '${'a'.repeat(64)}', '2026-10-31T00:00:00.000Z');`);
  const ref = { itemId: 'pdf', docId };
  let id = '';
  edit(f, ref, 'guest', (d) => { id = new AnnotationLayer(d).addComment({ id: 'a1', pageIndex: 0, target: { point: [10, 10] }, text: SECRET }); });
  edit(f, ref, 'owner', (d) => { new AnnotationLayer(d).setText(0, id, `Re: ${SECRET} (noted)`); });
  materialize(f, ref);
  judge(f, 'pdf', 'guest annotation comment, owner edits the same text', SECRET);
}

{
  console.log('-- extracted text (OCR) of a file a guest uploaded: nothing in any Yjs document');
  const f = fixture();
  f.note('file', 'file');
  transaction(f.db, () => replaceOcrPagePassages(f.db, 'file', 'artifact1', 1, [`scan says ${SECRET}`]));
  materialize(f, 'file');
  judge(f, 'file', 'document provenance alone (no attachment actor)', SECRET, true);
  f.db.prepare("UPDATE doc_blocks SET guest = 1 WHERE item_id = 'file' AND block_id LIKE '%.artifact1'").run(); // the rule: inherit from the source attachment's actor
  judge(f, 'file', 'flag inherited from the source attachment', SECRET);
}

{
  console.log('-- relational text the organization prompt sends today (title, tag, notebook name)');
  const f = fixture();
  const services = createNotesServices({ db: f.db });
  f.note('other');
  f.db.prepare("UPDATE items SET title = ? WHERE id = 'other'").run('guest title walrus 1111');
  f.note('mine');
  const at = '2026-10-31T00:00:00.000Z';
  f.db.prepare('INSERT INTO tags(id, name, created_at) VALUES(?, ?, ?)').run('t1', 'guest-tag-walrus-2222', at);
  f.db.prepare('INSERT INTO collections(id, name, created_at, updated_at) VALUES(?, ?, ?, ?)').run('c1', 'guest notebook walrus 3333', at, at);
  edit(f, 'mine', 'owner', (d) => { const p = new Y.XmlElement('paragraph'); d.getXmlFragment('content').insert(0, [p]); p.setAttribute('blockId', 'o1'); p.insert(0, [new Y.XmlText('My own private line.')]); });
  materialize(f, 'mine');
  const reader = createOrganizeReader(services.ctx, services);
  const promptFor = (itemId: string, drop: boolean): string => {
    const input = reader.promptInput(itemId)!;
    // The rule a product filter needs: an actor column on every name, and these lists filtered by it.
    const filtered = drop ? { ...input, item: { ...input.item, title: itemId === 'other' ? '' : input.item.title }, tags: input.tags.filter((t) => !t.includes('walrus')), collections: input.collections.filter((c) => !c.name.includes('walrus')) } : input;
    return JSON.stringify(buildOrganizePrompt({ ...filtered, delimiter: 'a'.repeat(24) }).messages);
  };
  expect('AS BUILT: a guest tag name is sent when organizing an UNRELATED owner item', promptFor('mine', false).includes('guest-tag-walrus-2222'));
  expect('AS BUILT: a guest notebook name is sent too', promptFor('mine', false).includes('walrus 3333'));
  expect('AS BUILT: a guest-written title is sent', promptFor('other', false).includes('walrus 1111'));
  expect('with actor-filtered lists and title, none is sent', ['mine', 'other'].some((i) => /walrus/.test(promptFor(i, true))), false);
  expect('doc_blocks filtering alone does not touch names', withPolicyExcluded(f, 'mine').includes('walrus'), false);
}

done();
