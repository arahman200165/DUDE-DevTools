import {
  builtinBodyTemplate, isItemId, isPropertyKind, planItemTypeDelete, planReorder, structureNameKey, validateItemTypeCreate, validateItemTypeUpdate, validatePropertyValue,
} from '@dude-devtools/savesphere';
import type { ItemTypeRecord, PropertyDefRecord, PropertyKind } from '@dude-devtools/savesphere';
import { SAVESPHERE_PROPERTIES_PER_TYPE_MAX, SAVESPHERE_TYPE_MOVE_MAX_ITEMS, SAVESPHERE_TYPES_REORDER_MAX } from '@dude-devtools/contracts/hub';
import { appendFeed } from '../change-feed.js';
import { SaveSphereError, auditEvent, commit, deviceIdOf, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { bumpItem } from '../memberships.js';
import { noteManualChange } from '../item-pins.js';
import { isUniqueViolation, structureError } from './issues.js';
import { rebuildPropertyPassages } from './property-index.js';
import { moveItemPropertyLinks, removePropertyLinks, syncPropertyLinks } from './relations.js';
import { loadStructureRevision, markStructureRevisionUndone, recordStructureRevision } from './revisions.js';
import type { TypeMoveLog } from './revisions.js';
import {
  TYPE_COLUMNS, clearedRevision, deleteValueRow, feedItemProperty, loadLiveDefs, loadType, putValueRow, readStoredValue, sha256Hex, toTypeRecord, typeRowOfItem,
} from './store.js';
import type { StoredValue } from './store.js';

/**
 * Owner-defined item types (32-SS5, Milestone 1007, PD-243). A type is an `item_types` row: the nine built-ins are seeded (`builtin:<kind>`, never deleted, base kind fixed, but they may be renamed, re-iconed, given a
 * template and a default notebook); an owner type is base kind `note`, at most 100, its name unique case-insensitively. Every change is one transaction that writes the row, its `item-type` feed row and its audit
 * row (`savesphere.type-*`, the type id and counts only: a name, a template or a value is never in an event).
 *
 * Deleting an owner type is a soft delete and is refused while ANY item (a trashed one included: the foreign key would refuse it too) still has the type (`type-has-items`, with the count). The items are moved first:
 * `planMove` and `applyMove` are the two steps of the previewed, confirmed bulk move (the route issues the single-use token over `plan.digest`). A move keeps the values whose property the target type also has (the
 * same ID, or the same name case-insensitively and the same kind, and a value the target definition accepts) and drops the rest, says so in its preview, and is ONE revision: `structure_revisions` keeps what it
 * replaced and `undoMove` puts it back. An item's base kind never changes, so a target of another base kind is refused with `type-immutable`.
 */
export interface TypeEntry extends ItemTypeRecord { itemCount: number; propertyCount: number }

export interface CreateTypeInput { id?: string; name: string; icon?: string; bodyTemplate?: string | null; defaultNotebookId?: string | null }
export interface UpdateTypeInput { name?: string; icon?: string; bodyTemplate?: string | null; defaultNotebookId?: string | null; baseKind?: string; basedOnRevision?: number }

export interface MoveSelection { fromTypeId: string; toTypeId: string; itemIds?: readonly string[] }

export interface MoveSummary {
  fromTypeId: string;
  toTypeId: string;
  items: number;
  eligibleTotal: number;
  truncated: boolean;
  valuesKept: number;
  valuesDropped: number;
  droppedProperties: Array<{ propertyId: string; name: string; values: number }>;
}

interface PlannedValue { stored: StoredValue; targetPropertyId: string | null; kind: PropertyKind }
interface PlannedItem { itemId: string; revision: number; values: PlannedValue[] }

export interface MovePlan {
  digest: string;
  selection: MoveSelection;
  summary: MoveSummary;
  items: PlannedItem[];
}

export interface MoveResult { moved: number; valuesKept: number; valuesDropped: number; remaining: number; revisionId: string }

export interface TypesService {
  list(options?: { includeDeleted?: boolean }): TypeEntry[];
  get(id: string): { type: TypeEntry; properties: PropertyDefRecord[] } | undefined;
  create(input: CreateTypeInput, actor: SaveSphereActor): TypeEntry;
  update(id: string, input: UpdateTypeInput, actor: SaveSphereActor): TypeEntry;
  /** Soft delete; refused for a built-in and for a type any item still has. Already deleted: returned as it is. */
  delete(id: string, actor: SaveSphereActor): TypeEntry;
  reorder(orderedIds: readonly string[], actor: SaveSphereActor): TypeEntry[];
  /** Step one of the move: nothing is written. */
  planMove(selection: MoveSelection): MovePlan;
  /** Step two: re-plans inside the transaction and applies only when the digest still matches (`stale-plan`). */
  applyMove(selection: MoveSelection, digest: string, actor: SaveSphereActor): MoveResult;
  /** Puts a move back: the items return to the source type and the values they lost return, as one revision. */
  undoMove(revisionId: string, actor: SaveSphereActor): { restored: number; skipped: number };
}

/** The SQL that selects the items of a type row: an owner type by `type_id`, a built-in by its base kind with no `type_id`. */
const membership = (type: Pick<ItemTypeRecord, 'id' | 'builtin' | 'baseKind'>): { sql: string; params: string[] } =>
  type.builtin ? { sql: 'i.type = ? AND i.type_id IS NULL', params: [type.baseKind] } : { sql: 'i.type_id = ?', params: [type.id] };

export function createTypesService(ctx: SaveSphereContext): TypesService {
  const { db } = ctx;

  const requireLive = (id: string): ItemTypeRecord => {
    const type = loadType(db, id);
    if (type === undefined || type.deletedAt !== null) throw new SaveSphereError('not-found', 'That type does not exist.');
    return type;
  };

  const countsOf = (): { items: Map<string, number>; properties: Map<string, number> } => {
    const items = new Map<string, number>();
    for (const row of db.prepare("SELECT COALESCE(type_id, 'builtin:' || type) AS tid, COUNT(*) AS n FROM items WHERE trashed_at IS NULL GROUP BY tid").all() as unknown as Array<{ tid: string; n: number }>) items.set(row.tid, row.n);
    const properties = new Map<string, number>();
    for (const row of db.prepare('SELECT type_id AS tid, COUNT(*) AS n FROM property_defs WHERE deleted_at IS NULL AND conflict_of IS NULL GROUP BY type_id').all() as unknown as Array<{ tid: string; n: number }>) properties.set(row.tid, row.n);
    return { items, properties };
  };

  /** A built-in row with no template of its own reports the built-in one (Milestone 1009: the row stays null, so a replica that seeds it needs nothing; an owner's own template, even whitespace, wins). */
  const entryOf = (type: ItemTypeRecord, counts = countsOf()): TypeEntry => ({ ...type, bodyTemplate: type.bodyTemplate ?? (type.builtin ? builtinBodyTemplate(type.id) : null), itemCount: counts.items.get(type.id) ?? 0, propertyCount: counts.properties.get(type.id) ?? 0 });
  const allRows = (): ItemTypeRecord[] => (db.prepare(`SELECT ${TYPE_COLUMNS} FROM item_types ORDER BY position, id`).all() as unknown as Parameters<typeof toTypeRecord>[0][]).map(toTypeRecord);

  function touchType(type: ItemTypeRecord, sets: string, params: Array<string | number | null>, actor: SaveSphereActor, at: number): number {
    const revision = type.revision + 1;
    db.prepare(`UPDATE item_types SET ${sets}, revision = ?, updated_at = ? WHERE id = ?`).run(...params, revision, iso(at), type.id);
    appendFeed(db, { kind: 'item-type', id: type.id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
    return revision;
  }

  function requireNotebook(id: string | null | undefined): void {
    if (id === undefined || id === null) return;
    if (db.prepare('SELECT 1 AS x FROM collections WHERE id = ?').get(id) === undefined) throw new SaveSphereError('not-found', 'The default notebook does not exist.');
  }

  // ---- The move ----------------------------------------------------------------------------------------------------------------------------------

  function planMove(selection: MoveSelection): MovePlan {
    if (selection.fromTypeId === selection.toTypeId) throw new SaveSphereError('invalid', 'Choose a different type to move the items to.');
    const from = requireLive(selection.fromTypeId);
    const to = requireLive(selection.toTypeId);
    if (from.baseKind !== to.baseKind) throw new SaveSphereError('type-immutable', 'An item keeps its base kind: it can move only to a type of the same base kind.');
    const scope = membership(from);
    let rows: Array<{ id: string; revision: number }>;
    let eligibleTotal: number;
    if (selection.itemIds === undefined) {
      eligibleTotal = (db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE ${scope.sql} AND i.trashed_at IS NULL`).get(...scope.params) as { n: number }).n;
      rows = db.prepare(`SELECT i.id, i.revision FROM items i WHERE ${scope.sql} AND i.trashed_at IS NULL ORDER BY i.id LIMIT ${SAVESPHERE_TYPE_MOVE_MAX_ITEMS}`).all(...scope.params) as unknown as typeof rows;
    } else {
      const ids = [...new Set(selection.itemIds)];
      if (ids.length === 0 || ids.length > SAVESPHERE_TYPE_MOVE_MAX_ITEMS || !ids.every(isItemId)) throw new SaveSphereError('invalid', `Name 1 to ${SAVESPHERE_TYPE_MOVE_MAX_ITEMS} items.`);
      const found = db.prepare(`SELECT i.id, i.revision FROM items i WHERE ${scope.sql} AND i.trashed_at IS NULL AND i.id IN (${ids.map(() => '?').join(', ')}) ORDER BY i.id`).all(...scope.params, ...ids) as unknown as typeof rows;
      if (found.length !== ids.length) throw new SaveSphereError('invalid', 'An item is not a live item of the source type.');
      rows = found;
      eligibleTotal = (db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE ${scope.sql} AND i.trashed_at IS NULL`).get(...scope.params) as { n: number }).n;
    }

    const fromDefs = loadLiveDefs(db, from.id).filter((def) => isPropertyKind(def.kind));
    const toDefs = loadLiveDefs(db, to.id);
    const target = (def: PropertyDefRecord): PropertyDefRecord | undefined =>
      toDefs.find((candidate) => candidate.id === def.id) ?? toDefs.find((candidate) => candidate.kind === def.kind && structureNameKey(candidate.name) === structureNameKey(def.name));
    const typeRow = typeRowOfItem(db);
    const dropped = new Map<string, { name: string; values: number }>();
    let kept = 0;
    let droppedTotal = 0;
    const planned: PlannedItem[] = rows.map((row) => {
      const values: PlannedValue[] = [];
      for (const def of fromDefs) {
        if (!isPropertyKind(def.kind)) continue;
        const stored = readStoredValue(db, row.id, def.id, def.kind);
        if (stored === undefined) continue;
        const into = target(def);
        const accepted = into === undefined ? undefined : validatePropertyValue(into, stored.value, { typeRowOfItem: typeRow });
        if (into !== undefined && accepted !== undefined && accepted.ok) {
          values.push({ stored: { ...stored, value: accepted.value }, targetPropertyId: into.id, kind: def.kind });
          kept += 1;
        } else {
          values.push({ stored, targetPropertyId: null, kind: def.kind });
          droppedTotal += 1;
          const entry = dropped.get(def.id) ?? { name: def.name, values: 0 };
          entry.values += 1;
          dropped.set(def.id, entry);
        }
      }
      return { itemId: row.id, revision: row.revision, values };
    });
    const summary: MoveSummary = {
      fromTypeId: from.id,
      toTypeId: to.id,
      items: planned.length,
      eligibleTotal,
      truncated: selection.itemIds === undefined && eligibleTotal > planned.length,
      valuesKept: kept,
      valuesDropped: droppedTotal,
      droppedProperties: [...dropped].slice(0, SAVESPHERE_PROPERTIES_PER_TYPE_MAX).map(([propertyId, entry]) => ({ propertyId, name: entry.name, values: entry.values })),
    };
    const digest = sha256Hex(JSON.stringify({ from: from.id, to: to.id, fromRevision: from.revision, toRevision: to.revision, items: planned.map((p) => [p.itemId, p.revision, p.values.map((v) => [v.stored.propertyId, v.stored.revision, v.targetPropertyId])]) }));
    return { digest, selection, summary, items: planned };
  }

  function applyMove(selection: MoveSelection, digest: string, actor: SaveSphereActor): MoveResult {
    return commit(ctx, () => {
      const plan = planMove(selection);
      if (plan.digest !== digest) throw new SaveSphereError('stale-plan', 'The items changed since the preview. Preview the move again.');
      const to = requireLive(selection.toTypeId);
      const at = ctx.now();
      const stamp = iso(at);
      const deviceId = deviceIdOf(actor);
      const log: TypeMoveLog = { fromTypeId: selection.fromTypeId, toTypeId: selection.toTypeId, items: [] };
      for (const item of plan.items) {
        const bumped = bumpItem(ctx, item.itemId, at);
        db.prepare('UPDATE items SET type_id = ? WHERE id = ?').run(to.builtin ? null : to.id, item.itemId);
        const logged: TypeMoveLog['items'][number] = { itemId: item.itemId, values: [], moved: [] };
        for (const entry of item.values) {
          const old = entry.stored;
          logged.values.push({ propertyId: old.propertyId, value: old.value, base: old.base, revision: old.revision, updatedAt: old.updatedAt });
          deleteValueRow(db, item.itemId, old.propertyId);
          feedItemProperty(db, item.itemId, old.propertyId, 'delete', old.revision + 1, at, deviceId);
          if (entry.targetPropertyId === null) {
            if (entry.kind === 'relation') syncPropertyLinks(ctx, item.itemId, old.propertyId, [], at, deviceId);
            continue;
          }
          const revision = Math.max(old.revision, clearedRevision(db, item.itemId, entry.targetPropertyId)) + 1;
          putValueRow(db, { itemId: item.itemId, propertyId: entry.targetPropertyId, kind: entry.kind, value: old.value, revision, base: entry.stored.value, updatedAt: stamp, deviceId });
          feedItemProperty(db, item.itemId, entry.targetPropertyId, 'upsert', revision, at, deviceId);
          logged.moved.push({ from: old.propertyId, to: entry.targetPropertyId });
          if (entry.kind === 'relation') moveItemPropertyLinks(ctx, item.itemId, old.propertyId, entry.targetPropertyId, at, deviceId);
        }
        appendFeed(db, { kind: 'item', id: item.itemId, op: 'upsert', revision: bumped.revision, at, deviceId });
        noteManualChange(ctx, item.itemId, actor, ['type'], at); // the owner's own move pins the type (Milestone 1032, PD-257); the AI's and the system's never do
        rebuildPropertyPassages(db, item.itemId);
        log.items.push(logged);
      }
      const revisionId = recordStructureRevision(ctx, 'type-move', selection.fromTypeId, plan.items.length, log, at);
      auditEvent(ctx, {
        event: 'savesphere.item-updated', actor, at, dedupeKey: `item.updated:type-move:${revisionId}`,
        detail: { fromTypeId: selection.fromTypeId, toTypeId: selection.toTypeId, items: plan.items.length, valuesKept: plan.summary.valuesKept, valuesDropped: plan.summary.valuesDropped },
      });
      const scope = membership(requireLive(selection.fromTypeId));
      const remaining = (db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE ${scope.sql} AND i.trashed_at IS NULL`).get(...scope.params) as { n: number }).n;
      return { moved: plan.items.length, valuesKept: plan.summary.valuesKept, valuesDropped: plan.summary.valuesDropped, remaining, revisionId };
    });
  }

  function undoMove(revisionId: string, actor: SaveSphereActor): { restored: number; skipped: number } {
    return commit(ctx, () => {
      const revision = loadStructureRevision<TypeMoveLog>(ctx, revisionId, 'type-move');
      if (revision.undoneAt !== null) throw new SaveSphereError('invalid', 'That move was already undone.');
      const { fromTypeId, toTypeId, items } = revision.payload;
      const from = requireLive(fromTypeId);
      const to = requireLive(toTypeId);
      const at = ctx.now();
      const stamp = iso(at);
      const deviceId = deviceIdOf(actor);
      let restored = 0;
      let skipped = 0;
      for (const logged of items) {
        const row = db.prepare('SELECT type, type_id, trashed_at FROM items WHERE id = ?').get(logged.itemId) as { type: string; type_id: string | null; trashed_at: string | null } | undefined;
        // An item that has since moved again, or been purged, is left alone: the undo restores what it can prove it replaced.
        if (row === undefined || (to.builtin ? row.type_id !== null : row.type_id !== to.id) || row.trashed_at !== null) { skipped += 1; continue; }
        const bumped = bumpItem(ctx, logged.itemId, at);
        db.prepare('UPDATE items SET type_id = ? WHERE id = ?').run(from.builtin ? null : from.id, logged.itemId);
        const moved = new Map(logged.moved.map((m) => [m.from, m.to]));
        for (const value of logged.values) {
          const into = moved.get(value.propertyId);
          const def = db.prepare('SELECT kind FROM property_defs WHERE id = ?').get(value.propertyId) as { kind: string } | undefined;
          if (into !== undefined) {
            const current = db.prepare('SELECT 1 AS x FROM item_properties WHERE item_id = ? AND property_id = ?').get(logged.itemId, into);
            if (current !== undefined) { deleteValueRow(db, logged.itemId, into); feedItemProperty(db, logged.itemId, into, 'delete', clearedRevision(db, logged.itemId, into) + 1, at, deviceId); }
          }
          if (def === undefined || !isPropertyKind(def.kind)) continue;
          const revisionNow = Math.max(value.revision, clearedRevision(db, logged.itemId, value.propertyId)) + 1;
          putValueRow(db, { itemId: logged.itemId, propertyId: value.propertyId, kind: def.kind, value: value.value, revision: revisionNow, base: value.base, updatedAt: value.updatedAt, deviceId });
          feedItemProperty(db, logged.itemId, value.propertyId, 'upsert', revisionNow, at, deviceId);
          if (def.kind === 'relation' && Array.isArray(value.value)) {
            syncPropertyLinks(ctx, logged.itemId, value.propertyId, value.value, at, deviceId);
            if (into !== undefined) syncPropertyLinks(ctx, logged.itemId, into, [], at, deviceId);
          }
        }
        appendFeed(db, { kind: 'item', id: logged.itemId, op: 'upsert', revision: bumped.revision, at, deviceId });
        rebuildPropertyPassages(db, logged.itemId);
        restored += 1;
      }
      markStructureRevisionUndone(ctx, revisionId, at);
      auditEvent(ctx, { event: 'savesphere.item-updated', actor, at, dedupeKey: `item.updated:type-move-undo:${revisionId}`, detail: { fromTypeId: toTypeId, toTypeId: fromTypeId, items: restored, skipped } });
      return { restored, skipped };
    });
  }

  const list = (options: { includeDeleted?: boolean } = {}): TypeEntry[] => {
    const counts = countsOf();
    return allRows().filter((type) => options.includeDeleted === true || type.deletedAt === null).map((type) => entryOf(type, counts));
  };

  return {
    list,

    get(id) {
      const type = loadType(db, id);
      if (type === undefined) return undefined;
      return { type: entryOf(type), properties: loadLiveDefs(db, id) };
    },

    create(input, actor) {
      if (input.id !== undefined && !isItemId(input.id)) throw new SaveSphereError('invalid', 'The type id must be a UUIDv7.');
      return commit(ctx, () => {
        if (input.id !== undefined) {
          const same = loadType(db, input.id);
          if (same !== undefined) return entryOf(same);
        }
        const existing = allRows();
        const checked = validateItemTypeCreate(input, { existing });
        if (!checked.ok) throw structureError(checked.issues);
        requireNotebook(checked.value.defaultNotebookId);
        const at = ctx.now();
        const stamp = iso(at);
        const id = input.id ?? ctx.newId();
        const position = existing.reduce((max, type) => Math.max(max, type.position), -1) + 1;
        try {
          db.prepare(
            `INSERT INTO item_types(id, name, icon, base_kind, body_template, default_notebook_id, builtin, position, revision, created_at, updated_at)
             VALUES(?, ?, ?, 'note', ?, ?, 0, ?, 1, ?, ?)`,
          ).run(id, checked.value.name, checked.value.icon, checked.value.bodyTemplate, checked.value.defaultNotebookId, position, stamp, stamp);
        } catch (error) {
          if (isUniqueViolation(error)) throw new SaveSphereError('name-taken', 'A type with this name already exists.');
          throw error;
        }
        appendFeed(db, { kind: 'item-type', id, op: 'upsert', revision: 1, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.type-created', actor, at, dedupeKey: `type.created:${id}`, detail: { typeId: id } });
        return entryOf(loadType(db, id)!);
      });
    },

    update(id, input, actor) {
      return commit(ctx, () => {
        const type = requireLive(id);
        if (input.basedOnRevision !== undefined && input.basedOnRevision > type.revision) throw new SaveSphereError('invalid', 'basedOnRevision is newer than the type.');
        const checked = validateItemTypeUpdate(type, input, { existing: allRows() });
        if (!checked.ok) throw structureError(checked.issues);
        const value = checked.value;
        requireNotebook(value.defaultNotebookId);
        // Field by field (PD-243): a stale edit applies the fields it names and leaves every other field as it is now.
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        let changed = 0;
        const assign = (column: string, next: string | null | undefined, current: string | null): void => {
          if (next === undefined || next === current) return;
          sets.push(`${column} = ?`);
          params.push(next);
          changed += 1;
        };
        assign('name', value.name, type.name);
        assign('icon', value.icon, type.icon);
        assign('body_template', value.bodyTemplate, type.bodyTemplate);
        assign('default_notebook_id', value.defaultNotebookId, type.defaultNotebookId);
        if (changed === 0) return entryOf(type);
        const at = ctx.now();
        let revision: number;
        try {
          revision = touchType(type, sets.join(', '), params, actor, at);
        } catch (error) {
          if (isUniqueViolation(error)) throw new SaveSphereError('name-taken', 'A type with this name already exists.');
          throw error;
        }
        auditEvent(ctx, { event: 'savesphere.type-updated', actor, at, dedupeKey: `type.updated:${id}:${revision}`, detail: { typeId: id, revision, changed } });
        return entryOf(loadType(db, id)!);
      });
    },

    delete(id, actor) {
      return commit(ctx, () => {
        const type = loadType(db, id);
        if (type === undefined) throw new SaveSphereError('not-found', 'That type does not exist.');
        if (type.deletedAt !== null) return entryOf(type);
        const total = (db.prepare('SELECT COUNT(*) AS n FROM items WHERE type_id = ?').get(id) as { n: number }).n;
        const verdict = planItemTypeDelete(type, total);
        if (!verdict.ok) {
          throw verdict.code === 'builtin-protected'
            ? new SaveSphereError('builtin-protected', 'A built-in type cannot be deleted.')
            : new SaveSphereError('type-has-items', `${verdict.itemCount} item${verdict.itemCount === 1 ? '' : 's'} still use this type. Move them to another type first.`);
        }
        const at = ctx.now();
        const revision = touchType(type, 'deleted_at = ?', [iso(at)], actor, at);
        auditEvent(ctx, { event: 'savesphere.type-deleted', actor, at, dedupeKey: `type.deleted:${id}:${revision}`, detail: { typeId: id, revision } });
        return entryOf(loadType(db, id)!);
      });
    },

    reorder(orderedIds, actor) {
      if (orderedIds.length > SAVESPHERE_TYPES_REORDER_MAX) throw new SaveSphereError('invalid', 'The order names too many types.');
      return commit(ctx, () => {
        const live = allRows().filter((type) => type.deletedAt === null);
        const planned = planReorder(live.map((type) => type.id), orderedIds);
        if (!planned.ok) throw structureError(planned.issues);
        const at = ctx.now();
        let changed = 0;
        planned.value.forEach((typeId, index) => {
          const type = live.find((candidate) => candidate.id === typeId)!;
          if (type.position === index) return;
          touchType(type, 'position = ?', [index], actor, at);
          changed += 1;
        });
        if (changed > 0) auditEvent(ctx, { event: 'savesphere.type-updated', actor, at, dedupeKey: `type.reordered:${ctx.newId()}`, detail: { changed } });
        return list();
      });
    },

    planMove,
    applyMove,
    undoMove,
  };
}
