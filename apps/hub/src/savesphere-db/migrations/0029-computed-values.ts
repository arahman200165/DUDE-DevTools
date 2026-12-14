import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v29 (32-SS5, Milestone 1011, PD-245, PD-246): the Hub's DERIVED materialized columns for deterministic computed properties (formulas and rollups) that a saved view filters,
 * sorts or groups on. The whole migration is derived state, like the two FTS5 indexes of migration 0010: nothing here is canonical, nothing is synced, nothing is in `change_feed`, and every table is scrubbed
 * from a backup snapshot (`SAVESPHERE_SCRUBBED_TABLES`) and rebuilt after a restore (`reconcile` at start finds every needed column missing and queues its backfill). Never edit once shipped.
 *
 * `computed_columns`: one row per materialized property. `signature` is the SHA-256 of the definitions the property transitively reads (a change of any of them rebuilds the column); `state` is `building` (the
 * backfill has not reached the end of the items yet, so a view over it evaluates by candidate scan) or `ready`; `built_through` is the last item id the backfill covered (items are walked in id order).
 *
 * `computed_values`: one row per (item, materialized property) of an item of the property's type. The typed value columns mirror `item_properties` (`value_text` also holds the JSON of a list result,
 * `value_date` the ISO instant of a date result); `error` holds the formula engine's typed error code instead of a value (an error filters and sorts as empty). A row goes with its item.
 *
 * `computed_dirty`: the maintenance work queue. Triggers note every item inserted or retyped and every `item_properties` row written or removed (only while some column exists), in the same transaction as the
 * write, so no write path can forget; the dependency walk drains it (before every evaluation and after every property write). `property_id = ''` means "the whole item".
 */
export const saveSphereMigration0029: Migration = {
  version: 29,
  name: 'computed-values',
  minReaderVersion: 29,
  sql: `
CREATE TABLE computed_columns (
  property_id TEXT PRIMARY KEY CHECK (length(property_id) BETWEEN 1 AND 64),
  signature TEXT NOT NULL CHECK (length(signature) = 64),
  result_type TEXT NOT NULL CHECK (result_type IN ('number', 'text', 'checkbox', 'date', 'list')),
  state TEXT NOT NULL DEFAULT 'building' CHECK (state IN ('building', 'ready')),
  built_through TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE computed_values (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL,
  value_text TEXT,
  value_number REAL,
  value_bool INTEGER CHECK (value_bool IS NULL OR value_bool IN (0, 1)),
  value_date TEXT,
  error TEXT CHECK (error IS NULL OR length(error) <= 64),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (item_id, property_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX idx_computed_values_property ON computed_values(property_id);
CREATE TABLE computed_dirty (
  item_id TEXT NOT NULL,
  property_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (item_id, property_id)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER trg_computed_dirty_item_insert AFTER INSERT ON items
WHEN EXISTS (SELECT 1 FROM computed_columns)
BEGIN
  INSERT OR IGNORE INTO computed_dirty(item_id, property_id) VALUES (NEW.id, '');
END;
CREATE TRIGGER trg_computed_dirty_item_type AFTER UPDATE OF type, type_id ON items
WHEN EXISTS (SELECT 1 FROM computed_columns) AND (OLD.type IS NOT NEW.type OR OLD.type_id IS NOT NEW.type_id)
BEGIN
  INSERT OR IGNORE INTO computed_dirty(item_id, property_id) VALUES (NEW.id, '');
END;
CREATE TRIGGER trg_computed_dirty_prop_insert AFTER INSERT ON item_properties
WHEN EXISTS (SELECT 1 FROM computed_columns)
BEGIN
  INSERT OR IGNORE INTO computed_dirty(item_id, property_id) VALUES (NEW.item_id, NEW.property_id);
END;
CREATE TRIGGER trg_computed_dirty_prop_update AFTER UPDATE ON item_properties
WHEN EXISTS (SELECT 1 FROM computed_columns)
BEGIN
  INSERT OR IGNORE INTO computed_dirty(item_id, property_id) VALUES (NEW.item_id, NEW.property_id);
END;
CREATE TRIGGER trg_computed_dirty_prop_delete AFTER DELETE ON item_properties
WHEN EXISTS (SELECT 1 FROM computed_columns)
BEGIN
  INSERT OR IGNORE INTO computed_dirty(item_id, property_id) VALUES (OLD.item_id, OLD.property_id);
END;
`,
};
