import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CanvasStore, inkElements } from '@dude-devtools/savesphere-canvas';
import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import { captureUpdates, createNoteDoc } from '@dude-devtools/savesphere-doc';
import { markdownToDoc } from '@dude-devtools/savesphere-doc/markdown-to-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { docFixture } from '../docs/doc-test-helpers.js';
import type { DocFixture } from '../docs/doc-test-helpers.js';
import { addParagraph } from '../docs/doc-test-helpers.js';
import { recordGuestWrite } from './guest-records.js';
import { validateGuestWrite } from './guest-write.js';
import type { GuestWriteVerdict } from './guest-write.js';

const id = (n: number): string => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const SHARED = id(1);
const HIDDEN = id(2);
const CARD_TARGET = id(3);
const SHA = 'a'.repeat(64);
const HIDDEN_SHA = 'b'.repeat(64);
const GUEST = 'guest-1';

describe('guest write validation', () => {
  let f: DocFixture;
  beforeAll(() => {
    f = docFixture();
    for (const item of [SHARED, HIDDEN, CARD_TARGET]) f.note(item);
    const at = new Date().toISOString();
    for (const [sha, item, attachment] of [[SHA, SHARED, id(11)], [HIDDEN_SHA, HIDDEN, id(12)]] as const) {
      f.db.prepare('INSERT INTO blobs(sha256, size, created_at) VALUES(?, 1, ?)').run(sha, at);
      f.db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES(?, ?, ?, 'a.png', 'image/png', 1, 'attachment', ?)").run(attachment, item, sha, at);
    }
  });
  afterAll(() => f.close());

  /** The verdict for what `edit` does to a guest's copy of `base`. */
  function judge(kind: DocKind, base: Y.Doc, edit: (doc: Y.Doc) => void, options: { writable?: boolean; guestId?: string; docId?: string } = {}): GuestWriteVerdict {
    const state = Y.encodeStateAsUpdate(base);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, state);
    const before = Y.encodeStateVector(copy);
    copy.transact(() => edit(copy));
    return validateGuestWrite({
      state, update: Y.encodeStateAsUpdate(copy, before), kind, docId: options.docId ?? 'doc', itemId: SHARED, guestId: options.guestId ?? GUEST, db: f.db,
      writable: options.writable ?? true, canRead: (item) => item === SHARED || item === CARD_TARGET,
    });
  }
  const note = (): Y.Doc => {
    const doc = createNoteDoc();
    addParagraph(doc.getXmlFragment('content'), 'p1', 'owner text');
    return doc;
  };
  const first = (doc: Y.Doc): Y.XmlElement => doc.getXmlFragment('content').get(0) as Y.XmlElement;
  const element = (name: string, attrs: Record<string, unknown>) => (doc: Y.Doc): void => {
    const node = new Y.XmlElement(name);
    first(doc).insert(0, [node]);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value as string);
  };
  const reasonOf = (verdict: GuestWriteVerdict): string => (verdict.status === 'refused' ? verdict.reason : verdict.status);

  it('takes everything Markdown can make in a note, block by block', () => {
    const rich = markdownToDoc([
      '# Heading', '', 'Some **bold**, *italic*, ~~gone~~, `code` and [a link](https://example.com).', '', '- one', '- two', '', '3. three', '', '- [x] done', '', '> quoted', '', '```ts', 'const x = 1;', '```', '',
      '| a | b |', '|---|---|', '| 1 | 2 |', '', '---', '', '$$', 'x^2', '$$', '', 'line\\', 'break [[Some Title|alias]]',
    ].join('\n')).doc;
    const base = createNoteDoc();
    const state = Y.encodeStateAsUpdate(base);
    const verdict = validateGuestWrite({ state, update: Y.encodeStateAsUpdate(rich), kind: 'note-body', docId: 'doc', itemId: SHARED, guestId: GUEST, db: f.db, writable: true, canRead: () => true });
    expect(verdict).toMatchObject({ status: 'ok', write: { guestId: GUEST, typedTitles: ['Some Title'] } });
  });

  it('takes an ink block with strokes, and an image the guest can read', () => {
    expect(reasonOf(judge('note-body', note(), (doc) => {
      const block = new Y.XmlElement('inkBlock');
      doc.getXmlFragment('content').insert(1, [block]);
      block.setAttribute('blockId', 'ink1');
      new InkStore(doc, { container: 'ink:ink1' }).add({ id: 's1', tool: 'pen', brush: 'pressure-pen', size: 2, color: 'auto', startTime: 1, points: [{ x: 1, y: 1, t: 1, pressure: 0.5, tilt: 0, orientation: 0 }] });
    }))).toBe('ok');
    expect(reasonOf(judge('note-body', note(), (doc) => { const image = new Y.XmlElement('image'); doc.getXmlFragment('content').insert(1, [image]); image.setAttribute('sha256', SHA); }))).toBe('ok');
  });

  it('lets a view-only guest send only what changes nothing', () => {
    expect(judge('note-body', note(), () => undefined, { writable: false })).toEqual({ status: 'noop' });
    expect(reasonOf(judge('note-body', note(), (doc) => { first(doc).delete(0, 1); }, { writable: false }))).toBe('read-only');
  });

  it('holds a guest to their own or new client IDs', () => {
    const base = note();
    expect(reasonOf(judge('note-body', base, (doc) => { doc.clientID = base.clientID; addParagraph(doc.getXmlFragment('content'), 'p2', 'x'); }))).toBe('client-id');
    recordGuestWrite(f.db, SHARED, 'doc-clients', { guestId: GUEST, clients: [base.clientID, 77], typedTitles: [] }, new Date().toISOString());
    const as = (guestId: string, client: number) => reasonOf(judge('note-body', base, (doc) => { doc.clientID = client; addParagraph(doc.getXmlFragment('content'), 'p2', 'x'); }, { guestId, docId: 'doc-clients' }));
    expect(as(GUEST, base.clientID)).toBe('ok');
    expect(as('guest-2', base.clientID)).toBe('client-id');
    // An ID another guest holds, though nothing of it is left in the document's state vector.
    expect(as('guest-2', 77)).toBe('client-id');
  });

  it('refuses a gap, a pending delete and bytes that are no update', () => {
    const base = note();
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(base));
    const [, second] = ['a', 'b'].map((words) => captureUpdates(copy, () => addParagraph(copy.getXmlFragment('content'), words, words))[0]!);
    const removal = captureUpdates(copy, () => copy.getXmlFragment('content').delete(1, 1))[0]!;
    const raw = (update: Uint8Array): string => reasonOf(validateGuestWrite({ state: Y.encodeStateAsUpdate(base), update, kind: 'note-body', docId: 'doc', itemId: SHARED, guestId: GUEST, db: f.db, writable: true, canRead: () => true }));
    expect(raw(second!)).toBe('clock-gap');
    expect(raw(removal)).toBe('clock-gap');
    expect(raw(new Uint8Array([9, 9, 9, 9]))).toBe('invalid-update');
  });

  it('refuses what is outside the note schema', () => {
    const cases: Array<(doc: Y.Doc) => void> = [
      (doc) => { doc.getXmlFragment('content').insert(0, [new Y.XmlElement('iframe')]); },
      (doc) => { doc.getXmlFragment('content').insert(0, [new Y.XmlText('loose')]); },
      (doc) => { first(doc).setAttribute('onclick', 'x'); },
      element('paragraph', {}),
      element('listItem', {}),
      (doc) => { (first(doc).get(0) as Y.XmlText).format(0, 5, { link: { href: 'javascript:alert(1)' } }); },
      (doc) => { (first(doc).get(0) as Y.XmlText).format(0, 5, { blink: {} }); },
      (doc) => { doc.getMap('meta').set('schemaVersion', 999); },
      (doc) => { doc.getMap('meta').set('other', 1); },
      (doc) => { doc.getMap('inktext:ink1').set('record', { lines: [] }); },
      (doc) => { doc.getMap('anything').set('x', 1); },
      (doc) => { doc.getMap('ink:ink1').set('s1', new Y.Map([['d', new Uint8Array([1, 2, 3])]])); },
    ];
    for (const [index, edit] of cases.entries()) expect(reasonOf(judge('note-body', note(), edit)), `case ${index}`).toBe('schema');
  });

  it('refuses a title beside a link ID', () => {
    expect(reasonOf(judge('note-body', note(), element('wikilink', { targetItemId: CARD_TARGET, targetText: 'x' })))).toBe('link-title');
    // The fixture's notes are titled "t".
    expect(reasonOf(judge('note-body', note(), element('wikilink', { targetItemId: CARD_TARGET, label: 'T' })))).toBe('link-title');
    expect(reasonOf(judge('note-body', note(), element('wikilink', { targetItemId: CARD_TARGET, label: 'my words' })))).toBe('ok');
  });

  it('refuses a new reference to what the guest cannot read, and keeps the ones already there', () => {
    expect(reasonOf(judge('note-body', note(), element('wikilink', { targetItemId: HIDDEN })))).toBe('reference');
    expect(reasonOf(judge('note-body', note(), element('wikilink', { targetItemId: id(999) })))).toBe('reference');
    expect(reasonOf(judge('note-body', note(), (doc) => { const image = new Y.XmlElement('image'); doc.getXmlFragment('content').insert(1, [image]); image.setAttribute('sha256', HIDDEN_SHA); }))).toBe('reference');
    expect(reasonOf(judge('note-body', note(), (doc) => { (first(doc).get(0) as Y.XmlText).format(0, 5, { link: { href: `ftp://attachment/${id(12)}` } }); }))).toBe('schema');
    const linked = note();
    const link = new Y.XmlElement('wikilink');
    first(linked).insert(0, [link]);
    link.setAttribute('targetItemId', HIDDEN);
    // A private link the owner made may be moved around.
    expect(reasonOf(judge('note-body', linked, element('wikilink', { targetItemId: HIDDEN })))).toBe('ok');
  });

  it('answers a guess at the title of an item the guest cannot read the same, right or wrong (Milestone 1077)', () => {
    f.db.prepare("UPDATE items SET title = 'Severance plan' WHERE id = ?").run(HIDDEN);
    f.db.prepare("INSERT INTO item_former_titles(item_id, title, renamed_at) VALUES(?, 'Layoff plan', ?)").run(HIDDEN, new Date().toISOString());
    const linked = note();
    const link = new Y.XmlElement('wikilink');
    first(linked).insert(0, [link]);
    link.setAttribute('targetItemId', HIDDEN);
    for (const label of ['Severance plan', 'layoff plan', 'a wrong guess']) {
      // The private link is already there, so the guest can add it again with any words.
      expect(reasonOf(judge('note-body', linked, element('wikilink', { targetItemId: HIDDEN, label }))), label).toBe('ok');
      expect(reasonOf(judge('note-body', note(), element('wikilink', { targetItemId: HIDDEN, label }))), label).toBe('reference');
    }
    // A readable item's former title is not one the guest can read either.
    f.db.prepare("INSERT INTO item_former_titles(item_id, title, renamed_at) VALUES(?, 'Old name', ?)").run(CARD_TARGET, new Date().toISOString());
    expect(reasonOf(judge('note-body', note(), element('wikilink', { targetItemId: CARD_TARGET, label: 'Old name' })))).toBe('ok');
  });

  it('answers a link address holding a hidden ID or hash as it does an unknown one (Milestone 1077)', () => {
    f.db.prepare("INSERT OR IGNORE INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), ?, ?)")
      .run(id(50), new Date().toISOString(), new Date().toISOString());
    const href = (token: string): string => reasonOf(judge('note-body', note(), (doc) => { (first(doc).get(0) as Y.XmlText).format(0, 5, { link: { href: `https://x.example/${token}` } }); }));
    for (const token of [HIDDEN, id(12), id(50), id(999), HIDDEN_SHA, 'c'.repeat(64)]) expect(href(token), token).toBe('ok');
  });

  it('holds an annotation to its ceiling when only its text grows (Milestone 1077)', () => {
    const layer = new Y.Doc();
    new AnnotationLayer(layer).addComment({ pageIndex: 0, id: 'a1', target: { point: [1, 2] }, text: 'x'.repeat(9_990) });
    const grow = (words: number): string => reasonOf(judge('pdf-annotations', layer, (doc) => {
      const body = (doc.getMap('annot:0').get('a1') as Y.Map<unknown>).get('b') as Y.Text;
      body.insert(body.length, 'y'.repeat(words));
    }));
    expect(grow(5)).toBe('ok');
    expect(grow(20)).toBe('schema');
  });

  it('answers an update that adds and removes nothing without reading the document (Milestone 1077)', () => {
    const empty = Y.encodeStateAsUpdate(new Y.Doc());
    const verdict = validateGuestWrite({ state: new Uint8Array([9, 9, 9]), update: empty, kind: 'note-body', docId: 'doc', itemId: SHARED, guestId: GUEST, db: f.db, writable: true, canRead: () => false });
    expect(verdict).toEqual({ status: 'noop' });
  });

  it('judges canvas elements: card data, images and kinds', () => {
    const canvas = new Y.Doc();
    new CanvasStore(canvas).add({ id: 'c1', kind: 'card', transform: [0, 0], w: 10, h: 10, data: { item: HIDDEN } });
    const add = (init: Parameters<CanvasStore['add']>[0]): string => reasonOf(judge('canvas', canvas, (doc) => { new CanvasStore(doc).add(init); }));
    expect(add({ id: 'n1', kind: 'shape', transform: [1, 1], w: 5, h: 5, data: { shape: 'ellipse' } })).toBe('ok');
    expect(add({ id: 'n2', kind: 'text', transform: [1, 1], w: 50, h: 20, text: 'hello' })).toBe('ok');
    expect(add({ id: 'n3', kind: 'card', transform: [1, 1], w: 5, h: 5, data: { item: CARD_TARGET } })).toBe('ok');
    expect(add({ id: 'n4', kind: 'card', transform: [1, 1], w: 5, h: 5, data: { item: CARD_TARGET, title: 'cached' } })).toBe('card-data');
    expect(add({ id: 'n5', kind: 'card', transform: [1, 1], w: 5, h: 5, data: { item: id(999) } })).toBe('reference');
    expect(add({ id: 'n6', kind: 'card', transform: [1, 1], w: 5, h: 5, data: { item: CARD_TARGET, vault: true } })).toBe('reference');
    expect(add({ id: 'n7', kind: 'image', transform: [1, 1], w: 5, h: 5, data: { sha: SHA } })).toBe('ok');
    expect(add({ id: 'n8', kind: 'image', transform: [1, 1], w: 5, h: 5, data: { sha: HIDDEN_SHA } })).toBe('reference');
    // Ink: the stroke blob is checked, and `h` is the shape hint there.
    const [ink] = inkElements({ id: 'i1', tool: 'pen', brush: 'pressure-pen', size: 2, color: 'auto', startTime: 1, points: [{ x: 1, y: 1, t: 1, pressure: 0.5, tilt: 0, orientation: 0 }] });
    expect(add({ ...ink!, hint: 'line' })).toBe('ok');
    expect(add({ id: 'i2', kind: 'ink', data: new Uint8Array([1, 2, 3]) })).not.toBe('ok');
    // Moving the owner's card keeps its private reference.
    expect(reasonOf(judge('canvas', canvas, (doc) => { (doc.getMap('elements').get('c1') as Y.Map<unknown>).set('x', [9, 9]); }))).toBe('ok');
    expect(reasonOf(judge('canvas', canvas, (doc) => { (doc.getMap('elements').get('c1') as Y.Map<unknown>).set('title', 'x'); }))).toBe('schema');
    expect(reasonOf(judge('canvas', canvas, (doc) => { (doc.getMap('elements').get('c1') as Y.Map<unknown>).set('k', 'shape'); }))).toBe('schema');
  });

  it('judges a PDF annotation layer', () => {
    const layer = new Y.Doc();
    const write = (edit: (doc: Y.Doc) => void): string => reasonOf(judge('pdf-annotations', layer, edit));
    expect(write((doc) => { new AnnotationLayer(doc).addTextBox({ pageIndex: 0, id: 'a1', rect: { x: 1, y: 1, width: 50, height: 20 }, text: 'note' }); })).toBe('ok');
    expect(write((doc) => { new AnnotationLayer(doc).addComment({ pageIndex: 1, id: 'a2', target: { point: [1, 2] }, text: 'hm' }); })).toBe('ok');
    expect(write((doc) => { doc.getMap('annot:0').set('bad', new Y.Map([['k', 'script']])); })).toBe('schema');
    expect(write((doc) => { doc.getMap('other').set('x', 1); })).toBe('schema');
  });
});
