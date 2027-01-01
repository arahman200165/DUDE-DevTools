import { ITEM_BASE_KINDS, readGlobalGraph, readLocalGraph } from '@dude-devtools/savesphere';
import type { GraphReadQuery, GraphReadResult, GraphSource, GraphSourceItem } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { ReplicaError } from './replica-types.js';

/**
 * The graph over this device's copy (32-SS6, Milestone 1103, PD-289): the live items and the links between them, answered by the portable read model, so it works with no Hub. The vault is never in the replica; the
 * type list is restricted to the item base kinds all the same. A read only.
 */
const TYPE_LIST = ITEM_BASE_KINDS.map((type) => `'${type}'`).join(', ');

function group(rows: readonly { item_id: string; value: string }[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.item_id);
    if (list === undefined) map.set(row.item_id, [row.value]);
    else list.push(row.value);
  }
  return map;
}

function readSource(db: Db): GraphSource {
  const all = <T>(sql: string): T[] => db.prepare(sql).all() as unknown as T[];
  const tags = group(all('SELECT item_id, name AS value FROM item_tags ORDER BY name'));
  const collections = group(all('SELECT m.item_id AS item_id, m.collection_id AS value FROM item_collections m JOIN collections c ON c.collection_id = m.collection_id AND c.trashed_at IS NULL ORDER BY m.collection_id'));
  const items = all<{ id: string; title: string; type: string; updated_at: string }>(`SELECT item_id AS id, title, type, updated_at FROM items WHERE trashed_at IS NULL AND type IN (${TYPE_LIST})`).map((row) => {
    const item: GraphSourceItem = { id: row.id, title: row.title, type: row.type, updatedAt: row.updated_at };
    const own = tags.get(row.id);
    if (own !== undefined) item.tags = own;
    const member = collections.get(row.id);
    if (member !== undefined) item.collectionIds = member;
    return item;
  });
  return {
    items,
    links: all('SELECT link_id AS id, from_item_id AS "from", to_item_id AS "to", kind FROM links WHERE to_item_id IS NOT NULL'),
    collectionNames: new Map(all<{ id: string; name: string }>('SELECT collection_id AS id, name FROM collections WHERE trashed_at IS NULL').map((row) => [row.id, row.name])),
  };
}

export function localGraph(db: Db, itemId: string, depth?: number): GraphReadResult {
  const result = readLocalGraph(readSource(db), itemId, depth);
  if (result === null) throw new ReplicaError('not-found', 'That item does not exist.');
  return result;
}

export function globalGraph(db: Db, query: GraphReadQuery): GraphReadResult {
  return readGlobalGraph(readSource(db), query);
}
