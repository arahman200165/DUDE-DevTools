import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getMeta } from '@dude-devtools/sqlite-store';
import type { HubDb } from '../db/open-hub-db.js';
import { SECRET_MARKER, openFixtureHub, seedHubDb, tempRoot } from './backup-fixture.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { hubPaths } from '../config/data-dir.js';
import { SAVESPHERE_FTS_TABLES, SAVESPHERE_SNAPSHOT_SPEC, createScrubbedDbSnapshot, createScrubbedSnapshotFile } from './snapshot.js';

const roots: string[] = [];
const hubs: HubDb[] = [];
afterEach(() => {
  for (const hub of hubs.splice(0)) hub.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup(): { hub: HubDb; root: string; work: string } {
  const root = tempRoot('snap');
  roots.push(root);
  const { hub } = openFixtureHub(root);
  hubs.push(hub);
  seedHubDb(hub.db);
  return { hub, root, work: path.join(root, 'work') };
}

function openBytes(root: string, bytes: Uint8Array): DatabaseSync {
  const file = path.join(root, `opened-${String(Math.random()).slice(2)}.db`);
  writeFileSync(file, bytes);
  return new DatabaseSync(file);
}

const count = (db: DatabaseSync, table: string): number => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number | bigint }).n);

describe('createScrubbedDbSnapshot', () => {
  it('removes transient state and keeps durable state', async () => {
    const { hub, root, work } = setup();
    const snapshot = await createScrubbedDbSnapshot(hub.db, work);
    const copy = openBytes(root, snapshot.bytes);
    try {
      for (const table of ['sessions', 'device_tokens', 'challenges', 'pairing_codes', 'setup_state', 'notifications', 'oidc_flows', 'linked_identities']) expect(count(copy, table)).toBe(0);
      for (const key of ['csrf_key', 'alerts_seen_seq', 'hub_addresses', 'reachability_last', 'acme_last_attempt', 'revoked_attempt:token:dev-1', 'revoked-attempts:legacy', 'job_last:audit-prune']) {
        expect(getMeta(copy, key)).toBeUndefined();
      }
      expect(count(copy, 'devices')).toBe(1);
      expect(count(copy, 'owner')).toBe(1);
      expect(count(copy, 'owner_credentials')).toBe(1);
      expect(count(copy, 'audit_events')).toBe(1);
      expect(count(copy, 'throttle')).toBe(1);
      expect(count(copy, 'ip_blocks')).toBe(1);
      expect(count(copy, 'records')).toBe(1);
      for (const table of ['collab_docs', 'collab_updates', 'collab_snapshots', 'collab_bases']) expect([table, count(copy, table)]).toEqual([table, 1]);
      expect(getMeta(copy, 'hub_instance_id')).toBe(hub.hubInstanceId);
      expect(getMeta(copy, 'authority_epoch')).toBe('3');
      expect(copy.prepare('PRAGMA quick_check').get()).toEqual({ quick_check: 'ok' });
    } finally {
      copy.close();
    }
    expect(snapshot.counts).toEqual({ devices: 1, records: 1, audit_events: 1, change_feed: 1 });
    expect(snapshot.schemaVersion).toBeGreaterThanOrEqual(7);
    expect(snapshot.dbMinReaderVersion).toBeGreaterThanOrEqual(1);
  });

  it('leaves no secret marker anywhere in the raw snapshot bytes', async () => {
    const { hub, work } = setup();
    const snapshot = await createScrubbedDbSnapshot(hub.db, work);
    expect(Buffer.from(snapshot.bytes).includes(Buffer.from(SECRET_MARKER))).toBe(false);
  });

  it('never touches the live database', async () => {
    const { hub, work } = setup();
    await createScrubbedDbSnapshot(hub.db, work);
    const n = (table: string): number => count(hub.db, table);
    expect(n('sessions')).toBe(1);
    expect(n('device_tokens')).toBe(1);
    expect(n('challenges')).toBe(1);
    expect(n('pairing_codes')).toBe(1);
    expect(n('setup_state')).toBe(1);
    expect(n('notifications')).toBe(1);
    expect(n('oidc_flows')).toBe(1);
    expect(n('linked_identities')).toBe(1);
    expect(getMeta(hub.db, 'csrf_key')).toBe(`${SECRET_MARKER}-csrf`);
    expect(getMeta(hub.db, 'revoked_attempt:token:dev-1')).toBe('123');
  });

  it('removes both temp files, including when the snapshot fails', async () => {
    const { hub, work } = setup();
    await createScrubbedDbSnapshot(hub.db, work);
    expect(readdirSync(work)).toEqual([]);

    // A closed handle makes the first VACUUM INTO fail.
    const closed = new DatabaseSync(':memory:');
    closed.close();
    await expect(createScrubbedDbSnapshot(closed, work)).rejects.toThrow();
    expect(readdirSync(work)).toEqual([]);
    expect(existsSync(work)).toBe(true);
  });
});

describe('the SaveSphere snapshot and the full-text index (Milestone 869)', () => {
  it('empties both FTS5 indexes in the copy but keeps their text and tables valid, and never touches the live index', async () => {
    const root = tempRoot('snap-fts');
    roots.push(root);
    const opened = openSaveSphereDb(hubPaths(root));
    if (opened.status !== 'ready') throw new Error('expected ready');
    const live = opened.store.db;
    try {
      live.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('a', 'note', 'Kestrel sightings', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z')").run();
      live.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES('a', 0, 'b0', 'paragraph', 'a kestrel over the marsh', 'h')").run();
      const snapshot = await createScrubbedSnapshotFile(live, path.join(root, 'work'), SAVESPHERE_SNAPSHOT_SPEC);
      try {
        const copy = new DatabaseSync(snapshot.file);
        try {
          for (const table of SAVESPHERE_FTS_TABLES) {
            expect(count(copy, `${table}_docsize`), table).toBe(0); // no document of the index survives
            expect(copy.prepare(`SELECT rowid FROM ${table} WHERE ${table} MATCH 'kestrel'`).all(), table).toEqual([]);
          }
          expect(count(copy, 'items')).toBe(1);
          expect(count(copy, 'doc_blocks')).toBe(1); // the text it was derived from is kept
          // The copy's index is empty but still a working FTS5 table: a rebuild restores it.
          for (const table of SAVESPHERE_FTS_TABLES) copy.exec(`INSERT INTO ${table}(${table}) VALUES ('rebuild')`);
          expect(copy.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'kestrel'").all()).toHaveLength(1);
          expect(copy.prepare("SELECT rowid FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'kestrel'").all()).toHaveLength(1);
        } finally {
          copy.close();
        }
        // The raw bytes of the snapshot carry no index of the words (only the kept source text); the live database still searches.
        expect(live.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'kestrel'").all()).toHaveLength(1);
        expect(live.prepare("SELECT rowid FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'kestrel'").all()).toHaveLength(1);
      } finally {
        snapshot.dispose();
      }
    } finally {
      opened.store.close();
    }
  });
});

describe('the SaveSphere snapshot and the materialized computed columns (Milestone 1011)', () => {
  it('empties the derived columns, their values and the maintenance queue in the copy, keeps the views they came from and never touches the live columns', async () => {
    const root = tempRoot('snap-computed');
    roots.push(root);
    const opened = openSaveSphereDb(hubPaths(root));
    if (opened.status !== 'ready') throw new Error('expected ready');
    const live = opened.store.db;
    const stamp = '2026-12-13T00:00:00.000Z';
    try {
      live.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('a', 'task', 'A', ?, ?)").run(stamp, stamp);
      live.prepare("INSERT INTO views(id, name, kind, source, created_at, updated_at) VALUES('v1', 'V', 'list', '{\"kind\":\"all\"}', ?, ?)").run(stamp, stamp);
      live.prepare("INSERT INTO computed_columns(property_id, signature, result_type, state, created_at, updated_at) VALUES('f1', ?, 'number', 'ready', ?, ?)").run('0'.repeat(64), stamp, stamp);
      live.prepare("INSERT INTO computed_values(item_id, property_id, value_number, updated_at) VALUES('a', 'f1', 4, ?)").run(stamp);
      live.prepare("INSERT INTO computed_dirty(item_id, property_id) VALUES('a', '')").run();
      const snapshot = await createScrubbedSnapshotFile(live, path.join(root, 'work'), SAVESPHERE_SNAPSHOT_SPEC);
      try {
        const copy = new DatabaseSync(snapshot.file);
        try {
          for (const table of ['computed_columns', 'computed_values', 'computed_dirty']) expect(count(copy, table), table).toBe(0);
          expect(count(copy, 'views')).toBe(1);
          expect(count(copy, 'items')).toBe(1);
        } finally {
          copy.close();
        }
      } finally {
        snapshot.dispose();
      }
      expect(count(live as unknown as DatabaseSync, 'computed_columns')).toBe(1);
      expect(count(live as unknown as DatabaseSync, 'computed_values')).toBe(1);
    } finally {
      opened.store.close();
    }
  });
});
