import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0042 } from './0042-public-links.js';

const AT = '2026-12-30T00:00:00.000Z';

function openReady(): { db: Db; close: () => void } {
  const opened = openSaveSphereDb(hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-0042-'))));
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close() };
}

const item = (db: Db, id: string): void => void db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'note', ?, ?, ?)").run(id, id, AT, AT);
const link = (db: Db, id: string, extra: Record<string, string | number | null> = {}): void => {
  const row: Record<string, string | number | null> = { id, token_hash: id.padEnd(64, '0'), target_kind: 'item', item_id: 'a', created_at: AT, updated_at: AT, ...extra };
  db.prepare(`INSERT INTO public_links(${Object.keys(row).join(', ')}) VALUES(${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
};
const count = (db: Db, table: string): number => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);

describe('savesphere.db migration 0042 public links', () => {
  it('is registered forty-second and floors the reader at 42', () => {
    expect(SAVESPHERE_MIGRATIONS[41]).toBe(saveSphereMigration0042);
    expect(saveSphereMigration0042).toMatchObject({ version: 42, name: 'public-links', minReaderVersion: 42 });
    expect(checksumOf(saveSphereMigration0042)).toMatch(/^[0-9a-f]{64}$/);
    const { db, close } = openReady();
    expect(Number(getMeta(db, 'schema_version'))).toBeGreaterThanOrEqual(42);
    close();
  });

  it('holds one typed target, a whole password or none, and loses its rows with the target', () => {
    const { db, close } = openReady();
    item(db, 'a');
    link(db, 'l1');
    expect(db.prepare('SELECT strip_metadata, hide_downloads, view_count, view_limit, expires_at FROM public_links').get()).toEqual({ strip_metadata: 1, hide_downloads: 0, view_count: 0, view_limit: null, expires_at: null });
    expect(() => link(db, 'l2', { item_id: null })).toThrow(/CHECK/);
    expect(() => link(db, 'l3', { password_params: '{}' })).toThrow(/CHECK/);
    expect(() => link(db, 'l4', { view_limit: 0 })).toThrow(/CHECK/);
    expect(() => link(db, 'l5', { token_hash: 'short' })).toThrow(/CHECK/);
    db.prepare("INSERT INTO public_link_days(link_id, day, visits) VALUES('l1', '2026-12-30', 1)").run();
    db.prepare('INSERT INTO public_visits(visit_hash, link_id, view_no, address_hash, created_at, expires_at) VALUES(?, ?, 1, ?, ?, ?)').run('v'.repeat(64), 'l1', 'a'.repeat(64), AT, AT);
    db.prepare("DELETE FROM items WHERE id = 'a'").run();
    expect([count(db, 'public_links'), count(db, 'public_link_days'), count(db, 'public_visits')]).toEqual([0, 0, 0]);
    close();
  });
});
