import { RELATIONS_PER_PROPERTY_MAX, SELECT_OPTIONS_MAX } from './limits.js';
import { propertyValuesEqual } from './property-value.js';
import type { ItemPropertyValue, PropertyKind } from './structure.js';

/**
 * The three-way merge of ONE property value, and of a whole item's values (32-SS5, Milestone 1007, PD-244 as amended by the 1001 formula spike). Pure and symmetric: `merge(base, A, B)` and `merge(base, B, A)`
 * give the same result, so two replicas that exchange values converge without a referee.
 *
 * - `multi-select` and `relation` merge as an ADD-WINS SET (the rule `mergeItemMeta` uses for tags): an element that is in the base survives only when both sides kept it, an element that is not in the base
 *   survives when either side added it. A side that did not change the set takes the other side verbatim; when both changed, the result is in a canonical order (base elements in base order, additions sorted by
 *   code unit) so it does not depend on which side is "ours". A union past the cap of 100 cannot be merged: the later writer keeps its value and the other becomes the `lost` value of a `limit-exceeded` conflict.
 * - `text` merges on the HUB, which owns the order (the text rule is not symmetric): when both sides changed it to different strings the answer is `needs-hub-merge` and a replica never decides.
 * - every other kind (and an edit against a clear) is last-writer-wins: the later `updatedAt`, then the greater `revision`, then the greater `deviceId`, then the greater serialized value, so the winner does not
 *   depend on the argument order. The loser's value is returned in the `conflict` marker, because a concurrent edit that lost is something the owner may want back.
 * - a cleared value is `null` (it has no row). An empty set is a cleared value.
 *
 * `mergePropertyRecords` merges a whole item and builds every result with `Object.create(null)` and `Object.defineProperty`: a property ID is untrusted input from a replica, and an own `__proto__` key must stay
 * an ordinary key (never a prototype swap, never `Object.prototype` pollution).
 */

export interface PropertySide {
  /** Null: no row (never set, or cleared). */
  value: ItemPropertyValue | null;
  /** ISO-8601 UTC time of this side's last change to the value. */
  updatedAt: string;
  revision: number;
  deviceId?: string;
}

export const PROPERTY_MERGE_CONFLICT_REASONS = ['concurrent-edit', 'limit-exceeded'] as const;
export type PropertyMergeConflictReason = (typeof PROPERTY_MERGE_CONFLICT_REASONS)[number];

/** The marker a lossy merge returns: why, and the value that did not make it. */
export interface PropertyMergeConflict { reason: PropertyMergeConflictReason; lost: ItemPropertyValue | null }

export type PropertyMergeOutcome =
  | { kind: 'merged'; value: ItemPropertyValue | null; conflict: PropertyMergeConflict | null }
  | { kind: 'needs-hub-merge' };

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function stamp(value: string): number {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Positive when `a` is the later writer. A total order over distinct sides, so the pick never depends on which one is "ours". */
export function comparePropertySides(a: PropertySide, b: PropertySide): number {
  return stamp(a.updatedAt) - stamp(b.updatedAt) || a.revision - b.revision || compareText(a.deviceId ?? '', b.deviceId ?? '') || compareText(JSON.stringify(a.value), JSON.stringify(b.value));
}

const isSetKind = (kind: PropertyKind): boolean => kind === 'multi-select' || kind === 'relation';

/** The distinct string entries of a set value, in order (a null or malformed value is the empty set). */
function asList(value: ItemPropertyValue | null): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry === 'string' && !seen.has(entry)) {
      seen.add(entry);
      out.push(entry);
    }
  }
  return out;
}

const sameMembers = (a: readonly string[], b: ReadonlySet<string>): boolean => a.length === b.size && a.every((entry) => b.has(entry));
const orNull = (list: string[]): string[] | null => (list.length === 0 ? null : list);

/** The canonical order of a merged set: entries that are in `base` in base order, then the others sorted by code unit. */
function canonicalOrder(members: ReadonlySet<string>, base: readonly string[]): string[] {
  const out = base.filter((entry) => members.has(entry));
  const inBase = new Set(base);
  const additions = [...members].filter((entry) => !inBase.has(entry)).sort(compareText);
  return [...out, ...additions];
}

function mergeSet(kind: PropertyKind, base: ItemPropertyValue | null, ours: PropertySide, theirs: PropertySide): PropertyMergeOutcome {
  const baseList = asList(base);
  const oursList = asList(ours.value);
  const theirsList = asList(theirs.value);
  const baseSet = new Set(baseList);
  const oursSet = new Set(oursList);
  const theirsSet = new Set(theirsList);
  const merged = (value: string[], conflict: PropertyMergeConflict | null = null): PropertyMergeOutcome => ({ kind: 'merged', value: orNull(value), conflict });

  if (sameMembers(oursList, theirsSet)) {
    // Same members: identical arrays pass through, a different order settles on the canonical one.
    return merged(oursList.every((entry, index) => entry === theirsList[index]) ? oursList : canonicalOrder(oursSet, baseList));
  }
  if (sameMembers(oursList, baseSet)) return merged(theirsList);
  if (sameMembers(theirsList, baseSet)) return merged(oursList);

  const members = new Set<string>();
  for (const entry of baseList) if (oursSet.has(entry) && theirsSet.has(entry)) members.add(entry);
  for (const entry of oursList) if (!baseSet.has(entry)) members.add(entry);
  for (const entry of theirsList) if (!baseSet.has(entry)) members.add(entry);
  const cap = kind === 'multi-select' ? SELECT_OPTIONS_MAX : RELATIONS_PER_PROPERTY_MAX;
  if (members.size > cap) {
    const oursWins = comparePropertySides(ours, theirs) >= 0;
    const winner = oursWins ? oursList : theirsList;
    const loser = oursWins ? theirs.value : ours.value;
    return merged(winner, { reason: 'limit-exceeded', lost: loser });
  }
  return merged(canonicalOrder(members, baseList));
}

/**
 * Merges one property value. `base` is the value at the last common state (null when there was none). `ours` and `theirs` are the two sides; the result is the same with them swapped.
 */
export function mergePropertyValue(kind: PropertyKind, base: ItemPropertyValue | null, ours: PropertySide, theirs: PropertySide): PropertyMergeOutcome {
  if (isSetKind(kind)) return mergeSet(kind, base, ours, theirs);
  const o = ours.value;
  const t = theirs.value;
  if (propertyValuesEqual(o, t)) return { kind: 'merged', value: o, conflict: null };
  if (propertyValuesEqual(o, base)) return { kind: 'merged', value: t, conflict: null };
  if (propertyValuesEqual(t, base)) return { kind: 'merged', value: o, conflict: null };
  if (kind === 'text' && typeof o === 'string' && typeof t === 'string') return { kind: 'needs-hub-merge' };
  const oursWins = comparePropertySides(ours, theirs) >= 0;
  return { kind: 'merged', value: oursWins ? o : t, conflict: { reason: 'concurrent-edit', lost: oursWins ? t : o } };
}

// ---- A whole item ----------------------------------------------------------------------------------------------------------------------------------

/** One stored value of an item's record: the row's value and its writer's stamp. A property with no entry has no row. */
export interface PropertyRecordEntry { value: ItemPropertyValue; updatedAt: string; revision: number; deviceId?: string }
/** An item's values by property ID. Read through own properties only; build with `createPropertyRecord`. */
export type PropertyRecord = Readonly<Record<string, PropertyRecordEntry>>;
export type PropertyBaseRecord = Readonly<Record<string, ItemPropertyValue>>;

export interface PropertyRecordsMerge {
  /** The merged value of every property that has one (a cleared property has no key). Null-prototype. */
  values: Record<string, ItemPropertyValue>;
  /** The conflict markers, by property ID. Null-prototype. */
  conflicts: Record<string, PropertyMergeConflict>;
  /** Text properties both sides changed differently: the Hub merges these and a replica leaves them as they are. */
  needsHubMerge: string[];
  /** Property IDs `kindOf` did not know (a deleted or foreign property): their values are dropped from the result. */
  unknown: string[];
}

/** An empty record with no prototype: any key, `__proto__` included, is an ordinary own key. */
export function createPropertyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/** Sets an own data property, never through a setter. */
export function setPropertyKey<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

const readOwn = <T>(record: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined => (record !== null && record !== undefined && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined);

function sideOf(entry: PropertyRecordEntry | undefined): PropertySide {
  return entry === undefined ? { value: null, updatedAt: '', revision: 0 } : { value: entry.value, updatedAt: entry.updatedAt, revision: entry.revision, ...(entry.deviceId === undefined ? {} : { deviceId: entry.deviceId }) };
}

/** Merges every property of one item. The result does not depend on which record is `ours`. Keys are visited in sorted order so the result is deterministic. */
export function mergePropertyRecords(
  kindOf: (propertyId: string) => PropertyKind | null | undefined,
  base: PropertyBaseRecord | null,
  ours: PropertyRecord | null,
  theirs: PropertyRecord | null,
): PropertyRecordsMerge {
  const keys = [...new Set([...Object.keys(base ?? {}), ...Object.keys(ours ?? {}), ...Object.keys(theirs ?? {})])].sort(compareText);
  const result: PropertyRecordsMerge = { values: createPropertyRecord(), conflicts: createPropertyRecord(), needsHubMerge: [], unknown: [] };
  for (const key of keys) {
    const kind = kindOf(key);
    if (kind === null || kind === undefined) {
      result.unknown.push(key);
      continue;
    }
    const outcome = mergePropertyValue(kind, readOwn(base, key) ?? null, sideOf(readOwn(ours, key)), sideOf(readOwn(theirs, key)));
    if (outcome.kind === 'needs-hub-merge') {
      result.needsHubMerge.push(key);
      continue;
    }
    if (outcome.value !== null) setPropertyKey(result.values, key, outcome.value);
    if (outcome.conflict !== null) setPropertyKey(result.conflicts, key, outcome.conflict);
  }
  return result;
}
