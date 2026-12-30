import { createPropertyRecord, isPropertyKind, propertyPassages, setPropertyKey } from '@dude-devtools/savesphere';
import type { ItemPropertyValue } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { PROPERTY_ORDINAL_BASE } from '../processing/derived-passages.js';
import { classifyDerivedPassages } from '../sharing/provenance.js';
import { itemRow, loadLiveDefs, readStoredValue, sha256Hex } from './store.js';

/**
 * Property values in the full-text index (32-SS5, Milestone 1007, PD-244: "property values enter FTS as a `property` passage kind with the property name, so 'status: done' and text values are searchable").
 * The passages are rows of `doc_blocks` (the table whose rows migration 0010's triggers keep in `doc_blocks_fts`; its `kind` has no enumerating CHECK), so a hit ranks, filters and highlights like any other
 * passage and says "in a property". One row per stored, searchable value, written by `propertyPassages` (`"Status: Done"`), with the property ID as the `block_id` (at most 64 characters).
 *
 * The rows live in their own ordinal range from `PROPERTY_ORDINAL_BASE`, above the derived (`1_000_000_000`) and annotation (`2_000_000_000`) ranges, so no other writer reads or removes them and they never
 * read or remove another's. A pass rewrites ALL of an item's property rows, and only when the sequence of (`block_id`, hash) differs. They are never written for a vault item (a vault item has no `items`
 * row, so there is nothing to find), never sent to a replica (a replica holds the values and indexes them itself) and cascade with the item.
 */
export { PROPERTY_ORDINAL_BASE };
export const PROPERTY_PASSAGE_KIND = 'property';

/** Rewrites one item's property passages from its stored values. Returns how many it has afterwards. Call inside the transaction that changed a value. */
export function rebuildPropertyPassages(db: Db, itemId: string): number {
  const item = itemRow(db, itemId);
  const rows: Array<{ blockId: string; text: string; hash: string }> = [];
  if (item !== undefined) {
    const defs = loadLiveDefs(db, item.typeRowId);
    const values: Record<string, ItemPropertyValue> = createPropertyRecord();
    for (const def of defs) {
      if (!isPropertyKind(def.kind)) continue;
      const stored = readStoredValue(db, itemId, def.id, def.kind);
      if (stored !== undefined) setPropertyKey(values, def.id, stored.value);
    }
    for (const passage of propertyPassages(defs, values)) rows.push({ blockId: passage.propertyId, text: passage.text, hash: sha256Hex(passage.text) });
  }
  const before = (db.prepare('SELECT block_id, hash FROM doc_blocks WHERE item_id = ? AND ordinal >= ? ORDER BY ordinal').all(itemId, PROPERTY_ORDINAL_BASE) as unknown as Array<{ block_id: string; hash: string }>)
    .map((row) => `${row.block_id}\u0001${row.hash}`);
  const next = rows.map((row) => `${row.blockId}\u0001${row.hash}`);
  if (before.length !== next.length || before.some((value, index) => value !== next[index])) {
    db.prepare('DELETE FROM doc_blocks WHERE item_id = ? AND ordinal >= ?').run(itemId, PROPERTY_ORDINAL_BASE);
    const insert = db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)');
    rows.forEach((row, index) => insert.run(itemId, PROPERTY_ORDINAL_BASE + index, row.blockId, PROPERTY_PASSAGE_KIND, row.text, row.hash));
  }
  classifyDerivedPassages(db, itemId);
  return rows.length;
}

/** Rewrites the property passages of every item that holds a value of `propertyId` (a rename, an option rename or a delete of the definition changes what the lines say). */
export function rebuildPropertyPassagesFor(db: Db, propertyId: string): number {
  const rows = db.prepare('SELECT DISTINCT item_id FROM item_properties WHERE property_id = ? ORDER BY item_id').all(propertyId) as unknown as Array<{ item_id: string }>;
  for (const { item_id: itemId } of rows) rebuildPropertyPassages(db, itemId);
  return rows.length;
}
