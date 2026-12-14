import { isPropertyKind, parseItemPropertyKey } from '@dude-devtools/savesphere';
import type { SaveSphereReminder } from '@dude-devtools/contracts/hub';
import type { ItemPropertyRecord, ItemTypeRecord, PropertyDefRecord, SavedSearchRecord, TaskCompletionRecord, ViewRecord } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { sanitizeStoredQuery, sanitizeStoredSource, sanitizeStoredVisible } from './stored-shape.js';
import { DEF_COLUMNS, TYPE_COLUMNS, loadDef, readStoredValue, toDefRecord, toTypeRecord } from './store.js';

/**
 * The structure entity bodies of the replica feed (32-SS5, Milestone 1007, PD-243 to PD-246): what `POST /replica/entities` answers for the kinds `item-type`, `property-def`, `item-property`, `view` and
 * `saved-search` that a feed row names. An answer is the CURRENT body in the row shape of the portable records (the wire shapes of `savesphere-structure.schema.ts`); an id that names nothing a replica may
 * hold is `missing`:
 *
 * - a type, a definition, a view or a saved search that does not exist (a soft-deleted one IS returned, its row carries `deletedAt`);
 * - a stored value whose item is not one a replica may hold (the caller's `replicable`, which a vault id never satisfies: it has no `items` row), whose definition is gone, soft-deleted or computed (a computed
 *   value is never stored, never synced), or that has no row (it was cleared: the feed row was a `delete`).
 *
 * The seeded built-in type rows are returned like any other (a replica seeds the same ones and only needs the Hub's row once the owner edited it).
 */
export interface StructureEntities {
  itemTypes: ItemTypeRecord[];
  propertyDefs: PropertyDefRecord[];
  itemProperties: ItemPropertyRecord[];
  views: ViewRecord[];
  savedSearches: SavedSearchRecord[];
  missing: Array<{ kind: 'item-type' | 'property-def' | 'item-property' | 'view' | 'saved-search'; id: string }>;
}

export interface StructureRefs {
  'item-type': readonly string[];
  'property-def': readonly string[];
  'item-property': readonly string[];
  view: readonly string[];
  'saved-search': readonly string[];
}

interface ViewRow {
  id: string; name: string; kind: string; source: string; query: string; visible_properties: string; page_size: number; position: number;
  revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null;
}
interface SearchRow {
  id: string; name: string; query: string; smart_collection_of: string | null; position: number;
  revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null;
}

/**
 * The task completion log rows of the replica feed (32-SS5, Milestone 1015, PD-247): what `POST /replica/entities` answers for the kind `task-completion`. A row that exists AND whose task is an item a replica may
 * hold (the caller's `replicable`, which a vault id never satisfies) is returned; anything else (a withdrawn or pruned row, an unknown id, a task that is gone, or not a task) is `missing`, which tells the replica to
 * drop its copy. The replica's own storage for the log is Milestone 1021.
 */
export function loadTaskCompletions(db: Db, ids: readonly string[], replicable: (itemId: string) => boolean): { found: TaskCompletionRecord[]; missing: string[] } {
  const stmt = db.prepare('SELECT c.id AS id, c.task_id AS task_id, c.completed_at AS completed_at, c.satisfied_due AS satisfied_due FROM task_completions c JOIN items i ON i.id = c.task_id WHERE c.id = ? AND i.type = \'task\'');
  const found: TaskCompletionRecord[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const row = stmt.get(id) as { id: string; task_id: string; completed_at: string; satisfied_due: string | null } | undefined;
    if (row === undefined || !replicable(row.task_id)) missing.push(id);
    else found.push({ id: row.id, taskId: row.task_id, completedAt: row.completed_at, satisfiedDue: row.satisfied_due });
  }
  return { found, missing };
}

/**
 * The reminder rows of the replica feed (32-SS5, Milestone 1016, PD-248): what `POST /replica/entities` answers for the kind `reminder`. A row that exists AND whose item is live (not trashed) and one a replica may
 * hold (the caller's `replicable`, which a vault id never satisfies) is returned; a deleted row, an unknown id, a trashed or foreign item is `missing`, which tells the replica to drop its copy.
 */
export function loadReminders(db: Db, ids: readonly string[], replicable: (itemId: string) => boolean): { found: SaveSphereReminder[]; missing: string[] } {
  const stmt = db.prepare('SELECT r.id AS id, r.item_id AS item_id, r.kind AS kind, r.at AS at, r.state AS state, r.snoozed_until AS snoozed_until, r.updated_at AS updated_at FROM reminders r JOIN items i ON i.id = r.item_id WHERE r.id = ? AND i.trashed_at IS NULL');
  const found: SaveSphereReminder[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const row = stmt.get(id) as { id: string; item_id: string; kind: SaveSphereReminder['kind']; at: string; state: SaveSphereReminder['state']; snoozed_until: string | null; updated_at: string } | undefined;
    if (row === undefined || !replicable(row.item_id)) missing.push(id);
    else found.push({ id: row.id, itemId: row.item_id, kind: row.kind, at: row.at, state: row.state, snoozedUntil: row.snoozed_until, updatedAt: row.updated_at });
  }
  return { found, missing };
}

const json = <T>(text: string, fallback: T): T => {
  try { return JSON.parse(text) as T; } catch { return fallback; }
};

export function loadStructureEntities(db: Db, refs: StructureRefs, replicable: (itemId: string) => boolean): StructureEntities {
  const out: StructureEntities = { itemTypes: [], propertyDefs: [], itemProperties: [], views: [], savedSearches: [], missing: [] };

  const typeStmt = db.prepare(`SELECT ${TYPE_COLUMNS} FROM item_types WHERE id = ?`);
  for (const id of refs['item-type']) {
    const row = typeStmt.get(id) as Parameters<typeof toTypeRecord>[0] | undefined;
    if (row === undefined) out.missing.push({ kind: 'item-type', id }); else out.itemTypes.push(toTypeRecord(row));
  }

  const defStmt = db.prepare(`SELECT ${DEF_COLUMNS} FROM property_defs WHERE id = ?`);
  for (const id of refs['property-def']) {
    const row = defStmt.get(id) as Parameters<typeof toDefRecord>[0] | undefined;
    if (row === undefined) out.missing.push({ kind: 'property-def', id }); else out.propertyDefs.push(toDefRecord(row));
  }

  for (const id of refs['item-property']) {
    const key = parseItemPropertyKey(id);
    const def = key === null ? undefined : loadDef(db, key.propertyId);
    const stored = key === null || def === undefined || def.deletedAt !== null || !isPropertyKind(def.kind) || !replicable(key.itemId) ? undefined : readStoredValue(db, key.itemId, key.propertyId, def.kind);
    if (key === null || stored === undefined) out.missing.push({ kind: 'item-property', id });
    else out.itemProperties.push({ itemId: key.itemId, propertyId: key.propertyId, value: stored.value, base: stored.base, revision: stored.revision, updatedAt: stored.updatedAt });
  }

  const viewStmt = db.prepare('SELECT id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of FROM views WHERE id = ?');
  for (const id of refs.view) {
    const row = viewStmt.get(id) as ViewRow | undefined;
    if (row === undefined) { out.missing.push({ kind: 'view', id }); continue; }
    out.views.push({
      id: row.id, name: row.name, kind: row.kind as ViewRecord['kind'], source: sanitizeStoredSource(json<unknown>(row.source, null)), query: sanitizeStoredQuery(json<unknown>(row.query, null)), visibleProperties: sanitizeStoredVisible(json<unknown>(row.visible_properties, null)),
      pageSize: row.page_size, position: row.position, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at, deletedAt: row.deleted_at, needsReview: row.needs_review === 1, conflictOf: row.conflict_of,
    });
  }

  const searchStmt = db.prepare('SELECT id, name, query, smart_collection_of, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of FROM saved_searches WHERE id = ?');
  for (const id of refs['saved-search']) {
    const row = searchStmt.get(id) as SearchRow | undefined;
    if (row === undefined) { out.missing.push({ kind: 'saved-search', id }); continue; }
    out.savedSearches.push({
      id: row.id, name: row.name, query: sanitizeStoredQuery(json<unknown>(row.query, null)), smartCollectionOf: row.smart_collection_of, position: row.position, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at,
      deletedAt: row.deleted_at, needsReview: row.needs_review === 1, conflictOf: row.conflict_of,
    });
  }
  return out;
}
