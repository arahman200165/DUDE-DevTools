import type { ItemPropertyValue } from '@dude-devtools/savesphere';
import { SaveSphereError } from '../context.js';
import type { SaveSphereContext } from '../context.js';
import { iso } from '../context.js';

/**
 * The undo log of the two bulk structure operations (32-SS5, Milestone 1007, PD-243, PD-244: a property kind change and a move of items between types are "one undoable revision"). Migration 0028's
 * `structure_revisions` holds one row per applied operation, written in the SAME transaction, with what the operation replaced; `undo` of the services reads it back. The log is Hub-only (it is never replicated),
 * kept in a backup, and holds owner content, so it is never audited, logged or sent anywhere: the audit rows of the operation carry ids and counts only. Milestone 1013 added the freeze of a smart collection and Milestone 1015 (PD-247) a task completion (kind `task-complete`, migration 0031) and Milestone 1016 (PD-248) the skip of a recurring task's occurrence (kind `task-skip`, migration 0032) and Milestone 1018 (PD-250) a "Reset scheduling" of flashcards (kind `cards-reset`, migration 0033) as further kinds.
 */
export type StructureRevisionKind = 'property-kind-change' | 'type-move' | 'smart-collection-freeze' | 'task-complete' | 'task-skip' | 'cards-reset' | 'ai-organize';

/** One stored value as the log keeps it. */
export interface LoggedValue {
  propertyId: string;
  value: ItemPropertyValue;
  base: ItemPropertyValue | null;
  revision: number;
  updatedAt: string;
}

export interface PropertyKindChangeLog {
  /** The definition before: its kind, config and the revision it had, and the revision the change gave it (an undo needs the definition untouched since). */
  property: { id: string; kind: string; config: unknown; revisionBefore: number; revisionAfter: number };
  /** The values the change replaced or removed (`null` after: removed), by item. */
  values: Array<{ itemId: string; before: LoggedValue; after: ItemPropertyValue | null }>;
}

export interface TypeMoveLog {
  fromTypeId: string;
  toTypeId: string;
  items: Array<{
    itemId: string;
    /** The values the move removed from the item (every value of a property of the source type), as they were. */
    values: LoggedValue[];
    /** Where each kept value went: source property id to target property id. */
    moved: Array<{ from: string; to: string }>;
  }>;
}

export interface StructureRevision<T> { id: string; kind: StructureRevisionKind; entityId: string; affected: number; createdAt: string; undoneAt: string | null; payload: T }

export function recordStructureRevision(ctx: SaveSphereContext, kind: StructureRevisionKind, entityId: string, affected: number, payload: unknown, at: number): string {
  const id = ctx.newId();
  ctx.db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at) VALUES(?, ?, ?, ?, ?, ?)').run(id, kind, entityId, affected, JSON.stringify(payload), iso(at));
  return id;
}

export function loadStructureRevision<T>(ctx: SaveSphereContext, id: string, kind: StructureRevisionKind): StructureRevision<T> {
  const row = ctx.db.prepare('SELECT id, kind, entity_id, affected, payload, created_at, undone_at FROM structure_revisions WHERE id = ?').get(id) as
    { id: string; kind: string; entity_id: string; affected: number; payload: string; created_at: string; undone_at: string | null } | undefined;
  if (row === undefined || row.kind !== kind) throw new SaveSphereError('not-found', 'That revision does not exist.');
  return { id: row.id, kind, entityId: row.entity_id, affected: row.affected, createdAt: row.created_at, undoneAt: row.undone_at, payload: JSON.parse(row.payload) as T };
}

export function markStructureRevisionUndone(ctx: SaveSphereContext, id: string, at: number): void {
  ctx.db.prepare('UPDATE structure_revisions SET undone_at = ? WHERE id = ?').run(iso(at), id);
}

/** The newest not-undone revision of a kind for an entity (the one an undo would take), or undefined. */
export function latestStructureRevisionId(ctx: SaveSphereContext, kind: StructureRevisionKind, entityId: string): string | undefined {
  const row = ctx.db.prepare('SELECT id FROM structure_revisions WHERE kind = ? AND entity_id = ? AND undone_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1').get(kind, entityId) as { id: string } | undefined;
  return row?.id;
}
