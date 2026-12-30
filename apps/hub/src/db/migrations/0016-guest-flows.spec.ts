import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { createScrubbedSnapshotFile } from '../../backup/snapshot.js';
import { openHubDb } from '../open-hub-db.js';
import { HUB_MIGRATIONS } from './index.js';
import { migration0016 } from './0016-guest-flows.js';

const dirs = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hub-0016-'));
  return { root, dbFile: path.join(root, 'data', 'dude-devtools.db'), preMigrationDir: path.join(root, 'data', 'pre-migration') };
};
const HASH = 'a'.repeat(64);

const flow = (db: Db, state: string, purpose: string, owner: string | null, session: string | null, invite: string | null, browser: string | null = purpose === 'invite' || purpose === 'guest' ? HASH : null): void => {
  db.prepare("INSERT INTO oidc_flows(state_hash, nonce_hash, code_verifier, purpose, owner_id, session_hash, invite_id, browser_hash, return_to, created_at, expires_at) VALUES(?, 'n', 'v', ?, ?, ?, ?, ?, '/', 't', 't')")
    .run(state, purpose, owner, session, invite, browser);
};
const seed = (db: Db): void => {
  db.exec("INSERT INTO environment(environment_id, display_name, created_at) VALUES ('e1', 'E', 't')");
  db.exec("INSERT INTO owner(owner_id, environment_id, display_name, created_at) VALUES ('o1', 'e1', 'Ada', 't')");
  db.exec("INSERT INTO guests(guest_id, email, created_at) VALUES ('g1', 'a@example.test', 't')");
  db.prepare("INSERT INTO guest_invites(invite_id, token_hash, guest_id, email, share_id, created_at, expires_at) VALUES('i1', ?, 'g1', 'a@example.test', 's1', 't', 't')").run(HASH);
};

describe('migration 0016 guest flows', () => {
  it('is registered sixteenth', () => {
    expect(HUB_MIGRATIONS[15]).toBe(migration0016);
    expect(migration0016).toMatchObject({ version: 16, name: 'guest-flows', minReaderVersion: 1 });
  });

  it('keeps its checksum (a shipped migration is never edited)', () => {
    expect(checksumOf(migration0016)).toBe('866b11583517902eb021d7b69eb91649558e7c20157dde128b0c469df50a1225');
  });

  it('rebuilds oidc_flows on a version-15 database, carrying the owner flows across with their indexes', () => {
    const options = dirs();
    const v15 = openHubDb({ ...options, migrations: HUB_MIGRATIONS.slice(0, 15) });
    if (v15.status !== 'ready') throw new Error('expected ready');
    v15.hub.db.exec("INSERT INTO environment(environment_id, display_name, created_at) VALUES ('e1', 'E', 't')");
    v15.hub.db.exec("INSERT INTO owner(owner_id, environment_id, display_name, created_at) VALUES ('o1', 'e1', 'Ada', 't')");
    v15.hub.db.exec("INSERT INTO oidc_flows(state_hash, nonce_hash, code_verifier, purpose, return_to, created_at, expires_at) VALUES ('s', 'n', 'v', 'signin', '/x', 't', 't')");
    v15.hub.db.exec("INSERT INTO oidc_flows(state_hash, nonce_hash, code_verifier, purpose, owner_id, session_hash, return_to, created_at, expires_at, link_token_hash) VALUES ('l', 'n', 'v', 'link', 'o1', 'h', '/y', 't', 't', 'lt')");
    v15.hub.close();

    const upgraded = openHubDb(options);
    if (upgraded.status !== 'ready') throw new Error('expected ready');
    const db = upgraded.hub.db;
    expect(getMeta(db, 'schema_version')).toBe(String(HUB_MIGRATIONS.length));
    expect(db.prepare('SELECT state_hash, purpose, owner_id, return_to, link_token_hash, invite_id FROM oidc_flows ORDER BY state_hash').all()).toEqual([
      { state_hash: 'l', purpose: 'link', owner_id: 'o1', return_to: '/y', link_token_hash: 'lt', invite_id: null },
      { state_hash: 's', purpose: 'signin', owner_id: null, return_to: '/x', link_token_hash: null, invite_id: null },
    ]);
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'oidc_flows' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
    expect(indexes).toEqual(['oidc_flows_expires', 'oidc_flows_link_token']);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    upgraded.hub.close();
  });

  it('accepts each purpose only in its own shape', () => {
    const opened = openHubDb(dirs());
    if (opened.status !== 'ready') throw new Error('expected ready');
    const db = opened.hub.db;
    seed(db);
    flow(db, 'a', 'signin', null, null, null);
    flow(db, 'b', 'link', 'o1', 'h', null);
    flow(db, 'c', 'invite', null, null, 'i1');
    flow(db, 'd', 'guest', null, null, null);
    for (const [state, purpose, owner, session, invite] of [
      ['x1', 'admin', null, null, null],
      ['x2', 'signin', 'o1', 'h', null],
      ['x3', 'guest', 'o1', 'h', null],
      ['x4', 'invite', 'o1', 'h', 'i1'],
      ['x5', 'invite', null, null, null],
      ['x6', 'guest', null, null, 'i1'],
      ['x7', 'signin', null, null, 'i1'],
      ['x8', 'link', null, null, null],
      ['x9', 'invite', null, null, 'nobody'],
    ] as const) expect(() => flow(db, state, purpose, owner, session, invite), state).toThrow();
    // Only a guest's flow is bound to a browser, and it always is.
    expect(() => flow(db, 'y1', 'guest', null, null, null, null)).toThrow();
    expect(() => flow(db, 'y2', 'invite', null, null, 'i1', null)).toThrow();
    expect(() => flow(db, 'y3', 'signin', null, null, null, HASH)).toThrow();
    expect(() => flow(db, 'y4', 'guest', null, null, null, 'short')).toThrow();
    // Removing an invite removes its flow, never anything else.
    db.exec("DELETE FROM guest_invites WHERE invite_id = 'i1'");
    expect(db.prepare('SELECT COUNT(*) AS n FROM oidc_flows').get()).toEqual({ n: 3 });
    opened.hub.close();
  });

  it('a backup still scrubs flows, invites and guest sessions (an invite flow included) and keeps the guest', async () => {
    const options = dirs();
    const opened = openHubDb(options);
    if (opened.status !== 'ready') throw new Error('expected ready');
    const db = opened.hub.db;
    seed(db);
    flow(db, 'c', 'invite', null, null, 'i1');
    db.prepare("INSERT INTO guest_sessions(session_hash, guest_id, csrf_hash, created_at, last_active_at, expires_at) VALUES(?, 'g1', ?, 't', 't', 't')").run(HASH, HASH);
    const snapshot = await createScrubbedSnapshotFile(db, path.join(options.root, 'work'));
    const copy = new DatabaseSync(snapshot.file);
    for (const table of ['oidc_flows', 'guest_invites', 'guest_sessions']) expect(copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    expect(copy.prepare('SELECT COUNT(*) AS n FROM guests').get()).toEqual({ n: 1 });
    copy.close();
    snapshot.dispose();
    opened.hub.close();
  });
});
