import { describe, expect, it } from 'vitest';
import { EMPTY_CELL, cellPlainText, computedCell, pageHints, storedCell } from './cell-format';

const select = { kind: 'select' as const, config: { options: [{ id: 'todo', name: 'To do', color: 'success' }] } };

describe('stored cells', () => {
  it('draws a checkbox always, and an empty value as empty', () => {
    expect(storedCell({ kind: 'checkbox', config: {} }, null)).toEqual({ kind: 'check', checked: false });
    expect(storedCell({ kind: 'checkbox', config: {} }, true)).toEqual({ kind: 'check', checked: true });
    expect(storedCell({ kind: 'text', config: {} }, null)).toBe(EMPTY_CELL);
    expect(storedCell({ kind: 'text', config: {} }, '')).toBe(EMPTY_CELL);
    expect(storedCell({ kind: 'multi-select', config: {} }, [])).toBe(EMPTY_CELL);
  });

  it('draws options with their dot, a removed option dashed, and a number as text', () => {
    expect(storedCell(select, 'todo')).toMatchObject({ kind: 'chips', entries: [{ text: 'To do', dot: 'bg-success', removed: false }] });
    expect(storedCell(select, 'gone')).toMatchObject({ kind: 'chips', entries: [{ text: 'Removed option', removed: true }] });
    expect(storedCell({ kind: 'number', config: {} }, 4)).toEqual({ kind: 'text', text: '4' });
    expect(storedCell({ kind: 'relation', config: {} }, ['a', 'b'])).toEqual({ kind: 'relation', ids: ['a', 'b'] });
  });

  it('makes a link only of a safe address', () => {
    expect(storedCell({ kind: 'url', config: {} }, 'https://example.com')).toMatchObject({ kind: 'link', href: expect.stringContaining('https://example.com') });
    expect(storedCell({ kind: 'url', config: {} }, 'javascript:alert(1)')).toMatchObject({ kind: 'link', href: null });
  });

  it('shows a date as a date, and with a time in the property rule', () => {
    expect(storedCell({ kind: 'date', config: { includeTime: false, timeZone: 'utc' } }, '2026-12-13T10:00:00.000Z')).toEqual({ kind: 'text', text: '2026-12-13' });
    expect(storedCell({ kind: 'date', config: { includeTime: true, timeZone: 'utc' } }, '2026-12-13T10:00:00.000Z')).toEqual({ kind: 'text', text: '2026-12-13 10:00 UTC' });
  });
});

describe('computed cells (PD-245)', () => {
  it('shows a typed error as a labelled error, never a blank or a stale value', () => {
    const cell = computedCell({ ok: false, code: 'div-zero', message: 'Division by zero.' }, 'number');
    expect(cell).toEqual({ kind: 'error', label: 'Division by zero', message: 'Division by zero.' });
    expect(computedCell({ ok: false, code: 'brand-new' }, 'number')).toMatchObject({ kind: 'error', label: 'Formula error' });
    expect(cellPlainText(cell)).toBe('Division by zero');
  });

  it('shows values by result type', () => {
    expect(computedCell({ ok: true, value: 8 }, 'number')).toEqual({ kind: 'text', text: '8' });
    expect(computedCell({ ok: true, value: true }, 'checkbox')).toEqual({ kind: 'text', text: 'Yes' });
    expect(computedCell({ ok: true, value: 86_400_000 }, 'date')).toEqual({ kind: 'text', text: '1970-01-02' });
    expect(computedCell({ ok: true, value: ['a', 'b'] }, 'list')).toEqual({ kind: 'text', text: 'a, b' });
    expect(computedCell({ ok: true, value: null }, 'number')).toBe(EMPTY_CELL);
    expect(computedCell({ ok: true, value: [] }, 'list')).toBe(EMPTY_CELL);
    expect(computedCell(undefined, 'number')).toBe(EMPTY_CELL);
    const long = computedCell({ ok: true, value: Array.from({ length: 60 }, (_, i) => i) }, 'list');
    expect(long).toMatchObject({ kind: 'text' });
    expect((long as { text: string }).text).toContain('and 10 more');
  });
});

describe('page hints', () => {
  it('are quiet notes about how the page was evaluated', () => {
    expect(pageHints({ plan: 'sql', volatile: false, truncated: false })).toEqual([]);
    const hints = pageHints({ plan: 'candidate-scan', volatile: true, truncated: true });
    expect(hints.map((hint) => hint.id)).toEqual(['scan', 'volatile', 'truncated']);
    expect(hints[0]!.text).toContain('Evaluated by scan');
  });
});
