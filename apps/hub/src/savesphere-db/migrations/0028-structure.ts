import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v28 (32-SS5, Milestone 1006, PD-243, PD-244, PD-246, PD-263): types, properties, views and saved searches, and the five new built-in item kinds, in ONE migration. Timestamps are
 * ISO-8601 UTC TEXT. Never edit once shipped.
 *
 * `item_types` (PD-243): one row per type. The nine built-in kinds are SEEDED here with the stable IDs `builtin:note`, `builtin:file`, `builtin:bookmark`, `builtin:canvas`, `builtin:task`, `builtin:journal`,
 * `builtin:flashcard`, `builtin:person` and `builtin:event` (`builtin = 1`, fixed timestamps, `revision` 1, `BUILTIN_ITEM_TYPES` in `@dude-devtools/savesphere` is the one TypeScript statement of the seed and the
 * migration spec pins it to this SQL), so every store holds identical rows and a replica seeds the same ones. A seeded row never goes to the change feed until the owner edits it (a rename, a template, a default notebook,
 * a property): then it is an ordinary upsert at the next revision. Built-in rows cannot be deleted or soft-deleted (a CHECK) and their base kind is their own; an OWNER type has a UUIDv7 ID and base kind `note`
 * (a CHECK: owner-defined types never add an enum value). `name` is unique case-insensitively among live, non-conflict rows (SQLite's NOCASE folds only ASCII, so the service compares with `structureNameKey` too).
 * No property definitions are seeded here: Milestone 1009 seeds the built-in properties and the templates.
 *
 * `property_defs` (PD-244, PD-245): a definition belongs to one type row (`type_id`, cascade) and is keyed by a stable generated ID, never by name (a rename touches no value and no formula). `kind` is the eight stored
 * kinds plus the computed `formula` and `rollup`; `config` is a JSON object whose closed per-kind shape is the portable `sanitizePropertyConfig` (select options, relation target type, formula source, rollup
 * relation/target/aggregate, date time-zone rule). `builtin` marks a property Milestone 1009 seeds (it cannot be removed). A name is unique within its type among live, non-conflict rows.
 *
 * `item_properties` (PD-244): one row per (item, property) with a typed value column set, at most one column non-null (a CHECK; clearing a value deletes the row and writes a tombstone feed row). `value_text` holds a
 * text and a url (at most 10,000 characters), `value_number` a finite number, `value_bool` a checkbox, `value_date` an ISO date or UTC instant, `value_json` a select (a JSON string of an option ID), a multi-select and
 * a relation (JSON arrays of option IDs and item IDs). `base` is the canonical JSON of the value as of the last common state with the Hub, the `merge3` base; the property is keyed by `property_id`, NEVER by name.
 * Computed kinds are never stored: a trigger refuses a row for a `formula` or `rollup` definition (PD-245: a computed value is derived, never synced). Rows cascade from the item and from the definition; the table
 * cannot hold a vault item's value because `items` cannot hold a vault item (PD-264). The table is WITHOUT ROWID: it is a pure key to value map.
 *
 * `structure_revisions` (Milestone 1007, PD-243, PD-244: "undoable"): the Hub-only undo log of the two bulk structure operations, a property KIND CHANGE and a MOVE of items between types. One row per applied operation
 * (written in the same transaction), holding what it replaced (`payload`: the definition before, or the items' type and values before) so the operation can be undone as one revision. Never replicated; kept in a backup.
 *
 * `views` and `saved_searches` (PD-246): saved definitions (`source`, `query`, `visible_properties` are JSON, opaque until the portable query model of Milestone 1011 narrows them; `page_size` 1 to 200). A smart
 * collection is a collection whose membership is a saved search: `saved_searches.smart_collection_of` names the collection (one search per collection among live rows; the row goes with its collection).
 *
 * Every definition entity carries the `collections` version pattern: a monotonic `revision`, `created_at`, `updated_at`, a soft-delete mark `deleted_at` (the trash, undoable) and the PD-159 markers `needs_review` and
 * `conflict_of` (a conflict copy of a definition whose field merge was not possible).
 *
 * `items` is REBUILT (the documented rebuild of migrations 0015 and 0026: create `items_new`, copy every row WITH its `rowid`, drop, rename, run with `foreignKeysOff`; nothing is deleted and no row changes meaning):
 * the type CHECK gains `task`, `journal`, `flashcard`, `person` and `event` (note-like text documents; the vault types are still never in `items`), and a nullable `type_id` is added. NULL means "the built-in type of
 * the item's base kind" (`builtin:<type>`); an owner-defined type is base kind `note` with `type_id` naming its `item_types` row, a CHECK keeps `type_id` NULL on every other kind, and the foreign key
 * (RESTRICT) refuses to remove a type that still has items (PD-243: deleting an owner type with items is refused until they are moved). The ten indexes and six triggers die with the old table and are recreated unchanged
 * except that the three `items_fts` triggers now also index the title of the five new kinds, and `idx_items_type_id` is added. `items_fts` (external content keyed by the implicit rowid, migration 0010) stays
 * valid and is rebuilt at the end. The children keep their `REFERENCES items(id)` text and resolve to the new table by name.
 *
 * `links` needs no rebuild: its `kind` has no enumerating CHECK (only a length), so the new `property` link kind of PD-244 (system-written from a relation value, `source = 'manual'`) is a code change in
 * `@dude-devtools/savesphere` `LINK_KINDS`.
 */
export const saveSphereMigration0028: Migration = {
  version: 28,
  name: 'structure',
  minReaderVersion: 28,
  foreignKeysOff: true,
  sql: `
CREATE TABLE item_types (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND length(trim(name)) >= 1),
  icon TEXT NOT NULL DEFAULT '' CHECK (length(icon) <= 64),
  base_kind TEXT NOT NULL CHECK (base_kind IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event')),
  body_template TEXT CHECK (body_template IS NULL OR length(body_template) <= 20000),
  default_notebook_id TEXT REFERENCES collections(id) ON DELETE SET NULL,
  builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  conflict_of TEXT REFERENCES item_types(id) ON DELETE SET NULL,
  CHECK (conflict_of IS NULL OR conflict_of <> id),
  CHECK (builtin = 0 OR (id LIKE 'builtin:%' AND deleted_at IS NULL AND conflict_of IS NULL)),
  CHECK (builtin = 1 OR (id NOT LIKE 'builtin:%' AND base_kind = 'note'))
) STRICT;
CREATE UNIQUE INDEX idx_item_types_name ON item_types(name COLLATE NOCASE) WHERE deleted_at IS NULL AND conflict_of IS NULL;
CREATE INDEX idx_item_types_position ON item_types(position, id) WHERE deleted_at IS NULL;
CREATE INDEX idx_item_types_conflict_of ON item_types(conflict_of) WHERE conflict_of IS NOT NULL;
CREATE INDEX idx_item_types_needs_review ON item_types(updated_at DESC, id) WHERE needs_review = 1 AND deleted_at IS NULL;
INSERT INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at) VALUES
  ('builtin:note', 'Note', 'note', 'note', 1, 0, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:file', 'File', 'file', 'file', 1, 1, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:bookmark', 'Bookmark', 'bookmark', 'bookmark', 1, 2, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:canvas', 'Canvas', 'canvas', 'canvas', 1, 3, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:task', 'Task', 'task', 'task', 1, 4, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:journal', 'Journal', 'journal', 'journal', 1, 5, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:flashcard', 'Flashcard', 'flashcard', 'flashcard', 1, 6, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:person', 'Person', 'person', 'person', 1, 7, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:event', 'Event', 'event', 'event', 1, 8, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z');
CREATE TABLE property_defs (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  type_id TEXT NOT NULL REFERENCES item_types(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND length(trim(name)) >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('text', 'number', 'checkbox', 'date', 'select', 'multi-select', 'url', 'relation', 'formula', 'rollup')),
  config TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 65536),
  builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  conflict_of TEXT REFERENCES property_defs(id) ON DELETE SET NULL,
  CHECK (conflict_of IS NULL OR conflict_of <> id),
  CHECK (builtin = 0 OR (deleted_at IS NULL AND conflict_of IS NULL))
) STRICT;
CREATE UNIQUE INDEX idx_property_defs_name ON property_defs(type_id, name COLLATE NOCASE) WHERE deleted_at IS NULL AND conflict_of IS NULL;
CREATE INDEX idx_property_defs_type ON property_defs(type_id, position, id) WHERE deleted_at IS NULL;
CREATE INDEX idx_property_defs_conflict_of ON property_defs(conflict_of) WHERE conflict_of IS NOT NULL;
CREATE INDEX idx_property_defs_needs_review ON property_defs(updated_at DESC, id) WHERE needs_review = 1 AND deleted_at IS NULL;
CREATE TABLE views (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND length(trim(name)) >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('list', 'table', 'board', 'calendar', 'gallery')),
  source TEXT NOT NULL CHECK (json_valid(source) AND json_type(source) = 'object' AND length(source) <= 4096),
  query TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(query) AND json_type(query) = 'object' AND length(query) <= 65536),
  visible_properties TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(visible_properties) AND json_type(visible_properties) = 'array' AND json_array_length(visible_properties) <= 64),
  page_size INTEGER NOT NULL DEFAULT 50 CHECK (page_size BETWEEN 1 AND 200),
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  conflict_of TEXT REFERENCES views(id) ON DELETE SET NULL,
  CHECK (conflict_of IS NULL OR conflict_of <> id)
) STRICT;
CREATE INDEX idx_views_position ON views(position, id) WHERE deleted_at IS NULL;
CREATE INDEX idx_views_conflict_of ON views(conflict_of) WHERE conflict_of IS NOT NULL;
CREATE TABLE saved_searches (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND length(trim(name)) >= 1),
  query TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(query) AND json_type(query) = 'object' AND length(query) <= 65536),
  smart_collection_of TEXT REFERENCES collections(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  conflict_of TEXT REFERENCES saved_searches(id) ON DELETE SET NULL,
  CHECK (conflict_of IS NULL OR conflict_of <> id)
) STRICT;
CREATE INDEX idx_saved_searches_position ON saved_searches(position, id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX idx_saved_searches_smart ON saved_searches(smart_collection_of) WHERE smart_collection_of IS NOT NULL AND deleted_at IS NULL AND conflict_of IS NULL;
CREATE INDEX idx_saved_searches_conflict_of ON saved_searches(conflict_of) WHERE conflict_of IS NOT NULL;
CREATE TABLE items_new (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event')),
  type_id TEXT REFERENCES item_types(id) ON DELETE RESTRICT,
  title TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  purge_eligible INTEGER NOT NULL DEFAULT 0 CHECK (purge_eligible IN (0, 1)),
  deleted_edit INTEGER NOT NULL DEFAULT 0 CHECK (deleted_edit IN (0, 1)),
  trashed_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by_device TEXT,
  conflict_of TEXT REFERENCES items(id) ON DELETE SET NULL,
  inbox_at TEXT,
  inbox_reason TEXT CHECK (inbox_reason IS NULL OR inbox_reason IN ('capture', 'duplicate', 'needs-review', 'import-report')),
  snoozed_until TEXT,
  source_meta TEXT CHECK (source_meta IS NULL OR json_valid(source_meta)),
  CHECK (conflict_of IS NULL OR conflict_of <> id),
  CHECK (purge_eligible = 0 OR trashed_at IS NOT NULL),
  CHECK (inbox_reason IS NULL OR inbox_at IS NOT NULL),
  CHECK (type_id IS NULL OR type = 'note')
) STRICT;
INSERT INTO items_new(rowid, id, type, title, pinned, archived, needs_review, purge_eligible, deleted_edit, trashed_at, revision, created_at, updated_at, created_by_device, conflict_of, inbox_at, inbox_reason, snoozed_until, source_meta)
  SELECT rowid, id, type, title, pinned, archived, needs_review, purge_eligible, deleted_edit, trashed_at, revision, created_at, updated_at, created_by_device, conflict_of, inbox_at, inbox_reason, snoozed_until, source_meta
  FROM items ORDER BY rowid;
DROP TABLE items;
ALTER TABLE items_new RENAME TO items;
CREATE INDEX idx_items_active ON items(updated_at DESC, id) WHERE trashed_at IS NULL AND archived = 0;
CREATE INDEX idx_items_pinned ON items(updated_at DESC, id) WHERE pinned = 1 AND trashed_at IS NULL;
CREATE INDEX idx_items_archived ON items(updated_at DESC, id) WHERE archived = 1 AND trashed_at IS NULL;
CREATE INDEX idx_items_trashed ON items(trashed_at, id) WHERE trashed_at IS NOT NULL;
CREATE INDEX idx_items_purge_eligible ON items(trashed_at, id) WHERE purge_eligible = 1;
CREATE INDEX idx_items_needs_review ON items(updated_at DESC, id) WHERE needs_review = 1 AND trashed_at IS NULL;
CREATE INDEX idx_items_conflict_of ON items(conflict_of) WHERE conflict_of IS NOT NULL;
CREATE INDEX idx_items_inbox ON items(inbox_at DESC, id) WHERE inbox_at IS NOT NULL AND trashed_at IS NULL;
CREATE INDEX idx_items_inbox_all ON items(inbox_at DESC, id) WHERE inbox_at IS NOT NULL;
CREATE INDEX idx_items_snoozed ON items(snoozed_until, id) WHERE snoozed_until IS NOT NULL;
CREATE INDEX idx_items_type_id ON items(type_id, updated_at DESC, id) WHERE type_id IS NOT NULL;
CREATE TRIGGER items_fts_ai AFTER INSERT ON items WHEN new.type IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event') BEGIN
  INSERT INTO items_fts(rowid, title) VALUES (new.rowid, new.title);
END;
CREATE TRIGGER items_fts_ad AFTER DELETE ON items WHEN old.type IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event') BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rowid, old.title);
END;
CREATE TRIGGER items_fts_au AFTER UPDATE OF title ON items WHEN new.type IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event') BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rowid, old.title);
  INSERT INTO items_fts(rowid, title) VALUES (new.rowid, new.title);
END;
CREATE TRIGGER item_revisions_ai AFTER INSERT ON items BEGIN
  INSERT OR REPLACE INTO item_revisions(item_id, revision, title, pinned, archived, trashed, created_at)
  VALUES (new.id, new.revision, new.title, new.pinned, new.archived, new.trashed_at IS NOT NULL, new.updated_at);
END;
CREATE TRIGGER item_revisions_au AFTER UPDATE OF revision ON items WHEN new.revision <> old.revision BEGIN
  INSERT OR REPLACE INTO item_revisions(item_id, revision, title, pinned, archived, trashed, created_at)
  VALUES (new.id, new.revision, new.title, new.pinned, new.archived, new.trashed_at IS NOT NULL, new.updated_at);
END;
CREATE TRIGGER item_revisions_fields AFTER UPDATE OF title, pinned, archived, trashed_at ON items BEGIN
  UPDATE item_revisions SET title = new.title, pinned = new.pinned, archived = new.archived, trashed = new.trashed_at IS NOT NULL
    WHERE item_id = new.id AND revision = new.revision;
END;
INSERT INTO items_fts(items_fts) VALUES ('rebuild');
CREATE TABLE item_properties (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL REFERENCES property_defs(id) ON DELETE CASCADE,
  value_text TEXT CHECK (value_text IS NULL OR length(value_text) <= 10000),
  value_number REAL CHECK (value_number IS NULL OR value_number NOT IN (9e999, -9e999)),
  value_bool INTEGER CHECK (value_bool IS NULL OR value_bool IN (0, 1)),
  value_date TEXT CHECK (value_date IS NULL OR length(value_date) BETWEEN 10 AND 24),
  value_json TEXT CHECK (value_json IS NULL OR (json_valid(value_json) AND length(value_json) <= 16384)),
  base TEXT CHECK (base IS NULL OR (json_valid(base) AND length(base) <= 65536)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at TEXT NOT NULL,
  updated_by_device TEXT,
  PRIMARY KEY (item_id, property_id),
  CHECK ((value_text IS NOT NULL) + (value_number IS NOT NULL) + (value_bool IS NOT NULL) + (value_date IS NOT NULL) + (value_json IS NOT NULL) = 1)
) STRICT, WITHOUT ROWID;
CREATE INDEX idx_item_properties_property ON item_properties(property_id, item_id);
CREATE INDEX idx_item_properties_text ON item_properties(property_id, value_text, item_id) WHERE value_text IS NOT NULL;
CREATE INDEX idx_item_properties_number ON item_properties(property_id, value_number, item_id) WHERE value_number IS NOT NULL;
CREATE INDEX idx_item_properties_bool ON item_properties(property_id, value_bool, item_id) WHERE value_bool IS NOT NULL;
CREATE INDEX idx_item_properties_date ON item_properties(property_id, value_date, item_id) WHERE value_date IS NOT NULL;
CREATE TRIGGER item_properties_stored_kind_bi BEFORE INSERT ON item_properties
WHEN (SELECT kind FROM property_defs WHERE id = new.property_id) IN ('formula', 'rollup') BEGIN
  SELECT RAISE(ABORT, 'A formula or rollup value is computed, never stored.');
END;
CREATE TABLE structure_revisions (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('property-kind-change', 'type-move')),
  entity_id TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 64),
  affected INTEGER NOT NULL DEFAULT 0 CHECK (affected >= 0),
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL,
  undone_at TEXT
) STRICT;
CREATE INDEX idx_structure_revisions_entity ON structure_revisions(kind, entity_id, created_at DESC);
`,
};
