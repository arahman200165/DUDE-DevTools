import {
  PROPERTY_CHANGE_SAMPLES_MAX, builtinRequiredOptionIds, isComputedPropertyKind, isItemId, isPropertyKind, planPropertyDefDelete, planPropertyKindChange, planReorder, removedOptionIds, validatePropertyDefCreate, validatePropertyDefUpdate,
} from '@dude-devtools/savesphere';
import type { ItemPropertyValue, PropertyChangeSample, PropertyConfig, PropertyDefKind, PropertyDefRecord, PropertyKind } from '@dude-devtools/savesphere';
import { SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION } from '@dude-devtools/contracts/hub';
import { appendFeed } from '../change-feed.js';
import { SaveSphereError, auditEvent, commit, deviceIdOf, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { bumpItem } from '../memberships.js';
import { assertDefinitionCompiles, brokenDependents } from './formula-check.js';
import { isUniqueViolation, structureError } from './issues.js';
import { rebuildPropertyPassages, rebuildPropertyPassagesFor } from './property-index.js';
import { removePropertyLinks, syncPropertyLinks } from './relations.js';
import { loadStructureRevision, markStructureRevisionUndone, recordStructureRevision } from './revisions.js';
import type { PropertyKindChangeLog } from './revisions.js';
import {
  DEF_COLUMNS, canonicalValueJson, clearedRevision, deleteValueRow, feedItemProperty, loadAllLiveDefs, loadDef, loadLiveDefs, loadType, putValueRow, readPropertyValues, readStoredValue, sha256Hex, toDefRecord,
  typeRowOfItem,
} from './store.js';
import type { StoredValue } from './store.js';

/**
 * Property definitions (32-SS5, Milestone 1007, PD-244, PD-245). A definition belongs to one type row and is keyed by a stable generated ID, never by name (a rename touches no value and no formula): at most 64 per type,
 * a name unique within the type case-insensitively, the ten kinds, a `config` closed per kind (`sanitizePropertyConfig`). Every change is one transaction that writes the row, its `property-def` feed row and its audit row
 * (`savesphere.property-defined` / `property-changed`: ids, kinds and counts only: a name, an option or a formula source is never in an event).
 *
 * A formula or rollup is checked by the formula engine before it is saved (`formula-check.ts`): a bad expression is `invalid-formula`, a cycle `cycle`. Deleting a property, and changing its kind, re-check the definitions
 * that read it: those that no longer compile are flagged `needs_review` and reported, never coerced. A delete is a soft delete (`deleted_at`): the values stay in `item_properties` but are no longer returned or indexed.
 *
 * A change of KIND is a migration, never a PATCH: `planKindChange` converts every stored value in memory (`planPropertyKindChange`: converted, lossy or dropped) and returns the plan with a digest; `applyKindChange`
 * re-plans inside the transaction, refuses a digest that moved (`stale-plan`) and applies the new kind and every converted value as ONE revision (`structure_revisions` keeps what it replaced; `undoKindChange` puts it
 * back). The route issues the single-use token over the digest.
 */
export interface CreatePropertyInput { id?: string; typeId: string; name: string; kind: PropertyDefKind; config?: unknown }
export interface UpdatePropertyInput { name?: string; config?: unknown; kind?: PropertyDefKind; basedOnRevision?: number }

export interface KindChangeSummary {
  action: string;
  propertyId: string;
  fromKind: PropertyDefKind;
  toKind: PropertyDefKind;
  config: PropertyConfig;
  total: number;
  convertible: number;
  lossy: number;
  dropped: number;
  noop: boolean;
  samples: PropertyChangeSample[];
}

export interface KindChangePlan {
  digest: string;
  summary: KindChangeSummary;
  /** The converted value of every stored value (null: removed). */
  changes: Array<{ itemId: string; value: ItemPropertyValue | null }>;
  def: PropertyDefRecord;
  config: PropertyConfig;
  toKind: PropertyDefKind;
}

export interface KindChangeResult { property: PropertyDefRecord; total: number; converted: number; lossy: number; dropped: number; revisionId: string | null }

export interface PropertiesService {
  list(typeId: string, options?: { includeDeleted?: boolean }): PropertyDefRecord[];
  get(id: string): PropertyDefRecord | undefined;
  create(input: CreatePropertyInput, actor: SaveSphereActor): PropertyDefRecord;
  update(id: string, input: UpdatePropertyInput, actor: SaveSphereActor): PropertyDefRecord;
  delete(id: string, actor: SaveSphereActor): { property: PropertyDefRecord; brokenDependents: Array<{ typeId: string; propertyId: string }> };
  reorder(typeId: string, orderedIds: readonly string[], actor: SaveSphereActor): PropertyDefRecord[];
  planKindChange(id: string, kind: PropertyDefKind, config?: unknown): KindChangePlan;
  applyKindChange(id: string, kind: PropertyDefKind, config: unknown, digest: string, actor: SaveSphereActor): KindChangeResult;
  undoKindChange(revisionId: string, actor: SaveSphereActor): { restored: number; skipped: number };
}

export interface PropertiesHooks {
  /** A definition of this type was created or renamed: a property it matches may now promote `source_meta` keys (the queue job of `promotion.ts`). Called after the commit. */
  definitionChanged?: (typeId: string) => void;
  /** Called after a definition was created, changed, deleted or had its kind changed or undone (the materialized computed columns reconcile against the definitions, `computed-columns.ts`). Never fails the change. */
  afterChange?: () => void;
}

export function createPropertiesService(ctx: SaveSphereContext, hooks: PropertiesHooks = {}): PropertiesService {
  const { db } = ctx;
  const changed = (): void => { try { hooks.afterChange?.(); } catch { /* the next reconcile repairs it */ } };

  const requireDef = (id: string): PropertyDefRecord => {
    const def = loadDef(db, id);
    if (def === undefined || def.deletedAt !== null) throw new SaveSphereError('not-found', 'That property does not exist.');
    return def;
  };

  function touchDef(def: PropertyDefRecord, sets: string, params: Array<string | number | null>, actor: SaveSphereActor, at: number): number {
    const revision = def.revision + 1;
    db.prepare(`UPDATE property_defs SET ${sets}, revision = ?, updated_at = ? WHERE id = ?`).run(...params, revision, iso(at), def.id);
    appendFeed(db, { kind: 'property-def', id: def.id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
    return revision;
  }

  /** Flags the definitions a change broke (`needs_review`, one revision each). */
  function flagBroken(list: ReadonlyArray<{ typeId: string; propertyId: string }>, actor: SaveSphereActor, at: number): void {
    for (const ref of list) {
      const dependent = loadDef(db, ref.propertyId);
      if (dependent === undefined || dependent.deletedAt !== null || dependent.needsReview) continue;
      touchDef(dependent, 'needs_review = 1', [], actor, at);
    }
  }

  function requireTarget(config: PropertyConfig, kind: PropertyDefKind): void {
    if (kind !== 'relation') return;
    const target = (config as { targetTypeId: string | null }).targetTypeId;
    if (target !== null && (loadType(db, target) === undefined || loadType(db, target)!.deletedAt !== null)) throw new SaveSphereError('invalid-config', 'The relation target type does not exist.');
  }

  /** A built-in select keeps the option ids it was seeded with (PD-247: the four task statuses): the owner may add options and rename them, never remove one. */
  function requireBuiltinOptions(def: PropertyDefRecord, config: PropertyConfig): void {
    const required = builtinRequiredOptionIds(def.id);
    if (required.length === 0) return;
    const kept = new Set(((config as { options?: Array<{ id: string }> }).options ?? []).map((option) => option.id));
    if (required.some((id) => !kept.has(id))) throw new SaveSphereError('builtin-protected', 'A built-in option cannot be removed.');
  }

  /** Strips removed select options from stored values: a select that holds a removed option is cleared, a multi-select loses it (and is cleared when empty). Returns the values changed. */
  function stripRemovedOptions(def: PropertyDefRecord, removed: readonly string[], actor: SaveSphereActor, at: number): number {
    if (removed.length === 0 || (def.kind !== 'select' && def.kind !== 'multi-select')) return 0;
    const gone = new Set(removed);
    const deviceId = deviceIdOf(actor);
    let changed = 0;
    for (const stored of readPropertyValues(db, def.id, def.kind)) {
      let next: ItemPropertyValue | null;
      if (typeof stored.value === 'string') next = gone.has(stored.value) ? null : stored.value;
      else if (Array.isArray(stored.value)) { const kept = stored.value.filter((id) => !gone.has(id)); next = kept.length === stored.value.length ? stored.value : kept.length === 0 ? null : kept; }
      else continue;
      if (next === stored.value) continue;
      const bumped = bumpItem(ctx, stored.itemId, at);
      if (next === null) {
        deleteValueRow(db, stored.itemId, def.id);
        feedItemProperty(db, stored.itemId, def.id, 'delete', stored.revision + 1, at, deviceId);
      } else {
        putValueRow(db, { itemId: stored.itemId, propertyId: def.id, kind: def.kind, value: next, revision: stored.revision + 1, base: next, updatedAt: iso(at), deviceId });
        feedItemProperty(db, stored.itemId, def.id, 'upsert', stored.revision + 1, at, deviceId);
      }
      appendFeed(db, { kind: 'item', id: stored.itemId, op: 'upsert', revision: bumped.revision, at, deviceId });
      changed += 1;
    }
    return changed;
  }

  // ---- The kind change ---------------------------------------------------------------------------------------------------------------------------

  function planKindChange(id: string, kind: PropertyDefKind, config?: unknown): KindChangePlan {
    const def = requireDef(id);
    const rows = isPropertyKind(def.kind) ? readPropertyValues(db, id, def.kind) : [];
    const plan = planPropertyKindChange(def, kind, rows.map((row) => ({ itemId: row.itemId, value: row.value })), { newConfig: config, typeRowOfItem: typeRowOfItem(db) });
    if (!plan.ok) {
      if (plan.code === 'builtin-protected') throw new SaveSphereError('builtin-protected', plan.message);
      throw new SaveSphereError(plan.code === 'invalid-config' ? 'invalid-config' : 'invalid', plan.message);
    }
    requireTarget(plan.preview.config, kind);
    assertDefinitionCompiles(loadAllLiveDefs(db), { id: def.id, typeId: def.typeId, name: def.name, kind, config: plan.preview.config });
    const digest = sha256Hex(JSON.stringify({ id, revision: def.revision, kind, config: plan.preview.config, values: rows.map((row) => [row.itemId, canonicalValueJson(row.value), row.revision]) }));
    const preview = plan.preview;
    return {
      digest,
      def,
      config: preview.config,
      toKind: kind,
      changes: plan.changes.map((entry) => ({ itemId: entry.itemId, value: entry.value })),
      summary: {
        action: SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION, propertyId: id, fromKind: preview.fromKind, toKind: preview.toKind, config: preview.config, total: preview.total, convertible: preview.convertible,
        lossy: preview.lossy, dropped: preview.dropped, noop: plan.noop, samples: preview.samples.slice(0, PROPERTY_CHANGE_SAMPLES_MAX),
      },
    };
  }

  function applyKindChange(id: string, kind: PropertyDefKind, config: unknown, digest: string, actor: SaveSphereActor): KindChangeResult {
    const result = commit(ctx, () => {
      const plan = planKindChange(id, kind, config);
      if (plan.digest !== digest) throw new SaveSphereError('stale-plan', 'The values changed since the preview. Preview the change again.');
      const { def } = plan;
      if (plan.summary.noop) return { property: def, total: plan.summary.total, converted: plan.summary.convertible, lossy: 0, dropped: 0, revisionId: null };
      const at = ctx.now();
      const stamp = iso(at);
      const deviceId = deviceIdOf(actor);
      const before = loadAllLiveDefs(db);
      const oldKind = def.kind;
      const rows = isPropertyKind(oldKind) ? new Map(readPropertyValues(db, id, oldKind).map((row) => [row.itemId, row])) : new Map<string, StoredValue>();
      const log: PropertyKindChangeLog = { property: { id, kind: oldKind, config: def.config, revisionBefore: def.revision, revisionAfter: def.revision + 1 }, values: [] };
      const toStored = isPropertyKind(plan.toKind);
      for (const change of plan.changes) {
        const stored = rows.get(change.itemId);
        if (stored === undefined) continue;
        const next = toStored ? change.value : null;
        if (next !== null && canonicalValueJson(next) === canonicalValueJson(stored.value) && oldKind === plan.toKind) continue;
        const bumped = bumpItem(ctx, change.itemId, at);
        log.values.push({ itemId: change.itemId, before: { propertyId: id, value: stored.value, base: stored.base, revision: stored.revision, updatedAt: stored.updatedAt }, after: next });
        if (next === null) {
          deleteValueRow(db, change.itemId, id);
          feedItemProperty(db, change.itemId, id, 'delete', stored.revision + 1, at, deviceId);
        } else {
          putValueRow(db, { itemId: change.itemId, propertyId: id, kind: plan.toKind as PropertyKind, value: next, revision: stored.revision + 1, base: next, updatedAt: stamp, deviceId });
          feedItemProperty(db, change.itemId, id, 'upsert', stored.revision + 1, at, deviceId);
        }
        appendFeed(db, { kind: 'item', id: change.itemId, op: 'upsert', revision: bumped.revision, at, deviceId });
      }
      // Relations are indexed as `property` links: away from `relation` they go, to `relation` they are made from the converted values.
      if (oldKind === 'relation' && plan.toKind !== 'relation') removePropertyLinks(ctx, id, at, deviceId);
      db.prepare('UPDATE property_defs SET kind = ?, config = ?, needs_review = 0 WHERE id = ?').run(plan.toKind, JSON.stringify(plan.config), id);
      const revision = touchDef(def, 'name = name', [], actor, at);
      if (plan.toKind === 'relation') for (const entry of log.values) syncPropertyLinks(ctx, entry.itemId, id, Array.isArray(entry.after) ? entry.after : [], at, deviceId);
      for (const entry of log.values) rebuildPropertyPassages(db, entry.itemId);
      const after = loadAllLiveDefs(db);
      const broken = brokenDependents(before, after, { typeId: def.typeId, id });
      flagBroken(broken, actor, at);
      log.property.revisionAfter = revision;
      const revisionId = recordStructureRevision(ctx, 'property-kind-change', id, log.values.length, log, at);
      auditEvent(ctx, {
        event: 'savesphere.property-changed', actor, at, dedupeKey: `property.kind-changed:${id}:${revision}`,
        detail: { propertyId: id, typeId: def.typeId, fromKind: oldKind, toKind: plan.toKind, total: plan.summary.total, lossy: plan.summary.lossy, dropped: plan.summary.dropped, brokenDependents: broken.length },
      });
      return { property: loadDef(db, id)!, total: plan.summary.total, converted: plan.summary.convertible, lossy: plan.summary.lossy, dropped: plan.summary.dropped, revisionId };
    });
    changed();
    return result;
  }

  function undoKindChange(revisionId: string, actor: SaveSphereActor): { restored: number; skipped: number } {
    const result = commit(ctx, () => {
      const revision = loadStructureRevision<PropertyKindChangeLog>(ctx, revisionId, 'property-kind-change');
      if (revision.undoneAt !== null) throw new SaveSphereError('invalid', 'That change was already undone.');
      const { property, values } = revision.payload;
      const def = requireDef(property.id);
      if (def.revision !== property.revisionAfter) throw new SaveSphereError('stale-plan', 'The property was edited after the change. It can no longer be undone as one revision.');
      const at = ctx.now();
      const deviceId = deviceIdOf(actor);
      const newKind = def.kind;
      const oldKind = property.kind as PropertyDefKind;
      if (newKind === 'relation' && oldKind !== 'relation') removePropertyLinks(ctx, def.id, at, deviceId);
      db.prepare('UPDATE property_defs SET kind = ?, config = ?, needs_review = 0 WHERE id = ?').run(oldKind, JSON.stringify(property.config), def.id);
      touchDef(def, 'name = name', [], actor, at);
      let restored = 0;
      let skipped = 0;
      for (const entry of values) {
        const current = isPropertyKind(newKind) ? readStoredValue(db, entry.itemId, def.id, newKind) : undefined;
        const unchanged = entry.after === null ? current === undefined : current !== undefined && canonicalValueJson(current.value) === canonicalValueJson(entry.after);
        if (!unchanged || db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(entry.itemId) === undefined) { skipped += 1; continue; }
        const bumped = bumpItem(ctx, entry.itemId, at);
        const nextRevision = Math.max(entry.before.revision, current?.revision ?? 0, clearedRevision(db, entry.itemId, def.id)) + 1;
        if (isPropertyKind(oldKind)) {
          putValueRow(db, { itemId: entry.itemId, propertyId: def.id, kind: oldKind, value: entry.before.value, revision: nextRevision, base: entry.before.base, updatedAt: entry.before.updatedAt, deviceId });
          feedItemProperty(db, entry.itemId, def.id, 'upsert', nextRevision, at, deviceId);
          if (oldKind === 'relation' && Array.isArray(entry.before.value)) syncPropertyLinks(ctx, entry.itemId, def.id, entry.before.value, at, deviceId);
        }
        appendFeed(db, { kind: 'item', id: entry.itemId, op: 'upsert', revision: bumped.revision, at, deviceId });
        rebuildPropertyPassages(db, entry.itemId);
        restored += 1;
      }
      markStructureRevisionUndone(ctx, revisionId, at);
      auditEvent(ctx, { event: 'savesphere.property-changed', actor, at, dedupeKey: `property.kind-undone:${revisionId}`, detail: { propertyId: def.id, typeId: def.typeId, fromKind: newKind, toKind: oldKind, restored, skipped } });
      return { restored, skipped };
    });
    changed();
    return result;
  }

  return {
    list(typeId, options = {}) {
      if (loadType(db, typeId) === undefined) throw new SaveSphereError('not-found', 'That type does not exist.');
      const sql = `SELECT ${DEF_COLUMNS} FROM property_defs WHERE type_id = ?${options.includeDeleted === true ? '' : ' AND deleted_at IS NULL'} ORDER BY position, id`;
      return (db.prepare(sql).all(typeId) as unknown as Parameters<typeof toDefRecord>[0][]).map(toDefRecord);
    },

    get: (id) => loadDef(db, id),

    create(input, actor) {
      if (input.id !== undefined && !isItemId(input.id)) throw new SaveSphereError('invalid', 'The property id must be a UUIDv7.');
      const created = commit(ctx, () => {
        if (input.id !== undefined) {
          const same = loadDef(db, input.id);
          if (same !== undefined) return same;
        }
        const type = loadType(db, input.typeId);
        if (type === undefined || type.deletedAt !== null) throw new SaveSphereError('not-found', 'That type does not exist.');
        const existing = loadLiveDefs(db, type.id);
        const checked = validatePropertyDefCreate(input, { existing });
        if (!checked.ok) throw structureError(checked.issues);
        requireTarget(checked.value.config, checked.value.kind);
        const id = input.id ?? ctx.newId();
        assertDefinitionCompiles(loadAllLiveDefs(db), { id, typeId: type.id, name: checked.value.name, kind: checked.value.kind, config: checked.value.config });
        const at = ctx.now();
        const stamp = iso(at);
        const position = existing.reduce((max, def) => Math.max(max, def.position), -1) + 1;
        try {
          db.prepare(
            `INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at) VALUES(?, ?, ?, ?, ?, 0, ?, 1, ?, ?)`,
          ).run(id, type.id, checked.value.name, checked.value.kind, JSON.stringify(checked.value.config), position, stamp, stamp);
        } catch (error) {
          if (isUniqueViolation(error)) throw new SaveSphereError('name-taken', 'This type already has a property with this name.');
          throw error;
        }
        appendFeed(db, { kind: 'property-def', id, op: 'upsert', revision: 1, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.property-defined', actor, at, dedupeKey: `property.defined:${id}`, detail: { propertyId: id, typeId: type.id, kind: checked.value.kind } });
        return loadDef(db, id)!;
      });
      hooks.definitionChanged?.(created.typeId);
      changed();
      return created;
    },

    update(id, input, actor) {
      const updated = commit(ctx, () => {
        const def = requireDef(id);
        if (input.basedOnRevision !== undefined && input.basedOnRevision > def.revision) throw new SaveSphereError('invalid', 'basedOnRevision is newer than the property.');
        const checked = validatePropertyDefUpdate(def, input, { existing: loadLiveDefs(db, def.typeId) });
        if (!checked.ok) throw structureError(checked.issues);
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        let changed = 0;
        if (checked.value.name !== undefined && checked.value.name !== def.name) { sets.push('name = ?'); params.push(checked.value.name); changed += 1; }
        const nextConfig = checked.value.config;
        if (nextConfig !== undefined && JSON.stringify(nextConfig) !== JSON.stringify(def.config)) {
          requireTarget(nextConfig, def.kind);
          if (def.builtin) requireBuiltinOptions(def, nextConfig);
          assertDefinitionCompiles(loadAllLiveDefs(db), { id: def.id, typeId: def.typeId, name: checked.value.name ?? def.name, kind: def.kind, config: nextConfig });
          sets.push('config = ?');
          params.push(JSON.stringify(nextConfig));
          if (isComputedPropertyKind(def.kind)) sets.push('needs_review = 0');
          changed += 1;
        }
        if (changed === 0) return { def, renamed: false };
        const at = ctx.now();
        let revision: number;
        try {
          revision = touchDef(def, sets.join(', '), params, actor, at);
        } catch (error) {
          if (isUniqueViolation(error)) throw new SaveSphereError('name-taken', 'This type already has a property with this name.');
          throw error;
        }
        const cleared = stripRemovedOptions(def, nextConfig === undefined ? [] : removedOptionIds(def.config, nextConfig), actor, at);
        rebuildPropertyPassagesFor(db, id);
        auditEvent(ctx, { event: 'savesphere.property-changed', actor, at, dedupeKey: `property.changed:${id}:${revision}`, detail: { propertyId: id, typeId: def.typeId, revision, changed, valuesCleared: cleared } });
        return { def: loadDef(db, id)!, renamed: checked.value.name !== undefined && checked.value.name !== def.name };
      });
      if (updated.renamed) hooks.definitionChanged?.(updated.def.typeId);
      changed();
      return updated.def;
    },

    delete(id, actor) {
      const result = commit(ctx, () => {
        const def = loadDef(db, id);
        if (def === undefined) throw new SaveSphereError('not-found', 'That property does not exist.');
        if (def.deletedAt !== null) return { property: def, brokenDependents: [] };
        const verdict = planPropertyDefDelete(def);
        if (!verdict.ok) throw new SaveSphereError('builtin-protected', 'A built-in property cannot be deleted.');
        const before = loadAllLiveDefs(db);
        const at = ctx.now();
        const revision = touchDef(def, 'deleted_at = ?', [iso(at)], actor, at);
        // The values stay (they are no longer returned or indexed); their `property` links are the relation's index, so they go with the definition.
        if (def.kind === 'relation') removePropertyLinks(ctx, id, at, deviceIdOf(actor));
        rebuildPropertyPassagesFor(db, id);
        const broken = brokenDependents(before, loadAllLiveDefs(db), { typeId: def.typeId, id });
        flagBroken(broken, actor, at);
        auditEvent(ctx, { event: 'savesphere.property-changed', actor, at, dedupeKey: `property.deleted:${id}:${revision}`, detail: { propertyId: id, typeId: def.typeId, deleted: true, brokenDependents: broken.length } });
        return { property: loadDef(db, id)!, brokenDependents: broken };
      });
      changed();
      return result;
    },

    reorder(typeId, orderedIds, actor) {
      return commit(ctx, () => {
        const type = loadType(db, typeId);
        if (type === undefined || type.deletedAt !== null) throw new SaveSphereError('not-found', 'That type does not exist.');
        const live = loadLiveDefs(db, typeId);
        const planned = planReorder(live.map((def) => def.id), orderedIds);
        if (!planned.ok) throw structureError(planned.issues);
        const at = ctx.now();
        let changed = 0;
        planned.value.forEach((propertyId, index) => {
          const def = live.find((candidate) => candidate.id === propertyId)!;
          if (def.position === index) return;
          touchDef(def, 'position = ?', [index], actor, at);
          changed += 1;
        });
        if (changed > 0) auditEvent(ctx, { event: 'savesphere.property-changed', actor, at, dedupeKey: `property.reordered:${ctx.newId()}`, detail: { typeId, changed } });
        return loadLiveDefs(db, typeId);
      });
    },

    planKindChange,
    applyKindChange,
    undoKindChange,
  };
}
