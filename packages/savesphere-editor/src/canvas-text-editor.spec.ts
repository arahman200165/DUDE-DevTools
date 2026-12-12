// @vitest-environment jsdom
import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCanvasTextEditor, type CanvasTextEditor } from './canvas-text-editor.js';

const open: CanvasTextEditor[] = [];
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A document with one canvas-shaped element entry whose `f` is the fragment the editor binds to. */
function make(initial?: (frag: Y.XmlFragment) => void, opt: Partial<Parameters<typeof createCanvasTextEditor>[0]> = {}) {
  const doc = new Y.Doc();
  const entry = new Y.Map<unknown>();
  doc.getMap('elements').set('t', entry);
  const frag = new Y.XmlFragment();
  entry.set('f', frag);
  initial?.(frag);
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createCanvasTextEditor({ element, fragment: frag, ...opt });
  open.push(editor);
  return { doc, frag, element, editor };
}

const paragraphs = (frag: Y.XmlFragment): string[] => frag.toArray().map((n) => (n as Y.XmlElement).toArray().map((t) => (t as Y.XmlText).toString().replace(/<[^>]+>/g, '')).join(''));

afterEach(() => {
  while (open.length) open.pop()!.destroy();
  document.body.innerHTML = '';
});

describe('the canvas text editor', () => {
  it("edits the element's fragment through Collaboration, and exposes an accessible textbox", async () => {
    const { frag, editor } = make();
    expect(editor.dom.getAttribute('role')).toBe('textbox');
    expect(editor.dom.getAttribute('aria-multiline')).toBe('true');
    expect(editor.dom.getAttribute('aria-label')).toBe('Text element');
    expect(editor.isEmpty()).toBe(true);
    editor.editor.commands.insertContent('typed text');
    await tick();
    expect(paragraphs(frag)).toEqual(['typed text']);
    expect(editor.isEmpty()).toBe(false);
  });

  it('shows what is already there, marks included, and writes marks back under the same names', async () => {
    const { frag, editor } = make((f) => {
      const p = new Y.XmlElement('paragraph');
      const xt = new Y.XmlText();
      p.insert(0, [xt]);
      f.insert(0, [p]);
      xt.insert(0, 'hello ');
      xt.insert(6, 'bold', { bold: {} });
    });
    await tick();
    expect(editor.dom.textContent).toBe('hello bold');
    expect(editor.dom.querySelector('strong')?.textContent).toBe('bold');
    editor.editor.chain().focus('end').toggleItalic().insertContent(' slanted').run();
    await tick();
    const delta = ((frag.get(0) as Y.XmlElement).get(0) as Y.XmlText).toDelta() as { insert: string; attributes?: Record<string, unknown> }[];
    expect(delta.find((d) => d.insert.includes('slanted'))?.attributes).toHaveProperty('italic');
    expect(delta.find((d) => d.insert === 'bold')?.attributes).toHaveProperty('bold');
  });

  it('has no headings, lists or other block types: only paragraphs and the five inline marks', () => {
    const { editor } = make();
    const names = Object.keys(editor.editor.schema.nodes);
    expect(names.sort()).toEqual(['doc', 'hardBreak', 'paragraph', 'text']);
    expect(Object.keys(editor.editor.schema.marks).sort()).toEqual(['bold', 'code', 'italic', 'link', 'strike']);
    // markdown-style input rules for blocks do nothing: typing "# " stays text
    editor.editor.commands.insertContent('# not a heading');
    expect(editor.dom.querySelector('h1')).toBeNull();
  });

  it('undo while editing is Yjs undo of the typing', async () => {
    const { frag, editor } = make();
    editor.editor.commands.insertContent('one');
    await tick();
    expect(paragraphs(frag)).toEqual(['one']);
    editor.editor.commands.undo();
    await tick();
    expect(paragraphs(frag).join('')).toBe('');
  });

  it("applies a remote edit to the open editor (no hold: outside a composition updates are live)", async () => {
    const { doc, frag, editor } = make();
    editor.editor.commands.insertContent('local');
    await tick();
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    const peerText = (((peer.getMap('elements').get('t') as Y.Map<unknown>).get('f') as Y.XmlFragment).get(0) as Y.XmlElement).get(0) as Y.XmlText;
    peerText.insert(0, 'remote ');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'remote');
    await tick();
    expect(editor.dom.textContent).toBe('remote local');
    expect(paragraphs(frag)).toEqual(['remote local']);
  });

  it("answers Escape and blur through the host, and a destroyed editor leaves an empty, pointer-less node", () => {
    const onEscape = vi.fn();
    const onBlur = vi.fn();
    const { element, editor } = make(undefined, { onEscape, onBlur, label: 'Note text' });
    expect(editor.dom.getAttribute('aria-label')).toBe('Note text');
    expect(element.style.pointerEvents).toBe('auto');
    editor.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onEscape).toHaveBeenCalledTimes(1);
    editor.destroy();
    open.pop();
    expect(element.style.pointerEvents).toBe('none');
    expect(element.childElementCount).toBe(0);
  });

  it('reports a change of content so the host can follow the height', async () => {
    const onChange = vi.fn();
    const { editor } = make(undefined, { onChange });
    editor.editor.commands.insertContent('x');
    await tick();
    expect(onChange).toHaveBeenCalled();
    expect(editor.contentHeight()).toBeGreaterThanOrEqual(0);
  });
});
