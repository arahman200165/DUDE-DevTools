/** Derived data stored INSIDE documents: handwriting-recognition records. Do they outlive the ink they were read from? */
import * as Y from 'yjs';
import { canvasDocId } from '@dude-devtools/savesphere';
import { BLOCK_ID_ATTR, contentFragment, inkMapName, recognitionMapName } from '@dude-devtools/savesphere-doc';
import { currentStrokeHash, readRecord, writeRecord } from '@dude-devtools/savesphere-doc/ink-recognition';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { CANVAS_RECOGNITION_MAP, canvasPassages, readRecognition, writeRecognition } from '@dude-devtools/savesphere-canvas';
import { InkStore } from '@dude-devtools/savesphere-ink';
import { check, docFixture, done, guestOpen, has, note, ownerClient, type DocRef } from './lib.js';

const f = docFixture();
const connect = (ref: DocRef): Y.Doc => {
  const client = ownerClient(f, ref);
  client.on('update', (u: Uint8Array) => { f.store.applyUpdate(ref, u, null); });
  return client;
};
const seen = (ref: DocRef, secret: string): boolean => has(guestOpen(f, ref), secret);
const stroke = (id: string, x: number) => ({ id, tool: 'pen', brush: 'marker', size: 2, startTime: 0, color: 'auto', points: [0, 1, 2, 3].map((i) => ({ x: x + i * 5, y: 10 + i, pressure: 0.5, t: i * 10, tilt: 0, orientation: 0 })) }) as never;
const record = (doc: Y.Doc, block: string, text: string, ids: string[]) =>
  writeRecord(doc, block, { lines: [{ text, strokeIds: ids }], engine: 'e', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(doc, block), recognizedAt: 1, source: 'device' });

console.log('-- note ink block');
f.note('n');
const client = connect('n');
client.transact(() => {
  const block = new Y.XmlElement('inkBlock');
  contentFragment(client).insert(0, [block]);
  block.setAttribute(BLOCK_ID_ATTR, 'inkblockaaaaaaaa');
});
const ink = new InkStore(client, { container: client.getMap(inkMapName('inkblockaaaaaaaa')) });
ink.add(stroke('s1', 0));
ink.add(stroke('s2', 100));
note(`record write: ${record(client, 'inkblockaaaaaaaa', 'SECRET-HANDWRITING visible', ['s1', 's2'])}`);
ink.erase(['s1']);
check('text of erased handwriting (record not yet re-read)', seen('n', 'SECRET-HANDWRITING'), true);
f.scheduler.advance(10 * 60_000);
check('... after the Hub materializer has run', seen('n', 'SECRET-HANDWRITING'), true);
ink.erase(['s2']);
f.scheduler.advance(10 * 60_000);
check('... after ALL strokes are erased (block still there)', seen('n', 'SECRET-HANDWRITING'), true);
client.transact(() => contentFragment(client).delete(0, 1));
check('... after the block is deleted, before the materializer', seen('n', 'SECRET-HANDWRITING'), true);
f.scheduler.advance(10 * 60_000);
check('... after the block is deleted and the materializer has run', seen('n', 'SECRET-HANDWRITING'), false);

console.log('-- canvas');
f.note('cv', 'canvas');
const ref = { itemId: 'cv', docId: canvasDocId('cv') };
const doc = connect(ref);
const canvas = new CanvasStore(doc);
const [inkId] = canvas.addInk(stroke('c1', 0)) as unknown as string[];
writeRecognition(doc, 'key1', { engine: 'e', version: '1', language: 'en', source: 'device', at: 1, lines: [{ text: 'SECRET-CANVASWRITING', strokeIds: [inkId!] }] });
note(`record stored: ${readRecognition(doc, 'key1') !== undefined}`);
canvas.remove([inkId!]);
f.scheduler.advance(10 * 60_000);
check('canvas: text of erased handwriting stays in the record (never collected)', seen(ref, 'SECRET-CANVASWRITING'), true);
check('canvas: search passages drop it (so the owner never sees it again)', canvasPassages(doc).some((p) => p.text.includes('SECRET')), false);

console.log('-- PDF page ink (same record maps, `inktext:pg<n>`)');
const pdf = new Y.Doc();
const pageInk = new InkStore(pdf, { container: pdf.getMap('ink:pg0') });
pageInk.add(stroke('p1', 0));
const map = pdf.getMap(recognitionMapName('pg0'));
for (const [k, v] of Object.entries({ lines: [{ text: 'SECRET-PAGEWRITING', strokeIds: ['p1'] }], engine: 'e', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(pdf, 'pg0'), recognizedAt: 1, source: 'device' })) map.set(k, v);
pageInk.erase(['p1']);
check('PDF page: record outlives the erased stroke', has(Y.encodeStateAsUpdate(pdf), 'SECRET-PAGEWRITING'), true);

console.log('-- proposed: a Hub scrub of stale records before a guest is served (and after each apply while a share is live)');
const scrub = (d: Y.Doc): void => {
  for (const name of [...d.share.keys()]) {
    if (name === CANVAS_RECOGNITION_MAP) {
      const records = d.getMap<{ lines?: Array<{ strokeIds: string[] }> }>(name);
      const elements = d.getMap('elements');
      for (const [key, value] of [...records.entries()]) {
        const lines = value.lines ?? [];
        if (lines.some((l) => l.strokeIds.length === 0 || l.strokeIds.some((id) => !elements.has(id)))) records.delete(key);
      }
    } else if (name.startsWith('inktext:')) {
      const block = name.slice('inktext:'.length);
      const current = readRecord(d, block);
      if (current !== undefined && current.strokeHash !== currentStrokeHash(d, block)) d.getMap(name).clear();
    }
  }
};
f.store.hubEdit(ref, scrub);
check('canvas after the scrub', seen(ref, 'SECRET-CANVASWRITING'), false);
scrub(pdf);
check('PDF page after the scrub', has(Y.encodeStateAsUpdate(pdf), 'SECRET-PAGEWRITING'), false);
f.note('n2');
const second = connect('n2');
second.transact(() => { const block = new Y.XmlElement('inkBlock'); contentFragment(second).insert(0, [block]); block.setAttribute(BLOCK_ID_ATTR, 'inkblockbbbbbbbb'); });
const ink2 = new InkStore(second, { container: second.getMap(inkMapName('inkblockbbbbbbbb')) });
ink2.add(stroke('t1', 0));
ink2.add(stroke('t2', 100));
record(second, 'inkblockbbbbbbbb', 'SECRET-SCRUBBED', ['t1', 't2']);
ink2.erase(['t1']);
f.store.hubEdit('n2', scrub);
check('note ink block after the scrub', seen('n2', 'SECRET-SCRUBBED'), false);
f.close();
done();
