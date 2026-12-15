/**
 * Live item cards (32-SS4, Milestone 993, PD-234): the portable model. A card on a canvas REFERENCES another item by ID and never copies it: its stored data is `{ item }` (the item's ID) and, for a card to a
 * vault item, `{ item, vault: true }` (a marker the client sets when the card is made from the vault: the canvas then shows "Vault item" and never asks any source about the item). Everything a card shows
 * (title, type, up to three tags, the first lines of a note or a thumbnail) is a `CardPreview` a `CardPreviewSource` answers for the current session; it is bounded here, whatever a source returns, and is never
 * written into the document. A card never stores a title, snippet or tag list (a paste drops them); `legacyCardTitle` reads one an older document may hold, only as an export fallback.
 */
import { CANVAS_LIMITS } from '../constants.js';
import type { CanvasElement } from '../types.js';

/** What a preview is bounded to (PD-234: "title, three tags, 300 characters or one thumbnail"). */
export const CARD_PREVIEW_LIMITS = {
  titleChars: 200,
  maxTags: 3,
  tagChars: 64,
  /** The first lines of a note. */
  textChars: 300,
  /** A reference is a SHA-256 hex digest and, for a PDF, the page (always the first). */
  maxThumbBytes: 4 * 1024 * 1024,
  /** The decoded size a thumbnail may have (width times height), checked before a bitmap is made. */
  maxThumbPixels: 16_000_000,
} as const;

/** A card's size when it is placed (canvas units) and the smallest it may be resized to. */
export const CARD_SIZE = { w: 280, h: 160, minW: 120, minH: 64, maxW: 1200, maxH: 1200 } as const;

/** The most item IDs one drop, picker choice or command adds (the per-transaction cap of PD-233). */
export const CARD_ADD_MAX = CANVAS_LIMITS.maxElementsPerTransaction;

/** The closed set of card states (PD-234). */
export const CARD_STATES = ['ready', 'loading', 'tombstone', 'trashed', 'vault-locked', 'unavailable'] as const;
export type CardState = (typeof CARD_STATES)[number];

/** The item types a card can show a word for (the closed SaveSphere set plus what a missing one reads as). */
export const CARD_TYPE_KEYS = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event'] as const;
export type CardTypeKey = (typeof CARD_TYPE_KEYS)[number];

export const CARD_TYPE_LABELS: Readonly<Record<CardTypeKey, string>> = {
  note: 'Note', file: 'File', bookmark: 'Bookmark', canvas: 'Canvas', task: 'Task', journal: 'Journal', flashcard: 'Flashcard', person: 'Person', event: 'Event',
};

/** The words a card without content shows. */
export const CARD_WORDS = {
  vault: 'Vault item',
  deleted: 'Item deleted',
  unavailable: 'Item unavailable',
  loading: 'Loading…',
  untitled: 'Untitled',
} as const;

/** A thumbnail is a reference, never bytes: the image's attachment by SHA-256, or the first page of a PDF attachment. */
export interface CardThumbRef {
  kind: 'image' | 'pdf-page';
  /** The SHA-256 (lower-case hex) of the attachment's blob. */
  sha256: string;
  /** Always 0: a card shows the first page of a PDF. */
  page?: 0;
}

export interface CardPreview {
  itemId: string;
  state: CardState;
  /** Empty for a tombstone, a vault card (the words above stand in) and `loading`. */
  title: string;
  type: CardTypeKey | null;
  /** At most three. */
  tags: string[];
  /** The first lines of a note, at most 300 characters. Absent with a thumbnail. */
  text?: string;
  thumb?: CardThumbRef;
}

/**
 * Where previews come from, one implementation per surface: Hub web (the items and search APIs), the desktop (the Agent replica through the platform bridge) and Android (the replica through the bridge). `get`
 * resolves a preview and never rejects with content (a failure is `unavailable` in the answer); `subscribe` calls back when the item changed (its sync, edit, trash or restore), and the returned function stops it.
 * A source MAY return a preview of any shape: `CardPreviewCache` bounds it with `sanitizeCardPreview` before anything reads it.
 */
export interface CardPreviewSource {
  get(itemId: string, signal?: AbortSignal): Promise<CardPreview>;
  subscribe(itemId: string, onChange: () => void): () => void;
}

const SHA256 = /^[0-9a-f]{64}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

const isItemId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= CANVAS_LIMITS.maxIdLength && !/[\u0000-\u001f\u007f\s]/.test(v);

/** True for an ID a card may hold. */
export const isCardItemId = isItemId;

export function clipChars(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, Math.max(0, max - 1)).join('')}…`;
}

const oneLine = (text: string, max: number): string => clipChars(text.replace(CONTROL, '').replace(/\s+/g, ' ').trim(), max);

/** The item ID a card element references, or undefined (not a card, no data, a malformed ID). */
export function cardItemId(el: Pick<CanvasElement, 'kind' | 'data'>): string | undefined {
  if (el.kind !== 'card' || !isObject(el.data)) return undefined;
  const id = own(el.data, 'item');
  return isItemId(id) ? id : undefined;
}

/** True when a card was made for a vault item: it shows "Vault item", asks no source and creates no link. */
export function cardIsVault(el: Pick<CanvasElement, 'kind' | 'data'>): boolean {
  return el.kind === 'card' && isObject(el.data) && own(el.data, 'vault') === true;
}

/** What a new card stores: the item's ID (and the vault marker). Nothing else, ever. */
export function cardData(itemId: string, vault = false): Record<string, unknown> {
  return vault ? { item: itemId, vault: true } : { item: itemId };
}

/** The stored title of an older card (read only, as a fallback; a new card stores none). */
export function legacyCardTitle(el: Pick<CanvasElement, 'kind' | 'data'>): string {
  if (el.kind !== 'card' || !isObject(el.data)) return '';
  const t = own(el.data, 'title');
  return typeof t === 'string' ? oneLine(t, CARD_PREVIEW_LIMITS.titleChars) : '';
}

/** A preview with no content, for a state the card cannot read an item in. */
export function emptyPreview(itemId: string, state: CardState): CardPreview {
  return { itemId, state, title: '', type: null, tags: [] };
}

const isState = (v: unknown): v is CardState => typeof v === 'string' && (CARD_STATES as readonly string[]).includes(v);
const isType = (v: unknown): v is CardTypeKey => typeof v === 'string' && (CARD_TYPE_KEYS as readonly string[]).includes(v);

/**
 * Bound whatever a source returned to what a card may show: a closed state, a one-line title of at most 200 characters, up to three tags of 64, the first lines of a note cut to 300 characters (never with a
 * thumbnail), a thumbnail only as a well-formed reference. A state that cannot show content (a tombstone, `vault-locked`, `loading`, `unavailable`) is stripped to nothing, so a source can never put a vault
 * item's title or text on a card, whatever it answers. Anything malformed reads as `unavailable`.
 */
export function sanitizeCardPreview(itemId: string, raw: unknown): CardPreview {
  if (!isObject(raw)) return emptyPreview(itemId, 'unavailable');
  const stateRaw = own(raw, 'state');
  if (!isState(stateRaw)) return emptyPreview(itemId, 'unavailable');
  if (stateRaw !== 'ready' && stateRaw !== 'trashed') return emptyPreview(itemId, stateRaw);
  const title = typeof own(raw, 'title') === 'string' ? oneLine(own(raw, 'title') as string, CARD_PREVIEW_LIMITS.titleChars) : '';
  const typeRaw = own(raw, 'type');
  const out: CardPreview = { itemId, state: stateRaw, title, type: isType(typeRaw) ? typeRaw : null, tags: [] };
  const tags = own(raw, 'tags');
  if (Array.isArray(tags)) {
    for (const t of tags) {
      if (typeof t !== 'string') continue;
      const tag = oneLine(t, CARD_PREVIEW_LIMITS.tagChars);
      if (tag !== '' && !out.tags.includes(tag)) out.tags.push(tag);
      if (out.tags.length >= CARD_PREVIEW_LIMITS.maxTags) break;
    }
  }
  const thumb = own(raw, 'thumb');
  if (isObject(thumb) && (own(thumb, 'kind') === 'image' || own(thumb, 'kind') === 'pdf-page') && typeof own(thumb, 'sha256') === 'string' && SHA256.test(own(thumb, 'sha256') as string)) {
    out.thumb = own(thumb, 'kind') === 'pdf-page' ? { kind: 'pdf-page', sha256: own(thumb, 'sha256') as string, page: 0 } : { kind: 'image', sha256: own(thumb, 'sha256') as string };
  } else if (typeof own(raw, 'text') === 'string') {
    const text = clipText(own(raw, 'text') as string);
    if (text !== '') out.text = text;
  }
  return out;
}

/** The first lines of a note: line breaks kept (at most 300 characters in all), controls dropped, blank lines collapsed. */
export function clipText(text: string): string {
  const lines = text.replace(CONTROL, '').split(/\r\n|\r|\n/).map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter((l) => l !== '');
  return clipChars(lines.join('\n'), CARD_PREVIEW_LIMITS.textChars);
}

// ---- how much a card shows -------------------------------------------------------------------------------------------------------------------------------

/** The card's layout metrics in canvas units (the renderer's CSS uses the same numbers, so a spec can pin both). */
export const CARD_LAYOUT = { padding: 10, headerHeight: 22, tagsHeight: 18, lineHeight: 16, maxLines: 16 } as const;

/** How many lines of a note a card of this height shows: the height less the padding, the title row and the tag row, over the line height. A larger card shows more lines; a small one none. */
export function cardLineBudget(cardHeight: number, hasTags = false): number {
  if (!Number.isFinite(cardHeight) || cardHeight <= 0) return 0;
  const room = cardHeight - CARD_LAYOUT.padding * 2 - CARD_LAYOUT.headerHeight - (hasTags ? CARD_LAYOUT.tagsHeight : 0);
  return Math.max(0, Math.min(CARD_LAYOUT.maxLines, Math.floor(room / CARD_LAYOUT.lineHeight)));
}

/**
 * The lines of a note's preview a card of this height shows (a larger card shows more): the preview's own line breaks, cut to the line budget. A line that is too wide wraps in the renderer, and the budget
 * counts wrapped lines through the card's own height, so the renderer also clamps its box to `cardLineBudget` lines. An empty preview or a card too small for a line shows none.
 */
export function cardLines(previewText: string | undefined, cardHeight: number, hasTags = false): string[] {
  if (previewText === undefined || previewText === '') return [];
  const budget = cardLineBudget(cardHeight, hasTags);
  if (budget === 0) return [];
  return clipText(previewText).split('\n').slice(0, budget);
}

/** The words a state shows in place of a title (empty for `ready`, whose title is the item's). A trashed item shows the tombstone's words and keeps its title as a second line, so the owner knows what Restore brings back. */
export function cardStateWords(state: CardState): string {
  switch (state) {
    case 'tombstone':
    case 'trashed': return CARD_WORDS.deleted;
    case 'vault-locked': return CARD_WORDS.vault;
    case 'unavailable': return CARD_WORDS.unavailable;
    case 'loading': return CARD_WORDS.loading;
    case 'ready': return '';
  }
}

/** What a card's title row says: the item's title (or "Untitled"), else the state's words ("Item deleted", "Vault item"...). */
export function cardTitleText(p: Pick<CardPreview, 'state' | 'title'>): string {
  if (p.state === 'ready') return p.title === '' ? CARD_WORDS.untitled : p.title;
  return cardStateWords(p.state);
}

/** The second line of a trashed card: the item's title (nothing for any other state). */
export function cardSubtitle(p: Pick<CardPreview, 'state' | 'title'>): string {
  return p.state === 'trashed' ? (p.title === '' ? CARD_WORDS.untitled : p.title) : '';
}

/** The accessible name of a card ("Note: Title", "Vault item", "Item deleted: Title"...). */
export function cardAccessibleName(p: Pick<CardPreview, 'state' | 'title' | 'type'>): string {
  if (p.state === 'ready') {
    const type = p.type === null ? '' : `${CARD_TYPE_LABELS[p.type]}: `;
    return `${type}${cardTitleText(p)}`;
  }
  const sub = cardSubtitle(p);
  return sub === '' ? cardTitleText(p) : `${cardTitleText(p)}: ${sub}`;
}

/** Whether a card in this state opens its item on a tap or Enter: only an item that exists and is not in the trash (a tombstone offers Restore while it is in the trash, a vault card opens nothing). */
export function cardOpensItem(state: CardState): boolean {
  return state === 'ready';
}

/** Whether a card offers Restore: the item is in the trash and can come back. */
export function cardOffersRestore(state: CardState): boolean {
  return state === 'trashed';
}
