import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v52 (32-SS6, Milestone 1097): when the owner last opened an item, for resurfacing. A column of `items`, so it goes with the row when an item is purged or moved into the vault,
 * and travels in backups and library export. Never in the change feed, a replica or a guest answer. Never edit once shipped.
 */
export const saveSphereMigration0052: Migration = {
  version: 52,
  name: 'last-opened',
  minReaderVersion: 52,
  sql: `
ALTER TABLE items ADD COLUMN last_opened_at TEXT;
`,
};
