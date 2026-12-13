import { BRIDGE_CARD_LIMITS, type ToEditorMessage } from '@dude-devtools/savesphere/bridge/index';
import { isNoteLikeItemType } from '@dude-devtools/savesphere/item';
import type { PassageRow } from '../query';
import type { ReplicaChange, ReplicaItem } from '../types';

/**
 * The bounded preview of one item for a canvas card on Android (32-SS4, Milestone 993, PD-234). The canvas WebView has no network (`connect-src 'none'`), so a card asks over the bridge
 * (`card-preview-request`) and this module answers from the replica: the item row (title, type, tags, trash state) and, for a note, the first lines of its derived passages, at most 300 characters. Pure over ports.
 *
 * Rules, each a closed answer: an item the replica does not have is `tombstone` (it was deleted or never synced; the replica holds NO vault item, so a vault ID reads the same and says nothing about the vault);
 * an item in the trash is `trashed` with its title and no body; a replica read that fails is `unavailable`. A thumbnail is not answered on this surface (the page's `image-request` is bound to the open item, so an
 * image of another item cannot be served; a file card shows its title and type), and no state word for the vault exists on the wire.
 */
export interface CardPreviewDeps {
  readonly replica: {
    getItem(itemId: string): Promise<ReplicaItem | null>;
    listPassages(itemId: string): Promise<readonly PassageRow[]>;
    onChange(listener: (change: ReplicaChange) => void): () => void;
  };
}

export type CardPreviewAnswer = Omit<Extract<ToEditorMessage, { type: 'card-preview-response' }>, 'type' | 'requestId'>;

const clip = (text: string, max: number): string => {
  // never cut a surrogate pair in half
  if (text.length <= max) return text;
  const cut = text.charCodeAt(max - 1) >= 0xd800 && text.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max;
  return text.slice(0, cut);
};
const oneLine = (text: string, max: number): string => clip(text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim(), max);

/** The first lines of a note: its passages in block order, a line each, cut to 300 characters. */
export function firstLines(passages: readonly Pick<PassageRow, 'text'>[]): string {
  const lines: string[] = [];
  let total = 0;
  for (const passage of passages) {
    const line = oneLine(passage.text, BRIDGE_CARD_LIMITS.textChars);
    if (line === '') continue;
    lines.push(line);
    total += line.length + 1;
    if (total >= BRIDGE_CARD_LIMITS.textChars) break;
  }
  return clip(lines.join('\n'), BRIDGE_CARD_LIMITS.textChars);
}

/** The card bridge knows four item types (`BRIDGE_CARD_TYPES`); the five 32-SS5 kinds are note-like, so their cards read as a note's until the bridge learns them. */
const bridgeCardType = (type: ReplicaItem['type']): 'note' | 'file' | 'bookmark' | 'canvas' => (type === 'file' || type === 'bookmark' || type === 'canvas' ? type : 'note');

export async function loadCardPreview(deps: CardPreviewDeps, itemId: string): Promise<CardPreviewAnswer> {
  try {
    const item = await deps.replica.getItem(itemId);
    if (item === null) return { itemId, state: 'tombstone' };
    const words = {
      itemId,
      title: oneLine(item.title, BRIDGE_CARD_LIMITS.titleChars),
      itemType: bridgeCardType(item.type),
      tags: item.tags.map(tag => oneLine(tag, BRIDGE_CARD_LIMITS.tagChars)).filter(tag => tag !== '').slice(0, BRIDGE_CARD_LIMITS.maxTags),
    };
    if (item.trashedAt !== null) return { state: 'trashed', ...words };
    if (!isNoteLikeItemType(item.type)) return { state: 'ready', ...words };
    const text = firstLines(await deps.replica.listPassages(itemId));
    return { state: 'ready', ...words, ...(text === '' ? {} : { text }) };
  } catch {
    return { itemId, state: 'unavailable' };
  }
}

/** The item IDs a replica change touched (`null` when it cannot say: a re-read of every shown card is then asked for). */
export function changedItemIds(change: ReplicaChange): readonly string[] | null {
  switch (change.kind) {
    case 'items': return change.itemIds;
    case 'doc': return [change.itemId];
    case 'state': return null;
    default: return [];
  }
}
