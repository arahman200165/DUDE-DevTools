import { describe, expect, it } from 'vitest';
import { propertyDef, typeEntry } from '../types/testing/structure-fixtures';
import { WIDTH_DEFAULT, WIDTH_MAX, WIDTH_MIN, clampWidth, columnsOf, decodeViewWidths, gridWidth, nudgeColumn, resizeColumn, TITLE_WIDTH_DEFAULT } from './column-state';
import { HEADER_ROW, PAGE_ROWS, clampCell, nextCell } from './grid-nav';
import { NO_VALUE_LABEL, appendPage, countText, emptyPage, groupLabel, pageFromResult, pageSummary, sectionsOf } from './paging-model';
import { queryResult, queryRow, STATUS, TASK_TYPE } from './testing/views-fixtures';
import { propertyChoices } from './view-defs';

const defs = [
  propertyDef(STATUS, TASK_TYPE, { name: 'Status', kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }] } }),
  propertyDef('builtin:task:points', TASK_TYPE, { name: 'Points', kind: 'number', position: 1 }),
  propertyDef('builtin:task:labels', TASK_TYPE, { name: 'Labels', kind: 'multi-select', position: 2 }),
];
const choices = propertyChoices(defs, [typeEntry(TASK_TYPE, { name: 'Task' })]);

describe('stored column widths', () => {
  it('keeps numbers, clamped, and drops anything else', () => {
    expect(decodeViewWidths({ v1: { title: 10, a: 'x', b: 200 }, v2: 5 })).toEqual({ v1: { title: WIDTH_MIN, b: 200 } });
    expect(decodeViewWidths([])).toBeNull();
  });
});

describe('paging', () => {
  it('appends the next page, keeps a repeated row once and merges a group that continues across pages', () => {
    const first = pageFromResult(queryResult([queryRow('a'), queryRow('b')], { groups: [{ key: 'todo', itemIds: ['a', 'b'] }], nextCursor: 'c1' }));
    const next = queryResult([queryRow('b'), queryRow('c'), queryRow('d')], { groups: [{ key: 'todo', itemIds: ['b', 'c'] }, { key: null, itemIds: ['d'] }], nextCursor: null, plan: 'candidate-scan' });
    const merged = appendPage(first, next);
    expect(merged.rows.map((row) => row.item.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(merged.groups).toEqual([{ key: 'todo', itemIds: ['a', 'b', 'c'] }, { key: null, itemIds: ['d'] }]);
    expect(merged.nextCursor).toBeNull();
    expect(merged.plan).toBe('candidate-scan');
  });

  it('keeps volatile and truncated once any page reported them', () => {
    const merged = appendPage(pageFromResult(queryResult([queryRow('a')], { volatile: true, nextCursor: 'x' })), queryResult([queryRow('b')], { truncated: true }));
    expect(merged).toMatchObject({ volatile: true, truncated: true });
  });

  it('one section for an ungrouped page, one per group otherwise, the last "so far" while more remains', () => {
    const plain = sectionsOf(pageFromResult(queryResult([queryRow('a'), queryRow('b')])), { group: null, choice: undefined, titleOf: () => undefined });
    expect(plain).toHaveLength(1);
    expect(plain[0]).toMatchObject({ label: null, count: 2, partial: false });
    const grouped = pageFromResult(queryResult([queryRow('a'), queryRow('b'), queryRow('c')], { groups: [{ key: 'todo', itemIds: ['a', 'b'] }, { key: null, itemIds: ['c'] }], nextCursor: 'more' }));
    const sections = sectionsOf(grouped, { group: { propertyId: STATUS }, choice: choices[0], titleOf: () => undefined });
    expect(sections.map((section) => [section.label, section.count, section.partial])).toEqual([['To do', 2, false], [NO_VALUE_LABEL, 1, true]]);
    expect(countText(sections[1]!)).toBe('1 so far');
    expect(countText(sections[0]!)).toBe('2');
    expect(sectionsOf(emptyPage(), { group: null, choice: undefined, titleOf: () => undefined })).toEqual([]);
  });

  it('labels groups by kind', () => {
    const ctx = (family: string) => ({ group: family === 'date' ? { propertyId: 'd', bucket: 'month' as const } : { propertyId: 'x' }, choice: { ...choices[0]!, family: family as never }, titleOf: (id: string) => (id === 'gone' ? null : id === 'live' ? 'Live' : undefined) });
    expect(groupLabel('true', ctx('checkbox'))).toBe('Checked');
    expect(groupLabel('false', ctx('checkbox'))).toBe('Not checked');
    expect(groupLabel('2026-12', ctx('date'))).toBe('Month 2026-12');
    expect(groupLabel('live', ctx('relation'))).toBe('Live');
    expect(groupLabel('gone', ctx('relation'))).toBe('Deleted item');
    expect(groupLabel('removed', ctx('select'))).toBe('Removed option');
  });

  it('summarises a page', () => {
    expect(pageSummary({ rows: [queryRow('a')], nextCursor: null, truncated: false })).toBe('1 row shown. That is everything.');
    expect(pageSummary({ rows: [queryRow('a'), queryRow('b')], nextCursor: 'c', truncated: false })).toBe('2 rows shown');
    expect(pageSummary({ rows: [], nextCursor: null, truncated: true })).toContain('5,000');
  });
});

describe('columns', () => {
  it('puts the title first, then the visible properties in order, flags a removed one and says which sort', () => {
    const columns = columnsOf([STATUS, 'builtin:task:gone', 'builtin:task:labels'], choices);
    expect(columns.map((column) => column.id)).toEqual(['title', STATUS, 'builtin:task:gone', 'builtin:task:labels']);
    expect(columns[0]).toMatchObject({ width: TITLE_WIDTH_DEFAULT, sortKey: 'title' });
    expect(columns[1]).toMatchObject({ width: WIDTH_DEFAULT, sortKey: `property:${STATUS}`, stale: false });
    expect(columns[2]).toMatchObject({ stale: true, label: 'Removed property', sortKey: null });
    // A multi-select cannot be sorted.
    expect(columns[3]!.sortKey).toBeNull();
  });

  it('clamps widths and resizes by a step', () => {
    expect(clampWidth(10)).toBe(WIDTH_MIN);
    expect(clampWidth(9999)).toBe(WIDTH_MAX);
    expect(clampWidth(Number.NaN)).toBe(WIDTH_DEFAULT);
    const widths = resizeColumn({}, STATUS, 300);
    expect(columnsOf([STATUS], choices, widths)[1]!.width).toBe(300);
    expect(nudgeColumn(widths, STATUS, 300, 1)[STATUS]).toBe(316);
    expect(gridWidth(columnsOf([STATUS], choices, widths))).toBe(TITLE_WIDTH_DEFAULT + 300);
  });
});

describe('grid navigation', () => {
  const size = { rows: 30, cols: 4 };
  it('moves one cell with the arrows and stops at the edges', () => {
    expect(nextCell({ row: 0, col: 0 }, { key: 'ArrowRight' }, size)).toEqual({ row: 0, col: 1 });
    expect(nextCell({ row: 0, col: 3 }, { key: 'ArrowRight' }, size)).toBeNull();
    expect(nextCell({ row: 0, col: 0 }, { key: 'ArrowLeft' }, size)).toBeNull();
    expect(nextCell({ row: 0, col: 1 }, { key: 'ArrowUp' }, size)).toEqual({ row: HEADER_ROW, col: 1 });
    expect(nextCell({ row: HEADER_ROW, col: 1 }, { key: 'ArrowUp' }, size)).toBeNull();
    expect(nextCell({ row: 29, col: 1 }, { key: 'ArrowDown' }, size)).toBeNull();
  });

  it('Home, End, Page keys and the Ctrl forms', () => {
    expect(nextCell({ row: 5, col: 2 }, { key: 'Home' }, size)).toEqual({ row: 5, col: 0 });
    expect(nextCell({ row: 5, col: 2 }, { key: 'End' }, size)).toEqual({ row: 5, col: 3 });
    expect(nextCell({ row: 5, col: 2 }, { key: 'End', ctrl: true }, size)).toEqual({ row: 29, col: 3 });
    expect(nextCell({ row: 5, col: 2 }, { key: 'Home', ctrl: true }, size)).toEqual({ row: HEADER_ROW, col: 0 });
    expect(nextCell({ row: 5, col: 2 }, { key: 'PageDown' }, size)).toEqual({ row: 5 + PAGE_ROWS, col: 2 });
    expect(nextCell({ row: 25, col: 2 }, { key: 'PageDown' }, size)).toEqual({ row: 29, col: 2 });
    expect(nextCell({ row: 3, col: 2 }, { key: 'PageUp' }, size)).toEqual({ row: HEADER_ROW, col: 2 });
    expect(nextCell({ row: 0, col: 0 }, { key: 'x' }, size)).toBeNull();
  });

  it('stays on the header when there are no rows and clamps a stale position', () => {
    expect(nextCell({ row: HEADER_ROW, col: 0 }, { key: 'ArrowDown' }, { rows: 0, cols: 3 })).toBeNull();
    expect(nextCell({ row: 0, col: 0 }, { key: 'ArrowRight' }, { rows: 0, cols: 0 })).toBeNull();
    expect(clampCell({ row: 50, col: 9 }, { rows: 3, cols: 2 })).toEqual({ row: 2, col: 1 });
  });
});
