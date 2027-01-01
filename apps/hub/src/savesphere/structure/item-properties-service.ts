import {
  PROPERTY_WRITES_PER_REQUEST_MAX, RECURRENCE_PROPERTY_ID, createPropertyRecord, isComputedPropertyKind, mergePropertyValue, planSourceMetaPromotion, propertyValuesEqual, setPropertyKey, validatePropertyValue, validateRecurrenceValue,
} from '@dude-devtools/savesphere';
import type { ItemPropertyValue, PropertyDefRecord, PropertyKind, PropertyMergeConflict } from '@dude-devtools/savesphere';
import { announceBuiltinProperties } from './builtin-seed.js';
import { mergeText3 } from '@dude-devtools/sync';
import { appendFeed } from '../change-feed.js';
import { SYSTEM_ACTOR, SaveSphereError, auditEvent, commit, deviceIdOf, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { bumpItem } from '../memberships.js';
import { rebuildPropertyPassages } from './property-index.js';
import { syncPropertyLinks } from './relations.js';
import { clearedAt, clearedRevision, stampCleared, deleteValueRow, feedItemProperty, itemRow, loadLiveDefs, putValueRow, readStoredValue, typeRowOfItem } from './store.js';

/**
 * One item's property values (32-SS5, Milestone 1007, PD-244). The write path every client uses: a value is validated with `validatePropertyValue` (the ONE validator of the Hub route, the replica apply, an import and
 * the `source_meta` promotion), stored by property ID in the typed columns of `item_properties`, written to the change feed as a FIELD-LEVEL `item-property` row and moves the item's revision and `updated_at` exactly as a
 * metadata edit does (one `item` feed row per request). A computed property (formula, rollup) is refused: it is never stored. A vault item has no `items` row, so it answers `not-found` like every other item route.
 *
 * A change names the revision of the value the editor saw (`basedOnRevision`, 0: none). At the current revision it applies as written. At an older one it is merged three ways with `mergePropertyValue` against the
 * editor's `base` (absent: the row's stored base): a multi-select or relation value is an ADD-WINS set, a text value is merged HERE with `mergeText3` (the Hub owns the order, a replica adopts the result), everything
 * else is last-writer-wins with a `conflict` marker naming the value that lost. All changes of a request commit together or not at all, and a request names a property at most once.
 *
 * The recurrence rule of a task (`builtin:task:recurrence`, Milestone 1016, PD-248) is a text property the Hub additionally checks with the portable `validateRecurrenceValue` (a typed `invalid-value` refusal naming
 * the closed error code), on a direct write and on a merged one alike. A write that moves a task's `due` or `status` re-derives the task's reminders in the same transaction (`hooks.afterTaskChange`).
 *
 * A relation value keeps its `property` links (`relations.ts`), and the item's property passages are rebuilt (`property-index.ts`), in the same transaction. Audit rows carry ids and counts only.
 */
export interface PropertyChangeInput {
  propertyId: string;
  /** The new value; null clears it. */
  value: unknown;
  basedOnRevision: number;
  /** The value the editor saw (absent: the row's stored base). */
  base?: unknown;
  /** When the edit was made on its device (ISO-8601 UTC); defaults to now, and is never later than now. */
  at?: string;
}

export type PropertyWriteStatus = 'applied' | 'merged' | 'unchanged' | 'cleared';

export interface PropertyWriteResult {
  propertyId: string;
  status: PropertyWriteStatus;
  value: ItemPropertyValue | null;
  revision: number;
  updatedAt: string | null;
  conflict: PropertyMergeConflict | null;
}

export interface PropertyWriteResponse { itemId: string; results: PropertyWriteResult[]; linksChanged: number }

export interface ItemPropertiesView {
  itemId: string;
  typeId: string;
  values: Array<{ propertyId: string; value: ItemPropertyValue; revision: number; updatedAt: string }>;
  sourceMeta: { entries: Record<string, unknown>; promotedKeys: string[] } | null;
}

export interface PromotionResult { scanned: number; promoted: number; next: string | null }

export interface ItemPropertiesService {
  /** The stored values of the item's type, the read-only `source_meta` block, and (for a live item) a first on-demand promotion of the keys that match a property. */
  get(itemId: string): ItemPropertiesView;
  write(itemId: string, changes: readonly PropertyChangeInput[], actor: SaveSphereActor): PropertyWriteResponse;
  /** What setting (or, with null, clearing) one property on a selection would change. Reads only. */
  previewBulkSet(propertyId: string, value: unknown, itemIds: readonly string[]): BulkSetPreview;
  /** Copies the `source_meta` keys that match a property of the item's type into properties (idempotent; never deletes `source_meta`). Returns the values written. */
  promoteItem(itemId: string): number;
  /** The queue job's step: promotes the items of one type, at most `limit` per call, after the id `after`. `next` is where to continue (null: done). */
  promoteType(typeId: string, options?: { limit?: number; after?: string }): PromotionResult;
}

const TASK_STATUS_PROPERTY_ID = 'builtin:task:status';
const TASK_DUE_PROPERTY_ID = 'builtin:task:due';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function parseSourceMeta(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface BulkSetPreview {
  total: number;
  changes: Array<{ itemId: string; basedOnRevision: number; base: ItemPropertyValue | null }>;
  unchanged: number;
  overwrites: number;
  unreadable: Array<{ itemId: string; message: string }>;
}

export interface ItemPropertiesHooks {
  /** Called after a request that changed a value has committed (the materialized computed columns drain their maintenance queue, `computed-columns.ts`). A failure never fails the write that was already saved. */
  afterWrite?: () => void;
  /** Called INSIDE the write's transaction after a request changed a value of a task's `status` or `due` (Milestone 1016: the reminders of the task are re-derived). */
  afterTaskChange?: (taskId: string, at: number, deviceId: string | null) => void;
}

export function createItemPropertiesService(ctx: SaveSphereContext, hooks: ItemPropertiesHooks = {}): ItemPropertiesService {
  const { db } = ctx;

  const requireItem = (itemId: string): NonNullable<ReturnType<typeof itemRow>> => {
    const item = itemRow(db, itemId);
    if (item === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
    return item;
  };

  function write(itemId: string, changes: readonly PropertyChangeInput[], actor: SaveSphereActor): PropertyWriteResponse {
    if (changes.length === 0 || changes.length > PROPERTY_WRITES_PER_REQUEST_MAX) throw new SaveSphereError('invalid', `Send 1 to ${PROPERTY_WRITES_PER_REQUEST_MAX} property changes.`);
    if (new Set(changes.map((change) => change.propertyId)).size !== changes.length) throw new SaveSphereError('invalid', 'A request names a property at most once.');
    for (const change of changes) {
      if (!Number.isSafeInteger(change.basedOnRevision) || change.basedOnRevision < 0) throw new SaveSphereError('invalid', 'basedOnRevision must be a non-negative integer.');
      if (change.at !== undefined && (typeof change.at !== 'string' || change.at.length > 40 || Number.isNaN(Date.parse(change.at)))) throw new SaveSphereError('invalid', 'The edit time is not a valid date.');
    }
    const deviceId = deviceIdOf(actor);
    const response = commit(ctx, () => {
      const item = requireItem(itemId);
      const defs = new Map(loadLiveDefs(db, item.typeRowId).map((def) => [def.id, def]));
      const typeRow = typeRowOfItem(db);
      const now = ctx.now();
      // A value on an item of a built-in type is the first thing a replica needs that type's seeded definitions for (Milestone 1009): announce them in this transaction.
      announceBuiltinProperties(db, item.typeRowId, now);
      const results: PropertyWriteResult[] = [];
      let linksChanged = 0;
      let changed = 0;
      let taskTimingChanged = false;

      for (const change of changes) {
        const def = defs.get(change.propertyId);
        if (def === undefined) throw new SaveSphereError('unknown-property', 'That property is not defined on the type of this item.');
        if (isComputedPropertyKind(def.kind)) throw new SaveSphereError('computed-property', `"${def.name}" is computed: it has no stored value to write.`);
        const kind = def.kind as PropertyKind;

        let incoming: ItemPropertyValue | null = null;
        if (change.value !== null) {
          const checked = validatePropertyValue(def, change.value, { typeRowOfItem: typeRow });
          if (!checked.ok) throw new SaveSphereError('invalid-value', `The value of "${def.name}" is not valid (${checked.code}): ${checked.message}`);
          if (def.id === RECURRENCE_PROPERTY_ID) {
            const rule = validateRecurrenceValue(checked.value);
            if (!rule.ok) throw new SaveSphereError('invalid-value', `The value of "${def.name}" is not valid (recurrence-${rule.code}): that is not a recurrence rule this app understands.`);
          }
          if (kind === 'relation' && Array.isArray(checked.value) && checked.value.includes(itemId)) throw new SaveSphereError('invalid-value', `The value of "${def.name}" is not valid (self-relation): an item cannot relate to itself.`);
          incoming = checked.value;
        }
        const stored = readStoredValue(db, itemId, def.id, kind);
        const currentRevision = stored?.revision ?? clearedRevision(db, itemId, def.id);
        if (change.basedOnRevision > currentRevision) throw new SaveSphereError('invalid', 'basedOnRevision is newer than the value.');
        const editedAt = change.at === undefined ? now : Math.min(Date.parse(change.at), now);
        const stamp = iso(stored === undefined ? editedAt : Math.max(Date.parse(stored.updatedAt), editedAt));

        let target: ItemPropertyValue | null;
        let conflict: PropertyMergeConflict | null = null;
        const merging = change.basedOnRevision !== currentRevision;
        if (!merging) {
          target = incoming;
        } else {
          let base: ItemPropertyValue | null = stored?.base ?? null;
          if (change.base !== undefined) {
            const seen = change.base === null ? null : validatePropertyValue(def, change.base);
            base = seen === null ? null : seen.ok ? seen.value : base;
          }
          const outcome = mergePropertyValue(
            kind, base,
            { value: stored?.value ?? null, updatedAt: stored?.updatedAt ?? clearedAt(db, itemId, def.id), revision: currentRevision, ...(stored?.deviceId == null ? {} : { deviceId: stored.deviceId }) },
            { value: incoming, updatedAt: iso(editedAt), revision: change.basedOnRevision, ...(deviceId === null ? {} : { deviceId }) },
          );
          if (outcome.kind === 'needs-hub-merge') {
            target = mergeText3(typeof base === 'string' ? base : '', stored!.value as string, incoming as string);
          } else {
            target = outcome.value;
            conflict = outcome.conflict;
          }
          if (target !== null) {
            // A merged value is checked like any other (a merged text can pass the cap); one that no longer fits keeps the stored value and names the incoming one as lost.
            const again = validatePropertyValue(def, target);
            if (!again.ok || (def.id === RECURRENCE_PROPERTY_ID && !validateRecurrenceValue(again.value).ok)) {
              conflict = { reason: 'limit-exceeded', lost: incoming };
              target = stored?.value ?? null;
            } else target = again.value;
          }
        }

        if (propertyValuesEqual(target, stored?.value ?? null)) {
          results.push({ propertyId: def.id, status: 'unchanged', value: stored?.value ?? null, revision: stored?.revision ?? 0, updatedAt: stored?.updatedAt ?? null, conflict });
          continue;
        }
        const revision = currentRevision + 1;
        if (target === null) {
          deleteValueRow(db, itemId, def.id);
          feedItemProperty(db, itemId, def.id, 'delete', revision, now, deviceId);
          stampCleared(db, itemId, def.id, stamp);
          results.push({ propertyId: def.id, status: 'cleared', value: null, revision: 0, updatedAt: null, conflict });
        } else {
          putValueRow(db, { itemId, propertyId: def.id, kind, value: target, revision, base: target, updatedAt: stamp, deviceId });
          feedItemProperty(db, itemId, def.id, 'upsert', revision, now, deviceId);
          results.push({ propertyId: def.id, status: merging ? 'merged' : 'applied', value: target, revision, updatedAt: stamp, conflict });
        }
        if (def.id === TASK_STATUS_PROPERTY_ID || def.id === TASK_DUE_PROPERTY_ID) taskTimingChanged = true;
        if (kind === 'relation') linksChanged += syncPropertyLinks(ctx, itemId, def.id, target === null ? [] : (target as string[]), now, deviceId);
        changed += 1;
      }

      if (changed > 0) {
        const bumped = bumpItem(ctx, itemId, now);
        appendFeed(db, { kind: 'item', id: itemId, op: 'upsert', revision: bumped.revision, at: now, deviceId });
        rebuildPropertyPassages(db, itemId);
        if (taskTimingChanged && item.type === 'task') hooks.afterTaskChange?.(itemId, now, deviceId);
        auditEvent(ctx, { event: 'savesphere.item-updated', actor, at: now, dedupeKey: `item.updated:${itemId}:${bumped.revision}`, detail: { itemId, revision: bumped.revision, changed, properties: changed, linksChanged } });
      }
      return { itemId, results, linksChanged };
    });
    if (response.results.some((result) => result.status !== 'unchanged')) { try { hooks.afterWrite?.(); } catch { /* maintenance retries on the next evaluation */ } }
    return response;
  }

  function previewBulkSet(propertyId: string, value: unknown, itemIds: readonly string[]): BulkSetPreview {
    const typeRow = typeRowOfItem(db);
    const out: BulkSetPreview = { total: 0, changes: [], unchanged: 0, overwrites: 0, unreadable: [] };
    const defsOfType = new Map<string, ReturnType<typeof loadLiveDefs>>();
    for (const itemId of new Set(itemIds)) {
      out.total += 1;
      const refuse = (message: string): void => { out.unreadable.push({ itemId, message }); };
      const item = itemRow(db, itemId);
      if (item === undefined) { refuse('That item does not exist.'); continue; }
      let defs = defsOfType.get(item.typeRowId);
      if (defs === undefined) { defs = loadLiveDefs(db, item.typeRowId); defsOfType.set(item.typeRowId, defs); }
      const def = defs.find((candidate) => candidate.id === propertyId);
      if (def === undefined) { refuse('That property is not defined on the type of this item.'); continue; }
      if (isComputedPropertyKind(def.kind)) throw new SaveSphereError('computed-property', `"${def.name}" is computed: it has no stored value to write.`);
      let target: ItemPropertyValue | null = null;
      if (value !== null) {
        const checked = validatePropertyValue(def, value, { typeRowOfItem: typeRow });
        if (!checked.ok) throw new SaveSphereError('invalid-value', `The value of "${def.name}" is not valid (${checked.code}): ${checked.message}`);
        if (def.id === RECURRENCE_PROPERTY_ID && !validateRecurrenceValue(checked.value).ok) throw new SaveSphereError('invalid-value', `The value of "${def.name}" is not a recurrence rule this app understands.`);
        if (def.kind === 'relation' && Array.isArray(checked.value) && checked.value.includes(itemId)) { refuse('An item cannot relate to itself.'); continue; }
        target = checked.value;
      }
      const stored = readStoredValue(db, itemId, def.id, def.kind as PropertyKind);
      const base = stored?.value ?? null;
      if (propertyValuesEqual(target, base)) { out.unchanged += 1; continue; }
      out.changes.push({ itemId, basedOnRevision: stored?.revision ?? clearedRevision(db, itemId, def.id), base });
      if (base !== null) out.overwrites += 1;
    }
    return out;
  }

  /** The stored values of an item's live definitions, in definition order. */
  function valuesOf(itemId: string, defs: readonly PropertyDefRecord[]): ItemPropertiesView['values'] {
    const out: ItemPropertiesView['values'] = [];
    for (const def of defs) {
      if (isComputedPropertyKind(def.kind)) continue;
      const stored = readStoredValue(db, itemId, def.id, def.kind as PropertyKind);
      if (stored !== undefined) out.push({ propertyId: def.id, value: stored.value, revision: stored.revision, updatedAt: stored.updatedAt });
    }
    return out;
  }

  const existingRecord = (values: ItemPropertiesView['values']): Record<string, ItemPropertyValue> => {
    const record: Record<string, ItemPropertyValue> = createPropertyRecord();
    for (const entry of values) setPropertyKey(record, entry.propertyId, entry.value);
    return record;
  };

  function promoteItem(itemId: string): number {
    const item = itemRow(db, itemId);
    if (item === undefined || item.trashed || item.sourceMeta === null) return 0;
    const meta = parseSourceMeta(item.sourceMeta);
    if (meta === null) return 0;
    const defs = loadLiveDefs(db, item.typeRowId);
    if (defs.length === 0) return 0;
    const plan = planSourceMetaPromotion(defs, meta, existingRecord(valuesOf(itemId, defs)));
    // A value the owner cleared (its tombstone) is never promoted again: the job is one-time, not a standing overwrite.
    const fresh = plan.properties.filter((entry) => clearedRevision(db, itemId, entry.propertyId) === 0);
    if (fresh.length === 0) return 0;
    const response = write(itemId, fresh.map((entry) => ({ propertyId: entry.propertyId, value: entry.value, basedOnRevision: 0 })), SYSTEM_ACTOR);
    return response.results.filter((result) => result.status === 'applied').length;
  }

  return {
    get(itemId) {
      const item = requireItem(itemId);
      if (!item.trashed && item.sourceMeta !== null) promoteItem(itemId);
      const defs = loadLiveDefs(db, item.typeRowId);
      const values = valuesOf(itemId, defs);
      const meta = parseSourceMeta(item.sourceMeta);
      const sourceMeta = meta === null ? null : (() => {
        const plan = planSourceMetaPromotion(defs, meta, existingRecord(values));
        // A key whose property the owner cleared is not promoted again, so its value is still only here: it stays in the read-only block.
        const cleared = new Set(plan.properties.filter((entry) => clearedRevision(db, itemId, entry.propertyId) > 0).map((entry) => entry.key));
        for (const key of cleared) setPropertyKey(plan.remaining, key, Object.getOwnPropertyDescriptor(meta, key)?.value as unknown);
        return { entries: plan.remaining, promotedKeys: plan.promotedKeys.filter((key) => !cleared.has(key)) };
      })();
      return { itemId, typeId: item.typeRowId, values, sourceMeta };
    },

    write,
    previewBulkSet,
    promoteItem,

    promoteType(typeId, options = {}) {
      const limit = Math.min(Math.max(Math.trunc(options.limit ?? 200), 1), 1000);
      const builtin = typeId.startsWith('builtin:');
      const scope = builtin ? 'type = ? AND type_id IS NULL' : 'type_id = ?';
      const kind = builtin ? typeId.slice('builtin:'.length) : typeId;
      const rows = db.prepare(`SELECT id FROM items WHERE ${scope} AND source_meta IS NOT NULL AND trashed_at IS NULL AND id > ? ORDER BY id LIMIT ?`).all(kind, options.after ?? '', limit) as unknown as Array<{ id: string }>;
      let promoted = 0;
      for (const { id } of rows) promoted += promoteItem(id);
      return { scanned: rows.length, promoted, next: rows.length === limit ? rows[rows.length - 1]!.id : null };
    },
  };
}
