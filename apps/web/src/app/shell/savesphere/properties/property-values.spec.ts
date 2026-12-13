import { describe, expect, it } from 'vitest';
import { propertyDef } from '../types/testing/structure-fixtures';
import {
  DELETED_ITEM, commitValue, dateFromInput, dateInputValue, formatDate, formatValue, safeHref, sameValue, setMinus, sourceMetaRows, toggleEntry,
} from './property-values';

const text = propertyDef('t', 'x', { kind: 'text' });
const num = propertyDef('n', 'x', { kind: 'number' });
const url = propertyDef('u', 'x', { kind: 'url' });
const check = propertyDef('c', 'x', { kind: 'checkbox' });
const select = propertyDef('s', 'x', { kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: 'success' }] } });
const multi = propertyDef('m', 'x', { kind: 'multi-select', config: { options: [{ id: 'a', name: 'Alpha', color: null }, { id: 'b', name: 'Beta', color: null }] } });
const relation = propertyDef('r', 'x', { kind: 'relation', config: { targetTypeId: null } });
const dateOnly = propertyDef('d', 'x', { kind: 'date', config: { includeTime: false, timeZone: 'owner' } });
const dateUtc = propertyDef('dt', 'x', { kind: 'date', config: { includeTime: true, timeZone: 'utc' } });
const dateOwner = propertyDef('do', 'x', { kind: 'date', config: { includeTime: true, timeZone: 'owner' } });

describe('commitValue (blank clears, everything else goes through the portable validator)', () => {
  it('treats blank input of every kind as a clear', () => {
    for (const def of [text, num, url, select, multi, relation, dateOnly]) {
      expect(commitValue(def, def.kind === 'multi-select' || def.kind === 'relation' ? [] : '   ')).toEqual({ ok: true, value: null });
    }
    expect(commitValue(text, null)).toEqual({ ok: true, value: null });
  });

  it('keeps text as typed and parses numbers, accepting a decimal comma', () => {
    expect(commitValue(text, ' hello  world ')).toEqual({ ok: true, value: ' hello  world ' });
    expect(commitValue(num, ' 1,5 ')).toEqual({ ok: true, value: 1.5 });
    expect(commitValue(num, '-0')).toEqual({ ok: true, value: 0 });
    expect(commitValue(num, 'abc')).toEqual({ ok: false, message: expect.stringContaining('number') });
    expect(commitValue(num, 'Infinity').ok).toBe(false);
  });

  it('validates URLs: http, https and mailto only', () => {
    expect(commitValue(url, ' https://example.com/a ')).toEqual({ ok: true, value: 'https://example.com/a' });
    expect(commitValue(url, 'mailto:a@b.co').ok).toBe(true);
    for (const bad of ['javascript:alert(1)', 'example.com', 'ftp://x.test', 'https://a b']) expect(commitValue(url, bad).ok, bad).toBe(false);
  });

  it('checkbox, select and the two sets', () => {
    expect(commitValue(check, false)).toEqual({ ok: true, value: false });
    expect(commitValue(check, 'yes').ok).toBe(false);
    expect(commitValue(select, 'done')).toEqual({ ok: true, value: 'done' });
    expect(commitValue(select, 'gone')).toEqual({ ok: false, message: expect.stringContaining('no longer exists') });
    expect(commitValue(multi, ['a', 'a', 'b'])).toEqual({ ok: true, value: ['a', 'b'] });
    expect(commitValue(multi, ['zzz']).ok).toBe(false);
  });

  it('refuses a relation past the 100 limit and a computed kind', () => {
    const many = Array.from({ length: 101 }, (_, i) => `item${i}`);
    expect(commitValue(relation, many).ok).toBe(false);
    expect(commitValue(propertyDef('f', 'x', { kind: 'formula', config: { source: '1' } }), 'x')).toEqual({ ok: false, message: expect.stringContaining('computed') });
  });
});

describe('dates', () => {
  it('a date-only property shows and stores YYYY-MM-DD', () => {
    expect(dateInputValue(dateOnly, '2026-12-13')).toBe('2026-12-13');
    expect(dateInputValue(dateOnly, '2026-12-13T10:00:00Z')).toBe('2026-12-13');
    expect(commitValue(dateOnly, '2026-12-13')).toEqual({ ok: true, value: '2026-12-13' });
    expect(commitValue(dateOnly, '2026-02-31').ok).toBe(false);
  });

  it('a UTC date-time keeps the wall-clock text as the UTC instant', () => {
    expect(dateFromInput(dateUtc, '2026-12-13T09:30')).toBe('2026-12-13T09:30:00.000Z');
    expect(dateInputValue(dateUtc, '2026-12-13T09:30:00.000Z')).toBe('2026-12-13T09:30');
    expect(commitValue(dateUtc, '2026-12-13T09:30')).toEqual({ ok: true, value: '2026-12-13T09:30:00.000Z' });
    expect(formatDate(dateUtc, '2026-12-13T09:30:00.000Z')).toBe('2026-12-13 09:30 UTC');
  });

  it('an owner-zone date-time round-trips through the local time', () => {
    const stored = dateFromInput(dateOwner, '2026-06-01T08:15');
    expect(stored.endsWith('Z')).toBe(true);
    expect(dateInputValue(dateOwner, stored)).toBe('2026-06-01T08:15');
  });

  it('a calendar date stored where a time is now wanted shows at midnight', () => {
    expect(dateInputValue(dateUtc, '2026-12-13')).toBe('2026-12-13T00:00');
  });
});

describe('formatValue (plain words, never markup)', () => {
  it('names options and items, and says what is gone', () => {
    expect(formatValue(select, 'done')).toBe('Done');
    expect(formatValue(select, 'old')).toBe('Removed option');
    expect(formatValue(multi, ['a', 'b'])).toBe('Alpha, Beta');
    expect(formatValue(relation, ['i1', 'i2'], (id) => (id === 'i1' ? 'First' : null))).toBe(`First, ${DELETED_ITEM}`);
    expect(formatValue(check, true)).toBe('Checked');
    expect(formatValue(num, null)).toBe('empty');
    expect(formatValue(text, 'x'.repeat(300)).length).toBe(201);
  });
});

describe('safeHref', () => {
  it('only an absolute http, https or mailto address becomes a link', () => {
    expect(safeHref('https://example.com')).toBe('https://example.com');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,hi')).toBeNull();
    expect(safeHref(null)).toBeNull();
    expect(safeHref(['https://a.test'])).toBeNull();
  });
});

describe('sets', () => {
  it('toggleEntry adds once, removes, and answers null (a clear) for an empty set', () => {
    expect(toggleEntry(null, 'a', true)).toEqual(['a']);
    expect(toggleEntry(['a'], 'a', true)).toEqual(['a']);
    expect(toggleEntry(['a', 'b'], 'a', false)).toEqual(['b']);
    expect(toggleEntry(['a'], 'a', false)).toBeNull();
  });

  it('setMinus and sameValue', () => {
    expect(setMinus(['a', 'b', 'c'], ['b'])).toEqual(['a', 'c']);
    expect(setMinus(null, ['b'])).toEqual([]);
    expect(sameValue(['a'], ['a'])).toBe(true);
    expect(sameValue(null, undefined)).toBe(true);
    expect(sameValue('a', 'b')).toBe(false);
  });
});

describe('sourceMetaRows', () => {
  it('lists entries sorted as read-only text, objects as compact JSON, long values cut, extra rows counted', () => {
    const entries: Record<string, unknown> = { zed: 'last', author: 'Ada', nested: { a: 1 }, n: 3, nothing: null, long: 'y'.repeat(600) };
    const { rows, more } = sourceMetaRows(entries);
    expect(rows.map((row) => row.key)).toEqual(['author', 'long', 'n', 'nested', 'nothing', 'zed']);
    expect(rows.find((row) => row.key === 'nested')?.value).toBe('{"a":1}');
    expect(rows.find((row) => row.key === 'long')?.value.length).toBe(501);
    expect(rows.find((row) => row.key === 'nothing')?.value).toBe('empty');
    expect(more).toBe(0);
    const big = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${String(i).padStart(2, '0')}`, i]));
    expect(sourceMetaRows(big)).toMatchObject({ more: 10 });
  });

  it('an own __proto__ key is just a key', () => {
    const entries = JSON.parse('{"__proto__":"x"}') as Record<string, unknown>;
    expect(sourceMetaRows(entries).rows).toEqual([{ key: '__proto__', value: 'x' }]);
  });
});
