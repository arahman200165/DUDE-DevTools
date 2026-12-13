import { afterEach, describe, expect, it } from 'vitest';
import { fail, openStructureFixture } from './structure-fixture.js';

let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

describe('types service', () => {
  it('lists the nine seeded built-ins with live item and property counts', () => {
    fx = openStructureFixture();
    const note = fx.note();
    fx.items.trash(fx.note('gone').id, fx.owner);
    const types = fx.structure.types.list();
    expect(types.map((t) => t.id)).toEqual(['builtin:note', 'builtin:file', 'builtin:bookmark', 'builtin:canvas', 'builtin:task', 'builtin:journal', 'builtin:flashcard', 'builtin:person', 'builtin:event']);
    expect(types[0]).toMatchObject({ builtin: true, itemCount: 1, propertyCount: 0 });
    expect(note.id).toBeTruthy();
  });

  it('creates an owner type: base kind note, a feed row, an audit row with ids only; a replay by id returns the same type', () => {
    fx = openStructureFixture();
    const project = fx.structure.types.create({ name: ' Project ', icon: 'folder', bodyTemplate: '# Goal' }, fx.owner);
    expect(project).toMatchObject({ name: 'Project', baseKind: 'note', builtin: false, revision: 1, icon: 'folder', bodyTemplate: '# Goal', position: 9 });
    expect(fx.feed().filter((f) => f.entity_kind === 'item-type')).toEqual([{ entity_kind: 'item-type', entity_id: project.id, op: 'upsert', revision: 1 }]);
    const audit = fx.outbox().find((row) => row.event === 'savesphere.type-created')!;
    expect(JSON.parse(audit.payload_json)).toEqual({ typeId: project.id });
    expect(JSON.stringify(fx.outbox())).not.toContain('Goal');
    expect(fx.structure.types.create({ id: project.id, name: 'whatever' }, fx.owner).id).toBe(project.id);
    expect(fx.structure.types.list().filter((t) => !t.builtin)).toHaveLength(1);
  });

  it('keeps type names unique case-insensitively (a built-in name too) and refuses a bad name, icon or notebook', () => {
    fx = openStructureFixture();
    fx.type('Project');
    expect(fail(() => fx.type('project')).code).toBe('name-taken');
    expect(fail(() => fx.type('NOTE')).code).toBe('name-taken');
    fx.type('Über');
    expect(fail(() => fx.type('üBER')).code).toBe('name-taken');
    expect(fail(() => fx.structure.types.create({ name: '   ' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.types.create({ name: 'x', icon: 'bad icon!' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.types.create({ name: 'y', defaultNotebookId: '0198f8a0-0000-7000-8000-000000000000' }, fx.owner)).code).toBe('not-found');
  });

  it('limits owner types to 100', () => {
    fx = openStructureFixture();
    for (let n = 0; n < 100; n += 1) fx.type(`T${n}`);
    expect(fail(() => fx.type('one too many')).code).toBe('limit-exceeded');
  });

  it('renames, re-icons and edits a built-in too, never its base kind; a no-op writes nothing; an empty patch is refused', () => {
    fx = openStructureFixture();
    const project = fx.type('Project');
    const renamed = fx.structure.types.update(project.id, { name: 'Projects', icon: 'star' }, fx.owner);
    expect(renamed).toMatchObject({ name: 'Projects', icon: 'star', revision: 2 });
    expect(fx.structure.types.update(project.id, { name: 'Projects' }, fx.owner).revision).toBe(2);
    expect(fail(() => fx.structure.types.update(project.id, {}, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.types.update(project.id, { baseKind: 'task' }, fx.owner)).code).toBe('type-immutable');
    expect(fx.structure.types.update('builtin:task', { name: 'To-do', bodyTemplate: '- [ ] ' }, fx.owner)).toMatchObject({ name: 'To-do', baseKind: 'task', builtin: true, revision: 2 });
    expect(fail(() => fx.structure.types.update('builtin:task', { baseKind: 'note' }, fx.owner)).code).toBe('builtin-protected');
    expect(fail(() => fx.structure.types.update(project.id, { name: 'file' }, fx.owner)).code).toBe('name-taken');
    expect(fail(() => fx.structure.types.update(project.id, { name: 'x', basedOnRevision: 9 }, fx.owner)).code).toBe('invalid');
    // A stale edit applies the fields it names and leaves the others as they are now.
    fx.structure.types.update(project.id, { icon: 'moon' }, fx.owner);
    expect(fx.structure.types.update(project.id, { name: 'Initiatives', basedOnRevision: 1 }, fx.owner)).toMatchObject({ name: 'Initiatives', icon: 'moon' });
  });

  it('deletes an owner type softly; refuses a built-in and a type any item (trashed ones too) still has, with the count', () => {
    fx = openStructureFixture();
    const project = fx.type('Project');
    const item = fx.typed(project.id);
    const refused = fail(() => fx.structure.types.delete(project.id, fx.owner));
    expect(refused.code).toBe('type-has-items');
    expect(refused.message).toContain('1 item');
    fx.items.trash(item.id, fx.owner);
    expect(fail(() => fx.structure.types.delete(project.id, fx.owner)).code).toBe('type-has-items');
    expect(fx.db.prepare('SELECT type_id FROM items WHERE id = ?').get(item.id)).toEqual({ type_id: project.id });
    expect(fail(() => fx.structure.types.delete('builtin:note', fx.owner)).code).toBe('builtin-protected');
    const empty = fx.type('Empty');
    const gone = fx.structure.types.delete(empty.id, fx.owner);
    expect(gone.deletedAt).not.toBeNull();
    expect(fx.structure.types.list().map((t) => t.id)).not.toContain(empty.id);
    expect(fx.structure.types.list({ includeDeleted: true }).map((t) => t.id)).toContain(empty.id);
    expect(fx.structure.types.delete(empty.id, fx.owner).revision).toBe(gone.revision);
    // The name is free again.
    expect(fx.type('Empty').id).not.toBe(empty.id);
    expect(fx.feed().filter((f) => f.entity_id === empty.id).map((f) => f.revision)).toEqual([1, 2]);
  });

  it('reorders: the named types first, a repeated or unknown id refuses the whole request', () => {
    fx = openStructureFixture();
    const a = fx.type('A');
    const b = fx.type('B');
    const order = fx.structure.types.reorder([b.id, 'builtin:task'], fx.owner);
    expect(order.slice(0, 3).map((t) => t.id)).toEqual([b.id, 'builtin:task', 'builtin:note']);
    expect(order.map((t) => t.position)).toEqual(order.map((_, i) => i));
    expect(fail(() => fx.structure.types.reorder([a.id, a.id], fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.structure.types.reorder(['nope'], fx.owner)).code).toBe('invalid');
  });
});
