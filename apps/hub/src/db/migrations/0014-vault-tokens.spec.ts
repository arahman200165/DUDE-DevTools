import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import { openHubDb } from '../open-hub-db.js';
import { HUB_MIGRATIONS } from './index.js';
import { migration0014 } from './0014-vault-tokens.js';

const dirs = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hub-0014-'));
  return { dbFile: path.join(root, 'data', 'dude-devtools.db'), preMigrationDir: path.join(root, 'data', 'pre-migration') };
};

describe('migration 0014 vault-tokens', () => {
  it('is registered fourteenth and is additive', () => {
    expect(HUB_MIGRATIONS[13]).toBe(migration0014);
    expect(migration0014).toMatchObject({ version: 14, name: 'vault-tokens', minReaderVersion: 1 });
  });

  it('keeps its checksum (a shipped migration is never edited)', () => {
    expect(checksumOf(migration0014)).toBe('8591acf2de8c2c1823b0e2b40ac7dc57f42729e6029035195c126547d7f52dc5');
  });

  it('adds the token table to a populated version-13 database, keeps its rows, enforces the device reference and the vault scope, and is a no-op on reopen', () => {
    const options = dirs();
    const v13 = openHubDb({ ...options, migrations: HUB_MIGRATIONS.slice(0, 13) });
    if (v13.status !== 'ready') throw new Error('expected ready');
    v13.hub.db.exec(`
INSERT INTO environment(environment_id, display_name, created_at) VALUES ('env', 'E', 't');
INSERT INTO devices(device_id, environment_id, display_name, platform, app_version, capabilities_json, hub_eligible, protocol_version, registered_at)
  VALUES ('d1', 'env', 'Phone', 'android', '1', '[]', 0, 1, '2026-10-01T00:00:00.000Z');
`);
    v13.hub.close();

    const upgraded = openHubDb(options);
    if (upgraded.status !== 'ready') throw new Error('expected ready');
    const { db } = upgraded.hub;
    expect(getMeta(db, 'schema_version')).toBe('17');
    expect(db.prepare('SELECT COUNT(*) AS n FROM devices').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM vault_tokens').get()).toEqual({ n: 0 });
    const insert = (hash: string, id: string, device: string, scope: string): void => {
      db.exec(`INSERT INTO vault_tokens(token_hash, token_id, device_id, scope, issued_at, expires_at) VALUES ('${hash}', '${id}', '${device}', '${scope}', 'a', 'b')`);
    };
    insert('h1', 'id1', 'd1', 'vault');
    // One row per token hash and per public id, only for a device that exists (foreign keys are on), and only the vault scope.
    expect(() => insert('h1', 'id2', 'd1', 'vault')).toThrow();
    expect(() => insert('h2', 'id1', 'd1', 'vault')).toThrow();
    expect(() => insert('h3', 'id3', 'nobody', 'vault')).toThrow();
    expect(() => insert('h4', 'id4', 'd1', 'owner')).toThrow();
    expect(db.prepare('SELECT revoked_at FROM vault_tokens').all()).toEqual([{ revoked_at: null }]);
    upgraded.hub.close();

    const again = openHubDb(options);
    if (again.status !== 'ready') throw new Error('expected ready');
    expect(again.hub.db.prepare('SELECT COUNT(*) AS n FROM vault_tokens').get()).toEqual({ n: 1 });
    again.hub.close();
  });
});
