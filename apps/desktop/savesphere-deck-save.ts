import { BrowserWindow, dialog } from 'electron';
import { randomBytes } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';

/**
 * Where a flashcard deck export is saved (32-SS6, Milestone 1102): the file the owner picks in main's save dialog. The Device Agent writes the download to a uniquely named `.partial` in that same folder, which is
 * renamed over the destination only once it is whole. A failure removes the partial and leaves any existing file as it was. The renderer never holds a path.
 */
const EXTENSIONS = { apkg: 'apkg', markdown: 'md', csv: 'csv' } as const;
export type DeckFormat = keyof typeof EXTENSIONS;

const pickWithDialog = async (defaultPath: string, extension: string): Promise<string | null> => {
  const options: Electron.SaveDialogOptions = { defaultPath, filters: [{ name: extension.toUpperCase(), extensions: [extension] }], properties: ['showOverwriteConfirmation'] };
  const window = BrowserWindow.getFocusedWindow();
  const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  return result.canceled || !result.filePath ? null : result.filePath;
};

/** False when the owner cancelled; throws when the download or the rename failed. */
export async function saveDeckFile(deckName: string, format: DeckFormat, download: (partial: string) => Promise<void>, pick: typeof pickWithDialog = pickWithDialog): Promise<boolean> {
  const extension = EXTENSIONS[format];
  // The deck name suggests; it never chooses a folder.
  const safe = basename(deckName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')).replace(/^\.+/, '_').slice(0, 100).trim();
  const path = await pick(`${safe === '' ? 'deck' : safe}.${extension}`, extension);
  if (path === null || !isAbsolute(path)) return false;
  const partial = join(dirname(path), `.dude-deck-${randomBytes(8).toString('hex')}.partial`);
  try {
    await download(partial);
    await rename(partial, path);
    return true;
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}
