import { DatabaseSync } from 'node:sqlite';
import { noteBodyDocId } from '@dude-devtools/savesphere/doc-kinds';
import { BUILTIN_ITEM_TYPES, BUILTIN_ITEM_TYPE_SEEDED_AT } from '@dude-devtools/savesphere/structure';
import { afterEach, describe, expect, it } from 'vitest';
import { MOBILE_MIGRATIONS, MOBILE_SCHEMA_VERSION, migrateMobileDatabase } from './migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from './sql';

class NodeSql implements SqlDatabase {
  readonly db = new DatabaseSync(':memory:');
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async run(sql: string, ...values: SqlValue[]): Promise<void> { this.db.prepare(sql).run(...values); }
  async all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> { return this.db.prepare(sql).all(...values) as T[]; }
  async first<T>(sql: string, ...values: SqlValue[]): Promise<T | null> { return (this.db.prepare(sql).get(...values) as T | undefined) ?? null; }
  async exclusive<T>(work: (tx: SqlConnection) => Promise<T>): Promise<T> {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = await work(this); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  async close(): Promise<void> { this.db.close(); }
}
const opened: NodeSql[] = [];
afterEach(() => { for (const db of opened.splice(0)) { try { db.db.close(); } catch { /* closed */ } } });
const T = '2026-12-06T10:00:00.000Z';

/** A database exactly as the app at schema 3 (Milestone 898 to 966) left it. */
function atVersion3(): NodeSql {
  const db = new NodeSql(); opened.push(db);
  for (const sql of MOBILE_MIGRATIONS.slice(0, 3)) db.db.exec(sql);
  db.db.exec('PRAGMA user_version=3');
  return db;
}

/** A database exactly as the app at schema 2 left it. */
function atVersion2(): NodeSql {
  const db = new NodeSql(); opened.push(db);
  for (const sql of MOBILE_MIGRATIONS.slice(0, 2)) db.db.exec(sql);
  db.db.exec('PRAGMA user_version=2');
  return db;
}
const insertItem = (db: NodeSql, id: string, over: { type?: string; title?: string; needsReview?: number; trashedAt?: string | null; deletedEdit?: number; syncState?: string; base?: string | null } = {}): void => {
  db.db.prepare(`INSERT INTO items(item_id, type, title, needs_review, trashed_at, deleted_edit, sync_state, base_json, revision, pinned, created_at, updated_at, conflict_of, created_by_device)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, 4, 1, ?, ?, 'orig', 'phone')`).run(id, over.type ?? 'note', over.title ?? `Title ${id}`, over.needsReview ?? 0, over.trashedAt ?? null, over.deletedEdit ?? 0, over.syncState ?? 'synced', over.base ?? null, T, `${T}-u-${id}`.slice(0, 24));
};

describe('mobile migration 3 (Milestone 898): bookmark type, inbox fields, bookmarks', () => {
  it('is the third migration (the schema is now at version 8, see migrations 4 to 8 below)', () => {
    expect(MOBILE_SCHEMA_VERSION).toBe(8);
    expect(MOBILE_MIGRATIONS).toHaveLength(8);
  });

  it('rebuilds items keeping every row, rid, column value, index, FTS entry and trigger', async () => {
    const db = atVersion2();
    insertItem(db, 'n1', { title: 'Alpha note' });
    insertItem(db, 'f1', { type: 'file', title: 'Beta file', syncState: 'pending', base: '{"x":1}' });
    insertItem(db, 'n2', { title: 'Gamma', trashedAt: T });
    db.db.prepare("INSERT INTO item_tags(item_id, name) VALUES('n1', 'tag')").run();
    db.db.prepare("INSERT INTO item_collections(item_id, collection_id) VALUES('n1', 'c1')").run();
    db.db.prepare("INSERT INTO docs(item_id, updated_at) VALUES('n1', ?)").run(T);
    const before = db.db.prepare('SELECT rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of, created_by_device, sync_state, base_json FROM items ORDER BY rid').all();
    expect(before).toHaveLength(3);

    await migrateMobileDatabase(db);

    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
    const after = await db.all('SELECT rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of, created_by_device, sync_state, base_json FROM items ORDER BY rid');
    expect(after).toEqual(before);
    expect(await db.all('SELECT item_id, name FROM item_tags')).toEqual([{ item_id: 'n1', name: 'tag' }]);
    expect(await db.all('SELECT item_id FROM item_collections')).toEqual([{ item_id: 'n1' }]);
    expect(await db.all('SELECT item_id FROM docs')).toEqual([{ item_id: 'n1' }]);
    // The new columns start empty.
    expect(await db.all('SELECT item_id FROM items WHERE inbox_at IS NOT NULL OR inbox_reason IS NOT NULL OR snoozed_until IS NOT NULL')).toEqual([]);
    // The external-content FTS index still answers for the old rows (the rids did not move) and the recreated triggers keep it current.
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'alpha'")).toEqual([{ rowid: before[0].rid }]);
    await db.run("UPDATE items SET title = 'Delta' WHERE item_id = 'n1'");
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'alpha'")).toEqual([]);
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'delta'")).toEqual([{ rowid: before[0].rid }]);
    await db.run("DELETE FROM items WHERE item_id = 'f1'");
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'beta'")).toEqual([]);
    await db.run("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('n9', 'note', 'Omega', ?, ?)", T, T);
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'omega'")).toHaveLength(1);
    expect(await db.first<{ quick_check: string }>('PRAGMA quick_check')).toEqual({ quick_check: 'ok' });
    expect((await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE tbl_name = 'items' AND name LIKE 'items\\_%' ESCAPE '\\' ORDER BY name")).map((r) => r.name)).toEqual(
      ['items_fts_ad', 'items_fts_ai', 'items_fts_au', 'items_inbox', 'items_review', 'items_trashed', 'items_type_id', 'items_updated']);
    expect(await db.all("SELECT name FROM sqlite_master WHERE name = 'items_new'")).toEqual([]);
  });

  it('accepts the bookmark type and refuses a vault type or an inbox reason without an entry', async () => {
    const db = atVersion2();
    await migrateMobileDatabase(db);
    const insert = (type: string, reason: string | null, at: string | null) =>
      db.run('INSERT INTO items(item_id, type, title, created_at, updated_at, inbox_at, inbox_reason) VALUES(?, ?, ?, ?, ?, ?, ?)', `${type}-${reason}-${at}`, type, 't', T, T, at, reason);
    await expect(insert('bookmark', 'capture', T)).resolves.toBeUndefined();
    await expect(insert('note', 'duplicate', T)).resolves.toBeUndefined();
    await expect(insert('secure-note', null, null)).rejects.toThrow(/CHECK/);
    await expect(insert('note', 'bogus', T)).rejects.toThrow(/CHECK/);
    await expect(insert('note', 'capture', null)).rejects.toThrow(/CHECK/);
    await expect(db.run("UPDATE items SET inbox_at = NULL WHERE item_id = 'bookmark-capture-" + T + "'")).rejects.toThrow(/CHECK/); // leaving the inbox clears the reason too
  });

  it('backfills the inbox like the Hub (live or deleted-edit needs-review items) and leaves everything else out', async () => {
    const db = atVersion2();
    insertItem(db, 'live-flagged', { needsReview: 1 });
    insertItem(db, 'deleted-edit', { needsReview: 1, trashedAt: T, deletedEdit: 1 });
    insertItem(db, 'trashed-flagged', { needsReview: 1, trashedAt: T });
    insertItem(db, 'plain');
    await migrateMobileDatabase(db);
    const rows = await db.all<{ item_id: string; inbox_at: string | null; inbox_reason: string | null; updated_at: string }>('SELECT item_id, inbox_at, inbox_reason, updated_at FROM items ORDER BY item_id');
    const by = Object.fromEntries(rows.map((r) => [r.item_id, r]));
    expect(by['live-flagged']).toMatchObject({ inbox_reason: 'needs-review', inbox_at: by['live-flagged'].updated_at });
    expect(by['deleted-edit']).toMatchObject({ inbox_reason: 'needs-review', inbox_at: by['deleted-edit'].updated_at });
    expect(by['trashed-flagged'].inbox_at).toBeNull();
    expect(by['plain'].inbox_at).toBeNull();
  });

  it('creates the bookmarks table keyed by item with the wire defaults', async () => {
    const db = atVersion2();
    await migrateMobileDatabase(db);
    await db.run("INSERT INTO bookmarks(item_id, url, normalized_url) VALUES('b1', 'https://example.com/a?utm=1', 'https://example.com/a')");
    expect(await db.first('SELECT fetch_state, archive_state, fetch_error, archive_error, final_url, fetched_at FROM bookmarks WHERE item_id = ?', 'b1')).toEqual({
      fetch_state: 'pending', archive_state: 'none', fetch_error: null, archive_error: null, final_url: null, fetched_at: null,
    });
    await expect(db.run("INSERT INTO bookmarks(item_id, url, normalized_url) VALUES('b1', 'x', 'x')")).rejects.toThrow(); // one row per item
    await db.run("INSERT INTO bookmarks(item_id, url, normalized_url, fetch_state) VALUES('b2', 'u', 'u', 'a-state-a-newer-hub-adds')"); // no CHECK on a cached state
  });

  it('is applied from scratch, is idempotent and still refuses a downgrade', async () => {
    const db = new NodeSql(); opened.push(db);
    await migrateMobileDatabase(db);
    await migrateMobileDatabase(db);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
    await db.exec('PRAGMA user_version=99');
    await expect(migrateMobileDatabase(db)).rejects.toThrow('downgrade');
  });

  it('rolls the whole upgrade back when it fails, leaving schema 2 intact', async () => {
    const db = atVersion2();
    insertItem(db, 'n1');
    db.db.exec('CREATE TABLE bookmarks (clash INTEGER)'); // the migration creates `bookmarks`, so this collides after the rebuild
    await expect(migrateMobileDatabase(db)).rejects.toThrow(/bookmarks/);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(2);
    expect(await db.all("SELECT sql FROM sqlite_master WHERE name = 'items'")).toEqual([expect.objectContaining({ sql: expect.stringMatching(/IN \('note', 'file'\)/) })]);
    expect(await db.all('SELECT item_id FROM items')).toEqual([{ item_id: 'n1' }]);
  });
});

describe('mobile migration 4 (Milestone 967, PD-218): document kinds, doc_id and the canvas type', () => {
  const seedVersion3 = (): NodeSql => {
    const db = atVersion3();
    insertItem(db, 'n1', { title: 'Alpha note' });
    insertItem(db, 'n2', { title: 'Gamma', syncState: 'pending' });
    insertItem(db, 'b1', { type: 'bookmark', title: 'Link' });
    db.db.prepare("UPDATE items SET inbox_at = ?, inbox_reason = 'capture', snoozed_until = ? WHERE item_id = 'b1'").run(T, `${T}-s`);
    db.db.prepare("INSERT INTO docs(item_id, base_seq, snapshot, last_seq, remote_seq, derived_stale, last_error, updated_at) VALUES('n1', 2, x'0102', 4, 6, 1, 'boom', ?)").run(T);
    db.db.prepare("INSERT INTO docs(item_id, updated_at) VALUES('n2', ?)").run(T);
    for (const seq of [3, 4]) db.db.prepare('INSERT INTO doc_updates(item_id, seq, bytes) VALUES(?, ?, ?)').run('n1', seq, new Uint8Array([seq]));
    db.db.prepare('INSERT INTO doc_updates(item_id, seq, bytes) VALUES(?, ?, ?)').run('n2', 1, new Uint8Array([9]));
    db.db.prepare("INSERT INTO doc_pending(item_id, local_id, op_id, bytes, state, reason, created_at) VALUES('n1', 1, 'op1', x'aa', 'pending', NULL, ?)").run(T);
    db.db.prepare("INSERT INTO doc_pending(item_id, local_id, op_id, bytes, state, reason, created_at) VALUES('n1', 2, 'op2', x'bb', 'failed', 'too-large', ?)").run(T);
    db.db.prepare("INSERT INTO doc_pending(item_id, local_id, op_id, bytes, state, reason, created_at) VALUES('n2', 1, 'op3', x'cc', 'inflight', NULL, ?)").run(T);
    return db;
  };

  it('raises the version to 7 (migration 4 is the fourth, migrations 5, 6 and 7 follow) and is the fourth migration', async () => {
    expect(MOBILE_SCHEMA_VERSION).toBe(8);
    expect(MOBILE_MIGRATIONS).toHaveLength(8);
    const db = seedVersion3();
    await migrateMobileDatabase(db);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
    expect(await db.first<{ quick_check: string }>('PRAGMA quick_check')).toEqual({ quick_check: 'ok' });
  });

  it('rebuilds items from version 3 keeping every row and rid, the inbox fields, the indexes and the FTS triggers, and accepts canvas', async () => {
    const db = seedVersion3();
    const cols = 'rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of, created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until';
    const before = db.db.prepare(`SELECT ${cols} FROM items ORDER BY rid`).all();
    expect(before).toHaveLength(3);
    await migrateMobileDatabase(db);
    expect(await db.all(`SELECT ${cols} FROM items ORDER BY rid`)).toEqual(before);
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'alpha'")).toEqual([{ rowid: before[0].rid }]);
    await db.run("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('c1', 'canvas', 'Whiteboard', ?, ?)", T, T);
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'whiteboard'")).toHaveLength(1);
    await expect(db.run("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('s1', 'secure-note', 't', ?, ?)", T, T)).rejects.toThrow(/CHECK/);
    await db.run("UPDATE items SET title = 'Board' WHERE item_id = 'c1'");
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'whiteboard'")).toEqual([]);
    expect((await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE tbl_name = 'items' AND name LIKE 'items\\_%' ESCAPE '\\' ORDER BY name")).map((r) => r.name)).toEqual(
      ['items_fts_ad', 'items_fts_ai', 'items_fts_au', 'items_inbox', 'items_review', 'items_trashed', 'items_type_id', 'items_updated']);
  });

  it('turns every existing document row into a note-body with the doc_id the portable package derives, keeping each column', async () => {
    const db = seedVersion3();
    await migrateMobileDatabase(db);
    const docs = await db.all<Record<string, unknown>>('SELECT doc_id, item_id, kind, base_seq, last_seq, remote_seq, derived_stale, last_error, updated_at FROM docs ORDER BY item_id');
    expect(docs).toEqual([
      { doc_id: noteBodyDocId('n1'), item_id: 'n1', kind: 'note-body', base_seq: 2, last_seq: 4, remote_seq: 6, derived_stale: 1, last_error: 'boom', updated_at: T },
      { doc_id: noteBodyDocId('n2'), item_id: 'n2', kind: 'note-body', base_seq: 0, last_seq: 0, remote_seq: 0, derived_stale: 0, last_error: null, updated_at: T },
    ]);
    expect(Array.from((await db.first<{ snapshot: Uint8Array }>("SELECT snapshot FROM docs WHERE item_id = 'n1'"))!.snapshot)).toEqual([1, 2]);
    expect(await db.all('SELECT doc_id, kind, seq, hex(bytes) AS b FROM doc_updates ORDER BY doc_id, seq')).toEqual([
      { doc_id: 'note-body:n1', kind: 'note-body', seq: 3, b: '03' }, { doc_id: 'note-body:n1', kind: 'note-body', seq: 4, b: '04' }, { doc_id: 'note-body:n2', kind: 'note-body', seq: 1, b: '09' },
    ]);
    expect(await db.all('SELECT doc_id, item_id, kind, local_id, op_id, state, reason, hex(bytes) AS b FROM doc_pending ORDER BY doc_id, local_id')).toEqual([
      { doc_id: 'note-body:n1', item_id: 'n1', kind: 'note-body', local_id: 1, op_id: 'op1', state: 'pending', reason: null, b: 'AA' },
      { doc_id: 'note-body:n1', item_id: 'n1', kind: 'note-body', local_id: 2, op_id: 'op2', state: 'failed', reason: 'too-large', b: 'BB' },
      { doc_id: 'note-body:n2', item_id: 'n2', kind: 'note-body', local_id: 1, op_id: 'op3', state: 'inflight', reason: null, b: 'CC' },
    ]);
    expect(await db.all("SELECT name FROM sqlite_master WHERE name IN ('docs_new', 'doc_updates_new', 'doc_pending_new', 'items_new')")).toEqual([]);
  });

  it('keys the three document tables by doc_id: several documents per item, one note body and one canvas, a closed kind', async () => {
    const db = seedVersion3();
    await migrateMobileDatabase(db);
    const sha = 'a'.repeat(64);
    const pdf = (att: string): string => `pdf-annotations:${att}:${sha}`;
    const insertDoc = (docId: string, item: string, kind: string) => db.run('INSERT INTO docs(doc_id, item_id, kind, updated_at) VALUES(?, ?, ?, ?)', docId, item, kind, T);
    await insertDoc('canvas:n1', 'n1', 'canvas');
    await insertDoc(pdf('att1'), 'n1', 'pdf-annotations');
    await insertDoc(pdf('att2'), 'n1', 'pdf-annotations');
    await expect(insertDoc('note-body:dup', 'n1', 'note-body')).rejects.toThrow(/UNIQUE/); // one note body per item
    await expect(insertDoc('canvas:dup', 'n1', 'canvas')).rejects.toThrow(/UNIQUE/); // one canvas per item
    await expect(insertDoc('ink:n1', 'n1', 'ink')).rejects.toThrow(/CHECK/);
    await db.run('INSERT INTO doc_updates(doc_id, item_id, kind, seq, bytes) VALUES(?, ?, ?, 1, x\'01\')', 'canvas:n1', 'n1', 'canvas');
    await db.run('INSERT INTO doc_updates(doc_id, item_id, kind, seq, bytes) VALUES(?, ?, ?, 1, x\'01\')', 'note-body:n1', 'n1', 'note-body'); // numbered per document: seq 1 exists once per doc
    await expect(db.run('INSERT INTO doc_updates(doc_id, item_id, kind, seq, bytes) VALUES(?, ?, ?, 1, x\'02\')', 'note-body:n1', 'n1', 'note-body')).rejects.toThrow(/UNIQUE/);
    await db.run("INSERT INTO doc_pending(doc_id, item_id, kind, local_id, op_id, bytes, created_at) VALUES('canvas:n1', 'n1', 'canvas', 1, 'cv1', x'01', ?)", T); // local_id restarts per document
    await expect(db.run("INSERT INTO doc_pending(doc_id, item_id, kind, local_id, op_id, bytes, created_at) VALUES('canvas:n1', 'n1', 'canvas', 2, 'op1', x'01', ?)", T)).rejects.toThrow(/UNIQUE/); // op ids stay unique
    expect(await db.all("SELECT doc_id FROM docs WHERE item_id = 'n1' ORDER BY doc_id")).toHaveLength(4);
  });

  it('is applied from scratch to the same shape and rolls back whole when it fails, leaving schema 3 intact', async () => {
    const fresh = new NodeSql(); opened.push(fresh);
    await migrateMobileDatabase(fresh);
    expect(await fresh.all("SELECT name FROM pragma_table_info('docs') ORDER BY cid")).toEqual(
      ['doc_id', 'item_id', 'kind', 'base_seq', 'snapshot', 'last_seq', 'remote_seq', 'derived_stale', 'last_error', 'updated_at'].map((name) => ({ name })));
    const db = seedVersion3();
    db.db.exec('CREATE TABLE doc_pending_new (clash INTEGER)'); // the migration creates it last, after the items and docs rebuilds
    await expect(migrateMobileDatabase(db)).rejects.toThrow(/doc_pending_new/);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(3);
    expect(await db.all("SELECT item_id FROM docs ORDER BY item_id")).toEqual([{ item_id: 'n1' }, { item_id: 'n2' }]);
    expect(await db.all("SELECT sql FROM sqlite_master WHERE name = 'items'")).toEqual([expect.objectContaining({ sql: expect.stringMatching(/IN \('note', 'file', 'bookmark'\)/) })]);
  });
});

describe('mobile migration 5 (Milestone 988, PD-232): derived passages', () => {
  it('adds origin, page and attachment_id to passages, keeps existing rows as note-derived and keeps the index finding them', async () => {
    const db = new NodeSql(); opened.push(db);
    for (const sql of MOBILE_MIGRATIONS.slice(0, 4)) db.db.exec(sql);
    db.db.exec('PRAGMA user_version=4');
    insertItem(db, 'n1', { title: 'Alpha note' });
    db.db.prepare("INSERT INTO passages(item_id, block_id, kind, text) VALUES('n1', 'b1', 'paragraph', 'pelican census')").run();
    await migrateMobileDatabase(db);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
    expect(await db.all('SELECT block_id, origin, page, attachment_id FROM passages')).toEqual([{ block_id: 'b1', origin: 'doc', page: 0, attachment_id: null }]);
    expect(await db.all("SELECT rowid FROM passages_fts WHERE passages_fts MATCH 'pelican'")).toHaveLength(1);
    await db.run("INSERT INTO passages(item_id, block_id, kind, text, origin, page, attachment_id) VALUES('n1', 'p4.art1', 'ocr', 'osprey tally', 'feed', 4, 'att1')");
    expect(await db.all("SELECT rowid FROM passages_fts WHERE passages_fts MATCH 'osprey'")).toHaveLength(1);
    await expect(db.run("INSERT INTO passages(item_id, block_id, kind, text, origin) VALUES('n1', 'x', 'ocr', 't', 'other')")).rejects.toThrow(/CHECK/);
    expect(await db.all("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'passages_item_origin'")).toHaveLength(1);
  });
});

/** A database exactly as the app at schema 5 (Milestone 988 to 1005) left it. */
function atVersion5(): NodeSql {
  const db = new NodeSql(); opened.push(db);
  for (const sql of MOBILE_MIGRATIONS.slice(0, 5)) db.db.exec(sql);
  db.db.exec('PRAGMA user_version=5');
  return db;
}

describe('mobile migration 6 (Milestone 1006, PD-243 to PD-246): structure', () => {
  const seedVersion5 = (): NodeSql => {
    const db = atVersion5();
    insertItem(db, 'n1', { title: 'Alpha note' });
    insertItem(db, 'b1', { type: 'bookmark', title: 'Link' });
    insertItem(db, 'c1', { type: 'canvas', title: 'Board' });
    insertItem(db, 'n2', { title: 'Gamma', syncState: 'pending', needsReview: 1 });
    db.db.prepare("UPDATE items SET inbox_at = ?, inbox_reason = 'capture', snoozed_until = ? WHERE item_id = 'b1'").run(T, `${T}-s`);
    db.db.prepare("INSERT INTO item_tags(item_id, name) VALUES('n1', 'tag')").run();
    db.db.prepare("INSERT INTO docs(doc_id, item_id, kind, updated_at) VALUES('note-body:n1', 'n1', 'note-body', ?)").run(T);
    db.db.prepare("INSERT INTO passages(item_id, block_id, kind, text, origin, page) VALUES('n1', 'b1', 'paragraph', 'pelican census', 'feed', 3)").run();
    return db;
  };
  const cols = 'rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of, created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until';

  it('raises the version to 7 (migration 6 is the sixth, migration 7 follows)', async () => {
    expect(MOBILE_SCHEMA_VERSION).toBe(8);
    expect(MOBILE_MIGRATIONS).toHaveLength(8);
    const db = seedVersion5();
    await migrateMobileDatabase(db);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
    expect(await db.first<{ quick_check: string }>('PRAGMA quick_check')).toEqual({ quick_check: 'ok' });
  });

  it('rebuilds items from version 5 keeping every row, rid and value, with a NULL type_id, the FTS index and the other tables intact', async () => {
    const db = seedVersion5();
    const before = db.db.prepare(`SELECT ${cols} FROM items ORDER BY rid`).all();
    expect(before).toHaveLength(4);
    await migrateMobileDatabase(db);
    expect(await db.all(`SELECT ${cols} FROM items ORDER BY rid`)).toEqual(before);
    expect(await db.all('SELECT type_id FROM items WHERE type_id IS NOT NULL')).toEqual([]);
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'alpha'")).toEqual([{ rowid: (before[0] as { rid: number }).rid }]);
    expect(await db.all('SELECT item_id, name FROM item_tags')).toEqual([{ item_id: 'n1', name: 'tag' }]);
    expect(await db.all('SELECT doc_id FROM docs')).toEqual([{ doc_id: 'note-body:n1' }]);
    expect(await db.all("SELECT rowid FROM passages_fts WHERE passages_fts MATCH 'pelican'")).toHaveLength(1);
    expect(await db.all("SELECT name FROM sqlite_master WHERE name = 'items_new'")).toEqual([]);
    // The recreated triggers keep the external-content index current.
    await db.run("UPDATE items SET title = 'Delta' WHERE item_id = 'n1'");
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'alpha'")).toEqual([]);
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'delta'")).toHaveLength(1);
    await db.run("DELETE FROM items WHERE item_id = 'n2'");
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'gamma'")).toEqual([]);
    expect((await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE tbl_name = 'items' AND name LIKE 'items\\_%' ESCAPE '\\' ORDER BY name")).map((r) => r.name)).toEqual(
      ['items_fts_ad', 'items_fts_ai', 'items_fts_au', 'items_inbox', 'items_review', 'items_trashed', 'items_type_id', 'items_updated']);
  });

  it('admits the five new kinds with FTS titles, a type_id only on a note, and still refuses a vault type', async () => {
    const db = seedVersion5();
    await migrateMobileDatabase(db);
    for (const type of ['task', 'journal', 'flashcard', 'person', 'event']) {
      await db.run('INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)', `${type}-1`, type, `Findable ${type}`, T, T);
    }
    expect(await db.all("SELECT rowid FROM items_fts WHERE items_fts MATCH 'findable'")).toHaveLength(5);
    await db.run("INSERT INTO items(item_id, type, type_id, title, created_at, updated_at) VALUES('typed', 'note', 'type-1', 't', ?, ?)", T, T);
    await expect(db.run("INSERT INTO items(item_id, type, type_id, title, created_at, updated_at) VALUES('bad', 'task', 'type-1', 't', ?, ?)", T, T)).rejects.toThrow(/CHECK/);
    await expect(db.run("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('v', 'credential', 't', ?, ?)", T, T)).rejects.toThrow(/CHECK/);
  });

  it('seeds the nine builtin item types identically to the portable package and the Hub (fixed timestamps, revision 1)', async () => {
    const db = seedVersion5();
    await migrateMobileDatabase(db);
    expect(await db.all('SELECT id, name, icon, base_kind, builtin, position, revision, created_at, updated_at, deleted_at, body_template, default_notebook_id FROM item_types ORDER BY position')).toEqual(
      BUILTIN_ITEM_TYPES.map((t) => ({
        id: t.id, name: t.name, icon: t.icon, base_kind: t.baseKind, builtin: 1, position: t.position, revision: 1, created_at: BUILTIN_ITEM_TYPE_SEEDED_AT, updated_at: BUILTIN_ITEM_TYPE_SEEDED_AT,
        deleted_at: null, body_template: null, default_notebook_id: null,
      })));
    expect(await db.all('SELECT * FROM property_defs')).toEqual([]);
    expect(await db.all('SELECT * FROM item_properties')).toEqual([]);
    expect(await db.all('SELECT * FROM views')).toEqual([]);
    expect(await db.all('SELECT * FROM saved_searches')).toEqual([]);
  });

  it('creates the four structure tables with the Hub column names and its single-column CHECKs (one value column per stored value)', async () => {
    const db = new NodeSql(); opened.push(db);
    await migrateMobileDatabase(db);
    const columns = async (table: string): Promise<string[]> => (await db.all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`)).map((r) => r.name);
    expect(await columns('property_defs')).toEqual(['id', 'type_id', 'name', 'kind', 'config', 'builtin', 'position', 'revision', 'created_at', 'updated_at', 'deleted_at', 'needs_review', 'conflict_of']);
    expect(await columns('item_properties')).toEqual(['item_id', 'property_id', 'value_text', 'value_number', 'value_bool', 'value_date', 'value_json', 'base', 'revision', 'updated_at']);
    expect(await columns('views')).toEqual(['id', 'name', 'kind', 'source', 'query', 'visible_properties', 'page_size', 'position', 'revision', 'created_at', 'updated_at', 'deleted_at', 'needs_review', 'conflict_of']);
    expect(await columns('saved_searches')).toEqual(['id', 'name', 'query', 'smart_collection_of', 'position', 'revision', 'created_at', 'updated_at', 'deleted_at', 'needs_review', 'conflict_of']);
    await db.run("INSERT INTO item_properties(item_id, property_id, value_text, revision, updated_at) VALUES('a', 'p', 'x', 1, ?)", T);
    await expect(db.run("INSERT INTO item_properties(item_id, property_id, value_text, value_bool, revision, updated_at) VALUES('a', 'q', 'x', 1, 1, ?)", T)).rejects.toThrow(/CHECK/);
    await expect(db.run("INSERT INTO item_properties(item_id, property_id, revision, updated_at) VALUES('a', 'r', 1, ?)", T)).rejects.toThrow(/CHECK/);
    await expect(db.run("INSERT INTO views(id, name, kind, source, created_at, updated_at) VALUES('v', 'n', 'map', '{}', ?, ?)", T, T)).rejects.toThrow(/CHECK/);
    await expect(db.run("INSERT INTO property_defs(id, type_id, name, kind, created_at, updated_at) VALUES('d', 'builtin:note', 'n', 'formula2', ?, ?)", T, T)).rejects.toThrow(/CHECK/);
    // A cache declares no foreign key: a value, a definition and a view of something this replica does not hold are not an error here.
    await db.run("INSERT INTO property_defs(id, type_id, name, kind, created_at, updated_at) VALUES('d', 'not-held', 'n', 'text', ?, ?)", T, T);
  });

  it('is idempotent on a fresh database', async () => {
    const db = new NodeSql(); opened.push(db);
    await migrateMobileDatabase(db);
    await migrateMobileDatabase(db);
    expect(await db.first('SELECT COUNT(*) AS n FROM item_types')).toEqual({ n: 9 });
  });
});

/** A database exactly as the app at schema 6 (Milestone 1006 to 1020) left it. */
function atVersion6(): NodeSql {
  const db = new NodeSql(); opened.push(db);
  for (const sql of MOBILE_MIGRATIONS.slice(0, 6)) db.db.exec(sql);
  db.db.exec('PRAGMA user_version=6');
  return db;
}

describe('mobile migration 7 (Milestone 1021, PD-247 to PD-250): task completions, reminders and flashcards', () => {
  const seedVersion6 = (): NodeSql => {
    const db = atVersion6();
    insertItem(db, 't1', { type: 'task', title: 'Pay rent', syncState: 'pending' });
    insertItem(db, 'n1', { title: 'Alpha note' });
    db.db.prepare("INSERT INTO item_properties(item_id, property_id, value_text, revision, updated_at) VALUES('t1', 'builtin:task:status', 'todo', 3, ?)").run(T);
    db.db.prepare("INSERT INTO outbox_ops(op_id, ord, op_type, item_id, envelope, created_at, updated_at) VALUES('op1', 1, 'item.update', 'n1', '{}', ?, ?)").run(T, T);
    db.db.prepare("UPDATE replica_state SET feed_seq = 42, enabled = 1, confirmed = 1 WHERE id = 1").run();
    return db;
  };

  it('is the seventh migration and keeps every row of a version 6 database', async () => {
    const db = seedVersion6();
    const before = {
      items: db.db.prepare('SELECT * FROM items ORDER BY rid').all(),
      props: db.db.prepare('SELECT * FROM item_properties').all(),
      ops: db.db.prepare('SELECT * FROM outbox_ops').all(),
    };
    await migrateMobileDatabase(db);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
    expect(await db.first<{ quick_check: string }>('PRAGMA quick_check')).toEqual({ quick_check: 'ok' });
    expect(await db.all('SELECT * FROM items ORDER BY rid')).toMatchObject(before.items as object[]);
    expect(await db.all('SELECT * FROM item_properties')).toEqual(before.props);
    expect(await db.all('SELECT * FROM outbox_ops')).toEqual(before.ops);
    expect(await db.first('SELECT feed_seq, enabled, confirmed, owner_key FROM replica_state WHERE id = 1')).toEqual({ feed_seq: 0, enabled: 1, confirmed: 1, owner_key: null }); // migration 8 resets the cursor
    for (const table of ['task_completions', 'reminders', 'card_state', 'card_reviews', 'property_pending']) expect(await db.all(`SELECT * FROM ${table}`)).toEqual([]);
  });

  it('creates the tables with the Agent column names and its CHECKs', async () => {
    const db = new NodeSql(); opened.push(db);
    await migrateMobileDatabase(db);
    const columns = async (table: string): Promise<string[]> => (await db.all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`)).map((r) => r.name);
    expect(await columns('task_completions')).toEqual(['id', 'task_id', 'completed_at', 'satisfied_due', 'local', 'withdrawn', 'prior_json']);
    expect(await columns('reminders')).toEqual(['id', 'item_id', 'kind', 'at', 'state', 'snoozed_until', 'updated_at', 'local', 'withdrawn', 'prior_json']);
    expect(await columns('card_state')).toEqual(['item_id', 'ordinal', 'card_key', 'kind', 'due', 'stability', 'difficulty', 'elapsed_days', 'scheduled_days', 'learning_step', 'reps', 'lapses', 'state', 'last_review', 'updated_at', 'revision']);
    expect(await columns('card_reviews')).toEqual(['id', 'item_id', 'ordinal', 'kind', 'rating', 'reviewed_at', 'duration_ms', 'state_before', 'target_id', 'local']);
    expect(await columns('property_pending')).toEqual(['item_id', 'property_id', 'base_json', 'base_revision']);
    expect((await columns('replica_state')).at(-1)).toBe('owner_key');
    await expect(db.run("INSERT INTO reminders(id, item_id, kind, at, updated_at) VALUES('r', 'n1', 'weekly', ?, ?)", T, T)).rejects.toThrow(/CHECK/);
    await expect(db.run("INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at) VALUES('x', 'f', 0, 'review', NULL, ?)", T)).rejects.toThrow(/CHECK/);
    await expect(db.run("INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, target_id) VALUES('u', 'f', 0, 'undo', NULL, ?, 'x')", T)).resolves.toBeUndefined();
    await expect(db.run("INSERT INTO card_state(item_id, ordinal, kind, due, updated_at) VALUES('f', 99, 'basic', ?, ?)", T, T)).rejects.toThrow(/CHECK/);
    await expect(db.run("UPDATE replica_state SET owner_key = '' WHERE id = 1")).rejects.toThrow(/CHECK/);
  });

  it('is idempotent on a fresh database', async () => {
    const db = new NodeSql(); opened.push(db);
    await migrateMobileDatabase(db);
    await migrateMobileDatabase(db);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
  });
});
