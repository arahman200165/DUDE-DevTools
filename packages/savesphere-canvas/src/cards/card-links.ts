/**
 * The items a canvas references through its cards (Milestone 993, PD-234): what makes the canvas a backlink of those items. A link exists for an item while AT LEAST ONE card of the canvas points at it; placing
 * the first card creates it, removing the last removes it (a second card for the same item, a card in a frame that is deleted with it, an undo and a paste into another canvas all follow from "the set of items the
 * cards of the document name now"). The Hub derives the links from the merged document (the materializer's trust rule: a writer never ships a link) with `canvasCardItemIds`; the client uses the same set to say what
 * changed (`cardItemDiff`).
 *
 * Vault items: a card made for a vault item (`vault: true`) is not in the set, so no link row and no backlink can exist for it (PD-138: the vault is never reachable from a link). The Hub also skips an ID that
 * names a vault item, in case a card was made without the marker.
 */
import * as Y from 'yjs';
import { ELEMENTS_MAP, ENTRY_KEYS as K } from '../constants.js';
import { cardIsVault, cardItemId } from './card-model.js';
import type { CanvasElement } from '../types.js';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Y.AbstractType);

/** The distinct item IDs the cards in a list of elements reference, in first-seen order. Vault cards and cards with no valid item ID are not in it. */
export function cardItemIds(elements: Iterable<Pick<CanvasElement, 'kind' | 'data'>>): string[] {
  const seen = new Set<string>();
  for (const el of elements) {
    if (el.kind !== 'card' || cardIsVault(el)) continue;
    const id = cardItemId(el);
    if (id !== undefined) seen.add(id);
  }
  return Array.from(seen);
}

/**
 * The same set, read straight from a canvas `Y.Doc` (the Hub's merged state): no store, no observers, nothing written. An entry that is not a map, or has a damaged kind or data, is skipped. The order is by item
 * ID, so two replicas with the same state always list the same IDs the same way.
 */
export function canvasCardItemIds(doc: Y.Doc): string[] {
  const elements = doc.getMap<Y.Map<unknown>>(ELEMENTS_MAP);
  const out = new Set<string>();
  elements.forEach((entry) => {
    if (!(entry instanceof Y.Map) || entry.get(K.kind) !== 'card') return;
    const data = entry.get(K.data);
    if (!isObject(data)) return;
    const el = { kind: 'card' as const, data };
    if (cardIsVault(el)) return;
    const id = cardItemId(el);
    if (id !== undefined) out.add(id);
  });
  return Array.from(out).sort();
}

export interface CardItemDiff {
  /** Items the canvas now references that it did not (a link is created). */
  added: string[];
  /** Items no card references any more (the link is removed). */
  removed: string[];
}

/** What changed between two sets of referenced items. */
export function cardItemDiff(before: readonly string[], after: readonly string[]): CardItemDiff {
  const b = new Set(before);
  const a = new Set(after);
  return { added: after.filter((id, i) => !b.has(id) && after.indexOf(id) === i), removed: before.filter((id, i) => !a.has(id) && before.indexOf(id) === i) };
}
