import { shareState } from '@dude-devtools/savesphere';
import type { SaveSphereShareMarksResponse, SaveSphereShareOverviewResponse, SaveSphereShareTarget } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_GUEST_ACTIVITY_ACTIONS, SAVESPHERE_GUEST_ACTIVITY_ROWS_MAX } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { PUBLIC_LINK_COLUMNS } from './link-service.js';
import type { PublicLinkRow } from './link-service.js';
import { SHARE_COLUMNS, targetOf } from './share-service.js';
import type { ShareRow } from './share-service.js';
import { createTargetReach, reachPredicate } from './target-reach.js';
import type { ReachEngine, ReachedTarget, TargetColumns } from './target-reach.js';

/**
 * What the owner's screens mark as shared or guest-written (32-SS6, Milestone 1078; PD-271, PD-279, PD-280). Reads only. "Shared" is what the SAME reach as the grant resolver and the public read model
 * says about every share and link that is not revoked or expired (`target-reach.ts`), whether sharing is on or paused: marking a thing that nobody can open just now is the safe mistake.
 */
interface LiveGrant {
  readonly kind: 'people' | 'link';
  readonly reached: ReachedTarget;
  readonly included: ReadonlySet<string>;
  readonly target: TargetColumns;
}

type Via = SaveSphereShareMarksResponse['items'][number]['via'][number];

export function createShareMarks(options: { db: Db; engine?: () => ReachEngine | undefined; now: () => number }) {
  const { db } = options;
  const reach = createTargetReach({ db, engine: options.engine });
  const shareRows = (): ShareRow[] => db.prepare(`SELECT ${SHARE_COLUMNS} FROM shares WHERE revoked_at IS NULL ORDER BY created_at, id`).all() as unknown as ShareRow[];
  const linkRows = (): PublicLinkRow[] => db.prepare(`SELECT ${PUBLIC_LINK_COLUMNS} FROM public_links WHERE revoked_at IS NULL ORDER BY created_at, id`).all() as unknown as PublicLinkRow[];
  const live = (row: { expires_at: string | null }): boolean => shareState({ expiresAt: row.expires_at, revokedAt: null }, options.now()) === 'live';
  const columnsKey = (t: TargetColumns): string => `${t.target_kind}:${t.item_id ?? t.collection_id ?? t.saved_search_id ?? t.view_id ?? ''}:${t.view_id === null ? '' : 'view'}`;

  /** Each live share and link with what it reaches; a query target is run once however many shares name it. A target that reaches nothing is left out, included items too. */
  function grants(): LiveGrant[] {
    const reached = new Map<string, ReachedTarget | null>();
    const reachedOf = (row: TargetColumns): ReachedTarget | null => {
      const key = columnsKey(row);
      let found = reached.get(key);
      if (found === undefined) reached.set(key, found = reach(row));
      return found;
    };
    const included = (table: 'share_included_items' | 'public_link_included_items', column: 'share_id' | 'link_id', id: string): Set<string> =>
      new Set((db.prepare(`SELECT item_id FROM ${table} WHERE ${column} = ?`).all(id) as unknown as Array<{ item_id: string }>).map((r) => r.item_id));
    const out: LiveGrant[] = [];
    for (const row of shareRows()) {
      const found = live(row) ? reachedOf(row) : null;
      if (found !== null) out.push({ kind: 'people', reached: found, included: included('share_included_items', 'share_id', row.id), target: row });
    }
    for (const row of linkRows()) {
      const found = live(row) ? reachedOf(row) : null;
      if (found !== null) out.push({ kind: 'link', reached: found, included: included('public_link_included_items', 'link_id', row.id), target: row });
    }
    return out;
  }

  const nameOf = (target: SaveSphereShareTarget): string => {
    const [sql, id] = target.kind === 'item' ? ['SELECT title AS name FROM items WHERE id = ?', target.id]
      : target.kind === 'saved-search' ? ['SELECT COALESCE((SELECT c.name FROM collections c WHERE c.id = s.smart_collection_of), s.name) AS name FROM saved_searches s WHERE s.id = ? AND s.deleted_at IS NULL', target.id]
        : target.kind === 'view' || (target.kind === 'task-list' && target.source === 'view') ? ['SELECT name FROM views WHERE id = ? AND deleted_at IS NULL', target.id]
          : ['SELECT name FROM collections WHERE id = ?', target.id];
    return (db.prepare(sql).get(id) as { name: string } | undefined)?.name ?? '';
  };

  /** What guests did, newest first, grouped per guest and item or notebook per hour (PD-279). Owner only, so it names the item. */
  const activity = (): SaveSphereShareOverviewResponse['activity'] => (db.prepare(
    `SELECT a.guest_id AS guestId, a.item_id AS itemId, a.collection_id AS collectionId, COALESCE(i.title, c.name, '') AS name, MAX(a.at) AS at, json_group_array(a.action) AS actions
       FROM guest_activity a LEFT JOIN items i ON i.id = a.item_id LEFT JOIN collections c ON c.id = a.collection_id
      GROUP BY a.guest_id, a.item_id, a.collection_id, substr(a.at, 1, 13) ORDER BY at DESC, MAX(a.seq) DESC LIMIT ?`,
  ).all(SAVESPHERE_GUEST_ACTIVITY_ROWS_MAX) as unknown as Array<{ guestId: string; itemId: string | null; collectionId: string | null; name: string; at: string; actions: string }>)
    .map((row) => ({ ...row, actions: SAVESPHERE_GUEST_ACTIVITY_ACTIONS.filter((action) => (JSON.parse(row.actions) as string[]).includes(action)) }));

  return {
    /** The notebooks (nested ones included), views and saved searches a live share or link reaches, for a replica's marks (Milestone 1080). */
    targetMarks(): Array<{ kind: 'collection' | 'view' | 'saved-search'; id: string; people: boolean; link: boolean; tasksOnly: boolean }> {
      const found = new Map<string, { kind: 'collection' | 'view' | 'saved-search'; id: string; people: boolean; link: boolean; tasksOnly: boolean }>();
      for (const grant of grants()) {
        const { reach: r } = grant.reached;
        const query = grant.target.view_id ?? grant.target.saved_search_id;
        const targets: Array<['collection' | 'view' | 'saved-search', string, boolean]> = r.kind === 'notebook' ? [...r.tree.keys()].map((id) => ['collection', id, r.tasksOnly])
          : query === null ? [] : [[grant.target.view_id === null ? 'saved-search' : 'view', query, false]];
        for (const [kind, id, tasksOnly] of targets) {
          const entry = found.get(`${kind}:${id}`) ?? { kind, id, people: false, link: false, tasksOnly: true };
          entry[grant.kind] = true;
          entry.tasksOnly &&= tasksOnly;
          found.set(`${kind}:${id}`, entry);
        }
      }
      return [...found.values()];
    },

    overview(): SaveSphereShareOverviewResponse {
      const targets = new Map<string, SaveSphereShareOverviewResponse['targets'][number]>();
      for (const row of [...shareRows(), ...linkRows()]) {
        const target = targetOf(row) as SaveSphereShareTarget;
        targets.set(columnsKey(row), { target, name: nameOf(target) });
      }
      const notebooks = new Map<string, SaveSphereShareOverviewResponse['notebooks'][number]>();
      for (const grant of grants()) {
        const { reach: r } = grant.reached;
        if (r.kind !== 'notebook') continue;
        for (const notebookId of r.tree.keys()) {
          const entry = notebooks.get(notebookId) ?? { notebookId, people: false, link: false, tasksOnly: true };
          entry[grant.kind] = true;
          entry.tasksOnly &&= r.tasksOnly;
          notebooks.set(notebookId, entry);
        }
      }
      const named = (table: 'collections' | 'tags'): Array<{ id: string; name: string }> =>
        db.prepare(`SELECT id, name FROM ${table} WHERE guest_id IS NOT NULL ORDER BY name COLLATE NOCASE, id`).all() as unknown as Array<{ id: string; name: string }>;
      return {
        targets: [...targets.values()],
        notebooks: [...notebooks.values()],
        guestNotebooks: named('collections').map((r) => ({ notebookId: r.id, name: r.name })),
        guestTags: named('tags').map((r) => ({ tagId: r.id, name: r.name })),
        activity: activity(),
      };
    },

    marks(itemIds: readonly string[]): SaveSphereShareMarksResponse {
      const ids = JSON.stringify(itemIds);
      const set = (sql: string, ...params: string[]): Set<string> => new Set((db.prepare(sql).all(...params) as unknown as Array<{ id: string }>).map((r) => r.id));
      /** The asked items a share could reach at all: live, and of a type that is ever shared. */
      const shareable = db.prepare("SELECT id, type FROM items WHERE id IN (SELECT value FROM json_each(?)) AND trashed_at IS NULL AND type NOT IN ('journal', 'flashcard')").all(ids) as unknown as Array<{ id: string }>;
      const shareableJson = JSON.stringify(shareable.map((r) => r.id));
      const found = new Map<string, { people: boolean; link: boolean; via: Set<Via> }>();
      const add = (itemId: string, kind: LiveGrant['kind'], via: Via): void => {
        const entry = found.get(itemId) ?? { people: false, link: false, via: new Set<Via>() };
        entry[kind] = true;
        entry.via.add(via);
        found.set(itemId, entry);
      };
      for (const grant of shareable.length === 0 ? [] : grants()) {
        const { reach: r } = grant.reached;
        const predicate = reachPredicate(r);
        const via: Via = r.kind === 'item' ? 'item' : r.kind === 'notebook' ? 'notebook' : 'query';
        for (const id of set(`SELECT i.id AS id FROM items i WHERE i.id IN (SELECT value FROM json_each(?)) AND ${predicate.sql}`, shareableJson, ...predicate.params)) add(id, grant.kind, via);
        for (const { id } of shareable) if (grant.included.has(id)) add(id, grant.kind, 'included');
      }
      const created = set(
        `SELECT item_id AS id FROM guest_activity WHERE action = 'create' AND item_id IN (SELECT value FROM json_each(?1))
         UNION SELECT item_id FROM item_revisions WHERE revision = 1 AND guest_id IS NOT NULL AND item_id IN (SELECT value FROM json_each(?1))`, ids);
      const written = set(
        `SELECT item_id AS id FROM doc_blocks WHERE guest_shares IS NOT NULL AND item_id IN (SELECT value FROM json_each(?1))
         UNION SELECT id FROM items WHERE title_guest_id IS NOT NULL AND id IN (SELECT value FROM json_each(?1))
         UNION SELECT item_id FROM item_properties WHERE guest_id IS NOT NULL AND item_id IN (SELECT value FROM json_each(?1))
         UNION SELECT item_id FROM attachments WHERE guest_id IS NOT NULL AND item_id IN (SELECT value FROM json_each(?1))
         UNION SELECT item_id FROM derived_artifacts WHERE guest_id IS NOT NULL AND item_id IN (SELECT value FROM json_each(?1))`, ids);
      return {
        items: itemIds.filter((id) => found.has(id) || created.has(id) || written.has(id)).map((itemId) => {
          const entry = found.get(itemId);
          return { itemId, people: entry?.people ?? false, link: entry?.link ?? false, via: [...(entry?.via ?? [])], guestCreated: created.has(itemId), guestWritten: written.has(itemId) };
        }),
      };
    },
  };
}
