import { describe, expect, it } from 'vitest';
import { acknowledgementText, canConvertFrom, kindChangeNotes, kindChangeRequest, kindChangeResultText, kindChangeRows, losesValues, sampleText } from './kind-change-model';
import { newDraft } from './property-model';
import { kindPreview } from './testing/structure-fixtures';

describe('kind change model', () => {
  it('builds the request: date and relation send their settings, select sends none (the Hub makes options from the values)', () => {
    expect(kindChangeRequest('p', { ...newDraft('date'), includeTime: true })).toEqual({ propertyId: 'p', kind: 'date', config: { includeTime: true, timeZone: 'owner' } });
    expect(kindChangeRequest('p', { ...newDraft('relation'), targetTypeId: 'proj' })).toEqual({ propertyId: 'p', kind: 'relation', config: { targetTypeId: 'proj' } });
    expect(kindChangeRequest('p', newDraft('select'))).toEqual({ propertyId: 'p', kind: 'select', config: undefined });
    expect(kindChangeRequest('p', newDraft('number')).config).toBeUndefined();
  });

  it('never converts to or from a computed kind', () => {
    expect(canConvertFrom('text')).toBe(true);
    expect(canConvertFrom('formula')).toBe(false);
    expect(canConvertFrom('rollup')).toBe(false);
  });

  it('shows counts, loss, notes and samples', () => {
    const { summary } = kindPreview();
    expect(kindChangeRows(summary).map((row) => row.value)).toEqual(['Text to Number', '4', '2', '1', '1']);
    expect(losesValues(summary)).toBe(true);
    expect(losesValues({ lossy: 0, dropped: 0 })).toBe(false);
    expect(acknowledgementText(summary)).toBe('I understand that 1 value will lose information and 1 will be removed.');
    expect(kindChangeNotes({ ...summary, noop: true, total: 0, dropped: 0 }).length).toBe(2);
    expect(sampleText(['a', 'b'])).toBe('a, b');
    expect(sampleText(true)).toBe('yes');
    expect(sampleText(null)).toBe('(empty)');
    expect(sampleText('x'.repeat(100))).toHaveLength(81);
    expect(kindChangeResultText({ converted: 2, lossy: 1, dropped: 1, total: 4 })).toBe('Done. 4 values checked: 2 converted, 1 kept with loss, 1 removed.');
  });
});
