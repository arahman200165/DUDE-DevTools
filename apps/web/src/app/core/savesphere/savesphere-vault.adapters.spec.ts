import { afterEach, describe, expect, it, vi } from 'vitest';
import { hubCsrf } from '../hub/hub-csrf';
import { createHubWebSaveSphereVault } from './hub-web-savesphere-vault.adapter';
import { mapVaultError } from './savesphere-vault-errors';
import { VAULT_NEEDS_HUB } from './savesphere-vault.port';
import { selectSaveSphereVaultPort } from './savesphere-vault.token';
import { SaveSphereError } from './savesphere.port';
import { createUnavailableSaveSphereVault } from './unavailable-savesphere-vault.adapter';
import { createFakeVaultPort, vaultStatus } from './testing/fake-vault-port';

class FakeHubApiError extends Error {
  override readonly name = 'HubApiError';
  constructor(readonly status: number, readonly code: string, message: string, readonly reason?: string) {
    super(message);
  }
}

describe('the vault ports by host', () => {
  it('only Hub web is real; every other host rejects each method with the one needs-the-Hub sentence and never reaches a network', async () => {
    const real = createFakeVaultPort();
    expect(selectSaveSphereVaultPort('hub-web', () => real)).toBe(real);
    for (const host of ['desktop', 'web-standalone'] as const) {
      const port = selectSaveSphereVaultPort(host, () => real);
      expect(port.available).toBe(false);
      for (const call of [() => port.status(), () => port.create(), () => port.unlock(), () => port.listItems(), () => port.getItem('a'), () => port.copyField('a', 'password'), () => port.destroy('t'), () => port.listFiles('a'), () => port.deleteFile('a', 'f', 't')]) {
        await expect(call()).rejects.toMatchObject({ kind: 'unavailable', message: VAULT_NEEDS_HUB });
      }
    }
    expect(Object.values(createUnavailableSaveSphereVault()).filter((value) => typeof value === 'function')).toHaveLength(25);
  });
});

describe('mapVaultError', () => {
  it('words the Hub reasons with fixed sentences and keeps the vault-locked 409 apart from the 423 lockout', () => {
    const locked = mapVaultError(new FakeHubApiError(409, 'conflict', 'The vault is locked: Alice bank', 'vault-locked'));
    expect(locked).toMatchObject({ kind: 'conflict', reason: 'vault-locked' });
    expect(locked.message).not.toContain('Alice');
    expect(mapVaultError(new FakeHubApiError(423, 'locked', 'wait'))).toMatchObject({ kind: 'rejected', reason: 'locked-out' });
    expect(mapVaultError(new FakeHubApiError(403, 'step-up-required', 'x'))).toMatchObject({ reason: 'step-up-required' });
    expect(mapVaultError(new FakeHubApiError(403, 'forbidden', 'x', 'invalid-recovery-key')).message).toMatch(/recovery key/);
    expect(mapVaultError(new FakeHubApiError(409, 'conflict', 'x', 'stale-plan')).message).toMatch(/Preview again/);
    expect(mapVaultError(new FakeHubApiError(404, 'not-found', 'x', 'no-vault'))).toMatchObject({ kind: 'not-found' });
    expect(mapVaultError(new FakeHubApiError(401, 'unauthorized', 'x')).kind).toBe('unauthorized');
    expect(mapVaultError(new TypeError('Failed to fetch')).kind).toBe('unreachable');
  });
});

describe('the Hub-web vault adapter step-up', () => {
  afterEach(() => hubCsrf.set(undefined));

  const adapter = (client: Record<string, unknown>, requestStepUp?: (message?: string) => Promise<string | null>) =>
    createHubWebSaveSphereVault({
      loadApiClient: async () => ({ createHubClient: () => client }) as never,
      fetch: vi.fn() as never,
      ...(requestStepUp === undefined ? {} : { requestStepUp }),
    });

  it('asks for the password on a step-up refusal, confirms it, adopts the new CSRF token and retries once', async () => {
    const unlock = vi.fn().mockRejectedValueOnce(new FakeHubApiError(403, 'step-up-required', 'x')).mockResolvedValueOnce(vaultStatus());
    const stepUp = vi.fn(async () => ({ csrfToken: 'csrf-2' }));
    const ask = vi.fn(async () => 'pw');
    const status = await adapter({ saveSphereVaultUnlock: unlock, stepUp }, ask).unlock();
    expect(status.state).toBe('unlocked');
    expect(ask).toHaveBeenCalledOnce();
    expect(stepUp).toHaveBeenCalledWith(undefined, 'pw');
    expect(unlock).toHaveBeenCalledTimes(2);
    expect(hubCsrf.get()).toBe('csrf-2');
  });

  it('re-asks after a wrong password and gives up after three, without calling the vault route again', async () => {
    const destroy = vi.fn().mockRejectedValue(new FakeHubApiError(403, 'step-up-required', 'x'));
    const stepUp = vi.fn(async () => { throw new FakeHubApiError(403, 'forbidden', 'Wrong password'); });
    const ask = vi.fn(async () => 'bad');
    await expect(adapter({ saveSphereVaultDestroy: destroy, stepUp }, ask).destroy('tok')).rejects.toMatchObject({ reason: 'step-up-required' });
    expect(ask).toHaveBeenCalledTimes(3);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('a cancelled prompt leaves with the step-up reason and does not retry', async () => {
    const preview = vi.fn().mockRejectedValue(new FakeHubApiError(403, 'step-up-required', 'x'));
    await expect(adapter({ saveSphereVaultDestroyPreview: preview }, async () => null).previewDestroy()).rejects.toMatchObject({ reason: 'step-up-required' });
    expect(preview).toHaveBeenCalledOnce();
  });

  it('only the step-up routes ever prompt; item routes surface the refusal as a SaveSphereError', async () => {
    const ask = vi.fn(async () => 'pw');
    const getItem = vi.fn().mockRejectedValue(new FakeHubApiError(409, 'conflict', 'locked', 'vault-locked'));
    const error = await adapter({ saveSphereVaultGetItem: getItem }, ask).getItem('a').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaveSphereError);
    expect(error).toMatchObject({ reason: 'vault-locked' });
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('the Hub-web vault adapter files', () => {
  it('sends the chunk loops through the api-client helpers and asks step-up only for a delete', async () => {
    const uploadVaultFile = vi.fn(async () => ({ id: 'f1' }));
    const preview = vi.fn().mockRejectedValue(new FakeHubApiError(403, 'step-up-required', 'x'));
    const ask = vi.fn(async () => null);
    const client = { saveSphereVaultListFiles: vi.fn(async () => ({ files: [] })), saveSphereVaultDeleteFilePreview: preview };
    const port = createHubWebSaveSphereVault({ loadApiClient: async () => ({ createHubClient: () => client, uploadVaultFile }) as never, fetch: vi.fn() as never, requestStepUp: ask });
    const source = { name: 'a', type: '', size: 0, slice: async () => new Uint8Array() };
    const progress = vi.fn();
    await expect(port.uploadFile('i', source, progress)).resolves.toEqual({ id: 'f1' });
    expect(uploadVaultFile).toHaveBeenCalledWith(client, undefined, 'i', source, progress);
    await expect(port.listFiles('i')).resolves.toEqual([]);
    expect(ask).not.toHaveBeenCalled();
    await expect(port.previewFileDelete('i', 'f1')).rejects.toMatchObject({ reason: 'step-up-required' });
    expect(ask).toHaveBeenCalledOnce();
  });
});
