import { BrowserWindow, dialog } from 'electron';
import { randomBytes } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';

/**
 * Where a decrypted vault file is saved (32-SS6, Milestone 1088): the one file the owner picks in main's save dialog. The bytes are written straight to it, with no
 * `.partial` and no temp copy; a save that does not finish (a failure, a lock) removes the file. The renderer holds an opaque handle and never a path.
 */
export interface VaultSaveFiles {
  /** `null` when the owner cancelled the dialog. */
  open(suggestedName: string): Promise<{ readonly handle: string } | null>;
  write(handle: string, bytes: Uint8Array): Promise<void>;
  close(handle: string): Promise<void>;
  abort(handle: string): Promise<void>;
  abortAll(): Promise<void>;
}

const pickWithDialog = async (defaultPath: string): Promise<string | null> => {
  const options: Electron.SaveDialogOptions = { defaultPath, properties: ['showOverwriteConfirmation'] };
  const window = BrowserWindow.getFocusedWindow();
  const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  return result.canceled || !result.filePath ? null : result.filePath;
};

export function createVaultSaveFiles(pick: (defaultName: string) => Promise<string | null> = pickWithDialog): VaultSaveFiles {
  const files = new Map<string, { readonly path: string; readonly file: FileHandle }>();
  const take = (handle: string) => {
    const entry = files.get(handle);
    if (entry === undefined) throw new Error('No such file.');
    return entry;
  };
  const abort = async (handle: string): Promise<void> => {
    const entry = files.get(handle);
    if (entry === undefined) return;
    files.delete(handle);
    await entry.file.close().catch(() => undefined);
    await rm(entry.path, { force: true }).catch(() => undefined);
  };
  return {
    async open(suggestedName) {
      // The stored name suggests; it never chooses a folder.
      const safe = basename(suggestedName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')).replace(/^\.+/, '_');
      const path = await pick(safe);
      if (path === null || !isAbsolute(path)) return null;
      const file = await open(path, 'w');
      const handle = randomBytes(16).toString('hex');
      files.set(handle, { path, file });
      return { handle };
    },
    async write(handle, bytes) {
      await take(handle).file.writeFile(bytes);
    },
    async close(handle) {
      const entry = take(handle);
      await entry.file.close();
      files.delete(handle);
    },
    abort,
    async abortAll() {
      await Promise.all([...files.keys()].map(abort));
    },
  };
}
