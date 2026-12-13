import { CARD_ADD_MAX, isCardItemId } from '@dude-devtools/savesphere-canvas';

/**
 * What a drag of SaveSphere items carries (32-SS4, Milestone 993, PD-234): a custom MIME type whose value is a JSON list of item ids and NOTHING else (no title, no snippet, no tags), so a drop on the canvas
 * creates cards that hold only an id and a drop anywhere else, or on another page, learns no content. A payload is validated on drop like any other input: a closed shape, at most 300 ids (the per-transaction
 * ceiling), each a well-formed item id, duplicates removed.
 */
export const ITEM_DRAG_MIME = 'application/x-dude-savesphere-items';

const MAX_PAYLOAD_CHARS = 64 * 1024;

/** The string to put under `ITEM_DRAG_MIME`: the cleaned ids, at most 300. */
export function encodeItemDrag(ids: readonly string[]): string {
  return JSON.stringify({ items: cleanIds(ids) });
}

/** The ids of a drop payload, or an empty list when it is anything but a well-formed payload. Never throws. */
export function decodeItemDrag(raw: string | null | undefined): readonly string[] {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_PAYLOAD_CHARS) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== 'items') return [];
  const items = (value as { items: unknown }).items;
  if (!Array.isArray(items)) return [];
  return cleanIds(items);
}

/** True when a drag in progress (its `types`, readable before the drop) carries item ids. */
export function isItemDrag(types: readonly string[] | undefined): boolean {
  return (types ?? []).includes(ITEM_DRAG_MIME);
}

function cleanIds(list: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of list) {
    if (typeof id !== 'string' || !isCardItemId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= CARD_ADD_MAX) break;
  }
  return out;
}

/** Starts a drag of one item from a list row or a search hit: the id payload only, and a plain-text title so a drop into a text box still works as before. */
export function startItemDrag(event: Pick<DragEvent, 'dataTransfer'>, id: string, title: string): void {
  const data = event.dataTransfer;
  if (data === null) return;
  data.setData(ITEM_DRAG_MIME, encodeItemDrag([id]));
  data.setData('text/plain', title);
  data.effectAllowed = 'copyLink';
}
