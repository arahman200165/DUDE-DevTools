import { afterEach, describe, expect, it, vi } from 'vitest';
import { VAULT_FILE_SENTENCES, createVaultFiles, openVaultDownloadSink, type VaultDownloadSink, type VaultFilesDeps } from './savesphere-vault-files';
import { createFakeVaultPort, vaultFile } from './testing/fake-vault-port';

/** Downloads leave nothing behind unless the whole file arrived: a cancel, a lock or a failure saves nothing. */
const sink = () => ({ write: vi.fn(async () => undefined), close: vi.fn(async () => undefined), abort: vi.fn(async () => undefined) }) satisfies VaultDownloadSink;

async function setup(downloadFile: VaultFilesDeps['port']['downloadFile']) {
  const target = sink();
  const vault = createVaultFiles({ port: createFakeVaultPort({ downloadFile: vi.fn(downloadFile) }), openSink: async () => target });
  await vault.open('a');
  return { vault, target };
}
const tick = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve));

describe('vault file downloads', () => {
  afterEach(() => vi.restoreAllMocks());

  it('cancel stops at once, saves nothing and drops the chunk still on its way', async () => {
    let write!: (chunk: Uint8Array) => void | Promise<void>;
    const { vault, target } = await setup((_id, _file, w) => {
      write = w;
      return new Promise<void>(() => undefined);
    });
    const running = vault.download(vaultFile('f1'));
    await tick();
    expect(vault.progress()?.kind).toBe('download');
    vault.cancelDownload();
    await running;
    expect(target.abort).toHaveBeenCalledOnce();
    expect(target.close).not.toHaveBeenCalled();
    expect(vault.busy()).toBe(false);
    expect(vault.progress()).toBeNull();
    expect(vault.error()).toBe('');
    expect(vault.notice()).toBe(VAULT_FILE_SENTENCES.downloadCancelled);
    await expect(Promise.resolve().then(() => write(new Uint8Array(1)))).rejects.toThrow();
    expect(target.write).not.toHaveBeenCalled();
  });

  it('a failed download and a disposed one never close the sink', async () => {
    const failed = await setup(async () => { throw new Error('gone'); });
    await failed.vault.download(vaultFile('f1'));
    expect(failed.target.abort).toHaveBeenCalledOnce();
    expect(failed.target.close).not.toHaveBeenCalled();

    let finish!: () => void;
    const left = await setup(() => new Promise<void>((resolve) => (finish = resolve)));
    const running = left.vault.download(vaultFile('f1'));
    await tick();
    left.vault.dispose();
    finish();
    await running;
    expect(left.target.abort).toHaveBeenCalledOnce();
    expect(left.target.close).not.toHaveBeenCalled();
  });

  it('the browser sink opens no save picker and hands over only a finished file', async () => {
    const picker = vi.fn();
    Object.defineProperty(window, 'showSaveFilePicker', { value: picker, configurable: true });
    const create = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const stopped = (await openVaultDownloadSink('a.bin', 'application/pdf'))!;
    await stopped.write(new Uint8Array([1]));
    await stopped.abort();
    expect(click).not.toHaveBeenCalled();

    const done = (await openVaultDownloadSink('a.bin', 'application/pdf'))!;
    await done.write(new Uint8Array([1, 2]));
    expect(click).not.toHaveBeenCalled();
    await done.close();
    expect(click).toHaveBeenCalledOnce();
    expect(picker).not.toHaveBeenCalled();
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
});
