import { COLLECTIONS_PER_ITEM_MAX, TAGS_PER_ITEM_MAX } from './limits.js';
import type { ItemMeta, LinkKind } from './item.js';
import { parsePins, pinsMerge } from './organize/pins.js';
import { parseResurface, resurfaceMerge } from './resurface/model.js';

/**
 * The metadata `merge3` of PD-158 and PD-159 for one item. Document bodies never come through here (Yjs merges them).
 *
 * - `title`, `pinned`, `archived`, `needsReview` and `trashedAt` are last-writer-wins: a field changed on one side takes
 *   that side; changed on both to different values, the side with the later `updatedAt` wins, then the greater `deviceId`,
 *   then the greater serialized value, so the result does not depend on which side is "local".
 * - `tags` and `collectionIds` are add-wins per element against the base: an element survives when both sides keep it
 *   or either side adds it, and is dropped only when a side removed it and the other did not add it back.
 * - `pins` (the owner's pinned fields, PD-257) are a SET UNION (`pinsMerge`): commutative, associative and idempotent, so no clock or writer order matters; a pin is never lost to a side that did not know it.
 * - `resurface` (the owner's dismiss, snooze and never choice, PD-259) merges without a clock too (`resurfaceMerge`: the later dismissal, the later snooze, `never` if either side set it).
 * - `type` is immutable: a side that differs from the base or from the other side is rejected.
 * - An edit on one side against a trash on the other keeps the item in the trash with the edit applied, resets the
 *   trash clock to the later `updatedAt` and sets `needsReview` (PD-159); nothing is dropped silently.
 * - A union that would exceed the tag or collection limit cannot be merged: the last writer keeps the item and the other
 *   side's metadata becomes a `conflict-of` copy flagged for review.
 */
export interface MetaSide {
  meta: ItemMeta;
  /** ISO-8601 UTC text of the last metadata change on this side. */
  updatedAt: string;
  deviceId: string;
  /** When a scalar field was last set, where the side knows it better than `updatedAt` (Milestone 1089). */
  fieldTimes?: Partial<Record<ScalarField, string>>;
}

export interface ConflictCopy {
  /** The losing side's metadata, to be stored as a new item. The caller allocates the ID and the revision. */
  meta: ItemMeta;
  needsReview: true;
  link: { kind: Extract<LinkKind, 'conflict-of'> };
}

export type MetaMergeOutcome =
  | { kind: 'merged'; meta: ItemMeta; updatedAt: string; changed: boolean }
  | { kind: 'rejected'; reason: 'type-immutable' }
  | { kind: 'conflict'; reason: 'limit-exceeded'; meta: ItemMeta; updatedAt: string; copy: ConflictCopy };

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function stamp(value: string): number {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Positive when `a` is the later writer. */
function compareWriters(a: MetaSide, b: MetaSide, key: (side: MetaSide) => string): number {
  return stamp(a.updatedAt) - stamp(b.updatedAt) || compareText(a.deviceId, b.deviceId) || compareText(key(a), key(b));
}

type ScalarField = 'title' | 'pinned' | 'archived' | 'needsReview' | 'trashedAt';

function lww<K extends ScalarField>(field: K, base: ItemMeta | null, local: MetaSide, remote: MetaSide): ItemMeta[K] {
  const l = local.meta[field];
  const r = remote.meta[field];
  if (l === r) return l;
  if (base !== null) {
    if (base[field] === l) return r;
    if (base[field] === r) return l;
  }
  const timed = (side: MetaSide): MetaSide => ({ ...side, updatedAt: side.fieldTimes?.[field] ?? side.updatedAt });
  return compareWriters(timed(local), timed(remote), (side) => JSON.stringify(side.meta[field])) >= 0 ? l : r;
}

function addWins(base: readonly string[] | null, local: readonly string[], remote: readonly string[]): string[] {
  const b = new Set(base ?? []);
  const l = new Set(local);
  const r = new Set(remote);
  const out = new Set<string>();
  for (const value of [...l, ...r]) {
    // Kept by both, or added by either side (not in the base).
    if ((l.has(value) && r.has(value)) || !b.has(value)) out.add(value);
  }
  return [...out].sort(compareText);
}

function edited(base: ItemMeta | null, side: ItemMeta): boolean {
  if (base === null) return true;
  const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((v) => b.includes(v));
  return side.title !== base.title || side.pinned !== base.pinned || side.archived !== base.archived
    || !sameSet(side.tags, base.tags) || !sameSet(side.collectionIds, base.collectionIds);
}

function sorted(meta: ItemMeta): ItemMeta {
  const { pins, resurface, ...rest } = meta;
  const canon = parsePins(pins);
  const resurfaceCanon = parseResurface(resurface);
  return {
    ...rest, tags: [...meta.tags].sort(compareText), collectionIds: [...meta.collectionIds].sort(compareText),
    ...(Object.keys(canon).length === 0 ? {} : { pins: canon }), ...(Object.keys(resurfaceCanon).length === 0 ? {} : { resurface: resurfaceCanon }),
  };
}

function sameMeta(a: ItemMeta, b: ItemMeta): boolean {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

/**
 * Merge two sides of one item's metadata over their common ancestor (`base`, null when unknown). Symmetric: swapping
 * `local` and `remote` yields the same outcome. Inputs are not mutated.
 */
export function mergeItemMeta(base: ItemMeta | null, local: MetaSide, remote: MetaSide): MetaMergeOutcome {
  if (local.meta.type !== remote.meta.type || (base !== null && base.type !== local.meta.type)) return { kind: 'rejected', reason: 'type-immutable' };
  const later = compareWriters(local, remote, (side) => JSON.stringify(sorted(side.meta))) >= 0 ? local : remote;
  const other = later === local ? remote : local;
  const updatedAt = (stamp(local.updatedAt) - stamp(remote.updatedAt) || compareText(local.updatedAt, remote.updatedAt)) >= 0 ? local.updatedAt : remote.updatedAt;

  let trashedAt = lww('trashedAt', base, local, remote);
  let needsReview = lww('needsReview', base, local, remote);
  if (trashedAt !== null && base !== null && base.trashedAt === null) {
    // One side trashed the item; if the other side edited it, the edit survives and the item stays in the trash for review.
    const trashedBy = local.meta.trashedAt !== null ? local : remote;
    const editedBy = trashedBy === local ? remote : local;
    if (trashedBy.meta.trashedAt !== null && editedBy.meta.trashedAt === null && edited(base, editedBy.meta)) {
      trashedAt = updatedAt;
      needsReview = true;
    }
  }

  const meta: ItemMeta = {
    type: local.meta.type,
    title: lww('title', base, local, remote),
    pinned: lww('pinned', base, local, remote),
    archived: lww('archived', base, local, remote),
    needsReview,
    trashedAt,
    collectionIds: addWins(base?.collectionIds ?? null, local.meta.collectionIds, remote.meta.collectionIds),
    tags: addWins(base?.tags ?? null, local.meta.tags, remote.meta.tags),
  };
  const pins = pinsMerge(local.meta.pins, remote.meta.pins);
  if (Object.keys(pins).length > 0) meta.pins = pins;
  const resurface = resurfaceMerge(local.meta.resurface, remote.meta.resurface);
  if (Object.keys(resurface).length > 0) meta.resurface = resurface;

  if (meta.tags.length > TAGS_PER_ITEM_MAX || meta.collectionIds.length > COLLECTIONS_PER_ITEM_MAX) {
    return {
      kind: 'conflict',
      reason: 'limit-exceeded',
      meta: sorted({ ...later.meta, ...(meta.pins === undefined ? {} : { pins: meta.pins }), ...(meta.resurface === undefined ? {} : { resurface: meta.resurface }) }),
      updatedAt,
      copy: { meta: sorted({ ...other.meta, needsReview: true }), needsReview: true, link: { kind: 'conflict-of' } },
    };
  }
  return { kind: 'merged', meta, updatedAt, changed: !sameMeta(meta, local.meta) };
}
