import { COLLECTIONS_PER_ITEM_MAX, COLLECTION_NAME_MAX_LENGTH, LINK_LABEL_MAX_LENGTH, TAGS_PER_ITEM_MAX, TAG_NAME_MAX_LENGTH, TITLE_MAX_LENGTH } from './limits.js';
import { isBlockId, isCollectionId } from './ids.js';
import type { Pins } from './organize/pins.js';
import type { ResurfaceAttr } from './resurface/model.js';

/**
 * PD-156, amended by PD-182 (32-SS3) and PD-243 (32-SS5, Milestone 1006): the closed item BASE KIND set (`canvas` joined at 32-SS4, PD-218; `task`, `journal`, `flashcard`, `person` and `event` at 32-SS5, PD-243). The type is
 * immutable after creation. `bookmark` keeps its URL fields in the Hub's `bookmarks` table and has an ordinary note body of its own; conversations and email threads are notes, not types. The five 32-SS5 kinds are note-like text
 * documents (`NOTE_LIKE_ITEM_TYPES`: a Yjs body, FTS-indexed title, attachments as a note); an OWNER-DEFINED type (PD-243) is never an enum value: its items are base kind `note` with `items.type_id` naming an `item_types` row.
 */
export const ITEM_TYPES = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event', 'secure-note', 'credential', 'id-record'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

/** The vault-only types (PD-175, PD-176): encrypted whole records, never in the change feed, FTS or a replica. */
export const VAULT_ITEM_TYPES = ['secure-note', 'credential', 'id-record'] as const;
export type VaultItemType = (typeof VAULT_ITEM_TYPES)[number];

/** The base kinds an `items` row (and an `item_types` row) can carry: every item type but the vault's. Types, properties, views and formulas attach only to these (PD-264). */
export const ITEM_BASE_KINDS = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event'] as const;
export type ItemBaseKind = (typeof ITEM_BASE_KINDS)[number];

/** The base kinds that behave as `note` everywhere a note's body matters (Milestone 1006): the note itself and the five 32-SS5 built-ins. */
export const NOTE_LIKE_ITEM_TYPES = ['note', 'task', 'journal', 'flashcard', 'person', 'event'] as const;
export type NoteLikeItemType = (typeof NOTE_LIKE_ITEM_TYPES)[number];

export function isItemBaseKind(value: unknown): value is ItemBaseKind {
  return typeof value === 'string' && (ITEM_BASE_KINDS as readonly string[]).includes(value);
}

export function isNoteLikeItemType(value: unknown): value is NoteLikeItemType {
  return typeof value === 'string' && (NOTE_LIKE_ITEM_TYPES as readonly string[]).includes(value);
}

export function isItemType(value: unknown): value is ItemType {
  return typeof value === 'string' && (ITEM_TYPES as readonly string[]).includes(value);
}

export function isVaultItemType(value: unknown): value is VaultItemType {
  return typeof value === 'string' && (VAULT_ITEM_TYPES as readonly string[]).includes(value);
}

/**
 * PD-128 and PD-159: a closed set of link kinds. `wikilink` links are derived from the document body by its writer and
 * recomputed with it; `related` and `source` are owner-authored; `conflict-of` is system-authored, from a conflict copy
 * to the item it forked from (PD-159); `derived-from` points a copy (a restore fork, an import) at what it came from; `property` (32-SS5, PD-244) is
 * system-authored from the value of a `relation` property, so backlinks, the graph and live cards see it.
 */
export const LINK_KINDS = ['wikilink', 'related', 'source', 'conflict-of', 'derived-from', 'property'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export function isLinkKind(value: unknown): value is LinkKind {
  return typeof value === 'string' && (LINK_KINDS as readonly string[]).includes(value);
}

/** Link kinds only the system writes. */
export const SYSTEM_LINK_KINDS: readonly LinkKind[] = ['wikilink', 'conflict-of', 'derived-from', 'property'];

/** Notebooks and collections hold items by reference, so one item can appear in several (PD-128). */
export const COLLECTION_KINDS = ['notebook', 'collection'] as const;
export type CollectionKind = (typeof COLLECTION_KINDS)[number];

/** The closed set of passage field kinds. The `savesphere-doc` extractor emits all of them but `annotation`, which `savesphere-pdf` derives from a `pdf-annotations` document (Milestone 976, PD-232). */
export const PASSAGE_FIELD_KINDS = ['paragraph', 'heading', 'code', 'math', 'list-item', 'task', 'quote', 'table-cell', 'ink', 'annotation'] as const;
export type PassageFieldKind = (typeof PASSAGE_FIELD_KINDS)[number];

/**
 * An item as the Hub store and the replicas share it. Timestamps are ISO-8601 UTC text (the Hub's convention). `revision`
 * is the metadata revision `basedOnRevision` refers to (PD-158). `trashedAt` starts the 30-day trash clock; the daily job
 * only sets `purgeEligible` (PD-167).
 */
export interface ItemRecord {
  id: string;
  type: ItemType;
  title: string;
  pinned: boolean;
  archived: boolean;
  needsReview: boolean;
  trashedAt: string | null;
  purgeEligible: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** IDs of the collections and notebooks the item belongs to. Add-wins per element on merge. */
  collectionIds: string[];
  /** Normalized tag names (`normalizeTagName`). Add-wins per element on merge. */
  tags: string[];
  /**
   * The owner's pinned fields (32-SS5, Milestone 1032, PD-257): the AI never overwrites a pinned field. Optional and omitted when empty, so an older replica or client that does not know pins still builds its own
   * items. Merged as a set union (`pinsMerge`), never by last writer.
   */
  pins?: Pins;
  /**
   * The owner's resurfacing choice (32-SS5, Milestone 1038, PD-259): dismissed, snoozed until, or never resurface. Optional and omitted when empty, so an older replica or client that does not know it still builds its
   * own items. Merged without a clock (`resurfaceMerge`: later dismissal, later snooze, never wins).
   */
  resurface?: ResurfaceAttr;
}

export interface CollectionRecord {
  id: string;
  kind: CollectionKind;
  name: string;
  parentId: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
  /** True only for a flashcard deck (PD-250, Milestone 1018): an ordinary collection that carries the deck flag. Absent otherwise. */
  deck?: boolean;
}

export interface TagRecord {
  name: string;
  createdAt: string;
}

/** A typed link between two items, optionally between two blocks (PD-128, PD-162). */
export interface LinkRecord {
  id: string;
  kind: LinkKind;
  sourceItemId: string;
  sourceBlockId: string | null;
  targetItemId: string;
  targetBlockId: string | null;
  label: string | null;
  /** True for links the writer derived from a document body; they are replaced whenever the body is re-extracted. */
  derived: boolean;
  createdAt: string;
}

/** One searchable text block of an item, shipped by the writer of the update (PD-158). */
export interface PassageRecord {
  itemId: string;
  blockId: string;
  fieldKind: PassageFieldKind;
  text: string;
}

/** A wikilink found in a block, as the writer ships it with a document update (before it is stored as a `LinkRecord`). */
export interface DerivedLink {
  /** The block that contains the link. */
  blockId: string;
  targetItemId: string;
  targetBlockId?: string;
  label?: string;
}

/** The metadata fields the merge and the metadata revision history cover. */
export type ItemMeta = Pick<ItemRecord, 'type' | 'title' | 'pinned' | 'archived' | 'needsReview' | 'trashedAt' | 'collectionIds' | 'tags' | 'pins' | 'resurface'>;

/** Tag identity is case-insensitive: trim, NFC, lowercase, collapse whitespace, drop one leading `#`. Null when nothing is left or the name is unusable. */
export function normalizeTagName(input: string): string | null {
  const name = input.normalize('NFC').trim().replace(/^#/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (name.length === 0 || name.length > TAG_NAME_MAX_LENGTH) return null;
  // Commas separate tags in the editor; control characters never belong in a name.
  if (/[,\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

export function isValidTitle(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TITLE_MAX_LENGTH;
}

/** A name is non-blank, within the limit and has no NUL: SQLite's `length()` stops at the first NUL, so a name that starts with one would fail the table's `length(name) >= 1` check with a raw database error instead of a closed refusal. */
export function isValidCollectionName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\u0000') && value.length <= COLLECTION_NAME_MAX_LENGTH;
}

export function isValidLinkLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= LINK_LABEL_MAX_LENGTH;
}

/** Problems with an item's metadata against the shared limits, as field names, or an empty list. */
export function validateItemMeta(meta: ItemMeta): string[] {
  const problems: string[] = [];
  if (!isItemType(meta.type)) problems.push('type');
  if (!isValidTitle(meta.title)) problems.push('title');
  if (meta.tags.length > TAGS_PER_ITEM_MAX || meta.tags.some((tag) => normalizeTagName(tag) !== tag)) problems.push('tags');
  if (meta.collectionIds.length > COLLECTIONS_PER_ITEM_MAX || meta.collectionIds.some((id) => !isCollectionId(id))) problems.push('collectionIds');
  return problems;
}

/** A block endpoint needs a valid block ID. */
export function isValidLinkEndpoints(link: Pick<LinkRecord, 'sourceBlockId' | 'targetBlockId'>): boolean {
  return (link.sourceBlockId === null || isBlockId(link.sourceBlockId)) && (link.targetBlockId === null || isBlockId(link.targetBlockId));
}
