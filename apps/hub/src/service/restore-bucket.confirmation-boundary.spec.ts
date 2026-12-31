import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRepository } from '@dude-devtools/hub-backup';
import { cheapDeps, openFixtureHub, openSaveSphereFixture, seedHubDb, tempRoot } from '../backup/backup-fixture.js';
import { FakeS3Server } from '../backup/destinations/s3/fake-s3-server.js';
import { createS3Destination } from '../backup/destinations/s3/s3-destination.js';
import { RESTORE_PHRASE_OLD_HUB_GONE } from '../backup/restore.js';
import { runBackupV2 } from '../backup/run-backup-v2.js';
import { hubPaths } from '../config/data-dir.js';
import { defaultHubConfig, writeHubConfig } from '../config/hub-config.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { runRestore } from './restore.js';
import type { RestoreCommandDeps, RestoreCommandOptions } from './restore.js';
import { fixture } from './test-helpers.js';

/**
 * The confirmation boundary of a restore read straight from a bucket (32-SS6, Milestone 1090): a real v2 backup in a fake S3 server, the real restore
 * library behind the command, and only the key derivation made cheap.
 */
const PASSPHRASE = 'bucket restore passphrase';
const NOW = Date.parse('2026-10-04T12:00:00Z');
const roots: string[] = [];
const servers: FakeS3Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function bucketWithBackup() {
  const server = new FakeS3Server();
  servers.push(server);
  const endpoint = await server.start();
  const location = { endpoint, region: server.options.region, bucket: server.options.bucket, prefix: 'hub1', forcePathStyle: true, allowPrivateNetwork: true };
  const destination = createS3Destination({ definition: { id: 'd-s3', kind: 's3', label: 'Spec', ...location }, credentials: server.credentials });
  const deps = cheapDeps();
  const masterKey = new Uint8Array(32).fill(7);
  const { repository, object } = await createRepository(PASSPHRASE, deps, undefined, { masterKey });
  repository.close();
  await destination.replaceRepo(object);

  const base = tempRoot('restore-bucket-src');
  roots.push(base);
  const { hub, paths } = openFixtureHub(base);
  const ss = openSaveSphereFixture(paths);
  try {
    seedHubDb(hub.db);
    mkdirSync(paths.configDir, { recursive: true });
    writeHubConfig(paths.configFile, defaultHubConfig());
    const blob = await ss.add(new TextEncoder().encode('an ordinary attachment'));
    ss.sdb.prepare("INSERT INTO vault_files(id, item_id, state, key_nonce, key_ciphertext, meta_nonce, meta_ciphertext, created_at) VALUES('v1', NULL, 'uploading', zeroblob(24), zeroblob(48), zeroblob(24), zeroblob(16), '2026-10-04T10:00:00.000Z')").run();
    ss.sdb.prepare("INSERT INTO vault_file_chunks(file_id, idx, nonce, ciphertext) VALUES('v1', 0, zeroblob(24), zeroblob(64))").run();
    await runBackupV2({ db: hub.db, saveSphereDb: ss.sdb, paths, hubVersion: '1.2.3', hubInstanceId: hub.hubInstanceId, destination, masterKey, deps, now: () => NOW, trigger: 'manual' });
    return { server, location, blob };
  } finally {
    ss.close();
    hub.close();
  }
}

function command(target: string, server: FakeS3Server) {
  const f = fixture({ state: 'not-installed' });
  const deps: RestoreCommandDeps = {
    ...f.deps,
    now: () => NOW,
    isRunning: async () => false,
    backupDeps: cheapDeps(() => new Date(NOW)),
    readCredentialsDocument: async () => JSON.stringify({ ...server.credentials, passphrase: PASSPHRASE }),
  };
  return async (options: Omit<RestoreCommandOptions, 'dataDir'>) => {
    f.out.length = 0;
    f.err.length = 0;
    const code = await runRestore({ ...options, dataDir: target }, deps);
    return { code, out: f.out.join(''), err: f.err.join('') };
  };
}

describe('backup restore from a bucket', () => {
  it('changes nothing until the single-use token is confirmed, then restores the databases, blobs and vault files', { timeout: 60_000 }, async () => {
    const { server, location, blob } = await bucketWithBackup();
    const target = tempRoot('restore-bucket-target');
    roots.push(target);
    const paths = hubPaths(target);
    const run = command(target, server);
    const blobFile = path.join(paths.blobsDir, blob.slice(0, 2), blob.slice(2, 4), blob);

    const preview = await run({ s3: location });
    expect(preview.code, preview.err).toBe(0);
    expect(preview.err).toContain(`bucket ${location.bucket}/hub1`);
    expect(existsSync(paths.dbFile)).toBe(false);
    expect(existsSync(blobFile)).toBe(false);
    const { confirmToken } = JSON.parse(preview.out) as { confirmToken: string };

    // Without the phrase nothing is restored; a wrong token is refused and spends the preview.
    expect((await run({ s3: location, confirm: confirmToken })).code).toBe(1);
    expect(existsSync(paths.dbFile)).toBe(false);
    expect((await run({ s3: location, confirm: 'wrong', oldHubGone: RESTORE_PHRASE_OLD_HUB_GONE })).code).toBe(1);
    expect((await run({ s3: location, confirm: confirmToken, oldHubGone: RESTORE_PHRASE_OLD_HUB_GONE })).code).toBe(1);
    expect(existsSync(paths.dbFile)).toBe(false);

    const again = JSON.parse((await run({ s3: location })).out) as { confirmToken: string };
    const applied = await run({ s3: location, confirm: again.confirmToken, oldHubGone: RESTORE_PHRASE_OLD_HUB_GONE });
    expect(applied.code, applied.err).toBe(0);
    expect(existsSync(blobFile)).toBe(true);
    const opened = openSaveSphereDb(paths);
    if (opened.status !== 'ready') throw new Error('expected a ready savesphere.db');
    try {
      expect(opened.store.db.prepare('SELECT id FROM vault_files').all()).toEqual([{ id: 'v1' }]);
      expect(opened.store.db.prepare('SELECT length(ciphertext) AS n FROM vault_file_chunks').all()).toEqual([{ n: 64 }]);
    } finally {
      opened.store.close();
    }
    for (const output of [preview, applied]) {
      expect(`${output.out}${output.err}`).not.toContain(PASSPHRASE);
      expect(`${output.out}${output.err}`).not.toContain(server.credentials.secretAccessKey);
    }
  });
});
