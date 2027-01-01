import type { Migration } from '@dude-devtools/sqlite-store';

/** The items a relation value names, queued as `^<relation property>`: their reverse rollups are worked out again. */
const queueTargets = (row: 'OLD' | 'NEW'): string => `INSERT OR IGNORE INTO computed_dirty(item_id, property_id)
    SELECT j.value, '^' || ${row}.property_id FROM json_each(${row}.value_json) j WHERE EXISTS (SELECT 1 FROM property_defs d WHERE d.id = ${row}.property_id AND d.kind = 'relation');`;

/**
 * SaveSphere content store schema v53 (32-SS6, Milestone 1097): upkeep of reverse rollups ("the items that link here through a relation") in the derived computed columns of 0029. The 0029 triggers name the item that
 * changed; a reverse rollup lives on the items its relation points at, including the ones it no longer points at. These triggers queue those targets when a relation value is written or removed (a purge and a vault move
 * cascade to it) and when a linking item is trashed, restored, retyped or marked a conflict copy. Derived state only. Never edit once shipped.
 */
export const saveSphereMigration0053: Migration = {
  version: 53,
  name: 'reverse-rollups',
  minReaderVersion: 53,
  sql: `
CREATE TRIGGER trg_computed_dirty_link_insert AFTER INSERT ON item_properties
WHEN EXISTS (SELECT 1 FROM computed_columns) AND NEW.value_json IS NOT NULL
BEGIN
  ${queueTargets('NEW')}
END;
CREATE TRIGGER trg_computed_dirty_link_update AFTER UPDATE ON item_properties
WHEN EXISTS (SELECT 1 FROM computed_columns) AND (OLD.value_json IS NOT NULL OR NEW.value_json IS NOT NULL)
BEGIN
  ${queueTargets('OLD')}
  ${queueTargets('NEW')}
END;
CREATE TRIGGER trg_computed_dirty_link_delete AFTER DELETE ON item_properties
WHEN EXISTS (SELECT 1 FROM computed_columns) AND OLD.value_json IS NOT NULL
BEGIN
  ${queueTargets('OLD')}
END;
CREATE TRIGGER trg_computed_dirty_link_item AFTER UPDATE OF type, type_id, trashed_at, conflict_of ON items
WHEN EXISTS (SELECT 1 FROM computed_columns) AND (OLD.type IS NOT NEW.type OR OLD.type_id IS NOT NEW.type_id OR OLD.trashed_at IS NOT NEW.trashed_at OR OLD.conflict_of IS NOT NEW.conflict_of)
BEGIN
  INSERT OR IGNORE INTO computed_dirty(item_id, property_id)
    SELECT j.value, '^' || p.property_id FROM item_properties p JOIN property_defs d ON d.id = p.property_id AND d.kind = 'relation' JOIN json_each(p.value_json) j WHERE p.item_id = NEW.id;
END;
`,
};
