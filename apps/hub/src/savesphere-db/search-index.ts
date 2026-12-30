/**
 * The full-text indexes of `savesphere.db` (32-SS2, Milestone 869, migration 0010; the owner-only linked titles, migration 0040): their table names and the three maintenance commands. All of them
 * are external-content FTS5 tables, so every operation is a special `INSERT INTO <fts>(<fts>) VALUES ('<command>')`; the index never needs a
 * hand-written row. The index is derived state: a backup copy empties it and a restore rebuilds it.
 */
export const SAVESPHERE_FTS_TABLES = ['doc_blocks_fts', 'items_fts', 'doc_link_text_fts'] as const;
export type SaveSphereFtsTable = (typeof SAVESPHERE_FTS_TABLES)[number];

/** The shadow tables FTS5 creates for an external-content table (there is no `_content`), which `sqlite_master` lists as ordinary tables. */
export const SAVESPHERE_FTS_SHADOW_SUFFIXES = ['_data', '_idx', '_docsize', '_config'] as const;

/** Every name in `sqlite_master` that belongs to the FTS tables (the virtual tables and their shadow tables). */
export const SAVESPHERE_FTS_TABLE_NAMES: readonly string[] = SAVESPHERE_FTS_TABLES.flatMap((table) => [table, ...SAVESPHERE_FTS_SHADOW_SUFFIXES.map((suffix) => `${table}${suffix}`)]);

/** What the helpers need from a connection (a `Db` from `@dude-devtools/sqlite-store` or a bare `DatabaseSync`). */
export interface SearchIndexDb {
  exec(sql: string): unknown;
  prepare(sql: string): { get(...params: never[]): unknown };
}

const command = (db: SearchIndexDb, table: SaveSphereFtsTable, name: string): void => void db.exec(`INSERT INTO ${table}(${table}) VALUES ('${name}')`);

/**
 * Empties both indexes (every token and document size) and keeps their configuration valid, so the tables stay usable and a later rebuild works.
 * Only the shadow tables are touched; the content tables are not. Safe to call when the FTS tables do not exist yet (an older database).
 */
export function clearSearchIndex(db: SearchIndexDb): void {
  for (const table of presentTables(db)) command(db, table, 'delete-all');
}

/** Rebuilds both indexes from their content tables (a restore, an upgrade, a repair). One statement per index; run it inside a transaction. */
export function rebuildSearchIndex(db: SearchIndexDb): void {
  for (const table of presentTables(db)) command(db, table, 'rebuild');
}

/** Throws when an index disagrees with its content table (FTS5's own `integrity-check`, which compares against the external content). */
export function checkSearchIndex(db: SearchIndexDb): void {
  for (const table of presentTables(db)) command(db, table, 'integrity-check');
}

/** The indexes this database has: an older one (a backup, a store not yet upgraded) has fewer. */
function presentTables(db: SearchIndexDb): SaveSphereFtsTable[] {
  return SAVESPHERE_FTS_TABLES.filter((table) => db.prepare(`SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = '${table}'`).get() !== undefined);
}
