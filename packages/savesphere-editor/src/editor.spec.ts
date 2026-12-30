// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import {
  blockIdOf,
  collectBlocks,
  contentFragment,
  createNoteDoc,
  extractFromDoc,
  findDuplicateBlockIds,
  repairDuplicateBlockIds,
  updateFromBase64,
  updateToBase64,
} from '@dude-devtools/savesphere-doc';
import { createSaveSphereExtensions } from './extensions.js';
import { renderMathToHtml } from './math.js';

const editors: Editor[] = [];

function makeEditor(doc: Y.Doc): Editor {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({ element, extensions: createSaveSphereExtensions({ document: doc }) });
  editors.push(editor);
  return editor;
}

const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
const idList = (doc: Y.Doc): string[] => collectBlocks(contentFragment(doc)).map(b => blockIdOf(b.element) ?? '');

/** Relay local updates between two documents (the live socket / bridge stand-in); updates travel as base64 like the Android bridge. */
function relay(a: Y.Doc, b: Y.Doc): void {
  a.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'relay') Y.applyUpdate(b, updateFromBase64(updateToBase64(update)), 'relay');
  });
  b.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'relay') Y.applyUpdate(a, updateFromBase64(updateToBase64(update)), 'relay');
  });
}

afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
  document.body.innerHTML = '';
});

describe('Tiptap + Yjs headless proof (spike 861)', () => {
  it('assigns block IDs on creation, keeps them on edit, and syncs them to a second editor', async () => {
    const docA = createNoteDoc();
    const docB = createNoteDoc();
    relay(docA, docB);
    const a = makeEditor(docA);
    const b = makeEditor(docB);
    a.commands.setContent('<h2>Plan</h2><p>First paragraph here</p><p>Second one</p>');
    await tick();
    const ids = idList(docA);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every(id => id.length > 5)).toBe(true);
    expect(idList(docB)).toEqual(ids);
    expect(b.getJSON().content?.map(node => (node.attrs as { blockId?: string }).blockId)).toEqual(ids);
    // Editing text keeps the ID.
    a.commands.setTextSelection(a.state.doc.child(0).nodeSize + 3);
    a.commands.insertContent('XY');
    await tick();
    expect(idList(docA)).toEqual(ids);
    expect(idList(docB)).toEqual(ids);
  });

  it('split gives the second half a new ID; the first half keeps its ID', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent('<p>Hello brave new world</p>');
    await tick();
    const [original] = idList(doc);
    editor.commands.setTextSelection(1 + 'Hello brave'.length);
    editor.commands.splitBlock();
    await tick();
    const after = idList(doc);
    expect(after).toHaveLength(2);
    expect(after[0]).toBe(original);
    expect(after[1]).not.toBe(original);
    expect(after[1].length).toBeGreaterThan(5);
  });

  it('a pasted block that collides with an existing ID is regenerated', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent('<p data-block-id="same-id">Alpha</p>');
    await tick();
    editor.commands.insertContentAt(editor.state.doc.content.size, '<p data-block-id="same-id">Alpha copy</p>');
    await tick();
    const ids = idList(doc);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe('same-id');
    expect(ids[1]).not.toBe('same-id');
  });

  it('a block pasted before its original keeps the original ID on the original', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent('<p data-block-id="keep-me">Original</p>');
    await tick();
    editor.commands.insertContentAt(0, '<p data-block-id="keep-me">Pasted above</p>');
    await tick();
    const blocks = collectBlocks(contentFragment(doc));
    const original = blocks.find(b => b.element.toString().includes('Original'))!;
    expect(blockIdOf(original.element)).toBe('keep-me');
    expect(findDuplicateBlockIds(doc).size).toBe(0);
  });

  it('two editors split the same paragraph concurrently, converge, and repair to unique identical IDs', async () => {
    const docA = createNoteDoc();
    const docB = createNoteDoc();
    const a = makeEditor(docA);
    const b = makeEditor(docB);
    a.commands.setContent('<p>alpha beta gamma delta</p><p>tail</p>');
    await tick();
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
    await tick();
    const [original] = idList(docA);
    // Offline on both sides: each splits at a different place.
    a.commands.setTextSelection(1 + 'alpha'.length);
    a.commands.splitBlock();
    b.commands.setTextSelection(1 + 'alpha beta gamma'.length);
    b.commands.splitBlock();
    await tick();
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA, Y.encodeStateVector(docB)));
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA)));
    await tick();
    expect(contentFragment(docA).toString()).toBe(contentFragment(docB).toString());
    expect(idList(docA)).toEqual(idList(docB));
    expect(idList(docA)).toContain(original);
    const repaired = repairDuplicateBlockIds(docA).repaired + repairDuplicateBlockIds(docB).repaired;
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA, Y.encodeStateVector(docB)));
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA)));
    expect(idList(docA)).toEqual(idList(docB));
    expect(findDuplicateBlockIds(docA).size).toBe(0);
    console.log(`[861] editor: concurrent splits on two Tiptap+Yjs editors converged; ${repaired} duplicate(s) repaired; blocks=${idList(docA).length}`);
  });

  it('wikilinks and math survive the Yjs mapping and are extracted', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent('<p>See <a data-wikilink data-target-item-id="item-7" data-target-block-id="blk-2" data-alias="Seven">Seven</a> now</p><pre data-math-block><code>E = mc^2</code></pre>');
    await tick();
    const { passages, links } = extractFromDoc(doc);
    expect(links).toEqual([{ blockId: idList(doc)[0], targetItemId: 'item-7', targetBlockId: 'blk-2', label: 'Seven' }]);
    expect(passages.map(p => [p.fieldKind, p.text])).toEqual([
      ['paragraph', 'See Seven now'],
      ['math', 'E = mc^2'],
    ]);
  });

  it('KaTeX loads lazily and renders sanitized output', async () => {
    const html = await renderMathToHtml('x^2 + \\href{javascript:alert(1)}{y}');
    expect(html).toContain('katex');
    // trust:false renders \href as inert text: no anchor and no href attribute (the source survives only as annotation text).
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('href=');
  });
});
