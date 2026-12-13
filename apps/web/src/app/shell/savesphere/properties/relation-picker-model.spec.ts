import { describe, expect, it } from 'vitest';
import { item } from '../../../core/savesphere/testing/fake-savesphere-port';
import { noMatchText, relationCandidates, relationRoom, relationStatusText } from './relation-picker-model';

const rules = { targetTypeId: null, excludeIds: new Set<string>(), limit: 8 };

describe('relationCandidates', () => {
  it('never offers the vault, the trash, the item itself or one already related', () => {
    const items = [
      item('a'), item('vault', { type: 'credential' }), item('note2', { type: 'secure-note' }), item('gone', { trashedAt: '2026-12-02T10:00:00.000Z' }), item('self'), item('have'), item('ok'),
    ];
    const found = relationCandidates(items, { ...rules, excludeIds: new Set(['self', 'have']) });
    expect(found.map((candidate) => candidate.id)).toEqual(['a', 'ok']);
  });

  it('respects the target type row: owner types by typeId, plain notes as builtin:note', () => {
    const items = [item('p1', { typeId: 'proj' }), item('n1'), item('t1', { type: 'task' }), item('p2', { typeId: 'proj' })];
    expect(relationCandidates(items, { ...rules, targetTypeId: 'proj' }).map((c) => c.id)).toEqual(['p1', 'p2']);
    expect(relationCandidates(items, { ...rules, targetTypeId: 'builtin:note' }).map((c) => c.id)).toEqual(['n1']);
    expect(relationCandidates(items, { ...rules, targetTypeId: 'builtin:task' }).map((c) => c.id)).toEqual(['t1']);
  });

  it('shows "Untitled" for a blank title, drops repeats and stops at the limit', () => {
    const found = relationCandidates([item('a', { title: '  ' }), item('a'), ...Array.from({ length: 20 }, (_, i) => item(`x${i}`))], { ...rules, limit: 3 });
    expect(found).toHaveLength(3);
    expect(found[0]).toMatchObject({ id: 'a', title: 'Untitled' });
  });
});

describe('the 100-relation limit', () => {
  it('counts the places left and says when the relation is full', () => {
    expect(relationRoom(0)).toBe(100);
    expect(relationRoom(99)).toBe(1);
    expect(relationRoom(100)).toBe(0);
    expect(relationRoom(120)).toBe(0);
    expect(relationStatusText(3)).toBe('3 of 100 items.');
    expect(relationStatusText(100)).toContain('full');
    expect(noMatchText(true)).toContain('type this relation points to');
    expect(noMatchText(false)).toBe('No item has that title.');
  });
});
