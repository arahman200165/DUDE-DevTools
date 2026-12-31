import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openBlobFixture } from '../blobs/blob-fixture.js';
import { ConfirmationStore } from '../security/confirmation-store.js';
import { buildBlobMethods } from './blob-methods.js';
import type { AdminMethodContext } from './methods.js';

/** The Destructive-Action Contract's confirmation-boundary spec for the owner's blob cleanup trigger (32-SS6, Milestone 1090). */
const fixtures: Array<ReturnType<typeof openBlobFixture>> = [];
afterEach(() => { for (const f of fixtures.splice(0)) f.close(); });

const DAY = 86_400_000;

function setup() {
  const f = openBlobFixture();
  fixtures.push(f);
  // Stands in for dude-devtools.db: the audit drain is allowed to fail and retry later.
  const methods = buildBlobMethods({ db: f.db, paths: f.paths, saveSphereDb: () => f.db } as unknown as AdminMethodContext, { now: f.now, confirmations: new ConfirmationStore() });
  const call = async (name: 'preview' | 'apply', params: unknown = {}) => methods[`blobs.cleanup.${name}`]!(params) as Promise<Record<string, unknown>> | Record<string, unknown>;
  const file = (sha: string) => path.join(f.paths.blobsDir, sha.slice(0, 2), sha.slice(2, 4), sha);
  f.db.prepare("INSERT INTO vault_files(id, item_id, state, key_nonce, key_ciphertext, meta_nonce, meta_ciphertext, created_at) VALUES('v1', NULL, 'uploading', zeroblob(24), zeroblob(48), zeroblob(24), zeroblob(16), '2026-01-01T00:00:00.000Z')").run();
  f.db.prepare("INSERT INTO vault_file_chunks(file_id, idx, nonce, ciphertext) VALUES('v1', 0, zeroblob(24), zeroblob(16))").run();
  const vault = () => JSON.stringify([f.db.prepare('SELECT id FROM vault_files').all(), f.db.prepare('SELECT file_id, idx FROM vault_file_chunks').all()]);
  return { f, call, file, vault };
}

describe('blob cleanup admin methods', () => {
  it('previews without deleting, then deletes only unreferenced old blobs on the single-use token, never vault files', async () => {
    const s = setup();
    const orphan = await s.f.add('orphan');
    const live = await s.f.add('live', 'owner');
    s.f.advance(8 * DAY);
    const fresh = await s.f.add('fresh');
    const vault = s.vault();

    const preview = await s.call('preview');
    expect(preview['summary']).toEqual({ files: 1, bytes: 6, unreferencedForDays: 7, moreRemain: false });
    expect(preview['consequenceClass']).toEqual(['filesystem-write', 'database-write']);
    expect(existsSync(s.file(orphan))).toBe(true);

    await expect(s.call('apply', {})).rejects.toMatchObject({ code: 'confirmation-required' });
    await expect(s.call('apply', { confirmToken: 'wrong' })).rejects.toMatchObject({ code: 'confirmation-required' });
    expect(existsSync(s.file(orphan))).toBe(true);

    expect(await s.call('apply', { confirmToken: preview['confirmToken'] })).toEqual({ deleted: 1, bytes: 6, skipped: 0, moreRemain: false });
    expect(existsSync(s.file(orphan))).toBe(false);
    expect(existsSync(s.file(live))).toBe(true);
    expect(existsSync(s.file(fresh))).toBe(true);
    expect(s.vault()).toBe(vault);
    await expect(s.call('apply', { confirmToken: preview['confirmToken'] })).rejects.toMatchObject({ code: 'confirmation-required' });
  });

  it('refuses a token older than 60 seconds', async () => {
    const s = setup();
    const orphan = await s.f.add('orphan');
    s.f.advance(8 * DAY);
    const preview = await s.call('preview');
    s.f.advance(61_000);
    await expect(s.call('apply', { confirmToken: preview['confirmToken'] })).rejects.toMatchObject({ code: 'confirmation-required' });
    expect(existsSync(s.file(orphan))).toBe(true);
  });
});
