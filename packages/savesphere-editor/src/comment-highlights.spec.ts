// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import { createNoteDoc } from '@dude-devtools/savesphere-doc';
import { attachCommentHighlights, type CommentSelection } from './comment-highlights.js';
import { createSaveSphereExtensions } from './extensions.js';

const editors: Editor[] = [];
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
  document.body.innerHTML = '';
});

async function note(editable = true) {
  const doc = createNoteDoc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText('before keep these words after')]);
  doc.getXmlFragment('content').insert(0, [paragraph]);
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({ element, editable, extensions: createSaveSphereExtensions({ document: doc, trailingNode: false }) });
  editors.push(editor);
  await tick();
  return { doc, editor };
}

const marked = (editor: Editor): string => [...editor.view.dom.querySelectorAll('[data-comment-thread]')].map((node) => node.textContent).join('');

function select(editor: Editor, text: string): void {
  const node = editor.view.dom.querySelector('p')!.firstChild!;
  const start = node.textContent!.indexOf(text);
  document.getSelection()!.setBaseAndExtent(node, start, node, start + text.length);
  document.dispatchEvent(new Event('selectionchange'));
}

describe('comment highlights', () => {
  it('turns a selection into positions and highlights them without writing to the document', async () => {
    const { doc, editor } = await note(false);
    let updates = 0;
    doc.on('update', () => updates++);
    let selected: CommentSelection | null = null;
    let located: ReadonlySet<string> = new Set();
    const activated: string[] = [];
    const highlights = attachCommentHighlights(editor, { onSelection: (s) => (selected = s), onLocated: (ids) => (located = ids), onActivate: (id) => activated.push(id) });
    select(editor, 'keep these words');
    expect(selected).toMatchObject({ text: 'keep these words' });
    const { from, to } = selected!;
    // The positions are Yjs relative positions of this document.
    const at = (encoded: string) => Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))), doc)!.index;
    expect([at(from), at(to)]).toEqual([7, 23]);

    highlights.set([{ id: 't1', from, to, resolved: false }], null);
    expect(marked(editor)).toBe('keep these words');
    expect([...located]).toEqual(['t1']);
    editor.view.dom.querySelector<HTMLElement>('[data-comment-thread]')!.click();
    expect(activated).toEqual(['t1']);
    expect(highlights.reveal('t1')).toBe(true);
    expect(document.activeElement?.getAttribute('data-comment-thread')).toBe('t1');
    expect(updates).toBe(0);

    highlights.set([{ id: 't1', from, to, resolved: true }], null);
    expect(marked(editor)).toBe('');
    expect([...located]).toEqual(['t1']);
    highlights.destroy();
    expect(updates).toBe(0);
  });

  it('follows the text through remote and local edits and loses it with the text', async () => {
    const { doc, editor } = await note();
    let selected: CommentSelection | null = null;
    let located: ReadonlySet<string> = new Set();
    const highlights = attachCommentHighlights(editor, { onSelection: (s) => (selected = s), onLocated: (ids) => (located = ids) });
    await tick();
    select(editor, 'these');
    highlights.set([{ id: 't1', from: selected!.from, to: selected!.to, resolved: false }], null);
    expect(marked(editor)).toBe('these');

    const text = (doc.getXmlFragment('content').get(0) as Y.XmlElement).get(0) as Y.XmlText;
    text.insert(0, 'Remote. ');
    await tick();
    expect(marked(editor)).toBe('these');
    editor.commands.insertContentAt(1, 'Local. ');
    expect(marked(editor)).toBe('these');
    const start = text.toString().indexOf('keep');
    text.delete(start, 'keep these words'.length);
    await tick();
    expect(marked(editor)).toBe('');
    expect(located.size).toBe(0);
    expect(highlights.reveal('t1')).toBe(false);
  });
});
