import { SAVESPHERE_GUEST_LINK_LIMITS } from '@dude-devtools/contracts/hub';
import type { SaveSphereGuestBacklink, SaveSphereGuestItemRef, SaveSphereGuestLink, SaveSphereGuestProperty } from '@dude-devtools/contracts/hub';
import { LIMITS } from '@dude-devtools/savesphere-formula';
import type { CompiledProperty } from '@dude-devtools/savesphere-formula';
import { isComputedPropertyKind, itemTypeRowId } from '@dude-devtools/savesphere';
import type { PropertyDefRecord, PropertyKind, SelectOption } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { createHubFormulaHost } from '../structure/computed-columns.js';
import type { ComputedSchemaState } from '../structure/computed-columns.js';
import { loadLiveDefs, readStoredValue } from '../structure/store.js';
import type { GuestAccess } from './grant-resolver.js';
import type { ReachEngine } from './target-reach.js';

/**
 * One shared item's property values, links and backlinks as a guest may see them (32-SS6, Milestone 1057, PD-270, PD-273). The caller has already asked the resolver for the item itself; everything
 * these name is asked of the same resolver again.
 *
 * - A relation target or a linked item the guest cannot read (not shared, trashed, never shareable or gone) is `{ private: true }`: no title, no id. A link's label and typed text are never told, and a
 *   typed link that names no item is not listed.
 * - A formula or rollup is private unless every value it can read belongs to an item the guest can read: its inputs are walked through formulas, relations and rollup targets BEFORE it is evaluated, and
 *   anything that cannot be determined (a definition that does not compile, too many steps) is private.
 * - Only definitions of the item's own type that have a value here are told: the name and kind, and for a select the chosen option's name. No option list, no settings, no source.
 * - Backlinks are listed only from items the guest can read; the others are not counted.
 */

/** How many (item, property) pairs one dependency walk may visit before it gives up (private). */
const WALK_BUDGET = 5_000;

export type GuestItemRelations = { properties: SaveSphereGuestProperty[]; links: SaveSphereGuestLink[]; backlinks: SaveSphereGuestBacklink[] };

export function createGuestItemRelations(options: { db: Db; now?: () => number; engine?: () => ReachEngine | undefined }): {
  (access: GuestAccess, itemId: string): GuestItemRelations;
  /** The links and backlinks alone, for a public link, which is told no property (Milestone 1062). */
  links(access: GuestAccess, itemId: string): Pick<GuestItemRelations, 'links' | 'backlinks'>;
} {
  const { db } = options;
  const now = options.now ?? Date.now;

  const titleOf = (itemId: string): string | undefined => (db.prepare('SELECT title FROM items WHERE id = ?').get(itemId) as { title: string } | undefined)?.title;

  function refOf(access: GuestAccess, itemId: string): SaveSphereGuestItemRef {
    const title = access.item(itemId) === null ? undefined : titleOf(itemId);
    return title === undefined ? { private: true } : { itemId, title };
  }

  /** A relation's targets exactly as the formula engine's host reads them: anything the engine would follow is checked. */
  function relationIds(itemId: string, propertyId: string): string[] {
    const row = db.prepare('SELECT value_json FROM item_properties WHERE item_id = ? AND property_id = ?').get(itemId, propertyId) as { value_json: string | null } | undefined;
    if (row === undefined || row.value_json === null) return [];
    let parsed: unknown;
    try { parsed = JSON.parse(row.value_json) as unknown; } catch { return []; }
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  }

  /** Whether everything a property of an item can read belongs to items the guest can read. */
  function inputCheck(state: ComputedSchemaState, access: GuestAccess): (itemId: string, property: CompiledProperty) => boolean {
    const memo = new Map<string, boolean>();
    let budget = WALK_BUDGET;
    const readable = (id: string): boolean => access.item(id) !== null;
    const host = createHubFormulaHost(db, now());
    const check = (itemId: string, property: CompiledProperty): boolean => {
      const key = `${itemId}\u0000${property.id}`;
      const known = memo.get(key);
      if (known !== undefined) return known;
      if (--budget < 0) return false;
      memo.set(key, false); // a cycle through items stays private
      let ok = true;
      if (property.kind === 'relation') ok = relationIds(itemId, property.id).every(readable);
      else if (property.kind === 'formula') {
        ok = property.dependencies.every((dependency) => {
          const next = state.compiled.get(dependency.id);
          return next !== undefined && check(itemId, next);
        });
      } else if (property.kind === 'rollup') {
        const rollup = property.rollup;
        if (rollup === undefined) ok = false;
        else {
          // A reverse rollup reads every item that links here: one the guest cannot read makes the value private.
          const ids = rollup.reverse === true ? [...(host.getReferrers!(itemId, rollup.relation, LIMITS.maxFanout + 1) ?? [])] : relationIds(itemId, rollup.relation.id);
          // A count reads the relation alone; every other function reads the target property of each related item.
          ok = ids.every(readable) && (rollup.fn === 'count' || ids.every((id) => check(id, rollup.target)));
        }
      }
      memo.set(key, ok);
      return ok;
    };
    return check;
  }

  const optionName = (def: PropertyDefRecord, optionId: string): string | undefined => (def.config as { options?: SelectOption[] }).options?.find((option) => option.id === optionId)?.name;

  function propertiesOf(access: GuestAccess, itemId: string): SaveSphereGuestProperty[] {
    const engine = options.engine?.();
    if (engine === undefined) return [];
    const item = db.prepare('SELECT type, type_id FROM items WHERE id = ?').get(itemId) as { type: string; type_id: string | null } | undefined;
    if (item === undefined) return [];
    const typeRowId = itemTypeRowId({ type: item.type, typeId: item.type_id });
    if (typeRowId === null) return [];
    const state = engine.computed.schemaState();
    const evaluator = engine.computed.evaluator(now());
    const inputsReadable = inputCheck(state, access);
    const out: SaveSphereGuestProperty[] = [];
    for (const def of loadLiveDefs(db, typeRowId)) {
      const head = { propertyId: def.id, name: def.name, kind: def.kind };
      if (isComputedPropertyKind(def.kind)) {
        const compiled = state.compiled.get(def.id);
        if (compiled === undefined || !inputsReadable(itemId, compiled)) {
          out.push({ ...head, private: true, value: null });
          continue;
        }
        const result = evaluator.computedValue(itemId, def.id);
        if (result.ok && result.value !== null && result.value !== '') out.push({ ...head, private: false, value: result.value as SaveSphereGuestProperty['value'] });
        continue;
      }
      if (def.kind === 'relation') {
        const ids = relationIds(itemId, def.id);
        if (ids.length > 0) out.push({ ...head, private: false, value: null, related: ids.map((id) => refOf(access, id)) });
        continue;
      }
      const stored = readStoredValue(db, itemId, def.id, def.kind as PropertyKind)?.value;
      if (stored === undefined) continue;
      let value: SaveSphereGuestProperty['value'] | undefined = stored;
      if (def.kind === 'select') value = typeof stored === 'string' ? optionName(def, stored) : undefined;
      else if (def.kind === 'multi-select') value = Array.isArray(stored) ? stored.flatMap((id) => optionName(def, id) ?? []) : undefined;
      if (value !== undefined) out.push({ ...head, private: false, value });
    }
    return out;
  }

  function linksOf(access: GuestAccess, itemId: string): SaveSphereGuestLink[] {
    // One row per target and kind, so a note that mentions an item twice says it once. `property` links are told as the relation value.
    const rows = db.prepare(
      `SELECT kind, to_item_id, MIN(created_at) AS first FROM links WHERE from_item_id = ? AND to_item_id IS NOT NULL AND to_item_id <> from_item_id AND kind IN ('wikilink', 'related', 'source')
       GROUP BY kind, to_item_id ORDER BY first, to_item_id LIMIT ?`,
    ).all(itemId, SAVESPHERE_GUEST_LINK_LIMITS.links) as unknown as Array<{ kind: SaveSphereGuestLink['kind']; to_item_id: string }>;
    return rows.map((row) => ({ kind: row.kind, target: refOf(access, row.to_item_id) }));
  }

  function backlinksOf(access: GuestAccess, itemId: string): SaveSphereGuestBacklink[] {
    const rows = db.prepare(
      `SELECT l.kind, l.from_item_id, MAX(l.created_at) AS latest FROM links l JOIN items i ON i.id = l.from_item_id
       WHERE l.to_item_id = ? AND l.from_item_id <> l.to_item_id AND l.kind IN ('wikilink', 'related', 'source', 'property') AND i.trashed_at IS NULL
       GROUP BY l.kind, l.from_item_id ORDER BY latest DESC, l.from_item_id LIMIT ?`,
    ).all(itemId, SAVESPHERE_GUEST_LINK_LIMITS.links) as unknown as Array<{ kind: SaveSphereGuestBacklink['kind']; from_item_id: string }>;
    const out: SaveSphereGuestBacklink[] = [];
    for (const row of rows) {
      const ref = refOf(access, row.from_item_id);
      if (!('private' in ref)) out.push({ kind: row.kind, itemId: ref.itemId, title: ref.title });
      if (out.length >= SAVESPHERE_GUEST_LINK_LIMITS.backlinks) break;
    }
    return out;
  }

  const links = (access: GuestAccess, itemId: string) => ({ links: linksOf(access, itemId), backlinks: backlinksOf(access, itemId) });
  return Object.assign((access: GuestAccess, itemId: string) => ({ properties: propertiesOf(access, itemId), ...links(access, itemId) }), { links });
}
