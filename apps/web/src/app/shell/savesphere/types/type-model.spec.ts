import { describe, expect, it } from 'vitest';
import { deleteGuard, draftOf, moveTargets, reorderedIds, typeIconOf, typeRows, validateNewType, validateTypeEdit, ownerTypeLimitReached, EMPTY_TYPE_DRAFT } from './type-model';
import { typeEntry } from './testing/structure-fixtures';

const NB = '01940000-0000-7000-8000-000000000001';
const note = typeEntry('builtin:note', { name: 'Note', builtin: true, position: 0, itemCount: 4 });
const task = typeEntry('builtin:task', { name: 'Task', baseKind: 'task', builtin: true, position: 1, icon: 'task' });
const project = typeEntry('proj', { name: 'Project', position: 2, propertyCount: 3, bodyTemplate: '# Goal', defaultNotebookId: NB });

describe('type rows', () => {
  it('orders live types by position, flags built-ins, and names the default notebook', () => {
    const rows = typeRows([project, task, note, typeEntry('gone', { deletedAt: '2026-12-01T00:00:00.000Z' })], (id) => (id === NB ? 'Work' : null));
    expect(rows.map((row) => row.id)).toEqual(['builtin:note', 'builtin:task', 'proj']);
    expect(rows[0]).toMatchObject({ builtin: true, counts: '4 items, 0 properties' });
    expect(rows[2]).toMatchObject({ builtin: false, hasTemplate: true, notebookName: 'Work', counts: '0 items, 3 properties' });
  });

  it('draws an unknown icon as a note', () => {
    expect(typeIconOf('sparkle')).toBe('note');
    expect(typeIconOf('task')).toBe('task');
  });
});

describe('reorder', () => {
  it('swaps a neighbour and refuses past the ends', () => {
    expect(reorderedIds(['a', 'b', 'c'], 'b', 'up')).toEqual(['b', 'a', 'c']);
    expect(reorderedIds(['a', 'b', 'c'], 'b', 'down')).toEqual(['a', 'c', 'b']);
    expect(reorderedIds(['a', 'b'], 'a', 'up')).toBeNull();
    expect(reorderedIds(['a', 'b'], 'b', 'down')).toBeNull();
    expect(reorderedIds(['a'], 'zz', 'up')).toBeNull();
  });
});

describe('type form validation', () => {
  it('uses the portable rules: a name is required and unique without regard to case', () => {
    expect(validateNewType({ ...EMPTY_TYPE_DRAFT, name: '   ' }, [note]).ok).toBe(false);
    const dup = validateNewType({ ...EMPTY_TYPE_DRAFT, name: 'project' }, [project]);
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.errors.name).toMatch(/already exists/);
    const ok = validateNewType({ ...EMPTY_TYPE_DRAFT, name: ' Meeting ', bodyTemplate: '## Notes', defaultNotebookId: NB }, [project]);
    expect(ok).toEqual({ ok: true, body: { name: 'Meeting', icon: 'note', bodyTemplate: '## Notes', defaultNotebookId: NB } });
  });

  it('turns an empty template and notebook into null', () => {
    const ok = validateNewType({ ...EMPTY_TYPE_DRAFT, name: 'X' }, []);
    expect(ok.ok && ok.body).toMatchObject({ bodyTemplate: null, defaultNotebookId: null });
  });

  it('an edit sends only what changed and says nothing changed otherwise', () => {
    const same = validateTypeEdit(draftOf(project), project, [project]);
    expect(same.ok).toBe(false);
    const renamed = validateTypeEdit({ ...draftOf(project), name: 'Projects' }, project, [project, note]);
    expect(renamed).toEqual({ ok: true, body: { name: 'Projects' } });
    const cleared = validateTypeEdit({ ...draftOf(project), bodyTemplate: '' }, project, [project]);
    expect(cleared).toEqual({ ok: true, body: { bodyTemplate: null } });
    const taken = validateTypeEdit({ ...draftOf(project), name: 'note' }, project, [project, note]);
    expect(taken.ok).toBe(false);
  });

  it('knows when the 100 owner types are used', () => {
    const many = Array.from({ length: 100 }, (_, i) => typeEntry(`t${i}`, { name: `T${i}` }));
    expect(ownerTypeLimitReached(many)).toBe(true);
    expect(ownerTypeLimitReached([...many.slice(1), note])).toBe(false);
  });
});

describe('delete guard', () => {
  it('refuses a built-in, refuses an owner type with items (naming the count and the move), allows an empty one', () => {
    expect(deleteGuard(note)).toMatchObject({ allowed: false, moveFirst: false, text: 'A built-in type cannot be deleted.' });
    const withItems = deleteGuard({ builtin: false, itemCount: 2 });
    expect(withItems).toMatchObject({ allowed: false, moveFirst: true });
    expect(withItems.text).toBe('2 items still use this type. Move them to another type first, then delete the type.');
    expect(deleteGuard({ builtin: false, itemCount: 1 }).text).toContain('1 item still uses this type. Move it');
    expect(deleteGuard({ builtin: false, itemCount: 0 })).toMatchObject({ allowed: true, moveFirst: false });
  });
});

describe('move targets', () => {
  it('offers live types of the same base kind except the source', () => {
    expect(moveTargets([note, task, project], 'proj').map((type) => type.id)).toEqual(['builtin:note']);
    expect(moveTargets([note, task, project], 'builtin:note').map((type) => type.id)).toEqual(['proj']);
    expect(moveTargets([note, task, project], 'builtin:task')).toEqual([]);
    expect(moveTargets([note], 'missing')).toEqual([]);
  });
});
