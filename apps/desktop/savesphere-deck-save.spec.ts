import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: {}, dialog: {} }));

import { saveDeckFile } from './savesphere-deck-save';

const dirs: string[] = [];
const dir = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'dude-deck-'));
  dirs.push(made);
  return made;
};
afterEach(() => dirs.splice(0).forEach((made) => rmSync(made, { recursive: true, force: true })));

describe('saving a deck export', () => {
  it('renames the whole partial file over the picked one', async () => {
    const path = join(dir(), 'deck.csv');
    writeFileSync(path, 'old');
    const pick = vi.fn(async () => path);
    await expect(saveDeckFile('../My: deck', 'csv', async (partial) => writeFileSync(partial, 'new'), pick)).resolves.toBe(true);
    expect(pick).toHaveBeenCalledWith('__My_ deck.csv', 'csv');
    expect(readFileSync(path, 'utf8')).toBe('new');
  });

  it('keeps the existing file and leaves no partial when the download fails', async () => {
    const folder = dir();
    const path = join(folder, 'deck.md');
    writeFileSync(path, 'old');
    await expect(saveDeckFile('d', 'markdown', async (partial) => {
      writeFileSync(partial, 'half');
      throw new Error('offline');
    }, async () => path)).rejects.toThrow('offline');
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(folder)).toEqual(['deck.md']);
  });

  it('does nothing when the owner cancels', async () => {
    const download = vi.fn();
    await expect(saveDeckFile('d', 'apkg', download, async () => null)).resolves.toBe(false);
    expect(download).not.toHaveBeenCalled();
    expect(existsSync('d.apkg')).toBe(false);
  });
});
