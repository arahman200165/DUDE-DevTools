import { describe, expect, it, vi } from 'vitest';
import { createDesktopSaveSphereTransfer } from './desktop-savesphere-transfer';

const stepUpRequired = { ok: false as const, error: { code: 'step-up-required', message: 'Confirm your password to continue.' } };

function setup(results: unknown[], password: string | null = 'pw') {
  const owner = { call: vi.fn(async () => results.shift() as never), stepUp: vi.fn(async () => ({ ok: true as const, result: { ok: true as const, until: 'x' } })) };
  const requestStepUp = vi.fn(async () => password);
  const port = createDesktopSaveSphereTransfer({ owner: () => owner as never, files: () => undefined, requestStepUp });
  return { port, owner, requestStepUp };
}

describe('desktop export and import over the owner bridge', () => {
  it('asks for the password on a step-up refusal and repeats the same call with the same token', async () => {
    const { port, owner } = setup([stepUpRequired, { ok: true, result: { id: 'job' } }]);
    const body = { uploadId: 'up', mode: 'into-empty' as const, confirmToken: 't' };
    await expect(port.startDudeImport!(body)).resolves.toEqual({ id: 'job' });
    expect(owner.stepUp).toHaveBeenCalledWith('pw');
    expect(owner.call.mock.calls).toEqual([['import.start', { body }], ['import.start', { body }]]);
  });

  it('starts nothing when the password prompt is cancelled', async () => {
    const { port, owner } = setup([stepUpRequired], null);
    await expect(port.startDudeExport!({ confirmToken: 't' })).rejects.toMatchObject({ code: 'step-up-required' });
    expect(owner.call).toHaveBeenCalledTimes(1);
    expect(owner.stepUp).not.toHaveBeenCalled();
  });

  it('turns a refusal into its closed code, and a signed-out owner into the fixed sentence', async () => {
    const { port } = setup([{ ok: true, result: { refused: 'manifest-tampered' } }, { ok: false, error: { code: 'signed-out', message: 'Sign in.' } }]);
    await expect(port.previewDudeImport!('up')).rejects.toMatchObject({ code: 'manifest-tampered', message: expect.stringContaining('(manifest-tampered)') });
    await expect(port.listDudeExports!()).rejects.toMatchObject({ code: 'desktop-owner', message: 'Sign in.' });
  });
});
