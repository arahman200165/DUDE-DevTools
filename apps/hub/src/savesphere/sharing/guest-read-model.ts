import { SAVESPHERE_GUEST_PAGE_LIMITS, SAVESPHERE_GUEST_TASK_PRIORITIES } from '@dude-devtools/contracts/hub';
import type {
  SaveSphereGuestBookmark, SaveSphereGuestItem, SaveSphereGuestItemDetail, SaveSphereGuestItemsResponse, SaveSphereGuestShare, SaveSphereGuestShareResponse, SaveSphereGuestTask,
} from '@dude-devtools/contracts/hub';
import { isTaskStatus } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { readStoredValue } from '../structure/store.js';
import { clampLimit, decodeCursor, encodeCursor } from '../context.js';
import { createGrantResolver } from './grant-resolver.js';
import type { GuestAccess, GuestItemAccess, GuestItemKey, GuestShareAccess } from './grant-resolver.js';
import { createGuestItemRelations } from './guest-item-relations.js';
import type { ReachEngine } from './target-reach.js';

/**
 * The guest read model (32-SS6, Milestones 1056 and 1057, PD-270): the ONLY source of what a guest is answered about shared content. Every field is picked by name into a guest shape; no owner DTO is built and no row
 * is spread. What a guest may see is decided by the grant resolver alone; this module reads columns only for the ids the resolver allowed. No document content, attachments or derived text; an item's
 * properties and links come from `guest-item-relations.ts`. Content (documents, search, files, export, history) has its own `guest-*.ts` modules (Milestone 1058), each after the same resolver.
 */
export interface GuestReadModel {
  shares(guestId: string): SaveSphereGuestShare[];
  share(guestId: string, shareId: string): SaveSphereGuestShareResponse | null;
  /** Throws `SaveSphereError('invalid')` for an unreadable cursor. */
  items(guestId: string, shareId: string, query: { notebookId?: string | undefined; cursor?: string | undefined; limit?: number | undefined }): SaveSphereGuestItemsResponse | null;
  item(guestId: string, itemId: string): SaveSphereGuestItemDetail | null;
}

const isKey = (value: unknown): value is [string, string] => Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'string');

const shareOf = (share: GuestShareAccess): SaveSphereGuestShare => ({
  shareId: share.id, kind: share.kind, title: share.title, capabilities: [...share.capabilities], expiresAt: share.expiresAt,
});

/** One page of a share's (or a public link's) items, each described by `describeGuestItem`. Null without access; throws `SaveSphereError('invalid')` for an unreadable cursor. */
export function guestItemPage(db: Db, resolve: () => GuestAccess, shareId: string, query: { notebookId?: string | undefined; cursor?: string | undefined; limit?: number | undefined }): SaveSphereGuestItemsResponse | null {
  const key = decodeCursor(query.cursor, isKey);
  const after: GuestItemKey | undefined = key === undefined ? undefined : { updatedAt: key[0], id: key[1] };
  const access = resolve();
  const page = access.itemIds({ shareId, notebookId: query.notebookId, after, limit: clampLimit(query.limit, SAVESPHERE_GUEST_PAGE_LIMITS.default, SAVESPHERE_GUEST_PAGE_LIMITS.max) });
  if (page === null) return null;
  return {
    items: page.ids.flatMap((id) => describeGuestItem(db, access, id)?.item ?? []),
    nextCursor: page.next === null ? null : encodeCursor([page.next.updatedAt, page.next.id]),
  };
}

/** A task's work fields, picked from its stored properties. */
export function guestTask(db: Db, itemId: string): SaveSphereGuestTask {
  const value = (key: string, kind: 'select' | 'date'): unknown => readStoredValue(db, itemId, `builtin:task:${key}`, kind)?.value;
  const status = value('status', 'select');
  const due = value('due', 'date');
  const priority = value('priority', 'select');
  return {
    status: isTaskStatus(status) ? status : 'todo',
    due: typeof due === 'string' ? due : null,
    priority: SAVESPHERE_GUEST_TASK_PRIORITIES.find((known) => known === priority) ?? null,
  };
}

/** The one place an item is described to a guest: null unless the resolver allows it. */
export function describeGuestItem(db: Db, access: GuestAccess, itemId: string): { item: SaveSphereGuestItem; allowed: GuestItemAccess } | null {
  const allowed = access.item(itemId);
  if (allowed === null) return null;
  const row = db.prepare('SELECT id, type, title, created_at, updated_at FROM items WHERE id = ?').get(itemId) as
    { id: string; type: SaveSphereGuestItem['type']; title: string; created_at: string; updated_at: string } | undefined;
  if (row === undefined) return null;
  const task = row.type === 'task' ? { task: guestTask(db, row.id) } : {};
  return { item: { id: row.id, type: row.type, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at, capabilities: [...allowed.capabilities], ...task }, allowed };
}

/** A bookmark's address and page details, told to a guest and to a public link's visitor; nothing for another type. */
export function guestBookmark(db: Db, item: { id: string; type: string }): { bookmark?: SaveSphereGuestBookmark } {
  if (item.type !== 'bookmark') return {};
  const row = db.prepare('SELECT url, site_name, description FROM bookmarks WHERE item_id = ?').get(item.id) as { url: string; site_name: string | null; description: string | null } | undefined;
  return row === undefined ? {} : { bookmark: { url: row.url, siteName: row.site_name, description: row.description } };
}

export function createGuestReadModel(options: { db: Db; now?: () => number; engine?: () => ReachEngine | undefined }): GuestReadModel {
  const { db } = options;
  const resolver = createGrantResolver(options);
  const relations = createGuestItemRelations(options);

  return {
    shares: (guestId) => resolver.access(guestId).shares.map(shareOf),

    share(guestId, shareId) {
      const share = resolver.access(guestId).share(shareId);
      if (share === undefined) return null;
      return { share: shareOf(share), notebooks: share.notebooks.map((n) => ({ id: n.id, name: n.name, parentId: n.parentId })) };
    },

    items: (guestId, shareId, query) => guestItemPage(db, () => resolver.access(guestId), shareId, query),

    item(guestId, itemId) {
      const access = resolver.access(guestId);
      const found = describeGuestItem(db, access, itemId);
      if (found === null) return null;
      const tags = db.prepare('SELECT t.name AS name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = ? ORDER BY t.name COLLATE NOCASE').all(itemId) as unknown as Array<{ name: string }>;
      return {
        ...found.item, tags: tags.map((t) => t.name), notebooks: found.allowed.notebooks.map((n) => ({ id: n.id, name: n.name })), ...relations(access, itemId),
        ...guestBookmark(db, found.item),
      };
    },
  };
}
