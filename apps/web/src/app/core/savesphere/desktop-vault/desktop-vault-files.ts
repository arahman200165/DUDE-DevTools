import type { DesktopHubResult, DesktopVaultBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { bytesToBase64 } from '../canvas/canvas-export';
import { VAULT_REASON_MESSAGES } from '../savesphere-vault-errors';
import type { VaultFilesPort, VaultSinkOpener } from '../savesphere-vault-files';
import { SaveSphereError } from '../savesphere.port';

/**
 * The files of a vault item on the desktop app (32-SS6, Milestone 1088): the shared `VaultFilesPort` over `window.dude.savesphereVault`, and the save target, which is
 * main's own save dialog. Chunks cross the bridge as base64 and are held one at a time; no path reaches this page and nothing is stored.
 */

/** A desktop delete needs the password given at unlock to be recent; a session cannot be stepped up any other way. */
export const DESKTOP_VAULT_FILE_STEP_UP = 'Lock the vault and unlock it again, then delete the file.';

async function unwrap<T>(answer: Promise<DesktopHubResult<T>>): Promise<T> {
  const result = await answer;
  if (result.ok) return result.result;
  const { code, message } = result.error;
  if (code === 'step-up-required') throw new SaveSphereError('rejected', DESKTOP_VAULT_FILE_STEP_UP, code);
  if (code === 'session-ended') throw new SaveSphereError('conflict', VAULT_REASON_MESSAGES['vault-locked']!, 'vault-locked');
  throw new SaveSphereError('rejected', message, code);
}

const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export function createDesktopVaultFilesPort(bridge: DesktopVaultBridge): VaultFilesPort {
  return {
    listFiles: async (id) => (await unwrap(bridge.listFiles({ id }))).files,
    async uploadFile(id, file, onProgress) {
      const begun = await unwrap(bridge.beginFile({ id, name: file.name, type: file.type, size: file.size }));
      for (let index = 0; index < begun.chunkCount; index += 1) {
        const start = index * begun.chunkBytes;
        const end = Math.min(file.size, start + begun.chunkBytes);
        await unwrap(bridge.putFileChunk({ id, fileId: begun.fileId, index, data: bytesToBase64(await file.slice(start, end)) }));
        onProgress(end, file.size);
      }
      return unwrap(bridge.completeFile({ id, fileId: begun.fileId }));
    },
    async downloadFile(id, file, write) {
      let received = 0;
      for (let index = 0; index < file.chunkCount; index += 1) {
        const chunk = fromBase64((await unwrap(bridge.getFileChunk({ id, fileId: file.id, index }))).data);
        received += chunk.length;
        await write(chunk);
      }
      if (received !== file.size) throw new SaveSphereError('rejected', 'The file arrived incomplete.');
    },
    previewFileDelete: (id, fileId) => unwrap(bridge.previewFileDelete({ id, fileId })),
    deleteFile: (id, fileId, confirmToken) => unwrap(bridge.deleteFile({ id, fileId, confirmToken })),
  };
}

export function desktopVaultSinkOpener(bridge: DesktopVaultBridge): VaultSinkOpener {
  return async (name) => {
    const opened = await unwrap(bridge.openSaveFile({ name: name.slice(0, 255) }));
    if (opened === null) return null;
    const { handle } = opened;
    return {
      write: async (chunk) => void (await unwrap(bridge.writeSaveFile({ handle, data: bytesToBase64(chunk) }))),
      close: async () => void (await unwrap(bridge.closeSaveFile({ handle }))),
      abort: async () => void (await unwrap(bridge.abortSaveFile({ handle }))),
    };
  };
}
