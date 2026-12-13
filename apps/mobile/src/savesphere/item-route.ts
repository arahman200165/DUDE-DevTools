import type { ReplicaItemType } from './types';

/**
 * Where an item opens on Android (32-SS4, Milestone 994 part B). A note, file or bookmark opens the item screen (`/savesphere/<id>`, with `?block=` for a search hit in a note); a canvas opens the canvas screen
 * (`/savesphere/canvas?item=<id>`, with `&element=<id>` for a search hit, which centres and selects that element). Pure: the list, the search, a link and a canvas card all route through it.
 */
export const CANVAS_ROUTE = '/savesphere/canvas';

/** A canvas element ID as the page's own jump reads it (`isCanvasElementId` of the canvas package: 1 to 40 of `A-Za-z0-9_-`). Anything else is not passed on. */
const ELEMENT_ID = /^[A-Za-z0-9_-]{1,40}$/;
const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const isElementId = (value: unknown): value is string => typeof value === 'string' && ELEMENT_ID.test(value);

/** The element ID of a route parameter (expo-router gives a string or a list), or undefined when it is absent or not an element ID. */
export function elementParam(value: unknown): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return isElementId(first) ? first : undefined;
}

export function canvasRoute(itemId: string, elementId?: string | null): string {
  const element = isElementId(elementId) ? `&element=${elementId}` : '';
  return `${CANVAS_ROUTE}?item=${encodeURIComponent(itemId)}${element}`;
}

/** The route that opens `itemId`. `blockId` is the passage a search hit names: a block of a note, an element of a canvas. */
export function itemRoute(type: ReplicaItemType | null | undefined, itemId: string, blockId?: string | null): string {
  if (type === 'canvas') return canvasRoute(itemId, blockId);
  return blockId ? `/savesphere/${itemId}?block=${encodeURIComponent(blockId)}` : `/savesphere/${itemId}`;
}

/** The item ID of the canvas route's parameter, or '' (the screen then says the canvas is not on this device). */
export const itemParam = (value: unknown): string => {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && ITEM_ID.test(first) ? first : '';
};
