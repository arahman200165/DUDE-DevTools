import { describe, expect, it } from 'vitest';
import { checklistLineAt, type LineNode, type LinePosition } from './checklist-line';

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
