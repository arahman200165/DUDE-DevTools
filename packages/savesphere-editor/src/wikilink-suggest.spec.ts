// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { createSaveSphereExtensions } from './extensions.js';
import type { PickerItem, PickerView } from './wikilink-picker.js';
import { wikilinkPickerControls } from './wikilink-suggest.js';

const editors: Editor[] = [];
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

interface Harness {
  readonly editor: Editor;
  readonly views: (PickerView | null)[];
  readonly searched: string[];
  readonly created: string[];
}

function makeEditor(found: readonly PickerItem[]): Harness {
  const views: (PickerView | null)[] = [];
  const searched: string[] = [];
  const created: string[] = [];
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    content: '<p></p>',
    extensions: createSaveSphereExtensions({
      wikilinkPicker: {
        searchItems: async (query) => {
          searched.push(query);
          return found;
        },
        createNote: async (title) => {
          created.push(title);
          return { id: 'new-note', title };
        },
        onView: (view) => views.push(view),
        debounceMs: 0,
      },
    }),
  });
  editors.push(editor);
  editor.commands.focus('end');
  return { editor, views, searched, created };
}

function type(editor: Editor, text: string): void {
  for (const ch of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp('handleTextInput', (f) => f(editor.view, from, to, ch));
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
  }
}

function press(editor: Editor, key: string): boolean {
  const event = new KeyboardEvent('keydown', { key, cancelable: true });
  return editor.view.someProp('handleKeyDown', (f) => f(editor.view, event)) === true;
}

const wikilinks = (editor: Editor): Record<string, unknown>[] => {
  const found: Record<string, unknown>[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'wikilink') found.push(node.attrs);
  });
  return found;
};

beforeAll(() => {
  const empty = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) };
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => empty as DOMRect;
});

afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
  document.body.innerHTML = '';
});

describe('wikilink picker extension (milestone 872)', () => {
  it('opens on [[, follows the query, and Enter replaces the typed text with a wikilink to the chosen item', async () => {
    const h = makeEditor([{ id: 'item-7', title: 'Roadmap' }]);
    type(h.editor, 'see [[Ro');
    await tick();
    expect(h.searched).toContain('');
    expect(h.views.at(-1)).toMatchObject({ query: 'Ro', entries: [{ kind: 'item', id: 'item-7' }, { kind: 'create', title: 'Ro' }] });
    expect(press(h.editor, 'Enter')).toBe(true);
    await tick();
    expect(h.editor.getText()).toBe('see Roadmap');
    expect(wikilinks(h.editor)).toEqual([{ targetItemId: 'item-7', targetText: null, blockId: null, label: '' }]);
    expect(h.editor.getHTML()).not.toContain('data-alias');
    expect(h.views.at(-1)).toBeNull();
  }, 15_000);

  it('lets the host choose and hover by index, as a click on its popup does', async () => {
    const h = makeEditor([{ id: 'item-1', title: 'One' }, { id: 'item-2', title: 'Two' }]);
    const controls = wikilinkPickerControls(h.editor);
    expect(controls).not.toBeNull();
    type(h.editor, '[[');
    await tick();
    controls!.hover(1);
    expect(h.views.at(-1)?.selected).toBe(1);
    controls!.choose(1);
    await tick();
    expect(wikilinks(h.editor)).toMatchObject([{ targetItemId: 'item-2', label: '' }]);
    expect(wikilinkPickerControls(new Editor({ extensions: createSaveSphereExtensions() }))).toBeNull();
  }, 15_000);

  it('creates a note from the typed text through the host and links to it', async () => {
    const h = makeEditor([]);
    type(h.editor, '[[Fresh idea');
    await tick();
    expect(h.views.at(-1)?.entries).toEqual([{ kind: 'create', title: 'Fresh idea' }]);
    expect(press(h.editor, 'Enter')).toBe(true);
    await tick();
    expect(h.created).toEqual(['Fresh idea']);
    expect(wikilinks(h.editor)).toEqual([{ targetItemId: 'new-note', targetText: null, blockId: null, label: '' }]);
  }, 15_000);

  it('Escape closes it and leaves the text; it stays closed for that [[ and a new [[ opens it again', async () => {
    const h = makeEditor([{ id: 'item-7', title: 'Roadmap' }]);
    type(h.editor, '[[Ro');
    await tick();
    expect(press(h.editor, 'Escape')).toBe(true);
    expect(h.views.at(-1)).toBeNull();
    type(h.editor, 'a');
    await tick();
    expect(h.views.at(-1)).toBeNull();
    expect(h.editor.getText()).toBe('[[Roa');
    type(h.editor, ' [[');
    await tick();
    expect(h.views.at(-1)).not.toBeNull();
  }, 15_000);

  it('does nothing without the option, and ordinary keys are not taken', async () => {
    const element = document.createElement('div');
    document.body.appendChild(element);
    const plain = new Editor({ element, content: '<p></p>', extensions: createSaveSphereExtensions() });
    editors.push(plain);
    plain.commands.focus('end');
    type(plain, '[[Ro');
    expect(plain.getText()).toBe('[[Ro');
    expect(press(plain, 'ArrowDown')).toBe(false);

    const h = makeEditor([]);
    type(h.editor, 'abc');
    expect(press(h.editor, 'ArrowDown')).toBe(false);
    expect(h.views).toEqual([]);
  }, 15_000);
});
