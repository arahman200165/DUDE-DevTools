import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { MIRROR_JOURNAL_REASONS } from '@dude-devtools/contracts';
import { allRows, runMigrations } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { cleanupTemp, tempDir } from '../../testing/test-utils.js';
import { MIGRATIONS } from './index.js';
import { migration0010 } from './0010-mirror-journal-v2.js';

afterEach(cleanupTemp);
const SHA = 'c'.repeat(64);

function migrate(db: Db, count: number): void {
  const result = runMigrations(db, MIGRATIONS.slice(0, count), { backupDir: tempDir(), now: () => new Date() });
  expect(result.status).toBe('ready');
}

const insert = (db: Db, over: { item?: string; path?: string; state?: string; reason?: string | null; base?: string | null } = {}): void => {
  db.prepare('INSERT INTO mirror_journal(device_id, grant_id, item_id, path, text_hash, front_matter, written_at, state, reason, conflict_path, conflict_hash, base_body) VALUES(?, ?, ?, ?, ?, NULL, 1, ?, ?, NULL, NULL, ?)')
    .run('d', 'g', over.item ?? 'item-0001', over.path ?? 'Notes/A.md', SHA, over.state ?? 'written', over.reason ?? null, over.base ?? null);
};

describe('device store migration 0010 mirror journal v2', () => {
  it('is the 10th numbered migration and additive for readers', () => {
    expect(migration0010).toMatchObject({ version: 10, name: 'mirror-journal-v2', minReaderVersion: 1 });
    expect(MIGRATIONS.slice(0, 10).map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('copies the v1 rows unchanged with a null base body and drops the old table', () => {
    const db = new DatabaseSync(':memory:') as unknown as Db;
    migrate(db, 9);
    db.prepare("INSERT INTO mirror_journal(device_id, grant_id, item_id, path, text_hash, front_matter, written_at, state, reason, conflict_path, conflict_hash) VALUES('d', 'g', 'item-0001', 'Notes/A.md', ?, 'tags: [a]', 7, 'needs-attention', 'edited-outside', 'Notes/A (conflict).md', ?)").run(SHA, SHA);
    expect(() => insert(db, { item: 'item-gone', state: 'gone' })).toThrow();
    migrate(db, 10);
    expect(allRows(db.prepare('SELECT device_id, grant_id, item_id, path, text_hash, front_matter, written_at, state, reason, conflict_path, conflict_hash, base_body FROM mirror_journal'))).toEqual([
      { device_id: 'd', grant_id: 'g', item_id: 'item-0001', path: 'Notes/A.md', text_hash: SHA, front_matter: 'tags: [a]', written_at: 7, state: 'needs-attention', reason: 'edited-outside', conflict_path: 'Notes/A (conflict).md', conflict_hash: SHA, base_body: null },
    ]);
    expect(allRows(db.prepare("SELECT name FROM sqlite_master WHERE name = 'mirror_journal_v1'"))).toEqual([]);
    expect(allRows(db.prepare('SELECT 1 FROM mirror_cursor'))).toEqual([]);
  });

  it('accepts the new state and reasons and rejects anything else', () => {
    const db = new DatabaseSync(':memory:') as unknown as Db;
    migrate(db, 10);
    let n = 0;
    for (const state of ['written', 'needs-attention', 'recycled', 'released', 'gone']) insert(db, { item: `item-state-${n++}`, state });
    const reasons = MIRROR_JOURNAL_REASONS.filter((r) => r !== 'removed-kept'); // added by 0011
    for (const reason of reasons) insert(db, { item: `item-reason-${n++}`, state: 'needs-attention', reason });
    for (const reason of ['conflict', 'too-large', 'front-matter-refused']) expect(MIRROR_JOURNAL_REASONS).toContain(reason);
    expect(allRows(db.prepare('SELECT 1 FROM mirror_journal'))).toHaveLength(5 + reasons.length);
    expect(() => insert(db, { item: 'item-bad-state', state: 'weird' })).toThrow();
    expect(() => insert(db, { item: 'item-bad-reason', state: 'needs-attention', reason: 'because' })).toThrow();
  });

  it('caps base_body at 2 MiB characters and allows null', () => {
    const db = new DatabaseSync(':memory:') as unknown as Db;
    migrate(db, 10);
    insert(db, { item: 'item-0001', base: 'x'.repeat(2_097_152) });
    insert(db, { item: 'item-0002', base: null });
    expect(() => insert(db, { item: 'item-0003', base: 'x'.repeat(2_097_153) })).toThrow();
    expect(allRows(db.prepare('SELECT 1 FROM mirror_journal'))).toHaveLength(2);
  });

  it('keeps the case-insensitive path index serving the INDEXED BY query', () => {
    const db = new DatabaseSync(':memory:') as unknown as Db;
    migrate(db, 9);
    db.prepare("INSERT INTO mirror_journal(device_id, grant_id, item_id, path, text_hash, written_at, state) VALUES('d', 'g', 'item-0001', 'Notes/Alpha.md', ?, 1, 'written')").run(SHA);
    migrate(db, 10);
    const query = "FROM mirror_journal INDEXED BY mirror_journal_path WHERE device_id = 'd' AND grant_id = 'g' AND path = 'notes/ALPHA.md' COLLATE NOCASE";
    const plan = allRows<{ detail: string }>(db.prepare(`EXPLAIN QUERY PLAN SELECT item_id ${query}`)).map((r) => r.detail).join(' ');
    expect(plan).toContain('mirror_journal_path');
    expect(allRows(db.prepare(`SELECT item_id ${query}`))).toEqual([{ item_id: 'item-0001' }]);
  });
});
