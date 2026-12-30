import { ITEM_TYPES, can, isShareableItemType, parseStoredCapabilities, unionCapabilities } from '@dude-devtools/savesphere';
import type { ShareAccessContext, ShareAction, ShareCapability, ShareGrant, ShareTargetKind } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { SHARE_COLUMNS } from './share-service.js';
import type { ShareRow } from './share-service.js';
import { readSharingSettings } from './sharing-settings.js';

/**
 * THE grant resolver (32-SS6, Milestone 1056, PD-270, PD-271, PD-273): which shares reach an item for a guest, and therefore what the guest may do with it. Every guest read and write goes through it and
 * it decides with the portable `can()`. Deny by default.
 *
 * A live share reaches: the item it names (item share); the items filed in the notebook it names or in a notebook nested in it (notebook share); only the tasks among those (notebook-backed task list); and,
 * beside the target, the items the owner explicitly included. Nothing is reached when the share is expired or revoked, when its target is gone or in the trash, or when sharing is off or paused. Trashed
 * items, journal entries, flashcards and vault items are never reached. A link inside a document reaches nothing.
 *
 * QUERY TARGETS (saved search, database view, a task list backed by a view, and so smart collections) are Milestone 1057: `reachOf` answers null for them, which drops the whole share, included items too.
 * That function is the one place 1057 adds them.
 *
 * `access()` reads the state as it is now and is meant to live for ONE request: a revocation, an expiry or a move out of every shared notebook takes effect on the next one.
 */
const SHAREABLE_TYPES_JSON = JSON.stringify(ITEM_TYPES.filter((type) => isShareableItemType(type)));

/** A notebook a guest may be told about. `parentId` never points above the shared root. */
export interface GuestNotebook {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
}

type Reach =
  | { readonly kind: 'item'; readonly itemId: string }
  | { readonly kind: 'notebook'; readonly tree: ReadonlyMap<string, GuestNotebook>; readonly rootId: string; readonly tasksOnly: boolean };

export interface GuestShareAccess {
  readonly id: string;
  readonly kind: ShareTargetKind;
  /** The name of the shared thing. */
  readonly title: string;
  readonly capabilities: readonly ShareCapability[];
  readonly expiresAt: string | null;
  /** The notebooks whose names this share discloses, parents before children: the tree of a notebook share, the root alone of a task list, none for an item. */
  readonly notebooks: readonly GuestNotebook[];
}

export interface GuestItemAccess {
  readonly capabilities: readonly ShareCapability[];
  /** The disclosed notebooks, of the shares reaching the item, that it is filed in. */
  readonly notebooks: readonly GuestNotebook[];
}

export interface GuestItemKey {
  readonly updatedAt: string;
  readonly id: string;
}

export interface GuestAccess {
  /** The guest's live shares that reach something, oldest first. */
  readonly shares: readonly GuestShareAccess[];
  share(shareId: string): GuestShareAccess | undefined;
  /** Null when the guest cannot reach the item (which includes an item that does not exist). */
  item(itemId: string): GuestItemAccess | null;
  can(itemId: string, action: ShareAction): boolean;
  /**
   * The ids a share reaches, newest change first, after `after`, at most `limit`, with the key to continue from (null at the end). `notebookId` narrows to the items filed directly in one of the share's
   * disclosed notebooks. Null for a share or notebook the guest has no access to.
   */
  itemIds(query: { shareId: string; notebookId?: string | undefined; after?: GuestItemKey | undefined; limit: number }): { ids: string[]; next: GuestItemKey | null } | null;
}

export interface GrantResolver {
  access(guestId: string): GuestAccess;
}

interface LiveShare {
  row: ShareRow;
  view: GuestShareAccess;
  grant: ShareGrant;
  reach: Reach;
}

export function createGrantResolver(options: { db: Db; now?: () => number }): GrantResolver {
  const { db } = options;
  const now = options.now ?? Date.now;

  const itemFacts = (itemId: string): { type: string; title: string; trashed_at: string | null } | undefined =>
    db.prepare('SELECT type, title, trashed_at FROM items WHERE id = ?').get(itemId) as { type: string; title: string; trashed_at: string | null } | undefined;

  /** The live, non-smart notebooks at and under `rootId`, parents first. A trashed or smart notebook cuts its whole subtree. */
  const notebookTree = (rootId: string): Map<string, GuestNotebook> => {
    const rows = db.prepare(
      `WITH RECURSIVE smart(id) AS (SELECT smart_collection_of FROM saved_searches WHERE smart_collection_of IS NOT NULL AND deleted_at IS NULL AND conflict_of IS NULL),
       tree(id, parent_id, name, sort, depth) AS (
         SELECT id, NULL, name, sort, 0 FROM collections WHERE id = ? AND trashed_at IS NULL AND id NOT IN smart
         UNION ALL SELECT c.id, c.parent_id, c.name, c.sort, tree.depth + 1 FROM collections c JOIN tree ON c.parent_id = tree.id WHERE c.trashed_at IS NULL AND c.id NOT IN smart AND tree.depth < 32)
       SELECT id, parent_id, name FROM tree ORDER BY depth, sort, name COLLATE NOCASE, id`,
    ).all(rootId) as unknown as Array<{ id: string; parent_id: string | null; name: string }>;
    return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, parentId: r.parent_id }]));
  };

  /** What a share points at and what that discloses, or null: unavailable target, or a query target (Milestone 1057). */
  const reachOf = (row: ShareRow): { reach: Reach; title: string; notebooks: GuestNotebook[] } | null => {
    switch (row.target_kind) {
      case 'item': {
        const item = itemFacts(row.item_id!);
        if (item === undefined || item.trashed_at !== null || !isShareableItemType(item.type)) return null;
        return { reach: { kind: 'item', itemId: row.item_id! }, title: item.title, notebooks: [] };
      }
      case 'notebook':
      case 'task-list': {
        if (row.collection_id === null) return null; // a view-backed task list: Milestone 1057
        const tree = notebookTree(row.collection_id);
        const root = tree.get(row.collection_id);
        if (root === undefined) return null;
        const tasksOnly = row.target_kind === 'task-list';
        return { reach: { kind: 'notebook', tree, rootId: root.id, tasksOnly }, title: root.name, notebooks: tasksOnly ? [root] : [...tree.values()] };
      }
      case 'saved-search':
      case 'view':
        return null; // Milestone 1057
      default:
        return null;
    }
  };

  return {
    access(guestId) {
      const context: ShareAccessContext = { now: now(), sharing: readSharingSettings(db) };
      const rows = db.prepare(
        `SELECT ${SHARE_COLUMNS.split(', ').map((c) => `s.${c}`).join(', ')} FROM share_members m JOIN shares s ON s.id = m.share_id WHERE m.guest_id = ? AND s.revoked_at IS NULL ORDER BY s.created_at, s.id`,
      ).all(guestId) as unknown as ShareRow[];

      const live = new Map<string, LiveShare>();
      for (const row of rows) {
        const grant: ShareGrant = { shareId: row.id, capabilities: parseStoredCapabilities(row.capabilities), expiresAt: row.expires_at, revokedAt: row.revoked_at };
        // Expired, or sharing off or paused: the portable rule refuses even `read` on an ordinary item, so the share is not there.
        if (!can([grant], 'read', { type: 'note', trashed: false, vault: false }, context)) continue;
        const target = reachOf(row);
        if (target === null) continue;
        live.set(row.id, {
          row, grant, reach: target.reach,
          view: { id: row.id, kind: row.target_kind, title: target.title, capabilities: grant.capabilities, expiresAt: row.expires_at, notebooks: target.notebooks },
        });
      }

      const evaluate = (itemId: string): { grants: ShareGrant[]; notebooks: GuestNotebook[]; type: string } | null => {
        const item = itemFacts(itemId);
        // Trashed items are out of the read model whatever the capabilities; restoring arrives with guest editing (Milestone 1069).
        if (item === undefined || item.trashed_at !== null || live.size === 0) return null;
        const filed = (db.prepare('SELECT collection_id FROM collection_members WHERE item_id = ?').all(itemId) as unknown as Array<{ collection_id: string }>).map((r) => r.collection_id);
        const included = new Set((db.prepare('SELECT share_id FROM share_included_items WHERE item_id = ?').all(itemId) as unknown as Array<{ share_id: string }>).map((r) => r.share_id));
        const grants: ShareGrant[] = [];
        const notebooks = new Map<string, GuestNotebook>();
        for (const share of live.values()) {
          const { reach } = share;
          const byTarget = reach.kind === 'item'
            ? reach.itemId === itemId
            : (!reach.tasksOnly || item.type === 'task') && filed.some((id) => reach.tree.has(id));
          if (!byTarget && !included.has(share.row.id)) continue;
          grants.push(share.grant);
          for (const notebook of share.view.notebooks) if (filed.includes(notebook.id) && !notebooks.has(notebook.id)) notebooks.set(notebook.id, notebook);
        }
        return grants.length === 0 ? null : { grants, notebooks: [...notebooks.values()], type: item.type };
      };

      const facts = (type: string) => ({ type, trashed: false, vault: false });

      return {
        shares: [...live.values()].map((share) => share.view),
        share: (shareId) => live.get(shareId)?.view,
        item(itemId) {
          const found = evaluate(itemId);
          if (found === null || !can(found.grants, 'read', facts(found.type), context)) return null;
          return { capabilities: unionCapabilities(found.grants.map((g) => g.capabilities)), notebooks: found.notebooks };
        },
        can(itemId, action) {
          const found = evaluate(itemId);
          return found !== null && can(found.grants, action, facts(found.type), context);
        },
        itemIds({ shareId, notebookId, after, limit }) {
          const share = live.get(shareId);
          if (share === undefined) return null;
          const { reach } = share;
          if (notebookId !== undefined && !share.view.notebooks.some((n) => n.id === notebookId)) return null;
          const where: string[] = ['i.trashed_at IS NULL', 'i.type IN (SELECT value FROM json_each(?))'];
          const params: Array<string | number> = [SHAREABLE_TYPES_JSON];
          const filedIn = 'i.id IN (SELECT item_id FROM collection_members WHERE collection_id IN (SELECT value FROM json_each(?)))';
          if (notebookId !== undefined) {
            where.push(filedIn);
            params.push(JSON.stringify([notebookId]));
            if (reach.kind === 'notebook' && reach.tasksOnly) where.push("i.type = 'task'");
          } else {
            const any: string[] = ['i.id IN (SELECT item_id FROM share_included_items WHERE share_id = ?)'];
            params.push(shareId);
            if (reach.kind === 'item') {
              any.push('i.id = ?');
              params.push(reach.itemId);
            } else {
              any.push(reach.tasksOnly ? `(i.type = 'task' AND ${filedIn})` : filedIn);
              params.push(JSON.stringify([...reach.tree.keys()]));
            }
            where.push(`(${any.join(' OR ')})`);
          }
          if (after !== undefined) {
            where.push('(i.updated_at < ? OR (i.updated_at = ? AND i.id > ?))');
            params.push(after.updatedAt, after.updatedAt, after.id);
          }
          const rows = db.prepare(`SELECT i.id, i.updated_at FROM items i WHERE ${where.join(' AND ')} ORDER BY i.updated_at DESC, i.id LIMIT ?`)
            .all(...params, limit + 1) as unknown as Array<{ id: string; updated_at: string }>;
          const page = rows.slice(0, limit);
          const last = page.at(-1);
          return { ids: page.map((r) => r.id), next: rows.length > limit && last !== undefined ? { updatedAt: last.updated_at, id: last.id } : null };
        },
      };
    },
  };
}
