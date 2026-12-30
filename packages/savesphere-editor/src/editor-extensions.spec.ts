// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import {
  blockIdOf,
  collectBlocks,
  contentFragment,
  createNoteDoc,
  extractFromDoc,
  extractUnresolvedLinks,
  findDuplicateBlockIds,
  repairDuplicateBlockIds,
  updateFromBase64,
  updateToBase64,
} from '@dude-devtools/savesphere-doc';
import { createEditorCommands, readToolbarState } from './commands.js';
import { createSaveSphereExtensions } from './extensions.js';

const editors: Editor[] = [];

function makeEditor(doc?: Y.Doc): Editor {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({ element, extensions: createSaveSphereExtensions(doc ? { document: doc } : {}) });
  editors.push(editor);
  return editor;
}

const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
const idList = (doc: Y.Doc): string[] => collectBlocks(contentFragment(doc)).map(b => blockIdOf(b.element) ?? '');

/** Relay local updates between two documents as base64, like the Android bridge. */
function relay(a: Y.Doc, b: Y.Doc): void {
  a.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'relay') Y.applyUpdate(b, updateFromBase64(updateToBase64(update)), 'relay');
  });
  b.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'relay') Y.applyUpdate(a, updateFromBase64(updateToBase64(update)), 'relay');
  });
}

/** Document position at the end of the text of the first text block whose text equals `text`. */
function endOf(editor: Editor, text: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found === -1 && node.isTextblock && node.textContent === text) found = pos + 1 + node.content.size;
    return found === -1;
  });
  if (found === -1) throw new Error(`no text block "${text}"`);
  return found;
}

function sync(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
}

/** Simulate typing one character the way the browser reports it, which is what runs the input rules. */
function type(editor: Editor, text: string): void {
  const { from, to } = editor.state.selection;
  const handled = editor.view.someProp('handleTextInput', f => f(editor.view, from, to, text));
  if (!handled) editor.view.dispatch(editor.state.tr.insertText(text, from, to));
}

const RICH =
  '<h2>Plan</h2>' +
  '<table><tbody><tr><th><p>Name</p></th><th><p>Value</p></th></tr><tr><td><p>cell one</p></td><td><p>cell two</p></td></tr></tbody></table>' +
  '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>done task</p></li><li data-type="taskItem" data-checked="false"><p>open task</p><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>nested task</p></li></ul></li></ul>' +
  '<ul><li><p>bullet one</p></li></ul>' +
  '<pre><code class="language-ts">const x = 1;</code></pre>' +
  '<p>See <a data-wikilink data-target-item-id="item-7" data-target-block-id="blk-2" data-alias="Seven">Seven</a> and <a data-wikilink data-target-text="Future note">Future note</a></p>';

beforeAll(() => {
  // jsdom has no layout; `focus()` scrolls the selection into view and asks the DOM for rectangles.
  const empty = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) };
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => empty as DOMRect;
});

afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
  document.body.innerHTML = '';
});

describe('editor extension set (milestone 871)', () => {
  it('two bound editors converge with tables, tasks, code and wikilinks, and every text block has a unique ID', async () => {
    const docA = createNoteDoc();
    const docB = createNoteDoc();
    relay(docA, docB);
    const a = makeEditor(docA);
    const b = makeEditor(docB);
    a.commands.setContent(RICH);
    await tick();
    expect(contentFragment(docA).toString()).toBe(contentFragment(docB).toString());
    expect(JSON.stringify(a.getJSON())).toBe(JSON.stringify(b.getJSON()));
    const names = new Set<string>();
    a.state.doc.descendants(node => {
      names.add(node.type.name);
    });
    for (const expected of ['table', 'tableRow', 'tableHeader', 'tableCell', 'taskList', 'taskItem', 'bulletList', 'listItem', 'codeBlock', 'heading', 'wikilink']) {
      expect(names.has(expected), expected).toBe(true);
    }
    // Table cell, list item and task item paragraphs all carry IDs; nothing else does.
    const ids = idList(docA);
    // heading, 4 cell paragraphs, 3 task paragraphs, 1 bullet paragraph, 1 code block, 1 paragraph.
    expect(ids).toHaveLength(11);
    expect(ids.every(id => id.length > 5)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    let carriers = 0;
    a.state.doc.descendants(node => {
      // The wikilink's own `blockId` is its target block, not an ID of this document.
      if (node.type.name !== 'wikilink' && node.attrs.blockId) {
        carriers++;
        expect(['paragraph', 'heading', 'codeBlock', 'mathBlock']).toContain(node.type.name);
      }
    });
    expect(carriers).toBe(11);
    // Code language survives.
    expect(a.getJSON().content?.find(n => n.type === 'codeBlock')?.attrs?.language).toBe('ts');
  });

  it('concurrent edits in a table cell and a task item converge, and duplicate IDs repair identically', async () => {
    const docA = createNoteDoc();
    const docB = createNoteDoc();
    const a = makeEditor(docA);
    const b = makeEditor(docB);
    a.commands.setContent(RICH);
    await tick();
    sync(docA, docB);
    await tick();
    const before = new Set(idList(docA));
    // Offline on both sides: both split the same cell and the same task item at different places.
    a.commands.setTextSelection(endOf(a, 'cell one') - 'one'.length);
    a.commands.splitBlock();
    b.commands.setTextSelection(endOf(b, 'cell one') - 'cell one'.length + 2);
    b.commands.splitBlock();
    a.commands.setTextSelection(endOf(a, 'open task') - 'task'.length);
    a.commands.splitListItem('taskItem');
    b.commands.setTextSelection(endOf(b, 'open task') - 'open task'.length + 1);
    b.commands.splitListItem('taskItem');
    await tick();
    sync(docA, docB);
    await tick();
    expect(contentFragment(docA).toString()).toBe(contentFragment(docB).toString());
    for (const id of before) expect(idList(docA)).toContain(id);
    repairDuplicateBlockIds(docA);
    repairDuplicateBlockIds(docB);
    sync(docA, docB);
    await tick();
    expect(contentFragment(docA).toString()).toBe(contentFragment(docB).toString());
    expect(idList(docA)).toEqual(idList(docB));
    expect(findDuplicateBlockIds(docA).size).toBe(0);
    expect(findDuplicateBlockIds(docB).size).toBe(0);
  });

  it('round-trips through a base64 state into a fresh editor', async () => {
    const doc = createNoteDoc();
    const a = makeEditor(doc);
    a.commands.setContent(RICH);
    await tick();
    const replica = createNoteDoc();
    Y.applyUpdate(replica, updateFromBase64(updateToBase64(Y.encodeStateAsUpdate(doc))));
    const b = makeEditor(replica);
    await tick();
    expect(JSON.stringify(b.getJSON())).toBe(JSON.stringify(a.getJSON()));
    expect(idList(replica)).toEqual(idList(doc));
    expect(extractFromDoc(replica)).toEqual(extractFromDoc(doc));
  });

  it('extractFromDoc yields passages for cells, tasks, lists and code, and links for wikilinks', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent(RICH);
    await tick();
    const { passages, links } = extractFromDoc(doc);
    expect(passages.map(p => [p.fieldKind, p.text])).toEqual([
      ['heading', 'Plan'],
      ['table-cell', 'Name'],
      ['table-cell', 'Value'],
      ['table-cell', 'cell one'],
      ['table-cell', 'cell two'],
      ['task', 'done task'],
      ['task', 'open task'],
      ['task', 'nested task'],
      ['list-item', 'bullet one'],
      ['code', 'const x = 1;'],
      ['paragraph', 'See Seven and Future note'],
    ]);
    const hostId = idList(doc)[10];
    expect(links).toEqual([{ blockId: hostId, targetItemId: 'item-7', targetBlockId: 'blk-2', label: 'Seven' }]);
    expect(extractUnresolvedLinks(doc)).toEqual([{ blockId: hostId, targetText: 'Future note' }]);
  });

  it('the [[ ]] input rule turns typed text into a wikilink node and leaves malformed links as text', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent('<p></p>');
    editor.commands.focus('end');
    for (const ch of 'go [[Project plan#^b1x2|the plan]') type(editor, ch);
    expect(editor.getJSON().content?.[0].content?.some(n => n.type === 'wikilink')).toBe(false);
    type(editor, ']');
    const nodes = editor.getJSON().content?.[0].content ?? [];
    expect(nodes.map(n => n.type)).toEqual(['text', 'wikilink']);
    expect(nodes[1].attrs).toMatchObject({ targetItemId: null, targetText: 'Project plan', blockId: 'b1x2', label: 'the plan' });
    // A plain title: the label is the title.
    editor.commands.focus('end');
    for (const ch of ' [[Other]]') type(editor, ch);
    const last = editor.getJSON().content?.[0].content?.at(-1);
    expect(last?.type).toBe('wikilink');
    expect(last?.attrs).toMatchObject({ targetText: 'Other', label: '', blockId: null });
    // A bad block ID is not a link.
    editor.commands.setContent('<p></p>');
    editor.commands.focus('end');
    for (const ch of '[[Plan#^bad id]]') type(editor, ch);
    expect(editor.getText()).toBe('[[Plan#^bad id]]');
    await tick();
    expect(extractUnresolvedLinks(doc)).toEqual([]);
  });

  it('typed wikilinks become text-only derived links with a block ID, resolved links keep targetItemId', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent('<p></p>');
    editor.commands.focus('end');
    for (const ch of '[[Roadmap]]') type(editor, ch);
    createEditorCommands(editor).insertWikilink({ targetItemId: 'item-9', targetText: 'Nine', label: 'the nine' });
    await tick();
    const blockId = idList(doc)[0];
    expect(extractFromDoc(doc).links).toEqual([{ blockId, targetItemId: 'item-9', label: 'the nine' }]);
    expect(extractUnresolvedLinks(doc)).toEqual([{ blockId, targetText: 'Roadmap' }]);
    expect(createEditorCommands(editor).insertWikilink({})).toBe(false);
  });

  it('the $$ input rule and toggleMathBlock make a math block that extracts as math', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent('<p></p>');
    editor.commands.focus('end');
    type(editor, '$');
    type(editor, '$');
    type(editor, ' ');
    expect(editor.isActive('mathBlock')).toBe(true);
    editor.commands.insertContent('a^2+b^2');
    await tick();
    expect(extractFromDoc(doc).passages.map(p => [p.fieldKind, p.text])).toEqual([['math', 'a^2+b^2']]);
    expect(createEditorCommands(editor).toggleMathBlock()).toBe(true);
    expect(editor.isActive('mathBlock')).toBe(false);
  });

  it('the editor commands apply and report state', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    const commands = createEditorCommands(editor);
    editor.commands.setContent('<p>alpha beta</p>');
    editor.commands.selectAll();
    expect(commands.toggleBold()).toBe(true);
    expect(readToolbarState(editor).bold).toBe(true);
    expect(commands.toggleBold()).toBe(true);
    expect(readToolbarState(editor).bold).toBe(false);
    expect(commands.toggleItalic() && commands.toggleStrike() && commands.toggleCode()).toBe(true);
    expect(editor.getHTML()).toMatch(/<code>/);
    editor.commands.setContent('<p>alpha beta</p>');
    editor.commands.setTextSelection(3);
    expect(commands.toggleHeading(3)).toBe(true);
    expect(readToolbarState(editor).heading).toBe(3);
    expect(commands.setParagraph()).toBe(true);
    expect(commands.toggleBulletList()).toBe(true);
    expect(readToolbarState(editor).bulletList).toBe(true);
    expect(commands.toggleOrderedList()).toBe(true);
    expect(readToolbarState(editor).orderedList).toBe(true);
    expect(commands.toggleTaskList()).toBe(true);
    expect(readToolbarState(editor).taskList).toBe(true);
    expect(commands.toggleTaskList()).toBe(true);
    expect(commands.toggleBlockquote()).toBe(true);
    expect(readToolbarState(editor).blockquote).toBe(true);
    expect(commands.toggleBlockquote()).toBe(true);
    expect(commands.toggleCodeBlock('ts')).toBe(true);
    expect(readToolbarState(editor).codeBlock).toBe(true);
    expect(commands.setCodeBlockLanguage('js')).toBe(true);
    expect(editor.getJSON().content?.[0].attrs?.language).toBe('js');
    expect(commands.toggleCodeBlock()).toBe(true);
    expect(commands.insertHorizontalRule()).toBe(true);
    expect(editor.getHTML()).toContain('<hr');
    // Links: a safe scheme sets, javascript: is refused.
    editor.commands.setContent('<p>site</p>');
    editor.commands.selectAll();
    expect(commands.setLink('https://example.com/')).toBe(true);
    expect(readToolbarState(editor).link).toBe(true);
    expect(commands.unsetLink()).toBe(true);
    expect(readToolbarState(editor).link).toBe(false);
    expect(commands.setLink('javascript:alert(1)')).toBe(false);
    expect(editor.getHTML()).not.toContain('javascript:');
    // Tables.
    editor.commands.setContent('<p>x</p>');
    expect(commands.insertTable(2, 3, true)).toBe(true);
    expect(readToolbarState(editor).table).toBe(true);
    const count = (name: string): number => {
      let n = 0;
      editor.state.doc.descendants(node => {
        if (node.type.name === name) n++;
      });
      return n;
    };
    expect([count('tableRow'), count('tableHeader'), count('tableCell')]).toEqual([2, 3, 3]);
    expect(commands.addRowAfter()).toBe(true);
    expect(count('tableRow')).toBe(3);
    expect(commands.deleteRow()).toBe(true);
    expect(commands.addColumnAfter()).toBe(true);
    expect(commands.deleteColumn()).toBe(true);
    expect(count('tableRow')).toBe(2);
    expect(commands.toggleHeaderRow()).toBe(true);
    expect(commands.deleteTable()).toBe(true);
    expect(count('table')).toBe(0);
    await tick();
    expect(findDuplicateBlockIds(doc).size).toBe(0);
    // Undo comes from the Yjs undo manager.
    editor.commands.setContent('<p>one</p>');
    await tick();
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' two');
    await tick();
    expect(editor.getText()).toBe('one two');
    expect(readToolbarState(editor).canUndo).toBe(true);
    expect(commands.undo()).toBe(true);
    expect(editor.getText()).not.toBe('one two');
    // Read-only and destroyed editors refuse.
    editor.setEditable(false);
    expect(commands.toggleBold()).toBe(false);
    editor.destroy();
    expect(commands.toggleBold()).toBe(false);
  });

  it('an unbound editor (preview) takes the same extension set and uses the StarterKit undo', () => {
    const editor = makeEditor();
    editor.commands.setContent(RICH);
    expect(editor.getText()).toContain('nested task');
    const commands = createEditorCommands(editor);
    editor.commands.setTextSelection(endOf(editor, 'bullet one'));
    editor.commands.insertContent('!');
    expect(commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain('bullet one!');
  });
});
