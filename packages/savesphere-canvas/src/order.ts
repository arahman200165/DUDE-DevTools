/**
 * The z order of a canvas: the total order (z, ID). Two replicas that insert at the same place produce the same fractional
 * key; the element ID breaks the tie, identically everywhere, so every replica draws the same stack.
 */
import { generateKeyBetween, generateNKeysBetween, isOrderKey } from './fractional.js';

export { generateKeyBetween, generateNKeysBetween, isOrderKey };

/** Compare two (z, id) pairs. Plain code-unit comparison, so it is the same in every runtime. */
export function compareZ(az: string, aid: string, bz: string, bid: string): number {
  return az < bz ? -1 : az > bz ? 1 : aid < bid ? -1 : aid > bid ? 1 : 0;
}

export interface Ordered {
  id: string;
  z: string;
}

/** Sort by (z, ID), bottom first. Returns a new array. */
export const sortByZ = <T extends Ordered>(items: readonly T[]): T[] => items.slice().sort((a, b) => compareZ(a.z, a.id, b.z, b.id));

/**
 * A key between two neighbours of the current order (`lo` below, `hi` above; `null` is an open end). It never throws:
 * damaged neighbour keys are treated as open ends, and equal keys (two concurrent inserts at one place) give a key above both.
 */
export function keyBetween(lo: string | null, hi: string | null): string {
  const l = isOrderKey(lo) ? lo : null;
  const h = isOrderKey(hi) ? hi : null;
  if (l !== null && h !== null && l >= h) return generateKeyBetween(l, null);
  return generateKeyBetween(l, h);
}

/** A key above every key in the order. */
export const keyAfter = (top: string | null): string => keyBetween(top, null);
/** A key below every key in the order. */
export const keyBefore = (bottom: string | null): string => keyBetween(null, bottom);

/** `n` increasing keys above `top` (a batch of inserts keeps its own order). */
export function keysAfter(top: string | null, n: number): string[] {
  return generateNKeysBetween(isOrderKey(top) ? top : null, null, n);
}

export type ReorderMove = 'front' | 'back' | 'forward' | 'backward';

/**
 * The new key for moving one element within an order given as (z, ID)-sorted items, or `undefined` when it is already
 * there. `forward` and `backward` move one place.
 */
export function reorderKey(sorted: readonly Ordered[], id: string, move: ReorderMove): string | undefined {
  const i = sorted.findIndex((e) => e.id === id);
  if (i < 0) return undefined;
  const z = (k: number): string | null => (k < 0 || k >= sorted.length ? null : sorted[k]!.z);
  const last = sorted.length - 1;
  if (move === 'front') return i < last ? keyBetween(z(last), null) : undefined;
  if (move === 'back') return i > 0 ? keyBetween(null, z(0)) : undefined;
  if (move === 'forward') return i < last ? keyBetween(z(i + 1), z(i + 2)) : undefined;
  return i > 0 ? keyBetween(z(i - 2), z(i - 1)) : undefined;
}
