import { openNotesFixture } from '../notes-fixture.js';
import { SaveSphereError } from '../context.js';
import type { PropertyDefKind } from '@dude-devtools/savesphere';

export { OWNER, DEVICE_A, DEVICE_B } from '../notes-fixture.js';

/** Spec fixture: the notes-core fixture plus helpers to define types, properties and items concisely. */
export function openStructureFixture() {
  const fx = openNotesFixture();
  const structure = fx.structure;
  const owner = { kind: 'owner', id: 'owner-1' } as const;
  return {
    ...fx,
    owner,
    type: (name: string) => structure.types.create({ name }, owner),
    property: (typeId: string, name: string, kind: PropertyDefKind, config?: unknown) => structure.properties.create({ typeId, name, kind, ...(config === undefined ? {} : { config }) }, owner),
    note: (title = 'N') => fx.items.create({ type: 'note', title }, owner),
    /** An owner-type item: a note whose `type_id` names `typeId`. */
    typed: (typeId: string, title = 'T') => {
      const item = fx.items.create({ type: 'note', title }, owner);
      fx.db.prepare('UPDATE items SET type_id = ? WHERE id = ?').run(typeId, item.id);
      return item;
    },
    feed: () => fx.db.prepare('SELECT entity_kind, entity_id, op, revision FROM change_feed ORDER BY seq').all() as unknown as Array<{ entity_kind: string; entity_id: string; op: string; revision: number }>,
  };
}

export const fail = (fn: () => unknown): SaveSphereError => {
  try { fn(); } catch (error) { if (error instanceof SaveSphereError) return error; throw error; }
  throw new Error('expected a SaveSphereError');
};
