import { describe, expect, it } from 'vitest';
import type { Row } from './paging-model';
import { adjacentColumn, bucketKeyOf, buildBoardColumns, columnKeyOf, planMove, planUndo, valueFromBucket } from './board-model';

const SELECT = { kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: 'info' }, { id: 'doing', name: 'Doing', color: null }, { id: 'done', name: 'Done', color: 'success' }] } } as never;
const CHECK = { kind: 'checkbox', config: {} } as never;
const row = (id: string): Row => ({ item: { id, title: id } as never, values: {}, computed: {} });

describe('board columns', () => {
  it('has "No value" first, then one column per option in the property order, and places cards by their value', () => {
    const values: Record<string, string | null> = { a: 'doing', b: 'todo', c: null, d: 'doing' };
    const columns = buildBoardColumns({ def: SELECT, rows: ['a', 'b', 'c', 'd'].map(row), valueOf: (r) => values[r.item.id] ?? null, bucketKeys: [], hasMore: false });
    expect(columns.map((c) => c.label)).toEqual(['No value', 'To do', 'Doing', 'Done']);
    expect(columns.map((c) => c.cards.map((r) => r.item.id))).toEqual([['c'], ['b'], ['a', 'd'], []]);
    expect(columns[1]?.dot).toBe('bg-info');
    expect(columns[2]?.dot).toBeNull();
    expect(columns.every((c) => c.more === 'none')).toBe(true);
  });

  it('adds a "Removed option" column for a value whose option is gone, and nothing can move into it', () => {
    const columns = buildBoardColumns({ def: SELECT, rows: [row('a')], valueOf: () => 'gone', bucketKeys: [], hasMore: false });
    const removed = columns[columns.length - 1];
    expect(removed?.label).toBe('Removed option');
    expect(removed?.removed).toBe(true);
    expect(removed?.cards).toHaveLength(1);
    expect(adjacentColumn(columns, 'done', 1)).toBeNull();
    expect(planMove({ def: SELECT, previous: 'gone', toKey: 'gone' })).toEqual({ ok: false, reason: 'same-column' });
    expect(planMove({ def: SELECT, previous: 'todo', toKey: 'gone' })).toEqual({ ok: false, reason: 'unknown-option' });
  });

  it('a checkbox has two columns and an unset value is unchecked', () => {
    const columns = buildBoardColumns({ def: CHECK, rows: [row('a'), row('b'), row('c')], valueOf: (r) => (r.item.id === 'a' ? true : r.item.id === 'b' ? false : null), bucketKeys: [], hasMore: false });
    expect(columns.map((c) => c.label)).toEqual(['Not checked', 'Checked']);
    expect(columns.map((c) => c.cards.map((r) => r.item.id))).toEqual([['b', 'c'], ['a']]);
    expect(columnKeyOf('checkbox', null)).toBe('false');
    expect(bucketKeyOf('checkbox', null)).toBe('false');
    expect(valueFromBucket('checkbox', 'true')).toBe(true);
    expect(valueFromBucket('checkbox', null)).toBe(false);
    expect(valueFromBucket('select', 'todo')).toBe('todo');
    expect(valueFromBucket('select', null)).toBeNull();
  });

  it('says which columns may have more cards when a next page exists: the last loaded group is partial, the ones after it are not read yet', () => {
    const columns = buildBoardColumns({ def: SELECT, rows: [row('a'), row('b')], valueOf: (r) => (r.item.id === 'a' ? null : 'todo'), bucketKeys: [null, 'todo'], hasMore: true });
    expect(Object.fromEntries(columns.map((c) => [c.label, c.more]))).toEqual({ 'No value': 'none', 'To do': 'partial', Doing: 'unloaded', Done: 'unloaded' });
    // With no further page nothing is pending.
    expect(buildBoardColumns({ def: SELECT, rows: [], valueOf: () => null, bucketKeys: [null], hasMore: false }).every((c) => c.more === 'none')).toBe(true);
  });

  it('draws nothing for a property a board cannot group by', () => {
    expect(buildBoardColumns({ def: { kind: 'text', config: {} } as never, rows: [row('a')], valueOf: () => null, bucketKeys: [], hasMore: false })).toEqual([]);
  });

  it('finds the neighbouring column, and stops at the edges', () => {
    const columns = buildBoardColumns({ def: SELECT, rows: [], valueOf: () => null, bucketKeys: [], hasMore: false });
    expect(adjacentColumn(columns, 'todo', 1)?.key).toBe('doing');
    expect(adjacentColumn(columns, 'todo', -1)?.key).toBeNull();
    expect(adjacentColumn(columns, null, -1)).toBeNull();
    expect(adjacentColumn(columns, 'done', 1)).toBeNull();
  });
});

describe('moving a card', () => {
  it('plans an ordinary write of the grouped property and remembers the previous value', () => {
    expect(planMove({ def: SELECT, previous: 'todo', toKey: 'done' })).toEqual({ ok: true, value: 'done', previous: 'todo', fromKey: 'todo', toKey: 'done' });
    expect(planMove({ def: SELECT, previous: 'todo', toKey: null })).toEqual({ ok: true, value: null, previous: 'todo', fromKey: 'todo', toKey: null });
    expect(planMove({ def: SELECT, previous: null, toKey: 'doing' })).toMatchObject({ ok: true, value: 'doing', previous: null, fromKey: null });
    expect(planMove({ def: SELECT, previous: 'todo', toKey: 'todo' })).toEqual({ ok: false, reason: 'same-column' });
    expect(planMove({ def: SELECT, previous: null, toKey: null })).toEqual({ ok: false, reason: 'same-column' });
  });

  it('plans a checkbox move as true or false', () => {
    expect(planMove({ def: CHECK, previous: null, toKey: 'true' })).toMatchObject({ ok: true, value: true, previous: null, fromKey: 'false' });
    expect(planMove({ def: CHECK, previous: true, toKey: 'false' })).toMatchObject({ ok: true, value: false, previous: true });
    expect(planMove({ def: CHECK, previous: false, toKey: 'false' })).toEqual({ ok: false, reason: 'same-column' });
    expect(planMove({ def: CHECK, previous: null, toKey: 'false' })).toEqual({ ok: false, reason: 'same-column' });
  });

  it('refuses a property that is not a select or checkbox', () => {
    expect(planMove({ def: { kind: 'text', config: {} } as never, previous: null, toKey: 'x' })).toEqual({ ok: false, reason: 'not-a-board-property' });
  });
});

describe('undoing a move', () => {
  const record = { itemId: 'a', propertyId: 'p', value: 'done' as const, previous: 'todo' as const };

  it('is a compensating write of the previous value', () => {
    expect(planUndo(record, 'done')).toEqual({ ok: true, value: 'todo' });
    expect(planUndo({ ...record, previous: null }, 'done')).toEqual({ ok: true, value: null });
  });

  it('is skipped when the card has been changed again, so a newer edit is never overwritten', () => {
    expect(planUndo(record, 'doing')).toEqual({ ok: false, reason: 'changed-since' });
    expect(planUndo(record, null)).toEqual({ ok: false, reason: 'changed-since' });
  });

  it('is skipped when the card already holds the earlier value', () => {
    expect(planUndo(record, 'todo')).toEqual({ ok: false, reason: 'already-undone' });
  });
});
