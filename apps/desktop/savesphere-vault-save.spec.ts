import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {} }));

import { createVaultSaveFiles } from './savesphere-vault-save';

const dirs: string[] = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'dude-vault-save-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('saving a decrypted vault file', () => {
  it('writes only the picked file, suggests a bare name and hands out no path', async () => {
    const folder = dir();
    const pick = vi.fn(async (name: string) => join(folder, name));
    const save = createVaultSaveFiles(pick);
    const opened = await save.open('..\\..\\evil/a.txt');
    expect(pick.mock.calls[0]![0]).not.toMatch(/[\\/]/);
    expect(Object.keys(opened!)).toEqual(['handle']);
    await save.write(opened!.handle, Buffer.from('ab'));
    await save.write(opened!.handle, Buffer.from('cd'));
    await save.close(opened!.handle);
    expect(readdirSync(folder)).toHaveLength(1);
    expect(readFileSync(join(folder, readdirSync(folder)[0]!), 'utf-8')).toBe('abcd');
    await expect(save.write(opened!.handle, Buffer.from('e'))).rejects.toThrow();
  });

  it('removes the file when a save is aborted or the vault locks, and does nothing when cancelled', async () => {
    const folder = dir();
    const save = createVaultSaveFiles(async (name) => join(folder, name));
    const a = await save.open('a');
    const b = await save.open('b');
    await save.write(a!.handle, Buffer.from('secret'));
    await save.abort(a!.handle);
    expect(readdirSync(folder)).toHaveLength(1);
    await save.abortAll();
    expect(readdirSync(folder)).toEqual([]);
    await expect(save.close(b!.handle)).rejects.toThrow();
    expect(await createVaultSaveFiles(async () => null).open('x')).toBeNull();
  });

  it('removes unfinished partials synchronously at quit and leaves the destination alone', async () => {
    const folder = dir();
    const target = join(folder, 'keep.txt');
    writeFileSync(target, 'old');
    const save = createVaultSaveFiles(async () => target);
    const pending = await save.open('keep.txt');
    await save.write(pending!.handle, Buffer.from('half'));
    save.discardAllNow();
    expect(readdirSync(folder)).toEqual(['keep.txt']);
    expect(readFileSync(target, 'utf-8')).toBe('old');
    await save.abortAll();
  });

  it('leaves an existing file untouched until the save finishes, and after one that fails', async () => {
    const folder = dir();
    const target = join(folder, 'keep.txt');
    writeFileSync(target, 'old');
    const save = createVaultSaveFiles(async () => target);

    const failed = await save.open('keep.txt');
    await save.write(failed!.handle, Buffer.from('half'));
    expect(readFileSync(target, 'utf-8')).toBe('old');
    await save.abort(failed!.handle);
    expect(readdirSync(folder)).toEqual(['keep.txt']);
    expect(readFileSync(target, 'utf-8')).toBe('old');

    const done = await save.open('keep.txt');
    await save.write(done!.handle, Buffer.from('new'));
    await save.close(done!.handle);
    expect(readdirSync(folder)).toEqual(['keep.txt']);
    expect(readFileSync(target, 'utf-8')).toBe('new');

    // The rename itself failing (the destination is a folder) also removes the partial.
    const blocked = join(folder, 'sub');
    mkdirSync(join(blocked, 'inside'), { recursive: true });
    const other = createVaultSaveFiles(async () => blocked);
    const c = await other.open('sub');
    await expect(other.close(c!.handle)).rejects.toThrow();
    expect(readdirSync(folder).sort()).toEqual(['keep.txt', 'sub']);
  });
});
