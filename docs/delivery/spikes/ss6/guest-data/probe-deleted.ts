import './dom.js';
import * as Y from 'yjs';
import { Editor } from '@tiptap/core';
import { canvasDocId } from '@dude-devtools/savesphere';
import { contentFragment, restoreAsForwardEdit } from '@dude-devtools/savesphere-doc';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { InkStore } from '@dude-devtools/savesphere-ink';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { createSaveSphereExtensions } from '../../../../../packages/savesphere-editor/src/extensions.js';
import { check, docFixture, done, guestOpen, has, note, ownerClient, type DocRef } from './lib.js';

const f = docFixture();
const connect = (ref: DocRef): Y.Doc => {
  const client = ownerClient(f, ref);
  client.on('update', (u: Uint8Array) => { f.store.applyUpdate(ref, u, null); });
  return client;
};
const seen = (ref: DocRef, secret: string): boolean => has(guestOpen(f, ref), secret);

console.log('-- note, real Tiptap editor, every transaction pushed to the real Hub doc store');
f.note('n');
const client = connect('n');
const editor = new Editor({ element: document.createElement('div'), extensions: createSaveSphereExtensions({ document: client }) });
const find = (text: string): { from: number; to: number } => {
  let found: { from: number; to: number } | undefined;
  editor.state.doc.descendants((node, pos) => {
    const at = node.isText ? (node.text as string).indexOf(text) : -1;
    if (at >= 0 && !found) found = { from: pos + at, to: pos + at + text.length };
  });
  if (!found) throw new Error(`not in the editor: ${text}`);
  return found;
};
const remove = (text: string): void => { editor.commands.deleteRange(find(text)); };

editor.commands.setContent('<p>keep SECRET-RUN keep</p><p>SECRET-PARAGRAPH</p><p>tail</p>');
remove('SECRET-RUN');
const paragraph = find('SECRET-PARAGRAPH');
editor.commands.deleteRange({ from: paragraph.from - 1, to: paragraph.to + 1 });
check('deleted text run', seen('n', 'SECRET-RUN'), false);
check('deleted paragraph', seen('n', 'SECRET-PARAGRAPH'), false);

editor.commands.setContent('<p>before <a href="https://x.example/SECRET-HREF">SECRET-ANCHOR</a> after</p>');
remove('SECRET-ANCHOR');
check('text of a deleted link', seen('n', 'SECRET-ANCHOR'), false);
check('URL of a fully deleted link (leftover format item)', seen('n', 'SECRET-HREF'), false);
editor.commands.setContent('<p><a href="https://x.example/SECRET-UNSET">plain words</a></p>');
editor.chain().setTextSelection(find('plain words')).unsetLink().run();
check('URL of a removed link mark', seen('n', 'SECRET-UNSET'), false);
editor.commands.setContent('<p><a href="https://x.example/SECRET-EXTEND">one two three</a> z</p>');
remove('two ');
remove('one three');
check('URL of a link deleted in two steps', seen('n', 'SECRET-EXTEND'), false);

editor.commands.setContent('<p>x </p>');
editor.commands.insertWikilink({ targetItemId: '0190aaaa-0000-7000-8000-000000000002', targetText: 'SECRET-WIKI', label: 'SECRET-WIKI' });
editor.commands.setContent('<p>gone</p>');
check('deleted wikilink (title)', seen('n', 'SECRET-WIKI'), false);

editor.commands.setContent('<p>a</p>');
editor.commands.insertImage({ sha256: 'a'.repeat(64), alt: 'SECRET-ALT' });
let imagePos = -1;
editor.state.doc.descendants((n, pos) => { if (n.type.name === 'image') imagePos = pos; });
editor.view.dispatch(editor.state.tr.setNodeAttribute(imagePos, 'alt', 'new alt'));
check('overwritten attribute (image alt)', seen('n', 'SECRET-ALT'), false);
check('sha256 of an image that is in the note (needed to render it)', seen('n', 'a'.repeat(64)), true);
editor.commands.setContent('<p>no image</p>');
check('sha256 of a removed image', seen('n', 'a'.repeat(64)), false);

editor.commands.setContent('<p>keep</p>');
editor.commands.insertContent('x'.repeat(4321));
remove('x'.repeat(4321));
const lengths: number[] = [];
for (const struct of Y.decodeUpdate(guestOpen(f, 'n')).structs) if ('content' in struct && (struct.content as { constructor: { name: string } }).constructor.name.includes('Deleted')) lengths.push(struct.length);
for (const struct of Y.decodeUpdate(guestOpen(f, 'n')).structs) if (struct.constructor.name === 'GC') lengths.push(struct.length);
note(`lengths of deleted runs are visible to a guest (not their text): 4321 listed = ${lengths.some((l) => l >= 4321)}`);

// Version snapshots are full states: they hold what was deleted later.
editor.commands.setContent('<p>SECRET-BEFORE-SHARING</p>');
const snapshot = f.store.createSnapshot('n', 'named');
editor.commands.setContent('<p>clean</p>');
const stored = (f.db.prepare('SELECT state FROM doc_snapshots WHERE id = ?').get(snapshot) as { state: Uint8Array }).state;
check('deleted text in the live guest state', seen('n', 'SECRET-BEFORE-SHARING'), false);
check('deleted text in an older version snapshot (the version history capability)', has(stored, 'SECRET-BEFORE-SHARING'), true);
const fork = new Y.Doc();
Y.applyUpdate(fork, guestOpen(f, 'n'));
restoreAsForwardEdit(fork, stored);
check('a restore of that version puts the text back into the document', has(Y.encodeStateAsUpdate(fork), 'SECRET-BEFORE-SHARING'), true);
editor.destroy();

console.log('-- canvas, real CanvasStore');
f.note('cv', 'canvas');
const canvasRef = { itemId: 'cv', docId: canvasDocId('cv') };
const canvas = new CanvasStore(connect(canvasRef));
canvas.add({ id: 'frame1', kind: 'frame', w: 10, h: 10, style: { title: 'SECRET-FRAME' } });
canvas.add({ id: 'text1', kind: 'text', w: 10, h: 10, text: 'SECRET-CANVASTEXT stays' });
canvas.add({ id: 'text2', kind: 'text', w: 10, h: 10, text: 'SECRET-ELEMENT' });
canvas.add({ id: 'card1', kind: 'card', w: 10, h: 10, data: { item: 'SECRET-CARD-ITEM-ID' } });
canvas.addInk({ id: 'ink1', tool: 'pen', brush: 'marker', size: 2, startTime: 0, points: [1, 2, 3, 4, 5].map((i) => ({ x: i * 7.5, y: i * 3.25, pressure: 0.5, t: i * 10, tilt: 0, orientation: 0 })), color: 'auto' } as never);
const inkBlob = Buffer.from(canvas.get('ink1')!.data as Uint8Array);
check('card: item ID only (cardData stores no title)', seen(canvasRef, 'SECRET-CARD-ITEM-ID'), true);
canvas.setText('text1', 'stays');
canvas.remove(['text2', 'card1', 'ink1', 'frame1']);
for (const [label, secret] of [['text removed inside a text element', 'SECRET-CANVASTEXT'], ['deleted text element', 'SECRET-ELEMENT'], ['deleted frame title', 'SECRET-FRAME'], ['deleted card item ID', 'SECRET-CARD-ITEM-ID']] as const) check(label, seen(canvasRef, secret), false);
check('deleted canvas ink stroke bytes', Buffer.from(guestOpen(f, canvasRef)).includes(inkBlob), false);
canvas.add({ id: 'card2', kind: 'card', w: 10, h: 10, data: { item: 'i', title: 'SECRET-LEGACY-CARD' } });
check('a card written WITH a title is stored and served (nothing strips it)', seen(canvasRef, 'SECRET-LEGACY-CARD'), true);

console.log('-- ink block strokes (InkStore) and PDF annotation layer (same gc-on Y.Doc the Hub keeps)');
const hubDoc = new Y.Doc();
const local = new Y.Doc();
local.on('update', (u: Uint8Array) => Y.applyUpdate(hubDoc, u));
const ink = new InkStore(local, { container: local.getMap('ink:block1') });
ink.add({ id: 's1', tool: 'pen', brush: 'marker', size: 2, startTime: 0, color: 'auto', points: [1, 2, 3, 4].map((i) => ({ x: i * 11, y: i * 13, pressure: 0.5, t: i, tilt: 0, orientation: 0 })) } as never);
const stroke = Buffer.from((local.getMap('ink:block1').get('s1') as Y.Map<unknown>).get('d') as Uint8Array);
ink.erase(['s1']);
check('erased ink stroke bytes', Buffer.from(Y.encodeStateAsUpdate(hubDoc)).includes(stroke), false);
const layer = new AnnotationLayer(local, { newId: ((n) => () => `a${++n}`)(0) });
const quads = [[0, 0, 10, 0, 0, 10, 10, 10]];
const markup = layer.addMarkup({ kind: 'highlight', anchor: { pageIndex: 0, quads, quote: { exact: 'SECRET-QUOTE', prefix: '', suffix: '' } } });
const comment = layer.addComment({ pageIndex: 0, target: { point: [1, 1] }, text: 'SECRET-COMMENT' });
const box = layer.addTextBox({ pageIndex: 0, rect: { x: 0, y: 0, width: 50, height: 20 }, text: 'SECRET-BOXOLD' });
layer.setText(0, box, 'new');
layer.delete(0, markup);
layer.delete(0, comment);
const pdfState = Y.encodeStateAsUpdate(hubDoc);
for (const [label, secret] of [['deleted highlight quote', 'SECRET-QUOTE'], ['deleted PDF comment', 'SECRET-COMMENT'], ['replaced text-box text', 'SECRET-BOXOLD']] as const) check(label, has(pdfState, secret), false);
note(`contentFragment unaffected: ${contentFragment(hubDoc).length === 0}`);
f.close();
done();
