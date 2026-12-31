import { SAVESPHERE_SUMMARY_LIMITS } from '@dude-devtools/contracts/hub';
import type { SaveSphereRelatedItem, SaveSphereRelatedResponse } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError } from '../context.js';
import { neighbourSimilarities } from '../ai/organize/near-duplicates.js';
import type { NearDuplicateStore } from '../ai/organize/near-duplicates.js';
import { eligibleItem } from '../ai/pipeline/source.js';

/**
 * Related items (32-SS5, Milestone 1037, PD-258, PD-255, PD-264): the item's links and its nearest neighbours in the vector index, with NO model call and no provider. Merged, one entry per item with its strongest reason, and
 * ordered `linked` (the item links to it), `backlink` (it links to the item), then `similar` best first. A link is read from the `links` table (wikilinks, manual links and the relation and derived-from links the graph shows);
 * `similar` reuses the near-duplicate finder's vector read (`neighbourSimilarities`: the item's own passage vectors against their nearest neighbours in the vector index, the best similarity per item).
 * Without a usable vector index (the library, the model or this item's vectors are absent) only the links are returned, with `degraded: 'no-embeddings'`. Every candidate goes through `eligibleItem`: never the item
 * itself, never the vault, never the trash. A similarity below `RELATED_MIN_SIMILARITY` is not "related".
 */
export const RELATED_MIN_SIMILARITY = 0.5;
/** Fewer query vectors than the near-duplicate finder: each is a whole scan, and the target is a p95 of 1.5 s or less at 50,000 items (PD-291). */
export const RELATED_QUERY_VECTORS = 3;

export interface RelatedService {
  related(itemId: string): Promise<SaveSphereRelatedResponse>;
}

export function createRelatedService(deps: { db: Db; store?: NearDuplicateStore | undefined }): RelatedService {
  const { db, store } = deps;
  const L = SAVESPHERE_SUMMARY_LIMITS;
  const titleOf = (itemId: string): string => (db.prepare('SELECT title FROM items WHERE id = ?').get(itemId) as { title: string } | undefined)?.title.slice(0, 300) ?? '';

  function linkIds(itemId: string, direction: 'out' | 'in'): string[] {
    const sql = direction === 'out'
      ? 'SELECT to_item_id AS other FROM links WHERE from_item_id = ? AND to_item_id IS NOT NULL ORDER BY created_at, id LIMIT 200'
      : 'SELECT from_item_id AS other FROM links WHERE to_item_id = ? ORDER BY created_at, id LIMIT 200';
    const out: string[] = [];
    for (const row of db.prepare(sql).all(itemId) as unknown as Array<{ other: string }>) {
      if (row.other !== itemId && !out.includes(row.other) && eligibleItem(db, row.other)) out.push(row.other);
    }
    return out;
  }

  return {
    async related(itemId) {
      if (!eligibleItem(db, itemId)) throw new SaveSphereError('not-found', 'That item does not exist.');
      const items: SaveSphereRelatedItem[] = [];
      const seen = new Set<string>([itemId]);
      const add = (id: string, reason: SaveSphereRelatedItem['reason'], similarity: number | null): void => {
        if (seen.has(id)) return;
        seen.add(id);
        items.push({ itemId: id, title: titleOf(id), reason, similarity });
      };
      for (const id of linkIds(itemId, 'out').slice(0, L.relatedLinked)) add(id, 'linked', null);
      for (const id of linkIds(itemId, 'in').slice(0, L.relatedLinked)) add(id, 'backlink', null);
      let degraded: SaveSphereRelatedResponse['degraded'] = null;
      if (store === undefined) degraded = 'no-embeddings';
      else {
        const near = await neighbourSimilarities(store, itemId, { queryVectors: RELATED_QUERY_VECTORS });
        if (near.reason !== undefined) degraded = 'no-embeddings';
        else {
          const ranked = [...near.best.entries()].filter(([, similarity]) => similarity >= RELATED_MIN_SIMILARITY).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
          let taken = 0;
          for (const [id, similarity] of ranked) {
            if (taken >= L.relatedSimilar) break;
            if (seen.has(id) || !eligibleItem(db, id)) continue;
            add(id, 'similar', Math.round(similarity * 1000) / 1000);
            taken += 1;
          }
        }
      }
      return { items, degraded };
    },
  };
}
