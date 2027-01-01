import { ITEM_BASE_KINDS } from '@dude-devtools/savesphere/item';
import type { GraphSource, GraphSourceItem } from '@dude-devtools/savesphere/graph/graph-read';
import type { SqlDatabase } from '../storage/sql';

/**
 * The graph's rows on this phone (32-SS6, Milestone 1111, PD-290): the live items and the links between them, for the portable read model. The twin of the Agent's `replica-graph.ts`, the same SQL. A vault item is
 * never an `items` row on a replica; the type list is restricted to the item base kinds all the same. A read only.
 */
const TYPE_LIST = ITEM_BASE_KINDS.map(type => `'${type}'`).join(', ');

function group(rows: readonly { item_id: string; value: string }[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.item_id);
    if (list === undefined) map.set(row.item_id, [row.value]);
    else list.push(row.value);
  }
  return map;
}

export async function readGraphSource(db: SqlDatabase): Promise<GraphSource> {
  const tags = group(await db.all<{ item_id: string; value: string }>('SELECT item_id, name AS value FROM item_tags ORDER BY name'));
  const collections = group(await db.all<{ item_id: string; value: string }>('SELECT m.item_id AS item_id, m.collection_id AS value FROM item_collections m JOIN collections c ON c.collection_id = m.collection_id AND c.trashed_at IS NULL ORDER BY m.collection_id'));
  const rows = await db.all<{ id: string; title: string; type: string; updated_at: string }>(`SELECT item_id AS id, title, type, updated_at FROM items WHERE trashed_at IS NULL AND type IN (${TYPE_LIST})`);
  const items = rows.map(row => {
    const item: GraphSourceItem = { id: row.id, title: row.title, type: row.type, updatedAt: row.updated_at };
    const own = tags.get(row.id);
    if (own !== undefined) item.tags = own;
    const member = collections.get(row.id);
    if (member !== undefined) item.collectionIds = member;
    return item;
  });
  const names = await db.all<{ id: string; name: string }>('SELECT collection_id AS id, name FROM collections WHERE trashed_at IS NULL');
  return {
    items,
    links: await db.all<{ id: string; from: string; to: string; kind: string }>('SELECT link_id AS id, from_item_id AS "from", to_item_id AS "to", kind FROM links WHERE to_item_id IS NOT NULL'),
    collectionNames: new Map(names.map(row => [row.id, row.name])),
  };
}
