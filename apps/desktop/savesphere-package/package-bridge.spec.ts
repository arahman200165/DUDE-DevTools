import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, dialog: {}, BrowserWindow: { getFocusedWindow: () => null }, app: {} }));

import { createPackageFiles } from './package-bridge';

const dir = mkdtempSync(join(tmpdir(), 'dude-package-bridge-'));
const data = Buffer.from('package-bytes');
const sha256 = createHash('sha256').update(data).digest('hex');

function setup(save: string | null, open: string | null = null, sha = sha256) {
  const call = vi.fn(async (method: string, params: { offset?: number; uploadId?: string | null }) => {
    if (method === 'hub.owner.call') return { status: 'complete', sha256: sha, fileName: 'x.tar.gz', createdAt: '2026-12-31T00:00:00Z' };
    if (method === 'hub.owner.exportPiece') return { bytes: data.subarray(params.offset, params.offset! + 5), size: data.length };
    return { uploadId: 'up_1', receivedBytes: params.uploadId === null ? 1 : 2, totalBytes: 2, done: params.uploadId !== null };
  });
  const files = createPackageFiles(() => ({ call }) as never, { open: async () => open, save: async () => save });
  return { files, call };
}

const partials = (): string[] => readdirSync(dir).filter((name) => name.endsWith('.partial'));
const value = <T>(r: { ok: boolean; result?: T }): T => { expect(r.ok).toBe(true); return r.result as T; };

describe('desktop package files', () => {
  it('saves a package piece by piece, checks it and only then gives it its name', async () => {
    const target = join(dir, 'out.tar.gz');
    const { files } = setup(target);
    const picked = value(await files.pickExportDestination('exp_1'))!;
    expect(JSON.stringify(picked)).not.toContain(dir);
    expect(value(await files.saveExportPiece(picked.handle))).toMatchObject({ receivedBytes: 5, done: false });
    expect(existsSync(target)).toBe(false);
    value(await files.saveExportPiece(picked.handle));
    expect(value(await files.saveExportPiece(picked.handle))).toMatchObject({ done: true });
    expect(readFileSync(target)).toEqual(data);
    expect(partials()).toEqual([]);
  });

  it('deletes a download whose checksum does not match, and a released partial file', async () => {
    const bad = join(dir, 'bad.tar.gz');
    const { files } = setup(bad, null, 'f'.repeat(64));
    const picked = value(await files.pickExportDestination('exp_1'))!;
    await files.saveExportPiece(picked.handle);
    await files.saveExportPiece(picked.handle);
    expect(await files.saveExportPiece(picked.handle)).toMatchObject({ ok: false, error: { code: 'file-error' } });
    expect(existsSync(bad)).toBe(false);
    expect(partials()).toEqual([]);
    const again = value(await files.pickExportDestination('exp_1'))!;
    await files.saveExportPiece(again.handle);
    expect(partials()).toHaveLength(1);
    await files.release(again.handle);
    expect(partials()).toEqual([]);
  });

  it('leaves a file of the owner named .partial alone, and removes its own when the first piece fails', async () => {
    const target = join(dir, 'mine.tar.gz');
    writeFileSync(`${target}.partial`, 'keep me');
    const { files, call } = setup(target);
    const picked = value(await files.pickExportDestination('exp_1'))!;
    // The piece cannot be written, after the partial was created.
    call.mockImplementationOnce(async () => ({ bytes: { length: 3 } as never, size: data.length }));
    expect(await files.saveExportPiece(picked.handle)).toMatchObject({ ok: false });
    expect(partials()).toEqual(['mine.tar.gz.partial']);
    expect(readFileSync(`${target}.partial`, 'utf8')).toBe('keep me');
    expect(existsSync(target)).toBe(false);
  });

  it('uploads a picked package, resuming with the same session, and never gives the path to the renderer', async () => {
    const source = join(dir, 'in.tar.gz');
    writeFileSync(source, 'ab');
    const { files, call } = setup(null, source);
    const picked = value(await files.pickImport())!;
    expect(picked).toMatchObject({ name: 'in.tar.gz', size: 2 });
    expect(value(await files.uploadImportPiece(picked.handle))).toMatchObject({ uploadId: null });
    expect(value(await files.uploadImportPiece(picked.handle))).toMatchObject({ uploadId: 'up_1' });
    expect(call).toHaveBeenLastCalledWith('hub.owner.importUploadPiece', { path: source, uploadId: 'up_1' }, expect.anything());
    expect(await files.uploadImportPiece('nope')).toMatchObject({ ok: false, error: { code: 'not-found' } });
    expect(value(await setup(null).files.pickImport())).toBeNull();
  });
});
