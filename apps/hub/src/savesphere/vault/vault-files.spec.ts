import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SAVESPHERE_VAULT_FILE_CHUNK_BYTES } from '@dude-devtools/contracts/hub';
import { openSqliteDatabase } from '@dude-devtools/sqlite-store';
import { afterEach, describe, expect, it } from 'vitest';
import { SAVESPHERE_SNAPSHOT_SPEC, createScrubbedSnapshotFile } from '../../backup/snapshot.js';
import { createSaveSphereContext } from '../context.js';
import { OWNER, memoryMachineKeys, openVaultFixture } from './vault-fixture.js';
import type { VaultFixture } from './vault-fixture.js';
import { createVaultService } from './vault-service.js';
import type { VaultService } from './vault-service.js';
import { VaultError } from './vault-types.js';

const open: VaultFixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

const SIZE = SAVESPHERE_VAULT_FILE_CHUNK_BYTES + 5;
const content = (): Uint8Array => new Uint8Array(SIZE).map((_, i) => i % 251);
const code = (work: () => unknown): string => { try { work(); return 'no-throw'; } catch (error) { return error instanceof VaultError ? error.code : String(error); } };

function world() {
  const f = openVaultFixture();
  open.push(f);
  const { recoveryKey } = f.vault.create(f.caller());
  const item = f.vault.createItem(OWNER, { type: 'secure-note', title: 't', fields: { body: '' } });
  const bytes = content();
  const { fileId } = f.vault.beginFile(OWNER, item.id, { name: 'a.bin', type: 'application/octet-stream', size: SIZE });
  f.vault.putFileChunk(OWNER, item.id, fileId, 0, bytes.subarray(0, SAVESPHERE_VAULT_FILE_CHUNK_BYTES));
  return { f, itemId: item.id, fileId, bytes, recoveryKey, finish: () => { f.vault.putFileChunk(OWNER, item.id, fileId, 1, bytes.subarray(SAVESPHERE_VAULT_FILE_CHUNK_BYTES)); return f.vault.completeFile(OWNER, item.id, fileId); } };
}
const read = (vault: VaultService, itemId: string, fileId: string): Buffer => Buffer.concat([0, 1].map((i) => vault.getFileChunk(OWNER, itemId, fileId, i)));

describe('vault files', () => {
  it('lists a file only once complete, and refuses a wrong-length chunk', () => {
    const w = world();
    expect(w.f.vault.listFiles(w.itemId)).toEqual([]);
    expect(code(() => w.f.vault.completeFile(OWNER, w.itemId, w.fileId))).toBe('invalid');
    expect(code(() => w.f.vault.putFileChunk(OWNER, w.itemId, w.fileId, 1, new Uint8Array(4)))).toBe('invalid');
    w.finish();
    expect(w.f.vault.listFiles(w.itemId)).toHaveLength(1);
    expect(read(w.f.vault, w.itemId, w.fileId).equals(Buffer.from(w.bytes))).toBe(true);
  });

  it('detects swapped, truncated and missing chunks', () => {
    const w = world();
    w.finish();
    const db = w.f.db;
    db.exec('UPDATE vault_file_chunks SET idx = idx + 10');
    db.exec('UPDATE vault_file_chunks SET idx = 11 - idx');
    expect(code(() => w.f.vault.getFileChunk(OWNER, w.itemId, w.fileId, 0))).toBe('invalid');
    db.exec('UPDATE vault_file_chunks SET idx = idx + 10');
    db.exec('UPDATE vault_file_chunks SET idx = 11 - idx');
    db.exec('DELETE FROM vault_file_chunks WHERE idx = 1');
    expect(code(() => w.f.vault.getFileChunk(OWNER, w.itemId, w.fileId, 1))).toBe('invalid');
  });

  it('deletes only with a fresh step-up and the preview token for that file', () => {
    const w = world();
    w.finish();
    expect(code(() => w.f.vault.previewFileDelete({ actor: OWNER }, w.itemId, w.fileId))).toBe('step-up-required');
    expect(code(() => w.f.vault.applyFileDelete(w.f.caller(), w.itemId, w.fileId, 'made-up'))).toBe('confirmation-required');
    const { confirmToken } = w.f.vault.previewFileDelete(w.f.caller(), w.itemId, w.fileId);
    expect(code(() => w.f.vault.applyFileDelete(w.f.caller(0, 'other-session'), w.itemId, w.fileId, confirmToken))).toBe('confirmation-required');
    expect(w.f.vault.listFiles(w.itemId)).toHaveLength(1);
    const again = w.f.vault.previewFileDelete(w.f.caller(), w.itemId, w.fileId);
    w.f.vault.applyFileDelete(w.f.caller(), w.itemId, w.fileId, again.confirmToken);
    expect(w.f.vault.listFiles(w.itemId)).toEqual([]);
  });

  it('stays readable after a rotate, is unreadable when locked, and goes with a destroy', () => {
    const w = world();
    w.finish();
    w.f.vault.rotate(w.f.caller());
    w.f.vault.lock(OWNER);
    expect(code(() => w.f.vault.getFileChunk(OWNER, w.itemId, w.fileId, 0))).toBe('locked');
    w.f.vault.unlock(w.f.caller());
    expect(read(w.f.vault, w.itemId, w.fileId).equals(Buffer.from(w.bytes))).toBe(true);
    const preview = w.f.vault.previewDestroy(w.f.caller());
    expect(preview.files).toBe(1);
    w.f.vault.applyDestroy(w.f.caller(), preview.confirmToken);
    for (const table of ['vault_files', 'vault_file_chunks']) expect((w.f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, table).toBe(0);
  });

  it('travels with a backup snapshot as ciphertext and opens there with the recovery key', async () => {
    const w = world();
    w.finish();
    const snapshot = await createScrubbedSnapshotFile(w.f.db, mkdtempSync(path.join(os.tmpdir(), 'ss-vf-')), SAVESPHERE_SNAPSHOT_SPEC);
    const copy = openSqliteDatabase(snapshot.file);
    try {
      const restored = createVaultService(createSaveSphereContext({ db: copy, now: w.f.now }), { machineKeys: memoryMachineKeys() });
      restored.unlockWithRecovery(w.f.caller(), w.recoveryKey);
      expect(read(restored, w.itemId, w.fileId).equals(Buffer.from(w.bytes))).toBe(true);
      restored.dispose();
    } finally {
      copy.close();
      snapshot.dispose();
    }
  });
});
