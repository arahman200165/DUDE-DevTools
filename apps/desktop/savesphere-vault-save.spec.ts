import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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
    expect(existsSync(join(folder, 'a'))).toBe(false);
    await save.abortAll();
    expect(existsSync(join(folder, 'b'))).toBe(false);
    await expect(save.close(b!.handle)).rejects.toThrow();
    expect(await createVaultSaveFiles(async () => null).open('x')).toBeNull();
  });
});
