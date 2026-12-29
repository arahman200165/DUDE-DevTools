/** The REAL Tiptap editor (jsdom) as the owner's device: what split, merge, cut/paste, undo, retype and cross-note paste do to guest text. */
import '../guest-data/dom.js';
import * as Y from 'yjs';
import { Editor } from '@tiptap/core';
import { createSaveSphereExtensions } from '../../../../../packages/savesphere-editor/src/extensions.js';
import { addParagraph, replica } from '../../../../../apps/hub/src/savesphere/docs/doc-test-helpers.js';
import { ALL, apply, done, expect, fixture, judge, materialize, snapshotDoc, type DocFixture, type Options } from './prov.js';

const SECRET = 'GUESTSECRET crimson otter 7731';
const LAYERS: Array<[string, Options]> = [['exact', { carry: false, ledger: false }], ['+carry', { carry: true, ledger: false }], ['+ledger', ALL]];

interface Owner { editor: Editor; find(text: string): number }
/** An owner editor bound to a client replica; every transaction is pushed as the owner, as the socket does. */
function ownerEditor(f: DocFixture, id: string, options: Options): Owner {
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(snapshotDoc(f, id)), 'hub');
  const editor = new Editor({ element: document.createElement('div'), extensions: createSaveSphereExtensions({ document: client }) });
  client.on('update', (u: Uint8Array, origin: unknown) => { if (origin !== 'hub') apply(f, id, u, 'owner', options); });
  const find = (text: string): number => {
    let at = -1;
    editor.state.doc.descendants((node, pos) => { if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text); });
    if (at < 0) throw new Error(`not in the editor: ${text}`);
    return at;
  };
  return { editor, find };
}

/** Owner paragraph, guest paragraph holding the secret, owner paragraph. */
function seed(options: Options, secret = SECRET): DocFixture {
  const f = fixture();
  f.note('n');
  const owner = replica(Y.encodeStateAsUpdate(snapshotDoc(f, 'n')));
  for (const u of owner.edit((c) => { addParagraph(c, 'o1', 'Owner line about the quarterly budget review.'); })) apply(f, 'n', u, 'owner', options);
  const guest = replica(Y.encodeStateAsUpdate(snapshotDoc(f, 'n')));
  for (const u of guest.edit((c) => { addParagraph(c, 'g1', `Hello from me. ${secret} Bye now.`); })) apply(f, 'n', u, 'guest', options);
  for (const u of owner.edit((c) => { addParagraph(c, 'o2', 'Closing owner paragraph.'); })) apply(f, 'n', u, 'owner', options);
  return f;
}

type Action = (o: Owner) => void;
const cases: Array<{ label: string; act: Action; leaks: [boolean, boolean, boolean] }> = [
  { label: 'Enter splits the guest paragraph before the secret', act: (o) => o.editor.commands.setTextSelection(o.find('GUEST')) && o.editor.commands.splitBlock(), leaks: [true, false, false] },
  { label: 'Backspace merges the guest paragraph into the owner one', act: (o) => o.editor.commands.setTextSelection(o.find('Hello from')) && o.editor.commands.joinBackward(), leaks: [true, false, false] },
  { label: 'paragraph changed to heading', act: (o) => o.editor.commands.setTextSelection(o.find('Hello from')) && o.editor.commands.setHeading({ level: 2 }), leaks: [true, false, false] },
  { label: 'one transaction edits both ends of the guest paragraph', act: (o) => { const tr = o.editor.state.tr; tr.insertText('>> ', o.find('Hello from')); tr.insertText(' <<', tr.mapping.map(o.find('Bye now.') + 8)); o.editor.view.dispatch(tr); }, leaks: [true, false, false] },
  { label: 'cut the secret, paste it elsewhere (two transactions)', act: (o) => { const at = o.find('GUEST'); o.editor.commands.deleteRange({ from: at, to: at + SECRET.length }); o.editor.commands.insertContentAt(o.find('Closing'), SECRET); }, leaks: [true, true, false] },
  { label: 'owner deletes the whole guest paragraph then presses undo', act: (o) => { const from = o.find('Hello from') - 1; o.editor.commands.deleteRange({ from, to: from + o.editor.state.doc.nodeAt(from)!.nodeSize }); o.editor.commands.undo(); o.find('GUEST'); }, leaks: [true, true, false] },
];

for (const c of cases) {
  console.log(`-- ${c.label}`);
  LAYERS.forEach(([name, options], i) => {
    const f = seed(options);
    c.act(ownerEditor(f, 'n', options));
    materialize(f, 'n', options);
    judge(f, 'n', name, 'crimson otter 7731', c.leaks[i]);
  });
}

{
  console.log('-- guest copies an owner paragraph (the owner original must not be excluded)');
  const f = seed(ALL);
  const guest = replica(Y.encodeStateAsUpdate(snapshotDoc(f, 'n')));
  for (const u of guest.edit((c) => { addParagraph(c, 'g2', 'Owner line about the quarterly budget review.'); })) apply(f, 'n', u, 'guest');
  const flags = materialize(f, 'n');
  expect('the owner original stays unflagged', flags.find((x) => x.blockId === 'o1')!.ledger, false);
  expect('the guest copy is flagged', flags.find((x) => x.blockId === 'g2')!.exact);
}

for (const [label, secret, leaks] of [['long secret', SECRET, false], ['10-character secret', 'pin 482117', true]] as const) {
  console.log(`-- owner copies the ${label} into ANOTHER note`);
  const f = seed(ALL, secret);
  materialize(f, 'n');
  f.note('other');
  ownerEditor(f, 'other', ALL).editor.commands.insertContent(`Noted: ${secret}`);
  materialize(f, 'other');
  judge(f, 'other', `cross-note copy, ${label}`, secret, leaks);
}

done();
