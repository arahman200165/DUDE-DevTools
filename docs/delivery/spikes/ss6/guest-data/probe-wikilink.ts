import './dom.js';
import * as Y from 'yjs';
import { Editor } from '@tiptap/core';
import { contentFragment, extractFromDoc } from '@dude-devtools/savesphere-doc';
import { noteToMarkdown } from '@dude-devtools/savesphere-doc/markdown';
import { applyMarkdownEdit } from '@dude-devtools/savesphere-doc/markdown-apply';
import { createSaveSphereExtensions } from '../../../../../packages/savesphere-editor/src/extensions.js';
import { Wikilink } from '../../../../../packages/savesphere-editor/src/wikilink.js';
import { check, docFixture, done, guestOpen, note, ownerClient } from './lib.js';

const TARGET = '0190aaaa-0000-7000-8000-000000000001';
const TITLE = 'SECRET-TITLE Layoff plan 2027';
const ALIAS = 'the thing';

const f = docFixture();
f.note('shared');
const client = ownerClient(f, 'shared');
client.on('update', (u: Uint8Array) => { f.store.applyUpdate('shared', u, null); });
const editor = new Editor({ element: document.createElement('div'), extensions: createSaveSphereExtensions({ document: client }) });

console.log('-- as built: the `[[` picker passes targetItemId, targetText AND label = the title (wikilink-suggest.ts choose)');
editor.commands.insertContent('See ');
editor.commands.insertWikilink({ targetItemId: TARGET, targetText: TITLE, label: TITLE });
let state = guestOpen(f, 'shared');
check('unshared title in the guest state (picker link)', Buffer.from(state).includes(TITLE), true);
const link = (): Y.XmlElement => (contentFragment(client).get(0) as Y.XmlElement).toArray().find((c) => c instanceof Y.XmlElement && c.nodeName === 'wikilink') as Y.XmlElement;
note(`node attributes: ${JSON.stringify(link().getAttributes())}`);
client.transact(() => link().removeAttribute('label'));
check('title still there after removing only `label` (targetText is a second copy)', Buffer.from(guestOpen(f, 'shared')).includes(TITLE), true);
client.transact(() => link().removeAttribute('targetText'));
check('title gone once label AND targetText are removed (Hub doc has gc on)', Buffer.from(guestOpen(f, 'shared')).includes(TITLE), false);
check('target item ID (UUIDv7, carries its creation time) in the guest state', Buffer.from(guestOpen(f, 'shared')).includes(TARGET), true);

console.log('-- proposed: target ID plus typed alias only; `label` means "alias the owner typed"');
editor.commands.clearContent();
editor.commands.insertContent('See ');
editor.commands.insertWikilink({ targetItemId: TARGET });
editor.commands.insertContent(' and ');
editor.commands.insertWikilink({ targetItemId: TARGET, label: ALIAS });
state = guestOpen(f, 'shared');
check('title in the guest state (ID-only links)', Buffer.from(state).includes(TITLE), false);
check('typed alias in the guest state (visible text by design)', Buffer.from(state).includes(ALIAS), true);
note(`insertWikilink already accepts this with no schema change; as built the DOM then shows: ${JSON.stringify(editor.view.dom.textContent)}`);

// Prototype of render-time resolution: a node view over the same node. `resolve` is the host's (owner: any title; guest: granted titles only, else "Private item").
const resolved = (titles: Record<string, string>) => Wikilink.extend({
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('a');
      const id = node.attrs['targetItemId'] as string | null;
      dom.setAttribute('data-wikilink', '');
      dom.setAttribute('data-target-item-id', id ?? '');
      dom.textContent = (node.attrs['label'] as string) || (id === null ? (node.attrs['targetText'] as string) : (titles[id] ?? 'Private item'));
      return { dom };
    };
  },
});
const render = (titles: Record<string, string>): string => {
  const view = new Editor({ element: document.createElement('div'), editable: false, extensions: createSaveSphereExtensions({ document: client }).map((e) => (e.name === 'wikilink' ? resolved(titles) : e)) });
  const text = view.view.dom.textContent ?? '';
  view.destroy();
  return text;
};
note(`prototype, owner render: ${JSON.stringify(render({ [TARGET]: TITLE }))}`);
note(`prototype, guest render: ${JSON.stringify(render({}))}`);
check('prototype guest render shows the title', render({}).includes(TITLE), false);

console.log('-- readers under the proposed shape');
const passages = extractFromDoc(client).passages.map((p) => p.text).join(' | ');
note(`extractFromDoc passages (FTS, embeddings, Copilot, history compare): ${JSON.stringify(passages)}`);
check('search passages still contain the linked title', passages.includes(TITLE), false);
const links = extractFromDoc(client).links;
check('extractLinks still yields the target ID (backlinks and graph keep working)', links.length === 2 && links.every((l) => l.targetItemId === TARGET), true);
const withTitle = noteToMarkdown(client, { titleOf: () => TITLE });
const without = noteToMarkdown(client);
note(`markdown with titleOf (Hub export): ${JSON.stringify(withTitle.trim())}`);
note(`markdown without titleOf (mirror payload builder, mirror incoming): ${JSON.stringify(without.trim())}`);
check('markdown without titleOf loses the title ("Untitled")', without.includes('Untitled'), true);

const ids = (d: Y.Doc): number => extractFromDoc(d).links.length;
const clone = (from: Y.Doc): Y.Doc => { const d = new Y.Doc(); Y.applyUpdate(d, Y.encodeStateAsUpdate(from)); return d; };
// A mirror file edit: a NEW paragraph is appended to the file; the line with the links is untouched. `trustBlockIds` as for the Hub's own mirror files.
const mirrorEdit = (from: Y.Doc, options: { titleOf?: () => string }): Y.Doc => {
  const d = clone(from);
  const base = noteToMarkdown(d, options);
  applyMarkdownEdit(d, base, `${base}\nA new line.\n`, { trustBlockIds: true });
  return d;
};
let edited = mirrorEdit(client, { titleOf: () => TITLE });
note(`proposed shape, another line edited in the mirror file: ID links left ${ids(edited)} of 2`);
check('proposed shape: editing ANOTHER line keeps both ID links', ids(edited) === 2, false);
const asBuilt = new Y.Doc();
Y.applyUpdate(asBuilt, Y.encodeStateAsUpdate(client));
const asBuiltLink = (contentFragment(asBuilt).get(0) as Y.XmlElement).toArray().find((c) => c instanceof Y.XmlElement) as Y.XmlElement;
asBuiltLink.setAttribute('targetText', TITLE);
asBuiltLink.setAttribute('label', TITLE);
const before = ids(asBuilt);
edited = mirrorEdit(asBuilt, {});
note(`as-built shape, same edit: ID links left ${ids(edited)} of ${before}`);
check('AS BUILT: a mirror edit of another line already drops ID links', ids(edited) < before, true);

console.log('-- typed links `[[Title]]` (input rule, Markdown import, folder importer): text only, never given an ID in the document');
editor.commands.clearContent();
editor.commands.insertContent({ type: 'wikilink', attrs: { targetItemId: null, targetText: TITLE, label: TITLE } });
check('title in the guest state (typed link)', Buffer.from(guestOpen(f, 'shared')).includes(TITLE), true);
// Prototype of the Hub pinning a resolved typed link to its ID (at share time, or in the materializer).
f.store.hubEdit('shared', (doc) => {
  const visit = (node: Y.XmlElement | Y.XmlFragment): void => {
    node.toArray().forEach((c) => {
      if (!(c instanceof Y.XmlElement)) return;
      if (c.nodeName !== 'wikilink') return visit(c);
      if (c.getAttribute('targetItemId')) return;
      if (c.getAttribute('label') === c.getAttribute('targetText')) c.removeAttribute('label');
      c.setAttribute('targetItemId', TARGET);
      c.removeAttribute('targetText');
    });
  };
  visit(contentFragment(doc));
});
check('title in the guest state after the Hub pins the typed link to its ID', Buffer.from(guestOpen(f, 'shared')).includes(TITLE), false);

editor.destroy();
f.close();
done();
