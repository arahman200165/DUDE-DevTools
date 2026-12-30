import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { canvasDocId } from '@dude-devtools/savesphere/doc-kinds';
import { captureUpdates, contentFragment, createNoteDoc, currentStrokeHash, readRecord, writeRecord } from '@dude-devtools/savesphere-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import type { PlacedStroke } from '@dude-devtools/savesphere-ink';
import { addParagraph, addTextWikilink, addWikilink, docFixture, replica } from '../docs/doc-test-helpers.js';
import type { DocFixture } from '../docs/doc-test-helpers.js';
import { createGuestDocumentReader } from './guest-document.js';
import type { GuestDocument } from './guest-document.js';

const fixtures: DocFixture[] = [];
function make() {
  const f = docFixture();
  fixtures.push(f);
  const titled = (id: string, title: string, type = 'note'): string => {
    f.note(id, type);
    f.db.prepare('UPDATE items SET title = ? WHERE id = ?').run(title, id);
    return id;
  };
  return { f, titled, reader: createGuestDocumentReader({ db: f.db, docs: f.store }) };
}
afterEach(() => { for (const f of fixtures.splice(0)) f.close(); });

/** Everything a holder of the state could read back: the rebuilt document and the raw bytes. */
function seen(read: GuestDocument): string {
  if (read.status !== 'ok') throw new Error(`expected a document, got ${read.status}`);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, read.state);
  for (const name of doc.share.keys()) if (name !== 'content') doc.getMap(name);
  const rebuilt = JSON.stringify([...doc.share.keys()].map((name) => (name === 'content' ? doc.getXmlFragment(name).toString() : doc.getMap(name).toJSON())));
  return rebuilt + Buffer.from(read.state).toString('utf8');
}

const stroke = (id: string): PlacedStroke => ({ id, tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: 1, points: Array.from({ length: 6 }, (_, i) => ({ x: i * 5, y: i * 3, t: i * 8, pressure: 0.5, tilt: 0.7, orientation: 3.9 })) });

describe('guest document reader (PD-273, PD-274)', () => {
  it('pins typed links, keeps unresolved ones, and hands out neither linked titles nor deleted text', () => {
    const { f, titled, reader } = make();
    const id = titled('a', 'Shared');
    titled('t', 'Zebra Secret');
    titled('u', 'Walrus Secret');
    const writer = replica();
    for (const update of writer.edit((frag) => {
      const p = addParagraph(frag, 'b1', 'see ');
      addTextWikilink(p, 'zebra secret');
      addWikilink(p, 'u', 'my alias');
      (p.get(p.length - 1) as Y.XmlElement).setAttribute('targetText', 'Walrus Secret');
      addTextWikilink(p, 'Nothing yet');
      addParagraph(frag, 'b2', 'ocelot deleted words');
    })) f.store.applyUpdate(id, update, 'd1');
    for (const update of writer.edit((frag) => frag.delete(1, 1))) f.store.applyUpdate(id, update, 'd1');

    const read = reader.read(id);
    const all = seen(read).toLowerCase();
    expect(all).not.toContain('zebra');
    expect(all).not.toContain('walrus');
    expect(all).not.toContain('ocelot');
    expect(all).toContain('my alias');
    expect(all).toContain('nothing yet');
    expect(read).toMatchObject({ status: 'ok', kind: 'note-body', prepared: { pinned: 2, scrubbed: 0, cards: 0 } });
    // The owner's stored document has the same pinned links, so a second read prepares nothing.
    expect(reader.read(id)).toMatchObject({ status: 'ok', prepared: { pinned: 0 } });
    const stored = createNoteDoc();
    Y.applyUpdate(stored, f.store.getState(id).state);
    expect(contentFragment(stored).toString()).toContain('targetItemId="t"');
  });

  it('drops the recognition of erased handwriting', () => {
    const { f, titled, reader } = make();
    const id = titled('a', 'Shared');
    const writer = replica();
    const send = (updates: Uint8Array[]): void => { for (const update of updates) f.store.applyUpdate(id, update, 'd1'); };
    send(writer.edit((frag) => {
      const ink = new Y.XmlElement('inkBlock');
      frag.insert(0, [ink]);
      ink.setAttribute('blockId', 'ink1');
    }));
    send(captureUpdates(writer.doc, () => {
      const store = new InkStore(writer.doc, { container: 'ink:ink1' });
      store.add(stroke('s1'));
      store.add(stroke('s2'));
    }));
    send(captureUpdates(writer.doc, () => {
      writeRecord(writer.doc, 'ink1', { lines: [{ text: 'quokka password', strokeIds: ['s1'] }], engine: 'test', engineVersion: '1', language: 'en', strokeHash: currentStrokeHash(writer.doc, 'ink1'), recognizedAt: 1, source: 'device' });
    }));
    expect(seen(reader.read(id))).toContain('quokka');

    send(captureUpdates(writer.doc, () => { writer.doc.getMap('ink:ink1').delete('s1'); }));
    const read = reader.read(id);
    expect(seen(read)).not.toContain('quokka');
    expect(read).toMatchObject({ status: 'ok', prepared: { scrubbed: 1 } });
    const stored = createNoteDoc();
    Y.applyUpdate(stored, f.store.getState(id).state);
    expect(readRecord(stored, 'ink1')).toBeUndefined();
  });

  it('refuses a document that waits for an update which has not arrived', () => {
    const { f, titled, reader } = make();
    const id = titled('a', 'Shared');
    const writer = replica();
    const [first] = writer.edit((frag) => addParagraph(frag, 'b1', 'one'));
    const [second] = writer.edit((frag) => { addParagraph(frag, 'b2', 'ocelot'); });
    const [third] = writer.edit((frag) => frag.delete(1, 1));
    void second;
    f.store.applyUpdate(id, first!, 'd1');
    f.store.applyUpdate(id, third!, 'd1');
    expect(reader.read(id)).toEqual({ status: 'pending' });
  });

  it('strips a canvas card to the ID it points at and drops recognition that names a missing stroke', () => {
    const { f, titled, reader } = make();
    const id = titled('c', 'Board', 'canvas');
    const ref = { itemId: id, docId: canvasDocId(id) };
    const doc = new Y.Doc();
    const updates = captureUpdates(doc, () => doc.transact(() => {
      const elements = doc.getMap<Y.Map<unknown>>('elements');
      for (const [key, entry] of [
        ['card1', { k: 'card', d: { item: 'item-7', title: 'Narwhal Secret', preview: 'narwhal body' } }],
        ['card2', { k: 'card', d: { item: 'item-8' } }],
        ['ink1', { k: 'ink', d: new Uint8Array([1]) }],
      ] as const) elements.set(key, new Y.Map(Object.entries(entry)));
      const record = (text: string, strokeIds: string[]) => ({ engine: 'e', version: '1', language: 'en', source: 'device', at: 1, lines: [{ text, strokeIds }] });
      doc.getMap('inktext:canvas').set('live', record('kept words', ['ink1']));
      doc.getMap('inktext:canvas').set('gone', record('quokka erased', ['ink2']));
    }));
    for (const update of updates) f.store.applyUpdate(ref, update, 'd1');
    const read = reader.read(id);
    const all = seen(read).toLowerCase();
    expect(all).not.toContain('narwhal');
    expect(all).not.toContain('quokka');
    expect(all).toContain('kept words');
    expect(all).toContain('item-7');
    expect(read).toMatchObject({ status: 'ok', kind: 'canvas', prepared: { pinned: 0, scrubbed: 1, cards: 1 } });
  });

  it('knows only the documents an item has', () => {
    const { titled, reader } = make();
    titled('a', 'Note');
    titled('f', 'File', 'file');
    for (const [itemId, docId] of [['f', undefined], ['missing', undefined], ['a', canvasDocId('a')], ['a', 'pdf:a:nothing'], ['a', 'junk']] as const) {
      expect(reader.read(itemId, docId), `${itemId} ${docId}`).toEqual({ status: 'missing' });
    }
  });
});
