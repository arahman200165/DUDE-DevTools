import { EXPORT_EXCLUDED_ARTIFACT_KINDS, EXPORT_RECORD_SECTIONS, EXPORT_RECORD_SECTION_NAMES } from '@dude-devtools/savesphere';
import type { ExportRecordSection, ExportRecords, ExportRow } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import * as Y from 'yjs';
import { ANNOTATION_ORDINAL_BASE, DERIVED_ORDINAL_BASE } from '../processing/derived-passages.js';
import { aiPolicySql, contentPrintHashes } from '../sharing/provenance.js';

/** The row sections of an export (`@dude-devtools/savesphere` `export/records.ts`), whole or cut to one notebook (Milestone 1087). */
export interface ExportScope {
  collectionIds: ReadonlySet<string>;
  /** The items in any of those collections, trashed ones included. */
  itemIds: ReadonlySet<string>;
}

export function exportScopeOf(db: Db, notebookId: string): ExportScope | null {
  const ids = (sql: string, parameter: string): Set<string> => new Set((db.prepare(sql).all(parameter) as unknown as Array<{ id: string }>).map((row) => row.id));
  const collectionIds = ids('WITH RECURSIVE t(id) AS (SELECT id FROM collections WHERE id = ? UNION SELECT c.id FROM collections c JOIN t ON c.parent_id = t.id) SELECT id FROM t', notebookId);
  if (collectionIds.size === 0) return null;
  return { collectionIds, itemIds: ids('SELECT item_id AS id FROM collection_members WHERE collection_id IN (SELECT value FROM json_each(?))', JSON.stringify([...collectionIds])) };
}

const EXCLUDED_KINDS_SQL = EXPORT_EXCLUDED_ARTIFACT_KINDS.map((kind) => `'${kind}'`).join(', ');
/** Which rows of a section's table travel. Every row unless named here. */
const RECORD_FILTERS: Partial<Record<ExportRecordSection, string>> = {
  derivedArtifacts: `WHERE kind NOT IN (${EXCLUDED_KINDS_SQL})`,
  recognitionPages: `WHERE artifact_id IN (SELECT id FROM derived_artifacts WHERE kind NOT IN (${EXCLUDED_KINDS_SQL}))`,
  derivedPassages: `WHERE ordinal >= ${DERIVED_ORDINAL_BASE} AND ordinal < ${ANNOTATION_ORDINAL_BASE}`,
  // A range of a document that is gone (a removed layer) marks nothing.
  guestRanges: 'WHERE doc_id IN (SELECT doc_id FROM doc_state)',
};

const guest = (kind: string, column: string): string => `CASE ${kind} WHEN 'guest' THEN 'Guest' ELSE ${column} END`;
/** Columns that are not carried as stored: no guest's id or name leaves, and shares become their policy. */
const EXPRESSIONS: Partial<Record<ExportRecordSection, Record<string, string>>> = {
  commentThreads: { resolved_by_name: guest('resolved_by_kind', 'resolved_by_name') },
  comments: { author_id: "CASE author_kind WHEN 'guest' THEN 'imported' ELSE author_id END", author_name: guest('author_kind', 'author_name') },
  guestRanges: { ai_policy: aiPolicySql('guest_ranges.guest_shares') },
  guestPrints: { ai_policy: aiPolicySql('guest_prints.guest_shares') },
};

const value = (target: string, id: string, property: string, table: string, shares: string): string =>
  `SELECT '${target}' AS target, ${id} AS id, ${property} AS property_id, ${aiPolicySql(`${table}.${shares}`)} AS ai_policy FROM ${table} WHERE ${table}.${shares} IS NOT NULL`;
const GUEST_VALUES_SQL = [
  value('title', 'id', 'NULL', 'items', 'title_guest_shares'),
  value('tag', 'id', 'NULL', 'tags', 'guest_shares'),
  value('collection', 'id', 'NULL', 'collections', 'guest_shares'),
  value('property', 'item_id', 'property_id', 'item_properties', 'guest_shares'),
  value('attachment', 'id', 'NULL', 'attachments', 'guest_shares'),
  `${value('artifact', 'id', 'NULL', 'derived_artifacts', 'guest_shares')} AND derived_artifacts.kind NOT IN (${EXCLUDED_KINDS_SQL})`,
].join(' UNION ALL ');

export function readRecords(db: Db, scope: ExportScope | null, tags: ReadonlyArray<{ id: string; name: string }>): ExportRecords {
  const records = {} as ExportRecords;
  for (const name of EXPORT_RECORD_SECTION_NAMES) {
    const { table, columns } = EXPORT_RECORD_SECTIONS[name];
    const select = columns.map((column) => { const expression = EXPRESSIONS[name]?.[column]; return expression === undefined ? column : `${expression} AS ${column}`; });
    const sql = name === 'guestValues' ? GUEST_VALUES_SQL : `SELECT ${select.join(', ')} FROM ${table} ${RECORD_FILTERS[name] ?? ''}`;
    records[name] = db.prepare(sql).all().map((row) => ({ ...(row as object) })) as unknown as ExportRow[];
  }
  return scope === null ? records : cutToScope(db, records, scope, tags);
}

/** Only what hangs off the scoped items: nothing of the rest of the library, its titles and definitions included. */
function cutToScope(db: Db, records: ExportRecords, scope: ExportScope, tags: ReadonlyArray<{ id: string; name: string }>): ExportRecords {
  const { itemIds, collectionIds } = scope;
  const allItems = new Set((db.prepare('SELECT id FROM items').all() as unknown as Array<{ id: string }>).map((row) => row.id));
  const outside = (entry: unknown): boolean => typeof entry === 'string' && allItems.has(entry) && !itemIds.has(entry);
  const keep = (name: ExportRecordSection, column: string, ids: ReadonlySet<unknown>): void => { records[name] = records[name].filter((row) => ids.has(row[column])); };

  for (const name of ['itemProperties', 'reminders', 'cardStates', 'cardReviews', 'bookmarks', 'derivedArtifacts', 'recognitionPages', 'recognitionFlags', 'derivedPassages', 'annotationLayers', 'commentThreads', 'guestRanges', 'guestTypedLinks'] as const) keep(name, 'item_id', itemIds);
  keep('taskCompletions', 'task_id', itemIds);
  keep('itemState', 'id', itemIds);
  keep('collectionState', 'id', collectionIds);
  keep('comments', 'thread_id', new Set(records.commentThreads.map((row) => row['id'])));

  const usedTypes = new Set(records.itemState.map((row) => row['type_id']));
  const usedProperties = new Set(records.itemProperties.map((row) => row['property_id']));
  keep('itemTypes', 'id', usedTypes);
  records.itemTypes = records.itemTypes.map((row) => (collectionIds.has(row['default_notebook_id'] as string) ? row : { ...row, default_notebook_id: null }));
  records.propertyDefs = records.propertyDefs.filter((row) => usedTypes.has(row['type_id']) || usedProperties.has(row['id']));
  records.savedSearches = [];
  records.views = [];
  // A relation value names its targets by ID: those outside are dropped, and so is the merge base, which may hold older ones.
  records.itemProperties = records.itemProperties.map((row) => {
    const json = row['value_json'];
    const list: unknown = typeof json === 'string' ? JSON.parse(json) : null;
    return { ...row, base: null, ...(Array.isArray(list) ? { value_json: JSON.stringify(list.filter((entry) => !outside(entry))) } : {}) };
  });

  const attachmentIds = new Set((db.prepare('SELECT id FROM attachments WHERE item_id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...itemIds])) as unknown as Array<{ id: string }>).map((row) => row.id));
  const tagIds = new Set(tags.map((tag) => tag.id));
  const artifactIds = new Set(records.derivedArtifacts.map((row) => row['id']));
  const owners: Record<string, ReadonlySet<unknown>> = { title: itemIds, property: itemIds, tag: tagIds, collection: collectionIds, attachment: attachmentIds, artifact: artifactIds };
  records.guestValues = records.guestValues.filter((row) => owners[row['target'] as string]!.has(row['id']));
  records.guestPrints = scopedPrints(db, records.guestPrints, scope, tags);
  return records;
}

/**
 * The fingerprints a notebook export carries: those of its own items and names, and of the rest only the ones its content matches (a phrase a guest wrote elsewhere and the owner copied in stays restricted).
 * The latter name no document or item of the rest.
 */
function scopedPrints(db: Db, prints: ExportRow[], scope: ExportScope, tags: ReadonlyArray<{ id: string; name: string }>): ExportRow[] {
  if (prints.length === 0) return prints;
  const items = JSON.stringify([...scope.itemIds]);
  const texts = (db.prepare(
    `SELECT text FROM doc_blocks WHERE item_id IN (SELECT value FROM json_each(?1))
     UNION ALL SELECT title FROM items WHERE id IN (SELECT value FROM json_each(?1))
     UNION ALL SELECT value_text FROM item_properties WHERE value_text IS NOT NULL AND item_id IN (SELECT value FROM json_each(?1))
     UNION ALL SELECT name FROM attachments WHERE item_id IN (SELECT value FROM json_each(?1))
     UNION ALL SELECT name FROM collections WHERE id IN (SELECT value FROM json_each(?2))`,
  ).all(items, JSON.stringify([...scope.collectionIds])) as unknown as Array<{ text: string }>).map((row) => row.text);
  const docs = (db.prepare('SELECT state FROM doc_state WHERE item_id IN (SELECT value FROM json_each(?))').all(items) as unknown as Array<{ state: Uint8Array }>).map((row) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, row.state);
    return doc;
  });
  const held = contentPrintHashes([...texts, ...tags.map((tag) => tag.name)], docs);
  for (const doc of docs) doc.destroy();
  const names = new Set([...tags.map((tag) => `tags:${tag.id}`), ...[...scope.collectionIds].map((id) => `collections:${id}`)]);
  const out: ExportRow[] = [];
  for (const row of prints) {
    if (scope.itemIds.has(row['item_id'] as string) || names.has(row['doc_id'] as string)) out.push(scope.itemIds.has(row['item_id'] as string) ? row : { ...row, item_id: null });
    else if ((row['kind'] === 'text16' && held.text16.has(row['hash'] as string)) || (row['kind'] === 'stroke' && held.stroke.has(row['hash'] as string))) out.push({ ...row, doc_id: 'imported', item_id: null });
  }
  return out;
}
