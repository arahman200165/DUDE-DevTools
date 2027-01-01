import { EXPORT_AI_POLICIES, EXPORT_RECORD_SECTIONS, itemPropertyKey } from '@dude-devtools/savesphere';
import type { ExportRecordSection, ExportRecords, ExportRow } from '@dude-devtools/savesphere';
import { addBlobRef } from '../../blobs/registry.js';
import { appendFeed } from '../change-feed.js';
import type { SaveSphereContext } from '../context.js';
import { noteDerivedPassagesChanged } from '../replica-passages.js';
import { classifyDerivedPassages, reclassifyItem } from '../sharing/provenance.js';
import { rebuildPropertyPassages } from '../structure/property-index.js';

/**
 * The row sections of an import (format 2, Milestone 1086, PD-286), written inside the import's one transaction. `into-empty` keeps every id and overwrites the seeded built-in types and properties with the
 * exported ones. `merge-as-copies` gives every row a new id, rewrites each reference to it (id columns and the JSON columns), leaves the built-ins of the receiving library alone and suffixes a type or property
 * name that is already taken.
 *
 * Guest marks (Milestone 1087) come back under fixed `imported:<policy>` shares, so the restriction stands without naming a guest. They are only ever added, and only onto what this import wrote
 * (`import-package.ts` checks every reference), so a package cannot lift a restriction that already applies.
 */
export interface RecordsWriter {
  /** Types, properties, saved searches and views. Call once the collections, tags and items exist, before the items' values. */
  writeDefinitions(): void;
  /** Everything that hangs off an item. Call after the items, their attachments and their documents are written. */
  writeItemData(): void;
  /** The titles guests typed, so that they stay unresolved. Call once the items exist and before any link is resolved (the documents). */
  writeGuestTypedLinks(): void;
  /** Annotation layer rows, so that their documents can be written; returns each row's remapped item and document. Call after the attachments. */
  writeLayers(): Array<{ itemId: string; docId: string }>;
  /** Comments and guest marks, then every passage is classified again. Call last. */
  writeCommentsAndGuestMarks(itemIds: readonly string[], createdTags: ReadonlySet<string>): void;
}

const IMPORTED_GUEST = 'imported';
const importedShares = (policy: unknown): string => JSON.stringify([`imported:${String(policy)}`]);

export interface RecordsWriterInput {
  ctx: SaveSphereContext;
  records: ExportRecords;
  remap: boolean;
  /** Old id to new id of the collections, items, tags and attachments (identity when ids are kept). Extended here with the record ids. */
  idMap: Map<string, string>;
  at: number;
}

/** The columns that hold JSON text which may name ids. */
const JSON_COLUMNS = new Set(['anchor', 'source_meta', 'config', 'query', 'source', 'visible_properties', 'value_json', 'base', 'state_before']);
/** The columns that hold an id, or an id composed of ids (`rem:<item>:due:0`, `p3.<artifact>`). */
const ID_COLUMNS = new Set(['id', 'item_id', 'task_id', 'type_id', 'property_id', 'artifact_id', 'target_id', 'default_notebook_id', 'smart_collection_of', 'conflict_of', 'block_id', 'doc_id', 'attachment_id', 'thread_id']);

export function createRecordsWriter({ ctx, records, remap, idMap, at }: RecordsWriterInput): RecordsWriter {
  const { db } = ctx;
  const composite = (value: string): string => idMap.get(value) ?? value.split(/([:.])/).map((part) => idMap.get(part) ?? part).join('');
  const deep = (value: unknown): unknown => {
    if (typeof value === 'string') return idMap.get(value) ?? value;
    if (Array.isArray(value)) return value.map(deep);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [idMap.get(key) ?? key, deep(entry)]));
  };
  const translate = (row: ExportRow): ExportRow => {
    if (!remap) return row;
    const out: ExportRow = {};
    for (const [column, value] of Object.entries(row)) {
      if (typeof value !== 'string') out[column] = value;
      else if (ID_COLUMNS.has(column)) out[column] = composite(value);
      // A guest range's `source` is a word, a view's is JSON.
      else if (JSON_COLUMNS.has(column) && !(column === 'source' && 'clock_from' in row)) out[column] = JSON.stringify(deep(JSON.parse(value)));
      else out[column] = value;
    }
    return out;
  };
  /** New ids for a section's own rows. An id built from ids already mapped (a derived reminder's) follows them. */
  const allocate = (section: ExportRecordSection): void => {
    if (!remap) return;
    for (const row of records[section]) {
      const id = row['id'] as string;
      if (id.startsWith('builtin:')) continue;
      const followed = composite(id);
      idMap.set(id, followed === id ? ctx.newId() : followed);
    }
  };
  const insert = (section: ExportRecordSection, row: ExportRow): void => {
    const { table, columns } = EXPORT_RECORD_SECTIONS[section];
    db.prepare(`INSERT INTO ${table}(${columns.join(', ')}) VALUES(${columns.map(() => '?').join(', ')})`).run(...columns.map((column) => row[column] ?? null));
  };
  const update = (section: ExportRecordSection, row: ExportRow): void => {
    const { table, columns } = EXPORT_RECORD_SECTIONS[section];
    const set = columns.filter((column) => column !== 'id');
    db.prepare(`UPDATE ${table} SET ${set.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`).run(...set.map((column) => row[column] ?? null), row['id']!);
  };
  const feed = (kind: Parameters<typeof appendFeed>[1]['kind'], id: string, revision: number): void => { appendFeed(db, { kind, id, op: 'upsert', revision, at, deviceId: null }); };
  const freeName = (name: string, taken: (candidate: string) => boolean): string => {
    if (!taken(name)) return name;
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? ' (imported)' : ` (imported ${n})`;
      const candidate = `${name.slice(0, 80 - suffix.length)}${suffix}`;
      if (!taken(candidate)) return candidate;
    }
  };

  /** One definition table: built-ins are overwritten (into-empty) or left alone (merge); `conflict_of` is set once every row exists. */
  function definitions(section: 'itemTypes' | 'propertyDefs' | 'savedSearches' | 'views', kind: 'item-type' | 'property-def' | 'saved-search' | 'view'): void {
    const { table } = EXPORT_RECORD_SECTIONS[section];
    const conflicts: Array<[string, string]> = [];
    for (const source of records[section]) {
      const builtin = source['builtin'] === 1;
      if (builtin && remap) continue;
      const row = { ...translate(source) };
      if (remap && section === 'itemTypes') {
        row['name'] = freeName(row['name'] as string, (name) => db.prepare('SELECT 1 FROM item_types WHERE name = ? COLLATE NOCASE AND deleted_at IS NULL AND conflict_of IS NULL').get(name) !== undefined);
      }
      if (remap && section === 'propertyDefs') {
        row['name'] = freeName(row['name'] as string, (name) => db.prepare('SELECT 1 FROM property_defs WHERE type_id = ? AND name = ? COLLATE NOCASE AND deleted_at IS NULL AND conflict_of IS NULL').get(row['type_id']!, name) !== undefined);
      }
      const id = row['id'] as string;
      const conflictOf = row['conflict_of'];
      row['conflict_of'] = null;
      if (db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id) === undefined) insert(section, row);
      else if (builtin) update(section, row);
      else throw new Error('A definition id is already taken.');
      if (typeof conflictOf === 'string') conflicts.push([conflictOf, id]);
      feed(kind, id, Number(row['revision']));
    }
    for (const [conflictOf, id] of conflicts) db.prepare(`UPDATE ${table} SET conflict_of = ? WHERE id = ?`).run(conflictOf, id);
  }

  return {
    writeDefinitions() {
      for (const section of ['itemTypes', 'propertyDefs', 'savedSearches', 'views'] as const) allocate(section);
      definitions('itemTypes', 'item-type');
      definitions('propertyDefs', 'property-def');
      definitions('savedSearches', 'saved-search');
      definitions('views', 'view');
    },

    writeItemData() {
      for (const section of ['taskCompletions', 'reminders', 'cardReviews', 'derivedArtifacts'] as const) allocate(section);
      for (const source of records.collectionState) update('collectionState', translate(source));
      for (const source of records.itemState) update('itemState', translate(source));

      const withValues = new Set<string>();
      for (const source of records.itemProperties) {
        const row = translate(source);
        insert('itemProperties', row);
        withValues.add(row['item_id'] as string);
        feed('item-property', itemPropertyKey(row['item_id'] as string, row['property_id'] as string), Number(row['revision']));
      }
      for (const source of records.taskCompletions) {
        const row = translate(source);
        insert('taskCompletions', row);
        feed('task-completion', row['id'] as string, Number(row['revision']));
      }
      for (const source of records.reminders) {
        const row = translate(source);
        insert('reminders', row);
        feed('reminder', row['id'] as string, Number(row['revision']));
      }
      for (const source of records.cardStates) {
        const row = { ...translate(source) };
        // The card key is unique in a library (Anki re-import finds a card by it): a copy goes without one.
        if (remap && row['card_key'] !== null && db.prepare('SELECT 1 FROM card_state WHERE card_key = ?').get(row['card_key']!) !== undefined) row['card_key'] = null;
        insert('cardStates', row);
        feed('card-state', `${row['item_id']}:${row['ordinal']}`, Number(row['revision']));
      }
      for (const source of records.cardReviews) {
        const row = translate(source);
        insert('cardReviews', row);
        feed('card-review', row['id'] as string, Number(row['revision']));
      }
      for (const source of records.bookmarks) {
        const row = translate(source);
        insert('bookmarks', row);
        for (const sha of [row['icon_sha256'], row['image_sha256']]) if (typeof sha === 'string') addBlobRef(db, { sha256: sha, ownerKind: 'bookmark', ownerId: row['item_id'] as string, now: at });
        feed('bookmark', row['item_id'] as string, 1);
      }
      for (const source of records.derivedArtifacts) {
        const row = translate(source);
        insert('derivedArtifacts', row);
        if (typeof row['output_sha256'] === 'string') addBlobRef(db, { sha256: row['output_sha256'], ownerKind: 'derived-artifact', ownerId: row['id'] as string, now: at });
      }
      for (const source of records.recognitionPages) insert('recognitionPages', translate(source));
      for (const source of records.recognitionFlags) insert('recognitionFlags', translate(source));

      const passageItems = new Set<string>();
      for (const source of records.derivedPassages) {
        const row = translate(source);
        insert('derivedPassages', row);
        passageItems.add(row['item_id'] as string);
      }
      for (const itemId of passageItems) {
        classifyDerivedPassages(db, itemId);
        noteDerivedPassagesChanged(db, itemId, at);
      }
      for (const itemId of withValues) rebuildPropertyPassages(db, itemId);
    },

    writeGuestTypedLinks() {
      // Only ever adds, on items this import created: a file cannot lift a restriction the library already holds.
      const typed = db.prepare('INSERT OR IGNORE INTO guest_typed_links(item_id, title, guest_id, added_at) VALUES(?, ?, ?, ?)');
      for (const source of records.guestTypedLinks) {
        const row = translate(source);
        typed.run(row['item_id']!, row['title']!, IMPORTED_GUEST, new Date(at).toISOString());
      }
    },

    writeLayers() {
      return records.annotationLayers.map((source) => {
        const row = translate(source);
        insert('annotationLayers', row);
        return { itemId: row['item_id'] as string, docId: row['doc_id'] as string };
      });
    },

    writeCommentsAndGuestMarks(itemIds, createdTags) {
      for (const section of ['commentThreads', 'comments'] as const) allocate(section);
      for (const source of records.commentThreads) {
        const row = translate(source);
        insert('commentThreads', row);
        feed('comment-thread', row['id'] as string, Number(row['revision']));
      }
      for (const source of records.comments) {
        const row = translate(source);
        insert('comments', row);
        feed('comment', row['id'] as string, Number(row['revision']));
      }

      const { guestRanges, guestPrints, guestValues } = records;
      if (guestRanges.length + guestPrints.length + guestValues.length === 0) return;
      const policy = db.prepare('INSERT OR IGNORE INTO guest_share_policies(share_id, ai_policy) VALUES(?, ?)');
      for (const name of EXPORT_AI_POLICIES) policy.run(`imported:${name}`, name);
      const range = db.prepare('INSERT INTO guest_ranges(doc_id, item_id, client, clock_from, clock_to, guest_id, guest_shares, source) VALUES(?, ?, ?, ?, ?, ?, ?, ?)');
      for (const source of guestRanges) {
        const row = translate(source);
        range.run(row['doc_id']!, row['item_id']!, row['client']!, row['clock_from']!, row['clock_to']!, IMPORTED_GUEST, importedShares(row['ai_policy']), row['source']!);
      }
      const print = db.prepare('INSERT OR IGNORE INTO guest_prints(kind, hash, doc_id, item_id, guest_id, guest_shares) VALUES(?, ?, ?, ?, ?, ?)');
      for (const source of guestPrints) {
        const row = translate(source);
        print.run(row['kind']!, row['hash']!, row['doc_id']!, row['item_id']!, IMPORTED_GUEST, importedShares(row['ai_policy']));
      }
      for (const source of guestValues) {
        const row = translate(source);
        const id = row['id'] as string;
        const shares = importedShares(row['ai_policy']);
        const mark = (table: string, column = 'guest'): void => { db.prepare(`UPDATE ${table} SET ${column}_id = ?, ${column}_shares = ? WHERE id = ?`).run(IMPORTED_GUEST, shares, id); };
        switch (row['target']) {
          case 'title': mark('items', 'title_guest'); break;
          // A tag this library already had is its own: merging changes nothing that exists.
          case 'tag': if (createdTags.has(id)) mark('tags'); break;
          case 'collection': mark('collections'); break;
          case 'attachment': mark('attachments'); break;
          case 'artifact': mark('derived_artifacts'); break;
          case 'property': db.prepare('UPDATE item_properties SET guest_id = ?, guest_shares = ? WHERE item_id = ? AND property_id = ?').run(IMPORTED_GUEST, shares, id, row['property_id']!); break;
        }
      }
      for (const itemId of itemIds) reclassifyItem(db, itemId);
    },
  };
}

/** Rows that make a library non-empty for `into-empty` besides items, collections and tags: the owner's own definitions. */
export const OWN_DEFINITIONS_SQL = 'SELECT (SELECT COUNT(*) FROM item_types WHERE builtin = 0) + (SELECT COUNT(*) FROM property_defs WHERE builtin = 0) + (SELECT COUNT(*) FROM views) + (SELECT COUNT(*) FROM saved_searches) AS n';
