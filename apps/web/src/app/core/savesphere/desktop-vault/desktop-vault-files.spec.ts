import type { DesktopVaultBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { createDesktopVaultFilesPort, DESKTOP_VAULT_FILE_STEP_UP, desktopVaultSinkOpener } from './desktop-vault-files';

const ok = <T>(result: T) => Promise.resolve({ ok: true as const, result });

describe('the desktop vault files port', () => {
  it('sends a file chunk by chunk and reads it back through the bridge', async () => {
    const sent: string[] = [];
    const file = { id: 'f', name: 'a', type: '', size: 5, chunkCount: 2, createdAt: 't' };
    const port = createDesktopVaultFilesPort({
      beginFile: () => ok({ fileId: 'f', chunkBytes: 3, chunkCount: 2 }),
      putFileChunk: (p: { data: string; index: number }) => { sent.push(p.data); return ok({ index: p.index }); },
      completeFile: () => ok(file),
      getFileChunk: (p: { index: number }) => ok({ data: sent[p.index]! }),
    } as unknown as DesktopVaultBridge);
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    await port.uploadFile('i', { name: 'a', type: '', size: 5, slice: async (s, e) => bytes.slice(s, e) }, () => undefined);
    const got: number[] = [];
    await port.downloadFile('i', file, (chunk) => void got.push(...chunk));
    expect(got).toEqual([1, 2, 3, 4, 5]);
  });

  it('says how to step up, and a cancelled save dialog gives no sink', async () => {
    const port = createDesktopVaultFilesPort({
      previewFileDelete: () => Promise.resolve({ ok: false, error: { code: 'step-up-required', message: 'x' } }),
    } as unknown as DesktopVaultBridge);
    await expect(port.previewFileDelete('i', 'f')).rejects.toMatchObject({ message: DESKTOP_VAULT_FILE_STEP_UP });
    expect(await desktopVaultSinkOpener({ openSaveFile: () => ok(null) } as unknown as DesktopVaultBridge)('a', '')).toBeNull();
  });
});
