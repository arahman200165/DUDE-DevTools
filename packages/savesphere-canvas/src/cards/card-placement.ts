/**
 * Placing cards (Milestone 993, PD-234): from a drop, the picker or the command. Each item ID becomes one `card` element of the default size on a small grid from the drop point, in the frame under it, all in
 * ONE undo step. The caps of PD-233 are the store's and are checked BEFORE anything is written: at most 300 cards in one go (one transaction each 300), never past 10,000 elements. Vault IDs make `vault` cards.
 */
import { CANVAS_LIMITS } from '../constants.js';
import { CanvasError } from '../errors.js';
import type { CanvasHistory } from '../interaction/history.js';
import type { CanvasStore } from '../store.js';
import type { ElementInit, Vec } from '../types.js';
import { CARD_ADD_MAX, CARD_SIZE, cardData, isCardItemId } from './card-model.js';

export interface CardPlacement {
  itemIds: readonly string[];
  /** The world point of the first card's top-left corner. */
  at: Vec;
  /** The IDs that are vault items (their cards carry the vault marker). */
  vaultIds?: ReadonlySet<string>;
  /** The frame the cards go in, when the point is inside one. */
  parent?: string;
  newId: () => string;
}

/** The distinct, valid IDs of a request, in order, at most `CARD_ADD_MAX`. */
export function cleanCardIds(itemIds: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const id of itemIds) {
    if (!isCardItemId(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= CARD_ADD_MAX) break;
  }
  return out;
}

const COLUMNS = 3;
const GAP = 20;

/** The element inits for the cards, on a grid of three columns from the point. */
export function planCards(p: CardPlacement): ElementInit[] {
  return cleanCardIds(p.itemIds).map((item, i) => {
    const col = i % COLUMNS;
    const row = Math.floor(i / COLUMNS);
    return {
      id: p.newId(),
      kind: 'card',
      transform: [p.at[0] + col * (CARD_SIZE.w + GAP), p.at[1] + row * (CARD_SIZE.h + GAP)] as Vec,
      w: CARD_SIZE.w,
      h: CARD_SIZE.h,
      data: cardData(item, p.vaultIds?.has(item) === true),
      ...(p.parent === undefined ? {} : { parent: p.parent }),
    } satisfies ElementInit;
  });
}

/**
 * Add the cards as one undo step. Refused whole, with nothing written, when they would take the canvas past 10,000 elements (`too-many-elements`, "Continue in a new canvas"). Returns the new element IDs.
 * Cards are added in transactions of at most 300 inside the one step.
 */
export function addCards(store: CanvasStore, history: CanvasHistory, p: CardPlacement): string[] {
  const inits = planCards(p);
  if (inits.length === 0) return [];
  if (store.usage().elements + inits.length > CANVAS_LIMITS.maxElements) throw new CanvasError('too-many-elements', `canvas: a canvas holds at most ${CANVAS_LIMITS.maxElements} elements`);
  const ids: string[] = [];
  history.groupChunked(inits, (chunk) => ids.push(...store.addMany(chunk)));
  return ids;
}
