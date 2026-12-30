// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createSaveSphereExtensions } from './extensions.js';
import type { WikilinkOptions } from './wikilink.js';
import { PRIVATE_ITEM_PLACEHOLDER } from './wikilink.js';

const editors: Editor[] = [];
function editorOf(content: string, wikilinks?: Partial<WikilinkOptions>): Editor {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({ element, content, extensions: createSaveSphereExtensions(wikilinks ? { wikilinks } : {}) });
  editors.push(editor);
  return editor;
}
const attrsOf = (editor: Editor): Record<string, unknown>[] => {
  const found: Record<string, unknown>[] = [];
  editor.state.doc.descendants((node) => { if (node.type.name === 'wikilink') found.push(node.attrs); });
  return found;
};
const shown = (editor: Editor): string[] => [...editor.view.dom.querySelectorAll('a[data-wikilink]')].map((a) => a.textContent ?? '');
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => { while (editors.length) editors.pop()!.destroy(); });

describe('wikilinks store no title (PD-273)', () => {
  const byId = '<p><a data-wikilink data-target-item-id="item-7">Secret title</a></p>';

  it('parses a link by ID without reading its text, a pasted title attribute or a pasted text target', () => {
    const editor = editorOf('<p><a data-wikilink data-target-item-id="item-7" data-target-text="Secret" label="Secret" targetText="Secret">Secret title</a></p>');
    expect(attrsOf(editor)).toEqual([{ targetItemId: 'item-7', targetText: null, blockId: null, label: '' }]);
    expect(editor.getHTML()).not.toContain('Secret');
  });

  it('keeps a typed alias through a copy and paste, from data-alias only', () => {
    const editor = editorOf('<p><a data-wikilink data-target-item-id="item-7" data-alias="the plan">whatever</a></p>');
    expect(attrsOf(editor)[0]).toMatchObject({ label: 'the plan' });
    const again = editorOf(editor.getHTML());
    expect(attrsOf(again)).toEqual(attrsOf(editor));
    expect(shown(again)).toEqual(['the plan']);
  });

  it('shows the title the host answers, and the placeholder for one the viewer may not read', async () => {
    const owner = editorOf(byId, { resolveTitle: async () => 'Quarterly plan' });
    const guest = editorOf(byId, { resolveTitle: () => null, placeholder: PRIVATE_ITEM_PLACEHOLDER });
    await tick();
    expect(shown(owner)).toEqual(['Quarterly plan']);
    expect(owner.getText()).toContain('Quarterly plan');
    expect(shown(guest)).toEqual(['Private item']);
    expect(guest.getText()).toContain('Private item');
    expect(attrsOf(owner)[0]).toMatchObject({ targetText: null, label: '' });
  });

  it('shows the neutral placeholder without a resolver', () => {
    expect(shown(editorOf(byId))).toEqual(['Linked item']);
  });
});
