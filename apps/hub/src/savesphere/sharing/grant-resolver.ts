import { ITEM_TYPES, can, isShareableItemType, parseStoredCapabilities, unionCapabilities } from '@dude-devtools/savesphere';
import type { ShareAccessContext, ShareAction, ShareCapability, ShareGrant, ShareTargetKind } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { SHARE_COLUMNS } from './share-service.js';
import type { ShareRow } from './share-service.js';
import { readSharingSettings } from './sharing-settings.js';
import { createTargetReach, reachPredicate } from './target-reach.js';
import type { GuestNotebook, Reach, ReachEngine } from './target-reach.js';

export type { GuestNotebook } from './target-reach.js';

/**
 * THE grant resolver (32-SS6, Milestones 1056 and 1057, PD-270, PD-271, PD-273): which shares reach an item for a guest, and therefore what the guest may do with it. Every guest read and write goes through
 * it and it decides with the portable `can()`. Deny by default.
 *
 * A live share reaches what its target names (`target-reach.ts`: an item, a notebook with its nested notebooks, the results of a saved search or view, a task list) and the items the owner explicitly
 * included. Nothing is reached when the share is expired or revoked, when its target is gone or in the trash (or a query can no longer be run as written), or when sharing is off or paused. Trashed items,
 * journal entries, flashcards and vault items are never reached, whatever a query matches. A link inside a document reaches nothing.
 *
 * `access()` reads the state as it is now and is meant to live for ONE request: a revocation, an expiry or a move out of every shared notebook takes effect on the next one. Within it each query target is
 * evaluated at most once, and not at all for an item whose other shares already give everything that share could add.
 */
export const SHAREABLE_TYPES_JSON = JSON.stringify(ITEM_TYPES.filter((type) => isShareableItemType(type)));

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

export function createGrantResolver(options: { db: Db; now?: () => number; engine?: () => ReachEngine | undefined }): GrantResolver {
  const { db } = options;
  const now = options.now ?? Date.now;
  const reachOf = createTargetReach({ db, ...(options.engine === undefined ? {} : { engine: options.engine }) });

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
      // Query shares last: a query is only run when its share could still change the answer.
      const ordered = [...live.values()].sort((a, b) => Number(a.reach.kind === 'query') - Number(b.reach.kind === 'query'));

      interface Found { grants: ShareGrant[]; notebooks: GuestNotebook[]; type: string }
      const evaluated = new Map<string, Found | null>();

      const evaluateNow = (itemId: string): Found | null => {
        const item = db.prepare('SELECT type, trashed_at FROM items WHERE id = ?').get(itemId) as { type: string; trashed_at: string | null } | undefined;
        // Trashed items are out of the read model whatever the capabilities; restoring arrives with guest editing (Milestone 1069).
        if (item === undefined || item.trashed_at !== null || !isShareableItemType(item.type) || live.size === 0) return null;
        const filed = (db.prepare('SELECT collection_id FROM collection_members WHERE item_id = ?').all(itemId) as unknown as Array<{ collection_id: string }>).map((r) => r.collection_id);
        const included = new Set((db.prepare('SELECT share_id FROM share_included_items WHERE item_id = ?').all(itemId) as unknown as Array<{ share_id: string }>).map((r) => r.share_id));
        const grants: ShareGrant[] = [];
        const held = new Set<ShareCapability>();
        const notebooks = new Map<string, GuestNotebook>();
        for (const share of ordered) {
          const { reach } = share;
          if (!included.has(share.row.id)) {
            if (reach.kind === 'item') {
              if (reach.itemId !== itemId) continue;
            } else {
              if (reach.tasksOnly && item.type !== 'task') continue;
              if (reach.kind === 'notebook') {
                if (!filed.some((id) => reach.tree.has(id))) continue;
              } else if (grants.length > 0 && share.grant.capabilities.every((c) => held.has(c))) continue;
              else if (!reach.members().has(itemId)) continue;
            }
          }
          grants.push(share.grant);
          for (const capability of share.grant.capabilities) held.add(capability);
          for (const notebook of share.view.notebooks) if (filed.includes(notebook.id) && !notebooks.has(notebook.id)) notebooks.set(notebook.id, notebook);
        }
        return grants.length === 0 ? null : { grants, notebooks: [...notebooks.values()], type: item.type };
      };

      const evaluate = (itemId: string): Found | null => {
        let found = evaluated.get(itemId);
        if (found === undefined) {
          found = evaluateNow(itemId);
          evaluated.set(itemId, found);
        }
        return found;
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
          if (notebookId !== undefined) {
            where.push('i.id IN (SELECT item_id FROM collection_members WHERE collection_id = ?)');
            params.push(notebookId);
            if (reach.kind === 'notebook' && reach.tasksOnly) where.push("i.type = 'task'");
          } else {
            const target = reachPredicate(reach);
            where.push(`(i.id IN (SELECT item_id FROM share_included_items WHERE share_id = ?) OR ${target.sql})`);
            params.push(shareId, ...target.params);
          }
          if (after !== undefined) {
            where.push('(i.updated_at < ? OR (i.updated_at = ? AND i.id > ?))');
            params.push(after.updatedAt, after.updatedAt, after.id);
          }
          // Newest change first for every kind of share: a query's own order, groups and columns are part of its definition and are not told.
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
