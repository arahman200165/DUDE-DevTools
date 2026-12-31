import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VAULT_FILE_DELETE_TOKEN_TTL_MS, createVaultFiles, validateVaultFile, type VaultDownloadSink, type VaultFilesDeps } from './savesphere-vault-files';
import { SaveSphereError } from './savesphere.port';
import { createFakeVaultPort, vaultFile } from './testing/fake-vault-port';

/** Vault files (32-SS6, Milestone 1088): the delete confirmation boundary (consequence class database-write; part of `npm run test:high-consequence`) and transfers. */
const sink = () => {
  const written: number[] = [];
  const target: VaultDownloadSink & { written: number[] } = {
    written,
    write: vi.fn(async (chunk: Uint8Array) => void written.push(...chunk)),
    close: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
  };
  return target;
};

async function setup(overrides: Parameters<typeof createFakeVaultPort>[0] = {}, deps: Partial<VaultFilesDeps> = {}) {
  const port = createFakeVaultPort(overrides);
  const target = sink();
  const failed = vi.fn();
  const activity = vi.fn();
  const vault = createVaultFiles({ port, openSink: async () => target, failed, activity, ...deps });
  await vault.open('a');
  return { port, vault, target, failed, activity };
}

describe('vault file delete confirmation boundary', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opening, listing, downloading and previewing never delete', async () => {
    const { port, vault } = await setup();
    await vault.confirmDelete();
    await vault.download(vaultFile('f1'));
    await vault.previewDelete('f1');
    expect(port.previewFileDelete).toHaveBeenCalledExactlyOnceWith('a', 'f1');
    expect(port.deleteFile).not.toHaveBeenCalled();
  });

  it('confirm sends the preview token once', async () => {
    const { port, vault } = await setup();
    await vault.previewDelete('f1');
    await vault.confirmDelete();
    await vault.confirmDelete();
    expect(port.deleteFile).toHaveBeenCalledExactlyOnceWith('a', 'f1', 'file-token-1');
    expect(vault.pendingDelete()).toBeNull();
  });

  it('cancel, a stale preview, another item and dispose drop the token', async () => {
    const { port, vault } = await setup();
    await vault.previewDelete('f1');
    vault.cancelDelete();
    await vault.confirmDelete();
    await vault.previewDelete('f1');
    await vi.advanceTimersByTimeAsync(VAULT_FILE_DELETE_TOKEN_TTL_MS);
    await vault.confirmDelete();
    expect(vault.error()).toMatch(/Preview again/);
    await vault.previewDelete('f1');
    await vault.open('b');
    await vault.confirmDelete();
    await vault.previewDelete('f1');
    vault.dispose();
    await vault.confirmDelete();
    expect(port.deleteFile).not.toHaveBeenCalled();
  });
});

describe('vault file transfers', () => {
  it('adds a file with progress and reports activity', async () => {
    const { port, vault, activity } = await setup();
    await vault.add([new File(['abc'], 'note.txt', { type: 'text/plain' })]);
    expect(port.uploadFile).toHaveBeenCalledOnce();
    expect(vault.files().map((file) => file.name)).toEqual(['scan.pdf', 'note.txt']);
    expect(vault.progress()).toBeNull();
    expect(activity).toHaveBeenCalled();
  });

  it('downloads every chunk into the sink and closes it', async () => {
    const { vault, target } = await setup();
    await vault.download(vaultFile('f1'));
    expect(target.written).toEqual([1, 2, 3]);
    expect(target.close).toHaveBeenCalledOnce();
  });

  it('a lock in the middle of a download aborts the sink and leaves nothing behind', async () => {
    let vaultRef!: ReturnType<typeof createVaultFiles>;
    const { vault, target, failed } = await setup({
      downloadFile: vi.fn(async (_id: string, _file: unknown, write: (chunk: Uint8Array) => Promise<void>) => {
        await write(new Uint8Array([1]));
        vaultRef.dispose();
        await write(new Uint8Array([2]));
      }),
    });
    vaultRef = vault;
    await vault.download(vaultFile('f1'));
    expect(target.written).toEqual([1]);
    expect(target.abort).toHaveBeenCalledOnce();
    expect(target.close).not.toHaveBeenCalled();
    expect(vault.files()).toEqual([]);
    expect(failed).not.toHaveBeenCalled();
  });

  it('a refusal is shown and reported to the host; a cancelled save dialog does nothing', async () => {
    const locked = new SaveSphereError('conflict', 'The vault is locked. Unlock it to continue.', 'vault-locked', 409);
    const refused = await setup({ downloadFile: vi.fn(async () => { throw locked; }) });
    await refused.vault.download(vaultFile('f1'));
    expect(refused.failed).toHaveBeenCalledWith(locked);
    expect(refused.target.abort).toHaveBeenCalledOnce();

    const cancelled = await setup({}, { openSink: async () => null });
    await cancelled.vault.download(vaultFile('f1'));
    expect(cancelled.port.downloadFile).not.toHaveBeenCalled();
  });

  it('refuses a file over the limits', () => {
    expect(validateVaultFile({ name: 'a', size: 512 * 1024 * 1024 + 1 }, 0)).toMatch(/512 MiB/);
    expect(validateVaultFile({ name: 'a', size: 1 }, 100)).toMatch(/100 files/);
    expect(validateVaultFile({ name: 'a', size: 1 }, 99)).toBeNull();
  });
});
