import { describe, expect, it } from 'vitest';
import { moveAcknowledgementText, moveNeedsAcknowledgement, moveNotes, moveResultText, moveRows, sourceOfSelection, typeRowIdOfItem } from './move-model';
import { movePreview } from './testing/structure-fixtures';

describe('move model', () => {
  it('reads an item type row: its type, or the built-in row of its base kind', () => {
    expect(typeRowIdOfItem({ type: 'note', typeId: null })).toBe('builtin:note');
    expect(typeRowIdOfItem({ type: 'note' })).toBe('builtin:note');
    expect(typeRowIdOfItem({ type: 'note', typeId: 'proj' })).toBe('proj');
    expect(typeRowIdOfItem({ type: 'task' })).toBe('builtin:task');
  });

  it('finds the one source type of a selection and refuses a mix', () => {
    expect(sourceOfSelection([])).toMatchObject({ ok: false });
    expect(sourceOfSelection([{ type: 'note' }, { type: 'note', typeId: null }])).toEqual({ ok: true, fromTypeId: 'builtin:note' });
    const mixed = sourceOfSelection([{ type: 'note' }, { type: 'note', typeId: 'proj' }]);
    expect(mixed.ok).toBe(false);
  });

  it('describes a preview: counts, loss and notes', () => {
    const { summary } = movePreview({ truncated: true, eligibleTotal: 900, items: 500 });
    expect(moveRows(summary).map((row) => row.value)).toEqual(['500', '2', '1']);
    expect(moveNeedsAcknowledgement(summary)).toBe(true);
    expect(moveNeedsAcknowledgement({ valuesDropped: 0 })).toBe(false);
    expect(moveNotes(summary).join(' ')).toMatch(/900 items/);
    expect(moveAcknowledgementText({ valuesDropped: 1 })).toBe('I understand that 1 value will be removed from the moved items.');
  });

  it('says what the move did and what is left', () => {
    expect(moveResultText({ moved: 2, valuesKept: 1, valuesDropped: 0, remaining: 0 })).toBe('Moved 2 items: 1 values kept, 0 removed.');
    expect(moveResultText({ moved: 1, valuesKept: 0, valuesDropped: 0, remaining: 3 })).toContain('3 still have the old type');
  });
});
