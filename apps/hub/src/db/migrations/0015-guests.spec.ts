import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { openHubDb } from '../open-hub-db.js';
import { HUB_MIGRATIONS } from './index.js';
import { migration0015 } from './0015-guests.js';

const dirs = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hub-0015-'));
  return { dbFile: path.join(root, 'data', 'dude-devtools.db'), preMigrationDir: path.join(root, 'data', 'pre-migration') };
};
const HASH = 'a'.repeat(64);
const count = (db: Db, table: string): unknown => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();

function fresh(): { db: Db; close: () => void } {
  const opened = openHubDb(dirs());
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.hub.db, close: () => opened.hub.close() };
}
const addGuest = (db: Db, id: string, email: string, sub: string | null = null, revoked: string | null = null): void => {
  db.prepare('INSERT INTO guests(guest_id, email, provider, sub, bound_at, created_at, revoked_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
    .run(id, email, sub === null ? null : 'google', sub, sub === null ? null : 't', 't', revoked);
};

describe('migration 0015 guests', () => {
  it('is registered fifteenth and is additive', () => {
    expect(HUB_MIGRATIONS[14]).toBe(migration0015);
    expect(migration0015).toMatchObject({ version: 15, name: 'guests', minReaderVersion: 1 });
  });

  it('keeps its checksum (a shipped migration is never edited)', () => {
    expect(checksumOf(migration0015)).toBe('701a0b8ade129d313ebcdd769808a0d3260e9991602d28f3449e34e7917d0ff3');
  });

  it('adds three tables to a version-14 database, keeps its rows and is a no-op on reopen', () => {
    const options = dirs();
    const v14 = openHubDb({ ...options, migrations: HUB_MIGRATIONS.slice(0, 14) });
    if (v14.status !== 'ready') throw new Error('expected ready');
    v14.hub.db.exec("INSERT INTO environment(environment_id, display_name, created_at) VALUES ('env', 'E', 't')");
    v14.hub.close();

    const upgraded = openHubDb(options);
    if (upgraded.status !== 'ready') throw new Error('expected ready');
    expect(getMeta(upgraded.hub.db, 'schema_version')).toBe(String(HUB_MIGRATIONS.length));
    expect(count(upgraded.hub.db, 'environment')).toEqual({ n: 1 });
    for (const table of ['guests', 'guest_invites', 'guest_sessions']) expect(count(upgraded.hub.db, table), table).toEqual({ n: 0 });
    upgraded.hub.close();
    const again = openHubDb(options);
    expect(again.status).toBe('ready');
    if (again.status === 'ready') again.hub.close();
  });

  it('never needs an owner or an owner session: no guest table refers to either (PD-269)', () => {
    const { db, close } = fresh();
    addGuest(db, 'g1', 'a@example.test', 'sub-1');
    db.prepare('INSERT INTO guest_sessions(session_hash, guest_id, csrf_hash, created_at, last_active_at, expires_at) VALUES(?, ?, ?, ?, ?, ?)').run(HASH, 'g1', HASH, 't', 't', 't');
    expect(count(db, 'owner')).toEqual({ n: 0 });
    expect(count(db, 'sessions')).toEqual({ n: 0 });
    for (const table of ['guests', 'guest_invites', 'guest_sessions']) {
      const parents = (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as unknown as Array<{ table: string }>).map((row) => row.table);
      expect(parents.filter((parent) => parent !== 'guests'), table).toEqual([]);
    }
    close();
  });

  it('holds one live guest per address and subject and binds provider, sub and time together', () => {
    const { db, close } = fresh();
    addGuest(db, 'g1', 'a@example.test', 'sub-1');
    expect(() => addGuest(db, 'g2', 'A@Example.test')).toThrow();
    expect(() => addGuest(db, 'g3', 'b@example.test', 'sub-1')).toThrow();
    db.exec("UPDATE guests SET revoked_at = 't' WHERE guest_id = 'g1'");
    expect(() => addGuest(db, 'g4', 'a@example.test', 'sub-1')).not.toThrow();
    addGuest(db, 'g5', 'c@example.test');
    addGuest(db, 'g6', 'd@example.test'); // two unbound guests do not collide on a missing subject
    expect(() => db.exec("UPDATE guests SET sub = 'x' WHERE guest_id = 'g5'")).toThrow();
    expect(() => db.exec("UPDATE guests SET provider = 'github', sub = 'x', bound_at = 't' WHERE guest_id = 'g5'")).toThrow();
    close();
  });

  it('stores only 64-character hashes, one invite per token, and removes a guest\'s invites and sessions with the guest', () => {
    const { db, close } = fresh();
    addGuest(db, 'g1', 'a@example.test');
    const invite = db.prepare('INSERT INTO guest_invites(invite_id, token_hash, guest_id, email, share_id, created_at, expires_at) VALUES(?, ?, ?, ?, ?, ?, ?)');
    invite.run('i1', HASH, 'g1', 'a@example.test', 's1', 't', 't');
    expect(() => invite.run('i2', HASH, 'g1', 'a@example.test', 's1', 't', 't')).toThrow();
    expect(() => invite.run('i3', 'short', 'g1', 'a@example.test', 's1', 't', 't')).toThrow();
    expect(() => invite.run('i4', 'b'.repeat(64), 'nobody', 'a@example.test', 's1', 't', 't')).toThrow();
    const session = db.prepare('INSERT INTO guest_sessions(session_hash, guest_id, csrf_hash, created_at, last_active_at, expires_at) VALUES(?, ?, ?, ?, ?, ?)');
    session.run(HASH, 'g1', HASH, 't', 't', 't');
    expect(() => session.run('raw-token', 'g1', HASH, 't', 't', 't')).toThrow();
    db.exec("DELETE FROM guests WHERE guest_id = 'g1'");
    expect(count(db, 'guest_invites')).toEqual({ n: 0 });
    expect(count(db, 'guest_sessions')).toEqual({ n: 0 });
    close();
  });
});
