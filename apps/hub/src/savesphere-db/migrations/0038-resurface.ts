import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v38 (32-SS5, Milestone 1038, PD-259): resurfacing. Nothing here rewrites an existing row's meaning.
 *
 * `items.resurface`: the owner's choice about resurfacing one item as a JSON object (`dismissedAt`, `snoozedUntil` as ISO instants and `never` as `true`; `{}` by default): dismissed (hidden for 30 days), snoozed until an
 * instant, or never resurface. It is item metadata and SYNCS the way pins do: it rides on the item entity of the change feed as an optional attribute (omitted when empty) and merges without a clock (`resurfaceMerge`:
 * later dismissal, later snooze, `never` if either side). A safe `ADD COLUMN` with a constant default. The vault has no `items` row, so it never carries one (PD-264). Never edit once shipped.
 */
export const saveSphereMigration0038: Migration = {
  version: 38,
  name: 'resurface',
  minReaderVersion: 38,
  sql: `
ALTER TABLE items ADD COLUMN resurface TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(resurface) AND length(resurface) <= 200);
`,
};
