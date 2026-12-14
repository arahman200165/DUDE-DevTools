import { SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX } from '@dude-devtools/contracts/hub';
import type { SavedSearchRecord } from '@dude-devtools/savesphere';
import { appendFeed } from '../change-feed.js';
import type { CollectionsService, CollectionView } from '../collections-service.js';
import { SaveSphereError, auditEvent, commit, deviceIdOf, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { changeItemSets, writeMemberChanges } from '../memberships.js';
import type { ComputedColumnsService } from './computed-columns.js';
import type { QueryEvaluation, QueryService } from './query-service.js';
import { loadStructureRevision, markStructureRevisionUndone, recordStructureRevision } from './revisions.js';
import type { SavedSearchesService } from './saved-searches-service.js';
import { sha256Hex } from './store.js';

/**
 * Smart collections (32-SS5, Milestone 1013, PD-246): a collection whose membership is a saved query, evaluated at read time. STORAGE: the collection is an ordinary `collections` row and its saved search is a
 * `saved_searches` row whose `smart_collection_of` names the collection (one live search per collection, the partial unique index of migration 0028); the collection entity itself is unchanged, so a replica
 * knows a collection is smart from the LIVE saved search that points at it. A smart collection holds NO stored members: `memberDiff` refuses an add with `smart-collection-readonly`, so `collection_members`
 * never lists one and an item's `collectionIds` never names one. It shows at most 5,000 members (`SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX`; `truncated` says the cap, or the 5,000-candidate scan cap of a
 * computed filter that is not materialized, was hit). Membership reuses the query service (one SQL statement or a candidate scan, the materialized computed columns), so the vault is never a member and a
 * trashed item is hidden unless the query mentions the trash.
 *
 * THE FREEZE is a bulk, undoable, two-step action (PD-246; consequence class `database-write`). `planFreeze` is step one's read: the members now (cut at 5,000), the live ones to freeze and the digest of that exact plan;
 * the route issues the single-use 60-second token over the digest and changes nothing. `applyFreeze` is step two: ONE transaction that re-plans, refuses a digest that moved (`stale-plan`), retires the saved search
 * (a soft delete that keeps `smartCollectionOf`, so a replica drops the smart flag and the undo can restore it), writes the members as normal membership rows (item revision, `member` feed rows; the item stays where it is
 * in the inbox: a freeze is a snapshot, not filing) and records ONE `structure_revisions` row. `undoFreeze` removes exactly the rows the freeze wrote and restores the saved search; it is refused (`stale-plan`) once the
 * collection took any other member or the search was touched, so an undo never guesses. A trashed member is not frozen (its edit would be a deleted-edit); the count is in the summary.
 */
export interface FreezePlan {
  /** SHA-256 of the exact plan: the collection, the search and its revision, and the ordered members. */
  digest: string;
  collectionId: string;
  savedSearchId: string;
  /** The live members the freeze would write. */
  memberIds: string[];
  skippedTrashed: number;
  truncated: boolean;
}

export interface FreezeResult { collection: CollectionView; frozen: number; skippedTrashed: number; truncated: boolean; revisionId: string }
export interface FreezeUndoResult { collection: CollectionView; savedSearch: SavedSearchRecord; removed: number }
export interface SmartCollectionInput { id?: string; name?: string; parentId?: string | null }

export interface SmartCollectionsService {
  /** Creates a NEW, empty collection and makes the saved search its membership. */
  create(savedSearchId: string, input: SmartCollectionInput, actor: SaveSphereActor): { collection: CollectionView; savedSearch: SavedSearchRecord };
  isSmart(collectionId: string): boolean;
  /** One page of members (a query result), the total cut at 5,000. `not-smart-collection` for a plain collection. */
  members(collectionId: string, request: { cursor?: string | null; pageSize?: number }): QueryEvaluation;
  planFreeze(collectionId: string): FreezePlan;
  applyFreeze(collectionId: string, digest: string, actor: SaveSphereActor): FreezeResult;
  undoFreeze(collectionId: string, revisionId: string, actor: SaveSphereActor): FreezeUndoResult;
}

interface FreezeLog {
  collectionId: string;
  savedSearchId: string;
  /** The saved search's revision after the freeze retired it, and the collection's after the members were written (the undo needs both untouched). */
  savedSearchRevisionAfter: number;
  members: string[];
}

/** Members come back in pages of at most this many ids while the plan collects them (the query model's page maximum). */
const COLLECT_PAGE = 200;
const CURSOR_RE = /^(\d{1,4})\.(.+)$/;

export function createSmartCollectionsService(
  ctx: SaveSphereContext,
  deps: { collections: CollectionsService; savedSearches: SavedSearchesService; queries: QueryService; computed: ComputedColumnsService },
): SmartCollectionsService {
  const { db } = ctx;
  const CAP = SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX;

  const requireSmart = (collectionId: string): { collection: CollectionView; search: SavedSearchRecord } => {
    const collection = deps.collections.get(collectionId);
    if (collection === undefined) throw new SaveSphereError('not-found', 'That collection does not exist.');
    const search = deps.savedSearches.ofCollection(collectionId);
    if (search === undefined) throw new SaveSphereError('not-smart-collection', 'That collection is not a smart collection.');
    return { collection, search };
  };

  function reconcileAfter(): void { try { deps.computed.reconcile(); } catch { /* the change stands; the next reconcile retries */ } }

  /** Every member id of the search in query order, cut at the cap. */
  function collect(search: SavedSearchRecord): { ids: string[]; truncated: boolean } {
    const ids: string[] = [];
    let truncated = false;
    let cursor: string | null = null;
    for (;;) {
      const page = deps.queries.evaluateIds(deps.savedSearches.storedQueryInput(search, { pageSize: COLLECT_PAGE, cursor }));
      ids.push(...page.ids);
      if (page.truncated) truncated = true;
      if (ids.length >= CAP) {
        if (ids.length > CAP || page.nextCursor !== null) truncated = true;
        ids.length = Math.min(ids.length, CAP);
        break;
      }
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    return { ids, truncated };
  }

  function trashedAmong(ids: readonly string[]): Set<string> {
    const out = new Set<string>();
    for (let start = 0; start < ids.length; start += 500) {
      const rows = db.prepare('SELECT id FROM items WHERE id IN (SELECT value FROM json_each(?)) AND trashed_at IS NOT NULL').all(JSON.stringify(ids.slice(start, start + 500))) as unknown as Array<{ id: string }>;
      for (const row of rows) out.add(row.id);
    }
    return out;
  }

  function planFreeze(collectionId: string): FreezePlan {
    const { search } = requireSmart(collectionId);
    const { ids, truncated } = collect(search);
    const trashed = trashedAmong(ids);
    const memberIds = ids.filter((id) => !trashed.has(id));
    const digest = sha256Hex(JSON.stringify({ collectionId, savedSearchId: search.id, savedSearchRevision: search.revision, truncated, memberIds, skippedTrashed: trashed.size }));
    return { digest, collectionId, savedSearchId: search.id, memberIds, skippedTrashed: trashed.size, truncated };
  }

  /** One revision step of the collection row with its feed row. */
  function touchCollection(collectionId: string, at: number, deviceId: string | null): number {
    const row = db.prepare('SELECT revision FROM collections WHERE id = ?').get(collectionId) as { revision: number };
    const revision = row.revision + 1;
    db.prepare('UPDATE collections SET revision = ?, updated_at = ? WHERE id = ?').run(revision, iso(at), collectionId);
    appendFeed(db, { kind: 'collection', id: collectionId, op: 'upsert', revision, at, deviceId });
    return revision;
  }

  return {
    create(savedSearchId, input, actor) {
      const made = commit(ctx, () => {
        const search = deps.savedSearches.get(savedSearchId);
        if (search === undefined || search.deletedAt !== null) throw new SaveSphereError('not-found', 'That saved search does not exist.');
        if (input.id !== undefined && search.smartCollectionOf === input.id) {
          // A replay of the same request (the writer minted the collection id): the answer is the collection that exists.
          const existing = deps.collections.get(input.id);
          if (existing !== undefined) return { collection: existing, savedSearch: search };
        }
        if (search.smartCollectionOf !== null) throw new SaveSphereError('saved-search-in-use', 'This saved search is already the membership of a smart collection.');
        const collection = deps.collections.create({ name: input.name ?? search.name, ...(input.id === undefined ? {} : { id: input.id }), ...(input.parentId === undefined ? {} : { parentId: input.parentId }) }, actor);
        const linked = deps.savedSearches.link(search.id, collection.id, actor);
        return { collection, savedSearch: linked };
      });
      reconcileAfter();
      return made;
    },

    isSmart: (collectionId) => deps.savedSearches.ofCollection(collectionId) !== undefined,

    members(collectionId, request) {
      const { search } = requireSmart(collectionId);
      let delivered = 0;
      let inner: string | null = null;
      if (request.cursor !== undefined && request.cursor !== null) {
        const match = CURSOR_RE.exec(request.cursor);
        if (match === null || Number(match[1]) >= CAP) throw new SaveSphereError('invalid', 'The members cursor is not valid.');
        delivered = Number(match[1]);
        inner = match[2] as string;
      }
      const result = deps.queries.evaluate(deps.savedSearches.storedQueryInput(search, { ...(request.pageSize === undefined ? {} : { pageSize: request.pageSize }), cursor: inner }));
      const room = CAP - delivered;
      let { rows, groups, truncated } = result;
      let nextCursor = result.nextCursor === null ? null : `${delivered + rows.length}.${result.nextCursor}`;
      if (rows.length > room || (rows.length === room && nextCursor !== null)) {
        rows = rows.slice(0, room);
        const kept = new Set(rows.map((row) => row.item.id));
        groups = groups.map((group) => ({ ...group, itemIds: group.itemIds.filter((id) => kept.has(id)) })).filter((group) => group.itemIds.length > 0);
        truncated = true;
        nextCursor = null;
      }
      return { ...result, rows, groups, truncated, nextCursor };
    },

    planFreeze,

    applyFreeze(collectionId, digest, actor) {
      const done = commit(ctx, () => {
        const plan = planFreeze(collectionId);
        if (plan.digest !== digest) throw new SaveSphereError('stale-plan', 'The members changed since the preview. Preview the freeze again.');
        const at = ctx.now();
        const deviceId = deviceIdOf(actor);
        // The search goes first: with it retired the collection is a normal one, so the member writes below are plain membership rows.
        const retired = deps.savedSearches.retire(plan.savedSearchId, actor);
        for (const itemId of plan.memberIds) {
          changeItemSets(ctx, itemId, at, deviceId, (revision) => writeMemberChanges(ctx, itemId, { add: [collectionId], remove: [] }, revision, at, deviceId));
        }
        touchCollection(collectionId, at, deviceId);
        const log: FreezeLog = { collectionId, savedSearchId: plan.savedSearchId, savedSearchRevisionAfter: retired.revision, members: plan.memberIds };
        const revisionId = recordStructureRevision(ctx, 'smart-collection-freeze', collectionId, plan.memberIds.length, log, at);
        auditEvent(ctx, {
          event: 'savesphere.smart-collection-frozen', actor, at, dedupeKey: `smart-collection.frozen:${revisionId}`,
          detail: { collectionId, savedSearchId: plan.savedSearchId, members: plan.memberIds.length, skippedTrashed: plan.skippedTrashed, truncated: plan.truncated, revisionId },
        });
        return { collection: deps.collections.get(collectionId) as CollectionView, frozen: plan.memberIds.length, skippedTrashed: plan.skippedTrashed, truncated: plan.truncated, revisionId };
      });
      reconcileAfter();
      return done;
    },

    undoFreeze(collectionId, revisionId, actor) {
      const done = commit(ctx, () => {
        const revision = loadStructureRevision<FreezeLog>(ctx, revisionId, 'smart-collection-freeze');
        if (revision.entityId !== collectionId) throw new SaveSphereError('not-found', 'That revision does not exist.');
        if (revision.undoneAt !== null) throw new SaveSphereError('invalid', 'That freeze was already undone.');
        const log = revision.payload;
        if (deps.collections.get(collectionId) === undefined) throw new SaveSphereError('not-found', 'That collection does not exist.');
        const search = deps.savedSearches.get(log.savedSearchId);
        if (search === undefined || search.deletedAt === null || search.revision !== log.savedSearchRevisionAfter) throw new SaveSphereError('stale-plan', 'The saved search changed after the freeze. It can no longer be undone as one revision.');
        if (deps.savedSearches.ofCollection(collectionId) !== undefined) throw new SaveSphereError('stale-plan', 'The collection is smart again. The freeze can no longer be undone.');
        const frozen = new Set(log.members);
        const current = (db.prepare('SELECT item_id FROM collection_members WHERE collection_id = ? ORDER BY item_id').all(collectionId) as unknown as Array<{ item_id: string }>).map((row) => row.item_id);
        if (current.some((itemId) => !frozen.has(itemId))) throw new SaveSphereError('stale-plan', 'The collection took other members after the freeze. It can no longer be undone as one revision.');
        const at = ctx.now();
        const deviceId = deviceIdOf(actor);
        for (const itemId of current) {
          changeItemSets(ctx, itemId, at, deviceId, (itemRevision) => writeMemberChanges(ctx, itemId, { add: [], remove: [collectionId] }, itemRevision, at, deviceId));
        }
        const restored = deps.savedSearches.restoreRetired(log.savedSearchId, actor);
        const collectionRevision = touchCollection(collectionId, at, deviceId);
        markStructureRevisionUndone(ctx, revisionId, at);
        auditEvent(ctx, { event: 'savesphere.collection-updated', actor, at, dedupeKey: `collection.updated:freeze-undo:${revisionId}`, detail: { collectionId, revision: collectionRevision, freezeUndone: true, removed: current.length } });
        return { collection: deps.collections.get(collectionId) as CollectionView, savedSearch: restored, removed: current.length };
      });
      reconcileAfter();
      return done;
    },
  };
}
