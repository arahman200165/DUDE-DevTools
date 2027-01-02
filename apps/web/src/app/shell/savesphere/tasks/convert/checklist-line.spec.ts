import { createSaveSphereExtensions } from '@dude-devtools/savesphere-editor';
import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { checklistLineAt, isConvertShortcut, type LineNode, type LinePosition } from './checklist-line';

const node = (name: string, attrs: Record<string, unknown> = {}, text = '', first: LineNode | null = null): LineNode => ({ type: { name }, attrs, textContent: text, firstChild: first });

/** A position whose ancestors, from the root down, are `chain` (depth 0 is the doc). */
const at = (...chain: LineNode[]): LinePosition => ({ depth: chain.length - 1, node: (depth) => chain[depth]! });

describe('checklistLineAt', () => {
  it('reads the checklist item the caret is in: its paragraph text, block id and checked state', () => {
    const paragraph = node('paragraph', { blockId: 'blk-1' }, 'Send the invoice');
    const line = checklistLineAt(at(node('doc'), node('taskList'), node('taskItem', { checked: true }, 'Send the invoice', paragraph), paragraph));
    expect(line).toEqual({ text: 'Send the invoice', blockId: 'blk-1', checklist: true, checked: true });
  });

  it('has no block id when the paragraph carries none yet', () => {
    const paragraph = node('paragraph', {}, 'x');
    expect(checklistLineAt(at(node('doc'), node('taskItem', { checked: false }, 'x', paragraph), paragraph))?.blockId).toBeNull();
  });

  it('is null outside a checklist item', () => {
    expect(checklistLineAt(at(node('doc'), node('paragraph', { blockId: 'b' }, 'plain')))).toBeNull();
    expect(checklistLineAt(at(node('doc'), node('bulletList'), node('listItem'), node('paragraph')))).toBeNull();
  });
});

describe('isConvertShortcut', () => {
  const key = (over: Partial<KeyboardEvent>) => ({ key: 'Enter', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false, ...over });
  it('is Ctrl or Cmd with Shift and Enter, and nothing else', () => {
    expect(isConvertShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isConvertShortcut(key({ metaKey: true }))).toBe(true);
    expect(isConvertShortcut(key({}))).toBe(false);
    expect(isConvertShortcut(key({ ctrlKey: true, shiftKey: false }))).toBe(false);
    expect(isConvertShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
  });
});

describe('checklistLineAt on a real editor document', () => {
  it('stops at a line break inside the item, so the next line is not glued onto the title', () => {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: createSaveSphereExtensions({}),
      content: { type: 'doc', content: [{ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'test task' }, { type: 'hardBreak' }, { type: 'text', text: '[ ] test task' }] }] }] }] },
    });
    try {
      editor.commands.setTextSelection(4);
      expect(checklistLineAt(editor.state.selection.$from)?.text).toBe('test task');
    } finally {
      editor.destroy();
    }
  });
});
