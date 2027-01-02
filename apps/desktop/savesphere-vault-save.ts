import { BrowserWindow, dialog } from 'electron';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';

/**
 * Where a decrypted vault file is saved (32-SS6, Milestone 1088): the file the owner picks in main's save dialog. The bytes go to a uniquely named `.partial` in that same
 * folder, which is renamed over the destination only on `close` (the renderer calls it once the whole file arrived and verified). A save that does not finish (a failure,
 * a lock, a cancel) removes the partial and leaves any existing file as it was. The renderer holds an opaque handle and never a path.
 */
export interface VaultSaveFiles {
  /** `null` when the owner cancelled the dialog. */
  open(suggestedName: string): Promise<{ readonly handle: string } | null>;
  write(handle: string, bytes: Uint8Array): Promise<void>;
  close(handle: string): Promise<void>;
  abort(handle: string): Promise<void>;
  abortAll(): Promise<void>;
  /** At quit, when nothing can be awaited: removes every unfinished partial before the process ends. */
  discardAllNow(): void;
}

const pickWithDialog = async (defaultPath: string): Promise<string | null> => {
  const options: Electron.SaveDialogOptions = { defaultPath, properties: ['showOverwriteConfirmation'] };
  const window = BrowserWindow.getFocusedWindow();
  const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  return result.canceled || !result.filePath ? null : result.filePath;
};

export function createVaultSaveFiles(pick: (defaultName: string) => Promise<string | null> = pickWithDialog): VaultSaveFiles {
  const files = new Map<string, { readonly path: string; readonly partial: string; readonly file: FileHandle }>();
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
    await rm(entry.partial, { force: true }).catch(() => undefined);
  };
  return {
    async open(suggestedName) {
      // The stored name suggests; it never chooses a folder.
      const safe = basename(suggestedName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')).replace(/^\.+/, '_');
      const path = await pick(safe);
      if (path === null || !isAbsolute(path)) return null;
      const handle = randomBytes(16).toString('hex');
      const partial = join(dirname(path), `.dude-vault-${randomBytes(8).toString('hex')}.partial`);
      // 'wx': never onto a file that is already there.
      const file = await open(partial, 'wx');
      files.set(handle, { path, partial, file });
      return { handle };
    },
    async write(handle, bytes) {
      await take(handle).file.writeFile(bytes);
    },
    async close(handle) {
      const entry = take(handle);
      try {
        await entry.file.close();
        await rename(entry.partial, entry.path);
        files.delete(handle);
      } catch (error) {
        await abort(handle);
        throw error;
      }
    },
    abort,
    async abortAll() {
      await Promise.all([...files.keys()].map(abort));
    },
    discardAllNow() {
      for (const entry of files.values()) {
        try { rmSync(entry.partial, { force: true }); } catch { /* the folder is gone */ }
      }
    },
  };
}
