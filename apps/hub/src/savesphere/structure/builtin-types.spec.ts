import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_PROPERTY_DEFS, builtinBodyTemplate } from '@dude-devtools/savesphere';
import { announceBuiltinProperties, seedBuiltinProperties } from './builtin-seed.js';
import { fail, openStructureFixture } from './structure-fixture.js';

let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const FIVE = ['task', 'journal', 'flashcard', 'person', 'event'] as const;
const defCount = (): number => (fx.db.prepare('SELECT COUNT(*) AS n FROM property_defs').get() as { n: number }).n;

describe('built-in property seeding (Milestone 1009)', () => {
  it('seeds every built-in definition at start: builtin = 1, stable ids, the fixed stamp, revision 1, no feed row and no audit row until they are used', () => {
    fx = openStructureFixture();
    expect(defCount()).toBe(BUILTIN_PROPERTY_DEFS.length);
    const task = fx.structure.properties.list('builtin:task');
    expect(task.map((d) => d.id)).toEqual(['builtin:task:status', 'builtin:task:due', 'builtin:task:start', 'builtin:task:priority', 'builtin:task:completed_at', 'builtin:task:parent', 'builtin:task:project', 'builtin:task:recurrence']);
    expect(task[0]).toMatchObject({ builtin: true, kind: 'select', revision: 1, createdAt: '2026-12-13T00:00:00.000Z', typeId: 'builtin:task', needsReview: false });
    expect(task[0]!.config).toEqual({ options: [expect.objectContaining({ id: 'todo' }), expect.objectContaining({ id: 'doing' }), expect.objectContaining({ id: 'done' }), expect.objectContaining({ id: 'cancelled' })] });
    expect(fx.structure.properties.list('builtin:event').find((d) => d.id === 'builtin:event:attendees')!.config).toEqual({ targetTypeId: 'builtin:person' });
    for (const kind of FIVE) expect(fx.structure.properties.list(`builtin:${kind}`).length).toBeGreaterThan(0);
    for (const kind of ['note', 'file', 'bookmark', 'canvas']) expect(fx.structure.properties.list(`builtin:${kind}`)).toEqual([]);
    expect(fx.feed()).toEqual([]);
    expect(fx.outbox().filter((row) => row.event.startsWith('savesphere.property'))).toEqual([]);
    expect(fx.structure.types.list().find((t) => t.id === 'builtin:task')!.propertyCount).toBe(8);
  });

  it('is idempotent: a second run inserts nothing, an owner edit is never reverted, a missing row (a restored older store) is seeded again', () => {
    fx = openStructureFixture();
    expect(seedBuiltinProperties(fx.ctx)).toBe(0);
    fx.structure.properties.update('builtin:task:due', { name: 'Deadline' }, fx.owner);
    expect(seedBuiltinProperties(fx.ctx)).toBe(0);
    expect(fx.structure.properties.get('builtin:task:due')).toMatchObject({ name: 'Deadline', revision: 2, builtin: true });
    fx.db.prepare("DELETE FROM property_defs WHERE id LIKE 'builtin:person:%'").run();
    expect(seedBuiltinProperties(fx.ctx)).toBe(5);
    expect(defCount()).toBe(BUILTIN_PROPERTY_DEFS.length);
    // A run that inserts nothing writes nothing: the feed holds only the owner's rename.
    expect(fx.feed()).toEqual([{ entity_kind: 'property-def', entity_id: 'builtin:task:due', op: 'upsert', revision: 2 }]);
  });

  it('a name the owner already gave another property of that type does not fail the seed', () => {
    fx = openStructureFixture();
    fx.db.prepare("DELETE FROM property_defs WHERE id = 'builtin:task:status'").run();
    const mine = fx.property('builtin:task', 'status', 'text');
    expect(seedBuiltinProperties(fx.ctx)).toBe(0);
    expect(fx.structure.properties.get('builtin:task:status')).toBeUndefined();
    expect(fx.structure.properties.get(mine.id)!.kind).toBe('text');
  });

  it('answers a built-in definition through the replica entities read by its id (the way a replica reads the body a feed row named)', async () => {
    fx = openStructureFixture();
    const { loadStructureEntities } = await import('./replica-entities.js');
    const out = loadStructureEntities(fx.db, { 'item-type': [], 'property-def': ['builtin:task:status', 'builtin:person:email', 'builtin:task:nope'], 'item-property': [], view: [], 'saved-search': [] }, () => true);
    expect(out.propertyDefs.map((d) => [d.id, d.builtin, d.kind])).toEqual([['builtin:task:status', true, 'select'], ['builtin:person:email', true, 'text']]);
    expect(out.missing).toEqual([{ kind: 'property-def', id: 'builtin:task:nope' }]);
  });
});

describe('announcing the definitions to replicas', () => {
  const defFeed = (): Array<[string, number]> => fx.feed().filter((f) => f.entity_kind === 'property-def').map((f) => [f.entity_id, f.revision]);

  it('the first item of a built-in kind writes one revision-1 feed row per definition of that type, once, in the same transaction', () => {
    fx = openStructureFixture();
    fx.items.create({ type: 'note' }, fx.owner);
    fx.items.create({ type: 'file' }, fx.owner);
    expect(defFeed()).toEqual([]);
    fx.items.create({ type: 'event', title: 'Standup' }, fx.owner);
    expect(defFeed()).toEqual(['start', 'end', 'location', 'attendees'].map((key) => [`builtin:event:${key}`, 1]));
    fx.items.create({ type: 'event', title: 'Another' }, fx.owner);
    expect(defFeed()).toHaveLength(4);
    fx.items.create({ type: 'task' }, fx.owner);
    expect(defFeed()).toHaveLength(4 + 8);
  });

  it('a value written on a built-in item announces the type, and an owner edit made first is not announced twice', () => {
    fx = openStructureFixture();
    fx.structure.properties.update('builtin:person:phone', { name: 'Mobile' }, fx.owner);
    expect(defFeed()).toEqual([['builtin:person:phone', 2]]);
    fx.db.prepare("INSERT INTO items(id, type, title, revision, created_at, updated_at) VALUES('0198f8a0-0000-7000-8000-0000000000aa', 'person', 'Ada', 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z')").run();
    fx.structure.itemProperties.write('0198f8a0-0000-7000-8000-0000000000aa', [{ propertyId: 'builtin:person:email', value: 'ada@example.com', basedOnRevision: 0 }], fx.owner);
    expect(defFeed().map(([id]) => id).sort()).toEqual(['email', 'organization', 'phone', 'birthday', 'related'].map((key) => `builtin:person:${key}`).sort());
    expect(defFeed().find(([id]) => id === 'builtin:person:phone')).toEqual(['builtin:person:phone', 2]);
    expect(announceBuiltinProperties(fx.db, 'builtin:person', Date.now())).toBe(0);
    expect(announceBuiltinProperties(fx.db, 'builtin:note', Date.now())).toBe(0);
  });

});

describe('built-in property protections', () => {
  it('cannot be deleted or change kind (a preview is refused too); the owner may rename, reorder and add beside them', () => {
    fx = openStructureFixture();
    expect(fail(() => fx.structure.properties.delete('builtin:task:status', fx.owner)).code).toBe('builtin-protected');
    expect(fail(() => fx.structure.properties.planKindChange('builtin:task:status', 'text')).code).toBe('builtin-protected');
    expect(fail(() => fx.structure.properties.update('builtin:task:status', { kind: 'text' }, fx.owner)).code).toBe('kind-change-requires-preview');
    expect(fx.structure.properties.update('builtin:task:priority', { name: 'Urgency' }, fx.owner)).toMatchObject({ name: 'Urgency', revision: 2, builtin: true });
    const mine = fx.property('builtin:task', 'Effort', 'number');
    expect(mine).toMatchObject({ builtin: false, position: 8 });
    const order = ['builtin:task:due', 'builtin:task:status', ...fx.structure.properties.list('builtin:task').map((d) => d.id).filter((id) => !['builtin:task:due', 'builtin:task:status'].includes(id))];
    expect(fx.structure.properties.reorder('builtin:task', order, fx.owner).map((d) => d.id).slice(0, 2)).toEqual(['builtin:task:due', 'builtin:task:status']);
    expect(fx.structure.properties.get('builtin:task:status')!.builtin).toBe(true);
  });

  it('keeps the four task statuses: an option may be added or renamed, never removed', () => {
    fx = openStructureFixture();
    const status = fx.structure.properties.get('builtin:task:status')!;
    const options = (status.config as { options: Array<{ id: string; name: string; color: string | null }> }).options;
    expect(fail(() => fx.structure.properties.update(status.id, { config: { options: options.filter((o) => o.id !== 'doing') } }, fx.owner)).code).toBe('builtin-protected');
    const next = fx.structure.properties.update(status.id, { config: { options: [...options.map((o) => (o.id === 'todo' ? { ...o, name: 'Backlog' } : o)), { id: 'blocked', name: 'Blocked', color: 'error' }] } }, fx.owner);
    expect((next.config as { options: unknown[] }).options).toHaveLength(5);
    // An owner property keeps removing options as before.
    const mine = fx.property('builtin:task', 'Phase', 'select', { options: [{ id: 'a', name: 'A', color: null }, { id: 'b', name: 'B', color: null }] });
    expect(fx.structure.properties.update(mine.id, { config: { options: [{ id: 'a', name: 'A', color: null }] } }, fx.owner).revision).toBe(2);
  });

  it('writes and reads a value of a built-in property on a task item', () => {
    fx = openStructureFixture();
    const task = fx.items.create({ type: 'task', title: 'Pay rent' }, fx.owner);
    fx.structure.itemProperties.write(task.id, [{ propertyId: 'builtin:task:status', value: 'doing', basedOnRevision: 0 }, { propertyId: 'builtin:task:due', value: '2026-12-20', basedOnRevision: 0 }], fx.owner);
    const read = fx.structure.itemProperties.get(task.id);
    expect(read.values.map((v) => [v.propertyId, v.value]).sort()).toEqual([['builtin:task:due', '2026-12-20'], ['builtin:task:status', 'doing']]);
    expect(fail(() => fx.structure.itemProperties.write(task.id, [{ propertyId: 'builtin:task:status', value: 'bogus', basedOnRevision: 0 }], fx.owner)).code).toBe('invalid-value');
    expect(fail(() => fx.structure.itemProperties.write(task.id, [{ propertyId: 'builtin:person:email', value: 'a@b.c', basedOnRevision: 0 }], fx.owner)).code).toBe('unknown-property');
  });
});

describe('built-in body templates', () => {
  it('the types list reports the effective template of a built-in row; an owner template wins and the row itself stays null', () => {
    fx = openStructureFixture();
    expect(fx.structure.types.list().find((t) => t.id === 'builtin:journal')!.bodyTemplate).toBe(builtinBodyTemplate('builtin:journal'));
    expect(fx.structure.types.get('builtin:event')!.type.bodyTemplate).toBe(builtinBodyTemplate('builtin:event'));
    expect(fx.structure.types.list().find((t) => t.id === 'builtin:note')!.bodyTemplate).toBeNull();
    expect((fx.db.prepare("SELECT body_template AS t FROM item_types WHERE id = 'builtin:task'").get() as { t: string | null }).t).toBeNull();
    fx.structure.types.update('builtin:task', { bodyTemplate: '## Mine' }, fx.owner);
    expect(fx.structure.types.get('builtin:task')!.type.bodyTemplate).toBe('## Mine');
  });
});

describe('creating items of the built-in kinds and of a type', () => {
  it('creates each base kind as an item with a body, no type_id for a built-in, served like a note', () => {
    fx = openStructureFixture();
    const created: string[] = [];
    fx.bindDocs({ ensureDoc: (id) => { created.push(id); return 1; }, copyDoc: () => undefined });
    for (const kind of FIVE) {
      const item = fx.items.create({ type: kind, title: kind }, fx.owner);
      expect(item).toMatchObject({ type: kind, title: kind, revision: 1 });
      expect(item.typeId).toBeUndefined();
      expect(created).toContain(item.id);
    }
    expect(fx.items.create({ type: 'task', typeId: 'builtin:task' }, fx.owner).typeId).toBeUndefined();
    expect(fx.items.list({ type: 'task' }).items).toHaveLength(2);
    expect(fail(() => fx.items.create({ type: 'bookmark' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.items.create({ type: 'canvas' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.items.create({ type: 'secure-note' }, fx.owner)).code).toBe('vault-type');
  });

  it('puts a note in an owner type at creation and adds the type\'s default notebook', () => {
    fx = openStructureFixture();
    const book = fx.collections.create({ name: 'Projects' }, fx.owner);
    const type = fx.structure.types.create({ name: 'Project', defaultNotebookId: book.id }, fx.owner);
    const item = fx.items.create({ type: 'note', typeId: type.id, title: 'Alpha' }, fx.owner);
    expect(item).toMatchObject({ type: 'note', typeId: type.id, collectionIds: [book.id] });
    const explicit = fx.collections.create({ name: 'Other' }, fx.owner);
    expect(fx.items.create({ type: 'note', typeId: type.id, collectionIds: [explicit.id, book.id] }, fx.owner).collectionIds.sort()).toEqual([book.id, explicit.id].sort());
    expect(fx.items.create({ type: 'note', typeId: 'builtin:note' }, fx.owner).typeId).toBeUndefined();
    expect(fx.structure.types.get(type.id)!.type.itemCount).toBe(2);
    // A type with no default notebook (it was removed: the column is set NULL) adds none.
    fx.db.prepare('UPDATE item_types SET default_notebook_id = NULL WHERE id = ?').run(type.id);
    expect(fx.items.create({ type: 'note', typeId: type.id }, fx.owner).collectionIds).toEqual([]);
  });

  it('refuses a type that does not exist, is deleted, or has another base kind, with a typed reason', () => {
    fx = openStructureFixture();
    const type = fx.type('Project');
    expect(fail(() => fx.items.create({ type: 'note', typeId: '0198f8a0-0000-7000-8000-000000000000' }, fx.owner)).code).toBe('not-found');
    expect(fail(() => fx.items.create({ type: 'note', typeId: 'builtin:nope' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.items.create({ type: 'note', typeId: 'bad id!' }, fx.owner)).code).toBe('invalid');
    expect(fail(() => fx.items.create({ type: 'note', typeId: 'builtin:task' }, fx.owner)).code).toBe('type-immutable');
    expect(fail(() => fx.items.create({ type: 'task', typeId: type.id }, fx.owner)).code).toBe('type-immutable');
    expect(fail(() => fx.items.create({ type: 'file', typeId: type.id }, fx.owner)).code).toBe('type-immutable');
    expect(fail(() => fx.items.create({ type: 'task', typeId: 'builtin:journal' }, fx.owner)).code).toBe('type-immutable');
    fx.structure.types.delete(type.id, fx.owner);
    expect(fail(() => fx.items.create({ type: 'note', typeId: type.id }, fx.owner)).code).toBe('not-found');
    expect(fx.items.list().items).toEqual([]);
  });
});
