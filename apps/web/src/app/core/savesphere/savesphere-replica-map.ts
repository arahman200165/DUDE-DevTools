import type {
  SaveSphereAttachment, SaveSphereBacklink, SaveSphereCollection, SaveSphereCollectionNode, SaveSphereItem, SaveSphereItemListOptions, SaveSphereLink,
  SaveSphereSearchHit, SaveSphereSearchOptions, SaveSphereTag,
} from '@dude-devtools/contracts/hub';
import type {
  SaveSphereLocalAttachment, SaveSphereLocalBacklink, SaveSphereLocalCollection, SaveSphereLocalItem, SaveSphereLocalItemFilter, SaveSphereLocalItemSave,
  SaveSphereLocalLink, SaveSphereLocalSearchHit, SaveSphereLocalSearchOptions, SaveSphereLocalTag,
} from '@dude-devtools/contracts';
import type { SaveStatus } from '@dude-devtools/savesphere/save-state';
import { SaveSphereError, type SaveSphereAttachmentWithCopy } from './savesphere.port';

/**
 * Pure mappings between the desktop replica's wire rows (`SaveSphereLocal*`, `@dude-devtools/contracts` device-store) and the rows the SaveSphere port speaks (the
 * Hub's owner contract), so the screens never learn which host answered. No Yjs and no Angular: this file is in the eager chunk with the adapter.
 */

const EPOCH = '1970-01-01T00:00:00.000Z';

export const localToItem = (item: SaveSphereLocalItem): SaveSphereItem => ({
  id: item.id, type: item.type, title: item.title, pinned: item.pinned, archived: item.archived, needsReview: item.needsReview, trashedAt: item.trashedAt,
  purgeEligible: item.purgeEligible, revision: item.revision, createdAt: item.createdAt, updatedAt: item.updatedAt, collectionIds: [...item.collectionIds],
  tags: [...item.tags], deletedEdit: item.deletedEdit, conflictOf: item.conflictOf, createdByDevice: item.createdByDevice,
  ...(item.typeId === undefined ? {} : { typeId: item.typeId }),
  ...(item.pins === undefined ? {} : { pins: item.pins }),
  ...(item.resurface === undefined ? {} : { resurface: item.resurface }),
});

export const localToCollection = (row: SaveSphereLocalCollection): SaveSphereCollection => ({
  id: row.id, kind: row.parentId === null ? 'notebook' : 'collection', name: row.name, parentId: row.parentId, sort: row.sort, revision: row.revision,
  createdAt: row.createdAt, updatedAt: row.updatedAt, trashedAt: row.trashedAt,
});

/** The live tree (a trashed collection and everything under it is left out, like the Hub's tree route), siblings by `sort` then name. */
export function buildCollectionTree(rows: readonly SaveSphereLocalCollection[]): SaveSphereCollectionNode[] {
  const live = rows.filter((row) => row.trashedAt === null);
  const children = new Map<string | null, SaveSphereLocalCollection[]>();
  const ids = new Set(live.map((row) => row.id));
  for (const row of live) {
    // A child whose parent is trashed or unknown is not reachable from a root.
    const parent = row.parentId !== null && !ids.has(row.parentId) ? undefined : row.parentId;
    if (parent === undefined) continue;
    const list = children.get(parent) ?? [];
    list.push(row);
    children.set(parent, list);
  }
  const node = (row: SaveSphereLocalCollection): SaveSphereCollectionNode => ({
    ...localToCollection(row),
    children: (children.get(row.id) ?? []).sort(bySort).map(node),
  });
  return (children.get(null) ?? []).sort(bySort).map(node);
}

const bySort = (a: SaveSphereLocalCollection, b: SaveSphereLocalCollection): number => a.sort - b.sort || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** A replica tag may not have a Hub id yet (created offline); a stable key stands in, and rename and merge (which need the real id) are Hub-only. */
export const localToTag = (tag: SaveSphereLocalTag): SaveSphereTag => ({ id: tag.id ?? `local:${tag.name}`, name: tag.name, createdAt: EPOCH, itemCount: tag.itemCount });

export const localToLink = (link: SaveSphereLocalLink): SaveSphereLink => ({
  id: link.linkId, kind: link.kind as SaveSphereLink['kind'], source: link.source === 'wikilink' ? 'wikilink' : 'manual', fromItemId: link.fromItemId,
  fromBlockId: link.fromBlockId, toItemId: link.toItemId, toBlockId: link.toBlockId, targetText: link.targetText, label: link.label, createdAt: link.createdAt,
});

export const localToBacklink = (link: SaveSphereLocalBacklink): SaveSphereBacklink => ({
  passage: link.passage ?? null,
  linkId: link.linkId, kind: link.kind as SaveSphereBacklink['kind'], source: link.source === 'wikilink' ? 'wikilink' : 'manual', label: link.label,
  fromItemId: link.fromItemId, fromTitle: link.fromTitle, fromTrashed: link.fromTrashed, fromBlockId: link.fromBlockId, toBlockId: link.toBlockId, createdAt: link.createdAt,
});

export const localToAttachment = (row: SaveSphereLocalAttachment): SaveSphereAttachmentWithCopy => ({
  localCopy: row.blob, id: row.id, itemId: row.itemId, sha256: row.sha256, name: row.name, mediaType: row.mediaType, size: row.size, role: row.role as SaveSphereAttachment['role'],
  trashedAt: row.trashedAt, revision: 1, createdAt: row.createdAt,
});

/** The Hub's `trashed` option: unset or false is the live rows, true only the trashed, `any` both. */
export function filterTrashed<T extends { readonly trashedAt: string | null }>(rows: readonly T[], trashed: boolean | 'any' | undefined): T[] {
  if (trashed === 'any') return [...rows];
  return rows.filter((row) => (trashed === true ? row.trashedAt !== null : row.trashedAt === null));
}

export const localToHit = (hit: SaveSphereLocalSearchHit): SaveSphereSearchHit => ({
  item: localToItem(hit.item), score: hit.score, titleRanges: hit.titleRanges.map((r) => ({ start: r.start, end: r.end })),
  snippet: hit.snippet === null ? null : {
    blockId: hit.snippet.blockId, kind: hit.snippet.kind, text: hit.snippet.text, ranges: hit.snippet.ranges.map((r) => ({ start: r.start, end: r.end })),
    ...(hit.snippet.attachmentId === undefined ? {} : { attachmentId: hit.snippet.attachmentId }),
  },
});

export const DEFAULT_LIST_LIMIT = 50;

/** The list options a screen passes, as the replica's offset-paged filter. `cursor` is an offset the previous page returned. */
export function toLocalFilter(options: SaveSphereItemListOptions | undefined, extra?: { needsReview?: boolean; limit?: number }): { filter: SaveSphereLocalItemFilter; offset: number; limit: number } {
  const o = options ?? {};
  const limit = Math.min(extra?.limit ?? o.limit ?? DEFAULT_LIST_LIMIT, 499);
  const offset = parseCursor(o.cursor);
  const filter: SaveSphereLocalItemFilter = { limit: limit + 1, offset };
  if (o.collectionId !== undefined) filter.collectionId = o.collectionId;
  if (o.includeDescendants !== undefined) filter.includeDescendants = o.includeDescendants;
  if (o.tag !== undefined) filter.tag = o.tag;
  if (o.type !== undefined) filter.type = o.type;
  if (o.pinned !== undefined) filter.pinned = o.pinned;
  if (o.archived !== undefined) filter.archived = o.archived;
  if (o.trashed !== undefined) filter.trashed = o.trashed;
  if (o.needsReview !== undefined || extra?.needsReview !== undefined) filter.needsReview = extra?.needsReview ?? o.needsReview;
  if (o.sort !== undefined) filter.sort = o.sort;
  if (o.direction !== undefined) filter.direction = o.direction;
  return { filter, offset, limit };
}

function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const n = Number(cursor);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/** One page from a `limit + 1` read: the extra row only says there is more. */
export function pageOf(rows: readonly SaveSphereLocalItem[], offset: number, limit: number): { items: SaveSphereItem[]; nextCursor: string | null } {
  const more = rows.length > limit;
  return { items: rows.slice(0, limit).map(localToItem), nextCursor: more ? String(offset + limit) : null };
}

export function toLocalSearchOptions(options: SaveSphereSearchOptions | undefined): SaveSphereLocalSearchOptions {
  const out: SaveSphereLocalSearchOptions = {};
  const o = options ?? {};
  if (o.type !== undefined) out.type = o.type;
  if (o.tag !== undefined) out.tag = o.tag;
  if (o.collectionId !== undefined) out.collectionId = o.collectionId;
  if (o.includeDescendants !== undefined) out.includeDescendants = o.includeDescendants;
  if (o.from !== undefined) out.from = o.from;
  if (o.to !== undefined) out.to = o.to;
  if (o.dateField !== undefined) out.dateField = o.dateField;
  if (o.archived !== undefined) out.archived = o.archived;
  if (o.trashed !== undefined) out.trashed = o.trashed;
  if (o.limit !== undefined) out.limit = Math.min(o.limit, 50);
  if (o.offset !== undefined) out.offset = Math.min(o.offset, 500);
  return out;
}

// ---- Save state --------------------------------------------------------------------------------------------------------------------------------------

/**
 * The replica's per-item state as the PD-164 chip input (`SaveStatus`). Unlike the web, a desktop has `locally saved` (written to the replica, not yet at the Hub),
 * then `pending upload` while the Agent is sending it, then `saved to Hub`; `failed` when the Hub refused it or a local write failed. `outstanding` counts the
 * metadata operations and document updates the Hub has not acknowledged.
 */
export function saveStatusFromReplica(save: Pick<SaveSphereLocalItemSave, 'state' | 'outstanding'>): SaveStatus {
  return { state: save.state, outstanding: Math.max(0, save.outstanding) };
}

// ---- Errors ------------------------------------------------------------------------------------------------------------------------------------------

/** Said for every operation the desktop copy cannot do offline (history, purge, files, collection and link authoring, tag rename and merge): fixed text, honest. */
export const NEEDS_HUB_MESSAGE = 'This needs the Hub, and the desktop copy works without it. Open DUDE-DevTools from your Hub in a browser to do this.';
const COPY_OFF_MESSAGE = 'SaveSphere is not turned on for this device. Turn it on in Settings > Sync.';
const NO_ANSWER_MESSAGE = 'The SaveSphere copy on this device did not answer. Try again; if it keeps failing, restart DUDE-DevTools.';
/** The Hub answers 409 `unavailable` on every replica route until its SaveSphere storage exists (the agent reports it as `hub-unavailable`). */
const HUB_STORAGE_MISSING_MESSAGE = "The Hub's SaveSphere storage isn't set up yet. Run Set up this Hub's platform in Settings > Environment & Hub, then try again.";
const REFUSED_MESSAGE ='The SaveSphere copy on this device refused the request.';

/** A file the replica does not hold and could not fetch: the Hub is out of reach or the file does not fit the storage budget (`blob-unavailable`). */
export const BLOB_UNAVAILABLE_MESSAGE = 'This file is not downloaded to this device, and it could not be fetched. It needs the Hub (you may be offline) or a larger storage budget in Settings > Sync.';
export const ATTACHMENT_TOO_LARGE_MESSAGE = 'This file is larger than DUDE-DevTools opens in memory (256 MiB). It is kept in the local copy but cannot be shown or saved from here; open it from the Hub in a browser.';

const UNAVAILABLE_CODES = new Set(['consent-required', 'not-enabled', 'not-confirmed', 'category-off', 'replica-unavailable', 'unavailable']);

/** An Agent error result (`{ code, message }`) or a thrown IPC failure as a `SaveSphereError` with a fixed sentence (no Agent or user text reaches a live region). */
export function mapReplicaError(error: { readonly code: string; readonly message?: string } | undefined): SaveSphereError {
  if (error === undefined) return new SaveSphereError('unreachable', NO_ANSWER_MESSAGE);
  const code = error.code;
  if (code === 'not-found') return new SaveSphereError('not-found', 'That item no longer exists.', code);
  if (UNAVAILABLE_CODES.has(code)) return new SaveSphereError('unavailable', COPY_OFF_MESSAGE, code);
  if (code === 'blob-unavailable') return new SaveSphereError('unavailable', BLOB_UNAVAILABLE_MESSAGE, code);
  if (code === 'hub-unavailable') return new SaveSphereError('unavailable', HUB_STORAGE_MISSING_MESSAGE, code);
  if (code === 'too-large') return new SaveSphereError('too-large', 'That is too large for the local copy to accept.', code);
  if (code === 'hub-unreachable' || code === 'internal' || code === 'timeout') return new SaveSphereError('unreachable', NO_ANSWER_MESSAGE, code);
  return new SaveSphereError('rejected', REFUSED_MESSAGE, code);
}
