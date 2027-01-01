import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HubApiError, HubProtocolError } from '@dude-devtools/api-client';
import type { HubClient } from '@dude-devtools/api-client';
import { AGENT_METHODS, VAULT_AGENT_OPS, VAULT_FAILURE_MESSAGES } from '@dude-devtools/contracts';
import { HubManagerError } from '../../hub/errors.js';
import { VaultProxyError, createVaultProxy, vaultFailureOf } from './vault-proxy.js';

const TOKEN = `dvt_${'A'.repeat(43)}`;
const PASSWORD = 'sentinel-password-1043';
const ID = '0197c9a0-0000-7000-8000-000000000001';
const TITLE = 'sentinel-title-1043';

function rig(api: Partial<Record<keyof HubClient, (...args: any[]) => unknown>> = {}) {
  const log: Array<{ via: 'device' | 'plain'; fn: string; args: unknown[]; deviceToken?: string }> = [];
  const client = new Proxy({}, {
    get: (_t, name: string) => (...args: unknown[]) => { log.push({ via: currentVia, fn: name, args, ...(currentVia === 'device' ? { deviceToken: currentDevice } : {}) }); return (api as any)[name]?.(...args) ?? Promise.resolve({ ok: name }); },
  }) as unknown as HubClient;
  let currentVia: 'device' | 'plain' = 'plain';
  let currentDevice = '';
  const proxy = createVaultProxy({
    deviceCall: async (fn, options) => { currentVia = 'device'; currentDevice = 'ddt_device'; expect(options).toEqual({ authRetryOn403: false }); return fn(client, 'ddt_device'); },
    call: async (fn) => { currentVia = 'plain'; return fn(client); },
  });
  return { proxy, log };
}

describe('the vault proxy', () => {
  it('mints with the DEVICE credential and the password, for the longest token life, and nothing else', async () => {
    const { proxy, log } = rig({ saveSphereVaultMintToken: async () => ({ token: TOKEN, scope: 'vault', expiresAt: 'x', unlockUntil: 'y' }) });
    await expect(proxy.mint({ password: PASSWORD })).resolves.toMatchObject({ token: TOKEN });
    expect(log).toEqual([{ via: 'device', fn: 'saveSphereVaultMintToken', args: ['ddt_device', PASSWORD, { ttlSeconds: 900 }], deviceToken: 'ddt_device' }]);
  });

  it('runs each closed op with the vault token as the bearer and no device credential, and the desktop client marker on unlock and lock', async () => {
    const { proxy, log } = rig();
    const call = (op: string, params: unknown) => proxy.call({ token: TOKEN, op, params });
    await call('status', {});
    await call('unlock', {});
    await call('lock', { reason: 'idle' });
    await call('list', { trashed: true });
    await call('get', { id: ID });
    await call('create', { type: 'secure-note', title: TITLE, fields: { body: 'b' } });
    await call('update', { id: ID, title: 'n', basedOnRevision: 2 });
    await call('trash', { id: ID });
    await call('restore', { id: ID });
    await call('copy', { id: ID, field: 'body' });
    expect(log.every((entry) => entry.via === 'plain' && entry.args[0] === TOKEN)).toBe(true);
    expect(log.map((e) => e.fn)).toEqual([
      'saveSphereVaultStatus', 'saveSphereVaultUnlock', 'saveSphereVaultLock', 'saveSphereVaultListItems', 'saveSphereVaultGetItem', 'saveSphereVaultCreateItem', 'saveSphereVaultUpdateItem',
      'saveSphereVaultTrashItem', 'saveSphereVaultRestoreItem', 'saveSphereVaultCopyField',
    ]);
    expect(log[1]!.args[1]).toEqual({ client: 'desktop' });
    expect(log[2]!.args[1]).toEqual({ client: 'desktop', reason: 'idle' });
    expect(VAULT_AGENT_OPS).toHaveLength(20);
  });

  it('carries the file ops with the vault token, decoding a chunk up and encoding it back, and refuses a malformed one', async () => {
    const { proxy, log } = rig({ saveSphereVaultGetFileChunk: async () => new Uint8Array([1, 2, 3]) });
    const call = (op: string, params: unknown) => proxy.call({ token: TOKEN, op, params });
    await call('listFiles', { id: ID });
    await call('beginFile', { id: ID, name: 'a.pdf', type: 'application/pdf', size: 3 });
    await call('putFileChunk', { id: ID, fileId: ID, index: 0, data: 'AQID' });
    await call('completeFile', { id: ID, fileId: ID });
    await expect(call('getFileChunk', { id: ID, fileId: ID, index: 0 })).resolves.toEqual({ data: 'AQID' });
    await call('previewFileDelete', { id: ID, fileId: ID });
    await call('deleteFile', { id: ID, fileId: ID, confirmToken: 'confirm_1' });
    expect(log.every((entry) => entry.via === 'plain' && entry.args[0] === TOKEN)).toBe(true);
    expect(log[2]!.args[4]).toEqual(Buffer.from([1, 2, 3]));
    for (const [op, params] of [['putFileChunk', { id: ID, fileId: ID, index: 0, data: '!!!!' }], ['getFileChunk', { id: ID, fileId: '../x', index: 0 }], ['deleteFile', { id: ID, fileId: ID }], ['beginFile', { id: ID, name: '', type: '', size: 1 }]] as const) {
      await expect(call(op, params)).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(log).toHaveLength(7);
  });

  it('carries vault search and revisions with the vault token (Milestone 1105)', async () => {
    const { proxy, log } = rig();
    const call = (op: string, params: unknown) => proxy.call({ token: TOKEN, op, params });
    await call('search', { q: 'bank' });
    await call('listRevisions', { id: ID });
    await call('getRevision', { id: ID, revision: 3 });
    expect(log.map((e) => [e.via, e.fn, ...e.args])).toEqual([
      ['plain', 'saveSphereVaultSearch', TOKEN, 'bank'], ['plain', 'saveSphereVaultListRevisions', TOKEN, ID], ['plain', 'saveSphereVaultGetRevision', TOKEN, ID, 3],
    ]);
  });

  it('refuses anything outside the table before a Hub call: unknown op, rotate/destroy/create-vault, a bad token, extra keys, bad params', async () => {
    const { proxy, log } = rig();
    const bad = [
      { token: TOKEN, op: 'rotate', params: {} }, { token: TOKEN, op: 'destroy', params: {} }, { token: TOKEN, op: 'unlockRecovery', params: { recoveryKey: 'x' } }, { token: TOKEN, op: 'constructor', params: {} },
      { token: 'dvt_short', op: 'status', params: {} }, { token: `ddt_${'A'.repeat(43)}`, op: 'status', params: {} }, { token: TOKEN, op: 'status', params: {}, extra: 1 },
      { token: TOKEN, op: 'get', params: { id: '../x' } }, { token: TOKEN, op: 'status' }, 'string', null, [],
    ];
    for (const params of bad) await expect(proxy.call(params)).rejects.toMatchObject({ code: 'invalid' });
    await expect(proxy.mint({ password: '' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(proxy.mint({ password: PASSWORD, extra: 1 })).rejects.toMatchObject({ code: 'invalid' });
    expect(log).toEqual([]);
  });

  it('turns every Hub failure into a closed code with the fixed sentence, never the Hub text, token, password or title', async () => {
    const hostile = new HubApiError(409, 'conflict', `${TOKEN} ${PASSWORD} ${TITLE}`, 'vault-locked');
    const { proxy } = rig({ saveSphereVaultGetItem: async () => { throw hostile; }, saveSphereVaultMintToken: async () => { throw new HubApiError(403, 'forbidden', PASSWORD); } });
    const error = await proxy.call({ token: TOKEN, op: 'get', params: { id: ID } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VaultProxyError);
    expect(error).toMatchObject({ code: 'vault-locked', message: VAULT_FAILURE_MESSAGES['vault-locked'] });
    const minted = await proxy.mint({ password: PASSWORD }).catch((e: unknown) => e);
    expect(minted).toMatchObject({ code: 'wrong-password', message: VAULT_FAILURE_MESSAGES['wrong-password'] });
    for (const e of [error, minted]) expect(`${(e as Error).message}${JSON.stringify(e)}`).not.toMatch(/dvt_|sentinel/);
  });

  it('maps statuses and reasons', () => {
    const e = (status: number, code: string, reason?: string) => new HubApiError(status, code, 'm', reason);
    expect(vaultFailureOf(e(423, 'locked'), true)).toBe('locked-out');
    expect(vaultFailureOf(e(403, 'forbidden'), true)).toBe('wrong-password');
    expect(vaultFailureOf(e(403, 'forbidden'))).toBe('failed');
    expect(vaultFailureOf(e(403, 'step-up-required', 'step-up-required'))).toBe('step-up-required');
    expect(vaultFailureOf(e(401, 'unauthorized'))).toBe('session-ended');
    expect(vaultFailureOf(e(404, 'not-found', 'no-vault'))).toBe('no-vault');
    expect(vaultFailureOf(e(404, 'not-found', 'not-found'))).toBe('not-found');
    expect(vaultFailureOf(e(409, 'conflict', 'recovery-required'))).toBe('recovery-required');
    expect(vaultFailureOf(e(409, 'conflict', 'unavailable'))).toBe('unavailable');
    expect(vaultFailureOf(e(400, 'bad-request', 'limit-exceeded'))).toBe('limit-exceeded');
    expect(vaultFailureOf(e(400, 'bad-request', 'invalid'))).toBe('invalid');
    expect(vaultFailureOf(e(503, 'unavailable'))).toBe('unavailable');
    expect(vaultFailureOf(new HubManagerError('hub-unreachable', 'down'))).toBe('unavailable');
    expect(vaultFailureOf(new HubProtocolError('bad'))).toBe('failed');
    expect(vaultFailureOf(new Error(PASSWORD))).toBe('failed');
  });

  it('is registered as exactly two main-only methods, and keeps no state: no storage, file, log, cache or module-level field', () => {
    expect(AGENT_METHODS).toEqual(expect.arrayContaining(['vault.mint', 'vault.call']));
    expect(AGENT_METHODS.filter((m) => m.startsWith('vault.'))).toHaveLength(2);
    const source = readFileSync(resolve(__dirname, 'vault-proxy.ts'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(source).not.toMatch(/node:fs|writeFile|console\.|process\.std|sqlite|repo|\bMap\(|\bSet\(|setMeta|setDoc|kv\./);
    expect(source).not.toMatch(/^(let|var)\s/m);
  });
});
