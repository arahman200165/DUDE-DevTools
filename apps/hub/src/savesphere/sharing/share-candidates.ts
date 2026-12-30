import { SHARING_LIMITS, parseShareTarget } from '@dude-devtools/savesphere';
import type { ItemType, ShareTarget } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { CANVAS_CARD_LINK_BLOCK } from '../docs/canvas-cards.js';
import { SHAREABLE_TYPES_JSON } from './grant-resolver.js';
import { createTargetReach, reachPredicate } from './target-reach.js';
import type { ReachEngine, TargetColumns } from './target-reach.js';

/**
 * The items one step away from a proposed share (32-SS6, Milestone 1057, PD-273): what the share dialog lists so the owner can tick what to include. OWNER ONLY (it names unshared items); the route arrives
 * with Milestone 1059. "One step" is a link from an item the target (with the items already included) reaches: a wikilink, a live card on a canvas, a relation value or a typed link. An embed is one of
 * these (there is no other way for a document to point at an item). Items that can never be shared, and items in the trash, are not offered.
 *
 * `unresolved` lists the typed `[[Title]]` links of the reached items that name no item (PD-273, spike 1049). Links are read as materialized, a few seconds behind the newest edit at most.
 */
export type ShareCandidateVia = 'wikilink' | 'card' | 'relation' | 'link';

export interface ShareCandidate {
  itemId: string;
  type: ItemType;
  title: string;
  via: ShareCandidateVia[];
}

export interface UnresolvedShareLink {
  fromItemId: string;
  fromTitle: string;
  text: string;
}

export interface ShareCandidateList {
  items: ShareCandidate[];
  unresolved: UnresolvedShareLink[];
  /** More reached items, candidates or unresolved links exist than were looked at or listed. */
  truncated: boolean;
}

export const SHARE_CANDIDATE_LIMITS = { reached: 5_000, items: SHARING_LIMITS.includedItemsPerShare, unresolved: 200 } as const;

export interface ShareCandidates {
  /** Null when the target is not one that would reach anything (missing, trashed, not shareable, or a query that cannot be run). */
  list(input: { target: ShareTarget; includedItemIds?: readonly string[] }): ShareCandidateList | null;
}

function columnsOf(target: ShareTarget): TargetColumns {
  const viewBacked = target.kind === 'view' || (target.kind === 'task-list' && target.source === 'view');
  return {
    target_kind: target.kind,
    item_id: target.kind === 'item' ? target.id : null,
    collection_id: target.kind === 'notebook' || (target.kind === 'task-list' && target.source === 'notebook') ? target.id : null,
    saved_search_id: target.kind === 'saved-search' ? target.id : null,
    view_id: viewBacked ? target.id : null,
  };
}

export function createShareCandidates(options: { db: Db; engine?: () => ReachEngine | undefined }): ShareCandidates {
  const { db } = options;
  const reachOf = createTargetReach(options);

  return {
    list(input) {
      const target = parseShareTarget(input.target);
      const found = target === null ? null : reachOf(columnsOf(target));
      if (found === null) return null;
      const predicate = reachPredicate(found.reach);
      const rows = db.prepare(
        `SELECT i.id FROM items i WHERE i.trashed_at IS NULL AND i.type IN (SELECT value FROM json_each(?)) AND (i.id IN (SELECT value FROM json_each(?)) OR ${predicate.sql}) ORDER BY i.updated_at DESC, i.id LIMIT ?`,
      ).all(SHAREABLE_TYPES_JSON, JSON.stringify(input.includedItemIds ?? []), ...predicate.params, SHARE_CANDIDATE_LIMITS.reached + 1) as unknown as Array<{ id: string }>;
      let truncated = rows.length > SHARE_CANDIDATE_LIMITS.reached;
      const reached = JSON.stringify(rows.slice(0, SHARE_CANDIDATE_LIMITS.reached).map((r) => r.id));

      const links = db.prepare(
        `SELECT t.id, t.type, t.title, l.kind, l.from_block_id FROM links l JOIN items t ON t.id = l.to_item_id
         WHERE l.from_item_id IN (SELECT value FROM json_each(?)) AND l.to_item_id NOT IN (SELECT value FROM json_each(?)) AND l.kind IN ('wikilink', 'related', 'source', 'property')
           AND t.trashed_at IS NULL AND t.type IN (SELECT value FROM json_each(?))
         GROUP BY t.id, l.kind, l.from_block_id = ? ORDER BY t.title COLLATE NOCASE, t.id`,
      ).all(reached, reached, SHAREABLE_TYPES_JSON, CANVAS_CARD_LINK_BLOCK) as unknown as Array<{ id: string; type: ItemType; title: string; kind: string; from_block_id: string | null }>;
      const items = new Map<string, ShareCandidate>();
      for (const row of links) {
        let candidate = items.get(row.id);
        if (candidate === undefined) {
          if (items.size >= SHARE_CANDIDATE_LIMITS.items) { truncated = true; continue; }
          candidate = { itemId: row.id, type: row.type, title: row.title, via: [] };
          items.set(row.id, candidate);
        }
        const via: ShareCandidateVia = row.kind === 'property' ? 'relation' : row.kind !== 'wikilink' ? 'link' : row.from_block_id === CANVAS_CARD_LINK_BLOCK ? 'card' : 'wikilink';
        if (!candidate.via.includes(via)) candidate.via.push(via);
      }

      const unresolved = db.prepare(
        `SELECT l.from_item_id, f.title, l.target_text FROM links l JOIN items f ON f.id = l.from_item_id
         WHERE l.from_item_id IN (SELECT value FROM json_each(?)) AND l.to_item_id IS NULL AND l.kind = 'wikilink' AND l.target_text IS NOT NULL
         ORDER BY f.title COLLATE NOCASE, l.from_item_id, l.target_text LIMIT ?`,
      ).all(reached, SHARE_CANDIDATE_LIMITS.unresolved + 1) as unknown as Array<{ from_item_id: string; title: string; target_text: string }>;
      if (unresolved.length > SHARE_CANDIDATE_LIMITS.unresolved) truncated = true;

      return {
        items: [...items.values()],
        unresolved: unresolved.slice(0, SHARE_CANDIDATE_LIMITS.unresolved).map((r) => ({ fromItemId: r.from_item_id, fromTitle: r.title, text: r.target_text })),
        truncated,
      };
    },
  };
}
