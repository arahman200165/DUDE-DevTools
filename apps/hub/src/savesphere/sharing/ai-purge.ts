import type { Db } from '@dude-devtools/sqlite-store';
import { createAiArtifacts } from '../ai/pipeline/artifacts.js';
import { commit } from '../context.js';
import type { SaveSphereContext } from '../context.js';
import { createThreadStore } from '../copilot/thread-store.js';
import { guestMarkSignature, treatAsMine } from './provenance.js';
import type { MineTarget } from './provenance.js';

/**
 * What a policy change or "Treat as mine" drops (32-SS6, Milestone 1076, PD-280): the summaries, organization proposals and Copilot turns made from the affected content. Vectors live in their own store, so the
 * ids returned go to the embeddings service (`purgeIneligible`) after the transaction.
 */
interface PurgeScope {
  itemIds: readonly string[];
  /** A share whose policy changed: every turn made with its content goes. */
  shareId?: string;
  /** Tag or notebook names changed class: every organization prompt carried them, so every proposal goes. */
  names: boolean;
}

const HAS_SHARE = (column: string): string => `EXISTS (SELECT 1 FROM json_each(${column}) WHERE value = ?1)`;

/** The items holding anything written through a share. */
function itemsOfShare(db: Db, shareId: string): string[] {
  return (db.prepare(
    `SELECT item_id AS id FROM doc_blocks WHERE ${HAS_SHARE('doc_blocks.guest_shares')}
      UNION SELECT id FROM items WHERE ${HAS_SHARE('items.title_guest_shares')}
      UNION SELECT item_id FROM item_properties WHERE ${HAS_SHARE('item_properties.guest_shares')}
      UNION SELECT item_id FROM attachments WHERE ${HAS_SHARE('attachments.guest_shares')}
      UNION SELECT item_id FROM derived_artifacts WHERE ${HAS_SHARE('derived_artifacts.guest_shares')}`,
  ).all(shareId) as unknown as Array<{ id: string }>).map((r) => r.id);
}

const namedByShare = (db: Db, shareId: string): boolean =>
  db.prepare(`SELECT 1 AS x FROM tags WHERE ${HAS_SHARE('tags.guest_shares')} UNION ALL SELECT 1 FROM collections WHERE ${HAS_SHARE('collections.guest_shares')} LIMIT 1`).get(shareId) !== undefined;

function purge(ctx: SaveSphereContext, scope: PurgeScope): void {
  const { db } = ctx;
  const ids = JSON.stringify(scope.itemIds);
  const affected = new Set(scope.itemIds);
  // An item's summary, and the summary of every notebook or collection above it.
  db.prepare(
    `DELETE FROM summaries WHERE item_id IN (SELECT value FROM json_each(?1)) OR collection_id IN (
       WITH RECURSIVE up(id) AS (
         SELECT collection_id FROM collection_members WHERE item_id IN (SELECT value FROM json_each(?1))
         UNION SELECT c.parent_id FROM collections c JOIN up ON c.id = up.id WHERE c.parent_id IS NOT NULL)
       SELECT id FROM up)`,
  ).run(ids);
  const artifacts = createAiArtifacts(ctx, {});
  const rows = db.prepare(
    `SELECT id FROM derived_artifacts WHERE (kind IN ('summary', 'proposal', 'thread') AND item_id IN (SELECT value FROM json_each(?1))) OR (?2 = 1 AND kind = 'proposal')`,
  ).all(ids, scope.names ? 1 : 0) as unknown as Array<{ id: string }>;
  for (const row of rows) artifacts.remove(row.id);
  createThreadStore(db).removeGuestTurns((guest) => (scope.shareId !== undefined && guest.shares.includes(scope.shareId)) || guest.items.some((id) => affected.has(id)));
}

/** Call in the transaction that changed a share's policy. Returns the items whose vectors must be looked at. */
export function purgeForPolicyChange(ctx: SaveSphereContext, shareId: string): string[] {
  return commit(ctx, () => {
    const itemIds = itemsOfShare(ctx.db, shareId);
    purge(ctx, { itemIds, shareId, names: namedByShare(ctx.db, shareId) });
    return itemIds;
  });
}

/** What each guest-marked passage says now, to see which items "Treat as mine" changed (a removed fingerprint can clear a copy elsewhere). */
function marks(db: Db): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of db.prepare('SELECT item_id, ordinal, ai_class, guest_shares FROM doc_blocks WHERE guest_shares IS NOT NULL ORDER BY item_id, ordinal').all() as unknown as Array<{ item_id: string; ordinal: number; ai_class: number; guest_shares: string }>) {
    out.set(row.item_id, `${out.get(row.item_id) ?? ''}${row.ordinal}:${row.ai_class}:${row.guest_shares};`);
  }
  return out;
}

/**
 * "Treat as mine" with its purge, in one transaction. Null when there is no such thing. `confirmWidening` is called when it removed a guest mark (the content's AI protection loosens); it throws to refuse,
 * which rolls the whole change back.
 */
export function treatAsMineAndPurge(ctx: SaveSphereContext, target: MineTarget, confirmWidening?: () => void): string[] | null {
  return commit(ctx, () => {
    const before = marks(ctx.db);
    const signature = confirmWidening === undefined ? '' : guestMarkSignature(ctx.db);
    if (!treatAsMine(ctx.db, target)) return null;
    if (confirmWidening !== undefined && guestMarkSignature(ctx.db) !== signature) confirmWidening();
    const after = marks(ctx.db);
    const changed = new Set([...before].filter(([id, value]) => after.get(id) !== value).map(([id]) => id));
    if (target.kind === 'block' || target.kind === 'item') changed.add(target.itemId);
    const itemIds = [...changed];
    purge(ctx, { itemIds, names: target.kind === 'tag' || target.kind === 'notebook' });
    return itemIds;
  });
}
