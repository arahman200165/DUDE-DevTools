import type {
  SaveSphereBacklink, SaveSphereCollectionNode, SaveSphereItem, SaveSphereItemMeta, SaveSphereItemPatch, SaveSphereItemUpdateResult, SaveSphereLink,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereView } from './savesphere-filters';

/** The Hub's blob route, written out so a template can link a download without importing the contracts runtime (a spec asserts it equals `saveSphereBlobPath`). */
const BLOB_PATH = '/api/v1/savesphere/blobs';
const SHA256 = /^[0-9a-f]{64}$/;

/** Same-origin download URL of an attachment's bytes (the cookie authenticates; the Hub decides inline versus download). Null for a malformed hash. */
export const saveSphereBlobHref = (sha256: string): string | null => (SHA256.test(sha256) ? `${BLOB_PATH}/${sha256}` : null);

export const UNTITLED = 'Untitled';

export const itemTitle = (item: Pick<SaveSphereItem, 'title'>): string => (item.title.trim() === '' ? UNTITLED : item.title);

export const TYPE_LABELS: Readonly<Record<SaveSphereItem['type'], string>> = {
  note: 'Note', file: 'File', bookmark: 'Bookmark', canvas: 'Canvas', task: 'Task', journal: 'Journal', flashcard: 'Flashcard', person: 'Person', event: 'Event',
  'secure-note': 'Secure note', credential: 'Credential', 'id-record': 'ID record',
};

/** "just now", "5 min ago", "2 h ago", "3 d ago", then the date. A future or unparsable instant reads as the date text itself. */
export function formatRelativeTime(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const seconds = Math.floor((now - then) / 1000);
  if (seconds < 0) return iso.slice(0, 10);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days < 30 ? `${days} d ago` : iso.slice(0, 10);
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GiB`;
}

/** What "awaiting text recognition" says when the pages that were tried gave a reason, and the low-confidence flag (Milestone 986, PD-230). Text labels: colour is never the only cue. */
const AWAITING_REASON_WORDS: Readonly<Record<NonNullable<SaveSphereItem['awaitingReason']>, string>> = {
  'nothing-recognized': 'Awaiting text recognition: nothing could be read on some pages',
  'page-not-rendered': 'Awaiting text recognition: page not rendered, needs the rendering component',
  'not-readable': 'Awaiting text recognition: some pages could not be read',
};

/** The third outcome of a recovered handwritten page set (Milestone 987, PD-231): not recognizable, with the reason in words. */
const NOT_RECOGNIZABLE_WORDS: Readonly<Record<NonNullable<SaveSphereItem['notRecognizableReason']>, string>> = {
  'nothing-recognized': 'Not recognizable: nothing could be read on the handwritten pages',
  'not-readable': 'Not recognizable: the handwritten pages could not be read',
};

export function recognitionFlags(item: SaveSphereItem): readonly string[] {
  const flags: string[] = [];
  if (item.awaitingTextRecognition === true) flags.push(item.awaitingReason === undefined ? 'Awaiting text recognition' : AWAITING_REASON_WORDS[item.awaitingReason]);
  if (item.lowConfidenceRecognition === true) flags.push('Low-confidence text recognition');
  if (item.notRecognizableReason !== undefined) flags.push(NOT_RECOGNIZABLE_WORDS[item.notRecognizableReason]);
  return flags;
}

/** The badges a row shows, each a text label (color is never the only cue). */
export function itemFlags(item: SaveSphereItem): readonly string[] {
  const flags: string[] = [];
  if (item.pinned) flags.push('Pinned');
  if (item.archived) flags.push('Archived');
  if (item.trashedAt !== null) flags.push(item.purgeEligible ? 'In trash, eligible for purge' : 'In trash');
  if (item.needsReview) flags.push('Needs review');
  if (item.conflictOf !== null) flags.push('Conflict copy');
  if (item.deletedEdit) flags.push('Edited after deletion');
  flags.push(...recognitionFlags(item));
  return flags;
}

export type ItemTypeIcon = 'note' | 'file' | 'bookmark' | 'canvas' | 'secure';

/** The glyph for an item type. `secure` (the padlock) is the vault types' alone; the structured kinds (task, journal, flashcard, person, event) draw the note glyph. */
export function typeIconOf(type: SaveSphereItem['type']): ItemTypeIcon {
  switch (type) {
    case 'note':
    case 'task':
    case 'journal':
    case 'flashcard':
    case 'person':
    case 'event': return 'note';
    case 'file': return 'file';
    case 'bookmark': return 'bookmark';
    case 'canvas': return 'canvas';
    case 'secure-note':
    case 'credential':
    case 'id-record': return 'secure';
  }
}

export interface ItemRowModel {
  readonly id: string;
  readonly title: string;
  readonly typeLabel: string;
  /** Which small glyph the row draws beside the type word (Milestone 994): a closed set, never a user string. */
  readonly typeIcon: ItemTypeIcon;
  /** Router commands of the row's primary link: a canvas opens its page, everything else its detail. */
  readonly link: readonly string[];
  readonly flags: readonly string[];
  readonly tags: readonly string[];
  readonly updated: string;
  readonly updatedIso: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly trashed: boolean;
  readonly needsReview: boolean;
}

/**
 * A list row or search hit can be dragged onto a canvas as an item card (Milestone 993, PD-234) unless it is in the trash (a trashed item is restored first). The vault is never in these lists, so a vault item
 * cannot be dragged from here at all. The drag carries the id only (see `startItemDrag`).
 */
export function canDragAsCard(row: Pick<ItemRowModel, 'trashed'>): boolean {
  return !row.trashed;
}

export function toItemRow(item: SaveSphereItem, now: number): ItemRowModel {
  return {
    id: item.id,
    title: itemTitle(item),
    typeLabel: TYPE_LABELS[item.type],
    typeIcon: typeIconOf(item.type),
    link: item.type === 'canvas' ? ['/savesphere', item.id, 'canvas'] : ['/savesphere', item.id],
    flags: itemFlags(item),
    tags: item.tags,
    updated: formatRelativeTime(item.updatedAt, now),
    updatedIso: item.updatedAt,
    pinned: item.pinned,
    archived: item.archived,
    trashed: item.trashedAt !== null,
    needsReview: item.needsReview,
  };
}

// ---- List maintenance (pure; the store feeds these) -------------------------------------------------------------------------------------------------

export const replaceItem = (items: readonly SaveSphereItem[], item: SaveSphereItem): readonly SaveSphereItem[] => items.map((existing) => (existing.id === item.id ? item : existing));
export const removeItem = (items: readonly SaveSphereItem[], id: string): readonly SaveSphereItem[] => items.filter((existing) => existing.id !== id);

/** Appends a page, skipping an id already shown (an edit between two pages can move an item across the cursor). */
export function appendPage(existing: readonly SaveSphereItem[], page: readonly SaveSphereItem[]): readonly SaveSphereItem[] {
  const seen = new Set(existing.map((item) => item.id));
  return [...existing, ...page.filter((item) => !seen.has(item.id))];
}

/** Whether an item belongs in the list for a view (after an edit changed its archive or trash state). */
export function itemMatchesView(item: SaveSphereItem, view: SaveSphereView): boolean {
  if (view === 'trash') return item.trashedAt !== null;
  if (item.trashedAt !== null) return false;
  return view === 'archived' ? item.archived : !item.archived;
}

// ---- Metadata edits ---------------------------------------------------------------------------------------------------------------------------------

export const patchIsEmpty = (patch: SaveSphereItemPatch): boolean => Object.keys(patch).length === 0;

/** Later wins per field (tags and collections are always the full wanted set, so a later set replaces an earlier one). */
export function mergePatches(earlier: SaveSphereItemPatch | null, later: SaveSphereItemPatch): SaveSphereItemPatch {
  return earlier === null ? { ...later } : { ...earlier, ...later };
}

/** The item as the screen shows it while a patch is still on its way to the Hub. */
export function applyPatch(item: SaveSphereItem, patch: SaveSphereItemPatch | null): SaveSphereItem {
  if (patch === null) return item;
  return {
    ...item,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
    ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
    ...(patch.collectionIds !== undefined ? { collectionIds: [...patch.collectionIds] } : {}),
  };
}

/** The metadata an edit was based on, sent as `base` so a tag or collection the owner removed stays removed when the Hub merges a stale edit (PD-159). */
export const metaOf = (item: SaveSphereItem): SaveSphereItemMeta => ({
  type: item.type, title: item.title, pinned: item.pinned, archived: item.archived, needsReview: item.needsReview, trashedAt: item.trashedAt,
  collectionIds: [...item.collectionIds], tags: [...item.tags],
});

/** What to tell the owner about a save outcome, or null when it needs no words. A merge and a conflict copy are never silent (PD-159). */
export function describeUpdateStatus(result: Pick<SaveSphereItemUpdateResult, 'status'>): string | null {
  switch (result.status) {
    case 'merged':
      return 'This item changed elsewhere, so your edit was merged with it.';
    case 'conflict-copied':
      return 'Your edit conflicted with a change made elsewhere. The other version was kept as a conflict copy in Needs review.';
    default:
      return null;
  }
}

export const toggled = (ids: readonly string[], id: string, on: boolean): readonly string[] => (on ? (ids.includes(id) ? ids : [...ids, id]) : ids.filter((existing) => existing !== id));

// ---- Collections, links, backlinks ------------------------------------------------------------------------------------------------------------------

export interface CollectionOption {
  readonly id: string;
  readonly name: string;
  readonly depth: number;
  readonly kind: 'notebook' | 'collection';
  /** "Notebook / Collection / Sub", so a flat list or a chip says where it is. */
  readonly path: string;
}

/** The collection tree flattened in display order (children after their parent, trashed ones left out), for a select or a checkbox list. */
export function flattenCollections(tree: readonly SaveSphereCollectionNode[], depth = 0, prefix = ''): readonly CollectionOption[] {
  return tree.flatMap((node) => {
    if (node.trashedAt !== null) return [];
    const path = prefix === '' ? node.name : `${prefix} / ${node.name}`;
    return [{ id: node.id, name: node.name, depth, kind: node.kind, path }, ...flattenCollections(node.children, depth + 1, path)];
  });
}

/** What a chip says for a collection an item belongs to; one that is not in the live tree is in the trash (or gone). */
export const collectionLabel = (options: readonly CollectionOption[], id: string): string => options.find((option) => option.id === id)?.path ?? 'Trashed collection';

export const LINK_KIND_LABELS: Readonly<Record<SaveSphereLink['kind'], string>> = {
  wikilink: 'Wikilink', related: 'Related', source: 'Source', 'conflict-of': 'Conflict copy of', 'derived-from': 'Derived from', property: 'Property',
};

export interface LinkRowModel {
  /** The link's own id (what edit and remove address); empty for a backlink row, which is the other item's link. */
  readonly linkId: string;
  /** The other item, or null for an unresolved wikilink. */
  readonly itemId: string | null;
  readonly label: string;
  readonly kindLabel: string;
  readonly trashed: boolean;
  /** The label the owner set, if any (what an edit starts from). */
  readonly ownLabel: string | null;
  /** True for an owner-authored `related` or `source` link, the only kind that can be relabeled or removed here. */
  readonly editable: boolean;
  /** Where a read-only link comes from, in words ("from the body", "kept by the system"), or null when it is editable. */
  readonly origin: string | null;
}

/** Only an owner-authored link of a manual kind is editable: wikilinks come from the body and the other kinds from the system. */
export const isEditableLink = (link: Pick<SaveSphereLink, 'kind' | 'source'>): boolean => link.source === 'manual' && (link.kind === 'related' || link.kind === 'source');

const linkOrigin = (link: Pick<SaveSphereLink, 'kind' | 'source'>): string | null => {
  if (isEditableLink(link)) return null;
  return link.source === 'wikilink' ? 'from the body, edit the text to change it' : 'kept by the system';
};

/** An outgoing link: the title when known, else the text the wikilink named, else an honest "Linked item". `titles` holds titles fetched best-effort. */
export function toOutgoingLinkRow(link: SaveSphereLink, titles: ReadonlyMap<string, string>): LinkRowModel {
  const known = link.toItemId === null ? undefined : titles.get(link.toItemId);
  const label = link.label ?? known ?? link.targetText ?? (link.toItemId === null ? 'Unresolved link' : 'Linked item');
  return {
    linkId: link.id, itemId: link.toItemId, label: label.trim() === '' ? UNTITLED : label, kindLabel: LINK_KIND_LABELS[link.kind], trashed: false,
    ownLabel: link.label, editable: isEditableLink(link), origin: linkOrigin(link),
  };
}

export function toBacklinkRow(backlink: SaveSphereBacklink): LinkRowModel {
  return {
    linkId: '', itemId: backlink.fromItemId, label: backlink.fromTitle.trim() === '' ? UNTITLED : backlink.fromTitle, kindLabel: LINK_KIND_LABELS[backlink.kind],
    trashed: backlink.fromTrashed, ownLabel: null, editable: false, origin: null,
  };
}

export interface BacklinkEntry {
  readonly linkId: string;
  readonly kindLabel: string;
  /** The label the link was written with, or null. */
  readonly label: string | null;
  /** The block in the source that holds the link (an opaque id, the anchor), or null for a link made by hand. */
  readonly anchor: string | null;
  /** The block of this item the link points at, or null when it points at the whole item. */
  readonly toBlockId: string | null;
  /** The words around the link in the source, or null when the source block has none. */
  readonly passage: string | null;
}

export interface BacklinkGroup {
  readonly fromItemId: string;
  readonly title: string;
  readonly trashed: boolean;
  readonly entries: readonly BacklinkEntry[];
}

/**
 * Backlinks grouped by the item they come from, in the order the sources first appear. The Hub's backlink rows carry the source's title and the block that
 * holds the link, with that block's text when it has any; the panel never invents a snippet.
 */
export function groupBacklinks(backlinks: readonly SaveSphereBacklink[]): readonly BacklinkGroup[] {
  const groups = new Map<string, { title: string; trashed: boolean; entries: BacklinkEntry[] }>();
  for (const backlink of backlinks) {
    let group = groups.get(backlink.fromItemId);
    if (group === undefined) {
      group = { title: backlink.fromTitle.trim() === '' ? UNTITLED : backlink.fromTitle, trashed: backlink.fromTrashed, entries: [] };
      groups.set(backlink.fromItemId, group);
    }
    group.entries.push({ linkId: backlink.linkId, kindLabel: LINK_KIND_LABELS[backlink.kind], label: backlink.label, anchor: backlink.fromBlockId, toBlockId: backlink.toBlockId, passage: backlink.passage ?? null });
  }
  return [...groups].map(([fromItemId, group]) => ({ fromItemId, ...group }));
}

/** The link label the owner typed, or null for "no label" (the Hub stores 1 to 200 characters or null). Over the limit is `undefined`. */
export function normalizeLinkLabel(raw: string): string | null | undefined {
  const label = raw.trim();
  if (label === '') return null;
  return label.length > 200 ? undefined : label;
}

export interface PickerCandidate {
  readonly id: string;
  readonly title: string;
}

/** Search hits or listed items as picker candidates: the open item itself is left out (an item never links to itself), and a blank title reads "Untitled". */
export function toPickerCandidates(items: readonly Pick<SaveSphereItem, 'id' | 'title'>[], excludeId?: string): readonly PickerCandidate[] {
  return items.filter((item) => item.id !== excludeId).map((item) => ({ id: item.id, title: item.title.trim() === '' ? UNTITLED : item.title }));
}

/** The item ids of outgoing links whose titles are not known yet, in order, at most `limit` (the detail fetches them best-effort). */
export function unknownLinkTargets(links: readonly SaveSphereLink[], known: ReadonlyMap<string, string>, limit = 20): readonly string[] {
  const ids: string[] = [];
  for (const link of links) {
    if (link.toItemId !== null && !known.has(link.toItemId) && !ids.includes(link.toItemId)) ids.push(link.toItemId);
    if (ids.length >= limit) break;
  }
  return ids;
}
